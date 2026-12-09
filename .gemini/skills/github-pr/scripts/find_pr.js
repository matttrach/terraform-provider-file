#!/usr/bin/env node
import { assertPrUrlRepo, getCurrentPRNumber, getOctokit, getRepoDetails, isOptionLike } from './auth.js';
import { isMainModule } from './is-main-module.js';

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
      } else {
        // Fallback: search open/all PRs for matching head.ref across forks
        const allPulls = octokit.paginate
          ? await octokit.paginate(octokit.rest.pulls.list, {
              owner,
              repo,
              state: 'all',
              per_page: 100,
            })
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
        } else {
          throw new Error(`No pull request found for branch '${target}' in ${owner}/${repo}.`);
        }
      }
    }
  } else {
    pullNumber = await getCurrentPRNumber(octokit, { owner, repo });
    if (!pullNumber) {
      throw new Error('No pull request target specified and no PR found for current branch.');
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
 * Lists the files a pull request changes.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.pullNumber
 * @returns {Promise<Array<{filename: string, status: string, additions: number, deletions: number,
 *   previous_filename?: string}>>}
 */
export async function listPRFiles({ octokit, owner, repo, pullNumber }) {
  const params = { owner, repo, pull_number: pullNumber, per_page: 100 };
  const files = octokit.paginate
    ? await octokit.paginate(octokit.rest.pulls.listFiles, params)
    : (await octokit.rest.pulls.listFiles(params)).data || [];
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
    state: pr.merged ? 'MERGED' : pr.draft ? 'DRAFT' : String(pr.state || '').toUpperCase(),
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
  lines.push(`State:     ${s.state}${s.mergedAt ? ` (${s.mergedAt})` : ''}`);
  lines.push(`Author:    ${s.author}`);
  lines.push(`Branch:    ${s.head} -> ${s.base}`);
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
  if (s.state === 'OPEN' || s.state === 'DRAFT') {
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
 * Parses CLI arguments for find_pr.js and view_pr.js.
 * @param {Array<string>} [args]
 * @returns {{help: boolean, json: boolean, files: boolean, target?: string}}
 */
export function parseFindArgs(args = []) {
  const options = { help: false, json: false, files: false };
  const positionals = [];
  for (const arg of args) {
    if (arg === '-h' || arg === '--help') {
      return { ...options, help: true };
    }
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--files') {
      options.files = true;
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
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: find_pr.js [pr_number_or_branch] [--files] [--json]
       view_pr.js [pr_number_or_branch] [--files] [--json]

Shows a pull request: title, state, author, branches, labels, reviewers, mergeability,
change counts, and description. Use it instead of 'gh pr view'. view_pr.js is the same command.

Arguments:
  pr_number_or_branch          PR number, PR URL, or branch name (default: current branch)

Options:
      --files                  Also list the changed files with per-file additions and deletions
      --json                   Output the PR summary (and files with --files) as JSON
  -h, --help                   Show this help message

Related:
  read_comments.js <pr>        Conversation and review threads ('gh pr view --comments')
  github-ci skill              Check runs and logs ('gh pr checks')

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
    printHelp();
    return { exitCode: 0 };
  }

  try {
    const { owner, repo } = await getRepo();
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

if (isMainModule(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then(({ exitCode }) => {
      process.exitCode = exitCode;
    })
    .catch((err) => {
      console.error(`❌ ${err?.message || err}`);
      process.exitCode = 1;
    });
}
