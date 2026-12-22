#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minimatch } from 'minimatch';
import { parse as parseYaml } from 'yaml';
import { getOctokit, getRepoDetails } from './auth.js';
import { isRetryableError, withRetry } from './lib/with-retry.js';
import { isMainModule, requireEqualsValue, requireOptionValue, resolveWorkflow, scriptPath } from './utils.js';

/**
 * The settings file that holds the dispatch denylist (`project.workflowDispatch.deny`). The
 * security hook protects it, so agents cannot loosen the policy. `import.meta.url` is the real
 * path of this script, so this resolves to `.gemini/settings.json` even when the script is run
 * through the `.agents` symlink.
 */
export const DEFAULT_SETTINGS_PATH = fileURLToPath(new URL('../../../settings.json', import.meta.url));

/** Exit code for a dispatch refused by the policy (denied workflow, or a missing or invalid policy). */
export const REFUSED_EXIT_CODE = 2;

/**
 * Network error codes that mean the request never reached GitHub, so a dispatch that failed with
 * one of them did not start a run and is safe to send again.
 */
const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/** Error for a dispatch the policy refuses. The CLI exits with REFUSED_EXIT_CODE for it. */
export class DispatchRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DispatchRefusedError';
    this.exitCode = REFUSED_EXIT_CODE;
  }
}

/**
 * Reads the dispatch denylist. It fails closed: an unreadable file, invalid JSON, or a missing or
 * malformed `project.workflowDispatch.deny` refuses every dispatch. An empty array denies nothing.
 * @param {string} settingsPath
 * @returns {{deny: string[]}}
 */
export function readDispatchPolicy(settingsPath) {
  const shown = path.relative(process.cwd(), settingsPath) || settingsPath;
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (err) {
    throw new DispatchRefusedError(
      `Cannot read the workflow dispatch policy from ${shown}: ${err.message}. Refusing to dispatch.`,
    );
  }
  const deny = settings?.project?.workflowDispatch?.deny;
  if (!Array.isArray(deny) || deny.some((p) => typeof p !== 'string' || p.trim() === '')) {
    throw new DispatchRefusedError(
      `${shown} has no valid project.workflowDispatch.deny (an array of workflow file names or globs; [] denies nothing). Refusing to dispatch.`,
    );
  }
  return { deny };
}

/**
 * Returns the first denylist pattern that matches a workflow, or null. A pattern matches the
 * workflow's file name (`release.yml`, `manual-*.yml`, `*`) or its full repository path
 * (`.github/workflows/release.yml`, `**\/workflows/*.yml`). Globs match dot-prefixed names, so
 * `**` also crosses `.github`; without that, a recursive pattern would silently allow a dispatch.
 * @param {string[]} deny
 * @param {string} workflowPath - e.g. `.github/workflows/release.yml`
 * @returns {string|null}
 */
export function deniedBy(deny, workflowPath) {
  const base = path.posix.basename(workflowPath);
  return deny.find((p) => minimatch(base, p, { dot: true }) || minimatch(workflowPath, p, { dot: true })) ?? null;
}

/**
 * Finds the `workflow_dispatch` trigger of a workflow file. Handles the three forms of `on`:
 * a single event (`on: workflow_dispatch`), a list of events, and a map of events.
 * @param {string} source - Workflow file contents
 * @returns {{inputs: object}|null} The declared inputs, or null when there is no such trigger
 */
export function parseDispatchTrigger(source) {
  const doc = parseYaml(source);
  // The yaml package follows YAML 1.2, so `on` is a string key (YAML 1.1 would read it as true).
  const on = doc !== null && typeof doc === 'object' ? doc.on : undefined;
  if (on === 'workflow_dispatch' || (Array.isArray(on) && on.includes('workflow_dispatch'))) {
    return { inputs: {} };
  }
  if (on === null || typeof on !== 'object' || Array.isArray(on) || !Object.hasOwn(on, 'workflow_dispatch')) {
    return null;
  }
  const inputs = on.workflow_dispatch?.inputs;
  return { inputs: inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {} };
}

/**
 * Checks one given input value against its declaration.
 * @param {object} spec - The input declaration (`type`, `options`, ...)
 * @param {string} value
 * @returns {string|null} A problem description, or null when the value is valid
 */
function checkInputValue(spec, value) {
  if (spec.type === 'boolean' && value !== 'true' && value !== 'false') {
    return `must be 'true' or 'false' (got '${value}')`;
  }
  if (spec.type === 'number' && (value.trim() === '' || !Number.isFinite(Number(value)))) {
    return `must be a number (got '${value}')`;
  }
  if (spec.type === 'choice') {
    const options = Array.isArray(spec.options) ? spec.options.map(String) : [];
    if (!options.includes(value)) {
      return `must be one of: ${options.join(', ') || '(no options declared)'} (got '${value}')`;
    }
  }
  return null;
}

