import fs from 'node:fs';
import path from 'node:path';
import { deepMerge } from '../lib/config.js';
import { createOrdinals, makeFinding } from '../lib/findings.js';
import { dottedName, isFunction, keyName } from '../lib/js-ast.js';

export const id = 'remote-call-retry';

export const description =
  'Every remote API call must run inside a callback passed to an approved retry helper with exponential backoff.';

export const languages = ['js', 'go'];

/**
 * Default options. Repositories override them under `rules["remote-call-retry"]` in the config.
 * Remote calls are recognized by explicit, reviewable patterns (JS) or by resolved types (Go).
 */
export const DEFAULT_OPTIONS = Object.freeze({
  js: {
    approvedHelpers: ['withRetry'],
    fetchFunctions: ['fetch'],
    // `<client>.request(...)`, `<client>.graphql(...)`, `<client>.paginate(...)` and
    // `<client>.paginate.iterator(...)` / `<client>.graphql.paginate(...)`.
    clientMethods: ['request', 'graphql', 'paginate'],
    clientMethodSuffixes: ['paginate', 'iterator'],
    // `<client>.rest.<namespace>.<method>(...)` (Octokit and actions/github-script).
    restNamespaces: ['rest'],
    processFunctions: [
      'exec',
      'execSync',
      'execAsync',
      'execFile',
      'execFileSync',
      'execFileAsync',
      'spawn',
      'spawnSync',
    ],
    // `gh` invocations that never touch the network.
    ghLocalSubcommands: ['auth token', 'help', 'version', '--version'],
    gitNetworkSubcommands: ['push', 'fetch', 'pull', 'clone', 'ls-remote'],
    // simple-git instances, recognized by receiver name: `git.push(...)`, `this.git.fetch(...)`.
    simpleGitReceivers: ['git'],
    simpleGitNetworkMethods: ['push', 'pull', 'fetch', 'clone', 'listRemote'],
    // Optional: canonical helper file and byte-identical copies that must not drift.
    helperSource: null,
    helperCopies: [],
  },
  go: {
    approvedHelpers: [],
    sinks: [
      'net/http.Get',
      'net/http.Head',
      'net/http.Post',
      'net/http.PostForm',
      '(*net/http.Client).Do',
      '(*net/http.Client).Get',
      '(*net/http.Client).Head',
      '(*net/http.Client).Post',
      '(*net/http.Client).PostForm',
      '(*net/http.Transport).RoundTrip',
      '(net/http.RoundTripper).RoundTrip',
      'net.Dial',
      'net.DialTimeout',
      '(*net.Dialer).Dial',
      '(*net.Dialer).DialContext',
      'net/rpc.Dial',
      'net/rpc.DialHTTP',
      'net/smtp.Dial',
      'net/smtp.SendMail',
    ],
  },
});

const GLOBAL_OBJECTS = ['globalThis', 'window', 'global'];
const GIT_OPTIONS_WITH_VALUE = ['-C', '-c'];

/**
 * Returns the dotted segments of a member expression, e.g. `['octokit', 'rest', 'pulls', 'get']`.
 * Non-identifier roots (calls, `await`, etc.) become `<expr>`.
 * @param {import('acorn').Node} node
 * @returns {string[]}
 */
export function memberChain(node) {
  if (node.type === 'MemberExpression') {
    return [...memberChain(node.object), keyName(node.property, node.computed)];
  }
  return [dottedName(node) ?? '<expr>'];
}

/**
 * Returns the string a literal evaluates to plus whether it is complete (template literals with
 * substitutions only yield their leading text).
 * @param {import('acorn').Node|undefined} node
 * @returns {{ text: string, complete: boolean }|null}
 */
export function staticString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return { text: node.value, complete: true };
  }
  if (node?.type === 'TemplateLiteral') {
    return { text: node.quasis[0].value.cooked, complete: node.expressions.length === 0 };
  }
  return null;
}

/**
 * Extracts the program and leading arguments of a child-process call when statically known.
 * @param {import('acorn').Node} call
 * @param {string} fnName
 * @returns {{ program: string, args: string[] }|null}
 */
export function processCommand(call, fnName) {
  const [first, second] = call.arguments;
  const firstString = staticString(first);
  if (firstString === null) {
    return null;
  }
  if (fnName.startsWith('exec') && !fnName.startsWith('execFile')) {
    // Shell-style: the whole command line is one string.
    const tokens = firstString.text.trim().split(/\s+/);
    if (!firstString.complete && !/\s$/.test(firstString.text)) {
      tokens.pop(); // the last token continues into a substitution and is unknown
    }
    return tokens.length > 0 && tokens[0] !== '' ? { program: tokens[0], args: tokens.slice(1) } : null;
  }
  const args = [];
  if (second?.type === 'ArrayExpression') {
    for (const element of second.elements) {
      const value = staticString(element ?? undefined);
      if (value === null || !value.complete) {
        break;
      }
      args.push(value.text);
    }
  }
  return { program: firstString.text, args };
}

/**
 * Returns the first git subcommand, skipping global options such as `-C <dir>`.
 * @param {string[]} args
 * @returns {string|null}
 */
export function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    if (GIT_OPTIONS_WITH_VALUE.includes(args[i])) {
      i++;
    } else if (!args[i].startsWith('-')) {
      return args[i];
    }
  }
  return null;
}

/**
 * Decides whether a statically known child-process command performs network access.
 * @param {{ program: string, args: string[] }} command
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {string|null} A label for the remote operation, or null when local/unknown
 */
