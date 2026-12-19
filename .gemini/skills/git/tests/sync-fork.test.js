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
  assertUrlsAre,
  formatSyncResult,
  GH_TIMEOUT_MS,
  ghApi,
  ghError,
  parseGitHubUrl,
  parseLsRemoteTags,
  parseSyncForkArgs,
  redact,
  siblingUrl,
  syncFork,
  syncForkRemote,
  syncOriginFork,
  syncTags,
  sys,
} from '../scripts/sync-fork.js';

// GitHub is faked through the `exec` seam, so no test touches the network. The real-repository
// tests fake it twice: in-process through `exec`, and for the CLI through a fake `gh` on PATH.
// The clone's origin URL is a GitHub SSH URL, and a stand-in for ssh (core.sshCommand) serves
// git@github.com:<owner>/<repo>.git from local bare repositories, so URLs stay GitHub URLs
// even after git's own insteadOf rewriting.

process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
// These would override the clone's core.sshCommand
delete process.env.GIT_SSH_COMMAND;
delete process.env.GIT_SSH;

const execFileAsync = promisify(execFile);
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/sync-fork.js');
const runGit = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const noSleep = { sleep: async () => {} };

const FORK_INFO = {
  fork: true,
  name: 'repo',
  owner: { login: 'me' },
  parent: { name: 'repo', owner: { login: 'acme' }, default_branch: 'main' },
};

/** A fake `gh api` that answers from a fixed list of responses (an Error is thrown). */
function scriptedGh(responses, calls = []) {
  return async (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const next = responses.shift();
    if (next instanceof Error) {
      throw next;
    }
    return { stdout: typeof next === 'string' ? next : JSON.stringify(next) };
  };
}

const httpError = (status, text = 'Error') =>
  Object.assign(new Error('Command failed: gh api'), { stderr: `gh: ${text} (HTTP ${status})\n` });

function configureRepo(dir) {
  runGit(dir, 'config', 'user.name', 'Test');
  runGit(dir, 'config', 'user.email', 'test@example.com');
  runGit(dir, 'config', 'commit.gpgsign', 'false');
  runGit(dir, 'config', 'tag.gpgsign', 'false');
  // Any signing attempt fails instead of reaching the developer's real key
  runGit(dir, 'config', 'gpg.program', 'false');
}

async function commitFile(dir, file, content, message) {
  await fs.writeFile(path.join(dir, file), content);
  runGit(dir, 'add', '--', file);
  runGit(dir, 'commit', '-q', '--no-gpg-sign', '-m', message);
}

/**
 * acme/repo.git (the parent), me/repo.git (the fork, a bare clone of it), seed (a clone of the
 * parent used to add upstream commits) and clone (the developer's clone of the fork, whose origin
 * is git@github.com:me/repo.git, served from the local fork by a stand-in for ssh).
 */
async function makeForkSetup() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-sync-fork-')));
  const upstream = path.join(root, 'acme', 'repo.git');
  const fork = path.join(root, 'me', 'repo.git');
  runGit(root, 'init', '-q', '--bare', '-b', 'main', upstream);
  const seed = path.join(root, 'seed');
  runGit(root, 'init', '-q', '-b', 'main', seed);
  runGit(seed, 'remote', 'add', 'origin', upstream);
  configureRepo(seed);
  await commitFile(seed, 'a.txt', 'one\n', 'base');
  runGit(seed, 'push', '-q', 'origin', 'HEAD:main');
  runGit(root, 'clone', '-q', '--bare', upstream, fork);
  const clone = path.join(root, 'clone');
  runGit(root, 'clone', '-q', fork, clone);
  configureRepo(clone);
  // Git runs it as: <ssh> git@github.com "git-upload-pack 'me/repo.git'"; it serves <root>/me/repo.git
  const ssh = path.join(root, 'fake-ssh.sh');
  await fs.writeFile(ssh, '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\neval "exec git ${2#git-}"\n', { mode: 0o755 });
  runGit(clone, 'config', 'core.sshCommand', ssh);
  // simple: no -o or -p options before the host
  runGit(clone, 'config', 'ssh.variant', 'simple');
  runGit(clone, 'remote', 'set-url', 'origin', 'git@github.com:me/repo.git');
  return { root, upstream, fork, seed, clone, git: simpleGit(clone) };
}

async function advanceUpstream(setup, file = 'b.txt', content = 'two\n') {
  await commitFile(setup.seed, file, content, `upstream ${file}`);
  runGit(setup.seed, 'push', '-q', 'origin', 'HEAD:main');
  return runGit(setup.seed, 'rev-parse', 'HEAD');
}

/** What GitHub's compare API reports for upstream main...fork main. */
function compareBranches(setup) {
  // --no-tags: auto-followed tags would land in the fork and hide what --tags copies
  runGit(
    setup.root,
    '--git-dir',
    setup.fork,
    'fetch',
    '-q',
    '--no-tags',
    setup.upstream,
    '+main:refs/compare/upstream',
  );
  const [behind, ahead] = runGit(
    setup.root,
    '--git-dir',
    setup.fork,
    'rev-list',
    '--left-right',
    '--count',
    'refs/compare/upstream...main',
  ).split(/\s+/);
  const sha = runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'refs/compare/upstream');
  return { ahead_by: Number(ahead), behind_by: Number(behind), base_commit: { sha } };
}

/** A fake `gh api` for the exec seam; a ref update fast-forwards the local fork (never forced). */
function fakeGh(setup, { info = FORK_INFO, calls = [] } = {}) {
  return async (cmd, args) => {
    assert.strictEqual(cmd, 'gh');
    calls.push(args.slice(1));
    const endpoint = args.find((a) => a.startsWith('repos/'));
    if (endpoint.includes('/git/refs/heads/')) {
      const sha = args.find((a) => a.startsWith('sha=')).slice('sha='.length);
      try {
        runGit(setup.root, '--git-dir', setup.upstream, 'push', '-q', setup.fork, `${sha}:refs/heads/main`);
      } catch (err) {
        throw Object.assign(httpError(422, 'Update is not a fast forward'), { cause: err });
      }
      return { stdout: JSON.stringify({ ref: 'refs/heads/main', object: { sha } }) };
    }
    if (endpoint.includes('/compare/')) {
      return { stdout: JSON.stringify(compareBranches(setup)) };
    }
    return { stdout: JSON.stringify(info) };
  };
}

