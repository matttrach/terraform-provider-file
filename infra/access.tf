# Repository access is granted to teams only; there are no direct collaborators.
# github_repository_collaborators is authoritative: a team or user that is not listed here loses
# access on apply.
resource "github_repository_collaborators" "this" {
  repository = github_repository.this.name

  team {
    team_id    = "terraform-maintainers"
    permission = "admin"
  }
  team {
    team_id    = "k3s"
    permission = "push"
  }
  team {
    team_id    = "cloudnative-security"
    permission = "pull"
  }

  lifecycle {
    prevent_destroy = true
  }
}
