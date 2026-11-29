#!/usr/bin/env bash
# resmon_fixture_accept.sh —— 在独立无头 Chrome 里跑一遍真机验收脚本的全部场景（QA 用，非分发清单成员）。
#
# 用同一个 scripts/resmon_live_accept.cjs（断言 / 截图 / 恢复流程一字不改），只是把 CDP 端口指向本脚本拉起
# 的无头 Chrome：页面 = tests/speed-tooltip-host/host.html（QA composer 复刻）+ 注入的 48px 标题栏壳，
# overlay.js = 工作树原文；V2 帧由 resmon_fixture_feed.cjs 模拟（数据来自真机 store 只读导出）。
# **这是夹具证据，不是真机证据**：Electron 主进程动作（resmon-*）不可达、远端 / 多窗 / 宿主重挂无法覆盖。
# 不碰用户的 ZCode 窗口、运行目录与配置。
#
# 用法：scripts/resmon_fixture_accept.sh <live-samples.json> [--only id,id] [--out <目录>]
#   live-samples.json：真机 store 的一次只读导出（key → sample），见 scripts/resmon_fixture_shots.py 的 --samples
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SAMPLES="${1:?usage: resmon_fixture_accept.sh <live-samples.json> [--only …] [--out …]}"; shift
PORT=9333
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
WORK="$(mktemp -d /tmp/rc-fixture-accept.XXXXXX)"
OUT=""
PASS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    *) PASS+=("$1"); shift ;;
  esac
done
[ -x "$CHROME" ] || { echo "NO_CHROME: $CHROME" >&2; exit 2; }
[ -f "$SAMPLES" ] || { echo "NO_SAMPLES: $SAMPLES" >&2; exit 2; }
trap 'kill ${FEED_PID:-} ${CHROME_PID:-} 2>/dev/null || true' EXIT

# 1) 页面：host.html 原文 + overlay 绝对 file URL + 标题栏壳 + 预置开关
python3 -B - "$ROOT" "$WORK" "$SAMPLES" <<'PYEOF'
import pathlib, re, sys
root, work = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
host = (root / "tests" / "speed-tooltip-host" / "host.html").read_text(encoding="utf-8")
page = host.replace("__OVERLAY_URL__", (root / "overlay.js").as_uri())
header = '''<header data-testid="workspace-header" style="height:48px;box-sizing:border-box;padding:8px;-webkit-app-region:drag;flex:none;border-bottom:1px solid var(--color-border,rgba(255,255,255,.08))">
  <div style="display:flex;align-items:center;gap:8px;height:32px;padding-left:232px">
    <div style="flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px">
      <button type="button" data-testid="workspace-path" style="display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--color-foreground-subtle,#9ca3af);font-size:14px;max-width:260px;overflow:hidden;white-space:nowrap">会话标题占位</button>
      <span style="color:var(--color-foreground-subtle,#9ca3af)">···</span>
    </div>
    <div style="flex:none;display:flex;align-items:center;gap:8px">
      <button type="button" data-testid="workspace-share" aria-label="分享" style="width:28px;height:28px;border:0;border-radius:6px;background:var(--color-surface-3,rgba(255,255,255,.1))"></button>
      <button type="button" data-testid="workspace-more" aria-label="更多" style="width:28px;height:28px;border:0;border-radius:6px;background:var(--color-surface-3,rgba(255,255,255,.1))"></button>
    </div>
  </div>
</header>
<script>
try {
  var show = { win: 1, turn: 1, today: 1, sub: 1, tools: 1, git: 1, proj: 1, subRate: 1, wfChip: 1, sysmon: 0 };
  localStorage.setItem('zusage3.show', JSON.stringify(show));
  ['zusage3.sysmonCfg', 'zusage3.resTab'].forEach(function (k) { localStorage.removeItem(k); });
  localStorage.setItem('zusage3.sec', 'general');
} catch (e) {}
</script>'''
m = re.search(r"<body[^>]*>", page)
assert m, "host.html 没有 <body>"
page = page[:m.end()] + "\n" + header + page[m.end():]
(work / "host.html").write_text(page, encoding="utf-8")
print("fixture page:", work / "host.html")
PYEOF

# 2) 无头 Chrome（独立 profile、独立调试端口）+ 模拟主进程喂数
"$CHROME" --headless=new --remote-debugging-port=$PORT --user-data-dir="$WORK/profile" \
  --no-first-run --no-default-browser-check --window-size=1481,1226 --disable-gpu \
  "file://$WORK/host.html" >"$WORK/chrome.log" 2>&1 &
CHROME_PID=$!
for _ in $(seq 1 40); do curl -s -m 1 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1 && break; node -e 'setTimeout(()=>{},250)'; done
node "$ROOT/scripts/resmon_fixture_feed.cjs" --port $PORT --samples "$SAMPLES" --interval 5000 --seconds 900 &
FEED_PID=$!
node -e 'setTimeout(()=>{},2500)'   # 等 overlay 启动、首帧到位

# 3) 验收脚本本体（断言 / 截图 / restore 一字不改）
#    --focus-emulation：无头页默认没有焦点，CDP 鼠标点击不会移动焦点；真实窗口里点按钮会让按钮拿到焦点。
#    不开的话，「点页签切不动」这类只在有焦点的页面上才出现的问题在夹具里永远测不出来。
#    整棵进程树要看门狗时从外面套（运行方式见 .zcode/rules/tests.md §4），脚本自己不依赖本机临时工具。
cd "$ROOT"
ARGS=(scripts/resmon_live_accept.cjs --port $PORT --max-ms 480000 --allow-esc --allow-patches --focus-emulation)   # 无头夹具里可以走真实 Escape 键、可以经旁路装补丁
[ -n "$OUT" ] && ARGS+=(--out "$OUT")
[ ${#PASS[@]} -gt 0 ] && ARGS+=(--only "$(IFS=,; echo "${PASS[*]}")")
node "${ARGS[@]}"
