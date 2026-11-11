const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TokenBudget, parseLimit, routeKey, costOf, PROBE_MS } = require('../planner/budget');

const URL_A = 'https://esi.evetech.net/latest/markets/10000002/orders/?type_id=34';
const URL_B = 'https://esi.evetech.net/latest/markets/10000043/orders/?type_id=35';

// A budget on a fake clock: sleeping just moves the clock forward.
function setup(opts = {}) {
  const clock = { t: 1_000_000_000 };
  const waits = [];
  const budget = new TokenBudget({ now: () => clock.t, sleep: async (ms) => void (clock.t += ms), onWait: (w) => waits.push(w), ...opts });
  return { clock, waits, budget };
}

const headers = (obj) => ({ get: (k) => (k.toLowerCase() in obj ? String(obj[k.toLowerCase()]) : null) });
const esi = (remaining, used = 2, limit = '1000/1m') => headers({ 'x-ratelimit-group': 'market-order', 'x-ratelimit-limit': limit, 'x-ratelimit-remaining': remaining, 'x-ratelimit-used': used });

test('parseLimit reads ESI limit strings', () => {
  assert.deepStrictEqual(parseLimit('12000/15m'), { limit: 12000, windowMs: 900000 });
  assert.deepStrictEqual(parseLimit('150/1h'), { limit: 150, windowMs: 3600000 });
  assert.deepStrictEqual(parseLimit('30/10s'), { limit: 30, windowMs: 10000 });
  assert.strictEqual(parseLimit('lots'), null);
  assert.strictEqual(parseLimit(null), null);
});

test('routes that differ only by IDs share one key', () => {
  assert.strictEqual(routeKey(URL_A), '/latest/markets/#/orders/');
  assert.strictEqual(routeKey(URL_A), routeKey(URL_B));
});

test('token cost follows the response status', () => {
  assert.strictEqual(costOf(200), 2);
  assert.strictEqual(costOf(304), 1);
  assert.strictEqual(costOf(404), 5);
  assert.strictEqual(costOf(429), 0);
  assert.strictEqual(costOf(502), 0);
});

test('a route with no known limit is never delayed', async () => {
  const { clock, budget } = setup();
  const start = clock.t;
  const h = await budget.acquire('https://zkillboard.com/api/kills/solarSystemID/30002768/');
  budget.record(h, 200, headers({}));
  assert.strictEqual(clock.t, start);
  assert.deepStrictEqual(budget.status(), []);
});

test('learns the group from the first response and tracks what is left', async () => {
  const { budget } = setup();
  const h = await budget.acquire(URL_A);
  assert.strictEqual(h.group, null);
  budget.record(h, 200, esi(998));
  const [s] = budget.status();
  assert.strictEqual(s.group, 'market-order');
  assert.strictEqual(s.limit, 1000);
  assert.strictEqual(s.remaining, 998);
  // The other region's URL is now known to share the budget.
  const h2 = await budget.acquire(URL_B);
  assert.strictEqual(h2.group, 'market-order');
});

test('runs at full speed while the budget is healthy', async () => {
  const { clock, waits, budget } = setup();
  const start = clock.t;
  let remaining = 1000;
  for (let i = 0; i < 100; i++) {
    const h = await budget.acquire(URL_A);
    remaining -= 2;
    budget.record(h, 200, esi(remaining));
  }
  assert.strictEqual(clock.t, start);
  assert.strictEqual(waits.length, 0);
});

test('stops spending at the reserve and waits', async () => {
  const { clock, waits, budget } = setup(); // reserve = 5% of 1000 = 50
  budget.record(await budget.acquire(URL_A), 200, esi(52));
  const before = clock.t;
  const h = await budget.acquire(URL_A); // 52 - 2 = 50: still allowed
  assert.strictEqual(clock.t, before);
  budget.record(h, 200, esi(50));
  await budget.acquire(URL_A); // would dip into the reserve: must wait
  assert.ok(clock.t - before >= PROBE_MS, 'waited before spending from the reserve');
  assert.ok(waits.length > 0);
  assert.strictEqual(waits[0].group, 'market-order');
  assert.strictEqual(waits[0].limit, 1000);
});

