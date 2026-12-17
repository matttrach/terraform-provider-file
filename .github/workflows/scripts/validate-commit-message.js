import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { logRetries } from './lib/log-retries.js';
import { withRetry } from './lib/with-retry.js';
import { describeProductPaths, nonProductLabel, parseProductPaths, touchesProduct } from './product-paths.js';

/**
 * Validates a single commit title against Conventional Commits and strict product-boundary semver rules.
 * This function is fully exported and modular for clean reuse across different workflows and scripts!
 * `productPaths` (from CI_PRODUCT_PATHS) is only used to word error messages.
 */
export function validateCommitTitle(title, affectsProduct, isMerge, productPaths = []) {
  // Allow and skip standard git merge commits (which have multiple parents)
  if (isMerge) {
    return { valid: true, isMerge: true };
  }

  const CONVENTIONAL_COMMIT_REGEXP = /^(refactor|feat|fix|docs|test|build|ci|chore|env|dev)(?:\([^)]+\))?(!?): .+/i;

  if (!CONVENTIONAL_COMMIT_REGEXP.test(title)) {
    return {
      valid: false,
      reason:
        `Commit message title does not follow Conventional Commits format. ` +
        `Expected "type: description" or "type(scope): description". ` +
        `Accepted types: refactor, feat, fix, docs, test, build, ci, chore, env, dev.` +
        `Got: "${title}"`,
    };
  }

  // Extract type and exclamation indicator from title
  const match = title.match(/^([a-z]+)(?:\([^)]+\))?(!?):/i);
  const type = match[1].toLowerCase();
  const hasExclamation = match[2] === '!';

  // Enforce strict product-boundary check for semver safety (non-product changes cannot use feat, refactor, or !)
  if (!affectsProduct) {
    if (type === 'feat' || type === 'refactor' || type === 'fix' || hasExclamation) {
      return {
        valid: false,
        reason: `${nonProductLabel(productPaths)} must NOT use 'feat', 'refactor', fix, or '!' breaking-change indicators (which trigger incorrect minor/major semver bumps on release-please).`,
      };
    }
  }

  return { valid: true };
}

/**
 * cspell's exit status when it ran and found misspellings; the words are on stdout.
 */
const CSPELL_ISSUES_FOUND = 1;

/**
 * Default spell checker: pipes the subject line through cspell (via nix-run) and returns the
 * misspelled words (newline separated, empty when clean). Throws when cspell cannot run.
 */
