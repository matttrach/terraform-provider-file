import fs from 'node:fs';
import path from 'node:path';
import { loadStats } from '../../copilot-audit/cli.js';
import { statusLine } from '../../copilot-audit/lib/report.js';
import { evaluateSpike } from '../../copilot-audit/lib/stats.js';
import { loadContext } from '../../../.gemini/tools/productmap/cli.js';
import { listTestFiles, scanAnnotations } from '../../../.gemini/tools/productmap/lib/annotations.js';
import { evaluate } from '../../../.gemini/tools/productmap/lib/map.js';
import { countStatuses, table } from '../../../.gemini/tools/productmap/lib/report.js';

/**
 * Counts baseline entries per rule.
 * @param {{ entries: { rule: string }[] } | null} baseline
 * @returns {Map<string, number>}
 */
export function countByRule(baseline) {
  const counts = new Map();
  for (const entry of baseline?.entries ?? []) {
    counts.set(entry.rule, (counts.get(entry.rule) ?? 0) + 1);
  }
  return counts;
}

/**
 * Formats a signed difference, e.g. `+2`, `-1` or `0`.
 * @param {number} n
 * @returns {string}
 */
export function signed(n) {
  return n > 0 ? `+${n}` : String(n);
}

/**
 * Renders the rulecheck result from its JSON report.
 * @param {any} report - Parsed `rulecheck-report.json`, or null when it was not produced
 * @returns {string[]}
 */
export function rulecheckSection(report) {
  const out = ['## Static rule checks', ''];
  if (!report) {
    return [...out, 'Not run: no rulecheck report was found. Run `make rulecheck`.'];
  }
  const s = report.summary;
  out.push(
    `**${report.status.toUpperCase()}**: ${s.findings} finding(s), ${s.baselined} baselined, ${s.new} new, ` +
      `${s.stale} stale, ${s.errors} error(s).`,
    '',
    table(
      ['Rule', 'Status', 'Findings', 'New'],
      report.rules.map((r) => [`\`${r.id}\``, r.status, String(r.findings), String(r.new)]),
    ),
  );
  return out;
}

/**
 * Renders the baseline ratchet: entries per rule now and on the base branch. Any growth is
 * called out, because new baseline entries silence violations instead of fixing them.
 * @param {any} current - Parsed baseline of the working tree
 * @param {any} base - Parsed baseline on the base ref, or null when unavailable
 * @param {string | undefined} baseRef
 * @returns {string[]}
 */
export function baselineSection(current, base, baseRef) {
  const out = ['## Rule baseline', ''];
  const now = countByRule(current);
  if (!base) {
    const total = current?.entries?.length ?? 0;
    const note = baseRef ? ` The baseline on \`${baseRef}\` could not be read, so there is no delta.` : '';
    return [...out, `${total} baselined finding(s).${note}`];
  }
  const before = countByRule(base);
  const rules = [...new Set([...now.keys(), ...before.keys()])].sort();
  const rows = rules.map((rule) => {
    const a = before.get(rule) ?? 0;
    const b = now.get(rule) ?? 0;
    return [`\`${rule}\``, String(a), String(b), signed(b - a)];
  });
  const growth = rules.filter((rule) => (now.get(rule) ?? 0) > (before.get(rule) ?? 0));
  out.push(
    growth.length > 0
      ? `**The baseline grew** for ${growth.map((r) => `\`${r}\``).join(', ')}. New entries hide violations; fix the code instead.`
      : `The baseline did not grow compared with \`${baseRef}\`.`,
    '',
    table(['Rule', baseRef, 'This change', 'Delta'], rows),
  );
  return out;
}

/**
 * Renders product map coverage, listing every known defect so it stays visible.
 * @param {string} root
 * @param {string} mapRel
 * @param {string[]} [problems] - Receives a message when the map cannot be evaluated
 * @returns {string[]}
 */
export function productmapSection(root, mapRel, problems = []) {
  const out = ['## Product map', ''];
  let coverage;
  let findings;
  try {
    const ctx = loadContext(root, mapRel);
    const surface = JSON.parse(fs.readFileSync(ctx.surfacePath, 'utf8'));
    const annotations = scanAnnotations(root, listTestFiles(root, ctx.map.tests));
    ({ coverage, findings } = evaluate({ map: ctx.map, surface, annotations }));
  } catch (err) {
    const message = `Could not evaluate the product map: ${err.message}`;
    problems.push(message);
    return [...out, message];
  }
  const c = countStatuses(coverage);
  out.push(
    `${coverage.length} permutation(s): ${c.covered} covered, ${c['known-defect']} known defect, ` +
      `${c.missing} missing, ${c.exempt} exempt. ${findings.length} finding(s).`,
  );
  const defects = coverage.filter((row) => row.defects.length > 0);
  if (defects.length > 0) {
    out.push(
      '',
      '**Known defects** (tests skip these until the defect is fixed):',
      '',
      ...defects.map((row) => {
        const what = row.permutation ? `\`${row.subject}\` ${row.permutation}` : `\`${row.subject}\``;
        return `- ${what}: ${row.defects.join(', ')}`;
      }),
    );
  }
  return out;
}

/**
 * Renders the Copilot audit status.
 * @param {string} statsPath
 * @param {string[]} [problems] - Receives a message when the statistics cannot be read
 * @returns {string[]}
 */
export function copilotSection(statsPath, problems = []) {
  const out = ['## Copilot audit', ''];
  try {
    const stats = loadStats(statsPath, { allowMissing: false });
    return [...out, statusLine(evaluateSpike(stats), stats.policy)];
  } catch (err) {
    const message = `Could not read the Copilot audit statistics: ${err.message}`;
    problems.push(message);
    return [...out, message];
  }
}

/**
 * Reads a JSON file, returning null when it does not exist.
 * @param {string} file
 * @returns {any}
 */
export function readJsonIfPresent(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/**
 * Builds the whole summary. A section whose input cannot be read is still rendered, with the
 * reason, and the reason is also added to `problems` so the caller can report an incomplete
 * summary.
 * @param {object} input
 * @param {string} input.root
 * @param {any} input.report - Parsed rulecheck report or null
 * @param {any} input.baseline - Parsed working-tree baseline or null
 * @param {any} input.baseBaseline - Parsed base-ref baseline or null
 * @param {string} [input.baseRef]
 * @param {string} input.mapRel
 * @param {string} input.statsRel
 * @param {string[]} [input.problems] - Receives one message per unreadable input
 * @returns {string}
 */
export function renderSummary({ root, report, baseline, baseBaseline, baseRef, mapRel, statsRel, problems = [] }) {
  const sections = [
    [
      '# Verification summary',
      '',
      'Generated by `make verify-summary` from the committed tree and the rulecheck report.',
    ],
    rulecheckSection(report),
    baselineSection(baseline, baseBaseline, baseRef),
    productmapSection(root, mapRel, problems),
    copilotSection(path.resolve(root, statsRel), problems),
  ];
  return `${sections.map((s) => s.join('\n')).join('\n\n')}\n`;
}
