# Tests: workflows/scripts/tests/small/workflows.test.js,
#   workflows/scripts/tests/large/release-flow.test.js
Feature: License scanning
  As a compliance officer
  I want the default branch and release branches scanned by FOSSA
  So that license obligations are tracked for every shipped change

  @small
  Scenario: The FOSSA token path is derived from the repository owner
    When I read fossa.yml
    Then the Vault path is "secret/data/github/org/<owner>/fossa"

  @large
  Scenario: Pushes to the default branch upload a scan
    When a commit is pushed to the default branch
    Then the FOSSA scan uploads results without failing the pipeline
