# rulecheck

Deterministic, pass/fail static checks of this repository against custom rules. It covers the Go provider
code and the JavaScript tooling, runs in one command, and prints one report.

```sh
make rulecheck            # check; writes rulecheck-report.json (exit 0 pass, 1 fail, 2 usage/config error)
make rulecheck-baseline   # rewrite rulecheck.baseline.json from the current findings
make rulecheck-selftest   # rule fixtures + framework unit tests
node tools/rulecheck/cli.js --help
```

## Rules

| Rule                  | Languages | What it enforces                                                                                                                                                                                            |
| --------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-untested-code`    | JS, Go    | Every function is invoked and every statement executed by at least one test. Measured from real coverage data (`NODE_V8_COVERAGE`, `go test -coverpkg`).                                                    |
| `remote-call-retry`   | JS, Go    | Every remote API call runs inside a callback passed directly to an approved retry helper with exponential backoff (`withRetry` in JS, `internal/retry.Do` in Go).                                           |
| `remote-call-timeout` | JS        | Every child process that reaches the network (`gh`, git network subcommands) is given a finite `timeout` in an options object literal at the call, or goes through a configured `timeoutWrappers` function. |
| `catch-binding`       | JS        | Every `catch` clause binds the error to one identifier (`catch (err)`). Complements the CI product's own regex-based `check-catch.js`, which `.github/ci/run_tests.sh` runs over `.github`.                 |
| `test-size`           | Go        | Tests follow the small/medium/large taxonomy ([test/README.md](../../test/README.md)): untagged tests stay in-process, and tests under `tieredRoots` declare `//go:build medium` or `large`.                |
| `architecture-docs`   | Go        | Every Go package in scope and every direct `go.mod` requirement is named, as a whole path, in `architecture/**/*.md` ([architecture/README.md](../../architecture/README.md)).                              |
| `skill-docs`          | JS        | Every CLI script directly under `.gemini/skills/<skill>/scripts/` is named in that skill's `SKILL.md`, and every skill script path the skill docs name exists.                                              |

## How pass/fail is decided

1. Each rule produces findings: `{rule, file, line, col, symbol, detail, message}`.
2. Findings are compared with the committed baseline `rulecheck.baseline.json` by fingerprint
   `rule|file|symbol|detail`. Line numbers are not part of the fingerprint, so moving code does not churn it.
3. The run **fails** if any of these is true:
   - there is a finding that is not in the baseline (a new violation);
   - a baseline entry no longer occurs (a stale entry: the violation was fixed, so remove it with
     `make rulecheck-baseline`);
   - a rule could not complete. For example, `no-untested-code` refuses to judge coverage from a failing test suite.

Because of the stale check, the baseline works as a ratchet: it can only shrink. Do not add entries to
silence new violations. Fix the code instead.

The report contains no timestamps or absolute paths, and every list in it is sorted, so the same tree always
produces a byte-identical report.

## Configuration

`rulecheck.config.json` (repo root) is deep-merged over the defaults in [lib/config.js](lib/config.js):

- `scopes.js` / `scopes.go`: include and exclude globs (`**/`, `*`, `?`, `{a,b}`) relative to the root.
  The walk never descends into `.git`, `node_modules` or `.venv`, and never follows symlinks (`.agents/` mirrors `.gemini/`).
- `rules.<id>.scope.<lang>`: replaces the scope for one rule. Without it, a rule's exported `defaultScope`
  (if any) is used, then `scopes.<lang>`.
- `rules.<id>.exclude`: adds excludes for one rule.
- `rules.<id>.*`: rule options. See each rule's `DEFAULT_OPTIONS`.

## Adding a rule

1. Create `rules/<id>.js` exporting `id`, `description`, `languages`, and `async check(ctx)`.
   `ctx.files(lang)` gives the in-scope files and `ctx.analyzeJs(file)` gives a cached acorn AST with parents
   and named units. Go rules that need type information belong in the Go engine (`goengine/`, called via
   `ctx.runGoEngine`).
2. Register it in [rules/index.js](rules/index.js).
3. Add fixtures under `testdata/<id>/`: at least one `<lang>-pass*` and one `<lang>-fail*` directory for
   **every** declared language. Each fixture is a scan root with its own optional `rulecheck.config.json`.
   - Mark each line that must produce a finding with `// want: <id>`. Use `// want-above: <id>` on the
     following line where a formatter would move a trailing comment. In Markdown, put the marker in an HTML
     comment (`<!-- // want: <id> -->`); a `// want:` outside an HTML comment is ignored there.
   - The self-test requires the findings to match the annotations exactly. Pass fixtures must have no
     annotations, and fail fixtures must have at least one. A rule that silently stops detecting anything
     therefore fails CI.
   - Go fixtures need a `go.mod`, which may also carry `// want:` annotations. JS coverage fixtures name their tests `*.spec.js`, so the repository's own
     `tools/**/*.test.js` glob does not pick them up.
