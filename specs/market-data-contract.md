# 市场行情中心 · 数据契约与数据源准入（分册）
> **【2026-12-10 · V4.0 取代说明】本文件是 V3.x 的规格与决策记录，保留作脉络。V4.0 起行情模块的权威规格是 `specs/market-v4-workspace.md`（产品范围、ADR V4-01…V4-10、V4 配置 schema）与 `specs/market-v4-bridge-contract.md`（视图桥契约 A／B）；本文件与它们冲突处一律以这两份为准。** 被取代的部分：§准入现状与登记表快照（V4 是 16 条三档，以 `src/market/providers/01-admission.cjs` 为准）、能力表里「仅金十声明」的行与 B 阶段冻结意图位（trading.clock／calendar.trading／macro.series 已实现）、`marketStatus` 恒 unknown、日历缓存键与 TTL、`calendar.economic` 的 range 参数（V4 用显式时间窗 fromMs／toMs，重要性／关键词筛选在视图本地）。CalendarEvent 的 id 规则与金十登记两处已就地更正。

> **状态：已实现（主干已合并、未发版；2026-12-06 随 V3.1 批次修订，ADR D17/D20/D23/D27/D30）。** 上位契约：`specs/market-center.md`（唯一真值，下称总纲）。
> 本文冻结**资产身份、类型、数据源 manifest 与准入**；引擎内部算法见 `specs/market-engine.md`。
> 改冻结接口必须同时改总纲、本文与契约测试，不一致以总纲为准。
>
> 准入现状（2026-12-07 更新）：**四源全 APPROVED，用户不能覆盖**。新浪、腾讯、东财是**维护者决定、没有供应方
> 书面许可**（§6 各节与 §6.0「准入决定记录」）；金十改**用户自备 Token 模式**准入（§6.4，登记表 `needsCredential`：
> 未设 Token 时登记门不放行、扩展状态文件按生效准入降回 BLOCKED）。登记表之外还有两道门：配置里 `enabled:true`
> （2026-12-07 起已准入三源**默认开启**，金十仍默认关、设 Token 后显式开启一次；文件显式值覆盖默认，ADR D32），
> 且同意记录 `market_provider_consents` **有记录时**须与该源当前登记状态匹配（第三道，ADR D27，2026-12-07 修订：
> 记录缺失的 APPROVED 源随默认开启放行；有记录不符仍 fail-closed，需重新确认），才会被登记、才会发请求。
> 没有已登记的源时路由链为空，一切 query 返回 `unavailable`（不发请求）。Mock 只用于测试。

## 1. 能力集合与 `MarketQuery` 参数白名单

`MarketQuery {capability, instrumentId?, params, qualityRequirement?, requestId}`。
`instrumentId` 必须命中资产目录（§2），未命中 → `unsupported`（不发请求）。`requestId` 是调用方生成
的有界字符串（≤ 64，字符集 `[0-9A-Za-z._-]`），用于 SingleFlight 与日志关联。所有能力只收白名单参数，
未列字段一律拒绝（`invalid_data`）；不把任意 URL / 工具名传给 provider。

| 能力 | 阶段 | params 白名单 | 上限与约束 |
|---|---|---|---|
| `instrument.search` | A（本地） | `keyword?:string[1,64]`、`market?:enum`、`limit?:int[1,50]` | A 阶段只查本地资产目录，不出网；无 provider 声明。`keyword` 省略或为空 = 不按关键字过滤，列出目录（仍受 `market` 与 `limit` 约束，`limit` 缺省 20）；自选页的「添加资产」目录与 MCP `market_list_instruments` 都靠这一条 |
| `quote.latest` | A | 无附加参数 | 单资产 |
| `quote.batch` | A | `instrumentIds:string[1,32]` | ≤ 32 个/次；**批处理规划器按源拆分**（2026-12-06 修订，ADR D20，取代「由声明批量的源单请求完成」的旧口径）：规划器把输入 ids 按「声明 `quote.batch` 且覆盖该资产」的源分组，每组一次批量请求（仍受并发闸/预算/熔断约束），某源组失败只让该组走下一候选，不拖垮其它组；单项-only 的候选可在并发预算内有限 fanout。结果按输入**首次出现顺序**逐项信封 `{instrumentId, quote\|null, error\|null, source, timing, quality}`（单项失败只失败该项，`quote` 为 null）；`quote.latest` 的 `data` 是报价对象本身（形状见下表）。消费方（挂载层投影）要拆开信封，不能把信封当报价用（2026-12-05 实机：没拆，总览六张卡价格全是「—」；MC-EXT-15 / MC-VIEW-23 锁定）。整批输入 schema 非法才整批拒绝；未知 id 不影响其它合法 id。混合例子：XAU+USDCNH+SPX（新浪无 SPX、腾讯无 USDCNH）→ 新浪批 2 项 + 腾讯批 1 项，共 2 次 HTTP，不是 1 源拒绝也不是 3 次单请求 |
| `chart.intraday` | A | `range:enum("1h","4h","1d")`、`points?:int[60,480]` | 分时价格序列，**不是 K 线**（D09）；`1d` 指当日分时，真实日 K 见下行 `chart.ohlc` |
| `chart.sparkline` | A | `range:enum("1h","4h","1d")`、`buckets:int[12,120]` | 由**同一数据源**的 `chart.intraday` 结果降采样，无独立源链、不跨源拼接（D09）；缓存与 last-good 里存完整的分时点，降采样只在出口 |
| `calendar.economic` | A | `range:enum("today","tomorrow","week")`、`minImportance?:int[1,5]`、`keyword?:string[0,32]` | 仅金十声明；空结果见 §8 合法空 |
| `news.feed` | A | `cursor?:opaque[0,64]`、`limit?:int[1,50]` | 游标绑定 provider（§8）（历史注：MCP `market_news` 曾取每页 ≤ 50，总纲 §6；服务已移除）。`limit` 生效：东财按 `limit` 取页（上游 `pageSize=limit`，2026-12-05 实测 5 / 20 / 50 条各如数，游标是本页末条）；服务层兜底——源多给了才裁，裁过即 `hasMore:false`、不记游标、警告 `limit-trimmed`（MC-SVC-48） |
| `news.search` | A | `keyword:string[1,32]`、`range?:enum("24h","week")`、`cursor?` | 仅金十声明；未实现搜索时按 PRODUCT 标「仅本地缓存」。`range` 是本地过滤（金十 `search_flash` 没有时间参数）：按 `publishedAt` 相对抓取时刻过滤，没有发布时间的条目保留 |
| `chart.ohlc` | A·**数据侧**（2026-12-05 起引擎可答；视图暂不消费，2026-12-09 修订：MCP 消费方已移除） | `limit?:int[1,320]`（缺省 120） | 日线，`interval` 恒 `1d`、`adjustment` 恒 `none`（只有指数）；腾讯为主（A 股 / 港股 / 美股指数），新浪为辅（A 股指数）；两家都不给的品种（黄金、外汇、日经等）→ `unavailable` 零请求；不参与调度，按需查询；缓存 10 分钟、键含 `limit`、独立缓存桶（32 条，不挤占分时）；序列守卫同分时（末根交易日距今超过 16 个自然日 → `invalid_data/stale-time`，末根在未来 → `future-time`，不当活数据给出去）；上游多给的行只留末尾 `limit` 根 |
| `calendar.trading` | **B（仅冻结意图）** | B 阶段另冻 | 交易时钟须经验证节假日 / 午休 / DST |
| `macro.series` `fundamental.snapshot` `stream.quote` | 更晚 | 不冻结 | 仅保留枚举位 |

## 2. 资产目录（A 阶段登记表）

ID 规则 `assetType:market:symbol`（期货连续合约追加 `:continuous` 段）。`providerSymbols` 只列**已核过
字段序**的符号；未核实的映射不得进表，也不得路由（fail-closed）。金十列来自参考实现的代码表，未经真实 `tools/list` 校准；金十准入前这些映射一律按未确认处理。默认自选 6 个标 ◆，WTI 为可添加候选标 △。

2026-12-05 扩充（联网实测后登记，共 37 项；原始样本见维护者运行现场 `probe-20261205.log` / `probe2-20261205.log`）：新增恒生科技、国企指数、科创50、中证500、美铜连续（△）；钯金补两家；黄金 / 白银 / 铂金 / 三只能源与 8 个货币对补腾讯为第二来源；A 股 6 只指数补新浪为第二来源。**未登记的候选**：美元指数（新浪 `DINIW` 有值，但 `[3]` / `[5]` 哪个是昨收、哪个是今开无法核实）、VIX（腾讯 `usVIX` 停在 2026-11-27 且高低为 0）、`int_` 全球指数（只有名称 / 现价 / 涨跌，无时间戳）、DAX / CAC / KOSPI / ASX200 / Bovespa（两家都取不到）、离岸人民币的腾讯代码（`whUSDCNH` 不返回）。顺带更正：美元/瑞郎的新浪代码此前写成 `fx_suschf`（上游返回空串，该品种在新浪一直取不到），正确是 `fx_susdchf`。

