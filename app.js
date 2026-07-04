'use strict';

// ── STATE ────────────────────────────────────────────────────
var appData = {
    peptides:  [],
    doses:     [],
    cycles:    [],
    protocols: [],
    settings:  { theme: 'dark' }
};

var selectedColor     = PEPTIDE_COLORS[0];
var editSelectedColor = PEPTIDE_COLORS[0];
var bodyView          = 'front';

var sitePickerPeptideId    = null;
var sitePickerTime         = null;
var sitePickerSelectedSite = null;
var sitePickerDate         = null;  // dose date (null = today; set when logging a missed past dose)

async function loadAllData() {
    appData.peptides  = await dbGetAll('peptides');
    appData.doses     = await dbGetAll('doses');
    appData.cycles    = await dbGetAll('cycles');
    appData.protocols = await dbGetAll('protocols');
    var s = await dbGet('settings', 'app_settings');
    if (s) appData.settings = s;
}

// ── HELPERS ──────────────────────────────────────────────────
function genId() { return Date.now().toString(36) + Math.random().toString(36).substr(2); }
function isIU(p) { return p && p.unit === 'IU'; }
function doseUnit(p) { return isIU(p) ? 'IU' : 'mcg'; } // storage unit
function dispUnit(p) { // display unit (respects per-peptide preference)
    if (!p) return 'mcg';
    if (p.unit === 'IU') return 'IU';
    if (p.unit === 'mL') return 'mL';
    if (p.unit === 'units') return 'units';
    return p.displayUnit || 'mcg';
}
function dispAmt(mcgAmt, p) { // convert stored mcg amount to display unit
    if (!mcgAmt || !p || p.displayUnit !== 'mg' || p.unit !== 'mg') return mcgAmt;
    return parseFloat((mcgAmt / 1000).toPrecision(6));
}
function toMcg(amt, p) { // convert display unit value back to mcg for storage/calc
    if (!amt || !p || p.displayUnit !== 'mg' || p.unit !== 'mg') return amt;
    return amt * 1000;
}
function mlToUnits(ml) { return ml * 100; }

// Convert a (amount, unit) dose into the peptide's canonical vial-depletion unit:
//   mg-vials  → mcg
//   IU-vials  → IU
//   mL-vials  → mL
// Used when logging a dose that may have been entered in a different unit than
// the peptide's storage convention (e.g. user types "10 units" for a mg vial).
// Returns 0 if the conversion isn't possible (e.g. units without reconstitution).
function doseToVialDepletion(amount, unit, p) {
    if (!amount || !p) return 0;
    var pUnit = p.unit;

    // mg-vial peptide → depletion in mcg
    if (pUnit === 'mg' || pUnit === undefined) {
        if (unit === 'mcg') return amount;
        if (unit === 'mg')  return amount * 1000;
        if (unit === 'units' && p.reconstituted && p.mgPerVial) {
            var concMg = p.mgPerVial / p.reconstituted.waterMl; // mg/mL
            return (amount / 100) * concMg * 1000;              // → mcg
        }
        return 0;
    }
    // IU-vial peptide → depletion in IU
    if (pUnit === 'IU') {
        if (unit === 'IU') return amount;
        if (unit === 'units' && p.reconstituted && p.mgPerVial) {
            var concIU = p.mgPerVial / p.reconstituted.waterMl; // IU/mL
            return (amount / 100) * concIU;                     // → IU
        }
        return 0;
    }
    // mL-vial peptide → depletion in mL
    if (pUnit === 'mL') {
        if (unit === 'mL')    return amount;
        if (unit === 'units') return amount / 100;
        return 0;
    }
    // units peptide (Quick mode, no vial) — no depletion math applies
    return 0;
}
// Vial capacity in the peptide's canonical depletion unit (see above):
// mg-vials → mcg, IU-vials → IU, mL-vials → mL. `mgPerVial` holds the vial's
// size in the peptide's own unit, so only mg needs the ×1000 scale-up.
function vialCapacity(p) {
    if (isIU(p) || p.unit === 'mL') return p.mgPerVial;
    return p.mgPerVial * 1000;
}
function getPeptideColor(p) { return (p && p.color) ? p.color : 'var(--accent)'; }

function escapeHtml(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function fmtDate(s) {
    return new Date(s + 'T00:00:00').toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
}
function localDateStr(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}
function fmtDateShort(d) {
    return d.toLocaleDateString('en-US', { month:'short', day:'numeric', year:'2-digit' });
}
function fmtDateTime(iso) {
    return new Date(iso).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' });
}

function calcDaysRemaining(p) {
    if (!p.dailyDose || !p.dosesPerWeek) return null;
    var vc    = vialCapacity(p);
    var total = p.vialsOnHand * vc;
    var daily = p.dailyDose * (p.dosesPerWeek / 7);
    if (!daily) return null;
    return Math.floor(total / daily);
}

function daysClass(d) {
    if (d === null) return '';
    if (d <= 7)  return 'days-crit';
    if (d <= 21) return 'days-warn';
    return 'days-ok';
}

function calcReconInfo(p) {
    if (!p.reconstituted) return null;
    var wml   = p.reconstituted.waterMl;
    var total = vialCapacity(p);
    var pml   = total / wml;
    var dose  = p.dailyDose || 0;
    var ml    = dose > 0 ? dose / pml : 0;
    var rem   = (p.reconstituted.remainingUnits !== undefined) ? p.reconstituted.remainingUnits : total;
    return {
        waterMl: wml, totalUnits: total, unitsPerMl: pml, concentration: pml / 100,
        remainingUnits: rem, mlPerDose: ml,
        units: mlToUnits(ml),
        dosesRemaining: dose > 0 ? Math.floor(rem / dose) : 0,
        unit: isIU(p) ? 'IU' : 'mcg'
    };
}

function calcSupplyStr(p) {
    if (!p.dailyDose) return 'N/A';
    var vc     = isIU(p) ? p.mgPerVial : p.mgPerVial * 1000;
    var total  = p.vialsOnHand * vc;
    var weekly = p.dailyDose * p.dosesPerWeek;
    if (!weekly) return 'N/A';
    var w = total / weekly;
    return w < 1 ? Math.round(w * 7) + ' days' : '~' + w.toFixed(1) + ' weeks';
}

function calcPostCycleProjection(p, cycle) {
    if (!p.dailyDose || !p.cycleDuration) return null;
    var end = new Date(cycle.startDate + 'T00:00:00');
    end.setDate(end.getDate() + p.cycleDuration * 7);
    var today = new Date(); today.setHours(0,0,0,0);
    var dr  = Math.max(0, Math.ceil((end - today) / 86400000));
    var ur  = p.dailyDose * (p.dosesPerWeek / 7) * dr;
    var vc  = isIU(p) ? p.mgPerVial : p.mgPerVial * 1000;
    return { postVials: Math.max(0, Math.floor(p.vialsOnHand - ur / vc)), daysRemaining: dr };
}

// ── THEME ────────────────────────────────────────────────────
function toggleTheme() {
    var next = appData.settings.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    document.getElementById('settings-theme-btn').textContent = next === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    appData.settings.theme = next;
    dbPut('settings', { id: 'app_settings', theme: next });
}

function applyTheme() {
    var t = appData.settings.theme || 'dark';
    document.documentElement.setAttribute('data-theme', t);
    document.getElementById('settings-theme-btn').textContent = t === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
}

// ── LOW STOCK BANNER ─────────────────────────────────────────
// "Seen" low-stock peptide ids (per device) — the bell badge means NEW, not just
// "stock is low." Opening the bell marks the current alerts seen.
function getSeenLowStock() {
    try { return JSON.parse(localStorage.getItem('pb_seen_lowstock') || '[]'); } catch (e) { return []; }
}
function setSeenLowStock(ids) {
    try { localStorage.setItem('pb_seen_lowstock', JSON.stringify(ids)); } catch (e) {}
}

function checkLowStockNotification() {
    var low = appData.peptides.filter(function(p) {
        if ((p.trackingMode || 'simple') === 'simple') return false;
        return p.vialsOnHand <= (p.reorderThreshold || 5);
    });
    var lowIds = low.map(function(p) { return p.id; });

    // Prune the seen set to currently-low peptides, so a peptide that restocks
    // and later drops low again counts as new and re-alerts.
    var seen = getSeenLowStock().filter(function(id) { return lowIds.indexOf(id) > -1; });
    setSeenLowStock(seen);

    // Badge shows only when there's a low peptide the user hasn't seen yet.
    var hasNew = lowIds.some(function(id) { return seen.indexOf(id) === -1; });
    var dot = document.getElementById('notif-dot');
    if (dot) dot.classList.toggle('show', hasNew);
    window._lowStockAlerts = low;
}

function showNotifications() {
    var low = window._lowStockAlerts || [];
    var content = document.getElementById('notif-modal-content');
    if (!low.length) {
        content.innerHTML = '<p style="color:var(--text-secondary);padding:16px 0;">No active alerts.</p>';
    } else {
        content.innerHTML = low.map(function(p) {
            return '<div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--border);">' +
                '<span style="font-size:1.2rem;">⚠️</span>' +
                '<div><div style="font-weight:600;">' + escapeHtml(p.name) + '</div>' +
                '<div style="font-size:0.83rem;color:var(--text-secondary);">' + p.vialsOnHand + ' vials left (reorder at ' + (p.reorderThreshold || 5) + ')</div></div>' +
                '</div>';
        }).join('');
    }
    document.getElementById('notif-modal').classList.add('active');

    // Mark everything currently low as seen → badge goes quiet until something new drops.
    setSeenLowStock(low.map(function(p) { return p.id; }));
    var dot = document.getElementById('notif-dot');
    if (dot) dot.classList.remove('show');
}

// ── COLOR PICKER ─────────────────────────────────────────────
function buildColorPicker(containerId, onSelect, currentColor) {
    var container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';
    PEPTIDE_COLORS.forEach(function(c) {
        var sw = document.createElement('div');
        sw.className = 'color-swatch' + (c === (currentColor || PEPTIDE_COLORS[0]) ? ' selected' : '');
        sw.style.background = c;
        sw.title = c;
        sw.onclick = function() {
            container.querySelectorAll('.color-swatch').forEach(function(s) { s.classList.remove('selected'); });
            sw.classList.add('selected');
            onSelect(c);
        };
        container.appendChild(sw);
    });
}

// ── TAB NAVIGATION ───────────────────────────────────────────
var currentTab = 'dashboard';

function switchTab(tabId) {
    currentTab = tabId;
    // Update tab content
    document.querySelectorAll('.tab-content').forEach(function(c) { c.classList.remove('active'); });
    var target = document.getElementById(tabId);
    if (target) target.classList.add('active');

    // Update desktop top tabs
    document.querySelectorAll('#desktop-tabs .tab-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.tab === tabId);
    });

    // Update bottom nav (settings has no bnav button — that's fine)
    document.querySelectorAll('.bnav-btn').forEach(function(b) {
        b.classList.toggle('active', b.dataset.tab === tabId);
    });

    // Lazy-render tabs that need fresh data
    if (tabId === 'dashboard') renderDashboard();
    if (tabId === 'cycles')    renderCycles();
    if (tabId === 'tracking')  renderLogDosePlate();
    if (tabId === 'settings')  renderProtocolTemplatesList();
    if (tabId === 'history')   { historyVisibleDays = 14; renderHistory(); }
}

// Wire desktop top tabs
document.querySelectorAll('#desktop-tabs .tab-btn').forEach(function(btn) {
    btn.addEventListener('click', function() { switchTab(btn.dataset.tab); });
});

// Wire bottom nav
document.querySelectorAll('.bnav-btn').forEach(function(btn) {
    btn.addEventListener('click', function() { switchTab(btn.dataset.tab); });
});

// ── PEPTIDE DROPDOWN (replaces catalog) ──────────────────────
function initPeptideDropdown() {
    var sel    = document.getElementById('peptide-select');
    var sorted = PEPTIDE_NAMES.slice().sort();
    sel.innerHTML =
        '<option value="">Choose a peptide...</option>' +
        sorted.map(function(n) { return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>'; }).join('') +
        '<option value="__custom">+ Custom (type below)...</option>';
    buildColorPicker('supply-color-picker', function(c) { selectedColor = c; }, PEPTIDE_COLORS[0]);
    buildScheduleUI('supply-sched-container', null);
}

document.getElementById('peptide-select').addEventListener('change', function() {
    var val         = this.value;
    var customGroup = document.getElementById('custom-name-group');
    customGroup.style.display = (val === '__custom') ? 'block' : 'none';

    if (val !== '__custom' && val !== '') {
        var unitSel = document.getElementById('peptide-unit');
        if (IU_DEFAULTS.has(val))      unitSel.value = 'IU';
        else if (ML_DEFAULTS.has(val)) unitSel.value = 'mL';
        else                           unitSel.value = 'mg';
        // Sync Quick-mode dose-unit dropdown so it matches the peptide's natural unit
        // (user can still override to 'units' or other choices)
        var qduSel = document.getElementById('quick-dose-unit');
        if (qduSel) {
            if (IU_DEFAULTS.has(val))      qduSel.value = 'IU';
            else if (ML_DEFAULTS.has(val)) qduSel.value = 'mL';
            else                           qduSel.value = 'mg';
        }
    }
    updateDoseLabelFromUnit();
    updateAddPreview();
});

document.getElementById('peptide-unit').addEventListener('change', function() {
    updateDoseLabelFromUnit();
    updateAddPreview();
});

document.getElementById('peptide-display-unit').addEventListener('change', function() {
    updateDoseLabelFromUnit();
    updateAddPreview();
});

// ── MODE TOGGLES ──────────────────────────────────────────────
function setAddMode(mode) {
    var isSimple = mode === 'simple';
    document.getElementById('peptide-tracking-mode').value = mode;
    document.getElementById('mode-btn-quick').classList.toggle('active', isSimple);
    document.getElementById('mode-btn-full').classList.toggle('active', !isSimple);
    document.querySelectorAll('#peptide-form .full-mode-only').forEach(function(el) {
        el.style.display = isSimple ? 'none' : '';
    });
    var vialG = document.getElementById('vial-unit-group');
    if (vialG) vialG.style.display = isSimple ? 'none' : '';
    // Quick-mode dose-unit dropdown + calculator link
    var qdu  = document.getElementById('quick-dose-unit');
    var clk  = document.getElementById('dose-calc-link');
    if (qdu) qdu.style.display = isSimple ? '' : 'none';
    if (clk) clk.style.display = isSimple ? '' : 'none';
    if (isSimple) {
        var dispG = document.getElementById('display-unit-group');
        if (dispG) dispG.style.display = 'none';
        // Reset dose label (no unit suffix — the dropdown is the unit indicator)
        document.getElementById('dose-label').textContent = 'My Dose';
    } else {
        updateDoseLabelFromUnit(); // handles display-unit-group + dose-label in Track Vial mode
    }
}

function setEditMode(mode) {
    var editId = document.getElementById('edit-id').value;
    var ep = (appData.peptides || []).find(function(x) { return x.id === editId; });
    // Block switching a units-peptide to Track Vial mode (no vial concentration to back the math)
    if (mode === 'full' && ep && ep.unit === 'units') {
        alert('This peptide is tracked in syringe units, so Track Vial mode has nothing to track from. Delete and re-add it with mg, IU, or mL to switch.');
        mode = 'simple';
    }
    var isSimple = mode === 'simple';
    document.getElementById('edit-tracking-mode').value = mode;
    document.getElementById('edit-mode-btn-quick').classList.toggle('active', isSimple);
    document.getElementById('edit-mode-btn-full').classList.toggle('active', !isSimple);
    document.querySelectorAll('#edit-form .edit-full-only').forEach(function(el) {
        el.style.display = isSimple ? 'none' : '';
    });
    var editDispG = document.getElementById('edit-display-unit-group');
    if (editDispG) {
        editDispG.style.display = (!isSimple && ep && ep.unit === 'mg') ? '' : 'none';
    }
    // Quick-mode dose-unit dropdown + calculator link
    var eqdu = document.getElementById('edit-quick-dose-unit');
    var eclk = document.getElementById('edit-dose-calc-link');
    if (eqdu) eqdu.style.display = isSimple ? '' : 'none';
    if (eclk) eclk.style.display = isSimple ? '' : 'none';
    // Edit dose label
    var edl = document.getElementById('edit-dose-label');
    if (edl) edl.textContent = isSimple ? 'My Dose' : ('My Dose (' + (ep ? dispUnit(ep) : 'mcg') + ')');
}

// ── UNIT CALCULATOR ───────────────────────────────────────────
// On-demand "what's this in syringe units?" tool. Pure UI; nothing is saved.
// Pre-fills dose from whichever form invoked it.
function openUnitCalc(srcInputId, srcUnitId) {
    var srcInput = srcInputId && document.getElementById(srcInputId);
    var srcUnit  = srcUnitId  && document.getElementById(srcUnitId);
    var calcAmt  = document.getElementById('calc-dose-amt');
    var calcUnit = document.getElementById('calc-dose-unit');
    var calcVial = document.getElementById('calc-vial-mg');
    var calcBac  = document.getElementById('calc-bac-ml');
    if (calcVial) calcVial.value = '';
    if (calcBac)  calcBac.value  = '';
    if (calcAmt) {
        calcAmt.value = (srcInput && srcInput.value) ? srcInput.value : '';
    }
    if (calcUnit) {
        var u = srcUnit && srcUnit.value;
        // Calculator only handles mcg and mg input units (the math needs a mass)
        calcUnit.value = (u === 'mcg') ? 'mcg' : 'mg';
    }
    updateUnitCalcResult();
    document.getElementById('unit-calc-modal').classList.add('active');
}

function updateUnitCalcResult() {
    var vialMg  = parseFloat(document.getElementById('calc-vial-mg').value);
    var bacML   = parseFloat(document.getElementById('calc-bac-ml').value);
    var doseAmt = parseFloat(document.getElementById('calc-dose-amt').value);
    var doseUnit= document.getElementById('calc-dose-unit').value;
    var resultEl= document.getElementById('calc-result-value');
    var noteEl  = document.getElementById('calc-result-note');
    if (!resultEl || !noteEl) return;
    if (!vialMg || !bacML || !doseAmt || vialMg <= 0 || bacML <= 0 || doseAmt <= 0) {
        resultEl.textContent = '—';
        noteEl.textContent = 'Fill in the fields above';
        return;
    }
    var doseMg = (doseUnit === 'mcg') ? doseAmt / 1000 : doseAmt;
    var conc   = vialMg / bacML;      // mg per mL
    var volMl  = doseMg / conc;       // mL to draw
    var units  = volMl * 100;         // U-100 syringe convention
    resultEl.textContent = units.toFixed(1);
    noteEl.textContent = doseAmt + ' ' + doseUnit + ' from a ' + vialMg + ' mg vial reconstituted in ' + bacML + ' mL';
}

// Map a Quick-mode dose-unit selection (mcg|mg|IU|mL|units) + raw user input
// into the peptide storage triple (unit, displayUnit, dailyDose).
// Keeps the existing convention for mg/mcg/IU/mL (no convention drift); introduces
// a new sentinel p.unit='units' for the syringe-units case.
function quickDoseUnitToStorage(qdu, rawDose) {
    switch (qdu) {
        case 'units':
            return { unit: 'units', displayUnit: 'units', dailyDose: rawDose };
        case 'mg':
            return { unit: 'mg', displayUnit: 'mg', dailyDose: rawDose * 1000 };
        case 'IU':
            return { unit: 'IU', displayUnit: 'mcg', dailyDose: rawDose };
        case 'mL':
            return { unit: 'mL', displayUnit: 'mcg', dailyDose: rawDose };
        case 'mcg':
        default:
            return { unit: 'mg', displayUnit: 'mcg', dailyDose: rawDose };
    }
}

function updateDoseLabelFromUnit() {
    var unit    = document.getElementById('peptide-unit').value;
    var mode    = document.getElementById('peptide-tracking-mode').value;
    var dispG   = document.getElementById('display-unit-group');
    var isMg    = (unit === 'mg');
    var isTrack = (mode === 'full');
    // Show "Show Doses As" only in Track Vial mode for mg peptides
    if (dispG) dispG.style.display = (isMg && isTrack) ? '' : 'none';
    var doseDispU = isMg ? document.getElementById('peptide-display-unit').value : (unit === 'IU' ? 'IU' : unit);
    document.getElementById('dose-label').textContent     = 'My Dose (' + doseDispU + ')';
    document.getElementById('per-vial-label').textContent = unit + ' per Vial *';
}

['peptide-mg','peptide-vpk','kits-on-hand','daily-dose','doses-per-week','cycle-duration'].forEach(function(id) {
    document.getElementById(id).addEventListener('input', updateAddPreview);
});

// Live updates for the Unit Calculator modal
['calc-vial-mg','calc-bac-ml','calc-dose-amt'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('input', updateUnitCalcResult);
});
var calcUnitEl = document.getElementById('calc-dose-unit');
if (calcUnitEl) calcUnitEl.addEventListener('change', updateUnitCalcResult);

function getFormPeptideName() {
    var sel = document.getElementById('peptide-select').value;
    return sel === '__custom'
        ? document.getElementById('peptide-custom-name').value.trim()
        : sel;
}

function clearPreview() {
    document.getElementById('add-preview').style.display = 'none';
}

function updateAddPreview() {
    var name  = getFormPeptideName();
    var unit  = document.getElementById('peptide-unit').value;
    var mg    = parseFloat(document.getElementById('peptide-mg').value);
    var vpk   = parseInt(document.getElementById('peptide-vpk').value) || 10;
    var kits  = parseInt(document.getElementById('kits-on-hand').value) || 0;
    var dose  = parseFloat(document.getElementById('daily-dose').value) || 0;
    var dpw   = parseInt(document.getElementById('doses-per-week').value) || 7;
    var cd    = parseInt(document.getElementById('cycle-duration').value) || 0;

    if (!name || !mg) { clearPreview(); return; }

    var tv   = kits * vpk;
    var ta   = tv * mg;
    var isiu = (unit === 'IU');

    document.getElementById('preview-name').textContent        = name;
    document.getElementById('preview-total-label').textContent = 'Total ' + unit + ':';
    document.getElementById('preview-total-vials').textContent = tv;
    document.getElementById('preview-total-mg').textContent    = ta + ' ' + unit;

    var dDispU = (unit === 'mg') ? document.getElementById('peptide-display-unit').value : (isiu ? 'IU' : unit);
    var se = 'N/A', ct = 'N/A';
    if (dose > 0) {
        var totalUnits  = isiu ? ta : ta * 1000; // always mcg/IU
        var doseInMcg   = (dDispU === 'mg') ? dose * 1000 : dose;
        var weekly      = doseInMcg * dpw;
        if (weekly > 0) {
            var w = totalUnits / weekly;
            se = w < 1 ? Math.round(w * 7) + ' days' : '~' + w.toFixed(1) + ' weeks';
        }
        if (cd > 0) ct = (dose * dpw * cd).toFixed(dDispU === 'mg' ? 4 : 0) + ' ' + dDispU;
    }
    document.getElementById('preview-supply').textContent      = se;
    document.getElementById('preview-cycle-total').textContent = ct;
    document.getElementById('add-preview').style.display = 'block';
}

// ── ADD PEPTIDE ───────────────────────────────────────────────
document.getElementById('peptide-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    var name = getFormPeptideName();
    if (!name) { alert('Enter a peptide name.'); return; }
    var unit     = document.getElementById('peptide-unit').value;
    var isSimple = document.getElementById('peptide-tracking-mode').value === 'simple';
    var mg       = parseFloat(document.getElementById('peptide-mg').value) || 0;
    var vpk      = parseInt(document.getElementById('peptide-vpk').value) || 10;
    var kits     = parseInt(document.getElementById('kits-on-hand').value) || 0;

    if (!isSimple && (!mg || mg <= 0)) { alert('Enter a valid amount per vial.'); return; }

    var rawDose  = parseFloat(document.getElementById('daily-dose').value) || 0;
    var dUnit, finalUnit, dailyMcg;
    if (isSimple) {
        // Quick mode — user picked dose unit directly from #quick-dose-unit
        var qdu = document.getElementById('quick-dose-unit').value || 'mcg';
        var mapped = quickDoseUnitToStorage(qdu, rawDose);
        finalUnit = mapped.unit;
        dUnit     = mapped.displayUnit;
        dailyMcg  = mapped.dailyDose;
    } else {
        // Track Vial mode — use Vial Unit + Show Doses As (existing convention)
        dUnit     = document.getElementById('peptide-display-unit').value;
        finalUnit = unit;
        dailyMcg  = (dUnit === 'mg' && unit === 'mg') ? rawDose * 1000 : rawDose;
    }
    var p = {
        id: genId(), name: name, mgPerVial: mg, unit: finalUnit, vialsPerKit: vpk,
        vialsOnHand: isSimple ? 0 : (kits * vpk),
        dailyDose:       dailyMcg,
        displayUnit:     (finalUnit === 'mg') ? dUnit : (finalUnit === 'units' ? 'units' : 'mcg'),
        trackingMode:    document.getElementById('peptide-tracking-mode').value || 'simple',
        dosesPerWeek:    parseInt(document.getElementById('doses-per-week').value) || 7,
        cycleDuration:   parseInt(document.getElementById('cycle-duration').value) || 0,
        washoutDuration: parseInt(document.getElementById('washout-duration').value) || 0,
        reorderThreshold:parseInt(document.getElementById('reorder-threshold').value) || 5,
        color: selectedColor, reconstituted: null, createdAt: new Date().toISOString(),
        schedule: readScheduleUI('supply-sched-container')
    };

    try {
        await dbPut('peptides', p);
        appData.peptides.push(p);
    } catch(err) {
        alert('Failed to save peptide: ' + err.message);
        return;
    }

    renderSupply();
    updateDoseDropdown();
    checkLowStockNotification();

    // Reset form
    document.getElementById('peptide-select').value = '';
    document.getElementById('peptide-custom-name').value = '';
    document.getElementById('custom-name-group').style.display = 'none';
    document.getElementById('peptide-unit').value = 'mg';
    document.getElementById('peptide-mg').value   = '';
    document.getElementById('peptide-vpk').value  = 10;
    document.getElementById('kits-on-hand').value = 1;
    document.getElementById('daily-dose').value   = '';
    document.getElementById('cycle-duration').value = '';
    document.getElementById('washout-duration').value = '';
    document.getElementById('doses-per-week').value  = 7;
    document.getElementById('reorder-threshold').value = 5;
    document.getElementById('dose-label').textContent     = 'My Dose';
    document.getElementById('per-vial-label').textContent = 'mg per Vial *';
    document.getElementById('peptide-display-unit').value  = 'mcg';
    var qduReset = document.getElementById('quick-dose-unit');
    if (qduReset) qduReset.value = 'mg';
    setAddMode('simple');
    selectedColor = PEPTIDE_COLORS[0];
    buildColorPicker('supply-color-picker', function(c) { selectedColor = c; }, PEPTIDE_COLORS[0]);
    buildScheduleUI('supply-sched-container', null);
    clearPreview();
});

