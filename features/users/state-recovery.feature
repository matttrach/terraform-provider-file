@audience:users @feature:state-recovery
Feature: Recover files from state
  Terraform keeps a snapshot of a file in my state, so I can put the file back
  the way it was when I took the snapshot.

  @usecase:restore-from-snapshot @tier:medium @uses:file_local,file_local_snapshot,data.file_local_snapshot
  Rule: I store files in my state and if their contents change or they are missing I restore them from my state snapshot

    Background:
      Given "app.conf" exists on disk containing "port=8080"
      And a snapshot of "app.conf" refreshed by "v1"
      And "app.conf" is restored from its snapshot
      And I applied

    Scenario: The snapshot holds the file as it was
      Then the snapshot of "app.conf" holds "port=8080"
      And a new plan shows no changes

    Scenario: A changed file is restored from the snapshot
      When someone changes "app.conf" to "port=9090"
      And I apply
      Then "app.conf" contains "port=8080"
      And a new plan shows no changes

    Scenario: A missing file is restored from the snapshot
      When someone deletes "app.conf"
      And I apply
      Then "app.conf" contains "port=8080"
      And a new plan shows no changes

  @usecase:refresh-on-demand @tier:medium @uses:file_local_snapshot,data.file_local_snapshot
  Rule: I refresh my snapshot only when I decide to

    Background:
      Given "report.txt" exists on disk containing "first"
      And a snapshot of "report.txt" refreshed by "v1"
      And I applied

    Scenario: A changed file doesn't change the snapshot
      When someone changes "report.txt" to "second"
      And I apply
      Then the snapshot of "report.txt" holds "first"
      And a new plan shows no changes

    Scenario: Changing the trigger refreshes the snapshot
      When someone changes "report.txt" to "second"
      And I change the trigger of the snapshot of "report.txt" to "v2"
      And I apply
      Then the snapshot of "report.txt" holds "second"
      And a new plan shows no changes

  @usecase:compressed-snapshots @tier:medium @uses:file_local_snapshot,data.file_local_snapshot
  Rule: I keep my snapshots small by compressing them

    Scenario: A compressed snapshot is smaller than the file and reads back whole
      Given "big.log" exists on disk containing "all quiet. " repeated 200 times
      And a compressed snapshot of "big.log" refreshed by "v1"
      When I apply
      Then the snapshot of "big.log" holds "all quiet. " repeated 200 times
      And the snapshot of "big.log" is smaller than the file
      And a new plan shows no changes

    Scenario: A file is restored from a compressed snapshot
      Given "app.conf" exists on disk containing "port=8080"
      And a compressed snapshot of "app.conf" refreshed by "v1"
      And "app.conf" is restored from its snapshot
      And I applied
      When someone deletes "app.conf"
      And I apply
      Then "app.conf" contains "port=8080"

  @usecase:several-versions @tier:medium @uses:file_local_snapshot,data.file_local_snapshot
  Rule: I keep several versions of the same file

    Scenario: Each snapshot keeps the version it captured
      Given "app.conf" exists on disk containing "version one"
      And a snapshot "first" of "app.conf" refreshed by "v1"
      And I applied
      When someone changes "app.conf" to "version two"
      And I add a snapshot "second" of "app.conf" refreshed by "v1"
      And I apply
      Then the snapshot "first" holds "version one"
      And the snapshot "second" holds "version two"
      And a new plan shows no changes
