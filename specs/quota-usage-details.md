# 套餐额度消耗明细（工具调用 / ZCode MCP）

规格版本 v1（2026-11-30）。来源：实施包 `specs/zcode-quota-goal`（不入库）。证据与能力矩阵见 [quota-usage-details-evidence.md](quota-usage-details-evidence.md)。

## 1. 目标与范围

在 ZCode 原生「上下文容量 → 剩余额度」浮层里加「工具调用明细」「MCP 明细」两个入口，打开共用弹框：

- **工具调用消耗明细**：额度概览 / 调用记录 / 会话分析 / 数据对照。
- **ZCode MCP 消耗明细**：额度概览 / 调用记录 / 会话分析 / 额度历史。
- **会话跳转**：调用记录详情抽屉的「在 ZCode 中打开」通过主进程 `quota-detail-locate` → `ext-open-request.json` → 扩展进程 `ctx.sessions.openSession` 打开所属会话（仅会话级，不定位到单条轮次）。

不在本轮：预警预测、跨设备同步、自动扣费归因、生成资源预览。

## 2. 三个账本互相独立

| 账本 | 范围 | 来源 | 单位 | 可追溯到会话 |
|---|---|---|---|---|
| 工具额度（BigModel / Z.ai） | 选中账号的套餐 | `quota/limit` 的 `TIME_LIMIT unit=5 number=1`；历史走 `credit-usage/usage-detail?usageType=MCP` | 次数 | 否（服务端只有「时间 × 工具类别」） |
| ZCode 官方 MCP 额度 | 选中账号的套餐 | `zcode.z.ai /api/v1/mcp/usage` 的 `total_usage` | 次数 | 否（服务端只给当天总数） |
| 本机调用记录 | 当前设备 | 宿主 SQLite `tool_usage` + `session` + `turn_usage` | 次数 | 是 |

不变量：

- 三个账本的数字不相加。本机记录不标「已扣额度」；`billing` 恒为 `unverified`。
- BigModel 接口里的 `MCP` / `mcpUsage` / `search-prime` 是其服务端工具统计，不是 ZCode 官方插件 MCP。
- 缺失、失败、无权限一律 `null` + 状态，不是 0。0 只在数据源明确给出 0 时显示。

## 3. 当前额度

### 3.1 工具调用

- 只认 `type=TIME_LIMIT && unit===5 && number===1` 的条目；其它 `TIME_LIMIT` 不顶替。
- `used = currentValue`、`limit = usage`、`remaining` 取服务端值；三者任一非有限数即 `null`，不从取整百分比反推总量。
- `percentage` 是已用占比；展示剩余 = 100 − 已用。0 与 100 合法。超额时数字保留真实值，进度条钳到 [0,100] 并标 `over`。
- `resetAtMs`：`nextResetTime < 1e12` 按秒换毫秒。
- 来源与额度 chip 同一次 `quota/limit` 响应（归一化保留 `toolLimits` 原始条目），随快照推送，不另发请求。

### 3.2 ZCode MCP

- `code === 0 && data.total_usage.{used,limit,remaining}` 均为有限数才算成功；`limit <= 0` 为 `no_quota`（不渲染 0% 空条）。
- `server_time`、`next_refresh_at` 是 Unix 秒。
- 请求头与宿主 `buildOfficialMcpAuthHeaders` 同构：`Authorization: Bearer <zcodejwttoken>`、`X-Bigmodel-Authorization: Bearer <oauth:{fam}:access_token>`、`Bigmodel-Target-Type: PERSONAL`（团队另带 Organization / Project）。两把令牌都经既有 `hostCredDecrypt` / `decryptValue` 取得，不新增解密链。
- 触发：详情弹框打开或点刷新（TTL 缺省 5 分钟，单飞）；额度 chip「立即刷新」（`refresh()`）顺带一次；开启「记录额度快照」后随套餐源既有 TTL 结算采集。不新建常驻轮询，`quota_enabled=false` 时不发。
- 429 按 `retry-after`，401/403 冻结到凭据指纹变化；显式刷新只越过 TTL，不越过退避与冻结。

## 4. 历史（工具调用，服务端）