| id | symbol | 名称（中/英） | exchange | timezone | currency | quoteUnit | kind | providerSymbols（sina / tencent / jin10） |
|---|---|---|---|---|---|---|---|---|
| ◆ commodity:spot:XAUUSD | XAUUSD | 现货黄金 / Spot Gold | OTC | UTC | USD | USD/oz | `hf_XAU` / `hf_XAU` / `XAUUSD` |
| ◆ commodity:spot:XAGUSD | XAGUSD | 现货白银 / Spot Silver | OTC | UTC | USD | USD/oz | `hf_XAG` / `hf_XAG` / `XAGUSD` |
| commodity:spot:XPTUSD | XPTUSD | 现货铂金 / Spot Platinum | OTC | UTC | USD | USD/oz | `hf_XPT` / `hf_XPT` / `XPTUSD` |
| commodity:spot:XPDUSD | XPDUSD | 现货钯金 / Spot Palladium | OTC | UTC | USD | USD/oz | `hf_XPD` / `hf_XPD` / `XPDUSD` |
| commodity:spot:COPPER | COPPER | 现货铜 / Spot Copper | OTC | UTC | USD | 待核对 | spot | — / — / `COPPER` |
| △ futures:NYMEX:CL:continuous | CL | WTI 原油连续 / WTI Crude | NYMEX | America/New_York | USD | USD/bbl | `hf_CL` / `hf_CL` / `USOIL` |
| futures:ICE:BRN:continuous | BRN | 布伦特原油连续 / Brent | ICE | Europe/London | USD | USD/bbl | `hf_OIL` / `hf_OIL` / `UKOIL` |
| futures:NYMEX:NG:continuous | NG | 天然气连续 / Nat Gas | NYMEX | America/New_York | USD | USD/MMBtu | `hf_NG` / `hf_NG` / `NGAS` |
| △ futures:COMEX:HG:continuous | HG | 美铜连续 / COMEX Copper | COMEX | America/New_York | USD | USc/lb（待核对） | future_continuous | `hf_HG` / `hf_HG` / — |
| fx:EUR:USD | EURUSD | 欧元/美元 | OTC | UTC | USD | rate | `fx_seurusd` / `whEURUSD` / `EURUSD` |
| ◆ fx:USD:JPY | USDJPY | 美元/日元 | OTC | UTC | JPY | rate | `fx_susdjpy` / `whUSDJPY` / `USDJPY` |
| fx:GBP:USD | GBPUSD | 英镑/美元 | OTC | UTC | USD | rate | `fx_sgbpusd` / `whGBPUSD` / `GBPUSD` |
| ◆ fx:USD:CNH | USDCNH | 美元/离岸人民币 | OTC | UTC | CNH | rate | fx_pair | `fx_susdcnh` / — / `USDCNH` |
| fx:USD:CHF | USDCHF | 美元/瑞郎 | OTC | UTC | CHF | rate | `fx_susdchf` / `whUSDCHF` / `USDCHF` |
| fx:AUD:USD | AUDUSD | 澳元/美元 | OTC | UTC | USD | rate | `fx_saudusd` / `whAUDUSD` / `AUDUSD` |
| fx:USD:CAD | USDCAD | 美元/加元 | OTC | UTC | CAD | rate | `fx_susdcad` / `whUSDCAD` / `USDCAD` |
| fx:NZD:USD | NZDUSD | 纽元/美元 | OTC | UTC | USD | rate | `fx_snzdusd` / `whNZDUSD` / `NZDUSD` |
| fx:USD:HKD | USDHKD | 美元/港元 | OTC | UTC | HKD | rate | `fx_susdhkd` / `whUSDHKD` / `USDHKD` |
| ◆ index:SSE:000001 | 000001.SH | 上证指数 / SSE Composite | SSE | Asia/Shanghai | CNY | 点 | `sh000001` / `sh000001` / `000001` |
| index:CSI:000300 | 000300.SH | 沪深300 / CSI 300 | SSE | Asia/Shanghai | CNY | 点 | `sh000300` / `sh000300` / `000300` |
| index:CSI:000905 | 000905.SH | 中证500 / CSI 500 | SSE | Asia/Shanghai | CNY | 点 | index | `sh000905` / `sh000905` / — |
| index:SSE:000688 | 000688.SH | 科创50 / STAR 50 | SSE | Asia/Shanghai | CNY | 点 | index | `sh000688` / `sh000688` / — |
| index:SZSE:399001 | 399001.SZ | 深证成指 / SZSE Comp | SZSE | Asia/Shanghai | CNY | 点 | `sz399001` / `sz399001` / `399001` |
| index:SZSE:399006 | 399006.SZ | 创业板指 / ChiNext | SZSE | Asia/Shanghai | CNY | 点 | `sz399006` / `sz399006` / `399006` |
| ◆ index:HKEX:HSI | HSI | 恒生指数 / Hang Seng | HKEX | Asia/Hong_Kong | HKD | 点 | index | `rt_hkHSI` / `hkHSI` / `HSI` |
| index:HKEX:HSTECH | HSTECH | 恒生科技 / Hang Seng Tech | HKEX | Asia/Hong_Kong | HKD | 点 | index | `rt_hkHSTECH` / `hkHSTECH` / — |
| index:HKEX:HSCEI | HSCEI | 国企指数 / Hang Seng CEI | HKEX | Asia/Hong_Kong | HKD | 点 | index | `rt_hkHSCEI` / `hkHSCEI` / — |
| index:JP:N225 | N225 | 日经225 / Nikkei 225 | TSE | Asia/Tokyo | JPY | 点 | index | — / — / `N225` |
| index:US:DJI | DJI | 道琼斯 / Dow Jones | US | America/New_York | USD | 点 | index | — / `usDJI` / `DJI` |
| index:US:SPX | SPX | 标普500 / S&P 500 | US | America/New_York | USD | 点 | index | — / `usINX` / `SPX` |
| index:US:NDX | NDX | 纳斯达克100 / Nasdaq 100 | US | America/New_York | USD | 点 | index | — / `usNDX` / `NDX` |
| index:UK:FTSE | FTSE | 富时100 / FTSE 100 | LSE | Europe/London | GBp | 点 | index | — / — / `FTSE` |
| index:DE:GDAXI | GDAXI | 德国DAX / DAX | XETR | Europe/Berlin | EUR | 点 | index | — / — / `GDAXI` |
| index:FR:FCHI | FCHI | CAC40 | EURONEXT | Europe/Paris | EUR | 点 | index | — / — / `FCHI` |
| index:KR:KS11 | KS11 | 韩国KOSPI | KRX | Asia/Seoul | KRW | 点 | index | — / — / `KS11` |
| index:AU:AXJO | AXJO | 澳洲ASX200 | ASX | Australia/Sydney | AUD | 点 | index | — / — / `AXJO` |
| index:BR:BVSP | BVSP | 巴西Bovespa | B3 | America/Sao_Paulo | BRL | 点 | index | — / — / `BVSP` |

说明：
- 外汇 / 贵金属现货是 OTC，无集中交易所与交易时段；`timezone=UTC` 只用于**交易日归属**（`tradingDate` 按
  UTC 日切）。上游给的是北京时间戳，归一化时转 UTC epoch ms 后再算交易日。
- `commodity:spot:COPPER` 的 `quoteUnit`、`futures:COMEX:HG:continuous` 的 USc/lb 与 `index:UK:FTSE` 的 GBp（便士）口径未与上游逐字核对，
  登记为待核对项；核实前相关字段照常展示，`quality.warnings` 附 `unit-unverified`。

**为什么 `index:SSE:000001` 与 `equity:SZSE:000001` 是两个资产**：ID 第二段是市场命名空间，不是代码。
`000001` 在 SSE 是上证指数（点，CNY 计价的经济聚合量），在 SZSE 是平安银行（元，一家公司的股份）——
发行体、经济含义、量纲、交易时段全部不同。两个腾讯符号 `sh000001` 与 `sz000001` **都可达**（S0 探测
确认腾讯支持 A 股个股符号），所以绝不允许按「数字代码相同」猜映射：路由只认 `providerSymbols` 白名单。
`equity:SZSE:000001` 本身**不在 A 阶段目录**（个股属 B 的港美股切片），但等价性判定必须先挡住它。

**为什么期货连续合约与现货不互为回退**：`futures:NYMEX:CL:continuous` 与任何 `commodity:spot:*` 之间
有基差、到期展期与结算机制差异，连续合约自身跨合约月也有跳空；把WTI连续价当"现货黄金"或反之，是把两个
价格序列混成一个资产。同一 ID 内换源（如 CL 的新浪 `hf_CL` 与金十 `USOIL`，都是近月连续参考价）允许，
`quality.freshness` 照常计算且 `source.fallbackFrom` 如实记录。同理 USD≠USDT（crypto 属 B，assetType
不同即不等价）。

**等价性规则**（routing 判定的唯一依据）：
1. 只有同一 `instrumentId` 的结果可互相回退；跨 ID 一律不可（即使 symbol 相同）。
2. `assetType`、`market`、`currency`、`quoteUnit` 任一不同 → 不是同一资产。
3. `future_continuous` 与 `spot` 永不等价（规则 2 的推论，单列防呆）。
4. 补充字段（`fieldSources`）只能来自**同一资产**的另一 provider，逐字段带 provenance，否则保留缺失。
5. 复权（B 的 `OHLCBar.adjustment`）不同的序列不等价；A 阶段无 OHLC，不涉及。

