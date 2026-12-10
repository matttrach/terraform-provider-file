# 0002. Classify tests as small, medium or large

- Status: Accepted
- Date: 2026-12-10

## Context

Tests that touch the filesystem, run the Terraform CLI or create cloud resources were mixed with
in-process unit tests. Fast feedback was slow, and it was unclear which tests were safe to run
anywhere.

## Decision

Follow the small, medium and large taxonomy:

- Small tests have no build tag and run in-process only, against in-memory clients.
- Medium tests carry `//go:build medium` and may use the local machine: OS clients on a temporary
  directory, and the terratest suites in `test/` that drive the Terraform CLI.
- Large tests carry `//go:build large` and use real infrastructure. They skip unless
  `LARGE_TESTS=1` is set.

The `test-size` rulecheck rule enforces the classification, and `no-untested-code` measures
coverage with the `medium` tag so OS clients count as tested.

## Consequences

- `make test` stays fast and side-effect free, so agents and people can run it constantly.
- Code that needs the filesystem must go through a client interface so it can be faked in small
  tests.
