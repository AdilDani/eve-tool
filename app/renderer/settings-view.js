'use strict';

// Settings tab for the exploration side. (Sell Planner settings stay in the
// Sell tab's own Settings fold.)
const SV = { s: null, sso: null, recording: null, msg: {} };

// Turns a key press into an Electron shortcut such as "Control+Shift+1".
function acceleratorOf(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  const code = e.code || '';
  let key = null;
  if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) key = `num${code.slice(6)}`;
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (['Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'].includes(code)) key = code;
  else if (['Up', 'Down', 'Left', 'Right'].includes(code.replace('Arrow', ''))) key = code.replace('Arrow', '');
  else if (code === 'Tab') key = 'Tab';
  if (!key) return null;
  return [...mods, key].join('+');
}

function section(title, ...body) {
  return h('section', { class: 'sv' }, h('h2', { class: 'label' }, title), ...body);
}

function row(label, control, tip) {
  return h('label', { class: 'svrow', title: tip || null }, h('span', null, label), control);
}

async function save(patch) {
  SV.s = await api.invoke('tool:saveSettings', patch).then(() => api.invoke('tool:settings'));
  renderSettings();
}

function hotkeyRows() {
  const s = SV.s;
  return h(
    'table',
    { class: 'xtable' },
    h('tbody', null,
      s.actions.map(([key, label, tip]) => {
        const rec = SV.recording === key;
        const problem = SV.msg[key] || s.hotkeyProblems[key];
        return h('tr', { title: tip },
          h('td', null, label, h('div', { class: 'small' }, tip)),
          h('td', null,
            h('button', {
              class: `keybtn${rec ? ' rec' : ''}`,
              title: 'Click, then press the new key combination. Escape cancels. Backspace removes the key.',
              onclick: () => { SV.recording = rec ? null : key; renderSettings(); },
              onkeydown: async (e) => {
                if (SV.recording !== key) return;
                e.preventDefault();
                if (e.key === 'Escape') { SV.recording = null; return renderSettings(); }
                const acc = e.key === 'Backspace' ? '' : acceleratorOf(e);
                if (acc === null) return;
                if (acc && /^(Control|Alt|Shift|Super)$/.test(acc.split('+').pop())) return;
                SV.recording = null;
                try {
                  await api.invoke('tool:setHotkey', { action: key, accelerator: acc });
                  delete SV.msg[key];
                } catch (err) {
                  SV.msg[key] = cleanError(err.message);
                }
                SV.s = await api.invoke('tool:settings');
                renderSettings();
              },
            }, rec ? 'Press keys…' : (s.hotkeys[key] || 'none').replace(/Control/g, 'Ctrl')),
          ),
          h('td', { class: problem ? 'bad' : 'small' }, problem || ''),
        );
      }),
    ),
  );
}

function ssoBlock() {
  const st = SV.sso || {};
  const idInput = h('input', { type: 'text', placeholder: 'Client ID from developers.eveonline.com', value: '' });
  return [
    h('p', { class: 'small' }, 'Optional. Lets the app see your system (backup for the chat log), pause while docked, check assets after a session and match sales from your wallet. Read-only; everything else works without it.'),
    st.loggedIn
      ? h('p', null, 'Logged in as ', h('b', null, st.character), st.location ? ` · ${st.location.docked ? 'docked' : 'in space'}${st.location.shipName ? ` · ${st.location.shipName}` : ''}` : '', ' ', h('button', { class: 'link', onclick: () => api.invoke('sso:logout').then(loadSettings) }, 'Log out'))
      : st.available
        ? h('p', null, h('button', { onclick: () => api.invoke('sso:login').then(loadSettings).catch((e) => alert(cleanError(e.message))) }, 'Log in with EVE'), h('span', { class: 'small' }, ' Opens your browser.'))
        : null,
    st.error ? h('p', { class: 'bad' }, st.error) : null,
    h('details', { class: 'more-detail' },
      h('summary', null, st.available ? 'Change the application' : 'Set it up (once)'),
      h('ol', { class: 'steps' },
        h('li', null, 'Go to developers.eveonline.com, sign in, and create an application.'),
        h('li', null, 'Connection type: Authentication & API Access. Callback URL: ', h('code', null, st.callback || 'http://localhost:51515/callback')),
        h('li', null, 'Add these scopes: ', h('code', null, (st.scopes || []).join(' '))),
        h('li', null, 'Copy the Client ID here. No secret key is needed or stored.'),
      ),
      h('div', { class: 'inline' }, idInput, h('button', { onclick: () => api.invoke('sso:setClientId', idInput.value).then(loadSettings) }, 'Save')),
    ),
  ];
}

