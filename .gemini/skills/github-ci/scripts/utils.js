#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withRetry } from './lib/with-retry.js';

/**
 * Job conclusions treated as failures. `cancelled` is included because jobs
 * killed by a sibling failure (fail-fast matrices) or by a run timeout carry
 * the evidence needed to diagnose the run.
 */
export const FAILED_JOB_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'cancelled']);

/**
 * Job statuses whose logs are worth inspecting before a conclusion exists.
 * In-progress jobs expose partial logs; queued/waiting jobs have none.
 */
export const PARTIAL_LOG_JOB_STATUSES = new Set(['in_progress']);

/**
 * Shared failure-line pattern used by get_failed_log and search_logs. It matches
 * multi-digit exit codes (e.g. 127), `failed`/`FAILED`, `timed out`, and the
 * GitHub Actions `##[error]` annotation.
 */
export const DEFAULT_FAILURE_PATTERN =
  /\b(error|fail|failed|failure|exception|fatal|panic|exit (?:code|status) [1-9]\d*|undefined|cannot find|timed out)\b|##\[error\]/i;

/**
 * Values accepted by the workflow runs API `status` filter: lifecycle statuses
 * plus run conclusions. `startup_failure` is a conclusion the API reports but
 * does not accept as a filter; it is matched client-side by find_failed_runs and list_runs.
 */
export const RUN_LIFECYCLE_STATUSES = new Set([
  'completed',
  'in_progress',
  'queued',
  'requested',
  'waiting',
  'pending',
]);
export const RUN_CONCLUSIONS = new Set([
  'action_required',
  'cancelled',
  'failure',
  'neutral',
  'skipped',
  'stale',
  'success',
  'timed_out',
  'startup_failure',
]);

/**
 * Conclusions the workflow runs API accepts as a `status` filter (all but startup_failure).
 */
export const RUN_API_CONCLUSIONS = new Set([...RUN_CONCLUSIONS].filter((c) => c !== 'startup_failure'));

/**
 * Validates a workflow run status or conclusion filter.
 * @param {string} value
 * @returns {string} The value, unchanged
 */
export function requireRunStatus(value) {
  if (!RUN_LIFECYCLE_STATUSES.has(value) && !RUN_CONCLUSIONS.has(value)) {
    const known = [...RUN_LIFECYCLE_STATUSES, ...RUN_CONCLUSIONS].join(', ');
    throw new Error(`Invalid status '${value}'. Expected one of: ${known}`);
  }
  return value;
}

/**
 * Returns the value of an `--option=value` argument, throwing when it is empty
 * (for example `--branch=`) so an incomplete option is never silently ignored.
 * @param {string} arg
 * @returns {string}
 */
export function requireEqualsValue(arg) {
  const eq = arg.indexOf('=');
  const value = arg.slice(eq + 1);
  if (value === '') {
    throw new Error(`Missing value for ${arg.slice(0, eq)}`);
  }
  return value;
}

/**
 * Returns the value that follows an option, throwing when it is missing or is
 * itself an option (for example `-b -n 5`).
 * @param {Array<string>} args
 * @param {number} index - Index of the option
 * @returns {string}
 */
export function requireOptionValue(args, index) {
  const value = args[index + 1];
  // An empty value (`-R ""`) is missing too, as it is for the --opt= form; otherwise a falsy
  // check later would silently drop it and fall back to a default
  if (value === undefined || value === '' || (value.startsWith('-') && value !== '-')) {
    throw new Error(`Missing value for ${args[index]}`);
  }
  return value;
}

/**
 * Reports whether a workflow job failed or is still running with partial logs.
 * @param {{conclusion?: string|null, status?: string|null}} job
 * @returns {boolean}
 */
export function isFailedJob(job) {
  return FAILED_JOB_CONCLUSIONS.has(job?.conclusion) || PARTIAL_LOG_JOB_STATUSES.has(job?.status);
}

/**
 * Parses a strictly positive decimal integer. The whole string must be digits
 * (an optional leading `#` is accepted when allowHash is set), so values such
 * as `123abc`, `1e3`, or `12.5` are rejected instead of being truncated.
 * @param {string|number} value
 * @param {{allowHash?: boolean}} [options]
 * @returns {number|null} The parsed integer, or null when invalid
 */
