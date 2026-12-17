# Rancher Terraform Provider File: Testing Guide & Test Relay Harness

This document provides a comprehensive guide to the testing framework, test harness, and multi-tier AWS Test Relay infrastructure in this repository. It is designed to be highly detailed so that developers and AI agents can understand, execute, and extend the testing capabilities of this provider.

---

## 1. Testing Framework Overview

This project uses **Go (1.26+)** and **Terratest**. Tests are classified by size, following the Google SET small/medium/large taxonomy. The size decides where a test may run and what it may touch:

| Tier   | Build tag           | Where it lives                                                                                                             | What it may touch                                                                                          | Run with                               |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Small  | none                | `internal/**/*_test.go`                                                                                                    | Only the test process: in-memory fakes, no filesystem, network, subprocesses, or working-directory changes | `make test`                            |
| Medium | `//go:build medium` | OS clients in `internal/**` (real filesystem in `t.TempDir()`), and all of `test/**` (terratest driving the terraform CLI) | Anything on the local machine                                                                              | `make testmedium` (`make testacc`)     |
| Large  | `//go:build large`  | `test/**` e2e workflows                                                                                                    | Real infrastructure (AWS relay); skips unless `LARGE_TESTS=1` and AWS credentials are set                  | `make testlarge` (`make testaccrelay`) |

The [`test-size` rulecheck rule](../tools/rulecheck/README.md) enforces the taxonomy: untagged tests may not import `os/exec`, `net`, `net/http` or terratest, or call filesystem functions such as `os.WriteFile` and `t.TempDir()`. Every test under `test/` must also declare a tier tag. Medium tests count toward the `no-untested-code` coverage rule, which runs `go test -tags=medium`.

