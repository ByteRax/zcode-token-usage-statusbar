# RaxBox Market V4.0 · 挂载 ↔ 视图桥契约（Contract A）与 V4 文件契约（Contract B）

> **状态：V4.0 实施冻结（2026-12-09，S3a）。** 本文件是 `extension-market.cjs`（挂载，扩展宿主进程）、`extension-view-market.js`（视图，沙箱页面）与 `domain-market-settings.cjs`（主进程业务域）/ 浮层切片三方的唯一接口依据。与 `specs/market-v4-workspace.md`（ADR）冲突时以本文件的字段名为准，ADR 的决策不变。
> 数据契约总则沿用 `ENGINE.md`「投影与请求身份」：`data / source / timing / quality / error / generation` 六元独立；批次逐资产读取，未知不借用；`data + error` 并存＝保底/降级。

## 0. 传输层事实（宿主源码核实，ZCode 4.2.0 / 源码镜像 v3.18.2）

- 视图页面经 `window.zcode.callTool(name, args)` 调挂载注册的两个工具；`tool.run(input, call)` 的返回对象由宿主包成 `{content:[{type:"text",text:JSON}], structuredContent: <返回对象>}`（`packages/desktop/src/extension-host/viewServer.ts` `toCallToolResult`），**视图桥路径没有字节上限**；挂载侧自设投影上限 512KB。
- `call.view: ViewInstance { id, viewId, scope, notify(uri), onDidClose(listener) }`：`id` 每次打开唯一 → 挂载按视图实例登记采集需求（多窗口合并、关窗回收）。
- 推送：挂载 `view.notify("ui://market/state")` 只发给订阅了该 uri 的页面；页面收到 `onResourceUpdated(uri)` 后自行 `callTool("market_snapshot")` 拉 当前可见分节。
- `window.zcode` 可用成员：`ready()`、`hostContext`、`subscribe(listener)`（握手与 host-context 变化时回调）、`onResourceUpdated`、`subscribeResource/unsubscribeResource`、`callTool`、`openExternal({href})`（仅 http(s)）、`requestDisplayMode`、`downloadFile`。**禁用** `sendFollowUpMessage`（会以用户身份发消息）、`updateModelContext`。
- `hostContext`：`{theme:"light"|"dark", locale, displayMode, containerDimensions:{width,maxHeight}, timeZone, styles:{variables}}`。`styles.variables` 是 MCP Apps 标准名（`packages/ui/src/plugin-ui/domain/pluginUiStyleVariables.ts` 的映射表），宿主**不会**自动把它们写进页面文档，视图必须自己 `documentElement.style.setProperty` 应用。
  - 可用：`--color-background-primary`(=宿主 `--color-background`)、`--color-background-ghost`(=`--color-hover`)、`--color-background-inverse`(=`--color-primary`)、`--color-text-primary`(=`--color-foreground`)、`--color-text-secondary`(=`--color-foreground-subtle`)、`--color-text-tertiary`、`--color-text-inverse`(=`--color-primary-foreground`)、`--color-text-danger/success/warning`、`--color-border-primary`(=`--color-border`)、`--color-border-secondary`、`--color-border-inverse`、`--font-sans`、`--font-mono`、`--font-text-xs/sm/md/lg-size`（md = 宿主 `--text-ui-base`，随 `--ui-font-size` 12–20px 缩放）。
  - **桥不暴露**：`--color-card`、`--color-selected`、`--color-menu-hover`、`--color-usage-chart-1`。这些语义位用 S1 实采的宿主值作回退（见 §9）。
- 宿主**不提供**视图可见性：`displayMode` 只有 `inline|fullscreen|pip`。可见性由页面自判（`document.visibilityState` ＋ 根节点 `IntersectionObserver` ＋ `ResizeObserver`）并经 `view.visibility` 动作上报。

## 1. 快照信封（`market_snapshot`）

入参 `{ section: string, params?: object }`；返回：

```jsonc
{
  "schema": "raxbox.market.snapshot/4",
  "section": "<规范分节名>",              // 别名已归一
  "ok": true,                             // data !== null
  "data": { /* §3 */ } | null,
  "error": null | { "code": "network", "message": "…", "detail": "…", "retryAt": 0 },
  "source": { "providerId": "sina", "fallbackFrom": [] } | null,      // 分节级（单一来源的分节才有）
  "timing": { "fetchedAt": 0, "providerTimestamp": 0, "tradingDate": "2026-12-09" } | null,
  "quality": { "status": "ok", "freshness": "live", "marketStatus": "open", "marketSession": "regular",
               "marketVerified": false, "calendarNote": null, "missingFields": [], "warnings": [] } | null,
  "meta": {
    "schemaVersion": 4,
    "generation": 3,                     // 引擎选举代际
    "configRevision": 7,                 // 挂载配置修订号（每次配置写入 +1）
    "queryKey": "detail|{\"instrumentId\":\"…\",\"period\":\"1d\"}|r7",
    "locale": "zh-CN",
    "at": 1700000000000,
    "module": { "enabled": true, "state": "active", "reason": "" },     // state: disabled|loading|active|unsupported
    "engine": { "role": "owner", "status": "active", "reason": "" },     // role: none|owner|peer
    "sourceNames": { "sina": "新浪财经", "tencent": "腾讯财经" }           // 当前语言的数据源显示名
  }
}
```

硬规则：

1. `ok:false` ⇒ `data === null` 且 `error.code` 说明原因（见 §5 错误码表）。模块关闭时除 `settings` / `diagnostics` 外一律 `{ok:false, error:{code:"disabled"}}`，且 `meta.module.enabled === false`。
2. `ok:true` 且 `error !== null` ⇒ 保底数据：`quality.freshness === "stale"`，`quality.warnings` 含 `"last-good"`。视图必须**同时**显示数据与过期警示（R03）。`quote.batch` 走保底时逐项打标：每个带报价的行投影自带 `quality.status:"partial"`、`freshness:"stale"`、`warnings` 含 `"last-good"`、`error` ＝这一次的失败；这一批里没有报价的行不造数据（S8：批量帧的保底曾只在信封级打标，行级照旧显示成实时）。保底没有时限：源一直失败就一直沿用上一批好数据，直到它被新数据替换或 `cache.clear` 清掉。
3. 分节内的独立区块（`detail.chart`、`rail.*`、`news.streams[]`、`watch.items[]`…）各自带完整的 `error / source / timing / quality`，**不读分节级的值**（R02）。
4. 所有时间为 epoch 毫秒；`tradingDate` / `date` 为 `YYYY-MM-DD`。数值缺失一律 `null`，绝不出现伪造的 `0`。
5. `quality` 缺省位：`status ∈ ok|partial|unavailable`，`freshness ∈ live|delayed|stale|unknown`，`marketStatus ∈ open|pre-market|post-market|lunch-break|closed|holiday|unknown`（`freshness` 与 `marketStatus` 两维独立，R12）。
6. 校验全同步完成：分节名或入参非法 → `{ok:false, error:{code:"invalid-input", detail:"<参数名>"}}`，不触引擎。
7. 入参白名单（未列字段一律 `invalid-input`）：

| 规范分节 | 别名 | 入参 |
|---|---|---|
| `market` | `overview` | `category?`(≤16) `keyword?`(≤64) `sort?`(`default`\|`change_desc`\|`change_asc`) `offset?`(0–1000) `limit?`(1–50，缺省 50) |
| `watch` | `watchlist` | `group?`(`all`\|groupId≤32) `keyword?` `sort?`(`manual`\|`change_desc`\|`change_asc`\|`name`) `offset?` `limit?`(缺省 50) |
| `detail` | `quotes` | `instrumentId`(必填) `period?` `range?`(兼容：`1h`\|`4h`\|`1d` 分时窗) `ohlc?`(兼容：`true`＝日K) `limit?`(宏观观测数 1–1000，缺省 120) `indicators?`(数组 ⊆ `ma,ema,boll,macd,rsi,kdj`，≤6) `compare?`(instrumentId) |
| `sparks` | — | `instrumentIds`(必填，1–16) `buckets?`(12–60，缺省 24) |
| `rail` | — | 无 |
| `calendar` | — | `fromMs?` `toMs?`(须同给，`0 < to−from ≤ 62 天`；缺省＝本地今天起 7 天) `minImportance?`(1–5) |
| `news` | — | `cursors?`(`{<providerId>: string}`，值 ≤64) `limit?`(1–50，缺省 20) `search?`(`{keyword:1–32, cursor?}`) |
| `alerts` | — | 无 |
| `macro` | — | `scope`(必填＝`curve`) |
| `settings` | — | 无 |
| `diagnostics` | — | 无 |

`detail.period ∈ intraday|1h|4h|1d|1w|1M|obs`（缺省 `intraday`；`intraday/1h/4h` 是分时窗，`1d/1w/1M` 是 K 线，`obs` 只对宏观资产有意义）。兼容映射：`range:"1d"` → `period:"intraday"`；`range:"1h"|"4h"` → 同名 period；`ohlc:true` → `period:"1d"`。

## 2. 行投影（`market.items[]` 与 `watch.items[]` 同形）

