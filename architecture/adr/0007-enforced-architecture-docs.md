# 0007. Enforce architecture docs with a rule

- Status: Accepted
- Date: 2026-12-10

## Context

Architecture documents go stale when nothing forces them to change with the code. A rule that
inspects pull request diffs would need the base branch and could not use the rulecheck baseline.

## Decision

The `architecture-docs` rulecheck rule inspects the current tree instead of a diff. Every Go
package in scope and every direct requirement in `go.mod` must be named, as a whole path, somewhere
in `architecture/**/*.md`. A new resource is a new package, so it is covered by the same check.

## Consequences

- Adding a package, a resource or a dependency fails `make rulecheck` until it is documented in the
  same pull request.
- The rule checks that things are named, not that the description is good. Reviewers still judge
  the content.
