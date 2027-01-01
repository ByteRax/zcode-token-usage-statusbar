# Usage Inspector 3.0 · 紧凑统计卡统一规格

适用：本轮、会话累计、今日合计、项目累计（含当前/全部项目双 Tab）五类统计浮层（`src/overlay/07-instance-render-and-tips.js` 的 `html(d)` 四卡分支与 `buildProjectTipHTML`、`06-instance-dom-and-styles.js` 共享样式、`05-usage-chart-core.js`/`05-usage-chart-view.js`/07 内图表接线）。工具调用卡、速度卡、额度 chip 等非目标浮层**零波及**。本规格自 v637 起对以下旧条款做**显式取代（supersedes）**，未列出的条款继续生效：

- [stat-tooltip-visual-hierarchy.md](stat-tooltip-visual-hierarchy.md) §2 语义分组表、§3 字号阶梯表：四行 KPI 卡（`zu-krow-total/scale/timing/efficiency`）布局由本规格 §3 核心摘要/元信息/扩展区结构取代；该规格 §1 不变量、§4 缓存命中率文字、§5 明细表、§6 高度与滚动、§7 验收方法继续生效。
- [stat-kpi-differentiation.md](stat-kpi-differentiation.md) §2 规模行、§3 耗时行：三格 KPI 行由本规格 §3 元信息行 + 扩展区取代；字段集合、口径、门控、「缺失显 — 不伪造 0」不变。§4 构成条、§5 排序与占比、§6 附加元数据、§7 状态与费用说明继续生效。
- [stat-tooltip-responsive.md](stat-tooltip-responsive.md) §4 KPI 统计卡响应：由本规格 §4 尺寸与响应式取代；§1 宽度体系、§2 布局模式（四档模式载体 `data-zu-mode`、`:is` 作用域纪律、@media 兜底）、§3 高度、§5 模型明细三模式、§6 header/页脚、§7 明确不变项继续生效（本规格 §4 对宽度值做唯一修订）。
- [stat-model-chart-migration.md](stat-model-chart-migration.md)：图表打开时机与理想宽度条款被本规格 §5/§6 取代——**标准/紧凑档首次打开不自动查询图表**（取代其「图表可用时四卡理想宽度 900px」与图表默认展开）；时间桶、费用对账、下钻身份、远端隔离、焦点暂存等全部数据契约**逐条继续生效，不得放松**。

**v711 版本指向（Usage Inspector 3.1）**：本规格 §2/§3/§5 的部分条款已由文末 **§10. Usage Inspector 3.1 增量修订（v711，显式 supersede）** 显式取代，冲突时以 §10 为准。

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

## 10. Usage Inspector 3.1 增量修订（v711，显式 supersede）

依据 Usage Inspector 3.1 工作包（01_REVIEW_AND_EVIDENCE.md 核对基线 v700 与对抗裁决 1–16、02_UI_SPEC.md、03_DATA_AND_STATE.md）。本节自 v711 起对下列条款做**显式取代（supersedes）**；未点名的条款（含 §1 不变量、§4 尺寸响应式、§9 验收映射）继续生效，与本节冲突时以本节为准。

### 10.1 密度解耦（supersedes §2 compact 隐藏缓存/构成条/Tab 条款）

- `zusage3.density=compact|standard|detail` 只改**排版间距**与**默认可见行数**（模型明细前 3/6/8、项目明细前 3/5/8），非法值回 standard、旧配置不重置（密度枚举不新增，§1 继续）。
- 缓存命中率、输入缓存构成条、分析页签**三档均可见、可用能力一致**；旧「compact 隐藏规模/耗时行、收起构成条与 Tab、分析区强制 detail」的视觉契约作废。范围数据是否可见仍由数据/权限门控决定，与密度无关。

### 10.2 缓存命中率升格为扩展区第 1 瓦片（supersedes §3.3 元信息行缓存段）

- **不新增第 6 个核心 KPI**、不在活动摘要行重复；核心摘要五指标不变（对抗裁决 1）。
- 命中率固定位于常驻扩展区**第 1 瓦片**：数值基础字号 +4px、字重 700（其余瓦片沿用 +1/600，标签 −2）；14/17/20px 字号下不遮挡。
- **展示实际（v712 用户裁决）**：命中率一律展示实际数值，不用 `<N%` 约等形态——整数百分比不触界/不跨档时直接用整数；正值不显 0、非满值不显 100、进位跨档时改两位小数实际值（十进制向下截断：99.9013%→99.90%、89.999%→89.99%、0.04%→0.04%；pct<0.005 极端极小值向上取 0.01%，仍 very-low 不跨档）；hover title 恒有精确比率与两个原始数值。
- 四档语义色按 **raw ratio** 分档（>=.9 high、>=.7 good、>=.4 low、<.4 very-low；无效显中性 —），色值登记于 `ZU_TOKENS.cache`（light/dark 双值常量，WCAG 2.1 四宿主主题实测 ≥4.5:1）；**不复用速度十档色**、不虚构宿主 `--color-*` 变量、不散落裸 Hex。低命中是相对水平，不是故障。
- 缓存读取**紧邻为第 2 瓦片**，按独立原始值展示，不因命中率不可算而隐藏/伪造。
- 输入缓存构成条三档均可见：宽度用 raw ratio 连续值（不用格式化百分比反推），着色与命中率同档；`cache_read=0,input>0` 是真实 0，03 包 §1 全部分子分母/coalesce 口径条款继续生效。

