#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { fileExists, getRepoRoot, isMainModule, makeTargetExists, resolveNodeBin, runCommand } from './utils.js';

export const SUPPORTED_MODES = [
  'all',
  'terraform',
  'actionlint',
  'eslint',
  'shellcheck',
  'shfmt',
  'prettier',
  'markdownlint',
  'golangci-lint',
  'tests',
  'gitleaks',
  'cspell',
];

/**
 * Prints help and usage information for lint.js.
 */
export function printHelp() {
  console.log(`Usage: lint.js [mode] [-f|--fix]
   or: lint.js [-m|--mode <mode>] [-f|--fix]

Executes static analysis and formatting verification suites via standard interfaces.

Modes:
  all             Execute all verification suites via 'make lint' (default)
  terraform       Lint Terraform configurations
  actionlint      Lint GitHub Actions workflow files
  eslint          Lint JavaScript/MJS codebase files
  shellcheck      Lint shell scripts ('make lint-shellcheck', else shellcheck on *.sh/*.bash and shebang scripts git does not ignore)
  shfmt           Verify shell script formatting
  prettier        Verify formatting of JS, JSON, and MD files
  markdownlint    Validate Markdown semantic structure
  golangci-lint   Check Go source code against static analysis rules
  tests           Lint the test/ Go module ('make lint-tests', else golangci-lint and gofmt in test/)
  gitleaks        Scan working-tree files for hardcoded secrets (not git history)
  cspell          Verify spelling across codebase files

Options:
  -f, --fix       Auto-format code where supported (Prettier, shfmt, golangci-lint)
  -m, --mode      Explicitly specify linting mode
  -h, --help      Show this help message
`);
}

/**
 * Parses arguments for lint.js.
 * @param {Array<string>} rawArgs
 * @returns {{help?: boolean, mode?: string, fix?: boolean, error?: string}}
 */
export function parseLintArgs(rawArgs = []) {
  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    return { help: true };
  }

  let fix = false;
  let mode = null;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === '-f' || arg === '--fix') {
      fix = true;
    } else if (arg === '-m' || arg === '--mode') {
      if (i + 1 < rawArgs.length && !rawArgs[i + 1].startsWith('-')) {
        mode = rawArgs[++i];
      } else {
        return { error: 'Option --mode requires a value.' };
      }
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length);
    } else if (arg.startsWith('-')) {
      return { error: `Unknown option: '${arg}'` };
    } else if (!arg.startsWith('-')) {
      if (mode === null) {
        mode = arg;
      } else {
        return { error: `Unexpected argument: '${arg}'` };
      }
    }
  }

  mode = mode || 'all';

  if (!SUPPORTED_MODES.includes(mode)) {
    return {
      error: `Unknown lint mode: '${mode}'. Supported modes: ${SUPPORTED_MODES.join(', ')}`,
    };
  }

  return { mode, fix };
}

/**
 * Extracts the prerequisites declared on a target's rule lines.
 *
 * - Only horizontal whitespace is permitted around the colon so that a rule with no prerequisites
 *   never captures its recipe (on the following line) as prerequisite tokens.
 * - Every rule line for the target is merged, matching make semantics for split rule declarations.
 * - Target-specific variable assignments (e.g. `lint: GOFLAGS = -mod=mod`) are ignored.
 * - The order-only separator (`|`) is dropped; order-only prerequisites are still returned.
 *
 * @param {string} content - Makefile text or `make -p` database output
 * @param {string} targetName
 * @returns {Array<string>}
 */
export function parseRulePrerequisites(content, targetName) {
  const joined = content.replace(/\\\r?\n[ \t]*/g, ' ');
  const escapedTarget = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ruleRegex = new RegExp(`^${escapedTarget}[ \\t]*::?(?!=)[ \\t]*([^#\\r\\n]*)`, 'gm');
  const tokens = [];
  for (const match of joined.matchAll(ruleRegex)) {
    const body = match[1].trim();
    if (!body || body.includes('=')) {
      continue;
    }
    for (const token of body.split(/\s+/)) {
      if (token && token !== '\\' && token !== '|' && !tokens.includes(token)) {
        tokens.push(token);
      }
    }
  }
  return tokens;
}

/**
 * Reports whether the content declares a rule (not a variable assignment) for the target.
 * @param {string} content
 * @param {string} targetName
 * @returns {boolean}
 */
