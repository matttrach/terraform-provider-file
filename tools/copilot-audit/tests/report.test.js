import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderReport, statusLine } from '../lib/report.js';
import { emptyStats, evaluateSpike } from '../lib/stats.js';
import { entry } from './fixtures.js';

const LINKS = { statsLink: 'copilot-stats.json', readmeLink: '../tools/copilot-audit/README.md' };

describe('renderReport', () => {
  test('renders empty stats', () => {
    const md = renderReport({ stats: emptyStats(), ...LINKS });
    assert.match(md, /^# Copilot audit\n\nGenerated from \[the audit statistics\]\(copilot-stats\.json\)/);
    assert.match(md, /\[the tool's README\]\(\.\.\/tools\/copilot-audit\/README\.md\)/);
    assert.match(md, /\*\*Not enough data\.\*\* Spikes are judged from 10 recorded PRs; 0 so far\./);
    assert.match(md, /\| Escape rate \(accepted \/ findings\) \| n\/a +\|/);
    assert.doesNotMatch(md, /Escapes per PR/);
    assert.match(md, /## Pull requests\n\nNone recorded yet\.\n/);
    assert.match(md, /## Remediation projects\n\nNone\.\n$/);
  });

  test('renders entries newest first, the window means and remediations', () => {
    const entries = [];
    for (let pr = 1; pr <= 5; pr++) {
      entries.push(entry(pr, 0, 1));
    }
    entries.push(entry(6, 1), entry(7, 2), entry(8, 0), entry(9, 0), entry(10, 3));
    const stats = {
      ...emptyStats(),
      entries,
      remediations: [
        { afterPr: 9, opened: '2026-02-02', link: 'https://example.test/b', summary: 'Second |\n project' },
        { afterPr: 8, opened: '2026-02-01', link: 'https://example.test/a', summary: 'First' },
      ],
    };
    const md = renderReport({ stats, ...LINKS });
    assert.match(md, /\*\*Spike, remediation in progress\.\*\*/);
    assert.match(md, /\| Escape rate \(accepted \/ findings\) \| 54\.5% +\|/);
    assert.match(md, /\| Escapes per PR, last 5 PRs +\| 1\.20 +\|/);
    assert.match(md, /\| Escapes per PR, 5 PRs before them \| 0\.00 +\|/);
    assert.match(md, /\| #10 +\| 2026-01-01 \| 3 +\|/);
    assert.ok(md.indexOf('| #10 ') < md.indexOf('| #9 '));
    const remediations = md.slice(md.indexOf('## Remediation'));
    assert.ok(remediations.indexOf('| #8 ') < remediations.indexOf('| #9 '));
    assert.match(md, /Second \\\| project/);
  });
});

describe('statusLine', () => {
  const policy = { window: 5 };

  test('describes each status', () => {
    assert.match(statusLine({ status: 'insufficient-data', have: 3, needed: 10 }, policy), /^\*\*Not enough data/);
    assert.match(statusLine({ status: 'ok', windowStart: 4 }, policy), /^\*\*OK\.\*\* .*from #4/);
    assert.match(
      statusLine({ status: 'remediated', windowStart: 4, remediation: { opened: '2026-01-01', summary: 'x' } }, policy),
      /remediation opened 2026-01-01: x\.$/,
    );
    assert.match(
      statusLine({ status: 'spike', windowStart: 4 }, policy),
      /^\*\*Spike: start a remediation project\.\*\*/,
    );
  });

  test('agrees with evaluateSpike', () => {
    assert.match(statusLine(evaluateSpike(emptyStats()), emptyStats().policy), /0 so far/);
  });
});
