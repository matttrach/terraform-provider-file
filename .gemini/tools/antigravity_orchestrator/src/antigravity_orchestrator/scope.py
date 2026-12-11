"""What to review: the staged change, the branch since its base, uncommitted work or a directory."""

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from fnmatch import fnmatchcase
from pathlib import Path, PurePosixPath

from antigravity_orchestrator.proc import GitError, Runner, git, run_command

MAX_WHOLE_FILE_BYTES = 200_000
"""Whole files larger than this (generated data, fixtures) are not reviewed."""

_DIFF_HEADER = re.compile(r"^diff --git ", re.MULTILINE)


class ScopeKind(StrEnum):
    """How the scope was chosen."""

    STAGED = "staged"
    BRANCH = "branch"
    UNCOMMITTED = "uncommitted"
    DIRECTORY = "directory"


@dataclass(frozen=True)
class FileChange:
    """One file to review: either a diff, or a whole file (untracked or directory scope)."""

    path: str
    diff: str = ""
    whole_file: bool = False
    deleted: bool = False


@dataclass
class Scope:
    """The review scope and how to read file contents in it."""

    kind: ScopeKind
    label: str
    changes: list[FileChange] = field(default_factory=list[FileChange])
    read: Callable[[str], str | None] = lambda _path: None
    skipped: list[str] = field(default_factory=list[str])


def matches(path: str, pattern: str) -> bool:
    """Glob match on the whole path; a pattern without "/" also matches the file name."""
    if PurePosixPath(path).full_match(pattern):
        return True
    return "/" not in pattern and fnmatchcase(PurePosixPath(path).name, pattern)


def is_reviewable(path: str, exclude: list[str], context: list[str], skip: list[str]) -> bool:
    """Whether a path is in scope for review.

    `exclude` and `context` are path prefixes from audit/review.json: excluded paths must not be
    read, and context paths are rules to follow rather than code to review. `skip` holds globs for
    generated and lock files.
    """
    if any(path.startswith(prefix) for prefix in (*exclude, *context)):
        return False
    return not any(matches(path, pattern) for pattern in skip)


def split_diff(diff: str) -> list[FileChange]:
    """Splits `git diff` output into one change per file. Binary files are dropped."""
    changes: list[FileChange] = []
    starts = [m.start() for m in _DIFF_HEADER.finditer(diff)]
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else len(diff)
        chunk = diff[start:end]
        new_path = old_path = None
        for line in chunk.splitlines():
            if line.startswith("+++ "):
                new_path = line[4:].removeprefix("b/") if line[4:] != "/dev/null" else None
            elif line.startswith("--- "):
                old_path = line[4:].removeprefix("a/") if line[4:] != "/dev/null" else None
            elif line.startswith("@@"):
                break
        if new_path is None and old_path is None:
            continue  # binary, mode-only or rename-only change: nothing to read
        if new_path is None:
            changes.append(FileChange(path=old_path or "", diff=chunk, deleted=True))
        else:
            changes.append(FileChange(path=new_path, diff=chunk))
    return changes


def worktree_reader(repo: Path) -> Callable[[str], str | None]:
    def read(path: str) -> str | None:
        target = repo / path
        try:
            if target.stat().st_size > MAX_WHOLE_FILE_BYTES:
                return None
            return target.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None

    return read


def _read_index(repo: Path, runner: Runner) -> Callable[[str], str | None]:
    def read(path: str) -> str | None:
        try:
            text = git(repo, "show", f":{path}", runner=runner)
        except GitError:
            return None
        return None if len(text) > MAX_WHOLE_FILE_BYTES else text

    return read


_DIFF_ARGS = ("diff", "--no-color", "--no-ext-diff", "--unified=3", "--find-renames")


def _untracked(repo: Path, runner: Runner) -> list[FileChange]:
    out = git(repo, "ls-files", "--others", "--exclude-standard", runner=runner)
    return [FileChange(path=line, whole_file=True) for line in out.splitlines() if line]


def _filter(scope: Scope, exclude: list[str], context: list[str], skip: list[str]) -> Scope:
    kept: list[FileChange] = []
    for change in scope.changes:
        if is_reviewable(change.path, exclude, context, skip):
            kept.append(change)
        else:
            scope.skipped.append(change.path)
    scope.changes = kept
    return scope


def collect_scope(
    repo: Path,
    kind: ScopeKind,
    *,
    base: str = "origin/main",
    directory: str = "",
    exclude: list[str] | None = None,
    context: list[str] | None = None,
    skip: list[str] | None = None,
    runner: Runner = run_command,
) -> Scope:
    """Collects the files to review."""
    exclude, context, skip = exclude or [], context or [], skip or []
    match kind:
        case ScopeKind.STAGED:
            diff = git(repo, *_DIFF_ARGS, "--cached", runner=runner)
            scope = Scope(kind, "staged changes", split_diff(diff), _read_index(repo, runner))
        case ScopeKind.BRANCH:
            merge_base = git(repo, "merge-base", base, "HEAD", runner=runner).strip()
            diff = git(repo, *_DIFF_ARGS, merge_base, runner=runner)
            changes = split_diff(diff) + _untracked(repo, runner)
            scope = Scope(kind, f"changes since {base}", changes, worktree_reader(repo))
        case ScopeKind.UNCOMMITTED:
            diff = git(repo, *_DIFF_ARGS, "HEAD", runner=runner)
            changes = split_diff(diff) + _untracked(repo, runner)
            scope = Scope(kind, "uncommitted changes", changes, worktree_reader(repo))
        case ScopeKind.DIRECTORY:
            listed = git(repo, "ls-files", "--", directory or ".", runner=runner)
            changes = [FileChange(path=p, whole_file=True) for p in listed.splitlines() if p]
            scope = Scope(kind, f"directory {directory or '.'}", changes, worktree_reader(repo))
    return _filter(scope, exclude, context, skip)
