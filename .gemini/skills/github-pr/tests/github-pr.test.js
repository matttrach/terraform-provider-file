import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { URL } from 'node:url';
import {
  assertPrUrlRepo,
  describePrLookup,
  GH_TIMEOUT_MS,
  getCurrentBranch,
  getCurrentPRNumber,
  getHeadOwner,
  looksLikeUrl,
  getOctokit,
  getRepoDetails,
  isOptionLike,
  isPrUrl,
  parsePrTarget,
  parsePrUrl,
  sys,
  wrapGraphqlWithFallback,
  hasPartialData,
  isGraphqlMutation,
} from '../scripts/auth.js';
import { createPR, parseCreateArgs } from '../scripts/create_pr.js';
import {
  FIND_PR_FALLBACK_MAX_PAGES,
  findPR,
  formatPR,
  listPRFiles,
  parseFindArgs,
  runCli,
  summarizePR,
} from '../scripts/find_pr.js';
import {
  hideResolvedCopilotReviews,
  isCopilotReview,
  minimizeComment,
  parseHideArgs,
} from '../scripts/hide_copilot_review.js';
import { isGraphqlAuthError, readComments } from '../scripts/read_comments.js';
import {
  chunkCycles,
  closeThread,
  filterActionable,
  isWindowsComment,
  normalizeThreads,
  parseRemediateArgs,
} from '../scripts/remediate_pr.js';
import { parseReplyArgs, replyComment } from '../scripts/reply-comment.js';
import { parseResolveArgs, resolveThread } from '../scripts/resolve_comment.js';
import { parseRespondArgs, respondComment } from '../scripts/respond_comment.js';
import {
  parseUpdateArgs,
  printHelp as printUpdateHelp,
  runCli as runUpdateCli,
  setDraftState,
  updatePR,
} from '../scripts/update_pr.js';

/**
 * Mocks obj[name] for test context t, restoring any existing mock first. Node restores
 * repeated mocks of one method in creation order, so stacking them would leave an earlier
 * mock installed after the test ends and leak it into later tests.
 */
function mockMethod(t, obj, name, ...rest) {
  obj[name]?.mock?.restore();
  return t.mock.method(obj, name, ...rest);
}

// Retry options that skip the backoff waits so retried calls stay fast
const NO_WAIT = { sleep: async () => {} };

test('github-pr skill - getRepoDetails unit tests', async (t) => {
  await t.test('resolves owner and repo from GH_REPO env variable', async () => {
    const originalGhRepo = process.env.GH_REPO;
    try {
      process.env.GH_REPO = 'custom-org/custom-repo';
      const details = await getRepoDetails();
      assert.deepStrictEqual(details, { owner: 'custom-org', repo: 'custom-repo' });
    } finally {
      if (originalGhRepo !== undefined) {
        process.env.GH_REPO = originalGhRepo;
      } else {
        delete process.env.GH_REPO;
      }
    }
  });

  await t.test('resolves owner and repo from GITHUB_REPOSITORY env variable', async () => {
    const originalGhRepo = process.env.GH_REPO;
    const originalGithubRepo = process.env.GITHUB_REPOSITORY;
    try {
      delete process.env.GH_REPO;
      process.env.GITHUB_REPOSITORY = 'upstream-org/upstream-repo';
      const details = await getRepoDetails();
      assert.deepStrictEqual(details, { owner: 'upstream-org', repo: 'upstream-repo' });
    } finally {
      if (originalGhRepo !== undefined) {
        process.env.GH_REPO = originalGhRepo;
      } else {
        delete process.env.GH_REPO;
      }
      if (originalGithubRepo !== undefined) {
        process.env.GITHUB_REPOSITORY = originalGithubRepo;
      } else {
        delete process.env.GITHUB_REPOSITORY;
      }
    }
  });
});

test('github-pr skill - getCurrentPRNumber unit tests', async (t) => {
  await t.test('resolves PR number by matching branch in open pulls', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/skill-update\n' };
      }
      return { stdout: '' };
    });

    const mockOctokit = {
      rest: {
        pulls: {
          list: async () => ({
            data: [
              { number: 101, head: { ref: 'main' } },
              { number: 448, head: { ref: 'feature/skill-update' } },
            ],
          }),
        },
      },
    };

    const originalGhRepo = process.env.GH_REPO;
    try {
      process.env.GH_REPO = 'testowner/testrepo';
      const num = await getCurrentPRNumber(mockOctokit);
      assert.strictEqual(num, 448);
    } finally {
      if (originalGhRepo !== undefined) {
        process.env.GH_REPO = originalGhRepo;
      } else {
        delete process.env.GH_REPO;
      }
    }
  });

  await t.test('uses provided repoDetails parameter directly', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/skill-update\n' };
      }
      return { stdout: '' };
    });

    let capturedParams = null;
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            capturedParams = params;
            return {
              data: [{ number: 777, head: { ref: 'feature/skill-update' } }],
            };
          },
        },
      },
    };

    const num = await getCurrentPRNumber(mockOctokit, { owner: 'explicit-owner', repo: 'explicit-repo' });
    assert.strictEqual(num, 777);
    assert.strictEqual(capturedParams.owner, 'explicit-owner');
    assert.strictEqual(capturedParams.repo, 'explicit-repo');
  });

  // Remote URLs answer 'git remote get-url [--push] <name>'; pushUrls (like remote.<name>.pushurl)
  // apply only with --push, which falls back to the fetch URL as git does.
  const mockRemotes =
    (config, urls, pushUrls = {}) =>
    async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'config') {
        if (config[args[2]] === undefined) {
          throw new Error('unset');
        }
        return { stdout: `${config[args[2]]}\n` };
      }
      if (cmd === 'git' && args[0] === 'remote' && args[1] === 'get-url') {
        const name = args.at(-1);
        const url = (args.includes('--push') && pushUrls[name]) || urls[name];
        if (!url) {
          throw new Error(`No such remote '${name}'`);
        }
        return { stdout: `${url}\n` };
      }
      return { stdout: '' };
    };

  await t.test('getHeadOwner prefers the branch pushRemote, then remote.pushDefault, then origin', async () => {
    const urls = {
      origin: 'git@github.com:me/repo.git',
      upstream: 'https://github.com/org/repo.git',
      fork: 'git@github.com:alt-me/repo.git',
      shared: 'https://github.com/team/repo',
    };
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.pushRemote': 'fork', 'remote.pushDefault': 'shared' }, urls),
    );
    assert.strictEqual(await getHeadOwner('feat'), 'alt-me');
    assert.strictEqual(await getHeadOwner(), 'team', 'no branch skips the per-branch lookup');

    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'branch.feat.remote': 'upstream' }, urls));
    assert.strictEqual(await getHeadOwner('feat'), 'me', 'the tracking remote is ignored in favor of origin');

    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'remote.pushDefault': 'missing' }, { upstream: urls.upstream }));
    assert.strictEqual(await getHeadOwner('feat'), 'org', 'falls back past missing remotes to upstream');

    // `git push -u upstream feat` records the same-named branch as the merge ref
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.remote': 'upstream', 'branch.feat.merge': 'refs/heads/feat' }, urls),
    );
    assert.strictEqual(await getHeadOwner('feat'), 'org', 'a branch pushed with -u is matched where it was pushed');
    // switch-branch.js tracks upstream/feat, but push.js only ever pushes to the fork origin
    assert.strictEqual(
      await getHeadOwner('feat', { targetOwner: 'org' }),
      'me',
      'a fork origin wins over a same-named branch of the target repository',
    );
    assert.strictEqual(
      await getHeadOwner('feat', { targetOwner: 'someone-else' }),
      'org',
      'a same-named branch of a non-target remote is still where it was pushed',
    );
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.remote': 'upstream', 'branch.feat.merge': 'refs/heads/main' }, urls),
    );
    assert.strictEqual(
      await getHeadOwner('feat'),
      'me',
      'a branch created from upstream/main is still pushed to origin',
    );

    mockMethod(t, sys, 'execFileAsync', mockRemotes({}, {}));
    assert.strictEqual(await getHeadOwner('feat'), '');
  });

  await t.test('getHeadOwner uses the push URL when the remote has one', async () => {
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({}, { origin: 'https://github.com/org/repo.git' }, { origin: 'git@github.com:me/repo.git' }),
    );
    assert.strictEqual(await getHeadOwner('feat'), 'me');
  });

  await t.test('getHeadOwner parses a push setting that holds a URL instead of a remote name', async () => {
    const urls = { origin: 'git@github.com:me/repo.git' };
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.pushRemote': 'git@github.com:pushme/repo.git' }, urls),
    );
    assert.strictEqual(await getHeadOwner('feat'), 'pushme');
    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'remote.pushDefault': 'https://github.com/team/repo' }, urls));
    assert.strictEqual(await getHeadOwner('feat'), 'team');
    // A trailing slash is still a valid URL
    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'remote.pushDefault': 'https://github.com/team/repo/' }, urls));
    assert.strictEqual(await getHeadOwner('feat'), 'team');
  });

  await t.test('getHeadOwner looks up a remote whose name contains a slash instead of parsing it', async () => {
    const urls = { origin: 'git@github.com:me/repo.git', 'team/fork': 'git@github.com:alt/repo.git' };
    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'branch.feat.pushRemote': 'team/fork' }, urls));
    assert.strictEqual(await getHeadOwner('feat'), 'alt');
    // A remote URL with a trailing slash parses too
    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.pushRemote': 'fork' }, { ...urls, fork: 'https://github.com/slashy/repo.git/' }),
    );
    assert.strictEqual(await getHeadOwner('feat'), 'slashy');
  });

  await t.test('looksLikeUrl tells URLs apart from remote names', () => {
    for (const url of [
      'https://github.com/o/r',
      'ssh://git@github.com/o/r.git',
      'git@github.com:o/r.git',
      'github.com:o/r',
      '/srv/git/r.git',
      './r.git',
    ]) {
      assert.strictEqual(looksLikeUrl(url), true, url);
    }
    for (const name of ['origin', 'team/fork', 'a/b/c']) {
      assert.strictEqual(looksLikeUrl(name), false, name);
    }
  });

  await t.test('getHeadOwner uses a fork tracking remote only when origin is the target repository', async () => {
    const urls = {
      origin: 'https://github.com/org/repo.git',
      myfork: 'git@github.com:me/repo.git',
      upstream: 'https://github.com/org/repo.git',
    };
    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'branch.feat.remote': 'myfork' }, urls));
    assert.strictEqual(await getHeadOwner('feat', { targetOwner: 'org' }), 'me', 'gh-fork style setup');
    assert.strictEqual(await getHeadOwner('feat', { targetOwner: 'ORG' }), 'me', 'owner comparison ignores case');
    assert.strictEqual(await getHeadOwner('feat'), 'org', 'without a target owner the tracking remote is ignored');

    mockMethod(t, sys, 'execFileAsync', mockRemotes({ 'branch.feat.remote': 'upstream' }, urls));
    assert.strictEqual(
      await getHeadOwner('feat', { targetOwner: 'org' }),
      'org',
      'tracking the base repo changes nothing',
    );

    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.remote': 'myfork' }, { ...urls, origin: 'git@github.com:you/repo.git' }),
    );
    assert.strictEqual(await getHeadOwner('feat', { targetOwner: 'org' }), 'you', 'a fork origin still wins');

    mockMethod(
      t,
      sys,
      'execFileAsync',
      mockRemotes({ 'branch.feat.remote': 'myfork', 'branch.feat.pushRemote': 'upstream' }, urls),
    );
    assert.strictEqual(await getHeadOwner('feat', { targetOwner: 'org' }), 'org', 'explicit push config wins');
  });

  await t.test('getCurrentPRNumber finds a PR pushed to a fork tracking remote when origin is upstream', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feat\n' };
      }
      return mockRemotes(
        { 'branch.feat.remote': 'myfork' },
        { origin: 'https://github.com/org/repo.git', myfork: 'git@github.com:me/repo.git' },
      )(cmd, args);
    });
    let capturedParams = null;
    const mockOctokit = {
      paginate: async (endpoint, params) => {
        capturedParams = params;
        return [{ number: 31, head: { ref: 'feat', repo: { owner: { login: 'me' } } } }];
      },
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), 31);
    assert.strictEqual(capturedParams.head, 'me:feat');
  });

  await t.test('getCurrentPRNumber follows a refs/pull/<n>/head tracking ref from gh pr checkout', async () => {
    const config = { 'branch.pr-branch.remote': 'upstream', 'branch.pr-branch.merge': 'refs/pull/77/head' };
    const urls = { origin: 'git@github.com:me/repo.git', upstream: 'https://github.com/org/repo.git' };
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'pr-branch\n' };
      }
      return mockRemotes(config, urls)(cmd, args);
    });
    let state = 'open';
    const requested = [];
    const mockOctokit = {
      paginate: async () => [],
      rest: {
        pulls: {
          list: async () => ({ data: [] }),
          get: async (params) => {
            requested.push(params);
            return { data: { number: params.pull_number, state } };
          },
        },
      },
    };
    // The local branch name matches no PR head, so only the tracking ref can find it
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), 77);
    assert.deepStrictEqual(requested[0], { owner: 'org', repo: 'repo', pull_number: 77 });

    state = 'closed';
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), null);

    // A pull ref of some other repository says nothing about PRs on the target
    state = 'open';
    requested.length = 0;
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'other', repo: 'repo' }), null);
    assert.strictEqual(requested.length, 0);

    // A tracked PR number that does not exist falls through to the branch-name lookup
    const withGet = (get, pulls = []) => ({
      paginate: async () => pulls,
      rest: { pulls: { list: async () => ({ data: pulls }), get } },
    });
    const notFound = async () => {
      throw Object.assign(new Error('Not Found'), { status: 404 });
    };
    const named = [{ number: 78, head: { ref: 'pr-branch' } }];
    assert.strictEqual(await getCurrentPRNumber(withGet(notFound, named), { owner: 'org', repo: 'repo' }), 78);
    // Any other failure is still reported, not hidden behind the name lookup
    let serverCalls = 0;
    const serverError = async () => {
      serverCalls++;
      throw Object.assign(new Error('Server Error'), { status: 502 });
    };
    await assert.rejects(
      getCurrentPRNumber(withGet(serverError, named), { owner: 'org', repo: 'repo' }, { retry: NO_WAIT }),
      /Server Error/,
    );
    // A 502 is transient, so it is retried before it is reported
    assert.strictEqual(serverCalls, 4);
  });

  await t.test('getCurrentPRNumber retries transient PR lookup and gh fallback failures', async () => {
    const config = { 'branch.pr-branch.remote': 'upstream', 'branch.pr-branch.merge': 'refs/pull/77/head' };
    const urls = { origin: 'git@github.com:org/repo.git', upstream: 'https://github.com/org/repo.git' };
    const ghCalls = [];
    let ghFailures = 0;
    let ghResult = null;
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'pr-branch\n' };
      }
      if (cmd === 'gh') {
        ghCalls.push(args);
        if (ghFailures > 0) {
          ghFailures--;
          throw Object.assign(new Error('Command failed: gh pr view'), { stderr: 'HTTP 502: Bad Gateway' });
        }
        if (ghResult instanceof Error) {
          throw ghResult;
        }
        return { stdout: JSON.stringify(ghResult) };
      }
      return mockRemotes(config, urls)(cmd, args);
    });
    const repoDetails = { owner: 'org', repo: 'repo' };

    // The tracked PR lookup retries a transient failure
    let getCalls = 0;
    const flaky = {
      paginate: async () => [],
      rest: {
        pulls: {
          list: async () => ({ data: [] }),
          get: async (params) => {
            getCalls++;
            if (getCalls === 1) {
              throw Object.assign(new Error('Service Unavailable'), { status: 503 });
            }
            return { data: { number: params.pull_number, state: 'open' } };
          },
        },
      },
    };
    assert.strictEqual(await getCurrentPRNumber(flaky, repoDetails, { retry: NO_WAIT }), 77);
    assert.strictEqual(getCalls, 2);
    assert.strictEqual(ghCalls.length, 0);

    // With no API match, the gh fallback retries a transient failure
    const empty = {
      paginate: async () => [],
      rest: {
        pulls: {
          list: async () => ({ data: [] }),
          get: async () => ({ data: { number: 77, state: 'closed' } }),
        },
      },
    };
    ghFailures = 1;
    ghResult = { number: 5, state: 'OPEN', headRepositoryOwner: { login: 'org' } };
    assert.strictEqual(await getCurrentPRNumber(empty, repoDetails, { retry: NO_WAIT }), 5);
    assert.strictEqual(ghCalls.length, 2);

    // A gh failure that is not transient is tried once
    ghCalls.length = 0;
    ghResult = Object.assign(new Error('Command failed: gh pr view'), {
      stderr: 'no pull requests found for branch "pr-branch"',
    });
    assert.strictEqual(await getCurrentPRNumber(empty, repoDetails, { retry: NO_WAIT }), null);
    assert.strictEqual(ghCalls.length, 1);
  });

  await t.test('getCurrentPRNumber reads other head owner fields and works without a client', async () => {
    let ghStdout = '';
    let remotes = { origin: 'git@github.com:me/repo.git' };
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feat\n' };
      }
      if (cmd === 'git' && args.includes('--show-toplevel')) {
        return { stdout: '/tmp/not-a-checkout\n' };
      }
      if (cmd === 'gh') {
        return { stdout: args[0] === 'auth' ? '' : ghStdout };
      }
      return mockRemotes({}, remotes)(cmd, args);
    });
    const repoDetails = { owner: 'org', repo: 'repo', headOwner: 'me' };
    const listing = (pull) => ({ rest: { pulls: { list: async () => ({ data: [pull] }) } } });

    // The head owner comes from the head user, then from an owner:branch label
    assert.strictEqual(
      await getCurrentPRNumber(listing({ number: 1, head: { ref: 'feat', user: { login: 'me' } } }), repoDetails),
      1,
    );
    assert.strictEqual(
      await getCurrentPRNumber(listing({ number: 2, head: { ref: 'feat', label: 'ME:feat' } }), repoDetails),
      2,
    );
    // A head without a known owner still matches; one with another owner does not
    assert.strictEqual(
      await getCurrentPRNumber(listing({ number: 3, head: { ref: 'feat', label: 'feat' } }), repoDetails),
      3,
    );
    assert.strictEqual(await getCurrentPRNumber(listing({ number: 4, head: { ref: 'feat' } }), repoDetails), 4);
    assert.strictEqual(
      await getCurrentPRNumber(listing({ number: 5, head: { ref: 'feat', user: { login: 'other' } } }), repoDetails),
      null,
    );

    // A page without data ends the listing
    const noData = { rest: { pulls: { list: async () => ({}) } } };
    assert.strictEqual(await getCurrentPRNumber(noData, repoDetails), null);

    // Without a client or a token, the gh fallback still finds the PR
    const names = ['GITHUB_TOKEN', 'GH_TOKEN', 'GH_REPO', 'GITHUB_REPOSITORY'];
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    try {
      for (const name of names) {
        delete process.env[name];
      }
      ghStdout = JSON.stringify({ number: 9, state: 'OPEN', headRepositoryOwner: { login: 'me' } });
      assert.strictEqual(await getCurrentPRNumber(null, { owner: 'org', repo: 'repo' }), 9);

      // A client is created from the token; an unknown repository leaves the lookup to gh
      process.env.GITHUB_TOKEN = 'test-token';
      remotes = {};
      assert.strictEqual(await getCurrentPRNumber(null, null), 9);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  await t.test('getCurrentPRNumber filters by the owner of the branch push remote', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feat\n' };
      }
      return mockRemotes(
        { 'branch.feat.pushRemote': 'fork' },
        { origin: 'git@github.com:me/repo.git', fork: 'git@github.com:alt-me/repo.git' },
      )(cmd, args);
    });
    let capturedParams = null;
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            capturedParams = params;
            return { data: [{ number: 12, head: { ref: 'feat', repo: { owner: { login: 'alt-me' } } } }] };
          },
        },
      },
    };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), 12);
    assert.strictEqual(capturedParams.head, 'alt-me:feat');
  });

  await t.test('describePrLookup reports a failed lookup instead of throwing', async () => {
    assert.strictEqual(await describePrLookup(async () => 470), '#470');
    assert.strictEqual(await describePrLookup(async () => null), 'None detected');
    assert.strictEqual(
      await describePrLookup(async () => {
        throw new Error('Bad credentials');
      }),
      'Lookup failed (Bad credentials)',
    );
  });

  await t.test('getCurrentBranch retrieves branch name from git', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/ci-skills\n' };
      }
      return { stdout: '' };
    });

    const branch = await getCurrentBranch();
    assert.strictEqual(branch, 'feature/ci-skills');
  });

  await t.test('getCurrentPRNumber uses paginate when available', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/paginated-branch\n' };
      }
      return { stdout: '' };
    });

    let paginateCalled = false;
    const mockOctokit = {
      paginate: async (endpoint, params) => {
        paginateCalled = true;
        assert.strictEqual(params.state, 'open');
        return [
          { number: 101, head: { ref: 'other-branch' } },
          { number: 102, head: { ref: 'feature/paginated-branch' } },
        ];
      },
      rest: {
        pulls: {
          list: async () => {
            throw new Error('Should have called octokit.paginate');
          },
        },
      },
    };

    const num = await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' });
    assert.strictEqual(paginateCalled, true);
    assert.strictEqual(num, 102);
  });

  await t.test('constrains match to head owner when fork PR shares branch name', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/shared-branch\n' };
      }
      if (cmd === 'git' && args.includes('get-url') && args.includes('origin')) {
        return { stdout: 'git@github.com:myfork/terraform-provider-file.git\n' };
      }
      return { stdout: '' };
    });

    const mockOctokit = {
      rest: {
        pulls: {
          list: async () => ({
            data: [
              { number: 101, head: { ref: 'feature/shared-branch', repo: { owner: { login: 'otherfork' } } } },
              { number: 202, head: { ref: 'feature/shared-branch', repo: { owner: { login: 'myfork' } } } },
            ],
          }),
        },
      },
    };

    const num = await getCurrentPRNumber(mockOctokit, { owner: 'upstream-org', repo: 'upstream-repo' });
    assert.strictEqual(num, 202);
  });

  await t.test('paginates pulls.list beyond page 1 when octokit.paginate is unavailable', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/page2-branch\n' };
      }
      return { stdout: '' };
    });

    const queriedPages = [];
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            queriedPages.push(params.page);
            if (params.page === 1) {
              const fullPage = Array.from({ length: 100 }, (_, i) => ({
                number: i + 1,
                head: { ref: `other-branch-${i}` },
              }));
              return { data: fullPage };
            }
            return {
              data: [{ number: 555, head: { ref: 'feature/page2-branch' } }],
            };
          },
        },
      },
    };

    const num = await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' });
    assert.strictEqual(num, 555);
    assert.deepStrictEqual(queriedPages, [1, 2]);
  });

  await t.test('filters server-side by head owner:branch when the head owner is known', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      return { stdout: '' };
    });
    let capturedParams = null;
    const mockOctokit = {
      paginate: async (endpoint, params) => {
        capturedParams = params;
        return [{ number: 9, head: { ref: 'feature/x', repo: { owner: { login: 'me' } } } }];
      },
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    const num = await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo', headOwner: 'me' });
    assert.strictEqual(num, 9);
    assert.strictEqual(capturedParams.head, 'me:feature/x');
  });

  await t.test('does not guess when several forks share the branch name and the head owner is unknown', async () => {
    mockMethod(t, console, 'error', () => {});
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/shared\n' };
      }
      return { stdout: '' };
    });
    const mockOctokit = {
      paginate: async () => [
        { number: 1, head: { ref: 'feature/shared', repo: { owner: { login: 'a' } } } },
        { number: 2, head: { ref: 'feature/shared', repo: { owner: { login: 'b' } } } },
      ],
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    const num = await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' });
    assert.strictEqual(num, null);
  });

  await t.test('surfaces the API error when the gh fallback also fails', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        throw new Error('gh: not found');
      }
      return { stdout: '' };
    });
    const mockOctokit = {
      paginate: async () => {
        const err = new Error('Bad credentials');
        err.status = 401;
        throw err;
      },
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    await assert.rejects(getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), (err) => {
      // The lookup is named in the message, and the API status and error are kept
      assert.match(err.message, /^Could not look up the PR for branch '.*': Bad credentials$/);
      assert.strictEqual(err.status, 401);
      assert.strictEqual(err.cause.message, 'Bad credentials');
      return true;
    });
  });

  await t.test('does not use the gh fallback when the API reports several matching PRs', async () => {
    mockMethod(t, console, 'error', () => {});
    let ghCalled = false;
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/shared\n' };
      }
      if (cmd === 'gh') {
        ghCalled = true;
        return { stdout: JSON.stringify({ number: 1, state: 'OPEN', headRepositoryOwner: { login: 'a' } }) };
      }
      return { stdout: '' };
    });
    const twoPrs = [
      { number: 1, head: { ref: 'feature/shared', repo: { owner: { login: 'a' } } } },
      { number: 2, head: { ref: 'feature/shared', repo: { owner: { login: 'a' } } } },
    ];
    const mockOctokit = { paginate: async () => twoPrs, rest: { pulls: { list: async () => ({ data: [] }) } } };
    const warnings = [];
    mockMethod(t, console, 'error', (msg) => warnings.push(msg));
    // Unknown head owner
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), null);
    assert.match(warnings.at(-1), /Multiple open PRs use branch 'feature\/shared' \(#1, #2\); set a push remote/);
    // Known head owner with two PRs from the same fork branch (different bases)
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo', headOwner: 'a' }), null);
    assert.match(warnings.at(-1), /\(#1, #2\); pass the PR number explicitly\.$/);
    assert.doesNotMatch(warnings.at(-1), /remote/);
    assert.strictEqual(ghCalled, false);
  });

  await t.test('scopes the gh fallback to the requested repository and fork head', async () => {
    let ghArgs = null;
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        ghArgs = args;
        return { stdout: JSON.stringify({ number: 42, state: 'OPEN', headRepositoryOwner: { login: 'me' } }) };
      }
      return { stdout: '' };
    });
    const mockOctokit = {
      paginate: async () => {
        throw Object.assign(new Error('Bad credentials'), { status: 401 });
      },
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    const num = await getCurrentPRNumber(mockOctokit, { owner: 'other', repo: 'project', headOwner: 'me' });
    assert.strictEqual(num, 42);
    // gh matches a fork PR by its head label, owner:branch.
    assert.deepStrictEqual(ghArgs, [
      'pr',
      'view',
      'me:feature/x',
      '--repo',
      'other/project',
      '--json',
      'number,state,headRepositoryOwner',
    ]);
    // A branch in the target repository itself is passed bare.
    // (The mocked gh PR has a different head owner, so the API error is rethrown.)
    await assert.rejects(
      getCurrentPRNumber(mockOctokit, { owner: 'Other', repo: 'project', headOwner: 'other' }),
      /Bad credentials/,
    );
    assert.strictEqual(ghArgs[2], 'feature/x');
  });

  await t.test('bounds the gh fallback with a timeout', async () => {
    let ghOptions = null;
    mockMethod(t, sys, 'execFileAsync', async (cmd, args, options) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        ghOptions = options;
        return { stdout: JSON.stringify({ number: 42, state: 'OPEN', headRepositoryOwner: { login: 'me' } }) };
      }
      return { stdout: '' };
    });
    const mockOctokit = {
      paginate: async () => {
        throw Object.assign(new Error('Bad credentials'), { status: 401 });
      },
      rest: { pulls: { list: async () => ({ data: [] }) } },
    };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo', headOwner: 'me' }), 42);
    assert.strictEqual(GH_TIMEOUT_MS, 60_000);
    assert.deepStrictEqual(ghOptions, { timeout: GH_TIMEOUT_MS });
  });

  await t.test('ignores a closed or merged PR from the gh fallback', async () => {
    let state = 'MERGED';
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        return { stdout: JSON.stringify({ number: 9, state, headRepositoryOwner: { login: 'me' } }) };
      }
      return { stdout: '' };
    });
    const mockOctokit = { paginate: async () => [], rest: { pulls: { list: async () => ({ data: [] }) } } };
    const details = { owner: 'org', repo: 'repo', headOwner: 'me' };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, details), null);
    state = 'CLOSED';
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, details), null);
    state = 'OPEN';
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, details), 9);
  });

  await t.test('ignores a gh fallback PR from a different head owner', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        return { stdout: JSON.stringify({ number: 7, state: 'OPEN', headRepositoryOwner: { login: 'SomeoneElse' } }) };
      }
      return { stdout: '' };
    });
    const mockOctokit = { paginate: async () => [], rest: { pulls: { list: async () => ({ data: [] }) } } };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo', headOwner: 'me' }), null);
    // Owner comparison is case-insensitive
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/x\n' };
      }
      if (cmd === 'gh') {
        return { stdout: JSON.stringify({ number: 8, state: 'OPEN', headRepositoryOwner: { login: 'ME' } }) };
      }
      return { stdout: '' };
    });
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo', headOwner: 'me' }), 8);
  });

  await t.test('returns null without calling gh when there is no current branch', async () => {
    let ghCalled = false;
    mockMethod(t, sys, 'execFileAsync', async (cmd) => {
      if (cmd === 'gh') {
        ghCalled = true;
        return { stdout: JSON.stringify({ number: 5 }) };
      }
      return { stdout: '\n' };
    });
    const mockOctokit = { paginate: async () => [], rest: { pulls: { list: async () => ({ data: [] }) } } };
    assert.strictEqual(await getCurrentPRNumber(mockOctokit, { owner: 'org', repo: 'repo' }), null);
    assert.strictEqual(ghCalled, false);
  });
});

