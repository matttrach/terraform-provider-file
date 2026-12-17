import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checkSpelling,
  DEFAULT_PRODUCT_ROOTS,
  fileAffectsProduct,
  getProductRoots,
  readCommitFiles,
  resolveAffectsProduct,
  validateCommit,
  validateCommitMessage,
  validateCommitTitle,
} from './validate-commit.js';

test('tools/validate-commit.js - validateCommitTitle', async (t) => {
  await t.test('allows valid conventional commit types when affecting product', () => {
    assert.deepStrictEqual(validateCommitTitle('feat(auth): add OIDC support', true, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('fix: correct memory leak', true, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('chore: clean up dependencies', true, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('refactor!: drop old support', true, false), { valid: true });
  });

  await t.test('allows standard merge commits only when isMerge is true', () => {
    assert.deepStrictEqual(validateCommitTitle('Merge branch "main"', false, true), { valid: true, isMerge: true });
    assert.deepStrictEqual(validateCommitTitle('Merge pull request #123 from user/branch', false, true), {
      valid: true,
      isMerge: true,
    });

    const singleParentMerge = validateCommitTitle('Merge branch "main"', false, false);
    assert.strictEqual(singleParentMerge.valid, false);
  });

  await t.test('rejects empty or whitespace-only subject line', () => {
    const res = validateCommitTitle('', true, false);
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /subject line is empty/i);
  });

  await t.test('rejects commit subject line exceeding 70 characters', () => {
    const longTitle = 'fix: ' + 'a'.repeat(68);
    const res = validateCommitTitle(longTitle, true, false);
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /exceeds 70 characters/i);

    const exact70 = 'fix: ' + 'a'.repeat(65);
    assert.strictEqual(validateCommitTitle(exact70, true, false).valid, true);
  });

  await t.test('rejects non-conventional commit format', () => {
    const res = validateCommitTitle('just a random commit message', true, false);
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /does not follow Conventional Commits format/i);
  });

  await t.test('blocks major/minor/breaking commit types for non-product changes', () => {
    const featRes = validateCommitTitle('feat: update readme', false, false);
    assert.strictEqual(featRes.valid, false);
    assert.match(featRes.reason, /must NOT use 'feat', 'refactor', 'fix', or '!'/);

    const refactorRes = validateCommitTitle('refactor: simplify test loop', false, false);
    assert.strictEqual(refactorRes.valid, false);
    assert.match(refactorRes.reason, /must NOT use 'feat', 'refactor', 'fix', or '!'/);

    const fixRes = validateCommitTitle('fix: correct typo in readme', false, false);
    assert.strictEqual(fixRes.valid, false);
    assert.match(fixRes.reason, /must NOT use 'feat', 'refactor', 'fix', or '!'/);

    const breakingRes = validateCommitTitle('chore!: delete old workflow', false, false);
    assert.strictEqual(breakingRes.valid, false);
    assert.match(breakingRes.reason, /must NOT use 'feat', 'refactor', 'fix', or '!'/);
  });

  await t.test('allows non-bumping types for non-product changes', () => {
    assert.deepStrictEqual(validateCommitTitle('chore: update readme', false, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('ci: update workflows', false, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('test: add more checks', false, false), { valid: true });
    assert.deepStrictEqual(validateCommitTitle('docs: fix typo in example', false, false), { valid: true });
  });
});

test('tools/validate-commit.js - fileAffectsProduct', async (t) => {
  await t.test('correctly identifies product files', () => {
    assert.strictEqual(fileAffectsProduct('internal/provider/file.go'), true);
    assert.strictEqual(fileAffectsProduct('internal/sub/file.go'), true);
  });

  await t.test('correctly identifies non-product files', () => {
    assert.strictEqual(fileAffectsProduct('docs/README.md'), false);
    assert.strictEqual(fileAffectsProduct('.github/workflows/ci.yml'), false);
    assert.strictEqual(fileAffectsProduct('GNUmakefile'), false);
    assert.strictEqual(fileAffectsProduct('internal-tools/script.js'), false);
    assert.strictEqual(fileAffectsProduct(''), false);
  });

  await t.test('supports custom product roots', () => {
    assert.strictEqual(fileAffectsProduct('custom/pkg/app.go', ['custom/']), true);
    assert.strictEqual(fileAffectsProduct('internal/app.go', ['custom/']), false);
  });
});

test('tools/validate-commit.js - validateCommitMessage and validateCommit', async (t) => {
  await t.test('validateCommitMessage synchronously checks message structure', () => {
    const resEmpty = validateCommitMessage({ message: '' });
    assert.strictEqual(resEmpty.valid, false);
    assert.match(resEmpty.reason, /missing commit message/i);

    const resValid = validateCommitMessage({ message: 'docs: update documentation' });
    assert.strictEqual(resValid.valid, true);
  });

  await t.test('rejects breaking change footer in body for non-product changes', () => {
    const msgWithFooter = 'docs: update documentation\n\nBREAKING CHANGE: change public API contract';
    const res = validateCommitMessage({ message: msgWithFooter, affectsProduct: false });
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /BREAKING CHANGE/);

    const productRes = validateCommitMessage({ message: msgWithFooter, affectsProduct: true });
    assert.strictEqual(productRes.valid, true);
  });

  await t.test('validateCommit calls checkSpellingFn when provided', async () => {
    let checkedText = null;
    const mockSpeller = async (text) => {
      checkedText = text;
      return { valid: false, reason: 'spelling error detected' };
    };

    const res = await validateCommit({
      message: 'docs: update documentatn',
      affectsProduct: false,
      checkSpellingFn: mockSpeller,
    });

    assert.strictEqual(res.valid, false);
    assert.strictEqual(res.reason, 'spelling error detected');
    assert.strictEqual(checkedText, 'docs: update documentatn');
  });

  await t.test('validateCommit succeeds when title and spelling are valid', async () => {
    const mockSpeller = async () => ({ valid: true });
    const res = await validateCommit({
      message: 'docs: update documentation\n\nDetailed explanation paragraph.',
      affectsProduct: false,
      checkSpellingFn: mockSpeller,
    });

    assert.strictEqual(res.valid, true);
  });
});

test('tools/validate-commit.js - getProductRoots', async (t) => {
  await t.test('returns DEFAULT_PRODUCT_ROOTS or array of strings', async () => {
    const roots = await getProductRoots();
    assert.ok(Array.isArray(roots));
    assert.ok(roots.length > 0);
    assert.ok(roots.includes('internal/'));
    assert.ok(DEFAULT_PRODUCT_ROOTS.includes('internal/'));
  });
});

test('tools/validate-commit.js - checkSpelling unit tests', async (t) => {
  await t.test('passes clean message', async () => {
    const res = await checkSpelling('fix: update documentation and comments');
    assert.strictEqual(res.valid, true);
  });

  await t.test('catches misspelled words', async () => {
    const res = await checkSpelling('fix: update documntation and coments');
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /spelling errors/i);
  });

  /**
   * Fake execFile: a stdin write error (by code), then cspell's exit result.
   */
  const fakeCspell =
    ({ stdinErrorCode = null, exitErr = null, stdout = '', exitFirst = false } = {}) =>
    (_cmd, _args, _opts, callback) => {
      const stdin = new EventEmitter();
      const settleStdin = () => {
        if (stdinErrorCode) {
          stdin.emit('error', Object.assign(new Error(`write ${stdinErrorCode}`), { code: stdinErrorCode }));
        } else {
          stdin.emit('finish');
        }
        stdin.emit('close');
      };
      const exit = () => callback(exitErr, stdout, '');
      stdin.end = () => {
        setImmediate(() => {
          (exitFirst ? exit : settleStdin)();
          setImmediate(exitFirst ? settleStdin : exit);
        });
      };
      return { stdin };
    };

  await t.test('a broken pipe never passes, and neither does any other write error', async () => {
    // A clean exit after a broken pipe only covers the part cspell read.
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'EPIPE' })), {
      valid: false,
      reason: 'Spellcheck input was not fully read',
    });
    const failedExit = Object.assign(new Error('exit 1'), { code: 1 });
    const misspelled = await checkSpelling(
      'fix: x',
      '/repo',
      fakeCspell({ stdinErrorCode: 'EPIPE', exitErr: failedExit, stdout: '1:6 - Unknown word (documntation)' }),
    );
    assert.strictEqual(misspelled.valid, false);
    assert.strictEqual(misspelled.misspelled, 'documntation');
    const broken = await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'ECONNRESET' }));
    assert.strictEqual(broken.valid, false);
    assert.match(broken.reason, /Spellcheck input could not be written: write ECONNRESET/);
    // cspell's exit callback can fire before the stdin write error arrives; the error still counts
    const late = await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'ECONNRESET', exitFirst: true }));
    assert.strictEqual(late.valid, false);
    assert.match(late.reason, /Spellcheck input could not be written: write ECONNRESET/);
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ exitFirst: true })), { valid: true });
    assert.deepStrictEqual(
      await checkSpelling('fix: x', '/repo', fakeCspell({ stdinErrorCode: 'EPIPE', exitFirst: true })),
      {
        valid: false,
        reason: 'Spellcheck input was not fully read',
      },
    );
  });
  await t.test('a cspell failure that reports no unknown word is an execution failure', async () => {
    // e.g. cspell is killed by the timeout or rejects its config (a missing cspell is a skip).
    const killed = Object.assign(new Error('Command failed: cspell stdin'), { killed: true, signal: 'SIGTERM' });
    assert.deepStrictEqual(await checkSpelling('fix: x', '/repo', fakeCspell({ exitErr: killed })), {
      valid: false,
      reason: 'Spellcheck execution failed: Command failed: cspell stdin',
    });
  });
  await t.test('fails when cspell exits but its stdin never finishes, errors, or closes', async (tt) => {
    tt.mock.timers.enable({ apis: ['setTimeout'] });
    // stdin emits nothing, so only the settle timeout can end the check
    const hungStdin = (_cmd, _args, _opts, callback) => {
      const stdin = new EventEmitter();
      stdin.end = () => setImmediate(() => callback(null, '', ''));
      return { stdin };
    };
    const pending = checkSpelling('fix: x', '/repo', hungStdin);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    tt.mock.timers.tick(2000);
    const res = await pending;
    assert.strictEqual(res.valid, false);
    assert.match(res.reason, /stdin was still open after cspell exited/);
  });
});

