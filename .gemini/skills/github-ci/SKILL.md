---
name: github-ci
description: Inspect, troubleshoot, and resolve GitHub Action workflow failures, and run workflows manually. Use this skill whenever a CI check fails, when you need to list workflow runs (by branch, workflow, or repository), view a run's jobs and steps, grep a run's job logs with context, check failed runs, download job/step logs, search/grep through downloaded log files to identify compilation or testing errors, or dispatch a workflow that has a workflow_dispatch trigger, instead of gh run list, gh run view, gh run view --log piped into grep, or gh workflow run.
---

# GitHub CI / Actions Troubleshooting

## Overview

The `github-ci` skill provides tools to investigate and resolve failed GitHub Action workflow runs using pure JavaScript and the Octokit SDK. It helps you quickly list workflow statuses, isolate failures, parse failed step logs directly, download run logs locally, and search through them for compiler errors, test failures, or syntax issues without leaving the CLI. All scripts automatically provide fallback authentication (`GITHUB_TOKEN` -> default `gh` auth).

**Rule:** You should always use the scripts in this skill instead of running direct `gh` CLI commands when investigating CI failures or fetching workflow logs:

| Instead of                                                      | Use                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------- |
| `gh run list --workflow "<name>" --repo <owner/repo> --limit 3` | `list_runs.js -w "<name>" -R <owner/repo> -n 3`               |
| `gh run list --status failure`                                  | `find_failed_runs.js all` (or `list_runs.js all -s failure`)  |
| `gh run view <id>`                                              | `view_run.js <id\|url>`                                       |
| `gh run view <id> --log \| grep -i "text" -C 5`                 | `view_run.js <id\|url> --grep "text" -i -C 5`                 |
| `gh run view <id> --log-failed`                                 | `view_run.js <id> --failed --log` or `get_failed_log.js <id>` |
| `gh run view <id> --log` saved to files                         | `download_logs.js <id>`                                       |
| `gh workflow run <workflow> --ref <ref> -f key=value`           | `dispatch_workflow.js <workflow> -r <ref> -f key=value --yes` |

Without a branch argument, `list_runs.js` and `find_failed_runs.js` show only runs of the current local branch; pass `all` (or `-b <branch>`) to match `gh run list`, which covers every branch. `download_logs.js` saves job logs only; no script downloads run artifacts, and the `block-restricted-commands` hook denies `gh run download`.

`list_runs.js`, `find_failed_runs.js`, and `view_run.js` accept `-R owner/repo` for another repository and `--json` for structured output. `download_logs.js` also accepts `-R owner/repo`; without a run ID it then downloads the latest failed run on any branch of that repository. For the other scripts, set `GH_REPO=owner/repo`. Unlike `-R`, `GH_REPO` does not change the default branch: with no branch argument the scripts still filter by the local branch name, which usually finds no runs in another repository, so pass a branch (`-b main`) or `all`.

## Universal Options & Environment Variables

- **Help Option (`-h`, `--help`)**: Every script supports `-h` and `--help`. Run any script with `--help` to view parameter syntax, flags, and usage without reading the script file:

  ```bash
  node ./scripts/<script_name>.js --help
  ```

- **Environment Variables**:
  - `GH_REPO` / `GITHUB_REPOSITORY`: Explicit target repository in `owner/repo` format (e.g. `rancher/terraform-provider-file`). Overrides git remote detection.
  - Without them, the repository is detected in this order: the `upstream` remote, the Go workspace path (`.../github.com/<owner>/<repo>`), then the `origin` remote. CI runs live on the upstream repository, so the personal fork is tried last.
  - `GITHUB_TOKEN` / `GH_TOKEN`: GitHub personal access token or app installation token. When omitted, scripts automatically fall back to the token stored in GitHub CLI (`gh auth token`).
  - Verify authentication and repository detection anytime by running:

    ```bash
    node ./scripts/auth.js --help
    ```

## Core Tasks

### 1. List Actions / Workflow Runs

To view the status of recent workflow runs on the current branch (all branches when `-w` or `-R` is given):

```bash
node ./scripts/list_runs.js [-n limit] [--status completed|in_progress|queued]
```

To check runs on a specific branch or across all branches, pass them as arguments:

```bash
node ./scripts/list_runs.js [branch_name_or_all_or_current] [-n limit] [--status status]
```

To list the runs of one workflow (by name, file name, or ID), in another repository, or as JSON (`-w` and `-R` default to all branches; pass a branch to narrow them):

```bash
node ./scripts/list_runs.js -w "Release Branch Merge" -R rancher/terraform-provider-rancher2 -n 3
node ./scripts/list_runs.js -w release.yml -s failure --json
```

### 2. Isolate Failed Runs

To list only failed workflow runs on the current branch (all branches when `-w` or `-R` is given), to find their run IDs:

```bash
node ./scripts/find_failed_runs.js [-n limit] [--status completed|in_progress|queued]
```

To check failed runs on a specific branch or across all branches:

```bash
node ./scripts/find_failed_runs.js [branch_name_or_all_or_current] [-n limit] [--status status]
```

`find_failed_runs.js` accepts the same `-w/--workflow`, `-R/--repo`, and `--json` options as `list_runs.js`.

All run scripts reject unknown flags, options without a value, limits that are not positive integers, and unknown `--status` values (valid values are the lifecycle statuses and run conclusions, e.g. `failure`, `timed_out`, `startup_failure`).

