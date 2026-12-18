#!/usr/bin/env node
import fs from 'node:fs/promises';
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';

const NO_COMMITS_PATTERN = /does not have any commits yet|bad default revision 'HEAD'/i;

/**
 * Reports whether a path exists (relative to the current directory).
 * @param {string} target
 * @returns {Promise<boolean>}
 */
async function pathExists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (_err) {
    // Any lstat failure means the path cannot be used as a file argument
    return false;
  }
}

/**
 * Gets concise commit log for current branch or specific file/branch.
 * Only an unborn branch (no commits yet) yields an empty list. Every other git failure, such as an
 * unknown branch, is rethrown so callers do not mistake it for an empty history.
 * @param {object} [params]
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {number} [params.limit=5]
 * @param {string} [params.file]
 * @param {string} [params.branch] Ref whose history is listed (instead of HEAD).
 * @returns {Promise<Array<{hash: string, message: string, date: string}>>}
 */
export async function getCommitLog({ git = simpleGit(), limit = 5, file, branch } = {}) {
  if (branch !== undefined && (!branch || branch.startsWith('-'))) {
    throw new Error(`Invalid branch or ref '${branch}'.`);
  }
  const options = { maxCount: limit };
  if (file) {
    options.file = file;
  }
  // The ref goes in the custom-args array: simple-git's `from` option builds a symmetric range
  // (`<from>...HEAD`), which lists the commits that differ between the refs, not the ref's history.
  // simple-git reads a leading array as custom args and a trailing object as options. The typings
  // list only `log(options)`, so tests/get-commit-log.test.js checks this call against real git.
  // simple-git adds no `--` without a file, so git reads a branch name that is not a ref but names
  // a path (`-b docs`) as a path and fails with an unrelated option-order error. Resolving the ref
  // first reports it as unknown, and passing the commit avoids git's "both revision and filename"
  // error when a branch and a path share a name.
  let customArgs = [];
  if (branch) {
    let commit;
    try {
      commit = (await git.raw(['rev-parse', '--verify', '--quiet', `${branch}^{commit}`])).trim();
    } catch {
      commit = '';
    }
    if (!commit) {
      throw new Error(`Unknown branch or ref '${branch}'.`);
    }
    customArgs = [commit];
  }
  try {
    const log = await git.log(customArgs, options);
    return log.all.map((c) => ({
      hash: c.hash.slice(0, 7),
      message: c.message,
      date: c.date,
    }));
  } catch (err) {
    if (NO_COMMITS_PATTERN.test(err?.message || '')) {
      return [];
    }
    throw err;
  }
}

/**
 * Parses a positive integer limit, throwing on anything else.
 * @param {string} flag
 * @param {string} value
 * @returns {number}
 */
function parseLimit(flag, value) {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new Error(`Flag '${flag}' requires a positive integer, got '${value}'.`);
  }
  return Number(value);
}

/**
 * Parses full CLI options for get_commit_log.js.
 * Supports:
 * - [limit]
 * - [-n, limit] or [--limit, limit] or [-n=limit] or [-nlimit] or [--limit=limit]
 * - [-f, file] or [--file, file] or [--file=file]
 * - [-b, branch] or [--branch, branch] or [--branch=branch]
 * - one positional that is a file path or a branch. It is returned as `refOrPath` and resolved
 *   against the repository by resolveRefOrPath, unless -f or -b already fixed what it must be.
 * - [-- file] to force a positional to be read as a path.
 * Unknown flags, missing values, and invalid limits throw.
 * @param {Array<string>} [args]
 * @returns {{limit: number, file?: string, branch?: string, refOrPath?: string, help: boolean}}
 */
