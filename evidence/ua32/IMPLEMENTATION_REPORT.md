# Usage Inspector 3.2 · Unified Agent Usage 实施报告（Issue #862，v732）

结论：**PARTIAL→见 §8 门禁与未测事项**（本地全链实现+定向验收完成；真机趋势归属截图与未测平台如实标注，见 §6/§7）。分支 `raxbox/unified-agent-usage`（基线 `main@6fa0d8fa`），未推送、未开 PR、未合并、未发版、未部署运行目录（按维护者统一部署铁律：落库合并后由单一会话统一部署）。

## 1. 基线与实施提交

- 基线：`main@6fa0d8fa37ad`（= 工作包设计基线，执行时重验 fork/main 一致；本地 main 领先的 3 个宠物引擎候选提交属并行线，未触碰）。
- 实施提交（顺序）：P0 数据域 → P1+P2 UI/查询闭环 → 专题测试矩阵 → 性能预索引+证据 → footer 数据源修复+06 VERSION 顺延 → render view 透传 → Token 形态登记。逐提交见 `git log --oneline 6fa0d8fa..HEAD`。

## 2. 归属证据与覆盖边界（P0 核心）

**可证明的层级**（宿主 `/Users/smzdm/.zcode/cli/db/db.sqlite` 只读取证，5/5 抽样覆盖）：
1. 子会话→父会话：`session.parent_id`（索引 `session_parent_idx`）+ `task_type='subagent_child'`。
2. 父轮次→子会话：父会话 Agent part `$.metadata.childSessionId` + `$.callID` = `tool_usage.tool_call_id`（UNIQUE，样本 59/59 turn_id 填充）→ `tool_usage.turn_id`。
3. 旧宿主兜底：part `state.output` 的 `agentId:` 回执 → `sess_subagent_<agentId>`（与既有 `_sub_agent_tasks` 同源的客户端硬关联），仍须配对同一 part.callID 才成链。
4. 父轮次本体：`turn_usage(session_id, turn_id)`；`model_usage.turn_id` 填充率 99.76%。

**不能证明的情形**（全部显式降级，不猜测）：
- parts 被清理/更旧宿主无 metadata 且无回执 → `turn.status=partial(reason=evidence)`，本轮不臆测任何归属数字（coverage=0）。
- `tool_usage` 缺 `tool_call_id/turn_id` 列（旧 schema）→ `unavailable(reason=schema)`，仅主显示；会话合并不受影响（只依赖 parent_id）。
- 同一子会话被多轮复用（多个 part 指向不同 turn）→ 冲突子会话不入任何轮的 confirmed 集合，仅作各候选轮 `unconfirmed` 候选（可证明相关才给量）；会话级仍完整计入一次。
- `trace_id` 是会话树级标识（单 trace 最多 86 会话/223 轮），不作轮归属键；`session_task_link/workflow_activity` 现网对常规子代理零覆盖，不使用。

## 3. 口径矩阵（agentUsage 块，v=1）

| 指标 | 口径 | 源码 |
|---|---|---|
| combined=主+确认子 | 会话：M=session_usage 既有集合，C=既有 sub 汇总契约（subagent/workflow_child+parent_id+completed），session_id 天然互斥；轮：M=last_turn，C=权威链确认子集合 | `zusage.py _agent_usage_build` |
| avg_tps/耗时/首字 | Σ分子÷Σ分母 复算（可加中间量随块下发），绝不平均已舍入均值；>0 样本门控沿用 | `_agent_partition_pub/_agent_merge_partitions` |
| 费用 | 两侧齐备才合并（任一侧有请求但缺价→combined 无费用键，fail-closed 不回落主费用） | `_agent_merge_partitions` |
| 模型/供应商 | 小写身份归并单行；per-model 均速由合并 gen 复算；供应商数按集合去重（prov set 旁路） | `_agent_merge_model_rows` |
| 轮数 | 恒取主分区（主轮数不加子代理内部轮数）；子内轮数保留在 children 分区 | 同上 |
| 工具/重试/错误 | 主代理字段原值保留，combined 展示层标「（仅主）」 | `07 statUaAdapter` |
| 时间 | 轮锚点 turn_id/turnEndedMs 稳定；合并区间右端可晚于主轮结束（晚到子请求），绝不 Date.now 补历史 | `_agent_usage_build turn_block` |

