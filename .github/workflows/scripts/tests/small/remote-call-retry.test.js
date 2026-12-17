/**
 * Small tests that keep every remote call made by the product behind a retry with exponential
 * backoff (at least 3 seconds) and a list of retryable errors:
 * - JavaScript: GitHub API calls, fetch, the gh CLI and the Copilot CLI must run inside a
 *   callback passed to withRetry (lib/with-retry.js).
 * - Shell: gh, curl, wget and network git commands must go through retry_remote (lib/retry.sh).
 * - Workflows: inline github-script blocks only delegate to scripts, and run steps follow the
 *   shell rule.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS_DIR = path.dirname(SCRIPTS_DIR);

/** Remote calls in JavaScript. Each match must sit inside the arguments of a withRetry call. */
const REMOTE_JS = [
  /\bgithub\.(?:rest\.\w+\.\w+|graphql|paginate|request)\s*\(/g,
  /(?<![\w.])fetch\s*\(/g,
  /\b(?:execFileSync|execFile|spawnSync|spawn|execSync)\(\s*['"`]gh\b/g,
  // The Copilot CLI (merge-pr.js) runs through nix-run.sh.
  /\bexecFileSync\(\s*nixRunScript\b/g,
];

/** Remote commands in shell. Each line must go through retry_remote. */
const REMOTE_SH =
  /\b(?:gh\s+(?:api|pr|release|issue|run|repo|label)|curl|wget|git\s+(?:fetch|push|pull|clone|ls-remote))\b/;

/**
 * Remote commands that are deliberately not retried, with the reason. Keep this list short.
 * @type {Record<string, string>}
 */
const SH_EXEMPT = {
  // `goreleaser release` publishes artifacts and is not idempotent; goreleaser retries uploads itself.
  'goreleaser.sh': 'goreleaser release',
};

/**
 * Returns the character ranges of the arguments of every `withRetry(...)` call, skipping
 * strings, template literals, comments and regular expression literals.
 * @param {string} src - JavaScript source
 * @returns {Array<[number, number]>} [start, end) ranges
 */
function retryRanges(src) {
  const ranges = [];
  const stack = []; // { char, start, retry }
  let i = 0;
  let lastSignificant = '';
  const isRegexStart = () =>
    !lastSignificant ||
    /[(,=:[!&|?{};+\-*%<>~^]$/.test(lastSignificant) ||
    /\b(?:return|typeof|case|of|in)$/.test(lastSignificant);
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      i = src.indexOf('\n', i);
      i = i < 0 ? src.length : i;
      continue;
    }
    if (c === '/' && next === '*') {
      i = src.indexOf('*/', i + 2) + 2;
      i = i < 2 ? src.length : i;
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < src.length && src[i] !== c) {
        i += src[i] === '\\' ? 2 : 1;
      }
      i++;
      lastSignificant = 'str';
      continue;
    }
    if (c === '`' || (c === '}' && stack.at(-1)?.char === '${')) {
      if (c === '}') {
        stack.pop();
      }
      i++;
      while (i < src.length && src[i] !== '`' && !(src[i] === '$' && src[i + 1] === '{')) {
        i += src[i] === '\\' ? 2 : 1;
      }
      if (src[i] === '$') {
        stack.push({ char: '${', start: i, retry: false });
        i += 2;
        lastSignificant = '{';
      } else {
        i++;
        lastSignificant = 'str';
      }
      continue;
    }
    if (c === '/' && isRegexStart()) {
      let inClass = false;
      i++;
      while (i < src.length && (inClass || src[i] !== '/')) {
        if (src[i] === '\\') {
          i++;
        } else if (src[i] === '[') {
          inClass = true;
        } else if (src[i] === ']') {
          inClass = false;
        }
        i++;
      }
      i++;
      lastSignificant = 'regex';
      continue;
    }
    if (c === '(' || c === '{' || c === '[') {
      const retry = c === '(' && /\bwithRetry\s*$/.test(src.slice(Math.max(0, i - 40), i));
      stack.push({ char: c, start: i, retry });
    } else if (c === ')' || c === '}' || c === ']') {
      const open = stack.pop();
      if (open?.retry) {
        ranges.push([open.start, i]);
      }
    }
    if (/\w/.test(c)) {
      // Accumulate identifiers and keywords so `return /re/` is read as a regex.
      lastSignificant = /\w/.test(src[i - 1] ?? '') ? lastSignificant + c : c;
    } else if (!/\s/.test(c)) {
      lastSignificant = c;
    }
    i++;
  }
  return ranges;
}

/**
 * Lists remote calls in JavaScript source that are not inside a withRetry call.
 * @param {string} src - JavaScript source
 * @returns {Array<{ line: number, call: string }>} Unwrapped calls
 */
function unwrappedJsCalls(src) {
  const ranges = retryRanges(src);
  const found = [];
  for (const pattern of REMOTE_JS) {
    for (const m of src.matchAll(pattern)) {
      if (!ranges.some(([start, end]) => m.index > start && m.index < end)) {
        found.push({ line: src.slice(0, m.index).split('\n').length, call: m[0] });
      }
    }
  }
  return found;
}

/**
 * Lists shell lines that run a remote command without retry_remote.
 * @param {string} src - Shell source (or a workflow `run:` block)
 * @param {string} [exempt] - Text that marks a deliberately unretried line
 * @returns {Array<{ line: number, text: string }>} Unwrapped commands
 */
function unwrappedShellCalls(src, exempt) {
  return src
    .split('\n')
    .map((text, i) => ({ line: i + 1, text: text.trim() }))
    .filter(({ text }) => !text.startsWith('#') && REMOTE_SH.test(text))
    .filter(({ text }) => !text.includes('retry_remote') && !(exempt && text.includes(exempt)));
}

const productScripts = (ext) =>
  fs
    .readdirSync(SCRIPTS_DIR, { recursive: true })
    .filter((f) => ext.test(f) && !f.startsWith('tests') && !f.startsWith('lib'))
    .sort();

describe('remote calls in product scripts', () => {
  const jsFiles = productScripts(/\.m?js$/);
  const shFiles = productScripts(/\.sh$/);

  it('finds the product scripts', () => {
    assert.ok(jsFiles.includes('merge-pr.js'), jsFiles.join());
    assert.ok(shFiles.includes('nix-run.sh'), shFiles.join());
  });

  for (const file of jsFiles) {
    it(`${file} wraps every remote call in withRetry`, () => {
      assert.deepEqual(unwrappedJsCalls(fs.readFileSync(path.join(SCRIPTS_DIR, file), 'utf8')), []);
    });
  }

  for (const file of shFiles) {
    it(`${file} runs every remote command through retry_remote`, () => {
      const src = fs.readFileSync(path.join(SCRIPTS_DIR, file), 'utf8');
      assert.deepEqual(unwrappedShellCalls(src, SH_EXEMPT[file]), []);
    });
  }

  it('nix-run.sh retries fetching the shells but runs the command exactly once', () => {
    const src = fs.readFileSync(path.join(SCRIPTS_DIR, 'nix-run.sh'), 'utf8');
    assert.match(src, /retry_remote sudo -E -u suse "\$\{shells\[@\]\}" true/);
    const runs = src.split('\n').filter((l) => l.includes('"${shells[@]}" bash -e'));
    assert.equal(runs.length, 1, runs.join('\n'));
    assert.ok(!runs[0].includes('retry_remote'), runs[0]);
    assert.doesNotMatch(src, /while .*attempt/, 'the command must not run in a retry loop');
  });
});

describe('remote calls in workflows', () => {
  const workflows = fs.readdirSync(WORKFLOWS_DIR).filter((f) => /\.ya?ml$/.test(f) && !f.startsWith('local-'));

  for (const file of workflows) {
    const src = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');

    it(`${file} keeps inline github-script blocks free of direct API calls`, () => {
      assert.deepEqual(
        [...src.matchAll(/^\s*script: \|\n((?:[ ]{12,}.*\n?)+)/gm)].flatMap((m) => unwrappedJsCalls(m[1])),
        [],
      );
    });

    it(`${file} runs remote commands in run steps through retry_remote`, () => {
      const runBlocks = [...src.matchAll(/^\s*run: (?:\|\n((?:[ ]{10,}.*\n?)+)|(.+))/gm)].map((m) => m[1] ?? m[2]);
      assert.deepEqual(
        runBlocks.flatMap((block) => unwrappedShellCalls(block)),
        [],
      );
    });
  }
});

describe('the self-test itself', () => {
  it('flags unwrapped remote calls and accepts wrapped ones', () => {
    const src = [
      "const re = /\\(feat|fix\\)[^)]*/; const s = ')' + `a ${b(')')} c`; // withRetry(",
      'await withRetry(() => github.rest.pulls.get({ a: 1 }), logRetries(core));',
      'await github.rest.issues.createComment({ body });',
      'const all = await withRetry(() => github.paginate(github.rest.pulls.list, { state: "open" }));',
      "execFileSync('gh', args); await withRetry(() => execFileSync('gh', args));",
      '/* withRetry( */ await fetch(url);',
      'const x = await withRetry(async () => { const r = await fetch(url); return r; });',
    ].join('\n');
    assert.deepEqual(unwrappedJsCalls(src), [
      { line: 3, call: 'github.rest.issues.createComment(' },
      { line: 6, call: 'fetch(' },
      { line: 5, call: "execFileSync('gh" },
    ]);
  });

  it('flags shell remote commands outside retry_remote, ignoring comments and exemptions', () => {
    const src = [
      '# gh api /repos is documented here',
      'tag=$(retry_remote gh api /repos/x --jq .tag)',
      'gh pr merge 1 --squash',
      'git fetch origin --tags || true',
      'goreleaser release --clean # uses curl internally',
    ].join('\n');
    assert.deepEqual(
      unwrappedShellCalls(src, 'goreleaser release').map((f) => f.line),
      [3, 4],
    );
  });
});
