# Portable `.gemini` Agent Platform & Repository Integration Contract

This document defines the operating contract between the `.gemini/` directory and any host repository adopting it.

---

## 1. Overview & Architecture

The `.gemini/` directory is a self-contained, language-agnostic agent orchestration platform. It houses:

- The programmatic developer orchestrator and multi-agent Ralph review loop (`.gemini/tools/orchestrator/`), built on the Gemini CLI SDK.
- The platform sync (`.gemini/tools/sync/`), which installs and updates `.gemini/` in other repositories. See its [README](tools/sync/README.md).
- The model exercise (`.gemini/tools/exercise/`), a cron job that sends one greeting to each Gemini model through the SDK each morning, which starts the daily quota window and checks that every model answers. See its [README](tools/exercise/README.md).
- The bounded local review (`.gemini/tools/review/`), a Python tool on Vertex AI that `make local-review` runs. See its [README](tools/review/README.md).
- Agent command guard for the pre-tool hooks of Gemini CLI, Claude Code, and agy (`.gemini/hooks/block-restricted-commands.mjs`). The first argument names the agent (`claude` or `agy`; no argument is Gemini CLI).
- Specialized skills for git, GitHub PRs, GitHub issues, GitHub Actions CI, code validation, and codebase search (`.gemini/skills/`).
- Autonomous planning agents (`.gemini/agents/`).
- The platform's own use cases as cucumber-js specs (`.gemini/features/`), with its product map (`.gemini/product-map/`) and the `productmap` tool that checks it (`.gemini/tools/productmap/`). See [Product Map and Specs](#product-map-and-specs).
- Self-contained dependency definitions (`.gemini/package.json`).

The platform interacts with the host repository exclusively through standard POSIX and `GNUmakefile` interfaces.

---

## 2. Consolidation & Deletion Instructions for Migrating Repositories

When copying this `.gemini/` directory into a repository that previously used legacy agent scripts or legacy process documentation:

### Safe to Delete from Host Repository

1. `agent-scripts/`: Delete the entire directory. All universal orchestrator tools and libraries now reside under `.gemini/tools/orchestrator/`.
2. `docs/development/`: Delete the entire directory. All legacy development process blueprints, Diátaxis TOML rule books, and documentation created to box agents into multi-step constraints are obsolete. The orchestrator drives agents on single scoped tasks with direct test and linter validation backpressure.
3. Documentation around hooks: Delete all legacy documentation or guides attempting to box agents into manual hook workflows. Enforcer hooks are replaced by single-task orchestrator pipelines.
4. `compile-docs.js` and `docs/docs-compiled.json`: Delete. The orchestrator now injects context and backpressure directly via the Ralph loop without compiling documentation to JSON indexes.
5. Obsolete helper copies: Delete root or `agent-scripts` copies of `update-action-versions.sh`, `update-modules.sh`, `run-in-nix.sh`, and `cleanup-data.js`.
6. Obsolete agent definitions: Delete `.gemini/agents/quality_assurance.toml`. Single-agent QA has been superseded by `runReviewRalphLoop`.
7. Root `package.json` test commands: Remove any `compile-docs.js` invocation from the `"test"` script.
8. `.boilerplate-sync.json`: Delete. Synchronizing individual boilerplate files across repositories is replaced by the self-contained `.gemini/` platform and the automated update script (`gemini-dir-update.js`).

---

## 3. Host Repository Contract (What the Repository Must Provide)

To function with `.gemini/`, the host repository must satisfy four standard contracts:

### C1: `GNUmakefile` Standard Interface

The host repository must provide a `GNUmakefile` (or `Makefile`) implementing these core targets:

- `make build`: Compiles workspace binaries or packages.
- `make test`: Executes the default test harness (e.g. unit tests or full test suite).
- `make lint`: Executes all workspace static analysis tools across all codebase languages.
- `make fmt`: Auto-formats code across all supported formatters.

Optional targets (`test.js` falls back automatically when they are missing; see `test.js --help`):

- `make unit`: Executes unit test suites (falls back to `make test`).
- `make acc`: Executes acceptance or integration test suites (falls back to `make testacc`).
- `make compile`: Compiles both product and test binaries (falls back to `make build`).
- `make test-all`: Executes full test suites across all languages. Without it, `test.js all` runs unit tests plus every Node script suite that has test files.
- `make testaccrelay`: Executes relay/cloud acceptance tests (falls back to `make acc`, then `make testacc`).

### C2: Tooling & Environment Contract