/**
 * Checks the given inputs against the declared ones: unknown names, missing required inputs, and
 * invalid boolean, number, and choice values are errors. Only the given inputs are sent; GitHub
 * applies the declared defaults to the rest. GitHub's own validation remains the final check.
 * @param {object} declared - Input declarations from the workflow file
 * @param {Record<string, string>} given - Inputs from `-f key=value`
 * @returns {{inputs: Record<string, string>, defaults: Record<string, string>}} The inputs to send,
 *   and the defaults GitHub will apply to the inputs that were not given
 */
export function buildInputs(declared, given) {
  const errors = [];
  const names = Object.keys(declared);
  for (const name of Object.keys(given)) {
    if (!Object.hasOwn(declared, name)) {
      errors.push(`unknown input '${name}' (declared: ${names.join(', ') || 'none'})`);
    }
  }
  const defaults = {};
  for (const name of names) {
    const spec = declared[name] ?? {};
    if (Object.hasOwn(given, name)) {
      const problem = checkInputValue(spec, given[name]);
      if (problem) {
        errors.push(`input '${name}' ${problem}`);
      }
    } else if (spec.default !== undefined && spec.default !== null) {
      defaults[name] = String(spec.default);
    } else if (spec.required === true) {
      errors.push(`input '${name}' is required`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Invalid inputs: ${errors.join('; ')}`);
  }
  return { inputs: { ...given }, defaults };
}

/**
 * Retry predicate for the dispatch request. A dispatch is not idempotent: sending again one that
 * went through starts a second run. So only failures where the request never reached GitHub
 * (connection refused, DNS failure) or was rejected by rate limiting (429, rate-limit 403) are
 * retried. 5xx responses, timeouts, and connection resets are not, because the run may exist.
 * Octokit wraps network failures in an error whose `cause` (or its `cause`) holds the code.
 * @param {any} err
 * @returns {boolean}
 */
export function isSafeToRetryDispatch(err) {
  const codes = [err?.code, err?.cause?.code, err?.cause?.cause?.code];
  if (codes.some((code) => NOT_SENT_CODES.has(code))) {
    return true;
  }
  const status = err?.status ?? err?.response?.status;
  if (status === 429) {
    return true;
  }
  return status === 403 && isRetryableError(err);
}

/**
 * Parses the command-line arguments.
 * @param {string[]} args
 * @returns {{workflow?: string, ref?: string, repo?: string, fields: Record<string, string>,
 *   yes: boolean, json: boolean, help: boolean}}
 */
export function parseDispatchArgs(args) {
  const opts = {
    workflow: undefined,
    ref: undefined,
    repo: undefined,
    fields: {},
    yes: false,
    json: false,
    help: false,
  };
  const fields = new Map();
  const addField = (spec) => {
    const eq = spec.indexOf('=');
    if (eq <= 0) {
      throw new Error(`Invalid field '${spec}' (expected key=value)`);
    }
    const key = spec.slice(0, eq);
    if (fields.has(key)) {
      throw new Error(`Input '${key}' is given more than once`);
    }
    fields.set(key, spec.slice(eq + 1));
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      return { ...opts, help: true };
    } else if (arg === '-y' || arg === '--yes') {
      opts.yes = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '-r' || arg === '--ref') {
      opts.ref = requireOptionValue(args, i++);
    } else if (arg.startsWith('--ref=')) {
      opts.ref = requireEqualsValue(arg);
    } else if (arg === '-R' || arg === '--repo') {
      opts.repo = requireOptionValue(args, i++);
    } else if (arg.startsWith('--repo=')) {
      opts.repo = requireEqualsValue(arg);
    } else if (arg === '-f' || arg === '--field') {
      addField(requireOptionValue(args, i++));
    } else if (arg.startsWith('--field=')) {
      addField(requireEqualsValue(arg));
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (opts.workflow === undefined) {
      opts.workflow = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (opts.workflow === undefined) {
    throw new Error('Missing workflow (name, file name, or ID). See --help.');
  }
  opts.fields = Object.fromEntries(fields);
  return opts;
}

/**
 * Reads a workflow file at a ref.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string} params.filePath
 * @param {string} params.ref
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<string>}
 */
async function readWorkflowFile({ octokit, owner, repo, filePath, ref, retry }) {
  let data;
  try {
    ({ data } = await withRetry(() => octokit.rest.repos.getContent({ owner, repo, path: filePath, ref }), retry));
  } catch (err) {
    if (err?.status === 404) {
      throw new Error(
        `${filePath} was not found at ref '${ref}' in ${owner}/${repo} (the file or the ref does not exist)`,
        {
          cause: err,
        },
      );
    }
    throw err;
  }
  if (data?.type !== 'file' || data.encoding !== 'base64' || typeof data.content !== 'string') {
    throw new Error(`${filePath} at ref '${ref}' is not a readable file`);
  }
  return Buffer.from(data.content, 'base64').toString('utf8');
}

/**
 * Resolves a workflow, applies the denylist, reads the workflow file at the ref, and checks the
 * inputs. Nothing is dispatched.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {string} params.workflow - Name, file name, or ID
 * @param {string} [params.ref] - Default: the repository's default branch
 * @param {Record<string, string>} params.fields
 * @param {string[]} params.deny
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<{workflow: {id: number, name: string, path: string, state: string}, ref: string,
 *   inputs: Record<string, string>, defaults: Record<string, string>}>}
 */
export async function prepareDispatch({ octokit, owner, repo, workflow, ref, fields, deny, retry }) {
  const workflowId = await resolveWorkflow({ octokit, owner, repo, workflow, retry });
  let wf;
  try {
    ({ data: wf } = await withRetry(
      () => octokit.rest.actions.getWorkflow({ owner, repo, workflow_id: workflowId }),
      retry,
    ));
  } catch (err) {
    if (err?.status === 404) {
      throw new Error(`Workflow '${workflow}' not found in ${owner}/${repo}`, { cause: err });
    }
    throw err;
  }
  const rule = deniedBy(deny, wf.path);
  if (rule !== null) {
    throw new DispatchRefusedError(
      `Workflow '${wf.name}' (${wf.path}) matches '${rule}' in project.workflowDispatch.deny of .gemini/settings.json, so it cannot be dispatched.`,
    );
  }
  const targetRef = ref ?? (await withRetry(() => octokit.rest.repos.get({ owner, repo }), retry)).data.default_branch;
  const source = await readWorkflowFile({ octokit, owner, repo, filePath: wf.path, ref: targetRef, retry });
  let trigger;
  try {
    trigger = parseDispatchTrigger(source);
  } catch (err) {
    throw new Error(`Cannot parse ${wf.path} at ref '${targetRef}': ${err.message}`, { cause: err });
  }
  if (trigger === null) {
    throw new Error(`${wf.path} at ref '${targetRef}' has no workflow_dispatch trigger, so it cannot be dispatched`);
  }
  const { inputs, defaults } = buildInputs(trigger.inputs, fields);
  return {
    workflow: { id: wf.id, name: wf.name, path: wf.path, state: wf.state },
    ref: targetRef,
    inputs,
    defaults,
  };
}

/**
 * Builds the command that lists the recent runs of a workflow.
 * @param {string} owner
 * @param {string} repo
 * @param {string} workflowPath
 * @returns {string}
 */
function listRunsCommand(owner, repo, workflowPath) {
  return `node ${scriptPath('list_runs.js')} -w ${path.posix.basename(workflowPath)} -R ${owner}/${repo} -n 5`;
}

/**
 * Sends the dispatch. Only failures that cannot have started a run are retried (see
 * isSafeToRetryDispatch), and Octokit's own retry is turned off for this request. A failure that
 * may have started a run says so, so the caller checks the runs before trying again.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {{id: number, path: string}} params.workflow
 * @param {string} params.ref
 * @param {Record<string, string>} params.inputs
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<{id: number, url: string|null}|null>} The run, or null when GitHub did not return it
 */
export async function sendDispatch({ octokit, owner, repo, workflow, ref, inputs, retry }) {
  let data;
  try {
    ({ data } = await withRetry(
      () =>
        octokit.rest.actions.createWorkflowDispatch({
          owner,
          repo,
          workflow_id: workflow.id,
          ref,
          inputs,
          return_run_details: true,
          request: { retries: 0 },
        }),
      { ...retry, isRetryable: isSafeToRetryDispatch },
    ));
  } catch (err) {
    const status = err?.status ?? err?.response?.status;
    // A 4xx is GitHub rejecting the request, except 408: a request timeout leaves the outcome unknown.
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
      throw err;
    }
    throw new Error(
      `${err.message}. The dispatch may still have started a run; check with ${listRunsCommand(owner, repo, workflow.path)} before trying again.`,
      { cause: err },
    );
  }
  const id = data?.workflow_run_id;
  return id ? { id, url: data.html_url ?? null } : null;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: dispatch_workflow.js <workflow> [-r ref] [-f key=value ...] [-R owner/repo] [--yes] [--json]

Runs a workflow that has a workflow_dispatch trigger. Replaces 'gh workflow run'.
Without --yes it only prints a preview of what would be dispatched.

Arguments:
  workflow                     Workflow name (case-insensitive), file name (e.g. release.yml), or numeric ID

Options:
  -r, --ref <ref>              Branch or tag to run on (default: the repository's default branch).
                               The run uses the workflow file as it is at this ref.
  -f, --field <key=value>      Workflow input; repeat for several inputs. Inputs that are not given
                               get their declared defaults.
  -R, --repo <owner/repo>      Target repository (overrides GH_REPO and git remote detection)
  -y, --yes                    Dispatch the workflow (without it, only preview)
      --json                   Output the result as JSON
  -h, --help                   Show this help message

Policy:
  Workflows matching project.workflowDispatch.deny in .gemini/settings.json (file names, paths,
  or globs) are refused. A missing or invalid policy refuses every dispatch; [] denies nothing.

Exit codes:
  0  Preview printed, or workflow dispatched
  1  Error (bad arguments, unknown workflow, no workflow_dispatch trigger, invalid inputs, API error)
  2  Refused by the policy

Examples:
  node dispatch_workflow.js ci.yml -r main -f debug=true
  node dispatch_workflow.js "Nightly Tests" -R octo/demo --yes

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * Prints the preview or the dispatch result in text form.
 * @param {object} params
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {Awaited<ReturnType<typeof prepareDispatch>>} params.plan
 * @param {boolean} params.dispatched
 * @param {{id: number, url: string|null}|null} params.runInfo
 */
function printResult({ owner, repo, plan, dispatched, runInfo }) {
  const { workflow, ref, inputs, defaults } = plan;
  const lines = [
    `=== Workflow dispatch ${dispatched ? '' : 'preview '}for ${owner}/${repo} ===`,
    `Workflow: ${workflow.name} (${workflow.path}, ID ${workflow.id})`,
    `Ref:      ${ref}`,
    'Inputs:',
  ];
  const entries = [
    ...Object.entries(inputs).map(([k, v]) => `  ${k} = ${v}`),
    ...Object.entries(defaults).map(([k, v]) => `  ${k} = ${v} (default)`),
  ];
  lines.push(...(entries.length > 0 ? entries : ['  (none)']));
  if (!dispatched) {
    lines.push('', 'Nothing was dispatched. Re-run with --yes to dispatch this workflow.');
  } else if (runInfo) {
    lines.push('', `✓ Dispatched. Run ${runInfo.id}: ${runInfo.url ?? '(no URL returned)'}`);
    lines.push(`Details: node ${scriptPath('view_run.js')} ${runInfo.id} -R ${owner}/${repo}`);
  } else {
    lines.push('', '✓ Dispatched, but GitHub did not return the run ID.');
    lines.push(`Find the run with: ${listRunsCommand(owner, repo, workflow.path)}`);
  }
  console.log(lines.join('\n'));
}

/**
 * Runs the CLI.
 * @param {string[]} args
 * @param {object} [deps] - Test seams
 * @param {typeof getOctokit} [deps.getOctokit]
 * @param {typeof getRepoDetails} [deps.getRepoDetails]
 * @param {string} [deps.settingsPath]
 * @param {object} [deps.retry] - withRetry options
 * @returns {Promise<void>}
 */
export async function run(args, deps = {}) {
  const opts = parseDispatchArgs(args);
  if (opts.help) {
    printHelp();
    return;
  }
  // The policy is read first, so a refusal does not depend on the repository or the token and has
  // no side effects (such as the `gh auth token` fallback).
  const { deny } = readDispatchPolicy(deps.settingsPath ?? DEFAULT_SETTINGS_PATH);
  const { owner, repo } = await (deps.getRepoDetails ?? getRepoDetails)(opts.repo);
  const octokit = await (deps.getOctokit ?? getOctokit)();
  const { workflow, ref, fields } = opts;
  const plan = await prepareDispatch({ octokit, owner, repo, workflow, ref, fields, deny, retry: deps.retry });
  if (plan.workflow.state !== 'active') {
    console.error(
      `⚠️ Workflow state is '${plan.workflow.state}'; GitHub rejects dispatches of a workflow that is not active.`,
    );
  }
  const runInfo = opts.yes
    ? await sendDispatch({
        octokit,
        owner,
        repo,
        workflow: plan.workflow,
        ref: plan.ref,
        inputs: plan.inputs,
        retry: deps.retry,
      })
    : null;
  if (opts.json) {
    console.log(
      JSON.stringify({ repository: `${owner}/${repo}`, ...plan, dispatched: opts.yes, run: runInfo }, null, 2),
    );
    return;
  }
  printResult({ owner, repo, plan, dispatched: opts.yes, runInfo });
}

async function main() {
  await run(process.argv.slice(2));
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = err?.exitCode ?? 1;
  });
}
