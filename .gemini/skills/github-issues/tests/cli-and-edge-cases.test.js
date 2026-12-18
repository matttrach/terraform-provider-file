import assert from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { sys } from '../scripts/auth.js';
import { getSkillRepoRoot, readQueryFile, tokenizeGraphql } from '../scripts/graphql_query.js';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const scriptsDir = path.resolve(testsDir, '..', 'scripts');
const fakeGithub = path.join(testsDir, 'fixtures', 'fake-github.js');
// Preload that makes console.log throw, as writing to a closed stdout can, so main() rejects
const THROWING_LOG = "data:text/javascript,console.log=()=>{throw new Error('stdout is closed')}";

/**
 * Runs a skill script in a child process. With `responses`, the fake-github preload answers the
 * gh token and GitHub API requests, so nothing reaches the network.
 * @param {string} script - File name in the scripts directory
 * @param {string[]} args
 * @param {{responses?: object[], preload?: string, cwd?: string}} [options]
 * @returns {{status: number|null, stdout: string, stderr: string}}
 */
function runScript(script, args, { responses, preload, cwd = testsDir } = {}) {
  const imports = [];
  if (responses) {
    imports.push(`--import=${fakeGithub}`);
  }
  if (preload) {
    imports.push(`--import=${preload}`);
  }
  const env = { ...process.env, FAKE_GITHUB_RESPONSES: JSON.stringify(responses ?? []) };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [...imports, path.join(scriptsDir, script), ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'issues-cli-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('tokenizeGraphql skips an escaped triple quote inside a block string', () => {
  assert.deepStrictEqual(tokenizeGraphql('"""a \\""" b"""'), [{ type: 'string' }]);
});

test('tokenizeGraphql rejects a string that runs into a line break', () => {
  assert.throws(() => tokenizeGraphql('"a\nb"'), /Unterminated string in the query/);
});

test('getSkillRepoRoot returns undefined when git fails or prints nothing', async (t) => {
  t.mock.method(sys, 'execFileAsync', async () => {
    throw new Error('not a git repository');
  });
  assert.strictEqual(await getSkillRepoRoot(), undefined);
  sys.execFileAsync.mock.restore();
  t.mock.method(sys, 'execFileAsync', async () => ({ stdout: '\n' }));
  assert.strictEqual(await getSkillRepoRoot(), undefined);
});

test('readQueryFile checks a repository listed twice only once', async (t) => {
  const repo = tempDir(t);
  fs.writeFileSync(path.join(repo, 'q.graphql'), '{ viewer { login } }');
  fs.writeFileSync(path.join(repo, '.aiexclude'), 'secret.graphql\n');
  // The same repository spelled through a symlink resolves to the same root
  const link = path.join(tempDir(t), 'link');
  fs.symlinkSync(repo, link);
  const policyChecks = t.mock.method(sys, 'execFileAsync', async () => ({ stdout: '' }));
  assert.strictEqual(
    await readQueryFile('q.graphql', { root: repo, cwd: repo, policyRoots: [repo, link] }),
    '{ viewer { login } }',
  );
  const lsFilesCalls = policyChecks.mock.calls.filter((call) => call.arguments[1].includes('ls-files'));
  assert.strictEqual(lsFilesCalls.length, 1);
  assert.strictEqual(lsFilesCalls[0].arguments[2].cwd, repo);
});

test('readQueryFile reports an .aiexclude it cannot access', async (t) => {
  const repo = tempDir(t);
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, 'q.graphql'), '{ viewer { login } }');
  // A symlink to itself fails with ELOOP, not ENOENT, so the policy cannot be read
  fs.symlinkSync('.aiexclude', path.join(repo, '.aiexclude'));
  await assert.rejects(readQueryFile('q.graphql', { root: repo, cwd: repo }), /Failed to access \.aiexclude policy/);
});

test('every script reports a rejected main() and exits 1', async (t) => {
  for (const script of ['auth.js', 'graphql_query.js', 'list_issues.js', 'list_projects.js', 'read_issue.js']) {
    await t.test(script, () => {
      const result = runScript(script, ['--help'], { preload: THROWING_LOG });
      assert.strictEqual(result.status, 1, result.stderr);
      assert.match(result.stderr, /❌ stdout is closed/);
    });
  }
});

