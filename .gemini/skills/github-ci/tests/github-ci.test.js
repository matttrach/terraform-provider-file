import assert from 'node:assert';
import { Buffer } from 'node:buffer';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  getCurrentBranch,
  getGhCliToken,
  getOctokit,
  getRepoDetails,
  getRepoFromDirectory,
  parseRepoSpec,
  sys,
  wrapGraphqlWithFallback,
  hasPartialData,
  isGraphqlMutation,
} from '../scripts/auth.js';
import {
  DEFAULT_LOG_ROOT,
  defaultOutputPrefix,
  downloadLogs,
  parseDownloadArgs,
  resolveDownloadTarget,
  safeJobFileName,
} from '../scripts/download_logs.js';
import { findFailedRuns, parseRunArgs } from '../scripts/find_failed_runs.js';
import { getFailedLog, parseFailedLogArgs } from '../scripts/get_failed_log.js';
import { listRuns } from '../scripts/list_runs.js';
import { parseSearchArgs, searchLogs } from '../scripts/search_logs.js';
import { summarizeJob } from '../scripts/view_run.js';
import { isFailedJob, parsePositiveInt, parseRunId, scriptPath, viewRunHint } from '../scripts/utils.js';

/** withRetry options that skip the backoff waits. */
const NO_WAIT = { sleep: async () => {} };

/**
 * Mocks obj[name] for test context t, restoring any existing mock first. Node restores
 * repeated mocks of one method in creation order, so stacking them would leave an earlier
 * mock installed after the test ends and leak it into later tests.
 */
function mockMethod(t, obj, name, ...rest) {
  obj[name]?.mock?.restore();
  return t.mock.method(obj, name, ...rest);
}

test('github-ci skill - getRepoDetails unit tests', async (t) => {
  await t.test('resolves owner and repo from GH_REPO env variable', async () => {
    const originalGhRepo = process.env.GH_REPO;
    try {
      process.env.GH_REPO = 'ci-org/ci-repo';
      const details = await getRepoDetails();
      assert.deepStrictEqual(details, { owner: 'ci-org', repo: 'ci-repo' });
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
      process.env.GITHUB_REPOSITORY = 'ci-upstream/ci-repo';
      const details = await getRepoDetails();
      assert.deepStrictEqual(details, { owner: 'ci-upstream', repo: 'ci-repo' });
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

  await t.test('resolves owner and repo from git remote fallback', async () => {
    const originalGhRepo = process.env.GH_REPO;
    const originalGithubRepo = process.env.GITHUB_REPOSITORY;
    try {
      delete process.env.GH_REPO;
      delete process.env.GITHUB_REPOSITORY;

      mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
        if (cmd === 'git' && args.includes('upstream')) {
          return { stdout: 'git@github.com:remote-owner/remote-repo.git\n' };
        }
        throw new Error('Not found');
      });

      const details = await getRepoDetails();
      assert.deepStrictEqual(details, { owner: 'remote-owner', repo: 'remote-repo' });
    } finally {
      if (originalGhRepo !== undefined) {
        process.env.GH_REPO = originalGhRepo;
      }
      if (originalGithubRepo !== undefined) {
        process.env.GITHUB_REPOSITORY = originalGithubRepo;
      }
    }
  });

  /**
   * Runs fn with GH_REPO and GITHUB_REPOSITORY unset and git mocked by the given remote/toplevel map.
   * @param {import('node:test').TestContext} tc
   * @param {{remotes?: Record<string, string>, toplevel?: string}} git
   * @param {() => Promise<void>} fn
   */
  async function withGitMock(tc, { remotes = {}, toplevel = '/tmp/not-a-go-path' }, fn) {
    const saved = { GH_REPO: process.env.GH_REPO, GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY };
    delete process.env.GH_REPO;
    delete process.env.GITHUB_REPOSITORY;
    mockMethod(tc, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args[0] === 'remote' && args[1] === 'get-url' && remotes[args[2]]) {
        return { stdout: `${remotes[args[2]]}\n` };
      }
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return { stdout: `${toplevel}\n` };
      }
      throw new Error('Not found');
    });
    try {
      await fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  }

  await t.test('prefers the Go directory path over origin when upstream is missing', async (tc) => {
    // rancher2 layout: origin is the personal fork and there is no upstream remote.
    await withGitMock(
      tc,
      {
        remotes: { origin: 'git@github.com:fork-owner/terraform-provider-rancher2.git' },
        toplevel: '/home/u/go/src/github.com/rancher/terraform-provider-rancher2',
      },
      async () => {
        assert.deepStrictEqual(await getRepoDetails(), { owner: 'rancher', repo: 'terraform-provider-rancher2' });
      },
    );
  });

  await t.test('prefers upstream over the Go directory path', async (tc) => {
    await withGitMock(
      tc,
      {
        remotes: { upstream: 'https://github.com/up-owner/up-repo.git' },
        toplevel: '/home/u/go/src/github.com/dir-owner/dir-repo',
      },
      async () => {
        assert.deepStrictEqual(await getRepoDetails(), { owner: 'up-owner', repo: 'up-repo' });
      },
    );
  });

  await t.test('falls back to origin when upstream and the Go directory path fail', async (tc) => {
    await withGitMock(tc, { remotes: { origin: 'git@github.com:fork-owner/fork-repo.git' } }, async () => {
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'fork-owner', repo: 'fork-repo' });
    });
  });

  await t.test('does not consult a remote named rancher', async (tc) => {
    await withGitMock(
      tc,
      { remotes: { rancher: 'git@github.com:rancher/x.git', origin: 'git@github.com:fork/x.git' } },
      async () => {
        assert.deepStrictEqual(await getRepoDetails(), { owner: 'fork', repo: 'x' });
      },
    );
  });

  await t.test('keeps dotted repository names from remotes and GH_REPO', async (tc) => {
    await withGitMock(tc, { remotes: { upstream: 'git@github.com:owner/foo.js.git' } }, async () => {
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'owner', repo: 'foo.js' });
    });
    await withGitMock(tc, { remotes: { upstream: 'https://github.com/owner/foo.js' } }, async () => {
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'owner', repo: 'foo.js' });
    });
    assert.deepStrictEqual(parseRepoSpec('owner/foo.js.git'), { owner: 'owner', repo: 'foo.js' });
    assert.strictEqual(parseRepoSpec('owner'), null);
    assert.strictEqual(parseRepoSpec('a/b/c'), null);
  });

  await t.test('getRepoFromDirectory parses the Go path and returns null otherwise', async (tc) => {
    await withGitMock(tc, { toplevel: '/x/go/src/github.com/o/r.git' }, async () => {
      assert.deepStrictEqual(await getRepoFromDirectory(), { owner: 'o', repo: 'r' });
    });
    await withGitMock(tc, { toplevel: '/x/src/gitlab.com/o/r' }, async () => {
      assert.strictEqual(await getRepoFromDirectory(), null);
    });
  });
});

test('github-ci skill - getCurrentBranch and getGhCliToken unit tests', async (t) => {
  await t.test('getCurrentBranch resolves current branch from git', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'git' && args.includes('--show-current')) {
        return { stdout: 'feature/ci-fix\n' };
      }
      return { stdout: '' };
    });

    const branch = await getCurrentBranch();
    assert.strictEqual(branch, 'feature/ci-fix');
  });

  await t.test('getCurrentBranch returns empty string on git failure', async () => {
    mockMethod(t, sys, 'execFileAsync', async () => {
      throw new Error('git error');
    });

    const branch = await getCurrentBranch();
    assert.strictEqual(branch, '');
  });

  await t.test('getGhCliToken extracts token from gh auth token', async () => {
    mockMethod(t, sys, 'execFileAsync', async (cmd, args) => {
      if (cmd === 'gh' && args.includes('token')) {
        return { stdout: 'gho_secret123\n' };
      }
      return { stdout: '' };
    });

    const token = await getGhCliToken();
    assert.strictEqual(token, 'gho_secret123');
  });

  await t.test('getGhCliToken returns empty string on failure', async () => {
    mockMethod(t, sys, 'execFileAsync', async () => {
      throw new Error('gh not installed');
    });

    const token = await getGhCliToken();
    assert.strictEqual(token, '');
  });
});

test('github-ci skill - listRuns unit tests', async (t) => {
  await t.test('calls octokit.rest.actions.listWorkflowRunsForRepo with options', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: async (params) => {
            captured = params;
            return {
              data: {
                workflow_runs: [
                  { id: 101, name: 'CI', status: 'completed', conclusion: 'success', head_branch: 'main' },
                ],
              },
            };
          },
        },
      },
    };

    const runs = await listRuns({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      branch: 'feature/test',
      limit: 5,
      status: 'failure',
    });

    assert.strictEqual(runs.length, 1);
    assert.strictEqual(runs[0].id, 101);
    assert.deepStrictEqual(captured, {
      owner: 'rancher',
      repo: 'terraform-provider-file',
      branch: 'feature/test',
      per_page: 5,
      status: 'failure',
    });
  });

  await t.test('matches startup_failure client-side instead of sending it to the API', async () => {
    const calls = [];
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i,
      conclusion: i % 50 === 0 ? 'startup_failure' : 'success',
    }));
    const page2 = [
      { id: 200, conclusion: 'startup_failure' },
      { id: 201, conclusion: 'failure' },
    ];
    const mockOctokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: async (params) => {
            calls.push(params);
            return { data: { workflow_runs: params.page === 1 ? page1 : page2 } };
          },
        },
      },
    };

    const runs = await listRuns({
      octokit: mockOctokit,
      owner: 'o',
      repo: 'r',
      branch: 'main',
      limit: 3,
      status: 'startup_failure',
    });
    assert.deepStrictEqual(
      runs.map((r) => r.id),
      [0, 50, 200],
    );
    assert.deepStrictEqual(calls, [
      { owner: 'o', repo: 'r', status: 'completed', per_page: 100, page: 1, branch: 'main' },
      { owner: 'o', repo: 'r', status: 'completed', per_page: 100, page: 2, branch: 'main' },
    ]);
  });
});

