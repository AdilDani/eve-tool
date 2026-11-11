// The map: systems, gates, stations, and route searches over them.
// Everything here runs in memory on the static data, so a route search costs
// milliseconds and nothing about paths ever needs to be cached on disk.
const { files, readJson } = require('./paths');

// Security the way the game shows it: one decimal, rounded half up, except
// that anything above 0.0 and below 0.05 shows as 0.1 (it is low-sec, not
// null-sec). High-sec starts at a true value of 0.45.
function displaySec(trueSec) {
  if (trueSec > 0 && trueSec < 0.05) return 0.1;
  const r = Math.round(trueSec * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function secBand(dsec) {
  return dsec >= 0.5 ? 'high' : dsec > 0 ? 'low' : 'null';
}

class MinHeap {
  constructor() {
    this.a = [];
  }
  push(cost, v) {
    const a = this.a;
    a.push([cost, v]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.a.length;
  }
}

class Universe {
  // raw = { regions:[[id,name]], systems:[[id,name,regionId,sec,x,y]],
  //         gates:[[gateId,from,to]], stations:[[id,systemId,name,ownerCorpId]],
  //         corps:[[id,name,factionId]], factions:[[id,name]] }
  constructor(raw) {
    this.regions = new Map(raw.regions.map(([id, name]) => [id, { id, name }]));
    this.systems = new Map();
    this.byName = new Map();
    this.list = [];
    raw.systems.forEach(([id, name, regionId, sec, x, y], idx) => {
      const s = { id, idx, name, regionId, sec, dsec: displaySec(sec), x, y, adj: [], stations: [] };
      this.systems.set(id, s);
      this.byName.set(name.toLowerCase(), s);
      this.list.push(s);
    });
    this.gates = new Map();
    for (const [gateId, from, to] of raw.gates) {
      const a = this.systems.get(from);
      const b = this.systems.get(to);
      if (!a || !b) continue;
      this.gates.set(gateId, { id: gateId, from, to });
      if (!a.adj.includes(b)) a.adj.push(b);
    }
    // NPC corporations and factions, by ID and by (lower-case) name.
    this.factions = new Map((raw.factions || []).map(([id, name]) => [id, { id, name, kind: 'faction' }]));
    this.corps = new Map((raw.corps || []).map(([id, name, factionId]) => [id, { id, name, factionId, kind: 'corporation' }]));
    this.owners = new Map();
    for (const c of this.corps.values()) this.owners.set(c.name.toLowerCase(), c);
    for (const f of this.factions.values()) this.owners.set(f.name.toLowerCase(), f);
    this.stations = new Map();
    this.stationsByName = new Map();
    for (const [id, systemId, name, ownerId] of raw.stations || []) {
      const sys = this.systems.get(systemId);
      if (!sys) continue;
      const st = { id, systemId, name, regionId: sys.regionId, ownerId: ownerId || 0, isStructure: false };
      this.stationsByName.set(name.toLowerCase(), st);
      this.stations.set(id, st);
      sys.stations.push(st);
    }
  }

  system(ref) {
    if (typeof ref === 'number') return this.systems.get(ref) || null;
    return this.byName.get(String(ref).trim().toLowerCase()) || null;
  }

  regionName(id) {
    const r = this.regions.get(id);
    return r ? r.name : String(id);
  }

  // Breadth-first search. `allow(system)` decides which systems may be
  // entered; the start is always allowed. Returns distances and parents as
  // typed arrays indexed by system.idx (-1 = unreachable).
  bfs(startId, allow = null, maxDepth = Infinity) {
    const n = this.list.length;
    const dist = new Int32Array(n).fill(-1);
    const prev = new Int32Array(n).fill(-1);
    const start = this.systems.get(startId);
    if (!start) return { dist, prev };
    dist[start.idx] = 0;
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const d = dist[cur.idx];
      if (d >= maxDepth) continue;
      for (const nb of cur.adj) {
        if (dist[nb.idx] !== -1) continue;
        if (allow && !allow(nb)) continue;
        dist[nb.idx] = d + 1;
        prev[nb.idx] = cur.idx;
        queue.push(nb);
      }
    }
    return { dist, prev };
  }

  pathFrom(search, toId) {
    const to = this.systems.get(toId);
    if (!to || search.dist[to.idx] === -1) return null;
    const out = [];
    for (let i = to.idx; i !== -1; i = search.prev[i]) out.push(this.list[i].id);
    return out.reverse();
  }

  // Shortest route as a list of system IDs, or null when there is none.
  route(fromId, toId, allow = null) {
    return this.pathFrom(this.bfs(fromId, allow), toId);
  }

  // Cheapest route when each system has its own entry cost (1 jump plus a
  // penalty). Used to find a detour around dangerous systems.
  weightedRoute(fromId, toId, allow, costOf) {
    const n = this.list.length;
    const best = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const from = this.systems.get(fromId);
    const to = this.systems.get(toId);
    if (!from || !to) return null;
    best[from.idx] = 0;
    const heap = new MinHeap();
    heap.push(0, from);
    while (heap.size) {
      const [cost, cur] = heap.pop();
      if (cost > best[cur.idx]) continue;
      if (cur === to) break;
      for (const nb of cur.adj) {
        if (allow && nb !== to && !allow(nb)) continue;
        if (allow && nb === to && !allow(nb)) continue;
        const c = cost + 1 + (costOf ? costOf(nb) : 0);
        if (c < best[nb.idx]) {
          best[nb.idx] = c;
          prev[nb.idx] = cur.idx;
          heap.push(c, nb);
        }
      }
    }
    if (best[to.idx] === Infinity) return null;
    const out = [];
    for (let i = to.idx; i !== -1; i = prev[i]) out.push(this.list[i].id);
    return out.reverse();
  }
}

let cached = null;
function loadUniverse() {
  if (cached) return cached;
  const raw = readJson(files.universe, null);
  if (!raw) throw new Error('Static data missing. Run: node planner/cli.js setup');
  cached = new Universe(raw);
  return cached;
}

function resetUniverse() {
  cached = null;
}

module.exports = { Universe, loadUniverse, resetUniverse, displaySec, secBand };