```jsonc
{
  "instrumentId": "commodity:spot:XAUUSD", "symbol": "XAUUSD",
  "name": { "zh": "现货黄金", "en": "Spot Gold" },
  "kind": "spot", "group": "commodity", "exchange": "OTC", "region": "GLOBAL",
  "currency": "USD", "quoteUnit": "USD/oz", "precision": 2, "custom": false,
  "quotable": true,                       // 当前配置下存在已登记数据源可报价（目录可用 ≠ 报价可用）
  "watched": true, "chip": false, "highFreq": false,
  "groups": ["metals"],                   // 仅 watch 分节带
  "quote": { "price": 3786.25, "change": 10, "changePercent": 0.26, "open": null, "high": null,
             "low": null, "previousClose": null, "volume": null, "currency": "USD", "quoteUnit": "USD/oz" } | null,
  "error": null | { "code": "unsupported", "detail": "no-source" },
  "source": { "providerId": "sina", "fallbackFrom": [] },
  "timing": { "fetchedAt": 1000, "providerTimestamp": 950, "tradingDate": "2026-12-09" },
  "quality": { "status": "ok", "freshness": "live", "marketStatus": "open", "marketSession": "regular",
               "marketVerified": false, "missingFields": [], "warnings": [] },
  "spark": null | { "points": [{ "timestamp": 0, "price": 0 }], "source": {}, "timing": {}, "quality": {}, "error": null }
}
```

- 逐行 `source/timing/quality/error` 直接取自 `quote.batch` 的逐项信封（引擎 `assembleBatchItems`），挂载不合并、不回填其它行的值（R02）。
- 没有任何数据源的行：`quote:null`、`error:{code:"unsupported", detail:"no-source"}`、`source.providerId:null`、`timing.providerTimestamp:null`、`quality.status:"unavailable"`、`quality.freshness:"unknown"`（明确 unknown，不借用）。
- `spark`：仅挂载内存里 5 分钟内取过的迷你趋势才会内嵌（不为此发请求）；取数走独立分节 `sparks`。
- 排序：`change_desc/asc` 只排有有效 `quote.changePercent` 的行，其余按原序排在末尾。`market` 缺省序＝精选序（见 §3.1）后接目录序；`watch.manual`＝自选存储序。

广度 `breadth`（状态条「观察样本」）：`{ total, valid, up, down, flat, unavailable, staleExcluded }`，`valid`＝本页中 `quote.price != null` 且 `freshness ∈ live|delayed` 的行（过期排除计入 `staleExcluded`），`up/down` 按 `changePercent` 正负。

## 3. 分节数据形状

### 3.1 `market`

```jsonc
data = {
  "category": "all", "keyword": "", "sort": "default", "page": { "offset": 0, "limit": 50, "total": 126 },
  "categories": [ { "id": "all", "count": 126, "quotable": 71 }, { "id": "index", "count": 19, "quotable": 12 }, … ],  // 按真实目录派生（quotable 是缺省门下的值：commodity 4/5 · futures 4/4 · fx 17/17 · crypto 15/15 · index 12/19 · macro 19/19；equity / etf / sector 没有免 key 源 → 0）
  "items": [ row, … ],
  "breadth": { … }
}
```

`categories` 的 `id` ＝ 资产 `group` 字段（`index equity etf sector commodity futures fx crypto macro`），只列目录里实际存在且 `count>0` 的类；`quotable` 是其中当前可报价的条数。精选序（`category:"all"`、`sort:"default"` 时置顶）：`commodity:spot:XAUUSD, commodity:spot:XAGUSD, index:SSE:000001, index:HKEX:HSI, index:US:SPX, index:US:NDX, futures:NYMEX:CL:continuous, fx:USD:JPY, equity:US:NVDA, equity:HKEX:0700, etf:SSE:510300, crypto:spot:BTCUSD, crypto:spot:ETHUSD, macro:US:DGS10, macro:US:DTWEXBGS`。

### 3.2 `watch`

```jsonc
data = {
  "group": "all", "keyword": "", "sort": "manual", "page": { "offset": 0, "limit": 50, "total": 8 },
  "revision": 3,                                    // 自选修订号（写动作 CAS 令牌）
  "groups": [ { "id": "all", "name": "全部", "system": true, "count": 8 },
              { "id": "indices", "name": "指数", "builtin": true, "count": 3 } ],   // count ＝ 组内成员数
  "items": [ row, … ],                              // row.groups = 所属用户组 id
  "breadth": { … },
  "limits": { "watchlistMax": 200, "highFreqMax": 12, "groupsMax": 24 }
}
```

### 3.3 `detail`（别名 `quotes`）

```jsonc
data = {
  "instrument": { "instrumentId": "…", "symbol": "…", "name": {}, "kind": "…", "group": "…", "exchange": "…",
                  "region": "…", "currency": "…", "quoteUnit": "…", "precision": 2, "custom": false,
                  "frequency": "daily" | null, "providerIds": ["sina", "tencent"] },
  "quote": { …§2 quote… } | null,                  // 报价块（R03 断言对象）
  "error": null | { … }, "source": { … }, "timing": { … }, "quality": { … },
  "watched": false, "chip": false,
  "period": "intraday",
  "periods": [ { "id": "intraday", "available": true,  "reason": null },
               { "id": "1d", "available": false, "reason": "no-ohlc-source" },
               { "id": "1w", "available": false, "reason": "no-ohlc-source" },
               { "id": "1M", "available": false, "reason": "no-ohlc-source" } ],
  "chart": {                                       // 独立区块
    "kind": "line" | "candle" | "macro" | "none",
    "period": "intraday", "range": "1d",            // 分时窗（K 线时 range:null）
    "interval": "1d" | "1w" | "1M" | null, "adjustment": "none" | "forward" | "backward" | null,
    "points": [{ "timestamp": 0, "price": 0, "volume": null }] | null,     // kind=line|macro
    "bars":   [{ "timestamp": 0, "open": 0, "high": 0, "low": 0, "close": 0, "volume": null,
                 "partial": false, "barCount": 1 }] | null,                // kind=candle
    "prevClose": 3776.25 | null,                    // 分时昨收基准线
    "unit": "USD/oz",
    "indicators": {                                 // 与 points/bars 等长、warm-up 处为 null
      "ma":   { "5": [], "10": [], "20": [], "60": [] },
      "ema":  { "12": [], "26": [] },
      "boll": { "mid": [], "upper": [], "lower": [] },
      "macd": { "dif": [], "dea": [], "hist": [] },
      "rsi":  [],
      "kdj":  { "k": [], "d": [], "j": [] }
    },
    "stats": { "count": 0, "startPrice": null, "endPrice": null, "change": null, "changePercent": null,
               "high": null, "low": null, "maxDrawdownPercent": null },
    "notes": ["aggregated-from-daily"],
    "source": { … }, "timing": { … }, "quality": { … }, "error": null | { … },
    "data": null | { … }                            // 保底：error 非空且 data 非空＝过期图
  },
  "compare": null | { "instrumentId": "…", "ok": false, "reason": "kind-not-comparable" }
                | { "instrumentId": "…", "ok": true, "baseTimestamp": 0,
                    "points": [{ "timestamp": 0, "a": 100, "b": 100 }], "source": {…}, "timing": {…}, "quality": {…}, "error": null },
  "clock": { "exchange": "OTC", "timezone": "America/New_York", "status": "open", "sessionLabel": "regular",
             "holidayName": null, "earlyClose": false, "verified": false, "calendarNote": null,
             "localDate": "2026-12-08", "localTime": "21:30", "nextBoundaryMs": 0, "nextBoundaryKind": "close",
             "nextBoundaryVerified": false } | null,
  "related": [ { "instrumentId": "…", "symbol": "…", "name": {} } ],      // 同 group 的目录项（≤8），规则可解释
  "alerts": [ { "id": "…", "title": "…", "type": "price_cross_up", "enabled": true, "state": "ARMED" } ],
  "macro": null | { "frequency": "daily", "observationDate": "2026-12-08", "previous": 4.19, "change": -0.01,
                    "yearsCovered": "2025-2026", "revisions": "not-available", "unit": "%", "warnings": [] }
}
```

- **图与资产绑定**：`chart.points/bars` 只属于 `data.instrument.instrumentId`；`meta.queryKey` 含 `instrumentId + period + limit`。换资产/换周期是新的 `queryKey`，旧结果不得写入新 key（R01/R05）。
- `periods[i].available` 是挂载按「准入 × 启用 × 同意 × 凭据」门算出的静态可达性（`null`＝引擎未加载无法判定）；不可用时给 `reason`，视图禁用该周期并显示原因，不伪造图形。周期可达但请求失败 → `chart.error` 带原因。
- 宏观资产（`kind:"macro"`）：`periods` 只列 `{id:"obs", available:true}`，其余周期 `available:false, reason:"macro-observation-series"`；`chart.kind:"macro"`，`points[].price` ＝ 观测值，`unit` ＝ `%|index|千人|十亿 2017 美元`，绝不画成日内走势；`macro.revisions:"not-available"`（不带 vintage，如实标注）。宏观资产缺省周期是观测序列：请求 `period:"intraday"`（或不带 period）时挂载按 `obs` 取数并把归一后的值回写 `data.period:"obs"`（视图以回包的 `data.period` 为准，不因意图周期不可达而清空图表）；非宏观资产请求 `period:"obs"` → `invalid-input, detail:"period"`。
- `chart.error` 非空而 `chart.kind !== "none"`（保底／过期图）：`chart.data = { stale:true }`，其余情况 `chart.data === null`；视图必须同时绘制序列与过期警示。
- 指标只在挂载按 `engine.core.indicators` 纯函数计算（公式与 warm-up 见 `ENGINE.md`），不足处为 `null`，不插假点。周/月 K 由日线聚合（引擎 `core/05`），`notes` 带 `aggregated-from-daily`（挂载按周期保证给出，不依赖上游质量警告），末根 `partial:true`。
- `chart.stats`（区间统计）与序列等源：`high` / `low` 是区间最高 / 最低价——K 线取影线（`bars[].high/low`），点序列取点值；`startPrice` / `endPrice` / `change` / `maxDrawdownPercent` 一律按点值（收盘）算。

