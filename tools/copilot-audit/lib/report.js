import { table } from '../../../.gemini/tools/productmap/lib/report.js';
import { evaluateSpike, totals } from './stats.js';

/**
 * Renders the audit report (Markdown) from the stats. The output depends only on the stats, so a
 * stale report is detectable by regenerating it.
 * @param {object} options
 * @param {ReturnType<import('./stats.js').emptyStats>} options.stats - Validated stats
 * @param {string} options.statsLink - Link from the report to the stats file
 * @param {string} options.readmeLink - Link from the report to the tool's README
 * @returns {string}
 */
export function renderReport({ stats, statsLink, readmeLink }) {
  const evaluation = evaluateSpike(stats);
  const all = totals(stats.entries);
  const { policy } = stats;
  const out = [
    '# Copilot audit',
    '',
    `Generated from [the audit statistics](${statsLink}) by \`make copilot-audit-report\`. Do not edit it by hand; see [the tool's README](${readmeLink}).`,
    '',
    'Copilot reviews every pull request as an independent auditor. Each Copilot review thread gets a verdict: **accepted** (a real defect), **rejected** (not a defect) or **duplicate** (already known or already reported). An accepted finding is an escape: a defect that the tests, rulecheck and the contextless local review all missed.',
    '',
    '## Status',
    '',
    statusLine(evaluation, policy),
    '',
    table(
      ['Measure', 'Value'],
      [
        ['Pull requests recorded', String(all.prs)],
        ['Copilot findings', String(all.findings)],
        ['Accepted (escapes)', String(all.accepted)],
        ['Rejected', String(all.rejected)],
        ['Duplicate', String(all.duplicate)],
        ['Escape rate (accepted / findings)', rate(all.accepted, all.findings)],
        ...(evaluation.status === 'insufficient-data'
          ? []
          : [
              [`Escapes per PR, last ${policy.window} PRs`, evaluation.recentMean.toFixed(2)],
              [`Escapes per PR, ${evaluation.baselineSize} PRs before them`, evaluation.baselineMean.toFixed(2)],
            ]),
      ],
    ),
    '',
    '## Policy',
    '',
    `A spike is when the mean number of escapes per PR over the last ${policy.window} PRs is at least ${policy.minMean} and more than ${policy.factor} times the mean over the up to ${policy.baseline} PRs before them. Spikes are judged once at least ${policy.minBaseline} PRs precede the window. A spike fails \`make copilot-audit-check\` until a remediation project is recorded with \`afterPr\` at or after the first PR of the window.`,
    '',
    '## Pull requests',
    '',
    stats.entries.length === 0
      ? 'None recorded yet.'
      : table(
          ['PR', 'Recorded', 'Findings', 'Accepted', 'Rejected', 'Duplicate'],
          [...stats.entries]
            .sort((a, b) => b.pr - a.pr)
            .map((e) => [
              `#${e.pr}`,
              e.recorded,
              String(e.findings),
              String(e.accepted),
              String(e.rejected),
              String(e.duplicate),
            ]),
        ),
    '',
    '## Remediation projects',
    '',
    stats.remediations.length === 0
      ? 'None.'
      : table(
          ['After PR', 'Opened', 'Summary', 'Link'],
          [...stats.remediations]
            .sort((a, b) => a.afterPr - b.afterPr)
            .map((r) => [`#${r.afterPr}`, r.opened, cell(r.summary), cell(r.link)]),
        ),
  ];
  return `${out.join('\n')}\n`;
}

/**
 * One-sentence status for the report and the CLI.
 * @param {ReturnType<typeof evaluateSpike>} evaluation
 * @param {{ window: number }} policy
 * @returns {string}
 */
export function statusLine(evaluation, policy) {
  switch (evaluation.status) {
    case 'insufficient-data':
      return `**Not enough data.** Spikes are judged from ${evaluation.needed} recorded PRs; ${evaluation.have} so far.`;
    case 'ok':
      return `**OK.** No spike in escapes over the last ${policy.window} PRs (from #${evaluation.windowStart}).`;
    case 'remediated':
      return `**Spike, remediation in progress.** Escapes rose over the last ${policy.window} PRs (from #${evaluation.windowStart}); remediation opened ${evaluation.remediation.opened}: ${cell(evaluation.remediation.summary)}.`;
    default:
      return `**Spike: start a remediation project.** Escapes rose over the last ${policy.window} PRs (from #${evaluation.windowStart}). Clean up the architecture or improve the review rubric and prompts, then record the project under \`remediations\`.`;
  }
}

function rate(part, whole) {
  return whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`;
}

/** Keeps free text from breaking a table row. */
function cell(text) {
  return text.replace(/\s+/g, ' ').replaceAll('|', '\\|').trim();
}