const lsRemoteTags = (repo) => parseLsRemoteTags(runGit(repo, 'ls-remote', '--tags', repo));
const tempRefs = (repo) => runGit(repo, 'for-each-ref', '--format=%(refname)', 'refs/sync-fork/');

test('sync-fork.js - parseGitHubUrl', async (t) => {
  await t.test('reads scp-like, ssh:// and https:// GitHub URLs', () => {
    assert.deepStrictEqual(parseGitHubUrl('git@github.com:me/repo.git'), {
      prefix: 'git@github.com:',
      owner: 'me',
      repo: 'repo',
    });
    assert.deepStrictEqual(parseGitHubUrl(' ssh://git@github.com/me/repo\n'), {
      prefix: 'ssh://git@github.com/',
      owner: 'me',
      repo: 'repo',
    });
    assert.deepStrictEqual(parseGitHubUrl('https://github.com/me/repo.git/'), {
      prefix: 'https://github.com/',
      owner: 'me',
      repo: 'repo',
    });
    assert.strictEqual(parseGitHubUrl('https://x-access-token@github.com/me/my.repo').repo, 'my.repo');
  });

  await t.test('returns null for anything else', () => {
    for (const url of [undefined, null, '', '/tmp/repo.git', 'git@gitlab.com:me/repo.git', 'https://github.com/me']) {
      assert.strictEqual(parseGitHubUrl(url), null, String(url));
    }
  });
});

test('sync-fork.js - gh api', async (t) => {
  await t.test('ghError marks a missing gh, a timeout, an HTTP status and a login problem', () => {
    const missing = ghError(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }), ['repos/me/repo']);
    assert.strictEqual(missing.code, 'GH_MISSING');
    assert.match(missing.message, /not installed/);

    const timeout = ghError(Object.assign(new Error('killed'), { killed: true }), ['-X', 'POST', 'repos/me/repo']);
    assert.strictEqual(timeout.message, `gh api repos/me/repo timed out after ${GH_TIMEOUT_MS / 1000}s.`);

    const status = ghError(httpError(503, 'Service Unavailable'), ['repos/me/repo']);
    assert.strictEqual(status.status, 503);
    assert.strictEqual(status.code, undefined);
    assert.match(status.message, /gh api repos\/me\/repo failed: gh: Service Unavailable \(HTTP 503\)/);

    const auth = ghError(Object.assign(new Error('x'), { stderr: 'To get started, please run:  gh auth login' }), [
      'user',
    ]);
    assert.strictEqual(auth.code, 'GH_AUTH');
    assert.strictEqual(auth.status, undefined);
    assert.match(auth.message, /^gh api user failed:/);
  });

  await t.test('ghError falls back to the message without stderr', () => {
    assert.strictEqual(ghError(new Error('boom'), ['graphql']).message, 'gh api graphql failed: boom');
    assert.strictEqual(ghError('plain', ['graphql']).message, 'gh api graphql failed: plain');
  });

  await t.test('ghApi runs gh with the arguments, retries a 503 and parses the JSON', async () => {
    const calls = [];
    const retries = [];
    const exec = scriptedGh([httpError(503), { ok: 1 }], calls);
    const result = await ghApi(['repos/me/repo'], {
      exec,
      retry: { ...noSleep, onRetry: (info) => retries.push(info.delayMs) },
    });
    assert.deepStrictEqual(result, { ok: 1 });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].cmd, 'gh');
    assert.deepStrictEqual(calls[0].args, ['api', 'repos/me/repo']);
    assert.strictEqual(calls[0].options.timeout, GH_TIMEOUT_MS);
    assert.ok(retries[0] >= 3000, 'backoff is at least 3 seconds');
  });

  await t.test('ghApi fails fast on a 404 and returns null for empty output', async () => {
    const calls = [];
    await assert.rejects(ghApi(['repos/me/x'], { exec: scriptedGh([httpError(404)], calls), retry: noSleep }), {
      status: 404,
    });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(await ghApi(['repos/me/x'], { exec: scriptedGh(['  \n']) }), null);
    assert.strictEqual(await ghApi(['repos/me/x'], { exec: async () => ({}) }), null);
  });
});

