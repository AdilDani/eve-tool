// The planner: pasted text + settings in, ranked selling plans out.
// Every number in the result is computed here from live ESI / zKillboard data.
const fs = require('fs');
const path = require('path');
const { dirs, files, ensureDirs, readJson, writeJson } = require('./paths');
const { ensureStatic, loadTypes } = require('./static');
const { loadUniverse } = require('./universe');
const { parseInventory } = require('./parse');
const { fetchOrders, fetchHistory, fetchAveragePrices, summarizeHistory } = require('./market');
const { RangeIndex, isStructureId, buildSellPoints, buildLadders, evalCombo, legsOf, searchCandidates, paretoFront } = require('./sell');
const risk = require('./risk');
const fees = require('./fees');
const { levenshtein } = require('./text');
const http = require('./http');

const DEFAULTS = {
  start: 'Fovihi',
  minSec: 0.5,
  returnTrip: true,
  accountingLevel: null, // 0-5: sets salesTax by the game's formula when given
  brokerRelationsLevel: null, // 0-5: sets brokerFee (before standings) when given
  salesTax: 7.5, // % taken from every sale, the same in every station
  brokerFee: 3, // % paid when listing a sell order, before standings (see fees.js)
  includeStructures: false,
  maxStops: 3,
  floorPct: 50, // never sell into orders below this % of the best price there
  holdBelowPct: 25, // ...or below this % of the best price anywhere you can reach
  shipBudget: 20000000,
  shipEhp: null, // set to your own fit's EHP to override the presets
  iskPerJump: 100000, // an extra jump must earn at least this to be recommended
  listMinGainPct: 15, // suggest a sell order when it beats instant sale by this much...
  listMinGainIsk: 250000, // ...and by at least this many ISK
  excludeRegions: [],
};

function loadSettings() {
  return { ...DEFAULTS, ...readJson(files.settings, {}) };
}

function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  writeJson(files.settings, next);
  return next;
}

function suggestNames(name, types, limit = 3) {
  const q = name.toLowerCase();
  const tokens = q.split(/\s+/).filter((t) => t.length > 1);
  const scored = [];
  for (const [key, t] of types.byName) {
    if (t.categoryId === 6 && !q.includes(key)) continue; // skip ships unless named outright
    let score = levenshtein(q, key, 3);
    if (score > 3 && tokens.length && tokens.every((tok) => key.includes(tok))) score = 3.5;
    if (score <= 3.5) scored.push([score, t.name]);
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, limit).map((s) => s[1]);
}

async function resolveItems(rows, types) {
  const byType = new Map();
  const unresolved = [];
  const add = (t, qty) => {
    const prev = byType.get(t.id);
    if (prev) prev.qty += qty;
    else byType.set(t.id, { typeId: t.id, name: t.name, qty, unitVolume: t.volume });
  };
  const missing = [];
  for (const row of rows) {
    const t = types.byName.get(row.name.toLowerCase());
    if (t) add(t, row.qty);
    else missing.push(row);
  }
  if (missing.length) {
    // Items newer than the static data may still be known to ESI.
    let found = [];
    try {
      const res = await http.esiPost('/universe/ids/', missing.map((m) => m.name));
      found = (res && res.inventory_types) || [];
    } catch {
      /* offline or bad name: falls through to "unresolved" */
    }
    const idByName = new Map(found.map((f) => [f.name.toLowerCase(), f.id]));
    for (const row of missing) {
      const id = idByName.get(row.name.toLowerCase());
      const t = id ? types.byId.get(id) : null;
      if (t) add(t, row.qty);
      else unresolved.push({ name: row.name, qty: row.qty, reason: id ? 'This item cannot be sold on the market' : 'No item with this name', suggestions: id ? [] : suggestNames(row.name, types) });
    }
  }
  const items = [...byType.values()].map((i) => ({ ...i, m3: i.qty * i.unitVolume }));
  return { items, unresolved };
}

const round = (n) => Math.round(n);

