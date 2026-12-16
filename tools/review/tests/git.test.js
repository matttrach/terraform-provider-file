import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';
import { runCommand } from '../lib/exec.js';
import { collectChanges, diffWithoutExcluded, listTrackedFiles, unquotePath, withoutExcluded } from '../lib/git.js';
import { fakeGit } from './fixtures.js';

describe('collectChanges', () => {
  test('diffs the working tree against the merge base and lists untracked files', async () => {
    const { run, calls } = fakeGit({
      'merge-base origin/main HEAD': 'abc123\n',
      'diff --no-color --no-ext-diff --find-renames abc123': 'diff --git a/x b/x\n',
      'diff --no-color --find-renames --name-status abc123': 'M\tx\nA\ty  \n\n',
      'ls-files --others --exclude-standard': 'new.go\nplans/secret.md\n',
    });
    const changes = await collectChanges({ root: '/repo', base: 'origin/main', exclude: ['plans/'], run });
    assert.deepEqual(changes, {
      base: 'origin/main',
      mergeBase: 'abc123',
      diff: 'diff --git a/x b/x\n',
      files: ['M\tx', 'A\ty'],
      untracked: ['new.go'],
    });
    assert.ok(calls.every((c) => c.command === 'git' && c.cwd === '/repo'));
  });

  test('reports git failures', async () => {
    const { run } = fakeGit({});
    await assert.rejects(
      collectChanges({ root: '/repo', base: 'nope', run }),
      /git merge-base nope HEAD failed \(exit 128\): fatal: unexpected merge-base nope HEAD/,
    );
  });

  test('leaves excluded tracked files and moves out of them out of the diff and the file list', async () => {
    const kept = 'diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n';
    const excluded =
      'diff --git a/plans/p.md b/plans/p.md\nindex 1..2 100644\n--- a/plans/p.md\n+++ b/plans/p.md\n@@ -1 +1 @@\n-a\n+b\n';
    const { run } = fakeGit({
      'merge-base origin/main HEAD': 'abc123\n',
      'diff --no-color --no-ext-diff --find-renames abc123': kept + excluded,
      'diff --no-color --find-renames --name-status abc123':
        'M\tx\nM\tplans/p.md\nR090\tplans/old.md\tdocs/new.md\nC100\tdocs/a.md\tplans/b.md\nR100\t.gemini/a.md\tdocs/a.md\n',
      'ls-files --others --exclude-standard': '.gemini/x.md\nnew.go\n',
    });
    const changes = await collectChanges({
      root: '/repo',
      base: 'origin/main',
      exclude: ['plans/'],
      context: ['.gemini/'],
      run,
    });
    assert.equal(changes.diff, kept);
    assert.deepEqual(changes.files, ['M\tx', 'R100\t.gemini/a.md\tdocs/a.md']);
    assert.deepEqual(changes.untracked, ['new.go']);
  });
});

