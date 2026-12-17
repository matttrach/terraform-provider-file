@audience:users @feature:files-in-place
Feature: Files in place
  Terraform writes the files my servers and tools need, keeps them the way I
  configured them, and removes them when I'm done.

  @usecase:config-file @tier:medium @uses:file_local,data.file_local
  Rule: I ensure a config file exists on my server

    Scenario: The file is written with the contents I configured
      Given a file "app.conf" containing "port=8080"
      When I apply
      Then "app.conf" contains "port=8080"
      And "app.conf" has mode "0600"
      And a new plan shows no changes

    Scenario: The file gets the mode I ask for
      Given a file "app.conf" containing "port=8080" with mode "0640"
      When I apply
      Then "app.conf" has mode "0640"
      And a new plan shows no changes

    Scenario: A file someone edited is put back
      Given a file "app.conf" containing "port=8080"
      And I applied
      When someone changes "app.conf" to "port=9090"
      And I apply
      Then "app.conf" contains "port=8080"
      And a new plan shows no changes

    Scenario: A file someone deleted is written again
      Given a file "app.conf" containing "port=8080"
      And I applied
      When someone deletes "app.conf"
      And I apply
      Then "app.conf" contains "port=8080"

    Scenario: A file whose mode someone changed is put back
      Given a file "app.conf" containing "port=8080"
      And I applied
      When someone changes the mode of "app.conf" to "0644"
      And I apply
      Then "app.conf" has mode "0600"

    Scenario: Changing my configuration updates the file
      Given a file "app.conf" containing "port=8080"
      And I applied
      When I change "app.conf" to "port=9090"
      And I apply
      Then "app.conf" contains "port=9090"
      And a new plan shows no changes

    Scenario: I read the file back
      Given a file "app.conf" containing "port=8080"
      And I read "app.conf" back
      When I apply
      Then reading "app.conf" back gives "port=8080"

    Scenario: Destroying removes the file
      Given a file "app.conf" containing "port=8080"
      And I applied
      When I destroy
      Then "app.conf" does not exist

  @usecase:relay-server-info @tier:medium @uses:file_local
  Rule: I write details from my other infrastructure (an address, a user) to a file for other tools

    Scenario: Details that are only known after apply are written
      Given a server whose address is "10.0.0.1" and user is "ec2-user"
      And a file "server.json" recording the server's address and user
      When I apply
      Then "server.json" records the address "10.0.0.1" and user "ec2-user"
      And a new plan shows no changes

    Scenario: The file follows the server when its details change
      Given a server whose address is "10.0.0.1" and user is "ec2-user"
      And a file "server.json" recording the server's address and user
      And I applied
      When the server's address changes to "10.0.0.2"
      And I apply
      Then "server.json" records the address "10.0.0.2" and user "ec2-user"
      And a new plan shows no changes

  @usecase:import @tier:medium @uses:file_local
  Rule: I bring files that already exist under Terraform management

    Scenario: I import a file with an import block
      Given "app.conf" exists on disk containing "port=8080"
      And a file "app.conf" containing "port=8080" that I import
      When I apply
      Then Terraform manages "app.conf"
      And "app.conf" contains "port=8080"
      And a new plan shows no changes

    Scenario: I import a file with the command line
      Given "app.conf" exists on disk containing "port=8080"
      And a file "app.conf" containing "port=8080"
      When I import "app.conf" with the command line
      Then Terraform manages "app.conf"
      And a new plan shows no changes

    Scenario: Destroying an imported file removes it
      Given "app.conf" exists on disk containing "port=8080"
      And a file "app.conf" containing "port=8080" that I import
      And I applied
      When I destroy
      Then "app.conf" does not exist
