// Settings for the exploration side: hotkeys, overlay, clipboard watcher,
// prices, chat-log folder, reminders. Saved in data/tool-settings.json.
const { files, readJson, writeJson } = require('../planner/paths');
const path = require('path');

const FILE = path.join(path.dirname(files.settings), 'tool-settings.json');

const ACTIONS = [
  ['cleared', 'Cleared', 'The container is opened and looted'],
  ['failed', 'Hack failed', 'A hack attempt failed; the container can still be opened'],
  ['lost', 'Lost', 'The hack failed and the container blew up'],
  ['skip', 'Skip', 'Leave this container'],
  ['siteDone', 'Site done', 'Close the site; containers left are marked as left'],
  ['pause', 'Pause', 'Pause or resume the session timer'],
];

const DEFAULTS = {
  hotkeys: {
    cleared: 'Control+Shift+1',
    failed: 'Control+Shift+2',
    lost: 'Control+Shift+3',
    skip: 'Control+Shift+4',
    siteDone: 'Control+Shift+5',
    pause: 'Control+Shift+6',
  },
  clipboardPaused: false,
  overlay: { visible: true, bounds: null, opacity: 0.92, locked: false, clickThrough: false, collapsed: false },
  hubs: ['Rens', 'Jita'],
  chatLogDir: null,
  manualSystem: null,
  tourDone: false,
  reminder: { done: false, videoLocation: '', lastShownAt: 0 },
};

function load() {
  const saved = readJson(FILE, {});
  return {
    ...DEFAULTS,
    ...saved,
    hotkeys: { ...DEFAULTS.hotkeys, ...(saved.hotkeys || {}) },
    overlay: { ...DEFAULTS.overlay, ...(saved.overlay || {}) },
    reminder: { ...DEFAULTS.reminder, ...(saved.reminder || {}) },
  };
}

function save(patch) {
  const cur = load();
  const next = { ...cur, ...patch };
  for (const k of ['hotkeys', 'overlay', 'reminder']) if (patch[k]) next[k] = { ...cur[k], ...patch[k] };
  writeJson(FILE, next);
  return next;
}

// Keys EVE uses all the time, or that would break typing in chat.
const BLOCKED = /^(Tab|Enter|Return|Space|Escape|Backspace|F[1-8]|[A-Za-z0-9])$/;

// Checks one shortcut. Returns a problem as text, or null when fine.
function checkAccelerator(acc) {
  if (!acc) return null; // no shortcut: allowed, the action stays on the overlay button
  const parts = acc.split('+');
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (!key) return 'No key';
  if (/^(Tab)$/i.test(key)) return 'Tab is used by EVE';
  if (/^F[1-8]$/.test(key) && !mods.length) return `${key} activates a module in EVE`;
  if (!mods.length && BLOCKED.test(key)) return 'Needs Ctrl, Alt or Shift, or it would fire while you type in chat';
  if (mods.length === 1 && mods[0] === 'Shift' && /^[A-Za-z0-9]$/.test(key)) return 'Shift plus a letter or number would fire while you type';
  return null;
}

module.exports = { FILE, ACTIONS, DEFAULTS, load, save, checkAccelerator };
