'use strict';

// ---------- bridge to the planner ----------
// In the desktop app, preload.js provides window.esp. In a plain browser
// (tools/dev-server.js) the same requests go over HTTP.
const api = window.esp || httpBridge();

function httpBridge() {
  const listeners = {};
  const call = async (name, payload) => {
    const res = await fetch(`/api/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload === undefined ? null : payload),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Request failed');
    return data.result;
  };
  return {
    inApp: false,
    invoke: async (name, payload) => {
      if (['claude:review', 'claude:mode', 'claude:copyRequest', 'claude:pasteReply', 'run:openFolder', 'open:external'].includes(name)) throw new Error('This button works in the desktop app, not in the browser preview.');
      if (name !== 'plan:run') return call(name, payload);
      const timer = setInterval(async () => {
        try {
          const p = await call('plan:progress');
          if (p && listeners['plan:progress']) listeners['plan:progress'](p);
        } catch {
          /* progress is best effort */
        }
      }, 400);
      try {
        return await call(name, payload);
      } finally {
        clearInterval(timer);
      }
    },
    on: (name, fn) => {
      listeners[name] = fn;
    },
  };
}

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);

// Build an element. Text always goes in as text, never as HTML.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'title') el.title = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// Replace an element's content. Unlike replaceChildren, this skips empty
// pieces and flattens lists, so callers can pass optional parts.
function put(el, ...kids) {
  el.replaceChildren(...kids.flat(3).filter((k) => k != null && k !== false));
}

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const price = (n) => (n >= 1000 ? fmt(n) : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
function short(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// SEC_COLORS, secColor and RISK_COLORS are defined in map.js.
const secNum = (sec) => h('span', { class: 'num', style: { color: secColor(sec) } }, sec.toFixed(1));
const risk = (level, withWord = true) => h('span', null, h('span', { class: `dot ${level}` }), withWord ? `${cap(level)} risk` : cap(level));
const cleanError = (msg) => String(msg || 'Something went wrong').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function stopNames(o, sep) {
  const names = [...new Set(o.stops.map((s) => s.system))];
  if (sep) return names.join(sep);
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')}, then ${names[names.length - 1]}`;
}

// Jumps for each leg of a plan. Newer plans carry them; older saved plans
// do not, so there they are counted from the route.
function legsOf(o) {
  if (o.legs) return o.legs;
  const home = state.plan.home.name;
  const legs = [];
  let at = 0;
  let from = home;
  for (const s of o.stops) {
    const idx = o.route.findIndex((step, i) => i >= at && step.stops.includes(s.stationId));
    if (idx === -1) continue;
    legs.push({ from, to: s.system, jumps: idx - at, loaded: true });
    at = idx;
    from = s.system;
  }
  const back = o.route.length - 1 - at;
  if (back > 0) legs.push({ from, to: home, jumps: back, loaded: false });
  return legs;
}

// "8 jumps to Rens", "6 jumps on to Hek", "14 jumps home".
function legText(leg, i) {
  if (!leg.loaded) return [h('b', null, leg.jumps), leg.jumps === 1 ? ' jump home' : ' jumps home'];
  if (leg.jumps === 0) return i === 0 ? `${leg.to} is where you are` : `${leg.to} again, same system`;
  return [h('b', null, leg.jumps), `${leg.jumps === 1 ? ' jump' : ' jumps'} ${i === 0 ? 'to' : 'on to'} ${leg.to}`];
}

const state = { plan: null, selected: null, tab: 'sell', showAll: false, fullRoute: false, mapMode: 'route', star: null, mapData: null, map: [], mapById: new Map(), busy: false, claudeNote: new Map() };
const current = () => (state.plan && (state.plan.options || []).find((o) => o.n === state.selected)) || null;

// ---------- settings form ----------
function fillForm(s) {
  $('s-start').value = s.start;
  $('s-minsec').value = s.minSec < 0 ? '-1' : Number(s.minSec).toFixed(1);
  $('s-stops').value = String(s.maxStops);
  // Skill levels, shown with the percentage each one means.
  const levels = ['0', 'I', 'II', 'III', 'IV', 'V'];
  const nearest = (list, value) => list.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(list[best] - value) ? i : best), 0);
  const fillLevels = (id, list, chosen) => {
    put($(id), list.map((pct, i) => h('option', { value: i }, `${levels[i]}  (${pct}%)`)));
    $(id).value = String(chosen);
  };
  if (s.feeTable) {
    fillLevels('s-accounting', s.feeTable.salesTax, s.accountingLevel != null ? s.accountingLevel : nearest(s.feeTable.salesTax, s.salesTax));
    fillLevels('s-brokerrel', s.feeTable.brokerFee, s.brokerRelationsLevel != null ? s.brokerRelationsLevel : nearest(s.feeTable.brokerFee, s.brokerFee));
  }
  $('s-standings').value = s.standingsText || '';
  $('s-iskjump').value = s.iskPerJump;
  $('s-return').checked = !!s.returnTrip;
  $('s-structures').checked = !!s.includeStructures;
  $('s-budget').value = s.shipBudget;
  $('s-ehp').value = s.shipEhp || '';
  $('s-exclude').value = (s.excludeRegions || []).join(', ');
}