- 端点：`{bigmodel.cn|api.z.ai}/api/monitor/credit-usage/usage-detail`，参数 `type=1&startTime=YYYY-MM-DD 00:00:00&endTime=YYYY-MM-DD 23:59:59&usageType=MCP`。个人套餐用套餐源同一凭据；团队按宿主同款 `type=3` + 团队头，标 `unverified`。
- 日期键按本机时区生成（与宿主 `formatDateInTimeZone` 同义），轴取响应 `mcpUsage.xTime`。
- 范围：`today`（小时）、`7d`、`30d`（日），上限 30 天；另有 `custom`（自定义，首尾两天都算）：请求带 `fromMs`（首日零点）与 `toMs`（末日次日零点，排他）。主进程不信任渲染端给的边界，按本机自然日重新对齐；超过 30 天时保留最近 30 天并回 `clamped:true`；恰好 1 天按小时、其余按日。`fromMs`、`toMs` 缺失、非有限数或 `fromMs >= toMs` 回 `bad_range`，不发请求。
- 分类：`mcpDataList[].toolCode` 原样保留（已见 `search-prime`、`web-reader`），`usageCount[]` 为次数；`creditsUsage[]` 是独立单位，不混用。
- 缺序列、`null` 项、长度不齐一律 `null`（缺失），不补 0；响应明确给 0 才是 0。
- 只读缓存缺省 10 分钟，按 `scope + range`（自定义再带起止日）分桶，单飞；旧 `tool-usage` 端点不调用、不叠加。
- 缓存时长设置（§8 `quota_detail_cache_min`）按比例缩放两处 TTL：10 = 现状（MCP 日额度 5 分钟、历史 10 分钟），5 = 减半，30 = 三倍。它只决定「多久之内复用已取到的数据」，不改变退避阶梯、`retry-after` 与凭据冻结；显式刷新照样只越过 TTL。

## 5. 本机调用记录（Python `zusage.py tool-usage <json>`）

### 5.1 调用方式

- 单个 JSON 位置参数；stdout 只输出一行 JSON；退出码 0 表示已输出契约（含 `ok:false`），参数无法解析才非 0。
- 只读连接：`Path.as_uri() + "?mode=ro"`（URI 经百分号编码，共用 `zusage._ro_db_uri`——库路径含 `#` / `%` 时不会错开到另一个库）+ `PRAGMA query_only=ON`，库文件不存在不新建；锁、缺表、缺列、迁移都归 `unavailable` + `reason`。不用 `immutable=1`，不建索引，不写库。
- 宿主 `zcode` 以外（WorkBuddy）或请求身份是远端 / 带工作区身份时不出数。

### 5.2 请求

```json
{"v":1,"kind":"tool|mcp","view":"capabilities|records|summary|ranking|trend",
 "fromMs":0,"toMs":0,"q":"","category":"","status":"","agent":"","session":"","project":"","official":"",
 "limit":20,"cursor":null,"dim":"session","merge":"self","offset":0,"rankLimit":20}
```

- 所有字段可选；`kind`、`view` 是枚举；`limit`/`rankLimit` ∈ {20,50,100}；字符串字段有长度上限并做类型校验，非法即 `bad_request`。
- `records` 稳定排序 `started_at DESC, id DESC`，游标 `{t,id}`；筛选变化由渲染端重置游标。
- 趋势范围超过 62 天时截到最近 30 天并标 `clamped`。
- `q` 按文字匹配工具名、会话标题、会话目录、会话 ID。搜索词恰好等于某个分类的 id 或显示名（首尾空白不计、不分大小写）且没有选 `category` 时，改按该分类筛选（`q` 清空）——记录表工具列显示的就是分类名，用户会拿它来搜；已选分类时保持文字匹配。

### 5.3 响应

```json
{"v":1,"ok":true,"status":"ready|empty|partial|unavailable","reason":null,
 "kind":"tool","view":"records","range":{"fromMs":0,"toMs":0},
 "categories":[{"id":"search-prime","zh":"联网搜索","en":"Web search","cls":"official|candidate|other"}],
 "coverage":{"firstMs":0,"lastMs":0},
 "data":{}}
```

