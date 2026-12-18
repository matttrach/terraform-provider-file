# Architecture

This is the map of the repository for reviewers and contributors. It describes how the provider is
built, how it is tested and which tools decide whether a change may merge. Decisions that shaped
it are recorded as [architecture decision records](adr/README.md).

The `architecture-docs` rule in [rulecheck](../tools/rulecheck/README.md) fails when a Go package or a
direct `go.mod` dependency is not named in this directory. When you add a package, a resource or a
dependency, describe it here in the same pull request.

## The provider

`rancher/file` is a Terraform provider, built on the Terraform plugin framework, that manages files
on the machine that runs Terraform. It has no remote API and no provider configuration. The entry
point is `main.go`, which serves the provider defined in `internal/provider`.

| Package                                  | Contents                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `internal/provider`                      | `FileProvider`: metadata, an empty schema and the list of resources and data sources.                                                                                                       |
| `internal/provider/file_local`           | The `file_local` resource and data source: one file, its contents, permissions and optional protection.                                                                                     |
| `internal/provider/file_local_directory` | The `file_local_directory` resource and data source: a directory, its permissions and the files it contains.                                                                                |
| `internal/provider/file_local_snapshot`  | The `file_local_snapshot` resource and data source: a copy of a file's contents kept in state, optionally compressed, so it survives changes to the source file.                            |
| `internal/provider/file_client`          | The `FileClient` interface with an OS implementation and an in-memory implementation.                                                                                                       |
| `internal/provider/directory_client`     | The `DirectoryClient` interface with an OS implementation and an in-memory implementation.                                                                                                  |
| `internal/retry`                         | `retry.Do`, the approved exponential-backoff helper for remote calls (required by the `remote-call-retry` rule; never waits less than 3 seconds). The provider makes no remote calls today. |

### Clients

Resources and data sources never touch the filesystem directly. Each one holds a client interface
(`FileClient` or `DirectoryClient`) and the OS implementation is injected in production. Unit tests
inject the in-memory implementation instead, which is what keeps small tests in-process. The OS
implementations are tested on a real filesystem by medium tests.

Client contracts that callers rely on:

- `Read` returns an error whose message is exactly `file not found` or `directory not found` when
  the target is missing. Resources use it to remove drifted resources from state.
- `DirectoryClient.Create` returns the topmost directory it created, and `Delete` must be given that
  value, so destroy removes only what create made.

### Dependencies

| Module                                                       | Used for                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| `github.com/hashicorp/terraform-plugin-framework`            | The provider, resource and data source implementations.        |
| `github.com/hashicorp/terraform-plugin-framework-validators` | Attribute validators in `file_local`.                          |
| `github.com/hashicorp/terraform-plugin-log`                  | Structured logging (`tflog`) in resources and data sources.    |
| `github.com/hashicorp/terraform-plugin-go`                   | `tftypes` values that unit tests use to build plans and state. |
| `github.com/google/go-cmp`                                   | Diffs in unit test assertions.                                 |

The terratest module in `test/` and the tooling module in `tools/` have their own `go.mod` files and
are not part of the provider binary.

## Verification

Changes are verified in four layers, from cheapest and most deterministic to most expensive. A
change is ready for human review only when the lower layers pass.

```mermaid
flowchart TD
  L1["1. Deterministic checks: tests by tier, rulecheck, product map, linters"]
  L2["2. Agent hooks: the block-restricted-commands hook blocks unsafe or unapproved tool calls"]
  L3["3. Independent review: contextless agent review, Copilot audit statistics"]
  L4["4. Human review: PR template, verification summary, these docs"]
  L1 --> L2 --> L3 --> L4
```

### 1. Deterministic checks