test('github-pr skill - replyComment unit tests', async (t) => {
  await t.test('rejects empty commentId or body', async () => {
    await assert.rejects(async () => {
      await replyComment({
        octokit: {},
        owner: 'rancher',
        repo: 'terraform-provider-file',
        prNumber: 123,
        commentId: null,
        body: 'hello',
      });
    }, /Missing comment ID/);

    await assert.rejects(async () => {
      await replyComment({
        octokit: {},
        owner: 'rancher',
        repo: 'terraform-provider-file',
        prNumber: 123,
        commentId: 456,
        body: '',
      });
    }, /cannot be empty/);
  });

  await t.test('calls createReplyForReviewComment successfully', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          createReplyForReviewComment: async (params) => {
            captured = params;
            return { data: { id: 789, body: params.body } };
          },
        },
      },
    };

    const result = await replyComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      commentId: 100,
      body: 'Thanks for the review!',
    });

    assert.strictEqual(result.type, 'review_reply');
    assert.deepStrictEqual(captured, {
      owner: 'testowner',
      repo: 'testrepo',
      pull_number: 42,
      comment_id: 100,
      body: 'Thanks for the review!',
    });
  });

  await t.test('falls back to issue comment when review comment gives 404', async () => {
    let capturedIssueComment = null;
    let getCommentCalled = false;
    const mockOctokit = {
      rest: {
        pulls: {
          createReplyForReviewComment: async () => {
            const err = new Error('Not found');
            err.status = 404;
            throw err;
          },
        },
        issues: {
          getComment: async () => {
            getCommentCalled = true;
            return { data: { id: 100 } };
          },
          createComment: async (params) => {
            capturedIssueComment = params;
            return { data: { id: 999 } };
          },
        },
      },
    };

    const result = await replyComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      commentId: 100,
      body: 'General conversation reply',
    });

    assert.strictEqual(result.type, 'issue_reply');
    assert.strictEqual(getCommentCalled, true);
    assert.match(capturedIssueComment.body, /> In reply to comment #100/);
    assert.match(capturedIssueComment.body, /General conversation reply/);
  });

  await t.test('re-throws 422 validation errors without falling back to issue comment', async () => {
    let issueCommentCreated = false;
    const mockOctokit = {
      rest: {
        pulls: {
          createReplyForReviewComment: async () => {
            const err = new Error('Validation Failed');
            err.status = 422;
            throw err;
          },
        },
        issues: {
          getComment: async () => ({ data: { id: 100 } }),
          createComment: async () => {
            issueCommentCreated = true;
          },
        },
      },
    };

    await assert.rejects(
      async () => {
        await replyComment({
          octokit: mockOctokit,
          owner: 'testowner',
          repo: 'testrepo',
          prNumber: 42,
          commentId: 100,
          body: 'invalid body',
        });
      },
      (err) => err.status === 422,
    );

    assert.strictEqual(issueCommentCreated, false);
  });

  await t.test('resolves targetPrNumber from issueComment.issue_url when prNumber omitted', async () => {
    let capturedIssueComment = null;
    const mockOctokit = {
      rest: {
        pulls: {
          getReviewComment: async () => {
            const err = new Error('Not Found');
            err.status = 404;
            throw err;
          },
          createReplyForReviewComment: async () => {
            const err = new Error('Not Found');
            err.status = 404;
            throw err;
          },
        },
        issues: {
          getComment: async () => ({
            data: { id: 200, issue_url: 'https://api.github.com/repos/testowner/testrepo/issues/777' },
          }),
          createComment: async (params) => {
            capturedIssueComment = params;
            return { data: { id: 999 } };
          },
        },
      },
    };

    const result = await replyComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      commentId: 200,
      body: 'Replying without known PR number',
    });

    assert.strictEqual(result.type, 'issue_reply');
    assert.strictEqual(capturedIssueComment.issue_number, 777);
    assert.match(capturedIssueComment.body, /Replying without known PR number/);
  });

  await t.test('replies to GraphQL thread ID using addPullRequestReviewThreadReply mutation', async () => {
    let capturedQuery = null;
    let capturedVars = null;
    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedQuery = query;
        capturedVars = vars;
        return {
          addPullRequestReviewThreadReply: {
            comment: { id: 'PRRC_1', databaseId: 999, body: vars.body },
          },
        };
      },
    };

    const result = await replyComment({
      octokit: mockOctokit,
      commentId: 'PRRT_kwDO12345',
      body: 'Addressed thread',
    });

    assert.strictEqual(result.type, 'thread_reply');
    assert.strictEqual(result.data.databaseId, 999);
    assert.match(capturedQuery, /addPullRequestReviewThreadReply/);
    assert.strictEqual(capturedVars.threadId, 'PRRT_kwDO12345');
    assert.strictEqual(capturedVars.body, 'Addressed thread');
  });

  await t.test('automatically resolves prNumber from getReviewComment when prNumber is omitted', async () => {
    let capturedReply = null;
    const mockOctokit = {
      rest: {
        pulls: {
          getReviewComment: async ({ comment_id }) => {
            assert.strictEqual(comment_id, 100);
            return {
              data: {
                id: 100,
                pull_request_url: 'https://api.github.com/repos/testowner/testrepo/pulls/88',
              },
            };
          },
          createReplyForReviewComment: async (params) => {
            capturedReply = params;
            return { data: { id: 790, body: params.body } };
          },
        },
      },
    };

    const result = await replyComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      commentId: 100,
      body: 'Discovered PR reply',
    });

    assert.strictEqual(result.type, 'review_reply');
    assert.strictEqual(capturedReply.pull_number, 88);
    assert.strictEqual(capturedReply.comment_id, 100);
  });
});

test('github-pr skill - updatePR unit tests', async (t) => {
  await t.test('throws when neither title nor body is provided', async () => {
    await assert.rejects(async () => {
      await updatePR({
        octokit: {},
        owner: 'owner',
        repo: 'repo',
        prNumber: 1,
      });
    }, /No title or body updates provided/);
  });

  await t.test('calls octokit.rest.pulls.update with supplied fields', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          update: async (params) => {
            captured = params;
            return { data: { number: params.pull_number, title: params.title } };
          },
        },
      },
    };

    const updated = await updatePR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 99,
      title: 'New PR Title',
    });

    assert.strictEqual(updated.title, 'New PR Title');
    assert.strictEqual(captured.title, 'New PR Title');
    assert.strictEqual(captured.pull_number, 99);
  });

  await t.test('calls octokit.rest.pulls.update with supplied state', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          update: async (params) => {
            captured = params;
            return { data: { number: params.pull_number, state: params.state } };
          },
        },
      },
    };

    const updated = await updatePR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 99,
      state: 'closed',
    });

    assert.strictEqual(updated.state, 'closed');
    assert.strictEqual(captured.state, 'closed');
    assert.strictEqual(captured.pull_number, 99);
  });

  await t.test('runCli reads body from --body-file and updates PR successfully', async () => {
    let captured = null;
    const mockUpdatePR = async (params) => {
      captured = params;
      return { number: params.prNumber, title: params.title, body: params.body, state: 'open' };
    };

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-body-file-test-'));
    const bodyFilePath = path.join(tmpDir, 'body.md');
    await fs.writeFile(bodyFilePath, 'Detailed body from file content\n', 'utf8');

    try {
      const res = await runUpdateCli(['99', '-t', 'Updated Title', '--body-file', bodyFilePath], {
        getRepoDetails: async () => ({ owner: 'testowner', repo: 'testrepo' }),
        getOctokit: async () => ({}),
        findPR: async () => ({ number: 99 }),
        updatePR: mockUpdatePR,
        log: () => {},
        error: () => {},
      });

      assert.strictEqual(res.exitCode, 0);
      assert.strictEqual(captured.title, 'Updated Title');
      assert.strictEqual(captured.body, 'Detailed body from file content\n');
      assert.strictEqual(captured.prNumber, 99);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('runCli reports error and returns exitCode 1 when --body-file cannot be read', async () => {
    const errorLogs = [];
    const res = await runUpdateCli(['99', '-t', 'Title', '--body-file', '/nonexistent/path/missing.md'], {
      getRepoDetails: async () => ({ owner: 'testowner', repo: 'testrepo' }),
      getOctokit: async () => ({}),
      findPR: async () => ({ number: 99 }),
      updatePR: async () => ({}),
      log: () => {},
      error: (msg) => errorLogs.push(msg),
    });

    assert.strictEqual(res.exitCode, 1);
    assert.ok(errorLogs.some((l) => l.includes("Error reading body file '/nonexistent/path/missing.md'")));
  });

  await t.test('runCli rejects missing flag value and returns exitCode 1', async () => {
    const errorLogs = [];
    const res = await runUpdateCli(['99', '-t', 'Title', '--body-file'], {
      log: () => {},
      error: (msg) => errorLogs.push(msg),
    });

    assert.strictEqual(res.exitCode, 1);
    assert.ok(errorLogs.some((l) => l.includes("Option '--body-file' requires a value.")));
  });

  await t.test('updatePR sends the body and retries a transient failure', async () => {
    const calls = [];
    const delays = [];
    const mockOctokit = {
      rest: {
        pulls: {
          update: async (params) => {
            calls.push(params);
            if (calls.length === 1) {
              throw Object.assign(new Error('Bad Gateway'), { status: 502 });
            }
            return { data: { number: params.pull_number, body: params.body } };
          },
        },
      },
    };

    const updated = await updatePR({
      octokit: mockOctokit,
      owner: 'o',
      repo: 'r',
      prNumber: 5,
      body: 'New body',
      retry: { sleep: async (ms) => delays.push(ms), jitter: false },
    });

    assert.deepStrictEqual(updated, { number: 5, body: 'New body' });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1].body, 'New body');
    assert.deepStrictEqual(delays, [3000]);
  });

  await t.test('updatePR does not retry a non-transient failure', async () => {
    let calls = 0;
    const mockOctokit = {
      rest: {
        pulls: {
          update: async () => {
            calls++;
            throw Object.assign(new Error('Validation Failed'), { status: 422 });
          },
        },
      },
    };
    await assert.rejects(
      updatePR({
        octokit: mockOctokit,
        owner: 'o',
        repo: 'r',
        prNumber: 5,
        title: 'T',
        retry: { sleep: async () => {} },
      }),
      /Validation Failed/,
    );
    assert.strictEqual(calls, 1);
  });
});

