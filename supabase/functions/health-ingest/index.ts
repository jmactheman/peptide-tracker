// ── health-ingest ─────────────────────────────────────────────────────────────
// Supabase Edge Function. Receives the JSON that the iPhone "Health Auto Export"
// app POSTs on a schedule, reshapes it into one row per metric/day, sleep/night,
// and workout, and UPSERTs into the `health` table for a single configured user.
//
// Why a function and not a direct PostgREST insert: Health Auto Export's JSON is
// nested (data.metrics[].data[]), the phone shouldn't hold a Supabase write key,
// and we want to map types ourselves. This validates a shared-secret bearer token,
// holds the service_role key server-side, and never trusts the caller for identity.
//
// Deploy:  supabase functions deploy health-ingest --no-verify-jwt
// Secrets: supabase secrets set HEALTH_INGEST_SECRET=... HEALTH_INGEST_USER_ID=...
//   (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by the platform.)

// Note: the DB write goes straight to PostgREST with fetch (no supabase-js / no
// esm.sh import) — nothing to fetch on cold start, and this module stays
// importable by a plain-Node test harness to exercise reshape().

const env = (k: string): string => (globalThis as any).Deno?.env?.get(k) ?? '';
const SECRET  = env('HEALTH_INGEST_SECRET');
const USER_ID = env('HEALTH_INGEST_USER_ID');
const SB_URL  = env('SUPABASE_URL');
const SB_KEY  = env('SUPABASE_SERVICE_ROLE_KEY');