test('sync-fork.js - syncForkRemote', async (t) => {
  const origin = { owner: 'me', repo: 'repo' };

  await t.test('reports a repository that is not a fork', async () => {
    assert.deepStrictEqual(await syncForkRemote({ origin, exec: scriptedGh([{ fork: false }]) }), {
      status: 'not-fork',
      fork: 'me/repo',
    });
    assert.strictEqual((await syncForkRemote({ origin, exec: scriptedGh(['']) })).status, 'not-fork');
    assert.strictEqual((await syncForkRemote({ origin, exec: scriptedGh([{ fork: true }]) })).status, 'not-fork');
  });

  await t.test('compares and fast-forwards the requested branch with a non-forced ref update', async () => {
    const calls = [];
    const exec = scriptedGh(
      [FORK_INFO, { ahead_by: 0, behind_by: 3, base_commit: { sha: 'abc123' } }, { ref: 'x' }],
      calls,
    );
    const result = await syncForkRemote({ origin, branch: 'release/v1', exec });
    assert.deepStrictEqual(result, {
      status: 'synced',
      fork: { owner: 'me', repo: 'repo' },
      upstream: { owner: 'acme', repo: 'repo' },
      branch: 'release/v1',
      behind: 3,
    });
    assert.deepStrictEqual(calls[1].args, ['api', 'repos/acme/repo/compare/release/v1...me:release/v1']);
    assert.deepStrictEqual(calls[2].args, [
      'api',
      '-X',
      'PATCH',
      'repos/me/repo/git/refs/heads/release/v1',
      '-f',
      'sha=abc123',
      '-F',
      'force=false',
    ]);
  });

  await t.test('escapes URL-reserved characters in the branch but keeps the slashes', async () => {
    const calls = [];
    const exec = scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 1, base_commit: { sha: 'abc' } }, {}], calls);
    await syncForkRemote({ origin, branch: 'release/#12%', exec });
    assert.strictEqual(calls[1].args[1], 'repos/acme/repo/compare/release/%2312%25...me:release/%2312%25');
    assert.strictEqual(calls[2].args[3], 'repos/me/repo/git/refs/heads/release/%2312%25');
  });

  await t.test('reports a fork that changed before the ref update as diverged, without retrying', async () => {
    const calls = [];
    const exec = scriptedGh(
      [
        FORK_INFO,
        { ahead_by: 0, behind_by: 1, base_commit: { sha: 'abc' } },
        httpError(422, 'Update is not a fast forward'),
      ],
      calls,
    );
    await assert.rejects(syncForkRemote({ origin, exec, retry: noSleep }), {
      code: 'DIVERGED',
      message: /me\/repo:main has new commit\(s\) that acme\/repo:main does not/,
    });
    assert.strictEqual(calls.length, 3);
  });

  await t.test('rethrows any other failure of the ref update', async () => {
    const exec = scriptedGh([
      FORK_INFO,
      { ahead_by: 0, behind_by: 1, base_commit: { sha: 'abc' } },
      httpError(422, 'refusing to allow an OAuth App to create or update workflow without workflow scope'),
    ]);
    await assert.rejects(syncForkRemote({ origin, exec, retry: noSleep }), (err) => {
      assert.strictEqual(err.status, 422);
      assert.strictEqual(err.code, undefined);
      assert.match(err.message, /workflow scope/);
      return true;
    });
  });

  await t.test("defaults to the parent's default branch and changes nothing when up to date", async () => {
    const calls = [];
    const result = await syncForkRemote({
      origin,
      exec: scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 0 }], calls),
    });
    assert.strictEqual(result.status, 'up-to-date');
    assert.strictEqual(result.branch, 'main');
    assert.strictEqual(result.behind, 0);
    assert.strictEqual(calls.length, 2);
  });

  await t.test('stops without merging when the fork has commits upstream lacks', async () => {
    const calls = [];
    const exec = scriptedGh([FORK_INFO, { ahead_by: 1, behind_by: 2 }], calls);
    await assert.rejects(syncForkRemote({ origin, exec }), {
      code: 'DIVERGED',
      message: /me\/repo:main has 1 commit\(s\) that acme\/repo:main does not/,
    });
    assert.strictEqual(calls.length, 2, 'the fork branch is never updated');
  });

  await t.test('reports a branch missing on one side, and rethrows other compare failures', async () => {
    const calls = [];
    const missing = await syncForkRemote({
      origin,
      branch: 'feature',
      exec: scriptedGh([FORK_INFO, httpError(404)], calls),
    });
    assert.strictEqual(missing.status, 'missing-branch');
    assert.strictEqual(missing.branch, 'feature');
    assert.strictEqual(calls.length, 2, 'a 404 is not retried and nothing is merged');
    await assert.rejects(syncForkRemote({ origin, exec: scriptedGh([FORK_INFO, httpError(422)]) }), { status: 422 });
  });

  await t.test('refuses a parent default branch that is not a plain branch name', async () => {
    const info = { ...FORK_INFO, parent: { ...FORK_INFO.parent, default_branch: 'x:main' } };
    await assert.rejects(syncForkRemote({ origin, exec: scriptedGh([info]) }), /refspecs/);
  });
});

test('sync-fork.js - syncOriginFork (create-branch.js step)', async (t) => {
  const gitWithOrigin = (url) => ({ raw: async () => `${url}\n` });
  const capture = () => {
    const out = { logs: [], warnings: [] };
    out.log = (msg) => out.logs.push(msg);
    out.warn = (msg) => out.warnings.push(msg);
    return out;
  };

  await t.test('skips an origin that is not on GitHub or not configured', async () => {
    const exec = async () => assert.fail('gh must not run');
    for (const url of ['/tmp/x.git', '']) {
      const out = capture();
      const result = await syncOriginFork({ git: gitWithOrigin(url), branch: 'main', exec, ...out });
      assert.deepStrictEqual(result, { status: 'skipped', reason: 'not-github' });
      assert.deepStrictEqual([out.logs, out.warnings], [[], []]);
    }
  });

  await t.test('reads the configured origin URL without failing when it is unset', async () => {
    const calls = [];
    const git = {
      raw: async (args) => {
        calls.push(args);
        return '';
      },
    };
    await syncOriginFork({ git, branch: 'main', ...capture() });
    assert.deepStrictEqual(calls, [['config', '--default', '', '--get', 'remote.origin.url']]);
  });

  await t.test('logs a fast-forward and stays quiet when the fork is up to date', async () => {
    const out = capture();
    const git = gitWithOrigin('git@github.com:me/repo.git');
    const synced = await syncOriginFork({
      git,
      branch: 'main',
      exec: scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 2, base_commit: { sha: 'abc' } }, { ref: 'x' }]),
      ...out,
    });
    assert.strictEqual(synced.status, 'synced');
    assert.deepStrictEqual(out.logs, ['Fast-forwarded fork me/repo:main from upstream (2 commit(s)).']);
    const current = await syncOriginFork({
      git,
      branch: 'main',
      exec: scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 0 }]),
      ...out,
    });
    assert.strictEqual(current.status, 'up-to-date');
    assert.strictEqual(out.logs.length, 1);
    assert.deepStrictEqual(out.warnings, []);
  });

  await t.test('stays quiet for a base branch that upstream does not have', async () => {
    const out = capture();
    const result = await syncOriginFork({
      git: gitWithOrigin('git@github.com:me/repo.git'),
      branch: 'feature',
      exec: scriptedGh([FORK_INFO, httpError(404)]),
      ...out,
    });
    assert.strictEqual(result.status, 'missing-branch');
    assert.deepStrictEqual([out.logs, out.warnings], [[], []]);
  });

  await t.test('warns and skips when gh is missing or not logged in', async () => {
    const git = gitWithOrigin('git@github.com:me/repo.git');
    for (const [error, reason] of [
      [Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }), 'GH_MISSING'],
      [Object.assign(new Error('x'), { stderr: 'You are not logged into any GitHub hosts.' }), 'GH_AUTH'],
    ]) {
      const out = capture();
      const result = await syncOriginFork({ git, branch: 'main', exec: scriptedGh([error]), ...out });
      assert.deepStrictEqual(result, { status: 'skipped', reason });
      assert.match(out.warnings[0], /Could not check whether origin is a fork/);
    }
  });

  await t.test('warns and continues when the sync fails', async () => {
    const out = capture();
    const result = await syncOriginFork({
      git: gitWithOrigin('git@github.com:me/repo.git'),
      branch: 'develop',
      exec: scriptedGh([httpError(404, 'Not Found')]),
      retry: noSleep,
      ...out,
    });
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.error.status, 404);
    assert.match(out.warnings[0], /Could not sync the fork's 'develop' from upstream/);
    assert.match(out.warnings[0], /Continuing from origin\/develop/);
  });

  await t.test('warns and continues when a diverged fork cannot be fast-forwarded', async () => {
    const out = capture();
    const result = await syncOriginFork({
      git: gitWithOrigin('git@github.com:me/repo.git'),
      branch: 'main',
      exec: scriptedGh([FORK_INFO, { ahead_by: 2, behind_by: 1 }]),
      ...out,
    });
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.error.code, 'DIVERGED');
    assert.match(out.warnings[0], /never merges or force-pushes/);
  });

  await t.test('warns instead of throwing when the git config cannot be read', async () => {
    const git = {
      raw: async () => {
        throw new Error('fatal: bad config line 1');
      },
    };
    const out = capture();
    const result = await syncOriginFork({ git, branch: 'main', ...out });
    assert.strictEqual(result.status, 'failed');
    assert.match(out.warnings[0], /bad config line 1/);
  });
});