### 3.4 `sparks`

```jsonc
data = { "items": [ { "instrumentId": "…", "state": "ok" | "error" | "skipped",
                      "spark": { "points": [ … ], "source": {}, "timing": {}, "quality": {}, "error": null | {} } | null } ] }
```

挂载侧节流：同一资产 5 分钟内只取一次（命中返回内存值，`state:"ok"`；取数失败的同样进节流，`state:"error"`、`spark:null`，不立刻重试）；单次最多取 8 个，本次没排上的回 `skipped`。**没有任何报价源的资产不取数、也不占单次名额**（否则一页里的无源行会把有源行挤出本批），回 `skipped`。视图只对**可见行**请求，且每批 ≤16 个（PRODUCT「迷你趋势只对可见行按 budget 取数」）；一批里被 `skipped` 的要在下一拍接着请求，不能因为请求集合没变就不再请求。

### 3.5 `rail`（右栏「市场脉搏」）

```jsonc
data = {
  "clocks": block({ "now": 0, "nextChangeMs": 0 | null,          // 任一交易所下一次状态翻转时刻（视图据此重拉）
                    "coverage": { "SSE": "2027-12-31", … },
                    "global": { "SSE": clock, "HKEX": clock, "LSE": clock, "US": clock } }),
  "event":  block({ "event": calendarRow | null, "inMs": 0 }),   // 下一重要事件（importance ≥ 4）
  "news":   block({ "items": [ newsRow, … ] })                   // ≤3 条
}
```

`block(x) = { data, error, source, timing, quality }`。`clocks` 是本地经验证交易时钟（零请求，`trading.clock`）。

### 3.6 `calendar`

```jsonc
data = {
  "window": { "fromMs": 0, "toMs": 0, "timezone": "Asia/Shanghai" },     // timezone ＝ 挂载本地时区（分组用）
  "days": [ { "date": "2026-12-09", "count": 2, "important": 1 } ],      // 窗口内每个本地日；未过滤计数
  "events": [ calendarRow, … ],                                          // 按 scheduledAt 升序，≤500
  "countries": [ { "id": "US", "count": 3 } ],                           // 由事件 country 派生；标签在视图
  "nextEvent": calendarRow | null,
  "sources": ["builtin-calendar"],
  "coverage": { "builtin": true, "note": "builtin-central-bank-schedule" }  // 仅内置央行日程时如实标注覆盖范围
}
```

`calendarRow`（引擎 `svcCalendarEvent` 形状 ＋ 两个挂载派生位）：

```jsonc
{ "id": "fomc:2026-12-09", "sourceId": "builtin-calendar", "scheduledAt": 0, "timezone": "America/New_York",
  "allDay": null, "timeVerified": false, "country": "US", "currency": "USD",
  "title": "美联储 FOMC 利率决议", "titleEn": "FOMC Rate Decision", "importance": 5,
  "actual": null, "forecast": null, "previous": null, "unit": null,
  "status": "scheduled" | "awaiting" | "released" | "revised" | null, "affect": null,
  "updatedAt": null, "scopeNote": null, "tentative": null,
  "bookmarked": false, "alertRuleId": null }
```

国家 / 重要性 / 关键词筛选一律在**视图本地**做（整窗事件已随快照返回，筛选不触发网络）；`minImportance` 入参只是缩小载荷的提示。临近事件的动态 TTL 在引擎（R11）；倒计时用页面本地钟，不等于网络刷新。`timeVerified:false` 的事件视图须标注「时刻为惯例」；`affect` 缺失不推利多利空。

### 3.7 `news`

```jsonc
data = {
  "streams": [ { "providerId": "eastmoney", "items": [ newsRow, … ], "cursor": "mkn.…" | null, "hasMore": true,
                 "reset": false, "error": null | {}, "source": {}, "timing": {}, "quality": {} } ],
  "items": [ newsRow, … ],                       // 各流按 publishedAt 归并（新的在前），保守去重后的展示序
  "sources": [ { "providerId": "eastmoney", "available": true, "reason": null },
               { "providerId": "fednews", "available": true, "reason": null },
               { "providerId": "finnhub", "available": false, "reason": "credential" } ],
  "search": null | { "status": "ok" | "unavailable" | "skipped", "reason": null, "items": [ newsRow ],
                     "cursor": null, "hasMore": false, "sources": [ … ], "error": null | {}, "timing": {}, "quality": {} },
  "bookmarks": [ { "id": "…", "providerId": "eastmoney", "url": "https://…" | null, "safeUrl": "https://…" | null, "at": 0 } ]   // 收藏清单，新的在前
}
newsRow = { "id": "eastmoney:…", "providerId": "eastmoney", "publishedAt": 0, "title": "…", "summary": "…" | null,
            "url": "…" | null, "safeUrl": "https://…" | null,     // safeUrl：仅 https 且主机在挂载白名单才给（美联储新闻稿与同花顺快讯的主机：www.federalreserve.gov / federalreserve.gov / news.10jqka.com.cn）
            "importance": null, "tags": [], "official": false,     // official：官方机构源（如美联储新闻稿）
            "bookmarked": false, "relevant": false }               // relevant：标题命中自选资产名称/代码（「关注」页签）
```

- 不带 `cursors` ＝ 各可用源的首屏；带 `cursors` ＝ 只续 `cursors` 里列出的源（未列出的流本次不动，**不**从头重拉——否则会重复）。游标失效时该流 `reset:true` 且 `items` 为首屏，视图须重置该流的列表并提示。
- 每个源独立游标、独立 `error/timing/quality`；一条流失败不影响其它流。去重：同源按 `id`；跨源只在「标题归一后完全相同且发布时间相差 ≤60 秒」时合并（保守），保留出处。
- 收藏只存 `{id, providerId, url, at}`（不持久化正文），清单随 `news` 分节的 `data.bookmarks` 下发；书签行若不在当前各流里，视图按链接行展示（范围＝全部收藏）。链接只可打开 `safeUrl`（白名单同 `newsRow.safeUrl`）；`url` 为 null 或 `safeUrl` 为 null 的书签只出文本。
- `search`：只有存在已登记的 `news.search` 能力源时才 `status:"ok"`；否则 `unavailable` + `reason`（`disabled` / `no-source` / `credential`）——`no-source` 指登记表里没有任何源声明该能力；有源但没启用是 `disabled`、启用了没凭据是 `credential`。离线本地过滤（对已加载内容）由视图做并明确标注范围。

### 3.8 `alerts`

```jsonc
data = {
  "settings": { "enabled": false, "quietStart": "23:00", "quietEnd": "06:00", "defaultCooldownMin": 15, "petNotifyEnabled": false },
  "rules": [ { "id": "…", "revision": 1, "type": "price_cross_up", "instrumentId": "…", "eventId": null, "exchange": null,
               "threshold": 3800, "direction": null, "oneShot": false, "cooldownMs": 900000, "enabled": true,
               "requireMarketOpen": false, "windowSamples": 20, "title": "…", "state": "ARMING" } ],
               // state ∈ ARMING|ARMED|COOLDOWN|TRIGGERED|DISABLED（引擎运行态）；挂载补一个推导值 INVALID：
               // 引擎在、这条规则同步过、引擎里却没有它 ＝ 形态不合法被拒收（手改配置／旧版本写法），如实标无效，不按「已启用」推成 ARMING。
               // 预警引擎不在（引擎包损坏／平台不支持）时不做这个推导——没有裁决者就不下「无效」的结论，运行态照旧按配置推（S8 1e）。
  "history": [ { "at": 0, "ruleId": "…", "title": "…", "type": "…", "status": "notified" | "suppressed" | "failed",
                 "suppressedReason": "quiet-hours" | "rate-limited" | "duplicate" | null, "price": null } ],
  "engine": { "enabled": false, "generation": null, "notifiedLastMinute": 0, "maxRules": 50, "maxNotifyPerMin": 5 },
  "channel": { "available": true, "kind": "chip-takeover" | null, "reason": null },   // 唯一已验证通道：芯片临时接管
  "types": [ "price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low",
             "calendar_before", "trading_clock" ]
}
```

`channel.available === false` 时（芯片关闭或模式为 hidden）规则照常评估、只记历史，不投递；视图禁用「启用预警」并说明原因（R18「无真实通道不开放」）。

投递＝芯片临时接管 10 秒：芯片文案 `⚠ <资产短名> <价格>`（日历 / 时钟类预警的主体是事件标题 / 交易所代码），悬停文案 `规则标题（没有则按类型给一句条件说明，如「上穿 3800」） · 资产名 · 价格 · 时刻`——不露内部资产 / 事件 id；接管那一拍强制落状态文件（不吃 1 秒节流），到期强制写回常规文案；接管期间常规回读不改文案。预警总开关关闭时引擎不评估，规则的 `state` 不因此改写（`DISABLED` 只表示规则自身被停用）。首评只布防：任何规则（价格 / 日历 / 时钟）第一次评估只建基线，不在启用当下或新建当下触发。