- `records.data = {rows, total, nextCursor}`；行字段：`id, sessionId, parentSessionId, rootSessionId, sessionTitle, sessionDeleted, sessionKind, draft, projectKey, projectTitle, turnId, turnNumber, categoryId, rawToolName, official, transport, timestampMs, durationMs, status, agentKind, billing, canLocate, locateReason, locateSessionId`。
- `summary.data = {calls, running, byStatus, byCategory, sessions, unlinkedCalls, unlinkedSessions, candidateCalls, otherCalls}`。
- `ranking.data = {dim, merge, calls, rows:[{key,label,calls,sessions,lastAtMs,kind}], unlinked:{calls,sessions}, nextOffset}`。
- `trend.data = {bucket:"hour|day", tzName, clamped, points:[{startMs,endMs,total,byCategory,state}]}`，`clamped` 为布尔（范围被截到最近 30 天时为 true）；`state ∈ observed|explicit-zero|missing|partial`；按本机时区的自然日 / 自然小时分桶（夏令时日 23/25 小时正确折叠）；早于 `coverage.firstMs` 的桶是 `missing`，含当前时刻的桶是 `partial`。
- `capabilities.data = {kinds, views, categoryVersion, db:{present, hasToolUsage, hasSession}, firstMs, lastMs}`。

### 5.4 分类注册表（精确名单，版本号 `categoryVersion`）

`kind=tool`：

| id | 中文 / English | 精确工具名 | cls |
|---|---|---|---|
| `search-prime` | 联网搜索 / Web search | `WebSearch` | official |
| `web-reader` | 网页读取 / Web reader | `webReader` | official |
| `zread` | 开源仓库 / Repo reader | `zread`、`Zread`、`web_zread`、`mcp__zread__` 前缀 | candidate |
| `candidate` | 待确认候选 / Unverified | `analyze_image`、`web_search`、`web_fetch`、`search_prime`、`search-prime` | candidate |

其余工具名（Bash / Read / Edit …）不进该账本。

`kind=mcp`（只认 `mcp__` 前缀，命名空间整段相等）：

| id | 中文 / English | 命名空间 | transport | cls |
|---|---|---|---|---|
| `image-generation` | AI 生图 / AI image | `plugin_image-generation_image_generation` | stdio | official |
| `video-generation` | AI 生视频 / AI video | `plugin_video-generation_video_generation` | stdio | official |
| `happyhorse-video` | HappyHorse 视频 / HappyHorse video | `plugin_happyhorse-video_happyhorse_video` | stdio | official |
| `image-search` | 官方搜图 / Image search | `plugin_image-search_image_search`、`plugin_document-skills_image_search` | http | official |
| `zcode-site` | 站点部署 / Site deploy | `plugin_zcode-site_sites` | stdio | official |
| `candidate` | 待确认候选 / Unverified | 服务段是上述服务名但命名空间不在名单 | unknown | candidate |
| `other` | 其他 MCP / Other MCP | 其余 `mcp__*` | unknown | other |

名单来自本机官方插件 manifest 里 `auth.type=zcode_official` 的 MCP 服务。第三方或自建插件即使同名，不在名单就不计入官方总数。`stdio` / `http` 只是传输方式，不用来推断扣减。

### 5.5 会话与轮次

- `session_id → session.id`；父子只认 `session.parent_id`（宿主写入），根会话沿父链取，带环与深度守卫；`merge=parent` 时子会话调用并入根会话，原始调用只分配一次，总量守恒。
- `agentKind`：`parent_id` 为空 → `main`；否则按 `task_type`：`subagent_child` → `subagent`，`workflow_child` → `workflow`，其余（`fork`、`selection_side_chat`）→ `subagent`。
- 草稿 = `directory` 位于 `<home>/.zcode/workspace/draft-` 下且无父会话。
- `turnNumber` = 该 `turn_id` 在 `turn_usage` 里按 `started_at` 的序号；找不到为 `null`。
- 会话行缺失 → `unlinked`（单独计数，不消失）。此时 `sessionDeleted = true`、`canLocate = false`、`locateReason = "session_deleted"`、`locateSessionId = null`。
- 会话存在时：`locateSessionId` 优先取非主会话的 `rootSessionId`（否则取 `sessionId`），校验符合 `^sess_[A-Za-z0-9_-]{1,120}$` 后 `canLocate = true`、`locateReason = null`；格式不符则 `canLocate = false`、`locateReason = "invalid_session_id"`。
- `quota-detail-locate` 动作：主进程校验 `sessionId` 格式后写 `ext-open-request.json`（`viewId: "session"`），扩展进程调用 `ctx.sessions.openSession({ sessionId })` 并写回 `ext-open-ack.json`；扩展激活且运行目录已有 `inject-main.cjs` 时才写 `ext-status.json`（遵守 Zero-Patch 模式不在纯原生模式写多余文件），主进程据此在 `caps.locate` 报告是否可用。
- `quota-detail-grant` 动作：由用户在设置页（⚙ → 套餐额度详情）或明细抽屉显式点击「授权会话跳转」触发；主进程写 `ext-open-request.json`（`viewId: "grant"`），扩展进程调用宿主 `ctx.grants.request()` 弹出官方授权对话框并更新 `ext-status.json` 的 `sessionsGranted`，前端在弹窗期间临时隐藏自身浮层避免遮挡宿主确认框。
- `status=running` 不进完成 / 失败合计，单独列「进行中」；`error`、`cancelled` 计为调用尝试。同一 `(session_id, tool_call_id)` 只有一行（宿主 upsert），不叠加 `retry_count`。

