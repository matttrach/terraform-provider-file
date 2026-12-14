#!/usr/bin/env node
import { getCurrentBranch, getOctokit, getRepoDetails, parseRepoSpec } from './auth.js';
import {
  RUN_LIFECYCLE_STATUSES,
  isMainModule,
  listRunsPage,
  requireEqualsValue,
  requireOptionValue,
  requirePositiveInt,
  requireRunStatus,
  resolveWorkflow,
  summarizeRun,
  viewRunHint,
} from './utils.js';

/**
 * Finds failed workflow runs.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string} [params.branch]
 * @param {number} [params.limit=10]
 * @param {string} [params.status] - A lifecycle status or conclusion; unknown values throw
 * @param {string|number} [params.workflow] - Workflow name, file name, or ID to scope the search to
 * @returns {Promise<Array>} Failed runs
 */
export async function findFailedRuns({ octokit, owner, repo, branch, limit = 10, status, workflow }) {
  if (status) {
    requireRunStatus(status);
  }
  const workflowId = workflow ? await resolveWorkflow({ octokit, owner, repo, workflow }) : undefined;
  const failedRuns = [];
  const perPage = Math.min(Math.max(limit, 30), 100);
  let page = 1;

  const apiStatus = status && RUN_LIFECYCLE_STATUSES.has(status) ? status : 'completed';

  while (failedRuns.length < limit && page <= 15) {
    const req = {
      owner,
      repo,
      status: apiStatus,
      per_page: perPage,
      page,
    };
    if (branch) {
      req.branch = branch;
    }

    const runs = await listRunsPage({ octokit, workflowId, ...req });
    if (runs.length === 0) {
      break;
    }

    for (const run of runs) {
      const isMatch = status
        ? run.conclusion === status || run.status === status
        : run.conclusion === 'failure' || run.conclusion === 'timed_out' || run.conclusion === 'startup_failure';
      if (isMatch) {
        failedRuns.push(run);
        if (failedRuns.length >= limit) {
          break;
        }
      }
    }

    if (runs.length < perPage) {
      break;
    }
    page++;
  }

  return failedRuns;
}

/**
 * Parses command-line arguments for workflow run queries.
 * Supports:
 * - [limit] (e.g. 20)
 * - [-n, limit] or [--limit, limit]
 * - [-n=limit] or [--limit=limit]
 * - [-b, branch] or [--branch, branch]
 * - [-b=branch] or [--branch=branch]
 * - [-s, status] or [--status, status]
 * - [-s=status] or [--status=status]
 * - [branch] (e.g. 'main', 'all', 'current')
 * - [branch, limit]
 * - [branch, -n, limit]
 * - [-w, workflow] or [--workflow, workflow] or [--workflow=workflow]
 * - [-R, owner/repo] or [--repo, owner/repo] or [--repo=owner/repo]
 * - [--json]
 * Limits must be positive integers, options require a value, the status must be
 * a known lifecycle status or conclusion, and unknown flags or extra positional
 * arguments are rejected. When a workflow is given without an explicit branch
 * (`-b` or positional), the branch defaults to 'all', like `gh run list --workflow`.
 * The workflow, repo, and json keys are only present when set.
 * @param {Array<string>} [args]
 * @returns {{branchTarget: string, limit: number, status?: string, workflow?: string, repo?: string,
 *   json?: boolean}}
 */