// ── RENDER SUPPLY ─────────────────────────────────────────────
function getStockStatus(p) {
    if ((p.trackingMode || 'simple') === 'simple') return null;
    if (p.vialsOnHand === 0)                return { txt:'OUT', cls:'status-critical' };
    if (p.vialsOnHand <= (p.reorderThreshold || 5)) return { txt:'LOW', cls:'status-low' };
    return { txt:'OK', cls:'status-good' };
}

function renderSupply() {
    var grid    = document.getElementById('supply-grid');
    var summary = document.getElementById('supply-summary');

    if (!appData.peptides.length) {
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1;"><p>No peptides added yet.</p></div>';
        summary.innerHTML = '';
        return;
    }

    var tv = appData.peptides.reduce(function(s,p) { return s + (p.vialsOnHand || 0); }, 0);
    var ls = appData.peptides.filter(function(p) {
        if ((p.trackingMode || 'simple') === 'simple') return false;
        return p.vialsOnHand <= (p.reorderThreshold || 5);
    }).length;
    var ac = (appData.cycles || []).filter(function(c) { return c.status === 'active'; }).length;

    summary.innerHTML =
        '<div class="summary-card"><div class="summary-card-value">' + appData.peptides.length + '</div><div class="summary-card-label">Peptides</div></div>' +
        '<div class="summary-card"><div class="summary-card-value">' + tv + '</div><div class="summary-card-label">Total Vials</div></div>' +
        '<div class="summary-card"><div class="summary-card-value" style="color:' + (ls > 0 ? 'var(--warning)' : 'var(--success)') + '">' + ls + '</div><div class="summary-card-label">Low Stock</div></div>' +
        '<div class="summary-card"><div class="summary-card-value" style="color:var(--purple)">' + ac + '</div><div class="summary-card-label">Active Cycles</div></div>';

    var html = '';
    appData.peptides.forEach(function(p) {
        var st      = getStockStatus(p);
        var sup     = calcSupplyStr(p);
        var ri      = calcReconInfo(p);
        var acyc    = (appData.cycles || []).find(function(c) { return c.peptideId === p.id && c.status === 'active'; });
        var proj    = acyc ? calcPostCycleProjection(p, acyc) : null;
        var du      = dispUnit(p);
        var dAmt    = dispAmt(p.dailyDose, p);
        var pColor  = getPeptideColor(p);
        var eName   = escapeHtml(p.name);
        var simple  = (p.trackingMode || 'simple') === 'simple';

        var syH = '';
        if (!simple && ri && p.dailyDose) {
            syH = '<div class="syringe-display">' +
                  '<span class="syringe-badge">' + ri.units.toFixed(1) + ' units</span>' +
                  '</div>';
        }

        var projHtml = '';
        if (!simple && proj) {
            var pc = proj.postVials <= p.reorderThreshold ? 'var(--warning)' : 'var(--success)';
            projHtml = '<div class="peptide-info-row" style="background:var(--bg-primary);border-radius:4px;padding:6px 4px;">' +
                       '<span class="info-label">After Cycle</span>' +
                       '<span class="info-value" style="color:' + pc + '">~' + proj.postVials + ' vials' + (proj.postVials <= p.reorderThreshold ? ' ⚠️' : '') + ' left</span></div>';
        }

        var reconHtml = '';
        if (!simple && ri) {
            reconHtml = '<div class="recon-section"><strong style="color:var(--success);">✓ Active Reconstituted Vial</strong>' +
                        '<div class="dose-calc">' +
                        '<p>' + ri.waterMl + ' mL ' + escapeHtml(p.reconstituted.waterType) + ' — <span class="highlight">' + ri.concentration.toFixed(2) + ' ' + ri.unit + '/unit</span></p>' +
                        '<p>Remaining: <span class="highlight">' + ri.remainingUnits.toFixed(1) + ' ' + ri.unit + '</span> (' + ri.dosesRemaining + ' doses)</p>' +
                        '<p>Draw <span class="highlight">' + ri.mlPerDose.toFixed(3) + ' mL</span> for ' + dispAmt(p.dailyDose, p) + ' ' + du + '</p>' +
                        syH + '</div></div>';
        } else if (simple && ri) {
            reconHtml = '<div class="recon-section" style="font-size:0.82rem;color:var(--success);">✓ Active vial — ' + ri.dosesRemaining + ' doses remaining</div>';
        }

        var doseRow = (dAmt || p.dailyDose)
            ? '<div class="peptide-info-row"><span class="info-label">Your Dose</span><span class="info-value">' + (dAmt || '—') + ' ' + du + ' × ' + p.dosesPerWeek + '/wk</span></div>'
            : '';
        // Quick mode tracks no vials — "Size 0 mg/vial" and "Est. Supply 0 days"
        // are noise. Show when the peptide was last logged instead.
        var lastLoggedRow = '';
        if (simple) {
            var lastDose = (appData.doses || [])
                .filter(function(d) { return d.peptideId === p.id; })
                .sort(function(a, b) { return b.date.localeCompare(a.date); })[0];
            var lastTxt = '—';
            if (lastDose) {
                var dAgo = ldDaysSinceDate(lastDose.date);
                lastTxt = dAgo === 0 ? 'Today' : (dAgo === 1 ? 'Yesterday' : dAgo + ' days ago');
            }
            lastLoggedRow = '<div class="peptide-info-row"><span class="info-label">Last Logged</span><span class="info-value">' + lastTxt + '</span></div>';
        }
        var cycleRow = (!simple && p.cycleDuration)
            ? '<div class="peptide-info-row"><span class="info-label">Cycle Duration</span><span class="info-value">' + p.cycleDuration + ' weeks</span></div>'
            : '';

        var cycleStripe = '';
        if (p.cycleDuration) {
            if (acyc) {
                var today0 = new Date(); today0.setHours(0,0,0,0);
                var wkIn = ((today0 - new Date(acyc.startDate + 'T00:00:00')) / (7 * 86400000)).toFixed(1);
                cycleStripe = '<div class="cycle-stripe" style="background:' + pColor + ';" onclick="goToCycleDetail(\'' + acyc.id + '\')">Week ' + wkIn + ' of ' + p.cycleDuration + ' — tap to manage ▸</div>';
            } else {
                cycleStripe = '<div class="cycle-stripe cycle-stripe-start" onclick="startCycleManual(\'' + p.id + '\')">▶ Start Cycle</div>';
            }
        }

        html += '<div class="peptide-card ' + (acyc ? 'has-active-cycle' : '') + '" style="border-color:' + pColor + '40;">' +
            cycleStripe +
            '<h3><span class="color-dot" style="background:' + pColor + ';"></span>' + eName + (acyc ? ' <span class="status-badge status-cycle">● Active</span>' : '') + '</h3>' +
            '<div class="peptide-info">' +
            (st ? '<div class="peptide-info-row"><span class="info-label">Vials on Hand</span><span class="info-value">' + p.vialsOnHand + ' <span class="status-badge ' + st.cls + '">' + st.txt + '</span></span></div>' : '') +
            (!simple ? '<div class="peptide-info-row"><span class="info-label">Size</span><span class="info-value">' + p.mgPerVial + ' ' + p.unit + '/vial</span></div>' : '') +
            doseRow + cycleRow + lastLoggedRow +
            (!simple ? '<div class="peptide-info-row"><span class="info-label">Est. Supply</span><span class="info-value">' + sup + '</span></div>' : '') +
            projHtml + '</div>' +
            reconHtml +
            '<div class="peptide-actions">' +
            (!simple ? (!ri ? '<button class="btn-primary btn-small" onclick="openReconstitute(\'' + p.id + '\')">💧 Reconstitute</button>'
                            : '<button class="btn-warning btn-small" onclick="finishVial(\'' + p.id + '\')">✓ Finish Vial</button>') : '') +
            ' <button class="btn-ghost btn-small" onclick="openEdit(\'' + p.id + '\')">✏️ Edit</button>' +
            ' <button class="btn-danger btn-small" onclick="deletePeptide(\'' + p.id + '\')">🗑️</button>' +
            '</div></div>';
    });
    grid.innerHTML = html;
}

// ── RECONSTITUTE ─────────────────────────────────────────────
function openReconstitute(id) {
    document.getElementById('recon-peptide-id').value = id;
    document.getElementById('water-ml').value = '';
    document.getElementById('recon-preview').innerHTML = '';
    document.getElementById('reconstitute-modal').classList.add('active');
}

document.getElementById('water-ml').addEventListener('input', function() {
    var id  = document.getElementById('recon-peptide-id').value;
    var ml  = parseFloat(this.value);
    var p   = appData.peptides.find(function(x) { return x.id === id; });
    var pre = document.getElementById('recon-preview');
    if (!p || !ml || ml <= 0) { pre.innerHTML = ''; return; }

    var total = vialCapacity(p);
    var pml   = total / ml;
    var du    = isIU(p) ? 'IU' : 'mcg';
    var dose  = p.dailyDose || 0;
    var mpd   = dose > 0 ? dose / pml : 0;
    var doses = dose > 0 ? Math.floor(total / dose) : 0;

    pre.innerHTML = '<div class="dose-calc"><p><strong>After reconstitution with ' + ml + ' mL:</strong></p>' +
        '<p>Concentration: <span class="highlight">' + (pml / 100).toFixed(2) + ' ' + du + ' per unit</span></p>' +
        (dose > 0
            ? '<p>For ' + dose + ' ' + du + ': draw <span class="highlight">' + mpd.toFixed(3) + ' mL</span></p>' +
              '<p>→ <span class="highlight-green">' + mlToUnits(mpd).toFixed(1) + ' units</span></p>' +
              '<p>Doses per vial: <span class="highlight">' + doses + '</span></p>'
            : '') +
        '</div>';
});

document.getElementById('reconstitute-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    var id = document.getElementById('recon-peptide-id').value;
    var p  = appData.peptides.find(function(x) { return x.id === id; });
    if (!p) return;
    var total = vialCapacity(p);
    p.reconstituted = {
        waterType:        document.getElementById('water-type').value,
        waterMl:          parseFloat(document.getElementById('water-ml').value),
        remainingUnits:   total,
        reconstitutedAt:  new Date().toISOString()
    };
    try { await dbPut('peptides', p); } catch(err) { alert('Save failed: ' + err.message); return; }
    renderSupply();
    closeModal('reconstitute-modal');
});

async function finishVial(id) {
    var p = appData.peptides.find(function(x) { return x.id === id; });
    if (!p || !confirm('Mark this ' + p.name + ' vial as finished?')) return;
    p.reconstituted = null;
    p.vialsOnHand   = Math.max(0, p.vialsOnHand - 1);
    try { await dbPut('peptides', p); } catch(err) { alert('Save failed: ' + err.message); return; }
    renderSupply();
    updateDoseDropdown();
    checkLowStockNotification();
}

// ── EDIT ─────────────────────────────────────────────────────
// Reverse-map a stored peptide's (unit, displayUnit) back to the Quick-mode
// dose-unit selector value: mcg | mg | IU | mL | units
function peptideToQuickDoseUnit(p) {
    if (!p) return 'mcg';
    if (p.unit === 'units') return 'units';
    if (p.unit === 'IU')    return 'IU';
    if (p.unit === 'mL')    return 'mL';
    // mg vial: mcg if displayUnit is mcg (or unset), mg if displayUnit is mg
    return (p.displayUnit === 'mg') ? 'mg' : 'mcg';
}

function openEdit(id) {
    var p = appData.peptides.find(function(x) { return x.id === id; });
    if (!p) return;
    document.getElementById('edit-id').value              = id;
    document.getElementById('edit-vials').value           = p.vialsOnHand;
    document.getElementById('edit-dose').value            = dispAmt(p.dailyDose, p);
    document.getElementById('edit-dpw').value             = p.dosesPerWeek;
    document.getElementById('edit-cycle-dur').value       = p.cycleDuration || '';
    document.getElementById('edit-washout-dur').value     = p.washoutDuration || '';
    document.getElementById('edit-reorder').value         = p.reorderThreshold || 5;
    document.getElementById('edit-display-unit').value    = (p.displayUnit === 'mg') ? 'mg' : 'mcg';
    document.getElementById('edit-quick-dose-unit').value = peptideToQuickDoseUnit(p);
    document.getElementById('edit-tracking-mode').value   = p.trackingMode || 'simple';
    editSelectedColor = p.color || PEPTIDE_COLORS[0];
    buildColorPicker('edit-color-picker', function(c) { editSelectedColor = c; }, editSelectedColor);
    buildScheduleUI('edit-sched-container', p.schedule || null);
    // Disable Track Vial toggle for units-peptides (no vial concentration to track)
    var trackBtn = document.getElementById('edit-mode-btn-full');
    if (trackBtn) {
        if (p.unit === 'units') {
            trackBtn.disabled = true;
            trackBtn.title = 'Track Vial requires mg, IU, or mL vials';
        } else {
            trackBtn.disabled = false;
            trackBtn.title = '';
        }
    }
    setEditMode(p.trackingMode || 'simple');
    document.getElementById('edit-modal').classList.add('active');
}

document.getElementById('edit-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    var id = document.getElementById('edit-id').value;
    var p  = appData.peptides.find(function(x) { return x.id === id; });
    if (!p) return;
    var rawDose    = parseFloat(document.getElementById('edit-dose').value) || 0;
    var editSimple = document.getElementById('edit-tracking-mode').value === 'simple';
    p.vialsOnHand      = editSimple ? (p.vialsOnHand || 0) : (parseInt(document.getElementById('edit-vials').value) || 0);
    if (editSimple) {
        // Quick mode — user may have changed dose-unit dropdown; remap storage triple
        var eqdu = document.getElementById('edit-quick-dose-unit').value || 'mcg';
        var mapped = quickDoseUnitToStorage(eqdu, rawDose);
        p.unit        = mapped.unit;
        p.displayUnit = mapped.displayUnit;
        p.dailyDose   = mapped.dailyDose;
    } else {
        // Track Vial mode — existing convention (vial unit immutable)
        var newDUnit = document.getElementById('edit-display-unit').value;
        p.dailyDose   = (newDUnit === 'mg' && p.unit === 'mg') ? rawDose * 1000 : rawDose;
        p.displayUnit = (p.unit === 'mg') ? newDUnit : 'mcg';
    }
    p.trackingMode     = document.getElementById('edit-tracking-mode').value || 'simple';
    p.dosesPerWeek     = parseInt(document.getElementById('edit-dpw').value) || 7;
    p.cycleDuration    = parseInt(document.getElementById('edit-cycle-dur').value) || 0;
    p.washoutDuration  = parseInt(document.getElementById('edit-washout-dur').value) || 0;
    p.reorderThreshold = parseInt(document.getElementById('edit-reorder').value) || 5;
    p.color            = editSelectedColor;
    p.schedule         = readScheduleUI('edit-sched-container');
    try { await dbPut('peptides', p); } catch(err) { alert('Save failed: ' + err.message); return; }
    renderSupply();
    updateDoseDropdown();
    checkLowStockNotification();
    renderTodaySchedule();
    closeModal('edit-modal');
});

async function deletePeptide(id) {
    var p = appData.peptides.find(function(x) { return x.id === id; });
    if (!p || !confirm('Delete ' + p.name + '?')) return;

    // Collect cycles to delete BEFORE filtering them out of memory (bug fix)
    var cyclesToDel = (appData.cycles || []).filter(function(c) { return c.peptideId === id; });

    appData.peptides = appData.peptides.filter(function(x) { return x.id !== id; });
    appData.cycles   = (appData.cycles || []).filter(function(c) { return c.peptideId !== id; });

    try {
        await dbDelete('peptides', id);
        for (var i = 0; i < cyclesToDel.length; i++) {
            await dbDelete('cycles', cyclesToDel[i].id);
        }
    } catch(err) { alert('Delete failed: ' + err.message); }

    renderSupply();
    updateDoseDropdown();
    checkLowStockNotification();
}

// ── WASHOUT helpers ───────────────────────────────────────────
function peptideClassFromName(name) {
    return (typeof PEPTIDE_CLASS !== 'undefined' && PEPTIDE_CLASS[name]) || null;
}
function classLabel(cls) {
    return (cls && typeof CLASS_LABELS !== 'undefined' && CLASS_LABELS[cls]) || cls || '';
}
// Suggested washout length (weeks) when completing a cycle: the peptide's own
// override if set, else its class default, else the global default.
function suggestedWashoutWeeks(p) {
    if (p && p.washoutDuration) return p.washoutDuration;
    var cls = p ? peptideClassFromName(p.name) : null;
    var byClass = (cls && typeof CLASS_WASHOUT_WEEKS !== 'undefined') ? CLASS_WASHOUT_WEEKS[cls] : 0;
    return byClass || (typeof DEFAULT_WASHOUT_WEEKS !== 'undefined' ? DEFAULT_WASHOUT_WEEKS : 4);
}
function washoutDaysLeft(c) {
    if (!c || !c.washoutEndDate) return 0;
    var today = new Date(); today.setHours(0,0,0,0);
    var end = new Date(c.washoutEndDate + 'T00:00:00');
    return Math.max(0, Math.ceil((end - today) / 86400000));
}
function washoutEndStr(c) {
    return new Date(c.washoutEndDate + 'T00:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric' });
}
function washoutIsActive(c) {
    return !!(c && c.washoutEndDate && localDateStr() < c.washoutEndDate);
}
// Most-recent active washout for a given class (across completed cycles), or null.
// Keyed off the cycle's stored peptideName so it survives peptide deletion.
function activeWashoutForClass(cls) {
    if (!cls) return null;
    var hits = (appData.cycles || []).filter(function(c) {
        return c.status === 'completed' && washoutIsActive(c) &&
               peptideClassFromName(c.peptideName) === cls;
    });
    hits.sort(function(a, b) { return (b.washoutEndDate || '').localeCompare(a.washoutEndDate || ''); });
    return hits[0] || null;
}
// Wrap-up nudge state for an active cycle that has passed its planned end.
// Fires the prominent nudge exactly once (stamps endNudged), then goes passive.
function washoutNudgeState(c) {
    if (!c || c.status !== 'active' || !c.plannedEndDate) return 'none';
    if (localDateStr() < c.plannedEndDate) return 'none';
    if (!c.endNudged) { c.endNudged = true; dbPut('cycles', c); return 'prominent'; }
    return 'passive';
}

