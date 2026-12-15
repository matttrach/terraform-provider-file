# Proposed: one job per language in platform directories

- Status: Proposed (needs approval before any work starts)
- Date: 2026-12-14
- Builds on: [0009](../0009-self-contained-platform-directories.md) ("Larger rewrites get their own
  ADR"), [0008](../0008-bounded-local-review.md)
- Replaces: the earlier draft "one language per platform directory", which proposed moving the
  local review to Node and rewriting `exercise-cron.sh` in Node
- Layout: `.gemini/orchestrator/` moved to `.gemini/tools/orchestrator/`, and the local review
  package (`antigravity_orchestrator`) became `.gemini/tools/review/` with the package, import and
  command name `review`

## Context

ADR 0009 asks each platform directory to use as few languages and runners as practical. `.dev/` is
shell only, which fits its job: it builds the development shell, so it has to run before any
toolchain from that shell exists. `.gemini/` keeps each tool in its own directory under
`.gemini/tools/` and uses three languages:

| Piece                                                     | Language | Size                                    | Runner and toolchain                     |
| --------------------------------------------------------- | -------- | --------------------------------------- | ---------------------------------------- |
| Hooks, skills, `tools/orchestrator/`, `tools/productmap/` | Node     | most of the directory                   | node:test, cucumber-js, eslint, prettier |
| `tools/review/` (local review)                            | Python   | about 3,600 lines, 3,500 lines of tests | pytest, ruff, pyright, uv, Python 3.13   |
| `tools/orchestrator/exercise-cron.sh`                     | Bash     | 117 lines                               | shellcheck, shfmt                        |

`tools/orchestrator/` is the older developer orchestrator built on the Gemini CLI SDK, which boxes
each agent into one scoped task; it also holds the platform sync. `tools/review/` is the first of
the Python tools that call models on Vertex AI directly; later ones (for example a feature tool)
get their own directory beside it.

The earlier draft proposed collapsing this to Node only. Two facts rule that out:

- **The Antigravity SDK is Python only.** Google publishes `google-antigravity` on PyPI, with a
  compiled runtime in platform wheels. There is no official Node SDK; the npm packages with similar
  names are community projects for IDE extensions or model routing. The local review today uses
  `google-genai` and runs `agy -p` as a subprocess, both of which Node could do, but the planned
  structured agent roles (value-stream phase 5) are what the SDK is for.
- **`exercise-cron.sh` runs before Node exists.** cron starts it every morning with a minimal PATH
  (`/usr/bin:/bin`) and no shell startup files. Its job is to load the Nix profile and then run
  `nix develop .dev -c node exercise-agents.js`. A Node version could not start itself.

So the problem is not that there are three languages, but that nothing says which job each one
has, so any of them can spread.

## Proposal

Each language in `.gemini/` has one stated job, and one test runner per kind of test:

| Language | Job                                                                          | Unit runner | Behavior runner |
| -------- | ---------------------------------------------------------------------------- | ----------- | --------------- |
| Node     | Everything by default: hooks, skill scripts, tools, product map, sync        | node:test   | cucumber-js     |
| Python   | Only tools that drive models on Vertex AI, starting with the local review    | pytest      | cucumber-js     |
| Bash     | Only startup scripts that must run before Nix is on PATH (cron entry points) | ShellSpec   | ShellSpec       |

1. **Node is the default.** New code in `.gemini/` is Node unless it fits one of the other two jobs.
2. **Python stays for the model-driven tools.** Review v2 (relate and group, test writer,
   reorder-only verifier, planner, validate stage) extends `tools/review/` and may adopt the
   `google-antigravity` SDK for agent roles. A new Python tool gets its own directory and package
   under `.gemini/tools/`, with its own uv project file; no Python goes anywhere else in `.gemini/`.
3. **Bash stays for startup scripts.** `exercise-cron.sh` stays bash and keeps its job small: find
   Nix, enter the dev shell, hand off to Node. Anything with logic beyond that moves into the Node
   script it starts.
4. **One behavior runner across languages.** cucumber-js features drive the command line of the
   Node tools and of the Python local review (as `local-review.feature` already does), so behavior
   specs stay in one place and one format whatever the implementation language. Bash startup
   scripts are the exception: their specs use ShellSpec, the same runner `.dev/` uses, because
   their behavior is environment setup (PATH, profiles, fallbacks) that is easiest to stub in shell.
5. **Adding a fourth language, or using Python or Bash outside its job, needs an ADR.**
6. **Quality bar is unchanged:** 100% line, branch and function coverage for Node tools (the hook
   excepted, as before), at least 95% for Python, ShellSpec examples for every startup script path
   (Nix found, profile sourced, Node fallback, Node missing).

## Consequences

- No rewrite: the Python package and `exercise-cron.sh` stay as they are, in their new directories.
- `.gemini/` keeps needing uv and Python 3.13, locally and in every downstream repository that runs
  the local review. CI needs a Python setup step for `.gemini/` (setup-uv pinned by SHA), which is
  still an open item.
- ShellSpec becomes a `.gemini/` test dependency as well as a `.dev/` one. It comes from the flake,
  so it adds no new install path.
- Agents may read and edit everything under `.gemini/tools/`. The agent hook only denies running
  the platform sync (`gemini-dir-update.js`), which overwrites `.gemini/` including the hooks.
  The `exercise-cron.sh` specs live outside the tool (for example `.gemini/spec/`) so the tool
  directory holds only what the cron job runs.
- The rule is checkable: a later rulecheck rule can flag `.py` files outside a Python tool
  directory under `.gemini/tools/` and `.sh` files outside the listed startup scripts.

## Alternatives considered

- **Node only (the earlier draft).** One toolchain, but no official Antigravity SDK, and the cron
  entry point cannot be Node.
- **Python for the whole directory.** Hooks must start fast, and the agents' hook protocols and the
  Gemini CLI SDK are Node first; far more code would move.
- **A behavior runner per language (pytest-bdd for Python).** Keeps each language self-contained, but
  splits the specs into two formats and two step libraries for no gain, since the specs drive the
  command line anyway.
