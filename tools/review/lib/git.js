import { Buffer } from 'node:buffer';
import { runCommand } from './exec.js';

/**
 * Collects the change under review: everything from the merge base with `base` to the working tree
 * (committed, staged and unstaged), plus untracked files, which `git diff` does not show.
 * Excluded path prefixes are left out of the diff, the changed file list and the untracked list.
 * Paths git quotes are decoded before they are compared, and the untracked list holds the decoded paths.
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
    (entry) => !allExcluded(entry.split('\t').slice(1).map(unquotePath), exclude),
  );
  const untracked = withoutExcluded(
    lines(await git(run, root, ['ls-files', '--others', '--exclude-standard'])).map(unquotePath),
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
 * `diff --git a/<path> b/<path>` line. Git quotes a path with unusual characters (see unquotePath),
 * so each path is decoded before it is compared. Returns none for a section it can't parse, which is kept.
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
    const renamed = /^(?:rename|copy) (?:from|to) (.*)$/.exec(line);
    if (renamed) {
      paths.push(unquotePath(renamed[1]));
      continue;
    }
    const side = /^(?:---|\+\+\+) (.*?)\t?$/.exec(line);
    const path = side ? /^[ab]\/(.*)$/s.exec(unquotePath(side[1])) : null;
    if (path) {
      paths.push(path[1]);
    }
  }
  if (paths.length === 0 && header.startsWith('diff --git ')) {
    // Without a rename the two paths are the same: `a/<path> b/<path>`, 2 * length + 5 characters,
    // or `"a/<path>" "b/<path>"` when quoted, 2 * length + 9 characters.
    const both = header.slice('diff --git '.length);
    const q = both.startsWith('"') ? '"' : '';
    const candidate = both.slice(q.length + 2, (both.length - 1) / 2 - q.length);
    if (both === `${q}a/${candidate}${q} ${q}b/${candidate}${q}`) {
      paths.push(unquotePath(`${q}${candidate}${q}`));
    }
  }
  return paths;
}

// The C-style escapes git uses in a quoted path, besides a backslash followed by 3 octal digits.
const ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * Decodes a path that git quoted because it has a non-ASCII byte, a control character, a double
 * quote or a backslash: `"plans/\303\251.txt"` is `plans/é.txt`. Returns any other text unchanged.
 * @param {string} text
 * @returns {string}
 */
export function unquotePath(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) {
    return text;
  }
  const chars = Array.from(text.slice(1, -1));
  const bytes = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== '\\') {
      bytes.push(...Buffer.from(chars[i], 'utf8'));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(chars.slice(i + 1, i + 4).join(''));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    const next = chars[i + 1] ?? '\\';
    bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

function allExcluded(paths, prefixes) {
  return paths.length > 0 && withoutExcluded(paths, prefixes).length === 0;
}

/**
 * Lists the tracked files, decoded from git's quoting, minus excluded path prefixes.
 * @param {object} options
 * @param {string} options.root
 * @param {string[]} [options.exclude]
 * @param {typeof runCommand} [options.run]
 * @returns {Promise<string[]>}
 */
export async function listTrackedFiles({ root, exclude = [], run = runCommand }) {
  return withoutExcluded(lines(await git(run, root, ['ls-files'])).map(unquotePath), exclude);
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