## 6. 渲染端 ↔ 主进程协议

动作前缀 `quota-detail-`，主桥（`inject-main.cjs`）只做白名单前缀转发与信封校验，逻辑在可热换的 `quota-client.cjs`：

| 动作 | 请求 | 响应 |
|---|---|---|
| `quota-detail-caps` | `{}` | `{ok, v:1, caps, prefs, epoch}` |
| `quota-detail-summary` | `{kind}` | `{ok, epoch, kind, status, summary}` |
| `quota-detail-mcp-usage` | `{force?}` | `{ok, epoch, mcpUsage}` |
| `quota-detail-history` | `{range, force?}`；`range:"custom"` 时带 `{fromMs, toMs}` | `{ok, epoch, status, coverage, granularity, xTime, xStartMs, series, fetchedAtMs, stale}`；`xStartMs[i]` 是 `xTime[i]` 桶起点的毫秒时间戳（柱子悬停标题用），解析不出为 `null`；自定义范围另回 `clamped` |
| `quota-detail-local` | §5.2 字段 + `kind` | Python 信封 + `epoch` |
| `quota-detail-snapshots` | `{op:"list"｜"clear"｜"export", fromMs?, toMs?}` | `{ok, epoch, days?, text?, retentionDays, recording, persistent, scopeKnown}`；`days[]` 行见 §7 |
| `quota-detail-prefs` | `{tool?,mcp?,local?,compare?,snapshot?,retentionDays?,cacheMinutes?}`；`cacheMinutes ∈ {5,10,30}` | `{ok, prefs}` |

- 回包带请求发起时的 `epoch`（账号 / 凭据指纹变化即递增）与 `requestId`；关闭弹框、切换 Tab 或筛选、账号切换后到达的旧回包一律丢弃。
- `quota-detail-local` 由冷文件 `inject-main.cjs` 起一次性只读 Python（20 秒超时、输出 4MB 上限、参数 4KB 上限）。同一窗口允许多条并发在途（上限 6）：概览页同时发汇总与趋势、会话分析页同时发汇总与排行。到上限时终止最早的一条并回 `{ok:false,status:"unavailable",reason:"busy"}`（界面写「查询太多，请稍后重试」）；窗口销毁时本窗全部在途查询随窗终止、不回包。
- 渲染端开机从 `window.__zusagePluginState` 缓存恢复 `quotaDetail` 能力标记：浮层热重载后主进程不会立刻再推插件状态，而逐字节相同的推送会被短路，不恢复的话入口与 ⚙ 分区会消失到下一次推送（额度刷新、改设置）。
- 主进程不接收 URL、SQL、路径、页头或任意 scope；`kind/view/range/limit` 是枚举。
- `quota_enabled=false` → 服务端类动作全部 `disabled`；`quota_detail_local=false` → 不查库、不导出。
- 旧主进程对未知动作回 `unknown action`，渲染端据此显示「需完全重启 ZCode 后可用」，入口按钮不挂。
- `quota-client.view()` 新增 `toolDetail` 与 `mcpUsage` 两个字段（旧渲染端忽略）。

## 7. MCP 额度快照（本地观测）

