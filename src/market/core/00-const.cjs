/* core/00-const.cjs —— 常量与限额。
 * 加载期零 I/O、零网络、零定时器；全部只读常量。 */
"use strict";

/* 网关协议版本：V4.0（Market V4.0 Native Market Workspace）起为 2——移除 mcp 角色（NO_MCP），
 * 握手按版本严格相等校验：旧 v=1 客户端（含旧版插件的 peer）一律 bad_version，不跨版本混跑。 */
const MKT_PROTOCOL_VERSION = 2;

/* 出站主机白名单：在册数据源的端点主机，且仅此清单。
 * 其余主机一律拒绝（network + detail="host-not-allowed"），不发请求。
 * V4（2026-12-09）：mcp.jin10.com 随金十退役（上游 MCP-only，NO_MCP）移出；新增 CoinGecko、
 * 2026-12-12：金十解禁（登记表 APPROVED、需凭据、默认关闭），mcp.jin10.com 重新入册——适配器自己讲 MCP，
 * 与网关协议去掉 mcp 角色无关（NO_MCP 约束的是网关协议，不是某个上游的接口形态）。
 * Coinbase Exchange、Frankfurter、美国财政部收益率曲线、FRED（官方 API + 公开图表端点）、美联储官方 RSS；
 * 凭据门控的 tickflow / finnhub 主机在册但默认关闭且缺凭据不登记。2026-12-17：bls / twelvedata 按用户令
 * 退役出登记表（适配器留档不注册；api.twelvedata.com 主机白名单行与预算/凭据档保留，供将来复用）。
 * 2026-12-12：同花顺金融数据（fuyao.aicubes.cn，官方 REST、用户自备
 * API Key）随「参考 Financial-API 查缺补漏」入册——需凭据、默认关闭、缺 Key 不登记不发请求。
 * 无原型宿主：查表只认自有属性，"__proto__"/"constructor" 穿透不了。 */
const MKT_HOSTS = [
  "hq.sinajs.cn",
  "stock2.finance.sina.com.cn",
  "quotes.sina.cn",
  "qt.gtimg.cn",
  "web.ifzq.gtimg.cn",
  "ifzq.gtimg.cn",
  "np-listapi.eastmoney.com",
  "api.coingecko.com",
  "api.exchange.coinbase.com",
  "api.frankfurter.dev",
  "home.treasury.gov",
  "api.stlouisfed.org",
  "fred.stlouisfed.org",
  "www.federalreserve.gov",
  "api.tickflow.org",
  "api.twelvedata.com",
  "finnhub.io",
  "mcp.jin10.com",
  "fuyao.aicubes.cn",
  /* LeekFund 线（LK-06，2026-12-16）：天天基金 F10 族与东财数据中心披露族。
   * push2.eastmoney.com robots 全站 Disallow（A03 条款审查）→ 永不入册；
   * fundgz.1234567.com.cn 无条款且逐码形态违反批量前置 → 不入册。
   * 2026-12-16 维护者决定：四源默认改为开启（新安装即可用）；登记表各自行保留原「默认关闭」决策记录。 */
  "fund.eastmoney.com",
  "fundf10.eastmoney.com",
  "datacenter-web.eastmoney.com",
  "fundsuggest.eastmoney.com",
  /* P2 探测波（2026-12-16）：新浪板块族（SP-7/8 冒烟 PASS、host 无 robots）与东财 f10 现代接口（SP-9，
   * lsjz 历史净值、需 Referer fundf10——技术要求如实入册，不是许可）。 */
  "vip.stock.finance.sina.com.cn",
  "api.fund.eastmoney.com",
  /* P3 探测波（2026-12-16）：东财牛熊风向标 emdatah5（涨跌家数 GetUpDownData + 热点主题 GetHotTheme，
   * 受控冒烟 200；robots.txt 404——无禁抓声明，A03 条款口径如实记「无 robots」）。 */
  "emdatah5.eastmoney.com",
];
const MKT_HOST_SET = Object.create(null);
for (const h of MKT_HOSTS) MKT_HOST_SET[h] = true;

/* 只认自有属性的查表（总纲 §4.1 冻结符号）：品种表/主机表/限额表都是普通对象，
 * 查表必须过 hasOwnProperty，否则 "constructor"、"toString"、"__proto__" 会被当成已知键。 */
function mktIsOwn(table, key) {
  return table && typeof table === "object" && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}

/* 金十 MCP 端点（providers/05-jin10.cjs）：Streamable HTTP，Bearer Token 只走 Authorization 头。
 * 2026-12-12 解禁：主机在册；缺 Token 不登记、不发请求。 */
