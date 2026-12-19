#!/usr/bin/env node
import { getCurrentBranch, getHeadOwner, getOctokit, getRepoDetails, isOptionLike, sys } from './auth.js';
import { checkPrSize, formatReport } from './check_pr_size.js';
import { isMainModule } from './is-main-module.js';
import { withRetry } from './lib/with-retry.js';

/**
 * Resolves the subject line of the most recent HEAD commit.
 * @returns {Promise<string>}
 */
export async function getDefaultCommitTitle() {
  try {
    const { stdout } = await sys.execFileAsync('git', ['log', '-1', '--pretty=%s']);
    return (stdout || '').trim();
  } catch {
    return '';
  }
}

/**
 * Resolves the body of the most recent HEAD commit.
 * @returns {Promise<string>}
 */
export async function getDefaultCommitBody() {
  try {
    const { stdout } = await sys.execFileAsync('git', ['log', '-1', '--pretty=%b']);
    return (stdout || '').trim();
  } catch {
    return '';
  }
}

/**
 * Creates a GitHub pull request.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner - Target repository owner
 * @param {string} params.repo - Target repository name
 * @param {string} params.title - PR title
 * @param {string} [params.body] - PR description body
 * @param {string} [params.head] - Source branch (default: current branch)
 * @param {string} [params.headOwner] - Fork owner for cross-repository PR
 * @param {string} [params.base='main'] - Base branch to merge into
 * @param {boolean} [params.draft=false] - Whether to create as draft
 * @returns {Promise<object>} Created PR object
 */
export async function createPR({
  octokit,
  owner,
  repo,
  title,
  body = '',
  head,
  headOwner,
  base = 'main',
  draft = false,
}) {
  if (!title || !title.trim()) {
    throw new Error('PR title is required.');
  }

  const resolvedBranch = head || (await getCurrentBranch());
  if (!resolvedBranch) {
    throw new Error('Unable to determine head branch. Specify --head or ensure git is on an active branch.');
  }

  let formattedHead = resolvedBranch.trim();
  // Format as headOwner:branch for cross-repository fork PRs if not already scoped
  if (!formattedHead.includes(':')) {
    const effectiveHeadOwner = headOwner || (await getHeadOwner(formattedHead, { targetOwner: owner }));
    if (effectiveHeadOwner && effectiveHeadOwner.toLowerCase() !== owner.toLowerCase()) {
      formattedHead = `${effectiveHeadOwner}:${formattedHead}`;
    }
  }

  const payload = {
    owner,
    repo,
    title: title.trim(),
    body: (body || '').trim(),
    head: formattedHead,
    base: (base || 'main').trim(),
    draft: Boolean(draft),
  };

  const { data } = await octokit.rest.pulls.create(payload);
  return data;
}

/**
 * Value-taking options accepted by create_pr.js.
 * allowDash permits markdown values that start with '-' (bodies often start with '- '),
 * but still rejects option-like values such as '--draft'.
 * allowEmpty permits an explicitly empty value.
 */
const CREATE_VALUE_OPTIONS = [
  { names: ['-t', '--title'], key: 'title', allowDash: false, allowEmpty: false },
  { names: ['-b', '--body', '-m', '--message'], key: 'body', allowDash: true, allowEmpty: true },
  { names: ['--head'], key: 'head', allowDash: false, allowEmpty: false },
  { names: ['--base'], key: 'base', allowDash: false, allowEmpty: false },
  { names: ['-r', '--repo'], key: 'repo', allowDash: false, allowEmpty: false },
];

/**
 * Parses CLI arguments for create_pr.js.
 * @param {Array<string>} args
 * @returns {{
 *   title?: string,
 *   body?: string,
 *   head?: string,
 *   base?: string,
 *   repo?: string,
 *   draft?: boolean,
 *   json?: boolean,
 *   allowLarge?: boolean,
 *   error?: string
 * }}
 */
