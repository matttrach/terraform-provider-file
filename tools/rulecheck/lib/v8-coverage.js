import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Raw V8 coverage reader (the JSON files Node writes to `$NODE_V8_COVERAGE`).
 *
 * Raw V8 data is used instead of LCOV because it reports exact character offsets, which map
 * one-to-one onto parser node offsets. LCOV is line-based and cannot tell apart two functions on
 * the same line, and it omits functions nested inside functions that never ran.
 */

/**
 * @typedef {{ startOffset: number, endOffset: number, count: number }} Range
 */

/**
 * Reads every coverage file in `dir` and groups script range lists by root-relative path.
 * Each script instance (one per process that loaded it) contributes one flattened range list.
 * @param {string} dir
 * @param {string} root
 * @returns {Map<string, Range[][]>}
 */
export function readV8Coverage(dir, root) {
  const realRoot = fs.realpathSync(root);
  const byFile = new Map();
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort();
  for (const name of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    for (const script of data.result ?? []) {
      if (!script.url?.startsWith('file://')) {
        continue;
      }
      const rel = path.relative(realRoot, fileURLToPath(script.url)).split(path.sep).join('/');
      if (rel.startsWith('../') || path.isAbsolute(rel)) {
        continue;
      }
      const ranges = script.functions.flatMap((fn) => fn.ranges);
      if (!byFile.has(rel)) {
        byFile.set(rel, []);
      }
      byFile.get(rel).push(ranges);
    }
  }
  return byFile;
}

/**
 * Returns the execution count at a character offset: the count of the smallest range that
 * contains it (V8 ranges nest, and inner ranges override outer ones). Offsets outside every
 * range return 0.
 * @param {Range[]} ranges
 * @param {number} offset
 * @returns {number}
 */
export function countAt(ranges, offset) {
  let best = null;
  for (const r of ranges) {
    if (r.startOffset <= offset && offset < r.endOffset) {
      if (best === null || r.endOffset - r.startOffset <= best.endOffset - best.startOffset) {
        best = r;
      }
    }
  }
  return best === null ? 0 : best.count;
}
