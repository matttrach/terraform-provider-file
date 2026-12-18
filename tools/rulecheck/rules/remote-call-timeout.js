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

/**
 * Recognizes a child-process call that reaches the network. A call made through `.call`, `.apply` or
 * `.bind` is unwrapped, so its arguments are the ones forwarded to the process function.
 * @param {import('acorn').Node} call
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {{ label: string, callee: import('acorn').Node, args: import('acorn').Node[] }|null}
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
  const command = processCommand(call, name);
  const label = command && remoteProcessLabel(command, options);
  return label ? { label: `${name}: ${label}`, callee: call.callee, args: call.arguments } : null;
}

/**
 * Reports whether a `timeout` value turns the timeout off: Node treats 0 as "no timeout", and
 * `null`, `undefined` and `Infinity` never fire.
 * @param {import('acorn').Node} value
 * @returns {boolean}
 */
function disablesTimeout(value) {
  if (value.type === 'Literal') {
    return value.value === 0 || value.value === null;
  }
  return value.type === 'Identifier' && (value.name === 'undefined' || value.name === 'Infinity');
}

/**
 * Decides whether the arguments of a child-process call pass a finite timeout. Only an object
 * literal argument is read: a `timeout` key in it passes, whatever its value (a constant, a
 * variable or an expression) unless the value turns the timeout off. Options passed as a variable,
 * a call result or a spread argument cannot be read, so they do not pass; spreads inside the
 * object literal are allowed next to a visible `timeout` key.
 * @param {import('acorn').Node[]} args
 * @returns {'ok'|'missing'|'disabled'}
 */
export function timeoutStatus(args) {
  let status = 'missing';
  for (const arg of args.slice(1)) {
    if (arg?.type !== 'ObjectExpression') {
      continue;
    }
    for (const prop of arg.properties) {
      if (prop.type === 'Property' && keyName(prop.key, prop.computed) === 'timeout') {
        status = disablesTimeout(prop.value) ? 'disabled' : 'ok';
      }
    }
  }
  return status;
}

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
    const status = timeoutStatus(call.args);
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
        message:
          status === 'disabled'
            ? `child process \`${call.label}\` turns its timeout off; pass a finite \`timeout\` in milliseconds`
            : `child process \`${call.label}\` has no \`timeout\`; pass one in an options object literal at the call`,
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