test('github-pr skill - update_pr --ready / --draft', async (t) => {
  const draftPR = { number: 7, node_id: 'PR_draft', draft: true, title: 'T', state: 'open' };
  const openPR = { number: 8, node_id: 'PR_open', draft: false, title: 'T', state: 'open' };

  // A fake GraphQL client that records each mutation and answers with the requested draft state.
  // A draft-status read gets `node` back. It has no REST methods, so any pulls.update call would throw.
  function fakeGraphql({ failures = [], node = null } = {}) {
    const calls = [];
    const octokit = {
      graphql: async (query, variables) => {
        calls.push({ query, variables });
        if (failures.length > 0) {
          throw failures.shift();
        }
        if (query.includes('node(id: $id)')) {
          return { node };
        }
        const field = query.includes('convertPullRequestToDraft')
          ? 'convertPullRequestToDraft'
          : 'markPullRequestReadyForReview';
        const number = variables.id === 'PR_draft' ? 7 : 8;
        return { [field]: { pullRequest: { number, isDraft: field === 'convertPullRequestToDraft' } } };
      },
    };
    return { octokit, calls };
  }

  function cliDeps(pr, octokit, extra = {}) {
    const logs = [];
    const errors = [];
    const deps = {
      getRepoDetails: async () => ({ owner: 'o', repo: 'r' }),
      getOctokit: async () => octokit,
      findPR: async () => pr,
      log: (m) => logs.push(m),
      error: (m) => errors.push(m),
      ...extra,
    };
    return { deps, logs, errors };
  }

  await t.test('setDraftState marks a draft PR ready for review with its node ID', async () => {
    const { octokit, calls } = fakeGraphql();
    const res = await setDraftState({ octokit, pr: draftPR, draft: false });
    assert.deepStrictEqual(res, { number: 7, isDraft: false, changed: true });
    assert.strictEqual(calls.length, 1);
    assert.match(calls[0].query, /markPullRequestReadyForReview\(input: \{ pullRequestId: \$id \}\)/);
    assert.deepStrictEqual(calls[0].variables, { id: 'PR_draft' });
  });

  await t.test('setDraftState converts an open PR to a draft', async () => {
    const { octokit, calls } = fakeGraphql();
    const res = await setDraftState({ octokit, pr: openPR, draft: true });
    assert.deepStrictEqual(res, { number: 8, isDraft: true, changed: true });
    assert.match(calls[0].query, /convertPullRequestToDraft\(input: \{ pullRequestId: \$id \}\)/);
    assert.deepStrictEqual(calls[0].variables, { id: 'PR_open' });
  });

  await t.test('setDraftState skips the mutation when the PR is already in the requested state', async () => {
    const { octokit, calls } = fakeGraphql();
    assert.deepStrictEqual(await setDraftState({ octokit, pr: draftPR, draft: true }), {
      number: 7,
      isDraft: true,
      changed: false,
    });
    // A PR object without a draft field counts as ready for review
    assert.deepStrictEqual(await setDraftState({ octokit, pr: { number: 9 }, draft: false }), {
      number: 9,
      isDraft: false,
      changed: false,
    });
    assert.strictEqual(calls.length, 0);
  });

  await t.test('setDraftState fails clearly when the PR has no node ID', async () => {
    const { octokit, calls } = fakeGraphql();
    await assert.rejects(
      setDraftState({ octokit, pr: { number: 7, draft: true }, draft: false }),
      /PR #7 has no node ID, so its draft status cannot be changed\./,
    );
    assert.strictEqual(calls.length, 0);
  });

  await t.test('setDraftState retries a transient GraphQL failure inside withRetry', async () => {
    const { octokit, calls } = fakeGraphql({ failures: [Object.assign(new Error('timeout'), { status: 504 })] });
    const delays = [];
    const res = await setDraftState({
      octokit,
      pr: draftPR,
      draft: false,
      retry: { sleep: async (ms) => delays.push(ms), jitter: false },
    });
    assert.strictEqual(res.changed, true);
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(delays, [3000]);
  });

  // Regression: a 502 can arrive after GitHub applied the change, and the retry against the new
  // state may be rejected. The fresh read shows the requested state, so this is a success.
  await t.test('setDraftState reports success when a failed mutation was applied before a lost response', async () => {
    const { octokit, calls } = fakeGraphql({
      failures: [
        Object.assign(new Error('Bad Gateway'), { status: 502 }),
        new Error('Pull request is not in the expected draft state'),
      ],
      node: { isDraft: false },
    });
    const res = await setDraftState({
      octokit,
      pr: draftPR,
      draft: false,
      retry: { sleep: async () => {}, jitter: false },
    });
    assert.deepStrictEqual(res, { number: 7, isDraft: false, changed: true });
    assert.strictEqual(calls.length, 3);
    assert.match(calls[2].query, /node\(id: \$id\) \{ \.\.\. on PullRequest \{ isDraft \} \}/);
    assert.deepStrictEqual(calls[2].variables, { id: 'PR_draft' });
  });

  await t.test('setDraftState keeps the mutation error when the fresh read shows the old state', async () => {
    const boom = Object.assign(new Error('Resource not accessible'), { status: 403 });
    const unchanged = fakeGraphql({ failures: [boom], node: { isDraft: false } });
    await assert.rejects(setDraftState({ octokit: unchanged.octokit, pr: openPR, draft: true }), boom);
    assert.strictEqual(unchanged.calls.length, 2);

    // An unknown node ID reads back as null, which does not confirm the change either
    const missing = fakeGraphql({ failures: [boom], node: null });
    await assert.rejects(setDraftState({ octokit: missing.octokit, pr: openPR, draft: true }), boom);
  });

  await t.test('setDraftState keeps the mutation error when the fresh read fails', async () => {
    const errorLog = t.mock.method(console, 'error', () => {});
    try {
      const boom = Object.assign(new Error('Resource not accessible'), { status: 403 });
      const { octokit, calls } = fakeGraphql({
        failures: [boom, Object.assign(new Error('Not Found'), { status: 404 })],
      });
      await assert.rejects(setDraftState({ octokit, pr: draftPR, draft: false }), boom);
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(
        errorLog.mock.calls.map((c) => c.arguments[0]),
        ['⚠️ Could not re-read the draft status: Not Found'],
      );
    } finally {
      errorLog.mock.restore();
    }
  });

  await t.test('runCli --ready marks a draft PR ready without calling pulls.update', async () => {
    const { octokit, calls } = fakeGraphql();
    const { deps, logs, errors } = cliDeps(draftPR, octokit);
    const res = await runUpdateCli(['7', '--ready'], deps);
    assert.strictEqual(res.exitCode, 0);
    assert.strictEqual(res.updated, undefined);
    assert.deepStrictEqual(res.draftState, { number: 7, isDraft: false, changed: true });
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(logs, ['✅ PR #7 marked ready for review']);
    assert.deepStrictEqual(errors, []);
  });

  await t.test('runCli --draft converts an open PR to a draft', async () => {
    const { octokit, calls } = fakeGraphql();
    const { deps, logs } = cliDeps(openPR, octokit);
    const res = await runUpdateCli(['--draft'], deps);
    assert.strictEqual(res.exitCode, 0);
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(logs, ['✅ PR #8 converted to draft']);
  });

  await t.test('runCli --ready on a PR that is already ready skips the mutation', async () => {
    const { octokit, calls } = fakeGraphql();
    const { deps, logs } = cliDeps(openPR, octokit);
    const res = await runUpdateCli(['8', '--ready'], deps);
    assert.strictEqual(res.exitCode, 0);
    assert.strictEqual(res.draftState.changed, false);
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(logs, ['ℹ️ PR #8 is already ready for review; nothing to change.']);
  });

  await t.test('runCli --draft on a PR that is already a draft skips the mutation', async () => {
    const { octokit, calls } = fakeGraphql();
    const { deps, logs } = cliDeps(draftPR, octokit);
    const res = await runUpdateCli(['7', '--draft'], deps);
    assert.strictEqual(res.exitCode, 0);
    assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual(logs, ['ℹ️ PR #7 is already a draft; nothing to change.']);
  });

  await t.test('runCli reports a failed mutation and exits 1', async () => {
    const boom = () => Object.assign(new Error('Resource not accessible'), { status: 403 });
    const ready = cliDeps(draftPR, fakeGraphql({ failures: [boom()] }).octokit);
    const readyRes = await runUpdateCli(['7', '--ready'], ready.deps);
    assert.strictEqual(readyRes.exitCode, 1);
    assert.match(readyRes.error.message, /Resource not accessible/);
    assert.deepStrictEqual(ready.errors, ['❌ Error marking PR ready for review: Resource not accessible']);
    assert.deepStrictEqual(ready.logs, []);

    const draft = cliDeps(openPR, fakeGraphql({ failures: [boom()] }).octokit);
    const draftRes = await runUpdateCli(['8', '--draft'], draft.deps);
    assert.strictEqual(draftRes.exitCode, 1);
    assert.deepStrictEqual(draft.errors, ['❌ Error converting PR to draft: Resource not accessible']);
  });

  await t.test('runCli applies --title before --ready and passes retry options to both calls', async () => {
    const order = [];
    const retry = { sleep: async () => {}, jitter: false };
    const { octokit, calls } = fakeGraphql({ failures: [Object.assign(new Error('Bad Gateway'), { status: 502 })] });
    const graphql = octokit.graphql;
    octokit.graphql = async (...a) => {
      order.push('graphql');
      return graphql(...a);
    };
    let updateParams;
    const { deps, logs } = cliDeps(draftPR, octokit, {
      retry,
      updatePR: async (params) => {
        order.push('update');
        updateParams = params;
        return { number: 7, title: params.title, state: 'open' };
      },
    });
    const res = await runUpdateCli(['7', '--title', 'New title', '--ready'], deps);
    assert.strictEqual(res.exitCode, 0);
    assert.deepStrictEqual(order, ['update', 'graphql', 'graphql']);
    assert.strictEqual(calls.length, 2, 'the transient failure was retried');
    assert.strictEqual(updateParams.retry, retry);
    assert.strictEqual(updateParams.prNumber, 7);
    assert.strictEqual(res.updated.title, 'New title');
    assert.deepStrictEqual(logs, [
      '✅ Successfully updated PR #7: "New title" (State: open)',
      '✅ PR #7 marked ready for review',
    ]);
  });

  await t.test('runCli stops before the mutation when the REST update fails', async () => {
    const { octokit, calls } = fakeGraphql();
    const { deps, errors } = cliDeps(draftPR, octokit, {
      updatePR: async () => {
        throw new Error('Validation Failed');
      },
    });
    const res = await runUpdateCli(['7', '-s', 'open', '--ready'], deps);
    assert.strictEqual(res.exitCode, 1);
    assert.deepStrictEqual(errors, ['❌ Error updating PR: Validation Failed']);
    assert.strictEqual(calls.length, 0);
  });

  await t.test('runCli reports a PR lookup failure', async () => {
    const { deps, errors } = cliDeps(
      null,
      {},
      {
        findPR: async () => {
          throw new Error('No pull request found');
        },
      },
    );
    const res = await runUpdateCli(['--ready'], deps);
    assert.strictEqual(res.exitCode, 1);
    assert.deepStrictEqual(errors, ['❌ Error: No pull request found']);
  });

  await t.test('runCli prints usage, including the draft flags, when nothing is to be updated', async () => {
    const { deps, errors } = cliDeps(
      null,
      {},
      {
        getRepoDetails: async () => {
          throw new Error('should not resolve repo');
        },
      },
    );
    const res = await runUpdateCli([], deps);
    assert.strictEqual(res.exitCode, 1);
    assert.strictEqual(res.error.message, 'Missing update parameters');
    assert.ok(errors.some((l) => l.includes('[--state open|closed] [--ready|--draft]')));
  });

  await t.test('runCli --help prints help and exits 0', async (st) => {
    const out = [];
    st.mock.method(console, 'log', (m) => out.push(m));
    const res = await runUpdateCli(['--help']);
    assert.strictEqual(res.exitCode, 0);
    assert.match(out.join('\n'), /--ready {2,}Mark a draft pull request ready for review/);
    // Marking ready starts the Copilot review here, so the help points to the follow-up step
    assert.match(out.join('\n'), /starts the Copilot review; check its threads afterwards with remediate_pr\.js/);
  });

  await t.test('the script entry point sets the exit code from runCli', async () => {
    const { execFile } = await import('node:child_process');
    const script = new URL('../scripts/update_pr.js', import.meta.url).pathname;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'update-pr-main-'));
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tmpDir) };
    delete env.GH_REPO;
    delete env.GITHUB_REPOSITORY;
    const run = (args, nodeArgs = []) =>
      new Promise((resolve) => {
        execFile(process.execPath, [...nodeArgs, script, ...args], { cwd: tmpDir, env }, (err, stdout, stderr) =>
          resolve({ code: err ? err.code : 0, stdout, stderr }),
        );
      });
    try {
      const help = await run(['--help']);
      assert.strictEqual(help.code, 0);
      assert.match(help.stdout, /--draft {2,}Convert an open pull request to a draft/);

      const bad = await run(['--ready', '--draft']);
      assert.strictEqual(bad.code, 1);
      assert.match(bad.stderr, /'--ready' and '--draft' cannot be used together/);

      // Outside a git repository and without GH_REPO the repository lookup throws; main().catch reports it
      const noRepo = await run(['--ready']);
      assert.strictEqual(noRepo.code, 1);
      assert.match(noRepo.stderr, /❌ Unable to determine GitHub repository/);

      // A thrown value that is not an Error is printed as is. The preload keeps argv[1] (the
      // entry-point check reads it) but makes main()'s argv.slice(2) throw a string.
      const preload =
        "data:text/javascript,process.argv=Object.assign([...process.argv],{slice(){throw 'plain failure'}})";
      const nonError = await run(['--ready'], ['--import', preload]);
      assert.strictEqual(nonError.code, 1);
      assert.match(nonError.stderr, /❌ plain failure/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

test('github-pr skill - resolveThread unit tests', async (t) => {
  await t.test('calls octokit.graphql with threadId', async () => {
    let capturedQuery = null;
    let capturedVars = null;

    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedQuery = query;
        capturedVars = vars;
        return {
          resolveReviewThread: {
            thread: { id: vars.threadId, isResolved: true },
          },
        };
      },
    };

    const thread = await resolveThread({
      octokit: mockOctokit,
      threadId: 'PRRT_kwDOAbc123',
    });

    assert.strictEqual(thread.id, 'PRRT_kwDOAbc123');
    assert.strictEqual(thread.isResolved, true);
    assert.match(capturedQuery, /resolveReviewThread/);
    assert.strictEqual(capturedVars.threadId, 'PRRT_kwDOAbc123');
  });

  await t.test('resolves thread given numeric comment ID by matching review threads', async () => {
    let capturedThreadId = null;
    const mockOctokit = {
      graphql: async (query, vars) => {
        if (query.includes('resolveReviewThread')) {
          capturedThreadId = vars.threadId;
          return {
            resolveReviewThread: { thread: { id: vars.threadId, isResolved: true } },
          };
        }
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    id: 'PRRT_match',
                    comments: {
                      pageInfo: { hasNextPage: false },
                      nodes: [{ databaseId: 1001 }],
                    },
                  },
                ],
              },
            },
          },
        };
      },
      rest: { issues: { listComments: () => {} } },
      paginate: async () => [],
    };

    const thread = await resolveThread({
      octokit: mockOctokit,
      threadId: 1001,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
    });

    assert.strictEqual(thread.id, 'PRRT_match');
    assert.strictEqual(capturedThreadId, 'PRRT_match');
  });

  await t.test('throws when numeric comment ID is not found in review threads', async () => {
    const mockOctokit = {
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              pageInfo: { hasNextPage: false },
              nodes: [],
            },
          },
        },
      }),
      rest: { issues: { listComments: () => {} } },
      paginate: async () => [],
    };

    await assert.rejects(async () => {
      await resolveThread({
        octokit: mockOctokit,
        threadId: 9999,
        owner: 'testowner',
        repo: 'testrepo',
        prNumber: 42,
      });
    }, /No review thread found containing comment #9999/);
  });

  await t.test(
    'resolves thread by numeric comment ID automatically discovering prNumber via getReviewComment',
    async () => {
      let queriedPr = null;
      const mockOctokit = {
        graphql: async (query, vars) => {
          if (query.includes('resolveReviewThread')) {
            return {
              resolveReviewThread: { thread: { id: vars.threadId, isResolved: true } },
            };
          }
          queriedPr = vars.prNumber;
          return {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: 'PRRT_discovered',
                      comments: {
                        pageInfo: { hasNextPage: false },
                        nodes: [{ databaseId: 2002 }],
                      },
                    },
                  ],
                },
              },
            },
          };
        },
        rest: {
          pulls: {
            getReviewComment: async ({ comment_id }) => {
              assert.strictEqual(comment_id, 2002);
              return {
                data: {
                  id: 2002,
                  pull_request_url: 'https://api.github.com/repos/testowner/testrepo/pulls/77',
                },
              };
            },
          },
        },
      };

      const thread = await resolveThread({
        octokit: mockOctokit,
        threadId: 2002,
        owner: 'testowner',
        repo: 'testrepo',
      });

      assert.strictEqual(thread.id, 'PRRT_discovered');
      assert.strictEqual(queriedPr, 77);
    },
  );

  await t.test('calls unresolveReviewThread mutation when unresolve is true', async () => {
    let capturedQuery = null;
    let capturedVars = null;

    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedQuery = query;
        capturedVars = vars;
        return {
          unresolveReviewThread: {
            thread: { id: vars.threadId, isResolved: false },
          },
        };
      },
    };

    const thread = await resolveThread({
      octokit: mockOctokit,
      threadId: 'PRRT_kwDOAbc123',
      unresolve: true,
    });

    assert.strictEqual(thread.id, 'PRRT_kwDOAbc123');
    assert.strictEqual(thread.isResolved, false);
    assert.match(capturedQuery, /unresolveReviewThread/);
    assert.strictEqual(capturedVars?.threadId, 'PRRT_kwDOAbc123');
  });
});

