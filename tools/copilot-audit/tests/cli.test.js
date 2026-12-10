import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_STATS, USAGE, formatTally, isMainModule, loadStats, main } from '../cli.js';
import { runCommand } from '../../review/lib/exec.js';
import { emptyStats, serializeStats } from '../lib/stats.js';
import { comment, copilotThread, entry, page, thread } from './fixtures.js';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const tempDirs = [];

function tempDir(files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-audit-cli-')));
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

/** A runner whose gh prints one page with these threads. */
function gh(threads) {
  const calls = [];
  const run = async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: page(threads), stderr: '' };
  };
  return { run, calls };
}

async function cli(args, { cwd = process.cwd(), run, now } = {}) {
  let stdout = '';
  let stderr = '';
  const code = await main(
    args,
    { cwd, stdout: { write: (s) => (stdout += s) }, stderr: { write: (s) => (stderr += s) } },
    { run, now, retry: { sleep: async () => {} } },
  );
  return { code, stdout, stderr };
}

function read(dir, rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

describe('cli usage', () => {
  test('prints help', async () => {
    assert.deepEqual(await cli(['--help']), { code: 0, stdout: USAGE, stderr: '' });
  });

  test('exits 2 on usage errors', async () => {
    const cases = [
      [['--nope'], /Unknown option/],
      [[], /expected one command/],
      [['check', 'report'], /expected one command/],
      [['tally'], /tally needs --pr/],
      [['record', '--pr', '0'], /record needs --pr/],
      [['record', '--pr', '1.5'], /record needs --pr/],
      [['tally', '--pr', '1', '--repo', 'nope'], /--repo must look like owner\/name/],
      [['record', '--pr', '1', '--date', '1/2/2026'], /--date must be YYYY-MM-DD/],
    ];
    for (const [args, pattern] of cases) {
      const result = await cli(args);
      assert.equal(result.code, 2, args.join(' '));
      assert.match(result.stderr, pattern);
      assert.equal(result.stdout, '');
    }
  });
});

describe('cli tally', () => {
  test('prints the tally and the threads without a verdict', async () => {
    const { run, calls } = gh([copilotThread('accepted'), copilotThread(null, { path: 'b.go', line: 3 })]);
    const result = await cli(['tally', '--pr', '12', '--repo', 'rancher/file'], { run });
    assert.equal(result.code, 0);
    assert.match(
      result.stdout,
      /^PR #12: 2 Copilot finding\(s\): 1 accepted, 0 rejected, 0 duplicate, 1 without a verdict\n/,
    );
    assert.match(result.stdout, /- no verdict: b\.go:3 https:\/\/example\.test\/null "Possible bug here"\n$/);
    assert.ok(calls[0].args.includes('owner=rancher'));
  });

  test('exits 2 when gh fails', async () => {
    const run = async () => ({ code: 1, stdout: '', stderr: 'not found' });
    const result = await cli(['tally', '--pr', '1'], { run });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /gh api graphql failed/);
  });
});

describe('cli record', () => {
  test('creates the stats file and report, then replaces the entry on a re-record', async () => {
    const dir = tempDir();
    const now = () => new Date('2026-03-04T23:59:00Z');
    const first = await cli(['record', '--pr', '7'], { cwd: dir, run: gh([copilotThread('rejected')]).run, now });
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /recorded PR #7 in audit\/copilot-stats\.json\n\*\*Not enough data/);
    const stats = JSON.parse(read(dir, DEFAULT_STATS));
    assert.deepEqual(stats.entries, [
      { pr: 7, recorded: '2026-03-04', findings: 1, accepted: 0, rejected: 1, duplicate: 0 },
    ]);
    assert.match(read(dir, 'audit/COPILOT_AUDIT.md'), /\| #7 +\| 2026-03-04 \|/);

    const threads = [copilotThread('accepted'), copilotThread('duplicate'), thread([comment('human', 'nit')])];
    const again = await cli(['record', '--pr', '7', '--date', '2026-03-05'], { cwd: dir, run: gh(threads).run });
    assert.equal(again.code, 0);
    assert.deepEqual(JSON.parse(read(dir, DEFAULT_STATS)).entries, [
      { pr: 7, recorded: '2026-03-05', findings: 2, accepted: 1, rejected: 0, duplicate: 1 },
    ]);
    assert.equal((await cli(['check', '--root', dir])).code, 0);
  });

  test('uses today by default and honours --stats', async () => {
    const dir = tempDir();
    const result = await cli(['record', '--pr', '1', '--stats', 'x/s.json', '--root', dir], { run: gh([]).run });
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(read(dir, 'x/s.json')).entries[0].recorded, new Date().toISOString().slice(0, 10));
    assert.match(read(dir, 'x/COPILOT_AUDIT.md'), /\(s\.json\)/);
  });

  test('refuses to record while a thread has no verdict', async () => {
    const dir = tempDir();
    const result = await cli(['record', '--pr', '1'], { cwd: dir, run: gh([copilotThread(null)]).run });
    assert.equal(result.code, 1);
    assert.match(result.stdout, /give every Copilot thread a verdict reply before recording\n$/);
    assert.equal(fs.existsSync(path.join(dir, DEFAULT_STATS)), false);
  });

  test('exits 2 on an invalid stats file', async () => {
    const dir = tempDir({ [DEFAULT_STATS]: '{"policy":{}}' });
    const result = await cli(['record', '--pr', '1'], { cwd: dir, run: gh([]).run });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /the stats file is invalid/);
  });
});

