import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  describeProjectError,
  parseScopeMessage,
  projectAccessHint,
  getGhCliOctokit,
  getGhCliToken,
  getOctokit,
  getRepoDetails,
  isGraphqlAuthError,
  parseAuthArgs,
  parseIssueRef,
  parseRepoSpec,
  PROJECT_ACCESS_HINT,
  sys,
  wrapGraphqlWithFallback,
  hasPartialData,
  isGraphqlMutation,
} from '../scripts/auth.js';
import {
  assertReadOnly,
  buildVariables,
  coerceFieldValue,
  describeGraphqlErrors,
  parseGraphqlArgs,
  parseGraphqlCli,
  resolvePlaceholders,
  usedPlaceholders,
  getSkillRepoRoot,
  readQueryFile,
  runQuery,
  tokenizeGraphql,
} from '../scripts/graphql_query.js';
import {
  buildSearchQuery,
  formatDate,
  formatIssueList,
  listIssues,
  parseListArgs,
  summarizeIssue,
} from '../scripts/list_issues.js';
import { formatProjectList, listProjects, normalizeProject, parseProjectArgs } from '../scripts/list_projects.js';
import {
  cleanBody,
  fetchProjects,
  fetchRelated,
  formatIssue,
  normalizeProjectFieldValue,
  parseReadArgs,
  projectsOutcome,
  reportProjectsOutcome,
  readIssue,
} from '../scripts/read_issue.js';

/**
 * Mocks obj[name] for test context t, restoring any existing mock first. Node restores
 * repeated mocks of one method in creation order, so stacking them would leave an earlier
 * mock installed after the test ends and leak it into later tests.
 */
function mockMethod(t, obj, name, ...rest) {
  obj[name]?.mock?.restore();
  return t.mock.method(obj, name, ...rest);
}

/** withRetry options that skip the backoff waits. */
const NO_WAIT = { sleep: async () => {} };

function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = vars[key];
    }
  }
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  return Promise.resolve().then(fn).finally(restore);
}

function rawIssue(overrides = {}) {
  return {
    number: 1,
    title: 'Example issue',
    state: 'open',
    state_reason: null,
    user: { login: 'reporter' },
    author_association: 'MEMBER',
    labels: [{ name: 'bug' }],
    assignees: [{ login: 'maintainer' }],
    milestone: { title: 'v1.0' },
    comments: 0,
    created_at: '2026-01-02T03:04:05Z',
    updated_at: '2026-01-03T03:04:05Z',
    closed_at: null,
    html_url: 'https://github.com/o/r/issues/1',
    body: 'Body text',
    ...overrides,
  };
}

