// Numbers from the exploration log: ISK per hour, per site, by site type,
// level, faction and region; hack fail and loss rates; spawn statistics.
// All values are what the loot was worth when it was logged.

function weekOf(ms) {
  // ISO week, e.g. "2026-W46": the week of the Thursday in this week.
  const t = new Date(ms);
  const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const week = Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function activeMs(db, s, now) {
  const end = s.ended_at || now;
  const paused = db.prepare('select coalesce(sum(coalesce(ended_at, ?) - started_at), 0) ms from pauses where session_id = ?').get(end, s.id).ms;
  return Math.max(0, end - s.started_at - paused);
}

function groupSites(sites, keyOf) {
  const out = new Map();
  for (const s of sites) {
    const key = keyOf(s);
    if (key == null) continue;
    const g = out.get(key) || { key, sites: 0, isk: 0, ms: 0 };
    g.sites++;
    g.isk += s.isk;
    g.ms += s.ms;
    out.set(key, g);
  }
  return [...out.values()]
    .map((g) => ({ ...g, iskPerSite: g.sites ? g.isk / g.sites : 0, iskPerHour: g.ms > 60000 ? g.isk / (g.ms / 3600000) : null }))
    .sort((a, b) => b.isk - a.isk);
}

function compute(db, { now = Date.now(), sinceMs = 0 } = {}) {
  const sessions = db.prepare('select * from sessions where started_at >= ? order by id').all(sinceMs);
  const ids = sessions.map((s) => s.id);
  const inSessions = ids.length ? `(${ids.join(',')})` : '(-1)';

  const sessionRows = sessions.map((s) => {
    const ms = activeMs(db, s, now);
    const isk = db.prepare('select coalesce(sum(qty * unit_value), 0) v from loot where session_id = ?').get(s.id).v;
    const sites = db.prepare("select count(*) n from sites where session_id = ? and status != 'open'").get(s.id).n;
    return { id: s.id, startedAt: s.started_at, endedAt: s.ended_at, status: s.status, activeMs: ms, isk, sites, iskPerHour: ms > 60000 ? isk / (ms / 3600000) : null };
  });
  const totalMs = sessionRows.reduce((a, s) => a + s.activeMs, 0);
  const totalIsk = sessionRows.reduce((a, s) => a + s.isk, 0);

  const weeks = new Map();
  for (const s of sessionRows) {
    const w = weekOf(s.startedAt);
    const g = weeks.get(w) || { week: w, sessions: 0, isk: 0, ms: 0 };
    g.sessions++;
    g.isk += s.isk;
    g.ms += s.activeMs;
    weeks.set(w, g);
  }

  const sites = db
    .prepare(`select t.*, v.region, v.system, (select coalesce(sum(qty * unit_value), 0) from loot l where l.site_id = t.id) isk from sites t left join visits v on v.id = t.visit_id where t.session_id in ${inSessions} and t.status != 'open'`)
    .all()
    .map((s) => ({ ...s, ms: Math.max(0, (s.ended_at || now) - s.started_at) }));

  // Hacking: per container type (Remains, Databank, ...).
  const containers = db.prepare(`select c.*, (select count(*) from attempts a where a.container_id = c.id and a.result = 'fail') fails, (select count(*) from attempts a where a.container_id = c.id) tries, (select coalesce(sum(qty * unit_value), 0) from loot l where l.container_id = c.id) isk from containers c join sites t on t.id = c.site_id where t.session_id in ${inSessions}`).all();
  const byBase = new Map();
  for (const c of containers) {
    if (c.expected && c.state === 'left') continue; // guesses that were never confirmed
    const g = byBase.get(c.base) || { base: c.base, kind: c.kind, attempts: 0, fails: 0, cleared: 0, lost: 0, skipped: 0, clearedIsk: 0, clearedWithLoot: 0 };
    g.attempts += c.tries;
    g.fails += c.fails;
    if (c.state === 'cleared') {
      g.cleared++;
      if (c.isk > 0) {
        g.clearedIsk += c.isk;
        g.clearedWithLoot++;
      }
    }
    if (c.state === 'lost') g.lost++;
    if (c.state === 'skipped') g.skipped++;
    byBase.set(c.base, g);
  }
  const hacking = [...byBase.values()]
    .map((g) => {
      const avg = g.clearedWithLoot ? g.clearedIsk / g.clearedWithLoot : null;
      return { ...g, failRate: g.attempts ? g.fails / g.attempts : null, lostRate: g.cleared + g.lost ? g.lost / (g.cleared + g.lost) : null, avgIsk: avg, iskLost: avg != null ? avg * g.lost : null };
    })
    .sort((a, b) => b.attempts - a.attempts);

  // Spawns: what the probe scanner showed in each system visited.
  const sigs = db.prepare(`select s.*, v.region from signatures s left join visits v on v.id = s.visit_id where s.session_id in ${inSessions}`).all();
  const visitsWithScans = new Set(sigs.map((s) => s.visit_id)).size;
  const share = {};
  for (const s of sigs) {
    const k = s.grp || 'Unscanned';
    share[k] = (share[k] || 0) + 1;
  }
  const levels = {};
  for (const s of sigs) if (s.level && (s.kind === 'relic' || s.kind === 'data')) levels[`${s.kind} ${s.level}`] = (levels[`${s.kind} ${s.level}`] || 0) + 1;
  const regions = new Map();
  for (const s of sigs) {
    const r = s.region || 'Unknown';
    const g = regions.get(r) || { region: r, signatures: 0, visits: new Set(), relic: 0, data: 0, gas: 0, wormhole: 0 };
    g.signatures++;
    g.visits.add(s.visit_id);
    if (s.kind && s.kind in g) g[s.kind]++;
    regions.set(r, g);
  }

  // Sales from the optional EVE login: what logged loot actually sold for.
  const lootTypes = db.prepare(`select type_id, sum(qty) qty, sum(qty * unit_value) logged from loot where session_id in ${inSessions} and type_id is not null group by type_id`).all();
  let sold = null;
  const hasWallet = db.prepare('select count(*) n from wallet').get().n > 0;
  if (hasWallet && lootTypes.length) {
    const first = sessions.length ? sessions[0].started_at : now;
    let iskSold = 0;
    let logged = 0;
    for (const t of lootTypes) {
      const rows = db.prepare('select quantity, unit_price from wallet where type_id = ? and is_buy = 0 and date >= ? order by date').all(t.type_id, first);
      let left = t.qty;
      for (const r of rows) {
        if (left <= 0) break;
        const q = Math.min(left, r.quantity);
        iskSold += q * r.unit_price;
        left -= q;
      }
      if (left < t.qty) logged += (t.logged || 0) * ((t.qty - left) / t.qty);
    }
    sold = { iskSold, loggedValueOfSold: logged };
  }

  return {
    totals: { sessions: sessionRows.length, hours: totalMs / 3600000, isk: totalIsk, iskPerHour: totalMs > 60000 ? totalIsk / (totalMs / 3600000) : null, sites: sites.length, iskPerSite: sites.length ? sites.reduce((a, s) => a + s.isk, 0) / sites.length : null },
    sessions: sessionRows.reverse(),
    weeks: [...weeks.values()].map((w) => ({ ...w, iskPerHour: w.ms > 60000 ? w.isk / (w.ms / 3600000) : null })).sort((a, b) => (a.week < b.week ? 1 : -1)),
    byKind: groupSites(sites, (s) => s.kind),
    byLevel: groupSites(sites, (s) => (s.level ? `${s.kind} level ${s.level}` : null)),
    byFaction: groupSites(sites, (s) => s.faction),
    byRegion: groupSites(sites, (s) => s.region),
    hacking,
    spawns: {
      signatures: sigs.length,
      systemsScanned: visitsWithScans,
      perSystem: visitsWithScans ? sigs.length / visitsWithScans : null,
      share,
      levels,
      regions: [...regions.values()].map((g) => ({ region: g.region, signatures: g.signatures, systems: g.visits.size, perSystem: g.signatures / g.visits.size, relic: g.relic, data: g.data, gas: g.gas, wormhole: g.wormhole })).sort((a, b) => b.signatures - a.signatures),
    },
    sold,
  };
}

// Every table, for export.
function dump(db) {
  const tables = ['sessions', 'pauses', 'visits', 'signatures', 'sites', 'containers', 'attempts', 'loot', 'wallet'];
  return Object.fromEntries(tables.map((t) => [t, db.prepare(`select * from ${t}`).all()]));
}

function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

module.exports = { compute, dump, toCsv, weekOf };
