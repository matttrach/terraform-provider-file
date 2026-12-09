#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import {
  fileExists,
  getRepoRoot,
  isExcludedByAIExclude,
  truncateStringToByteLimit,
  validateRepoPath,
} from './utils.js';
import { isMainModule } from './is-main-module.js';

export const DEFAULT_LIMIT = 200;
export const DEFAULT_MAX_BYTES = 50000;
export const DEFAULT_AROUND_CONTEXT = 5;

export const USAGE = `
Usage: node read-lines.js <file_path> [options]

Print the first lines, the last lines, a line range, or the lines around a line
number of a text file, with line numbers. Replaces "cat file | head", "head -n",
"tail -n", "sed -n 'a,bp'", "awk 'NR>=a && NR<=b'" and "cat file" on source and
text files. To search a file for text with context, use grep.js instead.

Arguments:
  file_path                     Text file to read

Use "--" before a file path that starts with "-". Extra positional arguments are rejected.

Selection Options (pick at most one mode; default: from line 1):
  -n, --head <num>              First <num> lines (like "head -n <num>")
  -t, --tail <num>              Last <num> lines (like "tail -n <num>")
      --lines <a:b>             Lines a through b inclusive (like "sed -n 'a,bp'").
                                Also accepts "a,b", "a-b", "a:" (a to end of file),
                                or a single line number "a"
  -s, --start-line <num>        First line of a range (1-based)
  -e, --end-line <num>          Last line of a range (inclusive)
      --around <num>            Lines around line <num>; combine with -C
  -C, --context <num>           Lines before and after --around (default: ${DEFAULT_AROUND_CONTEXT})

Output Options:
  -N, --no-line-numbers         Print raw lines without the "<num>: " prefix
  -l, --limit <num>             Maximum number of lines to print (default: ${DEFAULT_LIMIT})
      --max-bytes <num>         Maximum output byte size before truncation (default: ${DEFAULT_MAX_BYTES})
      --json                    Output results as structured JSON
  -h, --help                    Show this help message

Examples:
  node read-lines.js .github/workflows/scripts/report.test.js --head 30
  node read-lines.js .github/workflows/scripts/report.test.js --tail 50
  node read-lines.js .github/workflows/scripts/report.test.js --lines 1094:1126
  node read-lines.js internal/provider/provider.go --around 210 -C 10
  node read-lines.js go.mod --json

Paths are resolved against the repository root. Selections past the end of the file
are clamped; an empty selection is not an error (exit code 0).
`.trim();

const NUMERIC_OPTIONS = new Map([
  ['-n', 'head'],
  ['--head', 'head'],
  ['-t', 'tail'],
  ['--tail', 'tail'],
  ['-s', 'startLine'],
  ['--start-line', 'startLine'],
  ['-e', 'endLine'],
  ['--end-line', 'endLine'],
  ['--around', 'around'],
  ['-C', 'context'],
  ['--context', 'context'],
  ['-l', 'limit'],
  ['--limit', 'limit'],
  ['--max-bytes', 'maxBytes'],
]);

// Options whose value may legitimately be 0.
const ZERO_ALLOWED = new Set(['context']);

/**
 * Splits "--opt=value" into its name and inline value.
 * @param {string} arg
 * @returns {{name: string, inline: string|null}}
 */
function splitInline(arg) {
  if (arg.startsWith('--') && arg.includes('=')) {
    const idx = arg.indexOf('=');
    return { name: arg.slice(0, idx), inline: arg.slice(idx + 1) };
  }
  return { name: arg, inline: null };
}

/**
 * Parses a --lines specification such as "10:20", "10,20", "10-20", "10:" or "10".
 * @param {string} spec
 * @returns {{startLine?: number, endLine?: number|null, error?: string}}
 */
