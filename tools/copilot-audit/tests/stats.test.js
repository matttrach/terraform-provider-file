import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  DEFAULT_POLICY,
  emptyStats,
  evaluateSpike,
  serializeStats,
  totals,
  upsertEntry,
  validateStats,
} from '../lib/stats.js';
import { entry } from './fixtures.js';

/** Stats with `quiet` PRs of one rejected finding each, followed by PRs with the given escapes. */
function history(quiet, recentEscapes, remediations = []) {
  const entries = [];
  for (let i = 0; i < quiet; i++) {
    entries.push(entry(i + 1, 0, 1));
  }
  recentEscapes.forEach((accepted, i) => entries.push(entry(quiet + i + 1, accepted)));
  return { ...emptyStats(), entries, remediations };
}

const REMEDIATION = { afterPr: 6, opened: '2026-02-01', link: 'https://example.test/1', summary: 'Split the client' };

describe('validateStats', () => {
  test('accepts empty and populated stats', () => {
    validateStats(emptyStats());
    validateStats(history(5, [1, 2, 0, 0, 3], [REMEDIATION]));
  });

  test('rejects a non-object', () => {
    for (const bad of [null, [], 'x']) {
      assert.throws(() => validateStats(bad), /must be a JSON object/);
    }
  });

  test('names every problem', () => {
    const bad = {
      policy: { window: 0, baseline: 1.5, factor: 0.5, minMean: -1 },
      entries: [
        entry(1),
        entry(1),
        { pr: 0, recorded: 'today', findings: 1, accepted: 0, rejected: 0, duplicate: 0 },
        { pr: 3, recorded: '2026-01-01', findings: -1, accepted: 'x' },
        null,
      ],
      remediations: [{ afterPr: 'x', opened: '', link: ' ', summary: 3 }, null],
    };
    assert.throws(
      () => validateStats(bad),
      (e) => {
        const expected = [
          'policy.window must be a positive integer',
          'policy.baseline must be a positive integer',
          'policy.minBaseline must be a positive integer',
          'policy.factor must be a number of at least 1',
          'policy.minMean must be a non-negative number',
          'entries[1]: PR #1 is recorded twice',
          'entries[2].pr must be a positive integer',
          'entries[2].recorded must be a YYYY-MM-DD date',
          'entries[2]: accepted + rejected + duplicate must equal findings',
          'entries[3]: findings, accepted, rejected, duplicate must be non-negative integers',
          'entries[4].pr must be a positive integer',
          'entries[4].recorded must be a YYYY-MM-DD date',
          'remediations[0].afterPr must be a positive integer',
          'remediations[0].opened must be a YYYY-MM-DD date',
          'remediations[0].link must be a non-empty string',
          'remediations[0].summary must be a non-empty string',
          'remediations[1].afterPr must be a positive integer',
        ];
        for (const message of expected) {
          assert.ok(e.message.includes(`  - ${message}\n`) || e.message.endsWith(`  - ${message}`), message);
        }
        return /^the stats file is invalid:\n/.test(e.message);
      },
    );
  });

  test('requires the policy and the lists', () => {
    assert.throws(
      () => validateStats({}),
      (e) =>
        /policy\.window/.test(e.message) &&
        /entries must be a list/.test(e.message) &&
        /remediations must be a list/.test(e.message),
    );
  });
});

describe('upsertEntry and serializeStats', () => {
  test('adds or replaces by PR, keeping PR order, without mutating the input', () => {
    const base = { ...emptyStats(), entries: [entry(5), entry(2)] };
    const added = upsertEntry(base, entry(3, 1));
    assert.deepEqual(
      added.entries.map((e) => e.pr),
      [2, 3, 5],
    );
    const replaced = upsertEntry(added, entry(3, 2));
    assert.deepEqual(replaced.entries.find((e) => e.pr === 3).accepted, 2);
    assert.equal(replaced.entries.length, 3);
    assert.deepEqual(
      base.entries.map((e) => e.pr),
      [5, 2],
    );
  });

  test('serializes as expanded JSON with a trailing newline', () => {
    const text = serializeStats(emptyStats());
    assert.deepEqual(JSON.parse(text), { policy: DEFAULT_POLICY, entries: [], remediations: [] });
    assert.match(text, /^\{\n {2}"policy": \{\n {4}"window": 5,/);
    assert.ok(text.endsWith('}\n'));
  });
});

describe('totals', () => {
  test('sums the counts', () => {
    assert.deepEqual(totals([entry(1, 2, 1), entry(2, 0, 3)]), {
      prs: 2,
      findings: 6,
      accepted: 2,
      rejected: 4,
      duplicate: 0,
    });
    assert.deepEqual(totals([]), { prs: 0, findings: 0, accepted: 0, rejected: 0, duplicate: 0 });
  });
});

describe('evaluateSpike', () => {
  test('needs window + minBaseline PRs', () => {
    assert.deepEqual(evaluateSpike(history(5, [9, 9, 9, 9])), { status: 'insufficient-data', have: 9, needed: 10 });
  });

  test('is ok when escapes stay low or do not rise enough', () => {
    const low = evaluateSpike(history(5, [1, 0, 0, 0, 0]));
    assert.deepEqual(low, { status: 'ok', windowStart: 6, recentMean: 0.2, baselineMean: 0, baselineSize: 5 });

    const steady = history(0, [1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
    assert.equal(evaluateSpike(steady).status, 'ok');
  });

  test('flags a spike until a remediation covers the window', () => {
    const spiking = history(5, [1, 2, 0, 0, 3]);
    assert.deepEqual(evaluateSpike(spiking), {
      status: 'spike',
      windowStart: 6,
      recentMean: 1.2,
      baselineMean: 0,
      baselineSize: 5,
    });

    const old = { ...REMEDIATION, afterPr: 5 };
    assert.equal(evaluateSpike({ ...spiking, remediations: [old] }).status, 'spike');

    const covered = evaluateSpike({ ...spiking, remediations: [old, REMEDIATION] });
    assert.equal(covered.status, 'remediated');
    assert.equal(covered.remediation, REMEDIATION);
  });

  test('limits the baseline to the most recent PRs before the window', () => {
    // An old noisy stretch (3 escapes per PR) falls outside a baseline of 5.
    const stats = history(0, [3, 3, 3, 3, 3, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2]);
    stats.policy = { ...stats.policy, baseline: 5 };
    const result = evaluateSpike(stats);
    assert.equal(result.status, 'spike');
    assert.equal(result.baselineSize, 5);
    assert.equal(result.baselineMean, 0);
  });

  test('sorts entries by PR before windowing', () => {
    const stats = history(5, [1, 2, 0, 0, 3]);
    stats.entries.reverse();
    assert.equal(evaluateSpike(stats).windowStart, 6);
  });
});