规则行的主体同样是事件标题／交易所代码，不露内部 id：预警页有 `calendar_before` 规则而日历快照还没到手时，视图在 alerts 帧到达后补拉一次日历快照（与「新建预警」同一条懒拉路；没有日历类规则不拉，快照已在手不重复拉——`alertsNeedsCalendar`）。事件不在当前日历窗口（缺省今天起 7 天）内时标题解析不到，规则行退回显示事件 id（已知限制，S9 报告在案）。日历类、时钟类的 `threshold` 是提前分钟数，规则行带单位显示（「提前 30 分钟」）。[V4-ALERT-EVENT-TITLE]

历史行（S8 写明）：`price` 只在「已通知、且规则允许留价」的行上出现；`suppressed` / `failed` 行不带 `price` 键。`suppressedReason` 的取值就是上面列的三个——冷却期内不记历史（不算一次触发）。

一次性规则与重同步（S8）：一次性规则在**送达后**才停用（`enabled:false`、`state:"DISABLED"`）。静默时段压下、限速压下、重复触发（历史记 `suppressed`），以及通道不可用或状态文件没写成（历史记 `failed`），都不算送达，规则照常进冷却、到期回到布防。投递通道是同步的：三次全败如实算没送达（异步通道按已发起处理，成败落历史；当前挂载的通道不是异步的）。去重键是 `id:revision:episode`，重同步不重用去重键。配置重载触发的全量重同步不复活已送达的一次性规则：同 id 同修订的规则以引擎状态为准；用户重新启用会抬修订，那是新修订，照常重新布防。

预警只评估 `quality.freshness === "live"` 的样本：批量报价帧整体是保底形状（行级 `stale`）时不参与评估，规则的资产按断口处理（见 §7 第 12 条）。

### 3.9 `macro`（`scope:"curve"`，国债收益率曲线）

```jsonc
data = { "curve": block({ "observationDate": "2026-12-08", "sameDate": true, "unit": "%",
                          "points": [ { "tenor": "1M", "months": 1, "value": 4.12, "date": "2026-12-08", "instrumentId": "macro:US:UST1M" }, … ],
                          "previousDate": "2026-12-05",
                          "previousPoints": [ { "tenor": "1M", "value": 4.11 } ] | null }) }
```

「同观察日、期限一致」：取全部期限都有观测值的最近一个日期；任一期限在该日缺值 → `sameDate:false` 并在 `points[].date` 逐项给真实日期。期限：1M 2M 3M 6M 1Y 2Y 3Y 5Y 7Y 10Y 20Y 30Y（财政部 1.5 Month 列未登记资产，不入曲线）。

### 3.10 `settings`

```jsonc
data = {
  "schema": "raxbox.market.config/4", "version": 4, "revision": 7, "exists": true, "corrupt": false,
  "config": { "market_enabled": false, "market_nav_enabled": true, "market_chip_enabled": true,
              "market_chip_instrument": "commodity:spot:XAUUSD", "market_chip_mode": "detail",
              "market_color_mode": "cn", "market_refresh_base_seconds": 30 },
  "chipModes": ["fixed", "compact", "detail", "rotate", "hidden"], "colorModes": ["cn", "intl"],
  "chipChoices": [ { "id": "commodity:spot:XAUUSD", "name": { "zh": "现货黄金", "en": "Spot Gold" }, "symbol": "XAUUSD" } ],
  "providers": [ { "id": "sina", "name": { "zh": "新浪财经", "en": "Sina Finance" },
                  "admission": "APPROVED", "enabled": true, "defaultEnabled": true, "needsCredential": false,
                  "credentialMode": "none" | "optional" | "required", "credentialSet": false,
                  "consentRecorded": false, "registered": true, "gateReason": null,   // null|"admission"|"disabled"|"consent"|"credential"
                  "capabilities": ["quote.latest", "quote.batch", "chart.intraday", "chart.ohlc"],
                  "attribution": "新浪财经", "rights": "maintainer-decision" } ],
  "watchlist": { "count": 8, "max": 200, "highFreq": 1, "highFreqMax": 12, "groups": 3, "groupsMax": 24, "revision": 3 },
  "alerts": { "enabled": false, "rules": 0, "max": 50 },
  "limits": { "watchlistMax": 200, "highFreqMax": 12, "groupsMax": 24, "customInstrumentsMax": 100 },
  "customInstruments": [ { "id": "…", "name": {}, "providerIds": [] } ],
  "legacy": { "configPresent": false, "credentialPresent": false }   // 旧 V3 文件只在原处、不读不删（只报存在性）
}
```

`chipChoices`（2026-12-12 增补）＝「行情芯片资产」的可选品种：当前品种（不在自选时排第一）＋自选顺序，不截断。
两处设置界面共用这一条来源（挂载 `chipChoiceRows`）：浮层面板的下拉读状态文件 `market-v4-status.json` 的同名字段
（只给面板语言的名字），行情视图设置页的下拉读本字段。此前视图从自选页的快照推选项——设置页不拉自选分节、
自选页上次回的又是筛选排序后的子集，真机上视图只剩当前品种一项，浮层面板却列着整个自选。视图在旧挂载
（本字段缺席）下回退旧推导。

`registered/gateReason` 在引擎活跃时取自 `health()` 的真实登记表；否则按门镜像推算。Token 永不回显，只有 `credentialSet` 布尔。`attribution` ＝ 引擎登记表里该源的署名串（没有则回退显示名）。`provider.set` 的面板路径（主进程域 `market-config-set`）没有 `gate` 回执，面板按推送状态文件里的 `providers[].gateReason` 显示同一结论。

### 3.11 `diagnostics`

```jsonc
data = {
  "module": { "enabled": false, "state": "disabled", "reason": "" },
  "engine": { "role": "none", "status": "disabled", "reason": "", "generation": 0 },
  "health": null | { "generation": 0, "routes": {}, "customInstruments": 0, "uptimeMs": 0,
                     "providers": [ { "id": "…", "admission": "APPROVED", "enabled": true, "consentOk": true,
                                      "gateReason": null, "circuit": { "state": "closed", "openUntil": null, "halfOpenProbe": false },
                                      "budget": { "used": 0, "limit": 480, "day": "2026-12-09" } } ],   // circuit.state ∈ closed|open|half-open|frozen-auth|frozen-quota|frozen-rate
                     "counters": { "queries": 0, "upstreamRequests": 0, "cacheHits": 0, "failures": 0, "inflight": 0,
                                   "queued": 0, "httpAttempts": 0, "queueFull": 0 },
                     "latency": { "p50Ms": null, "p95Ms": null }, "updatedAt": 0 },
  "config": { "revision": 7, "exists": true, "corrupt": false, "diagnostics": [ { "key": "…", "issue": "…" } ] },
  "credentialSet": { "finnhub": false },
  "platform": { "os": "darwin", "endpointKind": "unix" | "short-dir-fallback" | "pipe" | "unsupported" | "none" },
                                         // endpointKind：unix / short-dir-fallback = POSIX socket 文件（架构分册 §3.8）；
                                         // pipe = Windows 具名管道（§5.8）；unsupported = 保留值（引擎已不再按平台拒启，当前无生产路径给出）；
                                         // none = 引擎没起来 / 没有端点
  "counts": { "…": 0 },                 // 挂载诊断计数（脱敏）
  "notes": [ "market-mcp-removed", "local-only" ]
}
```

`health.providers[].budget.limit` ＝ 该源各能力的日限额之和，与 `budget.used` 同一口径（预算按「源 × 能力 × 日」分桶：每个能力各有一份上限，没单独配额的源每个能力都按通用免费额度计；确实没有限额的能力计不出数时为 `null`）。只有真实外发的请求才计入。

## 4. 动作（`market_action`）

入参 `{ action: string, …参数 }`；返回 `{ ok:true, data?: {...} }` 或 `{ ok:false, error:{ code, detail?, message? }, …附加字段 }`。全部校验同步完成后才触引擎/文件。