### 10.3 活动摘要 + 右侧完整时间，目标四卡页脚退出（supersedes §3.3 元信息行次级段、§3.6 页脚）

- 元信息行左侧为**原子活动项**：数字+单位不可拆 token、`·` 分隔、无 `│`；空项不生成分隔符、无孤立首尾分隔符；同义指标按 `representedMetricIds` 从扩展区去重（工具/重试/错误迁入后才去重，否则保留原位展示，不丢真实信息）。
- 不伪造 0、不用截断列表长度当总数、不把逐模型 providers 数相加当全范围供应商数；可选全范围 `provider_count` 仅在既有聚合链可零新增 SQL 取得时启用，缺数据源项诚实标 **DEFERRED**，不为该行新增历史查询/全库扫描/轮询/IPC（对抗裁决 5）。
- 右侧完整时间 `YYYY-MM-DD HH:mm:ss — YYYY-MM-DD HH:mm:ss`：无「时间范围」标签、无日期图标/胶囊/背景，`tabular-nums` 可选中复制；单缺显 `— — <另一端>`、两缺显 `—`、逆序/非法显不可用并记诊断；**绝不用 `Date.now()` 补填**历史端点。端点只迁移不改口径：本轮 `lt.started/lt.ended`，其余 scope `started/last_at`；趋势取数水位不是此时间。
- 正常宽度下活动与时间同一行（时间右对齐），空间不足整体换行不截断；不新增宽度设置、不为塞时间扩理想宽度。
- 目标四卡 `.zu-stat-time` 页脚**退出**（专用 margin-top/border/padding 一并移除，保留分析区上边线）；非目标卡页脚与图表自身「取数于」说明**不变**。

### 10.4 所属范围说明迁入可访问范围说明（同属对 §3.3「范围说明并入元信息行」的显式取代）

- 所属会话轮数/所属项目会话数从常驻元信息行迁入现有 popover/tooltip 范围说明机制，**独立于放大镜详情入口**——放大镜仍打开详情中心，不被劫持为仅显提示。
- 范围说明可聚焦、鼠标与键盘均可获得完整信息；Esc 先收子弹层、不关主卡；不新增常驻轮询与无实际功能的图标。

### 10.5 分析区整合与交互（supersedes §3.5 明细/排行/趋势三 Tab、全项目 modelrank 子 Tab 及「排行打开趋势后可用」门控）

- 普通四卡分析区收敛为「模型排行 / 趋势分析」两个语义页签；全部项目收敛为「项目排行 / 模型排行 / 趋势分析」。缺省视图：普通卡=模型排行，全部项目=项目排行；三档密度页签入口一致（10.1）。
- 保留无边框 Magpie 排行（v670/v676 行结构、排序、色点、精确占比、费用问号、下钻、单模型不增空工具栏）与真实项目明细表（排序/展开不变）；合并重复页签**不等于删除高级功能**，旧高级拆分/排行/下钻能力移入趋势内沿用同一 frame。
- 本地视图（排行/明细）彻底与 `usageChart` 能力**解耦**：只消费既有快照、零历史查询；趋势显式打开（或合法保存的 trend 偏好且能力就绪才自动恢复），不可用时展示静态真实原因并**区分 mobile/remote/旧主桥**，不做可操作假 Tab、不统一建议重启。
- 保存偏好迁移**幂等**、读侧白名单归一（不存敏感身份、瞬时 scope/group/bucket 不入持久偏好、切范围撤销瞬时筛选）；能力降级只作 **effective fallback**，不覆盖/不抹除保存项，能力恢复后可回到偏好。
- 交互事件链（review E03）：`statInspectorActivate` 的 **`pointerdown` 提交 + `click` 幂等吞**沿用 #834（v709）已合入的模板，本批吸收其形态并并入范围说明弹层委托；本批修复图表 chips 按钮（unpick/drill）同型「pointerdown 仅记槽未提交却被 click 吞」缺陷。真实鼠标/键盘/touch 一次激活一次变更，DOM 重建后焦点恢复，旧回包按 generation 拒收。

### 10.6 继续有效声明

