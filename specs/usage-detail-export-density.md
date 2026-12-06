# 统计详情中心（P4）——本地导出与密度设置

状态：P4 正式规格（A06 起草，总控裁决 DEC-13，2026-12-02；已实现（v535），代际号见 06 分片台账）。上游契约：usage-detail-query.md（历史规格 `usage-detail-query.md`，已随历史规格清理删除） / [usage-detail-center.md](usage-detail-center.md)（P3，下称「查询规格」「中心规格」）、[stat-kpi-differentiation.md](stat-kpi-differentiation.md)（P2，下称「P2 规格」）、[stat-tooltip-visual-hierarchy.md](stat-tooltip-visual-hierarchy.md)（P1 视觉层级）；开发包 02 §6、03 P4.4/P4.5、05 G2 P4 行（「P4 真实图表、导出、密度设置与旧配置」）。中心规格 §5 不做清单中 P4.4/P4.5 两条随本规格生效解除。

## 0. 不变量

1. **用户显式触发、纯本地**：导出只由详情中心页脚按钮触发，无自动导出、无定时导出、无网络上传；生成走渲染端 `Blob` + `<a download>`（先例 `src/overlay/11-instance-toolbar-chips.js:3435-3436`、`05-resmon-settings.js:1600-1601`），**零新 IPC、零主进程写盘**（全树无 `showSaveDialog` 使用，A07 §5.1）。
2. **只导统计元数据**：导出内容 = 对应视图信封 `items` 的投影；不含 prompt、回答正文、凭据、message/part 内容、路径原文、环境变量（G6 / 中心规格 §0）。
3. **不新增常驻定时器/监听器**；密度切换走既有 `render()` 急切重建（纯拼串差异），零新 CSS 类、零 Observer；Python 3.8；不读真实库。
4. **旧口径不动**：导出行的数值与详情页逐字同源（同一查询、同一舍入序）；密度不影响任何统计取值与门控（费用关、耗时缺失、models 缺失、`stats_error` 照旧）。
5. **缺键/非法值一律回退 standard**（密度）；导出列缺失=空串并在 JSON 侧保留「键省略=缺失」语义（CSV 的空串歧义由 §2.6 注记承担）。

## 1. P4.4 导出——触发与范围

### 1.1 入口与机制

- 详情弹框页脚在除总览外的页签（`view` ∈ `{requests, models, sessions, projects, cost, trend}`；`overview`、行内展开的 `turns` 与 3 行汇总的 `percentiles` 不提供文件导出入口（列定义存在，见 §2.2 表））且存在已加载行时显示「导出 CSV」「导出 JSON」按钮（费用关闭时按钮仍在，列集变化见 §2.4）。
- **纯渲染端导出，无独立 IPC action**：点击按钮后直接在渲染端（`05-usage-detail-export.js`）序列化当前页签**已加载**的行，经 `Blob` + `<a download>` 本地下载，零新增 IPC、零后端查询、零主进程写盘。
- `trend` 导出桶点表（无游标、行少）；`cost` 导出分组表。

### 1.2 行数帽与截断

- **导出行帽 `ZU_UD_EXPORT_MAX_ROWS = 5000`**（先例 `QD_EXPORT_MAX_ROWS=5000`，`src/quota/05-quota-detail.cjs:22`）：只导当前页签**已加载**的行；超过 5000 行时在渲染端只导前 5000 行并返回 `truncated: true`（无 Python 侧截断或独立导出查询）。
- UI：导出被截断时在弹框页脚界面上提示截断（如「已导出前 5000 行」），文件内不注明；不静默、不拒绝。
- 导出集合与当前页签已加载行逐行同源（同一筛选、排序与舍入序）。

## 2. P4.4 导出——列定义与 CSV 安全

### 2.2 列定义（CSV 表头恒英文 snake_case，稳定列序；渲染端本地化只影响文件名与注记文案）