test('sync-fork.js - URL and tag helpers', async (t) => {
  await t.test('siblingUrl keeps the style of the parsed URL', () => {
    assert.strictEqual(
      siblingUrl(parseGitHubUrl('git@github.com:me/repo.git'), 'acme', 'up'),
      'git@github.com:acme/up.git',
    );
    assert.strictEqual(
      siblingUrl(parseGitHubUrl('https://github.com/me/repo'), 'acme', 'up'),
      'https://github.com/acme/up.git',
    );
  });

  await t.test('parseLsRemoteTags keeps only tags', () => {
    const tags = parseLsRemoteTags('aaa\trefs/tags/v1\nbbb\trefs/heads/main\n\n  ccc refs/tags/v2/rc  \n');
    assert.deepStrictEqual(
      [...tags],
      [
        ['v1', 'aaa'],
        ['v2/rc', 'ccc'],
      ],
    );
  });

  await t.test('parseLsRemoteTags uses the peeled commit of annotated tags in either order', () => {
    const tags = parseLsRemoteTags('t1\trefs/tags/v1\nc1\trefs/tags/v1^{}\nc2\trefs/tags/v2^{}\nt2\trefs/tags/v2\n');
    assert.deepStrictEqual(
      [...tags],
      [
        ['v1', 'c1'],
        ['v2', 'c2'],
      ],
    );
  });

  await t.test('assertUrlsAre accepts the repository in any GitHub URL style', () => {
    const urls = ['git@github.com:me/repo.git', 'https://tok@github.com/Me/Repo'];
    assert.doesNotThrow(() => assertUrlsAre(urls, { owner: 'me', repo: 'repo' }, 'x', 'y'));
  });

  await t.test('assertUrlsAre lists every other URL, without credentials', () => {
    const urls = ['git@github.com:me/repo.git', 'git@github.com:acme/repo.git', 'https://me:s3cret@example.com/x'];
    assert.throws(
      () => assertUrlsAre(urls, { owner: 'me', repo: 'repo' }, 'origin fetches from', 'Check it.'),
      (err) => {
        assert.strictEqual(
          err.message,
          'origin fetches from git@github.com:acme/repo.git, https://***@example.com/x, not me/repo. Check it.',
        );
        return true;
      },
    );
  });

  await t.test('redact hides URL credentials but keeps the SSH git user', () => {
    assert.strictEqual(
      redact('git ls-remote https://me:tok@github.com/a/b.git and http://tok@host/x'),
      'git ls-remote https://***@github.com/a/b.git and http://***@host/x',
    );
    assert.strictEqual(
      redact('ssh://git@github.com/a/b.git git@github.com:a/b.git'),
      'ssh://git@github.com/a/b.git git@github.com:a/b.git',
    );
    assert.strictEqual(redact(undefined), '');
  });
});

