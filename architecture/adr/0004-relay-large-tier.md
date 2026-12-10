# 0004. Run large tests through the AWS relay on release pull requests

- Status: Accepted
- Date: 2026-12-10

## Context

Some user workflows, such as using this provider together with the Rancher and AWS modules it is
built for, can only be proven on real infrastructure. That costs money and time, and cloud
resources leak when a run is interrupted.

## Decision

- Large tests run in AWS through the test relay in `test/test_relay`, and only on release pull
  requests in CI.
- Locally they run only through `test/run_tests.sh`. It takes or generates an `IDENTIFIER`, prints
  it before anything is deployed, and then calls `test/cleanup.sh` to remove every AWS resource
  whose `Id` tag starts with that identifier.
- A running large test is never killed. If a run is interrupted, its identifier is used to clean
  up.

## Consequences

- Day-to-day pull requests stay fast and need no cloud credentials.
- A defect that only shows up on real infrastructure may not be found until the release pull
  request.
