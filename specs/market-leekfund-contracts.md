# RaxBox Market · Leek Fund Full-Parity 契约增补（S1 冻结）

> **状态：S1 契约冻结（2026-12-16，基线 `bffd5788`，分支 `goal/leekfund-parity-v2`）。**
> 本文件是 Leek Fund 全量移植线的权威契约增补，与 `specs/market-v4-bridge-contract.md`（契约 A/B）、`specs/market-v4-workspace.md`（ADR V4-01…V4-10）叠加生效；冲突时**本文件优先**（更细），V4 未触及处继续以 V4 为准。行号锚点基于 bffd5788。
> 设计原则：复用 V4 全部既有设施（准入登记表、transport、单飞/缓存/路由/排程/预算/熔断、owner/peer 网关、六元信封、512KB 投影），**零新增运行时依赖、零新进程、零 MCP 恢复**。所有新增默认 fail-closed：源未准入 / 能力未登记 / 凭据缺失 / 条款未核 → 不注册、不路由、不发请求，UI 显示禁用原因。

## 0. 决策记录（LK-01…LK-12）

| 编号 | 决策 | 要点 |
|---|---|---|
| LK-01 | schema 版本不升级，纯增量键 | `raxbox.market.config/4` 保持 version 4；新增顶层键（§6）全部走「未知键原样保留」通道（契约 B §8.1），旧挂载读不到新键时按缺省行为安全降级；`market_chip_mode` 枚举新增 `multi`，旧挂载按非法枚举回退 `detail`（已知过渡行为，不整份重置）。 |
| LK-02 | 场外基金身份 = `fund:CN:<6位代码>` | assetType `fund`、市场命名空间 `CN`、symbol 六位代码（含货币/QDII/LOF 场外份额）。份额类别即 ID；同一产品的 LOF 场内价格是同一 ID 的**独立报价 facet**（providerSymbols 登记场内行情源时 `quotable` 才为 true），NAV/估值走 fund 能力，两类数据独立信封、禁止混算（LOF 场内价 ≠ 场外净值）。不新设 `lof` assetType。ETF 的 NAV 同样经 fund 能力按代码取（可选 facet）。 |
| LK-03 | 板块身份 = `sector:<TAX>:<id>`，group=`board` | taxonomy 进市场命名空间：`sector:THS:<id>`（同花顺板块指数）、`sector:EM:<id>`（东方财富板块，若准入）。kind=`sector`、**group=`board`**——既有 group `sector` 被 11 只美股行业 ETF 占用（`04-instruments.cjs:110-120`），不得复用，避免目录分类混淆。taxonomy 不同的板块**永不合并**（同名不同源是两行）。 |
| LK-04 | 自定义资产机制承载 fund/sector 目录 | 基金/板块不进内置只读目录，走 `market_instruments_custom`（在线检索添加，上限另立 500）；`mktNormalizeCustomInstrument` 的 ID 正则扩为 `^(commodity|futures|fx|crypto|index|equity|etf|fund|sector):([A-Za-z0-9]{1,12}):([A-Za-z0-9._-]{1,32})$`（symbol 字符集不加 `:`——ID 按冒号切分；长度 24→32 容纳板块数字 id；fund 限六位数字、sector 原 P2 探测波后放宽为「字母数字开头＋[A-Za-z0-9_-]、≤32」（新浪 node id 如 hangye_ZA01；仍禁冒号/点/斜杠），逐 assetType 另行收紧）；**R1-A09 C7：group 派生特判——`02-types.cjs:229` 默认 `group: assetType` 会把 sector 条目落进被 11 只美股行业 ETF 占用的旧 `sector` 组，归一化必须对 assetType `sector` 特判 `group:"board"`、对 `fund` 特判 `group:"fund"`**；`MKT_CUSTOM_MARKET_FACTS` 增 `CN={CNY, Asia/Shanghai}`、`THS`/`EM` 同 THS 现值。`customInstrumentsMax`（100）只约束旧三类；新键 `market_funds_max=500`、`market_sectors_max=300` 分别计账（同一存储数组，校验按前缀分桶）。 |
| LK-05 | 14 个新 provider 能力（§2），账本是本地域不是能力 | fund.search / fund.nav.latest / fund.nav.history / fund.estimate / fund.ranking / fund.profile / fund.holdings / sector.list / sector.members / sector.flow / market.breadth / instrument.flow / disclosure.list / forex.bank.rates（CONDITIONAL）/ market.hotTheme（加固轮 LK-05 增补，P3 冒烟留证）。Portfolio 账本是本地计算域（core/10-ledger.cjs），不进能力表、不建路由、不计预算、不向 provider 传持仓。 |
| LK-06 | 新数据源两个，逐端点准入（2026-12-16 维护者决定：tiantian / eastmoney-data / sina-boards / eastmoney-emdatah5 四源默认改为开启，新安装即可用、可逐源关闭；各行 evidence 保留原「默认关闭」决策记录） | `tiantian`（天天基金，fund.* 端点群）、`eastmoney-data`（东方财富数据域，disclosure 端点群先行；与既有 `eastmoney` 快讯源分开登记，互不影响）。**A03 条款审查结论（2026-12-16，S1/provider-reviews/）：push2.eastmoney.com robots 全站 `Disallow: /` → sector.list/members/flow、market.breadth、instrument.flow 的 push2 候选形态一律 BLOCKED，找到非 push2 等价端点（hithink 板块指数等）才可另审；disclosure 五类（lhb/dazong/rzrq/gaoguan/xingu）落 dcdata/data 域、条款未禁，冒烟通过后可登记；tiantian F10 族（nav.latest/nav.history）PUBLIC-NOTICES 可推进，search/profile/holdings/ranking TERMS-SILENT 保守登记；fundgz 无任何公开条款且逐码形态违反 LK-11 批量前置 → 维持 BLOCKED**。准入按 V4-03 先例：免 key 公开端点经「条款核阅 → 引擎真实传输低频冒烟 → 维护者决定」登记；JSONP 响应只允许「严格包装 + JSON.parse」，禁 eval/new Function；正式 NAV 与估值在 UI 上永久分离。旧新浪排行端点不启用。 |
| LK-07 | 桥新增 7 分节（§3） | `funds` / `fundDetail` / `sectors` / `sectorDetail` / `heatmap` / `portfolio` / `dataCenter`；既有 11 分节与其别名不动。`market` 分节增可选 `breadthMarket` 块（全市场广度，独立六元信封，无合法源时缺席——不许拿自选涨跌家数冒充）。 |
| LK-08 | 动作白名单新增 10 个（§4） | `portfolio.create` / `portfolio.rename` / `portfolio.remove` / `portfolio.privacy.set` / `ledger.transaction.preview` / `ledger.transaction.confirm` / `ledger.import.preview` / `ledger.import.confirm` / `ledger.export` / `refresh` 扩 scope（`funds`/`sectors`/`dataCenter`）。基金/板块的自选管理复用 `watch.*`（fund/sector instrument 可加入自选、置顶、分组）。 |
| LK-09 | 账本存储 = `<dataPath>/market-v4/portfolio-v1.json` | schema `raxbox.market.portfolio/1`；同目录 `portfolio-v1.json.lock`（复用 config 锁协议：独占创建、pid 存活判据、双 stat 核 inode）；写入只经挂载动作（唯一权威写路径），revision CAS + 幂等事务 + 原子写（wx 临时文件 + fsync + rename）；损坏只读隔离（`corrupt:true`，不自动重建）；用户显式删除前不清理。凭证/账本互斥：账本文件、快照、日志、诊断一律无金额外泄路径之外的凭据。 |
| LK-10 | 账本精度 = 定点十进制字符串 | 金额/份额/价格以规范十进制字符串过桥与落盘；计算 BigInt 定点（份额/金额 scale=1e8，价格 scale=1e8，净值 scale=1e4，汇率 scale=1e8），中间不丢精度，仅在展示与明确会计舍入处舍入（HALF_UP）；禁 `Number` 累计金额。成本法第一版 = 移动加权平均（按组合×标的×币种）；公式与人工算例见 §5。**R1-A10 修订：** ① `fxRateDecimal` 方向冻结＝「1 单位原币 = fxRate 单位基准币」（组合基准币为 base：CNY/USD=7.2 时 USD 金额 ×7.2 = CNY 金额）；② 账本准入白名单：v1 只接受 `equity|etf|fund` 三类 instrumentId 与现金事件（`sector|futures|fx|crypto|commodity|macro|index` 一律 `unsupported, detail:"ledger-scope"`——乘数/单位语义未冻结前不得套股票公式）；③ REVERSAL 落盘＝type=`REVERSAL` + `supersedesId` + **符号取反的镜像金额**（负数量/负毛额），回放按落盘插入序逐条 replay（单写者锁保证全序）；更正 = REVERSAL + 新交易两条；乱序导入按流水内 `createdAt,seq` 排序后 replay。 |
| LK-11 | 排程与预算（§7） | 基金估值 60–300s（开市）、正式净值按披露日（缺省 TTL 6h）、板块列表 30–120s、成分/资金 60–180s、数据中心按列表（60s–1h 按类型）；隐藏即停，租约复用现有 Demand 机制（订阅族从 4 个扩到 8 个）。日预算：`tiantian` 480、`eastmoney-data` 480、全局 5000 不变。禁止照抄上游 3 秒轮询。 |
| LK-12 | 视图六导航 = 旧 5 页不动 + 新 4 页 | 一级页增 `funds` / `sectors` / `portfolio` / `dataCenter`（共 9 页 + settings/diagnostics 次级）；导航条在窄栏可滚动/收纳；视觉上可将「资讯+日历」「行情」成组但桥层页面 id 与旧路由兼容不变。Chip 增 `multi` 档（容量 3、溢出 `+N` 进 tooltip、只换 UI 不增轮询）与持仓摘要档（隐私门控 opt-in）。 |

