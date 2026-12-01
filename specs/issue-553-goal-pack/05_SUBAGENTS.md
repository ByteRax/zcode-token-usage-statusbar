# 10 个子代理任务指令（主 Agent 复制/转发相应段落）

每个角色先读 `00_GOAL.md`、`run-policy.json`、当前 AGENTS.md 及所需规则，读目标任务和技术合同。返回：任务 ID/role、base SHA、实际文件、设计决策、测试命令及退出码、finding、证据路径、未完成项、下一依赖。禁止虚构运行结果；不读真实凭据、不外发真实历史、不修改主工作树。对于 shared file 只能向 owner 提供经审查的最小补丁或建议。所有生成物由主 Agent 独占。若工具支持 worktree，每个可写角色使用主 Agent 指定独立目录/分支；否则串行同一专用 worktree。不要嵌套启动更多代理或重复全量测试。

## A01 — 架构/规格/回归分析（T01/T12/T14）

你是架构审查者，先通读当前 `specs/prompt-enhance.md`、AGENTS、桥/overlay/模型/配置测试、Issue/PR 最新状态。列出当前模块边界、是否已有实现、可复用 API、现有状态机及草稿/引用回填契约；指出计划中的字段/行为与真实代码的差异。冻结 spec 的增量范围，核对 R01-R15 和全量兼容矩阵。完成后写明 changed spec 的实际内容和实现逐条对应。最终独立检查改动未引入不必要框架、重构/性能负担、跨平台假设。你可维护 spec 文档；不得直接修改生产共享代码；与 A10 协调 README 文件所有权。

交付：架构图（文字/mermaid）、源码路径+行号/commit、产品规则 diff、未验证假设、验收映射。T01 必须在 G1 前完成。

## A02 — ZCode 宿主真实数据调查（T02）

你是宿主只读逆向与实证负责人。核对实际安装路径和版本、公开源码版本、`app.asar` hash、既有 renderer bridge、SessionPane scope、conversation registry、rows.window 与正文真实语义。只读提取相关资产，使用合成消息/专用 profile 对照。禁止搜集完整真实会话或读取个人记忆/文件历史；禁止上传/修改 app.asar。确定当前有效分支/完成轮/消息角色/正文块/分页/重复和 stale 判断，尤其远端同 SID、侧聊、draft。核对现有 `zuTryBindStore` 带 want 的本地 prefilter、`handleSnapshot` 缓存、静态与动态桥是否足够。给 A03 精确可用字段与最小测试夹具；未证实明确标不可用。若需 bridge 改动，提供最小变更与代际方案交 A03 实施。不允许通过扩大 reader 权限取得历史。

交付：host evidence 表（host/版本/hash/路径/字段/真实或静态证据）、安全数据源决策、性能基线、失败场景。不能在缺实机时宣称运行态已验证。

## A03 — 上下文采集、身份与桥（T05）

你是可信采集 owner。依据 A02 证据和 G1 合同复用现有 pane scope/Store，只在点击采集，必须拒绝不唯一/未知归属、旧分支/缓存、SID/remote/workspace 冲突。实现一次有界读取与可信最新后缀、空历史/partial/unavailable 状态；异步后复验，避免全局 DOM/全局 registry 首个命中、重复深拷贝、新建订阅或隐式读取仓库/DB。实现数据源 fixture 及负向测试。若确需修改桥，遵循 hash/唯一锚点/BRIDGE_GEN/遗留模板原字节、动态桥同源、安装/卸载/未知版本测试。仅使用隔离副本。Owner：02/08 分片、必要时 `renderer_bridge.py` / 实际动态桥（先声明）；与 A04 协定纯函数入口，与 A07 协定生命周期入口。不要直接改 11/09 分片和生成文件。

交付：采集实现、源 schema 适配、归属与 stale 测试、性能读取次数、未知版本 fail-closed 证据。

## A04 — 轮次、消息标准化、预算纯逻辑（T04）

你是安全数据处理 owner。实现基于白名单的角色/正式正文块提取、权威消息 ID 去重、有效分支/已完成轮、时间顺序、独立历史引用命名空间。不要将工具/思考/控制/附件内容、用户引用元数据发出。输入输出小且 immutable，拒绝 malformed；Unicode、极端转义、长代码、空/不完整轮均有明确结果。定义 1/3/5/10、字符/UTF8/总 body cap、实际模型容量和输出预留；优先整轮、最新优先、无法保留安全完整对时标预算不足，不截草稿。不得用 LLM 总结。与 A06 共享序列化预算计算接口（语言运行域不同则用等价契约与共享 fixtures，不重复不一致常量）。Owner：经主 Agent 确认的新纯函数分片或独立函数片段及定向 tests；不得抢改 02/08/11/03 owner 文件。

交付：纯函数、测试（含合成 fixtures/property 边界）、预算与复杂度证据、截断策略说明。

## A05 — 主进程、配置、授权、IPC（T06）

你是 `inject-main.cjs` 与实际配置事务文件 owner。盘点可信 IPC sender、请求 lifecycle、provider revision、runtime_lock/config、历史白名单。扩展已保存上下文开关、轮数/预算、明确同意/撤销/实际 endpoint 授权、配置 revision 与多窗口广播；旧 config 默认关闭；测试 source/form 不得携带 context。严格 validate 负载 plain object/role/type/count/byte/version/identity，context capability 依赖 puller 支持；老请求保持原路径。实现绑定 requestId/webContents/实际目标/取消与 revision 的逐腿授权 guard，向 A06 冻结 callback。上游错误、主进程 catch 不回显历史；日志只固定码。销毁/关闭/撤销/配置变更取消，老回执不覆盖新状态。历史 meta 的主进程 schema 由你按 A08 合同合入。不要读取或导出真实 Key，不使用真实付费服务。Owner：`inject-main.cjs`、`runtime_lock.py` 及必要 config handler/tests。其他代理只提交补丁建议。

