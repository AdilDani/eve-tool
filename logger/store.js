// Everything that happens during an exploration session, in one place:
// sessions, systems, signatures, sites, containers, hack attempts and loot.
// The window, the overlay, the hotkeys and the clipboard watcher all call
// into this; it writes each change to SQLite straight away.
const { getMeta, setMeta } = require('./db');

const RESOLVED = new Set(['cleared', 'lost', 'skipped', 'left']);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

class ExplorationLog {
  // db            node:sqlite database from db.open()
  // resolveSystem (name) => { id, name, sec, region } | null
  // typeOf        (name) => { id, name } | null
  // valueOf       async (typeIds[]) => Map(typeId -> { price, hub })   optional
  // onChange      () => void, called after every change
  constructor({ db, now = Date.now, resolveSystem = () => null, typeOf = () => null, valueOf = null, onChange = () => {} }) {
    Object.assign(this, { db, now, resolveSystem, typeOf, valueOf, onChange });
    this.selected = new Map(); // site id -> selected container id
    this.questions = [];
    this.lastSystem = getMeta(db, 'lastSystem', null);
  }

  q(sql) {
    return this.db.prepare(sql);
  }

  // ---------- sessions ----------
  session() {
    return this.q("select * from sessions where status != 'ended' order by id desc limit 1").get() || null;
  }

  startSession() {
    const open = this.session();
    if (open) this.endSession();
    const t = this.now();
    const { lastInsertRowid } = this.q("insert into sessions (started_at, status) values (?, 'active')").run(t);
    const id = Number(lastInsertRowid);
    if (this.lastSystem) this.enterSystem(this.lastSystem, 'start');
    this.changed();
    return { id, toast: `Session ${id} started${this.lastSystem ? ` in ${this.lastSystem.name}` : ''}` };
  }

  resumeSession(id) {
    const target = id ? this.q('select * from sessions where id = ?').get(id) : this.q('select * from sessions order by id desc limit 1').get();
    if (!target) throw new Error('There is no session to resume.');
    const open = this.session();
    if (open && open.id !== target.id) this.endSession();
    this.q("update sessions set status = 'active', ended_at = null where id = ?").run(target.id);
    this.q('update pauses set ended_at = ? where session_id = ? and ended_at is null').run(this.now(), target.id);
    if (target.status === 'ended') this.q("insert into pauses (session_id, started_at, ended_at, reason) values (?, ?, ?, 'ended')").run(target.id, target.ended_at || this.now(), this.now());
    if (this.lastSystem) this.enterSystem(this.lastSystem, 'resume');
    this.changed();
    return { id: target.id, toast: `Session ${target.id} resumed` };
  }

  endSession() {
    const s = this.session();
    if (!s) return { toast: 'No session is running' };
    const t = this.now();
    const site = this.openSite();
    if (site) this.closeSite(site, 'done');
    this.q('update visits set left_at = ? where session_id = ? and left_at is null').run(t, s.id);
    this.q('update pauses set ended_at = ? where session_id = ? and ended_at is null').run(t, s.id);
    this.q("update sessions set status = 'ended', ended_at = ? where id = ?").run(t, s.id);
    const completed = this.q("select count(*) n from sessions where status = 'ended'").get().n;
    setMeta(this.db, 'completedSessions', completed);
    this.changed();
    return { id: s.id, completed, toast: `Session ${s.id} ended` };
  }

  // Pause or resume. `want` forces a state; without it, it toggles.
  setPaused(want = null, reason = 'manual') {
    const s = this.session();
    if (!s) return { toast: 'No session is running' };
    const pause = want == null ? s.status === 'active' : want;
    if (pause && s.status === 'active') {
      this.q('insert into pauses (session_id, started_at, reason) values (?, ?, ?)').run(s.id, this.now(), reason);
      this.q("update sessions set status = 'paused' where id = ?").run(s.id);
      this.changed();
      return { toast: reason === 'docked' ? 'Docked: session paused' : 'Session paused' };
    }
    if (!pause && s.status === 'paused') {
      this.q('update pauses set ended_at = ? where session_id = ? and ended_at is null').run(this.now(), s.id);
      this.q("update sessions set status = 'active' where id = ?").run(s.id);
      this.changed();
      return { toast: reason === 'undocked' ? 'Undocked: session resumed' : 'Session resumed' };
    }
    return { toast: s.status === 'paused' ? 'Session is paused' : 'Session is running' };
  }

