# Copilot audit

Generated from [the audit statistics](copilot-stats.json) by `make copilot-audit-report`. Do not edit it by hand; see [the tool's README](../tools/copilot-audit/README.md).

Copilot reviews every pull request as an independent auditor. Each Copilot review thread gets a verdict: **accepted** (a real defect), **rejected** (not a defect) or **duplicate** (already known or already reported). An accepted finding is an escape: a defect that the tests, rulecheck and the contextless local review all missed.

## Status

**Not enough data.** Spikes are judged from 10 recorded PRs; 8 so far.

| Measure                           | Value |
| --------------------------------- | ----- |
| Pull requests recorded            | 8     |
| Copilot findings                  | 87    |
| Accepted (escapes)                | 64    |
| Rejected                          | 16    |
| Duplicate                         | 7     |
| Escape rate (accepted / findings) | 73.6% |

## Policy

A spike is when the mean number of escapes per PR over the last 5 PRs is at least 1 and more than 2 times the mean over the up to 20 PRs before them. Spikes are judged once at least 5 PRs precede the window. A spike fails `make copilot-audit-check` until a remediation project is recorded with `afterPr` at or after the first PR of the window.

## Pull requests

| PR   | Recorded   | Findings | Accepted | Rejected | Duplicate |
| ---- | ---------- | -------- | -------- | -------- | --------- |
| #501 | 2026-12-19 | 0        | 0        | 0        | 0         |
| #499 | 2026-12-19 | 1        | 0        | 0        | 1         |
| #479 | 2026-12-18 | 3        | 3        | 0        | 0         |
| #478 | 2026-12-18 | 0        | 0        | 0        | 0         |
| #477 | 2026-12-18 | 13       | 10       | 2        | 1         |
| #476 | 2026-12-17 | 0        | 0        | 0        | 0         |
| #475 | 2026-12-18 | 1        | 1        | 0        | 0         |
| #474 | 2026-12-17 | 69       | 50       | 14       | 5         |

## Remediation projects

None.
