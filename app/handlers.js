// Everything the window can ask for. Used by the Electron main process (over
// IPC) and by tools/dev-server.js (over HTTP, for previewing in a browser).
const fs = require('fs');
const planner = require('../planner/plan');
const fees = require('../planner/fees');
const { ensureStatic } = require('../planner/static');
const { loadUniverse } = require('../planner/universe');
const http = require('../planner/http');
const { files, dirs, readJson } = require('../planner/paths');

let running = false;
let lastProgress = null;

const num = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const level = (v) => (v == null || v === '' ? null : Math.round(num(v, 0, 5, 0)));

// Only known settings, with sane ranges, ever reach the settings file.
function cleanSettings(input) {
  const patch = input && typeof input === 'object' ? input : {};
  const d = planner.DEFAULTS;
  const out = {};
  if (typeof patch.start === 'string' && patch.start.trim()) out.start = patch.start.trim().slice(0, 60);
  if (patch.minSec != null) out.minSec = num(patch.minSec, -1, 1, d.minSec);
  if (patch.returnTrip != null) out.returnTrip = !!patch.returnTrip;
  if ('accountingLevel' in patch) out.accountingLevel = level(patch.accountingLevel);
  if ('brokerRelationsLevel' in patch) out.brokerRelationsLevel = level(patch.brokerRelationsLevel);
  if (patch.salesTax != null) out.salesTax = num(patch.salesTax, 0, 50, d.salesTax);
  if (patch.brokerFee != null) out.brokerFee = num(patch.brokerFee, 0, 50, d.brokerFee);
  if (patch.includeStructures != null) out.includeStructures = !!patch.includeStructures;
  if (patch.maxStops != null) out.maxStops = Math.round(num(patch.maxStops, 1, 3, d.maxStops));
  if (patch.iskPerJump != null) out.iskPerJump = num(patch.iskPerJump, 0, 1e12, d.iskPerJump);
  if (patch.shipBudget != null) out.shipBudget = num(patch.shipBudget, 0, 1e13, d.shipBudget);
  if ('shipEhp' in patch) out.shipEhp = patch.shipEhp ? num(patch.shipEhp, 100, 1e8, null) : null;
  if (Array.isArray(patch.excludeRegions)) out.excludeRegions = patch.excludeRegions.map((r) => String(r).trim().slice(0, 60)).filter(Boolean).slice(0, 60);
  return out;
}

// Settings as the form needs them: the saved values, the standings as text,
// and what each skill level means in percent (so the page holds no formulas).
function settingsForForm() {
  return {
    ...planner.loadSettings(),
    standingsText: fees.standingsToText(fees.loadFees()),
    feeTable: {
      salesTax: [0, 1, 2, 3, 4, 5].map(fees.salesTaxFor),
      brokerFee: [0, 1, 2, 3, 4, 5].map(fees.baseBrokerFee),
    },
  };
}

const handlers = {
  'settings:get': async () => settingsForForm(),

  'settings:set': async (patch) => {
    planner.saveSettings(cleanSettings(patch));
    return settingsForForm();
  },

  // Runs one plan. `emit` receives progress events while it works.
  'plan:run': async (payload, emit = () => {}) => {
    if (running) throw new Error('A plan is already being worked out.');
    const text = String((payload && payload.text) || '').slice(0, 200000);
    const settings = planner.saveSettings(cleanSettings(payload && payload.settings));
    running = true;
    lastProgress = { stage: 'start', message: 'Starting' };
    const onProgress = (e) => {
      lastProgress = e;
      emit(e);
    };
    try {
      // Standings typed in Settings are checked against the real corporation
      // and faction names; a line that matches nothing is reported, not dropped
      // silently.
      const notices = [];
      if (payload && typeof payload.standingsText === 'string') {
        await ensureStatic({ onProgress });
        const { problems } = fees.setStandingsFromText(payload.standingsText.slice(0, 20000), loadUniverse());
        for (const p of problems) notices.push({ kind: 'standings', text: `Standings line "${p.line}" ignored: ${p.reason}.${p.suggestions && p.suggestions.length ? ` Did you mean ${p.suggestions.join(' / ')}?` : ''}` });
      }
      const result = await planner.plan({ text, settings, onProgress, notices });
      return { ...result, review: null, input: text };
    } finally {
      running = false;
      lastProgress = null;
    }
  },

  'plan:progress': async () => lastProgress,

  'runs:list': async () => planner.listRuns().slice(0, 40),

  'runs:get': async (id) => planner.loadRun(String(id || '')),

  // The map: every system with its position and security, the gates between
  // them and the region names. Empty until the one-time map download has
  // happened (the first plan does it).
  'map:get': async () => {
    if (!fs.existsSync(files.universe)) return { systems: [], gates: [], regions: [] };
    const uni = loadUniverse();
    const seen = new Set();
    const gates = [];
    for (const g of uni.gates.values()) {
      const key = g.from < g.to ? `${g.from}-${g.to}` : `${g.to}-${g.from}`;
      if (seen.has(key)) continue;
      seen.add(key);
      gates.push([g.from, g.to]);
    }
    return {
      systems: uni.list.map((s) => [s.id, s.name, s.x, s.y, s.dsec, s.regionId]),
      gates,
      regions: [...uni.regions.values()].map((r) => [r.id, r.name]),
    };
  },

  'app:info': async () => ({ meta: readJson(files.meta, null), budgets: http.rateStatus(), dataDir: dirs.data }),
};

module.exports = { handlers, cleanSettings };
