#!/usr/bin/env node
import fs from 'node:fs/promises';
import { getOctokit, getRepoDetails, isOptionLike, isPrUrl, parsePrTarget } from './auth.js';
import { findPR } from './find_pr.js';
import { isMainModule } from './is-main-module.js';
import { withRetry } from './lib/with-retry.js';

/**
 * Updates a pull request's title, body, and/or state.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.owner
 * @param {string} params.repo
 * @param {number} params.prNumber
 * @param {string} [params.title]
 * @param {string} [params.body]
 * @param {string} [params.state] - 'open' or 'closed'
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<object>}
 */
export async function updatePR({ octokit, owner, repo, prNumber, title, body, state, retry = {} }) {
  const updatePayload = {
    owner,
    repo,
    pull_number: prNumber,
  };

  let hasUpdate = false;
  if (title !== undefined && title !== null && title !== '') {
    updatePayload.title = title;
    hasUpdate = true;
  }
  if (body !== undefined && body !== null && body !== '') {
    updatePayload.body = body;
    hasUpdate = true;
  }
  if (state !== undefined && state !== null && state !== '') {
    updatePayload.state = state;
    hasUpdate = true;
  }

  if (!hasUpdate) {
    throw new Error('No title or body updates provided.');
  }

  // Retrying is safe: the payload sets absolute values, so sending it twice changes nothing more.
  const { data } = await withRetry(() => octokit.rest.pulls.update(updatePayload), retry);
  return data;
}

const DRAFT_MUTATIONS = {
  ready: {
    field: 'markPullRequestReadyForReview',
    query: `mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { number isDraft } }
}`,
  },
  draft: {
    field: 'convertPullRequestToDraft',
    query: `mutation($id: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { number isDraft } }
}`,
  },
};

/**
 * Marks a draft pull request ready for review, or converts an open pull request to a draft.
 * The REST API cannot change the draft status, so this uses the GraphQL mutations. Nothing is
 * sent when the pull request is already in the requested state. When the mutation fails, the
 * draft status is read again and the change counts as made if it already shows the requested state.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {{number: number, node_id?: string, draft?: boolean}} params.pr - REST pull request object
 * @param {boolean} params.draft - true to convert to draft, false to mark ready for review
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<{number: number, isDraft: boolean, changed: boolean}>}
 */
export async function setDraftState({ octokit, pr, draft, retry = {} }) {
  if (Boolean(pr.draft) === draft) {
    return { number: pr.number, isDraft: draft, changed: false };
  }
  if (!pr.node_id) {
    throw new Error(`PR #${pr.number} has no node ID, so its draft status cannot be changed.`);
  }
  const { field, query } = draft ? DRAFT_MUTATIONS.draft : DRAFT_MUTATIONS.ready;
  // Each mutation sets an absolute state, so a retry cannot flip the pull request back.
  let result;
  try {
    result = await withRetry(() => octokit.graphql(query, { id: pr.node_id }), retry);
  } catch (err) {
    // A failed attempt may still have been applied (for example a 502 after GitHub made the
    // change), and a retry against the new state may then be rejected. Report success only when
    // a fresh read shows the requested state; otherwise the mutation error stands.
    if (await hasDraftState({ octokit, nodeId: pr.node_id, draft, retry })) {
      return { number: pr.number, isDraft: draft, changed: true };
    }
    throw err;
  }
  const { number, isDraft } = result[field].pullRequest;
  return { number, isDraft, changed: true };
}

const DRAFT_STATE_QUERY = `query($id: ID!) {
  node(id: $id) { ... on PullRequest { isDraft } }
}`;

/**
 * Re-reads a pull request's draft status after a failed mutation.
 * @param {object} params
 * @param {import('octokit').Octokit} params.octokit
 * @param {string} params.nodeId
 * @param {boolean} params.draft - The requested draft status
 * @param {object} [params.retry] - withRetry options (test seam)
 * @returns {Promise<boolean>} true only when the read succeeds and matches `draft`
 */
async function hasDraftState({ octokit, nodeId, draft, retry }) {
  try {
    const data = await withRetry(() => octokit.graphql(DRAFT_STATE_QUERY, { id: nodeId }), retry);
    return data.node?.isDraft === draft;
  } catch (readErr) {
    // The caller reports the mutation error, which explains the failure better than this one.
    console.error(`⚠️ Could not re-read the draft status: ${readErr.message}`);
    return false;
  }
}

/**
 * Parses command-line arguments for update_pr.js flexibly.
 * Supports:
 * - [pr_target, title, body]
 * - [pr_target, title]
 * - [title, body]
 * - [title]
 * - [--title title] [--body body] [--body-file path] [--state open|closed] [--ready|--draft] [pr_target]
 * - [-t title] [-b body] [-F path] [-s open|closed] [pr_target]
 * @param {Array<string>} args
 * @returns {{prTarget?: string, title?: string, body?: string, bodyFile?: string, state?: string, ready?: boolean, draft?: boolean, error?: string}}
 */
