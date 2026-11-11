'use strict';

// Stats tab: how well exploration pays, what goes wrong, what spawns where.
const ST = { days: 0, data: null };

const pct = (v) => (v == null ? '-' : `${Math.round(v * 100)}%`);
const iskOr = (v) => (v == null ? '-' : short(v));

function tile(label, value, tip) {
  return h('div', { class: 'tile', title: tip }, h('span', { class: 'small' }, label), h('b', { class: 'num' }, value));
}

function table(cols, rows, empty = 'No data yet') {
  if (!rows.length) return h('p', { class: 'muted' }, empty);
  return h('table', { class: 'xtable' }, h('thead', null, h('tr', null, cols.map((c) => h('th', { class: c.r ? 'r' : '', title: c.tip || null }, c.label)))), h('tbody', null, rows.map((r) => h('tr', null, cols.map((c) => h('td', { class: c.r ? 'r num' : '' }, c.get(r)))))));
}

const siteCols = (label) => [
  { label, get: (g) => g.key },
  { label: 'Sites', r: true, get: (g) => g.sites },
  { label: 'ISK', r: true, get: (g) => short(g.isk) },
  { label: 'Per site', r: true, get: (g) => short(g.iskPerSite) },
  { label: 'Per hour in site', r: true, tip: 'ISK per hour spent inside sites of this kind (travel and scanning not counted)', get: (g) => iskOr(g.iskPerHour) },
];

function renderStats() {
  const root = $('view-stats');
  const d = ST.data;
  if (root.hidden) return;
  const period = h(
    'div',
    { class: 'seg' },
    [[7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'All time']].map(([days, label]) =>
      h('button', { class: ST.days === days ? 'on' : '', onclick: () => { ST.days = days; loadStats(); } }, label),
    ),
  );
  if (!d) return put(root, h('div', { class: 'page-inner' }, h('h1', { class: 'page-title' }, 'Stats'), h('p', { class: 'muted' }, 'Loading')));
  const t = d.totals;
  const sp = d.spawns;
  const shareTotal = Object.values(sp.share).reduce((a, b) => a + b, 0) || 1;
  put(
    root,
    h(
      'div',
      { class: 'page-inner' },
      h('div', { class: 'stats-head' }, h('h1', { class: 'page-title' }, 'Stats'), period, h('button', { title: 'Every table as CSV, plus one JSON file with everything, in data/exports', onclick: () => api.invoke('stats:export').catch((e) => alert(cleanError(e.message))) }, 'Export CSV / JSON')),
      h('div', { class: 'tiles' },
        tile('ISK per hour', iskOr(t.iskPerHour), 'Logged loot value divided by active session time (pauses not counted)'),
        tile('ISK', short(t.isk)),
        tile('Hours', t.hours.toFixed(1)),
        tile('Sessions', t.sessions),
        tile('Sites', t.sites),
        tile('ISK per site', iskOr(t.iskPerSite)),
      ),
      d.sold ? h('p', { class: 'small' }, `From your wallet: logged loot sold for ${short(d.sold.iskSold)} ISK, logged at ${short(d.sold.loggedValueOfSold)}.`) : null,

      h('h2', { class: 'label' }, 'By week'),
      table([{ label: 'Week', get: (w) => w.week }, { label: 'Sessions', r: true, get: (w) => w.sessions }, { label: 'Hours', r: true, get: (w) => (w.ms / 3600000).toFixed(1) }, { label: 'ISK', r: true, get: (w) => short(w.isk) }, { label: 'Per hour', r: true, get: (w) => iskOr(w.iskPerHour) }], d.weeks),

      h('h2', { class: 'label' }, 'By site type'),
      table(siteCols('Type'), d.byKind),
      h('h2', { class: 'label' }, 'By level'),
      table(siteCols('Level'), d.byLevel),
      h('h2', { class: 'label' }, 'By faction'),
      table(siteCols('Faction'), d.byFaction),
      h('h2', { class: 'label' }, 'By region'),
      table(siteCols('Region'), d.byRegion),

      h('h2', { class: 'label' }, 'Hacking'),
      table(
        [
          { label: 'Container', get: (g) => g.base },
          { label: 'Attempts', r: true, get: (g) => g.attempts },
          { label: 'Fail rate', r: true, tip: 'Failed attempts out of all attempts', get: (g) => pct(g.failRate) },
          { label: 'Lost', r: true, tip: 'Containers that blew up, out of those cleared or lost', get: (g) => `${g.lost} (${pct(g.lostRate)})` },
          { label: 'Avg loot', r: true, tip: 'Average value of a cleared container of this type that had loot', get: (g) => iskOr(g.avgIsk) },
          { label: 'ISK lost', r: true, tip: 'Lost containers times the average loot of a cleared one: an estimate', get: (g) => iskOr(g.iskLost) },
        ],
        d.hacking,
      ),

      h('h2', { class: 'label' }, 'Spawns'),
      h('p', { class: 'small' }, `${sp.signatures} signatures in ${sp.systemsScanned} scanned systems${sp.perSystem ? `, ${sp.perSystem.toFixed(1)} per system` : ''}.`),
      h('div', { class: 'bars' }, Object.entries(sp.share).sort((a, b) => b[1] - a[1]).map(([g, n]) => h('div', { class: 'barrow' }, h('span', null, g), h('div', { class: 'bar' }, h('i', { style: { width: `${(n / shareTotal) * 100}%` } })), h('span', { class: 'num' }, `${n} · ${pct(n / shareTotal)}`)))),
      Object.keys(sp.levels).length ? h('p', { class: 'small', style: { marginTop: '10px' } }, 'Site levels: ', Object.entries(sp.levels).sort().map(([k, n]) => `${k}: ${n}`).join(', ')) : null,
      table([{ label: 'Region', get: (r) => r.region }, { label: 'Systems', r: true, get: (r) => r.systems }, { label: 'Signatures', r: true, get: (r) => r.signatures }, { label: 'Per system', r: true, get: (r) => r.perSystem.toFixed(1) }, { label: 'Relic', r: true, get: (r) => r.relic }, { label: 'Data', r: true, get: (r) => r.data }, { label: 'Gas', r: true, get: (r) => r.gas }, { label: 'Wormhole', r: true, get: (r) => r.wormhole }], sp.regions),
    ),
  );
}

async function loadStats() {
  ST.data = await api.invoke('stats:get', { days: ST.days }).catch(() => null);
  renderStats();
}

registerView('stats', { show: loadStats });
