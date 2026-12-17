import assert from 'node:assert/strict';
import { test } from 'node:test';
import { abs, covered, increment } from './math.js';

test('covered', () => {
  assert.equal(covered(1), 2);
});

test('abs only for positives', () => {
  assert.equal(abs(3), 3);
});

test('increment only for empty input', () => {
  assert.deepEqual(increment([]), []);
});
