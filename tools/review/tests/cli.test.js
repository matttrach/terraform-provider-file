import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_BASE, USAGE, isMainModule, loadConfig, main, realPath } from '../cli.js';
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
  'diff --no-color --no-ext-diff --find-renames abc': 'diff --git a/x b/x\n',
  'diff --no-color --find-renames --name-status abc': 'M\tx\n',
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

  test('uses the configured review methods and lists context paths as rules only', async () => {
    const config = JSON.stringify({
      rubric: 'RUBRIC.md',
      base: 'origin/dev',
      method: { changes: 'DIFF.md', codebase: 'DIR.md' },
      context: ['.gemini/'],
    });
    const dir = tempDir({
      'audit/review.json': config,
      'audit/RUBRIC.md': '- the rubric\n',
      'audit/DIFF.md': '# Review a Code Change\n',
      'audit/DIR.md': '# Review a Directory\n',
    });
    const git = {
      ...GIT,
      'ls-files --others --exclude-standard': '.gemini/x.md\nnew.go\n',
      'ls-files': 'a.go\n.gemini/system.md\n',
    };
    const changes = await cli(['prompt', '--changes'], { cwd: dir, run: runner({ git }).run });
    assert.equal(changes.code, 0, changes.stderr);
    assert.equal(changes.stderr, '');
    assert.match(changes.stdout, /## Review method\n\n# Review a Code Change\n/);
    assert.doesNotMatch(changes.stdout, /The bar:/);
    assert.match(changes.stdout, /Read these paths only for the rules[^\n]*\n\n- \.gemini\/\n/);
    assert.match(changes.stdout, /read them in full:\n\n- new\.go\n/);
    assert.doesNotMatch(changes.stdout, /- \.gemini\/x\.md/);

    const codebase = await cli(['prompt', '--codebase'], { cwd: dir, run: runner({ git }).run });
    assert.match(codebase.stdout, /## Review method\n\n# Review a Directory\n/);
    assert.match(codebase.stdout, /These are the 1 tracked files in scope:\n\n- a\.go\n/);
  });

  test('falls back to the built-in method with a warning when a method file is missing', async () => {
    const dir = repo(JSON.stringify({ rubric: 'RUBRIC.md', base: 'origin/dev', method: { changes: 'NEW.md' } }));
    const result = await cli(['prompt', '--changes'], { cwd: dir, run: runner().run });
    assert.equal(result.code, 0);
    assert.match(
      result.stderr,
      /^review: the changes review method .*NEW\.md does not exist; using the built-in method\n$/,
    );
    assert.match(result.stdout, /## Review method\n\nThe bar:/);

    const codebase = await cli(['prompt', '--codebase'], { cwd: dir, run: runner().run });
    assert.equal(codebase.stderr, '', 'only the method for the chosen scope is reported');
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
      'diff --no-color --no-ext-diff --find-renames abc': '',
      'diff --no-color --find-renames --name-status abc': '',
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
      [
        repo('{"rubric":"RUBRIC.md","context":"x/"}'),
        /context in the review config .* must be a list of path prefixes/,
      ],
      [repo('{"rubric":"RUBRIC.md","method":"m.md"}'), /method in the review config .* must map changes and codebase/],
      [repo('{"rubric":"RUBRIC.md","method":["m.md"]}'), /must map changes and codebase/],
      [repo('{"rubric":"RUBRIC.md","method":{"other":"m.md"}}'), /must map changes and codebase/],
      [repo('{"rubric":"RUBRIC.md","method":{"changes":""}}'), /must map changes and codebase/],
      [repo('{"rubric":"RUBRIC.md","method":{"changes":"."}}'), /cannot read the changes review method/],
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
      env: { REVIEW_AGENT_CMD: 'claude -p', PATH: '/bin', TF_FILE_HMAC_SECRET_KEY: 'secret' },
      run,
    });
    assert.deepEqual(result, { code: 0, stdout: 'ok\nVERDICT: PASS\n', stderr: 'review: PASS\n' });
    assert.equal(fs.readFileSync(path.join(dir, 'report.md'), 'utf8'), 'ok\nVERDICT: PASS\n');
    assert.equal(agentCalls[0].command, 'claude');
    assert.equal(agentCalls[0].options.cwd, dir);
    assert.deepEqual(agentCalls[0].options.env, { PATH: '/bin' });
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
    assert.equal(silent.stderr, 'review: the agent did not end with a VERDICT line\n');
  });
});