export function remoteProcessLabel(command, options) {
  const program = path.posix.basename(command.program);
  if (program === 'gh') {
    const local = options.ghLocalSubcommands.some((sub) => {
      const parts = sub.split(' ');
      return parts.every((part, i) => command.args[i] === part);
    });
    return local ? null : ['gh', ...command.args.slice(0, 2)].join(' ');
  }
  if (program === 'git') {
    const sub = gitSubcommand(command.args);
    return sub !== null && options.gitNetworkSubcommands.includes(sub) ? `git ${sub}` : null;
  }
  return null;
}

function calleeName(callee) {
  if (callee.type === 'Identifier') {
    return callee.name;
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

/**
 * Classifies a call expression as a remote call. Returns a stable label, or null if not remote.
 * @param {import('acorn').Node} call
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {string|null}
 */
export function classifyCall(call, options) {
  const { callee } = call;
  const name = calleeName(callee);
  if (name === null) {
    return null;
  }
  if (options.fetchFunctions.includes(name)) {
    if (callee.type === 'Identifier' || GLOBAL_OBJECTS.includes(dottedName(callee.object))) {
      return name;
    }
  }
  if (callee.type === 'MemberExpression') {
    const chain = memberChain(callee);
    const restIndex = chain.findIndex((part, i) => i > 0 && options.restNamespaces.includes(part));
    if (restIndex > 0 && chain.length - restIndex === 3) {
      return chain.join('.');
    }
    const clientIndex = chain.findIndex((part, i) => i > 0 && options.clientMethods.includes(part));
    if (clientIndex > 0 && chain.slice(clientIndex + 1).every((part) => options.clientMethodSuffixes.includes(part))) {
      return chain.join('.');
    }
    const receiver = chain[chain.length - 2];
    if (options.simpleGitReceivers.includes(receiver) && options.simpleGitNetworkMethods.includes(name)) {
      return chain.join('.');
    }
  }
  if (options.processFunctions.includes(name)) {
    const command = processCommand(call, name);
    const label = command && remoteProcessLabel(command, options);
    return label ? `${name}: ${label}` : null;
  }
  return null;
}

/**
 * Reports whether `node` sits inside a function passed directly as an argument to an approved helper.
 * @param {import('acorn').Node} node
 * @param {(node: import('acorn').Node) => import('acorn').Node|null} parentOf
 * @param {string[]} approvedHelpers
 * @returns {boolean}
 */
export function insideApprovedHelper(node, parentOf, approvedHelpers) {
  for (let n = parentOf(node); n; n = parentOf(n)) {
    const parent = parentOf(n);
    if (
      isFunction(n) &&
      parent?.type === 'CallExpression' &&
      parent.arguments.includes(n) &&
      approvedHelpers.includes(calleeName(parent.callee))
    ) {
      return true;
    }
  }
  return false;
}

function checkJsFile(ctx, file, options) {
  const analysis = ctx.analyzeJs(file);
  const ordinal = createOrdinals();
  const findings = [];
  for (const node of analysis.nodes) {
    if (node.type !== 'CallExpression') {
      continue;
    }
    const label = classifyCall(node, options);
    if (label === null || insideApprovedHelper(node, analysis.parentOf, options.approvedHelpers)) {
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
        detail: ordinal(unit.symbol, label),
        message: `remote call \`${label}\` is not wrapped in an approved retry helper (${options.approvedHelpers.join(', ')})`,
      }),
    );
  }
  return findings;
}

/**
 * Verifies that every configured helper copy is byte-identical to the canonical helper.
 * @param {string} root
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {import('../lib/findings.js').Finding[]}
 */
export function checkHelperCopies(root, options) {
  if (!options.helperSource) {
    return [];
  }
  const sourcePath = path.join(root, options.helperSource);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`helperSource ${options.helperSource} does not exist`);
  }
  const source = fs.readFileSync(sourcePath);
  const findings = [];
  for (const copy of options.helperCopies) {
    const copyPath = path.join(root, copy);
    const state = !fs.existsSync(copyPath) ? 'missing' : fs.readFileSync(copyPath).equals(source) ? 'ok' : 'drifted';
    if (state !== 'ok') {
      findings.push(
        makeFinding({
          rule: id,
          file: copy,
          detail: `helper-copy-${state}`,
          message: `approved retry helper copy is ${state}; copy ${options.helperSource} to ${copy} byte-for-byte`,
        }),
      );
    }
  }
  return findings;
}

/**
 * @param {import('../lib/runner.js').RuleContext} ctx
 * @returns {Promise<import('../lib/findings.js').Finding[]>}
 */
export async function check(ctx) {
  const options = deepMerge(DEFAULT_OPTIONS, ctx.options);
  const findings = checkHelperCopies(ctx.root, options.js);
  for (const file of ctx.files('js')) {
    findings.push(...checkJsFile(ctx, file, options.js));
  }
  const goFiles = ctx.files('go');
  if (goFiles.length > 0) {
    if (options.go.approvedHelpers.length === 0) {
      throw new Error('Go files are in scope but rules["remote-call-retry"].go.approvedHelpers is empty');
    }
    findings.push(
      ...(await ctx.runGoEngine('remote-call-retry', {
        dir: ctx.root,
        files: goFiles,
        rule: id,
        sinks: options.go.sinks,
        approvedHelpers: options.go.approvedHelpers,
      })),
    );
  }
  return findings;
}
