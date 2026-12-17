/**
 * Medium tests that execute inline workflow shell steps and the self-test
 * runner on this machine, without GitHub.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GITHUB_DIR, cleanEnv, makeTempDir, removeDir, run } from './helpers.js';

/**
 * Extracts the `run: |` block of a named step from a workflow file.
 * @param {string} workflow - File name under workflows/
 * @param {string} stepName - Value of the step's `name:`
 * @returns {string} The shell script
 */
export function extractRunBlock(workflow, stepName) {
  const lines = fs.readFileSync(path.join(GITHUB_DIR, 'workflows', workflow), 'utf8').split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${stepName}` || l.trim() === `- name: '${stepName}'`);
  assert.notEqual(start, -1, `step "${stepName}" not found in ${workflow}`);
  const runIndex = lines.findIndex((l, i) => i > start && /^\s+run: \|\s*$/.test(l));
  assert.notEqual(runIndex, -1, `step "${stepName}" has no run block`);
  const indent = lines[runIndex].search(/\S/);
  const body = [];
  for (const line of lines.slice(runIndex + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent) {
      break;
    }
    body.push(line);
  }
  const strip = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(strip)).join('\n');
}

describe('fork contribution enforcement (pull_request.yaml)', () => {
  const script = extractRunBlock('pull_request.yaml', 'Check Contribution Origin');
  const base = 'example-org/example-repo';
  const check = (env) => run('bash', ['-c', script], { env: cleanEnv({ BASE_REPO: base, ...env }) });

  it('allows pull requests from forks', () => {
    const res = check({ HEAD_REPO: 'octocat/example-repo', HEAD_REF: 'feature', ACTOR: 'octocat' });
    assert.equal(res.status, 0, res.stderr);
  });

  it('blocks branches pushed to the upstream repository', () => {
    const res = check({ HEAD_REPO: base, HEAD_REF: 'feature', ACTOR: 'octocat' });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /required to come from forks/);
  });

  it('allows the release bot branch only for the bot', () => {
    assert.equal(
      check({ HEAD_REPO: base, HEAD_REF: 'release-please--branches--main', ACTOR: 'github-actions[bot]' }).status,
      0,
    );
    const spoof = check({ HEAD_REPO: base, HEAD_REF: 'release-please--branches--main', ACTOR: 'octocat' });
    assert.equal(spoof.status, 1);
    assert.match(spoof.stderr, /Spoofing/);
  });

  it('allows dependabot branches only for dependabot', () => {
    assert.equal(check({ HEAD_REPO: base, HEAD_REF: 'dependabot/npm/x', ACTOR: 'dependabot[bot]' }).status, 0);
    const res = check({ HEAD_REPO: base, HEAD_REF: 'dependabot/npm/x', ACTOR: 'octocat' });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Only the Dependabot service/);
  });
});

describe('dependency check step (pull_request.yaml)', () => {
  const script = extractRunBlock('pull_request.yaml', 'make deps-check');

  it('rejects unsafe base refs before running make', () => {
    const res = run('bash', ['-c', script], { env: cleanEnv({ BASE_REF: 'main;touch /tmp/pwned' }) });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Unsafe characters/);
  });
});

describe('run_tests.sh', () => {
  const runner = path.join(GITHUB_DIR, 'ci', 'run_tests.sh');

  it('prints usage with --help', () => {
    const res = run('bash', [runner, '--help']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /Usage: \.github\/ci\/run_tests\.sh/);
  });

  it('rejects unknown suites with exit code 2', () => {
    const res = run('bash', [runner, 'huge']);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /unknown suite: huge/);
  });

  it('skips large tests unless a sandbox repository is configured', () => {
    const env = cleanEnv();
    delete env.CI_LARGE_SANDBOX_REPO;
    const res = run('bash', [runner, 'large'], { env });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /large: skipped/);
  });

  /** Runs `run_tests.sh large` with a stub gh whose `auth status` fails with `output`. */
  function runLargeWithFailingGh(output) {
    const dir = makeTempDir({}, 'ci-run-tests-gh-');
    try {
      const count = path.join(dir, 'count');
      fs.writeFileSync(
        path.join(dir, 'gh'),
        `#!/usr/bin/env bash\necho x >>'${count}'\necho '${output}' >&2\nexit 1\n`,
        { mode: 0o755 },
      );
      // retry_remote backs off with sleep; the stub keeps the test fast.
      fs.writeFileSync(path.join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      const env = cleanEnv({
        CI_LARGE_SANDBOX_REPO: 'example/sandbox',
        RETRY_MAX_ATTEMPTS: '2',
        PATH: `${dir}:${process.env.PATH}`,
      });
      const res = run('bash', [runner, 'large'], { env });
      const calls = fs.existsSync(count) ? fs.readFileSync(count, 'utf8').trim().split('\n').length : 0;
      return { ...res, calls };
    } finally {
      removeDir(dir);
    }
  }

  it('skips large tests when gh is not authenticated', () => {
    const res = runLargeWithFailingGh('You are not logged into any GitHub hosts.');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /large: skipped \(gh is not authenticated\)/);
    assert.equal(res.calls, 1);
  });

  it('retries a transient gh auth status failure and fails instead of skipping', () => {
    const res = runLargeWithFailingGh('HTTP 503: Service Unavailable');
    assert.equal(res.status, 1, res.stdout);
    assert.doesNotMatch(res.stdout, /skipped/);
    assert.match(res.stderr, /kept failing with a transient error/);
    assert.equal(res.calls, 2);
  });
});

