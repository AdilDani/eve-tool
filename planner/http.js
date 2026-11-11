// HTTP with a disk cache, a concurrency limit, retries, and both of ESI's
// limits: the token budget per route group and the older error budget.
// Every network call in the planner goes through here.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { dirs } = require('./paths');
const { TokenBudget } = require('./budget');

const USER_AGENT = 'eve-sell-planner/0.1 (personal desktop tool)';
const ESI = 'https://esi.evetech.net/latest';

class Limiter {
  constructor(max) {
    this.max = max;
    this.active = 0;
    this.queue = [];
  }
  run(fn) {
    return new Promise((resolve, reject) => {
      const go = () => {
        this.active++;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            const next = this.queue.shift();
            if (next) next();
          });
      };
      if (this.active < this.max) go();
      else this.queue.push(go);
    });
  }
}

const limiters = { esi: new Limiter(16), zkill: new Limiter(2) };
const stats = { network: 0, cached: 0, stale: 0, errors: 0 };
let pauseUntil = 0; // set when ESI's error budget runs low

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ESI's token budget per route group (see budget.js). Shared by every run on
// this machine, so it is kept in the cache folder between runs.
let waitListener = null;
const budget = new TokenBudget({
  stateFile: path.join(dirs.cache, 'ratelimit.json'),
  onWait: (info) => waitListener && waitListener(info),
});
let saveTimer = null;
function scheduleBudgetSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    budget.save();
  }, 2000);
  if (saveTimer.unref) saveTimer.unref();
}
process.on('exit', () => budget.save());

// Called with { group, waitMs, untilNextMs, remaining, limit } whenever a
// request has to wait for budget. Pass null to stop listening.
function onRateWait(fn) {
  waitListener = fn;
}

const rateStatus = () => budget.status();

function cacheFile(ns, key) {
  const hash = crypto.createHash('sha1').update(key).digest('hex');
  return path.join(dirs.cache, ns, `${hash}.json`);
}

function readCache(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(file, entry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(entry));
}

// One request, with retries. Returns { status, headers, json }.
async function request(url, { method = 'GET', body, headers = {}, retries = 4, timeoutMs = 30000 } = {}) {
  let lastErr;
  let toldToWait = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const wait = pauseUntil - Date.now();
    if (wait > 0) await sleep(wait);
    // Waits here when the route's token budget is nearly spent.
    const handle = await budget.acquire(url);
    let answered = false;
    try {
      const res = await fetch(url, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      answered = true;
      stats.network++;
      const told = budget.record(handle, res.status, res.headers);
      scheduleBudgetSave();
      const remain = Number(res.headers.get('x-esi-error-limit-remain'));
      const reset = Number(res.headers.get('x-esi-error-limit-reset'));
      if (Number.isFinite(remain) && remain > 0 && remain < 20 && Number.isFinite(reset)) {
        pauseUntil = Date.now() + (reset + 1) * 1000;
      }
      if (res.status === 304) return { status: 304, headers: res.headers, json: null };
      if (res.status === 420 || res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after')) || reset || 2 ** attempt;
        lastErr = new Error(`HTTP ${res.status} from ${url}`);
        if (told.blockedMs) {
          // ESI's budget for this route group ran out. budget.acquire() waits
          // out the full Retry-After on the next pass, and being told to
          // wait does not use up one of this request's retries.
          if (toldToWait++ < 8) attempt--;
        } else {
          await sleep(Math.min(60, retryAfter) * 1000);
        }
        continue;
      }
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        lastErr = new Error(`Bad JSON from ${url}`);
        await sleep(500 * (attempt + 1));
        continue;
      }
      return { status: res.status, headers: res.headers, json };
    } catch (err) {
      if (!answered) budget.release(handle); // no answer, so nothing was recorded
      lastErr = err;
      await sleep(500 * 2 ** attempt);
    }
  }
  stats.errors++;
  throw lastErr || new Error(`Request failed: ${url}`);
}

