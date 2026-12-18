#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';
import { FETCH_TIMEOUT_MS, nonInteractiveEnv } from './fetch.js';
import { assertPlainBranchName } from './push.js';
import { formatRebaseResult, startRebase } from './rebase.js';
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
 * Builds the URL of another repository in the same style (SSH or HTTPS) as a parsed remote URL.
 * @param {{prefix: string}} parsed
 * @param {string} owner
 * @param {string} repo
 * @returns {string}
 */
export function siblingUrl(parsed, owner, repo) {
  return `${parsed.prefix}${owner}/${repo}.git`;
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
 * @param {(repos: {fork: object, upstream: object}) => Promise<void>} [params.beforeUpdate] Runs once
 *   the parent is known, before anything changes; it throws to stop the sync.
 * @returns {Promise<object>} `status` is 'not-fork', 'missing-branch' (the fork or the parent lacks the
 *   branch), 'up-to-date' or 'synced'
 */
export async function syncForkRemote({ origin, branch, exec, retry, beforeUpdate } = {}) {
  const api = (args) => ghApi(args, { exec, retry });
  const info = await api([`repos/${origin.owner}/${origin.repo}`]);
  if (!info?.fork || !info.parent) {
    return { status: 'not-fork', fork: `${origin.owner}/${origin.repo}` };
  }
  const fork = { owner: info.owner.login, repo: info.name };
  const upstream = { owner: info.parent.owner.login, repo: info.parent.name };
  const target = branch ?? info.parent.default_branch;
  assertPlainBranchName(target);
  await beforeUpdate?.({ fork, upstream });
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

/**
 * Runs a git command in the repository without prompts or pagers.
 * @param {import('simple-git').SimpleGit} git
 * @param {Array<string>} args
 * @param {number} timeoutMs
 * @returns {Promise<string>} stdout
 */
async function runGit(git, args, timeoutMs) {
  const cwd = (await git.revparse(['--show-toplevel'])).trim();
  const { stdout } = await sys.execFileAsync('git', args, {
    cwd,
    env: await nonInteractiveEnv(git),
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: 'SIGTERM',
  });
  return stdout;
}

/**
 * Hides credentials in URLs (`https://user:token@host` becomes `https://***@host`). The plain
 * `git@` user of SSH URLs is kept.
 * @param {string} [text]
 * @returns {string}
 */
export function redact(text) {
  return `${text ?? ''}`.replace(/([a-z][a-z0-9+.-]*:\/\/)(?!git@)[^@/\s]+@/gi, '$1***@');
}

/**
 * Runs a network git command with retries. Credentials in URLs are removed from the error, whose
 * command line and stderr can echo the URL.
 * @returns {Promise<string>} stdout
 */
async function runRemoteGit(git, args, { timeoutMs, retry }) {
  try {
    return await withRetry(() => runGit(git, args, timeoutMs), retry);
  } catch (err) {
    err.message = redact(err.message);
    err.stderr = redact(err.stderr);
    err.cmd = redact(err.cmd);
    throw err;
  }
}

/**
 * Throws unless every URL is the expected GitHub repository. Used on the URLs git really uses,
 * after `url.<base>.insteadOf` rewriting, which can differ from the configured URL.
 * @param {Array<string>} urls
 * @param {{owner: string, repo: string}} expected
 * @param {string} what Starts the error, e.g. 'origin fetches from'.
 * @param {string} hint Ends the error: what to check.
 */
export function assertUrlsAre(urls, expected, what, hint) {
  const name = `${expected.owner}/${expected.repo}`;
  const wrong = urls.filter((url) => {
    const parsed = parseGitHubUrl(url);
    return !parsed || `${parsed.owner}/${parsed.repo}`.toLowerCase() !== name.toLowerCase();
  });
  if (wrong.length > 0) {
    throw new Error(`${what} ${wrong.map(redact).join(', ')}, not ${name}. ${hint}`);
  }
}

/**
 * Throws unless every URL that `git fetch origin` really uses is the origin repository on GitHub.
 * `git remote get-url --all` lists each origin URL after `url.<base>.insteadOf` rewriting, which
 * the check of the configured URL does not see.
 * @param {import('simple-git').SimpleGit} git
 * @param {{owner: string, repo: string}} origin
 */
async function assertFetchesFromOrigin(git, origin) {
  const urls = `${await git.raw(['remote', 'get-url', '--all', 'origin'])}`.split('\n').filter(Boolean);
  assertUrlsAre(urls, origin, 'origin fetches from', 'Check remote.origin.url and url.*.insteadOf.');
}

/**
 * Parses `git ls-remote --tags` output into a map of tag name to commit. For an annotated tag it
 * keeps the commit from the peeled `^{}` line, not the id of the tag object.
 * @param {string} output
 * @returns {Map<string, string>}
 */
export function parseLsRemoteTags(output) {
  const tags = new Map();
  const peeled = new Set();
  for (const line of `${output}`.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith('refs/tags/')) {
      continue;
    }
    const name = ref.slice('refs/tags/'.length);
    if (name.endsWith('^{}')) {
      tags.set(name.slice(0, -'^{}'.length), sha);
      peeled.add(name.slice(0, -'^{}'.length));
    } else if (!peeled.has(name)) {
      tags.set(name, sha);
    }
  }
  return tags;
}

/**
 * Throws unless every URL that `git push origin` really uses is the origin repository on GitHub, so
 * tags can only go to the fork. `git remote get-url --push --all` lists each `remote.origin.pushurl`
 * (or else the origin URL) after `url.<base>.insteadOf` and `pushInsteadOf` rewriting.
 * @param {import('simple-git').SimpleGit} git
 * @param {{owner: string, repo: string}} origin
 */
async function assertPushesToOrigin(git, origin) {
  const urls = `${await git.raw(['remote', 'get-url', '--push', '--all', 'origin'])}`.split('\n').filter(Boolean);
  assertUrlsAre(
    urls,
    origin,
    'origin pushes to',
    'Tags are only pushed to the fork. Check remote.origin.pushurl and url.*.insteadOf/pushInsteadOf.',
  );
}

/**
 * A private namespace, unique to this run, that the parent's tags are fetched into: local tags are
 * never touched, and another run in the same repository never deletes this run's refs.
 * @returns {string}
 */
function tempTagsNamespace() {
  return `refs/sync-fork/${process.pid}-${randomBytes(4).toString('hex')}/`;
}

/**
 * Deletes every ref under a temporary namespace.
 * @param {import('simple-git').SimpleGit} git
 * @param {string} namespace
 */
async function removeTempRefs(git, namespace) {
  const refs = `${await git.raw(['for-each-ref', '--format=%(refname)', namespace])}`.split('\n');
  for (const ref of refs.filter(Boolean)) {
    await git.raw(['update-ref', '-d', ref]);
  }
}

/**
 * Throws unless tags would be read from the parent and pushed only to the fork, after insteadOf
 * rewriting. Runs only local git commands, so syncFork calls it before it changes anything.
 * @returns {Promise<string>} the parent's URL, in the style of origin's
 */
export async function assertTagUrls({ git, origin, upstream, timeoutMs = FETCH_TIMEOUT_MS, retry }) {
  await assertPushesToOrigin(git, origin);
  const upstreamUrl = siblingUrl(origin, upstream.owner, upstream.repo);
  // git applies url.<base>.insteadOf to this URL too; --get-url prints the result without contacting it
  const effective = `${await runRemoteGit(git, ['ls-remote', '--get-url', upstreamUrl], { timeoutMs, retry })}`.trim();
  assertUrlsAre([effective], upstream, `${redact(upstreamUrl)} is rewritten to`, 'Check url.*.insteadOf.');
  return upstreamUrl;
}

/**
 * Copies the parent's tags that the fork lacks to the fork. Tags that exist on both with
 * different commits are reported, never overwritten. Local tags are never changed.
 * @returns {Promise<{pushed: Array<string>, conflicts: Array<string>}>}
 */
export async function syncTags({ git, origin, upstream, timeoutMs = FETCH_TIMEOUT_MS, retry }) {
  const upstreamUrl = await assertTagUrls({ git, origin, upstream, timeoutMs, retry });
  const opts = { timeoutMs, retry };
  // Without --refs: annotated tags also list their peeled commit, which is what gets compared
  const theirs = parseLsRemoteTags(await runRemoteGit(git, ['ls-remote', '--tags', upstreamUrl], opts));
  const ours = parseLsRemoteTags(await runRemoteGit(git, ['ls-remote', '--tags', 'origin'], opts));
  const missing = [...theirs.keys()].filter((t) => !ours.has(t)).sort();
  const conflicts = [...theirs.keys()].filter((t) => ours.has(t) && ours.get(t) !== theirs.get(t)).sort();
  if (missing.length > 0) {
    const namespace = tempTagsNamespace();
    try {
      // Forced into the private namespace: a local tag with the same name but another commit
      // cannot block the copy, and stays as it is
      const fetchSpecs = missing.map((t) => `+refs/tags/${t}:${namespace}tags/${t}`);
      await runRemoteGit(git, ['fetch', '--no-tags', upstreamUrl, ...fetchSpecs], opts);
      // Not forced: the fork lacks these tags, so nothing on it is overwritten
      const pushSpecs = missing.map((t) => `${namespace}tags/${t}:refs/tags/${t}`);
      await runRemoteGit(git, ['push', 'origin', ...pushSpecs], opts);
    } finally {
      await removeTempRefs(git, namespace);
    }
  }
  return { pushed: missing, conflicts };
}

/**
 * Updates the local copy of `branch` from `origin/<branch>`, fast-forward only.
 * @returns {Promise<'updated'|'unchanged'|'absent'>}
 */
async function fastForwardLocal(git, branch) {
  // for-each-ref prints nothing and succeeds when the ref does not exist. It also matches refs below
  // the pattern (refs/heads/a/b for refs/heads/a), so only the exact ref counts.
  const sha = async (ref) => {
    const lines = `${await git.raw(['for-each-ref', '--format=%(refname) %(objectname)', ref])}`.split('\n');
    const line = lines.find((l) => l.startsWith(`${ref} `));
    return line ? line.slice(ref.length + 1).trim() : '';
  };
  const local = await sha(`refs/heads/${branch}`);
  const remote = await sha(`refs/remotes/origin/${branch}`);
  if (!local) {
    return 'absent';
  }
  if (local === remote) {
    return 'unchanged';
  }
  const current = (await git.raw(['branch', '--show-current'])).trim();
  try {
    if (current === branch) {
      await git.raw(['merge', '--ff-only', `refs/remotes/origin/${branch}`]);
    } else {
      // A local fetch: no network, and git refuses anything but a fast-forward
      await git.raw(['fetch', '.', `refs/remotes/origin/${branch}:refs/heads/${branch}`]);
    }
  } catch (err) {
    throw new Error(
      `Local '${branch}' could not be fast-forwarded to origin/${branch} (it has local commits, or uncommitted ` +
        `changes are in the way): ${err.message}`,
      { cause: err },
    );
  }
  return 'updated';
}

/**
 * Syncs the origin fork with its parent repository: fast-forwards the fork's branch on GitHub,
 * fetches it, fast-forwards the local branch, and optionally copies tags and rebases the current
 * branch onto the result.
 * @param {object} [params]
 * @param {import('simple-git').SimpleGit} [params.git]
 * @param {string} [params.branch] Branch to sync (default: the parent's default branch).
 * @param {boolean} [params.tags] Copy the parent's missing tags to the fork.
 * @param {boolean} [params.rebase] Rebase the current branch onto origin/<branch> afterwards.
 * @param {boolean} [params.gpgSign] Sign rebased commits (default true, like rebase.js).
 * @param {Function} [params.exec] gh runner (test seam).
 * @param {object} [params.retry] withRetry options (test seam).
 * @param {number} [params.timeoutMs]
 * @returns {Promise<object>}
 */
export async function syncFork({
  git = simpleGit(),
  branch,
  tags = false,
  rebase = false,
  gpgSign = true,
  exec,
  retry,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  if (branch !== undefined) {
    assertPlainBranchName(branch);
  }
  const originUrl = await readOriginUrl(git);
  if (!originUrl) {
    throw new Error("Remote 'origin' is not configured.");
  }
  const origin = parseGitHubUrl(originUrl);
  if (!origin) {
    throw new Error(
      `origin (${redact(originUrl)}) is not a GitHub repository URL; sync-fork.js only syncs GitHub forks.`,
    );
  }
  // The fetch below goes to whatever insteadOf rewrites origin's URL to; check before changing anything
  await assertFetchesFromOrigin(git, origin);
  // With --tags, the tag URLs are checked as soon as the parent is known, before the branch changes
  const beforeUpdate = tags ? ({ upstream }) => assertTagUrls({ git, origin, upstream, timeoutMs, retry }) : undefined;
  const remote = await syncForkRemote({ origin, branch, exec, retry, beforeUpdate });
  if (remote.status === 'not-fork') {
    return remote;
  }
  const target = remote.branch;
  if (remote.status === 'missing-branch') {
    throw new Error(
      `Branch '${target}' does not exist on both ${remote.fork.owner}/${remote.fork.repo} and ` +
        `${remote.upstream.owner}/${remote.upstream.repo}, so there is nothing to sync.`,
    );
  }
  // An explicit refspec: with a narrow remote.origin.fetch, 'fetch origin <branch>' leaves origin/<branch> stale.
  // --no-tags: auto-following would create the fork's tags locally; local tags are never changed
  await runRemoteGit(git, ['fetch', '--no-tags', 'origin', `+refs/heads/${target}:refs/remotes/origin/${target}`], {
    timeoutMs,
    retry,
  });
  const result = { ...remote, local: await fastForwardLocal(git, target) };
  if (tags) {
    result.tags = await syncTags({ git, origin, upstream: remote.upstream, timeoutMs, retry });
  }
  if (rebase) {
    const current = (await git.raw(['branch', '--show-current'])).trim();
    if (current && current !== target) {
      const cwd = (await git.revparse(['--show-toplevel'])).trim();
      result.rebase = await startRebase({ onto: `origin/${target}`, gpgSign, cwd });
    }
  }
  return result;
}

/**
 * Formats a syncFork result as text.
 * @param {object} result
 * @returns {string}
 */
export function formatSyncResult(result) {
  if (result.status === 'not-fork') {
    return `origin (${result.fork}) is not a fork; nothing to sync.`;
  }
  const fork = `${result.fork.owner}/${result.fork.repo}`;
  const upstream = `${result.upstream.owner}/${result.upstream.repo}`;
  const lines = [
    result.status === 'synced'
      ? `✅ Fast-forwarded ${fork}:${result.branch} to ${upstream}:${result.branch} (${result.behind} commit(s)).`
      : `✅ ${fork}:${result.branch} already matches ${upstream}:${result.branch}.`,
  ];
  const local = {
    updated: `Local '${result.branch}' fast-forwarded to origin/${result.branch}.`,
    unchanged: `Local '${result.branch}' was already up to date.`,
    absent: `There is no local '${result.branch}'; origin/${result.branch} is up to date.`,
  };
  lines.push(local[result.local]);
  if (result.tags) {
    lines.push(
      result.tags.pushed.length > 0
        ? `Copied ${result.tags.pushed.length} tag(s) to ${fork}: ${result.tags.pushed.join(', ')}.`
        : `${fork} already has every ${upstream} tag.`,
    );
    if (result.tags.conflicts.length > 0) {
      lines.push(`⚠️  Tags on both with different commits (left unchanged): ${result.tags.conflicts.join(', ')}.`);
    }
  }
  if (result.rebase) {
    lines.push(formatRebaseResult(result.rebase));
  }
  return lines.join('\n');
}

/**
 * Parses CLI arguments for sync-fork.js.
 * @param {Array<string>} [args]
 * @returns {{help: boolean, json: boolean, tags: boolean, rebase: boolean, gpgSign: boolean, branch?: string}}
 */
export function parseSyncForkArgs(args = []) {
  const options = { help: false, json: false, tags: false, rebase: false, gpgSign: true };
  const flags = { '-h': 'help', '--help': 'help', '--json': 'json', '--tags': 'tags', '--rebase': 'rebase' };
  for (const arg of args) {
    if (flags[arg]) {
      options[flags[arg]] = true;
    } else if (arg === '--no-gpg-sign') {
      options.gpgSign = false;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option '${arg}'. Run with --help for usage.`);
    } else if (options.branch === undefined) {
      assertPlainBranchName(arg);
      options.branch = arg;
    } else {
      throw new Error(`Unexpected argument '${arg}'.`);
    }
  }
  return options;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: sync-fork.js [branch] [--tags] [--rebase] [--no-gpg-sign] [--json]

Brings your fork (origin) up to date with the repository it was forked from, fast-forward only.
Replaces 'gh repo sync' and hand-made "add upstream, pull, force-push main" scripts.

  1. Asks GitHub for origin's parent repository (no upstream remote is needed).
  2. Fast-forwards origin's branch on GitHub to match the parent. If origin's branch has commits
     the parent does not, it stops and changes nothing: it never merges or force-pushes.
  3. Fetches origin and fast-forwards your local copy of the branch.

Arguments:
  branch            Branch to sync (default: the parent's default branch)

Options:
  --tags            Also copy the parent's tags that the fork lacks (never overwrites a tag)
  --rebase          Then rebase the current branch onto origin/<branch> (like rebase.js)
  --no-gpg-sign     With --rebase, do not sign the rewritten commits
  --json            Print the result as JSON
  -h, --help        Show this help message

Needs the GitHub CLI (gh), logged in. Remote calls retry transient errors with backoff.
`);
}

async function main() {
  let options;
  try {
    options = parseSyncForkArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
  if (options.help) {
    printHelp();
    process.exit(0);
  }
  try {
    const result = await syncFork(options);
    console.log(options.json ? JSON.stringify(result, null, 2) : formatSyncResult(result));
    if (result.rebase && result.rebase.status !== 'done') {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
