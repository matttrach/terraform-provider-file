import fs from 'node:fs';
import path from 'node:path';
import { ruleScope } from './config.js';
import { listFiles } from './files.js';
import { sortFindings } from './findings.js';
import { runGoEngine } from './go-engine.js';
import { analyzeJs } from './js-ast.js';
import { RULES, selectRules } from '../rules/index.js';

/**
 * @typedef {object} RuleContext
 * @property {string} root - Absolute scan root
 * @property {object} config - Full merged configuration
 * @property {object} options - `config.rules[<rule id>]` (may be empty)
 * @property {(lang: 'js'|'go') => string[]} files - In-scope files for this rule, sorted
 * @property {(file: string) => ReturnType<typeof analyzeJs>} analyzeJs - Cached parse of a JS file
 * @property {typeof runGoEngine} runGoEngine
 */

/**
 * @typedef {object} RuleResult
 * @property {string} id
 * @property {'clean'|'violations'|'error'} status
 * @property {string} [error]
 * @property {import('./findings.js').Finding[]} findings
 */

/**
 * Runs rules sequentially (for deterministic output) and never throws for rule failures:
 * a rule that cannot complete is reported with status "error", which fails the run.
 * @param {{ root: string, config: object, ruleIds?: string[] }} params
 * @returns {Promise<RuleResult[]>}
 */
export async function runRules({ root, config, ruleIds }) {
  const known = RULES.map((r) => r.id);
  for (const configured of Object.keys(config.rules)) {
    if (!known.includes(configured)) {
      throw new Error(`rulecheck config: unknown rule "${configured}" (known: ${known.join(', ')})`);
    }
  }
  const rules = selectRules(ruleIds);
  const absRoot = path.resolve(root);
  const parsed = new Map();
  const analyze = (file) => {
    if (!parsed.has(file)) {
      parsed.set(file, analyzeJs(fs.readFileSync(path.join(absRoot, file), 'utf8'), file));
    }
    return parsed.get(file);
  };

  const results = [];
  for (const rule of rules) {
    const ctx = {
      root: absRoot,
      config,
      options: config.rules[rule.id] ?? {},
      files: (lang) =>
        rule.languages.includes(lang)
          ? listFiles(absRoot, ruleScope(config, rule.id, lang, rule.defaultScope?.[lang]))
          : [],
      analyzeJs: analyze,
      runGoEngine,
    };
    try {
      const findings = sortFindings(await rule.check(ctx));
      results.push({ id: rule.id, status: findings.length > 0 ? 'violations' : 'clean', findings });
    } catch (err) {
      results.push({ id: rule.id, status: 'error', error: err.message, findings: [] });
    }
  }
  return results;
}
