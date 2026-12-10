#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fetchReviewThreads } from './lib/github.js';
import { renderReport, statusLine } from './lib/report.js';
import { emptyStats, evaluateSpike, serializeStats, upsertEntry, validateStats } from './lib/stats.js';
import { tallyThreads } from './lib/tally.js';

export const DEFAULT_STATS = 'audit/copilot-stats.json';
export const REPORT_NAME = 'COPILOT_AUDIT.md';

export const USAGE = `Usage: node tools/copilot-audit/cli.js <command> [options]

Measures Copilot as an independent auditor. Every Copilot review thread on a pull request gets a
verdict reply (a line \`audit: accepted\`, \`audit: rejected\` or \`audit: duplicate\`). Accepted findings
are escapes: defects that local verification and review missed. A spike in escapes fails the check
until a remediation project is recorded. Exits 0 on success, 1 on findings, 2 on usage or other errors.

Commands:
  tally --pr <n>      Print the verdict tally of a pull request's Copilot threads (needs gh)
  record --pr <n>     Tally a pull request and upsert it into the stats file and report. Fails while
                      any Copilot thread has no verdict
  report              Regenerate the report from the stats file
  check               Validate the stats file, verify that the report is current, and fail on an
                      unremediated spike

Options:
  --repo <owner/name> tally, record: repository (default: the repository gh resolves from --root)
  --date <YYYY-MM-DD> record: date to record (default: today, UTC)
  --stats <file>      Stats file, relative to the root (default: ${DEFAULT_STATS}). The report is
                      ${REPORT_NAME} next to it
  --root <dir>        Repository root (default: current directory)
  -h, --help          Show this help
`;

/**
 * Command-line entry point.
 * @param {string[]} argv - Arguments after the script name
 * @param {{ stdout: { write: (s: string) => void }, stderr: { write: (s: string) => void }, cwd: string }} io
 * @param {{ run?: Function, retry?: object, now?: () => Date }} [deps] - Injected by tests
 * @returns {Promise<number>} Process exit code
 */
export async function main(argv, io, deps = {}) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        pr: { type: 'string' },
        repo: { type: 'string' },
        date: { type: 'string' },
        stats: { type: 'string' },
        root: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    return usageError(io, err.message);
  }
  if (values.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  const command = positionals[0];
  if (positionals.length !== 1 || !['tally', 'record', 'report', 'check'].includes(command)) {
    return usageError(io, 'expected one command (tally, record, report or check)');
  }
  const needsPr = command === 'tally' || command === 'record';
  const pr = Number(values.pr);
  if (needsPr && !(Number.isInteger(pr) && pr > 0)) {
    return usageError(io, `${command} needs --pr <positive integer>`);
  }
  if (values.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(values.repo)) {
    return usageError(io, '--repo must look like owner/name');
  }
  if (values.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(values.date)) {
    return usageError(io, '--date must be YYYY-MM-DD');
  }

  const root = path.resolve(io.cwd, values.root ?? '.');
  const statsPath = path.resolve(root, values.stats ?? DEFAULT_STATS);
  const files = { root, statsPath, reportPath: path.join(path.dirname(statsPath), REPORT_NAME) };
  try {
    if (needsPr) {
      const threads = await fetchReviewThreads({ pr, repo: values.repo, root, run: deps.run, retry: deps.retry });
      const tally = tallyThreads(threads);
      io.stdout.write(formatTally(pr, tally));
      if (command === 'tally') {
        return 0;
      }
      if (tally.unmarked.length > 0) {
        io.stdout.write('copilot-audit: give every Copilot thread a verdict reply before recording\n');
        return 1;
      }
      const recorded = values.date ?? (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
      const { findings, accepted, rejected, duplicate } = tally;
      const entry = { pr, recorded, findings, accepted, rejected, duplicate };
      const stats = upsertEntry(loadStats(statsPath, { allowMissing: true }), entry);
      validateStats(stats);
      fs.mkdirSync(path.dirname(statsPath), { recursive: true });
      fs.writeFileSync(statsPath, serializeStats(stats));
      fs.writeFileSync(files.reportPath, report(stats, files));
      io.stdout.write(`copilot-audit: recorded PR #${pr} in ${rel(root, statsPath)}\n`);
      io.stdout.write(`${statusLine(evaluateSpike(stats), stats.policy)}\n`);
      return 0;
    }
    const stats = loadStats(statsPath, { allowMissing: false });
    if (command === 'report') {
      fs.writeFileSync(files.reportPath, report(stats, files));
      io.stdout.write(`copilot-audit: wrote ${rel(root, files.reportPath)}\n`);
      return 0;
    }
    return check(stats, files, io);
  } catch (err) {
    io.stderr.write(`copilot-audit: ${err.message}\n`);
    return 2;
  }
}

function check(stats, files, io) {
  const evaluation = evaluateSpike(stats);
  io.stdout.write(`${statusLine(evaluation, stats.policy)}\n`);
  const stale = !fs.existsSync(files.reportPath) || fs.readFileSync(files.reportPath, 'utf8') !== report(stats, files);
  if (stale) {
    io.stdout.write(
      `copilot-audit: ${rel(files.root, files.reportPath)} is stale; run \`make copilot-audit-report\`\n`,
    );
  }
  const pass = !stale && evaluation.status !== 'spike';
  io.stdout.write(`RESULT: ${pass ? 'PASS' : 'FAIL'}\n`);
  return pass ? 0 : 1;
}

function report(stats, { root, statsPath, reportPath }) {
  const from = path.dirname(reportPath);
  return renderReport({
    stats,
    statsLink: toPosix(path.relative(from, statsPath)),
    readmeLink: toPosix(path.relative(from, path.join(root, 'tools/copilot-audit/README.md'))),
  });
}

/**
 * Formats a tally for the terminal.
 * @param {number} pr
 * @param {ReturnType<typeof tallyThreads>} tally
 * @returns {string}
 */
export function formatTally(pr, tally) {
  const lines = [
    `PR #${pr}: ${tally.findings} Copilot finding(s): ${tally.accepted} accepted, ${tally.rejected} rejected, ${tally.duplicate} duplicate, ${tally.unmarked.length} without a verdict`,
    ...tally.unmarked.map(
      (u) => `  - no verdict: ${u.path}${u.line === null ? '' : `:${u.line}`} ${u.url} "${u.excerpt}"`,
    ),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Reads and validates the stats file.
 * @param {string} file
 * @param {{ allowMissing: boolean }} options - Whether a missing file means empty stats
 */
export function loadStats(file, { allowMissing }) {
  if (allowMissing && !fs.existsSync(file)) {
    return emptyStats();
  }
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the stats file ${file}: ${err.message}`, { cause: err });
  }
  let stats;
  try {
    stats = JSON.parse(text);
  } catch (err) {
    throw new Error(`the stats file ${file} is not valid JSON: ${err.message}`, { cause: err });
  }
  validateStats(stats);
  return stats;
}

function usageError(io, message) {
  io.stderr.write(`copilot-audit: ${message}\n\n${USAGE}`);
  return 2;
}

function rel(root, file) {
  return toPosix(path.relative(root, file));
}

function toPosix(p) {
  return p.split(path.sep).join('/');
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
