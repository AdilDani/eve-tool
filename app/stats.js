// Stats and export requests from the window.
const { ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { dirs } = require('../planner/paths');
const stats = require('../logger/stats');

function registerStats({ db }) {
  ipcMain.handle('stats:get', async (_e, payload) => {
    const days = payload && Number(payload.days);
    const sinceMs = days > 0 ? Date.now() - days * 86400000 : 0;
    return stats.compute(db, { sinceMs });
  });

  // Writes every table as CSV plus one JSON file with everything, into
  // data/exports/<date-time>/, and opens that folder.
  ipcMain.handle('stats:export', async () => {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const dir = path.join(dirs.data, 'exports', stamp);
    fs.mkdirSync(dir, { recursive: true });
    const all = stats.dump(db);
    for (const [table, rows] of Object.entries(all)) fs.writeFileSync(path.join(dir, `${table}.csv`), stats.toCsv(rows));
    fs.writeFileSync(path.join(dir, 'all.json'), JSON.stringify({ exportedAt: new Date().toISOString(), ...all, stats: stats.compute(db) }, null, 2));
    await shell.openPath(dir);
    return { dir };
  });
}

module.exports = { registerStats };
