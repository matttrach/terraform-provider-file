# Tests: workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/workflow-steps.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Action pinning and freshness
  As a security reviewer
  I want every third-party action pinned to a full commit SHA at its latest release
  So that a moved tag cannot change what our workflows run

  @small
  Scenario: Every external action is pinned to a commit SHA
    When I read every product workflow
    Then every external "uses:" reference ends in a 40 character commit SHA
    And is followed by a version comment

  @small
  Scenario: Local reusable workflows are exempt from pinning
    Given a job uses "./.github/workflows/contract.yml"
    When pinning is checked
    Then the reference is accepted

  @medium
  Scenario: The freshness audit fails when a release cannot be looked up
    Given a workflow pin with a release link
    And the GitHub API keeps failing for that release
    When I run "update-action-versions.sh --validate"
    Then it exits 1 and names the release lookups that failed
    And it does not report that validation passed

  @large
  Scenario: Outdated pins fail when workflows change
    Given a pull request that changes a file under .github/workflows
    When the "Validate Action SHAs" job runs
    Then it fails if any action is not pinned to its latest release

  @large
  Scenario: Pull requests that do not touch workflows skip the freshness audit
    Given a pull request that changes no file under .github/workflows
    When the "Validate Action SHAs" job runs
    Then it succeeds without querying releases
