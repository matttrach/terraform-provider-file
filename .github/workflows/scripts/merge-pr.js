// merge-pr.js - Decoupled script to execute squash-merge on a Pull Request.
// Conforms to github-script.instructions.md guidelines.

import { execFileSync } from 'child_process';
import fs from 'node:fs/promises';
import { logRetries } from './lib/log-retries.js';
import { withRetry } from './lib/with-retry.js';
import { describeProductPaths, nonProductLabel, parseProductPaths, touchesProduct } from './product-paths.js';

const COMMENT_SIGNATURE = '<!-- auto-merge-verification-signature -->';

/** Upper bound for one `gh` call, so a hung merge cannot stall the job until the workflow timeout. */
export const GH_TIMEOUT_MS = 60_000;

/**
 * Runs `gh` with the merge token, retrying transient failures. Each attempt is bounded by
 * GH_TIMEOUT_MS.
 * @param {string[]} args - Arguments for `gh`
 * @param {object} options
 * @param {{ warning: (message: string) => void }} options.core - The actions/github-script `core` object
 * @param {Record<string, string|undefined>} options.env - Environment holding MERGE_TOKEN
 * @param {typeof execFileSync} [options.exec] - Test seam for execFileSync
 * @param {object} [options.retry] - Extra withRetry options (tests pass a no-op sleep)
 * @returns {Promise<Buffer|string>} Output of `gh`
 */
export function runGhWithMergeToken(args, { core, env, exec = execFileSync, retry = {} }) {
  return withRetry(() => exec('gh', args, { env: { ...env, GH_TOKEN: env.MERGE_TOKEN }, timeout: GH_TIMEOUT_MS }), {
    ...logRetries(core),
    ...retry,
  });
}

