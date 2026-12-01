'use strict';

// ── REDESIGN: Today card (stack check-in), Stack tab, easy add, sites ──
// Loaded BEFORE app.js; everything here is called at runtime, after app.js
// has defined appData and its helpers.

var RD_AREAS = ['Glute', 'Abdomen', 'Thigh', 'Deltoid'];
var RD_SLOTS = [
    { key: 'morning', label: 'Morning stack', short: 'Morning',  time: '07:00' },
    { key: 'midday',  label: 'Midday stack',  short: 'Midday',   time: '12:00' },
    { key: 'bedtime', label: 'Bedtime stack', short: 'Bedtime',  time: '21:00' },
    { key: 'any',     label: "Today's stack", short: 'Any time', time: '' }
];
var RD_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var RD_COMMON = ['BPC-157', 'TB-500', 'Tirzepatide', 'Retatrutide', 'GHK-Cu', 'CJC-1295 + Ipamorelin Blend', 'Semaglutide', 'NAD+'];

// off: items left out of this log · amt: today-only amounts · last: undo info
var RD  = { off: {}, amt: {}, edit: null, pick: false, site: null, last: null, busy: false };
var RDA = { editId: null, name: '', units: 10, when: 0, freq: 'daily', days: { 1: true, 3: true, 5: true }, q: '', err: '' };
var RDL = { id: null, date: null, site: null };   // single-dose log sheet

function rdEl(id) { return document.getElementById(id); }
function rdNum(n) { return parseFloat((+n).toFixed(2)); }
function rdSlotKey(time) {
    if (!time) return 'any';
    var h = parseInt(time, 10);
    if (isNaN(h)) return 'any';
    return h < 11 ? 'morning' : h < 17 ? 'midday' : 'bedtime';
}
function rdPeptideSlot(p) {
    var s = effectiveSchedule(p) || {};
    return rdSlotKey((s.times && s.times[0]) || s.time || '');
}
function rdDateMinus(dateStr, n) {
    var d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() - n);
    return localDateStr(d);
}

// Supply tracking: an explicit choice wins; otherwise it stays on only for
// people who already track vials, and is off for everyone new.
function rdTrackOn() {
    var s = appData.settings && appData.settings.trackSupply;
    if (typeof s === 'boolean') return s;
    return (appData.peptides || []).some(function (p) { return p.trackingMode === 'full'; });
}
function rdPaused(p) { return peptidePausedOn(p, localDateStr()); }
function rdAsNeeded(p) { return (effectiveSchedule(p) || {}).mode === 'random'; }

// ── Sites ────────────────────────────────────────────────────
function rdSites() {
    var s = appData.settings && appData.settings.sites;
    var out = Array.isArray(s) ? s.filter(function (a) { return RD_AREAS.indexOf(a) > -1; }) : [];
    return out.length ? out : ['Glute'];
}
function rdParseSite(site) {
    var m = /^(\w+) - (Left|Right)$/.exec(site || '');
    return m ? { area: m[1], side: m[2] } : null;
}
// Next site: the user's pick for this log, else the opposite side of the last one.
function rdNextSite() {
    var areas = rdSites();
    var cur = rdParseSite(RD.site);
    if (cur && areas.indexOf(cur.area) > -1) return RD.site;
    var last = null;
    (appData.doses || []).forEach(function (d) {
        var ps = rdParseSite(d.site);
        if (!ps || areas.indexOf(ps.area) < 0) return;
        var stamp = d.loggedAt || (d.date + 'T' + (d.time || '00:00'));
        if (!last || stamp > last.stamp) last = { stamp: stamp, area: ps.area, side: ps.side };
    });
    if (!last) return areas[0] + ' - Left';
    return last.area + ' - ' + (last.side === 'Left' ? 'Right' : 'Left');
}

// ── Skipped-for-today (per device) ───────────────────────────
function rdSkipped() {
    try {
        var o = JSON.parse(localStorage.getItem('pb_skipped') || '{}');
        return (o.date === localDateStr() && Array.isArray(o.keys)) ? o.keys : [];
    } catch (e) { return []; }
}
function rdSetSkipped(keys) {
    localStorage.setItem('pb_skipped', JSON.stringify({ date: localDateStr(), keys: keys }));
}

