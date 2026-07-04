'use strict';

// ── Phase 1 · Increment 5 — bidirectional sync (pull + merge + push) ─────────
// Local IndexedDB stays the offline working copy; Supabase is the canonical
// per-user copy. On sign-in (and via "Sync now") we PULL the cloud down, MERGE
// it into local with last-write-wins + tombstones, then PUSH local-newer rows
// up. Edits during normal use push incrementally (debounced). Reconciliation is
// id-based; concurrent edits resolve by updatedAt, deletions by tombstone.

var SYNC_DEBOUNCE_MS = 1500;
var _pushTimer  = null;
var _busy       = false;   // single lock so pull/push never overlap
var _lastSyncAt = 0;       // ms timestamp of last successful full sync

function syncEnabled() {
    return typeof authReady === 'function' && authReady();
}

function isOffline() {
    return (typeof navigator !== 'undefined') && navigator.onLine === false;
}

// Which account owns the data currently on this device? (local-only marker)
function getLocalOwner() { try { return localStorage.getItem('pb_owner_uid') || null; } catch (e) { return null; } }
function setLocalOwner(uid) { try { localStorage.setItem('pb_owner_uid', uid); } catch (e) {} }

// Drop this device's local data + sync bookkeeping (used when a DIFFERENT
// account signs in, so one user's data never leaks into another's account).
async function wipeLocalForSwitch() {
    for (var i = 0; i < STORES.length; i++) await dbClear(STORES[i]);
    await dbClear('_tombstones');
    await dbClear('_pending');
}

async function resolveUid() {
    if (typeof currentUser === 'function' && currentUser()) return currentUser().id;
    try {
        var u = await sb.auth.getUser();
        return (u && u.data && u.data.user) ? u.data.user.id : null;
    } catch (e) { return null; }
}

function setSyncStatus(text) {
    var el = document.getElementById('sync-status');
    if (el) el.textContent = text;
}

function errText(e) {
    if (!e) return 'unknown error';
    return e.message || e.error_description || e.hint || e.code || JSON.stringify(e);
}

// Compare sync timestamps numerically. Local stamps are `toISOString()` (…Z)
// while PostgREST echoes timestamptz as offset form (…+00:00); lexicographic
// comparison of the two formats misorders ties, so parse to epoch ms.
function tsMs(s) {
    var t = Date.parse(s || '');
    return isNaN(t) ? 0 : t;
}

function rowForRecord(rec, uid) {
    return { id: rec.id, user_id: uid, data: rec, updated_at: rec.updatedAt || nowISO(), deleted: false };
}
function rowForTombstone(t, uid) {
    return { id: t.id, user_id: uid, data: {}, updated_at: t.updatedAt || nowISO(), deleted: true };
}

// ── PULL + MERGE ─────────────────────────────────────────────────────────────
// Apply remote rows to local with raw writes (so merged-in cloud data is NOT
// re-marked dirty). Returns the number of local changes applied.
async function _pullAll(uid) {
    var tombs = await dbGetTombstones();
    var tombByKey = {};
    tombs.forEach(function(t) { tombByKey[t.key] = t; });

    var applied = 0;
    for (var i = 0; i < STORES.length; i++) {
        var store = STORES[i];
        var res = await sb.from(store).select('id,data,updated_at,deleted');
        if (res.error) throw res.error;
        var rows = res.data || [];
        for (var r = 0; r < rows.length; r++) {
            applied += await _mergeRemoteRow(store, rows[r], tombByKey);
        }
    }
    return applied;
}

// Reconcile one remote row against the local copy. Returns 1 if local changed.
async function _mergeRemoteRow(store, row, tombByKey) {
    var id       = row.id;
    var remoteTs = row.updated_at || '';
    var key      = store + ':' + id;
    var localRec = await dbGet(store, id);
    var localTomb = tombByKey[key];

    if (row.deleted) {
        // Cloud says this record was deleted.
        if (localRec) {
            var lts = localRec.updatedAt || '';
            if (tsMs(remoteTs) >= tsMs(lts)) { await dbDelete(store, id, { raw: true }); return 1; }
        }
        return 0; // already absent, or local edit is newer (will push & resurrect)
    }

    // Cloud has a live record.
    if (localTomb) {
        // Locally deleted but not yet pushed.
        if (tsMs(localTomb.updatedAt) > tsMs(remoteTs)) return 0;   // local delete wins
        await dbPut(store, row.data, { raw: true });    // cloud is newer → resurrect
        await dbClearTombstone(key);
        return 1;
    }

    if (!localRec) { await dbPut(store, row.data, { raw: true }); return 1; } // new from cloud

    var localTs = localRec.updatedAt || '';
    if (tsMs(remoteTs) > tsMs(localTs)) { await dbPut(store, row.data, { raw: true }); return 1; } // cloud newer
    return 0; // local newer/equal → keep (pushed below if dirty)
}

