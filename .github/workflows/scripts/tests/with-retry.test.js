import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Tests the canonical retry helper and every byte-identical copy shipped with the skills, so each
 * copy is exercised (and measured by rulecheck's no-untested-code) exactly like the original.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const CANONICAL = '.github/workflows/scripts/lib/with-retry.js';
const COPIES = ['git', 'github-ci', 'github-issues', 'github-pr'].map(
  (skill) => `.gemini/skills/${skill}/scripts/lib/with-retry.js`,
);

function recorder() {
  const sleeps = [];
  return { sleeps, sleep: async (ms) => void sleeps.push(ms) };
}

function failing(times, error) {
  let calls = 0;
  const fn = async (attempt) => {
    calls++;
    if (calls <= times) {
      throw error;
    }
    return `ok after ${attempt}`;
  };
  return { fn, calls: () => calls };
}

const transient = Object.assign(new Error('Service Unavailable'), { status: 503 });

test('every copy is byte-identical to the canonical helper', () => {
  const canonical = fs.readFileSync(path.join(REPO_ROOT, CANONICAL));
  for (const copy of COPIES) {
    assert.ok(fs.readFileSync(path.join(REPO_ROOT, copy)).equals(canonical), `${copy} drifted from ${CANONICAL}`);
  }
});

for (const file of [CANONICAL, ...COPIES]) {
  describe(file, async () => {
    const { DEFAULT_RETRY_OPTIONS, computeBackoffMs, isRetryableError, withRetry } = await import(
      pathToFileURL(path.join(REPO_ROOT, file)).href
    );

    test('computeBackoffMs grows exponentially and is capped', () => {
      const opts = { baseDelayMs: 100, maxDelayMs: 1000, multiplier: 2 };
      assert.deepEqual(
        [0, 1, 2, 3, 4, 10].map((n) => computeBackoffMs(n, opts)),
        [100, 200, 400, 800, 1000, 1000],
      );
      assert.equal(computeBackoffMs(-3, opts), 100);
      assert.equal(computeBackoffMs(Number.NaN, opts), 100);
      assert.equal(computeBackoffMs(1e6, opts), 1000);
      assert.equal(computeBackoffMs(2, { baseDelayMs: 10, maxDelayMs: 1e6, multiplier: 3 }), 90);
    });

    test('computeBackoffMs replaces invalid options with defaults', () => {
      const { baseDelayMs, maxDelayMs, multiplier } = DEFAULT_RETRY_OPTIONS;
      assert.equal(computeBackoffMs(1), baseDelayMs * multiplier);
      assert.equal(computeBackoffMs(2, { baseDelayMs: -1, multiplier: 1 }), baseDelayMs * multiplier ** 2);
      assert.equal(computeBackoffMs(2, { baseDelayMs: Number.NaN, multiplier: Number.NaN }), baseDelayMs * 4);
      assert.equal(computeBackoffMs(100, { maxDelayMs: 0 }), maxDelayMs);
    });

    test('isRetryableError classifies HTTP, network and CLI errors', () => {
      const cases = [
        [{ status: 503 }, true],
        [{ status: 429 }, true],
        [{ response: { status: 502 } }, true],
        [{ status: 404 }, false],
        [{ status: 422 }, false],
        [{ status: 403 }, false],
        [{ status: 403, response: { headers: { 'retry-after': '1' } } }, true],
        [{ status: 403, response: { headers: { 'x-ratelimit-remaining': '0' } } }, true],
        [{ status: 403, response: { headers: { 'x-ratelimit-remaining': '10' } } }, false],
        [{ code: 'ECONNRESET' }, true],
        [Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } }), true],
        [{ code: 'ENOENT', message: 'spawn gh ENOENT' }, false],
        [{ stderr: 'error connecting to api.github.com: connection reset by peer' }, true],
        [new Error('fatal: unable to access: Could not resolve host: github.com'), true],
        [new Error('HTTP 502: Bad Gateway'), true],
        [new Error('HTTP 401: Bad credentials'), false],
        [new Error('boom'), false],
        [undefined, false],
      ];
      for (const [err, expected] of cases) {
        assert.equal(isRetryableError(err), expected, JSON.stringify(err ?? null));
      }
    });

    test('returns immediately on success', async () => {
      const rec = recorder();
      assert.equal(await withRetry(() => 'value', { sleep: rec.sleep }), 'value');
      assert.deepEqual(rec.sleeps, []);
    });

    test('retries transient errors with exponential delays', async () => {
      const rec = recorder();
      const { fn, calls } = failing(3, transient);
      const retries = [];
      const result = await withRetry(fn, {
        maxAttempts: 5,
        baseDelayMs: 10,
        jitter: false,
        sleep: rec.sleep,
        onRetry: (info) => retries.push(info),
      });
      assert.equal(result, 'ok after 3');
      assert.equal(calls(), 4);
      assert.deepEqual(rec.sleeps, [10, 20, 40]);
      assert.deepEqual(
        retries.map((r) => [r.attempt, r.delayMs, r.error]),
        [
          [1, 10, transient],
          [2, 20, transient],
          [3, 40, transient],
        ],
      );
    });

    test('rethrows the last error unchanged after maxAttempts', async () => {
      const rec = recorder();
      const { fn, calls } = failing(100, transient);
      await assert.rejects(
        withRetry(fn, { maxAttempts: 3, baseDelayMs: 1, jitter: false, sleep: rec.sleep }),
        (err) => {
          assert.equal(err, transient);
          return true;
        },
      );
      assert.equal(calls(), 3);
      assert.deepEqual(rec.sleeps, [1, 2]);
    });

    test('uses defaults for attempts and delays', async () => {
      const rec = recorder();
      const { fn, calls } = failing(100, transient);
      await assert.rejects(withRetry(fn, { jitter: false, sleep: rec.sleep, maxAttempts: 0 }));
      assert.equal(calls(), DEFAULT_RETRY_OPTIONS.maxAttempts);
      assert.deepEqual(rec.sleeps, [500, 1000, 2000]);
    });

    test('fails fast on non-retryable errors, including sync throws', async () => {
      const rec = recorder();
      const notFound = Object.assign(new Error('Not Found'), { status: 404 });
      const { fn, calls } = failing(100, notFound);
      await assert.rejects(withRetry(fn, { sleep: rec.sleep }), notFound);
      assert.equal(calls(), 1);
      const syncError = new Error('sync');
      await assert.rejects(
        withRetry(
          () => {
            throw syncError;
          },
          { sleep: rec.sleep },
        ),
        syncError,
      );
      assert.deepEqual(rec.sleeps, []);
    });

    test('honors a custom isRetryable predicate', async () => {
      const rec = recorder();
      const custom = new Error('custom');
      const { fn, calls } = failing(2, custom);
      const result = await withRetry(fn, { isRetryable: (err) => err === custom, sleep: rec.sleep, jitter: false });
      assert.equal(result, 'ok after 2');
      assert.equal(calls(), 3);
    });

    test('equal jitter stays within [d/2, d]', async () => {
      for (const [random, expected] of [
        [0, [50, 100]],
        [0.5, [75, 150]],
        [0.999, [99.95, 199.9]],
      ]) {
        const rec = recorder();
        const { fn } = failing(2, transient);
        await withRetry(fn, { baseDelayMs: 100, sleep: rec.sleep, random: () => random });
        assert.deepEqual(rec.sleeps, expected);
      }
    });

    test('really sleeps by default', async () => {
      const { fn, calls } = failing(1, transient);
      const started = Date.now();
      assert.equal(await withRetry(fn, { baseDelayMs: 5, jitter: false }), 'ok after 1');
      assert.equal(calls(), 2);
      assert.ok(Date.now() - started >= 4);
    });

    test('uses Math.random for jitter by default', async () => {
      const rec = recorder();
      const { fn } = failing(1, transient);
      await withRetry(fn, { baseDelayMs: 100, sleep: rec.sleep });
      assert.ok(rec.sleeps[0] >= 50 && rec.sleeps[0] <= 100, `delay ${rec.sleeps[0]}`);
    });
  });
}
