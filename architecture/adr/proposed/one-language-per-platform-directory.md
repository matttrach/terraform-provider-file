# Proposed: one language per platform directory

- Status: Proposed (needs approval before any work starts)
- Date: 2026-12-14
- Builds on: [0009](../0009-self-contained-platform-directories.md) ("Larger rewrites get their own
  ADR"), [0008](../0008-bounded-local-review.md)

## Context

ADR 0009 asks each platform directory to use as few languages and runners as practical. `.dev/` is
already shell only. `.gemini/` is not:

| Piece                                            | Language | Size                                    | Runner and toolchain                           |
| ------------------------------------------------ | -------- | --------------------------------------- | ---------------------------------------------- |
| Hooks, skills, `orchestrator/`, `productmap/`    | Node     | most of the directory                   | node:test, cucumber-js, eslint, prettier       |
| `tools/antigravity_orchestrator/` (local review) | Python   | about 3,600 lines, 3,500 lines of tests | pytest, ruff, pyright, uv, Python 3.13         |
| `orchestrator/exercise-cron.sh`                  | Bash     | 117 lines                               | shellcheck, shfmt (ShellSpec if it gets specs) |

The Python orchestrator is the only reason `.gemini/` needs uv, a Python toolchain, pytest, ruff
and pyright, both locally and in every downstream repository, and the only reason CI needs a Python
setup (still an open item). Its two model backends are Vertex AI through `google-genai` and the
`agy` CLI as a subprocess. Node has the same pieces: `@google/genai` is already installed under
`.gemini/node_modules` (through `@google/gemini-cli-core`), subprocesses work the same way, and
`.gemini/orchestrator/` already runs the Gemini CLI SDK and a Ralph loop in Node.

The value-stream plan (orchestrator v2: relate and group, test writer for every scored item,
planner, validate stage) rewrites most of the pipeline anyway, so porting first and then
rewriting would do the work twice.

## Proposal

1. **Build orchestrator v2 in Node** in `.gemini/orchestrator/` (or a `.gemini/tools/review/`
   package beside it), instead of extending the Python package. Carry over what is settled:
   the 45-minute, 15-round and 10M-token bounds, the exit codes, the report format, the rating
   rules, the model routing and the `model-reliability` ledger format, so existing ledgers keep
   working.
2. **Keep the Python package working until v2 reaches parity,** measured by the cucumber-js
   features that already drive it from outside (`local-review.feature`). Those scenarios run the
   command line, not Python, so they are the parity test: point them at the Node entry point and
   they must pass unchanged. Then delete `tools/antigravity_orchestrator/`, its uv project, the
   pytest and pyright config, and `make test-python`/`lint-python`.
3. **Rewrite `exercise-cron.sh` in Node** beside the scripts it wraps, since everything it starts
   is Node. It is small, and it removes the only shell script from `.gemini/`.
4. **Hold the same quality bar:** 100% line, branch and function coverage with node:test, as the
   other `.gemini` tools have; JSDoc types checked by `tsc --checkJs` if pyright-level type checking
   is wanted (an extra dev dependency, decided in the v2 plan).

## Consequences

- `.gemini/` needs only Node 22.5+ and its own `package.json`: one unit runner (node:test), one
  behavior runner (cucumber-js), one linter and formatter set. A downstream repository no longer
  needs uv or Python for the platform.
- CI drops the planned Python setup step for `.gemini/`.
- The `.gemini/orchestrator/` path is protected by the hook, so agents cannot edit it. Building v2
  there means a human applies or approves those edits, or v2 lives in an unprotected path such as
  `.gemini/tools/review/`. That choice is part of approving this proposal.
- Python-specific strengths are lost: pydantic models become hand-written or zod schemas (zod is
  already a root dependency, not yet a `.gemini` one).
- Until parity, two implementations exist; the features keep them honest, and no new features go
  into the Python one.

## Alternatives considered

- **Keep Python for the local review.** No rewrite cost, but `.gemini/` keeps two toolchains and
  the v2 work grows the Python side further.
- **Port the current Python as is, then build v2.** Safer step by step, but most of the ported code
  is replaced by v2 soon after.
- **Move everything else to Python.** Hooks must start fast and the agents' hook protocols and SDKs
  are Node first; far more code would move.