// ── Amounts ──────────────────────────────────────────────────
function rdBaseAmt(p) { return dispAmt(p.dailyDose, p) || 0; }
function rdStep(p) {
    var du = dispUnit(p), base = rdBaseAmt(p);
    if (du === 'mg')  return base < 1 ? 0.05 : 0.25;
    if (du === 'mL')  return 0.05;
    if (du === 'mcg') return base >= 500 ? 50 : base >= 100 ? 25 : 10;
    return 1; // units, IU
}
// Syringe units for an amount (display unit) when a vial has been mixed.
function rdSyringeUnits(p, amt) {
    if (p.unit === 'units') return amt;
    var ri = calcReconInfo(p);
    if (!ri || !ri.unitsPerMl) return null;
    var stored = (p.displayUnit === 'mg' && p.unit === 'mg') ? amt * 1000 : amt;
    return (p.unit === 'mL') ? stored * 100 : stored / ri.unitsPerMl * 100;
}
// How amounts are shown and stepped: in syringe units whenever they can be
// worked out (units peptides, or a mixed vial), else in the display unit.
// `per` = display-unit amount per one shown step-unit.
function rdShow(p) {
    if (p.unit === 'units') return { per: 1, label: 'units', step: 1 };
    var u1 = rdSyringeUnits(p, 1);
    if (u1 != null && u1 > 0) return { per: 1 / u1, label: 'units', step: 1 };
    return { per: 1, label: dispUnit(p), step: rdStep(p) };
}
function rdToShown(p, amt)  { return rdNum(amt / rdShow(p).per); }
function rdFromShown(p, v)  { return parseFloat((v * rdShow(p).per).toFixed(4)); }
function rdAmtLabel(p, amt) {
    var u = rdSyringeUnits(p, amt);
    if (u != null) return rdNum(u) + ' units';
    return rdNum(amt) + ' ' + dispUnit(p);
}
function rdFreqText(p) {
    var s = effectiveSchedule(p);
    if (!s) return 'no schedule';
    if (s.mode === 'daily') return 'every day';
    if (s.mode === 'random') return 'as needed';
    if (s.mode === 'everyN') return 'every ' + (s.everyN || 2) + ' days';
    if (s.mode === 'specificDays') {
        var d = (s.days || []).slice().sort();
        if (d.join() === '1,2,3,4,5') return 'weekdays';
        return d.map(function (i) { return RD_DOW[i]; }).join(', ') || 'no days';
    }
    return '';
}

// ── TODAY ────────────────────────────────────────────────────
function rdTodayGroups() {
    var skipped = rdSkipped();
    var by = {};
    getTodaysSchedule().forEach(function (it) {
        if (rdAsNeeded(it.peptide)) return;
        var key = rdSlotKey(it.time);
        it.key = it.peptide.id + '|' + it.slotIndex;
        it.skipped = !it.taken && skipped.indexOf(it.key) > -1;
        (by[key] = by[key] || []).push(it);
    });
    return RD_SLOTS.filter(function (s) { return by[s.key]; }).map(function (s) {
        var items = by[s.key];
        return {
            key: s.key, label: s.label, time: s.time, items: items,
            rem: items.filter(function (i) { return !i.taken && !i.skipped; })
        };
    });
}

