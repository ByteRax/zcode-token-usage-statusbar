# Usage Inspector 3.0 · 紧凑统计卡统一规格

适用：本轮、会话累计、今日合计、项目累计（含当前/全部项目双 Tab）五类统计浮层（`src/overlay/07-instance-render-and-tips.js` 的 `html(d)` 四卡分支与 `buildProjectTipHTML`、`06-instance-dom-and-styles.js` 共享样式、`05-usage-chart-core.js`/`05-usage-chart-view.js`/07 内图表接线）。工具调用卡、速度卡、额度 chip 等非目标浮层**零波及**。本规格自 v637 起对以下旧条款做**显式取代（supersedes）**，未列出的条款继续生效：

- [stat-tooltip-visual-hierarchy.md](stat-tooltip-visual-hierarchy.md) §2 语义分组表、§3 字号阶梯表：四行 KPI 卡（`zu-krow-total/scale/timing/efficiency`）布局由本规格 §3 核心摘要/元信息/扩展区结构取代；该规格 §1 不变量、§4 缓存命中率文字、§5 明细表、§6 高度与滚动、§7 验收方法继续生效。
- [stat-kpi-differentiation.md](stat-kpi-differentiation.md) §2 规模行、§3 耗时行：三格 KPI 行由本规格 §3 元信息行 + 扩展区取代；字段集合、口径、门控、「缺失显 — 不伪造 0」不变。§4 构成条、§5 排序与占比、§6 附加元数据、§7 状态与费用说明继续生效。
- [stat-tooltip-responsive.md](stat-tooltip-responsive.md) §4 KPI 统计卡响应：由本规格 §4 尺寸与响应式取代；§1 宽度体系、§2 布局模式（四档模式载体 `data-zu-mode`、`:is` 作用域纪律、@media 兜底）、§3 高度、§5 模型明细三模式、§6 header/页脚、§7 明确不变项继续生效（本规格 §4 对宽度值做唯一修订）。
- [stat-model-chart-migration.md](stat-model-chart-migration.md)：图表打开时机与理想宽度条款被本规格 §5/§6 取代——**标准/紧凑档首次打开不自动查询图表**（取代其「图表可用时四卡理想宽度 900px」与图表默认展开）；时间桶、费用对账、下钻身份、远端隔离、焦点暂存等全部数据契约**逐条继续生效，不得放松**。