test('github-ci skill - getFailedLog unit tests', async (t) => {
  await t.test('isolates failed jobs and extracts failure lines', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 200, name: 'Integration', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [
                { id: 301, name: 'Lint', conclusion: 'success' },
                { id: 302, name: 'Test', conclusion: 'failure' },
              ],
            },
          }),
          downloadJobLogsForWorkflowRun: async ({ job_id }) => {
            if (job_id === 302) {
              return {
                data: 'Setting up Go\nRunning tests\nError: TestLocalDirectory failed with exit status 1\nDone',
              };
            }
            return { data: 'All good' };
          },
        },
      },
    };

    const { run, failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 200,
    });

    assert.strictEqual(run.id, 200);
    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].job.name, 'Test');
    assert.strictEqual(failedJobs[0].errorLines.length, 1);
    assert.match(failedJobs[0].errorLines[0], /Error: TestLocalDirectory failed with exit status 1/);
  });

  await t.test('uses octokit.paginate to retrieve all jobs across pages', async () => {
    let paginateCalled = false;
    const mockOctokit = {
      paginate: async (method, params) => {
        paginateCalled = true;
        assert.strictEqual(params.run_id, 201);
        assert.strictEqual(params.per_page, 100);
        return [
          { id: 401, name: 'Job 1', conclusion: 'success' },
          { id: 402, name: 'Job 2', conclusion: 'failure' },
        ];
      },
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 201, name: 'Paginated Run', status: 'completed', conclusion: 'failure' },
          }),
          downloadJobLogsForWorkflowRun: async () => ({ data: 'Error: Job failed' }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 201,
    });

    assert.strictEqual(paginateCalled, true);
    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].job.id, 402);
  });

  await t.test('preserves job.steps containing failed steps in failedJobs output', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 202, name: 'Step Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [
                {
                  id: 403,
                  name: 'Build and Test',
                  conclusion: 'failure',
                  steps: [
                    { number: 1, name: 'Setup', status: 'completed', conclusion: 'success' },
                    { number: 2, name: 'Run test suite', status: 'completed', conclusion: 'failure' },
                  ],
                },
              ],
            },
          }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: 'Error: test suite failed with status 1',
          }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 202,
    });

    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].job.steps.length, 2);
    const failedStep = failedJobs[0].job.steps.find((s) => s.conclusion === 'failure');
    assert.strictEqual(failedStep.name, 'Run test suite');
    assert.strictEqual(failedStep.number, 2);
  });

  await t.test('preserves multiple failed steps across failure, timed_out, and startup_failure', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 203, name: 'Multi Step Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [
                {
                  id: 404,
                  name: 'Multi-fail Job',
                  conclusion: 'failure',
                  steps: [
                    { number: 1, name: 'Setup', status: 'completed', conclusion: 'success' },
                    { number: 2, name: 'Lint', status: 'completed', conclusion: 'failure' },
                    { number: 3, name: 'Test', status: 'completed', conclusion: 'timed_out' },
                  ],
                },
              ],
            },
          }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: 'Error: lint failed\nError: test timed out',
          }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 203,
    });

    assert.strictEqual(failedJobs.length, 1);
    const failedSteps = failedJobs[0].job.steps.filter(
      (s) => s.conclusion === 'failure' || s.conclusion === 'timed_out' || s.conclusion === 'startup_failure',
    );
    assert.strictEqual(failedSteps.length, 2);
    assert.strictEqual(failedSteps[0].name, 'Lint');
    assert.strictEqual(failedSteps[1].name, 'Test');
  });

  await t.test('captures compilation and runner failures matching expanded regex', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 204, name: 'Compile Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [{ id: 405, name: 'Build', conclusion: 'failure' }],
            },
          }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: 'Compiling module\n./main.go:15:2: undefined: nonExistentFunc\n./main.go:20:5: cannot find package\n##[error]Process completed with exit code 2\n',
          }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 204,
    });

    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].errorLines.length, 3);
    assert.match(failedJobs[0].errorLines[0], /undefined: nonExistentFunc/);
    assert.match(failedJobs[0].errorLines[1], /cannot find package/);
    assert.match(failedJobs[0].errorLines[2], /##\[error\]Process completed/);
  });

  await t.test('captures tailLines fallback when no explicit regex lines match', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 205, name: 'Implicit Failure Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [{ id: 406, name: 'Custom Tool', conclusion: 'failure' }],
            },
          }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: 'Step A completed\nStep B starting\nAbnormal termination\n',
          }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 205,
    });

    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].errorLines.length, 0);
    assert.ok(failedJobs[0].tailLines.length >= 2);
    assert.strictEqual(failedJobs[0].tailLines[failedJobs[0].tailLines.length - 1], 'Abnormal termination');
  });

  await t.test('strips ANSI escape sequences and captures colorized error lines', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 206, name: 'Ansi Color Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [{ id: 407, name: 'Compile', conclusion: 'failure' }],
            },
          }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: '\x1b[31;1merror: unhandled exception\x1b[0m\n\x1b[0;31m./pkg/mod.go:42:1: fatal: failed to parse\x1b[0m\n',
          }),
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 206,
    });

    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].errorLines.length, 2);
    assert.strictEqual(failedJobs[0].errorLines[0], 'error: unhandled exception');
    assert.strictEqual(failedJobs[0].errorLines[1], './pkg/mod.go:42:1: fatal: failed to parse');
  });

  await t.test('parseFailedLogArgs parses run IDs, branches, and flags', () => {
    assert.deepStrictEqual(parseFailedLogArgs([]), { runId: null, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['12345']), { runId: 12345, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['#67890']), { runId: 67890, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['-r', '9999']), { runId: 9999, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['--run=8888']), { runId: 8888, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['-b', 'feature/test']), { runId: null, targetBranch: 'feature/test' });
    assert.deepStrictEqual(parseFailedLogArgs(['--branch=main']), { runId: null, targetBranch: 'main' });
    assert.deepStrictEqual(parseFailedLogArgs(['main']), { runId: null, targetBranch: 'main' });
    assert.deepStrictEqual(parseFailedLogArgs(['current', '12345']), { runId: 12345, targetBranch: undefined });
  });
});

test('github-ci skill - downloadLogs unit tests', async (t) => {
  await t.test('uses octokit.paginate and downloads logs for all jobs', async () => {
    let paginateCalled = false;
    const mockOctokit = {
      paginate: async () => {
        paginateCalled = true;
        return [
          { id: 501, name: 'Job A' },
          { id: 502, name: 'Job B' },
        ];
      },
      rest: {
        actions: {
          downloadJobLogsForWorkflowRun: async () => ({ data: 'Sample log content' }),
        },
      },
    };

    const tempDir = path.join('/tmp', `test-ci-logs-${Date.now()}`);
    try {
      const result = await downloadLogs({
        octokit: mockOctokit,
        owner: 'rancher',
        repo: 'terraform-provider-file',
        runId: 999,
        outputDir: tempDir,
      });

      assert.strictEqual(paginateCalled, true);
      assert.strictEqual(result.jobsCount, 2);
    } finally {
      await (await import('node:fs/promises')).rm(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('filters to failed jobs only when failedOnly is true', async () => {
    const mockOctokit = {
      paginate: async () => [
        { id: 501, name: 'Job A - Success', conclusion: 'success' },
        { id: 502, name: 'Job B - Failure', conclusion: 'failure' },
        { id: 503, name: 'Job C - Timeout', conclusion: 'timed_out' },
      ],
      rest: {
        actions: {
          downloadJobLogsForWorkflowRun: async () => ({ data: 'Failure log content' }),
        },
      },
    };

    const tempDir = path.join('/tmp', `test-ci-logs-failed-${Date.now()}`);
    try {
      const result = await downloadLogs({
        octokit: mockOctokit,
        owner: 'rancher',
        repo: 'terraform-provider-file',
        runId: 1000,
        outputDir: tempDir,
        failedOnly: true,
      });

      assert.strictEqual(result.jobsCount, 2);
    } finally {
      await (await import('node:fs/promises')).rm(tempDir, { recursive: true, force: true });
    }
  });
});

test('github-ci skill - searchLogs unit tests', async (t) => {
  await t.test('searches directory and matches patterns', async () => {
    // Search the .gemini directory for 'name:'
    const results = await searchLogs({
      logsDir: '.gemini/skills/github-ci',
      pattern: /name:\s*github-ci/,
    });

    assert.ok(results.length >= 1);
    assert.match(results[0].text, /name:\s*github-ci/);
  });

  await t.test('handles invalid/unescaped regex string without throwing SyntaxError', async () => {
    const brokenPattern = ['invalid', '_', 'syntax', '('].join('');
    const results = await searchLogs({
      logsDir: '.gemini/skills/github-ci',
      pattern: brokenPattern,
    });
    assert.deepStrictEqual(results, []);
  });

  await t.test('matches lines with ANSI escape sequences and cleans output text', async () => {
    const tempDir = path.join('/tmp', `test-search-ansi-${Date.now()}`);
    const fsMod = await import('node:fs/promises');
    await fsMod.mkdir(tempDir, { recursive: true });
    try {
      await fsMod.writeFile(path.join(tempDir, 'sample.log'), '\x1b[31merror: something went wrong\x1b[0m\n', 'utf8');
      const results = await searchLogs({
        logsDir: tempDir,
        pattern: 'error: something went wrong',
      });
      assert.strictEqual(results.length, 1);
      assert.strictEqual(results[0].text, 'error: something went wrong');
    } finally {
      await fsMod.rm(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('stops searching and limits results when limit is specified', async () => {
    const tempDir = path.join('/tmp', `test-search-limit-${Date.now()}`);
    const fsMod = await import('node:fs/promises');
    await fsMod.mkdir(tempDir, { recursive: true });
    try {
      await fsMod.writeFile(
        path.join(tempDir, 'many.log'),
        'error: 1\nerror: 2\nerror: 3\nerror: 4\nerror: 5\n',
        'utf8',
      );
      const results = await searchLogs({
        logsDir: tempDir,
        pattern: 'error',
        limit: 2,
      });
      assert.strictEqual(results.length, 2);
    } finally {
      await fsMod.rm(tempDir, { recursive: true, force: true });
    }
  });
});

test('github-ci skill - findFailedRuns unit tests', async (t) => {
  await t.test(
    'queries completed runs and filters by failure, timed_out, and startup_failure conclusions',
    async () => {
      let captured = null;
      const mockOctokit = {
        rest: {
          actions: {
            listWorkflowRunsForRepo: async (params) => {
              captured = params;
              return {
                data: {
                  workflow_runs: [
                    { id: 1, name: 'Run 1', status: 'completed', conclusion: 'success' },
                    { id: 2, name: 'Run 2', status: 'completed', conclusion: 'failure' },
                    { id: 3, name: 'Run 3', status: 'completed', conclusion: 'timed_out' },
                    { id: 4, name: 'Run 4', status: 'completed', conclusion: 'startup_failure' },
                    { id: 5, name: 'Run 5', status: 'completed', conclusion: 'cancelled' },
                  ],
                },
              };
            },
          },
        },
      };

      const failed = await findFailedRuns({
        octokit: mockOctokit,
        owner: 'testowner',
        repo: 'testrepo',
        branch: 'main',
        limit: 10,
      });

      assert.strictEqual(failed.length, 3);
      assert.strictEqual(failed[0].id, 2);
      assert.strictEqual(failed[1].id, 3);
      assert.strictEqual(failed[2].id, 4);
      assert.strictEqual(captured.status, 'completed');
      assert.strictEqual(captured.branch, 'main');
    },
  );

  await t.test('supports custom status filter in findFailedRuns', async () => {
    let captured = null;
    const mockOctokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: async (params) => {
            captured = params;
            return {
              data: {
                workflow_runs: [
                  { id: 1, name: 'Run 1', status: 'completed', conclusion: 'success' },
                  { id: 5, name: 'Run 5', status: 'completed', conclusion: 'cancelled' },
                ],
              },
            };
          },
        },
      },
    };

    const cancelled = await findFailedRuns({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      status: 'cancelled',
    });

    assert.strictEqual(cancelled.length, 1);
    assert.strictEqual(cancelled[0].id, 5);
    assert.strictEqual(captured.status, 'completed');

    await findFailedRuns({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      status: 'in_progress',
    });
    assert.strictEqual(captured.status, 'in_progress');
  });

  await t.test('stops paginating at maximum 15 pages to protect rate limits', async () => {
    let pagesQueried = 0;
    const mockOctokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: async (params) => {
            pagesQueried++;
            return {
              data: {
                workflow_runs: new Array(params.per_page).fill(null).map((_, i) => ({
                  id: pagesQueried * 100 + i,
                  name: 'Run',
                  status: 'completed',
                  conclusion: 'success',
                })),
              },
            };
          },
        },
      },
    };

    const failed = await findFailedRuns({
      octokit: mockOctokit,
      owner: 'testowner',
      repo: 'testrepo',
      limit: 10,
    });

    assert.strictEqual(failed.length, 0);
    assert.strictEqual(pagesQueried, 15);
  });
});

test('github-ci skill - timed_out jobs and stateless searchLogs', async (t) => {
  await t.test('getFailedLog captures timed_out jobs and decodes Buffer data', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({
            data: { id: 700, name: 'Timeout Run', status: 'completed', conclusion: 'failure' },
          }),
          listJobsForWorkflowRun: async () => ({
            data: {
              jobs: [
                { id: 801, name: 'Build', conclusion: 'timed_out' },
                { id: 802, name: 'Lint', conclusion: 'startup_failure' },
              ],
            },
          }),
          downloadJobLogsForWorkflowRun: async ({ job_id }) => {
            if (job_id === 801) {
              return { data: Buffer.from('Job execution timed out after 360m\nError: timed out') };
            }
            return { data: 'Fatal: container failed to initialize' };
          },
        },
      },
    };

    const { failedJobs } = await getFailedLog({
      octokit: mockOctokit,
      owner: 'rancher',
      repo: 'terraform-provider-file',
      runId: 700,
    });

    assert.strictEqual(failedJobs.length, 2);
    assert.strictEqual(failedJobs[0].job.name, 'Build');
    assert.ok(failedJobs[0].errorLines.some((l) => l.includes('timed out')));
    assert.strictEqual(failedJobs[1].job.name, 'Lint');
    assert.ok(failedJobs[1].errorLines.some((l) => l.includes('Fatal: container failed')));
  });

  await t.test('searchLogs parses string /pattern/flags format', async () => {
    const results = await searchLogs({
      logsDir: '.gemini/skills/github-ci',
      pattern: '/name:\\s*github-ci/i',
    });

    assert.ok(results.length >= 1);
    assert.match(results[0].text, /name:\s*github-ci/i);
  });
});

