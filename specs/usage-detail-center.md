# 统计详情中心（P3）——产品与 UI 规格

状态：P3 正式规格（A07 起草，总控裁决 DEC-12，2026-12-02；代际号见 06 分片台账）。查询与 IPC 契约见 usage-detail-query.md（历史规格 `usage-detail-query.md`，已随历史规格清理删除）。上游依据：开发包 02 §5、03「P3 统计详情中心」、05 G5/G6、06 攻击面 8/9；R-L3/R-D3 只取信息结构（图上的趋势图/导出/密度属 P4，本规格不出现）。

## 0. 不变量

- 四卡详情入口在 P3 真实可用前不出现；页签按「真实支持能力」启用，无能力的页签显不可用并说明原因，不出假入口、假按钮、假图表。
- 远端 scope、旧主进程显「不可用」并说明原因，不偷查本地，不回退本地全库（issue #40 同款 fail-closed）。
- 面板只展示统计元数据；不读、不显示、不导出 prompt、回答正文、凭据、消息表内容。
- 关闭态零查询：零 spawn、零 SQL、零新定时器/监听器；打开后有界查询（页 ≤100、范围 ≤366 天、每窗 ≤2 条活动查询）。
- 字段缺失与真实 0 严格区分：缺数据显示 `—`，真实 0 显 `0`。
- 动态 HTML 一律 `ttEsc`/`escAttr`（复用 07 分片既有 helper，不自造）；`reason`/`warnings` 全枚举，不复述后端任意文本；数值过 `isFinite` 门控。
- 旧卡统计口径不动：详情查询按完成时刻半开 `[start,end)` 归属；四卡既有聚合（`BETWEEN` 闭区间）不变。详情中心页脚带口径注记（中英双语），说明两种口径在恰零点边界行上可能相差 ±1 行。

## 1. 入口与能力探测

### 1.1 入口

- 四卡（本轮/会话累计/今日合计/项目累计）标题行右侧各一个「详情」图标按钮（14–16px，`aria-label`+`title`，图标经 `zuIcon` 注册表，不新增 inline-svg 指纹）。
- 入口随 P3 分片挂载，挂在四卡标题拼接处（`src/overlay/07-instance-render-and-tips.js` 四卡 tip HTML 构建段；P1 v533 后行号以动工时 grep `statHead`/`zu-stat-title` 定位）。
- 按钮可聚焦（`tabindex="0"`），Enter/Space 与点击等价（复用 pj-tab 的 pointerdown 先行 + click 兜底幂等模板，`06:3110-3119` 先例）。
- 点击行为：经渲染桥 `readPaneScope` 派生本 pane scope（`05-enhance-context-collect.js` 先例的一次性读取，不订阅、不 acquire）→ 打开详情弹框 → 主 tip 收起（走既有 hideTip 链，cause 同 `sub-pop` 类弹层）。
- **mobileMode（`window.__zusageMobileMode`）下不渲染入口**（无插件请求通道，A09 §3(d)）；WorkBuddy 不加载桌面 overlay，天然无入口。

### 1.2 能力探测与不可用前置

- 主桥能力帧带 `usageDetail:true`（与 `quotaDetail` 能力标记同位，`inject-main.cjs:1340`；缺标记 = 旧主进程必然没有 `usage-detail-` 分支）。
- 标记缺失（旧主进程）：入口仍渲染，点击后不发请求，弹框直接显「统计详情需完全重启 ZCode 后可用」（`reason:restart_required`）。
- 远端 pane（`REMOTE_IDENTITY_RE` 命中或 `remoteSessionId` 非空，渲染端 `01-git-and-doc-tooltips.js:136-154` 同款判定）：入口渲染为禁用态（`aria-disabled="true"`），点击/Enter 后弹框显「远程会话不支持本地统计详情」（`reason:remote_scope`），不偷查本地。
- 带工作区身份但 `remote_evidence` 不可判定的 pane：同远端处理（fail-closed）。
- 开关：不新增配置键（首版无常驻链路，无需关闭项；行为开关才进 config.json 的仓库纪律不适用）。

## 2. 弹框壳与生命周期

### 2.1 结构（以 `05-quota-detail-dialog.js` 为结构范本，不复用其 DOM/类名）

