# 统计详情中心（P3）——IPC 与查询契约

状态：P3 正式规格（A07 起草，总控裁决 DEC-12，2026-12-02；代际号见 06 分片台账）。传输架构按 DEC-10：冷文件 `inject-main.cjs` 薄分支 `usage-detail-` + Python `zusage.py` 新子命令 `usage-detail`（一次性子进程）。UI 侧规格见 [usage-detail-center.md](usage-detail-center.md)。结构先例：`quota-detail-local`（`inject-main.cjs:3659-3872`）与 `zusage.py tool-usage`（specs/quota-usage-details.md §5/§6）。

## 1. 三层信任门与逐层收窄

### 1.1 渲染端 → 主进程

```json
{"v":1, "action":"usage-detail-<view>", "requestId":"zusage-<MY_GEN>-<seq>",
 "scope":{"kind":"turn|session|today|project|all_projects",
          "sessionId":"", "directory":"", "projectId":"", "turnEndedMs":null},
 "filters":{"fromMs":null, "toMs":null, "q":"", "model":"", "sort":"time_desc"},
 "limit":50, "cursor":null}
```

- 请求经 `pluginRequest()`（`00-boot-state-i18n.js:1342-1356`）入 `__zusagePluginRequests` 队列；每调用自带超时兜底（12s，短于主进程 20s kill；结算 `clearTimeout` + `unref`）。
- 泵内联信任门零改动覆盖（`inject-main.cjs:4428-4434`：`isMainWindowState` + `file:` 前缀 + resourcesPath 不逃逸）；回执门 `deliverPluginRequest` 零改动（`:3242-3248`，requestId 字符串 ≤120）。
- scope 的 sessionId 由渲染桥 `readPaneScope`（`05-enhance-context-collect.js` 的一次性读取模式）在点击时派生；today/all_projects 不带 sid；project 带 directory（来自项目卡快照数据，逐字透传）+ 可选 projectId。

### 1.2 主进程（冷文件 handler，全部白名单）

`handleUsageDetailRequest` + `usageDetailLocal`（照 `handleQuotaDetailRequest`/`quotaDetailLocal`，`:3760-3872` 同构）：

| 校验 | 规则 | 先例 |
|---|---|---|
| 键白名单 | `USAGE_DETAIL_KEYS = ["view","scope","filters","limit","cursor"]`，未知键丢弃（收窄不拒绝，与 quota-local 一致）；`view` 由渲染端放入请求体，必须与 action 后缀精确相等，否则 `bad_request`；scope/filters 内部键在 handler 内逐键校验 | `QUOTA_DETAIL_LOCAL_KEYS :3665` |
| 载荷上限 | 序列化后 ≤4096 字节，超限回 `{ok:false,status:"bad_request"}` | `:3808-3809` |
| scope.kind | 枚举 5 值白名单 | — |
| sessionId | `^[A-Za-z0-9_-]{1,120}$`（open-ext-view 同款）；非 turn/session scope 时必须为空 | `:4525` 邻域 |
| q/model | 字符串 ≤120，剔除控制字符；非 `null`/`undefined` 且非字符串一律 `bad_request` | tool-usage §5.2 |
| fromMs/toMs | 安全正整数（`>0`；主进程 `Number.isSafeInteger`，Python `< 9×10^15`；`turnEndedMs` 与游标 `endMs` 同口径，越界一律 `bad_request`）、`fromMs < toMs`、跨度 ≤366 天；否则 Python 侧 clamp（见 §4.2） | — |
| sort | 枚举白名单（按 view，§5；`turns` 与 `overview`/`percentiles` 均为空） | — |
| limit | ∈ {20,50,100}，默认 50，非枚举回 bad_request | `_TOOL_LIMITS :7721` |
| cursor | 字符串 ≤256（`null`/`undefined`/空串归一为缺席，非字符串如 `false`/`0` 一律 `bad_request`），`{tv,key,f,endMs,turnId}` 结构经 Python 解析，主进程只查类型与长度 | `:3857-3862` 信封先例 |
| 远端 fail-closed | scope.sessionId 命中 `REMOTE_IDENTITY_RE`（`:407`）→ 直接回 `unavailable/remote_scope`，不 spawn | A09 §2.3 |
| scopeKey 回显 | 回执 `scopeKey` = 主进程规范化的 `local:<kind>:<sid或directory键>`；渲染端不匹配即丢弃回包 | 03 包「可信侧推导」 |