test('sync-fork.js - syncFork with real repositories', async (t) => {
  await t.test('fast-forwards the fork, origin/main and the checked-out main', async () => {
    const setup = await makeForkSetup();
    const head = await advanceUpstream(setup);
    const calls = [];
    const result = await syncFork({ git: setup.git, exec: fakeGh(setup, { calls }), retry: noSleep });
    assert.deepStrictEqual(result, {
      status: 'synced',
      fork: { owner: 'me', repo: 'repo' },
      upstream: { owner: 'acme', repo: 'repo' },
      branch: 'main',
      behind: 1,
      local: 'updated',
    });
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), head);
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'HEAD'), head);
    assert.deepStrictEqual(calls[2], [
      '-X',
      'PATCH',
      'repos/me/repo/git/refs/heads/main',
      '-f',
      `sha=${head}`,
      '-F',
      'force=false',
    ]);
  });

  await t.test('stops without changes when the fork gains a commit between compare and update', async () => {
    const setup = await makeForkSetup();
    await advanceUpstream(setup);
    const gh = fakeGh(setup);
    let forkHead;
    const exec = async (cmd, args) => {
      if (args.some((a) => a.includes('/git/refs/heads/'))) {
        await commitFile(setup.clone, 'late.txt', 'late\n', 'pushed during the sync');
        runGit(setup.clone, 'push', '-q', 'origin', 'HEAD:main');
        forkHead = runGit(setup.clone, 'rev-parse', 'HEAD');
      }
      return gh(cmd, args);
    };
    await assert.rejects(syncFork({ git: setup.git, exec, retry: noSleep }), {
      code: 'DIVERGED',
      message: /me\/repo:main has new commit\(s\)/,
    });
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), forkHead);
  });

  await t.test('updates origin/main even when remote.origin.fetch does not cover it', async () => {
    const setup = await makeForkSetup();
    runGit(setup.clone, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
    const head = await advanceUpstream(setup);
    const result = await syncFork({ git: setup.git, exec: fakeGh(setup), retry: noSleep });
    assert.strictEqual(result.local, 'updated');
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'origin/main'), head);
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'HEAD'), head);
  });

  await t.test('fast-forwards a local main that is not checked out', async () => {
    const setup = await makeForkSetup();
    runGit(setup.clone, 'checkout', '-q', '-b', 'feature');
    const head = await advanceUpstream(setup);
    const result = await syncFork({ git: setup.git, branch: 'main', exec: fakeGh(setup), retry: noSleep });
    assert.strictEqual(result.local, 'updated');
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'main'), head);
    assert.strictEqual(runGit(setup.clone, 'branch', '--show-current'), 'feature');
  });

  await t.test('reports an up-to-date fork without updating its branch', async () => {
    const setup = await makeForkSetup();
    const calls = [];
    const result = await syncFork({ git: setup.git, exec: fakeGh(setup, { calls }), retry: noSleep });
    assert.strictEqual(result.status, 'up-to-date');
    assert.strictEqual(result.behind, 0);
    assert.strictEqual(result.local, 'unchanged');
    assert.strictEqual(calls.length, 2);
  });

  await t.test('ignores a local branch nested below the synced one', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'push', '-q', setup.fork, 'HEAD:refs/heads/release/v1');
    runGit(setup.clone, 'checkout', '-q', '-b', 'release/v1/hotfix');
    await commitFile(setup.clone, 'hotfix.txt', 'h\n', 'hotfix');
    const hotfix = runGit(setup.clone, 'rev-parse', 'HEAD');
    const result = await syncFork({ git: setup.git, branch: 'release/v1', exec: fakeGh(setup), retry: noSleep });
    assert.strictEqual(result.local, 'absent');
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'release/v1/hotfix'), hotfix);
  });

  await t.test('reports a missing local branch and still updates origin/main', async () => {
    const setup = await makeForkSetup();
    runGit(setup.clone, 'checkout', '-q', '-b', 'feature');
    runGit(setup.clone, 'branch', '-q', '-D', 'main');
    const head = await advanceUpstream(setup);
    const result = await syncFork({ git: setup.git, exec: fakeGh(setup), retry: noSleep });
    assert.strictEqual(result.local, 'absent');
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'origin/main'), head);
  });

  await t.test('refuses to move a local main that has its own commits', async () => {
    const setup = await makeForkSetup();
    await commitFile(setup.clone, 'local.txt', 'mine\n', 'local work');
    const local = runGit(setup.clone, 'rev-parse', 'HEAD');
    await advanceUpstream(setup);
    await assert.rejects(
      syncFork({ git: setup.git, exec: fakeGh(setup), retry: noSleep }),
      /Local 'main' could not be fast-forwarded to origin\/main/,
    );
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'HEAD'), local);
  });

  await t.test('stops without changes when the fork has commits upstream lacks', async () => {
    const setup = await makeForkSetup();
    await commitFile(setup.clone, 'fork-only.txt', 'x\n', 'fork only');
    runGit(setup.clone, 'push', '-q', 'origin', 'HEAD:main');
    const forkHead = runGit(setup.clone, 'rev-parse', 'HEAD');
    await advanceUpstream(setup);
    const calls = [];
    await assert.rejects(syncFork({ git: setup.git, exec: fakeGh(setup, { calls }), retry: noSleep }), {
      code: 'DIVERGED',
      message: /me\/repo:main has 1 commit\(s\) that acme\/repo:main does not/,
    });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), forkHead);
  });

  await t.test('returns early for a repository that is not a fork', async () => {
    const setup = await makeForkSetup();
    const result = await syncFork({ git: setup.git, exec: fakeGh(setup, { info: { fork: false } }), retry: noSleep });
    assert.deepStrictEqual(result, { status: 'not-fork', fork: 'me/repo' });
  });

  await t.test('fails for a branch that the fork or the parent lacks', async () => {
    const setup = await makeForkSetup();
    await assert.rejects(
      syncFork({ git: setup.git, branch: 'feature', exec: scriptedGh([FORK_INFO, httpError(404)]), retry: noSleep }),
      /Branch 'feature' does not exist on both me\/repo and acme\/repo/,
    );
  });

  await t.test('rejects a missing origin, a non-GitHub origin and an invalid branch', async () => {
    const setup = await makeForkSetup();
    const exec = async () => assert.fail('gh must not run');
    await assert.rejects(syncFork({ git: setup.git, branch: 'x:main', exec }), /refspecs/);
    runGit(setup.clone, 'remote', 'set-url', 'origin', setup.fork);
    await assert.rejects(syncFork({ git: setup.git, exec }), /is not a GitHub repository URL/);
    runGit(setup.clone, 'remote', 'set-url', 'origin', 'https://me:s3cret@example.com/me/repo.git');
    await assert.rejects(syncFork({ git: setup.git, exec }), (err) => {
      assert.match(err.message, /origin \(https:\/\/\*\*\*@example\.com\/me\/repo\.git\) is not a GitHub/);
      assert.doesNotMatch(err.message, /s3cret/);
      return true;
    });
    runGit(setup.clone, 'remote', 'remove', 'origin');
    await assert.rejects(syncFork({ git: setup.git, exec }), /Remote 'origin' is not configured/);
  });

  await t.test('refuses an origin that insteadOf rewrites to another repository, before any change', async () => {
    const setup = await makeForkSetup();
    await advanceUpstream(setup);
    const forkHead = runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main');
    const exec = async () => assert.fail('gh must not run');
    // The configured URL is the fork, but git would fetch from the parent
    runGit(setup.clone, 'config', 'url.git@github.com:acme/.insteadOf', 'git@github.com:me/');
    await assert.rejects(
      syncFork({ git: setup.git, exec, retry: noSleep }),
      /^Error: origin fetches from git@github\.com:acme\/repo\.git, not me\/repo\. Check remote\.origin\.url/,
    );
    runGit(setup.clone, 'config', '--unset', 'url.git@github.com:acme/.insteadOf');
    runGit(setup.clone, 'config', 'url.https://me:s3cret@example.com/.insteadOf', 'git@github.com:');
    await assert.rejects(syncFork({ git: setup.git, exec, retry: noSleep }), (err) => {
      assert.match(err.message, /^origin fetches from https:\/\/\*\*\*@example\.com\/me\/repo\.git, not me\/repo/);
      assert.doesNotMatch(err.message, /s3cret/);
      return true;
    });
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), forkHead);
  });

  await t.test('removes credentials from a failed fetch and does not retry a missing repository', async () => {
    const setup = await makeForkSetup();
    await advanceUpstream(setup);
    const url = 'https://me:s3cret@github.com/me/repo.git';
    const calls = [];
    const original = sys.execFileAsync;
    sys.execFileAsync = async (cmd, args) => {
      calls.push(args);
      throw Object.assign(new Error(`Command failed: git fetch ${url}\nfatal: repository '${url}' not found`), {
        code: 128,
        stderr: `fatal: repository '${url}' not found\n`,
        cmd: `git fetch ${url}`,
      });
    };
    try {
      await assert.rejects(syncFork({ git: setup.git, exec: fakeGh(setup), retry: noSleep }), (err) => {
        assert.match(err.message, /repository 'https:\/\/\*\*\*@github\.com\/me\/repo\.git' not found/);
        assert.doesNotMatch(`${err.message}\n${err.stderr}\n${err.cmd}`, /s3cret/);
        return true;
      });
    } finally {
      sys.execFileAsync = original;
    }
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0], 'fetch');
  });

  await t.test('copies missing tags and reports conflicting ones without overwriting', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v0');
    runGit(setup.seed, 'push', '-q', setup.fork, 'v0');
    await advanceUpstream(setup);
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'tag', '-a', 'v2', '-m', 'v2');
    runGit(setup.seed, 'tag', 'v3');
    runGit(setup.seed, 'push', '-q', 'origin', '--tags');
    runGit(setup.clone, 'tag', 'v3');
    runGit(setup.clone, 'push', '-q', 'origin', 'v3');
    const forkV3 = lsRemoteTags(setup.fork).get('v3');

    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(result.tags, { pushed: ['v1', 'v2'], conflicts: ['v3'] });
    const upstreamTags = lsRemoteTags(setup.upstream);
    const forkTags = lsRemoteTags(setup.fork);
    assert.strictEqual(forkTags.get('v1'), upstreamTags.get('v1'));
    assert.strictEqual(forkTags.get('v2'), upstreamTags.get('v2'));
    assert.strictEqual(forkTags.get('v3'), forkV3);
    assert.notStrictEqual(forkV3, upstreamTags.get('v3'));
    assert.strictEqual(tempRefs(setup.clone), '');

    const again = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(again.tags, { pushed: [], conflicts: ['v3'] });
  });

  await t.test('copies a tag that also exists locally with another commit, leaving the local tag', async () => {
    const setup = await makeForkSetup();
    await advanceUpstream(setup);
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    runGit(setup.clone, 'tag', 'v1');
    const localV1 = runGit(setup.clone, 'rev-parse', 'refs/tags/v1');

    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(result.tags, { pushed: ['v1'], conflicts: [] });
    assert.strictEqual(lsRemoteTags(setup.fork).get('v1'), lsRemoteTags(setup.upstream).get('v1'));
    assert.notStrictEqual(lsRemoteTags(setup.fork).get('v1'), localV1);
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'refs/tags/v1'), localV1);
    assert.strictEqual(tempRefs(setup.clone), '');
  });

  await t.test('does not auto-follow fork tags into the clone when fetching the branch', async () => {
    const setup = await makeForkSetup();
    const head = await advanceUpstream(setup);
    // A tag only the fork has, on the commit that the branch fetch brings in
    runGit(setup.seed, 'push', '-q', setup.fork, `${head}:refs/tags/fork-only`);

    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.strictEqual(result.local, 'updated');
    assert.deepStrictEqual(result.tags, { pushed: [], conflicts: [] });
    assert.strictEqual(runGit(setup.clone, 'tag', '--list'), '');
  });

  await t.test('removes the temporary tag refs when the push fails', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    await fs.writeFile(path.join(setup.fork, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await assert.rejects(
      syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep }),
      /pre-receive hook declined/,
    );
    assert.strictEqual(lsRemoteTags(setup.fork).has('v1'), false);
    assert.strictEqual(tempRefs(setup.clone), '');
  });

  await t.test('compares annotated tags by commit, not by tag object', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', '-a', 'v1', '-m', 'upstream v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    runGit(setup.clone, 'tag', '-a', 'v1', '-m', 'fork v1', 'origin/main');
    runGit(setup.clone, 'push', '-q', 'origin', 'v1');
    const forkTag = runGit(setup.fork, 'rev-parse', 'refs/tags/v1');
    assert.notStrictEqual(forkTag, runGit(setup.upstream, 'rev-parse', 'refs/tags/v1'));

    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(result.tags, { pushed: [], conflicts: [] });
    assert.strictEqual(runGit(setup.fork, 'rev-parse', 'refs/tags/v1'), forkTag);
  });

  await t.test('refuses to push tags when a push URL is not the fork, before the branch changes', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    await advanceUpstream(setup);
    const forkHead = runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main');
    const calls = [];
    runGit(setup.clone, 'config', 'remote.origin.pushurl', 'git@github.com:acme/repo.git');
    await assert.rejects(
      syncFork({ git: setup.git, tags: true, exec: fakeGh(setup, { calls }), retry: noSleep }),
      /origin pushes to git@github\.com:acme\/repo\.git, not me\/repo\. Tags are only pushed to the fork/,
    );
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), forkHead);
    assert.deepStrictEqual(calls, [['repos/me/repo']]);
    runGit(setup.clone, 'config', 'remote.origin.pushurl', 'git@github.com:me/repo.git');
    runGit(setup.clone, 'config', '--add', 'remote.origin.pushurl', 'https://me:s3cret@example.com/x.git');
    await assert.rejects(syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep }), (err) => {
      assert.match(err.message, /^origin pushes to https:\/\/\*\*\*@example\.com\/x\.git, not me\/repo/);
      assert.doesNotMatch(err.message, /s3cret/);
      return true;
    });
    assert.strictEqual(lsRemoteTags(setup.fork).has('v1'), false);
  });

  await t.test('refuses to push tags when insteadOf rewriting sends pushes elsewhere', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    // The configured URL is the fork, but git would push to the parent
    runGit(setup.clone, 'config', 'url.git@github.com:acme/.pushInsteadOf', 'git@github.com:me/');
    await assert.rejects(
      syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep }),
      /origin pushes to git@github\.com:acme\/repo\.git, not me\/repo/,
    );
    assert.strictEqual(lsRemoteTags(setup.fork).has('v1'), false);
  });

  await t.test("refuses to copy tags when insteadOf rewrites the parent's URL, before the branch changes", async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    await advanceUpstream(setup);
    const forkHead = runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main');
    const calls = [];
    runGit(setup.clone, 'config', 'url.git@github.com:other/.insteadOf', 'git@github.com:acme/');
    await assert.rejects(
      syncFork({ git: setup.git, tags: true, exec: fakeGh(setup, { calls }), retry: noSleep }),
      /^Error: git@github\.com:acme\/repo\.git is rewritten to git@github\.com:other\/repo\.git, not acme\/repo\./,
    );
    assert.strictEqual(runGit(setup.root, '--git-dir', setup.fork, 'rev-parse', 'main'), forkHead);
    assert.deepStrictEqual(calls, [['repos/me/repo']]);
    assert.strictEqual(lsRemoteTags(setup.fork).has('v1'), false);
  });

  await t.test("leaves another run's temporary refs alone", async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    const other = 'refs/sync-fork/other-run/tags/v0';
    runGit(setup.clone, 'update-ref', other, 'HEAD');
    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(result.tags, { pushed: ['v1'], conflicts: [] });
    assert.strictEqual(tempRefs(setup.clone), other);
  });

  await t.test('pushes tags through a push URL that is the fork', async () => {
    const setup = await makeForkSetup();
    runGit(setup.seed, 'tag', 'v1');
    runGit(setup.seed, 'push', '-q', 'origin', 'v1');
    runGit(setup.clone, 'config', 'remote.origin.pushurl', 'git@github.com:me/repo.git');
    const result = await syncFork({ git: setup.git, tags: true, exec: fakeGh(setup), retry: noSleep });
    assert.deepStrictEqual(result.tags, { pushed: ['v1'], conflicts: [] });
  });

  await t.test("removes credentials from the parent's URL in errors", async () => {
    const setup = await makeForkSetup();
    // Only the parent is rewritten (to a local path), so origin still pushes to GitHub
    runGit(setup.clone, 'config', `url.${setup.root}/nobody/.insteadOf`, 'https://me:s3cret@github.com/nobody/');
    const originUrl = 'https://me:s3cret@github.com/me/repo.git';
    runGit(setup.clone, 'remote', 'set-url', 'origin', originUrl);
    await assert.rejects(
      syncTags({
        git: setup.git,
        origin: parseGitHubUrl(originUrl),
        upstream: { owner: 'nobody', repo: 'missing' },
        retry: noSleep,
      }),
      (err) => {
        assert.match(err.message, /^https:\/\/\*\*\*@github\.com\/nobody\/missing\.git is rewritten to \//);
        assert.doesNotMatch(err.message, /s3cret/);
        return true;
      },
    );
  });

  await t.test('rebases the current branch onto the synced origin/main', async () => {
    const setup = await makeForkSetup();
    runGit(setup.clone, 'checkout', '-q', '-b', 'feature');
    await commitFile(setup.clone, 'feature.txt', 'f\n', 'feature work');
    const head = await advanceUpstream(setup);
    const result = await syncFork({
      git: setup.git,
      rebase: true,
      gpgSign: false,
      exec: fakeGh(setup),
      retry: noSleep,
    });
    assert.strictEqual(result.rebase.status, 'done');
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'HEAD~1'), head);
    assert.strictEqual(runGit(setup.clone, 'branch', '--show-current'), 'feature');
  });

  await t.test('skips the rebase on the synced branch itself and on a detached HEAD', async () => {
    const setup = await makeForkSetup();
    await advanceUpstream(setup);
    const onMain = await syncFork({
      git: setup.git,
      rebase: true,
      gpgSign: false,
      exec: fakeGh(setup),
      retry: noSleep,
    });
    assert.strictEqual(onMain.rebase, undefined);
    runGit(setup.clone, 'checkout', '-q', '--detach');
    await advanceUpstream(setup, 'c.txt');
    const detached = await syncFork({
      git: setup.git,
      rebase: true,
      gpgSign: false,
      exec: fakeGh(setup),
      retry: noSleep,
    });
    assert.strictEqual(detached.rebase, undefined);
    assert.strictEqual(detached.local, 'updated');
  });
});