§1 数据口径（真实 0/缺失严格区分、禁止 COALESCE/`||0`）与**费用 fail-closed**（T21）、§5 图表契约（两档显式优先级、失效指纹、Canvas 绘制、Escape 链；stat-model-chart-migration.md 数据契约不得放松）、§6 Metric Registry（REUSE/EXTEND/CONDITIONAL/HOLD 及 A3/A4 口径）、§7 性能安全预算（首开零图表查询 T22、有界通道、缓存键）、§8 HOLD 审计**全部继续有效**，本节条款不得放松其任何门禁。

## 11. Usage Inspector 3.2 增量修订（v732，Issue #862 主+子代理统一用量，显式 supersede）

依据 RaxBox-862 工作包（GOAL.md 数据契约 + DESIGN_SPEC.md + ACCEPTANCE.md）。本节只改「本轮/会话累计」两卡与同 scope 消费链的统计范围；§1 口径不变量、§4 尺寸响应式、§5 图表契约、§10 各条**继续生效**，冲突处以本节为准。

### 11.1 统一范围与零配置（supersedes §2 中本轮/会话行的数据范围）

- **最终产品裁决**：本轮、会话累计固定采用「主 + 已确认子代理」口径（Combined = unique(M ∪ C)），零配置——不新增合并开关、设置项、口径偏好、第六 KPI 或额外统计 Chip。主/子拆分（构成区、拆分弹层）是观察维度，不是口径切换。
- 单一事实来源：Python 快照每会话新增版本化 `agentUsage` 块（`{v, session:{status,childrenCount,main,children,combined}, turn:{status,anchor,main,children,combined,unconfirmed?,coverage}}`）；渲染端不得自行拼接 `sess.total + sub.total`。会话合并零新增 SQL（M=既有 session_usage 集合、C=既有 sub 汇总契约，两分区按 session_id 天然互斥）；`combined` 由同一 reducer 产生，avg 一律 Σ分子÷Σ分母复算（可加中间量 `_rated_output/_gen_ms/_dur_*/_ttft_*/_model_gen/_prov_set` 随块下发）。
- **轮次归属权威链**：父会话 Agent part 的 `metadata.childSessionId`（旧宿主回退 `state.output` 的 agentId 回执→`sess_subagent_<agentId>` 既有硬关联）→ `part.callID = tool_usage.tool_call_id`（UNIQUE）→ `tool_usage.turn_id`。禁用时间最近邻/任务名/prompt 相似度。同一子会话映射多个父轮次=复用冲突：只作各候选轮的 `unconfirmed` 候选（可证明与本轮相关才给量）；无任何 part 证据→`partial(reason=evidence)`；`tool_usage` 缺列→`unavailable(reason=schema)`（会话合并不受影响，仍 complete）。
- 今日/项目/全部项目、上下文、速度槽、额度、宠物等非目标能力零改动（其总量本已含子代理，不二次叠加）。
- 快照缺块（轻量行/旧宿主/WorkBuddy/远端）＝legacy：回退旧主统计；仅在能证明存在未计入子代理用量（`sub.total>0`）时标「仅主 · 不完整」，不把旧桥当无子（A04）。

### 11.2 卡片增量（supersedes §3.2/§10.2/§10.3 的部分条款）

