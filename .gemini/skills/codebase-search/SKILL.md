---
name: codebase-search
description: Search for files, search within files, and read the head, tail, or a line range of a file across code, text, documents (PDF, DOCX, EPUB), archives (ZIP, TAR, GZ), and databases (SQLite) using ripgrep-all (rga) and preprocessor tools. Use when finding files by name/glob/extension, searching code and content across the repository, or viewing part of a file instead of find, grep, rg, head, tail, sed -n, or cat piped into any of them.
---

# Codebase Search and Content Inspection Harness

## Overview

The `codebase-search` skill provides standardized, asynchronous Node.js utilities for searching files and searching within file contents across the repository. Powered by `rga` (`ripgrep-all`), it seamlessly searches not only source code and plain text, but also rich document formats (PDFs, Markdown, E-Books, Office documents), compressed archives (ZIP, TAR, GZ), and databases (SQLite).

**Rule:** You should always prefer using the scripts in this skill over running raw shell commands (`find`, `grep`, `egrep`, `fgrep`, `rg`, `rga`, `ag`, `ack`, `locate`, `head`, `tail`, `sed -n`, `awk 'NR...'`) directly to search or view the codebase. Never pipe `cat <file>` into `grep`, `sed`, `head`, or `tail`:

| Instead of                                   | Use                                                         |
| -------------------------------------------- | ----------------------------------------------------------- |
| `cat file \| grep -C 5 "text" \|\| true`     | `grep.js "text" -C 5 path/to/file` (exits 0 on no match)    |
| `cat file \| grep -C 5 "call("`              | `grep.js -F "call(" -C 5 path/to/file` (`-F`: literal text) |
| `cat file \| sed -n '1094,1126p'`            | `read-lines.js path/to/file --lines 1094:1126`              |
| `cat file \| sed -n '/^func A/,/^}/p'`       | `read-lines.js path/to/file --from "^func A" --to "^}"`     |
| `cat file \| head -n 30` / `head -n 30 file` | `read-lines.js path/to/file --head 30`                      |
| `cat file \| tail -n 30` / `tail -n 30 file` | `read-lines.js path/to/file --tail 30`                      |
| `sed -n "$((n-10)),$((n+10))p" file`         | `read-lines.js path/to/file --around n -C 10`               |
| `cat file` (whole text file)                 | `read-lines.js path/to/file` or the native `read_file`      |

## Universal Options & Script Discovery

- **Help Option (`-h`, `--help`)**: Every script in this skill supports `-h` and `--help`. Run any script with `--help` to inspect arguments, options, and examples without opening the file:
  ```bash
  node .gemini/skills/codebase-search/scripts/<script_name>.js --help
  ```
- **Paths are relative to the repository root**: `find-files.js`, `grep.js`, `read-lines.js`, and `extract-text.js` resolve paths against the repository root, not the current directory, so `.` always means the whole repository, even when run from a sub-directory. Paths that escape the repository root are rejected.
- **End of options (`--`)**: Arguments after a bare `--` are treated as positionals, so patterns and paths that start with `-` can be passed. Positional arguments beyond the ones a script accepts are rejected with `Unexpected argument`.
- **Partial errors become warnings**: When `rg`/`rga` exits with an error for some paths (for example an unreadable file or a corrupt archive) but still produced results, `find-files.js` and `grep.js` keep the results and report the errors as warnings, printed to stderr or included as a `warnings` array with `--json`.

## Core Tasks

### 1. Search for Files and Directories (`find-files.js`)

Search for files by name, glob, extension, or relative path across the repository respecting `.gitignore` rules:

```bash
# Find files matching a name pattern or glob
node .gemini/skills/codebase-search/scripts/find-files.js "provider"

# Find files by extension (e.g. all Go files or Markdown files)
node .gemini/skills/codebase-search/scripts/find-files.js -e go
node .gemini/skills/codebase-search/scripts/find-files.js -e md

# Search inside a specific sub-directory
node .gemini/skills/codebase-search/scripts/find-files.js -p "*.tf" internal/

# A lone path-like argument that names an existing directory is used as the search path
node .gemini/skills/codebase-search/scripts/find-files.js internal/provider

# Extensions combined with a glob return only files matching both
node .gemini/skills/codebase-search/scripts/find-files.js -e go -p "*test*"

# Include hidden files or search ignored files
node .gemini/skills/codebase-search/scripts/find-files.js --hidden
node .gemini/skills/codebase-search/scripts/find-files.js --no-ignore

# Limit directory recursion depth
node .gemini/skills/codebase-search/scripts/find-files.js --max-depth 2

# Output results in JSON format
node .gemini/skills/codebase-search/scripts/find-files.js "test" --json
```

### 2. Search Within File Contents Across Formats (`grep.js`)

Search within files across all formats (source code, text, PDFs, DOCX, ZIP, SQLite, etc.) using `rga`:

