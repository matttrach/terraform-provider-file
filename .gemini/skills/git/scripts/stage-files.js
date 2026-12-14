#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { chunkPaths } from './chunk-paths.js';
import { findAIExcludedPaths } from './path-policy.js';
import { isMainModule } from './is-main-module.js';

export { chunkPaths, STAGE_CHUNK_MAX_BYTES, STAGE_CHUNK_SIZE } from './chunk-paths.js';

/**
 * Paths are file names, never pathspecs: without this, a path such as 'x*.go' or ':foo' could glob-match
 * or apply pathspec magic and stage, or remove from the index, unrelated entries.
 */
const LITERAL = '--literal-pathspecs';

/**
 * Stages one chunk of paths. If git rejects a pathspec that no longer exists, the chunk is
 * split into paths that exist (re-added, including broken symlinks) and paths that are gone.
 * A gone path that is still in the index is a deletion and is removed from the index only
 * (`git rm --cached`, so the working tree is never touched). A path that is neither on disk
 * nor in the index (a typo) is an error. Everything is classified before the index changes.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} cwd - The directory git resolves relative paths against
 * @param {Array<string>} chunk
 * @returns {Promise<void>}
 */
async function addChunk(git, cwd, chunk) {
  try {
    // `--` ends option parsing so paths beginning with `-` are never read as git flags.
    await git.raw([LITERAL, 'add', '--', ...chunk]);
  } catch (err) {
    if (!(err.message && err.message.includes('did not match any files'))) {
      throw err;
    }
    const existing = [];
    const missing = [];
    for (const file of chunk) {
      const fullPath = path.isAbsolute(file) ? file : path.resolve(cwd, file);
      try {
        await fs.lstat(fullPath);
        existing.push(file);
      } catch (statErr) {
        if (statErr.code === 'ENOENT' || statErr.code === 'ENOTDIR') {
          missing.push(file);
        } else {
          throw statErr;
        }
      }
    }
    const indexed = [];
    const unknown = [];
    for (const file of missing) {
      const listed = await git.raw([LITERAL, 'ls-files', '-z', '--', file]);
      // Any non-empty NUL record means the path is indexed; never trim, since a path may be all whitespace
      ((listed || '').split('\0').some((p) => p !== '') ? indexed : unknown).push(file);
    }
    if (unknown.length > 0) {
      throw new Error(`Path not found on disk or in the index: ${unknown.map((f) => `'${f}'`).join(', ')}`, {
        cause: err,
      });
    }
    if (existing.length > 0) {
      await git.raw([LITERAL, 'add', '--', ...existing]);
    }
    if (indexed.length > 0) {
      await git.raw([LITERAL, 'rm', '--cached', '--ignore-unmatch', '-r', '-q', '--', ...indexed]);
    }
  }
}

/**
 * Stages files safely, ensuring .aiexclude patterns are respected.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {Array<string>} [params.files]
 * @param {boolean} [params.all]
 * @param {boolean} [params.includeUntracked]
 * @returns {Promise<Array<string>>} List of staged files
 */
export async function stageFiles({ git = simpleGit(), files = [], all = false, includeUntracked = false }) {
  // git resolves relative paths against its working directory, which may be a subdirectory
  // of the repository, so policy checks and existence checks must use the same base.
  const [root, prefix = ''] = (await git.revparse(['--show-toplevel', '--show-prefix']))
    .split('\n')
    .map((l) => l.trim());
  const cwd = prefix ? path.join(root, prefix) : root;

  let targets = [...new Set(files)];
  if (all || includeUntracked) {
    const args = ['-c', 'core.quotepath=false', 'ls-files', '-z'];
    if (all) {
      args.push('-m', '-d');
    }
    if (includeUntracked) {
      args.push('-o', '--exclude-standard');
    }
    // The ':/' pathspec lists the whole repository even from a subdirectory; git prints the
    // paths relative to the working directory (e.g. '../top.go'), which is what git add expects.
    args.push('--', ':/');
    const statusOutput = await git.raw(args);
    const listed = statusOutput.split('\0').filter(Boolean);
    targets = [...new Set([...targets, ...listed])];
    if (targets.length === 0) {
      return [];
    }
  }

  if (targets.length === 0) {
    throw new Error('No files specified to stage.');
  }

  // One `git ls-files -i` per chunk of paths, never one git process per path.
  const blocked = await findAIExcludedPaths(
    targets.map((file) => (path.isAbsolute(file) ? file : path.resolve(cwd, file))),
    root,
  );
  if (blocked.length > 0) {
    const names = blocked.map((full) => `'${path.relative(cwd, full) || '.'}'`).join(', ');
    const subject = blocked.length > 1 ? `Files ${names} are` : `File ${names} is`;
    throw new Error(`${subject} blocked by .aiexclude policy. Staging aborted.`);
  }

  // Stage in chunks bounded by count and argv bytes so large --all/--include-untracked
  // changesets never exceed the OS argument-size limit. Chunks run sequentially because git
  // holds a single index lock.
  for (const chunk of chunkPaths(targets)) {
    await addChunk(git, cwd, chunk);
  }
  return targets;
}

/**
 * Parses stage-files.js CLI arguments. Everything after the first `--` is a
 * path, even when it looks like a flag (e.g. a file literally named `-A`).
 * Before `--`, an unknown argument starting with '-' is rejected so a mistyped
 * flag never becomes a path.
 * @param {Array<string>} args
 * @returns {{files: Array<string>, all: boolean, includeUntracked: boolean}}
 */
export function parseStageArgs(args = []) {
  const sep = args.indexOf('--');
  const opts = sep === -1 ? args : args.slice(0, sep);
  const trailing = sep === -1 ? [] : args.slice(sep + 1);
  const flags = new Set(['--all', '-A', '--include-untracked', '-u']);
  const unknown = opts.find((a) => a.startsWith('-') && !flags.has(a));
  if (unknown) {
    throw new Error(`Unknown option '${unknown}'. Put paths that start with '-' after '--'.`);
  }
  return {
    all: opts.includes('--all') || opts.includes('-A'),
    includeUntracked: opts.includes('--include-untracked') || opts.includes('-u'),
    files: [...opts.filter((a) => !flags.has(a)), ...trailing],
  };
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: stage-files.js [--] <file1> [file2...] | --all | --include-untracked

Stages files safely in the git index while enforcing .aiexclude policy checks.
Paths are relative to the current directory, as with git add. A path that no longer exists on
disk is staged as a deletion when it is in the index; a path that is neither on disk nor in the
index is an error. Duplicate paths are staged once.

Options:
  -A, --all              Stage modified and deleted files across the whole repository
  -u, --include-untracked Include untracked files (also repository-wide, even from a subdirectory)
  -h, --help             Show this help message
  --                     Treat every following argument as a path
`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const sep = rawArgs.indexOf('--');
  const optionArgs = sep === -1 ? rawArgs : rawArgs.slice(0, sep);
  if (optionArgs.includes('-h') || optionArgs.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: stage-files.js <file1> [file2...] | --all | --include-untracked');
    process.exit(1);
  }

  let parsed;
  try {
    parsed = parseStageArgs(args);
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
  const { files, all, includeUntracked } = parsed;

  try {
    const staged = await stageFiles({ files, all, includeUntracked });
    if (staged.length === 0) {
      console.log('No files to stage.');
      return;
    }
    console.log(`✅ Successfully staged: ${staged.join(', ')}`);
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
