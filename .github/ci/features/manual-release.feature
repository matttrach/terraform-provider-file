# Tests: workflows/scripts/tests/small/check-maintainer.test.js,
#   workflows/scripts/tests/small/create-push-tag.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/scripts.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: Manual release and release candidate
  As a maintainer
  I want to publish a release or release candidate from a chosen commit on demand
  So that I can ship outside the automatic release cadence

  @small
  Scenario: Releases are gated on the repository admin role
    When I read the manual release workflows
    Then check-maintainer.js runs before the tag is created
    And no maintainer list is passed to it
    And the contract job reads the default branch, not the dispatched branch

  @small
  Scenario: A repository admin may release
    Given the workflow is dispatched by "octocat", an admin of the repository
    When check-maintainer.js runs
    Then the step passes

  @small
  Scenario Outline: A role below admin fails the release
    Given the workflow is dispatched by "octocat" with the "<permission>" permission
    When check-maintainer.js runs
    Then the step fails

    Examples:
      | permission |
      | write      |
      | read       |
      | none       |

  @small
  Scenario: A non-admin cannot re-run an admin's release
    Given the workflow was dispatched by an admin and re-run by a user with the "write" permission
    When check-maintainer.js runs
    Then both users are checked
    And the step fails

  @small
  Scenario: A failed permission lookup fails the release
    Given the GitHub API cannot report the actor's permission
    When check-maintainer.js runs
    Then the step fails

  @medium
  Scenario Outline: The tag must match the workflow
    Given the tag "<tag>" and expected type "<type>"
    When validate-tag.sh runs
    Then it exits <status>

    Examples:
      | tag         | type    | status |
      | v1.2.0      | release | 0      |
      | v1.2.0-rc.1 | release | 1      |
      | v1.2.0-rc.1 | rc      | 0      |
      | v1.2.0      | rc      | 1      |

  @medium
  Scenario: A failed tag fetch fails the release preparation
    Given the checked-out tag directory has an unreachable origin
    When prepare-release-dir.sh runs
    Then it fails without tagging HEAD

  @large
  Scenario: A maintainer publishes a manual release from a chosen commit
    When "octocat" dispatches the manual release with tag "v1.2.1" and a commit SHA
    Then tag "v1.2.1" points at that commit
    And the release is built with .goreleaser_manual.yml and published
