// Where everything lives. The whole app, including every byte of data it
// downloads or produces, stays under this one folder.
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

// Run from source, data sits in ./data beside the code. Installed, the code is
// inside a read-only archive, so data goes to the user's profile instead
// (%APPDATA%\EVE Tool\data on Windows) and survives updates and uninstalls.
function packagedDataDir() {
  try {
    const { app } = require('electron');
    if (app && app.isPackaged) return path.join(app.getPath('appData'), 'EVE Tool', 'data');
  } catch {
    /* plain node: the CLI and the tests */
  }
  return null;
}

const PACKAGED_DATA = packagedDataDir();
const DATA = process.env.ESP_DATA_DIR || PACKAGED_DATA || path.join(ROOT, 'data');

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
  // EVE login client ID. Beside the code when run from source (git-ignored),
  // in the data folder when installed.
  config: PACKAGED_DATA ? path.join(DATA, 'config.json') : path.join(ROOT, 'config.json'),
  universe: path.join(dirs.static, 'universe.json'),
  types: path.join(dirs.static, 'types.json'),
  meta: path.join(dirs.static, 'meta.json'),
};

function ensureDirs() {
  // Not dirs.root: that is the code, read-only inside the installed app.
  for (const [name, d] of Object.entries(dirs)) if (name !== 'root') fs.mkdirSync(d, { recursive: true });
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
