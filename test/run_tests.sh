#!/usr/bin/env bash
#
# run_tests.sh - runs the large tier (real AWS infrastructure) and always cleans up after it.
#
# Every AWS resource the large tests create is tagged Id=<IDENTIFIER>-<random>. This script picks
# the IDENTIFIER, prints it before anything is deployed, and runs test/cleanup.sh with it on any
# exit: success, failure, a go test timeout (which skips t.Cleanup) or an interrupt. Use it, or
# `make testlarge` (which calls it), rather than running terraform or go test against AWS directly.
set -uo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
TEST_DIR="$REPO_ROOT/test"

specific_test=""
cleanup_id=""
wait_time=""
dirty_mode=false
skip_build="${SKIP_BUILD:-false}"
case "$skip_build" in [Tt][Rr][Uu][Ee] | 1 | [Yy][Ee][Ss]) skip_build=true ;; *) skip_build=false ;; esac
timeout="${TEST_TIMEOUT:-3000s}"
cleanup_has_run=false
cleanup_failed=false
tests_started=false
test_exit_code=0

show_help() {
  cat <<EOF
Usage: $0 [OPTIONS]

Runs the large test tier (go test -tags=large in test/) against real AWS infrastructure, then
removes everything tagged with the run's identifier, however the run ends.

Options:
  -t TEST     Run only tests matching TEST (go test -run)
  -c ID       Cleanup-only mode: remove resources tagged with ID (or an ID prefix), run no tests;
              exits 1 if any remain
  -d          Dirty mode: skip the cleanup, for investigation (prints the cleanup command)
  -w SECONDS  On failure, wait SECONDS before cleaning up, for investigation
  -b          Skip 'make build' (also SKIP_BUILD=true)
  -h          Show this help

Environment:
  IDENTIFIER    Id prefix for this run (default: tfci-<random>). Each test appends a random suffix.
  AWS_REGION    Region to deploy to and clean up in (default: AWS_DEFAULT_REGION, then us-west-2).
  TEST_TIMEOUT  go test -timeout (default: 3000s).
  AWS credentials (AWS_PROFILE or AWS_ACCESS_KEY_ID and friends) are required.
EOF
}

run_cleanup() {
  if [ "$cleanup_has_run" = true ]; then
    return 0
  fi
  cleanup_has_run=true
  if [ "$tests_started" != true ] && [ -z "$cleanup_id" ]; then
    return 0
  fi
  echo ""
  echo "=== Cleanup (Id prefix: $IDENTIFIER, region: $AWS_REGION) ==="
  if [ "$dirty_mode" = true ]; then
    echo "Dirty mode: skipping cleanup. Remove the resources later with:"
    echo "  AWS_REGION=$AWS_REGION bash test/cleanup.sh $IDENTIFIER"
    return 0
  fi
  if [ -n "$wait_time" ] && [ "$test_exit_code" -ne 0 ]; then
    echo "Tests failed. Waiting $wait_time seconds before cleanup for investigation..."
    sleep "$wait_time"
  fi
  if ! bash "$TEST_DIR/cleanup.sh" "$IDENTIFIER"; then
    cleanup_failed=true
    echo "WARNING: cleanup failed. Remove the resources with: AWS_REGION=$AWS_REGION bash test/cleanup.sh $IDENTIFIER"
  fi
}

on_signal() {
  echo ""
  echo "Interrupted: cleaning up before exiting..."
  test_exit_code=130
  run_cleanup
  exit 130
}

while getopts ":t:c:w:dbh" opt; do
  case $opt in
    t) specific_test="$OPTARG" ;;
    c) cleanup_id="$OPTARG" ;;
    w) wait_time="$OPTARG" ;;
    d) dirty_mode=true ;;
    b) skip_build=true ;;
    h)
      show_help
      exit 0
      ;;
    :)
      echo "Error: Option -$OPTARG requires an argument." >&2
      exit 1
      ;;
    \?)
      echo "Error: Invalid option: -$OPTARG" >&2
      show_help >&2
      exit 1
      ;;
  esac
done

if [ -n "$wait_time" ] && ! [[ "$wait_time" =~ ^[0-9]+$ ]]; then
  echo "Error: -w must be a non-negative integer, got: $wait_time" >&2
  exit 1