## 1. 资产身份与目录扩展（LK-02/03/04）

- `fund:CN:000001`：`kind:"fund"`、`group:"fund"`、`exchange:"OTC"`（LOF 场内 facet 不改 exchange，报价信封自带真实交易所语义）、`timezone:"Asia/Shanghai"`、`currency:"CNY"`（QDII 人民币份额仍 CNY 计价，净值币种随披露）、`quoteUnit:null`、`precision:4`。`quotable` 仅当 providerSymbols 含场内行情源（LOF/ETF feeder）。
- `sector:THS:885338`：`kind:"sector"`、`group:"board"`、`exchange:"THS"`、`timezone:"Asia/Shanghai"`、`currency:"CNY"`、`quoteUnit:"点"`、`precision:2`；`taxonomyId` = exchange 命名空间（THS/EM 不合并）。
- 基金在线搜索（fund.search）与板块列表（sector.list）返回的候选项带 `candidateId`（fund/sector ID）与 `providerSymbols`，进自选走 `watch.add`，落 `market_instruments_custom` 同一数组（LK-04 分桶上限）。
- 内置目录 126 项零改动；内置 `defaultWatch` 不增 fund/sector。

## 2. 能力增补（LK-05；参数白名单按引擎 `MKT_QUERY_PARAMS` 风格）

