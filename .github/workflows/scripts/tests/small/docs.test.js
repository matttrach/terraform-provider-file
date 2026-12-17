/**
 * Small tests that keep the product documentation, manifest and feature specs
 * in sync with the code. They only read checked-in files.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_TARGETS, CONFIG_KEYS, RESERVED_SECRET_NAMES, RESERVED_SECRET_PREFIXES } from '../../contract.mjs';

const GITHUB_DIR = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const CI_DIR = path.join(GITHUB_DIR, 'ci');
const SIZES = ['small', 'medium', 'large'];

const read = (rel) => fs.readFileSync(path.join(GITHUB_DIR, rel), 'utf8');

/** Lists files below a directory relative to .github/. */
function walk(rel) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(GITHUB_DIR, rel), { withFileTypes: true })) {
    const child = path.posix.join(rel, entry.name);
    if (entry.name === 'node_modules') {
      continue;
    }
    if (entry.isDirectory()) {
      out.push(...walk(child));
    } else {
      out.push(child);
    }
  }
  return out;
}

function manifest() {
  return read('ci/manifest.txt')
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

/** Returns the text of a `## heading` section of a markdown document. */
function section(markdown, heading) {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `missing section "## ${heading}"`);
  const rest = markdown.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
}

/** Names in the first column of markdown table rows formatted as | `name` |. */
function tableNames(text) {
  return [...text.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((m) => m[1]);
}

/**
 * Parses a Gherkin feature file into its test references and scenarios.
 * @param {string} text - Feature file content
 * @returns {{ tests: string[], scenarios: { name: string, tags: string[] }[] }} Parsed feature
 */
export function parseFeature(text) {
  const header = text.match(/^# Tests:(.*(?:\n#\s{2,}.*)*)/m);
  const tests = header
    ? header[1]
        .replace(/\n#/g, ' ')
        .split(/[\s,]+/)
        .filter(Boolean)
    : [];
  const scenarios = [];
  let tags = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('@')) {
      tags.push(...line.split(/\s+/));
    } else if (/^Scenario( Outline)?:/.test(line)) {
      scenarios.push({ name: line.replace(/^Scenario( Outline)?:\s*/, ''), tags });
      tags = [];
    } else if (/^(Feature|Background|Rule):/.test(line)) {
      tags = [];
    }
  }
  return { tests, scenarios };
}

describe('CONTRACT.md', () => {
  const contract = read('ci/CONTRACT.md');

  it('documents exactly the required targets', () => {
    assert.deepEqual(tableNames(section(contract, 'Required targets')).sort(), [...REQUIRED_TARGETS].sort());
  });

  it('documents exactly the configuration keys', () => {
    assert.deepEqual(tableNames(section(contract, 'Configuration keys')).sort(), Object.keys(CONFIG_KEYS).sort());
  });

  it('lists exactly the reserved secret names and prefixes', () => {
    const text = section(contract, 'Configuration keys').split('### Reserved secret names')[1] ?? '';
    // The bullet items (and their wrapped lines) hold the list; the prose around them and
    // references to configuration keys don't count.
    const bullets = text.split(/\n\n/).filter((block) => block.startsWith('- '));
    const documented = (bullets.join('\n').match(/`[A-Z0-9_]+`/g) ?? []).filter(
      (n) => !(n.slice(1, -1) in CONFIG_KEYS),
    );
    const expected = [...RESERVED_SECRET_PREFIXES, ...RESERVED_SECRET_NAMES].map((n) => `\`${n}\``);
    assert.deepEqual([...new Set(documented)].sort(), expected.sort());
  });
});

describe('manifest.txt', () => {
  const entries = manifest();

  it('has no duplicates', () => {
    assert.equal(new Set(entries).size, entries.length);
  });

  it('lists only files that exist', () => {
    const missing = entries.filter((e) => !fs.existsSync(path.join(GITHUB_DIR, e)));
    assert.deepEqual(missing, []);
  });

  it('lists every file under ci/ and workflows/scripts/', () => {
    const unlisted = [...walk('ci'), ...walk('workflows/scripts')].filter((f) => !entries.includes(f));
    assert.deepEqual(unlisted, []);
  });

  it('lists every workflow except repository-local ones (workflows/local-*)', () => {
    const workflows = fs
      .readdirSync(path.join(GITHUB_DIR, 'workflows'))
      .filter((f) => /\.ya?ml$/.test(f) && !f.startsWith('local-'))
      .map((f) => `workflows/${f}`);
    assert.deepEqual(
      workflows.filter((f) => !entries.includes(f)),
      [],
    );
  });
});

describe('feature specs', () => {
  const featureFiles = fs.readdirSync(path.join(CI_DIR, 'features')).filter((f) => f.endsWith('.feature'));
  const productMap = read('ci/PRODUCT_MAP.md');

  it('exist', () => {
    assert.ok(featureFiles.length > 0);
  });

  it('match the scenario counts in PRODUCT_MAP.md', () => {
    const specByName = Object.fromEntries(
      [...productMap.matchAll(/^\|\s*([^|]+?)\s*\|\s*\[[^\]]+\]\(features\/([^)]+)\)/gm)].map((m) => [m[1], m[2]]),
    );
    const rows = [
      ...section(productMap, 'Test sizes').matchAll(
        /^\|\s*([^|`]+?)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\r?$/gm,
      ),
    ];
    assert.deepEqual(rows.map((r) => r[1]).sort(), Object.keys(specByName).sort());
    for (const [, name, ...counts] of rows) {
      const { scenarios } = parseFeature(read(`ci/features/${specByName[name]}`));
      const actual = SIZES.map((size) => scenarios.filter((s) => s.tags.includes(`@${size}`)).length);
      assert.deepEqual(actual, counts.map(Number), name);
    }
  });

  for (const file of featureFiles) {
    describe(file, () => {
      const { tests, scenarios } = parseFeature(read(`ci/features/${file}`));

      it('is linked from PRODUCT_MAP.md', () => {
        assert.ok(productMap.includes(`features/${file}`), `PRODUCT_MAP.md does not link features/${file}`);
      });

      it('names existing test files in its "# Tests:" header', () => {
        assert.ok(tests.length > 0, 'missing "# Tests:" header');
        const missing = tests.filter((t) => !fs.existsSync(path.join(GITHUB_DIR, t)));
        assert.deepEqual(missing, []);
      });

      it('has scenarios', () => {
        assert.ok(scenarios.length > 0);
      });

      it('tags every scenario with exactly one size', () => {
        const bad = scenarios
          .filter((s) => s.tags.filter((t) => SIZES.includes(t.slice(1))).length !== 1)
          .map((s) => s.name);
        assert.deepEqual(bad, []);
      });

      it('references a test of every size it uses', () => {
        const used = new Set(scenarios.flatMap((s) => s.tags.map((t) => t.slice(1)).filter((t) => SIZES.includes(t))));
        const missing = [...used].filter((size) => !tests.some((t) => t.includes(`/tests/${size}/`)));
        assert.deepEqual(missing, []);
      });
    });
  }
});

describe('parseFeature', () => {
  it('reads multi-line test headers and scenario tags', () => {
    const parsed = parseFeature(
      [
        '# Tests: a.js,',
        '#   b.js',
        '@team',
        'Feature: x',
        '  @small @fast',
        '  Scenario: one',
        '  Scenario Outline: two',
      ].join('\n'),
    );
    assert.deepEqual(parsed.tests, ['a.js', 'b.js']);
    assert.deepEqual(parsed.scenarios, [
      { name: 'one', tags: ['@small', '@fast'] },
      { name: 'two', tags: [] },
    ]);
  });
});
