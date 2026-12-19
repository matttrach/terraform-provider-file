import assert from 'node:assert';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import {
  fetchRemote,
  formatFetchResult,
  nonInteractiveEnv,
  parseFetchArgs,
  validateFetchOptions,
} from '../scripts/fetch.js';
import { findAIExcludedPaths } from '../scripts/path-policy.js';
import { abortRebase, formatRebaseResult, parseRebaseArgs, startRebase, toCwdRelative } from '../scripts/rebase.js';
import { parseRenameArgs, renameBranch } from '../scripts/rename-branch.js';
import { buildSearchArgs, describeSearch, validateSearchOptions } from '../scripts/search_commits.js';
import { describeOperation, getInProgressOperations, parseStatusArgs } from '../scripts/status.js';

// CLI entry points (help, bad arguments, a normal run, and a failing run) and the remaining
// error branches of the git skill scripts. Every repository lives under os.tmpdir() with a
// local identity and signing disabled.

// Keep the developer's global and system git config out of every git process these tests start.
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const execFileAsync = promisify(execFile);
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts');
const runGit = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

async function makeTmp(prefix) {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}

function configureRepo(dir) {
  runGit(dir, 'config', 'user.name', 'Test');
  runGit(dir, 'config', 'user.email', 'test@example.com');
  runGit(dir, 'config', 'commit.gpgsign', 'false');
  // Any signing attempt fails instead of reaching the developer's real key
  runGit(dir, 'config', 'gpg.format', 'openpgp');
  runGit(dir, 'config', 'gpg.program', 'false');
}

async function makeRepo(branch = 'feature') {
  const dir = await makeTmp('git-cli-');
  runGit(dir, 'init', '-q', '-b', branch);
  configureRepo(dir);
  return dir;
}

async function commitFile(dir, file, content, message) {
  await fs.writeFile(path.join(dir, file), content);
  runGit(dir, 'add', '--', file);
  runGit(dir, 'commit', '-q', '--no-gpg-sign', '-m', message);
}

