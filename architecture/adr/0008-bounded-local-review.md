# 0008. Bounded local review orchestrator and risk-based triage

- Status: Accepted
- Date: 2026-12-11

## Context

The local review was an agent running a review prompt in a loop until it came back clean. Nothing
bounded the loop: one run went on for more than 24 hours. Reviewers also reported every finding
with one "severity" label, so noise and real defects competed for the same fix effort. Billing on
this license is per token, not per turn, so many small calls are cheaper than a few large
conversations.

## Decision

- `.gemini/tools/antigravity_orchestrator` (Python 3.13, `uv`) runs the local review as a fixed
  pipeline: gate, slice, review, dedup, verify, rate, classify, and with `--fix`, test and fix.
  `make local-review` and `make local-review-fix` run it.
- **Bounded by construction.** The wall clock (45 minutes) is the primary limit; rounds (15) and
  tokens (10M) are backstops. After the limit no new call starts, and a report is always written.
  A round only reviews code that the previous round's fixes changed, and a fixed finding that
  reappears stops the run.
- **Time is shared, not spent in one place.** Review gets at most half of the remaining time in
  each round, and units not started by then move to the next round, highest risk first. The first
  gate can't use more than the remaining time. A model that fails 3 calls in a row is disabled for
  the rest of the run, and 8 failures in a row from any model abort it.
- **Explicit thinking levels.** Each role sets a thinking level (low for review, dedup, rating and
  the red check; medium for verify). The first live run showed that default thinking made one
  review call take over a minute, while low thinking took seconds and found similar defects.
- **Small calls.** Read-only roles (review, dedup, verify, rating) call Vertex AI directly with an
  enforced JSON schema, one review unit per call. Only the two roles that edit files go through
  `agy`, so they run under agent-guard.
- **Find more than we fix.** Reviewers report everything; only findings the verifier confirms with
  a concrete trigger are rated, and only some rated findings are worked.
- **Risk assessment instead of severity.** Three raters each judge one dimension of the team's risk
  assessment guide without seeing the others: degree of failure, risk of failure and impact.
  Impact includes an estimated percent of users affected, grounded in `audit/RISK_PROFILE.md` (a
  repository-local profile of usage and importance) and the product map.
- **Outcome policy.** All HIGH is a blocker (exit 1 if unresolved). All LOW is backlog. Impact of
  10% of users or fewer with risk below HIGH is not worked. Everything else is fixed in score order
  while budget remains, and the rest is reported as needing human review.
- **Separate test writer and fixer.** The test writer must add a test that fails at runtime for the
  reason in the finding. The fixer must make it pass without changing any test file. The
  orchestrator checks both, not the agents, and restores a checkpoint on any failure.
- The tool lives in `.gemini` so downstream repositories receive it through the sync. Its settings
  (`audit/orchestrator.toml`) and the risk profile are repository-local.
- Copilot review stays standard and CI runs no agent review (see 0006).

## Consequences

- A local review costs a predictable amount of time, and its token use is reported per role and
  model.
- The outcome depends on the risk profile. Its numbers are estimates that need checking against
  real usage, and a wrong profile shifts what gets worked.
- Interpretations of the guide that the code fixes in place:
  - impact is HIGH above 50% of users or when important users are affected, MED above 10%;
  - the 10% "not worked" rule applies even when important users are affected, unless risk is HIGH;
  - a failure that only reaches newly created resources is MED risk, never HIGH;
  - "case by case" becomes "needs human review" rather than a named person.
- The repository now has Python tooling with its own lint and tests (`make lint-python`,
  `make test-python`). CI does not run them yet.
- Model names change often; the defaults in the tool's config must be kept current. Preview
  models with small quotas (for example `gemini-4-hydrogen`) are left out of the defaults; the
  breaker limits the damage when one is configured and runs out of quota.
