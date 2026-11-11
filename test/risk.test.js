const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

// Keep these tests away from the real data folder.
process.env.ESP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'esp-risk-'));
const risk = require('../planner/risk');
const { SYS, toyUniverse } = require('./helpers');

const uni = toyUniverse();
const types = {
  byId: new Map([
    [10, { id: 10, name: 'Charon', groupName: 'Freighter' }],
    [11, { id: 11, name: 'Badger', groupName: 'Hauler' }],
    [12, { id: 12, name: 'Catalyst', groupName: 'Destroyer' }],
    [13, { id: 13, name: 'Capsule', groupName: 'Capsule' }],
  ]),
};
const NOW = Date.parse('2026-11-10T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();

function kill({ ship, value = 0, labels = [], hours = 1, location = null, concord = false }) {
  return {
    killmail_time: hoursAgo(hours),
    victim: { ship_type_id: ship },
    attackers: concord ? [{ corporation_id: 1000125 }] : [{ character_id: 1 }],
    zkb: { totalValue: value, droppedValue: value / 2, labels, npc: concord, locationID: location },
  };
}

const charlie = uni.system(SYS.C); // 0.5
const echo = uni.system(SYS.E); // 0.4, low-sec
const cheapHaul = { cargoValue: 4e6, shipValue: 1e6 };

test('digest counts ganks, CONCORD kills and gate kills', () => {
  const kills = [
    kill({ ship: 10, value: 2e9, labels: ['ganked', 'pvp', 'tz:eu', 'loc:highsec'], location: 104 }), // on the gate to Foxtrot
    kill({ ship: 11, value: 30e6, labels: ['ganked', 'pvp', 'tz:eu', 'loc:highsec'] }),
    kill({ ship: 12, value: 10e6, labels: ['npc', 'loc:highsec'], concord: true }),
    kill({ ship: 12, value: 10e6, labels: ['npc', 'loc:highsec'], concord: true }),
    kill({ ship: 13, value: 1e6, labels: ['pvp', 'loc:highsec'] }), // a pod: not a ship loss
  ];
  const d = risk.digestKills(SYS.C, kills, { uni, types, now: NOW });
  assert.strictEqual(d.total, 5);
  assert.strictEqual(d.ganks.length, 2);
  assert.strictEqual(d.concord, 2);
  assert.strictEqual(d.pvp, 2);
  assert.strictEqual(d.pvpGate, 1);
  assert.strictEqual(d.haulerLosses, 2);
  assert.strictEqual(d.spanDays, 7);
  assert.strictEqual(d.ganks[0].gateTo, SYS.F);
  assert.strictEqual(d.ganks[0].group, 'Freighter');
  assert.deepStrictEqual(d.tz, { 'tz:eu': 2 });
});

test('a system too busy to cover 7 days is measured over the time it does cover', () => {
  const kills = [kill({ ship: 11, labels: ['ganked', 'pvp'], hours: 2 }), kill({ ship: 11, labels: ['ganked', 'pvp'], hours: 36 })];
  const d = risk.digestKills(SYS.C, kills, { uni, types, truncated: true, now: NOW });
  assert.ok(Math.abs(d.spanDays - 1.5) < 0.01);
});

test('ganks of small targets matter more to a small hauler than freighter ganks', () => {
  const freighters = Array.from({ length: 14 }, (_, i) => kill({ ship: 10, value: 2e9, labels: ['ganked', 'pvp'], hours: i * 10 }));
  const smalls = Array.from({ length: 14 }, (_, i) => kill({ ship: 11, value: 20e6, labels: ['ganked', 'pvp'], hours: i * 10 }));
  const big = risk.scoreSystem(charlie, risk.digestKills(SYS.C, freighters, { uni, types, now: NOW }), cheapHaul);
  const small = risk.scoreSystem(charlie, risk.digestKills(SYS.C, smalls, { uni, types, now: NOW }), cheapHaul);
  assert.strictEqual(big.ganks, 14);
  assert.strictEqual(big.level, 'medium');
  assert.strictEqual(small.level, 'high');
  assert.ok(small.score > big.score * 2);
  assert.strictEqual(big.likeYou, 0);
  assert.strictEqual(small.likeYou, 14);
  // The same freighter ganks are a direct threat to someone hauling billions.
  const rich = risk.scoreSystem(charlie, risk.digestKills(SYS.C, freighters, { uni, types, now: NOW }), { cargoValue: 3e9, shipValue: 1e9 });
  assert.strictEqual(rich.level, 'high');
});

test('a quiet high-sec system is low risk', () => {
  const r = risk.scoreSystem(charlie, risk.digestKills(SYS.C, [], { uni, types, now: NOW }), cheapHaul);
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.level, 'low');
});

test('ganks on the gates of the route are called out', () => {
  const kills = [kill({ ship: 11, value: 20e6, labels: ['ganked', 'pvp'], location: 104 }), kill({ ship: 11, value: 20e6, labels: ['ganked', 'pvp'], location: 103 })];
  const d = risk.digestKills(SYS.C, kills, { uni, types, now: NOW });
  const r = risk.scoreSystem(charlie, d, cheapHaul, [SYS.B, SYS.F]);
  assert.strictEqual(r.onRouteGates, 2);
  assert.ok(r.reasons.some((x) => x.includes('gate you would use')));
});

