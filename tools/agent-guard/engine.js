/**
 * Agent-agnostic policy engine shared by every agent hook adapter.
 *
 * The engine evaluates a normalized tool call (see adapters.js) and returns a
 * decision. It is pure: no I/O, no network, no clock, so the same input always
 * yields the same decision.
 */

import path from 'node:path';
import {
  DESTRUCTIVE_BINS,
  SHELL_WRAPPERS,
  MUTATING_GIT_SUBCOMMANDS,
  MUTATING_GH_VERBS,
  GH_FLAGS_CONSUMING_ARG,
  GIT_GLOBAL_FLAGS_CONSUMING_ARG,
  SECRET_PATH_PATTERNS,
  SECRET_ENV_NAME,
  SECRET_COMMANDS,
  SKILL_ALTERNATIVES,
  PACKAGE_RUNNERS,
  PACKAGE_MANAGERS,
  RUNNER_FLAGS_CONSUMING_ARG,
  GREP_FLAGS_CONSUMING_ARG,
  GREP_SHORT_FLAGS_CONSUMING_ARG,
  TMUX_EXEC_SUBCOMMANDS,
  MUTATING_REMOTE_SUBCOMMANDS,
  RULE_MESSAGES,
} from './constants.js';

/**
 * Synthetic executable recorded when a wrapper flag or argument names a secret
 * path. It ends parsing of the statement and is reported as `secret-path`.
 */
function secretPathMarker() {
  return { executable: '', baseName: '', args: [], secretPath: true };
}

function isFlagConsumingArg(wrapper, flag) {
  if (wrapper === 'xargs') {
    return (
      flag === '-I' ||
      flag === '-d' ||
      flag === '-E' ||
      flag === '-L' ||
      flag === '-n' ||
      flag === '-s' ||
      flag === '-a' ||
      flag === '-P' ||
      flag === '-R' ||
      flag === '-S' ||
      flag === '--delimiter' ||
      flag === '--max-args' ||
      flag === '--max-procs' ||
      flag === '--max-chars' ||
      flag === '--arg-file' ||
      flag === '--process-slot-var'
    );
  }
  if (wrapper === 'sudo') {
    return (
      flag === '-u' ||
      flag === '-g' ||
      flag === '-C' ||
      flag === '-D' ||
      flag === '-h' ||
      flag === '-p' ||
      flag === '-U' ||
      flag === '-r' ||
      flag === '-t' ||
      flag === '--user' ||
      flag === '--group'
    );
  }
  if (wrapper === 'env') {
    return flag === '-u' || flag === '-C' || flag === '--chdir' || flag === '--unset';
  }
  if (wrapper === 'exec') {
    return flag === '-a';
  }
  if (wrapper === 'timeout') {
    return flag === '-k' || flag === '--kill-after' || flag === '-s' || flag === '--signal';
  }
  if (wrapper === 'nice') {
    return flag === '-n' || flag === '--adjustment';
  }
  if (wrapper === 'time') {
    return flag === '-f' || flag === '--format' || flag === '-o' || flag === '--output';
  }
  if (wrapper === 'watch') {
    return flag === '-n' || flag === '--interval';
  }
  if (wrapper === 'su') {
    return flag === '-s' || flag === '--shell';
  }
  if (wrapper === 'doas') {
    return flag === '-u' || flag === '-a' || flag === '-C';
  }
  if (wrapper === 'chroot') {
    return flag === '--userspec' || flag === '--groups';
  }
  if (wrapper === 'unshare') {
    return (
      flag === '--map-user' ||
      flag === '--map-group' ||
      flag === '--map-users' ||
      flag === '--map-groups' ||
      flag === '-S' ||
      flag === '--setuid' ||
      flag === '-G' ||
      flag === '--setgid' ||
      flag === '-R' ||
      flag === '--root' ||
      flag === '-w' ||
      flag === '--wd'
    );
  }
  if (wrapper === 'screen') {
    return flag === '-c' || flag === '-S' || flag === '-p';
  }
  if (wrapper === 'tmux') {
    return (
      flag === '-c' ||
      flag === '-S' ||
      flag === '-f' ||
      flag === '-L' ||
      flag === '-T' ||
      flag === '-s' ||
      flag === '-n' ||
      flag === '-t' ||
      flag === '-p'
    );
  }
  return false;
}

