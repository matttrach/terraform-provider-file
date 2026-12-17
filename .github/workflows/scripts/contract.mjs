#!/usr/bin/env node
/**
 * contract.mjs - Checks a repository against the portable CI contract.
 *
 * The CI product in .github/ talks to a repository only through GNU make
 * targets. This module verifies the targets exist and parses/validates the
 * `make ci-config` output. The specification is .github/ci/CONTRACT.md; the
 * constants below must stay in sync with it (a small test enforces this).
 *
 * Usage:
 *   node contract.mjs check  [--dir DIR] [--github-output FILE] [--json]
 *   node contract.mjs config [--dir DIR]
 *
 * Exit codes: 0 compliant, 1 contract violation, 2 environment/usage error.
 *
 * Only Node.js builtins are used so the checker runs on a bare runner.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTRACT_VERSION = '1';

/** Make targets every repository must provide. */
export const REQUIRED_TARGETS = Object.freeze([
  'ci-config',
  'lint',
  'build',
  'test-small',
  'test-medium',
  'test-large',
  'test-large-cleanup',
  'deps-check',
]);

const LIST_SEPARATOR = /[\s,]+/;
// A GitHub login, optionally with the `[bot]` suffix of an app account (github-actions[bot]),
// matched exactly by check-maintainer.js.
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/;
const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;
// Forwarded secrets are exported to every later step of the job, so a name the runner, a shell,
// a language runtime or a tool reads as configuration could change what those steps execute.
// GITHUB_/ACTIONS_/RUNNER_ belong to the runner, CI_ to this product, and the rest configure the
// dynamic loader, git, the gh CLI (GH_TOKEN, GH_HOST, GH_REPO...), nix and npm. AWS_ is reserved
// whole: the OIDC role session (CI_AWS_ROLE_ARN) sets the credentials, and the AWS SDKs and CLI
// read dozens of AWS_* settings (AWS_ENDPOINT_URL*, AWS_CONFIG_FILE, AWS_SHARED_CREDENTIALS_FILE,
// AWS_PROFILE, AWS_CA_BUNDLE, ...) that could redirect traffic or replace the credential source.
export const RESERVED_SECRET_PREFIXES = Object.freeze([
  'GITHUB_',
  'ACTIONS_',
  'RUNNER_',
  'CI_',
  'AWS_',
  'LD_',
  'DYLD_',
  'BASH_FUNC_',
  'GIT_',
  'GH_',
  'NIX_',
  'NPM_CONFIG_',
]);
/** Environment variables GNU make reads as its own configuration. */
const MAKE_CONTROL_VARIABLES = Object.freeze([
  'MAKEFLAGS',
  'GNUMAKEFLAGS',
  'MFLAGS',
  'MAKEOVERRIDES',
  'MAKEFILES',
  'MAKELEVEL',
]);
export const RESERVED_SECRET_NAMES = Object.freeze([
  // Shell and process environment.
  'PATH',
  'HOME',
  'SHELL',
  'TMPDIR',
  'ENV',
  'BASH_ENV',
  'IFS',
  'CDPATH',
  'PS4',
  'PROMPT_COMMAND',
  'SHELLOPTS',
  'BASHOPTS',
  'GLOBIGNORE',
  // GNU make: every contract target runs through make, which reads its options (MAKEFLAGS,
  // GNUMAKEFLAGS, MFLAGS), command-line variable overrides (MAKEOVERRIDES), extra makefiles to
  // load first (MAKEFILES) and recursion depth (MAKELEVEL) from the environment.
  ...MAKE_CONTROL_VARIABLES,
  // Language runtimes and toolchains.
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PYTHONHOME',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
  'GOFLAGS',
  'GOPROXY',
  'GOSUMDB',
  'GONOSUMDB',
  'GOPRIVATE',
  'GOINSECURE',
  'GOTOOLCHAIN',
  // Network trust and routing.
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
]);
const AWS_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/;
const AWS_REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;

/**
 * Splits a comma/space separated list value.
 * @param {string} value - Raw value
 * @returns {string[]} Non-empty items
 */
export function splitList(value) {
  return value.split(LIST_SEPARATOR).filter((item) => item.length > 0);
}

/**
 * Keys accepted in `make ci-config` output.
 * `output` is the name used for reusable-workflow outputs.
 * `validate` returns an error message or null.
 */
