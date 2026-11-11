const { test } = require('node:test');
const assert = require('node:assert');
const { parseInventory, parseQty } = require('../planner/parse');

test('reads the EVE inventory copy format', () => {
  const text = 'Thruster Console\t235\nDatacore - Nanite Engineering\t10\nImpetus Console\t9\n';
  assert.deepStrictEqual(parseInventory(text), [
    { name: 'Thruster Console', qty: 235 },
    { name: 'Datacore - Nanite Engineering', qty: 10 },
    { name: 'Impetus Console', qty: 9 },
  ]);
});

test('every thousands separator means the same number', () => {
  for (const q of ['1,351', '1.351', '1 351', "1'351", '1 351', '1 351', '1351']) assert.strictEqual(parseQty(q), 1351, q);
  assert.strictEqual(parseQty('12,345,678'), 12345678);
  assert.strictEqual(parseQty(''), null);
  assert.strictEqual(parseQty('Salvaged Materials'), null);
});

test('ignores extra columns, blank lines and stray whitespace', () => {
  const text = '\n  Thruster Console \t 1,351 \tSalvaged Materials\t\t0.01 m3\t12,159,000.00 ISK\r\n\r\n\t\n';
  assert.deepStrictEqual(parseInventory(text), [{ name: 'Thruster Console', qty: 1351 }]);
});

test('an empty quantity column means one item', () => {
  assert.deepStrictEqual(parseInventory('Heron\t\tFrigate\n'), [{ name: 'Heron', qty: 1 }]);
});

test('adds up the same item on several lines', () => {
  assert.deepStrictEqual(parseInventory('Tritanium\t100\ntritanium\t50\n'), [{ name: 'Tritanium', qty: 150 }]);
});

test('accepts hand-typed lists without tabs', () => {
  assert.deepStrictEqual(parseInventory('Thruster Console 235'), [{ name: 'Thruster Console', qty: 235 }]);
  assert.deepStrictEqual(parseInventory('235x Thruster Console'), [{ name: 'Thruster Console', qty: 235 }]);
  assert.deepStrictEqual(parseInventory('235 x Thruster Console'), [{ name: 'Thruster Console', qty: 235 }]);
  assert.deepStrictEqual(parseInventory('Thruster Console x235'), [{ name: 'Thruster Console', qty: 235 }]);
  assert.deepStrictEqual(parseInventory('Datacore - Nanite Engineering 1,200'), [{ name: 'Datacore - Nanite Engineering', qty: 1200 }]);
  assert.deepStrictEqual(parseInventory('Impetus Console'), [{ name: 'Impetus Console', qty: 1 }]);
});

test('empty input gives no rows', () => {
  assert.deepStrictEqual(parseInventory(''), []);
  assert.deepStrictEqual(parseInventory('\n\n  \n'), []);
});
