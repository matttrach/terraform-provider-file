import fs from 'node:fs';
import path from 'node:path';

/** Default configuration; a repository's rulecheck.config.json is deep-merged on top. */
export const DEFAULT_CONFIG = Object.freeze({
  scopes: {
    js: {
      include: ['**/*.js', '**/*.mjs'],
      exclude: ['**/*.test.js', '**/*.test.mjs', '**/tests/**', '**/testdata/**'],
    },
    go: {
      include: ['**/*.go'],
      exclude: ['**/*_test.go', '**/testdata/**'],
    },
  },
  rules: {},
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deep-merges plain objects. Arrays and scalars from `override` replace those in `base`.
 * @param {object} base
 * @param {object} override
 * @returns {object} A new object
 */
export function deepMerge(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override ?? {})) {
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
  }
  return out;
}

function assertStringArray(value, where) {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error(`rulecheck config: ${where} must be an array of strings`);
  }
}

/**
 * Validates the structural parts of a merged configuration that every rule depends on.
 * @param {object} config
 * @returns {object} The same config
 */
export function validateConfig(config) {
  for (const lang of ['js', 'go']) {
    const scope = config.scopes?.[lang];
    if (!isPlainObject(scope)) {
      throw new Error(`rulecheck config: scopes.${lang} must be an object`);
    }
    assertStringArray(scope.include, `scopes.${lang}.include`);
    assertStringArray(scope.exclude ?? [], `scopes.${lang}.exclude`);
  }
  if (!isPlainObject(config.rules)) {
    throw new Error('rulecheck config: rules must be an object');
  }
  return config;
}

/**
 * Loads `<root>/rulecheck.config.json` (or an explicit path) merged over the defaults.
 * A missing default config file is allowed; a missing explicit path is an error.
 * @param {string} root
 * @param {string} [configPath]
 * @returns {object}
 */
export function loadConfig(root, configPath) {
  const file = configPath ?? path.join(root, 'rulecheck.config.json');
  if (!fs.existsSync(file)) {
    if (configPath) {
      throw new Error(`rulecheck config not found: ${configPath}`);
    }
    return validateConfig(deepMerge(DEFAULT_CONFIG, {}));
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`rulecheck config ${file} is not valid JSON: ${err.message}`, { cause: err });
  }
  return validateConfig(deepMerge(DEFAULT_CONFIG, parsed));
}

/**
 * Resolves the effective file scope for one rule and language.
 * A rule may replace the scope entirely (`rules.<id>.scope.<lang>`) and/or add excludes
 * (`rules.<id>.exclude`). Without a configured scope, the rule's own default scope (if any) is
 * used, then the repository-wide `scopes.<lang>`.
 * @param {object} config
 * @param {string} ruleId
 * @param {'js'|'go'} lang
 * @param {{ include: string[], exclude?: string[] }} [ruleDefault]
 * @returns {{ include: string[], exclude: string[] }}
 */
export function ruleScope(config, ruleId, lang, ruleDefault) {
  const ruleConfig = config.rules[ruleId] ?? {};
  const base = ruleConfig.scope?.[lang] ?? ruleDefault ?? config.scopes[lang];
  return {
    include: base.include,
    exclude: [...(base.exclude ?? []), ...(ruleConfig.exclude ?? [])],
  };
}
