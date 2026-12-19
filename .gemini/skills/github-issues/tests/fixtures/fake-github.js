// Preloaded with `node --import` by the CLI tests so a script's main() runs end to end without
// reaching GitHub: `gh auth token` prints a fake token, and every fetch (Octokit's transport) is
// answered from the FAKE_GITHUB_RESPONSES JSON array ({status?, body} entries, used in order).
import { sys } from '../../scripts/auth.js';

const responses = JSON.parse(process.env.FAKE_GITHUB_RESPONSES || '[]');
const realExecFileAsync = sys.execFileAsync;

sys.execFileAsync = async (cmd, args, options) => {
  if (cmd === 'gh') {
    return { stdout: 'fake-gh-token\n', stderr: '' };
  }
  return realExecFileAsync(cmd, args, options);
};

globalThis.fetch = async (url) => {
  const next = responses.shift();
  if (!next) {
    // A 404 is not retried, so an unexpected request fails fast instead of waiting on backoff
    return new globalThis.Response(JSON.stringify({ message: `Unexpected request to ${url}` }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new globalThis.Response(JSON.stringify(next.body), {
    status: next.status ?? 200,
    headers: { 'content-type': 'application/json' },
  });
};
