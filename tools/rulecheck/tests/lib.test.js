import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { BASELINE_VERSION, compareToBaseline, readBaseline, serializeBaseline } from '../lib/baseline.js';
import { DEFAULT_CONFIG, deepMerge, loadConfig, ruleScope, validateConfig } from '../lib/config.js';
import { outputTail, runCommand } from '../lib/exec.js';
import { listFiles } from '../lib/files.js';
import { createOrdinals, fingerprint, makeFinding, sortFindings } from '../lib/findings.js';
import { createMatcher, globToRegExp } from '../lib/glob.js';
import { analyzeJs, dottedName, keyName, parseJs } from '../lib/js-ast.js';
import { buildReport, formatReport } from '../lib/report.js';
import { countAt, readV8Coverage } from '../lib/v8-coverage.js';
import { collectWants, findingKeys } from '../lib/want.js';

const tempDirs = [];

function tempDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rulecheck-test-'));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const finding = (overrides) => makeFinding({ rule: 'r', file: 'a.js', symbol: 's', detail: 'd', ...overrides });

describe('glob', () => {
  test('supports **/, *, ?, braces and escapes regex characters', () => {
    const cases = [
      ['**/*.js', 'a.js', true],
      ['**/*.js', 'x/y/a.js', true],
      ['**/*.js', 'a.mjs', false],
      ['src/*.go', 'src/a.go', true],
      ['src/*.go', 'src/x/a.go', false],
      ['a?.txt', 'ab.txt', true],
      ['a?.txt', 'a/.txt', false],
      ['**/*.{js,mjs}', 'x/a.mjs', true],
      ['dir/**', 'dir/a/b', true],
      ['a+b(c).js', 'a+b(c).js', true],
      ['{unclosed', '{unclosed', true],
    ];
    for (const [glob, file, expected] of cases) {
      assert.equal(globToRegExp(glob).test(file), expected, `${glob} vs ${file}`);
    }
  });

  test('createMatcher matches any pattern', () => {
    const match = createMatcher(['*.go', 'b/**']);
    assert.equal(match('a.go'), true);
    assert.equal(match('b/c.js'), true);
    assert.equal(match('c.js'), false);
    assert.equal(createMatcher([])('anything'), false);
  });
});

describe('files', () => {
  test('lists sorted matches, skips node_modules, .venv, .git and symlinks', () => {
    const dir = tempDir({
      'b.js': '',
      'a.js': '',
      'sub/c.js': '',
      'sub/c.test.js': '',
      'node_modules/x.js': '',
      'tool/.venv/lib/w.js': '',
      '.git/y.js': '',
      'z.txt': '',
    });
    fs.symlinkSync(path.join(dir, 'sub'), path.join(dir, 'link'));
    assert.deepEqual(listFiles(dir, { include: ['**/*.js'], exclude: ['**/*.test.js'] }), ['a.js', 'b.js', 'sub/c.js']);
    assert.deepEqual(listFiles(dir, { include: ['*.txt'] }), ['z.txt']);
  });
});

describe('findings', () => {
  test('makeFinding fills defaults', () => {
    assert.deepEqual(makeFinding({ rule: 'r', file: 'f' }), {
      rule: 'r',
      file: 'f',
      line: 1,
      col: 1,
      symbol: '<module>',
      detail: '',
      message: '',
    });
  });

  test('fingerprint ignores positions and messages', () => {
    assert.equal(fingerprint(finding({ line: 3, message: 'x' })), fingerprint(finding({ line: 9, message: 'y' })));
    assert.equal(fingerprint(finding()), 'r|a.js|s|d');
  });

  test('sortFindings orders by file, line, col, rule, detail', () => {
    const sorted = sortFindings([
      finding({ file: 'b.js' }),
      finding({ line: 2 }),
      finding({ col: 2 }),
      finding({ rule: 'z' }),
      finding({ detail: 'e' }),
      finding({ detail: 'c' }),
      finding({ file: 'a.js', line: 1, col: 1, rule: 'r', detail: 'c' }),
    ]);
    assert.deepEqual(
      sorted.map((f) => `${f.file}:${f.line}:${f.col}:${f.rule}:${f.detail}`),
      ['a.js:1:1:r:c', 'a.js:1:1:r:c', 'a.js:1:1:r:e', 'a.js:1:1:z:d', 'a.js:1:2:r:d', 'a.js:2:1:r:d', 'b.js:1:1:r:d'],
    );
  });

  test('createOrdinals numbers repeated labels per symbol', () => {
    const ordinal = createOrdinals();
    assert.deepEqual(
      [ordinal('f', 'x'), ordinal('f', 'x'), ordinal('g', 'x'), ordinal('f', 'y')],
      ['x#1', 'x#2', 'x#1', 'y#1'],
    );
  });
});

