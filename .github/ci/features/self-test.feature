# Tests: workflows/scripts/tests/small/docs.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/small/check-catch.test.js,
#   workflows/scripts/tests/medium/workflow-steps.test.js,
#   workflows/scripts/tests/medium/check-catch.test.js
Feature: CI product self-lint and self-test
  As a maintainer of the CI product
  I want the product to lint and test itself by test size
  So that changes to .github are verified the same way in every repository

  @medium
  Scenario: The catch-binding audit rejects unbound catch clauses
    Given a directory with "try { a(); } catch { }" in a JavaScript file
    When I run "node .github/workflows/scripts/check-catch.js" on it
    Then it exits 1
    And it prints the file and line of the violation
    And catches in comments, strings, .catch() calls and node_modules are ignored
    And catch used as an object key or a method name is ignored
    And a "//" or quote inside a string, comment or regex literal does not hide a violation

  @medium
  Scenario: The runner rejects unknown suites
    When I run ".github/ci/run_tests.sh huge"
    Then it exits 2
    And it prints "unknown suite: huge"

  @medium
  Scenario: Large tests are opt-in
    Given CI_LARGE_SANDBOX_REPO is not set
    When I run ".github/ci/run_tests.sh large"
    Then it exits 0
    And it reports that large tests were skipped

  @small
  Scenario: Pull requests run the self-checks
    When I read pull_request.yaml
    Then the CI Self-Lint job runs "run_tests.sh lint"
    And the CI Self-Test job runs "run_tests.sh small medium"

  @small
  Scenario: Every feature scenario has exactly one size
    When I read every feature file
    Then every scenario is tagged with exactly one of @small, @medium or @large
    And the feature names a test file of every size it uses

  @small
  Scenario: Every workflow reference points at an existing script
    When I read every product workflow
    Then every referenced script under .github/workflows/scripts or .github/ci exists
