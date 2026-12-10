/**
 * Consistency tests between the committed agent configurations and the
 * agent-guard engine. These fail when a hook is unwired, points at a missing
 * file, stops matching a guarded tool, or when a native Claude Code deny rule
 * is not also enforced by the shared engine.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../engine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HOOK_PATH = path.join(REPO_ROOT, 'tools/agent-guard/hook.js');

function readJSON(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

/** Returns every hook entry (with its group matcher) whose command runs hook.js. */
function guardHooks(groups) {
  const found = [];
  for (const group of groups ?? []) {
    for (const hook of group.hooks ?? []) {
      if (typeof hook.command === 'string' && hook.command.includes('agent-guard/hook.js')) {
        found.push({ matcher: group.matcher, hook });
      }
    }
  }
  return found;
}

function matcherCovers(matcher, toolName) {
  if (matcher === '*') {
    return true;
  }
  return new RegExp(`^(?:${matcher})$`).test(toolName);
}

/**
 * Resolves the hook.js path in a hook command. `envVar` is the agent's
 * project directory variable; `baseDir` resolves relative paths.
 */
function resolveHookScript(command, envVar, baseDir) {
  const match = command.match(/node\s+"?([^"\s]+)"?/);
  assert.ok(match, `cannot find a node script in hook command: ${command}`);
  const script = match[1].replace(`$${envVar}`, REPO_ROOT);
  return path.resolve(baseDir, script);
}

test('gemini: BeforeTool runs the guard for every guarded tool', () => {
  const settings = readJSON('.gemini/settings.json');
  const hooks = guardHooks(settings.hooks?.BeforeTool);
  assert.equal(hooks.length, 1, 'exactly one agent-guard BeforeTool hook');
  const [{ matcher, hook }] = hooks;
  assert.match(hook.command, /hook\.js"? gemini$/);
  for (const tool of ['run_shell_command', 'write_file', 'replace', 'read_file', 'read_many_files', 'web_fetch']) {
    assert.ok(matcherCovers(matcher, tool), `gemini matcher must cover ${tool}`);
  }
  // Gemini CLI hook timeouts are milliseconds.
  assert.ok(hook.timeout >= 1000, 'gemini timeout is in ms and must be at least 1000');
  assert.equal(resolveHookScript(hook.command, 'GEMINI_PROJECT_DIR', REPO_ROOT), HOOK_PATH);
});

test('claude: PreToolUse runs the guard for every guarded tool', () => {
  const settings = readJSON('.claude/settings.json');
  const hooks = guardHooks(settings.hooks?.PreToolUse);
  assert.equal(hooks.length, 1, 'exactly one agent-guard PreToolUse hook');
  const [{ matcher, hook }] = hooks;
  assert.match(hook.command, /hook\.js"? claude$/);
  for (const tool of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'WebFetch']) {
    assert.ok(matcherCovers(matcher, tool), `claude matcher must cover ${tool}`);
  }
  // Claude Code hook timeouts are seconds.
  assert.ok(hook.timeout > 0 && hook.timeout <= 60, 'claude timeout is in seconds');
  assert.equal(resolveHookScript(hook.command, 'CLAUDE_PROJECT_DIR', REPO_ROOT), HOOK_PATH);
});

test('agy: .agents/hooks.json runs the guard on every tool call', () => {
  const config = readJSON('.agents/hooks.json');
  const hooks = Object.values(config).flatMap((named) => guardHooks(named?.PreToolUse));
  assert.equal(hooks.length, 1, 'exactly one agent-guard PreToolUse hook');
  const [{ matcher, hook }] = hooks;
  // agy tool names vary between releases, so every tool call is inspected.
  assert.equal(matcher, '*');
  assert.match(hook.command, /hook\.js"? agy$/);
  // agy hook timeouts are seconds.
  assert.ok(hook.timeout > 0 && hook.timeout <= 60, 'agy timeout is in seconds');
  // agy runs hook commands with the hooks.json directory as cwd.
  assert.equal(resolveHookScript(hook.command, 'AGY_UNUSED', path.join(REPO_ROOT, '.agents')), HOOK_PATH);
});

/** Converts a Claude permission rule path into a concrete sample path. */
function samplePath(rulePath) {
  // `//abs` is an absolute path; `/rel` is relative to the project root.
  const rooted = rulePath.startsWith('//') ? rulePath.slice(1) : rulePath.replace(/^\//, '');
  return rooted
    .replace(/\*\*\//g, 'a/')
    .replace(/\/\*\*$/, '/x')
    .replace(/\*/g, '');
}

test('claude: every native permissions.deny rule is also denied by the engine', () => {
  const { deny } = readJSON('.claude/settings.json').permissions;
  assert.ok(deny.length > 0, 'claude settings define native deny rules');
  for (const rule of deny) {
    const match = rule.match(/^(\w+)\((.*)\)$/);
    assert.ok(match, `unrecognized deny rule: ${rule}`);
    const [, tool, spec] = match;
    let request;
    if (tool === 'Bash') {
      assert.match(spec, / \*$/, `Bash rules use the "prefix *" form: ${rule}`);
      request = { kind: 'shell', command: `${spec.slice(0, -2)} arg` };
    } else if (tool === 'Read' || tool === 'Edit') {
      request = { kind: 'file', paths: [samplePath(spec)] };
    } else {
      assert.fail(`no engine mapping for native rule tool ${tool}: ${rule}`);
    }
    const result = evaluate(request);
    assert.equal(result.decision, 'deny', `${rule} is native-only; the engine allows ${JSON.stringify(request)}`);
  }
});

test('samplePath produces concrete paths for each Claude path form', () => {
  assert.equal(samplePath('**/.env'), 'a/.env');
  assert.equal(samplePath('~/.ssh/**'), '~/.ssh/x');
  assert.equal(samplePath('/certs/**'), 'certs/x');
  assert.equal(samplePath('//proc/1/environ'), '/proc/1/environ');
  assert.equal(samplePath('**/id_rsa*'), 'a/id_rsa');
  assert.equal(samplePath('**/*.pem'), 'a/.pem');
});
