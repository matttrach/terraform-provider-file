# Proposed: one job per language in platform directories

- Status: Proposed (needs approval before any work starts). The tool moves are done; the per-tool
  product maps, features and sized tests are planned for the next PR.
- Date: 2026-12-14
- Builds on: [0009](../0009-self-contained-platform-directories.md) ("Larger rewrites get their own
  ADR"), [0008](../0008-bounded-local-review.md)
- Replaces: the earlier draft "one language per platform directory", which proposed moving the
  local review to Node and rewriting `exercise-cron.sh` in Node
- Layout: `.gemini/orchestrator/` moved to `.gemini/tools/orchestrator/`, and the local review
  package (`antigravity_orchestrator`) became `.gemini/tools/review/` with the package, import and
  command name `review`. The platform sync moved out of the orchestrator to `.gemini/tools/sync/`,
  and the daily model exercise to `.gemini/tools/exercise/`.

## Context

ADR 0009 asks each platform directory to use as few languages and runners as practical. `.dev/` is
shell only, which fits its job: it builds the development shell, so it has to run before any
toolchain from that shell exists. `.gemini/` keeps each tool in its own directory under
`.gemini/tools/` and uses three languages:

| Piece                                                    | Language | Size                                    | Runner and toolchain                     |
| -------------------------------------------------------- | -------- | --------------------------------------- | ---------------------------------------- |
| Hooks, skills, and the tools except the two pieces below | Node     | most of the directory                   | node:test, cucumber-js, eslint, prettier |
| `tools/review/` (local review)                           | Python   | about 3,600 lines, 3,500 lines of tests | pytest, ruff, pyright, uv, Python 3.13   |
| `tools/exercise/exercise-cron.sh`                        | Bash     | 117 lines                               | shellcheck, shfmt                        |

The tools are:

- `tools/orchestrator/`: the older developer orchestrator built on the Gemini CLI SDK, which boxes
  each agent into one scoped task.
- `tools/productmap/`: checks that every use case of a product is mapped to tests.
- `tools/review/`: the bounded local review, the first of the Python tools that call models on
  Vertex AI directly. Later ones (for example a feature tool) get their own directory beside it.
- `tools/sync/`: the platform sync (`gemini-dir-update.js`), which installs and updates `.gemini/`
  in other repositories.
- `tools/exercise/`: the daily model exercise. cron starts `exercise-cron.sh`, which starts
  `exercise-agents.js`.

Each tool has its own README and tests, and no tool imports another tool's code. A tool may run
another tool's command (the sync runs the orchestrator's `install-sdk.js`), and the README says so.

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

| Language | Job                                                                          | Unit runner       | Behavior runner |
| -------- | ---------------------------------------------------------------------------- | ----------------- | --------------- |
| Node     | Everything by default: hooks, skill scripts, tools, product map, sync        | node:test         | cucumber-js     |
| Python   | Only tools that drive models on Vertex AI, starting with the local review    | pytest            | cucumber-js     |
| Bash     | Only startup scripts that must run before Nix is on PATH (cron entry points) | shellcheck, shfmt | none            |

1. **Node is the default.** New code in `.gemini/` is Node unless it fits one of the other two jobs.
2. **Python stays for the model-driven tools.** Review v2 (relate and group, test writer,
   reorder-only verifier, planner, validate stage) extends `tools/review/` and may adopt the
   `google-antigravity` SDK for agent roles. A new Python tool gets its own directory and package
   under `.gemini/tools/`, with its own uv project file; no Python goes anywhere else in `.gemini/`.
3. **Bash stays for startup scripts.** `exercise-cron.sh` stays bash and keeps its job small: find
   Nix, enter the dev shell, hand off to Node. Anything with logic beyond that moves into the Node
   script it starts. It is a one-off for Gemini CLI, so it has no ShellSpec examples; shellcheck
   and shfmt check it, and when it needs a test, node:test runs it as a subprocess.
4. **One behavior runner across languages.** cucumber-js features drive the command line of the
   Node tools and of the Python local review (as `local-review.feature` already does), so behavior
   specs stay in one format whatever the implementation language.
5. **Adding a fourth language, or using Python or Bash outside its job, needs an ADR.**
6. **Quality bar is unchanged:** 100% line, branch and function coverage for Node tools (the hook
   excepted, as before) and at least 95% for Python.
7. **Every tool is mapped and tested the same way** (next section).

