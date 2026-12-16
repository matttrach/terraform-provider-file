#!/usr/bin/env bash
set -euo pipefail

run_compile_check() {
  echo "==> Running compile check on tests..."
  if [[ ! -d "test" ]]; then
    echo "No 'test' directory found, skipping compile check."
    return 0
  fi
  cd test
  if [[ -f "go.mod" ]]; then
    go test -c
  else
    echo "No go.mod found in 'test' directory, skipping compile check."
  fi
  cd ..
}

run_unit_tests() {
  echo "==> Running unit tests..."
  if [[ ! -f "GNUmakefile" ]]; then
    echo "No Makefile found."
    return 1
  fi
  if [[ ! -f "go.mod" ]]; then
    echo "No go.mod found in root directory, skipping unit tests."
    return 0
  fi
  # https://github.com/gotestyourself/gotestsum/releases
  go install gotest.tools/gotestsum@c4a0df2e75a225d979a444342dd3db752b53619f # v1.13.0
  make test
}

run_acc_tests() {
  echo "==> Running acceptance tests..."
  if [[ ! -f "GNUmakefile" ]]; then
    echo "No Makefile found"
    return 1
  fi
  make testacc
}

run_relay_acc_tests() {
  echo "==> Running AWS Test Relay acceptance tests..."
  if [[ ! -f "GNUmakefile" ]]; then
    echo "No Makefile found"
    return 1
  fi
  make testaccrelay
}

ensure_node_dependencies() {
  echo "==> Running project setup..."
  if [[ ! -d "node_modules" ]]; then
    npm ci --silent || npm install --silent
  fi
  if [[ ! -d "node_modules/@google/gemini-cli-sdk" ]]; then
    npm run setup
  fi
}

