@audience:users @feature:directories
Feature: Directories
  Terraform creates the directories my files live in, tells me what they hold,
  and cleans up only what it created.

  @usecase:directory-tree @tier:medium @uses:file_local_directory,file_local
  Rule: I create the directory tree my files live in, and remove it when I'm done

    Scenario: Missing parent directories are created
      Given a directory "app/config/conf.d"
      When I apply
      Then the directory "app/config/conf.d" exists
      And a new plan shows no changes

    Scenario: My files go into the directory
      Given a directory "app/conf.d"
      And a file "app/conf.d/app.conf" containing "port=8080" in that directory
      When I apply
      Then "app/conf.d/app.conf" contains "port=8080"
      And a new plan shows no changes

    Scenario: A deleted directory is created again
      Given a directory "app/conf.d"
      And I applied
      When someone deletes "app"
      And I apply
      Then the directory "app/conf.d" exists

    Scenario: Destroying removes only the directories Terraform created
      Given the directory "app" already exists
      And a directory "app/config/conf.d"
      And I applied
      When I destroy
      Then "app/config" does not exist
      And the directory "app" exists

  @usecase:directory-record @tier:medium @uses:file_local_directory,data.file_local_directory,file_local,file_local_snapshot
  Rule: I record what a directory contains

    Scenario: I list the files in a directory
      Given a directory "app"
      And a file "app/a.txt" containing "alpha" in that directory
      And a file "app/b.txt" containing "bravo" in that directory
      And I list the directory "app"
      When I apply
      Then the listing of "app" names "a.txt" and "b.txt"

    Scenario: I keep a record of a directory's listing and snapshot it
      Given a directory "app"
      And a file "app/a.txt" containing "alpha" in that directory
      And I record the listing of "app" in "listing.json"
      And a snapshot of "listing.json" refreshed by "manual"
      When I apply
      Then "listing.json" mentions "a.txt"
      And the snapshot of "listing.json" mentions "a.txt"
      And a new plan shows no changes