| capability | params | 语义与铁律 |
|---|---|---|
| `fund.search` | `keyword`(1–32,req) `limit`(1–50,缺省20) `offset`(0–2000) `online`(bool) | 本地（已登记基金检索）优先；online 扇出在册源。返回代码/名称/类型/份额类别；同名不同代码分行。 |
| `fund.nav.latest` | `instrumentIds`(ids 1–32) | 单位净值/累计净值/万份收益/七日年化（货基专用字段，其余 null）/净值日期/披露时间/币种/来源。缺失独立 null；无估值不伪造。 |
| `fund.nav.history` | `instrumentId` `from` `to`(YYYY-MM-DD，跨度≤3年) `limit`(1–1000) | 按观察日去重升序；缺口如实（不插值）；QDII 披露晚于净值日照实双时间。 |
| `fund.estimate` | `instrumentIds`(ids 1–32) | 仅在册估值源返回：`estimatedNav/changePercent/estimateTime/method/source` + `baseNavDate`；无源 → 逐项 `unavailable`。**与正式 NAV 分列，UI 永不同框替代。** |
| `fund.ranking` | `category`(enum) `period`(enum `1w/1m/3m/6m/1y/2y/3y/ytd`) `sort`(`desc/asc`) `offset` `limit`(1–50) `fundType?`(≤16) | 有界分页通用模型；样本不足不参与排名（`sampleInsufficient`）；响应带 `asOf` 与覆盖数。 |
| `fund.profile` | `instrumentId` | 管理人/成立日/类型/规模/费率/风险等级/经理，逐字段带披露日期；无披露不编造。 |
| `fund.holdings` | `instrumentId` `limit`(1–50) | 披露持仓：`disclosureAsOf/publishedAt`、权重合计与覆盖率 `coverage`、`topN`；仅报告期快照，UI 标注非实时。 |
| `sector.list` | `taxonomy`(`THS/EM`，缺省=在册首选) `type`(`industry/concept/region/all`) `offset` `limit`(1–100) | 逐 taxonomy 独立；带 `asOf`。 |
| `sector.members` | `instrumentId` `offset` `limit`(1–100) | 成分行 = 桥行投影（§2 行形状）＋权重（缺失 null）；分页游标含 `sectorId+asOf`。 |
| `sector.flow` | `instrumentIds`(ids 1–32) `window`(`today/5d`) | 净流入/总额/口径 `methodologyId`/币种/覆盖；不同源口径不合并求和。 |
| `market.breadth` | `market`(`CN`) | 涨/平/跌家数、涨跌停家数、成交额合计、`asOf`、覆盖说明；无合法源 → 能力不可用（不造数）。**加固轮实证（eastmoney-emdatah5）：flat/limitUp/limitDown/amountTotal 恒 null——GetUpDownData 的 t/tn/b/rn*/rp* 字段语义未解（上游组件快照缺失），不冒充涨跌停家数；coverage.note 随块下发。** |
| `market.hotTheme` | `limit`(1–50，缺省 20) | 加固轮 LK-05 增补（P3 冒烟留证 run-002/S3/wire-samples3）：热点主题行 `{categoryCode, categoryName, changePercent(CZDF), securityCode, securityName, szdf|null}`；字段面经上游渲染代码确证（dc-nxfxb-index.tsx）；asOf 恒 null（上游无机器可读时刻）。 |
| `instrument.flow` | `instrumentIds`(ids 1–32) `window`(`today/5d`) | 个股资金流；估计流入标注 methodology，不当真实逐笔。 |
| `disclosure.list` | `list`(enum `lhb/dazong/rzrq/gaoguan/xingu/zengfa/peigu/report`) `date?`(YYYY-MM-DD) `instrumentId?` `offset` `limit`(1–50) | 每子列表独立权利审（provider-review 逐端点）；响应带披露日期/来源；外链仅给 https 白名单 `safeUrl`。 |
| `forex.bank.rates` | `bank`(`BOC`) | 现汇买入/卖出、现钞买入/卖出、中行折算价、每 100 外币单位、发布时间；CONDITIONAL——条款/结构化权利核过才准入；参考汇率（Frankfurter）语义不混用。 |