describe('config', () => {
  test('deepMerge merges objects and replaces arrays', () => {
    assert.deepEqual(deepMerge({ a: { b: 1, c: [1] }, d: 1 }, { a: { c: [2] }, e: 2 }), {
      a: { b: 1, c: [2] },
      d: 1,
      e: 2,
    });
    assert.deepEqual(deepMerge({ a: 1 }, undefined), { a: 1 });
  });

  test('loadConfig returns defaults when no file exists', () => {
    assert.deepEqual(loadConfig(tempDir()), deepMerge(DEFAULT_CONFIG, {}));
  });

  test('loadConfig merges the repository file', () => {
    const dir = tempDir({ 'rulecheck.config.json': JSON.stringify({ rules: { x: { y: 1 } } }) });
    const config = loadConfig(dir);
    assert.deepEqual(config.rules, { x: { y: 1 } });
    assert.deepEqual(config.scopes, DEFAULT_CONFIG.scopes);
  });

  test('loadConfig reports missing explicit files and invalid JSON', () => {
    const dir = tempDir({ 'bad.json': '{' });
    assert.throws(() => loadConfig(dir, path.join(dir, 'missing.json')), /config not found/);
    assert.throws(() => loadConfig(dir, path.join(dir, 'bad.json')), /not valid JSON/);
  });

  test('validateConfig rejects malformed scopes and rules', () => {
    assert.throws(() => validateConfig({ scopes: { js: [] } }), /scopes.js must be an object/);
    assert.throws(
      () => validateConfig({ scopes: { js: { include: [1] }, go: { include: [] } }, rules: {} }),
      /scopes.js.include must be an array of strings/,
    );
    assert.throws(
      () => validateConfig({ scopes: { js: { include: [], exclude: 'x' }, go: { include: [] } }, rules: {} }),
      /scopes.js.exclude/,
    );
    assert.throws(
      () => validateConfig({ scopes: { js: { include: [] }, go: { include: [] } }, rules: [] }),
      /rules must be an object/,
    );
  });

  test('ruleScope applies rule overrides and extra excludes', () => {
    const config = deepMerge(DEFAULT_CONFIG, {
      rules: { a: { exclude: ['x.js'] }, b: { scope: { js: { include: ['**/*.js'] } } } },
    });
    assert.deepEqual(ruleScope(config, 'a', 'js').exclude, [...DEFAULT_CONFIG.scopes.js.exclude, 'x.js']);
    assert.deepEqual(ruleScope(config, 'b', 'js'), { include: ['**/*.js'], exclude: [] });
    assert.deepEqual(ruleScope(config, 'c', 'go'), DEFAULT_CONFIG.scopes.go);
  });
});

describe('baseline', () => {
  test('readBaseline handles missing, invalid and wrong-shape files', () => {
    const dir = tempDir({
      'bad.json': 'nope',
      'shape.json': '{"version": 2, "entries": []}',
      'ok.json': JSON.stringify({ version: BASELINE_VERSION, entries: [{ ...finding(), extra: true }] }),
    });
    assert.deepEqual(readBaseline(path.join(dir, 'missing.json')), []);
    assert.throws(() => readBaseline(path.join(dir, 'bad.json')), /not valid JSON/);
    assert.throws(() => readBaseline(path.join(dir, 'shape.json')), /must be/);
    assert.deepEqual(readBaseline(path.join(dir, 'ok.json')), [{ rule: 'r', file: 'a.js', symbol: 's', detail: 'd' }]);
  });

  test('compareToBaseline counts duplicates and reports new and stale entries', () => {
    const entries = [
      { rule: 'r', file: 'a.js', symbol: 's', detail: 'd' },
      { rule: 'r', file: 'a.js', symbol: 's', detail: 'gone' },
      { rule: 'other', file: 'a.js', symbol: 's', detail: 'd' },
    ];
    const result = compareToBaseline([finding(), finding(), finding({ detail: 'new' })], entries, ['r']);
    assert.equal(result.baselined, 1);
    assert.deepEqual(
      result.newFindings.map((f) => f.detail),
      ['d', 'new'],
    );
    assert.deepEqual(result.stale, [entries[1]]);
  });

  test('serializeBaseline replaces rules that ran and keeps others, sorted', () => {
    const previous = [
      { rule: 'r', file: 'old.js', symbol: 's', detail: 'd' },
      { rule: 'a', file: 'z.js', symbol: 's', detail: 'd' },
    ];
    const text = serializeBaseline([finding({ file: 'b.js' }), finding()], previous, ['r']);
    assert.ok(text.endsWith('}\n'));
    assert.deepEqual(JSON.parse(text), {
      version: BASELINE_VERSION,
      entries: [
        { rule: 'a', file: 'z.js', symbol: 's', detail: 'd' },
        { rule: 'r', file: 'a.js', symbol: 's', detail: 'd' },
        { rule: 'r', file: 'b.js', symbol: 's', detail: 'd' },
      ],
    });
    assert.equal(serializeBaseline([finding(), finding()], [], ['r']).match(/"a\.js"/g).length, 2);
  });
});

