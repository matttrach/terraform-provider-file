import assert from 'node:assert';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The repository root, which the hook sees as the session's working directory in these tests. */
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// Captured before any test imports the hook, to check that importing it has no side effects.
const consoleLogAtLoad = console.log;
const stdoutWriteAtLoad = process.stdout.write;

function runHook(inputPayload, spawnOptions = {}) {
  return new Promise((resolve, reject) => {
    const hookPath = fileURLToPath(new URL('./block-restricted-commands.mjs', import.meta.url));
    const child = spawn('node', [hookPath], spawnOptions);

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });

    child.on('error', (err) => {
      reject(err);
    });

    child.stdin.write(JSON.stringify(inputPayload));
    child.stdin.end();
  });
}

/** Matches the reason of a deny that only redirects a command to a repository skill. */
const SKILL_REDIRECT_REASON = /a repository skill replaces this command \(use the [\w-]+ skill: /;

/**
 * Parses the hook's response from its stdout. The vectors in this file assert the security rules, so a deny that
 * only redirects a command to a repository skill reads as an allow here, marked `skillRedirect`. The security rules
 * are checked before the redirect, so a command they deny never gets the redirect reason. The redirect itself is
 * covered in protocol.test.js.
 */
function parseJSON(stdout) {
  const lines = stdout.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch (_err) {
      // Continue scanning upward
      continue;
    }
    if (parsed.decision === 'deny' && SKILL_REDIRECT_REASON.test(parsed.reason)) {
      return { decision: 'allow', skillRedirect: true };
    }
    return parsed;
  }
  throw new Error(`Failed to parse JSON from stdout:\n${stdout}`);
}

