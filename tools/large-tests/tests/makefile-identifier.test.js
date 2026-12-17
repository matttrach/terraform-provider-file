// Tests which IDENTIFIER the GNUmakefile's large-test targets export. Reads make's database
// (-p) without running any recipe (-q), so nothing is deployed or cleaned up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Returns the IDENTIFIER that each large-test target exports for the given environment.
 * @param {Record<string, string>} vars - Variables added to the environment
 * @returns {Record<string, string>} target -> IDENTIFIER value
 */
function exportedIdentifiers(vars) {
  const env = { ...process.env, ...vars };
  for (const name of ['IDENTIFIER', 'CI_RUN_ID', 'MAKEFLAGS', 'MFLAGS', 'MAKELEVEL']) {
    if (!(name in vars)) {
      delete env[name];
    }
  }
  const res = spawnSync('make', ['-pRrq', '__identifier_probe__'], { cwd: REPO_ROOT, env, encoding: 'utf8' });
  const ids = {};
  for (const match of res.stdout.matchAll(/^(test-large(?:-cleanup)?): IDENTIFIER := (.*)$/gm)) {
    ids[match[1]] = match[2];
  }
  return ids;
}

test('CI_RUN_ID wins over an IDENTIFIER in the environment', () => {
  const ids = exportedIdentifiers({ CI_RUN_ID: 'run-1', IDENTIFIER: 'forwarded-secret' });
  assert.deepEqual(ids, { 'test-large': 'run-1', 'test-large-cleanup': 'run-1' });
});

test('IDENTIFIER is used outside CI', () => {
  const ids = exportedIdentifiers({ IDENTIFIER: 'tfci-local' });
  assert.deepEqual(ids, { 'test-large': 'tfci-local', 'test-large-cleanup': 'tfci-local' });
});
