import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { deepMerge, loadConfig } from '../lib/config.js';
import { compileGoEngine, runGoEngine } from '../lib/go-engine.js';
import { analyzeJs, parseJs } from '../lib/js-ast.js';
import { runRules } from '../lib/runner.js';
import { RULES, selectRules } from '../rules/index.js';
import { directRequires, mentions } from '../rules/architecture-docs.js';
import { evaluateJsFile } from '../rules/no-untested-code.js';
import {
  DEFAULT_OPTIONS,
  approvedCallee,
  checkHelperCopies,
  classifyCall,
  gitSubcommand,
  processCommand,
  remoteProcessLabel,
  resolveImport,
  staticString,
} from '../rules/remote-call-retry.js';
import {
  DEFAULT_OPTIONS as TIMEOUT_OPTIONS,
  networkProcessCall,
  shellWords,
  timeoutStatus,
} from '../rules/remote-call-timeout.js';
import { cliEntryPoint, isEntryCheck, mentionsScript, readSkillDocs, scriptReferences } from '../rules/skill-docs.js';

const tempDirs = [];

function tempDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rulecheck-rules-'));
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

async function runOne(ruleId, files, config = {}) {
  const root = tempDir({ ...files, 'rulecheck.config.json': JSON.stringify(config) });
  const [result] = await runRules({ root, config: loadConfig(root), ruleIds: [ruleId] });
  return result;
}

const call = (code) => parseJs(code, 'a.js').body[0].expression;

describe('rule registry', () => {
  test('every rule exposes the rule interface', () => {
    for (const rule of RULES) {
      assert.match(rule.id, /^[a-z0-9-]+$/);
      assert.equal(typeof rule.description, 'string');
      assert.ok(rule.languages.length > 0);
      assert.equal(typeof rule.check, 'function');
    }
  });

  test('selectRules returns all rules or the requested ones', () => {
    assert.deepEqual(
      selectRules().map((r) => r.id),
      RULES.map((r) => r.id),
    );
    assert.deepEqual(
      selectRules(['remote-call-retry']).map((r) => r.id),
      ['remote-call-retry'],
    );
    assert.throws(() => selectRules(['nope']), /unknown rule "nope"/);
  });
});

describe('runner', () => {
  test('rejects configuration for unknown rules', async () => {
    const root = tempDir();
    const config = deepMerge(loadConfig(root), { rules: { typo: {} } });
    await assert.rejects(runRules({ root, config }), /unknown rule "typo"/);
  });

  test('reports a throwing rule as an error result', async () => {
    const result = await runOne('catch-binding', { 'bad.js': 'let = ;' });
    assert.equal(result.status, 'error');
    assert.match(result.error, /bad\.js: cannot parse JavaScript/);
    assert.deepEqual(result.findings, []);
  });
});

describe('test-size', () => {
  test('is clean when there are no Go test files', async () => {
    const result = await runOne('test-size', { 'a.go': 'package a\n' });
    assert.equal(result.status, 'clean');
  });

  test('a configured scope replaces the rule default scope', async () => {
    const files = { 'a_test.go': 'package a\n\nimport "os/exec"\n\nvar _ = exec.Command\n' };
    const scoped = await runOne('test-size', files, {
      rules: { 'test-size': { scope: { go: { include: ['x/**'] } } } },
    });
    assert.equal(scoped.status, 'clean');
    const unscoped = await runOne('test-size', files);
    assert.deepEqual(
      unscoped.findings.map((f) => f.detail),
      ['import:os/exec'],
    );
  });

  test('reports unparsable test files as an error', async () => {
    const result = await runOne('test-size', { 'a_test.go': 'package a\n\nfunc {\n' });
    assert.equal(result.status, 'error');
    assert.match(result.error, /parsing a_test\.go/);
  });
});