- 开关 `quota_detail_snapshot` 缺省关。只在套餐源既有成功结算后写一行，不另发请求。
- 文件：运行目录 `quota-mcp-snapshots.json`，`{v:1, days:{ "<scopeKey>|<周期键>": {used, limit, remaining, resetAtMs, serverTimeMs, fetchedAtMs, level, samples, anomaly, vv, obs} }}`，原子替换（先写 `.tmp.<pid>.<ms>` 再 rename；临时文件写出后 rename 失败就把它删掉——Windows 上目标被杀软 / 索引瞬时占用时 rename 会报 EBUSY / EPERM，不删则每次刷新残留一个临时文件），上限 2000 条。
- 落盘周期键取 `String(next_refresh_at × 1000)`（取不到终点时 `day:YYYY-MM-DD`），`scopeKey` 是账号标识的哈希（JWT 用户声明；取不到就不落盘，只在本次会话内可见）。
- **线上 `days[].periodKey` 一律是本地日历日 `YYYY-MM-DD`**，行字段 `{periodKey, used, limit, remaining, resetAtMs, serverTimeMs, fetchedAtMs, level, samples, anomaly, vv, obs}`（`obs: [{t, used}]`）；`vv` 是行校验版本（现为 1），版本不符的行读取时跳过，不当成 0。账号代际由落盘键的 `scopeKey` 承载（换账号即另一个前缀），不另存。折算规则：周期终点 `resetAtMs` 落在次日零点，取**终点前 1ms 所在日**——今天用的额度记在今天，不记在重置日；没有终点就用 `day:` 键的日期，再没有取观测日。渲染端 `dayKeyOf` 只认日期串（容忍 `day:` 前缀）与「落在该日的时间戳」数字，**不认数字串**：未折算的数字串就是周期终点，直接取日期会把今天的用量画到明天，宁可留空。
- 同周期的日格只取最后成功观测；`used` 下降或 `limit` 变化标 `anomaly`，不取最大值、不算负增量。周期行里另存一串有上限的日内观测点 `obs: [[fetchedAtMs, used], …]`（按时间升序，最多 48 点；满了以后每记一点就删掉第二个点，保留周期起点与最近一段），只用于「今日累计观测」曲线——它是累计快照的连线，不是每小时扣费，各点不可相加。旧文件里没有 `obs` 的行按空数组处理。日视图：空白 = 无观测，`0` = 观测为零，角标 = 部分观测。
- 保留期缺省 90 天（30 / 90 / 180 可选）；清理只动本文件，经 `zuConfirm` 确认。
- 历史页（§9）：月历上方是「今日累计观测」——今天这一周期的 `obs` 画成柱线（横轴是各次观测的时刻，纵轴是当次观测到的累计已用），一次刷新记一点；超过 40 点时等距抽稀。今天没有观测时只显示一句说明，不画空图。

## 8. 设置（⚙ → 套餐额度详情）

| 键 | 位置 | 缺省 |
|---|---|---|
| `quota_detail_tool` / `quota_detail_mcp` | config.json | 开 |
| `quota_detail_local` | config.json | 开 |
| `quota_detail_compare` | config.json | 开 |
| `quota_detail_snapshot` | config.json | 关 |
| `quota_detail_retention_days` | config.json | 90 |
| `quota_detail_cache_min` | config.json | `10`（可选 `5` / `30`，其它值按 `10`） |
| 默认历史范围 | localStorage `zusage3.qdRange` | `30d` |

关闭入口即摘按钮并关弹框；关闭本机统计立即停查询；关闭快照采集不删旧快照。

## 9. UI 挂载

