#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Octokit } from 'octokit';
import { isMainModule } from './utils.js';

export const sys = {
  execFileAsync: promisify(execFile),
};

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
 * Parses an `owner/repo` string. A trailing `.git` is stripped first so dotted
 * repository names such as `owner/foo.js` are preserved.
 * @param {string} value
 * @returns {{owner: string, repo: string}|null}
 */
export function parseRepoSpec(value) {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const match = value
    .trim()
    .replace(/\.git$/, '')
    .match(/^([^/\s]+)\/([^/\s]+)$/);
  return match ? { owner: match[1], repo: match[2] } : null;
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

  const match = cwdPath.match(/(?:^|\/)github\.com\/([^/]+)\/([^/]+)/);
  if (match && match[1] && match[2]) {
    return {
      owner: match[1],
      repo: match[2].replace(/\.git$/, ''),
    };
  }
  return null;
}

/**
 * Resolves the owner and repo from a named git remote. A trailing `.git` is
 * stripped before matching so dotted repository names are preserved.
 * @param {string} remote
 * @returns {Promise<{owner: string, repo: string}|null>}
 */
export async function getRepoFromRemote(remote) {
  try {
    const { stdout } = await sys.execFileAsync('git', ['remote', 'get-url', remote]);
    const url = stdout.trim().replace(/\.git$/, '');
    const match = url.match(/[:/]([^/]+)\/([^/]+)$/);
    if (match) {
      return { owner: match[1], repo: match[2] };
    }
  } catch {
    // Remote does not exist or git failed
  }
  return null;
}

/**
 * Resolves the owner and repo for the current workspace. CI runs live on the
 * upstream repository, so the personal fork (`origin`) is tried last.
 * Precedence:
 * 1. process.env.GH_REPO or process.env.GITHUB_REPOSITORY (e.g. 'owner/repo')
 * 2. Git remote 'upstream'
 * 3. Go workspace path convention (e.g. '.../github.com/<owner>/<repo>')
 * 4. Git remote 'origin'
 * Throws an error if owner and repo cannot be determined.
 * An explicit repoOverride (e.g. from `-R/--repo`) takes precedence over all of the above.
 * @param {string} [repoOverride] - Repository in 'owner/repo' format
 * @returns {Promise<{owner: string, repo: string}>}
 */
export async function getRepoDetails(repoOverride) {
  if (repoOverride !== undefined && repoOverride !== null) {
    const explicit = parseRepoSpec(repoOverride);
    if (!explicit) {
      throw new Error(`Invalid --repo '${repoOverride}' (expected 'owner/repo')`);
    }
    return explicit;
  }

  const envRepo = parseRepoSpec(process.env.GH_REPO || process.env.GITHUB_REPOSITORY);
  if (envRepo) {
    return envRepo;
  }

  const upstream = await getRepoFromRemote('upstream');
  if (upstream) {
    return upstream;
  }

  const dirRepo = await getRepoFromDirectory();
  if (dirRepo) {
    return dirRepo;
  }

  const origin = await getRepoFromRemote('origin');
  if (origin) {
    return origin;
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
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: auth.js

Verifies authentication and repository detection for GitHub CI scripts.

Options:
  -h, --help                   Show this help message

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides detection)

Repository detection order: GH_REPO / GITHUB_REPOSITORY, the 'upstream' remote, the
Go workspace path (.../github.com/<owner>/<repo>), then the 'origin' remote.
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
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
    console.log(`Repository: ${owner}/${repo}`);
    console.log(`Branch:     ${branch || '(detached/unknown)'}`);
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