export function parseUpdateArgs(args) {
  if (!args || args.length === 0) {
    return {};
  }

  const optionKeys = {
    '-t': 'title',
    '--title': 'title',
    '-b': 'body',
    '--body': 'body',
    '-F': 'bodyFile',
    '--body-file': 'bodyFile',
    '-s': 'state',
    '--state': 'state',
  };
  // Boolean flags take no value
  const flagKeys = {
    '--ready': 'ready',
    '--draft': 'draft',
  };
  const optionName = (a) => (a.includes('=') ? a.slice(0, a.indexOf('=')) : a);
  const isKnown = (a) => Object.hasOwn(optionKeys, optionName(a)) || Object.hasOwn(flagKeys, optionName(a));

  // Any option-like argument that is not a known flag is a typo (e.g. '--titel'); never post it as PR text.
  const unknown = args.find((a) => isOptionLike(a) && !isKnown(a));
  if (unknown) {
    return { error: `Unknown option: ${optionName(unknown)}` };
  }

  const hasFlags = args.some(isKnown);

  if (hasFlags) {
    const values = {};
    const flags = {};
    let prTarget = undefined;

    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const opt = optionName(a);
      if (Object.hasOwn(flagKeys, opt)) {
        if (a.includes('=')) {
          return { error: `Option '${opt}' does not take a value.` };
        }
        flags[flagKeys[opt]] = true;
      } else if (Object.hasOwn(optionKeys, opt)) {
        let val;
        if (a.includes('=')) {
          val = a.slice(a.indexOf('=') + 1);
        } else if (i + 1 < args.length && !isOptionLike(args[i + 1])) {
          val = args[++i];
        }
        if (val === undefined || val === '') {
          return { error: `Option '${opt}' requires a value.` };
        }
        values[optionKeys[opt]] = val;
      } else if (prTarget === undefined) {
        prTarget = a;
      } else {
        return { error: `Unexpected argument: ${a}` };
      }
    }

    if (values.state !== undefined && values.state !== 'open' && values.state !== 'closed') {
      return { error: `Invalid state '${values.state}'. Expected 'open' or 'closed'.` };
    }
    if (flags.ready && flags.draft) {
      return { error: "Options '--ready' and '--draft' cannot be used together." };
    }
    const targetError = validateUpdateTarget(prTarget);
    if (targetError) {
      return { error: targetError };
    }

    const result = { prTarget: prTarget || 'current', title: values.title, body: values.body };
    if (values.bodyFile !== undefined) {
      result.bodyFile = values.bodyFile;
    }
    if (values.state !== undefined) {
      result.state = values.state;
    }
    return { ...result, ...flags };
  }

  const isNum = (v) => /^#?\d+$/.test(String(v || '').trim()) || isPrUrl(String(v || ''));

  if (args.length === 1) {
    return { prTarget: 'current', title: args[0], body: undefined };
  }

  if (args.length === 2) {
    if (args[0] === 'current' || isNum(args[0])) {
      const targetError = validateUpdateTarget(args[0]);
      return targetError ? { error: targetError } : { prTarget: args[0], title: args[1], body: undefined };
    }
    return { prTarget: 'current', title: args[0], body: args[1] };
  }

  const targetError = validateUpdateTarget(args[0]);
  if (targetError) {
    return { error: targetError };
  }
  return {
    prTarget: args[0],
    title: args[1],
    body: args.slice(2).join(' '),
  };
}

/**
 * Validates an update_pr target: 'current', a PR number ('42' or '#42'), a PR URL, or a branch name.
 * @param {string|undefined} target - Candidate PR target
 * @returns {string|null} An error message, or null when the target is acceptable
 */
