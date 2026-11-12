// Samples follow the layouts read by Pathfinder (probe scanner), EVEPraisal
// (directional scanner, inventory) and the container names on EVE
// University. Replace them with real copies when available.
const { test } = require('node:test');
const assert = require('node:assert');
const { classify, describe, describeSite, matchContainer, parseDistance, parsePercent } = require('../logger/clipboard');
const dict = require('../logger/containers.default.json');

const ITEMS = new Set(['thruster console', 'impetus console', 'datacore - nanite engineering', 'intact armor plates', 'heron', 'core probe launcher i', 'core scanner probe i', 'relic analyzer i', 'data analyzer i', 'tayra', 'helios']);
const knownType = (name) => ITEMS.has(String(name).toLowerCase());
const run = (text) => classify(text, { dict, knownType });

test('distances in metres, kilometres and AU, with any separator', () => {
  assert.strictEqual(parseDistance('2,536 m'), 2536);
  assert.strictEqual(parseDistance('12 km'), 12000);
  assert.strictEqual(parseDistance('3 225 m'), 3225);
  assert.strictEqual(parseDistance('4,32 AU'), 4.32 * 149597870700);
  assert.strictEqual(parseDistance('4.32 AU'), 4.32 * 149597870700);
  assert.strictEqual(parseDistance('1,234.5 km'), 1234500);
  assert.strictEqual(parseDistance('-'), null);
  assert.strictEqual(parsePercent('100.0%'), 100);
  assert.strictEqual(parsePercent('37,5 %'), 37.5);
});

test('probe scanner copy: every signature, scanned or not', () => {
  const text = [
    'ABC-123\tCosmic Signature\tRelic Site\tRuined Guristas Temple Site\t100.0%\t4.32 AU',
    'DEF-456\tCosmic Signature\tData Site\tCentral Guristas Survey Site\t100.0%\t12.10 AU',
    'GHI-789\tCosmic Signature\tGas Site\t\t45.2%\t8.1 AU',
    'JKL-012\tCosmic Signature\t\t\t0.0%\t22.95 AU',
    'MNO-345\tCosmic Anomaly\tCombat Site\tGuristas Hideaway\t100.0%\t5.0 AU',
  ].join('\r\n');
  const r = run(text);
  assert.strictEqual(r.kind, 'probe');
  assert.strictEqual(r.signatures.length, 5);
  const [relic, data, gas, unknown] = r.signatures;
  assert.deepStrictEqual([relic.sigId, relic.group, relic.siteName, relic.signal], ['ABC-123', 'Relic Site', 'Ruined Guristas Temple Site', 100]);
  assert.deepStrictEqual([relic.site.kind, relic.site.level, relic.site.faction], ['relic', 3, 'Guristas']);
  assert.deepStrictEqual(relic.site.layout, { Rubble: 1, Remains: 3, Ruins: 2 });
  assert.deepStrictEqual([data.site.kind, data.site.level], ['data', 3]);
  assert.strictEqual(gas.site.kind, 'gas');
  assert.strictEqual(unknown.group, null);
  assert.strictEqual(unknown.site, undefined);
  assert.deepStrictEqual(r.counts, { 'Relic Site': 1, 'Data Site': 1, 'Gas Site': 1, Unscanned: 1, 'Combat Site': 1 });
  assert.match(describe(r), /5 signatures/);
});

test('probe scanner copy with spaces instead of tabs', () => {
  const r = run('ABC-123    Cosmic Signature    Relic Site    Decayed Angel Monument Site    100.0%    1.2 AU');
  assert.strictEqual(r.kind, 'probe');
  assert.deepStrictEqual([r.signatures[0].site.level, r.signatures[0].site.faction], [2, 'Angel']);
});

test('site names: level, faction and the usual container layout', () => {
  assert.deepStrictEqual(describeSite('Crumbling Sansha Crystal Quarry', 'Relic Site').layout, { Rubble: 1, Remains: 3, Ruins: 3 });
  assert.strictEqual(describeSite('Ruined Blood Raider Science Outpost').faction, 'Blood Raider');
  assert.strictEqual(describeSite('Local Serpentis Data Processing Center', 'Data Site').level, 1);
  const detected = describeSite('Detected Ruined Angel Monument Site', 'Relic Site');
  assert.deepStrictEqual([detected.detected, detected.level, detected.faction], [true, 3, 'Angel']);
  assert.strictEqual(describeSite('Forgotten Perimeter Coronation Platform', 'Relic Site').level, 4);
});

test('directional scan copy: containers, closest first, everything else ignored', () => {
  const text = [
    'Guristas Remains\tRemains\t24 km',
    'Guristas Rubble\tRubble\t8 km',
    'Guristas Ruins\tRuins\t31 km',
    'Guristas Remains\tRemains\t16 km',
    'Some Pilot\'s Helios\tHelios\t-',
    'Otanuomi V - Moon 11\tMoon\t10.4 AU',
  ].join('\n');
  const r = run(text);
  assert.strictEqual(r.kind, 'objects');
  assert.deepStrictEqual(r.containers.map((c) => [c.base, c.distanceM]), [['Rubble', 8000], ['Remains', 16000], ['Remains', 24000], ['Ruins', 31000]]);
  assert.deepStrictEqual(r.unknown, [], 'ships and moons are not asked about');
  assert.strictEqual(describe(r), '4 containers: 1 Rubble, 2 Remains, 1 Ruins');
});

