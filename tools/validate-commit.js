#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_PRODUCT_ROOTS = ['internal/'];

export const CONVENTIONAL_COMMIT_REGEX = /^(refactor|feat|fix|docs|test|build|ci|chore|env|dev)(?:\([^)]+\))?(!?): .+/i;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Resolves product roots configured in .gemini/settings.json or falls back to defaults.
 * @param {string} [repoRoot=REPO_ROOT]
 * @returns {Promise<Array<string>>}
 */
export async function getProductRoots(repoRoot = REPO_ROOT) {
  try {
    const settingsPath = path.join(repoRoot, '.gemini/settings.json');
    const content = await fs.readFile(settingsPath, 'utf8');
    const settings = JSON.parse(content);
    if (settings.project?.productPaths && Array.isArray(settings.project.productPaths)) {
      return settings.project.productPaths;
    }
  } catch {
    // ignore and fall back
  }
  return DEFAULT_PRODUCT_ROOTS;
}

/**
 * Checks if a relative file path resides within one of the product root directories.
 * @param {string} filePath
 * @param {Array<string>} [roots=DEFAULT_PRODUCT_ROOTS]
 * @returns {boolean}
 */
export function fileAffectsProduct(filePath, roots = DEFAULT_PRODUCT_ROOTS) {
  if (!filePath) {
    return false;
  }
  const normalized = filePath.replace(/^[./]+/, '');
  return roots.some((root) => {
    const cleanRoot = root.replace(/^[./]+/, '');
    const dirRoot = cleanRoot.endsWith('/') ? cleanRoot : `${cleanRoot}/`;
    return normalized === cleanRoot.replace(/\/+$/, '') || normalized.startsWith(dirRoot);
  });
}

/**
 * Reads a NUL-separated list of repository-root-relative paths, as written by the git
 * skill's commit.js for `make lint-commit COMMIT_FILES_FILE=<path>`.
 * @param {string} filePath
 * @returns {Promise<Array<string>>}
 */
export async function readCommitFiles(filePath) {
  const content = await fs.readFile(filePath, 'utf8');
  return content.split('\0').filter(Boolean);
}

/**
 * Decides product impact for single-message validation. A file list (COMMIT_FILES_FILE or
 * --files-from) wins over the --affects-product / --no-affects-product flags, so local
 * checks use the same rule as CI, which derives impact from the changed files. The flags
 * apply only when no list is given; with neither, the result is null (inspect the index).
 * @param {object} params
 * @param {Array<string>|null} [params.files]
 * @param {boolean|null} [params.explicit]
 * @param {Array<string>} [params.roots]
 * @returns {boolean|null}
 */
export function resolveAffectsProduct({ files = null, explicit = null, roots = DEFAULT_PRODUCT_ROOTS }) {
  if (Array.isArray(files)) {
    return files.some((f) => fileAffectsProduct(f, roots));
  }
  return explicit;
}

/** How long to wait for cspell's stdin to finish or fail after the process exits. */
const STDIN_SETTLE_TIMEOUT_MS = 2000;

/**
 * Executes cspell on the provided commit message text.
 * .gemini/skills/git/scripts/commit.js has the same stdin handling (skills stay self-contained,
 * so it is not shared); keep the two in step.
 * @param {string} message
 * @param {string} [repoRoot=REPO_ROOT]
 * @param {Function} [execFileFn] - Injectable execFile (tests)
 * @returns {Promise<{valid: boolean, reason?: string}>}
 */