- 文档级单例弹框 `.zu-ud-dlg`：遮罩 + 居中卡片（`width:min(760px, calc(100vw - 32px))`，`max-height:min(720px, calc(100vh - 32px))`，`z-index:var(--zu-ui-z-modal,…)`，遮罩/阴影/圆角全部消费设计 Token，颜色引用一律 `var(--zu-ui-c-<T>,var(--color-<host>,原回退))` 包装形态；**不新增 UI 棘轮 exceptions**——遮罩与弹框底色优先复用 `05-quota-detail-dialog.js` 的既有原语类）。
- 组成：标题行（范围标题 + 关闭按钮）→ scope 行（数据源「本机」/ 范围选择）→ Tab 行 → 筛选行（按页签：搜索框 / 模型筛选 / 排序切换）→ 内容区（滚动）→ 页脚（分页 + asOf + 口径注记）。
- CSS 前缀 `zu-ud-`；Token 样式表经 `ZU_UI_ROOTS` 自动覆盖（登记义务见 impl-plan §3）。

### 2.2 状态机（每页签独立）

| 状态 | 触发 | 呈现 |
|---|---|---|
| loading | 请求在途 | 骨架/占位行，可取消（点击重试区或切换即取消旧请求） |
| ready | `status:"ready"` | 数据 + 页脚 `asOfMs`「取数于 HH:MM:SS」 |
| empty | `status:"empty"` | 「本范围内无已完成请求」中性文案 |
| partial | `status:"partial"` | 数据 + `warnings` 枚举对应的页内注记条（如「部分会话未关联到项目，已单列未归属」） |
| unavailable | `status:"unavailable"` | 原因文案（枚举映射，见 query 规格 §7），无数据冒充 |
| error | `status:"error"` / 回执缺失 / 回执超时 | 可重试按钮 + 原因文案；错误文案转义 |

- 部分与成功严格区分：`partial` 不冒充 ready；`empty` 不冒充错误。
- 真实 0 与缺失：费用关闭（`state.cost` 为 false）时费用列/入口整体不渲染（同四卡 8 个消费点纪律）；价表失败时估价显 `—` 不显 0。

### 2.3 生命周期

- **会话令牌（seq）拒旧**：打开、切页签、改 scope、改筛选/排序、关闭各自递增；回包 requestId + seq 双匹配才落 DOM，旧回包丢弃并清该页 loading（`zuQdSeq` 模式，`05-quota-detail-dialog.js:16` 先例）。
- **不使用账号 epoch**：本地统计不随账号走（quota-detail-local 在 `inject-main.cjs:3866-3867` 的同款论证）；代际 = 实例代际 `MY_GEN` + 弹框 seq。
- **每窗口 ≤2 条活动查询**：超限终止最早一条并回 `busy`（渲染端显示「已取消旧查询」），`__zuQdSuperseded` 机制同款（`inject-main.cjs:3813-3819`）。
- **Esc 分层**（先于主 tip、后于自身内层展开态）：详情内展开态/筛选下拉 → 弹框 → （弹框已开时主 tip 已收，无冲突）；焦点归还到打开前的入口按钮；入口按钮已被重渲染销毁时归还条根（`restoringFocus` 模式，08 分片先例）。document 级 keydown 打开时挂、关闭时摘，先过 `stale()`。
- **切会话/关窗失效**：快照 scope 键（sid+workspaceIdentity+起始时刻，`projTipKey` 同构）变化 → 令牌递增 + 在途查询按「可取消则取消（主进程 kill 在途子进程），否则 seq 拒旧」处理 + 已取数据清空；窗口销毁随窗终止全部在途（`inject-main.cjs:4689-4694` 同款登记）。
- **关闭清理**：关闭/`dispose` 时摘 keydown、清去抖定时器（结算 `clearTimeout` + `unref`）、清页缓存、恢复焦点；不留任何常驻轮询。
- **搜索去抖**：300ms 渲染端去抖，仅打开期间存在；关闭即清。
- **输入法组合保护**：搜索框开始输入法组合时取消此前尚未执行的搜索去抖。组合态期间，异步查询成功、失败或超时只更新内部状态，延后重建弹框；组合结束后再刷新待展示结果并按最终输入词去抖查询。用户主动切页、关闭或范围失效仍立即生效；组合尚未结束就切页时，原页标为过期，切回按其当前搜索词重取或命中相应缓存，不能显示与搜索词不匹配的旧表。关闭或重绘须清除延后的刷新；已移除的搜索框事件不得改动当前页，也不保留旧节点或定时器。
- **页缓存**：LRU ≤12 页，键 `(scopeKey|view|filters 规范串|sort|cursor)`，隔离 source/scope/filter/sort/cursor；只缓存 `ok:true` 且状态为 `ready`、`partial` 或 `empty` 的结果，错误与不可用结果不入缓存。重试跳过缓存并重取首页；弹框关闭全清；不接 `model_usage` 全库水位缓存体系。
- **分页失败不推进**：请求下一页时，仅 `ok:true` 且状态为 `ready`、`partial` 或 `empty` 才推进页边界栈。会话内展开的轮次分页遵循同一规则；回退上一页也要等成功后才提交回退后的栈。主桥短错误回执与后端完整错误信封（含 `ok:false` / `unavailable`）都不能改动边界、覆盖已成功的行或采纳错误信封内的行；错误或不可用状态仍按原有文案呈现。状态与 `ok` 矛盾的信封按 `bad_output` 处理，不当成数据。
- **百分位错误信封**：总览内的百分位查询不缓存或分页；完整错误信封展示错误状态与原因，不采纳其中的统计行；`meta.candidateRows` 等诊断字段仍可用于说明超限原因，且可以再次触发查询。