## 3. 数据类型与口径

总纲 §4.1/§7 为准，这里逐字段冻结。**数值字段缺失、不可解析、非有限数一律 `null`，绝不伪造 0**；
`0` 只在上游真实返回 0 且该字段 0 合法时出现（如涨跌 0.00）。

### Quote
`{instrumentId, price, change, changePercent, open, high, low, previousClose, volume, currency, quoteUnit}`

| 字段 | 口径 |
|---|---|
| `price` | 现价；缺失 → `null`，无价不猜 |
| `change` / `changePercent` | **`changePercent` 是百分数**（-0.17 = 跌 0.17%），不是小数比例。计算：新浪 `hf_` 必须用 `[7]` 昨收（`[3]` 是卖价、随现价移动，误用会把 +2% 算成 -0.01%）；`fx_s` 只认 `[5]` 昨收（`[10]` 单位是「点」、`[11]` 大多是小数比率但日元给百分数，单位不统一，**两个字段禁用**）；`rt_`/腾讯 `qt` 优先上游涨跌字段（`qt[31]`/`qt[32]`），缺失由昨收自算。昨收缺失或 0 → 两值 `null` |
| `previousClose` | 自算用的昨收原值，保留供展示（新浪 `hf_[7]`、`fx_s[5]`、`rt_[3]`、`qt[4]`） |
| `open/high/low` | 上游有才有；`fx_s` 无今开 → `null`，不拿昨收顶替。新浪 `hf_` 今开是 `[8]`——`[3]` 是卖价：2026-12-05 连续取样，`[3]` 与现价恒差一个买卖价差、`[8]` 全天不变（此前把 `[3]` 当今开，界面上黄金等品种的今开其实是当时的卖价） |
| `volume` | 上游数值原样；单位由 manifest 按 market 声明（腾讯 A 股口径=手）；新浪报价无量 → `null` |
| `currency` / `quoteUnit` | 取自资产目录，不由 provider 填 |

### IntradayPoint（A 阶段分时的唯一类型）
`{timestamp: epochMsUTC, price, volume}`。**没有 open/high/low/close**——新浪分时与腾讯分时上游只有
逐分钟价，旧草案「现价填开高低收」是伪 K 线（工作包 R05，P0），禁止回归。腾讯 A 股 4 小时窗用 5 分钟
K 线的 `close`/`volume` 转成点序列（`price=close`，量真实），`quality.warnings` 附 `mixed-interval`。
**逐点有限性校验（2026-12-06 补，V3.1 P1-01）**：`price` 必须是有限数、`volume` 为 `null` 或有限数——
非有限的点在引擎出口组装处丢弃（`NaN`/`Infinity` 不进 `points`）；全无合法点的序列按 `invalid_data`
失败处理（不交付空壳序列冒充成功）。时间升序去重与「假时间不归一」沿用 OHLCBar 同款纪律。

### OHLCBar（数据侧已实现：指数日线，2026-12-05；界面属 B，2026-12-09 修订：MCP 消费方已移除）
`{timestamp, open, high, low, close, volume, adjustment, interval, session}`。A 阶段数据侧的取值约定：`timestamp` = 交易日的 UTC 零点（只表示日期，不是交易时刻；`tradingDate` 由服务层按市场时区另算）；`interval` 恒 `1d`、`session` 恒 `regular`、`adjustment` 恒 `none`（指数无复权，请求不带 qfq）；`volume` 单位：A 股 = 股（腾讯是手，×100，与新浪同日逐根核对一致）、港股 = 港元成交额、美股 = 股；任一价格缺失或非有限数的行丢弃，升序去重；假日期（如 `2026-02-30`）丢弃——`Date.UTC` 会把它悄悄滚成别的日子；成交量为负 → `null`（不是真数据）。`providerTimestamp` = 末根交易日的 UTC 零点（只表示日期；只来自上游时间字段，不拿取数时刻冒充），`freshness` 恒 `live`——序列已死（末根距今超过 16 个自然日）在提供方就被 `stale-time` 拒掉，走回退或 last-good。腾讯行序是 `[日期, 开, 收, 高, 低, 量]`（第 2 位是收盘）。`adjustment`
（`none|front|back`）必填——腾讯日K默认 qfq、金十未知，混用即错。不伪造 OHLC/volume；按时序排序去重，
不跨缺口连线，不跨 provider 无证明拼接；没有对应范围 → `unavailable` 或 `partial`。

### CalendarEvent
`{id, sourceId, scheduledAt, timezone, title, importance, actual, forecast, previous, unit, status, affect, updatedAt}`

- `id`：（V4 更正，2026-12-10）引擎不编 id——上游没给字符串 id（≤160）或时间的行直接丢弃。同一事件重新拉到时上游给的是同一个 id；同 id 多行（同一源重复给，或多个源共用一套稳定 id）按信息量取行，不按先到先得：状态 `revised`＞`released`＞`awaiting`＞`scheduled` → 实际／预期／前值齐不齐 → `updatedAt` 新旧（`services/05-facade.cjs`）。字段另增 `allDay`／`timeVerified`／`country`／`currency`／`titleEn`／`scopeNote`／`tentative`，形状以 `specs/market-v4-bridge-contract.md` 为准。
- `importance`：金十 `star` 1–5 直通；**东财快讯的「【」开头启发式不是原始依据，`importance` 一律 `null`**；
  利多/利空判语（`affect_txt`）在适配层译成方向码 `affect`：只收 `bullish`/`bearish`（利多/利好→bullish、利空→bearish），
  未知值 fail 为 `null`，原文文案不透传（2026-12-07 随芯片利多/利空标签引入，取代旧「不猜方向」口径）。
- `status`：`scheduled`（待公布）| `awaiting`（等待数据）| `released`（已公布）| `revised`（修订）；
  由 `actual` 是否存在与 `updatedAt` 变化推导，不猜。
- `forecast` 即上游 consensus；`previous` 同理；缺失 `null`（UI 显示 —）。

### NewsItem / NewsPage
`NewsItem {id, providerId, publishedAt, title, summary, url, importance, tags}`——文本是不可信数据；
真实时间未知不伪造（`publishedAt: null`）；`url` 空或不属许可域 → 渲染层禁用跳转；去重 ID = provider +
上游 code（有则用）否则规范文本 hash；跨源保留 `providerId` 署名。
`NewsPage {items, hasMore, cursor: string|null}`（2026-12-06 修订，ADR D17，取代「cursor 为
`{providerId, queryHash, opaque}` 对象」的旧草案）——`news.feed` 的 `MarketResult.data` 形状即
`{items, hasMore, cursor, reset?}`；`cursor` 是**服务层铸造的不透明续页句柄**：≤64 字符、字符集
`[0-9A-Za-z._:-]`，不是上游 token（上游 `sortEnd` 等只存在服务端绑定里，不出引擎）。句柄在服务端绑定
{provider, capability, 规范化过滤条件 queryHash, generation, 到期时刻}；**只在同 provider + 同 queryHash
+ 同 generation 下可用**，源切换、换凭据、重开代际后一律从首屏重来（旧草案把金十游标喂给东财 `sortEnd`
是被白名单挡住的真 bug，本契约在服务端绑定上禁止）。句柄注册表有界：≤128 条、单条 TTL 30 分钟、LRU
淘汰；`clearCache()` 同步清空注册表；陌生、过期或被淘汰的句柄**不报错**，返回新首屏并带 `reset:true`，
消费端据此清掉旧列表重新渲染。`hasMore:false` 时不交付句柄（`cursor:null`）。**降级交付同样携带句柄**
（2026-12-06 Round-1 审查 P3 修订）：last-good/stale 降级交付的是缓存/保底副本里的整份 `{items, hasMore,
 cursor}`——句柄在副本里就随副本交付，不得重建 data 对象把句柄丢掉（丢句柄的降级交付会卡死「加载更多」）。
**边界明示（同轮记录，不扩面）**：`quote.batch` 部分失败项按该项错误交付，**不**逐项回查该项自己的
last-good（逐项 last-good 降级只在全候选失败的单资产链生效）；批量内混 live/stale 交付时整批 freshness
汇总取最差，逐项 timing/quality 各自独立。

### 时间、单位、涨跌幅总口径
- 引擎内部时间一律 epoch ms UTC；`tradingDate` 是 `YYYY-MM-DD`，属资产目录声明的市场时区。
- `providerTimestamp` 只来自上游时间字段（报价时间 / 最新点时间），解析失败或缺失 → `null` 且
  `freshness="unknown"`；**禁止用 `fetchedAt` 冒充**。
