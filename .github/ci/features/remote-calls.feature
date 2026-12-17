# Tests: workflows/scripts/tests/small/remote-call-retry.test.js,
#   workflows/scripts/tests/small/with-retry.test.js,
#   workflows/scripts/tests/small/log-retries.test.js,
#   workflows/scripts/tests/medium/retry.test.js
Feature: Remote call resilience
  As a maintainer of a repository that installs the CI product
  I want every call the product makes to a remote API to retry only transient errors, with exponential backoff
  So that outages and rate limits don't fail my pipelines, and failures never hammer the remote service

  @small
  Scenario: JavaScript remote calls are wrapped in withRetry
    When I read the product scripts and the inline github-script blocks of the product workflows
    Then every GitHub API call, fetch, gh CLI and Copilot CLI call runs inside a callback passed to withRetry

  @small
  Scenario: Shell remote commands go through retry_remote
    When I read the product shell scripts and the run steps of the product workflows
    Then every gh, curl, wget and network git command runs through retry_remote
    And the only exemption is "goreleaser release", which is not idempotent and retries its own uploads

  @small
  Scenario: nix-run.sh retries fetching its shells but never the command
    When I read nix-run.sh
    Then it enters the nix develop shells through retry_remote
    And it runs the requested command exactly once, so a failing test is never repeated

  @small
  Scenario: withRetry retries only retryable errors with backoff of at least 3 seconds
    Given a call that fails
    When the error is HTTP 408, 429, 500, 502, 503 or 504, a rate-limited 403, a transient network error or transient CLI output
    And a failed CLI's exit code is not mistaken for an HTTP status
    Then withRetry retries it with exponential backoff and up to 25% jitter, never waiting less than 3 seconds
    And any other error, such as 404, 422 or bad credentials, is rethrown at once

  @small
  Scenario: Retries are visible in the workflow log
    Given a call wrapped with logRetries(core)
    When it is retried
    Then a workflow warning names the retry number, the error and the delay

  @medium
  Scenario: retry_remote retries transient errors with backoff of at least 3 seconds
    Given a command that fails twice with "HTTP 503"
    When I run it through retry_remote
    Then it succeeds on the third attempt
    And it waited about 3 and then 6 seconds between attempts

  @medium
  Scenario: retry_remote fails fast on errors that are not transient
    Given a command that fails with "HTTP 404: Not Found"
    When I run it through retry_remote
    Then it is not retried
    And retry_remote exits with the command's exit code

  @medium
  Scenario: retry_remote gives up after RETRY_MAX_ATTEMPTS
    Given a command that always fails with "HTTP 500"
    And RETRY_MAX_ATTEMPTS is 2
    When I run it through retry_remote
    Then it runs twice and exits with the command's exit code
