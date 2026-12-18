locals {
  # Every label in the repository. github_issue_labels is authoritative: a label that is not listed
  # here is deleted on apply. A null description leaves the label without one.
  labels = {
    "autorelease: pending" = { color = "ededed", description = null }
    "autorelease: tagged"  = { color = "ededed", description = null }
    "bug"                  = { color = "d73a4a", description = "Something isn't working" }
    "dependencies"         = { color = "0366d6", description = "Pull requests that update a dependency file" }
    "documentation"        = { color = "0075ca", description = "Improvements or additions to documentation" }
    "github_actions"       = { color = "000000", description = "Pull requests that update GitHub Actions code" }
    "go"                   = { color = "16e2e2", description = "Pull requests that update go code" }
    "internal/backport"    = { color = "BFD4F2", description = null }
    "internal/backport-PR" = { color = "bfd4f2", description = null }
    "internal/main"        = { color = "ededed", description = null }
    "internal/main-PR"     = { color = "bfd4f2", description = null }
    "internal/main-issue"  = { color = "bfd4f2", description = null }
    "internal/merged"      = { color = "ededed", description = null }
    "internal/pr-backport" = { color = "ededed", description = null }
    "internal/tracking"    = { color = "aaaaaa", description = null }
    "question"             = { color = "d876e3", description = "Further information is requested" }
    "ready-to-merge"       = { color = "ededed", description = null }
    "release/v1"           = { color = "96e577", description = "Release a new version of the 1.x line." }
    "release/v2"           = { color = "96e577", description = "Release a new version of the 2.x line." }
  }
}

resource "github_issue_labels" "this" {
  repository = github_repository.this.name

  dynamic "label" {
    for_each = local.labels
    content {
      name        = label.key
      color       = label.value.color
      description = label.value.description
    }
  }
}