test('github-issues skill - auth helpers', async (t) => {
  await t.test('parseRepoSpec parses owner/repo and rejects invalid input', () => {
    assert.deepStrictEqual(parseRepoSpec('rancher/terraform-provider-file'), {
      owner: 'rancher',
      repo: 'terraform-provider-file',
    });
    assert.deepStrictEqual(parseRepoSpec('o/r.git'), { owner: 'o', repo: 'r' });
    assert.strictEqual(parseRepoSpec('invalid'), null);
    assert.strictEqual(parseRepoSpec('a/b/c'), null);
    assert.strictEqual(parseRepoSpec(undefined), null);
  });

  await t.test('getRepoDetails prefers explicit override over environment', async () => {
    await withEnv({ GH_REPO: 'env-org/env-repo' }, async () => {
      assert.deepStrictEqual(await getRepoDetails('cli-org/cli-repo'), { owner: 'cli-org', repo: 'cli-repo' });
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'env-org', repo: 'env-repo' });
    });
  });

  await t.test('getRepoDetails throws on malformed override', async () => {
    await assert.rejects(() => getRepoDetails('not-a-repo'), /Invalid repository/);
  });

  await t.test('getRepoDetails prefers upstream remote when env is unset', async (tt) => {
    mockMethod(tt, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'remote' && args[2] === 'upstream') {
        return { stdout: 'git@github.com:upstream-org/upstream-repo.git\n' };
      }
      if (cmd === 'git' && args[0] === 'remote' && args[2] === 'origin') {
        return { stdout: 'https://github.com/fork-user/upstream-repo.git\n' };
      }
      throw new Error('unexpected');
    });
    await withEnv({ GH_REPO: undefined, GITHUB_REPOSITORY: undefined }, async () => {
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'upstream-org', repo: 'upstream-repo' });
    });
  });

  await t.test('getGhCliOctokit uses the gh login with GITHUB_TOKEN and GH_TOKEN cleared', async (tt) => {
    const calls = [];
    mockMethod(tt, sys, 'execFileAsync', async (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts?.env });
      return { stdout: 'gh-login-token\n' };
    });
    await withEnv({ GITHUB_TOKEN: 'env-token', GH_TOKEN: 'other-env-token' }, async () => {
      const octokit = await getGhCliOctokit();
      const auth = await octokit.auth();
      assert.strictEqual(auth.token, 'gh-login-token');
    });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].cmd, 'gh');
    assert.deepStrictEqual(calls[0].args, ['auth', 'token']);
    assert.strictEqual(calls[0].env.GITHUB_TOKEN, '');
    assert.strictEqual(calls[0].env.GH_TOKEN, '');
  });

  await t.test('getGhCliOctokit fails clearly without a gh login', async (tt) => {
    // Mock once and swap the implementation: mocking the same method twice leaks the
    // first mock into later tests when the tracker restores.
    const exec = mockMethod(tt, sys, 'execFileAsync', async () => ({ stdout: '\n' }));
    await assert.rejects(() => getGhCliOctokit(), /No GitHub CLI login found.*gh auth login/);
    exec.mock.mockImplementation(async () => {
      throw new Error('gh: not found');
    });
    await withEnv({ GITHUB_TOKEN: 'env-token' }, async () => {
      await assert.rejects(() => getGhCliOctokit(), /No GitHub CLI login found/);
    });
  });

  await t.test('getGhCliOctokit says gh is not installed instead of asking for a login', async (tt) => {
    mockMethod(tt, sys, 'execFileAsync', async () => {
      throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    });
    await assert.rejects(
      () => getGhCliOctokit(),
      (err) => /GitHub CLI \(gh\) is not installed/.test(err.message) && !/No GitHub CLI login found/.test(err.message),
    );
    // getGhCliToken keeps returning '' so callers with an environment token still work without gh
    assert.strictEqual(await getGhCliToken(), '');
  });

  await t.test('parseIssueRef handles numbers, cross-repo refs, and URLs', () => {
    assert.deepStrictEqual(parseIssueRef('42'), { number: 42 });
    assert.deepStrictEqual(parseIssueRef('#42'), { number: 42 });
    assert.deepStrictEqual(parseIssueRef(42), { number: 42 });
    assert.deepStrictEqual(parseIssueRef('acme/repo#7'), { owner: 'acme', repo: 'repo', number: 7 });
    assert.deepStrictEqual(parseIssueRef('https://github.com/acme/repo/issues/9'), {
      owner: 'acme',
      repo: 'repo',
      number: 9,
    });
    assert.deepStrictEqual(parseIssueRef('https://github.com/acme/repo/pull/10#issuecomment-1'), {
      owner: 'acme',
      repo: 'repo',
      number: 10,
    });
    assert.throws(() => parseIssueRef(''), /required/);
    assert.throws(() => parseIssueRef('abc'), /Invalid issue reference/);
  });

  await t.test('parseIssueRef rejects issue number zero and zero-padded numbers', () => {
    for (const bad of ['0', '#0', 0, '007', 'acme/repo#0', 'https://github.com/acme/repo/issues/0']) {
      assert.throws(() => parseIssueRef(bad), /Invalid issue reference/, `expected ${String(bad)} to be rejected`);
    }
  });

  await t.test('getOctokit falls back to the gh token for GraphQL HTTP and payload auth errors', async () => {
    for (const mode of ['http401', 'payload']) {
      const seen = [];
      const originalFetch = globalThis.fetch;
      const originalExec = sys.execFileAsync;
      sys.execFileAsync = async () => ({ stdout: 'good-gh-token\n' });
      globalThis.fetch = async (url, init) => {
        const auth = new globalThis.Headers(init.headers).get('authorization');
        seen.push(auth);
        let status = 200;
        let body = { data: { viewer: { login: 'me' } } };
        if (auth !== 'token good-gh-token') {
          if (mode === 'http401') {
            status = 401;
            body = { message: 'Bad credentials' };
          } else {
            body = { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource protected by SAML enforcement.' }] };
          }
        }
        return new globalThis.Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      };
      try {
        await withEnv({ GITHUB_TOKEN: 'bad-env-token', GH_TOKEN: undefined }, async () => {
          const octokit = await getOctokit();
          assert.deepStrictEqual(await octokit.graphql('query { viewer { login } }'), { viewer: { login: 'me' } });
        });
        assert.deepStrictEqual(seen, ['token bad-env-token', 'token good-gh-token'], mode);
      } finally {
        globalThis.fetch = originalFetch;
        sys.execFileAsync = originalExec;
      }
    }
  });

  await t.test('getOctokit keeps the gh token fallback on graphql.defaults() clients', async () => {
    const seen = [];
    const originalFetch = globalThis.fetch;
    const originalExec = sys.execFileAsync;
    sys.execFileAsync = async () => ({ stdout: 'good-gh-token\n' });
    globalThis.fetch = async (url, init) => {
      const auth = new globalThis.Headers(init.headers).get('authorization');
      seen.push(auth);
      const body =
        auth === 'token good-gh-token'
          ? { data: { viewer: { login: 'me' } } }
          : { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource protected by SAML enforcement.' }] };
      return new globalThis.Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    try {
      await withEnv({ GITHUB_TOKEN: 'bad-env-token', GH_TOKEN: undefined }, async () => {
        const octokit = await getOctokit();
        const derived = octokit.graphql.defaults({ headers: { 'x-test': '1' } });
        assert.deepStrictEqual(await derived('query { viewer { login } }'), { viewer: { login: 'me' } });
      });
      assert.deepStrictEqual(seen, ['token bad-env-token', 'token good-gh-token']);
    } finally {
      globalThis.fetch = originalFetch;
      sys.execFileAsync = originalExec;
    }
  });

  await t.test('wrapGraphqlWithFallback retries once on base and derived clients only when allowed', async () => {
    const makeFn = (calls, failures) => {
      const fn = async (query) => {
        calls.push(query);
        if (failures.length > 0) {
          throw failures.shift();
        }
        return { ok: query };
      };
      fn.paginate = 'paginate-helper';
      fn.defaults = () => makeFn(calls, failures);
      return fn;
    };
    const authErr = Object.assign(new Error('forbidden'), { errors: [{ type: 'FORBIDDEN' }] });
    const calls = [];
    const failures = [authErr];
    const wrapped = wrapGraphqlWithFallback(makeFn(calls, failures), (e) => e === authErr);
    assert.strictEqual(wrapped.paginate, 'paginate-helper');
    assert.deepStrictEqual(await wrapped('q1'), { ok: 'q1' });
    assert.deepStrictEqual(calls, ['q1', 'q1']);

    failures.push(authErr);
    const derived = wrapped.defaults({});
    assert.deepStrictEqual(await derived('q2'), { ok: 'q2' });
    assert.deepStrictEqual(calls, ['q1', 'q1', 'q2', 'q2']);

    const other = new Error('boom');
    failures.push(other);
    await assert.rejects(() => derived('q3'), /boom/);
    assert.deepStrictEqual(calls.slice(4), ['q3']);
  });

  await t.test('isGraphqlAuthError only matches authorization payload errors', () => {
    assert.strictEqual(isGraphqlAuthError({ name: 'GraphqlResponseError', errors: [{ type: 'FORBIDDEN' }] }), true);
    assert.strictEqual(isGraphqlAuthError({ name: 'GraphqlResponseError', errors: [{ type: 'NOT_FOUND' }] }), false);
    assert.strictEqual(isGraphqlAuthError(new Error('boom')), false);
  });

  await t.test('parseAuthArgs accepts -R, --repo, and --repo=', () => {
    assert.deepStrictEqual(parseAuthArgs(['-R', 'acme/repo']), { repo: 'acme/repo', help: false });
    assert.deepStrictEqual(parseAuthArgs(['--repo', 'acme/repo']), { repo: 'acme/repo', help: false });
    assert.deepStrictEqual(parseAuthArgs(['--repo=acme/repo']), { repo: 'acme/repo', help: false });
    assert.deepStrictEqual(parseAuthArgs(['-h']), { repo: undefined, help: true });
    assert.throws(() => parseAuthArgs(['--bogus']), /Unknown option/);
  });

  await t.test('parseIssueRef rejects URLs on other hosts or with trailing garbage', () => {
    assert.deepStrictEqual(parseIssueRef('https://www.github.com/acme/repo/issues/9?x=1'), {
      owner: 'acme',
      repo: 'repo',
      number: 9,
    });
    assert.throws(() => parseIssueRef('https://not.example/github.com/acme/repo/issues/9'), /Invalid issue reference/);
    assert.throws(() => parseIssueRef('https://evilgithub.com/acme/repo/issues/9'), /Invalid issue reference/);
    assert.throws(() => parseIssueRef('see github.com/acme/repo/issues/9'), /Invalid issue reference/);
    assert.throws(() => parseIssueRef('https://github.com/acme/repo/issues/9abc'), /Invalid issue reference/);
  });
});

test('github-issues skill - list_issues', async (t) => {
  await t.test('parseListArgs applies defaults', () => {
    const opts = parseListArgs([]);
    assert.strictEqual(opts.state, 'open');
    assert.strictEqual(opts.sort, 'created');
    assert.strictEqual(opts.direction, 'desc');
    assert.strictEqual(opts.limit, 30);
    assert.deepStrictEqual(opts.labels, []);
    assert.strictEqual(opts.search, undefined);
    assert.strictEqual(opts.includePrs, false);
    assert.strictEqual(opts.json, false);
  });

  await t.test('parseListArgs merges repeated and comma-separated labels and positional search terms', () => {
    const opts = parseListArgs(['-l', 'bug,help wanted', '--label', 'p1', 'crash', 'on', 'apply', '-n', '5']);
    assert.deepStrictEqual(opts.labels, ['bug', 'help wanted', 'p1']);
    assert.strictEqual(opts.search, 'crash on apply');
    assert.strictEqual(opts.limit, 5);
  });

  await t.test('parseListArgs validates enumerations and limits', () => {
    assert.throws(() => parseListArgs(['--state', 'merged']), /Invalid --state/);
    assert.throws(() => parseListArgs(['--sort', 'votes']), /Invalid --sort/);
    assert.throws(() => parseListArgs(['--direction', 'up']), /Invalid --direction/);
    assert.throws(() => parseListArgs(['--limit', '0']), /Invalid --limit/);
    assert.throws(() => parseListArgs(['--limit', '5x']), /Invalid --limit/);
    assert.throws(() => parseListArgs(['--unknown']), /Unknown option/);
  });

  await t.test('buildSearchQuery composes qualifiers', () => {
    const q = buildSearchQuery({
      owner: 'o',
      repo: 'r',
      options: {
        state: 'closed',
        labels: ['bug', 'help wanted'],
        assignee: 'none',
        author: 'reporter',
        mentioned: 'maintainer',
        milestone: 'v1.0',
        search: 'timeout',
      },
    });
    assert.strictEqual(
      q,
      'repo:o/r is:issue is:closed label:"bug" label:"help wanted" no:assignee author:reporter mentions:maintainer milestone:"v1.0" timeout',
    );
  });

  await t.test('buildSearchQuery handles include-prs, any assignee, and state all', () => {
    const q = buildSearchQuery({
      owner: 'o',
      repo: 'r',
      options: { state: 'all', includePrs: true, assignee: '*', milestone: '*', search: 'x' },
    });
    assert.strictEqual(q, 'repo:o/r (is:issue OR is:pr) -no:assignee -no:milestone x');
  });

  await t.test('listIssues filters pull requests, maps filters, and paginates to the limit', async () => {
    const calls = [];
    const page1 = Array.from({ length: 100 }, (_, i) =>
      rawIssue({ number: i + 1, pull_request: i % 2 === 0 ? { url: 'x' } : undefined }),
    );
    const page2 = [rawIssue({ number: 200 }), rawIssue({ number: 201 })];
    const octokit = {
      rest: {
        issues: {
          listForRepo: async (params) => {
            calls.push(params);
            return { data: params.page === 1 ? page1 : page2 };
          },
        },
      },
    };
    const options = parseListArgs(['-n', '52', '-l', 'bug', '--author', 'reporter', '-a', 'maintainer', '-m', '3']);
    const result = await listIssues({ octokit, owner: 'o', repo: 'r', options });

    assert.strictEqual(result.mode, 'list');
    assert.strictEqual(result.issues.length, 52);
    assert.ok(result.issues.every((i) => !i.pull_request));
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].per_page, 100);
    assert.strictEqual(calls[0].labels, 'bug');
    assert.strictEqual(calls[0].creator, 'reporter');
    assert.strictEqual(calls[0].assignee, 'maintainer');
    assert.strictEqual(calls[0].milestone, '3');
    assert.strictEqual(calls[0].state, 'open');
  });

  await t.test('listIssues resolves milestone titles to numbers', async () => {
    let captured;
    const octokit = {
      rest: {
        issues: {
          listMilestones: async () => ({ data: [{ title: 'v1.2.0', number: 12 }] }),
          listForRepo: async (params) => {
            captured = params;
            return { data: [] };
          },
        },
      },
    };
    await listIssues({ octokit, owner: 'o', repo: 'r', options: parseListArgs(['-m', 'V1.2.0']) });
    assert.strictEqual(captured.milestone, 12);

    await assert.rejects(
      () => listIssues({ octokit, owner: 'o', repo: 'r', options: parseListArgs(['-m', 'missing']) }),
      /Milestone 'missing' not found/,
    );
  });

  await t.test('listIssues paginates milestones to resolve titles beyond the first page', async () => {
    const pages = [];
    let captured;
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ title: `m${i}`, number: i + 1 }));
    const octokit = {
      rest: {
        issues: {
          listMilestones: async (params) => {
            pages.push(params.page);
            return { data: params.page === 1 ? firstPage : [{ title: 'Late', number: 250 }] };
          },
          listForRepo: async (params) => {
            captured = params;
            return { data: [] };
          },
        },
      },
    };
    await listIssues({ octokit, owner: 'o', repo: 'r', options: parseListArgs(['-m', 'late']) });
    assert.strictEqual(captured.milestone, 250);
    assert.deepStrictEqual(pages, [1, 2]);
  });

  await t.test('listIssues uses the search API with advanced search when a query is provided', async () => {
    let captured;
    const octokit = {
      rest: {
        search: {
          issuesAndPullRequests: async (params) => {
            captured = params;
            return { data: { total_count: 99, items: [rawIssue({ number: 5 })] } };
          },
        },
      },
    };
    const result = await listIssues({
      octokit,
      owner: 'o',
      repo: 'r',
      options: parseListArgs(['flaky', 'test', '--sort', 'updated', '-n', '10']),
    });
    assert.strictEqual(result.mode, 'search');
    assert.strictEqual(result.totalCount, 99);
    assert.strictEqual(result.issues.length, 1);
    assert.strictEqual(captured.q, 'repo:o/r is:issue is:open flaky test');
    assert.strictEqual(captured.sort, 'updated');
    assert.strictEqual(captured.per_page, 10);
    assert.strictEqual(captured.advanced_search, 'true');
  });

  await t.test('summarizeIssue and formatIssueList render compact output', () => {
    const summary = summarizeIssue(rawIssue({ comments: 4 }));
    assert.deepStrictEqual(summary.labels, ['bug']);
    assert.deepStrictEqual(summary.assignees, ['maintainer']);
    assert.strictEqual(summary.milestone, 'v1.0');
    assert.strictEqual(summary.is_pull_request, false);

    const pr = summarizeIssue(rawIssue({ number: 2, state: 'closed', pull_request: { merged_at: '2026-01-01' } }));
    const text = formatIssueList([summary, pr]);
    assert.match(text, /#1 {2}\[OPEN\] {2}Example issue/);
    assert.match(text, /labels: bug \| author: @reporter \| assignees: @maintainer \| milestone: v1.0 \| comments: 4/);
    assert.match(text, /#2 {2}\[MERGED PR\]/);
  });

  await t.test('formatDate formats ISO timestamps and tolerates empty values', () => {
    assert.strictEqual(formatDate('2026-01-02T03:04:05Z'), '2026-01-02 03:04 UTC');
    assert.strictEqual(formatDate(null), '');
  });
});

