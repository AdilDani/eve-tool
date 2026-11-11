// Where can each item be sold, for how much, and which set of stations earns
// the most? Pure functions over order data and the map: no network here.

const isStructureId = (id) => id >= 1e12; // player-owned structures

// Jump distances outward from a buyer's system, over the whole map with no
// security filter: an order's range counts gates, whatever their security.
class RangeIndex {
  constructor(uni) {
    this.uni = uni;
    this.memo = new Map();
  }
  dist(systemId) {
    let d = this.memo.get(systemId);
    if (!d) {
      d = this.uni.bfs(systemId, null, 40).dist;
      this.memo.set(systemId, d);
    }
    return d;
  }
}

// Can a buy order be filled by someone docked at `point`?
// station      -> only at the buyer's own station
// solarsystem  -> any station in the buyer's system
// N (jumps)    -> any station within N jumps of the buyer's system
// region       -> any station in the region
// Orders never match across regions.
function eligible(order, point, uni, ranges) {
  if (point.regionId !== order.region_id) return false;
  switch (order.range) {
    case 'station':
      return point.id === order.location_id;
    case 'solarsystem':
      return point.systemId === order.system_id;
    case 'region':
      return true;
    default: {
      const n = Number(order.range);
      if (!Number.isFinite(n)) return point.id === order.location_id;
      const sys = uni.systems.get(point.systemId);
      const d = ranges.dist(order.system_id)[sys.idx];
      return d !== -1 && d <= n;
    }
  }
}

// Every place worth flying to: stations that host a buy order, plus, for
// orders with a range, the in-range station closest to home.
// ctx = { uni, reach (Int32Array of jumps from home, -1 = not allowed),
//         includeStructures }
function buildSellPoints(buyOrders, ctx) {
  const { uni, reach, includeStructures } = ctx;
  const ranges = ctx.ranges || new RangeIndex(uni);
  const points = new Map();
  const hostCount = new Map();
  const reachOf = (sys) => reach[sys.idx];

  const add = (station, sys) => {
    if (!points.has(station.id)) points.set(station.id, { ...station, systemName: sys.name, distHome: reachOf(sys) });
  };

  for (const o of buyOrders) {
    const sys = uni.systems.get(o.system_id);
    if (!sys) continue;
    const st = uni.stations.get(o.location_id);
    if (st) {
      hostCount.set(st.id, (hostCount.get(st.id) || 0) + 1);
      if (reachOf(sys) !== -1) add(st, sys);
    } else if (includeStructures && isStructureId(o.location_id) && reachOf(sys) !== -1) {
      add({ id: o.location_id, systemId: sys.id, regionId: sys.regionId, name: `Player structure in ${sys.name}`, isStructure: true }, sys);
    }
  }

  const defaultStation = (sys) =>
    sys.stations.slice().sort((a, b) => (hostCount.get(b.id) || 0) - (hostCount.get(a.id) || 0) || a.id - b.id)[0];

  const byRegion = new Map();
  for (const sys of uni.list) {
    if (!sys.stations.length || reachOf(sys) === -1) continue;
    if (!byRegion.has(sys.regionId)) byRegion.set(sys.regionId, []);
    byRegion.get(sys.regionId).push(sys);
  }

  const nearestMemo = new Map();
  for (const o of buyOrders) {
    if (o.range === 'station') continue;
    const key = `${o.system_id}|${o.range}|${o.region_id}`;
    if (nearestMemo.has(key)) continue;
    nearestMemo.set(key, true);
    const candidates = byRegion.get(o.region_id) || [];
    let best = null;
    for (const sys of candidates) {
      if (o.range === 'solarsystem' && sys.id !== o.system_id) continue;
      if (o.range !== 'region' && o.range !== 'solarsystem') {
        const d = ranges.dist(o.system_id)[sys.idx];
        if (d === -1 || d > Number(o.range)) continue;
      }
      if (!best || reachOf(sys) < reachOf(best)) best = sys;
    }
    if (best) add(defaultStation(best), best);
  }
  return [...points.values()];
}

