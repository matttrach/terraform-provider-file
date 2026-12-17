import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withRetrySuite } from '../../.github/workflows/scripts/tests/small/with-retry.suite.js';

/**
 * Tests every byte-identical copy of the canonical retry helper shipped with the skills, so each
 * copy is exercised (and measured by rulecheck's no-untested-code) exactly like the original.
 * The canonical helper itself is tested by the CI product's tests/small/with-retry.test.js.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CANONICAL = '.github/workflows/scripts/lib/with-retry.js';
const COPIES = ['git', 'github-ci', 'github-issues', 'github-pr'].map(
  (skill) => `.gemini/skills/${skill}/scripts/lib/with-retry.js`,
);

test('every copy is byte-identical to the canonical helper', () => {
  const canonical = fs.readFileSync(path.join(REPO_ROOT, CANONICAL));
  for (const copy of COPIES) {
    assert.ok(fs.readFileSync(path.join(REPO_ROOT, copy)).equals(canonical), `${copy} drifted from ${CANONICAL}`);
  }
});

for (const file of COPIES) {
  describe(file, async () => {
    withRetrySuite(await import(pathToFileURL(path.join(REPO_ROOT, file)).href));
  });
}