export function parseCreateArgs(args) {
  if (!args || args.length === 0) {
    return {};
  }

  const result = {
    draft: false,
    json: false,
  };

  const positional = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.startsWith('-') ? a.indexOf('=') : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    const opt = CREATE_VALUE_OPTIONS.find((o) => o.names.includes(name));

    if (opt) {
      let val;
      if (eq > 0) {
        val = a.slice(eq + 1);
      } else if (i + 1 < args.length) {
        val = args[++i];
      } else {
        return { error: `Option '${name}' requires a value.` };
      }
      if (!val && !opt.allowEmpty) {
        return { error: `Option '${name}' requires a value.` };
      }
      if (opt.allowDash ? isOptionLike(val) : val.startsWith('-')) {
        return { error: `Option '${name}' requires a value.` };
      }
      result[opt.key] = val;
    } else if (a === '-d' || a === '--draft') {
      result.draft = true;
    } else if (a === '--json') {
      result.json = true;
    } else if (a === '--allow-large') {
      result.allowLarge = true;
    } else if (a.startsWith('-')) {
      return { error: `Unknown option '${a}'.` };
    } else {
      positional.push(a);
    }
  }

  if (result.title === undefined && positional.length > 0) {
    result.title = positional[0];
    if (result.body === undefined && positional.length > 1) {
      result.body = positional.slice(1).join('\n\n');
    }
  } else if (result.body === undefined && positional.length > 0) {
    result.body = positional.join('\n\n');
  }

  return result;
}

/**
 * Prints help and usage information.
 * @param {Function} [log]
 */
export function printHelp(log = console.log) {
  log(`Usage: create_pr.js [options] [title] [body]

Creates a new pull request on GitHub using Octokit.

Before creating the PR it runs check_pr_size.js and refuses when the branch is over the hard
size limit (1000 changed lines or 25 files). Split the branch into a stack of smaller PRs
instead. A warning is printed when the branch mixes concerns. Both ends are read from GitHub
with git ls-remote: the base from the remote that fetches from the target repository (for
example upstream), else from the target repository at origin's host and protocol; the head
from the push URL of the remote that pushes to the head's owner. Push the branch first.

Options:
  -t, --title <title>          Pull request title
  -b, --body, -m <body>        Pull request description body
  --head <branch>              Head branch containing changes (default: current git branch)
  --base <branch>              Target base branch to merge into (default: 'main')
  -d, --draft                  Create as a draft pull request
  -r, --repo <owner/repo>      Target repository (overrides git remote detection)
  --json                       Output created PR details as JSON
  --allow-large                Create the PR even when it is over the size limit. Use only when
                               the user has explicitly agreed to a larger PR.
  -h, --help                   Show this help message

Examples:
  node ./scripts/create_pr.js -t "feat: add feature" -b "Details of the change"
  node ./scripts/create_pr.js "fix: typo in readme" "Fixed spelling errors"
  node ./scripts/create_pr.js --draft --base main
`);
}

const PREFERRED_REMOTES = ['upstream', 'origin'];

