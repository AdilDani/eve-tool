const { test } = require('node:test');
const assert = require('node:assert');
const { RangeIndex, eligible, buildSellPoints, buildLadders, fill, evalCombo, bestTour, legsOf, makeValuer, searchCandidates, paretoFront } = require('../planner/sell');
const { SYS, ST, toyUniverse, buyOrder, highsecFrom } = require('./helpers');

const uni = toyUniverse();
const ranges = new RangeIndex(uni);
const at = (id) => uni.stations.get(id);
const order = (o) => buyOrder({ uni, ...o });
const ctxFrom = (homeId, extra = {}) => ({ uni, reach: highsecFrom(uni, homeId).dist, includeStructures: false, ranges, ...extra });

test('a station-range order fills only at its own station', () => {
  const o = order({ location: ST.D, price: 100, range: 'station' });
  assert.strictEqual(eligible(o, at(ST.D), uni, ranges), true);
  assert.strictEqual(eligible(o, at(ST.D2), uni, ranges), false);
});

test('a system-range order fills at any station in that system', () => {
  const o = order({ location: ST.D, price: 100, range: 'solarsystem' });
  assert.strictEqual(eligible(o, at(ST.D2), uni, ranges), true);
  assert.strictEqual(eligible(o, at(ST.F), uni, ranges), false);
});

test('a jump-range order fills within that many jumps, same region only', () => {
  const one = order({ location: ST.D, price: 100, range: '1' });
  assert.strictEqual(eligible(one, at(ST.F), uni, ranges), true, 'Foxtrot is 1 jump from Delta');
  const two = order({ location: ST.D, price: 100, range: '2' });
  assert.strictEqual(eligible(two, at(ST.C), uni, ranges), false, 'Charlie is 2 jumps away but in another region');
});

test('a region-range order fills anywhere in its region and nowhere else', () => {
  const o = order({ location: ST.D, price: 100, range: 'region' });
  assert.strictEqual(eligible(o, at(ST.F), uni, ranges), true);
  assert.strictEqual(eligible(o, at(ST.A), uni, ranges), false);
});

test('sell points: a ranged order adds the in-range station closest to home', () => {
  const points = buildSellPoints([order({ location: ST.D, price: 100, range: 'region' })], ctxFrom(SYS.A));
  const ids = points.map((p) => p.id).sort();
  assert.deepStrictEqual(ids, [ST.D, ST.F].sort(), 'the buyer station and the nearer Foxtrot');
  assert.strictEqual(points.find((p) => p.id === ST.F).distHome, 3);
});

test('sell points: stations behind the security limit are left out', () => {
  const reach = highsecFrom(uni, SYS.A, 0.6).dist; // Charlie (0.5) is closed
  const points = buildSellPoints([order({ location: ST.D, price: 100 })], { uni, reach, ranges });
  assert.deepStrictEqual(points, []);
});

test('sell points: player structures only when asked for', () => {
  const structure = { order_id: 900, type_id: 1, is_buy_order: true, location_id: 1_030_000_000_005, system_id: SYS.D, region_id: 2, price: 500, volume_remain: 10, min_volume: 1, range: 'station' };
  assert.deepStrictEqual(buildSellPoints([structure], ctxFrom(SYS.A)), []);
  const withThem = buildSellPoints([structure], ctxFrom(SYS.A, { includeStructures: true }));
  assert.strictEqual(withThem.length, 1);
  assert.strictEqual(withThem[0].isStructure, true);
  assert.strictEqual(withThem[0].name, 'Player structure in Delta');
});

test('ladders are sorted best price first and drop orders nobody could fill', () => {
  const items = [{ typeId: 1, qty: 20 }];
  const orders = [
    order({ location: ST.D, price: 90 }),
    order({ location: ST.D, price: 100 }),
    order({ location: ST.D, price: 5000, min: 1000 }), // the classic scam: huge price, huge minimum
  ];
  const points = buildSellPoints(orders, ctxFrom(SYS.A));
  const ladder = buildLadders(items, orders, points, ctxFrom(SYS.A)).get(ST.D).get(1);
  assert.deepStrictEqual(ladder.map((o) => o.price), [100, 90]);
});

