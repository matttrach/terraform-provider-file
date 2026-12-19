#!/usr/bin/env node
import { simpleGit } from 'simple-git';
import { decodeGitPath } from './git-path.js';
import { isMainModule } from './is-main-module.js';

/**
 * Reports whether HEAD names a commit. It does not on an unborn branch (a repository with no
 * commits yet), where `git reset HEAD` cannot work.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<boolean>}
 */
export async function headExists(git) {
  try {
    const out = await git.raw(['rev-parse', '--verify', '-q', 'HEAD']);
    return Boolean(String(out ?? '').trim());
  } catch (_err) {
    // rev-parse fails when HEAD does not resolve to a commit
    return false;
  }
}

/**
 * Unstages files from the git index safely. `git rm --cached` is used only on an unborn
 * branch: anywhere else it would stage the deletion of tracked files, so a failed reset (an
 * index.lock, for example) is reported instead.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {Array<string>} [params.files]
 * @param {boolean} [params.all]
 * @returns {Promise<Array<string>>} List of unstaged files
 */
export async function unstageFiles({ git = simpleGit(), files = [], all = false }) {
  if (all) {
    let rawStaged = '';
    try {
      rawStaged = await git.raw(['-c', 'core.quotepath=false', 'diff', '--name-only', '--cached']);
    } catch {
      try {
        const stageOutput = await git.raw(['-c', 'core.quotepath=false', 'ls-files', '--stage']);
        rawStaged = stageOutput
          .split('\n')
          .map((l) => {
            const tabIdx = l.indexOf('\t');
            return tabIdx !== -1 ? l.slice(tabIdx + 1) : '';
          })
          .filter(Boolean)
          .join('\n');
      } catch {
        // Fall through
      }
    }
    const stagedFiles = rawStaged
      .split('\n')
      .map((l) => decodeGitPath(l))
      .filter(Boolean);

    if (stagedFiles.length === 0) {
      return [];
    }

    try {
      await git.reset(['HEAD', '--']);
    } catch (err) {
      if (await headExists(git)) {
        throw err;
      }
      // `:/` is the repository root, so a run from a subdirectory still unstages every file
      await git.raw(['rm', '--cached', '-r', '-q', '--', ':/']);
    }
    return stagedFiles;
  }

  if (!files || files.length === 0) {
    throw new Error('No files specified to unstage.');
  }

  // Paths are file names, not pathspecs, as in stage-files.js: '*.go' must not unstage every Go file
  try {
    await git.raw(['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...files]);
  } catch (err) {
    if (await headExists(git)) {
      throw err;
    }
    await git.raw(['--literal-pathspecs', 'rm', '--cached', '-q', '--', ...files]);
  }
  return files;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: unstage-files.js <file1> [file2...] | --all

Unstages specified files or all staged changes from the git index safely.

Options:
  -A, --all    Unstage all staged files from the index
  -h, --help   Show this help message
`);
}

/**
 * Parses unstage-files.js CLI arguments. Before `--`, only -A/--all may start with '-', so a
 * mistyped flag never becomes a path; everything after `--` is a path.
 * @param {Array<string>} args
 * @returns {{files: Array<string>, all: boolean}}
 */
export function parseUnstageArgs(args = []) {
  const sep = args.indexOf('--');
  const optionArgs = sep === -1 ? args : args.slice(0, sep);
  const unknown = optionArgs.find((a) => a.startsWith('-') && a !== '--all' && a !== '-A');
  if (unknown) {
    throw new Error(`Unknown option '${unknown}'. Put paths that start with '-' after '--'.`);
  }
  const all = optionArgs.includes('--all') || optionArgs.includes('-A');
  const files = [...optionArgs.filter((a) => a !== '--all' && a !== '-A'), ...(sep === -1 ? [] : args.slice(sep + 1))];
  return { files, all };
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: unstage-files.js <file1> [file2...] | --all');
    process.exit(1);
  }

  let files;
  let all;
  try {
    ({ files, all } = parseUnstageArgs(args));
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }

  try {
    const unstaged = await unstageFiles({ files, all });
    if (unstaged.length === 0) {
      console.log('No staged files to unstage.');
      return;
    }
    console.log(`✅ Successfully unstaged: ${unstaged.join(', ')}`);
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