test('sync-fork.js - formatting and arguments', async (t) => {
  const base = {
    fork: { owner: 'me', repo: 'repo' },
    upstream: { owner: 'acme', repo: 'repo' },
    branch: 'main',
  };

  await t.test('formatSyncResult describes every outcome', () => {
    assert.strictEqual(
      formatSyncResult({ status: 'not-fork', fork: 'me/repo' }),
      'origin (me/repo) is not a fork; nothing to sync.',
    );
    const full = formatSyncResult({
      ...base,
      status: 'synced',
      behind: 2,
      local: 'updated',
      tags: { pushed: ['v1', 'v2'], conflicts: ['v3'] },
      rebase: { status: 'done', onto: 'origin/main', conflicts: [] },
    });
    assert.match(full, /^✅ Fast-forwarded me\/repo:main to acme\/repo:main \(2 commit\(s\)\)\.$/m);
    assert.match(full, /^Local 'main' fast-forwarded to origin\/main\.$/m);
    assert.match(full, /^Copied 2 tag\(s\) to me\/repo: v1, v2\.$/m);
    assert.match(full, /Tags on both with different commits \(left unchanged\): v3\./);
    assert.match(full, /Rebase complete onto 'origin\/main'/);

    const current = formatSyncResult({
      ...base,
      status: 'up-to-date',
      local: 'unchanged',
      tags: { pushed: [], conflicts: [] },
    });
    assert.strictEqual(
      current,
      "✅ me/repo:main already matches acme/repo:main.\nLocal 'main' was already up to date.\nme/repo already has every acme/repo tag.",
    );
    assert.match(formatSyncResult({ ...base, status: 'up-to-date', local: 'absent' }), /There is no local 'main'/);
  });

  await t.test('parseSyncForkArgs reads flags and an optional branch', () => {
    assert.deepStrictEqual(parseSyncForkArgs(), {
      help: false,
      json: false,
      tags: false,
      rebase: false,
      gpgSign: true,
    });
    assert.deepStrictEqual(parseSyncForkArgs(['release/v1', '--tags', '--rebase', '--no-gpg-sign', '--json']), {
      help: false,
      json: true,
      tags: true,
      rebase: true,
      gpgSign: false,
      branch: 'release/v1',
    });
    assert.strictEqual(parseSyncForkArgs(['-h']).help, true);
    assert.strictEqual(parseSyncForkArgs(['--help']).help, true);
  });

  await t.test('parseSyncForkArgs rejects unknown options, extra arguments and refspecs', () => {
    assert.throws(() => parseSyncForkArgs(['--force']), /Unknown option '--force'/);
    assert.throws(() => parseSyncForkArgs(['main', 'dev']), /Unexpected argument 'dev'/);
    assert.throws(() => parseSyncForkArgs(['x:main']), /refspecs/);
  });
});

