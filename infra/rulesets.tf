# The organization ruleset (rancher-default-ruleset) also applies to this repository. It belongs to
# the organization and is not managed here; organization.tf reads its rules on main for reference.
resource "github_repository_ruleset" "protect_main" {
  repository  = github_repository.this.name
  name        = "protect-main"
  target      = "branch"
  enforcement = "active"

  # Repository role 2 is the built-in maintain role. Integration 946600 is a GitHub App.
  bypass_actors {
    actor_id    = 2
    actor_type  = "RepositoryRole"
    bypass_mode = "always"
  }
  bypass_actors {
    actor_id    = 946600
    actor_type  = "Integration"
    bypass_mode = "always"
  }

  conditions {
    ref_name {
      include = ["~DEFAULT_BRANCH"]
      exclude = []
    }
  }

  rules {
    creation                = true
    deletion                = true
    non_fast_forward        = true
    required_linear_history = true
    required_signatures     = true

    copilot_code_review {
      review_draft_pull_requests = true
      review_on_push             = true
    }

    merge_queue {
      merge_method                      = "SQUASH"
      grouping_strategy                 = "ALLGREEN"
      max_entries_to_build              = 5
      max_entries_to_merge              = 5
      min_entries_to_merge              = 1
      min_entries_to_merge_wait_minutes = 5
      check_response_timeout_minutes    = 360
    }

    pull_request {
      allowed_merge_methods             = ["squash"]
      dismiss_stale_reviews_on_push     = true
      require_code_owner_review         = false
      require_last_push_approval        = false
      required_approving_review_count   = 1
      required_review_thread_resolution = true
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}
