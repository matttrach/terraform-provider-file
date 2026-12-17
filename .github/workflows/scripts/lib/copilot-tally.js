/**
 * Copilot audit verdicts: how a review thread's verdict is read and how a pull request's Copilot
 * threads are tallied. The merge gate (verify-pr-requirements.mjs) and the host repository's
 * tools/copilot-audit use the same rules, so this lives in the product.
 */

/** Verdicts a human (or the author's agent) gives each Copilot review thread. */
export const VERDICTS = Object.freeze(['accepted', 'rejected', 'duplicate']);

// A reply line such as `audit: accepted` or `Audit: rejected - covered by TestFoo`.
const MARKER = /^[ \t>*_-]*audit:\s*(accepted|rejected|duplicate)\b/gim;

/**
 * Reports whether a login belongs to Copilot (the same test the merge gate uses).
 * @param {string | undefined} login
 * @returns {boolean}
 */
export function isCopilot(login) {
  return typeof login === 'string' && login.toLowerCase().includes('copilot');
}

/**
 * Returns the thread's verdict: the last `audit: <verdict>` marker in a reply that Copilot did not
 * write, or null when there is none.
 * @param {{ comments: { nodes: { author?: { login: string } | null, body?: string }[] } }} thread
 * @returns {'accepted' | 'rejected' | 'duplicate' | null}
 */
export function verdictOf(thread) {
  let verdict = null;
  for (const comment of thread.comments.nodes.slice(1)) {
    if (isCopilot(comment.author?.login)) {
      continue;
    }
    for (const match of (comment.body ?? '').matchAll(MARKER)) {
      verdict = match[1].toLowerCase();
    }
  }
  return verdict;
}

/**
 * Tallies the Copilot review threads of one pull request by verdict.
 * @param {{ path?: string, line?: number | null, comments: { nodes: { author?: { login: string } | null, body?: string, url?: string }[] } }[]} threads
 * @returns {{ findings: number, accepted: number, rejected: number, duplicate: number, unmarked: { path: string, line: number | null, url: string, excerpt: string }[] }}
 */
export function tallyThreads(threads) {
  const tally = { findings: 0, accepted: 0, rejected: 0, duplicate: 0, unmarked: [] };
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (!first || !isCopilot(first.author?.login)) {
      continue;
    }
    tally.findings++;
    const verdict = verdictOf(thread);
    if (verdict === null) {
      tally.unmarked.push({
        path: thread.path ?? '',
        line: thread.line ?? null,
        url: first.url ?? '',
        excerpt: excerpt(first.body ?? ''),
      });
    } else {
      tally[verdict]++;
    }
  }
  return tally;
}

function excerpt(body) {
  const text = body.replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}
