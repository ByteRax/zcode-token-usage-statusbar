# RaxBox Market V4.0 · Native Market Workspace 架构与契约规格

> **状态：V4.0 LOCAL_ONLY 实施冻结（2026-12-09，基线 `5366c4f2`）。**
> **实施修订（2026-12-09，S2 数据源实测后）：** V4-03 / V4-04 按「引擎真实传输 + 生产 UA + 生产超时上限」的实测结果更正——设计冻结稿里「8 个适配器」「frankfurter 为 ECB 官方 MIT」「bls 公开免 key」「目录 115 项」与事实不符，以下表内文字为准；被否决的路径与证据见运行现场 `s2/V4-CONTRACT-CHANGELOG.md` 与 `s2/wire-samples/`。
> 本规格定义 Market V4.0 破坏性升级契约。非行情模块及既有非行情用户数据保持完全兼容；行情模块采用独立 V4 命名空间与 schema，**不迁移、不读取、不自动删除**旧版 `market-config.json`、`market-status.json`、`<dataPath>/market/credential.json` 与旧自选。

## 1. V4 架构决策记录（ADR V4-01 – V4-10）

| 编号 | 决策 | 要点 |
|---|---|---|
| V4-01 | 独立 V4 配置与状态命名空间 | 运行目录改用 `market-v4-config.json`（`schema:"raxbox.market.config/4"`, `version:4`）、`market-v4-config.json.lock`、`market-v4-status.json`、`market-v4-credential-request.json`、`market-v4-credential-ack.json`；扩展数据目录改用 `<dataPath>/market-v4/credentials.json`（0600，按 providerId 分桶）。旧文件保留原处不迁移不删除。 |
| V4-02 | NO_MCP 彻底收口 | `market_mcp.py` 与 `.mcp.json` market 入口保持退役；网关协议升至 `v=2` 并移除 `mcp` 角色（仅保留 `peer`）；`usage_mcp.py` 与其他 MCP 零改动。**2026-12-12 更正**：`jin10` 解禁——`NO_MCP` 约束网关协议，不约束上游接口形态；真实 Token 冒烟通过后登记为 `APPROVED + needsCredential`、默认关（数据契约 §6「金十解禁」）。 |
| V4-03 | 主动数据源扩展（技术与权利分离） | 准入登记表 16 条，按证据分三档。**免 key 且经引擎真实传输（缺省 UA、生产 5 秒上限）实测通过 → APPROVED、默认开启 7 个新增源**：`coingecko`（公开档 + 可选 Demo key）、`coinbase`（USD 现货 OHLC）、`frankfurter`（承载 ECB 每日参考汇率的社区 API，**非** ECB 官方）、`ustreasury`（美国财政部国债票面收益率曲线年度 CSV，一个文件覆盖 14 个期限、同观察日；联邦政府职务作品公有领域）、`fred`（公开图表端点免 key + 官方 API 需 key；该端点按 UA 放行，引擎以带项目地址的诚实标识通过，不伪装 curl / python / 浏览器）、`fednews`（美联储官方新闻稿 RSS）、`builtin-calendar`（内置央行会议日程，零网络）。**官方规范已核、无凭据未做线上实测 → APPROVED + needsCredential、默认关闭**：`tickflow`、`finnhub`、`jin10`（2026-12-12 更正：原列 BLOCKED 的理由「上游 MCP-only 退役」不成立——NO_MCP 约束的是网关协议，金十由适配器自己讲 MCP；用户自备 Token 实测通过后解禁，条款原文未归档、真实日额度未查证，缓存按最严）、`hithink`（2026-12-12 接入：同花顺金融数据官方 REST，用户自备 API Key；官方契约已核、只做过无 Key 探测，带 Key 的数据路径未实测，条款与额度未取得，缓存按最严，**准入决定待维护者复核**——数据契约 §6.5；补上 A 股个股 / ETF / 指数的名称检索与带复权日线、沪深京新股日历、A 股栏目快讯）。**接口无法核实或被上游拒绝 → BLOCKED**：`bls`（403 Akamai）、`twelvedata`（无机器可读规格）。保留 `sina`/`tencent`/`eastmoney` 但不扩大其抓取面。每个源在 `market_providers` 之外还须有同意记录（`market_provider_consents`，三道门）才登记。 |
| V4-04 | 精选跨资产目录与动态搜索 | 内置目录由 37 项扩至 126 项（覆盖股指/股票/ETF/商品/期货/外汇/加密/宏观收益率 19 项），明确区分目录可用与报价可用，严守 `assetType:market:symbol` 唯一身份与 USD≠USDT、spot≠continuous 等价性规则；支持分页本地检索与能力门控在线搜索。 |
| V4-05 | 跨层投影与单飞/缓存铁律 | `quote.batch` 逐资产透传独立 `source/timing/quality/error`（R02）；详情页 `data+error` 并存时保留保底报价与 stale 标示（R03）；视图缓存改有界内存 LRU（≤128KB），键绑定 `section|asset|range|period|filters|configRevision|providerEpoch|consentEpoch`，禁止未授权跨会话 `localStorage` 持久化行情（R04）；请求按 `queryKey+sequence+generation` 防乱序（R05）。 |
| V4-06 | 排程 32 分片与按页按周期刷新 | 排程 `collectDue` 对 `quote.batch` 按 32 项分片（R09）；`service.refresh` 支持 `chip/watchlist/quote/calendar/news/macro`，日K/周K/月K 刷新不发隐藏分时请求（R08）；需求按视图可见性与短租约管理，隐藏态停止图表与资讯采集。 |
| V4-07 | 专业图表与纯函数指标库 | `src/market/core/05-indicators.cjs` 实现周/月 K 交易日聚合（含 `partial` 标记）与 SMA/EMA/BOLL(总体标准差)/MACD/RSI(Wilder 14)/KDJ(RSV9, K/D=50, 零区间=50) 纯函数、区间统计与同口径归一化对比；视图全用高分屏 Canvas 2D 绘制主图/副图/sparkline，图标用 `createElementNS` 零内联 `<svg>`，UI 棘轮零新增违规。 |
| V4-08 | 经验证交易时钟与动态日历 TTL | `src/market/core/06-trading-clock.cjs` 基于 IANA 时区 `Intl.DateTimeFormat` 实现 DST 感知交易时钟（SSE/SZSE/HKEX/US/LSE/TSE/CRYPTO，含午休/法定节假日/早收盘；未知交易所诚实返回 `unknown`），与报价新鲜度两维独立（R12）；日历采用事件临近动态 TTL（远期 6h、1–6h 15min、10–60min 3min、临近 ≤10min 30s 短窗上限 10min，R11）。 |
| V4-09 | 预警状态机与低干扰联动 | `src/market/core/07-alerts.cjs` 实现 `DISABLED→ARMING→ARMED→TRIGGERED→COOLDOWN→ARMED` 状态机，断网/换源/代际变更/stale 退回 `ARMING` 建基线；默认关闭，上限 50 规则、15min 默认冷却、5/min 全局速率上限、静默窗只记历史不弹窗、`(ruleId,revision,episode)` 去重。Chip 保持中性三角，宠物联动默认关闭且仅 opt-in。 |
| V4-10 | 平台安全与短路径候选 | POSIX 长路径自动回退当前用户 `0700` 私有短目录（校验 UID/mode/非 symlink/身份 hash/随机 auth/原子 bind）；Windows Named Pipe 具备候选实现但无实机 ACL 验证前 fail-closed 禁用（G11 BLOCKED）。冷文件严禁冒充热部署。 |