| view | 列 |
|---|---|
| requests | `completed_at_local, completed_at_ms, id, session_id, turn_id, model_id, provider_id, query_source, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens, duration_ms, ttft_ms, gen_ms, rate_tps, rate_unavailable_reason, cost_est_usd*, cost_tier*`（agent 行级键有意不导出，身份由会话页 `subagent` 承载） |
| models | `model_id, total_tokens, requests, turns, sessions, avg_tps*, providers*, last_at_local, last_at_ms, cost_est_usd*, cost_tier*` |
| sessions | `name, session_id, parent_id*, subagent*, total_tokens, requests, turns, last_at_local, last_at_ms, cost_est_usd*, cost_tier*` |
| projects | `name, project_id, unattributed*, total_tokens, requests, turns, sessions, last_at_local, last_at_ms, cost_est_usd*, cost_tier*`（不导路径原文） |
| cost | `model_id, provider_id, requests, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, pure_output_tokens, total_tokens, bare_input_tokens, cost_bare_input_usd, cost_output_usd, cost_cache_read_usd, cost_cache_write_usd, cost_est_total_usd, price_tier, price_version, last_at_local, last_at_ms` |
| trend | `bucket_start_ms, bucket_end_ms, bucket_label, bucket_state, requests, input_tokens, output_tokens, total_tokens` |
| overview | `requests, input_tokens, output_tokens, total_tokens, bare_input_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, pure_output_tokens, turns, sessions, rated_requests, unrated_requests, rate_coverage, rate_tps, avg_ttft_ms, avg_duration_ms, cache_hit, reasoning_share, avg_tokens_per_request, avg_input_per_request, avg_output_per_request, cost_per_request*, cost_per_million*, cost_est_usd*`（单 KPI 对象一行；列定义仅为 §2.5 F-A 键↔列对账存在，UI 导出入口仍按 §1 六视图） |
| percentiles | `metric, p10_tps, p50_tps, p95_tps, p10_ttft_ms, p50_ms, p95_ms, p10_dur_ms, sample_count, candidate_count`（3 行汇总；同上仅对账用，UI 不提供导出入口；p10=n≥20 慢端/长尾，缺样本空串与 p50/p95 同语义） |

- 时间列双格式：`*_local` = ISO 8601 本地时间含 UTC 偏移（`2026-12-02T10:30:00.123+08:00`），`*_ms` = epoch 毫秒（DST/跨午夜可复核）；单位：token=个、时长/延迟=毫秒、金额=USD 原值（不折汇率，`price_version`/`fx` 放 JSON 信封）。
- 数值列原始精度（不做千分位/四舍五入以外的加工；速率 1 位小数与 UI 同源）。
- 标 `*` 的列可选（信封按缺失省略该键，CSV 空串兜底）；`cost_est_usd` / `cost_tier` 随费用开关剥离（§2.4），cost 视图的 `price_tier` / `price_version` 是非金额元数据、费用关保留。

### 2.3 CSV 转义与公式注入防御（新写，配逐条测试——仓库无先例，A07 §5.1）

1. **公式前缀防御**（仅文本类型的列——按实现：`id` / `session_id` / `turn_id` / `model_id` / `provider_id` / `query_source` / `rate_unavailable_reason`（请求页），`providers`（模型页，数组转 JSON 文本），`name` / `parent_id` / `subagent`（会话页），`name` / `project_id` / `unattributed`（项目页），`price_tier` / `price_version`（费用页），`bucket_label` / `bucket_state`（趋势页）；列名以 §2.2 为准）：首字符 ∈ {`=`, `+`, `-`, `@`, TAB, CR} → 整个字段前缀单引号 `'`（以 `-` 开头的文本同样防御）。**数值列不加前缀**（`-123` 等负数是合法数字，Excel 不执行；加前缀反而破坏可用性）。
2. 含 `,`、`"`、CR、LF 的字段：双引号包裹 + 内部 `"` 翻倍（RFC 4180）。
3. 行分隔 `\r\n`，字段分隔 `,`；文件开头 UTF-8 **BOM**（Excel 中文兼容）；空 `null` 与缺失 → 空串。
4. 生成在渲染端完成，转义函数纯函数化（便于 VM 测试），不依赖 DOM。