- `.dev/flake.nix` & `.dev/flake.lock`: Must supply `nodejs_24`, `gemini-cli`, `gh`, `git`, `make`, and repository-specific toolchains.
- Node.js 22.15 or newer: 22.15 is the supported minimum, as in the `engines` field of `.gemini/package.json`, because the hook tests use `module.registerHooks`, which Node added in 22.15. The `block-restricted-commands` hook itself checks file-tool globs with `path.matchesGlob`, which Node added in 22.5 (20.17 also has the function through a backport but is not tested). On a Node without it the hook fails closed and denies every wildcard glob (`*`, `?`) it cannot check; literal paths are still checked normally.
- `.envrc`: Must delegate to `.dev/envrc.sh`. The dev shell exports `GEMINI_SYSTEM_MD=.gemini/system.md`, set in `.dev/variables.sh`. Without the dev shell, export `GEMINI_SYSTEM_MD=.gemini/system.md` yourself before starting Gemini CLI, or the project system prompt is not loaded. A `.gemini/.env` file is optional, local only, and gitignored.
- Personal Authentication: Place personal Gemini authentication variables in `~/.config/gemini/default` or `.dev/rc.local.sh`, which are automatically sourced by `.dev/rc.sh`.

### C3: Git and Plan Management Contract

- `plans/current.md`: Must be gitignored. The orchestrator tracks all execution plans and Ralph loop iterations in this file.
- `.gemini/tmp/`: Must be gitignored. All orchestrator logs (`orchestrator.log`) and transient review diffs reside here.
- Canonical Upstream Remote: The canonical upstream repository remote must be named `upstream`. The developer's fork remote must be named `origin`.

### C4: Dependency Setup Contract

To install the orchestrator SDK and dependencies, execute:

```bash
npm --prefix .gemini ci && node .gemini/tools/orchestrator/install-sdk.js
```

The host repository does NOT need to be a Node.js project. Dependencies can be isolated entirely inside `.gemini/node_modules/`.

---

## 4. What `.gemini/` Does NOT Need from the Repository

- No root `package.json` requirement: Non-Node repositories (Go, Rust, Python, C) do not need root Node artifacts.
- No `.github/workflows/scripts/test.sh` or `lint.sh` dependency: The `code-validation` skill calls `make` targets directly.
- No hardcoded product directory assumptions: Product roots resolve from `project.productPaths` in `.gemini/settings.json` first, then from layout detection (every top-level directory containing Go sources, excluding tests, examples, docs, tooling, and vendored code, plus root-level `.go` files), and finally fall back to `internal/`.
- Flexible test boundary detection: Orchestrator test boundary enforcement accepts standard conventions across languages (`*_test.go`, `*.test.*`, `*.spec.*`, `test_*.*`, and test directories), while host test execution delegates to standard make targets (`make test`, `make unit`, `make compile`, `make test-all`).

---

## 5. Execution Reference