describe('remote-call-retry classification', () => {
  const options = DEFAULT_OPTIONS.js;
  const cases = [
    ['fetch(u)', 'fetch'],
    ['globalThis.fetch(u)', 'fetch'],
    ['api.fetch(u)', null],
    ['octokit.rest.pulls.get({})', 'octokit.rest.pulls.get'],
    ['this.octokit.rest.pulls.get({})', 'this.octokit.rest.pulls.get'],
    ['rest.pulls.get({})', null],
    ['octokit.request("GET /")', 'octokit.request'],
    ['octokit.paginate.iterator(x)', 'octokit.paginate.iterator'],
    ['octokit.graphql.paginate(q)', 'octokit.graphql.paginate'],
    ['octokit.request.defaults(x)', null],
    ['git.push()', 'git.push'],
    ['this.git.fetch()', 'this.git.fetch'],
    ['git.status()', null],
    ['getClient().rest.pulls.list()', '<expr>.rest.pulls.list'],
    ['execFileSync("gh", ["pr", "view"])', 'execFileSync: gh pr view'],
    ['execFileSync("gh", ["auth", "token"])', null],
    ['execFileSync("/usr/bin/git", ["-C", "dir", "push"])', 'execFileSync: git push'],
    ['execFileSync("git", ["-C", dir, "push"])', 'execFileSync: git push'],
    ['execFileSync("git", ["--git-dir", dir, "push"])', 'execFileSync: git push'],
    ['execFileSync("git", ["--work-tree", "w", "--namespace", "n", "fetch"])', 'execFileSync: git fetch'],
    ['execFileSync("git", ["--git-dir=d", "-P", "--literal-pathspecs", "pull"])', 'execFileSync: git pull'],
    ['execFileSync("git", ["--frobnicate", "x", "push"])', 'execFileSync: git push'],
    ['execFileSync("git", ["--frobnicate", "push"])', 'execFileSync: git push'],
    ['execFileSync("git", [opt, "push"])', 'execFileSync: git push'],
    ['execFileSync("git", ["--version", "push"])', null],
    ['execFileSync("git", ["-C", dir, "status"])', null],
    ['execFileSync("git", ["--frobnicate", "x", "status"])', null],
    ['execFileSync("git", [...base, "push"])', null],
    ['execFileSync("git", ["status"])', null],
    ['execFileSync(cmd, [])', null],
    ['execSync("git fetch origin")', 'execSync: git fetch'],
    ['execSync(`git --git-dir ${dir} push`)', 'execSync: git push'],
    ['execSync(`git --git-dir=${dir} push`)', 'execSync: git push'],
    ['execSync(`gh api ${path}`)', 'execSync: gh api'],
    ['execSync(`gh ${sub} view`)', 'execSync: gh'],
    ['execSync(`${tool} run`)', null],
    ['exec("ls -la")', null],
    ['(() => 1)()', null],
    ['a[b]()', null],
    ['fetch.call(globalThis, u)', 'fetch'],
    ['fetch.apply(null, [u])', 'fetch'],
    ['fetch.bind(globalThis)', 'fetch'],
    ['fetch.call.call(fetch, null, u)', 'fetch'],
    ['octokit.graphql.call(octokit, q)', 'octokit.graphql'],
    ['octokit.rest.pulls.get.apply(null, args)', 'octokit.rest.pulls.get'],
    ['execFileSync.call(null, "git", ["push"])', 'execFileSync: git push'],
    ['execFileSync.apply(null, ["git", ["push"]])', 'execFileSync: git push'],
    ['execFileSync.apply(null, args)', null],
    ['execFileSync.call(null, "git", ["status"])', null],
    ['api.fetch.call(api, u)', null],
    ['handler.call(this, u)', null],
  ];
  for (const [code, expected] of cases) {
    test(code, () => {
      assert.equal(classifyCall(call(code), options), expected);
    });
  }

  test('helpers handle partial information', () => {
    assert.equal(staticString(undefined), null);
    assert.deepEqual(staticString(call('`a${b}c`')), { text: 'a', complete: false });
    assert.deepEqual(processCommand(call('execFile("gh", ["pr", x, "y", `${z}`, ...r, "w"])'), 'execFile'), {
      program: 'gh',
      args: ['pr', null, 'y', null],
    });
    assert.deepEqual(processCommand(call('execFile("gh", [, "x"])'), 'execFile'), { program: 'gh', args: [null, 'x'] });
    assert.deepEqual(processCommand(call('spawn("gh")'), 'spawn'), { program: 'gh', args: [] });
    assert.equal(processCommand(call('exec(" ")'), 'exec'), null);
    assert.equal(processCommand(call('exec(`${tool} push`)'), 'exec'), null);
    assert.deepEqual(processCommand(call('exec(`gh pr ${n}`)'), 'exec'), { program: 'gh', args: ['pr', null] });
    assert.deepEqual(processCommand(call('exec(`gh pr${n} x`)'), 'exec'), { program: 'gh', args: [null, 'x'] });
    assert.deepEqual(gitSubcommand(['-c', 'k=v', '--no-pager']), []);
    assert.deepEqual(gitSubcommand(['--no-pager', 'clone']), ['clone']);
    assert.deepEqual(gitSubcommand(['--unknown', null, 'push']), ['push']);
    assert.deepEqual(gitSubcommand(['--unknown']), []);
    assert.deepEqual(gitSubcommand(['-c', null, null]), []);
    assert.equal(remoteProcessLabel({ program: 'curl', args: [] }, DEFAULT_OPTIONS.js), null);
    assert.equal(remoteProcessLabel({ program: 'gh', args: ['--version'] }, DEFAULT_OPTIONS.js), null);
    assert.equal(remoteProcessLabel({ program: 'gh', args: ['pr', null] }, DEFAULT_OPTIONS.js), 'gh pr');
  });
});

