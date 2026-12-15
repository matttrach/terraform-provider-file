SHELL := /bin/bash

default: fmt lint build install generate test testacc

fmt: fmt-go fmt-prettier

fmt-go:
	@if [ -f go.mod ]; then gofmt -s -w -e .; else echo "Skipping fmt-go: no go.mod found"; fi

fmt-prettier:
	npx --no-install --prefix .gemini prettier --write .

lint: lint-go lint-scripts lint-format lint-commit lint-python

lint-go:
	@if [ -f go.mod ]; then golangci-lint run; else echo "Skipping lint-go: no go.mod found"; fi

lint-scripts:
	eslint .github/workflows/scripts/ .gemini/tools/orchestrator/ .gemini/hooks/ .gemini/skills/ .gemini/tools/productmap/ .gemini/tools/exercise/ .gemini/tools/sync/ .gemini/features/ tools/

# Python tools under .gemini/tools (each is a uv project): ruff lint and format check, pyright.
REVIEW_DIR := .gemini/tools/review

lint-python:
	cd $(REVIEW_DIR) && uv run ruff check src tests && uv run ruff format --check src tests && uv run pyright

export COMMIT_MSG
export COMMIT_RANGE
export COMMIT_BASE
export COMMIT_FILES_FILE

lint-format:
	npx --no-install --prefix .gemini prettier --check .

lint-commit:
	node tools/validate-commit.js $(if $(AFFECTS_PRODUCT),--affects-product) $(if $(NO_AFFECTS_PRODUCT),--no-affects-product)

build:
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

testmedium: build
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./test/summarize.sh" -- ./... -v -p=10 -timeout=300s -cover -tags=medium
	cd test && REPO_ROOT="../../../." gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=900s -tags=medium

testlarge:
	bash ./test/run_tests.sh

testacc: testmedium

testaccrelay: testlarge

testracc: buildrace
	cd test && REPO_ROOT="../../../." gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s -tags=medium

et: build
	cd test && REPO_ROOT="../../../." gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=300s -tags=medium -run=$(t)

rt: buildrace
	cd test && REPO_ROOT="../../../." gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s -tags=medium -run=$(t)

unit: test

medium: testmedium

large: testlarge

acc: testacc

test-scripts:
	node --test "tools/**/*.test.js" ".github/workflows/scripts/tests/**/*.test.js" ".gemini/tools/orchestrator/lib/**/*.test.js" ".gemini/hooks/**/*.test.js" ".gemini/skills/**/tests/**/*.test.js" ".gemini/tools/*/tests/*.test.js"

test-python:
	cd $(REVIEW_DIR) && uv run pytest -q

test-all: test test-scripts test-python test-dev

# Records whether the tracked agy models (Gemini 4 Neon) answer and prints their history
# (.gemini/tools/review/README.md#model-reliability). ARGS adds flags.
model-reliability:
	uv run --project $(REVIEW_DIR) model-reliability $(ARGS)

# Static rule checks (tools/rulecheck): fails on findings that are not in rulecheck.baseline.json
# and on baseline entries that no longer occur.
rulecheck:
	node tools/rulecheck/cli.js --report rulecheck-report.json

# Rewrites rulecheck.baseline.json from the current findings (review the diff before committing).
rulecheck-baseline:
	node tools/rulecheck/cli.js --update-baseline

# Self-test of the rules against their pass/fail fixtures, plus the framework unit tests.
rulecheck-selftest:
	node --test "tools/rulecheck/tests/**/*.test.js"

# Regenerates the product map's surface (from the built provider's schema) and coverage matrix.
productmap: build
	node .gemini/tools/productmap/cli.js surface
	node .gemini/tools/productmap/cli.js matrix

# Fails if the committed surface or matrix is stale, or the map has findings (.gemini/tools/productmap/README.md).
productmap-check: build
	node .gemini/tools/productmap/cli.js surface --check
	node .gemini/tools/productmap/cli.js check

# The .gemini agent platform's own use cases (.gemini/README.md#product-map-and-specs): its
# cucumber-js specs, coverage matrix and map check. They run from .gemini so the directory stays
# self-contained (architecture/adr/0009-self-contained-platform-directories.md).
test-features-gemini:
	cd .gemini && npm run --silent test:features

productmap-gemini:
	cd .gemini && npm run --silent productmap

productmap-gemini-check:
	cd .gemini && npm run --silent productmap:check

# The .dev environment's own use cases (.dev/README.md#specs-and-product-map): its ShellSpec specs,
# including the product map check. They run from .dev so the directory stays self-contained
# (architecture/adr/0009-self-contained-platform-directories.md). DEV_KNOWN_ISSUES=1 runs the
# known-issue examples, which fail until the issues are fixed.
test-dev:
	cd .dev && shellspec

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

.PHONY: fmt lint lint-go lint-scripts lint-format lint-commit lint-python build buildrace compile testcompile install generate test testmedium testlarge testacc testaccrelay testracc et rt debug unit medium large acc test-scripts test-python test-all rulecheck rulecheck-baseline rulecheck-selftest productmap productmap-check test-features-gemini productmap-gemini productmap-gemini-check test-dev review review-prompt review-codebase copilot-audit copilot-audit-report copilot-audit-check verify-summary local-review local-review-fix model-reliability
