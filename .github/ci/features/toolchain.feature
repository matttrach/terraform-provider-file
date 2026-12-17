# Tests: workflows/scripts/tests/small/toolchain.test.js,
#   workflows/scripts/tests/medium/scripts.test.js,
#   workflows/scripts/tests/large/pull-request-flow.test.js
Feature: CI toolchain
  As a maintainer of a repository that installs the CI product
  I want the product to bring its own pinned tools
  So that its checks behave the same in every repository and never depend on my dev shell

  @small
  Scenario: The CI shell provides every tool the product calls
    When I read .github/ci/flake.nix
    Then its toolchain lists node, git, make, bash, jq, curl, gh, actionlint, shellcheck, shfmt, eslint, cspell, gitleaks, gnupg, goreleaser and the Copilot CLI
    And the Copilot CLI is the only unfree package allowed
    And it lists no repository tools such as go or terraform

  @small
  Scenario: The CI shell is pinned
    When I read .github/ci/flake.lock
    Then nixpkgs is locked to a commit and a content hash

  @small
  Scenario: Product-only steps use only the CI shell
    When I read the product workflows
    Then self-lint, self-test, secret scanning, action validation, tag and release-directory steps run "nix-run.sh --ci-only"
    And make targets and goreleaser.sh run "nix-run.sh" without --ci-only

  @medium
  Scenario Outline: The repository shell is layered on top of the CI shell
    Given a repository containing <file>
    When I run "nix-run.sh --dry-run make lint"
    Then the outer shell is the CI shell from .github/ci
    And the repository shell is <repo shell>, nested inside the CI shell

    Examples:
      | file            | repo shell                |
      | .dev/flake.nix  | <repository>/.dev#ci      |
      | flake.nix       | <repository> (default)    |
      | no flake        | none                      |

  @medium
  Scenario: --ci-only ignores the repository shell
    Given a repository containing .dev/flake.nix
    When I run "nix-run.sh --ci-only --dry-run gitleaks detect"
    Then only the CI shell is entered

  @medium
  Scenario: Commands run directly inside an existing Nix shell
    Given IN_NIX_SHELL is set
    When I run "nix-run.sh bash -c 'exit 4'"
    Then the command runs without entering another shell
    And nix-run.sh exits 4

  @medium
  Scenario: --ci-only enters the CI shell unless the CI-only shell is active
    Given IN_NIX_SHELL is set and CI_NIX_SHELL is not "ci"
    When I run "nix-run.sh --ci-only --dry-run gitleaks detect"
    Then only the CI shell is entered
    And inside the shell CI_NIX_SHELL is "ci", so a nested --ci-only call runs directly

  @large
  Scenario: The CI shell builds in the CI container
    Given a pull request from a fork to a sandbox repository
    When the CI Self-Lint and CI Self-Test jobs run in the CI container image
    Then nix develop .github/ci succeeds
    And both jobs pass
