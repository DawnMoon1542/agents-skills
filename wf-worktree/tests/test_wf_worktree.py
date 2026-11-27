"""Behaviour tests for wf_worktree.py.

Each test builds a throwaway git repository under pytest's basetemp and drives the
script through its CLI, the same way agents call it.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "wf_worktree.py"
GIT_ENV = {
    "GIT_AUTHOR_NAME": "t",
    "GIT_AUTHOR_EMAIL": "t@example.com",
    "GIT_COMMITTER_NAME": "t",
    "GIT_COMMITTER_EMAIL": "t@example.com",
}


def git(cwd: Path, *args: str) -> str:
    """Run git in cwd and return stdout; fail the test on error."""
    env = {**os.environ, **GIT_ENV}
    result = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    return result.stdout


def wt(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    """Invoke the script under test with cwd as the working directory."""
    env = {**os.environ, **GIT_ENV}
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args], cwd=cwd, env=env, capture_output=True, text=True
    )


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    """A repository named proj with one commit, an ignore rule and a sibling layout."""
    path = tmp_path / "proj"
    path.mkdir()
    git(path, "init", "-q", "-b", "main")
    (path / "a.txt").write_text("original\n")
    (path / ".gitignore").write_text("node_modules/\n__pycache__/\n")
    git(path, "add", "-A")
    git(path, "commit", "-qm", "init")
    return path


def root_of(repo: Path) -> Path:
    return repo.parent / f"{repo.name}-worktree"


def manifest_rows(repo: Path) -> list[list[str]]:
    manifest = repo / ".git" / "wf-worktrees.tsv"
    if not manifest.exists():
        return []
    lines = manifest.read_text().splitlines()
    return [line.split("\t") for line in lines[1:] if line.strip()]


# ---- create -----------------------------------------------------------------


def test_create_places_worktrees_next_to_repo_with_branch_named_dirs(repo: Path) -> None:
    result = wt(repo, "create", "--task", "login", "--count", "2", "--purpose", "arena")

    assert result.returncode == 0, result.stderr
    for index in (1, 2):
        path = root_of(repo) / f"wt-login-{index}"
        assert (path / "a.txt").read_text() == "original\n"
        assert git(path, "rev-parse", "--abbrev-ref", "HEAD").strip() == f"wt-login-{index}"
        assert str(path) in result.stdout
    rows = manifest_rows(repo)
    assert [row[0:3] for row in rows] == [["login", "1", "wt-login-1"], ["login", "2", "wt-login-2"]]


def test_create_accepts_race_purpose(repo: Path) -> None:
    assert wt(repo, "create", "--task", "fix", "--count", "1", "--purpose", "race").returncode == 0


@pytest.mark.parametrize(
    "args",
    [
        ["--task", "Bad_Name", "--count", "1", "--purpose", "arena"],
        ["--task", "ok", "--count", "0", "--purpose", "arena"],
        ["--task", "ok", "--count", "1", "--purpose", "exec-plan"],
    ],
)
def test_create_rejects_invalid_arguments(repo: Path, args: list[str]) -> None:
    result = wt(repo, "create", *args)

    assert result.returncode != 0
    assert not root_of(repo).exists()


def test_create_refuses_when_main_has_uncommitted_tracked_changes(repo: Path) -> None:
    (repo / "a.txt").write_text("dirty\n")

    result = wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")

    assert result.returncode != 0
    assert "未提交" in result.stderr
    assert manifest_rows(repo) == []


def test_create_refuses_duplicate_task(repo: Path) -> None:
    assert wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena").returncode == 0

    result = wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")

    assert result.returncode != 0
    assert len(manifest_rows(repo)) == 1


def test_create_refuses_inside_a_linked_worktree(repo: Path) -> None:
    assert wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena").returncode == 0
    linked = root_of(repo) / "wt-login-1"

    result = wt(linked, "create", "--task", "nested", "--count", "1", "--purpose", "arena")

    assert result.returncode != 0
    assert len(manifest_rows(repo)) == 1


# ---- export / try / apply ---------------------------------------------------


def edit_candidate(repo: Path, index: int, content: str) -> Path:
    path = root_of(repo) / f"wt-login-{index}"
    (path / "a.txt").write_text(content)
    (path / "new.txt").write_text(f"new {index}\n")
    return path


def test_export_patch_contains_modified_and_new_files(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")
    out = repo.parent / "c1.patch"

    result = wt(repo, "export", "--task", "login", "--index", "1", "--out", str(out))

    assert result.returncode == 0, result.stderr
    patch = out.read_text()
    assert "+changed" in patch
    assert "new.txt" in patch
    # The candidate's own index stays untouched: export must not stage anything there.
    assert git(root_of(repo) / "wt-login-1", "diff", "--cached", "--name-only").strip() == ""


def test_try_runs_command_in_main_repo_and_reverts(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")
    check_cmd = "import pathlib,sys; sys.exit(0 if pathlib.Path('a.txt').read_text()=='changed\\n' and pathlib.Path('new.txt').exists() else 3)"

    result = wt(repo, "try", "--task", "login", "--index", "1", "--", sys.executable, "-c", check_cmd)

    assert result.returncode == 0, result.stderr
    assert "exit=0" in result.stdout
    assert (repo / "a.txt").read_text() == "original\n"
    assert not (repo / "new.txt").exists()
    assert git(repo, "status", "--porcelain").strip() == ""


def test_try_reports_failing_command_and_still_reverts(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")

    result = wt(repo, "try", "--task", "login", "--index", "1", "--", sys.executable, "-c", "raise SystemExit(5)")

    assert result.returncode == 0, result.stderr
    assert "exit=5" in result.stdout
    assert git(repo, "status", "--porcelain").strip() == ""


def test_try_refuses_when_main_is_dirty(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")
    (repo / "stray.txt").write_text("x\n")

    result = wt(repo, "try", "--task", "login", "--index", "1", "--", "true")

    assert result.returncode != 0
    assert (repo / "a.txt").read_text() == "original\n"


def test_apply_brings_candidate_changes_into_main(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")

    result = wt(repo, "apply", "--task", "login", "--index", "1")

    assert result.returncode == 0, result.stderr
    assert (repo / "a.txt").read_text() == "changed\n"
    assert (repo / "new.txt").read_text() == "new 1\n"


# ---- remove -----------------------------------------------------------------


def test_remove_refuses_unexported_changes_without_force(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")

    result = wt(repo, "remove", "--task", "login")

    assert result.returncode != 0
    assert (root_of(repo) / "wt-login-1").exists()


def test_remove_with_force_deletes_dirs_branches_manifest_and_empty_root(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "2", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")

    result = wt(repo, "remove", "--task", "login", "--force")

    assert result.returncode == 0, result.stderr
    assert not root_of(repo).exists()
    assert git(repo, "branch", "--list", "wt-*").strip() == ""
    assert manifest_rows(repo) == []
    assert git(repo, "worktree", "list").count("\n") == 1


def test_remove_without_changes_needs_no_force(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")

    assert wt(repo, "remove", "--task", "login").returncode == 0


# ---- check ------------------------------------------------------------------


def test_check_passes_on_clean_repo(repo: Path) -> None:
    result = wt(repo, "check", "--strict")

    assert result.returncode == 0, result.stdout + result.stderr


def test_check_strict_fails_while_task_is_active(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")

    assert wt(repo, "check").returncode == 0
    assert wt(repo, "check", "--strict").returncode == 1


def test_check_flags_worktree_created_outside_script(repo: Path) -> None:
    git(repo, "worktree", "add", "-q", str(repo.parent / "rogue"), "-b", "rogue")

    result = wt(repo, "check")

    assert result.returncode == 1
    assert "rogue" in result.stdout


def test_check_flags_build_artifacts_inside_managed_worktree(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    (root_of(repo) / "wt-login-1" / "node_modules").mkdir()
    (root_of(repo) / "wt-login-1" / "node_modules" / "x.js").write_text("")

    result = wt(repo, "check")

    assert result.returncode == 1
    assert "node_modules" in result.stdout


def test_check_flags_leftover_wt_branch_without_worktree(repo: Path) -> None:
    git(repo, "branch", "wt-ghost-1")

    result = wt(repo, "check")

    assert result.returncode == 1
    assert "wt-ghost-1" in result.stdout


def test_check_flags_unknown_directory_under_worktree_root(repo: Path) -> None:
    root_of(repo).mkdir()
    (root_of(repo) / "stray").mkdir()

    result = wt(repo, "check")

    assert result.returncode == 1
    assert "stray" in result.stdout


def test_list_shows_active_entries(repo: Path) -> None:
    wt(repo, "create", "--task", "login", "--count", "1", "--purpose", "arena")
    edit_candidate(repo, 1, "changed\n")

    result = wt(repo, "list")

    assert result.returncode == 0
    assert "wt-login-1" in result.stdout
    assert "有改动" in result.stdout


def test_repo_option_runs_against_given_repository_from_elsewhere(repo: Path) -> None:
    result = wt(repo.parent, "--repo", str(repo), "create", "--task", "login", "--count", "1", "--purpose", "arena")

    assert result.returncode == 0, result.stderr
    assert (root_of(repo) / "wt-login-1").exists()
    assert wt(repo.parent, "--repo", str(repo), "check", "--strict").returncode == 1
