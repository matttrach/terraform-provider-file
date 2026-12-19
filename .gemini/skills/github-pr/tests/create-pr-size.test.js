import assert from 'node:assert';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { sys } from '../scripts/auth.js';
import { summarize } from '../scripts/check_pr_size.js';
import {
  enforcePrSize,
  findRemoteFor,
  parseCreateArgs,
  parseGitHubRemoteUrl,
  remoteBranchTip,
  run as createMain,
} from '../scripts/create_pr.js';

const execFileAsync = promisify(execFile);
const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

function sampleReport(overrides = {}) {
  return {
    base: 'origin/main',
    head: 'HEAD',
    mergeBase: '0123456789abcdef0123',
    ...summarize([{ path: '.gemini/a.js', added: 1, deleted: 0, binary: false }], new Set()),
    ...overrides,
  };
}

function capture() {
  const out = [];
  const err = [];
  return { out, err, log: (s) => out.push(s), error: (s) => err.push(s) };
}

async function spawnScript(script, args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout, stderr: err.stderr };
  }
}

test('create_pr.js: parseCreateArgs accepts --allow-large', () => {
  assert.strictEqual(parseCreateArgs(['-t', 'feat: x', '--allow-large']).allowLarge, true);
  assert.strictEqual(parseCreateArgs(['-t', 'feat: x']).allowLarge, undefined);
  // With --title set, positional arguments become the body.
  assert.strictEqual(parseCreateArgs(['-t', 'feat: x', 'para 1', 'para 2']).body, 'para 1\n\npara 2');
});

