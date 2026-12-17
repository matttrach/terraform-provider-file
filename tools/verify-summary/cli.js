#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMainModule } from '../../.gemini/tools/productmap/cli.js';
import { runCommand } from '../review/lib/exec.js';
import { readJsonIfPresent, renderSummary } from './lib/summary.js';

export const USAGE = `Usage: node tools/verify-summary/cli.js [options]

Prints a Markdown summary of the deterministic verification results for human reviewers: the
rulecheck report, the growth of the rule baseline against a base ref, product map coverage with
every known defect, and the Copilot audit status. It reports; it does not gate (the checks
themselves do). Exits 0, or 2 on a usage or input error. When the product map or the Copilot
statistics cannot be read, the summary is still printed with the reason and the exit code is 2.

Options:
  --root <dir>       Repository root (default: current directory)
  --report <file>    rulecheck JSON report (default: rulecheck-report.json, from \`make rulecheck\`)
  --baseline <file>  rulecheck baseline (default: rulecheck.baseline.json)
  --base <ref>       Git ref to compare the baseline with, e.g. origin/main (default: no comparison)
  --map <file>       Product map (default: product-map/map.json)
  --stats <file>     Copilot audit statistics (default: audit/copilot-stats.json)
  --out <file>       Also append the summary to this file, e.g. "$GITHUB_STEP_SUMMARY"
  -h, --help         Show this help
`;

/**
 * @param {string[]} argv
 * @param {{ stdout: { write(s: string): void }, stderr: { write(s: string): void }, cwd: string }} io
 * @param {{ run?: typeof runCommand }} [deps]
 * @returns {Promise<number>} Exit code
 */
export async function main(argv, io, deps = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        root: { type: 'string' },
        report: { type: 'string' },
        baseline: { type: 'string' },
        base: { type: 'string' },
        map: { type: 'string' },
        stats: { type: 'string' },
        out: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    io.stderr.write(`verify-summary: ${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    io.stdout.write(USAGE);
    return 0;
  }

  const root = path.resolve(io.cwd, values.root ?? '.');
  const baselineRel = values.baseline ?? 'rulecheck.baseline.json';
  const problems = [];
  let summary;
  try {
    const baseBaseline = values.base ? await readBaseBaseline(root, values.base, baselineRel, deps.run) : null;
    summary = renderSummary({
      root,
      report: readJsonIfPresent(path.resolve(root, values.report ?? 'rulecheck-report.json')),
      baseline: readJsonIfPresent(path.resolve(root, baselineRel)),
      baseBaseline,
      baseRef: values.base,
      mapRel: values.map ?? 'product-map/map.json',
      statsRel: values.stats ?? 'audit/copilot-stats.json',
      problems,
    });
  } catch (err) {
    io.stderr.write(`verify-summary: ${err.message}\n`);
    return 2;
  }
  io.stdout.write(summary);
  if (values.out) {
    try {
      fs.appendFileSync(path.resolve(io.cwd, values.out), summary);
    } catch (err) {
      // An --out that can't be written (a missing directory, no permission) is an input error, not a crash.
      io.stderr.write(`verify-summary: cannot append the summary to ${values.out}: ${err.message}\n`);
      return 2;
    }
  }
  // The summary is still printed, so the readable sections reach the reviewer, but an
  // unreadable input makes it incomplete and must not look like success.
  for (const problem of problems) {
    io.stderr.write(`verify-summary: incomplete summary: ${problem}\n`);
  }
  return problems.length > 0 ? 2 : 0;
}

/**
 * Reads the baseline as committed on a base ref. Returns null when the ref or file is missing, so
 * the summary can still be produced; throws when the file is not valid JSON.
 * @param {string} root
 * @param {string} ref
 * @param {string} rel
 * @param {typeof runCommand} [run]
 * @returns {Promise<any>}
 */
export async function readBaseBaseline(root, ref, rel, run = runCommand) {
  const result = await run('git', ['show', `${ref}:${rel}`], { cwd: root });
  if (result.code !== 0) {
    return null;
  }
  try {
    return JSON.parse(result.stdout);
  } catch (err) {
    throw new Error(`the baseline ${rel} on ${ref} is not valid JSON: ${err.message}`, { cause: err });
  }
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
  });
}
