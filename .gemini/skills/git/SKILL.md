---
name: git
description: Execute safe Git operations and workflows including repository status, fetching, non-interactive rebasing with conflict handling, branch creation with fork sync, branch renaming, compliant commits, safe amend with signature and signoff, safe and force-with-lease push operations, reading gitignored files, diff reviews, history, and commit log search (by message, code change with matching diff lines, author, date, or path). Use whenever agents need to interact with git, inspect repository changes, or find when and why something changed.
---

# Git Management and Safe Operations

## Overview

The `git` skill provides a safe, curated, and standardized set of Git utilities for agents written in JavaScript using `simple-git`. It protects against accidental state corruption, prevents commits directly to protected branches (`main`, `master`, any `*/main` or `*/master`, and any remote's default branch), ensures commit messages comply with Conventional Commits and product boundaries, allows amending commits with developer signatures and signoff, allows reading gitignored files (unless excluded by `.aiexclude`), and prevents unintended staging. It also enforces remote safety guardrails (only pushing to personal non-rancher fork remotes like `origin` and strictly blocking pushes to those protected branches or to `rancher/*` repositories).

**Rule:** You should always prefer using the scripts in this skill over running raw, direct `git` commands (such as `git status`, `git diff`, `git log -p | grep`, `git fetch`, `git rebase`, `git branch -m`, `git commit`, `git commit --amend`, `git checkout`, `git push`, etc.) to interact with repository state. The scripts take one call, print plain output with no pager or color codes, never open an editor, and refuse operations that would lose work.

### Instead of → Use

| Instead of                                 | Use                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `git status`                               | `node ./scripts/status.js`                                                  |
| `git fetch origin <branch>`                | `node ./scripts/fetch.js origin <branch>`                                   |
| `git rebase origin/<branch>`               | `node ./scripts/rebase.js origin/<branch> --fetch`                          |
| `git rebase --continue` / `--abort`        | `node ./scripts/rebase.js --continue` / `--abort`                           |
| `git branch -m <new>`                      | `node ./scripts/rename-branch.js <new>`                                     |
| `git push --force-with-lease origin <b>`   | `node ./scripts/push.js -f origin <b>`                                      |
| `git checkout <b>` / `git switch <b>`      | `node ./scripts/switch-branch.js <b>`                                       |
| `git checkout -b <b>`                      | `node ./scripts/create-branch.js <b>`                                       |
| `git switch -c <b> main`                   | `node ./scripts/create-branch.js <b> main`                                  |
| `gh repo sync` / pull upstream + push -f   | `node ./scripts/sync-fork.js [--tags] [--rebase]`                           |
| `git diff` / `git diff --staged`           | `node ./scripts/get_diff_to_review.js [--staged]`                           |
| `git diff main...HEAD`                     | `node ./scripts/get_branch_changes.js`                                      |
| `git add <f>` / `git restore --staged <f>` | `node ./scripts/stage-files.js <f>` / `node ./scripts/unstage-files.js <f>` |
| `git commit -m ...`                        | `node ./scripts/commit.js -m ...`                                           |
| `git log --oneline`                        | `node ./scripts/get_commit_log.js`                                          |
| `git log --grep X` / `git log -S X`        | `node ./scripts/search_commits.js X` / `-S X`                               |
| `git log -p \| grep "X" -B 2 -A 2`         | `node ./scripts/search_commits.js -S "X" --show-matches -C 2`               |
| `git show <sha> --stat`                    | `node ./scripts/get_commit_files.js <sha>`                                  |
| `gh pr view <n>`                           | `view_pr.js <n>` in the `github-pr` skill                                   |

## Universal Options & Script Discovery

- **Help Option (`-h`, `--help`)**: Every script in this skill supports `-h` and `--help`. Whenever you need to discover available arguments, positional parameters, or flags for any script, execute it with `--help` instead of reading the source file:

  ```bash
  node ./scripts/<script_name>.js --help
  ```

## Core Tasks

### 1. Check Workspace and Branch Status

- **Repository Status (replaces `git status`)**: One call shows the current branch, its upstream with ahead/behind counts, any rebase, `git am`, merge, cherry-pick, revert, or bisect in progress, and the conflicted, staged, unstaged, and untracked files, plus the stash count. The stash count needs git 2.35 or later, which reports it in `git status --porcelain=v2 --show-stash`; older git reports 0 stashes (and git before 2.12 rejects `--show-stash` with an unknown-option error). It never takes the index lock, so it is safe to run while another git process is working. Ahead/behind counts are as of the last fetch; run `fetch.js` first for current numbers:

  ```bash
  node ./scripts/status.js [--json]
  ```

- **Working Tree & Branch Status**: View uncommitted changes and list files changed in the current branch compared to the base branch (`main`, `master`, or specified `-b base-branch`):

  ```bash
  node ./scripts/get_files_changed.js [-b base-branch]
  ```

- **List Modified/Untracked Paths**: Get a clean list of explicit file paths that have been modified or are untracked:

  ```bash
  node ./scripts/get_modified_paths.js
  ```

- **Inspect Staged Files in Index**: Inspect what files are currently staged, their stage slot (0 for normal, 1-3 for merge conflicts), and their cached diff status (`A`, `M`, `D`, etc.), or retrieve just file names with `--name-only`:

  ```bash
  node ./scripts/get_staged_files.js [--name-only]
  ```

- **Inspect Files in a Commit**: List all file paths changed, added, or deleted in a specific commit, ref, or HEAD (with seamless root-commit support):

  ```bash
  node ./scripts/get_commit_files.js [commit_or_ref] [--json]
  ```

### 2. Review Detailed Diffs

- **Uncommitted Changes (Staged & Unstaged)**: View a full diff of local changes in the working directory and staging area, optionally filtering by specific files, scoping to `--staged` or `--unstaged`, or requesting a compact summary with `--stat` or `--name-only`:

  ```bash
  node ./scripts/get_diff_to_review.js [--staged|--unstaged] [--stat|--name-only] [file_path...]
  ```

- **Branch Changes**: View all changes introduced in the current branch relative to the base branch (`main`, `master`, or specified `-b base-branch`), optionally filtering by specific files or requesting a compact summary with `--stat` or `--name-only`:

  ```bash
  node ./scripts/get_branch_changes.js [--stat|--name-only] [-b base-branch] [file_path...]
  ```

### 3. Read Files Ignored by .gitignore

To safely read files that are ignored by `.gitignore` (such as plans, reports, or local configurations) while ensuring repository `.aiexclude` privacy boundaries are strictly respected:

```bash
node ./scripts/read-ignored-file.js <file_path> [start_line] [end_line]
```

### 4. Branch Management

- **Create New Branch (with Fork Upstream Sync)**:
  Syncs the local base branch (`main` or `master`) from the upstream remote before creating and checking out a new feature branch. Without an `upstream` remote, when `origin` is a GitHub fork, it first fast-forwards the fork's base branch on GitHub from the repository it was forked from (through `gh`, fast-forward only; it never merges or force-pushes), so the branch does not start from a stale fork. That step is best effort: it is skipped quietly when the parent has no branch of that name, and when `gh` is missing or not logged in, or the fork cannot be fast-forwarded, it prints a warning and continues from `origin`. Fetches retry transient network errors with backoff:

  ```bash
  node ./scripts/create-branch.js <branch-name> [base-branch]
  ```

  Pass the new branch name first, without `-b`: in this script `-b` is short for `--base`.

- **Sync a Fork with Its Parent (replaces `gh repo sync` and "pull upstream, force-push main" scripts)**:
  Asks GitHub (through `gh`) for `origin`'s parent repository, so no `upstream` remote is needed. It fast-forwards the fork's branch on GitHub (default: the parent's default branch), fetches that branch from `origin` without tags, and fast-forwards your local copy of the branch. It never merges, resets, or force-pushes: when the fork's branch has commits the parent does not, it stops with an error and changes nothing. It also refuses to run when `url.*.insteadOf` rewrites `origin` to another repository. `--tags` also copies the parent's tags that the fork lacks and reports tags that differ, without overwriting them or changing your local tags; before any change, it refuses to run when `origin` would push elsewhere or the parent's URL is rewritten. `--rebase` then rebases the current branch onto `origin/<branch>` like `rebase.js` (signed by default; `--no-gpg-sign` opts out). Remote calls retry transient errors with backoff:

  ```bash
  node ./scripts/sync-fork.js [branch] [--tags] [--rebase] [--no-gpg-sign] [--json]
  ```

- **Switch Branch**:
  Safely switches between existing local or remote branches:

  ```bash
  node ./scripts/switch-branch.js <branch-name>
  ```

- **Rename Branch (replaces `git branch -m`)**:
  With one argument the current branch is renamed; with two, `<old-name>` is renamed. It never overwrites an existing branch, refuses to rename a protected branch or to use a protected name (`main`, `master`, any branch whose last segment is `main` or `master` such as `fix/main`, and the default branch of any remote: `origin/HEAD`, `upstream/HEAD`, ...), and validates the new name. The branch keeps its upstream setting; to publish it under the new name run `push.js -u`, or `push.js -u -b <new-name>` when the renamed branch is not checked out (the old remote branch is left in place):

  ```bash
  node ./scripts/rename-branch.js [old-name] <new-name>
  ```

- **Fetch from a Remote (replaces `git fetch`)**:
  Updates remote-tracking branches such as `origin/main` and prints which ones are new, updated, or deleted. Local branches and the working tree are never changed. Branches must be plain names; refspecs such as `main:main` are rejected:

  ```bash
  node ./scripts/fetch.js [remote] [branch...] [--prune] [--json]
  node ./scripts/fetch.js --all [--prune]
  ```

- **Rebase (replaces `git rebase`)**:
  Rebases the current branch non-interactively and never opens an editor. `--fetch` fetches `<remote>/<branch>` first. It refuses to start on a detached HEAD or a protected branch (`main`, `master`, any branch whose last segment is `main` or `master` such as `fix/main`, and the default branch of any remote), with uncommitted changes to tracked files, or while another rebase, `git am`, merge, cherry-pick, revert, or bisect is in progress. `-i` is not supported:

  ```bash
  node ./scripts/rebase.js origin/main --fetch
  node ./scripts/rebase.js --status
  ```

  When it stops on conflicts it exits 1 and lists the conflicted files. Resolve them, then:
  1. Stage the resolved files: `node ./scripts/stage-files.js <file...>`
  2. Continue: `node ./scripts/rebase.js --continue` (or `--skip` to drop the commit, `--abort` to restore the branch). `--skip` refuses when staged changes touch files the stopped commit does not, or when other tracked files have unstaged changes, because skipping would discard them. `--continue` refuses the same staged changes, because they would become part of the rebased commit; unstage them and commit them after the rebase, or pass `--include-staged` when the conflict resolution needs them. Files upstream renamed count under their new names.
  3. Publish the rewritten branch: `node ./scripts/push.js -f` (force-with-lease)

  Rewritten commits are signed by default, like `commit.js`. Pass `--no-gpg-sign` when starting the rebase to opt out; `--continue` and `--skip` keep the choice made at the start.

### 5. Staging and Unstaging Changes

To stage specific modified files while ensuring files blocked by `.aiexclude` cannot be accidentally staged:

```bash
node ./scripts/stage-files.js <file1> [file2...]
```

Paths after `--` are always treated as paths, even when they begin with `-`:

```bash
node ./scripts/stage-files.js -- -odd-name.txt
```

Paths are relative to the current working directory, like `git add`. Duplicate paths are staged once. A path that is missing from disk but tracked in the index is staged as a deletion (index only; nothing on disk is touched). A path that is neither on disk nor in the index is an error.

To stage all modified tracked files (repository-wide, even when run from a subdirectory):

```bash
node ./scripts/stage-files.js --all
```

To stage all modified tracked files and untracked files (excluding gitignored files):

```bash
node ./scripts/stage-files.js --all --include-untracked
```

To unstage specific files from the staging index:

```bash
node ./scripts/unstage-files.js <file1> [file2...]
```

To unstage all staged changes:

```bash
node ./scripts/unstage-files.js --all
```

### 6. Create Compliant Commits

To create a commit that blocks commits to protected branches (`main`, `master`, any branch whose last segment is `main` or `master` such as `fix/main`, and the default branch of any remote), validates against Conventional Commits, verifies product boundary semver rules (changes outside the product roots cannot use `feat` or `!`), and runs spell checks:

```bash
node ./scripts/commit.js -m "fix: your commit message"
```

Commits are signed by default (`-S`, using your git signing configuration). Pass `--no-gpg-sign` to opt out explicitly, for example in a sandbox without a signing key.

`commit.js` needs git 2.28 or later: it lists the staged paths with `git diff --no-relative`, which older git rejects with an unknown-option error.

Message validation runs the repository's `make lint-commit` target when one exists, so the local check matches CI:

- The message is passed in the `COMMIT_MSG` environment variable.
- The staged paths are written NUL-separated, relative to the repository root, to a temporary file passed as `COMMIT_FILES_FILE=<absolute path>`. `AFFECTS_PRODUCT=1` or `NO_AFFECTS_PRODUCT=1` is added when the product impact is known. The command runs from the repository root and the temporary file is deleted afterwards.
- Exit 0 means valid. A non-zero exit means invalid, and the reason is taken from stderr (or stdout).
- Only when `make` is missing or the Makefile has no `lint-commit` target does the script fall back to its built-in checks, with a visible warning that they may not match CI.
- Merge commit subjects (`Merge ...`) skip message validation.

Product roots resolve in this order: `project.productPaths` in `.gemini/settings.json`, then layout detection (top-level directories containing Go sources, excluding tests, examples, docs, and tooling, plus root-level `.go` files such as `main.go`), then the fallback `internal/`. Files matching `project.testFileSuffixes` (default `["_test.go"]`; an empty array disables the exclusion) never count as product changes. To see the roots for the current repository:

```bash
node ./scripts/product-roots.js
```

To create a validated commit and push it to your personal fork remote (`origin`) in a single step:

```bash
node ./scripts/commit.js -m "fix: your commit message" --push
```

### 7. Amend Commit Safely

To safely amend the latest commit with your developer signature (`-s`), validate commit message compliance, or fix the commit message (amending is refused on a detached HEAD and on protected branches: `main`, `master`, any branch whose last segment is `main` or `master`, and the default branch of any remote):

```bash
node ./scripts/amend.js [-m "fix: your updated commit message"]
```

Without `-m`, the existing message is kept verbatim (`--no-edit`), including its body and trailers. The amended commit is signed by default; pass `--no-gpg-sign` to opt out.

To reset commit author identity to match your current git user config:

```bash
node ./scripts/amend.js --reset-author
```

To amend and safely force-push to your personal fork remote (`origin`) with `--force-with-lease`:

```bash
node ./scripts/amend.js [-m "fix: your message"] --push
```

To perform a dry-run check of the amend and push guardrails without modifying repository state:

```bash
node ./scripts/amend.js --dry-run
```

### 8. Push Branch Safely

To safely push local commits on the current branch to your personal fork remote (`origin`) with ancestry and branch guardrails (pushing to a protected branch is refused: `main`, `master`, any branch whose last segment is `main` or `master` such as `fix/main`, and the default branch of any remote):

```bash
node ./scripts/push.js
```

To push a specific branch or target remote:

```bash
node ./scripts/push.js [-r <remote>] [-b <branch>]
```

To safe force-push using `--force-with-lease --force-if-includes` (the remote-tracking ref is not refreshed first, so a push over commits you have not seen is rejected as stale):

```bash
node ./scripts/push.js -f
```

The branch must be a plain branch name. Refspecs (`a:b`), `refs/...` names, and names that `git check-ref-format --branch` rejects are refused.

To set upstream tracking on push:

```bash
node ./scripts/push.js -u
```

To perform a dry-run check without updating the remote:

```bash
node ./scripts/push.js --dry-run
```

### 9. View Commit Log and File History

- **View Recent Commits**: View a concise, color-stripped oneline commit history on the current branch or scoped to a specific file or branch:

  ```bash
  node ./scripts/get_commit_log.js [limit] [-n limit] [-f file] [-b branch] [file_or_branch] [-- file]
  ```

  - A single positional value is treated as a branch if it names a commit, otherwise as a file. Put the file after `--` to skip that check.
  - A value that is both a commit and a tracked path is an error; use `-b` or `--` to say which one you mean.
  - `-b` accepts a branch, tag, or commit SHA.

- **Retrieve Deleted/Historical File Contents**: Retrieve contents of a deleted or historical file from Git history at the latest commit or a specific revision/commit SHA:

  ```bash
  node ./scripts/get_deleted_file.js <file_path> [commit_or_rev]
  ```

### 10. Search Commit History

Use `search_commits.js` to find commits by message, by code they added or removed, by author, by date, or by path. Use it instead of `git log --grep`, `git log -S`, or `git log -G`:

```bash
node ./scripts/search_commits.js [pattern...] [options] [-- path...]
```

At least one search criterion is required; a path counts, so `search_commits.js -- docs/` lists the commits that touched `docs/`. Criteria combine with AND. Multiple message patterns match if any one of them matches, unless you pass `--all-match`. The script needs git 2.28 or later (it passes `--no-relative` to `git log`).

| Goal                                             | Option                                                      |
| ------------------------------------------------ | ----------------------------------------------------------- |
| Commit message (subject or body) matches         | `pattern` positional or `-g, --grep <pattern>` (repeatable) |
| Commit added or removed occurrences of a string  | `-S, --pickaxe <string>`                                    |
| Commit diff adds or removes lines matching regex | `-G, --diff-regex <regex>`                                  |
| Author or committer name or email matches        | `--author <pattern>`, `--committer <pattern>`               |
| Date window                                      | `--since <date>`, `--until <date>`                          |
| Only commits touching paths                      | `-f, --file <path>` (repeatable) or `-- <path...>`          |

Modifiers:

- `-i` makes every pattern case-insensitive. `-F` treats message, author, and committer patterns as literal strings. `-E` treats them as extended regexes.
- `--all-match` requires every message pattern to match. `--invert-grep` returns commits whose message does not match.
- `-b <ref>` searches history reachable from a branch, tag, or SHA instead of `HEAD`. `--all` searches every ref, including remotes (stashes are excluded).
- `-n <count>` limits results (default 20). The output says when the limit was reached.
- `--body` prints full commit bodies, `--files` lists every file each commit changed (even with `-S`/`-G`), and `--json` prints `{ "commits": [...], "moreAvailable": bool }` with full bodies; `moreAvailable` is true when `--limit` cut the results short.
- `-p, --show-matches` (with `-S` or `-G`) prints the changed lines that match in each commit, with file names, line numbers, and diff context. `-C <lines>` sets the context (default 3; `-A`/`-B` are accepted and the larger value is used). Output is capped at 300 diff lines (matches plus context) for the whole search. This replaces `git log -p | grep -C N`.

Examples:

```bash
# When was install-sdk mentioned in a commit message?
node ./scripts/search_commits.js install-sdk

# Which commit introduced or removed a function, and what files did it touch?
node ./scripts/search_commits.js -S parseCommitLogOptions --files

# Show the lines around each change to a string (instead of git log -p | grep -B 2 -A 2)
node ./scripts/search_commits.js -S "Failed to process issue" --show-matches -C 2

# Commits whose message mentions both "fix" and "hook", case-insensitively
node ./scripts/search_commits.js -i --grep fix --grep hook --all-match

# Diff-regex search scoped to a directory
node ./scripts/search_commits.js -G 'func .*Schema\(' -- internal/

# Recent commits by an author, as JSON
node ./scripts/search_commits.js --author alice --since "1 month ago" --json
```

Unknown options, missing values, an unknown ref, or an invalid regex exit non-zero with an error. Patterns and other values are attached to their git flag, and paths are placed after `--`, so a value that starts with `-` is never treated as a git option. A branch name is checked instead: it may not start with `-` and must resolve to a commit.

## Implementation Notes

- Scripts decide whether they run as the entry point with `scripts/is-main-module.js`, which compares real paths, so they work through symlinks and when invoked without the `.js` extension.