export function parseLineSpec(spec) {
  const match = /^(\d+)(?:([:,-])(\d*))?$/.exec(String(spec ?? '').trim());
  if (!match) {
    return { error: `Invalid --lines value '${spec}'. Use a:b, a,b, a-b, a: or a single line number.` };
  }
  const startLine = parseInt(match[1], 10);
  let endLine;
  if (match[2] === undefined) {
    endLine = startLine;
  } else if (match[3] === '') {
    endLine = null;
  } else {
    endLine = parseInt(match[3], 10);
  }
  if (startLine <= 0 || endLine === 0) {
    return { error: `Invalid --lines value '${spec}'. Line numbers are 1-based.` };
  }
  if (endLine !== null && endLine < startLine) {
    return { error: `Invalid --lines value '${spec}'. The end line cannot be less than the start line.` };
  }
  return { startLine, endLine };
}

/**
 * Parses command-line arguments for read-lines.
 * @param {Array<string>} args
 * @returns {object} Parsed options; `error` is set when the arguments are invalid.
 */
export function parseReadLinesArgs(args = []) {
  const options = {
    filePath: '',
    head: null,
    tail: null,
    startLine: null,
    endLine: null,
    around: null,
    context: null,
    lineNumbers: true,
    limit: DEFAULT_LIMIT,
    maxBytes: DEFAULT_MAX_BYTES,
    json: false,
    help: false,
  };

  const optionsEnd = args.indexOf('--');
  if ((optionsEnd === -1 ? args : args.slice(0, optionsEnd)).includes('--json')) {
    options.json = true;
  }

  const positionals = [];
  let lineSpecSeen = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      return options;
    }

    if (arg === '--json') {
      options.json = true;
      continue;
    }

    if (arg === '-N' || arg === '--no-line-numbers') {
      options.lineNumbers = false;
      continue;
    }

    const { name, inline } = splitInline(arg);

    if (name === '--lines') {
      let val = inline;
      if (val === null && i + 1 < args.length && /^\d/.test(args[i + 1])) {
        val = args[++i];
      }
      if (!val) {
        options.error = `Option '${name}' requires a value such as 10:20.`;
        return options;
      }
      const spec = parseLineSpec(val);
      if (spec.error) {
        options.error = spec.error;
        return options;
      }
      options.startLine = spec.startLine;
      options.endLine = spec.endLine;
      lineSpecSeen = true;
      continue;
    }

    if (NUMERIC_OPTIONS.has(name)) {
      const key = NUMERIC_OPTIONS.get(name);
      let val = inline;
      if (val === null && i + 1 < args.length && (!args[i + 1].startsWith('-') || /^-?\d+$/.test(args[i + 1]))) {
        val = args[++i];
      }
      if (!val) {
        options.error = `Option '${name}' requires a numeric value.`;
        return options;
      }
      const allowZero = ZERO_ALLOWED.has(key);
      const kind = allowZero ? 'non-negative' : 'positive';
      if (!/^\d+$/.test(val)) {
        options.error = `Option '${name}' requires a ${kind} integer, got '${val}'.`;
        return options;
      }
      const num = parseInt(val, 10);
      if (!allowZero && num <= 0) {
        options.error = `Option '${name}' requires a ${kind} integer, got '${val}'.`;
        return options;
      }
      if (lineSpecSeen && (key === 'startLine' || key === 'endLine')) {
        options.error = `Option '${name}' cannot be combined with --lines.`;
        return options;
      }
      options[key] = num;
      continue;
    }

    if (!arg.startsWith('-')) {
      positionals.push(arg);
    } else {
      options.error = `Unknown option: ${arg}`;
      return options;
    }
  }

  if (positionals.length > 1) {
    options.error = `Unexpected argument: '${positionals[1]}'`;
    return options;
  }
  if (positionals.length > 0) {
    options.filePath = positionals[0];
  }

  const modes = [];
  if (options.head !== null) {
    modes.push('--head');
  }
  if (options.tail !== null) {
    modes.push('--tail');
  }
  if (options.startLine !== null || options.endLine !== null) {
    modes.push(lineSpecSeen ? '--lines' : '-s/-e');
  }
  if (options.around !== null) {
    modes.push('--around');
  }
  if (modes.length > 1) {
    options.error = `Options ${modes.join(' and ')} cannot be combined; choose one selection mode.`;
    return options;
  }

  if (options.context !== null && options.around === null) {
    options.error = "Option '-C/--context' requires --around <line>. To search with context, use grep.js -C.";
    return options;
  }

  if (options.startLine !== null && options.endLine !== null && options.endLine < options.startLine) {
    options.error = `end-line (${options.endLine}) cannot be less than start-line (${options.startLine}).`;
  }

  return options;
}

