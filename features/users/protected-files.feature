@audience:users @feature:protected-files
Feature: Protected files
  A protected file can only be created, changed or removed by someone who holds
  its secret key. Its id is the HMAC of its contents under that key.

  @usecase:key-required @tier:medium @uses:file_local
  Rule: I make sure nobody can change a sensitive file without the secret key

    Scenario: I create a protected file with the key in my configuration
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      When I apply
      Then "secret.txt" contains "topsecret"
      And a new plan shows no changes

    Scenario: I create a protected file with the key in my environment
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my environment
      When I apply
      Then "secret.txt" contains "topsecret"
      And a new plan shows no changes

    Scenario: Creating a protected file without the key is rejected
      Given a protected file "secret.txt" containing "topsecret" signed with the key "k1"
      When I try to apply
      Then it is rejected with "no hmac secret key was provided"
      And "secret.txt" does not exist

    Scenario: Creating a protected file with the wrong key is rejected
      Given a protected file "secret.txt" containing "topsecret" signed with the key "k1"
      And my environment holds the key "wrong"
      When I try to plan
      Then it is rejected with "doesn't match our calculations"
      And "secret.txt" does not exist

    Scenario: Changing a protected file without the key is rejected
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my environment
      And I applied
      When I no longer have the key
      And I change "secret.txt" to "changed"
      And I try to apply
      Then it is rejected with "existing file's id can't be verified"
      And "secret.txt" contains "topsecret"

    Scenario: Changing a protected file's contents without a matching id is rejected
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      And I applied
      When I change "secret.txt" to "changed" without updating its id
      And I try to apply
      Then it is rejected
      And "secret.txt" contains "topsecret"

    Scenario: Changing a protected file with the key updates it
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my environment
      And I applied
      When I change "secret.txt" to "changed"
      And I apply
      Then "secret.txt" contains "changed"
      And a new plan shows no changes

    Scenario: Destroying a protected file without the key is rejected
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my environment
      And I applied
      When I no longer have the key
      And I try to destroy
      Then it is rejected
      And "secret.txt" contains "topsecret"

    Scenario: Changing a protected file after removing the key from my configuration is rejected
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      And I applied
      When I remove the key from my configuration
      And I change "secret.txt" to "changed"
      And I try to apply
      Then it is rejected with "existing file's id can't be verified"
      And "secret.txt" contains "topsecret"

    Scenario: Destroying a protected file with the key only in my configuration is rejected
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      And I applied
      When I try to destroy
      Then it is rejected with "existing file's id can't be verified"
      And "secret.txt" contains "topsecret"

    Scenario: Destroying a protected file with the key in my environment removes it
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      And I applied
      When my environment holds the key "k1"
      And I destroy
      Then "secret.txt" does not exist

  @usecase:keyless-unchanged @tier:medium @uses:file_local
  Rule: People without the key can still plan and apply when they don't change the file

    Scenario: Plan and apply without the key succeed when nothing changes
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my environment
      And I applied
      When I no longer have the key
      Then a new plan shows no changes
      And applying succeeds
      And "secret.txt" contains "topsecret"

    Scenario: Removing the key from my configuration leaves the plan unchanged
      Given a protected file "secret.txt" containing "topsecret" with the key "k1" in my configuration
      And I applied
      When I remove the key from my configuration
      Then a new plan shows no changes
      And applying succeeds
      And "secret.txt" contains "topsecret"
