import assert from 'node:assert';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { simpleGit } from 'simple-git';
import {
  buildSearchArgs,
  DEFAULT_SEARCH_LIMIT,
  formatSearchResults,
  parseSearchArgs,
  parseSearchOutput,
  searchCommits,
  validateSearchOptions,
} from '../scripts/search_commits.js';

const execFileAsync = promisify(execFile);
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/search_commits.js');

const runGit = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

async function makeRepo() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'git-search-')));
  runGit(dir, 'init', '-q', '-b', 'feature');
  runGit(dir, 'config', 'user.name', 'Test');
  runGit(dir, 'config', 'user.email', 'test@example.com');
  runGit(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

async function commitFile(dir, file, content, message, author) {
  await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await fs.writeFile(path.join(dir, file), content);
  runGit(dir, 'add', '--', file);
  const args = ['commit', '-q', '--no-gpg-sign', '-m', message];
  if (author) {
    args.push(`--author=${author}`);
  }
  runGit(dir, ...args);
}

test('git skill - parseSearchArgs', async (t) => {
  await t.test('treats positionals as message patterns and collects paths after --', () => {
    const opts = parseSearchArgs(['fix', 'hook', '--', '-odd', 'docs/']);
    assert.deepStrictEqual(opts.grep, ['fix', 'hook']);
    assert.deepStrictEqual(opts.paths, ['-odd', 'docs/']);
  });

  await t.test('parses value flags in separate, = and attached forms', () => {
    const opts = parseSearchArgs([
      '-g',
      'a',
      '--grep=b',
      '-Sneedle',
      '--author',
      'alice',
      '--committer=bob',
      '--after',
      '2 weeks ago',
      '--before=2026-01-01',
      '-b',
      'release/v1.2',
      '-f',
      'main.go',
      '--file=internal/x.go',
      '-n',
      '7',
    ]);
    assert.deepStrictEqual(opts.grep, ['a', 'b']);
    assert.strictEqual(opts.pickaxe, 'needle');
    assert.strictEqual(opts.author, 'alice');
    assert.strictEqual(opts.committer, 'bob');
    assert.strictEqual(opts.since, '2 weeks ago');
    assert.strictEqual(opts.until, '2026-01-01');
    assert.strictEqual(opts.branch, 'release/v1.2');
    assert.deepStrictEqual(opts.paths, ['main.go', 'internal/x.go']);
    assert.strictEqual(opts.limit, 7);
    assert.strictEqual(parseSearchArgs(['-G', 'a=b']).diffRegex, 'a=b');
    assert.strictEqual(parseSearchArgs(['-S=x']).pickaxe, 'x');
  });

  await t.test('parses boolean flags', () => {
    const opts = parseSearchArgs([
      'x',
      '-i',
      '-E',
      '--all-match',
      '--invert-grep',
      '--all',
      '--files',
      '--body',
      '--json',
    ]);
    assert.strictEqual(opts.ignoreCase, true);
    assert.strictEqual(opts.extendedRegexp, true);
    assert.strictEqual(opts.allMatch, true);
    assert.strictEqual(opts.invertGrep, true);
    assert.strictEqual(opts.allRefs, true);
    assert.strictEqual(opts.includeFiles, true);
    assert.strictEqual(opts.showBody, true);
    assert.strictEqual(opts.json, true);
  });

  await t.test('keeps a pattern that looks like a flag when given as a value', () => {
    assert.deepStrictEqual(parseSearchArgs(['--grep', '--not-a-flag']).grep, ['--not-a-flag']);
  });

  await t.test('rejects unknown flags, missing values, and bad limits', () => {
    assert.throws(() => parseSearchArgs(['--bogus']), /Unknown option: --bogus/);
    assert.throws(() => parseSearchArgs(['-n']), /requires a value/);
    assert.throws(() => parseSearchArgs(['--grep=']), /requires a value/);
    assert.throws(() => parseSearchArgs(['-n', '0']), /positive integer/);
    assert.throws(() => parseSearchArgs(['-n', 'ten']), /positive integer/);
  });

  await t.test('returns early on help, before validating later arguments', () => {
    assert.strictEqual(parseSearchArgs(['-h', '--bogus']).help, true);
    assert.strictEqual(parseSearchArgs(['x', '--help', '-n']).help, true);
    assert.throws(() => parseSearchArgs(['--bogus', '-h']), /Unknown option/);
  });
});

test('git skill - validateSearchOptions', async (t) => {
  await t.test('requires a search criterion', () => {
    assert.throws(() => validateSearchOptions({}), /At least one search criterion/);
    assert.throws(() => validateSearchOptions({ grep: [], paths: ['a'] }), /At least one search criterion/);
    for (const opts of [
      { grep: ['x'] },
      { pickaxe: 'x' },
      { diffRegex: 'x' },
      { author: 'x' },
      { committer: 'x' },
      { since: 'yesterday' },
      { until: 'today' },
    ]) {
      assert.doesNotThrow(() => validateSearchOptions(opts), JSON.stringify(opts));
    }
  });

  await t.test('rejects conflicting or ineffective combinations', () => {
    assert.throws(() => validateSearchOptions({ pickaxe: 'a', diffRegex: 'b' }), /-S and -G/);
    assert.throws(() => validateSearchOptions({ grep: ['a'], fixedStrings: true, extendedRegexp: true }), /-F and -E/);
    assert.throws(() => validateSearchOptions({ grep: ['a'], branch: 'main', allRefs: true }), /--branch and --all/);
    assert.throws(() => validateSearchOptions({ grep: ['a'], branch: '--output=x' }), /Invalid branch/);
    assert.throws(() => validateSearchOptions({ author: 'a', allMatch: true }), /--all-match requires/);
    assert.throws(() => validateSearchOptions({ author: 'a', invertGrep: true }), /--invert-grep requires/);
    assert.throws(() => validateSearchOptions({ grep: ['a'], limit: 0 }), /positive integer/);
  });
});

test('git skill - buildSearchArgs', async (t) => {
  await t.test('attaches every user value to its flag and ends with --', () => {
    const args = buildSearchArgs({
      grep: ['-x'],
      pickaxe: '-y',
      author: '-a',
      since: '1 week ago',
      ignoreCase: true,
      fixedStrings: true,
      allMatch: true,
      includeFiles: true,
      branch: 'feature',
      paths: ['-p'],
      limit: 3,
    });
    assert.deepStrictEqual(args.slice(0, 5), ['-c', 'core.quotepath=false', 'log', '--no-color', '--max-count=3']);
    assert.ok(args[5].startsWith('--format='));
    assert.deepStrictEqual(args.slice(6), [
      '--grep=-x',
      '--author=-a',
      '--since=1 week ago',
      '-S-y',
      '--regexp-ignore-case',
      '--fixed-strings',
      '--all-match',
      '--name-only',
      'feature',
      '--',
      '-p',
    ]);
  });

  await t.test('uses the default limit and --all', () => {
    const args = buildSearchArgs({ diffRegex: 'x', allRefs: true });
    assert.ok(args.includes(`--max-count=${DEFAULT_SEARCH_LIMIT}`));
    assert.deepStrictEqual(args.slice(-3), ['-Gx', '--all', '--']);
  });
});

test('git skill - parseSearchOutput and formatSearchResults', async (t) => {
  const F = '\x1f';
  const R = '\x1e';
  const raw =
    `${R}aaaa1111${F}aaaa111${F}Alice${F}a@x${F}2026-01-02T03:04:05+00:00${F}fix: one${F}body line 1\nbody line 2\n${F}\n\nsrc/a.go\nsrc/b.go\n` +
    `${R}bbbb2222${F}bbbb222${F}Bob${F}b@x${F}2026-01-01T00:00:00+00:00${F}feat: two${F}${F}\n`;

  await t.test('parses fields, body, and files', () => {
    const commits = parseSearchOutput(raw, true);
    assert.strictEqual(commits.length, 2);
    assert.deepStrictEqual(commits[0], {
      hash: 'aaaa1111',
      shortHash: 'aaaa111',
      author: 'Alice',
      email: 'a@x',
      date: '2026-01-02T03:04:05+00:00',
      subject: 'fix: one',
      body: 'body line 1\nbody line 2',
      files: ['src/a.go', 'src/b.go'],
    });
    assert.deepStrictEqual(commits[1].files, []);
    assert.strictEqual(parseSearchOutput(raw).at(0).files, undefined);
    assert.deepStrictEqual(parseSearchOutput(''), []);
  });

  await t.test('formats text output with optional body, files, and a limit note', () => {
    const commits = parseSearchOutput(raw, true);
    const text = formatSearchResults(commits, { grep: ['fix'], showBody: true, limit: 2 });
    assert.match(text, /^=== 2 commit\(s\) matching message ~ "fix"; ref: HEAD ===/);
    assert.match(text, /\naaaa111 2026-01-02 Alice: fix: one\n {4}body line 1\n {4}body line 2\n {4}src\/a\.go\n/);
    assert.match(text, /Raise -n\/--limit/);
    assert.doesNotMatch(formatSearchResults(commits, { grep: ['fix'] }), /body line|Raise/);
  });
});

test('git skill - searchCommits against a real repository', async (t) => {
  const dir = await makeRepo();
  const git = simpleGit(dir);
  try {
    await commitFile(dir, 'a.txt', 'alpha\n', 'feat: add alpha', 'Alice <alice@example.com>');
    await commitFile(dir, 'docs/b.md', 'beta NEEDLE\n', 'docs: add beta\n\nMentions the Widget in the body.');
    await commitFile(dir, 'a.txt', 'alpha\ngamma\n', 'fix: gamma handling');
    runGit(dir, 'branch', 'side', 'HEAD~1');
    runGit(dir, 'switch', '-q', 'side');
    await commitFile(dir, 'side.txt', 'side\n', 'fix: side branch only');
    runGit(dir, 'switch', '-q', 'feature');

    await t.test('matches subject and body, case-insensitively with -i', async () => {
      const subj = await searchCommits({ git, grep: ['gamma'] });
      assert.deepStrictEqual(
        subj.map((c) => c.subject),
        ['fix: gamma handling'],
      );
      assert.strictEqual((await searchCommits({ git, grep: ['widget'] })).length, 0);
      const body = await searchCommits({ git, grep: ['widget'], ignoreCase: true });
      assert.deepStrictEqual(
        body.map((c) => c.subject),
        ['docs: add beta'],
      );
      assert.match(body[0].body, /Widget/);
    });

    await t.test('ORs patterns by default and ANDs them with allMatch', async () => {
      assert.strictEqual((await searchCommits({ git, grep: ['alpha', 'gamma'] })).length, 2);
      assert.strictEqual((await searchCommits({ git, grep: ['fix', 'gamma'], allMatch: true })).length, 1);
    });

    await t.test('supports pickaxe, diff regex, author, paths, and files', async () => {
      const pick = await searchCommits({ git, pickaxe: 'NEEDLE', includeFiles: true });
      assert.deepStrictEqual(
        pick.map((c) => [c.subject, c.files]),
        [['docs: add beta', ['docs/b.md']]],
      );
      const regex = await searchCommits({ git, diffRegex: '^gam+a$' });
      assert.deepStrictEqual(
        regex.map((c) => c.subject),
        ['fix: gamma handling'],
      );
      const author = await searchCommits({ git, author: 'alice@' });
      assert.deepStrictEqual(
        author.map((c) => [c.subject, c.author, c.email]),
        [['feat: add alpha', 'Alice', 'alice@example.com']],
      );
      const scoped = await searchCommits({ git, grep: ['a'], paths: ['docs'] });
      assert.deepStrictEqual(
        scoped.map((c) => c.subject),
        ['docs: add beta'],
      );
    });

    await t.test('scopes to a branch or all refs and honors the limit', async () => {
      assert.strictEqual((await searchCommits({ git, grep: ['side branch'] })).length, 0);
      assert.strictEqual((await searchCommits({ git, grep: ['side branch'], branch: 'side' })).length, 1);
      assert.strictEqual((await searchCommits({ git, grep: ['side branch'], allRefs: true })).length, 1);
      assert.strictEqual((await searchCommits({ git, grep: ['fix'], allRefs: true, limit: 1 })).length, 1);
    });

    await t.test('reports unknown refs and invalid regexes instead of returning nothing', async () => {
      await assert.rejects(searchCommits({ git, grep: ['x'], branch: 'nope' }), /Unknown branch or ref 'nope'/);
      await assert.rejects(searchCommits({ git, diffRegex: '(' }), /regex|parenthes/i);
    });

    await t.test('CLI prints matches and fails with a non-zero exit on bad input', async () => {
      const { stdout } = await execFileAsync('node', [SCRIPT, 'gamma'], { cwd: dir });
      assert.match(
        stdout,
        /=== 1 commit\(s\) matching message ~ "gamma"; ref: HEAD ===\n[0-9a-f]+ \S+ Test: fix: gamma/,
      );
      const json = JSON.parse((await execFileAsync('node', [SCRIPT, '-S', 'NEEDLE', '--json'], { cwd: dir })).stdout);
      assert.strictEqual(json[0].subject, 'docs: add beta');
      const none = await execFileAsync('node', [SCRIPT, 'zzz-no-match'], { cwd: dir });
      assert.match(none.stdout, /No commits found matching message ~ "zzz-no-match"/);
      await assert.rejects(execFileAsync('node', [SCRIPT], { cwd: dir }), (err) => {
        assert.strictEqual(err.code, 1);
        assert.match(err.stderr, /At least one search criterion/);
        return true;
      });
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('git skill - searchCommits in a repository without commits', async () => {
  const dir = await makeRepo();
  try {
    assert.deepStrictEqual(await searchCommits({ git: simpleGit(dir), grep: ['x'] }), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
