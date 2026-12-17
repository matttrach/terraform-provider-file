#!/usr/bin/env bash
#
# Helper: nix-run.sh
# Description: Executes a command inside the Nix development environment safely with a clean git tree and retry mechanisms.
# Conforms to shell-scripts.instructions.md guidelines.
#
# Shells (see .github/ci/CONTRACT.md "Toolchain"):
#   - The CI product shell (.github/ci/flake.nix) is always entered. It holds the tools the
#     product's own workflows and scripts need.
#   - Unless --ci-only is given, the repository's shell is layered on top of it when the
#     repository has one: .dev/flake.nix (output "ci"), else a root flake.nix (default
#     shell). Repository tools come first on PATH; product tools stay available.

set -euo pipefail

# Global variable for temporary script tracking to ensure safe cleanup on EXIT.
# Keeps the variable permanently in scope for the global EXIT trap under 'set -u'.
SCRIPT_FILE=""

GITHUB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NIX_BIN="${NIX_BIN:-/home/suse/.nix-profile/bin/nix}"
NIX_FLAGS=(--extra-experimental-features nix-command --extra-experimental-features flakes)

# Fetching the shells is the remote part: it goes through retry_remote (transient errors only,
# backoff of at least 3s). The command itself runs once, so a real failure is never repeated.
# shellcheck source=SCRIPTDIR/lib/retry.sh
source "${GITHUB_DIR}/workflows/scripts/lib/retry.sh"

show_help() {
  cat <<EOF
Usage: nix-run.sh [--ci-only] [--dry-run] command [args...]

Executes a command inside the Nix development environment safely with a clean git tree and retry mechanisms.

  --ci-only  use only the CI product shell (.github/ci/flake.nix), not the repository's shell
  --dry-run  print the shells and the nix command that would run, then exit 0

Environment:
  NIX_BIN    nix executable (default: /home/suse/.nix-profile/bin/nix)
EOF
}

setup_ssl() {
  if [[ -z "${NIX_SSL_CERT_FILE:-}" ]]; then
    for cert in /etc/ssl/certs/ca-certificates.crt \
      /etc/ssl/certs/ca-bundle.crt \
      /etc/pki/tls/certs/ca-bundle.crt \
      /etc/ssl/ca-bundle.pem \
      /var/lib/ca-certificates/ca-bundle.pem; do
      if [[ -f "${cert}" ]]; then
        export NIX_SSL_CERT_FILE="${cert}"
        break
      fi
    done
  fi

  export SSL_CERT_FILE="${NIX_SSL_CERT_FILE:-}"
  export CURL_CA_BUNDLE="${NIX_SSL_CERT_FILE:-}"
}

# Prints the repository's flake reference, or nothing when the repository has no flake.
repo_flake() {
  if [[ -f "${PWD}/.dev/flake.nix" ]]; then
    echo "${PWD}/.dev#ci"
  elif [[ -f "${PWD}/flake.nix" ]]; then
    echo "${PWD}"
  fi
}

main() {
  local ci_only=false
  local dry_run=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --ci-only) ci_only=true ;;
      --dry-run) dry_run=true ;;
      *) break ;;
    esac
    shift
  done

  if [[ $# -eq 0 || "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    show_help
    exit 0
  fi

  # Anti-nested Nix shell optimization. --ci-only needs the CI shell alone, so it only runs
  # directly inside the CI-only shell nix-run.sh entered (CI_NIX_SHELL=ci); inside any other
  # Nix shell (a repository shell, or CI shell plus repository shell) it enters the CI shell.
  if [[ -n "${IN_NIX_SHELL:-}" && ("${ci_only}" == "false" || "${CI_NIX_SHELL:-}" == "ci") ]]; then
    if [[ "${dry_run}" == "true" ]]; then
      echo "direct: already in a Nix shell"
      exit 0
    fi
    echo "Already in a Nix shell environment (IN_NIX_SHELL=${IN_NIX_SHELL}). Executing command directly..." >&2
    exec "$@"
  fi

  local ci_flake="path:${GITHUB_DIR}/ci"
  local repo=""
  if [[ "${ci_only}" == "false" ]]; then
    repo="$(repo_flake)"
  fi

  # Outer shell: CI product toolchain. Inner shell (optional): repository toolchain.
  local -a shells=("${NIX_BIN}" develop "${ci_flake}" "${NIX_FLAGS[@]}" --command)
  # Marks which shells are active so a nested nix-run.sh can tell the CI-only shell apart.
  local marker="ci"
  if [[ -n "${repo}" ]]; then
    shells+=("${NIX_BIN}" develop "${repo}" "${NIX_FLAGS[@]}" --command)
    marker="ci+repo"
  fi

  if [[ "${dry_run}" == "true" ]]; then
    echo "ci-shell: ${ci_flake}"
    echo "repo-shell: ${repo:-none}"
    echo "marker: CI_NIX_SHELL=${marker}"
    printf 'command:'
    printf ' %q' "${shells[@]}" "$@"
    printf '\n'
    exit 0
  fi

  [[ -f "${GITHUB_DIR}/ci/flake.nix" ]] || {
    echo "Error: CI product shell not found: ${GITHUB_DIR}/ci/flake.nix" >&2
    exit 1
  }

  setup_ssl
  # sudo -E and nix develop keep the environment, so the marker reaches the command.
  export CI_NIX_SHELL="${marker}"

  # Securely create an atomic, non-guessable temp file path using mktemp
  # to completely eliminate symlink races and stale collisions.
  SCRIPT_FILE=$(mktemp /tmp/nix-script.XXXXXX.sh)

  trap 'if [[ -n "${SCRIPT_FILE:-}" ]]; then rm -f "${SCRIPT_FILE}"; SCRIPT_FILE=""; fi' EXIT

  # Securely write static command execution shell logic with absolute "$@"-aware argument quoting.
  # This completely eliminates shell parsing and command injection vulnerabilities.
  cat <<'EOF' >"${SCRIPT_FILE}"
#!/usr/bin/env bash
set -euo pipefail
git config --global --add safe.directory "$1"
shift
exec "$@"
EOF

  # Keep permissions restricted and strictly chown to suse to prevent world-readable leaks.
  chown suse:suse "${SCRIPT_FILE}" 2>/dev/null || true
  chmod 700 "${SCRIPT_FILE}" 2>/dev/null || true

  # Ensure the suse user can read/write the current directory
  chown -R suse:suse . || true

  # Ensure parent directories are traversable by the suse user
  local p="$PWD"
  while [[ "${p}" != "/" && -n "${p}" ]]; do
    chmod a+rx "${p}" 2>/dev/null || true
    p="$(dirname "${p}")"
  done

  # Realize the shells first, retrying only transient download errors (upstream Nix network
  # glitches, 503 outages, rate limits). Then run the command exactly once: retrying it would
  # repeat real failures, such as failing tests, and duplicate their side effects.
  echo "Preparing the nix develop shells..." >&2
  if ! retry_remote sudo -E -u suse "${shells[@]}" true; then
    echo "Error: could not enter the nix develop shells." >&2
    exit 1
  fi
  sudo -E -u suse "${shells[@]}" bash -e "${SCRIPT_FILE}" "$PWD" "$@"
}

main "$@"
