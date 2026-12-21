// The only bridge between the pages (main window and overlay) and the main
// process: a fixed list of requests and events, nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const REQUESTS = new Set([
  // Sell Planner
  'settings:get', 'settings:set', 'plan:run', 'runs:list', 'runs:get', 'map:get', 'app:info', 'claude:review', 'claude:mode', 'claude:copyRequest', 'claude:pasteReply', 'run:openFolder', 'run:openReport', 'open:external',
  // Exploration log
  'logger:state', 'logger:start', 'logger:resume', 'logger:end', 'logger:act', 'logger:select', 'logger:startCan', 'logger:answer', 'logger:assignLoot', 'logger:sessions', 'logger:setSystem', 'logger:paste',
  // Settings, overlay
  'tool:settings', 'tool:saveSettings', 'tool:setHotkey', 'tool:resetHotkeys', 'tool:dismissReminder', 'tool:openDataFolder', 'tool:openDict', 'tool:pickChatDir',
  'overlay:set', 'overlay:show', 'overlay:size', 'overlay:resetPosition',
  // Stats and the optional EVE login
  'stats:get', 'stats:export', 'sso:status', 'sso:setClientId', 'sso:login', 'sso:logout',
]);
const EVENTS = new Set(['plan:progress', 'review:updated', 'logger:state', 'logger:toast']);

// Which parts of the app are on, from main's features.js via the command line.
const featureArg = process.argv.find((a) => a.startsWith('--eve-tool-features='));
const features = featureArg ? featureArg.split('=')[1].split(',').filter(Boolean) : [];

contextBridge.exposeInMainWorld('esp', {
  inApp: true,
  features: { explorer: features.includes('explorer') },
  invoke: (name, payload) => {
    if (!REQUESTS.has(name)) return Promise.reject(new Error(`Unknown request: ${name}`));
    return ipcRenderer.invoke(name, payload);
  },
  on: (name, fn) => {
    if (!EVENTS.has(name)) return;
    ipcRenderer.on(name, (_event, payload) => fn(payload));
  },
});
