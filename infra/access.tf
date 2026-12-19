# Repository access is granted to teams only; there are no direct collaborators.
# github_repository_collaborators is authoritative: a team or user that is not listed here loses
# access on apply.
#
# Only admins get write access. A user with write access can dispatch a release workflow from their
# own branch, with that branch's copy of the workflow and of its maintainer check, so release
# safety depends on this list. Other teams get triage or less.
resource "github_repository_collaborators" "this" {
  repository = github_repository.this.name

  team {
    team_id    = "terraform-maintainers"
    permission = "admin"
  }
  team {
    team_id    = "k3s"
    permission = "triage"
  }
  team {
    team_id    = "cloudnative-security"
    permission = "pull"
  }

  lifecycle {
    prevent_destroy = true
  }
}