- 主进程**不推导 pane 归属**（与 `turn-text` 同级信任：窗级信任门 + 格式校验 + 远端拒）。**已知边界**：受信窗口内的渲染端可查询任意本地会话的统计元数据（与现行全部按需动作同级）；服务端推导 owner 需另行评审后升级。
- **并发/超时/回执上限**（照抄 quota-detail-local 语义，参数不同）：每窗并发上限 **2**（`USAGE_DETAIL_MAX=2`，Map 按 `wc.id` 分桶 `usageDetailInflight`）；超限 kill 最早一条并回 `busy`（`__zuUdSuperseded` 防 double-reply）；20s kill timer + `unref`；stdout 聚集上限 4MB → `too_large`；stderr 只排空不进回包；信封必须 `v===1 && ok boolean`，否则 `bad_output`。
- **不附账号 epoch**：本地统计不随账号走（`:3866-3867` 同款论证）；旧回包由渲染端 seq 拒（DEC-10「epoch 拒旧」的实现语义 = 会话令牌，开放问题 §9-1 已注明解释）。
- **窗口销毁**：随窗终止全部在途（`:4689-4694` 同款新增清理）。
- spawn：`pythonArgv()` + `["-B", ZUSAGE, "usage-detail", arg]`（`:3823` 同款；解释器启动 ~60-100ms，点击路径可接受，`zusage.py:5891` 注释）。

### 1.3 Python 侧（宿主门）

- 宿主非 zcode（WorkBuddy 构建副本）→ `unavailable/unsupported_host`（tool-usage §5.1 同款）。
- 远端身份/带 workspaceIdentity 的子查询语义不存在于本子命令——它只查本地库；渲染端/主进程已把远端挡在 spawn 之前（fail-closed 双保险）。
- 数据库缺失/打不开 → `unavailable/db_missing`；只读连接 `Path.as_uri()` + `?mode=ro` + `PRAGMA query_only=ON`（URI 经百分号编码：库路径含 `#` / `%` 时仍打开目标库，共用 `zusage._ro_db_uri`），ro 失败不回落普通连接（`_tool_usage_open` 同款；不落 immutable=1，防掩盖 WAL）。
- session/turn/project scope 的 sid/directory 在库中不存在 → `unavailable/scope_unknown`（fail-closed，不回退全量）。
- **库归属校验**：sessionId 必须命中 `session` 表；project scope 的 `norm_path_key(directory)` 锚点缺失（无可归属会话）→ `unavailable/scope_unknown`，**不做** `_project_usage` 的「锚点空不过滤」全量回退（详情中心语义更严）。

## 2. 范围键（与 P2 对齐）

| scope.kind | 身份参数 | 语义 |
|---|---|---|
| turn | sessionId | **该会话最新完成轮**。渲染端不猜页面轮号；Python 用与快照同源 SQL 重推导（`model_usage` completed + main_turn 过滤 + `completed_at desc limit 1` 取 `turn_id`，即 `zusage.py:3897-3902` 的选择逻辑）。响应 meta 带回 `turnId`（+ `userMessageId`，当 `turn_usage.user_message_id` 在场，`tests/test_context_queries.py:195`）。快照 `last_turn` 本身**不带任何 id**（`zusage.py:3935-3939` 空壳键即全部键），这是「不用页面 data-turn-id 猜」的直接依据；渲染端可带 `turnEndedMs`（快照 `last_turn.ended`）：Python 取「completed_at ≤ 提示值 + 1s 的最新完成轮」，没有命中才取最新；meta 回显 `turnId`。若库在点击时比快照新且无提示，取到更新一轮，UI 以 asOfMs 说明「取数为打开时刻的完成轮」 |
| session | sessionId | 全会话已完成请求聚合 |
| today | —（无） | 当地自然日 `[start,end)` |
| project | directory(+projectId) | 项目键 = `(project_id, norm_path_key(directory))`；主会话+直系一层（`_project_usage` 集合语义，`zusage.py:1811-1821`） |
| all_projects | —（无） | parent 链根归属（跨代全收 + 环守卫，`zusage.py:1986-1994` 同规则），pid 空/会话已删入单一未归属桶 |

