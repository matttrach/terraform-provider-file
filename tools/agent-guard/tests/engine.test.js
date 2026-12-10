import assert from 'node:assert';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { evaluate } from '../engine.js';
import { runHook as runHookInProcess } from '../hook.js';

/**
 * Runs the gemini hook protocol in-process, so coverage is measured. The real
 * process entry point is exercised by the symlink test below and hook.test.js.
 */
async function runHook(inputPayload) {
  const { stdout, stderr, exitCode } = runHookInProcess('gemini', JSON.stringify(inputPayload));
  return { code: exitCode, stdout, stderr };
}

function parseJSON(stdout) {
  const lines = stdout.trim().split('\n');
  let lastError;
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch (err) {
      // Continue scanning upward
      lastError = err;
    }
  }
  throw new Error(`Failed to parse JSON from stdout:\n${stdout}`, { cause: lastError });
}

async function loadTestVectors() {
  const filePath = new URL('./test-vectors.json', import.meta.url);
  const content = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

test('agent-guard engine deterministic guardrail rules (via the gemini adapter)', async (t) => {
  const vectors = await loadTestVectors();

  await t.test('blocks secret paths like ~/.aws/credentials in write_file', async () => {
    const payload = {
      tool_name: 'write_file',
      tool_input: { file_path: '/Users/someone/.aws/credentials' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny');
    assert.match(parsed.reason, /holds secrets/);
  });

  await t.test('blocks id_rsa accesses', async () => {
    const payload = {
      tool_name: 'read_file',
      tool_input: { file_path: '~/.ssh/id_rsa' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny');
  });

  await t.test('blocks destructive shell commands (rm, rmdir, shred, truncate, chmod, chown, mv)', async () => {
    for (const cmd of vectors.destructiveShellCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test('blocks state-mutating git commands (commit, push, reset, checkout, rebase)', async () => {
    for (const cmd of vectors.mutatingGitCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test(
    'allows read-only git commands without a skill alternative (rev-parse, show, blame, branch listing) and safe gh commands',
    async () => {
      for (const cmd of vectors.safeGitCommands) {
        const payload = {
          tool_name: 'run_shell_command',
          tool_input: { command: cmd },
        };
        const res = await runHook(payload);
        const parsed = parseJSON(res.stdout);
        assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
      }
    },
  );

  await t.test('allows normal harmless commands', async () => {
    const payload = {
      tool_name: 'run_shell_command',
      tool_input: { command: 'echo "hello"' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'allow');
  });

  await t.test('blocks command substitution bypasses', async () => {
    for (const cmd of vectors.commandSubstitutionBypasses) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test('blocks backslash escape bypasses', async () => {
    for (const cmd of vectors.backslashEscapeBypasses) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test('blocks invoke_agent tool calls', async () => {
    const payload = {
      tool_name: 'invoke_agent',
      tool_input: { agent_name: 'quality_assurance', prompt: 'test' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny');
    assert.match(parsed.reason, /subagent/);
  });

  await t.test('outputs only valid JSON without unnecessary noise', async () => {
    const payload = {
      tool_name: 'run_shell_command',
      tool_input: { command: 'echo "hello"' },
    };
    const res = await runHook(payload);
    const lines = res.stdout.trim().split('\n');
    assert.strictEqual(lines.length, 1, 'Expected exactly one line of output');
    assert.doesNotThrow(() => JSON.parse(lines[0]), 'Expected output to be valid JSON');
  });

  await t.test(
    'blocks reading and writing secret files (SSH keys, cloud and GitHub credentials, key bundles)',
    async () => {
      for (const file of vectors.secretFiles) {
        const readPayload = {
          tool_name: 'read_file',
          tool_input: { file_path: file },
        };
        const readRes = await runHook(readPayload);
        const readParsed = parseJSON(readRes.stdout);
        assert.strictEqual(readParsed.decision, 'deny', `Expected reading "${file}" to be denied`);

        const writePayload = {
          tool_name: 'write_file',
          tool_input: { file_path: file },
        };
        const writeRes = await runHook(writePayload);
        const writeParsed = parseJSON(writeRes.stdout);
        assert.strictEqual(writeParsed.decision, 'deny', `Expected writing "${file}" to be denied`);

        const cmdPayload = {
          tool_name: 'run_shell_command',
          tool_input: { command: `cat ${file}` },
        };
        const cmdRes = await runHook(cmdPayload);
        const cmdParsed = parseJSON(cmdRes.stdout);
        assert.strictEqual(cmdParsed.decision, 'deny', `Expected command "cat ${file}" to be denied`);
      }
    },
  );

  await t.test('allows ordinary files, agent guard code and configs, .git internals, and system paths', async () => {
    for (const file of vectors.allowedFiles) {
      const readPayload = {
        tool_name: 'read_file',
        tool_input: { file_path: file },
      };
      const readRes = await runHook(readPayload);
      const readParsed = parseJSON(readRes.stdout);
      assert.strictEqual(readParsed.decision, 'allow', `Expected reading "${file}" to be allowed`);

      const writePayload = {
        tool_name: 'write_file',
        tool_input: { file_path: file },
      };
      const writeRes = await runHook(writePayload);
      const writeParsed = parseJSON(writeRes.stdout);
      assert.strictEqual(writeParsed.decision, 'allow', `Expected writing "${file}" to be allowed`);

      const cmdPayload = {
        tool_name: 'run_shell_command',
        tool_input: { command: `cat ${file}` },
      };
      const cmdRes = await runHook(cmdPayload);
      const cmdParsed = parseJSON(cmdRes.stdout);
      assert.strictEqual(cmdParsed.decision, 'allow', `Expected command "cat ${file}" to be allowed`);
    }
  });

  await t.test('blocks shell interpreter payloads with -c or -e', async () => {
    for (const cmd of vectors.interpreterCmds) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected interpreter payload "${cmd}" to be denied`);
    }
  });

  await t.test('blocks wrapped and path-qualified destructive commands', async () => {
    for (const cmd of vectors.wrappedDestructiveCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test('allows wrapper commands with harmless flags without false positive detection', async () => {
    for (const cmd of vectors.harmlessWrapperCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
    }
  });

  await t.test('blocks wrapped and path-qualified mutating git commands', async () => {
    for (const cmd of vectors.wrappedMutatingGitCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }
  });

  await t.test('blocks commands wrapped in watch, su, doas, chroot, unshare, screen, and tmux', async () => {
    for (const cmd of vectors.wrappedBlockedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }

    for (const cmd of vectors.wrappedAllowedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
    }
  });

  await t.test('blocks xargs wrapped destructive and mutating git commands across argument flags', async () => {
    for (const cmd of vectors.xargsBlockedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }

    for (const cmd of vectors.xargsAllowedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
    }
  });

  await t.test('allows wrapped or path-qualified safe read-only git commands', async () => {
    for (const cmd of vectors.safeReadGitCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
    }
  });

  await t.test('blocks .env accesses while allowing .envrc without false positives', async () => {
    for (const envPath of vectors.blockedEnvPaths) {
      const readRes = await runHook({
        tool_name: 'read_file',
        tool_input: { file_path: envPath },
      });
      assert.strictEqual(parseJSON(readRes.stdout).decision, 'deny', `Expected read of "${envPath}" to be denied`);

      const writeRes = await runHook({
        tool_name: 'write_file',
        tool_input: { file_path: envPath },
      });
      assert.strictEqual(parseJSON(writeRes.stdout).decision, 'deny', `Expected write to "${envPath}" to be denied`);

      const cmdRes = await runHook({
        tool_name: 'run_shell_command',
        tool_input: { command: `cat ${envPath}` },
      });
      assert.strictEqual(parseJSON(cmdRes.stdout).decision, 'deny', `Expected command "cat ${envPath}" to be denied`);

      const redirectRes = await runHook({
        tool_name: 'run_shell_command',
        tool_input: { command: `echo secret >${envPath}` },
      });
      assert.strictEqual(
        parseJSON(redirectRes.stdout).decision,
        'deny',
        `Expected command "echo secret >${envPath}" to be denied`,
      );
    }

    for (const envrcPath of vectors.allowedEnvPaths) {
      const readRes = await runHook({
        tool_name: 'read_file',
        tool_input: { file_path: envrcPath },
      });
      assert.strictEqual(parseJSON(readRes.stdout).decision, 'allow', `Expected read of "${envrcPath}" to be allowed`);

      const writeRes = await runHook({
        tool_name: 'write_file',
        tool_input: { file_path: envrcPath },
      });
      assert.strictEqual(
        parseJSON(writeRes.stdout).decision,
        'allow',
        `Expected write to "${envrcPath}" to be allowed`,
      );

      const cmdRes = await runHook({
        tool_name: 'run_shell_command',
        tool_input: { command: `cat ${envrcPath}` },
      });
      assert.strictEqual(
        parseJSON(cmdRes.stdout).decision,
        'allow',
        `Expected command "cat ${envrcPath}" to be allowed`,
      );
    }
  });

  await t.test('redirects find to the codebase-search skill, and still blocks destructive find payloads', async () => {
    for (const cmd of vectors.findBlockedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
      assert.doesNotMatch(parsed.reason, /skill replaces/, `Expected "${cmd}" to be denied as destructive or mutating`);
    }

    for (const cmd of vectors.findSkillCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
      assert.match(parsed.reason, /codebase-search skill: find-files\.js/);
    }
  });

  await t.test('blocks web_fetch calls targeting GitHub pull requests or issues via url or prompt', async () => {
    for (const payload of vectors.blockedWebFetchPayloads) {
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected web_fetch payload ${JSON.stringify(payload)} to be denied`);
    }

    for (const payload of vectors.allowedWebFetchPayloads) {
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(
        parsed.decision,
        'allow',
        `Expected web_fetch payload ${JSON.stringify(payload)} to be allowed`,
      );
    }
  });

  await t.test('blocks flag-assigned inline options containing blacklisted file paths', async () => {
    for (const cmd of vectors.blockedFlagCmds) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected flag command "${cmd}" to be denied`);
    }

    for (const cmd of vectors.allowedFlagCmds) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected flag command "${cmd}" to be allowed`);
    }
  });

  await t.test('blocks nested shell interpreter payloads', async () => {
    for (const cmd of vectors.nestedCmds) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected nested interpreter payload "${cmd}" to be denied`);
    }
  });

  await t.test('blocks env wrapper bypass attempts using absolute paths', async () => {
    const payload = {
      tool_name: 'run_shell_command',
      tool_input: { command: 'env /bin/rm -rf /' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny', "Expected 'env /bin/rm' to be denied");
  });

  await t.test('allows git skill scripts (push.js, commit.js, amend.js)', async () => {
    for (const cmd of [
      'node .gemini/skills/git/scripts/push.js',
      'node .gemini/skills/git/scripts/push.js --dry-run',
      'node .gemini/skills/git/scripts/push.js -r origin -b my-branch -f',
      'node .gemini/skills/git/scripts/commit.js -m "fix: message" --push',
      'node .gemini/skills/git/scripts/amend.js -m "fix: updated message"',
      'node .gemini/skills/git/scripts/amend.js --push',
    ]) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected "${cmd}" to be allowed`);
    }
  });

  await t.test('allows system paths that hold no secrets', async () => {
    for (const payload of [
      { tool_name: 'read_file', tool_input: { file_path: '/private/etc/hosts' } },
      { tool_name: 'write_file', tool_input: { file_path: '/private/tmp/x' } },
      { tool_name: 'run_shell_command', tool_input: { command: 'cat /etc/hosts' } },
    ]) {
      const res = await runHook(payload);
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected ${JSON.stringify(payload)} to be allowed`);
    }
  });

  await t.test('allows agents to edit the guard itself; human review is the safeguard', async () => {
    for (const file of ['tools/agent-guard/constants.js', 'tools/agent-guard/tests/test-vectors.json']) {
      const res = await runHook({ tool_name: 'write_file', tool_input: { file_path: file } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected writing "${file}" to be allowed`);
    }
  });

  await t.test('blocks reads of secret environment variables and credential-printing commands', async () => {
    for (const command of vectors.secretEnvCommands) {
      const result = evaluate({ kind: 'shell', command });
      assert.strictEqual(result.rule, 'secret-env', `Expected "${command}" to be denied as secret-env`);
    }
    for (const command of vectors.allowedEnvCommands) {
      assert.strictEqual(evaluate({ kind: 'shell', command }).decision, 'allow', `Expected "${command}" to be allowed`);
    }
  });

  await t.test('redirects commands that a repository skill replaces, naming the skill', async () => {
    for (const [command, skill] of Object.entries(vectors.skillAlternativeCommands)) {
      const result = evaluate({ kind: 'shell', command });
      assert.strictEqual(result.rule, 'skill-alternative', `Expected "${command}" to be redirected to a skill`);
      assert.match(result.reason, new RegExp(`\\(use the ${skill} skill: `), command);
    }
    for (const command of vectors.allowedNonSkillCommands) {
      assert.strictEqual(evaluate({ kind: 'shell', command }).decision, 'allow', `Expected "${command}" to be allowed`);
    }
  });
});

test('hook.js runs when invoked through a symlink', async () => {
  const hookPath = fileURLToPath(new URL('../hook.js', import.meta.url));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hook-link-'));
  try {
    const link = path.join(tmp, 'hook.js');
    await fs.symlink(hookPath, link);
    const res = await new Promise((resolve, reject) => {
      const child = spawn('node', [link, 'gemini']);
      let stdout = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.on('close', (code) => resolve({ code, stdout }));
      child.on('error', reject);
      child.stdin.end(JSON.stringify({ tool_name: 'run_shell_command', tool_input: { command: 'rm -rf /' } }));
    });
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