The [product map](../product-map/MATRIX.md) records which lifecycle permutations (create, targeted apply, taint, drift, import, targeted and full destroy, and each attribute's update or replace) and which user workflows the tests cover. When a test exercises one, it says so with a `// product-map: <subject> <permutation>...` comment above the step. `make productmap-check` fails when a permutation or workflow has no such test. See [.gemini/tools/productmap/README.md](../.gemini/tools/productmap/README.md).

User use cases are Gherkin features in [`features/users/`](../features/users). Each `Feature` is a product feature, each `Rule` tagged `@usecase:<id>` is a use case, and each `Scenario` is a given/when/then example of it. [`TestUserFeatures`](bdd/users/users_test.go) runs them as medium tests with [godog](https://github.com/cucumber/godog), using the step library in [`test/bdd/steps`](bdd/steps). Set `BDD_TAGS` to filter scenarios (for example `BDD_TAGS=@usecase:config-file`) and `BDD_CONCURRENCY` to change the number of parallel scenarios (default 4). Scenarios tagged `@known-issue` describe a confirmed defect and are skipped unless `LIFECYCLE_KNOWN_DEFECTS=1`. To add a scenario, write it under the matching rule using existing steps; add a step to `test/bdd/steps/steps.go` only when no existing step says what you need.

---

## 2. Local Testing & Dev Overrides

To test code changes immediately without compiling, packaging, and publishing the provider to a registry, we use **Terraform Developer Overrides**.

### The `.terraformrc` Configuration

In the `test/` directory, there is a local `.terraformrc` configuration file:

```hcl
provider_installation {
  dev_overrides {
    "rancher/file" = "../../../bin"
  }
  direct {
    exclude = []
  }
}
```

This instructs the local Terraform CLI to bypass registry resolution for `"rancher/file"` and instead load the precompiled provider binary directly from the `./bin` folder at the root of the repository.

### Execution Workflow

All tests are run via the `GNUmakefile` at the project root:

1. **Small tests** (fast, in-process; run them constantly):

   ```bash
   make test
   ```

2. **Medium tests** (small tests again with `-tags=medium`, plus the terratest suite in `test/`; run them before pushing):

   ```bash
   make testmedium   # alias: make testacc
   ```

3. **Large tests** (e2e on real AWS infrastructure; CI runs them on release PRs only):

   ```bash
   make testlarge    # alias: make testaccrelay
   ```

The medium and large targets first run the `build` step to compile the latest code into `./bin/terraform-provider-file`, then run `gotestsum` inside the `test/` directory. Use `make et t=TestName` to run a single medium test.

---

## 3. Dynamic Test Isolation (`util.Setup` & `util.TearDown`)

To allow tests to run concurrently (`t.Parallel()`) without colliding on state or file paths, the test harness enforces dynamic directory isolation.

### Lifecycle of a Test Case

When a test starts:

1. **Generate Unique ID:** The test calls `util.GetId()`, which retrieves or generates an execution identifier combining custom prefixes and a random suffix (e.g., `val-Hk9rtT-CxCG7R`).
2. **Initialize Workspace:** `util.Setup(t, id, "test/data")` is called. This programmatically creates an isolated directory `test/data/<id>` on the host.
3. **Define Options:** The test defines `terraform.Options` with:
   - `TF_DATA_DIR` pointing to the isolated test directory.
   - `TF_CLI_CONFIG_FILE` pointing to the local `./test/.terraformrc` to enable developer overrides.
   - The backend state path mapped to `test/data/<id>/tfstate`.
4. **Tear Down:** Upon test completion (success or failure), a deferred `util.TearDown(t, testDir, terraformOptions)` is executed. This:
   - Runs `terraform destroy` to clean up any created provider resources.
   - Removes `.terraform.lock.hcl`.
   - Recursively deletes the dynamic `test/data/<id>` workspace.

### Lifecycle Tests (`test/lifecycle`)

The `test/lifecycle` package is a harness for walking a resource through every permutation a user runs: targeted apply, full apply, an idempotent re-plan, `-replace`, in-place changes, changes that force replacement, drift (contents, permissions, deletion), targeted destroy, import (the CLI and `import {}` blocks), and full destroy. It asserts both the planned action (`create`, `update`, `replace`, `no-op`) and what actually lands on disk.

- `lifecycle.New(t)` creates an isolated workspace under `test/data/<id>` with its own state, data directory, and a generated `.terraformrc` that points `dev_overrides` at the absolute `<repo>/bin` path. Cleanup destroys and removes it.
- `w.Config(hcl)` writes `main.tf`. The `terraform` block and `local.dir` (the directory the test manages files in) are added for you.
- `w.Steps(...)` runs named steps as subtests in order and stops at the first failure, because each step depends on the state the previous one left.
- A step with `KnownDefect` set documents a product defect. It is skipped with the description in the report unless `LIFECYCLE_KNOWN_DEFECTS=1`, and it does not block later steps. When such a step passes it logs `KNOWN DEFECT DID NOT REPRODUCE`; remove the field once the defect is fixed.

Each resource has one suite: `test/lifecycle/file_local`, `test/lifecycle/directory`, and `test/lifecycle/snapshot`. Run them with `make et t=TestLifecycle`, or with `LIFECYCLE_KNOWN_DEFECTS=1 make et t=TestLifecycle` to also exercise the known defects.

---

## 4. The AWS Test Relay Harness (`test/test_relay`)

Local tests run on a developer's workstation (often macOS) with whatever terraform is installed there. Users run the provider on Linux terraform runners, often with an older terraform. The **AWS Test Relay** is the large tier: before each release, it deploys a fresh SLES 15 server in AWS and runs the whole medium suite there natively, with the oldest supported terraform and a provider compiled on that server. It then destroys everything.

```text
┌──────────────────────────────────────┐      Deploy VPC, subnets, EC2 (SLES 15)     ┌──────────────────────────────────────┐
│ Workstation or release CI            ├────────────────────────────────────────────>│ AWS EC2 (SLES 15)                    │
│ (TestRelay, //go:build large)        │                                             │                                      │
│                                      │      Upload bundle.tar.gz (file provisioner)│ 1. Installs Terraform 1.5.7 and Go   │
│ 1. Tars main.go, go.*, internal/,    ├────────────────────────────────────────────>│ 2. Compiles the provider natively    │
│    test/ and examples/               │                                             │ 3. go test -tags=medium ./internal/..│
│ 2. Generates a throwaway SSH key     │      remote-exec output streams back        │ 4. go test -tags=medium ./... (test/)│
│ 3. terraform apply (fails if a test  │<────────────────────────────────────────────┤                                      │
│    fails on the server)              │                                             │                                      │
│ 4. Checks server_info.json           │                                             │                                      │
│ 5. terraform destroy (always)        │                                             │                                      │
└──────────────────────────────────────┘                                             └──────────────────────────────────────┘
```

### Core Architecture & Components

- **The relay configuration (`test/test_relay/*.tf`):**
  - Sets up dualstack networking and a security group with `rancher/access/aws`. SSH is allowed only from the runner's public IP.
  - Deploys a SLES 15 EC2 instance with `rancher/server/aws`.
  - Writes `server_info.json` (the server's IP and user) with the provider's own `file_local`. The provider is installed through `dev_overrides` from the locally built `bin/`.
  - Uploads the source bundle with one `file` provisioner, then a `remote-exec` provisioner installs Terraform (`terraform_version`, default `1.5.7`) and Go (`go_version`), compiles the provider and runs the medium suite. The script runs under `set -e`, so a failing test fails the apply.
- **The Go controller (`test/e2e/relay/relay_test.go`, `//go:build large`):**
  - Skips unless `LARGE_TESTS=1` (set only by `make testlarge`) **and** AWS credentials are present. Credentials alone are not consent to deploy, because developers often have an AWS profile in their environment.
  - Works in `t.TempDir()`: it copies the relay's `.tf` files there and writes the bundle, the generated key, the CLI configuration and the relay's state there. Nothing is written to, or uploaded from, the checkout's `test/data` or `.terraform` directories.
  - Logs the identifier tagged on every AWS resource (`Id=<identifier>`) and its region before deploying, so orphaned resources can be found if a run is killed.
  - Registers `terraform destroy` with `t.Cleanup` before applying, and fails the test if the destroy fails. When the destroy fails it also runs `test/cleanup.sh <identifier>`.

**Running it and cleaning up.** Always run the large tier through [`test/run_tests.sh`](run_tests.sh) (which `make testlarge` calls), not with `go test` or `terraform` directly. The wrapper:

- picks the run's `IDENTIFIER` prefix (default `tfci-<random>`) and region, and prints them before anything is deployed;
- builds the provider and checks that the large tests compile;
- runs the tests with `LARGE_TESTS=1`;
- runs [`test/cleanup.sh`](cleanup.sh) with that prefix on every exit, including failures, `go test` timeouts (which skip `t.Cleanup`) and interrupts.

Its options are `-t TEST` (one test), `-c ID` (cleanup only), `-d` (dirty: keep the resources and print the cleanup command), `-w SECONDS` (wait before cleaning up after a failure) and `-b` (skip the build).

`test/cleanup.sh` deletes everything tagged with an identifier or identifier prefix, using `leftovers`, `aws` and `jq` from the nix dev shell. For example, `bash test/run_tests.sh -c tfci-1a2b3c4d` runs it alone. Release CI also runs it with the run's `IDENTIFIER` in a separate `release-test-cleanup` job that runs even when the tests fail or time out, for jobs that are cancelled before the wrapper can clean up. The RC release waits for that job, so resources left behind block the release until they are cleaned up and the job is rerun. Never kill a large run with `SIGKILL` without noting its identifier.

---

## 5. Extending the Large Tier

- **New behaviour to check on Linux:** write a medium test. The relay runs every medium test on the server, so the test is part of the large tier automatically.
- **A new user workflow on real infrastructure:** add it to the relay configuration and assert on it in `TestRelay`. Then declare it in `product-map/map.json` with `"tier": "large"` and annotate the test with `// product-map: workflow.<id>`.
- **A different OS or terraform version:** set `terraform_version` or `go_version` on the relay, or change `local.image` in `test/test_relay/main.tf`. The provisioner supports `zypper` and `apt-get`.

Rules for any large test:

1. Declare `//go:build large` as the first line, and keep the package three directories below the repository root (`test/<group>/<name>`), because `make testlarge` sets `REPO_ROOT=../../../.`.
2. Skip unless `LARGE_TESTS=1` and AWS credentials are present.
3. Log the resource identifier before the first `terraform` command.
4. Register the destroy with `t.Cleanup` before applying, and fail on a destroy error.
5. Keep state and generated secrets in `t.TempDir()`, never in the repository.
6. Fit in the time limits: `make testlarge` stops at 50 minutes and the release job at 60, which leaves time for the destroy.

Run it with `make testlarge` (alias `make testaccrelay`) or `make test-large` (the CI contract target, which calls `testlarge` with `IDENTIFIER` set to the CI run id whenever `CI_RUN_ID` is set, and to your `IDENTIFIER` otherwise). CI runs it only on release-please PRs (`.github/workflows/release-pr-ci.yml`), with credentials from an OIDC role in `us-west-2`.

---

## 6. The Orchestrator Engine (`test/test_relay/orchestrator`)

At the core of the multi-step remote deployments is the **Orchestrator Engine** located in `test/test_relay/orchestrator/`.

The Orchestrator is a reusable Terraform module that utilizes the provider's own `file_local`, `file_local_directory`, and `file_local_snapshot` resources to orchestrate other nested Terraform deployments.

### Key Orchestration Mechanics

- **State Persistence Across Boundaries:**
  - It uses `file_local_snapshot` to capture a base64 encoded snapshot of the nested Terraform state file (`tfstate`) and outputs (`outputs.json`).
  - If the local workspace undergoes modification or moves across physical machines, the state is safely reconstructed on the next apply from the base64 snapshot string stored inside the parent Terraform state.
- **Create and Destroy Lifecycle Scripts:**
  - It programmatically renders `create.sh` and `destroy.sh` scripts using Terraform templates.
  - The `destroy` script is invoked via a `terraform_data` destroy-time provisioner:

    ```hcl
    provisioner "local-exec" {
      when    = destroy
      command = "${self.triggers_replace.dp}/destroy.sh"
    }
    ```

  - This guarantees that nested resources are cleanly deleted in the reverse order before the parent orchestrator wraps up.
