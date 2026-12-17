# Product Map

The portable CI product is the set of files in [manifest.txt](manifest.txt). It talks to a host
repository only through the [interface contract](CONTRACT.md).

## Map

```mermaid
flowchart LR
  subgraph Product[".github product"]
    direction TB
    contract["Contract check (contract.yml)"]
    pr["Pull request pipeline (pull_request.yaml)"]
    rpr["Release PR CI (release-pr-ci.yml)"]
    rel["Automatic release (release.yml)"]
    man["Manual release and RC (manual-*.yml)"]
    exec["PR executor (pr-executor.yml, review-trigger.yml)"]
    fossa["License scan (fossa.yml)"]
    dist["Distribution (install.sh, manifest.txt)"]
    self["Self-tests (run_tests.sh)"]
    tools["CI toolchain (flake.nix, nix-run.sh)"]
  end
  subgraph Repo["Host repository"]
    direction TB
    make["Makefile contract targets"]
    cfg["make ci-config"]
    repoShell["Repository Nix shell (optional)"]
    files["Conventional root files"]
    owned["Repository-owned .github files"]
  end
  subgraph External["External services"]
    gh["GitHub API"]
    vault["Vault"]
    aws["AWS (OIDC)"]
    fossaSvc["FOSSA"]
  end
  contract --> cfg
  pr --> contract
  pr --> make
  rpr --> contract
  rpr --> make
  rpr --> aws
  man --> contract
  exec --> contract
  rel --> files
  rpr --> files
  man --> files
  rel --> vault
  man --> vault
  exec --> vault
  exec --> gh
  fossa --> vault
  fossa --> fossaSvc
  dist --> contract
  dist -. never touches .-> owned
  pr --> tools
  self --> tools
  tools -. layers .-> repoShell
  make -. runs in .-> repoShell
```

## Features

| Feature                              | Spec                                                                        | Workflows                                     | Scripts                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Interface contract and configuration | [contract.feature](features/contract.feature)                               | `contract.yml`                                | `contract.mjs`                                                                                                         |
| Repository quality gates             | [quality-gates.feature](features/quality-gates.feature)                     | `pull_request.yaml`                           | `nix-run.sh`                                                                                                           |
| Commit message policy                | [commit-policy.feature](features/commit-policy.feature)                     | `pull_request.yaml`, `pr-executor.yml`        | `validate-commit-message.js`, `product-paths.js`, `merge-pr.js`                                                        |
| Fork-based contributions             | [fork-enforcement.feature](features/fork-enforcement.feature)               | `pull_request.yaml`                           | inline step                                                                                                            |
| CI self-lint and self-test           | [self-test.feature](features/self-test.feature)                             | `pull_request.yaml`                           | `ci/run_tests.sh`, `check-catch.js`                                                                                    |
| Action pinning and freshness         | [action-pinning.feature](features/action-pinning.feature)                   | `pull_request.yaml`                           | `update-action-versions.sh`                                                                                            |
| Secret scanning                      | [secret-scanning.feature](features/secret-scanning.feature)                 | `pull_request.yaml`                           | gitleaks                                                                                                               |
| Automatic release                    | [release.feature](features/release.feature)                                 | `release.yml`                                 | `create-local-tag.sh`, `goreleaser.sh`, `publish-release.js`                                                           |
| Release PR verification and RC       | [release-pr-verification.feature](features/release-pr-verification.feature) | `release-pr-ci.yml`                           | `forward-secrets.js`, `create-push-tag.js`                                                                             |
| Manual release and RC                | [manual-release.feature](features/manual-release.feature)                   | `manual-release.yml`, `manual-rc-release.yml` | `check-maintainer.js`, `validate-tag.sh`, `prepare-release-dir.sh`                                                     |
| PR verification and auto-merge       | [pr-executor.feature](features/pr-executor.feature)                         | `pr-executor.yml`, `review-trigger.yml`       | `get-target-pr.js`, `verify-pr-requirements.mjs`, `merge-pr.js`, `handle-*.js`, `post-pr-comment.js`, `log-trigger.sh` |
| License scanning                     | [license-scanning.feature](features/license-scanning.feature)               | `fossa.yml`                                   |                                                                                                                        |
| Distribution: install and upgrade    | [distribution.feature](features/distribution.feature)                       |                                               | `ci/install.sh`, `ci/manifest.txt`                                                                                     |
| CI toolchain                         | [toolchain.feature](features/toolchain.feature)                             | all (through `nix-run.sh`)                    | `ci/flake.nix`, `nix-run.sh`                                                                                           |
| Remote call resilience               | [remote-calls.feature](features/remote-calls.feature)                       | all                                           | `lib/with-retry.js`, `lib/log-retries.js`, `lib/retry.sh`                                                              |

## Test sizes

| Size   | Meaning here                                                                     | Where                             | Runs in CI                       |
| ------ | -------------------------------------------------------------------------------- | --------------------------------- | -------------------------------- |
| small  | One process; reads checked-in files at most; no subprocesses, network or writes  | `workflows/scripts/tests/small/`  | Every PR (`CI Self-Test`)        |
| medium | One machine; temp directories, git, make, bash and other local tools; no network | `workflows/scripts/tests/medium/` | Every PR (`CI Self-Test`)        |
| large  | Real GitHub repositories, workflows and services                                 | `workflows/scripts/tests/large/`  | Opt-in (`CI_LARGE_SANDBOX_REPO`) |

Scenario count per feature and size:

| Feature                              | small | medium | large |
| ------------------------------------ | ----- | ------ | ----- |
| Interface contract and configuration | 4     | 7      | 1     |
| Repository quality gates             | 3     | 1      | 1     |
| Commit message policy                | 10    | 0      | 0     |
| Fork-based contributions             | 0     | 4      | 1     |
| CI self-lint and self-test           | 3     | 3      | 0     |
| Action pinning and freshness         | 2     | 1      | 2     |
| Secret scanning                      | 1     | 1      | 1     |
| Automatic release                    | 2     | 1      | 1     |
| Release PR verification and RC       | 8     | 0      | 1     |
| Manual release and RC                | 5     | 2      | 1     |
| PR verification and auto-merge       | 9     | 0      | 1     |
| License scanning                     | 1     | 0      | 1     |
| Distribution: install and upgrade    | 1     | 14     | 1     |
| CI toolchain                         | 3     | 4      | 1     |
| Remote call resilience               | 5     | 3      | 0     |

## Coverage gaps

Large scenarios are automated in `tests/large/pull-request-flow.test.js` for the pull request
pipeline (contract, quality gates, fork enforcement, secret scanning, action pinning,
distribution). The release, manual release, executor and license scanning large scenarios
are reported as TODO by `tests/large/release-flow.test.js`; they need a sandbox with release
signing keys in Vault. Until then, the live pipelines of the host repository are the
end-to-end check for those features.

## Roadmap

Phase 2 makes the product work in more repository types:

- Feature toggles in `ci-config` (for example `CI_RELEASE=none|release-please`,
  `CI_LICENSE_SCAN=fossa|none`) so repositories can opt out of features.
- Make goreleaser optional; let a contract target (for example `release-build`) produce
  artifacts for non-Go repositories.
- Make the CI container image and the Vault action configurable instead of fixed
  organization defaults.
- A `merge_group` trigger for merge queues.
- Publish the product from a source repository with versioned releases, and have
  `install.sh` fetch a pinned version.
