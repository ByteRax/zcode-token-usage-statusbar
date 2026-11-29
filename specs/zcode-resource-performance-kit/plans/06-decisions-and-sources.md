# 06 · 来源、关键决策与限制

## 已核对参考来源

目标 `ByteRax/zcode-token-usage-statusbar` main: `d2cc88aa25904bee5f895ac08c6743f1abbb318a`。上游 `ck-ys/zcode-lagfix` main: `520b224f746583808b5f183ef4b6c990cbea024a`（README v0.4.5，发布说明日期 2026-11-15）。这些是本会话实际调查到的参考快照，不保证执行日仍为最新。实施时重新核对。

- [目标 AGENTS.md](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/d2cc88aa25904bee5f895ac08c6743f1abbb318a/AGENTS.md)
- [目标系统状态规格](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/d2cc88aa25904bee5f895ac08c6743f1abbb318a/specs/statusbar-system-status.md)
- [目标既有卡顿治理规格](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/d2cc88aa25904bee5f895ac08c6743f1abbb318a/specs/perf-lag-reduction.md)
- [目标 overlay 规则](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/d2cc88aa25904bee5f895ac08c6743f1abbb318a/.zcode/rules/overlay-ui.md)
- [目标 sysmon 采集器](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/d2cc88aa25904bee5f895ac08c6743f1abbb318a/sysmon-client.cjs)
- [lagfix README](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/README.md)
- [lagfix v0.4.5 说明](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/docs/releases/v0.4.5.md)
- [lagfix observer](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/plugins/zcode-lagfix/lagfix-observe.js)
- [lagfix 主模块](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/plugins/zcode-lagfix/lagfix-main.cjs)
- [lagfix 命令](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/plugins/zcode-lagfix/commands/lagfix.md)
- [lagfix MIT License](https://github.com/ck-ys/zcode-lagfix/blob/520b224f746583808b5f183ef4b6c990cbea024a/LICENSE)
- [Electron app API](https://www.electronjs.org/docs/latest/api/app#appgetappmetrics)
- [Electron webRequest API](https://www.electronjs.org/docs/latest/api/web-request)

用户选择的深色紧凑顶部状态栏截图是视觉参考。设计包采用自主编写的HTML重建宿主外壳，未复制真实会话数据或移植上游程序。截图均直接由HTML渲染生成。02、03 中平台适配路径为设计候选，必须执行时核实 Electron 版本、API字段和实际能力。

## 决策表

| 决策 | 原因 / 需要用户知道 |
|---|---|
| 默认皮肤 C，A/B完整支持 | 用户明确要求；A/B配对两个范围，第三范围仍可看详情 |
| 顶部内嵌为默认位置、保留旧位置 | 兼容已有sysmon；旧规格禁止输入框外浮条，需明确修改规格例外。**2026-11-29 已改**（用户决定）：去掉旧位置，顶栏与状态条「系统状态」格各自独立开关、并行显示 |
| 生产总开关沿用旧默认关闭，Demo默认开启 | 不擅自改变旧用户配置，便于原型展示。**2026-11-29 已改**：生产总开关改为 `sysmonCfg.enabled`（默认关），不再沿用 `state.show.sysmon`。**2026-11-30 已改**：默认开（用户决定）——缺键按开、显式关才关 |
| 首次默认CPU/内存/存储/网络，其余按需 | 用户要求支持全部，不等于全部默认显示；全部启用按钮可体验11项 |
| 仅观测默认；均衡经验证后启用；4实验/T1默认关 | 与原lagfix多项默认开不同，避免和既有统计链叠加风险 |
| 15分钟内存趋势，持久诊断日志默认关 | 低开销和隐私；显式开启后50MB/14日 |
| 六Tab、五分类、诊断窗口 | 保留上一轮融合设计；正式版沿用现有设置框架 |
| 所有帧值仅窗口归因 | 不重复当成系统/Electron/插件独占数据；插件墙钟任务耗时单列 |
| +N/危险优先/极窄图标 | 真实可用空间优先，保护宿主原生控件；即便关闭自动折叠仍安全降级 |
| Demo不实际采集、修改宿主或跑探针 | 原型用于视觉/交互；真实接口需生产实现及真机验收 |
| 不移植独立安装器、角标、更新器 | 复用目标已有安装/热换/更新；检测外部lagfix冲突 |
| 不恢复退役loadOlderPageLimitOn | 上游已退役；历史报告可以识别但不复活 |
| 可选只读锚点位移/内部慢任务 | 融合增强，不宣称上游已经实现或修复跳动 |
| 生产默认450px浮层、宿主决定双层高度 | 原型像素为参考，不能牺牲原生工具栏布局 |

## 未验证事项

本包未修改目标源码、未运行真实 ZCode、未执行任何 OS 采集、宿主注入、实际补丁或 A/B。原型仅使用可重复样例，部分场景字段为静态说明，配置开关不代表采样服务存在。真实共享CPU/内存、应用级网络、GPU/温度、电池/权限、Linux lagfix 兼容、ZCode 4.x 内部store及选择器、guest焦点、Windows DPI和实际性能收益必须验证。原型采用 Chromium 渲染，不替代真实 Electron；截图像素、宿主原生外壳、字体因系统而不同。原型只实现有限的浏览器侧设置持久化、交互及样例报告，不包含真正的后台定时采样、迁移旧文件、OS探针、日志清理、真实补丁或性能数据。
