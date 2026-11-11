// Your fees, station by station.
//
// Sales tax is the same in every station:
//     7.5% x (1 - 0.11 x Accounting level)
//
// Broker fee is only paid when you list a sell order (never on an instant
// sale to a buy order), and it does depend on the station:
//     NPC station:      3% - 0.3 x Broker Relations level
//                          - 0.03 x standing with the owner's faction
//                          - 0.02 x standing with the owner corporation
//                       never below 1%. Standings are the base values,
//                       without the bonus from social skills.
//     Player structure: 0.5% plus a rate the owner sets, which cannot be
//                       seen from outside the game.
// (wiki.eveuniversity.org/Trading)
//
// data/fees.json holds what only you know: your standings, and any exact
// fee you have read off the sell window at a particular station.
const { files, readJson, writeJson } = require('./paths');
const { closest } = require('./text');

const BASE_SALES_TAX = 7.5;
const BASE_BROKER_FEE = 3;
const MIN_BROKER_FEE = 1;

const clampLevel = (level) => Math.min(5, Math.max(0, Math.round(Number(level) || 0)));
// The game uses the exact figures (3.375% tax at Accounting V), so nothing is
// rounded to two places here; this only removes floating-point noise.
const tidy = (n) => Math.round(n * 1e4) / 1e4;

const salesTaxFor = (accountingLevel) => tidy(BASE_SALES_TAX * (1 - 0.11 * clampLevel(accountingLevel)));
const baseBrokerFee = (brokerRelationsLevel) => tidy(BASE_BROKER_FEE - 0.3 * clampLevel(brokerRelationsLevel));

function loadFees() {
  const raw = readJson(files.fees, {});
  const standings = (Array.isArray(raw.standings) ? raw.standings : []).filter((s) => s && Number.isFinite(s.id) && Number.isFinite(s.value));
  const stations = (Array.isArray(raw.stations) ? raw.stations : []).filter((s) => s && Number.isFinite(s.id) && Number.isFinite(s.brokerFee));
  return { standings, stations };
}

function saveFees(fees) {
  writeJson(files.fees, { standings: fees.standings || [], stations: fees.stations || [] });
  return loadFees();
}

// Your broker fee for listing a sell order at one station.
//   station = { id, ownerId, isStructure } (from the map data)
//   base    = your fee with no standings (3% - 0.3 x Broker Relations level)
function brokerFeeAt(station, base, fees, uni) {
  const exact = fees.stations.find((s) => s.id === station.id);
  if (exact) return { pct: exact.brokerFee, source: 'exact', note: 'the fee you recorded for this station' };
  if (station.isStructure) return { pct: base, source: 'unknown', note: 'player structure: the owner sets the fee, so this is a guess' };
  const corp = uni.corps.get(station.ownerId) || null;
  const faction = corp ? uni.factions.get(corp.factionId) || null : null;
  const standing = (id) => {
    const s = fees.standings.find((x) => x.id === id);
    return s ? s.value : 0;
  };
  const corpStanding = corp ? standing(corp.id) : 0;
  const factionStanding = faction ? standing(faction.id) : 0;
  const pct = tidy(Math.max(MIN_BROKER_FEE, base - 0.03 * factionStanding - 0.02 * corpStanding));
  const used = corpStanding !== 0 || factionStanding !== 0;
  return {
    pct,
    source: used ? 'standings' : 'base',
    owner: corp ? corp.name : null,
    faction: faction ? faction.name : null,
    corpStanding,
    factionStanding,
    note: used ? `from your standings with ${[corp && corpStanding ? `${corp.name} (${corpStanding})` : null, faction && factionStanding ? `${faction.name} (${factionStanding})` : null].filter(Boolean).join(' and ')}` : 'no standings recorded for this owner',
  };
}