test('graphql_query.js CLI', async (t) => {
  await t.test('rejects an unknown option', () => {
    const result = runScript('graphql_query.js', ['--bogus']);
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /❌ .*bogus/);
    assert.match(result.stderr, /Run with --help for usage\./);
  });

  await t.test('prints the response of a query', () => {
    const result = runScript('graphql_query.js', ['query { viewer { login } }'], {
      responses: [{ body: { data: { viewer: { login: 'octocat' } } } }],
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.deepStrictEqual(JSON.parse(result.stdout), { data: { viewer: { login: 'octocat' } } });
  });

  await t.test('reads the query from a file', (tt) => {
    const repo = tempDir(tt);
    execFileSync('git', ['init', '-q', repo]);
    fs.writeFileSync(path.join(repo, 'q.graphql'), 'query { viewer { login } }');
    const result = runScript('graphql_query.js', ['--query-file', 'q.graphql'], {
      cwd: repo,
      responses: [{ body: { data: { viewer: { login: 'octocat' } } } }],
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.deepStrictEqual(JSON.parse(result.stdout), { data: { viewer: { login: 'octocat' } } });
  });

  await t.test('prints partial data and exits 1 when the response has errors', () => {
    const body = { data: { viewer: null }, errors: [{ message: 'Field is broken' }] };
    const result = runScript('graphql_query.js', ['query { viewer { login } }'], { responses: [{ body }] });
    assert.strictEqual(result.status, 1);
    assert.deepStrictEqual(JSON.parse(result.stdout), body);
    assert.match(result.stderr, /❌ GraphQL errors: Field is broken/);
  });

  await t.test('prints the error body and its GraphQL errors when the request fails', () => {
    const body = { message: 'Bad credentials', errors: [{ message: 'Token rejected' }] };
    const result = runScript('graphql_query.js', ['query { viewer { login } }'], {
      responses: [{ status: 401, body }],
    });
    assert.strictEqual(result.status, 1);
    assert.deepStrictEqual(JSON.parse(result.stdout), body);
    assert.match(result.stderr, /❌ Token rejected/);
  });

  await t.test('rejects a mutation before sending anything', () => {
    const result = runScript('graphql_query.js', ['mutation { addStar(input: {}) { clientMutationId } }'], {
      responses: [],
    });
    assert.strictEqual(result.status, 1);
    assert.strictEqual(result.stdout, '');
    assert.match(result.stderr, /❌ Only read-only queries are allowed/);
  });
});

test('list_projects.js CLI', async (t) => {
  const project = {
    number: 3,
    title: 'Roadmap',
    url: 'https://github.com/orgs/acme/projects/3',
    closed: true,
    public: false,
    shortDescription: 'Plans',
    updatedAt: '2026-01-02T00:00:00Z',
    items: { totalCount: 4 },
  };
  const page = (nodes, login = 'acme') => ({
    body: {
      data: {
        repositoryOwner: {
          login,
          projectsV2: { totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes },
        },
      },
    },
  });

  await t.test('rejects an invalid limit', () => {
    const result = runScript('list_projects.js', ['--limit', '0']);
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /❌ Invalid --limit '0'/);
    assert.match(result.stderr, /Run with --help for usage\./);
  });

  await t.test('prints JSON', () => {
    const result = runScript('list_projects.js', ['--owner', 'acme', '--closed', '--json'], {
      responses: [page([project])],
    });
    assert.strictEqual(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.strictEqual(parsed.owner, 'acme');
    assert.deepStrictEqual(
      parsed.projects.map((p) => p.title),
      ['Roadmap'],
    );
  });

  await t.test('prints the projects and their warnings as text', () => {
    const result = runScript('list_projects.js', ['roadmap', '--owner', 'acme', '--closed'], {
      responses: [page([project, null])],
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /=== Projects owned by acme \(search: roadmap, including closed\) ===/);
    assert.match(result.stdout, /⚠️ {2}1 project\(s\) are hidden/);
    assert.match(result.stdout, /#3 {2}Roadmap {2}\(CLOSED, 4 items, private, updated /);
    assert.match(result.stdout, /Showing 1 project\(s\)\./);
  });

  await t.test('uses the owner of --repo and reports no projects', () => {
    const result = runScript('list_projects.js', ['-R', 'acme/widgets'], { responses: [page([])] });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /=== Projects owned by acme \(open\) ===/);
    assert.match(result.stdout, /No projects found\./);
  });

  await t.test('exits 1 when the owner does not exist', () => {
    const result = runScript('list_projects.js', ['--owner', 'ghost'], {
      responses: [{ body: { data: { repositoryOwner: null } } }],
    });
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /❌ Error listing projects: Owner 'ghost' not found/);
  });
});
