import { fingerprint } from './findings.js';

/**
 * Builds the machine-readable report. It contains no timestamps or absolute paths, so identical
 * inputs produce byte-identical reports.
 * @param {import('./runner.js').RuleResult[]} results
 * @param {ReturnType<import('./baseline.js').compareToBaseline>} comparison
 * @returns {object}
 */
export function buildReport(results, comparison) {
  const errored = results.filter((r) => r.status === 'error');
  const failed = errored.length > 0 || comparison.newFindings.length > 0 || comparison.stale.length > 0;
  return {
    status: failed ? 'fail' : 'pass',
    summary: {
      rules: results.length,
      errors: errored.length,
      findings: results.reduce((n, r) => n + r.findings.length, 0),
      baselined: comparison.baselined,
      new: comparison.newFindings.length,
      stale: comparison.stale.length,
    },
    rules: results.map((r) => ({
      id: r.id,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      findings: r.findings.length,
      new: comparison.newFindings.filter((f) => f.rule === r.id).length,
    })),
    newFindings: comparison.newFindings,
    staleBaseline: comparison.stale.map((e) => ({ ...e, fingerprint: fingerprint(e) })),
  };
}

/**
 * Renders the report for humans.
 * @param {ReturnType<typeof buildReport>} report
 * @returns {string}
 */
export function formatReport(report) {
  const out = [];
  for (const rule of report.rules) {
    const mark = rule.status === 'error' ? 'ERROR' : rule.new > 0 ? 'FAIL ' : 'ok   ';
    out.push(`${mark} ${rule.id} (${rule.findings} finding(s), ${rule.new} new)`);
    if (rule.error) {
      out.push(...rule.error.split('\n').map((line) => `      ${line}`));
    }
  }
  if (report.newFindings.length > 0) {
    out.push('', 'New violations (not in baseline):');
    for (const f of report.newFindings) {
      out.push(`  ${f.file}:${f.line}:${f.col} [${f.rule}] ${f.symbol}: ${f.message}`);
    }
  }
  if (report.staleBaseline.length > 0) {
    out.push('', 'Stale baseline entries (violation no longer occurs; run `make rulecheck-baseline` to remove):');
    for (const e of report.staleBaseline) {
      out.push(`  ${e.fingerprint}`);
    }
  }
  const s = report.summary;
  out.push(
    '',
    `rulecheck: ${s.rules} rule(s), ${s.findings} finding(s): ${s.baselined} baselined, ${s.new} new, ${s.stale} stale, ${s.errors} error(s)`,
    `RESULT: ${report.status.toUpperCase()}`,
  );
  return `${out.join('\n')}\n`;
}
