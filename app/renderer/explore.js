'use strict';

// Explore tab: start, resume and end sessions; see the current system and
// site; fix loot that was not tied to a container; what happened recently.
const X = { state: null, sessions: [], received: 0 };

const dur = (ms) => {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  return hh ? `${hh} h ${String(mm).padStart(2, '0')} min` : `${mm} min`;
};
const keyName = (acc) => (acc ? acc.replace(/CommandOrControl|Control/g, 'Ctrl') : 'no key');
const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
const when = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function call(name, payload) {
  return api.invoke(name, payload).catch((e) => alert(cleanError(e.message)));
}

function sessionBar(S) {
  const s = S.session;
  const live = s ? s.activeMs + (s.status === 'active' ? Date.now() - X.received : 0) : 0;
  const hours = live / 3600000;
  const facts = s
    ? [h('b', null, `Session ${s.id}`), s.status === 'active' ? 'running' : 'paused', dur(live), `${short(s.isk)} ISK`, hours > 0.05 ? `${short(s.isk / hours)} per hour` : null, `${plural(s.sites, 'site')} done`]
    : [h('b', null, 'No session running'), 'One starts by itself with your first scan copy or key press.'];
  return h(
    'div',
    { class: 'xbar' },
    h('p', { class: 'xfacts' }, facts.filter(Boolean).map((f, i) => [i ? h('span', { class: 'sep' }, '·') : null, f])),
    h(
      'div',
      { class: 'xbtns' },
      h('button', { class: s ? '' : 'primary-sm', title: 'Start a new session now (ends the current one first)', onclick: () => (!s || confirm(`End session ${s.id} and start a new one?`)) && call('logger:start') }, 'Start new session'),
      !s ? h('button', { title: 'Continue the last session as if you never ended it', onclick: () => call('logger:resume') }, 'Resume last session') : null,
      s ? h('button', { title: `Pause or resume the timer (${keyName(S.hotkeys.pause)})`, onclick: () => call('logger:act', 'pause') }, s.status === 'active' ? 'Pause' : 'Resume') : null,
      s ? h('button', { title: 'Finish this session. You can resume it later from the list below.', onclick: () => confirm(`End session ${s.id}?`) && call('logger:end') }, 'End session') : null,
    ),
  );
}

function banners(S) {
  const out = [];
  if (S.reminder && S.reminder.due) {
    out.push(
      h(
        'div',
        { class: 'banner amber' },
        h('b', null, 'Record a 5-minute video of yourself using the tool'),
        ' so future-you remembers the workflow.',
        h('button', { class: 'link', onclick: () => showView('help') }, 'Mark it done on the ? page'),
        h('button', { class: 'link', onclick: () => call('tool:dismissReminder') }, 'Later'),
      ),
    );
  }
  if (S.chat && !S.chat.ok) out.push(h('div', { class: 'banner' }, h('b', null, 'System detection is off. '), S.chat.text));
  const bad = Object.entries(S.hotkeyProblems || {});
  if (bad.length) out.push(h('div', { class: 'banner' }, h('b', null, 'Some hotkeys do not work: '), bad.map(([a, p]) => `${a} (${p})`).join(', '), '. ', h('button', { class: 'link', onclick: () => showView('settings') }, 'Change them in Settings')));
  if (S.clipboardPaused) out.push(h('div', { class: 'banner' }, h('b', null, 'Clipboard watching is paused. '), 'Copies from EVE are ignored until you turn it back on in Settings.'));
  return out;
}

const STATE = { pending: 'Pending', cleared: 'Cleared', lost: 'Lost', skipped: 'Skipped', left: 'Left' };

function nowBlock(S) {
  const sys = S.system;
  const where = sys
    ? h('p', { class: 'where-line' }, h('b', null, sys.name), ' ', secNum(sys.sec), sys.region ? ` · ${sys.region}` : '', S.signatures && S.signatures.total ? ` · ${Object.entries(S.signatures.byGroup).map(([g, n]) => `${n} ${g}`).join(', ')}` : ' · no probe scan yet')
    : h('p', { class: 'muted' }, 'System unknown. It comes from EVE\'s Local chat log; you can also set it in Settings.');
  const site = S.site;
  let siteBlock;
  if (!site) siteBlock = h('p', { class: 'muted' }, 'No site open. On grid with the containers, open the d-scan, press Ctrl+A then Ctrl+C.');
  else {
    const options = site.containers.map((c) => h('option', { value: c.id }, `${c.name} (${STATE[c.state].toLowerCase()})`));
    siteBlock = [
      h('h3', { class: 'site-name' }, site.name, h('span', { class: 'muted' }, [site.level ? ` level ${site.level}` : '', site.faction ? ` · ${site.faction}` : '', ` · ${short(site.isk)} ISK`].join(''))),
      h(
        'table',
        { class: 'xtable' },
        h('tbody', null,
          site.containers.map((c) =>
            h('tr', { class: c.id === site.targetId ? 'target' : '', title: 'Click to make this the container the keys apply to', onclick: () => call('logger:select', c.id) },
              h('td', null, c.name, c.expected ? h('span', { class: 'flag' }, 'expected') : null),
              h('td', null, c.state === 'pending' && c.fails ? `Failed ×${c.fails}` : STATE[c.state]),
              h('td', { class: 'r num' }, c.isk ? short(c.isk) : ''),
            ),
          ),
        ),
      ),
      S.unassigned.length
        ? h('div', { class: 'block' },
            h('p', { class: 'small', style: { margin: '14px 0 6px' } }, 'Loot not tied to a container. Pick one if you know where it came from:'),
            h('table', { class: 'xtable' }, h('tbody', null, S.unassigned.map((u) => h('tr', null, h('td', null, `${fmt(u.qty)} × ${u.name}`), h('td', { class: 'r num' }, short(u.isk)), h('td', null, h('select', { onchange: (e) => call('logger:assignLoot', { lootId: u.id, containerId: Number(e.target.value) || null }) }, h('option', { value: '' }, 'not tied'), options.map((o) => o.cloneNode(true)))))))),
          )
        : null,
    ];
  }
  return h('section', { class: 'xcol' }, h('p', { class: 'label' }, 'Now'), where, siteBlock);
}

