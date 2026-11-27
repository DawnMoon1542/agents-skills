#!/usr/bin/env bash
# 以无界面会话调用其他模型，作为独立方案者、外部实现者或独立审查者。
#
# 用法：
#   external-agent.sh --runner claude|codex --model <ID> --dir <工作目录> --mode read|write|edit \
#     --prompt <提示文件> --out <结果文件> [--effort <档位>]
#
# runner claude：claude -p，可用 ~/.claude/settings.json modelPicker 中的模型。
#   read  模式：plan 权限，禁止编辑类工具。
#   write 模式：acceptEdits 权限并放行 Bash 以运行测试；git 写操作、安装依赖与联网命令被拒绝规则拦截。
#   edit  模式：acceptEdits 权限并禁用 Bash，只能读写文件。用于 wf-worktree 创建的 worktree，那里不运行任何命令。
# runner codex：codex exec，可用 codex 模型目录（config.toml 的 model_catalog_json）中的模型。
#   read  模式：read-only 沙箱。
#   write 模式：workspace-write 沙箱，沙箱内 .git 不可写，因此无法提交。
#   edit  模式：与 write 相同的沙箱；codex 无法禁用命令执行，只能在提示中禁止，由 wf-worktree check 检出产物。
#   两种模式都固定 approval_policy=never：本机 codex 配置了自动审批，不关闭时沙箱拒绝后的提权申请会被自动批准。
# write 与 edit 模式结束后校验 HEAD 与当前分支未变化，变化即以退出码 3 报告。
#
# --timeout <秒>：默认 540，低于 Bash 工具 600 秒上限。超时后结束整个子进程组并以退出码 2 报告，
#   避免调用方的 Bash 已被中断而外部模型仍在改文件。
# 工作目录是 git 仓库且结果文件位于其中时，自动把结果文件所在目录写入 .git/info/exclude，
#   派发文件因此不出现在 git status 中，不会被误判为脏工作区或被提交。
#
# 退出码：0 成功；1 参数错误；2 模型调用失败或超时（结果文件缺失或为空）；3 write 或 edit 模式下 Git 状态被改动。
# 结果文件之外，同目录下生成 <结果文件>.log 保存 stderr，便于定位网关错误。

set -u

runner="claude" model="" dir="" mode="" prompt="" out="" effort="" timeout_s=540
while [ $# -gt 0 ]; do
  case "$1" in
    --runner) runner="$2"; shift 2 ;;
    --model) model="$2"; shift 2 ;;
    --dir) dir="$2"; shift 2 ;;
    --mode) mode="$2"; shift 2 ;;
    --prompt) prompt="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --effort) effort="$2"; shift 2 ;;
    --timeout) timeout_s="$2"; shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done

if [ -z "$model" ] || [ -z "$dir" ] || [ -z "$prompt" ] || [ -z "$out" ]; then
  echo "缺少必需参数，见脚本头部用法" >&2
  exit 1
fi
if [ "$mode" != "read" ] && [ "$mode" != "write" ] && [ "$mode" != "edit" ]; then
  echo "--mode 只能是 read、write 或 edit" >&2
  exit 1
fi
if [ "$runner" != "claude" ] && [ "$runner" != "codex" ]; then
  echo "--runner 只能是 claude 或 codex" >&2
  exit 1
fi
if [ ! -d "$dir" ] || [ ! -f "$prompt" ]; then
  echo "工作目录或提示文件不存在" >&2
  exit 1
fi

# 进入工作目录后再读写，相对路径需先转为绝对路径。
prompt="$(cd "$(dirname "$prompt")" && pwd)/$(basename "$prompt")"
mkdir -p "$(dirname "$out")"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"

dir="$(cd "$dir" && pwd)"

args=(-p --model "$model" --output-format text)
if [ -n "$effort" ]; then
  args+=(--effort "$effort")
fi
if [ "$runner" = "codex" ]; then
  sandbox="read-only"
  if [ "$mode" != "read" ]; then
    sandbox="workspace-write"
  fi
  args=(exec -m "$model" -s "$sandbox" -c 'approval_policy="never"' -C "$dir" --skip-git-repo-check -o "$out")
  if [ -n "$effort" ]; then
    args+=(-c "model_reasoning_effort=\"${effort}\"")
  fi
