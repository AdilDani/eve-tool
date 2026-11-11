// The only bridge between the page and the main process: a fixed list of
// requests and events, nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const REQUESTS = new Set(['settings:get', 'settings:set', 'plan:run', 'runs:list', 'runs:get', 'map:get', 'app:info', 'claude:review', 'run:openFolder', 'run:openReport', 'open:external']);
const EVENTS = new Set(['plan:progress', 'review:updated']);

contextBridge.exposeInMainWorld('esp', {
  inApp: true,
  invoke: (name, payload) => {
    if (!REQUESTS.has(name)) return Promise.reject(new Error(`Unknown request: ${name}`));
    return ipcRenderer.invoke(name, payload);
  },
  on: (name, fn) => {
    if (!EVENTS.has(name)) return;
    ipcRenderer.on(name, (_event, payload) => fn(payload));
  },
});