- 核心摘要仍为五指标；总用量标签三态：「Token 总用量（主 + 子）」/「（已确认）」（partial）/「Token 用量（仅主，未完整统计）」（unavailable 与 legacy-with-sub）；无子且 complete 恢复原「Token 总用量」标签、零附加空间（§10.2 「不新增第 6 个核心 KPI」继续）。
- 核心摘要与活动摘要之间新增唯一**主子构成区**（有已确认子用量才渲染）：3px 分段轨（主蓝灰 `ZU_TOKENS.agent.main`、子紫 `.child`，深 #93A5BA/#A99BF0、浅 #71869E/#7864C4，纯常量表同 cache 族）+ 一行低强调图例（真实百分比；<1% 规则沿用；>0 侧视觉最小宽 2% 与真实比例明确区分，title 恒给精确值）+「拆分明细 ›」锚点弹层。弹层复用 v711 范围说明机制（pointerdown 提交 + click 幂等吞、Esc 先收子层并归还焦点、键盘可达、零监听新增）；会话弹层带「查看子代理面板」（经 `.zu-sub` 既有入口触发，一次激活一次提交）；本轮弹层不带（避免误导为全会话范围）。弹层明细行：Token/输入/输出/请求/估价（估价行随 `state.cost` 与分区计价门控；combined 缺价不回落主费用）。**（v921 起展示形态由 §12 显式取代：三列摘要+4px 轨+紧凑浮层，2% 保底与两列弹层退役；机制复用与 fail-closed 条款继续生效。）**
- 状态条 chip：本轮/会话次级槽尾部追加归属徽标（含子/已计入/部分/仅主；`.zu-ua-tag` 低强调胶囊，warn 变体用于部分/仅主）；`.zu-narrow` 既有次级槽隐藏规则整体收起，不新增宽度设置。
- 活动摘要：combined 口径下追加「N 个子代理」（本轮=该轮已确认子会话数、会话=childrenCount）；会话卡右侧低强调「当前 N 个运行中」（sub.list active 计数；本轮卡不显示）；工具/重试/错误在 combined 口径下标「（仅主）」。
- 扩展区：「累计请求耗时」消费 combined duration_ms（title 既有并行≠墙钟说明沿用）；工具/重试/错误瓦片标「（仅主）」；其余瓦片照旧。
- 部分归属注记（warn token 低强调单行，仅真实异常出现）：partial→「部分归属 · 仅计入已确认子代理用量」（+unconfirmed 可证明候选量）；reason=evidence→「部分子代理请求归属未确认 · 已确认部分已计入」；unavailable/schema→「子代理归属数据不可用 · 当前数值仅含主代理，不能视为完整合计」；legacy→「当前仅主代理口径，子代理用量未计入（旧版数据）」。
- 独立子代理面板（非本规格四卡，配套改动）：footer 由固定「独立统计」改为按真实归集状态三态动态文案；complete 且有任务→「子代理用量已计入会话累计；此处为拆分明细，不重复相加。」+「查看会话累计 ›」入口（showTipFor 真实打开链）；partial→「已确认的…部分归属待确认」；unavailable/缺块→「统一统计暂不可用…」；空态照旧。

### 11.3 同口径消费链（详情/图表/导出）

- 详情中心与图表的 session/turn 范围请求携带内部标记 `ua:true`（能力标记，不是用户开关；CJS/Python 白名单逐键校验）。统一范围 = session 自身全部来源 ∪ 确认子（`query_source in ('subagent','workflow_child')`）；turn 用 §11.1 权威链的确认子集合；响应 `meta.ua:true` + `coverage`（turn=确认子 token 占比）；游标指纹含 ua，双口径游标互拒（cursor_stale）。query_source 谓词加一元 `+` 抑制索引资格，统一范围恒由 session_id 索引驱动（EXPLAIN 断言钉住）。
- 图表分析新增「代理归属」拆分（`agentUa`）：仅 `meta.ua===true` 且分组带 ua 字段时可选；分组键 row.ua（0=本会话行、1=子会话行、2=混合、缺字段=unknown 不冒充主）；主/子用归属专属色（不从模型色反推）；归属不是请求筛选键，不下钻。默认仍为模型拆分（§10.5 继续）。
- 详情弹框 scope 行按 `meta.ua` 如实标注「范围：主代理 + 已确认子代理」/「范围：仅主代理（统一统计未生效，完全重启后重试）」（warn 变体），不把 combined 卡与 main-only 明细混展；导出 meta 增 `attribution`（main+confirmed-subagents / main-only）。

### 11.4 验收映射（并入 §9）

- tests/test_unified_agent_usage.py（10 例）、tests/test_usage_detail_unified.py（20 例）、tests/overlay-usage-inspector-32.test.cjs（16 例 G 矩阵）为本节直接守护；既有 G0/G1 套件按合法契约变更更新断言（buildRequest 带 ua、agentUa 入拆分白名单），不降低断言。覆盖 A01–A24 核心行的执行记录见交付报告；真机趋势归属截图与未测平台按 NOT_RUN 如实标注（不冒充通过）。

### 11.5 v733–v737 显式 supersede（最终验收契约，冲突处以本节为准）

