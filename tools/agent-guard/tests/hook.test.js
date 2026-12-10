import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { ADAPTERS, PATH_KEYS } from '../adapters.js';
import { evaluate, isSecretPath, tokenize } from '../engine.js';
import { USAGE, failOpen, isMainModule, main, runHook } from '../hook.js';

const HOOK = fileURLToPath(new URL('../hook.js', import.meta.url));

function memoryIO(stdinText = '') {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    io: {
      stdin: Readable.from([Buffer.from(stdinText)]),
      stdout: { write: (s) => (out.stdout += s) },
      stderr: { write: (s) => (out.stderr += s) },
    },
  };
}

function decide(agent, payload) {
  const { stdout, exitCode } = runHook(agent, JSON.stringify(payload));
  assert.equal(exitCode, 0);
  return stdout ? JSON.parse(stdout) : null;
}

test('gemini protocol: deny and allow carry an explicit decision', () => {
  const denied = decide('gemini', { tool_name: 'run_shell_command', tool_input: { command: 'git push' } });
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reason, /git or GitHub state/);
  assert.deepEqual(decide('gemini', { tool_name: 'run_shell_command', tool_input: { command: 'ls' } }), {
    decision: 'allow',
  });
});

test('claude protocol: deny uses hookSpecificOutput, allow prints nothing', () => {
  const denied = decide('claude', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
  assert.deepEqual(Object.keys(denied), ['hookSpecificOutput']);
  assert.equal(denied.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /destructive/);
  assert.equal(decide('claude', { tool_name: 'Bash', tool_input: { command: 'go test ./...' } }), null);
});

test('agy protocol: reads toolCall.name/args and returns decision JSON', () => {
  const denied = decide('agy', { toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x' } } });
  assert.equal(denied.decision, 'deny');
  assert.deepEqual(decide('agy', { toolCall: { name: 'run_command', args: { CommandLine: 'git rev-parse HEAD' } } }), {
    decision: 'allow',
  });
});

test('file tools are checked through every agent-specific path key', () => {
  const cases = [
    ['gemini', { tool_name: 'write_file', tool_input: { file_path: '/home/u/.aws/credentials' } }],
    ['gemini', { tool_name: 'list_directory', tool_input: { dir_path: '/home/u/.ssh/' } }],
    ['gemini', { tool_name: 'read_many_files', tool_input: { include: ['src/a.go', 'config/.env'] } }],
    ['gemini', { tool_name: 'read_many_files', tool_input: { paths: ['~/.ssh/id_rsa'] } }],
    ['claude', { tool_name: 'Write', tool_input: { file_path: '/home/u/.config/gh/hosts.yml' } }],
    ['claude', { tool_name: 'NotebookEdit', tool_input: { notebook_path: '/repo/certs/server.pem' } }],
    ['claude', { tool_name: 'Grep', tool_input: { pattern: 'x', path: '/home/u/.gnupg/' } }],
    ['agy', { toolCall: { name: 'write_file', args: { Path: '/repo/.env.local' } } }],
    ['agy', { toolCall: { name: 'write_to_file', args: { TargetFile: '/home/u/.netrc' } } }],
    ['agy', { toolCall: { name: 'view_file', args: { AbsolutePath: '/home/u/.ssh/config' } } }],
    ['agy', { toolCall: { name: 'list_dir', args: { DirectoryPath: '/home/u/.aws' } } }],
    ['agy', { toolCall: { name: 'find_by_name', args: { SearchDirectory: '/home/u/.kube/config' } } }],
    ['agy', { toolCall: { name: 'grep_search', args: { SearchPath: '/repo/.env' } } }],
    ['agy', { toolCall: { name: 'run_command', args: { CommandLine: 'ls', Cwd: '/home/u/.aws' } } }],
  ];
  for (const [agent, payload] of cases) {
    const result = ADAPTERS[agent].toResponse(evaluate(ADAPTERS[agent].toRequest(payload)));
    const decision = result?.decision ?? result?.hookSpecificOutput?.permissionDecision;
    assert.equal(decision, 'deny', `${agent} ${JSON.stringify(payload)}`);
  }
  assert.ok(PATH_KEYS.includes('TargetFile'));
});

test('ordinary file tool calls are allowed, including edits to the guard and hook configs', () => {
  assert.equal(decide('claude', { tool_name: 'Edit', tool_input: { file_path: '/repo/internal/x.go' } }), null);
  assert.equal(decide('claude', { tool_name: 'Edit', tool_input: { file_path: '/repo/.claude/settings.json' } }), null);
  assert.equal(decide('agy', { toolCall: { name: 'edit_file', args: { Path: '/repo/README.md' } } }).decision, 'allow');
  assert.equal(
    decide('agy', { toolCall: { name: 'edit_file', args: { Path: '/repo/tools/agent-guard/engine.js' } } }).decision,
    'allow',
  );
  assert.equal(decide('gemini', { tool_name: 'glob', tool_input: { pattern: '**/*.go' } }).decision, 'allow');
  assert.equal(
    decide('gemini', { tool_name: 'list_directory', tool_input: { dir_path: 'repo/.git/' } }).decision,
    'allow',
  );
});

test('web fetches of GitHub PRs and issues are redirected to the skills', () => {
  assert.equal(
    decide('claude', { tool_name: 'WebFetch', tool_input: { url: 'https://github.com/o/r/pull/1', prompt: 'x' } })
      .hookSpecificOutput.permissionDecision,
    'deny',
  );
  assert.equal(
    decide('agy', { toolCall: { name: 'read_url_content', args: { Url: 'https://github.com/o/r/issues/2' } } })
      .decision,
    'deny',
  );
  assert.equal(
    decide('gemini', { tool_name: 'web_fetch', tool_input: { prompt: 'summarize https://go.dev/doc' } }).decision,
    'allow',
  );
});

test('subagent spawning is denied only where the adapter maps it', () => {
  assert.equal(decide('gemini', { tool_name: 'invoke_agent', tool_input: { agent_name: 'x' } }).decision, 'deny');
  assert.equal(decide('claude', { tool_name: 'Task', tool_input: { prompt: 'x' } }), null);
  assert.equal(decide('agy', { toolCall: { name: 'invoke_subagent', args: { Prompt: 'x' } } }).decision, 'allow');
});

test('malformed payloads are denied in each protocol', () => {
  for (const agent of ['gemini', 'agy']) {
    const parsed = JSON.parse(runHook(agent, 'not json').stdout);
    assert.equal(parsed.decision, 'deny');
    assert.match(parsed.reason, /could not be parsed/);
  }
  const claude = JSON.parse(runHook('claude', '{').stdout);
  assert.equal(claude.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(decide('gemini', null).decision, 'allow');
  assert.equal(decide('agy', { toolCall: { name: 'run_command', args: 'oops' } }).decision, 'allow');
});

test('unknown agents are a usage error', () => {
  const result = runHook('copilot', '{}');
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Usage: hook\.js/);
});

test('main prints usage for --help and -h', async () => {
  for (const flag of ['--help', '-h']) {
    const { out, io } = memoryIO();
    assert.equal(await main([flag], io), 0);
    assert.equal(out.stdout, `${USAGE}\n`);
  }
});

test('main reads stdin and writes the decision', async () => {
  const { out, io } = memoryIO(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'mv a b' } }));
  assert.equal(await main(['claude'], io), 0);
  assert.equal(JSON.parse(out.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const unknown = memoryIO();
  assert.equal(await main([], unknown.io), 2);
});

test('main fails open, with a stderr report, when reading input crashes', async () => {
  for (const [agent, expected] of [
    ['gemini', '{"decision":"allow"}\n'],
    ['agy', '{"decision":"allow"}\n'],
    ['claude', ''],
  ]) {
    const { out, io } = memoryIO();
    io.stdin = Readable.from(
      (function* broken() {
        yield Buffer.from('');
        throw new Error('stdin exploded');
      })(),
    );
    assert.equal(await main([agent], io), 0);
    assert.equal(out.stdout, expected);
    assert.match(out.stderr, /agent-guard: internal error: Error: stdin exploded/);
  }
  const { out, io } = memoryIO();
  assert.equal(failOpen('copilot', 'plain', io), 0);
  assert.equal(out.stdout, '');
  assert.match(out.stderr, /internal error: plain/);
});

test('isMainModule rejects a missing or nonexistent entry path', () => {
  assert.equal(isMainModule(undefined, import.meta.url), false);
  assert.equal(isMainModule('/nonexistent/hook.js', import.meta.url), false);
  assert.equal(isMainModule(HOOK, new URL('../hook.js', import.meta.url).href), true);
});

test('hook.js runs as a process and exits 0 with a single JSON line', () => {
  const res = spawnSync(process.execPath, [HOOK, 'agy'], {
    input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'chmod +x x' } } }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim().split('\n').length, 1);
  assert.equal(JSON.parse(res.stdout).decision, 'deny');
});

