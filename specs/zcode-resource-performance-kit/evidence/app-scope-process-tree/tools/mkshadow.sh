#!/bin/bash
# 影子根：顶层条目软链到工作树（除 tests / overlay.js / 大目录），tests 真实拷贝，
# overlay.js 放合并件——让「读产物的测试」读到的就是待部署的超集，而不是工作树产物。
set -euo pipefail
WT="${RC_WT:-$HOME/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center}"   # 工作树：RC_WT 或 HOME 下默认位置
SH=/tmp/rc-guard/merge/shadow
MERGED="${1:?合并件路径}"
rm -rf "$SH"; mkdir -p "$SH"
shopt -s dotglob
for e in "$WT"/*; do
  n="$(basename "$e")"
  case "$n" in
    .git|tests|overlay.js|dist|node_modules|.worktrees|specs) continue ;;
  esac
  ln -s "$e" "$SH/$n"
done
# specs：只链轻量部分，evidence / designs 留空目录（测试不读它们）
mkdir -p "$SH/specs/zcode-resource-performance-kit"
for e in "$WT"/specs/*; do
  n="$(basename "$e")"
  if [ "$n" = "zcode-resource-performance-kit" ]; then
    for f in "$e"/* "$e"/.[!.]*; do
      [ -e "$f" ] || continue
      b="$(basename "$f")"
      case "$b" in
        evidence|designs) mkdir -p "$SH/specs/zcode-resource-performance-kit/$b" ;;
        *) ln -s "$f" "$SH/specs/zcode-resource-performance-kit/$b" ;;
      esac
    done
  else
    ln -s "$e" "$SH/specs/$n"
  fi
done
cp -R "$WT/tests" "$SH/tests"
cp "$MERGED" "$SH/overlay.js"
echo "shadow ok: overlay=$(shasum -a 256 "$SH/overlay.js" | cut -c1-16) entries=$(ls -A "$SH" | wc -l | tr -d ' ')"
