import fs from 'node:fs';
import path from 'node:path';
import * as walk from 'acorn-walk';
import { deepMerge } from '../lib/config.js';
import { listFiles } from '../lib/files.js';
import { makeFinding } from '../lib/findings.js';
import { createMatcher } from '../lib/glob.js';
import { dottedName, keyName } from '../lib/js-ast.js';

export const id = 'skill-docs';

export const description =
  "Every CLI script directly under a skill's scripts/ directory is named in that skill's SKILL.md, and every scripts/<name>.js the docs name exists, so agents can discover the scripts.";

export const languages = ['js'];

/** Default options. Repositories override them under `rules["skill-docs"]` in the config. */
export const DEFAULT_OPTIONS = Object.freeze({
  // Directory holding one subdirectory per skill (relative to the scan root).
  skillsRoot: '.gemini/skills',
});

/**
 * Escapes a string for use inside a regular expression.
 * @param {string} text
 * @returns {string}
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

// What may not follow a file name for it to count as whole: a name character, or a dot that
// starts a longer name (`fetch.js.md`). A dot ending a sentence (`fetch.js.`) is fine.
const NAME_END = String.raw`(?![\w-]|\.[\w-])`;

/**
 * Reports whether `docs` names the script file `name` as a whole file name: `fetch.js` counts in
 * `./scripts/fetch.js` but not in `prefetch.js`, `fetch.jsx` or `fetch.js.md`.
 * @param {string} docs
 * @param {string} name - A file name such as `fetch.js`
 * @returns {boolean}
 */
export function mentionsScript(docs, name) {
  return new RegExp(String.raw`(?<![\w.-])${escapeRegExp(name)}${NAME_END}`).test(docs);
}

// `scripts/<name>.js` or `./scripts/<name>.js` (this skill), or `<dirs>/skills/<skill>/scripts/<name>.js`
// (the named skill, e.g. `.gemini/skills/git/scripts/fetch.js` or the `.agents/skills` mirror). Other
// `<dir>/scripts/<name>.js` paths, such as `.github/workflows/scripts/...`, are not skill scripts.
const SCRIPT_REF = new RegExp(
  String.raw`(?<![\w./-])(?:(?:[\w.-]+\/)*skills\/([\w.-]+)\/|\.\/)?scripts\/([\w.-]+\.js)${NAME_END}`,
  'g',
);

/**
 * Lists the skill scripts a document names, with their 1-based lines, first mention only. `skill`
 * is null for a path relative to the document's own skill.
 * @param {string} docs
 * @returns {{ skill: string|null, name: string, line: number }[]}
 */
export function scriptReferences(docs) {
  const seen = new Map();
  for (const match of docs.matchAll(SCRIPT_REF)) {
    const skill = match[1] ?? null;
    const key = `${skill}/${match[2]}`;
    if (!seen.has(key)) {
      seen.set(key, { skill, name: match[2], line: docs.slice(0, match.index).split('\n').length });
    }
  }
  return [...seen.values()];
}

/**
 * @param {import('acorn').Node} node
 * @param {string} property
 * @returns {boolean} Whether `node` is `import.meta.<property>`
 */
function isImportMeta(node, property) {
  return node.object.type === 'MetaProperty' && keyName(node.property, node.computed) === property;
}

/**
 * @param {import('acorn').Node} node
 * @param {(member: import('acorn').Node) => boolean} predicate
 * @returns {boolean} Whether any member expression in `node` (including itself) matches
 */
function containsMember(node, predicate) {
  let found = false;
  walk.simple(node, {
    MemberExpression(member) {
      found ||= predicate(member);
    },
  });
  return found;
}

const isMetaUrl = (node) => isImportMeta(node, 'url');
const isArgv = (node) => dottedName(node) === 'process.argv';