### 2.4 费用开关一致性

- `state.cost === false`：CSV **不生成** `cost_est_usd/cost_tier` 及 cost 视图的全部费用列（列集收窄，不占空列）；JSON 同步剥费用键；按钮旁注「费用列未包含（费用显示已关闭）」。费用开启时列带 `cost_tier`（exact/fuzzy/default）。
- 估价标签：费用开启时 JSON 信封带 `pricing:{estimate:true, label:"current-estimate", priceVersion?, fx?}`——`estimate` 恒 true；`priceVersion` 取当页行级的牌价版本（后端键 `priceVersion`），缺则省略；`fx` 是汇率数值（界面快照 `fx.rate`），价表失败 / 无汇率时省略（此时金额是美元原值）；费用关闭时整个 `pricing` 键省略。CSV 无信封，列名 `cost_est_usd` 本身携带「估算」语义 + 注记文案说明「当前牌价重算，非账单」。

### 2.5 JSON 导出

```json
{"schemaVersion":"1", "exportedAt":"<ISO>", "asOf":"<ISO>", "view":"requests",
 "scopeKey":"local:today:", "timezone":"Asia/Shanghai +08:00",
 "pricing":{"estimate":true, "label":"current-estimate", "priceVersion":0, "fx":7.2},
 "warnings":[…], "rows":[…]}
```

- `rows` = 信封 `items` 的浅投影（键名同信封，缺失键省略——保留「缺失≠0」语义）；无公式注入问题，不做 §2.3 的前缀防御。
- `pricing` 按 §2.4：费用关闭整键省略；`priceVersion` / `fx` 各自缺则省略（上例为费用开启且两者齐备的形态）。

### 2.6 文件名与注记

- `zusage-usage-<view>[-<净化 scopeKey>]-<YYYYMMDD-HHmmss>.<ext>`（本地时区）：scopeKey 段只保留 `[A-Za-z0-9_-]`，其余字符（含路径分隔符、控制字符、非 ASCII）折成 `-` 并去首尾 `-`、截 60 字符，净化后为空则整段省略；同秒重名由浏览器下载行为处理（不追求唯一性硬保证）。
- CSV 的缺失=空串歧义：JSON 导出承担精确语义；CSV 页脚注记「空单元格=该行无此数据或指标不可用（如无效生成窗口）」。

## 3. P4.5 密度设置

### 3.1 配置落点与兼容

- 键：`localStorage["zusage3.density"]` ∈ `compact | standard | detail`（`zusage3.*` 是显示偏好的现行家：`zusage3.show/cost/lang/theme/barOrder…` 二十余键先例；**行为开关才进 config.json** 的仓库纪律不适用——密度是显示偏好，不动 `config.example.json`）。
- 读侧归一：缺键 / 非法值 / 旧版本残留值 → `standard`（对齐「显式 false ≠ 缺字段」纪律）。缺键仍选择 standard；视觉样式随 [视觉层级规格](stat-tooltip-visual-hierarchy.md) 更新，字段门控与默认明细条数不变。
- 设置页「显示」分区新增三选一枚举控件（复用既有下拉/分段控件原语）；切换即写 localStorage 并触发当前实例 `render()` 下一帧重画（即时生效）；**不监听 `storage` 事件**（不新增监听器纪律）——多窗口/多分栏不实时互相同步，重开浮层后生效（规格明示，不做跨窗通知）。

### 3.2 三档在四卡上的呈现（只改「拼哪些行/格与明细切片数」，不改样式体系）