export async function checkSpelling(message, repoRoot = REPO_ROOT, execFileFn = execFile) {
  return new Promise((resolve) => {
    let stdinError = null;
    let stdinBroken = false;
    let stdinSettled = false;
    let onStdinSettled = null;
    const settleStdin = (err) => {
      if (stdinSettled) {
        return;
      }
      // cspell can exit before reading all input, e.g. after reporting a misspelling; that broken
      // pipe is expected and its exit status is reported instead. Any other write error fails the check.
      if (err && err.code === 'EPIPE') {
        stdinBroken = true;
      } else if (err) {
        stdinError = err;
      }
      stdinSettled = true;
      onStdinSettled?.();
    };
    const reportSpelling = (err, stdout, stderr) => {
      if (stdinError) {
        // cspell may not have received the whole message, so a clean exit proves nothing.
        return resolve({ valid: false, reason: `Spellcheck input could not be written: ${stdinError.message}` });
      }
      if (!err) {
        // A clean exit only proves the part cspell read, so unread input fails the check.
        return resolve(stdinBroken ? { valid: false, reason: 'Spellcheck input was not fully read' } : { valid: true });
      }
      const output = (stdout || '') + '\n' + (stderr || '');
      const issues = output
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes('Unknown word'));
      const words = issues
        .map((l) => {
          const m = l.match(/Unknown word \(([^)]+)\)/);
          return m ? m[1] : null;
        })
        .filter(Boolean);

      if (words.length === 0) {
        return resolve({ valid: false, reason: `Spellcheck execution failed: ${err.message}` });
      }

      const list = words.join(', ');
      const reason = `Commit message contains spelling errors on: ${list}`;
      return resolve({ valid: false, misspelled: list, reason });
    };
    const child = execFileFn(
      'cspell',
      ['stdin', '--no-summary', '--no-progress', '--config', path.join(repoRoot, 'cspell.json')],
      {
        cwd: repoRoot,
        timeout: 10000,
      },
      (err, stdout, stderr) => {
        if (err?.code === 'ENOENT') {
          return resolve({ valid: true, skipped: true });
        }
        // The exit callback does not wait for stdin, so a write error can still be on its way.
        // Decide only once stdin has finished, failed, or closed.
        const timer = setTimeout(
          () => settleStdin(new Error('stdin was still open after cspell exited')),
          STDIN_SETTLE_TIMEOUT_MS,
        );
        onStdinSettled = () => {
          clearTimeout(timer);
          reportSpelling(err, stdout, stderr);
        };
        if (stdinSettled) {
          onStdinSettled();
        }
      },
    );

    if (child.stdin) {
      child.stdin.on('error', settleStdin);
      child.stdin.on('finish', () => settleStdin(null));
      child.stdin.on('close', () => settleStdin(null));
      child.stdin.end(message);
    } else {
      settleStdin(null);
    }
  });
}

/**
 * Validates a single commit title against Conventional Commits and SemVer product boundaries.
 * @param {string} title
 * @param {boolean} [affectsProduct=false]
 * @param {boolean} [isMerge=false]
 * @returns {{valid: boolean, reason?: string, isMerge?: boolean}}
 */
export function validateCommitTitle(title, affectsProduct = false, isMerge = false) {
  if (isMerge) {
    return { valid: true, isMerge: true };
  }

  if (!title || !title.trim()) {
    return { valid: false, reason: 'Error: Commit message subject line is empty.' };
  }

  const subject = title.trim();

  if (subject.length > 70) {
    return {
      valid: false,
      reason: `Error: Commit subject line exceeds 70 characters (${subject.length}): '${subject}'`,
    };
  }

  if (!CONVENTIONAL_COMMIT_REGEX.test(subject)) {
    return {
      valid: false,
      reason:
        `Commit message title does not follow Conventional Commits format. ` +
        `Expected "type: description" or "type(scope): description". ` +
        `Accepted types: refactor, feat, fix, docs, test, build, ci, chore, env, dev. ` +
        `Got: "${subject}"`,
    };
  }

  const match = subject.match(/^([a-z]+)(?:\([^)]+\))?(!?):/i);
  if (!match) {
    return {
      valid: false,
      reason: `Commit message title format invalid: "${subject}"`,
    };
  }

  const type = match[1].toLowerCase();
  const hasExclamation = match[2] === '!';

  if (!affectsProduct) {
    if (type === 'feat' || type === 'refactor' || type === 'fix' || hasExclamation) {
      return {
        valid: false,
        reason:
          `Non-product change (outside product roots e.g. 'internal/') must NOT use 'feat', 'refactor', 'fix', or '!' breaking-change indicators ` +
          `(which trigger unexpected SemVer releases on release-please). Use 'chore:', 'docs:', 'dev:', etc.`,
      };
    }
  }

  return { valid: true };
}

/**
 * Synchronous validation of a commit message structure against Conventional Commits and product boundaries.
 * @param {object} params
 * @param {string} params.message
 * @param {boolean} [params.affectsProduct=false]
 * @param {boolean} [params.isMerge=false]
 * @returns {{valid: boolean, reason?: string, isMerge?: boolean}}
 */
export function validateCommitMessage({ message, affectsProduct = false, isMerge = false }) {
  if (!message || !message.trim()) {
    return { valid: false, reason: 'Missing commit message.' };
  }

  const subject = message.split('\n')[0].trim().replace(/\r$/, '');
  const titleValidation = validateCommitTitle(subject, affectsProduct, isMerge);
  if (!titleValidation.valid) {
    return titleValidation;
  }

  if (titleValidation.isMerge) {
    return { valid: true, isMerge: true };
  }

  if (!affectsProduct) {
    const hasBreakingFooter = /(^|\s)BREAKING[ -]CHANGE:/m.test(message);
    if (hasBreakingFooter) {
      return {
        valid: false,
        reason:
          "Non-product change (outside product roots e.g. 'internal/') must NOT use 'BREAKING CHANGE:' or 'BREAKING-CHANGE:' footers " +
          '(which trigger unexpected SemVer major releases on release-please).',
      };
    }
  }

  return { valid: true };
}