## 3. 子命令与请求体（Python）

- 入口：`zusage.py` `main()` 子命令 elif 链，与 `tool-usage` 平级（`usage-detail '<json>'`，argv[2] 单 JSON 位置参数）；**不新增分发文件**（zusage.py 已在 `sync_plugin.py FILES` 与 WorkBuddy 副本链；新文件要动 6 处清单）。
- 请求体 ≤4KB → `bad_request`（`_TOOL_REQUEST_MAX_BYTES :7720` 同款）；stdout 恒一行契约 JSON；退出码 0 含 `ok:false`，仅参数缺失/不可解析才非 0（`:8610-8623` 契约）。
- 字符串字段长度上限 + 类型校验，非法即 bad_request；列名/排序/枚举全白名单（`_TOOL_COLS :7747-7755` 模式）；**参数化 SQL**，绑定参数拼接，IN 列表分块 200（`_TOOL_IN_CHUNK :7724`）。
- 不扩 serve、不进常驻协议、不碰 `_cached_agg/_cached_project/_speed_history_cached/_cached_session` 水位缓存体系；一次性进程天然满足「关闭态零查询」。

## 4. 时间与排序

### 4.1 半开区间

- **新查询一律 `[start,end)` 按完成时刻（completed_at）归属**；`end` 缺省取取数时刻（asOfMs），`start` 缺省按视图默认（最近 7 天；today=当地自然日零点）。
- turn/session scope 忽略 fromMs/toMs（scope 本身界定全集；带了也不 clamp、直接忽略 + 无 warning——范围控件对这两类 scope 隐藏）。
- 旧 `BETWEEN` 闭区间（`range_usage`/`_today_usage`，`zusage.py:2417/2444`）**不动**；两口径并存并在 UI 注记（center 规格 §0）。
- 日界/自定义范围按本地时区把当地日期转 epoch 毫秒；DST/跨午夜由 Python 本地时间函数处理（新查询不依赖 daily_usage 循环）。

### 4.2 范围上限

- 跨度上限 366 天：请求范围超限 → clamp 到 366 天 + `warnings:["range_clamped"]`；不报错。
- start 不得晚于 end−1ms；fromMs/toMs 非法（负数/非整数/倒置）→ bad_request。

### 4.3 排序白名单与 keyset 游标

| view | sort 枚举（默认在首） | 稳定次键 |
|---|---|---|
| requests | `time_desc`、`token_desc` | `(completed_at desc, id desc)` / `(total desc, id desc)`，id=model_usage 主键 |
| models | `token_desc`、`requests_desc` | `(total desc, model_id asc)` |
| sessions | `token_desc`、`requests_desc`、`last_desc` | `(total desc, session_id asc)` / `(last_at desc, session_id asc)` |
| projects | `token_desc`、`requests_desc` | `(total desc, project_key asc)` |
| cost | `token_desc` | `(total desc, model_id asc, provider_id asc)` |

- 游标 `{tv, key, f, endMs, turnId}`：`tv`=排序值（时间为 completed_at、其余为聚合值），`key`=稳定次键，`f`=规范化 `hash(view + scope + filters(含 endMs) + sort + limit + 生效 turnId)` 短哈希（首页为推导值、续页为游标 `turnId`；不含 pricing / fx 版本——费用只是展示列，行身份不依赖价）；`endMs`=分页视图首页取数时刻（续页复用，窗口钉住后行集不可变、聚合值随之稳定；单发的 overview 用当次 asOfMs）；`turnId`=turn scope 首页推导出的轮（续页钉住不再重推导）。续页校验：`f` 不匹配（含篡改 `turnId`）→ `unavailable/cursor_stale`（防御层）；渲染端在筛选变化时主动重置游标（主路径，tool-usage 现状语义保留）。
- 只有满页才给 `nextCursor`；续页条件形如 `(tv < ? OR (tv = ? AND key < ?))`（字符串次键用 `<`，按白名单方向）。

### 4.4 totalCount

- 默认 `null`（开发包：「未知为 null，不额外无界 count」）。唯一例外：requests 视图在 **session/today/turn** 受限 scope 的首页（cursor=null）做同筛选 `COUNT(*)`——范围受 scope 上界约束且行数小；COUNT 结果 >10000 时放弃并回 null。其余视图（models/sessions/projects/cost、all_projects 的 requests）恒 null，UI 显「上一页/下一页 + 已加载 N 条」。

