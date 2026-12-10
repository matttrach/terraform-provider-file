import { deepMerge } from '../lib/config.js';

export const id = 'test-size';

export const description =
  'Go tests follow the small/medium/large taxonomy: untagged (small) tests stay in-process, and tests under tiered roots declare a tier build tag.';

export const languages = ['go'];

/** This rule inspects test files, which the repository-wide Go scope excludes. */
export const defaultScope = Object.freeze({
  go: { include: ['**/*_test.go'], exclude: ['**/testdata/**', '**/vendor/**'] },
});

/** Default options. Repositories override them under `rules["test-size"]` in the config. */
export const DEFAULT_OPTIONS = Object.freeze({
  // Build tags that mark a test as medium or large.
  tierTags: ['medium', 'large'],
  // Directories whose tests must all be medium or large (e.g. a terratest module).
  tieredRoots: [],
  // Imports a small test may not use; a "/..." suffix matches the path and everything below it.
  forbiddenImports: ['os/exec', 'net', 'net/http', 'net/http/httptest', 'github.com/gruntwork-io/terratest/...'],
  // Package functions a small test may not call (filesystem, process and working-directory access).
  forbiddenCalls: [
    'os.Chdir',
    'os.Chmod',
    'os.Create',
    'os.CreateTemp',
    'os.Lstat',
    'os.Mkdir',
    'os.MkdirAll',
    'os.MkdirTemp',
    'os.Open',
    'os.OpenFile',
    'os.ReadDir',
    'os.ReadFile',
    'os.Remove',
    'os.RemoveAll',
    'os.Rename',
    'os.Stat',
    'os.WriteFile',
    'os/exec.Command',
    'os/exec.CommandContext',
  ],
  // Methods a small test may not call on any receiver (`t.TempDir()`, `t.Chdir()`).
  forbiddenMethods: ['TempDir', 'Chdir'],
});

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const files = ctx.files('go');
  if (files.length === 0) {
    return [];
  }
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  return ctx.runGoEngine('test-size', {
    dir: ctx.root,
    files,
    rule: id,
    tierTags: options.tierTags,
    tieredRoots: options.tieredRoots,
    forbiddenImports: options.forbiddenImports,
    forbiddenCalls: options.forbiddenCalls,
    forbiddenMethods: options.forbiddenMethods,
  });
}
