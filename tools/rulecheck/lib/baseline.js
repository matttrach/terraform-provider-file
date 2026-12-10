import fs from 'node:fs';
import { fingerprint } from './findings.js';

/**
 * Baseline (ratchet) handling.
 *
 * The baseline lists accepted pre-existing findings. A run fails when it produces a finding that is
 * not in the baseline (new violation) or when a baseline entry no longer occurs (stale entry: the
 * violation was fixed and must be removed), so the baseline can only shrink over time.
 */

export const BASELINE_VERSION = 1;

/**
 * Projects a finding onto the fields stored in the baseline.
 * @param {import('./findings.js').Finding} f
 * @returns {{ rule: string, file: string, symbol: string, detail: string }}
 */
export function baselineEntry(f) {
  return { rule: f.rule, file: f.file, symbol: f.symbol, detail: f.detail };
}

/**
 * Reads a baseline file. A missing file is an empty baseline.
 * @param {string} file
 * @returns {Array<{ rule: string, file: string, symbol: string, detail: string }>}
 */
export function readBaseline(file) {
  if (!fs.existsSync(file)) {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`baseline ${file} is not valid JSON: ${err.message}`, { cause: err });
  }
  if (parsed?.version !== BASELINE_VERSION || !Array.isArray(parsed.entries)) {
    throw new Error(`baseline ${file} must be {"version": ${BASELINE_VERSION}, "entries": [...]}`);
  }
  return parsed.entries.map(baselineEntry);
}

function countBy(items) {
  const counts = new Map();
  for (const item of items) {
    const key = fingerprint(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Compares findings against the baseline, limited to the rules that actually ran.
 * Entries are compared as multisets so duplicate fingerprints are counted, not collapsed.
 * @param {import('./findings.js').Finding[]} findings
 * @param {ReturnType<typeof readBaseline>} entries
 * @param {string[]} ruleIds
 * @returns {{ newFindings: import('./findings.js').Finding[], baselined: number, stale: ReturnType<typeof readBaseline> }}
 */
export function compareToBaseline(findings, entries, ruleIds) {
  const relevant = entries.filter((e) => ruleIds.includes(e.rule));
  const remaining = countBy(relevant);
  const newFindings = [];
  let baselined = 0;
  for (const f of findings) {
    const key = fingerprint(f);
    const left = remaining.get(key) ?? 0;
    if (left > 0) {
      remaining.set(key, left - 1);
      baselined++;
    } else {
      newFindings.push(f);
    }
  }
  const stale = [];
  for (const e of relevant) {
    const key = fingerprint(e);
    const left = remaining.get(key) ?? 0;
    if (left > 0) {
      remaining.set(key, left - 1);
      stale.push(e);
    }
  }
  return { newFindings, baselined, stale };
}

function compareEntries(a, b) {
  const ka = fingerprint(a);
  const kb = fingerprint(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Produces the serialized baseline after a run: entries for rules that ran are replaced by the
 * current findings; entries for other rules are kept untouched.
 * @param {import('./findings.js').Finding[]} findings
 * @param {ReturnType<typeof readBaseline>} previous
 * @param {string[]} ruleIds
 * @returns {string} JSON text ending in a newline
 */
export function serializeBaseline(findings, previous, ruleIds) {
  const kept = previous.filter((e) => !ruleIds.includes(e.rule));
  const entries = [...kept, ...findings.map(baselineEntry)].sort(compareEntries);
  return `${JSON.stringify({ version: BASELINE_VERSION, entries }, null, 2)}\n`;
}
