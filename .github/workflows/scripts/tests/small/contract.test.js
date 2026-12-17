import test from 'node:test';
import assert from 'node:assert';
import {
  CONFIG_KEYS,
  REQUIRED_TARGETS,
  RESERVED_SECRET_NAMES,
  findMissingTargets,
  parseCiConfig,
  parseMakeDatabase,
  toGithubOutputs,
  validateCiConfig,
} from '../../contract.mjs';

// Trimmed excerpt of `LC_ALL=C make -pRrq __ci_contract_probe__` output.
const DATABASE = [
  '# Variables',
  'CC = cc',
  '',
  '# Files',
  '',
  '# Not a target:',
  'GNUmakefile:',
  '#  Implicit rule search has been done.',
  '',
  'lint: lint-go lint-js',
  '#  Phony target (prerequisite of .PHONY).',
  '',
  'lint-go:',
  "#  recipe to execute (from 'GNUmakefile', line 4):",
  '\tgolangci-lint run',
  '',
  'stub:',
  '#  Phony target (prerequisite of .PHONY).',
  '',
  'test-large: IDENTIFIER := ',
  'test-large: test-acc',
  '#  Phony target (prerequisite of .PHONY).',
  '',
  'deps-check: | order-only',
  '',
  '# Not a target:',
  'ghost: real-looking-prereq',
  '\techo never',
  '',
  'all:: one',
  '',
  'all:: two',
  '\techo two',
  '',
  '# VPATH Search Paths',
  'later: not-a-file-entry',
].join('\n');

test('parseMakeDatabase', async (t) => {
  const targets = parseMakeDatabase(DATABASE);

  await t.test('reads aggregate targets and recipes', () => {
    assert.deepStrictEqual(targets.get('lint'), { prerequisites: ['lint-go', 'lint-js'], hasRecipe: false });
    assert.deepStrictEqual(targets.get('lint-go'), { prerequisites: [], hasRecipe: true });
  });

  await t.test('keeps stubs so they can be reported', () => {
    assert.deepStrictEqual(targets.get('stub'), { prerequisites: [], hasRecipe: false });
  });

  await t.test('ignores target-specific variable lines', () => {
    assert.deepStrictEqual(targets.get('test-large'), { prerequisites: ['test-acc'], hasRecipe: false });
  });

  await t.test('drops the order-only separator', () => {
    assert.deepStrictEqual(targets.get('deps-check').prerequisites, ['order-only']);
  });

  await t.test('skips entries marked "Not a target" and anything outside # Files', () => {
    assert.strictEqual(targets.has('ghost'), false);
    assert.strictEqual(targets.has('GNUmakefile'), false);
    assert.strictEqual(targets.has('CC'), false);
    assert.strictEqual(targets.has('later'), false);
  });

  await t.test('merges double-colon rules', () => {
    assert.deepStrictEqual(targets.get('all'), { prerequisites: ['one', 'two'], hasRecipe: true });
  });

  await t.test('returns nothing when there is no # Files section', () => {
    assert.strictEqual(parseMakeDatabase('make: *** nothing').size, 0);
  });
});

test('findMissingTargets', async (t) => {
  await t.test('reports undefined targets and stubs', () => {
    const targets = parseMakeDatabase(DATABASE);
    const problems = findMissingTargets(targets, ['lint', 'stub', 'nope']);
    assert.deepStrictEqual(
      problems.map((p) => p.target),
      ['stub', 'nope'],
    );
    assert.match(problems[0].reason, /no recipe or prerequisites/);
    assert.strictEqual(problems[1].reason, 'not defined');
  });

  await t.test('defaults to the contract targets', () => {
    assert.strictEqual(findMissingTargets(new Map()).length, REQUIRED_TARGETS.length);
  });

  await t.test('rejects prerequisites on ci-config, including order-only ones', () => {
    for (const prerequisites of [['build'], ['order-only']]) {
      const targets = new Map([['ci-config', { prerequisites, hasRecipe: true }]]);
      const [problem] = findMissingTargets(targets, ['ci-config']);
      assert.strictEqual(problem?.target, 'ci-config', prerequisites.join());
      assert.match(problem.reason, /must not have prerequisites/);
    }
    const plain = new Map([['ci-config', { prerequisites: [], hasRecipe: true }]]);
    assert.deepStrictEqual(findMissingTargets(plain, ['ci-config']), []);
  });
});

test('parseCiConfig', async (t) => {
  await t.test('parses KEY=VALUE lines, ignoring blanks and comments', () => {
    const { values, errors } = parseCiConfig('# comment\n\nCI_CONTRACT_VERSION=1\r\nCI_PRODUCT_PATHS = \nCI_X=a=b  \n');
    assert.deepStrictEqual(errors, ['line 4: expected KEY=VALUE, got "CI_PRODUCT_PATHS ="']);
    assert.deepStrictEqual(values, { CI_CONTRACT_VERSION: '1', CI_X: 'a=b' });
  });

  await t.test('rejects duplicates and lowercase keys', () => {
    const { errors } = parseCiConfig('CI_CONTRACT_VERSION=1\nCI_CONTRACT_VERSION=1\nlower=1');
    assert.strictEqual(errors.length, 2);
    assert.match(errors[0], /duplicate key CI_CONTRACT_VERSION/);
  });
});

