// A same-named local function is not the approved helper: it never retries.
// prettier-ignore
function withRetry(fn) { // want: remote-call-retry
  return fn();
}

export function viaLocal(url) {
  return withRetry(() => fetch(url)); // want: remote-call-retry
}

// Not exported in place: Prettier 3.10 appends `;` to an `export function` under prettier-ignore.
// prettier-ignore
function viaParameter(withRetry, url) { // want: remote-call-retry
  return withRetry(() => fetch(url)); // want: remote-call-retry
}

export { viaParameter };

export function viaVariable(url) {
  const withRetry = (fn) => fn(); // want: remote-call-retry
  return withRetry(() => fetch(url)); // want: remote-call-retry
}