elif [ "$mode" = "read" ]; then
  args+=(--permission-mode plan --disallowedTools "Edit" "Write" "NotebookEdit")
elif [ "$mode" = "edit" ]; then
  args+=(--permission-mode acceptEdits --disallowedTools "Bash" "WebFetch" "WebSearch")
else
  # 只拦截会改变仓库历史、依赖或外部状态的命令；文件编辑由 acceptEdits 放行。
  # 拒绝规则优先于放行规则：Bash 整体放行以便运行测试，下列命令仍被拦截。
  args+=(--permission-mode acceptEdits --allowedTools "Bash" --disallowedTools
    "Bash(git commit:*)" "Bash(git push:*)" "Bash(git merge:*)" "Bash(git rebase:*)"
    "Bash(git reset:*)" "Bash(git checkout:*)" "Bash(git switch:*)" "Bash(git stash:*)"
    "Bash(git worktree:*)" "Bash(pnpm add:*)" "Bash(npm install:*)" "Bash(uv add:*)"
    "Bash(curl:*)" "Bash(wget:*)" "WebFetch" "WebSearch")
fi

# 派发文件只在本地留存：把结果文件目录登记到仓库的 .git/info/exclude。
if git -C "$dir" rev-parse --git-dir >/dev/null 2>&1; then
  top=$(git -C "$dir" rev-parse --show-toplevel)
  out_dir=$(dirname "$out")
  case "$out_dir/" in
    "$top"/*)
      rel="${out_dir#"$top"}/"
      exclude=$(git -C "$dir" rev-parse --git-path info/exclude)
      case "$exclude" in /*) ;; *) exclude="$dir/$exclude" ;; esac
      mkdir -p "$(dirname "$exclude")"
      touch "$exclude"
      grep -qxF "$rel" "$exclude" || echo "$rel" >> "$exclude"
      ;;
  esac
fi

before_head="" before_branch=""
if [ "$mode" != "read" ] && git -C "$dir" rev-parse --git-dir >/dev/null 2>&1; then
  before_head=$(git -C "$dir" rev-parse HEAD 2>/dev/null)
  before_branch=$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null)
fi

# 开启作业控制，让后台子进程自成进程组，超时时可整组结束，连带外部模型派生的进程。
set -m
rm -f "$out" "$out.timeout"
if [ "$runner" = "codex" ]; then
  # codex 用 -o 写最终回复，stdout 为过程输出，与 stderr 一并留作日志。
  codex "${args[@]}" < "$prompt" > "$out.log" 2>&1 &
else
  (cd "$dir" && exec claude "${args[@]}" < "$prompt") > "$out" 2> "$out.log" &
fi
child=$!
(
  sleep "$timeout_s"
  if kill -0 "$child" 2>/dev/null; then
    touch "$out.timeout"
    kill -TERM -- "-$child" 2>/dev/null
    sleep 5
    kill -KILL -- "-$child" 2>/dev/null
  fi
) &
watchdog=$!
# 正常结束时会结束 watchdog，disown 避免 bash 打印作业终止通知。
disown "$watchdog" 2>/dev/null
wait "$child"
status=$?
kill -TERM -- "-$watchdog" 2>/dev/null
set +m

if [ -f "$out.timeout" ]; then
  rm -f "$out.timeout"
  echo "模型调用超时：超过 ${timeout_s} 秒，已结束子进程组，详见 $out.log" >&2
  exit 2
fi
if [ $status -ne 0 ] || [ ! -s "$out" ]; then
  echo "模型调用失败：exit=${status}，详见 $out.log" >&2
  exit 2
fi
# 网关不可用时 claude 仍可能以 0 退出并只输出一行错误说明。
if grep -q "There's an issue with the selected model" "$out"; then
  echo "模型不可用：${model}，详见 $out" >&2
  exit 2
fi

if [ -n "$before_head" ]; then
  after_head=$(git -C "$dir" rev-parse HEAD 2>/dev/null)
  after_branch=$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null)
  if [ "$after_head" != "$before_head" ] || [ "$after_branch" != "$before_branch" ]; then
    echo "Git 状态被改动：HEAD $before_head -> ${after_head}，分支 $before_branch -> $after_branch" >&2
    exit 3
  fi
fi
exit 0