## 4. 源码位置索引

后端：`zusage.py` `_AGENT_USAGE_VERSION`/`_agent_turn_links*`/`_agent_partition_pub`/`_agent_merge_*`/`_agent_children_pub`/`_agent_usage_build`（≈5085–5560）；`_sess_av` 七元组；`last_turn` 中间量；`_scope_provider_stats` prov set；`_ud_*` ua 查询契约（≈12251+）。
渲染：`07 statUa*`（裁决器/构成区/弹层/注记/徽标）、`statScope*` 泛化双属性、`08` view 透传 `agentUsage`、`10 subPopFooterHtml`、`00 ZU_TOKENS.agent`、`06` 徽标与 footer 按钮 CSS、`05-chart` agentUa 拆分、`05-detail-core` ua 请求、`05-detail-dialog` 口径徽标+导出 attribution。
CJS：`domain-usage-detail.cjs` ua 白名单+布尔校验。

## 5. 关键取舍

1. **渲染端不拼接**：combined 全部由 Python reducer 产生（GOAL §2.1 硬约束）；渲染端只消费分区。
2. **拆分弹层机制**复用 v711 范围说明（绝对定位、pointerdown/click 幂等、Esc 先收子层、焦点归还、零新增监听），放弃原型的装饰性气泡（DESIGN_SPEC §5 允许）。
3. **08 view 对象透传**：新帧字段登记进 render 视图（overlay-ui §1 规则）——自审查抓出缺失，已修。
4. **agentUa 图表拆分**不下钻（归属非筛选键）；默认仍模型拆分；legacy 回包诚实回退模型拆分。
5. **会话合并零新增 SQL**；轮归属链查询按失效戳 3s 节流（同 _TASK 纪律）；稳态 SQL/帧零新增（基准 §B）。

## 6. 兼容策略

- 旧 Python + 新 overlay：请求 ua 键被旧 CJS 白名单丢弃 → 旧口径范围；卡片亦为旧版 → 一致。
- 新 overlay + 旧 Python：ua 键 bad_request（过渡期，详情弹框报错可重试；zusage.py 与 domain 同批热部署窗口秒级）。
- 快照缺块（轻量行/WorkBuddy/远端/移动）：legacy 渲染 + `sub.total>0` 时「仅主 · 不完整」标注；不把旧桥当无子。
- `render` view 判空不渲染（热文件先于冷文件部署常态）。

## 7. 测试与证据

- Python：test_unified_agent_usage（10 例）、test_usage_detail_unified（20 例）+ 既有 8 套件回归全绿。
- Node：overlay-usage-inspector-32（16 例 G 矩阵）+ stat/chart/detail/sub 面板家族（500+ 用例）全绿。
- 截图：evidence/ua32/shots（11 场景，真实 CDP 鼠标事件渲染）+ shots-390（窄屏折叠链）。
- 性能：evidence/ua32/bench-impl.json + README §B（SQL/帧零新增；≤8 子代理 +≤0.13ms；100 子代理 +1.4ms/帧）。
- 像素回归：evidence/ua32/visual-accept（ui_visual_accept 基线 6fa0d8fa overlay.js vs 实现，行为/样式/像素三层）。

## 8. 门禁结果与未测事项

- `--quick`：PASS（构建/副本/版本顺延/一致性）。
- `--gate --run-timeout 0`（完整检查）：**GATE PASS**，run-id=20261210T142107-3bd2aece，node 7873（失败 0，跳过 7——真机几何 2 套件因 9229 在听自动摘除）+ python 3847（失败 0，跳过 27），2 分 37 秒；JSON 报告 evidence/ua32/gate-report.json。
- 门禁两轮：首轮 2 条契约钉旧断言红（sess_av 七元组、footer 三态文案），按 §11 合法契约变更更新断言后复跑全绿；无删除测试、无 skip、无阈值放宽。
- NOT RUN / 未测（如实标注，不冒充通过）：
  - 真机 Electron 宿主截图（含趋势「代理归属」实拍）——复刻页无 usage-detail 查询桥，契约由单元矩阵钉住；真机归统一部署会话采集。
  - Windows/Linux 平台、arm64 CI——未实测。
  - `remote_evidence` 拓扑下的远端窗格实机行为（本地 fail-closed 已测，远端实机未测）。

