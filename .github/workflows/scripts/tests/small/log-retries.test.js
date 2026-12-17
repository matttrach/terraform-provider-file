import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logRetries } from '../../lib/log-retries.js';
import { withRetry } from '../../lib/with-retry.js';

test('logRetries warns once per retry with the attempt, error and rounded delay', async () => {
  const warnings = [];
  const core = { warning: (message) => warnings.push(message) };
  let calls = 0;
  const result = await withRetry(
    async () => {
      calls++;
      if (calls === 1) {
        throw Object.assign(new Error('Service Unavailable'), { status: 503 });
      }
      return 'ok';
    },
    { ...logRetries(core), jitter: false, sleep: async () => {} },
  );
  assert.equal(result, 'ok');
  assert.deepEqual(warnings, ['API call failed (retry 1): Service Unavailable. Retrying in 3000ms...']);
});

test('logRetries tolerates errors without a message', () => {
  const warnings = [];
  logRetries({ warning: (message) => warnings.push(message) }).onRetry({ attempt: 2, delayMs: 6000.4, error: null });
  assert.deepEqual(warnings, ['API call failed (retry 2): undefined. Retrying in 6000ms...']);
});
