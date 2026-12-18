#!/usr/bin/env node
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';
import { withRetry } from './lib/with-retry.js';

export const PROTECTED_BRANCHES = ['main', 'master'];
export const CANONICAL_UPSTREAM_PATTERNS = [/[/:](rancher)\//i, /[/:](rancher-sandbox)\//i];

/**
 * Returns the default branch names recorded by every remote's `HEAD` symref (`origin/HEAD`,
 * `upstream/HEAD`, ...), deduplicated. Empty when no remote has one (e.g. `git remote set-head`
 * was never run); main and master stay protected regardless.
 * Fails open by design: when the refs cannot be read it warns and returns an empty list, so a
 * broken ref store only narrows protection to main/master instead of blocking every push.
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<Array<string>>}
 */
export async function getDefaultBranches(git) {
  let output;
  try {
    output = await git.raw(['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/remotes']);
  } catch (err) {
    console.warn(
      `⚠️ Could not read the remotes' default branches, so only main/master are protected: ${String(err?.message || err).trim()}`,
    );
    return [];
  }
  const branches = new Set();
  for (const line of String(output ?? '').split('\n')) {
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
 * Returns true for branches no skill script may push to, amend on, rebase, or rename to or
 * from: any branch whose last path segment is main or master (`main`, `fix/main`), and any
 * remote default branch. This is the single policy shared by push, amend, rebase, and rename.
 * @param {string} branch
 * @param {string|Array<string>|null} [defaultBranches] - One name, a list of names, or null
 * @returns {boolean}
 */
export function isProtectedBranch(branch, defaultBranches = []) {
  const name = branch.toLowerCase().trim();
  const leaf = name.split('/').pop();
  const defaults = Array.isArray(defaultBranches) ? defaultBranches : defaultBranches ? [defaultBranches] : [];
  // Compared like main/master: case-insensitive and trimmed, since a case-insensitive
  // filesystem can resolve 'Develop' to the same loose ref as 'develop'
  return PROTECTED_BRANCHES.includes(leaf) || defaults.some((d) => String(d).toLowerCase().trim() === name);
}

/**
 * Explains why a branch whose name is not main/master is protected: it is the default branch
 * (`refs/remotes/<remote>/HEAD`) of a remote. Returns '' for main/master names, which need no
 * explanation. Appended to every protected-branch error so an agent knows how to recover.
 * @param {string} branch
 * @returns {string}
 */
export function protectedBranchHint(branch) {
  const leaf = branch.toLowerCase().trim().split('/').pop();
  if (PROTECTED_BRANCHES.includes(leaf)) {
    return '';
  }
  return ` '${branch}' is protected because it is the default branch (HEAD) of a remote. Work on another branch, or, if that remote's HEAD is out of date, ask the developer to run 'git remote set-head <remote> --auto'.`;
}

/**
 * Rejects branch arguments that git would read as a refspec or that are not valid branch
 * names. `feat:main`, `HEAD:main`, `:feature` (delete) and `+feat` (forced refspec) would
 * otherwise slip past the protected-branch checks, which only inspect the string itself.
 * @param {string} branch
 */
export function assertPlainBranchName(branch) {
  if (branch.includes(':') || branch.startsWith('+')) {
    throw new Error(`Invalid branch '${branch}': refspecs (':' or a leading '+') are not allowed. Pass a branch name.`);
  }
  // Mirrors the rules of `git check-ref-format --branch`, so the check also holds for
  // callers that cannot run git (pushBranch additionally asks git itself).
  if (
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.includes('@{') ||
    branch === '@' ||
    /[\s~^?*[\\]/.test(branch) ||
    [...branch].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f) ||
    branch.split('/').some((part) => part.startsWith('.'))
  ) {
    throw new Error(`Invalid branch name '${branch}'.`);
  }
}

/**
 * Validates push remote and branch against repository safety guardrails.
 * @param {object} params
 * @param {string} params.remote - Target remote name
 * @param {string} params.branch - Target branch name
 * @param {Array<{name: string, refs?: {push?: string, fetch?: string}}>} [params.remotesList] - List of configured remotes
 * @param {Array<string>} [params.defaultBranches] - Remote default branches, which are protected too
 */
export function validatePushTarget({
  remote = 'origin',
  branch,
  remotesList = [],
  allowedOwner = null,
  defaultBranches = [],
}) {
  if (!branch || branch === 'HEAD') {
    throw new Error('Cannot push on a detached HEAD.');
  }

  assertPlainBranchName(branch);

  if (isProtectedBranch(branch, defaultBranches)) {
    throw new Error(
      `Pushing directly to protected branch '${branch}' is strictly prohibited. Pushes must target non-main feature or bugfix branches.${protectedBranchHint(branch)}`,
    );
  }

  const normalizedRemote = (remote || '').toLowerCase().trim();
  if (normalizedRemote !== 'origin') {
    throw new Error(
      `Pushing directly to remote '${remote}' is strictly prohibited. Pushes must target your personal non-rancher fork remote ('origin').`,
    );
  }

  if (remotesList && remotesList.length > 0) {
    const targetRemoteInfo = remotesList.find((r) => r.name === remote);
    if (!targetRemoteInfo) {
      throw new Error(
        `Remote '${remote}' is not configured in git remotes. Pushes must target an existing non-rancher fork remote.`,
      );
    }
    const pushUrl = targetRemoteInfo.refs?.push || targetRemoteInfo.refs?.fetch || '';
    if (!pushUrl || !pushUrl.trim()) {
      throw new Error(
        `Remote '${remote}' has no configured push or fetch URL. Pushes must fail closed when remote destination cannot be verified.`,
      );
    }
    for (const pattern of CANONICAL_UPSTREAM_PATTERNS) {
      if (pattern.test(pushUrl)) {
        throw new Error(
          `Pushing to canonical upstream repository URL (${pushUrl}) is strictly prohibited. Pushes must target your personal non-rancher fork remote ('origin').`,
        );
      }
    }

    const cleanedUrl = pushUrl.trim().replace(/\.git$/, '');
    const urlMatch = cleanedUrl.match(/[:/]([^/]+)\/([^/]+)$/);
    if (!urlMatch) {
      throw new Error(
        `Push URL '${pushUrl}' does not match expected GitHub repository format. Pushes must target your personal fork remote.`,
      );
    }

    const forkOwner = urlMatch[1].toLowerCase();
    const expectedOwner = (
      allowedOwner ||
      process.env.ALLOWED_FORK_OWNER ||
      process.env.GH_USER ||
      process.env.GITHUB_USER ||
      ''
    )
      .toLowerCase()
      .trim();

    if (expectedOwner && forkOwner !== expectedOwner) {
      throw new Error(
        `Push destination fork owner '${urlMatch[1]}' does not match expected fork identity '${expectedOwner}'. Pushes must target your personal fork remote ('origin').`,
      );
    }
  }
}

/**
 * Verifies that the local branch is not behind the remote branch.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} params.git
 * @param {string} params.remote
 * @param {string} params.branch
 * @param {object} [params.retry] withRetry options for the fetch (test seam).
 * @returns {Promise<{isBehind: boolean, behindCount: number}>}
 */
export async function checkBranchAncestry({ git, remote, branch, retry = {} }) {
  try {
    // A missing branch or an auth failure is not transient, so only network errors retry
    await withRetry(() => git.fetch(remote, branch), retry);
  } catch (err) {
    const errMsg = (err?.message || '').toLowerCase();
    const isMissingBranch =
      errMsg.includes("couldn't find remote ref") ||
      errMsg.includes('could not find remote ref') ||
      (errMsg.includes('remote branch') && errMsg.includes('not found')) ||
      errMsg.includes('did not match any file(s) known to git');

    if (isMissingBranch) {
      // Remote branch confirmed missing; local branch is newly created and not behind
      return { isBehind: false, behindCount: 0 };
    }

    // Fail closed on network, auth, transport, or remote connectivity errors
    throw new Error(
      `Failed to verify branch ancestry against remote '${remote}/${branch}': ${err?.message || err}. Ancestry check must fail closed when remote is unreachable.`,
      { cause: err },
    );
  }

  try {
    const countStr = await git.raw(['rev-list', '--count', `refs/heads/${branch}..refs/remotes/${remote}/${branch}`]);
    const behindCount = parseInt(countStr.trim(), 10);
    if (!isNaN(behindCount) && behindCount > 0) {
      return { isBehind: true, behindCount };
    }
  } catch (err) {
    throw new Error(
      `Failed to compare ancestry between local branch '${branch}' and remote '${remote}/${branch}': ${err?.message || err}. Ancestry check must fail closed on rev-list comparison failure.`,
      { cause: err },
    );
  }

  return { isBehind: false, behindCount: 0 };
}

/**
 * Pushes the specified branch to the target remote with safety guardrails.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} [params.remote='origin']
 * @param {string} [params.branch]
 * @param {boolean} [params.force=false]
 * @param {boolean} [params.setUpstream=false]
 * @param {boolean} [params.dryRun=false]
 * @param {object} [params.retry] withRetry options for the remote calls (test seam).
 * @returns {Promise<{remote: string, branch: string, force: boolean, setUpstream: boolean, dryRun: boolean, pushed: boolean}>}
 */
export async function pushBranch({
  git = simpleGit(),
  remote = 'origin',
  branch,
  force = false,
  setUpstream = false,
  dryRun = false,
  retry = {},
} = {}) {
  let targetBranch = branch;
  if (!targetBranch) {
    const currentBranch = (await git.branch()).current;
    targetBranch = currentBranch;
  }

  let remotesList;
  try {
    remotesList = await git.getRemotes(true);
  } catch (err) {
    throw new Error(
      `Failed to discover configured git remotes: ${err?.message || err}. Pushes must fail closed when remote configuration cannot be verified.`,
      { cause: err },
    );
  }

  if (!remotesList || remotesList.length === 0) {
    throw new Error(
      "No configured git remotes found. Pushes must target your personal non-rancher fork remote ('origin').",
    );
  }

  validatePushTarget({ remote, branch: targetBranch, remotesList, defaultBranches: await getDefaultBranches(git) });

  try {
    await git.raw(['check-ref-format', '--branch', targetBranch]);
  } catch (err) {
    throw new Error(`Invalid branch name '${targetBranch}': ${err?.message || err}`, { cause: err });
  }

  // A force push must NOT fetch first: fetching moves `<remote>/<branch>` to the current
  // remote tip, so `--force-with-lease` would always match and overwrite commits this clone
  // has never seen. The lease is checked against the tracking ref as last fetched, and
  // `--force-if-includes` additionally requires that tip to be part of the local history.
  if (!dryRun && !force) {
    const ancestry = await checkBranchAncestry({ git, remote, branch: targetBranch, retry });
    if (ancestry.isBehind) {
      throw new Error(
        `Local branch '${targetBranch}' is behind '${remote}/${targetBranch}' by ${ancestry.behindCount} commit(s). Pull or rebase remote changes before pushing, or use --force to overwrite.`,
      );
    }
  }

  const flags = [];
  if (force) {
    flags.push('--force-with-lease', '--force-if-includes');
  }
  if (setUpstream) {
    flags.push('-u');
  }
  if (dryRun) {
    flags.push('--dry-run');
  }

  // An explicit refspec keeps git from expanding the name against other refs (tags,
  // remote-tracking branches) and pins the destination to the same branch name.
  // Retrying is safe: pushing the same commit again is a no-op, and if a lost response hid a
  // force push that landed, the retry's lease no longer matches and git rejects it instead of
  // overwriting anything.
  await withRetry(() => git.push(remote, `refs/heads/${targetBranch}:refs/heads/${targetBranch}`, flags), retry);

  return {
    remote,
    branch: targetBranch,
    force,
    setUpstream,
    dryRun,
    pushed: !dryRun,
  };
}

/**
 * Parses CLI arguments for push command.
 * @param {Array<string>} args
 * @returns {{remote: string, branch: string, force: boolean, setUpstream: boolean, dryRun: boolean, help: boolean,
 *   error?: string}}
 */
export function parsePushArgs(args) {
  let remote = 'origin';
  let branch = '';
  let force = false;
  let setUpstream = false;
  let dryRun = false;
  let help = false;

  const positionals = [];

  // A missing -r/-b value must not silently fall back to the default remote or current branch
  let error = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '-f' || arg === '--force' || arg === '--force-with-lease') {
      force = true;
    } else if (arg === '-u' || arg === '--set-upstream') {
      setUpstream = true;
    } else if (arg === '-n' || arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '-r' || arg === '--remote') {
      if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        remote = args[i + 1];
        i++;
      } else {
        error ??= `Option '${arg}' requires a value.`;
      }
    } else if (arg.startsWith('-r=') || arg.startsWith('--remote=')) {
      remote = arg.slice(arg.indexOf('=') + 1);
      if (!remote) {
        error ??= `Option '${arg.slice(0, arg.indexOf('='))}' requires a value.`;
      }
    } else if (arg === '-b' || arg === '--branch') {
      if (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        branch = args[i + 1];
        i++;
      } else {
        error ??= `Option '${arg}' requires a value.`;
      }
    } else if (arg.startsWith('-b=') || arg.startsWith('--branch=')) {
      branch = arg.slice(arg.indexOf('=') + 1);
      if (!branch) {
        error ??= `Option '${arg.slice(0, arg.indexOf('='))}' requires a value.`;
      }
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    } else {
      error ??= `Unknown option '${arg}'. Run with --help for usage.`;
    }
  }

  // Handle positionals if -b or -r were not explicitly given
  if (!branch && positionals.length > 0) {
    if (positionals.length === 1) {
      // Single positional could be branch
      branch = positionals[0];
    } else if (positionals.length >= 2) {
      // Two positionals: remote, branch
      remote = positionals[0];
      branch = positionals[1];
    }
  }

  const result = { remote, branch, force, setUpstream, dryRun, help };
  return error ? { ...result, error } : result;
}