- 涨跌幅是百分数；涨跌颜色由消费端按 `changePercent` 与 `market_color_mode` 判定，数据层不写颜色。
- 上游时间倒挂、未来时间、离群过期值 → `invalid_data`，不静默截断。分时序列的「过期」只针对**最终返回的窗口**，三个分时源
  （腾讯 / 新浪 / 金十）同一守卫 `provCheckIntradaySeries()`：全量查升序与不在未来；窗口内**最新一点**距今超过
  `intradaySeriesMaxAgeMs`（16 个自然日，序列已死）才算离群；窗口内最老一点不得早于「最新 − 跨度上限」（腾讯 1h 窗
  `intradayMaxAgeMs` 48h；深度窗与金十翻页窗 `intradayDepthSpanMs` 16 个自然日；新浪单日分时不限跨度）。
  **周末与长假休市不算序列已死**：上游此时返回的仍是最近一个交易日的序列，照常返回，`providerTimestamp` 是上游最新一点，
  实时性由 `freshness`（`delayed` + 警告 `old-provider-time`）表达，不计瞬败。深度窗并入的 320 根 m5 本来就跨 7–9 个自然日，
  不能逐点卡年龄（独立审查 B-02：旧守卫让 A 股 4h/1d 分时系统性失败并回退烧金十配额；复审 B2-01：「最新一点必须在 48h 内」
  让休市后的第一个清晨整体失败，三源同病）。
  **报价单点的离群守卫与序列口径对齐**（2026-12-06 补，ADR D30）：单条报价的时间戳守卫
  `quoteMaxAgeMs` 从 7 个自然日放宽到与序列一致的 **16 个自然日**——超长假（春节 8 天等）尾段上游返回的
  最近收盘报价是合法降级数据，旧 7 日口径会把整行丢弃呈错误态（V3.1 M10 残留；分时/日K 序列的 16 日口径
  已于独立审查 B-02/B2-01 落地，单点报价同病同治）。超 16 日的报价仍 `stale-time` 拒绝。

### MarketResult&lt;T&gt;
`{data:T|null, source:{providerId, fallbackFrom:[], fieldSources?}, timing:{fetchedAt, providerTimestamp, tradingDate}, quality:{status, freshness, marketStatus, missingFields[], warnings[]}, error:{code, message, retryAt?}|null, generation}`

`fallbackFrom` 按尝试顺序记录本轮被跳过 / 失败的 providerId，`providerId` 是最终成功者；缓存命中时
`fallbackFrom=[]`。`message` 已脱敏：不含凭据、不含原始请求头 / URL 查询串 / 响应体原文；传输层策略拒绝
只附脱敏 `detail` 码（总纲 §7）。

### HealthSnapshot
`{generation, owner:{instanceId, startedAt, endpointKind}, uptimeMs, providers:[{id, admission, enabled,
circuit:{state, openUntil|null, halfOpenProbe}, budget:{used, limit, day}, usage:{day, counts}}],
counters:{queries, upstreamRequests, cacheHits, failures, inflight, queued},
latency:{p50Ms, p95Ms|null}, updatedAt}`——P50/P95 用有界环形样本（256），**零样本为 `null`**，
明确无未知冒充。所有字段脱敏，不含凭据与 URL。`providers` 只列**已登记**的源（没有已登记的源时为
`[]`）。经网关 `health` 应答或 `L.health()` 取得时另带 owner 视图：`role:"owner"`、`owner.instanceId`
（描述符里的实例身份）、`gateway:{accepted, connections, handshakeOk, requests, busy, unauthorized,
bad_version, bad_frame, frame_too_large, stale_generation, response_too_large, idle_closed, aborted,
rejected, listening}`（快拒计数，架构分册 §6）。

## 4. 数据源 manifest（四源）

`ProviderManifest {id, version, authType, capabilities:[{capability, markets, instrumentKinds, quality,
limits}], rateLimit, cachePolicy, attribution, admission}`。`supports(query)` 纯查表无网络；`execute`
经受控 transport。**market × capability 逐项列出，不做笛卡尔积**。`admission` 与登记表同步：新浪 / 腾讯 / 东财为 `APPROVED`（维护者决定，见 §6），金十为 `BLOCKED`——（2026-12-12 更正：金十已解禁为 APPROVED＋needsCredential，见 §6.4 与「金十解禁」）
不注册、不路由、不发请求。下表的能力覆盖只在该源已准入**且用户已启用**时生效。

### 4.1 sina

| 项 | 值 |
|---|---|
| id / version / authType | `sina` / `2026.12`（字段序按参考实现 c8e2f0bd） / `none`（但**必须带请求头**） |
| 端点 | 报价 `https://hq.sinajs.cn/list=<逗号分隔>`（GBK/GB18030）；分时 `https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_<sym>=/GlobalFuturesService.getGlobalFuturesMinLine?symbol=<sym>`（GBK，JSONP 包裹）；日K `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=<sh/sz>&scale=240&ma=no&datalen=<limit>`（仅 A 股指数；JSON 数组 `{day,open,high,low,close,volume}`，量为股；**只认数组形态**——不是数组 → `invalid_data`，空数组或全部是坏行 → `unavailable/empty-series`；2026-12-05 实测） |
| 请求头 | **必须 `Referer: https://finance.sina.com.cn`**，缺失一律 403（S0 探测对照组实测：无 Referer → 403，5.07s） |
| 字段序与坑点 | `hf_`：`[0]`现价 `[2]`买价 `[3]`卖价 `[4]`最高 `[5]`最低 `[6]`时间 `[7]`**昨收（涨跌用它）** `[8]`**今开** `[12]`日期 `[13]`名称（`[1]` 黄金白银重复昨收、其余品种为空；`[3]` 不是今开——它随现价同步移动、与 `[2]` 恒差一个买卖价差，`[8]` 全天不变，2026-12-05 连续取样更正）。`fx_s`：`[0]`时间 `[5]`**昨收（唯一全品种稳定）** `[6]`最高 `[7]`最低 `[8]`现价 `[9]`名称 `[10]`涨跌「点」（**禁用**） `[11]`涨跌幅（单位不统一，**禁用**） `[17]`日期；无今开字段。`rt_`：`[1]`名称 `[2]`今开 `[3]`昨收 `[4]`最高 `[5]`最低 `[6]`现价 `[7]`涨跌 `[8]`涨跌% `[17]`日期 `[18]`时间。`sh/sz` 指数（2026-12-05 实测）：`[0]`名称 `[1]`今开 `[2]`昨收 `[3]`现价 `[4]`最高 `[5]`最低 `[30]`日期 `[31]`时间；`[8]` 成交量上证按手、深证按股（与腾讯手数对照），口径不一**不取**。分时行 `minLine_1d`：价格取 `[1]`、完整时间戳取末列（`YYYY-MM-DD HH:MM`，+08:00）；JSONP 需正则提取 `=(\{…\})` |
| capabilities | `quote.latest` × {XAUUSD, XAGUSD, XPTUSD, XPDUSD（spot）＋CL, BRN, NG, HG（`hf_`）＋9 个 fx_pair（`fx_s`）＋HSI, HSTECH, HSCEI（`rt_hk`）＋A 股 6 只指数（`sh/sz`）}；`quote.batch` × 同集合（单请求 ≤ 8 码，更多顺序分批；与 §5 路由表「sina → tencent → jin10」一致——默认自选里的 USDCNH 只有新浪有报价，不声明批量则总览永远拿不到它）；`chart.ohlc` × {A 股 6 只指数}（`quotes.sina.cn` 日K，量为股；多给只留末尾 `limit` 根）；`chart.intraday` × {XAUUSD, XAGUSD, XPTUSD, XPDUSD, CL, BRN, NG, HG}（**仅 `hf_` 系**；fx_pair 与 HSI 无新浪分时，**不得声明**——参考实现 v0.7.1 已堵此回退漏洞） |
| quality / limits | `live`（无 SLA，实测 88–206ms）；报价单请求 ≤ 8 个 `list=` 项；批量逐行独立解析：空串（停牌 / 代码无数据）与单项时间离群只丢该项（服务层标 missing → `partial`），不留伪造行；全部无可用行 → `parse`；分时无游标（当日 only） |
| rateLimit / cachePolicy | 未公开——本地预算 3000 次/日/能力（总纲 §6）；cachePolicy：无条款 → 按总纲 TTL 默认下限执行，不持久化、不再分发 |
| attribution / admission | 「新浪财经」；**APPROVED**（维护者决定，无供应方书面许可；见 §6） |

### 4.2 tencent

