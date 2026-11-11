// One-time static data: the map, the gates, NPC stations, item names and
// volumes. Taken from CCP's official static data export, shrunk from a 100 MB
// zip to a few MB of JSON, and only rebuilt when CCP ships a new build.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { dirs, files, ensureDirs, readJson, writeJson } = require('./paths');
const { request, esiPost, USER_AGENT } = require('./http');

const SDE_ZIP = 'https://developers.eveonline.com/static-data/eve-online-static-data-latest-jsonl.zip';
const SDE_BUILD = 'https://developers.eveonline.com/static-data/tranquility/latest.jsonl';
const NEEDED = ['mapSolarSystems.jsonl', 'mapStargates.jsonl', 'mapRegions.jsonl', 'npcStations.jsonl', 'npcCorporations.jsonl', 'factions.jsonl', 'types.jsonl', 'groups.jsonl'];
const FORMAT = 3; // bump when the shape of the extracted files changes

async function latestBuild() {
  const res = await request(SDE_BUILD, { retries: 1, timeoutMs: 10000 });
  return res.json && res.json.buildNumber ? res.json : null;
}

async function download(url, dest, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let got = 0;
  let lastPct = -1;
  for await (const chunk of res.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    const pct = total ? Math.floor((got / total) * 100) : 0;
    if (pct !== lastPct && onProgress) onProgress({ stage: 'static', message: `Downloading map data ${pct}%`, pct });
    lastPct = pct;
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
}

function unzip(zip, destDir, names) {
  // bsdtar reads zip files and ships with Windows 10+ and macOS.
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((resolve, reject) => {
    const p = spawn(tar, ['-xf', zip, '-C', destDir, ...names], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar failed (${code}): ${err.trim()}`))));
  });
}

async function eachLine(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) if (line) fn(JSON.parse(line));
}

const en = (name) => (name && typeof name === 'object' ? name.en : name) || '';

async function buildFromFolder(src, build, onProgress = () => {}) {
  onProgress({ stage: 'static', message: 'Reading the map' });
  const regions = [];
  await eachLine(path.join(src, 'mapRegions.jsonl'), (r) => regions.push([r._key, en(r.name)]));

  // Known space only: wormhole, abyssal and other special regions have IDs
  // of 11,000,000 and up and can never be on a gate route.
  const systems = [];
  await eachLine(path.join(src, 'mapSolarSystems.jsonl'), (s) => {
    if (s.regionID >= 11000000) return;
    const p = s.position2D || { x: s.position.x, y: -s.position.z };
    systems.push([s._key, en(s.name), s.regionID, Number(s.securityStatus.toFixed(4)), Math.round(p.x / 1e13), Math.round(p.y / 1e13)]);
  });
  const known = new Set(systems.map((s) => s[0]));

  const gates = [];
  await eachLine(path.join(src, 'mapStargates.jsonl'), (g) => {
    const to = g.destination && g.destination.solarSystemID;
    if (known.has(g.solarSystemID) && known.has(to)) gates.push([g._key, g.solarSystemID, to]);
  });

  const stationRows = [];
  await eachLine(path.join(src, 'npcStations.jsonl'), (s) => {
    if (known.has(s.solarSystemID)) stationRows.push([s._key, s.solarSystemID, s.ownerID || 0]);
  });

  // The export has no station names; ESI resolves 1000 IDs per call.
  onProgress({ stage: 'static', message: 'Naming stations' });
  const names = new Map();
  for (let i = 0; i < stationRows.length; i += 1000) {
    const chunk = stationRows.slice(i, i + 1000).map((s) => s[0]);
    try {
      for (const n of await esiPost('/universe/names/', chunk)) names.set(n.id, n.name);
    } catch {
      /* fall back to a generic label below */
    }
  }
  const sysName = new Map(systems.map((s) => [s[0], s[1]]));
  const stations = stationRows.map(([id, sys, owner]) => [id, sys, names.get(id) || `Station in ${sysName.get(sys)}`, owner]);

  // Who owns each station: your broker fee there depends on your standing
  // with the owner corporation and with that corporation's faction.
  const corps = [];
  await eachLine(path.join(src, 'npcCorporations.jsonl'), (c) => {
    if (!c.deleted) corps.push([c._key, en(c.name), c.factionID || 0]);
  });
  const factions = [];
  await eachLine(path.join(src, 'factions.jsonl'), (f) => factions.push([f._key, en(f.name)]));

  onProgress({ stage: 'static', message: 'Reading item names' });
  const groups = {};
  await eachLine(path.join(src, 'groups.jsonl'), (g) => {
    groups[g._key] = [en(g.name), g.categoryID];
  });
  const types = [];
  await eachLine(path.join(src, 'types.jsonl'), (t) => {
    if (!t.published) return;
    const isShip = groups[t.groupID] && groups[t.groupID][1] === 6;
    if (!t.marketGroupID && !isShip) return;
    const vol = t.packagedVolume != null ? t.packagedVolume : t.volume || 0;
    types.push([t._key, en(t.name), t.groupID, vol, isShip ? t.capacity || 0 : 0]);
  });

  writeJson(files.universe, { regions, systems, gates, stations, corps, factions }, false);
  writeJson(files.types, { groups, types }, false);
  writeJson(files.meta, { format: FORMAT, build: build ? build.buildNumber : null, released: build ? build.releaseDate : null, builtAt: Date.now(), checkedAt: Date.now() });
  return { systems: systems.length, gates: gates.length, stations: stations.length, corporations: corps.length, factions: factions.length, types: types.length };
}

// Make sure the static files exist and are current. Checks CCP's build number
// at most once a day; if that check fails (offline), existing data is used.
async function ensureStatic({ zipPath, force = false, onProgress = () => {} } = {}) {
  ensureDirs();
  const meta = readJson(files.meta, null);
  const have = meta && meta.format === FORMAT && fs.existsSync(files.universe) && fs.existsSync(files.types);
  const day = 24 * 3600 * 1000;
  if (have && !force && !zipPath && Date.now() - (meta.checkedAt || 0) < day) return { updated: false, meta };

  let build = null;
  try {
    build = await latestBuild();
  } catch {
    /* offline: handled below */
  }
  if (have && !force && !zipPath) {
    if (!build || build.buildNumber === meta.build) {
      writeJson(files.meta, { ...meta, checkedAt: Date.now() });
      return { updated: false, meta };
    }
  }
  if (!have && !build && !zipPath) throw new Error('Cannot reach developers.eveonline.com to download the map data (needed once).');

  const tmp = path.join(dirs.static, 'tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  try {
    let zip = zipPath;
    if (!zip) {
      zip = path.join(tmp, 'sde.zip');
      await download(SDE_ZIP, zip, onProgress);
    }
    onProgress({ stage: 'static', message: 'Unpacking map data' });
    await unzip(zip, tmp, NEEDED);
    const counts = await buildFromFolder(tmp, build, onProgress);
    return { updated: true, meta: readJson(files.meta, null), counts };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

let typeCache = null;
function loadTypes() {
  if (typeCache) return typeCache;
  const raw = readJson(files.types, null);
  if (!raw) throw new Error('Static data missing. Run: node planner/cli.js setup');
  const byId = new Map();
  const byName = new Map();
  for (const [id, name, groupId, volume, capacity] of raw.types) {
    const g = raw.groups[groupId] || ['', 0];
    const t = { id, name, groupId, groupName: g[0], categoryId: g[1], volume, capacity };
    byId.set(id, t);
    byName.set(name.toLowerCase(), t);
  }
  typeCache = { byId, byName, groups: raw.groups };
  return typeCache;
}

function resetCaches() {
  typeCache = null;
}

module.exports = { ensureStatic, buildFromFolder, loadTypes, resetCaches };