/**
 * Prints help and usage information for push.js.
 */
export function printHelp() {
  console.log(`Usage: push.js [options] [remote] [branch]

Pushes local commits safely to your personal fork remote with ancestry and branch guardrails.

Options:
  -r, --remote <remote>   Target remote (default: 'origin')
  -b, --branch <branch>   Target branch (default: current branch)
  -f, --force             Safe force-push with '--force-with-lease --force-if-includes'
                          (no fetch first, so commits this clone has not seen are kept)
  -u, --set-upstream      Set upstream tracking on push
  -n, --dry-run           Perform dry-run push check without modifying remote
  -h, --help              Show this help message

Guardrails:
  - Pushes directly to 'upstream' or canonical upstream repositories are strictly blocked.
  - Pushes to protected branches are strictly blocked: main, master, any branch whose last segment is main or master (fix/main), and the
    default branch of any remote (origin/HEAD, upstream/HEAD).
  - Pushes from detached HEAD are strictly blocked.
  - Refspecs ('src:dst', ':branch', '+branch') and invalid branch names are rejected; the
    branch is always pushed as 'refs/heads/<branch>:refs/heads/<branch>'.
  - A rejected force push ("stale info" or "remote ref updated since checkout") means the
    remote has commits you have not integrated: fetch, review, rebase, then push again.
`);
}

async function main() {
  const args = process.argv.slice(2);
  const parsed = parsePushArgs(args);

  if (parsed.help) {
    printHelp();
    process.exit(0);
  }
  if (parsed.error) {
    console.error(`❌ ${parsed.error}`);
    process.exit(1);
  }

  try {
    const summary = await pushBranch({
      remote: parsed.remote,
      branch: parsed.branch || undefined,
      force: parsed.force,
      setUpstream: parsed.setUpstream,
      dryRun: parsed.dryRun,
    });

    if (summary.dryRun) {
      console.log(
        `ℹ️ [DRY RUN] Validated push for branch '${summary.branch}' to remote '${summary.remote}'. No changes pushed.`,
      );
      return;
    }

    const forceNotice = summary.force ? ' (with --force-with-lease)' : '';
    console.log(`✅ Successfully pushed branch '${summary.branch}' to remote '${summary.remote}'${forceNotice}!`);
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
