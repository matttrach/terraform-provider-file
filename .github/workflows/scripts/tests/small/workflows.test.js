/**
 * Small structural tests for the product workflows. They read the workflow
 * files as text (no YAML dependency) and pin the properties the product relies
 * on: least privilege, pinned actions, contract-only access to the repository.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_KEYS, REQUIRED_TARGETS } from '../../contract.mjs';

const GITHUB_DIR = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const WORKFLOWS_DIR = path.join(GITHUB_DIR, 'workflows');

const workflows = Object.fromEntries(
  fs
    .readdirSync(WORKFLOWS_DIR)
    .filter((f) => /\.ya?ml$/.test(f) && !f.startsWith('local-'))
    .map((f) => [f, fs.readFileSync(path.join(WORKFLOWS_DIR, f), 'utf8')]),
);

/** Output names declared under `on.workflow_call.outputs` of contract.yml. */
function contractOutputs() {
  const text = workflows['contract.yml'];
  const block = text.slice(text.indexOf('    outputs:\n'), text.indexOf('\npermissions:'));
  return [...block.matchAll(/^ {6}([a-z_]+):$/gm)].map((m) => m[1]);
}

describe('product workflows', () => {
  for (const [file, text] of Object.entries(workflows)) {
    describe(file, () => {
      it('defaults to no permissions', () => {
        assert.match(text, /^permissions: \{\}$/m);
      });

      it('pins every external action to a full commit SHA with a version comment', () => {
        const unpinned = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gm)]
          .filter(([, ref]) => !ref.startsWith('./'))
          .filter(([, ref, rest]) => !/@[0-9a-f]{40}$/.test(ref) || !/^\s+#\s*\S/.test(rest))
          .map(([line]) => line.trim());
        assert.deepEqual(unpinned, []);
      });

      it('references only scripts that exist', () => {
        const refs = [...text.matchAll(/\.github\/((?:workflows\/scripts|ci)\/[\w./-]+\.(?:sh|js|mjs))/g)].map(
          (m) => m[1],
        );
        const missing = refs.filter((rel) => !fs.existsSync(path.join(GITHUB_DIR, rel)));
        assert.deepEqual(missing, []);
      });

      it('uses no secrets other than GITHUB_TOKEN (and the test-large forwarding bundle)', () => {
        const names = [...text.matchAll(/(?<![\w-])secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]);
        assert.deepEqual(
          names.filter((n) => n !== 'GITHUB_TOKEN'),
          [],
        );
        if (file !== 'release-pr-ci.yml') {
          assert.doesNotMatch(text, /toJSON\(secrets\)/);
        }
      });

      it('reads contract outputs only through a contract job', () => {
        const used = [...text.matchAll(/needs\.contract\.outputs\.([a-z_]+)/g)].map((m) => m[1]);
        if (used.length === 0) {
          return;
        }
        assert.match(text, /^ {2}contract:\n(?: {4}.*\n)*? {4}uses: \.\/\.github\/workflows\/contract\.yml$/m);
        const declared = contractOutputs();
        assert.deepEqual(
          used.filter((o) => !declared.includes(o)),
          [],
        );
      });
    });
  }
});

describe('contract.yml', () => {
  it('exposes one output per configuration key', () => {
    assert.deepEqual(
      contractOutputs().sort(),
      Object.values(CONFIG_KEYS)
        .map((k) => k.output)
        .sort(),
    );
  });

  it('runs the contract checker and writes step outputs', () => {
    assert.match(workflows['contract.yml'], /contract\.mjs check --github-output "\$GITHUB_OUTPUT"/);
  });
});

describe('pull_request.yaml', () => {
  const text = workflows['pull_request.yaml'];

  it('runs every pull request quality gate through make inside the CI shell', () => {
    for (const target of REQUIRED_TARGETS.filter(
      (t) => !['ci-config', 'test-large', 'test-large-cleanup'].includes(t),
    )) {
      assert.match(text, new RegExp(`nix-run\\.sh make ${target}$`, 'm'), `missing make ${target}`);
    }
  });

  it('never runs large tests on pull requests', () => {
    assert.doesNotMatch(text, /make test-large/);
  });

  it('runs the CI self-checks', () => {
    assert.match(text, /run_tests\.sh lint$/m);
    assert.match(text, /run_tests\.sh small medium$/m);
  });

  it('keeps secret scanning advisory', () => {
    assert.match(text, /gitleaks detect[^\n]*\n\s+continue-on-error: true/);
  });

  it('passes product paths to commit validation', () => {
    assert.match(text, /PRODUCT_PATHS: \$\{\{ needs\.contract\.outputs\.product_paths \}\}/);
  });
});

