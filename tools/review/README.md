# review

Contextless agent review: layer 3 of the trust pyramid. A fresh agent process reviews the repository
with only two things as its briefing:

1. the fixed rubric, [audit/REVIEW_RUBRIC.md](../../audit/REVIEW_RUBRIC.md);
2. the scope: the current change (diff, changed files and untracked files) or the whole repository.

It gets no plan, task description or conversation with the author, and the prompt tells it not to
read the paths that hold them (`plans/`, the agent directories). The point is independence: an agent
that shares the author's context tends to share the author's blind spots.

```sh
REVIEW_AGENT_CMD="claude -p" make review          # review the current change and gate on the verdict
make review BASE=main                            # compare against another base (default: origin/main)
make review-prompt                               # print the prompt without running an agent
REVIEW_AGENT_CMD="gemini -p" make review-codebase # periodic whole-repository audit
node tools/review/cli.js --help
```

## How it works

- `--changes` collects everything from the merge base with the base ref to the working tree:
  committed, staged and unstaged changes, plus untracked files (listed by name for the reviewer to
  read). Long diffs are cut at `--max-diff-bytes`, and the prompt tells the reviewer how to read the
  rest. With nothing to review, the command exits 0 without starting an agent.
- `--codebase` lists the tracked files in scope.
- `run` starts the agent command without a shell, in the repository root, and sends it the prompt on
  stdin. For agents that take the prompt as an argument instead, put `{prompt_file}` in the command;
  it is replaced with the path of a temporary file that holds the prompt, for example
  `REVIEW_AGENT_CMD='copilot -p "Follow the instructions in {prompt_file}"'`.
- The agent's report is streamed to stdout (and to `--out <file>`). Its last `VERDICT: PASS` or
  `VERDICT: FAIL` line decides the exit code: 0 for PASS, 1 for FAIL, 2 when the agent fails or gives
  no verdict.

## Configuration

[audit/review.json](../../audit/review.json):

| Field     | Meaning                                                                                 |
| --------- | --------------------------------------------------------------------------------------- |
| `rubric`  | Rubric file, relative to the config file                                                |
| `base`    | Default base ref for `--changes` (default `origin/main`)                                |
| `exclude` | Path prefixes the reviewer must not read, also left out of the file lists in the prompt |

Change the rubric in its own pull request, never in the change it would judge.

## What to do with findings

Fix blocker and major findings before you open the pull request. Copilot then audits the pull request
independently ([tools/copilot-audit](../copilot-audit/README.md)); every finding it makes that this
review missed counts as an escape.