```bash
# Basic regex or substring search across the workspace
node .gemini/skills/codebase-search/scripts/grep.js "Schema"

# Case-insensitive search
node .gemini/skills/codebase-search/scripts/grep.js -i "terraform"

# Literal string search (no regex escaping required)
node .gemini/skills/codebase-search/scripts/grep.js -F "func (d *LocalDirectory)"

# Whole word search
node .gemini/skills/codebase-search/scripts/grep.js -w "Resource"

# Patterns that start with "-" (via -e/--regexp, or after --)
node .gemini/skills/codebase-search/scripts/grep.js -e "--force" internal/
node .gemini/skills/codebase-search/scripts/grep.js -F -- "-1"

# Scoped to a specific directory or file
node .gemini/skills/codebase-search/scripts/grep.js "Client" internal/provider/

# Filter by file glob or type
node .gemini/skills/codebase-search/scripts/grep.js "Test" -g "*_test.go"
node .gemini/skills/codebase-search/scripts/grep.js "license" -t md

# Include surrounding context lines (before and after)
node .gemini/skills/codebase-search/scripts/grep.js "ValidateConfig" -C 3 internal/

# Search one file with context (replaces `cat file | grep -C 5 "text" || true`).
# Zero matches is exit code 0, so `|| true` is never needed.
node .gemini/skills/codebase-search/scripts/grep.js -F "some text" -C 5 .github/workflows/scripts/report.test.js

# List only files with matches
node .gemini/skills/codebase-search/scripts/grep.js -l "LocalDirectory"

# Count matching lines per file
node .gemini/skills/codebase-search/scripts/grep.js -c "FIXME"

# Output results as structured JSON
node .gemini/skills/codebase-search/scripts/grep.js "NewClient" --json
```

### 3. Read a File, Its Head or Tail, a Line Range, or a Block (`read-lines.js`)

Print a source or text file, or part of it, with line numbers (`  42: text`). Selections are clamped to the file, and a selection past the end of the file prints a note and exits 0. Output is capped at 200 lines and 50000 bytes (`--limit`, `--max-bytes`); when the selection is longer, the output ends with the `--lines` range to continue from. Binary files are rejected with a pointer to `extract-text.js`.

```bash
# A whole file (replaces cat file)
node .gemini/skills/codebase-search/scripts/read-lines.js .github/workflows/release-branch-merge.yml

# First or last lines (replaces head -n / tail -n)
node .gemini/skills/codebase-search/scripts/read-lines.js .github/workflows/scripts/report.test.js --head 30
node .gemini/skills/codebase-search/scripts/read-lines.js .github/workflows/scripts/report.test.js --tail 30

# A line range (replaces sed -n '1094,1126p'); also accepts 1094,1126 / 1094-1126 / 1094: (to end of file)
node .gemini/skills/codebase-search/scripts/read-lines.js .github/workflows/scripts/report.test.js --lines 1094:1126
node .gemini/skills/codebase-search/scripts/read-lines.js go.mod -s 3 -e 10

# Lines around a line number reported by grep.js, a stack trace, or a linter
node .gemini/skills/codebase-search/scripts/read-lines.js internal/provider/provider.go --around 210 -C 10

# The block between two patterns, such as a whole function (replaces sed -n '/start/,/end/p').
# --from and --to are JavaScript regexes; -i ignores case. Without --to, the block runs to the
# end of the file. -F makes BOTH patterns literal, so it cannot be combined with an anchored
# --to such as "^}"; escape regex characters in --from instead (e.g. "Schema\(").
node .gemini/skills/codebase-search/scripts/read-lines.js .github/workflows/scripts/releases.js --from "export async function runRcNotify" --to "^}"
node .gemini/skills/codebase-search/scripts/read-lines.js internal/provider/provider.go --from "func \(p \*FileProvider\) Schema\(" --to "^}"
node .gemini/skills/codebase-search/scripts/read-lines.js CHANGELOG.md -F --from "## [2.4.17]" --to "## [2.4.16]"

# Raw lines without numbers, or structured JSON
node .gemini/skills/codebase-search/scripts/read-lines.js go.mod --head 5 --no-line-numbers
node .gemini/skills/codebase-search/scripts/read-lines.js go.mod --lines 1:5 --json
```

Only one selection mode (`--head`, `--tail`, `--lines`/`-s`/`-e`, `--around`, or `--from`/`--to`) can be used at a time.

### 4. Extract Text from Rich/Compressed Documents (`extract-text.js`)

Extract plain text from supported document formats (PDF, DOCX, EPUB, SQLite, ZIP, etc.) using `rga-preproc`:

```bash
# Extract full text
node .gemini/skills/codebase-search/scripts/extract-text.js path/to/document.pdf

# Extract specific line range (e.g. lines 10 to 50)
node .gemini/skills/codebase-search/scripts/extract-text.js path/to/archive.zip -s 10 -e 50
```

### 5. Interactive Fuzzy Search (`interactive.js`)

In interactive human terminal sessions with a TTY, launch interactive fuzzy search powered by `rga-fzf` / `rga-fzf-open`:

```bash
node .gemini/skills/codebase-search/scripts/interactive.js [initial_query]
```

## Exit Codes

All scripts in this skill adhere to standardized exit codes for reliable programmatic integration:

- **0:** Success. The operation completed normally and valid output was generated (including when zero matches or files were found).
- **1:** Error / Failure. An error occurred during argument parsing, file reading, pattern compilation, or underlying CLI tool execution.