// Public entry point. Measures this plan's own network use, and reports any
// time spent waiting for ESI's request budget through onProgress.
async function plan(args = {}) {
  const onProgress = args.onProgress || (() => {});
  const meter = { stats: { ...http.stats }, waitEnd: 0, waitWallMs: 0 };
  http.onRateWait((w) => {
    const now = Date.now();
    const end = now + w.waitMs;
    if (end > meter.waitEnd) {
      meter.waitWallMs += end - Math.max(meter.waitEnd, now);
      meter.waitEnd = end;
    }
    const secs = Math.max(1, Math.ceil(w.untilNextMs / 1000));
    const when = secs >= 90 ? `${Math.round(secs / 60)} min` : `${secs} s`;
    onProgress({ stage: 'wait', message: `ESI request budget nearly used up (${w.remaining.toLocaleString('en-US')} of ${w.limit.toLocaleString('en-US')} left). Next request in about ${when}`, ...w });
  });
  try {
    return await buildPlan({ ...args, onProgress, meter });
  } finally {
    http.onRateWait(null);
  }
}

async function buildPlan({ text, settings: given = {}, onProgress = () => {}, save = true, meter = null, notices = [], inspect = null } = {}) {
  const started = Date.now();
  ensureDirs();
  const settings = { ...loadSettings(), ...given };
  // Skill levels, when given, set the two rates by the game's formulas.
  if (settings.accountingLevel != null) settings.salesTax = fees.salesTaxFor(settings.accountingLevel);
  if (settings.brokerRelationsLevel != null) settings.brokerFee = fees.baseBrokerFee(settings.brokerRelationsLevel);
  const myFees = fees.loadFees(); // standings and exact per-station broker fees
  const warnings = [...notices];
  const net = (gross) => gross * (1 - settings.salesTax / 100);

  await ensureStatic({ onProgress });
  const uni = loadUniverse();
  const types = loadTypes();
  const home = uni.system(settings.start);
  if (!home) throw new Error(`Unknown start system "${settings.start}".`);

  onProgress({ stage: 'items', message: 'Reading your list' });
  const rows = parseInventory(text);
  if (!rows.length) throw new Error('Nothing to sell: paste at least one line like "Thruster Console<TAB>235".');
  const { items, unresolved } = await resolveItems(rows, types);
  for (const u of unresolved) warnings.push({ kind: 'unresolved', text: `"${u.name}" skipped: ${u.reason}.${u.suggestions.length ? ` Did you mean ${u.suggestions.join(' / ')}?` : ''}` });
  if (!items.length) throw new Error('None of the pasted names matched an item that can be sold on the market.');

  // Systems you may fly through: displayed security at or above the limit.
  const allow = (sys) => sys.dsec >= settings.minSec || sys.id === home.id;
  const homeSearch = uni.bfs(home.id, allow);
  const reach = homeSearch.dist;
  const searches = new Map([[home.id, homeSearch]]);
  const searchFrom = (id) => {
    if (!searches.has(id)) searches.set(id, uni.bfs(id, allow));
    return searches.get(id);
  };
  const idx = (id) => uni.systems.get(id).idx;
  const jumps = (a, b) => (a === b ? 0 : a === home.id ? reach[idx(b)] : b === home.id ? reach[idx(a)] : searchFrom(a).dist[idx(b)]);

  const excluded = new Set((settings.excludeRegions || []).map((r) => String(r).toLowerCase()));
  const regionIds = [...new Set(uni.list.filter((s) => reach[s.idx] !== -1 && s.stations.length).map((s) => s.regionId))].filter(
    (id) => !excluded.has(uni.regionName(id).toLowerCase()),
  );

  // Order books: every item in every reachable region.
  const [avgPrices] = await Promise.all([fetchAveragePrices()]);
  const buy = [];
  const sell = [];
  let done = 0;
  let staleBooks = 0;
  let failedBooks = 0;
  const total = regionIds.length * items.length;
  onProgress({ stage: 'market', message: `Fetching buy orders 0/${total}`, done: 0, total });
  await Promise.all(
    regionIds.flatMap((regionId) =>
      items.map(async (item) => {
        try {
          const { orders, stale } = await fetchOrders(regionId, item.typeId);
          if (stale) staleBooks++;
          for (const o of orders) (o.is_buy_order ? buy : sell).push(o);
        } catch {
          failedBooks++;
        }
        done++;
        if (done % 5 === 0 || done === total) onProgress({ stage: 'market', message: `Fetching buy orders ${done}/${total}`, done, total });
      }),
    ),
  );
  if (failedBooks) warnings.push({ kind: 'data', text: `${failedBooks} of ${total} market lookups failed; those regions are missing from this plan.` });
  if (staleBooks) warnings.push({ kind: 'data', text: `${staleBooks} market lookups used an older saved copy because ESI did not answer.` });

  onProgress({ stage: 'plan', message: 'Comparing stations' });
  const ctx = { uni, reach, includeStructures: settings.includeStructures, ranges: new RangeIndex(uni) };
  const points = buildSellPoints(buy, ctx);
  const ladders = buildLadders(items, buy, points, ctx);
  // Best price for each item anywhere reachable; offers far below it are
  // lowballs and the item is held back rather than sold into them.
  const bestAnywhere = new Map();
  for (const p of points) {
    for (const [typeId, ladder] of ladders.get(p.id)) {
      const cur = bestAnywhere.get(typeId);
      if (!cur || ladder[0].price > cur.price) bestAnywhere.set(typeId, { price: ladder[0].price, station: p.name, system: p.systemName, region: uni.regionName(p.regionId) });
    }
  }
  const floors = new Map([...bestAnywhere].map(([typeId, b]) => [typeId, b.price * (settings.holdBelowPct / 100)]));
  const candidates = searchCandidates({ points, items, ladders, homeId: home.id, jumps, returnTrip: settings.returnTrip, maxStops: settings.maxStops, floorPct: settings.floorPct, floors });
  // For checks from outside (see CLAUDE.md, "cross-check"): hands over what the
  // search worked from, so it can be compared against brute force.
  if (inspect) inspect({ points, items, ladders, floors, jumps, homeId: home.id, settings, candidates });

  const cargoM3 = items.reduce((s, i) => s + i.m3, 0);
  const estValue = items.reduce((s, i) => s + i.qty * (avgPrices.get(i.typeId) || 0), 0);
  const base = {
    id: new Date(started).toISOString().replace(/[:T]/g, '-').slice(0, 19),
    createdAt: new Date(started).toISOString(),
    settings,
    home: { systemId: home.id, name: home.name, region: uni.regionName(home.regionId), sec: home.dsec },
    items: [],
    unresolved,
    totals: { cargoM3: Number(cargoM3.toFixed(2)), estValue: round(estValue), itemKinds: items.length },
    options: [],
    summary: [],
    warnings,
  };

  if (!candidates.length) {
    warnings.push({ kind: 'empty', text: `No usable buy orders found in any station reachable from ${home.name} at security ${settings.minSec} or higher.` });
    return finish(base, started, save, text, meter);
  }

  // What each system would pay for the whole load at its best station. The
  // map draws these, so it is visible how wide the search was.
  const bySystem = new Map();
  for (const c of candidates) {
    if (c.points.length !== 1) continue;
    const p = c.points[0];
    const cur = bySystem.get(p.systemId);
    if (!cur || c.gross > cur.gross) bySystem.set(p.systemId, { systemId: p.systemId, system: p.systemName, region: uni.regionName(p.regionId), station: p.name, gross: c.gross, jumps: c.jumps });
  }
  base.market = [...bySystem.values()]
    .sort((a, b) => b.gross - a.gross)
    .slice(0, 200)
    .map((m) => ({ systemId: m.systemId, system: m.system, region: m.region, station: m.station, net: round(net(m.gross)), jumps: m.jumps }));

  // Which plans to show: the efficient ones (more ISK for more jumps), the
  // best single station in the home region as the baseline, at most six.
  let pct = 2;
  let front = paretoFront(candidates, pct);
  for (const next of [3, 5, 8, 12, 18, 25, 35, 50]) {
    if (front.length <= 6) break;
    pct = next;
    front = paretoFront(candidates, pct);
  }
  const maxGross = Math.max(...candidates.map((c) => c.gross));
  const top = candidates.filter((c) => c.gross === maxGross).sort((a, b) => a.jumps - b.jumps || a.points.length - b.points.length)[0];
  // "Stay local": the closest station in the home region that pays within
  // 2% of the best one there.
  const locals = candidates.filter((c) => c.points.length === 1 && c.points[0].regionId === home.regionId);
  const maxLocal = Math.max(0, ...locals.map((c) => c.gross));
  const local = locals.filter((c) => c.gross >= maxLocal * 0.98).sort((a, b) => a.jumps - b.jumps || b.gross - a.gross)[0];
  const chosen = front.slice();
  const sameCombo = (a, b) => a.points.length === b.points.length && a.points.every((p) => b.points.some((q) => q.id === p.id));
  for (const extra of [local, top]) if (extra && !chosen.some((c) => sameCombo(c, extra))) chosen.push(extra);

  const stepPath = (a, b) => (a === b ? [a] : uni.pathFrom(searchFrom(a), b));
  const buildRoute = (stops) => {
    const steps = [{ systemId: home.id, stops: [] }];
    let at = home.id;
    for (const st of stops) {
      const p = stepPath(at, st.systemId) || [at];
      for (const id of p.slice(1)) steps.push({ systemId: id, stops: [] });
      steps[steps.length - 1].stops.push(st.id);
      at = st.systemId;
    }
    const lastLoaded = steps.length - 1;
    if (settings.returnTrip) for (const id of (stepPath(at, home.id) || [at]).slice(1)) steps.push({ systemId: id, stops: [] });
    steps.forEach((s, i) => (s.loaded = i <= lastLoaded));
    return steps;
  };

  const options = chosen.map((c) => {
    const detail = evalCombo(c.points, items, ladders, settings.floorPct, true, floors);
    const stops = c.points.map((p) => ({
      stationId: p.id,
      station: p.name,
      systemId: p.systemId,
      system: p.systemName,
      region: uni.regionName(p.regionId),
      sec: uni.systems.get(p.systemId).dsec,
      isStructure: !!p.isStructure,
      brokerFee: fees.brokerFeeAt(p, settings.brokerFee, myFees, uni), // what listing a sell order costs you here
      sales: [],
      gross: 0,
    }));
    const stopById = new Map(stops.map((s) => [s.stationId, s]));
    const unsold = [];
    const itemNet = new Map();
    for (const res of detail.perItem) {
      const item = items.find((i) => i.typeId === res.typeId);
      const byStop = new Map();
      for (const f of res.fills) {
        if (!byStop.has(f.pointId)) byStop.set(f.pointId, { qty: 0, gross: 0, low: Infinity, high: 0, orders: 0 });
        const e = byStop.get(f.pointId);
        e.qty += f.qty;
        e.gross += f.qty * f.price;
        e.low = Math.min(e.low, f.price);
        e.high = Math.max(e.high, f.price);
        e.orders++;
      }
      for (const [pointId, e] of byStop) {
        const stop = stopById.get(pointId);
        stop.sales.push({ typeId: item.typeId, name: item.name, qty: e.qty, gross: round(e.gross), net: round(net(e.gross)), avgPrice: Number((e.gross / e.qty).toFixed(2)), lowPrice: e.low, highPrice: e.high, orders: e.orders });
        stop.gross += e.gross;
      }
      itemNet.set(item.typeId, { sold: res.sold, gross: res.gross });
      if (res.sold < item.qty) {
        let reason = 'Buy orders ran out before the whole stack was sold';
        if (!res.sold) {
          const offers = c.points.map((p) => ladders.get(p.id).get(item.typeId)).filter(Boolean).map((l) => l[0].price);
          const bestHere = offers.length ? Math.max(...offers) : 0;
          const b = bestAnywhere.get(item.typeId);
          reason = bestHere && b ? `Buyers here offer ${Math.round(bestHere).toLocaleString('en-US')}, a lowball next to the ${Math.round(b.price).toLocaleString('en-US')} paid in ${b.system}: keep it` : 'Nobody is buying this here';
        }
        unsold.push({ typeId: item.typeId, name: item.name, qty: item.qty - res.sold, reason });
      }
    }
    for (const s of stops) {
      s.sales.sort((a, b) => b.net - a.net);
      s.net = round(net(s.gross));
      s.gross = round(s.gross);
    }
    const route = buildRoute(c.points);
    const legs = legsOf(route, c.points, home.name, settings.returnTrip);
    return { combo: c, stops, unsold, itemNet, route, legs, gross: detail.gross, iskNet: round(net(detail.gross)), iskGross: round(detail.gross), jumps: route.length - 1 };
  });

  // Risk: gank history for every system on a loaded leg, then each route.
  const cargoValue = Math.max(estValue, maxGross);
  const live = await risk.fetchLive();
  const intel = risk.loadIntel();
  const digests = new Map();
  const needDigests = async (ids) => {
    const missing = [...new Set(ids)].filter((id) => !digests.has(id));
    if (!missing.length) return;
    const got = await risk.getDigests(missing, { uni, types }, onProgress);
    for (const [id, d] of got) digests.set(id, d);
  };
  await needDigests(options.flatMap((o) => o.route.filter((s) => s.loaded).map((s) => s.systemId)));
  const missingDigests = [...digests.values()].filter((d) => !d).length;
  if (missingDigests) warnings.push({ kind: 'data', text: `zKillboard did not answer for ${missingDigests} systems; their risk is unknown, not zero.` });

  const scoreSteps = (steps, exposure) => {
    const seen = new Map();
    steps.forEach((s, i) => {
      if (!s.loaded) return;
      const neighbors = [steps[i - 1], steps[i + 1]].filter(Boolean).map((n) => n.systemId);
      const prior = seen.get(s.systemId);
      if (prior) prior.neighbors.push(...neighbors);
      else seen.set(s.systemId, { neighbors });
    });
    const results = new Map();
    for (const [id, v] of seen) results.set(id, risk.scoreSystem(uni.systems.get(id), digests.get(id), exposure, v.neighbors, live, intel));
    return results;
  };
  const describeSteps = (steps, results) =>
    steps.map((s) => {
      const sys = uni.systems.get(s.systemId);
      const r = s.loaded ? results.get(s.systemId) : null;
      return {
        systemId: sys.id,
        name: sys.name,
        sec: sys.dsec,
        region: uni.regionName(sys.regionId),
        loaded: s.loaded,
        stops: s.stops,
        risk: r ? { level: r.level, score: r.score, ganks: r.ganks, ganksPerDay: r.ganksPerDay, reasons: r.reasons, known: r.known } : null,
      };
    });

  for (const o of options) {
    const minSec = Math.min(...o.route.map((s) => uni.systems.get(s.systemId).dsec));
    const shipArgs = { cargoM3, cargoValue, minSec, types, prices: avgPrices, budget: settings.shipBudget, overrideEhp: settings.shipEhp };
    const firstPick = risk.adviseShip({ ...shipArgs, routeRisk: 'low' });
    const shipRow = firstPick.ships.find((s) => s.key === firstPick.recommended);
    const exposure = { cargoValue, shipValue: (shipRow && shipRow.hullPrice) || 0 };
    const results = scoreSteps(o.route, exposure);
    const routeRisk = risk.scoreRoute([...results.values()]);
    o.minSec = minSec;
    o.risk = routeRisk;
    o.ship = risk.adviseShip({ ...shipArgs, routeRisk: routeRisk.level });
    o.routeOut = describeSteps(o.route, results);

    // A detour around the high-risk systems, when one exists.
    const avoid = new Set([...results.values()].filter((r) => r.level === 'high').map((r) => r.systemId));
    for (const s of o.route) if (s.stops.length || s.systemId === home.id) avoid.delete(s.systemId);
    if (avoid.size) {
      const allowSafe = (sys) => allow(sys) && !avoid.has(sys.id);
      const steps = [{ systemId: home.id, stops: [] }];
      let at = home.id;
      let ok = true;
      for (const p of o.combo.points) {
        const leg = at === p.systemId ? [at] : uni.route(at, p.systemId, allowSafe);
        if (!leg) {
          ok = false;
          break;
        }
        for (const id of leg.slice(1)) steps.push({ systemId: id, stops: [] });
        steps[steps.length - 1].stops.push(p.id);
        at = p.systemId;
      }
      const names = [...avoid].map((id) => uni.systems.get(id).name);
      if (!ok) {
        o.detour = { possible: false, avoids: names, text: `No way around ${names.join(', ')} without dropping below security ${settings.minSec}.` };
      } else {
        const lastLoaded = steps.length - 1;
        if (settings.returnTrip) for (const id of (stepPath(at, home.id) || [at]).slice(1)) steps.push({ systemId: id, stops: [] });
        steps.forEach((s, i) => (s.loaded = i <= lastLoaded));
        await needDigests(steps.filter((s) => s.loaded).map((s) => s.systemId));
        const altResults = scoreSteps(steps, exposure);
        const altRisk = risk.scoreRoute([...altResults.values()]);
        o.detour = {
          possible: true,
          avoids: names,
          jumps: steps.length - 1,
          extraJumps: steps.length - 1 - o.jumps,
          risk: altRisk,
          safer: altRisk.score < routeRisk.score - 0.05,
          route: describeSteps(steps, altResults),
        };
      }
    }
  }

  // Price history for the regions actually visited: is each item better
  // sold instantly or listed as a sell order, and is today's price normal?
  const histKeys = new Map();
  for (const o of options) for (const s of o.stops) for (const i of items) histKeys.set(`${uni.systems.get(s.systemId).regionId}|${i.typeId}`, null);
  let hDone = 0;
  onProgress({ stage: 'history', message: `Checking price history 0/${histKeys.size}`, done: 0, total: histKeys.size });
  await Promise.all(
    [...histKeys.keys()].map(async (key) => {
      const [regionId, typeId] = key.split('|').map(Number);
      histKeys.set(key, summarizeHistory(await fetchHistory(regionId, typeId)));
      hDone++;
      if (hDone % 10 === 0 || hDone === histKeys.size) onProgress({ stage: 'history', message: `Checking price history ${hDone}/${histKeys.size}`, done: hDone, total: histKeys.size });
    }),
  );
  const sellAt = new Map(); // "type|location" -> lowest sell price
  const sellIn = new Map(); // "type|system" -> lowest sell price
  for (const o of sell) {
    if (o.volume_remain <= 0) continue;
    const a = `${o.type_id}|${o.location_id}`;
    const b = `${o.type_id}|${o.system_id}`;
    if (!sellAt.has(a) || o.price < sellAt.get(a)) sellAt.set(a, o.price);
    if (!sellIn.has(b) || o.price < sellIn.get(b)) sellIn.set(b, o.price);
  }
  for (const o of options) {
    o.advice = items.map((item) => {
      const got = o.itemNet.get(item.typeId) || { sold: 0, gross: 0 };
      const instantNet = net(got.gross);
      let best = null;
      for (const s of o.stops) {
        // A listing price is only believable if the item really trades in
        // this region. One lone sell order far above the 30-day average is
        // someone's wishful thinking, so the average is used instead.
        const hist = histKeys.get(`${uni.systems.get(s.systemId).regionId}|${item.typeId}`);
        if (!hist || hist.avgDailyVolume <= 0 || hist.avgPrice <= 0) continue;
        const exact = sellAt.get(`${item.typeId}|${s.stationId}`);
        const lowest = exact != null ? exact : sellIn.get(`${item.typeId}|${s.systemId}`);
        const credible = lowest != null && lowest <= hist.avgPrice * 1.3;
        const price = credible ? lowest : hist.avgPrice;
        // A sell order pays sales tax plus your broker fee at this station.
        const listNet = item.qty * price * (1 - (settings.salesTax + s.brokerFee.pct) / 100);
        if (!best || listNet > best.listNet) best = { station: s.station, system: s.system, sellPrice: Number(price.toFixed(2)), basis: credible ? 'lowest sell order there' : '30-day average price', listNet, hist, brokerFee: s.brokerFee };
      }
      const row = { typeId: item.typeId, name: item.name, qty: item.qty, instantNet: round(instantNet), action: got.sold ? 'instant' : 'hold', notes: [] };
      if (got.sold) {
        const firstStop = o.stops.find((s) => s.sales.some((x) => x.typeId === item.typeId));
        const hist = histKeys.get(`${uni.systems.get(firstStop.systemId).regionId}|${item.typeId}`);
        const avg = got.gross / got.sold;
        if (hist && hist.avgPrice > 0) {
          const ratio = avg / hist.avgPrice;
          row.vsMonthAvg = Number(ratio.toFixed(2));
          if (ratio >= 1.5) row.notes.push(`Buyers are paying ${Math.round((ratio - 1) * 100)}% above the 30-day average: a spike, good moment to sell`);
          else if (ratio <= 0.6) row.notes.push(`Buyers are paying ${Math.round((1 - ratio) * 100)}% below the 30-day average: consider waiting`);
        }
      }
      if (best) {
        const gain = best.listNet - instantNet;
        const dailyVol = best.hist.avgDailyVolume;
        const days = dailyVol > 0 ? item.qty / dailyVol : Infinity;
        row.list = {
          station: best.station,
          system: best.system,
          sellPrice: best.sellPrice,
          basis: best.basis,
          brokerFeePct: best.brokerFee.pct,
          brokerFeeSource: best.brokerFee.source,
          listNet: round(best.listNet),
          gain: round(gain),
          gainPct: instantNet > 0 ? Number(((gain / instantNet) * 100).toFixed(1)) : null,
          dailyVolume: Number(dailyVol.toFixed(1)),
          daysOfVolume: Number.isFinite(days) ? Number(days.toFixed(1)) : null,
          speed: days <= 1 ? 'fast' : days <= 7 ? 'days' : days <= 30 ? 'weeks' : 'slow',
        };
        const worth = gain >= settings.listMinGainIsk && (instantNet <= 0 || (gain / instantNet) * 100 >= settings.listMinGainPct);
        if (worth) {
          row.action = 'list';
          const wait = { fast: 'should sell within a day', days: 'expect a few days', weeks: 'expect weeks', slow: 'rarely traded, could sit for a long time' }[row.list.speed];
          row.notes.push(`Buyers pay well under the going rate: a sell order in ${best.system} at about ${Math.round(best.sellPrice).toLocaleString('en-US')} (${best.basis}) would bring ${risk.fmtIsk(gain)} more after ${settings.salesTax}% tax and your ${best.brokerFee.pct}% broker fee there (${wait})`);
        }
        // Otherwise the gap between buyers and sellers is small: selling
        // instantly is the default and needs no note.
      }
      return row;
    });
    o.listGain = o.advice.filter((a) => a.action === 'list').reduce((s, a) => s + a.list.gain, 0);
  }

  // Rank, tag and pick a recommendation.
  const baseline = local ? options.find((o) => sameCombo(o.combo, local)) : null;
  for (const o of options) {
    o.gainVsLocal = baseline ? o.iskNet - baseline.iskNet : null;
    o.extraJumps = baseline ? o.jumps - baseline.jumps : null;
    o.iskPerExtraJump = baseline && o.extraJumps > 0 ? round(o.gainVsLocal / o.extraJumps) : null;
    o.tags = [];
  }
  options.sort((a, b) => b.iskNet - a.iskNet || a.jumps - b.jumps);
  options[0].tags.push('Most ISK');
  if (baseline) baseline.tags.push('Stay local');
  const closest = options.slice().sort((a, b) => a.jumps - b.jumps || b.iskNet - a.iskNet)[0];
  if (closest && closest !== baseline && closest !== options[0]) closest.tags.push('Fewest jumps');
  // Walk up from the shortest plan; move to a longer one only when every
  // extra jump earns at least the configured amount and it is not high risk.
  const ladder = options.slice().sort((a, b) => a.jumps - b.jumps || b.iskNet - a.iskNet);
  let rec = ladder[0];
  for (const o of ladder.slice(1)) {
    const dj = o.jumps - rec.jumps;
    const dIsk = o.iskNet - rec.iskNet;
    if (dIsk <= 0) continue;
    if (o.risk.level === 'high' && rec.risk.level !== 'high') continue;
    if (dj === 0 || dIsk / dj >= settings.iskPerJump) rec = o;
  }
  rec.tags.unshift('Recommended');
  rec.recommended = true;
  rec.recommendedWhy =
    rec === ladder[0] && ladder.length > 1
      ? `Longer trips earn less than ${risk.fmtIsk(settings.iskPerJump)} per extra jump, or run through high-risk systems.`
      : `Each extra jump beyond the shorter plans earns at least ${risk.fmtIsk(settings.iskPerJump)}, and the route is ${rec.risk.level} risk.`;

  base.options = options.map((o, i) => ({
    n: i + 1,
    tags: o.tags,
    recommended: !!o.recommended,
    recommendedWhy: o.recommendedWhy || null,
    stations: o.stops.length,
    iskNet: o.iskNet,
    iskGross: o.iskGross,
    jumps: o.jumps,
    minSec: o.minSec,
    gainVsLocal: o.gainVsLocal,
    extraJumps: o.extraJumps,
    iskPerExtraJump: o.iskPerExtraJump,
    listGain: round(o.listGain),
    risk: o.risk,
    ship: o.ship,
    stops: o.stops,
    unsold: o.unsold,
    advice: o.advice,
    legs: o.legs,
    route: o.routeOut,
    detour: o.detour || null,
  }));
  base.summary = base.options.map((o) => ({ option: o.n, stations: o.stations, isk_net: o.iskNet, jumps: o.jumps, min_sec: o.minSec, risk: o.risk.level, tags: o.tags }));

  // Per-item overview: the best price anywhere, and what staying home pays.
  base.items = items.map((item) => {
    const best = bestAnywhere.get(item.typeId) || null;
    let localBest = null;
    for (const p of points) {
      const ladder = ladders.get(p.id).get(item.typeId);
      if (!ladder) continue;
      if (p.regionId === home.regionId && (!localBest || ladder[0].price > localBest.price)) localBest = { price: ladder[0].price, station: p.name, system: p.systemName };
    }
    const row = { typeId: item.typeId, name: item.name, qty: item.qty, m3: Number(item.m3.toFixed(2)), avgPrice: avgPrices.get(item.typeId) || null, best, localBest };
    if (!settings.includeStructures) {
      const better = buy.filter(
        (o) => o.type_id === item.typeId && o.range === 'station' && isStructureId(o.location_id) && o.price > (best ? best.price : 0) && Math.min(o.min_volume || 1, o.volume_remain) <= item.qty && uni.systems.has(o.system_id) && reach[idx(o.system_id)] !== -1,
      );
      if (better.length) {
        const topOrder = better.sort((a, b) => b.price - a.price)[0];
        row.structureOnly = { orders: better.length, bestPrice: topOrder.price, system: uni.systems.get(topOrder.system_id).name };
      }
    }
    if (!best) warnings.push({ kind: 'nobuyers', text: `${item.name}: no buy orders anywhere you can reach.` });
    return row;
  });
  const structureItems = base.items.filter((i) => i.structureOnly);
  if (structureItems.length) warnings.push({ kind: 'structures', text: `${structureItems.length} item(s) have higher buy orders inside player-owned structures (not counted). Turn on "Include player structures" to see them; docking access cannot be checked from outside the game.` });
  const thin = base.options[0] ? base.options[0].unsold : [];
  for (const u of thin) warnings.push({ kind: 'thin', text: `${u.name}: ${u.qty.toLocaleString('en-US')} units left unsold in the top plan. ${u.reason}.` });

  base.stats = { regions: regionIds.length, orderBooks: total, buyOrders: buy.length, sellPoints: points.length, systems: bySystem.size, candidates: candidates.length };
  return finish(base, started, save, text, meter);
}

