import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BUILTIN_METHOD, buildPrompt, fenceFor, truncate } from '../lib/prompt.js';

const CHANGES = {
  base: 'origin/main',
  mergeBase: 'abc123',
  diff: 'diff --git a/x b/x\n+code\n',
  files: ['M\tx'],
  untracked: ['new.go'],
};

describe('buildPrompt', () => {
  test('changes mode carries the method, rubric, exclusions, scope, diff and verdict line, and nothing else', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: '\n# Rules\n\n- be good\n\n',
      exclude: ['plans/'],
      changes: CHANGES,
    });
    assert.match(prompt, /^# Contextless code review\n/);
    assert.match(prompt, /You have no plan,\ntask description or conversation with its author/);
    assert.match(prompt, /You run non-interactively/);
    assert.match(prompt, /Do not read these paths[^\n]*\n\n- plans\/\n/);
    assert.doesNotMatch(prompt, /Read these paths only for the rules/);
    assert.ok(prompt.includes(`## Review method\n\n${BUILTIN_METHOD.trim()}\n`));
    assert.match(prompt, /## Rubric\n\nThe repository's own standard[^\n]*\n\n# Rules\n\n- be good\n/);
    assert.match(prompt, /from `abc123` \(the merge base with `origin\/main`\)/);
    assert.match(prompt, /Changed files \(git name-status\):\n\n- M\tx\n/);
    assert.match(prompt, /read them in full:\n\n- new\.go\n/);
    assert.match(prompt, /```diff\ndiff --git a\/x b\/x\n\+code\n```\n/);
    assert.doesNotMatch(prompt, /is cut at/);
    assert.match(prompt, /VERDICT: PASS\nVERDICT: FAIL\n/);
    assert.match(prompt, /FAIL when the verdict is \*\*Needs changes\*\*/);
  });

  test('uses a given method and lists context paths', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: 'r',
      method: '\n# Review a Code Change\n\n',
      exclude: [],
      context: ['.gemini/'],
      changes: CHANGES,
    });
    assert.match(prompt, /## Review method\n\n# Review a Code Change\n\n## Rubric/);
    assert.doesNotMatch(prompt, /The bar:/);
    assert.match(prompt, /Read these paths only for the rules[^\n]*\n\n- \.gemini\/\n/);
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

  test('cuts a long diff, closes the fence and says how to read the rest without excluded paths', () => {
    const prompt = buildPrompt({
      mode: 'changes',
      rubric: 'r',
      exclude: ['plans/'],
      changes: { ...CHANGES, diff: 'a'.repeat(50) },
      maxDiffBytes: 10,
    });
    assert.match(prompt, /```diff\na{10}\n```\n/);
    assert.match(prompt, /cut at 10 bytes\. Do not run a plain `git diff` for the rest/);
    assert.match(prompt, /run `git diff abc123 -- <path>` with that listed path only/);
    assert.doesNotMatch(prompt, /Run `git diff abc123`/);
  });

  test('codebase mode lists the files in scope', () => {
    const prompt = buildPrompt({ mode: 'codebase', rubric: 'r', exclude: ['.gemini/'], files: ['a.go', 'b.go'] });
    assert.match(prompt, /## Scope: the whole repository\n\nThe directory to review is the repository root\./);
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
