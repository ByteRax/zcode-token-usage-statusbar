#!/bin/bash
# 单文件选择性部署（应用范围 = ZCode 进程树）：部署前核对运行目录文件仍是分析时的那一份（没被并行会话再改），
# 备份 → 同目录临时文件 → 语法检查 → 原子替换 → 回读哈希。用法：deploy_one.sh <源文件> <运行目录文件名> <预期的运行目录现行哈希前16位> <原因标签>
set -euo pipefail
SRC="$1"; NAME="$2"; WANT="$3"; WHY="$4"
RT="$HOME/.zcode/zcode-token-usage-statusbar"
DST="$RT/$NAME"
TS="$(date +%Y%m%d-%H%M%S)"
cur="$(shasum -a 256 "$DST" | cut -c1-16)"
if [ "$cur" != "$WANT" ]; then echo "STOP: 运行目录 $NAME 现为 $cur，与分析时的 $WANT 不同（可能被并行会话改动），不部署"; exit 3; fi
age=$(( $(date +%s) - $(stat -f %m "$DST") ))
if [ "$age" -lt 60 ]; then echo "STOP: $NAME ${age}s 前刚被写过，疑似有在途写入，不部署"; exit 4; fi
case "$NAME" in
  *.cjs) node --check "$SRC" >/dev/null ;;
  *.js) node --check "$SRC" >/dev/null ;;
esac
BAK="$DST.pre-$WHY-$TS"
cp -p "$DST" "$BAK"
TMP="$RT/.$NAME.new-$TS"
cp "$SRC" "$TMP"
chmod 644 "$TMP"
cmp -s "$TMP" "$SRC" || { echo "FAIL: 临时文件与源不一致，不替换"; rm -f "$TMP"; exit 6; }   # 源已过 node --check；临时文件无扩展名不能再 check，按字节比对
mv -f "$TMP" "$DST"
new="$(shasum -a 256 "$DST" | cut -c1-16)"
src="$(shasum -a 256 "$SRC" | cut -c1-16)"
echo "deployed $NAME: $cur -> $new (源 $src) mtime=$(stat -f '%Sm' -t '%m-%d %H:%M:%S' "$DST") 备份=$(basename "$BAK")"
[ "$new" = "$src" ] || { echo "FAIL: 回读哈希与源不一致"; exit 5; }
