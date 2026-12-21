// Electron main process: one window, the planner behind it.
const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');
const { features, featureArgs } = require('./features');
const fs = require('fs');
const path = require('path');
const { handlers } = require('./handlers');
const { openReview, buildRequest } = require('./claude');
const { dirs, ensureDirs } = require('../planner/paths');
const { pruneCache } = require('../planner/http');

let win = null;
let explorer = null;

// One copy of the app at a time: a second start just brings the window forward.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
const watched = new Map(); // review file -> run id

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Claude writes its verdict to data/runs/<id>/review.md; tell the window
// when that file appears or changes.
function watchReview(runId, file) {
  if (watched.has(file)) return;
  watched.set(file, runId);
  fs.watchFile(file, { interval: 2000 }, (cur, prev) => {
    if (cur.size > 0 && cur.mtimeMs !== prev.mtimeMs) send('review:updated', { id: runId });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0c1015',
    title: 'EVE Tool',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: featureArgs(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => {
    win = null;
    app.quit(); // closing the main window closes the overlay too
  });
}

function registerIpc() {
  for (const [name, fn] of Object.entries(handlers)) {
    ipcMain.handle(name, (_event, payload) => (name === 'plan:run' ? fn(payload, (e) => send('plan:progress', e)) : fn(payload)));
  }
  // Installed copies only ever copy a request: the app must not start an AI
  // agent on someone else's computer. Launching Claude Code in a terminal is
  // kept for running from source, where the project and its skill exist.
  ipcMain.handle('claude:mode', () => (app.isPackaged ? 'copy' : 'terminal'));
  ipcMain.handle('claude:copyRequest', (_event, payload) => {
    clipboard.writeText(buildRequest(payload && payload.runId, payload && payload.option));
    return { ok: true };
  });
  ipcMain.handle('claude:review', async (_event, payload) => {
    if (app.isPackaged) throw new Error('Not available in the installed app.');
    const res = await openReview(payload && payload.runId, payload && payload.option);
    watchReview(String(payload.runId), res.reviewFile);
    return { ok: true, terminal: res.terminal };
  });
  // Saves the assistant's answer, copied by the user, as the plan's review.
  ipcMain.handle('claude:pasteReply', (_event, runId) => {
    const id = path.basename(String(runId || ''));
    const dir = path.join(dirs.runs, id);
    if (!id || !fs.existsSync(path.join(dir, 'plan.json'))) throw new Error('That plan is no longer on disk.');
    const text = clipboard.readText().trim();
    if (!text) throw new Error('The clipboard is empty. Copy the assistant\'s answer first.');
    fs.writeFileSync(path.join(dir, 'review.md'), `${text}\n`, 'utf8');
    return { ok: true };
  });
  ipcMain.handle('run:openFolder', async (_event, id) => {
    const dir = path.join(dirs.runs, path.basename(String(id || '')));
    if (fs.existsSync(dir)) await shell.openPath(dir);
    return true;
  });
  ipcMain.handle('run:openReport', async (_event, id) => {
    const file = path.join(dirs.runs, path.basename(String(id || '')), 'report.html');
    if (!fs.existsSync(file)) throw new Error('This plan has no report (plans made before reports existed do not).');
    await shell.openPath(file);
    return true;
  });
  ipcMain.handle('open:external', async (_event, url) => {
    // Links in a review open in the normal browser, and only web links.
    if (typeof url === 'string' && /^https:\/\/[^\s]+$/i.test(url)) await shell.openExternal(url);
    return true;
  });
}

app.whenReady().then(() => {
  ensureDirs();
  try {
    pruneCache();
  } catch {
    /* a locked cache file is not worth failing the start for */
  }
  registerIpc();
  createWindow();
  // The Exploration Logger (clipboard watcher, hotkeys, overlay, stats, EVE
  // login) only starts where it is switched on: see features.js.
  if (features.explorer) {
    const { Explorer } = require('./explorer');
    const { registerStats } = require('./stats');
    const { Sso } = require('../logger/sso');
    explorer = new Explorer({ getMainWindow: () => win });
    explorer
      .start()
      .then(() => {
        registerStats({ db: explorer.db, getHubs: () => explorer.settings.hubs });
        explorer.sso = new Sso({ db: explorer.db, onLocation: (loc) => explorer.onSsoLocation(loc), onChange: () => explorer.scheduleBroadcast() });
        explorer.sso.registerIpc();
        explorer.sso.start();
      })
      .catch((err) => console.error('Exploration log failed to start:', err));
  }

  const i = process.argv.indexOf('--smoke');
  if (i !== -1) smokeTest(process.argv[i + 1] || 'smoke', process.argv[i + 2]).finally(() => app.quit());
  const j = process.argv.indexOf('--smoke-explore');
  if (j !== -1) smokeExplore(process.argv[j + 1] || 'smoke').finally(() => app.quit());
});

app.on('will-quit', () => {
  if (explorer) explorer.stop();
  if (explorer && explorer.sso) explorer.sso.stop();
});

// Self-check of the exploration side: `electron . --smoke-explore <outPrefix>`
// Run it with ESP_DATA_DIR pointing at a scratch folder: it writes sample
// copies to the clipboard (and puts back what was there), presses the
// actions, and saves screenshots of the overlay and the Explore tab.
async function smokeExplore(prefix) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = { ok: false };
  const before = clipboard.readText();
  const shoot = async (w, name) => {
    await sleep(400);
    await w.webContents.capturePage();
    await sleep(250);
    fs.writeFileSync(`${prefix}-${name}.png`, (await w.webContents.capturePage()).toPNG());
  };
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    for (let n = 0; n < 60 && !(explorer && explorer.log && explorer.overlay); n++) await sleep(250);
    await sleep(1000);
    explorer.onSystemSeen('X-7OMU', 'chatlog');
    const copy = async (text) => {
      clipboard.writeText(text);
      await sleep(700);
    };
    // The flow without a d-scan: probe scan, cargo, then pick each can's type.
    await copy(`ABC-123	Cosmic Signature	Relic Site	Crumbling Angel Excavation	100,0%	4,32 AU
GHI-789	Cosmic Signature			0,0%	8,1 AU`);
    await copy(`Core Scanner Probe I	8
Nanite Repair Paste	20`);
    explorer.log.startContainer('Remains', 'relic');
    explorer.act('cleared', 'smoke');
    await copy(`Core Scanner Probe I	8
Nanite Repair Paste	20
Thruster Console	40
Intact Armor Plates	2`);
    explorer.log.startContainer('Rubble', 'relic');
    explorer.act('failed', 'smoke');
    explorer.act('lost', 'smoke');
    explorer.log.startContainer('Debris', 'relic');
    explorer.act('failed', 'smoke');
    await sleep(2500); // prices
    const s = explorer.state();
    report.system = s.system && s.system.name;
    report.site = s.site && s.site.name;
    report.containers = s.site && s.site.containers.map((c) => `${c.base}:${c.state}`);
    report.siteIsk = s.site && Math.round(s.site.isk);
    report.questions = s.questions.map((q) => q.type);
    report.chat = s.chat.ok;
    report.hotkeyProblems = s.hotkeyProblems;
    report.overlayFocusable = explorer.overlay.isFocusable();
    await shoot(explorer.overlay, 'overlay');
    // The corner grip asks for a new size; check the window follows.
    await explorer.overlay.webContents.executeJavaScript("window.esp.invoke('overlay:size', { width: 250, height: 300 })");
    await sleep(300);
    const b = explorer.overlay.getBounds();
    report.resizedTo = [b.width, b.height];
    await explorer.overlay.webContents.executeJavaScript("document.getElementById('b-collapse').click(); true");
    await sleep(400);
    await shoot(explorer.overlay, 'overlay-collapsed');
    report.collapsedHeight = explorer.overlay.getBounds().height;
    await win.webContents.executeJavaScript("document.getElementById('tour').hidden = true; document.querySelector('[data-view=explore]').click(); true");
    await shoot(win, 'explore');
    await win.webContents.executeJavaScript("document.querySelector('[data-view=stats]').click(); true");
    await shoot(win, 'stats');
    await win.webContents.executeJavaScript("document.querySelector('[data-view=settings]').click(); true");
    await shoot(win, 'settings');
    await win.webContents.executeJavaScript("document.querySelector('[data-view=help]').click(); true");
    await shoot(win, 'help');
    report.ok = !!(report.site && report.containers && report.containers.length === 3);
  } catch (err) {
    report.error = err.stack;
  } finally {
    clipboard.writeText(before);
  }
  console.log(`SMOKE ${JSON.stringify(report)}`);
}

