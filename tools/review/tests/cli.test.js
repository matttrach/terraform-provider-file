import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_BASE, USAGE, isMainModule, loadConfig, main } from '../cli.js';
import { runCommand } from '../lib/exec.js';
import { fakeGit } from './fixtures.js';

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const tempDirs = [];

function tempDir(files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-cli-')));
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

const CONFIG = JSON.stringify({ rubric: 'RUBRIC.md', base: 'origin/dev', exclude: ['plans/'] });

function repo(config = CONFIG) {
  return tempDir({ 'audit/review.json': config, 'audit/RUBRIC.md': '- the rubric\n' });
}

const GIT = {
  'merge-base origin/dev HEAD': 'abc\n',
  'diff --no-color --no-ext-diff abc': 'diff --git a/x b/x\n',
  'diff --no-color --name-status abc': 'M\tx\n',
  'ls-files --others --exclude-standard': 'plans/p.md\n',
  'ls-files': 'a.go\nplans/p.md\n',
};

/** Runner: git answers from GIT (or `git`), the agent answers with `agent`. */
function runner({ git = GIT, agent = { code: 0, stdout: 'ok\nVERDICT: PASS\n', stderr: '' } } = {}) {
  const fake = fakeGit(git);
  const agentCalls = [];
  const run = async (command, args, options) => {
    if (command === 'git') {
      return fake.run(command, args, options);
    }
    agentCalls.push({ command, args, options });
    options.onStdout(agent.stdout);
    return agent;
  };
  return { run, agentCalls };
}

async function cli(args, { cwd = process.cwd(), env = {}, run } = {}) {
  let stdout = '';
  let stderr = '';
  const code = await main(
    args,
    { cwd, env, stdout: { write: (s) => (stdout += s) }, stderr: { write: (s) => (stderr += s) } },
    { run },
  );
  return { code, stdout, stderr };
}

describe('cli usage', () => {
  test('prints help', async () => {
    assert.deepEqual(await cli(['-h']), { code: 0, stdout: USAGE, stderr: '' });
  });

  test('exits 2 on usage errors', async () => {
    const cases = [
      [['--nope'], /Unknown option/],
      [['--changes'], /expected one command/],
      [['review', '--changes'], /expected one command/],
      [['prompt'], /choose one scope/],
      [['prompt', '--changes', '--codebase'], /choose one scope/],
      [['prompt', '--changes', '--max-diff-bytes', '0'], /must be a positive integer/],
      [['prompt', '--changes', '--max-diff-bytes', 'x'], /must be a positive integer/],
      [['run', '--changes'], /run needs an agent command/],
    ];
    for (const [args, pattern] of cases) {
      const result = await cli(args);
      assert.equal(result.code, 2, args.join(' '));
      assert.match(result.stderr, pattern);
      assert.match(result.stderr, /Usage:/);
      assert.equal(result.stdout, '');
    }
  });
});

describe('cli prompt', () => {
  test('prints a changes prompt using the config base and exclusions', async () => {
    const dir = repo();
    const { run } = runner();
    const result = await cli(['prompt', '--changes', '--max-diff-bytes', '5'], { cwd: dir, run });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /- the rubric/);
    assert.match(result.stdout, /merge base with `origin\/dev`/);
    assert.match(result.stdout, /Do not read these paths[^\n]*\n\n- plans\/\n/);
    assert.doesNotMatch(result.stdout, /New files/);
    assert.match(result.stdout, /```diff\ndiff \n```/);
  });

  test('--base overrides the config', async () => {
    const dir = repo();
    const git = { ...GIT, 'merge-base main HEAD': 'abc\n' };
    const result = await cli(['prompt', '--changes', '--base', 'main', '--root', dir], { run: runner({ git }).run });
    assert.match(result.stdout, /merge base with `main`/);
  });

  test('prints a codebase prompt', async () => {
    const dir = repo();
    const result = await cli(['prompt', '--codebase'], { cwd: dir, run: runner().run });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /These are the 1 tracked files in scope:\n\n- a\.go\n/);
  });

  test('reports when there is nothing to review', async () => {
    const dir = repo();
    const git = {
      ...GIT,
      'diff --no-color --no-ext-diff abc': '',
      'diff --no-color --name-status abc': '',
      'ls-files --others --exclude-standard': '',
    };
    const { run, agentCalls } = runner({ git });
    const result = await cli(['run', '--changes', '--agent', 'claude -p'], { cwd: dir, run });
    assert.deepEqual(result, { code: 0, stdout: 'review: nothing to review against origin/dev\n', stderr: '' });
    assert.equal(agentCalls.length, 0);
  });

  test('exits 2 on config and git errors', async () => {
    const cases = [
      [tempDir(), /cannot read the review config/],
      [repo('{'), /JSON/],
      [repo('[]'), /must be a JSON object/],
      [repo('null'), /must be a JSON object/],
      [repo('{"rubric":""}'), /must name a rubric file/],
      [repo('{"rubric":"RUBRIC.md","base":1}'), /base in the review config .* must be a string/],
      [repo('{"rubric":"RUBRIC.md","exclude":"plans/"}'), /must be a list of path prefixes/],
      [repo('{"rubric":"RUBRIC.md","exclude":[""]}'), /must be a list of path prefixes/],
      [repo('{"rubric":"MISSING.md"}'), /cannot read the rubric/],
      [repo(), /git merge-base origin\/dev HEAD failed/],
    ];
    for (const [dir, pattern] of cases) {
      const result = await cli(['prompt', '--changes'], { cwd: dir, run: runner({ git: {} }).run });
      assert.equal(result.code, 2, pattern.source);
      assert.match(result.stderr, pattern);
    }
  });
});

