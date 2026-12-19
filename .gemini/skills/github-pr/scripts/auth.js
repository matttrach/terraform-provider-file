#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Octokit } from 'octokit';
import { isMainModule } from './is-main-module.js';
import { withRetry } from './lib/with-retry.js';

export const sys = {
  execFileAsync: promisify(execFile),
};

/** Upper bound for a `gh` call that reaches the network, so a hung call cannot stall the script. */
export const GH_TIMEOUT_MS = 60_000;

/**
 * Resolves an active GitHub authentication token.
 * Precedence:
 * 1. process.env.GITHUB_TOKEN or process.env.GH_TOKEN
 * 2. Fallback to `gh auth token` via GitHub CLI
 * @returns {Promise<string>} Authentication token
 */
export async function getAuthToken() {
  const envToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (envToken) {
    return envToken.trim();
  }

  return getGhCliToken();
}

/**
 * Retrieves the stored GitHub CLI token by unsetting environment token overrides.
 * @returns {Promise<string>} Stored gh token
 */
export async function getGhCliToken() {
  try {
    const { stdout } = await sys.execFileAsync('gh', ['auth', 'token'], {
      env: { ...process.env, GITHUB_TOKEN: '', GH_TOKEN: '' },
    });
    if (stdout && stdout.trim()) {
      return stdout.trim();
    }
  } catch {
    // gh CLI might not be installed or logged in
  }

  return '';
}

function isAuthError(err) {
  if (err.status === 401 || err.status === 403) {
    return true;
  }
  if (Array.isArray(err.errors)) {
    return err.errors.some(
      (e) =>
        e.type === 'FORBIDDEN' ||
        /Resource not accessible/i.test(e.message || '') ||
        /Bad credentials/i.test(e.message || ''),
    );
  }
  return false;
}

/**
 * Reports whether a GraphQL error response still carries data (some fields resolved).
 * @param {any} error
 * @returns {boolean}
 */
export function hasPartialData(error) {
  const data = error?.data;
  return Boolean(data) && typeof data === 'object' && Object.values(data).some((v) => v !== null && v !== undefined);
}

/**
 * Reports whether a failed GraphQL mutation may still have been applied: its response carried
 * data, or an error points below a top-level field (`path: ['addComment', 'comment', 'body']`).
 * GitHub nulls the whole payload when a nested non-null field fails, so `{ addComment: null }`
 * with such a path means the mutation ran and only reading its result failed.
 * @param {any} error
 * @returns {boolean}
 */
export function mutationMayHaveApplied(error) {
  return (
    hasPartialData(error) ||
    (Array.isArray(error?.errors) && error.errors.some((e) => Array.isArray(e?.path) && e.path.length > 1))
  );
}

/**
 * Reports whether a GraphQL request may be a mutation. The check is conservative: any
 * `mutation` word in the document, or a request whose document cannot be read (for example one
 * supplied through `.defaults()`), counts as a mutation.
 * @param {string|{query?: string}} query - Query string or Octokit request options
 * @returns {boolean}
 */
export function isGraphqlMutation(query) {
  const text = typeof query === 'string' ? query : typeof query?.query === 'string' ? query.query : null;
  return text === null || /\bmutation\b/.test(text);
}

/**
 * Wraps an Octokit `graphql` function so a failed call is retried once when
 * `shouldRetry(error)` returns true, unless it is a mutation that may have been applied. Clients derived through `.defaults()` are
 * wrapped as well, so they keep the same fallback instead of bypassing it.
 * Other helpers (for example `paginate` and `endpoint`) are copied over.
 * @param {Function} graphqlFn - Octokit graphql function
 * @param {(error: any) => boolean} shouldRetry - Decides whether to retry (may switch tokens)
 * @returns {Function}
 */