test('tokens come back one window after they were spent', async () => {
  const { clock, waits, budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(50, 950)); // 950 spent just now
  clock.t += 61_000; // the 1-minute window has passed
  const before = clock.t;
  await budget.acquire(URL_A);
  assert.strictEqual(clock.t, before, 'no wait once the tokens are back');
  assert.strictEqual(waits.length, 0);
  assert.strictEqual(budget.status()[0].remaining, 1000);
});

test('waits exactly until its own spend returns when that is soon', async () => {
  const { clock, budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(50, 950, '1000/10s'));
  clock.t += 6_000; // 4 s before the tokens return
  const before = clock.t;
  await budget.acquire(URL_A);
  const waited = clock.t - before;
  assert.ok(waited >= 4_000 && waited < PROBE_MS, `waited ${waited} ms`);
  assert.strictEqual(budget.status()[0].remaining, 1000);
});

test('after a long silence one request goes out to re-check the budget', async () => {
  const { clock, budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(50, 950));
  clock.t += PROBE_MS; // tokens are not back yet, but nothing has been heard since
  const before = clock.t;
  const probe = await budget.acquire(URL_A);
  assert.strictEqual(probe.probe, true);
  assert.strictEqual(clock.t, before, 'the probe itself does not wait');
  const second = budget.acquire(URL_A); // only one probe at a time
  await Promise.resolve();
  assert.ok(clock.t > before, 'a second request waits for the probe to report');
  budget.record(probe, 200, esi(900));
  await second;
});

test('a 429 blocks the whole group for Retry-After', async () => {
  const { clock, budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(900));
  const h = await budget.acquire(URL_A);
  const told = budget.record(h, 429, headers({ 'x-ratelimit-group': 'market-order', 'retry-after': 40 }));
  assert.strictEqual(told.blockedMs, 40_000);
  const before = clock.t;
  await budget.acquire(URL_B); // a different region, same group
  assert.ok(clock.t - before >= 40_000, 'waited out Retry-After');
});

test('requests in flight count against the budget', async () => {
  const { clock, budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(56));
  const start = clock.t;
  await budget.acquire(URL_A); // 56 - 2 = 54
  await budget.acquire(URL_A); // 56 - 2 - 2 = 52
  await budget.acquire(URL_A); // 56 - 4 - 2 = 50
  assert.strictEqual(clock.t, start);
  let done = false;
  const fourth = budget.acquire(URL_A).then(() => (done = true)); // would reach 48
  await Promise.resolve();
  assert.strictEqual(done, false);
  assert.ok(clock.t > start, 'the fourth request is waiting');
  await fourth;
});

test('release frees the slot of a request that never got an answer', async () => {
  const { budget } = setup();
  budget.record(await budget.acquire(URL_A), 200, esi(900));
  const h = await budget.acquire(URL_A);
  assert.strictEqual(budget.groups.get('market-order').inflight, 1);
  budget.release(h);
  assert.strictEqual(budget.groups.get('market-order').inflight, 0);
});

test('state survives a restart, and a full window clears it', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'esp-budget-')), 'ratelimit.json');
  const a = setup({ stateFile: file });
  a.budget.record(await a.budget.acquire(URL_A), 200, esi(300, 700));
  a.budget.save();

  const soon = setup({ stateFile: file });
  soon.clock.t = a.clock.t + 10_000;
  soon.budget.load();
  assert.strictEqual(soon.budget.status()[0].remaining, 300, 'still spent 10 s later');
  assert.strictEqual((await soon.budget.acquire(URL_B)).group, 'market-order', 'route mapping was kept');

  const clock = { t: a.clock.t + 120_000 };
  const later = new TokenBudget({ now: () => clock.t, stateFile: file });
  assert.strictEqual(later.status()[0].remaining, 1000, 'everything is back after a full window');
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
