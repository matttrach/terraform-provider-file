# Architecture decision records

Each record explains one decision: the problem, what was chosen and what it costs. Records are
numbered and never deleted. When a decision changes, add a new record and mark the old one
`Superseded by NNNN`.

| ADR                                                    | Decision                                                           | Status                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------------- |
| [0001](0001-record-architecture-decisions.md)          | Record architecture decisions                                      | Accepted                               |
| [0002](0002-test-size-tiers.md)                        | Classify tests as small, medium or large                           | Accepted                               |
| [0003](0003-lifecycle-harness-and-product-map.md)      | Prove lifecycle coverage with a harness and a product map          | Accepted                               |
| [0004](0004-relay-large-tier.md)                       | Run large tests through the AWS relay on release pull requests     | Accepted                               |
| [0005](0005-agent-guard-hooks.md)                      | Guard agent tool calls with one hook engine                        | Accepted (location superseded by 0009) |
| [0006](0006-independent-review.md)                     | Contextless review and audited Copilot findings                    | Accepted                               |
| [0007](0007-enforced-architecture-docs.md)             | Enforce architecture docs with a rule                              | Accepted                               |
| [0008](0008-bounded-local-review.md)                   | Bounded local review orchestrator and risk-based triage            | Accepted                               |
| [0009](0009-self-contained-platform-directories.md)    | Self-contained platform directories, one runner per language       | Accepted                               |
| [0010](0010-language-roles-in-platform-directories.md) | One job per language in platform directories                       | Accepted                               |
| [0011](0011-repository-settings-as-terraform.md)       | Manage repository settings with Terraform, applied by a maintainer | Accepted                               |

## Template

Copy this into `NNNN-short-title.md`:

```markdown
# NNNN. Title

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD

## Context

What problem or force makes a decision necessary.

## Decision

What we do.

## Consequences

What becomes easier, what becomes harder, and what we have to keep doing.
```