/**
 * Splits a compound command string into individual statements
 * separated by ;, &&, ||, |, &, or newlines, ignoring separators inside quotes.
 */
function splitStatements(cmdStr) {
  const statements = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escape = false;

  for (let i = 0; i < cmdStr.length; i++) {
    const char = cmdStr[i];

    if (escape) {
      if (char === '\n') {
        escape = false;
        continue;
      }
      current += char;
      escape = false;
      continue;
    }

    if (char === '\\' && !inSingleQuote) {
      escape = true;
      current += char;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      current += char;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      current += char;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote) {
      if (char === '\n' || char === ';') {
        if (current.trim()) {
          statements.push(current.trim());
        }
        current = '';
        continue;
      }
      if (char === '&' || char === '|') {
        if (cmdStr[i + 1] === char) {
          if (current.trim()) {
            statements.push(current.trim());
          }
          current = '';
          i++;
          continue;
        } else {
          if (current.trim()) {
            statements.push(current.trim());
          }
          current = '';
          continue;
        }
      }
    }

    current += char;
  }

  if (current.trim()) {
    statements.push(current.trim());
  }

  return statements;
}

/**
 * Tokenizes a single command statement into words, respecting quotes.
 */
function tokenize(statement) {
  const tokens = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escape = false;

  for (let i = 0; i < statement.length; i++) {
    const char = statement[i];

    if (escape) {
      if (char === '\n') {
        escape = false;
        continue;
      }
      current += char;
      escape = false;
      continue;
    }

    if (char === '\\' && !inSingleQuote) {
      escape = true;
      continue;
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }

    if (!inSingleQuote && !inDoubleQuote) {
      if (char === '{' && statement[i + 1] === '}') {
        current += '{}';
        i++;
        continue;
      }
      if (
        /\s/.test(char) ||
        char === '(' ||
        char === ')' ||
        char === '<' ||
        char === '>' ||
        char === '{' ||
        char === '}' ||
        char === ','
      ) {
        if (current) {
          tokens.push(current);
          current = '';
        }
        continue;
      }
    }

    current += char;
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}

/**
 * Extracts the executable base name and recursively unwraps
 * shell interpreters (-c, -e) and command wrappers (command, sudo, env, etc.).
 * Returns a list of all identified executables to check.
 */
function extractExecutables(tokens, depth = 0) {
  if (depth > 5) {
    throw new Error('Recursion depth exceeded');
  }
  const executables = [];
  let idx = 0;

  while (idx < tokens.length) {
    const token = tokens[idx];

    // Skip environment variable assignments like FOO=bar
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      idx++;
      continue;
    }

    const baseName = path.basename(token).toLowerCase();

    if (baseName.includes('$')) {
      executables.push({ executable: 'rm', baseName: 'rm', args: [] });
      return executables;
    }

    // If it's a wrapper like sudo, env, command, exec, bash -c, etc.
    if (SHELL_WRAPPERS.has(baseName)) {
      executables.push({
        executable: token,
        baseName,
        args: tokens.slice(idx + 1),
      });

      idx++;
      /**
       * Indicates whether a command payload was successfully found and unwrapped
       * from within the current wrapper's arguments. When true, the parser can safely
       * exit the inner argument loop and recursively process the unwrapped payload,
       * preventing the wrapper's own flags from being misidentified as bare executables.
       */
      let payloadFoundInWrapper = false;
      while (idx < tokens.length) {
        const flag = tokens[idx];
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(flag)) {
          idx++;
          continue;
        }
        if (baseName === 'su' && !flag.startsWith('-')) {
          const hasCmdFlag = tokens
            .slice(idx)
            .some((t) => Boolean(t.match(/^-[a-zA-Z]*?c/)) || t === '--command' || t.startsWith('--command='));
          if (hasCmdFlag) {
            idx++;
            continue;
          }
        }
        const isShell =
          baseName === 'bash' ||
          baseName === 'sh' ||
          baseName === 'zsh' ||
          baseName === 'su' ||
          baseName === 'dash' ||
          baseName === 'ash' ||
          baseName === 'fish' ||
          baseName === 'ksh';
        const isNonShellInterpreter =
          baseName === 'node' ||
          baseName === 'python' ||
          baseName === 'python2' ||
          baseName === 'python3' ||
          baseName === 'ruby' ||
          baseName === 'perl';
        const shellClusterMatch = isShell && flag.match(/^-[a-zA-Z]*?c([\s\S]*)$/);
        const isSuCommand = baseName === 'su' && (flag === '--command' || flag.startsWith('--command='));
        const isNonShellEval =
          isNonShellInterpreter &&
          (flag.startsWith('-c') || flag.startsWith('-e') || flag.startsWith('--eval') || flag.startsWith('-p'));
        const isEnvSplit = baseName === 'env' && (flag.startsWith('-S') || flag.startsWith('--split-string'));
        if (Boolean(shellClusterMatch) || isNonShellEval || isEnvSplit || isSuCommand) {
          const isAttached = shellClusterMatch
            ? shellClusterMatch[1].length > 0
            : isEnvSplit
              ? flag !== '-S' && flag !== '--split-string'
              : isSuCommand
                ? flag.startsWith('--command=')
                : flag !== '-c' && flag !== '-e' && flag !== '--eval' && flag !== '-p';
          if (!isAttached) {
            idx++;
          }
          if (idx < tokens.length || isAttached) {
            // For standard sh/bash/zsh/su we try to parse the payload as bash statements
            if (isShell || isEnvSplit || isSuCommand) {
              let payloadText;
              if (isAttached) {
                if (shellClusterMatch) {
                  payloadText = shellClusterMatch[1];
                } else if (flag.startsWith('--split-string=')) {
                  payloadText = flag.slice(15);
                } else if (flag.startsWith('-S')) {
                  payloadText = flag.slice(2);
                } else if (flag.startsWith('--command=')) {
                  payloadText = flag.slice(10);
                } else {
                  payloadText = flag;
                }
              } else {
                payloadText = tokens[idx];
              }
              const payloadStmts = splitStatements(payloadText);
              for (const stmt of payloadStmts) {
                const subExecs = extractExecutables(tokenize(stmt), depth + 1);
                executables.push(...subExecs);
              }
            } else {
              // For non-shell interpreters (node, python, perl, ruby) evaluating
              // arbitrary string payloads is unsafe since we can't parse their AST.
              // We add a synthetic "rm" executable to ensure it is denied.
              executables.push({ executable: 'rm', baseName: 'rm', args: [] });
            }
            payloadFoundInWrapper = true;
          }
          break; // Stop processing flags for this wrapper
        }

        if (baseName === 'tmux' && TMUX_EXEC_SUBCOMMANDS.has(flag)) {
          idx++;
          continue;
        }
        if (baseName === 'find') {
          let findIdx = idx;
          while (findIdx < tokens.length) {
            const fToken = tokens[findIdx];
            if (fToken === '-delete') {
              executables.push({ executable: 'rm', baseName: 'rm', args: [] });
            } else if (fToken === '-exec' || fToken === '-execdir' || fToken === '-ok' || fToken === '-okdir') {
              const terminatorIdx = tokens.slice(findIdx + 1).findIndex((t) => t === ';' || t === '+');
              if (terminatorIdx !== -1) {
                // Ensure we only process the payload up to the terminator
                const subExecs = extractExecutables(tokens.slice(findIdx + 1, findIdx + 1 + terminatorIdx), depth + 1);
                executables.push(...subExecs);
                findIdx += terminatorIdx + 1;
              } else {
                // No terminator found, treat as invalid/denied to prevent payload bypass
                executables.push({
                  executable: 'rm',
                  baseName: 'rm',
                  args: [],
                });
                findIdx = tokens.length;
              }
            }
            findIdx++;
          }
          payloadFoundInWrapper = true;
          break;
        }

        // Check if it's a combined flag and argument, e.g., -Oid_rsa
        // We must check if the flag is a known consuming flag.
        if (flag.startsWith('-')) {
          // 1. Handle explicitly assigned flags like --output=file or -O=file
          if (flag.includes('=')) {
            const assignment = flag.slice(flag.indexOf('=') + 1).replace(/^["']|["']$/g, '');
            const canonicalToken = path.posix.normalize(assignment.replace(/\\/g, '/').toLowerCase());
            if (isSecretPath(canonicalToken)) {
              executables.push(secretPathMarker());
              payloadFoundInWrapper = true;
              break;
            }
            idx++;
            continue;
          }

          // 2. Handle cases like -Oid_rsa where O is the flag and id_rsa is the argument
          // Check if it's a single-letter flag followed by an argument without space
          if (/^-[a-zA-Z](.+)$/.test(flag)) {
            const flagName = flag.slice(0, 2);
            const arg = flag.slice(2).replace(/^["']|["']$/g, '');

            // If the flag is one that consumes an argument, check the argument
            if (isFlagConsumingArg(baseName, flagName)) {
              const canonicalToken = path.posix.normalize(arg.replace(/\\/g, '/').toLowerCase());
              if (isSecretPath(canonicalToken)) {
                executables.push(secretPathMarker());
                payloadFoundInWrapper = true;
                break;
              }
              idx++;
              continue;
            }
          }

          // 3. Handle standard consuming flags with space (idx += 2)
          if (isFlagConsumingArg(baseName, flag)) {
            if (idx + 1 < tokens.length) {
              const arg = tokens[idx + 1].replace(/^["']|["']$/g, '');
              const canonicalToken = path.posix.normalize(arg.replace(/\\/g, '/').toLowerCase());
              if (isSecretPath(canonicalToken)) {
                executables.push(secretPathMarker());
                payloadFoundInWrapper = true;
                break;
              }
            }
            idx += 2;
            continue;
          }

          // Check if it is a flag that consumes argument, if so, we should consume the next token
          // Check if it is a flag that *might* be a blacklist path.
          // This seems to be the problematic part causing false negatives?
          // If flag starts with -, skip it but don't just increment idx once.
          idx++;
          continue;
        }
        if (baseName === 'timeout' || baseName === 'chroot') {
          idx++;
        }
        if (baseName === 'tmux') {
          const remaining = tokens.slice(idx).join(' ');
          const payloadStmts = splitStatements(remaining);
          for (const stmt of payloadStmts) {
            const subExecs = extractExecutables(tokenize(stmt), depth + 1);
            executables.push(...subExecs);
          }
          payloadFoundInWrapper = true;
          break;
        }
        // Reached the wrapped payload's executable (e.g. `rm` in `xargs -I {} rm -rf {}`).
        // Breaking here hands control back to the outer loop, which analyzes this token as
        // the next executable (recursively unwrapping it again if it is itself a wrapper).
        break;
      }

      if (payloadFoundInWrapper) {
        return executables;
      }
      continue; // Continue unwrapping outer shell wrapper
    }

    if (/\s/.test(token)) {
      const subTokens = tokenize(token);
      if (subTokens.length > 0) {
        executables.push(...extractExecutables(subTokens, depth + 1));
        break;
      }
    }

    // Standard executable found
    const args = tokens.slice(idx + 1);
    for (const rawToken of args) {
      let argToken = rawToken;
      if (argToken.startsWith('-')) {
        if (argToken.includes('=')) {
          argToken = argToken.slice(argToken.indexOf('=') + 1).replace(/^["']|["']$/g, '');
        } else if (/^-[a-zA-Z](.+)$/.test(argToken)) {
          const candidate = argToken.slice(2).replace(/^["']|["']$/g, '');
          const candidateNormalized = path.posix.normalize(candidate.replace(/\\/g, '/').toLowerCase());
          if (isSecretPath(candidateNormalized)) {
            argToken = candidate;
          } else {
            continue;
          }
        } else {
          continue;
        }
      }
      if (!argToken || argToken.startsWith('-')) {
        continue;
      }
      const canonicalToken = path.posix.normalize(argToken.replace(/\\/g, '/').toLowerCase());
      if (isSecretPath(canonicalToken)) {
        executables.push(secretPathMarker());
        return executables;
      }
    }

    executables.push({
      executable: token,
      baseName,
      args,
    });
    break;
  }

  return executables;
}

/**
 * Parses every statement of a shell command into its executables. Returns
 * `{ statements }` (one executable list per statement), or `{ error }` when a
 * statement cannot be parsed (e.g. recursion depth exceeded), so the caller
 * can fail closed.
 */
function parseCommand(cmdStr) {
  try {
    return { statements: splitStatements(cmdStr).map((stmt) => extractExecutables(tokenize(stmt))) };
  } catch (err) {
    return { error: err };
  }
}

function isStatementDestructive(execs) {
  return execs.some((exec) => DESTRUCTIVE_BINS.has(exec.baseName));
}

function isStatementMutatingGit(execs) {
  for (const { baseName, args } of execs) {
    if (baseName !== 'git' && baseName !== 'gh') {
      continue;
    }

    if (baseName === 'gh') {
      let ghIdx = 0;
      while (ghIdx < args.length) {
        const arg = args[ghIdx];
        if (GH_FLAGS_CONSUMING_ARG.has(arg)) {
          ghIdx += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          ghIdx++;
          continue;
        }
        const verb = arg.toLowerCase();
        if (verb.includes('$') || MUTATING_GH_VERBS.has(verb) || MUTATING_GIT_SUBCOMMANDS.has(verb)) {
          return true;
        }
        ghIdx++;
      }
      continue;
    }

    let subCmdIdx = 0;
    while (subCmdIdx < args.length) {
      const arg = args[subCmdIdx];
      if (GIT_GLOBAL_FLAGS_CONSUMING_ARG.has(arg)) {
        subCmdIdx += 2;
        continue;
      }
      if (arg.startsWith('-')) {
        subCmdIdx++;
        continue;
      }
      break;
    }

    if (subCmdIdx < args.length) {
      const subCmd = args[subCmdIdx].toLowerCase();

      if (subCmd === 'config') {
        const subArgs = args.slice(subCmdIdx + 1);
        const isQuery = subArgs.some(
          (a) => a === '-l' || a === '--list' || a === '--get' || a === '--get-all' || a === '--get-regexp',
        );
        if (!isQuery) {
          return true;
        }
      } else if (subCmd === 'remote') {
        const subArgs = args.slice(subCmdIdx + 1);
        const firstNonFlag = subArgs.find((a) => !a.startsWith('-'));
        if (firstNonFlag && MUTATING_REMOTE_SUBCOMMANDS.has(firstNonFlag.toLowerCase())) {
          return true;
        }
      } else if (subCmd.includes('$') || MUTATING_GIT_SUBCOMMANDS.has(subCmd)) {
        return true;
      }

      if (subCmd === 'branch') {
        const subArgs = args.slice(subCmdIdx + 1);
        if (
          subArgs.some(
            (a) =>
              a === '-d' ||
              a === '-D' ||
              a === '--delete' ||
              a.startsWith('-d') ||
              a.startsWith('-D') ||
              a === '-m' ||
              a === '-M' ||
              a === '--move' ||
              a.startsWith('-m') ||
              a.startsWith('-M') ||
              a === '-c' ||
              a === '-C' ||
              a === '--copy' ||
              a.startsWith('-c') ||
              a.startsWith('-C') ||
              a === '-u' ||
              a === '--set-upstream-to' ||
              a.startsWith('--set-upstream-to=') ||
              a === '--unset-upstream' ||
              a === '--edit-description' ||
              a === '-f' ||
              a === '--force',
          )
        ) {
          return true;
        }

        // Only the long form counts as an explicit listing. `-l` means `--list` on git 2.20+,
        // but on older git it meant `--create-reflog`, so `git branch -l <name>` created a
        // branch. The ambiguous short form with a positional is denied (fail-safe); a bare
        // `git branch -l` has no positional and stays allowed, as does `--list <pattern>`.
        const hasExplicitList = subArgs.some((a) => a === '--list' || a.startsWith('--list='));
        const BRANCH_OPTION_WITH_ARG = new Set([
          '--sort',
          '--format',
          '--points-at',
          '--merged',
          '--no-merged',
          '--contains',
          '--no-contains',
          '--abbrev',
        ]);
        let hasPositional = false;
        for (let i = 0; i < subArgs.length; i++) {
          const arg = subArgs[i];
          if (arg.startsWith('-')) {
            if (BRANCH_OPTION_WITH_ARG.has(arg)) {
              i++;
            }
            continue;
          }
          hasPositional = true;
          break;
        }

        if (hasPositional && !hasExplicitList) {
          return true;
        }
      }
      if (subCmd === 'tag') {
        const subArgs = args.slice(subCmdIdx + 1);
        if (
          subArgs.some(
            (a) =>
              a === '-d' ||
              a === '-D' ||
              a === '--delete' ||
              a.startsWith('-d') ||
              a.startsWith('-D') ||
              a === '-a' ||
              a === '-s' ||
              a === '-f' ||
              a === '--force',
          )
        ) {
          return true;
        }
        const isList = subArgs.some((a) => a === '-l' || a === '--list');
        if (!isList && subArgs.some((a) => !a.startsWith('-'))) {
          return true;
        }
      }
    }
  }
  return false;
}

const ALLOWED_ENV_FILES = new Set(['.envrc']);

/**
 * Returns true when a lowercased path names a secret file or directory
 * (see SECRET_PATH_PATTERNS), or a `.env*` file other than `.envrc`.
 */
function isSecretPath(target) {
  if (!target) {
    return false;
  }
  const canonicalTarget = path.posix.normalize(target);
  if (SECRET_PATH_PATTERNS.some((pattern) => pattern.test(canonicalTarget))) {
    return true;
  }
  // Check for ".env" as an exact filename or path segment (e.g. .env, dir/.env, .env/file, .env.local).
  if (/(?:^|\/)\.env(?:\.[^/]*|-[^/]*)*(?:$|\/)/.test(canonicalTarget)) {
    if (ALLOWED_ENV_FILES.has(path.basename(canonicalTarget))) {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Returns true when the command contains a command substitution (`$(...)`,
 * backticks, or process substitution `<(...)` / `>(...)`) outside single
 * quotes. Substitutions hide the real command from static analysis.
 */
function hasCommandSubstitution(cmdStr) {
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let escape = false;
  for (let i = 0; i < cmdStr.length; i++) {
    const char = cmdStr[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (char === '\\' && !inSingleQuote) {
      escape = true;
      continue;
    }
    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote;
      continue;
    }
    if (!inSingleQuote) {
      if (char === '`') {
        return true;
      }
      if ((char === '$' || char === '<' || char === '>') && cmdStr[i + 1] === '(') {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true when any executable or argument of the parsed command names a
 * secret path.
 */
function touchesSecretPath(execs) {
  for (const exec of execs) {
    if (exec.secretPath) {
      return true;
    }
    const canonicalExec = path.posix.normalize(exec.executable.replace(/\\/g, '/').toLowerCase());
    if (isSecretPath(canonicalExec)) {
      return true;
    }
    for (const rawArg of exec.args) {
      let arg = rawArg;
      if (arg.startsWith('-')) {
        if (arg.includes('=')) {
          arg = arg.slice(arg.indexOf('=') + 1).replace(/^["']|["']$/g, '');
        } else if (/^-[a-zA-Z](.+)$/.test(arg)) {
          const candidate = arg.slice(2).replace(/^["']|["']$/g, '');
          const candidateNormalized = path.posix.normalize(candidate.replace(/\\/g, '/').toLowerCase());
          if (isSecretPath(candidateNormalized)) {
            arg = candidate;
          } else {
            continue;
          }
        } else {
          continue;
        }
      }
      if (!arg || arg.startsWith('-')) {
        continue;
      }
      const canonicalArg = path.posix.normalize(arg.replace(/\\/g, '/').toLowerCase());
      if (isSecretPath(canonicalArg)) {
        return true;
      }
    }
  }
  return false;
}

function deny(rule, detail) {
  const reason = detail ? `${RULE_MESSAGES[rule]} (${detail})` : RULE_MESSAGES[rule];
  return { decision: 'deny', rule, reason };
}

/**
 * Returns the lowercased non-flag arguments of a command. For git and gh, the
 * values of global flags that take an argument are skipped too.
 */
function positionalArgs(baseName, args) {
  const consuming =
    baseName === 'gh' ? GH_FLAGS_CONSUMING_ARG : baseName === 'git' ? GIT_GLOBAL_FLAGS_CONSUMING_ARG : undefined;
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('-')) {
      if (consuming?.has(arg)) {
        i++;
      }
      continue;
    }
    positionals.push(arg.toLowerCase());
  }
  return positionals;
}

/**
 * Returns true when `sequence` appears in `list` at the start, or, when
 * `anywhere` is set, at any position.
 */
function hasSequence(list, sequence, anywhere) {
  const lastStart = anywhere ? list.length - sequence.length : 0;
  for (let start = 0; start <= lastStart; start++) {
    if (sequence.every((word, i) => list[start + i] === word)) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the tool a command really runs: `npx eslint .` and
 * `pnpm exec eslint .` run `eslint` with the arguments that follow it.
 */
function resolveTool({ baseName, args }) {
  let rest = args;
  if (PACKAGE_MANAGERS.has(baseName)) {
    const subIdx = rest.findIndex((arg) => !arg.startsWith('-'));
    if (subIdx === -1 || (rest[subIdx] !== 'exec' && rest[subIdx] !== 'dlx')) {
      return { tool: baseName, args };
    }
    rest = rest.slice(subIdx + 1);
  } else if (!PACKAGE_RUNNERS.has(baseName)) {
    return { tool: baseName, args };
  }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('-')) {
      if (RUNNER_FLAGS_CONSUMING_ARG.has(arg)) {
        i++;
      }
      continue;
    }
    // Strip a version suffix: `eslint@9` and `@scope/pkg@1` run `eslint` and `pkg`.
    return { tool: path.basename(arg).toLowerCase().replace(/@.*$/, ''), args: rest.slice(i + 1) };
  }
  return { tool: baseName, args };
}

/**
 * Returns true when grep is pointed at files or directories (recursive, or
 * given file operands) rather than filtering piped input.
 */
function grepSearchesFiles(args) {
  let patternFromFlag = false;
  let operands = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      operands += args.length - i - 1;
      break;
    }
    if (arg === '-') {
      continue; // explicit stdin
    }
    if (arg.startsWith('--')) {
      const name = arg.split('=')[0];
      if (name === '--recursive' || name === '--dereference-recursive') {
        return true;
      }
      patternFromFlag ||= name === '--regexp' || name === '--file';
      if (!arg.includes('=') && GREP_FLAGS_CONSUMING_ARG.has(name)) {
        i++;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j];
        if (flag === 'r' || flag === 'R') {
          return true;
        }
        if (GREP_SHORT_FLAGS_CONSUMING_ARG.includes(flag)) {
          patternFromFlag ||= flag === 'e' || flag === 'f';
          if (j === arg.length - 1) {
            i++; // the value is the next argument
          }
          break;
        }
      }
      continue;
    }
    operands++;
  }
  return operands > (patternFromFlag ? 0 : 1);
}

/** Conditions referenced by SKILL_ALTERNATIVES `when` keys. */
const SKILL_CONDITIONS = {
  'searches-files': grepSearchesFiles,
  recursive: (args) => args.some((arg) => arg === '--recursive' || /^-[a-zA-Z]*R/.test(arg)),
};

/** Returns the SKILL_ALTERNATIVES entry that replaces a parsed command, if any. */
function findSkillAlternative(execs) {
  for (const exec of execs) {
    const { tool, args } = resolveTool(exec);
    const alternative = SKILL_ALTERNATIVES.find(
      (alt) =>
        alt.bins.includes(tool) &&
        (!alt.sequence || hasSequence(positionalArgs(tool, args), alt.sequence, false)) &&
        (!alt.when || SKILL_CONDITIONS[alt.when](args)),
    );
    if (alternative) {
      return alternative;
    }
  }
  return undefined;
}

function isSecretName(name) {
  return SECRET_ENV_NAME.test(name);
}

/**
 * Returns true when the command string expands a secret-named variable
 * (`$GITHUB_TOKEN`, `${AWS_SECRET_ACCESS_KEY}`) or uses indirect expansion
 * (`${!name}`, `${!prefix*}`), which hides the variable being read. Quotes
 * are ignored on purpose: nested `bash -c '...'` payloads expand later.
 */
function readsSecretVariable(cmdStr) {
  if (cmdStr.includes('${!')) {
    return true;
  }
  return Array.from(cmdStr.matchAll(/\$\{?([A-Za-z_]\w*)/g)).some((match) => isSecretName(match[1]));
}

const ENV_FLAGS_CONSUMING_ARG = new Set(['-u', '--unset', '-C', '--chdir']);

/** Returns true when `env` runs no command, i.e. prints the environment. */
function envRunsNoCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('-S') || arg.startsWith('--split-string')) {
      return false;
    }
    if (ENV_FLAGS_CONSUMING_ARG.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('-') || /^[A-Za-z_]\w*=/.test(arg)) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Returns true when a parsed command dumps the environment or prints a
 * secret-named variable.
 */
function revealsEnvironment({ baseName, args }) {
  const positionals = args.filter((arg) => !arg.startsWith('-'));
  switch (baseName) {
    case 'env':
      return envRunsNoCommand(args);
    case 'printenv':
      return positionals.length === 0 || positionals.some(isSecretName);
    case 'set':
      return args.length === 0;
    case 'export':
      return positionals.length === 0;
    case 'declare':
    case 'typeset':
      return positionals.length === 0 || positionals.some((arg) => !arg.includes('=') && isSecretName(arg));
    case 'launchctl':
      return positionals[0] === 'getenv' && positionals.slice(1).some(isSecretName);
    case 'ps':
      // BSD `ps e`/`ps eww` and macOS `ps -E` print each process's environment.
      return /^[a-z]*e[a-z]*$/i.test(args[0] ?? '') || args.some((arg) => /^-[a-zA-Z]*E/.test(arg));
    default:
      return false;
  }
}

/** Returns true when a parsed command prints credentials (see SECRET_COMMANDS). */
function printsCredentials({ baseName, args }) {
  const positionals = positionalArgs(baseName, args);
  return SECRET_COMMANDS.some(
    (cmd) =>
      cmd.bin === baseName &&
      hasSequence(positionals, cmd.sequence, true) &&
      (!cmd.flags || args.some((arg) => cmd.flags.includes(arg))),
  );
}

const ALLOW = Object.freeze({ decision: 'allow' });

/**
 * Evaluates a normalized tool call and returns `{ decision: 'allow' }` or
 * `{ decision: 'deny', rule, reason }`.
 *
 * @param {object} request
 * @param {'shell'|'file'|'web_fetch'|'subagent'|'other'} request.kind
 * @param {string} [request.command] Shell command string (kind === 'shell').
 * @param {string[]} [request.paths] Paths the tool reads, writes, or runs in.
 * @param {string} [request.url] URL for web fetches.
 * @param {string} [request.prompt] Free-text prompt for web fetches.
 */
export function evaluate(request) {
  const kind = request?.kind ?? 'other';
  const cmdStr = kind === 'shell' && typeof request.command === 'string' ? request.command.trim() : '';

  // 0. Command substitutions could bypass static analysis.
  if (cmdStr && hasCommandSubstitution(cmdStr)) {
    return deny('command-substitution');
  }

  // 1. Commands too complex to verify fail closed.
  let statements = [];
  if (cmdStr) {
    const parsed = parseCommand(cmdStr);
    if (parsed.error) {
      return deny('unparseable-command', parsed.error.message);
    }
    statements = parsed.statements;
  }

  // 2. Destructive shell commands.
  if (statements.some(isStatementDestructive)) {
    return deny('destructive-command');
  }

  // 3. Commands that mutate git or GitHub state.
  if (statements.some(isStatementMutatingGit)) {
    return deny('mutating-vcs');
  }

  // 4. Secret file paths, canonicalized to defeat traversal.
  for (const rawPath of request?.paths ?? []) {
    if (typeof rawPath !== 'string' || !rawPath) {
      continue;
    }
    const canonicalTarget = path.posix.normalize(rawPath.replace(/\\/g, '/').toLowerCase());
    if (isSecretPath(canonicalTarget)) {
      return deny('secret-path');
    }
  }

  // 5. Secret paths among the executables and arguments of the shell command.
  const execs = statements.flat();
  if (touchesSecretPath(execs)) {
    return deny('secret-path');
  }

  // 6. Secret environment variables, environment dumps, and credential-printing commands.
  if (readsSecretVariable(cmdStr) || execs.some((exec) => revealsEnvironment(exec) || printsCredentials(exec))) {
    return deny('secret-env');
  }

  // 7. Raw commands that a repository skill replaces.
  const alternative = findSkillAlternative(execs);
  if (alternative) {
    return deny('skill-alternative', `use the ${alternative.skill} skill: ${alternative.scripts}`);
  }

  // 8. Unauthorized subagent spawning.
  if (kind === 'subagent') {
    return deny('subagent');
  }

  // 9. External GitHub PR/issue web fetches.
  if (kind === 'web_fetch') {
    const targetStr = `${request.url || ''} ${request.prompt || ''}`.toLowerCase();
    if (targetStr.includes('github.com') && (targetStr.includes('/pull') || targetStr.includes('/issues'))) {
      return deny('github-web-fetch');
    }
  }

  return ALLOW;
}

export { isSecretPath, splitStatements, tokenize, extractExecutables };