describe('cli run', () => {
  test('gates on the verdict, streams the report and writes --out', async () => {
    const dir = repo();
    const { run, agentCalls } = runner();
    const result = await cli(['run', '--changes', '--out', 'report.md'], {
      cwd: dir,
      env: { REVIEW_AGENT_CMD: 'claude -p' },
      run,
    });
    assert.deepEqual(result, { code: 0, stdout: 'ok\nVERDICT: PASS\n', stderr: 'review: PASS\n' });
    assert.equal(fs.readFileSync(path.join(dir, 'report.md'), 'utf8'), 'ok\nVERDICT: PASS\n');
    assert.equal(agentCalls[0].command, 'claude');
    assert.equal(agentCalls[0].options.cwd, dir);
    assert.match(agentCalls[0].options.input, /^# Contextless code review/);
  });

  test('--agent overrides REVIEW_AGENT_CMD; FAIL exits 1', async () => {
    const dir = repo();
    const { run, agentCalls } = runner({ agent: { code: 0, stdout: 'VERDICT: FAIL\n', stderr: '' } });
    const result = await cli(['run', '--codebase', '--agent', 'gemini -p review'], {
      cwd: dir,
      env: { REVIEW_AGENT_CMD: 'claude -p' },
      run,
    });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, 'review: FAIL\n');
    assert.deepEqual(agentCalls[0].args, ['-p', 'review']);
  });

  test('exits 2 when the agent fails or gives no verdict', async () => {
    const dir = repo();
    const failed = await cli(['run', '--codebase', '--agent', 'x'], {
      cwd: dir,
      run: runner({ agent: { code: 3, stdout: '', stderr: 'boom\n' } }).run,
    });
    assert.equal(failed.code, 2);
    assert.equal(failed.stderr, 'review: the agent exited 3\nboom\n');

    const silent = await cli(['run', '--codebase', '--agent', 'x'], {
      cwd: dir,
      run: runner({ agent: { code: 0, stdout: 'looks fine\n', stderr: '' } }).run,
    });
    assert.equal(silent.code, 2);
    assert.equal(silent.stderr, 'review: the agent gave no VERDICT line\n');
  });
});

describe('loadConfig', () => {
  test('defaults the base and exclusions', () => {
    const dir = repo('{"rubric":"RUBRIC.md"}');
    assert.deepEqual(loadConfig(dir, 'audit/review.json'), {
      rubric: '- the rubric\n',
      base: DEFAULT_BASE,
      exclude: [],
    });
  });

  test('loads the repository config', () => {
    const config = loadConfig(fileURLToPath(new URL('../../..', import.meta.url)), 'audit/review.json');
    assert.match(config.rubric, /^# Review rubric/);
    assert.ok(config.exclude.includes('plans/'));
  });
});

describe('isMainModule', () => {
  test('compares the resolved entry point with the module', () => {
    const url = pathToFileURL(CLI).href;
    assert.equal(isMainModule(url, undefined), false);
    assert.equal(isMainModule(url, path.join(os.tmpdir(), 'review-does-not-exist.js')), false);
    assert.equal(isMainModule(url, CLI), true);
    assert.equal(isMainModule(url, fileURLToPath(import.meta.url)), false);
  });

  test('runs as a script', async () => {
    const result = await runCommand(process.execPath, [CLI, '--help']);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, USAGE);
  });
});
