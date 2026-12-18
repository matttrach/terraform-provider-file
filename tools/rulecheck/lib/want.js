import fs from 'node:fs';
import path from 'node:path';
import { listFiles } from './files.js';

/**
 * Fixture expectations. A fixture line that should produce a finding carries a trailing comment
 * `// want: <rule-id>` (several IDs may be comma-separated). Where a formatter would move a
 * trailing comment, `// want-above: <rule-id>` on the following line targets the line above it.
 * The self-test requires the set of findings to equal the set of expectations exactly: no misses
 * and no extras. Markdown files carry the annotation inside an HTML comment
 * (`<!-- // want: <rule-id> -->`); a bare `// want:` in Markdown is ignored.
 */

const WANT_PATTERN = /\/\/\s*want(-above)?:\s*([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)/;
// Markdown prose and fenced examples may mention the syntax; only an HTML comment is a marker.
const MARKDOWN_WANT_PATTERN = /<!--\s*\/\/\s*want(-above)?:\s*([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)\s*-->/;

/**
 * Collects `file:line:rule` expectation keys from every source file under a fixture root.
 * @param {string} root
 * @returns {string[]} Sorted keys
 */
export function collectWants(root) {
  const keys = [];
  for (const file of listFiles(root, { include: ['**/*.{js,mjs,go,md}', '**/go.mod'] })) {
    const pattern = file.endsWith('.md') ? MARKDOWN_WANT_PATTERN : WANT_PATTERN;
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    lines.forEach((text, index) => {
      const match = pattern.exec(text);
      if (match) {
        const line = match[1] ? index : index + 1;
        for (const rule of match[2].split(',')) {
          keys.push(`${file}:${line}:${rule.trim()}`);
        }
      }
    });
  }
  return keys.sort();
}

/**
 * Converts findings into the same `file:line:rule` keys used by `collectWants`.
 * @param {import('./findings.js').Finding[]} findings
 * @returns {string[]} Sorted keys
 */
export function findingKeys(findings) {
  return findings.map((f) => `${f.file}:${f.line}:${f.rule}`).sort();
}