- **scope 拆分（v733）**：今日合计/项目累计/全部项目卡同样展示主+子构成区与拆分明细弹层；**总量数字守恒不变**（三类总量本已含子，不二次叠加）。分区块挂在各基座自身的 `agentUsage = {v, scope:{status,childrenSessions,main,children,combined}}`（**必须带 {v,scope} 包装**，前端 `statUaView scopeKind` 只读这个形状）；均值/轮数/会话数/项目桶列表/工具数保持基座语义（v301 今日均值主轮过滤等不动）。后端=增量子桶 `ap_sess_sub_agg`（16 槽）/`ap_sess_sub_groups`（与 ap_sess_* 同扫描零额外查询；懒态遇子行弃态重建）；增量不可用时 `_full_scope_partitions` 全量 SQL 回退，与增量子桶**逐字段相等**（issue816 不变量）；子 started/ended 取跨会话 min/max，模型组行跨会话按 (model.lower(),provider) 合并。
- **工具/重试/工具错误（v734）**：子汇总同一条 SELECT 追加 `sum(tool_call_count)`/`sum(retry_count)`（model_usage，与主侧同源）与 tool_usage `status='error'` 相关子查询（会话主侧 tools.errors 同源），零新增 SQL；分区发布结构与合并器携带三键，combined=主+子求和；**活动摘要与扩展格在合计字段在场时不再标「（仅主）」**，旧 Python 分区无字段时回退基座主侧值并保留标注（uaToolsCombined 门控）。§11.2 的「工具/重试/错误标（仅主）」条款仅适用于无字段旧数据。
- **chip 徽标退役（v735）**：turn/session/today 三处 chip 的 `.zu-ua-tag` 元素、helper 与 06 四条徽标 CSS 全部删除；§11.2 的 chip 归属徽标条款废止。卡内构成区/注记/拆分弹层/子面板 footer 三态保留。
- **活动摘要字号（v736）**：`.zu-ins-meta` 字号 `calc(var(--ui-font-size,14px) - 4px)`（合计后 8 项单行不换行）。
- **标签与趋势刷新（v737）**：三卡 combined 标签统一回「Token 总用量」（不再有「（主 + 子）」后缀；partial/unavailable/legacy 标签照旧）；新增 `statChartTipHoverHold()`——指针悬停浮层期间指纹变化不再自动重查趋势图（statChartSchedule 入口与已排程计时器双闸），首开/手动「刷新」（manual=true）/重开浮层/离开悬停照常；测试桩无 `tip.matches` 时保持旧行为。
- **守护测试（最终）**：test_unified_agent_usage 12 例（含 A11/A12 三键合计）、test_usage_detail_unified 20 例、overlay-usage-inspector-32 20 例（G01–G14，G04=各态无徽标、G13=scope 卡、G14=工具合计）、overlay-usage-chart-lifecycle 51 例（含悬停抑制专项）、test_scope_agent_usage 8 例（守恒/回退相等/快照包装形状）。§11.4 的数量以本节为准。

### 11.6 v738 显式 supersede（四路审查+两轮复审修复终态）

- **scope 分区耗时槽位**：项目/全部项目分区 `dur_pos_ms=sums[10]、dur_n=sums[11]、dur_ms_all=sums[9]`（曾顺移）；今日分支同列补 `duration_ms/time_to_first_token_ms` 聚合（不再发布全 0）；跨会话 started/ended 取 min/max 且 0 为合法 epoch；模型分组键统一 Python `lower()`（非 ASCII 与全量 SQL 回退逐项相等）。
- **项目块缓存**：项目 agentUsage 按 `(project_id,pkey)` 每帧只算一次，**逐行浅拷挂块，不写 `_PROJ_CACHE` 共享基座**；all_projects 同样逐帧浅拷+异常省键——失败/跳过（含轻量行）时行基座与共享缓存都无块=legacy；三处 attach 失败一律省键（不下发 null）。
- **趋势与详情同口径**：`statChartStart` 的请求对 session/turn scope 携带 `ua:true`（与 zuUdBuildRequest 同源，此前漏带致「代理归属」不可达）；详情 scope 行与导出 attribution 经 `zuUdUaCapableView(view)` 判定（overview/requests/models/cost/chart/percentiles），sessions/projects/turns/trend 等设计 legacy 页签给中性「范围：仅主代理」，不再写「完全重启后重试」；导出 JSON 序列化透传 attribution（scope/coverage/reason，无则省键）。
- **悬停与手动刷新**：手动刷新 `manualRefresh` 记账并抢占已排程自动计时器；悬停抑制仅针对非手动补查，被抑制的自动补查清 dirty/stale 并记 `suppressedRefresh`，离悬后 mount 同时按 dirty/suppressedRefresh 重排（同指纹也可恢复）；拆分按钮去重 ID 兼容 `data-zu-ua-toggle`（纯 click 不再被当重放吞掉）。
- **性能**：子错误数由相关子查询改 LEFT JOIN 聚合（单语句无 N+1）；scope 成员过滤用集合；子桶影子克隆浅拷外层+脏会话深拷。
- **守护测试（最终）**：unified 12、detail 20、Inspector-32 20、scope 12、chart-lifecycle 56、token-wraps 阶梯/GOLD 同步；spec 以本节为最终契约。

### 11.7 v321（Usage Inspector 3.2.1）supersede：归属加固与口径统一终态