test('github-issues skill - read_issue', async (t) => {
  await t.test('parseReadArgs parses options and validates input', () => {
    const opts = parseReadArgs(['#12', '--related', '--last', '3', '--no-comments', '--json', '-R', 'o/r']);
    assert.strictEqual(opts.target, '#12');
    assert.strictEqual(opts.related, true);
    assert.strictEqual(opts.last, 3);
    assert.strictEqual(opts.includeComments, false);
    assert.strictEqual(opts.json, true);
    assert.strictEqual(opts.repo, 'o/r');
    assert.throws(() => parseReadArgs(['1', '--last', '-1']), /Invalid --last|argument/);
    assert.throws(() => parseReadArgs(['1', '2']), /single issue reference/);
  });

  await t.test('cleanBody strips HTML comments unless raw', () => {
    const body = 'Intro\r\n<!-- template hint\r\nmultiline -->\r\n\r\n\r\nDetails  \r\n';
    assert.strictEqual(cleanBody(body), 'Intro\n\nDetails');
    assert.strictEqual(cleanBody(body, true), 'Intro\n<!-- template hint\nmultiline -->\n\n\nDetails  \n');
    assert.strictEqual(cleanBody(null), '');
  });

  await t.test('readIssue fetches only the trailing comment page for --last', async () => {
    const all = Array.from({ length: 150 }, (_, i) => ({
      id: i + 1,
      user: { login: `user${i}` },
      author_association: 'NONE',
      created_at: '2026-01-01T00:00:00Z',
      body: `comment ${i + 1}`,
    }));
    const pages = [];
    const octokit = {
      rest: {
        issues: {
          get: async () => ({ data: rawIssue({ comments: 150, reactions: { '+1': 3, heart: 1, laugh: 0 } }) }),
          listComments: async ({ page, per_page: perPage }) => {
            pages.push(page);
            return { data: all.slice((page - 1) * perPage, page * perPage) };
          },
        },
      },
    };
    const result = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, last: 2 });
    assert.deepStrictEqual(pages, [2]);
    assert.strictEqual(result.totalComments, 150);
    assert.deepStrictEqual(
      result.comments.map((c) => c.body),
      ['comment 149', 'comment 150'],
    );
    assert.deepStrictEqual(result.reactions, { '👍': 3, '❤️': 1 });
    assert.strictEqual(result.issue.repository, 'o/r');
    assert.strictEqual(result.related, null);

    const text = formatIssue(result);
    assert.match(text, /=== Issue #1: Example issue ===/);
    assert.match(text, /--- Comments \(showing last 2 of 150\) ---/);
    assert.match(text, /\[Comment #150\] @user149 on 2026-01-01 00:00 UTC:\ncomment 150/);
    assert.match(text, /Reactions: {2}👍 3 {2}❤️ 1/);
  });

  await t.test('readIssue --last handles page boundaries, stale counts, and deletions', async () => {
    const makeComments = (n) =>
      Array.from({ length: n }, (_, i) => ({ id: i + 1, user: { login: 'u' }, body: `comment ${i + 1}` }));
    const run = async ({ reported, actual, last }) => {
      const all = makeComments(actual);
      const pages = [];
      const octokit = {
        rest: {
          issues: {
            get: async () => ({ data: rawIssue({ comments: reported }) }),
            listComments: async ({ page, per_page: perPage }) => {
              pages.push(page);
              return { data: all.slice((page - 1) * perPage, page * perPage) };
            },
          },
        },
      };
      const result = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, last });
      return { pages, result, bodies: result.comments.map((c) => c.body) };
    };

    const spanning = await run({ reported: 250, actual: 250, last: 60 });
    assert.deepStrictEqual(spanning.pages, [2, 3]);
    assert.strictEqual(spanning.bodies.length, 60);
    assert.strictEqual(spanning.bodies[0], 'comment 191');
    assert.strictEqual(spanning.result.totalComments, 250);

    const stale = await run({ reported: 150, actual: 210, last: 2 });
    assert.deepStrictEqual(stale.pages, [2, 3]);
    assert.deepStrictEqual(stale.bodies, ['comment 209', 'comment 210']);
    assert.strictEqual(stale.result.totalComments, 210);

    const deleted = await run({ reported: 150, actual: 100, last: 2 });
    assert.deepStrictEqual(deleted.pages, [2, 1, 2]);
    assert.deepStrictEqual(deleted.bodies, ['comment 99', 'comment 100']);
    assert.strictEqual(deleted.result.totalComments, 100);

    const full = await run({ reported: 150, actual: 150, last: undefined });
    assert.deepStrictEqual(full.pages, [1, 2]);
    assert.strictEqual(full.bodies.length, 150);
  });

  await t.test('readIssue skips comment requests when disabled or empty', async () => {
    let listed = false;
    const octokit = {
      rest: {
        issues: {
          get: async () => ({ data: rawIssue({ comments: 4 }) }),
          listComments: async () => {
            listed = true;
            return { data: [] };
          },
        },
      },
    };
    const result = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, includeComments: false });
    assert.strictEqual(listed, false);
    assert.strictEqual(result.totalComments, 4);
    assert.match(formatIssue(result), /Comments omitted; rerun without --no-comments/);
  });

  await t.test('readIssue and fetchRelated report REST page-limit truncation', async () => {
    const fullPage = (page) =>
      Array.from({ length: 100 }, (_, i) => ({ id: (page - 1) * 100 + i + 1, user: { login: 'u' }, body: 'c' }));
    const octokit = {
      graphql: async () => ({ repository: { issue: {} } }),
      rest: {
        issues: {
          get: async () => ({ data: rawIssue({ comments: 9999 }) }),
          listComments: async ({ page }) => ({ data: fullPage(page) }),
          listEventsForTimeline: async () => ({ data: Array.from({ length: 100 }, () => ({ event: 'labeled' })) }),
        },
      },
    };

    const result = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, related: true });
    assert.strictEqual(result.comments.length, 5000);
    assert.deepStrictEqual(result.warnings, [
      'Stopped after 5000 comments (page limit reached); the list may be incomplete.',
    ]);
    assert.strictEqual(result.related.errors.length, 1);
    assert.match(result.related.errors[0], /Stopped after 5000 timeline events .*Cross-references and commits/);
    assert.match(formatIssue(result), /--- Comments \(5000\) ---\n⚠️ {2}Stopped after 5000 comments/);

    const tail = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, last: 3 });
    assert.strictEqual(tail.warnings.length, 1);
    assert.match(tail.warnings[0], /page limit reached/);

    const complete = await readIssue({
      octokit: { rest: { issues: { get: octokit.rest.issues.get, listComments: async () => ({ data: [] }) } } },
      owner: 'o',
      repo: 'r',
      number: 1,
    });
    assert.deepStrictEqual(complete.warnings, []);
  });

  await t.test('formatIssue warns for pull requests and shows closed state reason', () => {
    const text = formatIssue({
      issue: {
        repository: 'o/r',
        ...summarizeIssue(rawIssue({ state: 'closed', state_reason: 'completed', pull_request: {} })),
      },
      body: '',
      reactions: {},
      closedBy: 'maintainer',
      comments: [],
      totalComments: 0,
      related: null,
    });
    assert.match(text, /is a pull request\. Use the github-pr skill/);
    assert.match(text, /State: {6}CLOSED \(completed\) by @maintainer/);
    assert.match(text, /\(No description provided\)/);
    assert.match(text, /No comments\./);
  });

  await t.test('fetchRelated combines GraphQL relationships and timeline events', async () => {
    const octokit = {
      graphql: async () => ({
        repository: {
          issue: {
            parent: { number: 1, title: 'Epic', state: 'OPEN', url: 'u1', repository: { nameWithOwner: 'o/r' } },
            subIssues: {
              nodes: [{ number: 3, title: 'Child', state: 'CLOSED', url: 'u3', repository: { nameWithOwner: 'o/r' } }],
            },
            closedByPullRequestsReferences: {
              nodes: [{ number: 4, title: 'Fix', state: 'MERGED', url: 'u4', repository: { nameWithOwner: 'o/r' } }],
            },
          },
        },
      }),
      rest: {
        issues: {
          listEventsForTimeline: async () => ({
            data: [
              {
                event: 'cross-referenced',
                actor: { login: 'a' },
                source: {
                  issue: {
                    number: 8,
                    title: 'Other',
                    state: 'closed',
                    html_url: 'u8',
                    pull_request: { merged_at: '2026-01-01' },
                    repository: { full_name: 'x/y' },
                  },
                },
              },
              {
                event: 'cross-referenced',
                source: { issue: { number: 8, title: 'Other', repository: { full_name: 'x/y' } } },
              },
              { event: 'referenced', commit_id: 'abc123', actor: { login: 'b' } },
              { event: 'closed', commit_id: 'def456' },
              { event: 'labeled' },
            ],
          }),
        },
      },
    };
    const related = await fetchRelated({ octokit, owner: 'o', repo: 'r', number: 2 });
    assert.strictEqual(related.parent.number, 1);
    assert.strictEqual(related.subIssues[0].state, 'closed');
    assert.strictEqual(related.linkedPullRequests[0].state, 'merged');
    assert.strictEqual(related.crossReferences.length, 1);
    assert.deepStrictEqual(
      {
        repository: related.crossReferences[0].repository,
        state: related.crossReferences[0].state,
        is_pull_request: related.crossReferences[0].is_pull_request,
      },
      { repository: 'x/y', state: 'merged', is_pull_request: true },
    );
    assert.strictEqual(related.referencingCommits[0].sha, 'abc123');
    assert.strictEqual(related.closedByCommit.sha, 'def456');
    assert.deepStrictEqual(related.errors, []);

    const text = formatIssue({
      issue: { repository: 'o/r', ...summarizeIssue(rawIssue({ number: 2 })) },
      body: 'b',
      reactions: {},
      closedBy: null,
      comments: [],
      totalComments: 0,
      related,
    });
    assert.match(text, /Parent issue:\n {2}- #1 \[OPEN\] Epic/);
    assert.match(text, /Linked pull requests \(1\):\n {2}- PR #4 \[MERGED\] Fix/);
    assert.match(text, /Referenced from \(1\):\n {2}- PR x\/y#8 \[MERGED\] Other/);
    assert.match(text, /Closed by commit: def456/);
  });

  await t.test('fetchRelated follows GraphQL cursors for sub-issues and linked PRs', async () => {
    const ref = (n) => ({
      number: n,
      title: `T${n}`,
      state: 'OPEN',
      url: `u${n}`,
      repository: { nameWithOwner: 'o/r' },
    });
    const calls = [];
    const octokit = {
      graphql: async (query, vars) => {
        calls.push(vars);
        if (vars.subIssuesAfter === 'S1') {
          return { repository: { issue: { subIssues: { pageInfo: { hasNextPage: false }, nodes: [ref(101)] } } } };
        }
        if (vars.linkedPrsAfter === 'P1') {
          return {
            repository: {
              issue: {
                closedByPullRequestsReferences: { pageInfo: { hasNextPage: true, endCursor: 'P2' }, nodes: [ref(201)] },
              },
            },
          };
        }
        if (vars.linkedPrsAfter === 'P2') {
          return {
            repository: {
              issue: { closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [ref(202)] } },
            },
          };
        }
        return {
          repository: {
            issue: {
              parent: null,
              subIssues: { pageInfo: { hasNextPage: true, endCursor: 'S1' }, nodes: [ref(100)] },
              closedByPullRequestsReferences: { pageInfo: { hasNextPage: true, endCursor: 'P1' }, nodes: [ref(200)] },
            },
          },
        };
      },
      rest: { issues: { listEventsForTimeline: async () => ({ data: [] }) } },
    };
    const related = await fetchRelated({ octokit, owner: 'o', repo: 'r', number: 2 });
    assert.deepStrictEqual(
      related.subIssues.map((s) => s.number),
      [100, 101],
    );
    assert.deepStrictEqual(
      related.linkedPullRequests.map((p) => p.number),
      [200, 201, 202],
    );
    assert.deepStrictEqual(related.errors, []);
    assert.strictEqual(calls.length, 4);
    assert.ok(calls.every((v) => v.owner === 'o' && v.repo === 'r' && v.number === 2));
  });

  await t.test('fetchRelated surfaces truncation when the page limit is reached', async () => {
    let page = 0;
    const octokit = {
      graphql: async () => {
        page++;
        const conn = {
          pageInfo: { hasNextPage: true, endCursor: `c${page}` },
          nodes: [{ number: page, title: 't', state: 'OPEN', url: 'u', repository: { nameWithOwner: 'o/r' } }],
        };
        return { repository: { issue: { subIssues: conn, closedByPullRequestsReferences: { nodes: [] } } } };
      },
      rest: { issues: { listEventsForTimeline: async () => ({ data: [] }) } },
    };
    const related = await fetchRelated({ octokit, owner: 'o', repo: 'r', number: 2 });
    assert.strictEqual(related.subIssues.length, 50);
    assert.strictEqual(related.errors.length, 1);
    assert.match(related.errors[0], /Only the first 50 sub-issues were retrieved/);
  });

  await t.test('fetchRelated reports partial failures without throwing', async () => {
    let timelineCalls = 0;
    const octokit = {
      graphql: async () => {
        throw new Error('field not available');
      },
      rest: {
        issues: {
          listEventsForTimeline: async () => {
            timelineCalls++;
            throw new Error('rate limited');
          },
        },
      },
    };
    const related = await fetchRelated({ octokit, owner: 'o', repo: 'r', number: 2, retry: NO_WAIT });
    assert.strictEqual(related.errors.length, 2);
    assert.match(related.errors[0], /field not available/);
    assert.match(related.errors[1], /rate limited/);
    // A rate-limited timeline request is retried before it is reported
    assert.strictEqual(timelineCalls, 4);
  });

  await t.test('readIssue, fetchRelated and fetchProjects tolerate missing optional fields', async () => {
    const events = [
      {
        event: 'cross-referenced',
        actor: { login: 'a' },
        created_at: 't1',
        source: {
          issue: { number: 7, title: 'PR', state: 'closed', html_url: 'u7', pull_request: { merged_at: 'm' } },
        },
      },
      { event: 'cross-referenced', source: { issue: { number: 8, title: 'I', state: 'open', html_url: 'u8' } } },
      { event: 'referenced', commit_id: 'abc' },
      { event: 'closed', commit_id: 'old', actor: { login: 'c' }, commit_url: 'cu', created_at: 't2' },
      { event: 'closed', commit_id: 'def' },
    ];
    const octokit = {
      graphql: async () => ({ repository: { issue: {} } }),
      rest: {
        issues: {
          get: async () => ({ data: rawIssue({ comments: undefined, closed_by: { login: 'closer' } }) }),
          listComments: async () => ({ data: undefined }),
          listEventsForTimeline: async () => ({ data: events }),
        },
      },
    };
    const related = await fetchRelated({ octokit, owner: 'o', repo: 'r', number: 2 });
    assert.deepStrictEqual(
      related.crossReferences.map((x) => [x.repository, x.state, x.referenced_by, x.referenced_at]),
      [
        ['o/r', 'merged', 'a', 't1'],
        ['o/r', 'open', null, null],
      ],
    );
    assert.deepStrictEqual(related.referencingCommits, [{ sha: 'abc', url: null, actor: null, created_at: null }]);
    assert.deepStrictEqual(related.closedByCommit, { sha: 'def', url: null, actor: null, created_at: null });

    // A missing comment count reads as no comments, with or without comments requested
    const noCount = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1 });
    assert.strictEqual(noCount.totalComments, 0);
    assert.strictEqual(noCount.closedBy, 'closer');
    const omitted = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, includeComments: false });
    assert.strictEqual(omitted.totalComments, 0);

    // Pages without data end the comment listing, and bare comments get defaults
    octokit.rest.issues.get = async () => ({ data: rawIssue({ comments: 3 }) });
    assert.deepStrictEqual((await readIssue({ octokit, owner: 'o', repo: 'r', number: 1 })).comments, []);
    assert.deepStrictEqual((await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, last: 2 })).comments, []);
    octokit.rest.issues.listComments = async () => ({ data: [{ id: 1, html_url: 'c1', body: 'hi' }] });
    const bare = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1 });
    assert.deepStrictEqual(bare.comments, [
      {
        id: 1,
        author: 'ghost',
        author_association: null,
        created_at: null,
        updated_at: null,
        html_url: 'c1',
        body: 'hi',
      },
    ]);

    const projectOctokit = (projectItems) => ({
      graphql: async () => ({ repository: { issueOrPullRequest: { projectItems } } }),
    });
    const noNodes = await fetchProjects({ octokit: projectOctokit({}), owner: 'o', repo: 'r', number: 1 });
    assert.deepStrictEqual(noNodes, { items: [], errors: [] });
    const project = { number: 7, title: 'Board', url: 'u', closed: false };
    const sparse = await fetchProjects({
      octokit: projectOctokit({ nodes: [{ project }, { project, fieldValues: { pageInfo: { hasNextPage: true } } }] }),
      owner: 'o',
      repo: 'r',
      number: 1,
    });
    assert.deepStrictEqual(
      sparse.items.map((i) => i.fields),
      [{}, {}],
    );
    assert.deepStrictEqual(sparse.errors, [
      "Only the first 0 field values of project 'Board' were retrieved; some fields may be missing.",
    ]);
  });
});

