# 0001. Record architecture decisions

- Status: Accepted
- Date: 2026-12-10

## Context

Much of this repository's code is written by coding agents. Reviewers need to judge a change
against the intended design, and agents need to read that design without access to past
conversations. Design decisions that live only in pull request threads or in an author's memory
are lost.

## Decision

Keep a description of the current architecture in `architecture/README.md` and record each
significant decision as a numbered record in `architecture/adr/`. The contextless review rubric
(`audit/REVIEW_RUBRIC.md`) points reviewers at these files.

## Consequences

- A pull request that changes the design must also change these documents.
- Records are append-only, so the reasoning behind old decisions stays readable after they change.
