/**
 * Medium portability guard: product-owned files must not contain values that
 * belong to the host repository. Host values come from the host's own
 * interface (`make ci-config`) and its git remote, so the guard works in any
 * repository the product is installed into.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GITHUB_DIR, REPO_ROOT, run } from './helpers.js';
import { parseCiConfig, splitList } from '../../contract.mjs';

/** Values too generic to identify a repository. */
const GENERIC = new Set(['', 'true', 'false', '1', 'us-east-1', 'us-west-2', 'github', 'example-org', 'example-repo']);

function manifestEntries() {
  return fs
    .readFileSync(path.join(GITHUB_DIR, 'ci', 'manifest.txt'), 'utf8')
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

/**
 * Collects identifying values of the host repository.
 * @returns {{ value: string, source: string }[]} Forbidden values
 */
function hostValues() {
  const values = [];
  const remote = run('git', ['remote', 'get-url', 'origin'], { cwd: REPO_ROOT });
  if (remote.status === 0) {
    const match = remote.stdout.trim().match(/[/:]([^/:]+?)\/([^/]+?)(?:\.git)?$/);
    if (match) {
      values.push({ value: match[2], source: 'git remote repository name' });
    }
  }
  const config = run('make', ['--no-print-directory', '-s', 'ci-config'], { cwd: REPO_ROOT });
  if (config.status === 0) {
    const { values: cfg } = parseCiConfig(config.stdout);
    for (const login of splitList(cfg.CI_RELEASE_MAINTAINERS || '')) {
      values.push({ value: login, source: 'CI_RELEASE_MAINTAINERS' });
    }
    const arn = cfg.CI_AWS_ROLE_ARN || '';
    if (arn) {
      values.push({ value: arn, source: 'CI_AWS_ROLE_ARN' });
      const account = arn.match(/::(\d{12}):/);
      if (account) {
        values.push({ value: account[1], source: 'AWS account id' });
      }
      const role = arn.match(/:role\/(.+)$/);
      if (role) {
        values.push({ value: role[1], source: 'AWS role name' });
      }
    }
  }
  return values.filter(({ value }) => !GENERIC.has(value.toLowerCase()) && value.length >= 4);
}

describe('portability guard', () => {
  const forbidden = hostValues();

  it('finds host values to guard against', (t) => {
    if (forbidden.length === 0) {
      t.skip('no git remote and no ci-config values available');
    }
    assert.ok(forbidden.length > 0);
  });

  it('product files contain no host-specific values', () => {
    const violations = [];
    for (const entry of manifestEntries()) {
      const content = fs.readFileSync(path.join(GITHUB_DIR, entry), 'utf8');
      for (const { value, source } of forbidden) {
        if (content.includes(value)) {
          violations.push(`${entry}: contains ${source} "${value}"`);
        }
      }
    }
    assert.deepEqual(
      violations,
      [],
      `move these values behind the interface (make ci-config):\n${violations.join('\n')}`,
    );
  });

  it('product scripts import only product files', () => {
    // A target repository receives only the manifest, so a relative import of any other file
    // (for example the host's tools/) fails to load there.
    const entries = new Set(manifestEntries());
    const relativeImport = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"]+)['"]/gm;
    const violations = [];
    for (const entry of entries) {
      if (!/\.(?:m?js)$/.test(entry)) {
        continue;
      }
      const content = fs.readFileSync(path.join(GITHUB_DIR, entry), 'utf8');
      for (const [, specifier] of content.matchAll(relativeImport)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(entry), specifier));
        if (!entries.has(target)) {
          violations.push(`${entry}: imports ${specifier} (${target} is not in manifest.txt)`);
        }
      }
    }
    assert.deepEqual(violations, [], `move these files into the product:\n${violations.join('\n')}`);
  });
});
