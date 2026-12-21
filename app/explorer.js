// The exploration side of the app, in the main process: database, clipboard
// watcher, chat-log watcher, global hotkeys and the overlay window.
//
// EVE rule: nothing here ever sends input to the game. It reads the
// clipboard, reads EVE's log files, calls ESI, and listens to your keys.
const { BrowserWindow, clipboard, globalShortcut, ipcMain, screen, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { dirs } = require('../planner/paths');
const { ensureStatic, loadTypes } = require('../planner/static');
const { loadUniverse } = require('../planner/universe');
const { open, getMeta, setMeta } = require('../logger/db');
const { ExplorationLog } = require('../logger/store');
const { classify } = require('../logger/clipboard');
const { ChatLogWatcher, defaultLogDir } = require('../logger/chatlog');
const { makeValuer } = require('../logger/valuation');
const toolSettings = require('../logger/settings');

const DICT_FILE = path.join(dirs.data, 'containers.json');
const DB_FILE = path.join(dirs.data, 'exploration.sqlite');

class Explorer {
  constructor({ getMainWindow }) {
    this.getMainWindow = getMainWindow;
    this.overlay = null;
    this.toasts = [];
    this.activity = []; // last things that happened, for the Explore tab
    this.hotkeyProblems = {};
    this.chatStatus = { ok: false, text: 'Starting' };
    this.lastClip = null;
    this.uni = null;
    this.types = null;
    this.sso = null; // set by attachSso
  }

  // ---------- start ----------
  // The window asks for state as soon as it loads, but on a first run start()
  // waits for the map download. Requests are registered at once and wait for
  // start() to finish, instead of failing with "no handler registered".
  async start() {
    let markReady;
    this.ready = new Promise((resolve) => (markReady = resolve));
    this.registerIpc();
    try {
      await this.startInner();
    } finally {
      markReady();
    }
  }

  async startInner() {
    this.settings = toolSettings.load();
    this.dict = this.loadDict();
    this.db = open(DB_FILE);
    try {
      await ensureStatic();
      this.uni = loadUniverse();
      this.types = loadTypes();
    } catch (err) {
      this.note(`Map data missing: ${err.message}. Plan a sale once to download it.`, 'warn');
    }
    const uni = this.uni;
    this.log = new ExplorationLog({
      db: this.db,
      resolveSystem: (name) => this.resolveSystem(name),
      typeOf: (name) => {
        if (!this.types) return null;
        const t = this.types.byName.get(String(name).toLowerCase());
        return t ? { id: t.id, name: t.name } : null;
      },
      valueOf: uni ? makeValuer({ db: this.db, uni, hubs: () => this.settings.hubs, sessionStart: () => (this.log.session() || {}).started_at }) : null,
      onChange: () => this.scheduleBroadcast(),
    });
    if (this.settings.manualSystem && !this.log.lastSystem) this.log.setSystem(this.resolveSystem(this.settings.manualSystem), 'manual');

    this.chat = new ChatLogWatcher({
      dir: this.settings.chatLogDir || defaultLogDir(),
      onSystem: (c) => this.onSystemSeen(c.system, 'chatlog', c.initial),
      onStatus: (s) => (this.chatStatus = s),
    });
    this.chat.start();
    this.chatStatusTimer = setInterval(() => {
      const s = this.chat.status();
      if (s.text !== this.chatStatus.text) {
        this.chatStatus = s;
        this.scheduleBroadcast();
      }
    }, 10000);

    this.lastClip = clipboard.readText(); // what was there before the app started is not new
    this.clipTimer = setInterval(() => this.pollClipboard(), 300);

    this.registerHotkeys();
    if (this.settings.overlay.visible) this.openOverlay();
  }

  stop() {
    clearInterval(this.clipTimer);
    clearInterval(this.chatStatusTimer);
    if (this.chat) this.chat.stop();
    globalShortcut.unregisterAll();
    try {
      this.db.close();
    } catch {
      /* closing twice is harmless */
    }
  }

  resolveSystem(name) {
    if (!this.uni || !name) return null;
    const s = this.uni.system(name);
    return s ? { id: s.id, name: s.name, sec: s.dsec, region: this.uni.regionName(s.regionId) } : null;
  }

  onSystemSeen(name, source, initial = false) {
    const sys = this.resolveSystem(name);
    if (!sys) return;
    const msg = this.log.setSystem(sys, source);
    if (msg && !initial) this.toast(msg, 'system');
  }

  // From the optional EVE login: system changes, and pause while docked.
  onSsoLocation(loc) {
    if (this.uni && loc.systemId) {
      const s = this.uni.system(loc.systemId);
      if (s) this.onSystemSeen(s.name, 'esi');
    }
    const session = this.log.session();
    if (!session) return;
    if (loc.docked && session.status === 'active') this.toast(this.log.setPaused(true, 'docked').toast, 'session');
    else if (!loc.docked && session.status === 'paused') {
      const last = this.db.prepare('select reason from pauses where session_id = ? and ended_at is null order by id desc limit 1').get(session.id);
      if (last && last.reason === 'docked') this.toast(this.log.setPaused(false, 'undocked').toast, 'session');
    }
  }

  // ---------- container dictionary ----------
  loadDict() {
    if (!fs.existsSync(DICT_FILE)) fs.copyFileSync(path.join(__dirname, '..', 'logger', 'containers.default.json'), DICT_FILE);
    try {
      return JSON.parse(fs.readFileSync(DICT_FILE, 'utf8'));
    } catch {
      return require('../logger/containers.default.json');
    }
  }

  saveDict() {
    fs.writeFileSync(DICT_FILE, JSON.stringify(this.dict, null, 2));
  }

  // ---------- clipboard ----------
  pollClipboard() {
    let text;
    try {
      text = clipboard.readText();
    } catch {
      return;
    }
    if (!text || text === this.lastClip) return;
    this.lastClip = text;
    if (this.settings.clipboardPaused) return;
    if (text.length > 200000) return;
    const result = classify(text, { dict: this.dict, knownType: (n) => !!(this.types && this.types.byName.has(String(n).toLowerCase())) });
    if (result.kind === 'other') return;
    try {
      const msg = this.log.capture(result);
      if (msg) this.toast(msg, result.kind);
    } catch (err) {
      this.toast(`Could not log that copy: ${err.message}`, 'warn');
    }
  }

  // ---------- hotkeys ----------
  registerHotkeys() {
    globalShortcut.unregisterAll();
    this.hotkeyProblems = {};
    for (const [action] of toolSettings.ACTIONS) {
      const acc = this.settings.hotkeys[action];
      if (!acc) continue;
      const problem = toolSettings.checkAccelerator(acc);
      if (problem) {
        this.hotkeyProblems[action] = problem;
        continue;
      }
      let ok = false;
      try {
        ok = globalShortcut.register(acc, () => this.act(action, 'hotkey'));
      } catch (err) {
        this.hotkeyProblems[action] = `Not a valid shortcut (${err.message})`;
        continue;
      }
      if (!ok) this.hotkeyProblems[action] = 'Taken by another program';
    }
  }

  act(action, source) {
    try {
      const msg = action === 'undo' ? this.log.undo() : this.log.act(action);
      this.toast(msg, action);
      if (action === 'pause') this.checkReminder();
    } catch (err) {
      this.toast(err.message, 'warn');
    }
    void source;
  }

  // ---------- toasts, activity, state ----------
  toast(text, kind = 'info') {
    if (!text) return;
    const t = { id: Date.now() + Math.random(), text, kind, at: Date.now() };
    this.toasts = [...this.toasts, t].slice(-4);
    this.activity = [t, ...this.activity].slice(0, 60);
    this.send('logger:toast', t);
    this.scheduleBroadcast();
  }

  note(text, kind) {
    this.activity = [{ id: Date.now(), text, kind, at: Date.now() }, ...this.activity].slice(0, 60);
  }

  state() {
    const snap = this.log.snapshot();
    return {
      ...snap,
      chat: this.chatStatus,
      clipboardPaused: this.settings.clipboardPaused,
      hotkeys: this.settings.hotkeys,
      hotkeyProblems: this.hotkeyProblems,
      actions: toolSettings.ACTIONS.map(([key, label, tip]) => ({ key, label, tip })),
      canTypes: { relic: Object.keys(this.dict.relic || {}), data: Object.keys(this.dict.data || {}) },
      overlay: this.settings.overlay,
      activity: this.activity.slice(0, 30),
      reminder: this.reminderState(),
      sso: this.sso ? this.sso.status() : { available: false },
    };
  }

  scheduleBroadcast() {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      this.send('logger:state', this.state());
    }, 30);
  }

  send(channel, payload) {
    for (const w of [this.getMainWindow(), this.overlay]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }

  // ---------- demo-recording reminder ----------
  // After the 3rd finished session, then every 10 sessions, until marked done.
  reminderState() {
    const r = this.settings.reminder;
    const completed = getMeta(this.db, 'completedSessions', 0) || 0;
    const due = !r.done && completed >= 3 && (completed - 3) % 10 === 0 && getMeta(this.db, 'reminderDismissedAt', -1) !== completed;
    return { due, done: r.done, videoLocation: r.videoLocation, completed };
  }

  checkReminder() {
    if (this.reminderState().due) this.toast('Reminder: record a 5-minute video of yourself using the tool, so future-you remembers the workflow. See the ? page.', 'reminder');
  }

  // ---------- overlay window ----------
  openOverlay() {
    if (this.overlay && !this.overlay.isDestroyed()) {
      this.overlay.showInactive();
      return;
    }
    if (this.settings.overlay.layout !== 2) this.settings = toolSettings.save({ overlay: { ...this.settings.overlay, layout: 2, bounds: null, collapsed: false } });
    const o = this.settings.overlay;
    const area = screen.getPrimaryDisplay().workArea;
    const bounds = o.bounds || { width: 290, height: 380, x: area.x + area.width - 310, y: area.y + 120 };
    this.overlay = new BrowserWindow({
      ...bounds,
      minWidth: 220,
      minHeight: 110,
      frame: false,
      transparent: true,
      resizable: !o.locked,
      movable: !o.locked,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false, // clicks do not take focus away from EVE (Windows)
      hasShadow: false,
      show: false,
      title: 'EVE Tool overlay',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    this.overlay.setAlwaysOnTop(true, 'screen-saver');
    this.overlay.setOpacity(o.opacity);
    if (o.clickThrough) this.overlay.setIgnoreMouseEvents(true, { forward: true });
    this.overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.overlay.webContents.on('will-navigate', (e) => e.preventDefault());
    this.overlay.loadFile(path.join(__dirname, 'overlay', 'overlay.html'));
    this.overlay.once('ready-to-show', () => this.overlay.showInactive());
    const remember = () => {
      if (!this.overlay || this.overlay.isDestroyed()) return;
      this.saveOverlay({ bounds: this.overlay.getBounds() });
    };
    this.overlay.on('moved', remember);
    this.overlay.on('resized', remember);
    this.overlay.on('closed', () => (this.overlay = null));
  }

  saveOverlay(patch) {
    this.settings = toolSettings.save({ overlay: { ...this.settings.overlay, ...patch } });
    const w = this.overlay;
    if (w && !w.isDestroyed()) {
      const o = this.settings.overlay;
      w.setOpacity(o.opacity);
      w.setResizable(!o.locked);
      w.setMovable(!o.locked);
      w.setIgnoreMouseEvents(!!o.clickThrough, o.clickThrough ? { forward: true } : undefined);
    }
    this.scheduleBroadcast();
  }

  setOverlayVisible(visible) {
    this.settings = toolSettings.save({ overlay: { ...this.settings.overlay, visible } });
    if (visible) this.openOverlay();
    else if (this.overlay && !this.overlay.isDestroyed()) this.overlay.close();
    this.scheduleBroadcast();
  }

  // ---------- requests from the window and the overlay ----------
  registerIpc() {
    const handle = (name, fn) =>
      ipcMain.handle(name, async (_e, payload) => {
        await this.ready;
        return fn(payload);
      });
    handle('logger:state', () => this.state());
    handle('logger:start', () => this.toast(this.log.startSession().toast, 'session'));
    handle('logger:resume', (id) => this.toast(this.log.resumeSession(id || null).toast, 'session'));
    handle('logger:end', () => {
      const r = this.log.endSession();
      this.toast(r.toast, 'session');
      if (this.sso && this.sso.tokens) {
        this.sso
          .afterSession(r.id)
          .then((a) => a && this.toast(a.missing ? `Asset check: ${a.missing} of ${a.types} looted item types not found in your assets (ESI is up to an hour behind)` : `Asset check: all ${a.types} looted item types are in your assets`, 'session'))
          .catch(() => {});
      }
      this.checkReminder();
      return r;
    });
    handle('logger:act', (action) => this.act(String(action), 'click'));
    handle('logger:select', (id) => this.log.select(Number(id)));
    handle('logger:startCan', ({ base, kind }) => this.toast(this.log.startContainer(String(base), kind === 'data' ? 'data' : 'relic'), 'startCan'));
    handle('logger:answer', ({ type, answer }) => {
      const res = this.log.answer(String(type), String(answer));
      if (res && res.answer === 'yes') this.dict.yes = { ...(this.dict.yes || {}), [res.type]: (this.log.snapshot().site || {}).kind || 'relic' };
      if (res && res.answer === 'no') this.dict.no = [...new Set([...(this.dict.no || []), res.type])];
      if (res) this.saveDict();
      if (res && res.answer === 'yes' && this.lastClip) {
        // Read the same copy again so the new container lands on the checklist.
        const again = classify(this.lastClip, { dict: this.dict });
        if (again.kind === 'objects') this.toast(this.log.capture(again), 'objects');
      }
    });
    handle('logger:assignLoot', ({ lootId, containerId }) => this.log.assignLoot(Number(lootId), containerId ? Number(containerId) : null));
    handle('logger:sessions', () => this.log.listSessions(50));
    handle('logger:setSystem', (name) => {
      const sys = this.resolveSystem(String(name || ''));
      if (!sys) throw new Error(`No system called "${name}".`);
      this.settings = toolSettings.save({ manualSystem: sys.name });
      this.toast(this.log.setSystem(sys, 'manual') || `Already in ${sys.name}`, 'system');
    });
    handle('logger:paste', (text) => {
      // The same as a copy in EVE, for pasting into the Explore tab by hand.
      const result = classify(String(text || ''), { dict: this.dict, knownType: (n) => !!(this.types && this.types.byName.has(String(n).toLowerCase())) });
      if (result.kind === 'other') throw new Error('Not a probe scan, d-scan or cargo copy.');
      this.toast(this.log.capture(result), result.kind);
    });
    handle('tool:settings', () => ({ ...this.settings, actions: toolSettings.ACTIONS, hotkeyProblems: this.hotkeyProblems, chatLogDirDefault: defaultLogDir(), dictFile: DICT_FILE, dbFile: DB_FILE, dataDir: dirs.data }));
    handle('tool:saveSettings', (patch) => {
      const allowed = {};
      for (const k of ['clipboardPaused', 'hubs', 'chatLogDir', 'tourDone']) if (patch && k in patch) allowed[k] = patch[k];
      if (patch && patch.reminder) allowed.reminder = { done: !!patch.reminder.done, videoLocation: String(patch.reminder.videoLocation || '').slice(0, 500) };
      this.settings = toolSettings.save(allowed);
      if ('chatLogDir' in allowed) this.chat.setDir(allowed.chatLogDir || defaultLogDir());
      this.scheduleBroadcast();
      return this.settings;
    });
    handle('tool:setHotkey', ({ action, accelerator }) => {
      const problem = toolSettings.checkAccelerator(accelerator);
      if (problem) throw new Error(problem);
      const taken = Object.entries(this.settings.hotkeys).find(([a, acc]) => a !== action && acc && acc === accelerator);
      if (taken) throw new Error(`Already used for ${toolSettings.ACTIONS.find((x) => x[0] === taken[0])[1]}`);
      this.settings = toolSettings.save({ hotkeys: { ...this.settings.hotkeys, [action]: accelerator || '' } });
      this.registerHotkeys();
      this.scheduleBroadcast();
      return { problems: this.hotkeyProblems };
    });
    handle('tool:resetHotkeys', () => {
      this.settings = toolSettings.save({ hotkeys: toolSettings.DEFAULTS.hotkeys });
      this.registerHotkeys();
      this.scheduleBroadcast();
    });
    handle('tool:dismissReminder', () => setMeta(this.db, 'reminderDismissedAt', getMeta(this.db, 'completedSessions', 0)));
    handle('overlay:set', (patch) => {
      const p = {};
      for (const k of ['opacity', 'locked', 'clickThrough', 'collapsed']) if (patch && k in patch) p[k] = k === 'opacity' ? Math.min(1, Math.max(0.3, Number(patch[k]) || 0.9)) : !!patch[k];
      this.saveOverlay(p);
      if (this.overlay && !this.overlay.isDestroyed() && 'collapsed' in p) {
        const b = this.overlay.getBounds();
        if (p.collapsed) {
          this.saveOverlay({ expandedHeight: b.height });
          this.overlay.setBounds({ ...b, height: 134 });
        } else this.overlay.setBounds({ ...b, height: this.settings.overlay.expandedHeight || 380 });
      }
    });
    handle('overlay:show', (visible) => this.setOverlayVisible(!!visible));
    // Resizing from the overlay's corner grip (frameless see-through windows
    // cannot be resized from their edges on Windows).
    handle('overlay:size', ({ width, height }) => {
      const w = this.overlay;
      if (!w || w.isDestroyed() || this.settings.overlay.locked) return;
      const b = w.getBounds();
      w.setBounds({ ...b, width: Math.round(Math.min(900, Math.max(220, width))), height: Math.round(Math.min(1200, Math.max(110, height))) });
      clearTimeout(this.sizeSave);
      this.sizeSave = setTimeout(() => this.saveOverlay({ bounds: w.getBounds() }), 400);
    });
    handle('overlay:resetPosition', () => {
      this.saveOverlay({ bounds: null });
      if (this.overlay && !this.overlay.isDestroyed()) this.overlay.close();
      setTimeout(() => this.openOverlay(), 200);
    });
    handle('tool:openDataFolder', () => shell.openPath(dirs.data));
    handle('tool:openDict', () => shell.openPath(DICT_FILE));
    handle('tool:pickChatDir', async () => {
      const res = await dialog.showOpenDialog(this.getMainWindow(), { properties: ['openDirectory'], defaultPath: this.chat.dir });
      return res.canceled ? null : res.filePaths[0];
    });
  }
}

module.exports = { Explorer, DB_FILE };