describe('remote-call-retry helper copies', () => {
  test('reports missing and drifted copies', () => {
    const root = tempDir({ 'src.js': 'a', 'same.js': 'a', 'drift.js': 'b' });
    const findings = checkHelperCopies(root, {
      helperSource: 'src.js',
      helperCopies: ['same.js', 'drift.js', 'missing.js'],
    });
    assert.deepEqual(
      findings.map((f) => `${f.file}:${f.detail}`),
      ['drift.js:helper-copy-drifted', 'missing.js:helper-copy-missing'],
    );
  });

  test('is a no-op without a helper source and an error when the source is missing', () => {
    assert.deepEqual(checkHelperCopies(tempDir(), { helperSource: null, helperCopies: ['x'] }), []);
    assert.throws(() => checkHelperCopies(tempDir(), { helperSource: 'gone.js', helperCopies: [] }), /does not exist/);
  });

  test('requires Go approved helpers when Go files are in scope', async () => {
    const result = await runOne('remote-call-retry', { 'go.mod': 'module x\n', 'a.go': 'package a\n' });
    assert.equal(result.status, 'error');
    assert.match(result.error, /approvedHelpers is empty/);
  });

  test('surfaces Go package load errors', async () => {
    const result = await runOne(
      'remote-call-retry',
      { 'go.mod': 'module example.com/x\n\ngo 1.26\n', 'a.go': 'package a\n\nfunc broken( {\n' },
      { rules: { 'remote-call-retry': { go: { approvedHelpers: ['example.com/x.Do'] } } } },
    );
    assert.equal(result.status, 'error');
    assert.match(result.error, /packages failed to load|loading packages/);
  });
});

describe('remote-call-retry helper binding', () => {
  test('without a helper source, any callee with an approved name counts and nothing is a shadow', async () => {
    const result = await runOne('remote-call-retry', {
      'a.js': [
        'function withRetry(fn) { return fn(); }',
        'export const a = (u) => withRetry(() => fetch(u));',
        'export const b = (api, u) => api.withRetry(() => fetch(u));',
        'export const c = () => new Worker(fetch);',
        '',
      ].join('\n'),
    });
    assert.deepEqual(
      result.findings.map((f) => `${f.line}:${f.message}`),
      ['4:remote function `fetch` is used as a value; call it directly inside an approved retry helper (withRetry)'],
    );
  });

  test('resolves relative imports and ignores package imports', () => {
    assert.equal(resolveImport('a/b/c.js', '../lib/with-retry.js'), 'a/lib/with-retry.js');
    assert.equal(resolveImport('c.js', './lib/x.js'), 'lib/x.js');
    assert.equal(resolveImport('c.js', 'retry-lib'), null);
  });

  test('binds only approved names imported from the helper files', () => {
    const options = { ...DEFAULT_OPTIONS.js, helperSource: 'lib/with-retry.js', helperCopies: ['copy/with-retry.js'] };
    const nodes = analyzeJs(
      "import { withRetry as r } from '../copy/with-retry.js';\nimport { other } from '../lib/with-retry.js';\n",
      'src/a.js',
    ).nodes;
    const approved = approvedCallee('src/a.js', nodes, options);
    assert.equal(approved(call('r()').callee), true);
    assert.equal(approved(call('other()').callee), false);
    assert.equal(approved(call('withRetry()').callee), false);
    assert.equal(approved(call('x.r()').callee), false);
    assert.equal(approvedCallee('copy/with-retry.js', [], options)(call('withRetry()').callee), true);
  });
});

