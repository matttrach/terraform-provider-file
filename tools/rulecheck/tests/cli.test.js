import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';
import { runCommand } from '../lib/exec.js';
import { USAGE, isMainModule, main } from '../cli.js';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const tempDirs = [];

function tempDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rulecheck-cli-'));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function run(args, cwd = process.cwd()) {
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    cwd,
    stdout: { write: (s) => (stdout += s) },
    stderr: { write: (s) => (stderr += s) },
  });
  return { code, stdout, stderr };
}

const VIOLATION = 'try { a(); } catch { b(); }\n';
const CLEAN = 'try { a(); } catch (err) { b(err); }\n';

describe('cli', () => {
  test('prints help and the rule list', async () => {
    assert.deepEqual(await run(['--help']), { code: 0, stdout: USAGE, stderr: '' });
    const list = await run(['--list']);
    assert.equal(list.code, 0);
    assert.match(list.stdout, /^catch-binding \[js\]$/m);
    assert.match(list.stdout, /^remote-call-retry \[js, go\]$/m);
  });

  test('exits 2 on usage and configuration errors', async () => {
    const dir = tempDir({ 'bad.json': '{', 'typo.json': '{"rules": {"typo": {}}}' });
    const cases = [
      [['--nope'], /Unknown option/],
      [['--root', dir, '--rules', 'nope'], /unknown rule "nope"/],
      [['--root', dir, '--config', 'bad.json'], /not valid JSON/],
      [['--root', dir, '--baseline', path.join(dir, 'bad.json')], /baseline .* is not valid JSON/],
      [['--root', dir, '--config', path.join(dir, 'typo.json')], /unknown rule "typo"/],
    ];
    for (const [args, pattern] of cases) {
      const result = await run(args, dir);
      assert.equal(result.code, 2, args.join(' '));
      assert.match(result.stderr, pattern);
    }
  });

  test('passes on clean code and writes a deterministic report', async () => {
    const dir = tempDir({ 'a.js': CLEAN });
    const first = await run(['--rules', 'catch-binding', '--report', 'out.json'], dir);
    assert.equal(first.code, 0);
    assert.match(first.stdout, /RESULT: PASS\n$/);
    const report = fs.readFileSync(path.join(dir, 'out.json'), 'utf8');
    await run(['--rules', 'catch-binding', '--report', 'out.json'], dir);
    assert.equal(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'), report);
    assert.equal(JSON.parse(report).status, 'pass');
  });

  test('fails on new findings, baselines them, then fails on stale entries', async () => {
    const dir = tempDir({ 'a.js': VIOLATION });
    const args = ['--root', dir, '--rules', ' catch-binding , '];

    const failing = await run(args);
    assert.equal(failing.code, 1);
    assert.match(failing.stdout, /a\.js:1:14 \[catch-binding\] <module>/);

    const update = await run([...args, '--update-baseline']);
    assert.equal(update.code, 0);
    assert.match(update.stdout, /wrote 1 finding\(s\) for 1 rule\(s\)/);
    const baseline = JSON.parse(fs.readFileSync(path.join(dir, 'rulecheck.baseline.json'), 'utf8'));
    assert.deepEqual(baseline.entries, [
      { rule: 'catch-binding', file: 'a.js', symbol: '<module>', detail: 'catch#1' },
    ]);

    assert.equal((await run(args)).code, 0);

    fs.writeFileSync(path.join(dir, 'a.js'), CLEAN);
    const stale = await run(args);
    assert.equal(stale.code, 1);
    assert.match(stale.stdout, /Stale baseline entries/);
  });

  test('refuses to update the baseline while a rule errors', async () => {
    const dir = tempDir({ 'a.js': 'let = ;' });
    const result = await run(['--root', dir, '--rules', 'catch-binding', '--update-baseline']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /refusing to update the baseline/);
    assert.equal(fs.existsSync(path.join(dir, 'rulecheck.baseline.json')), false);
  });

  test('isMainModule compares real paths', () => {
    const url = new URL('../cli.js', import.meta.url).href;
    assert.equal(isMainModule(url, undefined), false);
    assert.equal(isMainModule(url, path.join(os.tmpdir(), 'rulecheck-missing.js')), false);
    assert.equal(isMainModule(url, CLI), true);
  });

  test('runs as a script', async () => {
    const result = await runCommand(process.execPath, [CLI, '--list']);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /no-untested-code/);
  });
});