test('github-issues skill - every script prints usage for --help', async (t) => {
  const scriptsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
  const skillDir = path.dirname(scriptsDir);
  const repoRoot = path.resolve(skillDir, '..', '..', '..');
  const symlinkScriptsDir = path.join(repoRoot, '.agents', 'skills', 'github-issues', 'scripts');
  const scripts = fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.js'));

  for (const script of scripts) {
    const invocations = [
      { label: 'absolute path', cwd: repoRoot, file: path.join(scriptsDir, script) },
      { label: 'relative from skill dir', cwd: skillDir, file: `./scripts/${script}` },
      { label: 'path without .js', cwd: repoRoot, file: path.join(scriptsDir, script.replace(/\.js$/, '')) },
    ];
    if (fs.existsSync(symlinkScriptsDir)) {
      invocations.push({ label: '.agents symlink', cwd: repoRoot, file: path.join(symlinkScriptsDir, script) });
    }
    for (const flag of ['--help', '-h']) {
      for (const inv of invocations) {
        await t.test(`${script} ${flag} via ${inv.label}`, () => {
          const out = execFileSync(process.execPath, [inv.file, flag], { cwd: inv.cwd, encoding: 'utf8' });
          assert.match(out, new RegExp(`Usage: ${script.replace('.', '\\.')}`));
        });
      }
    }
  }
});

