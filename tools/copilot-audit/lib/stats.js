import { VERDICTS } from './tally.js';

/**
 * Spike policy. A spike is a rise in escapes: accepted Copilot findings, i.e. defects that local
 * verification and the contextless review let through.
 * - window: number of most recent PRs compared against the baseline
 * - baseline: maximum number of PRs before the window that form the baseline
 * - minBaseline: minimum number of baseline PRs before spikes are judged at all
 * - factor: the window's mean escapes per PR must exceed factor x the baseline mean
 * - minMean: ... and be at least this, so one escape after a quiet stretch is not a spike
 */
export const DEFAULT_POLICY = Object.freeze({ window: 5, baseline: 20, minBaseline: 5, factor: 2, minMean: 1 });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @returns {{ policy: typeof DEFAULT_POLICY, entries: any[], remediations: any[] }} */
export function emptyStats() {
  return { policy: { ...DEFAULT_POLICY }, entries: [], remediations: [] };
}

/**
 * Throws if the stats file content is malformed, naming every problem.
 * @param {any} stats
 */
export function validateStats(stats) {
  if (stats === null || typeof stats !== 'object' || Array.isArray(stats)) {
    throw new Error('the stats file must be a JSON object');
  }
  const problems = [];
  const policy = stats.policy ?? {};
  for (const key of ['window', 'baseline', 'minBaseline']) {
    if (!isCount(policy[key]) || policy[key] === 0) {
      problems.push(`policy.${key} must be a positive integer`);
    }
  }
  if (typeof policy.factor !== 'number' || !(policy.factor >= 1)) {
    problems.push('policy.factor must be a number of at least 1');
  }
  if (typeof policy.minMean !== 'number' || !(policy.minMean >= 0)) {
    problems.push('policy.minMean must be a non-negative number');
  }
  if (!Array.isArray(stats.entries)) {
    problems.push('entries must be a list');
  } else {
    const seen = new Set();
    stats.entries.forEach((entry, i) => {
      const where = `entries[${i}]`;
      if (!isCount(entry?.pr) || entry.pr === 0) {
        problems.push(`${where}.pr must be a positive integer`);
      } else if (seen.has(entry.pr)) {
        problems.push(`${where}: PR #${entry.pr} is recorded twice`);
      } else {
        seen.add(entry.pr);
      }
      if (!DATE.test(entry?.recorded ?? '')) {
        problems.push(`${where}.recorded must be a YYYY-MM-DD date`);
      }
      const counts = ['findings', ...VERDICTS];
      const bad = counts.filter((key) => !isCount(entry?.[key]));
      if (bad.length > 0) {
        problems.push(`${where}: ${bad.join(', ')} must be non-negative integers`);
      } else if (entry.accepted + entry.rejected + entry.duplicate !== entry.findings) {
        problems.push(`${where}: accepted + rejected + duplicate must equal findings`);
      }
    });
  }
  if (!Array.isArray(stats.remediations)) {
    problems.push('remediations must be a list');
  } else {
    stats.remediations.forEach((r, i) => {
      const where = `remediations[${i}]`;
      if (!isCount(r?.afterPr) || r.afterPr === 0) {
        problems.push(`${where}.afterPr must be a positive integer`);
      }
      if (!DATE.test(r?.opened ?? '')) {
        problems.push(`${where}.opened must be a YYYY-MM-DD date`);
      }
      for (const key of ['link', 'summary']) {
        if (typeof r?.[key] !== 'string' || r[key].trim() === '') {
          problems.push(`${where}.${key} must be a non-empty string`);
        }
      }
    });
  }
  if (problems.length > 0) {
    throw new Error(`the stats file is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

function isCount(value) {
  return Number.isInteger(value) && value >= 0;
}

/**
 * Returns new stats with the entry added, or replacing the entry for the same PR. Entries stay
 * sorted by PR number.
 * @param {ReturnType<typeof emptyStats>} stats
 * @param {{ pr: number, recorded: string, findings: number, accepted: number, rejected: number, duplicate: number }} entry
 */
export function upsertEntry(stats, entry) {
  const entries = [...stats.entries.filter((e) => e.pr !== entry.pr), entry].sort((a, b) => a.pr - b.pr);
  return { ...stats, entries };
}

/**
 * Serializes stats. Fully expanded JSON is also Prettier's layout, so the file passes the format check.
 * @param {ReturnType<typeof emptyStats>} stats
 * @returns {string}
 */
export function serializeStats(stats) {
  return `${JSON.stringify(stats, null, 2)}\n`;
}

/**
 * Sums the counts of a list of entries.
 * @param {any[]} entries
 */
export function totals(entries) {
  const sum = (key) => entries.reduce((acc, e) => acc + e[key], 0);
  return {
    prs: entries.length,
    findings: sum('findings'),
    accepted: sum('accepted'),
    rejected: sum('rejected'),
    duplicate: sum('duplicate'),
  };
}

function meanAccepted(entries) {
  return entries.length === 0 ? 0 : totals(entries).accepted / entries.length;
}

/**
 * Judges the most recent window of PRs against the baseline before it.
 * @param {ReturnType<typeof emptyStats>} stats - Validated stats
 * @returns {{ status: 'insufficient-data', have: number, needed: number } | { status: 'ok' | 'spike' | 'remediated', windowStart: number, recentMean: number, baselineMean: number, baselineSize: number, remediation?: any }}
 */
export function evaluateSpike(stats) {
  const { window, baseline, minBaseline, factor, minMean } = stats.policy;
  const entries = [...stats.entries].sort((a, b) => a.pr - b.pr);
  const needed = window + minBaseline;
  if (entries.length < needed) {
    return { status: 'insufficient-data', have: entries.length, needed };
  }
  const recent = entries.slice(-window);
  const prior = entries.slice(0, -window).slice(-baseline);
  const recentMean = meanAccepted(recent);
  const baselineMean = meanAccepted(prior);
  const windowStart = recent[0].pr;
  const result = { windowStart, recentMean, baselineMean, baselineSize: prior.length };
  if (recentMean < minMean || recentMean <= factor * baselineMean) {
    return { status: 'ok', ...result };
  }
  const remediation = stats.remediations.find((r) => r.afterPr >= windowStart);
  return remediation === undefined ? { status: 'spike', ...result } : { status: 'remediated', ...result, remediation };
}
