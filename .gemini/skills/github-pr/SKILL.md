---
name: github-pr
description: Create, view, update, and manage GitHub pull requests and review comments. Use this skill whenever you need to create a pull request, find a PR, fetch conversation or inline review comments (including thread IDs), update PR titles/descriptions, respond to comments, or resolve review threads.
---

# GitHub PR Management

## Overview

The `github-pr` skill enables seamless local management of GitHub pull requests and review comment threads. It uses pure JavaScript and the Octokit SDK with automatic credential fallback (`GITHUB_TOKEN` -> default `gh` auth) to create, view, update, respond to, and resolve comments directly from the command line.

## Universal Options & Environment Variables

- **Help Option (`-h`, `--help`)**: Every script in this skill supports `-h` and `--help`. Run any script with `--help` to inspect its parameters, flag options, and usage examples without reading the source file:
  ```bash
  node ./scripts/<script_name>.js --help
  ```
- **Environment Variables**:
  - `GH_REPO` / `GITHUB_REPOSITORY`: Explicit target repository in `owner/repo` format (e.g. `rancher/terraform-provider-file`). Overrides git remote detection.
  - `GITHUB_TOKEN` / `GH_TOKEN`: GitHub personal access token. When unset, scripts automatically fall back to `gh auth token`.
- **Auth & Repository Inspection**:
  - Check your active credentials, detected branch, and detected PR number by running:
    ```bash
    node ./scripts/auth.js
    ```

## Core Tasks

### 1. Create a Pull Request

Before creating a PR, check its size from the repository root:

```bash
node .gemini/skills/github-pr/scripts/check_pr_size.js [-b <base>] [--head <ref>] [--json]
```

It compares HEAD (or `--head <ref>`, for example another branch in a stack) with its merge base on `origin/main` (or `-b <base>`) using local git only, and follows the "Small, Single-Concern PRs" rule in `.gemini/system.md`: it counts changed lines and files, leaves out generated files, lockfiles, testdata and deleted files, and groups the files by area (provider, agent tooling, CI, dev environment, other). 1000 changed lines or 25 files is a hard maximum, not a target. It exits 3 when the branch is over the limit and warns when it mixes concerns or mixes renames with content changes; in either case, propose a split instead of opening the PR.