/**
 * Computes the 1-based inclusive line range selected by the options.
 * The range is clamped to the file; `start > end` means an empty selection.
 *
 * @param {number} totalLines - Number of lines in the file
 * @param {object} options - Options from parseReadLinesArgs
 * @returns {{start: number, end: number}}
 */
export function selectRange(totalLines, options = {}) {
  let start = 1;
  let end = totalLines;

  if (options.head) {
    end = Math.min(options.head, totalLines);
  } else if (options.tail) {
    start = Math.max(1, totalLines - options.tail + 1);
  } else if (options.around) {
    const context = options.context ?? DEFAULT_AROUND_CONTEXT;
    start = Math.max(1, options.around - context);
    end = Math.min(totalLines, options.around + context);
  } else {
    start = options.startLine || 1;
    end = options.endLine ? Math.min(options.endLine, totalLines) : totalLines;
  }

  return { start, end };
}

/**
 * Splits file content into lines. A trailing newline terminates the last line
 * rather than starting an empty one, and CRLF line endings are normalized.
 * @param {string} content
 * @returns {Array<string>}
 */
export function splitLines(content) {
  if (!content) {
    return [];
  }
  return content.replace(/\r?\n$/, '').split(/\r?\n/);
}

/**
 * Returns true if the buffer looks binary (contains a NUL byte near the start).
 * @param {Buffer|string} content
 * @returns {boolean}
 */
function looksBinary(content) {
  if (typeof content === 'string') {
    return content.slice(0, 8000).includes('\0');
  }
  return content.subarray(0, 8000).includes(0);
}

/**
 * Reads the selected lines of a text file inside the repository.
 *
 * @param {string} filePath - Path to the file, relative to the repository root
 * @param {object} options - Options from parseReadLinesArgs
 * @param {object} [inject] - Dependency injection for tests
 * @returns {Promise<object>} Result with `lines` (raw), `output` (formatted), range metadata, or `error`
 */
