# Phase 4：同源 UI Lab、视觉质量门禁与长期规则（PR 4）

分支建议 `ui/phase4-uilab-visual-regression-rules-<run>`；前三期 PR 确认合并。Phase 4 固化已有逐期验收能力，不是首次做真机验收。

## Waves

- R：A09/A10 复查每期 evidence、当前 inventory 覆盖和剩余问题，选定同源 UI Lab 方案、视觉比较工具与基线存储策略；主控确认开发期不进生产分发。
- W1：A09/A03 明确一人拥有 UI Lab 生成器/页面（如 `docs/ui/ui-lab.html` + 必需生成脚本/fixture）；A04 负责 `scripts/ui_visual_accept.cjs` 或现有验收框架的独立扩展、测试、check 接入（避免与 A09 同文件）；A10 负责 `docs/ui/DESIGN.md`、COMPONENTS/PATTERNS/COMPATIBILITY（按必要合并）、AGENTS/rules 规范文档。若需要改生产分片提供测试 seam，必须独立 owner、严格无生产副作用且按 VERSION 规则收口。
- I/V：A09 跑完整代表矩阵，A10 review 非自身代码，主控整体验收，按 02 合并。

## 交付

1. **真实原语同源 UI Lab**：零新增运行时依赖的开发预览（不要求为单文件而复制生产 CSS/HTML）；直接通过现有构建/纯函数/test harness 载入生产 token、图标、原语和真实消费者 fixture，必要时使用安全 mock 宿主 API、测试专属导出，不执行真实安装/网络/数据采样。严禁手抄第二套视觉实现；可用生成器 + `--check` 验证生成预览与生产版本 SHA 同步。标签区显示 SHA、数据 fixture/端面、主题与宽度，展示全部基础 token/图标/三色语义及主要原语、Chip 形态、统计卡、资源 A/B/C、设置/记录、速度 V3/图表，覆盖正常/空/错/加载/长值等状态。Theme/Locale/Width/Density/状态切换应真实影响被预览组件，不是静态截图选择器。Lab 可用 360/680/800/1280 容器等选项与可自定义宽度。
2. **视觉回归**：复用现有实机/CDP 框架，增加场景驱动、前后截图、computed styles、DOM 几何与键盘/指针行为断言、可用像素对比和差异产物、控制台新增错误检查；同 03 的重复基线噪声校准，锁定阈值和已知合法例外，不为失败自动重写图。输出 JSON/Markdown 汇总及失败场景复现参数。CI 能跑的 fixture/静态/几何/基线一致性纳入现有 test/check 契约；真实桌面/跨平台需具备环境的 job 或本地执行证据，不把 CI headless 等同实机。无可用的真实视觉环境只报告未验证。禁止生产中启用测试按钮或注入真实数据。
3. **长期治理**：`docs/ui/DESIGN.md` 是已实现规范（不与项目 spec 冲突），组件/模式清单、各端 adapter、颜色/图标、响应式、accessibility/i18n、性能与层叠、已知例外、如何新增/迁移组件、如何收敛基线、真实截图与版本变更。更新 `AGENTS.md`/`.zcode/rules/overlay-ui.md` 及适用规则，要求 UI 修改前读规范、查组件、更新 spec、定向/全量测试、静态棘轮、跨端影响、真实验收与证据；不放宽仓库原有权限/性能规则或扩大自动合并授权。记录生产实现唯一事实源和维护者/owner，避免 spec 与 UI Lab 多份维护。
4. **最终收口**：对 Phase 0 inventory 每行标 migrated/unchanged-compatible/N/A/blocked/deferred 并给证据；迁移率分母为适用 UI 条目、排除 N/A 但报告数量，不以文件数或样式命中数冒充。对比同扫描器下每端/文件债务、体积、性能、测试与截图；核对生产分发六清单、移动构建、版本台账与原生宿主无回归。对未迁移的可接受业务差异记录理由/后续，不用“全面统一”掩盖遗漏。

## Gate 4 与最终报告

全部适用门禁、当前 head/full suite、必要真实宿主验收、视觉基线/同源校验、分发隔离与独立 code review。按 02 合并、回读、镜像对账。汇总表：每期 PR URL / base/head/merge SHA / tests pass-fail-skip / 宿主证据 / 体积和静态债务 / perf / 镜像 / 状态；另列未实测 OS、宿主版本和原因、尚存例外与下一步、任何阻塞。只有四期均实际合入且关键证据齐全才 DONE。
