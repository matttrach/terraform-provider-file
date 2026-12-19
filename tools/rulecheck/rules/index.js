import * as architectureDocs from './architecture-docs.js';
import * as catchBinding from './catch-binding.js';
import * as noUntestedCode from './no-untested-code.js';
import * as remoteCallRetry from './remote-call-retry.js';
import * as remoteCallTimeout from './remote-call-timeout.js';
import * as skillDocs from './skill-docs.js';
import * as testSize from './test-size.js';

/**
 * Registered rules, in execution order. Each rule module exports `id`, `description`,
 * `languages`, and `check(ctx)`, and may export `defaultScope` (per-language include/exclude used
 * instead of the repository-wide scopes). Each must ship pass/fail fixtures under
 * `tools/rulecheck/testdata/<id>/` for every language it declares (enforced by the self-test).
 */
export const RULES = Object.freeze([
  architectureDocs,
  catchBinding,
  noUntestedCode,
  remoteCallRetry,
  remoteCallTimeout,
  skillDocs,
  testSize,
]);

/**
 * Looks up rules by ID. With no IDs, returns every rule.
 * @param {string[]} [ids]
 * @returns {typeof RULES[number][]}
 */
export function selectRules(ids) {
  if (!ids || ids.length === 0) {
    return [...RULES];
  }
  return ids.map((ruleId) => {
    const rule = RULES.find((r) => r.id === ruleId);
    if (!rule) {
      throw new Error(`unknown rule "${ruleId}" (known: ${RULES.map((r) => r.id).join(', ')})`);
    }
    return rule;
  });
}