export default async ({ github, context, core, process }) => {
  const owner = context.repo.owner;
  const repo = context.repo.repo;

  const prNumber = process.env.PR_NUMBER;
  if (!prNumber) {
    throw new Error('PR_NUMBER environment variable is required.');
  }

  if (!process.env.MERGE_TOKEN) {
    throw new Error('MERGE_TOKEN environment variable is required to execute a PR merge.');
  }

  core.info(`Fetching PR #${prNumber} details to execute merge...`);
  const { data: pr } = await withRetry(
    () =>
      github.rest.pulls.get({
        owner,
        repo,
        pull_number: parseInt(prNumber, 10),
      }),
    logRetries(core),
  );

  const sha = pr.head.sha;

  core.info(`Fetching PR #${prNumber} changed files list to evaluate product scope...`);
  const files = await withRetry(
    () =>
      github.paginate(github.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: parseInt(prNumber, 10),
      }),
    logRetries(core),
  );

  // Product paths come from the CI contract (CI_PRODUCT_PATHS); an empty list means every path is product.
  const productPaths = parseProductPaths(process.env.PRODUCT_PATHS);
  const affectsProduct = touchesProduct(files, productPaths);
  core.info(
    `PR #${prNumber} affects product (contains changes inside ${describeProductPaths(productPaths)}): ${affectsProduct}`,
  );

  core.info(`Fetching PR #${prNumber} commits to craft squash message...`);
  const commits = await withRetry(
    () =>
      github.paginate(github.rest.pulls.listCommits, {
        owner,
        repo,
        pull_number: parseInt(prNumber, 10),
      }),
    logRetries(core),
  );

  const commitsList = commits.map((c) => `- ${c.commit.message}`).join('\n');

  const mergeParams = {
    owner,
    repo,
    pull_number: parseInt(prNumber, 10),
    merge_method: 'squash',
    sha,
  };

  let conventionalMsg = null;
  let validationError = '';
  let isValid = false;
  const maxTries = 3;

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    core.info(`Generating Conventional Commit squash message (Attempt ${attempt}/${maxTries})...`);
    conventionalMsg = await craftSquashCommitMessage({
      core,
      commitsList,
      affectsProduct,
      productPaths,
      process,
      feedback: validationError,
    });

    if (!conventionalMsg) {
      validationError = 'Failed to generate any response from Copilot.';
      core.warning(`Attempt ${attempt}/${maxTries} failed to obtain response from Copilot.`);
      continue;
    }

    const { valid, reason } = validateSquashMessage(
      conventionalMsg.commitTitle,
      conventionalMsg.commitMessage,
      affectsProduct,
      productPaths,
    );
    if (valid) {
      isValid = true;
      break;
    } else {
      core.warning(
        `Attempt ${attempt}/${maxTries} generated INVALID title "${conventionalMsg.commitTitle}". Reason: ${reason}`,
      );
      validationError = `The title you generated ("${conventionalMsg.commitTitle}") was rejected for the following reason:\n${reason}\n\nPlease regenerate the commit message. Ensure you strictly adhere to the rules and fix the error above.`;
    }
  }

  if (isValid && conventionalMsg) {
    mergeParams.commit_title = conventionalMsg.commitTitle;
    mergeParams.commit_message = conventionalMsg.commitMessage;
    core.info(
      `Generated AI Conventional Squash Message is VALID:\nTitle: ${mergeParams.commit_title}\nBody:\n${mergeParams.commit_message}`,
    );
  } else {
    // Fallback: Default to the initial commit message, prefixing "fix: " ("chore: " for non-product changes) if it has no type
    const initialMsgFull = commits[0]?.commit?.message || `squash PR #${prNumber}`;
    const msgLines = initialMsgFull.split('\n');
    const defaultTitle = fallbackTitle(msgLines[0].trim(), affectsProduct);
    if (defaultTitle.downgraded) {
      core.warning(
        `Downgraded fallback commit title to "${defaultTitle.title}" to prevent incorrect SemVer bump on non-product change.`,
      );
    }
    const defaultBodyLines = msgLines.slice(1);

    defaultBodyLines.push('');
    defaultBodyLines.push('Original Commits:');
    defaultBodyLines.push(commitsList);
    let defaultBody = defaultBodyLines.join('\n').trim();
    if (!affectsProduct) {
      // Original commit bodies may carry BREAKING CHANGE footers; keep them from bumping semver.
      defaultBody = neutralizeBreakingFooters(defaultBody);
    }

    mergeParams.commit_title = defaultTitle.title;
    mergeParams.commit_message = defaultBody;
    core.info(
      `Using safe, initial-commit conventional fallback message:\nTitle: ${mergeParams.commit_title}\nBody:\n${mergeParams.commit_message}`,
    );
  }

  // Delete warning comments before merging
  await deleteBotCommentIfExists({ github, core, owner, repo, prNumber: parseInt(prNumber, 10) });

  core.info(`🚀 Merging PR #${prNumber} with Squash method...`);
  // Use GitHub CLI with --auto to leverage GitHub's native auto-merge backend.
  // This bypasses the REST API GITHUB_TOKEN merge restriction for fork PRs!
  try {
    const args = [
      'pr',
      'merge',
      prNumber,
      '--auto',
      '--squash',
      '--subject',
      mergeParams.commit_title,
      '--body',
      mergeParams.commit_message,
    ];
    await runGhWithMergeToken(args, { core, env: process.env });
    core.info(`PR #${prNumber} auto-merge enabled/merged successfully via GitHub CLI!`);
  } catch (err) {
    core.warning(`Failed to enable auto-merge via gh CLI: ${err.message}. Retrying direct merge via gh CLI...`);
    try {
      const args = [
        'pr',
        'merge',
        prNumber,
        '--squash',
        '--subject',
        mergeParams.commit_title,
        '--body',
        mergeParams.commit_message,
      ];
      await runGhWithMergeToken(args, { core, env: process.env });
      core.info(`PR #${prNumber} merged directly via gh CLI successfully!`);
    } catch (directErr) {
      core.warning(`Failed direct merge via gh CLI: ${directErr.message}. Retrying REST API merge with merge token...`);
      try {
        await withRetry(() => github.rest.pulls.merge(mergeParams), logRetries(core));
        core.info(`PR #${prNumber} merged via REST API successfully!`);
      } catch (apiErr) {
        core.error(`All merge attempts failed for PR #${prNumber}: ${apiErr.message}`);
        throw apiErr;
      }
    }
  }
};

/**
 * Builds the commit-type rules given to Copilot. Non-product changes may only use types
 * that do not trigger a release on release-please.
 * @param {boolean} affectsProduct - Whether the pull request touches the product paths
 * @param {string[]} productPaths - Prefixes from parseProductPaths
 * @returns {string} Prompt directive
 */