function rdRenderToday() {
    var hero = rdEl('rd-hero');
    if (!hero) return;
    var dateEl = rdEl('rd-date');
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });

    var groups = rdTodayGroups();
    var cur = groups.filter(function (g) { return g.rem.length; })[0];
    var html = '';

    if (!(appData.peptides || []).length) {
        hero.className = 'rd-hero';
        html = '<div class="rd-k">Welcome</div><div class="rd-title">Start your stack</div>' +
               '<p class="rd-hint">Add what you take and how many units. That is all it needs.</p>' +
               '<button class="rd-log" type="button" data-rd="add">Add a peptide</button>';
    } else if (!groups.length) {
        hero.className = 'rd-hero rd-clear';
        html = '<div class="rd-k">Today</div><div class="rd-title">Nothing scheduled</div>' +
               '<p class="rd-hint">Rest day. Enjoy it.</p>';
    } else if (!cur) {
        var n = 0; groups.forEach(function (g) { g.items.forEach(function (i) { if (i.taken) n++; }); });
        hero.className = 'rd-hero rd-clear';
        html = '<div class="rd-k">All done</div><div class="rd-title">See you tomorrow</div>' +
               '<p class="rd-hint">' + n + (n === 1 ? ' dose' : ' doses') + ' logged today.</p>';
    } else {
        hero.className = 'rd-hero';
        var areas = rdSites(), site = rdNextSite(), ps = rdParseSite(site);
        var picked = cur.rem.filter(function (i) { return !RD.off[i.key]; });
        var first = groups[0] === cur && cur.rem.length === cur.items.length;
        var title = cur.rem.length < cur.items.length ? cur.label + ' · ' + cur.rem.length + ' left' : cur.label;
        html = '<div class="rd-k">' + (first ? 'Ready now' : 'Next') + (cur.time ? ' · ' + ldFormatTime12(cur.time) : '') + '</div>' +
               '<div class="rd-title">' + title + '</div><ul class="rd-stack">' +
            cur.rem.map(function (it) {
                var p = it.peptide, base = rdBaseAmt(p);
                var amt = RD.amt[it.key] == null ? base : RD.amt[it.key];
                var right;
                if (!base) {
                    right = '<button type="button" class="rd-units" data-rd="editpep" data-id="' + p.id + '">Set dose</button>';
                } else if (RD.edit === it.key) {
                    right = '<span class="rd-step"><button type="button" data-rd="step" data-s="-1" data-k="' + it.key + '" aria-label="Less">−</button>' +
                            '<b>' + rdToShown(p, amt) + ' ' + rdShow(p).label + '</b>' +
                            '<button type="button" data-rd="step" data-s="1" data-k="' + it.key + '" aria-label="More">+</button></span>';
                } else {
                    var chg = Math.abs(amt - base) > 1e-6;
                    right = '<button type="button" class="rd-units' + (chg ? ' rd-chg' : '') + '" data-rd="units" data-k="' + it.key + '">' +
                            rdAmtLabel(p, amt) + (chg ? ' · today' : '') + '</button>';
                }
                return '<li><button type="button" class="rd-pick" data-rd="pick" data-k="' + it.key + '" aria-pressed="' + !RD.off[it.key] + '"><i>✓</i>' +
                       '<span>' + escapeHtml(p.name) + '</span></button>' + right + '</li>';
            }).join('') + '</ul>' +
            '<div class="rd-hint">Tap a name to leave it out. Tap an amount to change it for today.</div>' +
            '<button type="button" class="rd-site" data-rd="site">' + ps.area + ' · ' + ps.side + (areas.length > 1 ? '  ▾' : '  ⇄') + '</button>';
        if (RD.pick && areas.length > 1) {
            html += '<div class="rd-sgrid">' + areas.map(function (a) {
                return ['Left', 'Right'].map(function (sd) {
                    var v = a + ' - ' + sd;
                    return '<button type="button" data-rd="setsite" data-v="' + v + '" aria-pressed="' + (v === site) + '">' + a + ' · ' + sd + '</button>';
                }).join('');
            }).join('') + '</div>';
        }
        var nP = picked.length, nR = cur.rem.length;
        html += '<button type="button" class="rd-log" data-rd="log">' +
            (nP === 0 ? 'Skip these today' : nP < nR ? 'Log ' + nP + ' of ' + nR : nP > 1 ? 'Log all ' + nP : 'Log dose') + '</button>';
    }
    hero.innerHTML = html;

    // Done rows, one per stack that has anything logged or skipped
    var done = rdEl('rd-done');
    if (done) {
        done.innerHTML = groups.map(function (g) {
            var taken = g.items.filter(function (i) { return i.taken; });
            var skip  = g.items.filter(function (i) { return i.skipped; });
            if (!taken.length && !skip.length) return '';
            var siteTxt = '';
            if (taken.length) {
                var d = (appData.doses || []).find(function (x) { return x.id === taken[taken.length - 1].doseId; });
                if (d && d.site) siteTxt = ' · ' + escapeHtml(d.site.replace(' - ', ' '));
            }
            var sub = taken.length
                ? taken.length + ' of ' + g.items.length + ' logged' + siteTxt + (skip.length ? ' · ' + skip.length + ' skipped' : '')
                : 'Skipped today';
            var undo = (RD.last && RD.last.slot === g.key) ? '<button type="button" class="rd-undo" data-rd="undo">Undo</button>' : '';
            return '<div class="rd-row"><span class="rd-okdot' + (taken.length ? '' : ' rd-mutedot') + '">' + (taken.length ? '✓' : '–') + '</span>' +
                   '<div class="rd-row-main"><div class="rd-row-name">' + g.label + '</div><div class="rd-row-sub">' + sub + '</div></div>' + undo + '</div>';
        }).join('');
    }

    // As-needed peptides: never part of "Log all", one tap each when taken
    var opt = rdEl('rd-opt');
    if (opt) {
        var today = localDateStr();
        var extra = (appData.peptides || []).filter(function (p) { return rdAsNeeded(p) && isScheduledOn(p, today) && rdBaseAmt(p); });
        opt.innerHTML = extra.map(function (p) {
            var n = (appData.doses || []).filter(function (d) { return d.peptideId === p.id && d.date === today; }).length;
            return '<div class="rd-row"><span class="rd-dot" style="background:' + getPeptideColor(p) + '"></span>' +
                   '<div class="rd-row-main"><div class="rd-row-name">' + escapeHtml(p.name) + '</div><div class="rd-row-sub">' +
                   rdAmtLabel(p, rdBaseAmt(p)) + ' · as needed' + (n ? ' · logged today' + (n > 1 ? ' ×' + n : '') : '') + '</div></div>' +
                   '<button type="button" class="rd-ghost" data-rd="logone" data-id="' + p.id + '">' + (n ? 'Log again' : 'Log') + '</button></div>';
        }).join('');
    }

    // Yesterday catch-up: only when a whole scheduled day went unlogged
    var c = rdEl('rd-catch');
    if (c) {
        var y = rdDateMinus(localDateStr(), 1);
        var missed = rdMissedFor(y);
        c.innerHTML = (missed.length && localStorage.getItem('pb_catch') !== y)
            ? '<div class="rd-row rd-catch"><div class="rd-row-main"><div class="rd-row-name">Yesterday wasn\'t logged</div>' +
              '<div class="rd-row-sub">No backlog. One tap settles it.</div></div>' +
              '<div class="rd-acts"><button type="button" class="rd-ghost" data-rd="catchsame">Same as usual</button>' +
              '<button type="button" class="rd-ghost" data-rd="catchskip">Skip</button></div></div>'
            : '';
    }
    rdRenderStack();
}