const MARKET_JIN10_URL = "https://mcp.jin10.com/mcp";

/* 限额（总纲 §6 表逐项） */
const MKT_LIMITS = {
  queryTotalMs: 10 * 1000,            // 单次查询总 deadline（含排队与解析）
  requestMs: 5 * 1000,                // 单请求超时 = min(5000, 剩余预算)
  idleMs: 5 * 1000,                   // 单跳空闲兜底
  maxHops: 2,                         // 重定向最多跳数
  urlMax: 512,
  maxBodyBytes: 2 * 1024 * 1024,      // 最大响应体；manifest 更严者从其值
  memoryBudgetBytes: 5 * 1024 * 1024, // L2 + last-good 合计（序列化字节记账）
  l2Max: { quote: 128, intraday: 32, ohlc: 32, calendar: 4, news: 8, newsPageItems: 200, macro: 16, fundamental: 96 },   // fundamental 16→96（LeekFund 线：fund.nav.latest 桶，基金上限 500/页 100 下缓存不再抖动；条目 ~200B，96 项 < 20KB）
  concurrency: { global: 4, perProvider: 2 },
  queueMax: 64,                       // 并发闸排队硬上限（ADR D22）：满即 unavailable+queue-full，不入队无限等
  candidatesMax: 3,
  batchMax: 32,
  subscriptionsMax: 64,
  watchlistMax: 200,                 // V4：自选容量 50 → 200（PRODUCT 建议、G13 性能场景同口径；批量仍按 32 分片）
  highFreqMax: 12,
  overviewMax: 12,
  customInstrumentsMax: 100,          // V4：用户经在线搜索添加的自定义资产上限（仅标识符，不含行情）
  fundsMax: 500,                      // LK-04：自定义场外基金条目上限（与旧三类分桶计账）
  sectorsMax: 300,                    // LK-04：自定义板块条目上限
  portfoliosMax: 20,                  // LK-08：组合数量上限（portfolio.create 拒绝第 21 个）
  ledgerHoldingsMax: 200,             // LK-09：单组合持仓上限
  ledgerTxMax: 10000,                 // LK-09：单组合流水上限
  ledgerFileMaxBytes: 1024 * 1024,    // LK-09：账本文件字节上限
  watchGroupsMax: 24,                 // V4：自选分组上限（含系统分组「全部」）
  chartBarsMax: 320,                  // V4：日线请求上限（周/月线由日线聚合）
  searchPageMax: 50,                  // V4：目录本地检索单页上限
  calendarWindowMaxMs: 62 * 24 * 3600 * 1000,   // V4：日历显式时间窗上限（约两个月）
  // probeLeaseMs：半开探针的租期。路由器在 gate 放行探针之后、回写结果之前退出（又不归还槽位）时，
  // 探针位会一直被占着；租期远大于单请求总 deadline，超期按「探针丢失」重新放行（不计失败、不升冷却）。
  breaker: { failureThreshold: 3, cooldownBaseMs: 60 * 1000, cooldownMaxMs: 30 * 60 * 1000, jitterFraction: 0.1, probeLeaseMs: 30 * 1000 },
  rateLimitDefaultMs: 60 * 1000,      // 429 缺 Retry-After 时的缺省冻结
  latencySamples: 256,                // P50/P95 环形样本容量
  freshness: { liveMs: 120 * 1000, delayedMs: 10 * 60 * 1000 },
  backoff: { stallThreshold: 3, factor: 2, maxIntervalMs: 15 * 60 * 1000 },
  sleepJumpMs: 60 * 1000,             // 时钟跳变超过该值按睡眠恢复合并排程
  futureSkewMs: 5 * 60 * 1000,        // 上游时间超前容忍
  intradayMaxAgeMs: 48 * 3600 * 1000, // 1h 分时窗内各点相对最新点的跨度上限
  intradaySeriesMaxAgeMs: 16 * 24 * 3600 * 1000, // 分时序列「已死」判定：最新一点距现在的上限（周末与长假休市不算死，照常返回）
  intradayDepthSpanMs: 16 * 24 * 3600 * 1000, // 分时深度窗（4h/1d：240–320 根 m5 ≈ 5–7 个 A 股交易日）的自然日跨度上限（含周末与长假）
  // 单点报价的离群守卫：16 个自然日，与分时/日K 序列守卫（intradaySeriesMaxAgeMs）同口径（ADR D30）——
  // 超长假（春节 8 天等）尾段上游返回的最近收盘报价是合法降级数据，旧 7 日口径会把整行丢弃呈错误态
  quoteMaxAgeMs: 16 * 24 * 3600 * 1000,
  requestIdMax: 64,
  newsCursorMax: 64,
};

