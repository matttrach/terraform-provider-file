#!/usr/bin/env bash
# Self-test runner for the portable CI product that lives in .github/.
#
# Usage: .github/ci/run_tests.sh [lint|small|medium|large|all]...
#
#   lint    actionlint, shellcheck, shfmt, eslint and check-catch over .github
#   small   fast, hermetic unit tests (no subprocesses, no filesystem writes)
#   medium  single-machine tests (temp dirs, git, make, bash; no network)
#   large   end-to-end tests against a real GitHub sandbox repository; skipped
#           unless CI_LARGE_SANDBOX_REPO is set and gh is authenticated
#   all     lint + small + medium (default)
#
# Exit codes: 0 success, 1 a suite failed, 2 usage error.
set -euo pipefail

GITHUB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$GITHUB_DIR/.." && pwd)"
TESTS_DIR="$GITHUB_DIR/workflows/scripts/tests"
# shellcheck source=SCRIPTDIR/../workflows/scripts/lib/retry.sh
source "$GITHUB_DIR/workflows/scripts/lib/retry.sh"
cd "$REPO_ROOT"

usage() {
  sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Shell scripts owned by the product: *.sh plus extensionless files with a shell shebang.
shell_files() {
  find "$GITHUB_DIR" -type f -not -path '*/node_modules/*' -print0 \
    | while IFS= read -r -d '' f; do
      case "$f" in
        *.sh) printf '%s\0' "$f" ;;
        *.*) ;;
        *) if head -n1 "$f" | grep -Eq '^#!.*\b(ba|z)?sh\b'; then printf '%s\0' "$f"; fi ;;
      esac
    done
}

run_lint() {
  echo "==> actionlint"
  actionlint -ignore 'unknown permission scope "copilot-requests"'
  echo "==> shellcheck"
  shell_files | xargs -0 shellcheck -x
  echo "==> shfmt"
  shell_files | xargs -0 shfmt -d -i 2 -ci -bn
  echo "==> eslint"
  eslint -c "$GITHUB_DIR/ci/eslint.config.mjs" "$GITHUB_DIR"
  echo "==> check-catch"
  node "$GITHUB_DIR/workflows/scripts/check-catch.js" "$GITHUB_DIR"
}

run_size() {
  local size="$1"
  local files=()
  if [ -d "$TESTS_DIR/$size" ]; then
    while IFS= read -r -d '' f; do files+=("$f"); done \
      < <(find "$TESTS_DIR/$size" -type f -name '*.test.js' -print0 | sort -z)
  fi
  if [ "${#files[@]}" -eq 0 ]; then
    echo "==> $size: no tests found"
    return 0
  fi
  echo "==> $size: ${#files[@]} test file(s)"
  NO_COLOR=1 node --test "${files[@]}"
}

run_large() {
  if [ -z "${CI_LARGE_SANDBOX_REPO:-}" ]; then
    echo "==> large: skipped (CI_LARGE_SANDBOX_REPO is not set)"
    return 0
  fi
  # gh auth status reaches the API: transient errors are retried, and when they persist the suite
  # fails instead of being skipped, so an outage never passes as "not authenticated".
  local auth_out auth_rc=0
  auth_out="$(retry_remote gh auth status 2>&1)" || auth_rc=$?
  if ((auth_rc != 0)); then
    if retry_is_transient "${auth_out}"; then
      printf '%s\n' "${auth_out}" >&2
      echo "==> large: gh auth status kept failing with a transient error" >&2
      return 1
    fi
    echo "==> large: skipped (gh is not authenticated)"
    return 0
  fi
  run_size large
}

if [ "$#" -eq 0 ]; then set -- all; fi

for suite in "$@"; do
  case "$suite" in
    lint) run_lint ;;
    small | medium) run_size "$suite" ;;
    large) run_large ;;
    all)
      run_lint
      run_size small
      run_size medium
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "unknown suite: $suite" >&2
      usage >&2
      exit 2
      ;;
  esac
done
