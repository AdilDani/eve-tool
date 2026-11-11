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

for (const b of document.querySelectorAll('#appnav button')) b.addEventListener('click', () => showView(b.dataset.view));
window.addEventListener('DOMContentLoaded', () => {
  let last = 'sell';
  try {
    last = localStorage.getItem('evetool.view') || 'sell';
  } catch {
    /* default */
  }
  showView(last);
});
