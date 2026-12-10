import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

/**
 * JavaScript syntax-tree helpers shared by the JS rules.
 *
 * Findings are attributed to "units": named functions (declarations, variable-bound functions,
 * methods, object properties, assigned functions) or the pseudo-unit `<module>`. Anonymous
 * functions such as inline callbacks are folded into their nearest named ancestor, so symbols
 * stay stable and readable (e.g. `getOctokit/authStrategy`).
 */

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** Statement node types whose execution is tracked by `no-untested-code`. */
export const STATEMENT_TYPES = new Set([
  'ExpressionStatement',
  'ReturnStatement',
  'VariableDeclaration',
  'IfStatement',
  'ThrowStatement',
  'TryStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchStatement',
  'BreakStatement',
  'ContinueStatement',
  'LabeledStatement',
  'DebuggerStatement',
]);

const LOOP_HEADS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement']);

/**
 * Parses JavaScript as an ES module, falling back to a classic script.
 * @param {string} source
 * @param {string} file - Used in error messages
 * @returns {acorn.Program}
 */
export function parseJs(source, file) {
  const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true };
  try {
    return acorn.parse(source, { ...options, sourceType: 'module' });
  } catch (moduleErr) {
    try {
      return acorn.parse(source, { ...options, sourceType: 'script', allowReturnOutsideFunction: true });
    } catch (scriptErr) {
      throw new Error(`${file}: cannot parse JavaScript: ${moduleErr.message}`, { cause: scriptErr });
    }
  }
}

/**
 * @param {acorn.Node} node
 * @returns {boolean}
 */
export function isFunction(node) {
  return FUNCTION_TYPES.has(node.type);
}

/**
 * Returns a printable name for a property key.
 * @param {acorn.Node} key
 * @param {boolean} computed
 * @returns {string}
 */
export function keyName(key, computed) {
  if (!computed && key.type === 'Identifier') {
    return key.name;
  }
  if (key.type === 'PrivateIdentifier') {
    return `#${key.name}`;
  }
  if (key.type === 'Literal') {
    return String(key.value);
  }
  return '[computed]';
}

/**
 * Renders a callee/assignment target such as `octokit.rest.pulls.get` or `this.client.request`.
 * Returns null for expressions that have no simple dotted form.
 * @param {acorn.Node} node
 * @returns {string|null}
 */
export function dottedName(node) {
  if (node.type === 'Identifier') {
    return node.name;
  }
  if (node.type === 'ThisExpression') {
    return 'this';
  }
  if (node.type === 'MemberExpression') {
    const object = dottedName(node.object);
    return object === null ? null : `${object}.${keyName(node.property, node.computed)}`;
  }
  return null;
}

/**
 * Determines the name of a function node from its syntactic position, or null if anonymous.
 * @param {acorn.Node} node - A function node
 * @param {(node: acorn.Node) => acorn.Node|null} parentOf
 * @returns {string|null}
 */
export function functionName(node, parentOf) {
  const parent = parentOf(node);
  if (node.type === 'FunctionDeclaration') {
    return node.id ? node.id.name : 'default';
  }
  if (parent?.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier') {
    return parent.id.name;
  }
  if (parent?.type === 'AssignmentExpression' && parent.right === node) {
    return dottedName(parent.left);
  }
  if (parent?.type === 'Property' && parent.value === node) {
    return keyName(parent.key, parent.computed);
  }
  if ((parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && parent.value === node) {
    // MethodDefinition -> ClassBody -> ClassDeclaration/ClassExpression
    const classNode = parentOf(parentOf(parent));
    const className = classNode?.id?.name ?? '<class>';
    const kind = parent.kind === 'get' || parent.kind === 'set' ? `${parent.kind} ` : '';
    return `${className}.${kind}${keyName(parent.key, parent.computed)}`;
  }
  if (parent?.type === 'ExportDefaultDeclaration') {
    return 'default';
  }
  return node.id?.name ?? null;
}

/**
 * @typedef {object} Unit
 * @property {string} symbol
 * @property {acorn.Node|null} node - Function node, or null for `<module>`
 * @property {number} line
 * @property {number} col
 */

/**
 * Parses a file and indexes every node, its parent, and the named units.
 * @param {string} source
 * @param {string} file
 * @returns {{
 *   ast: acorn.Program,
 *   nodes: acorn.Node[],
 *   parentOf: (node: acorn.Node) => acorn.Node|null,
 *   moduleUnit: Unit,
 *   units: Map<acorn.Node, Unit>,
 *   unitOf: (node: acorn.Node) => Unit,
 *   statements: acorn.Node[],
 * }}
 */
export function analyzeJs(source, file) {
  const ast = parseJs(source, file);
  const nodes = [];
  const parents = new Map();
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    nodes.push(node);
    parents.set(node, ancestors.length > 1 ? ancestors[ancestors.length - 2] : null);
  });
  // Outer nodes before inner nodes so parent units get their symbols first.
  nodes.sort((a, b) => a.start - b.start || b.end - a.end);
  const parentOf = (node) => parents.get(node) ?? null;

  const moduleUnit = { symbol: '<module>', node: null, line: 1, col: 1 };
  const units = new Map();
  const enclosingUnit = (node) => {
    for (let n = parentOf(node); n; n = parentOf(n)) {
      if (units.has(n)) {
        return units.get(n);
      }
    }
    return moduleUnit;
  };
  const ordinals = new Map();
  for (const node of nodes) {
    if (!isFunction(node)) {
      continue;
    }
    const name = functionName(node, parentOf);
    if (name === null) {
      continue;
    }
    const owner = enclosingUnit(node);
    const base = owner === moduleUnit ? name : `${owner.symbol}/${name}`;
    const n = (ordinals.get(base) ?? 0) + 1;
    ordinals.set(base, n);
    units.set(node, {
      symbol: n === 1 ? base : `${base}#${n}`,
      node,
      line: node.loc.start.line,
      col: node.loc.start.column + 1,
    });
  }

  const statements = nodes.filter((node) => {
    if (!STATEMENT_TYPES.has(node.type)) {
      return false;
    }
    const parent = parentOf(node);
    return !(node.type === 'VariableDeclaration' && parent && LOOP_HEADS.has(parent.type));
  });

  return {
    ast,
    nodes,
    parentOf,
    moduleUnit,
    units,
    unitOf: (node) => units.get(node) ?? enclosingUnit(node),
    statements,
  };
}
