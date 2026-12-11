import fs from 'node:fs';
import path from 'node:path';
import { createMatcher } from './glob.js';

/**
 * Directory names that are never descended into, regardless of configuration. They hold
 * installed dependencies (`node_modules`, Python's `.venv`), never repository code.
 */
export const ALWAYS_SKIPPED_DIRS = Object.freeze(['.git', 'node_modules', '.venv']);

/**
 * Lists files under `root` whose forward-slash relative path matches `include` and not `exclude`.
 * Symbolic links are never followed (e.g. `.agents/` mirrors `.gemini/`), so every file is visited
 * exactly once. The result is sorted, making downstream output deterministic.
 * @param {string} root - Absolute directory to scan
 * @param {{ include: string[], exclude?: string[] }} scope
 * @returns {string[]} Relative paths using forward slashes
 */
export function listFiles(root, scope) {
  const included = createMatcher(scope.include);
  const excluded = createMatcher(scope.exclude ?? []);
  const out = [];
  const walk = (absDir, relDir) => {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!ALWAYS_SKIPPED_DIRS.includes(entry.name)) {
          walk(path.join(absDir, entry.name), rel);
        }
      } else if (entry.isFile() && included(rel) && !excluded(rel)) {
        out.push(rel);
      }
    }
  };
  walk(root, '');
  return out.sort();
}