4. Run `make rulecheck-selftest`, then `make rulecheck-baseline` if the new rule has pre-existing findings.

## Notes and limits

- **JS remote-call detection is pattern-based.** It recognizes:
  - `fetch`;
  - `<client>.rest.<ns>.<method>`, `.request`, `.graphql`, `.paginate` (Octokit and `actions/github-script`);
  - simple-git `git.push/pull/fetch/clone/listRemote`;
  - `exec*`/`spawn*` running `gh` (except `auth token`, `help`, `version`) or `git push/fetch/pull/clone/ls-remote`.
    git global options before the subcommand (`-C`, `--git-dir`, `--no-pager` and the rest) are skipped. After an
    option the rule does not know, or an argument that is not a static string, both the next argument and the
    one after it may be the subcommand, so either one being a network subcommand is reported.

  `.call(...)` and `.apply(...)` on a remote function count as calls to it, with the forwarded arguments.
  `.bind(...)` is reported where the copy is made. A call through an alias (for example
  `const gql = octokit.graphql; gql(...)`) is not detected, but the alias itself is reported (see below). Go
  detection is exact, because it resolves callees with full type information.

- **Octokit's built-in retry is not exponential.** `@octokit/plugin-retry` waits `(retryCount + 1)^2` seconds,
  which is quadratic. Wrap calls in `withRetry` and, when constructing a client that has the plugin, consider
  `retry: { enabled: false }` so retries don't multiply.
- **`withRetry` has one canonical source,** [.github/workflows/scripts/lib/with-retry.js](../../.github/workflows/scripts/lib/with-retry.js),
  with byte-identical copies in `.gemini/skills/{git,github-ci,github-issues,github-pr}/scripts/lib/`. Skills must
  be self-contained, which is why the copies exist. `remote-call-retry` reports a missing or drifted copy.
  `.gemini/` is synced from upstream, so a sync that drops or changes a copy shows up here.
- **With `helperSource` set, the helper is bound to its module, not its name.** A callee counts as the approved helper
  only when it is imported (an alias is fine) from `helperSource` or one of `helperCopies`. A local function,
  variable or parameter named like the helper is reported outside the helper files, because it shadows the real one
  and usually does not retry. Without `helperSource`, any callee with an approved name counts.
- **Remote functions passed around as values are reported.** `const get = octokit.rest.pulls.get`,
  `const { get } = octokit.rest.pulls`, `{ fetch: fetch }` or `run(fetch)` would let a call escape the check, so the
  reference itself is a finding, even inside an approved helper's callback, where it could be stored outside the
  callback (`withRetry(() => { saved = fetch; })`) and called later without a retry. Exempt: arguments of a call that is
  itself remote (`octokit.paginate(octokit.rest.pulls.list)`), the object of a member expression (other than `.bind`),
  and decorating a function in place (`octokit.graphql = wrap(octokit.graphql)`), because callers still use the remote
  name. The check has no scope analysis, so a local variable named `fetch` that is passed as a value is reported too.
  Go reports a sink used as a value the same way: package functions (`get := http.Get`), method values (`c.Do`) and
  method expressions (`(*http.Client).Do`), inside an approved helper's callback too. Go resolves
  names with type information, so a local named like a sink is not reported.
