import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';
import { collectChanges, listTrackedFiles, withoutExcluded } from '../lib/git.js';
import { fakeGit } from './fixtures.js';

describe('collectChanges', () => {
  test('diffs the working tree against the merge base and lists untracked files', async () => {
    const { run, calls } = fakeGit({
      'merge-base origin/main HEAD': 'abc123\n',
      'diff --no-color --no-ext-diff abc123': 'diff --git a/x b/x\n',
      'diff --no-color --name-status abc123': 'M\tx\nA\ty  \n\n',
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
