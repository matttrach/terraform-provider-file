#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseVerdict, runAgent } from './lib/agent.js';
import { collectChanges, listTrackedFiles } from './lib/git.js';
import { DEFAULT_MAX_DIFF_BYTES, buildPrompt } from './lib/prompt.js';

export const DEFAULT_CONFIG = 'audit/review.json';
export const DEFAULT_BASE = 'origin/main';

export const USAGE = `Usage: node tools/review/cli.js <prompt|run> (--changes | --codebase) [options]

Contextless review: a fresh agent process reviews the repository with only the review method, a
fixed rubric and the scope as its briefing. It gets no plan, task description or author conversation.

Commands:
  prompt                 Print the review prompt
  run                    Send the prompt to a fresh agent process and gate on its verdict. Exits 0 on
                         VERDICT: PASS, 1 on VERDICT: FAIL, and 2 if the agent fails or its last line
                         is not a verdict

Scope (choose one):
  --changes              The diff from the merge base with --base to the working tree, plus untracked
                         files. Exits 0 without running the agent when there is nothing to review
  --codebase             The whole repository (a periodic audit)

Options:
  --base <ref>           Base for --changes (default: the config's base, else ${DEFAULT_BASE})
  --config <file>        Review config, relative to the root (default: ${DEFAULT_CONFIG})
  --agent <command>      run: agent command line (default: $REVIEW_AGENT_CMD). It runs without a shell
                         in the root and gets the prompt on stdin, or as a file path in any argument
                         that contains {prompt_file}. It gets only the runtime and model variables
                         (see the README), plus the names listed in $REVIEW_AGENT_ENV
  --out <file>           run: also write the agent's report to this file
  --max-diff-bytes <n>   Longest diff inlined in the prompt (default: ${DEFAULT_MAX_DIFF_BYTES})
  --root <dir>           Repository root (default: current directory)
  -h, --help             Show this help
`;

/**
 * Command-line entry point.
 * @param {string[]} argv - Arguments after the script name
 * @param {{ stdout: { write: (s: string) => void }, stderr: { write: (s: string) => void }, cwd: string, env: NodeJS.ProcessEnv }} io
 * @param {{ run?: import('./lib/exec.js').runCommand }} [deps] - Injected by tests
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
        changes: { type: 'boolean' },
        codebase: { type: 'boolean' },
        base: { type: 'string' },
        config: { type: 'string' },
        agent: { type: 'string' },
        out: { type: 'string' },
        'max-diff-bytes': { type: 'string' },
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
  if (positionals.length !== 1 || !['prompt', 'run'].includes(command)) {
    return usageError(io, 'expected one command (prompt or run)');
  }
  if (Boolean(values.changes) === Boolean(values.codebase)) {
    return usageError(io, 'choose one scope: --changes or --codebase');
  }
  const maxDiffBytes = Number(values['max-diff-bytes'] ?? DEFAULT_MAX_DIFF_BYTES);
  if (!Number.isInteger(maxDiffBytes) || maxDiffBytes < 1) {
    return usageError(io, '--max-diff-bytes must be a positive integer');
  }
  const agent = values.agent ?? io.env.REVIEW_AGENT_CMD;
  if (command === 'run' && !agent) {
    return usageError(io, 'run needs an agent command: pass --agent or set REVIEW_AGENT_CMD');
  }

  try {
    const root = path.resolve(io.cwd, values.root ?? '.');
    const config = loadConfig(root, values.config ?? DEFAULT_CONFIG);
    const mode = values.changes ? 'changes' : 'codebase';
    if (config.missingMethod[mode] !== null) {
      io.stderr.write(
        `review: the ${mode} review method ${config.missingMethod[mode]} does not exist; using the built-in method\n`,
      );
    }
    const run = deps.run;
    // Context paths may be read for rules, but are never reviewed, so they stay out of the file lists.
    const unlisted = [...config.exclude, ...config.context];
    const shared = {
      rubric: config.rubric,
      method: config.method[mode],
      exclude: config.exclude,
      context: config.context,
    };
    let prompt;
    if (values.changes) {
      const changes = await collectChanges({
        root,
        base: values.base ?? config.base,
        exclude: config.exclude,
        context: config.context,
        run,
      });
      if (changes.diff === '' && changes.untracked.length === 0) {
        io.stdout.write(`review: nothing to review against ${changes.base}\n`);
        return 0;
      }
      prompt = buildPrompt({ mode, ...shared, changes, maxDiffBytes });
    } else {
      const files = await listTrackedFiles({ root, exclude: unlisted, run });
      prompt = buildPrompt({ mode, ...shared, files });
    }
    if (command === 'prompt') {
      io.stdout.write(prompt);
      return 0;
    }
    return await review({ agent, prompt, root, out: values.out, io, run });
  } catch (err) {
    io.stderr.write(`review: ${err.message}\n`);
    return 2;
  }
}

async function review({ agent, prompt, root, out, io, run }) {
  const result = await runAgent({
    command: agent,
    prompt,
    root,
    env: io.env,
    onStdout: (text) => io.stdout.write(text),
    run,
  });
  if (out !== undefined) {
    fs.writeFileSync(path.resolve(io.cwd, out), result.stdout);
  }
  if (result.code !== 0) {
    io.stderr.write(`review: the agent exited ${result.code}\n${result.stderr}`);
    return 2;
  }
  const verdict = parseVerdict(result.stdout);
  if (verdict === null) {
    io.stderr.write('review: the agent did not end with a VERDICT line\n');
    return 2;
  }
  io.stderr.write(`review: ${verdict}\n`);
  return verdict === 'PASS' ? 0 : 1;
}

function usageError(io, message) {
  io.stderr.write(`review: ${message}\n\n${USAGE}`);
  return 2;
}

/**
 * Loads the review config: `{ rubric, method?, base?, exclude?, context? }`, with `rubric` and the
 * `method` files relative to the config file. A method file that does not exist yet falls back to the
 * built-in method with a warning, so the config can name a prompt that is still being added. The
 * rubric and method files must be inside the root, symbolic links included.
 * @param {string} root
 * @param {string} configRel
 * @returns {{ rubric: string, method: { changes: string | null, codebase: string | null }, missingMethod: { changes: string | null, codebase: string | null }, base: string, exclude: string[], context: string[] }}
 */
