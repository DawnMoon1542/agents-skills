"""Managed git worktrees for parallel candidates that edit code.

Worktrees live in a fixed sibling directory of the main repository:
``<repo-parent>/<repo-dir-name>-worktree/<branch>``, with branches named
``wt-<task>-<index>``. Every worktree created here is recorded in
``<git-common-dir>/wf-worktrees.tsv`` so ``check`` can tell managed worktrees from
ones created by hand.

Worktrees are for editing only. Tests, services, dependency installs and builds run
in the main repository through ``try``; ``check`` reports any git-ignored file that
appears inside a managed worktree, because a fresh worktree holds tracked files only.

Usage: wf_worktree.py [--repo DIR] <command> ...

Commands:
    create --task SLUG --count N --purpose arena|race [--base REF]
    list
    export --task SLUG --index N --out FILE
    try --task SLUG --index N -- CMD [ARGS...]
    apply --task SLUG --index N
    remove --task SLUG [--force]
    check [--strict]

Exit codes: 0 success; 1 check found problems; 2 refused or failed; 4 main
repository could not be restored after ``try`` (inspect it by hand).
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
PURPOSES = ("arena", "race")
BRANCH_PREFIX = "wt-"
MANIFEST_NAME = "wf-worktrees.tsv"
MANIFEST_HEADER = ["task", "index", "branch", "path", "base_sha", "purpose", "created_at"]


class Refused(Exception):
    """A precondition failed; the message is shown to the caller."""


@dataclass(frozen=True)
class Entry:
    """One managed worktree as recorded in the manifest."""

    task: str
    index: int
    branch: str
    path: Path
    base_sha: str
    purpose: str
    created_at: str

    def row(self) -> list[str]:
        return [self.task, str(self.index), self.branch, str(self.path), self.base_sha, self.purpose, self.created_at]


def git(cwd: Path, *args: str, check: bool = True, env: dict[str, str] | None = None) -> str:
    """Run git in cwd and return stdout; raise Refused on failure when check is set."""
    result = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, env={**os.environ, **(env or {})}
    )
    if check and result.returncode != 0:
        raise Refused(f"git {' '.join(args)} 失败：{result.stderr.strip()}")
    return result.stdout


@dataclass(frozen=True)
class Repo:
    """The main repository the worktrees belong to."""

    top: Path
    common_dir: Path

    @property
    def root(self) -> Path:
        return self.top.parent / f"{self.top.name}-worktree"

    @property
    def manifest(self) -> Path:
        return self.common_dir / MANIFEST_NAME


def locate_repo(cwd: Path, allow_linked: bool = False) -> Repo:
    """Resolve the main repository from cwd.

    Refuses inside a linked worktree unless allow_linked is set, so candidates cannot
    spawn nested worktrees.
    """
    try:
        top = Path(git(cwd, "rev-parse", "--show-toplevel").strip()).resolve()
        git_dir = Path(git(cwd, "rev-parse", "--absolute-git-dir").strip()).resolve()
        common = Path(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").strip()).resolve()
    except Refused as exc:
        raise Refused(f"当前目录不在 git 仓库中：{exc}") from exc
    if git_dir != common:
        if not allow_linked:
            raise Refused("当前目录是一个 linked worktree，只能在主仓库中运行本命令")
        top = common.parent
    return Repo(top=top, common_dir=common)


def read_manifest(repo: Repo) -> list[Entry]:
    if not repo.manifest.exists():
        return []
    entries: list[Entry] = []
    for line in repo.manifest.read_text().splitlines()[1:]:
        if not line.strip():
            continue
        task, index, branch, path, base, purpose, created = line.split("\t")
        entries.append(Entry(task, int(index), branch, Path(path), base, purpose, created))
    return entries


def write_manifest(repo: Repo, entries: list[Entry]) -> None:
    if not entries:
        repo.manifest.unlink(missing_ok=True)
        return
    lines = ["\t".join(MANIFEST_HEADER)] + ["\t".join(e.row()) for e in entries]
    repo.manifest.write_text("\n".join(lines) + "\n")


def find_entry(repo: Repo, task: str, index: int) -> Entry:
    for entry in read_manifest(repo):
        if entry.task == task and entry.index == index:
            return entry
    raise Refused(f"清单中没有任务 {task} 的第 {index} 个 worktree")


def tracked_changes(path: Path) -> str:
    return git(path, "status", "--porcelain", "--untracked-files=no").strip()


def all_changes(path: Path) -> str:
    return git(path, "status", "--porcelain", "--untracked-files=all").strip()


def candidate_patch(entry: Entry) -> str:
    """Diff the candidate's working tree, including new files, against its base.

    A throwaway index keeps the candidate's real index untouched.
    """
    index_file = Path(git(entry.path, "rev-parse", "--git-path", "wf-export-index").strip())
    if not index_file.is_absolute():
        index_file = entry.path / index_file
    env = {"GIT_INDEX_FILE": str(index_file)}
    try:
        git(entry.path, "read-tree", entry.base_sha, env=env)
        git(entry.path, "add", "-A", env=env)
        return git(entry.path, "diff", "--cached", "--binary", entry.base_sha, env=env)
    finally:
        index_file.unlink(missing_ok=True)


def cmd_create(repo: Repo, task: str, count: int, purpose: str, base: str) -> None:
    if not SLUG_RE.match(task):
        raise Refused("--task 只能包含小写字母、数字和连字符，且以字母或数字开头")
    if count < 1:
        raise Refused("--count 至少为 1")
    if purpose not in PURPOSES:
        raise Refused(f"--purpose 只能是 {' 或 '.join(PURPOSES)}；其他场景不得使用 worktree")
    if tracked_changes(repo.top):
        raise Refused("主仓库有未提交的改动，候选的起点会不一致；先提交或处理这些改动")
    if any(e.task == task for e in read_manifest(repo)):
        raise Refused(f"任务 {task} 已存在，先 remove 再重新创建")
    base_sha = git(repo.top, "rev-parse", "--verify", f"{base}^{{commit}}").strip()

    planned: list[Entry] = []
    now = dt.datetime.now().isoformat(timespec="seconds")
    for index in range(1, count + 1):
        branch = f"{BRANCH_PREFIX}{task}-{index}"
        path = repo.root / branch
        if git(repo.top, "branch", "--list", branch).strip():
            raise Refused(f"分支 {branch} 已存在")
        if path.exists():
            raise Refused(f"目录 {path} 已存在")
        planned.append(Entry(task, index, branch, path, base_sha, purpose, now))

    repo.root.mkdir(exist_ok=True)
    for entry in planned:
        git(repo.top, "worktree", "add", "-q", "-b", entry.branch, str(entry.path), base_sha)
        # Register after each success so a mid-way failure still leaves a removable record.
        write_manifest(repo, read_manifest(repo) + [entry])
        print(entry.path)


def cmd_list(repo: Repo) -> None:
    entries = read_manifest(repo)
    if not entries:
        print("没有受管 worktree")
        return
    for entry in entries:
        if not entry.path.exists():
            state = "目录缺失"
        elif all_changes(entry.path):
            state = "有改动"
        else:
            state = "无改动"
        print(f"{entry.task}\t{entry.index}\t{entry.branch}\t{entry.path}\t{entry.base_sha[:8]}\t{entry.purpose}\t{state}")


def cmd_export(repo: Repo, task: str, index: int, out: Path) -> None:
    entry = find_entry(repo, task, index)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(candidate_patch(entry))
    print(out)


def apply_patch(repo: Repo, patch: str, reverse: bool = False) -> subprocess.CompletedProcess[str]:
    args = ["git", "apply", "--binary"]
    if reverse:
        args.append("-R")
    return subprocess.run(args + ["-"], cwd=repo.top, input=patch, capture_output=True, text=True)


def require_clean_main(repo: Repo) -> None:
    if all_changes(repo.top):
        raise Refused("主仓库工作区不干净（含未跟踪文件）；try 与 apply 需要干净的主仓库")


def cmd_try(repo: Repo, task: str, index: int, command: list[str]) -> int:
    if not command:
        raise Refused("try 需要在 -- 之后给出要在主仓库运行的命令")
    entry = find_entry(repo, task, index)
    require_clean_main(repo)
    patch = candidate_patch(entry)
    applied = apply_patch(repo, patch)
    if applied.returncode != 0:
        raise Refused(f"补丁无法应用到主仓库：{applied.stderr.strip()}")
    try:
        result = subprocess.run(command, cwd=repo.top)
        status = result.returncode
    finally:
        reverted = apply_patch(repo, patch, reverse=True)
    print(f"task={task} index={index} exit={status}")
    if reverted.returncode != 0 or tracked_changes(repo.top):
        print(f"主仓库未能恢复，请手动检查：{reverted.stderr.strip()}", file=sys.stderr)
        return 4
    leftovers = all_changes(repo.top)
    if leftovers:
        # Commands may write untracked outputs that git does not ignore; leave them, but say so.
        print(f"命令在主仓库留下未跟踪文件：\n{leftovers}", file=sys.stderr)
    return 0


def cmd_apply(repo: Repo, task: str, index: int) -> None:
    entry = find_entry(repo, task, index)
    require_clean_main(repo)
    applied = apply_patch(repo, candidate_patch(entry))
    if applied.returncode != 0:
        raise Refused(f"补丁无法应用到主仓库：{applied.stderr.strip()}")
    print(f"已把任务 {task} 第 {index} 个候选的改动应用到主仓库工作区，尚未提交")


def cmd_remove(repo: Repo, task: str, force: bool) -> None:
    entries = read_manifest(repo)
    targets = [e for e in entries if e.task == task]
    if not targets:
        raise Refused(f"清单中没有任务 {task}")
    dirty = [e for e in targets if e.path.exists() and all_changes(e.path)]
    if dirty and not force:
        names = "、".join(e.branch for e in dirty)
        raise Refused(f"{names} 仍有改动；确认不再需要（或已 export / apply）后加 --force")
    for entry in targets:
        if entry.path.exists():
            git(repo.top, "worktree", "remove", "--force", str(entry.path))
        git(repo.top, "branch", "-D", entry.branch, check=False)
    git(repo.top, "worktree", "prune")
    write_manifest(repo, [e for e in entries if e.task != task])
    if repo.root.exists() and not any(repo.root.iterdir()):
        repo.root.rmdir()
    print(f"已删除任务 {task} 的 {len(targets)} 个 worktree 及分支")


def registered_worktrees(repo: Repo) -> list[Path]:
    paths: list[Path] = []
    for line in git(repo.top, "worktree", "list", "--porcelain").splitlines():
        if line.startswith("worktree "):
            paths.append(Path(line[len("worktree "):]).resolve())
    return paths


def cmd_check(repo: Repo, strict: bool) -> int:
    entries = read_manifest(repo)
    managed = {e.path.resolve() for e in entries}
    problems: list[str] = []

    for path in registered_worktrees(repo):
        if path != repo.top and path not in managed:
            problems.append(f"未经脚本创建的 worktree：{path}")
    for entry in entries:
        if not entry.path.exists():
            problems.append(f"清单中的目录已不存在：{entry.path}")
            continue
        if not git(repo.top, "branch", "--list", entry.branch).strip():
            problems.append(f"清单中的分支已不存在：{entry.branch}")
        ignored = git(entry.path, "status", "--porcelain", "--ignored", "--untracked-files=all")
        artifacts = [line[3:] for line in ignored.splitlines() if line.startswith("!! ")]
        if artifacts:
            shown = "、".join(artifacts[:5])
            problems.append(f"{entry.branch} 中出现被忽略的产物（只允许改代码，测试与构建须在主仓库运行）：{shown}")
    known_branches = {e.branch for e in entries}
    for line in git(repo.top, "branch", "--list", f"{BRANCH_PREFIX}*").splitlines():
        branch = line.strip().lstrip("*+ ").strip()
        if branch and branch not in known_branches:
            problems.append(f"没有对应 worktree 的 {BRANCH_PREFIX} 分支：{branch}")
    if repo.root.exists():
        for child in repo.root.iterdir():
            if child.resolve() not in managed:
                problems.append(f"worktree 目录下的未知条目：{child}")
    agent_dir = repo.top / ".claude" / "worktrees"
    if agent_dir.exists() and any(agent_dir.iterdir()):
        problems.append(f"Agent 工具的 worktree 隔离留下的目录：{agent_dir}")
    if strict:
        for entry in entries:
            problems.append(f"尚未删除的受管 worktree：{entry.branch}（{entry.path}）")

    for problem in problems:
        print(problem)
    if not problems:
        print("检查通过：没有残留或违规的 worktree")
        return 0
    return 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", type=Path, default=None, help="主仓库路径，默认当前目录")
    sub = parser.add_subparsers(dest="command", required=True)

    create = sub.add_parser("create")
    create.add_argument("--task", required=True)
    create.add_argument("--count", type=int, required=True)
    create.add_argument("--purpose", required=True)
    create.add_argument("--base", default="HEAD")

    sub.add_parser("list")

    export = sub.add_parser("export")
    export.add_argument("--task", required=True)
    export.add_argument("--index", type=int, required=True)
    export.add_argument("--out", type=Path, required=True)

    trial = sub.add_parser("try")
    trial.add_argument("--task", required=True)
    trial.add_argument("--index", type=int, required=True)
    trial.add_argument("cmd", nargs=argparse.REMAINDER)

    apply = sub.add_parser("apply")
    apply.add_argument("--task", required=True)
    apply.add_argument("--index", type=int, required=True)

    remove = sub.add_parser("remove")
    remove.add_argument("--task", required=True)
    remove.add_argument("--force", action="store_true")

    check = sub.add_parser("check")
    check.add_argument("--strict", action="store_true")
    return parser


def main(argv: list[str] | None = None) -> int:
    """Parse arguments, dispatch to the subcommand and map failures to exit codes."""
    args = build_parser().parse_args(argv)
    cwd = args.repo.resolve() if args.repo else Path.cwd()
    try:
        # list and check are read-only, so they also work from inside a candidate.
        repo = locate_repo(cwd, allow_linked=args.command in ("list", "check"))
        if args.command == "create":
            cmd_create(repo, args.task, args.count, args.purpose, args.base)
        elif args.command == "list":
            cmd_list(repo)
        elif args.command == "export":
            cmd_export(repo, args.task, args.index, args.out.resolve())
        elif args.command == "try":
            command = args.cmd[1:] if args.cmd[:1] == ["--"] else args.cmd
            return cmd_try(repo, args.task, args.index, command)
        elif args.command == "apply":
            cmd_apply(repo, args.task, args.index)
        elif args.command == "remove":
            cmd_remove(repo, args.task, args.force)
        elif args.command == "check":
            return cmd_check(repo, args.strict)
    except Refused as exc:
        print(f"拒绝执行：{exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
