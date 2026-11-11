// The HTML report and the short JSON summary written next to every plan.
// The report is one self-contained file: no scripts, no outside resources,
// so it opens the same anywhere and can be kept or shared as it is.
const knownGank = require('./gank-systems.json');

const SEC_COLORS = { '1.0': '#2c74df', '0.9': '#3a9aeb', '0.8': '#4ecef8', '0.7': '#60dba3', '0.6': '#71e754', '0.5': '#f5ff83', '0.4': '#dc6c06', '0.3': '#ce440f', '0.2': '#bb1116', '0.1': '#731f1f', '0.0': '#8d3264' };
const secColor = (sec) => SEC_COLORS[sec <= 0 ? '0.0' : Math.min(1, sec).toFixed(1)] || '#8d3264';
const RISK = { low: '#4fc98a', medium: '#e3b341', high: '#ec5a5e' };

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isk = (n) => Math.round(n).toLocaleString('en-US');
const short = (n) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
};
const sec = (s) => `<span class="sec" style="color:${secColor(s)}">${s.toFixed(1)}</span>`;

// The short machine-readable summary: one row per option.
function summaryOf(plan) {
  return (plan.options || []).map((o) => ({ option: o.n, stations: o.stations, isk_net: o.iskNet, jumps: o.jumps, min_sec: o.minSec, risk: o.risk.level, tags: o.tags }));
}

// Systems on the loaded legs of a route that players commonly name as gank
// spots. The live zKillboard numbers in the plan are the real measure; this
// list is a reminder that does not depend on the last seven days.
function gankWarnings(option) {
  const names = new Set(option.route.filter((s) => s.loaded).map((s) => s.name.toLowerCase()));
  return knownGank.systems.filter((g) => names.has(g.name.toLowerCase()));
}

function routeHtml(route) {
  return route
    .map((s) => {
      const r = s.risk && s.risk.level !== 'low' ? ` style="border-color:${RISK[s.risk.level]}"` : '';
      const star = s.stops && s.stops.length ? ' ★' : '';
      return `<span class="hop${s.loaded ? '' : ' empty'}"${r} title="${esc(s.region)}">${esc(s.name)} ${sec(s.sec)}${star}</span>`;
    })
    .join('<span class="arrow">›</span>');
}

