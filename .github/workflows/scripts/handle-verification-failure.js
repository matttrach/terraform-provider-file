import { logRetries } from './lib/log-retries.js';
import { withRetry } from './lib/with-retry.js'; // handle-verification-failure.js - Deletes or updates auto-merge status warning comments on failure.
// Conforms to github-script.instructions.md guidelines.

const COMMENT_SIGNATURE = '<!-- auto-merge-verification-signature -->';

export default async ({ github, context, core, process }) => {
  const owner = context.repo.owner;
  const repo = context.repo.repo;

  const prNumber = process.env.PR_NUMBER;
  if (!prNumber) {
    throw new Error('PR_NUMBER environment variable is required.');
  }

  const reasons = process.env.REASONS || 'Unknown verification reasons.';
  const ciPending = process.env.CI_PENDING === 'true';

  core.info(`Handling requirements validation failure for PR #${prNumber} (ciPending: ${ciPending})`);

  // Fetch PR to check current labels
  const { data: pr } = await withRetry(
    () =>
      github.rest.pulls.get({
        owner,
        repo,
        pull_number: parseInt(prNumber, 10),
      }),
    logRetries(core),
  );

  const hasReadyLabel = pr.labels.some((l) => l.name === 'ready-to-merge');

  // 1. Remove label if requirements aren't met
  if (hasReadyLabel) {
    core.info(`PR #${prNumber} requirements are not met. Removing "ready-to-merge" label.`);
    try {
      await withRetry(
        () =>
          github.rest.issues.removeLabel({
            owner,
            repo,
            issue_number: parseInt(prNumber, 10),
            name: 'ready-to-merge',
          }),
        logRetries(core),
      );
    } catch (err) {
      core.warning(`Could not remove "ready-to-merge" label: ${err.message}`);
    }
  }

  // 2. Post status comment
  const commentBody = `### 🤖 Auto-Merge Status

Thank you for your contribution! The auto-merge job ran, but this PR cannot be merged yet because the following requirements are missing:

${reasons}

*Please resolve these items so that the job can automatically merge your PR.*`;

  await updateOrPostComment({ github, core, owner, repo, prNumber: parseInt(prNumber, 10), message: commentBody });
};

async function updateOrPostComment({ github, core, owner, repo, prNumber, message }) {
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
  const fullBody = `${message}\n\n${COMMENT_SIGNATURE}`;

  if (botComment) {
    if (botComment.body !== fullBody) {
      core.info(`Updating existing status comment on PR #${prNumber}`);
      await withRetry(
        () =>
          github.rest.issues.updateComment({
            owner,
            repo,
            comment_id: botComment.id,
            body: fullBody,
          }),
        logRetries(core),
      );
    } else {
      core.info(`Status comment on PR #${prNumber} is already up to date`);
    }
  } else {
    core.info(`Posting new status comment on PR #${prNumber}`);
    await withRetry(
      () =>
        github.rest.issues.createComment({
          owner,
          repo,
          issue_number: prNumber,
          body: fullBody,
        }),
      logRetries(core),
    );
  }
}
