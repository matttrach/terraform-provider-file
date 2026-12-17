SHELL := /bin/bash

default: fmt lint build install generate test testacc

# =============================================================================
# CI contract v1
#
# The portable CI product in .github/ talks to this repository ONLY through the
# targets in this section. The full specification lives in .github/ci/CONTRACT.md.
#
#   ci-config    Print repository CI values as KEY=VALUE lines (no toolchain needed)
#   lint         Static analysis; never mutates the tree
#   build        Compile product and test code without running tests
#   test-small   Fast, hermetic tests (unit tests)
#   test-medium  Single-machine, local-only tests (no cloud credentials)
#   test-large   Full end-to-end tests (may use cloud credentials and secrets)
#   test-large-cleanup  Remove cloud resources a large run left behind
#   deps-check   Verify dependency pins are current (may use the network)
#
# Every target exits non-zero on failure and zero on success.
# =============================================================================

# ci-config must stay evaluable with only GNU make and bash: it runs on a plain
# runner before the toolchain is available. Keep values single-line.
ci-config:
	@printf '%s\n' \
		'CI_CONTRACT_VERSION=1' \
		'CI_PRODUCT_PATHS=internal/' \
		'CI_RELEASE_MAINTAINERS=matttrach' \
		'CI_AWS_ROLE_ARN=arn:aws:iam::270074865685:role/terraform-module-ci-test' \
		'CI_AWS_REGION=us-west-2' \
		'CI_AWS_ROLE_DURATION_SECONDS=28800' \
		'CI_FORWARD_SECRETS=ZONE'

lint: lint-go lint-tests lint-terraform lint-shellcheck lint-scripts lint-format lint-python

build: build-go testcompile

# Small tests are hermetic. Their prerequisites may first fetch pinned
# dependencies (Go modules from go.sum, npm ci from lockfiles, the Gemini SDK at
# a fixed commit); the tests themselves never use the network.
test-small: test test-scripts test-features-gemini test-dev

test-medium: testmedium

# The large suite identifies its cloud resources by IDENTIFIER. In CI, CI_RUN_ID wins over any
# IDENTIFIER in the environment (a forwarded secret, for example), so test-large and the separate
# test-large-cleanup job always agree on the run's id.
test-large: export IDENTIFIER := $(or $(CI_RUN_ID),$(IDENTIFIER))
test-large: testlarge

# test/run_tests.sh cleans up on any exit it sees; CI also runs this after every large run, so a
# cancelled or timed-out run is cleaned up too. Ids start with IDENTIFIER, and test/cleanup.sh
# accepts that prefix. It fails when resources remain after its retries.
test-large-cleanup: export IDENTIFIER := $(or $(CI_RUN_ID),$(IDENTIFIER))
test-large-cleanup:
	@if [ -z "$$IDENTIFIER" ]; then echo "test-large-cleanup: set IDENTIFIER (or CI_RUN_ID) to the run to clean up" >&2; exit 1; fi
	bash ./test/cleanup.sh "$$IDENTIFIER"

# Module pins only matter when examples change; CI_BASE_REF (e.g. origin/main) limits the check.
deps-check:
	@if [ -n "$${CI_BASE_REF:-}" ] && ! git diff --name-only "$$CI_BASE_REF" HEAD -- examples/ | grep -q .; then \
		echo "deps-check: no changes under examples/ since $$CI_BASE_REF; skipping module version check."; \
	else \
		bash tools/update-modules.sh --validate; \
	fi

# =============================================================================
# Repository targets
# =============================================================================

fmt: fmt-go fmt-prettier

fmt-go:
	@if [ -f go.mod ]; then gofmt -s -w -e .; else echo "Skipping fmt-go: no go.mod found"; fi

fmt-prettier: node-deps
	npx --no-install --prefix .gemini prettier --write .

