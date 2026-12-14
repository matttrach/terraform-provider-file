#!/usr/bin/env node
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';

/**
 * Retrieves the list of files modified, added, or deleted in a specific commit or revision.
 * Uses --root to ensure root/initial commits are correctly inspected.
 *
 * @param {object} [params]
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} [params.commit='HEAD'] - Commit hash, branch, or ref to inspect
 * @returns {Promise<Array<string>>} List of file paths changed in the commit
 */
export async function getCommitFiles({ git = simpleGit(), commit = 'HEAD' } = {}) {
  const target = (commit || 'HEAD').trim();
  if (target.startsWith('-')) {
    // git would read it as an option (e.g. --output=<file> writes a file)
    throw new Error(`Invalid commit '${target}': a commit or ref cannot start with '-'.`);
  }
  const rawOutput = await git.raw([
    '-c',
    'core.quotepath=false',
    'diff-tree',
    '--root',
    '--no-commit-id',
    '--name-only',
    '-r',
    target,
  ]);

  return rawOutput
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: get_commit_files.js [options] [commit_or_ref]

Retrieves the list of files changed in a specific commit, ref, or HEAD.
Handles root commits seamlessly using '--root'.

Options:
  -c, --commit <sha>   Commit hash or ref to inspect (default: HEAD)
  --json               Output list of files as JSON
  -h, --help           Show this help message

Examples:
  node ./scripts/get_commit_files.js
  node ./scripts/get_commit_files.js HEAD~1
  node ./scripts/get_commit_files.js -c a7e34b7
  node ./scripts/get_commit_files.js --json
`);
}

/**
 * Parses get_commit_files.js CLI arguments. The commit is given once, either as a positional
 * argument or with -c/--commit.
 * @param {Array<string>} args
 * @returns {{commit: string, json: boolean}}
 */
export function parseCommitFilesArgs(args = []) {
  let commit = 'HEAD';
  let json = false;
  let commitSet = false;

  const setCommit = (value, flag) => {
    if (!value) {
      throw new Error(`Option '${flag}' requires a value.`);
    }
    if (commitSet) {
      throw new Error(`Unexpected argument '${value}': the commit is already '${commit}'.`);
    }
    if (value.startsWith('-')) {
      throw new Error(`Invalid commit '${value}' for '${flag}': a commit or ref cannot start with '-'.`);
    }
    commit = value;
    commitSet = true;
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') {
      json = true;
    } else if (a === '-c' || a === '--commit') {
      setCommit(args[++i], a);
    } else if (a.startsWith('-c=') || a.startsWith('--commit=')) {
      setCommit(a.slice(a.indexOf('=') + 1), a.slice(0, a.indexOf('=')));
    } else if (!a.startsWith('-')) {
      setCommit(a, 'commit');
    } else {
      throw new Error(`Unknown option '${a}'. Run with --help for usage.`);
    }
  }
  return { commit, json };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  let commit;
  let json;
  try {
    ({ commit, json } = parseCommitFilesArgs(args));
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }

  try {
    const files = await getCommitFiles({ commit });
    if (json) {
      console.log(JSON.stringify(files, null, 2));
      return;
    }

    if (files.length === 0) {
      console.log(`No files modified in commit '${commit}'.`);
      return;
    }

    console.log(`=== Files Changed in Commit ${commit} (${files.length} file(s)) ===`);
    for (const f of files) {
      console.log(f);
    }
  } catch (err) {
    console.error(`❌ Error inspecting commit '${commit}': ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