test('github-pr skill - findPR unit tests', async (t) => {
  await t.test('rejects PR number zero without calling the API', async () => {
    let called = false;
    const mockOctokit = {
      rest: {
        pulls: {
          get: async () => {
            called = true;
            return { data: {} };
          },
        },
      },
    };
    for (const target of ['0', '#0', '00']) {
      await assert.rejects(
        findPR({ octokit: mockOctokit, owner: 'o', repo: 'r', target }),
        /must be a positive integer/,
      );
    }
    assert.strictEqual(called, false);
  });

  await t.test('resolves current branch PR when target is "current" or "HEAD"', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/skill-update\n' };
      }
      return { stdout: '' };
    });

    const mockOctokit = {
      rest: {
        pulls: {
          list: async () => ({
            data: [{ number: 555, head: { ref: 'feature/skill-update' } }],
          }),
          get: async ({ pull_number }) => ({
            data: { number: pull_number, title: 'Current PR' },
          }),
        },
      },
    };

    const originalGhRepo = process.env.GH_REPO;
    try {
      process.env.GH_REPO = 'testowner/testrepo';

      const prCurrent = await findPR({
        octokit: mockOctokit,
        owner: 'testowner',
        repo: 'testrepo',
        target: 'current',
      });
      assert.strictEqual(prCurrent.number, 555);

      const prHead = await findPR({
        octokit: mockOctokit,
        owner: 'testowner',
        repo: 'testrepo',
        target: 'HEAD',
      });
      assert.strictEqual(prHead.number, 555);
    } finally {
      if (originalGhRepo !== undefined) {
        process.env.GH_REPO = originalGhRepo;
      } else {
        delete process.env.GH_REPO;
      }
    }
  });
  await t.test('treats decimal digit target as PR number', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          get: async (params) => {
            captured = params;
            return { data: { number: params.pull_number, title: 'Test PR' } };
          },
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      target: '123',
    });

    assert.strictEqual(pr.number, 123);
    assert.strictEqual(captured.pull_number, 123);
  });

  await t.test('treats numeric-prefix branch like 123-fix as branch name, not PR number', async () => {
    let listCaptured = null;
    let getCaptured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            listCaptured = params;
            return { data: [{ number: 999 }] };
          },
          get: async (params) => {
            getCaptured = params;
            return { data: { number: params.pull_number, title: 'Branch PR' } };
          },
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      target: '123-fix',
    });

    assert.strictEqual(pr.number, 999);
    assert.strictEqual(listCaptured.head, 'testowner:123-fix');
    assert.strictEqual(getCaptured.pull_number, 999);
  });

  await t.test('treats # prefixed number like #448 as numeric PR number', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          get: async (params) => {
            captured = params;
            return { data: { number: params.pull_number, title: 'Hash PR' } };
          },
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      target: '#448',
    });

    assert.strictEqual(pr.number, 448);
    assert.strictEqual(captured.pull_number, 448);
  });

  await t.test('preserves explicit user:branch format in head filter', async () => {
    let listCaptured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            listCaptured = params;
            return { data: [{ number: 777 }] };
          },
          get: async (params) => ({ data: { number: params.pull_number } }),
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'upstream-org',
      repo: 'provider-repo',
      target: 'forkuser:feature-branch',
    });

    assert.strictEqual(pr.number, 777);
    assert.strictEqual(listCaptured.head, 'forkuser:feature-branch');
  });

  await t.test('falls back to searching open PRs by head.ref when owner:branch query returns empty', async () => {
    let callCount = 0;
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            callCount++;
            if (params.head === 'upstream-org:fork-feature') {
              return { data: [] };
            }
            return {
              data: [
                { number: 888, head: { ref: 'other' } },
                { number: 999, head: { ref: 'fork-feature' } },
              ],
            };
          },
          get: async (params) => ({ data: { number: params.pull_number, title: 'Found Fork PR' } }),
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'upstream-org',
      repo: 'provider-repo',
      target: 'fork-feature',
    });

    assert.strictEqual(pr.number, 999);
    assert.strictEqual(callCount, 2);
  });

  await t.test('prioritizes open PRs over closed PRs in head.ref fallback search', async () => {
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            if (params.head) {
              return { data: [] };
            }
            return {
              data: [
                { number: 100, state: 'closed', head: { ref: 'fork-feature' } },
                { number: 200, state: 'open', head: { ref: 'fork-feature' } },
              ],
            };
          },
          get: async (params) => ({ data: { number: params.pull_number, title: 'Found Open Fork PR' } }),
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'upstream-org',
      repo: 'provider-repo',
      target: 'fork-feature',
    });

    assert.strictEqual(pr.number, 200);
  });

  await t.test('caps the head.ref fallback scan and stops at an open match', async () => {
    const makeOctokit = (pageFor) => {
      const served = { pages: 0 };
      const octokit = {
        paginate: async (_method, _params, mapFn) => {
          const out = [];
          let stop = false;
          for (let page = 1; page <= 50 && !stop; page++) {
            served.pages = page;
            out.push(...mapFn({ data: pageFor(page) }, () => (stop = true)));
          }
          return out;
        },
        rest: {
          pulls: {
            list: async () => ({ data: [] }),
            get: async (params) => ({ data: { number: params.pull_number } }),
          },
        },
      };
      return { octokit, served };
    };
    const other = (page) => [{ number: page, state: 'closed', head: { ref: 'other' } }];
    const fullPage = (page) =>
      Array.from({ length: 100 }, (_, i) => ({ number: page * 100 + i, state: 'closed', head: { ref: 'other' } }));
    const capped = makeOctokit(fullPage);
    await assert.rejects(
      findPR({ octokit: capped.octokit, owner: 'o', repo: 'r', target: 'missing' }),
      /among the 1000 most recent pull requests in o\/r\. For a branch in a fork, pass '<fork-owner>:missing'/,
    );
    assert.strictEqual(capped.served.pages, FIND_PR_FALLBACK_MAX_PAGES);
    // A short last page means every pull request was read, so the cap is not mentioned
    const complete = makeOctokit((page) => (page < FIND_PR_FALLBACK_MAX_PAGES ? fullPage(page) : other(page)));
    await assert.rejects(findPR({ octokit: complete.octokit, owner: 'o', repo: 'r', target: 'missing' }), (err) => {
      assert.strictEqual(err.message, "No pull request found for branch 'missing' in o/r.");
      return true;
    });
    const early = makeOctokit((page) =>
      page === 3 ? [{ number: 33, state: 'open', head: { ref: 'b' } }] : other(page),
    );
    const pr = await findPR({ octokit: early.octokit, owner: 'o', repo: 'r', target: 'b' });
    assert.strictEqual(pr.number, 33);
    assert.strictEqual(early.served.pages, 3);
    // An explicit owner:branch is not rescanned by head.ref (which would match any fork's
    // branch of that name) and does not suggest the owner:branch form it already used
    const forked = makeOctokit(() => [{ number: 5, state: 'open', head: { ref: 'other-owner:b' } }]);
    await assert.rejects(findPR({ octokit: forked.octokit, owner: 'o', repo: 'r', target: 'me:b' }), (err) => {
      assert.strictEqual(err.message, "No pull request found for branch 'me:b' in o/r.");
      return true;
    });
    assert.strictEqual(forked.served.pages, 0);
  });

  await t.test('resolves PR from GitHub PR URL', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        pulls: {
          get: async (params) => {
            captured = params;
            return { data: { number: params.pull_number, title: 'From URL' } };
          },
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      target: 'https://github.com/testowner/testrepo/pull/555',
    });

    assert.strictEqual(pr.number, 555);
    assert.strictEqual(captured.pull_number, 555);
  });

  await t.test('prioritizes open PRs over closed PRs in direct head query', async () => {
    const queries = [];
    const mockOctokit = {
      rest: {
        pulls: {
          list: async (params) => {
            queries.push(params);
            return {
              data: [
                { number: 222, state: 'closed', head: { ref: 'my-feature' } },
                { number: 333, state: 'open', head: { ref: 'my-feature' } },
              ],
            };
          },
          get: async (params) => ({ data: { number: params.pull_number, title: 'Open PR' } }),
        },
      },
    };

    const pr = await findPR({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      target: 'my-feature',
    });

    assert.strictEqual(pr.number, 333);
    assert.strictEqual(queries[0].head, 'testowner:my-feature');
  });
});

test('github-pr skill - readComments unit tests', async (t) => {
  await t.test('paginates GraphQL review threads and thread comments', async () => {
    let threadQueryCount = 0;
    const mockOctokit = {
      rest: {
        issues: {
          listComments: () => {},
        },
      },
      paginate: async () => [{ id: 1, body: 'Issue comment 1' }],
      graphql: async (query, vars) => {
        if (vars.threadId) {
          // Comment pagination
          return {
            node: {
              comments: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ databaseId: 1002, body: 'Reply comment', author: { login: 'dev' } }],
              },
            },
          };
        }
        threadQueryCount++;
        if (threadQueryCount === 1) {
          return {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: true, endCursor: 'c1' },
                  nodes: [
                    {
                      id: 'PRRT_1',
                      isResolved: false,
                      comments: {
                        pageInfo: { hasNextPage: true, endCursor: 'cc1' },
                        nodes: [{ databaseId: 1001, body: 'First comment', author: { login: 'reviewer' } }],
                      },
                    },
                  ],
                },
              },
            },
          };
        }
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'PRRT_2',
                    isResolved: true,
                    comments: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [{ databaseId: 1003, body: 'Thread 2 comment', author: { login: 'reviewer' } }],
                    },
                  },
                ],
              },
            },
          },
        };
      },
    };

    const res = await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
    });

    assert.strictEqual(res.conversationComments.length, 1);
    assert.strictEqual(res.reviewThreads.length, 2);
    assert.strictEqual(res.reviewThreads[0].id, 'PRRT_1');
    assert.strictEqual(res.reviewThreads[0].comments.nodes.length, 2);
    assert.strictEqual(res.reviewThreads[1].id, 'PRRT_2');
    assert.strictEqual(res.reviewThreads[1].isResolved, true);
  });

  await t.test('falls back to REST review comments when GraphQL fails and sets id to null', async () => {
    const mockOctokit = {
      paginate: async (method) => {
        if (method.name === 'listComments') {
          return [{ id: 50, body: 'General comment' }];
        }
        return [
          {
            id: 200,
            node_id: 'PRRC_abc123',
            user: { login: 'reviewer' },
            body: 'REST review comment',
            path: 'main.go',
            line: 10,
            original_line: 8,
          },
        ];
      },
      graphql: async () => {
        throw new Error('GraphQL forbidden');
      },
      rest: {
        issues: { listComments: { name: 'listComments' } },
        pulls: { listReviewComments: { name: 'listReviewComments' } },
      },
    };

    const res = await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
    });

    assert.strictEqual(res.reviewThreads.length, 1);
    assert.strictEqual(res.reviewThreads[0].id, null);
    assert.strictEqual(res.reviewThreads[0].isResolvable, false);
    assert.strictEqual(res.reviewThreads[0].comments.nodes[0].databaseId, 200);
    assert.strictEqual(res.reviewThreads[0].comments.nodes[0].originalLine, 8);
  });

  await t.test('preserves originalLine when line is null in GraphQL query', async () => {
    const mockOctokit = {
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: 'PRRT_orig',
                  isResolved: false,
                  comments: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        databaseId: 555,
                        body: 'Comment on original line',
                        author: { login: 'reviewer' },
                        path: 'main.go',
                        line: null,
                        originalLine: 42,
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      }),
    };

    const res = await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 99,
    });

    assert.strictEqual(res.reviewThreads.length, 1);
    const comment = res.reviewThreads[0].comments.nodes[0];
    assert.strictEqual(comment.line, null);
    assert.strictEqual(comment.originalLine, 42);
  });

  await t.test('coerces string prNumber like "#42" to integer for GraphQL query', async () => {
    let capturedPr = null;
    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedPr = vars.prNumber;
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false },
                nodes: [],
              },
            },
          },
        };
      },
    };

    await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: '#42',
    });

    assert.strictEqual(typeof capturedPr, 'number');
    assert.strictEqual(capturedPr, 42);
  });

  await t.test('resolves PR URL in readComments prNumber', async () => {
    let capturedPr = null;
    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedPr = vars.prNumber;
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                pageInfo: { hasNextPage: false },
                nodes: [],
              },
            },
          },
        };
      },
    };

    await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 'https://github.com/testowner/testrepo/pull/999',
    });

    assert.strictEqual(capturedPr, 999);
  });

  await t.test('filters review threads when unresolvedOnly is true', async () => {
    const mockOctokit = {
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              pageInfo: { hasNextPage: false },
              nodes: [
                { id: 'PRRT_unresolved', isResolved: false, comments: { nodes: [] } },
                { id: 'PRRT_resolved', isResolved: true, comments: { nodes: [] } },
              ],
            },
          },
        },
      }),
    };

    const res = await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      unresolvedOnly: true,
    });

    assert.strictEqual(res.reviewThreads.length, 1);
    assert.strictEqual(res.reviewThreads[0].id, 'PRRT_unresolved');
    assert.strictEqual(res.reviewThreads[0].isResolved, false);
  });

  await t.test('passes coerced numeric prNumber to REST fallback when prNumber has "#" prefix', async () => {
    let capturedParams = null;
    const mockOctokit = {
      graphql: async () => {
        throw new Error('GraphQL error');
      },
      rest: {
        pulls: {
          listReviewComments: async (params) => {
            capturedParams = params;
            return { data: [] };
          },
        },
      },
    };

    await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: '#77',
    });

    assert.strictEqual(typeof capturedParams.pull_number, 'number');
    assert.strictEqual(capturedParams.pull_number, 77);
  });

  await t.test('clears partial GraphQL results when later page fails and falls back cleanly to REST', async () => {
    let callCount = 0;
    const mockOctokit = {
      graphql: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: [
                    { id: 'PRRT_partial', isResolved: false, comments: { nodes: [{ id: '1', body: 'Partial' }] } },
                  ],
                  pageInfo: { hasNextPage: true, endCursor: 'cursor_1' },
                },
              },
            },
          };
        }
        throw new Error('GraphQL secondary page failure');
      },
      rest: {
        pulls: {
          listReviewComments: async () => ({
            data: [
              {
                id: 999,
                body: 'REST comment',
                user: { login: 'reviewer' },
                path: 'file.js',
                line: 10,
                created_at: '2026-10-20T00:00:00Z',
              },
            ],
          }),
        },
      },
    };

    const res = await readComments({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 448,
    });

    assert.strictEqual(res.reviewThreads.length, 1);
    assert.strictEqual(res.reviewThreads[0].id, null);
    assert.strictEqual(res.reviewThreads[0].comments.nodes[0].databaseId, 999);
    assert.strictEqual(res.reviewThreads[0].comments.nodes[0].body, 'REST comment');
  });
});

test('github-pr skill - parseReplyArgs unit tests', async (t) => {
  await t.test('parses [comment_id, body]', () => {
    const parsed = parseReplyArgs(['123', 'Fixed in commit abc']);
    assert.deepStrictEqual(parsed, {
      prNumber: undefined,
      commentId: 123,
      body: 'Fixed in commit abc',
    });
  });

  await t.test('parses unquoted multi-word body [comment_id, ...words]', () => {
    const parsed = parseReplyArgs(['123', 'Looks', 'good', 'to', 'me']);
    assert.deepStrictEqual(parsed, {
      prNumber: undefined,
      commentId: 123,
      body: 'Looks good to me',
    });
  });

  await t.test('parses [pr_number, comment_id, ...words]', () => {
    const parsed = parseReplyArgs(['42', '123', 'Looks', 'great']);
    assert.deepStrictEqual(parsed, {
      prNumber: 42,
      commentId: 123,
      body: 'Looks great',
    });
  });

  await t.test('parses [comment_id, ...words, #pr_number]', () => {
    const parsed = parseReplyArgs(['123', 'Looks', 'great', '#42']);
    assert.deepStrictEqual(parsed, {
      prNumber: 42,
      commentId: 123,
      body: 'Looks great',
    });
  });

  await t.test("reads two leading numbers as '<pr> <comment_id>', so a trailing '#N' stays in the body", () => {
    // A body ending in an issue reference is common; reading '#470' as the PR would misroute the reply
    assert.deepStrictEqual(parseReplyArgs(['469', '3012345678', 'Fixed', 'in', '#470']), {
      prNumber: 469,
      commentId: 3012345678,
      body: 'Fixed in #470',
    });
    assert.deepStrictEqual(parseReplyArgs(['100', '200', '#5']), { prNumber: 100, commentId: 200, body: '#5' });
    // '-p' removes the ambiguity
    assert.deepStrictEqual(parseReplyArgs(['100', '-m', '200', '-p', '5']), {
      prNumber: 5,
      commentId: 100,
      body: '200',
    });
  });

  await t.test('keeps a trailing bare number in the body instead of treating it as the PR', () => {
    const parsed = parseReplyArgs(['3012345678', 'Fixed', 'in', 'PR', '42']);
    assert.deepStrictEqual(parsed, {
      prNumber: undefined,
      commentId: 3012345678,
      body: 'Fixed in PR 42',
    });
  });

  await t.test('rejects unknown options instead of posting them as the body', () => {
    assert.deepStrictEqual(parseReplyArgs(['123', '--dry-run', 'text']), {
      error: "Unknown option: --dry-run. Use -m for a body that starts with '-'.",
    });
  });

  await t.test('rejects -m and -p without a value', () => {
    assert.deepStrictEqual(parseReplyArgs(['123', '-m']), { error: "Option '-m' requires a value." });
    // '#0' must not become a falsy PR that falls back to comment-owner or current-PR lookup
    const zero = { error: 'The PR number must be a positive integer.' };
    assert.deepStrictEqual(parseReplyArgs(['123', 'body', '#0']), zero);
    assert.deepStrictEqual(parseReplyArgs(['123', 'body', '-p', '0']), zero);
    assert.deepStrictEqual(parseReplyArgs(['#0', '123', 'body']), zero);
    assert.deepStrictEqual(parseReplyArgs(['123', 'body', '-p']), { error: "Option '-p' requires a value." });
    assert.deepStrictEqual(parseReplyArgs(['123', '-p', '--body', 'x']), { error: "Option '-p' requires a value." });
  });

  await t.test('allows an option-like body after -m', () => {
    assert.deepStrictEqual(parseReplyArgs(['123', '-m', '--force', 'is', 'now', 'rejected']), {
      prNumber: undefined,
      commentId: 123,
      body: '--force is now rejected',
    });
  });

  await t.test('parses # prefixed comment_id and pr_number', () => {
    const parsed = parseReplyArgs(['#42', '#123', 'Looks', 'great']);
    assert.deepStrictEqual(parsed, {
      prNumber: 42,
      commentId: 123,
      body: 'Looks great',
    });
  });

  await t.test('parses GraphQL thread ID in parseReplyArgs', () => {
    const parsed1 = parseReplyArgs(['PRRT_kwDOAbc123', 'Fixed in commit abc']);
    assert.deepStrictEqual(parsed1, {
      prNumber: undefined,
      commentId: 'PRRT_kwDOAbc123',
      body: 'Fixed in commit abc',
    });

    const parsed2 = parseReplyArgs(['42', 'PRRT_kwDOAbc123', 'Fixed in commit abc']);
    assert.deepStrictEqual(parsed2, {
      prNumber: 42,
      commentId: 'PRRT_kwDOAbc123',
      body: 'Fixed in commit abc',
    });
  });

  await t.test('parses "current" keyword in parseReplyArgs', () => {
    const parsed1 = parseReplyArgs(['current', '123', 'Looks great']);
    assert.deepStrictEqual(parsed1, {
      prNumber: undefined,
      commentId: 123,
      body: 'Looks great',
    });

    const parsed2 = parseReplyArgs(['123', 'Looks great', 'current']);
    assert.deepStrictEqual(parsed2, {
      prNumber: undefined,
      commentId: 123,
      body: 'Looks great',
    });
  });

  await t.test('parses [comment_id, pr_number, ...words] with larger comment ID or hash prefix', () => {
    const parsed1 = parseReplyArgs(['1958291048', '448', 'Fixed', 'in', 'commit']);
    assert.deepStrictEqual(parsed1, {
      prNumber: 448,
      commentId: 1958291048,
      body: 'Fixed in commit',
    });

    const parsed2 = parseReplyArgs(['123', '#448', 'Addressed', 'note']);
    assert.deepStrictEqual(parsed2, {
      prNumber: 448,
      commentId: 123,
      body: 'Addressed note',
    });

    const parsed3 = parseReplyArgs(['123', 'current', 'Addressed', 'note']);
    assert.deepStrictEqual(parsed3, {
      prNumber: undefined,
      commentId: 123,
      body: 'Addressed note',
    });

    const parsed4 = parseReplyArgs(['PRRT_kwDO123', '448', 'Addressed', 'thread']);
    assert.deepStrictEqual(parsed4, {
      prNumber: 448,
      commentId: 'PRRT_kwDO123',
      body: 'Addressed thread',
    });

    const parsed5 = parseReplyArgs(['PRRT_kwDO123', 'current', 'Addressed', 'thread']);
    assert.deepStrictEqual(parsed5, {
      prNumber: undefined,
      commentId: 'PRRT_kwDO123',
      body: 'Addressed thread',
    });

    const parsed6 = parseReplyArgs(['999', '448', 'Fixed', 'in', 'commit']);
    assert.deepStrictEqual(parsed6, {
      prNumber: 448,
      commentId: 999,
      body: 'Fixed in commit',
    });
  });

  await t.test('parses -m and --body flags in parseReplyArgs', () => {
    const res1 = parseReplyArgs(['123', '-m', 'Fixed issue in commit']);
    assert.deepStrictEqual(res1, {
      prNumber: undefined,
      commentId: 123,
      body: 'Fixed issue in commit',
    });

    const res2 = parseReplyArgs(['448', '999', '--body', 'Detailed explanation']);
    assert.deepStrictEqual(res2, {
      prNumber: 448,
      commentId: 999,
      body: 'Detailed explanation',
    });

    const res3 = parseReplyArgs(['PRRT_kwDO123', '-m', 'Thread reply']);
    assert.deepStrictEqual(res3, {
      prNumber: undefined,
      commentId: 'PRRT_kwDO123',
      body: 'Thread reply',
    });
  });

  await t.test('parses PR URL in parseReplyArgs', () => {
    const res = parseReplyArgs(['https://github.com/owner/repo/pull/448', '123', 'URL reply']);
    assert.deepStrictEqual(res, {
      prNumber: 448,
      commentId: 123,
      body: 'URL reply',
      prUrl: 'https://github.com/owner/repo/pull/448',
    });
  });

  await t.test('does not treat a non-anchored /pull/N string as a PR URL', () => {
    const res = parseReplyArgs(['123', 'see', 'notes/pull/5']);
    assert.deepStrictEqual(res, { prNumber: undefined, commentId: 123, body: 'see notes/pull/5' });
  });

  await t.test('parses branch target in parseReplyArgs', () => {
    const res1 = parseReplyArgs(['feature-branch', '123', 'Branch reply']);
    assert.deepStrictEqual(res1, {
      prTarget: 'feature-branch',
      prNumber: undefined,
      commentId: 123,
      body: 'Branch reply',
    });

    const res2 = parseReplyArgs(['feature-branch', '123', '-m', 'Explicit message']);
    assert.deepStrictEqual(res2, {
      prTarget: 'feature-branch',
      prNumber: undefined,
      commentId: 123,
      body: 'Explicit message',
    });
  });

  await t.test('parses -p and --pr flags unambiguously in parseReplyArgs', () => {
    const res1 = parseReplyArgs(['123', '--pr', '448', '-m', 'Reply body']);
    assert.deepStrictEqual(res1, {
      prNumber: 448,
      commentId: 123,
      body: 'Reply body',
    });

    const res2 = parseReplyArgs(['50', '-p', '1000', '-m', 'Small comment on large PR']);
    assert.deepStrictEqual(res2, {
      prNumber: 1000,
      commentId: 50,
      body: 'Small comment on large PR',
    });

    const res3 = parseReplyArgs(['PRRT_abc', '--pr', 'current', '-m', 'Thread reply']);
    assert.deepStrictEqual(res3, {
      prNumber: undefined,
      commentId: 'PRRT_abc',
      body: 'Thread reply',
      pinCurrent: true,
    });

    // Only an explicit '-p current' pins the current PR; positional 'current' is the default
    assert.strictEqual(parseReplyArgs(['-p', 'current', '123', '-m', 'x']).pinCurrent, true);
    assert.strictEqual(parseReplyArgs(['current', '123', 'x']).pinCurrent, undefined);
    assert.strictEqual(parseReplyArgs(['123', '-p', '42', '-m', 'x']).pinCurrent, undefined);
  });

  await t.test('returns empty object for fewer than 2 arguments', () => {
    assert.deepStrictEqual(parseReplyArgs([]), {});
    assert.deepStrictEqual(parseReplyArgs(['123']), {});
  });
});