function activityBlock(S) {
  return h(
    'section',
    { class: 'xcol' },
    h('p', { class: 'label' }, 'What just happened'),
    S.activity.length ? h('ul', { class: 'activity' }, S.activity.map((a) => h('li', { class: a.kind === 'warn' ? 'warn' : '' }, h('span', { class: 'small' }, ago(a.at)), ' ', a.text))) : h('p', { class: 'muted' }, 'Nothing yet. Copies from EVE and key presses show up here.'),
    h(
      'details',
      { class: 'more-detail', style: { marginTop: '18px' } },
      h('summary', null, 'Paste a copy by hand'),
      h('p', { class: 'small', style: { margin: '8px 0' } }, 'Only needed if the clipboard watcher is paused or missed something.'),
      h('textarea', { id: 'x-paste', rows: 4, spellcheck: 'false' }),
      h('button', { style: { marginTop: '8px' }, onclick: () => call('logger:paste', $('x-paste').value).then(() => ($('x-paste').value = '')) }, 'Log this copy'),
    ),
  );
}

function sessionsBlock(S) {
  if (!X.sessions.length) return null;
  return h(
    'section',
    { class: 'block' },
    h('p', { class: 'label' }, 'Sessions'),
    h('table', { class: 'xtable' },
      h('thead', null, h('tr', null, h('th', null, 'Started'), h('th', { class: 'r' }, 'Time'), h('th', { class: 'r' }, 'Sites'), h('th', { class: 'r' }, 'Systems'), h('th', { class: 'r' }, 'ISK'), h('th', { class: 'r' }, 'Per hour'), h('th', null, ''))),
      h('tbody', null,
        X.sessions.map((s) =>
          h('tr', null,
            h('td', null, `#${s.id} · ${when(s.startedAt)}`),
            h('td', { class: 'r' }, dur(s.activeMs)),
            h('td', { class: 'r' }, s.sites),
            h('td', { class: 'r' }, s.systems),
            h('td', { class: 'r num' }, short(s.isk)),
            h('td', { class: 'r num' }, s.activeMs > 60000 ? short(s.isk / (s.activeMs / 3600000)) : '-'),
            h('td', null, s.status === 'ended' ? h('button', { class: 'link', title: 'Continue this session', onclick: () => call('logger:resume', s.id) }, 'Resume') : h('span', { class: 'small' }, s.status)),
          ),
        ),
      ),
    ),
  );
}

function renderExplore() {
  const S = X.state;
  const root = $('view-explore');
  if (!S || root.hidden) return;
  put(root, h('div', { class: 'page-inner' }, h('h1', { class: 'page-title' }, 'Exploration log'), sessionBar(S), banners(S), h('div', { class: 'xgrid' }, nowBlock(S), activityBlock(S)), sessionsBlock(S)));
}

function updateNavStatus() {
  const S = X.state;
  if (!S) return;
  const s = S.session;
  const el = $('nav-status');
  if (!s) return put(el, S.system ? [h('b', null, S.system.name), ' ', secNum(S.system.sec)] : '');
  const live = s.activeMs + (s.status === 'active' ? Date.now() - X.received : 0);
  put(el, s.status === 'active' ? h('span', { class: 'rec' }) : null, h('b', null, `Session ${s.id}`), ` ${s.status === 'active' ? '' : '(paused) '}${dur(live)} · ${short(s.isk)} ISK`, S.system ? [' · ', S.system.name, ' ', secNum(S.system.sec)] : '');
}

async function refreshSessions() {
  X.sessions = (await api.invoke('logger:sessions').catch(() => [])) || [];
}

if (api.inApp) {
  api.on('logger:state', (s) => {
    const sessionChanged = !X.state || !X.state.session !== !s.session || (X.state.session && s.session && (X.state.session.id !== s.session.id || X.state.session.status !== s.session.status));
    X.state = s;
    X.received = Date.now();
    updateNavStatus();
    if (sessionChanged) refreshSessions().then(renderExplore);
    else renderExplore();
  });
  api.invoke('logger:state').then((s) => {
    X.state = s;
    X.received = Date.now();
    updateNavStatus();
    refreshSessions().then(renderExplore);
  });
  setInterval(() => {
    updateNavStatus();
    if (X.state && X.state.session && X.state.session.status === 'active' && !$('view-explore').hidden && !document.activeElement.closest('#view-explore')) renderExplore();
  }, 15000);
}

registerView('explore', { show: () => refreshSessions().then(renderExplore) });