test('github-issues skill - projects', async (t) => {
  const projectItem = (overrides = {}) => ({
    isArchived: false,
    project: { number: 7, title: 'Board', url: 'https://github.com/orgs/o/projects/7', closed: false },
    fieldValues: {
      nodes: [
        { __typename: 'ProjectV2ItemFieldTextValue', text: 'Example issue', field: { name: 'Title' } },
        { __typename: 'ProjectV2ItemFieldSingleSelectValue', name: 'Ready For QA', field: { name: 'Status' } },
        { __typename: 'ProjectV2ItemFieldNumberValue', number: 3, field: { name: 'Points' } },
      ],
    },
    ...overrides,
  });
  const projectsResponse = (nodes, totalCount = nodes.length) => ({
    repository: { issueOrPullRequest: { projectItems: { totalCount, nodes } } },
  });

  await t.test('parseReadArgs accepts --projects', () => {
    assert.strictEqual(parseReadArgs(['1', '--projects']).projects, true);
    assert.strictEqual(parseReadArgs(['1']).projects, false);
  });

  await t.test('normalizeProjectFieldValue maps field types and skips Title/empty values', () => {
    const f = (typename, extra) => normalizeProjectFieldValue({ __typename: typename, field: { name: 'F' }, ...extra });
    assert.deepStrictEqual(f('ProjectV2ItemFieldSingleSelectValue', { name: 'Done' }), ['F', 'Done']);
    assert.deepStrictEqual(f('ProjectV2ItemFieldTextValue', { text: 'hi' }), ['F', 'hi']);
    assert.deepStrictEqual(f('ProjectV2ItemFieldNumberValue', { number: 0 }), ['F', 0]);
    assert.deepStrictEqual(f('ProjectV2ItemFieldDateValue', { date: '2026-01-01' }), ['F', '2026-01-01']);
    assert.deepStrictEqual(f('ProjectV2ItemFieldIterationValue', { title: 'Sprint 1', startDate: '2026-01-05' }), [
      'F',
      'Sprint 1 (starts 2026-01-05)',
    ]);
    assert.strictEqual(f('ProjectV2ItemFieldTextValue', { text: '' }), null);
    assert.strictEqual(f('ProjectV2ItemFieldUserValue', {}), null);
    assert.strictEqual(
      normalizeProjectFieldValue({ __typename: 'ProjectV2ItemFieldTextValue', text: 'x', field: { name: 'Title' } }),
      null,
    );
    assert.strictEqual(normalizeProjectFieldValue(null), null);
  });

  await t.test('fetchProjects returns projects with field values', async () => {
    let vars;
    let sentQuery;
    const octokit = {
      graphql: async (query, v) => {
        vars = v;
        sentQuery = query;
        return projectsResponse([projectItem(), projectItem({ isArchived: true })]);
      },
    };
    const projects = await fetchProjects({ octokit, owner: 'o', repo: 'r', number: 5 });
    assert.deepStrictEqual(vars, { owner: 'o', repo: 'r', number: 5 });
    // Field values are capped per item, so the query must ask whether more exist
    assert.match(sentQuery, /fieldValues\(first: 50\) \{\s*pageInfo \{ hasNextPage \}/);
    assert.deepStrictEqual(projects.errors, []);
    assert.strictEqual(projects.items.length, 2);
    assert.deepStrictEqual(projects.items[0], {
      number: 7,
      title: 'Board',
      url: 'https://github.com/orgs/o/projects/7',
      closed: false,
      archived: false,
      fields: { Status: 'Ready For QA', Points: 3 },
    });
    assert.strictEqual(projects.items[1].archived, true);
  });

  await t.test('readIssue retries transient comment, timeline and project failures but not a 404', async () => {
    const calls = [];
    // Fails the first request to each endpoint with a transient error, then answers
    const flaky = (name, answer, error = Object.assign(new Error('Bad Gateway'), { status: 502 })) => {
      return async (...args) => {
        calls.push(name);
        if (calls.filter((c) => c === name).length === 1) {
          throw error;
        }
        return answer(...args);
      };
    };
    const comments = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, user: { login: 'u' }, body: `c${i + 1}` }));
    const octokit = {
      graphql: async () => ({ repository: { issue: {} } }),
      rest: {
        issues: {
          get: async () => ({ data: rawIssue({ comments: 150 }) }),
          listComments: flaky('comments', async ({ page, per_page: perPage }) => ({
            data: comments.slice((page - 1) * perPage, page * perPage),
          })),
          listEventsForTimeline: flaky(
            'timeline',
            async () => ({ data: [] }),
            Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
          ),
        },
      },
    };
    const projectsOctokit = { graphql: flaky('projects', async () => projectsResponse([projectItem()])) };
    const result = await readIssue({
      octokit,
      owner: 'o',
      repo: 'r',
      number: 1,
      related: true,
      projects: true,
      getProjectsOctokit: async () => projectsOctokit,
      retry: NO_WAIT,
    });
    assert.strictEqual(result.comments.length, 150);
    assert.deepStrictEqual(result.related.errors, []);
    assert.strictEqual(result.projects.items.length, 1);
    assert.deepStrictEqual(calls, ['comments', 'comments', 'comments', 'timeline', 'timeline', 'projects', 'projects']);

    calls.length = 0;
    octokit.rest.issues.listComments = flaky('last', async ({ page, per_page: perPage }) => ({
      data: comments.slice((page - 1) * perPage, page * perPage),
    }));
    const tail = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, last: 2, retry: NO_WAIT });
    assert.deepStrictEqual(
      tail.comments.map((c) => c.body),
      ['c149', 'c150'],
    );
    assert.deepStrictEqual(calls, ['last', 'last']);

    const notFound = Object.assign(new Error('Not Found'), { status: 404 });
    let listed = 0;
    octokit.rest.issues.listComments = async () => {
      listed++;
      throw notFound;
    };
    await assert.rejects(
      readIssue({ octokit, owner: 'o', repo: 'r', number: 1, retry: NO_WAIT }),
      (err) => err === notFound,
    );
    assert.strictEqual(listed, 1);
  });

  await t.test('fetchProjects reports projects hidden by missing token access', async () => {
    const octokit = { graphql: async () => projectsResponse([null, projectItem()]) };
    const projects = await fetchProjects({ octokit, owner: 'o', repo: 'r', number: 5 });
    assert.strictEqual(projects.items.length, 1);
    assert.strictEqual(projects.errors.length, 1);
    assert.match(projects.errors[0], /1 project item\(s\) are hidden/);
    // Hidden items can also mean no access to the project, which a scope refresh cannot fix
    assert.match(projects.errors[0], /or you may not have access to the project/);
    assert.match(projects.errors[0], /gh auth refresh -s read:project/);
  });

  await t.test('fetchProjects keeps readable items when GitHub returns partial data with errors', async () => {
    const partial = Object.assign(new Error('Request failed due to following response errors'), {
      name: 'GraphqlResponseError',
      data: projectsResponse([projectItem(), null]),
      errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
    });
    const projects = await fetchProjects({
      octokit: {
        graphql: async () => {
          throw partial;
        },
      },
      owner: 'o',
      repo: 'r',
      number: 5,
    });
    assert.strictEqual(projects.items.length, 1);
    assert.match(projects.errors[0], /^Some project data is missing: /);
    assert.match(projects.errors[1], /1 project item\(s\) are hidden/);
  });

  await t.test('fetchProjects reports projects unavailable when partial data has no project items', async () => {
    // GitHub nulls projectItems itself when the token cannot read projects; that is not "no projects"
    const partial = Object.assign(new Error('Request failed due to following response errors'), {
      name: 'GraphqlResponseError',
      data: { repository: { issueOrPullRequest: { projectItems: null } } },
      errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }],
    });
    const throwing = {
      graphql: async () => {
        throw partial;
      },
    };
    const projects = await fetchProjects({ octokit: throwing, owner: 'o', repo: 'r', number: 5 });
    assert.deepStrictEqual(projects.items, []);
    assert.strictEqual(projects.errors.length, 1);
    assert.match(projects.errors[0], /^Projects unavailable: /);
    assert.strictEqual(projectsOutcome({ projects }).failed, true);
    // A response without the connection and without an error is not "no projects" either
    const empty = await fetchProjects({
      octokit: { graphql: async () => ({ repository: { issueOrPullRequest: {} } }) },
      owner: 'o',
      repo: 'r',
      number: 5,
    });
    assert.deepStrictEqual(empty.errors, ['Projects unavailable: GitHub returned no project items for the issue.']);
  });

  await t.test('fetchProjects reports truncation and errors without throwing', async () => {
    const truncated = await fetchProjects({
      octokit: { graphql: async () => projectsResponse([projectItem()], 60) },
      owner: 'o',
      repo: 'r',
      number: 5,
    });
    assert.match(truncated.errors.join('\n'), /Only the first 1 of 60 project items/);

    const manyFields = projectItem();
    manyFields.fieldValues = { ...manyFields.fieldValues, pageInfo: { hasNextPage: true } };
    const fieldsCut = await fetchProjects({
      octokit: { graphql: async () => projectsResponse([manyFields, projectItem()]) },
      owner: 'o',
      repo: 'r',
      number: 5,
    });
    assert.strictEqual(fieldsCut.items.length, 2);
    assert.deepStrictEqual(fieldsCut.errors, [
      "Only the first 3 field values of project 'Board' were retrieved; some fields may be missing.",
    ]);

    const scopeError = Object.assign(
      new Error("Your token has not been granted the required scopes: ['read:project']"),
      {
        errors: [{ type: 'INSUFFICIENT_SCOPES' }],
      },
    );
    const failed = await fetchProjects({
      octokit: {
        graphql: async () => {
          throw scopeError;
        },
      },
      owner: 'o',
      repo: 'r',
      number: 5,
    });
    assert.deepStrictEqual(failed.items, []);
    assert.match(failed.errors[0], /^Projects unavailable: .*gh auth refresh -s read:project/);
  });

  await t.test('describeProjectError replaces scope errors with a short hint', () => {
    assert.strictEqual(
      describeProjectError({ message: 'denied', errors: [{ type: 'INSUFFICIENT_SCOPES' }] }),
      `The gh CLI token lacks the 'read:project' scope; ${PROJECT_ACCESS_HINT}`,
    );
    const github = new Error(
      "Your token has not been granted the required scopes to execute this query. The 'title' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'read:org', 'repo'] scopes.",
    );
    assert.strictEqual(
      describeProjectError(github),
      `The gh CLI token lacks the 'read:project' scope (it has: gist, read:org, repo); ${PROJECT_ACCESS_HINT}`,
    );
    assert.match(PROJECT_ACCESS_HINT, /gh auth refresh -s read:project/);
    assert.match(PROJECT_ACCESS_HINT, /GITHUB_TOKEN and GH_TOKEN are ignored/);
    assert.match(describeProjectError(new Error('requires read:project')), /gh auth refresh/);
    assert.strictEqual(describeProjectError(new Error('boom')), 'boom');
    // A different scope named by GitHub is reported instead of assuming read:project
    const orgScope = {
      name: 'GraphqlResponseError',
      message: 'Request failed',
      errors: [
        {
          type: 'INSUFFICIENT_SCOPES',
          message:
            "Your token has not been granted the required scopes to execute this query. The 'login' field requires one of the following scopes: ['read:org'], but your token has only been granted the: ['repo'] scopes.",
        },
      ],
    };
    assert.strictEqual(
      describeProjectError(orgScope),
      `The gh CLI token lacks the 'read:org' scope (it has: repo); ${projectAccessHint('read:org')}`,
    );
    assert.match(projectAccessHint('read:org'), /gh auth refresh -s read:org/);
    assert.deepStrictEqual(parseScopeMessage('nothing here'), { scope: '', granted: '' });
    assert.strictEqual(describeProjectError('plain'), 'plain');
  });

  await t.test('readIssue reads projects with the getProjectsOctokit client', async () => {
    let mainGraphqlCalls = 0;
    const octokit = {
      graphql: async () => {
        mainGraphqlCalls++;
        return projectsResponse([]);
      },
      rest: { issues: { get: async () => ({ data: rawIssue() }) } },
    };
    const projectsClient = { graphql: async () => projectsResponse([projectItem()]) };
    const result = await readIssue({
      octokit,
      owner: 'o',
      repo: 'r',
      number: 1,
      includeComments: false,
      projects: true,
      getProjectsOctokit: async () => projectsClient,
    });
    assert.strictEqual(mainGraphqlCalls, 0);
    assert.strictEqual(result.projects.items[0].title, 'Board');

    let factoryCalls = 0;
    const noProjects = await readIssue({
      octokit,
      owner: 'o',
      repo: 'r',
      number: 1,
      includeComments: false,
      getProjectsOctokit: async () => {
        factoryCalls++;
        return projectsClient;
      },
    });
    assert.strictEqual(factoryCalls, 0);
    assert.strictEqual(Object.hasOwn(noProjects, 'projects'), false);

    const failed = await readIssue({
      octokit,
      owner: 'o',
      repo: 'r',
      number: 1,
      includeComments: false,
      projects: true,
      getProjectsOctokit: async () => {
        throw new Error('No GitHub CLI login found.');
      },
    });
    assert.deepStrictEqual(failed.projects, {
      items: [],
      errors: ['Projects unavailable: No GitHub CLI login found.'],
    });
    assert.strictEqual(failed.issue.title, 'Example issue');
    // A failed lookup is reported (stderr and exit status 1), not shown as "in no project"
    assert.deepStrictEqual(projectsOutcome(failed), {
      warnings: ['Projects unavailable: No GitHub CLI login found.'],
      failed: true,
    });
    assert.deepStrictEqual(
      projectsOutcome({ projects: { items: [], errors: ['Only the first 50 of 60 project items were retrieved.'] } }),
      {
        warnings: ['Only the first 50 of 60 project items were retrieved.'],
        failed: false,
      },
    );
    assert.deepStrictEqual(projectsOutcome(noProjects), { warnings: [], failed: false });
    // The CLI exits 1 on a failed lookup and names the reason on stderr in both output modes
    for (const json of [false, true]) {
      const errors = [];
      assert.strictEqual(reportProjectsOutcome(failed, { json, error: (m) => errors.push(m) }), 1);
      assert.deepStrictEqual(errors, ['⚠️ Projects unavailable: No GitHub CLI login found.']);
    }
    // Other warnings are on stderr only with --json; the text output already shows them
    const partial = { projects: { items: [], errors: ['Only the first 50 of 60 project items were retrieved.'] } };
    const partialErrors = [];
    assert.strictEqual(reportProjectsOutcome(partial, { error: (m) => partialErrors.push(m) }), 0);
    assert.deepStrictEqual(partialErrors, []);
    assert.strictEqual(reportProjectsOutcome(partial, { json: true, error: (m) => partialErrors.push(m) }), 0);
    assert.deepStrictEqual(partialErrors, ['⚠️ Only the first 50 of 60 project items were retrieved.']);
    assert.strictEqual(reportProjectsOutcome(noProjects, { json: true, error: (m) => assert.fail(m) }), 0);
  });

  await t.test('readIssue adds projects only when requested and formatIssue renders them', async () => {
    let graphqlCalls = 0;
    const octokit = {
      graphql: async () => {
        graphqlCalls++;
        return projectsResponse([projectItem()]);
      },
      rest: { issues: { get: async () => ({ data: rawIssue() }) } },
    };
    const without = await readIssue({ octokit, owner: 'o', repo: 'r', number: 1, includeComments: false });
    assert.strictEqual(Object.hasOwn(without, 'projects'), false);
    assert.strictEqual(graphqlCalls, 0);
    assert.doesNotMatch(formatIssue(without), /--- Projects ---/);

    const withProjects = await readIssue({
      octokit,
      owner: 'o',
      repo: 'r',
      number: 1,
      includeComments: false,
      projects: true,
    });
    assert.strictEqual(graphqlCalls, 1);
    const text = formatIssue(withProjects);
    assert.match(
      text,
      /--- Projects ---\nBoard \(#7\) {2}https:\/\/github\.com\/orgs\/o\/projects\/7\n {2}Status: Ready For QA, Points: 3/,
    );

    const empty = formatIssue({ ...withProjects, projects: { items: [], errors: [] } });
    assert.match(empty, /--- Projects ---\nNot in any project\./);
    const errored = formatIssue({ ...withProjects, projects: { items: [], errors: ['nope'] } });
    assert.match(errored, /--- Projects ---\n⚠️ {2}nope/);
    assert.doesNotMatch(errored, /Not in any project/);
  });
});