function readForm() {
  return {
    start: $('s-start').value,
    minSec: Number($('s-minsec').value),
    maxStops: Number($('s-stops').value),
    accountingLevel: Number($('s-accounting').value),
    brokerRelationsLevel: Number($('s-brokerrel').value),
    iskPerJump: Number($('s-iskjump').value),
    returnTrip: $('s-return').checked,
    includeStructures: $('s-structures').checked,
    shipBudget: Number($('s-budget').value),
    shipEhp: $('s-ehp').value ? Number($('s-ehp').value) : null,
    excludeRegions: $('s-exclude').value.split(',').map((r) => r.trim()).filter(Boolean),
  };
}

// ---------- planning ----------
function setBusy(busy) {
  state.busy = busy;
  $('plan-btn').disabled = busy;
  $('plan-btn').textContent = busy ? 'Planning…' : 'Plan sale';
  $('progress').hidden = !busy;
  if (busy) {
    $('progress-fill').style.width = '4%';
    $('progress-text').textContent = 'Starting';
  }
}

function showError(msg) {
  $('error').hidden = !msg;
  $('error').textContent = msg || '';
}

function showProgress(e) {
  if (!e || !state.busy) return;
  $('progress-text').textContent = e.message || '';
  if (e.total) $('progress-fill').style.width = `${Math.max(4, Math.round((e.done / e.total) * 100))}%`;
  else if (e.pct != null) $('progress-fill').style.width = `${Math.max(4, e.pct)}%`;
}

async function runPlan() {
  if (state.busy) return;
  const text = $('paste').value;
  if (!text.trim()) return showError('Paste at least one item first.');
  showError(null);
  setBusy(true);
  try {
    localStorage.setItem('esp.paste', text);
  } catch {
    /* remembering the paste is a convenience only */
  }
  try {
    const plan = await api.invoke('plan:run', { text, settings: readForm(), standingsText: $('s-standings').value });
    setPlan(plan);
    if (!state.map.length) await loadMap();
    refreshRuns();
    refreshInfo();
  } catch (err) {
    showError(cleanError(err.message));
  } finally {
    setBusy(false);
  }
}

function setPlan(plan) {
  state.plan = plan;
  const rec = (plan.options || []).find((o) => o.recommended) || (plan.options || [])[0];
  state.selected = rec ? rec.n : null;
  state.tab = 'sell';
  state.showAll = false;
  state.fullRoute = false;
  render();
  $('main').scrollTop = 0;
}

function select(n) {
  state.selected = n;
  state.fullRoute = false;
  render();
}

function setTab(tab) {
  state.tab = tab;
  renderTabs();
}

// ---------- the answer ----------
function render() {
  const p = state.plan;
  $('empty').hidden = !!p;
  $('result').hidden = !p;
  if (!p) return;
  renderHero();
  renderNotices();
  renderOptions();
  renderTabs();
  for (const li of $('runs').children) li.classList.toggle('current', li.dataset.id === p.id);
}

