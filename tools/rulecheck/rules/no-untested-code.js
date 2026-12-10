import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deepMerge } from '../lib/config.js';
import { outputTail, runCommand } from '../lib/exec.js';
import { makeFinding } from '../lib/findings.js';
import { isFunction } from '../lib/js-ast.js';
import { countAt, readV8Coverage } from '../lib/v8-coverage.js';

export const id = 'no-untested-code';

export const description =
  'Every function must be invoked and every statement executed by at least one test (measured from real coverage data).';

export const languages = ['js', 'go'];

/** Default options. Repositories override them under `rules["no-untested-code"]` in the config. */
export const DEFAULT_OPTIONS = Object.freeze({
  js: {
    // Arguments passed to `node --test` (globs are expanded by Node).
    testFiles: ['**/*.test.js'],
  },
  go: {
    packages: ['./...'],
    // Build tags passed to `go test -tags=...`, e.g. ["medium"] so tier-tagged tests count.
    tags: [],
  },
});

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function childEnv(extra) {
  const env = { ...process.env, ...extra };
  // When rulecheck itself runs under `node --test`, this variable would make the nested test
  // runner report to a parent that does not exist.
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function linesText(lines) {
  return [...new Set(lines)].sort((a, b) => a - b).join(', ');
}

/**
 * Maps per-process V8 ranges onto one file's units and returns a finding per unit with
 * uninvoked functions or unexecuted statements.
 * @param {string} file
 * @param {ReturnType<import('../lib/js-ast.js').analyzeJs>} analysis
 * @param {import('../lib/v8-coverage.js').Range[][]} rangeSets
 * @returns {import('../lib/findings.js').Finding[]}
 */
export function evaluateJsFile(file, analysis, rangeSets) {
  const functions = analysis.nodes.filter(isFunction);
  const invoked = new Set();
  const executed = new Set();
  for (const ranges of rangeSets) {
    for (const fn of functions) {
      if (!invoked.has(fn) && countAt(ranges, fn.body.start) > 0) {
        invoked.add(fn);
      }
    }
    for (const stmt of analysis.statements) {
      if (!executed.has(stmt) && countAt(ranges, stmt.start) > 0) {
        executed.add(stmt);
      }
    }
  }

  const perUnit = new Map();
  const entry = (unit) => {
    if (!perUnit.has(unit)) {
      perUnit.set(unit, { selfUninvoked: false, callbacks: [], statements: [] });
    }
    return perUnit.get(unit);
  };
  for (const fn of functions) {
    if (invoked.has(fn)) {
      continue;
    }
    const unit = analysis.unitOf(fn);
    if (unit.node === fn) {
      entry(unit).selfUninvoked = true;
    } else {
      entry(unit).callbacks.push(fn.loc.start.line);
    }
  }
  for (const stmt of analysis.statements) {
    if (!executed.has(stmt)) {
      entry(analysis.unitOf(stmt)).statements.push(stmt.loc.start.line);
    }
  }

  const findings = [];
  for (const [unit, miss] of perUnit) {
    let message;
    if (rangeSets.length === 0) {
      message = 'file is never loaded by any test';
    } else if (miss.selfUninvoked) {
      message = 'function is never invoked by any test';
    } else {
      const parts = [];
      if (miss.statements.length > 0) {
        parts.push(`${miss.statements.length} statement(s) never executed (line(s) ${linesText(miss.statements)})`);
      }
      if (miss.callbacks.length > 0) {
        parts.push(`${miss.callbacks.length} inline function(s) never invoked (line(s) ${linesText(miss.callbacks)})`);
      }
      message = `${parts.join('; ')} by any test`;
    }
    findings.push(makeFinding({ rule: id, file, line: unit.line, col: unit.col, symbol: unit.symbol, message }));
  }
  return findings;
}

async function checkJs(ctx, options) {
  const files = ctx.files('js');
  if (files.length === 0) {
    return [];
  }
  return withTempDir('rulecheck-v8-', async (covDir) => {
    const result = await runCommand(process.execPath, ['--test', ...options.testFiles], {
      cwd: ctx.root,
      env: childEnv({ NODE_V8_COVERAGE: covDir }),
    });
    if (result.code !== 0) {
      throw new Error(
        `JS tests failed (exit ${result.code}); coverage from a failing suite is not trustworthy:\n${outputTail(result)}`,
      );
    }
    const coverage = readV8Coverage(covDir, ctx.root);
    return files.flatMap((file) => evaluateJsFile(file, ctx.analyzeJs(file), coverage.get(file) ?? []));
  });
}

async function checkGo(ctx, options) {
  const files = ctx.files('go');
  if (files.length === 0) {
    return [];
  }
  if (!fs.existsSync(path.join(ctx.root, 'go.mod'))) {
    throw new Error('Go files are in scope but there is no go.mod at the scan root');
  }
  return withTempDir('rulecheck-gocov-', async (dir) => {
    const profile = path.join(dir, 'cover.out');
    const result = await runCommand(
      'go',
      [
        'test',
        ...options.packages,
        '-count=1',
        ...(options.tags.length > 0 ? [`-tags=${options.tags.join(',')}`] : []),
        '-covermode=set',
        `-coverpkg=${options.packages.join(',')}`,
        `-coverprofile=${profile}`,
      ],
      { cwd: ctx.root, env: childEnv({ GOWORK: 'off' }) },
    );
    if (result.code !== 0) {
      throw new Error(
        `Go tests failed (exit ${result.code}); coverage from a failing suite is not trustworthy:\n${outputTail(result)}`,
      );
    }
    return ctx.runGoEngine('coverage', { dir: ctx.root, files, rule: id, profile });
  });
}

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  return [...(await checkJs(ctx, options.js)), ...(await checkGo(ctx, options.go))];
}
