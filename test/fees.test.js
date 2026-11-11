const { test } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

// Keep these tests away from the real data folder.
process.env.ESP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'esp-fees-'));
const fees = require('../planner/fees');
const { ST, CORP, FACTION, toyUniverse } = require('./helpers');

const uni = toyUniverse();
const at = (id) => uni.stations.get(id);
const mine = (standings = [], stations = []) => ({ standings, stations });
const standing = (id, value) => ({ id, value });

test('sales tax follows the Accounting level and nothing else', () => {
  assert.strictEqual(fees.salesTaxFor(0), 7.5);
  assert.strictEqual(fees.salesTaxFor(3), 5.025); // 7.5 x (1 - 0.33)
  assert.strictEqual(fees.salesTaxFor(5), 3.375);
  assert.strictEqual(fees.salesTaxFor(9), 3.375, 'levels stop at 5');
});

test('broker fee before standings follows the Broker Relations level', () => {
  assert.strictEqual(fees.baseBrokerFee(0), 3);
  assert.strictEqual(fees.baseBrokerFee(2), 2.4);
  assert.strictEqual(fees.baseBrokerFee(5), 1.5);
});

test('with no standings the fee is the same in every NPC station', () => {
  for (const id of [ST.A, ST.D, ST.D2]) {
    const f = fees.brokerFeeAt(at(id), 3, mine(), uni);
    assert.strictEqual(f.pct, 3);
    assert.strictEqual(f.source, 'base');
  }
});

test('standings with the owner corporation and its faction lower the fee there', () => {
  const my = mine([standing(CORP.home, 4), standing(FACTION.home, 2.5)]);
  const home = fees.brokerFeeAt(at(ST.A), 3, my, uni);
  assert.strictEqual(home.pct, 2.845); // 3 - 0.03 x 2.5 - 0.02 x 4
  assert.strictEqual(home.source, 'standings');
  assert.strictEqual(home.owner, 'Home Corp');
  assert.strictEqual(home.faction, 'Home Faction');
  // A station owned by someone else is not affected.
  assert.strictEqual(fees.brokerFeeAt(at(ST.D), 3, my, uni).pct, 3);
});

test('faction standing counts for 0.03 a point, corporation standing for 0.02', () => {
  assert.strictEqual(fees.brokerFeeAt(at(ST.A), 3, mine([standing(FACTION.home, 10)]), uni).pct, 2.7);
  assert.strictEqual(fees.brokerFeeAt(at(ST.A), 3, mine([standing(CORP.home, 10)]), uni).pct, 2.8);
});

test('the fee never drops below 1%', () => {
  const best = mine([standing(CORP.home, 10), standing(FACTION.home, 10)]);
  assert.strictEqual(fees.brokerFeeAt(at(ST.A), 1.5, best, uni).pct, 1); // Broker Relations V, perfect standings
  assert.strictEqual(fees.brokerFeeAt(at(ST.A), 3, best, uni).pct, 2.5);
});

test('a corporation without a faction uses its own standing only', () => {
  const f = fees.brokerFeeAt(at(ST.D2), 3, mine([standing(CORP.lone, 5)]), uni);
  assert.strictEqual(f.pct, 2.9);
  assert.strictEqual(f.faction, null);
});

test('an exact fee recorded for a station wins over the formula', () => {
  const my = mine([standing(CORP.home, 10)], [{ id: ST.A, brokerFee: 2.31 }]);
  const f = fees.brokerFeeAt(at(ST.A), 3, my, uni);
  assert.strictEqual(f.pct, 2.31);
  assert.strictEqual(f.source, 'exact');
});

test('a player structure is flagged as a guess, since its owner sets the fee', () => {
  const f = fees.brokerFeeAt({ id: 1_030_000_000_005, isStructure: true }, 2.4, mine(), uni);
  assert.strictEqual(f.pct, 2.4);
  assert.strictEqual(f.source, 'unknown');
});

test('standings are read one per line, in the ways people type them', () => {
  const { entries, problems } = fees.parseStandings('Home Corp 2.15\nfar faction: 1,2\n  Lone Corp\t-0.5  \n\n# a note\nHome Faction = 3', uni);
  assert.deepStrictEqual(problems, []);
  assert.deepStrictEqual(
    entries.map((e) => [e.name, e.kind, e.value]),
    [
      ['Far Faction', 'faction', 1.2],
      ['Home Corp', 'corporation', 2.15],
      ['Home Faction', 'faction', 3],
      ['Lone Corp', 'corporation', -0.5],
    ],
  );
});

test('a standing that matches nothing is reported with a suggestion, not dropped silently', () => {
  const { entries, problems } = fees.parseStandings('Home Crop 2\nFar Corp 12\nJust a name\nFar Corp 1', uni);
  assert.deepStrictEqual(entries.map((e) => e.name), ['Far Corp']);
  assert.strictEqual(problems.length, 3);
  assert.deepStrictEqual(problems[0].suggestions, ['Home Corp']);
  assert.match(problems[1].reason, /-10 to 10/);
  assert.match(problems[2].reason, /No standing number/);
});

test('the same name on two lines keeps the last value', () => {
  const { entries } = fees.parseStandings('Home Corp 1\nHome Corp 3', uni);
  assert.deepStrictEqual(entries.map((e) => e.value), [3]);
});

test('standings and exact fees are saved to the fees file and read back', () => {
  fees.setStandingsFromText('Home Corp 4\nHome Faction 2.5', uni);
  fees.setStationFee('Delta Hub', 2.2, uni);
  const saved = fees.loadFees();
  assert.strictEqual(saved.standings.length, 2);
  assert.strictEqual(fees.standingsToText(saved), 'Home Corp 4\nHome Faction 2.5');
  assert.strictEqual(fees.brokerFeeAt(at(ST.A), 3, saved, uni).pct, 2.845);
  assert.strictEqual(fees.brokerFeeAt(at(ST.D), 3, saved, uni).pct, 2.2);
  // Replacing the standings text keeps the exact station fees.
  fees.setStandingsFromText('', uni);
  assert.strictEqual(fees.loadFees().standings.length, 0);
  assert.strictEqual(fees.loadFees().stations.length, 1);
  fees.setStanding('far corp', 1.5, uni);
  fees.setStanding('Far Corp', null, uni);
  fees.setStationFee('Delta Hub', null, uni);
  assert.deepStrictEqual(fees.loadFees(), { standings: [], stations: [] });
  assert.throws(() => fees.setStanding('Nobody Inc', 1, uni), /No NPC corporation or faction/);
  assert.throws(() => fees.setStationFee('Nowhere Station', 2, uni), /No NPC station/);
});
