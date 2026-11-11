'use strict';

// The ? page: one-page cheat sheet, the demo-video reminder, and the tour.
const HELP = { s: null, state: null };

function renderHelp() {
  const root = $('view-help');
  if (root.hidden || !HELP.s) return;
  const s = HELP.s;
  const key = (a) => (s.hotkeys[a] || 'no key').replace(/Control/g, 'Ctrl');
  const r = (HELP.state && HELP.state.reminder) || { done: s.reminder.done, videoLocation: s.reminder.videoLocation };
  const video = h('input', { type: 'text', value: s.reminder.videoLocation || '', placeholder: 'Where the video is, e.g. D:\\Videos\\eve-tool-demo.mp4' });
  put(
    root,
    h('div', { class: 'page-inner narrow' },
      h('h1', { class: 'page-title' }, 'Cheat sheet'),
      h('p', { class: 'muted' }, 'Everything the exploration side does, on one page. The app only reads your clipboard, EVE\'s log files and the public EVE API, and listens to your hotkeys. It never sends anything to the game.'),

      h('h2', { class: 'label' }, 'The normal flow for one site'),
      h('ol', { class: 'steps' },
        h('li', null, h('b', null, 'Land in a system. '), 'The overlay shows it by itself (from the Local chat log).'),
        h('li', null, h('b', null, 'Probe scanner: Ctrl+A, Ctrl+C. '), 'Saves every signature in the system (spawn stats). Copy again after scanning more.'),
        h('li', null, h('b', null, 'Warp to the site. On grid, d-scan: Ctrl+A, Ctrl+C. '), 'Builds the container checklist, closest first. Without it, the checklist is guessed from the site name (shown in grey).'),
        h('li', null, h('b', null, 'Cargo: Ctrl+A, Ctrl+C once '), 'before the first container (the starting point).'),
        h('li', null, h('b', null, `Hack. Then ${key('cleared')} for Cleared, ${key('failed')} for a failed try, ${key('lost')} if it blew up. `), 'The key applies to the highlighted container; click another in the overlay to change it.'),
        h('li', null, h('b', null, 'After looting, copy the cargo again. '), 'The new items are the loot of the container you just cleared, valued at hub buy prices.'),
        h('li', null, h('b', null, `${key('siteDone')} when the site is done. `), 'Leaving the system also closes it.'),
      ),

      h('h2', { class: 'label' }, 'Hotkeys'),
      h('table', { class: 'xtable' }, h('tbody', null, s.actions.map(([a, label, tip]) => h('tr', null, h('td', null, h('code', null, key(a))), h('td', null, h('b', null, label)), h('td', { class: 'muted' }, tip))))),
      h('p', { class: 'small' }, 'Lost already counts the failed try: on the second fail that blows a container up, press only Lost. Change keys in Settings. ↶ on the overlay undoes the last press.'),

      h('h2', { class: 'label' }, 'What each copy does'),
      h('table', { class: 'xtable' },
        h('tbody', null,
          h('tr', null, h('td', null, h('b', null, 'Probe scanner')), h('td', { class: 'muted' }, 'Signatures for the current system: ID, group, site name, signal. A 100% relic or data site names the next site.')),
          h('tr', null, h('td', null, h('b', null, 'Directional scan')), h('td', { class: 'muted' }, 'Containers on grid (Debris, Rubble, Remains, Ruins; Info Shard, Com Tower, Mainframe, Databank). Unknown objects get a Yes / No / Ignore question in the overlay, asked once.')),
          h('tr', null, h('td', null, h('b', null, 'Cargo (list view)')), h('td', { class: 'muted' }, 'Compared with the last cargo copy. New items become loot. Probes picked back up are not counted as loot.')),
          h('tr', null, h('td', null, h('b', null, 'Anything else')), h('td', { class: 'muted' }, 'Ignored.')),
        ),
      ),

      h('h2', { class: 'label' }, 'The overlay'),
      h('ul', { class: 'steps' },
        h('li', null, 'Drag the top bar to move it, the edges to resize. ◇ locks it, ▾ collapses it, ↶ undoes.'),
        h('li', null, 'Red dot: session running. Amber: paused. Grey: no session (one starts with your first copy or key).'),
        h('li', null, 'Clicking it should not take focus from EVE. If it ever does, use the hotkeys only, or turn on click-through in Settings.'),
        h('li', null, 'EVE must be in Windowed or Fixed Window mode.'),
      ),

      h('h2', { class: 'label' }, 'Remember how this works'),
      h('div', { class: `banner${r.done ? '' : ' amber'}` },
        h('p', null, h('b', null, 'Record a 5-minute video of yourself using the tool, '), 'so future-you remembers the workflow after a break. The app reminds you after your 3rd session, then every 10 sessions, until you mark it done.'),
        h('div', { class: 'inline' }, video,
          h('button', { onclick: () => api.invoke('tool:saveSettings', { reminder: { done: true, videoLocation: video.value } }).then(loadHelp) }, r.done ? 'Save' : 'Done, I recorded it'),
          r.done ? h('button', { class: 'link', onclick: () => api.invoke('tool:saveSettings', { reminder: { done: false, videoLocation: video.value } }).then(loadHelp) }, 'Remind me again') : null,
        ),
        s.reminder.videoLocation ? h('p', { class: 'small' }, 'Your video: ', h('code', null, s.reminder.videoLocation)) : null,
      ),

      h('h2', { class: 'label' }, 'Sell Planner'),
      h('p', { class: 'muted' }, 'In the Sell tab, paste loot from an inventory window and press Plan sale. It compares every station you can reach, the jumps, and gank risk on the way. Each plan is saved with an HTML report and a JSON summary.'),
      h('p', null, h('button', { onclick: () => startTour(true) }, 'Replay the tour')),
    ),
  );
}

