import { withRetry } from './lib/with-retry.js';

let saved;

// A remote function stored from inside the retry callback is called later without a retry.
// Even a local alias inside the callback is a value that could be stored this way, so every
// value use is reported.
export async function escapedFromCallback(octokit, url) {
  await withRetry(() => {
    saved = fetch; // want: remote-call-retry
    const get = octokit.rest.pulls.get; // want: remote-call-retry
    const { listFiles } = octokit.rest.pulls; // want: remote-call-retry
    return Promise.all([get({}), listFiles({})]);
  });
  return saved(url);
}
