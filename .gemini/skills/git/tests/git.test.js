import assert from 'node:assert';
import { Buffer } from 'node:buffer';
import { execFile, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { setImmediate } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import { amendCommit, parseAmendArgs } from '../scripts/amend.js';
import {
  checkSpelling,
  createCommit,
  DEFAULT_PRODUCT_ROOTS,
  fileAffectsProduct,
  getProductRoots,
  listDiffPaths,
  parseCommitArgs,
  parseCommitOptions,
  validateCommit,
  validateCommitMessage,
  validateCommitTitle,
} from '../scripts/commit.js';
import { createBranch, parseCreateBranchArgs } from '../scripts/create-branch.js';
import { getBranchChanges, parseBranchChangesArgs } from '../scripts/get_branch_changes.js';
import { getCommitFiles, parseCommitFilesArgs } from '../scripts/get_commit_files.js';
import {
  getCommitLog,
  parseCommitLogArgs,
  parseCommitLogOptions,
  resolveRefOrPath,
} from '../scripts/get_commit_log.js';
import { getDeletedFile } from '../scripts/get_deleted_file.js';
import { getDiffToReview, parseDiffArgs } from '../scripts/get_diff_to_review.js';
import { getFilesChanged, parseFilesChangedArgs } from '../scripts/get_files_changed.js';
import { getModifiedPaths } from '../scripts/get_modified_paths.js';
import { getStagedFiles, parseStageArgs, parseStageOutput } from '../scripts/get_staged_files.js';
import {
  CANONICAL_UPSTREAM_PATTERNS,
  checkBranchAncestry,
  parsePushArgs,
  PROTECTED_BRANCHES,
  assertPlainBranchName,
  pushBranch,
  validatePushTarget,
  protectedBranchHint,
} from '../scripts/push.js';
import { detectProductRoots, readConfiguredProductRoots, resolveProductRoots } from '../scripts/product-roots.js';
import { isExcludedByAIExclude, readIgnoredFile } from '../scripts/read-ignored-file.js';
import {
  chunkPaths,
  parseStageArgs as parseStageFilesArgs,
  STAGE_CHUNK_MAX_BYTES,
  STAGE_CHUNK_SIZE,
  stageFiles,
} from '../scripts/stage-files.js';
import { checkBranchExists, getCurrentBranch, switchBranch } from '../scripts/switch-branch.js';
import { headExists, parseUnstageArgs, unstageFiles } from '../scripts/unstage-files.js';

const execFileAsync = promisify(execFile);

// An empty directory stands in for the repository root of mocked repos, so the .aiexclude and
// product-root lookups never read the developer's checkout.
const MOCK_REPO_ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'git-mock-root-'));
after(() => fs.rm(MOCK_REPO_ROOT, { recursive: true, force: true }));

/**
 * Builds a simple-git mock for createCommit, amendCommit, and pushBranch. `raw()` dispatches
 * on the git subcommand: `diff --name-only -z` returns NUL-separated paths (`--cached HEAD~1`
 * returns the amended commit's paths), `log -1 --format=%B` returns the full message, and
 * `commit` is recorded. Every call is recorded in `calls` for assertions.
 */
function makeRepoMock({
  branch = 'feature/test-branch',
  staged = [],
  unstaged = [],
  amendFiles = [],
  body = '',
  subject = '',
  hasParent = true,
  behind = '0',
  root = MOCK_REPO_ROOT,
  defaultBranch = null,
} = {}) {
  const calls = { raw: [], diff: [], commit: [], gitCommit: [], push: [], fetch: [] };
  const nul = (list) => list.map((f) => `${f}\0`).join('');
  const git = {
    branch: async () => ({ current: branch }),
    getRemotes: async () => [{ name: 'origin', refs: { push: 'git@github.com:myuser/repo.git' } }],
    log: async () => ({ latest: { message: subject || body.split('\n')[0], hash: 'abc1234' } }),
    revparse: async (args) => (args[0] === 'HEAD' ? 'fed4321\n' : root),
    fetch: async (...args) => {
      calls.fetch.push(args);
    },
    commit: async (msg, paths, opts) => {
      calls.gitCommit.push({ msg, paths, opts });
      return { commit: 'def5678', branch };
    },
    push: async (remote, ref, flags) => {
      calls.push.push({ remote, ref, flags });
      return { pushed: [] };
    },
    raw: async (args) => {
      calls.raw.push(args);
      if (args.includes('diff')) {
        calls.diff.push(args);
        if (args.includes('HEAD~1')) {
          return nul(amendFiles);
        }
        return nul(args.includes('--cached') ? staged : unstaged);
      }
      if (args[0] === 'log') {
        return body;
      }
      if (args[0] === 'rev-parse') {
        return hasParent ? 'abc0000\n' : '';
      }
      if (args.includes('ls-files')) {
        return nul(amendFiles);
      }
      if (args[0] === 'rev-list') {
        return behind;
      }
      if (args[0] === 'for-each-ref') {
        return defaultBranch ? `refs/remotes/origin/HEAD\0refs/remotes/origin/${defaultBranch}\n` : '';
      }
      if (args[0] === 'commit') {
        calls.commit.push(args);
      }
      return '';
    },
  };
  return { git, calls };
}

/** Speller and lint stubs that keep createCommit/amendCommit on the built-in checks. */
const builtinChecks = { checkSpellingFn: async () => ({ valid: true }), lintCommitFn: null };

test('git skill - commit message validation', async (t) => {
  await t.test('rejects empty or missing commit messages', () => {
    const res1 = validateCommitMessage({ message: '', affectsProduct: true });
    assert.strictEqual(res1.valid, false);
    assert.match(res1.reason, /Missing commit message/);

    const res2 = validateCommitMessage({ message: '   ', affectsProduct: true });
    assert.strictEqual(res2.valid, false);
  });

  await t.test('rejects non-conventional commit messages', () => {
    const res = validateCommitMessage({ message: 'just a commit message', affectsProduct: true });
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /Conventional Commits format/);
  });

  await t.test('rejects subject lines longer than 70 characters', () => {
    const longSubject = 'fix: ' + 'a'.repeat(68);
    const res = validateCommitMessage({ message: longSubject, affectsProduct: true });
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /exceeds 70 characters/);
  });

  await t.test('names the resolved product roots in boundary errors', () => {
    const res = validateCommitMessage({
      message: 'feat: x',
      affectsProduct: false,
      productRoots: ['rancher/', 'rancher2/', 'main.go'],
    });
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /outside product roots: 'rancher\/', 'rancher2\/', 'main\.go'/);
    assert.doesNotMatch(res.reason, /internal/);
    const generic = validateCommitMessage({ message: 'feat: x', affectsProduct: false });
    assert.match(generic.reason, /outside the product roots/);
  });

  await t.test('enforces product boundary rules for non-product changes', () => {
    // Non-product changes (outside internal/) cannot use feat, refactor, or !
    const resFeat = validateCommitMessage({ message: 'feat: add new feature', affectsProduct: false });
    assert.strictEqual(resFeat.valid, false);
    assert.match(resFeat.reason, /Non-product change/);

    const resRefactor = validateCommitMessage({ message: 'refactor: clean docs', affectsProduct: false });
    assert.strictEqual(resRefactor.valid, false);
    assert.match(resRefactor.reason, /Non-product change/);

    const resBreaking = validateCommitMessage({ message: 'fix!: critical break', affectsProduct: false });
    assert.strictEqual(resBreaking.valid, false);
    assert.match(resBreaking.reason, /Non-product change/);

    const resFix = validateCommitMessage({ message: 'fix: address typo in docs', affectsProduct: false });
    assert.strictEqual(resFix.valid, false);
    assert.match(resFix.reason, /Non-product change/);

    // Non-product changes CAN use docs, ci, chore, test, dev, env
    const resDocs = validateCommitMessage({ message: 'docs: address typo in docs', affectsProduct: false });
    assert.strictEqual(resDocs.valid, true);

    const resChore = validateCommitMessage({ message: 'chore: bump dependencies', affectsProduct: false });
    assert.strictEqual(resChore.valid, true);
  });

  await t.test('allows feat and breaking changes when product files are affected', () => {
    const resFeat = validateCommitMessage({ message: 'feat: new local provider option', affectsProduct: true });
    assert.strictEqual(resFeat.valid, true);

    const resBreaking = validateCommitMessage({ message: 'feat!: breaking change to provider', affectsProduct: true });
    assert.strictEqual(resBreaking.valid, true);
  });
});

test('git skill - readIgnoredFile with line slicing', async (t) => {
  await t.test('throws an error if file does not exist', async () => {
    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: 'non-existent-file-xyz.txt' });
    }, /not found/);
  });

  await t.test('reads full file content when no lines are specified', async () => {
    const content = await readIgnoredFile({ targetPath: '.gemini/package.json' });
    const parsed = JSON.parse(content);
    assert.ok(parsed.name, '.gemini/package.json should have a name field');
  });

  await t.test('slices specific lines when startLine and endLine are provided', async () => {
    const content = await readIgnoredFile({
      targetPath: '.gemini/package.json',
      startLine: 1,
      endLine: 3,
    });
    const lines = content.split('\n');
    assert.strictEqual(lines.length, 3);
    assert.strictEqual(lines[0].trim(), '{');
  });

  await t.test('throws when targetPath is outside repository root', async () => {
    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: '../../outside-repo-file.txt' });
    }, /Cannot read file outside repository root/);
  });

  await t.test('throws when startLine is greater than endLine', async () => {
    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: '.gemini/package.json', startLine: 10, endLine: 5 });
    }, /startLine .* cannot be greater than endLine/);
  });

  await t.test('throws when targetPath is a directory', async () => {
    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: '.gemini' });
    }, /is a directory, not a file/);
  });

  await t.test('throws when startLine or endLine is NaN', async () => {
    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: '.gemini/package.json', startLine: 'invalid' });
    }, /Invalid startLine: 'invalid'/);

    await assert.rejects(async () => {
      await readIgnoredFile({ targetPath: '.gemini/package.json', startLine: 1, endLine: 'invalid' });
    }, /Invalid endLine: 'invalid'/);
  });

  await t.test('throws when targetPath is a symlink pointing outside repository root', async () => {
    const symlinkPath = path.resolve('temp-external-symlink.txt');
    try {
      // Point symlink to an external file
      await fs.symlink('/etc/hosts', symlinkPath);
      await assert.rejects(async () => {
        await readIgnoredFile({ targetPath: 'temp-external-symlink.txt' });
      }, /Cannot read file outside repository root/);
    } finally {
      try {
        await fs.unlink(symlinkPath);
      } catch {
        // cleanup
      }
    }
  });

  await t.test('blocks a symlink whose target is excluded by .aiexclude', async () => {
    const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'read-ignored-aiexclude-'));
    try {
      await execFileAsync('git', ['init', '-q', tmpRepo]);
      await fs.mkdir(path.join(tmpRepo, 'secrets'));
      await fs.writeFile(path.join(tmpRepo, 'secrets', 'token.txt'), 'top-secret\n');
      await fs.writeFile(path.join(tmpRepo, '.aiexclude'), 'secrets/\n');
      await fs.symlink(path.join('secrets', 'token.txt'), path.join(tmpRepo, 'innocent.txt'));

      await assert.rejects(
        readIgnoredFile({ targetPath: 'secrets/token.txt', repoRoot: tmpRepo }),
        /blocked by \.aiexclude policy/,
      );
      await assert.rejects(
        readIgnoredFile({ targetPath: 'innocent.txt', repoRoot: tmpRepo }),
        /blocked by \.aiexclude policy/,
      );
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true });
    }
  });

  await t.test('allows in-repo names that merely start with ".."', async () => {
    const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'read-ignored-dotdot-'));
    try {
      await execFileAsync('git', ['init', '-q', tmpRepo]);
      await fs.mkdir(path.join(tmpRepo, '..cache'));
      await fs.writeFile(path.join(tmpRepo, '..cache', 'file.txt'), 'cached\n');

      const content = await readIgnoredFile({ targetPath: '..cache/file.txt', repoRoot: tmpRepo });
      assert.strictEqual(content, 'cached\n');
    } finally {
      await fs.rm(tmpRepo, { recursive: true, force: true });
    }
  });
});

test('git skill - getModifiedPaths parsing', async (t) => {
  await t.test('parses porcelain status format cleanly', async () => {
    const mockGit = {
      raw: async (args) => {
        assert.deepStrictEqual(args, ['-c', 'core.quotepath=false', 'status', '--porcelain']);
        return ' M file1.js\n?? file2.txt\nR  old.js -> new.js\n';
      },
    };

    const paths = await getModifiedPaths({ git: mockGit });
    assert.deepStrictEqual(paths, ['file1.js', 'file2.txt', 'new.js']);
  });

  await t.test('unquotes quoted renamed files', async () => {
    const mockGit = {
      raw: async () => 'R  "old name.js" -> "new name.js"\n',
    };
    const paths = await getModifiedPaths({ git: mockGit });
    assert.deepStrictEqual(paths, ['new name.js']);
  });

  await t.test('captures both staged and unstaged file paths', async () => {
    const mockGit = {
      raw: async () => 'M  staged.js\n M unstaged.js\nA  added.js\n?? untracked.js\n',
    };
    const paths = await getModifiedPaths({ git: mockGit });
    assert.deepStrictEqual(paths, ['staged.js', 'unstaged.js', 'added.js', 'untracked.js']);
  });
});

test('git skill - isExcludedByAIExclude fail closed', async (t) => {
  await t.test('returns false when .aiexclude does not exist', async () => {
    // Non-existent repo directory without .aiexclude
    const result = await isExcludedByAIExclude('/tmp/somefile.txt', '/tmp');
    assert.strictEqual(result, false);
  });
});

