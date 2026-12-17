# 0005. Guard agent tool calls with one hook engine

- Status: Accepted; the guard's location is superseded by 0009 (it moved to `.gemini/hooks/`)
- Date: 2026-12-10

## Context

Several coding agents work in this repository, each with its own hook protocol and permission
format. Instructions alone do not stop an agent from running a destructive command, reading a
secret or bypassing the repository's skill scripts.

## Decision

`tools/agent-guard` is a single policy engine wired into the pre-tool hook of every agent used
locally (Gemini CLI, Claude Code and agy). It denies destructive commands, git and GitHub
mutations, reads of secret files and secret environment variables, and commands that have a
repository skill alternative. Where an agent supports committed native deny rules, they are
configured as a second layer, and a test checks that the engine denies everything they deny.

## Consequences

- Policy changes are made once and tested once.
- Agents may edit the guard itself. Human review of the pull request is the safeguard for those
  changes.
- Copilot CLI is used only in CI and is not wired to the guard.