| 动作 | 参数 | 返回 / 备注 |
|---|---|---|
| `settings.update` | `values`（对象，键 ⊆ `market_enabled market_nav_enabled market_chip_enabled market_chip_instrument market_chip_mode market_color_mode market_refresh_base_seconds market_providers market_routes`，标量键只收 string/number/boolean） | 写锁内读改写；`market_providers` 某源 `false→true` 的同一事务写同意记录；BLOCKED 源传 `true` → `unsupported` |
| `provider.set` | `providerId`, `enabled:boolean` | 同上的单源版；需凭据未设 → `ok:true, data:{ gate:"credential" }`（配置已记、引擎未登记） |
| `watch.add` | `instrumentId` | 不在目录 → `unsupported`；超上限 → `invalid-input, detail:"watchlist-max"`；已在 → 幂等 `ok` |
| `watch.remove` | `instrumentId` | 连带移出高频与全部分组 |
| `watch.reorder` | `order:string[]`, `expectedRevision:int` | CAS：与文件当前修订不一致 → `{ok:false, error:{code:"conflict"}, revision, watchlist}`，不落盘 |
| `watch.setChip` | `instrumentId` | 同步 `market_chip_instrument` |
| `watch.setHighFreq` | `instrumentId`, `pinned:boolean` | 超 12 → `invalid-input, detail:"highfreq-max"` |
| `watch.group.create` | `name`(1–18，字母/数字/汉字/空格/`_`/`-`，禁 `__proto__`/`constructor`/`prototype`，不得重名) | `data:{ group }` |
| `watch.group.rename` | `groupId`, `name` | |
| `watch.group.delete` | `groupId` | 系统组 `all` 不可删（`invalid-input`） |
| `watch.group.assign` | `instrumentId`, `groupId`(string \| null=移出全部分组，含内置组) | 一个资产可属多个组：`assign` 只加入不移出其它组；成员关系已是目标状态时幂等（不写盘、不动 revision） |
| `watch.batch` | `op:"remove"\|"group.assign"\|"setHighFreq"`, `instrumentIds:string[]`(1–200，重复去重)，`group.assign` 带 `groupId`(string \| null=移出全部分组)，`setHighFreq` 带 `pinned:boolean` | 批量编辑（PRODUCT §A「批量编辑」）：一次锁内一写、revision 只 +1；回执 `data:{ op, affected, revision }`。入参不合法 → `invalid-input`（`detail` 指出错字段）；`group.assign` / `setHighFreq` 含不在自选的 id → `invalid-input`（`remove` 对已不在的 id 幂等忽略）；钉高频超 12 → `invalid-input, detail:"highfreq-max"` 整批拒绝（锁外预判＋锁内按文件现值复核），不悄悄只钉一部分。整批已是目标状态 → `ok:true, affected:0`，不写盘、不动 revision。`remove` 连带移出高频与全部分组 |
| `watch.import.preview` | `json:string`(≤64KB) | 只认偏好（items/highFreq/groups/memberships），拒绝任何凭据键；`data:{ token, summary:{ items, highFreq, groups, unknownIds, rejected } }`；token 5 分钟有效、单槽 |
| `watch.import.confirm` | `token`, `expectedRevision:int` | CAS；成功 `data:{ revision }`。没写成的（`conflict` / `busy` / 写失败）令牌放回：换回执里的 `revision` 重试即可，不必重新预览（仍受 5 分钟 TTL 约束）；成功后令牌一次性不可重放 |
| `watch.export` | — | `data:{ json:string, revision }`（仅偏好，无凭据无数据） |
| `alert.create` | `type`, `instrumentId?`, `eventId?`, `exchange?`, `threshold:number`, `direction?`(`up`\|`down`\|`before-close`\|`before-open`), `oneShot?`, `cooldownMin?`(0–1440), `requireMarketOpen?`, `windowSamples?`(3–240), `title?`(≤80) | 类型必填项缺失 → `invalid-input`；`data:{ rule }`。没给 `cooldownMin` 的规则不落该键——跟随**当前**缺省冷却（改 `alert.settings.defaultCooldownMin` 对它即时生效）；给了的固定不变。`threshold` 的口径随类型走：价格类／阶段高低点是价格，百分比类／短期波动是百分数，日历类／时钟类是提前分钟数——视图只在价格类预填现价，百分数要用户自己填 |
| `alert.toggle` | `ruleId`, `enabled:boolean` | 现值以预警引擎为准（页面显示的就是它）：一次性规则触发后引擎已停用、停用态还没落盘时，`enabled:true` 仍抬修订并重新布防（不吞掉用户的启用）；迟到的停用落盘在锁内复核引擎现值，不改回停用 |
| `alert.delete` | `ruleId` | |
| `alert.settings` | `enabled?`, `quietStart?`(`HH:mm`), `quietEnd?`, `defaultCooldownMin?`(1–1440), `petNotifyEnabled?` | 宠物通知通道未接通：`petNotifyEnabled:true` → `unsupported, detail:"pet-notify-not-wired"`（不收下打开）；`false` 无事可做、照常 `ok`；归一后恒为 `false` |
| `news.bookmark` | `id`, `providerId`, `url?`(≤512), `on:boolean` | |
| `calendar.bookmark` | `eventId`(≤160), `on:boolean` | |
| `view.visibility` | `visible:boolean`, `page`, `detail?:{instrumentId, period}`, `rows?:string[]`(≤64), `calendar?:{fromMs,toMs}`, `news?:boolean` | 登记采集需求（§6）；恒 `ok:true` |
| `search.instruments` | `keyword`(≤64), `market?`(≤16), `limit?`(1–50), `offset?`(0–1000), `online?:boolean` | `data`＝本地检索结果（`items` 带分页回显）＋ `online` 块。`online`＝`null`（没要在线）或 **`{status, query?, reason?, items, sources}`（挂载归一后的桥契约形状；2026-12-12 更正——此前记作「透传引擎结果」，而引擎给的是 `sources[].items[]`、条目只有单数 `providerSymbol`，视图读的是 `items[]`，线上在线候选从不渲染）**：`items[]` 已摊平，每项带 `candidateId`（为 null 的不可加入自选）与 `providerSymbols` 对象（多源给出同一 `candidateId` 并成一行、符号取并集，视图原样回传给 `instrument.custom.add`）；`sources[]` 只留概要 `{providerId, ok, error}`（`error` 是引擎的短错误码）。`status`＝`ok | skipped | unavailable`：`skipped`（`keyword-required`）与 `unavailable`（`disabled`）时 `items` 为空、视图不提示，`unavailable`（`no-online-source`）视图提示「在线搜索未开放」。视图的「更多结果」是追加（`offset += 20`，上一段的行留着；在线段不分页、不随追加重复），换关键词从头开始 |
| `instrument.custom.add` | `id`(＝在线候选 `candidateId`), `name`, `providerSymbols`(对象) | 撞内置目录/形态不符 → `invalid-input`。落盘条目只有 `id` / `name` / `providerSymbols`（可带 `exchange`）；**币种 / 时区不由挂载写**（2026-12-12 更正：此前对每个自定义资产写死 `USD` / `UTC`，A 股会被标成美元、交易日按 UTC 归属），由引擎按 ID 的市场命名空间补事实（沪深京、中证指数与同花顺板块 → CNY + Asia/Shanghai，HKEX → HKD + Asia/Hong_Kong，US → USD + America/New_York；不在表里的市场币种 null、时区 UTC）。在线条目自带的 `currency`（如 B 股的美元 / 港币）没有入参可传：落盘后一律按市场事实补，B 股自定义资产会被标成人民币（本契约不为此扩入参；A 股个股 / ETF 不受影响） |
| `instrument.custom.remove` | `id` | |
| `credential.set` | `providerId`, `token`（首尾空白去掉后 8–4096 字符且只含可见 ASCII，无空格；不合规 → `invalid-input` / `detail:token`，凭据不动。凭据请求文件里的 set 同一门） | 落 `<dataPath>/market-v4/credentials.json`（0600，落盘的是去掉首尾空白后的值）；`data:{ hasKey:true }`。落盘失败回 `credential-store-failed`，`detail` 细分：`unsafe-dir`（凭据目录是链接 / 非本用户 / 非目录）· `unsafe-file`（凭据文件是链接 / 非普通文件 / 非本用户）· `cleanup-unlink-failed`（失败后清场没删掉，明文可能残留——诊断计数 `credential_cleanup_failed` 同步可见） |
| `credential.clear` | `providerId` | |
| `refresh` | `scope` ∈ `market`\|`watch`\|`detail`\|`calendar`\|`news`\|`rail`\|`macro`，`instrumentIds?`(≤64)，`instrumentId?`, `period?`, `fromMs?`, `toMs?`, `source?` | 绕 TTL 不绕预算/熔断；只请求当前页/当前周期（日 K 不发分时，R08）；`data:{ tasks:n, failed:n }`（`failed`＝其中请求级失败的个数，逐项失败看随后的快照） |
| `cache.clear` | `confirm:true` | 清引擎 L2 与 last-good ＋ 挂载内存缓存 |
| `settings.reset` | `confirm:true` | 整份回默认；凭据不动 |
| `probe` | `providerId`, `capability` | 校验顺序：入参 → 准入（BLOCKED / 登记外的源 `unsupported, detail:"admission"`）→ 60 秒冷却（`rate_limit`）→ 引擎门；引擎未就绪的探测不消耗冷却。冷却按源计：探了一个源不影响别的源的探测，视图侧的按钮冷却与挂载同一口径 |

写动作结果以挂载回执为准：视图**不得**先改本地状态再假装成功（「设置操作反馈成功/失败，不能仅切换 UI 状态」）；失败时保留原值并提示。

## 5. 错误码表（`error.code`）

`disabled`（模块关闭）· `unsupported`（无数据源/能力未开放/BLOCKED 源）· `unavailable` · `invalid_data` · `network` · `timeout` · `http` · `parse` · `auth` · `unconfigured`（需要凭据的能力没拿到凭据：可选凭据源没填 key、或填过又清掉；S7 实机 ⑱ 补记，引擎 `core/01-errors.cjs` 早已登记）· `quota` · `rate_limit` · `budget` · `cancelled` · `stale` · `no_owner`（引擎未就绪）· `invalid_input`（视图侧写作 `invalid-input`）· `conflict` · `busy`（配置锁被占）· `load_failed`（引擎文件缺失/损坏）。`credential-store-failed`（凭据落盘失败，见 §4）。

