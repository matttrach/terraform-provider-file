# 0009. Self-contained platform directories

- Status: Accepted
- Date: 2026-12-14

## Context

This repository is the upstream for two platform directories that other repositories copy:
`.gemini/` (agent platform: hooks, skills, orchestrators, local review) and `.dev/` (Nix
development and CI environment). A downstream repository receives only those directories, so
anything they need from elsewhere in this repository is missing downstream.

Two things currently break that:

- The agent command guard lives in `tools/agent-guard/` (ADR 0005), while upstream `main` kept and
  hardened it as `.gemini/hooks/block-restricted-commands.mjs`.
- The value-stream review needs a product map and behavior specs for the tooling itself
  (contributor use cases), and the product map tool lives in `tools/productmap/`.

Every test runner is one more tool to install, learn and keep working in every downstream
repository, so the number of runners matters as much as where they live.

## Decision

Each platform directory owns everything it needs to run and to prove itself, with one behavior
runner per implementation language:

| Need            | `.gemini/`                                                                   | `.dev/`                                                       |
| --------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Code            | hooks, skills, orchestrators, `tools/` (already)                             | flake, shell scripts (already)                                |
| Use cases       | Gherkin in `.gemini/features/*.feature`                                      | ShellSpec example groups in `.dev/spec/*_spec.sh`             |
| Behavior runner | cucumber-js, driving the scripts and command lines from outside              | ShellSpec, from the flake                                     |
| Unit tests      | node:test (`npm test` in `.gemini/`), pytest for the Python orchestrator     | ShellSpec                                                     |
| Product map     | `.gemini/product-map/map.json`, checked by `.gemini/tools/productmap/`       | `.dev/product-map/use-cases.tsv`, checked by a ShellSpec spec |
| Agent guard     | `.gemini/hooks/` (upstream's hardened hook, with agent-guard's rules ported) | not applicable                                                |

- **Runners follow the language of the code under test:** godog for the Go provider, cucumber-js
  for JavaScript, ShellSpec for shell. `.gemini/` features run through command lines, so the same
  Gherkin keeps working if a tool changes language (the Python orchestrator gets no pytest-bdd).
  `.dev/` is shell only, so it needs nothing but ShellSpec; it does not use Node or `.gemini/` code.
- **Direction of dependencies:** the repository may depend on `.gemini/` and `.dev/` (for example
  `make productmap-check` runs `.gemini/tools/productmap/cli.js`). `.gemini/` and `.dev/` never
  depend on the repository's own `tools/`, `test/` or `product-map/`, and they do not depend on
  each other except through the tools the flake installs.
- **Repository data stays outside:** the repository's own product map (`product-map/`), features
  (`features/users/`), risk profile and review config (`audit/`) stay where they are. A sync never
  overwrites them.
- **Audiences:** `.gemini/` use cases describe contributor work (guarded agents, skills, local
  review, downstream sync); `.dev/` use cases describe the environment (enter the shell, match CI,
  run in the container). Both are scored with contributors as the audience.
- **Fewer languages where it is cheap:** when a platform directory mixes languages only by
  accident, prefer rewriting the odd piece in the directory's main language, as long as the result
  stays simple. Larger rewrites get their own ADR.

## Consequences

- A downstream repository gets the guard, the product map tool and both directories' tests with a
  plain sync, and can run them without this repository's `tools/`.
- `tools/agent-guard/` and `tools/productmap/` are removed; ADR 0005 is superseded for the
  location of the guard (its single-engine decision stands).
- The guard protects `.gemini/hooks/`, `.gemini/settings.json`, `.claude/settings.json` and
  `.agents/hooks.json` from agent reads and edits, so changes to them need a human or a session
  with the hook disabled. Agents may read and edit the tools under `.gemini/tools/`, but not run
  the platform sync (`gemini-dir-update.js`), which overwrites `.gemini/` including the hooks.
- The sync script (`gemini-dir-update.js`) must carry the new `product-map/`, `features/` and
  `tools/productmap/` paths, and the repository's CI must run both directories' suites.
- ShellSpec must be in the flake before `.dev/` specs can run.