describe('collectChanges with the real git', () => {
  test('pairs a move out of an excluded path even when the repository turns diff.renames off', async () => {
    const root = await mkdtemp(join(tmpdir(), 'review-git-'));
    const git = async (...args) => {
      const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];
      const result = await runCommand('git', [...identity, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root });
      assert.equal(result.code, 0, result.stderr);
    };
    try {
      await git('init', '--quiet', '--initial-branch=main');
      await git('config', 'diff.renames', 'false');
      await mkdir(join(root, 'secrets'));
      await writeFile(join(root, 'secrets', 'key.txt'), 'excluded content\n');
      await git('add', '.');
      await git('commit', '--quiet', '-m', 'base');
      await mkdir(join(root, 'public'));
      await git('mv', 'secrets/key.txt', 'public/key.txt');
      const changes = await collectChanges({ root, base: 'main', exclude: ['secrets/'] });
      assert.equal(changes.diff, '');
      assert.deepEqual(changes.files, []);
      assert.deepEqual(changes.untracked, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('diffWithoutExcluded', () => {
  const section = (header, ...lines) => [header, ...lines].join('\n') + '\n';

  test('returns the diff unchanged without prefixes', () => {
    assert.equal(diffWithoutExcluded('anything', []), 'anything');
    assert.equal(diffWithoutExcluded('anything', [], []), 'anything');
  });

  test('drops sections by their ---/+++ paths, including added and deleted files', () => {
    const added = section(
      'diff --git a/plans/n b/plans/n',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/plans/n',
      '@@ -0,0 +1 @@',
      '+x',
    );
    const deleted = section(
      'diff --git a/plans/d b/plans/d',
      'deleted file mode 100644',
      '--- a/plans/d',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '--- a/kept',
    );
    const spaced = section(
      'diff --git a/plans/a b b/plans/a b',
      '--- a/plans/a b\t',
      '+++ b/plans/a b\t',
      '@@ -1 +1 @@',
    );
    const kept = section('diff --git a/k b/k', '--- a/k', '+++ b/k', '@@ -1 +1 @@', '--- a/plans/x');
    assert.equal(diffWithoutExcluded(added + deleted + spaced + kept, ['plans/']), kept);
  });

  test('drops a rename or copy with any excluded path, even when the other path is not excluded', () => {
    // Moving a secret out of an excluded path, with edits, would otherwise send its old content.
    const out = section(
      'diff --git a/plans/.env b/review.md',
      'similarity index 90%',
      'rename from plans/.env',
      'rename to review.md',
      'index 1..2 100644',
      '--- a/plans/.env',
      '+++ b/review.md',
      '@@ -1 +1 @@',
      '-TOKEN=secret',
      '+notes',
    );
    const into = section('diff --git a/a b/plans/a', 'similarity index 100%', 'copy from a', 'copy to plans/a');
    const within = section(
      'diff --git a/plans/a b/plans/b',
      'similarity index 100%',
      'rename from plans/a',
      'rename to plans/b',
    );
    const kept = section('diff --git a/k b/k', '--- a/k', '+++ b/k', '@@ -1 +1 @@');
    assert.equal(diffWithoutExcluded(out + into + within + kept, ['plans/']), kept);
  });

  test('keeps a rename out of a context path, and drops one with only context paths', () => {
    const out = section(
      'diff --git a/.gemini/a b/docs/a',
      'similarity index 100%',
      'rename from .gemini/a',
      'rename to docs/a',
    );
    const within = section(
      'diff --git a/.gemini/a b/.gemini/b',
      'similarity index 100%',
      'rename from .gemini/a',
      'rename to .gemini/b',
    );
    assert.equal(diffWithoutExcluded(out + within, [], ['.gemini/']), out);
  });

  test('reads the path from the diff --git line of a section without ---/+++ lines', () => {
    const mode = section('diff --git a/plans/m b/plans/m', 'old mode 100644', 'new mode 100755');
    const binary = section('diff --git a/k.png b/k.png', 'Binary files a/k.png and b/k.png differ');
    const quoted = section(
      'diff --git "a/plans/\\303\\251" "b/plans/\\303\\251"',
      'old mode 100644',
      'new mode 100755',
    );
    const quotedKept = section('diff --git "a/k\\303\\251" "b/k\\303\\251"', 'old mode 100644', 'new mode 100755');
    const odd = section('diff --git a/plans/x b/plans/y', 'old mode 100644', 'new mode 100755');
    const oddQuoted = section('diff --git "a/plans/x" "b/plans/y"', 'old mode 100644', 'new mode 100755');
    assert.equal(
      diffWithoutExcluded(mode + binary + quoted + quotedKept + odd + oddQuoted, ['plans/']),
      binary + quotedKept + odd + oddQuoted,
    );
  });

  test('decodes quoted paths in the ---/+++ and rename lines', () => {
    const edited = section(
      'diff --git "a/plans/\\303\\251.txt" "b/plans/\\303\\251.txt"',
      'index 1..2 100644',
      '--- "a/plans/\\303\\251.txt"',
      '+++ "b/plans/\\303\\251.txt"',
      '@@ -1 +1 @@',
    );
    const renamed = section(
      'diff --git "a/plans/\\303\\251" "b/plans/tab\\there"',
      'similarity index 100%',
      'rename from "plans/\\303\\251"',
      'rename to "plans/tab\\there"',
    );
    const kept = section(
      'diff --git "a/docs/\\303\\251.txt" "b/docs/\\303\\251.txt"',
      '--- "a/docs/\\303\\251.txt"',
      '+++ "b/docs/\\303\\251.txt"',
      '@@ -1 +1 @@',
    );
    assert.equal(diffWithoutExcluded(edited + renamed + kept, ['plans/']), kept);
  });
});

describe('unquotePath', () => {
  test('returns an unquoted path unchanged', () => {
    assert.equal(unquotePath('plans/a b'), 'plans/a b');
    assert.equal(unquotePath('"'), '"');
    assert.equal(unquotePath('"plans'), '"plans');
  });

  test('decodes octal UTF-8 bytes and C-style escapes', () => {
    assert.equal(unquotePath('"plans/\\303\\251.txt"'), 'plans/é.txt');
    assert.equal(unquotePath('"a\\tb\\nc\\"d\\\\e\\a\\b\\v\\f\\r"'), 'a\tb\nc"d\\e\x07\b\v\f\r');
    assert.equal(unquotePath('"é \\q"'), 'é q');
    assert.equal(unquotePath('"\\12x"'), '12x');
    assert.equal(unquotePath('"x\\"'), 'x\\');
  });
});

describe('collectChanges with quoted paths', () => {
  test('leaves excluded quoted paths out of the file and untracked lists', async () => {
    const { run } = fakeGit({
      'merge-base origin/main HEAD': 'abc123\n',
      'diff --no-color --no-ext-diff --find-renames abc123': '',
      'diff --no-color --find-renames --name-status abc123': 'M\t"plans/\\303\\251"\nM\t"docs/\\303\\251"\n',
      'ls-files --others --exclude-standard': '"plans/\\303\\251.md"\n"new\\303\\251.go"\n',
    });
    const changes = await collectChanges({ root: '/repo', base: 'origin/main', exclude: ['plans/'], run });
    assert.deepEqual(changes.files, ['M\t"docs/\\303\\251"']);
    assert.deepEqual(changes.untracked, ['newé.go']);
  });
});

describe('listTrackedFiles', () => {
  test('lists tracked files without excluded prefixes', async () => {
    const { run } = fakeGit({ 'ls-files': 'a.go\n.gemini/x.md\nb/c.go\n' });
    assert.deepEqual(await listTrackedFiles({ root: '/repo', exclude: ['.gemini/'], run }), ['a.go', 'b/c.go']);
    assert.deepEqual(await listTrackedFiles({ root: '/repo', run }), ['a.go', '.gemini/x.md', 'b/c.go']);
  });

  test('uses the real git by default', async () => {
    const files = await listTrackedFiles({ root: fileURLToPath(new URL('../../..', import.meta.url)) });
    assert.ok(files.includes('GNUmakefile'));
  });
});

describe('withoutExcluded', () => {
  test('drops paths by prefix', () => {
    assert.deepEqual(withoutExcluded(['plans/a', 'plansx', 'b'], ['plans/']), ['plansx', 'b']);
  });
});
