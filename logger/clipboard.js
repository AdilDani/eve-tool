// Works out what was just copied in EVE, and pulls the useful parts out.
//
// Three copies matter (all with Ctrl+A then Ctrl+C in the game window):
//
//  probe   Probe scanner. One line per result, six tab-separated columns:
//            ABC-123  Cosmic Signature  Relic Site  Ruined Guristas Temple Site  100.0%  4.32 AU
//          Group and site name are empty until the signature is scanned
//          far enough. (Same layout Pathfinder and Tripwire read.)
//
//  objects Directional scanner. Name, type and distance, sometimes with a
//          type ID in front:
//            Guristas Remains  Remains  12 km
//            12345  Guristas Remains  Remains  12 km
//          Distance is "-" when unknown. (Same layout EVEPraisal reads.)
//
//  cargo   An inventory window in list view. Name and quantity, then any
//          other columns the window shows (group, size, volume, price):
//            Thruster Console  235  Salvaged Materials  ...  2.35 m3
//
// Anything else is "other" and is ignored.
const { parseQty } = require('../planner/parse');

const SIG_ID = /^[A-Z]{3}-\d{3}$/;
const DISTANCE = /^(?:-|[\d][\d.,\s  ']*\s*(?:m|km|AU))$/i;
const PERCENT = /^([\d.,]+)\s*%$/;

const splitCols = (line) => line.split(/\t| {4,}/).map((c) => c.replace(/ /g, ' ').trim());
const linesOf = (text) => String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());

// "4.32 AU" -> 646,264,000,000 (metres); "2,536 m" -> 2536; "-" -> null
function parseDistance(text) {
  const t = String(text || '').trim();
  if (!t || t === '-') return null;
  const m = /^([\d.,\s  ']+)\s*(m|km|AU)$/i.exec(t);
  if (!m) return null;
  let num = m[1].replace(/[\s  ']/g, '');
  const unit = m[2].toLowerCase();
  // "2,536" (thousands) vs "4,32" (decimal comma): a comma followed by
  // exactly three digits at the end is a thousands separator.
  if (/,\d{3}$/.test(num) && !num.includes('.')) num = num.replace(/,/g, '');
  else if (num.includes(',') && num.includes('.')) num = num.replace(/,/g, '');
  else num = num.replace(',', '.');
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  return unit === 'au' ? v * 149597870700 : unit === 'km' ? v * 1000 : v;
}

function parsePercent(text) {
  const m = PERCENT.exec(String(text || '').trim());
  return m ? Number(m[1].replace(',', '.')) : null;
}

// ---------- site names ----------
const RELIC_LEVELS = { crumbling: 1, decayed: 2, ruined: 3, forgotten: 4 };
const DATA_LEVELS = { local: 1, regional: 2, central: 3, unsecured: 4 };
const FACTIONS = [
  ['Blood Raider', 'Blood Raider'],
  ['Angel', 'Angel'],
  ['Guristas', 'Guristas'],
  ['Sansha', 'Sansha'],
  ['Serpentis', 'Serpentis'],
  ['Drone', 'Rogue Drone'],
  ['Sleeper', 'Sleeper'],
];
// Containers in a null-sec pirate relic site, by site name (EVE University,
// "Relic and data sites"). Used to pre-fill a checklist before a d-scan copy.
const RELIC_LAYOUTS = [
  [/monument site/i, { Rubble: 2, Remains: 3, Ruins: 1 }],
  [/temple site/i, { Rubble: 1, Remains: 3, Ruins: 2 }],
  [/science outpost/i, { Remains: 4, Ruins: 2 }],
  [/crystal quarry/i, { Rubble: 1, Remains: 3, Ruins: 3 }],
];

// "Detected Ruined Guristas Temple Site" ->
//   { kind: 'relic', level: 3, levelName: 'Ruined', faction: 'Guristas', detected: true, layout: {...} }
function describeSite(siteName, group = '') {
  const name = String(siteName || '').trim();
  const g = String(group || '').toLowerCase();
  const words = name.replace(/^Detected\s+/i, '').split(/\s+/);
  const first = (words[0] || '').toLowerCase();
  let kind = g.includes('relic') ? 'relic' : g.includes('data') ? 'data' : g.includes('gas') ? 'gas' : g.includes('wormhole') ? 'wormhole' : g.includes('combat') ? 'combat' : g.includes('ore') ? 'ore' : g ? 'other' : null;
  let level = null;
  if (RELIC_LEVELS[first]) {
    kind = kind || 'relic';
    level = RELIC_LEVELS[first];
  } else if (DATA_LEVELS[first]) {
    kind = kind || 'data';
    level = DATA_LEVELS[first];
  }
  const fac = FACTIONS.find(([word]) => new RegExp(`\\b${word}\\b`, 'i').test(name));
  const layoutHit = kind === 'relic' ? RELIC_LAYOUTS.find(([re]) => re.test(name)) : null;
  return {
    kind: kind || 'unknown',
    level,
    levelName: level ? words[0] : null,
    faction: fac ? fac[1] : null,
    detected: /^Detected\s/i.test(name),
    layout: layoutHit ? layoutHit[1] : null,
  };
}

// ---------- containers ----------
// Which container is this object, if any? Checks the name and the type.
//   -> { base: 'Remains', kind: 'relic', difficulty: 'medium' } or null
function matchContainer(name, type, dict) {
  const candidates = [name, type].filter(Boolean).map((s) => String(s).trim());
  const extra = dict.yes || {};
  for (const c of candidates) {
    for (const [extraName, kind] of Object.entries(extra)) {
      if (c.toLowerCase() === extraName.toLowerCase()) return { base: extraName, kind: kind || 'other', difficulty: null };
    }
  }
  for (const kind of ['relic', 'data']) {
    for (const [base, difficulty] of Object.entries(dict[kind] || {})) {
      const re = new RegExp(`(^|\\s)${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      if (candidates.some((c) => re.test(c))) return { base, kind, difficulty };
    }
  }
  return null;
}

function neverAsk(name, type, dict) {
  const no = new Set((dict.no || []).map((s) => s.toLowerCase()));
  if (no.has(String(name).toLowerCase()) || no.has(String(type).toLowerCase())) return true;
  return (dict.neverAsk || []).some((w) => {
    const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    return re.test(name) || re.test(type);
  });
}

// ---------- the three parsers ----------
function parseProbe(lines) {
  const sigs = [];
  for (const line of lines) {
    const c = splitCols(line);
    if (c.length < 6 || !SIG_ID.test(c[0])) return null;
    sigs.push({
      sigId: c[0],
      scanGroup: c[1],
      group: c[2] || null,
      siteName: c[3] || null,
      signal: parsePercent(c[4]),
      distanceM: parseDistance(c[5]),
      ...(c[3] || c[2] ? { site: describeSite(c[3], c[2]) } : {}),
    });
  }
  return sigs;
}

function parseObjects(lines, dict, knownType) {
  const rows = [];
  for (const line of lines) {
    let c = splitCols(line);
    if (c.length >= 4 && /^\d+$/.test(c[0])) c = c.slice(1); // type ID in front
    if (c.length < 3 || !DISTANCE.test(c[c.length - 1])) return null;
    rows.push({ name: c[0], type: c[1], distanceM: parseDistance(c[c.length - 1]) });
  }
  const containers = [];
  const unknown = new Map();
  for (const r of rows) {
    const hit = matchContainer(r.name, r.type, dict);
    if (hit) containers.push({ name: r.name, type: r.type, distanceM: r.distanceM, ...hit });
    else if (!neverAsk(r.name, r.type, dict) && !(knownType && (knownType(r.type) || knownType(r.name)))) unknown.set(r.type || r.name, { name: r.name, type: r.type });
  }
  // Closest first: the order you would normally fly them in.
  containers.sort((a, b) => (a.distanceM == null ? Infinity : a.distanceM) - (b.distanceM == null ? Infinity : b.distanceM));
  return { rows: rows.length, containers, unknown: [...unknown.values()] };
}

function parseCargo(lines, knownType) {
  const items = new Map();
  let known = 0;
  for (const line of lines) {
    const c = line.split('\t').map((s) => s.replace(/ /g, ' ').trim());
    const name = c[0];
    if (!name) return null;
    let qty = 1;
    if (c.length > 1 && c[1] !== '') {
      qty = parseQty(c[1]);
      if (qty == null) return null; // second column must be a quantity
    }
    if (knownType && knownType(name)) known++;
    const key = name.toLowerCase();
    const prev = items.get(key);
    if (prev) prev.qty += qty;
    else items.set(key, { name, qty });
  }
  return { items: [...items.values()], known };
}

// Classify one clipboard text.
//   dict      = container dictionary (containers.default.json shape)
//   knownType = (name) => boolean, true for real EVE item names
function classify(text, { dict, knownType = null } = {}) {
  const lines = linesOf(text);
  if (!lines.length) return { kind: 'other', reason: 'empty' };

  const sigs = parseProbe(lines);
  if (sigs && sigs.length) {
    const counts = {};
    for (const s of sigs) counts[s.group || 'Unscanned'] = (counts[s.group || 'Unscanned'] || 0) + 1;
    return { kind: 'probe', signatures: sigs, counts };
  }

  const objects = parseObjects(lines, dict, knownType);
  if (objects) {
    // Only a scan with at least one known container is a site. A d-scan
    // elsewhere (ships, structures, wrecks) is ignored, and asks nothing.
    if (objects.containers.length) return { kind: 'objects', ...objects };
    return { kind: 'other', reason: 'directional scan with no containers' };
  }

  if (lines.every((l) => l.includes('\t')) || lines.length === 1) {
    const cargo = parseCargo(lines, knownType);
    // Most names must be real items, so a random two-column copy is not
    // mistaken for cargo.
    if (cargo && cargo.items.length && (!knownType || cargo.known >= Math.max(1, Math.ceil(lines.length * 0.6)))) {
      return { kind: 'cargo', items: cargo.items };
    }
  }
  return { kind: 'other', reason: 'not a probe scan, directional scan or inventory copy' };
}

// One-line description for the toast.
function describe(result) {
  if (result.kind === 'probe') {
    const parts = Object.entries(result.counts).map(([g, n]) => `${n} ${g}`);
    return `Probe scan: ${result.signatures.length} signature${result.signatures.length === 1 ? '' : 's'} (${parts.join(', ')})`;
  }
  if (result.kind === 'objects') {
    const by = {};
    for (const c of result.containers) by[c.base] = (by[c.base] || 0) + 1;
    const parts = Object.entries(by).map(([b, n]) => `${n} ${b}`);
    const n = result.containers.length;
    return n ? `${n} container${n === 1 ? '' : 's'}: ${parts.join(', ')}` : 'Directional scan: no known containers';
  }
  if (result.kind === 'cargo') return `Cargo: ${result.items.length} item type${result.items.length === 1 ? '' : 's'}`;
  return 'Not recognised';
}

module.exports = { classify, describe, describeSite, matchContainer, parseDistance, parsePercent, SIG_ID };
