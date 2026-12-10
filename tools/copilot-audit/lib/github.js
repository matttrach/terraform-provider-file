import { withRetry } from '../../../.github/workflows/scripts/lib/with-retry.js';
import { runCommand } from '../../review/lib/exec.js';

export const REVIEW_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          path
          line
          comments(first: 100) { nodes { author { login } body url } }
        }
      }
    }
  }
}`;

/**
 * Fetches every review thread of a pull request with `gh api graphql`.
 * @param {object} options
 * @param {number} options.pr
 * @param {string} [options.repo] - `owner/name`; by default gh resolves the repository of `root`
 * @param {string} options.root - Working directory for gh
 * @param {typeof runCommand} [options.run] - Command runner (injected by tests)
 * @param {object} [options.retry] - `withRetry` options (tests inject `sleep`)
 * @returns {Promise<any[]>}
 */
export async function fetchReviewThreads({ pr, repo, root, run = runCommand, retry = {} }) {
  const [owner, name] = repo === undefined ? ['{owner}', '{repo}'] : repo.split('/');
  const threads = [];
  let cursor = null;
  do {
    const args = ['api', 'graphql', '-f', `query=${REVIEW_THREADS_QUERY}`];
    args.push('-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${pr}`);
    if (cursor !== null) {
      args.push('-f', `cursor=${cursor}`);
    }
    const page = await withRetry(() => ghPage(run, args, root, pr), retry);
    threads.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor !== null);
  return threads;
}

async function ghPage(run, args, root, pr) {
  const result = await run('gh', args, { cwd: root });
  if (result.code !== 0) {
    const err = new Error(`gh api graphql failed (exit ${result.code}): ${result.stderr.trim()}`);
    err.stderr = result.stderr;
    throw err;
  }
  const page = JSON.parse(result.stdout).data?.repository?.pullRequest?.reviewThreads;
  if (!page) {
    throw new Error(`pull request #${pr} was not found`);
  }
  return page;
}
