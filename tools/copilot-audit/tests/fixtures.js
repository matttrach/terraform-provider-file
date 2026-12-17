/** Builders shared by the copilot-audit tests. */

export const COPILOT = 'copilot-pull-request-reviewer';

export function comment(login, body, url = '') {
  return { author: login === null ? null : { login }, body, url };
}

export function thread(comments, { path = 'a.go', line = 1 } = {}) {
  return { path, line, comments: { nodes: comments } };
}

/** A Copilot thread with an optional verdict reply from the author. */
export function copilotThread(verdict, options = {}) {
  const replies = verdict === null ? [] : [comment('author', `Fixed.\naudit: ${verdict}`)];
  return thread([comment(COPILOT, 'Possible bug here', `https://example.test/${verdict}`), ...replies], options);
}

/** A valid entry with `accepted` escapes and `noise` rejected findings. */
export function entry(pr, accepted = 0, noise = 0) {
  return { pr, recorded: '2026-01-01', findings: accepted + noise, accepted, rejected: noise, duplicate: 0 };
}

/** One GraphQL page of review threads, as gh prints it. */
export function page(nodes, endCursor = null) {
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: { reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } },
      },
    },
  });
}

/** One GraphQL page of a review thread's comments, as gh prints it. */
export function commentsPage(nodes, endCursor = null) {
  return JSON.stringify({
    data: { node: { comments: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } } },
  });
}