// For every sell point and item: the buy orders that can be filled there,
// best price first. Orders whose minimum volume exceeds the whole stack can
// never be filled and are dropped (that is also how the usual "huge price,
// huge minimum" scam orders disappear).
function buildLadders(items, buyOrders, points, ctx) {
  const { uni } = ctx;
  const ranges = ctx.ranges || new RangeIndex(uni);
  const qtyOf = new Map(items.map((i) => [i.typeId, i.qty]));
  const byTypeRegion = new Map();
  for (const o of buyOrders) {
    const qty = qtyOf.get(o.type_id);
    if (!qty || o.price <= 0 || o.volume_remain <= 0) continue;
    if (Math.min(o.min_volume || 1, o.volume_remain) > qty) continue;
    const key = `${o.type_id}|${o.region_id}`;
    if (!byTypeRegion.has(key)) byTypeRegion.set(key, []);
    byTypeRegion.get(key).push(o);
  }
  for (const list of byTypeRegion.values()) list.sort((a, b) => b.price - a.price || a.order_id - b.order_id);

  const ladders = new Map();
  for (const p of points) {
    const perType = new Map();
    for (const item of items) {
      const list = byTypeRegion.get(`${item.typeId}|${p.regionId}`);
      if (!list) continue;
      const ladder = [];
      let volume = 0;
      for (const o of list) {
        if (!eligible(o, p, uni, ranges)) continue;
        ladder.push(o);
        volume += o.volume_remain;
        if (volume >= item.qty * 3 && ladder.length >= 5) break; // deeper orders can never be reached
      }
      if (ladder.length) perType.set(item.typeId, ladder);
    }
    ladders.set(p.id, perType);
  }
  return ladders;
}

// Sell `qty` units down a price ladder. Stops at orders priced below
// `floorPct` percent of the ladder's best price, or below `absFloor` (a
// fraction of the best price anywhere): those are lowball orders and holding
// the units is better than feeding them.
function fill(ladder, qty, floorPct = 50, absFloor = 0) {
  const fills = [];
  let remain = qty;
  let gross = 0;
  if (!ladder || !ladder.length) return { sold: 0, gross: 0, fills };
  const floor = Math.max(ladder[0].price * (floorPct / 100), absFloor);
  for (const o of ladder) {
    if (remain <= 0) break;
    if (o.price < floor) break;
    const take = Math.min(remain, o.volume_remain);
    if (take < Math.min(o.min_volume || 1, o.volume_remain)) continue;
    fills.push({ orderId: o.order_id, price: o.price, qty: take, pointId: o._pointId });
    gross += take * o.price;
    remain -= take;
  }
  return { sold: qty - remain, gross, fills };
}

// Best sale of every item across a set of stations visited on one trip.
function evalCombo(combo, items, ladders, floorPct, detailed = false, floors = null) {
  let gross = 0;
  const perItem = [];
  for (const item of items) {
    let ladder;
    if (combo.length === 1) {
      ladder = ladders.get(combo[0].id).get(item.typeId);
      if (detailed && ladder) ladder = ladder.map((o) => ({ ...o, _pointId: combo[0].id }));
    } else {
      const seen = new Set();
      ladder = [];
      for (const p of combo) {
        for (const o of ladders.get(p.id).get(item.typeId) || []) {
          if (seen.has(o.order_id)) continue;
          seen.add(o.order_id);
          ladder.push(detailed ? { ...o, _pointId: p.id } : o);
        }
      }
      ladder.sort((a, b) => b.price - a.price || a.order_id - b.order_id);
    }
    const res = fill(ladder, item.qty, floorPct, floors ? floors.get(item.typeId) || 0 : 0);
    gross += res.gross;
    if (detailed) perItem.push({ typeId: item.typeId, ...res });
  }
  return detailed ? { gross, perItem } : gross;
}