能力登记铁律：每能力在引擎 `MKT_CAPABILITIES` 追加前，必须已具备：验证器（params 白名单）→ provider manifest 声明 → 准入登记表行（默认关）→ 预算行 → 桥投影 → 词典词条 → 定向测试。缺一不登记（端到端贯通才声明可用）。`trading.clock` 同类的本地零请求能力不新增。**每能力登记时的交付物含 `provider-reviews/*.md` 审查记录（spec 04 全字段，含真实响应样本与撤回处理——R1-A09 C5）**。**JSONP 可执行判据（R1-A09 C5）**：逐端点冻结固定回调名白名单（如 `jQuery_xxx` 类按真实抓样钉死）→ 锚定全文正则**单次**匹配 `^callbackName\((.*)\);?$` → 尺寸上限沿用 maxBodyBytes → 回调名不匹配/多次匹配/尾缀不吻合一律 `parse` 拒绝；禁止宽松提取、禁止 eval/new Function。

## 3. 桥新增分节（LK-07；六元信封 `data/source/timing/quality/error/generation` 逐块独立）

| 分节 | 入参白名单 | data 形状要点 |
|---|---|---|
| `funds` | `group?`(`all` \| 自选分组≤32) `keyword?`(≤64) `sort?`(`manual/nav_date/estimate_change_desc/estimate_change_asc/amount_desc/profit_desc/name`) `offset?` `limit?`(1–100，缺省50；**R1-A09 C4：上限冻结 100——100 行 × ~1.3KB ≈ 130KB，512KB 投影安全余量 4×**) | `revision`（自选 CAS，与 watch 共用）、`items[]`＝基金行：行投影 §2 形状 + `fund` 块 `{ navDate, navPublishedAt, unitNav, accumulatedNav, per10kYield, sevenDayAnnualized, estimate:{ estimatedNav, changePercent, estimateTime, source, method, baseNavDate } | null, estimateAvailable:false|true, currency }`（NAV 与 estimate 永远是两个独立块，各有 quality/时间；`navPublishedAt` 为 QDII 披露时刻，缺披露 null）；`fundAmounts` 仅在隐私关时内嵌（份额/成本来自账本，缺失 null）＋ **`pnl` 块（R1-A10 增补）：`{ todayProfit|null, holdingProfit|null, todayRate|null }`，口径冻结——今日盈亏 = 今日可比估值 × 有效份额 − 昨可比估值 × 有效份额 − 当日申赎净额（现金流），任一端不可比 → null；`profit_desc` 排序按 todayProfit，null 排末；隐私开时金额字段全 null+masked**。 |
| `fundDetail` | `instrumentId`(必填) `range?`(NAV 历史窗，≤3年) `tab?`(`overview/holdings/profile`) | `instrument`/`nav`（**形状冻结：`{ navDate, navPublishedAt|null, unitNav|null, accumulatedNav|null, per10kYield|null, sevenDayAnnualized|null, currency, source{}, timing{}, quality{}, error|null }`——货基只有 per10kYield/sevenDayAnnualized，unitNav/accumulatedNav 为 null，不显示伪造价格涨跌**）/`estimate`（独立块，`estimateAvailable:false` 时给人话原因）/`history{points[]}`（观察日序列，缺口径标注）/`rankingSnapshot?`/`holdings{asOf, coverage, rows[]}`/`profile{}`/`related?`（同管理人或同类目，≤8，可解释）/`clock`（QDII 无盘中时钟→null）。 |
| `sectors` | `taxonomy?` `type?`(`industry/concept/region`) `sort?`(`default/change_desc/flow_desc`) `offset?` `limit?` | `taxonomies[]`（在册 taxonomy 及可用性）、`items[]`＝sector 行投影（含 `flow` 独立块或 null）。 |
| `sectorDetail` | `instrumentId`(必填) `tab?`(`members/flow/chart`) | `instrument`/`quote`/`members{asOf, page[], total}`/`flow{window, rows[]}`/`chart`（板块指数分时/K线，能力可达时）/`heatmapTile?`。 |
| `heatmap` | `universe`(`hsa`=沪深全A `sector`=`industry`) `metric?`(`amount/weight`) `limit`(≤300) | `{ asOf, weightMetric, universeSize, eligibleCount, coverage, tiles:[{instrumentId, weight|null, changePercent|null, amount|null}] }`；tile 数 ≤300，缺权重单列 `weight:null`（不造权重）；布局在视图算。 |
| `portfolio` | 无（全量组合列表随帧） | `{ privacy:{on:false}, baseCurrency:"CNY", portfolios:[{id,name,revision,currency,costBasis:"WAC", counts, totals:{marketValue|null, cost|null, unrealized|null, realized|null, coverage}}] }`——金额按 privacy 遮蔽（`masked:true`，字段值为 null＋`masked` 标记）；`valuation` 逐标的独立块（价格缺失→`partial` 覆盖率，不见 0）。 |
| `dataCenter` | `list`(enum，必填) `date?` `instrumentId?` `offset?` `limit?`(1–50) | `{ list, date|null, rows[], page{offset,limit,total}, sources[], coverage }`；行形状按子列表各自冻结（S6 逐型补 specs 附录）；外链行 `safeUrl` 白名单直开。 |

