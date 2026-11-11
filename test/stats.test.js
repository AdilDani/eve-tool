const { test } = require('node:test');
const assert = require('node:assert');
const { open } = require('../logger/db');
const { ExplorationLog } = require('../logger/store');
const { classify } = require('../logger/clipboard');
const stats = require('../logger/stats');
const dict = require('../logger/containers.default.json');

const SYS = { name: 'X-7OMU', id: 30001000, sec: -0.3, region: 'Curse' };
const TYPES = { 'thruster console': 25602, 'nanite repair paste': 28668 };

test('stats: ISK per hour, per site, hacking rates and spawns from a logged session', async () => {
  const clock = { t: Date.parse('2026-11-11T18:00:00Z') };
  const log = new ExplorationLog({
    db: open(':memory:'),
    now: () => clock.t,
    typeOf: (n) => (TYPES[n.toLowerCase()] ? { id: TYPES[n.toLowerCase()], name: n } : null),
    valueOf: async (ids) => new Map(ids.map((id) => [id, { price: 10000, hub: 'Rens' }])),
  });
  const paste = (text) => log.capture(classify(text, { dict, knownType: (n) => !!TYPES[String(n).toLowerCase()] }));
  log.setSystem(SYS);
  paste('ABC-123\tCosmic Signature\tRelic Site\tRuined Guristas Temple Site\t100.0%\t4 AU\nDEF-456\tCosmic Signature\tGas Site\t\t20.0%\t9 AU\nGHI-789\tCosmic Signature\tWormhole\tUnstable Wormhole\t100.0%\t2 AU');
  paste('Guristas Remains\tRemains\t16 km\nGuristas Remains\tRemains\t22 km\nGuristas Ruins\tRuins\t31 km');
  paste('Nanite Repair Paste\t20');
  clock.t += 10 * 60000;
  log.act('cleared'); // Remains, 100 Thruster Consoles = 1M
  paste('Nanite Repair Paste\t20\nThruster Console\t100');
  log.act('failed');
  log.act('lost'); // second Remains blows up
  log.act('cleared'); // Ruins, empty
  clock.t += 20 * 60000;
  log.act('siteDone');
  await new Promise((r) => setImmediate(r));
  log.endSession();

  const s = stats.compute(log.db, { now: clock.t });
  assert.strictEqual(s.totals.sessions, 1);
  assert.strictEqual(s.totals.isk, 1000000);
  assert.strictEqual(Math.round(s.totals.iskPerHour), 2000000, '1M in 30 minutes');
  assert.strictEqual(s.byKind[0].key, 'relic');
  assert.strictEqual(s.byLevel[0].key, 'relic level 3');
  assert.strictEqual(s.byRegion[0].key, 'Curse');
  const remains = s.hacking.find((g) => g.base === 'Remains');
  assert.deepStrictEqual([remains.attempts, remains.fails, remains.lost, remains.cleared], [3, 2, 1, 1]);
  assert.strictEqual(remains.failRate, 2 / 3);
  assert.strictEqual(remains.lostRate, 0.5);
  assert.strictEqual(remains.iskLost, 1000000, 'one lost Remains at the average loot of a cleared one');
  assert.deepStrictEqual(s.spawns.share, { 'Relic Site': 1, 'Gas Site': 1, Wormhole: 1 });
  assert.strictEqual(s.spawns.perSystem, 3);
  assert.strictEqual(s.weeks[0].week, '2026-W46');
  assert.strictEqual(s.sold, null, 'no wallet without the EVE login');

  const all = stats.dump(log.db);
  assert.strictEqual(all.loot.length, 1);
  const csv = stats.toCsv([{ a: 1, b: 'x,y' }, { a: 2, b: 'say "hi"' }]);
  assert.strictEqual(csv, 'a,b\r\n1,"x,y"\r\n2,"say ""hi"""\r\n');
});

test('ISO weeks', () => {
  assert.strictEqual(stats.weekOf(Date.UTC(2026, 10, 11)), '2026-W46');
  assert.strictEqual(stats.weekOf(Date.UTC(2026, 0, 1)), '2026-W01');
  assert.strictEqual(stats.weekOf(Date.UTC(2024, 11, 30)), '2025-W01');
});