### 2.4 多窗口

- 弹框为文档级单例 per-window（每窗各自实例）；窗口间互不影响（scope/seq/缓存天然按 window 隔离）。多窗同时打开同一会话各自取数，不共享缓存。

## 3. 页签的最低真实功能（七个页签：总览 / 请求 / 模型 / 会话 / 项目 / 趋势 / 费用；turns 是会话页签内的行内视图，不是页签）

统一信封见 query 规格 §6；下列每项都必须有真实查询支撑，缺支撑的显不可用。

### 3.1 总览（overview）

- 范围 KPI：总用量/输入/输出（含缓存读取原值、含思考）、请求次数、轮数、会话数（按 scope 适用项；turn scope 无会话数格）。
- 完整构成：bare input（input−cache_read）、cache_read、cache_write、非思考输出、思考输出——数据齐备才拆；`hides_reasoning` 模型（Claude 系）的思考拆分格显「—（该模型不上报思考）」，不显 0。
- 平均耗时 / 平均首字延迟 / 加权均速 / 预估费用（费用开时）——口径同四卡（`usage_stats.row_gen_ms` 窗口；`>0` 样本门控）。
- 统计说明区：口径注记（半开区间 vs 旧卡闭区间；「估算是当前牌价，非账单」；轮数口径 `(session_id, coalesce(turn_id,''))` 与四卡三种轮数语义的差异）。
- 覆盖行：`coverage.firstMs/lastMs`（本范围首末完成时刻）+ 有效速度覆盖率（复用 `usage_stats.aggregate_requests` 的 rated/unrated 口径）。

### 3.2 请求（requests）

- 行级分页列表（默认 50，最大 100，keyset 游标）：完成时间、模型安全名、供应商、Token（input/output/total，副行 cache_read）、TTFT、速度 t/s（有效样本才显，`rateUnavailableReason` 缺失显 —）、耗时、估价（费用开时，带 tier 角标）。
- 行身份标记：`query_source`（main_turn/aux/子代理）徽标；子代理行带所属会话可跳转（点击 → 会话 scope 下钻，仅本地 pane 可用）。
- 筛选：时间范围（预设 今天 / 最近 7 天 / 最近 30 天 / 最近 90 天 + 自定义 ≤366 天；默认值见 §8.3）、搜索（模型/供应商归一名子串，不搜正文）、排序（time_desc 默认；token_desc）。
- 失败/取消请求不混入：本页签只查 `status='completed'`；总览统计说明区注明「失败/取消请求不在详情计数内」。

### 3.3 模型（models）

- 排行行：模型名、Token、请求次数、加权均速、预估费用、占比（分母=范围内总量）；默认 Token 降序，可按请求次数/时间排序（费用不做排序键，见 query 规格 §5.4）。
- provider 展开：同名模型多 provider 时行内展开子行（provider 名、Token、请求、费用），展开态进弹框状态防迟到回包重绘丢失（`details.open` 进状态，`05-quota-detail-dialog.js:1753` 先例）。
- 搜索：模型名子串过滤。
- 牌价标注：每行带匹配层级（exact/fuzzy/default，P2 已在快照加 `tier` 附加键，查询侧沿用 `token_pricing.lookup_full` 同一函数）；多 provider 时费用说明注明「显示价为首个 provider 牌价」。

### 3.4 会话（sessions）

