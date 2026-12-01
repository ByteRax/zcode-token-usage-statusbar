# 原 Gemini Goal Pack Review · v2 修订记录

## 审查范围与结论

原 ZIP 7 个 Markdown（启动、架构、Runbook、四个 Phase）已逐份读取。保留 4 PR / 4 期、扁平分片、零运行时依赖、语义 token、静态棘轮、独占写锁、真实 Electron 方向，新增 Phase 0、可验证的恢复状态机、统一验收矩阵、十角色调度。此处是提示词/计划审查；没有运行 ZCode、读取用户本机 app.asar、执行项目测试或修改远程仓库。原包中的 8ee81a0、静态数字等由原包声称，不能在当前环境当实测基线。审查时读取公开仓库的 VERSION = v505；执行时重采。

| 优先级 | 原包问题 | 修订与证据 |
|---|---|---|
| P0 | 用 `origin/main` 和 `git push origin` | `.zcode/rules/repo-workflow.md` 指明 origin 只读、fork 维护者及双 push；按真实 URL 验证，独立 worktree、显式 repo。 |
| P0 | `gh pr checks --watch || true`，CI 未确认也可能推进 | fail closed；精确 PR/最新 SHA、必需检查、分支保护、match-head-commit 与合入回读。 |
| P0 | `checkout -B` 重置分支、checkout/pull 主工作树 | 仓库并行纪律，禁止重置用户树；独立工作树和精确恢复。 |
| P0 | 最近 10 条 log/PR 猜进度，squash/同名 PR 无可靠证据 | 外部 checkpoint + PR 编号/合并 SHA/祖先关系/实际交付验证。 |
| P0 | 统一 XS–XL 可能覆盖已验收宽度 | `specs/stat-tooltip-responsive.md`: 540/600/600/760, tools450、四档内容宽；保留 grow-up、滚动/五列模型表。 |
| P0 | 速度、额度/Git/顶部布局被统一 Chip 规则破坏 | `specs/speed-chip-stable-slot.md` 与 `overlay-ui.md`: 6.6em、padding/间距、八态、额度迟滞/自指几何，保留。 |
| P0 | 移动远控缺失 | `specs/mobile-unified-overlay.md`: 复用桌面构建，双变体与绑定/空态/匿名化；不提交产物或升移动版本。 |
| P0 | 基线只扫桌面，允许跨文件抵消或更新基线 | 全端生产源、逐项 fingerprint 与例外、旧 base 同 checker、拒绝新增/自动上调、反绕过单测。 |
| P1 | VERSION 从 v505 按期机械递增 | `overlay-ui.md`/`repo-workflow.md` 明确随提交递增；主控按当前 HEAD/合入顺序对齐。 |
| P1 | 统一 manager 可能重建监听、破坏 pinned、hover/click | `overlay-ui.md` 监听预算、伪 leave、tipClick、devKeepTip、grow-up；先建 owner/状态契约再逐类适配。 |
| P1 | 图表仅被间接提及 | Phase 2 明确速度 V3、热力图、资源与其他端共性；算法和时间/色彩语义保留。 |
| P1 | 三端只是变量改名，可能复制三份规范 | 共用语义注册表/开发期生成或独立适配 + golden 漂移校验，保持当前构建方式。 |
| P1 | 未列全量 UI，可能漏模块或实现不存在业务 | Phase 0 inventory + 逐项证据；不存在标 N/A；Phase 3 只迁移现有 UI。 |
| P1 | 真机只在后期或模糊验收，几何不等同视觉 | 每期实机门禁，真实加载 SHA/generation、截图/DOM/像素差异及可复现 case；未覆盖明确阻断或 PARTIAL。 |
| P1 | 4 个波次角色与模糊写锁不足 | 十职责角色，固定 SHA、自包含简报、精确路径锁、接口冻结、主控独占生成/版本/Git。 |
| P1 | z-index “6 级”实际列七级；大数不等于覆盖正确 | 七级语义及真实层叠上下文；保留必要例外、宿主菜单安全。 |
| P1 | 同一段只读/写入、同步检查顺序和脚本路径不统一 | `scripts/sync_workbuddy_plugin.py` 正确路径；先定向再同步、冻结全量、构建与分发六清单；Windows 解释器适配。 |
| P1 | 失败一律转 draft，已合并无法 draft；缺回退 | 区分未建 PR/未合/已合；独立修复或 Revert PR，保留用户数据，最多两轮自愈。 |
| P1 | 镜像没有对账、未区分 GitHub 与 GitCode 成败 | 按 repo-workflow 合并后回读 main 与双远程同步，镜像独立状态。 |
| P1 | 未明确授权和宿主安全、截图隐私 | 仅启动提示词授权目标四 PR；无发布/提权/保护绕过/自行重启；按现行热部署规则安全验证、脱敏。 |
| P1 | 无系统性 a11y/i18n/空错状态与注入安全 | 03 验收矩阵、focus/ARIA/keyboard/减少动效、XSS、格式 golden 与零值/未知语义。 |
| P2 | UI Lab 可能手抄生产视觉 | 直接使用生产原语/真实 fixture，生产版本漂移检查；Lab 不进发布包。 |
| P2 | 硬性体积不增长可能诱导删功能，性能无量化 | 记录同基线与现行预算、解释增量；重复测量 median/p95 与噪声、生命周期/监听检查，不删业务。 |

## 核对的项目事实源（执行前读最新版本）

- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/AGENTS.md （spec 先行、实际部署与实机验收、构建/分发、移动）
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/repo-workflow.md （fork/origin/GitCode、worktree、显式 add、CI 查询、授权）
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/overlay-ui.md （VERSION、性能/监听、尺寸与历史 UI 契约）
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/.zcode/rules/tests.md （夹具/平台/冻结测试）
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/specs/stat-tooltip-responsive.md
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/specs/speed-chip-stable-slot.md
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/specs/mobile-unified-overlay.md
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/scripts/build_overlay.py
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/scripts/check_all.py
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/scripts/sync_workbuddy_plugin.py
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/release_unpack.py
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/overlay/06-instance-dom-and-styles.js
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/overlay/04-speed-v3-view.js
- https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/src/overlay/05-resmon-tooltip.js

## 主动选择与限制

保留 4 个实施 PR（不擅增第五个 PR），Phase 0 仅只读审计，采用 10 职责角色而非盲目并发；现有规范优先于此前建议尺寸。图表移入 Phase 2、每期加实机门禁、缺关键验证不自动合并。未核验本地具体远程配置/客户端/CI/权限，命令需按 Phase 0 当前环境适配；无明确已有性能预算时 10% 是建议筛查信号、不是项目承诺。原包没有给出所有业务状态或实机截图，不用假想界面填补。新增提示词包仅本地下载，不实施代码、不创建/合并 PR、不发布版本。