test('github-ci skill - parseRunArgs and parseDownloadArgs CLI parsing unit tests', async (t) => {
  await t.test('parseRunArgs handles defaults and various flag formats', () => {
    assert.deepStrictEqual(parseRunArgs([]), { branchTarget: 'current', limit: 10, status: undefined });
    // An empty repository must not silently fall back to the workspace repository
    assert.throws(() => parseRunArgs(['-R', '']), /Missing value for -R/);
    // A malformed repository is rejected while parsing, before any git or API call
    assert.throws(() => parseRunArgs(['-R', 'badvalue']), /Invalid --repo 'badvalue' \(expected 'owner\/repo'\)/);
    assert.throws(() => parseRunArgs(['--repo=a/b/c']), /Invalid --repo 'a\/b\/c'/);
    assert.strictEqual(parseRunArgs(['-R', 'o/r']).repo, 'o/r');
    assert.throws(() => parseRunArgs(['--repo=']), /Missing value for --repo/);
    assert.throws(() => parseRunArgs(['-w', '']), /Missing value for -w/);
    assert.deepStrictEqual(parseRunArgs(['20']), { branchTarget: 'current', limit: 20, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['-n', '25']), { branchTarget: 'current', limit: 25, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['--limit', '15']), { branchTarget: 'current', limit: 15, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['-n=30']), { branchTarget: 'current', limit: 30, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['--limit=50']), { branchTarget: 'current', limit: 50, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['main']), { branchTarget: 'main', limit: 10, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['main', '5']), { branchTarget: 'main', limit: 5, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['main', '-n', '5']), { branchTarget: 'main', limit: 5, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['all', '-n', '100']), { branchTarget: 'all', limit: 100, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['current', '50']), { branchTarget: 'current', limit: 50, status: undefined });
    assert.deepStrictEqual(parseRunArgs(['-b', 'feature-ci', '-s', 'in_progress']), {
      branchTarget: 'feature-ci',
      limit: 10,
      status: 'in_progress',
    });
    assert.deepStrictEqual(parseRunArgs(['--branch=main', '--status=completed']), {
      branchTarget: 'main',
      limit: 10,
      status: 'completed',
    });
  });

  await t.test('parseDownloadArgs handles run IDs, directories, and flags', () => {
    assert.deepStrictEqual(parseDownloadArgs([]), { runId: null, outputDir: null, failedOnly: false });
    assert.deepStrictEqual(parseDownloadArgs(['12345']), {
      runId: 12345,
      outputDir: null,
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['#12345']), {
      runId: 12345,
      outputDir: null,
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['12345', '/custom/path']), {
      runId: 12345,
      outputDir: '/custom/path',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['12345', 'logs']), {
      runId: 12345,
      outputDir: 'logs',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['current', '/custom/path']), {
      runId: null,
      outputDir: '/custom/path',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['/custom/path']), {
      runId: null,
      outputDir: '/custom/path',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['-o', '/custom/path', '12345']), {
      runId: 12345,
      outputDir: '/custom/path',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['--output=/custom/path']), {
      runId: null,
      outputDir: '/custom/path',
      failedOnly: false,
    });
    assert.deepStrictEqual(parseDownloadArgs(['12345', '--failed-only']), {
      runId: 12345,
      outputDir: null,
      failedOnly: true,
    });
    assert.deepStrictEqual(parseDownloadArgs(['12345', '-f']), {
      runId: 12345,
      outputDir: null,
      failedOnly: true,
    });
  });

  await t.test('parseSearchArgs extracts logsDir, pattern, and limit', () => {
    assert.deepStrictEqual(parseSearchArgs([]), { logsDir: undefined, pattern: undefined, limit: 100 });
    assert.deepStrictEqual(parseSearchArgs(['/tmp/logs']), { logsDir: '/tmp/logs', pattern: undefined, limit: 100 });
    assert.deepStrictEqual(parseSearchArgs(['/tmp/logs', 'fatal']), {
      logsDir: '/tmp/logs',
      pattern: 'fatal',
      limit: 100,
    });
    assert.deepStrictEqual(parseSearchArgs(['-n', '25', '/tmp/logs', 'fatal']), {
      logsDir: '/tmp/logs',
      pattern: 'fatal',
      limit: 25,
    });
    assert.deepStrictEqual(parseSearchArgs(['--limit=50', '/tmp/logs']), {
      logsDir: '/tmp/logs',
      pattern: undefined,
      limit: 50,
    });
  });

  await t.test('parseSearchArgs treats -h after -- as a pattern, not a help request', () => {
    assert.strictEqual(parseSearchArgs(['-h']).help, true);
    assert.strictEqual(parseSearchArgs(['/tmp/logs', '--help']).help, true);
    assert.deepStrictEqual(parseSearchArgs(['--', '/tmp/logs', '-h']), {
      logsDir: '/tmp/logs',
      pattern: '-h',
      limit: 100,
    });
  });
});

test('github-ci skill - restored failure-handling regressions', async (t) => {
  const fsp = await import('node:fs/promises');
  const os = await import('node:os');
  const authError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

  await t.test('isFailedJob covers failure, timed_out, startup_failure, cancelled, and in_progress', () => {
    for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'cancelled']) {
      assert.strictEqual(isFailedJob({ conclusion, status: 'completed' }), true, conclusion);
    }
    assert.strictEqual(isFailedJob({ conclusion: null, status: 'in_progress' }), true);
    assert.strictEqual(isFailedJob({ conclusion: 'success', status: 'completed' }), false);
    assert.strictEqual(isFailedJob({ conclusion: 'skipped', status: 'completed' }), false);
    assert.strictEqual(isFailedJob({ conclusion: null, status: 'queued' }), false);
  });

  await t.test('downloadLogs --failed-only saves cancelled and in-progress jobs', async () => {
    const mockOctokit = {
      paginate: async () => [
        { id: 1, name: 'ok', conclusion: 'success', status: 'completed' },
        { id: 2, name: 'fail', conclusion: 'failure', status: 'completed' },
        { id: 3, name: 'cancel', conclusion: 'cancelled', status: 'completed' },
        { id: 4, name: 'running', conclusion: null, status: 'in_progress' },
        { id: 5, name: 'timeout', conclusion: 'timed_out', status: 'completed' },
        { id: 6, name: 'startup', conclusion: 'startup_failure', status: 'completed' },
      ],
      rest: { actions: { downloadJobLogsForWorkflowRun: async () => ({ data: 'log' }) } },
    };
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-failed-only-'));
    try {
      const result = await downloadLogs({
        octokit: mockOctokit,
        owner: 'o',
        repo: 'r',
        runId: 1,
        outputDir: tempDir,
        failedOnly: true,
      });
      assert.strictEqual(result.jobsCount, 5);
      const files = (await fsp.readdir(tempDir)).sort();
      assert.ok(files.some((f) => f.startsWith('job-3-')));
      assert.ok(files.some((f) => f.startsWith('job-4-')));
      assert.ok(!files.some((f) => f.startsWith('job-1-')));
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('downloadLogs falls back to job_<id> when job.name is null, missing, or empty', async () => {
    const mockOctokit = {
      paginate: async () => [{ id: 11, name: null }, { id: 12 }, { id: 13, name: '  ' }],
      rest: { actions: { downloadJobLogsForWorkflowRun: async () => ({ data: 'log' }) } },
    };
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-null-name-'));
    try {
      const result = await downloadLogs({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1, outputDir: tempDir });
      assert.strictEqual(result.jobsCount, 3);
      const files = (await fsp.readdir(tempDir)).sort();
      assert.deepStrictEqual(files, ['job-11-job_11.log', 'job-12-job_12.log', 'job-13-job_13.log']);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true });
    }
    assert.strictEqual(safeJobFileName({ id: 7, name: 'Build / test (1.22)' }), 'Build___test__1.22_');
  });

  for (const status of [401, 403]) {
    await t.test(`downloadLogs rethrows ${status} auth errors instead of reporting success`, async () => {
      const mockOctokit = {
        paginate: async () => [{ id: 21, name: 'job', conclusion: 'failure' }],
        rest: {
          actions: {
            downloadJobLogsForWorkflowRun: async () => {
              throw authError(status);
            },
          },
        },
      };
      const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-auth-'));
      try {
        await assert.rejects(
          downloadLogs({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1, outputDir: tempDir }),
          (err) => err.status === status && /job 21/.test(err.message),
        );
      } finally {
        await fsp.rm(tempDir, { recursive: true, force: true });
      }
    });

    await t.test(`getFailedLog rethrows ${status} auth errors`, async () => {
      const mockOctokit = {
        rest: {
          actions: {
            getWorkflowRun: async () => ({ data: { id: 1 } }),
            listJobsForWorkflowRun: async () => ({ data: { jobs: [{ id: 31, name: 'j', conclusion: 'failure' }] } }),
            downloadJobLogsForWorkflowRun: async () => {
              throw authError(status);
            },
          },
        },
      };
      await assert.rejects(
        getFailedLog({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1 }),
        (err) => err.status === status,
      );
    });
  }

  await t.test('downloadLogs and getFailedLog skip logs that are not yet available (404/410)', async () => {
    let call = 0;
    const mockOctokit = {
      paginate: async () => [
        { id: 41, name: 'gone', conclusion: 'cancelled' },
        { id: 42, name: 'pending', conclusion: null, status: 'in_progress' },
        { id: 43, name: 'ok', conclusion: 'failure' },
      ],
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: { id: 1 } }),
          downloadJobLogsForWorkflowRun: async ({ job_id }) => {
            call++;
            if (job_id === 41) {
              throw authError(410);
            }
            if (job_id === 42) {
              throw authError(404);
            }
            return { data: 'Error: boom' };
          },
        },
      },
    };
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-unavailable-'));
    try {
      const result = await downloadLogs({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1, outputDir: tempDir });
      assert.strictEqual(result.jobsCount, 1);
      assert.deepStrictEqual(result.skippedJobIds, [41, 42]);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true });
    }
    const { failedJobs } = await getFailedLog({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1 });
    assert.deepStrictEqual(
      failedJobs.map((f) => f.job.id),
      [41, 42, 43],
    );
    assert.strictEqual(failedJobs[2].errorLines.length, 1);
    assert.ok(call >= 6);
  });

  await t.test('downloadLogs removes the temp directory it created when no log was saved', async (tc) => {
    const noLogs = {
      paginate: async () => [{ id: 41, name: 'gone', conclusion: 'failure' }],
      rest: {
        actions: {
          downloadJobLogsForWorkflowRun: async () => {
            throw authError(410);
          },
        },
      },
    };
    const fsDefault = fsp.default;
    const realMkdtemp = fsDefault.mkdtemp;
    const madeDirs = [];
    tc.mock.method(fsDefault, 'mkdtemp', async (...args) => {
      const dir = await realMkdtemp(...args);
      madeDirs.push(dir);
      return dir;
    });
    let result;
    try {
      result = await downloadLogs({ octokit: noLogs, owner: 'o', repo: 'r', runId: 1 });
    } finally {
      tc.mock.restoreAll();
    }
    assert.deepStrictEqual(result, { outputDir: null, jobsCount: 0, skippedJobIds: [41] });
    assert.strictEqual(madeDirs.length, 1);
    await assert.rejects(fsp.access(madeDirs[0]), { code: 'ENOENT' });

    // A caller-supplied directory is kept even when it stays empty
    const own = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-own-empty-'));
    try {
      const kept = await downloadLogs({ octokit: noLogs, owner: 'o', repo: 'r', runId: 1, outputDir: own });
      assert.strictEqual(kept.outputDir, own);
      await fsp.access(own);
    } finally {
      await fsp.rm(own, { recursive: true, force: true });
    }
  });

  await t.test('getFailedLog includes cancelled jobs', async () => {
    const mockOctokit = {
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: { id: 1 } }),
          listJobsForWorkflowRun: async () => ({
            data: { jobs: [{ id: 51, name: 'matrix-b', conclusion: 'cancelled', status: 'completed' }] },
          }),
          downloadJobLogsForWorkflowRun: async () => ({ data: 'Error: The operation was canceled.' }),
        },
      },
    };
    const { failedJobs } = await getFailedLog({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 1 });
    assert.strictEqual(failedJobs.length, 1);
    assert.strictEqual(failedJobs[0].job.id, 51);
  });

  await t.test('parseFailedLogArgs rejects partially numeric run IDs', () => {
    assert.throws(() => parseFailedLogArgs(['--run', '123abc']), /Invalid value for --run: '123abc'/);
    assert.throws(() => parseFailedLogArgs(['-r=12.5']), /Invalid value for -r/);
    assert.throws(() => parseFailedLogArgs(['--run-id', '0']), /Invalid value/);
    assert.deepStrictEqual(parseFailedLogArgs(['--run', '#456']), { runId: 456, targetBranch: undefined });
    assert.deepStrictEqual(parseFailedLogArgs(['--run-id=789']), { runId: 789, targetBranch: undefined });
    // A non-numeric positional is a branch name, not a truncated run ID.
    assert.deepStrictEqual(parseFailedLogArgs(['123abc']), { runId: null, targetBranch: '123abc' });
  });

  await t.test('parsePositiveInt validates the whole string', () => {
    assert.strictEqual(parsePositiveInt('123'), 123);
    assert.strictEqual(parsePositiveInt('123abc'), null);
    assert.strictEqual(parsePositiveInt('1e3'), null);
    assert.strictEqual(parsePositiveInt('#5'), null);
    assert.strictEqual(parsePositiveInt('#5', { allowHash: true }), 5);
    assert.strictEqual(parseRunId('#42'), 42);
  });

  await t.test('searchLogs streams large files line by line with correct line numbers', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-stream-'));
    try {
      const lines = [];
      for (let i = 1; i <= 50000; i++) {
        lines.push(i === 49999 ? 'FATAL: disk full' : `info line ${i}`);
      }
      await fsp.writeFile(path.join(tempDir, 'big.log'), lines.join('\r\n'));
      const matches = await searchLogs({ logsDir: tempDir, pattern: 'fatal', limit: 10 });
      assert.deepStrictEqual(matches, [{ file: 'big.log', line: 49999, text: 'FATAL: disk full' }]);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true });
    }
  });

  await t.test('searchLogs reads files through streams, not readFile', async () => {
    const source = await fsp.readFile(new URL('../scripts/search_logs.js', import.meta.url), 'utf8');
    assert.match(source, /createReadStream/);
    assert.doesNotMatch(source, /fs\.readFile\(/);
  });
});

