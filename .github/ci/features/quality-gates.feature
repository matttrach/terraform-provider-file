# Tests: workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/workflow-steps.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Repository quality gates
  As a reviewer
  I want every pull request to lint, build and test the repository through its Makefile
  So that broken changes are caught before merge regardless of the language or tools used

  @small
  Scenario: Pull requests run each gate through make in the CI shell
    When I read pull_request.yaml
    Then it runs "make lint", "make build", "make test-small", "make test-medium" and "make deps-check"
    And each runs through nix-run.sh

  @small
  Scenario: Large tests never run on pull requests
    When I read pull_request.yaml
    Then it does not run "make test-large"

  @small
  Scenario: Gates run with least privilege
    When I read any product workflow
    Then its default permissions are empty
    And it uses no secret other than GITHUB_TOKEN

  @medium
  Scenario: The dependency check rejects unsafe base refs
    Given the pull request base ref is "main;touch /tmp/pwned"
    When the dependency check step runs
    Then it exits 1 before running make

  @large
  Scenario: A compliant repository passes every pull request check
    Given a sandbox repository with the product installed
    When a contributor opens a pull request from a fork
    Then the Lint, Build, Test (small), Test (medium) and Dependency Check jobs succeed