export const CONFIG_KEYS = Object.freeze({
  CI_CONTRACT_VERSION: {
    output: 'contract_version',
    required: true,
    default: '',
    validate: (v) => (v === CONTRACT_VERSION ? null : `must be ${CONTRACT_VERSION} (got "${v}")`),
  },
  CI_PRODUCT_PATHS: {
    output: 'product_paths',
    required: false,
    default: '',
    validate: (v) => {
      // Paths are compared with GitHub's repository-relative file names by whole segments
      // (product-paths.js), so they must already be in that form: no leading "/", no "." or ".." segments.
      const bad = splitList(v).filter((p) => p.startsWith('/') || p.split('/').some((s) => s === '.' || s === '..'));
      return bad.length
        ? `paths must be relative to the repository root with no '.' or '..' segments (e.g. internal/): ${bad.join(', ')}`
        : null;
    },
  },
  CI_RELEASE_MAINTAINERS: {
    output: 'release_maintainers',
    required: false,
    default: '',
    validate: (v) => {
      const bad = splitList(v).filter((login) => !GITHUB_LOGIN.test(login));
      return bad.length ? `invalid GitHub login(s): ${bad.join(', ')}` : null;
    },
  },
  CI_AWS_ROLE_ARN: {
    output: 'aws_role_arn',
    required: false,
    default: '',
    validate: (v) => (v === '' || AWS_ROLE_ARN.test(v) ? null : `not an IAM role ARN: "${v}"`),
  },
  CI_AWS_REGION: {
    output: 'aws_region',
    required: false,
    default: '',
    validate: (v) => (v === '' || AWS_REGION.test(v) ? null : `not an AWS region: "${v}"`),
  },
  CI_AWS_ROLE_DURATION_SECONDS: {
    output: 'aws_role_duration_seconds',
    required: false,
    default: '3600',
    validate: (v) => {
      const n = Number(v);
      return /^\d+$/.test(v) && n >= 900 && n <= 43200 ? null : `must be an integer from 900 to 43200 (got "${v}")`;
    },
  },
  CI_FORWARD_SECRETS: {
    output: 'forward_secrets',
    required: false,
    default: '',
    validate: (v) => {
      const names = splitList(v);
      const bad = names.filter((n) => !SECRET_NAME.test(n));
      if (bad.length) {
        return `invalid secret name(s): ${bad.join(', ')}`;
      }
      const reserved = names.filter(
        (n) => RESERVED_SECRET_PREFIXES.some((prefix) => n.startsWith(prefix)) || RESERVED_SECRET_NAMES.includes(n),
      );
      return reserved.length
        ? `reserved secret name(s) may not be forwarded: ${reserved.join(', ')} (reserved prefixes ${RESERVED_SECRET_PREFIXES.join(', ')}; see CI_FORWARD_SECRETS in .github/ci/CONTRACT.md for the reserved names; AWS access goes through CI_AWS_ROLE_ARN)`
        : null;
    },
  },
});

/**
 * Parses the `# Files` section of a `make -p` database.
 * @param {string} text - Output of `make -pRrq`
 * @returns {Map<string, { prerequisites: string[], hasRecipe: boolean }>} Real targets
 */
