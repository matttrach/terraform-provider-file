"""Working-tree checkpoints."""

import os
from pathlib import Path

import pytest
from conftest import commit_all, run_git

from antigravity_orchestrator import checkpoint as checkpoint_module
from antigravity_orchestrator.checkpoint import Checkpoint, CheckpointError, snapshot_hashes


def _setup(repo: Path) -> None:
    (repo / "src").mkdir()
    (repo / "src" / "a.go").write_text("package a\n")
    (repo / ".gitignore").write_text("ignored/\n")
    commit_all(repo)
    (repo / "src" / "a.go").write_text("package a // dirty\n")  # unstaged edit
    (repo / "staged.txt").write_text("staged\n")
    run_git(repo, "add", "staged.txt")
    (repo / "notes.txt").write_text("untracked\n")
    (repo / "ignored").mkdir()
    (repo / "ignored" / "cache").write_text("cache\n")


def test_restore_undoes_every_kind_of_change(git_repo: Path) -> None:
    _setup(git_repo)
    status_before = run_git(git_repo, "status", "--porcelain")
    point = Checkpoint.take(git_repo)
    assert point.tree_ref != point.head
    assert point.changed() == []
    assert point.file_text("src/a.go") == "package a // dirty\n"
    assert point.file_text("notes.txt") == "untracked\n"
    assert point.file_text("missing") is None

    (git_repo / "src" / "a.go").write_text("rewritten\n")
    (git_repo / "README.md").unlink()
    (git_repo / "notes.txt").write_text("changed\n")
    (git_repo / "new" / "deep").mkdir(parents=True)
    (git_repo / "new" / "deep" / "file.go").write_text("new\n")
    (git_repo / "ignored" / "cache").write_text("agents may touch caches\n")
    run_git(git_repo, "add", "-A")
    assert point.changed() == [
        "README.md",
        "new/deep/file.go",
        "notes.txt",
        "src/a.go",
    ]

    restored = point.restore()
    assert restored == ["README.md", "new/deep/file.go", "notes.txt", "src/a.go"]
    assert run_git(git_repo, "status", "--porcelain") == status_before
    assert (git_repo / "src" / "a.go").read_text() == "package a // dirty\n"
    assert (git_repo / "notes.txt").read_text() == "untracked\n"
    assert not (git_repo / "new" / "deep" / "file.go").exists()


def test_clean_tree_uses_head(git_repo: Path) -> None:
    point = Checkpoint.take(git_repo)
    assert point.tree_ref == point.head
    assert point.file_text("README.md") == "readme\n"


def test_checkpoint_after_a_restore_of_identical_content(git_repo: Path) -> None:
    """read-tree drops stat data; `git stash create` used to fail on the unchanged file."""
    point = Checkpoint.take(git_repo)
    (git_repo / "README.md").write_text("edited\n")
    point.restore()
    (git_repo / "README.md").write_text("readme\n")  # same content, new stat data
    run_git(git_repo, "read-tree", point.index_tree)
    (git_repo / "untracked.txt").write_text("u\n")
    again = Checkpoint.take(git_repo)
    assert again.tree_ref == again.head
    assert again.changed() == []


def test_restore_refuses_when_head_moved(git_repo: Path) -> None:
    point = Checkpoint.take(git_repo)
    (git_repo / "README.md").write_text("committed by an agent\n")
    commit_all(git_repo, "agent commit")
    with pytest.raises(CheckpointError, match="HEAD moved"):
        point.restore()


def test_restore_refuses_a_file_turned_into_a_directory(git_repo: Path) -> None:
    point = Checkpoint.take(git_repo)
    (git_repo / "README.md").unlink()
    (git_repo / "README.md").mkdir()
    (git_repo / "README.md" / "x").write_text("x")
    with pytest.raises(CheckpointError, match="no longer a regular file"):
        point.restore()


def test_large_untracked_files_are_hashed_but_not_restorable(
    git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(checkpoint_module, "MAX_UNTRACKED_BYTES", 4)
    (git_repo / "big.bin").write_text("0123456789")
    point = Checkpoint.take(git_repo)
    assert "big.bin" in point.hashes
    assert "big.bin" not in point.untracked
    (git_repo / "big.bin").write_text("changed")
    with pytest.raises(CheckpointError, match=r"large untracked file big\.bin"):
        point.restore()


def test_symlinks_are_tracked_by_target(git_repo: Path) -> None:
    os.symlink("README.md", git_repo / "link")
    point = Checkpoint.take(git_repo)
    assert point.hashes["link"] == "link:README.md"
    assert "link" not in point.untracked
    (git_repo / "made-link").symlink_to("README.md")
    assert point.changed() == ["made-link"]
    point.restore()
    assert not (git_repo / "made-link").is_symlink()


def test_restore_reports_changes_it_could_not_undo(
    git_repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    point = Checkpoint.take(git_repo)
    (git_repo / "README.md").write_text("changed\n")
    monkeypatch.setattr(Path, "write_bytes", lambda self, data: len(data))
    with pytest.raises(CheckpointError, match=r"left changes behind: README\.md"):
        point.restore()


def test_unreadable_entries_are_skipped(git_repo: Path) -> None:
    (git_repo / "dir").mkdir()
    (git_repo / "dir" / "f").write_text("x")
    commit_all(git_repo)
    (git_repo / "dir" / "f").unlink()  # tracked but missing: no hash
    hashes = snapshot_hashes(git_repo)
    assert "dir/f" not in hashes
    assert "README.md" in hashes


def test_files_without_read_permission_are_skipped(git_repo: Path) -> None:
    secret = git_repo / "secret.txt"
    secret.write_text("x")
    secret.chmod(0)
    try:
        assert "secret.txt" not in snapshot_hashes(git_repo)
    finally:
        secret.chmod(0o600)


def test_git_failures_raise(tmp_path: Path) -> None:
    with pytest.raises(CheckpointError, match="git rev-parse HEAD"):
        Checkpoint.take(tmp_path)