export function wrapGraphqlWithFallback(graphqlFn, shouldRetry) {
  const wrapped = async (query, parameters) => {
    try {
      return await graphqlFn(query, parameters);
    } catch (error) {
      // A mutation that may have been applied (see mutationMayHaveApplied) is not retried:
      // running it again could apply the mutation twice. A read-only query is safe to retry, and the
      // other token may be able to read the fields that failed. shouldRetry is still called first,
      // so a token switch it makes applies to later calls even when this one is not retried.
      const retry = shouldRetry(error);
      if (retry && !(isGraphqlMutation(query) && mutationMayHaveApplied(error))) {
        return await graphqlFn(query, parameters);
      }
      throw error;
    }
  };
  Object.assign(wrapped, graphqlFn);
  if (typeof graphqlFn.defaults === 'function') {
    wrapped.defaults = (options) => wrapGraphqlWithFallback(graphqlFn.defaults(options), shouldRetry);
  }
  return wrapped;
}

/**
 * Returns an authenticated Octokit instance with automatic credential fallback.
 * @param {string} [tokenOverride] - Optional token override
 * @returns {Promise<Octokit>}
 */
export async function getOctokit(tokenOverride) {
  if (tokenOverride) {
    return new Octokit({ auth: tokenOverride });
  }

  const primaryToken = await getAuthToken();
  const fallbackToken = await getGhCliToken();

  if (!primaryToken && !fallbackToken) {
    throw new Error(
      'GitHub authentication token not found. Please set GITHUB_TOKEN / GH_TOKEN or log in with `gh auth login`.',
    );
  }

  let activeToken = primaryToken || fallbackToken;

  function createDynamicAuth() {
    return function authStrategy() {
      const authFn = async () => ({ type: 'token', token: activeToken, tokenType: 'oauth' });
      authFn.hook = async (request, route, parameters) => {
        const endpoint = request.endpoint.merge(route, parameters);
        endpoint.headers.authorization = `token ${activeToken}`;
        return request(endpoint);
      };
      return authFn;
    };
  }

  const octokit = new Octokit({ authStrategy: createDynamicAuth() });

  if (fallbackToken && primaryToken && primaryToken !== fallbackToken) {
    octokit.hook.error('request', async (error, options) => {
      if ((error.status === 401 || error.status === 403) && activeToken !== fallbackToken) {
        activeToken = fallbackToken;
        return octokit.request(options);
      }
      throw error;
    });

    // GraphQL can also reject a token inside a 200 response (e.g. FORBIDDEN), which the
    // request hook never sees. Retry those once with the fallback token, including calls
    // made through clients derived with graphql.defaults().
    octokit.graphql = wrapGraphqlWithFallback(octokit.graphql, (err) => {
      if (isAuthError(err) && activeToken !== fallbackToken) {
        activeToken = fallbackToken;
        return true;
      }
      return false;
    });
  }

  return octokit;
}

/**
 * Resolves owner and repo from the directory path convention (e.g. /go/src/github.com/<owner>/<repo>).
 * @returns {Promise<{owner: string, repo: string}|null>}
 */
export async function getRepoFromDirectory() {
  let cwdPath = process.cwd();
  try {
    const { stdout } = await sys.execFileAsync('git', ['rev-parse', '--show-toplevel']);
    if (stdout && stdout.trim()) {
      cwdPath = stdout.trim();
    }
  } catch {
    // Fall back to process.cwd()
  }

  const match = cwdPath.match(/(?:^|[/\\])github\.com[/\\]([^/\\]+)[/\\]([^/\\]+)/);
  if (match && match[1] && match[2]) {
    return {
      owner: match[1],
      repo: match[2].replace(/\.git$/, ''),
    };
  }
  return null;
}

/**
 * Resolves the owner and repo for the current workspace.
 * Precedence:
 * 1. process.env.GH_REPO or process.env.GITHUB_REPOSITORY (e.g. 'owner/repo')
 * 2. Git remote 'upstream'
 * 3. Go workspace path convention (e.g. '.../github.com/<owner>/<repo>')
 * 4. Git remote 'origin'
 * Throws an error if owner and repo cannot be determined.
 * @returns {Promise<{owner: string, repo: string}>}
 */
