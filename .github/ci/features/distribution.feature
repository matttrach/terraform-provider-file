# Tests: workflows/scripts/tests/small/docs.test.js,
#   workflows/scripts/tests/medium/install.test.js,
#   workflows/scripts/tests/medium/portability.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: Distribution: install and upgrade
  As a maintainer of several repositories
  I want to copy the CI product into a repository with one command
  So that every repository runs the same, current pipeline

  @medium
  Scenario: Installing into a new repository
    Given a git repository with a compliant Makefile and no .github directory
    When I run ".github/ci/install.sh <target>"
    Then every file in manifest.txt is copied with the same content and mode
    And the contract check passes

  @medium
  Scenario: Upgrading removes retired product files
    Given the target lists "workflows/retired.yml" in its installed manifest
    And the new manifest does not list it
    When I run the installer
    Then "workflows/retired.yml" is removed
    And directories left empty by the removal are removed

  @medium
  Scenario: Repository-owned files are never touched
    Given the target has ".github/CODEOWNERS" and ".github/workflows/local-deploy.yml"
    When I run the installer
    Then both files are unchanged

  @medium
  Scenario: Installing twice changes nothing
    Given the product is installed
    When I run the installer again
    Then it reports 0 added, 0 updated and 0 removed

  @medium
  Scenario: Previewing an install
    When I run the installer with "--check-only"
    Then it lists the files it would add
    And it writes nothing

  @medium
  Scenario: A target that breaks the contract is reported
    Given the target has no Makefile
    When I run the installer
    Then the files are installed
    And it exits 1 and points to CONTRACT.md

  @medium
  Scenario: Unsafe manifests are rejected
    Given the installed manifest lists "../outside.txt"
    When I run the installer
    Then it exits 2

  @medium
  Scenario: Non-canonical manifest entries are rejected
    Given the installed manifest lists "./workflows/local-deploy.yml"
    When I run the installer
    Then it exits 2 and workflows/local-deploy.yml is left in place

  @medium
  Scenario: A symlinked product file is replaced, not followed
    Given a product file in the target is a symlink to a file outside the repository
    When I run the installer
    Then the symlink is replaced with the product file
    And the file outside the repository is unchanged

  @medium
  Scenario: A hardlinked product file is replaced, not written through
    Given a product file in the target is a hardlink to a file outside the repository
    When I run the installer
    Then the target gets a new product file
    And the file outside the repository is unchanged

  @medium
  Scenario: A symlinked directory in the target is refused
    Given ".github/workflows" in the target is a symlink to a directory outside the repository
    When I run the installer
    Then it exits 2
    And nothing is written inside or outside the repository

  @medium
  Scenario: A symlinked file or directory in the source is refused
    Given a product file or one of its directories in the source is a symlink
    When I run the installer
    Then it exits 2
    And nothing is written to the target

  @medium
  Scenario: Product files contain no host repository values
    Given the host repository name, maintainers and AWS role from "make ci-config"
    When I scan every file in manifest.txt
    Then none of those values appear

  @medium
  Scenario: Product scripts import only product files
    Given every JavaScript file in manifest.txt
    When I resolve its relative imports
    Then each one is listed in manifest.txt, so nothing is loaded from the host's tools/

  @small
  Scenario: The manifest lists exactly the product files
    When I compare manifest.txt with .github/ci, .github/workflows and .github/workflows/scripts
    Then every product file is listed
    And every listed file exists
    And only workflows/local-*.yml workflows are left out

  @large
  Scenario: An installed product runs in a fresh repository
    Given a sandbox repository with a compliant Makefile
    When the product is installed and a pull request is opened from a fork
    Then every pull request check succeeds