test('github-issues skill - list_projects', async (t) => {
  const node = (n, overrides = {}) => ({
    number: n,
    title: `Project ${n}`,
    url: `https://github.com/orgs/o/projects/${n}`,
    closed: false,
    public: true,
    shortDescription: null,
    updatedAt: '2026-01-02T03:04:05Z',
    items: { totalCount: n * 10 },
    ...overrides,
  });
  const page = (nodes, { hasNextPage = false, endCursor = null, totalCount = nodes.length } = {}) => ({
    repositoryOwner: { login: 'o', projectsV2: { totalCount, pageInfo: { hasNextPage, endCursor }, nodes } },
  });

  await t.test('parseProjectArgs parses options and rejects invalid input', () => {
    assert.deepStrictEqual(parseProjectArgs([]), {
      search: undefined,
      closed: false,
      limit: 30,
      json: false,
      help: false,
    });
    assert.deepStrictEqual(parseProjectArgs(['qa', 'board', '--owner', 'rancher', '--closed', '-n', '5', '--json']), {
      search: 'qa board',
      closed: true,
      limit: 5,
      json: true,
      help: false,
      owner: 'rancher',
    });
    assert.strictEqual(parseProjectArgs(['-R', 'o/r']).repo, 'o/r');
    assert.strictEqual(parseProjectArgs(['-q', 'x']).search, 'x');
    assert.throws(() => parseProjectArgs(['-n', '0']), /Invalid --limit/);
    assert.throws(() => parseProjectArgs(['-n', '5x']), /Invalid --limit/);
    assert.throws(() => parseProjectArgs(['--owner', 'bad/owner']), /Invalid --owner/);
    // Enterprise Managed User logins contain an underscore
    assert.strictEqual(parseProjectArgs(['--owner', 'jdoe_acme']).owner, 'jdoe_acme');
    assert.throws(() => parseProjectArgs(['--bogus']), /Unknown option/);
  });

  await t.test('normalizeProject maps GraphQL fields', () => {
    assert.deepStrictEqual(normalizeProject(node(2, { shortDescription: 'desc', public: false })), {
      number: 2,
      title: 'Project 2',
      url: 'https://github.com/orgs/o/projects/2',
      closed: false,
      public: false,
      description: 'desc',
      updatedAt: '2026-01-02T03:04:05Z',
      itemCount: 20,
    });
    assert.strictEqual(normalizeProject({ number: 1, items: null }).itemCount, null);
  });

  await t.test('listProjects filters closed projects, paginates, and honors limit', async () => {
    const calls = [];
    const octokit = {
      graphql: async (query, vars) => {
        calls.push(vars);
        if (!vars.after) {
          return page([node(1), node(2, { closed: true })], { hasNextPage: true, endCursor: 'c1', totalCount: 5 });
        }
        return page([node(3), node(4), node(5)], { totalCount: 5 });
      },
    };
    const result = await listProjects({ octokit, owner: 'o', search: 'qa', limit: 3 });
    assert.deepStrictEqual(
      result.projects.map((p) => p.number),
      [1, 3, 4],
    );
    assert.strictEqual(result.totalCount, 5);
    assert.deepStrictEqual(result.warnings, []);
    assert.deepStrictEqual(calls[0], { login: 'o', first: 50, after: null, search: 'qa' });
    assert.strictEqual(calls[1].after, 'c1');

    const withClosed = await listProjects({ octokit, owner: 'o', closed: true, limit: 2 });
    assert.deepStrictEqual(
      withClosed.projects.map((p) => p.number),
      [1, 2],
    );
  });

  await t.test('listProjects warns when it stops at the page cap with more projects left', async () => {
    let calls = 0;
    const closedPage = Array.from({ length: 50 }, (_, i) => node(i + 1, { closed: true }));
    const octokit = {
      graphql: async () => {
        calls++;
        return page(closedPage, { hasNextPage: true, endCursor: `c${calls}`, totalCount: 900 });
      },
    };
    const result = await listProjects({ octokit, owner: 'o' });
    assert.strictEqual(calls, 10);
    assert.deepStrictEqual(result.projects, []);
    assert.match(result.warnings.at(-1), /Stopped after reading 500 projects; more exist/);

    // Reaching the limit is not a truncation worth warning about
    const open = Array.from({ length: 50 }, (_, i) => node(i + 1));
    const full = await listProjects({
      octokit: { graphql: async () => page(open, { hasNextPage: true, endCursor: 'c' }) },
      owner: 'o',
      limit: 5,
    });
    assert.deepStrictEqual(full.warnings, []);
  });

  await t.test('listProjects keeps readable projects when GitHub returns partial data with errors', async () => {
    const octokit = {
      graphql: async () => {
        throw Object.assign(new Error('Request failed due to following response errors'), {
          name: 'GraphqlResponseError',
          data: page([node(1), null], { totalCount: 2 }),
          errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }],
        });
      },
    };
    const result = await listProjects({ octokit, owner: 'o' });
    assert.deepStrictEqual(
      result.projects.map((p) => p.number),
      [1],
    );
    assert.match(result.warnings[0], /^Some project data is missing: /);
    assert.match(result.warnings[1], /1 project\(s\) are hidden/);

    const noData = { graphql: async () => Promise.reject(Object.assign(new Error('boom'), { data: null })) };
    await assert.rejects(listProjects({ octokit: noData, owner: 'o' }), /boom/);
  });

  await t.test('listProjects stops and warns when the token cannot read projects', async () => {
    let calls = 0;
    const octokit = {
      graphql: async () => {
        calls++;
        return page([null, null], { hasNextPage: true, endCursor: 'c', totalCount: 133 });
      },
    };
    const result = await listProjects({ octokit, owner: 'o' });
    assert.strictEqual(calls, 1);
    assert.deepStrictEqual(result.projects, []);
    assert.match(result.warnings[0], /None of the 133 project\(s\) are readable/);
    assert.match(result.warnings[0], /may lack the read:project scope, or you may not have access/);

    const partial = await listProjects({ octokit: { graphql: async () => page([null, node(1)]) }, owner: 'o' });
    assert.match(partial.warnings[0], /1 project\(s\) are hidden/);

    // Readable closed projects that the closed filter drops are not unreadable
    const closedOnly = await listProjects({
      octokit: {
        graphql: async () => page([null, node(1, { closed: true }), node(2, { closed: true })], { totalCount: 3 }),
      },
      owner: 'o',
    });
    assert.deepStrictEqual(closedOnly.projects, []);
    assert.strictEqual(closedOnly.warnings.length, 1);
    assert.match(closedOnly.warnings[0], /^1 project\(s\) are hidden/);
  });

  await t.test('listProjects reports missing owners and scope errors', async () => {
    await assert.rejects(
      () => listProjects({ octokit: { graphql: async () => ({ repositoryOwner: null }) }, owner: 'ghost' }),
      /Owner 'ghost' not found/,
    );
    await assert.rejects(
      () =>
        listProjects({
          octokit: {
            graphql: async () => {
              throw Object.assign(new Error('denied'), { errors: [{ type: 'INSUFFICIENT_SCOPES' }] });
            },
          },
          owner: 'o',
        }),
      /The gh CLI token lacks the 'read:project' scope/,
    );
  });

  await t.test('listProjects retries a transient page failure but not a 404', async () => {
    const calls = [];
    const octokit = {
      graphql: async (query, vars) => {
        calls.push(vars.after);
        if (calls.length === 2) {
          throw Object.assign(new Error('Bad Gateway'), { status: 502 });
        }
        return vars.after ? page([node(2)]) : page([node(1)], { hasNextPage: true, endCursor: 'c1' });
      },
    };
    const result = await listProjects({ octokit, owner: 'o', retry: NO_WAIT });
    assert.deepStrictEqual(
      result.projects.map((p) => p.number),
      [1, 2],
    );
    // The failed second page is requested again with the same cursor
    assert.deepStrictEqual(calls, [null, 'c1', 'c1']);

    const notFound = Object.assign(new Error('Not Found'), { status: 404 });
    let missing = 0;
    const gone = {
      graphql: async () => {
        missing++;
        throw notFound;
      },
    };
    await assert.rejects(listProjects({ octokit: gone, owner: 'o', retry: NO_WAIT }), /Not Found/);
    assert.strictEqual(missing, 1);

    // An owner without a projects connection lists nothing
    const none = await listProjects({ octokit: { graphql: async () => ({ repositoryOwner: {} }) }, owner: 'o' });
    assert.deepStrictEqual(none, { owner: 'o', totalCount: null, projects: [], warnings: [] });
    // Neither does a connection without nodes or a total count
    const bare = { repositoryOwner: { login: 'o', projectsV2: { pageInfo: { hasNextPage: false } } } };
    const empty = await listProjects({ octokit: { graphql: async () => bare }, owner: 'o' });
    assert.deepStrictEqual(empty, { owner: 'o', totalCount: null, projects: [], warnings: [] });
    // Without a total count, the unreadable warning counts the hidden nodes
    const hiddenOnly = { repositoryOwner: { login: 'o', projectsV2: { nodes: [null, null] } } };
    const unreadable = await listProjects({ octokit: { graphql: async () => hiddenOnly }, owner: 'o' });
    assert.match(unreadable.warnings[0], /None of the 2 project\(s\) are readable/);
  });

  await t.test('formatProjectList renders projects', () => {
    const text = formatProjectList([
      normalizeProject(node(1, { shortDescription: 'QA board' })),
      normalizeProject(node(2, { closed: true, public: false })),
    ]);
    assert.match(
      text,
      /^#1 {2}Project 1 {2}\(10 items, public, updated .+\)\n {6}https:\/\/github\.com\/orgs\/o\/projects\/1\n {6}QA board/,
    );
    assert.match(text, /#2 {2}Project 2 {2}\(CLOSED, 20 items, private, updated .+\)/);
  });
});