| 项 | 值 |
|---|---|
| id / version / authType | `tencent` / `2026.12`（v0.8.0 新增源，工作包引用的 41bb1a0a 中不存在） / `none` |
| 端点 | 报价 `https://qt.gtimg.cn/q=<逗号分隔>`（GBK）；分时 `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=<t>`；5 分钟线 `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=<t>,m5,,320,1`；日K `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=<code>,day,,,<limit>,`（行 `[日期,开,收,高,低,量]`，**只认**键 `day`——不带 qfq，`qfqday` 之类的复权键不认，免得与 `adjustment: none` 混用；美股代码必须带点 `us.DJI`，不带点只给当天 1 根；`hf_` / `wh` 报 param error；多给只留末尾 `limit` 根；2026-12-05 实测） |
| 字段序与坑点 | `qt` 以 `~` 分隔：`[1]`名称 `[3]`现价 `[4]`昨收 `[5]`今开 `[6]`成交量 `[30]`时间（按家族分：`sh/sz` 是 `YYYYMMDDHHMMSS`；`hk` 是 `YYYY/MM/DD HH:MM:SS`，港铁时间同为 UTC+8，照常解析并参与时间守卫；`us` 是 `YYYY-MM-DD HH:MM:SS` 且为**美东时间**，不能当北京时间解 → `providerTimestamp: null`、数据时间未知；2026-12-05 实测，MC-PROV-33） `[31]`涨跌额 `[32]`涨跌% `[33]`最高 `[34]`最低；`none_match` 占位行跳过；返回行 `[2]` 是代码位，必须与请求代码对应（sh/sz/hk 去前缀，us 为 `.XXX`），对不上整行丢弃（防串号，MC-PROV-23）；实测 A 股行 381 字段。另有两族布局不同，按代码前缀分派：`hf_` 外盘期货（逗号分隔）`[0]`现价 `[1]`涨跌% `[2]`买价 `[3]`卖价 `[4]`最高 `[5]`最低 `[6]`时间 `[7]`昨收 `[8]`今开 `[12]`日期 `[13]`名称（与新浪 `hf_` 同构，只是 `[1]` 不是昨收）；`wh` 外汇（22 字段）`[1]`名称 `[2]`代码 `[3]`现价 `[5]`时间 `[6]`昨收 `[7]`今开 `[8]`最高 `[9]`最低 `[12]`涨跌额 `[13]`涨跌%（2026-12-05 实测）。分时行 `HHMM 价格 量 额`；`date` 字段 `YYYYMMDD` 或空（盘中美股），空时兜底 `qt[30]` 前 10 位。`m5` 行 `[YYYYMMDDHHMM, open, close, high, low, volume, {}, 涨跌%]`——**close 是 `[2]`、high 是 `[3]`、low 是 `[4]`**。量单位：A 股口径=手（个股日K 手/股差异见 DSA `_lots_to_shares`，属 B） |
| capabilities | `quote.latest` × {A 股 6 只指数（`sh/sz`）＋HSI / HSTECH / HSCEI（`hk`）＋美指 3（`us`）＋外盘期货 8（`hf_`：XAU, XAG, XPT, XPD, HG, CL, OIL, NG）＋外汇 8（`wh`，无 USDCNH）}；`quote.batch` × 同集合（单请求多码）；`chart.intraday` × 上列 `sh/sz/hk/us` 共 12 资产（美指仅盘中，盘外 → `unavailable`；`hf_` / `wh` 无分时，**不声明**——`minute/query` 不认这两族）；`chart.intraday`（4h 窗口深度） × {A 股指数 6}；`chart.ohlc` × {A 股 6 ＋ 港股 3 ＋ 美指 3}（`fqkline/get`；A 股量手 ×100 成股，港股是港元成交额，美股是股）（`m5` 仅 sh/sz；恒指/美指无 → 该窗口 `unavailable`） |
| quality / limits | `live`（实测 207–310ms）；`m5` 固定窗口 320 根（≈11 个交易日）；分时无游标 |
| rateLimit / cachePolicy / attribution / admission | 未公开——3000 次/日/能力；无条款 → 总纲默认；「腾讯财经」；**APPROVED**（维护者决定，无供应方书面许可；见 §6） |

### 4.3 eastmoney

| 项 | 值 |
|---|---|
| id / version / authType | `eastmoney` / `2026.12` / `none` |
| 端点 | `https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=<cursor>&pageSize=<limit 1..50，缺省 20>&req_trace=<epochMs>` |
| 字段序与坑点 | `code !== "1"` 即业务错误（带 `message`）；`data.fastNewsList[]`：`summary`/`title`、`showTime`（北京时间串）；`data.sortEnd` 是下一页游标（实测 16 位纯数字）；**无关键词搜索接口**；「【」开头的重要性是启发式，不进 `importance` |
| capabilities | `news.feed` × 全局 7×24 快讯（仅此一项） |
| quality / limits | `live`（实测 124ms）；单页 = 请求的 `limit`（缺省 20、上限 50；上游按 `pageSize` 返回，实测 5 / 20 / 50 条各如数，没取满一页即 `hasMore:false`），累计保留 ≤ 200 条（最新在前） |
| rateLimit / cachePolicy / attribution / admission | 未公开——3000 次/日；无条款 → 总纲默认；「东方财富」；**APPROVED**（维护者决定，无供应方书面许可；见 §6） |

### 4.4 jin10（MCP）

| 项 | 值 |
|---|---|
| id / version / authType | `jin10` / 协议 `MCP Streamable HTTP`（initialize 协商 `2025-03-26`） / `bearer`（用户自备 Token，宿主敏感设置，只写不读） |
| 端点与握手 | `https://mcp.jin10.com/mcp`：POST `initialize`（`Accept: application/json, text/event-stream`）→ 取响应头 `Mcp-Session-Id` → POST `notifications/initialized`（失败不阻塞）→ POST `tools/call`（回带 Session-Id）；响应可能是 JSON 或 SSE（逐行 `data:` 前缀抽 JSON-RPC）；业务载荷 `status !== 200` → 上游错误 |
| 工具与参数（**不作权威**） | `get_quote{code}`；`get_kline{code, count∈[1,100], time?}`——time 是**终点、往前取、降序返回**，引擎归一为升序并按 100 根/页翻页补齐；`list_calendar{}`；`list_flash{cursor?}` → `{items, next_cursor, has_more}`；`search_flash{keyword}`。**首次真实请求前必须 `tools/list` 比对**：README/参考实现的工具名与字段不作权威（总纲 §10、工作包 R 未验证项 2） |
| 错误特征 | 额度文案 `/上限|额度|调用次数/` → `quota`；HTTP 401/403 → `auth`（MCP 层 `-32000` 包裹同判） |
| capabilities | `quote.latest` × **目录里登记了金十代码的 32 项**（全表 37 项；2026-12-05 新增的 5 项暂无金十代码）；`chart.intraday` × 同全表（1–100 根/页翻页）；`calendar.economic` × 全局（唯一来源）；`news.feed` × 全局快讯；`news.search` × 全局（唯一来源）。**无 `quote.batch`**（逐个调用烧额度，不声明） |
| quality / limits | `live`（未实测——S0 无合法 Token，未验证）；按工具每日额度，真实数值与 reset 规则**未验证** |
| rateLimit / cachePolicy / attribution / admission | 服务端额度未知 → 本地预算 quote 50 / intraday 30 / search 30（总纲 §6）＋ `quota` 暂停机制；缓存依条款（未取得）→ 最严执行；「金十数据」；**BLOCKED**（见 §6）（2026-12-12 更正：金十已解禁为 APPROVED＋needsCredential，见 §6.4 与「金十解禁」） |

## 5. 默认路由顺序

按能力维护候选链（登记 APPROVED 且声明了该能力 × 该资产的源才入链，按序尝试，候选上限 **3**）：

| 能力 | 默认顺序 | 说明 |
|---|---|---|
| `quote.latest` / `quote.batch` | sina → tencent → jin10 | 轻量免费源优先，金十备用（配置键不改变准入，只可在已准入源内调序） |
| `chart.intraday` | sina（hf_ 系资产）→ tencent（指数资产）→ jin10 | 实际链 = 声明了**该资产**该能力的源按序；HSI 分时只有 tencent→jin10 |
| `chart.sparkline` | 随 `chart.intraday` | 同源降采样，无独立链 |
| `chart.ohlc` | tencent（sh/sz/hk/us 指数）→ sina（sh/sz 指数）（jin10 未声明，不参与） | 实际链 = 声明了**该资产**该能力的源按序；A 股指数两家都有，港股 / 美股只有腾讯；两家都没有（黄金、外汇、日经等）→ `unavailable` 零请求；不参与调度 |
| `calendar.economic` | jin10 | 唯一；无凭据 → `unconfigured` 降级，不报错 |
| `news.feed` | jin10 → eastmoney | 金十优先（有重要性、外链与搜索），东财兜底 |
| `news.search` | jin10 | 唯一；未配置 → 明确「仅本地缓存」 |

`fallbackFrom` 记录法：候选链上每个**尝试过且失败**或因熔断/预算被跳过的 providerId 按顺序写入
`source.fallbackFrom`；成功者为 `source.providerId`；一轮内同一 provider 不重复记录。链上没有任何
已准入源（现状）→ 不发请求，`error=unavailable`、`detail="no-approved-provider"`。
`unsupported`（资产/能力不在 manifest）不计入全源故障，也不触发熔断。

## 6. 准入登记（新浪 / 腾讯 / 东财 APPROVED · 金十 2026-12-12 解禁为 APPROVED＋needsCredential，见 §6.4 · 同花顺 2026-12-12 接入为 APPROVED＋needsCredential，见 §6.5）

原则一句话：**代码 MIT 不等于数据权利**——参考仓库的 MIT 只许可代码，各源数据权利以本节记录为准；
无确认不得默认或自动请求；Mock 只用于测试。状态只允许 `APPROVED | BLOCKED` 两值，只由受审登记表
写入；配置（`market_providers`）**没有准入字段**，用户不能覆盖（总纲 D08、§5.1）。

### 6.0 准入决定记录（2026-12-05）

- **决定**：维护者以维护者身份决定新浪、腾讯、东财三源准入（`admission="APPROVED"`、`approvedAt="2026-12-05"`）。金十不在这次决定里，仍为 `BLOCKED`（2026-12-12 更正：金十已解禁为 APPROVED＋needsCredential，见 §6.4 与「金十解禁」）。
- **依据与限度**：这个决定**不是供应方许可**。三源用的都是对方网页自用的非公开接口，没有拿到任何一家的书面许可或条款授权（§6.1–6.3「条款证据」与「风险」两行原样保留）。决定的依据是本机实测：接口可用，字段经真实样本核对（PR #682 正文的「真实数据验证」）。风险——接口随时变更或被限制、条款风险——由项目与维护者承担。
- **没有改变的边界**：登记表仍只由受审变更写入，用户不能覆盖；模块默认关闭、数据源默认全关。用户显式启用某个已准入的源之后，才会有该源的网络请求（总纲 §5.1）。
- **仍然欠着**：§6.1–6.3「供应方许可（准入后仍待补）」一行是取得供应方许可的路径；拿到书面许可后补登证据。

