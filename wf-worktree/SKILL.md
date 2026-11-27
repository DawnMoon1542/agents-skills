---
name: wf-worktree
description: 需要多个代理同时修改同一仓库的代码、又不能互相覆盖时使用——只服务 arena 的写代码候选与 wf-dispatching-parallel-agents 中会写代码的竞速任务。通过脚本在固定位置创建、登记、导出、试测和删除 git worktree；worktree 内只允许修改文件，测试与构建一律在主仓库进行。直接运行 git worktree 已被权限规则禁止。
---

# 受管 worktree

worktree 让同一个仓库同时拥有多个工作目录，每个目录检出一个分支。这里只在多个候选需要同时写代码时使用，并且只能通过 `scripts/wf_worktree.py` 操作。

## 适用范围

| 场景 | 是否使用 |
|---|---|
| arena 中写代码的候选 | 使用，`--purpose arena` |
| 会修改文件的并行竞速（wf-dispatching-parallel-agents） | 使用，`--purpose race` |
| 只读任务：调研、审查、诊断、写方案 | 不使用，结果写到 `tmp/` |
| 修改不同文件的分片任务 | 不使用，在主仓库按文件分片 |
| wf-smart-exec-plan、wf-smart-exec-plan-workflow 的执行过程 | 禁止 |
| Agent 工具的 `isolation: "worktree"` 参数 | 禁止 |

## 位置与命名

仓库 `~/Projects/capsule-os-v1` 的 worktree 一律放在 `~/Projects/capsule-os-v1-worktree/<分支名>`，即仓库同级目录下的 `<仓库目录名>-worktree/`。分支名为 `wt-<任务>-<序号>`，目录名与分支名相同。

每个受管 worktree 登记在 `<仓库>/.git/wf-worktrees.tsv`。这个文件位于 `.git` 内，不会被提交，`check` 用它区分受管与未登记的 worktree。

## worktree 内的限制

worktree 内只允许读取和修改文件。以下操作一律在主仓库进行：运行测试、启动服务、安装依赖、构建，以及任何需要 `node_modules`、`.venv` 或构建产物的命令。

- 派给 Claude 子代理的任务说明中写明这一限制，并给出 worktree 的绝对路径。
- 派给外部模型时使用 `external-agent.sh` 的 `edit` 模式：`claude` 方式禁用 Bash；`codex` 方式无法禁用命令，只能在提示中禁止。
- 新建的 worktree 只含 git 跟踪的文件，运行测试、安装或构建会留下被忽略的文件。`check` 把这些文件报告为违规。

## 命令

所有命令从主仓库运行，或用 `--repo <主仓库路径>` 指定：

```bash
uv run python ~/.agents/skills/wf-worktree/scripts/wf_worktree.py --repo <主仓库> <命令> ...
```

| 命令 | 作用 |
|---|---|
| `create --task <slug> --count <N> --purpose arena\|race [--base <ref>]` | 创建 N 个 worktree 并登记。主仓库有未提交的跟踪改动、任务已存在、在 linked worktree 内调用时拒绝执行 |
| `list` | 列出受管 worktree 及是否有改动 |
| `export --task <slug> --index <n> --out <文件>` | 把候选相对起点的全部改动（含新文件）导出为补丁，不改动候选自身的暂存区 |
| `try --task <slug> --index <n> -- <命令>` | 把候选补丁应用到主仓库，在主仓库运行命令，输出 `exit=<退出码>`，然后撤销补丁。要求主仓库干净 |
| `apply --task <slug> --index <n>` | 把选定候选的改动应用到主仓库工作区，不提交。要求主仓库干净 |
| `remove --task <slug> [--force]` | 删除该任务全部 worktree、`wt-*` 分支和登记；候选仍有改动时需要 `--force`；目录为空时一并删除 `<仓库目录名>-worktree/` |
| `check [--strict]` | 检查未登记的 worktree、失效登记、孤立的 `wt-*` 分支、目录下的未知条目、受管 worktree 中被忽略的产物、`.claude/worktrees/`；`--strict` 把尚未删除的受管 worktree 也算作问题 |

退出码：0 成功；1 `check` 发现问题；2 拒绝执行或失败；4 `try` 之后主仓库未能恢复，需要人工检查。

## 标准流程

1. 主仓库提交或处理完未提交的改动。
2. `create` 创建 N 个 worktree，记下输出的路径。
3. 每个候选只在自己的路径里修改文件。
4. 主代理对每个候选运行 `try`，在主仓库执行测试，记录各自的结果。
5. 选定候选后运行 `apply`；需要嫁接其他候选的片段时，用 `export` 导出补丁，从中取用。
6. 在主仓库照常测试、审查、提交。
7. `remove --force` 删除全部 worktree，再运行 `check --strict`，结果为 0 才算完成，并写入报告。

结果始终通过补丁回到主仓库，`wt-*` 分支不合并进任何分支。

## 防止绕过

- Claude Code：`~/.claude/settings.json` 的 `permissions.deny` 拦截 `git worktree`、`git -C … worktree`、`git --git-dir… worktree`、`git --work-tree… worktree`。脚本内部调用 git 不受这些规则影响。
- codex：`~/.codex/rules/default.rules` 中的 `prefix_rule(pattern=["git", "worktree"], decision="forbidden")`。带 `-C` 的写法这条规则拦不住，靠 codex 沙箱不允许写 `.git` 与 `check` 事后检出。
- 少见写法，例如 `git -c <配置> worktree`，规则拦不住，由 `check` 检出。
