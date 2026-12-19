#!/usr/bin/env node
import { assertPrUrlRepo, getCurrentPRNumber, getOctokit, getRepoDetails, isOptionLike, parsePrUrl } from './auth.js';
import { isMainModule } from './is-main-module.js';
import { withRetry } from './lib/with-retry.js';

/** Pages of 100 pull requests the branch-name fallback in findPR reads at most. */
export const FIND_PR_FALLBACK_MAX_PAGES = 10;

/**
 * Fetches pull request details via Octokit.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string|number} [params.target] - PR number or branch name
 * @returns {Promise<object>} PR data
 */
export async function findPR({ octokit, owner, repo, target }) {
  let pullNumber;
  const trimmedTarget = target !== undefined && target !== null ? String(target).trim() : '';

  if (trimmedTarget && trimmedTarget !== 'current' && trimmedTarget !== 'HEAD') {
    if (/^#?\d+$/.test(trimmedTarget)) {
      pullNumber = parseInt(trimmedTarget.replace(/^#/, ''), 10);
      if (pullNumber < 1) {
        throw new Error(`Invalid PR number '${trimmedTarget}'. The PR number must be a positive integer.`);
      }
    } else if (/^https?:\/\//i.test(trimmedTarget)) {
      // Anchored match that also checks the URL's owner/repo against the target repository
      pullNumber = assertPrUrlRepo(trimmedTarget, owner, repo);
    } else if (isOptionLike(trimmedTarget)) {
      throw new Error(`Invalid PR target '${trimmedTarget}'. Expected a PR number, PR URL, or branch name.`);
    } else {
      const headSpec = trimmedTarget.includes(':') ? trimmedTarget : `${owner}:${trimmedTarget}`;
      // Search by head branch, prioritizing open PRs over closed ones
      const { data: pulls } = await octokit.rest.pulls.list({
        owner,
        repo,
        head: headSpec,
        state: 'all',
        per_page: 10,
      });
      const match = (pulls || []).find((p) => p.state === 'open') || (pulls || [])[0];
      if (match) {
        pullNumber = match.number;
      } else if (trimmedTarget.includes(':')) {
        // An explicit owner:branch already named the fork; head.ref holds only the branch, so
        // the scan below could match another fork's branch of the same name
        throw new Error(`No pull request found for branch '${target}' in ${owner}/${repo}.`);
      } else {
        // Fallback: scan the most recent PRs (newest first) for a matching head.ref, which also
        // finds fork branches. The scan stops at an open match or after
        // FIND_PR_FALLBACK_MAX_PAGES pages, so a large repository is not read in full.
        let pages = 0;
        // Only a full last page means older pull requests were left unread
        let capped = false;
        const allPulls = octokit.paginate
          ? await octokit.paginate(
              octokit.rest.pulls.list,
              { owner, repo, state: 'all', per_page: 100 },
              (response, done) => {
                pages++;
                const data = response.data || [];
                capped = pages >= FIND_PR_FALLBACK_MAX_PAGES && data.length >= 100;
                if (
                  pages >= FIND_PR_FALLBACK_MAX_PAGES ||
                  data.some((p) => p.state === 'open' && p.head?.ref === trimmedTarget)
                ) {
                  done();
                }
                return data;
              },
            )
          : (
              await octokit.rest.pulls.list({
                owner,
                repo,
                state: 'all',
                per_page: 100,
              })
            ).data || [];

        const refMatch =
          allPulls.find((p) => p.state === 'open' && p.head?.ref === trimmedTarget) ||
          allPulls.find((p) => p.head?.ref === trimmedTarget);
        if (refMatch) {
          pullNumber = refMatch.number;
        } else if (capped) {
          throw new Error(
            `No pull request found for branch '${target}' among the ${FIND_PR_FALLBACK_MAX_PAGES * 100} most recent pull requests in ${owner}/${repo}. For a branch in a fork, pass '<fork-owner>:${trimmedTarget}'; for an older PR, pass its number.`,
          );
        } else {
          throw new Error(`No pull request found for branch '${target}' in ${owner}/${repo}.`);
        }
      }
    }
  } else {
    pullNumber = await getCurrentPRNumber(octokit, { owner, repo });
    if (!pullNumber) {
      throw new Error(
        'No pull request target specified and no single open PR found for the current branch; pass a PR number, URL, or branch.',
      );
    }
  }

  const { data: pr } = await octokit.rest.pulls.get({
    owner,
    repo,
    pull_number: pullNumber,
  });

  return pr;
}

/**
 * Lists the files a pull request changes. Transient failures are retried with backoff.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.pullNumber
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<Array<{filename: string, status: string, additions: number, deletions: number,
 *   previous_filename?: string}>>}
 */
export async function listPRFiles({ octokit, owner, repo, pullNumber, retry }) {
  const params = { owner, repo, pull_number: pullNumber, per_page: 100 };
  const files = await withRetry(
    async () =>
      octokit.paginate
        ? await octokit.paginate(octokit.rest.pulls.listFiles, params)
        : (await octokit.rest.pulls.listFiles(params)).data || [],
    retry,
  );
  return files.map((f) => ({
    filename: f.filename,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    ...(f.previous_filename ? { previous_filename: f.previous_filename } : {}),
  }));
}

/**
 * Reduces a pull request API object to the fields worth showing.
 * @param {object} pr
 * @returns {object}
 */
export function summarizePR(pr) {
  return {
    number: pr.number,
    title: pr.title,
    // Same meaning as gh's `state` (OPEN, CLOSED, or MERGED); draft status is the separate `isDraft`.
    state: pr.merged ? 'MERGED' : String(pr.state || '').toUpperCase(),
    isDraft: Boolean(pr.draft),
    author: pr.user?.login,
    head: pr.head?.label || pr.head?.ref,
    headRef: pr.head?.ref,
    headSha: pr.head?.sha,
    base: pr.base?.ref,
    url: pr.html_url,
    labels: (pr.labels || []).map((l) => (typeof l === 'string' ? l : l.name)),
    assignees: (pr.assignees || []).map((a) => a.login),
    requestedReviewers: [
      ...(pr.requested_reviewers || []).map((r) => r.login),
      ...(pr.requested_teams || []).map((t) => `team:${t.slug}`),
    ],
    milestone: pr.milestone?.title || null,
    mergeable: pr.mergeable ?? null,
    mergeableState: pr.mergeable_state || null,
    commits: pr.commits,
    changedFiles: pr.changed_files,
    additions: pr.additions,
    deletions: pr.deletions,
    comments: (pr.comments || 0) + (pr.review_comments || 0),
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at || null,
    mergedBy: pr.merged_by?.login || null,
    mergeCommitSha: pr.merged ? pr.merge_commit_sha || null : null,
    body: pr.body || '',
  };
}

/**
 * Formats a pull request for reading, like `gh pr view`.
 * @param {object} pr Pull request API object.
 * @param {{files?: Array<object>}} [extra]
 * @returns {string}
 */
export function formatPR(pr, { files } = {}) {
  const s = summarizePR(pr);
  const lines = [`=== Pull Request #${s.number}: ${s.title} ===`];
  lines.push(`State:     ${s.state}${s.isDraft ? ' (draft)' : ''}${s.mergedAt ? ` (${s.mergedAt})` : ''}`);
  if (s.state === 'MERGED' && (s.mergedBy || s.mergeCommitSha)) {
    const by = s.mergedBy ? `by ${s.mergedBy}` : '';
    const commit = s.mergeCommitSha ? `merge commit ${s.mergeCommitSha}` : '';
    lines.push(`Merged:    ${[by, commit].filter(Boolean).join(', ')}`);
  }
  lines.push(`Author:    ${s.author}`);
  // Show the plain branch name (usable with the git scripts) and name a fork owner separately
  const headOwner = s.head && s.head.includes(':') ? s.head.split(':')[0] : '';
  const baseOwner = pr.base?.repo?.owner?.login || (pr.base?.label || '').split(':')[0] || '';
  const fromFork = headOwner && headOwner.toLowerCase() !== baseOwner.toLowerCase() ? ` (from ${headOwner})` : '';
  lines.push(`Branch:    ${s.headRef || s.head} -> ${s.base}${fromFork}`);
  lines.push(`URL:       ${s.url}`);
  if (s.labels.length > 0) {
    lines.push(`Labels:    ${s.labels.join(', ')}`);
  }
  if (s.assignees.length > 0) {
    lines.push(`Assignees: ${s.assignees.join(', ')}`);
  }
  if (s.requestedReviewers.length > 0) {
    lines.push(`Reviewers: ${s.requestedReviewers.join(', ')} (requested)`);
  }
  if (s.milestone) {
    lines.push(`Milestone: ${s.milestone}`);
  }
  if (s.state === 'OPEN') {
    const mergeable = s.mergeable === null ? 'unknown (GitHub is still computing it)' : s.mergeable ? 'yes' : 'no';
    lines.push(`Mergeable: ${mergeable}${s.mergeableState ? ` [${s.mergeableState}]` : ''}`);
  }
  if (s.changedFiles !== undefined) {
    lines.push(`Changes:   ${s.commits} commit(s), ${s.changedFiles} file(s), +${s.additions} -${s.deletions}`);
  }
  lines.push(`Comments:  ${s.comments} (read them with read_comments.js ${s.number})`);
  lines.push(`Updated:   ${s.updatedAt}`);
  if (files) {
    lines.push('', `--- Files (${files.length}) ---`);
    for (const f of files) {
      const name = f.previous_filename ? `${f.previous_filename} -> ${f.filename}` : f.filename;
      lines.push(`${f.status.padEnd(9)} +${f.additions} -${f.deletions}  ${name}`);
    }
  }
  lines.push('', '--- Description ---', s.body || '(No description provided)');
  return lines.join('\n');
}

/**
 * Parses an `owner/repo` value for `-R/--repo` (a trailing `.git` is ignored).
 * @param {string} value
 * @returns {{owner: string, repo: string}}
 * @throws {Error} When the value is not in 'owner/repo' format
 */
export function parseRepoOption(value) {
  const match = String(value ?? '')
    .trim()
    .replace(/\.git$/, '')
    .match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!match) {
    throw new Error(`Invalid --repo '${value}' (expected 'owner/repo')`);
  }
  return { owner: match[1], repo: match[2] };
}

/**
 * Parses CLI arguments for find_pr.js and view_pr.js. The repo key is only
 * present when -R/--repo is given.
 * @param {Array<string>} [args]
 * @returns {{help: boolean, json: boolean, files: boolean, target?: string, repo?: string}}
 */
export function parseFindArgs(args = []) {
  const options = { help: false, json: false, files: false };
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      return { ...options, help: true };
    }
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--files') {
      options.files = true;
    } else if (arg === '-R' || arg === '--repo') {
      const value = args[i + 1];
      if (value === undefined || value === '' || isOptionLike(value)) {
        throw new Error(`Missing value for ${arg}`);
      }
      parseRepoOption(value);
      options.repo = value;
      i++;
    } else if (arg.startsWith('-R=') || arg.startsWith('--repo=')) {
      const value = arg.slice(arg.indexOf('=') + 1);
      if (value === '') {
        throw new Error(`Missing value for ${arg.slice(0, arg.indexOf('='))}`);
      }
      parseRepoOption(value);
      options.repo = value;
    } else if (isOptionLike(arg)) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length > 1) {
    throw new Error(`Unexpected argument: ${positionals[1]}`);
  }
  if (positionals.length === 1) {
    options.target = positionals[0];
  }
  return options;
}