// Quotes a branch or remote name for the copy-paste hints (branch names may contain `;` or `$`).
const sh = (s) => (/^[\w./@-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

async function gitStdout(args) {
  return (await sys.execFileAsync('git', args)).stdout;
}

/**
 * Parses a git remote URL that points at a repository on github.com (https, ssh, git or
 * scp-like `git@github.com:owner/repo`). Remotes on other hosts may reuse the same owner and
 * repository names, so they are not treated as the GitHub repository. Other schemes such as
 * file:// and bare paths like `github.com/owner/repo` are local to git, so they never match.
 * @param {string} url
 * @returns {{owner: string, repo: string}|null} null when the URL is not a github.com repository
 */
export function parseGitHubRemoteUrl(url) {
  const trimmed = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
  const match = trimmed.match(
    /^(?:(?:https?|ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]+@)?(?:www\.|ssh\.)?github\.com(?::\d+)?\/|(?:[^@/:]+@)?(?:www\.|ssh\.)?github\.com:)([^/]+)\/([^/]+)$/i,
  );
  return match ? { owner: match[1], repo: match[2] } : null;
}

/**
 * Finds the git remote whose URL points at a GitHub owner (and repository, when given).
 * `upstream` and `origin` are tried first, then the other remotes in git's order.
 * Remotes that are not on github.com never match.
 * @param {object} params
 * @param {string} params.owner
 * @param {string} [params.repo] - Only match this repository name
 * @param {string} [params.prefer] - When several repositories of the owner match, use the one
 *   with this name; without one, more than one repository is an error
 * @param {boolean} [params.push=false] - Match push URLs (where a branch is pushed, as
 *   getHeadOwner reads them) instead of fetch URLs
 * @param {Function} [params.git] - Runs git with the given arguments and resolves to stdout
 * @returns {Promise<string>} The remote name, or '' when no remote matches
 */
export async function findRemoteFor({ owner, repo, prefer, push = false, git = gitStdout }) {
  const rank = (name) =>
    PREFERRED_REMOTES.includes(name) ? PREFERRED_REMOTES.indexOf(name) : PREFERRED_REMOTES.length;
  const names = (await git(['remote']))
    .split('\n')
    .map((name) => name.trim())
    .filter(Boolean)
    .sort((a, b) => rank(a) - rank(b));
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const matches = [];
  for (const name of names) {
    const parsed = parseGitHubRemoteUrl(await git(['remote', 'get-url', ...(push ? ['--push'] : []), name]));
    if (parsed && same(parsed.owner, owner) && (!repo || same(parsed.repo, repo))) {
      matches.push({ name, repo: parsed.repo.toLowerCase() });
    }
  }
  const preferred = prefer ? matches.filter((m) => same(m.repo, prefer)) : [];
  const candidates = preferred.length > 0 ? preferred : matches;
  if (new Set(candidates.map((m) => m.repo)).size > 1) {
    const listed = candidates.map((m) => m.name).join(', ');
    throw new Error(`several git remotes point at different repositories of ${owner} (${listed})`);
  }
  return candidates[0]?.name ?? '';
}

/**
 * Reads the commit a branch points at on GitHub with `git ls-remote`. Credentials in the remote
 * URL never reach the error message.
 * @param {string} remote - Remote name
 * @param {string} branch
 * @param {object} [options]
 * @param {boolean} [options.push=false] - Read the remote's push URL (where the branch is pushed
 *   and GitHub opens the PR from) instead of its fetch URL
 * @param {string} [options.repoOf] - Read this GitHub `owner/repo` instead, at the host, protocol
 *   and credentials of the remote's URL
 * @param {object} [options.retry] - withRetry options (test seam)
 * @returns {Promise<string>} The commit, or '' when the remote has no such branch
 */
export async function remoteBranchTip(remote, branch, { push = false, repoOf, retry = {} } = {}) {
  let target = remote;
  if (push || repoOf) {
    target = (await sys.execFileAsync('git', ['remote', 'get-url', ...(push ? ['--push'] : []), remote])).stdout.trim();
  }
  if (repoOf) {
    if (!parseGitHubRemoteUrl(target)) {
      throw new Error(`${remote} is not a GitHub repository, so ${repoOf} cannot be read through it`);
    }
    target = target.replace(/[^/:]+\/[^/]+\/*$/, `${repoOf}.git`);
  }
  let stdout;
  try {
    ({ stdout } = await withRetry(
      () =>
        sys.execFileAsync('git', ['ls-remote', target, `refs/heads/${branch}`], {
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          timeout: 60000,
        }),
      retry,
    ));
  } catch (err) {
    // The URL (and any token in it) is in the command line, so it shows up in the message, stack,
    // cmd and stderr of the error; scrub them all before anything can print the error.
    for (const key of ['message', 'stack', 'cmd', 'stderr']) {
      if (typeof err[key] === 'string') {
        err[key] = err[key].replace(/\/\/[^/@\s]+@/g, '//***@');
      }
    }
    throw new Error(`git ls-remote ${remote} failed: ${(err.stderr || err.message).trim()}`, { cause: err });
  }
  return stdout.split(/\s/)[0];
}

/**
 * Reads a branch tip on GitHub and refuses when the branch is missing there.
 * @param {Function} remoteTip
 * @param {string} remote
 * @param {string} branch
 * @param {object} [options] - Passed to remoteTip
 * @returns {Promise<string>}
 */
async function requireTip(remoteTip, remote, branch, options) {
  const tip = await remoteTip(remote, branch, options);
  if (!tip) {
    throw new Error(
      `${options?.repoOf ?? remote} has no branch ${branch} on GitHub; push or fetch it before creating the PR`,
    );
  }
  return tip;
}

/**
 * Resolves the commit the size check measures for the PR head: the branch tip on the remote
 * that GitHub creates the PR from, not a local branch or a remote-tracking ref, either of which
 * may be missing, stale or point at other commits.
 * @param {object} params
 * @param {string} [params.head] - Head branch, or `owner:branch`; without one, HEAD is measured
 * @param {string} [params.headOwner] - Owner of the repository an unscoped head is pushed to
 * @param {string} [params.owner] - Target repository owner (an unscoped head without
 *   headOwner lives there); without one, the head is measured locally
 * @param {string} [params.repo] - Target repository name: the only match for a head of the
 *   target owner, else preferred among the owner's remotes
 * @param {Function} params.findRemote
 * @param {Function} params.remoteTip
 * @param {string[]} params.fetches - Receives `<remote> <branch>` pairs to suggest on failure
 * @returns {Promise<string>}
 */
async function sizeHeadRef({ head, headOwner, owner, repo, findRemote, remoteTip, fetches }) {
  const sep = head ? head.indexOf(':') : -1;
  const branch = sep === -1 ? head : head.slice(sep + 1);
  const branchOwner = sep === -1 ? headOwner || owner : head.slice(0, sep);
  if (!branch || !branchOwner) {
    return head || 'HEAD';
  }
  // GitHub reads a head of the target owner from the target repository itself, so only that matches.
  const pick = owner?.toLowerCase() === branchOwner.toLowerCase() ? { repo } : { prefer: repo };
  const remote = await findRemote({ owner: branchOwner, ...pick, push: true });
  if (!remote) {
    throw new Error(`no git remote pushes to a GitHub repository of ${branchOwner}, so the PR head cannot be measured`);
  }
  const tip = await requireTip(remoteTip, remote, branch, { push: true });
  // fetch.js fetches from fetch URLs, so suggest the remote that fetches from the head's owner
  // (it differs from `remote` when that remote fetches from upstream and pushes to a fork).
  const fetchRemote = await findRemote({ owner: branchOwner, ...pick }).catch(() => '');
  if (fetchRemote) {
    fetches.push(`${sh(fetchRemote)} ${sh(branch)}`);
  }
  return tip;
}

/**
 * Runs the PR size check before a PR is created. The report goes to stderr so --json output
 * on stdout stays valid.
 * @param {object} params
 * @param {string} params.base - PR base branch; the check compares with the tip of <base> on
 *   GitHub, read from the remote that fetches from owner/repo, or else from owner/repo at the
 *   host and protocol of origin (the fork that sync-fork.js keeps up to date)
 * @param {string} [params.head] - Head branch (`owner:branch` is accepted); default HEAD
 * @param {string} [params.headOwner] - Owner of the repository an unscoped head is pushed to
 * @param {string} [params.owner] - Owner of the PR's target repository
 * @param {string} [params.repo] - Name of the PR's target repository
 * @param {boolean} [params.allowLarge=false] - Continue when over the limit (user agreed)
 * @param {Function} [params.check] - checkPrSize replacement (for tests)
 * @param {Function} [params.findRemote] - findRemoteFor replacement (for tests)
 * @param {Function} [params.remoteTip] - remoteBranchTip replacement (for tests)
 * @param {Function} [params.error] - Writes a line to stderr
 * @returns {Promise<boolean>} Whether to go on and create the PR
 */
export async function enforcePrSize({
  base,
  head,
  headOwner,
  owner,
  repo,
  allowLarge = false,
  check = checkPrSize,
  findRemote = findRemoteFor,
  remoteTip = remoteBranchTip,
  error = console.error,
}) {
  let baseRef = `origin/${base}`;
  const fetches = [];
  let sync = '';
  let report;
  try {
    const matched = owner ? await findRemote({ owner, repo }) : 'origin';
    const baseRemote = matched || 'origin';
    baseRef = matched ? `${baseRemote}/${base}` : `${owner}/${repo}:${base}`;
    fetches.push(`${sh(baseRemote)} ${sh(base)}`);
    // With a target repository the base is its live tip on GitHub, since baseRef may be stale.
    // Without a remote for it, the tip is read through origin's URL and is only local once origin
    // (which sync-fork.js keeps level with its parent) has it, so an unrelated origin fails closed.
    const via = matched ? undefined : { repoOf: `${owner}/${repo}` };
    sync = matched ? '' : `node .gemini/skills/git/scripts/sync-fork.js ${sh(base)}; `;
    const baseTip = owner ? await requireTip(remoteTip, baseRemote, base, via) : baseRef;
    const headRef = await sizeHeadRef({ head, headOwner, owner, repo, findRemote, remoteTip, fetches });
    report = { ...(await check({ base: baseTip, head: headRef })), base: baseRef };
  } catch (err) {
    if (allowLarge) {
      error(`⚠️ Could not check the PR size (${err.message}); continuing because --allow-large was passed.`);
      return true;
    }
    // fetch.js origin only brings the target's commit once the fork is synced, so sync it first.
    const hint = sync + fetches.map((pair) => `node .gemini/skills/git/scripts/fetch.js ${pair}`).join('; ');
    // sync-fork.js only helps when origin forks the target and has the branch; else add a remote.
    const other = sync
      ? `\nIf origin is not a fork of ${owner}/${repo} or lacks ${base}, add and fetch a remote for it.`
      : '';
    error(
      `❌ Could not check the PR size against ${baseRef}: ${err.message}` +
        (hint ? `\nFetch the branches (${hint}) and try again.` : '') +
        other,
    );
    return false;
  }
  error(formatReport(report));
  if (report.overLimit.length === 0) {
    return true;
  }
  if (allowLarge) {
    error('⚠️ Creating the PR anyway because --allow-large was passed.');
    return true;
  }
  error(
    '❌ Refusing to create the PR: it is over the hard size limit. Split the branch into a stack of ' +
      'smaller, single-concern PRs ("Small, Single-Concern PRs" in .gemini/system.md). Pass --allow-large ' +
      'only when the user has explicitly agreed to a larger PR.',
  );
  return false;
}

/**
 * Runs the CLI.
 * @param {string[]} args
 * @param {object} [deps] - Replacements for tests
 * @returns {Promise<number>} Exit code
 */
export async function run(args, deps = {}) {
  const {
    log = console.log,
    error = console.error,
    checkSize = checkPrSize,
    findRemote = findRemoteFor,
    remoteTip = remoteBranchTip,
    octokitFactory = getOctokit,
    repoDetails = getRepoDetails,
    currentBranch = getCurrentBranch,
    headOwnerOf = getHeadOwner,
    commitTitle = getDefaultCommitTitle,
    commitBody = getDefaultCommitBody,
    create = createPR,
  } = deps;
  if (args.includes('-h') || args.includes('--help')) {
    printHelp(log);
    return 0;
  }

  const parsed = parseCreateArgs(args);
  if (parsed.error) {
    error(`❌ ${parsed.error}`);
    return 1;
  }

  try {
    let owner;
    let repo;
    if (parsed.repo && parsed.repo.includes('/')) {
      [owner, repo] = parsed.repo.trim().split('/');
    } else {
      const details = await repoDetails();
      owner = details.owner;
      repo = details.repo;
    }

    const head = parsed.head || (await currentBranch());
    const headOwner = head && !head.includes(':') ? await headOwnerOf(head.trim(), { targetOwner: owner }) : '';

    const sizeOk = await enforcePrSize({
      base: (parsed.base || 'main').trim(),
      head: head && head.trim(),
      headOwner,
      owner,
      repo,
      allowLarge: parsed.allowLarge,
      check: checkSize,
      findRemote,
      remoteTip,
      error,
    });
    if (!sizeOk) {
      return 1;
    }

    const octokit = await octokitFactory();

    const title = parsed.title || (await commitTitle());
    if (!title) {
      throw new Error('PR title is required. Pass --title or ensure recent git commit exists.');
    }

    const body = parsed.body !== undefined ? parsed.body : await commitBody();

    const pr = await create({
      octokit,
      owner,
      repo,
      title,
      body,
      head,
      headOwner,
      base: parsed.base || 'main',
      draft: parsed.draft,
    });

    if (parsed.json) {
      log(JSON.stringify(pr, null, 2));
      return 0;
    }

    log(`\n🎉 Successfully created Pull Request #${pr.number}: ${pr.title}`);
    log(`🔗 URL:   ${pr.html_url}`);
    log(`🌿 Base:  ${pr.base?.ref || parsed.base || 'main'}`);
    log(`🌱 Head:  ${pr.head?.label || pr.head?.ref || head}`);
    log(`📌 Draft: ${pr.draft ? 'Yes' : 'No'}\n`);
    return 0;
  } catch (err) {
    error(`❌ ${err.message}`);
    return 1;
  }
}

async function main() {
  process.exitCode = await run(process.argv.slice(2));
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
