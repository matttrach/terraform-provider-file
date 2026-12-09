#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { isMainModule } from './is-main-module.js';
import { isExcludedByAIExclude, isOutsideRoot } from './path-policy.js';

// Re-exported for existing callers; the implementation lives in path-policy.js.
export { isExcludedByAIExclude };

/**
 * Reads a file that may be ignored by .gitignore, enforcing .aiexclude rules.
 * @param {object} params
 * @param {string} params.targetPath
 * @param {number} [params.startLine]
 * @param {number} [params.endLine]
 * @param {string} [params.repoRoot]
 * @returns {Promise<string>} Content of requested file or line range
 */
export async function readIgnoredFile({ targetPath, startLine, endLine, repoRoot }) {
  const root = repoRoot || (await simpleGit().revparse(['--show-toplevel'])).trim();
  const fullPath = path.isAbsolute(targetPath) ? targetPath : path.resolve(root, targetPath);

  if (isOutsideRoot(path.relative(root, fullPath))) {
    throw new Error(`Cannot read file outside repository root: '${targetPath}'.`);
  }

  let realPath;
  let realRoot;
  try {
    const stat = await fs.stat(fullPath);
    if (stat.isDirectory()) {
      throw new Error(`Path '${targetPath}' is a directory, not a file.`);
    }

    realPath = await fs.realpath(fullPath);
    realRoot = await fs.realpath(root);
    if (isOutsideRoot(path.relative(realRoot, realPath))) {
      throw new Error(`Cannot read file outside repository root: '${targetPath}'.`);
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error(`File '${targetPath}' not found.`, { cause: err });
    }
    throw err;
  }

  // Check both the requested path and its symlink-resolved target so a link cannot bypass .aiexclude.
  const isBlocked = (await isExcludedByAIExclude(fullPath, root)) || (await isExcludedByAIExclude(realPath, realRoot));
  if (isBlocked) {
    throw new Error(`Access to '${targetPath}' is blocked by .aiexclude policy.`);
  }

  const rawContent = await fs.readFile(realPath, 'utf8');
  if (startLine === undefined && endLine === undefined) {
    return rawContent;
  }

  const parsedStart = startLine !== undefined && startLine !== null ? Number(startLine) : undefined;
  const parsedEnd = endLine !== undefined && endLine !== null ? Number(endLine) : undefined;

  if (parsedStart !== undefined && isNaN(parsedStart)) {
    throw new Error(`Invalid startLine: '${startLine}'. Must be a number.`);
  }
  if (parsedEnd !== undefined && isNaN(parsedEnd)) {
    throw new Error(`Invalid endLine: '${endLine}'. Must be a number.`);
  }

  if (parsedStart && parsedEnd && parsedStart > parsedEnd) {
    throw new Error(`startLine (${parsedStart}) cannot be greater than endLine (${parsedEnd}).`);
  }

  const lines = rawContent.split('\n');
  const start = parsedStart ? Math.max(1, parsedStart) : 1;
  const end = parsedEnd ? Math.min(lines.length, parsedEnd) : lines.length;

  return lines.slice(start - 1, end).join('\n');
}

/**
 * Prints help and usage information.
 */
export function printHelp() {
  console.log(`Usage: read-ignored-file.js <file_path> [start_line] [end_line]

Reads a file that may be ignored by .gitignore, enforcing .aiexclude rules.

Arguments:
  file_path    Path to the target file
  start_line   Starting line number (1-based, optional)
  end_line     Ending line number (1-based, optional)

Options:
  -h, --help   Show this help message
`);
}

async function main() {
  if (process.argv.includes('-h') || process.argv.includes('--help')) {
    printHelp();
    process.exit(0);
  }
  const targetPath = process.argv[2];
  const startArg = process.argv[3];
  const endArg = process.argv[4];

  if (!targetPath) {
    console.error('Usage: read-ignored-file.js <file_path> [start_line] [end_line]');
    process.exit(1);
  }

  const startLine = startArg ? parseInt(startArg, 10) : undefined;
  const endLine = endArg ? parseInt(endArg, 10) : undefined;

  try {
    const content = await readIgnoredFile({ targetPath, startLine, endLine });
    process.stdout.write(content.endsWith('\n') ? content : content + '\n');
  } catch (err) {
    console.error(`❌ Error: ${err.message}`);
    process.exit(1);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
