export const DESTRUCTIVE_BINS = new Set(['rm', 'rmdir', 'shred', 'truncate', 'mv', 'chmod', 'chown', 'eval']);

export const SHELL_WRAPPERS = new Set([
  'command',
  'builtin',
  'exec',
  'sudo',
  'env',
  'nohup',
  'xargs',
  'time',
  'timeout',
  'nice',
  'bash',
  'sh',
  'zsh',
  'dash',
  'ash',
  'fish',
  'ksh',
  'node',
  'python',
  'python2',
  'python3',
  'ruby',
  'perl',
  'find',
  'watch',
  'su',
  'doas',
  'chroot',
  'unshare',
  'screen',
  'tmux',
]);

export const MUTATING_GIT_SUBCOMMANDS = new Set([
  'push',
  'commit',
  'reset',
  'checkout',
  'rebase',
  'clean',
  'restore',
  'add',
  'rm',
  'mv',
  'merge',
  'stash',
  'pull',
  'cherry-pick',
  'switch',
  'apply',
  'revert',
  'bisect',
  'worktree',
  'gc',
  'repack',
  'config',
  'update-ref',
  'symbolic-ref',
]);

export const MUTATING_REMOTE_SUBCOMMANDS = new Set([
  'add',
  'rename',
  'remove',
  'rm',
  'set-head',
  'set-branches',
  'set-url',
  'prune',
  'update',
]);

export const MUTATING_GH_VERBS = new Set([
  'merge',
  'close',
  'create',
  'delete',
  'edit',
  'reopen',
  'comment',
  'review',
  'api',
  'alias',
  'config',
]);

export const GH_FLAGS_CONSUMING_ARG = new Set([
  '-R',
  '--repo',
  '-B',
  '--base',
  '-H',
  '--head',
  '-t',
  '--title',
  '-b',
  '--body',
  '-a',
  '--assignee',
  '-l',
  '--label',
  '-m',
  '--milestone',
  '-p',
  '--project',
  '-r',
  '--reviewer',
  '-F',
  '--body-file',
]);

/** git global flags that consume the following argument (before the subcommand). */
export const GIT_GLOBAL_FLAGS_CONSUMING_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree']);

/**
 * Files and directories that hold secrets. Agents may neither read nor write
 * them, through file tools or shell arguments. Matched against lowercased,
 * normalized paths; patterns match a path segment anywhere, so they apply to
 * `~/`, `$HOME/`, and absolute home directories alike. `.env*` files are
 * handled separately in the engine because `.envrc` is allowed.
 */
export const SECRET_PATH_PATTERNS = [
  /(?:^|\/)\.ssh(?:$|\/)/, // SSH keys, config, and known hosts
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)(?:$|[._-])[^/]*$/, // SSH private (and public) key files anywhere
  /\.(?:pem|p12|pfx)$/, // private keys and certificate bundles
  /(?:^|\/)\.aws(?:$|\/)/, // AWS credentials and config
  /(?:^|\/)\.config\/gh(?:$|\/)/, // GitHub CLI tokens
  /(?:^|\/)\.gnupg(?:$|\/)/, // GPG keyrings
  /(?:^|\/)\.netrc$/,
  /(?:^|\/)\.git-credentials$/,
  /(?:^|\/)\.docker\/config\.json$/,
  /(?:^|\/)\.kube\/config$/,
  /(?:^|\/)\.terraform\.d\/credentials\.tfrc\.json$/,
  /^\/proc\/.*\/environ$/, // another process's environment
];

/**
 * Environment variable names treated as secrets. Reading one (`$NAME`,
 * `${NAME}`) is denied; assigning one (`NAME=value cmd`) is allowed.
 * Covers GITHUB_TOKEN, GH_TOKEN, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN,
 * AWS_ACCESS_KEY_ID, TF_FILE_HMAC_SECRET_KEY, and similar.
 */
export const SECRET_ENV_NAME = /TOKEN|SECRET|PASSW(?:OR)?D|PASSPHRASE|CREDENTIAL|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY/i;

/**
 * Commands that print credentials. A command matches when `bin` is the
 * executable and `sequence` appears, in order and adjacent, among its
 * non-flag arguments. When `flags` is set, one of them must also be present.
 */
export const SECRET_COMMANDS = [
  { bin: 'gh', sequence: ['auth', 'token'] },
  { bin: 'gh', sequence: ['auth', 'status'], flags: ['-t', '--show-token'] },
  { bin: 'aws', sequence: ['configure', 'get'] },
  { bin: 'aws', sequence: ['configure', 'export-credentials'] },
  { bin: 'aws', sequence: ['sts', 'get-session-token'] },
  { bin: 'aws', sequence: ['sts', 'assume-role'] },
  { bin: 'aws', sequence: ['sts', 'get-federation-token'] },
  { bin: 'aws', sequence: ['ecr', 'get-login-password'] },
  { bin: 'aws', sequence: ['secretsmanager', 'get-secret-value'] },
  { bin: 'aws', sequence: ['ssm', 'get-parameter'], flags: ['--with-decryption'] },
  { bin: 'aws', sequence: ['ssm', 'get-parameters'], flags: ['--with-decryption'] },
  { bin: 'git', sequence: ['credential', 'fill'] },
  { bin: 'security', sequence: ['find-generic-password'] },
  { bin: 'security', sequence: ['find-internet-password'] },
  { bin: 'security', sequence: ['dump-keychain'] },
];

