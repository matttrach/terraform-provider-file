# shellcheck shell=bash
#
# Helpers shared by the .dev specs. Every spec runs the real scripts against stub commands in a
# throwaway repository and home directory, so no spec starts Nix or a container, talks to a git
# remote, or reads the real $HOME.

# shellcheck disable=SC2034 # ShellSpec reads these hooks by name.
spec_helper_precheck() {
  minimum_version '0.28.1'
}

# The .dev directory (ShellSpec runs from it, see .dev/.shellspec).
DEV_SPEC_ROOT="${SHELLSPEC_PROJECT_ROOT}"

# setup_sandbox: creates a sandbox with a repository whose .dev links to the real scripts, an empty
# home directory, a directory for stub commands and a log the stubs append their arguments to.
setup_sandbox() {
  # The physical path, as the scripts see it (macOS links /tmp to /private/tmp).
  SANDBOX="$(cd "$(mktemp -d "${SHELLSPEC_TMPBASE}/sandbox.XXXXXX")" && pwd -P)"
  REPO="${SANDBOX}/repo"
  FAKE_HOME="${SANDBOX}/home"
  STUBS="${SANDBOX}/bin"
  STUB_LOG="${SANDBOX}/calls.log"
  mkdir -p "${REPO}/.dev" "${FAKE_HOME}" "${STUBS}"
  local script
  for script in envrc.sh rc.sh functions.sh aliases.sh variables.sh container-run.sh; do
    ln -s "${DEV_SPEC_ROOT}/${script}" "${REPO}/.dev/${script}"
  done
  : >"${STUB_LOG}"
  export SANDBOX REPO FAKE_HOME STUBS STUB_LOG
}

cleanup_sandbox() {
  rm -rf "${SANDBOX}"
}

# stub NAME [BODY]: puts a NAME command ahead of the real one. It logs "NAME ARGS..." to $STUB_LOG,
# then runs BODY (default: succeed).
stub() {
  local name="$1"
  local body="${2:-exit 0}"
  {
    echo '#!/usr/bin/env bash'
    echo "echo \"${name} \$*\" >>\"\${STUB_LOG}\""
    echo "${body}"
  } >"${STUBS}/${name}"
  chmod +x "${STUBS}/${name}"
}

# stub_host: the commands the environment scripts reach for, all inert. git is not a repository,
# which finds nothing, and neither container runtime is reachable.
stub_host() {
  stub git 'exit 128'
  stub which 'exit 1'
  stub nix
  stub nix-env
  stub docker 'exit 1'
  stub podman 'exit 1'
  stub gh 'exit 1'
}

# in_sandbox [VAR=value...] COMMAND...: runs COMMAND from the sandbox repository with a clean
# environment: only the stubs ahead of the real PATH, the sandbox home, and the given variables.
# Standard input is not a terminal, as in CI, so nothing waits for an answer.
in_sandbox() {
  (cd "${REPO}" && exec env -i PATH="${STUBS}:${PATH}" HOME="${FAKE_HOME}" TERM=dumb \
    REPO="${REPO}" STUB_LOG="${STUB_LOG}" "$@" </dev/null)
}

# calls: what the stubs were asked to do, one call per line.
calls() {
  cat "${STUB_LOG}"
}

# The host checks in envrc.sh see /.dockerenv inside any container, CI included, and cannot be
# pointed elsewhere, so specs of the workstation paths only run on a workstation.
inside_a_container() {
  [ -f /.dockerenv ]
}

# Specs of known issues document a defect and fail until it is fixed. They are skipped unless
# DEV_KNOWN_ISSUES=1.
known_issues_off() {
  [ -z "${DEV_KNOWN_ISSUES:-}" ]
}
