locals {
  repository = "terraform-provider-file"
}

resource "github_repository" "this" {
  name         = local.repository
  description  = "A Terraform provider to manage files."
  homepage_url = "https://registry.terraform.io/providers/rancher/file/latest"
  visibility   = "public"

  has_issues      = true
  has_discussions = false
  has_projects    = false
  has_wiki        = false
  is_template     = false
  allow_forking   = true

  # Pull requests merge as one squashed commit, and merged branches are deleted.
  allow_merge_commit          = false
  allow_rebase_merge          = false
  allow_squash_merge          = true
  allow_auto_merge            = true
  allow_update_branch         = true
  delete_branch_on_merge      = true
  squash_merge_commit_title   = "COMMIT_OR_PR_TITLE"
  squash_merge_commit_message = "COMMIT_MESSAGES"
  merge_commit_title          = "MERGE_MESSAGE"
  merge_commit_message        = "PR_TITLE"
  web_commit_signoff_required = false

  security_and_analysis {
    secret_scanning {
      status = "disabled"
    }
    secret_scanning_push_protection {
      status = "disabled"
    }
  }

  # Topics are managed by github_repository_topics, the default branch by github_branch_default and
  # vulnerability alerts by github_repository_vulnerability_alerts.

  lifecycle {
    prevent_destroy = true
  }
}

resource "github_branch_default" "this" {
  repository = github_repository.this.name
  branch     = "main"
}

resource "github_repository_topics" "this" {
  repository = github_repository.this.name
  topics     = ["terraform", "terraform-provider"]
}

resource "github_repository_vulnerability_alerts" "this" {
  repository = github_repository.this.name
  enabled    = true
}

resource "github_repository_dependabot_security_updates" "this" {
  repository = github_repository.this.name
  enabled    = false
}