## 9. 对抗审查闭环

- 自审查（实现者先行）：08 view 透传缺失（BLOCKER→已修）、子面板 footer 数据源顶层键错误（BLOCKER→已修）、zu-ua-color-mixed 类名撞棘轮正则（MAJOR→改名）、06 VERSION 顺延（MAJOR→补）、Token 形态快照登记（MINOR→登记）。
- 第一轮（归属/重复/跨轮/安全/缓存，独立 Agent）：0 BLOCKER、3 MAJOR、4 MINOR；非目标面零波及（基线 vs HEAD 双进程逐字段 diff 证实）、安全面干净。MAJOR：①turn coverage 快照/详情双口径→统一为「本轮确认子 token 占比」；②链接缓存缺库身份键→补 _db_cache_key；③失效戳对 part 原地更新盲→补 Σlen(data) 规模指纹。MINOR：详情确认子∩直子、轮分区模型行与扫描同源（sub 扫描加 4 列）、合并费用 8 位舍入、mixed-evidence 无 reason（有据保留：渲染端通用 partial 文案不误导）。全部修复。
- 第二轮（UI 几何/主题/交互竞态/热重载/性能/门禁真实性，独立 Agent）：1 MAJOR、2 MINOR。MAJOR：拆分弹层「查看子代理面板」真鼠标死按钮（pointerdown 只记账未执行）→对齐 v659 模板补执行半边 + G03b 真实指针序列断言。MINOR：win 格折叠时 footer 回退「···」菜单（subPopClose 同款兜底）；证据目录 2 张错尺寸图清理。观察项采纳：statUaView 畸形帧回退 base 不 throw。另：363+ Node 用例全绿、热重载混布矩阵（新 overlay+旧快照/旧 overlay+新快照真机实跑）通过、门禁真实性属实。
- 修复批次复审：独立复审员逐项反例验证（见复审报告，交付时附）。
- 审查后复验：test_unified_agent_usage 10 OK、test_usage_detail_unified 20 OK、Node 15 套件 363+ 例全绿。

## 10. v733 扩展：今日合计/项目累计/全部项目卡主+子拆分（2026-12-10 追加）

**用户裁决**：「本轮、今日合计、项目累计也拆分展示，并且改总量」。口径=今日/项目/全部项目老语义本已含子（不二次叠加），统一「主 + 子」标注+构成区+拆分弹层+chip 含子徽标，**总量数字守恒不变**。

**后端**：增量逐会话子桶 `ap_sess_sub_agg`（16 槽）/`ap_sess_sub_groups`（与 ap_sess_* 同扫描零额外查询；懒态遇子行主动 AttributeError 弃态重建）；`_scope_agent_usage_scope`（today=当日有界直查+水位缓存；project/all_projects=增量子桶 Σ成员，主分区=总量−子量，与 ap_sess_agg 同口径含 compact）；快照三处挂载（today.agentUsage.scope、recent 行 project.agentUsage.scope、all_projects.agentUsage.scope）。均值/轮数/会话数/项目桶列表/工具数保持基座语义（v301 今日均值主轮过滤等不动）。

**降级路径（issue816 不变量修复）**：issue816 用 `_incr_get→None` 构造全量参照，要求增量==全量逐字段相等。新增 `_full_scope_partitions` 全量 SQL 回退（仅内存库/桩/列漂移等降级时走 4 条聚合 SQL；生产增量路径零新增查询），all_projects attach 在增量不可用时同样产出。同步修两真 bug：①子桶 `[0]*16` 初始化使 `sub[14] is None` 恒假→children.started 恒 0，改 `[0]*14+[None,None]`（统一冷建+_apply_all_projects 两处）；②`_incr_scope_sub_totals` 组行每会话一行导致 sub_map 同 (model,provider) 键跨会话覆盖（多子会话同模型丢行、主分区多减），改跨会话合并，started/ended 由求和改 min/max。

