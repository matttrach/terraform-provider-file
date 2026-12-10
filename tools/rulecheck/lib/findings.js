/**
 * Shared finding model. Every rule, in every language, reports findings in this shape.
 *
 * The fingerprint deliberately excludes line and column numbers so that unrelated edits that
 * move code around do not churn the committed baseline.
 */

/**
 * @typedef {object} Finding
 * @property {string} rule - Rule ID
 * @property {string} file - Path relative to the scan root (forward slashes)
 * @property {number} line - 1-based line used for reporting and `// want:` matching
 * @property {number} col - 1-based column
 * @property {string} symbol - Enclosing unit, e.g. `getOctokit` or `Client.Do` or `<module>`
 * @property {string} detail - Discriminator within the symbol (may be empty)
 * @property {string} message - Human-readable explanation (not part of the fingerprint)
 */

/**
 * Normalizes a raw finding, filling defaults.
 * @param {Partial<Finding>} raw
 * @returns {Finding}
 */
export function makeFinding(raw) {
  return {
    rule: raw.rule,
    file: raw.file,
    line: raw.line ?? 1,
    col: raw.col ?? 1,
    symbol: raw.symbol ?? '<module>',
    detail: raw.detail ?? '',
    message: raw.message ?? '',
  };
}

/**
 * Returns the stable identity of a finding used for baseline comparison.
 * @param {{ rule: string, file: string, symbol: string, detail: string }} f
 * @returns {string}
 */
export function fingerprint(f) {
  return [f.rule, f.file, f.symbol, f.detail].join('|');
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sorts findings in place by file, line, column, rule, then detail and returns the array.
 * @param {Finding[]} findings
 * @returns {Finding[]}
 */
export function sortFindings(findings) {
  return findings.sort(
    (a, b) =>
      compare(a.file, b.file) ||
      a.line - b.line ||
      a.col - b.col ||
      compare(a.rule, b.rule) ||
      compare(a.detail, b.detail),
  );
}

/**
 * Appends `#n` ordinals so repeated (symbol, label) pairs within one file stay distinct.
 * @returns {(symbol: string, label: string) => string}
 */
export function createOrdinals() {
  const seen = new Map();
  return (symbol, label) => {
    const key = `${symbol}\u0000${label}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return `${label}#${n}`;
  };
}
