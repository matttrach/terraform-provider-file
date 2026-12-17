import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, SCRIPTS_DIR, cleanEnv, gitInit, makeTempDir, removeDir, run } from './helpers.js';

const script = (name) => path.join(SCRIPTS_DIR, name);

test('nix-run.sh runs the command directly inside an existing nix shell', () => {
  const res = run('bash', [script('nix-run.sh'), 'bash', '-c', 'echo "args:$*"; exit 4', '_', 'a b'], {
    env: cleanEnv({ IN_NIX_SHELL: 'pure' }),
  });
  assert.strictEqual(res.status, 4);
  assert.strictEqual(res.stdout.trim(), 'args:a b');
});

test('nix-run.sh shell selection (--dry-run)', async (t) => {
  const ciFlake = `path:${path.resolve(SCRIPTS_DIR, '..', '..', 'ci')}`;
  /** Runs nix-run.sh --dry-run; a trailing object argument is extra environment. */
  const dryRun = (cwd, ...args) => {
    const extraEnv = typeof args.at(-1) === 'object' ? args.pop() : {};
    const env = cleanEnv({ NIX_BIN: '/opt/nix/bin/nix' });
    delete env.IN_NIX_SHELL;
    delete env.CI_NIX_SHELL;
    Object.assign(env, extraEnv);
    const res = run('bash', [script('nix-run.sh'), '--dry-run', ...args], { cwd, env });
    assert.strictEqual(res.status, 0, res.stderr);
    const out = Object.fromEntries(
      res.stdout
        .trim()
        .split('\n')
        .map((l) => l.split(/: (.*)/s).slice(0, 2)),
    );
    return { ...out, raw: res.stdout };
  };

  const cases = [
    {
      name: 'a .dev/flake.nix layers the "ci" output',
      files: { '.dev/flake.nix': '{}\n' },
      repo: (d) => `${d}/.dev#ci`,
    },
    { name: 'a root flake.nix layers its default shell', files: { 'flake.nix': '{}\n' }, repo: (d) => d },
    { name: 'no flake uses the CI shell alone', files: { 'README.md': 'x\n' }, repo: () => 'none' },
  ];
  for (const c of cases) {
    await t.test(c.name, () => {
      const dir = makeTempDir(c.files);
      try {
        const real = fs.realpathSync(dir);
        const out = dryRun(real, 'make', 'lint');
        assert.strictEqual(out['ci-shell'], ciFlake);
        assert.strictEqual(out['repo-shell'], c.repo(real));
        const outer = `/opt/nix/bin/nix develop ${ciFlake}`;
        assert.ok(out.command.startsWith(outer), out.command);
        if (c.repo(real) !== 'none') {
          // The repository shell is nested inside the CI shell, so its tools come first on PATH.
          assert.ok(out.command.indexOf(`develop ${c.repo(real)} `) > outer.length, out.command);
        }
        assert.ok(out.command.endsWith('--command make lint'), out.command);
      } finally {
        removeDir(dir);
      }
    });
  }

  await t.test('--ci-only skips the repository shell', () => {
    const dir = makeTempDir({ '.dev/flake.nix': '{}\n' });
    try {
      const out = dryRun(fs.realpathSync(dir), '--ci-only', 'gitleaks', 'detect');
      assert.strictEqual(out['repo-shell'], 'none');
      assert.strictEqual(out.marker, 'CI_NIX_SHELL=ci');
      assert.strictEqual((out.command.match(/ develop /g) || []).length, 1);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('the layered shells are marked ci+repo', () => {
    const dir = makeTempDir({ '.dev/flake.nix': '{}\n' });
    try {
      assert.strictEqual(dryRun(fs.realpathSync(dir), 'make', 'lint').marker, 'CI_NIX_SHELL=ci+repo');
    } finally {
      removeDir(dir);
    }
  });

  // --ci-only must not run in a shell that may hold repository tools.
  for (const marker of [undefined, 'ci+repo']) {
    await t.test(`--ci-only enters the CI shell inside a Nix shell marked ${marker ?? '(none)'}`, () => {
      const out = dryRun(REPO_ROOT, '--ci-only', 'gitleaks', 'detect', {
        IN_NIX_SHELL: 'impure',
        ...(marker ? { CI_NIX_SHELL: marker } : {}),
      });
      assert.strictEqual(out['ci-shell'], ciFlake, out.raw);
      assert.strictEqual(out['repo-shell'], 'none');
    });
  }

  await t.test('--ci-only runs directly inside the CI-only shell', () => {
    const out = dryRun(REPO_ROOT, '--ci-only', 'gitleaks', 'detect', { IN_NIX_SHELL: 'impure', CI_NIX_SHELL: 'ci' });
    assert.strictEqual(out.direct, 'already in a Nix shell');
  });

  await t.test('arguments are passed through with their quoting', () => {
    const out = dryRun(REPO_ROOT, '--ci-only', 'bash', '-c', 'echo "a b"; exit 3');
    assert.ok(out.command.endsWith(`--command bash -c echo\\ \\"a\\ b\\"\\;\\ exit\\ 3`), out.command);
  });
});

test('release tag helpers', async (t) => {
  await t.test('create-local-tag.sh normalises the v prefix and is idempotent', () => {
    const dir = makeTempDir({ 'README.md': 'x\n' });
    try {
      const git = gitInit(dir);
      let res = run('bash', [script('create-local-tag.sh'), '1.2.3'], { cwd: dir });
      assert.strictEqual(res.status, 0, res.stderr);
      res = run('bash', [script('create-local-tag.sh'), 'v1.2.3'], { cwd: dir });
      assert.strictEqual(res.status, 0, res.stderr);
      assert.match(res.stdout, /already exists/);
      assert.strictEqual(git('tag', '--list'), 'v1.2.3');
    } finally {
      removeDir(dir);
    }
  });

  await t.test('create-local-tag.sh requires a version', () => {
    const res = run('bash', [script('create-local-tag.sh')], { env: cleanEnv({ VERSION: '' }) });
    assert.strictEqual(res.status, 1);
  });

  const cases = [
    ['rc', 'v1.0.0-rc.1', 0],
    ['rc', 'v1.0.0', 1],
    ['release', 'v1.0.0', 0],
    ['release', 'v1.0.0-rc.1', 1],
    ['other', 'v1.0.0', 1],
  ];
  for (const [type, tag, expected] of cases) {
    await t.test(`validate-tag.sh ${type} ${tag} exits ${expected}`, () => {
      const res = run('bash', [script('validate-tag.sh')], { env: cleanEnv({ EXPECTED_TYPE: type, TAG: tag }) });
      assert.strictEqual(res.status, expected, res.stdout + res.stderr);
    });
  }
});

test('prepare-release-dir.sh', async (t) => {
  await t.test('fetches the origin tags and tags HEAD of the checked-out tag directory', () => {
    const workspace = makeTempDir({ 'tags/v2.0.0/README.md': 'x\n' });
    const tagDir = path.join(workspace, 'tags', 'v2.0.0');
    const origin = path.join(workspace, 'origin.git');
    try {
      const git = gitInit(tagDir);
      git('init', '-q', '--bare', origin);
      git('remote', 'add', 'origin', origin);
      git('tag', 'v1.0.0');
      git('push', '-q', 'origin', 'v1.0.0');
      git('tag', '-d', 'v1.0.0');
      const res = run('bash', [script('prepare-release-dir.sh')], {
        cwd: workspace,
        env: cleanEnv({ WORKSPACE: workspace, TAG: 'v2.0.0' }),
      });
      assert.strictEqual(res.status, 0, res.stderr);
      assert.strictEqual(git('tag', '--points-at', 'HEAD'), 'v1.0.0\nv2.0.0');
    } finally {
      removeDir(workspace);
    }
  });

  await t.test('fails without tagging when the tag fetch fails', () => {
    const workspace = makeTempDir({ 'tags/v2.0.0/README.md': 'x\n' });
    const tagDir = path.join(workspace, 'tags', 'v2.0.0');
    try {
      const git = gitInit(tagDir);
      git('remote', 'add', 'origin', path.join(workspace, 'missing.git'));
      const res = run('bash', [script('prepare-release-dir.sh')], {
        cwd: workspace,
        env: cleanEnv({ WORKSPACE: workspace, TAG: 'v2.0.0' }),
      });
      assert.notStrictEqual(res.status, 0, res.stdout);
      assert.strictEqual(git('tag', '--list'), '');
    } finally {
      removeDir(workspace);
    }
  });
});

test('cspellSpellCheck pipes the subject through nix-run.sh --ci-only cspell', async (t) => {
  const { cspellSpellCheck } = await import('../../validate-commit-message.js');
  /** A workspace whose nix-run.sh is a stub with the given body. */
  const workspaceWith = (body, prefix) => {
    const dir = makeTempDir({ '.github/workflows/scripts/nix-run.sh': `#!/bin/sh\n${body}` }, prefix);
    fs.chmodSync(path.join(dir, '.github/workflows/scripts/nix-run.sh'), 0o755);
    return dir;
  };

  await t.test('runs without a shell, so spaces and metacharacters in the workspace are inert', () => {
    const dir = workspaceWith('cat\n', 'ci medium; touch pwned; ');
    try {
      assert.strictEqual(cspellSpellCheck('fix: typo', { GITHUB_WORKSPACE: dir }), 'fix: typo');
      assert.strictEqual(fs.existsSync(path.join(process.cwd(), 'pwned')), false);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('returns the trimmed stdout of the stub', () => {
    const dir = workspaceWith('printf "args=%s\\n" "$*"; cat; printf "\\n\\n"\n');
    try {
      assert.strictEqual(
        cspellSpellCheck('fix: teh typo', { GITHUB_WORKSPACE: dir }),
        'args=--ci-only cspell stdin --quiet --words-only\nfix: teh typo',
      );
    } finally {
      removeDir(dir);
    }
  });

  await t.test('returns the misspelled words when cspell exits 1 with findings', () => {
    const dir = workspaceWith('cat >/dev/null; printf "teh\\\\n"; exit 1\n');
    try {
      assert.strictEqual(cspellSpellCheck('fix: teh typo', { GITHUB_WORKSPACE: dir }), 'teh');
    } finally {
      removeDir(dir);
    }
  });

  await t.test('throws when cspell exits 1 without findings', () => {
    const dir = workspaceWith('cat >/dev/null; exit 1\n');
    try {
      assert.throws(() => cspellSpellCheck('fix: x', { GITHUB_WORKSPACE: dir }), /Command failed/);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('throws when cspell cannot run', () => {
    const dir = workspaceWith('exit 127\n');
    try {
      assert.throws(() => cspellSpellCheck('fix: x', { GITHUB_WORKSPACE: dir }), /Command failed/);
    } finally {
      removeDir(dir);
    }
  });
});