**UI（07）**：`statUaView` 增 scopeKind（today/project/all_projects 读基座 agentUsage.scope）；今日卡三态标签+构成区+拆分弹层+chip 含子徽标；项目卡 buildProjectTipHTML 双 Tab（当前项目/全部项目）combined 核心+构成区+注记，活动摘要与排行同源，项目桶占比分母=combined；缺块回退旧口径（无标注无构成区）。

**测试**：test_scope_agent_usage 7 例（今日守恒与互斥/窗口外隔离/全部项目增量分区/项目成员过滤/增量子桶直查/会话块不受影响/**全量回退==增量+同模型两子会话合并+min/max**）；G13 今日卡/项目卡两例；ZCODE_TODAY_KEYS 与 zc_only 差异集登记 agentUsage；a01 费用改守恒断言（价表刷新无关）。修复链：懒态 None 初始化（watermark 44 OK）、issue816 两红（44 OK）、unified 10 OK。

**门禁**：`--gate --run-timeout 0` **GATE PASS** run-id=20261210T165717-2e2d3bfd（node 7896 失败 0 + python 3854 失败 0；首轮 fastfetch S-m3 一条负载敏感红，单跑 134/134 绿，--rerun-failed 复跑全绿）。合并后 main（34e2b8a6）定向五套件+Node 33 例全绿；主树 QUICK 仅 CV-65×3 指向另一会话未跟踪归档目录（pre-existing，见 v732 记录）。

**截图（QA 宿主复刻页+真实 overlay.js+合成帧，真实 CDP 鼠标事件）**：evidence/ua32/shots-v733/ 11 张——今日卡深/浅、今日拆分弹层、项目卡深/浅、项目拆分弹层、全部项目 Tab 卡+拆分弹层、状态条全景（今日 chip 含子徽标、会话 chip 已计入）。装置 capture-shots-v733.cjs。验收点逐项目视通过：「Token 总用量（主 + 子）」标注、主/子双色构成轨与百分比、主子代理拆分明细弹层（Token/输入/输出/请求/估价）、活动摘要子代理数、chip 徽标、全部项目桶占比分母=combined。

**真机后端实证**：运行目录 zusage.py 已部署（备份 .pre-ua32-scope-v733-20261210-170416），常驻 serve 17:04 更替（PID 30163）；真实 db.sqlite 只读探针：今日 main 1,135,303,709 + children 75,730,120 = combined 1,211,033,829（21 个子会话，892 子请求，守恒 True）。

**部署四态（如实）**：①仓库/双插件副本已同步（merge commit 34e2b8a6；06 注释冲突取本线、overlay/ui-lab 产物重建）；②运行目录 zusage.py 已部署+热重载实证；③运行目录 overlay.js **未部署**——被 v44 HUD 线未提交集成构建占用（VERSION 标记同名 v733 但无 ua32 内容），按统一部署纪律不顶替、不造新集成件，待 v44 落库后统一部署对齐；④无冷文件改动（inject-main/main-supervisor 零改动，无需完全重启）。真机窗口 UI 截图因③未做，以复刻页真实渲染截图验收。

## 11. 集成构建热重载与真机回修（2026-12-10 17:3x，用户令「热重载」选集成方式）

**集成构成**（tag `local/integ-20261210-ua33-v44` = beff0970，worktree `~/.zcode/worktrees/main/ua33-integ-v44`）：main UA3.2（v732+v733+wrapper 修复 f29dc049）⊕ P1-P3 恢复（先 revert main 的回删 023ef7d5，否则 merge 把回删当本侧意图、v44 依赖的 perf 辅助函数被静默删除）⊕ V4.4 Turn Lens 已提交 fe9a00e7＋其 worktree 未提交全部改动（src/overlay、tests、domain-performance、zusage perf 段）。冲突仅 06 VERSION（并集注释）与 tps-chip 测试；zusage 由 ort 自动合并＋未提交补丁干净套用。运行目录 domain-performance.cjs 未动（v44 线自己部署的代际保留）。

**验证**：Python 五套件 182 例全绿（scope 7/issue816 44/unified 10/perf_query 63/perf_ops 58）；Node 75＋HUD 真实浏览器 11 全绿；overlay 92 模块构建、node --check 通过。

**真机热重载证据**：gen 18→19（同一 renderer 未导航）；win chip「已计入」＋今日 chip「含子」徽标 visible=true；python serve 17:30（PID 5266）与 17:33（PID 8587）两次随部署更替；运行目录 overlay.js/zusage.py 字节==tag 构建（备份 .pre-ua33-integ-v44-20261210-173048、.pre-ua33-wrapper-*）。

**真机抓出并回修的真 bug（f29dc049）**：v733 三处 attach 裸挂分区，消费端读 `agentUsage.scope`——真机今日/项目卡恒 legacy。复刻页夹具按 G13 手工带包装所以截图没暴露（假绿族「夹具形状对齐前端期望而非生产挂载」）。修复=三处补 {v,scope} 包装＋快照级形状回归钉（scope 套件 8/8）。

**未验（如实）**：真机 HUD 展开态未操作运行中窗口验证（只读取证约束）；HUD 由 11 例真实浏览器测试＋构建字节佐证保留。v44 落库后运行目录仍需统一部署对齐 main。

## 12. v734 工具/重试/工具错误主+子合计（2026-12-10 17:5x，用户令「改主+子合计再删（仅主）」）

- 后端：子汇总同一条 SELECT 追加 `sum(tool_call_count)/sum(retry_count)`（model_usage，与主侧同源）与 tool_usage `status='error'` 相关子查询（会话主侧 tools.errors 同源），零新增 SQL；分区发布结构/合并器带 tool_calls/retries/tool_errors 三键（旧数据无字段=仅主语义保留）。
- UI：statUaAdapter 分区值优先、缺字段回退基座；uaToolsCombined 门控——有合计字段时活动摘要/扩展格不再标（仅主），旧 Python 块保留标注（G06 语义不回归）。
- 测试：A11/A12（会话/轮三键主+子合计，Python 12/12）、G14（合计值+无标注/旧块保留标注，Node 34/34）；scope/issue816/perf_query 回归全绿。
- 部署：集成 tag `local/integ-20261210-ua34-v44`（=v733 集成⊕v734），运行目录 overlay/zusage 已部署（备份 .pre-ua34-tools-*），gen 19→20、serve 17:46 更替。
- 真实数据验收（复刻页+真库 sess_99d82820 真实 agentUsage 块）：活动摘要「1470 次工具 · 12 次重试 · 23 次工具错误 · 9 个子代理」=主 914+子 556、主 1+子 11 合计，无（仅主）标注；截图 evidence/ua32/shots-v734/session-real-tools-dark.png（帧数据 real-session-frame.json 同档）。

## 13. v735 chip 归属徽标退役（2026-12-10 17:5x，用户令「删除 zu-ua-tag 之类的 tag」）

- 删除 turn/session/today 三处 chip 的 statUaTagHtml 调用 + helper 本体 + 06 四条徽标 CSS（含 color-mix 包装变体）；卡内「Token 总用量（主 + 子）」标注、构成区、拆分明细弹层、legacy 注记、子面板 footer 三态全部保留。
- 测试：G01/G04/G11/G13 改为各态一律无 zu-ua-tag（合法契约变更，非删防线）；Node 34/34 全绿。
- 部署：集成 tag `local/integ-20261210-ua35-v44`（overlay 单文件，备份 .pre-ua35-notags-*），gen 20→21；真机探针 uaTags=0、badges=[]、今日 chip 纯数值、徽标 CSS 不再注入。

## 14. v736 活动摘要字号降档（2026-12-10 17:5x，用户实拍「换行了」）

- `.zu-ins-meta` 字号 `calc(ui-font-size - 3px)` → `- 4px`（约 11→10px）：主+子合计后活动摘要（请求/轮/模型/供应商/工具/重试/错误/子代理 8 项）单行放下不换行；时间范围行保持独立第二行。真实帧复刻页截图复核（shots-v734/session-real-tools-dark.png 已更新为降档后）。
- main 40b39911；集成 tag `local/integ-20261210-ua36-v44` 已热重载（gen 21→22）。

## 15. v737 标签去后缀＋悬停停止趋势自动重查（2026-12-10 17:5x，用户令两项）

- 三卡「Token 总用量（主 + 子）」统一回「Token 总用量」（G01/G13 断言同步；主+子构成轨与拆分明细保留语义）。
- 趋势分析：新增 `statChartTipHoverHold()`（真实 DOM `:hover`）——悬停浮层期间指纹变化不再自动重查（schedule 入口与已排程计时器双闸），首开/手动「刷新」（manual=true）/重开浮层/离开悬停照常。采用悬停门而非开门门，旧生命周期 147 例语义零回归；新增专项（悬停 0 补查、手动 1 补查、离开恢复自动）51/51。
- main 16ebb871；集成 tag `local/integ-20261210-ua37-v44` 已热重载（gen 22→23）；真机悬停行为未操作窗口验证（单测+真实 DOM :hover 语义佐证）。

## 16. review-fix-merge 收口审查链（2026-12-10 18:1x 起）

- R1 四路对抗审查（数据域/UI/测试真实性/性能兼容）：1 BLOCKER（scope 耗时槽位顺移）+1 BLOCKER（图表请求漏 ua:true）+1 BLOCKER（token-wraps 退役 GOLD）+4 MAJOR（手动刷新被悬停吞/详情页签误报重启/工具错误 N+1/项目按会话重算）+若干 MINOR。
- R2 两路复审：项目块写共享缓存致旧数字残留（改逐行浅拷）、今日耗时全 0（补聚合）；UI suppressedRefresh 同指纹不可恢复（新增记账+mount/schedule 双认）。
- R3 两路复审：all_projects 同型缓存污染（逐帧浅拷+异常省键）、uaCapable 助手嵌套作用域致导出 ReferenceError（提升模块作用域）。
- R4 单路：恢复计时器可能重放（补新建引用断言）、导出无真回归（补 session/legacy 双页签用例），并抓出 zuUdExportJson 丢弃 meta.attribution 的历史缺口（透传 scope/coverage/reason）。
- R5 单路终审：结论见下节门禁与最终状态。

## 17. 收口终态（2026-12-10 18:53）

- **GATE PASS**：run-id=20261210T190110-70aebad7（node 7913 失败 0 + python 3861 失败 0）。候选 raxbox/ua32-full-chain=a32e6768（合并 fork/main #867 v744 + VERSION v745），R7 合并复审通过，报告 evidence/ua32/gate-report.json。
- 审查链 R1~R6 全部收敛：R5 无新增 BLOCKER/MAJOR；R6 rev 身份修复通过（MINOR 观察：serve 端降级信号滞后到下次数据变化，数值本身不误导，在案）。

## 18. 合并与 Issue 关闭（2026-12-10 19:07）

- **PR #870 已合并**：mergeCommit b9ff0276（base main，head raxbox/ua32-merged=e5827e74）；PR #869 因同头内容被平台一并标记 merged（旧父线历史曾 CONFLICTING，已以 #870 替代）。R7 合并复审通过。
- **Issue #862 已随 PR 自动关闭**，并附交付评论（统一口径/三卡拆分/工具合计/趋势归属/悬停停刷/门禁与审查链）。
- 本地 main 已对齐（merge d4f56c26），双通道推送 GitHub+GitCode 一致（d4f56c26）。
- 运行目录：集成 tag `local/integ-20261210-ua38-v44`（main d4f56c26 ⊕ V4.4 working）已部署热重载（gen 27、serve 19:10 更替、uaTags=0）；并行未提交改动未纳入（主仓 06/speed-slot 改动仍属其他会话）。