- 入口只在「上下文容量」浮层内：`anchor` 是 `syncCompactBtn` 已认定的「剩余额度」段（`border-t` + `pt-2`）。MCP 格认 `data-context-mcp-usage`；工具调用格认同网格内标签文字等于宿主 5 语言文案（`工具调用` / `Tool calls` / `ツール呼び出し` / `Вызовы инструментов` / `도구 호출`）且结构一致（`space-y-1.5` 容器 + 进度条）。认不出对应格就不出对应入口；两格都认不出整行不挂。
- 位置：段末尾独立一行 `div.zu-qd-entries[data-zusage-qd="entries"]`，排在两格进度条下方，内含 `button.zu-qd-entry[data-zusage-qd="tool"]` 与 `[data-zusage-qd="mcp"]`（工具调用在前）。2026-11-30 真机实测每格只有 88–93px，「ZCode MCP」标签加 ⓘ 已占满，图标放进标签行会把宿主标签挤成「ZCode M…」，因此不放进格子（实施包原设计是每格标签行内一个图标按钮；加宽宿主浮层的方案未采用）。按钮带图标与文字，可点击面积 ≥24px 高，幂等；`stopPropagation` 只在按钮上。
- 弹框是文档级单例 `dialog.zu-qd-dlg`（挂 body，不在宿主 hover-card 子树里），父浮层关闭不影响；带 `-webkit-app-region:no-drag`，进 `modalOpen` 白名单。
- 宽 `min(820px, calc(100vw - 32px))`，高 `min(85vh, calc(100dvh - 24px))`；header / Tab / 筛选固定，body 单一滚动区；`role=dialog`、`aria-modal`、焦点圈、Esc 先关抽屉再关弹框、遮罩点击关闭。关闭后焦点回入口；入口已不在页面时（宿主重渲染，或父浮层随鼠标移开整层卸载）依次退到同类入口、任一入口、宿主「上下文容量」按钮，都没有则不动焦点。

- 颜色只引用宿主 `--color-*` 语义变量；字号 `calc(var(--ui-font-size, 14px) ± Npx)`；字族 `var(--font-sans, …)`；数字 `tabular-nums`。分类色：工具紫 `#8964e7`、MCP 橙 `#ff913c`（亮暗各自微调），颜色只表分类。
- 设计系统适配（v514，specs/ui-design-system.md）：弹框层级引用 `--zu-ui-z-modal`，卡片与抽屉阴影引用 `--zu-ui-sh-popover`（都带同值回退，Token 缺席期行为不变）；弹框根 `.zu-qd-dlg` 在 Token 根清单 `ZU_UI_ROOTS` 里，弹框样式注入时顺带保证Token 样式表已存在（幂等）。图标一律经统一图标工厂 `zuIcon`（尺寸取阶梯 12 / 14 / 16；MCP 标题用注册表新增的 `blocks`，「返回」用 `left`）；切片沙箱里工厂缺席时留空占位。分类色与两种明细的强调色是业务色，不并入语义 Token，在静态棘轮基线 `scripts/ui_consistency_baseline.json` 的 `exceptions` 里逐色登记；模态遮罩暂无对应 Token，同样登记为例外，等设计系统补上后收敛。新增分类色或改遮罩色时同步登记；`python3 -B scripts/check_ui_consistency.py --check` 必须通过。
- 会话标题、工具名一律 `textContent`，不拼 HTML。
- 表格：记录表与对照表共用基础样式，但**各用自己的列宽类**（`zu-qd-rtable` / `zu-qd-ctable`），列宽规则不互串。单元格显式 `box-sizing:border-box`，列宽 = 内容宽度（`em`，随 `--ui-font-size` 缩放）+ 左右内边距 16px。记录表时间列按「11-30 13:35」约 6em 定（2026-11-30 真机实测：宿主字体 + `tabular-nums` 下该串 78px；定宽像素会截成「11-30 1…」）；英文词更长，根节点 `data-zusage-qd-lang="en"` 时加宽工具 / 轮次 / 状态 / 耗时四列。正文区 ≤759px 时项目 / 耗时两列隐藏；列表化阈值用 `em`（容器查询的 `em` 按查询容器字号解析，真机实测成立）：≤35.5em 转两行列表（时间 + 操作 / 工具 / 会话）。时间格是短格式（同年省略年份），`title` 带完整时间。
- 状态词分两张表：记录行的 `error` 是「调用失败」显「失败」；数据源徽标的 `error` 是「获取失败」。原因码 `internal` / `unsupported_host` 等都有中英文文案，不裸显枚举串。
- 记录页筛选：搜索框（工具 / 会话 / 项目文字）+ 分类、状态、代理、会话、项目五个下拉 + 每页条数。会话与项目下拉的选项取当前范围排行的前 100 项（`ranking` 的 `session` / `project` 维度，`rankLimit:100`），按范围窗口缓存，范围变化即清空已选的会话 / 项目；选项取不到只是下拉里没有项，不影响记录本身。从会话分析下钻带进来的键不在前 100 里时补一项（标 `*`），保证下拉不空白；手动改筛选即脱离下钻。对应请求键是 `session` / `project`。
- 范围控件：下拉有「今日 / 近 7 天 / 近 30 天 / 自定义」。选「自定义」后出现起止两个日期输入（`input[type=date]`），默认沿用切换前那个范围；首尾两天都算。日期为空、结束早于开始、超过 30 天时不发请求，把原因和原样输入记进状态并在控件旁给出原因（`role=status`），旧数据保留；重绘后原因与输入原样恢复（上一轮请求的迟到回包会触发重绘）。合法改动后立即重绘：旧范围的图先撤下、显示加载占位，不等第一条回包；焦点经 `data-zusage-qd-focus` 留在下拉或日期框，键盘连续操作不丢焦点。趋势图标题随范围写（今日按小时 / 近 7 天 / 近 30 天 / 起止日），不写死。没选「自定义」时日期框隐藏，它们的 `change` 不生效。自定义只在本页签本次有效，不写进「默认时间范围」设置；概览 / 调用记录 / 会话分析各自记自己的范围，从会话分析下钻到调用记录时带走当前范围。
- 导出走用户显式操作：CSV 防公式注入（`=` `+` `-` `@` 与前导空白 / 控制字符前置单引号），默认只导出当前筛选范围的必要元数据，不含路径、正文、错误原文；上限 5000 行。导出恒从第一页开始（不带当前分页游标）；到达上限或中途取不到时不完整——JSON 带 `truncated: true`，导出按钮的提示写明已导出的行数。

