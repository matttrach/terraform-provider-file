# 0006. Contextless review and audited Copilot findings

- Status: Accepted
- Date: 2026-12-10

## Context

An agent that reviews its own work shares the author's assumptions: it has read the plan and the
conversation, so it sees what was intended rather than what was written. Third-party review by
Copilot is independent, but without a record nobody can tell whether its findings are useful or
whether they show that earlier checks are failing.

## Decision

- `tools/review` builds a review prompt from the repository's review method
  (`.gemini/prompts/review-diff.md` or `review-directory.md`), `audit/REVIEW_RUBRIC.md` and the
  diff only. It excludes the author's working context (plans and agent scratch space); the agent
  rules are readable as context but are not reviewed. It can pipe the prompt to any agent command.
  The reviewer reports `VERDICT: PASS` or `VERDICT: FAIL`. It runs locally only; CI runs no agent
  review.
- Copilot keeps its standard review setup. Its instructions and settings are not tuned to this
  process, so its findings stay an independent measure of the local review rather than a copy of it.
- Authors answer every Copilot review thread with `audit: accepted`, `audit: rejected` or
  `audit: duplicate`. `tools/copilot-audit` records the counts per pull request in
  `audit/copilot-stats.json` and renders `audit/COPILOT_AUDIT.md`.
- Accepted Copilot findings are defects that escaped the lower layers. When their recent average
  rises well above the baseline, `make copilot-audit-check` fails until a remediation (a new rule,
  test or rubric entry) is recorded.

## Consequences

- Review quality becomes measurable, and a spike leads to a fix in the deterministic layers rather
  than more manual review.
- Authors must mark Copilot threads before recording stats, and the merge gate
  (`.github/workflows/scripts/verify-pr-requirements.mjs`) fails while any Copilot review thread
  has no verdict reply from someone other than Copilot. It reuses the marker parsing of
  `tools/copilot-audit`, so the gate and the stats can't disagree about a thread.
