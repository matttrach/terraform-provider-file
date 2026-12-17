# Tests: workflows/scripts/tests/small/create-push-tag.test.js,
#   workflows/scripts/tests/small/publish-release.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/scripts.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: Automatic release
  As a release manager
  I want merges to the default branch to maintain a release PR and publish signed releases
  So that releases follow the commit history without manual steps

  @large
  Scenario: Merging the release PR publishes a signed release
    Given release-please has opened a release PR for version "1.2.0"
    When the release PR is merged
    Then tag "v1.2.0" is created
    And goreleaser builds and signs the artifacts with .goreleaser.yml
    And the GitHub release for "v1.2.0" is published

  @medium
  Scenario: The release tag is created locally before building
    Given a git repository at the release commit
    When create-local-tag.sh runs with "v1.2.0"
    Then HEAD is tagged "v1.2.0"

  @small
  Scenario: The draft release is published with its notes
    Given a draft release exists for "v1.2.0"
    When publish-release.js runs
    Then the release is no longer a draft

  @small
  Scenario: Go is set up only for Go repositories
    When I read the release workflows
    Then every setup-go step is guarded by a check for go.mod
