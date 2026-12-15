# shellcheck shell=bash

Describe 'envrc.sh' usecase:enter-dev-shell
  setup() {
    setup_sandbox
    stub_host
  }
  BeforeEach 'setup'
  AfterEach 'cleanup_sandbox'

  # The repository .envrc sources .dev/envrc.sh with its own arguments.
  SOURCE_ENVRC='. .dev/envrc.sh "$@"'

  Describe 'inside the dev shell or the CI container'
    It 'loads the shell helpers without starting another environment'
      When run in_sandbox IN_NIX_SHELL=1 bash -c "${SOURCE_ENVRC}; type -t shell_check" envrc
      The status should be success
      The line 1 of output should eq 'Setting up dev environment...'
      The line 2 of output should eq 'function'
      The result of function calls should not include 'develop'
      The result of function calls should not include ' run '
    End

    Context 'when the container variables are set'
      Parameters
        'IN_CONTAINER=1'
        'DEV_CONTAINER=1'
      End

      It "treats $1 as already inside the container"
        When run in_sandbox "$1" bash -c "${SOURCE_ENVRC}" envrc
        The output should eq 'Setting up dev environment...'
        The result of function calls should not include 'develop'
        The result of function calls should not include ' run '
      End
    End
  End

  Describe 'inside the dev shell'
    It 'links docker-compose as a docker CLI plugin'
      stub docker-compose
      When run in_sandbox IN_NIX_SHELL=1 bash -c "${SOURCE_ENVRC}" envrc
      The output should eq 'Setting up dev environment...'
      The path "${FAKE_HOME}/.docker/cli-plugins/docker-compose" should be symlink
    End

    It 'treats a shell that runs from the Nix store as the dev shell'
      Skip if 'the container check comes first' inside_a_container
      stub which 'echo /nix/store/0000-bash/bin/bash'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc
      The output should eq 'Setting up dev environment...'
      The result of function calls should not include 'develop'
    End
  End

  Describe 'under direnv'
    Skip if 'the container check comes first' inside_a_container

    It 'loads the shell helpers and activates the .dev flake'
      When run in_sandbox bash -c "use_flake() { echo \"use_flake \$*\"; }; ${SOURCE_ENVRC}; type -t git_message" envrc
      The status should be success
      The line 1 of output should eq "use_flake ${REPO}/.dev#default"
      The line 2 of output should eq 'function'
      The result of function calls should not include ' run '
    End
  End

  Describe 'on a workstation with a container runtime'
    Skip if 'the container check comes first' inside_a_container

    It 'runs the CI container with the given command'
      stub docker 'exit 0'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc make test
      The status should be success
      The stderr should include 'Launching isolated development container'
      The result of function calls should include "docker run --rm -i -v ${REPO}:/workspace"
      The result of function calls should include '-- make test'
      The result of function calls should not include 'develop .dev'
    End

    It 'falls back to podman'
      stub podman 'exit 0'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc
      The stderr should include 'Launching'
      The result of function calls should include 'podman run --rm -it'
    End

    It 'opens the native shell instead when DEV_NATIVE=1'
      stub docker 'exit 0'
      When run in_sandbox DEV_NATIVE=1 bash -c "${SOURCE_ENVRC}" envrc
      The output should include 'Entering Environment...'
      The result of function calls should include "develop ${REPO}/.dev#default"
      The result of function calls should not include 'docker info'
      The result of function calls should not include ' run '
    End
  End

  Describe 'on a workstation without a container runtime'
    Skip if 'the container check comes first' inside_a_container

    It 'adds the flake to a per-repository Nix profile and opens the dev shell from it'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc
      The status should be success
      The line 1 of output should eq 'Entering Environment...'
      The output should include 'Exiting Dev Environment...'
      The result of function calls should include "profile add ${REPO}/.dev --profile ${FAKE_HOME}/.config/nix/profiles/terraform-provider-file"
      The result of function calls should include "develop ${REPO}/.dev#default --ignore-environment --impure"
      The result of function calls should include "--command bash -c bash --rcfile '${REPO}/.dev/rc.sh'"
    End

    It 'keeps only the allowlisted variables in the dev shell'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc
      The output should include 'Starting...'
      The result of function calls should include '--keep HOME --keep TERM'
      The result of function calls should include '--keep GITHUB_TOKEN --keep GH_TOKEN --keep GEMINI_API_KEY --keep ANTHROPIC_API_KEY --keep TF_IN_AUTOMATION'
      The result of function calls should include '--keep KUBECONFIG'
      The result of function calls should not include '--keep PATH'
    End

    It 'prunes old profile generations when the shell exits'
      When run in_sandbox bash -c "${SOURCE_ENVRC}" envrc
      The output should include 'Cleaning Up...'
      The result of function calls should include "nix-env --profile ${FAKE_HOME}/.config/nix/profiles/terraform-provider-file --delete-generations +3"
    End
  End

  Describe 'known issues' known-issue
    Skip if 'known issue, set DEV_KNOWN_ISSUES=1 to run' known_issues_off
    Skip if 'the container check comes first' inside_a_container

    # envrc.sh treats any non-empty DEV_CONTAINER as "already inside the container", so the
    # DEV_CONTAINER=0 opt-out its container check reads can never be reached.
    It 'opens the native shell when DEV_CONTAINER=0 opts out of the container'
      stub docker 'exit 0'
      When run in_sandbox DEV_CONTAINER=0 bash -c "${SOURCE_ENVRC}" envrc
      The output should include 'Entering Environment...'
      The result of function calls should include "develop ${REPO}/.dev#default"
      The result of function calls should not include ' run '
    End
  End
End
