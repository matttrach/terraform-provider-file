import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getHeadOwner, sys } from '../scripts/auth.js';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const viewPr = path.resolve(testsDir, '..', 'scripts', 'view_pr.js');
// Preload that makes console.log throw, as writing to a closed stdout can, so main() rejects
const THROWING_LOG = "data:text/javascript,console.log=()=>{throw new Error('stdout is closed')}";

/**
 * Runs view_pr.js in a child process. Only --help is used, so nothing reaches GitHub.
 * @param {string[]} args
 * @param {string[]} [nodeArgs] - Extra node options, such as --import preloads
 * @returns {{status: number|null, stdout: string, stderr: string}}
 */
function runViewPr(args, nodeArgs = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [...nodeArgs, viewPr, ...args], { cwd: testsDir, env, encoding: 'utf8' });
}

test('getHeadOwner skips a pushRemote of "." without asking git for its URL', async (t) => {
  const calls = [];
  t.mock.method(sys, 'execFileAsync', async (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'config' && args[2] === 'branch.feat.pushRemote') {
      return { stdout: '.\n' };
    }
    if (args[0] === 'config') {
      throw new Error('unset');
    }
    if (args.join(' ') === 'remote get-url --push origin') {
      return { stdout: 'git@github.com:me/repo.git\n' };
    }
    throw new Error(`No such remote '${args.at(-1)}'`);
  });
  assert.strictEqual(await getHeadOwner('feat'), 'me');
  assert.ok(!calls.includes('remote get-url --push .'), calls.join('\n'));
});

test('view_pr.js CLI', async (t) => {
  await t.test('prints the find_pr.js usage and exits 0', () => {
    const result = runViewPr(['--help']);
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage: find_pr\.js /);
  });

  await t.test('reports a rejected main() and exits 1', () => {
    const result = runViewPr(['--help'], [`--import=${THROWING_LOG}`]);
    assert.strictEqual(result.status, 1, result.stderr);
    assert.match(result.stderr, /❌ stdout is closed/);
  });
});