test('git skill - stageFiles unit tests', async (t) => {
  await t.test('throws when no files are specified and all is false', async () => {
    const mockGit = {
      revparse: async () => '/mock/root',
    };
    await assert.rejects(async () => {
      await stageFiles({ git: mockGit, files: [], all: false });
    }, /No files specified to stage/);
  });

  /**
   * Builds a simple-git mock whose raw() records `git add` invocations separately
   * from other raw commands. Pass `onAdd` to throw on specific add calls.
   */
  function makeStageGit({ root = process.cwd(), lsFiles = '', onAdd, indexed = [] } = {}) {
    const addCalls = [];
    const rawCalls = [];
    const lsCalls = [];
    const indexCalls = [];
    const nonLiteral = [];
    const git = {
      revparse: async () => root,
      raw: async (rawArgs) => {
        // Every path-taking call must use literal pathspecs; strip the flag so assertions stay readable.
        const args = rawArgs[0] === '--literal-pathspecs' ? rawArgs.slice(1) : rawArgs;
        if (args === rawArgs && ['add', 'ls-files', 'rm'].includes(args[0])) {
          nonLiteral.push(rawArgs);
        }
        // Per-path index lookup for paths missing on disk: `ls-files -z -- <path>`.
        if (args[0] === 'ls-files') {
          indexCalls.push(args);
          return indexed.includes(args[3]) ? `${args[3]}\0` : '';
        }
        if (args[0] === 'add') {
          addCalls.push(args);
          if (onAdd) {
            await onAdd(args, addCalls.length);
          }
          return '';
        }
        if (args.includes('ls-files')) {
          lsCalls.push(args);
          return lsFiles;
        }
        rawCalls.push(args);
        return '';
      },
    };
    return { git, addCalls, rawCalls, lsCalls, indexCalls, nonLiteral };
  }

  await t.test('stages specified files when not blocked', async () => {
    const { git, addCalls } = makeStageGit();
    const staged = await stageFiles({ git, files: ['package.json'] });
    assert.deepStrictEqual(staged, ['package.json']);
    assert.deepStrictEqual(addCalls, [['add', '--', 'package.json']]);
  });

  await t.test('passes -- before paths so dash-prefixed names are never parsed as git options', async () => {
    const { git, addCalls } = makeStageGit();
    await stageFiles({ git, files: ['-A', '--force', 'normal.txt'] });
    assert.deepStrictEqual(addCalls, [['add', '--', '-A', '--force', 'normal.txt']]);
  });

  await t.test('stages all tracked modified files when all is true', async () => {
    const { git, addCalls, lsCalls } = makeStageGit({ lsFiles: 'package.json\0' });
    const staged = await stageFiles({ git, all: true });
    assert.deepStrictEqual(lsCalls, [['-c', 'core.quotepath=false', 'ls-files', '-z', '-m', '-d', '--', ':/']]);
    assert.deepStrictEqual(staged, ['package.json']);
    assert.deepStrictEqual(addCalls, [['add', '--', 'package.json']]);
  });

  await t.test('stages modified and untracked files when includeUntracked is true', async () => {
    const { git, addCalls, lsCalls } = makeStageGit({ lsFiles: 'package.json\0newfile.txt\0' });
    const staged = await stageFiles({ git, all: true, includeUntracked: true });
    assert.deepStrictEqual(lsCalls, [
      ['-c', 'core.quotepath=false', 'ls-files', '-z', '-m', '-d', '-o', '--exclude-standard', '--', ':/'],
    ]);
    assert.deepStrictEqual(staged, ['package.json', 'newfile.txt']);
    assert.deepStrictEqual(addCalls, [['add', '--', 'package.json', 'newfile.txt']]);
  });

  await t.test('recovers from git add failure by re-adding existing and removing missing files', async () => {
    const { git, addCalls, rawCalls } = makeStageGit({
      indexed: ['deleted.txt'],
      onAdd: (_args, n) => {
        if (n === 1) {
          throw new Error("fatal: pathspec 'deleted.txt' did not match any files");
        }
      },
    });

    // '.gemini/package.json' exists in process.cwd(), 'deleted.txt' does not
    const staged = await stageFiles({ git, files: ['.gemini/package.json', 'deleted.txt'] });
    assert.deepStrictEqual(staged, ['.gemini/package.json', 'deleted.txt']);
    assert.strictEqual(addCalls.length, 2);
    assert.deepStrictEqual(addCalls[0], ['add', '--', '.gemini/package.json', 'deleted.txt']);
    // The retry path must keep the `--` delimiter too.
    assert.deepStrictEqual(addCalls[1], ['add', '--', '.gemini/package.json']);
    // Deletions only touch the index, never the working tree.
    assert.deepStrictEqual(rawCalls, [['rm', '--cached', '--ignore-unmatch', '-r', '-q', '--', 'deleted.txt']]);
  });

  await t.test('throws for a path that is neither on disk nor in the index, changing nothing', async () => {
    const { git, addCalls, rawCalls, indexCalls } = makeStageGit({
      onAdd: (_args, n) => {
        if (n === 1) {
          throw new Error("fatal: pathspec 'typo.go' did not match any files");
        }
      },
    });
    await assert.rejects(
      stageFiles({ git, files: ['.gemini/package.json', 'typo.go'] }),
      /Path not found on disk or in the index: 'typo.go'/,
    );
    assert.strictEqual(addCalls.length, 1, 'no retry once a path is unknown');
    assert.deepStrictEqual(rawCalls, []);
    assert.deepStrictEqual(indexCalls, [['ls-files', '-z', '--', 'typo.go']]);
  });

  await t.test('passes every staged, looked-up, and removed path as a literal pathspec', async () => {
    const { git, addCalls, rawCalls, indexCalls, nonLiteral } = makeStageGit({
      indexed: ['gone*.go'],
      onAdd: (_args, n) => {
        if (n === 1) {
          throw new Error("fatal: pathspec 'gone*.go' did not match any files");
        }
      },
    });
    await stageFiles({ git, files: ['.gemini/package.json', 'gone*.go'] });
    assert.strictEqual(addCalls.length, 2);
    assert.strictEqual(indexCalls.length, 1);
    assert.strictEqual(rawCalls.length, 1);
    assert.deepStrictEqual(nonLiteral, []);
  });

  await t.test('stages the deletion of a tracked whitespace-only path', async () => {
    const { git, rawCalls } = makeStageGit({
      indexed: [' '],
      onAdd: (_args, n) => {
        if (n === 1) {
          throw new Error("fatal: pathspec ' ' did not match any files");
        }
      },
    });
    await stageFiles({ git, files: ['.gemini/package.json', ' '] });
    assert.deepStrictEqual(rawCalls, [['rm', '--cached', '--ignore-unmatch', '-r', '-q', '--', ' ']]);
  });

  await t.test('stages each explicit path once when it is given more than once', async () => {
    const { git, addCalls } = makeStageGit();
    const staged = await stageFiles({ git, files: ['a.txt', 'b.txt', 'a.txt'] });
    assert.deepStrictEqual(staged, ['a.txt', 'b.txt']);
    assert.deepStrictEqual(addCalls, [['add', '--', 'a.txt', 'b.txt']]);
  });

  await t.test('stages large changesets in bounded chunks, each with the -- separator', async () => {
    const files = Array.from({ length: 250 }, (_, i) => `file-${i}.txt`);
    const { git, addCalls } = makeStageGit({ lsFiles: files.join('\0') });
    const staged = await stageFiles({ git, all: true, includeUntracked: true });
    assert.strictEqual(STAGE_CHUNK_SIZE, 100);
    assert.deepStrictEqual(staged, files);
    assert.strictEqual(addCalls.length, 3);
    assert.deepStrictEqual(
      addCalls.map((c) => c.length - 2),
      [100, 100, 50],
    );
    for (const call of addCalls) {
      assert.deepStrictEqual(call.slice(0, 2), ['add', '--']);
    }
    assert.deepStrictEqual(
      addCalls.flatMap((c) => c.slice(2)),
      files,
    );
  });

  await t.test('chunkPaths bounds chunks by argv bytes as well as count', () => {
    assert.strictEqual(STAGE_CHUNK_MAX_BYTES, 64 * 1024);
    // 50 paths of 2000 bytes each: well under the count limit but ~100 KiB of argv.
    const longPaths = Array.from({ length: 50 }, (_, i) => `${'d/'.repeat(995)}f${String(i).padStart(2, '0')}`);
    const chunks = chunkPaths(longPaths);
    assert.ok(chunks.length > 1, 'long paths must be split by byte budget');
    for (const chunk of chunks) {
      const bytes = chunk.reduce((sum, p) => sum + Buffer.byteLength(p) + 1 + 8, 0);
      assert.ok(bytes <= STAGE_CHUNK_MAX_BYTES, `chunk uses ${bytes} bytes`);
    }
    assert.deepStrictEqual(chunks.flat(), longPaths);
  });

  await t.test('chunkPaths gives an oversized path its own chunk and handles empty input', () => {
    assert.deepStrictEqual(chunkPaths([]), []);
    assert.deepStrictEqual(chunkPaths(['a', 'bbbbbbbb', 'c'], { maxBytes: 12 }), [['a'], ['bbbbbbbb'], ['c']]);
    assert.deepStrictEqual(chunkPaths(['a', 'b', 'c'], { maxCount: 2 }), [['a', 'b'], ['c']]);
  });

  await t.test('applies the missing-path fallback only to the chunk that failed', async () => {
    const files = Array.from({ length: 150 }, (_, i) => `gone-${i}.txt`);
    const { git, addCalls, rawCalls } = makeStageGit({
      indexed: files,
      onAdd: (_args, n) => {
        if (n === 2) {
          throw new Error("fatal: pathspec 'gone-120.txt' did not match any files");
        }
      },
    });
    await stageFiles({ git, files });
    // chunk 1 (100 paths) succeeds; chunk 2 (50 paths) fails and none exist, so only rm runs for it.
    assert.strictEqual(addCalls.length, 2);
    assert.strictEqual(addCalls[0].length - 2, 100);
    assert.strictEqual(addCalls[1].length - 2, 50);
    assert.strictEqual(rawCalls.length, 1);
    assert.deepStrictEqual(rawCalls[0].slice(0, 6), ['rm', '--cached', '--ignore-unmatch', '-r', '-q', '--']);
    assert.deepStrictEqual(rawCalls[0].slice(6).sort(), files.slice(100).sort());
  });

  await t.test('recovers from git add failure by preserving broken symlinks as existing files', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-symlink-test-'));
    const brokenLinkPath = path.join(tmpDir, 'broken-link.txt');
    try {
      await fs.symlink(path.join(tmpDir, 'nonexistent-target.txt'), brokenLinkPath);

      const { git, addCalls, rawCalls } = makeStageGit({
        root: tmpDir,
        indexed: ['missing.txt'],
        onAdd: (_args, n) => {
          if (n === 1) {
            throw new Error("fatal: pathspec 'missing.txt' did not match any files");
          }
        },
      });

      const staged = await stageFiles({ git, files: ['broken-link.txt', 'missing.txt'] });
      assert.deepStrictEqual(staged, ['broken-link.txt', 'missing.txt']);
      assert.strictEqual(addCalls.length, 2);
      assert.deepStrictEqual(addCalls[1], ['add', '--', 'broken-link.txt']);
      assert.deepStrictEqual(rawCalls, [['rm', '--cached', '--ignore-unmatch', '-r', '-q', '--', 'missing.txt']]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('rethrows unrelated git add errors', async () => {
    const { git } = makeStageGit({
      onAdd: () => {
        throw new Error('fatal: permission denied');
      },
    });

    await assert.rejects(async () => {
      await stageFiles({ git, files: ['package.json'] });
    }, /fatal: permission denied/);
  });

  await t.test('rethrows non-ENOENT lstat errors during recovery path', async () => {
    const { git } = makeStageGit({
      onAdd: (_args, n) => {
        if (n === 1) {
          throw new Error("fatal: pathspec 'inaccessible.txt' did not match any files");
        }
      },
    });

    const origLstat = fs.lstat;
    try {
      fs.lstat = async () => {
        const err = new Error('permission denied');
        err.code = 'EACCES';
        throw err;
      };

      await assert.rejects(
        async () => {
          await stageFiles({ git, files: ['inaccessible.txt'] });
        },
        (err) => err.code === 'EACCES',
      );
    } finally {
      fs.lstat = origLstat;
    }
  });

  await t.test('parseStageFilesArgs treats everything after -- as a path', () => {
    assert.deepStrictEqual(parseStageFilesArgs(['a.txt', 'b.txt']), {
      all: false,
      includeUntracked: false,
      files: ['a.txt', 'b.txt'],
    });
    assert.deepStrictEqual(parseStageFilesArgs(['--all']), { all: true, includeUntracked: false, files: [] });
    assert.deepStrictEqual(parseStageFilesArgs(['-A', '-u']), { all: true, includeUntracked: true, files: [] });
    assert.deepStrictEqual(parseStageFilesArgs(['--', '-A', '--include-untracked', '-weird.txt']), {
      all: false,
      includeUntracked: false,
      files: ['-A', '--include-untracked', '-weird.txt'],
    });
    assert.deepStrictEqual(parseStageFilesArgs(['-u', 'x.txt', '--', '-y.txt']), {
      all: false,
      includeUntracked: true,
      files: ['x.txt', '-y.txt'],
    });
  });

  await t.test('parseStageFilesArgs rejects unknown options before --', () => {
    assert.throws(
      () => parseStageFilesArgs(['-p', 'foo.go']),
      /Unknown option '-p'\. Put paths that start with '-' after '--'/,
    );
    assert.throws(() => parseStageFilesArgs(['-n']), /Unknown option '-n'/);
    assert.throws(() => parseStageFilesArgs(['a.txt', '--force']), /Unknown option '--force'/);
    assert.deepStrictEqual(parseStageFilesArgs(['--', '-n']).files, ['-n']);
  });
});

test('git skill - CLI parsers for unstage-files.js and get_commit_files.js', async (t) => {
  await t.test('parseUnstageArgs accepts --all and paths, and rejects unknown options before --', () => {
    assert.deepStrictEqual(parseUnstageArgs(['a.txt', 'b.txt']), { files: ['a.txt', 'b.txt'], all: false });
    assert.deepStrictEqual(parseUnstageArgs(['-A']), { files: [], all: true });
    assert.deepStrictEqual(parseUnstageArgs(['--all']), { files: [], all: true });
    assert.deepStrictEqual(parseUnstageArgs(['x.txt', '--', '-y.txt', '--all']), {
      files: ['x.txt', '-y.txt', '--all'],
      all: false,
    });
    assert.throws(
      () => parseUnstageArgs(['-p', 'a.txt']),
      /Unknown option '-p'\. Put paths that start with '-' after '--'/,
    );
    assert.throws(() => parseUnstageArgs(['a.txt', '--staged']), /Unknown option '--staged'/);
  });

  await t.test('parseCommitFilesArgs takes one commit as a positional or with -c/--commit', () => {
    assert.deepStrictEqual(parseCommitFilesArgs([]), { commit: 'HEAD', json: false });
    assert.deepStrictEqual(parseCommitFilesArgs(['abc123', '--json']), { commit: 'abc123', json: true });
    assert.deepStrictEqual(parseCommitFilesArgs(['-c', 'abc123']), { commit: 'abc123', json: false });
    assert.deepStrictEqual(parseCommitFilesArgs(['--commit=abc123']), { commit: 'abc123', json: false });
    assert.deepStrictEqual(parseCommitFilesArgs(['-c=HEAD~1']), { commit: 'HEAD~1', json: false });
    assert.throws(() => parseCommitFilesArgs(['abc', 'def']), /Unexpected argument 'def': the commit is already 'abc'/);
    assert.throws(() => parseCommitFilesArgs(['-c', 'abc', 'def']), /the commit is already 'abc'/);
    assert.throws(() => parseCommitFilesArgs(['-c', '--output=/tmp/x']), /cannot start with '-'/);
    assert.throws(() => parseCommitFilesArgs(['--commit=--output=/tmp/x']), /cannot start with '-'/);
  });

  await t.test('getCommitFiles never passes an option-like commit to git', async () => {
    let called = false;
    const git = {
      raw: async () => {
        called = true;
        return '';
      },
    };
    await assert.rejects(getCommitFiles({ git, commit: '--output=/tmp/x' }), /cannot start with '-'/);
    assert.strictEqual(called, false);
    assert.throws(() => parseCommitFilesArgs(['-c']), /Option '-c' requires a value/);
    assert.throws(() => parseCommitFilesArgs(['--commit=']), /Option '--commit' requires a value/);
    assert.throws(() => parseCommitFilesArgs(['--stat']), /Unknown option '--stat'/);
  });
});

test('git skill - unstageFiles unit tests', async (t) => {
  await t.test('throws when no files are specified and all is false', async () => {
    await assert.rejects(async () => {
      await unstageFiles({ files: [], all: false });
    }, /No files specified to unstage/);
  });

  await t.test('unstages specified files with a literal-pathspec git reset', async () => {
    let capturedReset = null;
    const mockGit = {
      raw: async (args) => {
        capturedReset = args;
      },
    };

    const unstaged = await unstageFiles({ git: mockGit, files: ['package.json'] });
    assert.deepStrictEqual(unstaged, ['package.json']);
    assert.deepStrictEqual(capturedReset, ['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', 'package.json']);
  });

  await t.test('treats a path that looks like a glob as a file name', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unstage-literal-'));
    try {
      const run = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
      run('init', '-q');
      run('-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'init');
      await fs.writeFile(path.join(dir, 'a.go'), 'a\n');
      await fs.writeFile(path.join(dir, 'b.go'), 'b\n');
      run('add', 'a.go', 'b.go');
      await unstageFiles({ git: simpleGit(dir), files: ['*.go'] });
      assert.deepStrictEqual(run('diff', '--cached', '--name-only').trim().split('\n'), ['a.go', 'b.go']);
      await unstageFiles({ git: simpleGit(dir), files: ['a.go'] });
      assert.deepStrictEqual(run('diff', '--cached', '--name-only').trim().split('\n'), ['b.go']);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('unstages all staged files when all is true', async () => {
    let capturedReset = null;
    const mockGit = {
      raw: async (args) => {
        assert.deepStrictEqual(args, ['-c', 'core.quotepath=false', 'diff', '--name-only', '--cached']);
        return 'package.json\nmain.go\n';
      },
      reset: async (args) => {
        capturedReset = args;
      },
    };

    const unstaged = await unstageFiles({ git: mockGit, all: true });
    assert.deepStrictEqual(unstaged, ['package.json', 'main.go']);
    assert.deepStrictEqual(capturedReset, ['HEAD', '--']);
  });

  await t.test('returns empty array when all is true but nothing is staged', async () => {
    const mockGit = {
      raw: async () => '',
    };
    const unstaged = await unstageFiles({ git: mockGit, all: true });
    assert.deepStrictEqual(unstaged, []);
  });

  await t.test('falls back to git rm --cached when HEAD reset throws', async () => {
    let capturedRaw = null;
    const mockGit = {
      raw: async (args) => {
        if (args.includes('reset')) {
          throw new Error('fatal: ambiguous argument HEAD');
        }
        capturedRaw = args;
      },
    };

    const unstaged = await unstageFiles({ git: mockGit, files: ['package.json'] });
    assert.deepStrictEqual(unstaged, ['package.json']);
    assert.deepStrictEqual(capturedRaw, ['--literal-pathspecs', 'rm', '--cached', '-q', '--', 'package.json']);
  });

  await t.test('falls back to ls-files when diff throws on unborn branch during unstage all', async () => {
    let capturedReset = null;
    const mockGit = {
      raw: async (args) => {
        if (args.includes('diff')) {
          throw new Error('fatal: ambiguous argument HEAD');
        }
        if (args.includes('ls-files')) {
          return '100644 abc 0\tunborn_file.js\n';
        }
        return '';
      },
      reset: async (args) => {
        capturedReset = args;
      },
    };

    const unstaged = await unstageFiles({ git: mockGit, all: true });
    assert.deepStrictEqual(unstaged, ['unborn_file.js']);
    assert.deepStrictEqual(capturedReset, ['HEAD', '--']);
  });

  await t.test('unstages from the repository root when reset fails on an unborn branch', async () => {
    // Older git cannot reset to an unborn HEAD; the fallback must cover the whole repository
    // (`:/`), not just the directory the script runs from.
    const calls = [];
    const mockGit = {
      raw: async (args) => {
        calls.push(args);
        if (args[0] === 'rev-parse' || args.includes('diff')) {
          throw new Error("fatal: ambiguous argument 'HEAD'");
        }
        if (args.includes('ls-files')) {
          return '100644 abc 0\ta.txt\n';
        }
        return '';
      },
      reset: async () => {
        throw new Error("fatal: ambiguous argument 'HEAD'");
      },
    };
    assert.deepStrictEqual(await unstageFiles({ git: mockGit, all: true }), ['a.txt']);
    assert.deepStrictEqual(calls.at(-1), ['rm', '--cached', '-r', '-q', '--', ':/']);
  });

  await t.test('reports a failed reset instead of git rm --cached when HEAD exists', async () => {
    const calls = [];
    const mockGit = {
      raw: async (args) => {
        calls.push(args);
        if (args.includes('reset')) {
          throw new Error("fatal: Unable to create '.git/index.lock': File exists.");
        }
        if (args[0] === 'rev-parse') {
          return 'a'.repeat(40) + '\n';
        }
        if (args.includes('diff')) {
          return 'main.go\n';
        }
        return '';
      },
      reset: async () => {
        throw new Error("fatal: Unable to create '.git/index.lock': File exists.");
      },
    };
    await assert.rejects(unstageFiles({ git: mockGit, files: ['main.go'] }), /index\.lock/);
    await assert.rejects(unstageFiles({ git: mockGit, all: true }), /index\.lock/);
    // rm --cached would stage the deletion of the tracked file
    assert.ok(!calls.some((args) => args.includes('rm')));
  });

  await t.test('unstages files on an unborn branch and keeps a tracked file when reset fails', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'unstage-unborn-'));
    try {
      const run = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
      run('init', '-q');
      await fs.writeFile(path.join(dir, 'a.txt'), 'a\n');
      await fs.writeFile(path.join(dir, 'b.txt'), 'b\n');
      run('add', 'a.txt', 'b.txt');
      assert.strictEqual(await headExists(simpleGit(dir)), false);
      await unstageFiles({ git: simpleGit(dir), files: ['a.txt'] });
      assert.strictEqual(run('diff', '--cached', '--name-only').trim(), 'b.txt');
      await unstageFiles({ git: simpleGit(dir), all: true });
      assert.strictEqual(run('ls-files').trim(), '');

      // Run from a subdirectory, --all still unstages files outside it
      await fs.mkdir(path.join(dir, 'sub'));
      await fs.writeFile(path.join(dir, 'sub', 'c.txt'), 'c\n');
      run('add', 'a.txt', 'sub/c.txt');
      assert.deepStrictEqual(await unstageFiles({ git: simpleGit(path.join(dir, 'sub')), all: true }), [
        'a.txt',
        'sub/c.txt',
      ]);
      assert.strictEqual(run('ls-files').trim(), '');

      run('add', 'a.txt');
      run('-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '--no-gpg-sign', '-m', 'init');
      assert.strictEqual(await headExists(simpleGit(dir)), true);
      await fs.writeFile(path.join(dir, 'a.txt'), 'changed\n');
      run('add', 'a.txt');
      // A held index lock makes the reset fail; the tracked file must stay in the index
      await fs.writeFile(path.join(dir, '.git', 'index.lock'), '');
      await assert.rejects(unstageFiles({ git: simpleGit(dir), files: ['a.txt'] }), /index\.lock/);
      await assert.rejects(unstageFiles({ git: simpleGit(dir), all: true }), /index\.lock/);
      await fs.rm(path.join(dir, '.git', 'index.lock'));
      assert.strictEqual(run('ls-files').trim(), 'a.txt');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

test('git skill - commit.js spell checking and validateCommit', async (t) => {
  await t.test('checkSpelling passes clean message', async () => {
    const res = await checkSpelling('fix: update documentation and comments');
    assert.strictEqual(res.valid, true);
  });

  await t.test('checkSpelling catches misspelled words', async () => {
    const misspelledWord = 'u' + 'pdte';
    const res = await checkSpelling(`fix: ${misspelledWord} documentation`);
    // If cspell CLI is installed, it identifies words; if skipped, valid is true
    if (!res.skipped) {
      assert.strictEqual(res.valid, false);
      assert.match(res.reason, /Commit message contains spelling errors on:/);
    }
  });

  await t.test('checkSpelling never passes after a broken pipe and fails on any other stdin write error', async () => {
    const fakeCspell =
      ({ stdinErrorCode = null, exitErr = null, stdout = '', exitFirst = false } = {}) =>
      (_cmd, _args, _opts, callback) => {
        const stdin = new EventEmitter();
        const settleStdin = () => {
          if (stdinErrorCode) {
            stdin.emit('error', Object.assign(new Error(`write ${stdinErrorCode}`), { code: stdinErrorCode }));
          } else {
            stdin.emit('finish');
          }
          stdin.emit('close');
        };
        const exit = () => callback(exitErr, stdout);
        stdin.end = () => {
          setImmediate(() => {
            (exitFirst ? exit : settleStdin)();
            setImmediate(exitFirst ? settleStdin : exit);
          });
        };
        return { stdin };
      };
    // A clean exit after a broken pipe only covers the part cspell read.
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'EPIPE' })), {
      valid: false,
      reason: 'Spellcheck input was not fully read',
    });
    const failedExit = Object.assign(new Error('exit 1'), { code: 1 });
    const misspelled = await checkSpelling(
      'fix: x',
      '/repo',
      fakeCspell({ stdinErrorCode: 'EPIPE', exitErr: failedExit, stdout: 'documntation\n' }),
    );
    assert.strictEqual(misspelled.valid, false);
    assert.strictEqual(misspelled.misspelled, 'documntation');
    const broken = await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'ECONNRESET' }));
    assert.strictEqual(broken.valid, false);
    assert.match(broken.reason, /Spellcheck input could not be written: write ECONNRESET/);
    // cspell's exit callback can fire before the stdin write error arrives; the error still counts
    const late = await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'ECONNRESET', exitFirst: true }));
    assert.strictEqual(late.valid, false);
    assert.match(late.reason, /Spellcheck input could not be written: write ECONNRESET/);
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ exitFirst: true })), { valid: true });
    assert.deepStrictEqual(
      await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'EPIPE', exitFirst: true })),
      {
        valid: false,
        reason: 'Spellcheck input was not fully read',
      },
    );
    // A failed run that names no words (e.g. a cspell crash) fails the check with the exit error
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ exitErr: failedExit })), {
      valid: false,
      reason: 'Spellcheck execution failed: exit 1',
    });
  });

  await t.test('fails when cspell exits but its stdin never finishes, errors, or closes', async (tt) => {
    tt.mock.timers.enable({ apis: ['setTimeout'] });
    // stdin emits nothing, so only the settle timeout can end the check
    const hungStdin = (_cmd, _args, _opts, callback) => {
      const stdin = new EventEmitter();
      stdin.end = () => setImmediate(() => callback(null, '', ''));
      return { stdin };
    };
    const pending = checkSpelling('fix: x', '/repo', hungStdin);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    tt.mock.timers.tick(2000);
    const res = await pending;
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /stdin was still open after cspell exited/);
  });

  await t.test('validateCommit validates format and spell check together', async () => {
    const misspelledWord = 'inccor' + 'rect';
    const mockCleanSpeller = async () => ({ valid: true });
    const mockDirtySpeller = async () => ({
      valid: false,
      reason: `Commit message contains spelling errors on: ${misspelledWord}`,
    });

    const resClean = await validateCommit({
      message: 'fix: correct typo in provider',
      affectsProduct: true,
      checkSpellingFn: mockCleanSpeller,
    });
    assert.strictEqual(resClean.valid, true);

    const resDirty = await validateCommit({
      message: `fix: ${misspelledWord} behavior in provider`,
      affectsProduct: true,
      checkSpellingFn: mockDirtySpeller,
    });
    assert.strictEqual(resDirty.valid, false);
    assert.match(resDirty.reason, /spelling errors on:/);
  });

  await t.test('validateCommit allows standard merge commits without spell check when isMerge is true', async () => {
    let spellerCalled = false;
    const mockSpeller = async () => {
      spellerCalled = true;
      return { valid: true };
    };

    const res = await validateCommit({
      message: "Merge branch 'main' of github.com:rancher/terraform-provider-file",
      affectsProduct: true,
      isMerge: true,
      checkSpellingFn: mockSpeller,
    });
    assert.strictEqual(res.valid, true);
    assert.strictEqual(spellerCalled, false);
  });
});