> **实施修正（2026-12-12，随同花顺接入）：** ① `search.instruments` 的 `online` 块由挂载归一成桥契约形状 `{status, query?, reason?, items, sources}`——引擎给的是 `sources[].items[]`、条目只有单数 `providerSymbol`，而视图读 `items[]` 并把条目的 `providerSymbols` 对象回传给 `instrument.custom.add`；挂载此前原样透传引擎形状，线上在线候选从不渲染（视图用例的夹具是另一种形状，所以一直是绿的）。多源给出同一 `candidateId` 并成一行、符号合并；视图只在首段画在线段（在线检索不分页），`skipped` / 模块关闭不提示、没有可用在线源才提示「未开放」。② 自定义资产的币种 / 时区不再由挂载写死 `USD` / `UTC`：落盘条目只有 `id` / `name` / `providerSymbols`，由引擎按 ID 的市场命名空间补事实（沪深京、中证指数与同花顺板块 → CNY + Asia/Shanghai，HKEX → HKD + Asia/Hong_Kong，US → USD + America/New_York；不在表里的市场不猜：币种 null、时区 UTC）。对美股自定义资产只有时区一处变化（UTC → 纽约时间），其余都是更正：沪深京 / 港股自定义资产的币种由美元改为当地货币；现货加密（`crypto:spot:*`）维持 USD / UTC 不变。细则见桥契约 §4 / §8。

