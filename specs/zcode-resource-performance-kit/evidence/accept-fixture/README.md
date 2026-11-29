# 夹具级证据（无头 Chrome + QA composer 复刻页，不是真机）

夹具页 = `tests/speed-tooltip-host/host.html`（QA 复刻的 ZCode 输入区）+ 48px 标题栏壳 + 工作树构建的 `overlay.js`；V2 帧由 `scripts/resmon_fixture_feed.cjs` 模拟（数据来自真机 store 的只读导出）。无登录态、无会话库、无 Electron 主进程。

## `newui/`：探针手动取消与顶部入口状态行（2026-11-29 16:53，最终构建 `6389b4c24c73f2dd`）

`fixture_newui.cjs.txt` 在这个页面的**真实 DOM** 里用 CDP 真实鼠标点击驱动；主进程由脚本扮演（消费 `window.__zusagePluginRequests`，经 `__zusagePluginResult` 应答；探针请求先扣住不答，模拟在途）。每次运行先重载页面，模块级状态从零开始。结果 `summary.json` / `results.md`：**18 项全 PASS**。

顶部入口状态行（设置「显示」页，展示位置下方）：

| 场景 | 实测 |
|---|---|
| 顶栏挂着 | `data-zu-rc-topnote="mounted"`，文案「顶部入口：已挂载」 |
| 视口 360px + 标题栏行首 232px 左侧区域 | `narrow`，「顶部入口：窗口太窄，暂时隐藏；拉宽窗口后自动恢复」，`.zu-rc-root` 不在 |
| 面板开着不动、窗口拉宽 | 约 2.6 秒后原地刷新为「已挂载」（周期同步 `zuRcSetSync`），没有重渲染面板 |
| 全部指标关闭 / 位置选原状态栏 / 切回顶部 / 总开关关闭 | `empty` / `legacy` / `mounted` / `off`，文案如实 |

探针（维护诊断 → 外部响应探针）：

| 场景 | 实测 |
|---|---|
| 刚打开 | 「运行探测」可点，「取消探测」不可见，状态「仅 Windows 可用」 |
| 点击运行（探针在途） | 「运行探测」禁用、「取消探测」可见、状态「探测中…」；对禁用按钮真实点击不再发请求 |
| 切走页签再切回 | 忙态与状态文案保留 |
| 取消（主进程答 `cancelled:true`，随后迟到的成功结果） | 状态「已取消」、按钮复原；迟到结果被丢弃 |
| 探针自己回 `cancelled` | 「已取消」 |
| 正常结果 | 「16:53 · P50 12ms · 最大 180ms · 样本 3 · 疑似停顿」（带本地时刻前缀） |
| 主进程总预算先到期（`probe timed out`） | 「探测超时」 |
| 取消但主进程答「没有在途探针」，随后在途的成功结果 | 「已取消」，结果不回写 |

截图：`01-display-topnote-mounted.png`、`02-probe-busy.png`、`03-probe-after-cancel.png`（夹具页，无用户内容）。

## `shots/`：分场景截图 19 张与 `summary.json`

早前一轮夹具全量验收（`scripts/resmon_fixture_accept.sh`）留下的分场景截图，对应被测浮层 `aa711d613385f734`（最终一轮真机验收的同一构建）；全量夹具运行的结果在 `../accept-fixture-run/`。`newui/` 之外的截图没有随 16:55 的最终构建重拍。