- **用量排行**（新查询，不用 `recent_sessions` 冒充——其排序键是 recency，`zusage.py:2459-2468`）：会话名（缺失显「(无标题)」）、Token、请求次数、轮数、预估费用、最近完成时刻；默认 Token 降序，可按请求次数/最近时间排序。
- 行点击下钻：该会话 scope 的请求页（含子代理会话；子代理行带标记）。
- 历史轮次：选中会话在详情内展开其最近轮次列表（复用 `turn_usage` 逐轮行读取的口径，`zusage.py:6644-6660` 先例；有界：最近 50 轮 + 游标），轮行带 `user_message_id` 派生的轮序号展示（仅作展示锚，不作查询身份）。
- 范围控件同请求页；排行只含范围内有已完成请求的会话。

### 3.5 项目（projects）

- 双段：**当前项目会话排行**（scope=project，同 3.4 行形状，聚合限定在该项目根归属会话）与**全部项目排行**（scope=all_projects，新查询：parent 链根归属 + `(project_id, norm_path_key(directory))` 项目身份，未归属桶单列）。
- 未归属/截断说明：未归属桶显式成行；组数超上限时 `partial` + 「已显示前 N 个项目」注记（对应 `groups_truncated`）。
- 当前项目排行不需要 500 截断的四卡快照链（四卡 `projects_truncated` 的「全量排行」由本页签承载，A10-P3-9 链路闭环）。

### 3.6 费用（cost）

- 分项表：模型 × 供应商分组（Token 六列拆分：bare input / cache_read / cache_write / 非思考 output / 思考 / 合计），每组输入/输出/缓存费用分项 + 合计。
- 计价沿用同一舍入序与 FX 规则（未舍入值对账、USD 基准、无汇率按原规则降级）；每行带 tier 与牌价版本标注。
- 当前价重算显「估算」标签，不冒充账单/合同折扣/历史价；0 是有效值，未知显 —。
- 组数上限（默认 200）：超限 `partial` + `groups_truncated`，不静默截断。
- 费用关闭（`state.cost=false`）：「费用」页签呈禁用态（`disabled` + `aria-disabled`，悬停提示「费用显示已关闭」），不发查询；若被切到（键盘方向键等路径）整个页签显「费用显示已关闭」+ 开启指引（请求侧 fail-closed，渲染端丢弃不算数）；重开费用后下一次渲染恢复可用。

## 4. 响应式与可达性

- 宽度：`min(760px, calc(100vw - 32px))`；内容区容器查询三档（≥640 双列 KPI、≥440 单列、<440 紧凑列表化），容器查询不新增 resize 监听（`05-quota-detail-dialog.js` 同款）。
- 窄容器：请求/排行表收列为 名称+Token+请求 三列，TTFT/速度/费用以副行挂在名称下（四卡 narrow 同构纪律，费用列不可丢）。
- 高度：内容区滚动，滚动条可见（不做 hide-scrollbars 式隐藏）；页脚分页/口径注记恒可达。
- a11y：Tab 行 `role="tablist"`+`aria-selected`（先例 `07:393-395`）；表格表头 `aria-sort`（P2 表头先例）；roving tabindex 方向键切 Tab（`05-quota-detail-dialog.js:2102-2118` 先例）；关闭按钮独立 `aria-label`；状态区 `aria-live="polite"`。
- 主题与字号：深/浅随宿主变量；全部字号 `calc(var(--ui-font-size,14px) ± Npx)`；14/17/20px、中英文、高 DPI 全验收（G3 矩阵抽样：320/375/440/540/760/900 宽 × 600/720/900 高）。
- 转义：所有动态插值经 `ttEsc`/`escAttr`；`fmtMoney` 的 `<¥0.01` 输出在 `title` 属性中二次转义陷阱按 `07:330-334` 注释先例处理。

## 5. 不做清单（P4 边界，出现即违规）

- 趋势图/小时桶/昨日同期对比（R-L3 图上的日柱状图属 P4.1）。
- CSV/JSON 导出、剪贴板导出（P4.4）。
- 密度设置 compact/standard/detail（P4.5）。
- P50/P95 百分位（P4.2）。
- 历史估价/价格时间线（P4.3）；本页签只有「当前牌价估算」。
- 跨页事务快照声明、全量下载后渲染端切片、每 KPI 自定义开关。

## 6. 验收场景

### 6.1 可自动化（VM 切片 / handler 切片 / 合成库）

