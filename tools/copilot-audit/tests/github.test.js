import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { REVIEW_THREADS_QUERY, fetchReviewThreads } from '../lib/github.js';
import { copilotThread, page } from './fixtures.js';

const noSleep = { sleep: async () => {}, random: () => 0 };

function fakeGh(responses) {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    return responses.shift();
  };
  return { run, calls };
}

describe('fetchReviewThreads', () => {
  test('pages through the threads, letting gh resolve the repository by default', async () => {
    const a = copilotThread('accepted');
    const b = copilotThread(null);
    const { run, calls } = fakeGh([
      { code: 0, stdout: page([a], 'CUR1'), stderr: '' },
      { code: 0, stdout: page([b]), stderr: '' },
    ]);
    assert.deepEqual(await fetchReviewThreads({ pr: 7, root: '/repo', run }), [a, b]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], {
      command: 'gh',
      args: [
        'api',
        'graphql',
        '-f',
        `query=${REVIEW_THREADS_QUERY}`,
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-F',
        'number=7',
      ],
      cwd: '/repo',
    });
    assert.deepEqual(calls[1].args.slice(-2), ['-f', 'cursor=CUR1']);
  });

  test('uses an explicit repository', async () => {
    const { run, calls } = fakeGh([{ code: 0, stdout: page([]), stderr: '' }]);
    assert.deepEqual(await fetchReviewThreads({ pr: 1, repo: 'rancher/file', root: '/r', run }), []);
    assert.deepEqual(calls[0].args.slice(4), ['-F', 'owner=rancher', '-F', 'name=file', '-F', 'number=1']);
  });

  test('retries transient gh failures and fails fast on others', async () => {
    const { run, calls } = fakeGh([
      { code: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway\n' },
      { code: 0, stdout: page([]), stderr: '' },
    ]);
    assert.deepEqual(await fetchReviewThreads({ pr: 1, root: '/r', run, retry: noSleep }), []);
    assert.equal(calls.length, 2);

    const auth = fakeGh([{ code: 4, stdout: '', stderr: 'gh auth login required\n' }]);
    await assert.rejects(
      fetchReviewThreads({ pr: 1, root: '/r', run: auth.run, retry: noSleep }),
      /gh api graphql failed \(exit 4\): gh auth login required/,
    );
    assert.equal(auth.calls.length, 1);
  });

  test('reports a missing pull request', async () => {
    const { run } = fakeGh([{ code: 0, stdout: '{"data":{"repository":{"pullRequest":null}}}', stderr: '' }]);
    await assert.rejects(fetchReviewThreads({ pr: 9, root: '/r', run }), /pull request #9 was not found/);
  });

  test('runs the real gh by default', async () => {
    // A bogus repository and an empty PATH make gh unreachable without touching the network.
    const saved = process.env.PATH;
    process.env.PATH = '';
    try {
      await assert.rejects(fetchReviewThreads({ pr: 1, repo: 'x/y', root: '/', retry: noSleep }), /failed to start gh/);
    } finally {
      process.env.PATH = saved;
    }
  });
});