/**
 * Resolves the target repository: -R/--repo first, then the repository of a
 * PR URL target, then the workspace detection (GH_REPO, remotes, Go path).
 * A -R/--repo that names a different repository than a PR URL target is an error.
 * @param {{repo?: string, target?: string}} options
 * @param {() => Promise<{owner: string, repo: string}>} detect
 * @returns {Promise<{owner: string, repo: string}>}
 */
export async function resolveFindRepo(options, detect) {
  const fromUrl = parsePrUrl(options.target);
  if (options.repo) {
    const chosen = parseRepoOption(options.repo);
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    // The generic URL check would suggest GH_REPO, which -R overrides anyway
    if (fromUrl && !(same(fromUrl.owner, chosen.owner) && same(fromUrl.repo, chosen.repo))) {
      throw new Error(
        `--repo ${chosen.owner}/${chosen.repo} conflicts with the PR URL's repository ${fromUrl.owner}/${fromUrl.repo}. Drop --repo or pass a matching URL.`,
      );
    }
    return chosen;
  }
  if (fromUrl) {
    return { owner: fromUrl.owner, repo: fromUrl.repo };
  }
  return detect();
}

/**
 * Prints help and usage information.
 * @param {(text: string) => void} [log] Output function (runCli passes its injected log).
 */
