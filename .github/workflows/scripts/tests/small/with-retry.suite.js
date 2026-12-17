import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers';

/**
 * Shared behavior suite for the retry helper. tests/small/with-retry.test.js runs it against the
 * canonical lib/with-retry.js; a host repository that keeps byte-identical copies of the helper
 * (for example in self-contained tools) can run it against each copy too.
 *
 * Call it inside a `describe` block with the helper's exports.
 */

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

/**
 * Registers the retry helper behavior tests.
 * @param {{ DEFAULT_RETRY_OPTIONS: object, MIN_DELAY_MS: number, computeBackoffMs: Function,
 *   isRetryableError: Function, withRetry: Function }} helper - The helper module's exports
 */
export function withRetrySuite({ DEFAULT_RETRY_OPTIONS, MIN_DELAY_MS, computeBackoffMs, isRetryableError, withRetry }) {
  test('computeBackoffMs grows exponentially and is capped', () => {
    const opts = { baseDelayMs: 4000, maxDelayMs: 40000, multiplier: 2 };
    assert.deepEqual(
      [0, 1, 2, 3, 4, 10].map((n) => computeBackoffMs(n, opts)),
      [4000, 8000, 16000, 32000, 40000, 40000],
    );
    assert.equal(computeBackoffMs(-3, opts), 4000);
    assert.equal(computeBackoffMs(Number.NaN, opts), 4000);
    assert.equal(computeBackoffMs(1e6, opts), 40000);
    assert.equal(computeBackoffMs(2, { baseDelayMs: 5000, maxDelayMs: 1e6, multiplier: 3 }), 45000);
  });

  test('computeBackoffMs never goes below the 3-second minimum', () => {
    assert.equal(MIN_DELAY_MS, 3000);
    assert.equal(computeBackoffMs(0, { baseDelayMs: 10 }), 3000);
    assert.equal(computeBackoffMs(1, { baseDelayMs: 10 }), 6000);
    assert.equal(computeBackoffMs(5, { maxDelayMs: 100 }), 3000);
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
      // execFileSync errors carry the exit code as `status` and the CLI output in `stderr`.
      [{ status: 1, stderr: Buffer.from('HTTP 503: Service Unavailable'), message: 'Command failed: gh' }, true],
      [{ status: 1, stderr: Buffer.from('HTTP 404: Not Found'), message: 'Command failed: gh' }, false],
      // Exit codes run up to 255 (git exits 128), so they are never read as HTTP statuses.
      [{ status: 128, stderr: 'fatal: unable to access: Could not resolve host: github.com' }, true],
      [{ status: 128, stderr: 'fatal: not a git repository' }, false],
      [{ status: 255, stderr: 'ssh: connect to host github.com port 22: Connection refused' }, true],
      [new Error('ssh: Could not resolve hostname x: Temporary failure in name resolution'), true],
      [new Error('HTTP error: Too Many Requests'), true],
      [new Error("fatal: unable to access 'https://x/': The requested URL returned error: 503"), true],
      [new Error('curl: (22) The requested URL returned error: 429'), true],
      [new Error('HTTP/2 502'), true],
      [new Error('The requested URL returned error: 404'), false],
      [new Error('HTTP/2 403'), false],
      // Only the RETRYABLE_STATUSES are transient, for API errors and CLI output alike.
      [{ status: 501 }, false],
      [new Error('HTTP 501: Not Implemented'), false],
      [new Error('The requested URL returned error: 505'), false],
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
      baseDelayMs: 5000,
      jitter: false,
      sleep: rec.sleep,
      onRetry: (info) => retries.push(info),
    });
    assert.equal(result, 'ok after 3');
    assert.equal(calls(), 4);
    assert.deepEqual(rec.sleeps, [5000, 10000, 20000]);
    assert.deepEqual(
      retries.map((r) => [r.attempt, r.delayMs, r.error]),
      [
        [1, 5000, transient],
        [2, 10000, transient],
        [3, 20000, transient],
      ],
    );
  });

  test('rethrows the last error unchanged after maxAttempts', async () => {
    const rec = recorder();
    const { fn, calls } = failing(100, transient);
    await assert.rejects(withRetry(fn, { maxAttempts: 3, baseDelayMs: 1, jitter: false, sleep: rec.sleep }), (err) => {
      assert.equal(err, transient);
      return true;
    });
    assert.equal(calls(), 3);
    assert.deepEqual(rec.sleeps, [3000, 6000]);
  });

  test('uses defaults for attempts and delays', async () => {
    const rec = recorder();
    const { fn, calls } = failing(100, transient);
    await assert.rejects(withRetry(fn, { jitter: false, sleep: rec.sleep, maxAttempts: 0 }));
    assert.equal(calls(), DEFAULT_RETRY_OPTIONS.maxAttempts);
    assert.deepEqual(rec.sleeps, [3000, 6000, 12000]);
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

  test('jitter adds up to 25% and stays within [3s, maxDelayMs]', async () => {
    for (const [random, options, expected] of [
      [0, {}, [3000, 6000]],
      [0.5, {}, [3375, 6750]],
      [0.75, {}, [3562.5, 7125]],
      [0.75, { maxDelayMs: 3500 }, [3500, 3500]],
      [0, { baseDelayMs: 1, maxDelayMs: 1 }, [3000, 3000]],
    ]) {
      const rec = recorder();
      const { fn } = failing(2, transient);
      await withRetry(fn, { ...options, sleep: rec.sleep, random: () => random });
      assert.deepEqual(rec.sleeps, expected);
    }
  });

  test('really sleeps by default', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { fn, calls } = failing(1, transient);
    const pending = withRetry(fn, { jitter: false });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(MIN_DELAY_MS - 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls(), 1);
    t.mock.timers.tick(1);
    assert.equal(await pending, 'ok after 1');
    assert.equal(calls(), 2);
  });

  test('uses Math.random for jitter by default', async () => {
    const rec = recorder();
    const { fn } = failing(1, transient);
    await withRetry(fn, { sleep: rec.sleep });
    assert.ok(rec.sleeps[0] >= 3000 && rec.sleeps[0] <= 3750, `delay ${rec.sleeps[0]}`);
  });
}