const num = (v: unknown): number | null => {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'object' && 'qty' in (v as Record<string, unknown>)) return num((v as Record<string, unknown>).qty);
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
// Health Auto Export dates look like "2026-06-17 06:30:00 -0500". Grab YYYY-MM-DD.
const dayOf = (s: unknown): string | null => {
  const m = String(s ?? '').match(/\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
};
const pick = (o: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (o[k] != null) return o[k];
  return null;
};
// HAE timestamps ("2026-06-17 06:30:00 -0500") parse in V8 as-is.
const tsMs = (s: unknown): number | null => {
  const t = Date.parse(String(s ?? ''));
  return Number.isFinite(t) ? t : null;
};
// A night's sleep crosses midnight; attribute the whole session to the wake-up
// day. Segments starting in the evening (>= 18:00 local) roll to the next day, so
// "23:15 on the 16th" and "02:00 on the 17th" both land on the 17th.
const sleepDayOf = (startStr: unknown): string | null => {
  const m = String(startStr ?? '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):/);
  if (!m) return null;
  const [, y, mo, d, hh] = m;
  if (Number(hh) < 18) return `${y}-${mo}-${d}`;
  const dt = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
};
// HealthKit sleep stage (HAE `value`) → our bucket. Asleep = core+deep+rem+unspecified.
const SLEEP_STAGE: Record<string, string> = {
  core: 'core', deep: 'deep', rem: 'rem', awake: 'awake',
  asleep: 'asleepUnspec', asleepunspecified: 'asleepUnspec', inbed: 'inBedOnly',
};

// Pure transform: Health Auto Export payload → health-table rows. Exported so a
// Node test harness can verify the reshaping without Supabase or Deno.
export function reshape(body: any, userId: string) {
  const root = body?.data ?? body ?? {};
  const rows: Array<{ user_id: string; id: string; data: any; deleted: boolean }> = [];
  const add = (id: string, data: Record<string, unknown>) =>
    rows.push({ user_id: userId, id, data, deleted: false });

  // ── metrics & sleep ───────────────────────────────────────────────────────────
  // Samples can arrive as many raw points per day (aggregation OFF in the export
  // app). Aggregate per metric per day HERE so correctness doesn't depend on the
  // phone choosing the right function: SUM cumulative quantities (steps, energy,
  // distance, time-based totals), AVERAGE everything else (rates/levels like heart
  // rate, weight, SpO2). If the app already sent one value per day, sum/avg of a
  // single point is that point — so this is also correct for pre-aggregated input.
  // INVARIANT: each push REPLACES the day's row with the aggregate of THIS
  // payload only, so the HAE export window must cover the whole day ("Today" /
  // full-day). A delta window ("since last sync") would silently shrink totals.
  const CUMULATIVE = new Set([
    'step_count', 'active_energy', 'basal_energy_burned', 'apple_exercise_time',
    'apple_stand_time', 'apple_stand_hour', 'flights_climbed', 'time_in_daylight',
    'walking_running_distance', 'distance_walking_running', 'distance_cycling',
    'distance_swimming', 'swimming_stroke_count', 'dietary_energy', 'dietary_water',
    // dietary intakes are per-entry amounts — three meals of protein must sum
    'protein', 'carbohydrates', 'total_fat', 'saturated_fat', 'fiber',
    'dietary_sugar', 'sodium', 'potassium', 'calcium', 'iron', 'dietary_caffeine',
    'caffeine', 'mindful_minutes', 'apple_move_time', 'push_count',
    'number_of_times_fallen', 'handwashing', 'toothbrushing',
  ]);
  const macc = new Map<string, any>();   // `${name}|${date}` → {_sum,_n,...}
  const sacc = new Map<string, any>();   // wake-day → sleep stage accumulator

  for (const metric of (root.metrics ?? []) as any[]) {
    const name: string = String(metric?.name ?? '').trim();
    const units = metric?.units ?? null;
    if (!name) continue;

    // sleep_analysis ONLY — match exactly so "apple_sleeping_wrist_temperature"
    // (and any other *sleep* name) is treated as a normal metric, not a sleep record.
    if (name === 'sleep_analysis') {
      for (const pt of (metric?.data ?? []) as any[]) {
        const day = sleepDayOf(pick(pt, 'start', 'startDate', 'date'));
        if (!day) continue;
        // qty is the segment duration in hours (units 'hr'); `value` is the stage.
        const dur = num(pick(pt, 'qty', 'value'));
        const stage = String(pick(pt, 'value', 'stage') ?? '').toLowerCase().replace(/[^a-z]/g, '');
        const bucket = SLEEP_STAGE[stage];
        // Skip points that aren't parseable stage segments (e.g. a push with HAE
        // aggregation ON) BEFORE creating the accumulator — otherwise an
        // all-zero sleep row is emitted and overwrites a previously good night.
        if (!bucket || dur == null) continue;
        const a = sacc.get(day) ?? { core: 0, deep: 0, rem: 0, awake: 0, asleepUnspec: 0, inBedOnly: 0, source: pick(pt, 'source') ?? null };
        a[bucket] += dur;
        const s = pick(pt, 'start', 'startDate'), e = pick(pt, 'end', 'endDate');
        if (s && (!a.sleepStart || String(s) < a.sleepStart)) a.sleepStart = String(s);
        if (e && (!a.sleepEnd || String(e) > a.sleepEnd)) a.sleepEnd = String(e);
        sacc.set(day, a);
      }
      continue;
    }

    for (const pt of (metric?.data ?? []) as any[]) {
      const date = dayOf(pt?.date);
      if (!date) continue;
      const source = pick(pt, 'source') ?? null;
      const acc = (mname: string, q: number) => {
        const key = `${mname}|${date}`;
        const a = macc.get(key) ?? { metric: mname, date, units, source, _sum: 0, _n: 0 };
        a._sum += q; a._n += 1;
        macc.set(key, a);
      };
      const qty = num(pick(pt, 'qty', 'Avg', 'avg', 'value'));
      if (qty != null) { acc(name, qty); continue; }
      // Compound points (blood pressure): {systolic, diastolic} → two metrics.
      const sys = num(pick(pt, 'systolic')), dia = num(pick(pt, 'diastolic'));
      if (sys != null) acc(`${name}_systolic`, sys);
      if (dia != null) acc(`${name}_diastolic`, dia);
    }
  }

  for (const a of macc.values()) {
    const qty = CUMULATIVE.has(a.metric) ? a._sum : a._sum / a._n;
    add(`${a.metric}:${a.date}`, { kind: 'metric', metric: a.metric, date: a.date, qty, units: a.units, source: a.source });
  }
  for (const [day, a] of sacc) {
    const asleep = a.core + a.deep + a.rem + a.asleepUnspec;
    const inBed = asleep + a.awake + a.inBedOnly;
    add(`sleep:${day}`, {
      kind: 'sleep', date: day,
      inBed, asleep, core: a.core, deep: a.deep, rem: a.rem, awake: a.awake,
      sleepStart: a.sleepStart ?? null, sleepEnd: a.sleepEnd ?? null,
      units: 'hr', source: a.source,
    });
  }

  // ── workouts: physiological record (HR, calories, duration). Kept in full —
  //    LiftLog owns the lifts; the agent reconciles by start time. ───────────────
  for (const w of (root.workouts ?? []) as any[]) {
    const start = pick(w, 'start', 'startDate', 'startTime');
    if (!start) continue;
    const type = String(pick(w, 'name', 'type', 'workoutActivityType') ?? 'Workout');
    const end = pick(w, 'end', 'endDate', 'endTime');
    // Duration from end−start when both timestamps parse — HAE's `duration`
    // field is unit-ambiguous (usually seconds, no unit attached), and a
    // threshold heuristic mislabels anything ≤10 min. Fall back to the raw
    // field (normalised from seconds when clearly too large) only if a
    // timestamp is missing.
    let durationMin: number | null = null;
    const sMs = tsMs(start), eMs = tsMs(end);
    if (sMs != null && eMs != null && eMs > sMs) {
      durationMin = (eMs - sMs) / 60000;
    } else {
      durationMin = num(pick(w, 'duration'));
      if (durationMin != null && durationMin > 600) durationMin = durationMin / 60;
    }
    add(`workout:${String(start)}`, {
      kind: 'workout', type,
      start: String(start), end: end ?? null,
      durationMin,
      avgHr: num(pick(w, 'avgHeartRate', 'averageHeartRate', 'avgHr')),
      maxHr: num(pick(w, 'maxHeartRate', 'maximumHeartRate', 'maxHr')),
      activeCalories: num(pick(w, 'activeEnergy', 'activeEnergyBurned', 'activeCalories')),
      totalCalories: num(pick(w, 'totalEnergy', 'totalEnergyBurned', 'totalCalories')),
      distanceKm: num(pick(w, 'distance')),
    });
  }

  return rows;
}

const JSON_HEADERS = { 'content-type': 'application/json' };
const json = (obj: unknown, status = 200) => new Response(JSON.stringify(obj), { status, headers: JSON_HEADERS });

async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });

  // ── auth: shared secret ──────────────────────────────────────────────────────
  // Accept the secret from any of: Authorization: Bearer, a custom api-key header,
  // or a ?key= / ?secret= query param. The query param is the most portable —
  // some export apps don't reliably attach custom headers.
  const url = new URL(req.url);
  const auth = req.headers.get('authorization') ?? '';
  const headerToken = auth.replace(/^Bearer\s+/i, '').trim();
  const altHeader = (req.headers.get('x-api-key') || req.headers.get('x-health-key') || '').trim();
  const qpKey = (url.searchParams.get('key') || url.searchParams.get('secret') || '').trim();
  // Accept if ANY presented credential matches — a proxy that auto-attaches an
  // unrelated Authorization header must not block an otherwise valid ?key=.
  const candidates = [headerToken, altHeader, qpKey].filter(Boolean);
  if (!SECRET || !candidates.some((t) => t === SECRET)) return new Response('unauthorized', { status: 401 });
  if (!USER_ID) return new Response('server not configured (HEALTH_INGEST_USER_ID)', { status: 500 });

  let body: any;
  try { body = await req.json(); } catch { return new Response('bad json', { status: 400 }); }

  // Valid JSON with an unexpected shape (non-array metrics/data etc.) is the
  // sender's error — answer 400 so it doesn't retry forever against a 500.
  let rows: ReturnType<typeof reshape>;
  try { rows = reshape(body, USER_ID); } catch (e) {
    return json({ ok: false, error: `unrecognized payload shape: ${(e as Error).message}` }, 400);
  }
  if (!rows.length) return json({ ok: true, upserted: 0 });

  // Dedupe by id: a single upsert statement can't touch the same (user_id,id)
  // row twice, and a payload can carry repeats. Last write wins. Stamp updated_at.
  const uniq = new Map<string, any>();
  const now = new Date().toISOString();
  for (const r of rows) uniq.set(r.id, { ...r, updated_at: now });
  const stamped = [...uniq.values()];

  // Upsert straight to PostgREST (no esm.sh import). Chunk so each request stays
  // small even on a big first backfill.
  const endpoint = `${SB_URL}/rest/v1/health?on_conflict=user_id,id`;
  const headers = {
    apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
    'content-type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal',
  };
  for (let i = 0; i < stamped.length; i += 500) {
    const chunk = stamped.slice(i, i + 500);
    const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(chunk) });
    // `upserted: i` = rows committed before the failing chunk; the upsert is
    // idempotent, so the sender's full retry converges.
    if (!res.ok) return json({ ok: false, upserted: i, error: `upsert ${res.status}: ${await res.text()}` }, 500);
  }

  return json({ ok: true, upserted: stamped.length });
}

// Only start the HTTP server under Deno (the platform runtime); stay inert when
// imported by the Node test harness.
(globalThis as any).Deno?.serve?.(handler);