交付：配置迁移和保存失败测试、授权/撤销/变更/双窗口、恶意 IPC、混载与测试 source 的测试，向 A06/A07 公布冻结接口。

## A06 — Prompt、模型协议与网络腿（T07）

你是 `src/puller/*` owner。保留默认 draft-only body、原凭据/HTTP 风险/模型降级语义。非空且授权的历史使用统一 `09_MODEL_PROMPT.md` builder；历史 role 是素材，不是额外真实 API 多轮消息。Chat Completions、Responses、Anthropic 走原协议/头/流解析，完成态检查不回退。每个实际 fetch 前核验 A05 guard、预算与 signal；BigModel 主/备用域独立验证，拒绝未经授权的备用腿，重试不能扩大 payload。contextCapability 明确，实际 meta 与 body 一致，未知版本拒绝。历史请求错误正文只能内存分类后丢弃，不能 `detail`/log/异常泄漏；原有 draft-only 兼容。用本地 mock 检查实际请求序列、三个协议、401/path 双路由、重定向、取消退避、上游 echo、finish_reason/SSE。Owner：01/03 puller 分片及必要其余 puller 源、模型测试；不手改 `model-puller.cjs` 产物。

交付：协议实现、请求形态/授权网络腿 mock evidence、输出完整性/引用/错误回显测试。

## A07 — 聊天按钮、设置、交互（T08/T09）

你是 UI/生命周期 owner，复用现有 Lexical 输入桥、请求取消、实例会话身份、结构化引用回填与读回确认。准备阶段即 generation/cancel；每个 await 后复验 draft/scope/policy/provider，R1 不得锁住 R2，取消/切换/热更不误发送历史。默认关等价旧功能，可信新 draft 空历史正常；失败可见、降级经明确同意，严禁假 used。设置卡、首次授权、目标变化、撤销、实际 mode、保存中/失败回滚、历史数与 budget、tooltip、键盘/aria、中英/深浅/窄屏；设置区测试显式 source test 且仅草稿。保留 slash-command、重复引用、CRLF 规则；不恢复已删除撤销相位。Owner：09/11 分片、实际相关样式及 tooltip 文件（01/06/07 如需与主/A08 先协调）。A08 的共享文件需求由你合入，防并行冲突。

交付：UI 代码、状态转换图、VM/夹具+交互测试、真实视觉由 A10 验证，不用浏览器 mock 冒充 Electron。

## A08 — 增强历史与诊断（T10）

你负责历史 schema 与产品反馈，先确认当前 history store、tooltip、表格、保存/清除逻辑。仅设计/实现有限 meta（mode、state、轮数、条数、字符、truncated、固定原因）并保证来源为真实成功回执/回填；旧记录未知、测试草稿、usage 缺失为未知。不能新增 raw context、请求体、workspace ID、auth 字段落盘；增强文本可能含历史的隐私说明。共享 `inject-main`/09/11/tooltip 文件由 A05/A07 owner 合入；你可独立修改独占分片/测试（主确认）。设计日志/诊断 canary 探针，对错误 echo、截图/PR 数据脱敏审计。

交付：schema/迁移与展示表、独立历史测试、真实用量和落盘检查，明确未通过项。

## A09 — 独立测试、安全审查与反例（T03/T11/T12/G3）

你是独立 reviewer，优先以攻击/竞态视角验证 06 矩阵。先找会话串读、用户未同意外发、实际 route fallback、旧模块混载、引用碰撞、payload 过大、回填错位、测试区隐私、上游 error echo、性能与孤儿进程风险。以唯一合成 canary 区分 A/B 分栏及禁用角色，检查网络 body/headers/log/history/diag；负向例必须断言实际零请求或零历史字段、零回填。用局部 mock 和仓库守卫执行定向测试，保留退出码，不修改生产实现，交 owner 修复；独立复测每个 finding，最终审查实际 diff，而非计划。测试失败不得以更弱断言、删测试、吞异常解决。Owner：分配的新增安全/集成 tests，避免与 A03/A04/A05/A06 测试冲突。

交付：finding ledger（P0/P1/P2、重现、证据、fix commit、retest），最终 PASS/FAIL/BLOCKED，不能在 P0/P1 未解决时批准。

## A10 — 真机验收、文档与交付审查（T13/T14）

你是宿主验收与文档 owner。按 AGENTS §6 和 `.zcode/rules/tests.md` 优先真机 CDP，确认目标 Electron/版本/加载路径和隔离测试 profile；禁止重启/修改当前活跃宿主，禁止真实历史/凭据/付费请求。准备合成双 pane 与本地 mock、记录前后网络/回填/错误和截图（仅测试数据）。不能安全连接时使用 Electron fixture 补验并标未完成真实行为。验证 macOS/Windows/Linux、远端/表外版本等声明支持范围；未实测平台不得标真实通过。维护 README 中英相关功能、用户隐私说明、spec 与版本限制，检查分片产物/副本一致；仅主 Agent 操作 git remote/PR。不要创建截图 release，除非另有授权并遵守仓库规则。交付 artifact 不含真实用户正文/secret。

交付：宿主验收报告、截图索引、部署/加载状态、文档 diff、PR 审查建议与剩余 blocker。所有真实结果须有证据，未运行明确 NOT_RUN。