- **F01（宿主能力边界，诚实降级）**：SendMessage 恢复复用 childSessionId 且不建第二个 Agent part（宿主事实），持久化层无请求级父轮关联 → 恢复后用量与首次执行不可区分。当前确认语义维持；接入条件=宿主持久化「子会话 model_usage 行级父 turn_id」或「SendMessage→childSessionId 关联」。禁止用时间切割/turn 计数启发式替代（子会话内部多 turn 是常态）。
- **F04**：_agent_link_stamp 追加 turn_id 有界有序内容指纹（本会话前 400 条 group_concat）+ 60s 有界强制重扫——原地改写不再无限期逃逸。
- **F02**：ua 统一范围时详情 overview/models/percentiles/chart 的派生指标行集=统一 scope 行（纯子代理模型有速度、rateCoverage 同名同分母、与统计卡 combined 同源）；legacy 口径不变。
- **F03**：turn/session 趋势指纹并入 agentUsage.combined 修订（statChartStampUA）；悬停中指纹变化记 suppressedRefresh，离悬恢复补查。
- **F05**：游标指纹并入确认子集合摘要（uaDigest）——分页期间集合增减即 cursor_stale。
- **F06**：meta.uaScope ∈ {unified, no-children, children-unconfirmed, no-part-evidence}；scope 行/导出按信号分流，仅真 legacy（旧 Python 无信号）才提示重启。
- **F07**：每模型 providers=主/子供应商集合并集（_mp_sets），不再 max()；与顶层 provider_count 同源。
- **F08**：子代理嵌套被宿主结构性禁用（深度恒 1）；workflow 深树（session_task_link）暂不在统计范围，边界已在报告披露。
- **F10**：子汇总/工具错误聚合收窄到本会话子树（parent 索引驱动，EQP 无全表 SCAN；真实库 104.2ms→4.7ms）。
- **F12**：消费端版本门（v!==1 → legacy）+ 标量有限非负门 + status 枚举白名单（未知按 unavailable）。
- **F13**：coverage 分母=本轮归属域（确认+本轮冲突未确认候选），异轮已确认子不计入；无候选省键（不冒充 0/1）。
- **F09**：turns 视图结构性 legacy（turn_usage 无父轮归属键）；sessions/projects 为独立语义列表（产品选择，保留）；其余视图已统一。

## 12. 方案 B · 四卡主子三列摘要与紧凑明细（v922，RaxBox-Tooltip-B-R2，显式 supersede）

依据 RaxBox-Tooltip-B-R2 工作包（DESIGN.md + 接口冻结 v1 + A/B/C 三路前序分析）。本节自 v922 起对下列条款做**显式取代**（开发期标签 v921 因上游先合入顺延为 v922）；未点名条款（§1 口径不变量、§4 尺寸响应式、§5 图表契约、§10、§11 其余条款）继续生效，冲突处以本节为准：

- **取代 §11.2 主子构成区条款**：3px 分段轨 + 一行低强调图例（`.zu-ua-legend/.zu-ua-li`）+ 两列弹层（statUaPopRows）+「>0 侧视觉最小宽 2%」保底 + 弹层明细行集（Token/输入/输出/请求/估价）全部退役；改三列无边框摘要（合计｜主会话｜子会话：标签+占比+Token 大数字+估价行）、4px Token 轨道、「拆分明细 ›」紧凑浮层（四列表格 + 5px 双构成轨）。§11.2 中弹层复用范围说明机制（pointerdown 提交 + click 幂等吞、Esc 先收子层归还焦点、键盘可达、零监听新增）、「查看子代理面板」仅会话弹层、费用 fail-closed（combined 缺价不回落主费用）继续生效。
- **取代 §11.5(v733) 的构成区展示细节**：scope 三卡同样升级为三列摘要与紧凑浮层；「总量数字守恒不变」「{v,scope} 包装」「均值/轮数/会话数保持基座」等数据契约继续生效。
- **取代 §11.2 的弹层明细行集与费用行门控**（费用行存在性不再只看主侧）。
- **取代 §11.2 首条与 §10.2「核心摘要仍为五指标」在 split/confirmed/incomplete 三态下的形态**：核心摘要改为三列摘要 + KPI 行（输入/输出/均速/请求），请求在活动摘要不再重复；compact/fallback/warning 仍用原紧凑头部，五指标与总用量标签三态在这三态下继续生效。

### 12.1 六态判定（顺序执行，先中先得；生产模型 statUaModel）