test('git skill - parseCommitArgs unit tests', async (t) => {
  await t.test('returns empty string for empty args', () => {
    assert.strictEqual(parseCommitArgs([]), '');
    assert.strictEqual(parseCommitArgs(), '');
  });

  await t.test('parses positional words into space-separated string', () => {
    const msg = parseCommitArgs(['fix:', 'update', 'readme', 'docs']);
    assert.strictEqual(msg, 'fix: update readme docs');
  });

  await t.test('parses single -m flag', () => {
    const msg = parseCommitArgs(['-m', 'fix: update readme']);
    assert.strictEqual(msg, 'fix: update readme');
  });

  await t.test('joins multiple -m flags with double newlines as paragraphs', () => {
    const msg = parseCommitArgs([
      '-m',
      'fix: update readme',
      '-m',
      'Added detailed explanation of skills and CLI options.',
    ]);
    assert.strictEqual(msg, 'fix: update readme\n\nAdded detailed explanation of skills and CLI options.');
  });

  await t.test('parses -m=... and --message=... flags', () => {
    const msg = parseCommitArgs(['-m=fix: title', '--message=Paragraph 2']);
    assert.strictEqual(msg, 'fix: title\n\nParagraph 2');
  });

  await t.test('rejects a message flag without a value, mixed forms, and unknown options', () => {
    assert.throws(() => parseCommitArgs(['-m']), /Option '-m' requires a value/);
    assert.throws(() => parseCommitArgs(['-m', 'fix: a', 'stray']), /Unexpected argument 'stray'/);
    assert.throws(() => parseCommitArgs(['--amend', 'fix: a']), /Unknown option '--amend'/);
    assert.throws(
      () => parseCommitArgs(['fix:', 'handle', '-v', 'flag']),
      /Unknown option '-v'[\s\S]*passed with -m "<message>"/,
    );
    assert.strictEqual(parseCommitArgs(['-m', 'fix: handle -v flag']), 'fix: handle -v flag');
  });
});

test('git skill - get_staged_files unit tests', async (t) => {
  await t.test('parseStageOutput parses git ls-files --stage output', () => {
    const sample =
      '100644 3716302c 0\t.gemini/settings.json\n' +
      '100644 a1b2c3d4 1\tfile_conflict.txt\n' +
      '100644 e5f6a7b8 2\tfile_conflict.txt\n' +
      '100644 99887766 0\t"file with spaces.txt"\n';

    const entries = parseStageOutput(sample);
    assert.strictEqual(entries.length, 4);
    assert.strictEqual(entries[0].path, '.gemini/settings.json');
    assert.strictEqual(entries[0].stage, 0);
    assert.strictEqual(entries[1].path, 'file_conflict.txt');
    assert.strictEqual(entries[1].stage, 1);
    assert.strictEqual(entries[2].path, 'file_conflict.txt');
    assert.strictEqual(entries[2].stage, 2);
    assert.strictEqual(entries[3].path, 'file with spaces.txt');
    assert.strictEqual(entries[3].stage, 0);
  });

  await t.test('getStagedFiles retrieves stages, statuses, and detects conflicts', async () => {
    const mockGit = {
      raw: async (args) => {
        if (args.includes('ls-files')) {
          return '100644 aabbcc 0\tfile1.js\n100755 ddeeff 1\tconflict.js\n100644 112233 0\tclean.js\n';
        }
        if (args.includes('diff')) {
          return 'M\tfile1.js\nU\tconflict.js\n';
        }
        return '';
      },
    };

    const result = await getStagedFiles({ git: mockGit });
    assert.strictEqual(result.hasConflicts, true);
    assert.deepStrictEqual(result.paths, ['file1.js', 'conflict.js']);
    assert.strictEqual(result.entries.length, 2);
    assert.strictEqual(result.entries[0].status, 'M');
    assert.strictEqual(result.entries[1].status, 'U');
  });

  await t.test('getStagedFiles reports a failing cached diff instead of returning nothing staged', async () => {
    const mockGit = {
      raw: async (args) => {
        if (args.includes('ls-files')) {
          return '100644 aabbcc 0\tfile1.js\n';
        }
        throw new Error('fatal: index corrupt');
      },
    };
    await assert.rejects(getStagedFiles({ git: mockGit }), /Failed to read staged changes.*index corrupt/);
  });

  await t.test('getStagedFiles and unstageFiles decode names that git C-quotes', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-quoted-names-')));
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      const names = ['a"b.txt', 'back\\slash.txt', 'tab\there.txt', 'café.txt', 'plain.txt'];
      for (const name of names) {
        await fs.writeFile(path.join(dir, name), 'x');
      }
      execFileSync('git', ['add', '--', ...names], { cwd: dir });
      const git = simpleGit(dir);
      // Unborn branch: unstage --all falls back to ls-files --stage
      assert.deepStrictEqual((await getStagedFiles({ git })).paths.sort(), [...names].sort());
      assert.deepStrictEqual((await unstageFiles({ git, all: true })).sort(), [...names].sort());
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  await t.test('decodeGitPath decodes quoted names and leaves others as they are', async () => {
    const { decodeGitPath } = await import('../scripts/git-path.js');
    assert.strictEqual(decodeGitPath('"a\\"b.txt"'), 'a"b.txt');
    assert.strictEqual(decodeGitPath('"caf\\303\\251"'), 'café');
    assert.strictEqual(decodeGitPath('plain.txt'), 'plain.txt');
    assert.strictEqual(decodeGitPath('"bad\\q"'), '"bad\\q"');
  });

  await t.test('parseStageArgs extracts nameOnly flag', () => {
    assert.deepStrictEqual(parseStageArgs([]), { nameOnly: false });
    assert.deepStrictEqual(parseStageArgs(['--name-only']), { nameOnly: true });
    assert.deepStrictEqual(parseStageArgs(['-n']), { nameOnly: true });
  });

  await t.test('parseStageArgs rejects unknown arguments', () => {
    assert.throws(() => parseStageArgs(['--name']), /Unknown argument '--name'/);
    assert.throws(() => parseStageArgs(['file.js']), /Unknown argument 'file.js'/);
  });
});

test('git skill - createBranch unit tests', async (t) => {
  await t.test('throws when branch name is empty', async () => {
    await assert.rejects(async () => {
      await createBranch({ branchName: '' });
    }, /Branch name cannot be empty/);
  });

  await t.test('throws when branch name starts with a hyphen', async () => {
    await assert.rejects(async () => {
      await createBranch({ branchName: '-b' });
    }, /Branch name cannot start with a hyphen/);
  });

  await t.test('rejects a refspec or invalid name as the branch or base before running git', async () => {
    const calls = [];
    const mockGit = new Proxy({}, { get: (_, name) => async () => calls.push(name) });
    await assert.rejects(createBranch({ git: mockGit, branchName: 'feat', baseBranch: 'x:main' }), /refspecs/);
    await assert.rejects(createBranch({ git: mockGit, branchName: 'feat', baseBranch: '+main' }), /refspecs/);
    await assert.rejects(createBranch({ git: mockGit, branchName: 'feat', baseBranch: 'a..b' }), /Invalid branch name/);
    await assert.rejects(createBranch({ git: mockGit, branchName: 'feat:main' }), /refspecs/);
    assert.deepStrictEqual(calls, []);
  });

  await t.test('refuses a protected branch name before syncing the base', async () => {
    const calls = [];
    const mockGit = new Proxy(
      {},
      {
        get: (_, name) => async () => {
          calls.push(name);
          return name === 'raw' ? 'refs/remotes/origin/HEAD\0refs/remotes/origin/develop\n' : undefined;
        },
      },
    );
    await assert.rejects(createBranch({ git: mockGit, branchName: 'release/main' }), /protected name 'release\/main'/);
    await assert.rejects(createBranch({ git: mockGit, branchName: 'develop' }), /protected name 'develop'/);
    assert.deepStrictEqual([...new Set(calls)], ['raw']);
  });

  await t.test('throws when branch already exists', async () => {
    const mockGit = {
      branchLocal: async () => ({ all: ['main', 'existing-branch'] }),
      getRemotes: async () => [{ name: 'origin' }],
      fetch: async () => {},
      branch: async () => ({ current: 'main' }),
      merge: async () => {},
    };

    await assert.rejects(async () => {
      await createBranch({ git: mockGit, branchName: 'existing-branch' });
    }, /Branch 'existing-branch' already exists/);
  });

  await t.test('syncs upstream and checks out branch', async () => {
    let checkedOut = null;
    let syncedRemote = null;
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      getRemotes: async () => [{ name: 'upstream' }, { name: 'origin' }],
      fetch: async (remote) => {
        syncedRemote = remote;
      },
      branch: async () => ({ current: 'main' }),
      merge: async () => {},
      checkoutBranch: async (branchName, base) => {
        checkedOut = { branchName, base };
      },
    };

    const result = await createBranch({ git: mockGit, branchName: 'new-feature' });
    assert.strictEqual(result.branchName, 'new-feature');
    assert.strictEqual(result.baseBranch, 'main');
    assert.strictEqual(result.syncedRemote, 'upstream');
    assert.strictEqual(syncedRemote, 'upstream');
    assert.deepStrictEqual(checkedOut, { branchName: 'new-feature', base: 'main' });
  });

  await t.test('strips remote prefix from base branch when syncing remote ref', async () => {
    let syncedRemote = null;
    let syncedRef = null;
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      getRemotes: async () => [{ name: 'upstream' }, { name: 'origin' }],
      fetch: async (remote, ref) => {
        syncedRemote = remote;
        syncedRef = ref;
      },
      branch: async () => ({ current: 'feature' }),
      checkoutBranch: async () => {},
    };

    const result = await createBranch({ git: mockGit, branchName: 'from-upstream', baseBranch: 'upstream/main' });
    assert.strictEqual(result.branchName, 'from-upstream');
    assert.strictEqual(syncedRemote, 'upstream');
    assert.strictEqual(syncedRef, 'main:main');
  });

  await t.test('dynamically identifies default base branch via symbolic-ref when omitted', async () => {
    let checkedOut = null;
    const mockGit = {
      raw: async (args) => {
        if (args[0] === 'symbolic-ref') {
          return 'origin/trunk\n';
        }
        return '';
      },
      branchLocal: async () => ({ all: ['feature', 'trunk'] }),
      getRemotes: async () => [{ name: 'origin' }],
      fetch: async () => {},
      branch: async () => ({ current: 'trunk' }),
      merge: async () => {},
      checkoutBranch: async (branchName, base) => {
        checkedOut = { branchName, base };
      },
    };

    const result = await createBranch({ git: mockGit, branchName: 'feature-trunk' });
    assert.strictEqual(result.branchName, 'feature-trunk');
    assert.strictEqual(result.baseBranch, 'trunk');
    assert.deepStrictEqual(checkedOut, { branchName: 'feature-trunk', base: 'trunk' });
  });

  await t.test('aborts and throws error when synchronization fails', async () => {
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      getRemotes: async () => [{ name: 'upstream' }],
      fetch: async () => {
        throw new Error('Network unreachable');
      },
      branch: async () => ({ current: 'main' }),
    };

    await assert.rejects(async () => {
      await createBranch({ git: mockGit, branchName: 'failing-sync' });
    }, /Failed to sync base branch 'main' from 'upstream': Network unreachable/);
  });

  await t.test('syncs a fork from its parent before fetching origin, but not with an upstream remote', async () => {
    const steps = [];
    const mockGit = (remotes) => ({
      branchLocal: async () => ({ all: ['main'] }),
      getRemotes: async () => remotes.map((name) => ({ name })),
      fetch: async (remote, ref) => steps.push(`fetch ${remote} ${ref}`),
      branch: async () => ({ current: 'feature' }),
      checkoutBranch: async () => {},
    });
    const syncFork = async ({ git, branch }) => {
      assert.ok(git.fetch, 'receives the git instance');
      steps.push(`sync ${branch}`);
    };
    await createBranch({ git: mockGit(['origin']), branchName: 'fork-feature', baseBranch: 'origin/main', syncFork });
    assert.deepStrictEqual(steps, ['sync main', 'fetch origin main', 'fetch origin main:main']);
    steps.length = 0;
    await createBranch({ git: mockGit(['upstream', 'origin']), branchName: 'up-feature', syncFork });
    assert.deepStrictEqual(steps, ['fetch upstream main', 'fetch upstream main:main']);
  });

  await t.test('falls back to main when origin/HEAD is unreadable and no preferred branch exists', async () => {
    let checkedOut = null;
    const mockGit = {
      raw: async () => {
        throw new Error('fatal: ref refs/remotes/origin/HEAD is not a symbolic ref');
      },
      branchLocal: async () => ({ all: ['feature'] }),
      getRemotes: async () => [{ name: 'upstream' }],
      fetch: async () => {},
      branch: async () => ({ current: 'feature' }),
      checkoutBranch: async (branchName, base) => {
        checkedOut = { branchName, base };
      },
    };
    const result = await createBranch({ git: mockGit, branchName: 'fallback' });
    assert.strictEqual(result.baseBranch, 'main');
    assert.deepStrictEqual(checkedOut, { branchName: 'fallback', base: 'main' });
  });

  await t.test('retries a transient fetch failure with backoff', async () => {
    let attempts = 0;
    const delays = [];
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      getRemotes: async () => [{ name: 'upstream' }],
      fetch: async () => {
        attempts++;
        if (attempts === 1) {
          throw new Error('fatal: unable to access: Could not resolve host: github.com');
        }
      },
      branch: async () => ({ current: 'feature' }),
      checkoutBranch: async () => {},
    };
    const retry = { sleep: async (ms) => delays.push(ms) };
    const result = await createBranch({ git: mockGit, branchName: 'retried', retry });
    assert.strictEqual(result.syncedRemote, 'upstream');
    assert.strictEqual(attempts, 3);
    assert.strictEqual(delays.length, 1);
    assert.ok(delays[0] >= 3000, 'backoff is at least 3 seconds');
  });
});

