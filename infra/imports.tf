# These blocks adopt the existing settings into state on the first apply. Once the state holds
# them, Terraform ignores these blocks, so they can stay.

import {
  to = github_repository.this
  id = "terraform-provider-file"
}

import {
  to = github_branch_default.this
  id = "terraform-provider-file"
}

import {
  to = github_repository_topics.this
  id = "terraform-provider-file"
}

import {
  to = github_repository_vulnerability_alerts.this
  id = "terraform-provider-file"
}

import {
  to = github_repository_dependabot_security_updates.this
  id = "terraform-provider-file"
}

import {
  to = github_issue_labels.this
  id = "terraform-provider-file"
}

import {
  to = github_repository_collaborators.this
  id = "terraform-provider-file"
}

import {
  to = github_actions_repository_permissions.this
  id = "terraform-provider-file"
}

import {
  to = github_workflow_repository_permissions.this
  id = "terraform-provider-file"
}

import {
  to = github_repository_ruleset.protect_main
  id = "terraform-provider-file:7418047"
}

import {
  to = github_repository_environment.copilot
  id = "terraform-provider-file:copilot"
}