# Installs Node dependencies once from the lockfiles; later runs are no-ops.
# Lockfile-only (npm ci) so lint and test targets never rewrite package-lock.json.
node-deps:
	@if [ -f package.json ] && [ ! -d node_modules ]; then \
		npm ci --no-audit --no-fund; \
	fi
	@if [ -f .gemini/package.json ] && [ ! -d .gemini/node_modules/@cucumber/cucumber ]; then \
		npm --prefix .gemini ci --no-audit --no-fund; \
	fi

# Agent tests also need the Gemini CLI SDK.
agent-deps: node-deps
	@if [ ! -d node_modules/@google/gemini-cli-sdk ]; then npm run setup; fi

lint-go:
	@if [ -f go.mod ]; then golangci-lint run --timeout=5m; else echo "Skipping lint-go: no go.mod found"; fi

lint-tests:
	@if [ -f test/go.mod ]; then \
		cd test && golangci-lint run --timeout=5m && \
		unformatted="$$(gofmt -l -s .)" && \
		if [ -n "$$unformatted" ]; then echo "Go test files need formatting:"; echo "$$unformatted"; exit 1; fi; \
	else echo "Skipping lint-tests: no test/go.mod found"; fi

lint-terraform:
	terraform fmt -check -recursive
	tflint --recursive

# Shell scripts are *.sh/*.bash files plus files with a bash/sh shebang that git does not ignore.
lint-shellcheck:
	@files="$$( { git ls-files --cached --others --exclude-standard -- '*.sh' '*.bash'; \
		git grep --untracked -lE '^#![[:space:]]*.*(/bash|/sh|[[:space:]]bash|[[:space:]]sh)([[:space:]]|$$)' -- ':!*.md' ':!*.js' ':!*.mjs'; \
		} | sort -u )"; \
	if [ -z "$$files" ]; then echo "No shell scripts found."; exit 0; fi; \
	printf '%s\n' "$$files" | tr '\n' '\0' | xargs -0 shellcheck -x

lint-scripts: node-deps
	npx eslint .gemini/tools/orchestrator/ .gemini/hooks/ .gemini/skills/ .gemini/tools/productmap/ .gemini/tools/exercise/ .gemini/tools/sync/ .gemini/features/ tools/

# Python tools under .gemini/tools (each is a uv project): ruff lint and format check, pyright.
REVIEW_DIR := .gemini/tools/review

lint-python:
	cd $(REVIEW_DIR) && uv run ruff check src tests && uv run ruff format --check src tests && uv run pyright

export COMMIT_MSG
export COMMIT_RANGE
export COMMIT_BASE
export COMMIT_FILES_FILE

lint-format: node-deps
	npx --no-install --prefix .gemini prettier --check .

# Not part of `lint`: CI validates commit messages separately (it checks out a merge commit).
lint-commit:
	node tools/validate-commit.js $(if $(AFFECTS_PRODUCT),--affects-product) $(if $(NO_AFFECTS_PRODUCT),--no-affects-product)

build-go:
	go build -o ./bin/ -v ./...

buildrace:
	go build -race -o ./bin/ -v ./...

testcompile:
	@if [ -d "./test" ] && [ -f "./test/go.mod" ]; then \
		(cd ./test && go test -run=^$$ -tags=medium ./... && go test -run=^$$ -tags=large ./...); \
	fi

compile: build testcompile

generate:
	cd tools; go generate ./...

dt: # run specific unit test
	gotestsum --format standard-verbose -- $(t)

# Test tiers (Google SET sizes, see test/README.md):
#   small  - untagged *_test.go: in-process only, no filesystem/network/subprocess. `make test`
#   medium - `//go:build medium`: local only, may touch the filesystem and run terraform. `make testmedium`
#   large  - `//go:build large`: e2e on real infrastructure (AWS relay), release PRs only. `make testlarge`
test:
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./test/summarize.sh" -- ./... -v -p=10 -timeout=300s -cover