`market` 分节增可选块 `breadthMarket: block({ up, flat, down, limitUp, limitDown, amountTotal|null, asOf, coverage })`（来源准入后才有；缺席=无该块，不是空数据）。
  - 冻结口径（加固轮 R2-OBS-6）：`up` / `down` 为**非负整数**家数（上游给负数或小数属明显垃圾，解析端拒该行、不凑数）；`flat` / `limitUp` / `limitDown` 恒 null（字段语义未解，不冒充），`amountTotal` 上游无则 null。
`market` 分节增可选块 `hotTheme: block({ rows[], asOf|null })`（加固轮 LK-07 增补；同缺席制＝无源键不出现）。

**watch 分节对 fund/sector 行的冻结口径（R1-A09 C1）**：watch 分节保持纯 quote 管线不变——无场内报价 facet 的基金行在自选页如实显示 `unavailable`＋`no-source` 原因（与目录内无源资产同口径），估值/净值只在 `funds` 分节呈现；不自选页不做 fund 块内嵌（载荷与语义双重隔离）。LOF/ETF 场内报价行的 `quote` 块增 `venueExchange` 字段（R1-A09 C6）：`"SZSE"|"SSE"|"HKEX"|…|null`＝该报价的真实交易所；行级 `exchange` 字段保持注册语义（`OTC`）不变——行情语义只进报价信封，不冒充资产注册事实。

入参校验、错误码、`invalid-input` detail、128KB 视图 LRU、queryKey（含新维度 `list/tab/taxonomy/universe`）全部沿用契约 A 硬规则。

**底契约 `detail` 分节增补（R1-A10）**：`detail` 分节入参增可选 `flow?:boolean`——true 且个股资金流能力已准入时，data 增 `flow` 独立块 `{window, rows[], methodologyId, currency, source{}, timing{}, quality{}, error|null}`（六元独立；能力未准入/无源时该块缺席，不带错误噪音）；`instrument.flow` 的桥位就在这里，数据中心与个股详情共用同一能力。

## 4. 动作增补（LK-08；全部同步校验后才触盘/引擎）

| 动作 | 参数 | 语义 |
|---|---|---|
| `portfolio.create` | `name`(1–24，同组名校验风格) `baseCurrency?`(缺省 CNY) | `data:{ id, revision }`；组合数上限 20（`portfolios-max`）。 |
| `portfolio.rename` | `portfolioId` `name` | |
| `portfolio.remove` | `portfolioId` `confirm:true` | 删除前落 `.bak` 单份（覆盖式），`data:{ revision, backup:"portfolio-v1.json.bak" }`；确认词缺省 → `invalid-input, detail:confirm`。 |
| `portfolio.privacy.set` | `on:boolean` | 写 `market_privacy_mode`；同一事务（锁内）。 |
| `ledger.transaction.preview` | `portfolioId` `tx{type, instrumentId?, tradeDate, quantityDecimal?, unitPriceDecimal?, grossDecimal?, feeDecimal?, currency, fxRateDecimal?, note?}` | 不落盘；`data:{ token, summary{效力、影响（份额/成本/已实现/现金), warnings[]}, ttlMs:300000 }`；token 单槽、绑摘要哈希+revision，5 分钟。**R1-A09 C3：token 存于执行 preview 的那个挂载进程内存——跨窗口 confirm 必然 `token-expired` 且不落盘，属预期行为不是缺陷；§11 有对应反例。** |
| `ledger.transaction.confirm` | `token` `expectedRevision:int` | CAS；成功 `data:{ revision, txId }`，token 一次性作废；失败（conflict/busy/写失败）token 放回可携新 revision 重试。 |
| `ledger.import.preview` | `portfolioId` `json:string`(≤256KB) 或 `csv:string`(≤256KB) | 白名单字段、重复 id 检测、公式注入防护（CSV 前缀消毒见 §5）；`data:{ token, summary{valid, rejected[], duplicates[], impact} }`。 |
| `ledger.import.confirm` | `token` `expectedRevision` | 单事务整批提交；异常不产生半导入。 |
| `ledger.export` | `portfolioId` `format`(`json/csv`) `confirm?:boolean` | `data:{ payload:string, revision }`（脱敏：不含凭据、不含行情原文）；下载经宿主 `downloadFile`。**R1-A09 C2：隐私门——`market_privacy_mode:on` 且无 `confirm:true` → `ok:false, error:{code:"privacy-locked"}`（词典词条「隐私模式已开启，确认导出明文金额」），带 confirm 二次确认后放行并记审计计数。** |
| `refresh`（扩展） | scope 增 `funds`/`sectors`/`dataCenter`，`dataCenter` 带 `list` | 绕 TTL 不绕预算/熔断；只刷当前页。 |

基金/板块动作复用：`watch.add/remove/setChip/reorder/group.*`（fund/sector ID 合法性按 §1 形态校验）；`fund.search` 候选添加 = `watch.add`（先经 `instrument.custom.add` 语义落自定义表——合并为一个动作 `watch.add` 内部完成落表+加自选，`candidateId` 直收）。

