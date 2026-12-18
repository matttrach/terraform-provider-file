resource "github_actions_repository_permissions" "this" {
  repository           = github_repository.this.name
  enabled              = true
  allowed_actions      = "selected"
  sha_pinning_required = true

  # No allowed_actions_config block on purpose. The organization sets the list of allowed actions,
  # and GitHub rejects changes to it here with 409 Conflict. Without the block, the provider neither
  # reads nor writes the list. organization.tf reads it for reference.
}

# Known exception, imported unchanged: workflows that don't declare permissions get a write token
# that can also approve pull requests. Every workflow in .github/workflows declares its own
# permissions and none approves pull requests, so a follow-up change will set these to "read"
# and false.
resource "github_workflow_repository_permissions" "this" {
  repository                       = github_repository.this.name
  default_workflow_permissions     = "write"
  can_approve_pull_request_reviews = true
}
