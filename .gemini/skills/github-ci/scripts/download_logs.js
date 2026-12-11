#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { getCurrentBranch, getOctokit, getRepoDetails, parseRepoSpec } from './auth.js';
import { findFailedRuns } from './find_failed_runs.js';
import {
  fetchJobLog,
  isFailedJob,
  isMainModule,
  parseRunId,
  requireEqualsValue,
  requireOptionValue,
  requirePositiveInt,
} from './utils.js';

/** Maximum length of the job-name part of a saved log file name (keeps names well under NAME_MAX). */
export const MAX_JOB_FILE_NAME_LENGTH = 100;

/**
 * Parent of the default download directories: the tmp directory of the .gemini directory that
 * holds this skill, which is the repository's gitignored .gemini/tmp for a repository install. The
 * system temp dir is not used because on macOS it lives under /var/folders, which the
 * BeforeTool hook denies, so the agent could not search or read the logs it downloaded.
 */
export const DEFAULT_LOG_ROOT = fileURLToPath(new URL('../../../tmp/', import.meta.url));

/**
 * Prefix for the default per-download directory of a run. A fresh directory is created with
 * fs.mkdtemp on every download, so stale logs never mix with new ones and a pre-created
 * directory or symlink cannot redirect the writes.
 * @param {number} runId
 * @returns {string}
 */
export function defaultOutputPrefix(runId) {
  return path.join(DEFAULT_LOG_ROOT, `ci-logs-${runId}-`);
}

/**
 * Downloads logs for a workflow run and saves them locally.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number|string} params.runId
 * @param {string} [params.outputDir] - Defaults to a new .gemini/tmp/ci-logs-<run_id>-XXXXXX directory
 * @param {boolean} [params.failedOnly=false]
 * @returns {Promise<{outputDir: string|null, jobsCount: number, skippedJobIds: Array<number>}>}
 *   `outputDir` is null when no log was saved and the temp directory this call created was removed.
 */
export async function downloadLogs({ octokit, owner, repo, runId: rawRunId, outputDir, failedOnly = false }) {
  const runId = parseRunId(rawRunId);
  if (runId === null) {
    throw new Error(`Invalid workflow run ID: '${rawRunId}'`);
  }
  let createdDir = null;
  if (outputDir) {
    await fs.mkdir(outputDir, { recursive: true });
  } else {
    await fs.mkdir(DEFAULT_LOG_ROOT, { recursive: true });
    outputDir = await fs.mkdtemp(defaultOutputPrefix(runId));
    createdDir = outputDir;
  }

  try {
    // List all jobs for the workflow run across all pages
    const jobs = octokit.paginate
      ? await octokit.paginate(octokit.rest.actions.listJobsForWorkflowRun, {
          owner,
          repo,
          run_id: runId,
          per_page: 100,
        })
      : (
          await octokit.rest.actions.listJobsForWorkflowRun({
            owner,
            repo,
            run_id: runId,
          })
        ).data.jobs || [];

    const targetJobs = failedOnly ? jobs.filter(isFailedJob) : jobs;

    let savedCount = 0;
    const skipped = [];

    for (const job of targetJobs) {
      // fetchJobLog returns null only when the log is not (yet) available; auth
      // and other errors propagate so a bad token is never reported as success.
      const logText = await fetchJobLog({ octokit, owner, repo, jobId: job.id });
      if (logText === null) {
        skipped.push(job.id);
        continue;
      }
      const filePath = path.join(outputDir, `job-${job.id}-${safeJobFileName(job)}.log`);
      await fs.writeFile(filePath, logText, 'utf8');
      savedCount++;
    }

    if (createdDir && savedCount === 0) {
      // Nothing was saved, so do not leave an empty temp directory behind
      // A cleanup failure must not turn "no logs" into an error
      await fs.rm(createdDir, { recursive: true, force: true }).catch(() => {});
      return { outputDir: null, jobsCount: 0, skippedJobIds: skipped };
    }
    return { outputDir, jobsCount: savedCount, skippedJobIds: skipped };
  } catch (err) {
    // Do not leave a half-filled temp directory behind when this call created it
    // A failed cleanup must not replace the download error the caller needs to see
    if (createdDir) {
      await fs.rm(createdDir, { recursive: true, force: true }).catch(() => {});
    }
    throw err;
  }
}

/**
 * Builds a filesystem-safe name for a job, falling back to `job_<id>` when the
 * API returns a null, missing, or empty job name. The result is capped at
 * MAX_JOB_FILE_NAME_LENGTH characters so long matrix job names cannot exceed
 * NAME_MAX; the `job-<id>` prefix added by the caller keeps names unique.
 * @param {{id: number, name?: string|null}} job
 * @returns {string}
 */
export function safeJobFileName(job) {
  const name = typeof job?.name === 'string' && job.name.trim() ? job.name : `job_${job?.id}`;
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, MAX_JOB_FILE_NAME_LENGTH);
}

/**
 * Parses command-line arguments for download_logs.js.
 * Supports:
 * - [run_id] [output_dir]
 * - [output_dir]
 * - [run_id]
 * - ['current', output_dir]
 * - [-o, output_dir] or [--output, output_dir] or [--output=dir]
 * - [-r, run_id] or [--run, run_id] or [--run-id, run_id] or [--run=run_id]
 * - [--failed-only] or [-f]
 * A positional that starts with a digit or `#` and has no `/` must be a valid
 * run ID (so `123abc` is an error, not an output directory). Options require a
 * value, and unknown flags or extra positional arguments are rejected.
 * @param {Array<string>} [args]
 * @returns {{runId: number|null, outputDir: string|null, failedOnly: boolean}}
 */
