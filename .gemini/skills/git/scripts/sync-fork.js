import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assertPlainBranchName } from './push.js';
import { withRetry } from './lib/with-retry.js';

export const sys = {
  execFileAsync: promisify(execFile),
};

/** Longest a single gh api call may run before it is stopped. */
export const GH_TIMEOUT_MS = 60_000;

const GITHUB_URL =
  /^(git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

/**
 * Parses a GitHub remote URL (scp-like SSH, ssh:// or https://).
 * @param {string} url
 * @returns {{prefix: string, owner: string, repo: string}|null} null for anything that is not a GitHub repository URL
 */
export function parseGitHubUrl(url) {
  const match = `${url ?? ''}`.trim().match(GITHUB_URL);
  return match ? { prefix: match[1], owner: match[2], repo: match[3] } : null;
}

/**
 * Turns a failed `gh api` call into an error with the HTTP status on `status`, so withRetry
 * classifies it by status (408, 429 and 5xx retry; 404, 409 and 422 fail fast).
 * @param {any} err The execFile rejection.
 * @param {Array<string>} args The gh api arguments.
 * @returns {Error & {status?: number, code?: string}}
 */
export function ghError(err, args) {
  const endpoint = args.find((a) => a.startsWith('repos/')) ?? args.join(' ');
  if (err?.code === 'ENOENT') {
    return Object.assign(new Error('The GitHub CLI (gh) is not installed.', { cause: err }), { code: 'GH_MISSING' });
  }
  if (err?.killed) {
    return new Error(`gh api ${endpoint} timed out after ${GH_TIMEOUT_MS / 1000}s.`, { cause: err });
  }
  const stderr = `${err?.stderr ?? ''}`.trim();
  const error = new Error(`gh api ${endpoint} failed: ${stderr || err?.message || err}`, { cause: err });
  const status = stderr.match(/\(HTTP (\d{3})\)/);
  if (status) {
    error.status = Number(status[1]);
  }
  if (/gh auth login|not logged in/i.test(stderr)) {
    error.code = 'GH_AUTH';
  }
  return error;
}

/**
 * Runs `gh api` and parses its JSON output. Retryable failures are retried with backoff.
 * @param {Array<string>} args Arguments after `gh api`.
 * @param {{exec?: Function, retry?: object}} [options] `retry` is passed to withRetry (test seam).
 * @returns {Promise<any>}
 */
export async function ghApi(args, { exec = sys.execFileAsync, retry = {} } = {}) {
  const { stdout } = await withRetry(async () => {
    try {
      return await exec('gh', ['api', ...args], { maxBuffer: 16 * 1024 * 1024, timeout: GH_TIMEOUT_MS });
    } catch (err) {
      throw ghError(err, args);
    }
  }, retry);
  return `${stdout ?? ''}`.trim() ? JSON.parse(stdout) : null;
}

/**
 * Fast-forwards a branch of the origin fork on GitHub to match the same branch of its parent.
 * It never merges or force-pushes: when the fork's branch has commits the parent does not, it
 * throws an error with `code: 'DIVERGED'` and changes nothing.
 * @param {object} params
 * @param {{owner: string, repo: string}} params.origin The origin repository.
 * @param {string} [params.branch] Branch to sync (default: the parent's default branch).
 * @param {Function} [params.exec]
 * @param {object} [params.retry]
 * @returns {Promise<object>} `status` is 'not-fork', 'missing-branch' (the fork or the parent lacks the
 *   branch), 'up-to-date' or 'synced'
 */
export async function syncForkRemote({ origin, branch, exec, retry } = {}) {
  const api = (args) => ghApi(args, { exec, retry });
  const info = await api([`repos/${origin.owner}/${origin.repo}`]);
  if (!info?.fork || !info.parent) {
    return { status: 'not-fork', fork: `${origin.owner}/${origin.repo}` };
  }
  const fork = { owner: info.owner.login, repo: info.name };
  const upstream = { owner: info.parent.owner.login, repo: info.parent.name };
  const target = branch ?? info.parent.default_branch;
  assertPlainBranchName(target);
  const base = { status: '', fork, upstream, branch: target };
  const forkName = `${fork.owner}/${fork.repo}`;
  const upstreamName = `${upstream.owner}/${upstream.repo}`;
  // Branch names may contain URL-reserved characters such as '#' or '%'; '/' stays a separator
  const ref = target.split('/').map(encodeURIComponent).join('/');

  // ahead_by: commits on the fork's branch that upstream lacks; behind_by: the reverse.
  // A 404 means one side lacks the branch (e.g. a feature branch), so there is nothing to sync.
  const cmp = await api([`repos/${upstreamName}/compare/${ref}...${fork.owner}:${ref}`]).catch((err) => {
    if (err.status === 404) {
      return null;
    }
    throw err;
  });
  if (!cmp) {
    return { ...base, status: 'missing-branch' };
  }
  if (cmp.ahead_by > 0) {
    throw divergedError(forkName, upstreamName, target, cmp.ahead_by);
  }
  if (cmp.behind_by === 0) {
    return { ...base, status: 'up-to-date', behind: 0 };
  }
  // A ref update without force is fast-forward only on GitHub's side: when the fork's branch gained
  // commits after the compare, GitHub rejects it and changes nothing, so a merge can never happen.
  // Forks share their parent's objects, so the parent's commit is valid in the fork. Safe to retry:
  // pointing the branch at the commit it already has succeeds.
  const sha = cmp.base_commit.sha;
  await api(['-X', 'PATCH', `repos/${forkName}/git/refs/heads/${ref}`, '-f', `sha=${sha}`, '-F', 'force=false']).catch(
    (err) => {
      if (err.status === 422 && /not a fast[- ]forward/i.test(err.message)) {
        throw divergedError(forkName, upstreamName, target, 'new', { cause: err });
      }
      throw err;
    },
  );
  return { ...base, status: 'synced', behind: cmp.behind_by };
}

/**
 * The error for a fork branch that has commits its parent does not, so it cannot be fast-forwarded.
 * @param {string} forkName
 * @param {string} upstreamName
 * @param {string} branch
 * @param {number|string} count How many commits, or a word such as 'new'.
 * @param {ErrorOptions} [options]
 * @returns {Error & {code: string}}
 */
function divergedError(forkName, upstreamName, branch, count, options) {
  const error = new Error(
    `${forkName}:${branch} has ${count} commit(s) that ${upstreamName}:${branch} does not, so it cannot be ` +
      `fast-forwarded. The fork sync never merges or force-pushes. Move those commits to a feature branch and ` +
      `reset the fork's ${branch} yourself (or ask the user).`,
    options,
  );
  error.code = 'DIVERGED';
  return error;
}

/**
 * Reads origin's configured URL as written in the config (before insteadOf rewriting).
 * @param {import('simple-git').SimpleGit} git
 * @returns {Promise<string>} '' when origin is not configured
 */
export async function readOriginUrl(git) {
  // --default: exit 0 with an empty value instead of exit 1 when origin is not configured
  return `${await git.raw(['config', '--default', '', '--get', 'remote.origin.url'])}`.trim();
}

/**
 * The part of the sync that create-branch.js runs before branching from origin: it fast-forwards
 * the fork's branch on GitHub when origin is a GitHub fork. It never throws; problems are printed
 * as warnings and the caller continues from origin.
 * @param {object} params
 * @param {import('simple-git').SimpleGit} params.git
 * @param {string} params.branch
 * @param {Function} [params.exec]
 * @param {object} [params.retry]
 * @param {(msg: string) => void} [params.log]
 * @param {(msg: string) => void} [params.warn]
 * @returns {Promise<object>} the syncForkRemote result, or `{status: 'skipped'|'failed', ...}`
 */
export async function syncOriginFork({ git, branch, exec, retry, log = console.log, warn = console.warn }) {
  try {
    const origin = parseGitHubUrl(await readOriginUrl(git));
    if (!origin) {
      return { status: 'skipped', reason: 'not-github' };
    }
    const result = await syncForkRemote({ origin, branch, exec, retry });
    if (result.status === 'synced') {
      log(
        `Fast-forwarded fork ${result.fork.owner}/${result.fork.repo}:${branch} from upstream (${result.behind} commit(s)).`,
      );
    }
    return result;
  } catch (err) {
    if (err.code === 'GH_MISSING' || err.code === 'GH_AUTH') {
      warn(`⚠️  Could not check whether origin is a fork (${err.message}); syncing from origin only.`);
      return { status: 'skipped', reason: err.code };
    }
    warn(
      `⚠️  Could not sync the fork's '${branch}' from upstream: ${err.message}\n` +
        `   Continuing from origin/${branch}, which may be behind upstream.`,
    );
    return { status: 'failed', error: err };
  }
}