`invalid-input` 的 `detail` ＝ **第一个没通过校验的入参名**（快照入参如 `section` / `instrumentId` / `range`，动作入参如 `action` / `expectedRevision`）；超限与少数固定情形用固定值：`watchlist-max` · `highfreq-max` · `groups-max` · `alerts-max` · `custom-instruments-max` · `token-expired`（导入令牌缺失 / 过期 / 已用）· `credentials-not-allowed`（导入文件里带凭据键）· `period`（非宏观资产请求 `obs`）。其它码的 `detail`：`unsupported` → `admission`（未准入的源：启用 / 探测）· `not-in-catalog`（加入自选的资产不在目录）· `unknown-instrument`（详情的资产不在目录）· `custom-instruments`（自定义资产能力不可用）；`invalid-input` → `not-custom`（移除的不是自定义资产）· `rule-not-found`；`unsupported`（行 / 周期级原因）→ `no-source` · `no-intraday-source` · `no-ohlc-source`；周期可达性的 `reason` 另有 `macro-observation-series`。

## 6. 采集需求（Demand）与可见性

挂载为每个视图实例维护一组需求（`view.id` 为键；`onDidClose` 回收）。**实现形态（S3b 澄清）**：引擎排程按「需求里的能力 × 资产」逐项展开（`quote.batch` 按订阅合并成一次批量），所以视图需求按能力族拆成至多四份订阅——报价（`quote.batch`）、图表（`chart.intraday` 或 `chart.ohlc`，只带当前详情的资产）、日历（`calendar.economic`，不带资产）、资讯（`news.feed`，不带资产）；语义与下述规则等价，各份按签名去重（集合没变不重订，续约拍换新租约）：

- `visible:true` → 报价需求 ids ＝ `rows` ∪ 自选高频 ∪ 芯片品种 ∪（`detail` 存在且非宏观时）详情资产（去重；只剔除目录外的 id——目录内但没有源的资产照报，由引擎按路由裁决）；图表需求＝（`detail` 存在、非宏观、**且该资产在当前门下有该周期的源**时）`chart.intraday` 或 `chart.ohlc`（`params` 带当前周期；周期不可达的资产不登记图表需求，宏观观测序列不可排程）；日历页加 `calendar.economic`（当前窗口）；资讯页加 `news.feed`。视图需求的 `fastIds` ＝ 自选高频；常热需求的 `fastIds` ＝ 自选高频 ∪ 芯片品种。
- `visible:false` 或 32 秒无续报（续报周期 30 秒＋抖动余量）→ 降为后台：ids ＝ 芯片品种 ∪ 高频 ∪ 启用中预警规则的资产；能力只剩 `quote.batch`。图表、资讯、日历**停止采集**。
- `rows` ＝ 视图**当前页实际渲染**的资产行 `instrumentId`（去重、≤64，顺序无关），不是整个筛选结果集；`page` ∈ `market|watch|calendar|news|alerts|settings|diagnostics`（其它值按无页面专属需求处理）。
- 视图每次 `view.visibility` 即续约；页面隐藏（`visibilitychange` / `IntersectionObserver` 判不可见）时必须上报 `visible:false`。
- 多窗口：每实例一份订阅，引擎侧 `subscriptionsMax 64`；`quote.batch` 一律 ≤32 分片（R09）。
- `meta.engine.role === "peer"` 时引擎无推送：视图可见期间自行每 30 秒重拉（挂载仍接受 `view.visibility` 以统一口径）。

## 7. 视图侧状态机硬规则（实现约束，验收对照 R01/R04/R05/R06/R10）

1. **请求身份**：每次快照请求带本地 `seq`；回包按 `(queryKey, seq, configRevision, generation)` 归约——同 key 只接受更大的 `seq`；`configRevision`/`generation` 倒退的回包丢弃；最新意图合并（R05）。入参一致性检查覆盖 `market` / `watch` / `calendar` 和 `detail`——`detail` 的入参带指标与对比，换了指标或对比之后，旧意图的迟到回包不落在新意图下面（R01 只看资产与周期，管不到这一维；S8）。模块关闭（或其它配置变更）之前发出、之后才到达的晚帧 `configRevision` 更小，按倒退丢弃——不得用晚帧把 `meta.module` 或已清空的缓存改回去；`meta.module.enabled === false` 的帧只用于呈现「模块已关闭」，不得写入缓存。
2. **缓存**：视图内存 LRU ≤128KB，键 ＝ `meta.queryKey`；只缓存 `ok:true` 的快照；**模块关闭即清空且不再读**（`meta.module.enabled === false`）（R04）。禁止 `localStorage`/`sessionStorage`/`indexedDB` 持久化任何行情数据。
3. **换资产/换周期**：先立新 `queryKey`、立即停止绘制旧序列（画布清空或置加载态），旧请求回包因 seq 较小被丢弃（R01）。
4. **资讯合并**：首屏刷新按流 `cursor` 与 `queryKey` 合并、按 `id` 去重，保留滚动位置与阅读状态；用户正在阅读历史（非顶部）时顶部显示「查看 N 条新消息」，点击才插入；`reset:true` 才清空该流（R06）。一个帧是不是续页，看它自己的入参有没有 `cursors`，不看共享的「续页在途」标志：续页还在途时到达的首屏刷新仍是首屏帧，新条目进顶部或「待查看」，不被当成续页接到末尾；首屏帧列出的源就是全部源，不按续页把旧流留下来（S8）。
5. **Keyed patch 与焦点**：行按 `instrumentId` 复用节点，只改文本/类名；输入框、打开的菜单、滚动位置、选中项在数据刷新后保持（R10）。所有可聚焦控件带 `data-pkey`（行、导航、工具栏、分类/分组芯片、排序、周期、指标、视图控件、子导航、勾选按钮），重渲后焦点回到同一控件；焦点所在控件重渲后变禁用时焦点落到主图画布，不丢回 `body`。
9. **键盘可达**（PRODUCT §A）：列表 `↑`/`↓` 移动选中并联动详情（焦点跟到新行、滚进可视区）；窄档只移焦点、不发详情请求，`Enter`/空格按原生按钮语义选中进详情；热力格 `←`/`→` ±1、`↑`/`↓` ±一行（窄档 2 列、其余 3 列）。导航 `←`/`→`/`Home`/`End` 换页、焦点随页面走；`nav` 是导航地标，不设 roving tabindex（每个页面都在 Tab 序里）。主图画布可聚焦：`←`/`→` 取样、`Shift+←`/`→` 平移、`+`/`-` 缩放、`0`/`Home` 重置、`Esc` 收起游标。
10. **禁用必带原因**：禁用控件一律 `disableWithReason`——`title` 给鼠标、`aria-describedby` 指向 `#mktNotes` 里的说明给读屏；锚点 id 按控件确定、重渲复用，没人引用的说明在渲染尾清掉（`pruneNotes`），控件转为可用即撤掉。只读展示用 `readonly` 不用 `disabled`。
11. **图表如实**：线图相邻两点间隔 > 3× 常规间隔（中位数）或时间倒退即一处缺口——断线另起一段、不插假点，图例写「缺口 N 处」；蜡烛图图例写复权口径（来源没说就写「来源未说明」）与根数/起止日，聚合周/月K 悬停带「N 日」。缩放（1/2/4/8×，窗口不短于 8）／平移／重置只有一个窗口（`chartWindow`）：主图、指标叠加、副图、对比图、十字线取样共用。画布挂进文档后才按真实尺寸绘制（`drawWhenLaidOut`），不许拿 640×300 回退位图被 CSS 拉伸。
12. **预警样本口径**（S6）：只有 `quality.freshness === "live"` 的样本可评估，`invalid/stale/delayed/unknown`（含缺质量位）一律退回 ARMING；后台回读里整批没拿到有效报价的规则资产按断口处理（同样退回 ARMING），单资产回读不算断口；短期波动与阶段高低点都要窗口填满（`windowSamples`）才判定；日历事件改期（时点未到却带 `revised`）按新时点提醒；交易时钟快照缺交易所时不评估。
6. **文本安全**：标题/摘要/名称等一律 `textContent`，不拼 `innerHTML`；链接只走 `safeUrl` 且用 `openExternal`。
7. **图标**：`createElementNS` 建 SVG，不写内联 `<svg`（UI 棘轮 `inline-svg`）。
8. **颜色**：只写 `var(--token, fallback)`（棘轮 `raw-color`）；字号相对 `--ui-font-size`；字族以 `var(--font-sans`/`var(--font-mono` 开头；z-index 不写高位裸值；不写 `:root` 选择器以外的全局污染。
13. **语言**（S7 实机）：页面语言以宿主上下文 `locale` 为准，含运行时变更——挂载订阅 `ctx.env.onDidChange`，语言变了通知已打开的视图重拉；帧的 `meta.locale` 只在上下文没给语言时用来播种，之后不得把页面语言改回去。`document.documentElement.lang` 随页面语言走。英文数量词分单复数（1 sample／2 samples，词条成对 `*One`／`*N`，中英键集对齐）；带占位符的词条一律走格式化助手，页面文字里不出现 `@1`。
14. **浮层与焦点**（S7 实机）：菜单与对话框关闭后焦点回到打开它的控件（按 `data-pkey` 找，找不到或已不可用则不动）；菜单贴视口边时钳制在视口内（贴右缘左移、贴底缘上翻）。窄档进详情再返回，恢复列表滚动位置。
15. **列表头与列头**（设计基线，S7 实机）：列头缺省 30px 高，内容更高时随内容长（宿主字号放大折成两行时不压第一行资产）；计数与图标按钮成组靠右，装不下时整组换到标题下一行，图标不落单；列头与列表头内容不得超出列表栏；自选批量管理的按钮独占标题下一行、行内可折行；收益率曲线入口独占标题下一行；选中的类目／分组芯片自动滚入可视区。
16. **如实文案**（S7 实机）：没有行情行的页面（资讯／预警／设置／诊断）上，状态条给工作区级行情状态——跟随市场列表，页面级失败优先，市场列表未定则如实说未知；一个已准入数据源都没启用时说「无可用数据源」。Chip 的资产下拉显示资产名（不在任何已加载列表里的资产才退回显示 id）。来源行的权限分类用页面语言的人话，没有对应措辞的码原样显示。自选详情的占位文案只在「列表回来了且确实为空」时说自选为空，没回来或取数失败时不下这个结论。
17. **样式块纪律**：`<style>` 里不写 `//` 行注释——浏览器把它连同下一条声明一起当坏声明丢掉（[V4-CSS-COMMENT] 钉住）。
18. **画布按盒子重新适配**（S7 实机 ⑰）：画布位图只在落笔那一刻按「盒子 × 像素比（封顶 2）」定尺寸，之后不会自己变。视图尺寸变了（同一布局档内拖侧栏、拖窗口高度——档没换不整页重渲）或像素比变了（换屏幕、页面缩放——盒子可能不变），已画的画布必须按新值重画，不许被 CSS 拉伸（横向压扁／发虚）。尺寸由根节点的 ResizeObserver 兜（回调里逐张比对位图与当前盒子，对不上的重画）；像素比由一条按当前像素比挂的分辨率媒体查询兜（变了就重适配并按新值换一条；旧的即便还没被回收、再报也不理会，监听不叠加）。盒子没变的画布不重画，没有布局盒的（视图收起）不画。每张画布登记最近一次的绘制闭包——新增绘制路径一律经 `drawWhenLaidOut`，直接调 `drawXxx` 的那张图改尺寸后会被拉伸或被旧数据覆盖（[V4-RESIZE-REFIT] VM、[V4-BR-RESIZE] 真实 Chromium）。