| 档 | 呈现规则 |
|---|---|
| compact | 隐藏：规模行、耗时行、范围说明行、输入/输出副行（缓存命中率/含思考/构成条）；保留：核心区（总用量/输入/输出）、效率区（速度/费用）、明细表**默认前 3**（模型表与项目明细表同收 3，独立展开仍可看全量）、页脚时间范围、双 Tab、详情入口。宽度/断点/`fitModelNames` 不变 |
| standard | 保留完整 P2 KPI、范围说明、构成、明细和现有门控；项目明细默认前 5，模型明细默认前 6，独立展开不变。视觉布局以当前视觉层级规格为准 |
| detail | = standard 全部内容，另加：①副行增显「含缓存写入 N」（`cache_write > 0` 才显示，有值才显示纪律）；②明细表默认前 8；③规模行下新增「趋势 · 分布」两个次级文本链接——点击后打开详情弹框并直跳 `trend`/`percentiles` 视图，查询按需发起。模型图表独立按图表规格（历史规格 `stat-model-chart-migration.md`，已随历史规格清理删除）在卡片打开时查询；卡片关闭时不发图表查询。无对应 scope 支持（如 turn×trend）时该链接不渲染（中心规格能力探测同款） |

- **与视觉层级规格不冲突**：密度仍只决定哪些行/格进入拼串及明细切片数；三档共同使用更新后的视觉层级和长值分桶，四档断点与对比度规则保持。不得借视觉调整扩大 compact 隐藏集合、减少 standard/detail 内容或调整各档默认明细条数；不扩 UI 棘轮 baseline（`check_ui_consistency.py --check` 零新增指纹是硬验收）。
- 高度按档独立测量：compact 应低于 standard；detail 的增量行在窄窗随既有行折叠规则收起，不产生横向溢出。standard 优先通过排列与样式收紧，不隐藏字段换取高度。

### 3.3 移动端与 WorkBuddy

- 移动端：油猴构建内嵌完整桌面 overlay，`zusage3.density` 在手机页面是**独立 localStorage**，同键同档可用；不跨设备同步（mobile relay 上行偏好不含 density，首版不承诺同步——A07 §5.2 现状如实声明）。
- WorkBuddy：`wb-overlay.cjs` 偏好链是 `zusagewb.prefs`，不读 `zusage3.*`——**首版密度仅桌面 ZCode**；WorkBuddy 移植另立规格（拍板 §6-3）。

## 4. 验收

- 自动化（VM 切片 + 合成库）：
  1. CSV 转义逐条：`=cmd`/`+1`/`@x`/`\t=` 前缀单引号；`-123`、`1.5` 数值列原样；含逗号/引号/换行字段包裹翻倍；BOM 存在；CRLF 行尾。
  2. 导出 = 当前页签已加载行集合；超过 5000 行只导前 5000 行并返回 `truncated: true`，文件内不写注记、由界面提示截断。
  3. 费用关：CSV 列集断言（无费用列）、JSON 无费用键、注记出现。
  4. 密度归一：缺键/`"weird"`/旧值 → standard；三档四卡拼串快照断言（compact 隐藏集合逐卡、detail 新增键有值才显）；`html(d)` 同帧重绘不重复计数。
  5. detail 的「趋势/分布」链接：点击发对应 action，未点击时不发趋势或分布查询；模型图表查询按其独立门控进行，卡片关闭态零图表 spawn；turn scope 无 trend 链接。
  6. `check_ui_consistency.py --check` 零新增指纹；三档下 `statResponsiveCore()` 输出不变；阶梯断言不回归。
  7. 导出纯在渲染端完成（无独立 IPC action 与 Python 导出分支），覆盖 `05-usage-detail-export.js` 纯函数与弹框导出单测。
- 真实 Chromium：三档 × 深/浅 × 14/17/20px × 320–900 宽，四卡高度记录（compact < standard，detail 与原同档逐项对照）；对照字段、默认条数与完整值可达性；非目标 UI（tools 卡、速度卡、额度 chip）零差异。
- 实机：导出文件在真实 Excel/Numbers 打开无公式执行、中文不乱码（BOM 验证）；密度切换即时生效、重开浮层保持；Electron 真机未执行标 NOT_VERIFIED。

## 5. 不做清单（出现即违规）