function renderHero() {
  const p = state.plan;
  const o = current();
  if (!o) {
    put($('hero'), h('p', { class: 'eyebrow plain' }, `From ${p.home.name}`), h('p', { class: 'where' }, 'Nothing here can be sold right now'), h('p', { class: 'why' }, 'See the notes below for the reason.'));
    return;
  }
  const local = o.tags.includes('Stay local');
  const label = o.recommended ? 'Recommended plan' : o.tags[0] || 'Another way to do it';
  const trip = o.jumps === 0 ? 'No jumps: sell where you are' : `${plural(o.jumps, 'jump')} ${p.settings.returnTrip ? 'there and back' : 'one way'}`;
  let gain = null;
  if (!local && o.gainVsLocal != null && o.gainVsLocal !== 0) {
    gain =
      o.gainVsLocal > 0
        ? h('p', { class: 'gain' }, h('b', null, `+${short(o.gainVsLocal)}`), ` more than selling in ${p.home.region}`, o.iskPerExtraJump ? `, about ${short(o.iskPerExtraJump)} for each extra jump` : '')
        : h('p', { class: 'gain' }, `${short(-o.gainVsLocal)} less than selling in ${p.home.region}`);
  }
  put($('hero'), 
    h('p', { class: `eyebrow${o.recommended ? '' : ' plain'}` }, label),
    h('p', { class: 'where' }, `Sell in ${stopNames(o)}`),
    h('p', { class: 'isk' }, fmt(o.iskNet), h('span', null, 'ISK after tax')),
    h('p', { class: 'facts' }, h('span', null, trip), h('span', null, 'Lowest security ', secNum(o.minSec)), risk(o.risk.level)),
    // With stopovers, the jumps of each leg in flying order.
    o.stops.length > 1 ? h('p', { class: 'legs' }, legsOf(o).map((leg, i) => [i ? h('span', { class: 'arrow' }, '→') : null, h('span', null, legText(leg, i))])) : null,
    gain,
    o.recommendedWhy ? h('p', { class: 'why' }, o.recommendedWhy) : null,
  );
}

function renderNotices() {
  const lines = (state.plan.warnings || []).map((w) => h('p', { class: 'notice' }, w.text));
  const shown = lines.slice(0, 2);
  const rest = lines.slice(2);
  put($('notices'), ...shown, rest.length ? h('details', null, h('summary', null, `${plural(rest.length, 'more note')}`), rest) : null);
}

function renderOptions() {
  const options = state.plan.options || [];
  if (options.length < 2) return put($('options'), );
  // Three plans answer most questions: the pick, the richest, staying home.
  const few = options.filter((o) => o.tags.length || o.n === state.selected);
  const rows = state.showAll || options.length <= 4 ? options : few;
  put($('options'), 
    h('p', { class: 'label' }, 'Compare plans'),
    rows.map((o) =>
      h(
        'button',
        { class: `opt${o.n === state.selected ? ' selected' : ''}`, onclick: () => select(o.n) },
        h('span', { class: 'name' }, stopNames(o, ' → ')),
        h('span', { class: 'r num' }, fmt(o.iskNet)),
        h('span', { class: 'r' }, plural(o.jumps, 'jump')),
        risk(o.risk.level, false),
        h('span', { class: 'tag' }, o.tags[0] || ''),
      ),
    ),
    options.length > rows.length || state.showAll
      ? h(
          'button',
          {
            class: 'link more',
            onclick: () => {
              state.showAll = !state.showAll;
              renderOptions();
            },
          },
          state.showAll ? 'Show fewer' : `Show all ${options.length} plans`,
        )
      : null,
  );
}

// ---------- details, one tab at a time ----------
const TABS = [
  ['sell', 'What to sell'],
  ['route', 'Route and risk'],
  ['ship', 'Ship'],
  ['claude', 'Second opinion'],
];

