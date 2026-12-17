import { logRetries } from './lib/log-retries.js';
import { withRetry } from './lib/with-retry.js';

export default async ({ github, context, core }) => {
  let prNumber;
  const parentRun = context.payload.workflow_run;

  if (parentRun && parentRun.pull_requests && parentRun.pull_requests.length > 0) {
    prNumber = parentRun.pull_requests[0].number;
    core.info(`Identified target PR #${prNumber} from workflow_run payload.`);
  } else if (parentRun) {
    try {
      const { data: runDetail } = await withRetry(
        () =>
          github.rest.actions.getWorkflowRun({
            owner: context.repo.owner,
            repo: context.repo.repo,
            run_id: parentRun.id,
          }),
        logRetries(core),
      );
      if (runDetail.pull_requests && runDetail.pull_requests.length > 0) {
        prNumber = runDetail.pull_requests[0].number;
        core.info(`Identified target PR #${prNumber} via API fetch.`);
      }
    } catch (err) {
      core.warning(`Failed to fetch workflow run details: ${err.message}`);
    }

    // Fallback 1: Query open pull requests associated with the head commit SHA
    if (!prNumber && parentRun.head_sha) {
      try {
        const associatedPRs = await withRetry(
          () =>
            github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit, {
              owner: context.repo.owner,
              repo: context.repo.repo,
              commit_sha: parentRun.head_sha,
            }),
          logRetries(core),
        );

        // Filter and defensively guard results
        const matchedPRs = associatedPRs.filter(
          (p) =>
            p.state === 'open' &&
            p.base?.repo?.owner?.login === context.repo.owner &&
            p.base?.repo?.name === context.repo.repo,
        );

        if (matchedPRs.length > 1) {
          core.setFailed(
            `Ambiguous associated PR match: Found ${matchedPRs.length} open pull requests associated with commit SHA: ${parentRun.head_sha}.`,
          );
          return;
        }

        if (matchedPRs.length === 1) {
          prNumber = matchedPRs[0].number;
          core.info(`Identified target PR #${prNumber} via associated commit SHA: ${parentRun.head_sha}`);
        }
      } catch (err) {
        core.warning(`Failed to fetch associated PRs by commit SHA: ${err.message}`);
      }
    }

    // Fallback 2: Search all open pull requests for matching head branch and repository owner, or head SHA
    if (!prNumber) {
      try {
        const openPRs = await withRetry(
          () =>
            github.paginate(github.rest.pulls.list, {
              owner: context.repo.owner,
              repo: context.repo.repo,
              state: 'open',
            }),
          logRetries(core),
        );

        const headOwner = parentRun.head_repository?.owner?.login;
        const matchingPRs = openPRs.filter(
          (p) =>
            (p.head.sha === parentRun.head_sha && (!headOwner || p.head.repo?.owner?.login === headOwner)) ||
            (parentRun.head_branch &&
              p.head.ref === parentRun.head_branch &&
              headOwner &&
              p.head.repo?.owner?.login === headOwner),
        );

        if (matchingPRs.length > 1) {
          core.setFailed(
            `Ambiguous PR match: Found ${matchingPRs.length} open pull requests matching head SHA or branch/owner.`,
          );
          return;
        }

        if (matchingPRs.length === 1) {
          prNumber = matchingPRs[0].number;
          core.info(`Identified target PR #${prNumber} from open PRs list by matching head SHA or branch/owner.`);
        }
      } catch (err) {
        core.warning(`Failed to search open pull requests: ${err.message}`);
      }
    }
  }

  if (!prNumber) {
    core.setFailed('Could not determine target PR number from payload.');
    return;
  }

  // Fetch PR details
  const { data: pr } = await withRetry(
    () =>
      github.rest.pulls.get({
        owner: context.repo.owner,
        repo: context.repo.repo,
        pull_number: prNumber,
      }),
    logRetries(core),
  );

  // Explicitly fail Release-please PRs to avoid GHA waste
  const isReleasePlease = pr.user?.login === 'release-please[bot]' && pr.head?.ref?.startsWith('release-please--');
  if (isReleasePlease) {
    core.setFailed(`Skipping execution: Release-please PR #${prNumber} is strictly exempt from automated merging.`);
    return;
  }

  return prNumber;
};