/** A bare "origin" with one commit on main, a seed clone that pushes to it, and a second clone. */
async function makeClonedRepo() {
  const root = await makeTmp('git-cli-remote-');
  const bare = path.join(root, 'origin.git');
  runGit(root, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = path.join(root, 'seed');
  runGit(root, 'clone', '-q', bare, seed);
  configureRepo(seed);
  await commitFile(seed, 'a.txt', 'one\n', 'base');
  runGit(seed, 'push', '-q', 'origin', 'HEAD:main');
  const clone = path.join(root, 'clone');
  runGit(root, 'clone', '-q', bare, clone);
  configureRepo(clone);
  return { root, seed, clone };
}

/** feature and side both change f.txt after `base` (or feature changes g.txt with conflict: false). */
async function makeDivergedRepo({ conflict = true } = {}) {
  const dir = await makeRepo();
  await commitFile(dir, 'f.txt', 'base\n', 'base');
  runGit(dir, 'branch', 'side');
  await commitFile(dir, conflict ? 'f.txt' : 'g.txt', 'feature\n', 'feature change');
  runGit(dir, 'switch', '-q', 'side');
  await commitFile(dir, 'f.txt', 'side\n', 'side change');
  runGit(dir, 'switch', '-q', 'feature');
  return dir;
}

/** Installs a git hook with the given name and shell body. */
async function addHook(dir, name, body) {
  const hooks = path.join(dir, '.git', 'hooks');
  await fs.mkdir(hooks, { recursive: true });
  await fs.writeFile(path.join(hooks, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  runGit(dir, 'config', 'core.hooksPath', hooks);
}

/** Runs a skill script as a CLI and returns its exit code and output instead of throwing. */
async function runScript(script, args, { cwd, env = {} } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [path.join(SCRIPTS, script), ...args], {
      cwd,
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

/** Runs `fn` with the given environment variables set (undefined deletes one), then restores them. */
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  apply(vars);
  try {
    return await fn();
  } finally {
    apply(saved);
  }
}

test('git skill - fetch.js entry point and edge cases', async (t) => {
  await t.test('validateFetchOptions rejects remote names git would read as options or refspecs', () => {
    for (const remote of ['', '-x', 'a b', 'a:b']) {
      assert.throws(() => validateFetchOptions({ remote }), /Invalid remote name/);
    }
  });

  await t.test('parseFetchArgs reads --json, stops at --help, and treats everything after -- as positional', () => {
    assert.deepStrictEqual(parseFetchArgs(['--json', '--', 'upstream', 'main']), {
      help: false,
      json: true,
      all: false,
      prune: false,
      remote: 'upstream',
      branches: ['main'],
    });
    assert.strictEqual(parseFetchArgs(['--help', '--bogus']).help, true);
    assert.throws(() => parseFetchArgs(['--', '-x']), /Invalid remote name '-x'/);
  });

  await t.test('formatFetchResult lists new, updated, and deleted remote-tracking branches', () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    const text = formatFetchResult({
      remotes: ['origin'],
      changes: [
        { ref: 'origin/new', change: 'new', to: a },
        { ref: 'origin/moved', change: 'updated', from: a, to: b },
        { ref: 'origin/gone', change: 'deleted', from: b },
      ],
    });
    assert.strictEqual(
      text,
      [
        '✅ Fetched origin.',
        `  new        origin/new -> ${a.slice(0, 12)}`,
        `  updated    origin/moved ${a.slice(0, 12)}..${b.slice(0, 12)}`,
        `  deleted    origin/gone (was ${b.slice(0, 12)})`,
      ].join('\n'),
    );
  });

  await t.test('nonInteractiveEnv uses batch-mode ssh when core.sshCommand cannot be read', async () => {
    const env = await withEnv({ GIT_SSH_COMMAND: undefined, GIT_SSH: undefined }, () =>
      nonInteractiveEnv({ getConfig: () => Promise.reject(new Error('config unreadable')) }),
    );
    assert.strictEqual(env.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes');
    assert.strictEqual(env.GIT_TERMINAL_PROMPT, '0');
  });

  await t.test('fetchRemote fails when no remote is configured', async () => {
    const dir = await makeRepo();
    try {
      await assert.rejects(fetchRemote({ git: simpleGit(dir) }), /No git remotes are configured/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('CLI prints help, rejects unknown options, fetches, and reports fetch errors', async () => {
    const { root, seed, clone } = await makeClonedRepo();
    try {
      const help = await runScript('fetch.js', ['--help'], { cwd: clone });
      assert.strictEqual(help.code, 0);
      assert.match(help.stdout, /^Usage: fetch\.js/);

      const bad = await runScript('fetch.js', ['--depth=1'], { cwd: clone });
      assert.strictEqual(bad.code, 1);
      assert.match(bad.stderr, /❌ Error: Unknown option: --depth=1\nRun with --help for usage\./);

      await commitFile(seed, 'a.txt', 'two\n', 'second');
      runGit(seed, 'push', '-q', 'origin', 'HEAD:main');
      const fetched = await runScript('fetch.js', [], { cwd: clone });
      assert.strictEqual(fetched.code, 0, fetched.stderr);
      assert.match(fetched.stdout, /✅ Fetched origin\.\n {2}updated {4}origin\/main /);

      const json = await runScript('fetch.js', ['--json', 'origin', 'main'], { cwd: clone });
      assert.strictEqual(json.code, 0, json.stderr);
      assert.deepStrictEqual(JSON.parse(json.stdout).remotes, ['origin']);

      const missing = await runScript('fetch.js', ['nope'], { cwd: clone });
      assert.strictEqual(missing.code, 1);
      assert.match(missing.stderr, /❌ Error: Remote 'nope' is not configured\. Configured remotes: origin\./);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

test('git skill - product-roots.js entry point', async (t) => {
  await t.test('CLI prints help and the resolved product roots of a directory', async () => {
    const dir = await makeTmp('git-cli-roots-');
    try {
      const help = await runScript('product-roots.js', ['--help'], { cwd: dir });
      assert.strictEqual(help.code, 0);
      assert.match(help.stdout, /^Usage: product-roots\.js/);

      await fs.mkdir(path.join(dir, 'internal'));
      await fs.writeFile(path.join(dir, 'internal', 'x.go'), 'package internal\n');
      const run = await runScript('product-roots.js', [dir], { cwd: os.tmpdir() });
      assert.strictEqual(run.code, 0, run.stderr);
      assert.match(run.stdout, /^\S.*: .*internal/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

test('git skill - path-policy.js edge cases', async (t) => {
  const tmp = await makeTmp('git-cli-policy-');
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  await t.test('findAIExcludedPaths returns no paths for an empty or missing list', async () => {
    assert.deepStrictEqual(await findAIExcludedPaths([], tmp), []);
    assert.deepStrictEqual(await findAIExcludedPaths(null, tmp), []);
  });

  await t.test('treats a path as outside when the repository root cannot be resolved', async () => {
    await assert.rejects(
      findAIExcludedPaths(['../x'], path.join(tmp, 'missing-root')),
      /Path '\.\.\/x' is outside the repository root/,
    );
  });

  await t.test('treats a path as outside when a parent directory is a file', async () => {
    const repo = path.join(tmp, 'repo');
    await fs.mkdir(repo);
    await fs.writeFile(path.join(tmp, 'file'), 'x');
    const through = path.join(tmp, 'file', 'sub', 'x');
    await assert.rejects(findAIExcludedPaths([through], repo), /is outside the repository root/);
  });

  await t.test('fails closed when .aiexclude cannot be checked', async () => {
    // The root is a file, so looking for .aiexclude inside it fails with ENOTDIR, not ENOENT
    const fileRoot = path.join(tmp, 'file-root');
    await fs.writeFile(fileRoot, 'x');
    await assert.rejects(findAIExcludedPaths(['a.txt'], fileRoot), /Failed to access \.aiexclude policy/);
  });

  await t.test('fails closed when git cannot evaluate the policy', async () => {
    const notRepo = path.join(tmp, 'not-a-repo');
    await fs.mkdir(notRepo);
    await fs.writeFile(path.join(notRepo, '.aiexclude'), 'secret\n');
    await withEnv({ GIT_CEILING_DIRECTORIES: tmp }, () =>
      assert.rejects(
        findAIExcludedPaths(['a.txt'], notRepo),
        /Failed to evaluate \.aiexclude policy: .*not a git repository/,
      ),
    );
  });
});

test('git skill - rebase.js entry point and edge cases', async (t) => {
  await t.test('startRebase requires a ref to rebase onto', async () => {
    await assert.rejects(startRebase(), /Pass the branch or ref to rebase onto/);
  });

  await t.test('startRebase refuses a detached HEAD', async () => {
    const dir = await makeRepo();
    try {
      await commitFile(dir, 'f.txt', 'base\n', 'base');
      runGit(dir, 'switch', '-q', '--detach');
      await assert.rejects(startRebase({ onto: 'HEAD', gpgSign: false, cwd: dir }), /HEAD is detached/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('startRebase --fetch rejects a remote without a branch', async () => {
    const { root, clone } = await makeClonedRepo();
    try {
      runGit(clone, 'switch', '-q', '-c', 'feature');
      await assert.rejects(
        startRebase({ onto: 'origin/', fetch: true, gpgSign: false, cwd: clone }),
        /Invalid remote branch 'origin\/'/,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  /** A clone on `feature` whose origin/main is one commit behind the remote. */
  async function makeBehindClone() {
    const repos = await makeClonedRepo();
    runGit(repos.clone, 'switch', '-q', '-c', 'feature');
    await commitFile(repos.seed, 'a.txt', 'two\n', 'second');
    runGit(repos.seed, 'push', '-q', 'origin', 'HEAD:main');
    return repos;
  }

  await t.test('startRebase --fetch stops when FETCH_HEAD is gone after the fetch', async () => {
    const { root, clone } = await makeBehindClone();
    try {
      // git has FETCH_HEAD open by the time refs are updated, so it writes to the removed file
      await addHook(clone, 'reference-transaction', `[ "$1" = committed ] && rm -f '${clone}/.git/FETCH_HEAD'\nexit 0`);
      await assert.rejects(
        startRebase({ onto: 'origin/main', fetch: true, gpgSign: false, cwd: clone }),
        /FETCH_HEAD has no entry for 'origin\/main'/,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  await t.test('startRebase --fetch reports a FETCH_HEAD that cannot be read', async () => {
    const { root, clone } = await makeBehindClone();
    try {
      const fetchHead = `${clone}/.git/FETCH_HEAD`;
      await addHook(
        clone,
        'reference-transaction',
        `[ "$1" = committed ] && rm -f '${fetchHead}' && mkdir -p '${fetchHead}'\nexit 0`,
      );
      await assert.rejects(startRebase({ onto: 'origin/main', fetch: true, gpgSign: false, cwd: clone }), {
        code: 'EISDIR',
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  await t.test('startRebase --fetch stops when the remote-tracking ref does not resolve to a commit', async () => {
    const { root, clone } = await makeBehindClone();
    try {
      // A tag shadows refs/remotes/origin/main and points at a blob, so origin/main^{commit} fails
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: clone, input: 'x', encoding: 'utf8' });
      runGit(clone, 'tag', 'origin/main', blob.trim());
      await assert.rejects(
        startRebase({ onto: 'origin/main', fetch: true, gpgSign: false, cwd: clone }),
        /'origin\/main' was not updated by the fetch/,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  await t.test(
    'a run whose time limit passes after git exited settles through the exit grace period',
    { timeout: 30_000 },
    async () => {
      const dir = await makeDivergedRepo({ conflict: false });
      try {
        // The background sleep keeps git's output pipes open after git exits, so the run is still
        // waiting in the grace period when the time limit passes
        await addHook(dir, 'post-rewrite', 'sleep 5 &');
        const result = await startRebase({ gpgSign: false, onto: 'side', cwd: dir, timeoutMs: 1500 });
        assert.strictEqual(result.status, 'done', result.output);
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    },
  );

  await t.test('a git command that cannot be started fails instead of hanging', async () => {
    const dir = await makeDivergedRepo();
    const bin = await makeTmp('git-cli-bin-');
    try {
      assert.strictEqual((await startRebase({ gpgSign: false, onto: 'side', cwd: dir })).status, 'conflict');
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      // The wrapper removes itself when the ssh command is looked up, which is the last git call
      // before the rebase command is spawned, so that spawn fails with ENOENT
      await fs.writeFile(
        path.join(bin, 'git'),
        `#!/bin/sh\ncase "$*" in *core.sshCommand*) /bin/rm -f "$0" ;; esac\nexec '${realGit}' "$@"\n`,
        { mode: 0o755 },
      );
      await withEnv({ PATH: bin, GIT_SSH_COMMAND: undefined, GIT_SSH: undefined }, () =>
        assert.rejects(abortRebase({ cwd: dir }), /ENOENT/),
      );
    } finally {
      await fs.rm(bin, { recursive: true, force: true });
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('toCwdRelative falls back to the given directory when it cannot be resolved', async () => {
    const git = { revparse: async () => '/repo\n' };
    assert.deepStrictEqual(await toCwdRelative(git, '/missing-dir-for-test/sub', ['a.txt']), ['../../repo/a.txt']);
  });

  await t.test('formatRebaseResult covers idle, a failed abort without a rebase, and a plain failure', () => {
    assert.strictEqual(formatRebaseResult({ status: 'idle', conflicts: [] }), 'No rebase is in progress.');
    assert.match(
      formatRebaseResult({ status: 'failed', action: 'abort', conflicts: [], output: '' }),
      /^❌ Abort failed, but no rebase is in progress any more\./,
    );
    assert.strictEqual(
      formatRebaseResult({ status: 'failed', conflicts: [], output: 'fatal: bad\nhint: ignore me' }),
      '❌ Rebase failed.\n\n--- git output ---\nfatal: bad',
    );
  });

  await t.test('parseRebaseArgs stops at --help', () => {
    assert.strictEqual(parseRebaseArgs(['--help', '--bogus']).help, true);
  });

  await t.test('CLI prints help, rejects unknown options, and reports a missing rebase', async () => {
    const dir = await makeRepo();
    try {
      await commitFile(dir, 'f.txt', 'base\n', 'base');
      const help = await runScript('rebase.js', ['--help'], { cwd: dir });
      assert.strictEqual(help.code, 0);
      assert.match(help.stdout, /^Usage: rebase\.js/);

      const bad = await runScript('rebase.js', ['-x'], { cwd: dir });
      assert.strictEqual(bad.code, 1);
      assert.match(bad.stderr, /❌ Error: Unknown option: -x\nRun with --help for usage\./);

      const none = await runScript('rebase.js', ['--continue'], { cwd: dir });
      assert.strictEqual(none.code, 1);
      assert.match(none.stderr, /❌ Error: No rebase is in progress\./);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('CLI starts, inspects, continues, aborts, and skips a rebase', async () => {
    const dir = await makeDivergedRepo();
    try {
      const start = await runScript('rebase.js', ['side', '--no-gpg-sign'], { cwd: dir });
      assert.strictEqual(start.code, 1);
      assert.match(start.stdout, /⚠️ Rebase of 'feature' stopped/);

      const status = await runScript('rebase.js', ['--status'], { cwd: dir });
      assert.strictEqual(status.code, 0);
      assert.match(status.stdout, /Conflicted files \(1\):\n {2}f\.txt/);

      const cont = await runScript('rebase.js', ['--continue', '--json'], { cwd: dir });
      assert.strictEqual(cont.code, 1);
      assert.strictEqual(JSON.parse(cont.stdout).note, 'Conflicts are not resolved yet.');

      const abort = await runScript('rebase.js', ['--abort'], { cwd: dir });
      assert.strictEqual(abort.code, 0, abort.stderr);
      assert.match(abort.stdout, /✅ Rebase aborted\./);

      assert.strictEqual((await runScript('rebase.js', ['side', '--no-gpg-sign'], { cwd: dir })).code, 1);
      const skip = await runScript('rebase.js', ['--skip'], { cwd: dir });
      assert.strictEqual(skip.code, 0, skip.stdout);
      assert.match(skip.stdout, /✅ Rebase complete\./);
      assert.strictEqual(runGit(dir, 'log', '--format=%s', '-1').trim(), 'side change');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

test('git skill - rename-branch.js entry point and edge cases', async (t) => {
  const dir = await makeRepo();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await commitFile(dir, 'f.txt', 'base\n', 'base');

  await t.test('renameBranch requires a new name that differs from the branch and that git accepts', async () => {
    const git = simpleGit(dir);
    await assert.rejects(renameBranch({ git }), /A new branch name is required/);
    await assert.rejects(renameBranch({ git, newName: 'feature' }), /Branch is already named 'feature'/);
    // Passes the local checks, but git rejects a path component that ends in .lock
    await assert.rejects(renameBranch({ git, newName: 'fix.lock/x' }), /Invalid branch name 'fix\.lock\/x': /);
    assert.strictEqual(runGit(dir, 'branch', '--show-current').trim(), 'feature');
  });

  await t.test('parseRenameArgs stops at --help', () => {
    assert.deepStrictEqual(parseRenameArgs(['--help', '-M']), { help: true });
  });

  await t.test('CLI prints help, rejects unknown options, renames, and reports rename errors', async () => {
    const help = await runScript('rename-branch.js', ['--help'], { cwd: dir });
    assert.strictEqual(help.code, 0);
    assert.match(help.stdout, /^Usage: rename-branch\.js/);

    const bad = await runScript('rename-branch.js', ['-M', 'x'], { cwd: dir });
    assert.strictEqual(bad.code, 1);
    assert.match(bad.stderr, /❌ Error: Unknown option: -M\nRun with --help for usage\./);

    const renamed = await runScript('rename-branch.js', ['renamed'], { cwd: dir });
    assert.strictEqual(renamed.code, 0, renamed.stderr);
    assert.match(renamed.stdout, /✅ Renamed branch 'feature' to 'renamed'\./);

    const missing = await runScript('rename-branch.js', ['nope', 'other'], { cwd: dir });
    assert.strictEqual(missing.code, 1);
    assert.match(missing.stderr, /❌ Error: Local branch 'nope' does not exist\./);
  });
});

test('git skill - search_commits.js entry point and edge cases', async (t) => {
  await t.test('validateSearchOptions rejects a negative context', () => {
    assert.throws(
      () => validateSearchOptions({ pickaxe: 'x', showMatches: true, context: -1 }),
      /Context must be a non-negative integer, got '-1'/,
    );
  });

  await t.test('buildSearchArgs passes committer, until, -E, and --invert-grep to git', () => {
    const args = buildSearchArgs({
      grep: ['fix'],
      committer: 'bob',
      until: '2026-01-01',
      extendedRegexp: true,
      invertGrep: true,
    });
    for (const flag of ['--committer=bob', '--until=2026-01-01', '--extended-regexp', '--invert-grep']) {
      assert.ok(args.includes(flag), `${flag} missing from ${args.join(' ')}`);
    }
  });

  await t.test('describeSearch names author, committer, and date criteria', () => {
    assert.strictEqual(
      describeSearch({ author: 'alice', committer: 'bob', since: '1 week ago', until: 'yesterday' }),
      'author ~ "alice"; committer ~ "bob"; since 1 week ago; until yesterday; ref: HEAD',
    );
  });

  await t.test('CLI prints help and rejects unknown options', async () => {
    const help = await runScript('search_commits.js', ['--help'], { cwd: os.tmpdir() });
    assert.strictEqual(help.code, 0);
    assert.match(help.stdout, /^Usage: search_commits\.js/);

    const bad = await runScript('search_commits.js', ['--bogus'], { cwd: os.tmpdir() });
    assert.strictEqual(bad.code, 1);
    assert.match(bad.stderr, /❌ Error: Unknown option: --bogus\nRun with --help for usage\./);
  });

  await t.test('CLI runs a valid search in a repository and fails cleanly outside one', async () => {
    const dir = await makeRepo();
    const outsideDir = await makeTmp('git-cli-search-outside-');
    try {
      await commitFile(dir, 'f.txt', 'base\n', 'feat: add needle');
      await commitFile(dir, 'g.txt', 'more\n', 'docs: unrelated');

      const found = await runScript('search_commits.js', ['needle'], { cwd: dir });
      assert.strictEqual(found.code, 0, found.stderr);
      assert.match(
        found.stdout,
        /=== 1 commit\(s\) matching message ~ "needle"; ref: HEAD ===\n[0-9a-f]+ .*feat: add needle/,
      );
      assert.doesNotMatch(found.stdout, /docs: unrelated/);

      const outside = await runScript('search_commits.js', ['needle'], {
        cwd: outsideDir,
        env: { GIT_CEILING_DIRECTORIES: path.dirname(outsideDir) },
      });
      assert.strictEqual(outside.code, 1);
      assert.strictEqual(outside.stdout, '');
      assert.match(outside.stderr, /^❌ Error: .*not a git repository/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

test('git skill - status.js entry point and edge cases', async (t) => {
  await t.test('an empty rebase-merge directory is not reported as a rebase', async () => {
    const dir = await makeRepo();
    try {
      await commitFile(dir, 'f.txt', 'base\n', 'base');
      await fs.mkdir(path.join(dir, '.git', 'rebase-merge'));
      assert.deepStrictEqual(await getInProgressOperations({ git: simpleGit(dir) }), []);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('describeOperation describes other operations generically', () => {
    assert.strictEqual(
      describeOperation({ type: 'merge' }),
      'merge. Finish or abort it before starting other history changes.',
    );
  });

  await t.test('parseStatusArgs reads --help', () => {
    assert.deepStrictEqual(parseStatusArgs(['--help']), { help: true, json: false });
  });

  await t.test('CLI prints help, rejects unknown options, and fails outside a repository', async () => {
    const dir = await makeTmp('git-cli-status-');
    try {
      const help = await runScript('status.js', ['--help'], { cwd: dir });
      assert.strictEqual(help.code, 0);
      assert.match(help.stdout, /^Usage: status\.js/);

      const bad = await runScript('status.js', ['-s'], { cwd: dir });
      assert.strictEqual(bad.code, 1);
      assert.match(bad.stderr, /❌ Error: Unknown option: -s\nRun with --help for usage\./);

      const outside = await runScript('status.js', [], {
        cwd: dir,
        env: { GIT_CEILING_DIRECTORIES: path.dirname(dir) },
      });
      assert.strictEqual(outside.code, 1);
      assert.match(outside.stderr, /❌ Error: .*not a git repository/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