## 2. 独立 V4 配置 Schema（`market-v4-config.json`）

```json
{
  "schema": "raxbox.market.config/4",
  "version": 4,
  "market_enabled": false,
  "market_nav_enabled": true,
  "market_chip_enabled": true,
  "market_chip_instrument": "commodity:spot:XAUUSD",
  "market_chip_mode": "detail",
  "market_color_mode": "cn",
  "market_refresh_base_seconds": 30,
  "market_providers": {
    "sina": { "enabled": true },
    "tencent": { "enabled": true },
    "eastmoney": { "enabled": true },
    "coingecko": { "enabled": true },
    "coinbase": { "enabled": true },
    "frankfurter": { "enabled": true },
    "ustreasury": { "enabled": true },
    "fred": { "enabled": true },
    "fednews": { "enabled": true },
    "builtin-calendar": { "enabled": true },
    "tickflow": { "enabled": false },
    "finnhub": { "enabled": false },
    "jin10": { "enabled": false },
    "hithink": { "enabled": false }
  },
  "market_provider_consents": {},
  "market_routes": {},
  "market_instruments_custom": [],
  "market_watchlist": {
    "version": 4,
    "revision": 0,
    "groups": [
      { "id": "indices", "name": "指数", "builtin": true },
      { "id": "metals", "name": "贵金属", "builtin": true },
      { "id": "crypto", "name": "加密", "builtin": true }
    ],
    "items": [
      "commodity:spot:XAUUSD",
      "commodity:spot:XAGUSD",
      "index:SSE:000001",
      "index:HKEX:HSI",
      "index:US:SPX",
      "fx:USD:JPY",
      "crypto:spot:BTCUSD",
      "macro:US:DGS10"
    ],
    "highFreq": ["commodity:spot:XAUUSD"],
    "memberships": {
      "indices": ["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX"],
      "metals": ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD"],
      "crypto": ["crypto:spot:BTCUSD"]
    }
  },
  "market_alerts": {
    "enabled": false,
    "quietStart": "23:00",
    "quietEnd": "06:00",
    "defaultCooldownMin": 15,
    "petNotifyEnabled": false,
    "rules": []
  },
  "market_bookmarks": {
    "news": [],
    "events": []
  }
}
```

> **S3a 修订（2026-12-09）：** 自选容量 50 → **200 条 / 12 高频**（PRODUCT 建议，G13 性能场景同口径）；`groups` 只存用户组（系统组 `all` 隐含、不落盘），内置预设组带 `builtin:true` 供视图按 id 出双语名；新增 `market_instruments_custom`（用户经在线检索添加的自定义资产，只含标识符与显示名）。文件级 schema、状态文件与凭据请求/回执的逐字段定义见 `specs/market-v4-bridge-contract.md` §8（契约 B）。

## 3. 五一级页面与视图桥契约

- 一级页面：`market`、`watch`、`calendar`、`news`、`alerts`；次级页面：`settings`、`diagnostics`。
- 视图桥的**唯一依据**是 `specs/market-v4-bridge-contract.md`（契约 A：快照信封、各分节数据形状、动作白名单、错误码、采集需求与可见性、视图状态机硬规则；契约 B：V4 文件命名空间）。要点：`market_snapshot` 分节 `market`/`watch`/`detail`/`sparks`/`rail`/`calendar`/`news`/`alerts`/`macro`/`settings`/`diagnostics`（别名 `overview`→`market`、`watchlist`→`watch`、`quotes`→`detail`）；`market_action` 白名单见该文件 §4。
- 投影硬上限 ≤ 512KB，零凭据泄漏，文本全用 `textContent` 防 XSS。
- 界面细则（键盘、禁用原因、图表如实、语言、浮层焦点、列表头与列头、如实文案、样式块纪律）见 `specs/market-v4-bridge-contract.md` §7；实机验收用例：`tests/extension-view-market-geometry.test.cjs`（宽度×字号×DPR 矩阵与页面扫描）、`tests/extension-view-market-input.test.cjs`（真鼠标键盘回放）、`tests/extension-view-market-perf.test.cjs`（性能基线）。
