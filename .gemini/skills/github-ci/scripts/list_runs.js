#!/usr/bin/env node
import { getOctokit, getRepoDetails } from './auth.js';
import {
  isMainModule,
  listRunsPage,
  resolveWorkflow,
  RUN_API_CONCLUSIONS,
  RUN_LIFECYCLE_STATUSES,
  summarizeRun,
} from './utils.js';
import { parseRunArgs, resolveBranchTarget } from './find_failed_runs.js';

/**
 * Lists workflow runs from GitHub Actions.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string} [params.branch]
 * @param {number} [params.limit=10]
 * @param {string} [params.status]
 * @param {string|number} [params.workflow] - Workflow name, file name, or ID to scope the list to
 * @returns {Promise<Array>} List of workflow runs
 */
export async function listRuns({ octokit, owner, repo, branch, limit = 10, status, workflow }) {
  const workflowId = workflow ? await resolveWorkflow({ octokit, owner, repo, workflow }) : undefined;
  if (status && !RUN_LIFECYCLE_STATUSES.has(status) && !RUN_API_CONCLUSIONS.has(status)) {
    // The API rejects some conclusions (e.g. startup_failure) as a filter, so fetch completed runs
    // and match the conclusion client-side.
    return listRunsByConclusion({ octokit, owner, repo, branch, limit, conclusion: status, workflowId });
  }
  const req = {
    owner,
    repo,
    per_page: Math.min(limit, 100),
  };
  if (branch) {
    req.branch = branch;
  }
  if (status) {
    req.status = status;
  }

  return listRunsPage({ octokit, workflowId, ...req });
}

/**
 * Pages through completed runs (at most 15 pages) and keeps those with the given conclusion.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string} [params.branch]
 * @param {number} params.limit
 * @param {string} params.conclusion
 * @param {number|string} [params.workflowId]
 * @returns {Promise<Array>} Matching workflow runs
 */
async function listRunsByConclusion({ octokit, owner, repo, branch, limit, conclusion, workflowId }) {
  const matches = [];
  const perPage = 100;
  for (let page = 1; matches.length < limit && page <= 15; page++) {
    const req = { owner, repo, status: 'completed', per_page: perPage, page };
    if (branch) {
      req.branch = branch;
    }
    const runs = await listRunsPage({ octokit, workflowId, ...req });
    matches.push(...runs.filter((r) => r.conclusion === conclusion));
    if (runs.length < perPage) {
      break;
    }
  }
  return matches.slice(0, limit);
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: list_runs.js [branch] [limit]
   or: list_runs.js [-b branch] [-n limit] [-s status] [-w workflow] [-R owner/repo] [--json]

Lists recent workflow runs. Replaces 'gh run list'.

Arguments:
  branch                       Target branch (e.g. 'main', 'all', 'current') (default: 'current',
                               or 'all' when --workflow or --repo is given)
  limit                        Maximum number of runs to list (default: 10)

Options:
  -b, --branch <name>          Filter workflow runs by branch
  -n, --limit <num>            Maximum number of runs to list (default: 10)
  -s, --status <status>        Filter by run status or conclusion (e.g. 'completed', 'in_progress', 'failure');
                               unknown values are rejected; 'startup_failure' is matched client-side
  -w, --workflow <workflow>    Only runs of this workflow: its name (e.g. "Release Branch Merge",
                               case-insensitive), file name (e.g. release.yml), or numeric ID
  -R, --repo <owner/repo>      Target repository (overrides GH_REPO and git remote detection)
      --json                   Output the runs as JSON
  -h, --help                   Show this help message

Examples:
  node list_runs.js main -n 5
  node list_runs.js -w "Release Branch Merge" -n 3
  node list_runs.js -R rancher/terraform-provider-rancher2 -w release.yml -s failure --json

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
    const runs = await listRuns({ octokit, owner, repo, branch, limit, status, workflow });
    if (json) {
      console.log(JSON.stringify(runs.map(summarizeRun), null, 2));
      return;
    }
    const statusNote = status ? `, Status: ${status}` : '';
    const workflowNote = workflow ? `, Workflow: ${workflow}` : '';
    console.log(
      `=== Recent Workflow Runs for ${owner}/${repo} (Branch: ${branch || 'all'}${statusNote}${workflowNote}) ===\n`,
    );
    if (runs.length === 0) {
      console.log('No workflow runs found.');
      return;
    }

    for (const r of runs) {
      const state = (r.conclusion || r.status).toUpperCase();
      const symbol = state === 'SUCCESS' ? '✓' : state === 'FAILURE' ? 'X' : '•';
      console.log(`${symbol} [${r.id}] ${r.name} - ${state} (${r.head_branch})`);
      console.log(`   Event: ${r.event} | Triggered: ${r.created_at} | URL: ${r.html_url}`);
    }
    console.log(`\nDetails: node view_run.js <run_id>  (add --log, --failed, or --grep <pattern> -C 3)`);
  } catch (err) {
    console.error(`❌ Error listing workflow runs: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