**预警 × fund/sector 冻结立场（R1-A10）**：预警引擎只评估报价样本（`evaluateQuote` 只吃 `quote.batch` 流，NAV/估值不进样本流）——因此：① 无场内报价 facet 的纯场外基金：`alert.create` → `unsupported, detail:"no-quote-source"`，UI 在基金详情/基金行不出现预警入口（不放假按钮）；② 有场内 facet 的 LOF/ETF 与板块指数（报价源可用时）：照常可布防，无源时同样拒绝；③ 纯 NAV 阈值预警（按净值触发）v1 **不做**——真实净值披露频率低（日级）且估值源 BLOCKED，做了就是永不触发或误导，留待有合法披露推送源后另立 ADR。

## 5. 账本域（LK-09/10；算例为验收硬锚）

- 事件类型 v1：`OPENING / BUY / SELL / SUBSCRIBE / REDEEM / DIVIDEND_CASH / DIVIDEND_REINVEST / SPLIT / FEE / ADJUST / REVERSAL`（`MERGE/TRANSFER/DEPOSIT/WITHDRAW` 留待扩展，先不支持即拒绝 `unsupported`）。申购赎回 `status: PENDING|CONFIRMED`；PENDING 不计份额不入持仓市值，确认时按实际净值/费用/有效日转正；失败/取消不进持仓。
- 定点：份额/金额 1e8、价格 1e8、净值 1e4、汇率 1e8；十进制串校验 `^-?(0|[1-9]\d*)(\.\d{1,8})?$`（金额）与份额同；负数量仅 `REVERSAL` 派生内部使用，用户输入负数 → `invalid-input`。
- 成本（移动加权平均，按组合×标的×币种）：买入成本 += `qty×price + buyFee`；卖出结转 `allocated = round8(remainingCostBefore × sellQty ÷ qtyBefore)`（**舍入点冻结：此除法在 scale=1e8 HALF_UP 一次**，`realized = proceeds − sellFee − allocated`；余量成本 = `remainingCostBefore − allocated` 保持原精度；总量归零时残余舍入差并入最后一次已实现；持仓不足拒绝（`insufficient-position`）。avgCost 永不落盘——任何时刻由 remainingCost/remainingQty 派生，避免双真相。
- 市值 = 有效数量 × 有效最新价/净值 × 乘数(1)；未实现 = 市值 − 剩余成本；已实现 = 卖出结转 + 现金分红；费用只计一次。今日收益 = (今日可比估值 − 昨可比估值) − 净外部现金流，缺任一端 → null（不冒充 0）。FX：方向 `base/quote` 显式；历史成本用交易日 FX、估值用当前 FX；缺 FX 时原币照算、基准币汇总 `partial`（不硬加汇率）。
- 验收算例（specs/05 §「参考测试算例」1–5 全部原样为测试向量，含拆股 2:1、USD/FX 920、基金 792 份额、赎回费单列）。
- 时间三态冻结口径（加固轮 R2 CONCERN 收口）：tradeDate 允许早于 createdAt（历史补录合法）；允许未来 tradeDate（预约录入，估值按有效日）；confirmedAt < createdAt 不禁止（补录确认场景）——引擎零时序约束是冻结口径。revision 单调校验仅在进程内 CAS 生效；跨重启回退（.bak 恢复）是合法恢复路径，不设跨进程高水位（会隔离恢复件）。
- 导入安全：CSV/JSON 严格白名单；单元格前缀 `= + - @ \t` 制表符开头 → 退出公式模式（前置 `'`）并在 summary 报告；重复 id → `duplicates[]`；每组合上限 200 持仓、10000 流水、文件 ≤1MB。
- 原子性与恢复：锁内「读 → 校验 → 临时文件(wx) → fsync → rename → 读回校验」；失败删临时不改原文件；损坏（JSON 解析失败/schema 不符）→ 只读隔离 `corrupt:true`＋`.corrupt-<ts>` 留证，UI 给恢复引导（从 .bak 或导出重建），不自动覆盖。

## 6. 配置增补（schema 仍为 4；旧端「未知键保留」通道）

```
"market_privacy_mode": false,                    // 资产金额遮蔽（Chip/浮层/页面同步；仅遮挡非加密）
"market_chip_mode": "detail"                     // 枚举增 "multi"（容量 3 固定、溢出+N）
"market_portfolio": { "enabled": false, "lastPortfolioId": null }   // enabled 仅控制导航入口可见性（有组合自动为 true）
```
（`market_funds_max`/`market_sectors_max` 是常量不是配置；自选分组/成员复用 `market_watchlist`，fund/sector ID 直接进 items/memberships。）

归一规则：`market_privacy_mode` 非法按 false；`market_portfolio` 非对象整键忽略；`market_chip_mode:"multi"` 在自选 <2 时按 `detail` 生效（诊断计数）。

