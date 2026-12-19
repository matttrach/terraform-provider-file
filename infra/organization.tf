# Settings in this file are set by the rancher organization, not by this repository, so this
# configuration can't control them: GitHub rejects changes to them at the repository level (the
# Actions allow list returns 409 Conflict). They are read here for reference only, and shown by
# `terraform output`. Ask the organization admins to change them.
#
# The provider has no data source for these settings, so github_rest_api reads the repository
# endpoints, which return the settings in effect for this repository.

# The Actions allow list. github_actions_repository_permissions.this sets allowed_actions to
# "selected", which applies this list.
data "github_rest_api" "actions_allow_list" {
  endpoint = "repos/rancher/${local.repository}/actions/permissions/selected-actions"

  lifecycle {
    postcondition {
      condition     = self.code == 200
      error_message = "Reading the Actions allow list returned ${self.status}."
    }
  }
}

# The rules that apply to main, including the ones from the organization ruleset
# rancher-default-ruleset. The protect-main ruleset in rulesets.tf adds the repository's own rules.
data "github_rest_api" "main_branch_rules" {
  endpoint = "repos/rancher/${local.repository}/rules/branches/main?per_page=100"

  lifecycle {
    postcondition {
      condition     = self.code == 200
      error_message = "Reading the rules on main returned ${self.status}."
    }
  }
}

output "organization_actions_allow_list" {
  description = "Actions allowed to run in this repository. Set by the organization."
  value       = jsondecode(data.github_rest_api.actions_allow_list.body)
}

output "organization_main_branch_rules" {
  description = "Rules on main that come from organization rulesets."
  value = [
    for rule in jsondecode(data.github_rest_api.main_branch_rules.body) : rule
    if rule.ruleset_source_type == "Organization"
  ]
}
