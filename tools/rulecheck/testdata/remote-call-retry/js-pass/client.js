import { execFileSync } from 'node:child_process';
import { withRetry } from './lib/with-retry.js';

export async function getPull(octokit, owner, repo, number) {
  const { data } = await withRetry(() => octokit.rest.pulls.get({ owner, repo, pull_number: number }));
  return data;
}

export async function listAll(octokit, query) {
  return withRetry(async () => {
    const pages = await octokit.paginate(octokit.rest.issues.listForRepo, query);
    const meta = await octokit.graphql('query { viewer { login } }');
    return { pages, meta };
  });
}

export async function download(url) {
  return withRetry(async function attempt() {
    const res = await fetch(url);
    return res.text();
  });
}

export function viewPr(number) {
  return withRetry(() => execFileSync('gh', ['pr', 'view', String(number)]));
}

// Local-only commands are not remote calls.
export function localOnly() {
  execFileSync('gh', ['auth', 'token']);
  execFileSync('git', ['status', '--porcelain']);
  return [1, 2].map((n) => n * 2);
}