export function safetyDirective(affectsProduct, productPaths = []) {
  if (!affectsProduct) {
    return `CRITICAL REGULATORY CONSTRAINT: None of the files modified in this PR are inside the product paths (${describeProductPaths(productPaths)}). This is a non-product change (e.g. docs, tests, CI workflows).
Therefore, you MUST NOT use the 'feat', 'fix' or 'refactor' commit types, you MUST NOT use the '!' breaking-change indicator, and you MUST NOT write a 'BREAKING CHANGE' footer anywhere in the body (each of these triggers a release or semver bump on release-please).
Instead, you MUST use 'chore', 'ci', 'docs', 'style', 'test', or 'build' as the commit type (e.g. 'chore: update workflows' or 'test: add unit coverage').`;
  }
  return `Allowed types include: 'fix', 'feat', 'refactor', 'chore', 'docs', 'style', 'test'.
Use 'feat' for new features, 'fix' for bug fixes, and 'refactor' for code restructurings. Use '!' (e.g. 'feat!:') if there is a breaking change.`;
}

/**
 * Invokes the Copilot CLI inside the Nix environment to consolidate commit history into a high-quality Conventional Commit.
 */
async function craftSquashCommitMessage({ core, commitsList, affectsProduct, productPaths, process, feedback }) {
  core.info('Invoking Copilot Agent CLI to craft Conventional Squash Commit Message...');

  const directive = safetyDirective(affectsProduct, productPaths);

  let feedbackSection = '';
  if (feedback) {
    feedbackSection = `\n\n⚠️ PREVIOUS ATTEMPT FEEDBACK:\n${feedback}\n\nPlease correct your formatting and try again.`;
  }

  const prompt = `You are an expert Conventional Commits writer.
Given the following list of commits from a pull request, draft a clean, high-quality, consolidated Conventional Commit title and body for the final squash merge commit on main.

The first line of your response MUST be exactly the subject line matching the Conventional Commits format: 'type: description' (e.g. 'feat: support dynamic login').

${directive}${feedbackSection}

Don't use component scopes, just use 'type: description' or 'type!: description'.
Subject lines must not exceed 70 characters due to a GitHub limitation.
The rest of your response must be a clean, bulleted explanation of the detailed changes, separated from the title by a blank line. Do not output any markdown code blocks, prefixes like "Commit message:", or other conversational filler. Just the direct title and body.

Commits in PR:
${commitsList}
`;

  try {
    const promptFile = '.copilot-prompt.txt';
    await fs.writeFile(promptFile, prompt);

    const nixRunScript = `${process.env.GITHUB_WORKSPACE}/.github/workflows/scripts/nix-run.sh`;
    const promptContent = (await fs.readFile(promptFile, 'utf8')) || '';
    const args = ['--ci-only', 'copilot', '-s', '--yolo', '-p', promptContent];
    // Copilot calls a remote model, so transient failures (timeouts, rate limits, 5xx) are retried.
    const output = (
      await withRetry(
        () =>
          execFileSync(nixRunScript, args, {
            env: {
              ...process.env,
              GITHUB_TOKEN: process.env.GITHUB_TOKEN,
              COPILOT_GITHUB_TOKEN: process.env.GITHUB_TOKEN,
            },
          }),
        logRetries(core),
      )
    )
      .toString()
      .trim();

    await fs.rm(promptFile, { force: true });

    if (!output) {
      throw new Error('Copilot returned an empty response');
    }

    const lines = output.split('\n');
    const commitTitle = lines[0].trim();
    const commitMessage = lines.slice(1).join('\n').trim();

    return { commitTitle, commitMessage };
  } catch (err) {
    core.warning(`Copilot message generation failed: ${err.message}. Falling back to default.`);
    return null;
  }
}

/**
 * Validates a single commit title against Conventional Commits and strict product-boundary semver rules.
 */
export function validateCommitTitle(title, affectsProduct, productPaths = []) {
  const CONVENTIONAL_COMMIT_REGEXP =
    /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|env|dev)(?:\([^)]+\))?(!?): .+/i;

  if (!CONVENTIONAL_COMMIT_REGEXP.test(title)) {
    return {
      valid: false,
      reason:
        'Commit title does not follow Conventional Commits format. Expected "type: description" or "type(scope): description".',
    };
  }

  const match = title.match(/^([a-z]+)(?:\([^)]+\))?(!?):/i);
  const type = match[1].toLowerCase();
  const hasExclamation = match[2] === '!';

  if (!affectsProduct) {
    if (type === 'feat' || type === 'refactor' || type === 'fix' || hasExclamation) {
      return {
        valid: false,
        reason: `${nonProductLabel(productPaths)} must NOT use 'feat', 'refactor', 'fix', or '!' breaking-change indicators (which trigger incorrect semver bumps on release-please).`,
      };
    }
  }

  return { valid: true };
}

