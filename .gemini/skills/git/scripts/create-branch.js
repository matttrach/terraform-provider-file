#!/usr/bin/env node
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';
import { assertPlainBranchName, getDefaultBranches, isProtectedBranch, protectedBranchHint } from './push.js';
import { syncOriginFork } from './sync-fork.js';
import { withRetry } from './lib/with-retry.js';

export const PREFERRED_DEFAULT_BRANCHES = ['main', 'master', 'trunk', 'dev'];

/**
 * Creates a new branch, syncing the base branch from upstream first. Without an `upstream`
 * remote, a GitHub fork's base branch is first fast-forwarded from its parent repository
 * (best effort, see sync-fork.js), so the branch does not start from a stale fork.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} params.branchName
 * @param {string} [params.baseBranch]
 * @param {Function} [params.syncFork] Fork sync step (test seam, default syncOriginFork).
 * @param {object} [params.retry] withRetry options for the fetches (test seam).
 * @returns {Promise<{branchName: string, baseBranch: string, syncedRemote: string}>}
 */
export async function createBranch({
  git = simpleGit(),
  branchName,
  baseBranch,
  syncFork = syncOriginFork,
  retry,
} = {}) {
  if (!branchName) {
    throw new Error('Branch name cannot be empty.');
  }

  if (branchName.startsWith('-')) {
    throw new Error('Branch name cannot start with a hyphen.');
  }
  assertPlainBranchName(branchName);
  // The base reaches `git fetch <remote> <base>`, where `x:main` is a refspec that would
  // update local `main`, so it must be a plain branch name too.
  if (baseBranch) {
    assertPlainBranchName(baseBranch);
  }
  // commit.js, push.js and the other scripts refuse a protected branch, so creating one
  // would only leave the agent stuck one step later
  if (isProtectedBranch(branchName, await getDefaultBranches(git))) {
    throw new Error(
      `Creating a branch with the protected name '${branchName}' is not allowed.${protectedBranchHint(branchName)}`,
    );
  }

  // Determine base branch if not provided
  let base = baseBranch;
  if (!base) {
    if (typeof git.raw === 'function') {
      try {
        const remoteHead = await git.raw(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
        if (remoteHead && remoteHead.trim()) {
          base = remoteHead.trim().replace(/^origin\//, '');
        }
      } catch {
        // ignore and fallback to local branch detection
      }
    }
    if (!base) {
      const branches = await git.branchLocal();
      base = PREFERRED_DEFAULT_BRANCHES.find((b) => branches.all.includes(b)) || 'main';
    }
  }

  // Detect upstream remote
  const remotes = await git.getRemotes();
  const upstreamRemote = remotes.some((r) => r.name === 'upstream') ? 'upstream' : 'origin';

  const remoteRef =
    base.startsWith(`${upstreamRemote}/`) || base.startsWith('origin/') || base.startsWith('upstream/')
      ? base.replace(/^(?:origin|upstream|remotes\/upstream|remotes\/origin)\//, '')
      : base;

  if (upstreamRemote === 'origin') {
    // Never throws: when the fork cannot be synced it warns and the branch starts from origin
    await syncFork({ git, branch: remoteRef, retry });
  }

  console.log(`Syncing base branch '${remoteRef}' from remote '${upstreamRemote}'...`);
  try {
    await withRetry(() => git.fetch(upstreamRemote, remoteRef), retry);
    const current = (await git.branch()).current;
    if (current === remoteRef) {
      await git.merge(['--ff-only', `${upstreamRemote}/${remoteRef}`]);
    } else {
      await withRetry(() => git.fetch(upstreamRemote, `${remoteRef}:${remoteRef}`), retry);
    }
    console.log(`Base branch '${remoteRef}' synced with '${upstreamRemote}/${remoteRef}'.`);
  } catch (err) {
    throw new Error(`Failed to sync base branch '${remoteRef}' from '${upstreamRemote}': ${err.message}`, {
      cause: err,
    });
  }

  // Verify branch does not already exist
  const existingBranches = await git.branchLocal();
  if (existingBranches.all.includes(branchName)) {
    throw new Error(`Branch '${branchName}' already exists.`);
  }

  console.log(`Creating and switching to branch '${branchName}' based on '${base}'...`);
  await git.checkoutBranch(branchName, base);

  return { branchName, baseBranch: base, syncedRemote: upstreamRemote };
}

/**
 * Parses command-line arguments for create-branch.js.
 * Supports:
 * - <branch-name> [base-branch]
 * - <branch-name> --base <base-branch> or -b <base-branch>
 * @param {Array<string>} [args]
 * @returns {{branchName: string, baseBranch?: string}}
 */
export function parseCreateBranchArgs(args = []) {
  let branchName = '';
  let baseBranch = undefined;
  // A second base (positional or flag) is an error rather than silently replacing the first
  const setBase = (value) => {
    if (baseBranch !== undefined) {
      throw new Error(`Base branch given more than once ('${baseBranch}' and '${value}').`);
    }
    // An empty base would silently fall back to the default branch, and a dash value would
    // reach git fetch as an option
    if (!value || value.startsWith('-')) {
      throw new Error(`Invalid base branch '${value}'.`);
    }
    baseBranch = value;
  };

  let i = 0;
  while (i < args.length) {
    const arg = args[i];
    if (arg === '--base' || arg === '-b') {
      if (i + 1 >= args.length) {
        throw new Error(`Flag '${arg}' requires a value.`);
      }
      setBase(args[i + 1]);
      i += 2;
    } else if (arg.startsWith('--base=')) {
      setBase(arg.slice(7));
      i++;
    } else if (arg.startsWith('-b=')) {
      setBase(arg.slice(3));
      i++;
    } else if (!branchName && !arg.startsWith('-')) {
      branchName = arg;
      i++;
    } else if (baseBranch === undefined && !arg.startsWith('-')) {
      setBase(arg);
      i++;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option '${arg}'. Run with --help for usage.`);
    } else {
      throw new Error(`Unexpected argument '${arg}'.`);
    }
  }

  return { branchName, baseBranch };
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: create-branch.js <branch-name> [base-branch] [--base <base-branch>]

Creates and checks out a new branch, synchronizing base from upstream or origin.
Without an 'upstream' remote, when origin is a GitHub fork, the fork's base branch is first
fast-forwarded from the repository it was forked from (fast-forward only; needs a logged-in gh,
and only warns when it cannot sync).
Replaces 'git switch -c <branch> [base]' and 'git checkout -b <branch> [base]'. Pass the new
branch name first and without -b: here -b means --base, so '-b fix/x main' would use fix/x as
the base of a new branch named main.

Arguments:
  branch-name                  Name of the new branch to create
  base-branch                  Base branch to branch off from (same as --base)

Options:
  -b, --base <base-branch>     Base branch to branch off from (default: auto-detected default branch)
  -h, --help                   Show this help message

Examples:
  create-branch.js fix/rc-notify-qa-status
  create-branch.js fix/rc-notify-qa-status main
  create-branch.js fix/backport --base release/v2
`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  let parsed;
  try {
    parsed = parseCreateBranchArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
  const { branchName, baseBranch } = parsed;

  if (!branchName) {
    console.error('Usage: create-branch.js <branch-name> [base-branch] [--base <base-branch>]');
    process.exit(1);
  }

  try {
    const result = await createBranch({ branchName, baseBranch });
    console.log(`✅ Successfully created and switched to branch '${result.branchName}'.`);
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