test('github-pr skill - parseResolveArgs unit tests', async (t) => {
  await t.test("sets pinCurrent only for an explicit '-p current'", () => {
    assert.strictEqual(parseResolveArgs(['-p', 'current', '123']).pinCurrent, true);
    assert.strictEqual(parseResolveArgs(['--pr', 'current', 'PRRT_abc']).pinCurrent, true);
    assert.strictEqual(parseResolveArgs(['current', '123']).pinCurrent, undefined);
    assert.strictEqual(parseResolveArgs(['123']).pinCurrent, undefined);
    assert.strictEqual(parseResolveArgs(['-p', '42', '123']).pinCurrent, undefined);
  });

  await t.test('rejects a non-positive PR number', () => {
    const zero = { error: 'The PR number must be a positive integer.', unresolve: false };
    assert.deepStrictEqual(parseResolveArgs(['-p', '0', 'PRRT_x']), zero);
    assert.deepStrictEqual(parseResolveArgs(['#0', 'PRRT_x']), zero);
    assert.deepStrictEqual(parseResolveArgs(['PRRT_x', '0']), zero);
  });

  await t.test('returns empty object when args is empty', () => {
    assert.deepStrictEqual(parseResolveArgs([]), { unresolve: false });
    assert.deepStrictEqual(parseResolveArgs(undefined), { unresolve: false });
  });

  await t.test('parses single thread ID or numeric comment ID', () => {
    const res1 = parseResolveArgs(['PRRT_abc123']);
    assert.deepStrictEqual(res1, {
      threadId: 'PRRT_abc123',
      prNumber: undefined,
      prTarget: 'current',
      unresolve: false,
    });

    const res2 = parseResolveArgs(['98765']);
    assert.deepStrictEqual(res2, {
      threadId: '98765',
      prNumber: undefined,
      prTarget: 'current',
      unresolve: false,
    });
  });

  await t.test('parses [thread_id, pr_number]', () => {
    const res = parseResolveArgs(['PRRT_abc123', '42']);
    assert.deepStrictEqual(res, {
      threadId: 'PRRT_abc123',
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });
  });

  await t.test('parses [pr_number, thread_id] and [current, thread_id]', () => {
    const res1 = parseResolveArgs(['42', 'PRRT_abc123']);
    assert.deepStrictEqual(res1, {
      threadId: 'PRRT_abc123',
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });

    const res2 = parseResolveArgs(['current', 'PRRT_abc123']);
    assert.deepStrictEqual(res2, {
      threadId: 'PRRT_abc123',
      prNumber: undefined,
      prTarget: 'current',
      unresolve: false,
    });

    const res3 = parseResolveArgs(['42', '12345']);
    assert.deepStrictEqual(res3, {
      threadId: 12345,
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });

    const res4 = parseResolveArgs(['12345', '42']);
    assert.deepStrictEqual(res4, {
      threadId: 12345,
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });

    const res5 = parseResolveArgs(['#42', '12345']);
    assert.deepStrictEqual(res5, {
      threadId: 12345,
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });

    const res6 = parseResolveArgs(['12345', '#42']);
    assert.deepStrictEqual(res6, {
      threadId: 12345,
      prNumber: 42,
      prTarget: '42',
      unresolve: false,
    });
  });

  await t.test('parses --unresolve flag', () => {
    const res1 = parseResolveArgs(['PRRT_abc123', '--unresolve']);
    assert.deepStrictEqual(res1, {
      threadId: 'PRRT_abc123',
      prNumber: undefined,
      prTarget: 'current',
      unresolve: true,
    });

    const res2 = parseResolveArgs(['--unresolve', '42', 'PRRT_abc123']);
    assert.deepStrictEqual(res2, {
      threadId: 'PRRT_abc123',
      prNumber: 42,
      prTarget: '42',
      unresolve: true,
    });
  });

  await t.test('parses PR URL in parseResolveArgs', () => {
    const res = parseResolveArgs(['https://github.com/owner/repo/pull/448', '9999']);
    assert.deepStrictEqual(res, {
      threadId: 9999,
      prNumber: 448,
      prTarget: '448',
      unresolve: false,
      prUrl: 'https://github.com/owner/repo/pull/448',
    });
  });

  await t.test('rejects mistyped flags so a typo never resolves the thread', () => {
    assert.deepStrictEqual(parseResolveArgs(['PRRT_x', '--unresolved']), {
      error: 'Unknown option: --unresolved',
      unresolve: false,
    });
    assert.deepStrictEqual(parseResolveArgs(['PRRT_x', '-u']), { error: 'Unknown option: -u', unresolve: false });
  });

  await t.test('rejects -p without a value and extra positional arguments', () => {
    assert.deepStrictEqual(parseResolveArgs(['PRRT_x', '-p']), {
      error: "Option '-p' requires a value.",
      unresolve: false,
    });
    assert.deepStrictEqual(parseResolveArgs(['42', 'PRRT_x', 'extra']), {
      error: 'Unexpected argument: extra',
      unresolve: false,
    });
    assert.deepStrictEqual(parseResolveArgs(['-p', '42', 'PRRT_x', 'extra', '--unresolve']), {
      error: 'Unexpected argument: extra',
      unresolve: true,
    });
  });

  await t.test('parses -p and --pr flags unambiguously in parseResolveArgs', () => {
    const res1 = parseResolveArgs(['50', '--pr', '1000']);
    assert.deepStrictEqual(res1, {
      threadId: '50',
      prNumber: 1000,
      prTarget: '1000',
      unresolve: false,
    });

    const res2 = parseResolveArgs(['PRRT_abc', '-p', '448', '--unresolve']);
    assert.deepStrictEqual(res2, {
      threadId: 'PRRT_abc',
      prNumber: 448,
      prTarget: '448',
      unresolve: true,
    });
  });
});

test('github-pr skill - respondComment unit tests', async (t) => {
  await t.test('throws when body is empty or whitespace', async () => {
    await assert.rejects(async () => {
      await respondComment({
        octokit: {},
        owner: 'testowner',
        repo: 'testrepo',
        prNumber: 10,
        body: '',
      });
    }, /Comment body cannot be empty/);
  });

  await t.test('creates general issue comment when commentId is general or 0', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        issues: {
          createComment: async (params) => {
            captured = params;
            return { data: { id: 777 } };
          },
        },
      },
    };

    const resGeneral = await respondComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      commentId: 'general',
      body: 'General feedback note',
    });
    assert.strictEqual(resGeneral.type, 'general_comment');
    assert.strictEqual(captured.issue_number, 42);
    assert.strictEqual(captured.body, 'General feedback note');

    const resZero = await respondComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      commentId: 0,
      body: 'Zero comment note',
    });
    assert.strictEqual(resZero.type, 'general_comment');
    assert.strictEqual(captured.body, 'Zero comment note');
  });

  await t.test('delegates to replyComment when commentId is numeric', async () => {
    let capturedReply = null;
    const mockOctokit = {
      rest: {
        pulls: {
          createReplyForReviewComment: async (params) => {
            capturedReply = params;
            return { data: { id: 888 } };
          },
        },
      },
    };

    const res = await respondComment({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      prNumber: 42,
      commentId: 301,
      body: 'Review thread reply',
    });

    assert.strictEqual(res.type, 'review_reply');
    assert.strictEqual(capturedReply.comment_id, 301);
    assert.strictEqual(capturedReply.pull_number, 42);
    assert.strictEqual(capturedReply.body, 'Review thread reply');
  });
});

test('github-pr skill - parseRespondArgs unit tests', async (t) => {
  await t.test('rejects a non-positive PR number', () => {
    const zero = { error: 'The PR number must be a positive integer.' };
    assert.deepStrictEqual(parseRespondArgs(['-p', '0', 'general', 'hi']), zero);
    assert.deepStrictEqual(parseRespondArgs(['#0', 'general', 'hi']), zero);
    assert.strictEqual(parseRespondArgs(['#10', 'general', 'hi']).prTarget, '#10');
  });

  await t.test("sets pinCurrent only for an explicit '-p current'", () => {
    assert.strictEqual(parseRespondArgs(['-p', 'current', 'PRRT_abc', 'Thanks']).pinCurrent, true);
    assert.strictEqual(parseRespondArgs(['--pr', 'current', '-m', 'Thanks']).pinCurrent, true);
    assert.strictEqual(parseRespondArgs(['current', 'PRRT_abc', 'Thanks']).pinCurrent, undefined);
    assert.strictEqual(parseRespondArgs(['PRRT_abc', 'Thanks']).pinCurrent, undefined);
    assert.strictEqual(parseRespondArgs(['-p', '42', 'general', 'hi']).pinCurrent, undefined);
  });

  await t.test('returns empty object when args is empty', () => {
    assert.deepStrictEqual(parseRespondArgs([]), {});
    assert.deepStrictEqual(parseRespondArgs(), {});
  });

  await t.test('parses general comment on current PR', () => {
    const res = parseRespondArgs(['general', 'Great', 'job', 'team']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      commentId: 'general',
      body: 'Great job team',
    });
  });

  await t.test('parses [current, general, ...words]', () => {
    const res = parseRespondArgs(['current', 'general', 'Looks', 'clean']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      commentId: 'general',
      body: 'Looks clean',
    });
  });

  await t.test('parses [current, comment_id, ...words]', () => {
    const res = parseRespondArgs(['current', '999', 'Resolved', 'in', 'commit']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      commentId: 999,
      body: 'Resolved in commit',
    });
  });

  await t.test('parses [pr_number, comment_id, ...words]', () => {
    const res = parseRespondArgs(['448', '999', 'Resolved', 'in', 'commit']);
    assert.deepStrictEqual(res, {
      prTarget: '448',
      commentId: 999,
      body: 'Resolved in commit',
    });
  });

  await t.test('parses [comment_id, pr_number, ...words] with larger comment ID', () => {
    const res = parseRespondArgs(['999', '448', 'Resolved', 'in', 'commit']);
    assert.deepStrictEqual(res, {
      prTarget: '448',
      commentId: 999,
      body: 'Resolved in commit',
    });
  });

  await t.test('parses [pr_number, general, ...words]', () => {
    const res = parseRespondArgs(['448', 'general', 'PR', 'level', 'note']);
    assert.deepStrictEqual(res, {
      prTarget: '448',
      commentId: 'general',
      body: 'PR level note',
    });
  });

  await t.test('parses [pr_number, quoted body] and [#pr_number, ...words] with omitted commentId', () => {
    assert.deepStrictEqual(parseRespondArgs(['448', 'Direct note without general']), {
      prTarget: '448',
      commentId: 'general',
      body: 'Direct note without general',
    });
    assert.deepStrictEqual(parseRespondArgs(['#448', 'Direct', 'note', 'without', 'general']), {
      prTarget: '#448',
      commentId: 'general',
      body: 'Direct note without general',
    });
  });

  await t.test('rejects a bare leading number followed by unquoted words as ambiguous', () => {
    const res = parseRespondArgs(['5', 'files', 'changed']);
    assert.ok(res.error);
    assert.match(res.error, /^Ambiguous arguments: '5'/);
    assert.strictEqual(res.body, undefined);
  });

  await t.test('rejects unknown options and -m / -p without a value', () => {
    assert.deepStrictEqual(parseRespondArgs(['--dry-run', 'text']), {
      error: "Unknown option: --dry-run. Use -m for a body that starts with '-'.",
    });
    assert.deepStrictEqual(parseRespondArgs(['general', '-m']), { error: "Option '-m' requires a value." });
    assert.deepStrictEqual(parseRespondArgs(['-p']), { error: "Option '-p' requires a value." });
  });

  await t.test('parses -p / --pr with an optional comment ID', () => {
    assert.deepStrictEqual(parseRespondArgs(['-p', '5', 'files', 'changed']), {
      prTarget: '5',
      commentId: 'general',
      body: 'files changed',
    });
    assert.deepStrictEqual(parseRespondArgs(['--pr', '448', '999', '-m', 'Addressed']), {
      prTarget: '448',
      commentId: 999,
      body: 'Addressed',
    });
    assert.deepStrictEqual(parseRespondArgs(['-p', 'feat-x', 'general', 'Overall', 'LGTM']), {
      prTarget: 'feat-x',
      commentId: 'general',
      body: 'Overall LGTM',
    });
  });

  await t.test('parses bare words targeting current PR', () => {
    const res = parseRespondArgs(['Direct', 'comment', 'on', 'current', 'PR']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      commentId: 'general',
      body: 'Direct comment on current PR',
    });
  });

  await t.test('parses [branch_name, comment_id, ...words]', () => {
    const res = parseRespondArgs(['feat-x', '123', 'Fixed', 'here']);
    assert.deepStrictEqual(res, {
      prTarget: 'feat-x',
      commentId: 123,
      body: 'Fixed here',
    });
  });

  await t.test('parses GraphQL thread ID in parseRespondArgs', () => {
    const res1 = parseRespondArgs(['PRRT_kwDOAbc123', 'Fixed', 'here']);
    assert.deepStrictEqual(res1, {
      prTarget: 'current',
      commentId: 'PRRT_kwDOAbc123',
      body: 'Fixed here',
    });

    const res2 = parseRespondArgs(['448', 'PRRT_kwDOAbc123', 'Fixed', 'here']);
    assert.deepStrictEqual(res2, {
      prTarget: '448',
      commentId: 'PRRT_kwDOAbc123',
      body: 'Fixed here',
    });
  });

  await t.test('parses # prefixed PR number and comment ID in parseRespondArgs', () => {
    const res = parseRespondArgs(['#448', '#999', 'Resolved', 'in', 'commit']);
    assert.deepStrictEqual(res, {
      prTarget: '#448',
      commentId: 999,
      body: 'Resolved in commit',
    });
  });

  await t.test('parses -m and --body flags in parseRespondArgs', () => {
    const res1 = parseRespondArgs(['general', '-m', 'Overall LGTM']);
    assert.deepStrictEqual(res1, {
      prTarget: 'current',
      commentId: 'general',
      body: 'Overall LGTM',
    });

    const res2 = parseRespondArgs(['448', '999', '--body', 'Addressed in commit']);
    assert.deepStrictEqual(res2, {
      prTarget: '448',
      commentId: 999,
      body: 'Addressed in commit',
    });

    const res3 = parseRespondArgs(['-m', 'Quick comment']);
    assert.deepStrictEqual(res3, {
      prTarget: 'current',
      commentId: 'general',
      body: 'Quick comment',
    });
  });

  await t.test('parses PR URL in parseRespondArgs', () => {
    const res = parseRespondArgs(['https://github.com/owner/repo/pull/448', 'general', 'URL comment']);
    // The URL is kept as the target so findPR can check that it belongs to the target repository
    assert.deepStrictEqual(res, {
      prTarget: 'https://github.com/owner/repo/pull/448',
      commentId: 'general',
      body: 'URL comment',
    });
  });
});