test('create_pr.js: enforcePrSize', async (t) => {
  await t.test('within the limit: prints the report and continues', async () => {
    const io = capture();
    const seen = [];
    const check = async (opts) => {
      seen.push(opts);
      return sampleReport();
    };
    assert.strictEqual(await enforcePrSize({ base: 'main', check, error: io.error }), true);
    assert.deepStrictEqual(seen, [{ base: 'origin/main', head: 'HEAD' }]);
    assert.match(io.err[0], /✅ Within the hard limit/);
  });

  await t.test('measures the base on the target remote and the head at its tip on GitHub', async () => {
    const seen = [];
    const lookups = [];
    const tips = [];
    const check = async (opts) => {
      seen.push(opts);
      return sampleReport();
    };
    const findRemote = async (query) => {
      lookups.push(query);
      return { me: 'origin', rancher: 'upstream' }[query.owner] ?? '';
    };
    const remoteTip = async (remote, branch, opts) => {
      tips.push(`${remote}/${branch}${opts?.push ? ' (push)' : ''}`);
      return `sha-${branch}`;
    };
    const common = { check, findRemote, remoteTip, error: () => {} };
    const target = { owner: 'rancher', repo: 'tpf' };
    await enforcePrSize({ base: 'release/v1', head: 'me:feat', ...target, ...common });
    await enforcePrSize({ base: 'main', head: 'feat2', headOwner: 'me', ...target, ...common });
    await enforcePrSize({ base: 'main', head: 'feat3', ...target, ...common });
    await enforcePrSize({ base: 'main', head: 'feat4', ...common });
    // Both ends are live tips on GitHub when the target repository is known.
    assert.deepStrictEqual(seen, [
      { base: 'sha-release/v1', head: 'sha-feat' },
      { base: 'sha-main', head: 'sha-feat2' },
      { base: 'sha-main', head: 'sha-feat3' },
      { base: 'origin/main', head: 'feat4' },
    ]);
    assert.deepStrictEqual(tips, [
      'upstream/release/v1',
      'origin/feat (push)',
      'upstream/main',
      'origin/feat2 (push)',
      'upstream/main',
      'upstream/feat3 (push)',
    ]);
    const baseLookup = target;
    // A head of the target owner must be in the target repository; other owners prefer its name.
    const headLookups = (owner, key = 'prefer') => [
      { owner, [key]: 'tpf', push: true },
      { owner, [key]: 'tpf' },
    ];
    assert.deepStrictEqual(lookups, [
      baseLookup,
      ...headLookups('me'),
      baseLookup,
      ...headLookups('me'),
      baseLookup,
      ...headLookups('rancher', 'repo'),
    ]);
  });

  await t.test('reports the base by name although it measures its live tip', async () => {
    const io = capture();
    const findRemote = async () => 'upstream';
    const remoteTip = async () => 'sha';
    const params = { base: 'main', owner: 'o', repo: 'r', check: async () => sampleReport(), findRemote, remoteTip };
    assert.strictEqual(await enforcePrSize({ ...params, error: io.error }), true);
    assert.match(io.err[0], /^PR size against upstream\/main /);
  });

  await t.test('refuses when the base branch is not on GitHub', async () => {
    const io = capture();
    const params = { base: 'gone', owner: 'o', repo: 'r', findRemote: async () => 'upstream' };
    assert.strictEqual(await enforcePrSize({ ...params, remoteTip: async () => '', error: io.error }), false);
    assert.match(io.err[0], /upstream has no branch gone on GitHub; push or fetch it before creating the PR/);
  });

  await t.test('reads the target base through origin when no remote fetches from it', async () => {
    const io = capture();
    const tips = [];
    const remoteTip = async (remote, branch, opts) => {
      tips.push([remote, branch, opts]);
      return branch === 'main' ? 'sha' : '';
    };
    const params = { owner: 'o', repo: 'r', check: async () => sampleReport(), findRemote: async () => '', remoteTip };
    assert.strictEqual(await enforcePrSize({ ...params, base: 'main', error: io.error }), true);
    assert.match(io.err[0], /^PR size against o\/r:main /);
    assert.strictEqual(await enforcePrSize({ ...params, base: "it's;gone", error: io.error }), false);
    assert.match(io.err[1], /against o\/r:it's;gone: o\/r has no branch it's;gone on GitHub/);
    // fetch.js origin only has the target's commit once the fork is synced; odd names are quoted.
    assert.match(io.err[1], /\(node \S+sync-fork\.js 'it'\\''s;gone'; node \S+fetch\.js origin 'it'\\''s;gone'\)/);
    assert.match(io.err[1], /\nIf origin is not a fork of o\/r or lacks it's;gone, add and fetch a remote for it\.$/);
    assert.deepStrictEqual(tips[0], ['origin', 'main', { repoOf: 'o/r' }]);
  });

  await t.test('refuses a head that is not on GitHub or has no remote', async () => {
    let checked = false;
    const check = async () => {
      checked = true;
      return sampleReport();
    };
    const attempt = async (findRemote, remoteTip) => {
      const io = capture();
      const params = { base: 'main', head: 'ghost:feat', check, findRemote, remoteTip, error: io.error };
      assert.strictEqual(await enforcePrSize(params), false);
      return io.err[0];
    };
    const noRemote = await attempt(
      async () => '',
      async () => 'sha',
    );
    assert.match(noRemote, /no git remote pushes to a GitHub repository of ghost, so the PR head cannot be measured/);
    const notPushed = await attempt(
      async () => 'fork',
      async () => '',
    );
    assert.match(notPushed, /fork has no branch feat on GitHub; push or fetch it before creating the PR/);
    assert.strictEqual(checked, false);
  });

  await t.test('mixed concerns: warns and continues', async () => {
    const io = capture();
    const check = async () => sampleReport({ mixed: true, concerns: ['provider', 'CI'] });
    assert.strictEqual(await enforcePrSize({ base: 'main', check, error: io.error }), true);
    assert.match(io.err[0], /⚠️ Mixes concerns \(provider, CI\)/);
  });

  await t.test('over the limit: refuses and says to split into a stack', async () => {
    const io = capture();
    const check = async () => sampleReport({ overLimit: ['1200 changed lines > 1000'] });
    assert.strictEqual(await enforcePrSize({ base: 'main', check, error: io.error }), false);
    assert.match(io.err[1], /Refusing to create the PR.*Split the branch into a stack.*--allow-large/s);
  });

  await t.test('over the limit with --allow-large: continues with a warning', async () => {
    const io = capture();
    const check = async () => sampleReport({ overLimit: ['1200 changed lines > 1000'] });
    assert.strictEqual(await enforcePrSize({ base: 'main', allowLarge: true, check, error: io.error }), true);
    assert.match(io.err[1], /Creating the PR anyway because --allow-large/);
  });

  await t.test('a failed check refuses unless --allow-large', async () => {
    const check = async () => {
      throw new Error('no merge base');
    };
    const io = capture();
    assert.strictEqual(await enforcePrSize({ base: 'main', check, error: io.error }), false);
    assert.match(io.err[0], /Could not check the PR size against origin\/main: no merge base/);
    assert.match(io.err[0], /Fetch the branches \(node \.gemini\/skills\/git\/scripts\/fetch\.js origin main\)/);

    const io2 = capture();
    assert.strictEqual(await enforcePrSize({ base: 'main', allowLarge: true, check, error: io2.error }), true);
    assert.match(io2.err[0], /Could not check the PR size \(no merge base\); continuing/);

    const io3 = capture();
    const findRemote = async () => 'origin';
    const remoteTip = async () => 'abc123';
    assert.strictEqual(
      await enforcePrSize({ base: 'main', head: 'me:feat', check, findRemote, remoteTip, error: io3.error }),
      false,
    );
    assert.match(io3.err[0], /fetch\.js origin main; node \.gemini\/skills\/git\/scripts\/fetch\.js origin feat\)/);

    // A remote that fetches from upstream and pushes to the fork: the hint names the remote that
    // fetches from the fork, or leaves the head out when no remote does.
    const split = (fetchLookup) => async (query) => (query.push ? 'split' : fetchLookup());
    const hintFor = async (fetchLookup) => {
      const out = capture();
      const params = { base: 'main', head: 'me:feat', check, remoteTip, error: out.error };
      assert.strictEqual(await enforcePrSize({ ...params, findRemote: split(fetchLookup) }), false);
      return out.err[0];
    };
    assert.match(await hintFor(async () => 'fork'), /fetch\.js origin main; node \S+fetch\.js fork feat\)/);
    const ambiguous = await hintFor(async () => {
      throw new Error('several git remotes');
    });
    assert.match(ambiguous, /\(node \S+fetch\.js origin main\)/);

    const io4 = capture();
    const broken = async () => {
      throw new Error('not a git repository');
    };
    const args = { base: 'main', owner: 'o', repo: 'r', check, findRemote: broken, error: io4.error };
    assert.strictEqual(await enforcePrSize(args), false);
    assert.deepStrictEqual(io4.err, ['❌ Could not check the PR size against origin/main: not a git repository']);
  });

  await t.test('defaults to the real check and console.error', async (t2) => {
    const errors = t2.mock.method(console, 'error', () => {});
    // An option-like head fails validation before git runs, so this stays hermetic.
    assert.strictEqual(await enforcePrSize({ base: 'main', head: '-x' }), false);
    assert.strictEqual(errors.mock.callCount(), 1);
    assert.match(errors.mock.calls[0].arguments[0], /Invalid ref '-x'/);
  });
});

