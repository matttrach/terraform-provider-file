/**
 * ESLint flat config for the portable CI product (.github/).
 *
 * Self-contained on purpose: no imports, so it works with any ESLint >= 9
 * without installing npm packages in the host repository.
 * Run: eslint --no-config-lookup -c .github/ci/eslint.config.mjs .github
 */
const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  URL: 'readonly',
  Buffer: 'readonly',
  global: 'readonly',
};

export default [
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: nodeGlobals,
    },
    rules: {
      // Subset of eslint:recommended plus repository conventions.
      'no-undef': 'error',
      'no-unused-vars': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-const-assign': 'error',
      'no-duplicate-imports': 'error',
      'no-shadow': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: 'error',
      curly: 'error',
    },
  },
  // Scripts executed by workflows: async discipline and Actions-native logging.
  {
    files: ['**/workflows/scripts/*.js', '**/workflows/scripts/*.mjs'],
    rules: {
      'require-await': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression[callee.object.name="console"][callee.property.name="log"]',
          message: 'Use GitHub Actions core logging (or process.stdout for CLIs) instead of console.log.',
        },
      ],
    },
  },
];
