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

/** Environment variable that names extra variables (comma or space separated) to pass to the agent. */
export const AGENT_ENV_VAR = 'REVIEW_AGENT_ENV';

/** Variables the agent process needs to run: the system, locale, terminal, proxy and CA settings. */
const RUNTIME_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'TERM',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
]);

/**
 * Variables the common agent CLIs read to reach their model. `GOOGLE_APPLICATION_CREDENTIALS` and
 * `CLOUDSDK_CONFIG` are left out: they point at cloud credential files, which may grant far more
 * than model access. A caller whose agent needs them lists them in `REVIEW_AGENT_ENV`.
 */
const MODEL_NAMES = new Set(['GOOGLE_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'OPENAI_API_KEY']);

/** Name prefixes kept for the locale, the XDG directories and the agent CLIs' own settings. */
const KEPT_PREFIXES = ['LC_', 'XDG_', 'ANTHROPIC_', 'CLAUDE_CODE_', 'GEMINI_', 'GOOGLE_GENAI_', 'COPILOT_'];

/**
 * Returns the part of env the agent may see. The reviewer reads a diff that anyone can write, so a
 * prompt injection in it must not reach the caller's other credentials (cloud, Terraform, GitHub
 * or signing keys): only the runtime and model variables above pass, plus the exact names listed in
 * `REVIEW_AGENT_ENV`. Names are compared in upper case, so lower-case proxy variables and Windows'
 * `Path` pass too.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function agentEnv(env) {
  const extra = new Set(
    (env[AGENT_ENV_VAR] ?? '')
      .split(/[\s,]+/)
      .filter((name) => name !== '')
      .map((name) => name.toUpperCase()),
  );
  const kept = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (
      RUNTIME_NAMES.has(upper) ||
      MODEL_NAMES.has(upper) ||
      extra.has(upper) ||
      KEPT_PREFIXES.some((prefix) => upper.startsWith(prefix))
    ) {
      kept[name] = value;
    }
  }
  return kept;
}

/**
 * Runs the reviewer as a fresh process in the repository root. It shares nothing with the calling
 * session except the repository itself: the prompt is its whole briefing. The process gets only
 * the variables `agentEnv` keeps.
 * @param {object} options
 * @param {string} options.command - Agent command line, e.g. `claude -p`
 * @param {string} options.prompt
 * @param {string} options.root
 * @param {NodeJS.ProcessEnv} options.env - The caller's environment, filtered by `agentEnv`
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
      { cwd: root, env: agentEnv(env), input: usesFile ? undefined : prompt, onStdout },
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
