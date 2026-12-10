#!/usr/bin/env node
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';
import { assertPlainBranchName, PROTECTED_BRANCHES } from './push.js';

/**
 * Returns the default branch names recorded by every remote's `HEAD` symref (`origin/HEAD`,
 * `upstream/HEAD`, ...), deduplicated. Empty when no remote has one (e.g. `git remote set-head`
 * was never run); main and master stay protected regardless.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<Array<string>>}
 */
export async function getDefaultBranches(git) {
  let output;
  try {
    output = await git.raw(['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes']);
  } catch {
    return [];
  }
  const branches = new Set();
  for (const line of output.split('\n')) {
    const [refname, symref] = line.split('\0');
    if (!refname?.endsWith('/HEAD') || !symref) {
      continue;
    }
    const remotePrefix = refname.slice(0, -'HEAD'.length);
    if (symref.startsWith(remotePrefix) && symref.length > remotePrefix.length) {
      branches.add(symref.slice(remotePrefix.length));
    }
  }
  return [...branches];
}

/**
 * Returns the repository's default branch name from `origin/HEAD`, or from the first other remote
 * that records one, or null when unknown.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<string|null>}
 */
export async function getDefaultBranch(git) {
  try {
    const ref = (await git.raw(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (ref) {
      return ref.replace(/^origin\//, '');
    }
  } catch {
    // No origin/HEAD; fall back to the other remotes below.
  }
  return (await getDefaultBranches(git))[0] ?? null;
}

/**
 * Returns true for branches that must not be renamed or created by rename: main, master,
 * and any remote default branch.
 * @param {string} branch
 * @param {string|Array<string>|null} defaultBranches - One name, a list of names, or null
 * @returns {boolean}
 */
export function isProtectedBranch(branch, defaultBranches) {
  const normalized = branch.toLowerCase();
  const defaults = Array.isArray(defaultBranches) ? defaultBranches : defaultBranches ? [defaultBranches] : [];
  return PROTECTED_BRANCHES.includes(normalized) || defaults.includes(branch);
}

/**
 * Renames a local branch without ever overwriting an existing one (`git branch -m`, never `-M`).
 * The branch's upstream configuration moves with it; the remote branch is not renamed.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} params.newName
 * @param {string} [params.oldName] Branch to rename (default: the current branch).
 * @returns {Promise<{oldName: string, newName: string, upstream: string|null, current: boolean}>}
 */
export async function renameBranch({ git = simpleGit(), oldName, newName } = {}) {
  if (!newName) {
    throw new Error('A new branch name is required.');
  }
  assertPlainBranchName(newName);
  if (oldName !== undefined) {
    assertPlainBranchName(oldName);
  }

  const branches = await git.branchLocal();
  const current = branches.detached ? null : branches.current;
  const source = oldName ?? current;
  if (!source) {
    throw new Error('HEAD is detached. Pass the branch to rename: rename-branch.js <old-name> <new-name>.');
  }
  if (!branches.all.includes(source)) {
    throw new Error(`Local branch '${source}' does not exist.`);
  }
  if (source === newName) {
    throw new Error(`Branch is already named '${newName}'.`);
  }
  if (branches.all.includes(newName)) {
    throw new Error(`Branch '${newName}' already exists. Pick another name; existing branches are never overwritten.`);
  }

  const defaultBranches = await getDefaultBranches(git);
  if (isProtectedBranch(source, defaultBranches)) {
    throw new Error(`Renaming the protected branch '${source}' is not allowed.`);
  }
  if (isProtectedBranch(newName, defaultBranches)) {
    throw new Error(`Renaming a branch to the protected name '${newName}' is not allowed.`);
  }

  try {
    await git.raw(['check-ref-format', '--branch', newName]);
  } catch (err) {
    throw new Error(`Invalid branch name '${newName}': ${String(err?.message || err).trim()}`, { cause: err });
  }

  await git.raw(['branch', '-m', source, newName]);

  let upstream;
  try {
    upstream = (await git.raw(['rev-parse', '--abbrev-ref', `${newName}@{upstream}`])).trim() || null;
  } catch {
    upstream = null;
  }
  return { oldName: source, newName, upstream, current: source === current };
}

/**
 * Parses CLI arguments for rename-branch.js. One positional renames the current branch,
 * two positionals rename `<old-name>` to `<new-name>`, matching `git branch -m`.
 * @param {Array<string>} [args]
 * @returns {{help: boolean, oldName?: string, newName?: string}}
 */
export function parseRenameArgs(args = []) {
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      return { help: true };
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }
  if (positionals.length === 0) {
    throw new Error('A new branch name is required.');
  }
  if (positionals.length > 2) {
    throw new Error(`Unexpected argument: ${positionals[2]}`);
  }
  if (positionals.length === 1) {
    return { help: false, newName: positionals[0] };
  }
  return { help: false, oldName: positionals[0], newName: positionals[1] };
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: rename-branch.js <new-name>
       rename-branch.js <old-name> <new-name>

Renames a local branch. With one argument the current branch is renamed. Use it instead of
'git branch -m'.

Guardrails:
  - Never overwrites an existing branch (no 'git branch -M').
  - main, master, and the default branch of any remote cannot be renamed or used as the new name.
  - Names are checked with 'git check-ref-format --branch'; refspecs are rejected.

The branch keeps its upstream setting, and the branch on the remote keeps its old name.
To publish under the new name, run: push.js -u
That leaves the old remote branch in place; delete it on GitHub if nothing uses it.

Options:
  -h, --help   Show this help message
`);
}

async function main() {
  let options;
  try {
    options = parseRenameArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ Error: ${err.message}\nRun with --help for usage.`);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    printHelp();
    return;
  }
  const result = await renameBranch(options);
  console.log(`✅ Renamed branch '${result.oldName}' to '${result.newName}'.`);
  if (result.upstream) {
    console.log(
      `ℹ️ It still tracks '${result.upstream}'. Run push.js -u to publish '${result.newName}' and track it instead.`,
    );
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ Error: ${String(err?.message || err).trim()}`);
    process.exitCode = 1;
  });
}
