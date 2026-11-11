// How dangerous is a route? Four layers, all deterministic:
//   1. gank history per system (zKillboard, last 7 days)
//   2. what happened in the last hour (ESI, whole galaxy in one call)
//   3. gank math: is this ship with this cargo worth killing?
//   4. intel notes saved by Claude from forums and news
const fs = require('fs');
const path = require('path');
const { dirs, files, readJson, writeJson } = require('./paths');
const { request, limiters, esiGet } = require('./http');
const { secBand } = require('./universe');
const shipData = require('./ships.json');

const CONCORD_CORP = 1000125;
const WEEK_SEC = 604800;
const PAGE_SIZE = 200;
const MAX_PAGES = 5;
const DIGEST_TTL_MS = 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const HAULER_GROUPS = new Set(['Hauler', 'Freighter', 'Jump Freighter', 'Deep Space Transport', 'Blockade Runner', 'Industrial Command Ship', 'Capital Industrial Ship']);
const TZ_NAMES = { 'tz:use': 'US East evening', 'tz:usw': 'US West evening', 'tz:eu': 'EU evening', 'tz:au': 'AU / Asia evening', 'tz:ru': 'RU evening' };

// Boil a list of zKillboard killmails down to what the planner needs.
function digestKills(systemId, kills, { uni, types, truncated = false, now = Date.now() } = {}) {
  const d = { systemId, fetchedAt: now, spanDays: 7, total: kills.length, truncated, pvp: 0, pvpGate: 0, haulerLosses: 0, concord: 0, ganks: [], tz: {} };
  let oldest = now;
  for (const k of kills) {
    const zkb = k.zkb || {};
    const labels = zkb.labels || [];
    const t = Date.parse(k.killmail_time);
    if (Number.isFinite(t) && t < oldest) oldest = t;
    const shipId = k.victim && k.victim.ship_type_id;
    const ship = types ? types.byId.get(shipId) : null;
    const group = ship ? ship.groupName : '';
    const gate = uni ? uni.gates.get(zkb.locationID) : null;
    if (zkb.npc && (k.attackers || []).some((a) => a.corporation_id === CONCORD_CORP)) d.concord++;
    if (labels.includes('pvp') && group !== 'Capsule') {
      d.pvp++;
      if (gate) d.pvpGate++;
      if (HAULER_GROUPS.has(group)) d.haulerLosses++;
    }
    if (labels.includes('ganked')) {
      const tz = labels.find((l) => l.startsWith('tz:'));
      if (tz) d.tz[tz] = (d.tz[tz] || 0) + 1;
      d.ganks.push({ t, ship: ship ? ship.name : String(shipId), group, value: Math.round(zkb.totalValue || 0), dropped: Math.round(zkb.droppedValue || 0), gateTo: gate ? gate.to : null });
    }
  }
  // A very busy system fills the page cap before reaching 7 days back; then
  // the rates are measured over the time actually covered.
  if (truncated) d.spanDays = Math.max(0.25, (now - oldest) / DAY_MS);
  return d;
}

async function fetchKills(systemId) {
  const all = [];
  let truncated = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `https://zkillboard.com/api/kills/solarSystemID/${systemId}/pastSeconds/${WEEK_SEC}/page/${page}/`;
    const res = await limiters.zkill.run(() => request(url, { retries: 3 }));
    if (res.status !== 200 || !Array.isArray(res.json)) {
      if (page === 1) throw new Error(`zKillboard HTTP ${res.status}`);
      break;
    }
    all.push(...res.json);
    if (res.json.length < PAGE_SIZE) break;
    if (page === MAX_PAGES) truncated = true;
  }
  return { kills: all, truncated };
}

// Digest for one system, cached for an hour. If zKillboard is unreachable an
// older digest is used and marked stale; with none at all, null.
async function getDigest(systemId, ctx) {
  const file = path.join(dirs.cache, 'zkill', `${systemId}.json`);
  const hit = readJson(file, null);
  if (hit && Date.now() - hit.fetchedAt < DIGEST_TTL_MS) return hit;
  try {
    const { kills, truncated } = await fetchKills(systemId);
    const digest = digestKills(systemId, kills, { ...ctx, truncated });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(digest));
    return digest;
  } catch {
    return hit ? { ...hit, stale: true } : null;
  }
}