/**
 * Full asynchronous validation of a commit message including Conventional Commits, product boundary rules, and spellcheck.
 * @param {object} params
 * @param {string} params.message
 * @param {boolean} [params.affectsProduct=false]
 * @param {boolean} [params.isMerge=false]
 * @param {Function} [params.checkSpellingFn=checkSpelling]
 * @param {string} [params.repoRoot=REPO_ROOT]
 * @returns {Promise<{valid: boolean, reason?: string}>}
 */
export async function validateCommit({
  message,
  affectsProduct = false,
  isMerge = false,
  checkSpellingFn = checkSpelling,
  repoRoot = REPO_ROOT,
}) {
  const syncResult = validateCommitMessage({ message, affectsProduct, isMerge });
  if (!syncResult.valid) {
    return syncResult;
  }

  if (syncResult.isMerge) {
    return { valid: true };
  }

  const subject = message.split('\n')[0].trim();
  if (typeof checkSpellingFn === 'function') {
    const spellValidation = await checkSpellingFn(subject, repoRoot);
    if (!spellValidation.valid && !spellValidation.skipped) {
      return spellValidation;
    }
  }

  return { valid: true };
}

/**
 * Prints help instructions.
 */
export function printHelp() {
  console.log(`Usage: validate-commit.js [options]

Validates commit messages against Conventional Commits, SemVer product boundaries, and spell checking.

Options:
  -m, --message <text>     Validate a single commit message text
  --range <rev-range>      Validate commits within a git revision range (e.g. main..HEAD)
  -b, --base <branch>      Base branch for branch commits check (default: main or master)
  --affects-product        Declare that the changes affect product code
  --no-affects-product     Declare that the changes do not affect product code
  --files-from <path>      NUL-separated list of changed paths, relative to the repository root
  -h, --help               Show this help message

A value option followed by another option (e.g. '--files-from --affects-product') is an error.
Use the '=' form (e.g. '--files-from=-x') for a value that starts with '-'.

Environment:
  COMMIT_MSG               Message to validate (same as --message)
  COMMIT_FILES_FILE        Same as --files-from. When a file list is given, product impact is
                           computed from it and the --affects-product flags are ignored, so the
                           result matches CI. The flags apply only when no list is given.
  COMMIT_RANGE, COMMIT_BASE  Same as --range and --base

Default behavior:
  Validates all commits in current branch relative to base branch, or HEAD if on base branch.
`);
}

/**
 * Executes a git command and returns its stdout.
 * @param {Array<string>} args
 * @param {string} [cwd=REPO_ROOT]
 * @returns {Promise<string>}
 */
async function runGit(args, cwd = REPO_ROOT) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

/**
 * CLI runner for commit validation.
 */