test('tools/validate-commit.js - commit file list (COMMIT_FILES_FILE)', async (t) => {
  const execFileAsync = promisify(execFile);
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'validate-commit.js');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'validate-commit-'));
  const writeList = async (name, files) => {
    const file = path.join(tmp, name);
    await fs.writeFile(file, files.map((f) => `${f}\0`).join(''));
    return file;
  };
  const run = (env, args = []) =>
    execFileAsync(process.execPath, [script, ...args], { env: { ...process.env, ...env } }).then(
      (r) => ({ code: 0, ...r }),
      (err) => ({ code: err.code, stdout: err.stdout, stderr: err.stderr }),
    );

  try {
    await t.test('readCommitFiles splits a NUL-separated list, keeping unusual names', async () => {
      const file = await writeList('unusual', ['internal/a.go', 'docs/a b.md', 'docs/line\nbreak.md']);
      assert.deepStrictEqual(await readCommitFiles(file), ['internal/a.go', 'docs/a b.md', 'docs/line\nbreak.md']);
      await fs.writeFile(path.join(tmp, 'empty'), '');
      assert.deepStrictEqual(await readCommitFiles(path.join(tmp, 'empty')), []);
    });

    await t.test('resolveAffectsProduct prefers the file list over the explicit flags', () => {
      const roots = ['internal/'];
      assert.strictEqual(resolveAffectsProduct({ files: ['internal/a.go'], explicit: false, roots }), true);
      assert.strictEqual(resolveAffectsProduct({ files: ['docs/a.md'], explicit: true, roots }), false);
      assert.strictEqual(resolveAffectsProduct({ files: [], explicit: true, roots }), false);
      assert.strictEqual(resolveAffectsProduct({ files: null, explicit: true, roots }), true);
      assert.strictEqual(resolveAffectsProduct({ files: null, explicit: null, roots }), null);
    });

    await t.test('CLI computes product impact from COMMIT_FILES_FILE and ignores the flags', async () => {
      const product = await writeList('product', ['internal/provider/a.go']);
      const docs = await writeList('docs', ['docs/a.md']);
      const ok = await run({ COMMIT_MSG: 'feat: add a thing', COMMIT_FILES_FILE: product }, ['--no-affects-product']);
      assert.strictEqual(ok.code, 0, ok.stderr);
      const bad = await run({ COMMIT_MSG: 'feat: add a thing', COMMIT_FILES_FILE: docs }, ['--affects-product']);
      assert.strictEqual(bad.code, 1);
      assert.match(bad.stderr, /Non-product change/);
      const flag = await run({ COMMIT_MSG: 'feat: add a thing' }, ['--files-from', docs]);
      assert.strictEqual(flag.code, 1);
    });

    await t.test('CLI rejects a value option given without a value', async () => {
      for (const opt of ['--files-from', '-m', '--range', '--base']) {
        const res = await run({ COMMIT_MSG: 'dev: x', COMMIT_FILES_FILE: '' }, [opt]);
        assert.strictEqual(res.code, 1, opt);
        assert.match(res.stderr, new RegExp(`Option '${opt}' requires a value`));
      }
      for (const opt of ['--files-from', '--message', '-m', '--range', '--base', '-b']) {
        const res = await run({ COMMIT_MSG: 'dev: x', COMMIT_FILES_FILE: '' }, [`${opt}=`]);
        assert.strictEqual(res.code, 1, `${opt}=`);
        assert.match(res.stderr, new RegExp(`Option '${opt}' requires a value`));
      }
      // The next option is never consumed as the value
      for (const opt of ['--files-from', '-m', '--range', '-b']) {
        const res = await run({ COMMIT_MSG: 'dev: x', COMMIT_FILES_FILE: '' }, [opt, '--affects-product']);
        assert.strictEqual(res.code, 1, `${opt} --affects-product`);
        assert.match(res.stderr, new RegExp(`Option '${opt}' requires a value`));
      }
    });

    await t.test("the repository's make lint-commit target validates directly, without recursing", async () => {
      // commit.js runs this exact target; the target runs this script, which must not call make again
      const docs = await writeList('make-docs', ['docs/a.md']);
      const make = (msg) =>
        execFileAsync('make', ['-s', 'lint-commit', `COMMIT_FILES_FILE=${docs}`], {
          cwd: path.dirname(path.dirname(script)),
          env: { ...process.env, COMMIT_MSG: msg },
          timeout: 60000,
        }).then(
          (r) => ({ code: 0, ...r }),
          (err) => ({ code: err.code, killed: err.killed, stdout: err.stdout, stderr: err.stderr }),
        );
      const ok = await make('dev: add a thing');
      assert.strictEqual(ok.code, 0, ok.stderr);
      assert.match(ok.stdout, /Commit message is valid/);
      const bad = await make('feat: add a thing');
      assert.strictEqual(bad.killed, false);
      assert.notStrictEqual(bad.code, 0);
      assert.match(bad.stderr, /Non-product change/);
    });

    await t.test('CLI fails clearly when the file list cannot be read', async () => {
      const res = await run({ COMMIT_MSG: 'dev: x', COMMIT_FILES_FILE: path.join(tmp, 'missing') });
      assert.strictEqual(res.code, 1);
      assert.match(res.stderr, /Failed to read the commit file list/);
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
