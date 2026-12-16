# Review rubric

This rubric is the fixed standard for contextless reviews of this repository, both local
(`make review`) and periodic whole-repository audits (`make review-codebase`). Change it in its own
pull request, never in the same change it would judge.

The repository is a Terraform provider (`rancher/file`) written in Go with the Terraform Plugin
Framework. It manages local files, directories and file snapshots.

## 1. Provider correctness

- Plan and apply agree: every attribute the provider sets during apply is either planned as known or
  marked unknown. No "Provider produced inconsistent result" paths.
- Attributes that cannot change in place use `RequiresReplace`; attributes that can are updated in
  place by `Update`, and `Update` really applies them (contents, permissions, ownership).
- `Read` detects drift made outside Terraform and removes the resource from state when it is gone.
- `Create`, `Update` and `Delete` leave no partial state behind on error, and never delete or
  overwrite files that another resource or the user owns.
- Import works with a documented ID and is followed by an empty plan.
- Sensitive values are marked sensitive, are never logged, and never appear in error messages.
- File system operations resist path traversal and set the permissions they claim to set.
- Concurrency is safe: two resources in one apply must not collide on temporary or staging files.

## 2. Verification

- Every behavior change comes with tests at the right tier ([test/README.md](../test/README.md)):
  - small: in-process, memory clients, no file system, network or subprocesses;
  - medium: `//go:build medium`, the real file system and the terraform CLI on one machine;
  - large: `//go:build large`, real infrastructure, run only through `test/run_tests.sh`.
- The product map stays honest ([.gemini/tools/productmap/README.md](../.gemini/tools/productmap/README.md)): every
  schema entry point is in `product-map/map.json`, every derived lifecycle permutation has an
  annotated test, and `product-map/MATRIX.md` is current.
- Known-defect skips are loud: they name the defect and are visible in the matrix. A change that
  fixes a defect removes its skip.
- `rulecheck.baseline.json` only shrinks ([tools/rulecheck/README.md](../tools/rulecheck/README.md)).
  New violations are fixed, not baselined.
- JavaScript under `tools/` keeps 100% statement and function coverage.
- Tests assert outcomes. A test that logs an expected failure without asserting it is a defect.

## 3. Architecture and documentation

- Changes follow the documented architecture and decisions in [architecture/](../architecture/). A
  new resource, Go package or external dependency comes with an architecture doc or ADR change.
- Schema changes regenerate `docs/` (`make generate`) and update `examples/`.
- Comments and doc comments describe the code as it is now.

## 4. Code quality

- Go errors are wrapped with context and returned, not swallowed or turned into panics.
- Remote calls go through the approved retry helpers (`internal/retry.Do`, `withRetry`, `review.backoff` in Python, the orchestrator's `lib/backoff.js`): an explicit list of retryable errors, exponential backoff, never less than 3 seconds before a retry.
- No dead code, duplicated logic, or unexplained `//nolint` and lint suppressions.
- Shell scripts are safe under `set -euo pipefail` and quote their variables.

## 5. Tooling and CI

- CI steps fail when their checks fail. No swallowed exit codes (`cmd; popd`, `| tail`, `|| true`).
- Workflows pin actions to commit SHAs and request the least permissions they need.
- Tests that create cloud resources always clean up, even when they fail.
- Commit messages follow Conventional Commits. `feat:` and `fix:` are reserved for changes users of
  the provider can see.