// ── PUSH ─────────────────────────────────────────────────────────────────────
// Full upload of the local dataset (adopts pre-existing local data on first
// sign-in; idempotent thereafter). Returns count uploaded.
async function _pushAll(uid) {
    var pendBefore = await dbGetPending();
    var count = 0;

    for (var i = 0; i < STORES.length; i++) {
        var store = STORES[i];
        var recs  = await dbGetAll(store);
        if (!recs.length) continue;
        var rows = recs.map(function(r) { return rowForRecord(r, uid); });
        var res  = await sb.from(store).upsert(rows, { onConflict: 'user_id,id' });
        if (res.error) throw res.error;
        count += rows.length;
    }

    var tombs   = await dbGetTombstones();
    var byStore = {};
    tombs.forEach(function(t) { (byStore[t.store] = byStore[t.store] || []).push(rowForTombstone(t, uid)); });
    for (var s in byStore) {
        if (!byStore.hasOwnProperty(s)) continue;
        var rt = await sb.from(s).upsert(byStore[s], { onConflict: 'user_id,id' });
        if (rt.error) throw rt.error;
        count += byStore[s].length;
    }

    // Only clear entries that weren't re-dirtied while the network upserts were
    // in flight — an edit during the push re-stamps its pending entry's `t`.
    for (var j = 0; j < pendBefore.length; j++) {
        var cur = await dbGet('_pending', pendBefore[j].key);
        if (cur && cur.t && pendBefore[j].t && cur.t > pendBefore[j].t) continue;
        await dbClearPending(pendBefore[j].key);
    }
    return count;
}

// Incremental upload of only records changed since the last push.
async function _pushPending(uid) {
    var pend = await dbGetPending();
    if (!pend.length) return 0;
    var count = 0;
    for (var i = 0; i < pend.length; i++) {
        var p = pend[i], row;
        if (p.op === 'delete') {
            // Use the tombstone's own timestamp — stamping push time would let
            // an offline delete beat edits other devices made after it.
            var tomb = await dbGet('_tombstones', p.key);
            row = rowForTombstone(tomb || { id: p.id }, uid);
        } else {
            var rec = await dbGet(p.store, p.id);
            if (!rec) { await dbClearPending(p.key); continue; }
            row = rowForRecord(rec, uid);
        }
        var res = await sb.from(p.store).upsert([row], { onConflict: 'user_id,id' });
        if (res.error) throw res.error;          // leave pending → retried next nudge
        var cur = await dbGet('_pending', p.key);
        if (cur && cur.t && p.t && cur.t > p.t) continue; // re-dirtied mid-push
        await dbClearPending(p.key);
        count++;
    }
    return count;
}

// Refresh the in-memory app state + UI after a pull mutates IndexedDB.
async function reloadLocalUI() {
    if (typeof loadAllData === 'function') await loadAllData();
    if (typeof applyTheme === 'function') { try { applyTheme(); } catch (e) {} }
    if (typeof initPeptideDropdown === 'function') { try { initPeptideDropdown(); } catch (e) {} }
    if (typeof renderAll === 'function') { try { renderAll(); } catch (e) {} }
    if (typeof renderProtocolTemplatesList === 'function') { try { renderProtocolTemplatesList(); } catch (e) {} }
}

// ── PUBLIC ENTRY POINTS ──────────────────────────────────────────────────────

