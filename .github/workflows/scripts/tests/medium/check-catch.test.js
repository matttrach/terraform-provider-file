import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { SCRIPTS_DIR, makeTempDir, removeDir, run } from './helpers.js';

const CHECK_CATCH = path.join(SCRIPTS_DIR, 'check-catch.js');

/**
 * Runs the check-catch.js CLI against a fixture directory.
 * @param {Record<string, string>} files - Fixture files
 */
function checkFixture(files) {
  const dir = makeTempDir(files, 'ci-check-catch-');
  try {
    return run(process.execPath, [CHECK_CATCH, dir]);
  } finally {
    removeDir(dir);
  }
}

test('check-catch.js CLI', async (t) => {
  await t.test('passes bound catches and ignores .catch() calls, comments and strings', () => {
    const res = checkFixture({
      'ok.js': [
        'try { a(); } catch (err) { console.log(err); }',
        'p.catch(() => {});',
        '// try { b(); } catch { }',
        '/* catch { } */',
        "const s = 'catch { }';",
        'const d = "catch {";',
        'const tpl = `catch {`;',
        '',
      ].join('\n'),
      'nested/ok.mjs': 'try { c(); } catch ($e) { throw $e; }\n',
      'node_modules/dep/bad.js': 'try { x(); } catch { }\n',
      'notes.txt': 'catch { }\n',
    });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Scanning 2 JavaScript files/);
    assert.match(res.stdout, /Audit Passed/);
  });

  await t.test('reports an unbound or destructured catch with its location', () => {
    const res = checkFixture({
      'bad.js': ['try { a(); } catch { }', '', 'try { b(); } catch ({ message }) { }', ''].join('\n'),
    });
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(
      res.stderr,
      /without an explicit error binding found at bad\.js:1\n {3}Line: try \{ a\(\); \} catch \{ \}/,
    );
    assert.match(res.stderr, /without an explicit error binding found at bad\.js:3/);
    assert.match(res.stderr, /Audit Failed/);
  });

  await t.test('ignores catch used as an object key or a method name', () => {
    const res = checkFixture({
      'ok.js': [
        'const handlers = { catch: onCatch };',
        'const more = { a: {}, catch: onCatch };',
        'class Thenable { then() {} catch() {} }',
        'promise.catch(onCatch);',
        '',
      ].join('\n'),
    });
    assert.strictEqual(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Audit Passed/);
  });

  await t.test('reports a catch whose parenthesis never closes', () => {
    const res = checkFixture({ 'unclosed.js': 'try { a(); } catch (err\n' });
    assert.strictEqual(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stderr, /Unclosed parenthesis on 'catch' statement at unclosed\.js:1/);
  });

  await t.test('does not follow symlinks out of the tree or into a cycle', () => {
    const outside = makeTempDir({ 'bad.js': 'try { x(); } catch { }\n' }, 'ci-check-catch-outside-');
    const dir = makeTempDir({ 'ok.js': 'try { a(); } catch (err) { throw err; }\n' }, 'ci-check-catch-');
    try {
      fs.symlinkSync(dir, path.join(dir, 'loop'));
      fs.symlinkSync(outside, path.join(dir, 'outside'));
      fs.symlinkSync(path.join(outside, 'bad.js'), path.join(dir, 'linked.js'));
      const res = run(process.execPath, [CHECK_CATCH, dir]);
      assert.strictEqual(res.status, 0, res.stdout + res.stderr);
      assert.match(res.stdout, /Scanning 1 JavaScript files/);
    } finally {
      removeDir(dir);
      removeDir(outside);
    }
  });

  await t.test('a directory that cannot be read is a fatal audit error', () => {
    const res = run(process.execPath, [CHECK_CATCH, path.join(SCRIPTS_DIR, 'does-not-exist')]);
    assert.strictEqual(res.status, 1);
    assert.match(res.stderr, /Fatal Audit Error: ENOENT/);
  });
});