test('fill walks down the price ladder', () => {
  const ladder = [
    { order_id: 1, price: 100, volume_remain: 10, min_volume: 1 },
    { order_id: 2, price: 90, volume_remain: 10, min_volume: 1 },
    { order_id: 3, price: 80, volume_remain: 100, min_volume: 1 },
  ];
  const res = fill(ladder, 25);
  assert.strictEqual(res.sold, 25);
  assert.strictEqual(res.gross, 10 * 100 + 10 * 90 + 5 * 80);
  assert.deepStrictEqual(res.fills.map((f) => f.qty), [10, 10, 5]);
});

test('fill stops at lowball orders instead of dumping the rest', () => {
  const ladder = [
    { order_id: 1, price: 100, volume_remain: 10, min_volume: 1 },
    { order_id: 2, price: 40, volume_remain: 1000, min_volume: 1 }, // under 50% of the best price
  ];
  const res = fill(ladder, 25, 50);
  assert.strictEqual(res.sold, 10);
  assert.strictEqual(res.gross, 1000);
});

test('fill holds everything when the best local offer is far below the price elsewhere', () => {
  const ladder = [{ order_id: 1, price: 49, volume_remain: 1000, min_volume: 1 }];
  assert.strictEqual(fill(ladder, 10, 50, 24000).sold, 0);
  assert.strictEqual(fill(ladder, 10, 50, 0).sold, 10);
});

test('fill respects minimum volume', () => {
  const ladder = [
    { order_id: 1, price: 100, volume_remain: 100, min_volume: 50 },
    { order_id: 2, price: 90, volume_remain: 100, min_volume: 1 },
  ];
  const res = fill(ladder, 30);
  assert.deepStrictEqual(res.fills.map((f) => [f.orderId, f.qty]), [[2, 30]]);
  // An order with less left than its minimum can still be finished off.
  const tail = fill([{ order_id: 3, price: 100, volume_remain: 5, min_volume: 10 }], 20);
  assert.strictEqual(tail.sold, 5);
});

test('fill on an empty ladder sells nothing', () => {
  assert.deepStrictEqual(fill(undefined, 10), { sold: 0, gross: 0, fills: [] });
});

test('one order reachable from two stations is never counted twice', () => {
  const items = [{ typeId: 1, qty: 20 }];
  const orders = [order({ id: 1, location: ST.D, price: 100, volume: 10, range: 'region' }), order({ id: 2, location: ST.D, price: 80, volume: 10 })];
  const ctx = ctxFrom(SYS.A);
  const points = buildSellPoints(orders, ctx);
  const ladders = buildLadders(items, orders, points, ctx);
  const F = points.find((p) => p.id === ST.F);
  const D = points.find((p) => p.id === ST.D);
  assert.strictEqual(evalCombo([F], items, ladders, 50), 1000);
  assert.strictEqual(evalCombo([D], items, ladders, 50), 1800);
  assert.strictEqual(evalCombo([F, D], items, ladders, 50), 1800);
  const detail = evalCombo([F, D], items, ladders, 50, true);
  assert.deepStrictEqual(detail.perItem[0].fills.map((f) => [f.orderId, f.pointId]), [
    [1, ST.F],
    [2, ST.D],
  ]);
});

test('best tour picks the shorter visiting order and counts the way home', () => {
  const dist = { [`${SYS.A}-${SYS.F}`]: 3, [`${SYS.A}-${SYS.D}`]: 4, [`${SYS.F}-${SYS.D}`]: 1 };
  const jumps = (a, b) => (a === b ? 0 : dist[`${a}-${b}`] ?? dist[`${b}-${a}`] ?? -1);
  const F = { id: ST.F, systemId: SYS.F };
  const D = { id: ST.D, systemId: SYS.D };
  assert.strictEqual(bestTour([D, F], SYS.A, jumps, true).jumps, 8);
  const oneWay = bestTour([D, F], SYS.A, jumps, false);
  assert.strictEqual(oneWay.jumps, 4);
  assert.deepStrictEqual(oneWay.order.map((p) => p.id), [ST.F, ST.D], 'Foxtrot first: it is on the way');
  assert.strictEqual(bestTour([{ id: 1, systemId: 99 }], SYS.A, jumps, true), null, 'no route, no tour');
});

