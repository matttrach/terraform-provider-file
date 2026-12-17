# shellcheck shell=bash
# Stub bodies are single-quoted on purpose: they expand when the stub runs, not here.
# shellcheck disable=SC2016

Describe 'functions.sh'
  Include ./functions.sh

  setup() {
    setup_sandbox
    stub_host
    PATH="${STUBS}:${PATH}"
  }
  BeforeEach 'setup'
  AfterEach 'cleanup_sandbox'

  Describe 'the prompt' usecase:shell-helpers
    It 'shows a clean branch in green'
      stub git 'case "$1" in branch) echo "* main" ;; status) echo "nothing to commit, working tree clean" ;; esac'
      When call git_status
      The output should eq "$(green)[main]$(ce)"
    End

    It 'shows a dirty branch in red with its markers'
      stub git 'case "$1" in branch) echo "* main" ;; status) printf "%s\n" "modified: a" "Untracked files:" ;; esac'
      When call git_status
      The output should eq "$(red)[main !?]$(ce)"
    End

    It 'shows nothing outside a git repository'
      When call git_status
      The output should eq ''
    End

    Context 'marks each kind of change'
      Parameters
        "modified:   a" "!"
        "Untracked files:" "?"
        "new file:   a" "+"
        "renamed:    a -> b" ">"
        "deleted:    a" "x"
        "Your branch is ahead of 'origin/main' by 1 commit" "*"
      End

      It "marks '$1' with $2"
        stub git "echo \"$1\""
        When call parse_git_dirty
        The output should eq "$2"
      End
    End

    It 'shows the repository owner and name'
      stub git 'echo /src/github.com/rancher/terraform-provider-file'
      When call eval 'get_repo_owner; echo; get_repo_basename'
      The line 1 of output should eq 'rancher'
      The line 2 of output should eq 'terraform-provider-file'
    End

    It 'wraps colors in non-printing markers so the prompt keeps its width'
      When call green
      The output should eq "$(printf '\001\033[0;38;2;0;254;0m\002')"
    End

    It 'sizes the terminal to 70 rows and 300 columns by default'
      stub stty
      When call set_terminal_size
      The result of function calls should eq "$(printf '%s\n' 'stty rows 70' 'stty cols 300')"
    End
  End

  Describe 'shell_check' usecase:check-shell-scripts
    setup_workspace() {
      printf '#!/usr/bin/env bash\n' >"${REPO}/tool"
      : >"${REPO}/a.sh"
      : >"${REPO}/bad.sh"
      : >"${REPO}/notes.txt"
      stub shellcheck
      stub git 'case "$1" in rev-parse) echo "${REPO}" ;; -C) printf "%s\n" a.sh bad.sh gone.sh notes.txt tool ;; esac'
    }
    BeforeEach 'setup_workspace'

    It 'checks every tracked .sh file and every tracked file with a shell shebang'
      When call shell_check
      The status should be success
      The output should include 'checking a.sh...'
      The output should include 'checking tool...'
      The output should not include 'notes.txt'
      The output should not include 'gone.sh'
      The result of function calls should include 'shellcheck -x a.sh'
      The result of function calls should include 'shellcheck -x tool'
    End

    It 'fails when any script fails, after checking all of them'
      stub shellcheck '[ "$2" != bad.sh ]'
      When call shell_check
      The status should be failure
      The output should include 'checking tool...'
      The result of function calls should include 'shellcheck -x tool'
    End

    It 'fails outside a git repository'
      stub git 'exit 128'
      When call shell_check
      The status should be failure
      The stderr should eq 'Error: not inside a git repository.'
    End
  End

  Describe 'git_message' usecase:commit-with-checks
    # A repository on branch "feature" whose origin is a personal fork, with staged changes outside
    # internal/. Each example changes what it needs through the STUB_ variables.
    setup_repository() {
      export STUB_BRANCH=feature
      export STUB_REMOTE_URL=git@github.com:someone/terraform-provider-file.git
      export STUB_PORCELAIN=''
      export STUB_STAGED=1
      export STUB_INTERNAL=''
      stub cspell
      stub git '
        case "$*" in
          "rev-parse --show-toplevel") echo "${REPO}" ;;
          "rev-parse --git-dir") echo "${REPO}/.git" ;;
          rev-parse\ --verify*) exit 1 ;;
          "branch --show-current") echo "${STUB_BRANCH}" ;;
          config\ branch.*) exit 1 ;;
          remote\ get-url\ *) [ -n "${STUB_REMOTE_URL}" ] && echo "${STUB_REMOTE_URL}" || exit 2 ;;
          "status --porcelain") printf "%s" "${STUB_PORCELAIN}" ;;
          "diff --cached --quiet") [ "${STUB_STAGED}" != 1 ] ;;
          "diff --cached --name-only -- internal/") printf "%s" "${STUB_INTERNAL}" ;;
        esac'
    }
    BeforeEach 'setup_repository'

    # git_message is typed at the prompt, so each example runs it from a fresh top-level shell. Its
    # cleanup trap outlives it when another function calls it (see the known issue below), which
    # would break the examples that ShellSpec runs from inside its own functions.
    at_the_prompt() {
      bash -c '. "$1"; shift; "$@"' _ "${DEV_SPEC_ROOT}/functions.sh" "$@"
    }

    It 'prints its usage'
      When call at_the_prompt git_message --help
      The status should be success
      The output should eq 'Usage: git_message [-m] <commit-message>'
    End

    It 'requires a message'
      When call at_the_prompt git_message
      The status should be failure
      The stderr should eq 'Error: Missing commit message.'
    End

    It 'requires a conventional commit subject'
      When call at_the_prompt git_message 'update stuff'
      The status should be failure
      The stderr should include 'does not match conventional commit format'
    End

    It 'limits the subject to 72 characters'
      When call at_the_prompt git_message "fix: $(printf 'a%.0s' $(seq 1 70))"
      The status should be failure
      The stderr should include 'exceeds 72 characters (75)'
    End

    It 'refuses a message with spelling errors'
      stub cspell 'echo teh'
      When call at_the_prompt git_message 'fix: teh typo'
      The status should be failure
      The stderr should include 'spelling errors'
      The stderr should include '  - teh'
      The result of function calls should not include 'git commit'
    End

    It 'refuses a detached HEAD'
      STUB_BRANCH=''
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The stderr should eq 'Error: Cannot commit on a detached HEAD.'
    End

    It 'refuses a remote that is not configured'
      STUB_REMOTE_URL=''
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The stderr should eq "Error: Remote 'origin' is not configured."
    End

    It 'never pushes to the upstream rancher repository'
      STUB_REMOTE_URL=https://github.com/rancher/terraform-provider-file.git
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The stderr should include 'points to upstream rancher repo'
      The result of function calls should not include 'git push'
    End

    It 'refuses feat for a change outside internal/'
      When call at_the_prompt git_message 'feat: a'
      The status should be failure
      The output should include 'staging all changes'
      The stderr should include "must NOT use 'feat', 'refactor', or '!'"
      The result of function calls should not include 'git commit'
    End

    It 'refuses when nothing is staged'
      STUB_STAGED=0
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The output should include 'staging all changes'
      The stderr should eq 'Error: No changes to commit.'
    End

    It 'stops when lint fails'
      : >"${REPO}/GNUmakefile"
      stub make '[ "$3" != lint ]'
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The output should include 'staging all changes'
      The stderr should eq 'Error: Failed lint validation.'
      The result of function calls should not include 'git commit'
    End

    It 'stops when the small tests fail'
      : >"${REPO}/GNUmakefile"
      stub make '[ "$3" != test-small ]'
      When call at_the_prompt git_message 'fix: a'
      The status should be failure
      The output should include 'staging all changes'
      The stderr should eq 'Error: Failed test suite.'
      The result of function calls should not include 'git commit'
    End

    It 'stages everything, commits signed and signed off, and pushes to the fork'
      When call at_the_prompt git_message 'fix: a'
      The status should be success
      The output should include 'staging all changes'
      The result of function calls should include 'git add -A'
      The result of function calls should include 'git commit -s -S -m fix: a'
      The result of function calls should include 'git push -u origin feature'
    End

    It 'allows feat for a change under internal/'
      STUB_INTERNAL='internal/provider/x.go'
      When call at_the_prompt git_message 'feat: a'
      The status should be success
      The output should include 'staging all changes'
      The result of function calls should include 'git commit -s -S -m feat: a'
    End

    It 'joins -m paragraphs with a blank line'
      When call at_the_prompt git_message -m 'fix: a' -m 'body'
      The status should be success
      The output should include 'staging all changes'
      The result of function calls should include "$(printf 'git commit -s -S -m fix: a\n\nbody')"
    End

    It 'stashes local changes around the rebase and restores them'
      STUB_PORCELAIN=' M x'
      When call at_the_prompt git_message 'fix: a'
      The status should be success
      The output should include 'staging all changes'
      The stderr should include 'Restoring local stash...'
      The result of function calls should include 'git stash push -u -m temp-git-message-stash'
      The result of function calls should include 'git stash pop --index'
    End

    Describe 'known issues' known-issue
      Skip if 'known issue, set DEV_KNOWN_ISSUES=1 to run' known_issues_off

      # The cleanup handler runs "trap - RETURN" from inside the RETURN trap, which does not clear
      # it, then unsets itself. Every later function return in the calling shell then runs the
      # missing handler.
      It 'leaves no trap behind when another function calls it'
        When call at_the_prompt eval 'wrapper() { git_message "fix: a" >/dev/null 2>&1; }; wrapper; trap -p RETURN'
        The status should be success
        The output should eq ''
        The stderr should eq ''
      End
    End
  End
End