export async function getRepoDetails() {
  const envRepo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY;
  if (envRepo && envRepo.includes('/')) {
    const [owner, repo] = envRepo.trim().split('/');
    if (owner && repo) {
      return { owner, repo };
    }
  }

  // Check git remote 'upstream'
  try {
    const { stdout } = await sys.execFileAsync('git', ['remote', 'get-url', 'upstream']);
    const url = stdout.trim().replace(/\.git$/, '');
    const match = url.match(/[:/]([^/]+)\/([^/]+)$/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  } catch {
    // Upstream does not exist, try directory structure next
  }

  // Fallback to Go directory structure convention
  const dirRepo = await getRepoFromDirectory();
  if (dirRepo) {
    return dirRepo;
  }

  // Fallback to git remote 'origin'
  try {
    const { stdout } = await sys.execFileAsync('git', ['remote', 'get-url', 'origin']);
    const url = stdout.trim().replace(/\.git$/, '');
    const match = url.match(/[:/]([^/]+)\/([^/]+)$/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  } catch {
    // Remote does not exist or git failed
  }

  throw new Error(
    'Unable to determine GitHub repository. Please set GH_REPO or GITHUB_REPOSITORY (e.g. "owner/repo") or configure a git remote.',
  );
}

/**
 * Returns current local git branch name.
 * @returns {Promise<string>}
 */
export async function getCurrentBranch() {
  try {
    const { stdout } = await sys.execFileAsync('git', ['branch', '--show-current']);
    return stdout.trim();
  } catch {
    return '';
  }
}

/**
 * Reads a git config value, returning '' when it is unset or git fails.
 * @param {string} key - Config key, e.g. 'remote.pushDefault'
 * @returns {Promise<string>}
 */
async function readGitConfig(key) {
  try {
    const { stdout } = await sys.execFileAsync('git', ['config', '--get', key]);
    return stdout.trim();
  } catch (_err) {
    // git config exits non-zero when the key is unset; both cases read as ''
    return '';
  }
}

/**
 * Tells a URL (`https://...`, `ssh://...`, scp-like `git@host:owner/repo`, or a local path) apart
 * from a remote name. Remote names may contain '/' (`team/fork`) but never ':' before a '/'.
 * @param {string} value - Remote name or URL
 * @returns {boolean}
 */
export function looksLikeUrl(value) {
  if (value.includes('://') || value.startsWith('/') || value.startsWith('.')) {
    return true;
  }
  const colon = value.indexOf(':');
  const slash = value.indexOf('/');
  return colon > 0 && (slash === -1 || colon < slash);
}

/**
 * Resolves the owner and repository of a remote's push URL, or of a URL given in place of a
 * remote name.
 * @param {string} remote - Remote name or URL
 * @returns {Promise<{owner: string, repo: string}|null>} null when the remote is missing or not a
 *   GitHub-style URL
 */
async function remoteRepo(remote) {
  if (!remote || remote === '.') {
    return null;
  }
  try {
    // git accepts a URL in place of a remote name for pushRemote/pushDefault
    const raw = looksLikeUrl(remote)
      ? remote
      : (await sys.execFileAsync('git', ['remote', 'get-url', '--push', remote])).stdout;
    const url = raw
      .trim()
      .replace(/\/+$/, '')
      .replace(/\.git$/, '');
    const match = url.match(/[:/]([^/]+)\/([^/]+)$/);
    return match ? { owner: match[1], repo: match[2] } : null;
  } catch (_err) {
    // Remote does not exist or git failed
    return null;
  }
}

/**
 * Resolves the owner part of a remote's push URL, or of a URL given in place of a remote name.
 * @param {string} remote - Remote name or URL
 * @returns {Promise<string>} The owner, or '' when the remote is missing or not a GitHub-style URL
 */
async function remoteOwner(remote) {
  return (await remoteRepo(remote))?.owner || '';
}

/**
 * Resolves the owner of the repository the branch is pushed to.
 * Explicit push configuration wins (`branch.<branch>.pushRemote`, then `remote.pushDefault`),
 * then the 'origin' remote (the fork the git skill pushes to), then 'upstream'.
 * A push setting that holds a URL instead of a remote name is parsed directly.
 * `branch.<branch>.remote` is normally not used: a branch created from `upstream/main`
 * tracks upstream even though it is pushed to the fork. It is used when the branch tracks a
 * branch of the same name there (`branch.<branch>.merge` is `refs/heads/<branch>`, as
 * `git push -u <remote> <branch>` sets it), unless that remote is the target repository and
 * origin is a fork: switch-branch.js tracks `upstream/<branch>` while push.js pushes to
 * origin, so origin is where the PR head lives. Otherwise the tracking remote is used only when
 * `targetOwner` is given, origin belongs to that owner (origin is the base repository, as in a
 * `gh repo fork` setup), and the tracking remote belongs to someone else (the fork the
 * branch was pushed to with `git push -u`).
 * @param {string} [branch] - Local branch name; enables the per-branch lookups
 * @param {{targetOwner?: string}} [options] - Owner of the repository the PR targets
 * @returns {Promise<string>}
 */
export async function getHeadOwner(branch, { targetOwner = '' } = {}) {
  const explicit = [];
  if (branch) {
    explicit.push(await readGitConfig(`branch.${branch}.pushRemote`));
  }
  explicit.push(await readGitConfig('remote.pushDefault'));
  for (const remote of explicit) {
    const owner = remote ? await remoteOwner(remote) : '';
    if (owner) {
      return owner;
    }
  }

  const originOwner = await remoteOwner('origin');
  const sameOwner = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (branch) {
    const tracking = await readGitConfig(`branch.${branch}.remote`);
    const merge = await readGitConfig(`branch.${branch}.merge`);
    if (tracking && tracking !== '.' && merge === `refs/heads/${branch}`) {
      const owner = await remoteOwner(tracking);
      const forkOrigin = originOwner && !sameOwner(originOwner, targetOwner);
      if (owner && !(targetOwner && sameOwner(owner, targetOwner) && forkOrigin)) {
        return owner;
      }
    }
  }

  if (branch && targetOwner && (!originOwner || sameOwner(originOwner, targetOwner))) {
    const tracking = await readGitConfig(`branch.${branch}.remote`);
    const trackingOwner = tracking && tracking !== '.' ? await remoteOwner(tracking) : '';
    if (trackingOwner && !sameOwner(trackingOwner, targetOwner)) {
      return trackingOwner;
    }
  }
  return originOwner || (await remoteOwner('upstream'));
}

/**
 * Resolves current pull request number from branch via GitHub API.
 * A branch that tracks `refs/pull/<n>/head` of the target repository (as `gh pr checkout` sets up
 * for a fork PR) resolves to PR <n> while it is open.
 * When the head owner is known the lookup is filtered server-side (`head=owner:branch`);
 * otherwise a branch-name match is only accepted when it is unambiguous. When several
 * open PRs match, a warning is printed and null is returned without guessing.
 * Falls back to `gh pr view <branch> --repo <owner>/<repo>` when the API finds nothing
 * or fails. gh matches a fork PR by `<headOwner>:<branch>`, so that form is passed when the
 * head owner differs from the target; a fallback result that is not open or comes from a
 * different head owner is ignored. If the API lookup
 * failed and the fallback also fails, the API error is thrown so auth problems are not
 * reported as "no PR".
 * Transient failures of the PR lookup and of the gh fallback are retried with backoff first.
 * @param {import('octokit').Octokit} [octokitInstance]
 * @param {{owner: string, repo: string, headOwner?: string}} [repoDetails]
 * @param {object} [options]
 * @param {object} [options.retry] - withRetry options (test seam)
 * @returns {Promise<number|null>}
 */
export async function getCurrentPRNumber(octokitInstance, repoDetails, { retry } = {}) {
  let apiError = null;
  const branch = await getCurrentBranch();
  if (!branch) {
    // Detached HEAD or git failure: there is no branch to match against
    return null;
  }

  let target = repoDetails && repoDetails.owner && repoDetails.repo ? repoDetails : null;
  let headOwner = (repoDetails && repoDetails.headOwner) || '';
  try {
    const octokit = octokitInstance || (await getOctokit());
    target = target || (await getRepoDetails());
    const { owner, repo } = target;
    headOwner = headOwner || (await getHeadOwner(branch, { targetOwner: owner }));

    // `gh pr checkout` of a fork PR (with no remote for the fork) tracks refs/pull/<n>/head of
    // the base repository, and the local branch name need not match the PR's head branch
    const pullRef = (await readGitConfig(`branch.${branch}.merge`)).match(/^refs\/pull\/(\d+)\/head$/);
    if (pullRef) {
      const tracked = await remoteRepo(await readGitConfig(`branch.${branch}.remote`));
      const same = (a, b) => a.toLowerCase() === b.toLowerCase();
      if (tracked && same(tracked.owner, owner) && same(tracked.repo, repo)) {
        let data = null;
        try {
          ({ data } = await withRetry(
            () => octokit.rest.pulls.get({ owner, repo, pull_number: Number(pullRef[1]) }),
            retry,
          ));
        } catch (err) {
          // A tracked PR number that does not exist falls through to the branch-name lookup
          if (err?.status !== 404) {
            throw err;
          }
        }
        if (data?.state === 'open' && Number.isInteger(data.number)) {
          return data.number;
        }
      }
    }

    const matches = (p) => {
      if (p.head?.ref !== branch) {
        return false;
      }
      if (!headOwner) {
        return true;
      }
      const prHeadOwner =
        p.head?.repo?.owner?.login ||
        p.head?.user?.login ||
        (p.head?.label && p.head.label.includes(':') ? p.head.label.split(':')[0] : null);
      return !prHeadOwner || prHeadOwner.toLowerCase() === headOwner.toLowerCase();
    };

    const listParams = { owner, repo, state: 'open', per_page: 100 };
    if (headOwner) {
      listParams.head = `${headOwner}:${branch}`;
    }

    const found = [];
    if (octokit.paginate) {
      const pulls = await octokit.paginate(octokit.rest.pulls.list, listParams);
      found.push(...pulls.filter(matches));
    } else {
      let page = 1;
      while (page <= 15) {
        const res = await octokit.rest.pulls.list({ ...listParams, page });
        const pagePulls = res.data || [];
        found.push(...pagePulls.filter(matches));
        if (pagePulls.length < 100) {
          break;
        }
        page++;
      }
    }

    if (found.length === 1) {
      return found[0].number;
    }
    if (found.length > 1) {
      // Never guess between several PRs, and do not let the gh fallback guess either. With a
      // known head owner this means one branch has PRs against several bases.
      const hint = headOwner
        ? 'pass the PR number explicitly.'
        : 'set a push remote for the branch (git config branch.<name>.pushRemote) or pass the PR number explicitly.';
      console.error(
        `⚠️  Multiple open PRs use branch '${branch}' (#${found.map((p) => p.number).join(', #')}); ${hint}`,
      );
      return null;
    }
  } catch (err) {
    // Keep the API error so it can be reported if the CLI fallback fails too
    apiError = err;
  }

  // gh compares the selector with the PR's head label, which is `owner:branch` for a fork PR.
  const forkHead = headOwner && target && headOwner.toLowerCase() !== target.owner.toLowerCase();
  const ghArgs = ['pr', 'view', forkHead ? `${headOwner}:${branch}` : branch];
  if (target) {
    // Scope the lookup to the requested repository instead of the working directory's repo
    ghArgs.push('--repo', `${target.owner}/${target.repo}`);
  }
  ghArgs.push('--json', 'number,state,headRepositoryOwner');
  try {
    const { stdout } = await withRetry(() => sys.execFileAsync('gh', ghArgs, { timeout: GH_TIMEOUT_MS }), retry);
    const data = JSON.parse(stdout);
    const prOwner = data?.headRepositoryOwner?.login;
    const ownerMatches = !headOwner || !prOwner || prOwner.toLowerCase() === headOwner.toLowerCase();
    // gh also returns closed and merged PRs; only an open PR is the current one, as in the API lookup.
    if (Number.isInteger(data?.number) && data.state === 'OPEN' && ownerMatches) {
      return data.number;
    }
  } catch {
    // gh is unavailable or found no PR for this branch
  }
  if (apiError) {
    // Name the failed lookup so callers that print the error do not show a bare API message
    const err = new Error(`Could not look up the PR for branch '${branch}': ${apiError.message}`, { cause: apiError });
    if (apiError.status !== undefined) {
      err.status = apiError.status;
    }
    throw err;
  }
  return null;
}

/**
 * Reports whether a CLI value looks like an option flag (e.g. '-d', '--draft', '--json=x').
 * Markdown-style values such as '- item', '---', or '' are not option-like.
 * @param {string} value - The candidate option value
 * @returns {boolean} True when the value starts with '-' or '--' followed by a letter
 */
export function isOptionLike(value) {
  return typeof value === 'string' && /^--?[A-Za-z]/.test(value);
}

/**
 * Parses a CLI pull request target that must be 'current' or a PR number.
 * @param {string|number|null|undefined} target - 'current', empty, a positive integer, or '#<n>'
 * @returns {number|null} The PR number, or null when the current branch PR should be used
 * @throws {Error} When the target is neither 'current' nor a positive integer
 */
export function parsePrTarget(target) {
  if (target === undefined || target === null) {
    return null;
  }
  if (typeof target === 'number') {
    if (Number.isSafeInteger(target) && target > 0) {
      return target;
    }
    throw new Error(`Invalid PR target '${target}'. Expected a positive PR number or 'current'.`);
  }
  const trimmed = String(target).trim();
  if (trimmed === '' || trimmed === 'current') {
    return null;
  }
  if (/^#?[1-9]\d*$/.test(trimmed)) {
    const num = Number(trimmed.replace(/^#/, ''));
    if (Number.isSafeInteger(num)) {
      return num;
    }
  }
  throw new Error(`Invalid PR target '${trimmed}'. Expected a positive PR number or 'current'.`);
}

/**
 * Anchored GitHub pull request URL, capturing owner, repo, and PR number.
 * Trailing path segments, query strings, and fragments (e.g. '/files', '#discussion_r1') are allowed.
 */
export const PR_URL_REGEX = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i;

/**
 * Parses a GitHub pull request URL.
 * @param {string} value - Candidate URL
 * @returns {{owner: string, repo: string, number: number}|null} Parsed URL parts, or null when not a PR URL
 */
export function parsePrUrl(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const match = value.trim().match(PR_URL_REGEX);
  if (!match) {
    return null;
  }
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number <= 0) {
    return null;
  }
  return { owner: match[1], repo: match[2].replace(/\.git$/i, ''), number };
}

/**
 * Reports whether a value is a GitHub pull request URL.
 * @param {string} value - Candidate URL
 * @returns {boolean}
 */
export function isPrUrl(value) {
  return parsePrUrl(value) !== null;
}

/**
 * Validates that a PR URL points at the expected repository and returns its PR number.
 * Owner and repo are compared case-insensitively, as GitHub does.
 * @param {string} url - GitHub pull request URL
 * @param {string} owner - Expected repository owner
 * @param {string} repo - Expected repository name
 * @returns {number} The PR number from the URL
 * @throws {Error} When the value is not a PR URL or points at a different repository
 */
export function assertPrUrlRepo(url, owner, repo) {
  const parsed = parsePrUrl(url);
  if (!parsed) {
    throw new Error(`Invalid PR URL '${url}'. Expected https://github.com/<owner>/<repo>/pull/<number>.`);
  }
  if (
    String(parsed.owner).toLowerCase() !== String(owner).toLowerCase() ||
    String(parsed.repo).toLowerCase() !== String(repo).toLowerCase()
  ) {
    throw new Error(
      `PR URL '${url}' points at ${parsed.owner}/${parsed.repo}, but the target repository is ${owner}/${repo}. ` +
        'Set GH_REPO to target that repository.',
    );
  }
  return parsed.number;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: auth.js

Verifies authentication and repository detection for GitHub PR scripts.

Options:
  -h, --help                   Show this help message

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * Runs a PR lookup for the diagnostic output, turning a failure into a message instead of an exit.
 * @param {() => Promise<number|null>} lookup - Resolves the current PR number
 * @returns {Promise<string>} '#<n>', 'None detected', or 'Lookup failed (<reason>)'
 */
export async function describePrLookup(lookup) {
  try {
    const prNumber = await lookup();
    return prNumber ? `#${prNumber}` : 'None detected';
  } catch (err) {
    return `Lookup failed (${err?.message || err})`;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  try {
    const { owner, repo } = await getRepoDetails();
    const branch = await getCurrentBranch();
    const token = await getAuthToken();
    // The diagnostic should still print the repository and token status when the PR lookup fails
    const prLine = await describePrLookup(() => getCurrentPRNumber());
    console.log(`Repository: ${owner}/${repo}`);
    console.log(`Branch:     ${branch || '(detached/unknown)'}`);
    console.log(`PR Number:  ${prLine}`);
    console.log(`Auth Token: ${token ? 'Detected' : 'Not found'}`);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