// Read standings typed one per line: "Brutor Tribe 2.15", "Minmatar
// Republic: 1,2". Returns the entries that matched an NPC corporation or
// faction, and a problem for every line that did not.
function parseStandings(text, uni) {
  const entries = new Map();
  const problems = [];
  const names = [...uni.owners.values()].map((o) => o.name);
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/ /g, ' ').trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(.*?)[\s:=;\t]+([+-]?\d+(?:[.,]\d+)?)$/.exec(line);
    if (!m) {
      problems.push({ line, reason: 'No standing number at the end of the line' });
      continue;
    }
    const name = m[1].replace(/[\s:=;,-]+$/, '').trim();
    const value = Number(m[2].replace(',', '.'));
    if (!name) {
      problems.push({ line, reason: 'No name before the number' });
      continue;
    }
    if (value < -10 || value > 10) {
      problems.push({ line, reason: 'Standings run from -10 to 10' });
      continue;
    }
    const owner = uni.owners.get(name.toLowerCase());
    if (!owner) {
      problems.push({ line, reason: 'No NPC corporation or faction has this name', suggestions: closest(name, names) });
      continue;
    }
    entries.set(owner.id, { name: owner.name, kind: owner.kind, id: owner.id, value });
  }
  return { entries: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)), problems };
}

const standingsToText = (fees) => fees.standings.map((s) => `${s.name} ${s.value}`).join('\n');

// Replace all standings with the ones in `text` (the text is the whole
// list). Lines with problems are skipped and reported back.
function setStandingsFromText(text, uni) {
  const { entries, problems } = parseStandings(text, uni);
  const fees = loadFees();
  saveFees({ standings: entries, stations: fees.stations });
  return { entries, problems };
}

function setStanding(name, value, uni) {
  const owner = uni.owners.get(String(name).trim().toLowerCase());
  if (!owner) throw new Error(`No NPC corporation or faction called "${name}".${closest(name, [...uni.owners.values()].map((o) => o.name)).length ? ` Did you mean ${closest(name, [...uni.owners.values()].map((o) => o.name)).join(' / ')}?` : ''}`);
  const fees = loadFees();
  const rest = fees.standings.filter((s) => s.id !== owner.id);
  if (value != null) {
    const v = Number(value);
    if (!Number.isFinite(v) || v < -10 || v > 10) throw new Error('Standings run from -10 to 10.');
    rest.push({ name: owner.name, kind: owner.kind, id: owner.id, value: v });
  }
  rest.sort((a, b) => a.name.localeCompare(b.name));
  saveFees({ standings: rest, stations: fees.stations });
  return owner;
}

function findStation(ref, uni) {
  const byId = uni.stations.get(Number(ref));
  if (byId) return byId;
  const exact = uni.stationsByName.get(String(ref).trim().toLowerCase());
  if (exact) return exact;
  const q = String(ref).trim().toLowerCase();
  const hits = [...uni.stations.values()].filter((s) => s.name.toLowerCase().includes(q));
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `"${ref}" matches ${hits.length} stations, for example ${hits.slice(0, 3).map((s) => s.name).join(' / ')}. Use the full name.` : `No NPC station called "${ref}".`);
}

function setStationFee(ref, pct, uni) {
  const station = findStation(ref, uni);
  const fees = loadFees();
  const rest = fees.stations.filter((s) => s.id !== station.id);
  if (pct != null) {
    const v = Number(pct);
    if (!Number.isFinite(v) || v < 0 || v > 20) throw new Error('A broker fee is a percentage between 0 and 20.');
    rest.push({ id: station.id, name: station.name, brokerFee: v });
  }
  rest.sort((a, b) => a.name.localeCompare(b.name));
  saveFees({ standings: fees.standings, stations: rest });
  return station;
}

module.exports = { BASE_SALES_TAX, BASE_BROKER_FEE, MIN_BROKER_FEE, salesTaxFor, baseBrokerFee, loadFees, saveFees, brokerFeeAt, parseStandings, standingsToText, setStandingsFromText, setStanding, findStation, setStationFee };
