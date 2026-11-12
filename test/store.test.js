const { test } = require('node:test');
const assert = require('node:assert');
const { open } = require('../logger/db');
const { ExplorationLog } = require('../logger/store');
const { classify } = require('../logger/clipboard');
const dict = require('../logger/containers.default.json');

const SYSTEMS = { Fovihi: { id: 30000023, name: 'Fovihi', sec: 0.9, region: 'Derelik' }, 'X-7OMU': { id: 30001000, name: 'X-7OMU', sec: -0.3, region: 'Curse' } };
const TYPES = { 'thruster console': 25602, 'impetus console': 25621, 'core scanner probe i': 30013, 'intact armor plates': 25624, 'nanite repair paste': 28668 };
const typeOf = (name) => (TYPES[name.toLowerCase()] ? { id: TYPES[name.toLowerCase()], name } : null);
const knownType = (name) => !!TYPES[String(name).toLowerCase()];

function setup() {
  const clock = { t: Date.parse('2026-11-11T18:00:00Z') };
  const log = new ExplorationLog({
    db: open(':memory:'),
    now: () => clock.t,
    resolveSystem: (n) => SYSTEMS[n] || null,
    typeOf,
    valueOf: async (ids) => new Map(ids.map((id) => [id, { price: id === 25602 ? 9000 : id === 25624 ? 1600000 : 50000, hub: 'Rens' }])),
  });
  const tick = (min) => (clock.t += min * 60000);
  const paste = (text) => log.capture(classify(text, { dict, knownType }));
  return { log, clock, tick, paste };
}
const settle = () => new Promise((r) => setImmediate(r));

const PROBE = 'ABC-123\tCosmic Signature\tRelic Site\tRuined Guristas Temple Site\t100.0%\t4.32 AU\nDEF-456\tCosmic Signature\tGas Site\t\t20.0%\t9 AU';
const DSCAN = 'Guristas Remains\tRemains\t16 km\nGuristas Rubble\tRubble\t8 km\nGuristas Ruins\tRuins\t31 km';

test('a session runs, pauses, resumes and ends, counting only active time', () => {
  const { log, tick } = setup();
  log.startSession();
  tick(30);
  log.setPaused(true);
  tick(20);
  log.setPaused(false);
  tick(10);
  const snap = log.snapshot();
  assert.strictEqual(snap.session.status, 'active');
  assert.strictEqual(snap.session.activeMs, 40 * 60000);
  log.endSession();
  assert.strictEqual(log.session(), null);
  const [listed] = log.listSessions();
  assert.strictEqual(listed.activeMs, 40 * 60000);
  log.resumeSession(listed.id);
  tick(5);
  assert.strictEqual(log.snapshot().session.activeMs, 45 * 60000, 'the time it was ended does not count');
});

test('system changes become visits; leaving a system closes its open site', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS.Fovihi, 'chatlog');
  log.startSession();
  assert.strictEqual(log.snapshot().system.name, 'Fovihi', 'a session starts in the last known system');
  paste(DSCAN);
  assert.ok(log.snapshot().site);
  log.setSystem(SYSTEMS['X-7OMU'], 'chatlog');
  const snap = log.snapshot();
  assert.strictEqual(snap.system.name, 'X-7OMU');
  assert.strictEqual(snap.site, null);
  assert.strictEqual(log.db.prepare("select status from sites").get().status, 'left');
  assert.strictEqual(log.setSystem(SYSTEMS['X-7OMU'], 'chatlog'), null, 'the same system again changes nothing');
});

test('a probe scan is stored per system and updated by later scans', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  const toast = paste(PROBE);
  assert.match(toast, /Session 1 started/, 'capturing without a session starts one');
  assert.match(toast, /2 signatures in X-7OMU/);
  paste('DEF-456\tCosmic Signature\tGas Site\tBarren Perimeter Reservoir\t100.0%\t9 AU');
  const rows = log.db.prepare('select sig_id, grp, site_name, signal from signatures order by sig_id').all();
  assert.deepStrictEqual(rows.map((r) => [r.sig_id, r.grp, r.site_name, r.signal]), [
    ['ABC-123', 'Relic Site', 'Ruined Guristas Temple Site', 100],
    ['DEF-456', 'Gas Site', 'Barren Perimeter Reservoir', 100],
  ]);
  assert.deepStrictEqual(log.snapshot().signatures.byGroup, { 'Relic Site': 1, 'Gas Site': 1 });
});

