# Repository settings

This directory holds the Terraform configuration for the GitHub settings of
`rancher/terraform-provider-file`: repository options, the default branch, topics, labels, team
access, Actions permissions, the `protect-main` ruleset and deployment environments. Change a
setting here and apply it, instead of changing it in the GitHub UI.

A maintainer runs plan and apply from their own machine. CI never runs this configuration.

## What is not managed here

- Settings that the organization sets, such as the ruleset `rancher-default-ruleset` and the
  Actions allow list. GitHub rejects changes to them at the repository level. `organization.tf`
  reads them for reference, and `terraform output` shows them.
- The repository webhook for `release` events. Its URL and secret are sensitive, and keeping them
  here would put a secret in the configuration.
- Actions secrets and variables. The repository has none of its own today.

## Token

The token needs admin access to the repository. A token without the Administration permission does
not just fail: some reads return `false` instead of an error (for example `allow_squash_merge` and
`delete_branch_on_merge`). Applying a plan built from those reads would turn the settings off.
Always read the plan before you apply it.

The provider reads `GITHUB_TOKEN`, and falls back to `gh auth token` when it is unset or empty. To
use your `gh` login for one command, set the variable to an empty string:

```sh
cd infra
terraform init
GITHUB_TOKEN="" terraform plan
GITHUB_TOKEN="" terraform apply
```

## State

State is kept locally in `infra/terraform.tfstate`. It is ignored by git, so it survives branch
switches, but it exists only on the machine that applied. Anyone else starts from the `import`
blocks in `imports.tf`, which adopt the existing settings on their first apply. Moving the state to
a shared backend such as S3 is planned for later.

## Things to know before you apply

- `github_issue_labels` and `github_repository_collaborators` are authoritative: a label, team or
  user that is not in the configuration is removed.
- The repository, the team access and the ruleset have `prevent_destroy`, so a plan that would
  delete them fails.
- The provider version is pinned exactly in `versions.tf`, and the committed `.terraform.lock.hcl`
  holds its checksums.