1. 能力帧缺 `usageDetail` 标记 → 点击入口不发请求、显 restart_required 文案。
2. 远端身份 scope → 入口禁用态 + 点击显 remote_scope，零请求发出（spy 计数 0）。
3. seq 拒旧：同弹框连续改筛选两次，旧回包（人为延迟注入）不落 DOM、不覆盖新数据。
4. 每窗并发上限：3 条并发请求 → 第 1 条被终止且收到 busy，窗内剩 2 条。
5. Esc 分层：内层展开开 → Esc 只收展开；再 Esc 关弹框且焦点回入口；入口已被重渲染销毁时焦点回条根。
6. 切会话失效：弹框打开中快照 scope 键变化 → 数据清空 + 在途请求终止/拒旧。
7. 关闭清理：close 后 keydown 已摘、去抖定时器已清、页缓存长度 0；`dispose` 后零监听残留。
8. 转义：模型名/会话标题含 `<img onerror>` payload → textContent 落地；reason/warnings 枚举外文本不渲染。
9. 缺失 vs 0：信封缺 `cost_usd` 显 —、`0` 显 0；`warnings:["cost_fuzzy"]` → 注记条出现且文案为枚举映射。
10. 状态矩阵：loading/ready/empty/partial/unavailable/error 六态逐个注入断言（含 partial 不显示成功样式）。
11. 费用关：cost 页签不发请求、四卡入口的费用列不存在。
12. 分页无重复漏行：合成库 250 行，逐页翻完 keyset 无重复无遗漏（Python 侧同断言）。
13. 图表下钻直达请求页，首查在途时开始输入法组合；成功、失败和超时回包都不移除搜索框或打断组合。结束组合后恢复刷新，按最终输入词查询；切页或关闭时不再补绘旧页。搜索去抖未触发即开始组合并切页时，切回原页须按保留的搜索词重新取数。
14. 图表下钻请求页的下一页收到后端完整 `unavailable` / `error` 信封时，页边界栈不推进；成功与部分成功仍按原分页行为推进。
15. 完整错误信封不进入页缓存；图表下钻首页与已缓存首页后的分页 `error` 均可真正重试，`unavailable` 沿用仅展示原因的交互。会话展开轮次的下一页或上一页失败不改边界和已成功行，成功、部分成功和空页按各自规则推进；百分位错误信封不展示其所带的统计行，并保留候选行超限等诊断说明。

### 6.2 实机（CDP / 真机，按 tests.md §4）

1. 四卡入口出现、点击打开、Tab 切换、翻页、搜索、关闭焦点还原全链路；确认零新增错误（diag FATAL 计数/`__zusageGen` 证据纪律）。
2. 打开弹框期间主 tip 不再互抢；Esc 层级与宿主输入不冲突（不 preventDefault 全局）。
3. 旧主进程组合（不重启直接换 overlay）：入口点击显重启提示，无无回执悬挂。
4. 深浅主题、14/17/20px、320–900 宽 × 600–900 高抽样：无溢出、页脚可达、滚动条可见。
5. 打开期间快照泵/额度 chip 正常刷新（异常路径不阻塞其他链，G5）。
6. 关闭态（未点开过）：无 Python 子进程、无新定时器（CDP `__zusageGen` 与进程观察）。

## 7. 修订 v2（对抗预审后，2026-12-02；与上文冲突处以本节为准）

- **会话页签的「历史轮次」**有了查询契约：`usage-detail-turns`（scope 仅 session，行 = 轮序 / 完成时刻 / 聚合 token / 请求数），点击会话行展开第一页 + 游标，复用同一信封与 seq 拒旧；空态 `empty`。`ZU_UD_VIEWS` 含 `turns`（不是页签）。
- **渲染端只按后端 `status` 分六态**：数据完整性类 warnings → `partial`，展示质量类 → `ready` + 注记条（映射见查询规格 §6）；未知 warning 枚举走通用文案。
- **空态缺键**：`empty` 时后端省略 `dataTimeRange` / `coverage` / `nextCursor`，`totalCount=null`；渲染端按缺键显 `—`。
- **请求体带 `view`**（由 `zuUdBuildRequest` 放入，与 action 后缀一致）；`restart_required` 是渲染端合成的状态；错误枚举无 `disabled`。
- `index_unknown_fullscan` 注记每弹框打开周期至多显示一次。

## 8. 修复回写（review-fix-merge 第 1 轮，2026-12-02；与上文冲突处以本节为准）

六路独立审查（四卡正确性 / 弹框状态机 / 变异 / 安全边界 / 性能兼容 / 文档副本）后的修复口径。实现以 `05-usage-detail-dialog.js` 与 `07-instance-render-and-tips.js` 为准，回归见 `tests/overlay-usage-detail-dialog.test.cjs` 的「R2-/R4-/R5-/R6-/N1」用例与 `tests/overlay-stat-detail-entry.test.cjs`。