export async function readLines(filePath, options = {}, { fsRead = fs.readFile } = {}) {
  const empty = {
    lines: [],
    output: [],
    totalLines: 0,
    startLine: 0,
    endLine: 0,
    requestedLines: 0,
    remainingLines: 0,
    nextLine: null,
    truncated: false,
  };

  if (options.error) {
    return { ...empty, error: options.error };
  }
  if (!filePath) {
    return { ...empty, error: 'File path is required.' };
  }

  const repoRoot = await getRepoRoot();
  const pathCheck = await validateRepoPath(filePath, repoRoot);
  if (!pathCheck.valid) {
    return { ...empty, error: pathCheck.error };
  }

  const resolvedPath = pathCheck.fullPath;
  if (!(await fileExists(resolvedPath))) {
    return { ...empty, error: `File not found: ${filePath}` };
  }

  try {
    if (await isExcludedByAIExclude(resolvedPath, repoRoot)) {
      return { ...empty, error: `Access to '${filePath}' is blocked by .aiexclude policy.` };
    }
  } catch (err) {
    return { ...empty, error: `Security policy check failed for '${filePath}': ${err.message}` };
  }

  let raw;
  try {
    raw = await fsRead(resolvedPath);
  } catch (err) {
    if (err?.code === 'EISDIR') {
      return { ...empty, error: `'${filePath}' is a directory. Use find-files.js to list its files.` };
    }
    return { ...empty, error: `Failed to read file ${filePath}: ${err?.message || String(err)}` };
  }

  if (looksBinary(raw)) {
    return {
      ...empty,
      error: `'${filePath}' looks like a binary file. Use extract-text.js for documents, archives, and databases.`,
    };
  }

  const allLines = splitLines(typeof raw === 'string' ? raw : raw.toString('utf8'));
  const totalLines = allLines.length;
  const { start, end } = selectRange(totalLines, options);

  if (start > end) {
    return { ...empty, totalLines, startLine: start, endLine: start - 1 };
  }

  const limit = options.limit || DEFAULT_LIMIT;
  const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
  const lineNumbers = options.lineNumbers !== false;
  const requestedLines = end - start + 1;
  const width = String(Math.min(end, start + limit - 1)).length;

  const lines = [];
  const output = [];
  let bytes = 0;
  let lineCut = false;
  for (let n = start; n <= end && lines.length < limit; n++) {
    const text = allLines[n - 1];
    const rendered = lineNumbers ? `${String(n).padStart(width)}: ${text}` : text;
    const renderedBytes = Buffer.byteLength(rendered, 'utf8') + (output.length > 0 ? 1 : 0);
    if (bytes + renderedBytes > maxBytes) {
      if (output.length === 0) {
        // A single oversized line: show as much of it as fits.
        output.push(truncateStringToByteLimit(rendered, maxBytes));
        lines.push(text);
        lineCut = true;
      }
      break;
    }
    bytes += renderedBytes;
    output.push(rendered);
    lines.push(text);
  }

  const shownEnd = start + lines.length - 1;
  const remainingLines = end - shownEnd;
  return {
    lines,
    output,
    totalLines,
    startLine: start,
    endLine: shownEnd,
    requestedLines,
    remainingLines,
    nextLine: remainingLines > 0 ? shownEnd + 1 : null,
    requestedEnd: end,
    truncated: remainingLines > 0 || lineCut,
  };
}

/**
 * Prints an error in the requested output format and sets a failing exit code.
 * @param {string} message
 * @param {boolean} json
 * @param {boolean} [withUsage]
 */
function reportError(message, json, withUsage = false) {
  if (json) {
    console.log(JSON.stringify({ error: message }));
  } else {
    console.error(`Error: ${message}${withUsage ? `\n\n${USAGE}` : ''}`);
  }
  process.exitCode = 1;
}

/**
 * Main CLI entrypoint.
 */
async function main() {
  const options = parseReadLinesArgs(process.argv.slice(2));

  if (options.help) {
    console.log(USAGE);
    return;
  }
  if (options.error) {
    reportError(options.error, options.json, true);
    return;
  }
  if (!options.filePath) {
    reportError('File path is required.', options.json, true);
    return;
  }

  const result = await readLines(options.filePath, options);
  if (result.error) {
    reportError(result.error, options.json);
    return;
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          filePath: options.filePath,
          totalLines: result.totalLines,
          startLine: result.startLine,
          endLine: result.endLine,
          requestedLines: result.requestedLines,
          remainingLines: result.remainingLines,
          nextLine: result.nextLine,
          truncated: result.truncated,
          lines: result.lines,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (result.lines.length === 0) {
    console.error(
      result.totalLines === 0
        ? `Note: ${options.filePath} is empty.`
        : `Note: no lines selected; ${options.filePath} has ${result.totalLines} lines.`,
    );
    return;
  }

  console.log(result.output.join('\n'));

  if (result.remainingLines > 0) {
    console.log(
      `\n... [${result.remainingLines} more lines in the selection. ` +
        `Continue with: --lines ${result.nextLine}:${result.requestedEnd}]`,
    );
  } else if (result.truncated) {
    console.log('\n... [line truncated to fit --max-bytes]');
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err?.message || String(err)}`);
    process.exitCode = 1;
  });
}