test('github-pr skill - parseUpdateArgs unit tests', async (t) => {
  await t.test('returns empty object when args is empty', () => {
    assert.deepStrictEqual(parseUpdateArgs([]), {});
    assert.deepStrictEqual(parseUpdateArgs(), {});
  });

  await t.test('parses single title argument for current PR', () => {
    const res = parseUpdateArgs(['fix: typo in provider']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      title: 'fix: typo in provider',
      body: undefined,
    });
  });

  await t.test('parses [title, body] targeting current PR', () => {
    const res = parseUpdateArgs(['fix: typo in provider', 'Detailed description body']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      title: 'fix: typo in provider',
      body: 'Detailed description body',
    });
  });

  await t.test('parses [current, title]', () => {
    const res = parseUpdateArgs(['current', 'fix: updated title']);
    assert.deepStrictEqual(res, {
      prTarget: 'current',
      title: 'fix: updated title',
      body: undefined,
    });
  });

  await t.test('parses [pr_number, title]', () => {
    const res = parseUpdateArgs(['448', 'fix: updated title']);
    assert.deepStrictEqual(res, {
      prTarget: '448',
      title: 'fix: updated title',
      body: undefined,
    });
  });

  await t.test('parses # prefixed [pr_number, title]', () => {
    const res = parseUpdateArgs(['#448', 'fix: updated title']);
    assert.deepStrictEqual(res, {
      prTarget: '#448',
      title: 'fix: updated title',
      body: undefined,
    });
  });

  await t.test('parses [pr_number, title, body]', () => {
    const res = parseUpdateArgs(['448', 'fix: title', 'Line 1', 'Line 2']);
    assert.deepStrictEqual(res, {
      prTarget: '448',
      title: 'fix: title',
      body: 'Line 1 Line 2',
    });
  });

  await t.test('parses [branch, title, body]', () => {
    const res = parseUpdateArgs(['my-branch', 'fix: title', 'Description body']);
    assert.deepStrictEqual(res, {
      prTarget: 'my-branch',
      title: 'fix: title',
      body: 'Description body',
    });
  });

  await t.test('parses --title and --body flags in parseUpdateArgs', () => {
    const res1 = parseUpdateArgs(['--title', 'New title', '--body', 'New description']);
    assert.deepStrictEqual(res1, {
      prTarget: 'current',
      title: 'New title',
      body: 'New description',
    });

    const res2 = parseUpdateArgs(['448', '-t', 'Updated title']);
    assert.deepStrictEqual(res2, {
      prTarget: '448',
      title: 'Updated title',
      body: undefined,
    });

    const res3 = parseUpdateArgs(['-b=Updated body only', 'current']);
    assert.deepStrictEqual(res3, {
      prTarget: 'current',
      title: undefined,
      body: 'Updated body only',
    });

    const res4 = parseUpdateArgs(['--body-file', 'path/to/desc.md', '448']);
    assert.deepStrictEqual(res4, {
      prTarget: '448',
      title: undefined,
      body: undefined,
      bodyFile: 'path/to/desc.md',
    });

    const res5 = parseUpdateArgs(['-F=path/to/desc.md', 'current']);
    assert.deepStrictEqual(res5, {
      prTarget: 'current',
      title: undefined,
      body: undefined,
      bodyFile: 'path/to/desc.md',
    });
  });

  await t.test('parses --state / -s flags and PR URLs in parseUpdateArgs', () => {
    const res1 = parseUpdateArgs(['--state', 'closed']);
    assert.deepStrictEqual(res1, {
      prTarget: 'current',
      title: undefined,
      body: undefined,
      state: 'closed',
    });

    const res2 = parseUpdateArgs(['https://github.com/owner/repo/pull/448', '-s=open', '-t', 'Reopened PR']);
    assert.deepStrictEqual(res2, {
      prTarget: 'https://github.com/owner/repo/pull/448',
      title: 'Reopened PR',
      body: undefined,
      state: 'open',
    });
  });

  await t.test('printHelp documents -F and --body-file options', () => {
    let captured = '';
    const origLog = console.log;
    try {
      console.log = (msg) => {
        captured += msg + '\n';
      };
      printUpdateHelp();
      assert.ok(captured.includes('-F, --body-file <path>'));
      assert.ok(captured.includes('--body-file path'));
      assert.ok(captured.includes('--ready  '));
      assert.ok(captured.includes('--draft  '));
      assert.ok(captured.includes('[--ready|--draft]'));
    } finally {
      console.log = origLog;
    }
  });

  await t.test('parseUpdateArgs returns error when option requires value but is at end of args', () => {
    const res1 = parseUpdateArgs(['99', '-t', 'Title', '--body-file']);
    assert.deepStrictEqual(res1, { error: "Option '--body-file' requires a value." });

    const res2 = parseUpdateArgs(['-t']);
    assert.deepStrictEqual(res2, { error: "Option '-t' requires a value." });

    const res3 = parseUpdateArgs(['-b']);
    assert.deepStrictEqual(res3, { error: "Option '-b' requires a value." });

    const res4 = parseUpdateArgs(['-s']);
    assert.deepStrictEqual(res4, { error: "Option '-s' requires a value." });
  });

  await t.test('parseUpdateArgs returns error when option requires value but is empty with =', () => {
    const res1 = parseUpdateArgs(['99', '-t', 'Title', '--body-file=']);
    assert.deepStrictEqual(res1, { error: "Option '--body-file' requires a value." });

    const res2 = parseUpdateArgs(['-F=']);
    assert.deepStrictEqual(res2, { error: "Option '-F' requires a value." });

    const res3 = parseUpdateArgs(['--title=']);
    assert.deepStrictEqual(res3, { error: "Option '--title' requires a value." });

    const res4 = parseUpdateArgs(['-b=']);
    assert.deepStrictEqual(res4, { error: "Option '-b' requires a value." });

    const res5 = parseUpdateArgs(['--state=']);
    assert.deepStrictEqual(res5, { error: "Option '--state' requires a value." });
  });
});

test('github-pr skill - parseCreateArgs unit tests', async (t) => {
  await t.test('returns empty object when args is empty or undefined', () => {
    assert.deepStrictEqual(parseCreateArgs([]), {});
    assert.deepStrictEqual(parseCreateArgs(null), {});
  });

  await t.test('parses positional title and body arguments', () => {
    const res1 = parseCreateArgs(['feat: new feature', 'Detailed PR description']);
    assert.deepStrictEqual(res1, {
      title: 'feat: new feature',
      body: 'Detailed PR description',
      draft: false,
      json: false,
    });

    const res2 = parseCreateArgs(['fix: bug fix']);
    assert.deepStrictEqual(res2, {
      title: 'fix: bug fix',
      draft: false,
      json: false,
    });
  });

  await t.test('parses flags for title, body, head, base, draft, repo, and json', () => {
    const res1 = parseCreateArgs([
      '-t',
      'feat: flag title',
      '-b',
      'Flag body',
      '--head',
      'feature-branch',
      '--base',
      'main',
      '-d',
      '-r',
      'rancher/repo',
      '--json',
    ]);
    assert.deepStrictEqual(res1, {
      title: 'feat: flag title',
      body: 'Flag body',
      head: 'feature-branch',
      base: 'main',
      repo: 'rancher/repo',
      draft: true,
      json: true,
    });

    const res2 = parseCreateArgs([
      '--title=Equals title',
      '--message=Equals message',
      '--head=branch-a',
      '--base=dev',
      '--draft',
      '--repo=owner/repo',
    ]);
    assert.deepStrictEqual(res2, {
      title: 'Equals title',
      body: 'Equals message',
      head: 'branch-a',
      base: 'dev',
      repo: 'owner/repo',
      draft: true,
      json: false,
    });
  });

  await t.test('returns an error when a value option is missing its value', () => {
    assert.deepStrictEqual(parseCreateArgs(['-t']), { error: "Option '-t' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['--body']), { error: "Option '--body' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['--head=']), { error: "Option '--head' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['--title=']), { error: "Option '--title' requires a value." });
  });

  await t.test('rejects option-like values for title, repo, head, and base', () => {
    assert.deepStrictEqual(parseCreateArgs(['--repo', '--draft']), { error: "Option '--repo' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['-r', '-d']), { error: "Option '-r' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['--head', '--json']), { error: "Option '--head' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['--base=-x']), { error: "Option '--base' requires a value." });
    assert.deepStrictEqual(parseCreateArgs(['-t', '--draft']), { error: "Option '-t' requires a value." });
  });

  await t.test('accepts dash-prefixed and explicitly empty body values', () => {
    assert.deepStrictEqual(parseCreateArgs(['-t', 'docs: list', '-b', '- item one']), {
      title: 'docs: list',
      body: '- item one',
      draft: false,
      json: false,
    });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'docs: empty', '-b', '']), {
      title: 'docs: empty',
      body: '',
      draft: false,
      json: false,
    });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'docs: empty', '--body=']), {
      title: 'docs: empty',
      body: '',
      draft: false,
      json: false,
    });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'docs: rule', '-b', '---\nfooter']), {
      title: 'docs: rule',
      body: '---\nfooter',
      draft: false,
      json: false,
    });
  });

  await t.test('rejects option-like body values', () => {
    assert.deepStrictEqual(parseCreateArgs(['-t', 'x', '--body', '--draft']), {
      error: "Option '--body' requires a value.",
    });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'x', '--body=--draft']), {
      error: "Option '--body' requires a value.",
    });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'x', '-m', '-d']), { error: "Option '-m' requires a value." });
  });

  await t.test('rejects unknown option-like tokens', () => {
    assert.deepStrictEqual(parseCreateArgs(['-t', 'x', '--force']), { error: "Unknown option '--force'." });
    assert.deepStrictEqual(parseCreateArgs(['-t', 'x', '-5']), { error: "Unknown option '-5'." });
  });
});

test('github-pr skill - createPR unit tests', async (t) => {
  await t.test('throws when title is empty or missing', async () => {
    await assert.rejects(
      async () => {
        await createPR({
          octokit: {},
          owner: 'rancher',
          repo: 'terraform-provider-file',
          title: '',
        });
      },
      { message: 'PR title is required.' },
    );
  });

  await t.test('throws when head branch cannot be resolved', async () => {
    mockMethod(t, sys, 'execFileAsync', async () => ({ stdout: '' }));
    await assert.rejects(
      async () => {
        await createPR({
          octokit: {},
          owner: 'rancher',
          repo: 'terraform-provider-file',
          title: 'feat: sample title',
          head: '',
        });
      },
      { message: /Unable to determine head branch/ },
    );
  });

  await t.test('creates pull request successfully with base and draft', async () => {
    let capturedPayload = null;
    const mockOctokit = {
      rest: {
        pulls: {
          create: async (payload) => {
            capturedPayload = payload;
            return {
              data: {
                number: 456,
                title: payload.title,
                html_url: 'https://github.com/rancher/terraform-provider-file/pull/456',
                draft: payload.draft,
                base: { ref: payload.base },
                head: { ref: payload.head },
              },
            };
          },
        },
      },
    };

    const res = await createPR({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      title: 'feat: add git push skill',
      body: 'Detailed description here',
      head: 'add-commit-push-skills',
      headOwner: 'rancher',
      base: 'main',
      draft: true,
    });

    assert.strictEqual(res.number, 456);
    assert.strictEqual(res.title, 'feat: add git push skill');
    assert.deepStrictEqual(capturedPayload, {
      owner: 'rancher',
      repo: 'terraform-provider-file',
      title: 'feat: add git push skill',
      body: 'Detailed description here',
      head: 'add-commit-push-skills',
      base: 'main',
      draft: true,
    });
  });

  await t.test('uses the push remote of the head branch, not the current branch', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (args[0] === 'config' && args[2] === 'branch.other.pushRemote') {
        return { stdout: 'otherfork\n' };
      }
      if (args[0] === 'config') {
        throw new Error('unset');
      }
      const urls = { otherfork: 'git@github.com:someone/repo.git', origin: 'git@github.com:me/repo.git' };
      if (args[0] === 'remote' && urls[args.at(-1)]) {
        return { stdout: `${urls[args.at(-1)]}\n` };
      }
      throw new Error(`unexpected ${cmd} ${args.join(' ')}`);
    });
    let head = null;
    const octokit = {
      rest: {
        pulls: {
          create: async (payload) => {
            head = payload.head;
            return { data: { number: 1, title: payload.title, html_url: 'u', draft: false, base: {}, head: {} } };
          },
        },
      },
    };
    await createPR({ octokit, owner: 'rancher', repo: 'r', title: 'feat: x', head: 'other' });
    assert.strictEqual(head, 'someone:other');
  });

  await t.test('formats head as headOwner:branch for cross-repository fork PRs', async () => {
    let capturedPayload = null;
    const mockOctokit = {
      rest: {
        pulls: {
          create: async (payload) => {
            capturedPayload = payload;
            return { data: { number: 457 } };
          },
        },
      },
    };

    await createPR({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      title: 'fix: cross-repo fork pr',
      head: 'my-feature',
      headOwner: 'matttrach',
    });

    assert.strictEqual(capturedPayload.head, 'matttrach:my-feature');
    assert.strictEqual(capturedPayload.base, 'main');
    assert.strictEqual(capturedPayload.draft, false);
  });

  await t.test('uses a fork tracking remote for the head owner when origin is the base repository', async () => {
    // gh repo fork layout: origin is the base repository and the branch tracks the fork remote
    const config = { 'branch.feat.remote': 'myfork' };
    const urls = { origin: 'https://github.com/rancher/repo.git', myfork: 'git@github.com:me/repo.git' };
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'config') {
        if (config[args[2]] === undefined) {
          throw new Error('unset');
        }
        return { stdout: `${config[args[2]]}\n` };
      }
      if (cmd === 'git' && args[0] === 'remote' && args[1] === 'get-url' && urls[args.at(-1)]) {
        return { stdout: `${urls[args.at(-1)]}\n` };
      }
      throw new Error(`unexpected ${cmd} ${args.join(' ')}`);
    });
    let head = null;
    const octokit = {
      rest: {
        pulls: {
          create: async (payload) => {
            head = payload.head;
            return { data: { number: 1, title: payload.title, html_url: 'u', draft: false, base: {}, head: {} } };
          },
        },
      },
    };
    await createPR({ octokit, owner: 'rancher', repo: 'repo', title: 'feat: x', head: 'feat' });
    assert.strictEqual(head, 'me:feat');
  });

  await t.test('preserves head when already scoped with a colon', async () => {
    let capturedPayload = null;
    const mockOctokit = {
      rest: {
        pulls: {
          create: async (payload) => {
            capturedPayload = payload;
            return { data: { number: 458 } };
          },
        },
      },
    };

    await createPR({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      title: 'fix: already scoped head',
      head: 'other-fork:my-feature',
      headOwner: 'matttrach',
    });

    assert.strictEqual(capturedPayload.head, 'other-fork:my-feature');
  });
});

test('github-pr skill - remediate_pr unit tests', async (t) => {
  await t.test('isWindowsComment identifies Windows-specific suggestions and excludes POSIX comments', () => {
    assert.strictEqual(isWindowsComment('Use PowerShell for execution'), true);
    assert.strictEqual(isWindowsComment('Check cmd.exe compatibility'), true);
    assert.strictEqual(isWindowsComment('This might fail on Windows systems'), true);
    assert.strictEqual(isWindowsComment('Support win32 path separators'), true);
    assert.strictEqual(isWindowsComment('Run script.bat or setup.cmd'), true);
    assert.strictEqual(isWindowsComment('Handle backslash separator in path'), true);
    assert.strictEqual(isWindowsComment('Check drive letter C:\\project'), true);

    assert.strictEqual(isWindowsComment('Refactor async handler to return a promise'), false);
    assert.strictEqual(isWindowsComment('Fix subject line length limit'), false);
    assert.strictEqual(isWindowsComment(''), false);
    assert.strictEqual(isWindowsComment(null), false);
  });

  await t.test('normalizeThreads formats raw review threads cleanly', () => {
    const raw = [
      {
        id: 'PRRT_123',
        isResolved: false,
        comments: {
          nodes: [
            {
              databaseId: 999,
              path: 'tools/validator.js',
              line: 42,
              author: { login: 'copilot' },
              body: 'Fix logic error',
            },
          ],
        },
      },
    ];

    const normalized = normalizeThreads(raw);
    assert.strictEqual(normalized.length, 1);
    assert.deepStrictEqual(normalized[0], {
      threadId: 'PRRT_123',
      isResolved: false,
      path: 'tools/validator.js',
      line: 42,
      author: 'copilot',
      body: 'Fix logic error',
      comments: [
        {
          id: 999,
          author: 'copilot',
          body: 'Fix logic error',
          path: 'tools/validator.js',
          line: 42,
        },
      ],
    });
  });

  await t.test('filterActionable separates resolved and Windows comments from actionable items', () => {
    const threads = [
      {
        threadId: 'T1',
        isResolved: true,
        body: 'Already done',
        comments: [],
      },
      {
        threadId: 'T2',
        isResolved: false,
        body: 'Add Windows powershell support',
        comments: [],
      },
      {
        threadId: 'T3',
        isResolved: false,
        body: 'Validate commit subject line length',
        comments: [],
      },
    ];

    const { actionable, ignored } = filterActionable(threads);
    assert.strictEqual(actionable.length, 1);
    assert.strictEqual(actionable[0].threadId, 'T3');
    assert.strictEqual(ignored.length, 2);
    assert.strictEqual(ignored[0].threadId, 'T1');
    assert.strictEqual(ignored[1].threadId, 'T2');
  });

  await t.test('chunkCycles partitions items into 2-item cycles', () => {
    const items = ['A', 'B', 'C', 'D', 'E'];
    const cycles = chunkCycles(items, 2);
    assert.deepStrictEqual(cycles, [['A', 'B'], ['C', 'D'], ['E']]);
    assert.deepStrictEqual(chunkCycles([], 2), []);
  });

  await t.test('parseRemediateArgs handles defaults and CLI flags', () => {
    assert.deepStrictEqual(parseRemediateArgs([]), { prTarget: 'current' });
    assert.deepStrictEqual(parseRemediateArgs(['458', '--json']), {
      prTarget: '458',
      json: true,
    });
    assert.deepStrictEqual(parseRemediateArgs(['--close', 'PRRT_123', '-m', 'Fixed issue']), {
      prTarget: 'current',
      close: 'PRRT_123',
      message: 'Fixed issue',
    });
  });

  await t.test('parseRemediateArgs returns an error for missing or option-like values', () => {
    assert.deepStrictEqual(parseRemediateArgs(['--close']), { error: "Option '--close' requires a thread ID value." });
    assert.deepStrictEqual(parseRemediateArgs(['-c', '--json']), { error: "Option '-c' requires a thread ID value." });
    assert.deepStrictEqual(parseRemediateArgs(['--close=']), { error: "Option '--close' requires a thread ID value." });
    assert.deepStrictEqual(parseRemediateArgs(['-c=-m']), { error: "Option '-c' requires a thread ID value." });
    assert.deepStrictEqual(parseRemediateArgs(['--close', 'PRRT_1', '-m']), { error: "Option '-m' requires a value." });
    assert.deepStrictEqual(parseRemediateArgs(['--message=']), { error: "Option '--message' requires a value." });
  });

  await t.test('parseRemediateArgs accepts dash-prefixed message values', () => {
    assert.deepStrictEqual(parseRemediateArgs(['-c', 'PRRT_1', '-m', '- fixed in abc123']), {
      prTarget: 'current',
      close: 'PRRT_1',
      message: '- fixed in abc123',
    });
  });

  await t.test('parseRemediateArgs rejects option-like message values', () => {
    assert.deepStrictEqual(parseRemediateArgs(['--close', 'PRRT_1', '--message', '--json']), {
      error: "Option '--message' requires a value.",
    });
    assert.deepStrictEqual(parseRemediateArgs(['-c', 'PRRT_1', '-m=--json']), {
      error: "Option '-m' requires a value.",
    });
  });

  await t.test('parseRemediateArgs rejects unknown option-like tokens', () => {
    assert.deepStrictEqual(parseRemediateArgs(['-5']), { error: "Unknown option '-5'." });
    assert.deepStrictEqual(parseRemediateArgs(['458', '--force']), { error: "Unknown option '--force'." });
  });

  await t.test('parseRemediateArgs rejects empty or blank separated values', () => {
    assert.deepStrictEqual(parseRemediateArgs(['--close', '', '-m', 'x']), {
      error: "Option '--close' requires a thread ID value.",
    });
    assert.deepStrictEqual(parseRemediateArgs(['-c', 'PRRT_1', '--message', '']), {
      error: "Option '--message' requires a value.",
    });
    assert.deepStrictEqual(parseRemediateArgs(['-c', 'PRRT_1', '-m', '   ']), {
      error: "Option '-m' requires a value.",
    });
    assert.deepStrictEqual(parseRemediateArgs(['-c=  ', '-m', 'x']), {
      error: "Option '-c' requires a thread ID value.",
    });
  });

  await t.test('parseRemediateArgs requires --close and --message together', () => {
    assert.deepStrictEqual(parseRemediateArgs(['--close', 'PRRT_1']), {
      error: 'Option --close requires -m/--message to specify the resolution explanation.',
    });
    assert.deepStrictEqual(parseRemediateArgs(['458', '-m', 'Fixed']), {
      error: 'Option -m/--message is only valid together with --close.',
    });
  });

  await t.test('parseRemediateArgs rejects extra positional arguments', () => {
    assert.deepStrictEqual(parseRemediateArgs(['458', '123abc']), {
      error: "Unexpected extra argument '123abc'. Only one PR target is allowed.",
    });
    assert.deepStrictEqual(parseRemediateArgs(['458', '--json', '459']), {
      error: "Unexpected extra argument '459'. Only one PR target is allowed.",
    });
  });

  await t.test('closeThread throws when threadId or message is missing', async () => {
    await assert.rejects(async () => closeThread({ threadId: '', message: 'test' }), /Thread ID is required/);
    await assert.rejects(async () => closeThread({ threadId: 'T1', message: '   ' }), /Reply message is required/);
  });
});

