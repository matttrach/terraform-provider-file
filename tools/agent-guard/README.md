# agent-guard

One policy engine that blocks unwanted agent tool calls (destructive shell commands, git/GitHub mutations, reads of
secret files and environment variables, and commands that have a better skill alternative), wired into the pre-tool
hook of every agent we run locally. Where an agent also supports committed native deny rules, those are configured too,
as a second layer.

The guard restricts what agents **do**, not which parts of the codebase they may change. Agents can read and edit any
repository file, including this guard and the hook configs; human review of the pull request is the safeguard for
changes to the guard itself.

```sh
node --test "tools/agent-guard/tests/*.test.js"                               # engine, hook protocols, config consistency
echo '{"tool_name":"run_shell_command","tool_input":{"command":"git push"}}' | node tools/agent-guard/hook.js gemini
```

## Layout

| File                                                 | Role                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [`engine.js`](engine.js)                             | Pure policy engine. `evaluate(request)` returns `{decision: 'allow'}` or `{decision: 'deny', rule, reason}`. |
| [`constants.js`](constants.js)                       | Rule data: destructive binaries, mutating git/gh subcommands, secrets, skill alternatives, deny messages.    |
| [`adapters.js`](adapters.js)                         | Per-agent translation between hook payloads/responses and the engine's normalized request.                   |
| [`hook.js`](hook.js)                                 | Entry point: `node hook.js <gemini\|claude\|agy>`. Reads stdin, prints the decision, always exits 0.         |
| [`tests/test-vectors.json`](tests/test-vectors.json) | Blocked/allowed commands and paths exercised by `engine.test.js`.                                            |
| [`tests/config.test.js`](tests/config.test.js)       | Fails if a hook is unwired, points at a missing file, or a native deny rule is not enforced by the engine.   |

Normalized request: `{kind: 'shell'|'file'|'web_fetch'|'subagent'|'other', command, paths[], url, prompt}`.

## Wiring per agent

| Agent       | Hook config                                    | Native deny rules                                                                                 |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Gemini CLI  | `.gemini/settings.json` `hooks.BeforeTool`     | None committed. Workspace policies (`.gemini/policies/*.toml`) are disabled in Gemini CLI 0.62.   |
| Claude Code | `.claude/settings.json` `hooks.PreToolUse`     | `.claude/settings.json` `permissions.deny`. Each rule must also be denied by the engine (tested). |
| agy         | `.agents/hooks.json` `PreToolUse`, matcher `*` | None committed. agy permissions live only in user-level settings.                                 |
| Copilot CLI | Not wired. Used only in CI.                    | Pass `--deny-tool` flags in the workflow when needed.                                             |

Protocol differences the adapters handle:

- Gemini: snake_case `tool_name`/`tool_input`; responds `{decision, reason}`; timeout in milliseconds.
- Claude: responds `hookSpecificOutput.permissionDecision: "deny"`; no output means the normal permission flow; timeout
  in seconds.
- agy: camelCase `toolCall.{name,args}`; responds `{decision, reason}`; runs with the `.agents/` directory as cwd, so the
  command path is relative (`../tools/agent-guard/hook.js`); timeout in seconds. Tool names vary across agy releases, so
  every call is inspected and paths are read from a generic key list (`PATH_KEYS`).

## Rules