**入口与远端（§1.2 补充）**
- 身份读不到（`api.getScope()` 为 null 或 sid 为空）时的仲裁与统计链同门控（00 分片 `sessionFor` 无桥回退、02 分片 `zuKey`）：只有快照 `remote_evidence === false`、当前会话行未标 `remote`、泵没有把本 pane 绑定到远端（`scope_bindings[pid]` 为空），才按本地放行；否则一律同远端（禁用态）。原先默认当本地，会让无桥远端窗格的今日 / 项目 / 全部项目入口偷查本地库。
- 弹框自身对远端身份 fail-closed：`scope.sessionId` 呈 `remote:(ssh|wsl|docker|server):` 形态、或入口透传的 `scope.identity` 命中 `REMOTE_IDENTITY_RE`，同样显 `remote_scope`、零请求。入口把桥 identity（非空时）随 scope 透传。
- detail 档「趋势 · 分布」链接在远端 pane 同步 `aria-disabled="true"`。

**直跳（usage-detail-export-density.md §3.2 ③ 的白名单）**
- `open(kind, scope, triggerEl, { view })` 只认两个值：`trend`（合法页签；turn 范围不支持则回总览）与 `percentiles`（非页签：落总览并自动触发一次分布查询）。`cost`、`turns` 与任何非法值一律回总览——按全量视图枚举放行会让费用关仍发费用查询、turn×trend 照发、非页签视图跌进费用表。

**状态机（§2.2 / §2.3 补充）**
- 切离页签时复位原页签的在途标志：其在途请求已随 seq 递增作废，不复位则切回时「在途不重发」恒成立、骨架屏永久卡死。
- 费用关在取数入口统一 fail-closed：停在费用页签期间关闭费用，翻页 / 改时间范围 / 重试全部零请求，页签转 `cost_off` 壳、旧费用行清空、不给导出入口。
- 「计算分布」在途禁重（单飞）；切会话失效（`scope_mismatch`）之后分布、筛选条与全部查询入口零请求，不再用重算的预期键绕过校验。
- 会话行再点即收起重渲染；轮次「上一页 / 下一页」边界栈与主分页同构（追加页成功才压栈）。
- 前置不可用壳（`remote_scope` / `restart_required`）先捕获入口再建壳，关闭后焦点归还打开前的元素。

**键盘（§4 补充）**
- 方向键 / Home / End 按当前范围实际渲染的页签索引移动，并跳过禁用页签（费用关的 cost）。
- roving tabindex：未选中的页签 `tabindex="-1"`，不进 Tab 圈。

**pane 归属（§2.3 补充）**
- 四卡 tooltip 挂在 `document.body`，入口按钮沿父链找不到 pane 根：入口把当前 pane 的 SessionPane 根经 `open` 第 4 参 `paneRoot` 显式传入。
- 归属键含 `data-zusage-remote-session-id`；pane 节点被宿主整体替换（属性观察看不到）时由父节点 childList 触发复核，同样失效。

**行键（以后端为准；渲染端不再自拟键名）**
- overview：`averageDurationMs` / `averageTtftMs` / `rateTps`（三张均值 KPI）、`pureOutput` + `reasoning`（输出构成拆分）、`rateCoverage` + `ratedRequests` / `unratedRequests`（有效速度覆盖率行；键省略即不渲染）。
- projects：显示名取 `name`，缺 name 退回 `projectKey.directoryKey`（`projectKey` 是 `{projectId, directoryKey}` 对象）；未归属桶的标记是 `unattributed: true`。
- cost：「非思考输出」列读 `pureOutput`；估价单元格带输入 / 缓存 / 输出费用分项（`costInput` / `costCacheRead` + `costCacheWrite` / `costOutput`）与牌价层级、牌价版本标注（`tier` / `priceVersion`）。
- turns：完成时刻读 `lastAt`；「轮序」列是「最近第 N 轮」的展示序号（近 → 远，跨页累加），不是查询身份。

**导出（usage-detail-export-density.md §2 的界面侧）**
- 超 5000 行被截断：只在页脚提示「已导出前 N 行（共 M 行，可缩小时间范围）」，文件内不注明。费用关闭时导出按钮旁注「费用列未包含（费用显示已关闭）」。trend 行按原始行键导出。

