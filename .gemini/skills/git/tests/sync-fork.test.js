import assert from 'node:assert';
import test from 'node:test';
import { GH_TIMEOUT_MS, ghApi, ghError, parseGitHubUrl, syncForkRemote, syncOriginFork } from '../scripts/sync-fork.js';

// GitHub is faked through the `exec` seam, so no test touches the network.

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

  await t.test('compares and syncs the requested branch, accepting merge_type none', async () => {
    const calls = [];
    const exec = scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 3 }, { merge_type: 'none' }], calls);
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
      'POST',
      'repos/me/repo/merge-upstream',
      '-f',
      'branch=release/v1',
    ]);
  });

  await t.test("defaults to the parent's default branch and skips merge-upstream when up to date", async () => {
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
    assert.strictEqual(calls.length, 2, 'merge-upstream is never called');
  });

  await t.test('rejects a sync that GitHub did not do as a fast-forward', async () => {
    const exec = scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 1 }, { merge_type: 'merge' }]);
    await assert.rejects(syncForkRemote({ origin, exec }), /with a 'merge' instead of a fast-forward/);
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
      exec: scriptedGh([FORK_INFO, { ahead_by: 0, behind_by: 2 }, { merge_type: 'fast-forward' }]),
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