function renderTabs() {
  const o = current();
  if (!o) {
    put($('tabs'), );
    put($('tab'), itemsBlock());
    return;
  }
  put($('tabs'), ...TABS.map(([key, text]) => h('button', { class: key === state.tab ? 'on' : '', onclick: () => setTab(key) }, text)));
  const body = { sell: sellTab, route: routeTab, ship: shipTab, claude: claudeTab }[state.tab](o);
  put($('tab'), ...body);
  if (state.tab === 'route') showStarMap(o);
}

function sellTab(o) {
  const p = state.plan;
  const adviceOf = new Map(o.advice.map((a) => [a.typeId, a]));
  const legs = legsOf(o);
  const blocks = o.stops.map((s, i) =>
    h(
      'div',
      { class: 'block' },
      h('h3', null, s.station, h('span', { class: 'num' }, `${fmt(s.net)} ISK`)),
      h('p', { class: 'small' }, `${s.system} `, secNum(s.sec), ` · ${s.region}`, legs[i] ? ` · ${legs[i].jumps === 0 ? (i === 0 ? 'no jumps, you are here' : 'same system as the previous stop') : `${plural(legs[i].jumps, 'jump')} from ${legs[i].from}`}` : '', s.isStructure ? ' · player structure: check you can dock' : '', s.brokerFee && s.brokerFee.source !== 'base' ? h('span', { title: s.brokerFee.note }, ` · your broker fee here ${s.brokerFee.pct}%`) : null),
      h(
        'table',
        null,
        h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', { class: 'r' }, 'Quantity'), h('th', { class: 'r' }, 'Price each'), h('th', { class: 'r' }, 'You get'))),
        h(
          'tbody',
          null,
          s.sales.map((x) => {
            const a = adviceOf.get(x.typeId);
            return h(
              'tr',
              null,
              h('td', null, x.name, a && a.action === 'list' ? h('span', { class: 'flag info' }, 'better as a sell order') : null),
              h('td', { class: 'r num' }, fmt(x.qty)),
              h('td', { class: 'r num', title: x.orders > 1 ? `Spread over ${x.orders} buy orders, down to ${price(x.lowPrice)}` : null }, price(x.avgPrice)),
              h('td', { class: 'r num' }, fmt(x.net)),
            );
          }),
        ),
      ),
    ),
  );
  // Only things worth acting on are listed; "sell it now" needs no comment.
  const tips = [];
  for (const u of o.unsold) tips.push(h('li', null, h('b', null, `Keep ${fmt(u.qty)} × ${u.name}. `), `${u.reason}.`));
  for (const a of o.advice) for (const n of a.notes) tips.push(h('li', null, h('b', null, `${a.name}. `), `${n}.`));
  if (o.listGain > 0) tips.push(h('li', null, `Sell orders could add about ${short(o.listGain)} ISK in total. That is an estimate: it takes time and prices move.`));
  return [...blocks, tips.length ? h('div', { class: 'block' }, h('h3', null, 'Worth knowing'), h('ul', { class: 'tips' }, tips)) : null, h('details', { class: 'more-detail' }, h('summary', null, `All ${plural(p.items.length, 'item')} and their best prices`), itemsBlock())];
}

function itemsBlock() {
  const p = state.plan;
  return h(
    'table',
    null,
    h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', { class: 'r' }, 'Quantity'), h('th', { class: 'r' }, 'Best price'), h('th', null, 'Where'), h('th', { class: 'r' }, `Best in ${p.home.region}`))),
    h(
      'tbody',
      null,
      (p.items || []).map((i) =>
        h(
          'tr',
          null,
          h('td', null, i.name, i.structureOnly ? h('span', { class: 'flag', title: `${price(i.structureOnly.bestPrice)} offered inside a player structure in ${i.structureOnly.system}. Not counted: docking access cannot be checked.` }, 'more in a player structure') : null),
          h('td', { class: 'r num' }, fmt(i.qty)),
          h('td', { class: 'r num' }, i.best ? price(i.best.price) : '-'),
          h('td', null, i.best ? `${i.best.system}, ${i.best.region}` : 'No buyers in reach'),
          h('td', { class: 'r num' }, i.localBest ? price(i.localBest.price) : '-'),
        ),
      ),
      (p.unresolved || []).map((u) => h('tr', null, h('td', null, u.name, h('span', { class: 'flag' }, 'skipped')), h('td', { class: 'r num' }, fmt(u.qty)), h('td', { colspan: 3, class: 'muted' }, `${u.reason}${u.suggestions && u.suggestions.length ? `. Did you mean ${u.suggestions.join(' or ')}?` : ''}`))),
    ),
  );
}

