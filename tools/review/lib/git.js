import { runCommand } from './exec.js';

/**
 * Collects the change under review: everything from the merge base with `base` to the working tree
 * (committed, staged and unstaged), plus untracked files, which `git diff` does not show.
 * @param {object} options
 * @param {string} options.root - Repository root
 * @param {string} options.base - Ref to compare against, e.g. `origin/main`
 * @param {string[]} [options.exclude] - Path prefixes left out of the untracked list
 * @param {typeof runCommand} [options.run] - Command runner (injected by tests)
 * @returns {Promise<{ base: string, mergeBase: string, diff: string, files: string[], untracked: string[] }>}
 */
export async function collectChanges({ root, base, exclude = [], run = runCommand }) {
  const mergeBase = (await git(run, root, ['merge-base', base, 'HEAD'])).trim();
  const diff = await git(run, root, ['diff', '--no-color', '--no-ext-diff', mergeBase]);
  const files = lines(await git(run, root, ['diff', '--no-color', '--name-status', mergeBase]));
  const untracked = withoutExcluded(
    lines(await git(run, root, ['ls-files', '--others', '--exclude-standard'])),
    exclude,
  );
  return { base, mergeBase, diff, files, untracked };
}

/**
 * Lists the tracked files, minus excluded path prefixes.
 * @param {object} options
 * @param {string} options.root
 * @param {string[]} [options.exclude]
 * @param {typeof runCommand} [options.run]
 * @returns {Promise<string[]>}
 */
export async function listTrackedFiles({ root, exclude = [], run = runCommand }) {
  return withoutExcluded(lines(await git(run, root, ['ls-files'])), exclude);
}

/**
 * Drops paths that start with one of the prefixes.
 * @param {string[]} paths
 * @param {string[]} prefixes
 * @returns {string[]}
 */
export function withoutExcluded(paths, prefixes) {
  return paths.filter((p) => !prefixes.some((prefix) => p.startsWith(prefix)));
}

async function git(run, root, args) {
  const result = await run('git', args, { cwd: root });
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${result.code}): ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function lines(text) {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '');
}