- 自动/定时导出、网络上传、云同步、剪贴板自动复制（剪贴板只作为用户手动复制单元格的既有行为，不做整表一键复制）。
- 每 KPI 拖拽隐藏、自定义卡宽、用户自定义列集（列集由本规格冻结）。
- detail 档内嵌图表、常驻趋势查询、四卡直接渲染桶数据。
- 密度进 config.json / 跨设备同步 / WorkBuddy 首版覆盖。
- 导出 percentiles、导出正文/prompt/会话标题以外的文本字段。

## 6. 裁决（DEC-13）

- 导出超 5000 行截断（初版拟在文件内注记，落地按纯渲染端口径修订为仅在界面上提示截断、文件内不注明，见 §1.2 与 §7）；CSV 用 UTF-8 BOM + CRLF；WorkBuddy 首版不覆盖导出与密度。
- 导出列含 `session_id` / `turn_id` 元数据（不含正文、路径原文、凭据）。

## 7. 实现回写（独立 Review 后，2026-12-02）

- **列 key 以真实信封为准**：导出列定义的 `key` 必须是 `usage-detail` 各视图 items 的实际键名（排行视图为 `modelId` / `title` / `projectKey` / `unattributed` 等），不得自拟；测试对每个视图断言「列 key ⊆ 实跑样例的 item 键 ∪ 明确标注的可选键」。
- **费用关闭时保留的列**：剥离所有金额列；`price_tier` / `price_version` 属非金额的估算层级元数据，保留。
- **不导出路径原文**：`projects` 视图只导 `projectKey.projectId`（列 `project_id`，及 `unattributed` 标记），不导出整个 `projectKey` 对象（其 `directoryKey` 是路径原文）；全部视图均不导出路径原文。
- **公式注入防御的覆盖集**：文本列以 `=` `+` `-` `@` 或 TAB / CR 开头的，前置单引号；以 `-` 开头的文本（如 `--note`）同样防御；数值列的负数保持原样。以换行、全角「＝」、前导空格、U+FEFF 开头的载荷在 Excel / Sheets / Numbers 中均不构成公式向量，不做防御。
- **CSV**：UTF-8 BOM 仅出现在文件头一次；每一行（含最后一行）以 CRLF 结尾；正文不含 meta 或注记。
- **JSON 导出顶层形状**按 §2.5：固定白名单 `{schemaVersion, exportedAt, asOf, view, scopeKey, timezone, pricing?, warnings, rows}`（不含 `note` 字段），`rows` 保持列投影。
- **只导出当前页签已加载的行**：导出入口在弹框页脚（仅除总览外的六个页签：`requests` / `models` / `sessions` / `projects` / `cost` / `trend`；`overview` 与 `turns` 不提供导出），纯渲染端序列化、无独立 IPC action 与 Python 侧截断；超 5000 行只导前 5000 行并在界面上提示截断，文件内不注明。
- **第 2 轮审查回写（2026-12-02）**：cost 视图金额列定名 `cost_bare_input_usd`（裸输入费用，信封键 `costInput`）、`cost_output_usd`、`cost_cache_read_usd`、`cost_cache_write_usd`、`cost_est_total_usd`（估总），表尾另有 `last_at_local` / `last_at_ms`；`models` 视图首列表头为 `model_id`（非 `name`）、另有可选 `providers` 列——§2.2 表已随本条统一。
- **文件名含净化 scopeKey 段**：`zusage-usage-<view>[-<净化 scopeKey>]-<YYYYMMDD-HHmmss>.<ext>`（§2.6 已同步）。
- **JSON `pricing` 口径统一**：`{estimate:true, label:"current-estimate", priceVersion?, fx?}`——费用关闭整键省略；`priceVersion` 取当页行级牌价版本（后端键 `priceVersion`），缺则省略；`fx` 是汇率数值（界面快照 `fx.rate`），价表失败 / 无汇率时省略（金额为美元原值）。取代本规格早前 `fx:"usd_only"|"<rate>"|"none"` 的枚举口径，§2.4 / §2.5 已同步。
- **projects 视图列收窄**：只导 `projectKey.projectId`（列 `project_id`）与 `unattributed` 标记，不再导出整个 `projectKey` 对象（其 `directoryKey` 是完整路径原文）。