export function parseMakeDatabase(text) {
  const targets = new Map();
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf('# Files');
  if (start === -1) {
    return targets;
  }
  const end = lines.findIndex((line, i) => i > start && /^# (Finished Make data base|VPATH Search Paths)/.test(line));
  const section = lines.slice(start + 1, end === -1 ? lines.length : end);

  // Entries are separated by blank lines.
  const blocks = [];
  let current = [];
  for (const line of section) {
    if (line.trim() === '') {
      if (current.length) {
        blocks.push(current);
      }
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) {
    blocks.push(current);
  }

  const assignment = /^[^\s:#][^:]*:\s+(?:(?:export|override|private|unexport)\s+)*[^\s=:]+\s*(?::{1,3}=|\?=|\+=|!=|=)/;
  const rule = /^([^\s#:][^:]*?)(::?)(?!=)\s*(.*)$/;

  for (const block of blocks) {
    if (block.some((line) => line.startsWith('# Not a target:'))) {
      continue;
    }
    let name = null;
    const prerequisites = [];
    let hasRecipe = false;
    for (const line of block) {
      if (line.startsWith('\t')) {
        hasRecipe = true;
        continue;
      }
      if (line.startsWith('#') || assignment.test(line)) {
        continue;
      }
      const match = rule.exec(line);
      if (match && name === null) {
        name = match[1].trim();
        prerequisites.push(...match[3].split(/\s+/).filter((p) => p && p !== '|'));
      }
    }
    if (name === null) {
      continue;
    }
    const existing = targets.get(name) || { prerequisites: [], hasRecipe: false };
    existing.prerequisites.push(...prerequisites);
    existing.hasRecipe = existing.hasRecipe || hasRecipe;
    targets.set(name, existing);
  }
  return targets;
}

/**
 * Lists required targets that are missing or are empty stubs.
 * @param {Map<string, { prerequisites: string[], hasRecipe: boolean }>} targets - From parseMakeDatabase
 * @param {readonly string[]} [required] - Target names
 * @returns {{ target: string, reason: string }[]} Problems
 */
export function findMissingTargets(targets, required = REQUIRED_TARGETS) {
  const problems = [];
  for (const target of required) {
    const entry = targets.get(target);
    if (!entry) {
      problems.push({ target, reason: 'not defined' });
    } else if (!entry.hasRecipe && entry.prerequisites.length === 0) {
      problems.push({ target, reason: 'has no recipe or prerequisites (a no-op must print a message and exit 0)' });
    } else if (target === 'ci-config' && entry.prerequisites.length > 0) {
      // ci-config runs on a bare runner before anything is built, so it may not pull in other targets.
      problems.push({
        target,
        reason: `must not have prerequisites, including order-only ones (got: ${entry.prerequisites.join(' ')})`,
      });
    }
  }
  return problems;
}

/**
 * Parses `make ci-config` output.
 * @param {string} text - KEY=VALUE lines; blank lines and # comments are ignored
 * @returns {{ values: Record<string, string>, errors: string[] }} Parsed values and syntax errors
 */
export function parseCiConfig(text) {
  const values = {};
  const errors = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      return;
    }
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      errors.push(`line ${index + 1}: expected KEY=VALUE, got "${line}"`);
      return;
    }
    const [, key, value] = match;
    if (Object.hasOwn(values, key)) {
      errors.push(`line ${index + 1}: duplicate key ${key}`);
      return;
    }
    values[key] = value.trim();
  });
  return { values, errors };
}

/**
 * Validates parsed ci-config values and applies defaults.
 * @param {Record<string, string>} values - From parseCiConfig
 * @returns {{ config: Record<string, string>, errors: string[] }} Every known key with its effective value
 */
export function validateCiConfig(values) {
  const errors = [];
  const config = {};
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(CONFIG_KEYS, key)) {
      errors.push(`${key}: unknown key (contract v${CONTRACT_VERSION})`);
    }
  }
  for (const [key, spec] of Object.entries(CONFIG_KEYS)) {
    const provided = Object.hasOwn(values, key) && values[key] !== '';
    if (!provided && spec.required) {
      errors.push(`${key}: required`);
      continue;
    }
    const value = provided ? values[key] : spec.default;
    const problem = spec.validate(value);
    if (problem) {
      errors.push(`${key}: ${problem}`);
    }
    config[key] = value;
  }
  if (config.CI_AWS_ROLE_ARN && !config.CI_AWS_REGION) {
    errors.push('CI_AWS_REGION: required when CI_AWS_ROLE_ARN is set');
  }
  return { config, errors };
}

class EnvironmentError extends Error {}

/**
 * Environment for child make processes: inherited make configuration (options, overrides, extra
 * makefiles, recursion depth) must not change what the check reads or runs.
 */
function makeEnv(extra = {}) {
  const env = { ...process.env, LC_ALL: 'C', ...extra };
  for (const name of MAKE_CONTROL_VARIABLES) {
    delete env[name];
  }
  return env;
}