async function main() {
  const args = process.argv.slice(2);

  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  let message = process.env.COMMIT_MSG || '';
  let range = process.env.COMMIT_RANGE || '';
  let baseBranch = process.env.COMMIT_BASE || '';
  let explicitAffectsProduct = null;
  let filesFrom = process.env.COMMIT_FILES_FILE || '';

  const valueOptions = new Set(['-m', '--message', '--range', '-b', '--base', '--files-from']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eqName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : null;
    if (eqName !== null && valueOptions.has(eqName) && arg.slice(arg.indexOf('=') + 1) === '') {
      console.error(`❌ Option '${eqName}' requires a value.`);
      process.exit(1);
    }
    if (valueOptions.has(arg) && (i + 1 >= args.length || args[i + 1] === '' || args[i + 1].startsWith('-'))) {
      // A bare option must not silently fall back to another source (e.g. the index) or take the
      // next option as its value. Use the '=' form for a value that starts with '-'.
      console.error(`❌ Option '${arg}' requires a value.`);
      process.exit(1);
    }
    if ((arg === '-m' || arg === '--message') && i + 1 < args.length) {
      message = args[i + 1];
      i++;
    } else if (arg.startsWith('-m=') || arg.startsWith('--message=')) {
      message = arg.slice(arg.indexOf('=') + 1);
    } else if (arg === '--range' && i + 1 < args.length) {
      range = args[i + 1];
      i++;
    } else if (arg.startsWith('--range=')) {
      range = arg.slice(arg.indexOf('=') + 1);
    } else if ((arg === '-b' || arg === '--base') && i + 1 < args.length) {
      baseBranch = args[i + 1];
      i++;
    } else if (arg.startsWith('-b=') || arg.startsWith('--base=')) {
      baseBranch = arg.slice(arg.indexOf('=') + 1);
    } else if (arg === '--files-from' && i + 1 < args.length) {
      filesFrom = args[i + 1];
      i++;
    } else if (arg.startsWith('--files-from=')) {
      filesFrom = arg.slice(arg.indexOf('=') + 1);
    } else if (arg === '--affects-product') {
      explicitAffectsProduct = true;
    } else if (arg === '--no-affects-product') {
      explicitAffectsProduct = false;
    }
  }

  const roots = await getProductRoots();

  // Mode 1: Validate direct message string
  if (message) {
    let files = null;
    if (filesFrom) {
      try {
        files = await readCommitFiles(filesFrom);
      } catch (err) {
        console.error(`❌ Failed to read the commit file list '${filesFrom}': ${err.message}`);
        process.exit(1);
      }
    }
    let affectsProduct = resolveAffectsProduct({ files, explicit: explicitAffectsProduct, roots });
    if (affectsProduct === null) {
      try {
        const stagedDiff = await runGit(['diff', '--cached', '--name-only']);
        const stagedFiles = stagedDiff.split('\n').filter(Boolean);
        affectsProduct = stagedFiles.some((f) => fileAffectsProduct(f, roots));
      } catch {
        affectsProduct = false;
      }
    }

    const result = await validateCommit({ message, affectsProduct });
    if (!result.valid) {
      console.error(`❌ ${result.reason}`);
      process.exit(1);
    }
    console.log('✅ Commit message is valid!');
    process.exit(0);
  }

  // Mode 2: Validate Git commits
  try {
    const currentBranch = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    const resolvedBase = baseBranch || (await resolveDefaultBranch());

    let revRange = range;
    if (!revRange) {
      if (currentBranch === resolvedBase) {
        revRange = 'HEAD~1..HEAD';
      } else {
        const mergeBase = await runGit(['merge-base', resolvedBase, 'HEAD']).catch(() => '');
        revRange = mergeBase ? `${mergeBase}..HEAD` : `${resolvedBase}..HEAD`;
      }
    }

    let commitShasStr;
    try {
      commitShasStr = await runGit(['rev-list', '--reverse', revRange]);
    } catch (err) {
      console.error(`❌ Failed to resolve commit range '${revRange}': ${err.message}`);
      process.exit(1);
    }
    const commitShas = commitShasStr ? commitShasStr.split('\n').filter(Boolean) : [];

    if (commitShas.length === 0) {
      console.log(`ℹ️ No commits found to validate in range ${revRange}.`);
      process.exit(0);
    }

    console.log(`🔍 Validating ${commitShas.length} commit(s) in range ${revRange}...`);

    let failed = false;

    for (const sha of commitShas) {
      const commitMsg = await runGit(['log', '-1', '--format=%B', sha]);
      const parentLine = await runGit(['rev-list', '--parents', '-n', '1', sha]);
      const isMultiParent = parentLine.split(/\s+/).length > 2;
      const subject = commitMsg.split('\n')[0].trim();
      const isMerge = isMultiParent && /^Merge\s+/i.test(subject);

      let affectsProduct = explicitAffectsProduct;
      if (affectsProduct === null) {
        let changedFilesStr;
        try {
          changedFilesStr = await runGit([
            '-c',
            'core.quotepath=false',
            'diff-tree',
            '--root',
            '--no-commit-id',
            '--name-only',
            '-r',
            sha,
          ]);
        } catch (err) {
          console.error(`❌ Failed to inspect files changed in commit ${sha}: ${err.message}`);
          process.exit(1);
        }
        const changedFiles = changedFilesStr ? changedFilesStr.split('\n').filter(Boolean) : [];
        affectsProduct = changedFiles.some((f) => fileAffectsProduct(f, roots));
      }

      const res = await validateCommit({
        message: commitMsg,
        affectsProduct,
        isMerge,
      });

      const shortSha = sha.slice(0, 7);

      if (!res.valid) {
        console.error(`❌ Commit ${shortSha} ("${subject}") failed validation:\n   ${res.reason}`);
        failed = true;
      } else {
        console.log(`  ✔ [${shortSha}] ${subject}`);
      }
    }

    if (failed) {
      process.exit(1);
    }

    console.log('✅ All commit messages valid!');
  } catch (err) {
    console.error(`❌ Error during commit validation: ${err.message}`);
    process.exit(1);
  }
}

async function resolveDefaultBranch() {
  try {
    const originHead = await runGit(['symbolic-ref', 'refs/remotes/origin/HEAD']);
    return originHead.replace(/^refs\/remotes\/origin\//, '');
  } catch {
    // fallback
  }
  return 'main';
}

/**
 * Reports whether this module is the process entry point. Compares canonical real paths, and
 * resolves the entry the way Node does, so symlinked directories, relative paths, and a path
 * without the `.js` extension still match.
 * @returns {boolean}
 */
function isMainModule() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    const entry = createRequire(import.meta.url).resolve(path.resolve(process.argv[1]));
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