  activeMs(s, t = this.now()) {
    const end = s.ended_at || t;
    const paused = this.q('select coalesce(sum(coalesce(ended_at, ?) - started_at), 0) ms from pauses where session_id = ?').get(end, s.id).ms;
    return Math.max(0, end - s.started_at - paused);
  }

  // Starts a session when something is captured or pressed without one, so
  // nothing is lost to a forgotten "Start".
  ensureSession() {
    const s = this.session();
    if (s) return { s, started: null };
    const r = this.startSession();
    return { s: this.session(), started: r.toast };
  }

  // ---------- systems ----------
  visit() {
    const s = this.session();
    return s ? this.q('select * from visits where session_id = ? and left_at is null order by id desc limit 1').get(s.id) || null : null;
  }

  // A new system (from the chat log, the EVE login or by hand).
  setSystem(sys, source = 'manual') {
    if (!sys) return null;
    const same = this.lastSystem && this.lastSystem.name === sys.name;
    this.lastSystem = sys;
    setMeta(this.db, 'lastSystem', sys);
    const v = this.visit();
    if (same && v && v.system === sys.name) return null;
    if (!this.session()) {
      this.changed();
      return `${sys.name} ${sys.sec.toFixed(1)}`;
    }
    this.enterSystem(sys, source);
    this.changed();
    return `Entered ${sys.name} ${sys.sec.toFixed(1)}`;
  }

  enterSystem(sys, source) {
    const s = this.session();
    if (!s) return;
    const t = this.now();
    const v = this.visit();
    if (v && v.system === sys.name) return;
    const site = this.openSite();
    if (site) this.closeSite(site, 'left');
    if (v) this.q('update visits set left_at = ? where id = ?').run(t, v.id);
    this.q('insert into visits (session_id, system_id, system, sec, region, entered_at, source) values (?, ?, ?, ?, ?, ?, ?)').run(s.id, sys.id || null, sys.name, sys.sec, sys.region || null, t, source);
  }

  ensureVisit() {
    const v = this.visit();
    if (v) return v;
    const s = this.session();
    this.q("insert into visits (session_id, system, entered_at, source) values (?, null, ?, 'unknown')").run(s.id, this.now());
    return this.visit();
  }

  // ---------- captures from the clipboard ----------
  capture(result) {
    if (result.kind === 'probe') return this.addSignatures(result.signatures);
    if (result.kind === 'objects') return this.addObjects(result);
    if (result.kind === 'cargo') return this.addCargo(result.items);
    return null;
  }

  addSignatures(sigs) {
    const { started } = this.ensureSession();
    const s = this.session();
    const v = this.ensureVisit();
    const t = this.now();
    let added = 0;
    for (const g of sigs) {
      const site = g.site || {};
      const prev = this.q('select id from signatures where visit_id = ? and sig_id = ?').get(v.id, g.sigId);
      if (prev) {
        this.q('update signatures set scan_group = ?, grp = coalesce(?, grp), site_name = coalesce(?, site_name), kind = coalesce(?, kind), level = coalesce(?, level), faction = coalesce(?, faction), signal = max(coalesce(signal, 0), coalesce(?, 0)), last_seen = ? where id = ?').run(
          g.scanGroup, g.group, g.siteName, site.kind || null, site.level || null, site.faction || null, g.signal, t, prev.id,
        );
      } else {
        this.q('insert into signatures (session_id, visit_id, system_id, sig_id, scan_group, grp, site_name, kind, level, faction, signal, first_seen, last_seen) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          s.id, v.id, v.system_id, g.sigId, g.scanGroup, g.group, g.siteName, site.kind || null, site.level || null, site.faction || null, g.signal, t, t,
        );
        added++;
      }
    }
    this.changed();
    const where = v.system ? ` in ${v.system}` : ' (system unknown: is chat logging on?)';
    return [started, `${plural(sigs.length, 'signature')}${where}${added && added !== sigs.length ? `, ${added} new` : ''}`].filter(Boolean).join(' · ');
  }