function validateUpdateTarget(target) {
  if (target === undefined || target === 'current' || isPrUrl(target)) {
    return null;
  }
  if (/^#?\d+$/.test(target.trim())) {
    try {
      parsePrTarget(target);
      return null;
    } catch (err) {
      return err.message;
    }
  }
  if (target.trim() === '' || /^https?:\/\//i.test(target) || /\s/.test(target.trim())) {
    return `Invalid PR target '${target}'. Expected a PR number, PR URL, branch name, or 'current'.`;
  }
  return null;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: update_pr.js [pr_number_or_current] <title> [body]
   or: update_pr.js [pr_number_or_current] [--title title] [--body body] [--body-file path] [--state open|closed] [--ready|--draft]

Arguments:
  pr_number_or_current         PR number, URL, or 'current' (default: 'current')
  title                        New PR title
  body                         New PR body text

Options:
  -t, --title <text>           Set the pull request title
  -b, --body <text>            Set the pull request body
  -F, --body-file <path>       Read pull request body from file
  -s, --state <open|closed>    Update pull request state ('open' or 'closed')
  --ready                      Mark a draft pull request ready for review
  --draft                      Convert an open pull request to a draft
  -h, --help                   Show this help message

Unknown options (e.g. a mistyped '--titel') are rejected instead of being written to the PR.
A value that starts with '-' must use the '=' form (e.g. --title='-x: fix').
--ready and --draft take no value and cannot be combined. When the PR is already in the
requested state, nothing is changed. In rancher/terraform-provider-file, marking a PR ready
starts the Copilot review; check its threads afterwards with remediate_pr.js.

Environment Variables:
  GH_REPO / GITHUB_REPOSITORY  Target repository in 'owner/repo' format (overrides git remote detection)
  GITHUB_TOKEN / GH_TOKEN      GitHub authentication token (falls back to 'gh auth token')
`);
}

/**
 * CLI execution handler for update_pr.js.
 * @param {Array<string>} [args]
 * @param {object} [deps] - Test seams; `deps.retry` is passed to withRetry for every remote call
 * @returns {Promise<{exitCode: number, updated?: object, draftState?: object, error?: Error}>}
 */
export async function runCli(args = process.argv.slice(2), deps = {}) {
  const log = deps.log || console.log;
  const error = deps.error || console.error;
  const readFile = deps.readFile || fs.readFile;
  const getRepo = deps.getRepoDetails || getRepoDetails;
  const getClient = deps.getOctokit || getOctokit;
  const findPRFn = deps.findPR || findPR;
  const updatePRFn = deps.updatePR || updatePR;
  const setDraftStateFn = deps.setDraftState || setDraftState;
  const retry = deps.retry || {};

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    return { exitCode: 0 };
  }

  const parsed = parseUpdateArgs(args);
  if (parsed.error) {
    error(`❌ Error: ${parsed.error}`);
    return { exitCode: 1, error: new Error(parsed.error) };
  }
  const { prTarget, title, bodyFile, state } = parsed;
  let body = parsed.body;
  // true: convert to draft, false: mark ready for review, undefined: leave the draft status alone
  const draft = parsed.draft ? true : parsed.ready ? false : undefined;

  if (bodyFile && body === undefined) {
    try {
      body = await readFile(bodyFile, 'utf8');
    } catch (err) {
      error(`❌ Error reading body file '${bodyFile}': ${err.message}`);
      return { exitCode: 1, error: err };
    }
  }

  const hasRestUpdate = title !== undefined || body !== undefined || state !== undefined;
  if (!hasRestUpdate && draft === undefined) {
    error('Usage: update_pr.js [pr_number_or_current] <title_or_empty> [body_or_empty]');
    error(
      '   or: update_pr.js [pr_number_or_current] [--title title] [--body body] [--body-file path] [--state open|closed] [--ready|--draft]',
    );
    return { exitCode: 1, error: new Error('Missing update parameters') };
  }

  const { owner, repo } = await getRepo();
  const octokit = await getClient();

  let pr;
  try {
    pr = await findPRFn({
      octokit,
      owner,
      repo,
      target: prTarget === 'current' ? undefined : prTarget,
    });
  } catch (err) {
    error(`❌ Error: ${err.message}`);
    return { exitCode: 1, error: err };
  }

  const result = { exitCode: 0 };
  // The title, body, and state change first, so '--state open --ready' reopens before marking ready
  if (hasRestUpdate) {
    try {
      const updated = await updatePRFn({
        octokit,
        owner,
        repo,
        prNumber: pr.number,
        title,
        body,
        state,
        retry,
      });
      log(`✅ Successfully updated PR #${updated.number}: "${updated.title}" (State: ${updated.state})`);
      result.updated = updated;
    } catch (err) {
      error(`❌ Error updating PR: ${err.message}`);
      return { exitCode: 1, error: err };
    }
  }

  if (draft !== undefined) {
    try {
      const draftState = await setDraftStateFn({ octokit, pr, draft, retry });
      if (!draftState.changed) {
        log(`ℹ️ PR #${draftState.number} is already ${draft ? 'a draft' : 'ready for review'}; nothing to change.`);
      } else {
        log(`✅ PR #${draftState.number} ${draft ? 'converted to draft' : 'marked ready for review'}`);
      }
      result.draftState = draftState;
    } catch (err) {
      error(`❌ Error ${draft ? 'converting PR to draft' : 'marking PR ready for review'}: ${err.message}`);
      return { exitCode: 1, error: err };
    }
  }

  return result;
}

async function main() {
  const res = await runCli(process.argv.slice(2));
  if (res.exitCode !== 0) {
    process.exit(res.exitCode);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exitCode = 1;
  });
}