test('low-sec is never low risk, and missing data is not treated as safe', () => {
  const quiet = risk.scoreSystem(echo, risk.digestKills(SYS.E, [], { uni, types, now: NOW }), cheapHaul);
  assert.strictEqual(quiet.level, 'medium');
  const unknownLow = risk.scoreSystem(echo, null, cheapHaul);
  assert.strictEqual(unknownLow.level, 'medium');
  assert.strictEqual(unknownLow.known, false);
  const unknownHigh = risk.scoreSystem(charlie, null, cheapHaul);
  assert.ok(unknownHigh.reasons[0].includes('No kill data'));
});

test('intel notes raise the score and show up in the reasons', () => {
  const d = risk.digestKills(SYS.C, [], { uni, types, now: NOW });
  const intel = [{ system: 'charlie', level: 'avoid', note: 'Gank fleet camping the Foxtrot gate', added: '2026-11-09T10:00:00Z' }];
  const r = risk.scoreSystem(charlie, d, cheapHaul, [], null, intel);
  assert.strictEqual(r.level, 'high');
  assert.ok(r.reasons.some((x) => x.includes('Gank fleet camping')));
});

test('route risk follows its worst systems', () => {
  const low = { systemId: 1, name: 'a', score: 0.02, level: 'low', reasons: [] };
  const med = { systemId: 2, name: 'b', score: 0.2, level: 'medium', reasons: [] };
  const high = { systemId: 3, name: 'c', score: 0.7, level: 'high', reasons: [] };
  assert.strictEqual(risk.scoreRoute([low, low]).level, 'low');
  assert.strictEqual(risk.scoreRoute([low, med]).level, 'medium');
  const r = risk.scoreRoute([low, med, high]);
  assert.strictEqual(r.level, 'high');
  assert.deepStrictEqual(r.hotspots.map((h) => h.name), ['c', 'b']);
});

test('gank math: slower CONCORD in 0.5 means fewer gankers are needed', () => {
  const frigate = risk.gankMath(4000, 4e6, 0.5);
  assert.deepStrictEqual([frigate.responseSec, frigate.gankers, frigate.gankCost, frigate.profitable], [19, 1, 10e6, false]);
  assert.strictEqual(frigate.safeCargo, 20e6);
  const brick05 = risk.gankMath(90000, 100e6, 0.5);
  const brick10 = risk.gankMath(90000, 100e6, 1.0);
  assert.strictEqual(brick05.gankers, 8); // 90,000 / (600 x 19)
  assert.strictEqual(brick10.gankers, 25); // 90,000 / (600 x 6)
  assert.strictEqual(risk.gankMath(4000, 100e6, 0.5).profitable, true, 'a frigate with 100M in the hold is worth killing');
  assert.strictEqual(risk.gankMath(4000, 4e6, 0.4).concord, false, 'no CONCORD below 0.5');
});

const shipTypes = {
  byName: new Map([
    ['heron', { id: 1, capacity: 400 }],
    ['badger', { id: 2, capacity: 3900 }],
    ['tayra', { id: 3, capacity: 7300 }],
    ['gnosis', { id: 4, capacity: 900 }],
  ]),
};
const hullPrices = new Map([
  [1, 600e3],
  [2, 1.2e6],
  [3, 1.3e6],
  [4, 70e6],
]);
const advise = (over) => risk.adviseShip({ cargoM3: 5, cargoValue: 4e6, minSec: 0.5, routeRisk: 'low', types: shipTypes, prices: hullPrices, budget: 20e6, ...over });

test('ship advice: cheap loot goes in the cheapest ship that is not worth ganking', () => {
  const a = advise();
  assert.strictEqual(a.recommended, 'explo-frigate');
  assert.strictEqual(a.ships.length, 4);
});

test('ship advice: valuable compact loot justifies the tanky ship, but only on a calm route', () => {
  assert.strictEqual(advise({ cargoValue: 100e6 }).recommended, 'gnosis');
  const risky = advise({ cargoValue: 100e6, routeRisk: 'high' });
  assert.notStrictEqual(risky.recommended, 'gnosis');
  assert.ok(risky.splitTrips > 1, 'told to split the cargo instead');
});

test('ship advice: bulky loads need the big hold', () => {
  const a = advise({ cargoM3: 20000, cargoValue: 2e6 });
  assert.strictEqual(a.recommended, 'cargo-hauler');
  assert.strictEqual(a.ships.find((s) => s.key === 'explo-frigate').fits, false);
});

test('intel notes are saved, listed, expired and removed', () => {
  const e = risk.addIntel({ system: 'Uedama', note: 'test note', level: 'caution', days: 1 });
  assert.strictEqual(risk.loadIntel().length, 1);
  assert.strictEqual(risk.loadIntel(Date.now() + 2 * 24 * 3600 * 1000).length, 0, 'gone after it expires');
  risk.removeIntel(e.id);
  assert.strictEqual(risk.loadIntel().length, 0);
});