test('github-ci skill - every script prints --help, including through the .agents symlink', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const fsp = await import('node:fs/promises');
  const scriptsDir = fileURLToPath(new URL('../scripts/', import.meta.url));
  const repoRoot = path.resolve(scriptsDir, '..', '..', '..', '..');
  const agentsScriptsDir = path.join(repoRoot, '.agents', 'skills', 'github-ci', 'scripts');
  let hasAgents = false;
  try {
    await fsp.access(agentsScriptsDir);
    hasAgents = true;
  } catch {
    hasAgents = false;
  }
  const scripts = (await fsp.readdir(scriptsDir)).filter((f) => f.endsWith('.js'));
  for (const script of scripts) {
    for (const flag of ['--help', '-h']) {
      await t.test(`${script} ${flag}`, () => {
        const out = execFileSync(process.execPath, [path.join(scriptsDir, script), flag], { encoding: 'utf8' });
        assert.match(out, /Usage:/);
        if (hasAgents) {
          const viaLink = execFileSync(process.execPath, [path.join(agentsScriptsDir, script), flag], {
            encoding: 'utf8',
          });
          assert.match(viaLink, /Usage:/);
        }
      });
    }
  }

  await t.test('a pattern value of -h is not read as a help request', async () => {
    const os = await import('node:os');
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-help-pattern-'));
    t.after(() => fsp.rm(dir, { recursive: true, force: true }));
    await fsp.writeFile(path.join(dir, 'job.txt'), 'step one\nrun -h here\n');
    const searchOut = execFileSync(process.execPath, [path.join(scriptsDir, 'search_logs.js'), '--', dir, '-h'], {
      encoding: 'utf8',
    });
    assert.doesNotMatch(searchOut, /Usage:/);
    assert.match(searchOut, /run -h here/);
    // An invalid run ID fails parsing before any network call, so help must not short-circuit it
    const viewRun = (() => {
      try {
        execFileSync(process.execPath, [path.join(scriptsDir, 'view_run.js'), 'abc', '--grep', '-h'], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
        return { status: 0, out: '' };
      } catch (err) {
        return { status: err.status, out: `${err.stdout}${err.stderr}` };
      }
    })();
    assert.strictEqual(viewRun.status, 1);
    assert.doesNotMatch(viewRun.out, /Usage:/);
    assert.match(viewRun.out, /Invalid run ID or URL: 'abc'/);
  });
});

test('github-ci skill - audit fixes (failure pattern, download flags, strict parsing)', async (t) => {
  const fsp = await import('node:fs/promises');
  const os = await import('node:os');
  const { DEFAULT_FAILURE_PATTERN, requireRunStatus } = await import('../scripts/utils.js');
  const { MAX_JOB_FILE_NAME_LENGTH } = await import('../scripts/download_logs.js');

  await t.test('DEFAULT_FAILURE_PATTERN matches multi-digit exit codes, failed, and timed out', () => {
    for (const line of [
      'Process completed with exit code 127.',
      'exit code 10',
      'exit status 2',
      'build failed',
      'FAILED tests',
      'The job timed out',
      'cannot find package "x"',
      'panic: runtime error',
      '##[error]Something broke',
      'Unhandled exception',
    ]) {
      assert.ok(DEFAULT_FAILURE_PATTERN.test(line), line);
    }
    for (const line of ['exit code 0', 'all tests passed', 'Downloading action']) {
      assert.ok(!DEFAULT_FAILURE_PATTERN.test(line), line);
    }
  });

  await t.test('getFailedLog and searchLogs use the shared failure pattern', async () => {
    const mockOctokit = {
      paginate: async () => [{ id: 1, name: 'job', conclusion: 'failure' }],
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: { id: 9 } }),
          downloadJobLogsForWorkflowRun: async () => ({
            data: 'step ok\nProcess completed with exit code 127.\nbuild failed\n',
          }),
        },
      },
    };
    const { failedJobs } = await getFailedLog({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 9 });
    assert.deepStrictEqual(failedJobs[0].errorLines, ['Process completed with exit code 127.', 'build failed']);

    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ci-pattern-'));
    try {
      await fsp.writeFile(path.join(dir, 'a.log'), 'ok\nThe operation timed out\nFAILED tests\n');
      const matches = await searchLogs({ logsDir: dir });
      assert.deepStrictEqual(
        matches.map((m) => m.line),
        [2, 3],
      );
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('getFailedLog marks jobs whose logs are unavailable', async () => {
    const mockOctokit = {
      paginate: async () => [{ id: 1, name: 'job', conclusion: 'failure' }],
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: { id: 9 } }),
          downloadJobLogsForWorkflowRun: async () => {
            const err = new Error('gone');
            err.status = 410;
            throw err;
          },
        },
      },
    };
    const { failedJobs } = await getFailedLog({ octokit: mockOctokit, owner: 'o', repo: 'r', runId: 9 });
    assert.strictEqual(failedJobs[0].logsUnavailable, true);
    assert.deepStrictEqual(failedJobs[0].errorLines, []);
  });

  await t.test('getFailedLog and downloadLogs throw a descriptive error for an invalid runId', async () => {
    const octokit = { rest: { actions: {} } };
    for (const runId of [undefined, 'abc', '12abc', 0, -1]) {
      await assert.rejects(getFailedLog({ octokit, owner: 'o', repo: 'r', runId }), /Invalid workflow run ID/);
      await assert.rejects(
        downloadLogs({ octokit, owner: 'o', repo: 'r', runId, outputDir: '/nonexistent' }),
        /Invalid workflow run ID/,
      );
    }
  });

  await t.test('downloadLogs defaults outputDir to a fresh mkdtemp directory per run', async (tc) => {
    const mkdirCalls = [];
    const mkdtempCalls = [];
    mockMethod(tc, fsp.default, 'mkdir', async (dir) => {
      mkdirCalls.push(dir);
    });
    mockMethod(tc, fsp.default, 'mkdtemp', async (prefix) => {
      mkdtempCalls.push(prefix);
      return `${prefix}abc123`;
    });
    const rmCalls = [];
    mockMethod(tc, fsp.default, 'rm', async (dir) => {
      rmCalls.push(dir);
    });
    const octokit = { paginate: async () => [], rest: { actions: { listJobsForWorkflowRun: () => {} } } };
    const result = await downloadLogs({ octokit, owner: 'o', repo: 'r', runId: '#77' });
    const prefix = path.join(DEFAULT_LOG_ROOT, 'ci-logs-77-');
    assert.deepStrictEqual(mkdtempCalls, [prefix]);
    // No job log was saved, so the fresh directory is removed again rather than returned empty
    assert.deepStrictEqual(rmCalls, [`${prefix}abc123`]);
    assert.strictEqual(result.outputDir, null);
    assert.deepStrictEqual(
      mkdirCalls,
      [DEFAULT_LOG_ROOT],
      'only the parent is created with mkdir, never the run directory',
    );
  });

  await t.test('downloadLogs defaults to the repository .gemini/tmp, not the system temp dir', async () => {
    // On macOS os.tmpdir() is under /var/folders, which the BeforeTool hook denies, so logs saved
    // there could not be searched or read by the agent. .gemini/tmp is gitignored and allowed.
    const geminiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    assert.strictEqual(path.basename(geminiDir), '.gemini');
    assert.strictEqual(path.resolve(DEFAULT_LOG_ROOT), path.join(geminiDir, 'tmp'));
    assert.strictEqual(defaultOutputPrefix(5), path.join(geminiDir, 'tmp', 'ci-logs-5-'));
    assert.ok(!defaultOutputPrefix(5).startsWith(path.join(tmpdir(), path.sep)), defaultOutputPrefix(5));
  });

  await t.test('downloadLogs still reports "no logs" when removing its empty directory fails', async (tc) => {
    mockMethod(tc, fsp.default, 'mkdtemp', async (prefix) => `${prefix}xyz789`);
    mockMethod(tc, fsp.default, 'rm', async () => {
      throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    });
    const octokit = { paginate: async () => [], rest: { actions: { listJobsForWorkflowRun: () => {} } } };
    const result = await downloadLogs({ octokit, owner: 'o', repo: 'r', runId: 78 });
    assert.deepStrictEqual(result, { outputDir: null, jobsCount: 0, skippedJobIds: [] });
  });

  await t.test('downloadLogs removes the temp directory it created when the download fails', async (tc) => {
    const failing = {
      paginate: async () => [{ id: 1, name: 'job', conclusion: 'failure' }],
      rest: {
        actions: {
          listJobsForWorkflowRun: () => {},
          downloadJobLogsForWorkflowRun: async () => {
            throw Object.assign(new Error('HTTP 401'), { status: 401 });
          },
        },
      },
    };
    const runId = 900000000 + Math.floor(Math.random() * 99999999);
    const prefix = path.basename(defaultOutputPrefix(runId));
    // Record the exact directory mkdtemp created so the check cannot pass by looking in the wrong place.
    const fsDefault = fsp.default;
    const realMkdtemp = fsDefault.mkdtemp;
    const madeDirs = [];
    tc.mock.method(fsDefault, 'mkdtemp', async (...args) => {
      const dir = await realMkdtemp(...args);
      madeDirs.push(dir);
      return dir;
    });
    try {
      await assert.rejects(
        downloadLogs({ octokit: failing, owner: 'o', repo: 'r', runId }),
        (err) => err.status === 401 && /: HTTP 401$/.test(err.message),
      );
    } finally {
      tc.mock.restoreAll();
    }
    assert.strictEqual(madeDirs.length, 1, 'downloadLogs created one temp directory');
    assert.ok(path.basename(madeDirs[0]).startsWith(prefix), madeDirs[0]);
    await assert.rejects(fsp.access(madeDirs[0]), { code: 'ENOENT' }, 'the created temp directory must be removed');
    const leftovers = (await fsp.readdir(DEFAULT_LOG_ROOT)).filter((name) => name.startsWith(prefix));
    assert.deepStrictEqual(leftovers, [], 'the created temp directory must be removed');

    // A caller-supplied directory is never deleted
    const own = await fsp.mkdtemp(path.join(tmpdir(), 'ci-own-'));
    try {
      await assert.rejects(downloadLogs({ octokit: failing, owner: 'o', repo: 'r', runId, outputDir: own }));
      await fsp.access(own);
    } finally {
      await fsp.rm(own, { recursive: true, force: true });
    }
  });

  await t.test('downloadLogs reports the download error even when removing its temp directory fails', async (tc) => {
    const failing = {
      paginate: async () => [{ id: 1, name: 'job', conclusion: 'failure' }],
      rest: {
        actions: {
          listJobsForWorkflowRun: () => {},
          downloadJobLogsForWorkflowRun: async () => {
            throw Object.assign(new Error('HTTP 401'), { status: 401 });
          },
        },
      },
    };
    const runId = 900000000 + Math.floor(Math.random() * 99999999);
    const prefix = defaultOutputPrefix(runId);
    // The namespace object is frozen; scripts call rm through the mutable default export
    const fsDefault = fsp.default;
    const realRm = fsDefault.rm;
    const created = [];
    tc.mock.method(fsDefault, 'rm', async (target, opts) => {
      if (String(target).startsWith(prefix)) {
        created.push(target);
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      }
      return realRm(target, opts);
    });
    try {
      await assert.rejects(
        downloadLogs({ octokit: failing, owner: 'o', repo: 'r', runId }),
        (err) => err.status === 401,
      );
      assert.strictEqual(created.length, 1, 'cleanup was attempted');
    } finally {
      tc.mock.restoreAll();
      for (const dir of created) {
        await realRm(dir, { recursive: true, force: true });
      }
    }
  });

  await t.test('safeJobFileName truncates to 100 characters to prevent ENAMETOOLONG errors', () => {
    const name = safeJobFileName({ id: 1, name: 'x'.repeat(400) });
    assert.strictEqual(name.length, MAX_JOB_FILE_NAME_LENGTH);
    assert.strictEqual(MAX_JOB_FILE_NAME_LENGTH, 100);
  });

  await t.test('parseDownloadArgs accepts -r/--run/--run-id and rejects bad input', () => {
    const expected = { runId: 123, outputDir: null, failedOnly: false };
    for (const args of [['-r', '123'], ['--run', '123'], ['--run-id', '#123'], ['--run=123'], ['--run-id=123']]) {
      assert.deepStrictEqual(parseDownloadArgs(args), expected, args.join(' '));
    }
    assert.deepStrictEqual(parseDownloadArgs(['-r', '5', 'out']), { runId: 5, outputDir: 'out', failedOnly: false });
    assert.deepStrictEqual(parseDownloadArgs(['./2024-logs']), {
      runId: null,
      outputDir: './2024-logs',
      failedOnly: false,
    });
    assert.throws(() => parseDownloadArgs(['123abc']), /Invalid value for run_id/);
    assert.throws(() => parseDownloadArgs(['--run=abc']), /Invalid value for --run/);
    assert.throws(() => parseDownloadArgs(['-r']), /Missing value for -r/);
    assert.throws(() => parseDownloadArgs(['1', '--output=']), /Missing value for --output/);
    assert.throws(() => parseDownloadArgs(['1', '-o=']), /Missing value for -o/);
    assert.throws(() => parseDownloadArgs(['-o', '-f']), /Missing value for -o/);
    assert.throws(() => parseDownloadArgs(['--failed']), /Unknown option: --failed/);
    assert.throws(() => parseDownloadArgs(['1', 'out', 'extra']), /Unexpected argument: extra/);
    assert.throws(() => parseDownloadArgs(['1', '-r', '2']), /Conflicting run IDs/);
  });

  await t.test('parseRunArgs rejects non-numeric limits, missing values, unknown flags and statuses', () => {
    assert.throws(() => parseRunArgs(['-n', '10abc']), /Invalid value for -n/);
    assert.throws(() => parseRunArgs(['-n', 'abc']), /Invalid value for -n/);
    assert.throws(() => parseRunArgs(['--limit=0']), /Invalid value for --limit/);
    assert.throws(() => parseRunArgs(['-n']), /Missing value for -n/);
    assert.throws(() => parseRunArgs(['--branch=']), /Missing value for --branch/);
    assert.throws(() => parseRunArgs(['-b=']), /Missing value for -b/);
    assert.throws(() => parseRunArgs(['-b', '-n', '5']), /Missing value for -b/);
    assert.throws(() => parseRunArgs(['--brnach', 'main']), /Unknown option: --brnach/);
    assert.throws(() => parseRunArgs(['-s', 'failed']), /Invalid status 'failed'/);
    assert.throws(() => parseRunArgs(['main', 'dev']), /Unexpected argument: dev/);
    assert.deepStrictEqual(parseRunArgs(['-s', 'startup_failure']), {
      branchTarget: 'current',
      limit: 10,
      status: 'startup_failure',
    });
    assert.strictEqual(requireRunStatus('timed_out'), 'timed_out');
  });

  await t.test('findFailedRuns rejects an unknown status before calling the API', async () => {
    let called = false;
    const octokit = {
      rest: {
        actions: {
          listWorkflowRunsForRepo: async () => {
            called = true;
            return { data: { workflow_runs: [] } };
          },
        },
      },
    };
    await assert.rejects(findFailedRuns({ octokit, owner: 'o', repo: 'r', status: 'failed' }), /Invalid status/);
    assert.strictEqual(called, false);
  });

  await t.test('parseFailedLogArgs rejects unknown flags, missing values and extra positionals', () => {
    assert.throws(() => parseFailedLogArgs(['--brnach', 'main']), /Unknown option: --brnach/);
    assert.throws(() => parseFailedLogArgs(['-b']), /Missing value for -b/);
    assert.throws(() => parseFailedLogArgs(['--branch=']), /Missing value for --branch/);
    assert.throws(() => parseFailedLogArgs(['-r', '--branch', 'main']), /Missing value for -r/);
    assert.throws(() => parseFailedLogArgs(['main', 'dev']), /Unexpected argument: dev/);
    assert.deepStrictEqual(parseFailedLogArgs(['current']), { runId: null, targetBranch: undefined });
  });

  await t.test('parseSearchArgs supports -- before a dash pattern and is strict', () => {
    assert.deepStrictEqual(parseSearchArgs(['--', '/tmp/logs', '--- FAIL']), {
      logsDir: '/tmp/logs',
      pattern: '--- FAIL',
      limit: 100,
    });
    assert.deepStrictEqual(parseSearchArgs(['-n', '5', '/tmp/logs', '--', '-x']), {
      logsDir: '/tmp/logs',
      pattern: '-x',
      limit: 5,
    });
    assert.throws(() => parseSearchArgs(['/tmp/logs', '--- FAIL']), /Unknown option: --- FAIL/);
    assert.throws(() => parseSearchArgs(['-n', '10abc', '/tmp/logs']), /Invalid value for -n/);
    assert.throws(() => parseSearchArgs(['-n']), /Missing value for -n/);
    assert.throws(() => parseSearchArgs(['/tmp/logs', 'a', 'b']), /Unexpected argument: b/);
  });
});