// Shortest round through the stops, trying every visiting order.
// jumps(a, b) returns the jump count between two system IDs (-1 = no route).
function bestTour(combo, homeId, jumps, returnTrip) {
  const perms = combo.length === 1 ? [[0]] : combo.length === 2 ? [[0, 1], [1, 0]] : [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  let best = null;
  for (const perm of perms) {
    let total = 0;
    let at = homeId;
    let ok = true;
    for (const i of perm) {
      const d = jumps(at, combo[i].systemId);
      if (d < 0) {
        ok = false;
        break;
      }
      total += d;
      at = combo[i].systemId;
    }
    if (!ok) continue;
    const loaded = total; // jumps flown with cargo: up to the last stop
    if (returnTrip) {
      const d = jumps(at, homeId);
      if (d < 0) continue;
      total += d;
    }
    // Fewest jumps wins; on a tie, the order that empties the hold sooner.
    if (!best || total < best.jumps || (total === best.jumps && loaded < best.loaded)) best = { jumps: total, loaded, order: perm.map((i) => combo[i]) };
  }
  return best;
}

// Jumps for each leg of a trip: home to the first stop, stop to stop, and
// the way back. `route` is the list of steps, each with the station IDs sold
// at there; `stops` are the stations in visiting order.
function legsOf(route, stops, homeName, returnTrip) {
  const legs = [];
  let at = 0;
  let from = homeName;
  for (const st of stops) {
    const idx = route.findIndex((s, i) => i >= at && s.stops.includes(st.id));
    if (idx === -1) continue;
    legs.push({ from, to: st.systemName, jumps: idx - at, loaded: true });
    at = idx;
    from = st.systemName;
  }
  const back = route.length - 1 - at;
  if (returnTrip && back > 0) legs.push({ from, to: homeName, jumps: back, loaded: false });
  return legs;
}

// Values a set of up to three stations fast: every item sold down the merged
// price ladders of those stations. Same rules as fill() and evalCombo() (they
// are checked against each other in the tests), but written without
// allocations, because the search below calls it a very large number of times.
// Stations are given as indexes into `points`; pass -1 for "no station".
function makeValuer(points, items, ladders, floorPct = 50, floors = null) {
  const lad = points.map((p) => items.map((it) => ladders.get(p.id).get(it.typeId) || null));
  const absFloor = items.map((it) => (floors ? floors.get(it.typeId) || 0 : 0));
  const K = items.length;
  return function value(a, b, c) {
    let total = 0;
    for (let k = 0; k < K; k++) {
      const A = lad[a][k];
      const B = b >= 0 ? lad[b][k] : null;
      const C = c >= 0 ? lad[c][k] : null;
      if (!A && !B && !C) continue;
      let i = 0;
      let j = 0;
      let l = 0;
      let remain = items[k].qty;
      let floor = -1;
      let lastId = -1;
      for (;;) {
        // The best remaining order across the three ladders. Each ladder is
        // sorted by price then order ID, so an order shared by two stations
        // comes up twice in a row and is skipped the second time.
        let o = null;
        let from = 0;
        if (A && i < A.length) {
          o = A[i];
          from = 1;
        }
        if (B && j < B.length) {
          const x = B[j];
          if (!o || x.price > o.price || (x.price === o.price && x.order_id < o.order_id)) {
            o = x;
            from = 2;
          }
        }
        if (C && l < C.length) {
          const x = C[l];
          if (!o || x.price > o.price || (x.price === o.price && x.order_id < o.order_id)) {
            o = x;
            from = 3;
          }
        }
        if (!o) break;
        if (from === 1) i++;
        else if (from === 2) j++;
        else l++;
        if (o.order_id === lastId) continue;
        lastId = o.order_id;
        if (floor < 0) floor = Math.max(o.price * (floorPct / 100), absFloor[k]);
        if (o.price < floor) break;
        const take = remain < o.volume_remain ? remain : o.volume_remain;
        const min = o.min_volume || 1;
        if (take < (min < o.volume_remain ? min : o.volume_remain)) continue;
        total += take * o.price;
        remain -= take;
        if (remain <= 0) break;
      }
    }
    return total;
  };
}

// When a paste is so large that every station cannot be combined with every
// other, keep the ones most likely to matter: the best payers overall, and
// for every item the best station at each distance from home.
function shortlist(live, top, limit) {
  const keep = new Set();
  const byGross = live.map((s, i) => i).sort((a, b) => live[b].gross - live[a].gross);
  for (const i of byGross.slice(0, Math.floor(limit / 4))) keep.add(i);
  const byDist = live.map((s, i) => i).sort((a, b) => live[a].out - live[b].out || live[b].gross - live[a].gross);
  let best = -1;
  for (const i of byDist) {
    if (live[i].gross > best) {
      keep.add(i);
      best = live[i].gross;
    }
  }
  for (let k = 0; k < top[0].length && keep.size < limit; k++) {
    let bestK = 0;
    for (const i of byDist) {
      if (top[i][k] > bestK) {
        keep.add(i);
        bestK = top[i][k];
      }
    }
  }
  for (const i of byGross) {
    if (keep.size >= limit) break;
    keep.add(i);
  }
  return [...keep].slice(0, limit).sort((a, b) => a - b);
}

// All sensible plans. Every station that could buy something is tried alone,
// in every pair and in every triple. A combination is only valued in full
// when it could still beat the best plan already known for that many jumps
// (its ceiling is every item sold entirely at the best top price among its
// stations), which is what keeps this quick without skipping anything.
// Returns candidates [{ points (in visiting order), gross, jumps }]: every
// single station, plus each combination that beat everything shorter.
function searchCandidates({ points, items, ladders, homeId, jumps, returnTrip = true, maxStops = 3, floorPct = 50, floors = null, maxPool = 260 }) {
  const value = makeValuer(points, items, ladders, floorPct, floors);
  const live = [];
  points.forEach((p, i) => {
    const gross = value(i, -1, -1);
    if (gross <= 0) return;
    const out = jumps(homeId, p.systemId);
    const back = returnTrip ? jumps(p.systemId, homeId) : 0;
    if (out < 0 || back < 0) return;
    live.push({ i, p, gross, out, jumps: out + back });
  });
  const found = live.map((s) => ({ points: [s.p], gross: s.gross, jumps: s.jumps }));
  if (maxStops < 2 || live.length < 2) return found;

  // What each station would pay for each item at its best price: the ceiling
  // used to rule combinations out without valuing them.
  const K = items.length;
  const topOf = (s) => items.map((it) => {
    const l = ladders.get(s.p.id).get(it.typeId);
    return l ? l[0].price * it.qty : 0;
  });
  let pool = live;
  let top = live.map(topOf);
  if (live.length > maxPool) {
    const chosen = shortlist(live, top, maxPool);
    pool = chosen.map((i) => live[i]);
    top = chosen.map((i) => top[i]);
  }
  const n = pool.length;

  // Jumps between every two stations of the pool, looked up once.
  const sysIds = [...new Set(pool.map((s) => s.p.systemId))];
  const sysAt = new Map(sysIds.map((id, i) => [id, i]));
  const M = sysIds.length;
  const D = new Int32Array(M * M);
  for (let a = 0; a < M; a++) for (let b = 0; b < M; b++) D[a * M + b] = a === b ? 0 : jumps(sysIds[a], sysIds[b]);
  const S = pool.map((s) => sysAt.get(s.p.systemId));
  const H = pool.map((s) => s.out);

  // best[j] = most ISK any plan found so far earns within j jumps.
  let far = 0;
  for (const h of H) if (h > far) far = h;
  let wide = 0;
  for (let i = 0; i < D.length; i++) if (D[i] > wide) wide = D[i];
  const best = new Float64Array(far * 2 + wide * 2 + 4);
  const record = (gross, j) => {
    for (let x = j; x < best.length && best[x] < gross; x++) best[x] = gross;
  };
  for (const s of live) record(s.gross, s.jumps);
  const EDGE = 1.001; // an extra stop must add at least 0.1% over anything as short
  const keep = (combo, gross) => {
    const tour = bestTour(combo, homeId, jumps, returnTrip);
    if (!tour) return;
    found.push({ points: tour.order, gross, jumps: tour.jumps });
    record(gross, tour.jumps);
  };

  // Pairs first, then triples, so that a plan with fewer stops is always
  // found before a longer one that earns the same.
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const dab = D[S[a] * M + S[b]];
      if (dab < 0) continue;
      const j2 = returnTrip ? H[a] + dab + H[b] : Math.min(H[a], H[b]) + dab;
      let ub2 = 0;
      for (let k = 0; k < K; k++) ub2 += top[a][k] > top[b][k] ? top[a][k] : top[b][k];
      if (ub2 <= best[j2] * EDGE) continue;
      const g2 = value(pool[a].i, pool[b].i, -1);
      if (g2 > best[j2] * EDGE) keep([pool[a].p, pool[b].p], g2);
    }
  }
  if (maxStops < 3) return found;

  const pairTop = new Float64Array(K);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      const dab = D[S[a] * M + S[b]];
      if (dab < 0) continue;
      for (let k = 0; k < K; k++) pairTop[k] = top[a][k] > top[b][k] ? top[a][k] : top[b][k];
      for (let c = b + 1; c < n; c++) {
        const dac = D[S[a] * M + S[c]];
        const dbc = D[S[b] * M + S[c]];
        if (dac < 0 || dbc < 0) continue;
        let j3;
        if (returnTrip) {
          // The three different round trips through a, b and c.
          j3 = Math.min(H[a] + dab + dbc + H[c], H[a] + dac + dbc + H[b], H[b] + dab + dac + H[c]);
        } else {
          j3 = Math.min(H[a] + dab + dbc, H[a] + dac + dbc, H[b] + dab + dac, H[b] + dbc + dac, H[c] + dac + dab, H[c] + dbc + dab);
        }
        let ub3 = 0;
        for (let k = 0; k < K; k++) ub3 += pairTop[k] > top[c][k] ? pairTop[k] : top[c][k];
        if (ub3 <= best[j3] * EDGE) continue;
        const g3 = value(pool[a].i, pool[b].i, pool[c].i);
        if (g3 > best[j3] * EDGE) keep([pool[a].p, pool[b].p, pool[c].p], g3);
      }
    }
  }
  return found;
}

// Keep only plans that are not beaten on both ISK and jumps, then thin out
// near-duplicates: a longer plan must earn at least `minGainPct` more than
// the previous kept one. Ties go to the plan with fewer stops.
function paretoFront(candidates, minGainPct = 2) {
  const sorted = candidates.slice().sort((a, b) => a.jumps - b.jumps || b.gross - a.gross || a.points.length - b.points.length);
  const front = [];
  let best = 0;
  for (const c of sorted) {
    if (c.gross > best * (1 + minGainPct / 100)) {
      front.push(c);
      best = c.gross;
    }
  }
  return front;
}

module.exports = { isStructureId, RangeIndex, eligible, buildSellPoints, buildLadders, fill, evalCombo, bestTour, legsOf, makeValuer, searchCandidates, paretoFront };