19. **码先过词典再上屏**（S7 实机 ⑱⑲⑳㉑㉒）：凡由引擎码拼出来的展示文字——错误码、门结论、能力标签、规则类型、交易状态、检索原因、质量／时效、权利分类、国家——一律经「码 → 词典键 → 人话」，词典没有词条的码照原样显示（不吞、不猜、不出空位）。词条键名跟契约的码走，引擎改了码名要同步改键（预警类型的词条曾停在 V3 的 `at_cross_up`，V4 的 `price_cross_up` 对不上）。引擎取值与词典键写法不同的，在取词函数里归一（交易状态：引擎 `break`／`pre-market`／`post-market` → `ms_lunch`／`ms_pre`／`ms_post`）。**夹具里的取值必须是引擎真实取值**（夹具曾喂 V3 的 `pre`，用例因此一直是绿的）；新增一族码时逐族对照引擎取值表再写用例（[V4-CAP-LABEL]、[V4-ALERT-TYPE-WORDING]、[V4-MS-WORDING]、[V4-NS-REASON]）。熔断状态同理：引擎取值带连字符（`half-open`、`frozen-auth`…），词条键用下划线，取词时归一；对照取值曾写成下划线，半开和冻结都显示成「正常」（S8，[V4-DIAG-CIRCUIT]）。

21. **事件预警弹层**（S8 对抗审查）：事件下拉的占位项（清单没到／窗口内没有）必须显式 `value=""`——真实 DOM 里没设 `value` 的 `<option>` 取值等于它的文字，必填门会把它当成「已选事件」，提交出一条事件名叫「加载中…」的死规则（离线夹具的假节点取值恒为空串，复现不出来；夹具已按真实行为更正）。必填门只认日历里真有的事件（或从铃铛带进来的那一个）；清单没到、窗口内没有、没选，各说各的。日历帧到达后开着的弹层就地补填选项并保住已选的那一个，弹层关闭时撤掉这个回调。带事件进来的入口（日历行的铃铛）类型必须落在事件预警上——否则提交出的是对首个资产现价的价格规则。

22. **输入法**（S8 对抗审查）：组合输入中的按键归输入法——文档级快捷键（含 `Escape`）对 `isComposing` 或 `keyCode === 229`（Safari 式收尾键）的按键一律放过；搜索框组合中的回车是上屏，不检索。整页重渲本来就让着组合中的输入框（`render` 的组合期推迟），这一条补的是文档级监听那一路。

23. **写动作单飞**（S8 对抗审查）：建规则不幂等——回执没回来之前重复点「创建规则」只发一次 `alert.create`，在途期间按钮禁用；失败时表单原值保留、按钮恢复。

24. **诊断页全页人话**（S8 修复环 1e）：模块状态、引擎角色与状态及其原因、路由（能力名与数据源名都走词典）、请求计数、平台与端点形态、挂载诊断计数、挂载说明行（`module=`／`engine=`／`engine-dir=`／`engine-load-failed`／`triggers=`／`diag k×v`）一律走词典；词典没收录的码**原样显示**（与规则 16 同一口径——新码上线不至于露出空位）。与结构化行重复的说明行（模块、引擎、计数）在结构化字段存在时不再显示第二遍；结构化字段缺失（旧挂载）时说明行照常显示，不丢信息。挂载计数的配置项键（`market_*`）显示为「配置项 ×」。

20. **价签列不叠字**（S7 实机 ㉕）：主图右侧价签列里，末价标签占着的纵向范围内不画刻度文字（网格线照画）；标签位置只算一次，刻度避让与标签落笔共用同一个值（`drawMainChart` 的 `priceTagTop`）。蜡烛图没有末价标签，不受影响。画布内部的文字叠压不在 DOM 量尺范围内——改动图表绘制后要用内置浏览器看一遍窄栏详情与宏观详情的真实截图（[V4-CHART-TICK-TAG]）。

## 8. 契约 B · V4 文件命名空间（挂载 ↔ 主进程域 ↔ 浮层）

全部在运行目录（`deps.runtimeDir`，生产＝`ZUSAGE_PLUGIN_RUNTIME` 或 `~/.zcode/zcode-token-usage-statusbar`），与 V3 文件（`market-config.json` / `market-status.json` / `market-credential-request.json` / `market-credential-ack.json` / `<dataPath>/market/credential.json`）**互不相干**：不读、不写、不删除。

| 文件 | 写入方 | 说明 |
|---|---|---|
| `market-v4-config.json` | 挂载（`settings.update` 等动作）、主进程域（`market-config-set/reset`） | 下述 schema；两个写入方共用一把锁 |
| `market-v4-config.json.lock` | 同上 | `{pid, token, createdAt}`，独占创建；残留回收规则与 V3 相同（pid 已死或租约超期才删，删前双 stat 核 inode） |
| `market-v4-status.json` | 挂载 | 只读给主进程域；节流 ≥1 秒 |
| `market-v4-credential-request.json` | 主进程域（`market-credential-write`） | 0600 原子写 `{id, action:"set"\|"clear", providerId, ts, token?}`；挂载消费即删；TTL 10 分钟。主进程每笔都用新 id、从不删请求文件（只删 ack），所以同一 id 被读到第二次只可能是上次删除失败的残留：只补删、不重复执行，明文 Token 不滞留运行目录（S8） |
| `market-v4-credential-ack.json` | 挂载 | `{id, ok, error?}` |
| `<dataPath>/market-v4/credentials.json` | 挂载 | 0600；`{ "version": 4, "providers": { "<providerId>": "<token>" } }`；落盘事务与 V3 单槽凭据文件同款（wx 临时文件、lstat 校验、chmod 0600、回读校验） |

**`market-v4-config.json`**（`schema:"raxbox.market.config/4"`, `version:4`；`version` 不是 4 → 整份按默认；未知顶层键原样保留）：

```jsonc
{
  "schema": "raxbox.market.config/4",
  "version": 4,
  "market_enabled": false,
  "market_nav_enabled": true,
  "market_chip_enabled": true,
  "market_chip_instrument": "commodity:spot:XAUUSD",
  "market_chip_mode": "detail",                 // fixed|compact|detail|rotate|hidden
  "market_color_mode": "cn",                     // cn|intl
  "market_refresh_base_seconds": 30,             // 30–120
  "market_providers": { "<providerId>": { "enabled": true } },
  "market_provider_consents": { "<providerId>": { "admission": "APPROVED", "at": 0 } },
  "market_routes": { "<capability>": ["<providerId>"] },
  "market_instruments_custom": [ { "id": "…", "name": "…" | { "zh": "…", "en": "…" },
                                  "providerSymbols": { "<providerId>": "<symbol>" },
                                  "exchange": "…" } ],   // currency / timezone 可选：缺省由引擎按市场事实补（§4 instrument.custom.add，2026-12-12 起）
  "market_watchlist": {
    "version": 4, "revision": 0,
    "groups": [ { "id": "indices", "name": "指数", "builtin": true } ],   // 只存用户组；系统组 all 隐含
    "items": [ "commodity:spot:XAUUSD" ],                                 // ≤200，手动序
    "highFreq": [ "commodity:spot:XAUUSD" ],                              // ≤12，⊂ items
    "memberships": { "indices": [ "index:SSE:000001" ] }                   // 组 id → 成员 id
  },
  "market_alerts": { "enabled": false, "quietStart": "23:00", "quietEnd": "06:00",
                     "defaultCooldownMin": 15, "petNotifyEnabled": false, "rules": [] },
  "market_bookmarks": { "news": [ { "id": "…", "providerId": "…", "url": "…", "at": 0 } ],
                        "events": [ { "id": "…", "at": 0 } ] }
}
```

