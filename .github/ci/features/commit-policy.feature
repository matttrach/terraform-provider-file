# Tests: workflows/scripts/tests/small/validate-commit-message.test.js,
#   workflows/scripts/tests/small/merge-pr.test.js,
#   workflows/scripts/tests/small/product-paths.test.js,
#   workflows/scripts/tests/small/workflows.test.js
Feature: Commit message policy
  As a release manager
  I want commit titles to follow Conventional Commits and respect the product boundary
  So that release-please computes correct semantic versions

  Background:
    Given the repository declares CI_PRODUCT_PATHS "src/"

  @small
  Scenario: A conventional title that touches the product is accepted
    Given a commit titled "feat: add retries" that changes "src/client.go"
    When the commit is validated
    Then it is valid

  @small
  Scenario: A non-conventional title is rejected
    Given a commit titled "added retries"
    When the commit is validated
    Then it is invalid
    And the reason lists the accepted types

  @small
  Scenario Outline: Version-bumping types are rejected outside the product
    Given a commit titled "<title>" that changes only "docs/guide.md"
    When the commit is validated
    Then it is invalid
    And the reason names the product paths "src/"

    Examples:
      | title                  |
      | feat: new guide        |
      | fix: typo              |
      | refactor: reorganize   |
      | docs!: breaking change |

  @small
  Scenario: Merge commits are skipped
    Given a merge commit with two parents
    When the commit is validated
    Then it is valid

  @small
  Scenario: An empty product path list treats every change as product
    Given the repository declares no CI_PRODUCT_PATHS
    And a commit titled "feat: new guide" that changes only "docs/guide.md"
    When the commit is validated
    Then it is valid

  @small
  Scenario: Product paths match whole path segments
    Given the repository declares CI_PRODUCT_PATHS "src" without a trailing slash
    And a commit titled "feat: move old code" that changes only "src-old/client.go"
    When the commit is validated
    Then it is invalid
    And a commit that changes "src/client.go" is product

  @small
  Scenario: Pull requests pass the product paths from the contract
    When I read pull_request.yaml
    Then the commit validation step receives PRODUCT_PATHS from the contract job

  @small
  Scenario Outline: The merge executor applies the same rules to squash titles
    Given a pull request that changes only "docs/guide.md"
    When the merge executor falls back to the first commit title "<title>"
    Then the squash title is "<squash>"
    And a Copilot-generated title using "feat", "fix", "refactor" or "!" is rejected

    Examples:
      | title              | squash               |
      | fix: typo          | chore: typo          |
      | feat(ci)!: new job | chore(ci): new job   |
      | update docs        | chore: update docs   |

  @small
  Scenario: A rename out of the product counts as a product change
    Given a commit that renames "src/client.go" to "docs/client.go"
    When the commit is validated
    Then it is treated as a product change

  @small
  Scenario: The merge executor keeps breaking-change footers out of non-product squashes
    Given a pull request that changes only "docs/guide.md"
    When Copilot drafts a squash body containing "BREAKING CHANGE: renamed input"
    Then the draft is rejected and Copilot is asked to regenerate
    And the Copilot prompt forbids "feat", "fix", "refactor", "!" and "BREAKING CHANGE" footers
    And a fallback squash body relabels any "BREAKING CHANGE" footer as a non-product note
