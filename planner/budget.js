// ESI's request budget, tracked locally so the planner slows down before it
// runs out instead of being refused.
//
// How ESI limits (developers.eveonline.com/docs/services/esi/rate-limiting):
//   - Routes belong to groups; each group has a token budget per time window
//     (market orders: 12,000 tokens per 15 minutes, per IP address).
//   - A response costs tokens by status: 2xx = 2, 3xx = 1, 4xx = 5, 5xx = 0.
//   - Tokens come back one window after they were spent (a floating window).
//   - Every response says which group it was, the limit, what is left and
//     what this request used. Out of tokens = HTTP 429 with Retry-After.
//
// What this does: remembers each group's remaining tokens and when its own
// spends will come back. While plenty is left it adds no delay at all. Once
// the remainder reaches a reserve, requests wait for tokens to return.
const fs = require('fs');
const path = require('path');

const COST_OK = 2; // tokens a successful request costs
const PROBE_MS = 15000; // how stale "remaining" may get before one request re-checks it
const SPEND_BUCKET_MS = 5000;

// "12000/15m" -> { limit: 12000, windowMs: 900000 }
function parseLimit(text) {
  const m = /^(\d+)\/(\d+)([smh])$/.exec(String(text || '').trim());
  if (!m) return null;
  const unit = { s: 1000, m: 60000, h: 3600000 }[m[3]];
  return { limit: Number(m[1]), windowMs: Number(m[2]) * unit };
}

// Routes that differ only by IDs share a limit group, so IDs are masked:
// /latest/markets/10000002/orders/ -> /latest/markets/#/orders/
function routeKey(url) {
  try {
    return new URL(url).pathname.replace(/\d+/g, '#');
  } catch {
    return String(url).split('?')[0].replace(/\d+/g, '#');
  }
}

function costOf(status) {
  if (status === 429) return 0;
  if (status >= 500) return 0;
  if (status >= 400) return 5;
  if (status >= 300) return 1;
  return COST_OK;
}