- 首次启动（文件不存在）自选为**精选预设**：`items` 8 项（XAUUSD、XAGUSD、上证指数、恒生指数、标普500、美元/日元、比特币、美债10Y），`highFreq:[XAUUSD]`，内置组 `indices`（上证/恒生/标普）、`metals`（黄金/白银）、`crypto`（比特币）——`builtin:true` 的组视图按 id 出双语名，用户改名后以 `name` 为准。不迁移旧自选。
- 凭据与配置/状态文件互斥：任何文件不得出现 token。

**`market-v4-status.json`**（`schema:"raxbox.market.status/4"`）：

```jsonc
{ "schema": "raxbox.market.status/4", "version": 4, "updatedAt": 0, "pid": 0, "generation": 0, "configRevision": 0,
  "module": { "enabled": false, "state": "disabled", "reason": "" },
  "engine": { "role": "none", "status": "disabled", "reason": "", "generation": 0 },
  "platform": "darwin",
  "providers": [ { "id": "sina", "admission": "APPROVED", "enabled": true, "credentialSet": false,
                   "registered": true, "gateReason": null } ],
  "credentialSet": { "<providerId>": false },          // 顶层为准；providers[].credentialSet 只是同一值的逐源视图
  "chip": { "text": null, "tooltip": null, "mode": "detail", "enabled": true, "at": 0, "takeover": false } | null,   // null＝芯片未启用（模块关 / 芯片关 / hidden 档）
  "limits": { "watchlistMax": 200, "highFreqMax": 12 } }
```

**主进程域动作名不变**（`inject-main.cjs` 是冷文件，分发层不动）：`market-config-get` → `{ok, config, exists, corrupt, status, statusAt, statusAlive, mountError}`；`market-config-set`（`patch` 浅校验：未知键整体拒绝；`market_providers` 的源 id 以 16 条登记为准；`market_watchlist` 整键透传、`revision` 锁内 +1、丢弃客户端 revision；启用源的同事务写同意记录）；`market-config-reset`；`market-credential-write`（`credential = {action, providerId, token?}`）；`open-ext-view`（`viewId:"market"`）。

**浮层消费面**：`state.marketSettings = { config, status, statusAt, mountError, at }`。芯片渲染只读 `status.chip.{text,tooltip,enabled,takeover}` 与 `status.module.enabled`；`takeover:true` 表示预警临时接管文案（中性色、三角不变）。渲染端对新字段一律判空（热文件可能先于冷文件部署）。

### 8.1 配置归一规则（挂载与主进程域两侧必须一致，由同一组跨层用例描述）

- 判别：文件不存在 / JSON 损坏 / 非对象 / `version !== 4` → **整份默认**（`schema` 键只写不强制读）。单键非法只回该键默认并记诊断，其余键不受影响；未知顶层键写回时原样保留、不回显。
- 标量键：`market_enabled`(bool，缺省 `false`，非法按关) · `market_nav_enabled`(缺省 `true`) · `market_chip_enabled`(缺省 `true`) · `market_chip_instrument`(ID 形状 `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`，缺省 `commodity:spot:XAUUSD`) · `market_chip_mode`(`fixed|compact|detail|rotate|hidden`，缺省 `detail`；`events` 降级为 `fixed` 并记诊断。`rotate`＝轮播档：芯片按自选顺序每 10 秒换一个已关注资产（标准文案），自选为空时只显 `market_chip_instrument`；常热集合只保温 32 项窗口（每 16 步后移），换台不重订；预警接管期间不换台；退出轮播档即停表，其余档没有轮播定时器) · `market_color_mode`(`cn|intl`，缺省 `cn`) · `market_refresh_base_seconds`(钳 30–120，缺省 30)。
- `market_providers`：`{<id>:{enabled:boolean}}`，只认 16 条登记内的 id；缺失的 id 取 `PROVIDER_DEFAULTS`（10 个免 key 源 `true`，`tickflow`/`finnhub`/`jin10`/`hithink` 与 BLOCKED 源 `false`）；未知 id 忽略。
- `market_provider_consents`：`{<id>:{admission:非空 string ≤16, at:正有限数}}`，只认登记内 id；非法项忽略并记诊断。
- `market_routes`：`{<capability>:[providerId …]}`，能力名须在引擎 13 个能力内，数组 ≤8 个字符串；其余忽略。数组里出现非字符串 → **该能力键整键忽略**（不猜测意图），并记诊断 `value:<capability>`。
- `market_instruments_custom`：数组 ≤100，元素为对象（逐条形态由引擎 `mktRegisterCustomInstruments` 在应用时裁决，非法条目丢弃并计数）。
- `market_watchlist`：`{version:4, revision:int≥0, items:[≤200 个 ID], highFreq:[≤12，⊂ items], groups:[≤24 个 {id,name,builtin?}], memberships:{<groupId>:[⊂ items]}}`。
  - **键缺失**（首次启动）→ 精选预设；**键存在但结构非法** → **空自选**＋诊断（绝不静默换成预设覆盖用户数据）。`revision` 缺失/非法 → 0。
  - groupId 形状 `^[a-z0-9][a-z0-9_-]{0,31}$`，保留字 `all` / `__proto__` / `constructor` / `prototype` 不可用；组名去首尾空白、≤32 字符（视图新建／改名入口按 §4 收 1–18）；悬空的 memberships / highFreq（不在 items 里）丢弃；成员不在 items 里丢弃。
  - 「结构非法」的判定粒度＝`market_watchlist` **键存在但值不是对象**（`null`、字符串、数组、数字都算）→ 空自选；只有**键缺失**才是首次启动预设。各子键（`items` 等）各自非法时只把该子键回空并记诊断，其余子键保留。
- `market_alerts`：`{enabled:bool=false, quietStart/quietEnd:"HH:mm"(缺省 23:00 / 06:00), defaultCooldownMin:1–1440=15, petNotifyEnabled:bool=false, rules:array ≤50}`（规则逐条形态由预警引擎 `normRule` 在应用时裁决）。
- `market_bookmarks`：`{news:[≤200 {id, providerId, url?, at}], events:[≤200 {id, at}]}`，非法项忽略。
- 主进程域 `market-config-set` 的 patch 白名单：`market_enabled market_nav_enabled market_chip_enabled market_chip_instrument market_chip_mode market_color_mode market_refresh_base_seconds market_providers market_routes market_watchlist`；其余键（预警规则、书签、自定义资产、同意记录）**不开放给面板直写**，出现即整体 `invalid-input`。回显 `config` 至少含上述白名单键与 `market_provider_consents`，取值与挂载 `normalizeMarketConfig` 同口径（锁契约 `tests/helpers/market-config-lock-contract.cjs` 与 `tests/market-settings-roundtrip.test.cjs` 锁定）。

**浮层消费面**：`state.marketSettings = { config, status, statusAt, mountError, at }`。芯片渲染只读 `status.chip.{text,tooltip,enabled,takeover}` 与 `status.module.enabled`；`takeover:true` 表示预警临时接管文案（中性色、三角不变）。渲染端对新字段一律判空（热文件可能先于冷文件部署）。

## 9. 主题适配（视图侧唯一取色口径）

视图 CSS 只用语义层变量；语义层在**唯一一处**映射到桥给的宿主变量，回退值＝S1 实采宿主值（`s1/host-theme.json`、冻结合同 token_diff）：

| 语义位 | 宿主来源 | 深色回退 | 浅色回退 |
|---|---|---|---|
| `--mkt-bg` | `--color-background-primary` | `#161616` | `#f8f8f8` |
| `--mkt-hover` | `--color-background-ghost` | `#ffffff0d` | `#0d0d0d0d` |
| `--mkt-fg` | `--color-text-primary` | `oklch(97% 0 0)` | `#171717` |
| `--mkt-muted` | `--color-text-secondary` | `#d4d4d499` | `#171717b3` |
| `--mkt-border` | `--color-border-primary` | `#ffffff1a` | `#0d0d0d1a` |
| `--mkt-accent` | `--color-background-inverse` | `#ffffff` | `#000000` |
| `--mkt-on-accent` | `--color-text-inverse` | `#000000` | `#ffffff` |
| `--mkt-warn` | `--color-text-warning` | `#ff8a30` | `#e07b00` |
| `--mkt-panel` | （桥不暴露） | `#2b2b2b` | `#ffffff` |
| `--mkt-selected` | （桥不暴露） | `#ffffff1a` | `#f0f0f0` |
| `--mkt-blue` | （桥不暴露，focus ring） | `#4099ff` | `#0b7fff` |
| `--mkt-rise` / `--mkt-fall` | 设计语义色（宿主无涨跌色；`data-colormode="intl"` 交换） | `#e67c7e` / `#64bc99` | `#c74f52` / `#178463` |
| `--mkt-gold` / `--mkt-grid` | 设计语义色 | `#c7a25f` / `#ffffff14` | `#b18b38` / `#0d0d0d14` |

`--ui-font-size` 取 `hostContext.styles.variables["--font-text-md-size"]`（缺省 14px）；`data-theme` 取 `hostContext.theme`。`hostContext.styles.variables` 里的全部键原样 `setProperty` 到 `documentElement`，不 leak 到别处。
