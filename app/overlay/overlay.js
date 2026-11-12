'use strict';

// The in-game overlay. Clicking it never takes focus from EVE (the window is
// not focusable on Windows); the four keys work without touching it.
const api = window.esp;
const $ = (id) => document.getElementById(id);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

const SEC = { '1.0': '#2c74df', '0.9': '#3a9aeb', '0.8': '#4ecef8', '0.7': '#60dba3', '0.6': '#71e754', '0.5': '#f5ff83', '0.4': '#dc6c06', '0.3': '#ce440f', '0.2': '#bb1116', '0.1': '#731f1f', '0.0': '#8d3264' };
const secColor = (s) => SEC[s <= 0 ? '0.0' : Math.min(1, s).toFixed(1)] || '#8d3264';
const short = (n) => {
  const a = Math.abs(n || 0);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n || 0));
};
const nice = (acc) => (acc ? acc.replace(/CommandOrControl|Control/g, 'Ctrl') : '');

// The four keys used all the time. Skip and Pause are rare: Pause is in the
// top bar, Skip on the current can.
const MAIN = [
  ['cleared', 'Cleared'],
  ['failed', 'Failed'],
  ['lost', 'Lost'],
  ['siteDone', 'Site done'],
];
const MARK = { pending: '·', cleared: '✓', lost: '✕', skipped: '–', left: '–' };

let S = null;
let received = 0;
let kindPick = null; // relic or data, when the user switches the can row

function render() {
  if (!S) return;
  document.body.classList.toggle('locked', !!S.overlay.locked);
  document.body.classList.toggle('collapsed', !!S.overlay.collapsed);
  $('b-collapse').textContent = S.overlay.collapsed ? '+' : '–';
  const s = S.session;
  $('rec').className = `rec${s ? (s.status === 'active' ? ' on' : ' paused') : ''}`;
  $('rec').title = s ? (s.status === 'active' ? `Session ${s.id} is running` : `Session ${s.id} is paused`) : 'No session yet: it starts with your first copy or key press';
  $('b-pause').textContent = s && s.status === 'paused' ? 'Resume' : 'Pause';
  $('b-pause').classList.toggle('on', !!(s && s.status === 'paused'));
  $('sys').replaceChildren(...(S.system ? [h('b', null, S.system.name), h('span', { class: 'sec', style: `color:${secColor(S.system.sec)}` }, S.system.sec.toFixed(1))] : [h('span', { style: 'color:var(--dim)' }, S.chat && !S.chat.ok ? 'system unknown' : '')]));
  $('sys').title = S.chat ? S.chat.text : '';

  // Site line
  const site = S.site;
  $('site').replaceChildren(
    site ? h('h2', { title: site.name }, site.name) : h('h2', { class: 'none', title: S.nextSite || '' }, S.nextSite ? `Next: ${S.nextSite}` : 'No site'),
    h('span', { class: 'isk', title: 'Loot value: this site / this session' }, `${short(site ? site.isk : 0)} / ${short(s ? s.isk : 0)}`),
  );

  // Can types to click when starting a can
  const kind = kindPick || S.canKind || 'relic';
  const types = (S.canTypes && S.canTypes[kind]) || [];
  const target = site ? site.containers.find((c) => c.id === site.targetId) : null;
  $('cans').replaceChildren(
    h('div', { class: 'lbl' }, h('span', null, 'Starting a can? Click its type'), h('button', { title: 'Switch between relic and data cans', onclick: () => { kindPick = kind === 'relic' ? 'data' : 'relic'; render(); } }, kind === 'relic' ? 'data cans' : 'relic cans')),
    h('div', { class: 'row' }, types.map((t) => h('button', { class: target && target.base === t ? 'on' : '', title: `Start a ${t}`, onclick: () => api.invoke('logger:startCan', { base: t, kind }) }, t))),
  );

  // The can the keys apply to
  if (target) {
    $('now').className = 'now';
    $('now').replaceChildren(
      h('span', null, 'Now: ', h('b', null, target.name)),
      h('span', null, target.fails ? h('span', { class: 'fails' }, `${target.fails} fail${target.fails === 1 ? '' : 's'} `) : null, h('button', { class: 'txt', title: 'Leave this can (Ctrl+Shift+4)', onclick: () => api.invoke('logger:act', 'skip') }, 'skip')),
    );
  } else {
    $('now').className = 'now idle';
    $('now').replaceChildren(h('span', null, 'Click a can type above when you start one'));
  }

  // Cans done in this site, newest last
  const rows = site ? site.containers.filter((c) => c.id !== site.targetId) : [];
  $('list').replaceChildren(
    ...rows.map((c) => {
      const st = c.state === 'pending' && c.fails ? 'failed' : c.state;
      return h(
        'li',
        { class: `${st}${c.expected ? ' expected' : ''}`, title: c.state === 'pending' ? 'Click to make this the can the keys apply to' : `${c.state}${c.fails ? `, ${c.fails} failed tries` : ''}`, onclick: () => c.state === 'pending' && api.invoke('logger:select', c.id) },
        h('span', { class: 'mark' }, c.state === 'pending' && c.fails ? '!' : MARK[c.state]),
        h('span', { class: 'name' }, c.name),
        h('span', { class: 'val' }, c.isk ? short(c.isk) : ''),
      );
    }),
  );

  const un = S.unassigned || [];
  $('note').hidden = !un.length;
  if (un.length) $('note').textContent = `${short(un.reduce((a, b) => a + b.isk, 0))} of loot not tied to a can (fix in the main window)`;

  const q = (S.questions || [])[0];
  $('question').hidden = !q;
  if (q) {
    const ask = (answer) => api.invoke('logger:answer', { type: q.type, answer });
    $('question').replaceChildren(h('p', null, 'Is ', h('b', null, q.type), ' a can?'), h('div', { class: 'row' }, h('button', { onclick: () => ask('yes') }, 'Yes'), h('button', { onclick: () => ask('no'), title: 'Never ask again' }, 'No'), h('button', { onclick: () => ask('ignore'), title: 'Not now' }, 'Skip')));
  }

  // The four keys. When they share a prefix (Ctrl+Shift+), say it once.
  const accs = MAIN.map(([k]) => S.hotkeys[k] || '');
  const prefix = accs.every((a) => a.startsWith('Control+Shift+')) ? 'Control+Shift+' : '';
  $('keys').replaceChildren(
    h('div', { class: 'lbl' }, prefix ? `Keys: ${nice(prefix)} and` : 'Keys'),
    h('div', { class: 'row' },
      MAIN.map(([key, label], i) =>
        h('button', { class: `${key}${S.hotkeyProblems[key] ? ' warn' : ''}`, 'data-action': key, title: `${S.actions.find((a) => a.key === key).tip}. Key: ${nice(accs[i]) || 'none'}${S.hotkeyProblems[key] ? ` (not working: ${S.hotkeyProblems[key]})` : ''}`, onclick: () => api.invoke('logger:act', key) },
          h('b', null, label),
          h('small', null, prefix ? accs[i].slice(prefix.length) : nice(accs[i]) || '-'),
        ),
      ),
    ),
  );
  tickTimer();
}