- **The retry policy covers every language; detection does not.** Every remote call retries an explicit list of
  retryable errors with exponential backoff and never waits less than 3 seconds (`withRetry`, `internal/retry.Do`
  and the Python review tool's `review.backoff` all raise shorter delays to 3 seconds). `remote-call-retry` checks
  JS and Go only. Python callers are held to the same policy by code review ([audit/REVIEW_RUBRIC.md](../../audit/REVIEW_RUBRIC.md)).
- **`remote-call-timeout` reuses the child-process detection of `remote-call-retry`.** The same `exec*`/`spawn*` calls
  running `gh` or a git network subcommand are checked, with the same `.call`/`.apply`/`.bind` unwrapping and the same
  `gh` exemptions (`auth token`, `help`, `version` only read local state). A call passes when its options argument is
  an object literal with a `timeout` key, whatever its value (a number, a constant, a variable). The options argument
  is the second argument when that is an object literal (`exec(command, options)`), otherwise the third
  (`execFile(file, args, options)`), as `child_process` reads them. A shell-style call to `exec`, `execSync` or
  `execAsync` reads options only from the second argument, because its third is the callback. A call counts as
  shell-style when its command string carries arguments (`exec('git fetch', ...)`). Its command line is split into
  words with single and double quotes removed, so `exec("git 'fetch' origin")` is a git fetch and a quoted string
  with spaces stays one word; backslash escapes are not interpreted, and `remote-call-retry` still splits at
  whitespace only. One with a bare program, such as
  `exec('git', ['fetch'], options)`, is read as an injected `execFile` (`exec = execFileSync`), argument list
  included. A function in the second position is the callback, so no options are read after it. A variable there is
  taken to be the argument list, as in `exec('gh', args, options)`, so `spawnSync('gh', options, more)` and a
  bare-program `exec` with a callback variable as its second argument are not caught. An object literal elsewhere,
  such as after a callback, is not read. A `timeout` getter, setter or method cannot be checked and is reported. Options the
  rule cannot see (a variable, a call result, a spread argument such as
  `exec('gh', args, ...rest)`) are reported, so pass them as a literal: `{ ...base, timeout: GH_TIMEOUT_MS }` is fine,
  because the spread comes before the visible `timeout` key. A spread or a computed key such as `[key]` after the
  `timeout` key may override it, so `{ timeout: GH_TIMEOUT_MS, ...base }` is reported. When a key repeats, the last
  one counts. A `timeout` that sets no finite timeout is reported too: `0`
  (also `-0`), `null`, `undefined`, `void 0`, and non-finite numbers such as `Infinity` or `1e309`. List a wrapper that
  applies its own default timeout in `rules.remote-call-timeout.js.timeoutWrappers` by its dotted callee name (for
  example `sys.execFileAsync`), and its calls are not checked. Limits: simple-git calls are not checked, because
  simple-git sets its timeout per instance (`simpleGit({ timeout: { block } })`), not at the call. A git call whose
  argument list is not an array literal (`execFileAsync('git', args)`) is not checked either, because the subcommand
  cannot be seen and reporting every such call would also report local commands. Two-word git subcommands such as
  `remote update` and `submodule update` are not detected. Both limits match `remote-call-retry`. Octokit and `fetch`
  are out of scope: Octokit has
  its own request timeout handling (its `request.signal` option takes an `AbortSignal`, such as
  `AbortSignal.timeout(ms)`), and `fetch` takes a `signal` the same way.
- **`no-untested-code` coverage sources.**
  - JS runs the configured `node --test` globs with `NODE_V8_COVERAGE`. Raw V8 ranges map exactly onto AST
    offsets. LCOV does not: it misses uncalled callbacks on covered lines.
  - Go runs `go test ./... -coverpkg=./...`, so cross-package tests count. `go.tags` adds `-tags=...`; this
    repository sets `["medium"]` so the medium-tier OS-client tests count.
  - Both refuse to judge coverage when the tests fail.
- **`test-size` is syntactic.** It parses test files with `go/parser` (no type checking). It resolves package
  calls through each file's imports (aliases and dot imports included), and matches `forbiddenMethods` (`TempDir`,
  `Chdir`) on any receiver. With a dot import such as `import . "os"`, an unqualified `WriteFile(...)` is reported;
  a local function with the same name is reported too, because there is no type information to tell them apart. A file is small when its build constraint can hold with every tier tag false, for some setting of
  the other tags, so `//go:build linux` and `//go:build !windows` are small and `//go:build medium` and
  `//go:build medium && !windows` are not. A constraint with more than 10 other tags is checked as small. Its scope comes from
  `rules.test-size.scope.go` if configured, otherwise from the rule's `defaultScope` (`**/*_test.go`).
- **`skill-docs` decides what a CLI script is from its entry point.**
  - Scope: JS files directly under `<skillsRoot>/<skill>/scripts/` (`skillsRoot` defaults to `.gemini/skills`; `.`
    means the repository root), minus
    the JS scope's excludes, so `scripts/lib/` and tests are skipped.
  - A file is a CLI script when it has a top-level `if` that checks it is the entry point: `isMainModule(import.meta.url)`
    (any receiver), `import.meta.main`, or an `===`/`==` comparison with `import.meta.url` on one side and
    `process.argv` on the other. The check may be combined with other conditions, but a negated one such as
    `!isMainModule(import.meta.url)` does not count. An entry block that
    only calls `printHelp()` belongs to a shared helper (such as `is-main-module.js`), which is not reported.
  - The script's file name must appear as a whole name (`fetch.js.md` does not name `fetch.js`) in the skill's
    `SKILL.md` or in a `references/*.md` file that `SKILL.md` links to (an inline link or a reference definition
    outside fenced code blocks; a bare path in prose does not count). Any mention
    of the script's file name in those docs counts, including one that names another skill's script with the same file name.
  - In the other direction, every `scripts/<name>.js` or `./scripts/<name>.js` in those docs must exist in the skill,
    and every `<dirs>/skills/<skill>/scripts/<name>.js` must exist in `<skillsRoot>/<skill>/scripts/` (so
    `.agents/skills/...` paths count). Each missing script is reported once per document, at its first mention.
  - Markdown fixtures carry their expectations in an HTML comment: `<!-- // want: skill-docs -->`.
