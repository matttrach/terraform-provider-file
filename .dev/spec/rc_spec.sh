# shellcheck shell=bash
# Commands and prompt text are single-quoted on purpose: they expand in the sandboxed shell, or
# never (PS1 must keep its command substitutions for the prompt to evaluate).
# shellcheck disable=SC2016

Describe 'rc.sh' usecase:shell-helpers
  setup() {
    setup_sandbox
    stub_host
  }
  BeforeEach 'setup'
  AfterEach 'cleanup_sandbox'

  It 'loads the variables, functions and aliases'
    When run in_sandbox bash -c '. .dev/rc.sh; echo "${TF_IN_AUTOMATION}"; type -t git_message; alias gs'
    The status should be success
    The line 1 of output should eq '1'
    The line 2 of output should eq 'function'
    The line 3 of output should eq "alias gs='git status'"
  End

  It 'loads personal overrides from the home directory and .dev/rc.local.sh'
    mkdir -p "${FAKE_HOME}/.config/alias"
    echo 'echo personal-alias-loaded' >"${FAKE_HOME}/.config/alias/default"
    echo 'echo rc-local-loaded' >"${REPO}/.dev/rc.local.sh"
    When run in_sandbox bash -c '. .dev/rc.sh'
    The line 1 of output should eq 'personal-alias-loaded'
    The line 2 of output should eq 'rc-local-loaded'
  End

  It 'does not offer to log in to gh outside an interactive terminal'
    When run in_sandbox bash -c '. .dev/rc.sh'
    The output should eq ''
    The result of function calls should not include 'gh auth'
  End
End

Describe 'variables.sh' usecase:shell-helpers
  Include ./variables.sh

  It 'marks Terraform as running in automation'
    The variable TF_IN_AUTOMATION should eq '1'
  End

  It 'points Gemini at the repository system prompt'
    The variable GEMINI_SYSTEM_MD should eq '.gemini/system.md'
  End

  It 'builds the prompt when it is shown, not when it is defined'
    The variable PS1 should include '$(get_repo_owner)'
    The variable PS1 should include '$(git_status)'
  End
End

Describe 'aliases.sh' usecase:shell-helpers
  Include ./aliases.sh

  Parameters
    gs "git status"
    gd "git diff"
    tf "terraform"
    k "kubectl"
    sc "shell_check"
  End

  It "defines $1 as $2"
    When call alias "$1"
    The output should eq "alias $1='$2'"
  End
End