## 5. 查询形状（每视图 SQL 预算）

每页固定 SQL 条数上限，无 N+1（计价走进程内价表 `token_pricing`，非逐行 SQL）：

| view | SQL 形状（参数化、半开、completed 过滤） | 条数 |
|---|---|---|
| overview | 复用聚合函数族（session_usage / range 半开变体 / `usage_stats.aggregate_requests` 覆盖率 / 均值）；turn scope 另取 turn_usage 行 + meta | ≤6 |
| requests | `SELECT …, id FROM model_usage WHERE status='completed' AND completed_at>=? AND completed_at<? [AND session_id=?] [AND (model_id LIKE ? ESCAPE '\' OR provider_id LIKE ? ESCAPE '\')] ORDER BY <sort 键> LIMIT ?+1`；单行指标（ttftMs/genMs/rateTps/无效原因）复用 `usage_stats.request_stats` 口径 | 1 |
| models | `GROUP BY model_id, provider_id`（范围聚合）→ Python 卷积成模型行 + provider 子行 | 1 |
| sessions | `SELECT m.session_id, s.title, s.parent_id, s.project_id, sum(m.computed_total_tokens) total, count(*) requests, max(m.completed_at) last_at FROM model_usage m LEFT JOIN session s ON s.id=m.session_id WHERE m.status='completed' AND m.completed_at>=? AND m.completed_at<? GROUP BY m.session_id ORDER BY <sort> LIMIT ?+1`；LEFT JOIN 含已删会话（title null → 「(无标题)」）；子代理行带标记（sess_subagent_ 前缀/parent_id）；行计价只对当页 ≤limit 行做 | 1 |
| projects | ①范围 GROUP BY session_id ②`SELECT id, parent_id, project_id, directory, title FROM session`（一次载入映射，Python 归并到根项目键，环/深度守卫 16）→ 排序切片 | 2 |
| cost | `GROUP BY model_id, provider_id`（六列 token 拆分求和）→ 组数上限 200（超限截断 + `groups_truncated`）→ 当页行计价 | 1 |

- **搜索域白名单**：q 只匹配 `model_id`/`provider_id` 归一名（LIKE + `ESCAPE '\'`，`%`/`_` 转义）；**不搜** message/part 正文（表都不进 FROM）。
- 排序键**不含费用**：按费用排序需对全范围分组先计价，成本无界且「首 provider 价不解释多 provider 成本」（开发包 03 数据口径）；费用只作为展示列对当页行计算。
- 轮次验证口径：轮身份 = `(session_id, turn_id)`；turn_usage 无行的进行中轮按回退语义标注 `warnings:["turn_fallback"]`（同 `zusage.py:3964-3977` 回退，retries/tool 计数不冒充真 0）。

## 6. 响应信封

```json
{"v":1, "ok":true, "status":"ready|partial|empty|unavailable|error", "reason":null,
 "requestId":"", "view":"requests", "scopeKey":"local:session:sess_x",
 "meta":{"turnId":null, "userMessageId":null, "projectKey":null},
 "asOfMs":0, "dataTimeRange":{"fromMs":0,"toMs":0},
 "coverage":{"firstMs":0,"lastMs":0},
 "items":[], "nextCursor":null, "totalCount":null,
 "warnings":[]}
```

- `scopeKey`：主进程规范化回显（§1.2）；`meta.turnId/userMessageId/projectKey`：Python 产出（本轮/项目页签身份回显，展示用）。
- `asOfMs`：Python 取数完成时刻（ms）；不声称跨页事务快照。
- `dataTimeRange`：本响应数据实际覆盖窗（rows min/max completed_at），与请求 filters 区分。
- `items` 每视图独立 schema：requests 行=completedAt/modelId/providerId/querySource/input/output/reasoning/cacheRead/cacheWrite/total/durationMs/ttftMs/genMs/rateTps/rateUnavailableReason/costEstUsd/tier/sessionId/turnId；排行行=名称键/total/requests/turns/sessions/lastAt/costEstUsd/tier/标记（子代理/未归属）；cost 行=六列拆分+分项费用+priceVersion+fx 标。**只含统计元数据**：无 prompt/正文/凭据/路径原文/环境变量。
- `warnings` 枚举与 status 映射：**数据完整性类** `{groups_truncated, unlinked_sessions, partial_sessions, turn_fallback}` → `status:"partial"`；**展示质量类** `{range_clamped, cost_fuzzy, index_unknown_fullscan}` → `status:"ready"` + 页内注记条。`index_unknown_fullscan` 每弹框打开周期至多产生一次。空态（`status:"empty"`）省略 `dataTimeRange` / `coverage` / `nextCursor`，`totalCount=null`。
- 字段缺失与真实 0 严格区分：可选字段省略键而不是写 0；消费端按缺键显 `—`。

