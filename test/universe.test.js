const { test } = require('node:test');
const assert = require('node:assert');
const { displaySec, secBand } = require('../planner/universe');
const { SYS, toyUniverse } = require('./helpers');

test('security is shown the way the game shows it', () => {
  assert.strictEqual(displaySec(0.869394), 0.9);
  assert.strictEqual(displaySec(0.45), 0.5, '0.45 rounds up to high-sec');
  assert.strictEqual(displaySec(0.4499), 0.4, 'just under 0.45 is low-sec');
  assert.strictEqual(displaySec(0.04), 0.1, 'anything above 0.0 shows as at least 0.1');
  assert.strictEqual(displaySec(0.0001), 0.1);
  assert.strictEqual(displaySec(0), 0);
  assert.strictEqual(displaySec(-0.03), 0);
  assert.strictEqual(displaySec(-0.36), -0.4);
  assert.strictEqual(displaySec(1), 1);
});

test('security bands', () => {
  assert.strictEqual(secBand(0.5), 'high');
  assert.strictEqual(secBand(0.4), 'low');
  assert.strictEqual(secBand(0.1), 'low');
  assert.strictEqual(secBand(0), 'null');
  assert.strictEqual(secBand(-0.4), 'null');
});

test('finds systems by name or ID', () => {
  const uni = toyUniverse();
  assert.strictEqual(uni.system('alpha').id, SYS.A);
  assert.strictEqual(uni.system('  DELTA ').id, SYS.D);
  assert.strictEqual(uni.system(SYS.C).name, 'Charlie');
  assert.strictEqual(uni.system('Nowhere'), null);
});

test('the shortest route cuts through low-sec', () => {
  const uni = toyUniverse();
  assert.deepStrictEqual(uni.route(SYS.A, SYS.D), [SYS.A, SYS.B, SYS.E, SYS.D]);
});

test('a security limit forces the longer high-sec route', () => {
  const uni = toyUniverse();
  const highsec = (s) => s.dsec >= 0.5;
  assert.deepStrictEqual(uni.route(SYS.A, SYS.D, highsec), [SYS.A, SYS.B, SYS.C, SYS.F, SYS.D]);
  const strict = (s) => s.dsec >= 0.6;
  assert.strictEqual(uni.route(SYS.A, SYS.D, strict), null, 'no route at 0.6 and above');
});

test('search reports jump counts and respects a depth limit', () => {
  const uni = toyUniverse();
  const all = uni.bfs(SYS.A);
  assert.strictEqual(all.dist[uni.system(SYS.D).idx], 3);
  assert.strictEqual(all.dist[uni.system(SYS.A).idx], 0);
  const near = uni.bfs(SYS.A, null, 1);
  assert.strictEqual(near.dist[uni.system(SYS.B).idx], 1);
  assert.strictEqual(near.dist[uni.system(SYS.C).idx], -1);
});

test('the start system is always allowed, even below the limit', () => {
  const uni = toyUniverse();
  const highsec = (s) => s.dsec >= 0.5;
  assert.deepStrictEqual(uni.route(SYS.E, SYS.D, highsec), [SYS.E, SYS.D]);
});

test('weighted route detours around a penalised system', () => {
  const uni = toyUniverse();
  const viaLow = uni.weightedRoute(SYS.A, SYS.D, null, null);
  assert.deepStrictEqual(viaLow, [SYS.A, SYS.B, SYS.E, SYS.D]);
  const avoidEcho = uni.weightedRoute(SYS.A, SYS.D, null, (s) => (s.id === SYS.E ? 10 : 0));
  assert.deepStrictEqual(avoidEcho, [SYS.A, SYS.B, SYS.C, SYS.F, SYS.D]);
});