function renderSettings() {
  const root = $('view-settings');
  const s = SV.s;
  if (root.hidden || !s) return;
  const o = s.overlay;
  const hubs = ['Rens', 'Jita', 'Amarr', 'Dodixie', 'Hek'];
  const sysInput = h('input', { type: 'text', list: 'system-names', placeholder: 'System name' });
  put(
    root,
    h('div', { class: 'page-inner narrow' },
      h('h1', { class: 'page-title' }, 'Settings'),
      section('Hotkeys',
        h('p', { class: 'small' }, 'Work while EVE has focus. Avoid F1 to F8 (modules), Tab, and plain letters (chat). Each press logs exactly one action; nothing is ever sent to the game.'),
        hotkeyRows(),
        h('button', { class: 'link', onclick: () => api.invoke('tool:resetHotkeys').then(loadSettings) }, 'Back to Ctrl+Shift+1 to 6'),
      ),
      section('Overlay',
        row('Show the overlay', h('input', { type: 'checkbox', checked: o.visible, onchange: (e) => api.invoke('overlay:show', e.target.checked).then(loadSettings) })),
        row(`Opacity ${Math.round(o.opacity * 100)}%`, h('input', { type: 'range', min: 30, max: 100, value: Math.round(o.opacity * 100), onchange: (e) => api.invoke('overlay:set', { opacity: e.target.value / 100 }).then(loadSettings) })),
        row('Lock position and size', h('input', { type: 'checkbox', checked: o.locked, onchange: (e) => api.invoke('overlay:set', { locked: e.target.checked }).then(loadSettings) })),
        row('Click-through (clicks go to EVE; use the hotkeys)', h('input', { type: 'checkbox', checked: o.clickThrough, onchange: (e) => api.invoke('overlay:set', { clickThrough: e.target.checked }).then(loadSettings) }), 'The overlay ignores the mouse entirely. Turn this off here to use its buttons again.'),
        h('button', { class: 'link', onclick: () => api.invoke('overlay:resetPosition') }, 'Put the overlay back in the corner'),
        h('p', { class: 'small' }, 'Play EVE in Windowed or Fixed Window mode: an overlay cannot sit on top of full screen.'),
      ),
      section('Clipboard',
        row('Watch the clipboard for EVE copies', h('input', { type: 'checkbox', checked: !s.clipboardPaused, onchange: (e) => save({ clipboardPaused: !e.target.checked }) })),
        h('p', { class: 'small' }, 'Which objects count as containers: ', h('button', { class: 'link', onclick: () => api.invoke('tool:openDict') }, 'open the container list'), ' (edit, then restart the app).'),
      ),
      section('Loot prices',
        h('p', { class: 'small' }, 'Loot is valued at the best buy order at these trade hubs when it is logged. The highest one wins.'),
        h('div', { class: 'inline' }, hubs.map((hub) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.hubs.includes(hub), onchange: (e) => save({ hubs: e.target.checked ? [...s.hubs, hub] : s.hubs.filter((x) => x !== hub) }) }), hub))),
      ),
      section('System detection',
        h('p', { class: 'small' }, 'Read from EVE\'s Local chat log. In EVE: Settings > Chat > Log chat to file (from the next login).'),
        row('Chat log folder', h('span', { class: 'inline' }, h('code', null, s.chatLogDir || s.chatLogDirDefault), h('button', { class: 'link', onclick: async () => { const d = await api.invoke('tool:pickChatDir'); if (d) save({ chatLogDir: d }); } }, 'Change'))),
        h('div', { class: 'inline' }, h('span', { class: 'small' }, 'Set the system by hand:'), sysInput, h('button', { onclick: () => api.invoke('logger:setSystem', sysInput.value).catch((e) => alert(cleanError(e.message))) }, 'Set')),
      ),
      section('EVE login', ...ssoBlock()),
      section('Help and data',
        h('div', { class: 'inline' },
          h('button', { onclick: () => startTour(true) }, 'Replay the tour'),
          h('button', { onclick: () => api.invoke('tool:openDataFolder') }, 'Open the data folder'),
        ),
        h('p', { class: 'small' }, 'All data stays on this computer in ', h('code', null, s.dataDir), '. The exploration log is ', h('code', null, s.dbFile), '.'),
      ),
    ),
  );
  const rec = root.querySelector('.keybtn.rec');
  if (rec) rec.focus();
}

async function loadSettings() {
  [SV.s, SV.sso] = await Promise.all([api.invoke('tool:settings'), api.invoke('sso:status').catch(() => null)]);
  renderSettings();
}

registerView('settings', { show: loadSettings });
