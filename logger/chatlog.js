// Knows which system you are in by reading EVE's own Local chat log.
// EVE writes "[ 2026.11.11 12:38:56 ] EVE System > Channel changed to Local : Rens"
// each time you jump. Needs "Log chat to file" on in EVE's settings.
// Read only: the game is never touched.
const fs = require('fs');
const os = require('os');
const path = require('path');

const LINE = /\[\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\]\s*EVE System\s*>\s*Channel changed to Local\s*:\s*(.+?)\s*\*?\s*$/;
const LISTENER = /Listener:\s*(.+?)\s*$/m;

// Where EVE keeps its chat logs on this machine (Documents may be moved
// into OneDrive).
function defaultLogDir() {
  const home = os.homedir();
  const candidates = [path.join(home, 'Documents', 'EVE', 'logs', 'Chatlogs'), path.join(home, 'OneDrive', 'Documents', 'EVE', 'logs', 'Chatlogs')];
  return candidates.find((d) => fs.existsSync(d)) || candidates[0];
}

// EVE writes UTF-16 with a byte-order mark before every line.
function decode(buf) {
  const utf16 = buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf.length > 3 && buf[1] === 0 && buf[3] === 0));
  const text = utf16 ? buf.toString('utf16le') : buf.toString('utf8');
  return text.replace(/﻿/g, '');
}

// All system changes in a piece of log text: [{ at (ms, EVE time = UTC), system }]
function parseChanges(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) out.push({ at: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), system: m[7].trim() });
  }
  return out;
}

class ChatLogWatcher {
  // onSystem({ system, at, listener, file }) is called for each change seen
  // after start, and once at start with the last known system.
  constructor({ dir = defaultLogDir(), onSystem, onStatus = () => {}, intervalMs = 1000, maxAgeMs = 24 * 3600 * 1000 } = {}) {
    Object.assign(this, { dir, onSystem, onStatus, intervalMs, maxAgeMs });
    this.files = new Map(); // file -> { offset, listener, mtime }
    this.timer = null;
    this.last = null;
  }

  status() {
    if (!fs.existsSync(this.dir)) return { ok: false, text: `EVE chat logs not found in ${this.dir}. In EVE: Settings > Chat > turn on "Log chat to file", then set the folder in Settings here if it is somewhere else.` };
    const recent = this.localFiles();
    if (!recent.length) return { ok: false, text: 'No Local chat log from the last day. Is "Log chat to file" on in EVE (Settings > Chat)? It applies from the next login.' };
    return { ok: true, text: this.last ? `Following Local: ${this.last.system}${this.last.listener ? ` (${this.last.listener})` : ''}` : 'Watching the Local chat log' };
  }

  localFiles() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => /^Local_\d{8}_\d{6}(_\d+)?\.txt$/i.test(n));
    } catch {
      return [];
    }
    const cutoff = Date.now() - this.maxAgeMs;
    return names
      .map((n) => {
        const file = path.join(this.dir, n);
        try {
          return { file, mtime: fs.statSync(file).mtimeMs, size: fs.statSync(file).size };
        } catch {
          return null;
        }
      })
      .filter((f) => f && f.mtime >= cutoff)
      .sort((a, b) => a.mtime - b.mtime);
  }

  // Reads what was added to each Local log since the last look.
  poll(initial = false) {
    const changes = [];
    for (const f of this.localFiles()) {
      let state = this.files.get(f.file);
      if (!state) {
        state = { offset: 0, listener: null };
        this.files.set(f.file, state);
      }
      if (f.size <= state.offset) continue;
      let buf;
      try {
        const fd = fs.openSync(f.file, 'r');
        buf = Buffer.alloc(f.size - state.offset);
        fs.readSync(fd, buf, 0, buf.length, state.offset);
        fs.closeSync(fd);
      } catch {
        continue;
      }
      // Stay on a whole UTF-16 character.
      const usable = buf.length - (buf.length % 2);
      const text = decode(buf.subarray(0, usable));
      state.offset += usable;
      if (!state.listener) {
        const m = LISTENER.exec(text);
        if (m) state.listener = m[1];
      }
      for (const c of parseChanges(text)) changes.push({ ...c, listener: state.listener, file: f.file });
    }
    changes.sort((a, b) => a.at - b.at);
    if (!changes.length) return;
    const latest = changes[changes.length - 1];
    if (initial) {
      // On start, only the current system matters, not the whole history.
      this.last = latest;
      this.onSystem({ ...latest, initial: true });
      return;
    }
    for (const c of changes) {
      this.last = c;
      this.onSystem(c);
    }
  }

  start() {
    this.poll(true);
    this.onStatus(this.status());
    this.timer = setInterval(() => {
      try {
        this.poll(false);
      } catch {
        /* a log being rotated mid-read is retried next second */
      }
    }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setDir(dir) {
    this.stop();
    this.dir = dir;
    this.files.clear();
    this.start();
  }
}

module.exports = { ChatLogWatcher, parseChanges, decode, defaultLogDir };
