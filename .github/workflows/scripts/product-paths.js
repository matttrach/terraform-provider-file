/**
 * Product-path helpers shared by commit validation and the merge executor.
 *
 * A repository declares its "product" paths through the CI contract key
 * CI_PRODUCT_PATHS (see .github/ci/CONTRACT.md). Commits that touch only
 * non-product paths must not trigger feature/major releases.
 *
 * An empty list means the whole repository is product, so no semver
 * restriction applies.
 */

/**
 * Parses a comma- or whitespace-separated list of path prefixes.
 * @param {string | undefined} raw - e.g. "internal/, cmd/"
 * @returns {string[]} Trimmed, non-empty prefixes
 */
export function parseProductPaths(raw) {
  if (!raw) {
    return [];
  }
  return String(raw)
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Reports whether a path is a product path or lies under one. A prefix matches only whole path
 * segments, so `src` (or `src/`) covers `src` and `src/a.go` but not `src-old/a.go`.
 * @param {string} name - Repository-relative file path
 * @param {string} prefix - Entry from parseProductPaths
 * @returns {boolean} True when name is prefix or inside it
 */
function underPrefix(name, prefix) {
  const dir = prefix.replace(/\/+$/, '');
  if (dir === '') {
    return true;
  }
  return name === dir || name.startsWith(`${dir}/`);
}

/**
 * Reports whether any changed file falls under a product path.
 * @param {Array<string | { filename: string, previous_filename?: string }>} files - Changed files (names or GitHub file objects)
 * @param {string[]} productPaths - Prefixes from parseProductPaths
 * @returns {boolean} True when a file is product code, or when no product paths are declared
 */
export function touchesProduct(files, productPaths) {
  if (productPaths.length === 0) {
    return true;
  }
  return files.some((f) => {
    // Renames report both sides; moving a file out of a product path still
    // changes the product, so check previous_filename too.
    const names = typeof f === 'string' ? [f] : [f.filename, f.previous_filename].filter(Boolean);
    return names.some((name) => productPaths.some((prefix) => underPrefix(name, prefix)));
  });
}

/**
 * Formats product paths for human-readable messages.
 * @param {string[]} productPaths - Prefixes from parseProductPaths
 * @returns {string} e.g. "'internal/'" or "'internal/', 'cmd/'"
 */
export function describeProductPaths(productPaths) {
  if (productPaths.length === 0) {
    return 'the repository (every path is product)';
  }
  return productPaths.map((p) => `'${p}'`).join(', ');
}

/**
 * Labels a non-product change for error messages.
 * @param {string[]} productPaths - Prefixes from parseProductPaths
 * @returns {string} e.g. "Non-product change (outside 'internal/')"
 */
export function nonProductLabel(productPaths) {
  if (productPaths.length === 0) {
    return 'Non-product change';
  }
  return `Non-product change (outside ${describeProductPaths(productPaths)})`;
}