describe('update-action-versions.sh --validate', () => {
  const script = path.join(GITHUB_DIR, 'workflows', 'scripts', 'update-action-versions.sh');
  const sha = 'a'.repeat(40);
  const workflow = [
    'jobs:',
    '  build:',
    '    steps:',
    '      # https://github.com/example/action/releases',
    `      - uses: example/action@${sha} # v1.0.0`,
    '',
  ].join('\n');

  /** Runs --validate in a temp repository with a stub gh whose body is `ghBody`. */
  function validate(ghBody) {
    const dir = makeTempDir({ '.github/workflows/ci.yml': workflow }, 'ci-action-versions-');
    const bin = makeTempDir({}, 'ci-action-versions-bin-');
    try {
      fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env bash\n${ghBody}\n`, { mode: 0o755 });
      // retry_remote backs off with sleep; the stub keeps the test fast.
      fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      const env = cleanEnv({ RETRY_MAX_ATTEMPTS: '2', PATH: `${bin}:${process.env.PATH}` });
      return run('bash', [script, '--validate'], { cwd: dir, env });
    } finally {
      removeDir(dir);
      removeDir(bin);
    }
  }

  it('passes when every pinned action is at its latest release', () => {
    const res = validate(`case "$2" in */releases/latest) echo v1.0.0 ;; */commits/*) echo ${sha} ;; esac`);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /Validation passed/);
  });

  it('fails when a release lookup fails instead of passing unchecked', () => {
    const res = validate("echo 'HTTP 404: Not Found' >&2\nexit 1");
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /Failed to get latest tag for example\/action/);
    assert.match(res.stderr, /Validation failed: 1 release lookup\(s\) failed/);
    assert.doesNotMatch(res.stderr, /Validation passed/);
  });
});

describe('secret scanning', () => {
  const hasGitleaks = run('bash', ['-c', 'command -v gitleaks']).status === 0;

  it('reports a committed credential', { skip: !hasGitleaks && 'gitleaks not installed' }, () => {
    // Assembled at runtime so this file does not trip the scanner itself.
    const key = ['AKIA', 'Z7Q3', 'XKLM', 'P2RT', 'W4VB'].join('');
    const dir = makeTempDir({ 'config.env': `AWS_ACCESS_KEY_ID=${key}\n` }, 'ci-gitleaks-');
    try {
      const res = run('gitleaks', ['detect', '--no-banner', '--no-git', '--source', dir]);
      assert.equal(res.status, 1, res.stdout + res.stderr);
    } finally {
      removeDir(dir);
    }
  });
});