test('legs: jumps between each stop, and the way home', () => {
  const step = (systemId, ...stops) => ({ systemId, stops });
  // Alpha > Bravo > Charlie* > Foxtrot > Delta** > Foxtrot > Charlie > Bravo > Alpha
  const route = [step(SYS.A), step(SYS.B), step(SYS.C, ST.C), step(SYS.F), step(SYS.D, ST.D, ST.D2), step(SYS.F), step(SYS.C), step(SYS.B), step(SYS.A)];
  const stops = [
    { id: ST.C, systemName: 'Charlie' },
    { id: ST.D, systemName: 'Delta' },
    { id: ST.D2, systemName: 'Delta' },
  ];
  assert.deepStrictEqual(legsOf(route, stops, 'Alpha', true), [
    { from: 'Alpha', to: 'Charlie', jumps: 2, loaded: true },
    { from: 'Charlie', to: 'Delta', jumps: 2, loaded: true },
    { from: 'Delta', to: 'Delta', jumps: 0, loaded: true }, // second station, same system
    { from: 'Delta', to: 'Alpha', jumps: 4, loaded: false },
  ]);
  const total = legsOf(route, stops, 'Alpha', true).reduce((sum, l) => sum + l.jumps, 0);
  assert.strictEqual(total, route.length - 1, 'the legs add up to the whole trip');
  // One way: no leg home.
  const oneWay = route.slice(0, 5);
  assert.deepStrictEqual(legsOf(oneWay, stops, 'Alpha', false).map((l) => l.jumps), [2, 2, 0]);
  // Selling where you already are: one leg of zero jumps and nothing else.
  assert.deepStrictEqual(legsOf([step(SYS.A, ST.A)], [{ id: ST.A, systemName: 'Alpha' }], 'Alpha', true), [{ from: 'Alpha', to: 'Alpha', jumps: 0, loaded: true }]);
});

test('search: hauling beats staying home, and a second stop must earn its place', () => {
  const items = [
    { typeId: 1, qty: 100 },
    { typeId: 2, qty: 100 },
  ];
  const orders = [
    order({ location: ST.A, type: 1, price: 50 }),
    order({ location: ST.A, type: 2, price: 50 }),
    order({ location: ST.F, type: 1, price: 100 }),
    order({ location: ST.F, type: 2, price: 55 }),
    order({ location: ST.D, type: 2, price: 100 }),
    order({ location: ST.D, type: 1, price: 55 }),
  ];
  const ctx = ctxFrom(SYS.A);
  const points = buildSellPoints(orders, ctx);
  const ladders = buildLadders(items, orders, points, ctx);
  const search = new Map();
  const jumps = (a, b) => {
    if (a === b) return 0;
    if (!search.has(a)) search.set(a, highsecFrom(uni, a).dist);
    return search.get(a)[uni.system(b).idx];
  };
  const found = searchCandidates({ points, items, ladders, homeId: SYS.A, jumps, returnTrip: true, maxStops: 3 });
  const key = (c) => c.points.map((p) => p.id).sort().join('+');
  const byKey = new Map(found.map((c) => [key(c), c]));
  assert.strictEqual(byKey.get(String(ST.A)).gross, 10000);
  assert.strictEqual(byKey.get(String(ST.A)).jumps, 0);
  assert.strictEqual(byKey.get(String(ST.F)).gross, 15500);
  assert.strictEqual(byKey.get(String(ST.F)).jumps, 6);
  const both = byKey.get([ST.D, ST.F].sort().join('+'));
  assert.strictEqual(both.gross, 20000, 'each item sold at its best station');
  assert.strictEqual(both.jumps, 8);
  assert.ok(!byKey.has([ST.A, ST.F].sort().join('+')), 'adding home to Foxtrot gains nothing, so it is not offered');

  const front = paretoFront(found, 2);
  assert.deepStrictEqual(front.map((c) => [c.jumps, c.gross]), [
    [0, 10000],
    [6, 15500],
    [8, 20000],
  ]);
});

test('pareto front drops plans that cost more jumps for almost no gain', () => {
  const c = (jumps, gross, stops = 1) => ({ jumps, gross, points: Array(stops).fill({}) });
  const front = paretoFront([c(0, 100), c(5, 101), c(6, 150), c(9, 140), c(6, 150, 2)], 2);
  assert.deepStrictEqual(front.map((x) => [x.jumps, x.gross, x.points.length]), [
    [0, 100, 1],
    [6, 150, 1],
  ]);
});

