// The request "Ask an AI" copies: self-contained, built from the saved plan.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ESP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'esp-claude-'));
const { dirs } = require('../planner/paths');
const { buildRequest } = require('../app/claude');

const id = '2026-12-21-1200';
const sys = (name, sec, level = 'low') => ({ name, sec, risk: { level }, stops: [] });
const plan = {
  id,
  home: { name: 'Fovihi', region: 'Aridia', sec: 0.6 },
  settings: { minSec: 0.5, returnTrip: true },
  totals: { itemKinds: 1, cargoM3: 10, estValue: 50e6 },
  options: [
    {
      n: 1, recommended: true, iskNet: 48e6, jumps: 6, stations: 1, minSec: 0.5, risk: { level: 'medium', hotspots: [{ name: 'Uedama', level: 'high', reasons: ['3 ganks in the last day'] }] },
      tags: [], stops: [{ station: 'Rens VI - Moon 8', system: 'Rens', sec: 0.9, region: 'Heimatar', net: 48e6, sales: [{ qty: 2, name: 'Intact Armor Plates', avgPrice: 24e6, net: 24e6, orders: 1 }] }],
      unsold: [], advice: [], legs: [{ from: 'Fovihi', to: 'Rens', jumps: 6, loaded: true }],
      route: [sys('Fovihi', 0.6), { ...sys('Uedama', 0.5, 'high') }, { ...sys('Rens', 0.9), stops: [1] }],
      ship: { recommended: 'fast', why: 'Cheap and quick.', ships: [{ key: 'fast', label: 'Frigate', examples: 'Heron' }] },
    },
  ],
  warnings: [],
};

test('the copied request carries the route and the risky systems', () => {
  fs.mkdirSync(path.join(dirs.runs, id), { recursive: true });
  fs.writeFileSync(path.join(dirs.runs, id, 'plan.json'), JSON.stringify(plan));
  const text = buildRequest(id, 1);
  assert.match(text, /Go, Go with care, or Don't/);
  assert.match(text, /Uedama\(0\.5,HIGH\)/);
  assert.match(text, /Sell at Rens VI - Moon 8/);
  assert.doesNotMatch(text, /data\/runs/); // nothing that only makes sense on this machine
});

test('the request refuses a bad id or a missing plan', () => {
  assert.throws(() => buildRequest('../../etc', 1), /Bad plan id/);
  assert.throws(() => buildRequest('2026-01-01-0000', 1), /no longer on disk/);
});