  // The best signature for a new site of this kind: fully scanned, in this
  // system, not used by another site yet, most recently seen first.
  signatureFor(kind) {
    const v = this.visit();
    if (!v) return null;
    const rows = this.q("select * from signatures where visit_id = ? and coalesce(signal, 0) >= 100 and kind in ('relic', 'data') and id not in (select signature_id from sites where signature_id is not null) order by last_seen desc").all(v.id);
    return rows.find((r) => !kind || r.kind === kind) || null;
  }

  openSite() {
    const s = this.session();
    return s ? this.q("select * from sites where session_id = ? and status = 'open' order by id desc limit 1").get(s.id) || null : null;
  }

  createSite(kind, { prefill = true } = {}) {
    const s = this.session();
    const v = this.ensureVisit();
    const sig = this.signatureFor(kind);
    const t = this.now();
    const k = (sig && sig.kind) || kind || 'unknown';
    const name = sig && sig.site_name ? sig.site_name : `${k === 'unknown' ? 'Unknown' : k[0].toUpperCase() + k.slice(1)} site`;
    const { lastInsertRowid } = this.q("insert into sites (session_id, visit_id, system_id, signature_id, kind, name, faction, level, started_at, status) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')").run(
      s.id, v.id, v.system_id, sig ? sig.id : null, k, name, sig ? sig.faction : null, sig ? sig.level : null, t,
    );
    const site = this.q('select * from sites where id = ?').get(Number(lastInsertRowid));
    // A known site layout gives the checklist before any d-scan copy.
    if (prefill && sig && sig.site_name) {
      const { describeSite } = require('./clipboard');
      const layout = describeSite(sig.site_name, sig.grp).layout;
      if (layout) {
        let ord = 0;
        for (const [base, n] of Object.entries(layout)) for (let i = 0; i < n; i++) this.addContainer(site.id, { name: base, base, kind: 'relic' }, ord++, true);
      }
    }
    return site;
  }

  closeSite(site, status) {
    const t = this.now();
    this.q("update containers set state = 'left', resolved_at = ? where site_id = ? and state = 'pending'").run(t, site.id);
    this.q('update sites set status = ?, ended_at = ? where id = ?').run(status, t, site.id);
    this.selected.delete(site.id);
  }

  addContainer(siteId, c, ord, expected = false) {
    this.q("insert into containers (site_id, ord, name, base, kind, difficulty, state, expected, created_at) values (?, ?, ?, ?, ?, ?, 'pending', ?, ?)").run(
      siteId, ord, c.name, c.base || c.name, c.kind || null, c.difficulty || null, expected ? 1 : 0, this.now(),
    );
  }

  containers(siteId) {
    return this.q('select c.*, (select count(*) from attempts a where a.container_id = c.id and a.result = \'fail\') fails from containers c where site_id = ? order by ord, id').all(siteId);
  }