| Check              | Command                               | What fails it                                                                                                  |
| ------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Small tests        | `make test`                           | Unit tests of resources against in-memory clients. No filesystem, network or subprocesses.                     |
| Medium tests       | `make testmedium`                     | OS clients on a temporary directory, and terratest suites in `test/` that drive the Terraform CLI.             |
| Large tests        | `test/run_tests.sh` (`LARGE_TESTS=1`) | End-to-end workflows on AWS infrastructure through the test relay. CI runs them on release pull requests only. |
| Lifecycle harness  | part of `make testmedium`             | `test/lifecycle`: create, update, replace, drift, taint, import and destroy for each resource.                 |
| rulecheck          | `make rulecheck`                      | Any finding not in `rulecheck.baseline.json`, or a stale baseline entry. The baseline can only shrink.         |
| Product map        | `make productmap-check`               | A schema entry point or lifecycle permutation without a test that claims it (`product-map/MATRIX.md`).         |
| Copilot audit      | `make copilot-audit-check`            | A stale `audit/COPILOT_AUDIT.md`, or a spike in accepted Copilot findings without a recorded remediation.      |
| Linters and format | `make lint`                           | Go, JavaScript, shell, Markdown, spelling, workflow and Terraform lint.                                        |

Test tiers and the relay are described in [test/README.md](../test/README.md). The rules are
described in [tools/rulecheck/README.md](../tools/rulecheck/README.md), and the product map in
[.gemini/tools/productmap/README.md](../.gemini/tools/productmap/README.md).

### 2. Agent hooks

The [block-restricted-commands hook](../.gemini/README.md#what-the-block-restricted-commands-hook-covers)
(`.gemini/hooks/`) runs before every tool call of the coding agents used locally: Gemini CLI,
Claude Code and agy. It blocks destructive commands, git and GitHub mutations, reads of secret
files and environment variables, edits to the hooks and their configuration, and commands that have
a repository skill alternative. It fails closed: a crash, a timeout or a payload it cannot read is a
deny.

### 3. Independent review

- The [local review orchestrator](../.gemini/tools/review/README.md)
  (`make local-review`) reviews a change in small Vertex AI calls, verifies each finding, and rates
  confirmed ones on degree, risk and impact using [audit/RISK_PROFILE.md](../audit/RISK_PROFILE.md).
  Unresolved blockers fail it; mixed ratings are reported as needing human review. With
  `make local-review-fix` it also writes a failing test and then a fix for worked findings. It is
  bounded by a 45 minute wall clock ([ADR 0008](adr/0008-bounded-local-review.md)).
- [tools/review](../tools/review/README.md) builds a review prompt from the repository's review
  method, the diff and [audit/REVIEW_RUBRIC.md](../audit/REVIEW_RUBRIC.md). The reviewing agent gets
  no plan or conversation, so it judges only what the repository contains (`make review`).
- GitHub Copilot reviews each pull request as a third party, with its standard setup so that it stays
  independent of the local review. Authors mark every Copilot thread
  `audit: accepted`, `audit: rejected` or `audit: duplicate`; the merge gate
  (`.github/workflows/scripts/verify-pr-requirements.mjs`) fails while any Copilot thread has no
  verdict. [tools/copilot-audit](../tools/copilot-audit/README.md) records the counts in
  `audit/copilot-stats.json`. A rise in accepted findings means the lower layers are letting defects
  through, and the check stays red until a remediation is recorded.

### 4. Human review

The [pull request template](../.github/pull_request_template.md) asks for the verification results.
The Static Rule Checks job writes a verification summary (`make verify-summary`) to the job summary,
so reviewers can read the results in one place. Merging requires an approval from a trusted
maintainer.

## Continuous integration

`.github/workflows/pull_request.yaml` runs the lint, build, small and medium test jobs on every pull
request. `.github` is a portable CI product (`.github/ci/README.md`): every job calls a CI contract
make target (`make lint`, `make test-small`, ...) inside the nix CI image, so the same command runs
locally and in CI. Repository-only checks run from `.github/workflows/local-*.yml`, such as the
Static Rule Checks job (`local-rule-check.yml`, `make rule-checks`). Release pull requests also run
the large tests (`release-pr-ci.yml`). Actions are pinned to full commit SHAs.

## Repository settings

The GitHub settings of the repository are Terraform in `infra/` ([infra/README.md](../infra/README.md)):
repository options, labels, team access, Actions permissions, the `protect-main` ruleset and
environments. A maintainer with admin access applies them locally. CI never does
([ADR 0011](adr/0011-repository-settings-as-terraform.md)).
