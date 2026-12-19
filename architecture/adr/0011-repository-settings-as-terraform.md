# 0011. Manage repository settings with Terraform, applied by a maintainer

- Status: Accepted
- Date: 2026-12-18

## Context

The repository's GitHub settings (merge options, team access, Actions permissions, the
`protect-main` ruleset, environments) were changed by hand in the UI. Nobody reviewed the changes and
there was no history. A release safeguard we need next, a protected `release` environment, is one of
these settings.

## Decision

The settings live in `infra/` as Terraform for the `integrations/github` provider, with the provider
pinned exactly. The first version imports the current settings without changing them. Changes after
that go through pull requests like code.

Settings that the organization sets are not managed here, because GitHub rejects changes to them at
the repository level (the Actions allow list returns 409 Conflict). `infra/organization.tf` reads
them with data sources, so the configuration still shows what applies to the repository.

A maintainer with admin access runs plan and apply locally. CI does not run it, because that would
need an admin token in CI. State is local and git-ignored. The provider keeps its default retry
behavior, which waits for rate limit resets and `Retry-After`.

## Consequences

- Settings changes are reviewed, and the history shows who changed what.
- State exists only on the maintainer's machine. Another maintainer starts from the `import` blocks.
  A shared backend (S3) would remove this limit.
- A change merged in `infra/` takes effect only when a maintainer applies it. The pull request that
  depends on a setting must wait until the setting has been applied.
- A token without the Administration permission reads some settings as `false` instead of failing,
  so every plan has to be read before apply.
- Restricting the Actions allow list for this repository needs the organization admins, or a check
  in this repository's CI.
- Release safety rests on team access: only admins have write access, because a user with write
  access can dispatch a release from their own branch with an edited workflow. Other teams get
  triage or less (`infra/access.tf`).