## 10. 数据对照（工具调用）

- 行：`search-prime`、`web-reader` 等服务端已知分类；服务端 = 历史序列合计，本机 = 同分类同区间本机合计。
- 两端账号关联未验证，**不显示差值**，只并排；文案写明「账号范围 vs 本设备范围，不代表漏记或其他设备」。
- 任一侧缺失显示 `—`，不是 0；`zread` 本机没有已验证工具名时本机列恒 `—`。
- 按日对照：分类表下方按天列出服务端与本机的当日合计（最近的日子在前）。服务端取历史序列的日桶（小时粒度的「今日」范围合并成一行），本机取趋势的日桶。点一天展开当天的分类明细（同一套「缺失显 `—`、不算差值」规则），再点收起，同一时间只展开一天。本机当天是「部分观测」（当天还没过完）时标「部分」，是 `missing` 时合计显 `—`。
- 「数据来源与范围」是一个可展开的说明块：分别列出服务端与本机的来源范围、粒度、覆盖窗口、获取时间、状态与原因，哪一侧没取到就写哪一侧的原因。

## 11. 兼容与降级

| 条件 | 表现 |
|---|---|
| 旧主进程（无 `quotaDetail` 能力标记） | 不注入入口；弹框显示需重启 |
| `quota_enabled=false` | 服务端数据全部不可用，本机记录照常 |
| 无套餐 / 无凭据 / 团队未验证 | 概览显示原因，不显示 0 |
| 非 ZCode 宿主、远程或带工作区身份的分栏、移动端 | 不注入入口 |
| 本机库缺失 / 被锁 / 结构变化 | 本机区显示 `unavailable` + 原因，服务端区照常 |

## 12. 测试

- `tests/test_quota_tool_usage.py`：分类、去重、状态、父子守恒、草稿、轮次、搜索转义、分页稳定、趋势分桶（含夏令时）、只读与缺表缺列、性能样本。
- `tests/quota-detail.test.cjs`：TIME_LIMIT 精确选择、MCP 信封、历史序列、退避与冻结、epoch 隔离、快照存储；含跨端契约（生产端 `snapshots` 输出直接喂渲染端 `heatDays`，落在观测日而非重置日）。
- `tests/inject-quota-detail.test.cjs`：前缀转发、信封校验、能力标记、配置事务。
- `tests/overlay-quota-detail*.test.cjs`：入口识别与幂等、弹框生命周期、XSS、设置接线、清理、记录表与对照表列宽作用域、趋势缺失桶留空、来源徽标措辞；含跨语言契约（真实 `zusage.py tool-usage` 回包喂渲染端）。
