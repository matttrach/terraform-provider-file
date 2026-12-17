import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { SCRIPTS_DIR, cleanEnv, makeTempDir, removeDir, run } from './helpers.js';

const LIB = path.join(SCRIPTS_DIR, 'lib', 'retry.sh');

/**
 * Runs `body` in bash with lib/retry.sh sourced and `sleep` replaced by a recorder, so no test
 * waits. `flaky <failures> <stderr>` fails (exit 7, printing <stderr>) the first <failures> times.
 */
function retrySh(body, env = {}) {
  const dir = makeTempDir();
  try {
    const script = [
      'set -euo pipefail',
      `source '${LIB}'`,
      `sleep() { echo "$1" >>'${dir}/sleeps'; }`,
      `flaky() { local n; n=$(cat '${dir}/count' 2>/dev/null || echo 0); echo $((n + 1)) >'${dir}/count';`,
      '  if ((n < $1)); then echo "$2" >&2; return 7; fi; echo "ok after $n"; }',
      body,
    ].join('\n');
    const res = run('bash', ['-c', script], { env: cleanEnv(env) });
    const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim() : '');
    return {
      ...res,
      sleeps: read('sleeps').split('\n').filter(Boolean).map(Number),
      calls: Number(read('count') || 0),
    };
  } finally {
    removeDir(dir);
  }
}

test('retry_remote retries transient errors with exponential backoff of at least 3 seconds', () => {
  const res = retrySh(`retry_remote flaky 3 'HTTP 503: Service Unavailable'`);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(res.stdout.trim(), 'ok after 3');
  assert.strictEqual(res.calls, 4);
  assert.strictEqual(res.sleeps.length, 3);
  // Base delays 3, 6 and 12 seconds, each with up to 25% jitter.
  [3, 6, 12].forEach((base, i) => {
    assert.ok(res.sleeps[i] >= base && res.sleeps[i] <= base * 1.25, `retry ${i + 1}: ${res.sleeps}`);
  });
  assert.match(res.stderr, /HTTP 503/);
  assert.match(res.stderr, /Retrying in \d+s \(retry 1\/3\)/);
});

test('retry_remote recognizes the transient error list', () => {
  for (const message of [
    'HTTP 429: Too Many Requests',
    'error: unable to download: HTTP error 502',
    'API rate limit exceeded',
    'dial tcp: i/o timeout',
    'Could not resolve host: github.com',
    'Temporary failure in name resolution',
    'read: connection reset by peer',
    'net/http: TLS handshake timeout',
    'fatal: unable to access https://github.com/o/r/: The requested URL returned error: 503',
    'curl: (22) The requested URL returned error: 429',
    'HTTP/2 502',
    'HTTP/1.1 408 Request Timeout',
  ]) {
    const res = retrySh(`retry_remote flaky 1 '${message}'`);
    assert.strictEqual(res.status, 0, `${message}: ${res.stderr}`);
    assert.strictEqual(res.calls, 2, message);
  }
});

test('retry_remote fails fast on errors that are not transient', () => {
  for (const message of [
    'HTTP 404: Not Found',
    'HTTP 401: Bad credentials',
    '--- FAIL: TestSomething',
    'The requested URL returned error: 404',
    'HTTP/2 403',
    'HTTP 501: Not Implemented',
    'HTTP/1.1 5030',
  ]) {
    const res = retrySh(`retry_remote flaky 1 '${message}' || echo "rc=$?"`);
    assert.strictEqual(res.stdout.trim(), 'rc=7', message);
    assert.strictEqual(res.calls, 1, message);
    assert.deepStrictEqual(res.sleeps, [], message);
    assert.ok(res.stderr.includes(message), res.stderr);
  }
});

test('retry_remote gives up after RETRY_MAX_ATTEMPTS with the last exit code', () => {
  const res = retrySh(`retry_remote flaky 100 'HTTP 500' || echo "rc=$?"`, { RETRY_MAX_ATTEMPTS: '2' });
  assert.strictEqual(res.stdout.trim(), 'rc=7');
  assert.strictEqual(res.calls, 2);
  assert.strictEqual(res.sleeps.length, 1);
});

test('retry_remote never waits less than 3 seconds and caps delays at RETRY_MAX_DELAY', () => {
  const low = retrySh(`retry_remote flaky 3 'HTTP 500'`, { RETRY_BASE_DELAY: '1', RETRY_MAX_DELAY: '1' });
  assert.deepStrictEqual(low.sleeps, [3, 3, 3]);
  const capped = retrySh(`retry_remote flaky 3 'HTTP 500'`, { RETRY_BASE_DELAY: '4', RETRY_MAX_DELAY: '5' });
  assert.ok(capped.sleeps[0] >= 4 && capped.sleeps.every((s) => s <= 5), `${capped.sleeps}`);
  assert.deepStrictEqual(capped.sleeps.slice(1), [5, 5]);
});

test('retry_remote falls back to the defaults for invalid settings', () => {
  const res = retrySh(`retry_remote flaky 100 'HTTP 500' || true`, {
    RETRY_MAX_ATTEMPTS: 'many',
    RETRY_BASE_DELAY: '-2',
    RETRY_MAX_DELAY: '0',
  });
  assert.strictEqual(res.calls, 4);
  assert.ok(res.sleeps[0] >= 3 && res.sleeps[0] <= 3.75, `${res.sleeps}`);
});

test('retry_remote leaves the nocasematch shell option as it was', () => {
  const res = retrySh(`retry_remote true; shopt -q nocasematch && echo on || echo off`);
  assert.strictEqual(res.stdout.trim(), 'off');
  const on = retrySh(`shopt -s nocasematch; retry_remote true; shopt -q nocasematch && echo on || echo off`);
  assert.strictEqual(on.stdout.trim(), 'on');
});

test('retry_is_transient works under errexit outside a condition', () => {
  const res = retrySh(`retry_is_transient 'HTTP 503: Service Unavailable'; echo transient`);
  assert.strictEqual(res.status, 0, res.stderr);
  assert.strictEqual(res.stdout.trim(), 'transient');
});
