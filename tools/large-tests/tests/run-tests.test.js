// Tests the exit status of test/run_tests.sh, the large-tier runner, with every external tool
// (go, gotestsum, terraform, aws, the cleanup script) replaced by a stub, so nothing is deployed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';

const RUN_TESTS = fileURLToPath(new URL('../../../test/run_tests.sh', import.meta.url));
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
 * Runs a copy of run_tests.sh in a fake repository where the tests exit with `testsExit` and
 * cleanup.sh exits with `cleanupExit`.
 * @param {{ testsExit: number, cleanupExit: number }} outcome
 */
function runLargeTier({ testsExit, cleanupExit }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tests-'));
  dirs.push(root);
  const bin = path.join(root, 'stubs');
  writeStub(path.join(bin, 'git'), 'exit 128'); // not a checkout: REPO_ROOT falls back to pwd
  for (const tool of ['go', 'terraform', 'leftovers', 'aws', 'jq']) {
    writeStub(path.join(bin, tool), 'exit 0');
  }
  writeStub(path.join(bin, 'gotestsum'), `exit ${testsExit}`);
  writeStub(path.join(root, 'test', 'cleanup.sh'), `echo "cleanup $1"\nexit ${cleanupExit}`);
  writeStub(path.join(root, 'bin', 'terraform-provider-file'), 'exit 0');
  fs.mkdirSync(path.join(root, 'test', 'test_relay'));
  fs.writeFileSync(path.join(root, 'test', 'test_relay', 'main.tf'), '');
  fs.copyFileSync(RUN_TESTS, path.join(root, 'test', 'run_tests.sh'));
  return spawnSync('bash', [path.join(root, 'test', 'run_tests.sh'), '-b'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      HOME: root,
      AWS_PROFILE: 'stub',
      AWS_REGION: 'us-west-2',
      IDENTIFIER: 'tfci-test',
    },
  });
}

test('passes when the tests pass and cleanup succeeds', () => {
  const result = runLargeTier({ testsExit: 0, cleanupExit: 0 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /cleanup tfci-test/);
  assert.match(result.stdout, /Large tests PASSED\.$/m);
});

test('fails when the tests pass but cleanup leaves resources behind', () => {
  const result = runLargeTier({ testsExit: 0, cleanupExit: 1 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /WARNING: cleanup failed/);
  assert.match(result.stderr, /Large tests PASSED, but cleanup FAILED/);
  assert.doesNotMatch(result.stdout, /Large tests PASSED\./);
});

test('keeps the test exit code when the tests fail, whatever cleanup does', () => {
  for (const cleanupExit of [0, 1]) {
    const result = runLargeTier({ testsExit: 3, cleanupExit });
    assert.equal(result.status, 3, `cleanup exit ${cleanupExit}`);
    assert.match(result.stdout, /Large tests FAILED \(exit code 3\)\./);
  }
});
