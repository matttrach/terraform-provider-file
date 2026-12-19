import { deepMerge } from '../lib/config.js';
import { createOrdinals, makeFinding } from '../lib/findings.js';
import { dottedName, keyName } from '../lib/js-ast.js';
import {
  CALL_FORWARDERS,
  DEFAULT_OPTIONS as RETRY_OPTIONS,
  calleeName,
  forwardedArguments,
  processCommand,
  remoteProcessLabel,
} from './remote-call-retry.js';

export const id = 'remote-call-timeout';

export const description =
  'Every child process that reaches the network (git network subcommands, gh) must be given a finite timeout, so a hung call cannot stall forever.';

export const languages = ['js'];

/**
 * Default options. Repositories override them under `rules["remote-call-timeout"]` in the config.
 * Network child processes are recognized the same way as in `remote-call-retry`.
 */
export const DEFAULT_OPTIONS = Object.freeze({
  js: {
    processFunctions: RETRY_OPTIONS.js.processFunctions,
    ghLocalSubcommands: RETRY_OPTIONS.js.ghLocalSubcommands,
    gitNetworkSubcommands: RETRY_OPTIONS.js.gitNetworkSubcommands,
    // Dotted callee names (e.g. `sys.execFileAsync`) of wrappers that apply a default timeout
    // themselves, so their calls need no `timeout` option.
    timeoutWrappers: [],
  },
});

/** Node types of a function written at the call, such as a callback. */
const FUNCTION_TYPES = ['ArrowFunctionExpression', 'FunctionExpression'];

/** One shell word: unquoted characters and single- or double-quoted strings, run together. */
const SHELL_WORD = /(?:[^\s'"]+|'[^']*'|"[^"]*")+/g;

/** A single- or double-quoted string inside a shell word. */
const SHELL_QUOTED = /'([^']*)'|"([^"]*)"/g;

/**
 * Splits a shell command line into words, as a shell does for plain quoting: whitespace separates
 * words, and quotes are removed, keeping a quoted string with spaces in one word, so
 * `git 'fetch' origin` reads as a git fetch. Backslash escapes and expansions are not interpreted.
 * @param {string} text
 * @returns {string[]}
 */
export function shellWords(text) {
  const words = text.match(SHELL_WORD) ?? [];
  return words.map((word) => word.replace(SHELL_QUOTED, (_, single, double) => single ?? double));
}

/**
 * Recognizes a child-process call that reaches the network. A call made through `.call`, `.apply` or
 * `.bind` is unwrapped, so its arguments are the ones forwarded to the process function.
 *
 * `shellStyle` is true when the call has the shape of `exec(command, options, callback)`: a
 * shell-style name (`exec`, `execSync`, `execAsync`) whose command string carries arguments. A
 * shell-style name called with a bare program, as in `exec('gh', args, options)`, is taken to be an
 * injected `execFile` (`exec = execFileSync`), and its argument list is read as `execFile` reads
 * it, so `exec('git', ['fetch'])` is a git fetch.
 * @param {import('acorn').Node} call
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {{ shellStyle: boolean, label: string, callee: import('acorn').Node, args: import('acorn').Node[] }|null}
 */
export function networkProcessCall(call, options) {
  const name = calleeName(call.callee);
  if (name === null) {
    return null;
  }
  if (call.callee.type === 'MemberExpression' && CALL_FORWARDERS.includes(name)) {
    const forwarded = { type: 'CallExpression', callee: call.callee.object, arguments: forwardedArguments(call, name) };
    const inner = networkProcessCall(forwarded, options);
    if (inner !== null) {
      return inner;
    }
  }
  if (!options.processFunctions.includes(name)) {
    return null;
  }
  // Same name test as `processCommand` in remote-call-retry uses for a shell command line, whose
  // quotes are removed here (`shellWords`); remote-call-retry splits it at whitespace only.
  const shellName = name.startsWith('exec') && !name.startsWith('execFile');
  const shellCommand = shellName ? processCommand(call, name, shellWords) : null;
  const shellStyle = shellCommand !== null && shellCommand.args.length > 0;
  // An injected execFile called through a shell-style name passes its argument list as execFile does.
  const command = shellStyle ? shellCommand : processCommand(call, shellName ? 'execFile' : name);
  const label = command && remoteProcessLabel(command, options);
  return label ? { shellStyle, label: `${name}: ${label}`, callee: call.callee, args: call.arguments } : null;
}

/**
 * Evaluates a number known from the source alone: a number literal (`1e309` is `Infinity`),
 * `Infinity` or `NaN`, optionally under unary `+` or `-`. Anything else is `null`.
 * @param {import('acorn').Node} node
 * @returns {number|null}
 */
function staticNumber(node) {
  if (node.type === 'Literal' && typeof node.value === 'number') {
    return node.value;
  }
  if (node.type === 'Identifier' && (node.name === 'Infinity' || node.name === 'NaN')) {
    return Number(node.name);
  }
  if (node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')) {
    const inner = staticNumber(node.argument);
    return inner !== null && node.operator === '-' ? -inner : inner;
  }
  return null;
}