### 6.1 腾讯（tencent）——APPROVED（维护者决定，无供应方书面许可）

| 字段 | 记录 |
|---|---|
| 官方文档 | **未找到**。三端点（qt.gtimg.cn / web.ifzq.gtimg.cn / ifzq.gtimg.cn）为腾讯财经网页自用接口，字段表系社区整理（SkillHub、知乎、CSDN，2026-12-04 检索），无 SLA、无稳定字段承诺 |
| 条款证据 | 仅腾讯一般服务协议 https://www.tencent.com/zh-cn/service-agreement.html，无行情接口开放授权（检索日 2026-12-04） |
| 允许用途 / 缓存 / 再分发 / 署名 | 无授权证据；缓存/再分发/署名均无条款依据 |
| 地域 / 认证 / HTTPS / 代理 | 面向中国大陆；免 Key 但 GBK；HTTPS 可用；代理边界见总纲 D13 |
| 覆盖与映射 | §4.2 表；量单位手（A 股口径） |
| 时间 / 延迟 / 单位 | +08:00；实测 207–310ms；`[30]`时间、`[31][32]`涨跌 |
| 限额与 reset | 未公开；反爬行为未知 |
| schema / 游标 | 无游标（分时当日、m5 固定 320 根） |
| 脱敏 fixture | 暂无真实响应 fixture；现有夹具来自社区字段序 + S0 探测样本片段（≤200 字符 + sha256 前缀），不构成生产行情 |
| 真实 smoke | TECH-VERIFICATION 2026-12-03T19:37Z：qt 200（1761B）、minute 200（242 行）、mkline 200（320 根）；LIVE-SMOKE 2026-12-04T02:10Z：000001 240 根、HSI 42 根（darwin/node v26，CN 网络经代理 fake-ip） |
| 风险 | 未授权使用私有接口（P0）；字段/校验随时可变；量单位手/股陷阱；GBK |
| 供应方许可（准入后仍待补） | **未取得**。取得路径：腾讯官方书面许可，或改用腾讯云行情 / 开放平台合规产品并留存授权证据；补齐量单位与字段表的官方出处 |

### 6.2 新浪（sina）——APPROVED（维护者决定，无供应方书面许可）

| 字段 | 记录 |
|---|---|
| 官方文档 | **未找到**（2026-12-04 检索确认：新浪从未公开该 API 文档或授权条款） |
| 条款证据 | 无接口条款；2022 下半年起强制 `Referer: https://finance.sina.com.cn`，缺失 403（S0 探测对照组实测）；官方合规替代：新浪财经智研平台 https://zyhub.finance.sina.cn（需 API Key） |
| 允许用途 / 缓存 / 再分发 / 署名 | 无授权证据 |
| 地域 / 认证 / HTTPS / 代理 | 面向中国大陆；免 Key + 强制 Referer；HTTPS（GB18030/GBK） |
| 覆盖与映射 | §4.1 表；`hf_` 昨收 `[7]`、`fx_s` 昨收 `[5]`、`[10][11]` 禁用；`hf_` 今开 `[8]`（`[3]` 是卖价） |
| 时间 / 延迟 / 单位 | 北京时间串；实测 88–206ms；报价无量 |
| 限额与 reset | 未公开；403 证明存在主动反爬 |
| schema / 游标 | 分时无游标；JSONP 需正则提取 |
| 脱敏 fixture | 暂无；解析器夹具为注入原始行（不构成生产行情） |
| 真实 smoke | TECH-VERIFICATION：hq 200（354B，hf_XAU 38 字段）、**无 Referer 403（对照）**、分时 200（76744B，1236 行）；LIVE-SMOKE：报价 6/6、XAUUSD 190 根分时 |
| 风险 | 未授权（P0）；伪 OHLC 出处（本契约已按 IntradayPoint 修正）；fx_s 字段单位陷阱；外汇/恒指无分时 |
| 供应方许可（准入后仍待补） | **未取得**。取得路径：新浪官方授权，或改走智研平台授权 API 并留存证据 |

### 6.3 东方财富（eastmoney）——APPROVED（维护者决定，无供应方书面许可）

| 字段 | 记录 |
|---|---|
| 官方文档 | **未找到** np-listapi 接口文档（2026-12-04 检索确认）；官方公开数据服务是 Choice 量化接口 https://quantapi.eastmoney.com（付费） |
| 条款证据 | 存在一般条款：法律声明 https://about.eastmoney.com/home/legal、服务使用协议 https://passport2.eastmoney.com/pub/FAQ/Service.html（含内容所有权/使用规则）、用户协议 https://about.eastmoney.com/home/protocol——均未授权程序化调用内部接口 |
| 允许用途 / 缓存 / 再分发 / 署名 | 快讯文本版权归东方财富；无接口授权 |
| 地域 / 认证 / HTTPS / 代理 | 面向中国大陆；免 Key；HTTPS（UTF-8 JSON） |
| 覆盖与映射 | §4.3 表（仅 news.feed）；`sortEnd` 游标字符集白名单 `[0-9A-Za-z ._,:+-]{1,64}` fail-closed |
| 时间 / 延迟 / 单位 | showTime 北京时间；实测 124ms |
| 限额与 reset | 未公开 |
| schema / 游标 | `sortEnd`（本页末条的 `code`；`pageSize=limit`，实测 5 / 20 / 50）；`code!=='1'` 业务错误 |
| 脱敏 fixture | 暂无；探测仅样本片段与计数 |
| 真实 smoke | TECH-VERIFICATION：200（9673B，20 条，sortEnd=1796317030053210）；LIVE-SMOKE：翻页 20→40 条（游标 16 位数字） |
| 风险 | 未授权调用内部接口（P0，违反其内容所有权条款的风险）；文本版权；importance 启发式无原始依据（本契约已置 null） |
| 供应方许可（准入后仍待补） | **未取得**。取得路径：东财官方授权或改走 Choice 接口并留存证据；金十快讯是其授权替代（但金十当前同样 BLOCKED）（2026-12-12 更正：金十已解禁为 APPROVED＋needsCredential，见 §6.4 与「金十解禁」） |

### 6.4 金十（jin10）——APPROVED（needsCredential：用户自备 Token 模式，2026-12-07）

| 字段 | 记录 |
|---|---|
| 官方文档 | 官方平台存在：https://mcp.jin10.com/app（金十数据智能开放平台 · MCP 智能数据服务）、https://open.jin10.com；**接口以运行时 `tools/list` 为权威** |
| 条款证据 | mcp.jin10.com/app 为 JS 渲染页，**条款正文未取得**（2026-12-04 抓取仅得标题）；参考仓库 LICENSE（c8e2f0bd，2026-12-04 核对原文）附数据版权声明：「行情数据版权归金十数据所有。本插件仅作为其 MCP 服务的客户端，不包含、不再分发金十的任何数据。」——上游对数据权利有明确主张，客户端模式是官方预期用法 |
| 允许用途 / 缓存 / 再分发 / 署名 | 凭用户自备 Token 按其开通协议；不再分发；署名「金十数据」；缓存条款未取得 → 最严执行 |
| 地域 / 认证 / HTTPS / 代理 | 未提及地域限制（未验证海外）；Bearer Token（宿主敏感设置，只写不读）；HTTPS |
| 覆盖与映射 | §4.4 表（工具名待 `tools/list` 校准） |
| 时间 / 延迟 / 单位 | 北京时间原串；**无真实延迟数据**（S0 无合法 Token，未探测） |
| 限额与 reset | 按工具每日额度；**真实数值与 reset 规则未验证**——旧草案「熔断到北京时间次日 0 点」是本地猜测，已废弃，改为暂停到明确恢复（引擎分册 §2） |
| schema / 游标 | JSON-RPC 2.0 + SSE；`list_flash` cursor；`get_kline` count 1–100 降序 |
| 脱敏 fixture | mock（ok/quota/badkey/down 四态确定性离线）只在测试；无真实响应 fixture |
| 真实 smoke | **未做**（无合法 Token；协议按规范 + 参考实现，注入传输离线验证） |
| 风险 | 协议与 schema 未真实验证（P0 待办）；额度 reset 未知；数据版权禁止再分发 |
| 准入决定（2026-12-07） | **维护者决定 APPROVED（needsCredential）**：官方客户端模式、没有供应方书面许可，凭用户自备 Token 按其开通协议运行，每个用户只动自己账号的额度；登记门按 needsCredential 挡住未设 Token 的源（不登记、零请求），扩展状态文件同步按生效准入降回 BLOCKED，⚙ 面板行内提供「粘贴 Token＋保存＋清除」（ADR D33 写路径，与行情视图设置页同一份凭据）与「如何申请 Token ↗」（https://mcp.jin10.com/app/ ）|
| 准入后仍待补 | ① 归档 mcp.jin10.com/app 用户协议 / 条款正文（开通流程中取得，含允许用途、缓存、地域）；② 用合法账号实测 `tools/list`、各工具 schema、延迟与字段；③ 记录真实额度数值与 reset 规则；④ 以上补齐后写入本登记表 evidence |

