# Tests: workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/workflow-steps.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Secret scanning
  As a security reviewer
  I want every pull request scanned for committed credentials
  So that leaked secrets are noticed before they are merged

  @medium
  Scenario: A committed credential is reported
    Given a working tree containing an AWS access key id
    When gitleaks scans the working tree
    Then it exits 1

  @small
  Scenario: Secret scanning is advisory
    When I read pull_request.yaml
    Then the gitleaks step has "continue-on-error: true"

  @large
  Scenario: The scan covers the working tree and the history
    Given a sandbox repository with the product installed
    When a contributor opens a pull request from a fork
    Then the "Scan for Secrets" job scans the working tree and the git history
