import test from 'node:test';
import assert from 'node:assert';
import { describeProductPaths, nonProductLabel, parseProductPaths, touchesProduct } from '../../product-paths.js';

test('product-paths.js', async (t) => {
  await t.test('parses comma and whitespace separated prefixes', () => {
    assert.deepStrictEqual(parseProductPaths('internal/, cmd/  pkg/'), ['internal/', 'cmd/', 'pkg/']);
    assert.deepStrictEqual(parseProductPaths(''), []);
    assert.deepStrictEqual(parseProductPaths(undefined), []);
  });

  await t.test('matches file names and GitHub file objects by prefix', () => {
    assert.strictEqual(touchesProduct(['internal/a.go'], ['internal/']), true);
    assert.strictEqual(touchesProduct([{ filename: 'cmd/main.go' }], ['internal/', 'cmd/']), true);
    assert.strictEqual(touchesProduct(['docs/a.md'], ['internal/']), false);
  });

  await t.test('matches whole path segments only', () => {
    assert.strictEqual(touchesProduct(['src-old/a.go'], ['src']), false);
    assert.strictEqual(touchesProduct(['src-old/a.go'], ['src/']), false);
    assert.strictEqual(touchesProduct(['internalize.md'], ['internal/']), false);
    assert.strictEqual(touchesProduct(['src/a.go'], ['src']), true);
    assert.strictEqual(touchesProduct(['src/a.go'], ['src//']), true);
    assert.strictEqual(touchesProduct(['main.go'], ['main.go']), true);
    assert.strictEqual(touchesProduct(['main.go.bak'], ['main.go']), false);
  });

  await t.test('counts a rename out of a product path as a product change', () => {
    const moved = { filename: 'docs/old-client.go', previous_filename: 'internal/client.go', status: 'renamed' };
    assert.strictEqual(touchesProduct([moved], ['internal/']), true);
    const docsOnly = { filename: 'docs/b.md', previous_filename: 'docs/a.md', status: 'renamed' };
    assert.strictEqual(touchesProduct([docsOnly], ['internal/']), false);
  });

  await t.test('treats every path as product when no prefixes are declared', () => {
    assert.strictEqual(touchesProduct(['docs/a.md'], []), true);
  });

  await t.test('treats a root prefix of only slashes as covering every path', () => {
    assert.deepStrictEqual(parseProductPaths('/'), ['/']);
    assert.strictEqual(touchesProduct(['docs/a.md'], ['/']), true);
    assert.strictEqual(touchesProduct(['main.go'], ['//']), true);
  });

  await t.test('formats labels for messages', () => {
    assert.strictEqual(describeProductPaths(['a/', 'b/']), "'a/', 'b/'");
    assert.strictEqual(describeProductPaths([]), 'the repository (every path is product)');
    assert.strictEqual(nonProductLabel(['a/']), "Non-product change (outside 'a/')");
    assert.strictEqual(nonProductLabel([]), 'Non-product change');
  });
});
