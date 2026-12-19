import test from 'node:test';
import assert from 'node:assert';
import {
  GH_TIMEOUT_MS,
  fallbackTitle,
  neutralizeBreakingFooters,
  runGhWithMergeToken,
  safetyDirective,
  validateCommitTitle,
  validateSquashMessage,
} from '../../merge-pr.js';

test('merge-pr.js squash title rules', async (t) => {
  await t.test('accepts conventional titles that touch the product', () => {
    for (const title of ['feat: add retries', 'fix: handle nil', 'refactor!: drop v1']) {
      assert.strictEqual(validateCommitTitle(title, true, ['src/']).valid, true, title);
    }
  });

  await t.test('rejects version-bumping types outside the product, like validate-commit-message.js', () => {
    for (const title of ['feat: new guide', 'fix: typo', 'refactor: reorganize', 'docs!: breaking change']) {
      const { valid, reason } = validateCommitTitle(title, false, ['src/']);
      assert.strictEqual(valid, false, title);
      assert.match(reason, /'feat', 'refactor', 'fix', or '!'/);
    }
    assert.strictEqual(validateCommitTitle('docs: typo', false, ['src/']).valid, true);
  });

  await t.test('rejects non-conventional titles', () => {
    assert.strictEqual(validateCommitTitle('added retries', true).valid, false);
  });

  await t.test('fallback titles never bump the version for non-product changes', () => {
    assert.deepStrictEqual(fallbackTitle('fix: typo', false), { title: 'chore: typo', downgraded: true });
    assert.deepStrictEqual(fallbackTitle('feat(ci)!: new job', false), {
      title: 'chore(ci): new job',
      downgraded: true,
    });
    assert.deepStrictEqual(fallbackTitle('update docs', false), { title: 'chore: update docs', downgraded: false });
    assert.deepStrictEqual(fallbackTitle('docs: typo', false), { title: 'docs: typo', downgraded: false });
  });

  await t.test('fallback titles keep product changes releasable', () => {
    assert.deepStrictEqual(fallbackTitle('handle nil', true), { title: 'fix: handle nil', downgraded: false });
    assert.deepStrictEqual(fallbackTitle('feat: retries', true), { title: 'feat: retries', downgraded: false });
  });

  await t.test('rejects BREAKING CHANGE footers in squash bodies outside the product', () => {
    for (const body of [
      'Details\n\nBREAKING CHANGE: drops v1',
      '- tidy\nBREAKING-CHANGE: renamed input',
      '- breaking change: lowercase still parses',
      '* BREAKING CHANGE removed flag',
    ]) {
      const { valid, reason } = validateSquashMessage('chore: tidy', body, false, ['src/']);
      assert.strictEqual(valid, false, body);
      assert.match(reason, /BREAKING CHANGE/);
    }
    assert.strictEqual(validateSquashMessage('chore: tidy', '- no breaking changes', false, ['src/']).valid, true);
    assert.strictEqual(validateSquashMessage('feat!: drop v1', 'BREAKING CHANGE: v1', true, ['src/']).valid, true);
    assert.strictEqual(validateSquashMessage('fix: typo', '', false, ['src/']).valid, false);
  });

  await t.test('neutralizes BREAKING CHANGE footers in fallback bodies', () => {
    const body = '- ci: move job\n\nBREAKING CHANGE: renamed input\n  breaking-change: second';
    const out = neutralizeBreakingFooters(body);
    assert.doesNotMatch(out, /BREAKING[ -]CHANGE/i);
    assert.match(out, /^Non-product note \(no release impact\): renamed input$/m);
    assert.strictEqual(validateSquashMessage('chore: x', out, false, ['src/']).valid, true);
  });

  await t.test('the Copilot prompt forbids release-triggering types outside the product', () => {
    const directive = safetyDirective(false, ['src/']);
    assert.match(directive, /MUST NOT use the 'feat', 'fix' or 'refactor'/);
    assert.match(directive, /MUST NOT write a 'BREAKING CHANGE' footer/);
    assert.doesNotMatch(directive.split('Instead,')[1], /'fix'|'feat'|'refactor'/);
    assert.match(safetyDirective(true, ['src/']), /'feat'/);
  });
});

test('merge-pr.js runGhWithMergeToken', async (t) => {
  const noWait = { sleep: async () => {}, jitter: false };

  await t.test('runs gh with the merge token and a timeout', async () => {
    const calls = [];
    const exec = (...call) => {
      calls.push(call);
      return 'merged';
    };
    const env = { MERGE_TOKEN: 'merge-token', GH_TOKEN: 'default-token', PATH: '/bin' };
    const out = await runGhWithMergeToken(['pr', 'merge', '7'], { core: { warning() {} }, env, exec, retry: noWait });
    assert.strictEqual(out, 'merged');
    assert.strictEqual(GH_TIMEOUT_MS, 60_000);
    assert.deepStrictEqual(calls, [
      [
        'gh',
        ['pr', 'merge', '7'],
        { env: { MERGE_TOKEN: 'merge-token', GH_TOKEN: 'merge-token', PATH: '/bin' }, timeout: GH_TIMEOUT_MS },
      ],
    ]);
    assert.strictEqual(env.GH_TOKEN, 'default-token', 'the caller environment is not modified');
  });

  await t.test('retries a transient failure and logs the retry', async () => {
    const warnings = [];
    let attempts = 0;
    const exec = () => {
      attempts++;
      if (attempts === 1) {
        throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
      }
      return 'merged';
    };
    const core = { warning: (message) => warnings.push(message) };
    const out = await runGhWithMergeToken(['pr', 'merge', '7'], { core, env: {}, exec, retry: noWait });
    assert.strictEqual(out, 'merged');
    assert.strictEqual(attempts, 2);
    assert.match(warnings[0], /retry 1\): connection reset/);
  });
});