| # | 条件 | 状态 | 展示 |
|---|---|---|---|
| 0 | `mobileMode` | fallback | 原基础统计（移动精简），无注记 |
| 1 | 无块 / v≠1（legacy） | fallback | turn/session 有 `sub.total>0` 证据→legacy「仅主」注记；scope 类→中性「主子拆分不可用」（不写仅主） |
| 2 | status ∈ {unavailable, error}（含未知枚举） | fallback | unavailable 原文案与 reason 保留 |
| 3 | status=partial：三分区齐且守恒（整数严格 m+c===a） | confirmed | 三列；total 标签「已确认合计」、child 带「已确认」；占比分母=已确认合计；partial 原注记+unconfirmed 候选量 |
| 3' | status=partial：只有 main（children/combined 缺） | incomplete | 三列；合计列 —、main 标签「主会话（仅主）」、子列 —；无轨道/入口/浮层；KPI 行取主分区；注记保留原因 |
| 3''a | status=partial：三分区齐全但任一分区的 total/requests/input/output 任一为负，或 m+c≠a（整数严格） | warning | 原紧凑头部；「统计待核对」注记并保留 partial 原因（不展示误导性拆分） |
| 3''b | status=partial：其余形状残缺（缺 total/requests/input/output 槽；仅 main+combined 无 children） | fallback | partial 注记 |
| 4 | complete：main/children/combined 缺一，或 total/requests/input/output 任一非有限 | fallback | 「主子拆分不可用」（缺失≠0，null/undefined/NaN/字符串/缺键同路） |
| 5 | complete：任一分区的 total/requests/input/output 任一为负，或三值齐全者的 m+c≠a（整数严格）；scope 类 `base.total≠a.total` | warning | Chip 不动；原紧凑头部 + 「统计待核对」注记；不出三列/占比/拆分入口 |
| 6 | complete：`c.total===0 && c.requests===0` | compact | 原紧凑头部；无入口、无注记（明确无子用量无子请求） |
| 7 | complete：其余（含子 0 Token 有请求、双零有请求） | split | 三列摘要（真实比例；总 0 时不画轨道、列头不渲染占比元素，浮层占比行与 aria 给 —） |

显示缩写舍入不反算；「0 / null / 缺键 / 负值」四态严格区分；适配器默认 0 不作证据。`fee.valid`＝三侧 cost_usd 均有限非负且 `round(m+c,8)===a`；任一侧缺价或对不上→合计「—」、两侧照显（费用行存在性不再只看主侧，§11.2 相应条款废止）；两侧有价而不等→badprice 低强调注记+合计格「待核对」title；`fee.hasRatio`＝costOn && valid && 合计>0 && state∈{split,confirmed}。占比文案：主实算一位小数、子取补数（100−主一位小数），极小非零 <0.1%/>99.9%，杜绝双侧独立舍入差 0.1pp；轨道/构成条宽度恒 `pct.toFixed(3)` 真实比例（2% 保底退役），0 不绘制对应段，总 0 无比例。`state.cost=false`：三列费用行、表格费用两行与费用轨整体不渲染。

### 12.2 渲染结构（DOM 钩子冻结；采集/测试取数点）

- 作用域：新样式全部锚定 `V=.zu-stat-tip--<variant>`（VL1/VL2 浅色双形态照 §11 既有写法）；类名 `zu-ua-*` 前缀；颜色只用已登记 Token 的回退位写法；字号 `calc(var(--ui-font-size,14px)±Npx)`。卡根 `container-type:inline-size`，`@container (max-width:479.98px)`：合计占首行整行、主子两列、KPI 2×2、浮层两端重复百分比隐藏（479 折/480 不折；与 `data-zu-mode` 四档正交，不改 positionTip）。
- 三列摘要 `.zu-ua-sum[data-zu-ua-state][data-zu-ident]`：`.zu-ua-cols` 34%/33%/33% 无边框无底色；列=`.zu-ua-k`（−2px，主/子带 8px `.zu-ua-dot` 与 `.zu-ua-pct`）+`.zu-ua-v`（+8px tabular，合计 700 主/子 600，长值 `zu-turn-l1/l2` 缩字+title 全值）+`.zu-ua-fee`（估价 −2px，金额 b 600；fxqIcon 估价帮助只挂合计列）。
- 轨道行 `.zu-ua-split`（flex row gap 8，position:relative）：4px `.zu-ua-track[data-zu-ua-bar="token"][data-main-pct][data-child-pct]`（role=img aria-label）+ `.zu-ua-more` 按钮（aria-expanded/controls/haspopup；`::after` 箭头 `›`/`˄` 随 aria-expanded 由 CSS 切换）+ 内嵌 `.zu-ua-pop`（absolute right:0 top:calc(100%+4px) width:min(400px,100%)；`[hidden]` 同步）。incomplete 不渲染整行。
- 浮层内部 `statUaDetailHtml`：标题行（`.zu-ua-pop-t` detailTitle + `.zu-ua-pop-x` 24px 关闭钮 data-zu-ua-close）+ `.zu-ua-pop-body`（受限内滚，标题/关闭恒可达）内 `.zu-ua-pop-tb`（12px/16px、td 1px 6px、行高 18、表头 20、分组线 4px；四列=指标/主会话/子会话/合计；数字右对齐 tabular、合计列 700；原始值经 `data-v`+title 绑定）+ `.zu-ua-bars` 双构成轨（5px/行高 16/间距 2/两端 48px 数字位；`data-zu-ua-bar="pop-token"|"fee"`）+ 底部跳转（仅 session+桌面；`d.sub.list.length===M.childCount` 才写「查看 N 个子会话」，否则沿用「查看子代理面板」）。
- KPI 行 `.zu-ua-io`：输入（缓存构成条）/输出（思考构成条）/均速（tpsBand）/请求 四列 grid，复用 insKvItem 结构与 title；请求全卡只出现一次（活动摘要 skipRequests）。
- 注记 `.zu-ua-note`：M.note 为 null 不渲染；文案在模型内备好（签名 `statUaNoteHtml(M)`）。

