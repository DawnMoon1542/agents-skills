#!/usr/bin/env bash
# 把本仓库的一级技能链接到 Claude Code 的技能目录。
# 只创建缺失的链接；已有文件、目录或指向别处的链接一律跳过并报告，不删除、不覆盖。
#
# 用法：
#   scripts/link-claude-skills.sh            # 建立缺失的链接
#   scripts/link-claude-skills.sh --prune    # 另外删除指向本仓库但目标已消失的断链
#   CLAUDE_SKILLS_DIR=/path scripts/link-claude-skills.sh
#
# 退出码：0 全部一致；1 存在冲突、断链或前置条件不满足。

set -euo pipefail

usage() {
  sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

ROOT=$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DST="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
PRUNE=0

for arg in "$@"; do
  case "$arg" in
    --prune) PRUNE=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      printf '未知参数：%s\n' "$arg" >&2
      exit 1
      ;;
  esac
done

if [ ! -d "$ROOT/.git" ]; then
  printf '错误：%s 不是 Git 仓库\n' "$ROOT" >&2
  exit 1
fi

mkdir -p "$DST"
DST=$(cd -P "$DST" && pwd)

# 计算 src 相对 link_dir 的路径。两端都先取物理路径，避免 DST 经过符号链接目录
# 时，链接中的 .. 按物理路径解析而落到错误位置。
relpath() {
  local src=$1 link_dir=$2
  local IFS=/
  local -a s d
  read -r -a s <<< "${src#/}"
  read -r -a d <<< "${link_dir#/}"
  local i=0
  while [ "$i" -lt "${#s[@]}" ] && [ "$i" -lt "${#d[@]}" ] && [ "${s[$i]}" = "${d[$i]}" ]; do
    i=$((i + 1))
  done
  local rel=""
  local j=$i
  while [ "$j" -lt "${#d[@]}" ]; do
    rel="${rel}../"
    j=$((j + 1))
  done
  j=$i
  while [ "$j" -lt "${#s[@]}" ]; do
    rel="${rel}${s[$j]}"
    if [ "$j" -lt "$((${#s[@]} - 1))" ]; then
      rel="${rel}/"
    fi
    j=$((j + 1))
  done
  printf '%s' "${rel:-.}"
}

# 词法规范化，只处理 . 与 ..，不跟随符号链接；用于判断断链是否属于本仓库。
normalize() {
  local path=$1
  local IFS=/
  local -a parts out
  read -r -a parts <<< "$path"
  local part
  for part in "${parts[@]}"; do
    case "$part" in
      ''|.) ;;
      ..)
        if [ "${#out[@]}" -gt 0 ]; then
          unset 'out[${#out[@]}-1]'
        fi
        ;;
      *) out+=("$part") ;;
    esac
  done
  local IFS=/
  printf '/%s' "${out[*]}"
}

names=()

for p in "$ROOT"/*; do
  name=$(basename "$p")
  if [ -L "$p" ]; then
    names+=("$name")
  elif [ -d "$p" ] && [ -f "$p/SKILL.md" ]; then
    names+=("$name")
  fi
done

# search-skills 是三个技能的外层目录，链接整个目录才能在 Claude Code 中按路径读取。
if [ -d "$ROOT/search-skills" ] && [ -f "$ROOT/search-skills/search-layer/SKILL.md" ]; then
  names+=("search-skills")
fi

created=0
skipped=0
conflicts=0
pruned=0

for name in "${names[@]}"; do
  # .gitignore 中的目录是本机自行安装的技能（如 lark-*），不纳入本仓库管理的链接。
  if git -C "$ROOT" check-ignore -q -- "$name"; then
    continue
  fi

  src="$ROOT/$name"
  link="$DST/$name"
  rel=$(relpath "$src" "$DST")

  if [ -L "$link" ]; then
    if [ "$(readlink "$link")" = "$rel" ]; then
      skipped=$((skipped + 1))
    else
      printf '冲突：%s 已指向 %s，期望 %s\n' "$link" "$(readlink "$link")" "$rel" >&2
      conflicts=$((conflicts + 1))
    fi
  elif [ -e "$link" ]; then
    printf '冲突：%s 是已有文件或目录\n' "$link" >&2
    conflicts=$((conflicts + 1))
  else
    ln -s "$rel" "$link"
    created=$((created + 1))
  fi
done

# 只清理指向本仓库、但目标已不存在的链接；其余断链只报告。
broken=0
for p in "$DST"/*; do
  if [ ! -L "$p" ]; then
    continue
  fi
  if [ -e "$p" ]; then
    continue
  fi
  target=$(readlink "$p")
  case "$target" in
    /*) resolved=$target ;;
    *) resolved="$DST/$target" ;;
  esac
  resolved=$(normalize "$resolved")
  case "$resolved" in
    "$ROOT"/*)
      if [ "$PRUNE" -eq 1 ]; then
        rm "$p"
        pruned=$((pruned + 1))
      else
        printf '断链：%s -> %s\n' "$p" "$target" >&2
        broken=$((broken + 1))
      fi
      ;;
    *)
      printf '断链（不归本仓库管理）：%s -> %s\n' "$p" "$target" >&2
      broken=$((broken + 1))
      ;;
  esac
done

printf '新建 %d，已存在 %d，冲突 %d，清理断链 %d，剩余断链 %d\n' \
  "$created" "$skipped" "$conflicts" "$pruned" "$broken"
git -C "$ROOT" log -1 --oneline

if [ "$conflicts" -ne 0 ] || [ "$broken" -ne 0 ]; then
  exit 1
fi