  addObjects(result) {
    const { started } = this.ensureSession();
    const notes = [];
    for (const u of result.unknown || []) {
      if (!this.questions.some((x) => x.type === u.type)) this.questions.push(u);
    }
    if (!result.containers.length) {
      this.changed();
      return [started, result.unknown.length ? `${plural(result.unknown.length, 'unknown object')}: answer in the overlay` : null].filter(Boolean).join(' · ');
    }
    const kinds = {};
    for (const c of result.containers) kinds[c.kind] = (kinds[c.kind] || 0) + 1;
    const kind = Object.entries(kinds).sort((a, b) => b[1] - a[1])[0][0];

    let site = this.openSite();
    if (site) this.q('delete from containers where site_id = ? and expected = 1 and state = \'pending\'').run(site.id);
    let list = site ? this.containers(site.id) : [];
    const resolved = list.filter((c) => RESOLVED.has(c.state));
    if (site && resolved.length && site.kind && site.kind !== 'unknown' && kind !== site.kind) {
      this.closeSite(site, 'done');
      notes.push('previous site closed');
      site = null;
      list = [];
    }
    if (!site) site = this.createSite(kind, { prefill: false });
    else if (site.kind === 'unknown') this.q('update sites set kind = ? where id = ?').run(kind, site.id);

    let ord = list.length ? Math.max(...list.map((c) => c.ord)) + 1 : 0;
    let added = 0;
    if (!resolved.length) {
      // Nothing done in this site yet: the copy is the checklist.
      this.q("delete from containers where site_id = ? and state = 'pending'").run(site.id);
      ord = 0;
      for (const c of result.containers) this.addContainer(site.id, c, ord++);
      added = result.containers.length;
    } else {
      // Halfway through: only containers beyond the ones still pending are new.
      const pending = {};
      for (const c of list) if (c.state === 'pending') pending[c.base] = (pending[c.base] || 0) + 1;
      for (const c of result.containers) {
        if (pending[c.base] > 0) pending[c.base]--;
        else {
          this.addContainer(site.id, c, ord++);
          added++;
        }
      }
    }
    this.changed();
    const { describe } = require('./clipboard');
    return [started, `${describe(result)}${resolved.length ? ` (${added} new)` : ''}`, ...notes].filter(Boolean).join(' · ');
  }

  // ---------- the six actions ----------
  // The container the next key press applies to: the one you picked in the
  // overlay, or else the first one still pending.
  target(site) {
    const list = this.containers(site.id).filter((c) => c.state === 'pending');
    const picked = this.selected.get(site.id);
    return list.find((c) => c.id === picked) || list[0] || null;
  }

  select(containerId) {
    const c = this.q('select * from containers where id = ?').get(containerId);
    if (!c) return;
    this.selected.set(c.site_id, c.id);
    this.changed();
  }

  // "I am starting this can": the can type was picked on the overlay. Picks
  // a pending container of that type on the checklist, or adds one, and
  // makes it the one the keys apply to. Works with no d-scan copy at all.
  startContainer(base, kind) {
    const { started } = this.ensureSession();
    if (this.session().status === 'paused') this.setPaused(false);
    let site = this.openSite();
    if (site && kind && site.kind && !['unknown', kind].includes(site.kind)) {
      // A data can while a relic site is open: that site is over.
      const worked = this.containers(site.id).some((c) => c.state === 'cleared' || c.state === 'lost' || c.fails > 0);
      if (worked) {
        this.closeSite(site, 'done');
        site = null;
      }
    }
    if (!site) site = this.createSite(kind || null, { prefill: false });
    else if (kind && (!site.kind || site.kind === 'unknown')) this.q('update sites set kind = ? where id = ?').run(kind, site.id);
    const list = this.containers(site.id);
    let c = list.find((x) => x.state === 'pending' && String(x.base).toLowerCase() === String(base).toLowerCase());
    let created = false;
    if (!c) {
      const name = site.faction ? `${site.faction} ${base}` : base;
      this.addContainer(site.id, { name, base, kind: kind || site.kind }, list.length ? Math.max(...list.map((x) => x.ord)) + 1 : 0);
      c = this.containers(site.id).find((x) => x.state === 'pending' && x.base === base && !list.some((y) => y.id === x.id));
      created = true;
    }
    this.selected.set(site.id, c.id);
    this.logAction('startCan', { containerId: c.id, created });
    this.changed();
    return [started, `Hacking: ${c.name}`].filter(Boolean).join(' · ');
  }

  ensureSite() {
    let site = this.openSite();
    if (!site) site = this.createSite(null);
    return site;
  }