test('a d-scan copy builds the checklist, named after the scanned signature', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(PROBE);
  const toast = paste(DSCAN);
  assert.match(toast, /3 containers/);
  const site = log.snapshot().site;
  assert.strictEqual(site.name, 'Ruined Guristas Temple Site');
  assert.deepStrictEqual([site.kind, site.level, site.faction], ['relic', 3, 'Guristas']);
  assert.deepStrictEqual(site.containers.map((c) => c.base), ['Rubble', 'Remains', 'Ruins'], 'closest first');
  assert.strictEqual(site.targetId, site.containers[0].id);
});

test('without a d-scan, a key press uses the usual layout of the scanned site', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(PROBE);
  log.act('cleared');
  const site = log.snapshot().site;
  assert.deepStrictEqual(site.containers.map((c) => [c.base, c.state, c.expected]).slice(0, 2), [['Rubble', 'cleared', true], ['Remains', 'pending', true]]);
  assert.strictEqual(site.containers.length, 6, 'Temple Site: 1 Rubble, 3 Remains, 2 Ruins');
  paste(DSCAN);
  const after = log.snapshot().site;
  assert.strictEqual(after.containers.filter((c) => c.expected && c.state === 'pending').length, 0, 'a real d-scan replaces the guesses');
});

test('the six actions, the selected container and undo', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  const ids = log.snapshot().site.containers.map((c) => c.id);
  assert.match(log.act('failed'), /1st fail/);
  assert.match(log.act('failed'), /2nd fail.*press Lost/);
  log.act('lost');
  let site = log.snapshot().site;
  assert.deepStrictEqual([site.containers[0].state, site.containers[0].fails], ['lost', 3]);
  log.select(ids[2]);
  log.act('cleared');
  site = log.snapshot().site;
  assert.strictEqual(site.containers[2].state, 'cleared', 'the picked container, not the next in line');
  assert.strictEqual(site.targetId, ids[1]);
  log.act('skip');
  assert.strictEqual(log.snapshot().site.containers[1].state, 'skipped');
  assert.match(log.undo(), /Skip/);
  assert.strictEqual(log.snapshot().site.containers[1].state, 'pending');
  log.act('siteDone');
  assert.strictEqual(log.snapshot().site, null);
  assert.strictEqual(log.db.prepare('select state from containers where id = ?').get(ids[1]).state, 'left');
  log.undo();
  assert.strictEqual(log.snapshot().site.containers[1].state, 'pending', 'undoing Site done reopens it');
  assert.match(log.act('pause'), /paused/);
  assert.match(log.act('cleared'), /Cleared/, 'any action resumes a paused session');
  assert.strictEqual(log.session().status, 'active');
});

test('a key press with an empty checklist still logs a container', () => {
  const { log } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  log.act('cleared');
  const site = log.snapshot().site;
  assert.strictEqual(site.name, 'Unknown site');
  assert.deepStrictEqual(site.containers.map((c) => [c.name, c.state]), [['Container', 'cleared']]);
});

test('a mid-site d-scan adds only the containers that are new', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  log.act('cleared'); // the Rubble
  paste('Guristas Remains\tRemains\t16 km\nGuristas Ruins\tRuins\t31 km\nGuristas Remains\tRemains\t40 km');
  const site = log.snapshot().site;
  assert.deepStrictEqual(site.containers.map((c) => [c.base, c.state]), [['Rubble', 'cleared'], ['Remains', 'pending'], ['Ruins', 'pending'], ['Remains', 'pending']]);
});

test('loot is the cargo difference, tied to the container just cleared, and valued', async () => {
  const { log, paste, tick } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  assert.match(paste('Core Scanner Probe I\t8\nNanite Repair Paste\t20'), /baseline/);
  tick(1);
  log.act('cleared');
  tick(1);
  const toast = paste('Core Scanner Probe I\t8\nNanite Repair Paste\t20\nThruster Console\t40\nIntact Armor Plates\t2');
  assert.match(toast, /40 × Thruster Console, 2 × Intact Armor Plates → Guristas Rubble/);
  await settle();
  const site = log.snapshot().site;
  assert.strictEqual(site.containers[0].isk, 40 * 9000 + 2 * 1600000);
  assert.strictEqual(site.isk, 3560000);
  assert.strictEqual(log.snapshot().session.isk, 3560000);
  assert.deepStrictEqual(log.db.prepare('select type_id, value_hub from loot order by id').all().map((r) => [r.type_id, r.value_hub]), [[25602, 'Rens'], [25624, 'Rens']]);
});

test('probes launched and picked up again are not loot', () => {
  const { log, paste, tick } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  log.startSession();
  paste('Core Scanner Probe I\t8');
  paste('Core Scanner Probe I\t1');
  tick(1);
  assert.match(paste('Core Scanner Probe I\t8'), /nothing new/);
});

