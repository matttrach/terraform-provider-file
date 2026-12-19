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
    // Optional: canonical helper file and byte-identical copies that must not drift. When set, a callee
    // only counts as an approved helper if it is imported from one of these files, and local
    // definitions that shadow an approved name are reported.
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
// git global options (git(1)) that take the next argument as their value.
const GIT_OPTIONS_WITH_VALUE = [
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
  '--attr-source',
];
// git global options that take no separate value. `--exec-path` and `--list-cmds` take one only as `=value`.
const GIT_FLAGS = [
  '-p',
  '--paginate',
  '-P',
  '--no-pager',
  '--bare',
  '--exec-path',
  '--html-path',
  '--man-path',
  '--info-path',
  '--no-replace-objects',
  '--no-lazy-fetch',
  '--no-optional-locks',
  '--no-advice',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
];
// git global options that print something and ignore the rest of the command line for running.
const GIT_TERMINAL_OPTIONS = ['-h', '--help', '-v', '--version'];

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
 * Extracts the program and arguments of a child-process call when the program is statically known.
 * An argument that is not a static string (a variable, or a template with substitutions) is `null`,
 * so later arguments keep their positions; the list ends at a spread element, after which positions
 * are unknown.
 * @param {import('acorn').Node} call
 * @param {string} fnName
 * @param {(text: string) => string[]} [splitWords] - Splits a shell command line into words; by
 *   default at whitespace, with quotes left in place
 * @returns {{ program: string, args: (string|null)[] }|null}
 */
export function processCommand(call, fnName, splitWords = (text) => text.trim().split(/\s+/)) {
  const [first, second] = call.arguments;
  const firstString = staticString(first);
  if (firstString === null) {
    return null;
  }
  if (fnName.startsWith('exec') && !fnName.startsWith('execFile')) {
    // Shell-style: the whole command line is one string. A token that touches a substitution is unknown.
    const text = first.type === 'TemplateLiteral' ? first.quasis.map((q) => q.value.cooked).join(DYNAMIC) : first.value;
    const tokens = splitWords(text).map((token) => (token.includes(DYNAMIC) ? null : token));
    return tokens[0] ? { program: tokens[0], args: tokens.slice(1) } : null;
  }
  const args = [];
  if (second?.type === 'ArrayExpression') {
    for (const element of second.elements) {
      if (element?.type === 'SpreadElement') {
        break;
      }
      const value = staticString(element ?? undefined);
      args.push(value?.complete ? value.text : null);
    }
  }
  return { program: firstString.text, args };
}

/** Stands in for a template substitution while a shell command line is split into tokens. */
const DYNAMIC = '\u0000';

/**
 * Returns the words that may be the git subcommand, skipping global options such as `-C <dir>`.
 * Usually that is one word. After an option this rule does not know, or a word that is not a static
 * string (it may be an option), the next word may be a value or the subcommand, so both candidates
 * are returned: the rule fails closed.
 * @param {(string|null)[]} args
 * @returns {string[]}
 */
export function gitSubcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (GIT_TERMINAL_OPTIONS.includes(arg)) {
      return [];
    }
    if (GIT_OPTIONS_WITH_VALUE.includes(arg)) {
      i++;
    } else if (arg !== null && !arg.startsWith('-')) {
      return [arg];
    } else if (arg === null || (!GIT_FLAGS.includes(arg) && !/^--[^=]+=/.test(arg))) {
      const next = args[i + 1];
      return [...(typeof next === 'string' ? [next] : []), ...gitSubcommand(args.slice(i + 2))];
    }
  }
  return [];
}

/**
 * Decides whether a statically known child-process command performs network access.
 * @param {{ program: string, args: (string|null)[] }} command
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
    const known = command.args.slice(0, 2);
    const shown = known.includes(null) ? known.slice(0, known.indexOf(null)) : known;
    return local ? null : ['gh', ...shown].join(' ');
  }
  if (program === 'git') {
    const sub = gitSubcommand(command.args).find((word) => options.gitNetworkSubcommands.includes(word));
    return sub === undefined ? null : `git ${sub}`;
  }
  return null;
}

/**
 * Returns the called name: `f` for `f()`, `m` for `a.b.m()`, or null for anything else.
 * @param {import('acorn').Node} callee
 * @returns {string|null}
 */