describe('remote-call-timeout', () => {
  const options = TIMEOUT_OPTIONS.js;
  const network = (code) => networkProcessCall(call(code), options);
  const status = (code) => timeoutStatus(call(code).arguments);
  const networkStatus = (code) => {
    const found = network(code);
    return timeoutStatus(found.args, found.shellStyle);
  };

  test('recognizes network child processes the way remote-call-retry does', () => {
    assert.equal(network("execFileSync('gh', ['pr', 'view'])").label, 'execFileSync: gh pr view');
    assert.equal(network("exec('git fetch origin')").label, 'exec: git fetch');
    assert.equal(network("execFileSync('git', ['status'])"), null);
    assert.equal(network("execFileSync('gh', ['auth', 'token'])"), null);
    assert.equal(network('execFileSync(cmd, args)'), null);
    assert.equal(network("run('gh', ['pr', 'view'])"), null);
    assert.equal(network("(() => execFileSync)()('gh', ['pr', 'view'])"), null);
    assert.equal(network("cp['execFileSync']('gh', ['pr', 'view'])"), null);
  });

  test('unwraps .call, .apply and .bind to the forwarded arguments', () => {
    const viaCall = network("cp.execFile.call(null, 'gh', ['api', 'user'], { timeout: 1 })");
    assert.equal(viaCall.label, 'execFile: gh api user');
    assert.equal(viaCall.callee.type, 'MemberExpression');
    assert.equal(viaCall.args.length, 3);
    assert.equal(network("execFile.apply(null, ['git', ['push']])").label, 'execFile: git push');
    assert.equal(network("execFile.bind(null, 'git', ['pull'])").label, 'execFile: git pull');
    assert.equal(network('execFile.apply(null, args)'), null);
    assert.equal(network("other.call(null, 'gh', ['pr', 'view'])"), null);
  });

  test('passes only a visible timeout key in an options object literal', () => {
    assert.equal(status("f('git', ['push'], { timeout: 1000 })"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout: ms })"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout })"), 'ok');
    assert.equal(status("f('git', ['push'], { ['timeout']: 1000 })"), 'ok');
    assert.equal(status("f('git', ['push'], { ...base, timeout: 1000 }, done)"), 'ok');
    assert.equal(status("f('git fetch', { timeout: 1000 }, () => {})"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout: limits.git })"), 'ok');
    assert.equal(status("f('git', ['push'])"), 'missing');
    assert.equal(status('f({ timeout: 1000 })'), 'missing');
    assert.equal(status("f('git', ['push'], options)"), 'missing');
    assert.equal(status("f('git', ['push'], ...rest)"), 'missing');
    assert.equal(status("f('git', ['push'], { ...base })"), 'missing');
    assert.equal(status("f('git', ['push'], { [key]: 1000 })"), 'missing');
    assert.equal(timeoutStatus([call("'git'"), null]), 'missing');
  });

  test('reports a timeout value that turns the timeout off', () => {
    const disabled = ['0', '-0', '+0', '0x0', 'null', 'undefined', 'void 0', 'Infinity', '-Infinity', '1e309', 'NaN'];
    for (const value of disabled) {
      assert.equal(status(`f('git', ['push'], { timeout: ${value} })`), 'disabled', value);
    }
    for (const value of ['1000', '+1000', '-(-1000)', '-ms', "'1000'", 'ms || 0']) {
      assert.equal(status(`f('git', ['push'], { timeout: ${value} })`), 'ok', value);
    }
    assert.equal(status("f('git', ['push'], { timeout: 1000, timeout: 0 })"), 'disabled');
    assert.equal(status("f('git', ['push'], { timeout: 0, ...base, timeout: 1000 })"), 'ok');
  });

  test('reports a spread after the timeout, which may override it', () => {
    assert.equal(status("f('git', ['push'], { timeout: 1000, ...base })"), 'overridden');
    assert.equal(status("f('git', ['push'], { timeout: 0, ...base })"), 'overridden');
    assert.equal(status("f('git', ['push'], { ...a, timeout: 1000, ...b, timeout: 2000 })"), 'ok');
    assert.equal(status("f('git', ['push'], { ...a, ...b })"), 'missing');
  });

  test('reports a computed key after the timeout, which may override it', () => {
    assert.equal(status("f('git', ['push'], { timeout: 1000, [key]: 0 })"), 'overridden');
    assert.equal(status("f('git', ['push'], { timeout: 1000, [`timeout`]: 0 })"), 'overridden');
    assert.equal(status("f('git', ['push'], { [key]: 0, timeout: 1000 })"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout: 1000, ['env']: env, env, '[computed]': 1 })"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout: 1000, ['timeout']: 0 })"), 'disabled');
  });

  test('reads the timeout only from the options position', () => {
    // Options are the second argument when it is an object literal, otherwise the third.
    assert.equal(status("f('git fetch', { timeout: 1000 })"), 'ok');
    assert.equal(status("f('gh', args, { timeout: 1000 })"), 'ok');
    assert.equal(status("f('gh', null, { timeout: 1000 })"), 'ok');
    assert.equal(status("f('git fetch', { env }, { timeout: 1000 })"), 'missing');
    assert.equal(status("f('git', ['fetch'], { env }, { timeout: 1000 })"), 'missing');
    // A literal after a callback is not read as options by child_process.
    assert.equal(status("f('git', ['fetch'], () => {}, { timeout: 1000 })"), 'missing');
    // A spread argument hides where the options are.
    assert.equal(status("f('git', ...rest, { timeout: 1000 })"), 'missing');
    assert.equal(status("f('git', ['fetch'], ...rest, { timeout: 1000 })"), 'missing');
    assert.equal(status("f('git')"), 'missing');
  });

  test('reads shell-style options only from the second argument', () => {
    // exec, execSync and execAsync take (command, options, callback): the third argument is the callback.
    assert.equal(networkStatus("exec('git fetch', { timeout: 1000 }, done)"), 'ok');
    assert.equal(networkStatus("exec('git fetch', done, { timeout: 1000 })"), 'missing');
    assert.equal(networkStatus("execSync('git fetch', options, { timeout: 1000 })"), 'missing');
    assert.equal(networkStatus('execAsync(`git fetch ${remote}`, options, { timeout: 1000 })'), 'missing');
    assert.equal(networkStatus("exec('gh', () => {}, { timeout: 1000 })"), 'missing');
    assert.equal(networkStatus("exec('gh', function done() {}, { timeout: 1000 })"), 'missing');
    assert.equal(networkStatus("execAsync('git fetch', ...rest)"), 'missing');
    assert.equal(networkStatus("execFile('gh', args, { timeout: 1000 })"), 'ok');
    assert.equal(networkStatus("execFileSync('gh', args, { timeout: 1000 })"), 'ok');
    assert.equal(networkStatus("spawn('gh', args, { timeout: 1000 })"), 'ok');
  });

  test('reads an exec call with a bare program as an injected execFile', () => {
    // A parameter named `exec` often holds execFile (`exec = execFileSync`), called as exec(file, args, options).
    assert.equal(networkStatus("exec('gh', ['api', ...args], { timeout: 1000 })"), 'ok');
    assert.equal(networkStatus("exec('gh', args, { env, timeout: 1000 })"), 'ok');
    assert.equal(networkStatus("exec('gh', args)"), 'missing');
    assert.equal(network("exec('gh', args)").shellStyle, false);
    assert.equal(network("exec('git fetch')").shellStyle, true);
    // Its argument list is read as execFile reads it.
    assert.equal(network("exec('git', ['fetch', 'origin'])").label, 'exec: git fetch');
    assert.equal(networkStatus("exec('git', ['fetch', 'origin'])"), 'missing');
    assert.equal(network("exec('git', ['status'])"), null);
    assert.equal(network('exec(command, args)'), null);
  });

  test('reads no options after a callback in the second position', () => {
    assert.equal(status("f('gh', () => {}, { timeout: 1000 })"), 'missing');
    assert.equal(status("f('gh', function done() {}, { timeout: 1000 })"), 'missing');
    // A variable there is taken to be the argument list, as in exec('gh', args, options).
    assert.equal(status("f('gh', args, { timeout: 1000 })"), 'ok');
  });

  test('removes shell quotes from an exec command line', () => {
    assert.deepEqual(shellWords(`git 'fetch' "origin"`), ['git', 'fetch', 'origin']);
    assert.deepEqual(shellWords(`  gh  "pr list"  f'et'"ch"  ''  `), ['gh', 'pr list', 'fetch', '']);
    assert.deepEqual(shellWords('   '), []);
    assert.equal(network(`exec("git 'fetch' origin")`).label, 'exec: git fetch');
    assert.equal(networkStatus(`exec("git 'fetch' origin")`), 'missing');
    assert.equal(networkStatus(`execSync('"git" "push"', { timeout: 1000 })`), 'ok');
    assert.equal(network(`exec('gh "auth" token')`), null);
    // A quoted string with spaces is one word: the program is named `git fetch`, not git.
    assert.equal(network(`exec("'git fetch'")`), null);
    assert.equal(network(`exec("'' fetch")`), null);
    // A quoted substitution is still unknown.
    assert.equal(network('exec(`git "${sub}"`)'), null);
    // remote-call-retry still splits at whitespace only, so its findings do not change.
    assert.deepEqual(processCommand(call(`exec("git 'fetch'")`), 'exec'), { program: 'git', args: ["'fetch'"] });
  });

  test('reports a timeout getter, setter or method, which cannot be read', () => {
    assert.equal(status("f('git', ['push'], { get timeout() { return 1000; } })"), 'unreadable');
    assert.equal(status("f('git', ['push'], { set timeout(value) {} })"), 'unreadable');
    assert.equal(status("f('git', ['push'], { timeout() { return 1000; } })"), 'unreadable');
    assert.equal(status("f('git', ['push'], { get timeout() { return 1000; }, timeout: 1000 })"), 'ok');
    assert.equal(status("f('git', ['push'], { timeout: 1000, get env() { return {}; } })"), 'ok');
  });

  test('skips configured timeout wrappers and reports the rest', async () => {
    const result = await runOne(
      'remote-call-timeout',
      {
        'a.js': [
          "export const a = (sys, args) => sys.execFileAsync('gh', args);",
          "export const b = (sys, args) => sys.execFile('gh', args);",
          "export const c = () => execFileSync('git', ['fetch'], { timeout: 0 });",
          "export const d = () => execFileSync('git', ['fetch'], { timeout: 1 });",
          "export const e = (base) => execFileSync('git', ['fetch'], { timeout: 1, ...base });",
          "export const f = () => exec('git fetch', { get timeout() { return 1; } });",
          "export const g = (done) => exec('git fetch', done, { timeout: 1 });",
          "export const h = (exec, args) => exec('gh', args, { timeout: 1 });",
          "export const i = (exec) => exec('git', ['push']);",
          '',
        ].join('\n'),
      },
      { rules: { 'remote-call-timeout': { js: { timeoutWrappers: ['sys.execFileAsync'] } } } },
    );
    assert.deepEqual(
      result.findings.map((f) => `${f.line}:${f.symbol}:${f.message}`),
      [
        '2:b:child process `execFile: gh` has no `timeout`; pass one in an options object literal at the call',
        '3:c:child process `execFileSync: git fetch` turns its timeout off; pass a finite `timeout` in milliseconds',
        '5:e:child process `execFileSync: git fetch` has a spread or computed key after its `timeout` that may override it; put `timeout` last',
        '6:f:child process `exec: git fetch` sets `timeout` with a getter, setter or method, which cannot be checked; use a plain `timeout` property',
        '7:g:child process `exec: git fetch` has no `timeout`; pass one in an options object literal at the call',
        '9:i:child process `exec: git push` has no `timeout`; pass one in an options object literal at the call',
      ],
    );
  });

  test('does not see the subcommand of a git call whose arguments are not an array literal', () => {
    assert.equal(network("execFileAsync('git', args)"), null);
    assert.equal(network("execFileAsync('git', ['fetch', ...rest])").label, 'execFileAsync: git fetch');
  });
});