// Matches a breaking-change note at the start of a line, optionally behind list or quote
// markers, the way conventional-commit parsers read note keywords (case-insensitive).
const BREAKING_FOOTER_REGEXP = /^([\s|*>-]*)BREAKING[ -]CHANGE(?=[:\s]|$)/gim;

/**
 * Validates a full squash message: the title rules of validateCommitTitle plus, for
 * non-product changes, no BREAKING CHANGE footer in the body.
 * @param {string} title - Squash commit title
 * @param {string} body - Squash commit body
 * @param {boolean} affectsProduct - Whether the pull request touches the product paths
 * @param {string[]} productPaths - Prefixes from parseProductPaths
 * @returns {{valid: boolean, reason?: string}} Validation result
 */
export function validateSquashMessage(title, body, affectsProduct, productPaths = []) {
  const titleResult = validateCommitTitle(title, affectsProduct, productPaths);
  if (!titleResult.valid) {
    return titleResult;
  }
  if (!affectsProduct && new RegExp(BREAKING_FOOTER_REGEXP.source, 'im').test(body || '')) {
    return {
      valid: false,
      reason: `${nonProductLabel(productPaths)} must NOT include a 'BREAKING CHANGE' footer in the body (which triggers a major semver bump on release-please).`,
    };
  }
  return { valid: true };
}

/**
 * Rewrites BREAKING CHANGE footers so release tooling no longer reads them as notes.
 * Used for the fallback squash body of non-product changes.
 * @param {string} text - Commit body
 * @returns {string} Body with breaking-change notes relabelled
 */
export function neutralizeBreakingFooters(text) {
  return text.replace(BREAKING_FOOTER_REGEXP, '$1Non-product note (no release impact)');
}

/**
 * Builds the fallback squash title from the first commit's title when Copilot could not
 * produce a valid one. Untyped titles get "fix" ("chore" outside the product), and
 * version-bumping types outside the product are downgraded to "chore".
 * @param {string} title - First line of the initial commit message
 * @param {boolean} affectsProduct - Whether the pull request touches the product paths
 * @returns {{title: string, downgraded: boolean}} The title and whether its type was downgraded
 */
export function fallbackTitle(title, affectsProduct) {
  const CONVENTIONAL_COMMIT_REGEXP =
    /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|env|dev)(?:\([^)]+\))?(!?): .+/i;
  if (!CONVENTIONAL_COMMIT_REGEXP.test(title)) {
    // Non-product changes must not trigger a release, so they fall back to "chore".
    return { title: `${affectsProduct ? 'fix' : 'chore'}: ${title}`, downgraded: false };
  }
  if (!affectsProduct) {
    const typeMatch = title.match(/^([a-z]+)(?:\([^)]+\))?(!?):/i);
    const type = typeMatch[1].toLowerCase();
    const hasExclamation = typeMatch[2] === '!';
    if (type === 'feat' || type === 'refactor' || type === 'fix' || hasExclamation) {
      return { title: title.replace(/^([a-z]+)/i, 'chore').replace('!:', ':'), downgraded: true };
    }
  }
  return { title, downgraded: false };
}

/**
 * Deletes the warning comment if it exists.
 */
async function deleteBotCommentIfExists({ github, core, owner, repo, prNumber }) {
  const comments = await withRetry(
    () =>
      github.paginate(github.rest.issues.listComments, {
        owner,
        repo,
        issue_number: prNumber,
      }),
    logRetries(core),
  );

  const botComment = comments.find((c) => c.body && c.body.includes(COMMENT_SIGNATURE));
  if (botComment) {
    core.info(`Deleting old auto-merge warning comment on PR #${prNumber} before merging`);
    try {
      await withRetry(
        () =>
          github.rest.issues.deleteComment({
            owner,
            repo,
            comment_id: botComment.id,
          }),
        logRetries(core),
      );
    } catch (err) {
      core.warning(`Could not delete comment ${botComment.id}: ${err.message}`);
    }
  }
}