| Rule id                | Denies                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `command-substitution` | `$(...)`, backticks, `<(...)` / `>(...)`: they hide the real command from static analysis.                         |
| `destructive-command`  | `rm`, `rmdir`, `mv`, `chmod`, `chown`, `shred`, `truncate`, `eval`, including via wrappers, `find -exec`, `xargs`. |
| `mutating-vcs`         | git and gh subcommands that change repository or GitHub state. Use the git/github-\* skill scripts.                |
| `secret-path`          | Reading or writing credential files, by file tool or as a shell argument (see [Secrets](#secrets)).                |
| `secret-env`           | Printing secret environment variables or the whole environment, and commands that print credentials.               |
| `skill-alternative`    | Commands a skill script does better (see [Skill alternatives](#skill-alternatives)).                               |
| `unparseable-command`  | Commands nested too deeply to verify.                                                                              |
| `subagent`             | Gemini `invoke_agent` calls (mapped, but not in the Gemini matcher by default).                                    |
| `github-web-fetch`     | Web fetches of GitHub pull requests and issues. Use the github-pr/github-issues skills.                            |
| `invalid-payload`      | A hook payload that is not valid JSON.                                                                             |

Each deny carries a message from `RULE_MESSAGES` that tells the agent what to do instead. The first matching rule
wins, in the order checked by `evaluate`: command-substitution, unparseable, destructive, mutating-vcs, secret-path,
secret-env, skill-alternative, subagent, github-web-fetch.

### Secrets

- **Files** (`SECRET_PATH_PATTERNS`): `~/.ssh/`, private keys (`id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`, `*.pem`,
  `*.p12`, `*.pfx`), `~/.aws/`, `~/.config/gh/`, `~/.gnupg/`, `.netrc`, `.git-credentials`, `.docker/config.json`,
  `.kube/config`, `.terraform.d/credentials.tfrc.json`, `/proc/*/environ`, and `.env` / `.env.*` (`.envrc` is
  allowed).
- **Environment variables**: any `$NAME` or `${NAME}` whose name matches `SECRET_ENV_NAME` (`TOKEN`, `SECRET`,
  `PASSWORD`, `PASSPHRASE`, `CREDENTIAL`, `PRIVATE_KEY`, `API_KEY`, `ACCESS_KEY`), indirect expansion (`${!...}`),
  `printenv`/`declare -p`/`launchctl getenv` of such a name, and whole-environment dumps (`env`, `printenv`, `set`,
  `export`, `declare`, `typeset`, `ps e` / `ps -E`). `printenv PATH` and `env FOO=1 cmd` are allowed.
- **Credential commands** (`SECRET_COMMANDS`): `gh auth token`, `gh auth status -t`, `aws configure get` /
  `export-credentials`, `aws sts` session and role commands, `aws ecr get-login-password`, `aws secretsmanager
get-secret-value`, `aws ssm get-parameter(s) --with-decryption`, `git credential fill`, and macOS `security`
  keychain reads.

### Skill alternatives

Skill scripts give agents compact, deterministic output and run their tools as child processes, which the hook does not
see. Invoking a skill script (`node .agents/skills/<skill>/scripts/<script>.js`) is always allowed.

| Command                                                                                                                   | Use instead                             |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `gh pr`, `gh search prs`                                                                                                  | github-pr                               |
| `gh issue`, `gh search issues`                                                                                            | github-issues                           |
| `gh run`, `gh workflow`                                                                                                   | github-ci                               |
| `git status`, `git diff`, `git log`                                                                                       | git                                     |
| `grep`/`egrep`/`fgrep` on files or recursive, `rg`, `rga`, `ag`, `ack`                                                    | codebase-search `grep.js`               |
| `find`, `fd`, `locate`, `ls -R`                                                                                           | codebase-search `find-files.js`         |
| `eslint`, `prettier`, `golangci-lint`, `cspell`, `shellcheck`, `shfmt`, `markdownlint`, `actionlint`, `gitleaks`, `gofmt` | code-validation `lint.js` / `format.js` |

Linters are matched directly and through package runners (`npx`, `bunx`, `pnpx`, `npm exec`, `pnpm dlx`, `yarn dlx`).

Allowed on purpose, because no skill covers them: `go test`, `make <target>`, `npm run <script>`, `git show`, `git
blame`, `git rev-parse`, `gh release`, `gh repo`, `gh auth status`, and `grep` reading a pipe (`make test | grep
FAIL`).

## Behavior and trust

- **Fail-closed on bad input, fail-open on crash.** An unparseable payload is denied. An unexpected internal error is
  reported on stderr and the call is allowed, so a guard bug cannot lock up every session.
- **No self-protection.** Agents may read and edit the guard and hook configs, so they can maintain them. Changes reach
  `main` only through a reviewed pull request; reviewers should treat any diff under `tools/agent-guard/`,
  `.gemini/settings.json`, `.claude/settings*.json`, or `.agents/hooks.json` as security-sensitive.
- **Trust.** Gemini CLI and agy only load project hooks in a trusted folder. Gemini also fingerprints project hooks and
  warns when they change.

## Adding a rule

1. Add the data to [`constants.js`](constants.js) and, if needed, a check in `evaluate` in [`engine.js`](engine.js)
   with a new `RULE_MESSAGES` entry.
2. Add blocked and allowed examples to [`tests/test-vectors.json`](tests/test-vectors.json) and assertions in
   [`tests/engine.test.js`](tests/engine.test.js).
3. If Claude Code can express it natively, add it to `permissions.deny` in `.claude/settings.json`; `config.test.js`
   verifies the engine agrees.
4. Run the tests and `make rulecheck` (the guard must stay fully covered).

## Limits

The engine parses command strings; it does not observe execution. Commands run indirectly (a `make` target, a script
file, a program that shells out) are not inspected. Treat the guard as a strong guardrail for agent tool calls, not a
sandbox.

Known limits:

- A program or script started by the agent (`node script.js`, a `make` target) can still read files and print its
  environment; only the command line is checked.
- A secret-looking `$NAME` is denied anywhere in the command, even inside single quotes (for example a grep pattern).
  This fails safe.
- `xargs grep pattern` is allowed, because grep then reads file names from a pipe the engine cannot see.
- Dynamic executables (`$CMD args`) and inline interpreter code (`node -e`, `python -c`, `ruby -e`, `perl -e`) are
  denied as `destructive-command`, because their real behavior cannot be checked. Shell payloads (`bash -c '...'`)
  are parsed and checked like any other command.