test('create_pr.js: parseGitHubRemoteUrl', () => {
  const expected = { owner: 'me', repo: 'tpf' };
  for (const url of [
    'https://github.com/me/tpf.git',
    'https://user@github.com/me/tpf/\n',
    'http://www.github.com/me/tpf',
    'git@github.com:me/tpf.git',
    'github.com:me/tpf',
    'ssh://git@github.com/me/tpf',
    'ssh://git@ssh.github.com:443/me/tpf.git',
    'git://github.com/me/tpf',
    'git+ssh://git@GitHub.com/me/tpf',
  ]) {
    assert.deepStrictEqual(parseGitHubRemoteUrl(url), expected, url);
  }
  for (const url of [
    'https://gitlab.com/me/tpf.git',
    'git@gitlab.com:me/tpf',
    'https://github.com.evil.example/me/tpf',
    'https://notgithub.com/me/tpf',
    'evil.example:x@github.com/me/tpf',
    'https://github.com/me',
    'file://github.com/me/tpf',
    'github.com/me/tpf',
    'git@github.com:443/me/tpf',
    '/srv/git/me/tpf.git',
    'bare.git',
  ]) {
    assert.strictEqual(parseGitHubRemoteUrl(url), null, url);
  }
});

test('create_pr.js: findRemoteFor', async (t) => {
  const remotes = {
    fork: 'git@github.com:me/terraform-provider-file.git',
    origin: 'https://github.com/me/tpf/',
    mirror: 'https://github.com/rancher/terraform-provider-file',
    upstream: 'https://github.com/Rancher/terraform-provider-file.git',
    gitlab: 'https://gitlab.com/someone/x.git',
    split: 'https://github.com/rancher/terraform-provider-file',
    bare: 'bare.git',
  };
  const pushUrls = { split: 'ssh://git@ssh.github.com:443/other/terraform-provider-file.git' };
  const fakeGit = (urls) => async (args) => {
    if (args.length === 1) {
      return `${Object.keys(urls).join('\n')}\n`;
    }
    const name = args.at(-1);
    return `${(args.includes('--push') && pushUrls[name]) || urls[name]}\n`;
  };
  const git = fakeGit(remotes);

  await t.test('matches the owner and repository, trying upstream and origin first', async () => {
    assert.strictEqual(await findRemoteFor({ owner: 'rancher', repo: 'terraform-provider-file', git }), 'upstream');
    assert.strictEqual(await findRemoteFor({ owner: 'rancher', git }), 'upstream');
    assert.strictEqual(await findRemoteFor({ owner: 'me', repo: 'tpf', git }), 'origin');
    assert.strictEqual(await findRemoteFor({ owner: 'me', prefer: 'terraform-provider-file', git }), 'fork');
  });

  await t.test('ignores remotes that are not on github.com', async () => {
    assert.strictEqual(await findRemoteFor({ owner: 'someone', prefer: 'x', git }), '');
    assert.strictEqual(await findRemoteFor({ owner: 'someone', repo: 'x', git }), '');
  });

  await t.test('matches push URLs for the head and fetch URLs otherwise', async () => {
    assert.strictEqual(
      await findRemoteFor({ owner: 'other', prefer: 'terraform-provider-file', push: true, git }),
      'split',
    );
    assert.strictEqual(await findRemoteFor({ owner: 'other', git }), '');
    // Remotes without a separate push URL push where they fetch from.
    assert.strictEqual(await findRemoteFor({ owner: 'me', repo: 'tpf', push: true, git }), 'origin');
  });

  await t.test('refuses to guess between repositories of the same owner', async () => {
    const message = /several git remotes point at different repositories of me \(origin, fork\)/;
    await assert.rejects(findRemoteFor({ owner: 'me', git }), message);
    await assert.rejects(findRemoteFor({ owner: 'me', prefer: 'other', git }), message);
  });

  await t.test('runs git through sys.execFileAsync by default', async (t2) => {
    const calls = [];
    t2.mock.method(sys, 'execFileAsync', async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { stdout: args.length === 1 ? 'origin\n' : 'https://github.com/me/r.git\n' };
    });
    assert.strictEqual(await findRemoteFor({ owner: 'me' }), 'origin');
    assert.deepStrictEqual(calls, [
      ['git', 'remote'],
      ['git', 'remote', 'get-url', 'origin'],
    ]);
  });
});

