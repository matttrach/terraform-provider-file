<!--- If there is no user issue related to this then you should remove the next line --->

- Addresses:

## Description

<!--- Describe your change and how it addresses the issue linked above. --->

## Testing

<!--- Please describe how you verified this change or why testing isn't relevant. --->

## Verification

<!--- Check what you ran. The Static Rule Checks job also publishes a verification summary (make verify-summary). --->
<!--- Explain anything unchecked, and every new known-defect skip, rule baseline entry or product map exemption. --->

- [ ] Small tests: `make test`
- [ ] Medium tests: `make testmedium`
- [ ] Large tests, if the change affects a user workflow: `test/run_tests.sh` (release pull requests run them in CI)
- [ ] `make rulecheck` passes and `rulecheck.baseline.json` did not grow
- [ ] `make productmap-check` passes; product map changes: <!--- e.g. "none" or "added update:permissions coverage" --->
- [ ] Contextless review: `make review` verdict: <!--- PASS or FAIL, and what was fixed --->
- [ ] Every Copilot thread is answered with `audit: accepted`, `audit: rejected` or `audit: duplicate`, and recorded with `make copilot-audit PR=<number>`
- [ ] Architecture docs and ADRs updated, or not needed: <!--- link to the changed files in architecture/ --->

<!--- Does this change alter an interface that users of the provider will need to adjust to? --->
<!--- Will there be any existing configurations broken by this change? If so, change the following line with an explanation. --->

Not a breaking change.