// Scheduled items for a past day that had nothing logged at all.
function rdMissedFor(dateStr) {
    if ((appData.doses || []).some(function (d) { return d.date === dateStr; })) return [];
    return getScheduleForDay(dateStr).filter(function (it) {
        var p = it.peptide;
        return !rdAsNeeded(p) && p.dailyDose && p.createdAt && localDateStr(new Date(p.createdAt)) <= dateStr;
    });
}

function rdRefresh() {
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    renderHistory();
    renderSupply();
    renderLogDosePlate();
    checkLowStockNotification();
}

async function rdLog() {
    if (RD.busy) return;
    var cur = rdTodayGroups().filter(function (g) { return g.rem.length; })[0];
    if (!cur) return;
    var picked = cur.rem.filter(function (i) { return !RD.off[i.key]; });
    if (!picked.length) {
        var keys = cur.rem.map(function (i) { return i.key; });
        rdSetSkipped(rdSkipped().concat(keys));
        RD.last = { slot: cur.key, skip: keys, snaps: [] };
    } else {
        RD.busy = true;
        var site = rdNextSite(), snaps = [];
        try {
            for (var i = 0; i < picked.length; i++) {
                var it = picked[i], p = it.peptide, over = RD.amt[it.key];
                if (!rdBaseAmt(p)) continue;
                if (over != null && Math.abs(over - rdBaseAmt(p)) < 1e-6) over = null;
                var snap = await quickLogDose(p.id, null, site, null, over != null ? over : null, over != null ? dispUnit(p) : null, { silent: true });
                if (snap) snaps.push(snap);
            }
        } finally { RD.busy = false; }
        RD.last = { slot: cur.key, skip: [], snaps: snaps };
    }
    RD.off = {}; RD.amt = {}; RD.edit = null; RD.pick = false; RD.site = null;
    rdRefresh();
}

async function rdUndo() {
    var last = RD.last;
    if (!last || RD.busy) return;
    RD.busy = true;
    try {
        for (var i = last.snaps.length - 1; i >= 0; i--) await revertLoggedDose(last.snaps[i]);
        if (last.skip.length) rdSetSkipped(rdSkipped().filter(function (k) { return last.skip.indexOf(k) < 0; }));
    } finally { RD.busy = false; }
    if (typeof logDoseState !== 'undefined') logDoseState.lastSnapshot = null;
    RD.last = null;
    rdRefresh();
}

// One-tap log (as-needed rows on Today).
async function rdQuickOne(peptideId) {
    await quickLogDose(peptideId, null, rdNextSite(), null, null, null, { silent: true });
    rdRefresh();
}

