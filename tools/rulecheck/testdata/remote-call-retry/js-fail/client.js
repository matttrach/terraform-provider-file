import { execFileSync } from 'node:child_process';
import { withRetry } from './lib/with-retry.js';

export async function getPull(octokit, owner, repo, number) {
  const { data } = await octokit.rest.pulls.get({ owner, repo, pull_number: number }); // want: remote-call-retry
  return data;
}

export async function listAll(octokit, query) {
  const pages = await octokit.paginate(octokit.rest.issues.listForRepo, query); // want: remote-call-retry
  const meta = await octokit.graphql('query { viewer { login } }'); // want: remote-call-retry
  return { pages, meta };
}

export async function download(url) {
  const res = await fetch(url); // want: remote-call-retry
  return res.text();
}

// Calling a remote function through .call, .apply or .bind is still a remote call.
export async function forwarded(octokit, url) {
  await fetch.call(globalThis, url); // want: remote-call-retry
  await octokit.graphql.apply(octokit, ['query { viewer { login } }']); // want: remote-call-retry
  return fetch.bind(globalThis); // want: remote-call-retry
}

// A callback that is not passed directly to withRetry is not protected.
export async function indirect(url) {
  const attempt = () => fetch(url); // want: remote-call-retry
  return withRetry(attempt);
}

export function shellOut(git, dir) {
  execFileSync('gh', ['pr', 'view', '1']); // want: remote-call-retry
  execFileSync('git', ['push', 'origin', 'main']); // want: remote-call-retry
  execFileSync('git', ['--git-dir', dir, '--no-pager', 'fetch']); // want: remote-call-retry
  return git.fetch('origin'); // want: remote-call-retry
}