class TokenBudget {
  // reservePct: share of each budget that is never spent, as headroom for
  // other tools on the same IP address and for costlier error responses.
  constructor({ now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), reservePct = 5, stateFile = null, onWait = null } = {}) {
    this.now = now;
    this.sleep = sleep;
    this.reservePct = reservePct;
    this.stateFile = stateFile;
    this.onWait = onWait;
    this.groups = new Map();
    this.routes = new Map();
    this.waitedMs = 0;
    this.dirty = false;
    if (stateFile) this.load();
  }

  reserveOf(g) {
    return Math.max(g.limit * (this.reservePct / 100), COST_OK * 2);
  }

  // Give back tokens whose window has passed.
  settle(g, now) {
    while (g.spends.length && g.spends[0][0] + g.windowMs <= now) {
      g.remaining = Math.min(g.limit, g.remaining + g.spends.shift()[1]);
    }
  }

  // Wait until a request to `url` fits in the budget. Returns a handle to
  // pass to record() (or release() if the request never got an answer).
  async acquire(url) {
    const key = routeKey(url);
    for (;;) {
      const g = this.groups.get(this.routes.get(key));
      if (!g) return { key, group: null }; // no limit known for this route
      const now = this.now();
      this.settle(g, now);
      let waitMs;
      if (g.blockedUntil > now) {
        waitMs = g.blockedUntil - now; // ESI said: not before this time
      } else {
        const available = g.remaining - g.inflight * COST_OK;
        if (available - COST_OK >= this.reserveOf(g)) {
          g.inflight++;
          return { key, group: g.name };
        }
        const stale = now - g.updatedAt;
        if (g.inflight === 0 && stale >= PROBE_MS) {
          // Nothing heard for a while: tokens spent by something else may be
          // back. One request finds out, and does useful work either way.
          g.inflight++;
          g.updatedAt = now;
          return { key, group: g.name, probe: true };
        }
        const nextReturn = g.spends.length ? g.spends[0][0] + g.windowMs - now : Infinity;
        waitMs = Math.min(nextReturn, Math.max(PROBE_MS - stale, 0), PROBE_MS);
        if (g.inflight > 0) waitMs = Math.min(waitMs, 250); // an answer in flight will bring fresh numbers
      }
      waitMs = Math.max(200, Math.min(waitMs, PROBE_MS));
      this.waitedMs += waitMs;
      if (this.onWait) {
        const untilNext = g.blockedUntil > now ? g.blockedUntil - now : g.spends.length ? Math.max(0, g.spends[0][0] + g.windowMs - now) : waitMs;
        this.onWait({ group: g.name, waitMs, untilNextMs: untilNext, remaining: Math.max(0, Math.round(g.remaining)), limit: g.limit });
      }
      await this.sleep(waitMs);
    }
  }

  release(handle) {
    const g = handle && handle.group ? this.groups.get(handle.group) : null;
    if (g) g.inflight = Math.max(0, g.inflight - 1);
  }

  // Take in a response. `headers` needs a get(name) method (fetch Headers).
  // Returns { blockedMs } when ESI told this group to back off.
  record(handle, status, headers) {
    this.release(handle);
    const now = this.now();
    const name = headers.get('x-ratelimit-group') || (handle && handle.group) || null;
    if (!name) return { blockedMs: 0 };
    if (handle && handle.key) this.routes.set(handle.key, name);
    let g = this.groups.get(name);
    const lim = parseLimit(headers.get('x-ratelimit-limit'));
    if (!g) {
      if (!lim) return { blockedMs: 0 };
      g = { name, limit: lim.limit, windowMs: lim.windowMs, remaining: lim.limit, updatedAt: now, spends: [], inflight: 0, blockedUntil: 0 };
      this.groups.set(name, g);
    } else if (lim) {
      g.limit = lim.limit;
      g.windowMs = lim.windowMs;
    }
    this.settle(g, now);
    const remaining = Number(headers.get('x-ratelimit-remaining'));
    if (headers.get('x-ratelimit-remaining') != null && Number.isFinite(remaining)) g.remaining = remaining;
    g.updatedAt = now;
    const usedHeader = headers.get('x-ratelimit-used');
    const used = usedHeader != null && Number.isFinite(Number(usedHeader)) ? Number(usedHeader) : costOf(status);
    if (used > 0) {
      const last = g.spends[g.spends.length - 1];
      if (last && now - last[0] < SPEND_BUCKET_MS) {
        last[1] += used;
        last[0] = now; // merged spends return at the later time, never early
      } else g.spends.push([now, used]);
    }
    let blockedMs = 0;
    if (status === 429) {
      const retry = Number(headers.get('retry-after'));
      blockedMs = (Number.isFinite(retry) && retry > 0 ? retry : 15) * 1000;
      g.blockedUntil = now + blockedMs;
      g.remaining = Math.min(g.remaining, 0);
    }
    this.dirty = true;
    return { blockedMs };
  }

  // Current view of every known budget.
  status() {
    const now = this.now();
    return [...this.groups.values()].map((g) => {
      this.settle(g, now);
      return {
        group: g.name,
        limit: g.limit,
        windowMin: g.windowMs / 60000,
        remaining: Math.max(0, Math.round(g.remaining)),
        reserve: Math.round(this.reserveOf(g)),
        blockedForMs: Math.max(0, g.blockedUntil - now),
        asOf: new Date(g.updatedAt).toISOString(),
      };
    });
  }

  // The budget is per IP address and outlives one run, so it is kept on disk
  // between runs of the command line and the app.
  load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return;
    }
    const now = this.now();
    for (const [key, group] of Object.entries(raw.routes || {})) this.routes.set(key, group);
    for (const [name, s] of Object.entries(raw.groups || {})) {
      if (!s || !Number.isFinite(s.limit) || !Number.isFinite(s.windowMs)) continue;
      const g = { name, limit: s.limit, windowMs: s.windowMs, remaining: Number(s.remaining) || 0, updatedAt: Number(s.updatedAt) || 0, spends: Array.isArray(s.spends) ? s.spends.filter((x) => Array.isArray(x) && x.length === 2) : [], inflight: 0, blockedUntil: Number(s.blockedUntil) || 0 };
      // After a full window with no news, every token is back.
      if (now - g.updatedAt >= g.windowMs) {
        g.remaining = g.limit;
        g.spends = [];
      } else this.settle(g, now);
      this.groups.set(name, g);
    }
  }

  save() {
    if (!this.stateFile || !this.dirty) return;
    const out = { routes: Object.fromEntries(this.routes), groups: {} };
    for (const g of this.groups.values()) out.groups[g.name] = { limit: g.limit, windowMs: g.windowMs, remaining: g.remaining, updatedAt: g.updatedAt, blockedUntil: g.blockedUntil, spends: g.spends };
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(out));
      this.dirty = false;
    } catch {
      /* losing this file only costs a little caution on the next run */
    }
  }
}

module.exports = { TokenBudget, parseLimit, routeKey, costOf, COST_OK, PROBE_MS };