// Single-dose sheet from the calendar's day detail: pick the amount and the
// site BEFORE logging (today or a missed past day).
function rdLogOne(peptideId, dateStr) {
    var p = (appData.peptides || []).find(function (x) { return x.id === peptideId; });
    if (!p) return;
    var isToday = !dateStr || dateStr === localDateStr();
    RDL = { id: p.id, date: isToday ? null : dateStr, site: isToday ? rdNextSite() : null };
    rdEl('rd-log-title').textContent = p.name;
    rdEl('rd-log-when').textContent = isToday ? 'Today'
        : new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    rdEl('rd-log-amt').value = rdBaseAmt(p) ? rdToShown(p, rdBaseAmt(p)) : '';
    rdEl('rd-log-unit').textContent = rdShow(p).label;
    rdRenderLogSheet();
    rdEl('rd-log-modal').classList.add('active');
}
function rdRenderLogSheet() {
    rdEl('rd-log-sites').innerHTML = rdSites().map(function (a) {
        return ['Left', 'Right'].map(function (sd) {
            var v = a + ' - ' + sd;
            return '<button type="button" data-rd="logsite" data-v="' + v + '" aria-pressed="' + (v === RDL.site) + '">' + a + ' · ' + sd + '</button>';
        }).join('');
    }).join('');
    var err = rdEl('rd-log-err');
    err.textContent = RDL.err || ''; err.style.display = RDL.err ? 'block' : 'none';
}
async function rdSaveLog() {
    var p = (appData.peptides || []).find(function (x) { return x.id === RDL.id; });
    if (!p) return;
    var shown = parseFloat(rdEl('rd-log-amt').value);
    if (!(shown > 0)) { RDL.err = 'Enter an amount.'; rdRenderLogSheet(); return; }
    var amt = rdFromShown(p, shown), base = rdBaseAmt(p);
    var same = base && Math.abs(amt - base) < 1e-6;
    closeModal('rd-log-modal');
    await quickLogDose(p.id, null, RDL.site, RDL.date, same ? null : amt, same ? null : dispUnit(p), { silent: true });
    rdRefresh();
}

async function rdCatchSame() {
    var y = rdDateMinus(localDateStr(), 1), missed = rdMissedFor(y);
    for (var i = 0; i < missed.length; i++) {
        await quickLogDose(missed[i].peptide.id, missed[i].time || null, null, y, null, null, { silent: true });
    }
    rdRefresh();
}

// ── STACK TAB ────────────────────────────────────────────────
function rdRenderStack() {
    var box = rdEl('rd-stack-groups');
    if (!box) return;
    var peps = appData.peptides || [];
    if (!peps.length) {
        box.innerHTML = '<p class="rd-empty">Nothing in your stack yet.</p>';
    } else {
        box.innerHTML = RD_SLOTS.map(function (s) {
            var items = peps.filter(function (p) { return rdPeptideSlot(p) === s.key; });
            if (!items.length) return '';
            return '<div class="rd-sect">' + s.short + (s.time ? ' · ' + ldFormatTime12(s.time) : '') + '</div>' + items.map(function (p) {
                var base = rdBaseAmt(p);
                var paused = rdPaused(p);
                var sub = (base ? rdAmtLabel(p, base) : 'no dose set') + ' · ' + (paused ? 'paused' : rdFreqText(p));
                return '<div class="rd-row' + (paused ? ' rd-paused' : '') + '">' +
                    '<span class="rd-dot" style="background:' + getPeptideColor(p) + '"></span>' +
                    '<button type="button" class="rd-row-main rd-tap" data-rd="editpep" data-id="' + p.id + '">' +
                        '<div class="rd-row-name">' + escapeHtml(p.name) + '</div><div class="rd-row-sub">' + sub + '</div></button>' +
                    (paused ? '<button type="button" class="rd-undo" data-rd="remove" data-id="' + p.id + '">Remove</button>' : '') +
                    '<button type="button" class="rd-sw" data-rd="pause" data-id="' + p.id + '" aria-pressed="' + !paused + '" aria-label="Taking ' + escapeHtml(p.name) + '"></button></div>';
            }).join('');
        }).join('');
    }
    var on = rdTrackOn();
    var sw = rdEl('rd-track');
    if (sw) sw.setAttribute('aria-pressed', String(on));
    var note = rdEl('rd-track-note');
    if (note) note.textContent = on ? 'On. The Supply tab is back in the bar.' : 'Off. No vial sizes, water or stock counts to enter.';
}

function rdApplyNav() {
    var on = rdTrackOn();
    document.querySelectorAll('.bnav-btn[data-tab="supply"], #desktop-tabs [data-tab="supply"]').forEach(function (b) {
        b.style.display = on ? '' : 'none';
    });
    if (!on && typeof currentTab !== 'undefined' && currentTab === 'supply') switchTab('stack');
}