**新键写路径矩阵（R1-A09，不变量#3 修订）**：
- `market_privacy_mode`：只经挂载动作 `portfolio.privacy.set` 写（锁内同事务）；浮层设置面板的隐私开关**不走主进程域 `market-config-set`**（其 patch 白名单对未知键整体拒绝，底契约 B §8）——面板要显示隐私状态就读 `market-v4-status.json` 新增同名字段。`market-config-set` 白名单**增补 `market_privacy_mode` 一键**（面板或域层确需直写时用；Main 独占改动，两侧行为同步钉进 roundtrip 用例）。
- `market_portfolio`：挂载内部派生维护（`enabled`＝存在组合即 true），无任何外部写路径。
- `market-config-reset` 对新键语义：抹回默认（隐私揭示为 false 属预期）；账本文件独立命名空间存活，组合列表重开 UI 后照常可见，无需迁移。
- 回退旧挂载：新键按「未知顶层键原样保留」通道存活，行为不变。

## 7. 需求族、TTL、预算（LK-11；R1-A09 B1 修订后版本）

- **开市感知机制（C7）**：现有 scheduler 无任何交易状态钩子（`services/03-scheduler.cjs` 零 marketStatus 命中）——「开市 TTL」的落点＝Main 在 scheduler 引入 `trading.clock` 本地零请求钩子：目标资产/市场全部闭市时冻结轮换类采集（quote/fund.estimate/sector.*），披露类（fund.nav.latest/disclosure.list）照常按披露 TTL。闭市冻结时 UI 如实显示「休市」而非「实时」。
- Demand 订阅族 4 → **10**：`quote.batch` / `chart.*` / `calendar` / `news` ＋ `fund.estimate`(可见基金行) / `fund.nav.latest`(披露 TTL，可见基金行) / **`sector.list`(板块页可见)** / `sector.flow`(可见板块行) / `disclosure.list`(数据中心当前列表) / **`market.breadth`(市场页可见)**。`view.visibility` 参数扩展：`rows` 继续承载 fund/sector id（ID 形态自识别），`funds?:boolean`、`sectors?:boolean`、`dc?:{list}`。
- **fund.estimate 登记前置条件（B1）**：上游估值是逐基金一请求（fundgz 逐码 URL），30 只 × 120s × 4h 开市 = 3,600 请求/日，对 240 的估值子硬顶只够 16 分钟——**逐码端点数学上不可用**。冻结：`fund.estimate` 只有在准入一个「单 HTTP 覆盖整页可见基金」的批量端点后才能登记；找不到批量端点则估值能力整体 BLOCKED（UI 人话说明），绝不按逐码端点登记。
- 典型一天算式（冻结预算的自洽性校验基线）：tiantian = nav.latest 批量(1 请求/32 只，6h TTL ≈ 8/日) + estimate 批量(1 请求/页，120s × 4h ≈ 120/日，子硬顶 240) ≈ 128/日 ≤ 480 ✅；eastmoney-data = breadth(60s×4h=240) + sector.list(120s×4h=120) + sector.flow(180s×4h=80) + disclosure(3600s≈4) = **444/4h ≤ 480**——注意这是「开市 4 小时且全程页面可见」的极限值，闭市冻结（机制见上）后实际远低；detail 页 instrument.flow 另计 80/4h。**预算触顶后的 UX 冻结：沿现有「静默让位」引擎语义，但 UI 必须可见——被让位的分节显示 stale + 「今日额度已让位」人话文案（词典词条进 S2 交付），不得冒充实数据。**
- TTL：`fund.estimateMs=120s`（开市）/后台×4；`fund.navMs=6h`（披露日粒度）；`sectorListMs=120s`；`sectorFlowMs=180s`；`breadthMs=60s`；`disclosureMs=3600s`（lhb/大宗/融资融券按交易日，新股/研报 6h）。全部「未显示不采、隐藏即停、手动刷新绕 TTL 不绕预算」。
- 预算 perProvider 追加：`tiantian: 480`、`eastmoney-data: 480`；能力级缺省 `freePerCapability 3000` 不变；`fund.estimate` 在 tiantian 桶内单独 240 硬顶（估值是高频面）。

## 8. 文件所有权（S2–S6 并行纪律；共享文件 Main 串行）

| 角色 | 独占写 | 禁区 |
|---|---|---|
| Main | `01-admission.cjs`、`00-const.cjs`、`02-types.cjs`、`04-instruments.cjs`、`extension-market.cjs`（挂载桥）、`sync_plugin.py`/构建器、specs、版本号 | — |
| A04（基金+行情目录） | `providers/16-tiantian-fund.cjs`、`services/07-funds.cjs`、`core/08-fund-types.cjs`、`src/market-view/3x-funds-*.js` 分片、`tests/market-fund-*.test.cjs` | 准入登记表、挂载、别线分片 |
| A05（板块+数据中心） | `providers/17-eastmoney-data.cjs`、`services/08-sectors.cjs`、`services/09-disclosure.cjs`、`core/09-board.cjs`、`src/market-view/4x-sectors-*.js`、`5x-dc-*.js` 分片、`tests/market-sector-*.test.cjs`、`tests/market-dc-*.test.cjs` | 同上 |
| A06（账本） | `core/10-ledger.cjs`（纯函数+schema）、`src/market-view/6x-portfolio-*.js` 分片、`tests/market-ledger-*.test.cjs` | 挂载（账本文件 I/O 在挂载，Main 写） |
| A07（UI/设计） | `src/market-view/0x-shell-*.js`、`9x-nav-*.js`、共用组件分片、设计 token | 页面逻辑分片（A04/A05/A06/A08 各自页面） |
| A08（宿主/Chip/资讯/预警/AI） | `src/overlay/05-market-*.js` 增量、`src/market-view/7x-news-*.js`、chip 分片 | 挂载动作（Main） |
| A09/A10 | 只写审查证据与专项测试（`tests/*red-*.test.cjs`） | 产品代码 |