> The platform sync (`gemini-dir-update.js`, `npm run update`, and `./gemini-dir-update.js`) and the orchestrator commands (`.gemini/tools/orchestrator/`, `npm run setup`) are developer-only by policy and are meant to be run from a terminal. The `block-restricted-commands` hook enforces part of this policy: it denies running the sync, which overwrites `.gemini/` including the hooks (see [What the block-restricted-commands hook covers](#what-the-block-restricted-commands-hook-covers)). It is a guard against mistakes, not a sandbox. Agents should ask the developer to run these commands rather than try to get around the hook. The hook runs as a Gemini CLI `BeforeTool` hook configured in `.gemini/settings.json` (`node .gemini/hooks/block-restricted-commands.mjs`), a Claude Code `PreToolUse` hook configured in `.claude/settings.json` (with the argument `claude`), and an agy `PreToolUse` hook configured in `.agents/hooks.json` (with the argument `agy`, for every tool). Each agent gets its own answer format: Gemini CLI and agy read `{"decision": ...}`, and Claude Code reads `hookSpecificOutput` on a deny and nothing on an allow. Claude Code tools are checked as their Gemini CLI counterparts (`Bash` as `run_shell_command`, `Glob`, `Grep`, and `WebFetch`), agy's `run_command` and `read_url_content` likewise, and every other tool by the path fields it carries (`PATH_KEYS` in `.gemini/hooks/constants.mjs`). The hook fails closed for every agent: an unknown agent argument (denied, exit code 2, usage on stderr), a payload that is not a JSON object, has no tool name, or has a shell command that is not a string, a crash, and a timeout are all denied. Every deny carries an internal rule id for tests and debugging; the agent sees one reason for every rule, so it cannot learn which rewording would pass.

### What the block-restricted-commands hook covers

#### Denied

- Agent commands and file-tool calls that name a path under `.gemini/hooks/` directly. Agents may read and edit the tools under `.gemini/tools/`. A relative path in a shell command is checked against the tool call's `dir_path`. A shell word is also checked through an option value attached to any letter of a short-option cluster (`-so.env`), the value after each `=` (`make CONFIG=.env`), and the file after each `@` or `<` (`curl -d @.env`, `curl -F f=@.env`).
- Running the platform sync: `gemini-dir-update.js` through `node` or another interpreter, as `./gemini-dir-update.js`, or as `npm run update` (also with `--prefix .gemini`). The sync overwrites `.gemini/`, hooks included, from another checkout, so developers run it from a terminal. Reading, editing, and testing the script (`node --test .../gemini-dir-update.test.js`) are allowed.
- A protected name spelled with a letter that a case-insensitive file system such as macOS APFS folds to ASCII (`.gemini/ſettings.json`, `~/.ßh`, the `ﬁ` and `ﬆ` ligatures), including those letters written as ANSI-C escapes (`$'\305\277'`). The hook folds these letters before it checks anything.
- A file-tool path written the way Gemini CLI also opens it: with a NUL character inside (`.ge\0mini/settings.json`), which the CLI removes, or with its `@file` prefix (`@.env`, `@.gemini/settings.json`), which the CLI drops when no file has the `@` name, or percent-encoded (`.gemini/settings%2Ejson`, `%2Eenv`), which the CLI decodes before it opens the file. Paths and globs are checked as written, without the `@`, and decoded.
- A `replace` call whose relative `file_path` does not exist under the session's working directory (with or without an `@` prefix). Gemini CLI then searches the workspace and edits the one file whose path ends with it, so `settings.json` could edit `.gemini/settings.json`. Give the full path from the repository root (`.gemini/skills/git/SKILL.md`, not `git/SKILL.md`) or an absolute path, and create new files with `write_file`.
- `.env` files, including `.env.local`, `.env-prod`, and `.env_local`. Env templates (`.env.example`, `.env.sample`, `.env.template`, also with `-` or `_` after `.env`) are allowed. In a shell command, any word that names `.env` is denied, even a search pattern or `echo` text (`grep -rn '\.env' internal`, `git check-ignore -v .env`, `echo .env >> .gitignore`), because the hook cannot tell a pattern from a file argument. Use `grep_search` to search for the string and `replace` to edit `.gitignore`.
- The commands listed in `DESTRUCTIVE_BINS` in `.gemini/hooks/constants.mjs`, such as `rm`, `mv`, `chmod`, and `dd`, for any path (`rm -rf node_modules`).
- Git subcommands that change the repository or its config (`git add`, `git commit`, `git stash`, `git checkout -b`). Use the git skill scripts instead.
- Command substitution and process substitution (`echo $(git rev-parse HEAD)`, `` echo `date` ``, `diff <(ls a) <(ls b)`, and the bash 5.3 forms `${ cmd; }` and `${| cmd; }`).
- Shell syntax the hook does not split into commands: unquoted brace expansion (`mkdir -p a/{b,c}`, `for i in {1..3}`, also with a quoted or escaped part such as `{a,' '}`), extglob patterns (`@(x)`, `!(x)`), arithmetic (`$((2*3))`, `((x++))`), `case`, `function`, `coproc`, and function definitions (`f() { ls; }`). Quote the braces, list the words, or run separate commands.
- A path argument under the system directories in `BLACKLIST_PATHS` (`/etc/`, `/private/`, `/var/`, `/usr/`), even for a read (`cat /etc/hosts`, `ls /usr/local/bin`). Assigned values such as `PATH=/usr/local/bin:$PATH` are allowed. This includes the macOS system temp directory (`/var/folders/...`), so skill scripts save files the agent reads under the gitignored `.gemini/tmp/`, and file tool calls in a checkout under one of these directories are denied, so keep the checkout elsewhere.
- The global git config (`~/.gitconfig`, `~/.config/git/config`), assignments of `GIT_ALLOW_PROTOCOL`, `GIT_DIR`, `GIT_COMMON_DIR`, `XDG_CONFIG_HOME`, and `GH_CONFIG_DIR`, and `git --git-dir`, which let a later read-only git command run code.
- Reads of the credential files of common tools (git, gh, AWS, Terraform including the home-directory `~/.terraformrc`, Docker, kubectl, gcloud, npm, pip, GnuPG), the Gemini CLI token files (`oauth_creds.json`, `gemini-credentials.json`, `mcp-oauth-tokens.json`, `a2a-oauth-tokens.json`), `gh auth token`, and keychain reads that print a secret (`security find-generic-password -w`).
- Secret environment variables: expanding a secret-named variable (`$GITHUB_TOKEN`, `${AWS_SECRET_ACCESS_KEY}`; see `SECRET_ENV_NAME` in `.gemini/hooks/constants.mjs`), also inside a nested `bash -c '...'` or a here-document, indirect expansion (`${!name}`, `${!prefix*}`), and commands that print the environment (`env` and `printenv` with no command or name, `printenv GITHUB_TOKEN`, `set`, `export`, `export -p`, `declare -p`, `declare -x`, `launchctl getenv` of a secret name, `ps e`, `ps eww`, `ps -E`). Assigning a secret-named variable (`GITHUB_TOKEN= make test`) and reading other variables (`$HOME`, `printenv PATH`) are allowed.
- Commands that print credentials (`SECRET_COMMANDS` in `.gemini/hooks/constants.mjs`): `gh auth token`, `gh auth status -t`/`--show-token`, `aws configure get`, `aws configure export-credentials`, `aws sts get-session-token`/`assume-role`/`get-federation-token`, `aws ecr get-login-password`, `aws secretsmanager get-secret-value`, `aws ssm get-parameter(s) --with-decryption`, `git credential fill`, and every `security find-generic-password`, `find-internet-password`, and `dump-keychain`.
- Key bundles and process environments: `*.pem`, `*.p12`, and `*.pfx` files, and `/proc/*/environ`.
- The other agents' hook configs: `.claude/settings.json`, `.claude/settings.local.json`, and `.agents/hooks.json` (the `.agents/` mirror is checked as `.gemini/`).
- Inline code passed to `ruby -c` (`ruby -c 'system("...")'`). `ruby -c file.rb` and `node -c file.js` (syntax checks of a file) are allowed.
- Raw commands that a repository skill replaces (`SKILL_ALTERNATIVES` in `.gemini/hooks/constants.mjs`), with a reason that names the skill and its scripts: `git status`, `git diff`, and `git log` (git skill); `grep` on files, `rg`, `ag`, `ack`, `find`, `fd`, `locate`, and `ls -R` (codebase-search); `gh pr` reads and `gh search prs` (github-pr); `gh issue` reads and `gh search issues` (github-issues); `gh run` and `gh workflow` (github-ci); and linters and formatters such as `eslint`, `prettier`, `golangci-lint`, `cspell`, `shellcheck`, `shfmt`, `markdownlint-cli2`, `actionlint`, `gitleaks`, and `gofmt`, also through `npx`, `bunx`, `pnpm exec`, `yarn dlx`, and `npm exec` (code-validation). `grep` that filters piped input (`make test | grep FAIL`) is allowed. The security rules are checked first, so a command that is both unsafe and has a skill is denied as unsafe.
- A `glob`, `grep_search`, or `read_many_files` glob that names one of the sample files in `PROTECTED_GLOB_SAMPLES` (the hook files, `settings.json`, `.env`, `.dev/rc.local.sh`, and similar), even behind a leading wildcard (`**/constants.mjs`, `*/hooks/*`) or with a wildcard inside the name (`.e*v`, `.gemini/hook?/*`). Negated and POSIX bracket classes (`hook[!x]`, `hook[[:alpha:]]`) and extended globs (`@(hooks)`, `settings.!(x)`) are read like the file tools read them. A file-tool call whose glob checks need more than the candidate cap or the time budget is denied, because a hook that times out fails open. A glob that spells the start or the end of a sample name is denied too, so `**/test*` (which matches `test-vectors.json`), `**/*ettings.json`, and `**/.*nv` are denied while `**/*test*`, `**/*settings*`, and `**/*_test.go` are allowed.
- `patch` with an inline diff (a here-document, here-string, or `printf`/`echo` text in the same command) that names a protected file.
- A parameter expansion whose default word, or whose value when the variable is empty, names a protected path (`cat ${x:-.env}`, `cat .e${x}nv`, `cat .e$@nv`, `cat .e$x""nv`; special parameters, array and substring expansions count as possibly empty), and a variable assigned a protected path (`f=.env`, `export f=.env`, `env f=.env`). System directories in values such as `PATH=/usr/local/bin:$PATH` are allowed.
- The real command behind the wrappers listed in `SHELL_WRAPPERS` in `.gemini/hooks/constants.mjs` (such as `env`, `sudo`, `xargs`, `timeout`, and shell or script interpreters), and the commands run by `nix develop -c`, `nix shell -c`, `nix-shell --run`, and `direnv exec`, are checked like any other command. Short-option clusters are read letter by letter, so a value-taking letter inside a cluster (`sudo -Eu root`, `xargs -rn 1`, `env -iS'cmd'`) is found. A wrapper option the hook does not know, or a long option abbreviated the way getopt allows (`timeout --sig KILL 5 ...`), might take the next word as its value, so the command is checked both with and without that word. git long options are matched by any prefix too (`--upl=...` is `--upload-pack=...`). The options that make git run a command (`--upload-pack`, `--receive-pack`, `--exec`, `--open-files-in-pager`, `--extcmd`) are checked on every git subcommand and in every argument position, so a rare harmless word that is a prefix of one, such as `git status --u` (`--untracked-files`) or the pattern in `git grep -e --exec`, is denied too.
- Shells and script runners the hook cannot read (`csh`, `tcsh`, `mksh`, `yash`, `pwsh`, `expect`, `tclsh`, `wish`), `npx -c`/`npm exec -c`, schedulers that run a command later (`at`, `batch`, `crontab`, `launchctl`), bash locale strings (`$"…"`), which a message catalog can translate into any text, and wrappers that start a shell reading stdin when no command follows (`sudo -s`, `sudo -i`, `doas -s`, `su` without `-c`, `chroot DIR`, `unshare`).
- Inline code (`-e`, `-p`, python `-c`) for `node`, `python`, `ruby`, and `perl`, including versioned names such as `python3.12`, `perl5.34`, and `nodejs`.
- An `awk` or `sed` program that names a protected file: an awk string literal (`print > ".gemini/settings.json"`, `getline < ".env"`) or the file of a sed `w`, `r`, or `s///w` command.
- Command substitution inside an array subscript, which bash runs when it reads the subscript (`test -v 'a[$(cmd)]'`, `[[ -v … ]]`, `printf -v`, `unset`, `declare`, `let`, or an assigned value used in `[[ x -eq 0 ]]`), and the callbacks of `compgen -C`, `complete -C`, `mapfile -C`, and `readarray -C`, `compgen -W '$(cmd)'`, `jobs -x cmd`, `enable -f lib.so`, and `fc`, which reruns a history entry that `history -s` can set.
- Any tool call the rules have not finished checking within 3.5 seconds of the hook process starting. The rules run in a worker thread that the hook stops at that point, because Gemini CLI runs the tool when a hook passes its 5 second timeout.

#### Not detected (known gaps)

- The platform sync started another way: a copy or symbolic link of the script under another name, a package script the agent adds, or a script the agent writes that starts the sync. Each can overwrite `.gemini/hooks/` and `settings.json`.
- A copy or extraction into a directory that holds protected files (`cp settings.json .gemini/`, `rsync -a src/ .gemini/`, `tar -xf x.tar -C .gemini`).
- A broad glob or search, including a wildcard over a whole protected name (`read_many_files` with `.gemini/*.json` reads `settings.json`) and a substring glob (`**/*test*`), and a shell search that skips ignore files (`rg --no-ignore`, `rg -uu`, `grep -r TOKEN .`), although `grep_search` with `no_ignore` is denied.
- A shell glob with a wildcard in the protected part of a path. A shell glob is checked only by the path left after removing its wildcards (`cat .en?`, `cat .gemini/set*`). A redirect target and the operands of `tee`, `cp`, `ln`, `install`, and `rsync` are always file names, so their globs are also matched against the protected paths (`echo x > .gemini/s*.json` is denied).
- A diff that `patch` reads from a file (`patch -p1 < fix.diff`).
- A path that `find` or a pipeline assembles at run time (`find .gemini -name settings.json -exec sed -i ... {} +`, `ls .gemini | grep sett | xargs cat`).
- Indirection: a `cd` into `.gemini/` followed by a relative path, a program's own directory option (`git -C .gemini ...`, `make -C .gemini`), a shell alias, a git alias (git ships none, but a user alias such as `co = checkout` runs whatever it names), a variable set by an earlier command, a symbolic link the agent creates into `.gemini/` (`ln -s .gemini g` followed by a write to `g/settings.json`), a `sed` script that runs commands, or an option that makes another program run a command (`ssh -o ProxyCommand=...`, `tar --to-command=...`, bash prompt expansion `${x@P}`).
- Env files named with a suffix (`prod.env`, `app.env`), because a shell word such as `process.env` would then be denied.
- Pattern operators in a parameter expansion (`${x/a/b}`).
- Git subcommands that write objects or files but are not in the mutating list (`git hash-object -w`, `git commit-tree`, `git interpret-trailers --in-place`), and external `git-*` commands the hook does not know (`git crypt unlock`).
- Wrappers not in `SHELL_WRAPPERS` (`arch`, `ssh-agent`, `strace`, `taskset`, `nsenter`, `sandbox-exec`, `systemd-run`), and a `nix develop` or `nix-shell` with no command, which reads stdin.
- Other runners' inline code (`deno eval`, `bun -e`, `php -r`, `lua -e`) and editor commands (`vim -c`, `vim +cmd`, `nvim -c`, `ex -c`, `emacs --eval`).
- A script or Makefile the agent writes and then runs (`bash x.sh`, `node x.js`, `make target`), and edits to repository files that later run or instruct agents (`.envrc`, `.gemini/system.md`). These edits show in the diff for review.
- Writes to the user-level Gemini CLI configuration outside the protected files: extensions (`~/.gemini/extensions/`, which can define MCP server commands and hooks that load at the next start), policies (`~/.gemini/policies/`), and trusted folders (`~/.gemini/trustedFolders.json`; Gemini CLI skips project hooks in an untrusted folder).
- Nested agent CLIs (`gemini`, `claude`), which run their own tools without this hook. Assigning the variables that point a nested `gemini` at other settings (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`, `GEMINI_CLI_HOME`) is denied.
- Edits to `GEMINI.md` context files (`~/.gemini/GEMINI.md` and any in the repository). Gemini CLI saves memories by editing these files, and they load into every later session.
- A `HOME=` override that points a tool at a config the agent wrote outside the protected paths, and a git command run inside a repository the agent wrote outside `.git/` (a bare repository whose `config` sets `core.sshCommand` or `core.pager`, reached through `cd` or `git -C`).
- Other CLIs that print a stored secret (`kubectl config view --raw`, `gcloud auth print-access-token`, `gpg --export-secret-keys`, `docker-credential-*`).

#### Out of scope

- Infrastructure CLIs (`terraform destroy`, `kubectl delete`, `docker rm`). Give agents only credentials for resources they may change.

### Starting the Developer Orchestrator

```bash
node .gemini/tools/orchestrator/orchestrator.js
```

### Updating or Installing the Platform (`gemini-dir-update.js`)

To update or install `.gemini` in any host repository from an up-to-date source location:

```bash
# Direct script invocation
node .gemini/tools/sync/gemini-dir-update.js /path/to/canonical-repo/.gemini

# Via npm script
npm --prefix .gemini run update -- /path/to/canonical-repo/.gemini

# Or via root wrapper script
./gemini-dir-update.js /path/to/canonical-repo/.gemini

# Preview changes without modifying disk
node .gemini/tools/sync/gemini-dir-update.js /path/to/canonical-repo/.gemini --dry-run
```

How the update picks its target and what it removes:

- **First sync after the `tools/` move.** The orchestrator moved from `.gemini/orchestrator/` to `.gemini/tools/orchestrator/`. A target's older copy of the sync expects the old layout and refuses the new source, so run the source's own script the first time: `node /path/to/canonical-repo/.gemini/tools/sync/gemini-dir-update.js /path/to/canonical-repo/.gemini`. The manifest prunes the old `.gemini/orchestrator/` files and the stale `.agents/orchestrator` link.
- **First sync after the sync moved to `tools/sync/`.** The sync moved from `.gemini/tools/orchestrator/gemini-dir-update.js` to `.gemini/tools/sync/gemini-dir-update.js`. A target's older copy writes the root `gemini-dir-update.js` wrapper with the old path, so run the source's own script the first time, as above. It rewrites the wrapper to the new path and the manifest prunes the old copy.

- **Target.** Without `--target`, the target is the Git top-level of the current directory. Under `npm run update` it is the Git top-level of `INIT_CWD`, the directory npm was started from; outside that script `INIT_CWD` is ignored. A trailing `.gemini` is stripped first. The script refuses a default target that has no `.git`, so pass `--target <path>` to install into a directory that is not a repository root.
- **Type changes.** If a file became a directory, or a directory became a file, the old target entry is removed before copying, but only when every file in it is listed in the previous manifest. Otherwise the update stops with an error naming the unmanaged files and changes nothing, so move them by hand and rerun. A target last synced before the manifest existed has no previous manifest, so on its first update every type change stops this way, even for paths that only ever held platform files.
- **Pruning.** Each sync writes `.gemini/.platform-manifest.json` with the files it installed; commit it. The next sync prunes only stale files listed there, then removes directories left empty that held such files. Any other file or empty directory under `.gemini/` belongs to the repository and is kept. The first sync that has no manifest prunes nothing and lists the target-only files it kept, so remove stale platform files from older syncs by hand.
- **Legacy artifacts.** The §2 legacy files are deleted only when the previous manifest records them. The manifest covers only `.gemini/`, so root-level legacy paths such as `agent-scripts/` or `docs/development/` are never deleted automatically. They are logged and listed in `obsoleteKept` for you to remove by hand.
- **`.agents` mirror.** The sync also mirrors the source repository's `.agents/` symlinks, which point into `.gemini/`, so Antigravity (`agy`) finds the same skills. Real files under the target `.agents/` are left untouched, and stale links are pruned.
- **Summary.** The returned summary lists `prunedEntries`, `keptUnmanagedEntries`, `typeConflictsRemoved`, `cleaned` and `obsoleteKept`.

### Running Code Validation Skill

```bash
# Full validation (lint all + test unit)
node .gemini/skills/code-validation/scripts/validate.js

# Linting only (make lint)
node .gemini/skills/code-validation/scripts/lint.js all

# Unit tests only (make unit, falling back to make test)
node .gemini/skills/code-validation/scripts/test.js unit

# Formatting (make fmt)
node .gemini/skills/code-validation/scripts/format.js all
```

### Running Git Operations

```bash
# Repository status: branch, ahead/behind, rebase in progress, conflicted/staged/unstaged files
node .gemini/skills/git/scripts/status.js

# Fetch, then rebase onto a remote branch without an editor; resolve, stage, continue
node .gemini/skills/git/scripts/fetch.js origin main
node .gemini/skills/git/scripts/rebase.js origin/main --fetch
node .gemini/skills/git/scripts/rebase.js --continue

# Rename the current branch (never overwrites an existing branch)
node .gemini/skills/git/scripts/rename-branch.js <new-name>

# Branch creation synced with canonical upstream (instead of git switch -c <branch> main)
node .gemini/skills/git/scripts/create-branch.js <branch-name> main

# Conventional commit with spell-checking and boundary enforcement
node .gemini/skills/git/scripts/commit.js -m "feat: descriptive title"

# Search commit history by message, code change (-S/-G), author, date, or path
node .gemini/skills/git/scripts/search_commits.js -i "install-sdk"
node .gemini/skills/git/scripts/search_commits.js -S parseCommitLogOptions --files
# Show the matching changed lines with context (instead of git log -p | grep -C 2)
node .gemini/skills/git/scripts/search_commits.js -S parseCommitLogOptions --show-matches -C 2

# View a pull request and its changed files (instead of gh pr view)
node .gemini/skills/github-pr/scripts/view_pr.js 123 --files
# Merge details as JSON for a PR in another repository (instead of gh pr view --json ...)
node .gemini/skills/github-pr/scripts/view_pr.js 2725 -R rancher/terraform-provider-rancher2 --json
```

### Running GitHub CI and Issue Operations

```bash
# Recent runs of one workflow (instead of gh run list --workflow ... --repo ...)
node .gemini/skills/github-ci/scripts/list_runs.js -w "Release Branch Merge" -R rancher/terraform-provider-rancher2 -n 3

# A run's jobs and steps, or its logs searched with context (instead of gh run view --log | grep)
node .gemini/skills/github-ci/scripts/view_run.js 48398384061 -R rancher/terraform-provider-rancher2 --grep "Ready for QA" -i -C 5

# An issue as JSON, or with its project Status (instead of gh issue view --json ... / gh api graphql)
node .gemini/skills/github-issues/scripts/read_issue.js 2726 --no-comments --json
node .gemini/skills/github-issues/scripts/read_issue.js 2673 --projects --no-comments

# An organization's projects (instead of gh project list)
node .gemini/skills/github-issues/scripts/list_projects.js --owner rancher

# Any other read-only GraphQL query (instead of gh api graphql; same -f/-F flags, mutations rejected)
node .gemini/skills/github-issues/scripts/graphql_query.js -F owner=rancher -f query='query($owner: String!) { organization(login: $owner) { name } }'
```

The `block-restricted-commands` hook allows read-only `gh` commands and denies ones that change state (for example `gh pr merge` and `gh auth switch`) or write files into the workspace (`gh run download`, `gh release download`). Every `gh api` call is denied, including reads; use `graphql_query.js` or the skill scripts instead. It also denies any top-level `gh` command it does not recognize, because a `gh` alias (the built-in `gh co` runs `gh pr checkout`) or an extension can run anything. The built-in verb aliases `new` (for `create`) and `co` (`gh pr co`) are denied like the verbs they stand for. When a new `gh` release adds a top-level command, add it to `KNOWN_GH_COMMANDS` in `.gemini/hooks/constants.mjs`.

### Running Codebase Search Operations

```bash
# Search for files by pattern or extension
node .gemini/skills/codebase-search/scripts/find-files.js "provider"
node .gemini/skills/codebase-search/scripts/find-files.js -e go internal/

# Search within file contents across formats via rga
node .gemini/skills/codebase-search/scripts/grep.js "Schema" internal/
node .gemini/skills/codebase-search/scripts/grep.js -i "terraform" -g "*.md"

# Read a file, its head, tail, or a line range (instead of cat, or cat | head/tail/sed -n)
node .gemini/skills/codebase-search/scripts/read-lines.js go.mod --head 20
node .gemini/skills/codebase-search/scripts/read-lines.js internal/provider/provider.go --lines 40:80

# Read a whole function, from a start pattern to an end pattern (instead of sed -n '/start/,/end/p')
node .gemini/skills/codebase-search/scripts/read-lines.js internal/provider/provider.go --from "^func \(p \*FileProvider\) Schema" --to "^}"

# Search one file with context (instead of cat file | grep -C 5 "text")
node .gemini/skills/codebase-search/scripts/grep.js -F "Schema(" -C 5 internal/provider/provider.go

# Extract preprocessed text from documents or archives
node .gemini/skills/codebase-search/scripts/extract-text.js path/to/document.pdf
```

### Code Review Prompts

Reusable review guides live in `.gemini/prompts/`. Ask an agent to read one and follow it, or include it in a sub-agent's instructions:

- `review-diff.md`: reviews staged changes by default, or a named branch, base, or commit, using the `git` skill diff scripts.
- `review-directory.md`: reviews all code in a named directory.

Both produce findings grouped by severity (Critical, Major, Minor) with location, issue, and fix, end with the top three priorities, and make no edits until approved.

### Product Map and Specs

The platform describes what it does for its users as use cases, written as Gherkin scenarios in `.gemini/features/*.feature` and run with cucumber-js. Use cases are grouped into features: each feature file is one feature (`@feature:<id>`), each `Rule` in it is one use case (`@usecase:<id>`), and the rule's scenarios are that use case's given/when/then examples. The specs and the map travel with `.gemini/` when it is synced, so a downstream repository gets them too ([ADR 0009](../architecture/adr/0009-self-contained-platform-directories.md) in this repository).

- `.gemini/features/*.feature`: the use cases. Scenarios run the real scripts against a temporary git repository.
- `.gemini/features/steps/`: step definitions. `common.steps.js` holds steps shared by every feature. Each other step file starts with `// product-map: feature.<id>` so the map can tell which tests cover which feature, and `// product-map-tier: medium` because it spawns processes.
- `.gemini/features/support/world.js`: the per-scenario world (temporary repository, git helpers, process runner) and the known-issue filter.
- `.gemini/cucumber.mjs`: the cucumber-js profiles.
- `.gemini/product-map/map.json` and `MATRIX.md`: the product map and its generated coverage matrix. The map has no provider surface, only features ([productmap README](tools/productmap/README.md#maps-without-a-provider)).

A scenario tagged `@known-issue:<id>` describes a defect that is known and not fixed yet. It is skipped by default and listed as a known defect in the matrix. Fixing the defect means removing the tag so the scenario runs with the rest.

```bash
cd .gemini
npm run test:features         # every use case; known issues are skipped
npm run test:features:known   # only the known issues (expected to fail until fixed)
npm run productmap            # regenerate product-map/MATRIX.md
npm run productmap:check      # fail on map findings (such as an uncovered use case) or a stale matrix
```

A host repository can wrap these as `make` targets; this repository uses `make test-features-gemini`, `make productmap-gemini` and `make productmap-gemini-check`.

---

## 6. Migration Checklist for Autonomous Agents

When an agent enters a target repository to complete `.gemini/` consolidation. Step 1 runs the platform sync, which the hook blocks for agents, and step 4 runs an orchestrator script, so ask the developer to run them from a terminal:

- [ ] Step 1 (developer): Run automated installation: `node /path/to/source/.gemini/tools/sync/gemini-dir-update.js /path/to/source/.gemini`.
      _(Automatically synchronizes `.gemini/`, mirrors the `.agents/` symlinks, removes manifest-owned legacy files and reports other legacy artifacts for manual removal, patches `.gitignore`, provisions `plans/`, validates/remediates `GNUmakefile` targets, and builds SDK dependencies)._
- [ ] Step 2: Verify test execution via `node .gemini/skills/code-validation/scripts/test.js unit`.
- [ ] Step 3: Verify static analysis via `node .gemini/skills/code-validation/scripts/lint.js all`.
- [ ] Step 4 (developer): Verify orchestrator dry-run via `node .gemini/tools/orchestrator/inspect-prompts.js`.
