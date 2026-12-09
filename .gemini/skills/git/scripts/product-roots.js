#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { isMainModule } from './is-main-module.js';

/**
 * Last-resort product roots used only when a repository has neither a
 * configured `project.productPaths` in `.gemini/settings.json` nor any
 * detectable Go source directories.
 */
export const DEFAULT_PRODUCT_ROOTS = ['internal/'];

/**
 * File name suffixes that mark test files. A product-root file whose name ends with one
 * of these is a test change, not a product change, so it cannot justify `feat`/`fix`.
 * Override with `project.testFileSuffixes` in `.gemini/settings.json` (an empty array
 * disables the exclusion).
 */
export const DEFAULT_TEST_FILE_SUFFIXES = ['_test.go'];

/**
 * Top-level directories that hold Go code but are never product code.
 */
export const NON_PRODUCT_DIRS = new Set([
  'bin',
  'build',
  'dist',
  'doc',
  'docs',
  'example',
  'examples',
  'hack',
  'node_modules',
  'plans',
  'script',
  'scripts',
  'test',
  'testdata',
  'tests',
  'third_party',
  'tools',
  'vendor',
  'website',
]);

const MAX_DETECTION_DEPTH = 4;

/**
 * Reports whether a directory contains a `.go` file within maxDepth levels.
 * @param {string} dir
 * @param {number} depth
 * @returns {Promise<boolean>}
 */
async function containsGoSource(dir, depth = 0) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.go')) {
      return true;
    }
  }
  if (depth >= MAX_DETECTION_DEPTH) {
    return false;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      if (await containsGoSource(path.join(dir, entry.name), depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Detects product roots from the repository layout: every top-level, non-hidden
 * directory containing Go sources, excluding well-known non-product directories
 * (tests, examples, docs, tooling, vendored code), plus root-level Go source files
 * (for example a provider's `main.go` entrypoint). Directories are returned with a
 * trailing slash; root-level files are returned as exact paths, which
 * `fileAffectsProduct` matches exactly.
 * @param {string} repoRoot
 * @returns {Promise<Array<string>>} Sorted roots (empty when none found)
 */
export async function detectProductRoots(repoRoot) {
  let entries;
  try {
    entries = await fs.readdir(repoRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = entries.filter(
    (e) => e.isDirectory() && !e.name.startsWith('.') && !NON_PRODUCT_DIRS.has(e.name.toLowerCase()),
  );
  const hasGo = await Promise.all(candidates.map((e) => containsGoSource(path.join(repoRoot, e.name))));
  const dirs = candidates.filter((_, i) => hasGo[i]).map((e) => `${e.name}/`);
  const rootGoFiles = entries
    .filter((e) => e.isFile() && !e.name.startsWith('.') && e.name.endsWith('.go'))
    .map((e) => e.name);
  return [...dirs, ...rootGoFiles].sort();
}

/**
 * Reads `project.productPaths` from `<repoRoot>/.gemini/settings.json`.
 * @param {string} repoRoot
 * @returns {Promise<Array<string>|null>} Configured roots, or null when unset/invalid
 */
export async function readConfiguredProductRoots(repoRoot) {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(repoRoot, '.gemini', 'settings.json'), 'utf8'));
    const paths = parsed?.project?.productPaths;
    if (Array.isArray(paths) && paths.length > 0 && paths.every((p) => typeof p === 'string' && p.trim())) {
      return paths;
    }
  } catch {
    // Missing or unparseable settings fall through to detection.
  }
  return null;
}

/**
 * Reads `project.testFileSuffixes` from `<repoRoot>/.gemini/settings.json`.
 * @param {string} repoRoot
 * @returns {Promise<Array<string>>} Configured suffixes, or DEFAULT_TEST_FILE_SUFFIXES when unset/invalid
 */
export async function readTestFileSuffixes(repoRoot) {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(repoRoot, '.gemini', 'settings.json'), 'utf8'));
    const suffixes = parsed?.project?.testFileSuffixes;
    if (Array.isArray(suffixes) && suffixes.every((s) => typeof s === 'string' && s.trim())) {
      return suffixes;
    }
  } catch {
    // Missing or unparseable settings fall through to the default.
  }
  return [...DEFAULT_TEST_FILE_SUFFIXES];
}

/**
 * Resolves product roots for a repository: configured `project.productPaths`
 * first, then layout detection, then DEFAULT_PRODUCT_ROOTS. Also returns the
 * test file suffixes that `fileAffectsProduct` excludes.
 * @param {string} repoRoot
 * @returns {Promise<{roots: Array<string>, source: 'settings'|'detected'|'default', testFileSuffixes: Array<string>}>}
 */
export async function resolveProductRoots(repoRoot) {
  const testFileSuffixes = await readTestFileSuffixes(repoRoot);
  const configured = await readConfiguredProductRoots(repoRoot);
  if (configured) {
    return { roots: configured, source: 'settings', testFileSuffixes };
  }
  const detected = await detectProductRoots(repoRoot);
  if (detected.length > 0) {
    return { roots: detected, source: 'detected', testFileSuffixes };
  }
  return { roots: [...DEFAULT_PRODUCT_ROOTS], source: 'default', testFileSuffixes };
}

/**
 * Checks whether a relative file path belongs to product code. Test files (names ending
 * with one of `testFileSuffixes`) never count as product code, even inside a product root.
 * @param {string} filePath - Path to evaluate
 * @param {Array<string>} [productRoots] - Product directory roots
 * @param {object} [options]
 * @param {Array<string>} [options.testFileSuffixes] - Test file suffixes to exclude
 * @returns {boolean}
 */
export function fileAffectsProduct(
  filePath,
  productRoots = DEFAULT_PRODUCT_ROOTS,
  { testFileSuffixes = DEFAULT_TEST_FILE_SUFFIXES } = {},
) {
  if (!filePath) {
    return false;
  }
  const normalized = filePath.replace(/^[./]+/, '');
  if (testFileSuffixes.some((suffix) => normalized.endsWith(suffix))) {
    return false;
  }
  for (const root of productRoots) {
    const cleanRoot = root.replace(/^[./]+/, '');
    const dirRoot = cleanRoot.endsWith('/') ? cleanRoot : `${cleanRoot}/`;
    if (normalized === cleanRoot.replace(/\/+$/, '') || normalized.startsWith(dirRoot)) {
      return true;
    }
  }
  return false;
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: product-roots.js [repo_root]

Prints the product roots used by commit validation (feat/fix and breaking
changes are only allowed when product files change) and where they came from.

Resolution order:
  1. project.productPaths in <repo_root>/.gemini/settings.json
  2. Top-level directories containing Go sources (excluding tests, examples,
     docs, tooling, and vendored code), plus root-level .go files
  3. ${JSON.stringify(DEFAULT_PRODUCT_ROOTS)}

Test files (default suffixes ${JSON.stringify(DEFAULT_TEST_FILE_SUFFIXES)}, override with
project.testFileSuffixes) never count as product files, even inside a product root.

Arguments:
  repo_root                    Repository root (default: current directory)

Options:
  -h, --help                   Show this help message
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    return;
  }
  const root = path.resolve(args[0] || process.cwd());
  const { roots, source } = await resolveProductRoots(root);
  console.log(`${source}: ${roots.join(' ')}`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  });
}
