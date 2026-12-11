#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { Octokit } from 'octokit';

export const sys = {
  execFileAsync: promisify(execFile),
};

/**
 * Returns true when the module identified by `metaUrl` is the script node was invoked with.
 * Compares real paths so invocation through symlinks (e.g. `.agents/skills` -> `.gemini/skills`) works,
 * and resolves the entry like Node does so a script path without the `.js` extension still matches.
 * @param {string} metaUrl - The caller's `import.meta.url`
 * @param {string} [argv1=process.argv[1]] - The entry script path
 * @returns {boolean}
 */
export function isMainModule(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) {
    return false;
  }
  try {
    const entry = createRequire(metaUrl).resolve(path.resolve(argv1));
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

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
  return (await readGhCliToken()).token;
}

/**
 * Reads the stored GitHub CLI token and, when there is none, whether gh is missing entirely.
 * @returns {Promise<{token: string, ghMissing: boolean}>} `ghMissing` is true when the gh executable was not found
 */
export async function readGhCliToken() {
  try {
    const { stdout } = await sys.execFileAsync('gh', ['auth', 'token'], {
      env: { ...process.env, GITHUB_TOKEN: '', GH_TOKEN: '' },
    });
    return { token: stdout?.trim() || '', ghMissing: false };
  } catch (err) {
    // gh exits non-zero when it is not logged in; spawn fails with ENOENT when it is not installed.
    return { token: '', ghMissing: err?.code === 'ENOENT' };
  }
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
 * When an environment token is rejected (401/403) and a different `gh` CLI token
 * exists, requests are transparently retried with the `gh` CLI token.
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

  function authStrategy() {
    const authFn = async () => ({ type: 'token', token: activeToken, tokenType: 'oauth' });
    authFn.hook = async (request, route, parameters) => {
      const endpoint = request.endpoint.merge(route, parameters);
      endpoint.headers.authorization = `token ${activeToken}`;
      return request(endpoint);
    };
    return authFn;
  }

  const octokit = new Octokit({ authStrategy });

  if (fallbackToken && primaryToken && primaryToken !== fallbackToken) {
    // HTTP 401/403 responses (REST and GraphQL transport) are retried with the gh CLI token.
    octokit.hook.error('request', async (error, options) => {
      if ((error.status === 401 || error.status === 403) && activeToken !== fallbackToken) {
        activeToken = fallbackToken;
        return octokit.request(options);
      }
      throw error;
    });

    // GraphQL can also reject a token inside a 200 response (e.g. FORBIDDEN for SAML
    // enforcement or missing scopes), which the request hook never sees. Retry those too.
    // Clients derived with graphql.defaults() are wrapped too, so they keep the fallback.
    octokit.graphql = wrapGraphqlWithFallback(octokit.graphql, (error) => {
      if (activeToken !== fallbackToken && isGraphqlAuthError(error)) {
        activeToken = fallbackToken;
        return true;
      }
      return false;
    });
  }

  return octokit;
}

/**
 * Returns an Octokit instance authenticated only with the token stored by the
 * GitHub CLI login. `gh auth token` runs with GITHUB_TOKEN and GH_TOKEN set to
 * "", so environment tokens (often fine-grained tokens without project access)
 * are ignored. Used for GitHub Projects and ad-hoc GraphQL queries.
 * @returns {Promise<Octokit>}
 */
export async function getGhCliOctokit() {
  const { token, ghMissing } = await readGhCliToken();
  if (ghMissing) {
    throw new Error(
      "The GitHub CLI (gh) is not installed or not on PATH. This script uses the gh login (GITHUB_TOKEN and GH_TOKEN are ignored); install gh, run 'gh auth login', and retry.",
    );
  }
  if (!token) {
    throw new Error(
      "No GitHub CLI login found. This script uses the gh login (GITHUB_TOKEN and GH_TOKEN are ignored); run 'gh auth login' and retry.",
    );
  }
  return new Octokit({ auth: token });
}

/**
 * Reports whether a GraphQL error is an authorization failure carried in the response payload.
 * @param {Error & {errors?: Array<{type?: string}>}} error
 * @returns {boolean}
 */
export function isGraphqlAuthError(error) {
  return (
    error?.name === 'GraphqlResponseError' &&
    Array.isArray(error.errors) &&
    error.errors.some((e) => e?.type === 'FORBIDDEN' || e?.type === 'UNAUTHORIZED')
  );
}

/**
 * Describes a GitHub Projects (v2) GraphQL error. Projects need the
 * `read:project` token scope, which `gh auth login` does not grant by default,
 * so a missing scope gets a short, actionable message instead of GitHub's
 * per-field error list.
 * @param {Error & {errors?: Array<{type?: string, message?: string}>}} error
 * @returns {string}
 */
export function describeProjectError(error) {
  const message = error?.message || String(error);
  const errorList = Array.isArray(error?.errors) ? error.errors : [];
  const missingScope =
    errorList.some((e) => e?.type === 'INSUFFICIENT_SCOPES') ||
    /read:project|INSUFFICIENT_SCOPES|required scopes/i.test(message);
  if (missingScope) {
    const texts = [message, ...errorList.map((e) => e?.message)].filter(Boolean);
    const named = texts.map(parseScopeMessage).find((p) => p.scope) || {};
    const granted = texts.map(parseScopeMessage).find((p) => p.granted)?.granted;
    const scope = named.scope || 'read:project';
    const grantedNote = granted ? ` (it has: ${granted})` : '';
    return `The gh CLI token lacks the '${scope}' scope${grantedNote}; ${projectAccessHint(scope)}`;
  }
  return message;
}