export function cspellSpellCheck(subjectLine, env) {
  // No shell: the workspace path is passed as the executable, so spaces or shell metacharacters
  // in it are never interpreted.
  const nixRun = path.join(env.GITHUB_WORKSPACE, '.github', 'workflows', 'scripts', 'nix-run.sh');
  try {
    return execFileSync(nixRun, ['--ci-only', 'cspell', 'stdin', '--quiet', '--words-only'], {
      input: subjectLine,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch (err) {
    // cspell exits 1 when it finds misspellings, so execFileSync throws with the words on stdout.
    // Anything else (no output, another status) means cspell could not run.
    const words = err.stdout?.toString().trim();
    if (err.status === CSPELL_ISSUES_FOUND && words) {
      return words;
    }
    throw err;
  }
}

/**
 * Main GHA Script runner function executed inside pull_request.yaml
 * `spellCheck` is injectable so small tests can stay hermetic (no subprocesses).
 */
export default async ({ github, context, core, process, spellCheck = cspellSpellCheck }) => {
  const prNumber = process.env.PR_NUMBER || context.payload.pull_request?.number || context.issue.number;
  if (!prNumber) {
    throw new Error('Could not determine pull request number from context');
  }

  const owner = context.repo.owner;
  const repo = context.repo.repo;

  core.info(`Retrieving commit messages for PR #${prNumber}...`);
  const commits = await withRetry(
    () =>
      github.paginate(github.rest.pulls.listCommits, {
        owner,
        repo,
        pull_number: prNumber,
      }),
    logRetries(core),
  );

  core.info(`Retrieving changed files list for PR #${prNumber}...`);
  const files = await withRetry(
    () =>
      github.paginate(github.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: prNumber,
      }),
    logRetries(core),
  );

  // Product paths come from the CI contract (CI_PRODUCT_PATHS); an empty list means every path is product.
  const productPaths = parseProductPaths(process.env.PRODUCT_PATHS);
  const prAffectsProduct = touchesProduct(files, productPaths);
  core.info(`PR #${prNumber} contains changes inside ${describeProductPaths(productPaths)}: ${prAffectsProduct}`);

  let allPassed = true;

  for (const c of commits) {
    const message = c.commit.message;
    const subjectLine = message.split('\n')[0].trim();
    core.info(`--------------------------------------------------`);
    core.info(`Checking message: "${subjectLine}"`);

    // Determine product impact per commit (evaluating commit files if available, falling back to PR-level)
    let affectsProduct = prAffectsProduct;
    if (c.sha && typeof github?.rest?.repos?.getCommit === 'function') {
      try {
        const commitDetail = await withRetry(
          () =>
            github.rest.repos.getCommit({
              owner,
              repo,
              ref: c.sha,
            }),
          logRetries(core),
        );
        const commitFiles = commitDetail.data?.files || [];
        if (commitFiles.length > 0) {
          affectsProduct = touchesProduct(commitFiles, productPaths);
        }
      } catch (err) {
        // Fall back to prAffectsProduct on fetch failure
        core.info(`Could not fetch files for commit ${c.sha} (${err.message}); using PR-level product scope.`);
      }
    }

    // 1. Empty Check
    if (!subjectLine) {
      core.error('Error: Commit message subject line is empty.');
      allPassed = false;
      continue;
    }

    // 2. Length Check (70 characters or less)
    if (subjectLine.length > 70) {
      core.error(
        `Error: Commit message subject line should be 70 characters or less, found ${subjectLine.length}. This is a GitHub constraint.`,
      );
      allPassed = false;
      continue;
    }

    // Determine if this is a standard git merge commit (any commit with 2 or more parent commits starting with "Merge")
    const isMergeCommit = c.parents && c.parents.length > 1;
    const isMerge = isMergeCommit && /^Merge\s+/i.test(subjectLine);

    // 3. Prefix & Semver Check
    const { valid, reason } = validateCommitTitle(subjectLine, affectsProduct, isMerge, productPaths);
    if (!valid) {
      core.error(`Error: ${reason}`);
      allPassed = false;
      continue;
    }

    if (isMerge) {
      continue;
    }

    // 4. Breaking change footer check for non-product commits
    if (!affectsProduct) {
      const hasBreakingFooter = /(^|\s)BREAKING[ -]CHANGE:/m.test(message);
      if (hasBreakingFooter) {
        core.error(
          `Error: ${nonProductLabel(productPaths)} must NOT use 'BREAKING CHANGE:' or 'BREAKING-CHANGE:' footers (which trigger unexpected SemVer major releases on release-please).`,
        );
        allPassed = false;
        continue;
      }
    }

    // 5. Spell Check
    if (!isMerge) {
      try {
        const words = spellCheck(subjectLine, process.env);

        if (words) {
          core.error(`Error: Commit message contains spelling errors on: ${words.replace(/\r?\n/g, ', ')}`);
          allPassed = false;
          continue;
        }
      } catch (err) {
        core.warning(`Spell check execution skipped or failed: ${err.message}`);
      }
    }

    core.info(`✅ Message "${subjectLine}" passed all checks.`);
  }

  if (!allPassed) {
    core.setFailed('Commit message validation failed. Please correct your commit messages.');
  } else {
    core.info('==================================================');
    core.info('All commit messages successfully validated!');
  }
};