test('the fast valuation used by the search agrees with the detailed one', () => {
  // Thin orders, an order shared by two stations, a minimum volume, a lowball
  // and an item held back by the floor: every rule in one small market.
  const items = [
    { typeId: 1, qty: 120 },
    { typeId: 2, qty: 40 },
    { typeId: 3, qty: 10 },
  ];
  const orders = [
    order({ id: 501, location: ST.A, type: 1, price: 50, volume: 1000 }),
    order({ id: 502, location: ST.C, type: 1, price: 80, volume: 30 }),
    order({ id: 503, location: ST.C, type: 1, price: 20, volume: 500 }), // lowball next to 80
    order({ id: 504, location: ST.F, type: 1, price: 95, volume: 50 }),
    order({ id: 505, location: ST.D, type: 1, price: 100, volume: 40, range: 'region' }), // also reachable from Foxtrot
    order({ id: 506, location: ST.D, type: 1, price: 90, volume: 60, min: 50 }),
    order({ id: 507, location: ST.D, type: 2, price: 200, volume: 25 }),
    order({ id: 508, location: ST.F, type: 2, price: 200, volume: 25 }), // same price, different order
    order({ id: 509, location: ST.A, type: 2, price: 120, volume: 100 }),
    order({ id: 510, location: ST.A, type: 3, price: 5 }), // held: far below the price in Delta
    order({ id: 511, location: ST.D2, type: 3, price: 900, volume: 4 }),
  ];
  const ctx = ctxFrom(SYS.A);
  const points = buildSellPoints(orders, ctx);
  const ladders = buildLadders(items, orders, points, ctx);
  const floors = new Map([[3, 900 * 0.25]]);
  const value = makeValuer(points, items, ladders, 50, floors);
  const n = points.length;
  assert.ok(n >= 5);
  let checked = 0;
  for (let a = 0; a < n; a++) {
    assert.strictEqual(value(a, -1, -1), evalCombo([points[a]], items, ladders, 50, false, floors));
    for (let b = a + 1; b < n; b++) {
      assert.strictEqual(value(a, b, -1), evalCombo([points[a], points[b]], items, ladders, 50, false, floors));
      for (let c = b + 1; c < n; c++) {
        assert.strictEqual(value(a, b, c), evalCombo([points[a], points[b], points[c]], items, ladders, 50, false, floors), points[a].name + ' + ' + points[b].name + ' + ' + points[c].name);
        checked++;
      }
    }
  }
  assert.ok(checked >= 10);
});

test('search is complete: no pair or triple of stations beats what it returns', () => {
  // Two nearby stations that are each good for one item only. Neither is a
  // top station on its own, which is exactly what a shortlist would drop.
  const items = [
    { typeId: 1, qty: 100 },
    { typeId: 2, qty: 100 },
    { typeId: 3, qty: 100 },
  ];
  const orders = [
    order({ location: ST.A, type: 1, price: 10 }),
    order({ location: ST.A, type: 2, price: 10 }),
    order({ location: ST.A, type: 3, price: 10 }),
    order({ location: ST.C, type: 1, price: 60 }),
    order({ location: ST.F, type: 2, price: 60 }),
    order({ location: ST.D, type: 1, price: 70 }),
    order({ location: ST.D, type: 2, price: 70 }),
    order({ location: ST.D, type: 3, price: 70 }),
    order({ location: ST.D2, type: 3, price: 75 }),
  ];
  const ctx = ctxFrom(SYS.A);
  const points = buildSellPoints(orders, ctx);
  const ladders = buildLadders(items, orders, points, ctx);
  const search = new Map();
  const jumps = (a, b) => {
    if (a === b) return 0;
    if (!search.has(a)) search.set(a, highsecFrom(uni, a).dist);
    return search.get(a)[uni.system(b).idx];
  };
  const found = searchCandidates({ points, items, ladders, homeId: SYS.A, jumps, returnTrip: true, maxStops: 3 });
  const bestWithin = (j) => Math.max(0, ...found.filter((c) => c.jumps <= j).map((c) => c.gross));
  // Brute force over every combination, valued the slow way.
  for (let a = 0; a < points.length; a++) {
    for (let b = a; b < points.length; b++) {
      for (let c = b; c < points.length; c++) {
        const combo = [...new Set([points[a], points[b], points[c]])];
        const tour = bestTour(combo, SYS.A, jumps, true);
        const gross = evalCombo(combo, items, ladders, 50);
        assert.ok(gross <= bestWithin(tour.jumps) * 1.001 + 1e-6, combo.map((p) => p.name).join(' + ') + ' was missed');
      }
    }
  }
  // The short two-stop plan (Charlie, then Foxtrot) is among the results.
  assert.ok(found.some((c) => c.points.length === 2 && c.points.some((p) => p.id === ST.C) && c.points.some((p) => p.id === ST.F)));
});