test('engine treats missing or odd requests as allowed and reports parse failures', () => {
  assert.equal(evaluate(undefined).decision, 'allow');
  assert.equal(evaluate({ kind: 'file', paths: [42, '', null] }).decision, 'allow');
  let deep = 'ls';
  for (let i = 0; i < 7; i++) {
    deep = `bash -c ${JSON.stringify(deep)}`;
  }
  const result = evaluate({ kind: 'shell', command: deep });
  assert.equal(result.decision, 'deny');
  assert.equal(result.rule, 'unparseable-command');
  assert.match(result.reason, /\(Recursion depth exceeded\)$/);
});

test('engine unwraps every wrapper flag form and fails closed on dynamic executables', () => {
  const shell = (command) => evaluate({ kind: 'shell', command });
  for (const cmd of [
    'sudo --group wheel rm x',
    'exec -a name rm x',
    'time -f fmt rm x',
    'chroot --userspec u:g / rm x',
    '$CMD x',
  ]) {
    assert.equal(shell(cmd).rule, 'destructive-command', cmd);
  }
  assert.equal(shell('gh --verbose pr merge 1').rule, 'mutating-vcs');
  assert.equal(shell('gh --verbose release view 1').decision, 'allow');
  assert.equal(shell('ls --color=').decision, 'allow');
});

