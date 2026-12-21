#!/usr/bin/env node
// Command line for the planner. The Electron app and the Claude skill both
// drive the same code; this is the way in for a terminal (and for Claude).
//
//   node planner/cli.js plan --file loot.txt [--start Fovihi] [--min-sec 0.5]
//   node planner/cli.js show [runId] [--option 2] [--json]
//   node planner/cli.js runs
//   node planner/cli.js risk <system>
//   node planner/cli.js intel add --system Uedama --level caution --note "..." --source URL [--days 14]
//   node planner/cli.js intel list | intel remove <id>
//   node planner/cli.js setup [--force] [--zip path]
//   node planner/cli.js budget
//   node planner/cli.js fees                                  your tax, broker fee, standings
//   node planner/cli.js fees standing "Brutor Tribe" 2.15     (or: none, to remove)
//   node planner/cli.js fees station "<station name>" 2.4     an exact fee read off the sell window
//   node planner/cli.js fees at "<station name>"              what you would pay there, and why
const fs = require('fs');
const path = require('path');
const { dirs, ensureDirs } = require('./paths');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    if (key.startsWith('no-')) out[key.slice(3)] = false;
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[key] = argv[++i];
    else out[key] = true;
  }
  return out;
}

const isk = (v) => (v == null ? '-' : Math.round(v).toLocaleString('en-US'));
const short = (v) => {
  const a = Math.abs(v);
  return a >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(0)}k` : String(Math.round(v));
};

function printPlan(p, onlyOption = null) {
  const out = [];
  out.push(`Plan ${p.id}  from ${p.home.name} (${p.home.region}, ${p.home.sec.toFixed(1)})  min security ${p.settings.minSec}  return trip ${p.settings.returnTrip ? 'yes' : 'no'}`);
  out.push(`${p.totals.itemKinds} item types, ${p.totals.cargoM3} m3, rough value ${short(p.totals.estValue)} ISK`);
  out.push('');
  if (!onlyOption) {
    out.push(' #  net ISK        jumps  stops  min sec  risk    vs local      ISK/extra jump  tags');
    for (const o of p.options) {
      out.push(
        `${String(o.n).padStart(2)}  ${isk(o.iskNet).padStart(13)}  ${String(o.jumps).padStart(5)}  ${String(o.stations).padStart(5)}  ${o.minSec.toFixed(1).padStart(7)}  ${o.risk.level.padEnd(6)}  ${(o.gainVsLocal == null ? '-' : (o.gainVsLocal >= 0 ? '+' : '') + short(o.gainVsLocal)).padStart(10)}  ${(o.iskPerExtraJump == null ? '-' : short(o.iskPerExtraJump)).padStart(14)}  ${o.tags.join(', ')}`,
      );
    }
    out.push('');
  }
  for (const o of p.options) {
    if (onlyOption ? o.n !== onlyOption : !o.recommended) continue;
    out.push(`Option ${o.n}${o.recommended ? ' (recommended)' : ''}: ${isk(o.iskNet)} ISK net, ${o.jumps} jumps, lowest security ${o.minSec.toFixed(1)}, ${o.risk.level} risk`);
    if (o.recommendedWhy) out.push(`  Why: ${o.recommendedWhy}`);
    for (const s of o.stops) {
      out.push(`  Sell at ${s.station} [${s.system} ${s.sec.toFixed(1)}, ${s.region}]: ${isk(s.net)} ISK`);
      if (s.brokerFee && s.brokerFee.source !== 'base') out.push(`    Broker fee for sell orders here: ${s.brokerFee.pct}% (${s.brokerFee.note})`);
      for (const x of s.sales) out.push(`    ${x.qty.toLocaleString('en-US').padStart(9)} x ${x.name.padEnd(40)} @ ${isk(x.avgPrice).padStart(12)}  = ${isk(x.net)} net${x.orders > 1 ? `  (${x.orders} orders, down to ${isk(x.lowPrice)})` : ''}`);
    }
    for (const u of o.unsold) out.push(`  Unsold: ${u.qty.toLocaleString('en-US')} x ${u.name} (${u.reason})`);
    for (const a of o.advice) for (const n of a.notes) out.push(`  Note, ${a.name}: ${n}`);
    if (o.legs && o.legs.length) out.push(`  Legs: ${o.legs.map((l) => `${l.from} > ${l.to}: ${l.jumps} ${l.jumps === 1 ? 'jump' : 'jumps'}${l.loaded ? '' : ' (empty hold)'}`).join(', ')}`);
    out.push(`  Route: ${o.route.map((s) => `${s.name}(${s.sec.toFixed(1)}${s.risk && s.risk.level !== 'low' ? `,${s.risk.level.toUpperCase()}` : ''})${s.stops.length ? '*' : ''}`).join(' > ')}`);
    for (const h of o.risk.hotspots) out.push(`  Risk, ${h.name} [${h.level}]: ${h.reasons.join('; ')}`);
    if (o.detour) out.push(o.detour.possible ? `  Detour around ${o.detour.avoids.join(', ')}: ${o.detour.extraJumps >= 0 ? '+' : ''}${o.detour.extraJumps} jumps, ${o.detour.risk.level} risk${o.detour.safer ? '' : ' (not actually safer)'}` : `  ${o.detour.text}`);
    const ship = o.ship.ships.find((s) => s.key === o.ship.recommended);
    out.push(`  Ship: ${ship.label} (${ship.examples}). ${o.ship.why}`);
    out.push('');
  }
  for (const w of p.warnings) out.push(`Warning: ${w.text}`);
  if (p.dir) out.push(`Saved: ${path.join(p.dir, 'plan.json')}  (${p.tookMs} ms, ${p.http.network} requests, ${p.http.cached} from cache)`);
  const budgets = (p.http && p.http.budgets) || [];
  if (budgets.length) out.push(printBudgets(budgets));
  return out.join('\n');
}

function printBudgets(budgets) {
  return budgets
    .map((b) => `ESI budget, ${b.group}: ${b.remaining.toLocaleString('en-US')} of ${b.limit.toLocaleString('en-US')} tokens left per ${b.windowMin} min${b.blockedForMs ? ` (blocked for ${Math.ceil(b.blockedForMs / 1000)} s)` : ''}`)
    .join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  ensureDirs();

  if (cmd === 'setup') {
    const { ensureStatic } = require('./static');
    const res = await ensureStatic({ force: !!args.force, zipPath: typeof args.zip === 'string' ? path.resolve(args.zip) : undefined, onProgress: (e) => process.stderr.write(`\r${e.message}        `) });
    process.stderr.write('\n');
    console.log(res.updated ? `Static data built: ${JSON.stringify(res.counts)} (build ${res.meta.build})` : `Static data is current (build ${res.meta.build}).`);
    return;
  }

  if (cmd === 'budget') {
    const budgets = require('./http').rateStatus();
    console.log(budgets.length ? printBudgets(budgets) : 'No ESI budget on record yet (it is learned from the first plan).');
    return;
  }

  if (cmd === 'plan') {
    const { plan } = require('./plan');
    const text = args.file ? fs.readFileSync(path.resolve(String(args.file)), 'utf8') : fs.readFileSync(0, 'utf8');
    const settings = {};
    if (args.start) settings.start = String(args.start);
    if (args['min-sec'] != null) settings.minSec = Number(args['min-sec']);
    if (args.return === false) settings.returnTrip = false;
    if (args.return === true) settings.returnTrip = true;
    // --tax / --broker give the percentages outright; --accounting and
    // --broker-relations give skill levels and let the formulas work them out.
    if (args.tax != null) Object.assign(settings, { salesTax: Number(args.tax), accountingLevel: null });
    if (args.broker != null) Object.assign(settings, { brokerFee: Number(args.broker), brokerRelationsLevel: null });
    if (args.accounting != null) settings.accountingLevel = Number(args.accounting);
    if (args['broker-relations'] != null) settings.brokerRelationsLevel = Number(args['broker-relations']);
    if (args.structures != null) settings.includeStructures = args.structures !== false;
    if (args['max-stops'] != null) settings.maxStops = Number(args['max-stops']);
    if (args['isk-per-jump'] != null) settings.iskPerJump = Number(args['isk-per-jump']);
    if (args.exclude) settings.excludeRegions = String(args.exclude).split(',').map((s) => s.trim());
    const quiet = !!args.json || !process.stderr.isTTY;
    const res = await plan({ text, settings, onProgress: (e) => !quiet && process.stderr.write(`\r${e.message}                `) });
    if (!quiet) process.stderr.write('\r                                                  \r');
    console.log(args.json ? JSON.stringify(res, null, 2) : printPlan(res));
    return;
  }

  if (cmd === 'show' || cmd === 'runs') {
    const { listRuns, loadRun } = require('./plan');
    const runs = listRuns();
    if (cmd === 'runs') {
      for (const r of runs) console.log(`${r.id}  from ${r.start}  ${r.items} items  recommended ${isk(r.bestNet)} ISK${r.hasReview ? '  [reviewed]' : ''}`);
      if (!runs.length) console.log('No plans yet.');
      return;
    }
    const id = args._[1] || (runs[0] && runs[0].id);
    const run = id ? loadRun(id) : null;
    if (!run) throw new Error('No such plan. List them with: node planner/cli.js runs');
    if (args.json) console.log(JSON.stringify(run, null, 2));
    else {
      console.log(printPlan(run, args.option ? Number(args.option) : null));
      if (run.review) console.log(`\n--- Claude review ---\n${run.review}`);
    }
    return;
  }

  if (cmd === 'risk') {
    const { ensureStatic, loadTypes } = require('./static');
    const { loadUniverse } = require('./universe');
    const risk = require('./risk');
    await ensureStatic();
    const uni = loadUniverse();
    const sys = uni.system(args._.slice(1).join(' '));
    if (!sys) throw new Error('Unknown system.');
    const digest = await risk.getDigest(sys.id, { uni, types: loadTypes() });
    const live = await risk.fetchLive();
    const exposure = { cargoValue: Number(args.cargo || 10e6), shipValue: Number(args.ship || 1e6) };
    const res = risk.scoreSystem(sys, digest, exposure, [], live, risk.loadIntel());
    if (args.json) return void console.log(JSON.stringify({ result: res, digest }, null, 2));
    console.log(`${sys.name} (${sys.dsec.toFixed(1)}, ${uni.regionName(sys.regionId)}): ${res.level} risk, score ${res.score}  [for a ${short(exposure.cargoValue)} cargo in a ${short(exposure.shipValue)} ship]`);
    for (const r of res.reasons) console.log(`  ${r}`);
    if (digest) {
      console.log(`  ${digest.total} kills on record over ${digest.spanDays.toFixed(1)} days, ${digest.concord} by CONCORD`);
      for (const g of digest.ganks.slice(0, 15)) console.log(`    ${new Date(g.t).toISOString().slice(0, 16)}  ${g.ship.padEnd(22)} ${short(g.value).padStart(8)}${g.gateTo ? `  on the ${uni.systems.get(g.gateTo).name} gate` : ''}`);
    }
    return;
  }

  if (cmd === 'fees') {
    const { ensureStatic } = require('./static');
    const { loadUniverse } = require('./universe');
    const fees = require('./fees');
    const s = require('./plan').loadSettings();
    await ensureStatic();
    const uni = loadUniverse();
    const tax = s.accountingLevel != null ? fees.salesTaxFor(s.accountingLevel) : s.salesTax;
    const base = s.brokerRelationsLevel != null ? fees.baseBrokerFee(s.brokerRelationsLevel) : s.brokerFee;
    const sub = args._[1];
    if (sub === 'standing') {
      const [name, value] = [args._[2], args._[3]];
      if (!name || value == null) throw new Error('Usage: fees standing "<corporation or faction>" <standing | none>');
      const owner = fees.setStanding(name, value === 'none' ? null : value, uni);
      console.log(value === 'none' ? `Removed your standing with ${owner.name}.` : `Saved: ${owner.name} (${owner.kind}) ${Number(value)}.`);
    } else if (sub === 'station') {
      const [name, value] = [args._[2], args._[3]];
      if (!name || value == null) throw new Error('Usage: fees station "<station name>" <broker fee % | none>');
      const st = fees.setStationFee(name, value === 'none' ? null : value, uni);
      console.log(value === 'none' ? `Removed the recorded fee for ${st.name}.` : `Saved: ${Number(value)}% broker fee at ${st.name}.`);
    } else if (sub === 'at') {
      const st = fees.findStation(args._.slice(2).join(' '), uni);
      const f = fees.brokerFeeAt(st, base, fees.loadFees(), uni);
      console.log(`${st.name}`);
      console.log(`  Owner: ${f.owner || 'unknown'}${f.faction ? `, ${f.faction}` : ''}`);
      console.log(`  Broker fee for a sell order: ${f.pct}% (${f.note})`);
      console.log(`  Sales tax: ${tax}%, the same in every station`);
    } else {
      const mine = fees.loadFees();
      console.log(`Sales tax: ${tax}%${s.accountingLevel != null ? ` (Accounting ${s.accountingLevel})` : ''}, the same in every station`);
      console.log(`Broker fee before standings: ${base}%${s.brokerRelationsLevel != null ? ` (Broker Relations ${s.brokerRelationsLevel})` : ''}, paid only when listing a sell order`);
      console.log(mine.standings.length ? 'Standings:' : 'No standings recorded.');
      for (const x of mine.standings) console.log(`  ${x.name.padEnd(34)} ${String(x.value).padStart(6)}  ${x.kind}`);
      if (mine.stations.length) console.log('Exact fees recorded:');
      for (const x of mine.stations) console.log(`  ${x.brokerFee}%  ${x.name}`);
    }
    return;
  }

  if (cmd === 'intel') {
    const risk = require('./risk');
    const sub = args._[1];
    if (sub === 'add') {
      if (!args.system || !args.note) throw new Error('Usage: intel add --system NAME --note "..." [--level info|caution|avoid] [--source URL] [--days 14]');
      const e = risk.addIntel({ system: String(args.system), note: String(args.note), source: args.source ? String(args.source) : '', level: String(args.level || 'info'), days: Number(args.days || 14) });
      console.log(`Saved intel ${e.id} for ${e.system}, expires ${e.expires.slice(0, 10)}.`);
    } else if (sub === 'remove') {
      risk.removeIntel(String(args._[2]));
      console.log('Removed.');
    } else {
      const list = risk.loadIntel();
      for (const n of list) console.log(`${n.id}  ${String(n.system).padEnd(14)} ${n.level.padEnd(8)} until ${String(n.expires).slice(0, 10)}  ${n.note}${n.source ? `  (${n.source})` : ''}`);
      if (!list.length) console.log('No current intel notes.');
    }
    return;
  }

  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 12).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
}

// Only when run as a command: the app requires this file for printPlan.
if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { printPlan, dirs };