test('github-issues skill - graphql_query', async (t) => {
  await t.test('tokenizeGraphql collapses strings and skips comments and commas', () => {
    const tokens = tokenizeGraphql(
      '# mutation\nquery($n: Int = -1, $s: String = "a\\"b") { f(x: """mutation""") ...F }',
    );
    const values = tokens.map((tok) => tok.value ?? tok.type);
    assert.deepStrictEqual(values, [
      'query',
      '(',
      '$',
      'n',
      ':',
      'Int',
      '=',
      '-1',
      '$',
      's',
      ':',
      'String',
      '=',
      'string',
      ')',
      '{',
      'f',
      '(',
      'x',
      ':',
      'string',
      ')',
      '...',
      'F',
      '}',
    ]);
    assert.throws(() => tokenizeGraphql('{ f(x: "open) }'), /Unterminated string/);
    assert.throws(() => tokenizeGraphql('{ f(x: """open) }'), /Unterminated block string/);
    assert.throws(() => tokenizeGraphql('{ f; }'), /Unexpected character ';'/);
  });

  await t.test('assertReadOnly accepts queries and fragments', () => {
    const accepted = [
      '{ viewer { login } }',
      'query { viewer { login } }',
      'query Named($owner: String!, $first: Int = 5) { repositoryOwner(login: $owner) { login } }',
      'query($filter: IssueFilters = { states: [OPEN] }) { viewer { issues(first: 1, filterBy: $filter) { totalCount } } }',
      'query Q @cached(ttl: 5) { viewer { ...UserFields } }\nfragment UserFields on User { login name }',
      '# mutation { deleteRepository }\n{ search(query: "mutation subscription", type: ISSUE, first: 1) { issueCount } }',
      '{ f(body: """\nmutation { x }\n""") }',
      '{ mutation subscription { id } }',
      'query mutation { viewer { login } }',
    ];
    for (const query of accepted) {
      assert.doesNotThrow(() => assertReadOnly(query), query);
    }
  });

  await t.test('assertReadOnly rejects mutations, subscriptions, and malformed documents', () => {
    const readOnly = /Only read-only queries are allowed/;
    assert.throws(() => assertReadOnly('mutation { addStar(input: {}) { clientMutationId } }'), readOnly);
    assert.throws(() => assertReadOnly('  # comment\n mutation M { x }'), readOnly);
    assert.throws(() => assertReadOnly('subscription { s }'), readOnly);
    assert.throws(() => assertReadOnly('query { viewer { login } }\nmutation { addStar { id } }'), readOnly);
    assert.throws(() => assertReadOnly('fragment F on User { login } mutation { x { ...F } }'), readOnly);
    assert.throws(() => assertReadOnly('{ a } { b } subscription { c }'), readOnly);
    assert.throws(() => assertReadOnly(''), /The query is empty/);
    assert.throws(() => assertReadOnly('# only a comment'), /The query is empty/);
    assert.throws(() => assertReadOnly(undefined), /The query is empty/);
    assert.throws(() => assertReadOnly('{ viewer { login }'), /Incomplete query/);
    assert.throws(() => assertReadOnly('query Q'), /Incomplete query/);
    assert.throws(() => assertReadOnly('{ viewer { login } } }'), /Unexpected '}' at the top level/);
    assert.throws(() => assertReadOnly('query ($a: [Int) { x }'), /Unbalanced '\)'/);
    assert.throws(() => assertReadOnly('schema { query: Query }'), /Unexpected 'schema' at the top level/);
    assert.throws(() => assertReadOnly('"desc" query { x }'), /Unexpected 'string' at the top level/);
  });

  await t.test('coerceFieldValue types values like gh api -F', () => {
    assert.strictEqual(coerceFieldValue('true'), true);
    assert.strictEqual(coerceFieldValue('false'), false);
    assert.strictEqual(coerceFieldValue('null'), null);
    assert.strictEqual(coerceFieldValue('2728'), 2728);
    assert.strictEqual(coerceFieldValue('-3'), -3);
    // Integers beyond Number's safe range stay exact strings, as with gh api -F
    assert.strictEqual(coerceFieldValue('9007199254740993'), '9007199254740993');
    assert.strictEqual(coerceFieldValue('9007199254740991'), 9007199254740991);
    assert.strictEqual(coerceFieldValue('1.5'), '1.5');
    assert.strictEqual(coerceFieldValue('rancher'), 'rancher');
    assert.strictEqual(coerceFieldValue(''), '');
    assert.deepStrictEqual(coerceFieldValue('["OPEN","CLOSED"]'), ['OPEN', 'CLOSED']);
    assert.deepStrictEqual(coerceFieldValue('{"states":["OPEN"]}'), { states: ['OPEN'] });
    // gh api -F sends a value that is not valid JSON as a string, so a copied gh command still works
    assert.strictEqual(coerceFieldValue('[WIP] title', 'title'), '[WIP] title');
    assert.strictEqual(coerceFieldValue('{draft} notes', 'body'), '{draft} notes');
  });

  await t.test('gh placeholders in -F values are filled in from the repository', async (tt) => {
    assert.deepStrictEqual(usedPlaceholders(['owner={owner}', 'repo={repo}', 'b={branch}', 'x={owner}', 'y=a{repo}']), [
      'owner',
      'repo',
      'branch',
    ]);
    // gh fills placeholders anywhere in a -F value, not only whole values
    assert.deepStrictEqual(usedPlaceholders(['q=repo:{owner}/{repo} is:open']), ['owner', 'repo']);
    // The query text and operation name are never filled in, so they need no repository detection
    assert.deepStrictEqual(usedPlaceholders(['query=query { x } # {repo}', 'operationName={owner}']), []);
    const queryOnly = parseGraphqlArgs(['-F', 'query=query { x } # {repo}', '-F', 'operationName=Q{branch}']);
    assert.strictEqual(queryOnly.needsPlaceholders, undefined);
    assert.strictEqual(queryOnly.query, 'query { x } # {repo}');
    assert.strictEqual(queryOnly.operationName, 'Q{branch}');
    // A malformed pair gets the key=value error, not a repository lookup for its placeholder
    assert.deepStrictEqual(usedPlaceholders(['owner{repo}', '={owner}']), []);
    assert.throws(() => parseGraphqlArgs(['-F', 'owner{repo}', 'query { x }']), /Expected key=value/);
    const filled = { owner: 'rancher', repo: 'tf' };
    assert.strictEqual(coerceFieldValue('repo:{owner}/{repo} is:open', 'q', filled), 'repo:rancher/tf is:open');
    assert.strictEqual(coerceFieldValue('{owner}/{repo}', 'x', filled), 'rancher/tf');
    assert.throws(() => coerceFieldValue('repo:{owner}/{repo}', 'q', { owner: 'o' }), /No value for the \{repo\}/);
    assert.strictEqual(coerceFieldValue('{owner}', 'owner', { owner: 'rancher' }), 'rancher');
    assert.throws(() => coerceFieldValue('{repo}', 'repo'), /No value for the \{repo\} placeholder in -F repo/);
    // Other values starting with '{' are still JSON
    assert.deepStrictEqual(coerceFieldValue('{"a":1}', 'x', { owner: 'o' }), { a: 1 });

    const argv = ['-F', 'owner={owner}', '-F', 'repo={repo}', '-f', 'raw={owner}', '-f', 'query=query { x }'];
    assert.deepStrictEqual(parseGraphqlArgs(argv), {
      help: false,
      needsPlaceholders: ['owner', 'repo'],
      variables: {},
    });
    const parsed = parseGraphqlArgs(argv, { placeholders: { owner: 'rancher', repo: 'tf' } });
    // -f values are raw strings, as with gh
    assert.deepStrictEqual(parsed.variables, { owner: 'rancher', repo: 'tf', raw: '{owner}' });

    const resolved = await resolvePlaceholders(['owner', 'repo'], { getRepo: async () => ({ owner: 'o', repo: 'r' }) });
    assert.deepStrictEqual(resolved, { owner: 'o', repo: 'r' });
    // -R/--repo picks the repository for the placeholders, as SKILL.md promises for every script
    assert.deepStrictEqual(parseGraphqlArgs(['-R', 'rancher/tf', ...argv]), {
      help: false,
      needsPlaceholders: ['owner', 'repo'],
      repo: 'rancher/tf',
      variables: {},
    });
    assert.strictEqual(parseGraphqlArgs(['--repo=a/b', 'query { x }']).repo, 'a/b');
    assert.throws(() => parseGraphqlArgs(['-R', 'nope', 'query { x }']), /Invalid --repo 'nope'/);
    let asked;
    const getRepo = async (value) => {
      asked = value;
      return { owner: 'rancher', repo: 'tf' };
    };
    await resolvePlaceholders(['owner'], { repo: 'rancher/tf', getRepo });
    assert.strictEqual(asked, 'rancher/tf');
    assert.deepStrictEqual(await resolvePlaceholders(['owner', 'repo'], { repo: 'acme/widgets' }), {
      owner: 'acme',
      repo: 'widgets',
    });
    // The CLI parse resolves placeholders from -R, not from the workspace
    let cliAsked;
    const cli = await parseGraphqlCli(['-R', 'rancher/tf', '-F', 'owner={owner}', '-f', 'query=query { x }'], {
      getRepo: async (value) => {
        cliAsked = value;
        return { owner: 'rancher', repo: 'tf' };
      },
    });
    assert.strictEqual(cliAsked, 'rancher/tf');
    assert.deepStrictEqual(cli.variables, { owner: 'rancher' });
    assert.strictEqual(cli.needsPlaceholders, undefined);
    const plain = await parseGraphqlCli(['-F', 'n=1', 'query { x }'], {
      getRepo: async () => assert.fail('no placeholder, so no repository lookup'),
    });
    assert.deepStrictEqual(plain.variables, { n: 1 });
    // Mocks go on this subtest's context, so they are restored before the next subtest runs
    mockMethod(tt, sys, 'execFileAsync', async (cmd, args) => {
      assert.deepStrictEqual([cmd, ...args], ['git', 'branch', '--show-current']);
      return { stdout: 'feature\n' };
    });
    assert.deepStrictEqual(await resolvePlaceholders(['branch']), { branch: 'feature' });
    mockMethod(tt, sys, 'execFileAsync', async () => ({ stdout: '\n' }));
    await assert.rejects(resolvePlaceholders(['branch']), /needs a checked-out branch/);
  });

  await t.test('buildVariables handles query, operationName, lists, and errors', () => {
    assert.deepStrictEqual(
      buildVariables({
        rawFields: ['query=query { x }', 'owner=rancher', 'number=12', 'url=https://x?a=b'],
        fields: ['number2=12', 'labels[]=bug', 'labels[]=docs', 'operationName=Q', 'method=GET'],
      }),
      {
        query: 'query { x }',
        operationName: 'Q',
        variables: {
          owner: 'rancher',
          number: '12',
          url: 'https://x?a=b',
          number2: 12,
          labels: ['bug', 'docs'],
          method: 'GET',
        },
      },
    );
    assert.deepStrictEqual(buildVariables({ fields: ['query=@q.graphql'] }), {
      queryFile: 'q.graphql',
      variables: {},
    });
    assert.deepStrictEqual(buildVariables({ rawFields: ['query=@not-a-file'] }), {
      query: '@not-a-file',
      variables: {},
    });
    assert.deepStrictEqual(buildVariables({}), { variables: {} });
    assert.throws(() => buildVariables({ rawFields: ['novalue'] }), /Invalid -f 'novalue'/);
    assert.throws(() => buildVariables({ fields: ['=x'] }), /Invalid -F '=x'/);
    assert.throws(() => buildVariables({ fields: ['bad-key=x'] }), /Invalid -F 'bad-key=x'/);
    assert.throws(() => buildVariables({ rawFields: ['a=1', 'a=2'] }), /Variable 'a' was given more than once/);
    assert.throws(() => buildVariables({ rawFields: ['a=1', 'a[]=2'] }), /Variable 'a' was given more than once/);
    assert.throws(() => buildVariables({ rawFields: ['query={a}'], fields: ['query={b}'] }), /more than once/);
    assert.throws(() => buildVariables({ fields: ['body=@file.txt'] }), /only supported for the query/);
  });

  await t.test('parseGraphqlArgs keeps the command-line order of mixed -f and -F list items', () => {
    const parsed = parseGraphqlArgs([
      '-F',
      'ids[]=1',
      '-f',
      'ids[]=2',
      '--field=ids[]=3',
      '--raw-field',
      'ids[]=4',
      '-f',
      'query=query { x }',
    ]);
    assert.deepStrictEqual(parsed.variables, { ids: [1, '2', 3, '4'] });
    assert.deepStrictEqual(
      buildVariables({
        orderedFields: [
          { typed: true, pair: 'n[]=1' },
          { typed: false, pair: 'n[]=1' },
        ],
      }).variables,
      { n: [1, '1'] },
    );
    assert.throws(() => buildVariables({ orderedFields: [{ typed: true, pair: 'novalue' }] }), /Invalid -F 'novalue'/);
  });

  await t.test('parseGraphqlArgs takes the query from one source', () => {
    assert.deepStrictEqual(parseGraphqlArgs(['{ viewer { login } }']), {
      help: false,
      variables: {},
      query: '{ viewer { login } }',
    });
    assert.deepStrictEqual(parseGraphqlArgs(['-F', 'n=1', '-f', 'query={ x }', '--operation-name', 'Op']), {
      help: false,
      variables: { n: 1 },
      query: '{ x }',
      operationName: 'Op',
    });
    assert.deepStrictEqual(parseGraphqlArgs(['--query-file', 'q.graphql']), {
      help: false,
      variables: {},
      queryFile: 'q.graphql',
    });
    assert.deepStrictEqual(parseGraphqlArgs(['-F', 'query=@q.graphql', '-f', 'operationName=A']), {
      help: false,
      variables: {},
      queryFile: 'q.graphql',
      operationName: 'A',
    });
    assert.deepStrictEqual(parseGraphqlArgs(['-h']), { help: true, variables: {} });
    assert.throws(() => parseGraphqlArgs([]), /A query is required/);
    assert.throws(() => parseGraphqlArgs(['-F', 'n=1']), /A query is required/);
    assert.throws(() => parseGraphqlArgs(['{ x }', '-f', 'query={ y }']), /given more than once/);
    assert.throws(() => parseGraphqlArgs(['{ x }', '--query-file', 'q']), /given more than once/);
    // A repeated operation name is rejected like a repeated query, not silently overwritten
    assert.throws(
      () => parseGraphqlArgs(['{ x }', '-f', 'operationName=A', '-f', 'operationName=B']),
      /operationName was given more than once/,
    );
    assert.throws(
      () => parseGraphqlArgs(['{ x }', '-f', 'operationName=A', '--operation-name', 'B']),
      /operation name was given more than once/,
    );
    assert.throws(() => parseGraphqlArgs(['{ x }', '{ y }']), /Unexpected argument '\{ y \}'/);
    assert.throws(() => parseGraphqlArgs(['--query-file', '']), /query file path is empty/);
    assert.throws(() => parseGraphqlArgs(['--bogus']), /Unknown option/);
  });

  await t.test('runQuery posts read-only queries and never sends mutations', async () => {
    const requests = [];
    const octokit = {
      request: async (route, body) => {
        requests.push({ route, body });
        return { data: { data: { viewer: { login: 'me' } } } };
      },
    };
    const data = await runQuery({ octokit, query: '{ viewer { login } }', variables: { query: 'x', url: 'y' } });
    assert.deepStrictEqual(data, { data: { viewer: { login: 'me' } } });
    assert.deepStrictEqual(requests[0], {
      route: 'POST /graphql',
      body: { query: '{ viewer { login } }', variables: { query: 'x', url: 'y' } },
    });

    await runQuery({ octokit, query: 'query A { a } query B { b }', operationName: 'B' });
    assert.strictEqual(requests[1].body.operationName, 'B');
    assert.deepStrictEqual(requests[1].body.variables, {});

    await assert.rejects(() => runQuery({ octokit, query: 'mutation { x }' }), /Only read-only queries/);
    assert.strictEqual(requests.length, 2);
  });

  await t.test('runQuery retries transient failures but not a 404', async () => {
    let calls = 0;
    const octokit = {
      request: async () => {
        calls++;
        if (calls === 1) {
          throw Object.assign(new Error('Service Unavailable'), { status: 503 });
        }
        return { data: { data: { viewer: { login: 'me' } } } };
      },
    };
    const data = await runQuery({ octokit, query: '{ viewer { login } }', retry: NO_WAIT });
    assert.deepStrictEqual(data, { data: { viewer: { login: 'me' } } });
    assert.strictEqual(calls, 2);

    const notFound = Object.assign(new Error('Not Found'), { status: 404 });
    let missing = 0;
    const gone = {
      request: async () => {
        missing++;
        throw notFound;
      },
    };
    await assert.rejects(runQuery({ octokit: gone, query: '{ viewer { login } }', retry: NO_WAIT }), (err) => {
      return err === notFound;
    });
    assert.strictEqual(missing, 1);
  });

  await t.test('describeGraphqlErrors names the missing scope', () => {
    assert.strictEqual(
      describeGraphqlErrors([
        {
          type: 'INSUFFICIENT_SCOPES',
          message:
            "Your token has not been granted the required scopes to execute this query. The 'title' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'repo'] scopes.",
        },
      ]),
      "The gh CLI token lacks a required scope ('read:project') (it has: gist, repo); ask the user to run 'gh auth refresh -s read:project', then retry.",
    );
    assert.match(describeGraphqlErrors([{ type: 'INSUFFICIENT_SCOPES' }]), /gh auth refresh -s <scope>/);
    assert.strictEqual(
      describeGraphqlErrors([{ message: 'Could not resolve' }, { message: 'Could not resolve' }, { message: 'Bad' }]),
      'Could not resolve; Bad',
    );
    assert.strictEqual(describeGraphqlErrors(undefined), 'The GraphQL request failed.');
  });
});