# Each acceptance recipe runs in one shell with `&&` so gotestsum's exit code is the recipe's exit code.
# go test runs every package from its own directory, and the packages live at test/<group>/<case>/,
# so REPO_ROOT="../../../." is the repository root as seen from each test package.
testmedium: build-go
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./test/summarize.sh" -- ./... -v -p=10 -timeout=300s -cover -tags=medium
	cd ./test && REPO_ROOT="../../../." \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=900s -tags=medium

# test/run_tests.sh builds the provider, runs the large tier and always cleans up its AWS resources.
testlarge:
	bash ./test/run_tests.sh

testacc: testmedium

testaccrelay: testlarge

testracc: buildrace
	cd ./test && REPO_ROOT="../../../." \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s -tags=medium

et: build-go
	cd ./test && REPO_ROOT="../../../." \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=300s -tags=medium -run=$(t)

rt: buildrace
	cd ./test && REPO_ROOT="../../../." \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s -tags=medium -run=$(t)

unit: test

acc: testacc

medium: testmedium

large: testlarge

# Node tests owned by this repository (the CI product in .github/ tests itself, see ci-selftest).
test-scripts: agent-deps
	node --test "tools/**/*.test.js" ".gemini/tools/orchestrator/lib/**/*.test.js" ".gemini/hooks/**/*.test.js" ".gemini/skills/**/tests/**/*.test.js" ".gemini/tools/*/tests/*.test.js"

test-python:
	cd $(REVIEW_DIR) && uv run pytest -q

# Self-lint and small/medium self-tests of the portable CI product in .github/.
ci-selftest:
	bash .github/ci/run_tests.sh all

test-all: test test-scripts test-python test-dev ci-selftest

# Records whether the tracked agy models (Gemini 4 Neon) answer and prints their history
# (.gemini/tools/review/README.md#model-reliability). ARGS adds flags.
model-reliability:
	uv run --project $(REVIEW_DIR) model-reliability $(ARGS)

# Static rule checks (tools/rulecheck): fails on findings that are not in rulecheck.baseline.json
# and on baseline entries that no longer occur.
rulecheck: node-deps
	node tools/rulecheck/cli.js --report rulecheck-report.json

# Rewrites rulecheck.baseline.json from the current findings (review the diff before committing).
rulecheck-baseline: node-deps
	node tools/rulecheck/cli.js --update-baseline

# Self-test of the rules against their pass/fail fixtures, plus the framework unit tests.
rulecheck-selftest: node-deps
	node --test "tools/rulecheck/tests/**/*.test.js"

# Regenerates the product map's surface (from the built provider's schema) and coverage matrix.
productmap: build-go
	node .gemini/tools/productmap/cli.js surface
	node .gemini/tools/productmap/cli.js matrix

# Fails if the committed surface or matrix is stale, or the map has findings (.gemini/tools/productmap/README.md).
productmap-check: build-go
	node .gemini/tools/productmap/cli.js surface --check
	node .gemini/tools/productmap/cli.js check

# The .gemini agent platform's own use cases (.gemini/README.md#product-map-and-specs): its
# cucumber-js specs, coverage matrix and map check. They run from .gemini so the directory stays
# self-contained (architecture/adr/0009-self-contained-platform-directories.md).
test-features-gemini: node-deps
	cd .gemini && npm run --silent test:features

productmap-gemini: node-deps
	cd .gemini && npm run --silent productmap

productmap-gemini-check: node-deps
	cd .gemini && npm run --silent productmap:check

# The .dev environment's own use cases (.dev/README.md#specs-and-product-map): its ShellSpec specs,
# including the product map check. They run from .dev so the directory stays self-contained
# (architecture/adr/0009-self-contained-platform-directories.md). DEV_KNOWN_ISSUES=1 runs the
# known-issue examples, which fail until the issues are fixed. ShellSpec comes from .dev/flake.nix.
test-dev:
	cd .dev && shellspec