  // A key press for a container when the checklist is empty: log it anyway
  // against a container named after the site's kind.
  targetOrNew(site) {
    let c = this.target(site);
    if (!c) {
      const list = this.containers(site.id);
      this.addContainer(site.id, { name: 'Container', base: 'Container', kind: site.kind }, list.length ? Math.max(...list.map((x) => x.ord)) + 1 : 0);
      c = this.target(site);
    }
    return c;
  }

  logAction(kind, undo) {
    const s = this.session();
    this.q('insert into actions (session_id, at, kind, undo) values (?, ?, ?, ?)').run(s ? s.id : null, this.now(), kind, JSON.stringify(undo));
  }

  attempt(containerId, result) {
    return Number(this.q('insert into attempts (container_id, result, at) values (?, ?, ?)').run(containerId, result, this.now()).lastInsertRowid);
  }

  act(name) {
    if (name === 'pause') return this.setPaused(null).toast;
    const { started } = this.ensureSession();
    const s = this.session();
    if (s.status === 'paused') this.setPaused(false);
    let msg;
    if (name === 'siteDone') {
      const site = this.openSite();
      if (!site) msg = 'No site open';
      else {
        const before = this.containers(site.id).filter((c) => c.state === 'pending').map((c) => c.id);
        this.closeSite(site, 'done');
        this.logAction('siteDone', { siteId: site.id, pending: before });
        const isk = this.siteIsk(site.id);
        msg = `Site done: ${site.name}${isk ? `, ${short(isk)} ISK` : ''}`;
      }
    } else {
      const site = this.ensureSite();
      const c = this.targetOrNew(site);
      const t = this.now();
      if (name === 'cleared') {
        const a = this.attempt(c.id, 'success');
        this.q("update containers set state = 'cleared', resolved_at = ? where id = ?").run(t, c.id);
        this.logAction('cleared', { containerId: c.id, attemptId: a });
        msg = `Cleared: ${c.name}`;
      } else if (name === 'failed') {
        const a = this.attempt(c.id, 'fail');
        this.logAction('failed', { containerId: c.id, attemptId: a });
        const fails = c.fails + 1;
        msg = `Hack failed: ${c.name} (${fails}${fails === 1 ? 'st' : fails === 2 ? 'nd' : 'th'} fail)${fails >= 2 ? '. If it blew up, press Lost' : ''}`;
      } else if (name === 'lost') {
        const a = this.attempt(c.id, 'fail');
        this.q("update containers set state = 'lost', resolved_at = ? where id = ?").run(t, c.id);
        this.logAction('lost', { containerId: c.id, attemptId: a });
        msg = `Lost: ${c.name}`;
      } else if (name === 'skip') {
        this.q("update containers set state = 'skipped', resolved_at = ? where id = ?").run(t, c.id);
        this.logAction('skip', { containerId: c.id });
        msg = `Skipped: ${c.name}`;
      } else throw new Error(`Unknown action ${name}`);
      if (this.selected.get(site.id) === c.id && name !== 'failed') this.selected.delete(site.id);
    }
    this.changed();
    return [started, msg].filter(Boolean).join(' · ');
  }

  // Takes back the last key press (Cleared, Hack failed, Lost, Skip, Site done).
  undo() {
    const s = this.session();
    if (!s) return 'Nothing to undo';
    const last = this.q('select * from actions where session_id = ? order by id desc limit 1').get(s.id);
    if (!last) return 'Nothing to undo';
    const u = JSON.parse(last.undo);
    if (u.attemptId) this.q('delete from attempts where id = ?').run(u.attemptId);
    if (last.kind === 'startCan') {
      const used = this.q('select count(*) n from attempts where container_id = ?').get(u.containerId).n;
      if (u.created && !used) this.q('delete from containers where id = ?').run(u.containerId);
    } else if (last.kind === 'siteDone') {
      this.q("update sites set status = 'open', ended_at = null where id = ?").run(u.siteId);
      for (const id of u.pending) this.q("update containers set state = 'pending', resolved_at = null where id = ?").run(id);
    } else if (last.kind !== 'failed') {
      this.q("update containers set state = 'pending', resolved_at = null where id = ?").run(u.containerId);
    }
    this.q('delete from actions where id = ?').run(last.id);
    this.changed();
    return `Undone: ${{ cleared: 'Cleared', failed: 'Hack failed', lost: 'Lost', skip: 'Skip', siteDone: 'Site done', startCan: 'can picked' }[last.kind]}`;
  }

