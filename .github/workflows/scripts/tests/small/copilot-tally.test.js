import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { VERDICTS, isCopilot, tallyThreads, verdictOf } from '../../lib/copilot-tally.js';

const COPILOT = 'copilot-pull-request-reviewer';

/** A review comment; a null login stands for a deleted account. */
function comment(login, body, url = '') {
  return { author: login === null ? null : { login }, body, url };
}

/** A review thread with the given comments. */
function thread(comments, { path = 'a.go', line = 1 } = {}) {
  return { path, line, comments: { nodes: comments } };
}

/** A Copilot thread with an optional verdict reply from the author. */
function copilotThread(verdict, options = {}) {
  const replies = verdict === null ? [] : [comment('author', `Fixed.\naudit: ${verdict}`)];
  return thread([comment(COPILOT, 'Possible bug here', `https://example.test/${verdict}`), ...replies], options);
}

describe('isCopilot', () => {
  test('matches Copilot logins case-insensitively', () => {
    assert.equal(isCopilot(COPILOT), true);
    assert.equal(isCopilot('Copilot'), true);
    assert.equal(isCopilot('octocat'), false);
    assert.equal(isCopilot(undefined), false);
  });
});

describe('verdictOf', () => {
  test('takes the last marker from replies not written by Copilot', () => {
    const t = thread([
      comment(COPILOT, 'audit: accepted'),
      comment('author', 'audit: rejected'),
      comment(COPILOT, 'audit: duplicate'),
      comment('reviewer', 'On reflection:\n> **Audit: ACCEPTED** - real bug'),
      comment(null, undefined),
    ]);
    assert.equal(verdictOf(t), 'accepted');
  });

  test('ignores markers that are not at the start of a line or name no verdict', () => {
    const t = thread([comment(COPILOT, 'x'), comment('author', 'not audit: accepted\naudit: maybe')]);
    assert.equal(verdictOf(t), null);
  });
});

describe('tallyThreads', () => {
  test('counts Copilot threads by verdict and lists the unmarked ones', () => {
    const long = 'word '.repeat(30);
    const threads = [
      ...VERDICTS.map((v) => copilotThread(v)),
      copilotThread('accepted'),
      copilotThread(null, { path: 'b.go', line: 7 }),
      { comments: { nodes: [comment(COPILOT, long)] } },
      thread([{ author: { login: COPILOT } }]),
      thread([comment('human', 'audit: accepted')]),
      thread([]),
    ];
    const tally = tallyThreads(threads);
    assert.deepEqual(
      { ...tally, unmarked: tally.unmarked.length },
      { findings: 7, accepted: 2, rejected: 1, duplicate: 1, unmarked: 3 },
    );
    assert.deepEqual(tally.unmarked[0], {
      path: 'b.go',
      line: 7,
      url: 'https://example.test/null',
      excerpt: 'Possible bug here',
    });
    assert.equal(tally.unmarked[1].path, '');
    assert.equal(tally.unmarked[1].line, null);
    assert.equal(tally.unmarked[1].excerpt.length, 80);
    assert.match(tally.unmarked[1].excerpt, /^word word .*\.\.\.$/);
    assert.deepEqual(tally.unmarked[2], { path: 'a.go', line: 1, url: '', excerpt: '' });
  });
});