// ── CYCLES ────────────────────────────────────────────────────
function startCycle(peptideId, date, durationWeeks) {
    if (!appData.cycles) appData.cycles = [];
    if (appData.cycles.find(function(c) { return c.peptideId === peptideId && c.status === 'active'; })) return null;
    var p = appData.peptides.find(function(x) { return x.id === peptideId; });
    if (!p) return null;
    // A cycle without a duration renders as nonsense (1/?, 0d left) — refuse.
    var dur = durationWeeks || p.cycleDuration;
    if (!dur || dur < 1) return null;
    var d = new Date(date + 'T00:00:00');
    d.setDate(d.getDate() + dur * 7);
    var cycle = {
        id: genId(), peptideId: peptideId, peptideName: p.name,
        color: p.color || 'var(--accent)', startDate: date,
        endDate: null, plannedDuration: dur,
        plannedEndDate: localDateStr(d), status: 'active', createdAt: new Date().toISOString()
    };
    appData.cycles.push(cycle);
    dbPut('cycles', cycle);
    return cycle;
}

async function endCycle(cycleId, washoutWeeks) {
    var cycle = (appData.cycles || []).find(function(c) { return c.id === cycleId; });
    if (!cycle) return;
    cycle.status  = 'completed';
    cycle.endDate = localDateStr();
    if (washoutWeeks && washoutWeeks > 0) {
        cycle.washoutWeeks = washoutWeeks;
        var we = new Date(cycle.endDate + 'T00:00:00');
        we.setDate(we.getDate() + washoutWeeks * 7);
        cycle.washoutEndDate = localDateStr(we);
    }
    // Note: vials are already decremented per-dose via reconstituted.remainingUnits / finishVial.
    // Do NOT double-decrement here.
    try { await dbPut('cycles', cycle); } catch(err) { alert('Save failed: ' + err.message); return; }
    renderSupply();
    renderCycles();
    closeModal('cycle-modal');
    closeModal('washout-modal');
}

// End-cycle prompt: confirm completion + offer a washout timer (prefilled,
// overridable, skippable). The single funnel for both manual and lapsed ends.
var _washoutCycleId = null;
function promptEndCycle(cycleId) {
    var c = (appData.cycles || []).find(function(x) { return x.id === cycleId; });
    if (!c) return;
    var p = appData.peptides.find(function(x) { return x.id === c.peptideId; });
    var cls = peptideClassFromName(c.peptideName);
    _washoutCycleId = cycleId;
    var sub = 'Completing ' + escapeHtml(c.peptideName) + '.';
    sub += cls
        ? ' Set a washout before your next ' + escapeHtml(classLabel(cls)) + ' peptide.'
        : ' Optionally set a washout before your next cycle.';
    document.getElementById('washout-modal-sub').innerHTML = sub;
    document.getElementById('washout-weeks').value = suggestedWashoutWeeks(p);
    document.getElementById('washout-modal').classList.add('active');
}

function getCycleDoses(cycleId) {
    var cycle = (appData.cycles || []).find(function(c) { return c.id === cycleId; });
    if (!cycle) return [];
    return (appData.doses || []).filter(function(d) {
        return d.peptideId === cycle.peptideId &&
               d.date >= cycle.startDate &&
               (!cycle.endDate || d.date <= cycle.endDate);
    });
}

// ── CYCLES REDESIGN (v31) ─────────────────────────────────────

// ── Calculation helpers ───────────────────────────────────────
function cycleWeekOf(c) {
    var start = new Date(c.startDate + 'T00:00:00');
    var today = new Date(); today.setHours(0,0,0,0);
    var ref = c.endDate ? new Date(c.endDate + 'T00:00:00') : today;
    return (ref - start) / (7 * 86400000);
}
function cyclePct(c) {
    return Math.min(100, (cycleWeekOf(c) / (c.plannedDuration || 1)) * 100);
}
function cycleDaysLeft(c) {
    var start = new Date(c.startDate + 'T00:00:00');
    var end = new Date(start.getTime() + (c.plannedDuration || 0) * 7 * 86400000);
    var today = new Date(); today.setHours(0,0,0,0);
    return Math.max(0, Math.round((end - today) / 86400000)); // round: DST-safe
}
function cycleEndDateStr(c) {
    var start = new Date(c.startDate + 'T00:00:00');
    var end = c.endDate ? new Date(c.endDate + 'T00:00:00') : new Date(start.getTime() + (c.plannedDuration||0)*7*86400000);
    return end.toLocaleDateString('en-US', { month:'short', day:'numeric' });
}
function cycleStartDateStr(c) {
    return new Date(c.startDate + 'T00:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric' });
}
function cycleVialsUsed(c, p) {
    if (!p || !p.mgPerVial) return 0;
    var doses = getCycleDoses(c.id);
    var vc = vialCapacity(p);
    var total = doses.reduce(function(s, d) {
        // Doses may be logged in syringe units / mL / mg — convert each to the
        // vial's canonical depletion unit before summing against capacity.
        return s + doseToVialDepletion(d.amount, d.unit || 'mcg', p);
    }, 0);
    return total / vc;
}
function cycleDosesLeft(c, p) {
    if (!p) return 0;
    var dpw = p.dosesPerWeek || 0;
    var vialsLeft = p.vialsOnHand || 0;
    var vialsUsed = cycleVialsUsed(c, p);
    var totalVials = vialsUsed + vialsLeft;
    if (!totalVials || !dpw) return 0;
    return Math.round(vialsLeft * ((c.plannedDuration||0) * dpw / totalVials));
}
function cycleSupplyDays(c, p) {
    var dpw = p ? (p.dosesPerWeek || 0) : 0;
    if (!dpw) return 9999;
    return Math.round(cycleDosesLeft(c, p) * (7 / dpw));
}
function cycleDailyDoseStr(p) {
    if (!p || !p.dailyDose) return '—';
    return dispAmt(p.dailyDose, p) + ' ' + dispUnit(p);
}
function cycleScheduleDays(p) {
    if (!p) return null;
    var s = effectiveSchedule(p);
    if (!s || !s.mode) return null;
    if (s.mode === 'daily') return [0,1,2,3,4,5,6];
    if (s.mode === 'specificDays' && Array.isArray(s.days)) return s.days.slice().sort(function(a,b){return a-b;});
    return null;
}
function cycleNextDoseLabel(p) {
    var days = cycleScheduleDays(p);
    if (!days || !days.length) return '—';
    var dow = new Date().getDay();
    for (var i = 0; i < 7; i++) {
        if (days.indexOf((dow + i) % 7) > -1) {
            if (i === 0) return 'Today';
            if (i === 1) return 'Tomorrow';
            var d = new Date(); d.setDate(d.getDate() + i);
            return d.toLocaleDateString('en-US', { weekday: 'short' });
        }
    }
    return '—';
}
function cycleLastDoseLabel(p) {
    var days = cycleScheduleDays(p);
    if (!days || !days.length) return '—';
    var dow = new Date().getDay();
    for (var i = 1; i <= 7; i++) {
        if (days.indexOf((dow - i + 7) % 7) > -1) {
            if (i === 1) return 'Yesterday';
            var d = new Date(); d.setDate(d.getDate() - i);
            return d.toLocaleDateString('en-US', { weekday: 'short' });
        }
    }
    return '—';
}
function cycleThisWeekDots(p, color) {
    var days = cycleScheduleDays(p);
    if (!days || !days.length) return '<span style="color:#52525b;font-size:10px;">—</span>';
    var dow = new Date().getDay();
    var todayIdx = (dow + 6) % 7;
    var idxs = days.map(function(d) { return (d + 6) % 7; }).sort(function(a,b){return a-b;});
    return idxs.map(function(idx) {
        var done  = idx < todayIdx;
        var today = idx === todayIdx;
        return '<div style="width:9px;height:9px;border-radius:5px;' +
            'background:' + (done ? color : 'transparent') + ';' +
            'border:1.5px solid ' + ((done || today) ? color : '#333') + ';' +
            (today ? 'box-shadow:0 0 0 2px ' + color + '33;' : '') +
            'flex-shrink:0;"></div>';
    }).join('');
}
function buildCycleRing(pct, color, size, stroke, label) {
    var r    = (size - stroke) / 2;
    var circ = 2 * Math.PI * r;
    var off  = circ * (1 - Math.min(100, pct) / 100);
    var fs   = size >= 100 ? 22 : 16;
    return '<div class="cyc-ring-wrap" style="width:' + size + 'px;height:' + size + 'px;">' +
        '<svg width="' + size + '" height="' + size + '" class="cyc-ring-svg">' +
            '<circle cx="' + (size/2) + '" cy="' + (size/2) + '" r="' + r.toFixed(1) + '" stroke="#333" stroke-width="' + stroke + '" fill="none"/>' +
            '<circle cx="' + (size/2) + '" cy="' + (size/2) + '" r="' + r.toFixed(1) + '" stroke="' + color + '" stroke-width="' + stroke + '" fill="none"' +
                ' stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + off.toFixed(2) + '" stroke-linecap="round"/>' +
        '</svg>' +
        '<div class="cyc-ring-center">' +
            '<div class="cyc-mono" style="font-size:' + fs + 'px;font-weight:700;letter-spacing:-0.02em;">' + escapeHtml(label) + '</div>' +
            '<div class="cyc-ring-sub">WK</div>' +
        '</div>' +
    '</div>';
}

// ── Hero card ─────────────────────────────────────────────────
function renderHeroCard(c, p) {
    var color = c.color || 'var(--accent)';
    // Quick-mode peptides don't track vials — suppress the supply gauge/warning
    var simple = !p || (p.trackingMode || 'simple') === 'simple';
    var wk = cycleWeekOf(c);
    var pct = cyclePct(c);
    var dl = cycleDaysLeft(c);
    var vialsLeft = p ? (p.vialsOnHand || 0) : 0;
    var vialsUsed = cycleVialsUsed(c, p);
    var totalVials = vialsUsed + vialsLeft;
    var dosesLeft = cycleDosesLeft(c, p);
    var supplyDays = cycleSupplyDays(c, p);
    var runsOutShort = !simple && supplyDays < dl;
    var pctSupply = totalVials > 0 ? (vialsLeft / totalVials) * 100 : 0;
    var dpw = p ? (p.dosesPerWeek || 0) : 0;
    var doseStr = cycleDailyDoseStr(p);
    var ringLabel = (Math.floor(wk) + 1) + '/' + (c.plannedDuration || '?');
    var ringHtml = buildCycleRing(pct, color, 72, 6, ringLabel);
    var dlColor = dl < 14 ? '#f59e0b' : '#71717a';

    var ticksHtml = '';
    if (totalVials > 0) {
        var totalVialsCeil = Math.ceil(totalVials);
        for (var ti = 1; ti < totalVialsCeil; ti++) {
            var tickPct = (ti / totalVials) * 100;
            ticksHtml += '<div style="position:absolute;top:0;bottom:0;left:' + tickPct.toFixed(1) + '%;width:1px;background:rgba(0,0,0,0.55);"></div>';
        }
    }

    var warnHtml = '';
    if (runsOutShort) {
        var shortDelta = Math.round(dl - supplyDays);
        var vialsNeeded = Math.ceil(shortDelta * dpw / 7);
        warnHtml = '<div class="cyc-supply-warn">' +
            '<div class="cyc-warn-icon">!</div>' +
            '<span style="flex:1;line-height:1.3;">Runs out ' + shortDelta + 'd before cycle ends' +
                '<div style="font-size:10.5px;color:#f59e0b;font-weight:500;margin-top:1px;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.04em;">Need ≥ ' + vialsNeeded + ' more vials</div>' +
            '</span>' +
        '</div>';
    }

    var gaugeColor = runsOutShort ? '#f59e0b' : color;
    var captionColor = runsOutShort ? '#f59e0b' : '#a1a1aa';
    var rightCaption = runsOutShort
        ? (function() { var d = new Date(); d.setDate(d.getDate() + supplyDays); return 'runs out ' + d.toLocaleDateString('en-US', {month:'short',day:'numeric'}); }())
        : 'covers cycle';
    var rightCaptionColor = runsOutShort ? '#f59e0b' : '#52525b';

    var nextLabel = cycleNextDoseLabel(p);
    var nextColor = nextLabel === 'Today' ? color : '#ffffff';

    // Wrap-up nudge: cycle has passed its planned end. Prominent once, then passive.
    var nudge = washoutNudgeState(c);
    var pastEnd = nudge !== 'none';
    var nudgeHtml = nudge === 'prominent'
        ? '<div class="cyc-end-nudge" onclick="event.stopPropagation();promptEndCycle(\'' + c.id + '\')">' +
              '<div class="cyc-done-icon">✓</div>' +
              '<span style="flex:1;line-height:1.3;">Cycle complete — wrap it up?' +
                  '<div style="font-size:10.5px;font-weight:500;margin-top:1px;opacity:0.85;">Tap to end &amp; set washout</div>' +
              '</span>' +
              '<span style="font-size:18px;opacity:0.7;">›</span>' +
          '</div>'
        : '';
    var dlLineHtml = pastEnd
        ? '<span style="color:#a78bfa;">ran over · planned end ' + cycleEndDateStr(c) + '</span>'
        : (dl + 'd left · ends ' + cycleEndDateStr(c));

    return '<div class="cyc-hero-card" onclick="showCycleDetail(\'' + c.id + '\')">' +
        '<div class="cyc-hero-stripe" style="background:' + color + ';"></div>' +
        '<div class="cyc-hero-top">' +
            ringHtml +
            '<div style="flex:1;min-width:0;">' +
                '<div style="font-size:16px;font-weight:700;letter-spacing:-0.01em;line-height:1.15;">' + escapeHtml(c.peptideName) + '</div>' +
                '<div style="font-size:11.5px;color:#a1a1aa;margin-top:4px;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.02em;">' + doseStr + ' · ' + dpw + '× / wk</div>' +
                '<div style="font-size:11px;color:' + dlColor + ';margin-top:3px;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.04em;">' + dlLineHtml + '</div>' +
            '</div>' +
            '<button class="cyc-chevron-btn" onclick="event.stopPropagation();showCycleDetail(\'' + c.id + '\')">›</button>' +
        '</div>' +
        nudgeHtml +
        (simple ? '' :
        '<div style="margin-top:14px;">' +
            '<div class="cyc-gauge-track">' +
                '<div class="cyc-gauge-fill" style="width:' + pctSupply.toFixed(1) + '%;background:' + gaugeColor + ';border-radius:5px;"></div>' +
                ticksHtml +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;margin-top:5px;">' +
                '<span style="font-size:10.5px;color:' + captionColor + ';font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.04em;font-weight:600;">' + vialsLeft.toFixed(1) + ' vials · ' + dosesLeft + ' doses</span>' +
                '<span style="font-size:10.5px;color:' + rightCaptionColor + ';font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.04em;">' + rightCaption + '</span>' +
            '</div>' +
        '</div>') +
        '<div class="cyc-rhythm-grid">' +
            '<div>' +
                '<div class="cyc-micro-lbl">THIS WK</div>' +
                '<div style="display:flex;gap:4px;margin-top:5px;align-items:center;height:14px;">' + cycleThisWeekDots(p, color) + '</div>' +
            '</div>' +
            '<div style="border-left:1px solid #262626;padding-left:12px;">' +
                '<div class="cyc-micro-lbl">LAST</div>' +
                '<div class="cyc-mono" style="font-size:13px;font-weight:700;color:#ffffff;margin-top:4px;letter-spacing:-0.01em;">' + cycleLastDoseLabel(p) + '</div>' +
            '</div>' +
            '<div style="border-left:1px solid #262626;padding-left:12px;">' +
                '<div class="cyc-micro-lbl">NEXT</div>' +
                '<div class="cyc-mono" style="font-size:13px;font-weight:700;color:' + nextColor + ';margin-top:4px;letter-spacing:-0.01em;">' + nextLabel + '</div>' +
            '</div>' +
        '</div>' +
        warnHtml +
    '</div>';
}

// ── Completed row ─────────────────────────────────────────────
function renderCompletedRow(c) {
    var color = c.color || 'var(--accent)';
    var ms = new Date(c.startDate + 'T00:00:00');
    var me = c.endDate ? new Date(c.endDate + 'T00:00:00') : new Date();
    var weeks = Math.round((me - ms) / (7 * 86400000));
    var doses = getCycleDoses(c.id);
    var endStr = c.endDate ? new Date(c.endDate + 'T00:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric' }) : '';
    return '<div class="cyc-completed-row" onclick="showCycleDetail(\'' + c.id + '\')">' +
        '<div style="width:8px;height:8px;border-radius:4px;background:' + color + ';opacity:0.7;flex-shrink:0;"></div>' +
        '<div style="flex:1;min-width:0;">' +
            '<div style="display:flex;align-items:baseline;gap:8px;">' +
                '<div style="font-size:13.5px;font-weight:600;">' + escapeHtml(c.peptideName) + '</div>' +
                '<div class="cyc-mono" style="font-size:10px;color:#52525b;letter-spacing:0.08em;">' + weeks + 'W</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;margin-top:5px;">' +
                '<div style="flex:1;height:2px;background:' + color + ';opacity:0.4;border-radius:1px;"></div>' +
                '<div class="cyc-mono" style="font-size:10px;color:#71717a;letter-spacing:0.04em;">' + cycleStartDateStr(c) + ' → ' + endStr + '</div>' +
            '</div>' +
            (washoutIsActive(c)
                ? '<div class="cyc-washout-chip">⏳ Washout · ' + washoutDaysLeft(c) + 'd left · clear ' + washoutEndStr(c) + '</div>'
                : '') +
        '</div>' +
        '<div style="font-size:11px;color:#71717a;font-family:\'SF Mono\',ui-monospace,monospace;text-align:right;">' +
            doses.length + '<span style="color:#52525b;font-size:9px;letter-spacing:0.1em;margin-left:3px;">DOSES</span>' +
        '</div>' +
    '</div>';
}

// ── Main render ───────────────────────────────────────────────
function renderCycles() {
    var feedEl   = document.getElementById('cycles-feed');
    var detailEl = document.getElementById('cycles-detail');
    if (!feedEl) return;
    detailEl.style.display = 'none';
    feedEl.style.display   = '';

    var allCycles   = appData.cycles || [];
    var active      = allCycles.filter(function(c) { return c.status === 'active'; });
    var completed   = allCycles.filter(function(c) { return c.status === 'completed'; });

    if (!allCycles.length || !active.length) {
        var subtitleEmpty = completed.length > 0
            ? 'No active cycles · ' + completed.length + ' completed'
            : 'No active cycles';

        var quickPillsHtml = '';
        if (completed.length) {
            var pills = completed.map(function(c) {
                var p = appData.peptides.find(function(x) { return x.id === c.peptideId; });
                var doseStr = p ? cycleDailyDoseStr(p) : '—';
                var dpw = p ? (p.dosesPerWeek || 0) : 0;
                var color = c.color || 'var(--accent)';
                return '<div class="cyc-quickstart-pill" onclick="startCycleManual(\'' + c.peptideId + '\')">' +
                    '<div style="width:7px;height:7px;border-radius:4px;background:' + color + ';flex-shrink:0;"></div>' +
                    '<div style="flex:1;">' +
                        '<div style="font-size:12.5px;font-weight:600;">' + escapeHtml(c.peptideName) + '</div>' +
                        '<div class="cyc-mono" style="font-size:10px;color:#71717a;margin-top:1px;">' + doseStr + ' · ' + dpw + '× / wk · ' + (c.plannedDuration||'?') + 'w</div>' +
                    '</div>' +
                    '<span style="font-size:11px;color:#52525b;">↻</span>' +
                '</div>';
            }).join('');
            quickPillsHtml = '<div class="cyc-quickstart-section">' +
                '<span class="cyc-quickstart-label">QUICK START FROM PAST</span>' +
                '<div style="display:flex;flex-direction:column;gap:6px;">' + pills + '</div>' +
                '</div>';
        }

        var emptyHtml = '<div style="padding:8px 18px 0;">' +
            '<div class="cyc-empty-card">' +
                '<svg width="92" height="92" viewBox="0 0 92 92" class="cyc-ghost-ring">' +
                    '<circle cx="46" cy="46" r="40" stroke="#333" stroke-width="5" fill="none" stroke-dasharray="6 7"/>' +
                    '<text x="46" y="51" text-anchor="middle" font-family="\'SF Mono\',ui-monospace,monospace" font-size="14" font-weight="700" fill="#52525b" letter-spacing="-0.02em">0/0</text>' +
                '</svg>' +
                '<div style="font-size:17px;font-weight:700;letter-spacing:-0.01em;">No active cycles</div>' +
                '<div style="font-size:12.5px;color:#71717a;margin-top:6px;line-height:1.4;max-width:240px;margin-left:auto;margin-right:auto;">Start a new cycle to track dosing, supply, and adherence over time.</div>' +
                '<button class="cyc-start-btn" onclick="openStartCycleSheet()">+ Start a cycle</button>' +
                quickPillsHtml +
            '</div>' +
        '</div>';

        var completedHtml = '';
        if (completed.length) {
            completedHtml = '<div style="padding:22px 18px 0;display:flex;align-items:center;gap:10px;">' +
                '<div style="font-size:11px;color:#71717a;letter-spacing:0.18em;text-transform:uppercase;font-weight:700;white-space:nowrap;">COMPLETED · ' + completed.length + '</div>' +
                '<div class="cyc-section-line"></div>' +
                '</div>' +
                '<div class="cyc-completed-list">' +
                completed.map(renderCompletedRow).join('') +
                '</div>';
        }

        feedEl.innerHTML = '<div style="padding:14px 18px 6px;">' +
            '<div style="font-size:28px;font-weight:700;letter-spacing:-0.025em;line-height:1.1;">Cycles</div>' +
            '<div class="cyc-mono" style="margin-top:4px;font-size:12px;color:#71717a;letter-spacing:0.04em;">' + subtitleEmpty + '</div>' +
            '</div>' +
            emptyHtml + completedHtml;
        return;
    }

    // Supply shortfall only applies to vial-tracked peptides
    function cycleNeedsSupply(c) {
        var p = appData.peptides.find(function(x) { return x.id === c.peptideId; });
        if (!p || (p.trackingMode || 'simple') === 'simple') return false;
        return cycleSupplyDays(c, p) < cycleDaysLeft(c);
    }

    var sorted = active.slice().sort(function(a, b) {
        return (cycleNeedsSupply(a) ? 0 : 1) - (cycleNeedsSupply(b) ? 0 : 1);
    });

    var critCount = sorted.filter(cycleNeedsSupply).length;

    var subtitle = active.length + ' active · ' +
        (critCount > 0 ? critCount + ' need supply' : completed.length + ' completed');

    var activeCards = sorted.map(function(c) {
        var p = appData.peptides.find(function(x) { return x.id === c.peptideId; });
        return renderHeroCard(c, p);
    }).join('');

    var completedSect = '';
    if (completed.length) {
        completedSect = '<div style="padding:22px 18px 0;display:flex;align-items:center;gap:10px;">' +
            '<div style="font-size:11px;color:#71717a;letter-spacing:0.18em;text-transform:uppercase;font-weight:700;white-space:nowrap;">COMPLETED · ' + completed.length + '</div>' +
            '<div class="cyc-section-line"></div>' +
            '</div>' +
            '<div class="cyc-completed-list">' +
            completed.map(renderCompletedRow).join('') +
            '</div>';
    }

    feedEl.innerHTML =
        '<div style="padding:14px 18px 6px;">' +
            '<div style="font-size:28px;font-weight:700;letter-spacing:-0.025em;line-height:1.1;">Cycles</div>' +
            '<div class="cyc-mono" style="margin-top:4px;font-size:12px;color:#71717a;letter-spacing:0.04em;">' + subtitle + '</div>' +
        '</div>' +
        '<div class="cyc-section-hdr">' +
            '<div class="cyc-section-lbl-active">ACTIVE · ' + active.length + '</div>' +
            '<div class="cyc-section-line"></div>' +
            '<button class="cyc-new-btn" onclick="openStartCycleSheet()">+ New cycle</button>' +
        '</div>' +
        '<div class="cyc-cards-list">' + activeCards + '</div>' +
        completedSect;
}

