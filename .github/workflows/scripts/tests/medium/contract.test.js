import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { COMPLIANT_MAKEFILE, REPO_ROOT, cleanEnv, makeTempDir, removeDir, run, runContract } from './helpers.js';

/**
 * Builds a fixture repository and runs `contract.mjs check` against it.
 * @param {Record<string, string>} files - Fixture files
 * @param {string[]} [extraArgs] - Additional CLI arguments
 * @param {object} [env] - Environment for the checker
 */
function checkFixture(files, extraArgs = [], env) {
  const dir = makeTempDir(files, 'ci-contract-');
  try {
    return runContract(['check', '--dir', dir, ...extraArgs], env);
  } finally {
    removeDir(dir);
  }
}

test('contract check against fixture repositories', async (t) => {
  await t.test('a compliant repository passes and writes workflow outputs', () => {
    const dir = makeTempDir({ GNUmakefile: COMPLIANT_MAKEFILE });
    const outputs = path.join(dir, 'outputs.txt');
    try {
      const res = runContract(['check', '--dir', dir, '--github-output', outputs]);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.match(res.stdout, /Contract satisfied/);
      const written = fs.readFileSync(outputs, 'utf8');
      assert.match(written, /^contract_version=1$/m);
      assert.match(written, /^product_paths=src\/$/m);
      assert.match(written, /^aws_role_duration_seconds=3600$/m);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('a lowercase Makefile name is accepted', () => {
    const res = checkFixture({ Makefile: COMPLIANT_MAKEFILE });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  });

  await t.test('a missing target is a violation naming the target', () => {
    const makefile = COMPLIANT_MAKEFILE.replace('deps-check:\n\t@echo deps\n', '').replace(' deps-check\n', '\n');
    const res = checkFixture({ GNUmakefile: makefile });
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /FAIL make deps-check - not defined/);
  });

  await t.test('a stub target with no recipe or prerequisites is a violation', () => {
    const makefile = COMPLIANT_MAKEFILE.replace('deps-check:\n\t@echo deps\n', 'deps-check:\n');
    const res = checkFixture({ GNUmakefile: makefile });
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /FAIL make deps-check - has no recipe or prerequisites/);
  });

  await t.test('ci-config with prerequisites is a violation and nothing is built', () => {
    const makefile = COMPLIANT_MAKEFILE.replace('ci-config:\n', 'ci-config: build\n').replace(
      'build:\n\t@echo build\n',
      'build:\n\ttouch build-ran\n',
    );
    const dir = makeTempDir({ GNUmakefile: makefile });
    try {
      const res = runContract(['check', '--dir', dir]);
      assert.strictEqual(res.status, 1, res.stdout + res.stderr);
      assert.match(res.stdout, /FAIL make ci-config - must not have prerequisites/);
      assert.strictEqual(fs.existsSync(path.join(dir, 'build-ran')), false);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('aggregate targets and target-specific variables are accepted', () => {
    const makefile = COMPLIANT_MAKEFILE.replace(
      'test-large:\n\t@echo large\n',
      'test-large: export IDENTIFIER := $(or $(IDENTIFIER),$(CI_RUN_ID))\ntest-large: e2e\ne2e:\n\t@echo e2e\n',
    );
    const res = checkFixture({ GNUmakefile: makefile });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  });

  await t.test('probing the targets runs no recipes, not even recursive make lines', () => {
    const makefile = COMPLIANT_MAKEFILE.replace(
      'lint:\n\t@echo lint\n',
      'lint:\n\t+touch plus-ran\n\t$(MAKE) -C . sub\nsub:\n\ttouch sub-ran\n',
    );
    const dir = makeTempDir({ GNUmakefile: makefile });
    try {
      const res = runContract(['check', '--dir', dir]);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.strictEqual(fs.existsSync(path.join(dir, 'plus-ran')), false);
      assert.strictEqual(fs.existsSync(path.join(dir, 'sub-ran')), false);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('inherited MAKEFLAGS do not change the result', () => {
    const res = checkFixture({ GNUmakefile: COMPLIANT_MAKEFILE }, [], cleanEnv({ MAKEFLAGS: 'n', MAKELEVEL: '3' }));
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  });

  await t.test('inherited MAKEFILES, GNUMAKEFLAGS and MAKEOVERRIDES do not change the result', () => {
    const injected = makeTempDir({ 'injected.mk': '$(error injected makefile was loaded)\n' }, 'ci-contract-inject-');
    try {
      const env = cleanEnv({
        MAKEFILES: path.join(injected, 'injected.mk'),
        GNUMAKEFLAGS: '-n',
        MAKEOVERRIDES: 'CI_INJECTED=1',
      });
      const res = checkFixture({ GNUmakefile: COMPLIANT_MAKEFILE }, [], env);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.doesNotMatch(res.stdout + res.stderr, /injected makefile/);
    } finally {
      removeDir(injected);
    }
  });

  await t.test('a malformed or unknown ci-config line is a violation', () => {
    const makefile = COMPLIANT_MAKEFILE.replace(
      "\t@echo 'CI_PRODUCT_PATHS=src/'",
      "\t@echo 'not a pair'\n\t@echo 'CI_SURPRISE=1'",
    );
    const res = checkFixture({ GNUmakefile: makefile });
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /expected KEY=VALUE/);
    assert.match(res.stdout, /CI_SURPRISE: unknown key/);
  });

  await t.test('a failing ci-config recipe is a violation', () => {
    const makefile = COMPLIANT_MAKEFILE.replace("\t@echo 'CI_CONTRACT_VERSION=1'", '\t@exit 3');
    const res = checkFixture({ GNUmakefile: makefile });
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /make ci-config exited 2/);
  });

  await t.test('a repository without a Makefile is a violation', () => {
    const res = checkFixture({ 'README.md': '# nothing\n' });
    assert.strictEqual(res.status, 1);
    assert.match(res.stdout, /no makefile/);
  });

  await t.test('--json prints a machine-readable result', () => {
    const res = checkFixture({ GNUmakefile: COMPLIANT_MAKEFILE }, ['--json']);
    assert.strictEqual(res.status, 0);
    const parsed = JSON.parse(res.stdout);
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.config.CI_CONTRACT_VERSION, '1');
  });

  await t.test('bad usage is an environment error (exit 2)', () => {
    const res = runContract(['frobnicate']);
    assert.strictEqual(res.status, 2);
  });

  await t.test('an unknown argument or a flag without its value is an environment error', () => {
    const unknown = runContract(['check', '--verbose']);
    assert.strictEqual(unknown.status, 2);
    assert.match(unknown.stderr, /unknown argument: --verbose/);
    const noValue = runContract(['check', '--dir']);
    assert.strictEqual(noValue.status, 2);
    assert.match(noValue.stderr, /--dir needs a value/);
  });
});

test('contract config prints the effective configuration', async (t) => {
  await t.test('a compliant repository prints KEY=value lines', () => {
    const dir = makeTempDir({ GNUmakefile: COMPLIANT_MAKEFILE });
    try {
      const res = runContract(['config', '--dir', dir]);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.match(res.stdout, /^CI_CONTRACT_VERSION=1$/m);
      assert.match(res.stdout, /^CI_PRODUCT_PATHS=src\/$/m);
    } finally {
      removeDir(dir);
    }
  });

  await t.test('a violating repository prints the report instead and exits 1', () => {
    const dir = makeTempDir({ 'README.md': '# nothing\n' });
    try {
      const res = runContract(['config', '--dir', dir]);
      assert.strictEqual(res.status, 1);
      assert.match(res.stdout, /Contract violated/);
      assert.doesNotMatch(res.stdout, /^CI_CONTRACT_VERSION=/m);
    } finally {
      removeDir(dir);
    }
  });
});

test('a broken make is an environment error, not a contract violation', async (t) => {
  await t.test('make is not on PATH', () => {
    const empty = makeTempDir({}, 'ci-nomake-');
    const dir = makeTempDir({ GNUmakefile: COMPLIANT_MAKEFILE });
    try {
      const res = runContract(['check', '--dir', dir], { PATH: empty, HOME: empty, LC_ALL: 'C' });
      assert.strictEqual(res.status, 2, res.stdout + res.stderr);
      assert.match(res.stderr, /could not run make/);
    } finally {
      removeDir(dir);
      removeDir(empty);
    }
  });

  await t.test('make prints no database', () => {
    const bin = makeTempDir({ make: '#!/bin/sh\necho "make: unsupported" >&2\nexit 0\n' }, 'ci-fakemake-');
    fs.chmodSync(path.join(bin, 'make'), 0o755);
    const dir = makeTempDir({ GNUmakefile: COMPLIANT_MAKEFILE });
    try {
      const res = runContract(['check', '--dir', dir], { PATH: bin, HOME: bin, LC_ALL: 'C' });
      assert.strictEqual(res.status, 2, res.stdout + res.stderr);
      assert.match(res.stderr, /make did not print a database:\nmake: unsupported/);
    } finally {
      removeDir(dir);
      removeDir(bin);
    }
  });
});

test('the host repository satisfies the contract with only make and bash on PATH', () => {
  // ci-config runs on a bare runner before the toolchain exists (see CONTRACT.md).
  const bin = makeTempDir({}, 'ci-minpath-');
  try {
    for (const tool of ['make', 'bash', 'sh']) {
      const which = run('bash', ['-c', `command -v ${tool}`]);
      assert.strictEqual(which.status, 0, `${tool} must be installed to run this test`);
      fs.symlinkSync(which.stdout.trim(), path.join(bin, tool));
    }
    const env = { PATH: bin, HOME: bin, LC_ALL: 'C' };
    const res = runContract(['check', '--dir', REPO_ROOT], env);
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  } finally {
    removeDir(bin);
  }
});
