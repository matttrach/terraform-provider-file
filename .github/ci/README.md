# Portable CI

This directory makes `.github/` a self-contained, portable product. It provides pull request
quality gates, commit policy, secret scanning, release automation and an auto-merge executor
for any repository that implements the [interface contract](CONTRACT.md): a handful of
`make` targets.

- [CONTRACT.md](CONTRACT.md): the interface between the product and a repository
- [PRODUCT_MAP.md](PRODUCT_MAP.md): features, workflows and test sizes
- [features/](features): BDD scenarios for every feature

## Install or upgrade

From a repository that already has the product:

    .github/ci/install.sh ../other-repo --check-only   # preview
    .github/ci/install.sh ../other-repo                # install or upgrade

The installer copies every file in [manifest.txt](manifest.txt), deletes files that the
previous version listed but this one does not, and runs the contract check against the
target's Makefile. It exits `1` if the target does not yet satisfy the contract.

Then, in the target repository:

1. Add the [required targets](CONTRACT.md#required-targets) to the Makefile and run
   `node .github/workflows/scripts/contract.mjs check`.
2. If the Makefile targets need tools (compilers, linters, ...), provide them in a Nix
   shell: `.dev/flake.nix` (output `ci`) or a root `flake.nix`. The product brings its own
   tools in [flake.nix](flake.nix) (see [Toolchain](CONTRACT.md#toolchain)).
3. Add the repository-owned files you want (CODEOWNERS, dependabot.yml, ...).
4. Commit the result and open a pull request.

## Ownership

| Owner      | Files                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Product    | Everything listed in [manifest.txt](manifest.txt). Do not edit these in a host repository; change them upstream and reinstall.       |
| Repository | Everything else in `.github/`, including `workflows/local-*.yml`, plus the Makefile and the conventional root files in the contract. |

## Layout

| Path                                            | Contents                                                  |
| ----------------------------------------------- | --------------------------------------------------------- |
| `ci/`                                           | Product docs, manifest, installer and self-test runner    |
| `ci/flake.nix`, `ci/flake.lock`                 | CI-only Nix shell with the product's own pinned tools     |
| `ci/features/`                                  | Gherkin feature specs, one per feature                    |
| `workflows/*.yml`                               | Product workflows (except `local-*`)                      |
| `workflows/contract.yml`                        | Reusable workflow: contract check and `ci-config` outputs |
| `workflows/scripts/`                            | Scripts called by the workflows                           |
| `workflows/scripts/lib/`                        | Shared helpers, such as the remote call retry helpers     |
| `workflows/scripts/tests/{small,medium,large}/` | Product self-tests by size                                |

## Remote calls

Every call the product makes to a remote API retries only transient errors (HTTP 408, 429, 500,
502, 503 and 504, rate limits, network and DNS failures, timeouts), with exponential backoff that
never waits less than 3 seconds. Everything else, including other 5xx statuses such as 501, fails
at once, so an outage or a bad request never turns into a burst of calls against the remote
service.

- JavaScript: run each call inside a callback passed to `withRetry` from
  [lib/with-retry.js](../workflows/scripts/lib/with-retry.js), with `logRetries(core)` from
  [lib/log-retries.js](../workflows/scripts/lib/log-retries.js) to log each retry as a warning.
- Shell: source [lib/retry.sh](../workflows/scripts/lib/retry.sh) and prefix each command with
  `retry_remote`.

`tests/small/remote-call-retry.test.js` fails on an unwrapped call. See
[remote-calls.feature](features/remote-calls.feature).

## Testing the product

The product tests itself with Google-style test sizes:

| Size   | Scope                                                      | Command                                                          |
| ------ | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| lint   | actionlint, shellcheck, shfmt, eslint, catch-binding audit | `.github/ci/run_tests.sh lint`                                   |
| small  | Single process, no I/O beyond reading checked-in files     | `.github/ci/run_tests.sh small`                                  |
| medium | One machine: temp repos, git, make, bash; no network       | `.github/ci/run_tests.sh medium`                                 |
| large  | Real GitHub sandbox repository and workflows               | `CI_LARGE_SANDBOX_REPO=owner/repo .github/ci/run_tests.sh large` |

`.github/ci/run_tests.sh` with no argument runs lint, small and medium. Pull requests run
the same suites in the `CI Self-Lint` and `CI Self-Test` jobs.

Required tools: node 20+, git, GNU make, bash, jq, actionlint, shellcheck, shfmt and
eslint; `gh` for large tests.
