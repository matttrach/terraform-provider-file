SHELL := /bin/bash

default: fmt lint build install generate test testacc

fmt: fmt-go fmt-prettier

fmt-go:
	@if [ -f go.mod ]; then gofmt -s -w -e .; else echo "Skipping fmt-go: no go.mod found"; fi

fmt-prettier:
	npx --no-install --prefix .gemini prettier --write .

lint: lint-go lint-scripts lint-format lint-commit

lint-go:
	@if [ -f go.mod ]; then golangci-lint run; else echo "Skipping lint-go: no go.mod found"; fi

lint-scripts:
	npx eslint .github/workflows/scripts/ .gemini/orchestrator/ .gemini/skills/ tools/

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

testlarge: build
	cd test && REPO_ROOT="../../../." gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -tags=large -timeout=1800s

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
	node --test "tools/**/*.test.js" ".github/workflows/scripts/tests/**/*.test.js" ".gemini/orchestrator/lib/**/*.test.js" ".gemini/skills/**/tests/**/*.test.js"

test-all: test test-scripts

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
	node tools/productmap/cli.js surface
	node tools/productmap/cli.js matrix

# Fails if the committed surface or matrix is stale, or the map has findings (tools/productmap/README.md).
productmap-check: build
	node tools/productmap/cli.js surface --check
	node tools/productmap/cli.js check

.PHONY: fmt lint lint-go lint-scripts lint-format lint-commit build buildrace compile testcompile install generate test testmedium testlarge testacc testaccrelay testracc et rt debug unit medium large acc test-scripts test-all rulecheck rulecheck-baseline rulecheck-selftest productmap productmap-check
