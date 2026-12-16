import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';
import { USAGE, main, readBaseBaseline } from '../cli.js';
import { runCommand } from '../../review/lib/exec.js';
import { baseline, removeTempDirs, repoFiles, tempDir } from './fixtures.js';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));

afterEach(removeTempDirs);

function io(cwd) {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    io: {
      cwd,
      stdout: { write: (s) => (out.stdout += s) },
      stderr: { write: (s) => (out.stderr += s) },
    },
  };
}

test('prints help', async () => {
  const { out, io: streams } = io(process.cwd());
  assert.equal(await main(['--help'], streams), 0);
  assert.equal(out.stdout, USAGE);
});

test('rejects unknown options', async () => {
  const { out, io: streams } = io(process.cwd());
  assert.equal(await main(['--nope'], streams), 2);
  assert.match(out.stderr, /verify-summary: Unknown option '--nope'/);
});

test('prints the summary and appends it to --out', async () => {
  const root = tempDir(repoFiles());
  fs.writeFileSync(path.join(root, 'summary.md'), 'existing\n');
  const { out, io: streams } = io(root);
  assert.equal(await main(['--out', 'summary.md'], streams), 0);
  assert.match(out.stdout, /^# Verification summary/);
  assert.match(out.stdout, /3 baselined finding\(s\)\./);
  assert.equal(fs.readFileSync(path.join(root, 'summary.md'), 'utf8'), `existing\n${out.stdout}`);
});

test('exits 2 with a diagnostic when --out cannot be written', async () => {
  const root = tempDir(repoFiles());
  const { out, io: streams } = io(root);
  assert.equal(await main(['--out', 'missing-dir/summary.md'], streams), 2);
  assert.match(out.stdout, /^# Verification summary/);
  assert.match(out.stderr, /^verify-summary: cannot append the summary to missing-dir\/summary\.md: ENOENT/);
  assert.equal(fs.existsSync(path.join(root, 'missing-dir')), false);
});

test('compares the baseline with --base', async () => {
  const root = tempDir(repoFiles());
  const calls = [];
  const run = async (cmd, args, options) => {
    calls.push([cmd, args, options.cwd]);
    return { code: 0, stdout: JSON.stringify(baseline({ alpha: 1 })), stderr: '' };
  };
  const { out, io: streams } = io(root);
  assert.equal(await main(['--root', root, '--base', 'origin/main'], streams, { run }), 0);
  assert.deepEqual(calls, [['git', ['show', 'origin/main:rulecheck.baseline.json'], root]]);
  assert.match(out.stdout, /\*\*The baseline grew\*\* for `alpha`/);
});

test('fails clearly on an invalid base baseline', async () => {
  const root = tempDir(repoFiles());
  const run = async () => ({ code: 0, stdout: 'not json', stderr: '' });
  const { out, io: streams } = io(root);
  assert.equal(await main(['--base', 'origin/main'], streams, { run }), 2);
  assert.match(out.stderr, /the baseline rulecheck\.baseline\.json on origin\/main is not valid JSON/);
});

test('prints an incomplete summary and exits 2 when the statistics are malformed', async () => {
  const files = repoFiles();
  files['audit/copilot-stats.json'] = 'not json';
  const root = tempDir(files);
  fs.writeFileSync(path.join(root, 'summary.md'), '');
  const { out, io: streams } = io(root);
  assert.equal(await main(['--out', 'summary.md'], streams), 2);
  assert.match(out.stdout, /## Product map/);
  assert.match(out.stdout, /Could not read the Copilot audit statistics/);
  assert.equal(fs.readFileSync(path.join(root, 'summary.md'), 'utf8'), out.stdout);
  assert.match(out.stderr, /^verify-summary: incomplete summary: Could not read the Copilot audit statistics/);
});

test('exits 2 when the product map is missing', async () => {
  const files = repoFiles();
  delete files['product-map/map.json'];
  const root = tempDir(files);
  const { out, io: streams } = io(root);
  assert.equal(await main([], streams), 2);
  assert.match(out.stderr, /incomplete summary: Could not evaluate the product map/);
});

test('readBaseBaseline returns null when git cannot show the file', async () => {
  const run = async () => ({ code: 128, stdout: '', stderr: 'fatal' });
  assert.equal(await readBaseBaseline('/x', 'origin/main', 'b.json', run), null);
});

test('runs as a script', async () => {
  const root = tempDir(repoFiles());
  const result = await runCommand(process.execPath, [CLI, '--base', 'no-such-ref'], { cwd: root });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /could not be read, so there is no delta/);
});
