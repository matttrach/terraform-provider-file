import { exec, execFile, execFileSync, execSync, spawnSync } from 'node:child_process';

export function noOptions() {
  return execFileSync('gh', ['pr', 'view', '1']); // want: remote-call-timeout
}

export function optionsWithoutTimeout(env) {
  return execFileSync('gh', ['pr', 'merge', '1'], { env: { ...env, GH_TOKEN: env.TOKEN } }); // want: remote-call-timeout
}

export function optionsVariable(options) {
  return execFileSync('git', ['push', 'origin', 'main'], options); // want: remote-call-timeout
}

export function spreadOnly(base) {
  return execFileSync('git', ['fetch'], { ...base }); // want: remote-call-timeout
}

export function spreadArguments(rest) {
  return execFileSync('git', ['clone', 'url'], ...rest); // want: remote-call-timeout
}

export function disabledTimeouts() {
  execFileSync('git', ['pull'], { timeout: 0 }); // want: remote-call-timeout
  execFileSync('git', ['pull'], { timeout: null }); // want: remote-call-timeout
  execFileSync('git', ['pull'], { timeout: undefined }); // want: remote-call-timeout
  execFileSync('git', ['pull'], { timeout: -0 }); // want: remote-call-timeout
  execFileSync('git', ['pull'], { timeout: 1e309 }); // want: remote-call-timeout
  return execFileSync('git', ['pull'], { timeout: Infinity }); // want: remote-call-timeout
}

export function laterKeyTurnsTimeoutOff() {
  return execFileSync('gh', ['api', 'user'], { timeout: 60_000, timeout: 0 }); // want: remote-call-timeout
}

export function spreadAfterTimeout(base) {
  return execFileSync('git', ['fetch'], { timeout: 60_000, ...base }); // want: remote-call-timeout
}

export function computedKeyAfterTimeout(key) {
  return execFileSync('git', ['fetch'], { timeout: 60_000, [key]: 0 }); // want: remote-call-timeout
}

export function timeoutOutsideTheOptions(rest, done) {
  execFile('git', ['fetch'], done, { timeout: 60_000 }); // want: remote-call-timeout
  execFileSync('git', ['fetch'], { env: {} }, { timeout: 60_000 }); // want: remote-call-timeout
  exec('git fetch', done, { timeout: 60_000 }); // want: remote-call-timeout
  return execFileSync('git', ['fetch'], ...rest, { timeout: 60_000 }); // want: remote-call-timeout
}

export function timeoutAccessors() {
  execFileSync('git', ['fetch'], { get timeout() {} }); // want: remote-call-timeout
  execFileSync('git', ['fetch'], { timeout() {} }); // want: remote-call-timeout
  return execFileSync('git', ['fetch'], { set timeout(value) {} }); // want: remote-call-timeout
}

export function shellCommands(done) {
  execSync('git fetch origin'); // want: remote-call-timeout
  execSync("git 'fetch' origin"); // want: remote-call-timeout
  return exec('gh pr list', done); // want: remote-call-timeout
}

export function forwarded(args) {
  execFile.call(null, 'gh', ['api', 'user']); // want: remote-call-timeout
  execFile.apply(null, ['git', ['ls-remote', 'origin'], {}]); // want: remote-call-timeout
  spawnSync('gh', args); // want: remote-call-timeout
  return execFile.bind(null, 'git', ['push']); // want: remote-call-timeout
}

export function injectedExecFile(exec) {
  return exec('git', ['fetch', 'origin']); // want: remote-call-timeout
}

export function timeoutAfterCallback() {
  return execFile('gh', () => {}, { timeout: 60_000 }); // want: remote-call-timeout
}

export function notAConfiguredWrapper(sys, ghArgs) {
  return sys.execFileAsync('gh', ghArgs); // want: remote-call-timeout
}
