import test from 'node:test';
import assert from 'node:assert';

test('verify-pr-requirements.mjs tests', async (t) => {
  const { default: verifyPR } = await import('../../verify-pr-requirements.mjs');

  // Standard PR metadata helper
  const createMockContext = (prNumber = 400) => ({
    repo: { owner: 'example-org', repo: 'example-repo' },
    issue: { number: prNumber },
    payload: { pull_request: { number: prNumber } },
  });

  const createMockProcess = (prNumber = 400) => ({
    env: { PR_NUMBER: prNumber.toString() },
  });

  await t.test('Standard PR with human-only approval fails (missing AI review)', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 400,
              draft: false,
              user: { login: 'human-author' },
              head: { sha: 'sha123' },
            },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: {
              check_runs: [
                {
                  name: 'CI Suite',
                  status: 'completed',
                  conclusion: 'success',
                },
              ],
            },
          }),
        },
        repos: {
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: 'write' },
          }),
        },
        issues: {
          listComments: {},
        },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          // Mock commits: all GPG verified
          return [
            {
              sha: 'sha123',
              commit: {
                message: 'feat: clean code',
                verification: { verified: true },
              },
            },
          ];
        }
        // Mock reviews: 1 trusted human approval, 0 AI reviews
        return [
          {
            state: 'APPROVED',
            author_association: 'COLLABORATOR',
            user: { login: 'trusted-human', type: 'User' },
          },
        ];
      },
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                {
                  isResolved: true,
                  comments: {
                    nodes: [{ body: 'looks good', author: { login: 'reviewer' } }],
                  },
                },
              ],
            },
          },
        },
      }),
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(400),
      core,
      process: createMockProcess(400),
    });

    assert.ok(failedReason.includes('requires at least **1 AI review**'));
  });

  await t.test('Standard PR with human and AI approvals succeeds', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 400,
              draft: false,
              user: { login: 'human-author' },
              head: { sha: 'sha123' },
            },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: {
              check_runs: [
                {
                  name: 'CI Suite',
                  status: 'completed',
                  conclusion: 'success',
                },
              ],
            },
          }),
        },
        repos: {
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: 'write' },
          }),
        },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          return [
            {
              sha: 'sha123',
              commit: {
                message: 'feat: clean code',
                verification: { verified: true },
              },
            },
          ];
        }
        // Mock reviews: 1 trusted human approval, 1 Copilot review approval
        return [
          {
            state: 'APPROVED',
            author_association: 'COLLABORATOR',
            user: { login: 'trusted-human', type: 'User' },
          },
          {
            state: 'APPROVED',
            author_association: 'NONE',
            user: { login: 'copilot', type: 'Bot' },
          },
        ];
      },
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [],
            },
          },
        },
      }),
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(400),
      core,
      process: createMockProcess(400),
    });

    assert.strictEqual(failedReason, '');
    assert.ok(coreLogs.includes('PR #400 meets all verification requirements and is ready to merge!'));
  });

  await t.test('Standard PR with human approval and AI review via conversation comment succeeds', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 400,
              draft: false,
              user: { login: 'human-author' },
              head: { sha: 'sha123' },
            },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: {
              check_runs: [
                {
                  name: 'CI Suite',
                  status: 'completed',
                  conclusion: 'success',
                },
              ],
            },
          }),
        },
        repos: {
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: 'write' },
          }),
        },
        issues: {
          listComments: {},
        },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          return [
            {
              sha: 'sha123',
              commit: {
                message: 'feat: clean code',
                verification: { verified: true },
              },
            },
          ];
        }
        if (apiFn === mockGithub.rest.pulls.listReviews) {
          // Return only 1 human approval, no official AI review
          return [
            {
              state: 'APPROVED',
              author_association: 'COLLABORATOR',
              user: { login: 'trusted-human', type: 'User' },
            },
          ];
        }
        if (apiFn === mockGithub.rest.issues.listComments) {
          // Return Copilot pass comment
          return [
            {
              body: 'PR Review completed and generated no new comments.',
              user: { login: 'copilot-reviewer', type: 'Bot' },
            },
          ];
        }
        return [];
      },
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [],
            },
          },
        },
      }),
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(400),
      core,
      process: createMockProcess(400),
    });

    assert.strictEqual(failedReason, '');
    assert.ok(coreLogs.includes('PR #400 meets all verification requirements and is ready to merge!'));
  });

  await t.test('Dependabot PR succeeds with AI-only approval, bypassing human requirement', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 401,
              draft: false,
              user: { login: 'dependabot[bot]' },
              head: { sha: 'sha123' },
            },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: {
              check_runs: [
                {
                  name: 'CI Suite',
                  status: 'completed',
                  conclusion: 'success',
                },
              ],
            },
          }),
        },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          return [
            {
              sha: 'sha123',
              commit: {
                message: 'bump: dependency',
                verification: { verified: true },
              },
            },
          ];
        }
        if (apiFn === mockGithub.rest.pulls.listReviews) {
          // Return 1 AI review approval, 0 human approvals
          return [
            {
              state: 'APPROVED',
              author_association: 'NONE',
              user: { login: 'copilot', type: 'Bot' },
            },
          ];
        }
        return [];
      },
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [],
            },
          },
        },
      }),
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(401),
      core,
      process: createMockProcess(401),
    });

    assert.strictEqual(failedReason, '');
    assert.ok(coreLogs.includes('PR #401 meets all verification requirements and is ready to merge!'));
  });

  await t.test('Dependabot PR fails without AI approval', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 401,
              draft: false,
              user: { login: 'dependabot[bot]' },
              head: { sha: 'sha123' },
            },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: {
              check_runs: [
                {
                  name: 'CI Suite',
                  status: 'completed',
                  conclusion: 'success',
                },
              ],
            },
          }),
        },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          return [
            {
              sha: 'sha123',
              commit: {
                message: 'bump: dependency',
                verification: { verified: true },
              },
            },
          ];
        }
        // Mock reviews: empty
        return [];
      },
      graphql: async () => ({
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [],
            },
          },
        },
      }),
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(401),
      core,
      process: createMockProcess(401),
    });

    assert.ok(failedReason.includes('requires at least **1 AI review**'));
  });

  await t.test('Release-please PR fails auto-merge verification', async () => {
    const coreLogs = [];
    let failedReason = '';
    const core = {
      info: (msg) => coreLogs.push(msg),
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };

    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: {
              number: 402,
              draft: false,
              user: { login: 'release-please[bot]' },
              head: { sha: 'sha123', ref: 'release-please--branches--main' },
            },
          }),
        },
      },
    };

    await verifyPR({
      github: mockGithub,
      context: createMockContext(402),
      core,
      process: createMockProcess(402),
    });

    assert.ok(failedReason.includes('Release-please PRs are strictly exempt'));
  });

  /**
   * Runs verification against a PR that meets every requirement unless overridden.
   * @param {{ checkRuns?: object[], verified?: boolean, threads?: object[], graphql?: Function }} overrides - Deviations from a mergeable PR
   * @returns {Promise<string>} The failure reason ('' when verification passed)
   */
  const verifyWith = async ({
    checkRuns,
    verified = true,
    threads = [],
    graphql = async () => ({ repository: { pullRequest: { reviewThreads: { nodes: threads } } } }),
  } = {}) => {
    let failedReason = '';
    const core = {
      info: () => {},
      warning: () => {},
      setOutput: () => {},
      setFailed: (msg) => {
        failedReason = msg;
      },
    };
    const mockGithub = {
      rest: {
        pulls: {
          get: async () => ({
            data: { number: 500, draft: false, user: { login: 'human-author' }, head: { sha: 'sha500' } },
          }),
          listCommits: () => {},
          listReviews: () => {},
        },
        checks: {
          listForRef: async () => ({
            data: { check_runs: checkRuns || [{ name: 'Lint', status: 'completed', conclusion: 'success' }] },
          }),
        },
        repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: 'write' } }) },
        issues: { listComments: {} },
      },
      paginate: async (apiFn) => {
        if (apiFn === mockGithub.rest.pulls.listCommits) {
          return [{ sha: 'sha5000', commit: { message: 'fix: thing', verification: { verified } } }];
        }
        return [
          { state: 'APPROVED', author_association: 'COLLABORATOR', user: { login: 'trusted-human', type: 'User' } },
          { state: 'COMMENTED', author_association: 'NONE', user: { login: 'copilot', type: 'Bot' } },
        ];
      },
      graphql,
    };
    await verifyPR({ github: mockGithub, context: createMockContext(500), core, process: createMockProcess(500) });
    return failedReason;
  };

  // Runs a PR that meets every other requirement with the given review threads, or with the
  // responses of the given graphql function.
  const verifyWithThreads = (threads, graphql) => verifyWith({ threads, ...(graphql && { graphql }) });

  const copilotThread = (path, line, ...replies) => ({
    isResolved: true,
    path,
    line,
    comments: {
      nodes: [
        { body: 'Possible nil dereference', url: `https://example.test/${path}`, author: { login: 'copilot' } },
        ...replies.map((body) => ({ body, author: { login: 'human-author' } })),
      ],
    },
  });

  await t.test('PR fails when a Copilot thread has no audit verdict', async () => {
    const failedReason = await verifyWithThreads([
      copilotThread('a.go', 12, 'audit: accepted - fixed'),
      copilotThread('b.go', 7, 'Fixed, thanks'),
      copilotThread('c.go', null),
    ]);

    assert.ok(failedReason.includes('**Copilot Audit**'));
    assert.ok(failedReason.includes('2 thread(s) without a verdict'));
    assert.ok(failedReason.includes('  - b.go:7 https://example.test/b.go "Possible nil dereference"'));
    assert.ok(failedReason.includes('  - c.go https://example.test/c.go "Possible nil dereference"'));
    assert.ok(!failedReason.includes('a.go'));
  });

  await t.test('PR fails when only Copilot itself replies with a verdict', async () => {
    const thread = copilotThread('a.go', 1);
    thread.comments.nodes.push({ body: 'audit: rejected', author: { login: 'copilot' } });

    const failedReason = await verifyWithThreads([thread]);

    assert.ok(failedReason.includes('1 thread(s) without a verdict'));
  });

  await t.test('PR succeeds when every Copilot thread has an audit verdict', async () => {
    const failedReason = await verifyWithThreads([
      copilotThread('a.go', 12, 'audit: accepted'),
      copilotThread('b.go', 7, '> **audit: rejected** - covered by TestFoo'),
      copilotThread('c.go', null, 'Looking', 'audit: duplicate'),
      { isResolved: true, comments: { nodes: [{ body: 'nit', author: { login: 'trusted-human' } }] } },
    ]);

    assert.strictEqual(failedReason, '');
  });

  await t.test('PR checks the threads and comments past the first page', async () => {
    // Page 1 has a resolved thread whose verdict is on its second comment page; page 2 has an
    // unresolved thread. Both are only visible with pagination.
    const first = copilotThread('a.go', 1);
    first.id = 'T1';
    first.comments.pageInfo = { hasNextPage: true, endCursor: 'C1' };
    const second = { ...copilotThread('b.go', 2, 'audit: rejected'), isResolved: false };
    const calls = [];
    const graphql = async (query, variables) => {
      calls.push(variables);
      if (variables.id === 'T1') {
        return {
          node: {
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ body: 'audit: accepted', author: { login: 'human-author' } }],
            },
          },
        };
      }
      const page =
        variables.cursor === 'P1'
          ? { nodes: [second] }
          : { pageInfo: { hasNextPage: true, endCursor: 'P1' }, nodes: [first] };
      return { repository: { pullRequest: { reviewThreads: page } } };
    };

    const failedReason = await verifyWithThreads(null, graphql);

    assert.deepStrictEqual(
      calls.map((v) => v.cursor),
      [null, 'P1', 'C1'],
    );
    assert.ok(failedReason.includes('1 unresolved thread(s)'));
    assert.ok(!failedReason.includes('**Copilot Audit**'));
  });

  await t.test('PR treats a missing thread or comment page as empty', async () => {
    const thread = copilotThread('a.go', 1, 'audit: accepted');
    thread.id = 'T1';
    thread.comments.pageInfo = { hasNextPage: true, endCursor: 'C1' };
    const graphql = async (query, variables) =>
      variables.id === 'T1' ? { node: null } : { repository: { pullRequest: { reviewThreads: { nodes: [thread] } } } };

    assert.strictEqual(await verifyWithThreads(null, graphql), '');
    assert.strictEqual(await verifyWithThreads(null, async () => ({ repository: null })), '');
  });

  await t.test('A PR meeting every requirement passes the shared fixture', async () => {
    assert.strictEqual(await verifyWith(), '');
  });

  await t.test('Pending check runs block the merge', async () => {
    const reason = await verifyWith({ checkRuns: [{ name: 'Lint', status: 'in_progress', conclusion: null }] });
    assert.match(reason, /1 check run\(s\) are still in-progress/);
  });

  await t.test('Failed check runs block the merge and are listed', async () => {
    const reason = await verifyWith({ checkRuns: [{ name: 'Lint', status: 'completed', conclusion: 'failure' }] });
    assert.match(reason, /Some CI check runs failed/);
    assert.match(reason, /`Lint` \(failure\)/);
  });

  await t.test('Unsigned commits block the merge', async () => {
    const reason = await verifyWith({ verified: false });
    assert.match(reason, /not signed or verified/);
  });

  await t.test('Unresolved review threads block the merge and are listed', async () => {
    const reason = await verifyWith({
      threads: [{ isResolved: false, comments: { nodes: [{ body: 'please rename', author: { login: 'reviewer' } }] } }],
    });
    assert.match(reason, /1 unresolved thread\(s\)/);
    assert.match(reason, /Thread by @reviewer/);
  });
});
