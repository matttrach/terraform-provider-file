import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.js';
import { runRules } from '../lib/runner.js';
import { collectWants, findingKeys } from '../lib/want.js';
import { RULES } from '../rules/index.js';

/**
 * Rule self-test. Every rule must ship, for every language it declares, at least one fixture
 * that must pass (`<lang>-pass*`, no findings) and one that must fail (`<lang>-fail*`, at least one
 * finding). Findings must match the fixture's `// want:` annotations exactly, so a rule that stops
 * detecting anything (a silently dead rule) or starts over-reporting fails this test.
 */

const TESTDATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'testdata');
const CASE_PATTERN = /^(js|go)-(pass|fail)(?:-[a-z0-9-]+)?$/;

function fixtureCases(ruleId) {
  const dir = path.join(TESTDATA, ruleId);
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

test('every testdata directory belongs to a registered rule', () => {
  const known = RULES.map((r) => r.id);
  const dirs = fs
    .readdirSync(TESTDATA, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  assert.deepEqual(
    dirs.filter((d) => !known.includes(d)),
    [],
  );
});

for (const rule of RULES) {
  describe(`rule ${rule.id}`, () => {
    const cases = fixtureCases(rule.id);

    test('has well-named pass and fail fixtures for every declared language', () => {
      for (const name of cases) {
        assert.match(
          name,
          CASE_PATTERN,
          `fixture directory ${rule.id}/${name} must be named <lang>-<pass|fail>[-suffix]`,
        );
        assert.ok(
          rule.languages.includes(name.split('-')[0]),
          `${rule.id}/${name} targets a language the rule does not declare`,
        );
      }
      for (const lang of rule.languages) {
        for (const kind of ['pass', 'fail']) {
          assert.ok(
            cases.some((c) => c.startsWith(`${lang}-${kind}`)),
            `rule ${rule.id} is missing a ${lang}-${kind} fixture under testdata/${rule.id}/`,
          );
        }
      }
    });

    for (const name of cases.filter((c) => CASE_PATTERN.test(c))) {
      test(`fixture ${name}`, async () => {
        const root = path.join(TESTDATA, rule.id, name);
        const wants = collectWants(root);
        if (name.includes('-pass')) {
          assert.deepEqual(wants, [], 'pass fixtures must not contain want annotations');
        } else {
          assert.ok(wants.length > 0, 'fail fixtures must contain at least one want annotation');
        }
        const [result] = await runRules({ root, config: loadConfig(root), ruleIds: [rule.id] });
        assert.equal(result.error, undefined);
        assert.equal(result.status, wants.length > 0 ? 'violations' : 'clean');
        assert.deepEqual(findingKeys(result.findings), wants);
      });
    }
  });
}