/**
 * Reports whether `node` is itself an entry-point check with the wanted polarity: with `positive`,
 * `isMainModule(...)` (any receiver), `import.meta.main`, or `===`/`==` between `import.meta.url` and
 * `process.argv`; without it (under an odd number of `!`), the `!==`/`!=` form of that comparison.
 * @param {import('acorn').Node} node
 * @param {boolean} positive
 * @returns {boolean}
 */
function isEntryTerm(node, positive) {
  switch (node.type) {
    case 'CallExpression':
      return positive && /(?:^|\.)isMainModule$/.test(dottedName(node.callee) ?? '');
    case 'MemberExpression':
      return positive && isImportMeta(node, 'main');
    case 'BinaryExpression': {
      const operators = positive ? ['===', '=='] : ['!==', '!='];
      return (
        operators.includes(node.operator) &&
        ((containsMember(node.left, isMetaUrl) && containsMember(node.right, isArgv)) ||
          (containsMember(node.left, isArgv) && containsMember(node.right, isMetaUrl)))
      );
    }
    default:
      return false;
  }
}

/**
 * @param {import('acorn').Node} test
 * @param {boolean} positive - False under an odd number of enclosing `!` operators
 * @returns {boolean} Whether `test` holds an entry-point check with positive polarity
 */
function hasEntryCheck(test, positive) {
  if (test.type === 'UnaryExpression' && test.operator === '!') {
    return hasEntryCheck(test.argument, !positive);
  }
  if (test.type === 'LogicalExpression') {
    return hasEntryCheck(test.left, positive) || hasEntryCheck(test.right, positive);
  }
  return isEntryTerm(test, positive);
}

/**
 * Reports whether an `if` test checks that the module is the process entry point:
 * `isMainModule(import.meta.url)` (any receiver), `import.meta.main`, or an equality comparison
 * with `import.meta.url` on one side and `process.argv` on the other. The check may be combined with
 * other conditions through `&&`, `||` and `??`, but must hold with positive polarity: a negated
 * check such as `!isMainModule(import.meta.url)` runs the block when the module is imported.
 * @param {import('acorn').Node} test
 * @returns {boolean}
 */
export function isEntryCheck(test) {
  return hasEntryCheck(test, true);
}

/**
 * Reports whether an entry block does nothing but call `printHelp()`. Shared helper modules use
 * such a block to explain that they perform no action themselves; they are not CLI scripts.
 * @param {import('acorn').Node} consequent
 * @returns {boolean}
 */
function onlyPrintsHelp(consequent) {
  const body = consequent.type === 'BlockStatement' ? consequent.body : [consequent];
  return body.every(
    (stmt) =>
      stmt.type === 'ExpressionStatement' &&
      stmt.expression.type === 'CallExpression' &&
      dottedName(stmt.expression.callee) === 'printHelp',
  );
}

/**
 * Returns the top-level `if` statement that runs the module as a CLI, or null for a module that is
 * only imported (or whose entry block only prints help).
 * @param {import('acorn').Program} ast
 * @returns {import('acorn').Node|null}
 */
export function cliEntryPoint(ast) {
  return (
    ast.body.find(
      (node) => node.type === 'IfStatement' && isEntryCheck(node.test) && !onlyPrintsHelp(node.consequent),
    ) ?? null
  );
}