function runMake(dir, args) {
  const result = spawnSync('make', args, { cwd: dir, env: makeEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) {
    throw new EnvironmentError(`could not run make: ${result.error.message}`);
  }
  return result;
}

function findMakefile(dir) {
  return ['GNUmakefile', 'makefile', 'Makefile'].find((name) => fs.existsSync(path.join(dir, name))) || null;
}

/**
 * Checks a repository directory against the contract.
 * Reads the make database without running any recipe, then runs only `make ci-config`.
 * @param {string} dir - Repository root
 * @returns {{ ok: boolean, makefile: string|null, missingTargets: object[], configErrors: string[], config: Record<string,string> }} Result
 */
export function checkRepository(dir) {
  const makefile = findMakefile(dir);
  if (!makefile) {
    return {
      ok: false,
      makefile: null,
      missingTargets: REQUIRED_TARGETS.map((target) => ({ target, reason: 'no GNUmakefile/makefile/Makefile' })),
      configErrors: [],
      config: {},
    };
  }

  // -p prints the database, -q runs no recipes, -R/-r drop built-ins; the probe target never exists.
  const db = runMake(dir, ['-pRrq', '__ci_contract_probe__']);
  if (!db.stdout.includes('# Files')) {
    throw new EnvironmentError(`make did not print a database:\n${db.stderr.trim()}`);
  }
  const missingTargets = findMissingTargets(parseMakeDatabase(db.stdout));

  let configErrors = [];
  let config = {};
  if (!missingTargets.some((p) => p.target === 'ci-config')) {
    const run = runMake(dir, ['--no-print-directory', '-s', 'ci-config']);
    if (run.status !== 0) {
      configErrors.push(`make ci-config exited ${run.status}: ${run.stderr.trim()}`);
    } else {
      const parsed = parseCiConfig(run.stdout);
      const validated = validateCiConfig(parsed.values);
      configErrors = [...parsed.errors, ...validated.errors];
      config = validated.config;
    }
  }
  return {
    ok: missingTargets.length === 0 && configErrors.length === 0,
    makefile,
    missingTargets,
    configErrors,
    config,
  };
}

/**
 * Formats the effective config as GitHub step outputs.
 * @param {Record<string, string>} config - From validateCiConfig
 * @returns {string} name=value lines
 */
export function toGithubOutputs(config) {
  return Object.entries(CONFIG_KEYS)
    .map(([key, spec]) => `${spec.output}=${(config[key] ?? spec.default).replace(/[\r\n]/g, '')}`)
    .join('\n');
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, dir: process.cwd(), githubOutput: null, json: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--dir' || arg === '--github-output') {
      const value = rest[++i];
      if (!value) {
        throw new EnvironmentError(`${arg} needs a value`);
      }
      if (arg === '--dir') {
        options.dir = path.resolve(value);
      } else {
        options.githubOutput = value;
      }
    } else if (arg === '--json') {
      options.json = true;
    } else {
      throw new EnvironmentError(`unknown argument: ${arg}`);
    }
  }
  if (command !== 'check' && command !== 'config') {
    throw new EnvironmentError('usage: contract.mjs <check|config> [--dir DIR] [--github-output FILE] [--json]');
  }
  return options;
}

function out(line) {
  process.stdout.write(`${line}\n`);
}

function report(result) {
  out(`CI contract v${CONTRACT_VERSION} (${result.makefile || 'no makefile'})`);
  for (const target of REQUIRED_TARGETS) {
    const problem = result.missingTargets.find((p) => p.target === target);
    out(`  ${problem ? 'FAIL' : 'ok  '} make ${target}${problem ? ` - ${problem.reason}` : ''}`);
  }
  for (const error of result.configErrors) {
    out(`  FAIL ci-config ${error}`);
  }
  out(result.ok ? 'Contract satisfied.' : 'Contract violated; see .github/ci/CONTRACT.md');
}

/**
 * CLI entrypoint.
 * @param {string[]} argv - Arguments after the script name
 * @returns {number} Exit code
 */
export function main(argv) {
  try {
    const options = parseArgs(argv);
    const result = checkRepository(options.dir);
    if (options.command === 'config') {
      if (!result.ok) {
        report(result);
        return 1;
      }
      for (const [key, value] of Object.entries(result.config)) {
        out(`${key}=${value}`);
      }
      return 0;
    }
    if (options.json) {
      out(JSON.stringify(result, null, 2));
    } else {
      report(result);
    }
    if (result.ok && options.githubOutput) {
      fs.appendFileSync(options.githubOutput, `${toGithubOutputs(result.config)}\n`);
    }
    return result.ok ? 0 : 1;
  } catch (err) {
    process.stderr.write(`contract.mjs: ${err.message}\n`);
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
