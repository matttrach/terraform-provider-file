/**
 * Shared helpers for medium-size tests: real processes (make, git, bash) on one
 * machine, inside throwaway temp directories, with no network access.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Directory holding the product scripts (.github/workflows/scripts). */
export const SCRIPTS_DIR = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
/** The .github directory of the repository under test. */
export const GITHUB_DIR = path.resolve(SCRIPTS_DIR, '..', '..');
/** Root of the repository that hosts the product. */
export const REPO_ROOT = path.resolve(GITHUB_DIR, '..');
export const CONTRACT = path.join(SCRIPTS_DIR, 'contract.mjs');

/**
 * Creates a temp directory populated with files.
 * @param {Record<string, string>} files - Relative path -> content
 * @param {string} [prefix] - Directory name prefix
 * @returns {string} Absolute path
 */
export function makeTempDir(files = {}, prefix = 'ci-medium-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  writeFiles(dir, files);
  return dir;
}

/**
 * Writes files below a directory, creating parents.
 * @param {string} dir - Base directory
 * @param {Record<string, string>} files - Relative path -> content
 */
export function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

/**
 * Removes a temp directory.
 * @param {string} dir - Directory to remove
 */
export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Environment without inherited make flags, so nested runs behave like a fresh shell. */
export function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.MAKEFLAGS;
  delete env.MFLAGS;
  delete env.MAKELEVEL;
  return env;
}

/**
 * Runs a command synchronously.
 * @param {string} cmd - Executable
 * @param {string[]} args - Arguments
 * @param {{ cwd?: string, env?: object, input?: string }} [options] - spawn options
 * @returns {{ status: number|null, stdout: string, stderr: string }} Result
 */
export function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: options.cwd,
    env: options.env || cleanEnv(),
    input: options.input,
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * Runs contract.mjs against a directory.
 * @param {string[]} args - CLI arguments
 * @param {object} [env] - Environment
 * @returns {{ status: number|null, stdout: string, stderr: string }} Result
 */
export function runContract(args, env) {
  return run(process.execPath, [CONTRACT, ...args], { env: env || cleanEnv() });
}

/**
 * Initializes a git repository with a committer identity and an initial commit.
 * @param {string} dir - Directory
 */
export function gitInit(dir) {
  const git = (...args) => {
    const res = run('git', args, { cwd: dir });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    }
    return res.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'ci@example.com');
  git('config', 'user.name', 'CI Test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'chore: initial');
  return git;
}

/** A Makefile that satisfies every contract target. */
export const COMPLIANT_MAKEFILE = [
  'ci-config:',
  "\t@echo 'CI_CONTRACT_VERSION=1'",
  "\t@echo 'CI_PRODUCT_PATHS=src/'",
  'lint:',
  '\t@echo lint',
  'build:',
  '\t@echo build',
  'test-small:',
  '\t@echo small',
  'test-medium:',
  '\t@echo medium',
  'test-large:',
  '\t@echo large',
  'test-large-cleanup:',
  '\t@echo cleanup',
  'deps-check:',
  '\t@echo deps',
  '.PHONY: ci-config lint build test-small test-medium test-large test-large-cleanup deps-check',
  '',
].join('\n');
