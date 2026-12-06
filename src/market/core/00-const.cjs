/* core/00-const.cjs —— 常量与限额（specs/market-center.md §6 唯一真值）。
 * 加载期零 I/O、零网络、零定时器；全部只读常量。 */
"use strict";

/* 网关协议版本（总纲 §4.2 的 "v":1） */
const MKT_PROTOCOL_VERSION = 1;

/* 出站主机白名单：四个候选源的端点主机，且仅此七个。
 * 其余主机一律拒绝（network + detail="host-not-allowed"），不发请求。
 * 无原型宿主：查表只认自有属性，"__proto__"/"constructor" 穿透不了。 */
const MKT_HOSTS = [
  "hq.sinajs.cn",
  "stock2.finance.sina.com.cn",
  "quotes.sina.cn",
  "qt.gtimg.cn",
  "web.ifzq.gtimg.cn",
  "ifzq.gtimg.cn",
  "np-listapi.eastmoney.com",
  "mcp.jin10.com",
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

/* 金十 MCP 端点（协议未真实验证，待准入后校准） */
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
  l2Max: { quote: 128, intraday: 32, ohlc: 32, calendar: 4, news: 4, newsPageItems: 200 },
  concurrency: { global: 4, perProvider: 2 },
  queueMax: 64,                       // 并发闸排队硬上限（ADR D22）：满即 unavailable+queue-full，不入队无限等
  candidatesMax: 3,
  batchMax: 32,
  subscriptionsMax: 64,
  watchlistMax: 50,
  highFreqMax: 12,
  overviewMax: 12,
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
const MKT_TTL = {
  chipMs: 30 * 1000,
  watchlistMs: 120 * 1000,
  intradayMs: 30 * 1000,
  calendarMs: 6 * 3600 * 1000,
  newsMs: 5 * 60 * 1000,
  newsSearchMs: 10 * 60 * 1000,
  ohlcMs: 10 * 60 * 1000,
  backgroundMultiplier: 4,
};

/* 本地日预算（发起即计；UTC+8 自然日 0 点换日；只是本地让位预算，不代表服务端余额）。
 * 金十：报价 50 / 分时 30 / 搜索 30；免费源每能力 3000；全局 5000。 */
const MKT_DAILY_BUDGET = {
  global: 5000,
  freePerCapability: 3000,
  jin10: { "quote.latest": 50, "chart.intraday": 30, "news.search": 30 },
};

/* 能力集合（契约分册 §1）：A 阶段可路由的 9 个（chart.ohlc 自 2026-12-05 起引擎可答——只有数据侧，视图与 MCP 暂不消费）。 */
const MKT_CAPABILITIES_STAGE_A = [
  "instrument.search", "quote.latest", "quote.batch", "chart.intraday",
  "chart.sparkline", "calendar.economic", "news.feed", "news.search", "chart.ohlc",
];

/* MarketQuery 的 params 白名单（契约分册 §1）；未列字段一律拒绝（invalid_data）。 */
const MKT_QUERY_PARAMS = {
  "instrument.search": {
    // keyword 可省略（契约分册 §1）：省略或为空 = 不按关键字过滤，列出目录
    keyword: { type: "string", min: 0, max: 64 },
    market: { type: "string", max: 16 },
    limit: { type: "int", min: 1, max: 50 },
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
  },
  "calendar.economic": {
    range: { type: "enum", values: ["today", "tomorrow", "week"] },
    minImportance: { type: "int", min: 1, max: 5 },
    keyword: { type: "string", min: 0, max: 32 },
  },
  "news.feed": {
    cursor: { type: "opaque", min: 0, max: 64 },
    limit: { type: "int", min: 1, max: 50 },
  },
  "news.search": {
    keyword: { type: "string", min: 1, max: 32, required: true },
    range: { type: "enum", values: ["24h", "week"] },
    cursor: { type: "opaque", min: 0, max: 64 },
  },
};

/* 凭据档：金十是唯一用户档；免费源一律 "anon"（引擎分册 §2.4）。 */
const MKT_CREDENTIAL_PROFILES = { jin10: "jin10", sina: "anon", tencent: "anon", eastmoney: "anon" };
