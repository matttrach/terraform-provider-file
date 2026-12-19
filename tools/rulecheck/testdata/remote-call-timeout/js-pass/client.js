import { exec, execFile, execFileSync, spawn } from 'node:child_process';

const GH_TIMEOUT_MS = 60_000;

export function literalTimeout() {
  return execFileSync('gh', ['pr', 'view', '1'], { encoding: 'utf8', timeout: 60_000 });
}

export function constantTimeout(env) {
  return execFileSync('gh', ['pr', 'merge', '1'], { env: { ...env, GH_TOKEN: env.TOKEN }, timeout: GH_TIMEOUT_MS });
}

export function shorthandTimeout(timeout) {
  return execFileSync('git', ['-C', 'repo', 'fetch', 'origin'], { timeout });
}

export function spreadNextToTimeout(base) {
  return execFileSync('git', ['push', 'origin', 'main'], { ...base, timeout: GH_TIMEOUT_MS });
}

export function timeoutAfterDisabledOne(base) {
  return execFileSync('git', ['pull'], { timeout: 0, ...base, timeout: 30_000 });
}

export function shellCommandWithCallback(done) {
  return exec('git ls-remote origin', { timeout: GH_TIMEOUT_MS }, done);
}

// A shell-style name called with a bare program is an injected execFile (`exec = execFileSync`).
export function injectedExecFile(args, exec = execFileSync) {
  return exec('gh', ['api', ...args], { timeout: GH_TIMEOUT_MS });
}

export function optionsWithoutArguments(key) {
  execFileSync('gh', { timeout: GH_TIMEOUT_MS });
  return execFileSync('git', ['fetch'], { [key]: 1, ['env']: {}, timeout: GH_TIMEOUT_MS });
}

export function forwarded(args) {
  execFile.call(null, 'gh', ['api', 'user'], { timeout: GH_TIMEOUT_MS });
  execFile.apply(null, ['git', ['clone', 'url'], { timeout: GH_TIMEOUT_MS }]);
  return spawn('gh', args, { stdio: 'inherit', timeout: GH_TIMEOUT_MS });
}

export function localCommands() {
  execFileSync('git', ['status', '--porcelain']);
  execFileSync('gh', ['auth', 'token']);
  exec('git rev-parse HEAD');
  return execFileSync('node', ['script.js']);
}

export function throughWrapper(sys, ghArgs) {
  return sys.execFileAsync('gh', ghArgs);
}

// Known limit: a git argument list that is not an array literal hides the subcommand, so the call
// is not checked (reporting it would also report every local git command run this way).
export function gitArgumentsVariable(args) {
  return execFileSync('git', args);
}

// Octokit and fetch are out of scope: they have their own request timeout handling.
export async function apiCalls(octokit, url) {
  await fetch(url);
  return octokit.rest.pulls.get({ owner: 'o', repo: 'r', pull_number: 1 });
}
