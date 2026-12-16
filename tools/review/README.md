# review

Contextless agent review: layer 3 of the trust pyramid. A fresh agent process reviews the repository
with only three things as its briefing:

1. the review method: the repository's review prompts, `.gemini/prompts/review-diff.md` for a change
   and `.gemini/prompts/review-directory.md` for the whole repository, so `make review` reviews the
   way you would ask an agent to by hand;
2. the fixed rubric, [audit/REVIEW_RUBRIC.md](../../audit/REVIEW_RUBRIC.md);
3. the scope: the current change (diff, changed files and untracked files) or the whole repository.

It gets no plan, task description or conversation with the author, and the prompt tells it not to
read the paths that hold them (`plans/`, agent scratch space). It may read the agent rules
(`.gemini/system.md` and skills) to know the rules the code must follow, but does not review them.
The point is independence: an agent that shares the author's context tends to share the author's
blind spots.

Run it locally with the Gemini CLI or any agent CLI that reads a prompt on stdin. CI runs no agent
review; Copilot's standard pull request review is the independent check in CI
([tools/copilot-audit](../copilot-audit/README.md)).

This is a single pass with one agent. For a bounded review that verifies and rates each finding,
and can write tests and fixes, use `make local-review`
([review](../../.gemini/tools/review/README.md)). It reads the
same `audit/review.json`. Do not run either one in a loop until it passes.

```sh
REVIEW_AGENT_CMD="gemini -p" make review          # review the current change and gate on the verdict
make review BASE=main                            # compare against another base (default: origin/main)
make review-prompt                               # print the prompt without running an agent
REVIEW_AGENT_CMD="gemini -p" make review-codebase # periodic whole-repository audit
node tools/review/cli.js --help
```

## How it works

- `--changes` collects everything from the merge base with the base ref to the working tree:
  committed, staged and unstaged changes, plus untracked files (listed by name for the reviewer to
  read). Long diffs are cut at `--max-diff-bytes`, and the prompt tells the reviewer to read the
  rest of the listed files one path at a time, never through a plain `git diff`, which would show
  the excluded paths. Both diffs use `--find-renames`, so a file moved out of an excluded path stays
  out even when `diff.renames` is off; a move that also changes about half the file or more still
  shows as an add. With nothing to review, the command exits 0 without starting an agent.
- `--codebase` lists the tracked files in scope.
- `run` starts the agent command without a shell, in the repository root, and sends it the prompt on
  stdin. For agents that take the prompt as an argument instead, put `{prompt_file}` in the command;
  it is replaced with the path of a temporary file that holds the prompt, for example
  `REVIEW_AGENT_CMD='copilot -p "Follow the instructions in {prompt_file}"'`.
- The agent gets only part of your environment, because the diff it reads can carry a prompt
  injection: the system, locale, terminal, proxy and CA variables (such as `PATH`, `HOME`, `LANG`,
  `LC_*`, `XDG_*`, `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS`), and the model settings of the common
  agent CLIs (`ANTHROPIC_*`, `CLAUDE_CODE_*`, `GEMINI_*`, `GOOGLE_GENAI_*`, `COPILOT_*`,
  `GOOGLE_API_KEY`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` and `OPENAI_API_KEY`).
  Everything else, such as `AWS_*`, `ARM_*`, `TF_*`, `GITHUB_TOKEN`, `GH_TOKEN`,
  `GOOGLE_APPLICATION_CREDENTIALS` and `CLOUDSDK_CONFIG`, is dropped. If your agent needs more (for
  example `GH_TOKEN` for Copilot, `AWS_PROFILE` for Claude on Bedrock, or
  `GOOGLE_APPLICATION_CREDENTIALS` for a Vertex AI service account), list the exact names in
  `REVIEW_AGENT_ENV`, separated by commas or spaces. This limits what an injection can read from
  the environment; the agent can still read any file you can, including the default gcloud
  credential files under your home directory, so run it as a user without access to credentials
  you would not hand to it.
- The agent's report is streamed to stdout (and to `--out <file>`). Its last non-empty line must be
  `VERDICT: PASS` or `VERDICT: FAIL`, and decides the exit code: 0 for PASS, 1 for FAIL, 2 when the
  agent fails or ends with anything else.

## Configuration

[audit/review.json](../../audit/review.json):

| Field     | Meaning                                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rubric`  | Rubric file, relative to the config file                                                                                                                     |
| `method`  | Review method file per scope (`changes`, `codebase`), relative to the config file; a missing file falls back to the built-in method with a warning on stderr |
| `base`    | Default base ref for `--changes` (default `origin/main`)                                                                                                     |
| `exclude` | Path prefixes the reviewer must not read, also left out of the file lists in the prompt                                                                      |
| `context` | Path prefixes the reviewer may read to learn the rules the code must follow, but must not review; left out of the file lists in the prompt                   |

Keep `context` to instruction files (the system prompt, prompts and agent definitions). The tools and
scripts under `.gemini/` are code that CI runs, so they are reviewed like any other change.

A rename or copy with either path under an `exclude` prefix is left out of the diff and the file
list, because a file moved out of an excluded path (such as a secrets file) carries that content.
A rename or copy out of a `context` path is still reviewed.

The `rubric` and `method` files must resolve inside the repository root, symbolic links included,
so a config change cannot make the review read a file elsewhere and send it to the agent. A config
change can still name a secret inside the checkout, such as `.env`. That gives a branch nothing the
agent lacks, since the agent can read any file you can (see the environment notes above).

Change the rubric and the review method in their own pull requests, never in the change they would
judge.

The method's verdict maps to the exit code: `Needs changes`, or any Critical or Major finding, is
`VERDICT: FAIL`; `Ready` and `Ready after minor fixes` are `VERDICT: PASS`.

## What to do with findings

Fix Critical and Major findings before you open the pull request. Copilot then audits the pull request
independently ([tools/copilot-audit](../copilot-audit/README.md)); every finding it makes that this
review missed counts as an escape.