// ── Detail view ───────────────────────────────────────────────
function showCycleDetail(cycleId) {
    var feedEl   = document.getElementById('cycles-feed');
    var detailEl = document.getElementById('cycles-detail');
    if (!feedEl || !detailEl) return;

    var c = (appData.cycles || []).find(function(x) { return x.id === cycleId; });
    if (!c) return;
    var p = appData.peptides.find(function(x) { return x.id === c.peptideId; });
    var color = c.color || 'var(--accent)';
    var wk = cycleWeekOf(c);
    var pct = cyclePct(c);
    var dl = cycleDaysLeft(c);
    var dpw = p ? (p.dosesPerWeek || 0) : 0;
    var doseStr = cycleDailyDoseStr(p);
    var ringLabel = (Math.floor(wk) + 1) + '/' + (c.plannedDuration || '?');
    var vialsLeft = p ? (p.vialsOnHand || 0) : 0;
    var vialsUsed = cycleVialsUsed(c, p);
    var totalVials = vialsUsed + vialsLeft;
    var dosesLeft = cycleDosesLeft(c, p);
    var supplyDays = cycleSupplyDays(c, p);
    var simple = !p || (p.trackingMode || 'simple') === 'simple';
    var runsOutShort = !simple && supplyDays < dl;

    var isActiveCycle = c.status === 'active';
    var scheduleDays = cycleScheduleDays(p);
    var actualDoses = getCycleDoses(cycleId).length;
    var adherence = 100;
    if (scheduleDays && scheduleDays.length) {
        var expectedDoses;
        if (isActiveCycle) {
            var todayMonIdx = (new Date().getDay() + 6) % 7;
            var scheduledIdxs = scheduleDays.map(function(d) { return (d + 6) % 7; }).sort(function(a,b){return a-b;});
            var doneDots = scheduledIdxs.filter(function(idx) { return idx <= todayMonIdx; }).length;
            expectedDoses = Math.floor(cycleWeekOf(c)) * dpw + doneDots;
        } else {
            // Completed cycle: judge adherence against the whole planned run,
            // not against today's position in the calendar week.
            expectedDoses = (c.plannedDuration || 0) * dpw;
        }
        adherence = expectedDoses > 0 ? Math.min(100, Math.round(actualDoses / expectedDoses * 100)) : 100;
    }

    var largeRing = buildCycleRing(pct, color, 108, 8, ringLabel);

    var supplyPct = totalVials > 0 ? (vialsLeft / totalVials) * 100 : 0;
    var supplyTag = runsOutShort
        ? (function() {
            var d = new Date(); d.setDate(d.getDate() + supplyDays);
            var ds = d.toLocaleDateString('en-US',{month:'short',day:'numeric'}).toUpperCase();
            return '<span style="font-size:10px;color:#f59e0b;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.08em;font-weight:700;">RUNS OUT ' + ds + '</span>';
          }())
        : '<span style="font-size:10px;color:#22c55e;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.08em;font-weight:700;">✓ COVERS CYCLE</span>';

    var weekDayLabels = ['M','T','W','T','F','S','S'];
    var dow = new Date().getDay();
    var todayMonIdx2 = (dow + 6) % 7;
    var weekCells = weekDayLabels.map(function(lbl, i) {
        var jsDay = (i + 1) % 7;
        var isScheduled = scheduleDays ? scheduleDays.indexOf(jsDay) > -1 : false;
        var isPast  = i < todayMonIdx2;
        var isToday = i === todayMonIdx2;
        var cellBg = isToday ? color + '22' : '#1a1a1a';
        var cellBorder = isToday ? '1px solid ' + color : '1px solid #262626';
        var lblColor = isToday ? color : '#52525b';
        var dotHtml;
        if (isScheduled) {
            var dotFill = (isPast || isToday) ? color : 'transparent';
            var dotBorder = (isPast || isToday) ? color : '#333';
            var dotGlyph = isPast ? '✓' : (isToday ? '!' : '');
            dotHtml = '<div style="width:14px;height:14px;border-radius:7px;background:' + dotFill + ';border:1.5px solid ' + dotBorder + ';display:flex;align-items:center;justify-content:center;font-size:9px;color:#fff;font-weight:800;">' + dotGlyph + '</div>';
        } else {
            dotHtml = '<div style="width:3px;height:3px;border-radius:2px;background:#52525b;"></div>';
        }
        return '<div style="background:' + cellBg + ';border:' + cellBorder + ';border-radius:8px;padding:8px 4px;display:flex;flex-direction:column;align-items:center;gap:5px;min-height:56px;">' +
            '<div style="font-size:10px;color:' + lblColor + ';font-family:\'SF Mono\',ui-monospace,monospace;font-weight:700;letter-spacing:0.04em;">' + lbl + '</div>' +
            dotHtml +
        '</div>';
    }).join('');

    var recentDoses = getCycleDoses(cycleId).slice().sort(function(a,b) {
        return (b.date + (b.time||'')).localeCompare(a.date + (a.time||''));
    }).slice(0, 5);

    var recentHtml = recentDoses.map(function(d, i) {
        var dateLabel = new Date(d.date + 'T00:00:00').toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
        var metaParts = [];
        if (d.amount) metaParts.push(d.amount + ' ' + (d.unit || ''));
        if (d.site) metaParts.push(d.site);
        if (d.time) metaParts.push(d.time);
        var borderBot = i < recentDoses.length - 1 ? 'border-bottom:1px solid #262626;' : '';
        return '<div style="padding:11px 14px;' + borderBot + 'display:flex;align-items:center;gap:12px;">' +
            '<div style="width:6px;height:6px;border-radius:3px;background:' + color + ';opacity:0.7;flex-shrink:0;"></div>' +
            '<div style="flex:1;min-width:0;">' +
                '<div style="font-size:13px;font-weight:600;">' + dateLabel + '</div>' +
                '<div style="font-size:11px;color:#71717a;margin-top:1px;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.02em;">' + escapeHtml(metaParts.join(' · ')) + '</div>' +
            '</div>' +
            '<button style="width:22px;height:22px;border-radius:11px;background:transparent;border:1px solid #333;color:#52525b;font-size:10px;cursor:pointer;display:flex;align-items:center;justify-content:center;" onclick="openEditDoseModal(\'' + d.id + '\')">›</button>' +
        '</div>';
    }).join('');

    var endCycleBtn = c.status === 'active'
        ? '<div style="padding:14px 18px 0;"><button class="cyc-end-cycle-btn" onclick="promptEndCycle(\'' + c.id + '\')">End Cycle</button></div>'
        : '';

    feedEl.style.display   = 'none';
    detailEl.style.display = '';
    detailEl.innerHTML =
        '<div class="cyc-detail-back" onclick="hideCycleDetail()">‹ Cycles</div>' +
        '<div style="padding:0 18px 6px;">' +
            '<div style="font-size:24px;font-weight:700;letter-spacing:-0.02em;">' + escapeHtml(c.peptideName) + '</div>' +
            '<div class="cyc-mono" style="font-size:12px;color:#71717a;margin-top:3px;letter-spacing:0.04em;">' + doseStr + ' · ' + dpw + '× / wk · ' + (isActiveCycle ? dl + 'd left' : 'ended ' + cycleEndDateStr(c)) + '</div>' +
        '</div>' +
        '<div style="padding:0 18px;">' +
            '<div class="cyc-detail-hero" style="position:relative;overflow:hidden;">' +
                '<div style="position:absolute;left:0;top:0;bottom:0;width:3px;background:' + color + ';"></div>' +
                '<div style="display:flex;align-items:center;gap:16px;">' +
                    largeRing +
                    '<div style="flex:1;min-width:0;">' +
                        '<div class="cyc-mono" style="font-size:11px;color:' + color + ';letter-spacing:0.14em;font-weight:700;">' + (isActiveCycle ? 'ACTIVE' : 'COMPLETED') + '</div>' +
                        '<div class="cyc-mono" style="font-size:26px;font-weight:700;margin-top:2px;letter-spacing:-0.03em;line-height:1;">' + adherence + '%</div>' +
                        '<div class="cyc-mono" style="font-size:10px;color:#52525b;letter-spacing:0.1em;text-transform:uppercase;margin-top:2px;">ADHERENCE</div>' +
                        '<div class="cyc-mono" style="font-size:11.5px;color:#71717a;margin-top:10px;letter-spacing:0.04em;">' + cycleStartDateStr(c) + ' → ' + cycleEndDateStr(c) + '</div>' +
                    '</div>' +
                '</div>' +
            '</div>' +
        '</div>' +
        (simple ? '' :
        '<div style="padding:12px 18px 0;">' +
            '<span class="cyc-section-lbl">SUPPLY</span>' +
            '<div class="cyc-panel-card">' +
                '<div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:10px;">' +
                    '<div>' +
                        '<span class="cyc-mono" style="font-size:22px;font-weight:700;letter-spacing:-0.02em;">' + vialsLeft.toFixed(1) + '</span>' +
                        '<span class="cyc-mono" style="font-size:11px;color:#71717a;margin-left:6px;letter-spacing:0.04em;">vials · ' + dosesLeft + ' doses</span>' +
                    '</div>' +
                    supplyTag +
                '</div>' +
                '<div style="position:relative;height:10px;background:#1a1a1a;border:1px solid #262626;border-radius:5px;overflow:hidden;">' +
                    '<div style="position:absolute;left:0;top:0;bottom:0;width:' + supplyPct.toFixed(1) + '%;background:' + color + ';"></div>' +
                '</div>' +
                '<div style="display:flex;justify-content:space-between;margin-top:5px;font-size:10px;color:#52525b;font-family:\'SF Mono\',ui-monospace,monospace;letter-spacing:0.06em;">' +
                    '<span>USED ' + vialsUsed.toFixed(1) + '</span>' +
                    '<span>TOTAL ' + totalVials.toFixed(1) + '</span>' +
                '</div>' +
            '</div>' +
        '</div>') +
        '<div style="padding:14px 18px 0;">' +
            '<span class="cyc-section-lbl">THIS WEEK</span>' +
            '<div class="cyc-panel-card">' +
                '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px;">' + weekCells + '</div>' +
            '</div>' +
        '</div>' +
        '<div style="padding:14px 18px 0;">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
                '<span class="cyc-section-lbl" style="margin-bottom:0;">RECENT DOSES</span>' +
                '<span class="cyc-mono" style="font-size:10px;color:#52525b;">' + actualDoses + ' total</span>' +
            '</div>' +
            '<div style="background:#141414;border:1px solid #262626;border-radius:14px;overflow:hidden;">' +
                (recentHtml || '<div style="padding:16px;color:#52525b;font-size:13px;text-align:center;">No doses recorded yet</div>') +
            '</div>' +
        '</div>' +
        endCycleBtn +
        '<div style="height:24px;"></div>';
}

function hideCycleDetail() {
    var feedEl   = document.getElementById('cycles-feed');
    var detailEl = document.getElementById('cycles-detail');
    if (feedEl)   feedEl.style.display   = '';
    if (detailEl) detailEl.style.display = 'none';
}

function goToCycleDetail(cycleId) {
    switchTab('cycles');
    showCycleDetail(cycleId);
}

// ── Start-a-cycle sheet ───────────────────────────────────────
function openStartCycleSheet(peptideId) {
    var activePids = (appData.cycles || [])
        .filter(function(c) { return c.status === 'active'; })
        .map(function(c) { return c.peptideId; });
    var avail = (appData.peptides || []).filter(function(p) { return activePids.indexOf(p.id) === -1; });
    if (!avail.length) {
        alert((appData.peptides || []).length
            ? 'All peptides already have active cycles.'
            : 'Add a peptide in Supply first.');
        return;
    }
    var sel = document.getElementById('sc-peptide');
    sel.innerHTML = avail.map(function(p) {
        return '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>';
    }).join('');
    if (peptideId && avail.find(function(p) { return p.id === peptideId; })) sel.value = peptideId;
    scPrefillWeeks();
    document.getElementById('sc-date').value = localDateStr();
    document.getElementById('start-cycle-modal').classList.add('active');
}

// Prefill duration from the peptide's configured cycle length, else its most
// recent cycle — Quick-mode peptides usually have neither, leaving it blank.
function scPrefillWeeks() {
    var pid = document.getElementById('sc-peptide').value;
    var p = (appData.peptides || []).find(function(x) { return x.id === pid; });
    var last = (appData.cycles || [])
        .filter(function(c) { return c.peptideId === pid && c.plannedDuration; })
        .sort(function(a, b) { return (b.createdAt || '').localeCompare(a.createdAt || ''); })[0];
    document.getElementById('sc-weeks').value =
        (p && p.cycleDuration) || (last && last.plannedDuration) || '';
}

document.getElementById('sc-peptide').addEventListener('change', scPrefillWeeks);

document.getElementById('start-cycle-form').addEventListener('submit', function(e) {
    e.preventDefault();
    var pid   = document.getElementById('sc-peptide').value;
    var weeks = parseInt(document.getElementById('sc-weeks').value, 10);
    var date  = document.getElementById('sc-date').value || localDateStr();
    if (!pid || !weeks || weeks < 1) { alert('Pick a peptide and a duration in weeks.'); return; }
    // Warn (don't block) if a same-class washout is still running.
    var startP = (appData.peptides || []).find(function(x) { return x.id === pid; });
    var cls = startP ? peptideClassFromName(startP.name) : null;
    var wo = activeWashoutForClass(cls);
    if (wo) {
        var msg = classLabel(cls) + ' washout is still active until ' + washoutEndStr(wo) +
            ' (' + washoutDaysLeft(wo) + 'd left, from ' + wo.peptideName + ').\n\nStart this cycle anyway?';
        if (!confirm(msg)) return;
    }
    var c = startCycle(pid, date, weeks);
    if (!c) { alert('Could not start the cycle.'); return; }
    closeModal('start-cycle-modal');
    renderSupply();
    renderCycles();
});

// Washout prompt buttons (end-cycle modal).
document.getElementById('washout-confirm-btn').addEventListener('click', function() {
    var w = parseInt(document.getElementById('washout-weeks').value, 10) || 0;
    var id = _washoutCycleId; _washoutCycleId = null;
    if (id) endCycle(id, w);
});
document.getElementById('washout-skip-btn').addEventListener('click', function() {
    var id = _washoutCycleId; _washoutCycleId = null;
    if (id) endCycle(id, 0);
});

// openCycleModal: redirect to inline detail so endCycle closeModal('cycle-modal') stays safe
function openCycleModal(cycleId) {
    showCycleDetail(cycleId);
}

// ── DOSE LOG ──────────────────────────────────────────────────
function updateDoseDropdown() {
    var sel = document.getElementById('ld-pep-select');
    if (!sel) return;
    var cur = sel.value;
    sel.innerHTML = '<option value="">Select peptide…</option>' +
        (appData.peptides || []).map(function(p) {
            return '<option value="' + p.id + '">' + escapeHtml(p.name) + (p.reconstituted ? ' ✓' : '') + '</option>';
        }).join('');
    if (cur && (appData.peptides || []).find(function(x) { return x.id === cur; })) sel.value = cur;
}

document.getElementById('dose-peptide').addEventListener('change', function() {
    var id  = this.value;
    var ref = document.getElementById('quick-reference');
    var cnt = document.getElementById('quick-reference-content');
    if (!id) { ref.style.display = 'none'; return; }
    var p = appData.peptides.find(function(x) { return x.id === id; });
    if (!p) { ref.style.display = 'none'; return; }

    var du = dispUnit(p);
    document.getElementById('log-dose-label').textContent = 'Dose (' + du + ') *';
    if (p.dailyDose) document.getElementById('dose-amount').value = dispAmt(p.dailyDose, p);

    if (p.reconstituted) {
        var ri = calcReconInfo(p);
        cnt.innerHTML = '<div class="dose-calc">' +
            '<p><strong>' + escapeHtml(p.name) + '</strong> — Active vial</p>' +
            '<p>Draw <span class="highlight">' + ri.mlPerDose.toFixed(3) + ' mL</span> — <span class="highlight">' + ri.units.toFixed(1) + ' units</span></p>' +
            '<p>For ' + dispAmt(p.dailyDose, p) + ' ' + du + ' | Remaining: ' + ri.remainingUnits.toFixed(1) + ' ' + du + ' (' + ri.dosesRemaining + ' doses)</p></div>';
    } else {
        cnt.innerHTML = '<div class="dose-calc" style="border:1px solid var(--warning);background:rgba(245,158,11,0.08);"><p><strong>⚠️ ' + escapeHtml(p.name) + ' not reconstituted.</strong></p></div>';
    }
    ref.style.display = 'block';
});

document.getElementById('dose-date').value = localDateStr();

document.getElementById('dose-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    var id = document.getElementById('dose-peptide').value;
    var p  = appData.peptides.find(function(x) { return x.id === id; });
    if (!p) { alert('Select a peptide.'); return; }

    var site = document.getElementById('injection-site').value || null;
    if (!site) { alert('Select an injection site.'); return; }

    var amount = parseFloat(document.getElementById('dose-amount').value);
    if (!amount || amount <= 0) { alert('Set a dose amount for ' + p.name + ' before logging.'); return; }

    var doseDate  = document.getElementById('dose-date').value || localDateStr();
    var doseTime  = document.getElementById('dose-time').value || (function() {
        var n = new Date();
        return String(n.getHours()).padStart(2,'0') + ':' + String(n.getMinutes()).padStart(2,'0');
    })();
    var du        = dispUnit(p);
    var mcgAmount = toMcg(amount, p);

    // Snapshot pre-state for transactional Undo
    var snapshot = {
        peptideId: p.id,
        prevReconstituted: p.reconstituted ? JSON.parse(JSON.stringify(p.reconstituted)) : null,
        prevVialsOnHand: p.vialsOnHand,
        cycleStartedId: null,
        prevSelectedSite: site
    };

    if (p.reconstituted) {
        var totalUnits = (p.reconstituted.remainingUnits !== undefined)
            ? p.reconstituted.remainingUnits
            : vialCapacity(p);
        p.reconstituted.remainingUnits = Math.max(0, totalUnits - mcgAmount);
        var vialEmptied = (totalUnits - mcgAmount <= 0);
        if (vialEmptied) {
            p.reconstituted = null;
            p.vialsOnHand   = Math.max(0, p.vialsOnHand - 1);
        }
        try { await dbPut('peptides', p); } catch(err) { alert('Save failed: ' + err.message); return; }
    }

    var hadActiveCycle = (appData.cycles || []).some(function(c) { return c.peptideId === id && c.status === 'active'; });
    if (!hadActiveCycle && p.cycleDuration) {
        var cyclesBefore = (appData.cycles || []).length;
        startCycle(id, doseDate);
        // Capture the just-started cycle so Undo can reverse it
        if ((appData.cycles || []).length > cyclesBefore) {
            snapshot.cycleStartedId = appData.cycles[appData.cycles.length - 1].id;
        }
    }

    var dose = {
        id: genId(), peptideId: id, peptideName: p.name,
        date: doseDate,
        time: doseTime,
        amount: amount, unit: du,
        site: site,
        notes: document.getElementById('dose-notes').value.trim() || null,
        loggedAt: new Date().toISOString()
    };

    try {
        await dbPut('doses', dose);
        appData.doses.push(dose);
    } catch(err) { alert('Save failed: ' + err.message); return; }

    snapshot.doseId = dose.id;
    logDoseState.lastSnapshot = snapshot;

    renderSupply();
    renderHistory();
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    checkLowStockNotification();

    // Reset note field for next time
    var nta = document.getElementById('ld-note-textarea');
    if (nta) { nta.value = ''; document.getElementById('dose-notes').value = ''; }
    var nc = document.getElementById('ld-note-counter');
    if (nc) nc.textContent = '0 / 140';
    document.querySelectorAll('.ld-note-chip.active').forEach(function(c) { c.classList.remove('active'); });
    var noteCard = document.getElementById('ld-note-card');
    if (noteCard) noteCard.style.display = 'none';
    logDoseState.noteOpen = false;

    // Clear date/time/amount so next renderLogDosePlate fills fresh defaults
    document.getElementById('dose-date').value   = '';
    document.getElementById('dose-time').value   = '';
    document.getElementById('dose-amount').value = '';

    showLoggedScreen(dose, p);
});

