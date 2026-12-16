import { withRetry as retry } from './lib/with-retry.js';

// The approved helper may be imported under another name.
export function renamed(url) {
  return retry(() => fetch(url));
}

// Remote functions taken as values inside the retry callback are retried with it.
export function aliasedInside(octokit) {
  return retry(() => {
    const get = octokit.rest.pulls.get;
    const { listFiles } = octokit.rest.pulls;
    return Promise.all([get({}), listFiles({})]);
  });
}

// Bindings, tests and reads through a remote function are not values that can be called later.
export function notValues(deps, octokit, use) {
  const { fetch } = deps;
  const { data } = octokit;
  const available = typeof globalThis.fetch === 'function' ? 1 : 0;
  const endpoint = octokit.rest.pulls.get.endpoint;
  const shape = { [octokit.request]: 1 };
  use(octokit.rest.pulls);
  return { hasFetch: fetch !== undefined, data, available, endpoint, shape };
}

// Decorating a remote function in place keeps every call site named, and checked, as remote.
export function decorated(octokit, wrap) {
  octokit.graphql = wrap(octokit.graphql);
}