export function calleeName(callee) {
  if (callee.type === 'Identifier') {
    return callee.name;
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

/**
 * Function methods that call, or bind, the function they are read from: `fetch.call(globalThis, url)`
 * runs `fetch(url)`, and `fetch.bind(globalThis)` makes a callable copy of it.
 */
export const CALL_FORWARDERS = ['call', 'apply', 'bind'];

/**
 * Returns the arguments a `.call`, `.apply` or `.bind` call passes on to the function, after the
 * `this` argument. For `.apply` they are only known when the list is an array literal.
 * @param {import('acorn').Node} call
 * @param {string} method
 * @returns {import('acorn').Node[]}
 */
export function forwardedArguments(call, method) {
  if (method !== 'apply') {
    return call.arguments.slice(1);
  }
  const list = call.arguments[1];
  return list?.type === 'ArrayExpression' ? list.elements : [];
}

/**
 * Classifies a call expression as a remote call. Returns a stable label, or null if not remote.
 * A remote function called through `.call` or `.apply` is classified as a direct call. A `.bind` copy
 * is reported where it is made, since the copy can be called anywhere.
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
  if (callee.type === 'MemberExpression' && CALL_FORWARDERS.includes(name)) {
    const forwarded = { type: 'CallExpression', callee: callee.object, arguments: forwardedArguments(call, name) };
    const label = classifyCall(forwarded, options);
    if (label !== null) {
      return label;
    }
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
 * @param {(callee: import('acorn').Node) => boolean} isApprovedCallee
 * @returns {boolean}
 */
export function insideApprovedHelper(node, parentOf, isApprovedCallee) {
  for (let n = parentOf(node); n; n = parentOf(n)) {
    const parent = parentOf(n);
    if (
      isFunction(n) &&
      parent?.type === 'CallExpression' &&
      parent.arguments.includes(n) &&
      isApprovedCallee(parent.callee)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Decides which callees count as the approved helper in one file.
 *
 * Without a configured `helperSource`, any callee named like an approved helper counts. With one,
 * only identifiers imported under an approved name from the helper source or one of its copies
 * count (the helper files themselves may call it by name), so a same-named local function is not
 * mistaken for the real helper.
 * @param {string} file - Repository-relative path
 * @param {import('acorn').Node[]} nodes
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {(callee: import('acorn').Node) => boolean}
 */
export function approvedCallee(file, nodes, options) {
  if (!options.helperSource || helperFiles(options).includes(file)) {
    return (callee) => options.approvedHelpers.includes(calleeName(callee));
  }
  const bound = new Set();
  for (const node of nodes) {
    if (node.type === 'ImportDeclaration' && helperFiles(options).includes(resolveImport(file, node.source.value))) {
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportSpecifier' && options.approvedHelpers.includes(keyName(spec.imported, false))) {
          bound.add(spec.local.name);
        }
      }
    }
  }
  return (callee) => callee.type === 'Identifier' && bound.has(callee.name);
}

function helperFiles(options) {
  return [options.helperSource, ...options.helperCopies];
}

/**
 * Resolves a relative import specifier against the importing file (both repository-relative).
 * @param {string} file
 * @param {string} source
 * @returns {string|null} The resolved path, or null for a package import
 */
export function resolveImport(file, source) {
  if (!source.startsWith('./') && !source.startsWith('../')) {
    return null;
  }
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), source));
}

/**
 * Names declared by a node: function and class names, variables and parameters.
 * @param {import('acorn').Node} node
 * @returns {import('acorn').Node[]} Identifier nodes
 */
function declaredIdentifiers(node) {
  if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
    return [node.id];
  }
  if (isFunction(node)) {
    return [...(node.id ? [node.id] : []), ...node.params.filter((p) => p.type === 'Identifier')];
  }
  return [];
}

const VALUE_WRAPPERS = ['LogicalExpression', 'ConditionalExpression'];

/**
 * Reports whether an expression is used as a value that can later be called: assigned, passed,
 * returned or stored, rather than called, read through, tested or bound by a pattern.
 * @param {import('acorn').Node} node
 * @param {(node: import('acorn').Node) => import('acorn').Node|null} parentOf
 * @returns {boolean}
 */