export function printHelp(log = console.log) {
  log(`Usage: find_pr.js [pr_number_or_branch] [-R owner/repo] [--files] [--json]
       view_pr.js [pr_number_or_branch] [-R owner/repo] [--files] [--json]

Shows a pull request: title, state, author, branches, labels, reviewers, mergeability,
change counts, merge details, and description. Use it instead of 'gh pr view' (including
'gh pr view <n> --json ...'). view_pr.js is the same command.

Arguments:
  pr_number_or_branch          PR number, PR URL, or branch name (default: current branch);
                               a PR URL also selects its repository

Options:
  -R, --repo <owner/repo>      Target repository (overrides GH_REPO and git remote detection);
                               needs an explicit PR number, URL, or branch
      --files                  Also list the changed files with per-file additions and deletions
      --json                   Output the PR summary (and files with --files) as JSON: number, title,
                               state, author, head/base, url, labels, reviewers, mergeable,
                               createdAt, updatedAt, mergedAt, mergedBy, mergeCommitSha, body, ...
  -h, --help                   Show this help message

Examples:
  node view_pr.js 2725 --json
  node view_pr.js 2725 -R rancher/terraform-provider-rancher2
  node view_pr.js https://github.com/rancher/terraform-provider-rancher2/pull/2725 --files

Related:
  read_comments.js <pr>        Conversation and review threads ('gh pr view --comments')
  github-ci skill              GitHub Actions runs and logs for the branch (list_runs.js, view_run.js)

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * Runs the find_pr.js / view_pr.js command line.
 * @param {Array<string>} args
 * @param {object} [deps] Injected for tests.
 * @returns {Promise<{exitCode: number}>}
 */
export async function runCli(args, deps = {}) {
  const {
    getRepoDetails: getRepo = getRepoDetails,
    getOctokit: getClient = getOctokit,
    log = console.log,
    error = console.error,
  } = deps;
  let options;
  try {
    options = parseFindArgs(args);
  } catch (err) {
    error(`❌ Error: ${err.message}`);
    return { exitCode: 1 };
  }
  if (options.help) {
    printHelp(log);
    return { exitCode: 0 };
  }

  const target = options.target === undefined ? '' : String(options.target).trim();
  if (options.repo && (!target || target === 'current' || target === 'HEAD')) {
    error(
      '❌ Error: The current branch does not apply to another repository. Pass a PR number, URL, or branch with -R/--repo.',
    );
    return { exitCode: 1 };
  }

  try {
    const { owner, repo } = await resolveFindRepo(options, getRepo);
    const octokit = await getClient();
    const pr = await findPR({ octokit, owner, repo, target: options.target });
    const files = options.files ? await listPRFiles({ octokit, owner, repo, pullNumber: pr.number }) : undefined;
    if (options.json) {
      log(JSON.stringify({ ...summarizePR(pr), ...(files ? { files } : {}) }, null, 2));
    } else {
      log(formatPR(pr, { files }));
    }
    return { exitCode: 0 };
  } catch (err) {
    error(`❌ Error: ${err.message}`);
    return { exitCode: 1 };
  }
}

async function main() {
  const { exitCode } = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