test('create_pr.js: remoteBranchTip', async (t) => {
  const calls = [];
  const replies = [
    () => {
      throw Object.assign(new Error('Command failed'), { stderr: 'fatal: Connection reset by peer' });
    },
    () => ({ stdout: 'abc123\trefs/heads/feat\n' }),
    () => ({ stdout: '' }),
  ];
  const pushUrl = 'git@github.com:me/tpf.git';
  t.mock.method(sys, 'execFileAsync', async (cmd, args, opts) => {
    if (args[0] === 'remote') {
      calls.push({ argv: [cmd, ...args] });
      return { stdout: `${pushUrl}\n` };
    }
    calls.push({ argv: [cmd, ...args], prompt: opts.env.GIT_TERMINAL_PROMPT, timeout: opts.timeout });
    return replies[calls.filter((c) => c.argv[1] === 'ls-remote').length - 1]();
  });
  const retry = { sleep: async () => {} };
  assert.strictEqual(await remoteBranchTip('origin', 'feat', { push: true, retry }), 'abc123');
  // The head is read from the push URL, where it was pushed; the base from the fetch URL.
  assert.deepStrictEqual(calls.slice(0, 2), [
    { argv: ['git', 'remote', 'get-url', '--push', 'origin'] },
    { argv: ['git', 'ls-remote', pushUrl, 'refs/heads/feat'], prompt: '0', timeout: 60000 },
  ]);
  assert.strictEqual(await remoteBranchTip('upstream', 'gone'), '');
  assert.deepStrictEqual(calls.at(-1).argv, ['git', 'ls-remote', 'upstream', 'refs/heads/gone']);
  // The transient failure was retried once: 1 URL lookup and 3 ls-remote calls.
  assert.strictEqual(calls.length, 4);
});

