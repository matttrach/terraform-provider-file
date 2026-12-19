import assert from 'node:assert';
import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildInputs,
  deniedBy,
  DispatchRefusedError,
  isSafeToRetryDispatch,
  parseDispatchArgs,
  parseDispatchTrigger,
  readDispatchPolicy,
  REFUSED_EXIT_CODE,
  run,
} from '../scripts/dispatch_workflow.js';

/** withRetry options that skip the backoff waits. */
const NO_WAIT = { sleep: async () => {} };

const CI_WORKFLOW = { id: 42, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' };

const CI_SOURCE = `name: CI
on:
  push:
  workflow_dispatch:
    inputs:
      environment:
        type: choice
        options: [staging, production]
        default: staging
      debug:
        type: boolean
        default: false
      note:
        type: string
`;

/**
 * Builds an HTTP error shaped like Octokit's RequestError.
 * @param {number} status
 * @param {object} [extra]
 * @returns {Error}
 */
function httpError(status, extra = {}) {
  return Object.assign(new Error(`HTTP ${status}`), { status, ...extra });
}

/**
 * Builds a fake Octokit that records every call. Each handler can be replaced through overrides.
 * @param {object} [overrides]
 * @returns {{octokit: object, calls: Array<{name: string, params: object}>}}
 */
function fakeOctokit(overrides = {}) {
  const calls = [];
  const handlers = {
    getWorkflow: async () => ({ data: CI_WORKFLOW }),
    get: async () => ({ data: { default_branch: 'main' } }),
    getContent: async () => ({
      data: { type: 'file', encoding: 'base64', content: Buffer.from(CI_SOURCE).toString('base64') },
    }),
    createWorkflowDispatch: async () => ({
      data: { workflow_run_id: 777, html_url: 'https://github.com/octo/demo/actions/runs/777' },
    }),
    ...overrides,
  };
  const record = (name) => async (params) => {
    calls.push({ name, params });
    return handlers[name](params);
  };
  const octokit = {
    rest: {
      actions: { getWorkflow: record('getWorkflow'), createWorkflowDispatch: record('createWorkflowDispatch') },
      repos: { get: record('get'), getContent: record('getContent') },
    },
  };
  return { octokit, calls };
}

/**
 * Writes a settings file into a temporary directory removed after the test.
 * @param {import('node:test').TestContext} t
 * @param {string|object} content - Raw text, or an object written as JSON
 * @returns {Promise<string>} The settings file path
 */
async function writeSettings(t, content) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dispatch-policy-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  await fs.writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

/**
 * Runs the CLI in-process against a fake Octokit and a temporary policy, capturing the output.
 * @param {import('node:test').TestContext} t
 * @param {string[]} args
 * @param {{octokit: object, deny?: string[], settingsPath?: string}} options
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
async function runCli(t, args, { octokit, deny = [], settingsPath }) {
  const settings = settingsPath ?? (await writeSettings(t, { project: { workflowDispatch: { deny } } }));
  const stdout = [];
  const stderr = [];
  t.mock.method(console, 'log', (msg) => stdout.push(msg));
  t.mock.method(console, 'error', (msg) => stderr.push(msg));
  try {
    await run(args, {
      getOctokit: async () => octokit,
      getRepoDetails: async () => ({ owner: 'octo', repo: 'demo' }),
      settingsPath: settings,
      retry: NO_WAIT,
    });
  } finally {
    console.log.mock.restore();
    console.error.mock.restore();
  }
  return { stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

test('dispatch_workflow - readDispatchPolicy reads the denylist', async (t) => {
  assert.deepStrictEqual(
    readDispatchPolicy(await writeSettings(t, { project: { workflowDispatch: { deny: ['release.yml'] } } })),
    { deny: ['release.yml'] },
  );
  assert.deepStrictEqual(readDispatchPolicy(await writeSettings(t, { project: { workflowDispatch: { deny: [] } } })), {
    deny: [],
  });
});

test('dispatch_workflow - readDispatchPolicy fails closed', async (t) => {
  const cases = [
    ['a missing file', path.join(os.tmpdir(), 'dispatch-policy-missing', 'settings.json'), /Cannot read/],
    ['invalid JSON', await writeSettings(t, '{ not json'), /Cannot read/],
    ['a missing key', await writeSettings(t, { project: { productPaths: ['internal/'] } }), /no valid/],
    ['a non-array deny', await writeSettings(t, { project: { workflowDispatch: { deny: '*' } } }), /no valid/],
    ['a non-string entry', await writeSettings(t, { project: { workflowDispatch: { deny: [1] } } }), /no valid/],
    ['an empty entry', await writeSettings(t, { project: { workflowDispatch: { deny: [' '] } } }), /no valid/],
  ];
  for (const [label, file, pattern] of cases) {
    assert.throws(
      () => readDispatchPolicy(file),
      (err) => err instanceof DispatchRefusedError && err.exitCode === REFUSED_EXIT_CODE && pattern.test(err.message),
      label,
    );
  }
});

test('dispatch_workflow - deniedBy matches file names, paths, and globs', () => {
  const wf = '.github/workflows/release.yml';
  assert.strictEqual(deniedBy(['*'], wf), '*');
  assert.strictEqual(deniedBy(['ci.yml', 'release.yml'], wf), 'release.yml');
  assert.strictEqual(deniedBy(['.github/workflows/*.yml'], wf), '.github/workflows/*.yml');
  assert.strictEqual(deniedBy(['manual-*.yml'], '.github/workflows/manual-rc-release.yml'), 'manual-*.yml');
  assert.strictEqual(deniedBy(['ci.yml', 'manual-*.yml'], wf), null);
  assert.strictEqual(deniedBy([], wf), null);
});

test('dispatch_workflow - parseDispatchTrigger handles every form of on', () => {
  assert.deepStrictEqual(parseDispatchTrigger('on: workflow_dispatch\n'), { inputs: {} });
  assert.deepStrictEqual(parseDispatchTrigger('on: [push, workflow_dispatch]\n'), { inputs: {} });
  assert.deepStrictEqual(parseDispatchTrigger('on:\n  workflow_dispatch:\n'), { inputs: {} });
  assert.deepStrictEqual(parseDispatchTrigger('on:\n  workflow_dispatch:\n    inputs: [a]\n'), { inputs: {} });
  assert.deepStrictEqual(
    parseDispatchTrigger('on:\n  workflow_dispatch:\n    inputs:\n      a:\n        required: true\n'),
    {
      inputs: { a: { required: true } },
    },
  );
  assert.strictEqual(parseDispatchTrigger('on: push\n'), null);
  assert.strictEqual(parseDispatchTrigger('on: [push]\n'), null);
  assert.strictEqual(parseDispatchTrigger('on:\n  push:\n'), null);
  assert.strictEqual(parseDispatchTrigger('name: no trigger\n'), null);
  assert.strictEqual(parseDispatchTrigger('just a string\n'), null);
  assert.strictEqual(parseDispatchTrigger(''), null);
  assert.throws(() => parseDispatchTrigger('on: [unclosed\n'));
});

test('dispatch_workflow - buildInputs checks the given inputs', () => {
  const declared = {
    env: { type: 'choice', options: ['staging', 'production'], default: 'staging' },
    debug: { type: 'boolean', default: false },
    count: { type: 'number' },
    name: { required: true },
    free: null,
  };
  assert.deepStrictEqual(buildInputs(declared, { name: 'x', count: '3', free: 'anything' }), {
    inputs: { name: 'x', count: '3', free: 'anything' },
    defaults: { env: 'staging', debug: 'false' },
  });
  assert.deepStrictEqual(buildInputs(declared, { name: 'x', env: 'production', debug: 'true' }).inputs, {
    name: 'x',
    env: 'production',
    debug: 'true',
  });
  assert.throws(() => buildInputs(declared, {}), /input 'name' is required/);
  assert.throws(() => buildInputs(declared, { name: 'x', extra: '1' }), /unknown input 'extra' \(declared: env/);
  assert.throws(() => buildInputs({}, { extra: '1' }), /declared: none/);
  assert.throws(() => buildInputs(declared, { name: 'x', debug: 'yes' }), /'debug' must be 'true' or 'false'/);
  assert.throws(() => buildInputs(declared, { name: 'x', count: 'many' }), /'count' must be a number/);
  assert.throws(() => buildInputs(declared, { name: 'x', count: ' ' }), /'count' must be a number/);
  assert.throws(() => buildInputs(declared, { name: 'x', env: 'dev' }), /'env' must be one of: staging, production/);
  assert.throws(() => buildInputs({ c: { type: 'choice' } }, { c: 'a' }), /no options declared/);
  assert.throws(
    () => buildInputs(declared, { debug: 'no' }),
    /^Error: Invalid inputs: input 'debug' must be 'true' or 'false' \(got 'no'\); input 'name' is required$/,
  );
});

test('dispatch_workflow - isSafeToRetryDispatch retries only requests that cannot have started a run', () => {
  // Octokit wraps a fetch failure as a status-500 error whose cause's cause carries the code.
  const wrapped = (code) =>
    httpError(500, { cause: Object.assign(new TypeError('fetch failed'), { cause: { code } }) });
  assert.strictEqual(isSafeToRetryDispatch(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), true);
  assert.strictEqual(isSafeToRetryDispatch(wrapped('ECONNREFUSED')), true);
  assert.strictEqual(isSafeToRetryDispatch({ cause: { code: 'ENOTFOUND' } }), true);
  assert.strictEqual(isSafeToRetryDispatch(wrapped('EAI_AGAIN')), true);
  assert.strictEqual(isSafeToRetryDispatch(httpError(429)), true);
  assert.strictEqual(isSafeToRetryDispatch({ response: { status: 429 } }), true);
  assert.strictEqual(
    isSafeToRetryDispatch(httpError(403, { response: { headers: { 'x-ratelimit-remaining': '0' } } })),
    true,
  );
  assert.strictEqual(isSafeToRetryDispatch(httpError(403)), false);
  assert.strictEqual(isSafeToRetryDispatch(httpError(500)), false);
  assert.strictEqual(isSafeToRetryDispatch(httpError(503)), false);
  assert.strictEqual(isSafeToRetryDispatch(wrapped('ECONNRESET')), false);
  assert.strictEqual(isSafeToRetryDispatch(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), false);
  assert.strictEqual(isSafeToRetryDispatch(undefined), false);
});

test('dispatch_workflow - parseDispatchArgs', () => {
  assert.deepStrictEqual(
    parseDispatchArgs(['ci.yml', '-r', 'v1', '-f', 'a=1', '--field', 'b=x=y', '-R', 'o/r', '-y', '--json']),
    {
      workflow: 'ci.yml',
      ref: 'v1',
      repo: 'o/r',
      fields: { a: '1', b: 'x=y' },
      yes: true,
      json: true,
      help: false,
    },
  );
  assert.deepStrictEqual(parseDispatchArgs(['--ref=main', '--repo=o/r', '--field=a=', 'CI', '--yes', '--ref', 'dev']), {
    workflow: 'CI',
    ref: 'dev',
    repo: 'o/r',
    fields: { a: '' },
    yes: true,
    json: false,
    help: false,
  });
  assert.throws(() => parseDispatchArgs(['--bogus', '-h']), /Unknown option: --bogus/);
  assert.strictEqual(parseDispatchArgs(['-h', '--bogus']).help, true);
  assert.strictEqual(parseDispatchArgs(['ci.yml', '--help']).help, true);
  assert.throws(() => parseDispatchArgs([]), /Missing workflow/);
  assert.throws(() => parseDispatchArgs(['ci.yml', 'other.yml']), /Unexpected argument: other.yml/);
  assert.throws(() => parseDispatchArgs(['ci.yml', '-f', 'novalue']), /Invalid field 'novalue'/);
  assert.throws(() => parseDispatchArgs(['ci.yml', '--field==x']), /Invalid field '=x'/);
  assert.throws(() => parseDispatchArgs(['ci.yml', '-f', 'a=1', '-f', 'a=2']), /Input 'a' is given more than once/);
  assert.throws(() => parseDispatchArgs(['ci.yml', '-r']), /Missing value for -r/);
  assert.throws(() => parseDispatchArgs(['ci.yml', '--ref=']), /Missing value for --ref/);
});

test('dispatch_workflow - a preview reads the workflow and dispatches nothing', async (t) => {
  const { octokit, calls } = fakeOctokit();
  const { stdout, stderr } = await runCli(t, ['ci.yml', '-f', 'note=hello'], { octokit });
  assert.deepStrictEqual(
    calls.map((c) => c.name),
    ['getWorkflow', 'get', 'getContent'],
  );
  assert.deepStrictEqual(calls[2].params, {
    owner: 'octo',
    repo: 'demo',
    path: '.github/workflows/ci.yml',
    ref: 'main',
  });
  assert.match(stdout, /=== Workflow dispatch preview for octo\/demo ===/);
  assert.match(stdout, /Workflow: CI \(\.github\/workflows\/ci\.yml, ID 42\)/);
  assert.match(stdout, /Ref: {6}main/);
  assert.match(stdout, /note = hello\n {2}environment = staging \(default\)\n {2}debug = false \(default\)/);
  assert.match(stdout, /Nothing was dispatched\. Re-run with --yes/);
  assert.strictEqual(stderr, '');
});

test('dispatch_workflow - --yes dispatches once, with Octokit retries off', async (t) => {
  const { octokit, calls } = fakeOctokit();
  const { stdout } = await runCli(t, ['ci.yml', '-r', 'release/v1', '-f', 'environment=production', '--yes'], {
    octokit,
  });
  assert.deepStrictEqual(
    calls.map((c) => c.name),
    ['getWorkflow', 'getContent', 'createWorkflowDispatch'],
  );
  assert.deepStrictEqual(calls[2].params, {
    owner: 'octo',
    repo: 'demo',
    workflow_id: 42,
    ref: 'release/v1',
    inputs: { environment: 'production' },
    return_run_details: true,
    request: { retries: 0 },
  });
  assert.match(stdout, /=== Workflow dispatch for octo\/demo ===/);
  assert.match(stdout, /✓ Dispatched\. Run 777: https:\/\/github\.com\/octo\/demo\/actions\/runs\/777/);
  assert.match(stdout, /Details: node .*view_run\.js 777 -R octo\/demo/);
});

test('dispatch_workflow - a dispatch without run details points to list_runs', async (t) => {
  const { octokit } = fakeOctokit({ createWorkflowDispatch: async () => ({ data: undefined }) });
  const { stdout } = await runCli(t, ['ci.yml', '--yes'], { octokit });
  assert.match(stdout, /GitHub did not return the run ID/);
  assert.match(stdout, /Find the run with: node .*list_runs\.js -w ci\.yml -R octo\/demo -n 5/);

  const noUrl = fakeOctokit({ createWorkflowDispatch: async () => ({ data: { workflow_run_id: 5 } }) });
  const result = await runCli(t, ['ci.yml', '--yes'], { octokit: noUrl.octokit });
  assert.match(result.stdout, /Run 5: \(no URL returned\)/);
});

test('dispatch_workflow - --json reports the preview and the run', async (t) => {
  const preview = await runCli(t, ['ci.yml', '--json'], { octokit: fakeOctokit().octokit });
  assert.deepStrictEqual(JSON.parse(preview.stdout), {
    repository: 'octo/demo',
    workflow: CI_WORKFLOW,
    ref: 'main',
    inputs: {},
    defaults: { environment: 'staging', debug: 'false' },
    dispatched: false,
    run: null,
  });
  const dispatched = await runCli(t, ['ci.yml', '--json', '-y'], { octokit: fakeOctokit().octokit });
  assert.deepStrictEqual(JSON.parse(dispatched.stdout).run, {
    id: 777,
    url: 'https://github.com/octo/demo/actions/runs/777',
  });
});

test('dispatch_workflow - workflows without inputs and inactive workflows', async (t) => {
  const { octokit } = fakeOctokit({
    getWorkflow: async () => ({ data: { ...CI_WORKFLOW, state: 'disabled_manually' } }),
    getContent: async () => ({
      data: { type: 'file', encoding: 'base64', content: Buffer.from('on: workflow_dispatch\n').toString('base64') },
    }),
  });
  const { stdout, stderr } = await runCli(t, ['ci.yml'], { octokit });
  assert.match(stdout, /Inputs:\n {2}\(none\)/);
  assert.match(stderr, /Workflow state is 'disabled_manually'/);
});

test('dispatch_workflow - a denied workflow is refused before its file is read', async (t) => {
  const { octokit, calls } = fakeOctokit();
  await assert.rejects(
    runCli(t, ['ci.yml', '--yes'], { octokit, deny: ['release.yml', '*'] }),
    (err) => err instanceof DispatchRefusedError && /matches '\*' in project\.workflowDispatch\.deny/.test(err.message),
  );
  assert.deepStrictEqual(
    calls.map((c) => c.name),
    ['getWorkflow'],
  );
});

test('dispatch_workflow - a missing policy is refused before any request', async (t) => {
  const { octokit, calls } = fakeOctokit();
  const settingsPath = await writeSettings(t, { project: {} });
  await assert.rejects(runCli(t, ['ci.yml', '--yes'], { octokit, settingsPath }), DispatchRefusedError);
  assert.deepStrictEqual(calls, []);
});

test('dispatch_workflow - workflow and file lookup errors', async (t) => {
  const reject = (err) => async () => {
    throw err;
  };
  const cases = [
    [{ getWorkflow: reject(httpError(404)) }, /Workflow 'ci\.yml' not found in octo\/demo/],
    [{ getWorkflow: reject(httpError(401)) }, /HTTP 401/],
    [{ getContent: reject(httpError(404)) }, /ci\.yml was not found at ref 'main' in octo\/demo \(the file or the ref/],
    [{ getContent: reject(httpError(401)) }, /HTTP 401/],
    [{ getContent: async () => ({ data: [{ type: 'file' }] }) }, /is not a readable file/],
    [{ getContent: async () => ({ data: { type: 'file', encoding: 'none', content: '' } }) }, /is not a readable file/],
    [
      {
        getContent: async () => ({
          data: { type: 'file', encoding: 'base64', content: Buffer.from('on: [x').toString('base64') },
        }),
      },
      /Cannot parse \.github\/workflows\/ci\.yml at ref 'main'/,
    ],
    [
      {
        getContent: async () => ({
          data: { type: 'file', encoding: 'base64', content: Buffer.from('on: push').toString('base64') },
        }),
      },
      /has no workflow_dispatch trigger/,
    ],
  ];
  for (const [overrides, pattern] of cases) {
    const { octokit } = fakeOctokit(overrides);
    await assert.rejects(runCli(t, ['ci.yml'], { octokit }), pattern);
  }
  await assert.rejects(
    runCli(t, ['ci.yml', '-f', 'nope=1'], { octokit: fakeOctokit().octokit }),
    /unknown input 'nope'/,
  );
});

test('dispatch_workflow - dispatch failures', async (t) => {
  const failing = (...errors) => {
    let n = 0;
    return async () => {
      const err = errors[n++];
      if (err) {
        throw err;
      }
      return { data: { workflow_run_id: 9, html_url: 'u' } };
    };
  };
  const dispatchCalls = (calls) => calls.filter((c) => c.name === 'createWorkflowDispatch').length;

  // A 5xx may have started a run: not retried, and the error says how to check.
  const fiveHundred = fakeOctokit({ createWorkflowDispatch: failing(httpError(502)) });
  await assert.rejects(
    runCli(t, ['ci.yml', '--yes'], { octokit: fiveHundred.octokit }),
    /HTTP 502\. The dispatch may still have started a run; check with node .*list_runs\.js -w ci\.yml -R octo\/demo -n 5/,
  );
  assert.strictEqual(dispatchCalls(fiveHundred.calls), 1);

  // A 4xx is GitHub rejecting the request: reported unchanged.
  const unprocessable = fakeOctokit({ createWorkflowDispatch: failing(httpError(422)) });
  await assert.rejects(runCli(t, ['ci.yml', '--yes'], { octokit: unprocessable.octokit }), /^Error: HTTP 422$/);
  assert.strictEqual(dispatchCalls(unprocessable.calls), 1);

  // A connection that was refused never reached GitHub: retried.
  const refused = fakeOctokit({
    createWorkflowDispatch: failing(httpError(500, { cause: { cause: { code: 'ECONNREFUSED' } } })),
  });
  const { stdout } = await runCli(t, ['ci.yml', '--yes'], { octokit: refused.octokit });
  assert.match(stdout, /Run 9: u/);
  assert.strictEqual(dispatchCalls(refused.calls), 2);
});

test('dispatch_workflow - run prints help', async (t) => {
  const { octokit, calls } = fakeOctokit();
  const { stdout } = await runCli(t, ['-h'], { octokit });
  assert.match(stdout, /Usage: dispatch_workflow\.js <workflow>/);
  assert.match(stdout, /project\.workflowDispatch\.deny/);
  assert.deepStrictEqual(calls, []);
});