// The destination of a Markdown link to `references/<file>.md` or `./references/<file>.md`: an
// inline link `[text](references/a.md "title")` (optionally `<...>`-wrapped or with `#anchor`) or a
// reference definition `[label]: references/a.md`. A bare path in prose or code is not a link, and
// neither is a link inside a fenced code block.
const REFERENCE_LINK =
  /(?:\]\([ \t]*|^ {0,3}\[[^\]\n]+\]:[ \t]*)<?(?:\.\/)?(references\/[^\s)>#]+?\.md)(?=[\s)>#]|$)/gm;

// An opening or closing code fence: three or more backticks or tildes, indented at most 3 spaces.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Blanks the lines of fenced code blocks (fences included), which Markdown renders as code, so a
 * link shown there is not a link. A block closes at a fence of the same character that is at least
 * as long and has nothing after it; an unclosed block runs to the end of the text. A backtick fence
 * whose info string contains a backtick is not a fence.
 * @param {string} text
 * @returns {string} `text` with the same number of lines
 */
function withoutFencedCode(text) {
  let open = null;
  return text
    .split('\n')
    .map((line) => {
      const [, fence, rest] = FENCE.exec(line) ?? [];
      if (open) {
        if (fence?.[0] === open[0] && fence.length >= open.length && rest.trim() === '') {
          open = null;
        }
        return '';
      }
      if (fence && !(fence[0] === '`' && rest.includes('`'))) {
        open = fence;
        return '';
      }
      return line;
    })
    .join('\n');
}

/**
 * Reads a skill's documentation: its SKILL.md and every markdown file under its `references/`
 * directory that SKILL.md links to. Missing files are skipped.
 * @param {string} root - Absolute scan root
 * @param {string} skillDir - Skill directory relative to the root
 * @returns {{ file: string, text: string }[]}
 */
export function readSkillDocs(root, skillDir) {
  const skillMd = `${skillDir}/SKILL.md`;
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  if (!fs.existsSync(path.join(root, skillMd))) {
    return [];
  }
  const docs = [{ file: skillMd, text: read(skillMd) }];
  const linked = new Set();
  for (const match of withoutFencedCode(docs[0].text).matchAll(REFERENCE_LINK)) {
    const rel = path.posix.normalize(`${skillDir}/${match[1]}`);
    if (rel.startsWith(`${skillDir}/references/`) && !linked.has(rel) && fs.existsSync(path.join(root, rel))) {
      linked.add(rel);
      docs.push({ file: rel, text: read(rel) });
    }
  }
  return docs;
}

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  const skillsRoot = path.posix.normalize(options.skillsRoot).replace(/\/+$/, '');
  // Repository-relative paths have no `./`, so the repository root itself adds no prefix.
  const prefix = skillsRoot === '.' ? '' : `${skillsRoot}/`;
  const absSkillsRoot = path.join(ctx.root, skillsRoot);
  const isScript = createMatcher([`${prefix}*/scripts/*.js`]);
  const skillDirOf = (rel) => rel.split('/').slice(0, -2).join('/');
  const findings = [];

  const skills = new Map();
  if (fs.existsSync(absSkillsRoot)) {
    for (const rel of listFiles(absSkillsRoot, { include: ['*/SKILL.md'] })) {
      skills.set(`${prefix}${path.posix.dirname(rel)}`, []);
    }
  }
  const scripts = ctx.files('js').filter(isScript);
  for (const file of scripts) {
    const skillDir = skillDirOf(file);
    skills.set(skillDir, [...(skills.get(skillDir) ?? []), file]);
  }

  for (const [skillDir, files] of skills) {
    const docs = readSkillDocs(ctx.root, skillDir);
    for (const file of files) {
      const entry = cliEntryPoint(ctx.analyzeJs(file).ast);
      const name = path.posix.basename(file);
      if (entry && !docs.some((doc) => mentionsScript(doc.text, name))) {
        findings.push(
          makeFinding({
            rule: id,
            file,
            line: entry.loc.start.line,
            col: entry.loc.start.column + 1,
            symbol: file,
            detail: 'undocumented',
            message: `CLI script ${name} is not named in ${skillDir}/SKILL.md, so agents cannot discover it.`,
          }),
        );
      }
    }
    for (const doc of docs) {
      for (const { skill, name, line } of scriptReferences(doc.text)) {
        const script = `${skill ? `${prefix}${skill}` : skillDir}/scripts/${name}`;
        if (!fs.existsSync(path.join(ctx.root, script))) {
          findings.push(
            makeFinding({
              rule: id,
              file: doc.file,
              line,
              symbol: script,
              detail: 'missing-script',
              message: `${doc.file} names ${script}, which does not exist.`,
            }),
          );
        }
      }
    }
  }
  return findings;
}
