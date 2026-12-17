# CI Interface Contract (v1)

The portable CI product in `.github/` never reaches into the repository directly. Every
repository-specific action goes through **GNU Make targets** at the repository root. Any
repository whose `GNUmakefile`, `makefile` or `Makefile` provides the targets below can
host the product unchanged.

The contract is enforced by `workflows/scripts/contract.mjs`, which runs as the first job
of every pipeline (`workflows/contract.yml`) and by `ci/install.sh`.

## Required targets

Every target must exist as a real rule (a recipe or prerequisites, not just a `.PHONY`
entry). Targets exit `0` on success and non-zero on failure. Targets must not prompt.

| Target               | Size   | Purpose                                                                                                                                                                              | Toolchain                |
| -------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `ci-config`          | n/a    | Print repository values as `KEY=VALUE` lines (see below). Must not build anything, write files or have prerequisites.                                                                | GNU make and bash only   |
| `lint`               | small  | Static analysis and format checks. Must never modify the working tree.                                                                                                               | CI and repository shells |
| `build`              | small  | Compile product and test code without running tests.                                                                                                                                 | CI and repository shells |
| `test-small`         | small  | Fast, hermetic tests: no network, no credentials, no shared state.                                                                                                                   | CI and repository shells |
| `test-medium`        | medium | Tests confined to one machine: temp files, local processes, localhost only. No cloud credentials.                                                                                    | CI and repository shells |
| `test-large`         | large  | Full end-to-end tests. May use the network, cloud credentials and forwarded secrets.                                                                                                 | CI and repository shells |
| `test-large-cleanup` | large  | Remove cloud resources a `test-large` run left behind, by `CI_RUN_ID`. Runs after every large run, even when it failed, timed out or was cancelled, and fails when resources remain. | CI and repository shells |
| `deps-check`         | medium | Verify dependency pins are current. May use the network. Should skip quickly when `CI_BASE_REF` shows no relevant change.                                                            | CI and repository shells |

A repository with nothing to do for a target still defines it, for example
`test-medium: ; @echo "no medium tests"`.

The size limits apply to the tests, not to dependency provisioning. A target may first
fetch dependencies that are pinned to exact versions (Go modules checked by `go.sum`,
`npm ci` from a lockfile, a source at a fixed commit), because a fresh CI checkout has no
cache. The tests themselves must not use the network unless their size allows it.
Prefer a dependency cache or a Nix shell when a repository needs to run fully offline.

## Configuration keys

`make ci-config` prints one `KEY=VALUE` per line. Blank lines and lines starting with `#`
are ignored. Unknown keys, duplicate keys and invalid values fail the contract check.
List values are separated by commas and/or spaces.