## 7. 错误枚举

| status | reason 枚举 | 产生侧 |
|---|---|---|
| unavailable | `unsupported_host / remote_scope / db_missing / cursor_stale / bad_request / scope_unknown / scope_mismatch` | 主进程（remote_scope / bad_request）+ Python（其余；bad_request 两侧都可能产）；`restart_required` 由渲染端合成（旧主进程无分支，请求不发） |
| error | `timeout / too_large / spawn_failed / bad_output / busy / internal` | 主进程（quota-detail-local 同枚举） |
| ok:false（无 status） | 主进程键校验失败即回 `{ok:false,error}` | 主进程 |

- `restart_required`：旧主进程无分支 → 渲染端无回执，靠 12s 超时兜底显示同语义文案（能力帧标记缺失时点击即显，不发请求）。
- 错误回执不带上游 `detail`/SQL/路径（03 包；stderr 只排空）。

## 8. 性能与隐私约束

- **EXPLAIN QUERY PLAN 验证点**（合成库 + 10 万行大夹具各跑一次，计划文本进测试日志）：requests 页（completed_at 范围 + session_id 等值 + ORDER BY）、sessions/projects 聚合页。**索引未知兜底**：真实库是否对 model_usage(completed_at/session_id) 建二级索引未取证（禁读真实库，A05 §7）；夹具 schema 只有主键。因此：①不设「必须有索引」硬门禁；②每查询强制 completed_at 上界 + LIMIT+1 探测 + 20s kill；③大夹具实测页延迟记基线（目标 p95 < 2s @10 万行）；④计划确认为全表扫时 warnings 带 `index_unknown_fullscan`（仅一次/会话）。宿主侧索引取证列为待查（§9-5）。
- 无 N+1：§5 每视图 SQL 条数上限为硬约束（测试断言 cursor 包装计数）；计价对 ≤limit 行在进程内完成。
- 关闭态零查询（G5）；打开态不阻塞快照泵/额度链/心跳（一次性子进程独立、kill timer unref）。
- 缓存：渲染端页缓存键 `(scopeKey|view|filters 规范串|sort|cursor)`，LRU ≤12 页，关闭全清；不接 `model_usage` 全库水位（任何新请求失效全部水位缓存，进水位体系会把命中帧打回冷帧）。
- 隐私：只读连接、不写 schema/索引、不读 message/part、搜索词不落日志/diag、stdout 单行无诊断文本（stderr 承载诊断）。

## 9. 裁决与待查（DEC-12）

- 已裁决：「拒旧」= 渲染端会话令牌 seq + 实例代际，主进程随窗终止在途，不附账号 epoch；主进程首版不做 pane 归属的服务端推导（见 §1.2 已知边界）；totalCount 例外保留（§4.4）；不给快照加 `last_turn.turn_id`，改用 `turnEndedMs` 提示（§2）。
- 棘轮：不新增基线 exceptions；弹框遮罩与底色复用额度明细弹框的既有原语类，或写成 Token 包装回退位。
- 待查（禁读真实库导致）：真实库 model_usage 索引与行数分布；`session.project_id` 列填充率；`turn_usage.user_message_id` 填充率。以大夹具代替并带 `index_unknown_fullscan` 提示。

## 10. 修订 v2（对抗预审后，2026-12-02；与上文冲突处以本节为准）

