/**
 * Large (end-to-end) tests: install the product into a real GitHub sandbox
 * repository, open pull requests from a fork and wait for the real workflows.
 *
 * Opt-in. Requirements:
 *   CI_LARGE_SANDBOX_REPO  owner/name of a disposable repository whose Makefile
 *                          satisfies the contract and whose Actions are enabled
 *   CI_LARGE_SANDBOX_FORK  owner/name of a fork of it that the authenticated gh
 *                          user can push to (default: <gh user>/<name>)
 *   gh                     authenticated with repo and workflow scope
 *
 * Each test creates a branch and a draft pull request and removes both when
 * done. Fork workflow runs must not require manual approval in the sandbox.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isRetryableError, withRetry } from '../../lib/with-retry.js';

const GITHUB_DIR = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const INSTALL = path.join(GITHUB_DIR, 'ci', 'install.sh');
const UPSTREAM = process.env.CI_LARGE_SANDBOX_REPO || '';
const CHECK_TIMEOUT_MS = 45 * 60 * 1000;
const POLL_INTERVAL_MS = 30 * 1000;
// `gh pr checks` exits 1 when a check failed and 8 while checks are still pending.
const GH_CHECKS_FAILED = 1;
const GH_CHECKS_PENDING = 8;

/**
 * Runs a local command. A failure throws an error that carries the exit `status`, `stdout` and
 * `stderr`, so isRetryableError can classify a failed network command by its output.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, timeout?: number, okStatuses?: number[] }} [options]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function sh(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: options.timeout || 10 * 60 * 1000, cwd: options.cwd });
  if (res.error) {
    throw res.error;
  }
  const result = { status: res.status, stdout: res.stdout.trim(), stderr: res.stderr.trim() };
  if (!(options.okStatuses ?? [0]).includes(res.status)) {
    throw Object.assign(new Error(`${cmd} ${args.join(' ')} failed (${res.status}): ${result.stderr}`), result);
  }
  return result;
}

/**
 * Runs a command that talks to GitHub. Transient failures (isRetryableError: timeouts, resets,
 * 408/429/500/502/503/504, rate limits) are retried with exponential backoff starting at 3
 * seconds; any other failure throws at once.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, timeout?: number, okStatuses?: number[] }} [options]
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>}
 */
function remote(cmd, args, options = {}) {
  return withRetry(() => sh(cmd, args, options), {
    onRetry: ({ attempt, delayMs, error }) =>
      console.error(`retry ${attempt} of ${cmd} ${args[0]} in ${Math.round(delayMs)} ms: ${error.message}`),
  });
}

/** Runs a cleanup command with retries and reports, rather than throws, a final failure. */
async function bestEffort(cmd, args, options = {}) {
  try {
    await remote(cmd, args, options);
  } catch (err) {
    console.error(`cleanup failed: ${err.message}`);
  }
}

async function skipReason() {
  if (!UPSTREAM) {
    return 'CI_LARGE_SANDBOX_REPO is not set';
  }
  try {
    await remote('gh', ['auth', 'status']);
  } catch (err) {
    // A transient failure that outlasted the retries is an error, not a reason to skip.
    if (isRetryableError(err)) {
      throw err;
    }
    return `gh is not available or not authenticated: ${err.message}`;
  }
  return null;
}

const reason = await skipReason();

