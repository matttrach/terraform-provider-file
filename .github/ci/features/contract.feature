# Tests: workflows/scripts/tests/small/contract.test.js,
#   workflows/scripts/tests/small/docs.test.js,
#   workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/medium/contract.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Interface contract and repository configuration
  As a repository maintainer
  I want the CI product to reach my repository only through documented make targets
  So that the same .github directory works in any repository that implements them

  Background:
    Given a repository with a GNUmakefile, makefile or Makefile at its root

  @medium
  Scenario: A compliant repository passes the contract check
    Given the Makefile defines ci-config, lint, build, test-small, test-medium, test-large, test-large-cleanup and deps-check
    And "make ci-config" prints "CI_CONTRACT_VERSION=1"
    When I run "node .github/workflows/scripts/contract.mjs check"
    Then it exits 0
    And it prints "Contract satisfied"

  @medium
  Scenario: A missing target is reported
    Given the Makefile does not define "test-medium"
    When I run the contract check
    Then it exits 1
    And it names "test-medium" as missing

  @medium
  Scenario: A target declared only in .PHONY is reported as a stub
    Given "deps-check" is listed in .PHONY but has no rule
    When I run the contract check
    Then it exits 1
    And it reports "deps-check" as having no recipe or prerequisites

  @medium
  Scenario: The check never runs build or test recipes
    Given the "lint" recipe would create a marker file
    When I run the contract check
    Then the marker file does not exist

  @medium
  Scenario: ci-config works without the CI toolchain
    Given only make, bash and sh are on PATH
    When I run the contract check against the host repository
    Then it exits 0

  @medium
  Scenario: ci-config with prerequisites is a violation
    Given the Makefile declares "ci-config: build"
    When I run the contract check
    Then it exits 1
    And it reports "ci-config" as having prerequisites
    And the build recipe does not run

  @medium
  Scenario: A broken make or bad usage is an environment error
    Given make is missing from PATH, prints no database, or the checker gets an unknown argument
    When I run the contract check
    Then it exits 2
    And it does not report a contract violation

  @small
  Scenario Outline: Invalid configuration values are rejected
    Given "make ci-config" prints "<line>"
    When the configuration is validated
    Then the error mentions "<key>"

    Examples:
      | line                                   | key                          |
      | CI_CONTRACT_VERSION=2                  | CI_CONTRACT_VERSION          |
      | CI_RELEASE_MAINTAINERS=not_a_login!    | CI_RELEASE_MAINTAINERS       |
      | CI_AWS_ROLE_ARN=arn:aws:iam::1:role/x  | CI_AWS_ROLE_ARN              |
      | CI_AWS_ROLE_DURATION_SECONDS=60        | CI_AWS_ROLE_DURATION_SECONDS |
      | CI_FORWARD_SECRETS=GITHUB_TOKEN        | CI_FORWARD_SECRETS           |
      | CI_PRODUCT_PATHS=./src/ | CI_PRODUCT_PATHS |
      | CI_UNKNOWN=1                           | CI_UNKNOWN                   |

  @small
  Scenario: Defaults are applied to optional keys
    Given "make ci-config" prints only "CI_CONTRACT_VERSION=1"
    When the configuration is validated
    Then CI_AWS_ROLE_DURATION_SECONDS is "3600"
    And every other optional key is empty

  @small
  Scenario: Configuration is published as workflow outputs
    Given a valid configuration
    When the checker runs with "--github-output"
    Then one single-line output is written per configuration key
    And contract.yml declares exactly those outputs

  @small
  Scenario: The documented contract matches the checker
    When I compare CONTRACT.md with contract.mjs
    Then every required target and configuration key is documented
    And nothing else is documented as a target or key

  @large
  Scenario: A pull request that breaks the contract fails the Contract check
    Given a sandbox repository with the product installed
    When a pull request renames the "test-small" target
    Then the "Interface Contract" check fails
