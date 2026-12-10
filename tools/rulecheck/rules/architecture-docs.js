import fs from 'node:fs';
import path from 'node:path';
import { deepMerge } from '../lib/config.js';
import { listFiles } from '../lib/files.js';
import { makeFinding } from '../lib/findings.js';

export const id = 'architecture-docs';

export const description =
  'Every Go package and every direct go.mod dependency is named in the architecture documentation, so structural changes cannot land without a matching docs change.';

export const languages = ['go'];

/** Default options. Repositories override them under `rules["architecture-docs"]` in the config. */
export const DEFAULT_OPTIONS = Object.freeze({
  // Markdown files that make up the architecture documentation.
  docs: ['architecture/**/*.md'],
  // The module file whose direct requirements must be documented (relative to the scan root).
  goMod: 'go.mod',
  // Package directories that need no entry (the module root holds only the entry point).
  ignorePackages: ['.'],
});

const PATH_CHAR = String.raw`[\w./-]`;
// After a name: another path character, except a sentence-ending period.
const PATH_CONTINUES = String.raw`[\w/-]|\.[\w/-]`;

/**
 * Escapes a string for use inside a regular expression.
 * @param {string} text
 * @returns {string}
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Reports whether `docs` names `name` as a whole path: `internal/provider` does not count as
 * mentioned when only `internal/provider/file_local` appears. A trailing slash or sentence-ending
 * period is allowed.
 * @param {string} docs
 * @param {string} name
 * @returns {boolean}
 */
export function mentions(docs, name) {
  return new RegExp(`(?<!${PATH_CHAR})${escapeRegExp(name)}/?(?!${PATH_CONTINUES})`).test(docs);
}

/**
 * Lists the direct (non-`// indirect`) requirements of a go.mod file, in single-line and block form.
 * @param {string} text
 * @returns {{ module: string, line: number }[]}
 */
export function directRequires(text) {
  const out = [];
  let inBlock = false;
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    if (inBlock && line.startsWith(')')) {
      inBlock = false;
      return;
    }
    if (line === 'require (') {
      inBlock = true;
      return;
    }
    const spec = inBlock ? line : /^require\s+(.*)$/.exec(line)?.[1];
    const match = spec && !spec.startsWith('//') ? /^(\S+)\s+\S+(.*)$/.exec(spec) : null;
    if (match && !/\/\/\s*indirect\b/.test(match[2])) {
      out.push({ module: match[1], line: index + 1 });
    }
  });
  return out;
}

/**
 * Returns the 1-based line of the `package` clause in a Go source file.
 * @param {string} text
 * @returns {number}
 */
function packageLine(text) {
  const index = text.split('\n').findIndex((l) => /^package\s/.test(l));
  return index + 1 || 1;
}

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  const read = (rel) => fs.readFileSync(path.join(ctx.root, rel), 'utf8');
  const docs = listFiles(ctx.root, { include: options.docs }).map(read).join('\n');
  const findings = [];

  const packages = new Map();
  for (const file of ctx.files('go')) {
    const dir = path.posix.dirname(file);
    if (!packages.has(dir)) {
      packages.set(dir, file);
    }
  }
  for (const [dir, file] of packages) {
    if (!options.ignorePackages.includes(dir) && !mentions(docs, dir)) {
      findings.push(
        makeFinding({
          rule: id,
          file,
          line: packageLine(read(file)),
          symbol: dir,
          detail: 'package',
          message: `Go package ${dir} is not named in the architecture docs (${options.docs.join(', ')}).`,
        }),
      );
    }
  }

  if (fs.existsSync(path.join(ctx.root, options.goMod))) {
    for (const { module, line } of directRequires(read(options.goMod))) {
      if (!mentions(docs, module)) {
        findings.push(
          makeFinding({
            rule: id,
            file: options.goMod,
            line,
            symbol: module,
            detail: 'dependency',
            message: `Direct dependency ${module} is not named in the architecture docs (${options.docs.join(', ')}).`,
          }),
        );
      }
    }
  }
  return findings;
}