test('github-pr skill - hide_copilot_review unit tests', async (t) => {
  await t.test('isCopilotReview correctly identifies Copilot review summaries', () => {
    const validCopilotReview = {
      author: { login: 'copilot-pull-request-reviewer' },
      body: '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended\nSummary...',
    };
    assert.strictEqual(isCopilotReview(validCopilotReview), true);

    const humanReview = {
      author: { login: 'matttrach' },
      body: '<!-- ccr-overview-v2 --> Changes recommended',
    };
    assert.strictEqual(isCopilotReview(humanReview), false);

    const normalBotComment = {
      author: { login: 'copilot-pull-request-reviewer' },
      body: 'Regular line comment without review overview markers',
    };
    assert.strictEqual(isCopilotReview(normalBotComment), false);

    assert.strictEqual(isCopilotReview(null), false);
    assert.strictEqual(isCopilotReview({}), false);
  });

  await t.test('parseHideArgs handles defaults, dry-run, json, and target flags', () => {
    assert.deepStrictEqual(parseHideArgs([]), {
      prTarget: 'current',
      dryRun: false,
      json: false,
    });

    assert.deepStrictEqual(parseHideArgs(['458', '--dry-run', '--json']), {
      prTarget: '458',
      dryRun: true,
      json: true,
    });

    assert.deepStrictEqual(parseHideArgs(['-n', '-h']), {
      prTarget: 'current',
      dryRun: true,
      json: false,
      help: true,
    });
  });

  await t.test('parseHideArgs rejects unknown option-like tokens', () => {
    assert.deepStrictEqual(parseHideArgs(['-5']), { error: "Unknown option '-5'." });
    assert.deepStrictEqual(parseHideArgs(['458', '--force']), { error: "Unknown option '--force'." });
  });

  await t.test('parseHideArgs rejects extra positional arguments', () => {
    assert.deepStrictEqual(parseHideArgs(['458', '123abc']), {
      error: "Unexpected extra argument '123abc'. Only one PR target is allowed.",
    });
    assert.deepStrictEqual(parseHideArgs(['current', '458']), {
      error: "Unexpected extra argument '458'. Only one PR target is allowed.",
    });
  });

  await t.test('minimizeComment throws when subjectId is missing', async () => {
    await assert.rejects(async () => minimizeComment({ octokit: {}, subjectId: '' }), /subjectId is required/);
  });

  await t.test('minimizeComment invokes GraphQL mutation with classifier', async () => {
    let capturedQuery = null;
    let capturedVariables = null;
    const mockOctokit = {
      graphql: async (query, vars) => {
        capturedQuery = query;
        capturedVariables = vars;
        return {
          minimizeComment: {
            minimizedComment: {
              isMinimized: true,
              minimizedReason: 'resolved',
            },
          },
        };
      },
    };

    const res = await minimizeComment({
      octokit: mockOctokit,
      subjectId: 'PRR_123',
      classifier: 'RESOLVED',
    });

    assert.strictEqual(res.isMinimized, true);
    assert.strictEqual(res.minimizedReason, 'resolved');
    assert.ok(capturedQuery.includes('minimizeComment'));
    assert.deepStrictEqual(capturedVariables, {
      input: {
        subjectId: 'PRR_123',
        classifier: 'RESOLVED',
      },
    });
  });

  await t.test('hideResolvedCopilotReviews minimizes reviews when associated threads are resolved', async () => {
    const minimizedIds = [];
    const mockOctokit = {
      graphql: async (query, vars) => {
        if (query.includes('MinimizeComment')) {
          minimizedIds.push(vars.input.subjectId);
          return {
            minimizeComment: {
              minimizedComment: { isMinimized: true, minimizedReason: 'resolved' },
            },
          };
        }
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                nodes: [
                  {
                    id: 'PRRT_1',
                    isResolved: true,
                    comments: { nodes: [{ databaseId: 101 }] },
                  },
                  {
                    id: 'PRRT_2',
                    isResolved: true,
                    comments: { nodes: [{ databaseId: 102 }] },
                  },
                ],
              },
              reviews: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    id: 'PRR_COPILOT_RESOLVED',
                    databaseId: 501,
                    author: { login: 'copilot-pull-request-reviewer' },
                    body: '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended',
                    isMinimized: false,
                    comments: { nodes: [{ databaseId: 101 }, { databaseId: 102 }] },
                  },
                  {
                    id: 'PRR_COPILOT_ALREADY_MINIMIZED',
                    databaseId: 502,
                    author: { login: 'copilot-pull-request-reviewer' },
                    body: '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended',
                    isMinimized: true,
                    comments: { nodes: [{ databaseId: 101 }] },
                  },
                ],
              },
            },
          },
        };
      },
    };

    const res = await hideResolvedCopilotReviews({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      prNumber: 458,
    });

    assert.strictEqual(res.hiddenCount, 1);
    assert.strictEqual(res.hiddenReviews[0].id, 'PRR_COPILOT_RESOLVED');
    assert.deepStrictEqual(minimizedIds, ['PRR_COPILOT_RESOLVED']);
  });

  await t.test('hideResolvedCopilotReviews skips minimization when associated threads are unresolved', async () => {
    const minimizedIds = [];
    const mockOctokit = {
      graphql: async (query, vars) => {
        if (query.includes('MinimizeComment')) {
          minimizedIds.push(vars.input.subjectId);
          return {};
        }
        return {
          repository: {
            pullRequest: {
              reviewThreads: {
                nodes: [
                  {
                    id: 'PRRT_1',
                    isResolved: false,
                    comments: { nodes: [{ databaseId: 101 }] },
                  },
                ],
              },
              reviews: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    id: 'PRR_COPILOT_UNRESOLVED',
                    databaseId: 503,
                    author: { login: 'copilot-pull-request-reviewer' },
                    body: '<!-- ccr-overview-v2 -->\n### 🟡 Changes recommended',
                    isMinimized: false,
                    comments: { nodes: [{ databaseId: 101 }] },
                  },
                ],
              },
            },
          },
        };
      },
    };

    const res = await hideResolvedCopilotReviews({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      prNumber: 458,
    });

    assert.strictEqual(res.hiddenCount, 0);
    assert.strictEqual(res.skippedReviews.length, 1);
    assert.strictEqual(minimizedIds.length, 0);
  });
});

test('github-pr skill - isOptionLike unit tests', () => {
  for (const flag of ['-d', '--draft', '--json', '-m=x', '--body=--draft']) {
    assert.strictEqual(isOptionLike(flag), true, `expected ${flag} to be option-like`);
  }
  for (const value of ['', '- item', '---', '-', '-5', 'text', undefined, null]) {
    assert.strictEqual(isOptionLike(value), false, `expected ${String(value)} not to be option-like`);
  }
});

test('github-pr skill - parsePrTarget unit tests', async (t) => {
  await t.test('returns null for the current PR', () => {
    assert.strictEqual(parsePrTarget(undefined), null);
    assert.strictEqual(parsePrTarget(null), null);
    assert.strictEqual(parsePrTarget(''), null);
    assert.strictEqual(parsePrTarget('current'), null);
    assert.strictEqual(parsePrTarget('  current  '), null);
  });

  await t.test('returns the number for valid PR targets', () => {
    assert.strictEqual(parsePrTarget('458'), 458);
    assert.strictEqual(parsePrTarget('#458'), 458);
    assert.strictEqual(parsePrTarget(' 458 '), 458);
    assert.strictEqual(parsePrTarget(458), 458);
  });

  await t.test('throws for malformed PR targets', () => {
    for (const bad of ['123abc', 'abc', '0', '007', '-5', '1.5', '#', '99999999999999999999', 0, -1, 1.5, NaN]) {
      assert.throws(() => parsePrTarget(bad), /Invalid PR target/, `expected ${String(bad)} to be rejected`);
    }
  });

  await t.test(
    'hideResolvedCopilotReviews rejects malformed or missing PR numbers before calling the API',
    async () => {
      const octokit = {
        graphql: async () => {
          throw new Error('graphql should not be called');
        },
      };
      await assert.rejects(
        () => hideResolvedCopilotReviews({ octokit, owner: 'o', repo: 'r', prNumber: '12abc' }),
        /Invalid PR target/,
      );
      await assert.rejects(
        () => hideResolvedCopilotReviews({ octokit, owner: 'o', repo: 'r', prNumber: 'current' }),
        /A PR number is required/,
      );
    },
  );
});

test('github-pr skill - audit fixes (strict parsing, URL repo checks, GraphQL fallback)', async (t) => {
  await t.test('parsePrUrl and isPrUrl accept only anchored GitHub PR URLs', () => {
    assert.deepStrictEqual(parsePrUrl('https://github.com/Owner/Repo/pull/42'), {
      owner: 'Owner',
      repo: 'Repo',
      number: 42,
    });
    assert.deepStrictEqual(parsePrUrl('https://github.com/o/r/pull/42/files#diff-1'), {
      owner: 'o',
      repo: 'r',
      number: 42,
    });
    for (const bad of ['notes/pull/5', 'https://example.com/o/r/pull/5', 'https://github.com/o/r/issues/5', 42, null]) {
      assert.strictEqual(parsePrUrl(bad), null, `expected ${String(bad)} to be rejected`);
      assert.strictEqual(isPrUrl(bad), false);
    }
  });

  await t.test('assertPrUrlRepo returns the number for the target repo and throws for another repo', () => {
    assert.strictEqual(assertPrUrlRepo('https://github.com/Rancher/TPF/pull/7', 'rancher', 'tpf'), 7);
    assert.throws(
      () => assertPrUrlRepo('https://github.com/other/x/pull/5', 'rancher', 'tpf'),
      /points at other\/x, but the target repository is rancher\/tpf/,
    );
    assert.throws(() => assertPrUrlRepo('nope', 'rancher', 'tpf'), /Invalid PR URL/);
  });

  await t.test('findPR rejects a PR URL from another repository without calling the API', async () => {
    const octokit = {
      rest: {
        pulls: {
          get: async () => {
            throw new Error('pulls.get should not be called');
          },
        },
      },
    };
    await assert.rejects(
      () => findPR({ octokit, owner: 'rancher', repo: 'tpf', target: 'https://github.com/other/x/pull/5' }),
      /points at other\/x/,
    );
  });

  await t.test('findPR accepts a PR URL for the target repository', async () => {
    let requested;
    const octokit = {
      rest: {
        pulls: {
          get: async (params) => {
            requested = params;
            return { data: { number: params.pull_number } };
          },
        },
      },
    };
    const pr = await findPR({
      octokit,
      owner: 'rancher',
      repo: 'tpf',
      target: 'https://github.com/rancher/tpf/pull/9',
    });
    assert.strictEqual(pr.number, 9);
    assert.strictEqual(requested.pull_number, 9);
  });

  await t.test('findPR rejects an option-like target instead of scanning every PR', async () => {
    const octokit = {
      paginate: async () => {
        throw new Error('paginate should not be called');
      },
      rest: {
        pulls: {
          list: async () => {
            throw new Error('pulls.list should not be called');
          },
        },
      },
    };
    await assert.rejects(() => findPR({ octokit, owner: 'o', repo: 'r', target: '--json' }), /Invalid PR target/);
  });

  await t.test('findPR says no single PR was found when several open PRs use the current branch', async (tc) => {
    mockMethod(tc, console, 'error', () => {});
    mockMethod(tc, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/shared\n' };
      }
      return { stdout: '' };
    });
    const twoPrs = [
      { number: 1, head: { ref: 'feature/shared', repo: { owner: { login: 'a' } } } },
      { number: 2, head: { ref: 'feature/shared', repo: { owner: { login: 'a' } } } },
    ];
    const octokit = { paginate: async () => twoPrs, rest: { pulls: { list: async () => ({ data: [] }) } } };
    await assert.rejects(
      () => findPR({ octokit, owner: 'o', repo: 'r' }),
      /no single open PR found for the current branch; pass a PR number, URL, or branch\.$/,
    );
  });

  await t.test('readComments rejects a string PR URL from another repository', async () => {
    const octokit = { rest: {} };
    await assert.rejects(
      () => readComments({ octokit, owner: 'o', repo: 'r', prNumber: 'https://github.com/other/x/pull/5' }),
      /points at other\/x/,
    );
  });

  await t.test('readComments rethrows GraphQL authentication and permission errors', async () => {
    const restCalled = [];
    const base = {
      paginate: async (method) => {
        restCalled.push(method.name);
        return [];
      },
      rest: {
        issues: { listComments: { name: 'listComments' } },
        pulls: { listReviewComments: { name: 'listReviewComments' } },
      },
    };
    const statusErr = Object.assign(new Error('Bad credentials'), { status: 401 });
    await assert.rejects(
      () =>
        readComments({
          octokit: {
            ...base,
            graphql: async () => {
              throw statusErr;
            },
          },
          owner: 'o',
          repo: 'r',
          prNumber: 1,
        }),
      /Bad credentials/,
    );
    const forbidden = Object.assign(new Error('Resource not accessible'), { errors: [{ type: 'FORBIDDEN' }] });
    await assert.rejects(
      () =>
        readComments({
          octokit: {
            ...base,
            graphql: async () => {
              throw forbidden;
            },
          },
          owner: 'o',
          repo: 'r',
          prNumber: 1,
        }),
      /Resource not accessible/,
    );
    assert.ok(!restCalled.includes('listReviewComments'), 'REST fallback must not run on auth errors');
    assert.ok(isGraphqlAuthError({ errors: [{ type: 'UNAUTHORIZED' }] }));
    assert.ok(!isGraphqlAuthError(new Error('timeout')));
  });

  await t.test('readComments warns on stderr when it falls back to REST', async () => {
    const origError = console.error;
    const messages = [];
    console.error = (msg) => messages.push(String(msg));
    try {
      const res = await readComments({
        octokit: {
          paginate: async () => [],
          graphql: async () => {
            throw new Error('Something went wrong\nwith details');
          },
          rest: {
            issues: { listComments: { name: 'listComments' } },
            pulls: { listReviewComments: { name: 'listReviewComments' } },
          },
        },
        owner: 'o',
        repo: 'r',
        prNumber: 1,
      });
      assert.deepStrictEqual(res.reviewThreads, []);
    } finally {
      console.error = origError;
    }
    assert.strictEqual(messages.length, 1);
    assert.match(messages[0], /GraphQL review thread query failed \(Something went wrong\); falling back to REST/);
    assert.match(messages[0], /resolution status is unknown/);
  });

  await t.test('parseUpdateArgs rejects mistyped flags instead of writing them into the PR', () => {
    assert.deepStrictEqual(parseUpdateArgs(['42', '--titel', 'X']), { error: 'Unknown option: --titel' });
    assert.deepStrictEqual(parseUpdateArgs(['42', '--drafts']), { error: 'Unknown option: --drafts' });
    assert.deepStrictEqual(parseUpdateArgs(['--title', 'T', '--wip']), { error: 'Unknown option: --wip' });
    assert.deepStrictEqual(parseUpdateArgs(['--titel=X']), { error: 'Unknown option: --titel' });
  });

  await t.test('parseUpdateArgs accepts --ready and --draft as flags without a value', () => {
    assert.deepStrictEqual(parseUpdateArgs(['42', '--ready']), {
      prTarget: '42',
      title: undefined,
      body: undefined,
      ready: true,
    });
    assert.deepStrictEqual(parseUpdateArgs(['--draft']), {
      prTarget: 'current',
      title: undefined,
      body: undefined,
      draft: true,
    });
    // A flag followed by a positional does not consume it as a value
    assert.deepStrictEqual(parseUpdateArgs(['--draft', '42']), {
      prTarget: '42',
      title: undefined,
      body: undefined,
      draft: true,
    });
  });

  await t.test('parseUpdateArgs combines --ready / --draft with other options', () => {
    assert.deepStrictEqual(parseUpdateArgs(['42', '--title', 'New title', '--ready']), {
      prTarget: '42',
      title: 'New title',
      body: undefined,
      ready: true,
    });
    assert.deepStrictEqual(parseUpdateArgs(['--draft', '-F', 'body.md', '--state', 'open']), {
      prTarget: 'current',
      title: undefined,
      body: undefined,
      bodyFile: 'body.md',
      state: 'open',
      draft: true,
    });
  });

  await t.test('parseUpdateArgs rejects --ready with --draft, values on flags, and flags as option values', () => {
    const conflict = { error: "Options '--ready' and '--draft' cannot be used together." };
    assert.deepStrictEqual(parseUpdateArgs(['42', '--ready', '--draft']), conflict);
    assert.deepStrictEqual(parseUpdateArgs(['--draft', '-t', 'T', '--ready']), conflict);
    assert.deepStrictEqual(parseUpdateArgs(['--ready=true']), { error: "Option '--ready' does not take a value." });
    assert.deepStrictEqual(parseUpdateArgs(['42', '--draft=']), { error: "Option '--draft' does not take a value." });
    assert.deepStrictEqual(parseUpdateArgs(['--title', '--ready']), { error: "Option '--title' requires a value." });
  });

  await t.test('parseUpdateArgs rejects option-like flag values, bad state, and extra positionals', () => {
    assert.deepStrictEqual(parseUpdateArgs(['--title', '--body', 'x']), {
      error: "Option '--title' requires a value.",
    });
    assert.deepStrictEqual(parseUpdateArgs(['--state', 'merged']), {
      error: "Invalid state 'merged'. Expected 'open' or 'closed'.",
    });
    assert.deepStrictEqual(parseUpdateArgs(['42', 'extra', '-t', 'T']), { error: 'Unexpected argument: extra' });
    assert.deepStrictEqual(parseUpdateArgs(['--title=-x: fix', '42']), {
      prTarget: '42',
      title: '-x: fix',
      body: undefined,
    });
  });

  await t.test('parseUpdateArgs validates the PR target', () => {
    assert.match(parseUpdateArgs(['#0', '-t', 'T']).error, /Invalid PR target '#0'/);
    assert.match(parseUpdateArgs(['https://example.com/x', '-t', 'T']).error, /Invalid PR target/);
    assert.match(parseUpdateArgs(['007', 'Title', 'Body']).error, /Invalid PR target '007'/);
    assert.match(parseUpdateArgs(['#0', 'Title']).error, /Invalid PR target '#0'/);
    // An empty first positional is a title, not a PR target
    assert.deepStrictEqual(parseUpdateArgs(['', 'Body']), { prTarget: 'current', title: '', body: 'Body' });
    assert.deepStrictEqual(parseUpdateArgs(['my-branch', '-t', 'T']), {
      prTarget: 'my-branch',
      title: 'T',
      body: undefined,
    });
  });

  await t.test('runCli does not call the API when an unknown flag is given', async () => {
    const errors = [];
    const res = await runUpdateCli(['42', '--titel', 'X'], {
      error: (m) => errors.push(m),
      getRepoDetails: async () => {
        throw new Error('should not resolve repo');
      },
    });
    assert.strictEqual(res.exitCode, 1);
    assert.match(errors[0], /Unknown option: --titel/);
  });
});

