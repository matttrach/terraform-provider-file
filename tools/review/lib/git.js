import { runCommand } from './exec.js';

/**
 * Collects the change under review: everything from the merge base with `base` to the working tree
 * (committed, staged and unstaged), plus untracked files, which `git diff` does not show.
 * Excluded path prefixes are left out of the diff, the changed file list and the untracked list.
 * @param {object} options
 * @param {string} options.root - Repository root
 * @param {string} options.base - Ref to compare against, e.g. `origin/main`
 * @param {string[]} [options.exclude] - Path prefixes left out of the change
 * @param {typeof runCommand} [options.run] - Command runner (injected by tests)
 * @returns {Promise<{ base: string, mergeBase: string, diff: string, files: string[], untracked: string[] }>}
 */
export async function collectChanges({ root, base, exclude = [], run = runCommand }) {
  const mergeBase = (await git(run, root, ['merge-base', base, 'HEAD'])).trim();
  const diff = diffWithoutExcluded(await git(run, root, ['diff', '--no-color', '--no-ext-diff', mergeBase]), exclude);
  const files = lines(await git(run, root, ['diff', '--no-color', '--name-status', mergeBase])).filter(
    // A --name-status line is the status, then one path (or two for a rename or copy), tab separated.
    (entry) => !allExcluded(entry.split('\t').slice(1), exclude),
  );
  const untracked = withoutExcluded(
    lines(await git(run, root, ['ls-files', '--others', '--exclude-standard'])),
    exclude,
  );
  return { base, mergeBase, diff, files, untracked };
}

/**
 * Drops the file sections of a `git diff` whose paths all start with one of the prefixes.
 * @param {string} diff
 * @param {string[]} prefixes
 * @returns {string}
 */
export function diffWithoutExcluded(diff, prefixes) {
  if (prefixes.length === 0) {
    return diff;
  }
  return diff
    .split(/^(?=diff --git )/m)
    .filter((section) => !allExcluded(sectionPaths(section), prefixes))
    .join('');
}

/**
 * Returns the paths of one `git diff` file section: from the rename/copy and ---/+++ header lines,
 * or, for a section without them (a mode change, an empty or binary file), from the
 * `diff --git a/<path> b/<path>` line. Returns none for a section it can't parse, which is kept.
 * @param {string} section
 * @returns {string[]}
 */
function sectionPaths(section) {
  const paths = [];
  const [header, ...rest] = section.split('\n');
  for (const line of rest) {
    if (line.startsWith('@@')) {
      break;
    }
    const match = /^(?:(?:rename|copy) (?:from|to) |--- a\/|\+\+\+ b\/)(.*?)\t?$/.exec(line);
    if (match) {
      paths.push(match[1]);
    }
  }
  if (paths.length === 0 && header.startsWith('diff --git a/')) {
    // Without a rename the two paths are the same: `a/<path> b/<path>`, 2 * length + 5 characters.
    const both = header.slice('diff --git '.length);
    const candidate = both.slice(2, (both.length - 1) / 2);
    if (both === `a/${candidate} b/${candidate}`) {
      paths.push(candidate);
    }
  }
  return paths;
}

function allExcluded(paths, prefixes) {
  return paths.length > 0 && withoutExcluded(paths, prefixes).length === 0;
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