/**
 * Pulls the scope GitHub asked for (the first entry of `following scopes: [...]`) and the
 * scopes the token has (`granted the: [...]`) out of an INSUFFICIENT_SCOPES message.
 * @param {string} message
 * @returns {{scope: string, granted: string}} Empty strings when not named
 */
export function parseScopeMessage(message) {
  const text = String(message || '');
  const required = text.match(/following scopes: \[([^\]]*)\]/);
  const granted = text.match(/granted the: \[([^\]]*)\]/);
  return {
    scope: required ? required[1].replace(/['"]/g, '').split(',')[0].trim() : '',
    granted: granted ? granted[1].replace(/['"]/g, '') : '',
  };
}

/**
 * Builds the access hint for a missing scope; PROJECT_ACCESS_HINT is the read:project form.
 * @param {string} scope
 * @returns {string}
 */
export function projectAccessHint(scope) {
  return (
    `ask the user to run 'gh auth refresh -s ${scope}' (projects are read with the gh CLI login; ` +
    'GITHUB_TOKEN and GH_TOKEN are ignored), then retry.'
  );
}

/**
 * How to grant the gh CLI login access to GitHub Projects (v2). Project scripts
 * use the gh login (see getGhCliOctokit), so environment tokens do not apply.
 * GitHub can also return `null` nodes (not an error) for projects a token cannot
 * read, so callers use this hint when items are silently hidden.
 */
export const PROJECT_ACCESS_HINT = projectAccessHint('read:project');

/**
 * Hint for project items GitHub hid by returning `null` nodes. That happens both when the token
 * lacks read:project and when the user cannot see the project at all (for example another
 * organization's private project), and a scope refresh only fixes the first case.
 */
export const HIDDEN_PROJECT_HINT =
  'the token may lack the read:project scope, or you may not have access to the project ' +
  "(for example another organization's private project). If the scope is missing, " +
  PROJECT_ACCESS_HINT;

/**
 * Parses an `owner/repo` string.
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
 * Resolves the owner and repo from a named git remote.
 * @param {string} remote
 * @returns {Promise<{owner: string, repo: string}|null>}
 */
async function getRepoFromRemote(remote) {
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
 * Resolves the owner and repo for the current workspace.
 * Precedence:
 * 1. Explicit `repoOverride` argument (e.g. from a `--repo` flag)
 * 2. process.env.GH_REPO or process.env.GITHUB_REPOSITORY (e.g. 'owner/repo')
 * 3. Git remote 'upstream' (issues live on the upstream repository, not forks)
 * 4. Go workspace path convention (e.g. '.../github.com/<owner>/<repo>')
 * 5. Git remote 'origin'
 * Throws an error if owner and repo cannot be determined.
 * @param {string} [repoOverride]
 * @returns {Promise<{owner: string, repo: string}>}
 */
export async function getRepoDetails(repoOverride) {
  if (repoOverride) {
    const parsed = parseRepoSpec(repoOverride);
    if (!parsed) {
      throw new Error(`Invalid repository '${repoOverride}'. Expected 'owner/repo' format.`);
    }
    return parsed;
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
    'Unable to determine GitHub repository. Pass --repo owner/repo, set GH_REPO or GITHUB_REPOSITORY, or configure a git remote.',
  );
}

/**
 * Parses an issue reference into its components.
 * Supported formats:
 * - `123` or `#123` (uses the default repository)
 * - `owner/repo#123`
 * - `https://github.com/owner/repo/issues/123` (also accepts `/pull/123` URLs)
 * @param {string|number} ref
 * @returns {{owner?: string, repo?: string, number: number}}
 */
export function parseIssueRef(ref) {
  const value = ref !== undefined && ref !== null ? String(ref).trim() : '';
  if (!value) {
    throw new Error('An issue number, owner/repo#number reference, or issue URL is required.');
  }

  // Anchored to the full URL so another host or a string that merely contains a GitHub path
  // is rejected instead of silently targeting a different repository.
  const urlMatch = value.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+)\/(?:issues|pull)\/([1-9]\d*)(?:[/?#]\S*)?$/i,
  );
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2], number: parseInt(urlMatch[3], 10) };
  }

  const crossRepoMatch = value.match(/^([^/\s#]+)\/([^/\s#]+)#([1-9]\d*)$/);
  if (crossRepoMatch) {
    return { owner: crossRepoMatch[1], repo: crossRepoMatch[2], number: parseInt(crossRepoMatch[3], 10) };
  }

  // Issue numbers start at 1, so '#0' and zero-padded values are rejected.
  const numberMatch = value.match(/^#?([1-9]\d*)$/);
  if (numberMatch) {
    return { number: parseInt(numberMatch[1], 10) };
  }

  throw new Error(
    `Invalid issue reference '${value}'. Use a number (123), owner/repo#123, or https://github.com/owner/repo/issues/123.`,
  );
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: auth.js [-R owner/repo]

Verifies authentication and repository detection for GitHub issue scripts.

Options:
  -R, --repo <owner/repo>      Explicit target repository
  -h, --help                   Show this help message

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * Parses auth.js command-line arguments. Accepts `-R`, `--repo <value>`, and `--repo=<value>`.
 * @param {Array<string>} argv
 * @returns {{repo?: string, help: boolean}}
 */
export function parseAuthArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string', short: 'R' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  return { repo: values.repo, help: values.help };
}

async function main() {
  let options;
  try {
    options = parseAuthArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ ${err.message}`);
    printHelp();
    process.exit(1);
  }
  if (options.help) {
    printHelp();
    process.exit(0);
  }

  try {
    const { owner, repo } = await getRepoDetails(options.repo);
    const token = await getAuthToken();
    console.log(`Repository: ${owner}/${repo}`);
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
