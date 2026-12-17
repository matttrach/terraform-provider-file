# Tests: workflows/scripts/tests/small/verify-pr-requirements.test.js,
#   workflows/scripts/tests/small/copilot-tally.test.js,
#   workflows/scripts/tests/small/get-target-pr.test.js,
#   workflows/scripts/tests/small/validate-commit-message.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: Pull request verification and auto-merge
  As a maintainer
  I want approved pull requests to be verified and squash merged automatically
  So that merges are consistent and every squash commit follows the commit policy

  @small
  Scenario: The target pull request is resolved from the triggering run
    Given the pull_request workflow completed for a pull request
    When get-target-pr.js runs
    Then it returns that pull request number

  @small
  Scenario: Release-please pull requests are never auto-merged
    Given the pull request comes from the release-please branch
    When the requirements are verified
    Then verification fails with an exemption reason

  @small
  Scenario Outline: Unfinished or failed checks block the merge
    Given a pull request whose check "Lint" is <state>
    When the requirements are verified
    Then verification fails and reports <report>

    Examples:
      | state       | report                  |
      | in progress | the pending check count |
      | failed      | the failed check name   |

  @small
  Scenario: A human approval and an AI review are required
    Given a pull request without an approval from a collaborator, member or owner
    When the requirements are verified
    Then verification fails with a reviews reason

  @small
  Scenario: Unsigned commits block the merge
    Given a pull request with a commit that is not signed and verified
    When the requirements are verified
    Then verification fails and lists the commit

  @small
  Scenario: Dependabot pull requests need only an AI review
    Given a pull request opened by "dependabot[bot]" with an AI review and no human approval
    When the requirements are verified
    Then verification passes

  @small
  Scenario: Unresolved review threads block the merge
    Given a pull request with an unresolved review thread
    When the requirements are verified
    Then verification fails and lists the thread

  @small
  Scenario: Copilot threads without an audit verdict block the merge
    Given a Copilot review thread with no "audit: accepted", "audit: rejected" or "audit: duplicate" reply
    When the requirements are verified
    Then verification fails and lists the thread under Copilot Audit

  @small
  Scenario: The merge uses trusted contract values
    When I read pr-executor.yml
    Then the merge step receives PRODUCT_PATHS from a contract job on the default branch
    And the merge token path is derived from the repository owner and name

  @large
  Scenario: A verified pull request is squash merged
    Given a pull request with passing checks, a human approval and an AI review
    When a collaborator comments "/merge"
    Then the pull request is squash merged with a Conventional Commit title
