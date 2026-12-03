/* 00-market-core.cjs —— 市场行情中心数据层：常量、SourceError 与归一化助手。
 * 由 scripts/build_market.py 按字典序拼接为根目录 market-client.cjs（草案阶段，未登记分发清单）。
 * 规格 specs/market-center.md：加载期零 I/O、零网络、零定时器；错误一律 SourceError 带 code；
 * 数值缺失一律 null，绝不伪造 0；设计参照金十参考（MIT）与本仓 src/pet/03-fetch.cjs。 */
"use strict";

/* 缓存 TTL（§5）：报价 60s / 分钟线 30s / 日历 12h / 快讯 30min */
const MARKET_TTL = {
  quoteMs: 60 * 1000,
  klineMs: 30 * 1000,
  calendarMs: 12 * 3600 * 1000,
  flashMs: 30 * 60 * 1000,
};

/* 有界读取限额（§6.3）：单请求总时限 8s、重定向最多 2 跳；
 * 响应体上限 报价 256KB / 分钟线 1MB / 快讯 512KB / 金十 1MB，超限即断开。 */
const MARKET_LIMITS = {
  totalMs: 8000,
  idleMs: 8000,
  maxHops: 2,
  urlMax: 512,
  quoteBytes: 256 * 1024,
  klineBytes: 1024 * 1024,
  flashBytes: 512 * 1024,
  jin10Bytes: 1024 * 1024,
};

/* 出站主机白名单（§6.1），且仅此七个；其余一律 unsupported_host，不发请求。 */
const MARKET_HOSTS = [
  "hq.sinajs.cn",
  "stock2.finance.sina.com.cn",
  "qt.gtimg.cn",
  "web.ifzq.gtimg.cn",
  "ifzq.gtimg.cn",
  "np-listapi.eastmoney.com",
  "mcp.jin10.com",
];
/* 无原型宿主：主机查表只认自有属性，"__proto__"/"constructor" 等继承属性名不得穿透白名单 */
const MARKET_HOST_SET = Object.create(null);
for (const h of MARKET_HOSTS) MARKET_HOST_SET[h] = true;

/* 只认自有属性的查表：品种表/短名表是普通对象字面量，查表必须过 hasOwnProperty，
 * 否则 "constructor"、"toString" 会被当成已知品种。 */
function mktOwn(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/* 金十 MCP 端点（协议未验证，待真实账号校准） */
const MARKET_JIN10_URL = "https://mcp.jin10.com/mcp";
/* 默认自选（smoke 与 snapshot 缺省集合） */
const MARKET_DEFAULT_WATCHLIST = ["XAUUSD", "XAGUSD", "USOIL", "USDJPY", "USDCNH", "HSI"];
/* 分钟线窗口（§7：minutes ∈ [60,120,240]） */
const MARKET_RANGES = [60, 120, 240];
/* 金十本地日预算（§4.4，北京时间换日归零）：日历/快讯是无可替代能力不设预算 */
const MARKET_DAILY_BUDGET = { quote: 50, kline: 30, searchFlash: 30 };
/* refreshQuotes 一次最多品种数 */
const MARKET_MAX_CODES = 32;
/* 缓存条数上限：有金十源时调用方可传任意品种代码，长会话里缓存不得无界增长；超出淘汰最久未刷新的条目 */
const MARKET_CACHE_MAX = { quotes: 64, klines: 32 };

/* 统一错误类型：code ∈ unsupported / unsupported_host / unsafe_url / redirect_rejected /
 * network / timeout / http / too_large / parse / empty / quota / budget / auth /
 * no_source / all_failed / cancelled；另有 upstream 只在金十源内部出现（MCP 上游错误），
 * 经 Jin10Source._mapErr 映射后不再外露。 */
class SourceError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "SourceError";
    this.code = code;
  }
}

function mktErr(code, message) {
  return new SourceError(message, code);
}

/* 宽松数值：缺失 / 空串 / 非有限数一律 null，绝不伪造 0（§3） */
function mktNum(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* 由原始字符串推断小数位（金十口径：按原串小数位） */
function mktDecimalsOf(v) {
  const s = String(v == null ? "" : v);
  const i = s.indexOf(".");
  return i < 0 ? 0 : s.length - i - 1;
}

/* 按量级给合理小数位：指数与高价品种 2 位，汇率 4 位（§3） */
function mktDecimalsForPrice(p) {
  if (p == null) return 2;
  return p >= 10 ? 2 : 4;
}

function mktRound(v, d) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(d));
}

/* 报价统一形状；缺失字段保持 null（不填 0、不用现价顶替） */
function mktNormalizeQuote(q) {
  return {
    code: q.code,
    name: q.name,
    price: mktNum(q.price),
    open: mktNum(q.open),
    high: mktNum(q.high),
    low: mktNum(q.low),
    change: mktNum(q.change),
    changePercent: mktNum(q.changePercent),
    volume: mktNum(q.volume),
    decimals: q.decimals == null ? 2 : q.decimals,
    time: q.time == null ? "" : q.time,
    source: q.source == null ? null : q.source,
  };
}

/* 分钟线 bar 归一：数值缺失 null */
function mktNormalizeBar(b) {
  return {
    time: mktNum(b.time),
    open: mktNum(b.open),
    high: mktNum(b.high),
    low: mktNum(b.low),
    close: mktNum(b.close),
    volume: mktNum(b.volume),
  };
}

/* 北京时间 0 点的毫秒数（额度熔断与日预算按它换日重置） */
function mktNextBjMidnight(now) {
  const ms = now == null ? Date.now() : now;
  return Math.floor((ms + 8 * 3600e3) / 86400e3) * 86400e3 - 8 * 3600e3 + 86400e3;
}

/* 北京时间 "YYYY-MM-DD HH:mm" / "YYYY-MM-DD" */
function mktBjStamp(ms) {
  return new Date((ms == null ? Date.now() : ms) + 8 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}
function mktBjDay(ms) {
  return mktBjStamp(ms).slice(0, 10);
}

/* 金十每日额度用尽的报错特征（照抄金十参考 isQuotaError） */
function mktIsQuotaText(msg) {
  return /上限|额度|调用次数/.test(String(msg == null ? "" : msg));
}

/* GBK 解码：Node/Electron 官方构建带 full-icu；小 icu 环境回退 latin1（ASCII 数值不受影响，
 * 名称可能乱码——解析以数值字段为主，不因解码器缺席而抛未捕获异常）。 */
let mktGbkDecoder;   // undefined=未探测, null=不可用, TextDecoder=可用
function mktDecodeGbk(buf) {
  if (mktGbkDecoder === undefined) {
    try { mktGbkDecoder = new TextDecoder("gbk"); } catch (e) { mktGbkDecoder = null; }
  }
  if (mktGbkDecoder) {
    try { return mktGbkDecoder.decode(buf); } catch (e) { /* 落到 latin1 */ }
  }
  return Buffer.from(buf).toString("latin1");
}

/* JSON 解析：异常一律转 SourceError(parse)，不抛未捕获异常（§6.5） */
function mktParseJson(text, message) {
  try { return JSON.parse(text); } catch (e) {
    throw mktErr("parse", (message || "JSON 解析失败") + ": " + String(text == null ? "" : text).slice(0, 120));
  }
}
