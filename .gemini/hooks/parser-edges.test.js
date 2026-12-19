import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import {
  assignsProtectedPath,
  evaluateRules,
  evaluateWithTimeout,
  expandBracketClass,
  expandGlobCandidates,
  globTargetsProtectedPath,
  normalizeShellSource,
} from './block-restricted-commands.mjs';

// Edge cases of the shell parser and the path helpers that the vector files do not reach. Each
// case runs in-process so coverage counts it; the last two spawn the real hook file so a child
// process covers code that only runs when the hook is a process.

const HOOK = fileURLToPath(new URL('./block-restricted-commands.mjs', import.meta.url));

/** The repository root, the session's working directory in these tests. */
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

function shell(command) {
  return evaluateRules('run_shell_command', { command }, repoRoot);
}

function assertDecisions(cases) {
  for (const [command, decision, rule] of cases) {
    const result = shell(command);
    assert.equal(result.decision, decision, `Expected ${JSON.stringify(command)} to be a ${decision}`);
    if (rule) {
      assert.equal(result.rule, rule, `Expected ${JSON.stringify(command)} to be denied by ${rule}`);
    }
  }
}

/** Runs node with the given arguments and stdin, and collects its output. */
function runNode(args, stdin = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', reject);
    child.stdin.end(stdin);
  });
}

test('flags that take their value in the same word still find the command they run', () => {
  assertDecisions([
    // exec -a takes a name, so the command is the word after it.
    ['exec -a foo ls', 'allow'],
    ['exec -a foo rm x', 'deny', 'destructive-command'],
    // xargs --replace and -i take an optional replace string in the same word only.
    ['echo rm | xargs --replace {} x', 'deny'],
    ['xargs --replace echo {}', 'allow'],
    ['echo rm | xargs -i {} x', 'deny'],
    ['xargs -i echo {}', 'allow'],
    // flock runs the command given to --command=, -c<cmd> or a following -c.
    ['flock --command=ls /tmp/l', 'allow'],
    ["flock --command='rm -rf x' /tmp/l", 'deny'],
    ["flock -c'rm x' /tmp/l", 'deny'],
    ['flock -cls /tmp/l', 'allow'],
    ['flock /tmp/l -c', 'deny'],
  ]);
});

test('redirections without spaces are read as redirections', () => {
  assertDecisions([
    ['echo hi>out.txt', 'allow'],
    ['echo hi>.env', 'deny'],
    ['cat <>out.txt', 'allow'],
    ['cat <>.env', 'deny'],
    // A here-document operator followed by spaces still reads the delimiter word.
    ['cat <<  EOF\nx\nEOF', 'allow'],
  ]);
});

test('ANSI-C strings decode unknown escapes, control characters and NUL the way bash does', () => {
  // bash keeps the backslash of an unknown escape.
  assert.equal(normalizeShellSource(String.raw`echo $'\q'`, []), String.raw`echo '\q'`);
  // \cA is the control character 0x01.
  assert.equal(normalizeShellSource(String.raw`echo $'\cA'`, []), "echo '\u0001'");
  // A NUL ends the string, so the rest of the word is dropped and the path reads as .env.
  assert.equal(normalizeShellSource(String.raw`cat $'.env\u0000.txt'`, []), "cat '.env'");
  assert.equal(shell(String.raw`cat $'.env\u0000.txt'`).decision, 'deny');
});

test('awk programs: escaped quotes and slashes do not hide a pipe to a shell', () => {
  assertDecisions([
    // An escaped quote inside a string does not end it, so the pipe after it is still seen.
    [String.raw`awk 'BEGIN{print "\"" | "sh"}'`, 'deny'],
    [String.raw`awk '{print "a\"b"}'`, 'allow'],
    // A | inside a regex, after an escaped slash or inside a bracket, is not a pipe.
    [String.raw`awk '/a\/b|c/ {print}'`, 'allow'],
    ["awk '/[/|]/ {print}'", 'allow'],
  ]);
});