/**
 * Reports whether a `timeout` value gives no finite timeout: Node treats 0 (and `-0`) as "no
 * timeout", `null`, `undefined` and `void 0` set none, and a non-finite number never fires.
 * @param {import('acorn').Node} value
 * @returns {boolean}
 */
function disablesTimeout(value) {
  if (
    (value.type === 'Literal' && value.value === null) ||
    (value.type === 'Identifier' && value.name === 'undefined') ||
    (value.type === 'UnaryExpression' && value.operator === 'void')
  ) {
    return true;
  }
  const number = staticNumber(value);
  return number !== null && (number === 0 || !Number.isFinite(number));
}

/**
 * Finds the argument that the child_process functions read as options. The second argument is the
 * options when it is an object literal, as in `exec(command, options)` or `execFile(file, options)`.
 * A shell-style call takes options only there: its third argument is the callback. Otherwise the
 * second argument is taken to be the argument list, as in `execFile(file, args, options)`, and the
 * options are the third argument. A spread argument in the second position hides where the options
 * are, and a function there is the callback (`execFile(file, callback)`), so there are none to read.
 * A variable in the second position is taken to be the argument list.
 * @param {(import('acorn').Node|null)[]} args
 * @param {boolean} shellStyle - Whether the call is `exec(command, options, callback)` shaped
 * @returns {import('acorn').Node|null}
 */
function optionsArgument(args, shellStyle) {
  const second = args[1];
  if (second?.type === 'ObjectExpression') {
    return second;
  }
  if (second?.type === 'SpreadElement' || FUNCTION_TYPES.includes(second?.type) || shellStyle) {
    return null;
  }
  return args[2] ?? null;
}

/**
 * Decides whether the arguments of a child-process call pass a finite timeout. Only an object
 * literal in the options position is read: a `timeout` key in it passes, whatever its value (a
 * constant, a variable or an expression) unless the value turns the timeout off. Options passed as
 * a variable, a call result or a spread argument, or placed after a callback, cannot be read, so
 * they do not pass. A `timeout` getter, setter or method cannot be read either. A spread or a
 * computed key inside the object literal is allowed before the `timeout` key; after it, it may
 * override the timeout, so the call does not pass until a later `timeout` key.
 * @param {(import('acorn').Node|null)[]} args
 * @param {boolean} [shellStyle] - Whether the call is `exec(command, options, callback)` shaped
 * @returns {'ok'|'missing'|'disabled'|'overridden'|'unreadable'}
 */
export function timeoutStatus(args, shellStyle = false) {
  const options = optionsArgument(args, shellStyle);
  if (options?.type !== 'ObjectExpression') {
    return 'missing';
  }
  let status = 'missing';
  for (const prop of options.properties) {
    const key = prop.type === 'SpreadElement' ? null : keyName(prop.key, prop.computed);
    // A spread, or a computed key whose name is not known from the source, may set `timeout`.
    const unknownKey = key === null || (prop.computed && key === '[computed]');
    if (key === 'timeout' && (prop.kind !== 'init' || prop.method)) {
      status = 'unreadable';
    } else if (key === 'timeout') {
      status = disablesTimeout(prop.value) ? 'disabled' : 'ok';
    } else if (unknownKey && status !== 'missing') {
      status = 'overridden';
    }
  }
  return status;
}

/** The finding message for each status other than `ok`. */
const MESSAGES = {
  missing: (label) =>
    `child process \`${label}\` has no \`timeout\`; pass one in an options object literal at the call`,
  disabled: (label) => `child process \`${label}\` turns its timeout off; pass a finite \`timeout\` in milliseconds`,
  overridden: (label) =>
    `child process \`${label}\` has a spread or computed key after its \`timeout\` that may override it; put \`timeout\` last`,
  unreadable: (label) =>
    `child process \`${label}\` sets \`timeout\` with a getter, setter or method, which cannot be checked; use a plain \`timeout\` property`,
};

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @param {string} file
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {import('../lib/findings.js').Finding[]}
 */
function checkJsFile(ctx, file, options) {
  const analysis = ctx.analyzeJs(file);
  const ordinal = createOrdinals();
  const findings = [];
  for (const node of analysis.nodes) {
    if (node.type !== 'CallExpression') {
      continue;
    }
    const call = networkProcessCall(node, options);
    if (call === null || options.timeoutWrappers.includes(dottedName(call.callee))) {
      continue;
    }
    const status = timeoutStatus(call.args, call.shellStyle);
    if (status === 'ok') {
      continue;
    }
    const unit = analysis.unitOf(node);
    findings.push(
      makeFinding({
        rule: id,
        file,
        line: node.loc.start.line,
        col: node.loc.start.column + 1,
        symbol: unit.symbol,
        detail: ordinal(unit.symbol, call.label),
        message: MESSAGES[status](call.label),
      }),
    );
  }
  return findings;
}

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  const findings = [];
  for (const file of ctx.files('js')) {
    findings.push(...checkJsFile(ctx, file, options.js));
  }
  return findings;
}