### 3. View a Run, Its Jobs, and Its Logs

To see a run's status, jobs, and failed steps (replaces `gh run view`). The argument is a run ID or a run URL; a URL also sets the repository, a `/job/<id>` URL selects that job (even from an earlier attempt), and an `/attempts/<n>` URL shows that attempt instead of the latest one:

```bash
node ./scripts/view_run.js 48398384061 -R rancher/terraform-provider-rancher2
node ./scripts/view_run.js https://github.com/rancher/terraform-provider-rancher2/actions/runs/48398384061
```

To search the job logs with context instead of piping `gh run view --log` through `grep` (log lines are numbered; `:` marks a match and `-` a context line):

```bash
node ./scripts/view_run.js 48398384061 -R rancher/terraform-provider-rancher2 --grep "Ready for QA" -i -C 5
node ./scripts/view_run.js 48398384061 --grep "##[error]" -F
```

To print the last lines of each job log, optionally only for failed jobs or one job (`-j <name|id>`):

```bash
node ./scripts/view_run.js 48398384061 --failed --log -n 100
node ./scripts/view_run.js 48398384061 -j "unit tests" --log
```

Output is capped at 200 log lines per job (`-n`). Add `--timestamps` to keep GitHub's timestamps, or `--json` for structured output.

### 4. Fetch and Parse Failed Step Logs

To quickly extract and parse the exact failure details and error messages from a failed run without downloading and wading through full logs:

```bash
node ./scripts/get_failed_log.js [-r run_id] [-b branch] [run_id_or_branch]
```

If `run_id_or_branch` is omitted or `current`, it automatically targets the most recent failed workflow run on the current branch. If a branch name is supplied (e.g. `main` or `-b main`), it targets the latest failed run on that branch. When a job's log has expired or is not yet generated, the output says so instead of reporting that no error lines matched.

### 5. Download Job and Step Logs

For in-depth analysis when full log dumps are required, download and extract all job and step logs into a fresh temporary directory (`tmp/ci-logs-<run_id>-XXXXXX` in the `.gemini` directory that holds the skill, which is the repository's gitignored `.gemini/tmp/` for a repository install; the path is printed on completion):

```bash
node ./scripts/download_logs.js [run_id] [--failed-only]
```

If `run_id` is omitted or set to `current`, it automatically targets the most recent failed workflow run on the current branch. You can also specify a custom output directory or download only failed, timed out, cancelled, or in-progress job logs with `--failed-only`:

```bash
node ./scripts/download_logs.js [run_id] [/path/to/directory] [--failed-only]
node ./scripts/download_logs.js -r <run_id> -o <directory> [--failed-only]
node ./scripts/download_logs.js <run_id> -R <owner/repo>   # a run in another repository
```

A positional argument that starts with a digit is read as a run ID, so `123abc` is an error rather than an output directory. Use `-o` or a path containing `/` (e.g. `./2024-logs`) for such directory names. Job file names are capped at 100 characters.

### 6. Search and Grep Logs for Errors

Use the search tool to scan through a downloaded logs folder for error messages, test failures, or exceptions. It uses the same default failure pattern as `get_failed_log.js` (error, fail/failed/failure, exception, fatal, panic, non-zero exit code or status of any width, undefined, cannot find, timed out, `##[error]`):

```bash
node ./scripts/search_logs.js [-n limit] <logs_directory> [regex_pattern]
```

To search for a specific error message or component failure, pass a custom pattern:

```bash
node ./scripts/search_logs.js <logs_directory> "cannot find package"
```

Put `--` before the arguments when the pattern starts with `-`:

```bash
node ./scripts/search_logs.js -- <logs_directory> '--- FAIL'
```

### 7. Dispatch a Workflow Manually

To run a workflow that has a `workflow_dispatch` trigger (replaces `gh workflow run`). The workflow is a name, file name, or ID. Without `--yes` the script only prints a preview: the workflow, the ref, the inputs to send, and the defaults GitHub will apply. Check the preview, then run the same command with `--yes`:

```bash
node ./scripts/dispatch_workflow.js ci.yml -r main -f debug=true
node ./scripts/dispatch_workflow.js ci.yml -r main -f debug=true --yes
```

- The run uses the workflow file **as it is at the ref** (default: the repository's default branch). The ref must exist in the target repository, so a branch that only exists on your fork cannot be dispatched upstream.
- Inputs are checked against the workflow file at that ref before anything is sent: unknown inputs, missing required inputs, and invalid `boolean`, `number`, or `choice` values are errors.
- **Policy:** workflows matching `project.workflowDispatch.deny` in `.gemini/settings.json` (file names, paths, or globs; `*` denies every workflow) are refused on every ref, even for a preview. The check fails closed: when the file cannot be read or the key is missing or malformed, every dispatch is refused. `[]` denies nothing. Agents cannot change this setting, and there is no override flag.
- A dispatch is sent once. Only failures where the request never reached GitHub (connection refused, DNS failure, rate limiting) are retried. After any other error the run may still have started, so check with `list_runs.js -w <workflow>` before trying again.
- On success the script prints the run ID and URL, and the `view_run.js` command to follow it. Add `--json` for structured output and `-R owner/repo` for another repository.
- Exit codes: `0` preview printed or workflow dispatched, `1` error, `2` refused by the policy.