run_workflow_script_tests() {
  if [[ ! -d ".github/workflows/scripts/tests" ]]; then
    echo "No workflow script tests directory found."
    return 1
  fi
  ensure_node_dependencies
  echo "==> Running workflow script unit tests..."

  local test_files=()
  while IFS= read -r -d '' file; do
    test_files+=("$file")
  done < <(find ".github/workflows/scripts/tests" -type f \( -name "*.js" -o -name "*.ts" \) -print0 2>/dev/null)
  if [[ ${#test_files[@]} -gt 0 ]]; then
    NO_COLOR=1 node --test "${test_files[@]}"
  else
    echo "No test files found in .github/workflows/scripts/tests"
    exit 1
  fi
}

run_agent_script_tests() {
  ensure_node_dependencies
  echo "==> Running agent script unit tests..."

  local test_dirs=()
  if [[ -d ".gemini/tools/orchestrator" ]]; then
    test_dirs+=(".gemini/tools/orchestrator")
  fi
  if [[ -d "agent-scripts" ]]; then
    test_dirs+=("agent-scripts")
  fi
  if [[ -d ".gemini/hooks" ]]; then
    test_dirs+=(".gemini/hooks")
  fi
  if [[ -d ".gemini/skills" ]]; then
    test_dirs+=(".gemini/skills")
  fi
  if [[ -d ".gemini/tools/productmap" ]]; then
    test_dirs+=(".gemini/tools/productmap")
  fi
  if [[ -d ".gemini/tools/exercise" ]]; then
    test_dirs+=(".gemini/tools/exercise")
  fi
  if [[ -d ".gemini/tools/sync" ]]; then
    test_dirs+=(".gemini/tools/sync")
  fi

  if [[ ${#test_dirs[@]} -eq 0 ]]; then
    echo "No agent script or hook directories found"
    return 1
  fi

  local test_files=()
  while IFS= read -r -d '' file; do
    test_files+=("$file")
  done < <(find "${test_dirs[@]}" -type f \( -name "*.test.js" -o -name "*.test.ts" -o -name "*.test.mjs" \) -print0 2>/dev/null)

  if [[ ${#test_files[@]} -gt 0 ]]; then
    node --test "${test_files[@]}"
  else
    echo "No test files found in ${test_dirs[*]}"
    return 1
  fi
}

# The .gemini platform's cucumber-js specs. .gemini has its own package.json, so its dependencies
# are installed there (architecture/adr/0009-self-contained-platform-directories.md).
ensure_platform_dependencies() {
  if [[ ! -d ".gemini/node_modules/@cucumber/cucumber" ]]; then
    (cd .gemini && npm ci --silent)
  fi
}

run_platform_features() {
  if [[ ! -f ".gemini/cucumber.mjs" ]]; then
    echo "No .gemini cucumber specs found."
    return 0
  fi
  ensure_platform_dependencies
  echo "==> Running .gemini platform specs..."
  make test-features-gemini
}

# The .dev environment's ShellSpec specs and product map check. ShellSpec comes from the Nix shell
# (.dev/flake.nix), so nothing is installed here (architecture/adr/0009-self-contained-platform-directories.md).
run_dev_env_specs() {
  if [[ ! -f ".dev/.shellspec" ]]; then
    echo "No .dev specs found."
    return 0
  fi
  echo "==> Running .dev environment specs..."
  make test-dev
}

run_rule_checks() {
  ensure_node_dependencies
  # Run every check even when one fails, so the verification summary covers all of them.
  local status=0
  echo "==> Running static rule checks..."
  make rulecheck || status=1
  echo "==> Checking the product map..."
  make productmap-check || status=1
  echo "==> Checking the .gemini platform's product map..."
  make productmap-gemini-check || status=1
  echo "==> Checking the Copilot audit statistics..."
  make copilot-audit-check || status=1
  write_verification_summary
  return "${status}"
}

# Writes verification-summary.md for reviewers (CI appends it to the job summary). The summary is
# informational, so a failure to produce it does not fail the job.
write_verification_summary() {
  local args=()
  if [[ -n "${GITHUB_BASE_REF:-}" ]]; then
    args+=(--base "origin/${GITHUB_BASE_REF}")
  fi
  echo "==> Writing the verification summary to verification-summary.md..."
  if ! node tools/verify-summary/cli.js ${args[@]+"${args[@]}"} >verification-summary.md; then
    echo "Warning: the verification summary is incomplete or could not be produced (see the messages above)." >&2
  fi
}

run_all_tests() {
  run_compile_check
  run_unit_tests
  run_workflow_script_tests
  run_agent_script_tests
  run_platform_features
  run_dev_env_specs
}

show_help() {
  cat <<EOF
Usage: test.sh [mode]

Options:
  -h, --help    Show this help message and exit.

Modes:
  compile           Run compile check on tests
  unit              Run unit tests
  acc               Run acceptance tests
  acc-relay         Run AWS Test Relay acceptance tests
  workflow-scripts  Run workflow script unit tests
  agent-scripts     Run agent script unit tests, then the .gemini platform's cucumber-js specs
  dev-env           Run the .dev environment's ShellSpec specs and product map check
  rulecheck         Run static rule checks (tools/rulecheck) against the baseline, then both product map checks
  all               Run all compile, unit, and script tests

Default mode is 'unit'.
EOF
}

main() {
  local mode="${1:-unit}"

  if [[ "${mode}" == "-h" || "${mode}" == "--help" ]]; then
    show_help
    exit 0
  fi

  # Defensive check: if Go files exist but no go.mod is present anywhere, fail early to prevent silent skipped tests
  local go_files
  go_files=$(git ls-files "*.go" 2>/dev/null | head -n 1)
  local go_mods
  go_mods=$(find . -name "go.mod" -not -path "*/.terraform/*" | head -n 1)
  if [[ -n "${go_files}" && -z "${go_mods}" ]]; then
    echo "Error: Go source files were found, but no go.mod is present!" >&2
    exit 1
  fi

  case "${mode}" in
    compile)
      run_compile_check
      ;;
    unit)
      run_unit_tests
      ;;
    acc)
      run_acc_tests
      ;;
    acc-relay)
      run_relay_acc_tests
      ;;
    workflow-scripts)
      run_workflow_script_tests
      ;;
    agent-scripts)
      run_agent_script_tests
      run_platform_features
      ;;
    dev-env)
      run_dev_env_specs
      ;;
    rulecheck)
      run_rule_checks
      ;;
    all)
      run_all_tests
      ;;
    *)
      echo "Error: Unknown test mode: ${mode}" >&2
      show_help >&2
      exit 1
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "${@}"
fi
