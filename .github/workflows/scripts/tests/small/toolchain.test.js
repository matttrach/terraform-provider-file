/**
 * Small tests for the CI-only Nix toolchain (.github/ci/flake.nix) and how workflows use it.
 * They only read checked-in files.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GITHUB_DIR = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(GITHUB_DIR, rel), 'utf8');

/** Package attribute names listed inside the `toolchain = pkgs: with pkgs; [ ... ];` block. */
function toolchainPackages(flake) {
  const block = flake.match(/toolchain = pkgs: with pkgs; \[([\s\S]*?)\];/);
  assert.ok(block, 'flake.nix has no toolchain list');
  return block[1]
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

/** All `run:` lines of the product workflows that call nix-run.sh, with their file. */
function nixRunLines() {
  const dir = path.join(GITHUB_DIR, 'workflows');
  return fs
    .readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f) && !f.startsWith('local-'))
    .flatMap((f) =>
      fs
        .readFileSync(path.join(dir, f), 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.includes('nix-run.sh'))
        .map((line) => ({ file: f, line: line.trim() })),
    );
}

describe('ci/flake.nix', () => {
  const flake = read('ci/flake.nix');
  const packages = toolchainPackages(flake);

  it('provides every tool the product calls', () => {
    const required = [
      'bashInteractive',
      'gnumake',
      'git',
      'nodejs_24',
      'jq',
      'curl',
      'gh',
      'actionlint',
      'shellcheck',
      'shfmt',
      'eslint',
      'cspell',
      'gitleaks',
      'gnupg',
      'goreleaser',
      'github-copilot-cli',
    ];
    assert.deepEqual(
      required.filter((p) => !packages.includes(p)),
      [],
    );
  });

  it('allows only the Copilot CLI as an unfree package', () => {
    assert.match(flake, /unfree = \[ "github-copilot-cli" \];/);
    assert.doesNotMatch(flake, /allowUnfree = true/);
  });

  it('exposes a default dev shell for the CI container systems', () => {
    assert.match(flake, /devShells = forAllSystems/);
    for (const system of ['x86_64-linux', 'aarch64-linux']) {
      assert.ok(flake.includes(`"${system}"`), system);
    }
  });

  it('has no repository-specific tools', () => {
    for (const repoTool of ['go', 'terraform', 'golangci-lint', 'tflint', 'gotestsum', 'awscli2']) {
      assert.ok(!packages.includes(repoTool), `${repoTool} belongs to the repository's flake`);
    }
  });
});

describe('ci/flake.lock', () => {
  it('pins nixpkgs to a revision and hash', () => {
    const lock = JSON.parse(read('ci/flake.lock'));
    const nixpkgs = lock.nodes[lock.nodes.root.inputs.nixpkgs].locked;
    assert.match(nixpkgs.rev, /^[0-9a-f]{40}$/);
    assert.match(nixpkgs.narHash, /^sha256-/);
  });
});

describe('workflow use of the toolchain', () => {
  const lines = nixRunLines();
  const ciOnly = lines.filter((l) => l.line.includes('nix-run.sh --ci-only'));
  const layered = lines.filter((l) => !l.line.includes('--ci-only'));

  it('runs product-only steps in the CI shell alone', () => {
    const expected = [
      'run_tests.sh lint',
      'run_tests.sh small medium',
      'gitleaks detect',
      'update-action-versions.sh --validate',
      'validate-tag.sh',
      'prepare-release-dir.sh',
      'create-local-tag.sh',
    ];
    for (const step of expected) {
      assert.ok(
        ciOnly.some((l) => l.line.includes(step)),
        `"${step}" should run with nix-run.sh --ci-only`,
      );
    }
  });

  it('layers the repository shell for make targets and goreleaser', () => {
    assert.ok(layered.length > 0);
    for (const { file, line } of layered) {
      assert.match(line, /nix-run\.sh (make |bash \.github\/workflows\/scripts\/goreleaser\.sh)/, file);
    }
  });

  it('runs product scripts that shell out through the CI shell alone', () => {
    assert.match(read('workflows/scripts/validate-commit-message.js'), /\['--ci-only', 'cspell'/);
    assert.match(read('workflows/scripts/merge-pr.js'), /\['--ci-only', 'copilot'/);
  });
});