test('directional scan copy with a type ID column in front', () => {
  const r = run('12345\tSerpentis Mainframe\tMainframe\t5,512 m\n12346\tSerpentis Info Shard\tInfo Shard\t9 km');
  assert.strictEqual(r.kind, 'objects');
  assert.deepStrictEqual(r.containers.map((c) => [c.base, c.kind, c.difficulty]), [['Mainframe', 'data', 'medium'], ['Info Shard', 'data', 'very easy']]);
});

test('an unknown object is asked about once, then remembered', () => {
  const text = 'Ancient Shipyard Wreckage\tAncient Shipyard Wreckage\t12 km\nGuristas Debris\tDebris\t4 km';
  const first = run(text);
  assert.deepStrictEqual(first.unknown.map((u) => u.type), ['Ancient Shipyard Wreckage']);
  const yes = classify(text, { dict: { ...dict, yes: { 'Ancient Shipyard Wreckage': 'relic' } }, knownType });
  assert.deepStrictEqual(yes.containers.map((c) => c.base), ['Debris', 'Ancient Shipyard Wreckage']);
  assert.deepStrictEqual(yes.unknown, []);
  const no = classify(text, { dict: { ...dict, no: ['Ancient Shipyard Wreckage'] }, knownType });
  assert.deepStrictEqual(no.unknown, []);
  assert.strictEqual(no.containers.length, 1);
});

test('container names match whole words only', () => {
  assert.strictEqual(matchContainer('Debris Field Beacon', 'Beacon', dict), null);
  assert.strictEqual(matchContainer('Sansha Databank', 'Databank', dict).kind, 'data');
  assert.strictEqual(matchContainer('Ruins', '', dict).difficulty, 'hard');
});

test('inventory copy: name and quantity, extra columns ignored', () => {
  const text = 'Thruster Console\t235\tSalvaged Materials\t\t\t\t2.35 m3\t2,115,000.00 ISK\nImpetus Console\t1,351\tSalvaged Materials\nCore Scanner Probe I\t8\nRelic Analyzer I\t\tData Miners';
  const r = run(text);
  assert.strictEqual(r.kind, 'cargo');
  assert.deepStrictEqual(r.items, [
    { name: 'Thruster Console', qty: 235 },
    { name: 'Impetus Console', qty: 1351 },
    { name: 'Core Scanner Probe I', qty: 8 },
    { name: 'Relic Analyzer I', qty: 1 },
  ]);
  assert.match(describe(r), /4 item types/);
});

test('text that is none of the three is ignored', () => {
  assert.strictEqual(run('Hello, does anyone know where Uedama is?').kind, 'other');
  assert.strictEqual(run('Alpha\t12\nBravo\t5\nCharlie\t7').kind, 'other', 'two columns of made-up names is not cargo');
  assert.strictEqual(run('').kind, 'other');
  assert.strictEqual(run('Some Pilot\'s Helios\tHelios\t-').kind, 'other', 'a d-scan with no containers adds nothing');
});

// ---------- real copies from the game client (decimal commas, type IDs) ----------
const fs = require('fs');
const path = require('path');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

test('real probe scanner copy, nothing scanned yet', () => {
  const r = run(fixture('probe-unscanned.txt'));
  assert.strictEqual(r.kind, 'probe');
  assert.deepStrictEqual(r.signatures.map((s) => [s.sigId, s.group, s.signal, Math.round(s.distanceM / 149597870700 * 100) / 100]), [['CBF-768', null, 0, 13.16], ['XZA-593', null, 0, 9.03]]);
  assert.deepStrictEqual(r.counts, { Unscanned: 2 });
});

test('real probe scanner copy, one wormhole partly scanned', () => {
  const r = run(fixture('probe-wormhole.txt'));
  const [wh] = r.signatures;
  assert.deepStrictEqual([wh.group, wh.siteName, wh.signal, wh.site.kind], ['Wormhole', 'Unstable Wormhole', 78.9, 'wormhole']);
  assert.match(describe(r), /1 Wormhole, 1 Unscanned/);
});

test('real d-scan copy in a system: no containers, nothing to ask about', () => {
  const r = run(fixture('dscan-odatrik.txt'));
  assert.strictEqual(r.kind, 'other');
  const objects = classify(fixture('dscan-odatrik.txt') + '12345\tAngel Debris\tDebris\t-\n', { dict, knownType });
  assert.strictEqual(objects.kind, 'objects');
  assert.deepStrictEqual(objects.containers.map((c) => c.base), ['Debris']);
  const asked = objects.unknown.map((u) => u.type);
  assert.ok(!asked.includes('Cargo Container') && !asked.includes('Rogue Small Wreck') && !asked.includes('Sun K3 (Yellow Small)'), `asked about: ${asked.join(', ')}`);
});