/**
 * Raw commands that a repository skill replaces. A command matches when its
 * executable is in `bins`, its leading non-flag arguments equal `sequence`
 * (if set), and the named `when` condition (if set) holds. Mutating git and
 * gh commands are already denied by the `mutating-vcs` rule.
 */
export const SKILL_ALTERNATIVES = [
  { bins: ['gh'], sequence: ['pr'], skill: 'github-pr', scripts: 'find_pr.js, read_comments.js' },
  { bins: ['gh'], sequence: ['search', 'prs'], skill: 'github-pr', scripts: 'find_pr.js' },
  { bins: ['gh'], sequence: ['issue'], skill: 'github-issues', scripts: 'list_issues.js, read_issue.js' },
  { bins: ['gh'], sequence: ['search', 'issues'], skill: 'github-issues', scripts: 'list_issues.js' },
  {
    bins: ['gh'],
    sequence: ['run'],
    skill: 'github-ci',
    scripts: 'list_runs.js, find_failed_runs.js, get_failed_log.js, download_logs.js',
  },
  { bins: ['gh'], sequence: ['workflow'], skill: 'github-ci', scripts: 'list_runs.js' },
  {
    bins: ['git'],
    sequence: ['status'],
    skill: 'git',
    scripts: 'get_files_changed.js, get_modified_paths.js, get_staged_files.js',
  },
  { bins: ['git'], sequence: ['diff'], skill: 'git', scripts: 'get_diff_to_review.js, get_branch_changes.js' },
  { bins: ['git'], sequence: ['log'], skill: 'git', scripts: 'get_commit_log.js, get_commit_files.js' },
  { bins: ['grep', 'egrep', 'fgrep'], when: 'searches-files', skill: 'codebase-search', scripts: 'grep.js' },
  { bins: ['rg', 'rga', 'ag', 'ack'], skill: 'codebase-search', scripts: 'grep.js' },
  { bins: ['find', 'fd', 'locate'], skill: 'codebase-search', scripts: 'find-files.js' },
  { bins: ['ls'], when: 'recursive', skill: 'codebase-search', scripts: 'find-files.js' },
  {
    bins: [
      'eslint',
      'prettier',
      'golangci-lint',
      'cspell',
      'shellcheck',
      'shfmt',
      'markdownlint',
      'markdownlint-cli2',
      'actionlint',
      'gitleaks',
      'gofmt',
    ],
    skill: 'code-validation',
    scripts: 'lint.js, format.js',
  },
];

/** Package runners whose first positional argument is the real tool. */
export const PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'pnpx']);

/** Package managers whose `exec`/`dlx` subcommand runs a tool. */
export const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn']);

/** Package runner flags that consume the following argument. */
export const RUNNER_FLAGS_CONSUMING_ARG = new Set(['-p', '--package', '--prefix', '-c', '--call']);

/** grep flags that consume the following argument. */
export const GREP_FLAGS_CONSUMING_ARG = new Set([
  '--regexp',
  '--file',
  '--max-count',
  '--after-context',
  '--before-context',
  '--context',
  '--include',
  '--exclude',
  '--exclude-dir',
  '--exclude-from',
  '--label',
  '--devices',
  '--directories',
  '--binary-files',
]);

/** grep short flags that consume an argument (attached or following). */
export const GREP_SHORT_FLAGS_CONSUMING_ARG = 'efmABCdD';

/**
 * Deny reasons returned to the agent, keyed by rule id. Each explains what was
 * blocked and what to do instead, so the agent can recover without retrying.
 */
export const RULE_MESSAGES = {
  'command-substitution':
    'Blocked by repository agent policy: command substitution ($(...), backticks, <(...)) cannot be verified. Run the inner command on its own and pass its output literally.',
  'destructive-command':
    'Blocked by repository agent policy: destructive commands (rm, rmdir, mv, chmod, chown, shred, truncate, eval) are not allowed for agents. Use your file editing tools, or ask the operator to perform this change.',
  'mutating-vcs':
    'Blocked by repository agent policy: commands that change git or GitHub state are not allowed directly. Use the git, github-pr, or github-issues skill scripts (.agents/skills/), or ask the operator.',
  'unparseable-command':
    'Blocked by repository agent policy: the command is too deeply nested to verify. Simplify it into separate, unwrapped commands.',
  'secret-path':
    'Blocked by repository agent policy: this path holds secrets (SSH keys, private keys, cloud or GitHub credentials, .env files). Agents must not read or write it; ask the operator if a task needs it.',
  'secret-env':
    'Blocked by repository agent policy: this command would reveal secret environment variables or credentials (e.g. $GITHUB_TOKEN, AWS keys, environment dumps, gh auth token). Skill scripts load credentials themselves; refer to variables by name, never print their values.',
  'skill-alternative':
    'Blocked by repository agent policy: a repository skill replaces this command. Run the named skill script from .agents/skills/<skill>/scripts/ instead.',
  subagent: 'Blocked by repository agent policy: spawning this subagent through a tool call is not allowed.',
  'github-web-fetch':
    'Blocked by repository agent policy: fetch GitHub pull requests and issues with the github-pr or github-issues skill scripts (.agents/skills/) instead of web fetch.',
};

export const TMUX_EXEC_SUBCOMMANDS = new Set([
  'new',
  'new-session',
  'neww',
  'new-window',
  'split',
  'splitw',
  'split-window',
  'run',
  'run-shell',
  'send',
  'send-keys',
  'respawn-pane',
  'respawn-window',
  'pipe-pane',
  'command-prompt',
  'source-file',
]);