**热重载**
- 03 分片 `disposeOverlay()` 调用弹框的 `zuUdDisposeAll()`（摘 document keydown、断 pane 观察、清去抖与兜底定时器、移除 DOM）；本代已旧（`stale()`）时不再排去抖、不再发请求。信封校验传代际号，回包 `requestId` 做 `zusage-<gen>-<seq>` 跨代全等匹配。

### 8.1 第 2 轮修复回写（review-fix-merge 第 2 轮，2026-12-02；与 §8 冲突处以本小节为准）

**入口远端仲裁的两处校正**
- 泵对本地 / 无身份 pane 恒写「显式本地绑定」`scope_bindings[pid] = ""`：空串是本地，只有非空才算泵绑定到远端。§8 写的「`scope_bindings[pid]` 为空」指值为空，不是键不存在。
- 「当前会话行未标 `remote`」读的是快照 `session.remote`（`sess` 只是渲染函数里的局部变量，入口处读不到）。
- 桥的 `getScope()` 抛异常或返回非对象，一律按「读不到身份」处理（走远端仲裁），不打断四张卡的悬停卡渲染。

**各页签与实现的对应（渲染端不得自拟键名，以后端真实输出为准）**
- 模型页签「均速」读 `avgTps`、「占比」的分母读 `meta.rangeTotal.total`（均为 models 视图行 / 元数据键）。牌价层级显示文案（精确 / 近似 / 默认牌价），不裸显 `exact` / `fuzzy` / `default`。
- 当前项目范围（`scope.kind = "project"`）的项目页签是该项目的会话排行（列同会话页签：会话、Token、请求、轮数、估价、最近完成；子代理行带标记；行点击下钻）。全部项目 / 今日 / 本轮 / 本会话范围下才是项目桶排行。
- 请求页签的 Token 列是输入 / 输出 / 合计三列。
- 费用页签「非思考输出」读 `pureOutput`；该行无思考（`reasoning` 键缺席）时后端省略 `pureOutput`，回退显示总输出。
- 总览输出格：`pureOutput` 与 `reasoning` 两键齐备才拆「非思考 / 思考」；`reasoning` 为显式 `null` 显「该模型不上报思考」（后端只在范围内全是不上报思考的模型时给 `null`）。
- 弹框内金额的汇率来源与四卡同款：快照 `fx.rate`；无汇率时退美元原值。

**状态机补充**
- 翻页（上一页 / 下一页）与改筛选同样作废在途的行内轮次展开。
- 切离总览时作废在途的「计算分布」；被 seq 拒旧的分布回包作废当前分布并重绘，不留「计算中」冻结。
- 费用页签在途期间费用被关：迟到的回包不采纳（页脚不残留旧计数）。
- 不可用态（费用关 / 切会话失效 / 范围不支持）的页脚不显示「已加载 N 条」。
- pane 节点被宿主整体替换而失效后，断开归属观察。

**导出**
- 不导出路径原文（导出规格 G6）：projects 行只投影 `projectId`（`projectKey.directoryKey` 不导出）；当前项目范围的 `scopeKey` 与文件名剥掉目录段（查询请求本身仍带完整目录作项目身份锚）。
- 当前项目范围的项目页签导出按会话列（`view` 记为 `sessions`）。
- JSON 的 `pricing = {estimate: true, label: "current-estimate", priceVersion?, fx?}`：费用关闭时整键省略；`priceVersion` 取行级牌价版本，`fx` 是界面快照的汇率数值，二者缺则省略键。
- models 导出列增加 `avg_tps`。

### 8.2 第 3 轮修复回写（review-fix-merge 第 3 轮·缩小范围，2026-12-02；与上文冲突处以本小节为准）