test('sync-fork.js - CLI', async (t) => {
  /** Puts a fake `gh` on PATH that answers like GitHub for the fork setup. */
  async function withFakeGh(setup) {
    const bin = path.join(setup.root, 'bin');
    await fs.mkdir(bin);
    const scenario = { info: FORK_INFO, upstream: setup.upstream, fork: setup.fork };
    await fs.writeFile(path.join(bin, 'scenario.json'), JSON.stringify(scenario));
    await fs.writeFile(
      path.join(bin, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const s = JSON.parse(fs.readFileSync(path.join(__dirname, 'scenario.json'), 'utf8'));
const git = (...args) => execFileSync('git', ['--git-dir', s.fork, ...args], { encoding: 'utf8' }).trim();
const args = process.argv.slice(2);
const endpoint = args.find((a) => a.startsWith('repos/'));
let out = s.info;
if (endpoint.includes('/git/refs/heads/')) {
  const sha = args.find((a) => a.startsWith('sha=')).slice(4);
  execFileSync('git', ['--git-dir', s.upstream, 'push', '-q', s.fork, sha + ':refs/heads/main']);
  out = { ref: 'refs/heads/main', object: { sha } };
} else if (endpoint.includes('/compare/')) {
  git('fetch', '-q', '--no-tags', s.upstream, '+main:refs/compare/upstream');
  const [behind, ahead] = git('rev-list', '--left-right', '--count', 'refs/compare/upstream...main').split(/\\s+/);
  out = { ahead_by: Number(ahead), behind_by: Number(behind), base_commit: { sha: git('rev-parse', 'refs/compare/upstream') } };
}
process.stdout.write(JSON.stringify(out));
`,
      { mode: 0o755 },
    );
    return { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  }

  await t.test('prints help and rejects an unknown option', async () => {
    const { stdout } = await execFileAsync('node', [SCRIPT, '--help']);
    assert.match(stdout, /^Usage: sync-fork\.js/);
    await assert.rejects(execFileAsync('node', [SCRIPT, '--force']), (err) => {
      assert.strictEqual(err.code, 1);
      assert.match(err.stderr, /Unknown option '--force'/);
      return true;
    });
  });

  await t.test('fails clearly for an origin that is not on GitHub', async () => {
    const setup = await makeForkSetup();
    runGit(setup.clone, 'remote', 'set-url', 'origin', setup.fork);
    await assert.rejects(execFileAsync('node', [SCRIPT], { cwd: setup.clone }), (err) => {
      assert.strictEqual(err.code, 1);
      assert.match(err.stderr, /is not a GitHub repository URL/);
      return true;
    });
  });

  await t.test('syncs the fork and prints text or JSON', async () => {
    const setup = await makeForkSetup();
    const env = await withFakeGh(setup);
    const head = await advanceUpstream(setup);
    const { stdout } = await execFileAsync('node', [SCRIPT], { cwd: setup.clone, env });
    assert.match(stdout, /Fast-forwarded me\/repo:main to acme\/repo:main \(1 commit\(s\)\)/);
    assert.strictEqual(runGit(setup.clone, 'rev-parse', 'HEAD'), head);
    const json = JSON.parse((await execFileAsync('node', [SCRIPT, '--json'], { cwd: setup.clone, env })).stdout);
    assert.strictEqual(json.status, 'up-to-date');
  });

  await t.test('exits 1 when the rebase stops on a conflict', async () => {
    const setup = await makeForkSetup();
    const env = await withFakeGh(setup);
    runGit(setup.clone, 'checkout', '-q', '-b', 'feature');
    await commitFile(setup.clone, 'a.txt', 'feature\n', 'feature edit');
    await advanceUpstream(setup, 'a.txt', 'upstream\n');
    await assert.rejects(
      execFileAsync('node', [SCRIPT, '--rebase', '--no-gpg-sign'], { cwd: setup.clone, env }),
      (err) => {
        assert.strictEqual(err.code, 1);
        assert.match(err.stdout, /Fast-forwarded me\/repo:main/);
        assert.match(err.stdout, /a\.txt/);
        return true;
      },
    );
  });
});