export function parseCommitLogOptions(args = []) {
  let limit = 5;
  let file;
  let branch;
  let refOrPath;
  let help = false;

  const setPositional = (value) => {
    if (refOrPath !== undefined) {
      throw new Error(`Unexpected argument '${value}'. Use -f <file> and -b <branch> to give both.`);
    }
    refOrPath = value;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      const rest = args.slice(i + 1);
      if (rest.length > 1 || (rest.length === 1 && file !== undefined)) {
        throw new Error('Only one file path is supported.');
      }
      if (rest.length === 1) {
        file = rest[0];
      }
      break;
    }
    if (arg === '-h' || arg === '--help') {
      help = true;
      break;
    }
    const eq = arg.indexOf('=');
    let flag = arg.startsWith('-') && eq > 0 ? arg.slice(0, eq) : arg;
    let inline = flag === arg ? undefined : arg.slice(eq + 1);
    // git-style attached count: -n5, as search_commits.js accepts.
    if (/^-n\d+$/.test(arg)) {
      flag = '-n';
      inline = arg.slice(2);
    }
    if (['-n', '--limit', '-f', '--file', '-b', '--branch'].includes(flag)) {
      let value = inline;
      if (value === undefined) {
        if (i + 1 >= args.length) {
          throw new Error(`Flag '${flag}' requires a value.`);
        }
        value = args[++i];
      }
      if (!value) {
        throw new Error(`Flag '${flag}' requires a value.`);
      }
      if (flag === '-n' || flag === '--limit') {
        limit = parseLimit(flag, value);
      } else if (flag === '-f' || flag === '--file') {
        file = value;
      } else {
        branch = value;
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (/^\d+$/.test(arg)) {
      limit = parseLimit('limit', arg);
    } else {
      setPositional(arg);
    }
  }

  if (refOrPath !== undefined) {
    if (file === undefined && branch !== undefined) {
      file = refOrPath;
      refOrPath = undefined;
    } else if (branch === undefined && file !== undefined) {
      branch = refOrPath;
      refOrPath = undefined;
    } else if (file !== undefined && branch !== undefined) {
      throw new Error(`Unexpected argument '${refOrPath}': -f and -b are both set.`);
    }
  }

  const result = { limit, file, branch, help };
  if (refOrPath !== undefined) {
    result.refOrPath = refOrPath;
  }
  return result;
}

/**
 * Decides whether an ambiguous positional names a commit-ish (branch, tag, SHA) or a path.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} params.value
 * @returns {Promise<{branch?: string, file?: string}>}
 */
export async function resolveRefOrPath({ git = simpleGit(), value }) {
  if (!value.startsWith('-')) {
    let isCommit = false;
    try {
      // No --quiet: simple-git only rejects a failed command when it writes to stderr.
      await git.raw(['rev-parse', '--verify', `${value}^{commit}`]);
      isCommit = true;
    } catch (_err) {
      // Not a commit-ish, so treat it as a path.
    }
    if (isCommit) {
      // A short name made of hex letters (e.g. 'face') can also be an abbreviated commit id.
      // Like git, refuse to guess when the value names a tracked path too.
      const tracked = await git.raw(['--literal-pathspecs', 'ls-files', '-z', '--', value]);
      if (tracked) {
        throw new Error(
          `'${value}' is both a commit and a tracked path. Use -b ${value} for the commit or -- ${value} for the path.`,
        );
      }
      return { branch: value };
    }
  }
  return { file: value };
}

/**
 * Explains a positional that is neither a commit nor a path with history, which is usually a
 * mistyped branch name.
 * @param {string} value
 * @returns {string}
 */
export function describeUnknownRefOrPath(value) {
  return `'${value}' is not a branch, tag, or commit, and no commits touch a path by that name. Check the spelling (fetch.js first for a remote branch), or use -b <branch> / -- <file> to say which you mean.`;
}

/**
 * Parses CLI arguments for get_commit_log.js and returns only the limit.
 * @param {Array<string>} args
 * @returns {number}
 */
export function parseCommitLogArgs(args = []) {
  return parseCommitLogOptions(args).limit;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: get_commit_log.js [limit] [-n limit] [-f file] [-b branch] [file_or_branch] [-- file]

Outputs a concise commit log for the current branch, target branch, or specific file.

Options:
  -n, --limit <count>  Number of commits to display (default: 5)
  -f, --file <path>    Filter commits affecting specific file
  -b, --branch <name>  Show commit history for specific branch, tag, or SHA
  -h, --help           Show this help message

A single positional is used as the branch when it names a commit, otherwise as a file.
Put a file name after "--" to skip that check.

To search commits by message, code change, author, date, or path, use search_commits.js.
`);
}

async function main() {
  let options;
  try {
    options = parseCommitLogOptions(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ Error: ${err.message}\nRun with --help for usage.`);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    printHelp();
    return;
  }

  try {
    let { file, branch } = options;
    if (options.refOrPath !== undefined) {
      ({ file = file, branch = branch } = await resolveRefOrPath({ value: options.refOrPath }));
    }
    const commits = await getCommitLog({ limit: options.limit, file, branch });
    const scopeDesc = [file ? ` for file '${file}'` : '', branch ? ` on '${branch}'` : ''].join('');
    if (commits.length === 0) {
      const guessed = options.refOrPath !== undefined && file === options.refOrPath;
      if (guessed && !(await pathExists(file))) {
        // A mistyped branch would otherwise look like a file with no history
        console.error(`❌ Error: ${describeUnknownRefOrPath(options.refOrPath)}`);
        process.exitCode = 1;
        return;
      }
      console.log(`No commits found${scopeDesc || ' on current branch'}.`);
      return;
    }

    console.log(`=== Last ${commits.length} Commit(s)${scopeDesc} ===`);
    for (const c of commits) {
      console.log(`${c.hash} ${c.message}`);
    }
  } catch (err) {
    console.error(`❌ Error: ${String(err?.message || err).trim()}`);
    process.exitCode = 1;
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