| Key                            | Required           | Default | Meaning                                                                                                                                                                                                                                                                                                              | Workflow output             |
| ------------------------------ | ------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `CI_CONTRACT_VERSION`          | yes                |         | Contract version the repository implements. Must be `1`.                                                                                                                                                                                                                                                             | `contract_version`          |
| `CI_PRODUCT_PATHS`             | no                 | empty   | Repository-relative paths (directories or files, no `.` or `..` segments) that make up the shipped product. A path matches whole segments only, so `src` covers `src/a.go` but not `src-old/a.go`. Commits that touch none of them must not use `feat`, `fix`, `refactor` or `!`. Empty means every path is product. | `product_paths`             |
| `CI_RELEASE_MAINTAINERS`       | no                 | empty   | GitHub logins allowed to run the manual release workflows, matched exactly (an app account keeps its `[bot]` suffix). Empty means nobody can. The workflows read it from the default branch.                                                                                                                         | `release_maintainers`       |
| `CI_AWS_ROLE_ARN`              | no                 | empty   | IAM role assumed through OIDC before `make test-large` and `make test-large-cleanup`. Empty skips AWS setup.                                                                                                                                                                                                         | `aws_role_arn`              |
| `CI_AWS_REGION`                | when a role is set | empty   | AWS region for the role session.                                                                                                                                                                                                                                                                                     | `aws_region`                |
| `CI_AWS_ROLE_DURATION_SECONDS` | no                 | `3600`  | Role session length, 900 to 43200.                                                                                                                                                                                                                                                                                   | `aws_role_duration_seconds` |
| `CI_FORWARD_SECRETS`           | no                 | empty   | Names of repository secrets exported to `make test-large`. Reserved names are rejected (see [Reserved secret names](#reserved-secret-names)).                                                                                                                                                                        | `forward_secrets`           |

Example:

    ci-config:
    	@printf '%s\n' \
    		'CI_CONTRACT_VERSION=1' \
    		'CI_PRODUCT_PATHS=src/ lib/' \
    		'CI_RELEASE_MAINTAINERS=octocat' \
    		'CI_FORWARD_SECRETS=API_TOKEN'

### Reserved secret names

A forwarded secret is exported to every later step of the `test-large` job, so a name that
the runner, a shell, a language runtime or a tool reads as configuration could change what
those steps run. `CI_FORWARD_SECRETS` rejects these names (`contract.mjs` holds the list):

- Prefixes: `GITHUB_`, `ACTIONS_`, `RUNNER_` (the runner), `CI_` (this product), `AWS_`
  (the session `CI_AWS_ROLE_ARN` sets, and every AWS SDK and CLI setting, such as the
  endpoint URL or the config file path), `LD_`, `DYLD_` (dynamic loader), `BASH_FUNC_`
  (exported shell functions), `GIT_`, `GH_` (the gh CLI), `NIX_` and `NPM_CONFIG_`.
- Shell and process: `PATH`, `HOME`, `SHELL`, `TMPDIR`, `ENV`, `BASH_ENV`, `IFS`, `CDPATH`,
  `PS4`, `PROMPT_COMMAND`, `SHELLOPTS`, `BASHOPTS` and `GLOBIGNORE`.
- GNU make (every contract target runs through make): `MAKEFLAGS`, `GNUMAKEFLAGS`, `MFLAGS`,
  `MAKEOVERRIDES`, `MAKEFILES` and `MAKELEVEL`.
- Runtimes and toolchains: `NODE_OPTIONS`, `NODE_PATH`, `NODE_EXTRA_CA_CERTS`,
  `PYTHONPATH`, `PYTHONSTARTUP`, `PYTHONHOME`, `PERL5OPT`, `PERL5LIB`, `RUBYOPT`, `RUBYLIB`,
  `GOFLAGS`, `GOPROXY`, `GOSUMDB`, `GONOSUMDB`, `GOPRIVATE`, `GOINSECURE` and `GOTOOLCHAIN`.
- Network trust and routing: `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`,
  `SSL_CERT_FILE`, `SSL_CERT_DIR` and `CURL_CA_BUNDLE`.

Names are matched exactly, so `PATHFINDER_TOKEN` or `GITLAB_TOKEN` are fine.

## Environment provided to targets

| Variable                                                          | Targets                            | Value                                                                             |
| ----------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------- |
| `CI`                                                              | all                                | `true`                                                                            |
| `CI_RUN_ID`                                                       | all                                | Unique id of the workflow run. Use it to name cloud resources.                    |
| `CI_BASE_REF`                                                     | `deps-check` on pull requests      | `origin/<base branch>`, already fetched. Unset elsewhere.                         |
| `GITHUB_TOKEN`                                                    | all                                | Token scoped to the job's permissions (read-only on pull requests).               |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | `test-large`, `test-large-cleanup` | Present when `CI_AWS_ROLE_ARN` is set.                                            |
| forwarded secrets                                                 | `test-large`                       | One variable per name in `CI_FORWARD_SECRETS`; missing secrets produce a warning. |

The checkout is a full clone (`fetch-depth: 0`) at the repository root.

## Toolchain

Workflow steps run inside the CI container through `workflows/scripts/nix-run.sh`, which
enters up to two Nix shells:

| Shell            | Defined by                                                                              | Contains                                                                                                                                                                          | Used for                              |
| ---------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| CI shell         | the product: `.github/ci/flake.nix` (pinned by `flake.lock`)                            | What the product itself needs: bash, coreutils, GNU make, git, node, jq, curl, gh, actionlint, shellcheck, shfmt, eslint, cspell, gitleaks, gnupg, goreleaser and the Copilot CLI | Every step                            |
| Repository shell | the repository: `.dev/flake.nix` (output `ci`), else a root `flake.nix` (default shell) | Whatever the repository's targets need (compilers, terraform, linters, ...)                                                                                                       | Make targets and goreleaser; optional |

The repository shell is nested inside the CI shell, so its tools come first on `PATH` and
the product's tools stay available. Steps that only run product code (self-tests, secret
scanning, action validation, tag helpers, spell check, merge summaries) use
`nix-run.sh --ci-only` and never enter the repository shell. A repository whose targets
need nothing beyond the CI shell does not need a flake.

`ci-config` runs outside Nix in the contract job, on a stock GitHub runner, so it may only
use GNU make and POSIX shell tools.

`nix-run.sh --dry-run <command>` prints the shells and the `nix develop` command it would
run, without running anything.

Inside an existing Nix shell `nix-run.sh` runs the command directly. The exception is
`--ci-only`: it runs directly only inside the CI-only shell, which `nix-run.sh` marks with
`CI_NIX_SHELL=ci` (`ci+repo` when the repository shell is layered on top). Inside any other
Nix shell it enters the CI shell, so repository tools never shadow the product's.

Note: `nix-run.sh` retries only the realization of the Nix shells, and only on transient
download errors, with backoff of at least 3 seconds. The command itself runs exactly once, so a
failing target is never retried and targets don't need to be idempotent for the runner's sake.

## Exit codes of the checker

`contract.mjs check` exits `0` when the repository complies, `1` on a contract violation
and `2` on a usage or environment error (for example, `make` not installed).

## Trust model

- Jobs that hold secrets or write permissions read `ci-config` only from trusted code:
  the default branch (`workflow_run`, `push`, and the release PR CI, which passes the
  default branch as `ref`), a tag, or a branch chosen by someone with write access
  (`workflow_dispatch`). This matches the trust of the workflow files.
- On other pull requests the contract is read from the pull request itself. Those values
  only drive read-only checks; the merge executor re-reads them from the default branch
  before merging. Protect the Makefile with `CODEOWNERS`.
- `ci-config` runs on a bare runner; it must print static values and never execute code
  from the network.
- Secrets reach `test-large` only through the `CI_FORWARD_SECRETS` allowlist. The allowlist
  is applied by `workflows/scripts/forward-secrets.js` in a step outside the Nix shells, so
  the repository's shells and targets never see the other secrets. AWS access
  goes only through `CI_AWS_ROLE_ARN` and OIDC; the AWS credential variables cannot be
  forwarded as secrets.

## Repository-owned files

The product never creates, changes or deletes these files. `install.sh` reports the
recommended ones when they are missing.

| Path                                                                                       | Purpose                               |
| ------------------------------------------------------------------------------------------ | ------------------------------------- |
| `.github/CODEOWNERS`                                                                       | Review ownership (recommended)        |
| `.github/dependabot.yml`                                                                   | Dependency updates (recommended)      |
| `.github/pull_request_template.md`                                                         | PR template (recommended)             |
| `.github/ISSUE_TEMPLATE/`, `.github/CODE_OF_CONDUCT.md`, `.github/copilot-instructions.md` | Community files                       |
| `.github/workflows/local-*.yml`                                                            | Workflows specific to this repository |

## Conventional root files

Release features read these repository files by convention:

| File                                          | Used by                                                           |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `release-please-config.json` and its manifest | Automatic release (`release.yml`)                                 |
| `.goreleaser.yml`                             | Automatic release                                                 |
| `.goreleaser_rc.yml`                          | Release candidates (`release-pr-ci.yml`, `manual-rc-release.yml`) |
| `.goreleaser_manual.yml`                      | Manual release (`manual-release.yml`)                             |
| `go.mod`                                      | Optional. When present, Go is set up before release builds.       |

Files that the GoReleaser configs attach to a release (for example
`terraform-registry-manifest.json` under `extra_files`) must be committed; the product does not
generate them.

Signing keys are read from Vault at `secret/data/github/repo/<owner>/<repo>/signing/gpg`, the
merge token from `github/token/<owner>--<repo>--pull_requests--write`, and the FOSSA token
from `secret/data/github/org/<owner>/fossa`.

## Versioning

`CI_CONTRACT_VERSION` changes only for breaking changes: a new required target, a removed
key, or changed semantics. New optional keys keep the version. A product release that
needs a new contract version fails the contract check with a clear message until the
repository is updated.
