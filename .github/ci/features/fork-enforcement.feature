# Tests: workflows/scripts/tests/medium/workflow-steps.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Fork-based contributions
  As a maintainer
  I want pull requests to come from forks
  So that branch pushes to the upstream repository cannot run privileged automation

  Background:
    Given the upstream repository is "example-org/example-repo"

  @medium
  Scenario: A pull request from a fork is allowed
    Given a pull request from "octocat/example-repo" branch "feature"
    When the fork enforcement step runs
    Then it exits 0

  @medium
  Scenario: A branch pushed to the upstream repository is blocked
    Given a pull request from "example-org/example-repo" branch "feature" by "octocat"
    When the fork enforcement step runs
    Then it exits 1
    And it explains that contributions must come from forks

  @medium
  Scenario: Only the release bot may use the release-please branch
    Given a pull request from branch "release-please--branches--main" by "octocat"
    When the fork enforcement step runs
    Then it exits 1
    And it reports a spoofing attempt

  @medium
  Scenario: Only Dependabot may use dependabot branches
    Given a pull request from upstream branch "dependabot/npm/x" by "octocat"
    When the fork enforcement step runs
    Then it exits 1

  @large
  Scenario: Fork pull requests run the full pipeline
    Given a sandbox repository with the product installed
    When a contributor opens a pull request from a fork
    Then the "Enforce Fork Contributions" check succeeds