/* TTL 默认值（总纲 §6；数据源准入条款更严时从其值；没有条款的源按默认值执行）。
 * 芯片 = refreshBaseSeconds（配置，30–120s，默认 30）；后台（background）TTL × 4。 */
/* V4 引擎自报身份（transport 缺省 UA；适配器可自带覆盖）。诚实标识、可被服务方识别与限流，不伪装浏览器
 * 或别家客户端。带项目地址：这是自动化客户端的通行礼节（对方可据此联系维护者），也是 FRED 公开图表端点
 * 的放行条件——实测不带地址的标识、缺省 UA、浏览器 UA 一律被重置连接（s2/wire-samples/probe/ua-matrix.log）。 */
const MKT_USER_AGENT = "RaxBox-Market/4.0 (+https://github.com/ByteRax/zcode-token-usage-statusbar)";
/* 重定向之后允许保留的请求头（白名单，小写比较）：只留无凭据的通用协商头。 */
const MKT_REDIRECT_SAFE_HEADERS = /^(accept|accept-encoding|accept-language|content-type|content-length|user-agent)$/i;

const MKT_TTL = {
  chipMs: 30 * 1000,
  watchlistMs: 120 * 1000,
  intradayMs: 30 * 1000,
  calendarMs: 6 * 3600 * 1000,
  newsMs: 5 * 60 * 1000,
  newsSearchMs: 10 * 60 * 1000,
  ohlcMs: 10 * 60 * 1000,
  backgroundMultiplier: 4,
  /* LeekFund 线（LK-11）：估值/净值/板块/披露族。开市感知由 scheduler 的 trading.clock 钩子落实（闭市冻结轮换类）。 */
  fundEstimateMs: 120 * 1000,
  /* LK-11/C7：闭市冻结的复查节拍。轮换类被冻结时不采集，但 nextAt 推到 now+该值——开市后 ≤60s 自动恢复；
   * 时钟判定若有漂移，损害也被这个有限节拍兜住（不会一次性冻结到永远）。 */
  marketClosedRecheckMs: 60 * 1000,
  fundNavMs: 6 * 3600 * 1000,
  sectorListMs: 120 * 1000,
  sectorFlowMs: 180 * 1000,
  breadthMs: 60 * 1000,
  /* 加固轮（2026-12-16）：热点主题慢变快照——5 分钟一拍足够（涨跌家数 breadthMs 60s 沿用）。 */
  hotThemeMs: 300 * 1000,
  disclosureMs: 3600 * 1000,
};

/* 本地日预算（发起即计；UTC+8 自然日 0 点换日；只是本地让位预算，不代表服务端余额）。
 * 金十：报价 50 / 分时 30 / 搜索 30；免费源每能力 3000；全局 5000。
 * 注意批量的一次 execute 可能发多个 HTTP（同花顺按股票 / 指数 / 场内基金三族端点、按 URL 长度分段）：预算按真实出网计。 */
const MKT_DAILY_BUDGET = {
  global: 5000,
  freePerCapability: 3000,
  jin10: { "quote.latest": 50, "chart.intraday": 30, "news.search": 30 },   // 金十真实日额度未查证（tools/list 无额度说明）：沿用保守自设硬顶
  /* V4 各源每能力本地日预算：不采信营销额度，按「够一个工作区用一天」的保守值自设硬顶（超限静默让位）。 */
  perProvider: {
    coingecko: 480,     // 公开档按 IP 共享限流：每 3 分钟一次的上限
    coinbase: 1440,
    frankfurter: 240,   // 每日参考价
    ustreasury: 240,    // 按年度文件取（一个文件覆盖全部期限），每 6 小时一轮绰绰有余
    fred: 480,
    fednews: 240,
    tickflow: 300,
    finnhub: 480,
    twelvedata: 480,
    hithink: 480,        // 官方未公布额度（「以账号授权为准」）：与同类凭据源同一保守硬顶
    /* LeekFund 线（LK-11，2026-12-16）：预算语义=每 (源×能力×日) 平铺（与既有 limitOf 同构）。
     * 估值批量前置（契约 §7）下实际用量 ~120/日，余量大；触顶后 UI 显示「今日额度已让位」。 */
    tiantian: 480,
    "eastmoney-data": 480,
    /* 加固轮 emdatah5 波（2026-12-16）：两能力各 60s/300s TTL，实际用量远低；沿用同类免费源保守硬顶。 */
    "eastmoney-emdatah5": 480,
  },
};