// ── LOG DOSE V2 (hero plate + chip grid) ──────────────────────
var logDoseState = {
    peptideId:        null,
    selectedSite:     null,
    recommendedSite:  null,
    isOffRotation:    false,
    showWarning:      false,
    noteOpen:         false,
    moreSitesOpen:    false,
    siteView:         'map',
    autoDismissTimer: null,
    lastSnapshot:     null
};

var LD_CANONICAL_SITES = [
    'Abdomen - Left',  'Abdomen - Right',
    'Thigh - Left',    'Thigh - Right',
    'Glute - Left',    'Glute - Right',
    'Deltoid - Left',  'Deltoid - Right'
];

function ldDaysSinceDate(dateStr) {
    if (!dateStr) return Infinity;
    var d = new Date(dateStr + 'T00:00:00');
    var t = new Date(); t.setHours(0,0,0,0);
    return Math.max(0, Math.round((t - d) / 86400000)); // round: DST-safe
}

function ldGetPeptideLastUsedMap(peptideId) {
    var doses = (appData.doses || [])
        .filter(function(d) { return d.peptideId === peptideId && d.site; })
        .sort(function(a,b) {
            return b.date.localeCompare(a.date) || ((b.time || '').localeCompare(a.time || ''));
        });
    var map = {};
    doses.forEach(function(d) {
        if (map[d.site] === undefined) map[d.site] = ldDaysSinceDate(d.date);
    });
    return map;
}

// Sites the user actually uses, learned from dose history. Prefers this
// peptide's own history, falls back to all doses. Returns null while there
// isn't enough history to know (cold start) — callers must not guess then.
function ldGetRepertoire(peptideId) {
    function distinctSites(doses) {
        var seen = {}, out = [];
        doses.forEach(function(d) {
            if (d.site && LD_CANONICAL_SITES.indexOf(d.site) > -1 && !seen[d.site]) {
                seen[d.site] = true;
                out.push(d.site);
            }
        });
        return out;
    }
    var all = (appData.doses || []).filter(function(d) { return d.site; });
    var own = all.filter(function(d) { return d.peptideId === peptideId; });
    if (own.length >= 5) {
        var sites = distinctSites(own);
        if (sites.length) return sites;
    }
    if (all.length >= 5) {
        var gsites = distinctSites(all);
        if (gsites.length) return gsites;
    }
    return null;
}

function ldGetRecommended(peptideId) {
    var rep = ldGetRepertoire(peptideId);
    if (!rep) return null; // cold start — don't suggest sites the user may never use
    var map = ldGetPeptideLastUsedMap(peptideId);
    var best = null, bestDays = -1;
    rep.forEach(function(s) {
        var days = (map[s] === undefined) ? Infinity : map[s];
        if (days > bestDays) { bestDays = days; best = s; }
    });
    return best;
}

function ldGetCyclePos(peptideId) {
    var c = (appData.cycles || []).find(function(x) {
        return x.peptideId === peptideId && x.status === 'active';
    });
    if (!c || !c.plannedDuration) return null;
    var start = new Date(c.startDate + 'T00:00:00');
    var t = new Date(); t.setHours(0,0,0,0);
    var diffDays = Math.max(0, Math.round((t - start) / 86400000)); // round: DST-safe
    var week = Math.min(c.plannedDuration, Math.floor(diffDays / 7) + 1);
    return week + ' / ' + c.plannedDuration;
}

function ldStatusOf(daysSince, isRecommended) {
    if (isRecommended)          return 'rec';
    if (daysSince === Infinity) return 'new';
    if (daysSince <= 1)         return 'hot';
    if (daysSince <= 4)         return 'warn';
    return 'ok';
}

function ldFormatDays(daysSince) {
    if (daysSince === Infinity) return '—';
    if (daysSince === 0)        return 'today';
    return daysSince + 'd';
}

function ldFormatTime12(t) {
    if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return '';
    var parts = t.split(':');
    var h = parseInt(parts[0], 10);
    var m = parts[1];
    var ampm = h >= 12 ? 'PM' : 'AM';
    var hh = h % 12 || 12;
    return hh + ':' + m + ' ' + ampm;
}

function ldFormatRegionSide(site) {
    if (!site) return { region: '—', side: '—', abbrev: '' };
    var parts = site.split(' - ');
    var region = parts[0] || '—';
    var side   = parts[1] === 'Left' ? 'Left side' : (parts[1] === 'Right' ? 'Right side' : '—');
    var abbrev = parts[1] === 'Left' ? 'L' : (parts[1] === 'Right' ? 'R' : '');
    return { region: region, side: side, abbrev: abbrev };
}

// Recompute the inline "X units" readout based on the current dose-amount input.
// Called on initial render AND on every keystroke in the amount input.
function ldRecalcUnits() {
    var readout = document.getElementById('ld-units-readout');
    if (!readout) return;
    var p = (appData.peptides || []).find(function(x) { return x.id === logDoseState.peptideId; });
    var amtEl = document.getElementById('dose-amount');
    var amtVal = amtEl ? parseFloat(amtEl.value) : NaN;
    if (!p || !p.reconstituted || isNaN(amtVal) || amtVal <= 0) {
        readout.textContent = '— units';
        return;
    }
    // Build a transient peptide with the user's typed dose, in mcg, then reuse calcReconInfo
    var mcgAmt = toMcg(amtVal, p);
    var probe  = Object.assign({}, p, { dailyDose: mcgAmt });
    var ri = calcReconInfo(probe);
    if (ri && ri.units) {
        readout.textContent = ri.units.toFixed(1) + ' units';
    } else {
        readout.textContent = '— units';
    }
}

function ldPickDefaultPeptide() {
    if (logDoseState.peptideId) {
        var existing = (appData.peptides || []).find(function(x) { return x.id === logDoseState.peptideId; });
        if (existing) return existing.id;
    }
    // First peptide with a scheduled dose today, prefer untaken
    if (typeof getTodaysSchedule === 'function') {
        var todays = getTodaysSchedule();
        var untaken = todays.find(function(item) { return !item.taken; });
        if (untaken) return untaken.peptide.id;
        if (todays.length) return todays[0].peptide.id;
    }
    return (appData.peptides && appData.peptides[0]) ? appData.peptides[0].id : null;
}

function renderLogDosePlate() {
    var formScreen = document.getElementById('ld-form-screen');
    if (!formScreen) return;

    // Make sure we're showing the form (not the logged overlay)
    var loggedScreen = document.getElementById('ld-logged-screen');
    if (loggedScreen) loggedScreen.style.display = 'none';
    formScreen.style.display = 'block';

    // Populate peptide select
    updateDoseDropdown();

    // No peptides at all → empty state
    if (!appData.peptides || !appData.peptides.length) {
        renderLogDoseEmptyState();
        return;
    }

    // Decide active peptide
    var pid = logDoseState.peptideId || ldPickDefaultPeptide();
    var p   = (appData.peptides || []).find(function(x) { return x.id === pid; });
    if (!p) {
        renderLogDoseEmptyState();
        return;
    }
    logDoseState.peptideId = p.id;
    var pepSelect = document.getElementById('ld-pep-select');
    if (pepSelect) pepSelect.value = p.id;

    // Sync form inputs — only fill defaults when empty so that user edits
    // and calendar-chosen dates/times survive site changes and re-renders.
    document.getElementById('dose-peptide').value = p.id;
    var dateEl = document.getElementById('dose-date');
    if (!dateEl.value) dateEl.value = localDateStr();
    var timeEl = document.getElementById('dose-time');
    if (!timeEl.value) {
        var now = new Date();
        timeEl.value = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    }
    var amtEl = document.getElementById('dose-amount');
    if (p.dailyDose && !amtEl.value) amtEl.value = dispAmt(p.dailyDose, p);
    // Reflect the peptide's display unit in the inline label
    var metaUnitEl = document.getElementById('ld-meta-unit');
    if (metaUnitEl) metaUnitEl.textContent = dispUnit(p);

    // Rotation calc — suggestions rotate within the user's learned repertoire
    var lastUsedMap = ldGetPeptideLastUsedMap(p.id);
    var repertoire  = ldGetRepertoire(p.id);
    var recommended = ldGetRecommended(p.id);
    logDoseState.recommendedSite = recommended;

    // Default to recommended on first render or after a fresh log
    if (!logDoseState.selectedSite) logDoseState.selectedSite = recommended;
    var sel = logDoseState.selectedSite;

    // Off-rotation flags — no recommendation (cold start) means nothing to be off of
    var isOffRot   = recommended ? (sel !== recommended) : false;
    var selDays    = (sel && lastUsedMap[sel] !== undefined) ? lastUsedMap[sel] : Infinity;
    // Warn threshold scales with how often each site naturally comes back up:
    // 4 sites at 1 dose/day revisits each site every ~4 days — that's correct
    // use, not a warning. Warn only well inside the expected gap.
    var warnThresh = 5;
    if (repertoire) {
        var dosesPerDay = Math.max(1 / 7, (p.dosesPerWeek || 7) / 7);
        warnThresh = Math.max(1, Math.min(5, Math.ceil(repertoire.length / dosesPerDay / 2)));
    }
    var showWarn   = isOffRot && selDays !== Infinity && selDays < warnThresh;
    logDoseState.isOffRotation = isOffRot;
    logDoseState.showWarning   = showWarn;

    // Show all form sections (in case they were hidden by empty state)
    var logCard = document.getElementById('ld-log-card');
    if (logCard) logCard.style.display = '';
    var fieldsEl = document.getElementById('ld-log-fields');
    if (fieldsEl) fieldsEl.style.display = '';
    var emptyEl  = document.getElementById('ld-empty-msg');
    if (emptyEl)  emptyEl.style.display  = 'none';
    var primaryWrap  = document.querySelector('.ld-primary-wrap');
    var addNoteWrap  = document.querySelector('.ld-add-note-wrap');
    var chooseSec    = document.querySelector('.ld-choose-section');
    if (primaryWrap) primaryWrap.style.display = '';
    if (addNoteWrap) addNoteWrap.style.display = '';
    if (chooseSec)   chooseSec.style.display   = '';

    // ── Log details card ──
    var col = getPeptideColor(p);
    document.getElementById('ld-color-stripe').style.background = col;

    // Refresh the "X units" readout from the current dose-amount value
    ldRecalcUnits();

    var rs = ldFormatRegionSide(sel);

    // ── Off-rotation warning ──
    var warning = document.getElementById('ld-warning');
    if (showWarn) {
        document.getElementById('ld-warning-text').textContent =
            'Off rotation. Used ' + selDays + ' day' + (selDays === 1 ? '' : 's') +
            ' ago — consider a different side.';
        warning.style.display = 'flex';
    } else {
        warning.style.display = 'none';
    }

    // ── Primary button ──
    var btn = document.getElementById('ld-primary-btn');
    btn.textContent = sel ? ('Log to ' + rs.region + ' ' + rs.abbrev) : 'Select a site';
    btn.disabled    = !sel;
    btn.style.background = sel ? '' : 'var(--bg-tertiary)';

    // Hidden site input feeds the submit handler
    document.getElementById('injection-site').value = sel || '';

    // ── Site section: chip list or body map ──
    var isMap    = logDoseState.siteView === 'map';
    var chipGrid = document.getElementById('ld-chip-grid');
    var bodyMap  = document.getElementById('ld-body-map');
    if (chipGrid) chipGrid.style.display = isMap ? 'none' : '';
    if (bodyMap)  bodyMap.style.display  = isMap ? '' : 'none';
    if (isMap && bodyMap) {
        renderSiteRotation('ld-body-map', 'selectLogDoseSite', p.id);
    } else {
        renderLdChipGrid(lastUsedMap, recommended, repertoire);
    }
    var vbList = document.getElementById('ld-view-btn-list');
    var vbMap  = document.getElementById('ld-view-btn-map');
    if (vbList) vbList.classList.toggle('active', !isMap);
    if (vbMap)  vbMap.classList.toggle('active', isMap);

    // ── Section label carries the selection state ──
    var isRec = !!sel && (sel === recommended);
    document.getElementById('ld-choose-label').textContent =
        !sel ? 'Choose a site' : (isRec ? 'Site · suggested' : 'Site · selected');
}

function ldSetSiteView(v) {
    logDoseState.siteView = v;
    renderLogDosePlate();
}

