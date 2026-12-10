#!/usr/bin/env node
/**
 * Pre-tool hook entry point shared by every agent.
 *
 *   node tools/agent-guard/hook.js <gemini|claude|agy>
 *
 * Reads the agent's hook payload from stdin, evaluates it with the shared
 * policy engine, and writes the agent-specific decision to stdout. Always
 * exits 0 for a known agent so the decision travels in stdout JSON.
 */

import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { ADAPTERS } from './adapters.js';
import { evaluate } from './engine.js';

export const USAGE = `Usage: hook.js <${Object.keys(ADAPTERS).join('|')}>

Reads a pre-tool hook payload on stdin and prints the agent-specific
allow/deny decision on stdout.`;

const PARSE_FAILURE = Object.freeze({
  decision: 'deny',
  rule: 'invalid-payload',
  reason: 'Blocked by repository agent policy: the hook payload could not be parsed.',
});

/**
 * Evaluates one raw stdin payload for an agent. Returns the text to print
 * (empty for "no output") and the exit code.
 */
export function runHook(agent, rawInput) {
  const adapter = ADAPTERS[agent];
  if (!adapter) {
    return { stdout: '', stderr: `${USAGE}\n`, exitCode: 2 };
  }
  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch (err) {
    const response = adapter.toResponse({ ...PARSE_FAILURE, reason: `${PARSE_FAILURE.reason} (${err.message})` });
    return { stdout: `${JSON.stringify(response)}\n`, stderr: '', exitCode: 0 };
  }
  const response = adapter.toResponse(evaluate(adapter.toRequest(payload)));
  return { stdout: response ? `${JSON.stringify(response)}\n` : '', stderr: '', exitCode: 0 };
}

async function readStdin(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export async function main(argv, io) {
  const agent = argv[0];
  if (agent === '-h' || agent === '--help') {
    io.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    const result = runHook(agent, ADAPTERS[agent] ? await readStdin(io.stdin) : '');
    io.stdout.write(result.stdout);
    io.stderr.write(result.stderr);
    return result.exitCode;
  } catch (err) {
    return failOpen(agent, err, io);
  }
}

/**
 * Returns true when this module is the process entry point. Compares real
 * paths so the guard also holds when invoked through a symlink.
 */
export function isMainModule(argv1, moduleUrl) {
  if (!argv1 || !fs.existsSync(argv1)) {
    return false;
  }
  return fs.realpathSync(path.resolve(argv1)) === fs.realpathSync(fileURLToPath(moduleUrl));
}

/**
 * Fails open on an unexpected crash so a hook bug cannot lock the workflow;
 * the error is reported on stderr for the operator. Returns the exit code.
 */
export function failOpen(agent, err, io) {
  io.stderr.write(`agent-guard: internal error: ${err?.stack ?? err}\n`);
  const response = ADAPTERS[agent]?.toResponse({ decision: 'allow' });
  if (response) {
    io.stdout.write(`${JSON.stringify(response)}\n`);
  }
  return 0;
}

if (isMainModule(process.argv[1], import.meta.url)) {
  main(process.argv.slice(2), process).then((code) => {
    process.exitCode = code;
  });
}