describe('release-pr-ci.yml', () => {
  const text = workflows['release-pr-ci.yml'];

  it('runs small tests and forwards only allowlisted secrets to large tests', () => {
    assert.match(text, /nix-run\.sh make test-small$/m);
    assert.match(text, /nix-run\.sh make test-large$/m);
    assert.match(text, /CI_FORWARD_SECRETS: \$\{\{ needs\.contract\.outputs\.forward_secrets \}\}/);
  });

  it('keeps the secrets JSON out of the Nix shells', () => {
    const steps = text.split(/\n(?= {6}- name: )/);
    const withJson = steps.filter((s) => /toJSON\(secrets\)/.test(s));
    assert.equal(withJson.length, 1, 'exactly one step receives every secret');
    assert.match(withJson[0], /uses: actions\/github-script@/);
    assert.match(withJson[0], /forward-secrets\.js/);
    assert.doesNotMatch(withJson[0], /nix-run\.sh/);
    const index = steps.indexOf(withJson[0]);
    const large = steps.findIndex((s) => /make test-large/.test(s));
    assert.ok(index >= 0 && index < large, 'secrets are selected before the large tests run');
  });

  it('assumes the AWS role only when the repository configures one', () => {
    assert.match(text, /if: needs\.contract\.outputs\.aws_role_arn != ''/);
  });

  it('cleans up after every large run and gates the release candidate on it', () => {
    const job = text.match(/^ {2}release-test-cleanup:\n(?: {4,}.*\n|\n)*/m)?.[0] ?? '';
    assert.match(job, /^ {4}needs: \[contract, release-test\]$/m);
    assert.match(job, /^ {4}if: always\(\) && needs\.release-test\.result != 'skipped'$/m);
    assert.match(job, /if: needs\.contract\.outputs\.aws_role_arn != ''/);
    assert.match(job, /CI_RUN_ID: \$\{\{ github\.run_id \}\}/);
    assert.match(job, /nix-run\.sh make test-large-cleanup$/m);
    assert.doesNotMatch(job, /secrets/);
    const release = text.match(/^ {2}rc-release:\n {4}needs:\n((?: {6}- .*\n)+)/m)?.[1] ?? '';
    assert.match(release, /- release-test-cleanup$/m);
  });

  it('reads the contract from the default branch, not the pull request', () => {
    const job = text.match(/^ {2}contract:\n(?: {4,}.*\n|\n)*/m)?.[0] ?? '';
    assert.match(job, /uses: \.\/\.github\/workflows\/contract\.yml/);
    assert.match(job, /^ {4}with:\n {6}ref: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
  });
});

describe('repository-derived values', () => {
  it('derives Vault paths from the repository owner and name', () => {
    assert.match(
      workflows['pr-executor.yml'],
      /github\/token\/\$\{\{ github\.repository_owner \}\}--\$\{\{ github\.event\.repository\.name \}\}--pull_requests--write/,
    );
    assert.match(workflows['fossa.yml'], /secret\/data\/github\/org\/\$\{\{ github\.repository_owner \}\}\/fossa/);
  });

  it('gates manual releases on a repository admin and the default-branch contract', () => {
    for (const file of ['manual-release.yml', 'manual-rc-release.yml']) {
      assert.match(workflows[file], /scripts\/check-maintainer\.js/);
      assert.ok(
        workflows[file].indexOf('scripts/check-maintainer.js') < workflows[file].indexOf('scripts/create-push-tag.js'),
        `${file}: the admin check must run before the tag is created`,
      );
      assert.doesNotMatch(workflows[file], /RELEASE_MAINTAINERS|release_maintainers/);
      assert.match(
        workflows[file],
        /^ {2}contract:\n(?: {4}.*\n)*? {4}with:\n {6}ref: \$\{\{ github\.event\.repository\.default_branch \}\}$/m,
        `${file}: the contract job must read the default branch`,
      );
    }
  });

  it('sets up Go only when the repository has a go.mod', () => {
    for (const [file, text] of Object.entries(workflows)) {
      const setups = text.split('uses: actions/setup-go@').length - 1;
      const guarded = (text.match(/if: hashFiles\([^\n]*go\.mod[^\n]*\) != ''/g) || []).length;
      assert.equal(guarded, setups, `${file}: unguarded setup-go`);
    }
  });
});
