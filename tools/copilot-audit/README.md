# copilot-audit

Measures how well local verification works, using Copilot as an independent third-party auditor. It
is the measurement half of layer 3 of the trust pyramid; [tools/review](../review/README.md) is the
local half.

Copilot reviews every pull request with its standard setup: the repository's usual
[.github/copilot-instructions.md](../../.github/copilot-instructions.md), and no review rubric or
instructions written for this audit. Keeping it standard is what makes it a fair independent check
of the local process. Each Copilot finding that is a real defect got past the tests, rulecheck and the contextless
local review: it is an **escape**. The escape count per pull request is committed to
[audit/copilot-stats.json](../../audit/copilot-stats.json), and a spike starts a remediation project.

```sh
make copilot-audit PR=123        # tally PR 123 and record it (needs gh, authenticated)
make copilot-audit-report        # regenerate audit/COPILOT_AUDIT.md from the stats
make copilot-audit-check         # CI: the report is current and there is no unremediated spike
node tools/copilot-audit/cli.js tally --pr 123   # print the tally without recording it
```

## Verdicts

Reply to every Copilot review thread with a line that starts with one of these markers, then
resolve the thread:

| Marker             | Meaning                                                                       |
| ------------------ | ----------------------------------------------------------------------------- |
| `audit: accepted`  | A real defect. Fix it in the pull request. Counts as an escape                |
| `audit: rejected`  | Not a defect: wrong, not applicable, or a matter of taste. Say why            |
| `audit: duplicate` | Repeats another Copilot thread, or a defect that was already known or tracked |

The marker may follow quoting or emphasis (`> **audit: accepted**`). The last marker in a reply that
Copilot did not write wins. A verdict is a claim that the human reviewer checks: rejecting a real
defect to keep the numbers down defeats the audit.

`record` fails while any Copilot thread has no verdict, so the stats never undercount, and the merge
gate (`.github/workflows/scripts/verify-pr-requirements.mjs`) uses the same parsing to block the
merge until every Copilot thread has one. Recording the
same pull request again replaces its entry. Record each pull request after its last Copilot review,
and commit the stats and report with the pull request.

## Spikes and remediation

The policy lives in the stats file:

| Field         | Default | Meaning                                                                       |
| ------------- | ------- | ----------------------------------------------------------------------------- |
| `window`      | 5       | Most recent PRs that are judged                                               |
| `baseline`    | 20      | Maximum number of PRs before the window that form the baseline                |
| `minBaseline` | 5       | Spikes are judged only once at least this many PRs precede the window         |
| `factor`      | 2       | The window's mean escapes per PR must exceed `factor` x the baseline mean ... |
| `minMean`     | 1       | ... and be at least `minMean`, so one escape after a quiet stretch is not one |

On a spike, `make copilot-audit-check` (part of the CI rule checks) fails until a remediation project
is added to `remediations`:

```json
{
  "afterPr": 130,
  "opened": "2026-12-11",
  "link": "https://github.com/rancher/terraform-provider-file/issues/131",
  "summary": "Split the file client; add a rubric item for permission updates"
}
```

`afterPr` must be at or after the first PR of the window that spiked. A remediation is one of:

- cleaning up the architecture where the escapes cluster, so defects there are easier to see and test;
- improving the review rubric ([audit/REVIEW_RUBRIC.md](../../audit/REVIEW_RUBRIC.md)) or the
  deterministic checks (tests, rulecheck rules, the product map) so the same class of defect is caught
  locally next time.

Once the window slides past `afterPr`, a new spike needs a new remediation project.