function hasRule(content, targetName) {
  const escapedTarget = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escapedTarget}[ \\t]*::?(?!=)`, 'm').test(content);
}

/**
 * Loads the rule definitions used to resolve a target's prerequisites.
 * Prefers the evaluated make database (`make -pn`), falling back to the raw makefile text.
 * @param {Function} commandRunner
 * @param {string} workingDir
 * @param {string} targetName
 * @returns {Promise<string>} Rule content, or an empty string when no rule source is available
 */
async function loadMakeRules(commandRunner, workingDir, targetName) {
  // First attempt: probe make database for rule prerequisites
  try {
    const dbRes = await commandRunner('make', ['-pn', targetName], { cwd: workingDir, stdio: 'pipe' });
    const output = `${dbRes.stdout || ''}\n${dbRes.stderr || ''}`;
    if (hasRule(output, targetName)) {
      return output;
    }
  } catch {
    // Fall back to reading makefile directly
  }

  // Second attempt: parse makefile directly if present
  for (const filename of ['GNUmakefile', 'Makefile', 'makefile']) {
    try {
      const rawContent = await fs.readFile(path.join(workingDir, filename), 'utf8');
      if (hasRule(rawContent, targetName)) {
        return rawContent;
      }
    } catch {
      // Continue to next file
    }
  }

  return '';
}

export async function discoverPrerequisites(commandRunner, workingDir, targetName) {
  // Returns an empty list when the target has a direct recipe only or does not exist.
  // Callers must still invoke the target itself so its recipe (or a missing-rule error) surfaces.
  const content = await loadMakeRules(commandRunner, workingDir, targetName);
  return parseRulePrerequisites(content, targetName);
}

export const discoverLintPrerequisites = (commandRunner, workingDir) =>
  discoverPrerequisites(commandRunner, workingDir, 'lint');

export const discoverFmtPrerequisites = (commandRunner, workingDir) =>
  discoverPrerequisites(commandRunner, workingDir, 'fmt');

/**
 * Name segments that identify a Go-specific make target or tool, e.g. `lint-go`, `fmt-go`,
 * `gofmt`, `golangci-lint`, `fmt-goimports`, `$(GOBIN)/golangci-lint`.
 */
const GO_TARGET_SEGMENTS = new Set([
  'go',
  'golang',
  'gofmt',
  'gofumpt',
  'goimports',
  'golangci',
  'golint',
  'govet',
  'gosec',
  'govulncheck',
  'staticcheck',
]);

/**
 * Reports whether a make target name refers to a Go-specific check or tool.
 * The name is split on common separators (`-`, `_`, `.`, `/`, `:`) and matched segment by segment,
 * so unrelated names that merely contain "go" (e.g. `lint-cargo`, `mongo-check`) are not matched.
 * @param {string} targetName
 * @returns {boolean}
 */
export function isGoTarget(targetName) {
  return targetName
    .toLowerCase()
    .split(/[-_./:]+/)
    .some((segment) => GO_TARGET_SEGMENTS.has(segment));
}

/**
 * Builds the make arguments that run an aggregate target while skipping its Go-specific prerequisites.
 *
 * The prerequisite graph is walked from the aggregate target through non-Go targets so that Go targets
 * nested under intermediate aggregates (e.g. `lint: lint-all`, `lint-all: lint-go`) are found too.
 * Go prerequisites are passed to make via `-o` (`--assume-old`), which marks them as already up to date
 * so neither their recipes nor their own prerequisites execute. The aggregate target itself is always
 * invoked, preserving any recipe attached directly to it and surfacing a missing-rule error when the
 * target does not exist.
 *
 * @param {Function} commandRunner
 * @param {string} workingDir
 * @param {string} targetName
 * @returns {Promise<{args: Array<string>, skipped: Array<string>}>}
 */
export async function buildNonGoMakeArgs(commandRunner, workingDir, targetName) {
  const content = await loadMakeRules(commandRunner, workingDir, targetName);
  const skipped = [];
  const visited = new Set([targetName]);
  const queue = [targetName];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const prereq of parseRulePrerequisites(content, current)) {
      if (isGoTarget(prereq)) {
        if (!skipped.includes(prereq)) {
          skipped.push(prereq);
        }
      } else if (!visited.has(prereq)) {
        visited.add(prereq);
        queue.push(prereq);
      }
    }
  }
  const args = [...skipped.flatMap((t) => ['-o', t]), targetName];
  return { args, skipped };
}

async function runNonGoTargets(commandRunner, workingDir, targetName, stdio) {
  const { args, skipped } = await buildNonGoMakeArgs(commandRunner, workingDir, targetName);
  const skipNote =
    skipped.length > 0 ? `Skipping Go ${targetName} prerequisites (no go.mod found): ${skipped.join(', ')}` : '';
  if (skipNote && stdio === 'inherit') {
    console.log(skipNote);
  }
  const res = explainMissingTool(await commandRunner('make', args, { cwd: workingDir, stdio }), stdio);
  return {
    success: res.success,
    code: res.success ? 0 : res.code || 1,
    stdout: [skipNote, res.stdout].filter(Boolean).join('\n'),
    stderr: res.stderr || '',
  };
}

async function runNonGoLintTargets(commandRunner, workingDir, stdio) {
  return runNonGoTargets(commandRunner, workingDir, 'lint', stdio);
}

async function runNonGoFmtTargets(commandRunner, workingDir, stdio) {
  return runNonGoTargets(commandRunner, workingDir, 'fmt', stdio);
}

/**
 * Extensions of the shell scripts checked by the direct `shellcheck` fallback. Other files are
 * included when their first line is a sh or bash shebang (like `.envrc`), matching the CI lint
 * script. Both tracked and untracked (not ignored) files are checked, so a new script is linted
 * before it is committed.
 */
export const SHELL_SCRIPT_PATHSPECS = ['*.sh', '*.bash'];

/**
 * A first line naming sh or bash as the interpreter, e.g. `#!/bin/sh`, `#!/usr/bin/env bash`, or
 * `#!/usr/bin/env -S bash -e`. Mirrors the pattern in `.github/workflows/scripts/lint.sh`; CI greps
 * every line with it, this script applies it to the first line only.
 */