function tickTimer() {
  if (!S || !S.session) return void ($('timer').textContent = '--:--');
  const ms = S.session.activeMs + (S.session.status === 'active' ? Date.now() - received : 0);
  const t = Math.floor(ms / 1000);
  const hh = Math.floor(t / 3600);
  $('timer').textContent = `${hh ? `${hh}:` : ''}${String(Math.floor((t % 3600) / 60)).padStart(hh ? 2 : 1, '0')}:${String(t % 60).padStart(2, '0')}`;
}

let toastTimer = null;
function showToast(t) {
  const el = $('toast');
  el.textContent = t.text;
  el.title = t.text;
  el.className = `toast fresh${t.kind === 'warn' ? ' warn' : t.kind === 'reminder' ? ' reminder' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('fresh'), t.kind === 'reminder' ? 15000 : 4000);
  const btn = document.querySelector(`.keys button[data-action="${t.kind}"]`);
  if (btn) {
    btn.classList.add('flash');
    setTimeout(() => btn.classList.remove('flash'), 250);
  }
}

$('b-undo').addEventListener('click', () => api.invoke('logger:act', 'undo'));
$('b-pause').addEventListener('click', () => api.invoke('logger:act', 'pause'));
$('b-collapse').addEventListener('click', () => api.invoke('overlay:set', { collapsed: !S.overlay.collapsed }));

// Corner grip: drag to resize.
let drag = null;
$('grip').addEventListener('mousedown', (e) => {
  drag = { x: e.screenX, y: e.screenY, w: window.innerWidth, h: window.innerHeight };
  e.preventDefault();
});
let sizing = false;
window.addEventListener('mousemove', (e) => {
  if (!drag || sizing) return;
  sizing = true;
  requestAnimationFrame(() => {
    sizing = false;
    if (drag) api.invoke('overlay:size', { width: drag.w + e.screenX - drag.x, height: drag.h + e.screenY - drag.y });
  });
});
window.addEventListener('mouseup', () => (drag = null));

api.on('logger:state', (s) => {
  S = s;
  received = Date.now();
  render();
});
api.on('logger:toast', showToast);
setInterval(tickTimer, 1000);
api.invoke('logger:state').then((s) => {
  S = s;
  received = Date.now();
  render();
});