- **入口远端仲裁补充**：桥身份可读且为本地形态时同样复查泵绑定（泵仍把本 pane 绑定在远端——刚从远端切回本地的窗口期——按远端处理），与统计链「绑定与身份不一致即拒」同口径。
- **项目目录的清洗两端一致**：渲染端拼预期 `scopeKey` 用的目录与主进程 / core 同款清洗（去控制字符 + 首尾空白，不截断；长度交给 1024 字节帽），否则带首尾空白的目录会让回显键与预期键恒不相等。
- **模型页签的牌价层级文案**：行上的估价是全部供应商的费用合计，行上的 `tier` 只是首个供应商的层级。多个供应商且层级不一时显示中性聚合文案「多供应商合计 · 各自牌价层级见展开」，不单写某一层——§3.3 的「显示价为首个 provider 牌价」一句作废。
- **时刻为 0 显「—」**：后端对缺失的完成时刻归 0（缺失≠0），渲染端对非正的时间戳显「—」，不显示 1970。
- **弹框金额的汇率只有一个来源**：快照 `state.data.fx.rate`；不设测试专用的注入口（夹具注入生产没有的键只会造出假绿）。
- **在途查询被切离作废后，切回须重发**：改搜索 / 排序 / 时间范围 / 翻页 / 重试的查询在途时切到别的页签，该页签的数据标记为过期；切回时按当前控件状态重取首页（首页仍在页缓存里则命中即采纳）。不留「搜索框是新词、表是旧数据」的不一致，也不停在加载态。
- **重试即重来**：总览页签点「重试」时，在途或已算出的分布一并作废（同改筛选）。
- **自定义日期**：两个日期输入回填已选日期；只填一格、清空一格（含清空已填过的一格——清空即置空，不悄悄沿用旧日期）或开始日期不早于结束日期时，在筛选行给注记并暂按最近 7 天统计，不静默回退。
- **搜索去抖窗口内切页签**：搜索词输入后 300ms 去抖内（查询尚未发出）切到别的页签，去抖取消且该页签同样标为过期；切回按当前搜索词重取。

### 8.3 真机验收回写（2026-12-02；与 §8 冲突处以本小节为准）

- **注记条分隔符不独占一行**：多条注记在同一行内联排布、随宽度自然折行；分隔符「·」是行内元素，不得是块级元素（真机实证：块级分隔符让「·」独占一行、注记条高度翻倍）。
- **表格数值不拆行**：数值 / 金额 / 时间 / 百分比单元格不折行（`white-space:nowrap`）；只有文本列（请求与费用页签的模型、费用的供应商、模型页签展开行的供应商、会话、项目）与副行（`.zu-ud-cellsub`）允许折行。
- **表格不撑破内容区**：每个表格外面包一层横向滚动容器；表格最小宽度超过内容区时在表内横向滚动，内容区不出现横向滚动条。可选列（`zu-ud-opt`）仍按 §4 的容器查询断点隐藏，断点不变。
- **费用页签「估价」分项**：输入 / 缓存 / 输出三个分项各自整体不折行，分项之间可换行（不再用「 · 」拼成一串）；其下的牌价层级与牌价版本同样按分项排。
- **列宽预算**：表格单元格内边距 `5px 6px`（原 `5px 8px`）；费用页签的供应商标识在首个「:」后放一个可断点（`wbr`）——`account:…` 形态的长标识原先整段不可断，把该列最小宽度撑到一百多像素，默认弹框宽度（760px）下费用表横向溢出约 30px（无头 Chrome 实测）；短副行（请求页签的「缓存读 N」）整体不折行。
- **请求页签模型列的供应商标识截短**：该副行超过 14 个字符时截到 14 个字符加「…」，全文放在副行的 `title` 里（悬停可见）。真机实证：`account:bigmodel-individual-coding-plan` 这类标识有近四十个字符，默认弹框宽度下模型列只有约 100px（约 17 个拉丁字符），副行折成三行、整行高度翻倍。费用页签的供应商标识不截短（那里有列宽预算与可断点，最多折两行）。
- **入口图标与胶囊文字垂直居中**：标题行右侧范围胶囊（`.zu-stat-scope`）同时装文字与「详情」图标按钮时，胶囊是行内 flex 容器、`align-items:center`——图标中心对齐文字行盒中心。原先按钮是按文字基线对齐的行内 flex 盒，图标比中文字的视觉中心高约 2.5px（真机截图 + 无头实测）。规则只注入四卡（`statGroupCore`），工具卡样式串逐字节不变。
- **「今天」预设**：时间范围预设为 今天 / 最近 7 天 / 最近 30 天 / 最近 90 天 / 自定义。「今天」= `[今日当地零点, 明日零点)`，按本地日历推导（`setHours(0,0,0,0)` 与 `setDate(+1)`，不用 86400000 整除），与后端给昨日同期对比的判定窗一致——此时趋势页签按小时分桶并带「对比昨日」列。从「今日合计」卡进入时默认选「今天」（标题「今日」与选择器一致，不再出现标题写「今日」而范围是「最近 7 天」）；其它范围默认仍为最近 7 天。自定义日期不完整 / 次序颠倒时的回退窗仍是最近 7 天。
- **趋势页签「对比昨日」列**：只在后端提供昨日对比时渲染，细则见 history 规格 §1.4。