function rdRenderSites() {
    var box = rdEl('rd-sites-list');
    if (!box) return;
    var on = rdSites();
    box.innerHTML = RD_AREAS.map(function (a) {
        return '<div class="rd-row"><div class="rd-row-main"><div class="rd-row-name">' + a + '</div><div class="rd-row-sub">Left and right</div></div>' +
               '<button type="button" class="rd-sw" data-rd="sitetoggle" data-a="' + a + '" aria-pressed="' + (on.indexOf(a) > -1) + '" aria-label="Use ' + a + '"></button></div>';
    }).join('');
}

// ── ADD A PEPTIDE ────────────────────────────────────────────
function rdOpenAdd() {
    RDA = { editId: null, name: '', units: 10, when: 0, freq: 'daily', days: { 1: true, 3: true, 5: true }, q: '', err: '' };
    rdEl('rd-add-q').value = '';
    rdEl('rd-add-units').value = 10;
    rdRenderAdd();
    rdEl('rd-add-modal').classList.add('active');
}
// Same sheet, editing an existing peptide: usual amount, when, how often.
function rdOpenEdit(id) {
    var p = (appData.peptides || []).find(function (x) { return x.id === id; });
    if (!p) return;
    var s = effectiveSchedule(p) || {}, days = {};
    (s.days || []).forEach(function (d) { days[d] = true; });
    var slot = rdPeptideSlot(p), when = 3;
    RD_SLOTS.forEach(function (x, i) { if (x.key === slot) when = i; });
    RDA = {
        editId: id, name: p.name, when: when, q: '', err: '', days: days,
        freq: s.mode === 'random' ? 'asneeded' : s.mode === 'everyN' ? 'everyn'
            : s.mode === 'specificDays' ? ((s.days || []).slice().sort().join() === '1,2,3,4,5' ? 'weekdays' : 'pick') : 'daily'
    };
    rdEl('rd-add-units').value = rdBaseAmt(p) ? rdToShown(p, rdBaseAmt(p)) : '';
    rdRenderAdd();
    rdEl('rd-add-modal').classList.add('active');
}
function rdRenderAdd() {
    var ep = RDA.editId ? (appData.peptides || []).find(function (x) { return x.id === RDA.editId; }) : null;
    rdEl('rd-add-title').textContent = ep ? ep.name : 'Add a peptide';
    rdEl('rd-add-nameq').style.display = ep ? 'none' : '';
    rdEl('rd-add-more').style.display = ep ? '' : 'none';
    rdEl('rd-add-unitlabel').textContent = ep ? rdShow(ep).label : 'units';
    rdEl('rd-add-amtq').textContent = ep ? 'Your usual amount' : 'How much do you draw?';
    rdEl('rd-add-tiny').style.display = ep ? 'none' : '';
    var q = RDA.q.trim(), ql = q.toLowerCase();
    var list = ql
        ? PEPTIDE_NAMES.filter(function (n) { return n.toLowerCase().indexOf(ql) > -1; }).slice(0, 8)
        : RD_COMMON.filter(function (n) { return PEPTIDE_NAMES.indexOf(n) > -1; });
    if (RDA.name && list.indexOf(RDA.name) < 0 && PEPTIDE_NAMES.indexOf(RDA.name) > -1) list.unshift(RDA.name);
    var exact = PEPTIDE_NAMES.some(function (n) { return n.toLowerCase() === ql; });
    rdEl('rd-add-names').innerHTML = list.map(function (n) {
        return '<button type="button" data-rd="addname" data-n="' + escapeHtml(n) + '" aria-pressed="' + (RDA.name === n) + '">' + escapeHtml(n) + '</button>';
    }).join('') + (q && !exact ? '<button type="button" data-rd="addname" data-n="' + escapeHtml(q) + '" aria-pressed="' + (RDA.name === q) + '">Use “' + escapeHtml(q) + '”</button>' : '');
    rdEl('rd-add-rest').style.display = RDA.name ? 'flex' : 'none';
    rdEl('rd-add-when').innerHTML = RD_SLOTS.slice(0, ep ? 4 : 3).map(function (s, i) {
        return '<button type="button" data-rd="addwhen" data-w="' + i + '" aria-pressed="' + (RDA.when === i) + '">' + s.short + '</button>';
    }).join('');
    var freqs = [['daily', 'Every day'], ['weekdays', 'Weekdays'], ['pick', 'Pick days']];
    if (ep) freqs.push(['asneeded', 'As needed']);
    if (ep && (effectiveSchedule(ep) || {}).mode === 'everyN') freqs.push(['everyn', 'Every ' + ((ep.schedule || {}).everyN || 2) + ' days']);
    rdEl('rd-add-freq').innerHTML = freqs.map(function (f) {
        return '<button type="button" data-rd="addfreq" data-f="' + f[0] + '" aria-pressed="' + (RDA.freq === f[0]) + '">' + f[1] + '</button>';
    }).join('');
    var days = rdEl('rd-add-days');
    days.style.display = RDA.freq === 'pick' ? 'flex' : 'none';
    days.innerHTML = RD_DOW.map(function (d, i) {
        return '<button type="button" data-rd="addday" data-d="' + i + '" aria-pressed="' + !!RDA.days[i] + '" aria-label="' + d + '">' + d.charAt(0) + '</button>';
    }).join('');
    rdEl('rd-add-save').textContent = ep ? 'Save' : 'Add to ' + RD_SLOTS[RDA.when].short.toLowerCase() + ' stack';
    var err = rdEl('rd-add-err');
    err.textContent = RDA.err; err.style.display = RDA.err ? 'block' : 'none';
}
async function rdSaveEdit() {
    var p = (appData.peptides || []).find(function (x) { return x.id === RDA.editId; });
    if (!p) return;
    var shown = parseFloat(rdEl('rd-add-units').value);
    var days = RDA.freq === 'weekdays' ? [1, 2, 3, 4, 5]
             : RDA.freq === 'pick' ? Object.keys(RDA.days).filter(function (k) { return RDA.days[k]; }).map(Number).sort()
             : [];
    RDA.err = !(shown > 0) ? 'Enter your usual amount.'
            : (RDA.freq === 'pick' && !days.length) ? 'Pick at least one day.' : '';
    if (RDA.err) { rdRenderAdd(); return; }
    var prev = JSON.stringify(p);
    p.dailyDose = toMcg(rdFromShown(p, shown), p);
    var sc = Object.assign({}, effectiveSchedule(p) || {});
    delete sc.inferred;
    if (RDA.freq === 'daily') { sc.mode = 'daily'; sc.days = []; p.dosesPerWeek = 7; }
    else if (RDA.freq === 'weekdays' || RDA.freq === 'pick') { sc.mode = 'specificDays'; sc.days = days; p.dosesPerWeek = days.length; }
    else if (RDA.freq === 'asneeded') { sc.mode = 'random'; sc.days = []; }
    // 'everyn' keeps the existing every-N schedule untouched
    if (rdPeptideSlot(p) !== RD_SLOTS[RDA.when].key) { var t = RD_SLOTS[RDA.when].time; sc.times = [t]; sc.time = t; }
    p.schedule = sc;
    try { await dbPut('peptides', p); }
    catch (e) { Object.assign(p, JSON.parse(prev)); RDA.err = 'Could not save: ' + e.message; rdRenderAdd(); return; }
    closeModal('rd-add-modal');
    RD.amt = {}; RD.edit = null;
    renderSupply();
    updateDoseDropdown();
    renderDashboard();
}
async function rdSaveAdd() {
    if (RDA.editId) return rdSaveEdit();
    var name = RDA.name.trim();
    var units = parseFloat(rdEl('rd-add-units').value);
    var days = RDA.freq === 'weekdays' ? [1, 2, 3, 4, 5]
             : RDA.freq === 'pick' ? Object.keys(RDA.days).filter(function (k) { return RDA.days[k]; }).map(Number).sort()
             : [];
    RDA.err = !name ? 'Pick a name first.'
            : !(units > 0) ? 'Enter how many units you draw.'
            : (RDA.freq === 'pick' && !days.length) ? 'Pick at least one day.'
            : (appData.peptides || []).some(function (p) { return (p.name || '').toLowerCase() === name.toLowerCase(); }) ? name + ' is already in your stack.'
            : '';
    if (RDA.err) { rdRenderAdd(); return; }
    var t = RD_SLOTS[RDA.when].time;
    var p = {
        id: genId(), name: name, mgPerVial: 0, unit: 'units', displayUnit: 'units', trackingMode: 'simple',
        vialsPerKit: 10, vialsOnHand: 0, dailyDose: units,
        dosesPerWeek: RDA.freq === 'daily' ? 7 : days.length,
        cycleDuration: 0, washoutDuration: 0, reorderThreshold: 5,
        color: PEPTIDE_COLORS[(appData.peptides || []).length % PEPTIDE_COLORS.length],
        reconstituted: null, createdAt: new Date().toISOString(),
        schedule: { mode: RDA.freq === 'daily' ? 'daily' : 'specificDays', days: days, everyN: 2, times: [t], time: t }
    };
    try { await dbPut('peptides', p); appData.peptides.push(p); }
    catch (e) { RDA.err = 'Could not save: ' + e.message; rdRenderAdd(); return; }
    closeModal('rd-add-modal');
    renderSupply();
    updateDoseDropdown();
    renderDashboard();
}