test('github-ci skill - workflow filter, --repo, and run references', async (t) => {
  const { parseRunRef, resolveWorkflow, listRunsPage, summarizeRun } = await import('../scripts/utils.js');

  await t.test('getRepoDetails prefers an explicit repo override and rejects invalid ones', async () => {
    const saved = { GH_REPO: process.env.GH_REPO };
    process.env.GH_REPO = 'env-owner/env-repo';
    try {
      assert.deepStrictEqual(await getRepoDetails('rancher/terraform-provider-rancher2'), {
        owner: 'rancher',
        repo: 'terraform-provider-rancher2',
      });
      await assert.rejects(getRepoDetails('not-a-repo'), /Invalid --repo 'not-a-repo'/);
      assert.deepStrictEqual(await getRepoDetails(), { owner: 'env-owner', repo: 'env-repo' });
    } finally {
      if (saved.GH_REPO === undefined) {
        delete process.env.GH_REPO;
      } else {
        process.env.GH_REPO = saved.GH_REPO;
      }
    }
  });

  await t.test('parseRunArgs accepts -w/-R/--json and defaults the branch to all with a workflow', () => {
    assert.deepStrictEqual(parseRunArgs(['-w', 'Release Branch Merge', '-n', '3']), {
      branchTarget: 'all',
      limit: 3,
      status: undefined,
      workflow: 'Release Branch Merge',
    });
    assert.deepStrictEqual(parseRunArgs(['--repo=o/r', '--workflow=ci.yml', 'main', '--json']), {
      branchTarget: 'main',
      limit: 10,
      status: undefined,
      workflow: 'ci.yml',
      repo: 'o/r',
      json: true,
    });
    assert.strictEqual(parseRunArgs(['-w', 'ci', '-b', 'current']).branchTarget, 'current');
    assert.throws(() => parseRunArgs(['-w']), /Missing value for -w/);
    assert.throws(() => parseRunArgs(['--repo=']), /Missing value for --repo/);
    assert.throws(() => parseRunArgs(['-R', '-n', '3']), /Missing value for -R/);
  });

  await t.test('parseRunArgs defaults the branch to all for another repository', () => {
    // The local branch name means nothing in another repository
    assert.deepStrictEqual(parseRunArgs(['-R', 'o/r', '-s', 'failure']), {
      branchTarget: 'all',
      limit: 10,
      status: 'failure',
      repo: 'o/r',
    });
    assert.strictEqual(parseRunArgs(['--repo=o/r', 'main']).branchTarget, 'main');
    assert.strictEqual(parseRunArgs(['-R', 'o/r', '-b', 'current']).branchTarget, 'current');
  });

  await t.test('parseRunRef accepts IDs and run URLs', () => {
    assert.deepStrictEqual(parseRunRef('123'), { runId: 123 });
    assert.deepStrictEqual(parseRunRef('#123'), { runId: 123 });
    assert.deepStrictEqual(parseRunRef('https://github.com/o/r/actions/runs/55'), { runId: 55, owner: 'o', repo: 'r' });
    assert.deepStrictEqual(parseRunRef('https://github.com/o/r.js/actions/runs/55/job/66'), {
      runId: 55,
      owner: 'o',
      repo: 'r.js',
      jobId: 66,
    });
    assert.deepStrictEqual(parseRunRef('https://github.com/o/r/actions/runs/55/attempts/2'), {
      runId: 55,
      owner: 'o',
      repo: 'r',
      attempt: 2,
    });
    for (const bad of [
      'abc',
      '12abc',
      'https://github.com/o/r/pull/5',
      '',
      undefined,
      // A job ID of 0 is not a job; the URL is rejected rather than showing the whole run
      'https://github.com/o/r/actions/runs/55/job/0',
    ]) {
      assert.strictEqual(parseRunRef(bad), null, String(bad));
    }
  });

  await t.test('resolveWorkflow uses IDs and file names directly and matches names case-insensitively', async () => {
    let listed = 0;
    const workflows = [
      { id: 11, name: 'Release Branch Merge', path: '.github/workflows/release-branch-merge.yml' },
      { id: 22, name: 'Tests', path: '.github/workflows/test.yml' },
    ];
    const octokit = {
      paginate: async (fn, params) => {
        listed++;
        assert.strictEqual(fn, octokit.rest.actions.listRepoWorkflows);
        assert.deepStrictEqual(params, { owner: 'o', repo: 'r', per_page: 100 });
        return workflows;
      },
      rest: { actions: { listRepoWorkflows: () => {} } },
    };
    const resolve = (workflow) => resolveWorkflow({ octokit, owner: 'o', repo: 'r', workflow });
    assert.strictEqual(await resolve('123'), 123);
    assert.strictEqual(await resolve('.github/workflows/ci.yaml'), 'ci.yaml');
    assert.strictEqual(listed, 0, 'IDs and file names need no lookup');
    assert.strictEqual(await resolve('release branch merge'), 11);
    assert.strictEqual(await resolve('test'), 22, 'file name without extension');
    await assert.rejects(resolve('nope'), /Workflow 'nope' not found in o\/r\. Available: 'Release Branch Merge'/);
  });

  await t.test('resolveWorkflow refuses a name shared by several workflows', async () => {
    const workflows = [
      { id: 11, name: 'CI', path: '.github/workflows/ci-linux.yml' },
      { id: 22, name: 'ci', path: '.github/workflows/ci-mac.yml' },
      { id: 33, name: 'Lint', path: '.github/workflows/ci.yml' },
    ];
    const octokit = { paginate: async () => workflows, rest: { actions: { listRepoWorkflows: () => {} } } };
    const resolve = (workflow) => resolveWorkflow({ octokit, owner: 'o', repo: 'r', workflow });
    await assert.rejects(
      resolve('CI'),
      /Workflow 'CI' matches more than one workflow in o\/r: 11 \(\.github\/workflows\/ci-linux\.yml\), 22 \(\.github\/workflows\/ci-mac\.yml\)\. Pass the workflow file name or ID instead\./,
    );
    assert.strictEqual(await resolve('lint'), 33, 'a unique name still resolves');
    const stems = [
      { id: 44, name: 'Build A', path: '.github/workflows/build.yml' },
      { id: 55, name: 'Build B', path: '.github/workflows/build.yaml' },
    ];
    const stemOctokit = { paginate: async () => stems, rest: { actions: { listRepoWorkflows: () => {} } } };
    await assert.rejects(
      resolveWorkflow({ octokit: stemOctokit, owner: 'o', repo: 'r', workflow: 'build' }),
      /matches more than one workflow in o\/r: 44 .*, 55 /,
    );
  });

  await t.test('resolveWorkflow prefers the single active workflow among same-named ones', async () => {
    const workflows = [
      { id: 11, name: 'Release Branch Merge', path: '.github/workflows/release.yml', state: 'deleted' },
      { id: 22, name: 'Release Branch Merge', path: '.github/workflows/release-branch-merge.yml', state: 'active' },
      { id: 33, name: 'Nightly', path: '.github/workflows/nightly.yml', state: 'disabled_manually' },
      { id: 44, name: 'Nightly', path: '.github/workflows/nightly-old.yml', state: 'deleted' },
      { id: 55, name: 'Docs', path: '.github/workflows/docs.yml', state: 'deleted' },
      { id: 66, name: 'Deploy', path: '.github/workflows/deploy-a.yml', state: 'active' },
      { id: 77, name: 'Deploy', path: '.github/workflows/deploy-b.yml', state: 'active' },
      { id: 88, name: 'Deploy', path: '.github/workflows/deploy-old.yml', state: 'deleted' },
    ];
    const octokit = { paginate: async () => workflows, rest: { actions: { listRepoWorkflows: () => {} } } };
    const resolve = (workflow) => resolveWorkflow({ octokit, owner: 'o', repo: 'r', workflow });
    assert.strictEqual(await resolve('release branch merge'), 22, 'the active workflow wins over a deleted one');
    await assert.rejects(resolve('Nightly'), /matches more than one workflow in o\/r: 33 .*, 44 /, 'no active match');
    assert.strictEqual(await resolve('docs'), 55, 'a single inactive match still resolves');
    await assert.rejects(
      resolve('deploy'),
      /matches more than one workflow in o\/r: 66 .*, 77 .*, 88 /,
      'several active matches list every candidate',
    );
  });

  await t.test('listRunsPage, listRuns, and findFailedRuns scope requests to the workflow', async () => {
    const calls = [];
    const octokit = {
      rest: {
        actions: {
          listWorkflowRuns: async (req) => {
            calls.push(['workflow', req]);
            return { data: { workflow_runs: [{ id: 1, conclusion: 'failure' }] } };
          },
          listWorkflowRunsForRepo: async (req) => {
            calls.push(['repo', req]);
            return { data: { workflow_runs: [] } };
          },
        },
      },
    };
    assert.deepStrictEqual(await listRunsPage({ octokit, owner: 'o', repo: 'r' }), []);
    assert.deepStrictEqual(calls.pop(), ['repo', { owner: 'o', repo: 'r' }]);

    const runs = await listRuns({ octokit, owner: 'o', repo: 'r', limit: 3, workflow: 'ci.yml' });
    assert.deepStrictEqual(runs, [{ id: 1, conclusion: 'failure' }]);
    assert.deepStrictEqual(calls.pop(), ['workflow', { owner: 'o', repo: 'r', per_page: 3, workflow_id: 'ci.yml' }]);

    const failed = await findFailedRuns({ octokit, owner: 'o', repo: 'r', limit: 1, workflow: '42' });
    assert.deepStrictEqual(failed, [{ id: 1, conclusion: 'failure' }]);
    assert.strictEqual(calls.pop()[1].workflow_id, 42);

    await listRuns({ octokit, owner: 'o', repo: 'r', limit: 1, status: 'startup_failure', workflow: 'ci.yml' });
    assert.deepStrictEqual(calls.pop()[1], {
      owner: 'o',
      repo: 'r',
      status: 'completed',
      per_page: 100,
      page: 1,
      workflow_id: 'ci.yml',
    });
  });

  await t.test('listRunsPage names the available workflows when a file name or ID is not found', async () => {
    const notFound = Object.assign(new Error('Not Found - https://docs.github.com/rest'), { status: 404 });
    const workflows = [{ id: 22, name: 'Tests', path: '.github/workflows/test.yml' }];
    let listingFails = false;
    const octokit = {
      paginate: async () => {
        if (listingFails) {
          throw notFound;
        }
        return workflows;
      },
      rest: {
        actions: {
          listRepoWorkflows: () => {},
          listWorkflowRuns: async () => {
            throw notFound;
          },
        },
      },
    };
    await assert.rejects(listRuns({ octokit, owner: 'o', repo: 'r', workflow: 'relase.yml' }), (err) => {
      assert.match(err.message, /Workflow 'relase\.yml' not found in o\/r\. Available: 'Tests' \(test\.yml\)/);
      assert.strictEqual(err.cause, notFound);
      return true;
    });
    await assert.rejects(findFailedRuns({ octokit, owner: 'o', repo: 'r', workflow: '99' }), /Workflow '99' not found/);
    // When the workflows cannot be listed either (e.g. no such repository), the original error is kept
    listingFails = true;
    await assert.rejects(listRuns({ octokit, owner: 'o', repo: 'r', workflow: 'ci.yml' }), (err) => err === notFound);
    // Other errors pass through unchanged (a server error only after its retries are used up)
    const boom = Object.assign(new Error('Server Error'), { status: 500 });
    let attempts = 0;
    octokit.rest.actions.listWorkflowRuns = async () => {
      attempts++;
      throw boom;
    };
    await assert.rejects(
      listRunsPage({ octokit, owner: 'o', repo: 'r', workflowId: 'ci.yml', retry: NO_WAIT }),
      (err) => err === boom,
    );
    assert.strictEqual(attempts, 4);
  });

  await t.test('listRunsPage and resolveWorkflow retry transient failures but not a 404', async () => {
    const transient = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
    const flaky = (result, error = transient(502)) => {
      let calls = 0;
      const fn = async () => {
        calls++;
        if (calls === 1) {
          throw error;
        }
        return result;
      };
      fn.calls = () => calls;
      return fn;
    };
    // A workflow without a name or path must not break the lookup
    const workflows = [{ id: 22, name: 'Tests', path: '.github/workflows/test.yml' }, { id: 33 }];

    const forRepo = flaky({ data: { workflow_runs: [{ id: 1 }] } });
    const forWorkflow = flaky({ data: { workflow_runs: [{ id: 2 }] } }, transient(503));
    const runsOctokit = { rest: { actions: { listWorkflowRunsForRepo: forRepo, listWorkflowRuns: forWorkflow } } };
    assert.deepStrictEqual(await listRunsPage({ octokit: runsOctokit, owner: 'o', repo: 'r', retry: NO_WAIT }), [
      { id: 1 },
    ]);
    assert.strictEqual(forRepo.calls(), 2);
    assert.deepStrictEqual(
      await listRunsPage({ octokit: runsOctokit, owner: 'o', repo: 'r', workflowId: 7, retry: NO_WAIT }),
      [{ id: 2 }],
    );
    assert.strictEqual(forWorkflow.calls(), 2);
    const noRuns = { rest: { actions: { listWorkflowRunsForRepo: async () => ({ data: {} }) } } };
    noRuns.rest.actions.listWorkflowRuns = noRuns.rest.actions.listWorkflowRunsForRepo;
    assert.deepStrictEqual(await listRunsPage({ octokit: noRuns, owner: 'o', repo: 'r' }), []);
    assert.deepStrictEqual(await listRunsPage({ octokit: noRuns, owner: 'o', repo: 'r', workflowId: 7 }), []);

    const paginate = flaky(workflows, Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
    const paginated = { paginate, rest: { actions: { listRepoWorkflows: () => {} } } };
    assert.strictEqual(
      await resolveWorkflow({ octokit: paginated, owner: 'o', repo: 'r', workflow: 'tests', retry: NO_WAIT }),
      22,
    );
    assert.strictEqual(paginate.calls(), 2);

    const listRepoWorkflows = flaky({ data: { workflows } });
    const unpaginated = { rest: { actions: { listRepoWorkflows } } };
    assert.strictEqual(
      await resolveWorkflow({ octokit: unpaginated, owner: 'o', repo: 'r', workflow: 'test', retry: NO_WAIT }),
      22,
    );
    assert.strictEqual(listRepoWorkflows.calls(), 2);
    const empty = { rest: { actions: { listRepoWorkflows: async () => ({ data: {} }) } } };
    await assert.rejects(
      resolveWorkflow({ octokit: empty, owner: 'o', repo: 'r', workflow: 'test', retry: NO_WAIT }),
      /Workflow 'test' not found/,
    );

    // A 404 for the workflow is not retried, and the workflow listing it triggers retries on its own
    const notFound = transient(404);
    let runsCalls = 0;
    const listing = flaky(workflows);
    const missing = {
      paginate: listing,
      rest: {
        actions: {
          listRepoWorkflows: () => {},
          listWorkflowRuns: async () => {
            runsCalls++;
            throw notFound;
          },
        },
      },
    };
    await assert.rejects(
      listRunsPage({ octokit: missing, owner: 'o', repo: 'r', workflowId: 'relase.yml', retry: NO_WAIT }),
      /Workflow 'relase\.yml' not found in o\/r/,
    );
    assert.strictEqual(runsCalls, 1);
    assert.strictEqual(listing.calls(), 2);
  });

  await t.test('summarizeRun keeps the fields used in --json output', () => {
    const summary = summarizeRun({
      id: 1,
      name: 'CI',
      display_title: 'fix things',
      run_number: 7,
      run_attempt: 2,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
      head_branch: 'main',
      head_sha: 'abc',
      actor: { login: 'me' },
      created_at: 'c',
      updated_at: 'u',
      html_url: 'url',
      workflow_id: 9,
      extra: 'dropped',
    });
    assert.deepStrictEqual(summary, {
      id: 1,
      name: 'CI',
      title: 'fix things',
      runNumber: 7,
      attempt: 2,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
      branch: 'main',
      sha: 'abc',
      actor: 'me',
      createdAt: 'c',
      updatedAt: 'u',
      url: 'url',
      workflowId: 9,
    });
  });
});

test('github-ci skill - view_run', async (t) => {
  const {
    buildLogMatcher,
    buildViewRunParams,
    cleanLogLine,
    flattenBlocks,
    formatDuration,
    formatViewRun,
    grepLogLines,
    parseViewRunArgs,
    printHelp,
    resolveRunTarget,
    selectJobs,
    tailLogLines,
    toJsonResult,
    viewRun,
  } = await import('../scripts/view_run.js');

  const run = {
    id: 99,
    name: 'Release Branch Merge',
    display_title: 'Release Branch Merge',
    run_number: 35,
    run_attempt: 1,
    event: 'workflow_run',
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'main',
    head_sha: 'ed81f6963f49',
    actor: { login: 'bot' },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:01:00Z',
    html_url: 'https://github.com/o/r/actions/runs/99',
  };
  const jobs = [
    {
      id: 1,
      name: 'Label Related Issue',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-01-01T00:00:00Z',
      completed_at: '2026-01-01T00:00:12Z',
      steps: [],
    },
    {
      id: 2,
      name: 'Unit Tests (1.8.0)',
      status: 'completed',
      conclusion: 'failure',
      started_at: '2026-01-01T00:00:00Z',
      completed_at: '2026-01-01T00:01:20Z',
      steps: [
        { number: 1, name: 'Checkout', conclusion: 'success' },
        { number: 4, name: 'Run tests', conclusion: 'failure' },
      ],
    },
  ];
  const logs = {
    1: '\uFEFF2026-01-01T00:00:01.1234567Z Adding label\n2026-01-01T00:00:02.0000000Z Updated status to "Ready For QA".\n2026-01-01T00:00:03.0000000Z done\n',
    2: 'a\nb\nc\nd\ne\n',
  };
  const makeOctokit = (calls = []) => ({
    paginate: async (fn, params) => {
      calls.push(['jobs', params]);
      return jobs;
    },
    rest: {
      actions: {
        getWorkflowRun: async (params) => {
          calls.push(['run', params]);
          return { data: run };
        },
        listJobsForWorkflowRun: () => {},
        downloadJobLogsForWorkflowRun: async ({ job_id: jobId }) => {
          calls.push(['log', jobId]);
          return { data: logs[jobId] };
        },
      },
    },
  });

  await t.test('parseViewRunArgs parses options strictly', () => {
    const opts = parseViewRunArgs(['123', '-R', 'o/r', '--grep', '--- FAIL', '-i', '-F', '-C', '5', '-n', '50']);
    assert.strictEqual(opts.runRef, '123');
    assert.strictEqual(opts.repo, 'o/r');
    assert.strictEqual(opts.grep, '--- FAIL');
    assert.strictEqual(opts.log, true, '--grep implies --log');
    assert.strictEqual(opts.ignoreCase, true);
    assert.strictEqual(opts.fixedStrings, true);
    assert.strictEqual(opts.context, 5);
    assert.strictEqual(opts.limit, 50);
    const defaults = parseViewRunArgs(['#5', '--failed', '--job=unit', '--json', '--timestamps', '-C=0', '--grep=x']);
    assert.strictEqual(defaults.failed, true);
    assert.strictEqual(defaults.job, 'unit');
    assert.strictEqual(defaults.json, true);
    assert.strictEqual(defaults.timestamps, true);
    assert.strictEqual(defaults.context, 0);
    assert.strictEqual(parseViewRunArgs(['https://github.com/o/r/actions/runs/5']).log, false);
    // -h as a --grep value is a pattern; -h as an option is a help request
    const grepH = parseViewRunArgs(['123', '--grep', '-h']);
    assert.strictEqual(grepH.grep, '-h');
    assert.strictEqual(grepH.help, undefined);
    assert.strictEqual(parseViewRunArgs(['-h']).help, true);
    assert.strictEqual(parseViewRunArgs(['123', '--help']).help, true);

    assert.throws(() => parseViewRunArgs([]), /Missing run ID or URL/);
    assert.throws(() => parseViewRunArgs(['abc']), /Invalid run ID or URL: 'abc'/);
    assert.throws(() => parseViewRunArgs(['1', '2']), /Unexpected argument: 2/);
    assert.throws(() => parseViewRunArgs(['1', '--log-failed']), /Unknown option: --log-failed/);
    assert.throws(() => parseViewRunArgs(['1', '-i']), /only apply with --grep/);
    assert.throws(() => parseViewRunArgs(['1', '-C', '2']), /only apply with --grep/);
    assert.throws(() => parseViewRunArgs(['1', '--grep']), /Missing value for --grep/);
    assert.throws(() => parseViewRunArgs(['1', '--grep', 'x', '-C', 'two']), /Invalid value for -C/);
    assert.throws(() => parseViewRunArgs(['1', '-n', '0']), /Invalid value for -n/);
    assert.throws(() => parseViewRunArgs(['1', '-R', 'bad']), /Invalid --repo 'bad'/);
    assert.throws(() => parseViewRunArgs(['1', '-j']), /Missing value for -j/);
  });

  await t.test('parseViewRunArgs rejects -n and --timestamps without --log or --grep', () => {
    for (const extra of [['-n', '50'], ['-n=50'], ['--limit', '50'], ['--limit=50'], ['--timestamps']]) {
      assert.throws(
        () => parseViewRunArgs(['1', ...extra]),
        /-n and --timestamps only apply with --log or --grep/,
        extra.join(' '),
      );
      assert.throws(() => parseViewRunArgs(['1', '--json', ...extra]), /only apply with --log or --grep/);
      assert.strictEqual(parseViewRunArgs(['1', '--log', ...extra]).log, true);
      assert.strictEqual(parseViewRunArgs(['1', ...extra, '--grep', 'x']).log, true);
    }
    assert.strictEqual(parseViewRunArgs(['1', '--log', '-n', '7']).limit, 7);
  });

  await t.test('resolveRunTarget takes the repo and job from a URL and rejects conflicts', () => {
    assert.deepStrictEqual(resolveRunTarget('5'), { runId: 5, repoSpec: undefined });
    assert.deepStrictEqual(resolveRunTarget('5', 'o/r'), { runId: 5, repoSpec: 'o/r' });
    assert.deepStrictEqual(resolveRunTarget('https://github.com/o/r/actions/runs/5/job/6'), {
      runId: 5,
      repoSpec: 'o/r',
      jobId: 6,
    });
    assert.deepStrictEqual(resolveRunTarget('https://github.com/O/R/actions/runs/5', 'o/r'), {
      runId: 5,
      repoSpec: 'o/r',
    });
    assert.throws(() => resolveRunTarget('https://github.com/o/r/actions/runs/5', 'x/y'), /Conflicting repositories/);

    // The job in a /job/<id> URL reaches viewRun, and an explicit -j wins over it
    const jobUrl = resolveRunTarget('https://github.com/o/r/actions/runs/5/job/6');
    assert.deepStrictEqual(buildViewRunParams({}, jobUrl), { job: '6', attempt: jobUrl.attempt, jobIdOnly: true });
    assert.deepStrictEqual(buildViewRunParams({ job: 'lint' }, jobUrl), {
      job: 'lint',
      attempt: jobUrl.attempt,
      jobIdOnly: false,
    });
    assert.strictEqual(buildViewRunParams({}, resolveRunTarget('5')).job, undefined);
    assert.deepStrictEqual(resolveRunTarget('https://github.com/o/r/actions/runs/5/attempts/3'), {
      runId: 5,
      repoSpec: 'o/r',
      attempt: 3,
    });
  });

  await t.test('viewRun reads the requested attempt from the attempt endpoints', async () => {
    const calls = [];
    const attemptRun = { id: 9, name: 'CI', run_number: 1, run_attempt: 1 };
    const listAttempt = () => {};
    const octokit = {
      paginate: async (fn, params) => {
        calls.push(['jobs', fn === listAttempt, params]);
        return [{ id: 1, name: 'unit', conclusion: 'failure' }];
      },
      rest: {
        actions: {
          getWorkflowRun: async () => {
            throw new Error('latest run must not be read');
          },
          getWorkflowRunAttempt: async (params) => {
            calls.push(['run', params]);
            return { data: attemptRun };
          },
          listJobsForWorkflowRun: () => {},
          listJobsForWorkflowRunAttempt: listAttempt,
        },
      },
    };
    const result = await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, attempt: 1 });
    assert.strictEqual(result.run, attemptRun);
    assert.strictEqual(result.requestedAttempt, 1);
    assert.deepStrictEqual(calls, [
      ['run', { owner: 'o', repo: 'r', run_id: 9, attempt_number: 1 }],
      ['jobs', true, { owner: 'o', repo: 'r', run_id: 9, attempt_number: 1, per_page: 100 }],
    ]);
  });

  await t.test('viewRun retries transient run and job lookup failures but not a 404', async () => {
    const runData = { id: 9, name: 'CI', run_number: 1, run_attempt: 1 };
    const jobList = [{ id: 1, name: 'unit', conclusion: 'success' }];
    // Every endpoint fails once with a transient error before answering
    const makeFlaky = (paginated, jobsData = { jobs: jobList }) => {
      const calls = [];
      const flaky = (name, result) => async () => {
        calls.push(name);
        if (calls.filter((c) => c === name).length === 1) {
          throw Object.assign(new Error('Service Unavailable'), { status: 503 });
        }
        return result;
      };
      const listJobsForWorkflowRun = flaky('jobs', { data: jobsData });
      const listJobsForWorkflowRunAttempt = flaky('attemptJobs', { data: jobsData });
      const octokit = {
        rest: {
          actions: {
            getWorkflowRun: flaky('run', { data: runData }),
            getWorkflowRunAttempt: flaky('attemptRun', { data: runData }),
            listJobsForWorkflowRun,
            listJobsForWorkflowRunAttempt,
          },
        },
      };
      if (paginated) {
        octokit.paginate = async (fn, params) => (await fn(params)).data.jobs;
      }
      return { octokit, calls };
    };
    for (const paginated of [true, false]) {
      const latest = makeFlaky(paginated);
      const result = await viewRun({ octokit: latest.octokit, owner: 'o', repo: 'r', runId: 9, retry: NO_WAIT });
      assert.deepStrictEqual(
        result.jobs.map((j) => j.id),
        [1],
      );
      assert.deepStrictEqual(latest.calls, ['run', 'run', 'jobs', 'jobs'], `paginated: ${paginated}`);

      const pinned = makeFlaky(paginated);
      const old = await viewRun({
        octokit: pinned.octokit,
        owner: 'o',
        repo: 'r',
        runId: 9,
        attempt: 1,
        retry: NO_WAIT,
      });
      assert.deepStrictEqual(
        old.jobs.map((j) => j.id),
        [1],
      );
      assert.deepStrictEqual(pinned.calls, ['attemptRun', 'attemptRun', 'attemptJobs', 'attemptJobs']);
    }
    const noJobs = makeFlaky(false, {});
    const empty = await viewRun({ octokit: noJobs.octokit, owner: 'o', repo: 'r', runId: 9, retry: NO_WAIT });
    assert.deepStrictEqual(empty.jobs, []);

    const notFound = Object.assign(new Error('Not Found'), { status: 404 });
    let runCalls = 0;
    const missing = {
      rest: {
        actions: {
          getWorkflowRun: async () => {
            runCalls++;
            throw notFound;
          },
        },
      },
    };
    await assert.rejects(
      viewRun({ octokit: missing, owner: 'o', repo: 'r', runId: 9, retry: NO_WAIT }),
      (err) => err === notFound,
    );
    assert.strictEqual(runCalls, 1);
  });

  await t.test('viewRun searches every attempt for a numeric job ID but only the latest for names', async () => {
    const calls = [];
    const octokit = makeOctokit(calls);
    await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: '2' });
    await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: 'Unit' });
    await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9 });
    const filters = calls.filter((c) => c[0] === 'jobs').map((c) => c[1].filter);
    assert.deepStrictEqual(filters, ['all', 'latest', 'latest']);
  });

  await t.test('viewRun counts and name-matches only the latest attempt when listing every attempt', async () => {
    const attemptJobs = [
      { id: 11, name: 'shard 1', run_attempt: 1, conclusion: 'failure' },
      { id: 12, name: 'shard 2', run_attempt: 1, conclusion: 'success' },
      { id: 13, name: 'shard 3', run_attempt: 1, conclusion: 'success' },
      { id: 21, name: 'shard 1', run_attempt: 2, conclusion: 'success' },
      { id: 22, name: 'shard 2', run_attempt: 2, conclusion: 'success' },
    ];
    const octokit = {
      paginate: async () => attemptJobs,
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: { id: 9, run_attempt: 2 } }),
          listJobsForWorkflowRun: () => {},
        },
      },
    };
    const old = await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: '11' });
    assert.deepStrictEqual(
      old.jobs.map((j) => j.id),
      [11],
      'an ID from an earlier attempt is still found',
    );
    assert.strictEqual(old.totalJobs, 3, 'a job from attempt 1 is counted among attempt 1 jobs');
    // A number matching no ID falls back to names in the latest attempt only
    const byName = await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: '1' });
    assert.deepStrictEqual(
      byName.jobs.map((j) => j.id),
      [21],
    );
    assert.strictEqual(byName.totalJobs, 2);
    // ...but a job ID from a /job/<id> URL is matched by ID only
    await assert.rejects(
      viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: '1', jobIdOnly: true }),
      /No job has ID 1/,
    );
    const fromUrl = await viewRun({ octokit, owner: 'o', repo: 'r', runId: 9, job: '11', jobIdOnly: true });
    assert.deepStrictEqual(
      fromUrl.jobs.map((j) => j.id),
      [11],
    );
    // The header shows the latest attempt, so a job from an earlier one is labeled
    const oldText = formatViewRun({ ...old, run: { ...old.run, name: 'CI', run_number: 1 } });
    assert.match(oldText, /shard 1 \[id 11\] \(attempt 1\) failure/);
    const latestText = formatViewRun({ ...byName, run: { ...byName.run, name: 'CI', run_number: 1 } });
    assert.match(latestText, /shard 1 \[id 21\] success/);
    assert.doesNotMatch(latestText, /\[id 21\] \(attempt/);
  });

  await t.test('view_run help documents job and attempt URLs', (helpTest) => {
    const lines = [];
    helpTest.mock.method(console, 'log', (msg) => lines.push(msg));
    printHelp();
    helpTest.mock.restoreAll();
    const out = lines.join('\n');
    assert.match(out, /\/actions\/runs\/<id>\[\/job\/<job_id>\]\[\/attempts\/<n>\]/);
    assert.match(out, /an \/attempts\/<n> URL shows that attempt/);
  });

  await t.test('cleanLogLine strips the BOM, ANSI codes, CR, and timestamps unless asked to keep them', () => {
    const raw = `\uFEFF2026-01-01T00:00:01.1234567Z ${String.fromCharCode(27)}[31mred${String.fromCharCode(27)}[0m\r`;
    assert.strictEqual(cleanLogLine(raw), 'red');
    assert.strictEqual(cleanLogLine(raw, { timestamps: true }), '2026-01-01T00:00:01.1234567Z red');
    assert.strictEqual(cleanLogLine(undefined), '');
  });

  await t.test('buildLogMatcher supports regex, literal, and case-insensitive matching', () => {
    assert.ok(buildLogMatcher('Ready for QA', { ignoreCase: true })('to "Ready For QA"'));
    assert.ok(!buildLogMatcher('Ready for QA')('to "Ready For QA"'));
    assert.ok(buildLogMatcher('update(', { fixed: true })('call update(x)'));
    assert.ok(buildLogMatcher('##[error]', { fixed: true, ignoreCase: true })('##[ERROR] boom'));
    assert.ok(buildLogMatcher('exit code [1-9]')('exit code 2'));
    assert.throws(() => buildLogMatcher('update('), /Invalid --grep regex 'update\(.*use -F/);
  });

  await t.test('grepLogLines merges overlapping context windows and flattenBlocks caps output', () => {
    const lines = ['a', 'MATCH 1', 'b', 'MATCH 2', 'c', 'd', 'e', 'f', 'MATCH 3', 'g'];
    const { blocks, matchCount } = grepLogLines(lines, (l) => l.startsWith('MATCH'), 1);
    assert.strictEqual(matchCount, 3);
    assert.deepStrictEqual(
      blocks.map((b) => b.map((e) => `${e.line}${e.match ? ':' : '-'}`)),
      [
        ['1-', '2:', '3-', '4:', '5-'],
        ['8-', '9:', '10-'],
      ],
    );
    const flat = flattenBlocks(blocks, 6);
    assert.strictEqual(flat.truncated, true);
    assert.deepStrictEqual(
      flat.entries.map((e) => (e.separator ? '--' : e.line)),
      [1, 2, 3, 4, 5, '--', 8],
    );
    assert.strictEqual(flattenBlocks(blocks, 100).truncated, false);
    const atBoundary = flattenBlocks(blocks, 5);
    assert.strictEqual(atBoundary.truncated, true);
    assert.deepStrictEqual(
      atBoundary.entries.map((e) => (e.separator ? '--' : e.line)),
      [1, 2, 3, 4, 5],
      'no trailing separator when the limit is reached at a block boundary',
    );
    assert.deepStrictEqual(
      grepLogLines(lines, () => false, 2),
      { blocks: [], matchCount: 0 },
    );
  });

  await t.test('tailLogLines returns the last lines with their original numbers', () => {
    assert.deepStrictEqual(tailLogLines(['a', 'b', 'c'], 2), {
      entries: [
        { line: 2, text: 'b' },
        { line: 3, text: 'c' },
      ],
      omitted: 1,
    });
    assert.strictEqual(tailLogLines(['a'], 5).omitted, 0);
  });

  await t.test('selectJobs filters by ID, name substring, and failure', () => {
    assert.deepStrictEqual(
      selectJobs(jobs, { job: '2' }).map((j) => j.id),
      [2],
    );
    assert.deepStrictEqual(
      selectJobs(jobs, { job: 'unit tests' }).map((j) => j.id),
      [2],
    );
    assert.deepStrictEqual(
      selectJobs(jobs, { failed: true }).map((j) => j.id),
      [2],
    );
    assert.deepStrictEqual(selectJobs(jobs, { job: 'label', failed: true }), []);
    assert.throws(
      () => selectJobs(jobs, { job: 'lint' }),
      /No job matches 'lint'\. Jobs in this run: 'Label Related Issue'/,
    );
  });

  await t.test('selectJobs matches a job from a URL by ID only', () => {
    const named = [
      { id: 7, name: 'shard 1' },
      { id: 8, name: 'shard 2' },
    ];
    // Typed by hand, digits that are not an ID fall back to the job names
    assert.deepStrictEqual(
      selectJobs(named, { job: '1' }).map((j) => j.id),
      [7],
    );
    assert.throws(
      () => selectJobs(named, { job: '1', idOnly: true }),
      /No job has ID 1\. Jobs in this run: 'shard 1' \(7\)/,
    );
    assert.deepStrictEqual(
      selectJobs(named, { job: '8', idOnly: true }).map((j) => j.id),
      [8],
    );
  });

  await t.test('formatDuration formats elapsed time', () => {
    assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:00:12Z'), '12s');
    assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:01:20Z'), '1m 20s');
    assert.strictEqual(formatDuration('2026-01-01T00:00:00Z', '2026-01-01T02:03:00Z'), '2h 3m');
    assert.strictEqual(formatDuration(null, '2026-01-01T00:00:00Z'), '');
  });

  await t.test('viewRun without --log fetches no logs and the summary lists jobs and failed steps', async () => {
    const calls = [];
    const result = await viewRun({ octokit: makeOctokit(calls), owner: 'o', repo: 'r', runId: 99 });
    assert.strictEqual(result.logs, undefined);
    assert.deepStrictEqual(
      calls.map((c) => c[0]),
      ['run', 'jobs'],
    );
    assert.deepStrictEqual(calls[0][1], { owner: 'o', repo: 'r', run_id: 99 });
    const text = formatViewRun(result);
    assert.match(text, /Run: {6}Release Branch Merge #35 \(attempt 1\) \[id 99\]/);
    assert.match(text, /Trigger: {2}workflow_run on main @ ed81f69 by bot/);
    assert.match(text, /✓ Label Related Issue \[id 1\] success \(12s\)/);
    assert.match(text, /X Unit Tests \(1\.8\.0\) \[id 2\] failure \(1m 20s\)/);
    assert.match(text, /Failed step #4: Run tests \(failure\)/);
    assert.doesNotMatch(text, /Checkout/);
    assert.match(text, /Logs: add --log/);
  });

  await t.test('viewRun --grep prints numbered matches with context per selected job', async () => {
    const calls = [];
    const result = await viewRun({
      octokit: makeOctokit(calls),
      owner: 'o',
      repo: 'r',
      runId: 99,
      job: 'label',
      grep: 'ready for qa',
      ignoreCase: true,
      context: 1,
    });
    assert.deepStrictEqual(
      calls.filter((c) => c[0] === 'log'),
      [['log', 1]],
    );
    assert.strictEqual(result.logs[0].matchCount, 1);
    const text = formatViewRun(result, { grep: 'ready for qa' });
    assert.match(text, /Jobs \(1 of 2 shown\)/);
    assert.match(text, /1 match\(es\) for "ready for qa" in 3 lines/);
    assert.match(text, / {5}1- Adding label\n {5}2: Updated status to "Ready For QA"\.\n {5}3- done/);
    assert.doesNotMatch(text, /Output capped/);

    const json = toJsonResult(result);
    assert.strictEqual(json.run.id, 99);
    assert.strictEqual(json.totalJobs, 2);
    assert.deepStrictEqual(json.logs[0], {
      jobId: 1,
      jobName: 'Label Related Issue',
      unavailable: false,
      totalLines: 3,
      lines: [
        { line: 1, text: 'Adding label', match: false },
        { line: 2, text: 'Updated status to "Ready For QA".', match: true },
        { line: 3, text: 'done', match: false },
      ],
      matchCount: 1,
      truncated: false,
    });
  });

  await t.test('viewRun rejects an invalid --grep regex before any API call', async () => {
    const calls = [];
    await assert.rejects(
      viewRun({ octokit: makeOctokit(calls), owner: 'o', repo: 'r', runId: 99, grep: 'update(' }),
      /use -F/,
    );
    assert.deepStrictEqual(calls, []);
  });

  await t.test('viewRun --log --failed tails failed job logs and reports the cap', async () => {
    const result = await viewRun({
      octokit: makeOctokit(),
      owner: 'o',
      repo: 'r',
      runId: 99,
      failed: true,
      log: true,
      limit: 2,
    });
    assert.deepStrictEqual(
      result.jobs.map((j) => j.id),
      [2],
    );
    assert.strictEqual(result.logs[0].omitted, 3);
    const text = formatViewRun(result, { limit: 2 });
    assert.match(text, /last 2 of 5 lines/);
    assert.match(text, / {5}4 {2}d\n {5}5 {2}e/);
    assert.match(text, /Output capped at 2 lines per job/);
    // The hint points at search_logs.js, the skill's own reader for the downloaded log directory
    assert.match(text, /search_logs\.js <dir> <pattern>/);
    assert.doesNotMatch(text, /grep\.js|read-lines\.js/);
    assert.match(text, /download_logs\.js/);
    // Both commands are runnable from the current directory, not bare script names
    assert.ok(text.includes(`node ${scriptPath('download_logs.js')} 99`), text);
    assert.ok(text.includes(`node ${scriptPath('search_logs.js')} <dir> <pattern>`), text);
    assert.match(text, /node \S+\/scripts\/download_logs\.js/);
    assert.strictEqual(toJsonResult(result).logs[0].omitted, 3);
    // The download hint names the run and, when given, the repository it came from
    assert.match(formatViewRun(result, { limit: 2, repoSpec: 'other/repo' }), /download_logs\.js \d+ -R other\/repo /);
    assert.doesNotMatch(text, / -R /);
    // download_logs.js saves the latest attempt, so the hint says so when another one is shown
    assert.doesNotMatch(text, /latest attempt/);
    const attemptText = formatViewRun({ ...result, requestedAttempt: 1 }, { limit: 2 });
    assert.match(
      attemptText,
      /download_logs\.js saves the latest attempt's job logs, which may not be the attempt shown/,
    );
    const olderJob = { ...result.logs[0], job: { ...result.logs[0].job, run_attempt: 1 } };
    const olderText = formatViewRun(
      { ...result, run: { ...result.run, run_attempt: 2 }, logs: [olderJob] },
      { limit: 2 },
    );
    assert.match(olderText, /saves the latest attempt's job logs/);
  });

  await t.test('viewRun marks unavailable logs', async () => {
    const octokit = makeOctokit();
    octokit.rest.actions.downloadJobLogsForWorkflowRun = async () => {
      const err = new Error('gone');
      err.status = 410;
      throw err;
    };
    const result = await viewRun({ octokit, owner: 'o', repo: 'r', runId: 99, job: '2', log: true });
    assert.strictEqual(result.logs[0].unavailable, true);
    assert.match(formatViewRun(result), /\(unavailable: expired or not yet generated\)/);
  });
});

test('github-ci skill - getOctokit GraphQL token fallback', async (t) => {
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
  const fsp = await import('node:fs/promises');
  const dir = new URL('../scripts/', import.meta.url);
  const checked = [];
  for (const name of (await fsp.readdir(dir)).filter((n) => n.endsWith('.js') && n !== 'utils.js')) {
    const src = await fsp.readFile(new URL(name, dir), 'utf8');
    if (!src.includes('isMainModule(import.meta.url)')) {
      continue;
    }
    checked.push(name);
    assert.match(src, /async function main\(/, `${name} defines async main()`);
    assert.match(src, /isMainModule\(import\.meta\.url\)\) \{\s*main\(\)\.catch\(/, `${name} calls main().catch()`);
  }
  assert.ok(checked.includes('view_run.js') && checked.includes('download_logs.js'), checked.join(', '));
});

test('run listing hints name the repository so copied commands target it', async () => {
  assert.strictEqual(
    viewRunHint('rancher', 'terraform-provider-rancher2', '--log'),
    `\nDetails: node ${scriptPath('view_run.js')} <run_id> -R rancher/terraform-provider-rancher2  (add --log)`,
  );
  // The hint names the script by a path that works from the current directory, not a bare name
  const scriptsDir = path.dirname(fileURLToPath(new URL('../scripts/view_run.js', import.meta.url)));
  assert.strictEqual(scriptPath('view_run.js'), path.relative(process.cwd(), path.join(scriptsDir, 'view_run.js')));
  if (process.cwd() !== scriptsDir) {
    assert.match(viewRunHint('o', 'r', '--log'), /node \S+\/scripts\/view_run\.js <run_id>/);
  }
  const fsp = await import('node:fs/promises');
  for (const name of ['list_runs.js', 'find_failed_runs.js']) {
    const src = await fsp.readFile(new URL(`../scripts/${name}`, import.meta.url), 'utf8');
    assert.match(src, /console\.log\(viewRunHint\(owner, repo, /, name);
    assert.doesNotMatch(src, /Details: node view_run\.js/, name);
  }
});

test('parseDownloadArgs takes -R/--repo for runs in another repository', () => {
  assert.deepStrictEqual(parseDownloadArgs(['5', '-R', 'o/r']), {
    runId: 5,
    outputDir: null,
    failedOnly: false,
    repo: 'o/r',
  });
  assert.strictEqual(parseDownloadArgs(['--repo=o/r', '5']).repo, 'o/r');
  assert.strictEqual(parseDownloadArgs(['-R=o/r']).repo, 'o/r');
  assert.throws(() => parseDownloadArgs(['5', '-R', 'bad']), /Invalid --repo 'bad'/);
  assert.throws(() => parseDownloadArgs(['5', '-R']), /Missing value for -R/);
});

test('resolveDownloadTarget uses -R and searches every branch of another repository', async () => {
  const seen = [];
  const deps = {
    getRepoDetails: async (spec) => {
      seen.push(spec);
      return spec ? { owner: spec.split('/')[0], repo: spec.split('/')[1] } : { owner: 'local', repo: 'repo' };
    },
    getCurrentBranch: async () => 'feature/x',
  };
  assert.deepStrictEqual(await resolveDownloadTarget({ runId: null, repo: 'o/r' }, deps), {
    owner: 'o',
    repo: 'r',
    branch: null,
  });
  assert.deepStrictEqual(await resolveDownloadTarget({ runId: null }, deps), {
    owner: 'local',
    repo: 'repo',
    branch: 'feature/x',
  });
  assert.deepStrictEqual(await resolveDownloadTarget({ runId: 5, repo: 'o/r' }, deps), { owner: 'o', repo: 'r' });
  assert.deepStrictEqual(seen, ['o/r', undefined, 'o/r']);
});

test('earlier tests leave no mocks installed', () => {
  assert.strictEqual(sys.execFileAsync.mock, undefined, 'sys.execFileAsync is still mocked');
});

test('wrapGraphqlWithFallback lets shouldRetry switch tokens even when a mutation is not retried', async () => {
  const error = Object.assign(new Error('Resource not accessible'), {
    errors: [{ type: 'FORBIDDEN' }],
    data: { addComment: { id: 'C1' } },
  });
  let calls = 0;
  const seen = [];
  const wrapped = wrapGraphqlWithFallback(
    async () => {
      calls++;
      throw error;
    },
    (err) => {
      seen.push(err);
      return true;
    },
  );
  await assert.rejects(wrapped('mutation { addComment { id } }'), /Resource not accessible/);
  assert.strictEqual(calls, 1, 'the mutation that may have been applied is not run again');
  assert.deepStrictEqual(seen, [error], 'shouldRetry still ran, so its token switch applies to later calls');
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

test('summarizeJob reports which run attempt a job belongs to', () => {
  const job = {
    id: 7,
    name: 'unit',
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 2,
    steps: [{ number: 3, name: 'Test', conclusion: 'failure' }],
  };
  const summary = summarizeJob(job);
  assert.strictEqual(summary.runAttempt, 2);
  assert.deepStrictEqual(summary.failedSteps, [{ number: 3, name: 'Test', conclusion: 'failure' }]);
});