## Per-tool product map, features and test sizes

Every tool stands alone and is treated as its own product. That covers each tool under
`.gemini/tools/` and each of this repository's own tools under `tools/` (`rulecheck`,
`copilot-audit`, `verify-summary`, `review` and `validate-commit.js`). Each one carries the same
four things, following the test planning in
_How Google Tests Software_ (James Whittaker, Jason Arbon and Jeff Carollo, 2012) and the test
sizes in the Google Testing Blog post "Test Sizes" (Simon Stewart, 2010), which _Software
Engineering at Google_ (Titus Winters, Tom Manshreck and Hyrum Wright, 2020) carries forward in
chapter 11, "Testing Overview".

1. **A product map from an ACC analysis.** The tool's README (or a `product-map/` directory in the
   tool) lists:
   - **Attributes:** the adjectives a user would use for the tool, such as "safe", "bounded" or
     "repeatable".
   - **Components:** the nouns, meaning the main parts of the code, such as the CLI, the manifest
     or the model client.
   - **Capabilities:** the verbs, meaning what a component does to deliver an attribute, each one
     testable. A capability sits in the grid cell of its attribute and component.
   - **Risk:** for each capability, how often it fails and how much a failure costs. Tests start
     with the highest risks.
2. **A feature list.** The user-facing features of the tool, each tied to the capabilities it
   delivers.
3. **Given/When/Then scenarios for each feature,** in a cucumber-js `.feature` file. Each
   capability has at least one scenario, and the productmap tool checks that every scenario has
   steps and tests.
4. **Small, medium and large tests,** sized by what a test may use rather than by what it covers:

| Size   | Runs on                       | May use                                                                  | Time limit | Runners                                                     |
| ------ | ----------------------------- | ------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------- |
| Small  | one process                   | no network, filesystem, subprocess, database, sleep or system properties | 60 s       | node:test or pytest, with fakes passed in                   |
| Medium | one machine                   | localhost network, filesystem, subprocesses, threads and sleeps          | 300 s      | node:test or pytest with temporary directories, cucumber-js |
| Large  | several machines or a network | anything, including model APIs, GitHub and other external systems        | 900 s      | cucumber-js or the tool's own command, on a schedule        |

Each test file states its size with a `product-map-tier:` marker (small when absent), so the
productmap matrix shows which capabilities have tests of each size. Most tests are small, fewer are
medium and only a few are large, in the proportions _Software Engineering at Google_ recommends.
Hooks and skills are not tools; they keep the platform-wide map in `.gemini/product-map/` and the
scenarios in `.gemini/features/`. `exercise-cron.sh` is a narrow startup script, not a product, so
it gets no map of its own; the `exercise-agents.js` it starts is covered with the exercise tool.

## Consequences

- No rewrite: the Python package and `exercise-cron.sh` stay as they are, in their new directories.
- `.gemini/` keeps needing uv and Python 3.13, locally and in every downstream repository that runs
  the local review. CI needs a Python setup step for `.gemini/` (setup-uv pinned by SHA), which is
  still an open item.
- ShellSpec stays a `.dev/` test dependency only.
- Agents may read and edit everything under `.gemini/tools/`. The agent hook only denies running
  the platform sync (`gemini-dir-update.js`), which overwrites `.gemini/` including the hooks.
- Each tool needs an ACC analysis, a feature list, scenarios and sized tests before it counts as
  done. The orchestrator, productmap, review, sync and exercise tools in `.gemini/tools/`, and
  `rulecheck`, `copilot-audit`, `verify-summary`, `review` and `validate-commit.js` in `tools/`,
  each need this work; `downstream-sync.feature` and `local-review.feature` move into the sync and
  review tools.
- The rule is checkable: a later rulecheck rule can flag `.py` files outside a Python tool
  directory under `.gemini/tools/`, `.sh` files outside the listed startup scripts, and tools
  without a feature file or without tests of each size.

## Alternatives considered

- **Node only (the earlier draft).** One toolchain, but no official Antigravity SDK, and the cron
  entry point cannot be Node.
- **Python for the whole directory.** Hooks must start fast, and the agents' hook protocols and the
  Gemini CLI SDK are Node first; far more code would move.
- **A behavior runner per language (pytest-bdd for Python).** Keeps each language self-contained, but
  splits the specs into two formats and two step libraries for no gain, since the specs drive the
  command line anyway.