function finish(result, started, save, text, meter) {
  result.tookMs = Date.now() - started;
  const before = (meter && meter.stats) || { network: 0, cached: 0, stale: 0, errors: 0 };
  const waitedMs = meter ? Math.round(meter.waitWallMs) : 0;
  result.http = {
    network: http.stats.network - before.network,
    cached: http.stats.cached - before.cached,
    stale: http.stats.stale - before.stale,
    errors: http.stats.errors - before.errors,
    budgetWaitMs: waitedMs,
    budgets: http.rateStatus(),
  };
  if (waitedMs >= 2000) result.warnings.push({ kind: 'budget', text: `Paused about ${Math.round(waitedMs / 1000)} seconds to stay inside ESI's request budget. Nothing was skipped.` });
  if (save) {
    const dir = path.join(dirs.runs, result.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'input.txt'), text);
    writeJson(path.join(dir, 'plan.json'), result);
    // The short summary and the standalone HTML report (planner/report.js).
    const { reportHtml, summaryOf } = require('./report');
    writeJson(path.join(dir, 'summary.json'), summaryOf(result));
    try {
      fs.writeFileSync(path.join(dir, 'report.html'), reportHtml(result));
    } catch (err) {
      result.warnings.push({ kind: 'report', text: `The HTML report could not be written: ${err.message}` });
    }
    result.dir = dir;
  }
  return result;
}

function listRuns() {
  let names = [];
  try {
    names = fs.readdirSync(dirs.runs, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .map((id) => {
      const p = readJson(path.join(dirs.runs, id, 'plan.json'), null);
      if (!p) return null;
      const rec = (p.options || []).find((o) => o.recommended) || (p.options || [])[0];
      return { id, createdAt: p.createdAt, start: p.home && p.home.name, items: p.totals ? p.totals.itemKinds : 0, bestNet: rec ? rec.iskNet : 0, hasReview: fs.existsSync(path.join(dirs.runs, id, 'review.md')) };
    })
    .filter(Boolean);
}

function loadRun(id) {
  const dir = path.join(dirs.runs, path.basename(id));
  const p = readJson(path.join(dir, 'plan.json'), null);
  if (!p) return null;
  let review = null;
  try {
    review = fs.readFileSync(path.join(dir, 'review.md'), 'utf8');
  } catch {
    /* no review yet */
  }
  let input = '';
  try {
    input = fs.readFileSync(path.join(dir, 'input.txt'), 'utf8');
  } catch {
    /* older run */
  }
  return { ...p, dir, review, input };
}

module.exports = { DEFAULTS, plan, loadSettings, saveSettings, listRuns, loadRun, resolveItems, suggestNames };
