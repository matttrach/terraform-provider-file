/**
 * `withRetry` options that log each retry as a GitHub Actions warning.
 * @param {{ warning: (message: string) => void }} core - The actions/github-script `core` object
 * @returns {{ onRetry: (info: { attempt: number, delayMs: number, error: any }) => void }}
 */
export function logRetries(core) {
  return {
    onRetry: ({ attempt, delayMs, error }) =>
      core.warning(`API call failed (retry ${attempt}): ${error?.message}. Retrying in ${Math.round(delayMs)}ms...`),
  };
}