test('validateCiConfig', async (t) => {
  await t.test('applies defaults for a minimal config', () => {
    const { config, errors } = validateCiConfig({ CI_CONTRACT_VERSION: '1' });
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(config.CI_AWS_ROLE_DURATION_SECONDS, '3600');
    assert.strictEqual(config.CI_PRODUCT_PATHS, '');
    assert.deepStrictEqual(Object.keys(config), Object.keys(CONFIG_KEYS));
  });

  await t.test('accepts a full valid config', () => {
    const { errors } = validateCiConfig({
      CI_CONTRACT_VERSION: '1',
      CI_PRODUCT_PATHS: 'src/, cmd/',
      CI_RELEASE_MAINTAINERS: 'octocat, hubot, github-actions[bot]',
      CI_AWS_ROLE_ARN: 'arn:aws:iam::123456789012:role/ci-role',
      CI_AWS_REGION: 'eu-central-1',
      CI_AWS_ROLE_DURATION_SECONDS: '28800',
      CI_FORWARD_SECRETS: 'ZONE DNS_TOKEN',
    });
    assert.deepStrictEqual(errors, []);
  });

  const invalid = [
    [{}, /CI_CONTRACT_VERSION: required/],
    [{ CI_CONTRACT_VERSION: '2' }, /must be 1/],
    [{ CI_CONTRACT_VERSION: '1', CI_UNKNOWN: 'x' }, /CI_UNKNOWN: unknown key/],
    [{ CI_CONTRACT_VERSION: '1', CI_PRODUCT_PATHS: '../etc' }, /relative to the repository root/],
    [{ CI_CONTRACT_VERSION: '1', CI_PRODUCT_PATHS: './internal/' }, /no '\.' or '\.\.' segments/],
    [{ CI_CONTRACT_VERSION: '1', CI_PRODUCT_PATHS: 'src/ internal/./x/' }, /internal\/\.\/x\//],
    [{ CI_CONTRACT_VERSION: '1', CI_RELEASE_MAINTAINERS: 'bad login!' }, /invalid GitHub login/],
    [
      { CI_CONTRACT_VERSION: '1', CI_RELEASE_MAINTAINERS: 'foo[app] [bot] foo[bot]x' },
      /foo\[app\], \[bot\], foo\[bot\]x/,
    ],
    [
      { CI_CONTRACT_VERSION: '1', CI_AWS_ROLE_ARN: 'arn:aws:iam::1:role/x', CI_AWS_REGION: 'us-west-2' },
      /not an IAM role ARN/,
    ],
    [
      { CI_CONTRACT_VERSION: '1', CI_AWS_ROLE_ARN: 'arn:aws:iam::123456789012:role/x' },
      /required when CI_AWS_ROLE_ARN/,
    ],
    [{ CI_CONTRACT_VERSION: '1', CI_AWS_REGION: 'mars' }, /not an AWS region/],
    [{ CI_CONTRACT_VERSION: '1', CI_AWS_ROLE_DURATION_SECONDS: '60' }, /900 to 43200/],
    [{ CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: 'lower' }, /invalid secret name/],
    [{ CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: 'GITHUB_TOKEN' }, /reserved secret name/],
    [
      { CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: 'ZONE AWS_ACCESS_KEY_ID' },
      /reserved secret name.*AWS_ACCESS_KEY_ID/,
    ],
    [{ CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: 'AWS_SESSION_TOKEN' }, /reserved secret name/],
    [{ CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: 'AWS_DEFAULT_REGION' }, /reserved secret name/],
  ];
  for (const [values, expected] of invalid) {
    await t.test(`rejects ${JSON.stringify(values)}`, () => {
      const { errors } = validateCiConfig(values);
      assert.ok(
        errors.some((e) => expected.test(e)),
        errors.join('\n'),
      );
    });
  }

  await t.test('rejects names that configure the shell, runtimes, tools or network', () => {
    const prefixed = [
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'BASH_FUNC_X',
      'GIT_SSH_COMMAND',
      'GH_TOKEN',
      'GH_HOST',
      'AWS_ENDPOINT_URL',
      'AWS_CONFIG_FILE',
      'AWS_SHARED_CREDENTIALS_FILE',
      'NIX_CONFIG',
      'NPM_CONFIG_X',
    ];
    for (const name of [...RESERVED_SECRET_NAMES, ...prefixed]) {
      const { errors } = validateCiConfig({ CI_CONTRACT_VERSION: '1', CI_FORWARD_SECRETS: `ZONE ${name}` });
      assert.ok(
        errors.some((e) => e.includes(`reserved secret name(s) may not be forwarded: ${name} (`)),
        `${name}: ${errors.join('\n')}`,
      );
    }
  });

  await t.test('matches reserved names exactly, not as prefixes of other names', () => {
    const { errors } = validateCiConfig({
      CI_CONTRACT_VERSION: '1',
      CI_FORWARD_SECRETS: 'PATHFINDER_TOKEN HOMEBREW_TOKEN GITLAB_TOKEN NODE_TOKEN ENVIRONMENT MAKEFLAGS_TOKEN',
    });
    assert.deepStrictEqual(errors, []);
  });
});

test('toGithubOutputs maps every key to a single-line output', () => {
  const { config } = validateCiConfig({ CI_CONTRACT_VERSION: '1', CI_PRODUCT_PATHS: 'src/' });
  const lines = toGithubOutputs(config).split('\n');
  assert.strictEqual(lines.length, Object.keys(CONFIG_KEYS).length);
  assert.ok(lines.includes('contract_version=1'));
  assert.ok(lines.includes('product_paths=src/'));
  assert.ok(lines.includes('aws_role_duration_seconds=3600'));
});