export function usedAsValue(node, parentOf) {
  let child = node;
  let parent = parentOf(node);
  while (parent && VALUE_WRAPPERS.includes(parent.type) && parent.test !== child) {
    child = parent;
    parent = parentOf(parent);
  }
  switch (parent?.type) {
    case 'VariableDeclarator':
      return parent.init === child;
    case 'AssignmentExpression':
      return parent.right === child;
    case 'Property':
      return parent.value === child && parentOf(parent)?.type === 'ObjectExpression';
    case 'CallExpression':
    case 'NewExpression':
      return parent.arguments.includes(child);
    case 'ReturnStatement':
    case 'ArrayExpression':
      return true;
    case 'ArrowFunctionExpression':
      return parent.body === child;
    default:
      return false;
  }
}

/**
 * Classifies a remote function referenced without being called, such as
 * `const get = octokit.rest.pulls.get` or `const { get } = octokit.rest.pulls`.
 * @param {import('acorn').Node} node
 * @param {(node: import('acorn').Node) => import('acorn').Node|null} parentOf
 * @param {typeof DEFAULT_OPTIONS.js} options
 * @returns {string|null}
 */
export function classifyReference(node, parentOf, options) {
  const asCall = (callee) => classifyCall({ type: 'CallExpression', callee, arguments: [] }, options);
  if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern' && node.init) {
    for (const prop of node.id.properties) {
      if (prop.type === 'Property' && !prop.computed) {
        const label = asCall({ type: 'MemberExpression', object: node.init, property: prop.key, computed: false });
        if (label !== null) {
          return label;
        }
      }
    }
    return null;
  }
  if (node.type !== 'Identifier' && node.type !== 'MemberExpression') {
    return null;
  }
  const parent = parentOf(node);
  if (parent?.type === 'MemberExpression' && parent.object === node) {
    return null; // only the whole chain is a function value
  }
  if (!usedAsValue(node, parentOf)) {
    return null;
  }
  if (parent?.type === 'CallExpression' && classifyCall(parent, options) !== null) {
    return null; // e.g. `octokit.paginate(octokit.rest.issues.list)`: the outer call is checked
  }
  if (parent?.type === 'CallExpression' && wrapsInPlace(parent, node, parentOf)) {
    return null;
  }
  return asCall(node);
}

/**
 * Reports whether `call` decorates a remote function in place, as in
 * `octokit.graphql = wrap(octokit.graphql)`. Callers still call `octokit.graphql(...)` by its
 * remote name, so those calls are checked where they happen.
 * @param {import('acorn').Node} call
 * @param {import('acorn').Node} node
 * @param {(node: import('acorn').Node) => import('acorn').Node|null} parentOf
 * @returns {boolean}
 */
function wrapsInPlace(call, node, parentOf) {
  const assignment = parentOf(call);
  if (assignment?.type !== 'AssignmentExpression' || assignment.right !== call) {
    return false;
  }
  const target = dottedName(assignment.left);
  return target !== null && target === dottedName(node);
}

function checkJsFile(ctx, file, options) {
  const analysis = ctx.analyzeJs(file);
  const ordinal = createOrdinals();
  const findings = [];
  const isApprovedCallee = approvedCallee(file, analysis.nodes, options);
  const report = (node, label, message) => {
    const unit = analysis.unitOf(node);
    findings.push(
      makeFinding({
        rule: id,
        file,
        line: node.loc.start.line,
        col: node.loc.start.column + 1,
        symbol: unit.symbol,
        detail: ordinal(unit.symbol, label),
        message,
      }),
    );
  };
  const helpers = options.approvedHelpers.join(', ');
  const checkDefinitions = options.helperSource && !helperFiles(options).includes(file);
  for (const node of analysis.nodes) {
    if (checkDefinitions) {
      for (const ident of declaredIdentifiers(node)) {
        if (options.approvedHelpers.includes(ident.name)) {
          report(
            ident,
            `defines ${ident.name}`,
            `\`${ident.name}\` shadows the approved retry helper; import it from ${options.helperSource} or a copy`,
          );
        }
      }
    }
    if (node.type !== 'CallExpression') {
      // A value is reported even inside an approved helper's callback: it can be stored outside
      // the callback (`withRetry(() => { saved = fetch; })`) and called later without a retry.
      const label = classifyReference(node, analysis.parentOf, options);
      if (label !== null) {
        report(
          node,
          `reference ${label}`,
          `remote function \`${label}\` is used as a value; call it directly inside an approved retry helper (${helpers})`,
        );
      }
      continue;
    }
    const label = classifyCall(node, options);
    if (label === null || insideApprovedHelper(node, analysis.parentOf, isApprovedCallee)) {
      continue;
    }
    report(node, label, `remote call \`${label}\` is not wrapped in an approved retry helper (${helpers})`);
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