test('github-pr skill - find_pr / view_pr display', async (t) => {
  const basePR = {
    number: 42,
    title: 'Add widgets',
    state: 'open',
    draft: false,
    merged: false,
    user: { login: 'alice' },
    head: { label: 'alice:feature', ref: 'feature', sha: 'abc123' },
    base: { ref: 'main' },
    html_url: 'https://github.com/o/r/pull/42',
    labels: [{ name: 'bug' }, 'docs'],
    assignees: [{ login: 'bob' }],
    requested_reviewers: [{ login: 'carol' }],
    requested_teams: [{ slug: 'core' }],
    milestone: { title: 'v1' },
    mergeable: true,
    mergeable_state: 'clean',
    commits: 3,
    changed_files: 2,
    additions: 10,
    deletions: 4,
    comments: 2,
    review_comments: 3,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    merged_at: null,
    body: 'Widget body',
  };

  await t.test('parseFindArgs handles flags, target, and errors', () => {
    assert.deepStrictEqual(parseFindArgs([]), { help: false, json: false, files: false });
    assert.deepStrictEqual(parseFindArgs(['42', '--json', '--files']), {
      help: false,
      json: true,
      files: true,
      target: '42',
    });
    assert.strictEqual(parseFindArgs(['--help']).help, true);
    assert.throws(() => parseFindArgs(['--comments']), /Unknown option: --comments/);
    assert.throws(() => parseFindArgs(['1', '2']), /Unexpected argument: 2/);
  });

  await t.test('summarizePR reports state, labels, and reviewers including teams', () => {
    const s = summarizePR(basePR);
    assert.strictEqual(s.state, 'OPEN');
    assert.deepStrictEqual(s.labels, ['bug', 'docs']);
    assert.deepStrictEqual(s.assignees, ['bob']);
    assert.deepStrictEqual(s.requestedReviewers, ['carol', 'team:core']);
    assert.strictEqual(s.milestone, 'v1');
    assert.strictEqual(s.comments, 5);
    assert.strictEqual(s.head, 'alice:feature');
    // An open draft keeps gh's state OPEN, so a `state === 'OPEN'` check still sees it as open
    assert.strictEqual(summarizePR({ ...basePR, draft: true }).state, 'OPEN');
    assert.strictEqual(summarizePR({ ...basePR, draft: true }).isDraft, true);
    assert.strictEqual(summarizePR(basePR).isDraft, false);
    assert.match(formatPR({ ...basePR, draft: true }), /State: {5}OPEN \(draft\)/);
    assert.strictEqual(summarizePR({ ...basePR, state: 'closed', merged: true }).state, 'MERGED');
    assert.strictEqual(summarizePR({ ...basePR, mergeable: undefined }).mergeable, null);
  });

  await t.test('formatPR shows the main fields, files, and description', () => {
    const out = formatPR(basePR, {
      files: [
        { filename: 'a.js', status: 'modified', additions: 5, deletions: 1 },
        { filename: 'c.js', previous_filename: 'b.js', status: 'renamed', additions: 0, deletions: 0 },
      ],
    });
    assert.match(out, /=== Pull Request #42: Add widgets ===/);
    assert.match(out, /State: {5}OPEN/);
    assert.match(out, /Branch: {4}feature -> main \(from alice\)\n/);
    assert.match(out, /Labels: {4}bug, docs/);
    assert.match(out, /Reviewers: carol, team:core \(requested\)/);
    assert.match(out, /Mergeable: yes \[clean\]/);
    assert.match(out, /Changes: {3}3 commit\(s\), 2 file\(s\), \+10 -4/);
    assert.match(out, /read_comments\.js 42/);
    assert.match(out, /--- Files \(2\) ---/);
    assert.match(out, /b\.js -> c\.js/);
    assert.match(out, /--- Description ---\nWidget body/);
  });

  await t.test('formatPR handles unknown mergeability, merged PRs, and empty bodies', () => {
    const pending = formatPR({ ...basePR, mergeable: null, mergeable_state: null, body: '' });
    assert.match(pending, /Mergeable: unknown/);
    assert.match(pending, /\(No description provided\)/);
    const merged = formatPR({ ...basePR, merged: true, merged_at: '2026-01-03T00:00:00Z' });
    assert.match(merged, /State: {5}MERGED \(2026-01-03T00:00:00Z\)/);
    assert.doesNotMatch(merged, /Mergeable:/);
    assert.doesNotMatch(merged, /--- Files/);
  });

  await t.test('listPRFiles works with and without paginate', async () => {
    const raw = [
      { filename: 'a.js', status: 'added', additions: 1, deletions: 0, patch: 'x' },
      { filename: 'c.js', previous_filename: 'b.js', status: 'renamed', additions: 0, deletions: 0 },
    ];
    const expected = [
      { filename: 'a.js', status: 'added', additions: 1, deletions: 0 },
      { filename: 'c.js', status: 'renamed', additions: 0, deletions: 0, previous_filename: 'b.js' },
    ];
    let paginatedParams;
    const paginating = {
      rest: { pulls: { listFiles: () => {} } },
      paginate: async (_fn, params) => {
        paginatedParams = params;
        return raw;
      },
    };
    assert.deepStrictEqual(await listPRFiles({ octokit: paginating, owner: 'o', repo: 'r', pullNumber: 42 }), expected);
    assert.strictEqual(paginatedParams.pull_number, 42);

    const plain = { rest: { pulls: { listFiles: async () => ({ data: raw }) } } };
    assert.deepStrictEqual(await listPRFiles({ octokit: plain, owner: 'o', repo: 'r', pullNumber: 42 }), expected);
  });

  await t.test('listPRFiles retries transient failures but not a 404', async () => {
    const raw = [{ filename: 'a.js', status: 'added', additions: 1, deletions: 0 }];
    const flaky = (status, failures) => {
      let calls = 0;
      const fail = () => {
        calls++;
        if (calls <= failures) {
          throw Object.assign(new Error(`HTTP ${status}`), { status });
        }
      };
      return {
        calls: () => calls,
        paginating: {
          rest: { pulls: { listFiles: () => {} } },
          paginate: async () => {
            fail();
            return raw;
          },
        },
        plain: {
          rest: {
            pulls: {
              listFiles: async () => {
                fail();
                return { data: raw };
              },
            },
          },
        },
      };
    };
    const args = { owner: 'o', repo: 'r', pullNumber: 42, retry: NO_WAIT };
    for (const kind of ['paginating', 'plain']) {
      const transient = flaky(502, 1);
      assert.deepStrictEqual(await listPRFiles({ octokit: transient[kind], ...args }), raw, kind);
      assert.strictEqual(transient.calls(), 2, kind);

      const missing = flaky(404, 1);
      await assert.rejects(listPRFiles({ octokit: missing[kind], ...args }), /HTTP 404/, kind);
      assert.strictEqual(missing.calls(), 1, kind);
    }
  });

  await t.test('runCli prints JSON with files and returns exit code 0', async () => {
    const octokit = {
      rest: {
        pulls: {
          get: async ({ pull_number: n }) => ({ data: { ...basePR, number: n } }),
          listFiles: async () => ({ data: [{ filename: 'a.js', status: 'added', additions: 1, deletions: 0 }] }),
        },
      },
    };
    const logs = [];
    const { exitCode } = await runCli(['42', '--json', '--files'], {
      getRepoDetails: async () => ({ owner: 'o', repo: 'r' }),
      getOctokit: async () => octokit,
      log: (m) => logs.push(m),
      error: (m) => logs.push(m),
    });
    assert.strictEqual(exitCode, 0);
    const parsed = JSON.parse(logs[0]);
    assert.strictEqual(parsed.number, 42);
    assert.strictEqual(parsed.state, 'OPEN');
    assert.strictEqual(parsed.files.length, 1);
  });

  await t.test('runCli returns exit code 1 on bad arguments and API errors', async () => {
    const errors = [];
    const deps = {
      getRepoDetails: async () => ({ owner: 'o', repo: 'r' }),
      getOctokit: async () => ({
        rest: {
          pulls: {
            get: async () => {
              throw new Error('Not Found');
            },
          },
        },
      }),
      log: () => {},
      error: (m) => errors.push(m),
    };
    assert.strictEqual((await runCli(['--bogus'], deps)).exitCode, 1);
    assert.match(errors[0], /Unknown option: --bogus/);
    assert.strictEqual((await runCli(['7'], deps)).exitCode, 1);
    assert.match(errors[1], /Not Found/);
  });

  await t.test('runCli prints help through the injected log', async () => {
    const logged = [];
    const { exitCode } = await runCli(['--help'], {
      getRepoDetails: async () => assert.fail('help must not detect the repository'),
      getOctokit: async () => assert.fail('help must not create a client'),
      log: (m) => logged.push(m),
      error: (m) => assert.fail(m),
    });
    assert.strictEqual(exitCode, 0);
    assert.strictEqual(logged.length, 1);
    assert.match(logged[0], /^Usage: find_pr\.js /);
  });

  await t.test('view_pr.js is an alias for find_pr.js', async () => {
    const viewPr = await import('../scripts/view_pr.js');
    assert.strictEqual(viewPr.runCli, runCli);
  });

  await t.test('parseFindArgs accepts -R/--repo and validates it', async () => {
    const { parseRepoOption } = await import('../scripts/find_pr.js');
    assert.deepStrictEqual(parseFindArgs(['2725', '-R', 'rancher/terraform-provider-rancher2', '--json']), {
      help: false,
      json: true,
      files: false,
      repo: 'rancher/terraform-provider-rancher2',
      target: '2725',
    });
    assert.strictEqual(parseFindArgs(['--repo=o/r']).repo, 'o/r');
    assert.throws(() => parseFindArgs(['-R']), /Missing value for -R/);
    assert.throws(() => parseFindArgs(['-R', '--json']), /Missing value for -R/);
    assert.throws(() => parseFindArgs(['--repo=']), /Missing value for --repo/);
    assert.throws(() => parseFindArgs(['-R', 'nope']), /Invalid --repo 'nope'/);
    assert.deepStrictEqual(parseRepoOption('o/r.git'), { owner: 'o', repo: 'r' });
  });

  await t.test('resolveFindRepo prefers --repo, then a PR URL, then detection', async () => {
    const { resolveFindRepo } = await import('../scripts/find_pr.js');
    const detect = async () => ({ owner: 'detected', repo: 'repo' });
    assert.deepStrictEqual(await resolveFindRepo({ repo: 'a/b', target: '1' }, detect), { owner: 'a', repo: 'b' });
    assert.deepStrictEqual(await resolveFindRepo({ target: 'https://github.com/x/y/pull/9' }, detect), {
      owner: 'x',
      repo: 'y',
    });
    assert.deepStrictEqual(await resolveFindRepo({ target: '9' }, detect), { owner: 'detected', repo: 'repo' });
    await assert.rejects(
      resolveFindRepo({ repo: 'a/b', target: 'https://github.com/x/y/pull/9' }, detect),
      /--repo a\/b conflicts with the PR URL's repository x\/y/,
    );
    assert.deepStrictEqual(await resolveFindRepo({ repo: 'X/Y', target: 'https://github.com/x/y/pull/9' }, detect), {
      owner: 'X',
      repo: 'Y',
    });
  });

  await t.test('summarizePR and formatPR include merge details for merged PRs only', () => {
    const merged = {
      ...basePR,
      state: 'closed',
      merged: true,
      merged_at: '2026-01-03T00:00:00Z',
      merged_by: { login: 'dave' },
      merge_commit_sha: 'deadbeef',
    };
    const s = summarizePR(merged);
    assert.strictEqual(s.mergedBy, 'dave');
    assert.strictEqual(s.mergeCommitSha, 'deadbeef');
    assert.match(formatPR(merged), /Merged: {4}by dave, merge commit deadbeef/);
    const open = summarizePR({ ...basePR, merge_commit_sha: 'test-merge-sha' });
    assert.strictEqual(open.mergeCommitSha, null, 'open PRs expose a test merge commit, not a real one');
    assert.strictEqual(open.mergedBy, null);
    assert.doesNotMatch(formatPR(basePR), /Merged:/);
  });

  await t.test('formatPR shows the plain head branch and names a fork owner only for forks', () => {
    const sameRepo = {
      ...basePR,
      head: { label: 'o:feature', ref: 'feature' },
      base: { ref: 'main', label: 'o:main' },
    };
    assert.match(formatPR(sameRepo), /Branch: {4}feature -> main\n/);
    const viaRepoOwner = { ...basePR, base: { ref: 'main', repo: { owner: { login: 'ALICE' } } } };
    assert.match(formatPR(viaRepoOwner), /Branch: {4}feature -> main\n/);
    assert.match(formatPR(basePR), /Branch: {4}feature -> main \(from alice\)/);
  });

  await t.test('runCli rejects -R without an explicit PR target', async () => {
    const errors = [];
    const deps = {
      getRepoDetails: async () => ({ owner: 'o', repo: 'r' }),
      getOctokit: async () => {
        throw new Error('should not reach the API');
      },
      log: () => {},
      error: (m) => errors.push(m),
    };
    for (const args of [
      ['-R', 'x/y'],
      ['--repo=x/y', 'current'],
      ['HEAD', '-R', 'x/y'],
    ]) {
      assert.strictEqual((await runCli(args, deps)).exitCode, 1, args.join(' '));
    }
    assert.strictEqual(errors.length, 3);
    for (const e of errors) {
      assert.match(e, /Pass a PR number, URL, or branch with -R/);
    }
  });

  await t.test('runCli uses --repo and the repository of a PR URL without workspace detection', async () => {
    const seen = [];
    const octokit = {
      rest: {
        pulls: {
          get: async ({ owner, repo, pull_number: n }) => {
            seen.push(`${owner}/${repo}#${n}`);
            return { data: { ...basePR, number: n } };
          },
        },
      },
    };
    const deps = {
      getRepoDetails: async () => {
        throw new Error('should not detect the repository');
      },
      getOctokit: async () => octokit,
      log: () => {},
      error: (m) => seen.push(m),
    };
    assert.strictEqual((await runCli(['2725', '-R', 'rancher/terraform-provider-rancher2'], deps)).exitCode, 0);
    assert.strictEqual((await runCli(['https://github.com/x/y/pull/9', '--json'], deps)).exitCode, 0);
    assert.deepStrictEqual(seen, ['rancher/terraform-provider-rancher2#2725', 'x/y#9']);
  });
});

test('github-pr skill - getOctokit GraphQL token fallback', async (t) => {
  const runWithFakeGitHub = async (fn) => {
    const seen = [];
    const originalFetch = globalThis.fetch;
    const originalExec = sys.execFileAsync;
    const originalEnv = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN };
    sys.execFileAsync = async () => ({ stdout: 'good-gh-token\n' });
    globalThis.fetch = async (url, init) => {
      const auth = new globalThis.Headers(init.headers).get('authorization');
      seen.push(auth);
      const body =
        auth === 'token good-gh-token'
          ? { data: { viewer: { login: 'me' } } }
          : { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] };
      return new globalThis.Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    process.env.GITHUB_TOKEN = 'bad-env-token';
    delete process.env.GH_TOKEN;
    try {
      await fn(await getOctokit());
    } finally {
      globalThis.fetch = originalFetch;
      sys.execFileAsync = originalExec;
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
    return seen;
  };

  await t.test('retries GraphQL payload auth errors with the gh token', async () => {
    const seen = await runWithFakeGitHub(async (octokit) => {
      assert.deepStrictEqual(await octokit.graphql('query { viewer { login } }'), { viewer: { login: 'me' } });
    });
    assert.deepStrictEqual(seen, ['token bad-env-token', 'token good-gh-token']);
  });

  await t.test('keeps the fallback on clients derived with graphql.defaults()', async () => {
    const seen = await runWithFakeGitHub(async (octokit) => {
      const derived = octokit.graphql.defaults({ headers: { 'x-test': '1' } });
      assert.deepStrictEqual(await derived('query { viewer { login } }'), { viewer: { login: 'me' } });
    });
    assert.deepStrictEqual(seen, ['token bad-env-token', 'token good-gh-token']);
  });

  await t.test('wrapGraphqlWithFallback does not retry when shouldRetry declines', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      throw new Error('boom');
    };
    fn.defaults = () => fn;
    const wrapped = wrapGraphqlWithFallback(fn, () => false);
    await assert.rejects(() => wrapped.defaults({})('q'), /boom/);
    assert.strictEqual(calls, 1);
  });
});

test('every script entrypoint runs through async main().catch', async () => {
  // system.md: wrap script execution in an async main() so failures set exitCode 1 the same way everywhere.
  const dir = new URL('../scripts/', import.meta.url);
  const checked = [];
  for (const name of (await fs.readdir(dir)).filter((n) => n.endsWith('.js') && n !== 'is-main-module.js')) {
    const src = await fs.readFile(new URL(name, dir), 'utf8');
    if (!src.includes('isMainModule(import.meta.url)')) {
      continue;
    }
    checked.push(name);
    assert.match(src, /async function main\(/, `${name} defines async main()`);
    assert.match(src, /isMainModule\(import\.meta\.url\)\) \{\s*main\(\)\.catch\(/, `${name} calls main().catch()`);
  }
  assert.ok(checked.includes('find_pr.js') && checked.includes('view_pr.js'), checked.join(', '));
});

test('earlier tests leave no mocks installed', () => {
  assert.strictEqual(sys.execFileAsync.mock, undefined, 'sys.execFileAsync is still mocked');
  assert.strictEqual(console.error.mock, undefined, 'console.error is still mocked');
});

test('wrapGraphqlWithFallback does not retry a mutation response that carries partial data', async () => {
  const forbidden = (data) =>
    Object.assign(new Error('Resource not accessible'), { errors: [{ type: 'FORBIDDEN' }], data });
  const run = async (error, query = 'mutation { x }') => {
    let calls = 0;
    const fn = async () => {
      calls++;
      if (calls === 1) {
        throw error;
      }
      return { ok: true };
    };
    const wrapped = wrapGraphqlWithFallback(fn, () => true);
    const outcome = await wrapped(query).then(
      (value) => ({ value }),
      (err) => ({ err }),
    );
    return { calls, ...outcome };
  };
  // Part of the mutation went through: running it again could apply it twice
  const partial = await run(forbidden({ addComment: { id: 'C1' }, other: null }));
  assert.strictEqual(partial.calls, 1);
  assert.match(partial.err.message, /Resource not accessible/);
  // Nothing resolved: retrying with the other token is safe
  for (const data of [undefined, null, { addComment: null }]) {
    const retried = await run(forbidden(data));
    assert.strictEqual(retried.calls, 2);
    assert.deepStrictEqual(retried.value, { ok: true });
  }
  assert.strictEqual(hasPartialData({ data: { a: null, b: { id: 1 } } }), true);
  assert.strictEqual(hasPartialData({ data: { a: null } }), false);
  assert.strictEqual(hasPartialData({ data: 'text' }), false);
  assert.strictEqual(hasPartialData(undefined), false);
  // A read-only query with partial data is retried: the other token may read the failed fields
  for (const query of ['query { viewer { login } }', { query: '{ repository { id } }' }]) {
    const readOnly = await run(forbidden({ viewer: { login: 'me' }, other: null }), query);
    assert.strictEqual(readOnly.calls, 2);
    assert.deepStrictEqual(readOnly.value, { ok: true });
  }
  // A mutation passed as request options, or a request whose document is unknown, is not retried
  for (const query of [{ query: 'mutation { addComment { id } }' }, undefined, {}]) {
    const unknown = await run(forbidden({ addComment: { id: 'C1' } }), query);
    assert.strictEqual(unknown.calls, 1);
  }
  // A nested field error nulls the payload, but the mutation itself ran
  const nested = Object.assign(new Error('Resource not accessible'), {
    errors: [{ type: 'FORBIDDEN', path: ['addComment', 'comment', 'body'] }],
    data: { addComment: null },
  });
  assert.strictEqual((await run(nested)).calls, 1);
  // A top-level field error means the mutation did not run, so it is still retried
  const topLevel = Object.assign(new Error('Resource not accessible'), {
    errors: [{ type: 'FORBIDDEN', path: ['addComment'] }],
    data: { addComment: null },
  });
  assert.strictEqual((await run(topLevel)).calls, 2);
  // A read-only query with a nested error is still retried
  assert.strictEqual((await run(nested, 'query { viewer { login } }')).calls, 2);
  assert.strictEqual(isGraphqlMutation('query { a }'), false);
  assert.strictEqual(isGraphqlMutation('mutation M { a }'), true);
  assert.strictEqual(isGraphqlMutation({ query: '{ a }' }), false);
  assert.strictEqual(isGraphqlMutation(undefined), true);
});

test('github-pr - the retry helpers in the three auth.js copies stay identical', async () => {
  // Skills are self-contained, so github-pr, github-ci, and github-issues each carry auth.js.
  // A fix to the GraphQL retry guard must reach every copy.
  const skillsDir = path.resolve(import.meta.dirname, '../..');
  const sources = await Promise.all(
    ['github-pr', 'github-ci', 'github-issues'].map((skill) =>
      fs.readFile(path.join(skillsDir, skill, 'scripts', 'auth.js'), 'utf8'),
    ),
  );
  for (const name of [
    'getAuthToken',
    'hasPartialData',
    'mutationMayHaveApplied',
    'isGraphqlMutation',
    'wrapGraphqlWithFallback',
  ]) {
    const bodies = sources.map(
      (source) => source.match(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\([\\s\\S]*?\\n}\\n`))?.[0],
    );
    assert.ok(bodies[0], `${name} not found in github-pr/scripts/auth.js`);
    assert.strictEqual(bodies[1], bodies[0], `github-ci/scripts/auth.js ${name} differs from github-pr's`);
    assert.strictEqual(bodies[2], bodies[0], `github-issues/scripts/auth.js ${name} differs from github-pr's`);
  }
});