function optionHtml(o, plan) {
  const legs = (o.legs || []).map((l) => `${l.jumps} ${l.jumps === 1 ? 'jump' : 'jumps'} ${l.loaded ? `to ${esc(l.to)}` : 'home'}`).join(' → ');
  const stops = o.stops
    .map((s) => {
      const rows = s.sales.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${isk(x.qty)}</td><td class="r">${isk(x.avgPrice)}</td><td class="r">${isk(x.net)}</td></tr>`).join('');
      return `<h4>${esc(s.station)} <small>${esc(s.system)} ${sec(s.sec)} · ${esc(s.region)}${s.isStructure ? ' · player structure' : ''}</small><span class="r">${isk(s.net)} ISK</span></h4>
<table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price each</th><th class="r">Net</th></tr></thead><tbody>${rows}</tbody></table>`;
    })
    .join('');
  const notes = [];
  for (const u of o.unsold || []) notes.push(`Keep ${isk(u.qty)} × ${esc(u.name)}: ${esc(u.reason)}.`);
  for (const a of o.advice || []) for (const n of a.notes) notes.push(`${esc(a.name)}: ${esc(n)}.`);
  for (const h of o.risk.hotspots || []) notes.push(`<b style="color:${RISK[h.level]}">${esc(h.name)}, ${h.level} risk:</b> ${h.reasons.map(esc).join('; ')}.`);
  for (const g of gankWarnings(o)) notes.push(`<b style="color:${RISK.high}">${esc(g.name)}</b> is a well-known gank system: ${esc(g.note)}`);
  const ship = o.ship && o.ship.ships.find((s) => s.key === o.ship.recommended);
  return `<section class="card${o.recommended ? ' rec' : ''}">
<header><span class="n">#${o.n}</span>${o.tags.map((t) => `<span class="tag${t === 'Recommended' ? ' on' : ''}">${esc(t)}</span>`).join('')}</header>
<div class="isk">${isk(o.iskNet)} <small>ISK after tax</small></div>
<p class="facts">${o.jumps} jumps · ${o.stations} ${o.stations === 1 ? 'stop' : 'stops'} · lowest security ${sec(o.minSec)} · <span style="color:${RISK[o.risk.level]}">${o.risk.level} risk</span>${o.gainVsLocal != null && !o.tags.includes('Stay local') ? ` · ${o.gainVsLocal >= 0 ? '+' : ''}${short(o.gainVsLocal)} vs selling in ${esc(plan.home.region)}` : ''}${o.iskPerExtraJump ? ` · ${short(o.iskPerExtraJump)} per extra jump` : ''}</p>
${legs ? `<p class="legs">${legs}</p>` : ''}
${o.recommendedWhy ? `<p class="why">${esc(o.recommendedWhy)}</p>` : ''}
${stops}
<div class="route">${routeHtml(o.route)}</div>
${ship ? `<p class="why">Ship: ${esc(ship.label)} (${esc(ship.examples)}). ${esc(o.ship.why)}</p>` : ''}
${notes.length ? `<ul class="notes">${notes.map((n) => `<li>${n}</li>`).join('')}</ul>` : ''}
</section>`;
}

function reportHtml(plan) {
  const when = new Date(plan.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const items = (plan.items || [])
    .map((i) => `<tr><td>${esc(i.name)}</td><td class="r">${isk(i.qty)}</td><td class="r">${i.m3}</td><td class="r">${i.best ? isk(i.best.price) : '-'}</td><td>${i.best ? `${esc(i.best.system)}, ${esc(i.best.region)}` : 'no buyers in reach'}</td><td class="r">${i.localBest ? isk(i.localBest.price) : '-'}</td></tr>`)
    .join('');
  const unresolved = (plan.unresolved || []).map((u) => `<tr><td>${esc(u.name)}</td><td class="r">${isk(u.qty)}</td><td colspan="4" class="muted">Skipped: ${esc(u.reason)}${u.suggestions && u.suggestions.length ? `. Did you mean ${u.suggestions.map(esc).join(' or ')}?` : ''}</td></tr>`).join('');
  const warnings = (plan.warnings || []).map((w) => `<li>${esc(w.text)}</li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sell plan ${esc(plan.id)}</title>
<style>
:root{--bg:#0d1117;--panel:#131920;--line:#232d38;--text:#e3e8ee;--muted:#8794a3;--accent:#4ecef8}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 "Segoe UI",system-ui,sans-serif;padding:40px 16px}
main{max-width:900px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}h2{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin:36px 0 10px}
h4{display:flex;gap:10px;align-items:baseline;margin:16px 0 6px;font-size:14px}h4 small{color:var(--muted);font-weight:400}h4 .r{margin-left:auto;font-family:Consolas,monospace}
.muted{color:var(--muted)}.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:18px 20px;margin-bottom:14px}.card.rec{border-color:var(--accent)}
header{display:flex;gap:6px;align-items:center}.n{color:var(--muted);font-size:12px;margin-right:4px}.tag{font-size:11px;border:1px solid var(--line);border-radius:99px;padding:1px 8px;color:var(--muted)}.tag.on{background:var(--accent);color:#06222c;border-color:var(--accent);font-weight:700}
.isk{font:600 28px Consolas,monospace;margin:8px 0 4px}.isk small{font:13px "Segoe UI",sans-serif;color:var(--muted)}.facts,.legs,.why{margin:4px 0;color:var(--muted)}.facts{color:var(--text)}
table{width:100%;border-collapse:collapse}th{text-align:left;font-weight:400;color:var(--muted);font-size:12px;padding:4px 0}td{border-top:1px solid var(--line);padding:6px 0}.r{text-align:right;padding-left:18px;font-family:Consolas,monospace}
.route{display:flex;flex-wrap:wrap;gap:6px 4px;align-items:center;margin:14px 0 6px}.hop{border:1px solid var(--line);border-radius:99px;padding:1px 8px;font-size:12px;white-space:nowrap}.hop.empty{opacity:.5}.sec{font-family:Consolas,monospace}.arrow{color:var(--line)}
.notes{color:var(--muted);padding-left:18px;margin:10px 0 0}.notes li{margin-bottom:4px}.warn li{color:#e3b341}
</style></head><body><main>
<h1>Sell plan from ${esc(plan.home.name)}</h1>
<p class="muted">${esc(when)} · ${plan.totals.itemKinds} item types · ${plan.totals.cargoM3} m³ · worth roughly ${short(plan.totals.estValue)} ISK · minimum security ${plan.settings.minSec} · ${plan.settings.returnTrip ? 'return trip counted' : 'one way'} · sales tax ${plan.settings.salesTax}%</p>
${warnings ? `<h2>Warnings</h2><ul class="notes warn">${warnings}</ul>` : ''}
<h2>Options, best first</h2>
${(plan.options || []).map((o) => optionHtml(o, plan)).join('')}
<h2>Your items</h2>
<table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">m³</th><th class="r">Best price</th><th>Where</th><th class="r">Best in ${esc(plan.home.region)}</th></tr></thead><tbody>${items}${unresolved}</tbody></table>
<p class="muted" style="margin-top:30px">Prices from ESI buy orders at the time of planning. Route risk from zKillboard over the last 7 days.</p>
</main></body></html>`;
}

module.exports = { reportHtml, summaryOf, gankWarnings };