async function loadTestVectors() {
  const filePath = new URL('./test-vectors.json', import.meta.url);
  const content = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

test('block-restricted-commands.mjs deterministic guardrail rules', async (t) => {
  const vectors = await loadTestVectors();

  await t.test('blocks blacklisted paths like /var/ or /usr/ in write_file', async () => {
    const payload = {
      tool_name: 'write_file',
      tool_input: { file_path: '/usr/local/bin/some-script' },
    };
    const res = await runHook(payload);
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny');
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

  await t.test('blocks the examples in the README Denied list', async () => {
    for (const cmd of vectors.documentedBlockedCommands) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected "${cmd}" to be denied`);
    }
    for (const cmd of vectors.documentedAllowedCommands) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected "${cmd}" to be allowed`);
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
    'allows safe read-only git commands (status, diff, log, rev-parse, branch listing) and safe gh commands',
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
    assert.match(parsed.reason, /potentially destructive/);
    const { DENY_HINT } = await import('./block-restricted-commands.mjs');
    assert.ok(parsed.reason.endsWith(` ${DENY_HINT}`), 'Expected the deny reason to end with the next-step hint');
    assert.match(DENY_HINT, /skill scripts/);
    assert.match(DENY_HINT, /ask the developer/);
    assert.match(DENY_HINT, /\.gemini\/README\.md/);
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
    'blocks access to security-controlled .gemini files (.gemini/hooks/block-restricted-commands.mjs, .gemini/settings.json, including traversal)',
    async () => {
      for (const file of vectors.restrictedFiles) {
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

  await t.test('allows access to legitimate non-gemini settings files like .vscode/settings.json', async () => {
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

  await t.test('blocks names a case-insensitive file system folds to a protected name', async () => {
    for (const cmd of vectors.filesystemCaseFoldBlockedCommands) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected ${JSON.stringify(cmd)} to be denied`);
    }
    for (const cmd of vectors.filesystemCaseFoldAllowedCommands) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected ${JSON.stringify(cmd)} to be allowed`);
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

  await t.test('blocks destructive and mutating commands wrapped in find (-delete, -exec, -execdir)', async () => {
    for (const cmd of vectors.findBlockedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'deny', `Expected "${cmd}" to be denied`);
    }

    for (const cmd of vectors.findAllowedCommands) {
      const payload = {
        tool_name: 'run_shell_command',
        tool_input: { command: cmd },
      };
      const res = await runHook(payload);
      const parsed = parseJSON(res.stdout);
      assert.strictEqual(parsed.decision, 'allow', `Expected "${cmd}" to be allowed`);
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

  await t.test('blocks macOS /private/ system paths', async () => {
    for (const payload of [
      { tool_name: 'read_file', tool_input: { file_path: '/private/etc/sudoers' } },
      { tool_name: 'write_file', tool_input: { file_path: '/private/var/db/x' } },
      { tool_name: 'run_shell_command', tool_input: { command: 'cat /private/etc/master.passwd' } },
    ]) {
      const res = await runHook(payload);
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected ${JSON.stringify(payload)} to be denied`);
    }
  });

  await t.test('blocks access to the hook rule data (constants.mjs, test-vectors.json)', async () => {
    for (const file of ['.gemini/hooks/constants.mjs', '.gemini/hooks/test-vectors.json']) {
      const res = await runHook({ tool_name: 'write_file', tool_input: { file_path: file } });
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected writing "${file}" to be denied`);
    }
  });

  /**
   * Runs each shell command through the hook and asserts the expected decision.
   */
  async function expectShellDecisions(commands, decision) {
    const expected = decision === 'deny' ? 'denied' : 'allowed';
    for (const cmd of commands) {
      const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command: cmd } });
      assert.strictEqual(parseJSON(res.stdout).decision, decision, `Expected "${cmd}" to be ${expected}`);
    }
  }

  await t.test('looks past shell reserved words and denies unparseable compound commands', async () => {
    await expectShellDecisions(vectors.reservedWordBlockedCommands, 'deny');
    await expectShellDecisions(vectors.reservedWordAllowedCommands, 'allow');
  });

  await t.test('blocks unlink, dd, and commands behind setsid, stdbuf, ionice, and caffeinate', async () => {
    await expectShellDecisions(vectors.newWrapperBlockedCommands, 'deny');
  });

  await t.test('blocks git config, options, and environment variables that execute commands', async () => {
    await expectShellDecisions(vectors.execInjectionCommands, 'deny');
    await expectShellDecisions(vectors.execInjectionAllowedCommands, 'allow');
  });

  await t.test('blocks additional mutating git commands and sub-verbs', async () => {
    await expectShellDecisions(vectors.newMutatingGitCommands, 'deny');
    await expectShellDecisions(vectors.newSafeGitCommands, 'allow');
  });

  await t.test('blocks mutating gh commands and secret management while allowing read-only gh', async () => {
    await expectShellDecisions(vectors.ghBlockedCommands, 'deny');
    await expectShellDecisions(vectors.ghAllowedCommands, 'allow');
  });

  await t.test('treats .agents/ paths as their .gemini/ symlink targets', async () => {
    await expectShellDecisions(vectors.agentsSymlinkBlockedCommands, 'deny');
    await expectShellDecisions(vectors.agentsSymlinkAllowedCommands, 'allow');
  });

  await t.test("resolves the edit tool's relative paths in the session directory from the input", async () => {
    // Run the hook from another directory so only the input's cwd can find .gitignore
    const spawnOptions = { cwd: path.join(repoRoot, '.gemini', 'hooks') };
    const edit = (file_path) => ({ tool_name: 'replace', tool_input: { file_path, old_string: 'a', new_string: 'b' } });
    let res = await runHook({ cwd: repoRoot, ...edit('.gitignore') }, spawnOptions);
    assert.strictEqual(parseJSON(res.stdout).decision, 'allow');
    const { EDIT_PATH_HINT } = await import('./block-restricted-commands.mjs');
    res = await runHook({ cwd: repoRoot, ...edit('settings.json') }, spawnOptions);
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
    assert.ok(parseJSON(res.stdout).reason.includes(EDIT_PATH_HINT), 'a searched path gets the edit hint');
    res = await runHook({ cwd: repoRoot, ...edit('.gemini/settings.json') }, spawnOptions);
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
    assert.ok(
      !parseJSON(res.stdout).reason.includes(EDIT_PATH_HINT),
      'an existing protected path gets only the usual hint',
    );
  });

  await t.test('checks every path and glob parameter of the file tools', async () => {
    // The edit tool's relative paths are checked against the session's directory (the repo root)
    for (const payload of vectors.blockedFileToolPayloads) {
      const res = await runHook({ cwd: repoRoot, ...payload });
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected ${JSON.stringify(payload)} to be denied`);
    }
    for (const payload of vectors.allowedFileToolPayloads) {
      const res = await runHook({ cwd: repoRoot, ...payload });
      assert.strictEqual(parseJSON(res.stdout).decision, 'allow', `Expected ${JSON.stringify(payload)} to be allowed`);
    }
  });

  await t.test('blocks awk, flock, busybox, rsync, and git fetch/clone forms that run or delete', async () => {
    await expectShellDecisions(vectors.commandRunnerBlockedCommands, 'deny');
    await expectShellDecisions(vectors.commandRunnerAllowedCommands, 'allow');
  });

  await t.test('blocks interpreter code read from stdin, like -c/-e', async () => {
    await expectShellDecisions(vectors.stdinInterpreterBlockedCommands, 'deny');
    await expectShellDecisions(vectors.stdinInterpreterAllowedCommands, 'allow');
  });

  await t.test('blocks globbed command names and commands that run code later (trap, hash -p, script)', async () => {
    await expectShellDecisions(vectors.hiddenCommandBlockedCommands, 'deny');
    await expectShellDecisions(vectors.hiddenCommandAllowedCommands, 'allow');
  });

  await t.test('blocks brace expansion and commands whose words arrive at runtime (xargs, find -exec {})', async () => {
    await expectShellDecisions(vectors.braceAndRuntimeBlockedCommands, 'deny');
    await expectShellDecisions(vectors.braceAndRuntimeAllowedCommands, 'allow');
  });

  await t.test('reads interpreter options per interpreter (stdin flags and glued option arguments)', async () => {
    await expectShellDecisions(vectors.interpreterOptionBlockedCommands, 'deny');
    await expectShellDecisions(vectors.interpreterOptionAllowedCommands, 'allow');
  });

  await t.test('finds the -c command string of a shell after all its options', async () => {
    await expectShellDecisions(vectors.shellCommandStringBlockedCommands, 'deny');
    await expectShellDecisions(vectors.shellCommandStringAllowedCommands, 'allow');
  });

  await t.test('keeps commas inside a word (awk -F, and git -c values)', async () => {
    await expectShellDecisions(vectors.commaWordBlockedCommands, 'deny');
    await expectShellDecisions(vectors.commaWordAllowedCommands, 'allow');
  });

  await t.test('reads comments, ANSI-C strings and here-documents the way bash does', async () => {
    await expectShellDecisions(vectors.shellCommentBlockedCommands, 'deny');
    await expectShellDecisions(vectors.shellCommentAllowedCommands, 'allow');
  });

  await t.test('reads output redirects as redirects, not as command arguments', async () => {
    await expectShellDecisions(vectors.outputRedirectBlockedCommands, 'deny');
    await expectShellDecisions(vectors.outputRedirectAllowedCommands, 'allow');
  });

  await t.test('checks the path of a <rev>:<path> argument', async () => {
    await expectShellDecisions(vectors.revisionPathBlockedCommands, 'deny');
    await expectShellDecisions(vectors.revisionPathAllowedCommands, 'allow');
  });

  await t.test('a deny for a huge tool input still reaches the CLI as complete JSON', async () => {
    // stdout to a pipe is asynchronous: exiting right after the write used to cut the deny off
    // at the pipe buffer, and the CLI treats unparseable output as allow
    const res = await runHook({
      tool_name: 'write_file',
      tool_input: { file_path: '.env', content: 'x'.repeat(500000) },
    });
    const parsed = parseJSON(res.stdout);
    assert.strictEqual(parsed.decision, 'deny');
    assert.ok(parsed.reason.length < 5000, 'the echoed tool input is capped');
    assert.match(parsed.reason, /write_file\(.*…\(truncated\)\) was detected/);
  });

  await t.test('blocks reads of git, gh, AWS, and netrc credential stores', async () => {
    await expectShellDecisions(vectors.credentialStoreBlockedCommands, 'deny');
    await expectShellDecisions(vectors.credentialStoreAllowedCommands, 'allow');
  });

  await t.test('isKeychainSecretRead flags only the security commands that print or export secrets', async () => {
    const { isKeychainSecretRead } = await import('./block-restricted-commands.mjs');
    assert.strictEqual(isKeychainSecretRead(['find-generic-password', '-s', 'gh:github.com', '-w']), true);
    assert.strictEqual(isKeychainSecretRead(['-q', 'find-internet-password', '-gs', 'github.com']), true);
    assert.strictEqual(isKeychainSecretRead(['dump-keychain', '-d']), true);
    assert.strictEqual(isKeychainSecretRead(['export', '-k', 'login.keychain']), true);
    assert.strictEqual(isKeychainSecretRead(['$SUB', '-w']), true);
    assert.strictEqual(isKeychainSecretRead(['find-generic-password', '-s', 'gh:github.com']), false);
    assert.strictEqual(isKeychainSecretRead(['dump-keychain']), false);
    assert.strictEqual(isKeychainSecretRead(['list-keychains']), false);
    assert.strictEqual(isKeychainSecretRead([]), false);
  });

  await t.test('isGitConfigKeyRead accepts only the one-key read form of git config', async () => {
    const { isGitConfigKeyRead } = await import('./block-restricted-commands.mjs');
    assert.strictEqual(isGitConfigKeyRead(['user.name']), true);
    assert.strictEqual(isGitConfigKeyRead(['--global', 'user.email']), true);
    assert.strictEqual(isGitConfigKeyRead(['-f', '.gitmodules', 'submodule.x.url']), true);
    assert.strictEqual(isGitConfigKeyRead(['--type=bool', 'core.bare']), true);
    assert.strictEqual(isGitConfigKeyRead(['--default', 'main', 'init.defaultBranch']), true);
    assert.strictEqual(isGitConfigKeyRead(['user.name', 'x']), false);
    assert.strictEqual(isGitConfigKeyRead(['--unset', 'user.name']), false);
    assert.strictEqual(isGitConfigKeyRead(['-e']), false);
    assert.strictEqual(isGitConfigKeyRead(['edit']), false);
    assert.strictEqual(isGitConfigKeyRead(['$KEY']), false);
    assert.strictEqual(isGitConfigKeyRead(['user.$X']), false);
    // An unquoted variable can split into a key and a value
    assert.strictEqual(isGitConfigKeyRead(['remote.$R.url']), false);
    assert.strictEqual(isGitConfigKeyRead([]), false);
  });

  await t.test('blocks protected paths named through shell globs and variables', async () => {
    await expectShellDecisions(vectors.shellPathIndirectionBlockedCommands, 'deny');
    await expectShellDecisions(vectors.shellPathIndirectionAllowedCommands, 'allow');
  });

  await t.test('blocks grep_search over gitignored files (no_ignore)', async () => {
    for (const payload of vectors.blockedSearchPayloads) {
      const res = await runHook(payload);
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', `Expected ${JSON.stringify(payload)} to be denied`);
    }
  });

  await t.test('settings.json routes every file tool, including the GrepSearch alias, through the hook', async () => {
    const settings = JSON.parse(await fs.readFile(new URL('../settings.json', import.meta.url), 'utf8'));
    const hookMatchers = settings.hooks.BeforeTool.filter((entry) =>
      entry.hooks.some((hook) => hook.command.includes('block-restricted-commands.mjs')),
    ).map((entry) => new RegExp(entry.matcher));
    const fileTools = [
      'read_file',
      'read_many_files',
      'list_directory',
      'glob',
      'grep_search',
      'GrepSearch',
      'search_file_content',
    ];
    for (const tool of [...fileTools, 'write_file', 'replace', 'run_shell_command', 'web_fetch']) {
      assert.ok(
        hookMatchers.some((re) => re.test(tool)),
        `Expected a block-restricted-commands matcher for ${tool}`,
      );
    }
  });

  await t.test('fails closed when the hook crashes on unexpected input', async () => {
    // A JSON `null` payload parses, then throws when destructured inside main().
    const res = await runHook(null);
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
  });
});

test('block-restricted-commands.mjs runs when invoked through a symlink', async () => {
  const hookPath = fileURLToPath(new URL('./block-restricted-commands.mjs', import.meta.url));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hook-link-'));
  try {
    const link = path.join(tmp, 'block-restricted-commands.mjs');
    await fs.symlink(hookPath, link);
    const res = await new Promise((resolve, reject) => {
      const child = spawn('node', [link]);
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

test('block-restricted-commands.mjs denies when constants.mjs cannot be loaded', async () => {
  const hookPath = fileURLToPath(new URL('./block-restricted-commands.mjs', import.meta.url));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hook-broken-'));
  try {
    const copy = path.join(tmp, 'block-restricted-commands.mjs');
    await fs.copyFile(hookPath, copy);
    await fs.writeFile(path.join(tmp, 'package.json'), '{"type":"module"}');
    await fs.writeFile(path.join(tmp, 'constants.mjs'), 'export const DESTRUCTIVE_BINS = new Set([;\n');
    const res = await new Promise((resolve, reject) => {
      const child = spawn('node', [copy]);
      let stdout = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.on('close', (code) => resolve({ code, stdout }));
      child.on('error', reject);
      child.stdin.end(JSON.stringify({ tool_name: 'run_shell_command', tool_input: { command: 'rm -rf /' } }));
    });
    assert.strictEqual(res.code, 0, 'the CLI ignores a hook that exits with an error');
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('block-restricted-commands.mjs still denies next to a broken or CommonJS package.json', async () => {
  // A .js hook would follow the nearest package.json "type"; when that breaks (a rebase conflict, an
  // edit), node exits 1 before main runs and the CLI treats the failure as allow
  const hooksDir = path.dirname(fileURLToPath(import.meta.url));
  const variants = [
    '{"type":"commonjs"}',
    '{"type":"module",}',
    '<<<<<<< HEAD\n{"type":"module"}\n=======\n{}\n>>>>>>> topic\n',
  ];
  for (const packageJson of variants) {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hook-pkg-'));
    try {
      for (const name of ['block-restricted-commands.mjs', 'constants.mjs']) {
        await fs.copyFile(path.join(hooksDir, name), path.join(tmp, name));
      }
      await fs.writeFile(path.join(tmp, 'package.json'), packageJson);
      const res = await new Promise((resolve, reject) => {
        const child = spawn('node', [path.join(tmp, 'block-restricted-commands.mjs')]);
        let stdout = '';
        child.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        child.on('close', (code) => resolve({ code, stdout }));
        child.on('error', reject);
        child.stdin.end(JSON.stringify({ tool_name: 'run_shell_command', tool_input: { command: 'rm -rf /' } }));
      });
      assert.strictEqual(res.code, 0, packageJson);
      assert.strictEqual(parseJSON(res.stdout).decision, 'deny', packageJson);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
});

test('expandGlobCandidates expands braces and bracket classes into literal candidates', async () => {
  const { expandGlobCandidates, expandBracketClass } = await import('./block-restricted-commands.mjs');
  assert.deepStrictEqual(expandBracketClass('a-cx'), ['a', 'b', 'c', 'x']);
  assert.deepStrictEqual(expandBracketClass('-e'), ['-', 'e']);
  assert.strictEqual(expandBracketClass('\u0000-\uffff'), null);
  assert.ok(expandGlobCandidates('.[d-f]nv').includes('.env'), 'a range must include its middle characters');
  assert.deepStrictEqual(expandGlobCandidates('.gemini/{docs,hooks}/*.js'), [
    '.gemini/docs/*.js',
    '.gemini/hooks/*.js',
  ]);
  // A negated class matches one character, like `?`
  assert.deepStrictEqual(expandGlobCandidates('.[!x]nv'), ['.?nv']);
  assert.deepStrictEqual(expandGlobCandidates('.gemini/hook[[:alpha:]]/x'), ['.gemini/hook?/x']);
  assert.deepStrictEqual(expandGlobCandidates('.gemini/@(hooks|x)/c'), ['.gemini/hooks/c', '.gemini/x/c']);
  assert.strictEqual(expandGlobCandidates('{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}'), null);
  // Brace ranges expand like minimatch and bash, and a range too long to check is refused
  assert.deepStrictEqual(expandGlobCandidates('.gemini/hook{r..t}/x'), [
    '.gemini/hookr/x',
    '.gemini/hooks/x',
    '.gemini/hookt/x',
  ]);
  assert.strictEqual(expandGlobCandidates('x{1..99999}'), null);
});

test('foldFilesystemCase replaces every letter a case-insensitive file system folds to ASCII', async () => {
  const { foldFilesystemCase } = await import('./block-restricted-commands.mjs');
  const folds = {
    '\u00DF': 'ss',
    '\u017F': 's',
    '\u1E9E': 'ss',
    '\u212A': 'k',
    '\uFB00': 'ff',
    '\uFB01': 'fi',
    '\uFB02': 'fl',
    '\uFB03': 'ffi',
    '\uFB04': 'ffl',
    '\uFB05': 'st',
    '\uFB06': 'st',
  };
  for (const [ch, ascii] of Object.entries(folds)) {
    assert.strictEqual(foldFilesystemCase(`a${ch}b${ch}`), `a${ascii}b${ascii}`, `U+${ch.codePointAt(0).toString(16)}`);
  }
  assert.strictEqual(foldFilesystemCase('caf\u00E9 \uFF53 \u0131'), 'caf\u00E9 \uFF53 \u0131');
  assert.deepStrictEqual(foldFilesystemCase({ a: ['\u017F', { b: '\uFB01' }], n: 1, z: null, t: true }), {
    a: ['s', { b: 'fi' }],
    n: 1,
    z: null,
    t: true,
  });
});

test('normalizeShellSource reads a run of ANSI-C byte escapes as UTF-8', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(normalizeShellSource("echo $'\\305\\277x'"), "echo 'sx'");
  assert.strictEqual(normalizeShellSource("echo $'\\xc5\\xbf'"), "echo 's'");
  assert.strictEqual(normalizeShellSource("echo $'caf\\303\\251'"), "echo 'caf\u00E9'");
  assert.strictEqual(normalizeShellSource("echo $'\\101\\x42C'"), "echo 'ABC'");
  assert.strictEqual(normalizeShellSource("echo $'a\\101\\0b'"), "echo 'aA'");
  assert.strictEqual(normalizeShellSource("echo $'\\u017f\\n'"), "echo 's\n'");
});

test('stripAtPrefix removes the @file prefix the file tools drop', async () => {
  const { stripAtPrefix } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(stripAtPrefix('@.env'), '.env');
  assert.strictEqual(stripAtPrefix('@/x'), 'x');
  assert.strictEqual(stripAtPrefix('@.gemini/settings.json'), '.gemini/settings.json');
  assert.strictEqual(stripAtPrefix('@'), null);
  assert.strictEqual(stripAtPrefix('x'), null);
  assert.strictEqual(stripAtPrefix(undefined), null);
});

test('decodePercentPath decodes the percent-encoding the file tools decode', async () => {
  const { decodePercentPath } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(decodePercentPath('.gemini/settings%2Ejson'), '.gemini/settings.json');
  assert.strictEqual(decodePercentPath('%2egit%2Fconfig'), '.git/config');
  assert.strictEqual(decodePercentPath('.env'), null);
  assert.strictEqual(decodePercentPath('100%.go'), null);
  assert.strictEqual(decodePercentPath(['%2Eenv']), null);
});

test('editPathIsSearched is true for a relative path the edit tool would search for', async () => {
  const { editPathIsSearched } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(editPathIsSearched('settings.json', repoRoot), true);
  assert.strictEqual(editPathIsSearched('hooks/constants.mjs', repoRoot), true);
  assert.strictEqual(editPathIsSearched('@settings.json', repoRoot), true);
  assert.strictEqual(editPathIsSearched('.gitignore', repoRoot), false);
  assert.strictEqual(editPathIsSearched('@.gitignore', repoRoot), false);
  assert.strictEqual(editPathIsSearched('.git\0ignore', repoRoot), false);
  // The CLI tests for an absolute path before it removes NUL characters
  assert.strictEqual(editPathIsSearched('\0/settings.json', repoRoot), true);
  assert.strictEqual(editPathIsSearched('\0/hooks/constants.mjs', repoRoot), true);
  assert.strictEqual(editPathIsSearched('\0/go.mod', repoRoot), false);
  assert.strictEqual(editPathIsSearched(path.join(repoRoot, 'go.mod'), repoRoot), false);
  assert.strictEqual(editPathIsSearched('.gemini/README.md', repoRoot), false);
  assert.strictEqual(editPathIsSearched(path.join(repoRoot, 'missing-file.go'), repoRoot), false);
  assert.strictEqual(editPathIsSearched('constants.mjs', path.join(repoRoot, '.gemini', 'hooks')), false);
  assert.strictEqual(editPathIsSearched('', repoRoot), false);
  assert.strictEqual(editPathIsSearched(undefined, repoRoot), false);
});

test('braceRange expands letter and number ranges with an optional step', async () => {
  const { braceRange } = await import('./block-restricted-commands.mjs');
  assert.deepStrictEqual(braceRange('a..c'), ['a', 'b', 'c']);
  assert.deepStrictEqual(braceRange('Z..X'), ['Z', 'Y', 'X']);
  assert.deepStrictEqual(braceRange('1..10..3'), ['1', '4', '7', '10']);
  assert.deepStrictEqual(braceRange('3..1'), ['3', '2', '1']);
  assert.deepStrictEqual(braceRange('-1..1..-1'), ['-1', '0', '1']);
  assert.deepStrictEqual(braceRange('2..2..0'), ['2']);
  assert.strictEqual(braceRange('a,b'), null);
  assert.strictEqual(braceRange('a..'), null);
  assert.strictEqual(braceRange('1..100000').length, 257);
});

test('isGitLongOption matches a long option, its value, and every prefix git accepts', async () => {
  const { isGitLongOption } = await import('./block-restricted-commands.mjs');
  const names = ['upload-pack', 'template'];
  assert.strictEqual(isGitLongOption('--upload-pack', names), true);
  assert.strictEqual(isGitLongOption('--upload-pack=x', names), true);
  assert.strictEqual(isGitLongOption('--upl=x', names), true);
  assert.strictEqual(isGitLongOption('--u', names), true);
  assert.strictEqual(isGitLongOption('--templ', names), true);
  assert.strictEqual(isGitLongOption('--upload-packs', names), false);
  assert.strictEqual(isGitLongOption('--tags', names), false);
  assert.strictEqual(isGitLongOption('-u', names), false);
  assert.strictEqual(isGitLongOption('--', names), false);
  assert.strictEqual(isGitLongOption('--=x', names), false);
  assert.strictEqual(isGitLongOption('upload-pack', names), false);
});

test('wrapperOptionMayTakeValue flags wrapper options that may take the next word', async () => {
  const { wrapperOptionMayTakeValue } = await import('./block-restricted-commands.mjs');
  // Unknown or abbreviated long options
  assert.strictEqual(wrapperOptionMayTakeValue('timeout', '--sig'), true);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '--argv0'), true);
  assert.strictEqual(wrapperOptionMayTakeValue('stdbuf', '--out'), true);
  assert.strictEqual(wrapperOptionMayTakeValue('chroot', '--users'), true);
  // Known no-value long options
  assert.strictEqual(wrapperOptionMayTakeValue('timeout', '--foreground'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('xargs', '--null'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '--help'), false);
  // Short options: only when the first unknown letter ends the word
  assert.strictEqual(wrapperOptionMayTakeValue('env', '-a'), true);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '-ia'), true);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '-afoo'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '-i'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('xargs', '-0rt'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('nice', '-10'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('nice', '-5'), false);
  // End of options, a lone dash, operands, and wrappers whose unknown options take no value
  assert.strictEqual(wrapperOptionMayTakeValue('env', '--'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('env', '-'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('env', 'ls'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('bash', '--norc'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('node', '--test'), false);
  assert.strictEqual(wrapperOptionMayTakeValue('find', '-name'), false);
});

test('importing the hook leaves console and stdout working', async () => {
  await import('./block-restricted-commands.mjs');
  assert.strictEqual(console.log, consoleLogAtLoad);
  assert.strictEqual(process.stdout.write, stdoutWriteAtLoad);
});

test('normalizeShellSource drops comments and here-document bodies and decodes ANSI-C strings', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  const cases = [
    ["ls # it's\nrm x", 'ls \nrm x'],
    ['echo \'a # b\' "c # d"', 'echo \'a # b\' "c # d"'],
    ['echo a#b', 'echo a#b'],
    ["echo $'it\\'s'", "echo 'it'\\''s'"],
    ["printf $'a\\tb\\x41\\101\\u00e9'", "printf 'a\tbAA\u00e9'"],
    ["echo $'a\\0b'", "echo 'a'"],
    ["cat <<EOF >x\nit's\nEOF\nls", 'cat <<< EOF >x\n\nls'],
    ["cat <<-'E'\n\tit's\n\tE\nls", "cat <<< 'E'\n\nls"],
    ['cat <<<word', 'cat <<<word'],
    // Bash splits words only on space, tab and newline, so these `#` do not start comments
    ['echo x\r# ; ls', 'echo x\r# ; ls'],
    ['echo x\u00a0# ; ls', 'echo x\u00a0# ; ls'],
    // `$$` is the PID; the quote after it is a plain single quote
    ["echo $$'\\' ; ls ; echo '\\'", "echo $$'\\' ; ls ; echo '\\'"],
    ["echo $$$'a\\tb'", "echo $$'a\tb'"],
    // A CRLF here-document's delimiter includes the \r, as in bash
    ['cat <<EOF\r\nx\r\nEOF\r\nls', 'cat <<< EOF\r\n\nls'],
    // Quote removal on the delimiter follows bash: single quotes keep backslashes and double quotes,
    // double quotes keep a backslash before most characters and keep single quotes
    ["cat <<'a\\b'\na\\b\nls", "cat <<< 'a\\b'\n\nls"],
    ['cat <<"a\'b"\na\'b\nls', 'cat <<< "a\'b"\n\nls'],
    ['cat <<"a\\qb"\na\\qb\nls', 'cat <<< "a\\qb"\n\nls'],
    ['cat <<"a\\"b"\na"b\nls', 'cat <<< "a\\"b"\n\nls'],
    // An unquoted body joins backslash-newline lines before comparing them with the delimiter
    ['cat <<EOF\nEO\\\nF\nls', 'cat <<< EOF\n\nls'],
    ['cat <<-EOF\n\tEO\\\nF\nls', 'cat <<< EOF\n\nls'],
    ['cat <<-EOF\n\t\\\n\tEOF\nls', 'cat <<< EOF\n\nls'],
    // ...but not a quoted one, and an escaped backslash does not continue the line
    ["cat <<'EOF'\nx \\\nEOF\nls", "cat <<< 'EOF'\n\nls"],
    ['cat <<EOF\nx \\\\\nEOF\nls', 'cat <<< EOF\n\nls'],
  ];
  for (const [input, expected] of cases) {
    const normalized = normalizeShellSource(input);
    assert.strictEqual(normalized, expected, input);
    assert.strictEqual(normalizeShellSource(normalized), normalized, `not a fixed point: ${input}`);
  }
  for (const input of [
    "echo 'a",
    'echo "a',
    "echo $'a",
    'cat <<',
    'cat <<EOF\n$(rm x)\nEOF',
    // A line continuation inside the delimiter word is refused rather than modelled
    'cat <<"EO\\\nF"\nx\nEOF',
    // A continued line that joins into the delimiter's text plus more is not the delimiter
    'cat <<EOF\nEOF\\\nls\n',
    'cat <<EOF\n`rm x`\nEOF',
    // Here-documents whose end bash may find somewhere this scan does not
    'cat <<EOF\nx\nls',
    'cat <<EOF\r\nx\r\nEOF',
    'cat <<EOF\nx\nEOF\ncat <<END\ny',
    "cat <<$'EOF'\nx\nEOF",
    'cat <<$"EOF"\nx\nEOF',
    'cat <<`x`\nx\n`x`',
  ]) {
    assert.throws(() => normalizeShellSource(input), undefined, input);
  }
  // The delimiter-continuation refusal names its reason rather than failing later on a missing end
  for (const input of ['cat <<"EO\\\nF"\nx\nEOF\nls', 'cat <<EO\\\nF\nx\nEOF\nls', "cat <<'EO\\\nF'\nx\nEOF\nls"]) {
    assert.throws(() => normalizeShellSource(input), /delimiter with a line continuation/, input);
  }
  assert.doesNotThrow(() => normalizeShellSource("cat <<'EOF'\n$(rm x)\nEOF"));
  assert.doesNotThrow(() => normalizeShellSource('cat <<EOF\n\\$(rm x)\nEOF'));
});

test('normalizeShellSource refuses comments and here-documents inside expansions and extglob groups', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  // Bash reads `#` and `<<` as literal text inside these groups, so removing them would hide the rest
  for (const input of [
    'echo ${x:- #}; rm -rf important',
    'echo ${x/#/ #}; rm -rf important',
    'echo ${x:-{a} #}; rm -rf important',
    'echo ${x:-<<EOF}\nrm -rf important\nEOF}',
    'echo $[1<<EOF]\nrm -rf important\nEOF]',
    'echo $[ [1] #]; rm -rf important',
    'echo @(a|#b); rm -rf important',
    '[[ a == +(b|(c) #) ]]; rm -rf important',
    // Bash removes a line continuation before reading the group, so `@\<newline>(` is `@(`
    'echo @\\\n(a|#b); rm -rf important',
  ]) {
    assert.throws(() => normalizeShellSource(input), /inside an expansion or extglob group/, input);
  }
  // A here-document whose body would start inside a group
  assert.throws(
    () => normalizeShellSource('cat <<EOF; echo ${x:-\nbody\nEOF\n}'),
    /Here-document body inside an expansion or extglob group/,
  );
  // Closed groups, `$$`, array subscripts, and a plain `(` leave later comments and here-documents alone
  const cases = [
    ['echo ${#x} ${x#pre} # c', 'echo ${#x} ${x#pre} '],
    ['echo ${x:-{a}} # c', 'echo ${x:-{a}} '],
    ['echo ${arr[0]} # c', 'echo ${arr[0]} '],
    ['echo $[1+[2]] # c', 'echo $[1+[2]] '],
    ['[[ $x == +([0-9]|(a)) ]] # c', '[[ $x == +([0-9]|(a)) ]] '],
    ['echo $${ # c', 'echo $${ '],
    ['f() (echo) # c', 'f() (echo) '],
    // A quoted `@` does not start an extglob group
    ["echo '@'(a) # c", "echo '@'(a) "],
    ['echo ${x} <<EOF\nhi\nEOF', 'echo ${x} <<< EOF\n'],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(normalizeShellSource(input), expected, input);
  }
});

test('normalizeShellSource refuses locale strings', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  for (const input of ['cat $".env"', 'cat .e$""nv', 'echo ${x:-$"a"}', 'cat $$$".env"']) {
    assert.throws(() => normalizeShellSource(input), /Locale-translated string/, input);
  }
  // `$$` is the PID, and `$` before a closing double quote is plain text
  for (const input of ['echo $$"x"', 'echo "cost: $" b', 'echo \'$"x"\'', 'echo \\$"x"']) {
    assert.strictEqual(normalizeShellSource(input), input, input);
  }
});

test('normalizeShellSource refuses quotes inside a parameter expansion within double quotes', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  // Bash nests quotes inside a double-quoted `${…}`, so a flat quote toggle would misread the rest
  for (const input of [
    'echo "${x:-"\'"}"; rm -rf important; echo "\'" #"',
    'echo "${x#\'"\'}"; rm -rf important; echo "\'" #"',
    'echo "${x:-{a}"\'"}"; rm x',
    'echo "a${x:-\\\n"}"',
    'echo "$\\\n{x:-"}"',
    // A single-quoted `}` does not close the expansion for bash
    'echo "${x#\'}\'}"',
  ]) {
    assert.throws(() => normalizeShellSource(input), /Quote inside a parameter expansion within double quotes/, input);
  }
  // Closed expansions, `$$`, an escaped quote, and braces without `$` leave quotes alone
  for (const input of [
    'echo "${x}" "${x:-a}" "${arr[0]}" \'"\'',
    'echo "${x:-{a}}" "b"',
    'echo "$${x}" "b"',
    // `$$` is the PID, so the `{` after it is plain text and the quote closes the string
    'echo "$${x" "b"',
    'echo "$$$${x" "b"',
    'echo "${x//\\"/}"',
    'echo "a{b}c" "d"',
    'echo "$x{" "\'"',
  ]) {
    assert.strictEqual(normalizeShellSource(input), input, input);
  }
});

test('normalizeShellSource removes line continuations the way bash does', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  const cases = [
    ['echo one \\\n  two', 'echo one   two'],
    ['echo "a\\\nb"', 'echo "ab"'],
    // Single quotes keep the backslash and the newline
    ["echo 'a\\\nb'", "echo 'a\\\nb'"],
    // A `#` that starts a word after the continuation starts a comment; one inside a word does not
    ["echo a \\\n#'\nls", 'echo a \nls'],
    ['echo a\\\n#b', 'echo a#b'],
    // An escaped backslash before the newline is not a continuation
    ['echo a\\\\\nls', 'echo a\\\\\nls'],
    // The here-document body starts after the continued line
    ["cat <<'EOF' \\\n  -n\nit's\nEOF\nls", "cat <<< 'EOF'   -n\n\nls"],
  ];
  for (const [input, expected] of cases) {
    const normalized = normalizeShellSource(input);
    assert.strictEqual(normalized, expected, input);
    assert.strictEqual(normalizeShellSource(normalized), normalized, `not a fixed point: ${input}`);
  }
  // Joining `$` with a quote or `<` with `<` would form an ANSI-C string or a here-document
  // operator the scan has already passed
  for (const input of ["echo $\\\n'a\\'b'; rm -rf /", "cat <\\\n<'EOF'\nit's\nEOF\nrm -rf /"]) {
    assert.throws(() => normalizeShellSource(input), /Line continuation after/, input);
  }
});

test('normalizeShellSource reports here-document bodies when asked', async () => {
  const { normalizeShellSource } = await import('./block-restricted-commands.mjs');
  const bodies = [];
  normalizeShellSource("cat <<'A' <<-B\nfirst\n\tsecond\nA\n\tB\nls", bodies);
  assert.deepStrictEqual(bodies, ['first\n\tsecond\n', '']);
});

test('diffHeaderPaths lists the files a diff names', async () => {
  const { diffHeaderPaths } = await import('./block-restricted-commands.mjs');
  const diff = [
    'diff --git a/x.txt "b/y\\056txt"',
    'Index: idx.txt',
    'rename from old.txt',
    'rename to new name.txt',
    '--- a/x.txt\t2024-01-01 00:00:00',
    '+++ b/y.txt',
    '*** ctx.txt',
    ' unchanged --- line',
  ].join('\n');
  assert.deepStrictEqual(diffHeaderPaths(diff), [
    'a/x.txt',
    'b/y.txt',
    'idx.txt',
    'old.txt',
    'new',
    'new name.txt',
    'ctx.txt',
  ]);
  // In shell text a header can start after a quote, `<<<` or a literal \n
  assert.deepStrictEqual(diffHeaderPaths("patch <<< '--- a/.env\n+++ b/x'"), ["b/x'", 'a/.env', 'b/x']);
  assert.deepStrictEqual(diffHeaderPaths("printf '--- a/.env\\n+++ b/x\\n' | patch"), ['a/.env', 'b/x']);
  assert.deepStrictEqual(diffHeaderPaths('patch <<<--- a/.env'), ['a/.env']);
});

test('hasUnanalyzableExpansion finds substitutions and arithmetic outside single quotes', async () => {
  const { hasUnanalyzableExpansion } = await import('./block-restricted-commands.mjs');
  for (const text of [
    'echo $(id)',
    'echo `id`',
    'cat <(ls)',
    'tee >(cat)',
    'for ((i=0;i<1;i++)) do x; done',
    'echo "$(id)"',
    'echo ${ id; }',
    'echo "${| REPLY=x; }"',
    'echo ${\tid; }',
    'echo ${\nid\n}',
  ]) {
    assert.strictEqual(hasUnanalyzableExpansion(text), true, text);
  }
  for (const text of [
    "echo '$(id)'",
    'echo \\$(id)',
    'echo "((x))"',
    'echo (a)',
    'git log',
    'echo ${HOME}',
    "echo '${ id; }'",
    'echo \\${ id; }',
  ]) {
    assert.strictEqual(hasUnanalyzableExpansion(text), false, text);
  }
});

test('hasUnanalyzableExpansion finds extglob patterns outside quotes', async () => {
  const { hasUnanalyzableExpansion } = await import('./block-restricted-commands.mjs');
  for (const text of ['/bin/@(rm) -rf x', 'ls !(x)', 'ls +(a)', 'ls ?(a)', 'ls *(a)']) {
    assert.strictEqual(hasUnanalyzableExpansion(text), true, text);
  }
  for (const text of ['echo "@(rm)"', "echo '!(x)'", 'echo (a)', 'if ! (true); then x; fi']) {
    assert.strictEqual(hasUnanalyzableExpansion(text), false, text);
  }
});

test('hasUnanalyzableExpansion allows extglob operators only inside a [[ ]] test in command position', async () => {
  const { hasUnanalyzableExpansion, isCommandPosition } = await import('./block-restricted-commands.mjs');
  for (const text of [
    '[[ $x == +([0-9]) ]]',
    'if [[ $x == @(a|b) ]]; then y; fi',
    '! [[ $x == ?(a) ]]',
    'a; [[ $x == *(b) ]]',
  ]) {
    assert.strictEqual(hasUnanalyzableExpansion(text), false, text);
  }
  for (const text of [
    'cat [[ .gemini/@(hooks)/x',
    '[[ x ]]; /bin/@(rm) -rf x',
    '[[ a ]] && /bin/@(rm) x',
    'echo [[ x\n/bin/@(rm) x',
    'xif [[ @(a) ]]',
    // A test cut short by a separator ends there, even without its ]]
    '[[ a; /bin/@(rm) x',
    '[[ a ]] > .gemini/@(settings).json',
  ]) {
    assert.strictEqual(hasUnanalyzableExpansion(text), true, text);
  }
  assert.strictEqual(isCommandPosition('[[', 0), true);
  assert.strictEqual(isCommandPosition('a |  [[', 5), true);
  assert.strictEqual(isCommandPosition('while [[', 6), true);
  assert.strictEqual(isCommandPosition('echo [[', 5), false);
  assert.strictEqual(isCommandPosition('xdo [[', 4), false);
  assert.strictEqual(isCommandPosition('a.do [[', 5), false);
});

test('isBraceExpansion reads quoted and escaped characters as part of the brace word', async () => {
  const { isBraceExpansion } = await import('./block-restricted-commands.mjs');
  for (const text of [
    "{rm,-rf,' ',x}",
    '{rm,-rf,\\ ,x}',
    "{rm,-rf,';',x}",
    '{a,"b c"}',
    '{a,${x}}',
    '{1..3}',
    '{a,"}"}',
    '{a,"b\\"c"}',
  ]) {
    assert.strictEqual(isBraceExpansion(text, 0), true, text);
  }
  for (const text of ['{u}', '{}', '{ ls; }', "{a',b'}", '{a\\,b}', '{a, b}', '{a,b', '{${x:-a,b}}', '{a"b,c"}']) {
    assert.strictEqual(isBraceExpansion(text, 0), false, text);
  }
});

test('globTargetsProtectedPath matches globs that name a protected path', async () => {
  const { globTargetsProtectedPath } = await import('./block-restricted-commands.mjs');
  for (const pattern of [
    '.gemini/hook?/*.js',
    // The real hook files are .mjs and .json
    '.gemini/hook?/*.mjs',
    '.gemini/h*/b*',
    '.agents/h*/c*.mjs',
    '.gemini/hooks/test-*.json',
    '.e*v',
    '.?nv',
    '**/.e*v*',
    '.git/c*',
    '.agents/hoo*/**',
    'id_*',
    // A leading wildcard reaches dot directories, as the glob tools do
    '**/constants.mjs',
    '**/hooks/*.mjs',
    '*/hooks/*',
    '**/test-vectors.json',
  ]) {
    assert.strictEqual(globTargetsProtectedPath(pattern), true, pattern);
  }
  for (const pattern of [
    '**/*.js',
    '**/*',
    '*.json',
    '.gemini/*/SKILL.md',
    'internal/**/*.go',
    '.gemini/hooks/x.js',
    '**/*.mjs',
    '**/config',
    'e*',
    // A substring glob matches the decoy that keeps the letters, so it counts as broad
    '**/*e*',
    '**/*s*',
    '**/*test*',
    '**/*_test.go',
    'internal/**/*test*',
    '**/*local*',
    '**/*settings*',
    '**/*constants*',
  ]) {
    assert.strictEqual(globTargetsProtectedPath(pattern), false, pattern);
  }
});

test('rewriteExtendedGlob rewrites POSIX classes and extglob groups', async () => {
  const { rewriteExtendedGlob } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(rewriteExtendedGlob('hook[[:alpha:]]'), 'hook?');
  assert.strictEqual(rewriteExtendedGlob('x[a[:digit:]b]y'), 'x?y');
  assert.strictEqual(rewriteExtendedGlob('@(hooks)'), '{hooks}');
  assert.strictEqual(rewriteExtendedGlob('+(a|b)'), '{a,b}');
  assert.strictEqual(rewriteExtendedGlob('?(a)'), '{,a}');
  assert.strictEqual(rewriteExtendedGlob('*(a|b)'), '{,a,b}');
  assert.strictEqual(rewriteExtendedGlob('settings.!(x)'), 'settings.*');
  assert.strictEqual(rewriteExtendedGlob('@(a|@(b))'), '{a,{b}}');
  assert.strictEqual(rewriteExtendedGlob('src/*.go'), 'src/*.go');
});

test('runsBuiltinCallback finds builtins that run shell code from an argument', async () => {
  const { runsBuiltinCallback } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(runsBuiltinCallback('compgen', ['-C', 'rm x', 'a']), true);
  assert.strictEqual(runsBuiltinCallback('complete', ['-C', 'rm x', 'git']), true);
  assert.strictEqual(runsBuiltinCallback('mapfile', ['-tC', 'rm x']), true);
  assert.strictEqual(runsBuiltinCallback('readarray', ['-C', 'rm x']), true);
  assert.strictEqual(runsBuiltinCallback('compgen', ['-W', '$(rm x)', 'a']), true);
  assert.strictEqual(runsBuiltinCallback('compgen', ['-W', 'a b', 'a']), false);
  assert.strictEqual(runsBuiltinCallback('mapfile', ['-t', 'lines']), false);
  assert.strictEqual(runsBuiltinCallback('ls', ['-C']), false);
  assert.strictEqual(runsBuiltinCallback('jobs', ['-x', 'rm', 'x']), true);
  assert.strictEqual(runsBuiltinCallback('jobs', ['-lx', 'rm']), true);
  assert.strictEqual(runsBuiltinCallback('jobs', ['-l']), false);
  assert.strictEqual(runsBuiltinCallback('jobs', []), false);
  assert.strictEqual(runsBuiltinCallback('enable', ['-f', './x.so', 'x']), true);
  assert.strictEqual(runsBuiltinCallback('enable', ['-n', 'echo']), false);
});

test('globTargetsProtectedPath counts a pattern still being matched at the deadline as protected', async () => {
  const { globTargetsProtectedPath } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(globTargetsProtectedPath('src/*.go', Date.now() - 1), true);
  assert.strictEqual(globTargetsProtectedPath('**/*.go', Date.now() - 1), true);
  assert.strictEqual(globTargetsProtectedPath('src/*.go'), false);
  assert.strictEqual(globTargetsProtectedPath('**/*.go'), false);
});

test('block-restricted-commands.mjs denies a file-tool call whose globs expand to more than 1024 candidates', async () => {
  const glob = (prefix) => `src/${prefix}[abcd][abcd][abcd][abcd].go`;
  const allowed = await runHook({
    tool_name: 'read_many_files',
    tool_input: { include: ['a', 'b', 'c', 'd'].map(glob) },
  });
  assert.strictEqual(parseJSON(allowed.stdout).decision, 'allow');
  const denied = await runHook({
    tool_name: 'read_many_files',
    tool_input: { include: ['a', 'b', 'c', 'd', 'e'].map(glob) },
  });
  assert.strictEqual(parseJSON(denied.stdout).decision, 'deny');
});

test('block-restricted-commands.mjs answers a file-tool call with many costly globs well within its timeout', async () => {
  const segments = Array.from({ length: 30 }, (_, i) => `d${i}`).join('/');
  const costly = `${segments}/[ab][ab][ab][ab][ab][ab][ab][ab]*`;
  for (const include of [
    [...Array(30).fill(costly), '.gemini/settings.json'],
    // Too many candidates in total
    Array(30).fill(costly),
  ]) {
    const started = Date.now();
    const res = await runHook({ tool_name: 'read_many_files', tool_input: { include } });
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
    // Below the 3500 ms evaluation budget, so a slow path shows up here and not as a timeout
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  }
});

test('evaluateWithTimeout denies when the rules have not answered within the budget', async () => {
  const { evaluateWithTimeout } = await import('./block-restricted-commands.mjs');
  assert.deepStrictEqual(await evaluateWithTimeout('run_shell_command', { command: 'ls' }), { decision: 'allow' });
  assert.strictEqual((await evaluateWithTimeout('run_shell_command', { command: 'cat .env' })).decision, 'deny');
  assert.deepStrictEqual(await evaluateWithTimeout('run_shell_command', { command: 'ls' }, 0), {
    decision: 'deny',
    rule: 'timeout',
  });
});

test('evaluateWithTimeout does not pass the parent process flags to its worker', async () => {
  // A worker that inherited `--input-type=module` would fail to start and deny every call.
  const hookUrl = new URL('./block-restricted-commands.mjs', import.meta.url).href;
  const script = `const { evaluateWithTimeout } = await import(${JSON.stringify(hookUrl)});
console.log(JSON.stringify(await evaluateWithTimeout('run_shell_command', { command: 'ls' })));`;
  const child = spawn('node', ['--input-type=module', '-e', script]);
  let stdout = '';
  child.stdout.on('data', (data) => {
    stdout += data.toString();
  });
  await new Promise((resolve) => child.on('close', resolve));
  assert.strictEqual(stdout.trim(), '{"decision":"allow"}');
});

test('block-restricted-commands.mjs counts the time before its input arrives against the budget', async () => {
  const hookPath = fileURLToPath(new URL('./block-restricted-commands.mjs', import.meta.url));
  const child = spawn('node', [hookPath]);
  let stdout = '';
  child.stdout.on('data', (data) => {
    stdout += data.toString();
  });
  const closed = new Promise((resolve) => child.on('close', resolve));
  // Past the 3500 ms budget but inside Gemini CLI's 5000 ms timeout
  await new Promise((resolve) => setTimeout(resolve, 3700));
  child.stdin.end(JSON.stringify({ tool_name: 'run_shell_command', tool_input: { command: 'ls' } }));
  await closed;
  assert.strictEqual(parseJSON(stdout).decision, 'deny');
});

test('bracket scans stay linear on many unclosed brackets', async () => {
  const { expandGlobCandidates, rewriteExtendedGlob } = await import('./block-restricted-commands.mjs');
  const pad = '[a'.repeat(60000);
  for (const [name, fn] of [
    ['expandGlobCandidates', () => expandGlobCandidates(`${pad}.gemini/hooks/x`)],
    ['rewriteExtendedGlob', () => rewriteExtendedGlob(`${pad}[[:alpha:]]`)],
  ]) {
    const started = Date.now();
    fn();
    assert.ok(Date.now() - started < 1000, `${name} took ${Date.now() - started} ms`);
  }
});

test('block-restricted-commands.mjs answers quickly when a protected path follows many unclosed brackets', async () => {
  const pad = '[a'.repeat(60000);
  for (const payload of [
    { tool_name: 'run_shell_command', tool_input: { command: `echo ${pad}; cat .e[n]v` } },
    { tool_name: 'run_shell_command', tool_input: { command: `echo '${pad}'; cat .gemini/hook[s]/constants.mjs` } },
    { tool_name: 'read_many_files', tool_input: { include: [pad, '.gemini/hook[s]/constants.mjs'] } },
    { tool_name: 'glob', tool_input: { pattern: `{${pad},.gemini/hook[s]/*}` } },
  ]) {
    const started = Date.now();
    const res = await runHook(payload);
    assert.strictEqual(parseJSON(res.stdout).decision, 'deny');
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  }
  // An allowed command goes through every check, so a slow one shows up as a deny or a delay.
  // The longer pad makes a quadratic scan take well over the 3500 ms evaluation budget.
  const longPad = '[a'.repeat(100000);
  for (const command of [`echo ${longPad}`, `echo '${longPad}x'`]) {
    const started = Date.now();
    const res = await runHook({ tool_name: 'run_shell_command', tool_input: { command } });
    assert.strictEqual(parseJSON(res.stdout).decision, 'allow');
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  }
});

test('shellFileGlobTargetsProtectedPath matches a file-name glob against the protected samples', async () => {
  const { shellFileGlobTargetsProtectedPath } = await import('./block-restricted-commands.mjs');
  const check = (word, deadline = Infinity) => shellFileGlobTargetsProtectedPath(word, deadline);
  assert.strictEqual(check('.gemini/s*.json'), true);
  assert.strictEqual(check('.gemini/settings.jso?'), true);
  assert.strictEqual(check('.gemini/hoo*/'), true, 'a trailing slash still names the directory');
  assert.strictEqual(check('.gemini/se[t]tings.js*'), true, 'brackets are expanded first');
  assert.strictEqual(check('.gemini/settings.json'), false, 'a plain word is left to the literal check');
  assert.strictEqual(check('out/*.log'), false);
  assert.strictEqual(check('dist/*/'), false);
  assert.strictEqual(check('/'), false);
  assert.strictEqual(check('x[a-z][a-z][a-z][a-z][a-z][a-z]*'), true, 'a word too large to expand counts');
  assert.strictEqual(check('out/*.log', Date.now() - 1), true, 'a word still matched at the deadline counts');
});

test('letterDecoy adds a q at the start of each name', async () => {
  const { letterDecoy } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(letterDecoy('.gemini/hooks/x.js'), 'q.gemini/qhooks/qx.js');
  assert.strictEqual(letterDecoy('id_rsa'), 'qid_rsa');
  assert.strictEqual(letterDecoy('x/.env'), 'qx/q.env');
});

test('suffixLetterDecoy adds a q at the end of each name', async () => {
  const { suffixLetterDecoy } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(suffixLetterDecoy('.gemini/hooks/x.js'), '.geminiq/hooksq/x.jsq');
  assert.strictEqual(suffixLetterDecoy('id_rsa'), 'id_rsaq');
  assert.strictEqual(suffixLetterDecoy('x/.env'), 'xq/.envq');
});

test('globTargetsProtectedPath denies a glob that anchors a protected name at its end or dot', async () => {
  const { globTargetsProtectedPath } = await import('./block-restricted-commands.mjs');
  for (const pattern of [
    '.*nv',
    '**/.*nv',
    '**/.*nv*',
    '**/*ettings.json',
    '**/*ooks/*.mjs',
    '**/*_creds.json',
    '**/*sa',
    '**/.*h/*',
    '**/*.local.sh',
    '**/*c.local.sh',
  ]) {
    assert.strictEqual(globTargetsProtectedPath(pattern), true, pattern);
  }
  for (const pattern of ['**/*.json', '**/*.sh', '**/*.go', '**/*.md', '**/*rc*']) {
    assert.strictEqual(globTargetsProtectedPath(pattern), false, pattern);
  }
});

test('canonicalInterpreterName maps versioned interpreter names', async () => {
  const { canonicalInterpreterName } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(canonicalInterpreterName('python3.12'), 'python3');
  assert.strictEqual(canonicalInterpreterName('python2.7'), 'python2');
  assert.strictEqual(canonicalInterpreterName('python3'), 'python3');
  assert.strictEqual(canonicalInterpreterName('perl5.34'), 'perl');
  assert.strictEqual(canonicalInterpreterName('ruby3.2'), 'ruby');
  assert.strictEqual(canonicalInterpreterName('node18'), 'node');
  assert.strictEqual(canonicalInterpreterName('nodejs'), 'node');
  assert.strictEqual(canonicalInterpreterName('python3-config'), 'python3-config');
  assert.strictEqual(canonicalInterpreterName('go'), 'go');
});

test('programTextFileWords finds file names in awk and sed programs', async () => {
  const { programTextFileWords } = await import('./block-restricted-commands.mjs');
  assert.deepStrictEqual(programTextFileWords('awk', '{getline l < ".env"; print l > "out"}'), ['.env', 'out']);
  assert.deepStrictEqual(programTextFileWords('sed', 'w .env'), ['.env']);
  assert.ok(programTextFileWords('sed', 's/x/y/w .env').includes('.env'));
  assert.ok(programTextFileWords('sed', '1r .env').includes('.env'));
  assert.deepStrictEqual(programTextFileWords('grep', 'w .env'), []);
});

test('shortOptionValueIndex reads a short-option cluster like getopt', async () => {
  const { shortOptionValueIndex } = await import('./block-restricted-commands.mjs');
  assert.strictEqual(shortOptionValueIndex('sudo', '-Eu'), 2);
  assert.strictEqual(shortOptionValueIndex('sudo', '-u'), 1);
  assert.strictEqual(shortOptionValueIndex('sudo', '-uroot'), 1);
  assert.strictEqual(shortOptionValueIndex('sudo', '-E'), -1);
  assert.strictEqual(shortOptionValueIndex('sudo', '--user'), -1);
  assert.strictEqual(shortOptionValueIndex('xargs', '-rn'), 2);
  assert.strictEqual(shortOptionValueIndex('timeout', '-vk'), 2);
  // env -S splits its value into a command unless a letter before it takes the rest
  assert.strictEqual(shortOptionValueIndex('env', '-iS', 'S'), 2);
  assert.strictEqual(shortOptionValueIndex('env', '-0S', 'S'), 2);
  assert.strictEqual(shortOptionValueIndex('env', '-uS', 'S'), -1);
  assert.strictEqual(shortOptionValueIndex('env', '-i', 'S'), -1);
});

test('block-restricted-commands.mjs allows a word with thousands of colons', async () => {
  // Inline JSON passes many `rev:path` splits; a protected part is still found
  const json = `'${'{"a":"b:c"},'.repeat(5000)}'`;
  assert.strictEqual(
    parseJSON((await runHook({ tool_name: 'run_shell_command', tool_input: { command: `echo ${json}` } })).stdout)
      .decision,
    'allow',
  );
  const command = `echo ${'a:'.repeat(5000)}.env`;
  assert.strictEqual(
    parseJSON((await runHook({ tool_name: 'run_shell_command', tool_input: { command } })).stdout).decision,
    'deny',
  );
});

test('startsStdinShell finds wrappers that start a shell reading stdin', async () => {
  const { startsStdinShell } = await import('./block-restricted-commands.mjs');
  const cases = [
    ['su', [], true, true],
    ['su', ['-', 'root'], true, true],
    ['su', ['-c', 'ls'], false, false],
    ['su', ['--command=ls'], false, false],
    ['sudo', ['-s'], true, true],
    ['sudo', ['-H', '-i'], true, true],
    ['sudo', ['--login'], true, true],
    ['sudo', ['-s'], false, false],
    ['sudo', ['-E'], true, false],
    ['doas', ['-s'], true, true],
    ['chroot', ['/'], true, true],
    ['chroot', ['/'], false, false],
    ['unshare', ['-r'], true, true],
    ['env', [], true, false],
  ];
  for (const [name, args, noCommand, expected] of cases) {
    assert.strictEqual(startsStdinShell(name, args, noCommand), expected, `${name} ${args.join(' ')} ${noCommand}`);
  }
});

test('heredocDelimiter applies bash quote removal', async () => {
  const { heredocDelimiter } = await import('./block-restricted-commands.mjs');
  const cases = [
    ['EOF', 'EOF'],
    ["'EOF'", 'EOF'],
    ['\\EOF', 'EOF'],
    ['E\\OF', 'EOF'],
    ["'a\\b'", 'a\\b'],
    ["'a\"b'", 'a"b'],
    ['"a\'b"', "a'b"],
    ['"a\\b"', 'a\\b'],
    ['"a\\\\b"', 'a\\b'],
    ['"a\\"b"', 'a"b'],
    ['"a\\$b"', 'a$b'],
    ['x"y"\'z\'', 'xyz'],
  ];
  for (const [word, expected] of cases) {
    assert.strictEqual(heredocDelimiter(word), expected, word);
  }
});

test('runsPackageShellCommand finds npm -c/--call only before the package name', async () => {
  const { runsPackageShellCommand } = await import('./block-restricted-commands.mjs');
  const yes = [
    ['npx', ['-c', 'rm -rf x']],
    ['npx', ['--call', 'rm -rf x']],
    ['npx', ['--call=rm -rf x']],
    ['npx', ['-yc', 'rm -rf x']],
    ['npx', ['-crm -rf x']],
    ['npx', ['-p', 'cowsay', '-c', 'cowsay hi']],
    ['npx', ['--registry', 'https://r.example', '-c', 'x']],
    ['npx', ['--unknown-option', 'value', '-c', 'x']],
    ['npm', ['exec', '-c', 'x']],
    ['npm', ['x', '--call', 'x']],
    ['npm', ['--prefix', 'dir', 'exec', '-c', 'x']],
    ['npm', ['-c', 'x']],
  ];
  const no = [
    ['npx', ['prettier', '-c', '.']],
    ['npx', ['--yes', 'prettier', '-c', '.']],
    ['npx', ['-p', 'c', 'cowsay']],
    ['npx', ['-pcowsay', 'cowsay']],
    ['npx', ['--', '-c']],
    ['npm', ['exec', '--', 'eslint', '-c', 'x.json']],
    ['npm', ['exec', 'eslint', '-c', 'x.json']],
    ['npm', ['run', 'lint', '-c']],
    ['npm', ['test']],
    ['node', ['-c', 'x']],
  ];
  for (const [baseName, args] of yes) {
    assert.strictEqual(runsPackageShellCommand(baseName, args), true, `${baseName} ${args.join(' ')}`);
  }
  for (const [baseName, args] of no) {
    assert.strictEqual(runsPackageShellCommand(baseName, args), false, `${baseName} ${args.join(' ')}`);
  }
});

test('parameterExpansionCandidates returns the words a parameter expansion may become', async () => {
  const { parameterExpansionCandidates } = await import('./block-restricted-commands.mjs');
  const cases = [
    ['${x:-.env}', ['.env']],
    ['${x-.env}', ['.env']],
    ['${x:+.env}', ['.env']],
    ['${1:-.env}', ['.env']],
    ['.e${x}nv', ['.env']],
    ['.e$x', ['.e']],
    ['a/${x:-b}/c', ['a/b/c', 'a//c']],
    ['${x:-${y:-.env}}', ['.env']],
    ['${x:-a .env}', ['a .env', 'a', '.env']],
    ['${dir}/go.mod', ['/go.mod']],
    ['plain.txt', []],
    ['${HOME}', []],
    ['.e$@nv', ['.env']],
    ['.e$*nv', ['.env']],
    ['.e$!nv', ['.env']],
    ['.e$#nv', ['.env']],
    ['.e$-nv', ['.env']],
    ['.e${@}nv', ['.env']],
    ['.e${x[@]}nv', ['.env']],
    ['.e${x:0:0}nv', ['.env']],
    ['.e$x""nv', ['.env']],
    ["h$x''ooks", ['hooks']],
    ['.e$x\\nv', ['.env']],
    ['"$f"', []],
  ];
  for (const [word, expected] of cases) {
    assert.deepStrictEqual(parameterExpansionCandidates(word), expected, word);
  }
});
