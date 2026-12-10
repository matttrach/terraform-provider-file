import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { outputTail, runCommand } from './exec.js';
import { makeFinding } from './findings.js';

/** The `tools/` Go module that contains the engine source. */
export const TOOLS_MODULE_DIR = fileURLToPath(new URL('../../', import.meta.url));

let buildPromise = null;

/**
 * Compiles the Go engine from a module directory into `bin`.
 * @param {string} moduleDir - Go module containing `./rulecheck/goengine`
 * @param {string} bin - Output binary path
 * @returns {Promise<string>} `bin`
 */
export async function compileGoEngine(moduleDir, bin) {
  const result = await runCommand('go', ['build', '-o', bin, './rulecheck/goengine'], { cwd: moduleDir });
  if (result.code !== 0) {
    throw new Error(`building the Go engine failed:\n${outputTail(result)}`);
  }
  return bin;
}

/**
 * Compiles the Go engine once per process and returns the binary path.
 * @returns {Promise<string>}
 */
export function buildGoEngine() {
  if (!buildPromise) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rulecheck-goengine-'));
    process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    buildPromise = compileGoEngine(TOOLS_MODULE_DIR, path.join(dir, 'goengine'));
  }
  return buildPromise;
}

/**
 * Runs one Go engine command with a JSON request and returns its findings.
 * @param {'remote-call-retry'|'coverage'|'test-size'} command
 * @param {object} request
 * @returns {Promise<import('./findings.js').Finding[]>}
 */
export async function runGoEngine(command, request) {
  const bin = await buildGoEngine();
  const result = await runCommand(bin, [command], { input: JSON.stringify(request) });
  if (result.code !== 0) {
    throw new Error(`Go engine "${command}" failed:\n${outputTail(result)}`);
  }
  return JSON.parse(result.stdout).findings.map(makeFinding);
}