冲突裁决依据：工作包 01_REVIEW_AND_EVIDENCE.md D01–D17。优先级：真实数据契约与本规格明确裁决 > 其余 spec > 参考图稿（design/*.png 与 preview.html 为布局参考，非像素基准）。

## 1. 不变量（继承并加严）

- 统计口径零改动：总用量=`total`（=input+output，input 含 cache_read，output 含已上报思考，不再相加）；缓存命中率分子分母同集合；速度/TTFT/耗时/轮数会话数沿用既有口径（`usage_stats.row_gen_ms`、covers 规则、主/子请求分类）；所有旧字段**只迁移位置，不改数值与门控**。
- 未知与真实 0 严格区分：缺键/回退帧/价表失败显 `—`；真实 0 显 0；分母 0 不显比率。禁止 COALESCE/`||0` 把缺失当 0。
- 密度枚举不变：`zusage3.density=compact|standard|detail`，缺失/非法回退 standard；**不新增 mini/极简枚举**（D01）——极简只是 compact 在窄视口的响应形态。
- 不新增常驻监听器/定时器/Observer/ResizeObserver；渲染串保持纯字符串拼接；`html(d)` 每帧急切重建的模型不变；事件沿用 tip 根委托与既有 pointerdown/click 幂等写法。
- 费用开关 fail-closed：`state.cost=false` 时费用格、费用组、费用列、费用排序、费用图表指标、导出费用字段、在途回包费用全部不渲染/立即清除（T21）。
- CLI / MCP / `/usage` stdout 契约不加字段；快照只加键不重解释旧键。
- 静态棘轮：颜色字面量只在 Token 回退位；字号一律 `calc(var(--ui-font-size,14px) ± Npx)`；不扩 baseline。

## 2. 五种范围与三档密度的展示矩阵

| 范围 | 标题/范围说明 | 元信息（规模段） | 初始分析面 |
|---|---|---|---|
| 本轮 | 本轮 · 最近完成轮次（无进行中证据不写「正在生成」） | 请求 · 模型 · 工具（`tools_source="turn_usage"` 才显数值） | 模型明细 |
| 会话累计 | 会话累计 · 会话名（长名省略+title） | 请求 · 对话轮 · 模型数 | 模型明细 |
| 今日合计 | 今日合计 · 今天所有会话 | 请求 · 轮 · 活跃会话 | 模型明细（趋势入口常驻可达） |
| 当前项目 | 项目累计 · 项目名 | 请求 · 轮 · 会话 | 模型明细 |
| 全部项目 | 项目累计 · 双 Tab | 请求 · 轮 · 会话 · 项目桶数（未归属明示） | 项目明细（Models/Trend 可切换） |

- **compact**：默认只摘要（核心+元信息规模段）；模型/项目列表前 3；扩展区瓦片常驻（v662 无折叠）、图表默认收起。
- **standard**：摘要 + 规模/缓存/思考元信息；模型前 6 / 项目前 5。
- **detail**：同 standard；模型前 8 / 项目前 8；保留「趋势 · 分布」直跳链接（分布=扩展区「在详情查看」指引瓦片）。
- 三档的全部旧字段经扩展区瓦片/详情中心可达（D02）；瓦片只消费快照字段，不触发任何历史查询。
- **首次打开（本轮）任何密度都不自动查询图表**（T22）：分析区初始为模型明细（真实表格，零查询）；趋势仅用户点击「趋势」或已保存同类卡偏好时才挂载查询。保存的偏好只记「卡类 × 视图选择」（如 project:trend on / metric / split / mode），**不含**项目/会话/模型/桶等身份（D14）。切范围、切会话、窗口重开保留视图/指标/样式/拆分通用偏好，清除瞬时身份筛选与选中态。
- 旧端（无 usageChart 能力）/远端/移动端：明细仍可用，趋势入口显式不可用说明，不假装按钮。

## 3. 布局结构

卡内自上而下六段（全部四卡同型，项目卡双 Tab 在标题行）：

1. **标题行**（沿用 `statHead` 骨架）：图标+标题 + 范围状态文字（如「最近完成轮次」「当前会话」「今天所有会话」）+ 详情入口按钮；不重复请求次数。项目卡保留双 Tab 真按钮。
2. **核心摘要**（新 `.zu-ins-core`）：仅一个总用量主数值（标签「Token 总用量」+ 单位不拆分），同一行排输入/输出键值对与均速/估价键值对（`.zu-ins-kv` 二维键值组，非 KPI 卡）。费用关闭移除估价项并重排；标签可缩短（均速/估价）但 aria-label/title 完整；完整精度经 title/详情可达。输入/输出与总量一致性按原口径显示值，不为对齐强改舍入。
3. **元信息行**（新 `.zu-ins-meta`，单行不足换行）：缓存 N%（原值进扩展区）· 含思考 N · 规模段（请求/轮/会话/模型/工具，按范围取 §2 矩阵）· 状态（stats_error 徽标沿用）。范围说明（本轮/会话卡的跨范围归属说明）并入本行次级段。v662 起「更多统计」展开按钮移除（重试/错误本就在扩展区瓦片，v638 时此句即有偏差，一并修正）。
4. **扩展区**（新 `.zu-ins-ext` > `.zu-ext-grid`，v662 起常驻渲染、无折叠不触发查询）：指标按「用量→性能→费用→请求」拍平为 4 列 KPI 瓦片栅格（标签在上 −2 标签色、数值在下 +1 600 等宽；窄档/tiny 与 ≤375px 降 2 列；组名/表头取消），不新增嵌套大卡：
   - 用量：缓存命中原值、缓存写入、未缓存输入（bare，A3 起按已知门控）、已上报思考、非思考输出、平均 Token/请求等；
   - 性能：平均耗时、平均首字延迟、累计请求耗时（口径 title 沿用）、有效速度样本/覆盖、P50/P95（有则显）；
   - 费用：预估费用、单请求均价、每百万 Token 单价、计价覆盖（`state.cost` 门控，关则整组隐藏并清在途回包）；
   - 请求：请求来源分布（A3 起）、Agent 分布（A3 起）、代码变更（会话卡沿用）、工具/重试/错误计数。
   - 指标缺数据不出瓦片（>0/存在性门控），重查询字段出「在详情查看」指引瓦片，不显假 0、不放假按钮。
5. **分析单区**（改造现有图表壳 + 明细表）：单一「模型分析」区头 + 明细/排行/趋势分段切换（全项目模式为 Projects/Models/Trend）：
   - 明细：现有 `statModelsTable`/`pjRowsHTML` 真实表格，列/排序/展开/占比契约不变；
   - 排行：现有图表排行列表（`zu-chart-rank`）独立呈现（无五列表头）；
   - 趋势：现有图表（控件+Canvas+排行）**按需挂载查询**；趋势内不再重复模型表；
   - 初始显示明细（零查询）；排行/趋势切换不重复请求数据（同一 frame 复用，排行无数据时提示「打开趋势后可用」——D04：点选先选后钻）。
   - 全部项目 Tab 语义：Projects=现有项目明细表；Models=模型明细/排行；Trend=趋势。
6. **页脚**（沿用 `.zu-stat-time`）：真实统计范围（时间范围起止）+ 数据更新说明（图表挂载时显示取数时刻）+ 详情入口；紧凑、空、错误态都可达。

所有旧字段迁移映射（D02 验收清单）：

| 旧位置 | 新位置 |
|---|---|
| 行一 KPI 总用量/输入/输出大卡 | 核心摘要总用量 + 键值组 |
| 行二 KPI 请求/轮数/会话/模型/工具 | 元信息行规模段（工具沿用 tools_source 门控） |
| 行三 KPI 平均耗时/平均首字延迟/累计请求耗时 | 扩展区性能瓦片（>0 门控不变；累计耗时口径 title 在瓦片根） |
| 行四 KPI 速度/估价（全项目含项目数量） | 核心摘要均速/估价键值 + 元信息（项目数量入规模段） |
| 输入格缓存 N% 徽标、缓存命中率副行 | 元信息行缓存段（原值/写入进扩展区·用量组） |
| 输出格含思考副行 | 元信息行思考段（原值进扩展区） |
| 构成条（cache/think 比例条） | 核心摘要键值下保留（视觉减弱，门控不变） |
| 范围说明（所属会话轮数/所属项目会话数） | 元信息行次级段 |
| detail 档「趋势 · 分布」直跳链接 | 分析区趋势入口 + 扩展区「在详情查看」指引瓦片（保留 detail 语义） |
| 会话卡代码变更行 | 扩展区·请求组 |
| 时间范围页脚 | 页脚（不变） |
| 图表壳（自动加载） | 分析区趋势视图（按需挂载） |

## 4. 尺寸与响应式（逻辑 CSS 像素）

- 理想宽度回归内容自适应（D17/D16）：**概览（未开趋势）**本轮 540 / 会话 600 / 今日 600 / 项目 760；**趋势宽档**（图表实际挂载且内容宽 ≥800）本轮 680 / 会话 760 / 今日 820 / 项目 900；实际宽恒 `min(理想宽, 100vw−16px)`。趋势关闭回概览宽。不再「有图表能力一律 900」。
- 四档模式判定/载体/`:is` 作用域纪律/@media 兜底沿用响应式规格 §2（断点数值不变，360/440 临界保留）。
- 摘要高度目标（标题+核心+元信息，不含图表/扩展区/页脚；常规 14px、≥540px、两模型无长值）：standard ≤110px 且较基线（v636 同范围实测）下降 ≥30%；compact ≤90px。v662 起扩展区常驻，整卡高度=摘要+瓦片栅格自然高，主滚动 `.tbody` 承载。长值/窄窗优先自然重排，不为硬高度裁切或缩到不可读。
- 字号阶梯（消费 `--ui-font-size`）：总用量 +6~9px；键值 +0~2px；标签 −1~2px；副行/页脚 −3px；长度分桶 `turnVBkt` 沿用。单位完整、`tabular-nums`、完整值 title 三层承接不变。
- 主滚动：根 `.tbody` 单一纵向主滚动；宽档排行可有限局部滚动（不陷阱）；窄档取消嵌套纵向滚动；图表不横向滚动。
- 键值组换行规则：narrow 起输入/输出两列、均速/估价两列；tiny 总量整行+键值双列；与响应式规格 tinySet 级联纪律一致（特异性+文档序压过变体规则）。

## 5. 图表交互状态机（增量，数据契约全部继承 stat-model-chart-migration.md）

- 状态：CLOSED → OPEN_OVERVIEW（明细，零查询）→ ANALYSIS_LOADING（用户选趋势）→ READY/PARTIAL/EMPTY/UNAVAILABLE/ERROR。同范围刷新保留旧数据标「更新中/取数于」；身份变化清旧数据+骨架，不允许跨范围旧数据冒充。
- 显式查询优先级（A2 落地到 `inject-main.cjs` 既有 usage-detail 通道）：显式详情/筛选/翻页 > 图表（趋势/排行）；低优先级不杀显式查询；同范围单飞合并；关闭/切范围取消排队并拒旧（epoch/generation 沿用）。**实现裁决（review F-R1-08）**：主进程按两档（显式/chart）实现——主动刷新与初次开趋势是同一 chart 动作、主进程无法区分，且渲染端单飞+5s 限频已抑制 chart 类相互挤错的密度；spec 原「四级」收敛为两档，显式保护目标不变。chart 档被挤杀时回包 `reason:"busy"` 渲染端显独立提示（已让位给详情查询，可刷新重试）。
- 失效指纹 `statChartStamp` 扩展为「后端可信修订」：requests/total/last_at/ended/turn_id 之外纳入价表版本（pricingRevision）与当日界（today），图表 frame 的 `meta.asOfMs` 继续展示；无法识别历史回填时标注取数时刻+主动刷新，不扫全库哈希。
- hover 只改瞬时高亮/浮层，不查询不全量聚合；点击桶=选中时段（真实命中绘图区，非 x 空白误触）、重复点击清除；点击排行=选组高亮+精确筛选（再点取消）；多选对比只控可见序列≠下钻；「其他」不可伪装单一身份；仅显式「查看请求」执行下钻（传真实 scope+bucket interval+identity，白名单校验沿用）。Escape 优先级：子浮层→选中态→固定/主浮层，不截走 Composer 输入。
- Canvas 绘制：CSS rect × DPR backing store（`devicePixelRatio` 上限 2），宿主字体栈（`--font-mono`/UI 字体）替代固定 `11px sans-serif`，统一逻辑坐标；高亮独立绘制不整帧重算聚合（grouped 缓存复用）；主题/尺寸变化只重画不重新查询。
- 颜色：身份稳定映射沿用（`zuChartColor` + modelKey）；可见集合冲突消解不随排序抖动；色板不足用线型/标记/标签；分类色≠速度档色。

## 6. Metric Registry 与指标扩展（A3/A4 依据）

- 契约源：`contracts/metric-registry.json`（73 项=REUSE 29/EXTEND 19/CONDITIONAL 17/HOLD 8）是设计契约，**不作为运行依赖**；生产实现复用现有 JS/Python 纯逻辑与 formatter/L()。
- REUSE 项直接复用现有字段/聚合，不重复计算；EXTEND 项在既有查询信封上只加键（`_ud_view_overview`/`_ud_view_requests`/`_ud_view_chart` frame），不新增默认 SQL；CONDITIONAL 项按 schema/覆盖验证后才可算可显，未满足显「不可用」+原因；HOLD 项只做能力审计（§8），无假实现、无假按钮。
- 新增键清单（A3）：overview/models 增加 `cache_write`、`cache_hit`（同集合分子分母）、`reasoning_share`、`pure_output`（仅称「非思考输出（按上报）」）、`bare_input`（仅宿主确认 input 含读写且 read+write≤input 时给值，否则 unknown）、`avg_tokens_per_request`、`cost_per_request`、`cost_per_million`（费用门控）；chart frame 增加独立字段可用性标志（`inputKnown/cacheReadKnown/cacheWriteKnown/reasoningKnown` 按 group 累积，不复用 tokensKnown/costKnown）；split 增加 `source`（query_source 真实分类，未知保留未知桶）；requests 行增加 `agent`、`querySource` 准确值。轮/会话数不可跨模型/桶相加；均值保留分子分母；percentile 不平均。
  - **实现补充（review F-R1-09）**：source 并入 chart 聚合组键（五元组）会放大分组数，真实多模型×多来源负载可能更早触顶 2000 组上限 → `sample_capped` 明示缩范围（上限不放宽，D15 合规）；`unknown` 桶聚合含 NULL 与空串两种 query_source，下钻筛选同口径双匹配。`costPerMillion` 的口径=「已计价集合（exact+fuzzy）每百万 Token 单价」——分子分母同集合（review F-R1-04），default 兜底价两侧都不入，覆盖不全时该值不代表全量均价（UI 已标注）。
- 缓存反事实差额（A4 CONDITIONAL）：逐 (model,provider,价格版本) 同价表对比，delta=base−actual 允许负值，覆盖不全标估算/不可用，不等真实账单，不直接乘命中率。
- 区间并集/并发（A4 CONDITIONAL）：同完成请求集合的合法 [started,completed) 区间；sumIntervals/active(并集)/span/gap/meanConcurrency/peakConcurrency（扫线，同刻结束先于开始）；不用 duration_ms 或墙钟 span 替代；无效区间剔除并标覆盖。

## 7. 性能与安全预算（G5 硬门禁）

- 关闭态/默认概览零新增历史 SQL、零 spawn；首次打开四卡不触发图表查询（T22）。
- 不新增常驻 timer/Observer；`html(d)` 渲染路径无全量聚合；流式 10Hz 路径不加重 sort/聚合。
- 图表查询走既有 `usage-detail-chart` 有界通道：候选行/组/桶上限不放宽；超限 `sample_capped` 语义不变；366/367 日自动更粗桶或明确缩范围，不静默截断（T13）。
- 缓存/去重 key 含 host/scope/真实身份/range/grain/dataRevision/pricingRevision/timezone/cost flag；同信任源才共享结果；旧回包拒收。
- 长期分析（日历热力图/活跃天数等 A4 CONDITIONAL）只显式加载、有界 SQL，不驻留全历史明细。

## 8. HOLD 能力审计（A4 必做，非实现）

`request_success_rate`、`retry_rate`、`network_bytes`、`actual_bill`、`historical_price`、`user_wait`、`visible_output_speed`、`tool_duration_share` 八项：逐项审计 model_usage/turn_usage/schema 与宿主能力，记录「可验证源是否存在、缺什么、若要支持需哪些新增规格与授权」；不实现、不显示、不采集。

## 9. 验收映射

- G0/G1：既有 `overlay-{turn,session,today}-tip-layout`、`overlay-project-tip`、`overlay-stat-*`、`overlay-usage-chart-*`、`overlay-pill-theme`、`usage-detail-*`、`test_stat_model_chart.py`、`test_stat_chart_cost_bound.py` 全部保持或按本规格显式更新断言（合法契约变更），不降低断言、不扩 UI 棘轮白名单。
- G2：每个新增键有 field→UI 可达映射与反例（`contracts/metric-vectors.json` V01–V12 公式向量对齐真实 SQLite 夹具回归；V13 关费迟到回包行为向量）。
- G3：DOM 几何按 05 矩阵（范围×密度×主题×字号×宽度×高度×模型/项目数×状态×图表×交互×DPI）；摘要高度实测 before/after（目标 §4）；非目标卡（tools/速度/额度/子代理/Git/WorkBuddy/移动）零意外差异。
- G4：T01–T24 反例逐条落测；T22（首次零图表 spawn）与 T21（关费清在途）为 P0 硬门禁。
- G5：同机合成库基线/候选对比（首开摘要、开趋势、hover 重绘、DOM 数、队列、拒旧计数）；关闭/概览零新增查询断言。
- G6：真机隔离 Electron 未执行项如实 NOT_VERIFIED；不因缺真机放松门禁。