describe('no-untested-code', () => {
  const jsConfig = {
    rules: { 'no-untested-code': { exclude: ['**/*.spec.js'], js: { testFiles: ['**/*.spec.js'] } } },
  };

  test('is clean when there is nothing in scope', async () => {
    const result = await runOne('no-untested-code', { 'README.md': '' });
    assert.equal(result.status, 'clean');
  });

  test('refuses coverage from a failing JS suite', async () => {
    const result = await runOne(
      'no-untested-code',
      {
        'package.json': '{"type":"module"}',
        'a.js': 'export const a = 1;\n',
        'a.spec.js': 'import { test } from "node:test";\ntest("x", () => { throw new Error("nope"); });\n',
      },
      jsConfig,
    );
    assert.equal(result.status, 'error');
    assert.match(result.error, /JS tests failed/);
  });

  test('requires go.mod for Go files', async () => {
    const result = await runOne('no-untested-code', { 'a.go': 'package a\n' });
    assert.equal(result.status, 'error');
    assert.match(result.error, /no go\.mod/);
  });

  test('refuses coverage from a failing Go suite', async () => {
    const result = await runOne('no-untested-code', {
      'go.mod': 'module example.com/x\n\ngo 1.26\n',
      'a.go': 'package a\n\n// A is covered.\nfunc A() int { return 1 }\n',
      'a_test.go': 'package a\n\nimport "testing"\n\nfunc TestA(t *testing.T) { t.Fatal("nope") }\n',
    });
    assert.equal(result.status, 'error');
    assert.match(result.error, /Go tests failed/);
  });
});

