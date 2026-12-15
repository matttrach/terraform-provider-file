# Programmatic Orchestrator

## Abstract

This directory contains our developer-agent orchestration pipeline. Our workflow is proactively controlled by the central **Orchestrator** (`.gemini/tools/orchestrator/orchestrator.js`), which enforces the Plan -> Implement -> QA -> Commit lifecycle programmatically using the `@google/gemini-cli-sdk` SDK.

---

## The Simplified 4-Phase Developer Loop

Our development lifecycle is steered programmatically by `orchestrator.js`:

1. **Phase 1: Planning (Read-Only)**: The orchestrator restricts the model to read-only actions and generates a plan. The orchestrator pauses and requests explicit developer approval via terminal `readline` before any edits are allowed. This applies to every use case, including the deterministic Refactor, Add Tests, and PR Comments plans and the preserved plan of the Review Loop; only `--yes`/`--approve-plan` or `--non-interactive` skip the prompt. Without one of them, a run whose stdin is not a terminal (for example a cron job that passes only `--auto-commit`) stops with an error instead of waiting at the prompt.
2. **Phase 2: Implementation (Write Access)**: Once approved, the orchestrator initiates the implementation session, enabling the agent to surgically edit code and run local tests.
3. **Phase 3: Automated QA Review Loop**: The orchestrator executes the multi-agent Ralph Review Loop across all workflows. A thinking reviewer evaluates staged code and active plan constraints, a counting model tallies issue severity, and an inner implementation loop surgically resolves critical and medium findings while enforcing test and linter validation backpressure until clean convergence.
4. **Phase 4: Final User Review & Commit**: The orchestrator shows the unified git diff to the developer in the terminal, asks for confirmation, and creates a signed commit.

> [!WARNING]
> Phase 4 stages untracked files, so the reviewed diff includes them. The full text of each untracked file that is not gitignored (up to 256 KiB per file and 1 MiB in total) is printed and sent to the model to write the commit message. Files matched by `.aiexclude` appear only as a keyed fingerprint, and binary files and files over the budget only as their size and a keyed fingerprint (an HMAC with a random per-run key, so it cannot confirm a guess of the content). Keep secrets such as `.env` files out of the model's view by adding them to `.gitignore` before running the orchestrator. An untracked file that is matched by `.aiexclude` but not gitignored makes the run fail the first time the orchestrator stages untracked files (before the Phase 3 review loop, during inner-loop fixes, or at the Phase 4 commit), because the git skill refuses to stage it; gitignore it or commit it yourself. Files that tests, linters or builds write into the repository must be gitignored too: the review loop stages untracked files that are not ignored and counts their changes as code changes.

---

## 1. Core Orchestrator (`.gemini/tools/orchestrator/orchestrator.js`)

The central execution engine using the official `@google/gemini-cli-sdk` SDK. It coordinates all tool invocations (such as file reads/writes, globbing, running commands, and asking for user feedback) and drives the four development phases sequentially.

---

## 2. Supporting Utilities

- **`install-sdk.js`**: Automated builder and installer for `@google/gemini-cli-sdk`.
- **`gemini-dir-update.js`**: Installs or updates the `.gemini` platform directory in a target repository from a canonical source (`npm --prefix .gemini run update -- <source-path>`), pruning only files recorded in `.gemini/.platform-manifest.json`. An obsolete platform file from a sync before the manifest existed is removed only when its content matches a shipped version; other leftovers are listed in the sync output for you to delete by hand.
- **`inspect-prompts.js`**: Inspection utility for orchestrator prompts and agent declarations.
- **`exercise-agents.js`**: Automated multi-model quota check and daily smoke test.
- **`exercise-cron.sh`**: Headless runner for agent health checks.
- **`lib/`**: Deterministic modular libraries supporting agent execution, Ralph review loop, and QA pipeline.
