import assert from 'node:assert';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { sys } from '../scripts/auth.js';
import { resolveBranchTarget } from '../scripts/find_failed_runs.js';
import { parseRunRef } from '../scripts/utils.js';
import { formatViewRun, parseViewRunArgs, resolveRunTarget } from '../scripts/view_run.js';

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = fileURLToPath(new URL('../scripts/', import.meta.url));

/**
 * Preload that replaces fetch with canned GitHub API responses, so a script run as a child
 * process never reaches the network. Every request is appended to FAKE_GITHUB_LOG; a route
 * missing from FAKE_GITHUB_ROUTES answers 404.
 */
const FAKE_FETCH_SOURCE = `import { appendFileSync } from 'node:fs';
const routes = JSON.parse(process.env.FAKE_GITHUB_ROUTES || '{}');
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const method = (init.method || input?.method || 'GET').toUpperCase();
  const key = method + ' ' + url.pathname;
  appendFileSync(process.env.FAKE_GITHUB_LOG, url.host + ' ' + key + '\\n');
  const route = routes[key] ?? { status: 404, body: { message: 'Not Found' } };
  const response = new Response(JSON.stringify(route.body), {
    status: route.status ?? 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
  // A constructed Response has an empty url; Octokit reads it like a real fetch response's.
  Object.defineProperty(response, 'url', { value: url.href });
  return response;
};
`;

/** Preload that makes every console.log throw, like a write to a closed stdout. */
const THROWING_CONSOLE_SOURCE = `console.log = () => {
  throw new Error('stdout is closed');
};
`;

/**
 * Creates the fixtures shared by the CLI tests: a `gh` stub that fails (so no stored token is
 * found) and the preload modules.
 * @param {import('node:test').TestContext} t
 */
async function makeFixtures(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ci-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  await fs.mkdir(binDir);
  const gh = path.join(binDir, 'gh');
  await fs.writeFile(gh, '#!/bin/sh\nexit 1\n');
  await fs.chmod(gh, 0o755);
  const fakeFetch = path.join(dir, 'fake-fetch.mjs');
  await fs.writeFile(fakeFetch, FAKE_FETCH_SOURCE);
  const throwingConsole = path.join(dir, 'throwing-console.mjs');
  await fs.writeFile(throwingConsole, THROWING_CONSOLE_SOURCE);
  const env = {
    ...process.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_REPO: 'octo/demo',
    GITHUB_REPOSITORY: '',
  };
  // The child is a plain script, not a test file reporting to this runner.
  delete env.NODE_TEST_CONTEXT;
  return { dir, env, fakeFetch: pathToFileURL(fakeFetch).href, throwingConsole: pathToFileURL(throwingConsole).href };
}

