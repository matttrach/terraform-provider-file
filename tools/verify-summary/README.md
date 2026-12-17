# verify-summary

Prints one Markdown page that tells a human reviewer what the deterministic checks found. It is
part of layer 4 of the trust pyramid (human review): reviewers read the results instead of
re-running the tools.

```sh
make rulecheck                       # writes rulecheck-report.json, which the summary reads
make verify-summary BASE=origin/main # prints the summary, with the rule baseline delta
node tools/verify-summary/cli.js --help
```

## Sections

| Section            | Source                                       | What a reviewer looks for                                                                            |
| ------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Static rule checks | `rulecheck-report.json`                      | The overall result and the findings per rule.                                                        |
| Rule baseline      | `rulecheck.baseline.json`, now and on `BASE` | Growth. New baseline entries silence violations instead of fixing them, so any growth is called out. |
| Product map        | `product-map/map.json` and the test files    | Coverage counts and every known defect, with the test that documents it.                             |
| Copilot audit      | `audit/copilot-stats.json`                   | Whether accepted Copilot findings have spiked without a recorded remediation.                        |

The summary reports and never gates: the checks themselves (`make rulecheck`, `make
productmap-check`, `make copilot-audit-check`) decide pass or fail. The tool exits 0, or 2 on a
usage error or an unreadable input. When the product map or the Copilot statistics cannot be read,
the summary is still printed, with the reason in that section, and the tool exits 2 so the
incomplete summary does not look like a success. A missing rulecheck report or base baseline is
not an error: the summary says the checks were not run or that there is no delta.

## In CI

The Static Rule Checks job runs every check, then writes `verification-summary.md` (compared with
`origin/$GITHUB_BASE_REF`). A final step appends it to the job summary even when a check failed, so
the summary appears on the workflow run page.
