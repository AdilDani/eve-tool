'use strict';

// The in-game overlay. Clicking here never takes focus from EVE (the window
// is not focusable on Windows); the same actions work from the hotkeys.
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
// "Control+Shift+1" -> "Ctrl Shift 1"
const keyLabel = (acc) => (acc ? acc.replace(/CommandOrControl|Control/g, 'Ctrl').replace(/\+/g, ' ') : 'no key');
const STATE_LABEL = { pending: 'PENDING', cleared: 'CLEARED', lost: 'LOST', skipped: 'SKIPPED', left: 'LEFT' };

let S = null;
let received = 0;

function render() {
  if (!S) return;
  document.body.classList.toggle('locked', !!S.overlay.locked);
  document.body.classList.toggle('collapsed', !!S.overlay.collapsed);
  $('b-lock').classList.toggle('on', !!S.overlay.locked);
  $('b-lock').textContent = S.overlay.locked ? '◆' : '◇';
  $('b-collapse').textContent = S.overlay.collapsed ? '▸' : '▾';
  const rec = $('rec');
  rec.className = `rec${S.session ? (S.session.status === 'active' ? ' on' : ' paused') : ''}`;
  rec.title = S.session ? (S.session.status === 'active' ? `Session ${S.session.id} running` : `Session ${S.session.id} paused`) : 'No session. It starts by itself with your first scan copy or key press.';

  // System
  const sys = $('sys');
  if (S.system) {
    sys.replaceChildren(S.system.name, h('span', { class: 'sec', style: `color:${secColor(S.system.sec)}` }, S.system.sec.toFixed(1)), S.system.region ? h('span', { class: 'region' }, S.system.region) : null);
  } else sys.replaceChildren(h('span', { class: 'dim' }, S.chat && !S.chat.ok ? 'System unknown: chat logging off?' : 'No system yet'));
  sys.parentElement.title = S.chat ? S.chat.text : '';
  $('sigs').textContent = S.signatures && S.signatures.total ? `${S.signatures.total} sig${S.signatures.total === 1 ? '' : 's'}` : '';

  // Site and checklist
  const site = S.site;
  if (site) {
    const done = site.containers.filter((c) => c.state !== 'pending').length;
    $('site').replaceChildren(h('h2', { title: site.name }, site.name), h('p', null, [site.level ? `Level ${site.level}` : null, site.faction, `${done}/${site.containers.length} done`].filter(Boolean).join(' · ')));
    $('list').replaceChildren(
      ...site.containers.map((c) => {
        const st = c.state === 'pending' && c.fails ? 'failed' : c.state;
        const label = c.state === 'pending' && c.fails ? `FAIL ×${c.fails}` : STATE_LABEL[c.state];
        return h(
          'li',
          { class: `${c.id === site.targetId ? 'target' : ''}${c.expected ? ' expected' : ''}`, title: c.expected ? 'Expected from the site type. Copy the d-scan to confirm.' : c.id === site.targetId ? 'The next key press applies to this container' : 'Click to make this the container the keys apply to', onclick: () => api.invoke('logger:select', c.id) },
          h('span', { class: `state ${st}` }, label),
          h('span', { class: 'name' }, c.name),
          h('span', { class: 'val' }, c.isk ? short(c.isk) : ''),
        );
      }),
    );
  } else {
    $('site').replaceChildren(h('h2', null, 'No site open'), h('p', null, 'Copy the d-scan (Ctrl+A, Ctrl+C) on grid'));
    $('list').replaceChildren(h('li', { class: 'empty' }, 'Probe scanner copy: saves signatures. D-scan copy: builds this checklist. Cargo copy after a container: logs the loot.'));
  }

  const un = S.unassigned || [];
  $('unassigned').hidden = !un.length;
  if (un.length) $('unassigned').textContent = `Loot not tied to a container: ${short(un.reduce((a, b) => a + b.isk, 0))} (${un.length} item${un.length === 1 ? '' : 's'}). Fix in the main window if needed.`;

  const q = (S.questions || [])[0];
  $('question').hidden = !q;
  if (q) {
    const ask = (answer) => api.invoke('logger:answer', { type: q.type, answer });
    $('question').replaceChildren(
      h('p', null, 'Container? ', h('b', null, q.type)),
      h('div', { class: 'row' }, h('button', { onclick: () => ask('yes'), title: 'Yes: hackable container, add it to checklists from now on' }, 'Yes'), h('button', { onclick: () => ask('no'), title: 'No: never ask about this again' }, 'No'), h('button', { onclick: () => ask('ignore'), title: 'Not now' }, 'Ignore')),
    );
  }

  // ISK
  $('isk-site').textContent = short(site ? site.isk : 0);
  $('isk-session').textContent = short(S.session ? S.session.isk : 0);
  const hours = S.session ? S.session.activeMs / 3600000 : 0;
  $('isk-hour').textContent = hours > 0.05 ? short(S.session.isk / hours) : '-';

  // Buttons, labelled with their keys
  $('buttons').replaceChildren(
    ...S.actions.map((a) =>
      h(
        'button',
        { class: `${a.key}${S.hotkeyProblems[a.key] ? ' warn' : ''}`, 'data-action': a.key, title: `${a.tip}. Key: ${keyLabel(S.hotkeys[a.key])}${S.hotkeyProblems[a.key] ? ` (not working: ${S.hotkeyProblems[a.key]})` : ''}`, onclick: () => api.invoke('logger:act', a.key) },
        h('b', null, a.key === 'pause' && S.session && S.session.status === 'paused' ? 'RESUME' : a.label.toUpperCase()),
        h('small', null, keyLabel(S.hotkeys[a.key])),
      ),
    ),
  );
  tickTimer();
}

function tickTimer() {
  if (!S || !S.session) {
    $('timer').textContent = '--:--';
    return;
  }
  const ms = S.session.activeMs + (S.session.status === 'active' ? Date.now() - received : 0);
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  $('timer').textContent = `${hh ? `${hh}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(hh ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function showToast(t) {
  const li = h('li', { class: t.kind === 'warn' ? 'warn' : t.kind === 'reminder' ? 'reminder' : '' }, t.text);
  $('toasts').append(li);
  while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
  setTimeout(() => li.classList.add('out'), t.kind === 'reminder' ? 12000 : 5000);
  setTimeout(() => li.remove(), t.kind === 'reminder' ? 12700 : 5700);
  const btn = document.querySelector(`.buttons button[data-action="${t.kind}"]`);
  if (btn) {
    btn.classList.add('flash');
    setTimeout(() => btn.classList.remove('flash'), 250);
  }
}

$('b-undo').addEventListener('click', () => api.invoke('logger:act', 'undo'));
$('b-lock').addEventListener('click', () => api.invoke('overlay:set', { locked: !S.overlay.locked }));
$('b-collapse').addEventListener('click', () => api.invoke('overlay:set', { collapsed: !S.overlay.collapsed }));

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