describe('go engine', () => {
  test('reports engine failures', async () => {
    await assert.rejects(runGoEngine('no-such-command', {}), /Go engine "no-such-command" failed/);
  });

  test('reports build failures', async () => {
    const dir = tempDir();
    await assert.rejects(compileGoEngine(dir, path.join(dir, 'bin')), /building the Go engine failed/);
  });
});

describe('no-untested-code JS evaluation', () => {
  test('lists every unexecuted line once, in order', () => {
    const source = 'function f(a) {\n  if (a) {\n    b();\n    c();\n  }\n}\n';
    const analysis = analyzeJs(source, 'a.js');
    const fn = analysis.nodes.find((n) => n.type === 'FunctionDeclaration');
    const ifStmt = analysis.nodes.find((n) => n.type === 'IfStatement');
    const ranges = [
      { startOffset: 0, endOffset: source.length, count: 1 },
      { startOffset: ifStmt.consequent.start, endOffset: ifStmt.consequent.end, count: 0 },
    ];
    assert.ok(fn);
    const [finding] = evaluateJsFile('a.js', analysis, [ranges]);
    assert.equal(finding.symbol, 'f');
    assert.equal(finding.message, '2 statement(s) never executed (line(s) 3, 4) by any test');
  });
});

describe('architecture-docs', () => {
  test('mentions matches whole paths, with an optional trailing slash', () => {
    assert.ok(mentions('see `internal/provider/`.', 'internal/provider'));
    assert.ok(mentions('internal/provider', 'internal/provider'));
    assert.ok(mentions('It lives in internal/provider.', 'internal/provider'));
    assert.ok(!mentions('see internal/provider/file_local', 'internal/provider'));
    assert.ok(!mentions('see my-internal/provider', 'internal/provider'));
    assert.ok(!mentions('example.com/a.b', 'example.com/a'));
    assert.ok(mentions('uses (example.com/a+b)', 'example.com/a+b'));
  });

  test('directRequires reads single-line and block requirements and skips indirect ones', () => {
    const goMod = [
      'module m',
      '',
      'require a.example/x v1.0.0',
      'require (',
      '\t// a comment line',
      '\tb.example/y v1.0.0',
      '\tc.example/z v1.0.0 // indirect',
      ')',
      'replace a.example/x => ../x',
    ].join('\n');
    assert.deepEqual(directRequires(goMod), [
      { module: 'a.example/x', line: 3 },
      { module: 'b.example/y', line: 6 },
    ]);
  });

  test('works without a go.mod and reports a package even without a package clause', async () => {
    const result = await runOne('architecture-docs', { 'internal/a/a.go': '// no package clause\n' });
    assert.deepEqual(
      result.findings.map((f) => [f.file, f.line, f.symbol, f.detail]),
      [['internal/a/a.go', 1, 'internal/a', 'package']],
    );
  });

  test('honors a custom docs location and ignored packages', async () => {
    const result = await runOne(
      'architecture-docs',
      { 'docs/arch.md': 'internal/a', 'internal/a/a.go': 'package a\n', 'cmd/b/b.go': 'package main\n' },
      { rules: { 'architecture-docs': { docs: ['docs/*.md'], ignorePackages: ['cmd/b'] } } },
    );
    assert.equal(result.status, 'clean');
  });
});