async function getDigests(systemIds, ctx, onProgress = () => {}) {
  const out = new Map();
  let done = 0;
  await Promise.all(
    systemIds.map(async (id) => {
      out.set(id, await getDigest(id, ctx));
      done++;
      onProgress({ stage: 'risk', message: `Checking gank history ${done}/${systemIds.length}`, done, total: systemIds.length });
    }),
  );
  return out;
}

// Ship kills, pod kills and jumps per system over the last hour.
async function fetchLive() {
  const live = new Map();
  try {
    const [kills, jumps] = await Promise.all([
      esiGet('/universe/system_kills/', { ns: 'live', minTtlMs: 10 * 60 * 1000 }),
      esiGet('/universe/system_jumps/', { ns: 'live', minTtlMs: 10 * 60 * 1000 }),
    ]);
    for (const k of kills.body || []) live.set(k.system_id, { shipKills: k.ship_kills, podKills: k.pod_kills, jumps: 0 });
    for (const j of jumps.body || []) {
      const e = live.get(j.system_id) || { shipKills: 0, podKills: 0, jumps: 0 };
      e.jumps = j.ship_jumps;
      live.set(j.system_id, e);
    }
  } catch {
    /* live data is a bonus layer; the plan works without it */
  }
  return live;
}

function loadIntel(now = Date.now()) {
  const all = readJson(files.intel, []);
  return (Array.isArray(all) ? all : []).filter((n) => !n.expires || Date.parse(n.expires) > now);
}

function addIntel({ system, note, source = '', level = 'info', days = 14 }) {
  const all = readJson(files.intel, []);
  const list = Array.isArray(all) ? all : [];
  const entry = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    system,
    level: ['info', 'caution', 'avoid'].includes(level) ? level : 'info',
    note,
    source,
    added: new Date().toISOString(),
    expires: new Date(Date.now() + days * DAY_MS).toISOString(),
  };
  list.push(entry);
  writeJson(files.intel, list);
  return entry;
}

function removeIntel(id) {
  const all = readJson(files.intel, []);
  const list = (Array.isArray(all) ? all : []).filter((n) => n.id !== id);
  writeJson(files.intel, list);
  return list.length;
}

const levelOf = (score) => (score >= 0.5 ? 'high' : score >= 0.12 ? 'medium' : 'low');
const fmtIsk = (v) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `${Math.round(v / 1e6)}M` : `${Math.round(v / 1e3)}k`);
const median = (arr) => (arr.length ? arr.slice().sort((a, b) => a - b)[Math.floor((arr.length - 1) / 2)] : 0);