test('options that end the word or lack a value are handled', () => {
  assertDecisions([
    ['printf -x', 'allow'],
    ['git -c', 'allow'],
    // Not a known env option, so env does not split it; GNU and BSD env both reject it.
    ['env --split-stringx ls', 'allow'],
    // Option values that are system paths are checked like any other path.
    ['env --chdir=/usr/bin ls', 'deny'],
    ['sudo -u/etc/x ls', 'deny'],
    ['sudo --user /etc/x ls', 'deny'],
    ['timeout --signal /etc/x 5 ls', 'deny'],
    // `--` ends gh's own options, so the subcommand after it is still checked.
    ['gh -- pr merge 1', 'deny', 'mutating-vcs'],
    // git -c<name>=<value> in one word is a config pair, so the subcommand after it is checked.
    ['git -ccore.pager=cat push', 'deny', 'mutating-vcs'],
  ]);
});

test('empty statements and protected paths used as the command', () => {
  assertDecisions([
    ["''", 'allow'],
    ["true; ''", 'allow'],
    ['.env', 'deny', 'protected-path'],
    ['./.env', 'deny', 'protected-path'],
  ]);
  assert.equal(evaluateRules('read_many_files', { paths: '.env' }, repoRoot).rule, 'protected-path');
  assert.equal(evaluateRules('read_many_files', { paths: 'src/*.go' }, repoRoot).decision, 'allow');
});

test('path helpers fail closed on input they cannot expand', () => {
  // matchesGlob throws on a pattern this long, and a glob that cannot be checked is treated as protected.
  assert.equal(globTargetsProtectedPath('*' + 'x'.repeat(70000)), true);
  // An empty PATH-style entry is skipped; the entries after it are still checked.
  assert.equal(assignsProtectedPath('P=a::b'), false);
  assert.equal(assignsProtectedPath('P=::.env'), true);
  // Bracket classes too large to list are not expanded.
  assert.equal(expandBracketClass('\u0100-\u01ff\u0200-\u02ff'), null);
  assert.equal(expandGlobCandidates('[\u0000-\uffff]'), null);
});

test('evaluateWithTimeout denies when the worker throws', async () => {
  // A cwd that is not a string makes path.join throw inside the worker.
  assert.deepEqual(await evaluateWithTimeout('replace', { file_path: 'x' }, 3500, 42), {
    decision: 'deny',
    rule: 'evaluation-error',
  });
});

test('silenceOutput keeps console output off stdout and still runs write callbacks', async () => {
  const script = [
    `const { silenceOutput } = await import(${JSON.stringify(new URL('./block-restricted-commands.mjs', import.meta.url).href)});`,
    'silenceOutput();',
    "console.log('log'); console.info('info'); console.debug('debug'); console.warn('warn');",
    "process.stdout.write('x');",
    "process.stdout.write('y', () => process.stderr.write('cb1'));",
    "process.stdout.write('z', 'utf8', () => process.stderr.write('cb2'));",
  ].join('\n');
  const res = await runNode(['--input-type=module', '-e', script]);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /cb1/);
  assert.match(res.stderr, /cb2/);
});

/** A preload whose resolve hook makes the import of ./constants.mjs throw in the real hook file. */
const BREAK_CONSTANTS = `--import=data:text/javascript,${encodeURIComponent(
  [
    "import { registerHooks } from 'node:module';",
    'registerHooks({',
    '  resolve(specifier, context, nextResolve) {',
    "    if (specifier === './constants.mjs') throw new Error('constants unavailable');",
    '    return nextResolve(specifier, context);',
    '  },',
    '});',
  ].join('\n'),
)}`;

test('importing the hook rethrows when constants.mjs fails to load', async () => {
  const script = [
    'try {',
    `  await import(${JSON.stringify(new URL('./block-restricted-commands.mjs', import.meta.url).href)});`,
    "  process.stderr.write('imported');",
    '} catch (err) {',
    "  process.stderr.write('rejected: ' + err.message);",
    '}',
  ].join('\n');
  const res = await runNode([BREAK_CONSTANTS, '--input-type=module', '-e', script]);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /rejected: constants unavailable/);
});

test('the hook denies when constants.mjs fails to load', async () => {
  const payload = JSON.stringify({ tool_name: 'run_shell_command', tool_input: { command: 'ls' } });
  const res = await runNode([BREAK_CONSTANTS, HOOK], payload);
  assert.equal(res.code, 0, 'the CLI ignores a hook that exits with an error');
  const answer = JSON.parse(res.stdout.trim());
  assert.equal(answer.decision, 'deny');
  assert.match(answer.reason, /constants failed to load/);
});