// Cached GET. `minTtlMs` is the least time a response is trusted; a later
// Expires header from the server wins. If the network fails and an old copy
// exists, the old copy is returned and flagged stale rather than failing.
async function cachedGet(url, { ns = 'esi', minTtlMs = 0, limiter = limiters.esi, okStatuses = [200], emptyOn = [] } = {}) {
  const file = cacheFile(ns, url);
  const hit = readCache(file);
  if (hit && hit.expires > Date.now()) {
    stats.cached++;
    return { body: hit.body, headers: hit.headers || {}, fresh: true, stale: false };
  }
  try {
    const res = await limiter.run(() => request(url, { headers: hit && hit.etag ? { 'If-None-Match': hit.etag } : {} }));
    const expHeader = Date.parse(res.headers.get('expires') || '');
    const expires = Math.max(Number.isFinite(expHeader) ? expHeader : 0, Date.now() + minTtlMs, Date.now() + 5000);
    if (res.status === 304 && hit) {
      writeCache(file, { ...hit, expires });
      return { body: hit.body, headers: hit.headers || {}, fresh: true, stale: false };
    }
    let body = res.json;
    if (emptyOn.includes(res.status)) body = [];
    else if (!okStatuses.includes(res.status)) {
      const msg = res.json && res.json.error ? res.json.error : '';
      throw new Error(`HTTP ${res.status} ${msg} (${url})`);
    }
    const headers = { pages: Number(res.headers.get('x-pages')) || 1 };
    writeCache(file, { url, savedAt: Date.now(), expires, etag: res.headers.get('etag'), headers, body });
    return { body, headers, fresh: true, stale: false };
  } catch (err) {
    if (hit) {
      stats.stale++;
      return { body: hit.body, headers: hit.headers || {}, fresh: false, stale: true, savedAt: hit.savedAt };
    }
    throw err;
  }
}

// ESI GET that follows X-Pages and returns all rows joined.
async function esiGetAll(pathAndQuery, opts = {}) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const base = `${ESI}${pathAndQuery}${sep}datasource=tranquility`;
  const first = await cachedGet(base, opts);
  const pages = first.headers.pages || 1;
  if (pages <= 1 || !Array.isArray(first.body)) return { rows: first.body, stale: first.stale };
  const rest = await Promise.all(
    Array.from({ length: pages - 1 }, (_, i) => cachedGet(`${base}&page=${i + 2}`, opts)),
  );
  return {
    rows: first.body.concat(...rest.map((r) => (Array.isArray(r.body) ? r.body : []))),
    stale: first.stale || rest.some((r) => r.stale),
  };
}

async function esiGet(pathAndQuery, opts = {}) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  return cachedGet(`${ESI}${pathAndQuery}${sep}datasource=tranquility`, opts);
}

async function esiPost(pathAndQuery, body) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const res = await limiters.esi.run(() => request(`${ESI}${pathAndQuery}${sep}datasource=tranquility`, { method: 'POST', body }));
  if (res.status !== 200) throw new Error(`HTTP ${res.status} from POST ${pathAndQuery}`);
  return res.json;
}

// Drop cache files that expired more than `maxAgeMs` ago, so the folder
// does not grow forever.
function pruneCache(maxAgeMs = 3 * 24 * 3600 * 1000) {
  let removed = 0;
  let nsDirs = [];
  try {
    nsDirs = fs.readdirSync(dirs.cache, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return 0;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const d of nsDirs) {
    const dir = path.join(dirs.cache, d.name);
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) {
          fs.unlinkSync(full);
          removed++;
        }
      } catch {
        /* another run may have removed it */
      }
    }
  }
  return removed;
}

module.exports = { USER_AGENT, ESI, Limiter, limiters, stats, budget, onRateWait, rateStatus, request, cachedGet, esiGet, esiGetAll, esiPost, pruneCache, sleep };
