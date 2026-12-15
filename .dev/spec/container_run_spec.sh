# shellcheck shell=bash

Describe 'container-run.sh' usecase:run-in-ci-container
  setup() {
    setup_sandbox
    stub_host
    stub docker 'exit 0'
  }
  BeforeEach 'setup'
  AfterEach 'cleanup_sandbox'

  It 'runs a command non-interactively in the CI image, with only the repository mounted'
    When run in_sandbox bash .dev/container-run.sh make test
    The status should be success
    The stderr should include 'Launching isolated development container (ghcr.io/rancher/ci-image/nix:'
    The result of function calls should include 'docker run --rm -i -v '"${REPO}"':/workspace -w /workspace'
    The result of function calls should include '-e IN_CONTAINER=1 -e DEV_CONTAINER=1'
    The result of function calls should include 'nix develop /workspace/.dev#default --command bash -c'
    The result of function calls should include '-- make test'
    The result of function calls should not include "${FAKE_HOME}"
  End

  It 'opens an interactive shell with the dev rc file when no command is given'
    When run in_sandbox bash .dev/container-run.sh
    The status should be success
    The stderr should include 'Launching'
    The result of function calls should include 'docker run --rm -it'
    The result of function calls should include '--command bash --rcfile /workspace/.dev/rc.sh'
  End

  It 'uses DEV_CONTAINER_IMAGE instead of the CI image when set'
    When run in_sandbox DEV_CONTAINER_IMAGE=example.test/image:1 bash .dev/container-run.sh true
    The status should be success
    The stderr should include '(example.test/image:1)'
    The result of function calls should include ' example.test/image:1 nix develop'
  End

  It 'forwards the credentials that are set by name, never by value'
    When run in_sandbox GITHUB_TOKEN=secret-value TF_IN_AUTOMATION=1 bash .dev/container-run.sh true
    The status should be success
    The stderr should include 'Launching'
    The result of function calls should include '-e GITHUB_TOKEN'
    The result of function calls should include '-e TF_IN_AUTOMATION'
    The result of function calls should not include '-e GH_TOKEN'
    The result of function calls should not include 'secret-value'
  End

  It 'does not forward variables outside its list'
    When run in_sandbox AWS_SECRET_ACCESS_KEY=secret-value bash .dev/container-run.sh true
    The status should be success
    The stderr should include 'Launching'
    The result of function calls should not include 'AWS_SECRET_ACCESS_KEY'
  End

  It 'ignores an SSH_AUTH_SOCK that is not a socket'
    When run in_sandbox SSH_AUTH_SOCK=/nonexistent/agent.sock bash .dev/container-run.sh true
    The status should be success
    The stderr should include 'Launching'
    The result of function calls should not include 'ssh-agent.sock'
  End

  It 'falls back to podman when docker is not reachable'
    stub docker 'exit 1'
    stub podman 'exit 0'
    When run in_sandbox bash .dev/container-run.sh true
    The status should be success
    The stderr should include 'Launching'
    The result of function calls should include 'podman run --rm -i'
    The result of function calls should not include 'docker run'
  End

  It 'fails when neither docker nor podman is reachable'
    stub docker 'exit 1'
    When run in_sandbox bash .dev/container-run.sh true
    The status should equal 1
    The stderr should eq 'Error: Neither docker nor podman daemon is running and reachable.'
    The result of function calls should not include ' run '
  End
End