版本号纪律：动 `src/overlay` 分片时升 overlay VERSION 号（现行台账规则）；引擎/挂载/视图改动走构建器重建产物，`sync_plugin.py` 六清单同步。

## 9. 兼容与回滚

- 旧挂载 + 新视图：新分节请求 → `invalid-input, section`（视图判空降级，显示「此功能需更新插件」）；新动作同。新视图 + 旧挂载：同前（热文件先于冷文件的既有纪律不变）。
- 回滚：本线全部改动在独立分支；单提交粒度回滚；账本文件独立命名空间（`portfolio-v1.json`），回退版本不读不写不删；`market_instruments_custom` 里 fund/sector 条目对旧代码=非法形态丢弃（计数诊断），不破坏其余自定义资产。
- Windows：账本/锁/凭据路径全部走既有 `deps.runtimeDir` 与 dataPath 抽象；Named Pipe 仍 fail-closed（G11 现状不变）。

## 10. S1 退出标准对照

- [x] 本文件冻结（ID/能力/分节/动作/账本/预算/所有权/兼容）
- [ ] 视图机械拆分逐字节等价（并行子代理执行中）
- [x] A03 条款审查（push2 robots BLOCKED／tiantian F10 可推进／disclosure 待冒烟）已并入 LK-06
- [x] 受控冒烟计划冻结（S1/provider-reviews/smoke-plan.md：≤30 请求、单端点 ≤3 次、间隔 ≥5s、引擎 transport、负清单 fundgz/push2/fundmobapi/登录态）
- [ ] 冒烟执行与准入登记（S2 首个集成提交前置）
- [ ] 挂载 SNAPSHOT_SECTIONS/ACTIONS 常量扩展 + 参数校验（S2 首个集成提交）
- [ ] R1 设计对抗审查（A09/A10 各一轮）通过
- [ ] 现有 722 用例基线不回归 + 新契约负向测试计划（§11）

## 11. 新契约负向测试计划（S2 起逐项落地，先红后绿）

| 族 | 必须有的反例 |
|---|---|
| 身份 | `fund:CN:12`（非六位）拒；`sector:THS:abc_`（非法字符）拒；`fund:CN:000001` 与 `equity:SZSE:000001` 不互斥、不合并；同代码基金与 ETF 两行并存；旧三类上限 100 不被新类挤占 |
| 能力门 | 未准入源请求 `fund.nav.latest` → `unavailable`+`admission`；BLOCKED 期 `disclosure.list` 全子列表 → 逐项 `unsupported`；`fund.estimate` 无源 → 逐项 unavailable（不是整节失败） |
| 分节 | 未知 `list` 值 → `invalid-input, detail:list`；`heatmap.limit>300` → 钳制或拒绝（择一冻结后钉死）；`portfolio` 在 privacy:on 时金额全 null+masked，且导出动作被 privacy 门拦截需二次确认 |
| 账本 | 负数量输入拒；超额卖出拒（`insufficient-position`）；同 revision 双写一方 `conflict` 且文件未动；损坏文件 → `corrupt:true` 不自动重建；PENDING 申购不进持仓；拆股 2:1 后成本不变；CSV `=SUM(...)` 前缀消毒；幂等 token 重放拒（`token-expired`） |
| 并发 | 两窗口同时 `ledger.transaction.confirm` 恰一成功；锁被占 → `busy` 且不等待死锁；进程终止后临时文件不残留（重启首读清理）；**A 窗 preview → B 窗 confirm → `token-expired` 且不落盘（token 进程作用域，R1-A09 C3）** |
| 兼容 | 旧挂载收新分节请求 → `invalid-input`；`market_chip_mode:"multi"` 在旧归一下回退 `detail` 不整份重置；`market_instruments_custom` 混入 fund 条目被旧代码丢弃时其余条目无损；**watch 自选里 fund/sector 条目：新挂载正常（无源行如实 unavailable），旧挂载悬空成员按既有悬空清理规则处理不占死容量（R1-A09 C1）** |
| 投影 | **`funds` 分节 `limit>100` → `invalid-input, detail:"limit"`（R1-A09 C4）**；100 行满页投影字节实测 ≤200KB（S2 集成时实测钉住） |
| 隐私 | privacy:on 时 `ledger.export` 无 confirm → `privacy-locked`；funds/portfolio 行金额字段全 null+masked；诊断/日志无金额 |
| 词典 | 新错误码/门结论/能力标签全部有词条；缺词条时原样上屏不出空位 |