// ── EVENTS ───────────────────────────────────────────────────
var RD_ACTIONS = {
    add: function () { rdOpenAdd(); },
    log: function () { rdLog(); },
    logone: function (b) { rdQuickOne(b.dataset.id); },
    logsite: function (b) { RDL.site = (RDL.site === b.dataset.v) ? null : b.dataset.v; rdRenderLogSheet(); },
    logstep: function (b) {
        var p = (appData.peptides || []).find(function (x) { return x.id === RDL.id; });
        var i = rdEl('rd-log-amt'), st = p ? rdShow(p).step : 1, v = parseFloat(i.value) || 0;
        i.value = rdNum(Math.max(st, v + (+b.dataset.s) * st));
    },
    logsave: function () { rdSaveLog(); },
    addmore: function () { var id = RDA.editId; closeModal('rd-add-modal'); if (id) openEdit(id); },
    undo: function () { rdUndo(); },
    pick: function (b) { RD.off[b.dataset.k] = !RD.off[b.dataset.k]; rdRenderToday(); },
    units: function (b) { RD.edit = b.dataset.k; rdRenderToday(); },
    step: function (b) {
        var k = b.dataset.k, p = (appData.peptides || []).find(function (x) { return x.id === k.split('|')[0]; });
        if (!p) return;
        var sh = rdShow(p), cur = RD.amt[k] == null ? rdBaseAmt(p) : RD.amt[k];
        RD.amt[k] = rdFromShown(p, Math.max(sh.step, rdToShown(p, cur) + (+b.dataset.s) * sh.step));
        rdRenderToday();
    },
    site: function () {
        if (rdSites().length > 1) RD.pick = !RD.pick;
        else { var ps = rdParseSite(rdNextSite()); RD.site = ps.area + ' - ' + (ps.side === 'Left' ? 'Right' : 'Left'); }
        rdRenderToday();
    },
    setsite: function (b) { RD.site = b.dataset.v; RD.pick = false; rdRenderToday(); },
    catchsame: function () { rdCatchSame(); },
    catchskip: function () { localStorage.setItem('pb_catch', rdDateMinus(localDateStr(), 1)); rdRenderToday(); },
    editpep: function (b) { rdOpenEdit(b.dataset.id); },
    pause: async function (b) {
        var p = (appData.peptides || []).find(function (x) { return x.id === b.dataset.id; });
        if (!p) return;
        p.paused = !rdPaused(p);
        p.pausedUntil = null;
        try { await dbPut('peptides', p); } catch (e) { /* stays as shown; next render reflects memory */ }
        renderDashboard();
    },
    remove: async function (b) { await deletePeptide(b.dataset.id); renderDashboard(); },
    track: function () {
        appData.settings.trackSupply = !rdTrackOn();
        saveSettings(); rdRenderStack(); rdApplyNav();
    },
    sitetoggle: function (b) {
        var on = rdSites(), a = b.dataset.a, i = on.indexOf(a);
        if (i > -1) { if (on.length === 1) return; on.splice(i, 1); } else on.push(a);
        appData.settings.sites = RD_AREAS.filter(function (x) { return on.indexOf(x) > -1; });
        saveSettings(); RD.site = null; rdRenderSites(); rdRenderToday();
    },
    addname: function (b) { RDA.name = b.dataset.n; RDA.err = ''; rdRenderAdd(); },
    addwhen: function (b) { RDA.when = +b.dataset.w; rdRenderAdd(); },
    addfreq: function (b) { RDA.freq = b.dataset.f; RDA.err = ''; rdRenderAdd(); },
    addday: function (b) { RDA.days[b.dataset.d] = !RDA.days[b.dataset.d]; RDA.err = ''; rdRenderAdd(); },
    addstep: function (b) {
        var ep = RDA.editId ? (appData.peptides || []).find(function (x) { return x.id === RDA.editId; }) : null;
        var i = rdEl('rd-add-units'), st = ep ? rdShow(ep).step : 1, v = parseFloat(i.value) || 0;
        i.value = rdNum(Math.max(st, v + (+b.dataset.s) * st));
    },
    addsave: function () { rdSaveAdd(); }
};
document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-rd]') : null;
    if (!b || !RD_ACTIONS[b.dataset.rd]) return;
    RD_ACTIONS[b.dataset.rd](b);
});
document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'rd-add-q') { RDA.q = e.target.value; RDA.err = ''; rdRenderAdd(); }
});