test('create_pr.js: remoteBranchTip reads another repository through a remote URL', async (t) => {
  const urls = {
    origin: 'https://me:tok@github.com/me/tpf/',
    fork: 'git@github.com:me/tpf.git',
    lab: 'https://gitlab.com/me/tpf',
  };
  const targets = [];
  t.mock.method(sys, 'execFileAsync', async (_cmd, args) => {
    if (args[0] === 'remote') {
      return { stdout: `${urls[args.at(-1)]}\n` };
    }
    targets.push(args[1]);
    return { stdout: 'sha\trefs/heads/main\n' };
  });
  assert.strictEqual(await remoteBranchTip('origin', 'main', { repoOf: 'o/r' }), 'sha');
  await remoteBranchTip('fork', 'main', { repoOf: 'o/r' });
  assert.deepStrictEqual(targets, ['https://me:tok@github.com/o/r.git', 'git@github.com:o/r.git']);
  await assert.rejects(remoteBranchTip('lab', 'main', { repoOf: 'o/r' }), /lab is not a GitHub repository/);
});

test('create_pr.js: remoteBranchTip keeps credentials out of errors', async (t) => {
  const url = 'https://me:ghp_secret@github.com/me/tpf.git';
  const failures = [
    Object.assign(new Error(`Command failed: git ls-remote ${url}`), {
      cmd: `git ls-remote ${url} refs/heads/feat`,
      stderr: `fatal: '${url}' not found\n`,
    }),
    new Error(`Command failed: git ls-remote ${url} refs/heads/feat`),
  ];
  t.mock.method(sys, 'execFileAsync', async (_cmd, args) => {
    if (args[0] === 'remote') {
      return { stdout: url };
    }
    throw failures.shift();
  });
  const retry = { maxAttempts: 1 };
  const first = remoteBranchTip('origin', 'feat', { push: true, retry });
  await assert.rejects(first, (err) => {
    assert.strictEqual(
      err.message,
      "git ls-remote origin failed: fatal: 'https://***@github.com/me/tpf.git' not found",
    );
    // The attached cause is scrubbed too.
    const { message, stack, cmd, stderr } = err.cause;
    assert.ok(![message, stack, cmd, stderr].some((text) => text.includes('ghp_secret')));
    return true;
  });
  const second = remoteBranchTip('origin', 'feat', { push: true, retry });
  await assert.rejects(
    second,
    (err) => !err.message.includes('ghp_secret') && /\/\/\*\*\*@github\.com/.test(err.message),
  );
});

