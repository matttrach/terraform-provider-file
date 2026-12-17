import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

async function getFiles(dir, fileList = []) {
  // Dirents describe the entries themselves, so symlinks are neither directories nor files here:
  // they are skipped, which keeps the walk inside the tree and free of symlink cycles.
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const file = entry.name;
    const filePath = path.join(dir, file);
    if (entry.isDirectory()) {
      // Skip node_modules and .git
      if (file !== 'node_modules' && file !== '.git') {
        await getFiles(filePath, fileList);
      }
    } else if (entry.isFile() && (file.endsWith('.js') || file.endsWith('.mjs'))) {
      fileList.push(filePath);
    }
  }
  return fileList;
}

// Keywords after which `/` starts a regex literal rather than a division.
const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
]);
// Keywords whose parenthesized head ends a statement prefix, so `/` after its `)` starts a regex:
// `if (ok) /re/.test(s);`.
const CONTROL_HEAD_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
// lastToken marker for the `)` that closes a control-flow head.
const CONTROL_HEAD_END = 'control)';
const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;

/** Index just past a string or template literal that opens at `start` with `quote`. */
function endOfQuoted(src, start, quote) {
  let j = start + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') {
      j += 2;
    } else if (c === quote) {
      return j + 1;
    } else if (c === '\n' && quote !== '`') {
      // An unterminated string ends at the line break.
      return j;
    } else {
      j++;
    }
  }
  return src.length;
}

/** Index just past a regex literal (with flags) that opens at `start`. */
function endOfRegex(src, start) {
  let j = start + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '\n') {
      return j;
    }
    if (c === '[') {
      inClass = true;
    } else if (c === ']') {
      inClass = false;
    } else if (c === '/' && !inClass) {
      j++;
      while (j < src.length && /[a-z]/.test(src[j])) {
        j++;
      }
      return j;
    }
    j++;
  }
  return src.length;
}

/**
 * Blanks comments, string and template literals and regex literals with spaces in a single
 * left-to-right pass, keeping newlines, so only code is left to scan.
 * @param {string} src - JavaScript source
 * @returns {string} Source of the same length with every non-code character blanked
 */
export function blankNonCode(src) {
  const out = src.split('');
  let lastToken = ''; // last code punctuator, or 'x' after an operand (identifier, number, literal)
  let lastWord = '';
  // One entry per open `(`: true when it opens the head of if/while/for/with.
  const parens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    const isComment = ch === '/' && (next === '/' || next === '*');
    let end = -1;
    if (ch === '/' && next === '/') {
      end = src.indexOf('\n', i);
      end = end === -1 ? src.length : end;
    } else if (ch === '/' && next === '*') {
      end = src.indexOf('*/', i + 2);
      end = end === -1 ? src.length : end + 2;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      end = endOfQuoted(src, i, ch);
    } else if (ch === '/' && (REGEX_PREFIX_KEYWORDS.has(lastWord) || !['x', ')', ']'].includes(lastToken))) {
      end = endOfRegex(src, i);
    }
    if (end !== -1) {
      for (let k = i; k < end; k++) {
        if (out[k] !== '\n') {
          out[k] = ' ';
        }
      }
      if (!isComment) {
        lastToken = 'x';
        lastWord = '';
      }
      i = end;
    } else if (IDENTIFIER_CHAR.test(ch)) {
      let j = i;
      while (j < src.length && IDENTIFIER_CHAR.test(src[j])) {
        j++;
      }
      lastWord = src.slice(i, j);
      lastToken = 'x';
      i = j;
    } else {
      if (ch === '(') {
        parens.push(CONTROL_HEAD_KEYWORDS.has(lastWord));
      }
      if (!/\s/.test(ch)) {
        lastToken = ch === ')' && parens.pop() ? CONTROL_HEAD_END : ch;
        lastWord = '';
      }
      i++;
    }
  }
  return out.join('');
}

export default async function checkCatch({ core, process }) {
  try {
    const rootDir = process.env.GITHUB_WORKSPACE || process.cwd();
    const files = await getFiles(rootDir);
    let failed = false;

    core.info(
      `🔍 Scanning ${files.length} JavaScript files for 'catch' statements without an explicit error binding...`,
    );

    for (const file of files) {
      // Relative path for cleaner output
      const relativePath = path.relative(rootDir, file);
      const raw = await fs.promises.readFile(file, 'utf-8');
      const rawLines = raw.split('\n');

      // Blank comments, strings, templates and regex literals in one pass (newlines kept, so
      // line numbers stay accurate); a quote or `//` inside one of them cannot confuse the scan.
      const content = blankNonCode(raw);

      const catchRegex = /\bcatch\b/g;
      let match;

      while ((match = catchRegex.exec(content)) !== null) {
        const catchIndex = match.index;

        // A catch clause always follows the `}` of its try block. Anything else is a property
        // access (promise.catch), an object key ({ catch: f }), a method (catch() {}) or another
        // identifier use, not a clause.
        const beforeText = content.slice(0, catchIndex).trim();
        if (!beforeText.endsWith('}')) {
          continue;
        }

        // Determine 1-based line number for error reporting
        const lineNumber = content.slice(0, catchIndex).split('\n').length;
        const currentLineText = rawLines[lineNumber - 1];

        // Find first non-whitespace following catch
        const remaining = content.slice(catchIndex + 5);
        const trimmedRemaining = remaining.trimStart();

        // After a `}`, `catch:` is still an object key and `catch()` a class method; a clause
        // can have neither (empty parentheses are a syntax error there).
        if (trimmedRemaining.startsWith(':') || /^\(\s*\)/.test(trimmedRemaining)) {
          continue;
        }

        if (!trimmedRemaining.startsWith('(')) {
          core.error(
            `❌ Violation: 'catch' statement without an explicit error binding found at ${relativePath}:${lineNumber}\n   Line: ${currentLineText.trim()}`,
          );
          failed = true;
          continue;
        }

        // It starts with '('. Let's find the closing parenthesis.
        const closeParenIndex = trimmedRemaining.indexOf(')');
        if (closeParenIndex === -1) {
          core.error(
            `❌ Violation: Unclosed parenthesis on 'catch' statement at ${relativePath}:${lineNumber}\n   Line: ${currentLineText.trim()}`,
          );
          failed = true;
          continue;
        }

        const paramContent = trimmedRemaining.slice(1, closeParenIndex).trim();
        // Validate that the param is a valid variable identifier
        const isValidIdentifier = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(paramContent);
        if (!isValidIdentifier) {
          core.error(
            `❌ Violation: 'catch' statement without an explicit error binding found at ${relativePath}:${lineNumber}\n   Line: ${currentLineText.trim()}`,
          );
          failed = true;
        }
      }
    }

    if (failed) {
      core.setFailed('🔴 Audit Failed: One or more catch statements violate the policy.');
    } else {
      core.info('🟢 Audit Passed: All catch statements comply with explicit error binding policy!');
    }
  } catch (err) {
    core.setFailed(`🔴 Fatal Audit Error: ${err.message || err}`);
  }
}

/**
 * CLI entrypoint: node check-catch.js [rootDir]
 * Exits 1 when a violation is found. rootDir defaults to the current directory.
 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootDir = path.resolve(process.argv[2] || process.cwd());
  const cliCore = {
    info: (msg) => process.stdout.write(`${msg}\n`),
    error: (msg) => process.stderr.write(`${msg}\n`),
    setFailed: (msg) => {
      process.stderr.write(`${msg}\n`);
      process.exitCode = 1;
    },
  };
  await checkCatch({ core: cliCore, process: { env: { GITHUB_WORKSPACE: rootDir } } });
}
