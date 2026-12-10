import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildPrompt, fenceFor, truncate } from '../lib/prompt.js';

const CHANGES = {
  base: 'origin/main',
  mergeBase: 'abc123',
  diff: 'diff --git a/x b/x\n+code\n',
  files: ['M\tx'],
  untracked: ['new.go'],
};

describe('buildPrompt', () => {
  test('changes mode carries the rubric, exclusions, scope, diff and report format, and nothing else', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: '\n# Rules\n\n- be good\n\n',
      exclude: ['plans/'],
      changes: CHANGES,
    });
    assert.match(prompt, /^# Contextless code review\n/);
    assert.match(prompt, /You have no plan,\ntask description or conversation with its author/);
    assert.match(prompt, /Do not read these paths[^\n]*\n\n- plans\/\n/);
    assert.match(prompt, /## Rubric\n\n# Rules\n\n- be good\n/);
    assert.match(prompt, /from `abc123` \(the merge base with `origin\/main`\)/);
    assert.match(prompt, /Changed files \(git name-status\):\n\n- M\tx\n/);
    assert.match(prompt, /read them in full:\n\n- new\.go\n/);
    assert.match(prompt, /```diff\ndiff --git a\/x b\/x\n\+code\n```\n/);
    assert.doesNotMatch(prompt, /is cut at/);
    assert.match(prompt, /VERDICT: PASS\nVERDICT: FAIL\n/);
  });

  test('changes mode without tracked changes, untracked files or exclusions', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: 'r',
      exclude: [],
      changes: { ...CHANGES, diff: '', files: [], untracked: [] },
    });
    assert.match(prompt, /No tracked file changed\./);
    assert.doesNotMatch(prompt, /Do not read these paths|New files|```diff/);
  });

  test('cuts a long diff, closes the fence and says how to read the rest', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: 'r',
      exclude: [],
      changes: { ...CHANGES, diff: 'a'.repeat(50) },
      maxDiffBytes: 10,
    });
    assert.match(prompt, /```diff\na{10}\n```\n/);
    assert.match(prompt, /cut at 10 bytes\. Run `git diff abc123` to read the rest/);
  });

  test('codebase mode lists the files in scope', () => {
    const prompt = buildPrompt({ mode: 'codebase', rubric: 'r', exclude: ['.gemini/'], files: ['a.go', 'b.go'] });
    assert.match(prompt, /## Scope: the whole repository/);
    assert.match(prompt, /These are the 2 tracked files in scope:\n\n- a\.go\n- b\.go\n/);
    assert.doesNotMatch(prompt, /```diff/);
  });
});

describe('truncate', () => {
  test('keeps short text and cuts long text on a character boundary', () => {
    assert.deepEqual(truncate('abc', 3), { text: 'abc', truncated: false });
    assert.deepEqual(truncate('abcd', 3), { text: 'abc', truncated: true });
    assert.deepEqual(truncate('aé', 2), { text: 'a', truncated: true });
  });
});

describe('fenceFor', () => {
  test('outgrows any backtick run in the text', () => {
    assert.equal(fenceFor('plain'), '```');
    assert.equal(fenceFor('a `b` c'), '```');
    assert.equal(fenceFor('````md\n````'), '`````');
  });
});