function renderLdChipGrid(lastUsedMap, recommended, repertoire) {
    var grid = document.getElementById('ld-chip-grid');
    if (!grid) return;

    // Repertoire sites up front; everything else behind a "More sites" toggle.
    // No repertoire yet (cold start) → just show all sites.
    var primary, extra;
    if (repertoire) {
        primary = LD_CANONICAL_SITES.filter(function(s) { return repertoire.indexOf(s) > -1; });
        extra   = LD_CANONICAL_SITES.filter(function(s) { return repertoire.indexOf(s) === -1; });
    } else {
        primary = LD_CANONICAL_SITES.slice();
        extra   = [];
    }
    // Keep a collapsed-away selected site visible
    var sel = logDoseState.selectedSite;
    if (sel && !logDoseState.moreSitesOpen && extra.indexOf(sel) > -1) {
        primary.push(sel);
        extra = extra.filter(function(s) { return s !== sel; });
    }

    function chipHtml(site) {
        var days     = (lastUsedMap[site] === undefined) ? Infinity : lastUsedMap[site];
        var isRec    = (site === recommended);
        var isSelChp = (site === logDoseState.selectedSite);
        var status   = ldStatusOf(days, isRec);
        var label    = site.replace(' - Left', ' L').replace(' - Right', ' R');
        var lastTxt  = ldFormatDays(days);
        var cls      = 'ld-chip ld-status-' + status + (isSelChp ? ' selected' : '');
        var safeSite = site.replace(/'/g, "\\'");
        return '<button type="button" class="' + cls + '" onclick="selectLogDoseSite(\'' + safeSite + '\')">' +
               '<span class="ld-chip-status"></span>' +
               '<span class="ld-chip-label">' + escapeHtml(label) + '</span>' +
               '<span class="ld-chip-last">' + escapeHtml(lastTxt) + '</span>' +
               '</button>';
    }

    var html = primary.map(chipHtml).join('');
    if (extra.length) {
        if (logDoseState.moreSitesOpen) html += extra.map(chipHtml).join('');
        html += '<button type="button" class="ld-chip ld-chip-more" onclick="ldToggleMoreSites()">' +
                (logDoseState.moreSitesOpen ? '− Fewer sites' : '+ More sites') +
                '</button>';
    }
    grid.innerHTML = html;
}

function ldToggleMoreSites() {
    logDoseState.moreSitesOpen = !logDoseState.moreSitesOpen;
    renderLogDosePlate();
}

function renderLogDoseEmptyState() {
    // Hide active form sections, show simple empty message inside the peptide card area
    document.getElementById('ld-warning').style.display    = 'none';
    document.getElementById('ld-note-card').style.display  = 'none';
    var primaryWrap = document.querySelector('.ld-primary-wrap');
    var addNoteWrap = document.querySelector('.ld-add-note-wrap');
    var chooseSec   = document.querySelector('.ld-choose-section');
    if (primaryWrap) primaryWrap.style.display = 'none';
    if (addNoteWrap) addNoteWrap.style.display = 'none';
    if (chooseSec)   chooseSec.style.display   = 'none';
    document.getElementById('ld-color-stripe').style.background = 'var(--bg-tertiary)';
    // Swap form fields out for the empty-state message (don't clobber inputs)
    var fieldsEl = document.getElementById('ld-log-fields');
    if (fieldsEl) fieldsEl.style.display = 'none';
    var emptyEl = document.getElementById('ld-empty-msg');
    if (emptyEl)  emptyEl.style.display  = '';
}

function selectLogDoseSite(site) {
    logDoseState.selectedSite = site;
    renderLogDosePlate();
}

// Wire peptide select change
(function() {
    var sel = document.getElementById('ld-pep-select');
    if (sel) {
        sel.addEventListener('change', function() {
            logDoseState.peptideId    = this.value || null;
            logDoseState.selectedSite = null;     // re-pick recommended for new peptide
            // Dose amounts are peptide-specific — clear so the new peptide's
            // default fills in instead of silently keeping the old number.
            document.getElementById('dose-amount').value = '';
            renderLogDosePlate();
        });
    }
})();

// ── Note card handlers ──
function ldToggleNote() {
    var card = document.getElementById('ld-note-card');
    var link = document.getElementById('ld-add-note-link');
    if (!card || !link) return;
    logDoseState.noteOpen = !logDoseState.noteOpen;
    if (logDoseState.noteOpen) {
        card.style.display = 'block';
        link.textContent   = '− Hide note';
        var ta = document.getElementById('ld-note-textarea');
        if (ta) ta.focus();
    } else {
        card.style.display = 'none';
        link.textContent   = '+ Add note';
    }
}

function ldNoteInput(el) {
    var hidden = document.getElementById('dose-notes');
    if (hidden) hidden.value = el.value;
    var counter = document.getElementById('ld-note-counter');
    if (counter) counter.textContent = el.value.length + ' / 140';
    // Reflect chip "active" state if their text appears
    document.querySelectorAll('.ld-note-chip').forEach(function(c) {
        var t = c.dataset.text || c.textContent;
        c.classList.toggle('active', el.value.indexOf(t) > -1);
    });
}

function ldNoteChip(btn, text) {
    var ta = document.getElementById('ld-note-textarea');
    if (!ta) return;
    var hidden = document.getElementById('dose-notes');
    var idx = ta.value.indexOf(text);
    if (idx > -1) {
        // Remove this chip's text, plus a leading separator if present
        var before = ta.value.substring(0, idx).replace(/[,\s]+$/, '');
        var after  = ta.value.substring(idx + text.length).replace(/^[,\s]+/, '');
        var joined = (before && after) ? (before + ', ' + after) : (before + after);
        ta.value = joined;
        btn.classList.remove('active');
    } else {
        ta.value = ta.value ? (ta.value.replace(/\s+$/, '') + ', ' + text) : text;
        btn.classList.add('active');
    }
    if (hidden) hidden.value = ta.value;
    var counter = document.getElementById('ld-note-counter');
    if (counter) counter.textContent = ta.value.length + ' / 140';
}

// ── Logged confirmation screen + Undo ──
function showLoggedScreen(dose, p) {
    var formScreen   = document.getElementById('ld-form-screen');
    var loggedScreen = document.getElementById('ld-logged-screen');
    if (!loggedScreen) return;
    formScreen.style.display   = 'none';
    loggedScreen.style.display = 'flex';

    var du   = dose.unit;
    var rs   = ldFormatRegionSide(dose.site);
    var pos  = ldGetCyclePos(p.id);
    var when = (function() {
        var d  = new Date(dose.date + 'T00:00:00');
        var dt = d.toLocaleDateString('en-US', { month:'short', day:'numeric' });
        var tm = ldFormatTime12(dose.time);
        return dt + (tm ? (' · ' + tm) : '');
    })();

    document.getElementById('ld-logged-headline').textContent = p.name + ' · ' + dose.amount + ' ' + du;
    document.getElementById('ld-logged-sub').textContent      = rs.region + (rs.abbrev ? ' ' + rs.abbrev : '');
    document.getElementById('ld-logged-meta').textContent     = when + (pos ? ' · cycle ' + pos : '');

    // Trigger check-ring animation
    var ring = document.querySelector('#ld-logged-screen .ld-check-ring');
    if (ring) {
        ring.classList.remove('animate');
        // force reflow
        void ring.offsetWidth;
        ring.classList.add('animate');
    }

    // Reset for next use
    logDoseState.selectedSite = null;

    // Clear any prior timer, then auto-dismiss back to where the log started
    var returnTab = currentTab || 'dashboard';
    if (logDoseState.autoDismissTimer) clearTimeout(logDoseState.autoDismissTimer);
    logDoseState.autoDismissTimer = setTimeout(function() {
        logDoseState.autoDismissTimer = null;
        logDoseState.lastSnapshot = null;
        // Re-render plate so next time tracking opens it's fresh
        renderLogDosePlate();
        switchTab(returnTab);
    }, 1500);
}

// Fully reverse a just-logged dose from its log-time snapshot: remove the dose
// row, restore the peptide's pre-log recon/vial state, and remove any cycle the
// log auto-started. Shared by the logged-screen Undo and the dashboard "✓ Taken"
// undo so the two paths can't drift apart again.
async function revertLoggedDose(snap) {
    appData.doses = (appData.doses || []).filter(function(d) { return d.id !== snap.doseId; });
    try { await dbDelete('doses', snap.doseId); } catch(e) { /* swallow */ }

    var p = (appData.peptides || []).find(function(x) { return x.id === snap.peptideId; });
    if (p) {
        p.reconstituted = snap.prevReconstituted
            ? JSON.parse(JSON.stringify(snap.prevReconstituted))
            : null;
        p.vialsOnHand = snap.prevVialsOnHand;
        try { await dbPut('peptides', p); } catch(e) { /* swallow */ }
    }

    if (snap.cycleStartedId) {
        appData.cycles = (appData.cycles || []).filter(function(c) { return c.id !== snap.cycleStartedId; });
        try { await dbDelete('cycles', snap.cycleStartedId); } catch(e) { /* swallow */ }
    }
}

// Best-effort reversal of the vial depletion a dose applied when it was logged,
// for removals that have no log-time snapshot. Only same-day doses are credited
// back (an older dose may have come out of a previous vial), and only while a
// vial is active — an emptied-and-discarded vial can't be reconstructed.
async function restoreVialForDose(dose) {
    if (!dose || dose.date !== localDateStr()) return;
    var p = (appData.peptides || []).find(function(x) { return x.id === dose.peptideId; });
    if (!p || !p.reconstituted || !p.mgPerVial) return;
    var dep = doseToVialDepletion(dose.amount, dose.unit || 'mcg', p);
    if (!dep) return;
    var cap = vialCapacity(p);
    var rem = (p.reconstituted.remainingUnits !== undefined) ? p.reconstituted.remainingUnits : cap;
    p.reconstituted.remainingUnits = Math.min(cap, rem + dep);
    try { await dbPut('peptides', p); } catch(e) { /* swallow */ }
}

async function undoLastLog() {
    var snap = logDoseState.lastSnapshot;
    if (!snap) {
        // Nothing to undo — just go back to form
        var loggedScreen = document.getElementById('ld-logged-screen');
        var formScreen   = document.getElementById('ld-form-screen');
        if (loggedScreen) loggedScreen.style.display = 'none';
        if (formScreen)   formScreen.style.display   = 'block';
        return;
    }

    if (logDoseState.autoDismissTimer) {
        clearTimeout(logDoseState.autoDismissTimer);
        logDoseState.autoDismissTimer = null;
    }

    await revertLoggedDose(snap);

    // Restore selection so the user can re-tap or pick a different site
    logDoseState.selectedSite = snap.prevSelectedSite || null;
    logDoseState.lastSnapshot = null;

    // 5. Refresh everything
    renderSupply();
    renderHistory();
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    checkLowStockNotification();
    renderLogDosePlate();
}

// ── INJECTION SITE ROTATION ───────────────────────────────────
// Site coordinates on the body SVG (200×400 viewBox) — split by view
var BODY_SITE_POSITIONS = {
    front: {
        'Deltoid - Left':  { x: 136, y:  58 },
        'Deltoid - Right': { x:  93, y:  58 },
        'Abdomen - Left':  { x: 126, y: 100 },
        'Abdomen - Right': { x: 104, y: 100 },
        'Thigh - Left':    { x: 136, y: 152 },
        'Thigh - Right':   { x:  94, y: 152 }
    },
    back: {
        'Deltoid - Left':  { x:  54, y:  58 },
        'Deltoid - Right': { x:  96, y:  58 },
        'Glute - Left':    { x:  50, y: 133 },
        'Glute - Right':   { x: 100, y: 133 },
        'Thigh - Left':    { x:  55, y: 160 },
        'Thigh - Right':   { x:  95, y: 160 }
    }
};

function toggleBodyView(v, containerId, callbackFn, peptideId) {
    bodyView = v;
    renderSiteRotation(containerId, callbackFn, peptideId);
}

function renderSiteRotation(containerId, callbackFn, peptideId) {
    containerId = containerId || 'rotation-grid';
    callbackFn  = callbackFn  || 'selectSiteFromBody';
    var grid = document.getElementById(containerId);
    if (!grid) return;

    // Sort doses newest-first; index 0 = most recent
    var recent = appData.doses.slice().sort(function(a,b) {
        return b.date.localeCompare(a.date) || ((b.time||'').localeCompare(a.time||''));
    }).slice(0, 14);

    var lastUsed = {};
    recent.forEach(function(d,i) {
        if (d.site && lastUsed[d.site] === undefined) lastUsed[d.site] = i;
    });

    var allSites = INJECTION_SITES.filter(function(s) { return s !== 'Other'; });
    var positions = BODY_SITE_POSITIONS[bodyView];
    var viewSites = allSites.filter(function(s) { return positions[s]; });

    // Next = the repertoire-aware suggestion when we know the peptide,
    // else least-recently-used (or unused) across ALL sites
    var next = peptideId ? ldGetRecommended(peptideId) : null;
    if (!next) {
        var sorted = allSites.slice().sort(function(a,b) {
            return (lastUsed[b] !== undefined ? lastUsed[b] : 999) - (lastUsed[a] !== undefined ? lastUsed[a] : 999);
        });
        next = sorted[sorted.length - 1];
    }

    function colorFor(site) {
        var idx = lastUsed[site];
        if (site === next)        return 'var(--success)';
        if (idx === undefined)    return 'var(--bg-tertiary)';
        if (idx === 0)            return 'var(--danger)';
        if (idx <= 2)             return 'var(--warning)';
        return 'var(--text-secondary)';
    }
    function labelFor(site) {
        var idx = lastUsed[site];
        if (site === next)     return 'Next';
        if (idx === undefined) return 'Unused';
        if (idx === 0)         return 'Last used';
        return idx + ' dose' + (idx === 1 ? '' : 's') + ' ago';
    }

    var dotsSvg = viewSites.map(function(site) {
        var p = positions[site]; if (!p) return '';
        var c = colorFor(site);
        var isNext = (site === next);
        return '<g class="body-site' + (isNext ? ' next-pulse' : '') + '" data-site="' + escapeHtml(site) + '" onclick="' + callbackFn + '(\'' + site.replace(/'/g, "\\'") + '\')">' +
            '<circle cx="' + p.x + '" cy="' + p.y + '" r="9" fill="' + c + '" stroke="var(--bg-secondary)" stroke-width="2"/>' +
            '<title>' + escapeHtml(site) + ' — ' + labelFor(site) + '</title>' +
            '</g>';
    }).join('');

    var bodySvg =
        '<svg class="body-svg" viewBox="0 0 200 267" xmlns="http://www.w3.org/2000/svg">' +
            '<image href="silhouette-' + bodyView + '.png" x="0" y="0" width="200" height="267" preserveAspectRatio="xMidYMid meet"/>' +
            dotsSvg +
        '</svg>';

    var iF = bodyView === 'front';
    var pidArg = peptideId ? '\'' + peptideId + '\'' : 'null';
    var toggle =
        '<div class="body-view-toggle">' +
            '<button type="button" class="body-view-btn' + (iF ? ' active' : '') + '" onclick="toggleBodyView(\'front\',\'' + containerId + '\',\'' + callbackFn + '\',' + pidArg + ')">Front</button>' +
            '<button type="button" class="body-view-btn' + (!iF ? ' active' : '') + '" onclick="toggleBodyView(\'back\',\'' + containerId + '\',\'' + callbackFn + '\',' + pidArg + ')">Back</button>' +
        '</div>';

    var legend =
        '<div class="body-legend">' +
            '<h4>Status</h4>' +
            '<div class="body-legend-row"><span class="body-dot-legend" style="background:var(--success);"></span><span>Next (' + escapeHtml(next) + ')</span></div>' +
            '<div class="body-legend-row"><span class="body-dot-legend" style="background:var(--danger);"></span><span>Just used</span></div>' +
            '<div class="body-legend-row"><span class="body-dot-legend" style="background:var(--warning);"></span><span>Used recently</span></div>' +
            '<div class="body-legend-row"><span class="body-dot-legend" style="background:var(--text-secondary);"></span><span>3+ doses ago</span></div>' +
            '<div class="body-legend-row"><span class="body-dot-legend" style="background:var(--bg-tertiary);border:1px solid var(--border);"></span><span>Never used</span></div>' +
        '</div>';

    grid.innerHTML = toggle + '<div class="body-diagram-row">' + bodySvg + legend + '</div>';

    // Re-mark the current selection (lost on innerHTML rebuild / front-back flip)
    var selSite = null;
    if (containerId === 'ld-body-map')      selSite = logDoseState.selectedSite;
    if (containerId === 'site-picker-grid') selSite = sitePickerSelectedSite;
    if (selSite) {
        var g = grid.querySelector('.body-site[data-site="' + selSite.replace(/"/g, '\\"') + '"]');
        if (g) g.classList.add('selected');
    }
}

function selectSiteFromBody(site) {
    var inp = document.getElementById('injection-site');
    if (inp) inp.value = site;
    var lbl = document.getElementById('selected-site-display');
    if (lbl) lbl.textContent = site;
    document.querySelectorAll('#rotation-grid .body-site').forEach(function(g) { g.classList.remove('selected'); });
    var picked = document.querySelector('#rotation-grid .body-site[data-site="' + site.replace(/"/g, '\\"') + '"]');
    if (picked) picked.classList.add('selected');
}

function selectSiteForModal(site) {
    sitePickerSelectedSite = site;
    var lbl = document.getElementById('site-picker-selected-display');
    if (lbl) lbl.textContent = site;
    var btn = document.getElementById('site-picker-log-btn');
    if (btn) btn.disabled = false;
    document.querySelectorAll('#site-picker-grid .body-site').forEach(function(g) { g.classList.remove('selected'); });
    var picked = document.querySelector('#site-picker-grid .body-site[data-site="' + site.replace(/"/g, '\\"') + '"]');
    if (picked) picked.classList.add('selected');
}

// ── HISTORY ───────────────────────────────────────────────────
var historyVisibleDays = 14;

function dateMinus(dateStr, days) {
    var d = new Date(dateStr + 'T00:00:00');
    d.setDate(d.getDate() - days);
    return localDateStr(d); // NOT toISOString(): that shifts a day east of UTC
}

function hexToRgb(hex) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return null;
    return parseInt(hex.slice(1,3),16) + ',' + parseInt(hex.slice(3,5),16) + ',' + parseInt(hex.slice(5,7),16);
}

function renderHistoryStats(allDoses) {
    var today = localDateStr();
    var win14 = dateMinus(today, 13);
    var windowDoses = allDoses.filter(function(d) { return d.date >= win14 && d.date <= today; });
    document.getElementById('hist-stat-doses').textContent = windowDoses.length;
    var pepSet = {};
    windowDoses.forEach(function(d) { pepSet[d.peptideId || d.peptideName] = true; });
    document.getElementById('hist-stat-peptides').textContent = Object.keys(pepSet).length;
    var daySet = {};
    allDoses.forEach(function(d) { daySet[d.date] = true; });
    var streak = 0, cur = today;
    while (daySet[cur]) { streak++; cur = dateMinus(cur, 1); }
    document.getElementById('hist-stat-streak').textContent = streak;
}

function renderHistoryStrip(allDoses) {
    var today = localDateStr();
    var days = [];
    for (var i = 13; i >= 0; i--) days.push(dateMinus(today, i));

    var startD = new Date(days[0] + 'T00:00:00');
    var endD   = new Date(days[13] + 'T00:00:00');
    document.getElementById('hist-activity-range').textContent =
        startD.toLocaleDateString('en-US',{month:'short',day:'numeric'}) + ' – ' +
        endD.toLocaleDateString('en-US',{month:'short',day:'numeric'});

    var dayData = {};
    days.forEach(function(d) { dayData[d] = { count:0, colors:[] }; });
    allDoses.forEach(function(d) {
        if (!dayData[d.date]) return;
        dayData[d.date].count++;
        var p   = (appData.peptides||[]).find(function(x) { return x.id === d.peptideId; });
        var col = p ? getPeptideColor(p) : 'var(--accent)';
        if (dayData[d.date].colors.indexOf(col) === -1) dayData[d.date].colors.push(col);
    });

    var maxCount = Math.max.apply(null, days.map(function(d) { return dayData[d].count; }).concat([1]));

    document.getElementById('hist-bar-chart').innerHTML = days.map(function(date) {
        var dd = dayData[date];
        var h  = Math.max(4, Math.round((dd.count / maxCount) * 56));
        var bg;
        if (dd.count === 0) {
            bg = 'background:#2c2c2e;opacity:0.5;';
        } else if (dd.colors.length === 1) {
            bg = 'background:' + dd.colors[0] + ';';
        } else {
            bg = 'background:linear-gradient(to top,' + dd.colors.join(',') + ');';
        }
        return '<div class="hist-bar-col"><div class="hist-bar" style="height:' + h + 'px;' + bg + '" title="' + dd.count + ' dose' + (dd.count!==1?'s':'') + '"></div></div>';
    }).join('');

    document.getElementById('hist-bar-labels').innerHTML = days.map(function(date) {
        var isToday = date === today;
        var label   = new Date(date + 'T00:00:00').getDate();
        return '<div class="hist-bar-lbl' + (isToday ? ' today' : '') + '">' + label + '</div>';
    }).join('');
}

function renderHistory(filter) {
    filter = filter !== undefined ? filter : (document.getElementById('history-search') ? document.getElementById('history-search').value : '');
    var lc = filter.toLowerCase();

    var allDoses = (appData.doses || []).slice().sort(function(a,b) {
        var ka = b.date + (b.time||''); var kb = a.date + (a.time||'');
        return ka.localeCompare(kb);
    });

    renderHistoryStats(allDoses);
    renderHistoryStrip(allDoses);

    var doses = lc ? allDoses.filter(function(d) {
        return (d.peptideName||'').toLowerCase().indexOf(lc) > -1 ||
               (d.site||'').toLowerCase().indexOf(lc) > -1 ||
               (d.notes||'').toLowerCase().indexOf(lc) > -1;
    }) : allDoses;

    var today      = localDateStr();
    var cutoff     = dateMinus(today, historyVisibleDays - 1);
    var visible    = doses.filter(function(d) { return d.date >= cutoff; });
    var hasMore    = doses.some(function(d)   { return d.date < cutoff; });

    var feed     = document.getElementById('hist-feed');
    var emptyEl  = document.getElementById('hist-empty');
    var loadMore = document.getElementById('hist-load-more');

    if (!doses.length && !filter) {
        feed.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-secondary);font-size:0.85rem;">No doses logged yet</div>';
        emptyEl.style.display = 'none';
        loadMore.style.display = 'none';
        return;
    }

    if (!visible.length) {
        feed.innerHTML = '';
        emptyEl.style.display = 'block';
        document.getElementById('hist-empty-query').textContent = filter;
        loadMore.style.display = 'none';
        return;
    }

    emptyEl.style.display = 'none';

    var groups = {}, groupOrder = [];
    visible.forEach(function(d) {
        if (!groups[d.date]) { groups[d.date] = []; groupOrder.push(d.date); }
        groups[d.date].push(d);
    });
    groupOrder.sort(function(a,b) { return b.localeCompare(a); });

    feed.innerHTML = groupOrder.map(function(date) {
        var entries = groups[date];
        return '<div class="hist-day-group">' +
            '<div class="hist-day-label">' + fmtDate(date) + '</div>' +
            '<div class="hist-day-card">' +
            entries.map(function(d, i) {
                var p      = (appData.peptides||[]).find(function(x) { return x.id === d.peptideId; });
                var color  = p ? getPeptideColor(p) : 'var(--accent)';
                var rgb    = hexToRgb(color);
                var swBg   = rgb ? 'rgba(' + rgb + ',0.13)' : 'rgba(220,38,38,0.13)';
                var doseStr = escapeHtml(d.amount + ' ' + (d.unit || 'mcg'));
                var metaHtml = escapeHtml(d.site || '');
                if (d.notes) {
                    if (metaHtml) metaHtml += ' · ';
                    metaHtml += '<span style="color:#f59e0b">📝 ' + escapeHtml(d.notes) + '</span>';
                }
                var isLast = i === entries.length - 1;
                return '<div class="hist-entry' + (isLast ? ' last' : '') + '" onclick="openEditDoseModal(\'' + d.id + '\')">' +
                    '<div class="hist-swatch" style="background:' + swBg + '"><span class="hist-dot" style="background:' + color + '"></span></div>' +
                    '<div class="hist-entry-body">' +
                        '<div class="hist-entry-title">' +
                            '<span class="hist-entry-name">' + escapeHtml(d.peptideName || 'Unknown') + '</span>' +
                            '<span class="hist-entry-dose">' + doseStr + '</span>' +
                        '</div>' +
                        '<div class="hist-entry-meta">' + metaHtml + '</div>' +
                    '</div>' +
                    '<div class="hist-entry-time">' + escapeHtml(d.time || '--:--') + '</div>' +
                '</div>';
            }).join('') +
            '</div></div>';
    }).join('');

    loadMore.style.display = hasMore ? 'block' : 'none';
}

function histLoadMore() {
    historyVisibleDays += 14;
    renderHistory();
}

document.getElementById('history-search').addEventListener('input', function() { renderHistory(this.value); });

async function deleteDose(id) {
    if (!confirm('Delete this dose?')) return;
    var dose = (appData.doses || []).find(function(d) { return d.id === id; });
    appData.doses = appData.doses.filter(function(d) { return d.id !== id; });
    try { await dbDelete('doses', id); } catch(err) { alert('Delete failed: ' + err.message); }
    await restoreVialForDose(dose);
    renderHistory();
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    renderSupply();
    renderLogDosePlate();
}

function exportCSV() {
    if (!appData.doses || !appData.doses.length) { alert('No doses to export.'); return; }
    var searchEl = document.getElementById('history-search');
    var lc = searchEl ? searchEl.value.toLowerCase() : '';
    var rows = [['Date','Time','Peptide','Dose','Unit','Site','Notes']];
    var doses = appData.doses.slice().sort(function(a,b) { return a.date.localeCompare(b.date); });
    if (lc) doses = doses.filter(function(d) {
        return (d.peptideName||'').toLowerCase().indexOf(lc) > -1 ||
               (d.site||'').toLowerCase().indexOf(lc) > -1 ||
               (d.notes||'').toLowerCase().indexOf(lc) > -1;
    });
    if (!doses.length) { alert('No matching doses to export.'); return; }
    doses.forEach(function(d) {
        rows.push([d.date, d.time||'', d.peptideName, d.amount, d.unit||'mcg', d.site||'', d.notes||'']);
    });
    dlCSV(rows, 'pepbros-history');
}

// RFC-4180 quoting: commas in peptide names and newlines in notes must not
// split cells/rows.
function csvCell(v) {
    var s = String(v === null || v === undefined ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function dlCSV(rows, name) {
    var blob = new Blob([rows.map(function(r) { return r.map(csvCell).join(','); }).join('\n')], { type:'text/csv' });
    var url  = URL.createObjectURL(blob);
    var a    = document.createElement('a');
    a.href = url; a.download = name + '-' + localDateStr() + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}

// ── CALENDAR ──────────────────────────────────────────────────
var calDate = new Date();

function renderCalendar() {
    var grid   = document.getElementById('calendar-grid');
    var header = document.getElementById('calendar-month-year');
    var year   = calDate.getFullYear(), month = calDate.getMonth();
    header.textContent = new Date(year, month).toLocaleDateString('en-US', { month:'long', year:'numeric' });

    var fd  = new Date(year, month, 1).getDay();
    var dim = new Date(year, month + 1, 0).getDate();
    var pl  = new Date(year, month, 0).getDate();
    var today = new Date(); today.setHours(0,0,0,0);

    var html = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
        .map(function(d) { return '<div class="cal-day-header">' + d + '</div>'; }).join('');

    for (var i = fd - 1; i >= 0; i--) html += '<div class="cal-day other-month"><div class="cal-day-num">' + (pl - i) + '</div></div>';

    for (var day = 1; day <= dim; day++) {
        var ds  = year + '-' + String(month + 1).padStart(2,'0') + '-' + String(day).padStart(2,'0');
        var ds2 = ds; // closure capture
        var isT = new Date(year, month, day).getTime() === today.getTime();
        var dd  = (appData.doses || []).filter(function(d) { return d.date === ds2; });

        var chipsHtml = dd.map(function(d) {
            var p  = appData.peptides.find(function(x) { return x.id === d.peptideId; });
            var bg = p ? getPeptideColor(p) : 'var(--accent)';
            return '<div class="cal-dose" style="background:' + bg + ';" title="' + escapeHtml(d.peptideName) + ': ' + d.amount + ' ' + (d.unit||'mcg') + '">' + escapeHtml(d.peptideName) + '</div>';
        }).join('');

        var MAX_DOTS = 3;
        var dotsHtml = '';
        if (dd.length) {
            var dotSpans = dd.slice(0, MAX_DOTS).map(function(d) {
                var p  = appData.peptides.find(function(x) { return x.id === d.peptideId; });
                var bg = p ? getPeptideColor(p) : 'var(--accent)';
                return '<span class="cal-dot" style="background:' + bg + ';" title="' + escapeHtml(d.peptideName) + '"></span>';
            }).join('');
            var badge = dd.length > MAX_DOTS ? '<span class="cal-dot-badge">+' + (dd.length - MAX_DOTS) + '</span>' : '';
            dotsHtml = '<div class="cal-dots-row">' + dotSpans + badge + '</div>';
        }

        html += '<div class="cal-day' + (isT ? ' today' : '') + '" onclick="openDayModal(\'' + ds2 + '\')">' +
                '<div class="cal-day-num">' + day + '</div>' + chipsHtml + dotsHtml + '</div>';
    }

    var rem = 42 - (fd + dim);
    for (var j = 1; j <= rem; j++) html += '<div class="cal-day other-month"><div class="cal-day-num">' + j + '</div></div>';
    grid.innerHTML = html;
}

// Dashboard calendar nav
document.getElementById('dash-prev-month').addEventListener('click', function() { dashCalDate.setMonth(dashCalDate.getMonth() - 1); renderDashCalendar(); });
document.getElementById('dash-next-month').addEventListener('click', function() { dashCalDate.setMonth(dashCalDate.getMonth() + 1); renderDashCalendar(); });
document.getElementById('dash-today-btn').addEventListener('click', function() { dashCalDate = new Date(); selectDashDay(localDateStr()); });

// ── SCHEDULING ────────────────────────────────────────────────
// An explicit schedule always wins. Without one, infer from dosesPerWeek so
// schedule-less (Quick mode) peptides still show on the dashboard: 7×/wk is
// daily; fewer means we learn the user's usual weekdays from recent logs.
function effectiveSchedule(p) {
    if (p.schedule && p.schedule.mode) return p.schedule;
    var dpw = p.dosesPerWeek || 0;
    if (!dpw) return null;
    if (dpw >= 7) return { mode: 'daily', inferred: true };
    var doses = (appData.doses || [])
        .filter(function(d) { return d.peptideId === p.id && d.date; })
        .sort(function(a, b) { return a.date.localeCompare(b.date); })
        .slice(-28);
    if (doses.length >= 3) {
        var counts = [0,0,0,0,0,0,0];
        doses.forEach(function(d) { counts[new Date(d.date + 'T00:00:00').getDay()]++; });
        var days = counts
            .map(function(c, i) { return { c: c, i: i }; })
            .filter(function(x) { return x.c > 0; })
            .sort(function(a, b) { return b.c - a.c; })
            .slice(0, dpw)
            .map(function(x) { return x.i; });
        if (days.length) return { mode: 'specificDays', days: days, inferred: true };
    }
    return { mode: 'random', inferred: true };
}

function isScheduledOn(p, dateStr) {
    var sched = effectiveSchedule(p);
    if (!sched || !sched.mode) return false;
    var d   = new Date(dateStr + 'T00:00:00');
    var dow = d.getDay(); // 0=Sun
    if (sched.mode === 'daily')  return true;
    if (sched.mode === 'random') return true;
    if (sched.mode === 'specificDays') {
        return Array.isArray(sched.days) && sched.days.indexOf(dow) > -1;
    }
    if (sched.mode === 'everyN' && sched.everyN) {
        var anchor = new Date(p.createdAt || sched.anchorDate || dateStr);
        anchor.setHours(0,0,0,0);
        // round, not floor: a DST transition makes the midnight-to-midnight
        // span n×24h ± 1h, and floor would shift the schedule a day forever
        var diff = Math.round((d - anchor) / 86400000);
        return diff >= 0 && diff % sched.everyN === 0;
    }
    return false;
}

function getScheduleForDay(dateStr) {
    var items = [];
    (appData.peptides || []).forEach(function(p) {
        if (!isScheduledOn(p, dateStr)) return;
        var sched = effectiveSchedule(p) || {};
        var times = (sched.times && sched.times.length) ? sched.times : (sched.time ? [sched.time] : ['']);
        var dosesForDay = (appData.doses || []).filter(function(d) { return d.peptideId === p.id && d.date === dateStr; });
        times.forEach(function(t, idx) {
            var dose = dosesForDay[idx] || null;
            items.push({ peptide: p, time: t, taken: !!dose, doseId: dose ? dose.id : null, slotIndex: idx });
        });
    });
    return items;
}

function getTodaysSchedule() {
    return getScheduleForDay(localDateStr());
}

function buildScheduleUI(containerId, sched) {
    var container = document.getElementById(containerId);
    if (!container) return;
    sched = sched || { mode: '', days: [], everyN: 2, times: [] };
    // normalise legacy sched.time → sched.times
    var schedTimes = (sched.times && sched.times.length) ? sched.times : (sched.time ? [sched.time] : ['']);
    var timesCount = schedTimes.length || 1;

    var dayLabels = ['S','M','T','W','T','F','S'];
    var daysHtml = dayLabels.map(function(lbl, i) {
        var active = Array.isArray(sched.days) && sched.days.indexOf(i) > -1;
        return '<button type="button" class="day-chip' + (active ? ' active' : '') + '" data-day="' + i + '">' + lbl + '</button>';
    }).join('');

    var timeInputsHtml = schedTimes.map(function(t) {
        return '<input type="time" class="sched-time" value="' + (t || '') + '">';
    }).join('');

    var hasMode = !!sched.mode;
    container.innerHTML =
        '<div class="sched-row">' +
            '<select class="sched-mode">' +
                '<option value=""'              + (!sched.mode ? ' selected' : '') + '>No schedule</option>' +
                '<option value="daily"'         + (sched.mode === 'daily'        ? ' selected' : '') + '>Daily</option>' +
                '<option value="specificDays"'  + (sched.mode === 'specificDays' ? ' selected' : '') + '>Specific days</option>' +
                '<option value="everyN"'        + (sched.mode === 'everyN'       ? ' selected' : '') + '>Every N days</option>' +
                '<option value="random"'        + (sched.mode === 'random'       ? ' selected' : '') + '>Random / as needed</option>' +
            '</select>' +
        '</div>' +
        '<div class="sched-days-row" style="display:' + (sched.mode === 'specificDays' ? 'flex' : 'none') + ';">' + daysHtml + '</div>' +
        '<div class="sched-everyn-row" style="display:' + (sched.mode === 'everyN' ? 'flex' : 'none') + ';">' +
            '<span style="color:var(--text-secondary);font-size:0.85rem;">Every</span>' +
            '<input type="number" class="sched-everyn" min="2" max="90" value="' + (sched.everyN || 2) + '" style="width:58px;">' +
            '<span style="color:var(--text-secondary);font-size:0.85rem;">days</span>' +
        '</div>' +
        '<div class="sched-timescount-row" style="display:' + (hasMode ? 'flex' : 'none') + ';">' +
            '<span style="color:var(--text-secondary);font-size:0.85rem;">Times per day</span>' +
            '<select class="sched-timescount" style="width:auto;padding:4px 8px;">' +
                [1,2,3,4].map(function(n) { return '<option value="' + n + '"' + (timesCount === n ? ' selected' : '') + '>' + n + 'x</option>'; }).join('') +
            '</select>' +
        '</div>' +
        '<div class="sched-times-inputs" style="display:' + (hasMode ? 'flex' : 'none') + ';">' + timeInputsHtml + '</div>';

    var modeEl      = container.querySelector('.sched-mode');
    var daysRow     = container.querySelector('.sched-days-row');
    var enRow       = container.querySelector('.sched-everyn-row');
    var tcRow       = container.querySelector('.sched-timescount-row');
    var timesInputs = container.querySelector('.sched-times-inputs');

    function syncTimeInputs() {
        var n = parseInt(container.querySelector('.sched-timescount').value) || 1;
        var existing = Array.from(timesInputs.querySelectorAll('.sched-time')).map(function(el) { return el.value; });
        timesInputs.innerHTML = '';
        for (var i = 0; i < n; i++) {
            var inp = document.createElement('input');
            inp.type = 'time'; inp.className = 'sched-time';
            inp.value = existing[i] || '';
            timesInputs.appendChild(inp);
        }
    }

    modeEl.addEventListener('change', function() {
        var v = this.value;
        daysRow.style.display = v === 'specificDays' ? 'flex' : 'none';
        enRow.style.display   = v === 'everyN'       ? 'flex' : 'none';
        tcRow.style.display   = v ? 'flex' : 'none';
        timesInputs.style.display = v ? 'flex' : 'none';
        if (!v) timesInputs.innerHTML = '';
        else if (!timesInputs.querySelector('.sched-time')) syncTimeInputs();
    });
    container.querySelector('.sched-timescount').addEventListener('change', syncTimeInputs);
    container.querySelectorAll('.day-chip').forEach(function(chip) {
        chip.addEventListener('click', function() { chip.classList.toggle('active'); });
    });
}

function readScheduleUI(containerId) {
    var container = document.getElementById(containerId);
    if (!container) return null;
    var modeEl = container.querySelector('.sched-mode');
    if (!modeEl || !modeEl.value) return null;
    var days = [];
    container.querySelectorAll('.day-chip.active').forEach(function(c) { days.push(parseInt(c.dataset.day)); });
    var enEl = container.querySelector('.sched-everyn');
    var times = Array.from(container.querySelectorAll('.sched-time')).map(function(el) { return el.value || ''; });
    return {
        mode:   modeEl.value,
        days:   days,
        everyN: enEl ? (parseInt(enEl.value) || 2) : 2,
        times:  times,
        time:   times[0] || ''
    };
}

// ── DASHBOARD ─────────────────────────────────────────────────
var dashCalDate    = new Date();
var selectedDashDate = null;

function updateGreeting() {
    var h = new Date().getHours();
    var txt = h < 12 ? 'Good morning ☀️' : h < 17 ? 'Good afternoon 🌤️' : 'Good evening 🌙';
    var el = document.getElementById('dash-greeting-text');
    if (el) el.textContent = txt;
    var de = document.getElementById('dash-today-date');
    if (de) de.textContent = new Date().toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });
}

function renderTodaySchedule() {
    var container = document.getElementById('dash-today-list');
    if (!container) return;
    var todayStr = localDateStr();
    var scheduled = getTodaysSchedule();
    if (!scheduled.length) {
        container.innerHTML = (appData.peptides || []).length
            ? '<p style="color:var(--text-secondary);font-size:0.88rem;padding:8px 0;">Nothing scheduled today.</p>'
            : '<p style="color:var(--text-secondary);font-size:0.88rem;padding:8px 0;">No peptides yet — add one in Supply to get started.</p>';
        return;
    }
    container.innerHTML = scheduled.map(function(item) {
        var p    = item.peptide;
        var du   = dispUnit(p);
        var dAmt = dispAmt(p.dailyDose, p);
        var col  = getPeptideColor(p);
        var sched = effectiveSchedule(p) || {};
        var isRandom  = sched.mode === 'random';
        var times = (sched.times && sched.times.length > 1);
        var timeHint = isRandom ? ' · as needed' : (item.time ? ' · ' + item.time : '');
        var slotLabel = times ? (item.slotIndex === 0 ? ' (AM)' : item.slotIndex === 1 ? ' (PM)' : ' #' + (item.slotIndex + 1)) : '';
        var ri = calcReconInfo(p);
        var unitsHint = (ri && p.dailyDose) ? '<span style="color:' + col + ';font-weight:700;">' + ri.units.toFixed(1) + ' units</span> · ' : '';
        return '<div class="dash-dose-row">' +
            '<span class="color-dot" style="background:' + col + ';width:10px;height:10px;flex-shrink:0;"></span>' +
            '<div class="dash-dose-info">' +
                '<span class="dash-dose-name">' + escapeHtml(p.name) + escapeHtml(slotLabel) + '</span>' +
                '<span class="dash-dose-detail">' + unitsHint + (dAmt || '—') + ' ' + du + timeHint + '</span>' +
            '</div>' +
            (item.taken
                ? '<button class="dash-take-btn dash-taken" onclick="undoQuickLog(\'' + item.doseId + '\')">✓ Taken</button>'
                : '<button class="dash-take-btn" style="border-color:' + col + ';color:' + col + ';" onclick="showSitePickerModal(\'' + p.id + '\',\'' + (item.time || '') + '\')">Take</button>'
            ) +
        '</div>';
    }).join('');
}

function showSitePickerModal(peptideId, scheduledTime, dateStr) {
    var p = (appData.peptides || []).find(function(x) { return x.id === peptideId; });
    if (!p) return;
    sitePickerPeptideId    = peptideId;
    sitePickerTime         = scheduledTime;
    sitePickerDate         = dateStr || null;  // null = today; non-null = backdated
    sitePickerSelectedSite = null;
    var title = document.getElementById('site-picker-title');
    if (title) {
        // For backdated logs, surface the date in the modal title so the user
        // knows they're logging a missed dose, not today's.
        var todayStr = localDateStr();
        var suffix = (dateStr && dateStr !== todayStr)
            ? ' (' + new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric' }) + ')'
            : '';
        title.textContent = '💉 ' + p.name + suffix;
    }
    var lbl = document.getElementById('site-picker-selected-display');
    if (lbl) lbl.textContent = 'Tap a site on the diagram';
    var btn = document.getElementById('site-picker-log-btn');
    if (btn) btn.disabled = true;
    // Pre-fill editable dose with peptide default.
    // For reconstituted Track Vial peptides, default to syringe units (what the
    // user actually reads off their syringe) since "I took 10u" is the natural
    // way they describe a dose change.
    var dInput = document.getElementById('site-picker-dose-input');
    var dUnitEl = document.getElementById('site-picker-dose-unit');
    if (dInput && p) {
        if (p.reconstituted && p.mgPerVial) {
            var ri = calcReconInfo(p);
            if (ri && ri.units) {
                dInput.value = ri.units.toFixed(1);
                if (dUnitEl) dUnitEl.value = 'units';
            } else {
                dInput.value = dispAmt(p.dailyDose, p) || '';
                if (dUnitEl) dUnitEl.value = dispUnit(p);
            }
        } else {
            dInput.value = dispAmt(p.dailyDose, p) || '';
            if (dUnitEl) dUnitEl.value = dispUnit(p);
        }
    }
    document.getElementById('site-picker-modal').classList.add('active');
    renderSiteRotation('site-picker-grid', 'selectSiteForModal', peptideId);
}

async function confirmSitePickerLog() {
    closeModal('site-picker-modal');
    var dInput   = document.getElementById('site-picker-dose-input');
    var dUnitSel = document.getElementById('site-picker-dose-unit');
    var overrideDose = dInput ? (parseFloat(dInput.value) || null) : null;
    var overrideUnit = (dUnitSel && dUnitSel.value) ? dUnitSel.value : null;
    await quickLogDose(sitePickerPeptideId, sitePickerTime, sitePickerSelectedSite, sitePickerDate, overrideDose, overrideUnit);
}

async function quickLogDose(peptideId, scheduledTime, site, dateStr, overrideDose, overrideUnit) {
    var p = (appData.peptides || []).find(function(x) { return x.id === peptideId; });
    if (!p) return;
    var now      = new Date();
    // dateStr is set when logging a missed past dose from the calendar; defaults to today.
    var doseDate = dateStr || localDateStr(now);
    var timeStr  = scheduledTime || (String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0'));
    var hasOverride = (overrideDose !== null && overrideDose !== undefined && overrideDose > 0);
    var du   = (hasOverride && overrideUnit) ? overrideUnit : dispUnit(p);
    var dAmt = hasOverride ? overrideDose : (dispAmt(p.dailyDose, p) || 0);
    if (!dAmt) { alert('Set a dose amount for ' + p.name + ' before quick-logging.'); return; }

    // Snapshot pre-state so the logged-screen Undo can fully reverse this
    var snapshot = {
        peptideId: p.id,
        prevReconstituted: p.reconstituted ? JSON.parse(JSON.stringify(p.reconstituted)) : null,
        prevVialsOnHand:   p.vialsOnHand,
        cycleStartedId:    null,
        prevSelectedSite:  site || null
    };

    if (p.reconstituted) {
        // Convert the dose into the peptide's canonical vial-depletion unit
        // (mcg for mg-vials, IU for IU-vials, mL for mL-vials), respecting
        // whatever unit the user actually entered in the site-picker.
        var depAmt    = doseToVialDepletion(dAmt, du, p);
        var remaining = (p.reconstituted.remainingUnits !== undefined)
            ? p.reconstituted.remainingUnits
            : vialCapacity(p);
        p.reconstituted.remainingUnits = Math.max(0, remaining - depAmt);
        if (remaining - depAmt <= 0) { p.reconstituted = null; p.vialsOnHand = Math.max(0, p.vialsOnHand - 1); }
        try { await dbPut('peptides', p); } catch(e) {
            // Depletion didn't persist — roll back the in-memory change and stop
            // rather than logging a dose that disagrees with the stored vial.
            p.reconstituted = snapshot.prevReconstituted ? JSON.parse(JSON.stringify(snapshot.prevReconstituted)) : null;
            p.vialsOnHand   = snapshot.prevVialsOnHand;
            alert('Save failed: ' + e.message);
            return;
        }
    }
    var hasActive = (appData.cycles || []).some(function(c) { return c.peptideId === p.id && c.status === 'active'; });
    if (!hasActive && p.cycleDuration) {
        var cyclesBefore = (appData.cycles || []).length;
        // Cycle starts on the same day as the first dose (backdated for missed-dose logs).
        startCycle(p.id, doseDate);
        if ((appData.cycles || []).length > cyclesBefore) {
            snapshot.cycleStartedId = appData.cycles[appData.cycles.length - 1].id;
        }
    }
    var dose = {
        id: genId(), peptideId: p.id, peptideName: p.name,
        date: doseDate, time: timeStr,
        amount: dAmt, unit: du,
        site: site || null, notes: null, loggedAt: now.toISOString()
    };
    try { await dbPut('doses', dose); appData.doses.push(dose); } catch(e) { alert('Save failed: ' + e.message); return; }

    snapshot.doseId = dose.id;
    logDoseState.peptideId    = p.id;
    logDoseState.lastSnapshot = snapshot;

    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || doseDate);
    renderHistory();
    renderSupply();
    renderLogDosePlate();
    checkLowStockNotification();

    // Same confirmation overlay as the Log Dose tab; auto-dismisses to dashboard
    showLoggedScreen(dose, p);
}

async function undoQuickLog(doseId) {
    if (!confirm('Remove this logged dose?')) return;
    var snap = logDoseState.lastSnapshot;
    if (snap && snap.doseId === doseId) {
        // This is the dose we just logged — reverse it exactly from the snapshot
        await revertLoggedDose(snap);
        logDoseState.lastSnapshot = null;
    } else {
        var dose = (appData.doses || []).find(function(d) { return d.id === doseId; });
        appData.doses = appData.doses.filter(function(d) { return d.id !== doseId; });
        try { await dbDelete('doses', doseId); } catch(e) { alert('Failed: ' + e.message); return; }
        await restoreVialForDose(dose);
    }
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    renderHistory();
    renderSupply();
    renderLogDosePlate();
    checkLowStockNotification();
}

function logAdhocDose(dateStr) {
    var d = dateStr || localDateStr();
    // switchTab → renderLogDosePlate sets dose-date to today; override AFTER so the
    // calendar's chosen day wins.
    switchTab('tracking');
    document.getElementById('dose-date').value = d;
}

function renderDashCalendar() {
    var grid   = document.getElementById('dash-calendar-grid');
    var header = document.getElementById('dash-month-year');
    if (!grid || !header) return;
    var year  = dashCalDate.getFullYear(), month = dashCalDate.getMonth();
    header.textContent = new Date(year, month).toLocaleDateString('en-US', { month:'long', year:'numeric' });
    var fd    = new Date(year, month, 1).getDay();
    var dim   = new Date(year, month + 1, 0).getDate();
    var pl    = new Date(year, month, 0).getDate();
    var today = new Date(); today.setHours(0,0,0,0);
    var selStr = selectedDashDate || localDateStr(today);
    var html = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
        .map(function(d) { return '<div class="cal-day-header">' + d + '</div>'; }).join('');
    for (var i = fd - 1; i >= 0; i--) html += '<div class="cal-day other-month"><div class="cal-day-num">' + (pl - i) + '</div></div>';
    for (var day = 1; day <= dim; day++) {
        var ds   = year + '-' + String(month + 1).padStart(2,'0') + '-' + String(day).padStart(2,'0');
        var ds2  = ds;
        var isT  = new Date(year, month, day).getTime() === today.getTime();
        var isSel = ds === selStr;
        var dd   = (appData.doses || []).filter(function(d) { return d.date === ds2; });
        var chips = dd.map(function(d) {
            var p  = (appData.peptides || []).find(function(x) { return x.id === d.peptideId; });
            var bg = p ? getPeptideColor(p) : 'var(--accent)';
            return '<div class="cal-dose" style="background:' + bg + ';">' + escapeHtml(d.peptideName) + '</div>';
        }).join('');
        var dots = '';
        if (dd.length) {
            var dotSpans = dd.slice(0, 3).map(function(d) {
                var p  = (appData.peptides || []).find(function(x) { return x.id === d.peptideId; });
                var bg = p ? getPeptideColor(p) : 'var(--accent)';
                return '<span class="cal-dot" style="background:' + bg + ';"></span>';
            }).join('');
            var badge = dd.length > 3 ? '<span class="cal-dot-badge">+' + (dd.length - 3) + '</span>' : '';
            dots = '<div class="cal-dots-row">' + dotSpans + badge + '</div>';
        }
        html += '<div class="cal-day' + (isT ? ' today' : '') + (isSel ? ' selected-day' : '') + '" onclick="selectDashDay(\'' + ds2 + '\')">' +
                '<div class="cal-day-num">' + day + '</div>' + chips + dots + '</div>';
    }
    var rem = 42 - (fd + dim);
    for (var j = 1; j <= rem; j++) html += '<div class="cal-day other-month"><div class="cal-day-num">' + j + '</div></div>';
    grid.innerHTML = html;
}

function selectDashDay(dateStr) {
    selectedDashDate = dateStr;
    renderDashCalendar();
    renderDashDayDetail(dateStr);
}

function renderDashDayDetail(dateStr) {
    var titleEl = document.getElementById('dash-day-detail-title');
    var listEl  = document.getElementById('dash-day-detail-list');
    var logBtn  = document.getElementById('dash-log-for-day-btn');
    if (!titleEl || !listEl) return;

    var d = new Date(dateStr + 'T00:00:00');
    titleEl.textContent = d.toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });

    var todayStr    = localDateStr();
    var isToday     = dateStr === todayStr;
    var isFuture    = dateStr > todayStr;  // YYYY-MM-DD strings sort lexically
    var scheduled   = getScheduleForDay(dateStr);
    var loggedDoses = (appData.doses || []).filter(function(x) { return x.date === dateStr; });

    var html = '';

    if (scheduled.length) {
        html += '<div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--text-secondary);margin-bottom:8px;">Scheduled</div>';
        html += scheduled.map(function(item) {
            var p    = item.peptide;
            var du   = dispUnit(p);
            var dAmt = dispAmt(p.dailyDose, p);
            var col  = getPeptideColor(p);
            var sched2     = effectiveSchedule(p) || {};
            var isRandom2  = sched2.mode === 'random';
            var timeHint = isRandom2 ? ' · as needed' : (item.time ? ' · ' + item.time : '');
            var multiTimes = sched2.times && sched2.times.length > 1;
            var slotLabel  = multiTimes ? (item.slotIndex === 0 ? ' (AM)' : item.slotIndex === 1 ? ' (PM)' : ' #' + (item.slotIndex + 1)) : '';
            var ri2 = calcReconInfo(p);
            var unitsHint2 = (ri2 && p.dailyDose) ? '<span style="color:' + col + ';font-weight:700;">' + ri2.units.toFixed(1) + ' units</span> · ' : '';
            // Action treatment depends on past/today/future + taken state:
            //   future + untaken → '—' (can't log ahead of time)
            //   past   + untaken → "Log" button (catch up on missed dose, backdates to dateStr)
            //   today  + untaken → "Take" button (existing behavior)
            //   today  + taken   → "✓ Taken" undo button
            //   past   + taken   → "✓" indicator (edit/delete via Logged section below)
            var actionHtml;
            if (item.taken) {
                actionHtml = isToday
                    ? '<button class="dash-take-btn dash-taken" onclick="undoQuickLog(\'' + item.doseId + '\')">✓ Taken</button>'
                    : '<span style="color:var(--success);font-size:0.8rem;font-weight:600;">✓</span>';
            } else if (isFuture) {
                actionHtml = '<span style="color:var(--text-secondary);font-size:0.8rem;">—</span>';
            } else {
                var label = isToday ? 'Take' : 'Log';
                actionHtml = '<button class="dash-take-btn" style="border-color:' + col + ';color:' + col + ';" onclick="showSitePickerModal(\'' + p.id + '\',\'' + (item.time || '') + '\',\'' + dateStr + '\')">' + label + '</button>';
            }
            return '<div class="dash-dose-row">' +
                '<span class="color-dot" style="background:' + col + ';width:10px;height:10px;flex-shrink:0;"></span>' +
                '<div class="dash-dose-info">' +
                    '<span class="dash-dose-name">' + escapeHtml(p.name) + escapeHtml(slotLabel) + '</span>' +
                    '<span class="dash-dose-detail">' + unitsHint2 + (dAmt || '—') + ' ' + du + timeHint + '</span>' +
                '</div>' + actionHtml + '</div>';
        }).join('');
        html += '<div style="margin-bottom:14px;"></div>';
    }

    if (loggedDoses.length) {
        html += '<div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--text-secondary);margin-bottom:8px;">Logged</div>';
        html += loggedDoses.map(function(dose) {
            var p  = (appData.peptides || []).find(function(x) { return x.id === dose.peptideId; });
            var bg = p ? getPeptideColor(p) : 'var(--accent)';
            var meta = [];
            if (dose.time)  meta.push(dose.time);
            if (dose.site)  meta.push(escapeHtml(dose.site));
            if (dose.notes) meta.push('<em>' + escapeHtml(dose.notes) + '</em>');
            return '<div style="display:flex;align-items:flex-start;gap:10px;padding:9px 0;border-bottom:1px solid var(--border);">' +
                '<span style="width:8px;height:8px;border-radius:50%;background:' + bg + ';flex-shrink:0;margin-top:5px;display:inline-block;"></span>' +
                '<div style="flex:1;min-width:0;">' +
                    '<div style="font-weight:600;font-size:0.9rem;">' + escapeHtml(dose.peptideName) + '</div>' +
                    '<div style="font-size:0.78rem;color:var(--text-secondary);">' + dose.amount + ' ' + (dose.unit || 'mcg') +
                    (meta.length ? ' · ' + meta.join(' · ') : '') + '</div>' +
                '</div>' +
                '<div style="display:flex;gap:6px;flex-shrink:0;">' +
                '<button class="btn-ghost btn-small" onclick="openEditDoseModal(\'' + dose.id + '\')" title="Edit">✏️</button>' +
                '<button class="btn-danger btn-small" onclick="deleteDose(\'' + dose.id + '\')" title="Delete">🗑️</button>' +
                '</div>' +
            '</div>';
        }).join('');
    }

    if (!scheduled.length && !loggedDoses.length) {
        html = '<p style="color:var(--text-secondary);font-size:0.88rem;padding:8px 0;">No doses scheduled or logged this day.</p>';
    }

    listEl.innerHTML = html;
    if (logBtn) logBtn.onclick = function() { logAdhocDose(dateStr); };
}

function renderDashboard() {
    updateGreeting();
    renderTodaySchedule();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
}

function startCycleManual(peptideId) {
    openStartCycleSheet(peptideId);
}

// legacy stub — no longer called but left to avoid reference errors
function openDayModal(dateStr) { selectDashDay(dateStr); }

// ── PROTOCOL TEMPLATES ────────────────────────────────────────
function openCreateProtocolModal() {
    document.getElementById('proto-name').value = '';
    var list = document.getElementById('proto-peptide-list');
    if (!appData.peptides.length) {
        list.innerHTML = '<p style="color:var(--text-secondary);">No peptides in supply yet.</p>';
        document.getElementById('protocol-modal').classList.add('active');
        return;
    }
    list.innerHTML = appData.peptides.map(function(p) {
        var vialInfo = p.mgPerVial ? (p.mgPerVial + ' ' + p.unit + '/vial, ') : '';
        return '<label style="display:flex;align-items:center;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;cursor:pointer;">' +
               '<input type="checkbox" value="' + p.id + '" style="width:16px;height:16px;accent-color:var(--accent);">' +
               '<span class="color-dot" style="background:' + (p.color || 'var(--accent)') + '"></span>' +
               '<span>' + escapeHtml(p.name) + ' — ' + vialInfo + dispAmt(p.dailyDose, p) + ' ' + dispUnit(p) + ' × ' + p.dosesPerWeek + '/wk</span></label>';
    }).join('');
    document.getElementById('protocol-modal').classList.add('active');
}

async function saveProtocolTemplate() {
    var name = document.getElementById('proto-name').value.trim();
    if (!name) { alert('Enter a template name.'); return; }
    var checked = Array.from(document.getElementById('proto-peptide-list').querySelectorAll('input:checked')).map(function(c) { return c.value; });
    if (!checked.length) { alert('Select at least one peptide.'); return; }

    var peptides = checked.map(function(id) {
        var p = appData.peptides.find(function(x) { return x.id === id; });
        return { name:p.name, mgPerVial:p.mgPerVial, unit:p.unit, vialsPerKit:p.vialsPerKit,
                 dailyDose:p.dailyDose, dosesPerWeek:p.dosesPerWeek, cycleDuration:p.cycleDuration,
                 color:p.color };
    });

    var proto = { id: genId(), name: name, peptides: peptides, createdAt: new Date().toISOString() };
    try {
        await dbPut('protocols', proto);
        appData.protocols.push(proto);
    } catch(err) { alert('Save failed: ' + err.message); return; }
    renderProtocolTemplatesList();
    closeModal('protocol-modal');
}

function renderProtocolTemplatesList() {
    var container = document.getElementById('protocol-templates-list');
    if (!appData.protocols.length) {
        container.innerHTML = '<p style="color:var(--text-secondary);font-size:0.88rem;">No protocol templates yet.</p>';
        return;
    }
    container.innerHTML = appData.protocols.map(function(proto) {
        return '<div class="template-card">' +
               '<div><strong>' + escapeHtml(proto.name) + '</strong>' +
               '<div style="font-size:0.82rem;color:var(--text-secondary);margin-top:3px;">' +
               proto.peptides.map(function(p) { return escapeHtml(p.name); }).join(', ') + '</div></div>' +
               '<div style="display:flex;gap:8px;">' +
               '<button class="btn-primary btn-small" onclick="applyProtocolTemplate(\'' + proto.id + '\')">Apply to Supply</button>' +
               '<button class="btn-danger btn-small" onclick="deleteProtocol(\'' + proto.id + '\')">🗑️</button>' +
               '</div></div>';
    }).join('');
}

async function applyProtocolTemplate(protoId) {
    var proto = appData.protocols.find(function(x) { return x.id === protoId; });
    if (!proto || !confirm('Add all peptides from "' + proto.name + '" to your supply?')) return;
    for (var i = 0; i < proto.peptides.length; i++) {
        var pp = proto.peptides[i];
        var p  = {
            id: genId(), name: pp.name, mgPerVial: pp.mgPerVial, unit: pp.unit || 'mg',
            vialsPerKit: pp.vialsPerKit, vialsOnHand: pp.vialsPerKit,
            dailyDose: pp.dailyDose || 0, dosesPerWeek: pp.dosesPerWeek || 7,
            cycleDuration: pp.cycleDuration || 0,
            reorderThreshold: 5, color: pp.color || PEPTIDE_COLORS[0],
            reconstituted: null, createdAt: new Date().toISOString()
        };
        try { await dbPut('peptides', p); appData.peptides.push(p); } catch(err) { alert('Save failed: ' + err.message); }
    }
    renderSupply();
    updateDoseDropdown();
    alert('Protocol applied! ' + proto.peptides.length + ' peptides added.');
}

async function deleteProtocol(id) {
    if (!confirm('Delete this protocol template?')) return;
    appData.protocols = appData.protocols.filter(function(x) { return x.id !== id; });
    try { await dbDelete('protocols', id); } catch(err) { alert('Delete failed: ' + err.message); }
    renderProtocolTemplatesList();
}

// ── DOSE EDITING ──────────────────────────────────────────────
function openEditDoseModal(doseId) {
    var dose = (appData.doses || []).find(function(d) { return d.id === doseId; });
    if (!dose) return;
    document.getElementById('edit-dose-id').value     = doseId;
    document.getElementById('edit-dose-date').value   = dose.date  || '';
    document.getElementById('edit-dose-time').value   = dose.time  || '';
    document.getElementById('edit-dose-amount').value = dose.amount || '';
    document.getElementById('edit-dose-site').value   = dose.site  || '';
    document.getElementById('edit-dose-notes').value  = dose.notes || '';
    // Label with the unit the dose was actually stored in — a "10 units" dose
    // shown as "(mcg)" invites the user to retype the mcg value into a field
    // that saves units.
    var p = (appData.peptides || []).find(function(x) { return x.id === dose.peptideId; });
    var unit = dose.unit || (p ? dispUnit(p) : 'mcg');
    document.getElementById('edit-dose-amount-label').textContent = 'Dose (' + unit + ') *';
    document.getElementById('edit-dose-modal').classList.add('active');
}

document.getElementById('edit-dose-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    var doseId = document.getElementById('edit-dose-id').value;
    var idx = (appData.doses || []).findIndex(function(d) { return d.id === doseId; });
    if (idx === -1) return;
    var dose = Object.assign({}, appData.doses[idx]);
    dose.date   = document.getElementById('edit-dose-date').value;
    dose.time   = document.getElementById('edit-dose-time').value  || null;
    dose.amount = parseFloat(document.getElementById('edit-dose-amount').value);
    dose.site   = document.getElementById('edit-dose-site').value  || null;
    dose.notes  = document.getElementById('edit-dose-notes').value.trim() || null;
    try { await dbPut('doses', dose); } catch(err) { alert('Save failed: ' + err.message); return; }
    appData.doses[idx] = dose;
    closeModal('edit-dose-modal');
    renderHistory();
    renderDashCalendar();
    renderDashDayDetail(selectedDashDate || localDateStr());
    renderTodaySchedule();
    renderSupply();
    renderLogDosePlate();
});

// ── MODALS ────────────────────────────────────────────────────
function closeModal(id) { document.getElementById(id).classList.remove('active'); }
document.querySelectorAll('.modal-overlay').forEach(function(m) {
    m.addEventListener('click', function(e) { if (e.target === this) this.classList.remove('active'); });
});

// ── BACKUP & RESTORE ──────────────────────────────────────────
async function backupData() {
    var backup = {
        peptides: appData.peptides, doses: appData.doses, cycles: appData.cycles,
        protocols: appData.protocols, settings: appData.settings,
        exportedAt: new Date().toISOString(), version: 2
    };
    var blob = new Blob([JSON.stringify(backup, null, 2)], { type:'application/json' });
    var url  = URL.createObjectURL(blob);
    var a    = document.createElement('a');
    a.href = url; a.download = 'peptide-tracker-backup-' + localDateStr() + '.json';
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}

// (Restore-replace removed — Import-from-file merge + cloud sync cover this safely.)

// ── MERGE IMPORT ──────────────────────────────────────────────
// Non-destructive: adds records from another device's backup without
// deleting anything already here. Idempotent — re-importing the same
// file skips duplicates. Handles pre-refactor field-name drift.

// Normalize a dose record (old or new schema) to the canonical shape.
function normalizeDose(d) {
    if (!d || typeof d !== 'object') return null;
    var date = d.date || d.day || (d.dateTime ? String(d.dateTime).slice(0,10) : '') ||
               (d.timestamp ? localDateStr(new Date(d.timestamp)) : '') ||
               (d.loggedAt ? String(d.loggedAt).slice(0,10) : '');
    if (!date) return null;
    var time = d.time || (d.dateTime ? String(d.dateTime).slice(11,16) : '') || '';
    var amount = (d.amount !== undefined) ? d.amount
               : (d.dose   !== undefined) ? d.dose
               : (d.amt    !== undefined) ? d.amt : null;
    return {
        id:          d.id || genId(),
        peptideId:   d.peptideId || d.peptide_id || d.pid || null,
        peptideName: d.peptideName || d.peptide || d.name || '',
        date:        date,
        time:        time,
        amount:      amount,
        unit:        d.unit || d.units || 'mcg',
        site:        d.site || d.location || null,
        notes:       d.notes || d.note || null,
        loggedAt:    d.loggedAt || d.createdAt || (date + 'T' + (time || '00:00') + ':00')
    };
}

function doseKey(d) {
    return [
        d.date,
        d.time || '',
        (d.peptideName || '').toLowerCase().trim(),
        d.amount,
        (d.site || '').toLowerCase().trim()
    ].join('|');
}

async function mergeData(event) {
    var file = event.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = async function(e) {
        try {
            var backup = JSON.parse(e.target.result);
            if (!backup.peptides && !backup.doses) { alert('That doesn\'t look like a PepBros backup file.'); return; }

            var inPeps   = Array.isArray(backup.peptides)  ? backup.peptides  : [];
            var inDoses  = Array.isArray(backup.doses)     ? backup.doses     : [];
            var inCycles = Array.isArray(backup.cycles)    ? backup.cycles    : [];
            var inProto  = Array.isArray(backup.protocols) ? backup.protocols : [];

            var sum = inPeps.length + inDoses.length + inCycles.length + inProto.length;
            if (!confirm('Merge this backup into your current data?\n\n' +
                'It contains ' + inPeps.length + ' peptides, ' + inDoses.length + ' doses, ' +
                inCycles.length + ' cycles, ' + inProto.length + ' protocols.\n\n' +
                'Nothing will be deleted — duplicates are skipped.')) return;

            // ── Peptides: match existing by id, else by name (no duplicates) ──
            var existingPepById   = {};
            var existingPepByName = {};
            (appData.peptides || []).forEach(function(p) {
                existingPepById[p.id] = p;
                existingPepByName[(p.name || '').toLowerCase().trim()] = p;
            });

            var addedPeps = 0;
            for (var i = 0; i < inPeps.length; i++) {
                var ip = inPeps[i];
                if (!ip || !ip.id) continue;
                var nameKey = (ip.name || '').toLowerCase().trim();
                // already here by id or by name — keep ours, don't duplicate
                if (existingPepById[ip.id]) continue;
                if (nameKey && existingPepByName[nameKey]) continue;
                // genuinely new peptide — add with safe defaults for newer fields
                if (ip.vialsOnHand   === undefined) ip.vialsOnHand   = 0;
                if (ip.dosesPerWeek  === undefined) ip.dosesPerWeek  = 7;
                if (!ip.color) ip.color = (typeof PEPTIDE_COLORS !== 'undefined' ? PEPTIDE_COLORS[0] : '#dc2626');
                appData.peptides.push(ip);
                existingPepById[ip.id] = ip;
                if (nameKey) existingPepByName[nameKey] = ip;
                await dbPut('peptides', ip);
                addedPeps++;
            }

            // Resolve every dose/cycle to a CURRENT peptide by name. This fixes
            // orphaned peptideIds in old exports (the record's name is correct even
            // when its id points at a peptide that was later deleted/recreated) and
            // re-points name-matched peptides to the device's existing peptide id.
            var nameToResolvedId = {};
            (appData.peptides || []).forEach(function(p) {
                var nk = (p.name || '').toLowerCase().trim();
                if (nk && !nameToResolvedId[nk]) nameToResolvedId[nk] = p.id;
            });

            // ── Doses: dedupe by id, then by composite key vs existing device doses.
            // Distinct records that share a composite key (e.g. two same-time logs of
            // a blend) keep BOTH — only true re-imports (same id) and doses already on
            // this device (same fingerprint, different id) are skipped. ──
            var existingDoseIds  = {};
            var existingDoseKeys = {};
            (appData.doses || []).forEach(function(d) {
                existingDoseIds[d.id]      = true;
                existingDoseKeys[doseKey(d)] = true;
            });

            var addedDoses = 0, skippedDoses = 0, repointedDoses = 0;
            for (var j = 0; j < inDoses.length; j++) {
                var nd = normalizeDose(inDoses[j]);
                if (!nd) { skippedDoses++; continue; }
                var nk2 = (nd.peptideName || '').toLowerCase().trim();
                if (nk2 && nameToResolvedId[nk2] && nd.peptideId !== nameToResolvedId[nk2]) {
                    nd.peptideId = nameToResolvedId[nk2];
                    repointedDoses++;
                }
                if (existingDoseIds[nd.id])        { skippedDoses++; continue; } // already imported
                if (existingDoseKeys[doseKey(nd)]) { skippedDoses++; continue; } // already on this device
                existingDoseIds[nd.id] = true; // guard against a repeated id within the file
                appData.doses.push(nd);
                await dbPut('doses', nd);
                addedDoses++;
            }

            // ── Cycles: re-point by name, dedupe by id, and avoid creating a second
            // ACTIVE cycle for a peptide that already has one (old exports often hold
            // several overlapping active cycles per peptide). ──
            if (!appData.cycles) appData.cycles = [];
            var existingCycleIds = {};
            var activeByPeptide  = {};
            appData.cycles.forEach(function(c) {
                existingCycleIds[c.id] = true;
                if (c.status === 'active') activeByPeptide[c.peptideId] = true;
            });
            var addedCycles = 0, skippedCycles = 0;
            for (var k2 = 0; k2 < inCycles.length; k2++) {
                var ic = inCycles[k2];
                if (!ic || !ic.id) continue;
                var cnk = (ic.peptideName || '').toLowerCase().trim();
                if (cnk && nameToResolvedId[cnk]) ic.peptideId = nameToResolvedId[cnk];
                if (existingCycleIds[ic.id]) { skippedCycles++; continue; }
                if (ic.status === 'active') {
                    if (activeByPeptide[ic.peptideId]) { skippedCycles++; continue; }
                    activeByPeptide[ic.peptideId] = true;
                }
                appData.cycles.push(ic);
                existingCycleIds[ic.id] = true;
                await dbPut('cycles', ic);
                addedCycles++;
            }

            var addedProto = 0;
            if (!appData.protocols) appData.protocols = [];
            var existingProtoIds = {};
            appData.protocols.forEach(function(pr) { existingProtoIds[pr.id] = true; });
            for (var m = 0; m < inProto.length; m++) {
                var ipr = inProto[m];
                if (!ipr || !ipr.id || existingProtoIds[ipr.id]) continue;
                appData.protocols.push(ipr);
                existingProtoIds[ipr.id] = true;
                await dbPut('protocols', ipr);
                addedProto++;
            }

            renderAll();
            renderProtocolTemplatesList();
            checkLowStockNotification();

            var msg = 'Merge complete!\n\n' +
                'Added: ' + addedDoses + ' doses, ' + addedPeps + ' peptides, ' +
                addedCycles + ' cycles, ' + addedProto + ' protocols.\n' +
                'Skipped ' + skippedDoses + ' duplicate doses';
            if (skippedCycles) msg += ' and ' + skippedCycles + ' duplicate/overlapping cycles';
            msg += '.';
            if (repointedDoses) msg += '\nRe-linked ' + repointedDoses + ' doses to the matching peptide.';
            alert(msg);
        } catch(err) {
            alert('Merge failed: ' + err.message);
        }
    };
    reader.readAsText(file);
    event.target.value = '';
}

// Remove all data from THIS device and sign out. Cloud account is untouched.
async function signOutAndClearDevice() {
    if (!confirm('Sign out and remove all data from THIS device?\n\nYour cloud account is not affected — sign back in to restore it.')) return;
    try {
        for (var i = 0; i < STORES.length; i++) await dbClear(STORES[i]);
        await dbClear('_tombstones');
        await dbClear('_pending');
        try { localStorage.removeItem('pb_owner_uid'); localStorage.removeItem('pb_seen_lowstock'); } catch (e) {}
    } catch (e) { alert('Clear failed: ' + (e && e.message ? e.message : e)); return; }
    appData = { peptides:[], doses:[], cycles:[], protocols:[], settings: appData.settings || { theme:'dark' } };
    if (typeof signOutUser === 'function') { try { await signOutUser(); } catch (e) {} }
    renderAll();
    renderProtocolTemplatesList();
    checkLowStockNotification();
    alert('This device has been cleared and signed out.');
}

// Permanently delete the user's data from the cloud AND this device.
async function deleteAllMyData() {
    var signedIn = (typeof authReady === 'function' && authReady() &&
                    typeof currentUser === 'function' && currentUser());
    if (!signedIn) return signOutAndClearDevice();  // not signed in → just clear this device
    if (!confirm('Permanently delete ALL your data from the cloud AND every device?\n\nThis cannot be undone.')) return;
    if (!confirm('Are you absolutely sure? This erases everything in your account.')) return;
    try {
        if (typeof deleteAccountData === 'function') await deleteAccountData();   // wipe cloud
        for (var i = 0; i < STORES.length; i++) await dbClear(STORES[i]);          // wipe local
        await dbClear('_tombstones');
        await dbClear('_pending');
        try { localStorage.removeItem('pb_seen_lowstock'); } catch (e) {}
    } catch (e) { alert('Delete failed: ' + (e && e.message ? e.message : e)); return; }
    appData = { peptides:[], doses:[], cycles:[], protocols:[], settings: appData.settings || { theme:'dark' } };
    renderAll();
    renderProtocolTemplatesList();
    checkLowStockNotification();
    alert('All your data has been deleted.');
}

// ── RENDER ALL ────────────────────────────────────────────────
function renderAll() {
    renderSupply();
    updateDoseDropdown();
    renderHistory();
    renderDashboard();
    renderLogDosePlate();
    renderProtocolTemplatesList();
}

// ── INIT ──────────────────────────────────────────────────────
async function init() {
    try {
        // Apply Quick mode defaults on first load
        setAddMode('simple');

        await loadAllData();
        initPeptideDropdown();
        renderAll();
        applyTheme();
        checkLowStockNotification();
        if (navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(function() {});
        }
        console.log('[PeptideTracker] Ready — ' + appData.peptides.length + ' peptides, ' + appData.doses.length + ' doses');
    } catch(e) {
        console.error('[Init] Error:', e);
        document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:sans-serif;color:#ef4444;">' +
            '<h2>Failed to initialize</h2><p>' + e.message + '</p>' +
            '<p>Try Chrome, Firefox, or Safari on iOS 15.4+.</p></div>';
    }
}

init();
