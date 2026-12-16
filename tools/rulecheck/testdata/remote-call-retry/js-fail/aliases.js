// A remote function taken as a value can be called later outside any retry.
export async function aliases(octokit, custom, cond, use) {
  const get = octokit.rest.pulls.get; // want: remote-call-retry
  const request = fetch; // want: remote-call-retry
  const { listFiles } = octokit.rest.pulls; // want: remote-call-retry
  const chosen = custom ?? globalThis.fetch; // want: remote-call-retry
  const picked = cond ? octokit.graphql : custom; // want: remote-call-retry
  let later;
  later = octokit.request; // want: remote-call-retry
  use({ fetch }); // want: remote-call-retry
  use(octokit.paginate); // want: remote-call-retry
  const make = () => octokit.rest.issues.get; // want: remote-call-retry
  const list = [fetch]; // want: remote-call-retry
  return { get, request, listFiles, chosen, picked, later, make, list };
}

export function returned(octokit) {
  return octokit.graphql; // want: remote-call-retry
}

// A wrapper stored under another name is called by that name, so its calls escape the check.
export function decoratedElsewhere(octokit, wrap, client) {
  client.query = wrap(octokit.graphql); // want: remote-call-retry
  wrap(octokit.request); // want: remote-call-retry
}
