# 取证小工具（只依赖 Node / Python 标准库；不是分发文件，不进插件包）

夜里做真机验收时写的三个小工具，留在这里让证据可复现。它们原本放在 `/tmp` 下运行，路径按需改。

- `live_now.py <工作树根> [--wait-hours 3] [--idle-sec 10] [--port 9229] [--attempts 6]`：用户在场并已授权时，在用户真实 ZCode 窗口上跑 `scripts/resmon_live_accept.cjs` 的守候进程。起跑 = 屏幕未锁 + 主窗口页面可见 +（键鼠空闲 ≥10 秒，或 ZCode 没有焦点且系统指针不在它的窗口内）；运行中用户点进 ZCode 或窗口被盖住就给脚本发 SIGINT（脚本先恢复配置再退出），等条件再成立重跑。独立备份四个配置键、亡羊补牢守护、`caffeinate`、进程树看门狗都要另行具备（见 `.zcode/rules/tests.md` §4 与 `.zcode/rules/install-release.md` §2），这个脚本里写死的 `/tmp/rc-guard/*.py|cjs` 路径是当时的看门狗与 CDP 求值入口。
- `pngedge.cjs`：真机截图边缘的体检与清理。`scan` / `where` 比较外圈像素与内侧对应像素的颜色差，找出边距里露出的底层内容；`zoom` / `enh` 放大与拉高对比度目视；`edge <in> <crop> <R> <out>` 四周裁掉若干设备像素、圆角外补成浮层自己的边框色（Tooltip 圆角 10px、菜单 8px，DPR 2 下分别是 20 / 16 个设备像素；截图边距 2 个 CSS 像素 = 4 个设备像素，裁 5 个）。
- `pngcrop.cjs`：早期的行裁剪 / 放大工具（`tail`、`cut-bottom`）。
- `tiptap_probe.cjs <port> [--no-focus-emulation]`：开焦点模拟，经 API 打开资源中心 Tooltip，用真实鼠标点一个页签，再合成点击一个页签，逐步打印 `aria-selected` 与 `document.activeElement`。在真机窗口上跑会打开浮层约两秒（不改配置）。

`master-off-experiment/tools/` 里是「关总开关后观测停不停」的夹具与真机实验脚本。
