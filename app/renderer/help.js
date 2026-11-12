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

      h('h2', { class: 'label' }, 'The four keys you use'),
      h('table', { class: 'xtable' }, h('tbody', null,
        [['cleared', 'Cleared', 'The can is opened and looted'], ['failed', 'Failed', 'A hack try failed, the can is still there'], ['lost', 'Lost', 'The hack failed and the can blew up (counts that failed try, so press only this)'], ['siteDone', 'Site done', 'You are finished with this site']].map(([a, label, tip]) => h('tr', null, h('td', null, h('code', null, key(a))), h('td', null, h('b', null, label)), h('td', { class: 'muted' }, tip))),
      )),
      h('p', { class: 'small' }, `Rarely needed: ${key('pause')} pauses the timer (also Pause on the overlay), ${key('skip')} skips the current can (also "skip" on the overlay). Undo on the overlay takes back the last press.`),

      h('h2', { class: 'label' }, 'One site, step by step'),
      h('ol', { class: 'steps' },
        h('li', null, h('b', null, 'Probe scanner: Ctrl+A, Ctrl+C. '), 'Saves the signatures. Once a relic or data site is scanned to 100%, the overlay names it and offers its can types.'),
        h('li', null, h('b', null, 'Cargo: Ctrl+A, Ctrl+C once, '), 'before the first can. That is the starting point for loot.'),
        h('li', null, h('b', null, 'At a can: click its type on the overlay '), '(Debris, Rubble, Remains, Ruins; or Info Shard, Com Tower, Mainframe, Databank). It becomes the "Now" can.'),
        h('li', null, h('b', null, `Hack it, then press ${key('cleared')}, ${key('failed')} or ${key('lost')}. `), 'Each press logs one thing.'),
        h('li', null, h('b', null, 'After looting, copy the cargo again. '), 'The new items become the loot of that can, valued at Rens and Jita buy prices.'),
        h('li', null, h('b', null, `${key('siteDone')} when the site is done. `), 'Jumping to another system also closes it.'),
      ),
      h('p', { class: 'small' }, 'Optional: if your directional scanner shows the cans while you are in the site, copying it (Ctrl+A, Ctrl+C) fills in the list of cans for you, closest first.'),

      h('h2', { class: 'label' }, 'What each copy does'),
      h('table', { class: 'xtable' },
        h('tbody', null,
          h('tr', null, h('td', null, h('b', null, 'Probe scanner')), h('td', { class: 'muted' }, 'Signatures for the current system: ID, group, site name, signal. A 100% relic or data site names the next site.')),
          h('tr', null, h('td', null, h('b', null, 'Directional scan')), h('td', { class: 'muted' }, 'Only used when it lists cans: they become the list of cans for the site. A d-scan with no cans is ignored.')),
          h('tr', null, h('td', null, h('b', null, 'Cargo (list view)')), h('td', { class: 'muted' }, 'Compared with the last cargo copy. New items become loot. Probes picked back up are not counted as loot.')),
          h('tr', null, h('td', null, h('b', null, 'Anything else')), h('td', { class: 'muted' }, 'Ignored.')),
        ),
      ),

      h('h2', { class: 'label' }, 'The overlay'),
      h('ul', { class: 'steps' },
        h('li', null, 'Drag the top bar to move it; drag the bottom-right corner to resize it. Undo takes back the last press, Pause stops the timer, the dash shrinks it to the keys only.'),
        h('li', null, 'The two numbers next to the site name: loot value of this site / of this session.'),
        h('li', null, 'Lock its position, change its opacity or make it click-through in Settings.'),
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
  ['explore', 'The overlay', 'The small window over EVE. When you start a can, click its type there. Then Ctrl+Shift+1 Cleared, 2 Failed, 3 Lost, 5 Site done.'],
  ['help', 'Copies', 'In EVE, Ctrl+A then Ctrl+C in the probe scanner or your cargo. The app picks each copy up by itself and shows a short note on the overlay.'],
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
