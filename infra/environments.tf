# Used by the Copilot coding agent.
resource "github_repository_environment" "copilot" {
  repository        = github_repository.this.name
  environment       = "copilot"
  can_admins_bypass = true
  wait_timer        = 0
}
