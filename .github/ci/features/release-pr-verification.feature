# Tests: workflows/scripts/tests/small/create-push-tag.test.js,
#   workflows/scripts/tests/small/forward-secrets.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: Release PR verification and release candidates
  As a release manager
  I want the release PR to pass the large test suite and publish a release candidate
  So that every release has been tested end to end before it is published

  Background:
    Given release-please opened its release PR from the upstream repository

  @small
  Scenario: Large tests receive only allowlisted secrets
    When I read release-pr-ci.yml
    Then a github-script step outside the Nix shells runs forward-secrets.js before "make test-large"
    And it is the only step that receives the JSON of every secret
    And CI_FORWARD_SECRETS comes from the contract job

  @small
  Scenario: The contract is read from the default branch
    When I read release-pr-ci.yml
    Then the contract job reads ci-config from the repository's default branch
    And not from the release PR

  @small
  Scenario: AWS credentials are optional
    When I read release-pr-ci.yml
    Then the AWS role is assumed only when the contract provides CI_AWS_ROLE_ARN

  @small
  Scenario: Large test leftovers are cleaned up after every large run
    When I read release-pr-ci.yml
    Then a separate job runs "make test-large-cleanup" after the large tests, even when they failed, timed out or were cancelled
    And it receives the AWS role session but no forwarded secrets
    And the release candidate is published only when the cleanup succeeded

  @small
  Scenario: forward-secrets exports only allowlisted secrets
    Given CI_SECRETS_JSON contains "ZONE" and "OTHER"
    And CI_FORWARD_SECRETS is "ZONE"
    When forward-secrets.js runs
    Then ZONE is masked and exported to later steps
    And OTHER is not exported

  @small
  Scenario: forward-secrets warns about missing secrets
    Given CI_FORWARD_SECRETS names a secret that is not set
    When forward-secrets.js runs
    Then it warns about the missing secret
    And it exports the secret as an empty variable

  @small
  Scenario: forward-secrets refuses reserved names
    Given CI_FORWARD_SECRETS is "GITHUB_TOKEN" or "AWS_ACCESS_KEY_ID"
    When forward-secrets.js runs
    Then the step fails
    And nothing is exported

  @small
  Scenario: The next release candidate number is calculated
    Given tags "v1.2.3-rc.0" and "v1.2.3-rc.1" exist
    When create-push-tag.js calculates the next RC for "1.2.3"
    Then tag "v1.2.3-rc.2" is created

  @large
  Scenario: A release candidate is published after large tests pass
    When the release PR CI runs
    Then "make test-small" and "make test-large" pass
    And a release candidate is built with .goreleaser_rc.yml and published
