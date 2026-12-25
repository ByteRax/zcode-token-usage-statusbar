#!/bin/bash
# 采集本目录 perf/ 的命令（2026-12-25 实跑的那一份；两侧同机同会话，同轮交替各采一段，外加 p01 的 CPU Profile）。
# 用法：perf-ab.sh <候选仓库根> <基线仓库根> <输出目录>
# 工装是 scripts/snowfx52r2_preview.mjs：候选侧在工装里的标签固定叫 snowfx52r2、基线侧叫 baseline（文件名沿用）。
CAND=${1:?候选仓库根}
BASE=${2:?基线仓库根}
OUT=${3:?输出目录}
S=$CAND/scripts/snowfx52r2_preview.mjs
rm -rf "$OUT"; mkdir -p "$OUT"
cd "$CAND" || exit 2
echo "start $(date +%H:%M:%S) baseline=$BASE@$(git -C "$BASE" rev-parse --short HEAD) dirty=[$(git -C "$BASE" status --porcelain | wc -l | tr -d ' ')] candidate=$CAND@$(git rev-parse --short HEAD) diff=[$(git diff --stat | tail -1)]"
node "$S" --root "$CAND" --baseline-root "$BASE" --out "$OUT/normal" --perf 30 --perf-warmup 10 > "$OUT/normal.log" 2>&1; echo "normal exit=$? $(date +%H:%M:%S)"
node "$S" --root "$CAND" --baseline-root "$BASE" --out "$OUT/heavy" --scene p05-plow-heavy,p06-plow-narrow,p11-max-heavy --perf 40 --perf-warmup 10 > "$OUT/heavy.log" 2>&1; echo "heavy exit=$? $(date +%H:%M:%S)"
node "$S" --root "$CAND" --baseline-root "$BASE" --out "$OUT/popup" --scene p08-model-popup --perf 30 --perf-warmup 10 > "$OUT/popup.log" 2>&1; echo "popup exit=$? $(date +%H:%M:%S)"
node "$S" --root "$CAND" --baseline-root "$BASE" --out "$OUT/profile" --scene p01-dark-wide --perf 20 --profile 20 > "$OUT/profile.log" 2>&1; echo "profile exit=$? $(date +%H:%M:%S)"
echo perf-ab-done
