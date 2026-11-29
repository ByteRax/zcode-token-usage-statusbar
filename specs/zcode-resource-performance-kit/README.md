# ZCode · 资源监控与性能优化中心

**最终设计实施包 / Resource & Performance Center**  
设计基线：2026-11-28 · 目标项目 `ByteRax/zcode-token-usage-statusbar` · 上游 `ck-ys/zcode-lagfix` v0.4.5

## 1. 快速使用

解压后，直接用 Chrome、Edge 或 Safari 打开 `demo/index.html`，无需安装依赖、服务端或联网。右下方 `DEMO` 工具区用于切换深浅色、样例异常状态、全部指标和打开设置；正式 UI 不包含该工具区。点击顶部范围按钮切换系统、Electron、插件；点击/悬停指标打开详情，点击 +N 查看折叠指标；缩放浏览器窗口体验自适应。设置中切换 A/B/C 皮肤，拖拽排序，使用上下移动辅助排序，打开性能观测、选择保护预设、预览诊断报告并下载样例 TXT。按 Esc 关闭浮层。设置保存在本浏览器 localStorage（浏览器禁止 file:// 存储时仅本次有效）。

**所有数值、性能事件及宿主会话内容是样例。** HTML 只验证界面和交互，不采集真实 CPU/GPU，不连接 Electron，不安装、执行或还原真实补丁，不读取系统文件或旧插件配置。A/B 表格是待测模板，不是测量结果。

查看 `designs/index.html` 浏览完整设计图库，点击卡片查看原始 PNG。设计图由同一套 HTML 使用 Chromium 渲染生成，方便实现时对照像素、结构及响应式行为；它们不是 ZCode 真机截图。截图中的宿主外壳是重建示意，真实接入时不得改动宿主布局。

## 2. 文件地图

| 文件 | 用途 |
|---|---|
| `demo/index.html` | 单文件交互原型，HTML/CSS/JS/SVG 全部内联 |
| `designs/index.html` | 设计图目录，可离线浏览 |
| `designs/*.png` | 42 张高分辨率设计图，覆盖完整场景 |
| `designs/index.json` | 截图索引、视口、标题及截图对象 |
| `plans/01-product-ui-spec.md` | 产品、UI、UE、状态、皮肤、响应式、主题与交互规格 |
| `plans/02-architecture-metrics.md` | 数据协议、全部指标、能力矩阵、采样、配置、生命周期、隐私 |
| `plans/03-lagfix-integration.md` | 上游功能与配置映射、保护策略、冲突、实验、报告及许可证 |
| `plans/04-implementation-goal.md` | 自包含的实施提示词入口；以全部规格为强制输入 |
| `plans/05-test-acceptance.md` | 功能、平台、真实 Electron、A/B、回归验收矩阵 |
| `plans/06-decisions-and-sources.md` | 参考 SHA、源码链接、设计决策、未验证事项 |
| `tools/render_designs.py` | 从 Demo 可重复导出设计截图（Python + Playwright + Chromium） |
| `tools/test_demo.py` | 原型交互自动化检查 |
| `QA.md` | 本次原型检查记录，不代表正式版功能通过 |

## 3. 交给 ZCode Agent 执行

将压缩包解压至目标项目之外（例如 `~/Downloads/zcode-resource-performance-kit`），在目标仓库打开 ZCode 会话。使用下列提示词，把绝对路径替换成实际路径：

```text
/goal
以当前检出的 zcode-token-usage-statusbar 源码为唯一实现基准，完整执行资源监控与性能优化中心实施任务。
设计实施包：<解压后的绝对路径>/zcode-resource-performance-kit
首先读 README.md、plans/01-06 全部规格、demo/index.html、designs/index.json 和各 PNG。plans/04-implementation-goal.md 是执行入口，其他规格是强制需求，不得只实现其摘要。
保留现有 sysmon 与 perf-lag-reduction 不变量，参考并依法融合 ck-ys/zcode-lagfix 最新可用功能。默认皮肤 C、仅观测；全部 11 类指标、六个 Tooltip Tab、五分类设置、9 项常规保护、4 项实验优化、诊断报告、共存迁移及自动折叠均须落地。
使用 10 个 subagent（若环境支持），先冻结接口，再按阶段门禁持续实现、测试、审查、修复及真实 Electron 验收。HTML/PNG 是交互和设计依据，不是现成生产代码；不允许伪造数据或仅完成 UI。保持用户未提交修改，未授权不要操作真实客户端、自动重启、卸载外部插件或合并发布。
```

## 4. 实施边界

参考仓库提交与具体约束见 `plans/06-decisions-and-sources.md`。共享进程插件 CPU/内存、进程网络、GPU、温度等存在真实能力限制；必须根据平台实测降级。目标项目既有 `state.show.sysmon` 缺省关闭，原用户配置不得被重置。Demo 为便于展示默认启用；生产首次安装资源中心默认开启（2026-11-30 用户决定，此前为默认关闭），总开关是它自己的 `sysmonCfg.enabled`（2026-11-29 起，与状态条「系统状态」格的开关各自独立）。新增宿主补丁默认关闭，实验默认关闭，持久诊断日志默认关闭；任何真机收益需单独验证。没有真机环境时不得宣称验收通过。
