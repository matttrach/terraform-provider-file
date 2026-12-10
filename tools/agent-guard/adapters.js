/**
 * Per-agent adapters. Each adapter converts its agent's pre-tool hook payload
 * into the engine's normalized request, and converts the engine's decision
 * back into the agent's hook response protocol.
 *
 * Protocols (verified against Gemini CLI 0.62, Claude Code 2.1, agy 1.4):
 * - gemini: stdin `{ tool_name, tool_input }`; deny with `{ decision, reason }`.
 * - claude: stdin `{ tool_name, tool_input }`; deny with
 *   `{ hookSpecificOutput: { hookEventName, permissionDecision, permissionDecisionReason } }`.
 * - agy:    stdin `{ toolCall: { name, args } }`; deny with `{ decision, reason }`.
 *
 * Every adapter always exits 0 and carries the decision in stdout JSON,
 * because the agents treat non-zero exit codes inconsistently.
 */

/** Input keys that name a file or directory the tool touches, across all agents. */
export const PATH_KEYS = [
  // Gemini CLI and Claude Code
  'file_path',
  'path',
  'dir_path',
  'notebook_path',
  // agy
  'Path',
  'TargetFile',
  'AbsolutePath',
  'DirectoryPath',
  'SearchDirectory',
  'SearchPath',
  'Cwd',
];

function collectPaths(input) {
  if (!input || typeof input !== 'object') {
    return [];
  }
  const paths = [];
  for (const key of PATH_KEYS) {
    if (typeof input[key] === 'string' && input[key]) {
      paths.push(input[key]);
    }
  }
  // Gemini read_many_files takes lists of paths/globs.
  for (const key of ['include', 'paths']) {
    if (Array.isArray(input[key])) {
      paths.push(...input[key].filter((p) => typeof p === 'string' && p));
    }
  }
  return paths;
}

function makeRequest({ name, input, shellTools, shellKey, webTools, subagentTools }) {
  const paths = collectPaths(input);
  if (shellTools.includes(name)) {
    return { kind: 'shell', command: typeof input?.[shellKey] === 'string' ? input[shellKey] : '', paths };
  }
  if (webTools.includes(name)) {
    return { kind: 'web_fetch', url: input?.url ?? input?.Url ?? '', prompt: input?.prompt ?? '', paths };
  }
  if (subagentTools.includes(name)) {
    return { kind: 'subagent', paths };
  }
  return { kind: paths.length > 0 ? 'file' : 'other', paths };
}

export const ADAPTERS = {
  gemini: {
    toRequest(payload) {
      return makeRequest({
        name: payload?.tool_name,
        input: payload?.tool_input,
        shellTools: ['run_shell_command'],
        shellKey: 'command',
        webTools: ['web_fetch'],
        subagentTools: ['invoke_agent'],
      });
    },
    toResponse(result) {
      return result.decision === 'deny' ? { decision: 'deny', reason: result.reason } : { decision: 'allow' };
    },
  },
  claude: {
    toRequest(payload) {
      return makeRequest({
        name: payload?.tool_name,
        input: payload?.tool_input,
        shellTools: ['Bash'],
        shellKey: 'command',
        webTools: ['WebFetch'],
        subagentTools: [],
      });
    },
    toResponse(result) {
      if (result.decision !== 'deny') {
        // No output: Claude Code continues with its normal permission flow.
        return null;
      }
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: result.reason,
        },
      };
    },
  },
  agy: {
    toRequest(payload) {
      return makeRequest({
        name: payload?.toolCall?.name,
        input: payload?.toolCall?.args,
        shellTools: ['run_command'],
        shellKey: 'CommandLine',
        webTools: ['read_url_content'],
        subagentTools: [],
      });
    },
    toResponse(result) {
      return result.decision === 'deny' ? { decision: 'deny', reason: result.reason } : { decision: 'allow' };
    },
  },
};