export function parseRunArgs(args = []) {
  let limit = 10;
  let branchTarget = 'current';
  let branchSet = false;
  let branchExplicit = false;
  let limitSet = false;
  let status = undefined;
  let workflow;
  let repo;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-n' || arg === '--limit') {
      limit = requirePositiveInt(arg, requireOptionValue(args, i++));
    } else if (arg.startsWith('-n=') || arg.startsWith('--limit=')) {
      const eq = arg.indexOf('=');
      limit = requirePositiveInt(arg.slice(0, eq), arg.slice(eq + 1));
    } else if (arg === '-b' || arg === '--branch') {
      branchTarget = requireOptionValue(args, i++);
      branchExplicit = true;
    } else if (arg.startsWith('-b=') || arg.startsWith('--branch=')) {
      branchTarget = requireEqualsValue(arg);
      branchExplicit = true;
    } else if (arg === '-s' || arg === '--status') {
      status = requireRunStatus(requireOptionValue(args, i++));
    } else if (arg.startsWith('-s=') || arg.startsWith('--status=')) {
      status = requireRunStatus(arg.slice(arg.indexOf('=') + 1));
    } else if (arg === '-w' || arg === '--workflow') {
      workflow = requireOptionValue(args, i++);
    } else if (arg.startsWith('-w=') || arg.startsWith('--workflow=')) {
      workflow = requireEqualsValue(arg);
    } else if (arg === '-R' || arg === '--repo') {
      repo = requireOptionValue(args, i++);
    } else if (arg.startsWith('-R=') || arg.startsWith('--repo=')) {
      repo = requireEqualsValue(arg);
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (/^\d+$/.test(arg)) {
      if (limitSet) {
        throw new Error(`Unexpected argument: ${arg}`);
      }
      limit = requirePositiveInt('limit', arg);
      limitSet = true;
    } else {
      if (branchSet) {
        throw new Error(`Unexpected argument: ${arg}`);
      }
      branchTarget = arg;
      branchSet = true;
      branchExplicit = true;
    }
  }

  if (repo !== undefined && !parseRepoSpec(repo)) {
    throw new Error(`Invalid --repo '${repo}' (expected 'owner/repo')`);
  }

  // Another repository has no relationship to the local branch, so list all of its branches
  if ((workflow || repo) && !branchExplicit) {
    branchTarget = 'all';
  }
  const parsed = { branchTarget, limit, status };
  if (workflow) {
    parsed.workflow = workflow;
  }
  if (repo) {
    parsed.repo = repo;
  }
  if (json) {
    parsed.json = true;
  }
  return parsed;
}

/**
 * Resolves a parsed branch target ('all', 'current', or a name) to the API branch filter.
 * @param {string} branchTarget
 * @returns {Promise<string|undefined>} The branch, or undefined for all branches
 */
export async function resolveBranchTarget(branchTarget) {
  if (branchTarget === 'all') {
    return undefined;
  }
  if (branchTarget === 'current') {
    return (await getCurrentBranch()) || undefined;
  }
  return branchTarget;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: find_failed_runs.js [branch] [limit]
   or: find_failed_runs.js [-b branch] [-n limit] [-s status] [-w workflow] [-R owner/repo] [--json]

Arguments:
  branch                       Target branch (e.g. 'main', 'all', 'current') (default: 'current',
                               or 'all' when --workflow or --repo is given)
  limit                        Maximum number of runs to list (default: 10)

Options:
  -b, --branch <name>          Filter workflow runs by branch
  -n, --limit <num>            Maximum number of runs to list (default: 10)
  -s, --status <status>        Filter by run status or conclusion (e.g. 'completed', 'in_progress', 'failure');
                               unknown values are rejected
  -w, --workflow <workflow>    Only runs of this workflow: its name (e.g. "Release Branch Merge",
                               case-insensitive), file name (e.g. release.yml), or numeric ID
  -R, --repo <owner/repo>      Target repository (overrides GH_REPO and git remote detection)
      --json                   Output the runs as JSON
  -h, --help                   Show this help message

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  let parsedArgs;
  try {
    parsedArgs = parseRunArgs(args);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
  const { branchTarget, limit, status, workflow, repo: repoOverride, json } = parsedArgs;

  const branch = await resolveBranchTarget(branchTarget);
  const { owner, repo } = await getRepoDetails(repoOverride);
  const octokit = await getOctokit();

  try {
    const runs = await findFailedRuns({ octokit, owner, repo, branch, limit, status, workflow });
    if (json) {
      console.log(JSON.stringify(runs.map(summarizeRun), null, 2));
      return;
    }
    const statusNote = status ? `, Status: ${status}` : '';
    const workflowNote = workflow ? `, Workflow: ${workflow}` : '';
    console.log(
      `=== Failed Workflow Runs for ${owner}/${repo} (Branch: ${branch || 'all'}${statusNote}${workflowNote}) ===\n`,
    );
    if (runs.length === 0) {
      console.log('No failed workflow runs found.');
      return;
    }

    for (const r of runs) {
      console.log(`X [${r.id}] ${r.name} (${r.head_branch})`);
      console.log(`   Conclusion: ${r.conclusion} | Event: ${r.event} | Triggered: ${r.created_at}`);
      console.log(`   URL: ${r.html_url}`);
    }
    console.log(viewRunHint(owner, repo, '--failed --log, or --grep <pattern> -C 3'));
  } catch (err) {
    console.error(`❌ Error finding failed workflow runs: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