export function parseDownloadArgs(args = []) {
  let runId = null;
  let flagRunId = null;
  let outputDir = null;
  let failedOnly = false;
  let repo;

  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--failed-only' || arg === '-f') {
      failedOnly = true;
    } else if (arg === '-o' || arg === '--output') {
      outputDir = requireOptionValue(args, i++);
    } else if (arg.startsWith('--output=') || arg.startsWith('-o=')) {
      outputDir = requireEqualsValue(arg);
    } else if (arg === '-r' || arg === '--run' || arg === '--run-id') {
      flagRunId = requirePositiveInt(arg, requireOptionValue(args, i++), { allowHash: true });
    } else if (arg.startsWith('-r=') || arg.startsWith('--run=') || arg.startsWith('--run-id=')) {
      const eq = arg.indexOf('=');
      flagRunId = requirePositiveInt(arg.slice(0, eq), arg.slice(eq + 1), { allowHash: true });
    } else if (arg === '-R' || arg === '--repo') {
      repo = requireOptionValue(args, i++);
    } else if (arg.startsWith('-R=') || arg.startsWith('--repo=')) {
      repo = requireEqualsValue(arg);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (arg) {
      positional.push(arg);
    }
  }

  const looksLikeRunId = (value) => /^#?\d/.test(value) && !value.includes('/');
  const rest = [...positional];
  if (rest.length > 0 && (looksLikeRunId(rest[0]) || rest[0] === 'current')) {
    const first = rest.shift();
    if (first !== 'current') {
      runId = requirePositiveInt('run_id', first, { allowHash: true });
    }
  }
  if (rest.length > 0 && !outputDir) {
    outputDir = rest.shift();
    if (runId === null && rest.length > 0 && looksLikeRunId(rest[0])) {
      runId = requirePositiveInt('run_id', rest.shift(), { allowHash: true });
    }
  }
  if (rest.length > 0) {
    throw new Error(`Unexpected argument: ${rest[0]}`);
  }
  if (flagRunId !== null) {
    if (runId !== null && runId !== flagRunId) {
      throw new Error(`Conflicting run IDs: ${runId} and ${flagRunId}`);
    }
    runId = flagRunId;
  }

  if (repo !== undefined && !parseRepoSpec(repo)) {
    throw new Error(`Invalid --repo '${repo}' (expected 'owner/repo')`);
  }
  return repo === undefined ? { runId, outputDir, failedOnly } : { runId, outputDir, failedOnly, repo };
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: download_logs.js [run_id] [output_dir] [--failed-only] [-R owner/repo]
   or: download_logs.js [-r run_id] [-o output_dir] [-f] [-R owner/repo]

Arguments:
  run_id                       Workflow run ID (default: latest failed run on current branch)
  output_dir                   Directory path to save downloaded logs (default: a new .gemini/tmp/ci-logs-<run_id>-XXXXXX).
                               A positional starting with a digit is read as a run ID; use -o or a
                               path containing '/' (e.g. ./2024-logs) for such directory names.

Options:
  -r, --run, --run-id <id>     Workflow run ID to download
  -o, --output <dir>           Output directory path for saved logs
  -f, --failed-only            Download logs only for failed, timed out, cancelled, or in-progress jobs
  -R, --repo <owner/repo>      Target repository (overrides GH_REPO and git remote detection)
  -h, --help                   Show this help message

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * Resolves the repository and, when no run ID was given, the branch to search for the latest failed run.
 * Another repository (-R) has no relationship to the local branch, so all of its branches are searched,
 * as find_failed_runs.js does.
 * @param {{runId?: number|null, repo?: string}} parsedArgs - Output of parseDownloadArgs
 * @param {{getRepoDetails?: Function, getCurrentBranch?: Function}} [deps] - Injected for tests
 * @returns {Promise<{owner: string, repo: string, branch?: string|null}>} branch is set only when runId is missing
 */
export async function resolveDownloadTarget(parsedArgs, deps = {}) {
  const repoDetails = deps.getRepoDetails || getRepoDetails;
  const currentBranch = deps.getCurrentBranch || getCurrentBranch;
  const { owner, repo } = await repoDetails(parsedArgs.repo);
  if (parsedArgs.runId) {
    return { owner, repo };
  }
  return { owner, repo, branch: parsedArgs.repo ? null : await currentBranch() };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  let parsedArgs;
  try {
    parsedArgs = parseDownloadArgs(args);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
  const { runId: parsedRunId, outputDir, failedOnly } = parsedArgs;
  let runId = parsedRunId;

  const { owner, repo, branch } = await resolveDownloadTarget(parsedArgs);
  const octokit = await getOctokit();

  if (!runId) {
    console.log(`Finding latest failed run for branch '${branch || 'all'}'...`);
    const failedRuns = await findFailedRuns({ octokit, owner, repo, branch, limit: 1 });
    if (failedRuns.length === 0) {
      console.log('No failed workflow runs found to download logs for.');
      return;
    }
    runId = failedRuns[0].id;
  }

  try {
    const scopeDesc = failedOnly ? 'failed job logs' : 'job logs';
    console.log(`Downloading ${scopeDesc} for run #${runId} to ${outputDir || 'a new temporary directory'}...`);
    const result = await downloadLogs({
      octokit,
      owner,
      repo,
      runId,
      outputDir,
      failedOnly,
    });
    if (result.outputDir === null) {
      console.log('No job logs were saved.');
    } else {
      console.log(`✅ Successfully saved ${result.jobsCount} job log(s) to: ${result.outputDir}`);
    }
    if (result.skippedJobIds.length > 0) {
      console.log(`⚠️  Logs not yet available for job(s): ${result.skippedJobIds.join(', ')}`);
    }
  } catch (err) {
    console.error(`❌ Error downloading logs: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