// Self-check: `electron . --smoke <outPrefix> [loot.txt]`
// Drives the real window the way a person would: pastes the loot file,
// presses Plan sale, waits for the result, then checks that a review file
// written to the plan's folder shows up on screen. Saves screenshots as
// <outPrefix>-plan.png and <outPrefix>-review.png and prints what it saw.
async function smokeTest(prefix, lootFile) {
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    await new Promise((r) => setTimeout(r, 400));
    await win.webContents.capturePage(); // the first capture can return the previous frame
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(`${prefix}-${name}.png`, (await win.webContents.capturePage()).toPNG());
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = { ok: false };
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await sleep(1500);
    report.bridge = await js('!!(window.esp && window.esp.inApp)');
    report.startSystem = await js("document.getElementById('s-start').value");
    if (lootFile) {
      const text = fs.readFileSync(lootFile, 'utf8');
      await js(`document.getElementById('paste').value = ${JSON.stringify(text)}; document.getElementById('plan-btn').click(); true`);
      const seen = new Set();
      for (let n = 0; n < 240; n++) {
        await sleep(500);
        const s = await js("({ busy: document.getElementById('plan-btn').disabled, text: document.getElementById('progress-text').textContent, error: document.getElementById('error').textContent, shown: !document.getElementById('result').hidden })");
        if (s.text) seen.add(s.text.replace(/\d+/g, '#'));
        if (!s.busy) {
          report.error = s.error || null;
          report.resultShown = s.shown;
          break;
        }
      }
      report.progressSeen = [...seen];
      report.cards = await js("document.querySelectorAll('#options .opt').length");
      report.recommended = await js("(document.querySelector('#hero .isk') || {}).textContent || null");
      report.tabs = await js("[...document.querySelectorAll('#tabs button')].map((b) => b.textContent)");
      report.mapSystems = await js('state.map.length');
      await shot('plan');
      await js("document.querySelectorAll('#tabs button')[1].click(); true");
      await sleep(300);
      await js("document.getElementById('map').scrollIntoView({ block: 'center' }); true");
      await sleep(300);
      await shot('route');
      // The second map view, when this plan has one.
      if (await js("!!document.querySelector('.seg button:nth-child(2)') && (document.querySelector('.seg button:nth-child(2)').click(), true)")) {
        await sleep(500);
        await shot('market');
      }
      await js("document.querySelectorAll('#tabs button')[2].click(); true");
      await sleep(500);
      await shot('ship');
      await js("document.querySelectorAll('#tabs button')[0].click(); document.querySelector('#side details').open = true; document.getElementById('main').scrollTop = 520; true");
      await sleep(300);
      await shot('settings');
      await js("document.querySelector('#side details').open = false; true");
      const runId = await js('state.plan && state.plan.id');
      if (runId) {
        // The same watcher the Ask Claude button starts, minus the terminal.
        const file = path.join(dirs.runs, runId, 'review.md');
        watchReview(runId, file);
        await sleep(2500);
        fs.writeFileSync(file, '## Verdict: Go with care\n\nSmoke test review, not written by Claude.\n\n- **Rens**: nothing reported this week\n- Source: https://zkillboard.com/system/30002510/\n');
        for (let n = 0; n < 20 && !report.reviewShown; n++) {
          await sleep(500);
          report.reviewShown = await js("!!document.querySelector('.review h4')");
        }
        await js("document.querySelector('.review') && document.querySelector('.review').scrollIntoView({ block: 'center' }); true");
        await sleep(400);
        await shot('review');
        fs.unlinkSync(file);
      }
    } else {
      await shot('plan');
    }
    report.ok = !report.error && (!lootFile || (report.resultShown && report.cards > 0 && report.reviewShown));
  } catch (err) {
    report.error = err.message;
  }
  // Leave nothing of the test behind in the window's saved state.
  await js("try { localStorage.removeItem('esp.paste'); } catch {} true").catch(() => {});
  console.log(`SMOKE ${JSON.stringify(report)}`);
}

app.on('window-all-closed', () => {
  for (const file of watched.keys()) fs.unwatchFile(file);
  app.quit();
});