test('cargo gained with no single cleared container goes to the site', async () => {
  const { log, paste, tick } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  paste('Nanite Repair Paste\t20');
  tick(1);
  log.act('cleared');
  log.act('cleared');
  tick(1);
  assert.match(paste('Nanite Repair Paste\t20\nThruster Console\t10'), /2 containers/);
  paste('Nanite Repair Paste\t20\nThruster Console\t10\nImpetus Console\t3');
  await settle();
  const unassigned = log.snapshot().unassigned;
  assert.deepStrictEqual(unassigned.map((u) => [u.name, u.qty]), [['Thruster Console', 10], ['Impetus Console', 3]]);
  log.assignLoot(unassigned[1].id, log.snapshot().site.containers[1].id);
  assert.strictEqual(log.snapshot().unassigned.length, 1);
});

test('unknown objects become questions, answered once', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste('Odd Wreckage\tOdd Wreckage\t12 km\nGuristas Debris\tDebris\t4 km');
  assert.deepStrictEqual(log.snapshot().questions.map((q) => q.type), ['Odd Wreckage']);
  paste('Odd Wreckage\tOdd Wreckage\t12 km\nGuristas Debris\tDebris\t4 km');
  assert.strictEqual(log.snapshot().questions.length, 1, 'not asked twice');
  assert.deepStrictEqual(log.answer('Odd Wreckage', 'yes'), { type: 'Odd Wreckage', answer: 'yes' });
  assert.strictEqual(log.snapshot().questions.length, 0);
  assert.strictEqual(log.answer('Nothing', 'ignore'), null);
});

test('everything survives closing and reopening the database', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'evetool-db-')), 'log.sqlite');
  const a = new ExplorationLog({ db: open(file), resolveSystem: (n) => SYSTEMS[n] });
  a.setSystem(SYSTEMS['X-7OMU']);
  a.capture(classify(DSCAN, { dict }));
  a.act('cleared');
  a.db.close();
  const b = new ExplorationLog({ db: open(file), resolveSystem: (n) => SYSTEMS[n] });
  const snap = b.snapshot();
  assert.strictEqual(snap.system.name, 'X-7OMU');
  assert.deepStrictEqual(snap.site.containers.map((c) => c.state), ['cleared', 'pending', 'pending']);
  b.db.close();
});

test('picking the can type on the overlay, with no d-scan', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste('ABC-123	Cosmic Signature	Data Site	Local Angel Data Processing Center	100,0%	4,32 AU');
  assert.strictEqual(log.snapshot().canKind, 'data', 'the scanned signature says which cans to offer');
  assert.strictEqual(log.snapshot().nextSite, 'Local Angel Data Processing Center');
  assert.match(log.startContainer('Mainframe', 'data'), /Hacking: Angel Mainframe/);
  let site = log.snapshot().site;
  assert.strictEqual(site.name, 'Local Angel Data Processing Center');
  assert.deepStrictEqual(site.containers.map((c) => [c.name, c.state]), [['Angel Mainframe', 'pending']]);
  log.act('failed');
  log.act('cleared');
  log.startContainer('Info Shard', 'data');
  log.act('lost');
  site = log.snapshot().site;
  assert.deepStrictEqual(site.containers.map((c) => [c.base, c.state, c.fails]), [['Mainframe', 'cleared', 1], ['Info Shard', 'lost', 1]]);
  log.startContainer('Databank', 'data');
  assert.match(log.undo(), /can picked/);
  assert.strictEqual(log.snapshot().site.containers.length, 2, 'undo removes a can that was never hacked');
});

test('picking a can selects a matching one already on the checklist', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  const ruins = log.snapshot().site.containers.find((c) => c.base === 'Ruins');
  log.startContainer('Ruins', 'relic');
  assert.strictEqual(log.snapshot().site.targetId, ruins.id);
  assert.strictEqual(log.snapshot().site.containers.length, 3, 'nothing added');
  log.startContainer('Debris', 'relic');
  assert.strictEqual(log.snapshot().site.containers.length, 4, 'a Debris was not on the d-scan, so it is added');
});

test('a data can after a worked relic site starts a new site', () => {
  const { log, paste } = setup();
  log.setSystem(SYSTEMS['X-7OMU']);
  paste(DSCAN);
  log.act('cleared');
  log.startContainer('Info Shard', 'data');
  const site = log.snapshot().site;
  assert.strictEqual(site.kind, 'data');
  assert.deepStrictEqual(site.containers.map((c) => c.base), ['Info Shard']);
});
