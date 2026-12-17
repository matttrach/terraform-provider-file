# Tests: workflows/scripts/tests/small/check-maintainer.test.js,
#   workflows/scripts/tests/small/create-push-tag.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/scripts.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: Manual release and release candidate
  As a maintainer
  I want to publish a release or release candidate from a chosen commit on demand
  So that I can ship outside the automatic release cadence

  Background:
    Given the repository declares CI_RELEASE_MAINTAINERS "octocat"

  @small
  Scenario: Maintainers are read from the contract
    When I read the manual release workflows
    Then RELEASE_MAINTAINERS comes from the contract job
    And the contract job reads the default branch, not the dispatched branch

  @small
  Scenario: A listed maintainer is recognized
    Given the workflow is dispatched by "octocat"
    When check-maintainer.js runs
    Then the actor is a maintainer

  @small
  Scenario: Maintainer matching is exact
    Given the workflow is dispatched by "octo"
    When check-maintainer.js runs
    Then the actor is not a maintainer

  @small
  Scenario: Bot suffixes are not stripped before matching
    Given the workflow is dispatched by "foobot[bot]"
    And the repository declares CI_RELEASE_MAINTAINERS "foobot"
    When check-maintainer.js runs
    Then the actor is not a maintainer

  @small
  Scenario: An empty maintainer list fails the check
    Given the repository declares no CI_RELEASE_MAINTAINERS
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
