import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { AGENT_ENV_VAR, PROMPT_FILE, agentEnv, parseVerdict, runAgent, splitCommand } from '../lib/agent.js';

describe('splitCommand', () => {
  test('splits on whitespace and honours quotes', () => {
    assert.deepEqual(splitCommand('  claude   -p '), ['claude', '-p']);
    assert.deepEqual(splitCommand(`gemini -p "Review the input" --x='a b'c ''`), [
      'gemini',
      '-p',
      'Review the input',
      '--x=a bc',
      '',
    ]);
    assert.deepEqual(splitCommand(''), []);
  });

  test('rejects an unterminated quote', () => {
    assert.throws(() => splitCommand('gemini -p "oops'), /unterminated " quote/);
  });
});

describe('runAgent', () => {
  test('pipes the prompt on stdin in the root, then removes the prompt file', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'review-agent-test-'));
    const calls = [];
    const onStdout = () => {};
    const run = async (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: 'VERDICT: PASS\n', stderr: '' };
    };
    const result = await runAgent({
      command: 'claude -p',
      prompt: 'P',
      root: '/repo',
      env: { PATH: '/bin', AWS_SECRET_ACCESS_KEY: 'secret' },
      onStdout,
      run,
      tmpRoot,
    });
    assert.deepEqual(result, { code: 0, stdout: 'VERDICT: PASS\n', stderr: '' });
    assert.deepEqual(calls, [
      { command: 'claude', args: ['-p'], options: { cwd: '/repo', env: { PATH: '/bin' }, input: 'P', onStdout } },
    ]);
    assert.deepEqual(fs.readdirSync(tmpRoot), []);
    fs.rmSync(tmpRoot, { recursive: true });
  });

  test('passes a prompt file instead of stdin when an argument asks for it', async () => {
    let seen;
    const run = async (command, args, options) => {
      const file = args[0].slice('--prompt='.length);
      seen = { command, args, input: options.input, content: fs.readFileSync(file, 'utf8'), file };
      return { code: 0, stdout: '', stderr: '' };
    };
    await runAgent({ command: `copilot --prompt=${PROMPT_FILE}`, prompt: 'Q', root: '/repo', env: {}, run });
    assert.equal(seen.command, 'copilot');
    assert.equal(seen.input, undefined);
    assert.equal(seen.content, 'Q');
    assert.match(seen.args[0], /^--prompt=.*prompt\.md$/);
    assert.equal(fs.existsSync(seen.file), false);
  });

  test('rejects an empty command', async () => {
    await assert.rejects(runAgent({ command: '  ', prompt: 'P', root: '/', env: {} }), /agent command is empty/);
  });

  test('runs a real process by default', async () => {
    const script = 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log("got "+s))';
    const result = await runAgent({
      command: `'${process.execPath}' -e '${script}'`,
      prompt: 'P',
      root: process.cwd(),
      env: process.env,
    });
    assert.deepEqual(result, { code: 0, stdout: 'got P\n', stderr: '' });
  });
});

describe('agentEnv', () => {
  test('keeps the runtime and model variables and drops other credentials', () => {
    const env = {
      PATH: '/bin',
      Path: 'C:\\bin',
      HOME: '/home/u',
      LC_ALL: 'C',
      XDG_CONFIG_HOME: '/home/u/.config',
      https_proxy: 'http://proxy',
      ANTHROPIC_API_KEY: 'a',
      CLAUDE_CODE_USE_VERTEX: '1',
      GEMINI_API_KEY: 'g',
      GOOGLE_API_KEY: 'k',
      GOOGLE_GENAI_USE_VERTEXAI: 'true',
      COPILOT_MODEL: 'm',
      OPENAI_API_KEY: 'o',
      AWS_SECRET_ACCESS_KEY: 'aws',
      ARM_CLIENT_SECRET: 'arm',
      TF_FILE_HMAC_SECRET_KEY: 'hmac',
      TF_VAR_password: 'tf',
      GITHUB_TOKEN: 'gh',
      GH_TOKEN: 'gh',
      GOOGLE_APPLICATION_CREDENTIALS: '/home/u/adc.json',
      CLOUDSDK_CONFIG: '/home/u/.config/gcloud',
      REVIEW_AGENT_CMD: 'claude -p',
      CLAUDE_PATH: 'not a prefix match',
    };
    assert.deepEqual(agentEnv(env), {
      PATH: '/bin',
      Path: 'C:\\bin',
      HOME: '/home/u',
      LC_ALL: 'C',
      XDG_CONFIG_HOME: '/home/u/.config',
      https_proxy: 'http://proxy',
      ANTHROPIC_API_KEY: 'a',
      CLAUDE_CODE_USE_VERTEX: '1',
      GEMINI_API_KEY: 'g',
      GOOGLE_API_KEY: 'k',
      GOOGLE_GENAI_USE_VERTEXAI: 'true',
      COPILOT_MODEL: 'm',
      OPENAI_API_KEY: 'o',
    });
  });

  test(`passes the exact extra names listed in ${AGENT_ENV_VAR}`, () => {
    const env = {
      [AGENT_ENV_VAR]: ' AWS_PROFILE, aws_region  GH_TOKEN,,google_application_credentials',
      AWS_PROFILE: 'p',
      AWS_REGION: 'r',
      AWS_SECRET_ACCESS_KEY: 'aws',
      GH_TOKEN: 'gh',
      GITHUB_TOKEN: 'gh',
      GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
    };
    assert.deepEqual(agentEnv(env), {
      AWS_PROFILE: 'p',
      AWS_REGION: 'r',
      GH_TOKEN: 'gh',
      GOOGLE_APPLICATION_CREDENTIALS: '/adc.json',
    });
    assert.deepEqual(agentEnv({}), {});
  });
});

describe('parseVerdict', () => {
  test('takes the verdict on the last non-empty line', () => {
    assert.equal(parseVerdict('VERDICT: FAIL\n...\n  VERDICT: PASS  \n'), 'PASS');
    assert.equal(parseVerdict('x\nVERDICT: FAIL'), 'FAIL');
    assert.equal(parseVerdict('x\r\nVERDICT: PASS\r\n\r\n'), 'PASS');
    assert.equal(parseVerdict('the VERDICT: PASS is inline\nVERDICT: MAYBE'), null);
    assert.equal(parseVerdict(''), null);
  });

  test('ignores verdict lines quoted before the end of the report', () => {
    const quoted = 'VERDICT: FAIL\nExample:\n```\nVERDICT: PASS\n```\nTop 3 Priorities: none\n';
    assert.equal(parseVerdict(quoted), null);
    assert.equal(parseVerdict(`${quoted}VERDICT: FAIL\n`), 'FAIL');
  });
});