fi
if [ -n "$cleanup_id" ] && [ -n "$specific_test" ]; then
  echo "Error: -c and -t cannot be used together." >&2
  exit 1
fi

AWS_REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-west-2}}"
export AWS_REGION
if [ -n "$cleanup_id" ]; then
  IDENTIFIER="$cleanup_id"
fi
if [ -z "${IDENTIFIER:-}" ]; then
  IDENTIFIER="tfci-$(printf "%04x%04x" "$RANDOM" "$RANDOM")"
fi
export IDENTIFIER

trap run_cleanup EXIT
trap on_signal INT TERM

echo "=== Large Test Configuration ==="
echo "Id prefix:  $IDENTIFIER"
echo "Region:     $AWS_REGION"
echo "Cleanup:    $([ "$dirty_mode" = true ] && echo "disabled (dirty mode)" || echo "enabled")"
[ -n "$specific_test" ] && echo "Test:       $specific_test"
[ -n "$wait_time" ] && echo "Wait:       $wait_time seconds before cleanup on failure"
echo "If this script is killed with SIGKILL, run: AWS_REGION=$AWS_REGION bash test/cleanup.sh $IDENTIFIER"
echo "================================"
echo ""

if [ -n "$cleanup_id" ]; then
  echo "Cleanup-only mode."
  run_cleanup
  if [ "$cleanup_failed" = true ]; then
    exit 1
  fi
  exit 0
fi

if [ -z "${AWS_PROFILE:-}" ] && [ -z "${AWS_ACCESS_KEY_ID:-}" ]; then
  echo "Error: AWS credentials are required (set AWS_PROFILE or AWS_ACCESS_KEY_ID)." >&2
  exit 1
fi
for tool in go gotestsum terraform leftovers aws jq; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Error: '$tool' is required (it is in the nix dev shell)." >&2
    exit 1
  fi
done

echo "=== Pre-Test Validation ==="
if [ "$skip_build" = true ]; then
  if [ ! -x "$REPO_ROOT/bin/terraform-provider-file" ]; then
    echo "Error: -b was given but $REPO_ROOT/bin/terraform-provider-file is missing." >&2
    exit 1
  fi
  echo "Skipping 'make build'."
elif ! make -C "$REPO_ROOT" build; then
  echo "Error: make build failed." >&2
  exit 1
fi
echo "Checking that the large tests compile..."
if ! (cd "$TEST_DIR" && go test -tags=large -count=1 -run='^$' ./... >/dev/null); then
  echo "Error: the large tests do not compile." >&2
  exit 1
fi
# Catches configuration errors before anything is deployed. Runs on a copy, without a backend,
# so it creates no infrastructure and leaves no lock file or .terraform in the checkout.
echo "Validating the relay configuration..."
validate_dir="$(mktemp -d)"
cp "$TEST_DIR"/test_relay/*.tf "$validate_dir"/
if ! (cd "$validate_dir" && export TF_DATA_DIR="$validate_dir/.terraform" && terraform init -backend=false -input=false -no-color >/dev/null && terraform validate -no-color); then
  echo "Error: the relay configuration is invalid (validated in $validate_dir)." >&2
  exit 1
fi
rm -rf "$validate_dir"
echo "==========================="
echo ""

run_args=()
if [ -n "$specific_test" ]; then
  run_args+=("-run=$specific_test")
fi

echo "=== Running the large tier ==="
tests_started=true
(
  cd "$TEST_DIR" || exit 1
  LARGE_TESTS=1 REPO_ROOT="../../../." NO_COLOR=1 gotestsum \
    --format standard-verbose \
    --jsonfile report.json \
    --post-run-command "./summarize.sh" \
    -- ./... -v -count=1 -p=1 -tags=large -timeout="$timeout" ${run_args[@]+"${run_args[@]}"}
)
test_exit_code=$?

run_cleanup
if [ "$test_exit_code" -ne 0 ]; then
  echo "Large tests FAILED (exit code $test_exit_code)."
  exit "$test_exit_code"
fi
# Passing tests that leave AWS resources behind are not a success.
if [ "$cleanup_failed" = true ]; then
  echo "Large tests PASSED, but cleanup FAILED: AWS resources may be left behind." >&2
  exit 1
fi
echo "Large tests PASSED."