- **视图标识**：action 后缀必须精确命中 `{overview, requests, models, sessions, projects, cost, turns}`，未命中按未知动作忽略（不 spawn、不回执）。新增 `turns` 视图（`usage-detail-turns`，scope 仅 session）：`SELECT turn_id, max(completed_at) AS last_at, sum(<各 token 列>), count(*) FROM turn_usage WHERE session_id=? AND status='completed' GROUP BY turn_id ORDER BY last_at DESC, turn_id DESC LIMIT ?+1`；行 = 轮序（`user_message_id` 在场时派生）/ 完成时刻 / 聚合 token / 请求数；空态 `empty`；不进 message / part 表。
- **Python 请求体 schema**：`{"view": string 枚举（必选）, "scope": {kind, sessionId, directory, projectId, turnEndedMs}, "filters": {fromMs, toMs, q, model, sort}, "limit": 20|50|100, "cursor": string|null}`；主进程与 Python 两端对非 `null`/`undefined`（Python 非 `None`）字段均先做严格类型判别，类型错一律 `bad_request`（不得静默清成空串或放过 `false`/`0`/`[]` 等假值；`null`/缺键仍等于缺省）。
- **scope 校验补充**：`turnEndedMs` 为 null 或安全正整数（主进程 `Number.isSafeInteger`，Python `< 9×10^15`；`fromMs`/`toMs`/游标 `endMs` 同上界，越界回 `bad_request`），仅 `kind=turn` 允许非空，其余 scope 非空 → `bad_request`；`directory` ≤1024 字节、`projectId` ≤120 字符；`_norm_path_key(directory)` 后为空 → `bad_request`。`turns` 视图无排序参数，三端排序白名单均为空。
- **per-scope 必选谓词**（requests 视图）：turn → `turn_id=?`（不限 query_source，行带来源标记）；session → `session_id=?`；project → 会话集 IN（200 分块）；today → 当日窗；all_projects → 仅范围窗。
- **活库分页**：「无重复无遗漏」限定在钉窗内（`endMs` / `turnId` 钉住）；验收含「翻页间隙插入新完成行」用例。
- **LIKE 转义序**：先 `\`→`\\`，再 `%`→`\%`、`_`→`\_`。
- **COUNT 例外**改为 `SELECT COUNT(*) FROM (SELECT 1 FROM … <同筛选> LIMIT 10001)`，扫描有界。
- **信任边界如实化**：远端 fail-closed 对 turn / session 是双层（主进程拒绝正则 + Python 归属校验）；today / all_projects / project（sessionId 为空）只靠渲染端 UI 态单层拦截，属「已知边界」的组成部分。已知边界句：受信窗口内的渲染端可查询任意本地会话或项目锚（directory / projectId）的统计元数据。
- **没有取消通道**：拒旧 = 渲染端 seq + 每窗 ≤2 条并发挤杀 + 20s kill 兜底；文案不写「已取消请求」。
- 函数实名 `_norm_path_key`；全文行号以动工树 grep 复核为准。
- **游标指纹基于解析后的窗口**：先做 clamp（366 天）与缺省填充（分页视图 end = 首页 asOfMs 写入游标 `endMs`），再用解析后的 `fromMs` / `toMs` 计算 `f`；否则默认窗口每次翻页都会 `cursor_stale`。
- **cost 视图 SQL 预算 1→2**：分组页之外加一条同范围整体 SUM，作为「展示合计 vs 范围合计」的锚点；200 组截断导致两者不等须可由 warnings 解释；不用窗口函数（Python 3.8 捆绑的 SQLite 版本不保证 ≥ 3.25）。
- **turn_usage 无索引**：turn scope 的轮推导与 `turns` 视图必须带 `session_id=?` 与 `completed_at` 上界（提示值或首页 asOfMs），禁止全表扫。
- **整数校验排除 bool**：`fromMs` / `toMs` / `turnEndedMs` / `limit` 用 `type(x) is int`（`isinstance(True, int)` 在 Python 里为真）。
- **会话标题属于允许返回的统计元数据**（sessions / turns 视图显示会话名）；目录路径原文、prompt、正文、凭据禁止。
- **性能门禁口径**：p95 < 2s @ 10 万行作为记录基线（工具 `$STATE/tools/ud_perf.py` 同款造库法），不作硬门禁；兜底 = `index_unknown_fullscan` 提示 + 20s kill。

## 11. 实现回写（独立 Review 后，2026-12-02；与 §5 处方冲突处以本节为准）

- **每页 SQL 条数（实现值）**：requests = 主查询 + covers 探测 + 受限 scope 首页的有界 COUNT（固定条数）；sessions = 2；projects = 3；models / cost = 2（分组页 + 同范围 SUM 锚点）；overview ≤ 6（P4 起每轮平均费 +1）；turns = 1。全部为固定条数、无 N+1，测试按此断言。
- **`q` / `model` 的支持面**：只对 requests 与 models 视图生效；对 sessions / projects / cost / turns 静默忽略（不报错、不产生 warning）。
- **游标 `tv` 的校验**：必须是有限数且绝对值 < 9e15（`math.isfinite`）；`inf` / 超范围 / NaN 一律按 `cursor_stale` 处理，不得退化为从窗头重放。
- **today 与显式 `fromMs`**：给了 fromMs 即替代「当地零点」作为窗口起点（仍是半开区间）。
- **turn scope 的取轮时刻**：最新完成轮按 `completed_at <= 取数时刻` 推导，而范围窗按 `completed_at < endMs`，两者相差 1ms 属已知边界。
- **`unlinked_sessions`**：表示范围内存在无法归属到项目键的会话；当前数据模型下无法区分「已删会话」与「三字段全空的活会话」，两者都进未归属桶。
- **`index_unknown_fullscan` 的探测面**：覆盖 requests / sessions / projects 三类页；turns / models / cost / overview 未探测时不带该 warning（不等于已确认走索引）。宿主当前建库对 `model_usage(completed_at)` 无二级索引，详情查询在真实库上按全表扫兜底（上限 + 钉窗 + 20s kill）。
- **cost 响应 `meta.rangeTotal`**：是 **Token 与请求数**的同范围合计锚点（不是金额），供截断对账用；费用只对当页行计价。
- **空模型名行**：cost 视图按 default 层给出非 0 估算并带 tier（四卡快照链对该类行显示 ¥0.00 假 0，上游既有缺口，见 D 审计）；两个表面口径不同属已知差异。
- **`priceVersion`**：当前恒为 `"current"`（价表版本访问器在 token_pricing，属 P4 范围）。
- **`bad_request` 回执**回显请求里的 requestId（有则回显）。

### 11.1 第 2 轮修复回写（review-fix-merge 第 2 轮，2026-12-02；与上文冲突处以本小节为准）

- **models 视图 SQL 预算 1 → 2**：`(model, provider)` 范围分组之外，加一条同范围 main_turn 行扫描（与总览 `rateTps` 同一单行口径 `_ud_row_rate`）算各模型的加权均速。行键追加 `avgTps`（Σ有效输出 ÷ Σ生成窗口；无有效样本省略键，渲染端显 `—`）；`meta.rangeTotal = {total, requests}`（同范围合计，占比分母，与 cost 视图的锚点同形）。§5 表 models 行的「1」按本条为准；§11「每页 SQL 条数」里 models = 2（分组 + main_turn 行扫描）。
- **overview 行的 `reasoning` 三态**：有上报值时为数值；范围内全是 `hides_reasoning` 模型（Claude 系）时为显式 `null`（渲染端显「该模型不上报思考」）；其余情况（上报了但为 0、混合范围）省略键。
- **sessions 行的子代理标记键**是 `isSubagent`（布尔）。projects × `scope.kind="project"` 复用 sessions 行形状（§5.5 既有）；渲染端按会话列渲染，导出亦按会话列。
- **`index_unknown_fullscan` 的探测面**（§11「覆盖 requests / sessions / projects 三类页」一句作废）：实现为 requests / sessions（含 projects × project scope）/ projects / trend / percentiles 都调 `_ud_probe_fullscan`；models / cost / overview / turns 不探测。
- **类型校验**：主进程与 Python 两端对非 `null`/缺省的字段先做严格类型判别，错类型一律 `bad_request`（含 `filters: []`、`q: false`、`model: 0`、`cursor: false`）；主进程对文本字段的清理函数不再把非字符串静默清成空串。毫秒值上界两端同为安全整数（Python `< 9·10^15`、主进程 `Number.isSafeInteger`）。
- **游标指纹**含生效 `turnId`（首页推导值 / 续页游标值）；续页用游标里的 `turnId` 重算指纹比对，篡改即 `cursor_stale`。