### 6.5 同花顺（hithink）——APPROVED（needsCredential：用户自备 API Key 模式，2026-12-12；准入决定待维护者复核）

| 字段 | 记录 |
|---|---|
| 官方文档 | 同花顺金融数据服务 REST：Base URL `https://fuyao.aicubes.cn`，认证 `X-api-key` 请求头，成功＝HTTP 200 且响应 `code == 0`，信封 `{code,message,request_id,data}`，业务错误时 `data` 为 `null`。接口契约取自 Hithink-Tech-Org/Financial-API 快照 `850d0e7` 的 `docs/api`（接口正文由官方文档源确定性同步；参考仓库 README 链接的在线文档 https://fuyao.aicubes.cn/docs/ 本次未抓取），逐端点核对字段名、参数名（基金快照是单数 `thscode`）与错误码表 |
| 条款证据 | **服务条款与数据授权正文未归档**；文档只写「实际权限、频率和时间范围以账号授权和接口文档为准」（Financial-API README）。参考仓库 LICENSE 是 MIT（只许可代码，不含数据权利） |
| 允许用途 / 缓存 / 再分发 / 署名 | 凭用户自备 API Key 按其账号授权；不再分发；署名「同花顺金融数据」；缓存条款未取得 → 最严执行 |
| 地域 / 认证 / HTTPS / 代理 | 面向中国大陆；API Key（经宿主敏感设置，只写不读）；HTTPS；业务错误也回 HTTP 200，要看 `code` |
| 覆盖与映射 | A 股个股 / ETF / 指数（含同花顺板块指数 `.TI`）的检索、快照、日线；沪深京新股日历并入 `calendar.economic`；A 股栏目快讯（`tag_id=21103`）并入 `news.feed`。端外只有日线 → 不声明 `chart.intraday`；LOF 只有快照没有日线、场外基金只有净值 → 检索只收 `a-share` / `a-share-index` / `fund-etf`，目录里已有的（按规范 id 或已登记的同花顺代码，含记在中证命名空间的沪深 300 / 中证 500）不再给；分钟 K、港股美股行情在该服务的公开接入范围之外。新股日历按 `market` × `status` 各取一次（共 6 个请求，两者都是单值必填）；文档提分页却没有可传的页参数——单次是否全量待实测。内置目录 16 只 A 股资产（指数 6 / 股票 6 / ETF 4）写入 `providerSymbols.hithink`（同花顺代码＝代码＋`.SH` / `.SZ`，与 tickflow 的同花顺代码一致） |
| 时间 / 延迟 / 单位 | 毫秒 Unix、日期按 Asia/Shanghai；快照只有整批一个数据就绪时间（`data.timestamp`），逐项都记它、缺失记 null；股票成交量单位股（×1，A 股文档写明）；ETF 按示例的量额比推为股（文档没写单位，待实测校准）；指数不给成交量（字段表经引用链说「与 A 股快照一致」即股，指数示例的量额比却隐含「手」——口径对不上就不给）；**真实延迟未测**（没有可用 Key） |
| 复权 | 股票日线请求一律显式带 `adjust`（上游缺省是 `forward`，不复用；没指定时取 `none`，与 tickflow 同口径）；ETF 历史固定前复权、指数无复权——请求口径兑现不了时 `bars.adjustment` 记实际口径并带 `adjust-forward-only` / `adjust-not-applicable` 警告；周 / 月线多取日线由引擎聚合（时间窗 1805 天，守在 ETF 历史端点 5 个自然年的上限之内） |
| 限额与 reset | 官方未公布额度；参考实现按约 5 QPS 设客户端间隔（`python/marketdb/providers/rest.py`）。本地预算沿用同类凭据源的保守硬顶（每能力 480 / 日，按真实出网 HTTP 计）；`4001` → `rate_limit` 缺省冻结一档。单次 execute 内串行出网、多跳共用一个请求时限（逐跳只拿剩余时限，用尽即止），未另设客户端间隔；未认证请求的响应头带 `x-ratelimit-limit: 15`（已认证档位未知）。`2xxx` 全族归 `auth` |
| schema / 游标 | 快讯 `seq` 游标（首屏传 `0`，翻历史传上一页末条的 `seq`，空页＝没有更多）；上游没有页长参数，多给的按 `limit` 截断、游标落在实际交付的末条 |
| 脱敏 fixture | 无真实响应 fixture；离线夹具取各接口页的响应示例（spec-based） |
| 真实 smoke | ① **无 Key 探测**（2026-12-12，引擎真实传输＋缺省 UA，不带任何凭据；样本 `wire-samples/probe/hithink-api-nokey-*`）：`/api/meta/tickers/search` 与 `/api/a-share/prices/snapshot` 均 HTTP 200、`application/json`，信封 `{code:2003, message:"Missing X-api-key", data:null, request_id}`——端点可达、缺省 UA 未被拦、鉴权走 `X-api-key` 头。② **用户提供的一枚令牌被拒**（同日，经适配器与引擎真实传输；样本 `hithink-api-rejected-*`）：检索 6 次均 HTTP 200、`{code:2003, message:"Invalid or revoked API key"}`，适配器归 `auth`，令牌未出现在任何 URL 或响应体里。该令牌不是本服务认可的 API Key（头部 `kid` 为 `mcp-api`；MCP 入口的握手与工具清单不验凭据，数据调用同样回 2003）。**带合法 Key 的数据路径仍未实测**，只验证了「带凭据被拒 → auth」这条失败路径 |
| 风险 | `code=0` 的响应形状只有文档依据（线上首次成功即视为校准）；条款与额度未取得；数据权利无授权证据 |
| 准入决定（2026-12-12） | 维护者指示「参考 Financial-API 查缺补漏功能」，据此按 tickflow / finnhub 同档登记为 **APPROVED + needsCredential、默认关闭**：没有供应方书面许可、带 Key 的数据路径没有线上实测。**这条准入决定待维护者复核**（登记时维护者只给了「查缺补漏」的指示，未单独明示准入）；⚙ 面板行内提供「粘贴 Token＋保存＋清除」与「如何设置 ↗」（API Key 管理页 https://fuyao.aicubes.cn/admin/ ） |
| 准入后仍待补 | ① 复核准入决定；② 归档服务条款与数据授权原文；③ 用合法 Key 实测 search / snapshot / historical / ipo / flash 并留存样本，校准字段与量单位（ETF 成交量单位、指数成交量单位、新股日历是否单次全量、快讯 `encoded_url` 主机名、已认证档的限流阈值）；④ 查证真实额度后校准本地预算 |

**登记表的机器可读形状**（`src/market/providers/01-admission.cjs` 内数据，只读常量）：

```js
// admission 只允许 "APPROVED" | "BLOCKED"；approvedAt 为 ISO 日期或 null
MARKET_PROVIDER_ADMISSION = [
  { id: "sina",      admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [{ kind: "smoke", ref: "TECH-VERIFICATION.json#sina_hq", date: "2026-12-03" },
               { kind: "terms-missing", note: "无官方接口条款", date: "2026-12-04" },
               { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可……", date: "2026-12-05" }],
    conditions: [], maintainerNeeds: ["准入后仍待补：官方授权或智研平台 API 证据"] },
  // tencent / eastmoney 同形（同样 APPROVED）；
  { id: "jin10", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,   // 2026-12-12 解禁（见下方「金十解禁」）；曾于 V4（2026-12-09）随 NO_MCP 退为 BLOCKED
    evidence: [{ kind: "smoke", note: "真实 Token 冒烟：握手、8 个工具清单、报价/K 线/快讯/日历逐项取回样本", date: "2026-12-12" },
               { kind: "terms-missing", note: "服务条款与数据授权正文未归档", date: "2026-12-12" },
               { kind: "quota-unknown", note: "真实日额度未查证", date: "2026-12-12" },
               { kind: "decision", note: "维护者决定准入：没有供应方书面许可……默认关闭", date: "2026-12-12" }],
    conditions: ["用户自备 Token（只走 Authorization 头）", "默认关闭：设 Token 后仍须显式开启", "条款未归档前缓存按最严", "路由排在免费源之后"],
    maintainerNeeds: ["归档服务条款原文", "查证真实日额度后校准本地预算"] },
  { id: "hithink", admission: "APPROVED", approvedAt: "2026-12-12", updatedAt: "2026-12-12", needsCredential: true,   // 2026-12-12 接入（见 §6.5）；准入决定待维护者复核
    evidence: [{ kind: "spec", ref: "Financial-API@850d0e7 docs/api（官方 REST 契约镜像）逐端点核对", date: "2026-12-12" },
               { kind: "smoke", ref: "无 Key 探测：两端点 HTTP 200，信封 code 2003 Missing X-api-key", date: "2026-12-12" },
               { kind: "smoke", ref: "用户提供的令牌被拒：code 2003 Invalid or revoked API key → auth；数据路径仍未取到", date: "2026-12-12" },
               { kind: "smoke-missing", note: "带 Key 的数据路径未做真实 smoke", date: "2026-12-12" },
               { kind: "terms-missing", note: "服务条款与数据授权正文未归档", date: "2026-12-12" },
               { kind: "quota-unknown", note: "官方未公布额度", date: "2026-12-12" },
               { kind: "decision", note: "维护者指示「参考 Financial-API 查缺补漏功能」……没有供应方书面许可……默认关闭；准入决定待维护者复核", date: "2026-12-12" }],
    conditions: ["用户自备 API Key（只走 X-api-key 请求头）", "默认关闭：设 Key 后仍须显式开启", "条款未归档前缓存按最严", "只接 A 股个股 / ETF / 指数的检索、报价、日线，与沪深京新股日历、A 股栏目快讯", "路由排在免费源与 tickflow / finnhub 之后"],
    maintainerNeeds: ["复核本条准入决定", "归档服务条款与数据授权原文", "用合法 Key 实测并校准字段与量单位", "查证真实额度后校准本地预算"] },
];

**金十解禁（2026-12-12）**：V4-02 曾以上游 MCP-only 为由让 `jin10` 退役。该理由不成立——`NO_MCP` 约束的是网关协议
（宿主不再挂 MCP 角色），金十由适配器自己讲 Streamable HTTP MCP，与网关协议无关。用用户提供的 Token 做了真实冒烟
（无 Token 一律 401；`tools/list` 8 个工具，适配器要求的 5 个全部在册且参数名一致；`get_kline` 的 `time` 是截止时点、
最新在前、单次 ≤100 根、只回溯 24 小时），登记改回 `APPROVED + needsCredential`、默认关、`mcp.jin10.com` 重新入白名单。
内置目录按金十官方品种表 `quote://codes`（97 项）写入 27 个品种的 `providerSymbols.jin10`（代码与名称都对得上；
`USDCNH` 在金十标「美元/人民币」，在岸离岸不明，不进表）。条款正文仍未归档、真实日额度仍未查证，如实记在 evidence 里。

