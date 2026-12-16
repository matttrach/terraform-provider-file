import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from './exec.js';

/** An agent-command argument containing this placeholder receives the prompt file's path instead of stdin. */
export const PROMPT_FILE = '{prompt_file}';

/**
 * Splits a command line into arguments. Supports single and double quotes (no escapes, no
 * expansion); the command never runs through a shell.
 * @param {string} text
 * @returns {string[]}
 */
export function splitCommand(text) {
  const args = [];
  let current = '';
  let inArg = false;
  let quote = null;
  for (const ch of text) {
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inArg = true;
    } else if (/\s/.test(ch)) {
      if (inArg) {
        args.push(current);
        current = '';
        inArg = false;
      }
    } else {
      current += ch;
      inArg = true;
    }
  }
  if (quote !== null) {
    throw new Error(`unterminated ${quote} quote in the agent command`);
  }
  if (inArg) {
    args.push(current);
  }
  return args;
}

/**
 * Runs the reviewer as a fresh process in the repository root. It shares nothing with the calling
 * session except the repository itself: the prompt is its whole briefing.
 * @param {object} options
 * @param {string} options.command - Agent command line, e.g. `claude -p`
 * @param {string} options.prompt
 * @param {string} options.root
 * @param {NodeJS.ProcessEnv} options.env
 * @param {(text: string) => void} [options.onStdout]
 * @param {typeof runCommand} [options.run] - Command runner (injected by tests)
 * @param {string} [options.tmpRoot] - Parent of the prompt file's throwaway directory
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export async function runAgent({ command, prompt, root, env, onStdout, run = runCommand, tmpRoot = os.tmpdir() }) {
  const argv = splitCommand(command);
  if (argv.length === 0) {
    throw new Error('the agent command is empty');
  }
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'review-'));
  try {
    const promptFile = path.join(dir, 'prompt.md');
    fs.writeFileSync(promptFile, prompt);
    const args = argv.slice(1);
    const usesFile = args.some((arg) => arg.includes(PROMPT_FILE));
    return await run(
      argv[0],
      args.map((arg) => arg.replaceAll(PROMPT_FILE, promptFile)),
      { cwd: root, env, input: usesFile ? undefined : prompt, onStdout },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Reads the verdict from the reviewer's report. The prompt asks for `VERDICT: PASS|FAIL` as the
 * last line, so only the last non-empty line counts: a verdict line quoted earlier in the report
 * (for example in a code block) must not decide the result.
 * @param {string} report
 * @returns {'PASS' | 'FAIL' | null}
 */
export function parseVerdict(report) {
  const lines = report.trimEnd().split('\n');
  const match = /^\s*VERDICT:\s*(PASS|FAIL)\s*$/.exec(lines[lines.length - 1]);
  return match === null ? null : /** @type {'PASS' | 'FAIL'} */ (match[1]);
}