describe('pull request pipeline in a sandbox repository', { skip: reason || false }, () => {
  let workdir;
  let fork;
  const opened = [];

  before(async () => {
    const login = (await remote('gh', ['api', 'user', '-q', '.login'])).stdout;
    fork = process.env.CI_LARGE_SANDBOX_FORK || `${login}/${UPSTREAM.split('/')[1]}`;
    workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-large-'));
    // A failed clone can leave a partial checkout behind; start each attempt from an empty dir.
    await withRetry(() => {
      fs.rmSync(workdir, { recursive: true, force: true });
      fs.mkdirSync(workdir);
      return sh('gh', ['repo', 'clone', fork, workdir, '--', '--quiet']);
    });
    sh('git', ['remote', 'add', 'upstream', `https://github.com/${UPSTREAM}.git`], { cwd: workdir });
    await remote('git', ['fetch', '--quiet', 'upstream', 'main'], { cwd: workdir });
  });

  after(async () => {
    for (const { url, branch } of opened) {
      await bestEffort('gh', ['pr', 'close', url, '--comment', 'large self-test finished']);
      await bestEffort('git', ['push', '--quiet', 'origin', '--delete', branch], { cwd: workdir });
    }
    if (workdir) {
      fs.rmSync(workdir, { recursive: true, force: true });
    }
  });

  /**
   * Installs the product on a fresh branch, applies an optional change, opens a
   * draft PR and waits for its checks.
   * @param {string} label - Short name used in the branch and title
   * @param {(dir: string) => void} [mutate] - Extra change to commit
   * @returns {Promise<{ url: string, checks: { name: string, bucket: string }[] }>} Final check states
   */
  async function openPullRequest(label, mutate) {
    const branch = `ci-large-${label}-${Date.now()}`;
    sh('git', ['checkout', '--quiet', '-B', branch, 'upstream/main'], { cwd: workdir });
    // The sandbox satisfies the contract, so the install must succeed before any mutation.
    sh('bash', [INSTALL, workdir]);
    if (mutate) {
      mutate(workdir);
    }
    sh('git', ['add', '-A'], { cwd: workdir });
    sh('git', ['commit', '--quiet', '--allow-empty', '-m', `ci: large self-test ${label}`], { cwd: workdir });
    await remote('git', ['push', '--quiet', 'origin', branch], { cwd: workdir });
    const { stdout: url } = await remote('gh', [
      'pr',
      'create',
      '--repo',
      UPSTREAM,
      '--head',
      `${fork.split('/')[0]}:${branch}`,
      '--base',
      'main',
      '--draft',
      '--title',
      `ci: large self-test ${label}`,
      '--body',
      'Automated end-to-end test of the portable CI product. Closed automatically.',
    ]);
    opened.push({ url, branch });

    const deadline = Date.now() + CHECK_TIMEOUT_MS;
    let checks = [];
    while (Date.now() < deadline) {
      const res = await withRetry(() => {
        const r = sh('gh', ['pr', 'checks', url, '--json', 'name,bucket'], {
          okStatuses: [0, GH_CHECKS_FAILED, GH_CHECKS_PENDING],
        });
        // Exit 1 without output is an error, except before the first check is reported.
        if (r.status === GH_CHECKS_FAILED && !r.stdout && !/no checks reported/i.test(r.stderr)) {
          throw Object.assign(new Error(`gh pr checks failed (1): ${r.stderr}`), r);
        }
        return r;
      });
      checks = res.stdout ? JSON.parse(res.stdout) : [];
      if (checks.length > 0 && checks.every((c) => c.bucket !== 'pending')) {
        break;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    // Hitting the deadline must fail the test, not hand pending or missing checks to the caller.
    const pending = checks.filter((c) => c.bucket === 'pending').map((c) => c.name);
    if (checks.length === 0 || pending.length > 0) {
      throw new Error(
        `checks on ${url} did not finish within ${CHECK_TIMEOUT_MS / 60_000} min: ${
          checks.length === 0 ? 'no checks reported' : `pending ${pending.join(', ')}`
        }`,
      );
    }
    return { url, checks };
  }

  it('a compliant repository passes every pull request check', async () => {
    const { checks } = await openPullRequest('compliant');
    const names = checks.map((c) => c.name);
    // CI Self-Lint and CI Self-Test run in the CI-only shell (.github/ci/flake.nix), so they
    // passing in the CI container proves that shell builds there. Every job of pull_request.yaml
    // must report, so an installation that drops a gate fails here.
    const expectedChecks = [
      'Enforce Fork Contributions',
      'Interface Contract',
      'CI Self-Lint',
      'CI Self-Test',
      'Validate Action SHAs',
      'Validate Commit Message',
      'Scan for Secrets',
      'Lint',
      'Build',
      'Test (small)',
      'Test (medium)',
      'Dependency Check',
    ];
    for (const expected of expectedChecks) {
      assert.ok(
        names.some((n) => n.includes(expected)),
        `missing check "${expected}" in ${names.join(', ')}`,
      );
    }
    const failed = checks.filter((c) => c.bucket === 'fail').map((c) => c.name);
    assert.deepEqual(failed, []);
  });

  it('a repository that breaks the contract fails the contract check', async () => {
    const { checks } = await openPullRequest('broken-contract', (dir) => {
      // Renaming the rule removes the target (a leftover .PHONY entry is reported as a stub).
      const makefile = ['GNUmakefile', 'makefile', 'Makefile'].map((f) => path.join(dir, f)).find(fs.existsSync);
      fs.writeFileSync(makefile, fs.readFileSync(makefile, 'utf8').replace(/^test-small:/m, 'renamed-test-small:'));
    });
    const contract = checks.find((c) => c.name.includes('Interface Contract'));
    assert.ok(contract, 'contract check did not run');
    assert.equal(contract.bucket, 'fail');
  });
});
