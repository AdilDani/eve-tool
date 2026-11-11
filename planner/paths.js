// Where everything lives. The whole app, including every byte of data it
// downloads or produces, stays under this one folder.
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const DATA = process.env.ESP_DATA_DIR || path.join(ROOT, 'data');

const dirs = {
  root: ROOT,
  data: DATA,
  static: path.join(DATA, 'static'), // map, stations, item names: downloaded once
  cache: path.join(DATA, 'cache'), // market orders, price history, kill digests
  runs: path.join(DATA, 'runs'), // one folder per plan
};

const files = {
  settings: path.join(DATA, 'settings.json'),
  intel: path.join(DATA, 'intel.json'),
  fees: path.join(DATA, 'fees.json'), // your standings and any exact per-station broker fees
  universe: path.join(dirs.static, 'universe.json'),
  types: path.join(dirs.static, 'types.json'),
  meta: path.join(dirs.static, 'meta.json'),
};

function ensureDirs() {
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value, pretty = true) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, pretty ? 2 : 0));
  fs.renameSync(tmp, file);
}

module.exports = { dirs, files, ensureDirs, readJson, writeJson };