describe('report', () => {
  const results = [
    { id: 'r', status: 'violations', findings: [finding()] },
    { id: 'e', status: 'error', error: 'boom\nline two', findings: [] },
    { id: 'c', status: 'clean', findings: [] },
  ];

  test('fails on errors, new findings, or stale entries and is printable', () => {
    const stale = [{ rule: 'r', file: 'x.js', symbol: 's', detail: 'd' }];
    const report = buildReport(results, { newFindings: [finding()], baselined: 0, stale });
    assert.equal(report.status, 'fail');
    assert.deepEqual(report.summary, { rules: 3, errors: 1, findings: 1, baselined: 0, new: 1, stale: 1 });
    assert.equal(report.rules[1].error, 'boom\nline two');
    assert.equal(report.staleBaseline[0].fingerprint, 'r|x.js|s|d');
    const text = formatReport(report);
    assert.match(text, /^FAIL {2}r \(1 finding\(s\), 1 new\)$/m);
    assert.match(text, /^ERROR e/m);
    assert.match(text, /^ {6}line two$/m);
    assert.match(text, /^ok {4}c/m);
    assert.match(text, /a\.js:1:1 \[r\] s:/);
    assert.match(text, /Stale baseline entries/);
    assert.ok(text.endsWith('RESULT: FAIL\n'));
  });

  test('passes when every finding is baselined', () => {
    const report = buildReport([results[0]], { newFindings: [], baselined: 1, stale: [] });
    assert.equal(report.status, 'pass');
    assert.equal('error' in report.rules[0], false);
    const text = formatReport(report);
    assert.doesNotMatch(text, /New violations|Stale/);
    assert.ok(text.endsWith('RESULT: PASS\n'));
  });
});

describe('want', () => {
  test('collects same-line and line-above expectations', () => {
    const dir = tempDir({
      'a.js': 'x(); // want: r1, r2\ny();\n// want-above: r3\n',
      'b.go': 'package b // want: r1\n',
      'c.txt': '// want: ignored\n',
      'd.md': 'Uses `scripts/x.js`. <!-- // want: r4 -->\nWrite `// want: r5` in code.\n<!-- // want-above: r6 -->\n',
    });
    assert.deepEqual(collectWants(dir), ['a.js:1:r1', 'a.js:1:r2', 'a.js:2:r3', 'b.go:1:r1', 'd.md:1:r4', 'd.md:2:r6']);
    assert.deepEqual(findingKeys([finding({ line: 2 }), finding({ file: '0.js' })]), ['0.js:1:r', 'a.js:2:r']);
  });
});

describe('exec', () => {
  test('captures output, exit codes and input', async () => {
    const ok = await runCommand(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'hi' });
    assert.deepEqual(ok, { code: 0, stdout: 'hi', stderr: '' });
    const failed = await runCommand(process.execPath, ['-e', 'console.error("bad"); process.exit(3)']);
    assert.equal(failed.code, 3);
    assert.equal(failed.stderr, 'bad\n');
  });

  test('rejects when the command cannot start', async () => {
    await assert.rejects(runCommand('rulecheck-no-such-command', []), /failed to start rulecheck-no-such-command/);
  });

  test('tolerates a child that exits without reading its input', async () => {
    const result = await runCommand(process.execPath, ['-e', 'process.exit(0)'], {
      input: 'x'.repeat(4 * 1024 * 1024),
    });
    assert.equal(result.code, 0);
    assert.match(result.stderr, /^\(stdin: E[A-Z]+\)\n$/);
  });

  test('outputTail keeps the last lines', () => {
    assert.equal(outputTail({ stdout: '1\n2\n', stderr: '3\n' }, 2), '2\n3');
    assert.equal(outputTail({ stdout: 'a', stderr: '' }), 'a');
  });
});