/* 能力集合（契约分册 §1；常量名沿用，V4 起为全部在册能力）：
 * V3 的 9 个 + V4 新增 4 个——macro.series（宏观序列，美国财政部收益率曲线 / FRED）、fundamental.snapshot（基本面快照，
 * 凭据门控）、calendar.trading（上游交易日历交叉核对，凭据门控）、trading.clock（本地经验证交易时钟，零请求）。
 * 本地能力（零请求）：instrument.search（目录检索；online=true 时才并入在线源）、trading.clock。 */
/* LeekFund 线（LK-05，2026-12-16）：13 个新能力名先行冻结（参数白名单见下），端到端贯通前
 * 无任何 provider 声明 → 路由 fail-closed 全部 unavailable，不发请求不注册。
 * forex.bank.rates（BOC 牌价）条款未审，暂不列名。
 * 加固轮 LK-05 增补（2026-12-16）：market.hotTheme（牛熊风向标热点主题）随 emdatah5 波入册——
 * P3 受控冒烟实证：goal-evidence/leekfund-v2-20261216/run-002/S3/wire-samples3/emdatah5-hottheme.txt
 * （GetHotTheme 200，CategoryCode/CategoryName/CZDF/SecurityCode/SecurityName/SZDF 六字段经上游渲染代码
 * run-001/S0/upstream-src/dc-nxfxb-index.tsx 确证）；源 eastmoney-emdatah5 同波登记（2026-12-16 维护者决定默认开启）。 */
const MKT_CAPABILITIES_STAGE_A = [
  "instrument.search", "quote.latest", "quote.batch", "chart.intraday",
  "chart.sparkline", "calendar.economic", "news.feed", "news.search", "chart.ohlc",
  "macro.series", "fundamental.snapshot", "calendar.trading", "trading.clock",
  "fund.search", "fund.nav.latest", "fund.nav.history", "fund.estimate",
  "fund.ranking", "fund.profile", "fund.holdings",
  "sector.list", "sector.members", "sector.flow",
  "market.breadth", "instrument.flow", "disclosure.list",
  "market.hotTheme",
];
const MKT_CAPABILITIES = MKT_CAPABILITIES_STAGE_A;
/* 不出网的本地能力：不建路由、不计预算，登记表不为其列源。instrument.search 是「本地优先 + 在线扇出」的
 * 混合能力：目录检索恒本地零请求，只有 params.online=true 才逐个在册在线源各发一次。 */
const MKT_LOCAL_CAPABILITIES = ["trading.clock"];
/* LK-11/C7（2026-12-16）：轮换类能力族——目标市场全部闭市时冻结 due 采集（订阅保留、开市自动恢复，
 * marketClosedRecheckMs 节拍兜底复查）。披露类（fund.nav.latest / disclosure.list / calendar / news / quote 族）
 * 不在族内，闭市照常按披露 TTL 采集。 */
const MKT_ROTATION_CAPABILITIES = ["fund.estimate", "sector.list", "sector.flow", "market.breadth", "instrument.flow", "market.hotTheme"];