function createDeps(overrides = {}) {
  const io = capture();
  const calls = { create: [], headOwner: [] };
  const deps = {
    log: io.log,
    error: io.error,
    checkSize: async () => sampleReport(),
    // origin is the GitHub fork of `me`; no remote fetches from the target, so its base is read through origin.
    findRemote: async ({ owner }) => (owner === 'me' ? 'origin' : ''),
    remoteTip: async () => 'tip-sha',
    octokitFactory: async () => ({ fake: true }),
    repoDetails: async () => ({ owner: 'rancher', repo: 'terraform-provider-file' }),
    currentBranch: async () => 'feat',
    headOwnerOf: async (head, opts) => {
      calls.headOwner.push([head, opts]);
      return 'me';
    },
    commitTitle: async () => 'feat: from commit',
    commitBody: async () => 'body from commit',
    create: async (params) => {
      calls.create.push(params);
      return {
        number: 7,
        title: params.title,
        html_url: 'https://github.com/rancher/terraform-provider-file/pull/7',
        base: { ref: 'main' },
        head: { label: 'me:feat' },
        draft: true,
      };
    },
    ...overrides,
  };
  return { deps, io, calls };
}

test('create_pr.js: main', async (t) => {
  await t.test('help and parse errors', async () => {
    const { deps, io } = createDeps();
    assert.strictEqual(await createMain(['-h'], deps), 0);
    assert.match(io.out[0], /--allow-large/);
    assert.strictEqual(await createMain(['--nope'], deps), 1);
    assert.match(io.err[0], /Unknown option '--nope'/);
  });

  await t.test('refuses an oversized branch before any GitHub call', async () => {
    let octokitCalls = 0;
    const { deps, io, calls } = createDeps({
      checkSize: async () => sampleReport({ overLimit: ['30 files > 25'] }),
      octokitFactory: async () => {
        octokitCalls += 1;
        return {};
      },
    });
    assert.strictEqual(await createMain(['-t', 'feat: x'], deps), 1);
    assert.strictEqual(octokitCalls, 0);
    assert.strictEqual(calls.create.length, 0);
    assert.match(io.err.join('\n'), /Refusing to create the PR/);
  });

  await t.test('checks the base on the target remote and the pushed head tip', async () => {
    const seen = [];
    const lookups = [];
    const tips = [];
    const { deps, calls } = createDeps({
      findRemote: async (query) => {
        lookups.push(query);
        return { o: 'upstream', me: 'origin' }[query.owner] ?? '';
      },
      remoteTip: async (remote, branch, opts) => {
        tips.push([remote, branch, opts]);
        return `${branch}-sha`;
      },
      currentBranch: async () => ' feat ',
      checkSize: async (opts) => {
        seen.push(opts);
        return sampleReport();
      },
    });
    assert.strictEqual(await createMain(['-t', 'x', '-r', 'o/r', '--base', ' dev '], deps), 0);
    assert.deepStrictEqual(seen, [{ base: 'dev-sha', head: 'feat-sha' }]);
    assert.deepStrictEqual(lookups, [
      { owner: 'o', repo: 'r' },
      { owner: 'me', prefer: 'r', push: true },
      { owner: 'me', prefer: 'r' },
    ]);
    assert.deepStrictEqual(tips, [
      ['upstream', 'dev', undefined],
      ['origin', 'feat', { push: true }],
    ]);
    assert.strictEqual(calls.create.length, 1);
  });

  await t.test('--allow-large creates an oversized PR', async () => {
    const { deps, io, calls } = createDeps({
      checkSize: async () => sampleReport({ overLimit: ['30 files > 25'] }),
    });
    assert.strictEqual(await createMain(['-t', 'feat: x', '--allow-large'], deps), 0);
    assert.strictEqual(calls.create.length, 1);
    assert.match(io.err.join('\n'), /--allow-large was passed/);
  });

  await t.test('defaults: repo, title, body and head from git; human output', async () => {
    const { deps, io, calls } = createDeps();
    assert.strictEqual(await createMain([], deps), 0);
    assert.deepStrictEqual(calls.create[0], {
      octokit: { fake: true },
      owner: 'rancher',
      repo: 'terraform-provider-file',
      title: 'feat: from commit',
      body: 'body from commit',
      head: 'feat',
      headOwner: 'me',
      base: 'main',
      draft: undefined,
    });
    assert.deepStrictEqual(calls.headOwner, [['feat', { targetOwner: 'rancher' }]]);
    const out = io.out.join('\n');
    assert.match(out, /Successfully created Pull Request #7: feat: from commit/);
    assert.match(out, /Base: {2}main/);
    assert.match(out, /Head: {2}me:feat/);
    assert.match(out, /Draft: Yes/);
  });

  await t.test('explicit options and JSON output', async () => {
    const { deps, io, calls } = createDeps();
    const args = ['-t', 'feat: x', '-b', '', '--head', 'me:feat', '--base', 'dev', '-r', 'o/r', '-d', '--json'];
    assert.strictEqual(await createMain(args, deps), 0);
    assert.strictEqual(calls.create[0].owner, 'o');
    assert.strictEqual(calls.create[0].repo, 'r');
    assert.strictEqual(calls.create[0].body, '');
    assert.strictEqual(calls.create[0].headOwner, '');
    assert.strictEqual(calls.create[0].base, 'dev');
    assert.strictEqual(calls.create[0].draft, true);
    assert.strictEqual(calls.headOwner.length, 0);
    assert.strictEqual(JSON.parse(io.out[0]).number, 7);
  });

  await t.test('human output fallbacks when GitHub omits base and head', async () => {
    const minimal = async () => ({ number: 8, title: 't', html_url: 'u', draft: false });
    const run = async (args, currentBranch = async () => 'feat') => {
      const { deps, io } = createDeps({ create: minimal, currentBranch });
      assert.strictEqual(await createMain(args, deps), 0);
      return io.out.join('\n');
    };
    const withBase = await run(['-t', 'x', '--base', 'dev']);
    assert.match(withBase, /Base: {2}dev/);
    assert.match(withBase, /Head: {2}feat/);
    assert.match(withBase, /Draft: No/);
    const noBase = await run(['-t', 'x'], async () => '');
    assert.match(noBase, /Base: {2}main/);

    const { deps, io } = createDeps({
      create: async () => ({ number: 9, title: 't', html_url: 'u', head: { ref: 'feat-ref' } }),
    });
    await createMain(['-t', 'x'], deps);
    assert.match(io.out.join('\n'), /Head: {2}feat-ref/);
  });

  await t.test('missing title and create failures exit 1', async () => {
    const { deps, io } = createDeps({ commitTitle: async () => '' });
    assert.strictEqual(await createMain([], deps), 1);
    assert.match(io.err.at(-1), /PR title is required/);

    const failing = createDeps({
      create: async () => {
        throw new Error('Validation Failed');
      },
    });
    assert.strictEqual(await createMain(['-t', 'x'], failing.deps), 1);
    assert.match(failing.io.err.at(-1), /❌ Validation Failed/);
  });
});

test('create_pr.js CLI: help and usage errors set the exit code', async () => {
  const help = await spawnScript('create_pr.js', ['--help'], os.tmpdir());
  assert.strictEqual(help.code, 0);
  assert.match(help.stdout, /--allow-large/);
  const bad = await spawnScript('create_pr.js', ['--nope'], os.tmpdir());
  assert.strictEqual(bad.code, 1);
  assert.match(bad.stderr, /Unknown option '--nope'/);
});
