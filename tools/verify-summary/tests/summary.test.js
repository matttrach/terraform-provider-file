import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import {
  baselineSection,
  copilotSection,
  countByRule,
  productmapSection,
  readJsonIfPresent,
  renderSummary,
  rulecheckSection,
  signed,
} from '../lib/summary.js';
import { REPORT, baseline, removeTempDirs, repoFiles, tempDir } from './fixtures.js';

afterEach(removeTempDirs);

describe('helpers', () => {
  test('countByRule counts entries per rule and tolerates a missing baseline', () => {
    assert.deepEqual(
      [...countByRule(baseline({ a: 2, b: 1 }))],
      [
        ['a', 2],
        ['b', 1],
      ],
    );
    assert.equal(countByRule(null).size, 0);
  });

  test('signed prefixes positive numbers', () => {
    assert.deepEqual([signed(2), signed(-1), signed(0)], ['+2', '-1', '0']);
  });

  test('readJsonIfPresent returns null for a missing file', () => {
    const root = tempDir({ 'a.json': '{"x":1}' });
    assert.deepEqual(readJsonIfPresent(path.join(root, 'a.json')), { x: 1 });
    assert.equal(readJsonIfPresent(path.join(root, 'missing.json')), null);
  });
});

describe('rulecheckSection', () => {
  test('says the checks were not run without a report', () => {
    assert.match(rulecheckSection(null).join('\n'), /Not run: no rulecheck report/);
  });

  test('renders the status, totals and a padded table of rules', () => {
    const text = rulecheckSection(REPORT).join('\n');
    assert.match(text, /\*\*PASS\*\*: 3 finding\(s\), 3 baselined, 0 new, 0 stale, 0 error\(s\)\./);
    assert.match(text, /\| `alpha` \| violations \| 3 {8}\| 0 {3}\|/);
  });
});

describe('baselineSection', () => {
  test('shows only the total without a base baseline', () => {
    assert.match(baselineSection(baseline({ a: 2 }), null, undefined).join('\n'), /^2 baselined finding\(s\)\.$/m);
    assert.match(baselineSection(null, null, 'origin/main').join('\n'), /0 baselined.*could not be read/);
  });

  test('calls out growth', () => {
    const text = baselineSection(baseline({ a: 2, c: 1 }), baseline({ a: 1, b: 1 }), 'origin/main').join('\n');
    assert.match(text, /\*\*The baseline grew\*\* for `a`, `c`\./);
    assert.match(text, /\| `a` {2}\| 1 {11}\| 2 {11}\| \+1 {4}\|/);
    assert.match(text, /\| `b` {2}\| 1 {11}\| 0 {11}\| -1 {4}\|/);
  });

  test('confirms when the baseline did not grow', () => {
    const text = baselineSection(baseline({ a: 1 }), baseline({ a: 2 }), 'origin/main').join('\n');
    assert.match(text, /did not grow compared with `origin\/main`/);
  });
});

describe('productmapSection', () => {
  test('lists every known defect', () => {
    const root = tempDir(repoFiles());
    const text = productmapSection(root, 'product-map/map.json').join('\n');
    assert.match(text, /2 permutation\(s\): 0 covered, 2 known defect, 0 missing, 0 exempt\. 0 finding\(s\)\./);
    assert.match(text, /- `data\.demo_thing` read: test\/demo_test\.go:5/);
    assert.match(text, /- `workflow\.basic`: test\/demo_test\.go:6/);
  });

  test('omits the defect list when there are none', () => {
    const root = tempDir(repoFiles({ defects: false }));
    const text = productmapSection(root, 'product-map/map.json').join('\n');
    assert.match(text, /2 covered/);
    assert.doesNotMatch(text, /Known defects/);
  });

  test('reports a map that cannot be evaluated', () => {
    const root = tempDir();
    const problems = [];
    assert.match(
      productmapSection(root, 'product-map/map.json', problems).join('\n'),
      /Could not evaluate the product map: /,
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^Could not evaluate the product map: /);
  });

  test('reports a surface path outside the repository instead of reading it', () => {
    const outside = tempDir({ 'surface.json': '{' });
    const files = repoFiles();
    const map = JSON.parse(files['product-map/map.json']);
    files['product-map/map.json'] = JSON.stringify({ ...map, surface: path.join(outside, 'surface.json') });
    const root = tempDir(files);
    const problems = [];
    const text = productmapSection(root, 'product-map/map.json', problems).join('\n');
    assert.match(
      text,
      /Could not evaluate the product map: the product map's surface file .* is outside the repository root/,
    );
    assert.equal(problems.length, 1);
    assert.doesNotMatch(text, /not valid JSON/);
  });
});

describe('copilotSection', () => {
  test('renders the audit status', () => {
    const root = tempDir(repoFiles());
    const problems = [];
    assert.match(copilotSection(path.join(root, 'audit/copilot-stats.json'), problems).join('\n'), /Not enough data/);
    assert.deepEqual(problems, []);
  });

  test('reports unreadable statistics', () => {
    const root = tempDir();
    const problems = [];
    assert.match(
      copilotSection(path.join(root, 'nope.json'), problems).join('\n'),
      /Could not read the Copilot audit statistics/,
    );
    assert.equal(problems.length, 1);
  });

  test('works without a problems list', () => {
    const root = tempDir();
    assert.match(copilotSection(path.join(root, 'nope.json')).join('\n'), /Could not read/);
    assert.match(productmapSection(root, 'product-map/map.json').join('\n'), /Could not evaluate/);
  });
});

test('renderSummary collects every unreadable input', () => {
  const root = tempDir();
  const problems = [];
  renderSummary({
    root,
    report: null,
    baseline: null,
    baseBaseline: null,
    mapRel: 'product-map/map.json',
    statsRel: 'audit/copilot-stats.json',
    problems,
  });
  assert.equal(problems.length, 2);
});

test('renderSummary joins every section', () => {
  const root = tempDir(repoFiles());
  const text = renderSummary({
    root,
    report: REPORT,
    baseline: baseline({ alpha: 3 }),
    baseBaseline: baseline({ alpha: 3 }),
    baseRef: 'origin/main',
    mapRel: 'product-map/map.json',
    statsRel: 'audit/copilot-stats.json',
  });
  for (const heading of [
    '# Verification summary',
    '## Static rule checks',
    '## Rule baseline',
    '## Product map',
    '## Copilot audit',
  ]) {
    assert.ok(text.includes(`\n${heading}\n`) || text.startsWith(`${heading}\n`), heading);
  }
  assert.ok(text.endsWith('\n'));
});