装配登记表时校验（服务层的 `mktBuildRegistry`，登记表归服务所有；引擎只交配置与准入表）：`admission !== "APPROVED"`
的 provider 不进 registry、不进路由，transport 层再拦一道（双层 fail-closed）；`needsCredential` 的源（tickflow / finnhub / 金十 / 同花顺）还要
`credentialGet(id)` 真值才登记（无 Token 不进路由链，查询不空转；`setCredential` 变更后按指纹即刻重建，MC-SVC-84）。
已准入的源还要配置里启用（`providers[id].enabled === true`；2026-12-07 起三源默认开启，文件显式值覆盖默认）才登记。
生产登记表的内容（16 条、批准带日期与证据、需凭据四源 tickflow / finnhub / jin10 / hithink 的 needsCredential）由 MC-PROV-36 / MC-PROD-01 / V4-PROV-ADM-01 锁定；
它与挂载层镜像的一致由 MC-PROD-05 锁定。
`admission` 入参**没传时**才用受审登记表；传了但不是非空数组（空数组、字符串、`null`）一个都不登记——
畸形入参不得静默换成生产登记表（登记门与服务层同口径，MC-PROV-22 / MC-SVC-54）。

## 7. 统一错误码（16 个）

| 码 | 定义 | 归类（熔断/预算视角） |
|---|---|---|
| `disabled` | 模块总开关关闭 | 不计失败；不发起任何请求 |
| `no_owner` | 无 owner（多实例竞争未决） | 不计失败 |
| `unconfigured` | 源已启用但缺凭据（金十无 Token） | 不计失败；路由跳过该源 |
| `unsupported` | 资产/能力不在目录或 manifest | 不计失败；**不计入全源故障** |
| `auth` | 401/403 / Key 无效 | **冻结该凭据档**到 `setCredential`/`applyConfig` 变更；不自动重试 |
| `quota` | 服务端额度耗尽（金十文案特征） | **暂停到明确恢复**（凭据变更或诊断页 probe 用户触发）；不自动解锁 |
| `rate_limit` | HTTP 429 | 不计瞬败；该 (源，能力) 冻结到 `Retry-After`（缺失默认 60s）；`error.retryAt` 回传 |
| `timeout` | 单请求超时 | **计入瞬时失败** |
| `network` | 网络错误 + 传输层策略拒绝（白名单外主机/私网地址/重定向被拒——细节以脱敏 `detail` 附带） | **计入瞬时失败** |
| `http` | 非 2xx（401/403 先判 `auth`；429 先判 `rate_limit`） | 5xx 与其余 4xx **计入瞬时失败** |
| `parse` | 响应结构不可解析（JSON/GBK/JSONP/SSE 抽取失败） | **计入瞬时失败** |
| `invalid_data` | 结构对但语义错：schema drift、错误资产、非有限数、时间倒挂/离群 | **计入瞬时失败**（系统性 drift 应熔断） |
| `stale` | 请求方要求 fresh 而只有 last-good 时的拒绝码；不作为上游错误 | 不计失败 |
| `budget` | 本地日预算耗尽 | 不计失败；**静默让位**下一候选；链尾不可用时并入 `unavailable` |
| `cancelled` | 调用方取消 / 代际失效 / 停用中止 | 不计失败；迟到结算一律丢弃 |
| `unavailable` | 没有对应范围 / 链为空 / 全部候选失败且无 last-good（旧 `no_source`/`all_failed` 归并入此，`detail` 保留区分） | 视上游原因分别计数 |

## 8. 质量分轴与「合法空」边界

| 轴 | 取值 | 判定 |
|---|---|---|
| `quality.status` | `ok` / `partial` / `unavailable` | 关键字段齐全=ok；部分缺失（missingFields 非空）或多源补充=partial；无数据=unavailable |
| `freshness` | `live` / `delayed` / `stale` / `unknown` | 由 `providerTimestamp` 与 `fetchedAt` 之差 Δ：Δ≤120s→live，Δ≤10min→delayed；Δ>10min 的**成功**结果仍是 `delayed`，并附警告 `old-provider-time`（上游时间较旧，常见于休市，不是故障）；last-good 命中（失败回退）→stale；providerTimestamp 缺失→unknown。**禁止用 fetchedAt 伪装 providerTimestamp** |
| `marketStatus` | A 阶段恒 `unknown` | A 无交易时钟；**休市不是故障**，不得把休市报成 `stale`/`error`（总纲 §7）；`open/closed/break` 属 B 的 `calendar.trading` |

结果组合按总纲 §7 表执行（新鲜成功 / L2 命中 / 全失败有 last-good / 全失败无 last-good / 合法空 / 无对应范围）。
L2 命中时 `quality.status`、`quality.freshness` 与 `missingFields` 回放入缓存时的值，不一律报 `ok`；`freshness` 不在命中时重算（快讯 / 日历 / 日 K 取数成功即 `live`，数据时间可能已是几小时前；报价与分时本来就按「数据时间 − 取数时刻」算，回放与重算同值）。

**合法空 vs 失败**：日历当天真的没有事件、快讯源头为空 → `data=[]`、`error=null`、`quality={ok, live}`——
是数据，不是降级。「没有对应范围」（未登记资产、窗口无数据、搜索无命中且源头正常）→ `data=null`、
`error.code=unavailable`。上游请求失败 → `error` 带真实原因；**失败不清空 last-good、不把失败当空**
（工作包 R04 的教训）。

## 9. 参考提交与许可

- `eacape/zcode-jin10-plugins` **参考提交 `c8e2f0bd`**（v0.8.0，本地 HEAD）。工作包 REVIEW.md 证据基线
  引用的 `41bb1a0a` 是 `c8e2f0bd` 的**直系祖先**（merge-base 即 41bb1a0a；落后 6 个提交：修源优先级反转
  39e844f、修新浪涨跌字段 937fc2a、修 2/4 时档 3e70a34、顶栏刷新 14aa6e9、堵外汇/恒指分时回退额度漏洞
  160b210、**新增腾讯源** c8e2f0b）。**REVIEW.md R03 写的「jin10 priority=1、sina priority=5」与 R05 的
  sina.mjs 77–112 行号对应旧版，已失效**——移植与字段核对一律以 `c8e2f0bd` 为准（本分册 §4 的字段序即
  该版本）。隔离只读 fetch 已核对（`v3/refs/jin10`），未动本地克隆。
- `ZhuLinsen/daily_stock_analysis` 参考提交 `603c6efd`（与工作包引用一致）。移植参考行号：
  `base.py` `normalize_stock_code` L87、`canonical_stock_code` L336、`_normalize_data` L402、
  `RateLimitError` L358；`realtime_types.py` `CircuitBreaker` L289-430（三态 L306-308、`is_available`
  L335、`record_inconclusive` L381、`record_success` L395、`record_failure` L409；其键为源名，移植时扩为
  provider×capability×market×credential）；`tencent_fetcher.py` `_to_tencent_symbol` L137-152、
  `_lots_to_shares` L243-254（手/股）、日K qfq 端点 L58（B 阶段候选）。
- 两仓均 MIT（jin10：Copyright (c) 2026 yong；DSA：Copyright (c) 2026 ZhuLinsen），移植声明登记
  `THIRD_PARTY_NOTICES.md`；**代码许可不等于数据权利**（§6 原则）。