test('git skill - switchBranch unit tests', async (t) => {
  await t.test('throws when branch name is empty', async () => {
    await assert.rejects(async () => {
      await switchBranch({ branchName: '' });
    }, /Branch name cannot be empty/);
  });

  await t.test('throws when branch name starts with a hyphen', async () => {
    await assert.rejects(async () => {
      await switchBranch({ branchName: '--detach' });
    }, /Branch name cannot start with a hyphen/);
  });

  await t.test('throws when branch does not exist', async () => {
    const mockGit = {
      branch: async () => ({ all: ['main'] }),
    };

    await assert.rejects(async () => {
      await switchBranch({ git: mockGit, branchName: 'non-existent' });
    }, /Branch 'non-existent' does not exist/);
  });

  await t.test('switches when branch exists locally or remotely', async () => {
    let checkedOut = null;
    const mockGit = {
      branch: async () => ({ all: ['main', 'remotes/origin/feat-remote'] }),
      checkout: async (name) => {
        checkedOut = name;
      },
    };

    const result = await switchBranch({ git: mockGit, branchName: 'feat-remote' });
    assert.strictEqual(result.branchName, 'feat-remote');
    assert.strictEqual(checkedOut, 'feat-remote');
  });

  await t.test('tracks upstream remote branch when branch only exists on upstream', async () => {
    let checkedOut = null;
    const mockGit = {
      branch: async () => ({ all: ['main', 'remotes/upstream/feat-upstream'] }),
      checkout: async (args) => {
        checkedOut = args;
      },
    };

    const result = await switchBranch({ git: mockGit, branchName: 'feat-upstream' });
    assert.strictEqual(result.branchName, 'feat-upstream');
    assert.deepStrictEqual(checkedOut, ['-b', 'feat-upstream', '--track', 'upstream/feat-upstream']);
  });

  await t.test('normalizes remote prefixes to prevent detached HEAD checkout', async () => {
    let checkedOutOrigin = null;
    const mockGitOrigin = {
      branch: async () => ({ all: ['main', 'remotes/origin/feat-1'] }),
      checkout: async (name) => {
        checkedOutOrigin = name;
      },
    };
    const resOrigin = await switchBranch({ git: mockGitOrigin, branchName: 'origin/feat-1' });
    assert.strictEqual(resOrigin.branchName, 'feat-1');
    assert.strictEqual(checkedOutOrigin, 'feat-1');

    let checkedOutUpstream = null;
    const mockGitUpstream = {
      branch: async () => ({ all: ['main', 'remotes/upstream/feat-2'] }),
      checkout: async (args) => {
        checkedOutUpstream = args;
      },
    };
    const resUpstream = await switchBranch({ git: mockGitUpstream, branchName: 'remotes/upstream/feat-2' });
    assert.strictEqual(resUpstream.branchName, 'feat-2');
    assert.deepStrictEqual(checkedOutUpstream, ['-b', 'feat-2', '--track', 'upstream/feat-2']);
  });
});

test('git skill - getCurrentBranch unit tests', async (t) => {
  await t.test('returns current branch name from branch summary', async () => {
    const mockGit = {
      branch: async () => ({ current: 'feature/ralph-loop' }),
    };
    const current = await getCurrentBranch({ git: mockGit });
    assert.strictEqual(current, 'feature/ralph-loop');
  });

  await t.test('returns empty string when current branch is missing', async () => {
    const mockGit = {
      branch: async () => ({ current: '' }),
    };
    const current = await getCurrentBranch({ git: mockGit });
    assert.strictEqual(current, '');
  });
});

test('git skill - checkBranchExists unit tests', async (t) => {
  await t.test('returns false when branchName is empty or missing', async () => {
    assert.strictEqual(await checkBranchExists({ branchName: '' }), false);
    assert.strictEqual(await checkBranchExists({ branchName: null }), false);
  });

  await t.test('identifies existing local branch', async () => {
    const mockGit = {
      branch: async () => ({ all: ['main', 'feat-branch'] }),
    };
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'feat-branch' }), true);
  });

  await t.test('identifies existing remote tracking branch', async () => {
    const mockGit = {
      branch: async () => ({ all: ['main', 'remotes/origin/feat-remote', 'remotes/upstream/feat-upstream'] }),
    };
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'feat-remote' }), true);
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'origin/feat-remote' }), true);
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'feat-upstream' }), true);
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'upstream/feat-upstream' }), true);
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'refs/heads/main' }), true);
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'refs/remotes/origin/feat-remote' }), true);
  });

  await t.test('returns false when branch does not exist', async () => {
    const mockGit = {
      branch: async () => ({ all: ['main'] }),
    };
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'missing' }), false);
  });

  await t.test('handles git branch errors safely by returning false', async () => {
    const mockGit = {
      branch: async () => {
        throw new Error('git error');
      },
    };
    assert.strictEqual(await checkBranchExists({ git: mockGit, branchName: 'any' }), false);
  });
});

test('git skill - parseCreateBranchArgs unit tests', async (t) => {
  await t.test('parses positional branch and base branch', () => {
    const { branchName, baseBranch } = parseCreateBranchArgs(['my-feature', 'main']);
    assert.strictEqual(branchName, 'my-feature');
    assert.strictEqual(baseBranch, 'main');
  });

  await t.test('parses --base and -b flags', () => {
    const res1 = parseCreateBranchArgs(['my-feature', '--base', 'develop']);
    assert.strictEqual(res1.branchName, 'my-feature');
    assert.strictEqual(res1.baseBranch, 'develop');

    const res2 = parseCreateBranchArgs(['my-feature', '-b', 'develop']);
    assert.strictEqual(res2.branchName, 'my-feature');
    assert.strictEqual(res2.baseBranch, 'develop');

    const res3 = parseCreateBranchArgs(['--base=develop', 'my-feature']);
    assert.strictEqual(res3.branchName, 'my-feature');
    assert.strictEqual(res3.baseBranch, 'develop');

    const res4 = parseCreateBranchArgs(['-b=develop', 'my-feature']);
    assert.strictEqual(res4.branchName, 'my-feature');
    assert.strictEqual(res4.baseBranch, 'develop');
  });

  await t.test('handles empty or missing arguments', () => {
    const res = parseCreateBranchArgs([]);
    assert.strictEqual(res.branchName, '');
    assert.strictEqual(res.baseBranch, undefined);
  });

  await t.test('throws when --base or -b is provided as a trailing flag without a value', () => {
    assert.throws(() => parseCreateBranchArgs(['my-feature', '--base']), /Flag '--base' requires a value\./);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '-b']), /Flag '-b' requires a value\./);
    // An empty base must not fall back to the default branch, and a dash base is not a fetch option
    assert.throws(() => parseCreateBranchArgs(['my-feature', '--base=']), /Invalid base branch ''/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '']), /Invalid base branch ''/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '-x']), /Unknown option|Invalid base branch/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '-b', '']), /Invalid base branch ''/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '-b', '--all']), /Invalid base branch '--all'/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', '-b=-x']), /Invalid base branch '-x'/);
  });

  await t.test('throws on unknown options and extra arguments', () => {
    assert.throws(() => parseCreateBranchArgs(['my-feature', '--from', 'main']), /Unknown option '--from'/);
    assert.throws(() => parseCreateBranchArgs(['my-feature', 'main', 'extra']), /Unexpected argument 'extra'/);
  });

  await t.test('throws when the base branch is given more than once', () => {
    assert.throws(
      () => parseCreateBranchArgs(['x', 'main', '--base', 'dev']),
      /Base branch given more than once \('main' and 'dev'\)/,
    );
    assert.throws(() => parseCreateBranchArgs(['x', '-b=dev', '--base=main']), /Base branch given more than once/);
    assert.throws(() => parseCreateBranchArgs(['x', '--base', 'dev', 'main']), /Unexpected argument 'main'/);
  });
});

test('git skill - getBranchChanges unit tests', async (t) => {
  await t.test('gets diff relative to base branch using merge-base', async () => {
    let capturedArgs = null;
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          return 'abc1234\n';
        }
        if (args.includes('diff')) {
          throw new Error('fallback');
        }
        return '';
      },
      diff: async (args) => {
        capturedArgs = args;
        return 'diff --git a/file.go b/file.go\n+new line\n';
      },
    };

    const diff = await getBranchChanges({ git: mockGit });
    assert.match(diff, /\+new line/);
    assert.deepStrictEqual(capturedArgs, ['--no-ext-diff', '--no-color', 'abc1234', '--']);
  });

  await t.test('uses specified baseBranch when provided', async () => {
    let capturedArgs = null;
    const mockGit = {
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          assert.strictEqual(args[1], 'upstream/main');
          return 'def5678\n';
        }
        if (args.includes('diff')) {
          throw new Error('fallback');
        }
        return '';
      },
      diff: async (args) => {
        capturedArgs = args;
        return 'diff output';
      },
    };

    const diff = await getBranchChanges({ git: mockGit, baseBranch: 'upstream/main' });
    assert.strictEqual(diff, 'diff output');
    assert.deepStrictEqual(capturedArgs, ['--no-ext-diff', '--no-color', 'def5678', '--']);
  });

  await t.test('automatically resolves trunk or dev as base branch from PREFERRED_DEFAULT_BRANCHES', async () => {
    let checkedBase = null;
    const mockGit = {
      branchLocal: async () => ({ all: ['feature', 'trunk'] }),
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          checkedBase = args[1];
          return 'trunk123\n';
        }
        return '';
      },
      diff: async () => 'diff output',
    };

    await getBranchChanges({ git: mockGit });
    assert.strictEqual(checkedBase, 'trunk');
  });

  await t.test('supports optional files parameter with raw diff', async () => {
    let capturedArgs = null;
    const mockGit = {
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          return 'abc1234\n';
        }
        if (args.includes('diff')) {
          capturedArgs = args;
          return 'filtered diff';
        }
        return '';
      },
    };

    const diff = await getBranchChanges({
      git: mockGit,
      baseBranch: 'main',
      files: ['file1.go', 'file2.go'],
    });
    assert.strictEqual(diff, 'filtered diff');
    assert.deepStrictEqual(capturedArgs, [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-ext-diff',
      '--no-color',
      'abc1234',
      '--',
      'file1.go',
      'file2.go',
    ]);
  });

  await t.test('filters out -- delimiter from files parameter', async () => {
    let capturedArgs = null;
    const mockGit = {
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          return 'abc1234\n';
        }
        if (args.includes('diff')) {
          capturedArgs = args;
          return 'filtered diff';
        }
        return '';
      },
    };

    await getBranchChanges({
      git: mockGit,
      baseBranch: 'main',
      files: ['--', 'file1.go', '--', 'file2.go'],
    });
    assert.deepStrictEqual(capturedArgs, [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-ext-diff',
      '--no-color',
      'abc1234',
      '--',
      'file1.go',
      'file2.go',
    ]);
  });

  await t.test('supports statOnly and nameOnly flags in getBranchChanges', async () => {
    const captured = [];
    const mockGit = {
      raw: async (args) => {
        if (args[0] === 'merge-base') {
          return 'abc1234\n';
        }
        captured.push(args);
        return 'stat or name output';
      },
    };

    const statRes = await getBranchChanges({ git: mockGit, baseBranch: 'main', statOnly: true });
    assert.strictEqual(statRes, 'stat or name output');
    assert.ok(captured[0].includes('--stat'));

    captured.length = 0;
    const nameRes = await getBranchChanges({ git: mockGit, baseBranch: 'main', nameOnly: true });
    assert.strictEqual(nameRes, 'stat or name output');
    assert.ok(captured[0].includes('--name-only'));
  });

  await t.test('parseBranchChangesArgs extracts flags and options correctly', () => {
    assert.deepStrictEqual(parseBranchChangesArgs([]), {
      baseBranch: undefined,
      files: [],
      statOnly: false,
      nameOnly: false,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['--stat']), {
      baseBranch: undefined,
      files: [],
      statOnly: true,
      nameOnly: false,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['--name-only', '-b', 'upstream/main']), {
      baseBranch: 'upstream/main',
      files: [],
      statOnly: false,
      nameOnly: true,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['--base=main', 'file1.go', 'file2.go']), {
      baseBranch: 'main',
      files: ['file1.go', 'file2.go'],
      statOnly: false,
      nameOnly: false,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['main', 'file1.go']), {
      baseBranch: 'main',
      files: ['file1.go'],
      statOnly: false,
      nameOnly: false,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['--', 'file1.go']), {
      baseBranch: undefined,
      files: ['file1.go'],
      statOnly: false,
      nameOnly: false,
    });
    assert.deepStrictEqual(parseBranchChangesArgs(['GNUmakefile']), {
      baseBranch: undefined,
      files: ['GNUmakefile'],
      statOnly: false,
      nameOnly: false,
    });
  });

  await t.test('parseBranchChangesArgs rejects unknown options before --', () => {
    assert.throws(() => parseBranchChangesArgs(['--stats']), /Unknown option '--stats'/);
    assert.deepStrictEqual(parseBranchChangesArgs(['--', '--stats']).files, ['--stats']);
  });
});