function hop(step, isHome) {
  const r = step.risk;
  const level = r && r.level !== 'low' ? r.level : '';
  const tip = [`${step.name} ${step.sec.toFixed(1)}, ${step.region}`, ...(r ? r.reasons : [])].join('\n');
  return h('span', { class: ['hop', step.stops.length ? 'stop' : '', level, step.loaded ? '' : 'faded'].filter(Boolean).join(' '), title: tip }, h('i', { style: { background: secColor(step.sec) } }), step.name, h('span', { class: 'secnum' }, step.sec.toFixed(1)), step.stops.length ? ' ★' : isHome ? ' (home)' : '');
}

// The route with the uneventful stretches folded up: home, the stops and
// the risky systems stay visible, quiet runs become "7 quiet systems".
function routeLine(route, full) {
  const loaded = route.filter((s) => s.loaded);
  const parts = [];
  let quiet = [];
  const flush = () => {
    if (!quiet.length) return;
    parts.push(h('span', { class: 'quiet', title: quiet.map((s) => s.name).join(', ') }, plural(quiet.length, 'quiet system')));
    quiet = [];
  };
  loaded.forEach((s, i) => {
    const notable = i === 0 || s.stops.length || (s.risk && s.risk.level !== 'low');
    if (!notable && !full) return quiet.push(s);
    flush();
    parts.push(hop(s, i === 0));
  });
  flush();
  if (full) for (const s of route.filter((x) => !x.loaded)) parts.push(hop(s, false));
  const out = [];
  parts.forEach((el, i) => {
    if (i) out.push(h('span', { class: 'arrow' }, '›'));
    out.push(el);
  });
  return h('div', { class: 'route' }, out);
}

function routeTab(o) {
  const empty = o.route.filter((s) => !s.loaded).length;
  const quietCount = o.route.filter((s, i) => s.loaded && i > 0 && !s.stops.length && (!s.risk || s.risk.level === 'low')).length;
  const hot = o.risk.hotspots.map((x) => h('div', { class: 'hot' }, h('h3', null, h('span', { class: `dot ${x.level}` }), x.name, h('span', { class: 'small' }, `${x.level} risk`)), h('ul', null, x.reasons.slice(0, 4).map((r) => h('li', null, r)))));
  let detour = null;
  if (o.detour && !o.detour.possible) detour = h('p', { class: 'muted' }, o.detour.text);
  else if (o.detour) {
    const d = o.detour;
    detour = h('p', { class: 'muted' }, `A detour around ${d.avoids.join(', ')} adds ${plural(Math.max(0, d.extraJumps), 'jump')} and is ${d.risk.level} risk${d.safer ? '.' : ', so it is not actually safer.'}`);
  }
  return [
    starMapBlock(o),
    h(
      'div',
      { class: 'block' },
      routeLine(o.route, state.fullRoute),
      h(
        'div',
        { class: 'route-foot' },
        quietCount || state.fullRoute
          ? h(
              'button',
              {
                class: 'link',
                onclick: () => {
                  state.fullRoute = !state.fullRoute;
                  renderTabs();
                },
              },
              state.fullRoute ? 'Show only what matters' : 'Show every system',
            )
          : null,
        empty && !state.fullRoute ? h('span', { class: 'small' }, `Then ${plural(empty, 'jump')} home with an empty hold, which is not counted as risk.`) : null,
      ),
    ),
    h('div', { class: 'block' }, hot.length ? hot : h('p', { class: 'muted' }, 'No system on this route had ganks worth flagging in the last 7 days.'), detour),
  ];
}