// Full reconcile: pull → merge → refresh UI → push. Used on sign-in and "Sync now".
async function fullSync() {
    if (!syncEnabled() || _busy) return;
    if (isOffline()) { setSyncStatus('Offline — will sync when reconnected'); return; }
    _busy = true;
    try {
        var uid = await resolveUid();
        if (!uid) { setSyncStatus('Not signed in — sign in to sync.'); return; }

        // Account-switch guard: if this device's data belongs to a different
        // account, wipe it before pulling so it can't leak into this account.
        var owner = getLocalOwner();
        if (owner && owner !== uid) {
            setSyncStatus('Switching account…');
            await wipeLocalForSwitch();
            // Claim the device NOW — if the pull below fails, the next sync
            // must not see the old owner and wipe this account's fresh data.
            setLocalOwner(uid);
            await reloadLocalUI();
        }

        setSyncStatus('Syncing…');
        var pulled = await _pullAll(uid);
        if (pulled) await reloadLocalUI();
        var pushed = await _pushAll(uid);

        setLocalOwner(uid);
        _lastSyncAt = Date.now();
        setSyncStatus('Synced ✓' + (pulled ? (' — restored ' + pulled) : '') +
                      (pushed ? (', sent ' + pushed) : (pulled ? '' : ' — up to date')));
    } catch (e) {
        console.warn('[sync] fullSync failed:', e);
        setSyncStatus('Sync error: ' + errText(e));
    } finally {
        _busy = false;
    }
}

// Incremental push of local edits (debounced via onLocalChange).
async function pushChanges() {
    if (!syncEnabled()) return;
    if (_busy) { onLocalChange(); return; }  // sync in flight — re-arm, don't drop
    if (isOffline()) { setSyncStatus('Offline — changes saved, will sync later'); return; }
    _busy = true;
    var deferToFull = false;
    try {
        var uid = await resolveUid();
        if (!uid) { setSyncStatus('Signed out — changes saved on this device only'); return; }
        // Unowned device (first sign-in) or a different account's data → both
        // need the full reconcile (which adopts/wipes and sets the owner), not
        // an incremental push that could adopt data into the wrong account.
        // NOTE: no `return` here — returning inside try would skip the
        // `if (deferToFull)` call after the finally block.
        var owner = getLocalOwner();
        if (owner !== uid) {
            deferToFull = true;
        } else {
            var n = await _pushPending(uid);
            if (n) setSyncStatus('Backed up ✓');
        }
    } catch (e) {
        console.warn('[sync] pushChanges failed:', e);
        setSyncStatus('Sync error: ' + errText(e));
    } finally {
        _busy = false;
    }
    if (deferToFull) fullSync();
}

// Manual button.
function forceSync() {
    if (!syncEnabled()) { setSyncStatus('Sync unavailable (offline?).'); return; }
    fullSync();
}

// Permanently delete the signed-in user's cloud data (RLS scopes writes to
// their own rows). Used by "Delete all my data". Rows are blanked and
// tombstoned rather than hard-deleted: other signed-in devices only learn
// about deletions from tombstones — hard-deleted rows would leave their local
// copies intact and be silently re-uploaded on their next sync.
async function deleteAccountData() {
    var uid = await resolveUid();
    if (!uid) throw new Error('Not signed in');
    var ts = nowISO();
    for (var i = 0; i < STORES.length; i++) {
        var res = await sb.from(STORES[i])
            .update({ data: {}, deleted: true, updated_at: ts })
            .eq('user_id', uid);
        if (res.error) throw res.error;
    }
}

// db.js calls this after any local data write/delete.
function onLocalChange() {
    if (!syncEnabled()) return;
    clearTimeout(_pushTimer);
    _pushTimer = setTimeout(function() { pushChanges(); }, SYNC_DEBOUNCE_MS);
}

// auth.js calls this when a session becomes available (sign-in or returning).
function onAuthReady(user, event) {
    if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') fullSync();
}

// ── Auto-sync triggers ───────────────────────────────────────────────────────
// Reconnect: flush + reconcile as soon as the network comes back.
// Foreground: reconcile when the app becomes visible again, throttled so it
// doesn't run on every quick tab switch.
if (typeof window !== 'undefined') {
    window.addEventListener('online', function() { if (syncEnabled()) fullSync(); });
    if (typeof document !== 'undefined' && document.addEventListener) {
        document.addEventListener('visibilitychange', function() {
            if (document.visibilityState === 'visible' && syncEnabled() && !isOffline()
                && (Date.now() - _lastSyncAt > 30000)) {
                fullSync();
            }
        });
    }
}
