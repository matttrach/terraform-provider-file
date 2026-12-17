// Tests the exit status of test/cleanup.sh, the large-tier AWS cleanup, with leftovers, aws and
// sleep replaced by stubs, so nothing is listed or deleted for real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';

const CLEANUP = fileURLToPath(new URL('../../../test/cleanup.sh', import.meta.url));
const RESOURCE = '[instance: relay (Id:tfci-test-1)]';
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeStub(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

/**
 * Runs cleanup.sh with a leftovers stub. Each `leftovers -d` listing runs the next shell snippet
 * in `listings` (the last one repeats); a deletion (no -d) always succeeds.
 * @param {string[]} listings
 */
function runCleanup(listings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
  dirs.push(root);
  const bin = path.join(root, 'stubs');
  listings.forEach((body, i) => writeStub(path.join(root, 'listings', String(i + 1)), body));
  writeStub(
    path.join(bin, 'leftovers'),
    [
      '[ "$1" = "-d" ] || exit 0',
      `n=$(( $(cat "${root}/count" 2>/dev/null || echo 0) + 1 ))`,
      `echo "$n" > "${root}/count"`,
      `[ "$n" -le ${listings.length} ] || n=${listings.length}`,
      `exec "${root}/listings/$n"`,
    ].join('\n'),
  );
  writeStub(path.join(bin, 'aws'), 'exit 0'); // no key pairs left
  writeStub(path.join(bin, 'sleep'), 'exit 0');
  return spawnSync('bash', [CLEANUP, 'tfci-test'], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: root, AWS_REGION: 'us-west-2' },
  });
}

test('completes when leftovers lists nothing', () => {
  const result = runCleanup(['exit 0']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Cleanup completed\.$/m);
});

test('tolerates a listing that fails only with AccessDenied', () => {
  const result = runCleanup([
    'echo "AccessDenied: not authorized to perform iam:ListRoles"; echo "AccessDenied: s3" >&2; exit 1',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /AccessDenied/);
  assert.match(result.stdout, /Cleanup completed\.$/m);
});

test('fails when leftovers cannot list the resources', () => {
  const result = runCleanup(['echo "RequestError: send request failed" >&2; exit 1']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RequestError: send request failed/);
  assert.match(result.stderr, /leftovers failed \(exit 1\) while listing resources with Id tfci-test/);
  assert.match(result.stdout, /Cleanup incomplete/);
  assert.doesNotMatch(result.stdout, /Cleanup completed/);
});

test('fails when the listing after a deletion fails', () => {
  const result = runCleanup([`echo "${RESOURCE}"`, `echo "${RESOURCE}"`, 'echo "throttled" >&2; exit 2']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /found these resources to clear/);
  assert.match(result.stderr, /leftovers failed \(exit 2\) while listing resources with Id tfci-test-1/);
  assert.match(result.stdout, /Cleanup incomplete/);
});

test('fails when resources remain after the retries', () => {
  const result = runCleanup([`echo "${RESOURCE}"`]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Failed to clear all resources after 3 attempts/);
  assert.match(result.stdout, /Cleanup incomplete/);
});
