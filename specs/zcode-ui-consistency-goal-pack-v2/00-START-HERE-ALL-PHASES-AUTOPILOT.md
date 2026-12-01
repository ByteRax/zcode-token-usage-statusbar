# ZCodeBox Design System 1.0 · 全局 UI 一致性治理 /goal v2

> 本地执行手册；基于原 Gemini 4 期方案审查修订。保留 4 个独立交付 PR，新增不提交代码的 Phase 0。所有路径相对仓库根；当前仓库规则及已验收规格优先于本手册的建议尺寸、名称与示例。不得把本包当作实际客户端已验证证据。

## 使用方式

1. 解压至 `specs/zcode-ui-consistency-goal-pack-v2/`；若该目录已存在，先对比，不覆盖用户文件。也可保存在仓库外，给 Agent 绝对路径。
2. 在目标项目中打开 ZCode，确保有正常的本地 Git、Python、Node（或仓库允许的 Electron Node）和 gh 环境。真实宿主及测试账号按需准备；不要提供密钥给 Agent 日志。
3. 复制下方启动提示词，开启 `/goal`。其中授权范围为维护者仓库的本任务四个 PR 的创建、更新、合并、按仓库规则同步镜像；不含发布正式版本或重置/卸载/重装客户端。如果只想预览，将 `AUTO_MERGE=true` 改为 `false`，默认 PR 保持 draft，待明确授权后合并。
4. 若真实环境与本包描述不符，以 Phase 0 的证据和当前规则为准。无权限、缺关键真机、无法恢复冲突或基线有未解决阻塞时停止并提供报告，不能用无人值守作为绕过条件。

## 一键启动提示词

```text
/goal 你是 ByteRax/zcode-token-usage-statusbar 的主控架构师、UI/UX 设计系统维护者与发布质量负责人。请在当前打开的目标仓库（先核验远程仓库身份，不写死本地路径）实施 ZCodeBox Design System 1.0 全局 UI 一致性治理。

本任务明确授权：在 ByteRax/zcode-token-usage-statusbar 维护者仓库中为本任务建立独立 worktree/功能分支、提交经验证的代码、创建/更新四个独立 PR，并在 AUTO_MERGE=true 且严格门禁全部通过时进行 squash 合并，按现行仓库规则同步 GitCode 镜像。不得向只读上游 origin 推送；不得 force push、重置/清理用户工作区、修改分支保护、使用 admin 绕过、发布 tag/Release/渠道版本、提权、擅自修改宿主配置或重启/安装宿主。AUTO_MERGE=true。若我改变该值，严格按新值执行。

先完整读取当前 AGENTS.md、.zcode/rules/overlay-ui.md、repo-workflow.md、tests.md、install-release.md 及适用 specs；再读本目录 01-ARCHITECTURE-AND-GUARDRAILS.md、02-AUTO-PR-MERGE-AND-RECOVERY-RUNBOOK.md、03-UI-INVENTORY-AND-ACCEPTANCE.md、04-SUBAGENT-ORCHESTRATION.md 和 phases/ 下全部五份计划。REVIEW.md 用于理解变更原因。逐期实际修改前更新对应项目 spec，并遵守当前仓库规则；冲突则采用更严格且保护用户资产的规则，记录差异，不自行改弱原契约。

按 Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4 顺序连续执行。Phase 0 只审计、取证、建基线和计划；Phase 1–4 各自一份独立 PR，须以前一期确认合入维护者 main 后的最新 SHA 为基准。使用最多 10 个职责型 Subagent（依据任务 DAG 按需并发；先读后写；每文件仅一个写者；不可用时串行等价实施并记录），不允许并行改共享生成物、版本号、门禁基线及同一核心分片。主控独占 Git/PR/版本台账/同步/发布质量门禁；Subagent 不推送、不合并、不部署用户实例。

核心原则：继承宿主 UI，统一语义设计变量、公共原语、图标、数据格式、交互和质量门禁；不强制所有组件长得一样。保留已验证的 540/600/600/760 统计浮层宽度、工具 450、子代理 680、现有速度 V3/资源监控规格、6.6em 速度占位、额度/Git/资源监控自适应、四种附着形态与皮肤、颜色阈值、状态机、配置及数据协议。覆盖 ZCode 桌面、Context/Insights、WorkBuddy、移动远控复用 UI、宿主集成入口；禁止改写统计/计费口径或凭空开发缺失业务。不存在的界面标记 N/A 并给证据，不能伪造记录。

始终按 02 的状态机持久化运行证据（仓库外专属目录，绑定目标仓库、Phase、base/head SHA、PR ID、测试日志、截图索引），检查已存在 PR/分支/worktree 和同类在途成果；恢复时不靠最近 10 个 log/PR 或分支名称猜测。禁止覆盖/删除用户未提交文件、未知 worktree 或本地提示词包；只显式暂存本任务批准的文件。

每期完成前：代码和 spec 一致；版本按实际提交规则递增；先定向测试，再在冻结的独立树同步产物并跑 build/sync 检查、WorkBuddy 检查、check_all 全量回归、静态棘轮、真实宿主必要场景视觉/交互与性能回归；真实 Electron 无法覆盖时用明确标记的夹具补验，阻塞关键场景不自动合并。报告所有 skipped/N/A/BLOCKED 与环境。不得将本地截图或旧 SHA 的 CI 当作当前 PR 证据。

每期创建或恢复自己的 PR，核验精确 head SHA 与 base、远端必需检查和可合并状态，CI/网络/未知状态均 fail closed；满足全部门禁且当前授权允许才合并，读回 merged SHA 并验证维护者 main 包含结果，再按规则同步镜像。主线推进导致结果过期时重核变更、重跑受影响及最终全量门禁。任何真实故障最多两轮根因修复；有价值的部分保留在 worktree/draft，不无限重试，不降级断言、跳过测试或放宽棘轮蒙混过关。

持续输出审计、修复、证据及阻塞记录；4 期完结输出 PR 链接/合并 SHA、各端覆盖、组件迁移率、静态债务变化、体积、性能、测试数和跳过项、前后截图/差异、未验证环境及剩余债务。若有未通过/未执行的关键门禁，结果必须是 BLOCKED 或 PARTIAL，不能宣布全量完成。
```

## 阅读顺序与交付

- `01`：架构与既有契约，所有 Agent 必读。
- `02`：唯一 Git/PR/恢复流程，原包中的危险命令已移除。
- `03`：审计清单、可执行验收与证据矩阵。
- `04`：十角色协作、锁表及冻结条件。
- `phases/`：Phase 0 审计 + 四个实施 PR。
- `REVIEW.md`：逐项审查依据及已修复问题。

本包仅是本地实施手册，不能整目录提交到 PR。正式项目 spec、设计规范、脚本、单测属于实施产物，由相应 Phase 新建并显式提交。不得因为本包未跟踪就忽略其他用户文件或整个 specs/。
