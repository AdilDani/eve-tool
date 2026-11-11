// Does the planner's search miss anything? Compare it with brute force:
//   node tools/crosscheck.js data/example.txt
// (takes a live plan's worth of requests, then a few seconds of checking)
// every single station, every pair, every triple of stations that could buy
// the loot, each valued the same way the planner does (whole price ladder,
// order sizes, lowball floors) and routed the same way.
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..');
const lootFile = path.resolve(process.argv[2] || path.join(root, 'data', 'example.txt'));
const { plan } = require(path.join(root, 'planner', 'plan.js'));
const { evalCombo, bestTour, paretoFront } = require(path.join(root, 'planner', 'sell.js'));

(async () => {
  const text = fs.readFileSync(lootFile, 'utf8');
  let ctx = null;
  const result = await plan({ text, save: false, inspect: (c) => (ctx = c) });
  const { points, items, ladders, floors, jumps, homeId, settings, candidates } = ctx;
  const floorPct = settings.floorPct;
  const ret = settings.returnTrip;

  // What the planner found: best gross achievable within each jump budget.
  const found = paretoFront(candidates, 0);
  const foundBestWithin = (j) => {
    let best = 0;
    for (const c of found) if (c.jumps <= j && c.gross > best) best = c.gross;
    return best;
  };

  // Brute force.
  const live = points.filter((p) => evalCombo([p], items, ladders, floorPct, false, floors) > 0 && bestTour([p], homeId, jumps, ret));
  const top = live.map((p) => items.map((it) => { const l = ladders.get(p.id).get(it.typeId); return l ? l[0].price * it.qty : 0; }));
  const n = live.length;
  let checked = 0, evaluated = 0;
  const better = [];
  const consider = (combo, idxs) => {
    checked++;
    const tour = bestTour(combo, homeId, jumps, ret);
    if (!tour) return;
    const target = foundBestWithin(tour.jumps);
    // Cheap upper bound: every item sold entirely at the best top price among these stations.
    let ub = 0;
    for (let k = 0; k < items.length; k++) { let m = 0; for (const i of idxs) if (top[i][k] > m) m = top[i][k]; ub += m; }
    if (ub <= target) return;
    evaluated++;
    const gross = evalCombo(combo, items, ladders, floorPct, false, floors);
    if (gross > target * 1.000001) better.push({ names: combo.map((p) => p.systemName).join(' + '), gross, jumps: tour.jumps, target });
  };
  for (let a = 0; a < n; a++) consider([live[a]], [a]);
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) consider([live[a], live[b]], [a, b]);
  if (settings.maxStops >= 3) for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) consider([live[a], live[b], live[c]], [a, b, c]);

  const tax = 1 - settings.salesTax / 100;
  console.log(`loot: ${path.basename(lootFile)} | ${items.length} item types | start ${result.home.name}, min security ${settings.minSec}`);
  console.log(`stations that could buy something: ${n} (in ${result.stats.systems} systems, ${result.stats.regions} regions, ${result.stats.buyOrders} buy orders read)`);
  console.log(`planner compared ${candidates.length} combinations; brute force checked ${checked.toLocaleString('en-US')} (${evaluated.toLocaleString('en-US')} needed a full valuation)`);
  if (!better.length) console.log('RESULT: brute force found nothing better at any jump count. The search missed nothing.');
  else {
    better.sort((x, y) => (y.gross - y.target) / y.target - (x.gross - x.target) / x.target);
    const worst = better[0];
    const gap = ((worst.gross - worst.target) / worst.target) * 100;
    console.log(gap <= 0.1 ? `RESULT: nothing missed. ${better.length} combinations edge ahead by at most ${gap.toFixed(3)}%, under the 0.1% an extra stop must add to be offered.` : `RESULT: MISSED. brute force found ${better.length} combinations that beat the planner's best for the same number of jumps or fewer.`);
    console.log(`  biggest miss: ${worst.names}, ${worst.jumps} jumps, ${Math.round(worst.gross * tax).toLocaleString('en-US')} ISK net vs ${Math.round(worst.target * tax).toLocaleString('en-US')} (+${(((worst.gross - worst.target) / worst.target) * 100).toFixed(2)}%)`);
    for (const b of better.slice(1, 6)) console.log(`  also: ${b.names}, ${b.jumps} jumps, +${(((b.gross - b.target) / b.target) * 100).toFixed(2)}%`);
  }
  const rec = result.options.find((o) => o.recommended);
  console.log(`recommended plan: ${rec.stops.map((s) => s.system).join(' + ')}, ${rec.iskNet.toLocaleString('en-US')} ISK, ${rec.jumps} jumps`);
})().catch((e) => { console.error('crosscheck failed:', e.message); process.exit(1); });