describe('skill-docs', () => {
  const expr = (code) => parseJs(code, 'a.mjs').body[0].expression;
  const program = (code) => parseJs(code, 'a.mjs');

  test('mentionsScript matches whole file names only', () => {
    assert.ok(mentionsScript('run `node ./scripts/fetch.js`', 'fetch.js'));
    assert.ok(mentionsScript('fetch.js', 'fetch.js'));
    assert.ok(mentionsScript('See fetch.js.', 'fetch.js'));
    assert.ok(!mentionsScript('prefetch.js and my-fetch.js and x.fetch.js', 'fetch.js'));
    assert.ok(!mentionsScript('fetch.jsx and fetch.js-old', 'fetch.js'));
    assert.ok(!mentionsScript('fetch.js.md and fetch.js.bak', 'fetch.js'));
    assert.ok(mentionsScript('Run fetch.js... then stop.', 'fetch.js'));
    assert.ok(!mentionsScript('fetchXjs', 'fetch.js'));
  });

  test('scriptReferences finds local and skill-qualified script paths, first mention only', () => {
    const docs = [
      'node ./scripts/a.js and scripts/b.js',
      'again ./scripts/a.js; `node .gemini/skills/git/scripts/push.js`',
      'mirror: .agents/skills/git/scripts/push.js, other: skills/ci/scripts/a.js',
      'not skill scripts: .github/workflows/scripts/c.js, x/scripts/d.js, ../scripts/e.js, scripts/lib/f.js',
      'not js: scripts/g.json, scripts/<name>.js, scripts/h.js.md, ./scripts/b.js.bak',
    ].join('\n');
    assert.deepEqual(scriptReferences(docs), [
      { skill: null, name: 'a.js', line: 1 },
      { skill: null, name: 'b.js', line: 1 },
      { skill: 'git', name: 'push.js', line: 2 },
      { skill: 'ci', name: 'a.js', line: 3 },
    ]);
  });

  test('isEntryCheck recognizes main-module checks', () => {
    assert.ok(isEntryCheck(expr('isMainModule(import.meta.url)')));
    assert.ok(isEntryCheck(expr('utils.isMainModule(import.meta.url)')));
    assert.ok(isEntryCheck(expr('import.meta.main')));
    assert.ok(isEntryCheck(expr('import.meta.url === pathToFileURL(process.argv[1]).href')));
    assert.ok(isEntryCheck(expr('process.argv[1] == fileURLToPath(import.meta.url)')));
    assert.ok(isEntryCheck(expr('ready && import.meta.url === `file://${process.argv[1]}`')));
    assert.ok(!isEntryCheck(expr('import.meta.url && process.argv.length > 1')));
    assert.ok(!isEntryCheck(expr('import.meta.url !== pathToFileURL(process.argv[1]).href')));
    assert.ok(!isEntryCheck(expr('import.meta.url === process.env.ENTRY')));
    assert.ok(!isEntryCheck(expr('process.argv[1] === "x"')));
    assert.ok(!isEntryCheck(expr('import.meta.url')));
    assert.ok(!isEntryCheck(expr('process.argv.includes("--x")')));
    assert.ok(!isEntryCheck(expr('getCheck()(import.meta.dirname)')));
    assert.ok(!isEntryCheck(expr('notMainModule(import.meta.url)')));
  });

  test('isEntryCheck requires positive polarity', () => {
    assert.ok(isEntryCheck(expr('!!import.meta.main')));
    assert.ok(isEntryCheck(expr('!(import.meta.url !== process.argv[1])')));
    assert.ok(isEntryCheck(expr('!(ready || !isMainModule(import.meta.url))')));
    assert.ok(isEntryCheck(expr('force ?? import.meta.main')));
    assert.ok(!isEntryCheck(expr('!(import.meta.url === process.argv[1])')));
    assert.ok(!isEntryCheck(expr('!isMainModule(import.meta.url)')));
    assert.ok(!isEntryCheck(expr('!import.meta.main')));
    assert.ok(!isEntryCheck(expr('ready && !import.meta.main')));
    assert.ok(!isEntryCheck(expr('!(ready && import.meta.main)')));
    assert.ok(!isEntryCheck(expr('typeof import.meta.main')));
    assert.ok(!isEntryCheck(expr('Boolean(import.meta.main)')));
  });

  test('cliEntryPoint skips imported modules and entry blocks that only print help', () => {
    assert.equal(cliEntryPoint(program('export const x = 1;')), null);
    assert.equal(cliEntryPoint(program('if (ready) { main(); }')), null);
    assert.equal(cliEntryPoint(program('if (isMainModule(import.meta.url)) { printHelp(); }')), null);
    assert.equal(cliEntryPoint(program('if (isMainModule(import.meta.url)) printHelp();')), null);
    assert.equal(cliEntryPoint(program('if (import.meta.main) {}')), null);
    for (const body of ['main();', '{ main(); }', '{ printHelp(); main(); }', '{ const x = 1; }', '{ x; }']) {
      const entry = cliEntryPoint(program(`const a = 1;\nif (isMainModule(import.meta.url)) ${body}`));
      assert.equal(entry?.loc.start.line, 2, body);
    }
  });

  test('readSkillDocs reads SKILL.md and the references files it links to', () => {
    const root = tempDir({
      's/SKILL.md': [
        '[a](references/a.md) [again](./references/a.md) [gone](references/gone.md)',
        '[escape](references/../SKILL.md) [other skill](t/references/b.md) [b](references/sub/b.md)',
        'Prose: references/c.md, `./references/c.md` and [c] references/c.md are not links.',
        '[d]( <references/d.md#usage> "Title") [x.md](references/x.md.md)',
        '  [e]: ./references/e.md "E"',
        '    [c]: references/c.md',
      ].join('\n'),
      's/references/a.md': 'A',
      's/references/sub/b.md': 'B',
      's/references/c.md': 'unlinked',
      's/references/d.md': 'D',
      's/references/e.md': 'E',
      's/references/x.md': 'not the link target',
      't/references/b.md': 'other',
    });
    assert.deepEqual(
      readSkillDocs(root, 's').map((d) => [d.file, d.text]),
      [
        ['s/SKILL.md', fs.readFileSync(path.join(root, 's/SKILL.md'), 'utf8')],
        ['s/references/a.md', 'A'],
        ['s/references/sub/b.md', 'B'],
        ['s/references/d.md', 'D'],
        ['s/references/e.md', 'E'],
      ],
    );
    assert.deepEqual(readSkillDocs(root, 'missing'), []);
  });

  test('readSkillDocs ignores links inside fenced code blocks', () => {
    const root = tempDir({
      's/SKILL.md': [
        '[a](references/a.md)',
        '```md',
        '[b](references/b.md)',
        '~~~',
        '``',
        '```` not a closing fence',
        '````',
        '[c](references/c.md)',
        '``` [d](references/d.md) `not a fence`',
        '~~~ `info`',
        '[e](references/e.md)',
        '```',
      ].join('\n'),
      's/references/a.md': 'A',
      's/references/b.md': 'B',
      's/references/c.md': 'C',
      's/references/d.md': 'D',
      's/references/e.md': 'E',
    });
    assert.deepEqual(
      readSkillDocs(root, 's').map((d) => d.file),
      ['s/SKILL.md', 's/references/a.md', 's/references/c.md', 's/references/d.md'],
    );
  });

  test('uses .gemini/skills by default and reports undocumented scripts and missing ones', async () => {
    const result = await runOne('skill-docs', {
      '.gemini/skills/a/SKILL.md': 'Use `scripts/gone.js`.\n',
      '.gemini/skills/a/scripts/tool.js': 'if (import.meta.main) main();\n',
      '.gemini/skills/a/scripts/tool.test.js': 'if (import.meta.main) main();\n',
      'skills/b/scripts/tool.js': 'if (import.meta.main) main();\n',
    });
    assert.deepEqual(
      result.findings.map((f) => [f.file, f.line, f.symbol, f.detail]),
      [
        ['.gemini/skills/a/SKILL.md', 1, '.gemini/skills/a/scripts/gone.js', 'missing-script'],
        ['.gemini/skills/a/scripts/tool.js', 1, '.gemini/skills/a/scripts/tool.js', 'undocumented'],
      ],
    );
    assert.match(result.findings[1].message, /tool\.js is not named in \.gemini\/skills\/a\/SKILL\.md/);
  });

  test('accepts a skills root with a trailing slash and a missing skills root', async () => {
    const files = {
      'skills/a/SKILL.md': 'No scripts yet.\n',
      'skills/a/scripts/tool.js': 'if (import.meta.main) main();\n',
    };
    const trailing = await runOne('skill-docs', files, { rules: { 'skill-docs': { skillsRoot: './skills/' } } });
    assert.deepEqual(
      trailing.findings.map((f) => f.symbol),
      ['skills/a/scripts/tool.js'],
    );
    const missing = await runOne('skill-docs', files, { rules: { 'skill-docs': { skillsRoot: 'nope' } } });
    assert.equal(missing.status, 'clean');
  });

  test('accepts the repository root as the skills root', async () => {
    const files = {
      'a/SKILL.md': 'Use scripts/gone.js and skills/b/scripts/run.js.\n',
      'a/scripts/tool.js': 'if (import.meta.main) main();\n',
      'b/scripts/run.js': 'export const x = 1;\n',
    };
    for (const skillsRoot of ['.', './']) {
      const result = await runOne('skill-docs', files, { rules: { 'skill-docs': { skillsRoot } } });
      assert.deepEqual(
        result.findings.map((f) => [f.file, f.symbol, f.detail]),
        [
          ['a/SKILL.md', 'a/scripts/gone.js', 'missing-script'],
          ['a/scripts/tool.js', 'a/scripts/tool.js', 'undocumented'],
        ],
        skillsRoot,
      );
    }
  });
});