`create_pr.js` runs the same check and refuses to open a PR that is over the limit. It compares with the tip of the base branch on GitHub, read with `git ls-remote` from the remote that fetches from the target repository on github.com (for example `upstream`), or else from the target repository at the host and protocol of `origin`, whose base branch must then have that commit (run `sync-fork.js`). The head is measured at its tip on GitHub (`git ls-remote` on the push URL of the remote that pushes to the head's owner), so push the branch first. Pass `--allow-large` only when the user has explicitly agreed to a larger PR. A mixed-concern warning does not stop it.

To create a new pull request for the current branch:

```bash
node ./scripts/create_pr.js -t "feat: add feature" -b "Detailed PR description"
```

You can also pass positional arguments or let it automatically infer the title and body from the latest commit:

```bash
node ./scripts/create_pr.js "fix: typo in readme" "Fixed spelling errors"
node ./scripts/create_pr.js --draft --base main
```

To create a pull request targeting a specific base branch or repository:

```bash
node ./scripts/create_pr.js -t "feat: my feature" --base main --repo rancher/terraform-provider-file
```

### 2. Triage and Remediate PR Review Comments

_Critical Review Mandate_: Never trust automated review bots (including GitHub Copilot) to provide sound advice. Review all PR concerns critically. Do not accept suggestions by default; find the underlying cause and determine the best architectural solution to that problem. If a suggestion stems from a flawed premise or is out of scope, state the technical rationale in the reply.

_Verify the premise before fixing_: a comment's description of the current behavior is a claim, not a fact.

1. Read the code path the comment names. Where practical, reproduce the claimed behavior with a test before changing anything.
2. Decide which kind of comment it is:
   - **correct**: the premise holds;
   - **wrong premise, real gap nearby**: fix the real gap;
   - **narrower than the real problem**: fix the whole class;
   - **wrong**: reject with evidence.
3. Write the regression test against the real behavior. Confirm it fails on the old code; for example, temporarily disable the new check, run the test, then restore the check.
4. In the reply, say plainly when the premise was wrong and what the real gap was. Verify every claim in the reply before sending it, and don't overstate risk ("could", not "did").

To view all unresolved review threads grouped into structured, actionable 2-item remediation cycles (excluding out-of-scope Windows comments):

```bash
node ./scripts/remediate_pr.js
```

To output the remediation dashboard in structured JSON format:

```bash
node ./scripts/remediate_pr.js [pr_number_or_current] --json
```

To post a resolution reply and resolve a review thread in one combined command:

```bash
node ./scripts/remediate_pr.js --close <thread_id> -m "Addressed in latest update: <explanation>"
```

### 3. Hide Resolved Copilot Review Summaries

To find and minimize Copilot review summary comments on a PR with reason `resolved` once all their associated review threads have been resolved:

```bash
node ./scripts/hide_copilot_review.js [pr_number_or_current]
```

To preview which Copilot review summaries are eligible to be hidden without modifying them:

```bash
node ./scripts/hide_copilot_review.js [pr_number_or_current] --dry-run
```

_Note: `remediate_pr.js` automatically invokes this operation upon closing threads or when all actionable threads reach resolution._

### 4. View and Find a PR

Use `view_pr.js` (or its alias `find_pr.js`) instead of `gh pr view`. It prints the title, state, author, head and base branches, URL, labels, assignees, requested reviewers, milestone, mergeability, change counts, comment count, merge details (who merged it and the merge commit SHA), and description.

To view the pull request for the current branch:

```bash
node ./scripts/view_pr.js
```

The current-branch lookup matches open PRs whose head is your branch on the repository you push it to: the branch's `pushRemote`, then `remote.pushDefault`, then the branch's tracking remote when it tracks a branch of the same name (as `git push -u` sets up), then `origin` (or `upstream` when there is no `origin`). A same-named branch of the target repository (as `switch-branch.js` tracks) does not count when `origin` is a fork, because `push.js` pushes there. A PR opened from a branch of the target repository itself is therefore not found; pass its number instead. When `origin` is the base repository (a `gh repo fork` setup), the branch's tracking remote is used if it points at a fork. If several open PRs match, the script warns and does not pick one, so pass the PR number explicitly.

To view a specific PR by number, URL, or branch name, optionally in another repository (`-R`; a PR URL selects its repository automatically):

```bash
node ./scripts/view_pr.js 123
node ./scripts/view_pr.js fix/my-branch
node ./scripts/view_pr.js 2725 -R rancher/terraform-provider-rancher2
```

To also list the changed files with per-file additions and deletions (instead of `gh pr view --json files` or `gh pr diff --name-only`), or to get JSON (instead of `gh pr view <n> --json url,title,state,mergeCommit,mergedAt`; the JSON includes `url`, `title`, `state` (`OPEN`, `CLOSED`, or `MERGED`, as in gh), `isDraft`, `createdAt`, `mergedAt`, `mergedBy`, and `mergeCommitSha`):

```bash
node ./scripts/view_pr.js 123 --files
node ./scripts/view_pr.js 2725 --json
```

Related: `read_comments.js <pr>` shows the conversation and review threads (instead of `gh pr view --comments`), and the `github-ci` skill shows the branch's GitHub Actions workflow runs and their logs (`list_runs.js <branch>`, `view_run.js`). It does not cover checks reported by other services.

### 5. Read Comments and Review Threads

To read conversation comments and inline code review comment threads (which will also output thread IDs required for resolving):

```bash
node ./scripts/read_comments.js
```

To read comments for a specific PR, pass the PR number:

```bash
node ./scripts/read_comments.js 123
```

To filter and display only unresolved review threads (excluding already resolved discussions):

```bash
node ./scripts/read_comments.js [pr_number_or_current] --unresolved
```

To output full comments and review thread data in structured JSON format:

```bash
node ./scripts/read_comments.js [pr_number_or_current] --json
```

Unknown flags (e.g. `--unresolved-only`) and more than one PR target are rejected. If the GraphQL review thread query fails, the script prints a warning on stderr and falls back to REST comments, which have no thread IDs and no resolution status (so `--unresolved` cannot filter them). Authentication and permission errors (401/403, `FORBIDDEN`, `UNAUTHORIZED`) are fatal instead of falling back.

### 6. Respond to Comments and Reply to Reviews

- **Reply directly to a code review comment or thread**:
  To post a threaded reply directly to an inline review comment using its comment ID or GraphQL Thread ID (`PRRT_...`, from `read_comments.js`):

  ```bash
  node ./scripts/reply-comment.js <comment_id_or_thread_id> "Your reply text"
  ```

  You can also explicitly pass the PR number (or `current`), or use `-m` / `--body`:

  ```bash
  node ./scripts/reply-comment.js [pr_number_or_current] <comment_id_or_thread_id> [-m "Your reply text"]
  ```

  A PR given after the body must be written as `#123`, a PR URL, or `current`, or passed with `-p`. A trailing bare number stays in the body, so `reply-comment.js 3012345678 Fixed in PR 42` posts "Fixed in PR 42". When the first two arguments are both numbers, they are read as `<pr> <comment_id>` and a trailing `#N` stays in the body, so `reply-comment.js 469 3012345678 Fixed in #470` replies on PR 469. Use `-p` when the body itself is a number. Without a PR target, the script looks up the PR that owns the comment before falling back to the current branch PR. An explicit `-p` target that cannot be resolved is an error.

- **Add general PR comment or reply via respond_comment**:
  - Add general conversation comment:
    ```bash
    node ./scripts/respond_comment.js [pr_number_or_current] general [-m "Your comment text"]
    ```
  - Reply to comment or thread:
    ```bash
    node ./scripts/respond_comment.js [pr_number_or_current] <comment_id_or_thread_id> [-m "Your reply text"]
    ```
  - Target a PR unambiguously with `-p` / `--pr`:
    ```bash
    node ./scripts/respond_comment.js -p <pr_target> [comment_id_or_general] -m "Your comment text"
    ```
  - A bare leading number followed by two or more unquoted words (e.g. `respond_comment.js 5 files changed`) is rejected as ambiguous. Quote the body, write the PR as `#5`, or use `-p` / `-m`. A single argument after a bare number (`respond_comment.js 5 "Looks good"`) is posted on PR #5, since the script cannot see shell quoting.

### 7. Resolve and Unresolve Review Threads

To resolve an inline review thread on GitHub, use either the alphanumeric GraphQL Thread ID (starts with `PRRT_`, found via `read_comments.js`) or any numeric review comment ID within that thread:

```bash
node ./scripts/resolve_comment.js <thread_id_or_comment_id> [pr_number]
```

You can also pass `[pr_number_or_current]` first:

```bash
node ./scripts/resolve_comment.js [pr_number_or_current] <thread_id_or_comment_id>
```

To unresolve a previously resolved thread, pass `--unresolve`:

```bash
node ./scripts/resolve_comment.js <thread_id_or_comment_id> [pr_number] --unresolve
```

Unknown flags such as `--unresolved` or `-u` and extra arguments are rejected, so a typo never resolves a thread you meant to unresolve. For a numeric comment ID without a PR target, the script looks up the PR that owns the comment before falling back to the current branch PR. An explicit `-p` target that cannot be resolved is an error.

### 8. Update PR Title, Description, State, and Draft Status

To edit the title and/or description of a pull request:

```bash
node ./scripts/update_pr.js [pr_number_or_current] "New Title" "New Description Body"
```

You can also use `--title` / `-t`, `--body` / `-b`, and `--state` / `-s` flags to update title, body, or state (`open` or `closed`):

```bash
node ./scripts/update_pr.js [pr_number_or_current] [--title "New Title"] [--body "New Description Body"] [--state open|closed]
```

To read a long description from a file, use `--body-file` / `-F`:

```bash
node ./scripts/update_pr.js [pr_number_or_current] --body-file /tmp/pr-body.md
```

To mark a draft pull request ready for review, or convert an open pull request back to a draft (instead of `gh pr ready` and `gh pr ready --undo`):

```bash
node ./scripts/update_pr.js [pr_number_or_current] --ready
node ./scripts/update_pr.js [pr_number_or_current] --draft
```

`--ready` and `--draft` take no value and cannot be used together. They can be combined with the other flags; the title, body, and state are updated first. When the PR is already in the requested state, the script says so and changes nothing. In this repository, marking a PR ready for review starts the Copilot review, so check its threads afterwards with `remediate_pr.js`.

Unknown flags are rejected instead of being written to the PR (e.g. `update_pr.js 42 --titel X` fails rather than setting the title to `--titel`). Flag values must not look like options; use the `=` form for a value that starts with `-` (e.g. `--title='-x: fix'`). `--state` accepts only `open` or `closed`.

_Note: All commands accepting a `pr_number` also accept full GitHub PR URLs (e.g. `https://github.com/owner/repo/pull/123`). The URL must be anchored (`https://github.com/<owner>/<repo>/pull/<n>`) and its owner/repo must match the target repository; a URL for another repository is an error. Set `GH_REPO` to target a different repository. The scripts in this skill reject unknown options instead of treating them as text._
