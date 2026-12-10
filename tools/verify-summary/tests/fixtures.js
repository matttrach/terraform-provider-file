import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Shared fixtures for the verify-summary tests: a tiny repository with a rulecheck report and
 * baseline, a product map with known defects, and Copilot audit statistics.
 */

const tempDirs = [];

/**
 * Creates a temporary directory holding the given files.
 * @param {Record<string, string>} files - Relative path to contents
 * @returns {string}
 */
export function tempDir(files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-summary-')));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

/** Removes every directory created by `tempDir`. */
export function removeTempDirs() {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const REPORT = Object.freeze({
  status: 'pass',
  summary: { rules: 2, errors: 0, findings: 3, baselined: 3, new: 0, stale: 0 },
  rules: [
    { id: 'alpha', status: 'violations', findings: 3, new: 0 },
    { id: 'beta', status: 'clean', findings: 0, new: 0 },
  ],
  newFindings: [],
  staleBaseline: [],
});

/**
 * A baseline with the given number of entries per rule.
 * @param {Record<string, number>} counts
 */
export function baseline(counts) {
  const entries = Object.entries(counts).flatMap(([rule, n]) =>
    Array.from({ length: n }, (_, i) => ({ rule, file: 'a.js', symbol: `s${i}`, detail: '' })),
  );
  return { version: 1, entries };
}

const MAP = {
  provider: { source: 'acme/demo' },
  surface: 'surface.json',
  tests: { include: ['test/**/*_test.go'] },
  dataSources: { demo_thing: { description: 'Reads a demo thing.', attributes: { name: 'input' } } },
  workflows: { basic: { description: 'Read a thing.', tier: 'medium', uses: ['data.demo_thing'] } },
};

const SURFACE = {
  provider: 'registry.terraform.io/acme/demo',
  resources: {},
  dataSources: { demo_thing: { attributes: { name: ['required'] } } },
  ephemeralResources: {},
  listResources: {},
  actions: {},
  functions: {},
};

const STATS = {
  policy: { window: 5, baseline: 20, minBaseline: 5, factor: 2, minMean: 1 },
  entries: [],
  remediations: [],
};

/**
 * Files for a repository whose product map has known defects on a data source and a workflow.
 * @param {{ defects?: boolean }} [options]
 * @returns {Record<string, string>}
 */
export function repoFiles({ defects = true } = {}) {
  const marker = defects ? ' known-defect' : '';
  return {
    'rulecheck-report.json': JSON.stringify(REPORT),
    'rulecheck.baseline.json': JSON.stringify(baseline({ alpha: 3 })),
    'product-map/map.json': JSON.stringify(MAP),
    'product-map/surface.json': JSON.stringify(SURFACE),
    'test/demo_test.go': [
      '//go:build medium',
      '',
      'package demo',
      '',
      `// product-map: data.demo_thing read${marker}`,
      `// product-map: workflow.basic${marker}`,
      '',
    ].join('\n'),
    'audit/copilot-stats.json': JSON.stringify(STATS),
  };
}
