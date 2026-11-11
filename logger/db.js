// The exploration database: one SQLite file, written on every action, so a
// crash or a closed window never loses more than the action in progress.
// Uses the SQLite built into Node/Electron (node:sqlite): nothing to compile.
const fs = require('fs');
const path = require('path');

// Hide Node's "SQLite is an experimental feature" notice; it is noise here.
const origEmit = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  if (String(warning && warning.message ? warning.message : warning).includes('SQLite is an experimental feature')) return;
  return origEmit.call(this, warning, ...rest);
};
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = [
  // v1
  `create table meta (key text primary key, value text);
   create table sessions (
     id integer primary key, started_at integer not null, ended_at integer,
     status text not null,            -- active | paused | ended
     ship text, notes text);
   create table pauses (
     id integer primary key, session_id integer not null, started_at integer not null,
     ended_at integer, reason text);
   create table visits (
     id integer primary key, session_id integer not null, system_id integer, system text,
     sec real, region text, entered_at integer not null, left_at integer, source text);
   create table signatures (
     id integer primary key, session_id integer not null, visit_id integer, system_id integer,
     sig_id text not null, scan_group text, grp text, site_name text, kind text, level integer,
     faction text, signal real, first_seen integer not null, last_seen integer not null,
     unique (visit_id, sig_id));
   create table sites (
     id integer primary key, session_id integer not null, visit_id integer, system_id integer,
     signature_id integer, kind text, name text, faction text, level integer,
     started_at integer not null, ended_at integer,
     status text not null);           -- open | done | left
   create table containers (
     id integer primary key, site_id integer not null, ord integer not null, name text,
     base text, kind text, difficulty text,
     state text not null,             -- pending | cleared | lost | skipped | left
     expected integer not null default 0, created_at integer not null, resolved_at integer);
   create table attempts (
     id integer primary key, container_id integer not null,
     result text not null,            -- success | fail
     at integer not null);
   create table loot (
     id integer primary key, session_id integer not null, site_id integer, container_id integer,
     type_id integer, name text not null, qty integer not null, unit_value real, value_hub text,
     at integer not null, note text);
   create table cargo (id integer primary key, session_id integer not null, at integer not null, items text not null);
   create table actions (
     id integer primary key, session_id integer, at integer not null, kind text not null, undo text);
   create table prices (
     type_id integer not null, hub text not null, price real, fetched_at integer not null,
     primary key (type_id, hub));
   create index visits_session on visits(session_id);
   create index sites_session on sites(session_id);
   create index containers_site on containers(site_id);
   create index loot_session on loot(session_id);`,
  // v2: wallet transactions from the optional EVE login
  `create table wallet (
     transaction_id integer primary key, character_id integer, date integer not null, type_id integer,
     quantity integer, unit_price real, is_buy integer, location_id integer, client_id integer);`,
];

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;');
  db.exec('create table if not exists meta (key text primary key, value text);');
  const row = db.prepare("select value from meta where key = 'schema'").get();
  let version = row ? Number(row.value) : 0;
  while (version < SCHEMA.length) {
    const sql = version === 0 ? SCHEMA[0].replace('create table meta (key text primary key, value text);', '') : SCHEMA[version];
    db.exec('begin');
    try {
      db.exec(sql);
      version++;
      db.prepare("insert into meta (key, value) values ('schema', ?) on conflict(key) do update set value = excluded.value").run(String(version));
      db.exec('commit');
    } catch (err) {
      db.exec('rollback');
      throw err;
    }
  }
  return db;
}

function getMeta(db, key, fallback = null) {
  const row = db.prepare('select value from meta where key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

function setMeta(db, key, value) {
  db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
}

module.exports = { open, getMeta, setMeta };
