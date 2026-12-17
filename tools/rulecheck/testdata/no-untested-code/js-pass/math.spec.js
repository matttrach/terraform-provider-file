import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abs, increment, PRECISION } from './math.js';

test('abs', () => {
  assert.equal(abs(-2), 2);
  assert.equal(abs(3), 3);
});

test('increment', () => {
  assert.deepEqual(increment([1, 2]), [2, 3]);
});

test('precision', () => {
  assert.equal(PRECISION, 2);
});