// Danger of one system for this pilot.
//   exposure  = { cargoValue, shipValue } in ISK
//   neighbors = IDs of the previous and next systems on the route (the gates
//               the pilot will actually sit on)
// Returns { score 0..1, level, reasons[], ... }.
function scoreSystem(sys, digest, exposure, neighbors = [], live = null, intel = []) {
  const band = secBand(sys.dsec);
  const reasons = [];
  let score = 0;
  const out = { systemId: sys.id, name: sys.name, band, known: !!digest, stale: !!(digest && digest.stale), ganks: 0, ganksPerDay: 0 };

  if (!digest) {
    score = band === 'high' ? 0 : band === 'low' ? 0.3 : 0.5;
    reasons.push('No kill data available for this system right now');
  } else if (band === 'high') {
    const g = digest.ganks;
    const perDay = g.length / digest.spanDays;
    out.ganks = g.length;
    out.ganksPerDay = Number(perDay.toFixed(2));
    out.spanDays = Number(digest.spanDays.toFixed(1));
    if (g.length) {
      const yours = (exposure.cargoValue || 0) + (exposure.shipValue || 0);
      const size = Math.max(yours * 3, 50e6);
      const likeYou = g.filter((x) => x.value <= size);
      const likePerDay = likeYou.length / digest.spanDays;
      score = 1 - Math.exp(-(likePerDay + 0.15 * (perDay - likePerDay)));
      const values = g.map((x) => x.value);
      const span = digest.spanDays >= 6.5 ? '7 days' : `${digest.spanDays.toFixed(1)} days`;
      reasons.push(`${g.length} ganks in the last ${span} (${perDay.toFixed(1)} a day)`);
      reasons.push(`Cheapest victim ${fmtIsk(Math.min(...values))}, typical ${fmtIsk(median(values))}`);
      reasons.push(likeYou.length ? `${likeYou.length} of them were worth ${fmtIsk(size)} or less, your size of target` : `None were as small a target as you (${fmtIsk(size)} or less)`);
      const onRoute = g.filter((x) => x.gateTo && neighbors.includes(x.gateTo)).length;
      if (onRoute) reasons.push(`${onRoute} happened on a gate you would use`);
      const groups = {};
      for (const x of g) groups[x.group || 'other'] = (groups[x.group || 'other'] || 0) + 1;
      const top = Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${c} ${n}`);
      reasons.push(`Victims: ${top.join(', ')}`);
      const tz = Object.entries(digest.tz || {}).sort((a, b) => b[1] - a[1])[0];
      if (tz && tz[1] >= g.length * 0.5 && g.length >= 4) reasons.push(`Mostly during ${TZ_NAMES[tz[0]] || tz[0]}`);
      out.cheapestVictim = Math.min(...values);
      out.likeYou = likeYou.length;
      out.onRouteGates = onRoute;
    }
    if (digest.concord && !g.length) reasons.push(`${digest.concord} ships destroyed by CONCORD in 7 days (criminals active, no successful ganks recorded)`);
  } else {
    const perDay = digest.pvp / digest.spanDays;
    const base = band === 'low' ? 0.25 : 0.45;
    score = 1 - (1 - base) * Math.exp(-perDay * 0.4);
    out.pvpPerDay = Number(perDay.toFixed(2));
    reasons.push(`${band === 'low' ? 'Low-sec' : 'Null-sec'}: no CONCORD, anyone can shoot you`);
    reasons.push(`${digest.pvp} player kills in the last ${digest.spanDays.toFixed(0)} days, ${digest.pvpGate} of them on gates`);
    if (digest.haulerLosses) reasons.push(`${digest.haulerLosses} haulers lost here`);
  }

  const now = live ? live.get(sys.id) : null;
  if (now && now.shipKills >= 3) {
    reasons.push(`${now.shipKills} ships destroyed here in the last hour`);
    if (now.shipKills >= 5) score = Math.max(score, 0.2);
    out.liveShipKills = now.shipKills;
  }
  for (const n of intel.filter((i) => String(i.system).toLowerCase() === sys.name.toLowerCase())) {
    reasons.push(`Intel (${String(n.added).slice(0, 10)}): ${n.note}`);
    if (n.level === 'avoid') score = Math.max(score, 0.7);
    else if (n.level === 'caution') score = Math.max(score, 0.3);
  }

  out.score = Number(score.toFixed(3));
  out.level = levelOf(score);
  out.reasons = reasons;
  return out;
}

// Risk of a whole route from its per-system results.
function scoreRoute(systemRisks) {
  let safe = 1;
  for (const r of systemRisks) safe *= 1 - r.score;
  const score = 1 - safe;
  const worst = systemRisks.slice().sort((a, b) => b.score - a.score);
  const anyHigh = worst.some((r) => r.level === 'high');
  const anyMedium = worst.some((r) => r.level === 'medium');
  const level = anyHigh || score >= 0.6 ? 'high' : anyMedium || score >= 0.2 ? 'medium' : 'low';
  return {
    score: Number(score.toFixed(3)),
    level,
    hotspots: worst.filter((r) => r.level !== 'low').slice(0, 5).map((r) => ({ systemId: r.systemId, name: r.name, level: r.level, score: r.score, reasons: r.reasons })),
  };
}

// Is a ship with this cargo worth suicide-ganking in a system of this
// displayed security? Gankers must kill the ship before CONCORD arrives, and
// each loot stack drops with 50% chance.
function gankMath(ehp, cargoValue, dsec, ganker = shipData.ganker) {
  if (dsec < 0.5) return { concord: false };
  const key = dsec >= 0.9 ? (dsec >= 1 ? '1.0' : '0.9') : dsec.toFixed(1);
  const responseSec = shipData.concordResponseSec[key] || 19;
  const perGanker = ganker.dps * responseSec;
  const gankers = Math.max(1, Math.ceil(ehp / perGanker));
  const gankCost = gankers * ganker.costIsk;
  const expectedDrop = cargoValue * 0.5;
  return { concord: true, responseSec, gankers, gankCost, expectedDrop, profitable: expectedDrop > gankCost, safeCargo: gankCost * 2 };
}

// Which ship should carry this load? Budget ships first; the 50M+ ship only
// when it would not be worth ganking and the route is not high risk.
function adviseShip({ cargoM3, cargoValue, minSec, routeRisk, types, prices, budget = 20e6, overrideEhp = null }) {
  const rows = shipData.presets.map((p) => {
    const t = types.byName.get(p.typeName.toLowerCase());
    const cargo = p.cargoM3 || (t ? t.capacity : 0);
    const price = t && prices.get(t.id) ? Math.round(prices.get(t.id)) : null;
    const ehp = overrideEhp || p.ehp;
    const math = gankMath(ehp, cargoValue, minSec);
    return {
      key: p.key,
      label: p.label,
      short: p.short || p.label,
      examples: p.examples,
      note: p.note,
      premium: p.premium,
      cargoM3: cargo,
      hullPrice: price,
      ehp,
      alignSec: p.alignSec,
      fits: cargoM3 <= cargo,
      trips: cargo > 0 ? Math.ceil(cargoM3 / cargo) : null,
      overBudget: price != null && !p.premium && price > budget,
      gank: math,
    };
  });
  const safe = (r) => !r.gank.concord ? false : !r.gank.profitable;
  const budgetOk = rows.filter((r) => !r.premium && r.fits && !r.overBudget);
  let pick = budgetOk.filter(safe).sort((a, b) => (a.hullPrice || 0) - (b.hullPrice || 0))[0];
  let why;
  if (pick) {
    why = `Your loot is worth about ${fmtIsk(cargoValue)}. Killing a ${pick.short} in ${minSec.toFixed(1)} space costs gankers about ${fmtIsk(pick.gank.gankCost)} and the loot would pay them about ${fmtIsk(pick.gank.expectedDrop)}, so you are not worth the trouble.`;
  } else {
    const premium = rows.find((r) => r.premium && r.fits && safe(r));
    if (premium && routeRisk !== 'high') {
      pick = premium;
      why = `Your loot is worth about ${fmtIsk(cargoValue)}, enough to pay for a gank on any cheap ship. A ${premium.short} takes about ${premium.gank.gankers} gank ships (${fmtIsk(premium.gank.gankCost)}) to kill, more than the loot would pay, and this route is not high risk.`;
    } else {
      // Nothing carries the whole load safely, so split it: the ship that
      // needs the fewest trips to keep each load below what a gank costs.
      // The 50M+ ship is only considered when the route is not high risk.
      const tripsIn = (r) => (r.gank.concord ? Math.ceil(cargoValue / r.gank.safeCargo) : null);
      const usable = rows
        .filter((r) => r.gank.concord && !r.overBudget && (!r.premium || routeRisk !== 'high') && cargoM3 / tripsIn(r) <= r.cargoM3)
        .sort((a, b) => tripsIn(a) - tripsIn(b) || (a.hullPrice || 0) - (b.hullPrice || 0));
      if (usable.length) {
        const best = usable[0];
        const cheap = usable.find((r) => !r.premium);
        pick = { ...best, splitTrips: tripsIn(best) };
        why =
          `Your loot is worth about ${fmtIsk(cargoValue)}, enough to pay for a gank on every ship here if carried in one load. ` +
          `Split it into ${tripsIn(best)} trips of ${fmtIsk(best.gank.safeCargo)} or less in a ${best.short}: at that size a gank costs more than it pays.` +
          (best.premium && cheap ? ` In a ${cheap.short} it would take ${tripsIn(cheap)} trips.` : '') +
          ' Selling the most valuable items closer to home also cuts the exposure.';
      } else {
        pick = rows.filter((r) => r.fits)[0] || rows[0];
        why = 'This route leaves high-sec, so no ship is protected by CONCORD. Fly something fast and cheap and carry only what you can afford to lose.';
      }
    }
  }
  return { recommended: pick.key, splitTrips: pick.splitTrips || null, why, ships: rows, assumptions: { ganker: shipData.ganker, dropChance: 0.5 } };
}

module.exports = { digestKills, getDigest, getDigests, fetchLive, loadIntel, addIntel, removeIntel, scoreSystem, scoreRoute, gankMath, adviseShip, levelOf, fmtIsk, HAULER_GROUPS };
