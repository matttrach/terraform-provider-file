import { Buffer } from 'node:buffer';

export const DEFAULT_MAX_DIFF_BYTES = 200000;

/**
 * The review method used when the config names none, or when the named file does not exist yet. It
 * follows the same steps, severities and verdicts as the repository's review prompts
 * (`.gemini/prompts/review-diff.md` and `review-directory.md`).
 */
export const BUILTIN_METHOD = `The bar: find what a careful principal engineer would block a merge for, and leave out what they
would not bother to mention.

1. Understand before judging. Read each function you comment on in full, with its callers and
   callees; a hunk on its own is not enough context to call something a bug.
2. Look for problems where failure is expensive, in this order: wrong behavior (including empty,
   missing, malformed, very large, concurrent and error cases), security, failure handling,
   incomplete changes, missing or weakened tests, and design only where it carries a real cost.
3. Verify before reporting. A false positive costs more than a miss. Check whether a caller, guard,
   type or test already prevents the problem, and name the concrete trigger and the wrong result. If
   you cannot, drop the finding or mark it **Suspected** and say what would confirm it. Merge
   findings that share a root cause.
4. Report. Open with one sentence on what you reviewed and a verdict: **Ready**, **Ready after minor
   fixes**, or **Needs changes**. List findings under **Critical**, **Major** and **Minor**, writing
   "None" under any empty group. For each give the location (\`path:line\`), the problem and its
   trigger, and the smallest correct fix. End with the **Top 3 Priorities**.
`;

const VERDICT_LINE = `## Verdict line

After the report, end with exactly one of these lines, and nothing after it:

VERDICT: PASS
VERDICT: FAIL

The verdict line is FAIL when the verdict is **Needs changes** or there is at least one Critical or
Major finding, and PASS otherwise.
`;

/**
 * Builds the prompt for a contextless review. The prompt is the reviewer's whole briefing: the review
 * method, the fixed rubric and the scope. It deliberately carries no plan, task description or author
 * conversation.
 * @param {object} options
 * @param {'changes' | 'codebase'} options.mode
 * @param {string} options.rubric - Rubric text (markdown)
 * @param {string | null} [options.method] - Review method (markdown); the built-in method when null
 * @param {string[]} options.exclude - Path prefixes the reviewer must not read
 * @param {string[]} [options.context] - Path prefixes the reviewer may read for rules but must not review
 * @param {{ base: string, mergeBase: string, diff: string, files: string[], untracked: string[] }} [options.changes] - For `changes`
 * @param {string[]} [options.files] - Tracked files, for `codebase`
 * @param {number} [options.maxDiffBytes] - Longest diff inlined in the prompt
 * @returns {string}
 */
export function buildPrompt({
  mode,
  rubric,
  method = null,
  exclude,
  context = [],
  changes,
  files,
  maxDiffBytes = DEFAULT_MAX_DIFF_BYTES,
}) {
  const parts = [
    `# Contextless code review

You are an independent reviewer of this repository. You did not write this code. You have no plan,
task description or conversation with its author, and you must not look for one: judge the code only
by what the repository contains, the review method and the rubric below. This is a read-only review.
Do not modify, stage or commit anything.

You run non-interactively: nobody can answer a question, approve a fix or tell you to continue.
Where the review method says to ask or to stop and wait, follow its guidance for subagents instead.
The scope section below replaces the method's default scope.
`,
  ];
  if (exclude.length > 0) {
    parts.push(
      `Do not read these paths. They hold the author's working context or are out of scope:\n\n${bullets(exclude)}`,
    );
  }
  if (context.length > 0) {
    parts.push(
      `Read these paths only for the rules the code must follow, such as \`.gemini/system.md\` and the \`SKILL.md\` of a skill the code uses. Do not report findings about them:\n\n${bullets(context)}`,
    );
  }
  parts.push(`## Review method\n\n${(method ?? BUILTIN_METHOD).trim()}\n`);
  parts.push(
    `## Rubric\n\nThe repository's own standard. Report a rubric violation as a finding, at the severity its impact deserves.\n\n${rubric.trim()}\n`,
  );
  parts.push(mode === 'changes' ? changesScope(changes, maxDiffBytes) : codebaseScope(files));
  parts.push(VERDICT_LINE);
  return parts.join('\n');
}

function changesScope({ base, mergeBase, diff, files, untracked }, maxDiffBytes) {
  const out = [
    `## Scope: the current change

Review the change from \`${mergeBase}\` (the merge base with \`${base}\`) to the working tree. The diff
is below, so you do not need to fetch it. Read any file in the repository that you need for context,
but report findings about the change only.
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
      // A plain `git diff` would also show the excluded paths, so the hint names one listed path at a time.
      out.push(
        `The diff above is cut at ${maxDiffBytes} bytes. Do not run a plain \`git diff\` for the rest: it would show paths you must not read. Instead, before you give a verdict, read the rest of the changed files listed above; for what changed in one of them, run \`git diff ${mergeBase} -- <path>\` with that listed path only.\n`,
      );
    }
  }
  return out.join('\n');
}

function codebaseScope(files) {
  return `## Scope: the whole repository

The directory to review is the repository root. Prioritise the provider code, its tests and the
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