const SHELL_SHEBANG = /^#!\s*.*(?:\/bash|\/sh|\sbash|\ssh)(?:\s|$)/;

/** Files the CI lint script never treats as shell scripts, whatever their first line. */
const NOT_SHELL_EXTENSIONS = new Set(['.md', '.js', '.mjs']);

/** Top-level directories the CI lint script skips (`^\./(\.git|\.terraform|bin|node_modules)/`). */
const CI_EXCLUDED_DIRS = ['.git/', '.terraform/', 'bin/', 'node_modules/'];

/**
 * Reads up to the first 256 bytes of a file and reports whether it starts with a sh/bash shebang.
 * @param {string} file
 * @returns {Promise<boolean>}
 */
async function hasShellShebang(file) {
  let handle;
  try {
    // Opening a FIFO or device (directly or through a symlink) can block forever; only regular
    // files can be scripts.
    if (!(await fs.stat(file)).isFile()) {
      return false;
    }
    handle = await fs.open(file, 'r');
    const buf = new Uint8Array(256);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const firstLine = new TextDecoder().decode(buf.subarray(0, bytesRead)).split('\n')[0];
    return SHELL_SHEBANG.test(firstLine);
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

/**
 * Prints a fallback warning when output is inherited and returns the warning line so it can be
 * prepended to captured output.
 * @param {string} message
 * @param {'inherit'|'pipe'} stdio
 * @returns {string}
 */
function warnFallback(message, stdio) {
  const line = `⚠️ Warning: ${message}`;
  if (stdio === 'inherit') {
    console.warn(line);
  }
  return line;
}

/**
 * Prefixes captured stdout with a note (e.g. a fallback warning).
 * @param {{stdout?: string}} result
 * @param {string} note
 * @returns {object}
 */
function withNote(result, note) {
  return { ...result, stdout: [note, result.stdout].filter(Boolean).join('\n') };
}

/**
 * Builds a failed result, printing the message to stderr when output is inherited (the CLI only
 * prints the exit code for failures, so the reason would otherwise be invisible).
 * @param {string} message
 * @param {'inherit'|'pipe'} stdio
 * @param {number} [code=1]
 * @returns {{success: boolean, code: number, stdout: string, stderr: string}}
 */
function failure(message, stdio, code = 1) {
  if (stdio === 'inherit') {
    console.error(`❌ ${message}`);
  }
  return { success: false, code, stdout: '', stderr: message };
}

/**
 * Replaces the raw spawn error of an executable that is not installed (`spawn <tool> ENOENT`,
 * reported by runCommand) with an actionable message and exit code 127 (command not found).
 * Other results are returned unchanged.
 * @param {{success: boolean, code?: number, stdout?: string, stderr?: string}} result
 * @param {'inherit'|'pipe'} stdio
 * @returns {object}
 */
export function explainMissingTool(result, stdio) {
  // runCommand reports a spawn failure as the error message alone; anchoring keeps a tool's own
  // output that merely mentions such an error from being relabeled.
  const match = !result.success && /^spawn (\S+) ENOENT$/.exec((result.stderr || '').trim());
  if (!match) {
    return result;
  }
  const tool = path.basename(match[1]);
  const explained = failure(
    `'${tool}' is not installed or not on PATH. Enter the repository dev shell (.dev/) or install '${tool}', then retry.`,
    stdio,
    127,
  );
  return { ...explained, stdout: result.stdout || '' };
}

/**
 * Lists the shell scripts that exist in the working tree and that git tracks or does not ignore,
 * sorted by path: files ending in .sh/.bash, plus other files (except .md/.js/.mjs) whose first line
 * is a sh/bash shebang. Like CI, files under the top-level `.git/`, `.terraform/`, `bin/`, and
 * `node_modules/` directories are skipped.
 * @param {Function} commandRunner
 * @param {string} workingDir
 * @returns {Promise<{files?: Array<string>, result?: object}>} `result` is set when git failed
 */
export async function listShellScripts(commandRunner, workingDir) {
  // --others --exclude-standard adds new, not yet committed scripts, as CI would see them once pushed.
  const res = await commandRunner('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: workingDir,
    stdio: 'pipe',
  });
  if (!res.success) {
    return { result: res };
  }
  const files = [];
  // Unmerged paths are listed once per conflict stage; check each file once.
  for (const file of new Set((res.stdout || '').split('\0').filter(Boolean))) {
    if (CI_EXCLUDED_DIRS.some((dir) => file.startsWith(dir))) {
      continue;
    }
    const full = path.join(workingDir, file);
    const ext = path.extname(file);
    const byExtension = SHELL_SCRIPT_PATHSPECS.some((spec) => spec === `*${ext}`);
    // Tracked files deleted from the working tree cannot be checked.
    if (byExtension) {
      if (await fileExists(full)) {
        files.push(file);
      }
    } else if (!NOT_SHELL_EXTENSIONS.has(ext) && (await hasShellShebang(full))) {
      files.push(file);
    }
  }
  return { files: files.sort() };
}

/**
 * Runs shellcheck directly on the repository's shell scripts (used when `make lint-shellcheck` is missing).
 * @param {Function} commandRunner
 * @param {string} workingDir
 * @param {'inherit'|'pipe'} stdio
 * @returns {Promise<object>}
 */
async function runShellcheckDirect(commandRunner, workingDir, stdio) {
  const note = warnFallback(
    `make target 'lint-shellcheck' not found; running shellcheck directly on ${SHELL_SCRIPT_PATHSPECS.join(', ')} files and sh/bash shebang scripts that git does not ignore (an approximation of the CI file selection: only a first-line shebang counts).`,
    stdio,
  );
  const { files, result } = await listShellScripts(commandRunner, workingDir);
  if (result) {
    const explained = explainMissingTool(result, stdio);
    if (explained !== result) {
      return withNote(explained, note);
    }
    const detail = (result.stderr || '').trim() || `exit code ${result.code}`;
    return withNote(failure(`Could not list shell scripts with git: ${detail}`, stdio, result.code || 1), note);
  }
  if (files.length === 0) {
    return { success: true, code: 0, stdout: [note, 'No shell scripts found.'].join('\n'), stderr: '' };
  }
  // Guard against paths that shellcheck would parse as options.
  const args = ['-x', ...files.map((f) => (f.startsWith('-') ? `./${f}` : f))];
  return withNote(explainMissingTool(await commandRunner('shellcheck', args, { cwd: workingDir, stdio }), stdio), note);
}

/**
 * Lints the separate Go test module in `test/` directly (used when `make lint-tests` is missing):
 * `golangci-lint run` plus a `gofmt -l -s` formatting check, mirroring the `lint.sh tests` mode.
 * Both checks run so every problem is reported at once.
 * @param {Function} commandRunner
 * @param {string} workingDir
 * @param {'inherit'|'pipe'} stdio
 * @returns {Promise<object>}
 */
async function runTestModuleLintDirect(commandRunner, workingDir, stdio) {
  const testDir = path.join(workingDir, 'test');
  if (!(await fileExists(path.join(testDir, 'go.mod')))) {
    return {
      success: true,
      code: 0,
      stdout: `Skipping tests lint: no make target 'lint-tests' and no test/go.mod found in '${workingDir}'`,
      stderr: '',
    };
  }
  const note = warnFallback(
    "make target 'lint-tests' not found; running golangci-lint and gofmt directly in test/.",
    stdio,
  );

  const lintRes = explainMissingTool(await commandRunner('golangci-lint', ['run'], { cwd: testDir, stdio }), stdio);
  const fmtRaw = await commandRunner('gofmt', ['-l', '-s', '.'], { cwd: testDir, stdio: 'pipe' });
  let fmtRes = explainMissingTool(fmtRaw, stdio);
  if (fmtRes === fmtRaw) {
    const unformatted = (fmtRaw.stdout || '').trim();
    if (!fmtRaw.success) {
      fmtRes = failure(`gofmt failed in test/: ${(fmtRaw.stderr || '').trim()}`, stdio, fmtRaw.code || 1);
    } else if (unformatted) {
      fmtRes = failure(`Go files in test/ need formatting (run 'gofmt -s -w .' in test/):\n${unformatted}`, stdio);
    }
  }

  const success = lintRes.success && fmtRes.success;
  return {
    success,
    code: success ? 0 : (lintRes.success ? fmtRes.code : lintRes.code) || 1,
    stdout: [note, lintRes.stdout].filter(Boolean).join('\n'),
    stderr: [lintRes.stderr, fmtRes.success ? '' : fmtRes.stderr].filter(Boolean).join('\n'),
  };
}

/**
 * Executes the linting harness asynchronously.
 *
 * @param {object} [options]
 * @param {string} [options.mode='all'] - The linting mode to execute
 * @param {boolean} [options.fix=false] - Whether to apply fixes where supported
 * @param {string} [options.cwd] - Working directory (defaults to repo root)
 * @param {'inherit'|'pipe'} [options.stdio='inherit'] - Child process stdio configuration
 * @param {Function} [options.commandRunner=runCommand] - Custom command runner function
 * @returns {Promise<{success: boolean, code: number, stdout: string, stderr: string, mode: string, fix: boolean}>}
 */
export async function runLint({
  mode = 'all',
  fix = false,
  cwd = null,
  stdio = 'inherit',
  commandRunner = runCommand,
} = {}) {
  const repoRoot = await getRepoRoot();
  const workingDir = cwd || repoRoot;

  if (mode === 'all') {
    const hasGo = await fileExists(path.join(workingDir, 'go.mod'));

    if (!hasGo) {
      let fmtRes = { success: true, code: 0, stdout: '', stderr: '' };
      if (fix) {
        fmtRes = await runNonGoFmtTargets(commandRunner, workingDir, stdio);
      }
      const lintRes = await runNonGoLintTargets(commandRunner, workingDir, stdio);
      const overallSuccess = fmtRes.success && lintRes.success;
      return {
        success: overallSuccess,
        code: overallSuccess ? 0 : lintRes.code || fmtRes.code || 1,
        stdout: [fmtRes.stdout, lintRes.stdout].filter(Boolean).join('\n'),
        stderr: [fmtRes.stderr, lintRes.stderr].filter(Boolean).join('\n'),
        mode,
        fix,
      };
    }

    if (fix) {
      const fmtRes = explainMissingTool(await commandRunner('make', ['fmt'], { cwd: workingDir, stdio }), stdio);
      const lintRes = explainMissingTool(await commandRunner('make', ['lint'], { cwd: workingDir, stdio }), stdio);
      const overallSuccess = fmtRes.success && lintRes.success;
      return {
        success: overallSuccess,
        code: overallSuccess ? 0 : lintRes.code || fmtRes.code || 1,
        stdout: [fmtRes.stdout, lintRes.stdout].filter(Boolean).join('\n'),
        stderr: [fmtRes.stderr, lintRes.stderr].filter(Boolean).join('\n'),
        mode,
        fix,
      };
    }

    const result = explainMissingTool(await commandRunner('make', ['lint'], { cwd: workingDir, stdio }), stdio);
    return { ...result, mode, fix };
  }

  let result;
  switch (mode) {
    case 'golangci-lint': {
      const hasGo = await fileExists(path.join(workingDir, 'go.mod'));
      if (!hasGo) {
        return {
          success: true,
          code: 0,
          stdout: `Skipping golangci-lint: no go.mod found in '${workingDir}'`,
          stderr: '',
          mode,
          fix,
        };
      }
      result = await commandRunner('golangci-lint', fix ? ['run', '--fix'] : ['run'], { cwd: workingDir, stdio });
      break;
    }
    case 'eslint':
      // Prefer the repository's own `lint-scripts` target; downstream repos that do not
      // define it get a direct ESLint run against their own config.
      if (!fix && (await makeTargetExists('lint-scripts', { cwd: workingDir, commandRunner }))) {
        result = await commandRunner('make', ['lint-scripts'], { cwd: workingDir, stdio });
      } else {
        const eslintBin = await resolveNodeBin('eslint', workingDir);
        result = await commandRunner(eslintBin, fix ? ['--fix', '.'] : ['.'], { cwd: workingDir, stdio });
      }
      break;
    case 'prettier':
      result = await commandRunner('prettier', fix ? ['--write', '.'] : ['--check', '.'], { cwd: workingDir, stdio });
      break;
    case 'shfmt':
      result = await commandRunner('shfmt', fix ? ['-w', '.'] : ['-d', '.'], { cwd: workingDir, stdio });
      break;
    case 'cspell':
      result = await commandRunner('cspell', ['lint', '--no-progress', '**/*'], { cwd: workingDir, stdio });
      break;
    case 'gitleaks':
      result = await commandRunner('gitleaks', ['detect', '--no-banner', '-v', '--no-git'], { cwd: workingDir, stdio });
      break;
    case 'markdownlint':
      result = await commandRunner('markdownlint', ['**/*.md', '--ignore', 'node_modules'], { cwd: workingDir, stdio });
      break;
    case 'actionlint':
      result = await commandRunner('actionlint', [], { cwd: workingDir, stdio });
      break;
    case 'terraform':
      result = await commandRunner('terraform', ['fmt', fix ? '.' : '-check'], { cwd: workingDir, stdio });
      break;
    case 'shellcheck':
      // Prefer the repository's own target; fall back to running shellcheck on the shell scripts directly.
      if (await makeTargetExists('lint-shellcheck', { cwd: workingDir, commandRunner })) {
        result = await commandRunner('make', ['lint-shellcheck'], { cwd: workingDir, stdio });
      } else {
        result = await runShellcheckDirect(commandRunner, workingDir, stdio);
      }
      break;
    case 'tests':
      // Prefer the repository's own target; fall back to linting the test/ Go module directly.
      if (await makeTargetExists('lint-tests', { cwd: workingDir, commandRunner })) {
        result = await commandRunner('make', ['lint-tests'], { cwd: workingDir, stdio });
      } else {
        result = await runTestModuleLintDirect(commandRunner, workingDir, stdio);
      }
      break;
    default:
      result = await commandRunner('make', [mode === 'all' ? 'lint' : `lint-${mode}`], { cwd: workingDir, stdio });
      break;
  }

  // Every mode runs an external tool (make, eslint, prettier, ...); explain a missing one instead of
  // surfacing the raw spawn error.
  return {
    ...explainMissingTool(result, stdio),
    mode,
    fix,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const parsed = parseLintArgs(args);

  if (parsed.help) {
    printHelp();
    process.exit(0);
  }

  if (parsed.error) {
    console.error(`❌ Error: ${parsed.error}`);
    printHelp();
    process.exit(1);
  }

  const { mode, fix } = parsed;
  console.log(`▶️ Running static analysis [mode: ${mode}${fix ? ', fix: true' : ''}]...`);

  const result = await runLint({ mode, fix, stdio: 'inherit' });

  if (result.success) {
    console.log(`✅ Static analysis passed [mode: ${mode}${fix ? ', fix: true' : ''}]`);
    process.exit(0);
  } else {
    console.error(`❌ Static analysis failed [mode: ${mode}] (exit code: ${result.code})`);
    process.exit(result.code);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`❌ Fatal error in lint runner: ${err?.message || err}`);
    process.exit(1);
  });
}