describe('cli report and check', () => {
  function spiking() {
    const stats = emptyStats();
    for (let pr = 1; pr <= 5; pr++) {
      stats.entries.push(entry(pr));
    }
    stats.entries.push(entry(6, 2), entry(7, 2), entry(8, 2), entry(9, 2), entry(10, 2));
    return stats;
  }

  test('writes the report, then check passes; a stale or missing report fails', async () => {
    const dir = tempDir({ [DEFAULT_STATS]: serializeStats(emptyStats()) });
    const missing = await cli(['check'], { cwd: dir });
    assert.equal(missing.code, 1);
    assert.match(missing.stdout, /audit\/COPILOT_AUDIT\.md is stale; run `make copilot-audit-report`\nRESULT: FAIL\n$/);

    assert.deepEqual(await cli(['report'], { cwd: dir }), {
      code: 0,
      stdout: 'copilot-audit: wrote audit/COPILOT_AUDIT.md\n',
      stderr: '',
    });
    const pass = await cli(['check'], { cwd: dir });
    assert.equal(pass.code, 0);
    assert.match(pass.stdout, /RESULT: PASS\n$/);

    fs.appendFileSync(path.join(dir, 'audit/COPILOT_AUDIT.md'), 'edited\n');
    assert.equal((await cli(['check'], { cwd: dir })).code, 1);
  });

  test('fails on an unremediated spike and passes once a remediation is recorded', async () => {
    const stats = spiking();
    const dir = tempDir({ [DEFAULT_STATS]: serializeStats(stats) });
    await cli(['report'], { cwd: dir });
    const spike = await cli(['check'], { cwd: dir });
    assert.equal(spike.code, 1);
    assert.match(spike.stdout, /^\*\*Spike: start a remediation project/);
    assert.doesNotMatch(spike.stdout, /stale/);

    stats.remediations.push({
      afterPr: 10,
      opened: '2026-03-01',
      link: 'https://example.test/r',
      summary: 'Tighten rubric',
    });
    fs.writeFileSync(path.join(dir, DEFAULT_STATS), serializeStats(stats));
    await cli(['report'], { cwd: dir });
    const remediated = await cli(['check'], { cwd: dir });
    assert.equal(remediated.code, 0);
    assert.match(remediated.stdout, /^\*\*Spike, remediation in progress/);
  });

  test('exits 2 when the stats file is missing or malformed', async () => {
    const cases = [
      [tempDir(), /cannot read the stats file/],
      [tempDir({ [DEFAULT_STATS]: '{' }), /is not valid JSON/],
    ];
    for (const [dir, pattern] of cases) {
      for (const command of ['report', 'check']) {
        const result = await cli([command, '--root', dir]);
        assert.equal(result.code, 2);
        assert.match(result.stderr, pattern);
      }
    }
  });

  test('the committed stats and report are current', async () => {
    const result = await cli(['check', '--root', REPO_ROOT]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
  });
});

describe('helpers', () => {
  test('formatTally omits a missing line number', () => {
    const text = formatTally(1, {
      findings: 1,
      accepted: 0,
      rejected: 0,
      duplicate: 0,
      unmarked: [{ path: 'a', line: null, url: 'u', excerpt: 'e' }],
    });
    assert.match(text, /- no verdict: a u "e"\n$/);
  });

  test('loadStats treats a missing file as empty only when allowed', () => {
    const file = path.join(tempDir(), 'none.json');
    assert.deepEqual(loadStats(file, { allowMissing: true }), emptyStats());
    assert.throws(() => loadStats(file, { allowMissing: false }), /cannot read the stats file/);
  });
});

describe('isMainModule', () => {
  test('compares the resolved entry point with the module', () => {
    const url = pathToFileURL(CLI).href;
    assert.equal(isMainModule(url, undefined), false);
    assert.equal(isMainModule(url, path.join(os.tmpdir(), 'copilot-audit-does-not-exist.js')), false);
    assert.equal(isMainModule(url, CLI), true);
    assert.equal(isMainModule(url, fileURLToPath(import.meta.url)), false);
  });

  test('runs as a script', async () => {
    const result = await runCommand(process.execPath, [CLI, '--help']);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, USAGE);
  });
});
