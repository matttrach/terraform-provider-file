/**
 * Medium tests for .github/ci/install.sh: installs into throwaway git repos on
 * this machine and checks ownership boundaries, upgrades and idempotency.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { COMPLIANT_MAKEFILE, GITHUB_DIR, makeTempDir, removeDir, run, writeFiles, gitInit } from './helpers.js';

const INSTALL = path.join(GITHUB_DIR, 'ci', 'install.sh');

/** Manifest entries of the product under test. */
function manifestEntries() {
  return fs
    .readFileSync(path.join(GITHUB_DIR, 'ci', 'manifest.txt'), 'utf8')
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

function install(...args) {
  return run('bash', [INSTALL, ...args]);
}

describe('install.sh', () => {
  let target;

  beforeEach(() => {
    target = makeTempDir({ Makefile: COMPLIANT_MAKEFILE }, 'ci-install-');
    gitInit(target);
  });

  afterEach(() => {
    removeDir(target);
  });

  it('installs every manifest file into an empty repository and checks the contract', () => {
    const res = install(target);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /Contract satisfied/);
    for (const entry of manifestEntries()) {
      const src = path.join(GITHUB_DIR, entry);
      const dest = path.join(target, '.github', entry);
      assert.ok(fs.existsSync(dest), `missing ${entry}`);
      assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(src), `content differs: ${entry}`);
      assert.equal(fs.statSync(dest).mode & 0o111, fs.statSync(src).mode & 0o111, `mode differs: ${entry}`);
    }
  });

  it('reports missing recommended repository-owned files without creating them', () => {
    const res = install(target);
    assert.match(res.stdout, /recommended\): \.github\/CODEOWNERS/);
    assert.equal(fs.existsSync(path.join(target, '.github', 'CODEOWNERS')), false);
  });

  it('removes stale product files on upgrade but keeps repository-owned files', () => {
    writeFiles(target, {
      '.github/ci/manifest.txt': 'workflows/retired.yml\nworkflows/scripts/retired.js\nworkflows/old/only.yml\n',
      '.github/workflows/retired.yml': 'name: retired\n',
      '.github/workflows/scripts/retired.js': '// retired\n',
      '.github/workflows/old/only.yml': 'name: old\n',
      '.github/workflows/local-deploy.yml': 'name: local\n',
      '.github/CODEOWNERS': '* @example-org/team\n',
    });
    const res = install(target);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /removed workflows\/retired\.yml/);
    assert.equal(fs.existsSync(path.join(target, '.github/workflows/retired.yml')), false);
    assert.equal(fs.existsSync(path.join(target, '.github/workflows/scripts/retired.js')), false);
    assert.equal(fs.existsSync(path.join(target, '.github/workflows/old')), false, 'emptied dir is removed');
    assert.equal(fs.readFileSync(path.join(target, '.github/workflows/local-deploy.yml'), 'utf8'), 'name: local\n');
    assert.equal(fs.readFileSync(path.join(target, '.github/CODEOWNERS'), 'utf8'), '* @example-org/team\n');
  });

  it('overwrites locally modified product files', () => {
    install(target);
    const file = path.join(target, '.github/workflows/scripts/contract.mjs');
    fs.writeFileSync(file, '// local edit\n');
    const res = install(target);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /updated workflows\/scripts\/contract\.mjs/);
    assert.notEqual(fs.readFileSync(file, 'utf8'), '// local edit\n');
  });

  it('is idempotent', () => {
    assert.equal(install(target).status, 0);
    const res = install(target);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /0 added, 0 updated, 0 removed/);
  });

  it('--check-only reports changes and writes nothing', () => {
    const res = install(target, '--check-only');
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.match(res.stdout, /would add ci\/manifest\.txt/);
    assert.match(res.stdout, /\(check only\)/);
    assert.equal(fs.existsSync(path.join(target, '.github')), false);
  });

  it('installs files but exits 1 when the target Makefile breaks the contract', () => {
    fs.rmSync(path.join(target, 'Makefile'));
    const res = install(target);
    assert.equal(res.status, 1, res.stdout);
    assert.ok(fs.existsSync(path.join(target, '.github/ci/manifest.txt')));
    assert.match(res.stderr, /does not satisfy the interface contract/);
  });

  it('rejects unsafe or repository-owned entries in an installed manifest', () => {
    for (const bad of ['../outside.txt', 'workflows/local-deploy.yml', '/etc/passwd']) {
      writeFiles(target, { '.github/ci/manifest.txt': `${bad}\n` });
      const res = install(target);
      assert.equal(res.status, 2, `${bad}: ${res.stdout}`);
    }
  });

  it('rejects non-canonical aliases of repository-owned entries and leaves them in place', () => {
    const local = path.join(target, '.github/workflows/local-deploy.yml');
    for (const alias of [
      './workflows/local-deploy.yml',
      'workflows/./local-deploy.yml',
      'workflows//local-deploy.yml',
      'workflows/local-deploy.yml/',
    ]) {
      writeFiles(target, { '.github/ci/manifest.txt': `${alias}\n`, '.github/workflows/local-deploy.yml': 'local\n' });
      const res = install(target);
      assert.equal(res.status, 2, `${alias}: ${res.stdout}`);
      assert.match(res.stderr, /not a canonical relative path/, alias);
      assert.equal(fs.readFileSync(local, 'utf8'), 'local\n', alias);
    }
  });

  describe('symlinks in the target', () => {
    let outside;

    beforeEach(() => {
      outside = makeTempDir({ 'victim.txt': 'outside\n' }, 'ci-install-outside-');
    });

    afterEach(() => {
      removeDir(outside);
    });

    it('replaces a symlinked product file instead of writing through it', () => {
      install(target);
      const file = path.join(target, '.github/workflows/scripts/contract.mjs');
      const victim = path.join(outside, 'victim.txt');
      fs.rmSync(file);
      fs.symlinkSync(victim, file);
      const res = install(target);
      assert.equal(res.status, 0, res.stderr + res.stdout);
      assert.match(res.stdout, /updated workflows\/scripts\/contract\.mjs/);
      assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
      assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(GITHUB_DIR, 'workflows/scripts/contract.mjs')));
      assert.equal(fs.readFileSync(victim, 'utf8'), 'outside\n');
    });

    it('replaces a hardlinked product file instead of writing through it', () => {
      install(target);
      const file = path.join(target, '.github/workflows/scripts/contract.mjs');
      const victim = path.join(outside, 'victim.txt');
      fs.rmSync(file);
      fs.linkSync(victim, file);
      const res = install(target);
      assert.equal(res.status, 0, res.stderr + res.stdout);
      assert.match(res.stdout, /updated workflows\/scripts\/contract\.mjs/);
      assert.equal(fs.statSync(file).nlink, 1);
      assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(GITHUB_DIR, 'workflows/scripts/contract.mjs')));
      assert.equal(fs.readFileSync(victim, 'utf8'), 'outside\n');
    });

    it('replaces a dangling symlink without creating its target', () => {
      fs.mkdirSync(path.join(target, '.github/ci'), { recursive: true });
      const victim = path.join(outside, 'created.txt');
      fs.symlinkSync(victim, path.join(target, '.github/ci/CONTRACT.md'));
      const res = install(target);
      assert.equal(res.status, 0, res.stderr + res.stdout);
      assert.equal(fs.existsSync(victim), false);
      assert.equal(fs.lstatSync(path.join(target, '.github/ci/CONTRACT.md')).isSymbolicLink(), false);
    });

    it('refuses a symlinked parent directory and writes nothing', () => {
      fs.mkdirSync(path.join(target, '.github'), { recursive: true });
      fs.symlinkSync(outside, path.join(target, '.github/workflows'));
      const res = install(target);
      assert.equal(res.status, 2, res.stdout);
      assert.match(res.stderr, /refusing to write through a symlink: \.github\/workflows/);
      assert.deepEqual(fs.readdirSync(outside), ['victim.txt']);
      assert.equal(fs.existsSync(path.join(target, '.github/ci')), false, 'nothing is installed');
    });

    it('refuses a symlinked .github directory', () => {
      fs.symlinkSync(outside, path.join(target, '.github'));
      const res = install(target);
      assert.equal(res.status, 2, res.stdout);
      assert.deepEqual(fs.readdirSync(outside), ['victim.txt']);
    });
  });

  describe('symlinks in the source', () => {
    let source;

    // A copy of the product, installed into a throwaway repository, serves as the source.
    beforeEach(() => {
      source = makeTempDir({ Makefile: COMPLIANT_MAKEFILE }, 'ci-install-source-');
      gitInit(source);
      const res = install(source);
      assert.equal(res.status, 0, res.stderr + res.stdout);
    });

    afterEach(() => {
      removeDir(source);
    });

    const installFromSource = () => run('bash', [path.join(source, '.github/ci/install.sh'), target]);

    it('refuses a symlinked product file and writes nothing', () => {
      const file = path.join(source, '.github/workflows/scripts/contract.mjs');
      fs.renameSync(file, `${file}.real`);
      fs.symlinkSync(`${file}.real`, file);
      const res = installFromSource();
      assert.equal(res.status, 2, res.stdout);
      assert.match(
        res.stderr,
        /refusing to copy a symlink from the source: \.github\/workflows\/scripts\/contract\.mjs/,
      );
      assert.equal(fs.existsSync(path.join(target, '.github')), false, 'nothing is installed');
    });

    it('refuses a product file under a symlinked source directory', () => {
      const dir = path.join(source, '.github/workflows/scripts/lib');
      fs.renameSync(dir, `${dir}.real`);
      fs.symlinkSync(`${dir}.real`, dir);
      const res = installFromSource();
      assert.equal(res.status, 2, res.stdout);
      assert.match(res.stderr, /refusing to copy a symlink from the source: \.github\/workflows\/scripts\/lib$/m);
      assert.equal(fs.existsSync(path.join(target, '.github')), false, 'nothing is installed');
    });

    it('refuses a symlinked source .github directory', () => {
      const linked = makeTempDir({}, 'ci-install-linked-');
      try {
        fs.symlinkSync(path.join(source, '.github'), path.join(linked, '.github'));
        const res = run('bash', [path.join(linked, '.github/ci/install.sh'), target]);
        assert.equal(res.status, 2, res.stdout);
        assert.match(res.stderr, /refusing to copy a symlink from the source: \.github$/m);
        assert.equal(fs.existsSync(path.join(target, '.github')), false, 'nothing is installed');
      } finally {
        removeDir(linked);
      }
    });
  });

  it('rejects bad usage', () => {
    assert.equal(install().status, 2);
    assert.equal(install(target, '--bogus').status, 2);
    assert.equal(install(path.join(target, 'missing')).status, 2);
    assert.equal(install(path.dirname(GITHUB_DIR)).status, 2, 'source repository is not a valid target');
  });
});