test('engine denies secret executables and key files by path', () => {
  assert.equal(evaluate({ kind: 'shell', command: '~/.ssh/rc' }).rule, 'secret-path');
  assert.equal(evaluate({ kind: 'shell', command: 'tools/agent-guard/hook.js' }).decision, 'allow');
  assert.equal(evaluate({ kind: 'file', paths: ['keys/id_ed25519.pub'] }).rule, 'secret-path');
  assert.equal(evaluate({ kind: 'file', paths: ['docs/id_ed25519_notes.md'] }).rule, 'secret-path');
  assert.equal(evaluate({ kind: 'file', paths: ['docs/identity.md'] }).decision, 'allow');
  assert.equal(isSecretPath(''), false);
});

test('engine covers every wrapper unwrapping branch', () => {
  const rule = (command) => evaluate({ kind: 'shell', command }).rule ?? 'allow';
  const cases = {
    'ls \\\n-la': 'allow', // line continuation in both the splitter and tokenizer
    'env FOO=1 rm x': 'destructive-command',
    "env --split-string='rm x'": 'destructive-command',
    "env '-Srm x'": 'destructive-command',
    "env -S 'rm x'": 'destructive-command',
    "su --command='rm x'": 'destructive-command',
    'find . -exec rm x': 'destructive-command', // no terminator: fail closed
    'env --chdir=/home/u/.aws ls': 'secret-path',
    'env --chdir=/tmp ls': 'allow',
    'sudo -u~/.ssh/x ls': 'secret-path',
    'sudo -uroot rm x': 'destructive-command',
    'sudo -u ~/.ssh/x ls': 'secret-path',
    'git config --get user.name': 'allow',
    'git config user.name x': 'mutating-vcs',
    'git branch --contains abc': 'allow',
    'git branch --contains abc topic': 'mutating-vcs',
    'chroot ~/.aws ls': 'secret-path',
    'chroot -R~/.aws/x / ls': 'secret-path',
    'chroot /etc ls': 'allow',
  };
  for (const [command, expected] of Object.entries(cases)) {
    assert.equal(rule(command), expected, command);
  }
  // An attached long option that is not `--split-string=` is parsed as the payload itself.
  assert.equal(evaluate({ kind: 'shell', command: 'env --split-stringrm' }).decision, 'allow');
  assert.equal(evaluate({ kind: 'file', paths: ['config/.envrc'] }).decision, 'allow');
  // .envrc stays readable even inside a directory named .env.
  assert.equal(evaluate({ kind: 'file', paths: ['.env/.envrc'] }).decision, 'allow');
  // A backslash-newline continuation inside a token is dropped by the tokenizer.
  assert.deepEqual(tokenize('a\\\nb'), ['ab']);
});