describe('loadConfig', () => {
  test('defaults the base and exclusions', () => {
    const dir = repo('{"rubric":"RUBRIC.md"}');
    assert.deepEqual(loadConfig(dir, 'audit/review.json'), {
      rubric: '- the rubric\n',
      method: { changes: null, codebase: null },
      missingMethod: { changes: null, codebase: null },
      base: DEFAULT_BASE,
      exclude: [],
      context: [],
    });
  });

  test('rejects rubric and method files outside the root, symbolic links included', () => {
    const outside = tempDir({ 'secret.md': 'secret\n' });
    const secret = path.join(outside, 'secret.md');
    const outsideRoot = /is outside the repository root/;
    // Each case gets the path from the config directory to the outside directory.
    const cases = [
      [(up) => ({ rubric: `${up}/secret.md` }), /the rubric .*secret\.md /],
      [() => ({ rubric: secret }), /the rubric .*secret\.md /],
      [() => ({ rubric: 'LINK.md' }), /the rubric .*LINK\.md /],
      [() => ({ rubric: '../..' }), /the rubric /],
      [() => ({ rubric: 'RUBRIC.md', method: { changes: 'LINK.md' } }), /the changes review method .*LINK\.md /],
      [(up) => ({ rubric: 'RUBRIC.md', method: { codebase: `${up}/NEW.md` } }), /the codebase review method /],
      // A dangling link to a missing file outside the root, which could be created before the read.
      [() => ({ rubric: 'DANGLING.md' }), /the rubric .*DANGLING\.md /],
      [() => ({ rubric: 'RUBRIC.md', method: { changes: 'DANGLING.md' } }), /the changes review method .*DANGLING/],
      [() => ({ rubric: 'RUBRIC.md', method: { codebase: 'HOP.md' } }), /the codebase review method .*HOP\.md /],
    ];
    for (const [config, pattern] of cases) {
      const dir = tempDir({ 'audit/RUBRIC.md': '- the rubric\n' });
      fs.symlinkSync(secret, path.join(dir, 'audit/LINK.md'));
      fs.symlinkSync(path.join(outside, 'missing.md'), path.join(dir, 'audit/DANGLING.md'));
      // A dangling link to another dangling link, which points outside.
      fs.symlinkSync('DANGLING.md', path.join(dir, 'audit/HOP.md'));
      const json = JSON.stringify(config(path.relative(path.join(dir, 'audit'), outside)));
      fs.writeFileSync(path.join(dir, 'audit/review.json'), json);
      assert.throws(() => loadConfig(dir, 'audit/review.json'), pattern, json);
      assert.throws(() => loadConfig(dir, 'audit/review.json'), outsideRoot, json);
    }
  });

  test('accepts files reached through a symbolic link inside the root', () => {
    const dir = repo(JSON.stringify({ rubric: 'LINK.md', method: { changes: 'docs/NEW.md' } }));
    fs.symlinkSync(path.join(dir, 'audit/RUBRIC.md'), path.join(dir, 'audit/LINK.md'));
    const config = loadConfig(dir, 'audit/review.json');
    assert.equal(config.rubric, '- the rubric\n');
    assert.equal(config.missingMethod.changes, path.join(dir, 'audit/docs/NEW.md'));
  });

  test('accepts a dangling link to a missing file inside the root, which is never read', () => {
    const dir = repo(JSON.stringify({ rubric: 'RUBRIC.md', method: { changes: 'LATER.md' } }));
    fs.symlinkSync('docs/LATER.md', path.join(dir, 'audit/LATER.md'));
    const config = loadConfig(dir, 'audit/review.json');
    assert.equal(config.method.changes, null);
    assert.equal(config.missingMethod.changes, path.join(dir, 'audit/LATER.md'));
  });

  test('loads the repository config', () => {
    const config = loadConfig(fileURLToPath(new URL('../../..', import.meta.url)), 'audit/review.json');
    assert.match(config.rubric, /^# Review rubric/);
    assert.ok(config.exclude.includes('plans/'));
    assert.ok(config.context.includes('.gemini/system.md'));
    // The repository's tools are code, so no context prefix may cover them.
    for (const tool of ['.gemini/tools/review/src/review/scope.py', '.gemini/skills/git/scripts/commit.js']) {
      assert.ok(!config.context.some((prefix) => tool.startsWith(prefix)), tool);
    }
  });
});

describe('realPath', () => {
  test('follows dangling links to where they point', () => {
    const dir = fs.realpathSync(tempDir({ 'a/file.md': 'x' }));
    fs.symlinkSync(path.join(dir, 'b/missing.md'), path.join(dir, 'a/dangling.md'));
    assert.equal(realPath(path.join(dir, 'a/dangling.md')), path.join(dir, 'b/missing.md'));
    assert.equal(realPath(path.join(dir, 'a/file.md/under')), path.join(dir, 'a/file.md/under'));
  });

  test('gives up on a link loop and on a path it cannot inspect', () => {
    const dir = tempDir();
    fs.symlinkSync('two', path.join(dir, 'one'));
    fs.symlinkSync('one', path.join(dir, 'two'));
    assert.throws(() => realPath(path.join(dir, 'one')), /too many levels of symbolic links/);
    assert.throws(() => realPath(path.join(dir, 'x'.repeat(300))), /cannot inspect .*ENAMETOOLONG/);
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