function shipTab(o) {
  const pick = o.ship.ships.find((s) => s.key === o.ship.recommended);
  const g = o.ship.assumptions.ganker;
  const verdict = (s) => {
    if (!s.fits && !o.ship.splitTrips) return `Hold too small (${plural(s.trips, 'trip')})`;
    if (s.overBudget) return 'Over your budget';
    if (!s.gank.concord) return 'No CONCORD on this route';
    return s.gank.profitable ? `Worth ganking: loot pays about ${short(s.gank.expectedDrop)}` : 'Not worth ganking';
  };
  return [
    h('div', { class: 'block' }, h('h3', null, o.ship.splitTrips ? `${pick.label}, in ${o.ship.splitTrips} trips` : pick.label, h('span', null, pick.examples)), h('p', { class: 'muted' }, o.ship.why)),
    h(
      'details',
      { class: 'more-detail' },
      h('summary', null, 'Compare ships'),
      h(
        'table',
        null,
        h('thead', null, h('tr', null, h('th', null, 'Ship'), h('th', { class: 'r' }, 'Hold m³'), h('th', { class: 'r' }, 'Hull price'), h('th', { class: 'r' }, 'Cost to gank it here'), h('th', null, 'Verdict'))),
        h(
          'tbody',
          null,
          o.ship.ships.map((s) =>
            h(
              'tr',
              null,
              h('td', null, s.label),
              h('td', { class: 'r num' }, fmt(s.cargoM3)),
              h('td', { class: 'r num' }, s.hullPrice != null ? short(s.hullPrice) : '?'),
              h('td', { class: 'r num', title: s.gank.concord ? `About ${fmt(s.ehp)} EHP: ${plural(s.gank.gankers, 'gank ship')}` : null }, s.gank.concord ? short(s.gank.gankCost) : '-'),
              h('td', null, verdict(s)),
            ),
          ),
        ),
      ),
      h('p', { class: 'small', style: { marginTop: '12px' } }, `Rough estimates for typical cheap fits, not measurements. Assumes a gank ${g.ship} doing about ${g.dps} damage a second, costing about ${short(g.costIsk)}, with loot dropping half the time.`),
    ),
  ];
}

// Asks before anything happens, and says what will. The installed app only
// copies a request for the user to paste into an AI assistant of their own;
// a source checkout can instead open Claude Code in a terminal.
const CONFIRM_COPY = (n) =>
  `Ask an AI assistant to check option ${n}?\n\n`
  + 'This will copy a request to your clipboard: the route, the cargo and the risk notes from this plan. '
  + 'Paste it into Claude, ChatGPT or another assistant, ideally one with web search.\n\n'
  + 'Nothing is sent anywhere and nothing runs on your computer. '
  + 'When the assistant answers, copy its reply and press "Paste reply" to keep it with this plan.';
const CONFIRM_TERMINAL = (n) =>
  `Ask Claude Code to check option ${n}?\n\n`
  + 'This will open a terminal and start Claude Code in this project folder. It searches the web for recent '
  + 'gank reports on the route, may run the planner and add intel notes, and writes its verdict into this plan.\n\n'
  + 'Claude Code must be installed and signed in. It runs on your computer until you close the terminal.';