### 12.3 身份绑定与换目标关闭（supersedes §11.2「弹层复用范围说明机制」中只记 kind 的部分）

- `statUaIdentityOf(kind, base, d)`：`turn|sid=<sid>|anchor=<turnId>:<ended>`、`session|sid=<sid>`、`today|day=<本地 YYYY-MM-DD>`（渲染端本地时钟，同 statChartScopeDay 口径，不用 today.started）、`project|pid=<project_id||directory>|tab=<cur|all>`、`all|src=all_projects`。身份串不含显示文本。
- 实例闭包新增 `statPopOpenIdentity`（typeof 守卫）：`statScopeCommit` 打开时记录触发按钮 `data-zu-ident`；各弹层构建 open=kind 同且（身份未记录‖身份相同），不匹配清空 `statScopeOpenKind/statPopOpenIdentity`（标题相同不能复用）。范围说明按钮与拆分按钮都带 `data-zu-ident`。
- 换目标与切 Tab（projTipTabActivate；project 身份串含 `tab=`）都由上面的渲染身份门清三串（`statPopIdentityReset` 的调用点＝statHead／statUaSummaryHtml 的身份门与 statPopReconcile 的 kind 级兜底，各激活函数不单独调用）；08 `drawTip` 在 `display:block` 后守卫调 `statPopReconcile()`：`ua:` 打开中而新 DOM 无对应浮层、或浮层 kind 与开启态不符→清状态并回焦（无浮层时优先 `.zu-scope-btn`，否则 tipFor）；仍在→`statUaPopPlace()` 重定位。同目标刷新保留浮层/焦点/滚动/选区（drawTip 既有守卫），零新增监听/定时器/Observer。
- 浮层定位 `statUaPopPlace()`（同步，禁 rAF/定时器/监听）：复位→量测 popH 与 `.tbody`/按钮 rect→`below→above→较大侧 max-height 内滚`；宽度与右对齐由 CSS 保证（父根已被 positionTip 钳 8px）。关闭按钮 `[data-zu-ua-close]` 走 statInspectorActivate 委托（pointerdown 提交关层并回焦触发按钮、click 吞同身份 <1s；键盘 Enter/Space 的原生 click 无 pointerdown 前置，在同一委托的执行分支关层，对已关浮层幂等）。

### 12.4 退役与保留

- 退役：`statUaSplitHtml`、`statUaPopRows`、`statUaTrackWidths`、`statUaPctText`（2% 保底与 `<1%` 粗粒度一并退役）、`.zu-ua-legend/.zu-ua-li/.zu-ua-sp` 样式。
- 保留不改：`statUaView/statUaAdapter/statUaBlockOf`（适配层与基座回退语义）、`statUaSubOpenActivate`、`statInspectorCore`（compact/fallback/warning/incomplete 之外的紧凑头部继续用）、Chip（`it(...)` 第一参）逐字节不变、四卡宽度档与 positionTip。

### 12.5 测试锁定点

- 单元/装配：tests/overlay-usage-inspector-32.test.cjs（G 矩阵按本节契约更新：三列标签、G05 守恒夹具、G08 三列费用、装配串源码锁）；tests/overlay-stat-kpi-differentiation.test.cjs §10.4 按钮整串（+data-zu-ident）；三个 *-tip-layout 的 hygiene 豁免 `@container` 前导；tests/overlay-stat-tooltip-b.test.cjs（六态矩阵与边界、费用 8 位对账、占比阈值与补数、身份门与 reconcile 兜底、关闭钮键盘可达与鼠标重放）。
- 数据正确性：RaxBox-Tooltip-B-R2 cases.py 28 场景×5 范围（expect→六态映射见 GATES.md §1），oracle feeRatio 对 token.hasRatio/fee.hasRatio；守恒按原始整数严格相等，费用 8 位。
- 交互：pointerdown→click 一次开层、再点收、Esc 先收子层回焦（statScopeEsc）、Enter/Space 一次一击、关闭钮回焦、同目标刷新保浮层、换目标/切 Tab/跨日/换轮关旧浮层、数据不可拆关闭回焦、全程零 usage 查询。
- 几何（GATES §2）：三列起点 3.2%/35.5%/67.3% ±2pp、基线差 ≤2px、条误差 ≤1px、行高 18±1、条高 5±0.5、浮层完全落在 .tbody 内、开合外框差 ≤1px、479/480/481 折行临界。
