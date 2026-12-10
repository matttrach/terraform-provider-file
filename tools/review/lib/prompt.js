import { Buffer } from 'node:buffer';

export const DEFAULT_MAX_DIFF_BYTES = 200000;

const REPORT_FORMAT = `## Report format

List each finding on one line:

- [blocker|major|minor] path:line: what is wrong, and which rubric item it breaks

Use \`blocker\` for defects that would ship broken or unsafe behavior, \`major\` for missing verification
or rubric violations, and \`minor\` for everything else. Report only what you can point to in the
repository; do not speculate about intent. If you find nothing, say so.

End the report with exactly one of these lines, and nothing after it:

VERDICT: PASS
VERDICT: FAIL

The verdict is FAIL when there is at least one blocker or major finding.
`;

/**
 * Builds the prompt for a contextless review. The prompt is the reviewer's whole briefing: the fixed
 * rubric and the scope. It deliberately carries no plan, task description or author conversation.
 * @param {object} options
 * @param {'changes' | 'codebase'} options.mode
 * @param {string} options.rubric - Rubric text (markdown)
 * @param {string[]} options.exclude - Path prefixes the reviewer must not read
 * @param {{ base: string, mergeBase: string, diff: string, files: string[], untracked: string[] }} [options.changes] - For `changes`
 * @param {string[]} [options.files] - Tracked files, for `codebase`
 * @param {number} [options.maxDiffBytes] - Longest diff inlined in the prompt
 * @returns {string}
 */
export function buildPrompt({ mode, rubric, exclude, changes, files, maxDiffBytes = DEFAULT_MAX_DIFF_BYTES }) {
  const parts = [
    `# Contextless code review

You are an independent reviewer of this repository. You did not write this code. You have no plan,
task description or conversation with its author, and you must not look for one: judge the code only
by what the repository contains and by the rubric below. This is a read-only review. Do not modify,
stage or commit anything.
`,
  ];
  if (exclude.length > 0) {
    parts.push(
      `Do not read these paths. They hold the author's working context or are out of scope:\n\n${bullets(exclude)}`,
    );
  }
  parts.push(`## Rubric\n\n${rubric.trim()}\n`);
  parts.push(mode === 'changes' ? changesScope(changes, maxDiffBytes) : codebaseScope(files));
  parts.push(REPORT_FORMAT);
  return parts.join('\n');
}

function changesScope({ base, mergeBase, diff, files, untracked }, maxDiffBytes) {
  const out = [
    `## Scope: the current change

Review the change from \`${mergeBase}\` (the merge base with \`${base}\`) to the working tree. Read
any file in the repository that you need for context, but report findings about the change only.
`,
  ];
  out.push(files.length > 0 ? `Changed files (git name-status):\n\n${bullets(files)}` : 'No tracked file changed.\n');
  if (untracked.length > 0) {
    out.push(`New files that are not in the diff yet; read them in full:\n\n${bullets(untracked)}`);
  }
  if (diff !== '') {
    const { text, truncated } = truncate(diff, maxDiffBytes);
    const fence = fenceFor(text);
    out.push(`${fence}diff\n${text.endsWith('\n') ? text : `${text}\n`}${fence}\n`);
    if (truncated) {
      out.push(
        `The diff above is cut at ${maxDiffBytes} bytes. Run \`git diff ${mergeBase}\` to read the rest before you give a verdict.\n`,
      );
    }
  }
  return out.join('\n');
}

function codebaseScope(files) {
  return `## Scope: the whole repository

Audit the whole repository against the rubric. Prioritise the provider code, its tests and the
verification tooling. These are the ${files.length} tracked files in scope:

${bullets(files)}`;
}

function bullets(items) {
  return `${items.map((item) => `- ${item}`).join('\n')}\n`;
}

/**
 * Cuts text to at most `maxBytes` UTF-8 bytes.
 * @param {string} text
 * @param {number} maxBytes
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncate(text, maxBytes) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) {
    return { text, truncated: false };
  }
  // Decoding a cut multi-byte character yields U+FFFD; drop it.
  return {
    text: bytes
      .subarray(0, maxBytes)
      .toString('utf8')
      .replace(/\uFFFD$/, ''),
    truncated: true,
  };
}

/**
 * Returns a backtick fence longer than any backtick run in the text, so the text cannot close it.
 * @param {string} text
 * @returns {string}
 */
export function fenceFor(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}