test('git skill - getCommitLog unit tests', async (t) => {
  await t.test('formats commit log with limit', async () => {
    let capturedLimit = null;
    const mockGit = {
      log: async (_args, opts) => {
        capturedLimit = opts.maxCount;
        return {
          all: [
            { hash: '1234567890abcdef', message: 'feat: add feature', date: '2026-10-15' },
            { hash: 'abcdef1234567890', message: 'fix: resolve bug', date: '2026-10-14' },
          ],
        };
      },
    };

    const commits = await getCommitLog({ git: mockGit, limit: 2 });
    assert.strictEqual(capturedLimit, 2);
    assert.strictEqual(commits.length, 2);
    assert.strictEqual(commits[0].hash, '1234567');
    assert.strictEqual(commits[0].message, 'feat: add feature');
  });

  await t.test('returns empty array only when the repo has no commits yet', async () => {
    const mockGit = {
      log: async () => {
        throw new Error('fatal: your current branch does not have any commits yet');
      },
    };

    const commits = await getCommitLog({ git: mockGit });
    assert.deepStrictEqual(commits, []);
  });

  await t.test('rethrows other git failures instead of reporting an empty history', async () => {
    const mockGit = {
      raw: async () => 'a'.repeat(40) + '\n',
      log: async () => {
        throw new Error('fatal: bad object');
      },
    };
    await assert.rejects(getCommitLog({ git: mockGit, branch: 'nope' }), /bad object/);
    await assert.rejects(getCommitLog({ git: mockGit, branch: '--output=x' }), /Invalid branch or ref/);
  });

  await t.test('reports an unknown branch before running git log', async () => {
    let logCalled = false;
    const mockGit = {
      raw: async () => {
        throw new Error('fatal: Needed a single revision');
      },
      log: async () => {
        logCalled = true;
        return { all: [] };
      },
    };
    await assert.rejects(getCommitLog({ git: mockGit, branch: 'nope' }), /Unknown branch or ref 'nope'/);
    const emptyGit = { raw: async () => '', log: mockGit.log };
    await assert.rejects(getCommitLog({ git: emptyGit, branch: 'docs' }), /Unknown branch or ref 'docs'/);
    assert.strictEqual(logCalled, false);
  });

  await t.test('parseCommitLogArgs supports positional, -n, and --limit flags', () => {
    assert.strictEqual(parseCommitLogArgs([]), 5);
    assert.strictEqual(parseCommitLogArgs(['10']), 10);
    assert.strictEqual(parseCommitLogArgs(['-n', '7']), 7);
    assert.strictEqual(parseCommitLogArgs(['--limit', '12']), 12);
    assert.strictEqual(parseCommitLogArgs(['-n=8']), 8);
    assert.strictEqual(parseCommitLogArgs(['--limit=15']), 15);
    assert.strictEqual(parseCommitLogArgs(['-n3']), 3);
    assert.throws(() => parseCommitLogArgs(['-nx']), /Unknown option: -nx/);
  });

  await t.test('passes the branch as a revision, not as a symmetric range', async () => {
    let capturedArgs = null;
    let capturedOpts = null;
    let capturedRaw = null;
    const sha = 'b'.repeat(40);
    const mockGit = {
      raw: async (args) => {
        capturedRaw = args;
        return `${sha}\n`;
      },
      log: async (args, opts) => {
        capturedArgs = args;
        capturedOpts = opts;
        return { all: [{ hash: '1234567890', message: 'test', date: '2026-10-15' }] };
      },
    };

    await getCommitLog({ git: mockGit, limit: 3, file: 'main.go', branch: 'feat' });
    assert.deepStrictEqual(capturedRaw, ['rev-parse', '--verify', '--quiet', 'feat^{commit}']);
    assert.deepStrictEqual(capturedArgs, [sha]);
    assert.strictEqual(capturedOpts.maxCount, 3);
    assert.strictEqual(capturedOpts.file, 'main.go');
    assert.strictEqual(capturedOpts.from, undefined);
  });

  await t.test('parseCommitLogOptions parses file and branch options', () => {
    assert.deepStrictEqual(parseCommitLogOptions([]), { limit: 5, file: undefined, branch: undefined, help: false });
    assert.deepStrictEqual(parseCommitLogOptions(['-n', '10', '-f', 'file.go', '-b', 'main']), {
      limit: 10,
      file: 'file.go',
      branch: 'main',
      help: false,
    });
    assert.deepStrictEqual(parseCommitLogOptions(['--file=main.go', '--branch=dev']), {
      limit: 5,
      file: 'main.go',
      branch: 'dev',
      help: false,
    });
  });

  await t.test('parseCommitLogOptions leaves a lone positional for resolution against the repo', () => {
    assert.strictEqual(parseCommitLogOptions(['release/v1.2']).refOrPath, 'release/v1.2');
    assert.strictEqual(parseCommitLogOptions(['README']).refOrPath, 'README');
    assert.deepStrictEqual(parseCommitLogOptions(['-b', 'dev', 'main.go']), {
      limit: 5,
      file: 'main.go',
      branch: 'dev',
      help: false,
    });
    assert.deepStrictEqual(parseCommitLogOptions(['-f', 'main.go', 'v1.2']), {
      limit: 5,
      file: 'main.go',
      branch: 'v1.2',
      help: false,
    });
    assert.deepStrictEqual(parseCommitLogOptions(['3', '--', 'main']), {
      limit: 3,
      file: 'main',
      branch: undefined,
      help: false,
    });
  });

  await t.test('parseCommitLogOptions rejects missing values, bad limits, unknown flags, and extra positionals', () => {
    assert.throws(() => parseCommitLogOptions(['-n']), /requires a value/);
    assert.throws(() => parseCommitLogOptions(['-f']), /requires a value/);
    assert.throws(() => parseCommitLogOptions(['10', '-b']), /requires a value/);
    assert.throws(() => parseCommitLogOptions(['--branch=']), /requires a value/);
    assert.throws(() => parseCommitLogOptions(['-n', 'abc']), /positive integer/);
    assert.throws(() => parseCommitLogOptions(['-n', '0']), /positive integer/);
    assert.throws(() => parseCommitLogOptions(['--grep', 'foo']), /Unknown option: --grep/);
    assert.throws(() => parseCommitLogOptions(['main', 'dev']), /Unexpected argument 'dev'/);
    assert.throws(() => parseCommitLogOptions(['--', 'a', 'b']), /Only one file path/);
    assert.strictEqual(parseCommitLogOptions(['-h', '--bogus']).help, true);
  });

  await t.test('resolveRefOrPath treats commit-ish values as branches and everything else as files', async () => {
    const seen = [];
    const mockGit = {
      raw: async (args) => {
        seen.push(args);
        if (args.at(-1) === 'release/v1.2^{commit}' || args.at(-1) === 'face^{commit}') {
          return 'abc\n';
        }
        if (args[1] === 'ls-files') {
          return args.at(-1) === 'face' ? 'face\0' : '';
        }
        throw new Error('fatal: Needed a single revision');
      },
    };
    assert.deepStrictEqual(await resolveRefOrPath({ git: mockGit, value: 'release/v1.2' }), { branch: 'release/v1.2' });
    assert.deepStrictEqual(await resolveRefOrPath({ git: mockGit, value: 'main.go' }), { file: 'main.go' });
    assert.deepStrictEqual(seen[0], ['rev-parse', '--verify', 'release/v1.2^{commit}']);
    assert.deepStrictEqual(seen[1], ['--literal-pathspecs', 'ls-files', '-z', '--', 'release/v1.2']);
  });

  await t.test('SKILL.md documents the same get_commit_log.js usage as its help text', async () => {
    const skillDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const skill = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8');
    const script = await fs.readFile(path.join(skillDir, 'scripts', 'get_commit_log.js'), 'utf8');
    const usage = script.match(/Usage: get_commit_log\.js ([^\n`]+)/)[1].trim();
    assert.ok(usage.includes('[-- file]'), usage);
    assert.ok(skill.includes(`node ./scripts/get_commit_log.js ${usage}`), `SKILL.md should show: ${usage}`);
  });

  await t.test('resolveRefOrPath refuses a value that is both a commit and a tracked path', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gcl-ambiguous-'));
    try {
      const run = (...args) => execFileAsync('git', args, { cwd: dir });
      await run('init', '-q');
      await run('config', 'user.name', 'Test');
      await run('config', 'user.email', 'test@example.com');
      await fs.writeFile(path.join(dir, 'notes'), 'x\n');
      await run('add', 'notes');
      await run('commit', '-q', '--no-gpg-sign', '-m', 'docs: notes');
      // A branch with the same name as a tracked file stands in for a hex-like file name.
      await run('branch', 'notes');
      await assert.rejects(
        resolveRefOrPath({ git: simpleGit(dir), value: 'notes' }),
        /'notes' is both a commit and a tracked path\. Use -b notes for the commit or -- notes for the path\./,
      );
      await run('branch', 'topic');
      assert.deepStrictEqual(await resolveRefOrPath({ git: simpleGit(dir), value: 'topic' }), { branch: 'topic' });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

test('git skill - getDeletedFile unit tests', async (t) => {
  await t.test('throws when file path is missing', async () => {
    await assert.rejects(async () => {
      await getDeletedFile({ filePath: '' });
    }, /Missing file path/);
  });

  await t.test('throws when file was never found in git history', async () => {
    const mockGit = {
      log: async () => ({ all: [] }),
    };

    await assert.rejects(async () => {
      await getDeletedFile({ git: mockGit, filePath: 'missing.go' });
    }, /never found in git history/);
  });

  await t.test('retrieves file contents from last commit show', async () => {
    const mockGit = {
      log: async () => ({ all: [{ hash: 'commit-hash-123' }] }),
      show: async (args) => {
        assert.deepStrictEqual(args, ['commit-hash-123:old-file.txt']);
        return 'historical content';
      },
    };

    const content = await getDeletedFile({ git: mockGit, filePath: 'old-file.txt' });
    assert.strictEqual(content, 'historical content');
  });

  await t.test('retrieves file contents from specific commit when commit is provided', async () => {
    let capturedArg = null;
    const mockGit = {
      show: async (args) => {
        capturedArg = args[0];
        return 'commit-specific content\n';
      },
    };

    const content = await getDeletedFile({ git: mockGit, filePath: 'file.go', commit: 'abc1234' });
    assert.strictEqual(content, 'commit-specific content\n');
    assert.strictEqual(capturedArg, 'abc1234:file.go');
  });

  await t.test('rejects a commit that git would read as an option', async () => {
    let showCalled = false;
    const mockGit = {
      show: async () => {
        showCalled = true;
        return '';
      },
    };

    for (const commit of ['--output=/tmp/leak', ' -p']) {
      await assert.rejects(
        getDeletedFile({ git: mockGit, filePath: 'file.go', commit }),
        /a commit or ref cannot start with '-'/,
      );
    }
    assert.strictEqual(showCalled, false, 'git show must not run with an option-like commit');
  });
});

test('git skill - getFilesChanged unit tests', async (t) => {
  await t.test('returns status and branch diff text', async () => {
    const mockGit = {
      branchLocal: async () => ({ all: ['main'] }),
      raw: async (args) => {
        if (args.includes('status')) {
          return ' M internal/provider.go\n';
        }
        if (args.includes('diff')) {
          return 'M\tinternal/provider.go\n';
        }
        return '';
      },
    };

    const result = await getFilesChanged({ git: mockGit });
    assert.strictEqual(result.baseBranch, 'main');
    assert.strictEqual(result.statusText, ' M internal/provider.go\n');
    assert.strictEqual(result.branchDiffText, 'M\tinternal/provider.go\n');
  });

  await t.test('supports explicit baseBranch and remote fallback', async () => {
    const mockGit = {
      branchLocal: async () => ({ all: ['feature-branch', 'remotes/origin/main'] }),
      raw: async (args) => {
        if (args.includes('status')) {
          return '';
        }
        if (args.includes('diff')) {
          return 'A\tnew_file.txt\n';
        }
        return '';
      },
    };

    const resultExplicit = await getFilesChanged({ git: mockGit, baseBranch: 'upstream/main' });
    assert.strictEqual(resultExplicit.baseBranch, 'upstream/main');
    assert.strictEqual(resultExplicit.branchDiffText, 'A\tnew_file.txt\n');

    const resultFallback = await getFilesChanged({ git: mockGit });
    assert.strictEqual(resultFallback.baseBranch, 'origin/main');

    const mockGitUpstream = {
      branchLocal: async () => ({
        all: ['feature-branch', 'remotes/origin/main', 'remotes/upstream/main'],
      }),
      raw: async () => '',
    };
    const resultUpstream = await getFilesChanged({ git: mockGitUpstream });
    assert.strictEqual(resultUpstream.baseBranch, 'upstream/main');
  });

  await t.test(
    'automatically resolves trunk or dev as base branch from PREFERRED_DEFAULT_BRANCHES in getFilesChanged',
    async () => {
      let checkedBase = null;
      const mockGit = {
        branchLocal: async () => ({ all: ['feature', 'trunk'] }),
        raw: async (args) => {
          if (args.includes('status')) {
            return '';
          }
          if (args.includes('merge-base')) {
            checkedBase = args[1];
            return 'trunk123\n';
          }
          return '';
        },
      };

      const res = await getFilesChanged({ git: mockGit });
      assert.strictEqual(res.baseBranch, 'trunk');
      assert.strictEqual(checkedBase, 'trunk');
    },
  );

  await t.test('resolves refs/remotes/ tracking branches in getFilesChanged', async () => {
    const mockGitRefs = {
      branchLocal: async () => ({
        all: ['feature', 'refs/remotes/upstream/dev'],
      }),
      raw: async () => '',
    };
    const res = await getFilesChanged({ git: mockGitRefs });
    assert.strictEqual(res.baseBranch, 'upstream/dev');
  });

  await t.test('parseFilesChangedArgs parses positional and flagged base branch', () => {
    assert.deepStrictEqual(parseFilesChangedArgs([]), { baseBranch: undefined });
    assert.deepStrictEqual(parseFilesChangedArgs(['main']), { baseBranch: 'main' });
    assert.deepStrictEqual(parseFilesChangedArgs(['-b', 'upstream/main']), { baseBranch: 'upstream/main' });
    assert.deepStrictEqual(parseFilesChangedArgs(['--base=main']), { baseBranch: 'main' });
    assert.deepStrictEqual(parseFilesChangedArgs(['--base', 'origin/master']), { baseBranch: 'origin/master' });
    assert.throws(() => parseFilesChangedArgs(['-b', 'main', 'extra_arg']), /Unexpected argument 'extra_arg'/);
    assert.deepStrictEqual(parseFilesChangedArgs(['feature-branch']), { baseBranch: 'feature-branch' });
    assert.deepStrictEqual(parseFilesChangedArgs(['--']), { baseBranch: undefined });
    assert.throws(
      () => parseFilesChangedArgs(['--', 'upstream/main']),
      /Unexpected argument 'upstream\/main' after '--'/,
    );
    assert.throws(() => parseFilesChangedArgs(['main', '--', 'x']), /after '--': this script takes no paths/);
  });

  await t.test('parseFilesChangedArgs rejects unknown options and missing values', () => {
    assert.throws(() => parseFilesChangedArgs(['--bsae', 'main']), /Unknown option '--bsae'/);
    assert.throws(() => parseFilesChangedArgs(['-x']), /Unknown option '-x'/);
    assert.throws(() => parseFilesChangedArgs(['-b']), /requires a value/);
    assert.throws(() => parseFilesChangedArgs(['--base=']), /requires a value/);
    assert.throws(() => parseFilesChangedArgs(['-b', '--output=x']), /Flag '-b' requires a ref, not '--output=x'/);
    assert.throws(() => parseFilesChangedArgs(['--base=-p']), /Flag '--base' requires a ref, not '-p'/);
  });
});

test('git skill - getDiffToReview unit tests', async (t) => {
  await t.test('calls git raw with --no-ext-diff, --no-color, and core.quotepath=false', async () => {
    const calls = [];
    const mockGit = {
      raw: async (args) => {
        calls.push(args);
        if (args.includes('--staged')) {
          return 'staged diff output';
        }
        return 'unstaged diff output';
      },
    };

    const result = await getDiffToReview({ git: mockGit });
    assert.strictEqual(result.staged, 'staged diff output');
    assert.strictEqual(result.unstaged, 'unstaged diff output');
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(calls[0], [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-ext-diff',
      '--no-color',
      '--staged',
      '--',
    ]);
    assert.deepStrictEqual(calls[1], ['-c', 'core.quotepath=false', 'diff', '--no-ext-diff', '--no-color', '--']);
  });

  await t.test('passes specific file paths when provided', async () => {
    const calls = [];
    const mockGit = {
      raw: async (args) => {
        calls.push(args);
        return 'file diff';
      },
    };

    const result = await getDiffToReview({ git: mockGit, files: ['main.go', 'README.md'] });
    assert.strictEqual(result.staged, 'file diff');
    assert.deepStrictEqual(calls[0], [
      '-c',
      'core.quotepath=false',
      'diff',
      '--no-ext-diff',
      '--no-color',
      '--staged',
      '--',
      'main.go',
      'README.md',
    ]);
  });

  await t.test('supports stagedOnly, unstagedOnly, statOnly, and nameOnly options', async () => {
    const calls = [];
    const mockGit = {
      raw: async (args) => {
        calls.push(args);
        return 'diff data';
      },
    };

    const stagedRes = await getDiffToReview({ git: mockGit, stagedOnly: true });
    assert.strictEqual(stagedRes.staged, 'diff data');
    assert.strictEqual(stagedRes.unstaged, '');
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].includes('--staged'));

    calls.length = 0;
    const unstagedRes = await getDiffToReview({ git: mockGit, unstagedOnly: true });
    assert.strictEqual(unstagedRes.staged, '');
    assert.strictEqual(unstagedRes.unstaged, 'diff data');
    assert.strictEqual(calls.length, 1);
    assert.ok(!calls[0].includes('--staged'));

    calls.length = 0;
    const statRes = await getDiffToReview({ git: mockGit, statOnly: true });
    assert.strictEqual(statRes.staged, 'diff data');
    assert.strictEqual(statRes.unstaged, 'diff data');
    assert.ok(calls[0].includes('--stat'));
    assert.ok(calls[1].includes('--stat'));

    calls.length = 0;
    const nameRes = await getDiffToReview({ git: mockGit, nameOnly: true });
    assert.strictEqual(nameRes.staged, 'diff data');
    assert.strictEqual(nameRes.unstaged, 'diff data');
    assert.ok(calls[0].includes('--name-only'));
    assert.ok(calls[1].includes('--name-only'));

    calls.length = 0;
    const headRes = await getDiffToReview({ git: mockGit, head: true });
    assert.strictEqual(headRes.head, 'diff data');
    assert.strictEqual(headRes.staged, '');
    assert.strictEqual(headRes.unstaged, '');
    assert.ok(calls[0].includes('HEAD'));

    const unbornGit = {
      raw: async () => {
        throw new Error('fatal: ambiguous argument "HEAD": unknown revision or path not in the working tree.');
      },
    };
    const unbornRes = await getDiffToReview({ git: unbornGit, head: true });
    assert.strictEqual(unbornRes.head, '');

    const corruptGit = {
      raw: async () => {
        throw new Error('fatal: index file corrupt');
      },
    };
    await assert.rejects(async () => {
      await getDiffToReview({ git: corruptGit, head: true });
    }, /index file corrupt/);
  });

  await t.test('parseDiffArgs separates flags and files correctly', () => {
    assert.deepStrictEqual(parseDiffArgs(['--staged']), {
      files: [],
      stagedOnly: true,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: false,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--unstaged', 'file1.txt', 'file2.txt']), {
      files: ['file1.txt', 'file2.txt'],
      stagedOnly: false,
      unstagedOnly: true,
      statOnly: false,
      nameOnly: false,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--cached', 'file1.txt']), {
      files: ['file1.txt'],
      stagedOnly: true,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: false,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--staged', '--unstaged', 'file1.txt']), {
      files: ['file1.txt'],
      stagedOnly: false,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: false,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--stat', 'file1.txt']), {
      files: ['file1.txt'],
      stagedOnly: false,
      unstagedOnly: false,
      statOnly: true,
      nameOnly: false,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--name-only', 'file1.txt']), {
      files: ['file1.txt'],
      stagedOnly: false,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: true,
      head: false,
      raw: false,
    });
    assert.deepStrictEqual(parseDiffArgs(['--head', '--raw', 'file1.txt']), {
      files: ['file1.txt'],
      stagedOnly: false,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: false,
      head: true,
      raw: true,
    });
    assert.deepStrictEqual(parseDiffArgs(['--', '--special-file.txt', 'file2.txt']), {
      files: ['--special-file.txt', 'file2.txt'],
      stagedOnly: false,
      unstagedOnly: false,
      statOnly: false,
      nameOnly: false,
      head: false,
      raw: false,
    });
  });
});

test('git skill - createCommit unit tests', async (t) => {
  await t.test('throws when on a detached HEAD', async () => {
    const mockGit = {
      branch: async () => ({ current: 'HEAD' }),
    };

    await assert.rejects(async () => {
      await createCommit({ git: mockGit, message: 'fix: test message' });
    }, /Cannot commit on a detached HEAD/);
  });

  await t.test('throws when on protected branch main or master', async () => {
    const mockGitMain = {
      branch: async () => ({ current: 'main' }),
    };
    await assert.rejects(async () => {
      await createCommit({ git: mockGitMain, message: 'fix: test message' });
    }, /Commits directly to the protected 'main' branch are not allowed/);

    const mockGitMaster = {
      branch: async () => ({ current: 'master' }),
    };
    await assert.rejects(async () => {
      await createCommit({ git: mockGitMaster, message: 'fix: test message' });
    }, /Commits directly to the protected 'master' branch are not allowed/);

    // Commit must refuse every branch push.js refuses, or --push strands the commit
    const defaultRefs = 'refs/remotes/upstream/HEAD\0refs/remotes/upstream/develop\nrefs/remotes/upstream/develop\0\n';
    const mockGitDevelop = {
      branch: async () => ({ current: 'develop' }),
      raw: async (args) => (args[0] === 'for-each-ref' ? defaultRefs : ''),
    };
    await assert.rejects(
      createCommit({ git: mockGitDevelop, message: 'fix: test message' }),
      /Commits directly to the protected 'develop' branch are not allowed\. 'develop' is protected because it is the default branch/,
    );
    const mockGitLeaf = { branch: async () => ({ current: 'fix/main' }), raw: async () => '' };
    await assert.rejects(
      createCommit({ git: mockGitLeaf, message: 'fix: test message' }),
      /protected 'fix\/main' branch/,
    );
  });

  await t.test('throws when staging area is empty', async () => {
    const { git } = makeRepoMock({ staged: [], unstaged: ['modified.js'] });
    await assert.rejects(createCommit({ git, message: 'fix: test message' }), /No staged changes found/);
  });

  await t.test('signs off and signs the commit by default when validation passes', async () => {
    const { git, calls } = makeRepoMock({ staged: ['internal/provider.go'] });
    const result = await createCommit({ git, message: 'feat: add support for new option', ...builtinChecks });

    assert.strictEqual(result.commit, 'def5678');
    assert.strictEqual(result.branch, 'feature/test-branch');
    assert.strictEqual(calls.gitCommit[0].msg, 'feat: add support for new option');
    assert.deepStrictEqual(calls.gitCommit[0].opts, { '-s': null, '-S': null });
    // Staged paths come from a NUL-delimited diff without rename detection.
    assert.deepStrictEqual(calls.diff[0], [
      '-c',
      'core.quotepath=false',
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-relative',
      '--cached',
    ]);
  });

  await t.test('passes --no-gpg-sign explicitly when gpgSign is false', async () => {
    const { git, calls } = makeRepoMock({ staged: ['docs/README.md'] });
    await createCommit({ git, message: 'docs: update readme', gpgSign: false, ...builtinChecks });
    assert.deepStrictEqual(calls.gitCommit[0].opts, { '-s': null, '--no-gpg-sign': null });
  });

  await t.test(
    'rejects feat commit when staged file contains internal/ but does not start with internal/',
    async () => {
      const { git } = makeRepoMock({ staged: ['docs/internal/example.md'] });
      await assert.rejects(
        createCommit({ git, message: 'feat: add support for new option', ...builtinChecks }),
        /Non-product change/,
      );
    },
  );

  await t.test('test files under a product root do not make the commit a product change', async () => {
    const { git } = makeRepoMock({ staged: ['internal/provider/resource_test.go'] });
    await assert.rejects(createCommit({ git, message: 'feat: add tests', ...builtinChecks }), /Non-product change/);
    const ok = makeRepoMock({ staged: ['internal/provider/resource_test.go'] });
    await createCommit({ git: ok.git, message: 'test: add tests', ...builtinChecks });
  });

  await t.test('hands the staged files and product impact to make lint-commit', async () => {
    const { git, calls } = makeRepoMock({ staged: ['internal/provider.go', 'docs/a b.md'] });
    const lintCalls = [];
    await createCommit({
      git,
      message: 'feat: add an option',
      checkSpellingFn: async () => ({ valid: true }),
      lintCommitFn: async (args) => {
        lintCalls.push(args);
        return { status: 'valid' };
      },
    });
    assert.strictEqual(lintCalls.length, 1);
    assert.deepStrictEqual(lintCalls[0].files, ['internal/provider.go', 'docs/a b.md']);
    assert.strictEqual(lintCalls[0].affectsProduct, true);
    assert.strictEqual(calls.gitCommit.length, 1);
  });

  await t.test('scoped commits validate unstaged changes to the scoped paths too', async () => {
    const { git, calls } = makeRepoMock({ staged: ['docs/README.md'], unstaged: ['internal/provider.go'] });
    const lintCalls = [];
    await createCommit({
      git,
      message: 'feat: add an option',
      files: ['docs/README.md', 'internal/provider.go'],
      checkSpellingFn: async () => ({ valid: true }),
      lintCommitFn: async (args) => {
        lintCalls.push(args);
        return { status: 'valid' };
      },
    });
    assert.deepStrictEqual(lintCalls[0].files, ['docs/README.md', 'internal/provider.go']);
    assert.strictEqual(lintCalls[0].affectsProduct, true);
    assert.strictEqual(calls.commit.length, 1);
  });

  await t.test('scoped commits record unstaged changes to the scoped paths without staging first', async () => {
    const { git, calls } = makeRepoMock({ staged: [], unstaged: ['docs/README.md'] });
    await createCommit({
      git,
      message: 'docs: update the readme',
      files: ['docs/README.md'],
      checkSpellingFn: async () => ({ valid: true }),
      lintCommitFn: async () => ({ status: 'valid' }),
    });
    assert.strictEqual(calls.commit.length, 1);
    const empty = makeRepoMock({ staged: [], unstaged: [] });
    await assert.rejects(
      createCommit({ git: empty.git, message: 'docs: x', files: ['docs/README.md'] }),
      /No changes to commit in the given paths/,
    );
  });

  await t.test('scoped commits check .aiexclude in the mocked root, not the working directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'git-mock-aiexclude-'));
    try {
      await fs.writeFile(path.join(root, '.aiexclude'), 'internal/\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      await fs.mkdir(path.join(root, 'internal'));
      await fs.writeFile(path.join(root, 'internal/provider.go'), 'package internal\n');
      const { git, calls } = makeRepoMock({ root, staged: ['docs/README.md'], unstaged: ['internal/provider.go'] });
      await assert.rejects(
        createCommit({
          git,
          message: 'feat: add an option',
          files: ['docs/README.md', 'internal/provider.go'],
          checkSpellingFn: async () => ({ valid: true }),
          lintCommitFn: async () => ({ status: 'valid' }),
        }),
        /aiexclude/,
      );
      assert.strictEqual(calls.gitCommit.length, 0);
      assert.strictEqual(calls.commit.length, 0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  await t.test('refuses the commit when make lint-commit rejects the message', async () => {
    const { git, calls } = makeRepoMock({ staged: ['docs/README.md'] });
    await assert.rejects(
      createCommit({
        git,
        message: 'docs: update',
        lintCommitFn: async () => ({ status: 'invalid', reason: 'subject is not allowed here' }),
      }),
      /subject is not allowed here/,
    );
    assert.strictEqual(calls.gitCommit.length, 0);
  });
});

test('git skill - getProductRoots and fileAffectsProduct', async (t) => {
  await t.test(
    'returns DEFAULT_PRODUCT_ROOTS when settings file is missing or lacks project.productPaths',
    async () => {
      const roots = await getProductRoots('/non/existent/path');
      assert.deepStrictEqual(roots, DEFAULT_PRODUCT_ROOTS);
    },
  );

  await t.test('fileAffectsProduct matches standard and custom roots correctly', () => {
    assert.strictEqual(fileAffectsProduct('internal/provider.go'), true);
    assert.strictEqual(fileAffectsProduct('docs/README.md'), false);
    assert.strictEqual(fileAffectsProduct('src/index.ts', ['src/']), true);
    assert.strictEqual(fileAffectsProduct('custom/app.py', ['custom/']), true);
    assert.strictEqual(fileAffectsProduct('other/app.py', ['custom/']), false);
  });

  await t.test('resolveProductRoots prefers settings, then detection, then defaults', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'product-roots-'));
    try {
      // Empty repo -> defaults.
      assert.deepStrictEqual(await resolveProductRoots(tmp), {
        roots: DEFAULT_PRODUCT_ROOTS,
        source: 'default',
        testFileSuffixes: ['_test.go'],
      });

      // rancher2-like layout: Go code in rancher2/, plus non-product dirs that also contain Go.
      await fs.mkdir(path.join(tmp, 'rancher2', 'nested'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'rancher2', 'nested', 'resource.go'), 'package rancher2\n');
      await fs.mkdir(path.join(tmp, 'examples'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'examples', 'main.go'), 'package main\n');
      await fs.mkdir(path.join(tmp, 'docs'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'docs', 'index.md'), '# docs\n');
      await fs.mkdir(path.join(tmp, '.hidden'), { recursive: true });
      await fs.writeFile(path.join(tmp, '.hidden', 'x.go'), 'package x\n');
      assert.deepStrictEqual(await detectProductRoots(tmp), ['rancher2/']);
      assert.deepStrictEqual(await resolveProductRoots(tmp), {
        roots: ['rancher2/'],
        source: 'detected',
        testFileSuffixes: ['_test.go'],
      });
      assert.deepStrictEqual(await getProductRoots(tmp), ['rancher2/']);

      // Root-level Go sources (e.g. a provider main.go) are product files matched exactly.
      await fs.writeFile(path.join(tmp, 'main.go'), 'package main\n');
      assert.deepStrictEqual(await detectProductRoots(tmp), ['main.go', 'rancher2/']);
      assert.strictEqual(fileAffectsProduct('main.go', await detectProductRoots(tmp)), true);
      assert.strictEqual(fileAffectsProduct('./main.go', await detectProductRoots(tmp)), true);
      assert.strictEqual(fileAffectsProduct('main.go.bak', await detectProductRoots(tmp)), false);
      assert.strictEqual(fileAffectsProduct('examples/main.go', await detectProductRoots(tmp)), false);
      await fs.rm(path.join(tmp, 'main.go'));

      // Configured project.productPaths wins over detection.
      await fs.mkdir(path.join(tmp, '.gemini'), { recursive: true });
      const configured = ['rancher/', 'rancher2/', 'internal/'];
      await fs.writeFile(
        path.join(tmp, '.gemini', 'settings.json'),
        JSON.stringify({ project: { productPaths: configured } }),
      );
      assert.deepStrictEqual(await readConfiguredProductRoots(tmp), configured);
      assert.deepStrictEqual(await resolveProductRoots(tmp), {
        roots: configured,
        source: 'settings',
        testFileSuffixes: ['_test.go'],
      });
      assert.strictEqual(fileAffectsProduct('rancher/client.go', await getProductRoots(tmp)), true);

      // Invalid settings values are ignored in favour of detection.
      await fs.writeFile(path.join(tmp, '.gemini', 'settings.json'), JSON.stringify({ project: { productPaths: [] } }));
      assert.strictEqual(await readConfiguredProductRoots(tmp), null);
      assert.strictEqual((await resolveProductRoots(tmp)).source, 'detected');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await t.test('validateCommitTitle aliases validateCommitMessage cleanly', () => {
    const res = validateCommitTitle('feat: add feature', true);
    assert.strictEqual(res.valid, true);
  });
});

test('git skill - parsePushArgs unit tests', async (t) => {
  await t.test('defaults to remote origin, empty branch, and false flags', () => {
    const parsed = parsePushArgs([]);
    assert.deepStrictEqual(parsed, {
      remote: 'origin',
      branch: '',
      force: false,
      setUpstream: false,
      dryRun: false,
      help: false,
    });
  });

  await t.test('parses help flags', () => {
    assert.strictEqual(parsePushArgs(['-h']).help, true);
    assert.strictEqual(parsePushArgs(['--help']).help, true);
  });

  await t.test('parses -f, --force, and --force-with-lease flags', () => {
    assert.strictEqual(parsePushArgs(['-f']).force, true);
    assert.strictEqual(parsePushArgs(['--force']).force, true);
    assert.strictEqual(parsePushArgs(['--force-with-lease']).force, true);
  });

  await t.test('parses -u and --set-upstream flags', () => {
    assert.strictEqual(parsePushArgs(['-u']).setUpstream, true);
    assert.strictEqual(parsePushArgs(['--set-upstream']).setUpstream, true);
  });

  await t.test('parses -n and --dry-run flags', () => {
    assert.strictEqual(parsePushArgs(['-n']).dryRun, true);
    assert.strictEqual(parsePushArgs(['--dry-run']).dryRun, true);
  });

  await t.test('parses -r and --remote flags with space or equals', () => {
    assert.strictEqual(parsePushArgs(['-r', 'my-fork']).remote, 'my-fork');
    assert.strictEqual(parsePushArgs(['--remote', 'my-fork']).remote, 'my-fork');
    assert.strictEqual(parsePushArgs(['-r=my-fork']).remote, 'my-fork');
    assert.strictEqual(parsePushArgs(['--remote=my-fork']).remote, 'my-fork');
  });

  await t.test('parses -b and --branch flags with space or equals', () => {
    assert.strictEqual(parsePushArgs(['-b', 'feature/test']).branch, 'feature/test');
    assert.strictEqual(parsePushArgs(['--branch', 'feature/test']).branch, 'feature/test');
    assert.strictEqual(parsePushArgs(['-b=feature/test']).branch, 'feature/test');
    assert.strictEqual(parsePushArgs(['--branch=feature/test']).branch, 'feature/test');
  });

  await t.test('parses positional arguments for branch or remote + branch', () => {
    const single = parsePushArgs(['feature/branch-name']);
    assert.strictEqual(single.remote, 'origin');
    assert.strictEqual(single.branch, 'feature/branch-name');

    const two = parsePushArgs(['my-remote', 'feature/branch-name']);
    assert.strictEqual(two.remote, 'my-remote');
    assert.strictEqual(two.branch, 'feature/branch-name');
  });
  await t.test('reports a missing -r/-b value instead of falling back to the defaults', () => {
    assert.strictEqual(parsePushArgs(['-b']).error, "Option '-b' requires a value.");
    assert.strictEqual(parsePushArgs(['--branch', '-f']).error, "Option '--branch' requires a value.");
    assert.strictEqual(parsePushArgs(['--branch=']).error, "Option '--branch' requires a value.");
    assert.strictEqual(parsePushArgs(['-r=']).error, "Option '-r' requires a value.");
    assert.strictEqual(parsePushArgs(['-r', 'fork']).error, undefined);
    assert.strictEqual(
      parsePushArgs(['--force-push']).error,
      "Unknown option '--force-push'. Run with --help for usage.",
    );
    assert.strictEqual(parseAmendArgs(['-m']).error, "Option '-m' requires a value.");
    assert.strictEqual(parseAmendArgs(['-m', '-p']).push, false);
    assert.strictEqual(parseAmendArgs(['-p', '-b']).error, "Option '-b' requires a value.");
    assert.strictEqual(parseAmendArgs(['--remote=']).error, "Option '--remote' requires a value.");
    assert.strictEqual(parseAmendArgs(['-p', '-r', 'fork']).error, undefined);
  });

  await t.test('rejects an empty --base= in the branch diff scripts', () => {
    assert.throws(() => parseBranchChangesArgs(['--base=']), /Flag '--base' requires a value\./);
    assert.throws(() => parseFilesChangedArgs(['-b=']), /Flag '-b' requires a value\./);
  });
});

test('git skill - validatePushTarget guardrails', async (t) => {
  await t.test('exports PROTECTED_BRANCHES and CANONICAL_UPSTREAM_PATTERNS correctly', () => {
    assert.ok(PROTECTED_BRANCHES.includes('main'));
    assert.ok(PROTECTED_BRANCHES.includes('master'));
    assert.ok(CANONICAL_UPSTREAM_PATTERNS.some((p) => p.test('github.com/rancher/repo')));
  });

  await t.test('throws when branch is empty or HEAD', () => {
    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: '' });
    }, /Cannot push on a detached HEAD/);

    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'HEAD' });
    }, /Cannot push on a detached HEAD/);
  });

  await t.test('throws when branch is protected main or master', () => {
    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'main' });
    }, /Pushing directly to protected branch 'main' is strictly prohibited/);

    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'master' });
    }, /Pushing directly to protected branch 'master' is strictly prohibited/);

    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'MAIN' });
    }, /Pushing directly to protected branch 'MAIN' is strictly prohibited/);
  });

  await t.test('throws when remote is not origin', () => {
    assert.throws(() => {
      validatePushTarget({ remote: 'upstream', branch: 'feature/safe-branch' });
    }, /Pushing directly to remote 'upstream' is strictly prohibited/);

    assert.throws(() => {
      validatePushTarget({ remote: 'backup', branch: 'feature/safe-branch' });
    }, /Pushing directly to remote 'backup' is strictly prohibited/);
  });

  await t.test('throws when remote URL points to canonical upstream organization', () => {
    const canonicalRemotes = [
      {
        name: 'origin',
        refs: {
          push: 'git@github.com:rancher/terraform-provider-file.git',
          fetch: 'git@github.com:rancher/terraform-provider-file.git',
        },
      },
    ];

    assert.throws(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: canonicalRemotes,
      });
    }, /Pushing to canonical upstream repository URL/);

    const sandboxRemotes = [
      {
        name: 'origin',
        refs: {
          push: 'https://github.com/rancher-sandbox/test-repo.git',
        },
      },
    ];

    assert.throws(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: sandboxRemotes,
      });
    }, /Pushing to canonical upstream repository URL/);
  });

  await t.test('allows valid fork remote and feature branch', () => {
    const forkRemotes = [
      {
        name: 'origin',
        refs: {
          push: 'git@github.com:matttrach/terraform-provider-file.git',
          fetch: 'git@github.com:matttrach/terraform-provider-file.git',
        },
      },
    ];

    assert.doesNotThrow(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: forkRemotes,
      });
    });
  });

  await t.test('allows valid fork remote with dots in repository name', () => {
    const dotRemotes = [
      {
        name: 'origin',
        refs: { push: 'git@github.com:alice/provider.v2.git' },
      },
    ];

    assert.doesNotThrow(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: dotRemotes,
      });
    });
  });

  await t.test('refuses a remote default branch that is not main or master', () => {
    const remotesList = [{ name: 'origin', refs: { push: 'git@github.com:alice/provider.git' } }];
    assert.throws(
      () => validatePushTarget({ remote: 'origin', branch: 'develop', remotesList, defaultBranches: ['develop'] }),
      /protected branch 'develop'.*default branch \(HEAD\) of a remote.*git remote set-head <remote> --auto/,
    );
    assert.doesNotThrow(() =>
      validatePushTarget({ remote: 'origin', branch: 'develop', remotesList, defaultBranches: ['trunk'] }),
    );
  });

  await t.test('protectedBranchHint explains only the remote-default protection', () => {
    assert.strictEqual(protectedBranchHint('main'), '');
    assert.strictEqual(protectedBranchHint('fix/Master'), '');
    assert.match(
      protectedBranchHint('develop'),
      /'develop' is protected because it is the default branch \(HEAD\) of a remote/,
    );
  });
});

test('git skill - checkBranchAncestry unit tests', async (t) => {
  await t.test('returns isBehind false when remote branch does not exist on remote (fetch fails)', async () => {
    const mockGit = {
      fetch: async () => {
        throw new Error("fatal: couldn't find remote ref feature/new-branch");
      },
    };

    const res = await checkBranchAncestry({
      git: mockGit,
      remote: 'origin',
      branch: 'feature/new-branch',
    });

    assert.deepStrictEqual(res, { isBehind: false, behindCount: 0 });
  });

  await t.test('throws and fails closed when fetch fails due to network or auth error', async () => {
    let fetches = 0;
    const sleeps = [];
    const mockGit = {
      fetch: async () => {
        fetches++;
        throw new Error('fatal: Could not resolve host: github.com');
      },
    };

    await assert.rejects(async () => {
      await checkBranchAncestry({
        git: mockGit,
        remote: 'origin',
        branch: 'feature/network-fail',
        retry: { maxAttempts: 3, sleep: async (ms) => sleeps.push(ms) },
      });
    }, /Failed to verify branch ancestry against remote 'origin\/feature\/network-fail'/);
    // A network error is transient, so it is retried before failing closed
    assert.strictEqual(fetches, 3);
    assert.strictEqual(sleeps.length, 2);
  });

  await t.test('retries a transient fetch failure and then compares ancestry', async () => {
    let fetches = 0;
    const mockGit = {
      fetch: async () => {
        fetches++;
        if (fetches === 1) {
          throw new Error('fatal: unable to access: Connection reset by peer');
        }
      },
      raw: async () => '0\n',
    };
    const res = await checkBranchAncestry({
      git: mockGit,
      remote: 'origin',
      branch: 'feature/flaky',
      retry: { sleep: async () => {} },
    });
    assert.deepStrictEqual(res, { isBehind: false, behindCount: 0 });
    assert.strictEqual(fetches, 2);
  });

  await t.test('does not retry a missing remote branch', async () => {
    let fetches = 0;
    const mockGit = {
      fetch: async () => {
        fetches++;
        throw new Error("fatal: couldn't find remote ref feature/new-branch");
      },
    };
    await checkBranchAncestry({ git: mockGit, remote: 'origin', branch: 'feature/new-branch' });
    assert.strictEqual(fetches, 1);
  });

  await t.test('returns isBehind true when rev-list returns positive commit count', async () => {
    const mockGit = {
      fetch: async () => {},
      raw: async (args) => {
        if (args[0] === 'rev-list') {
          return '3\n';
        }
        return '';
      },
    };

    const res = await checkBranchAncestry({
      git: mockGit,
      remote: 'origin',
      branch: 'feature/existing-branch',
    });

    assert.deepStrictEqual(res, { isBehind: true, behindCount: 3 });
  });

  await t.test('returns isBehind false when rev-list returns zero commits', async () => {
    const mockGit = {
      fetch: async () => {},
      raw: async (args) => {
        if (args[0] === 'rev-list') {
          return '0\n';
        }
        return '';
      },
    };

    const res = await checkBranchAncestry({
      git: mockGit,
      remote: 'origin',
      branch: 'feature/existing-branch',
    });

    assert.deepStrictEqual(res, { isBehind: false, behindCount: 0 });
  });
});

test('git skill - pushBranch unit tests', async (t) => {
  await t.test('pushes branch to origin with default flags and an explicit refspec', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/safe-branch' });
    const res = await pushBranch({ git });
    assert.strictEqual(res.remote, 'origin');
    assert.strictEqual(res.branch, 'feature/safe-branch');
    assert.strictEqual(res.pushed, true);
    assert.deepStrictEqual(calls.push, [
      { remote: 'origin', ref: 'refs/heads/feature/safe-branch:refs/heads/feature/safe-branch', flags: [] },
    ]);
    assert.deepStrictEqual(
      calls.raw.find((a) => a[0] === 'check-ref-format'),
      ['check-ref-format', '--branch', 'feature/safe-branch'],
    );
    assert.deepStrictEqual(
      calls.raw.find((a) => a[0] === 'rev-list'),
      ['rev-list', '--count', 'refs/heads/feature/safe-branch..refs/remotes/origin/feature/safe-branch'],
    );
  });

  await t.test('refuses to push to a remote default branch, the same policy rename and rebase use', async () => {
    const { git, calls } = makeRepoMock({ branch: 'develop', defaultBranch: 'develop' });
    await assert.rejects(pushBranch({ git }), /protected branch 'develop'/);
    assert.deepStrictEqual(calls.push, []);
    const other = makeRepoMock({ branch: 'feature/x', defaultBranch: 'develop' });
    assert.strictEqual((await pushBranch({ git: other.git })).pushed, true);
  });

  await t.test('force pushes with a lease and --force-if-includes, without fetching first', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/safe-branch' });
    const res = await pushBranch({
      git,
      branch: 'feature/explicit-branch',
      force: true,
      setUpstream: true,
      dryRun: true,
    });

    assert.strictEqual(res.force, true);
    assert.strictEqual(res.setUpstream, true);
    assert.strictEqual(res.dryRun, true);
    assert.strictEqual(res.pushed, false);
    assert.deepStrictEqual(calls.push[0].flags, ['--force-with-lease', '--force-if-includes', '-u', '--dry-run']);
    assert.deepStrictEqual(calls.fetch, []);

    // A real (non-dry-run) force push must not fetch either: that would refresh the lease.
    const real = makeRepoMock({ branch: 'feature/safe-branch' });
    await pushBranch({ git: real.git, force: true });
    assert.deepStrictEqual(real.calls.fetch, []);
    assert.ok(!real.calls.raw.some((a) => a[0] === 'rev-list'));
  });

  await t.test('rejects branch arguments that are refspecs or invalid ref names', async () => {
    for (const branch of ['feat:main', 'HEAD:main', ':feature', '+feature', 'feature..x', 'feature.lock']) {
      const { git, calls } = makeRepoMock({ branch: 'feature/safe-branch' });
      await assert.rejects(pushBranch({ git, branch }), /branch/i, branch);
      assert.deepStrictEqual(calls.push, [], branch);
      assert.deepStrictEqual(calls.fetch, [], branch);
    }
    for (const branch of ['feat:main', ':feature', '+feat', 'HEAD:main']) {
      assert.throws(() => assertPlainBranchName(branch), /branch/i, branch);
    }
    assert.doesNotThrow(() => assertPlainBranchName('feature/ok-1.2'));
  });

  await t.test('surfaces git check-ref-format rejections as invalid branch names', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/safe-branch' });
    const raw = git.raw;
    git.raw = async (args) => {
      if (args[0] === 'check-ref-format') {
        throw new Error("fatal: 'feature/x' is not a valid branch name");
      }
      return raw(args);
    };
    await assert.rejects(pushBranch({ git, branch: 'feature/x' }), /Invalid branch name 'feature\/x'/);
    assert.deepStrictEqual(calls.push, []);
  });

  await t.test('retries a push that fails with a transient error', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/flaky' });
    const push = git.push;
    git.push = async (...args) => {
      await push(...args);
      if (calls.push.length === 1) {
        throw new Error('fatal: unable to access: The requested URL returned error: 503');
      }
      return { pushed: [] };
    };
    const sleeps = [];
    const res = await pushBranch({ git, force: true, retry: { sleep: async (ms) => sleeps.push(ms) } });
    assert.strictEqual(res.pushed, true);
    assert.strictEqual(calls.push.length, 2);
    assert.strictEqual(sleeps.length, 1);
    assert.ok(sleeps[0] >= 3000);
  });

  await t.test('does not retry a rejected push', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/stale' });
    git.push = async (remote, ref, flags) => {
      calls.push.push({ remote, ref, flags });
      throw new Error('! [rejected] feature/stale -> feature/stale (stale info)');
    };
    await assert.rejects(pushBranch({ git, force: true }), /stale info/);
    assert.strictEqual(calls.push.length, 1);
  });

  await t.test('throws when local branch is behind remote', async () => {
    const mockGit = {
      branch: async () => ({ current: 'feature/behind-branch' }),
      getRemotes: async () => [{ name: 'origin', refs: { push: 'git@github.com:user/repo.git' } }],
      fetch: async () => {},
      raw: async () => '2\n',
      push: async () => {},
    };

    await assert.rejects(async () => {
      await pushBranch({ git: mockGit, branch: 'feature/behind-branch' });
    }, /is behind 'origin\/feature\/behind-branch' by 2 commit\(s\)/);
  });

  await t.test('enforces target guardrails before push', async () => {
    const mockGit = {
      branch: async () => ({ current: 'main' }),
      getRemotes: async () => [{ name: 'origin', refs: { push: 'git@github.com:user/repo.git' } }],
    };

    await assert.rejects(async () => {
      await pushBranch({ git: mockGit, branch: 'main' });
    }, /Pushing directly to protected branch 'main' is strictly prohibited/);
  });
});

test('git skill - commit.js with --push unit tests', async (t) => {
  await t.test('parseCommitOptions extracts message, push, and push options', () => {
    const parsed1 = parseCommitOptions(['-m', 'fix: test message']);
    assert.strictEqual(parsed1.message, 'fix: test message');
    assert.strictEqual(parsed1.push, false);

    const parsed2 = parseCommitOptions(['-m', 'fix: test message', '-p']);
    assert.strictEqual(parsed2.message, 'fix: test message');
    assert.strictEqual(parsed2.push, true);
    assert.strictEqual(parsed2.pushArgs.force, false);

    const parsed3 = parseCommitOptions(['-p', '-f', '-u', '-m', 'fix: test message']);
    assert.strictEqual(parsed3.message, 'fix: test message');
    assert.strictEqual(parsed3.push, true);
    assert.strictEqual(parsed3.pushArgs.force, true);
    assert.strictEqual(parsed3.pushArgs.setUpstream, true);

    const parsed4 = parseCommitOptions(['-m', 'fix: test message', '--files', 'file1.js', 'file2.js']);
    assert.strictEqual(parsed4.message, 'fix: test message');
    assert.deepStrictEqual(parsed4.files, ['file1.js', 'file2.js']);

    // Everything after `--` is a file, even when it looks like a flag.
    const parsed5 = parseCommitOptions(['-m', 'docs: x', '--', '-A', '--amend', '-p', 'a.txt']);
    assert.strictEqual(parsed5.message, 'docs: x');
    assert.strictEqual(parsed5.push, false);
    assert.deepStrictEqual(parsed5.files, ['-A', '--amend', '-p', 'a.txt']);

    // -s/--signoff (as with git commit -s and amend.js) is accepted; signoff is always added
    for (const flag of ['-s', '--signoff']) {
      const parsed = parseCommitOptions([flag, '-m', 'fix: signed']);
      assert.strictEqual(parsed.message, 'fix: signed');
      assert.ok(!parsed.help);
    }
  });

  await t.test('parseCommitOptions keeps -m values literal and rejects empty --files', () => {
    const parsed = parseCommitOptions(['-m', '-p', '-m', 'body']);
    assert.strictEqual(parsed.push, false);
    assert.strictEqual(parsed.message, '-p\n\nbody');
    const dashes = parseCommitOptions(['-m', '--', '--', 'a.txt']);
    assert.strictEqual(dashes.message, '--');
    assert.deepStrictEqual(dashes.files, ['a.txt']);
    const dashesOnly = parseCommitOptions(['--message', '--']);
    assert.strictEqual(dashesOnly.message, '--');
    assert.strictEqual(dashesOnly.files, undefined);
    assert.throws(() => parseCommitOptions(['-m', 'docs: x', '--files']), /'--files' requires at least one path/);
    assert.throws(() => parseCommitOptions(['-m', 'docs: x', '--files', '-p']), /'--files' requires at least one path/);
    assert.throws(() => parseCommitOptions(['--push-it', '-m', 'docs: x']), /Unknown option '--push-it'/);
  });

  await t.test('parseCommitOptions reports help, but not for a -h message or file', () => {
    assert.strictEqual(parseCommitOptions(['-h']).help, true);
    assert.strictEqual(parseCommitOptions(['-m', 'x', '--help']).help, true);
    // Help wins over later validation errors
    assert.strictEqual(parseCommitOptions(['--help', '--files']).help, true);
    const message = parseCommitOptions(['-m', '-h']);
    assert.ok(!message.help);
    assert.strictEqual(message.message, '-h');
    const file = parseCommitOptions(['-m', 'docs: x', '--', '-h']);
    assert.ok(!file.help);
    assert.deepStrictEqual(file.files, ['-h']);
  });

  await t.test('parseCommitOptions signs by default and honors --no-gpg-sign', () => {
    assert.strictEqual(parseCommitOptions([]).gpgSign, true);
    assert.strictEqual(parseCommitOptions(['-m', 'docs: x']).gpgSign, true);
    assert.strictEqual(parseCommitOptions(['-S', '-m', 'docs: x']).gpgSign, true);
    const parsed = parseCommitOptions(['--no-gpg-sign', '-m', 'docs: x']);
    assert.strictEqual(parsed.gpgSign, false);
    assert.strictEqual(parsed.message, 'docs: x');
  });

  await t.test('createCommit commits scoped files via a NUL pathspec file, not argv', async () => {
    let pathspecContents = null;
    let pathspecFile = null;
    const files = ['docs/README.md', '--amend', ...Array.from({ length: 150 }, (_, i) => `docs/${i}.md`)];
    const { git, calls } = makeRepoMock({ branch: 'feature/commit-scoped-test', staged: ['docs/README.md'] });
    git.commit = async () => {
      throw new Error('scoped commits must not use git.commit (no -- separator)');
    };
    const raw = git.raw;
    git.raw = async (args) => {
      if (args[0] === 'commit') {
        pathspecFile = args.find((a) => a.startsWith('--pathspec-from-file=')).slice('--pathspec-from-file='.length);
        pathspecContents = await fs.readFile(pathspecFile, 'utf8');
      }
      return raw(args);
    };

    const summary = await createCommit({ git, message: 'docs: update readme', files, ...builtinChecks });

    assert.strictEqual(summary.commit, 'fed4321');
    assert.strictEqual(summary.branch, 'feature/commit-scoped-test');
    const rawArgs = calls.commit[0];
    assert.deepStrictEqual(rawArgs.slice(0, 5), ['commit', '-s', '-S', '-m', 'docs: update readme']);
    assert.ok(rawArgs.includes('--pathspec-file-nul'));
    assert.ok(!rawArgs.some((a) => files.includes(a)), 'paths must not appear in argv');
    assert.deepStrictEqual(pathspecContents.split('\0').slice(0, -1), files);
    await assert.rejects(fs.access(pathspecFile), 'pathspec file is removed after the commit');
    // The scoped diffs are chunked (152 paths > 100 per chunk) and every chunk uses `--`:
    // two chunks for the staged diff, then two for the unstaged diff of the same paths.
    assert.strictEqual(calls.diff.length, 4);
    for (const args of calls.diff.slice(0, 2)) {
      assert.deepStrictEqual(args.slice(7, 10), ['--no-relative', '--cached', '--']);
    }
    for (const args of calls.diff.slice(2)) {
      assert.deepStrictEqual(args.slice(7, 9), ['--no-relative', '--']);
    }
    assert.deepStrictEqual(
      calls.diff.slice(0, 2).flatMap((a) => a.slice(10)),
      files,
    );
  });

  await t.test('createCommit --no-gpg-sign applies to scoped commits too', async () => {
    const { git, calls } = makeRepoMock({ staged: ['docs/README.md'] });
    await createCommit({ git, message: 'docs: x', files: ['docs/README.md'], gpgSign: false, ...builtinChecks });
    assert.deepStrictEqual(calls.commit[0].slice(0, 3), ['commit', '-s', '--no-gpg-sign']);
  });

  await t.test('createCommit invokes pushBranch when push is true', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/commit-push-test', staged: ['docs/README.md'] });
    const result = await createCommit({
      git,
      message: 'docs: update readme documentation',
      ...builtinChecks,
      push: true,
      pushOptions: { setUpstream: true },
    });

    assert.strictEqual(result.commit, 'def5678');
    assert.strictEqual(result.branch, 'feature/commit-push-test');
    assert.ok(result.pushResult);
    assert.strictEqual(result.pushResult.remote, 'origin');
    assert.strictEqual(result.pushResult.branch, 'feature/commit-push-test');
    assert.deepStrictEqual(calls.push, [
      {
        remote: 'origin',
        ref: 'refs/heads/feature/commit-push-test:refs/heads/feature/commit-push-test',
        flags: ['-u'],
      },
    ]);
  });

  await t.test('createCommit rejects conflicting branch push override', async () => {
    const { git: mockGit } = makeRepoMock({ branch: 'feature/branch-a', staged: ['docs/README.md'] });

    await assert.rejects(async () => {
      await createCommit({
        git: mockGit,
        message: 'docs: test commit',
        ...builtinChecks,
        push: true,
        pushOptions: { branch: 'feature/different-branch' },
      });
    }, /Cannot push branch 'feature\/different-branch' after committing to 'feature\/branch-a'/);
  });
});

test('git skill - enhanced validatePushTarget guardrails', async (t) => {
  await t.test('throws when branch ends with /main or /master', () => {
    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'origin/main' });
    }, /Pushing directly to protected branch 'origin\/main' is strictly prohibited/);

    assert.throws(() => {
      validatePushTarget({ remote: 'origin', branch: 'feature/master' });
    }, /Pushing directly to protected branch 'feature\/master' is strictly prohibited/);
  });

  await t.test('throws when remote name is not origin', () => {
    assert.throws(() => {
      validatePushTarget({ remote: 'rancher', branch: 'feature/safe-branch' });
    }, /Pushing directly to remote 'rancher' is strictly prohibited/);

    assert.throws(() => {
      validatePushTarget({ remote: 'rancher/fork', branch: 'feature/safe-branch' });
    }, /Pushing directly to remote 'rancher\/fork' is strictly prohibited/);
  });

  await t.test('throws when remote is not configured in remotesList', () => {
    assert.throws(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: [{ name: 'other', refs: { push: 'git@github.com:myuser/repo.git' } }],
      });
    }, /Remote 'origin' is not configured in git remotes/);
  });

  await t.test('throws when remote has no configured push or fetch URL', () => {
    const emptyUrlRemotes = [
      {
        name: 'origin',
        refs: {},
      },
    ];

    assert.throws(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: emptyUrlRemotes,
      });
    }, /has no configured push or fetch URL/);
  });

  await t.test('throws when fork owner does not match allowedOwner', () => {
    const forkRemotes = [
      {
        name: 'origin',
        refs: { push: 'git@github.com:otheruser/terraform-provider-file.git' },
      },
    ];

    assert.throws(() => {
      validatePushTarget({
        remote: 'origin',
        branch: 'feature/safe-branch',
        remotesList: forkRemotes,
        allowedOwner: 'myexpecteduser',
      });
    }, /does not match expected fork identity/);
  });

  await t.test('throws when getRemotes fails or returns empty in pushBranch', async () => {
    const mockGitError = {
      branch: async () => ({ current: 'feature/safe-branch' }),
      getRemotes: async () => {
        throw new Error('git error');
      },
    };

    await assert.rejects(async () => pushBranch({ git: mockGitError }), /Failed to discover configured git remotes/);

    const mockGitEmpty = {
      branch: async () => ({ current: 'feature/safe-branch' }),
      getRemotes: async () => [],
    };

    await assert.rejects(async () => pushBranch({ git: mockGitEmpty }), /No configured git remotes found/);
  });
});

test('git skill - parseAmendArgs unit tests', async (t) => {
  await t.test('defaults to empty message, signoff true, resetAuthor false, push false, remote origin', () => {
    const parsed = parseAmendArgs([]);
    assert.deepStrictEqual(parsed, {
      message: '',
      signoff: true,
      resetAuthor: false,
      gpgSign: true,
      push: false,
      remote: 'origin',
      branch: '',
      dryRun: false,
      help: false,
    });
  });

  await t.test('parses -m / --message flags', () => {
    assert.strictEqual(parseAmendArgs(['-m', 'fix: amended title']).message, 'fix: amended title');
    assert.strictEqual(parseAmendArgs(['--message=fix: amended title']).message, 'fix: amended title');
  });

  await t.test('parses -s, --signoff, and --no-signoff', () => {
    assert.strictEqual(parseAmendArgs(['--no-signoff']).signoff, false);
    assert.strictEqual(parseAmendArgs(['--no-signoff', '-s']).signoff, true);
    assert.strictEqual(parseAmendArgs(['--no-signoff', '--signoff']).signoff, true);
  });

  await t.test('parses --reset-author, -p / --push, -n / --dry-run, and help flags', () => {
    const parsed = parseAmendArgs(['--reset-author', '-p', '-n', '-h']);
    assert.strictEqual(parsed.resetAuthor, true);
    assert.strictEqual(parsed.push, true);
    assert.strictEqual(parsed.dryRun, true);
    assert.strictEqual(parsed.help, true);
  });

  await t.test('parses -S and --no-gpg-sign', () => {
    assert.strictEqual(parseAmendArgs(['-S']).gpgSign, true);
    assert.strictEqual(parseAmendArgs(['--no-gpg-sign']).gpgSign, false);
  });

  await t.test('parses -r and -b flags', () => {
    const parsed = parseAmendArgs(['-r', 'my-remote', '-b', 'feature/branch']);
    assert.strictEqual(parsed.remote, 'my-remote');
    assert.strictEqual(parsed.branch, 'feature/branch');
  });
});

test('git skill - amendCommit unit tests', async (t) => {
  await t.test('throws when on a detached HEAD', async () => {
    const mockGit = {
      branch: async () => ({ current: 'HEAD' }),
    };

    await assert.rejects(async () => {
      await amendCommit({ git: mockGit });
    }, /Cannot amend on a detached HEAD/);
  });

  await t.test('throws when on protected branch main or master', async () => {
    const mockGit = {
      branch: async () => ({ current: 'main' }),
    };

    await assert.rejects(async () => {
      await amendCommit({ git: mockGit });
    }, /Amending commits directly on protected branch 'main' is strictly prohibited/);
  });

  await t.test('throws on a remote default branch, the same policy push, rename, and rebase use', async () => {
    const { git } = makeRepoMock({ branch: 'develop', defaultBranch: 'develop' });
    await assert.rejects(
      amendCommit({ git, ...builtinChecks }),
      /protected branch 'develop'.*default branch \(HEAD\) of a remote/,
    );
  });

  await t.test('throws when branch argument does not match current checked out branch', async () => {
    const mockGit = {
      branch: async () => ({ current: 'feature/test-amend' }),
    };

    await assert.rejects(async () => {
      await amendCommit({ git: mockGit, branch: 'other-branch' });
    }, /Cannot amend branch 'other-branch' while checked out on 'feature\/test-amend'/);
  });

  await t.test('throws when repository has no commits to amend', async () => {
    const mockGit = {
      branch: async () => ({ current: 'feature/test-amend' }),
      getRemotes: async () => [{ name: 'origin', refs: { push: 'git@github.com:myuser/repo.git' } }],
      log: async () => ({ latest: null }),
    };

    await assert.rejects(async () => {
      await amendCommit({ git: mockGit });
    }, /No commits found in repository to amend/);
  });

  await t.test('keeps the full previous message with --no-edit, signing off and signing', async () => {
    const body =
      'docs: previous commit message\n\nLonger body.\n\nCo-authored-by: A <a@example.com>\nSigned-off-by: B <b@example.com>\n';
    const { git, calls } = makeRepoMock({ branch: 'feature/test-amend', body, amendFiles: ['docs/README.md'] });
    const validated = [];
    const res = await amendCommit({
      git,
      checkSpellingFn: async () => ({ valid: true }),
      lintCommitFn: async (args) => {
        validated.push(args);
        return { status: 'valid' };
      },
    });

    assert.strictEqual(res.commit, 'fed4321');
    assert.strictEqual(res.branch, 'feature/test-amend');
    assert.strictEqual(res.message, body.trimEnd());
    // The whole message (body and trailers) is validated, not only the subject.
    assert.strictEqual(validated[0].message, body.trimEnd());
    assert.deepStrictEqual(validated[0].files, ['docs/README.md']);
    assert.deepStrictEqual(calls.commit, [['commit', '--amend', '-s', '-S', '--no-edit']]);
    assert.ok(calls.raw.some((a) => a.join(' ') === 'log -1 --format=%B'));
    assert.ok(calls.diff.some((a) => a.includes('HEAD~1') && a.includes('--cached')));
  });

  await t.test('validates a reused BREAKING CHANGE footer from the body', async () => {
    const body = 'docs: previous message\n\nBREAKING CHANGE: drops an option\n';
    const { git, calls } = makeRepoMock({ branch: 'feature/test-amend', body, amendFiles: ['docs/README.md'] });
    await assert.rejects(amendCommit({ git, ...builtinChecks }), /Non-product change/);
    assert.deepStrictEqual(calls.commit, []);
  });

  await t.test('lists the whole index for a root commit', async () => {
    const { git, calls } = makeRepoMock({
      branch: 'feature/test-amend',
      body: 'docs: root\n',
      hasParent: false,
      amendFiles: ['internal/a.go'],
    });
    const validated = [];
    await amendCommit({
      git,
      lintCommitFn: async (args) => {
        validated.push(args);
        return { status: 'valid' };
      },
    });
    assert.deepStrictEqual(validated[0].files, ['internal/a.go']);
    assert.strictEqual(validated[0].affectsProduct, true);
    assert.ok(!calls.diff.some((a) => a.includes('HEAD~1')));
  });

  await t.test('updates commit message and supports resetAuthor and dryRun', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/test-amend', body: 'old message\n' });
    const res = await amendCommit({
      git,
      message: 'docs: updated message',
      resetAuthor: true,
      dryRun: true,
      push: true,
      ...builtinChecks,
    });

    assert.strictEqual(res.dryRun, true);
    assert.strictEqual(res.commit, 'abc1234');
    assert.strictEqual(res.message, 'docs: updated message');
    assert.strictEqual(res.pushResult.pushed, false);
    assert.strictEqual(res.pushResult.dryRun, true);
    assert.deepStrictEqual(calls.commit, []);
    assert.deepStrictEqual(calls.push, []);
  });

  await t.test('passes --reset-author and a new message, and --no-gpg-sign when gpgSign is false', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/test-amend', body: 'docs: old message\n' });
    await amendCommit({ git, message: 'docs: new', resetAuthor: true, gpgSign: false, ...builtinChecks });
    assert.deepStrictEqual(calls.commit, [
      ['commit', '--amend', '-s', '--no-gpg-sign', '--reset-author', '-m', 'docs: new'],
    ]);
    const nosign = makeRepoMock({ branch: 'feature/test-amend', body: 'docs: old message\n' });
    await amendCommit({ git: nosign.git, signoff: false, ...builtinChecks });
    assert.deepStrictEqual(nosign.calls.commit, [['commit', '--amend', '-S', '--no-edit']]);
  });

  await t.test('force-pushes with a lease and --force-if-includes when push is true', async () => {
    const { git, calls } = makeRepoMock({ branch: 'feature/test-amend', body: 'docs: old\n' });
    const res = await amendCommit({ git, message: 'docs: amend and push', push: true, ...builtinChecks });

    assert.strictEqual(res.commit, 'fed4321');
    assert.ok(res.pushResult);
    assert.strictEqual(res.pushResult.force, true);
    assert.deepStrictEqual(calls.push, [
      {
        remote: 'origin',
        ref: 'refs/heads/feature/test-amend:refs/heads/feature/test-amend',
        flags: ['--force-with-lease', '--force-if-includes'],
      },
    ]);
    assert.deepStrictEqual(calls.fetch, []);
  });
});

test('git skill - getCommitFiles unit tests', async (t) => {
  await t.test('calls git raw diff-tree with --root and returns file list', async () => {
    let capturedArgs = null;
    const mockGit = {
      raw: async (args) => {
        capturedArgs = args;
        return 'internal/provider.go\ndocs/README.md\n';
      },
    };

    const files = await getCommitFiles({ git: mockGit, commit: 'abc1234' });
    assert.deepStrictEqual(files, ['internal/provider.go', 'docs/README.md']);
    assert.deepStrictEqual(capturedArgs, [
      '-c',
      'core.quotepath=false',
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--name-only',
      '-r',
      'abc1234',
    ]);
  });

  await t.test('defaults commit target to HEAD', async () => {
    let capturedArgs = null;
    const mockGit = {
      raw: async (args) => {
        capturedArgs = args;
        return '';
      },
    };

    const files = await getCommitFiles({ git: mockGit });
    assert.deepStrictEqual(files, []);
    assert.strictEqual(capturedArgs[capturedArgs.length - 1], 'HEAD');
  });
});

test('git skill - listDiffPaths lists repository-wide paths from a subdirectory with diff.relative', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-list-diff-')));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    await fs.mkdir(path.join(dir, 'sub'));
    await fs.mkdir(path.join(dir, 'other'));
    await fs.writeFile(path.join(dir, 'sub', 'a.txt'), 'a\n');
    await fs.writeFile(path.join(dir, 'other', 'secret.env'), 'k\n');
    git('add', '--', 'sub/a.txt', 'other/secret.env');
    git('config', 'diff.relative', 'true');
    const paths = await listDiffPaths(simpleGit(path.join(dir, 'sub')), ['--cached']);
    assert.deepStrictEqual(paths.sort(), ['other/secret.env', 'sub/a.txt']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