  // ---------- loot ----------
  addCargo(items) {
    const s = this.session();
    if (!s) return 'Cargo copied, but no session is running';
    const t = this.now();
    const prev = this.q('select * from cargo where session_id = ? order by id desc limit 1').get(s.id);
    // The most of each item ever seen in this session's cargo copies. Only
    // quantities above it count as loot, so probes launched and picked up
    // again, or ammo used and restocked, are never mistaken for loot.
    const high = new Map();
    for (const row of this.q('select items from cargo where session_id = ?').all(s.id)) {
      for (const it of JSON.parse(row.items)) high.set(it.name.toLowerCase(), Math.max(high.get(it.name.toLowerCase()) || 0, it.qty));
    }
    this.q('insert into cargo (session_id, at, items) values (?, ?, ?)').run(s.id, t, JSON.stringify(items));
    if (!prev) {
      this.changed();
      return `Cargo baseline saved (${plural(items.length, 'item type')}). Copy cargo again after each container.`;
    }
    const gained = [];
    for (const it of items) {
      const extra = it.qty - (high.get(it.name.toLowerCase()) || 0);
      if (extra > 0) gained.push({ name: it.name, qty: extra });
    }
    if (!gained.length) {
      this.changed();
      return 'Cargo: nothing new since the last copy';
    }
    const site = this.openSite() || this.q('select * from sites where session_id = ? order by id desc limit 1').get(s.id) || null;
    let containerId = null;
    let note = null;
    let where;
    if (site) {
      const fresh = this.q("select c.* from containers c where c.site_id = ? and c.state = 'cleared' and c.resolved_at >= ? and not exists (select 1 from loot l where l.container_id = c.id) order by c.resolved_at desc").all(site.id, prev.at);
      if (fresh.length === 1) {
        containerId = fresh[0].id;
        where = fresh[0].name;
      } else if (fresh.length > 1) {
        note = `from ${fresh.length} containers`;
        where = `${site.name} (${fresh.length} containers)`;
      } else {
        note = 'unassigned';
        where = `${site.name}, not tied to a container`;
      }
    } else {
      note = 'unassigned';
      where = 'no site';
    }
    const ids = [];
    for (const g of gained) {
      const type = this.typeOf(g.name);
      const r = this.q('insert into loot (session_id, site_id, container_id, type_id, name, qty, at, note) values (?, ?, ?, ?, ?, ?, ?, ?)').run(s.id, site ? site.id : null, containerId, type ? type.id : null, type ? type.name : g.name, g.qty, t, note);
      ids.push(Number(r.lastInsertRowid));
    }
    this.changed();
    this.valuate(ids);
    return `Loot: ${gained.map((g) => `${g.qty.toLocaleString('en-US')} × ${g.name}`).slice(0, 3).join(', ')}${gained.length > 3 ? `, +${gained.length - 3} more` : ''} → ${where}`;
  }

  // Looks up prices for new loot and stores the value at logging time.
  async valuate(lootIds) {
    if (!this.valueOf || !lootIds.length) return;
    const rows = lootIds.map((id) => this.q('select * from loot where id = ?').get(id)).filter((r) => r && r.type_id);
    if (!rows.length) return;
    try {
      const prices = await this.valueOf([...new Set(rows.map((r) => r.type_id))]);
      for (const r of rows) {
        const p = prices.get(r.type_id);
        if (p) this.q('update loot set unit_value = ?, value_hub = ? where id = ?').run(p.price, p.hub, r.id);
      }
      this.changed();
    } catch {
      /* values can be recalculated later from the stored type IDs */
    }
  }