function claudeTab(o) {
  const p = state.plan;
  const note = state.claudeNote.get(p.id);
  const ask = async (e) => {
    const button = e.target;
    let mode = 'copy';
    try {
      mode = await api.invoke('claude:mode');
    } catch {
      /* browser preview: falls through to the error below */
    }
    if (!confirm(mode === 'terminal' ? CONFIRM_TERMINAL(o.n) : CONFIRM_COPY(o.n))) return;
    button.disabled = true;
    try {
      if (mode === 'terminal') {
        const res = await api.invoke('claude:review', { runId: p.id, option: o.n });
        state.claudeNote.set(p.id, `Claude is checking this plan in a ${res.terminal} window. Its verdict will appear here when it is written.`);
      } else {
        await api.invoke('claude:copyRequest', { runId: p.id, option: o.n });
        state.claudeNote.set(p.id, 'Request copied. Paste it into your AI assistant, then copy its answer and press Paste reply.');
      }
    } catch (err) {
      state.claudeNote.set(p.id, cleanError(err.message));
    }
    renderTabs();
  };
  const paste = async () => {
    try {
      await api.invoke('claude:pasteReply', p.id);
      const run = await api.invoke('runs:get', p.id);
      if (run && run.review) state.plan.review = run.review;
      state.claudeNote.set(p.id, 'Saved with this plan.');
      refreshRuns();
    } catch (err) {
      state.claudeNote.set(p.id, cleanError(err.message));
    }
    renderTabs();
  };
  return [
    h(
      'div',
      { class: 'block' },
      h('div', { class: 'actions' }, h('button', { onclick: ask }, p.review ? 'Ask again' : 'Ask an AI to check this route'),
        api.inApp ? h('button', { class: 'link', title: 'Save the assistant\'s answer from your clipboard with this plan', onclick: paste }, 'Paste reply') : null,
        api.inApp ? h('button', { class: 'link', title: 'The whole plan as one HTML page, saved in the plan folder', onclick: () => api.invoke('run:openReport', p.id).catch((e) => showError(cleanError(e.message))) }, 'Open HTML report') : null,
        api.inApp ? h('button', { class: 'link', onclick: () => api.invoke('run:openFolder', p.id) }, 'Open plan folder') : null),
      h('p', { class: 'muted' }, note || 'An AI assistant can read recent forum and news reports about the risky systems on this route, and answer what-ifs.'),
      p.review ? renderMarkdown(p.review) : null,
    ),
  ];
}

// ---------- map ----------
// One map for the life of the window: the canvas keeps its zoom and drag
// handlers, so it is created once and put back each time the tab is drawn.
function starMap() {
  if (!state.star) {
    const canvas = h('canvas', { id: 'map' });
    const tip = h('div', { class: 'maptip', hidden: true });
    const map = createStarMap(canvas, tip);
    if (state.mapData) map.setData(state.mapData);
    state.star = { wrap: h('div', { class: 'mapwrap' }, canvas, tip), map };
  }
  return state.star;
}

function starMapBlock() {
  const p = state.plan;
  const hasMarket = Array.isArray(p.market) && p.market.length > 0;
  if (!hasMarket) state.mapMode = 'route';
  const mode = (key, text) =>
    h(
      'button',
      {
        class: state.mapMode === key ? 'on' : '',
        onclick: () => {
          state.mapMode = key;
          renderTabs();
        },
      },
      text,
    );
  const st = p.stats || {};
  const searched = st.buyOrders && st.systems ? ` This plan read ${fmt(st.buyOrders)} buy orders in ${st.regions} regions, found ${fmt(st.systems)} systems that would buy your loot, and compared ${fmt(st.candidates)} ways to sell it.` : '';
  const note = state.mapMode === 'market' ? `Each circle is a system that would buy your loot. The bigger the circle, the more selling everything there pays.${searched}` : 'Blue is this plan, dashed is the empty trip home, grey lines are the other plans. A ring marks gank risk.';
  return h(
    'div',
    { class: 'block' },
    h('div', { class: 'mapbar' }, hasMarket ? h('div', { class: 'seg' }, mode('route', 'Route'), mode('market', 'Where it sells')) : h('span'), h('span', { class: 'small' }, 'Scroll to zoom, drag to move, double-click to reset')),
    starMap().wrap,
    h('p', { class: 'small mapnote' }, note),
  );
}

function showStarMap(o) {
  const p = state.plan;
  starMap().map.show({
    key: `${p.id}|${o.n}|${state.mapMode}`,
    mode: state.mapMode,
    route: o.route,
    others: (p.options || []).filter((x) => x.n !== o.n).map((x) => ({ ids: x.route.filter((s) => s.loaded).map((s) => s.systemId), stopIds: x.stops.map((s) => s.systemId) })),
    market: p.market || [],
  });
}