/**
 * Runs a github-ci script in a child process (coverage follows it through NODE_V8_COVERAGE).
 * @param {string} script
 * @param {string[]} args
 * @param {{env: object, preload?: string}} options
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
async function runScript(script, args, { env, preload }) {
  const nodeArgs = [...(preload ? ['--import', preload] : []), path.join(SCRIPTS_DIR, script), ...args];
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, nodeArgs, { env, timeout: 30000 });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('github-ci CLI - a failure in main is reported by the entry-point catch', async (t) => {
  const fixtures = await makeFixtures(t);

  // Without a token these fail in getOctokit, before any request is made.
  const noToken = [
    ['dispatch_workflow.js', ['ci.yml', '-R', 'octo/demo']],
    ['download_logs.js', ['123', '-R', 'octo/demo']],
    ['find_failed_runs.js', ['-R', 'octo/demo']],
    ['get_failed_log.js', ['123']],
    ['list_runs.js', ['-R', 'octo/demo']],
    ['view_run.js', ['123', '-R', 'octo/demo']],
  ];
  for (const [script, args] of noToken) {
    await t.test(`${script} exits 1 when no token is found`, async () => {
      const result = await runScript(script, args, { env: fixtures.env });
      assert.strictEqual(result.code, 1, result.stderr);
      assert.match(result.stderr, /❌ GitHub authentication token not found/);
    });
  }

  // auth.js and search_logs.js handle every error inside main, except one thrown while printing help.
  for (const script of ['auth.js', 'search_logs.js']) {
    await t.test(`${script} exits 1 when printing help throws`, async () => {
      const result = await runScript(script, ['-h'], { env: fixtures.env, preload: fixtures.throwingConsole });
      assert.strictEqual(result.code, 1, result.stderr);
      assert.match(result.stderr, /❌ stdout is closed/);
    });
  }

  await t.test('dispatch_workflow.js prints help and exits 1 on a bad argument', async () => {
    const help = await runScript('dispatch_workflow.js', ['--help'], { env: fixtures.env });
    assert.strictEqual(help.code, 0, help.stderr);
    assert.match(help.stdout, /Usage: dispatch_workflow\.js <workflow>/);
    const bad = await runScript('dispatch_workflow.js', ['ci.yml', '--bogus'], { env: fixtures.env });
    assert.strictEqual(bad.code, 1);
    assert.match(bad.stderr, /❌ Unknown option: --bogus/);
  });
});

test('github-ci CLI - view_run.js prints a run fetched from a fake GitHub API', async (t) => {
  const fixtures = await makeFixtures(t);
  const run = {
    id: 123,
    name: 'CI',
    display_title: 'Fix the build',
    run_number: 7,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'failure',
    event: 'push',
    head_branch: 'main',
    head_sha: 'abcdef1234567',
    actor: { login: 'dev' },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:05:00Z',
    html_url: 'https://github.com/octo/demo/actions/runs/123',
  };
  const job = {
    id: 9,
    name: 'build',
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 1,
    started_at: '2026-01-01T00:00:00Z',
    completed_at: '2026-01-01T00:01:05Z',
    html_url: 'https://github.com/octo/demo/actions/runs/123/job/9',
    steps: [{ number: 2, name: 'Test', conclusion: 'failure' }],
  };
  const routes = {
    'GET /repos/octo/demo/actions/runs/123': { body: run },
    'GET /repos/octo/demo/actions/runs/123/jobs': { body: { total_count: 1, jobs: [job] } },
  };
  const log = path.join(fixtures.dir, 'requests.log');
  const env = {
    ...fixtures.env,
    GH_TOKEN: 'test-token',
    FAKE_GITHUB_ROUTES: JSON.stringify(routes),
    FAKE_GITHUB_LOG: log,
  };
  const view = (args, extraEnv = {}) =>
    runScript('view_run.js', args, { env: { ...env, ...extraEnv }, preload: fixtures.fakeFetch });

  await t.test('--json prints the run and its jobs', async () => {
    const result = await view(['123', '-R', 'octo/demo', '--json']);
    assert.strictEqual(result.code, 0, result.stderr);
    const out = JSON.parse(result.stdout);
    assert.strictEqual(out.run.id, 123);
    assert.strictEqual(out.totalJobs, 1);
    assert.deepStrictEqual(out.jobs[0].failedSteps, [{ number: 2, name: 'Test', conclusion: 'failure' }]);
  });

  await t.test('a run URL sets the repository for the text output', async () => {
    // GH_REPO names another repository, so only the URL can lead to octo/demo.
    const result = await view(['https://github.com/octo/demo/actions/runs/123'], { GH_REPO: 'other/repo' });
    assert.strictEqual(result.code, 0, result.stderr);
    assert.match(result.stdout, /^Run: {6}CI #7 \(attempt 1\) \[id 123\]$/m);
    assert.match(result.stdout, /^Title: {4}Fix the build$/m);
    assert.match(result.stdout, /^ {2}X build \[id 9\] failure \(1m 5s\)$/m);
    assert.match(result.stdout, /Failed step #2: Test \(failure\)/);
  });

  await t.test('an API error is reported with the run and repository', async () => {
    const result = await view(['404', '-R', 'octo/demo']);
    assert.strictEqual(result.code, 1);
    assert.match(result.stderr, /❌ Error viewing workflow run 404 in octo\/demo: /);
  });

  await t.test('every request went to the fake API', async () => {
    const requests = (await fs.readFile(log, 'utf8')).trim().split('\n');
    assert.deepStrictEqual([...new Set(requests)].sort(), [
      'api.github.com GET /repos/octo/demo/actions/runs/123',
      'api.github.com GET /repos/octo/demo/actions/runs/123/jobs',
      'api.github.com GET /repos/octo/demo/actions/runs/404',
    ]);
  });
});

test('github-ci - parseRunRef rejects a zero run ID or attempt in a URL', () => {
  assert.strictEqual(parseRunRef('https://github.com/octo/demo/actions/runs/0'), null);
  assert.strictEqual(parseRunRef('https://github.com/octo/demo/actions/runs/5/attempts/0'), null);
  assert.deepStrictEqual(parseRunRef('https://github.com/octo/demo/actions/runs/5/attempts/2'), {
    runId: 5,
    owner: 'octo',
    repo: 'demo',
    attempt: 2,
  });
});

test('github-ci - resolveBranchTarget maps all, current, and a branch name', async (t) => {
  assert.strictEqual(await resolveBranchTarget('all'), undefined);
  assert.strictEqual(await resolveBranchTarget('release/v1'), 'release/v1');

  t.mock.method(sys, 'execFileAsync', async (cmd, args) => {
    assert.deepStrictEqual([cmd, ...args], ['git', 'branch', '--show-current']);
    return { stdout: 'topic\n' };
  });
  assert.strictEqual(await resolveBranchTarget('current'), 'topic');

  // A detached HEAD has no current branch, so every branch is listed
  sys.execFileAsync.mock.mockImplementation(async () => ({ stdout: '\n' }));
  assert.strictEqual(await resolveBranchTarget('current'), undefined);
});

test('github-ci - view_run.js argument and target edge cases', async (t) => {
  await t.test('-R= and --repo= set the repository', () => {
    assert.strictEqual(parseViewRunArgs(['123', '-R=octo/demo']).repo, 'octo/demo');
    assert.strictEqual(parseViewRunArgs(['--repo=octo/demo', '123']).repo, 'octo/demo');
  });

  await t.test('resolveRunTarget rejects an invalid run reference', () => {
    assert.throws(() => resolveRunTarget('abc'), /Invalid run ID or URL: 'abc'/);
  });
});

test('github-ci - formatViewRun output details', async (t) => {
  const run = {
    id: 5,
    name: 'CI',
    display_title: 'Bump deps',
    run_number: 3,
    status: 'completed',
    conclusion: 'failure',
    event: 'push',
    head_branch: 'main',
    head_sha: 'abc1234def',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:05:00Z',
    html_url: 'https://github.com/octo/demo/actions/runs/5',
  };

  await t.test('shows a title that differs from the workflow name, and a filter that matched no job', () => {
    const lines = formatViewRun({ run, jobs: [], totalJobs: 2 }).split('\n');
    assert.ok(lines.includes('Title:    Bump deps'), lines.join('\n'));
    assert.ok(lines.includes('Jobs (0 of 2 shown):'), lines.join('\n'));
    assert.ok(lines.includes('  (no matching jobs)'), lines.join('\n'));
  });

  await t.test('separates non-adjacent grep blocks with --', () => {
    const job = { id: 1, name: 'build', status: 'completed', conclusion: 'failure', steps: [] };
    const out = formatViewRun(
      {
        run: { ...run, display_title: 'CI' },
        jobs: [job],
        totalJobs: 1,
        logs: [
          {
            job,
            unavailable: false,
            totalLines: 10,
            matchCount: 2,
            truncated: false,
            entries: [
              { line: 2, text: 'error one', match: true },
              { separator: true },
              { line: 8, text: 'error two', match: true },
            ],
          },
        ],
      },
      { grep: 'error' },
    );
    const lines = out.split('\n');
    assert.ok(!lines.some((l) => l.startsWith('Title:')), out);
    assert.deepStrictEqual(lines.slice(-3), ['     2: error one', '--', '     8: error two']);
  });
});