  // Unassigned loot of the open site can be moved onto a container by hand.
  assignLoot(lootId, containerId) {
    const c = containerId ? this.q('select * from containers where id = ?').get(containerId) : null;
    this.q('update loot set container_id = ?, note = ? where id = ?').run(c ? c.id : null, c ? null : 'unassigned', lootId);
    this.changed();
  }

  // ---------- questions from the overlay ----------
  // answer: 'yes' (it is a container), 'no' (never a container), 'ignore'
  // (not now). Returns the dictionary change for the caller to save.
  answer(type, answer) {
    const qn = this.questions.find((x) => x.type === type);
    this.questions = this.questions.filter((x) => x.type !== type);
    this.changed();
    if (!qn || answer === 'ignore') return null;
    return { type, answer };
  }

  // ---------- numbers for the window and the overlay ----------
  siteIsk(siteId) {
    return this.q('select coalesce(sum(qty * unit_value), 0) v from loot where site_id = ?').get(siteId).v;
  }

  sessionIsk(sessionId) {
    return this.q('select coalesce(sum(qty * unit_value), 0) v from loot where session_id = ?').get(sessionId).v;
  }

  snapshot() {
    const s = this.session();
    const out = { now: this.now(), session: null, system: this.lastSystem, site: null, signatures: null, unassigned: [], questions: this.questions.slice(0, 5) };
    if (!s) return out;
    const counts = {};
    for (const r of this.q('select c.state, count(*) n from containers c join sites t on t.id = c.site_id where t.session_id = ? group by c.state').all(s.id)) counts[r.state] = r.n;
    out.session = {
      id: s.id,
      status: s.status,
      startedAt: s.started_at,
      activeMs: this.activeMs(s),
      isk: this.sessionIsk(s.id),
      sites: this.q("select count(*) n from sites where session_id = ? and status != 'open'").get(s.id).n,
      containers: counts,
    };
    const v = this.visit();
    if (v) {
      out.system = v.system ? { id: v.system_id, name: v.system, sec: v.sec, region: v.region } : null;
      const sigs = this.q('select grp, count(*) n from signatures where visit_id = ? group by grp').all(v.id);
      out.signatures = { total: sigs.reduce((a, b) => a + b.n, 0), byGroup: Object.fromEntries(sigs.map((r) => [r.grp || 'Unscanned', r.n])) };
    }
    const site = this.openSite();
    const sig = this.signatureFor(null);
    out.canKind = site && site.kind && site.kind !== 'unknown' ? site.kind : sig ? sig.kind : null;
    out.nextSite = !site && sig ? sig.site_name : null;
    if (site) {
      const target = this.target(site);
      const value = new Map(this.q('select container_id, sum(qty * unit_value) v from loot where site_id = ? and container_id is not null group by container_id').all(site.id).map((r) => [r.container_id, r.v]));
      out.site = {
        id: site.id,
        name: site.name,
        kind: site.kind,
        level: site.level,
        faction: site.faction,
        isk: this.siteIsk(site.id),
        targetId: target ? target.id : null,
        containers: this.containers(site.id).map((c) => ({ id: c.id, name: c.name, base: c.base, kind: c.kind, state: c.state, fails: c.fails, expected: !!c.expected, isk: value.get(c.id) || 0 })),
      };
      out.unassigned = this.q("select id, name, qty, unit_value from loot where site_id = ? and container_id is null order by id").all(site.id).map((l) => ({ id: l.id, name: l.name, qty: l.qty, isk: (l.unit_value || 0) * l.qty }));
    }
    return out;
  }

  listSessions(limit = 30) {
    return this.q('select * from sessions order by id desc limit ?').all(limit).map((s) => ({
      id: s.id,
      status: s.status,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      activeMs: this.activeMs(s),
      isk: this.sessionIsk(s.id),
      sites: this.q("select count(*) n from sites where session_id = ?").get(s.id).n,
      systems: this.q('select count(distinct system) n from visits where session_id = ? and system is not null').get(s.id).n,
    }));
  }

  changed() {
    try {
      this.onChange();
    } catch {
      /* a listener failing must never break logging */
    }
  }
}

function short(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

module.exports = { ExplorationLog, short };