// ---------- Claude's review (a small, safe subset of Markdown) ----------
function inline(text) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s)]+)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(h('b', null, m[1]));
    else if (m[2]) out.push(h('code', null, m[2]));
    else {
      const url = m[4] || m[5];
      out.push(h('span', { class: 'link', title: url, onclick: () => api.invoke('open:external', url).catch(() => {}) }, m[3] || url));
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function renderMarkdown(md) {
  const root = h('div', { class: 'review' });
  let list = null;
  for (const raw of String(md).split(/\r?\n/)) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) list = null;
    else if ((m = /^#{1,6}\s+(.*)$/.exec(line))) {
      list = null;
      root.append(h('h4', null, inline(m[1])));
    } else if ((m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line))) {
      if (!list) root.append((list = h('ul')));
      list.append(h('li', null, inline(m[1])));
    } else {
      list = null;
      root.append(h('p', null, inline(line)));
    }
  }
  return root;
}

// ---------- history, map data, status ----------
async function refreshRuns() {
  const runs = await api.invoke('runs:list').catch(() => []);
  put($('runs'), 
    ...runs.map((r) => {
      const when = new Date(r.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const li = h('li', { onclick: () => openRun(r.id), title: `${plural(r.items, 'item type')} from ${r.start}${r.hasReview ? ', reviewed' : ''}` }, h('span', null, when), h('span', { class: 'num' }, short(r.bestNet)));
      li.dataset.id = r.id;
      if (state.plan && state.plan.id === r.id) li.classList.add('current');
      return li;
    }),
  );
  if (!runs.length) $('runs').append(h('li', { style: { cursor: 'default' } }, 'None yet'));
}

async function openRun(id) {
  if (state.busy) return;
  const run = await api.invoke('runs:get', id).catch(() => null);
  if (!run) return showError('That plan could not be opened.');
  showError(null);
  if (run.input) $('paste').value = run.input;
  setPlan(run);
}

async function loadMap() {
  const res = await api.invoke('map:get').catch(() => ({ systems: [] }));
  state.map = res.systems || [];
  state.mapById = new Map(state.map.map((s) => [s[0], s]));
  state.mapData = res;
  if (state.star) state.star.map.setData(res);
  put($('system-names'), ...state.map.map((s) => h('option', { value: s[1] })));
}

async function refreshInfo() {
  const info = await api.invoke('app:info').catch(() => null);
  if (!info) return;
  const parts = [info.meta ? `Map data build ${info.meta.build}` : 'Map data downloads on the first plan'];
  for (const b of info.budgets || []) parts.push(`${Math.round((b.remaining / b.limit) * 100)}% of the ESI request budget left`);
  $('data-status').textContent = `${parts.join('. ')}.`;
}

async function onReviewUpdated({ id }) {
  refreshRuns();
  if (!state.plan || state.plan.id !== id) return;
  const run = await api.invoke('runs:get', id).catch(() => null);
  if (!run || !run.review) return;
  state.plan.review = run.review;
  state.claudeNote.set(id, 'The review is below.');
  state.tab = 'claude';
  renderTabs();
}

async function init() {
  const sel = $('s-minsec');
  for (let s = 10; s >= 1; s--) sel.append(h('option', { value: (s / 10).toFixed(1) }, `${(s / 10).toFixed(1)}${s === 5 ? ' high-sec' : s === 4 ? ' low-sec' : ''}`));
  sel.append(h('option', { value: '-1' }, 'Anywhere'));
  fillForm(await api.invoke('settings:get'));
  try {
    $('paste').value = localStorage.getItem('esp.paste') || '';
  } catch {
    /* no saved paste */
  }
  $('plan-btn').addEventListener('click', runPlan);
  $('paste').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runPlan();
  });
  window.addEventListener('resize', () => {
    const o = current();
    if (o && state.tab === 'route' && state.star) state.star.map.redraw();
  });
  api.on('plan:progress', showProgress);
  api.on('review:updated', onReviewUpdated);
  await Promise.all([loadMap(), refreshRuns(), refreshInfo()]);
}

init().catch((err) => showError(cleanError(err.message)));