# Every repository verification check that is not part of the CI contract (local-rule-check.yml).
# Runs all of them even when one fails, so verification-summary.md covers all of them; the
# summary is informational and never fails the target. BASE=origin/main adds the baseline delta.
rule-checks: node-deps
	@status=0; \
	echo "==> Running static rule checks..."; \
	$(MAKE) --no-print-directory rulecheck || status=1; \
	echo "==> Checking the product map..."; \
	$(MAKE) --no-print-directory productmap-check || status=1; \
	echo "==> Checking the .gemini platform's product map..."; \
	$(MAKE) --no-print-directory productmap-gemini-check || status=1; \
	echo "==> Checking the Copilot audit statistics..."; \
	$(MAKE) --no-print-directory copilot-audit-check || status=1; \
	echo "==> Writing the verification summary to verification-summary.md..."; \
	node tools/verify-summary/cli.js $(if $(BASE),--base $(BASE)) > verification-summary.md \
		|| echo "Warning: the verification summary is incomplete or could not be produced (see the messages above)." >&2; \
	exit $$status

# Contextless review (tools/review/README.md): a fresh agent ($$REVIEW_AGENT_CMD, e.g. "gemini -p")
# follows the repository review prompt and audit/REVIEW_RUBRIC.md with no plan or author context.
# Gates on its verdict.
review:
	node tools/review/cli.js run --changes $(if $(BASE),--base $(BASE))

# Prints the contextless review prompt for the current change instead of running an agent.
review-prompt:
	node tools/review/cli.js prompt --changes $(if $(BASE),--base $(BASE))

# Periodic whole-repository audit with the same rubric.
review-codebase:
	node tools/review/cli.js run --codebase

# Records a PR's Copilot verdict tally in audit/copilot-stats.json (tools/copilot-audit/README.md): make copilot-audit PR=123
copilot-audit:
	node tools/copilot-audit/cli.js record --pr "$(PR)"

copilot-audit-report:
	node tools/copilot-audit/cli.js report

# Fails if audit/COPILOT_AUDIT.md is stale or escapes spiked without a recorded remediation project.
copilot-audit-check:
	node tools/copilot-audit/cli.js check

# Markdown summary of the verification results for reviewers (tools/verify-summary/README.md).
# Run `make rulecheck` first; BASE=origin/main adds the rule baseline delta.
verify-summary:
	node tools/verify-summary/cli.js $(if $(BASE),--base $(BASE))

# Bounded local review (.gemini/tools/review/README.md): reviewers on Vertex AI
# find defects, a verifier confirms them, and three blind raters apply the risk policy. Stops at
# 45 minutes. Exit 1 means an unresolved blocker. BASE=ref sets the branch base; ARGS adds flags.
local-review:
	uv run --project $(REVIEW_DIR) review $(if $(BASE),--branch $(BASE)) $(ARGS)

# The same, then a test writer (red) and a fixer (green) work the findings the policy allows.
local-review-fix:
	uv run --project $(REVIEW_DIR) review --fix $(if $(BASE),--branch $(BASE)) $(ARGS)

.PHONY: ci-config lint build test-small test-medium test-large test-large-cleanup deps-check \
	fmt fmt-go fmt-prettier node-deps agent-deps \
	lint-go lint-tests lint-terraform lint-shellcheck lint-scripts lint-format lint-commit lint-python \
	build-go buildrace compile testcompile install generate dt test testmedium testlarge \
	testacc testaccrelay testracc et rt debug unit acc medium large \
	test-scripts test-python ci-selftest test-all model-reliability \
	rulecheck rulecheck-baseline rulecheck-selftest productmap productmap-check \
	test-features-gemini productmap-gemini productmap-gemini-check test-dev rule-checks \
	review review-prompt review-codebase copilot-audit copilot-audit-report copilot-audit-check \
	verify-summary local-review local-review-fix