describe('v8-coverage', () => {
  test('countAt uses the innermost containing range', () => {
    const ranges = [
      { startOffset: 0, endOffset: 100, count: 1 },
      { startOffset: 10, endOffset: 20, count: 0 },
      { startOffset: 12, endOffset: 14, count: 5 },
    ];
    assert.equal(countAt(ranges, 5), 1);
    assert.equal(countAt(ranges, 15), 0);
    assert.equal(countAt(ranges, 12), 5);
    assert.equal(countAt(ranges, 100), 0);
    assert.equal(countAt([], 0), 0);
  });

  test('readV8Coverage groups scripts under root by relative path', () => {
    const root = fs.realpathSync(tempDir({ 'src/a.js': '' }));
    const outside = fs.realpathSync(tempDir());
    const covDir = tempDir({
      'cov-1.json': JSON.stringify({
        result: [
          {
            url: `file://${path.join(root, 'src', 'a.js')}`,
            functions: [{ ranges: [{ startOffset: 0, endOffset: 1, count: 1 }] }],
          },
          { url: 'node:fs', functions: [] },
          { url: `file://${path.join(outside, 'b.js')}`, functions: [] },
        ],
      }),
      'cov-2.json': JSON.stringify({
        result: [{ url: `file://${path.join(root, 'src', 'a.js')}`, functions: [] }],
      }),
      'cov-3.json': JSON.stringify({}),
      'notes.txt': 'ignored',
    });
    const coverage = readV8Coverage(covDir, root);
    assert.deepEqual([...coverage.keys()], ['src/a.js']);
    assert.deepEqual(coverage.get('src/a.js'), [[{ startOffset: 0, endOffset: 1, count: 1 }], []]);
  });
});

describe('js-ast', () => {
  test('parses modules, falls back to scripts, and reports syntax errors', () => {
    assert.equal(parseJs('export const a = 1;', 'a.js').sourceType, 'module');
    assert.equal(parseJs('with (a) { b; }', 'a.js').sourceType, 'script');
    assert.throws(() => parseJs('let = ;', 'bad.js'), /bad\.js: cannot parse JavaScript/);
  });

  test('names units from their syntactic position', () => {
    const source = `
function decl() { return [1].map((x) => x); }
const bound = () => 1;
obj.method = function () {};
const o = { prop() {}, ['comp']: () => {}, [k]: () => {} };
class C { m() {} get g() { return 1; } #p = () => {}; static s = function named() {}; }
const D = class { m() {} };
function outer() { function inner() {} function inner() {} }
export default function () {}
setTimeout(function later() {});
[].forEach(() => {});
`;
    const analysis = analyzeJs(source, 'a.js');
    const symbols = [...analysis.units.values()].map((u) => u.symbol);
    assert.deepEqual(symbols, [
      'decl',
      'bound',
      'obj.method',
      'prop',
      'comp',
      '[computed]',
      'C.m',
      'C.get g',
      'C.#p',
      'C.s',
      '<class>.m',
      'outer',
      'outer/inner',
      'outer/inner#2',
      'default',
      'later',
    ]);
    const callback = analysis.nodes.find((n) => n.type === 'ArrowFunctionExpression' && n.loc.start.line === 2);
    assert.equal(analysis.unitOf(callback).symbol, 'decl');
    const topLevel = analysis.nodes.find((n) => n.type === 'ArrowFunctionExpression' && n.loc.start.line === 12);
    assert.equal(analysis.unitOf(topLevel), analysis.moduleUnit);
    const arrowDefault = analyzeJs('export default () => {};', 'b.js');
    assert.deepEqual(
      [...arrowDefault.units.values()].map((u) => u.symbol),
      ['default'],
    );
  });

  test('tracks statements but not loop-head declarations', () => {
    const analysis = analyzeJs('for (let i = 0; i < 1; i++) { x(); }\nfor (const k of []) {}', 'a.js');
    assert.deepEqual(
      analysis.statements.map((s) => s.type),
      ['ForStatement', 'ExpressionStatement', 'ForOfStatement'],
    );
  });

  test('dottedName and keyName render simple forms', () => {
    const expr = (code) => parseJs(code, 'a.js').body[0].expression;
    assert.equal(dottedName(expr('this.a.b')), 'this.a.b');
    assert.equal(dottedName(expr('a()[0]')), null);
    assert.equal(dottedName(expr('1')), null);
    assert.equal(keyName(expr('a["lit"]').property, true), 'lit');
  });
});