async function loadHelp() {
  [HELP.s, HELP.state] = await Promise.all([api.invoke('tool:settings'), api.invoke('logger:state').catch(() => null)]);
  renderHelp();
}

// ---------- first-run tour ----------
const TOUR = [
  ['sell', 'Sell', 'Paste loot from an inventory window and press Plan sale: where to sell, what it pays, the jumps and the risk.'],
  ['explore', 'Explore', 'Your exploration sessions. One starts by itself with your first scan copy or key press; end it here.'],
  ['explore', 'The overlay', 'The small window over EVE shows the system, the site checklist and ISK. Its buttons do the same as the hotkeys (Ctrl+Shift+1 to 6).'],
  ['help', 'Copies', 'In EVE, Ctrl+A then Ctrl+C in the probe scanner, the d-scan or your cargo. The app picks each copy up by itself and shows a short note.'],
  ['stats', 'Stats', 'ISK per hour, fail rates, ISK lost to blown containers, and what spawns where. Export to CSV or JSON.'],
  ['help', '?', 'This cheat sheet. Come back here after a break. The tour can be replayed from Settings or here.'],
];

function startTour(force = false) {
  let i = 0;
  const box = $('tour');
  const show = () => {
    const [view, title, text] = TOUR[i];
    showView(view);
    const btn = document.querySelector(`#appnav [data-view="${view}"]`);
    const r = btn.getBoundingClientRect();
    put(
      box,
      h('div', { class: 'tourcard', style: { left: `${Math.min(window.innerWidth - 360, Math.max(12, r.left))}px`, top: `${r.bottom + 10}px` } },
        h('p', { class: 'small' }, `${i + 1} of ${TOUR.length}`),
        h('h3', null, title),
        h('p', null, text),
        h('div', { class: 'inline' },
          h('button', { class: 'link', onclick: end }, 'Skip'),
          h('button', { class: 'primary-sm', onclick: () => (i + 1 < TOUR.length ? (i++, show()) : end()) }, i + 1 < TOUR.length ? 'Next' : 'Done'),
        ),
      ),
    );
    box.hidden = false;
  };
  const end = () => {
    box.hidden = true;
    api.invoke('tool:saveSettings', { tourDone: true });
    showView('sell');
  };
  void force;
  show();
}

registerView('help', { show: loadHelp });
if (api.inApp) api.invoke('tool:settings').then((s) => !s.tourDone && !navigator.webdriver && setTimeout(() => startTour(), 600));
