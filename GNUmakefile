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
	npx eslint .github/workflows/scripts/ .gemini/hooks/ .gemini/orchestrator/ .gemini/skills/ tools/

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
		(cd ./test && go test -run=^$$ ./...); \
	fi

compile: build testcompile

generate:
	cd tools; go generate ./...

dt: # run specific unit test
	gotestsum --format standard-verbose -- $(t)

test:
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./test/summarize.sh" -- ./... -v -p=10 -timeout=300s -cover

testacc: build
	export REPO_ROOT="../../../."; \
	pushd ./test; \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=900s; \
	popd;

testaccrelay: build
	export REPO_ROOT="../../../."; \
	pushd ./test; \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -tags=relay -timeout=1800s; \
	popd;

testracc: buildrace
	export REPO_ROOT="../../../."; \
	pushd ./test; \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s; \
	popd;

et: build
	export REPO_ROOT="../../../."; \
	pushd ./test; \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=1 -timeout=300s -run=$(t); \
	popd;

rt: buildrace
	export REPO_ROOT="../../../."; \
	pushd ./test; \
	gotestsum --format standard-verbose --jsonfile report.json --post-run-command "./summarize.sh" -- ./... -v -p=100 -timeout=3000s -run=$(t); \
	popd;

unit: test

acc: testacc

test-scripts:
	node --test "tools/**/*.test.js" ".github/workflows/scripts/tests/**/*.test.js" ".gemini/orchestrator/lib/**/*.test.js" ".gemini/hooks/**/*.test.js" ".gemini/skills/**/tests/**/*.test.js"

test-all: test test-scripts

.PHONY: fmt lint lint-go lint-scripts lint-format lint-commit build buildrace compile testcompile install generate test testacc testaccrelay debug unit acc test-scripts test-all