test('readQueryFile applies the repository and .aiexclude policy', async (t) => {
  const os = await import('node:os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gql-policy-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, 'secret'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, '.aiexclude'), 'secret/\n*.key\n');
  fs.writeFileSync(path.join(repo, 'q.graphql'), '{ viewer { login } }');
  fs.writeFileSync(path.join(repo, 'secret', 'q.graphql'), 'hidden');
  fs.writeFileSync(path.join(repo, 'token.key'), 'hidden');
  fs.symlinkSync(path.join(repo, 'secret', 'q.graphql'), path.join(repo, 'link.graphql'));
  fs.writeFileSync(path.join(tmp, 'outside.graphql'), 'outside');
  fs.symlinkSync(path.join(tmp, 'outside.graphql'), path.join(repo, 'out-link.graphql'));

  assert.strictEqual(await readQueryFile('q.graphql', { root: repo, cwd: repo }), '{ viewer { login } }');
  await assert.rejects(readQueryFile('secret/q.graphql', { root: repo, cwd: repo }), /blocked by \.aiexclude/);
  await assert.rejects(readQueryFile('token.key', { root: repo, cwd: repo }), /blocked by \.aiexclude/);
  await assert.rejects(readQueryFile('link.graphql', { root: repo, cwd: repo }), /blocked by \.aiexclude/);
  await assert.rejects(readQueryFile('../outside.graphql', { root: repo, cwd: repo }), /must be inside the repository/);
  await assert.rejects(readQueryFile('out-link.graphql', { root: repo, cwd: repo }), /must be inside the repository/);
  await assert.rejects(readQueryFile('missing.graphql', { root: repo, cwd: repo }), /Cannot read query file/);
  // Outside any repository the error says why, instead of git's raw failure
  await assert.rejects(
    readQueryFile('outside.graphql', { cwd: tmp }),
    /Query file 'outside\.graphql' must be inside a git repository/,
  );
  // The path is matched literally: '*.graphql' must not match the excluded secret/q.graphql
  fs.writeFileSync(path.join(repo, '*.graphql'), 'literal');
  assert.strictEqual(await readQueryFile('*.graphql', { root: repo, cwd: repo }), 'literal');
  // An excluded link name is blocked even when cwd spells the repository through a symlink
  fs.symlinkSync(path.join(repo, 'q.graphql'), path.join(repo, 'alias.key'));
  fs.symlinkSync(repo, path.join(tmp, 'repo-link'));
  await assert.rejects(readQueryFile('alias.key', { root: repo, cwd: repo }), /blocked by \.aiexclude/);
  await assert.rejects(
    readQueryFile('alias.key', { root: repo, cwd: path.join(tmp, 'repo-link') }),
    /blocked by \.aiexclude/,
  );

  fs.rmSync(path.join(repo, '.aiexclude'));
  assert.strictEqual(await readQueryFile('secret/q.graphql', { root: repo, cwd: repo }), 'hidden');
});

test('readQueryFile refuses a FIFO and an oversized file before reading them', async (t) => {
  const os = await import('node:os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gql-kind-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('mkfifo', [path.join(repo, 'pipe.graphql')]);
  let settled = false;
  // Settle into a value right away so an early rejection is never reported as unhandled
  const outcome = readQueryFile('pipe.graphql', { root: repo, cwd: repo }).then(
    (text) => ({ text }),
    (error) => ({ error }),
  );
  outcome.then(() => {
    settled = true;
  });
  // Without the check the read blocks on the FIFO; writing to it then unblocks the read so the
  // assertion below fails instead of hanging the test run.
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (!settled) {
    fs.writeFileSync(path.join(repo, 'pipe.graphql'), '{ viewer { login } }');
  }
  const { error, text } = await outcome;
  assert.strictEqual(text, undefined, 'the FIFO was read');
  assert.match(error.message, /is not a regular file/);

  fs.writeFileSync(path.join(repo, 'big.graphql'), `{ viewer { login } }${' '.repeat(100)}`);
  await assert.rejects(readQueryFile('big.graphql', { root: repo, cwd: repo, maxBytes: 50 }), /more than the 50 bytes/);
  assert.match(await readQueryFile('big.graphql', { root: repo, cwd: repo, maxBytes: 500 }), /viewer/);
});

test('readQueryFile also applies the .aiexclude of an enclosing skill repository', async (t) => {
  const os = await import('node:os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gql-nested-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const outer = path.join(tmp, 'outer');
  const inner = path.join(outer, 'vendor', 'inner');
  const other = path.join(tmp, 'other');
  fs.mkdirSync(inner, { recursive: true });
  fs.mkdirSync(other);
  execFileSync('git', ['init', '-q', outer]);
  execFileSync('git', ['init', '-q', inner]);
  execFileSync('git', ['init', '-q', other]);
  fs.writeFileSync(path.join(outer, '.aiexclude'), 'vendor/\n');
  fs.writeFileSync(path.join(other, '.aiexclude'), '*\n');
  fs.writeFileSync(path.join(inner, 'q.graphql'), 'ghp_secret');

  // Run from the nested repository: its own toplevel has no .aiexclude, the outer one does.
  // git cannot match paths inside a nested repository, so the read fails closed. Depending on
  // the git version, ls-files may instead list the excluded directory itself; both refuse.
  await assert.rejects(
    readQueryFile('q.graphql', { cwd: inner, policyRoots: [outer] }),
    /cannot be checked against the \.aiexclude policy of .*outer|blocked by \.aiexclude/,
  );
  assert.strictEqual(await readQueryFile('q.graphql', { cwd: inner, policyRoots: [] }), 'ghp_secret');
  // A repository that does not contain the file has no say
  assert.strictEqual(await readQueryFile('q.graphql', { cwd: inner, policyRoots: [other] }), 'ghp_secret');

  // By default the extra policy root is the repository holding the skill scripts
  const testsDir = path.dirname(fileURLToPath(import.meta.url));
  const skillRepo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: testsDir, encoding: 'utf8' }).trim();
  assert.strictEqual(await getSkillRepoRoot(), skillRepo);
});

test('getSkillRepoRoot returns undefined when git cannot find a repository', async () => {
  const originalExec = sys.execFileAsync;
  sys.execFileAsync = async () => {
    throw new Error('fatal: not a git repository');
  };
  try {
    assert.strictEqual(await getSkillRepoRoot(), undefined);
  } finally {
    sys.execFileAsync = originalExec;
  }
});

test('readQueryFile still checks the resolved file when its directory cannot be resolved again', async (t) => {
  const os = await import('node:os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gql-dir-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(repo, 'dir'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'secret'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, '.aiexclude'), 'secret/\n');
  fs.writeFileSync(path.join(repo, 'dir', 'q.graphql'), '{ viewer { login } }');
  fs.writeFileSync(path.join(repo, 'secret', 'q.graphql'), 'hidden');
  // The directory resolves once for the file, then fails, as if it was removed in between
  const failing = new Set([path.join(repo, 'dir'), path.join(repo, 'secret')]);
  const originalRealpath = fsp.realpath;
  fsp.realpath = async (p, ...rest) => {
    if (failing.has(p)) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${p}'`), { code: 'ENOENT' });
    }
    return originalRealpath(p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    assert.strictEqual(await readQueryFile('dir/q.graphql', { root: repo, cwd: repo }), '{ viewer { login } }');
    await assert.rejects(readQueryFile('secret/q.graphql', { root: repo, cwd: repo }), /blocked by \.aiexclude/);
  } finally {
    fsp.realpath = originalRealpath;
    syncBuiltinESMExports();
  }
});

test('assertReadOnly can keep query file tokens out of its errors', () => {
  assert.throws(
    () => assertReadOnly('ghp_secret123', { quoteTokens: false }),
    (err) => /Unexpected 'name' at the top level/.test(err.message) && !err.message.includes('ghp_secret123'),
  );
  assert.throws(
    () => assertReadOnly('12345', { quoteTokens: false }),
    (err) => /Unexpected 'number'/.test(err.message) && !err.message.includes('12345'),
  );
  assert.throws(
    () => assertReadOnly('{ a }\n§', { quoteTokens: false }),
    (err) => /Unexpected character at offset 6/.test(err.message) && !err.message.includes('§'),
  );
  assert.throws(() => assertReadOnly('{ a }\n§'), /Unexpected character '§'/);
  // Punctuation carries no secret and stays useful
  assert.throws(() => assertReadOnly('{ a } }', { quoteTokens: false }), /Unexpected '}' at the top level/);
  assert.throws(() => assertReadOnly('ghp_secret123'), /Unexpected 'ghp_secret123'/);
});

test('earlier tests leave no mocks installed', () => {
  assert.strictEqual(sys.execFileAsync.mock, undefined, 'sys.execFileAsync is still mocked');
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
