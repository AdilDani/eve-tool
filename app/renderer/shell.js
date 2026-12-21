'use strict';

// The top bar: switches between the parts of the app and remembers the last
// one. Each part registers itself with registerView(name, { show }).
const views = {};

function registerView(name, view) {
  views[name] = view;
}

function showView(name) {
  if (!document.getElementById(`view-${name}`)) name = 'sell';
  for (const b of document.querySelectorAll('#appnav button')) b.classList.toggle('on', b.dataset.view === name);
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
  try {
    localStorage.setItem('evetool.view', name);
  } catch {
    /* remembering the tab is a convenience only */
  }
  if (views[name] && views[name].show) views[name].show();
}

// The Exploration Logger's views (Explore, Stats, Settings, ?) exist only where
// it is switched on: app/features.js. The browser preview always has them.
const EXPLORER_VIEWS = ['explore', 'stats', 'settings', 'help'];
const EXPLORER_SCRIPTS = ['explore.js', 'stats-view.js', 'settings-view.js', 'help.js'];
const explorerOn = !api.inApp || !!(api.features && api.features.explorer);

function loadScript(src) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = resolve;
    document.body.append(s);
  });
}

if (!explorerOn) {
  for (const name of EXPLORER_VIEWS) {
    document.querySelector(`#appnav button[data-view="${name}"]`)?.remove();
    document.getElementById(`view-${name}`)?.remove();
  }
}
const ready = explorerOn ? EXPLORER_SCRIPTS.reduce((p, src) => p.then(() => loadScript(src)), Promise.resolve()) : Promise.resolve();

for (const b of document.querySelectorAll('#appnav button')) b.addEventListener('click', () => showView(b.dataset.view));
ready.then(() => {
  let last = 'sell';
  try {
    last = localStorage.getItem('evetool.view') || 'sell';
  } catch {
    /* default */
  }
  showView(last);
});