export function parsePositiveInt(value, { allowHash = false } = {}) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }
  let str = String(value).trim();
  if (allowHash) {
    str = str.replace(/^#/, '');
  }
  if (!/^\d+$/.test(str)) {
    return null;
  }
  const parsed = Number(str);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Parses a workflow run ID such as `12345` or `#12345`.
 * @param {string|number} value
 * @returns {number|null}
 */
export function parseRunId(value) {
  return parsePositiveInt(value, { allowHash: true });
}

/**
 * Parses a workflow run reference: a run ID (`12345`, `#12345`) or a run URL
 * such as `https://github.com/<owner>/<repo>/actions/runs/<id>[/job/<jobId>]`
 * or `.../runs/<id>/attempts/<n>`. A URL also yields the owner, repo, and
 * optional job ID and attempt number.
 * @param {string|number} value
 * @returns {{runId: number, owner?: string, repo?: string, jobId?: number, attempt?: number}|null}
 */
export function parseRunRef(value) {
  const runId = parseRunId(value);
  if (runId !== null) {
    return { runId };
  }
  if (typeof value !== 'string') {
    return null;
  }
  const match = value
    .trim()
    .match(
      /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/actions\/runs\/(\d+)(?:\/job\/(\d+))?(?:\/attempts\/(\d+))?\/?(?:[?#].*)?$/,
    );
  if (!match) {
    return null;
  }
  const ref = { runId: parseRunId(match[3]), owner: match[1], repo: match[2] };
  if (ref.runId === null) {
    return null;
  }
  if (match[4]) {
    ref.jobId = parseRunId(match[4]);
    if (ref.jobId === null) {
      return null;
    }
  }
  if (match[5]) {
    ref.attempt = parseRunId(match[5]);
    if (ref.attempt === null) {
      return null;
    }
  }
  return ref;
}

/**
 * Resolves a workflow reference to a value accepted as `workflow_id` by the
 * workflow runs API. Numeric IDs and workflow file names (`ci.yml`, or a
 * `.github/workflows/ci.yml` path) are used directly; anything else is matched
 * case-insensitively against the workflow names, then the file names without
 * extension, of the repository's workflows. When several workflows match and
 * exactly one of them is active, that one is used; otherwise a name that
 * matches more than one workflow is an error, so the caller can pass the file
 * name or ID instead.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string|number} params.workflow
 * @param {object} [params.retry] - withRetry options for the workflow listing (test seam)
 * @returns {Promise<number|string>}
 */
export async function resolveWorkflow({ octokit, owner, repo, workflow, retry }) {
  const ref = String(workflow).trim();
  if (/^\d+$/.test(ref)) {
    return Number(ref);
  }
  if (/\.ya?ml$/i.test(ref)) {
    return path.posix.basename(ref);
  }
  const workflows = await listWorkflows({ octokit, owner, repo, retry });
  const wanted = ref.toLowerCase();
  const fileStem = (w) => path.posix.basename(w.path || '').replace(/\.ya?ml$/i, '');
  const byName = workflows.filter((w) => (w.name || '').toLowerCase() === wanted);
  const named = byName.length > 0 ? byName : workflows.filter((w) => fileStem(w).toLowerCase() === wanted);
  // A renamed or disabled workflow file keeps its name in the list while it has run history;
  // like `gh run list --workflow`, prefer the single active match over those.
  const active = named.filter((w) => w.state === 'active');
  const matches = named.length > 1 && active.length === 1 ? active : named;
  if (matches.length === 0) {
    throw workflowNotFoundError({ ref, owner, repo, workflows });
  }
  if (matches.length > 1) {
    // Several workflows can share a display name; picking one silently would show the wrong runs.
    const candidates = matches.map((w) => `${w.id} (${w.path})`).join(', ');
    throw new Error(
      `Workflow '${ref}' matches more than one workflow in ${owner}/${repo}: ${candidates}. Pass the workflow file name or ID instead.`,
    );
  }
  return matches[0].id;
}

/**
 * Lists every workflow of a repository. Transient failures are retried with backoff.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<Array<{id: number, name: string, path: string, state?: string}>>}
 */
async function listWorkflows({ octokit, owner, repo, retry }) {
  return withRetry(
    async () =>
      octokit.paginate
        ? await octokit.paginate(octokit.rest.actions.listRepoWorkflows, { owner, repo, per_page: 100 })
        : (await octokit.rest.actions.listRepoWorkflows({ owner, repo, per_page: 100 })).data.workflows || [],
    retry,
  );
}

/**
 * Builds the error for a workflow reference that matches none of the repository's workflows.
 * @param {object} params
 * @param {string|number} params.ref
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {Array<{name: string, path: string}>} params.workflows
 * @param {unknown} [params.cause]
 * @returns {Error}
 */
function workflowNotFoundError({ ref, owner, repo, workflows, cause }) {
  const available = workflows.map((w) => `'${w.name}' (${path.posix.basename(w.path || '')})`).join(', ');
  return new Error(`Workflow '${ref}' not found in ${owner}/${repo}. Available: ${available || 'none'}`, { cause });
}

/**
 * Fetches one page of workflow runs, scoped to a single workflow when
 * workflowId is set (listWorkflowRuns) and repository-wide otherwise
 * (listWorkflowRunsForRepo). Transient failures are retried with backoff.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {number|string} [params.workflowId]
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<Array>} The runs on the page
 */
export async function listRunsPage({ octokit, workflowId, retry, ...params }) {
  if (workflowId === undefined || workflowId === null) {
    const { data } = await withRetry(() => octokit.rest.actions.listWorkflowRunsForRepo(params), retry);
    return data.workflow_runs || [];
  }
  let data;
  try {
    ({ data } = await withRetry(
      () => octokit.rest.actions.listWorkflowRuns({ ...params, workflow_id: workflowId }),
      retry,
    ));
  } catch (err) {
    // resolveWorkflow passes IDs and file names through unchecked, so a typo (`-w relase.yml`)
    // surfaces here as a bare 404. Name the available workflows, as a name lookup does. If the
    // listing fails too (for example the repository is not found), report the original error.
    if (err?.status !== 404) {
      throw err;
    }
    let workflows;
    try {
      workflows = await listWorkflows({ octokit, owner: params.owner, repo: params.repo, retry });
    } catch (_listErr) {
      // The original 404 is the error worth reporting, as explained above
      throw err;
    }
    throw workflowNotFoundError({ ref: workflowId, owner: params.owner, repo: params.repo, workflows, cause: err });
  }
  return data.workflow_runs || [];
}

/**
 * Reduces a workflow run API object to the fields used in `--json` output.
 * @param {object} run
 * @returns {object}
 */
export function summarizeRun(run) {
  return {
    id: run.id,
    name: run.name,
    title: run.display_title,
    runNumber: run.run_number,
    attempt: run.run_attempt,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    branch: run.head_branch,
    sha: run.head_sha,
    actor: run.actor?.login,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    url: run.html_url,
    workflowId: run.workflow_id,
  };
}

/**
 * Parses a numeric flag value, throwing a descriptive error when invalid.
 * @param {string} flag - Flag name used in the error message
 * @param {string} value
 * @param {{allowHash?: boolean}} [options]
 * @returns {number}
 */
export function requirePositiveInt(flag, value, options) {
  const parsed = parsePositiveInt(value, options);
  if (parsed === null) {
    throw new Error(`Invalid value for ${flag}: '${value}' (expected a positive integer)`);
  }
  return parsed;
}

/**
 * Reports whether an Octokit error is an authentication/authorization failure.
 * @param {{status?: number}} err
 * @returns {boolean}
 */
export function isAuthError(err) {
  return err?.status === 401 || err?.status === 403;
}

/**
 * Reports whether an Octokit error means the job log is not available
 * (not yet produced, expired, or never created).
 * @param {{status?: number}} err
 * @returns {boolean}
 */
export function isLogUnavailableError(err) {
  return err?.status === 404 || err?.status === 410;
}

/**
 * Decodes a job log response body into UTF-8 text.
 * @param {unknown} data
 * @returns {string}
 */
export function decodeLogData(data) {
  if (data === null || data === undefined) {
    return '';
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return Buffer.from(data).toString('utf8');
  }
  return typeof data === 'string' ? data : String(data);
}

/**
 * Downloads the log text for a single job.
 * Returns null when the log is unavailable (404/410). Every other error,
 * including authentication failures (401/403), is rethrown.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.jobId
 * @returns {Promise<string|null>}
 */
export async function fetchJobLog({ octokit, owner, repo, jobId }) {
  try {
    const response = await octokit.rest.actions.downloadJobLogsForWorkflowRun({ owner, repo, job_id: jobId });
    return decodeLogData(response.data);
  } catch (err) {
    if (isLogUnavailableError(err)) {
      return null;
    }
    err.message = `Failed to download logs for job ${jobId}: ${err.message}`;
    throw err;
  }
}

/**
 * Reports whether the module identified by metaUrl is the process entry point.
 * Compares canonical real paths so invocation through symlinked directories
 * (e.g. `.agents/skills -> ../.gemini/skills`), relative paths, or a script
 * path without the `.js` extension still resolves to the same file. ESM
 * `import.meta.url` is always the real path, so a plain string or basename
 * comparison against `process.argv[1]` is unreliable.
 * @param {string} metaUrl - The caller's `import.meta.url`
 * @returns {boolean}
 */
export function isMainModule(metaUrl) {
  if (!process.argv[1]) {
    return false;
  }
  try {
    // Resolve the entry the same way Node does (adds `.js` when the path has no extension).
    const entry = createRequire(metaUrl).resolve(path.resolve(process.argv[1]));
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: utils.js

Shared helpers for the github-ci scripts (job failure classification, strict
numeric argument parsing, run reference and workflow resolution, log download
error handling, entry-point detection).
This module is imported by the other scripts and performs no action itself.

Options:
  -h, --help                   Show this help message
`);
}

if (isMainModule(import.meta.url)) {
  printHelp();
}

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Returns the path of a script in this skill relative to the current directory, so a printed
 * hint can be run as-is from wherever the agent ran the current script (usually the repository
 * root, where a bare `view_run.js` does not exist).
 * @param {string} name - Script file name, e.g. 'view_run.js'
 * @returns {string}
 */
export function scriptPath(name) {
  return path.relative(process.cwd(), path.join(SCRIPTS_DIR, name)) || name;
}

/**
 * Builds the "next step" hint printed after a run listing. It always names the repository, so a
 * copied command keeps working when the listing came from -R or GH_REPO rather than the remote.
 * @param {string} owner
 * @param {string} repo
 * @param {string} extras - Options worth adding, e.g. '--log, --failed, or --grep <pattern> -C 3'
 * @returns {string}
 */
export function viewRunHint(owner, repo, extras) {
  return `\nDetails: node ${scriptPath('view_run.js')} <run_id> -R ${owner}/${repo}  (add ${extras})`;
}
