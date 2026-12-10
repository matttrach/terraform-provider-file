#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compareToBaseline, readBaseline, serializeBaseline } from './lib/baseline.js';
import { loadConfig } from './lib/config.js';
import { buildReport, formatReport } from './lib/report.js';
import { runRules } from './lib/runner.js';
import { RULES, selectRules } from './rules/index.js';

export const USAGE = `Usage: node tools/rulecheck/cli.js [options]

Statically checks the repository against the registered rules and compares the findings with the
committed baseline. Exits 0 on pass, 1 on fail (new findings, stale baseline entries, or a rule
error), and 2 on usage or configuration errors.

Options:
  --root <dir>         Directory to scan (default: current directory)
  --config <file>      Configuration file (default: <root>/rulecheck.config.json)
  --baseline <file>    Baseline file (default: <root>/rulecheck.baseline.json)
  --rules <a,b>        Only run these rule IDs (default: all)
  --update-baseline    Rewrite the baseline from the current findings instead of comparing
  --report <file>      Also write the JSON report to this file
  --list               List the registered rules and exit
  -h, --help           Show this help
`;

/**
 * Command-line entry point.
 * @param {string[]} argv - Arguments after the script name
 * @param {{ stdout: { write: (s: string) => void }, stderr: { write: (s: string) => void }, cwd: string }} io
 * @returns {Promise<number>} Process exit code
 */
export async function main(argv, io) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        root: { type: 'string' },
        config: { type: 'string' },
        baseline: { type: 'string' },
        rules: { type: 'string' },
        'update-baseline': { type: 'boolean' },
        report: { type: 'string' },
        list: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    io.stderr.write(`rulecheck: ${err.message}\n\n${USAGE}`);
    return 2;
  }

  if (values.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  if (values.list) {
    for (const rule of RULES) {
      io.stdout.write(`${rule.id} [${rule.languages.join(', ')}]\n    ${rule.description}\n`);
    }
    return 0;
  }

  const root = path.resolve(io.cwd, values.root ?? '.');
  const baselineFile = path.resolve(io.cwd, values.baseline ?? path.join(root, 'rulecheck.baseline.json'));
  let config;
  let ruleIds;
  let previous;
  try {
    config = loadConfig(root, values.config === undefined ? undefined : path.resolve(io.cwd, values.config));
    const requested = values.rules
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    ruleIds = selectRules(requested).map((r) => r.id);
    previous = readBaseline(baselineFile);
  } catch (err) {
    io.stderr.write(`rulecheck: ${err.message}\n`);
    return 2;
  }

  let results;
  try {
    results = await runRules({ root, config, ruleIds });
  } catch (err) {
    io.stderr.write(`rulecheck: ${err.message}\n`);
    return 2;
  }
  const findings = results.flatMap((r) => r.findings);

  if (values['update-baseline']) {
    const errored = results.filter((r) => r.status === 'error');
    if (errored.length > 0) {
      for (const r of errored) {
        io.stderr.write(`rulecheck: rule ${r.id} failed: ${r.error}\n`);
      }
      io.stderr.write('rulecheck: refusing to update the baseline while a rule is failing\n');
      return 1;
    }
    fs.writeFileSync(baselineFile, serializeBaseline(findings, previous, ruleIds));
    io.stdout.write(
      `rulecheck: wrote ${findings.length} finding(s) for ${ruleIds.length} rule(s) to ${baselineFile}\n`,
    );
    return 0;
  }

  const report = buildReport(results, compareToBaseline(findings, previous, ruleIds));
  if (values.report) {
    fs.writeFileSync(path.resolve(io.cwd, values.report), `${JSON.stringify(report, null, 2)}\n`);
  }
  io.stdout.write(formatReport(report));
  return report.status === 'pass' ? 0 : 1;
}

/**
 * Reports whether this module is the process entry point (symlink-safe).
 * @param {string} moduleUrl
 * @param {string | undefined} entry - `process.argv[1]`
 * @returns {boolean}
 */
export function isMainModule(moduleUrl, entry) {
  if (!entry || !fs.existsSync(entry)) {
    return false;
  }
  return fs.realpathSync(fileURLToPath(moduleUrl)) === fs.realpathSync(entry);
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2), {
    stdout: process.stdout,
    stderr: process.stderr,
    cwd: process.cwd(),
  });
}