/* MarketQuery 的 params 白名单（契约分册 §1）；未列字段一律拒绝（invalid_data）。 */
const MKT_QUERY_PARAMS = {
  "instrument.search": {
    // keyword 可省略（契约分册 §1）：省略或为空 = 不按关键字过滤，列出目录
    keyword: { type: "string", min: 0, max: 64 },
    market: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 1000 },                      // V4：本地目录分页偏移
    online: { type: "bool" },                                          // V4：true 且有关键词时并入在册在线源
  },
  "quote.latest": {},
  "quote.batch": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "chart.intraday": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    points: { type: "int", min: 60, max: 480 },
  },
  "chart.sparkline": {
    range: { type: "enum", values: ["1h", "4h", "1d"] },
    buckets: { type: "int", min: 12, max: 120 },
  },
  "chart.ohlc": {
    limit: { type: "int", min: 1, max: 320 },   // 日线条数，缺省 120
    interval: { type: "enum", values: ["1d", "1w", "1M"] },          // V4：1w/1M 由日线聚合（引擎内 mktAggregateOhlc）
    adjust: { type: "enum", values: ["none", "forward", "backward"] },   // V4：复权口径（只对声明支持的源有意义）
  },
  "calendar.economic": {
    range: { type: "enum", values: ["today", "tomorrow", "week"] },
    minImportance: { type: "int", min: 1, max: 5 },
    keyword: { type: "string", min: 0, max: 32 },
    fromMs: { type: "int", min: 0, max: 4102444800000 },             // V4：显式时间窗 [fromMs, toMs)，给定时优先于 range
    toMs: { type: "int", min: 0, max: 4102444800000 },
  },
  "news.feed": {
    cursor: { type: "opaque", min: 0, max: 64 },
    limit: { type: "int", min: 1, max: 50 },
    source: { type: "string", max: 24 },                                // V4：指定在册源（多源资讯各自分页），不指定走默认链
  },
  "news.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    range: { type: "enum", values: ["24h", "week"] },
    cursor: { type: "opaque", min: 0, max: 64 },
  },
  "macro.series": {
    limit: { type: "int", min: 1, max: 1000 },                       // V4：观测值条数，缺省 120
  },
  "fundamental.snapshot": {},
  "calendar.trading": {
    exchange: { type: "string", max: 12 },                             // V4：交易所代码（缺省由适配器决定）；交叉核对按它取休市表
  },
  "trading.clock": {
    exchange: { type: "string", max: 12 },                              // V4：指定交易所时附该所时钟与上游交叉核对
  },
  /* LeekFund 线（契约 §2，2026-12-16）：参数白名单随能力名一并冻结。 */
  "fund.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 2000 },
    online: { type: "bool" },
  },
  "fund.nav.latest": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "fund.nav.history": {
    instrumentId: { type: "string", max: 128, required: true },
    from: { type: "string", max: 10 },                                   // YYYY-MM-DD，跨度 ≤3 年由服务层裁决
    to: { type: "string", max: 10 },
    limit: { type: "int", min: 1, max: 1000 },
  },
  "fund.estimate": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
  },
  "fund.ranking": {
    category: { type: "enum", values: ["all", "stock", "bond", "hybrid", "index", "qdii", "money"] },
    period: { type: "enum", values: ["1w", "1m", "3m", "6m", "1y", "2y", "3y", "ytd"] },
    sort: { type: "enum", values: ["desc", "asc"] },
    fundType: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 2000 },
  },
  "fund.profile": {
    instrumentId: { type: "string", max: 128, required: true },
  },
  "fund.holdings": {
    instrumentId: { type: "string", max: 128, required: true },
    limit: { type: "int", min: 1, max: 50 },
  },
  "sector.list": {
    taxonomy: { type: "string", max: 12 },
    type: { type: "enum", values: ["industry", "concept", "region", "all"] },
    limit: { type: "int", min: 1, max: 100 },
    offset: { type: "int", min: 0, max: 2000 },
  },
  "sector.members": {
    instrumentId: { type: "string", max: 128, required: true },
    limit: { type: "int", min: 1, max: 100 },
    offset: { type: "int", min: 0, max: 10000 },
  },
  "sector.flow": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
    window: { type: "enum", values: ["today", "5d"] },
  },
  "market.breadth": {
    market: { type: "enum", values: ["CN"] },
  },
  /* 加固轮（2026-12-16）：热点主题——limit 1–50 缺省 20（服务层钳制；上游无分页参数证据，切片本地做）。 */
  "market.hotTheme": {
    limit: { type: "int", min: 1, max: 50 },
  },
  "instrument.flow": {
    instrumentIds: { type: "ids", min: 1, max: 32, required: true },
    window: { type: "enum", values: ["today", "5d"] },
  },
  "disclosure.list": {
    list: { type: "enum", values: ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"], required: true },
    date: { type: "string", max: 10 },
    instrumentId: { type: "string", max: 128 },
    limit: { type: "int", min: 1, max: 50 },
    offset: { type: "int", min: 0, max: 10000 },
  },
};

/* 凭据档（引擎分册 §2.4）：用户自备 Key 的源各占一档（换 Key 只重置该档代际）；免 Key 源一律 "anon"。
 * 2026-12-12 金十解禁：jin10 档恢复。 */
const MKT_CREDENTIAL_PROFILES = {
  jin10: "jin10",
  coingecko: "coingecko", fred: "fred", tickflow: "tickflow", twelvedata: "twelvedata", finnhub: "finnhub", hithink: "hithink",
  sina: "anon", tencent: "anon", eastmoney: "anon", coinbase: "anon", frankfurter: "anon",
  ustreasury: "anon", "fednews": "anon", "builtin-calendar": "anon",
};
/* 凭据模式：none＝不带凭据；required＝缺凭据不登记、不路由；optional＝有则带、没有照常走公开档。 */
const MKT_CREDENTIAL_OPTIONAL = { coingecko: true, fred: true };
function mktCredentialMode(providerId, manifest) {
  const at = manifest && manifest.authType != null ? String(manifest.authType) : "none";
  if (at === "none") return "none";
  return mktIsOwn(MKT_CREDENTIAL_OPTIONAL, providerId) === true ? "optional" : "required";
}