export function loadConfig(root, configRel) {
  const file = path.resolve(root, configRel);
  const config = JSON.parse(readText(file, 'review config'));
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`the review config ${file} must be a JSON object`);
  }
  if (typeof config.rubric !== 'string' || config.rubric === '') {
    throw new Error(`the review config ${file} must name a rubric file`);
  }
  if (config.base !== undefined && typeof config.base !== 'string') {
    throw new Error(`base in the review config ${file} must be a string`);
  }
  const exclude = prefixList(config, 'exclude', file);
  const context = prefixList(config, 'context', file);
  const methodFiles = config.method ?? {};
  if (
    typeof methodFiles !== 'object' ||
    Array.isArray(methodFiles) ||
    !Object.entries(methodFiles).every(
      ([k, v]) => ['changes', 'codebase'].includes(k) && typeof v === 'string' && v !== '',
    )
  ) {
    throw new Error(`method in the review config ${file} must map changes and codebase to files`);
  }
  const missingMethod = { changes: null, codebase: null };
  const method = { changes: null, codebase: null };
  for (const [mode, rel] of Object.entries(methodFiles)) {
    const methodFile = insideRoot(root, path.resolve(path.dirname(file), rel), `${mode} review method`);
    if (fs.existsSync(methodFile)) {
      method[mode] = readText(methodFile, `${mode} review method`);
    } else {
      missingMethod[mode] = methodFile;
    }
  }
  const rubricFile = insideRoot(root, path.resolve(path.dirname(file), config.rubric), 'rubric');
  return {
    rubric: readText(rubricFile, 'rubric'),
    method,
    missingMethod,
    base: config.base ?? DEFAULT_BASE,
    exclude,
    context,
  };
}

function prefixList(config, field, file) {
  const list = config[field] ?? [];
  if (!Array.isArray(list) || !list.every((p) => typeof p === 'string' && p !== '')) {
    throw new Error(`${field} in the review config ${file} must be a list of path prefixes`);
  }
  return list;
}

/**
 * Returns file, or throws when its real path is outside the real path of root. The config is
 * repository data, so the files it names must not make the review read (and send to the agent)
 * files elsewhere. Symbolic links are followed, dangling ones included: a link whose target is
 * missing now could point outside the root by the time it is read. A path that does not exist is
 * checked through its nearest existing ancestor.
 * @param {string} root - Repository root
 * @param {string} file - Absolute path named by the config
 * @param {string} what - What the path names, for the error message
 * @returns {string}
 */
function insideRoot(root, file, what) {
  const fromRoot = path.relative(realPath(root), realPath(file));
  if (fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    throw new Error(`the ${what} ${file} is outside the repository root ${root}`);
  }
  return file;
}

/** Symbolic links followed through dangling links before giving up, as the kernel's limit does. */
const MAX_LINK_HOPS = 40;

/**
 * Returns the real path of p, resolving symbolic links in its nearest existing ancestor when p does
 * not exist. A dangling symbolic link on the way is replaced by its target, so the result is where
 * a read would land once the target exists. The filesystem root always exists, so the walk ends.
 * @param {string} p - An absolute path
 * @returns {string}
 */
export function realPath(p) {
  const rest = [];
  let current = p;
  let hops = 0;
  while (!fs.existsSync(current)) {
    if (isSymlink(current)) {
      hops += 1;
      if (hops > MAX_LINK_HOPS) {
        throw new Error(`cannot resolve ${p}: too many levels of symbolic links`);
      }
      current = path.resolve(path.dirname(current), fs.readlinkSync(current));
      continue;
    }
    rest.unshift(path.basename(current));
    current = path.dirname(current);
  }
  return path.join(fs.realpathSync(current), ...rest);
}

/**
 * Reports whether p itself is a symbolic link. A missing path, or one under a regular file
 * (ENOTDIR), is not. Any other error (such as a name too long) is thrown, so the check never
 * passes a path it could not inspect.
 * @param {string} p
 * @returns {boolean}
 */
function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return false;
    }
    throw new Error(`cannot inspect ${p}: ${err.message}`, { cause: err });
  }
}

function readText(file, what) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the ${what} ${file}: ${err.message}`, { cause: err });
  }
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
    env: process.env,
  });
}
