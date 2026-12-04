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
/* 01-market-codes.cjs —— 品种代码表与归一化。
 * CODES / SHORT 逐字对照金十参考 src/shared/jin10.mjs（MIT）；各源映射逐字对照
 * src/sources/{sina,tencent}.mjs 的字段映射（含坑点注释）。
 * 「金十参考」= eacape/zcode-jin10-plugins（MIT，Copyright (c) 2026 yong）；署名见 specs/market-center.md §1。 */
"use strict";

/* 常用品种（自选候选）——金十参考原表 */
const MARKET_CODES = [
  { code: "XAUUSD", name: "现货黄金" }, { code: "XAGUSD", name: "现货白银" },
  { code: "XPTUSD", name: "现货铂金" }, { code: "XPDUSD", name: "现货钯金" },
  { code: "USOIL", name: "WTI原油" }, { code: "UKOIL", name: "布伦特原油" },
  { code: "NGAS", name: "天然气" }, { code: "COPPER", name: "现货铜" },
  { code: "EURUSD", name: "欧元/美元" }, { code: "USDJPY", name: "美元/日元" },
  { code: "GBPUSD", name: "英镑/美元" }, { code: "USDCNH", name: "美元/人民币" },
  { code: "USDCHF", name: "美元/瑞郎" }, { code: "AUDUSD", name: "澳元/美元" },
  { code: "USDCAD", name: "美元/加元" }, { code: "NZDUSD", name: "纽元/美元" },
  { code: "USDHKD", name: "美元/港元" },
  { code: "000001", name: "上证指数" }, { code: "000300", name: "沪深300" },
  { code: "399001", name: "深证成指" }, { code: "399006", name: "创业板指" },
  { code: "HSI", name: "恒生指数" }, { code: "N225", name: "日经225" },
  { code: "DJI", name: "道琼斯" }, { code: "SPX", name: "标普500" }, { code: "NDX", name: "纳斯达克100" },
  { code: "FTSE", name: "富时100" }, { code: "GDAXI", name: "德国DAX30" },
  { code: "FCHI", name: "法国CAC40" }, { code: "KS11", name: "韩国KOSPI" },
  { code: "AXJO", name: "澳洲ASX200" }, { code: "BVSP", name: "巴西Bovespa" },
];

/* 状态位用的短名——金十参考原表 */
const MARKET_SHORT = {
  XAUUSD: "金", XAGUSD: "银", XPTUSD: "铂", XPDUSD: "钯", USOIL: "油", UKOIL: "布油",
  NGAS: "气", COPPER: "铜", USDJPY: "美日", USDCNH: "美CN", EURUSD: "欧美", GBPUSD: "镑美",
  AUDUSD: "澳美", USDCAD: "美加", USDCHF: "美瑞", NZDUSD: "纽美", USDHKD: "美港",
  HSI: "恒指", N225: "日经", DJI: "道指", SPX: "标普", NDX: "纳指", FTSE: "富时", GDAXI: "DAX",
  "000001": "上证", "000300": "沪深300", "399001": "深成", "399006": "创业板",
};

function mktNameOf(code) {
  const c = String(code == null ? "" : code).trim().toUpperCase();
  for (const row of MARKET_CODES) if (row.code === c) return row.name;
  return mktOwn(MARKET_SHORT, c) || c;   // 只认自有属性："constructor" 不是品种
}

/* 品种代码归一：大写去空白（§3）；未知代码原样大写返回，各源判 unsupported */
function mktNormCode(code) {
  return String(code == null ? "" : code).trim().toUpperCase();
}

/* 代码串/数组解析（照金十参考 parseCodes：空白与中英文逗号分隔、去重、上限内截断） */
function mktParseCodes(s, maxCodes) {
  const cap = maxCodes == null ? MARKET_MAX_CODES : maxCodes;
  const list = Array.isArray(s) ? s : String(s == null ? "" : s).split(/[\s,，]+/);
  const out = [];
  const seen = {};
  for (const raw of list) {
    const c = mktNormCode(raw);
    if (!c || seen[c]) continue;
    seen[c] = true;
    out.push(c);
    if (out.length >= cap) break;
  }
  return out;
}

/* 分钟线窗口钳位：非法值回 60（§7） */
function mktClampMinutes(m) {
  const n = Number(m);
  return MARKET_RANGES.indexOf(n) >= 0 ? n : MARKET_RANGES[0];
}

/* jin10 品种代码 → 新浪代码（含返回字段类型）——金十参考 sina.mjs MAP 原表 */
const MARKET_SINA_MAP = {
  XAUUSD: { code: "XAUUSD", sina: "hf_XAU", name: "现货黄金", kind: "hf" },
  XAGUSD: { code: "XAGUSD", sina: "hf_XAG", name: "现货白银", kind: "hf" },
  USOIL: { code: "USOIL", sina: "hf_CL", name: "WTI原油", kind: "hf" },
  UKOIL: { code: "UKOIL", sina: "hf_OIL", name: "布伦特原油", kind: "hf" },
  NGAS: { code: "NGAS", sina: "hf_NG", name: "天然气", kind: "hf" },
  XPTUSD: { code: "XPTUSD", sina: "hf_XPT", name: "现货铂金", kind: "hf" },
  USDJPY: { code: "USDJPY", sina: "fx_susdjpy", name: "美元/日元", kind: "fx" },
  USDCNH: { code: "USDCNH", sina: "fx_susdcnh", name: "美元/人民币", kind: "fx" },
  EURUSD: { code: "EURUSD", sina: "fx_seurusd", name: "欧元/美元", kind: "fx" },
  GBPUSD: { code: "GBPUSD", sina: "fx_sgbpusd", name: "英镑/美元", kind: "fx" },
  AUDUSD: { code: "AUDUSD", sina: "fx_saudusd", name: "澳元/美元", kind: "fx" },
  USDCAD: { code: "USDCAD", sina: "fx_susdcad", name: "美元/加元" , kind: "fx" },
  USDCHF: { code: "USDCHF", sina: "fx_suschf", name: "美元/瑞郎", kind: "fx" },
  NZDUSD: { code: "NZDUSD", sina: "fx_snzdusd", name: "纽元/美元", kind: "fx" },
  USDHKD: { code: "USDHKD", sina: "fx_susdhkd", name: "美元/港元", kind: "fx" },
  HSI: { code: "HSI", sina: "rt_hkHSI", name: "恒生指数", kind: "rt" },
};

/* 分钟线用的期货代号（hq 代码去前缀）——外汇/恒指没有新浪分钟线，不能声明支持 */
const MARKET_SINA_MIN_SYMBOL = {
  XAUUSD: "XAU", XAGUSD: "XAG", USOIL: "CL", UKOIL: "OIL",
  XPTUSD: "XPT", NGAS: "NG", HSI: null,
};

/* 插件代码 → 腾讯代码——金十参考 tencent.mjs TENCENT 原表 */
const MARKET_TENCENT_MAP = {
  "000001": "sh000001", "000300": "sh000300",
  "399001": "sz399001", "399006": "sz399006",
  HSI: "hkHSI", DJI: "usDJI", SPX: "usINX", NDX: "usNDX",
};
/* 02-market-transport.cjs —— 受限传输：主机白名单、逐跳重验、DNS 守卫、有界读取。
 * 照本仓 src/pet/03-fetch.cjs 的既有模式重写（同仓代码）：Node https + 自定义 lookup
 * （解析全部地址 → 逐个过 isPublicIp → 只回合规地址，防 DNS 重绑定），TLS 校验默认开，
 * 手动重定向 ≤MARKET_LIMITS.maxHops 跳且每跳重验主机/地址；单请求总时限 8s；流式累计超限即断；
 * 不走系统代理（fail-closed；本机 TUN 的 fake-ip 段 198.18.0.0/15 单独放行，见 mktIsFakeIpV4）。
 * transport / lookupImpl 可注入打桩（测试零联网）。零依赖 Node 内置。 */
const mktHttps = require("https");
const mktDns = require("dns");
const mktNet = require("net");

/* ---------- IP 分类（与 pet/03-fetch.cjs 同口径） ---------- */

function mktIpParseV4(str) {
  if (typeof str !== "string") return null;
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/* 返回 8 组 16 位字或 null（非法/带 scope）。支持 :: 缩写与尾部嵌入 IPv4。 */
function mktIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = mktIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const dc = s.indexOf("::");
  let head, tailParts;
  if (dc >= 0) {
    if (s.indexOf("::", dc + 2) >= 0) return null;
    const l = s.slice(0, dc);
    const r = s.slice(dc + 2);
    head = l ? l.split(":") : [];
    tailParts = r ? r.split(":") : [];
  } else {
    head = s.split(":");
    tailParts = [];
  }
  const fill = 8 - head.length - tailParts.length;
  if (fill < 0) return null;
  if (dc < 0 && fill !== 0) return null;
  const words = [];
  for (let i = 0; i < head.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(head[i])) return null;
    words.push(parseInt(head[i], 16));
  }
  for (let i = 0; i < fill; i++) words.push(0);
  for (let i = 0; i < tailParts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(tailParts[i])) return null;
    words.push(parseInt(tailParts[i], 16));
  }
  return words.length === 8 ? words : null;
}

function mktIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + 192.0.2/24 TEST-NET
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark（fake-ip 例外另行放行）
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；一切保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。
 * IPv6 只认 2000::/3 再排除 IANA 特殊段；v4 嵌入形只认 ::ffff:0:0/96 与 64:ff9b::/96 两种
 * 前缀逐字相等且尾 32 位为公网（与 pet/03-fetch.cjs 逐字同款）。 */
function mktIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = mktIpParseV4(ip);
  if (v4) return mktIpV4Public(v4);
  const w = mktIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [(w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255];
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);
  if (v4Embedded) return mktIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;
  if (w[0] === 0x2002) return false;
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;
  return true;
}

/* fake-ip 兼容（与 pet/03-fetch.cjs 同一规则）：Clash / Mihomo / sing-box 等本机 TUN 代理的
 * fake-ip 模式把一切域名解析到 198.18.0.0/15（RFC 2544 基准段，公网不可路由），连接由本机
 * TUN 设备按域名截走。只对这一个段放行；其余私网/回环/链路本地照旧拒绝。 */
function mktIsFakeIpV4(addr) {
  const v4 = mktIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

/* ---------- URL 路由校验（整仓白名单，无路径规则） ---------- */

/* 原始字符串预检（与 pet/03-fetch.cjs 同口径）：new URL() 会把 /a/../b 归一、抹掉 :443、
 * 把 %2e 当成 .，归一化之后查不出来，先查原始串。返回 detail，干净则 null。 */
function mktRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit port";
  return null;
}

/* isRedirect=true 时违规统一 redirect_rejected；首跳主机不在白名单 → unsupported_host。 */
function mktAssertAllowedUrl(raw, isRedirect) {
  const code = isRedirect ? "redirect_rejected" : "unsupported_host";
  const bad = (detail) => mktErr(isRedirect ? "redirect_rejected" : "unsafe_url", detail);
  if (typeof raw !== "string" || !raw) throw bad("empty");
  if (raw.length > MARKET_LIMITS.urlMax) throw bad("too long");
  const problem = mktRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("parse"); }
  if (u.protocol !== "https:") throw bad("protocol");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (mktNet.isIP(host)) throw bad("ip literal");
  if (!MARKET_HOST_SET[host]) throw mktErr(code, "host " + host.slice(0, 60));   // 无原型宿主，继承属性名穿透不了
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot segment");
  }
  return u;
}

/* ---------- DNS 守卫：解析结果与连接地址绑定（与 pet/03-fetch.cjs 同款） ---------- */

function mktMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || mktDns.lookup;
  return function mktGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EMKTDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!mktIsPublicIp(addr) && !mktIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked " + String(addr || "?").slice(0, 40));
          e.code = "EMKTDNS";
          cb(e);
          return;
        }
      }
      /* Node ≥20 autoSelectFamily 默认开，net 连接带 all:true 来要整个数组；旧二元形状照旧支持 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EMKTDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

/* ---------- 默认单跳传输（Node https，GET/POST） ---------- */

function mktHttpsTransport(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal 无 removeEventListener */ }
      }
    };
    try {
      const u = new URL(urlStr);
      const headers = Object.assign({}, reqOpts.headers);
      if (reqOpts.body != null && headers["Content-Length"] == null) {
        headers["Content-Length"] = String(Buffer.byteLength(reqOpts.body));
      }
      req = mktHttps.request(u, {
        method: reqOpts.method || "GET",
        headers,
        lookup: reqOpts.lookup,
        agent: false,   // 不复用连接：免代理环境变量、单请求自灭
      }, (res) => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanupSignal();
        resolve({
          statusCode: res.statusCode,
          headers: res.headers || {},
          stream: res,
          abort: () => { try { res.destroy(); } catch (e) { /* 已毁 */ } },
        });
      });
    } catch (e) { reject(e); return; }
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(e);
    });
    req.setTimeout(reqOpts.idleMs || MARKET_LIMITS.idleMs, () => {
      req.destroy(mktErr("timeout", "idle socket"));
    });
    if (reqOpts.signal) {
      onAbort = () => { try { req.destroy(mktErr("cancelled")); } catch (e) { /* 已毁 */ } };
      if (reqOpts.signal.aborted) onAbort();
      else reqOpts.signal.addEventListener("abort", onAbort);
    }
    if (reqOpts.body != null) {
      req.end(String(reqOpts.body));
    } else {
      req.end();
    }
  });
}

/* 读响应体：流式累计上限、空闲喂狗、signal 检查。 */
function mktReadBody(res, limitBytes, bumpIdle, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(mktErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(mktErr("too_large", "stream")); return; }
      chunks.push(c);
      if (typeof bumpIdle === "function") bumpIdle();
    });
    stream.on("end", () => { if (!done) finish(null, Buffer.concat(chunks)); });
    stream.on("aborted", () => finish(mktErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(mktErr("network", "closed before end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EMKTDNS" ? mktErr("network", "dns policy") : mktErr("network", e && e.code ? e.code : "read"));
    });
  });
}

/* 有界请求：mktFetchBounded(url, {method?, headers?, body?, limitBytes, signal?, transport?,
 * lookupImpl?, maxHops?, totalMs?, idleMs?}) → Promise<{statusCode, headers, bytes, finalUrl, hops}>。
 * 每跳 assertAllowedUrl 重验；301/302/303/307/308 手动跟随 ≤maxHops（默认 2）跳；
 * 303（及 POST 的 301/302）转 GET 并丢 body，307/308 保持原 method/body，
 * 重定向之后的跳一律不携带凭据类请求头（Authorization / Cookie / Proxy-*）；
 * 2xx 视为成功（MCP 通知返回 202），其余状态码 → http 错误（带 httpStatus）。
 * 定时器卫生：total/idle 兜底定时器在结算路径一律 clearTimeout 且 unref。 */
function mktFetchBounded(urlStr, opts) {
  opts = opts || {};
  const transport = opts.transport || mktHttpsTransport;
  const maxHops = opts.maxHops != null ? opts.maxHops : MARKET_LIMITS.maxHops;
  const totalMs = opts.totalMs != null ? opts.totalMs : MARKET_LIMITS.totalMs;
  const idleMs = opts.idleMs != null ? opts.idleMs : MARKET_LIMITS.idleMs;
  const limitBytes = opts.limitBytes || MARKET_LIMITS.quoteBytes;
  let totalTimer = null;
  let idleTimer = null;
  let abortCurrent = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
      reject(err);
    };
    totalTimer = setTimeout(() => fail(mktErr("timeout", "total")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(mktErr("timeout", "idle")), idleMs);
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    (async () => {
      try {
        let current = String(urlStr || "");
        /* 每一跳的 method/headers/body：303 一律转 GET；301/302 按惯例只在 POST 时转 GET；
         * 307/308 保持原 method 与 body。一旦重定向，后续跳不再携带凭据类请求头。 */
        let hopMethod = opts.method || "GET";
        let hopHeaders = opts.headers || {};
        let hopBody = opts.body;
        const hops = [];
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw mktErr("cancelled");
          const u = mktAssertAllowedUrl(current, hop > 0);
          hops.push(u.href);
          if (hop > maxHops) throw mktErr("redirect_rejected", "too many redirects");
          bumpIdle();
          let res;
          try {
            res = await transport(u.href, {
              method: hopMethod,
              headers: hopHeaders,
              body: hopBody,
              lookup: mktMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal,
              idleMs,
            });
          } catch (e) {
            /* transport 拒绝：SourceError 原样上抛；cancelled 优先；其余归 network */
            if (e instanceof SourceError) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted)) throw mktErr("cancelled");
            throw mktErr("network", e && e.code ? String(e.code).slice(0, 40) : "transport");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && res.headers.location;
            if (!loc) throw mktErr("http", "redirect without location");
            if (hop === maxHops) throw mktErr("redirect_rejected", "too many redirects");
            const locRaw = String(loc);
            const locProblem = mktRawUrlProblem(locRaw);   // 先查原始 Location，再做 URL 归一化
            if (locProblem) throw mktErr("redirect_rejected", locProblem);
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw mktErr("redirect_rejected", "bad location"); }
            /* RFC 7231：303 一律转 GET 并丢弃 body；301/302 惯例上对 POST 同样转 GET（307/308 保持原样） */
            if (status === 303 || ((status === 301 || status === 302) && hopMethod === "POST")) {
              hopMethod = "GET";
              hopBody = null;
            }
            /* 重定向之后一律不带凭据类请求头（Authorization / Cookie / Proxy-*，无论目标是否同主机） */
            if (hopHeaders && typeof hopHeaders === "object") {
              const stripped = {};
              for (const k of Object.keys(hopHeaders)) {
                if (/^authorization$|^cookie$|^proxy-authorization$|^proxy-cookie$/i.test(k)) continue;
                stripped[k] = hopHeaders[k];
              }
              hopHeaders = stripped;
            }
            continue;
          }
          if (!(status >= 200 && status < 300)) {
            const e = mktErr("http", "status " + status);
            e.httpStatus = status;
            throw e;
          }
          const declaredRaw = Number(res.headers && (res.headers["content-length"] != null ? res.headers["content-length"] : 0));
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > limitBytes) {
            throw mktErr("too_large", "content-length");
          }
          bumpIdle();
          const bytes = await mktReadBody(res, limitBytes, bumpIdle, opts.signal);
          settled = true;
          if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          abortCurrent = null;
          resolve({ statusCode: status, headers: res.headers || {}, bytes, finalUrl: hops[hops.length - 1], hops });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
/* 03-market-free.cjs —— 免费行情源：新浪（priority 1）、腾讯（priority 2）、东方财富（priority 10）。
 * 免费免 Key 公开网页接口，无官方开放协议与 SLA（§2）；各端点字段序与坑点逐字对照
 * 金十参考 src/sources/{sina,tencent,eastmoney}.mjs。涨跌一律由昨收自算；数值缺失一律 null
 * （规格 M10：不伪造 0，也不用现价顶替缺失的开高低——与参考的 `?? price` 兜底有意不同）。
 * transport / lookupImpl 经构造参数注入（测试零联网）。 */
"use strict";

const MARKET_SINA_REFERER = "https://finance.sina.com.cn";

/* 免费源共用的 GET：fetchBounded 已做白名单/重定向/限额/超时 */
function mktFreeGet(net, url, call, limitBytes, headers) {
  return mktFetchBounded(url, {
    headers: headers || null,
    limitBytes,
    signal: call && call.signal,
    transport: net.transport,
    lookupImpl: net.lookupImpl,
  });
}

/* 共用 can：capabilities 声明 + supportsCodes（null 表示全支持） */
function mktSourceCan(code, method) {
  if (this.capabilities.indexOf(method) < 0) return false;
  return this.supportsCodes ? this.supportsCodes(code, method) : true;
}

/* ---------- 解析器（纯函数，测试直接注入原始行） ---------- */

/* 新浪 hf_ 字段序（实测多次核对，金十参考原注释）：
 *   [0]现价 [1]昨收 [2]现价 [3]今开 [4]最高 [5]最低 [6]时间 [7]昨收 [8]昨结 [12]日期 [13]名称
 * 注意：涨跌必须用 [7] 昨收算。[3] 是今日开盘价，误用它会把"今天涨了 2%"显示成"跌 0.01%"。 */
function mktParseHf(raw, meta) {
  const f = String(raw).split(",");
  const price = mktNum(f[0]), high = mktNum(f[4]), low = mktNum(f[5]);
  const open = mktNum(f[3]), prev = mktNum(f[7]) != null ? mktNum(f[7]) : mktNum(f[1]);
  if (price == null) return null;
  return mktNormalizeQuote({
    code: meta.code, name: meta.name, price,
    open, high, low,
    change: prev != null ? mktRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? mktRound((price - prev) / prev * 100, 2) : null,
    volume: null, decimals: mktDecimalsForPrice(price), time: (String(f[12] == null ? "" : f[12]) + " " + String(f[6] == null ? "" : f[6])).trim(),
  });
}

/* fx_s 字段序（实测）：[0]时间 [5]昨收 [6]最高 [7]最低 [8]现价 [9]名称 [10]涨跌"点" [11]涨跌幅(小数) [17]日期
 * 坑：[10] 的单位是"点"不是价格差（GBPUSD 给 -0.21 实际只跌 0.0026）；
 * [11] 大多数品种是小数比率，但日元给的是百分数（-0.42）。
 * 只有 [5] 昨收在所有品种上都稳定，涨跌一律用它算。 */
function mktParseFx(raw, meta) {
  const f = String(raw).split(",");
  const price = mktNum(f[8]), prev = mktNum(f[5]);
  if (price == null) return null;
  return mktNormalizeQuote({
    code: meta.code, name: meta.name, price,
    open: null, high: mktNum(f[6]), low: mktNum(f[7]),   // fx_s 没有今开字段：保持 null，不拿昨收顶替
    change: prev != null ? mktRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? mktRound((price - prev) / prev * 100, 2) : null,
    volume: null, decimals: 4, time: (String(f[17] == null ? "" : f[17]) + " " + String(f[0] == null ? "" : f[0])).trim(),
  });
}

/* rt_ 字段序：代码,名称,今开,昨收,最高,最低,现价,涨跌额,涨跌%,...,日期,时间 */
function mktParseRt(raw, meta) {
  const f = String(raw).split(",");
  const price = mktNum(f[6]), prev = mktNum(f[3]);
  if (price == null) return null;
  return mktNormalizeQuote({
    code: meta.code, name: meta.name, price,
    open: mktNum(f[2]), high: mktNum(f[4]), low: mktNum(f[5]),
    change: mktNum(f[7]) != null ? mktNum(f[7]) : (prev != null ? mktRound(price - prev, 4) : null),
    changePercent: mktNum(f[8]) != null ? mktNum(f[8]) : (prev != null && prev !== 0 ? mktRound((price - prev) / prev * 100, 2) : null),
    volume: null,
    decimals: 2, time: (String(f[17] == null ? "" : String(f[17]).replace(/\//g, "-")) + " " + String(f[18] == null ? "" : f[18])).trim(),
  });
}

/* ---------- 新浪源 ---------- */

function SinaSource(opts) {
  opts = opts || {};
  this._net = { transport: opts.transport, lookupImpl: opts.lookupImpl };
  this.capabilities = ["quote", "kline"];
  this.klineTimeCursor = false;   // 不吃时间游标，一次只给当日最近 count 根（翻页会拿重复数据）
}
SinaSource.prototype.name = "sina";
SinaSource.prototype.priority = 1;   // 免费源优先：行情与分钟线不消耗金十额度
SinaSource.prototype.can = mktSourceCan;
SinaSource.prototype.supportsCodes = function (code, method) {
  return !!mktOwn(MARKET_SINA_MAP, code) && (method !== "kline" || !!mktOwn(MARKET_SINA_MIN_SYMBOL, code));
};

/* 当日分钟线：新浪返回 [时间, 现价, 0, 0, 均价, 完整时间戳]，没有 OHLC，
 * 统一用现价填开高低收（走势线够用，K 线级细节不可得）；量缺失为 null。 */
SinaSource.prototype.kline = async function (code, count, _time, call) {
  const sym = mktOwn(MARKET_SINA_MIN_SYMBOL, code);
  if (!sym) throw mktErr("unsupported", "新浪分钟线不支持 " + code);
  count = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
  const url = "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_" + sym + "=/" +
    "GlobalFuturesService.getGlobalFuturesMinLine?symbol=" + sym;
  let body;
  try {
    const res = await mktFreeGet(this._net, url, call, MARKET_LIMITS.klineBytes, { "Referer": MARKET_SINA_REFERER });
    body = res.bytes.toString("utf8");
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw mktErr("network", "新浪分钟线请求失败: " + (e && e.message ? e.message : e));
  }
  const m = body.match(/=\((\{[\s\S]*\})\)/);
  if (!m) throw mktErr("parse", "新浪 " + code + " 分钟线格式异常");
  const parsed = mktParseJson(m[1], "新浪 " + code + " 分钟线 JSON 解析失败");
  const rows = parsed.minLine_1d || [];
  if (!rows.length) throw mktErr("empty", "新浪 " + code + " 无分钟线");
  const bars = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length < 2) continue;
    const stamp = r[r.length - 1];
    const ts = typeof stamp === "string" && stamp.length > 10
      ? Math.floor(new Date(stamp.replace(" ", "T") + "+08:00").getTime() / 1000)
      : null;
    const price = mktNum(r[1]);
    if (ts == null || !Number.isFinite(ts) || price == null) continue;
    bars.push({ time: ts, open: price, high: price, low: price, close: price, volume: null });
  }
  bars.sort((a, b) => a.time - b.time);   // 升序（新浪本就升序，稳妥起见再排一次）+ 取最近 count 根
  const meta = mktOwn(MARKET_SINA_MAP, code);
  return { code, name: (meta && meta.name) || code, klines: bars.slice(-count) };
};

SinaSource.prototype.quote = async function (code, call) {
  const meta = mktOwn(MARKET_SINA_MAP, code);
  if (!meta) throw mktErr("unsupported", "新浪源不支持 " + code);
  let text;
  try {
    const res = await mktFreeGet(this._net, "https://hq.sinajs.cn/list=" + meta.sina, call,
      MARKET_LIMITS.quoteBytes, { "Referer": MARKET_SINA_REFERER });
    text = mktDecodeGbk(res.bytes);   // 新浪返回 GBK
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw mktErr("network", "新浪请求失败: " + (e && e.message ? e.message : e));
  }
  const m = text.match(/="([^"]*)"/);
  if (!m || !m[1]) throw mktErr("empty", "新浪无 " + code + " 数据");
  const q = meta.kind === "hf" ? mktParseHf(m[1], meta)
    : meta.kind === "fx" ? mktParseFx(m[1], meta)
      : mktParseRt(m[1], meta);
  if (!q) throw mktErr("parse", "新浪 " + code + " 数据解析失败");
  return q;
};

/* ---------- 腾讯源 ---------- */

/* qt.gtimg 字段序（实测，美股/港股/A股一致，~ 分隔）：
 * [1]名称 [3]现价 [4]昨收 [5]今开 [6]成交量 [30]时间 [31]涨跌额 [32]涨跌% [33]最高 [34]最低 */
function mktParseQt(raw, code) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  const price = mktNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = mktNum(f[4]);
  return mktNormalizeQuote({
    code, name: f[1],
    price,
    open: mktNum(f[5]),
    high: mktNum(f[33]),
    low: mktNum(f[34]),
    change: mktNum(f[31]) != null ? mktNum(f[31]) : (prev != null ? mktRound(price - prev, 4) : null),
    changePercent: mktNum(f[32]) != null ? mktNum(f[32]) : (prev != null && prev !== 0 ? mktRound((price - prev) / prev * 100, 2) : null),
    volume: mktNum(f[6]),
    decimals: mktDecimalsForPrice(price),
    time: f[30] == null ? "" : String(f[30]),
  });
}

/* 分时行 "0930 3657.99 3744124 6233609466.50" → { time, price, volume }；按日期补全时间戳（+08:00） */
function mktParseMinRow(row, day) {
  const parts = String(row).trim().split(/\s+/);
  if (parts.length < 2) return null;
  const hhmm = parts[0], price = mktNum(parts[1]);
  if (!/^\d{4}$/.test(hhmm) || price == null) return null;
  const time = day
    ? Math.floor(new Date(day + "T" + hhmm.slice(0, 2) + ":" + hhmm.slice(2) + ":00+08:00").getTime() / 1000)
    : null;
  if (time == null || !Number.isFinite(time)) return null;
  return { time, price, volume: mktNum(parts[2]) };
}

function TencentSource(opts) {
  opts = opts || {};
  this._net = { transport: opts.transport, lookupImpl: opts.lookupImpl };
  this.capabilities = ["quote", "kline"];
  this.klineTimeCursor = false;   // 只有 A 股有 5 分钟线可拼更早数据；恒指/美指只有当日分时
}
TencentSource.prototype.name = "tencent";
TencentSource.prototype.priority = 2;   // 新浪(1)之后、金十(9)之前：A股/恒指/美指的免费行情与分时
TencentSource.prototype.can = mktSourceCan;
TencentSource.prototype.supportsCodes = function (code) { return !!mktOwn(MARKET_TENCENT_MAP, code); };

TencentSource.prototype._qt = async function (codes, call) {
  let text;
  try {
    const res = await mktFreeGet(this._net, "https://qt.gtimg.cn/q=" + codes.join(","), call, MARKET_LIMITS.quoteBytes);
    text = mktDecodeGbk(res.bytes);
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw mktErr("network", "腾讯行情请求失败: " + (e && e.message ? e.message : e));
  }
  const out = {};
  for (const line of text.split(";")) {
    const codeMatch = /v_(\w+)=/.exec(line);
    if (!codeMatch) continue;
    const raw = line.trim();
    if (raw.indexOf("none_match") >= 0) continue;   // 无匹配代码的占位行跳过
    const tencentCode = codeMatch[1];
    let pluginCode = null;
    for (const key of Object.keys(MARKET_TENCENT_MAP)) {
      if (MARKET_TENCENT_MAP[key].toLowerCase() === tencentCode.toLowerCase()) { pluginCode = key; break; }
    }
    if (pluginCode) {
      const q = mktParseQt(raw, pluginCode);
      if (q) out[pluginCode] = q;
    }
  }
  return out;
};

TencentSource.prototype.quote = async function (code, call) {
  const t = mktOwn(MARKET_TENCENT_MAP, code);
  if (!t) throw mktErr("unsupported", "腾讯源不支持 " + code);
  const qs = await this._qt([t], call);
  if (!qs[code]) throw mktErr("empty", "腾讯无 " + code + " 数据");
  return qs[code];
};

TencentSource.prototype.kline = async function (code, count, _time, call) {
  const t = mktOwn(MARKET_TENCENT_MAP, code);
  if (!t) throw mktErr("unsupported", "腾讯源不支持 " + code);
  count = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
  /* 当日分时：全部品种都有（美股盘中才有数据） */
  let body;
  try {
    const res = await mktFreeGet(this._net, "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" + t, call, MARKET_LIMITS.klineBytes);
    body = mktParseJson(res.bytes.toString("utf8"), "腾讯分时 JSON 解析失败");
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw mktErr("network", "腾讯分时请求失败: " + (e && e.message ? e.message : e));
  }
  const node = body && body.data ? body.data[t] : null;
  const rows = node && node.data && node.data.data ? node.data.data : [];
  if (!rows.length) throw mktErr("empty", "腾讯无 " + code + " 分时");

  /* date 字段是 YYYYMMDD（A股）或空（盘中美股）；兼容两种再兜底 qt[30] */
  let day = (node.data && node.data.date) || "";
  if (/^\d{8}$/.test(day)) day = day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
  else {
    day = String(day).replace(/\//g, "-");
    if (!day) {
      const qtArr = node.qt && node.qt[t] ? node.qt[t] : null;
      const t30 = qtArr && qtArr[30] ? String(qtArr[30]).slice(0, 10).replace(/\//g, "-") : "";
      day = t30;
    }
  }
  const bars = [];
  for (const r of rows) {
    const p = mktParseMinRow(r, day);
    if (p) bars.push({ time: p.time, open: p.price, high: p.price, low: p.price, close: p.price, volume: p.volume });
  }
  bars.sort((a, b) => a.time - b.time);

  /* A 股：用 5 分钟 K 线补更早的数据（320 根 ≈ 11 个交易日，足够 4 时档）。
   * 注意：mkline 只对 A 股代码有效；恒指/美指只有当日分时，2/4 时档凑不齐也不回退金十。 */
  if (/^(sh|sz)/.test(t)) {
    let kbody = null;
    try {
      const kres = await mktFreeGet(this._net, "https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=" + t + ",m5,,320,1", call, MARKET_LIMITS.klineBytes);
      kbody = mktParseJson(kres.bytes.toString("utf8"), "腾讯五分钟线 JSON 解析失败");
    } catch (e) { kbody = null; }   // 分时已可用；5 分钟线失败不致命
    if (kbody) {
      const m5 = kbody && kbody.data && kbody.data[t] && kbody.data[t].m5 ? kbody.data[t].m5 : [];
      for (const k of m5) {
        const iso = String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00");
        const ts = Math.floor(new Date(iso).getTime() / 1000);
        if (Number.isFinite(ts)) bars.push({ time: ts, open: mktNum(k[1]), close: mktNum(k[2]), high: mktNum(k[3]), low: mktNum(k[4]), volume: mktNum(k[5]) });
      }
      bars.sort((a, b) => a.time - b.time);
      /* 5 分钟线与当日分时重叠时段去重（保留先到的分时精度） */
      const seen = {};
      const deduped = [];
      for (const b of bars) {
        if (seen[b.time]) continue;
        seen[b.time] = true;
        deduped.push(b);
      }
      return { code, name: (node.qt && node.qt[t] && node.qt[t][1]) || code, klines: deduped.slice(-count) };
    }
  }
  return { code, name: (node.qt && node.qt[t] && node.qt[t][1]) || code, klines: bars.slice(-count) };
};

/* ---------- 东方财富快讯源 ---------- */

function EastmoneySource(opts) {
  opts = opts || {};
  this._net = { transport: opts.transport, lookupImpl: opts.lookupImpl };
  this._now = typeof opts.now === "function" ? opts.now : Date.now;
  this.capabilities = ["flash"];
}
EastmoneySource.prototype.name = "eastmoney";
EastmoneySource.prototype.priority = 10;   // 快讯优先用金十（有重磅标记与外链），东财兜底
EastmoneySource.prototype.can = mktSourceCan;
EastmoneySource.prototype.supportsCodes = null;

EastmoneySource.prototype.flash = async function (cursor, call) {
  /* 东财用 sortEnd 游标翻页；首屏拿最新，往后翻用上页最后一条的 sortEnd。
   * 游标拼 URL 前先限字符集（fail-closed）：真实 sortEnd 是纯数字串（时间戳形态），
   * 出现其它字符或超过 64 字符一律 unsupported，不发起请求。 */
  const cur = cursor == null ? "" : String(cursor);
  if (cur !== "" && !/^[0-9A-Za-z ._,:+-]{1,64}$/.test(cur)) {
    throw mktErr("unsupported", "东财快讯游标字符非法");
  }
  const url = "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=" +
    encodeURIComponent(cur) + "&pageSize=20&req_trace=" + this._now();
  let body;
  try {
    const res = await mktFreeGet(this._net, url, call, MARKET_LIMITS.flashBytes);
    body = mktParseJson(res.bytes.toString("utf8"), "东财快讯 JSON 解析失败");
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw mktErr("network", "东财快讯请求失败: " + (e && e.message ? e.message : e));
  }
  if (body.code !== "1" || !body.data || !body.data.fastNewsList) {
    throw mktErr("parse", "东财快讯返回异常: " + (body.message != null ? body.message : body.code));
  }
  const items = body.data.fastNewsList.map((x) => mktCompactFlash({
    time: (String(x.showTime == null ? "" : x.showTime).replace(" ", "T")) + "+08:00",
    content: x.summary != null ? x.summary : (x.title != null ? x.title : ""),
    url: "",
  }));
  return { items, next_cursor: body.data.sortEnd != null ? body.data.sortEnd : null, has_more: items.length >= 20 };
};

/* 东财无关键词搜索接口，保持能力诚实：capabilities 不含 searchFlash，本方法不会被路由调用 */
/* 04-market-jin10.cjs —— 金十源：Streamable HTTP MCP 客户端、数据整理与每日预算。
 * 协议（MCP Streamable HTTP）：POST initialize → 收 Mcp-Session-Id → POST notifications/initialized →
 * POST tools/call（回带 Mcp-Session-Id）；JSON-RPC 2.0；Accept: application/json, text/event-stream；
 * 响应可能是 JSON 或 SSE（data: 行）。本机没有合法 Token、无法真实验证：按规范与金十参考实现，
 * 【未验证，待真实账号校准】——测试用注入传输的合成响应覆盖 JSON 与 SSE 两种形态。
 * 预算（§4.4）：quote 50 / kline 30 / searchFlash 30（北京时间换日归零），超预算抛 budget 静默让位。
 * Token 只作为 Authorization 头存在于内存；错误、日志、导出数据一律不含 Token。 */
"use strict";

/* 宽松数值 + 原串小数位（金十参考 shared/jin10.mjs 的 num/decimals 同款） */

function mktCompactQuote(q) {
  return mktNormalizeQuote({
    code: q.code, name: q.name,
    price: q.close, open: q.open, high: q.high, low: q.low,
    change: q.ups_price, changePercent: q.ups_percent, volume: q.volume,
    decimals: mktDecimalsOf(q.close), time: q.time,
  });
}

function mktCompactEvent(e) {
  return {
    time: e.pub_time, title: e.title, star: e.star != null ? e.star : 0,
    actual: e.actual != null ? e.actual : null, consensus: e.consensus != null ? e.consensus : null,
    previous: e.previous != null ? e.previous : null,
    impact: e.affect_txt != null ? e.affect_txt : "",
  };
}

function mktCompactFlash(f) {
  return {
    time: f.time, content: f.content, url: f.url != null ? f.url : "",
    important: /^\s*【/.test(String(f.content == null ? "" : f.content)),
  };
}

/* SSE 响应里抽 JSON-RPC 消息：逐行取 data: 前缀，JSON.parse 直到拿到带 result/error 的消息 */
function mktSseExtract(text) {
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^data:/.test(line)) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      const msg = JSON.parse(payload);
      if (msg && (msg.result !== undefined || msg.error !== undefined || msg.method !== undefined)) return msg;
    } catch (e) { /* 非 JSON data 行跳过 */ }
  }
  throw mktErr("parse", "jin10 SSE 响应中没有可解析的 JSON-RPC 消息");
}

/* 从响应字节抽 JSON-RPC 消息：整体是 JSON 或 SSE 两种形态 */
function mktRpcFromBytes(bytes) {
  const text = bytes.toString("utf8");
  const head = text.slice(0, 1);
  if (head === "{") return mktParseJson(text, "jin10 响应 JSON 解析失败");
  return mktSseExtract(text);
}

/* ---------- 金十 MCP 客户端（懒连接，失败后 reset 以便下次重试） ---------- */

function mktJin10Create(opts) {
  const apiKey = String((opts && opts.apiKey) || "");
  const transport = opts && opts.transport;
  const lookupImpl = opts && opts.lookupImpl;
  let sid = null;
  let ready = false;
  let connecting = null;
  let nextId = 1;

  /* Token 防回显（§6.4）：所有对外抛出的错误消息里，apiKey 原文一律替换为 "sk-…"。
   * 上游错误信息可能被服务端原样回显请求内容，这里在客户端出口统一清洗一次。 */
  function scrubText(text) {
    const s = String(text == null ? "" : text);
    if (!apiKey || s.indexOf(apiKey) < 0) return s;
    return s.split(apiKey).join("sk-…");
  }
  function scrubErr(e) {
    if (e && typeof e.message === "string") {
      const s = scrubText(e.message);
      if (s !== e.message) { try { e.message = s; } catch (err) { /* message 只读时放弃清洗 */ } }
    }
    return e;
  }

  function reset() { sid = null; ready = false; connecting = null; }

  function post(body, call) {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "Authorization": "Bearer " + apiKey,
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    return mktFetchBounded(MARKET_JIN10_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      limitBytes: MARKET_LIMITS.jin10Bytes,
      signal: call && call.signal,
      transport,
      lookupImpl,
    });
  }

  function rpcErrMessage(err) {
    const m = scrubText(err && err.message ? String(err.message) : String(err));
    return m.length > 120 ? m.slice(0, 120) + "…" : m;
  }

  async function ensureSession(call) {
    if (ready) return;
    if (!apiKey) throw mktErr("auth", "未配置 jin10 API Key");
    if (!connecting) {
      connecting = (async () => {
        const res = await post({
          jsonrpc: "2.0", id: nextId++, method: "initialize",
          params: {
            protocolVersion: "2025-03-26", capabilities: {},
            clientInfo: { name: "zcode-market-client", version: "0.1.0" },
          },
        }, call).catch((e) => { throw scrubErr(e); });
        /* 解析错误同样过清洗：parse 消息带响应体前 120 字符，可能回显 Token */
        let msg;
        try { msg = mktRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
        if (msg.error) throw mktErr("upstream", "jin10 initialize 失败: " + rpcErrMessage(msg.error));
        const sidHeader = res.headers && (res.headers["mcp-session-id"] != null ? res.headers["mcp-session-id"] : res.headers["Mcp-Session-Id"]);
        sid = sidHeader != null ? String(sidHeader) : null;
        /* notifications/initialized：无 id 通知；网关返回 202/200 即可，失败不阻塞（部分实现无响应体） */
        try { await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, call); } catch (e) { /* 忽略通知失败 */ }
        ready = true;
      })().catch((e) => { reset(); throw e; });
    }
    try { await connecting; connecting = null; } catch (e) { connecting = null; throw e; }
  }

  async function call(tool, args, call) {
    await ensureSession(call);
    let res;
    try {
      res = await post({
        jsonrpc: "2.0", id: nextId++, method: "tools/call",
        params: { name: tool, arguments: args || {} },
      }, call);
    } catch (e) {
      reset();   // 连接可能已失效，下次重连
      throw scrubErr(e);
    }
    let msg;
    try { msg = mktRpcFromBytes(res.bytes); } catch (e) { reset(); throw scrubErr(e); }
    if (msg.error) { reset(); throw mktErr("upstream", "jin10 " + tool + " 调用失败: " + rpcErrMessage(msg.error)); }
    const result = msg.result || {};
    const content = Array.isArray(result.content) ? result.content : [];
    let text = "";
    for (const c of content) {
      if (c && c.type === "text" && typeof c.text === "string") { text = c.text; break; }
    }
    if (result.isError) throw mktErr("upstream", "jin10 " + tool + " 返回错误: " + scrubText(text.slice(0, 120) || "unknown"));
    let payload;
    try { payload = mktParseJson(text, "jin10 " + tool + " 返回异常"); } catch (e) { throw scrubErr(e); }
    if (payload.status !== 200) throw mktErr("upstream", "jin10 " + tool + " 上游错误: " + scrubText(payload.message != null ? payload.message : payload.status));
    return payload.data;
  }

  return {
    call,
    reset,
    close: async () => { reset(); },
  };
}

/* ---------- 离线 mock 客户端（确定性，零联网；mode: ok / quota / badkey） ----------
 * 照金十参考 createMockClient 语义重写：quota → 所有调用返回「额度用尽」；
 * badkey → 所有调用返回「Key 无效」；ok → 由代码哈希与时间推导的确定假数据。 */
function mktJin10MockCreate(mode, nowFn) {
  const now = nowFn || Date.now;
  const QUOTA = "MCP error -32000: 今日该工具调用次数已达上限，请明日再试";
  const BADKEY = "连接 jin10 失败：API Key 无效";
  const seed = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const price = (code) => { const h = seed(code); const base = 10 + (h % 3000); return Number((base + (h % 100) / 100).toFixed(base > 500 ? 2 : 3)); };
  const rej = (msg) => Promise.reject(mktErr("upstream", msg));
  const guard = () => { if (mode === "quota") return rej(QUOTA); if (mode === "badkey") return rej(BADKEY); };

  async function call(tool, args) {
    const g = guard();
    if (g) throw await g;
    args = args || {};
    if (tool === "get_quote") {
      const code = args.code;
      const p = price(code);
      const pct = Number((((seed(code + Math.floor(now() / 6e4)) % 240) - 120) / 100).toFixed(2));
      return {
        code, name: code, open: p, high: Number((p * 1.008).toFixed(4)), low: Number((p * 0.992).toFixed(4)),
        close: p, ups_price: (p * pct / 100).toFixed(2), ups_percent: pct.toFixed(2),
        volume: String(1000 + (seed(code) % 90000)), time: mktBjStamp(now()),
      };
    }
    if (tool === "get_kline") {
      /* 金十语义：time 是终点，往前取 count 根，降序 */
      const code = args.code;
      const count = Math.max(1, Math.min(100, Number(args.count) || 100));
      const end = args.time != null ? Number(args.time) : Math.floor(now() / 1000);
      const base = price(code);
      const klines = [];
      let acc = 0;
      for (let i = 0; i < count; i++) {
        const t = end - i * 60;
        const r = (seed(t) % 1001) / 1000 - 0.5;
        acc = acc * 0.96 + r * base * 0.0021;
        const o = base + acc - r * base * 0.0007;
        const c = base + acc;
        const w = Math.abs(r) * base * 0.0012 + (seed(t + 5) % 40) / 1e4 * base;
        const high = Math.max(o, c) + w;
        const low = Math.min(o, c) - w * 0.8;
        const f = (v) => v.toFixed(base > 500 ? 2 : 3);
        klines.push({ time: t, open: f(o), high: f(high), low: f(low), close: f(c), volume: String(100 + (seed(t * 3) % 900)) });
      }
      return { code, name: code, klines };
    }
    if (tool === "list_calendar") {
      const events = [];
      for (let d = -2; d <= 4; d++) {
        for (let h = 0; h < 13; h++) {
          const dayStr = new Date(now() + d * 864e5).toISOString().slice(0, 10);
          const hr = (h * 2 + 7) % 24;
          const t = dayStr + " " + String(hr).padStart(2, "0") + ":30";
          const past = new Date(t.replace(" ", "T") + ":00+08:00").getTime() < now();
          const star = (seed(dayStr + h) % 5) + 1;
          events.push({
            pub_time: t, title: "模拟数据 " + dayStr.slice(5) + " " + h + " 时 · 星级" + star, star,
            actual: past ? String((seed(t) % 900) / 10) : null,
            consensus: String((seed(t + 1) % 500) / 10),
            previous: String((seed(t + 2) % 500) / 10),
            affect_txt: past ? (seed(t + 3) % 2 ? "利多" : "利空") : "未公布",
          });
        }
      }
      return events;
    }
    if (tool === "list_flash") {
      const page = Number(args.cursor != null ? args.cursor : 0) || 0;
      const items = [];
      const TOPICS = ["美国至12月6日当周初请失业金人数", "美联储官员发表讲话", "现货黄金短线走高 5 美元",
        "欧洲央行公布货币政策会议纪要", "OPEC+ 重申减产节奏", "纳斯达克中国金龙指数收涨"];
      for (let i = 0; i < 20; i++) {
        const n = page * 20 + i;
        const imp = (seed(n) % 3) === 0;
        const bodyText = TOPICS[seed(n + 11) % TOPICS.length];
        items.push({
          time: new Date(now() - n * 9e5).toISOString(),
          content: imp ? "【" + bodyText + "】" + bodyText + "，市场反应温和。" : bodyText + "，稍后公布。",
          url: "",
        });
      }
      return { items, next_cursor: page < 4 ? String(page + 1) : null, has_more: page < 4 };
    }
    if (tool === "search_flash") {
      const items = [];
      for (let i = 0; i < 30; i++) {
        items.push({
          time: new Date(now() - i * 12e5).toISOString(),
          content: "【模拟搜索】关于「" + (args.keyword == null ? "" : args.keyword) + "」的第 " + (i + 1) + " 条快讯。",
          url: "",
        });
      }
      return { items };
    }
    throw mktErr("upstream", "mock 未知工具 " + tool);
  }

  return { call, reset() {}, close: async () => {} };
}

/* ---------- 金十源适配器（统一 Source 接口 + 预算/额度映射） ---------- */

function Jin10Source(opts) {
  opts = opts || {};
  this._now = typeof opts.now === "function" ? opts.now : Date.now;
  /* apiKey 仅保留用于错误消息清洗（Token 防回显）：不导出、不进任何返回数据 */
  this._scrubKey = String(opts.apiKey || "");
  /* 客户端可注入（mock 模式注入 mktJin10MockCreate 产物；生产走真实 MCP 客户端） */
  this._client = opts.client || mktJin10Create(opts);
  this._used = new Map();   // capability → { day, n }
  this.capabilities = ["quote", "kline", "calendar", "flash", "searchFlash"];
  this.klineTimeCursor = true;   // 支持 time 游标（time 为终点往前取）
}
Jin10Source.prototype.name = "jin10";
Jin10Source.prototype.priority = 9;   // 只在日历/快讯上无可替代；行情与分钟线让位给免费源
Jin10Source.prototype.can = mktSourceCan;
Jin10Source.prototype.supportsCodes = null;

/* 当日已用次数（北京时间换日归零） */
Jin10Source.prototype.usage = function (cap) {
  const day = mktBjDay(this._now());
  const hit = this._used.get(cap);
  if (!hit || hit.day !== day) return { day, n: 0 };
  return hit;
};
Jin10Source.prototype.usageInfo = function () {
  const out = [];
  for (const cap of Object.keys(MARKET_DAILY_BUDGET)) {
    const u = this.usage(cap);
    out.push({ cap, day: u.day, n: u.n, budget: MARKET_DAILY_BUDGET[cap] });
  }
  return out;
};
Jin10Source.prototype._overBudget = function (cap) {
  const budget = mktOwn(MARKET_DAILY_BUDGET, cap);   // 只认自有属性，与其它表同一纪律
  if (budget == null) return false;
  return this.usage(cap).n >= budget;
};
Jin10Source.prototype._count = function (cap) {
  const u = this.usage(cap);
  this._used.set(cap, { day: u.day, n: u.n + 1 });
};

/* Token 防回显：凡包含 apiKey 原文的对外消息一律替换为 "sk-…"（第二道清洗，客户端已洗一次） */
Jin10Source.prototype._scrub = function (msg) {
  const key = this._scrubKey;
  const s = String(msg == null ? "" : msg);
  if (!key || s.indexOf(key) < 0) return s;
  return s.split(key).join("sk-…");
};

/* 把客户端错误映射成统一错误：额度特征 → quota；401/403 → auth；其余原样/包装 */
Jin10Source.prototype._mapErr = function (e, tool) {
  const raw = e && e.message ? String(e.message) : String(e);
  const msg = this._scrub(raw);
  if (mktIsQuotaText(msg)) return mktErr("quota", msg);
  if (e && e.httpStatus === 401) return mktErr("auth", "jin10 " + tool + " 认证失败：API Key 无效");
  if (e && e.httpStatus === 403) return mktErr("auth", "jin10 " + tool + " 无权限：API Key 无效或无权限");
  if (e instanceof SourceError) {
    const out = mktErr(e.code, msg);
    if (e.httpStatus != null) out.httpStatus = e.httpStatus;
    return out;
  }
  return mktErr("upstream", "jin10 " + tool + " 调用失败: " + (msg.length > 120 ? msg.slice(0, 120) + "…" : msg));
};

Jin10Source.prototype._wrap = function (start, cap) {
  if (cap && this._overBudget(cap)) {
    return Promise.reject(mktErr("budget", "jin10 " + cap + " 今日调用已达本地预算，改用免费源"));
  }
  if (cap) this._count(cap);
  const tool = cap === "quote" ? "get_quote" : cap === "kline" ? "get_kline"
    : cap === "searchFlash" ? "search_flash" : cap;
  return start().then((data) => data).catch((e) => { throw this._mapErr(e, tool); });
};

Jin10Source.prototype.quote = function (code, call) {
  const self = this;
  return this._wrap(() => self._client.call("get_quote", { code }, call), "quote")
    .then((d) => mktCompactQuote(Object.assign({ code }, d)));
};
Jin10Source.prototype.kline = function (code, count, time, call) {
  const self = this;
  /* 金十 get_kline 的 count 合法域是 1-100：超出自源内钳位，客户端翻页按 100 根/页补齐 */
  const n = mktNum(count) != null && count >= 1 ? Math.min(100, Math.floor(count)) : 100;
  const args = time != null ? { code, count: n, time } : { code, count: n };
  return this._wrap(() => self._client.call("get_kline", args, call), "kline");
};
Jin10Source.prototype.calendar = function (_cursorOrCall, call) {
  const self = this;
  return this._wrap(() => self._client.call("list_calendar", {}, call), null)
    .then((rows) => (rows || []).map(mktCompactEvent));
};
Jin10Source.prototype.flash = function (cursor, call) {
  const self = this;
  return this._wrap(() => self._client.call("list_flash", cursor != null && cursor !== "" ? { cursor } : {}, call), null)
    .then((d) => ({
      items: ((d && d.items) || []).map(mktCompactFlash),
      next_cursor: d && d.next_cursor != null ? d.next_cursor : null,
      has_more: !!(d && d.has_more),
    }));
};
Jin10Source.prototype.searchFlash = function (keyword, call) {
  const self = this;
  return this._wrap(() => self._client.call("search_flash", { keyword }, call), "searchFlash")
    .then((d) => {
      const rows = Array.isArray(d) ? d : ((d && (d.items || d.data)) || []);
      return { items: rows.map(mktCompactFlash), next_cursor: null, has_more: false };
    });
};
Jin10Source.prototype.close = function () {
  try { return this._client.close(); } catch (e) { return Promise.resolve(); }
};
/* 05-market-manager.cjs —— 数据源管理器：按能力路由 + 失败回退 + 额度熔断 + 预算让位（§4）。
 * - 源链 = 按 priority 升序、声明了该能力、支持该品种、且该 (源, 能力) 未被熔断的源；空链 → no_source。
 * - 失败回退：逐个尝试，首个成功返回 { result, source, timeCursor }；全部失败抛最后一个错误。
 * - 额度熔断：code === "quota" → 只熔断该 (源, 能力) 到北京时间次日 0 点（金十额度按工具计），
 *   经 onQuota 通知后免费源接手；其余能力不受影响。
 * - 预算让位：code === "budget" → 静默落到下一源，不计入错误。
 * - 无凭据：未配置金十 Token 时不注册金十源（§4.5）。 */
"use strict";

function createSourceManager(opts) {
  opts = opts || {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const onQuota = typeof opts.onQuota === "function" ? opts.onQuota : null;
  const entries = [];

  if (opts.mock) {
    /* mock 模式：全部数据源换成确定性离线实现（含免费源），零联网（§8） */
    const mocks = mktCreateMockSources(opts.mock === true ? "ok" : String(opts.mock), now);
    for (const s of mocks) entries.push({ src: s, disabled: new Map() });
  } else {
    const net = { transport: opts.transport, lookupImpl: opts.lookupImpl };
    if (opts.apiKey) {
      entries.push({ src: new Jin10Source({ apiKey: opts.apiKey, transport: opts.transport, lookupImpl: opts.lookupImpl, now }), disabled: new Map() });
    }
    entries.push({ src: new SinaSource(net), disabled: new Map() });
    entries.push({ src: new TencentSource(net), disabled: new Map() });
    entries.push({ src: new EastmoneySource({ transport: net.transport, lookupImpl: net.lookupImpl, now }), disabled: new Map() });
  }
  entries.sort((a, b) => a.src.priority - b.src.priority);

  function isOff(entry, cap) {
    const u = entry.disabled.get(cap);
    return u != null && u > now();
  }
  function offUntil(entry) {
    let max = 0;
    const t = now();
    for (const u of entry.disabled.values()) if (u > t && u > max) max = u;
    return max || null;
  }

  function chain(method, code) {
    const out = [];
    for (const entry of entries) {
      if (isOff(entry, method)) continue;
      if (entry.src.can(code, method)) out.push(entry.src);
    }
    return out;
  }

  /* 核心方法：按优先级尝试，失败回退。返回 { result, source, timeCursor } */
  async function withFallback(method, args, call) {
    const sources = chain(method, args.code);
    if (!sources.length) throw mktErr("no_source", "没有可用的数据源提供 " + method);
    let lastErr = null;
    for (const src of sources) {
      try {
        let result;
        if (method === "kline") result = await src.kline(args.code, args.count, args.time, call);
        else if (method === "flash") result = await src.flash(args.cursor, call);
        else if (method === "searchFlash") result = await src.searchFlash(args.keyword, call);
        else if (method === "calendar") result = await src.calendar(null, call);
        else result = await src.quote(args.code, call);
        return { result, source: src.name, timeCursor: src.klineTimeCursor !== false };
      } catch (e) {
        lastErr = e;
        if (e && e.code === "quota") {
          /* 该源该能力今日额度耗尽：只熔断这一项，其余能力继续可用 */
          for (const entry of entries) {
            if (entry.src === src) { entry.disabled.set(method, mktNextBjMidnight(now())); break; }
          }
          if (onQuota) {
            try { onQuota(src.name, method, e.message); } catch (e2) { /* 通知回调自吞 */ }
          }
          continue;   // 免费源接手
        }
        if (e && e.code === "budget") continue;   // 预算耗尽（静默）：不当成错误上报
        /* 其它错误（网络/解析/http）：记录后继续回退 */
      }
    }
    throw lastErr || mktErr("all_failed", method + " 所有数据源都失败");
  }

  return {
    /* 某品种的 K 线是否有「非金十」的源可提供：迷你走势这类装饰性数据没有免费源就不该烧额度（§4.6） */
    hasFreeKline(code) {
      for (const entry of entries) {
        if (entry.src.name !== "jin10" && entry.src.can(code, "kline")) return true;
      }
      return false;
    },
    hasSource(name) {
      for (const entry of entries) if (entry.src.name === name) return true;
      return false;
    },
    quote(code, call) { return withFallback("quote", { code }, call); },
    kline(code, count, time, call) { return withFallback("kline", { code, count, time }, call); },
    calendar(call) { return withFallback("calendar", {}, call); },
    flash(cursor, call) { return withFallback("flash", { cursor }, call); },
    searchFlash(keyword, call) { return withFallback("searchFlash", { keyword }, call); },
    /* 测试辅助：手动禁用一个源（模拟熔断） */
    disable(name, cap) {
      for (const entry of entries) {
        if (entry.src.name === name) { entry.disabled.set(cap || "quote", now() + 86400e3); return; }
      }
    },
    /* 日历只有金十提供：该能力额度熔断后链为空，给出明确错误（上层走缓存降级） */
    sourcesInfo() {
      const t = now();
      return entries.map((entry) => ({
        name: entry.src.name,
        priority: entry.src.priority,
        capabilities: entry.src.capabilities.slice(),
        disabledUntil: offUntil(entry),
        disabledCaps: [...entry.disabled.entries()].filter(([, u]) => u > t).map(([c]) => c),
        /* 金十暴露当日预算用量（无凭据内容），设置页据此显示额度消耗 */
        usage: typeof entry.src.usageInfo === "function" ? entry.src.usageInfo() : null,
      }));
    },
    closeAll() {
      const ps = [];
      for (const entry of entries) {
        if (typeof entry.src.close === "function") {
          try { ps.push(Promise.resolve(entry.src.close())); } catch (e) { /* 关闭自吞 */ }
        }
      }
      return Promise.all(ps).then(() => undefined);
    },
  };
}
/* 06-market-client.cjs —— 客户端工厂（状态所有者，§5/§7）+ Mock 数据源 + 命令行入口。
 * 拉取式（pull）：模块不起定时器；refreshQuotes/kline/calendar/flash 在数据过期时才发请求，
 * 未过期直接回缓存；并发同键请求合并为一次网络调用。stop() 中止在途请求、幂等。
 * Mock（§8）：opts.mock 为真时全部数据源换成确定性离线实现（价格由代码哈希与分钟数推导），
 * 零联网；"quota"/"badkey" 只影响金十 mock，免费源照常返回确定数据。
 * 命令行入口（仅技术验证，不写盘）：node market-client.cjs --smoke [--mock] [--json]；
 * 只有命令行入口读 JIN10_API_KEY / JIN10_MOCK（§6.6），模块本体不读 process.env。 */
"use strict";

/* ---------- Mock 免费源（确定性离线实现） ---------- */

function mktMockSeed(s) {
  let h = 7;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
function mktMockPrice(code) {
  const h = mktMockSeed(code);
  const base = 10 + (h % 3000);
  return Number((base + (h % 100) / 100).toFixed(base > 500 ? 2 : 3));
}

function mktMockQuoteRow(code, source, now) {
  const p = mktMockPrice(code);
  const pct = ((mktMockSeed(code + "@" + Math.floor(now() / 6e4)) % 240) - 120) / 100;
  const prev = Number((p / (1 + pct / 100)).toFixed(p >= 10 ? 2 : 4));
  return mktNormalizeQuote({
    code, name: mktNameOf(code), price: p,
    open: prev, high: Number((p * 1.004).toFixed(2)), low: Number((p * 0.996).toFixed(2)),
    change: mktRound(p - prev, 4), changePercent: mktRound(pct, 2),
    volume: 1000 + (mktMockSeed(code) % 90000),
    decimals: mktDecimalsForPrice(p), time: mktBjStamp(now()), source,
  });
}

function mktMockKline(code, count, now) {
  const base = mktMockPrice(code);
  const end = Math.floor(now() / 1000);
  const bars = [];
  let acc = 0;
  for (let i = count - 1; i >= 0; i--) {   // 从旧到新，升序
    const t = end - i * 60;
    const r = (mktMockSeed(t) % 1001) / 1000 - 0.5;
    acc = acc * 0.96 + r * base * 0.0021;
    const c = base + acc;
    const o = c - r * base * 0.0007;
    const w = Math.abs(r) * base * 0.0012;
    bars.push(mktNormalizeBar({
      time: t, open: o.toFixed(3), high: (Math.max(o, c) + w).toFixed(3),
      low: (Math.min(o, c) - w).toFixed(3), close: c.toFixed(3),
      volume: String(100 + (mktMockSeed(t * 3) % 900)),
    }));
  }
  return bars;
}

const MARKET_MOCK_FLASH_TOPICS = ["美国至12月6日当周初请失业金人数", "美联储官员发表讲话", "现货黄金短线走高 5 美元",
  "欧洲央行公布货币政策会议纪要", "OPEC+ 重申减产节奏", "纳斯达克中国金龙指数收涨"];

/* 快讯条数上限：翻页只增不删会让长会话内存无界增长；新的在前，超出丢弃最旧的 */
const MARKET_FLASH_MAX_ITEMS = 200;

function mktMockFlashItems(page, now) {
  const items = [];
  for (let i = 0; i < 20; i++) {
    const n = page * 20 + i;
    const imp = (mktMockSeed(n) % 3) === 0;
    const bodyText = MARKET_MOCK_FLASH_TOPICS[mktMockSeed(n + 11) % MARKET_MOCK_FLASH_TOPICS.length];
    items.push({
      time: new Date(now() - n * 9e5).toISOString(),
      content: imp ? "【" + bodyText + "】" + bodyText + "，市场反应温和。" : bodyText + "，稍后公布。",
      url: "",
    });
  }
  return items;
}

/* mock 模式下注册全部四个源（与真实源同样的代码表与优先级，路由语义不变） */
function mktCreateMockSources(mode, now) {
  const list = [];
  list.push(new Jin10Source({ now, client: mktJin10MockCreate(mode, now) }));

  const sina = {
    name: "sina", priority: 1, capabilities: ["quote", "kline"], klineTimeCursor: false,
    can: mktSourceCan,
    supportsCodes(code, method) { return !!mktOwn(MARKET_SINA_MAP, code) && (method !== "kline" || !!mktOwn(MARKET_SINA_MIN_SYMBOL, code)); },
    async quote(code) {
      if (!mktOwn(MARKET_SINA_MAP, code)) throw mktErr("unsupported", "新浪源不支持 " + code);
      return mktMockQuoteRow(code, "sina", now);
    },
    async kline(code, count) {
      if (!mktOwn(MARKET_SINA_MIN_SYMBOL, code)) throw mktErr("unsupported", "新浪分钟线不支持 " + code);
      const n = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
      return { code, name: mktNameOf(code), klines: mktMockKline(code, n, now) };
    },
  };

  const tencent = {
    name: "tencent", priority: 2, capabilities: ["quote", "kline"], klineTimeCursor: false,
    can: mktSourceCan,
    supportsCodes(code) { return !!mktOwn(MARKET_TENCENT_MAP, code); },
    async quote(code) {
      if (!mktOwn(MARKET_TENCENT_MAP, code)) throw mktErr("unsupported", "腾讯源不支持 " + code);
      return mktMockQuoteRow(code, "tencent", now);
    },
    async kline(code, count) {
      if (!mktOwn(MARKET_TENCENT_MAP, code)) throw mktErr("unsupported", "腾讯源不支持 " + code);
      const n = mktNum(count) != null && count > 0 ? Math.floor(count) : 100;
      return { code, name: mktNameOf(code), klines: mktMockKline(code, n, now) };
    },
  };

  const east = {
    name: "eastmoney", priority: 10, capabilities: ["flash"],
    can: mktSourceCan, supportsCodes: null,
    async flash(cursor) {
      const page = Number(cursor != null && cursor !== "" ? cursor : 0) || 0;
      const items = mktMockFlashItems(page, now).map(mktCompactFlash);
      return { items, next_cursor: page < 4 ? String(page + 1) : null, has_more: page < 4 };
    },
  };

  list.push(sina, tencent, east);
  /* "down"：全部数据源不可用（测全失败降级与命令行退出码 2）；能力表原样保留，路由语义不变 */
  if (mode === "down") {
    const down = () => Promise.reject(mktErr("network", "mock: 数据源不可用"));
    return list.map((src) => ({
      name: src.name, priority: src.priority, capabilities: src.capabilities,
      klineTimeCursor: src.klineTimeCursor === true,
      can: src.can.bind(src),
      quote: down, kline: down, calendar: down, flash: down, searchFlash: down,
      close: () => Promise.resolve(),
    }));
  }
  return list;
}

/* ---------- 客户端工厂 ---------- */

function createMarketClient(opts) {
  opts = opts || {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const mockRaw = opts.mock == null || opts.mock === false ? "" : (opts.mock === true ? "ok" : String(opts.mock));
  const mock = mockRaw === "ok" || mockRaw === "quota" || mockRaw === "badkey" || mockRaw === "down" ? mockRaw : (mockRaw ? "ok" : "");
  let apiKey = typeof opts.apiKey === "string" ? opts.apiKey.trim() : "";

  let quota = { until: 0, caps: [], message: "" };
  const quotes = new Map();     // code → { q, at, source, stale }
  const klines = new Map();     // code → { entry: {bars,name,source}, at, stale }
  let calendarCache = null;     // { events, at }
  const flashStore = { items: [], at: 0, cursor: null, hasMore: false, source: null };
  let lastError = "";
  const inflight = new Map();   // key → Promise（并发同键合并为一次网络调用）
  const pendingCtrls = new Set();
  let stopped = false;
  /* 数据代际：setApiKey / stop 各递增一次；旧代在途请求即使结算也不得写入新缓存 */
  let generation = 0;
  function isCurrent(gen) { return !stopped && gen === generation; }

  function onQuota(sourceName, cap, message) {
    const caps = quota.caps.slice();
    if (caps.indexOf(cap) < 0) caps.push(cap);
    quota = { until: mktNextBjMidnight(now()), caps, message: String(message == null ? "" : message) };
    log("quota:", sourceName, cap, "until", new Date(quota.until).toISOString());
  }

  function buildManager() {
    const gen = generation;
    return createSourceManager({
      apiKey,
      mock: mock || undefined,
      now,
      transport: opts.transport,
      lookupImpl: opts.lookupImpl,
      /* 管理器属于某一代：它迟到的额度通知只对本代有效，不挂回换 Key 之后的新状态 */
      onQuota: (sourceName, cap, message) => { if (isCurrent(gen)) onQuota(sourceName, cap, message); },
    });
  }
  let manager = buildManager();

  function newCall() {
    if (stopped) throw mktErr("cancelled", "客户端已停止");
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) pendingCtrls.add(ctrl);
    return { signal: ctrl ? ctrl.signal : undefined, ctrl };
  }
  function endCall(call) {
    if (call && call.ctrl) pendingCtrls.delete(call.ctrl);
  }

  function mergeInflight(key, fn) {
    if (inflight.has(key)) return inflight.get(key);
    const p = (async () => {
      try { return await fn(); } finally {
        /* 只清自己：setApiKey/stop 清空映射后新请求的合并键不被旧代结算误删 */
        if (inflight.get(key) === p) inflight.delete(key);
      }
    })();
    inflight.set(key, p);
    return p;
  }

  /* 缓存条数上限：超出时淘汰最久未刷新的条目（at 最小） */
  function evictOldest(map, max) {
    if (map.size <= max) return;
    const entries = [...map.entries()].sort((a, b) => a[1].at - b[1].at);
    for (let i = 0; map.size > max; i++) map.delete(entries[i][0]);
  }

  /* 报价：→ { ok, failed, error }；失败的品种保留最近成功值并标 stale（§5）。
   * 写回一律过代际守卫：setApiKey/stop 之后旧代在途的结算不得污染新缓存。 */
  async function refreshQuotes(codesArg) {
    const gen = generation;
    const list = mktParseCodes(codesArg == null || codesArg === "" ? MARKET_DEFAULT_WATCHLIST : codesArg);
    const call = newCall();
    const results = [];
    await Promise.all(list.map(async (code, idx) => {
      try {
        const hit = quotes.get(code);
        if (hit && now() - hit.at < MARKET_TTL.quoteMs) {
          results[idx] = { code, ok: true };
          return;
        }
        await mergeInflight("q:" + code, async () => {
          const r = await manager.quote(code, call);
          if (!isCurrent(gen)) throw mktErr("cancelled", "客户端状态已变更");   // 旧代在途：丢弃且不报成功
          const q = Object.assign({}, r.result, { source: r.source });
          quotes.set(code, { q, at: now(), source: r.source, stale: false });
          evictOldest(quotes, MARKET_CACHE_MAX.quotes);
        });
        results[idx] = { code, ok: true };
      } catch (e) {
        const hit = quotes.get(code);
        if (isCurrent(gen) && hit) hit.stale = true;
        results[idx] = { code, ok: false, error: e && e.message ? e.message : String(e) };
      }
    }));
    endCall(call);
    const ok = [];
    const failed = [];
    let firstErr = "";
    for (const r of results) {
      if (!r) continue;
      if (r.ok) ok.push(r.code);
      else {
        failed.push({ code: r.code, error: r.error });
        if (!firstErr) firstErr = r.error;
      }
    }
    if (isCurrent(gen)) lastError = firstErr;
    return { ok, failed, error: firstErr || null };
  }

  /* 分钟线：→ { code, name, minutes, bars, at, source, stale, error }；minutes ∈ [60,120,240]（§7）。
   * 首次请求直接向管理器要 minutes 根（金十 count 1-100 在源内钳位，客户端按 100 根/页翻页补齐；
   * 免费源无游标一次给全天，不被 100 截断）。缓存命中只看 TTL——盘中数据不足（bars < minutes）
   * 属正常，不得绕过 TTL 反复打行情源。并发合并键带 minutes，避免不同窗口并发时大窗口拿到小窗口结果。 */
  async function kline(codeArg, minutesArg) {
    const gen = generation;
    const code = mktNormCode(codeArg);
    if (!code) throw mktErr("unsupported", "空品种代码");
    /* 入参非法仍抛：无金十凭据时代码必须落在已知代码表内，否则 unsupported（不发请求） */
    if (!manager.hasSource("jin10") && !mktOwn(MARKET_SINA_MAP, code) && !mktOwn(MARKET_TENCENT_MAP, code)) {
      throw mktErr("unsupported", "未知品种代码 " + code);
    }
    const minutes = mktClampMinutes(minutesArg);
    const hit = klines.get(code);
    if (hit && now() - hit.at < MARKET_TTL.klineMs) {
      return { code, name: hit.entry.name, minutes, bars: hit.entry.bars.slice(-minutes), at: hit.at, source: hit.entry.source, stale: false, error: null };
    }
    const call = newCall();
    try {
      const entry = await mergeInflight("k:" + code + ":" + minutes, async () => {
        let first = await manager.kline(code, minutes, null, call);
        let bars = (first.result && first.result.klines) || [];
        /* 支持游标的源：继续按 100 根/页往前翻，直到够数或没有更早数据 */
        if (first.timeCursor && bars.length < minutes) {
          const maxPages = Math.ceil(minutes / 100);
          for (let p = 1; p < maxPages; p++) {
            let oldest = Infinity;
            for (const b of bars) if (b.time != null && b.time < oldest) oldest = b.time;
            if (!Number.isFinite(oldest)) break;
            let page;
            try { page = await manager.kline(code, 100, oldest - 60, call); } catch (e) { break; }
            const list = (page.result && page.result.klines) || [];
            if (!list.length) break;
            const before = bars.length;
            const merged = bars.concat(list);
            const seenT = {};
            bars = [];
            for (const b of merged) { if (seenT[b.time]) continue; seenT[b.time] = true; bars.push(b); }
            if (bars.length === before) break;   // 没有更早数据了
          }
        }
        bars.sort((a, b) => a.time - b.time);
        return {
          bars: bars.map(mktNormalizeBar),
          name: (first.result && first.result.name) || mktNameOf(code),
          source: first.source,
        };
      });
      const at = now();
      if (isCurrent(gen)) { klines.set(code, { entry, at, stale: false }); evictOldest(klines, MARKET_CACHE_MAX.klines); }   // 旧代在途不写回
      return { code, name: entry.name, minutes, bars: entry.bars.slice(-minutes), at, source: entry.source, stale: false, error: null };
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      const old = isCurrent(gen) ? klines.get(code) : null;   // 旧代失败不复用新代缓存
      if (old) {
        return { code, name: old.entry.name, minutes, bars: old.entry.bars.slice(-minutes), at: old.at, source: old.entry.source, stale: true, error: msg };
      }
      /* 失败且无缓存：安全降级不抛（统一口径） */
      return { code, name: mktNameOf(code), minutes, bars: [], at: 0, source: null, stale: false, error: msg };
    } finally {
      endCall(call);
    }
  }

  /* 日历：→ { events, at, today, stale, degraded, reason, error }；仅金十提供（§2）。
   * 无凭据时不发请求直接降级（§4.5）。 */
  async function calendar() {
    const gen = generation;
    if (!manager.hasSource("jin10")) {
      return { events: [], at: 0, today: mktBjDay(now()), stale: false, degraded: true, reason: "no_credentials", error: null };
    }
    if (calendarCache && now() - calendarCache.at < MARKET_TTL.calendarMs) {
      return { events: calendarCache.events, at: calendarCache.at, today: mktBjDay(now()), stale: false, degraded: false, reason: null, error: null };
    }
    const call = newCall();
    try {
      const events = await mergeInflight("cal", async () => {
        const r = await manager.calendar(call);
        return r.result || [];
      });
      const at = now();
      if (isCurrent(gen)) calendarCache = { events, at };   // 旧代在途不写回
      return { events, at, today: mktBjDay(now()), stale: false, degraded: false, reason: null, error: null };
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      const cached = isCurrent(gen) ? calendarCache : null;
      if (cached) {
        return { events: cached.events, at: cached.at, today: mktBjDay(now()), stale: true, degraded: false, reason: null, error: msg };
      }
      /* 失败且无缓存：安全降级不抛（统一口径）。
       * 熔断存续期收到的是 no_source（链为空）：日历熔断仍在生效时按额度归类。 */
      const quotaLike = (e && e.code === "quota") ||
        (e && e.code === "no_source" && quota.until > now() && quota.caps.indexOf("calendar") >= 0);
      return { events: [], at: 0, today: mktBjDay(now()), stale: false, degraded: true, reason: quotaLike ? "quota" : "error", error: msg };
    } finally {
      endCall(call);
    }
  }

  function flashSnapshot(errMsg) {
    return {
      items: flashStore.items.slice(), at: flashStore.at, hasMore: flashStore.hasMore,
      nextCursor: flashStore.cursor, source: flashStore.source,
      stale: !!errMsg, degraded: false, reason: null,
      error: errMsg || null,
    };
  }
  async function fetchFlashPage(cursor, call, gen) {
    const r = await manager.flash(cursor, call);
    if (!isCurrent(gen)) return;   // 旧代在途：迟到翻页不写回
    const d = r.result || {};
    const seen = {};
    for (const f of flashStore.items) seen[f.time + "|" + f.content] = true;
    for (const f of d.items || []) {
      const key = f.time + "|" + f.content;
      if (seen[key]) continue;
      seen[key] = true;
      flashStore.items.push(f);
    }
    flashStore.items.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));   // 新的在前
    if (flashStore.items.length > MARKET_FLASH_MAX_ITEMS) {
      flashStore.items.length = MARKET_FLASH_MAX_ITEMS;   // 截掉最旧的
    }
    flashStore.cursor = d.next_cursor != null ? d.next_cursor : null;
    flashStore.hasMore = !!d.has_more;
    flashStore.source = r.source;
    flashStore.at = now();
  }

  /* 快讯：→ { items, at, hasMore, nextCursor, source, stale, error }；keyword 走金十搜索（不缓存） */
  async function flash(optsArg) {
    const gen = generation;
    const o = optsArg || {};
    const kw = typeof o.keyword === "string" ? o.keyword.trim() : "";
    if (kw) {
      if (!manager.hasSource("jin10")) {
        return { items: [], at: now(), hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: "no_credentials", error: null };
      }
      const call = newCall();
      try {
        const r = await manager.searchFlash(kw, call);
        return { items: (r.result && r.result.items) || [], at: now(), hasMore: false, nextCursor: null, source: r.source, stale: false, degraded: false, reason: null, error: null };
      } catch (e) {
        if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
        return { items: [], at: 0, hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: e && e.code === "quota" ? "quota" : "error", error: e && e.message ? e.message : String(e) };
      } finally {
        endCall(call);
      }
    }
    const call = newCall();
    try {
      if (o.more && flashStore.cursor) {
        await fetchFlashPage(flashStore.cursor, call, gen);
      } else if (!(flashStore.at && now() - flashStore.at < MARKET_TTL.flashMs)) {
        await fetchFlashPage(null, call, gen);
      }
      if (!isCurrent(gen)) throw mktErr("cancelled", "客户端状态已变更");   // 旧代在途：不把新代快讯当自己的成功返回
      return flashSnapshot(null);
    } catch (e) {
      if (e && e.code === "cancelled") throw e;   // 已 stop 的客户端仍抛
      const msg = e && e.message ? e.message : String(e);
      if (isCurrent(gen) && flashStore.items.length) return flashSnapshot(msg);
      /* 失败且无缓存：安全降级不抛（统一口径） */
      return { items: [], at: 0, hasMore: false, nextCursor: null, source: null, stale: false, degraded: true, reason: e && e.code === "quota" ? "quota" : "error", error: msg };
    } finally {
      endCall(call);
    }
  }

  /* 快照：纯读，不发请求（§7） */
  function snapshot(optsArg) {
    const o = optsArg || {};
    const asked = o.codes != null && o.codes !== "" ? mktParseCodes(o.codes) : null;
    const list = asked && asked.length ? asked
      : (quotes.size ? [...quotes.keys()] : MARKET_DEFAULT_WATCHLIST.slice());
    const outQuotes = [];
    let anyStale = false;
    let at = 0;
    for (const code of list) {
      const hit = quotes.get(code);
      if (hit) {
        outQuotes.push(Object.assign({}, hit.q, { stale: !!hit.stale, at: hit.at }));
        if (hit.stale) anyStale = true;
        if (hit.at > at) at = hit.at;
      } else {
        outQuotes.push({ code, name: mktNameOf(code), pending: true });
      }
    }
    const quotaActive = quota.until > now();
    return {
      at,
      quotes: outQuotes,
      stale: anyStale,
      error: lastError || null,
      quota: quotaActive ? { until: quota.until, caps: quota.caps.slice(), message: quota.message } : null,
      sources: manager.sourcesInfo(),
    };
  }

  function hasFreeKline(code) {
    return manager.hasFreeKline(mktNormCode(code));
  }

  /* 换 Key：重建金十源并清空熔断（§7）；缓存一并清空（数据归属随凭据变化）。
   * 先终结旧代：代际递增使旧代在途写回失效、中止在途请求、关闭旧 manager，再重建。 */
  function setApiKey(key) {
    generation++;
    for (const ctrl of [...pendingCtrls]) {
      try { ctrl.abort(); } catch (e) { /* 已毁 */ }
    }
    pendingCtrls.clear();
    inflight.clear();
    const oldManager = manager;
    apiKey = typeof key === "string" ? key.trim() : "";
    manager = buildManager();
    quota = { until: 0, caps: [], message: "" };
    quotes.clear();
    klines.clear();
    calendarCache = null;
    flashStore.items = [];
    flashStore.at = 0;
    flashStore.cursor = null;
    flashStore.hasMore = false;
    flashStore.source = null;
    lastError = "";
    try {
      const closing = oldManager.closeAll();
      if (closing && typeof closing.catch === "function") closing.catch(function () { /* 关闭自吞 */ });
    } catch (e) { /* 关闭自吞 */ }
    return { hasJin10: manager.hasSource("jin10") };
  }

  /* 中止在途请求，幂等（§7/M24）；等待在途 promise 全部结算，不留挂起句柄。
   * 代际一并递增：结算中的旧代写回（含失败标 stale）全部失效。 */
  async function stop() {
    if (stopped) return;
    stopped = true;
    generation++;
    for (const ctrl of [...pendingCtrls]) {
      try { ctrl.abort(); } catch (e) { /* 已毁 */ }
    }
    pendingCtrls.clear();
    const waiters = [...inflight.values()];
    inflight.clear();
    if (waiters.length) await Promise.allSettled(waiters);
    try { await manager.closeAll(); } catch (e) { /* 关闭自吞 */ }
  }

  return {
    refreshQuotes,
    kline,
    calendar,
    flash,
    snapshot,
    hasFreeKline,
    setApiKey,
    stop,
    get sourcesInfo() { return manager.sourcesInfo(); },
  };
}

/* ---------- 模块导出（加载期零副作用） ---------- */

module.exports = {
  createMarketClient,
  _internals: {
    SourceError, mktErr,
    MARKET_TTL, MARKET_LIMITS, MARKET_HOSTS, MARKET_RANGES, MARKET_DAILY_BUDGET,
    MARKET_DEFAULT_WATCHLIST, MARKET_CODES, MARKET_SHORT, MARKET_SINA_MAP, MARKET_TENCENT_MAP,
    MARKET_JIN10_URL,
    mktNum, mktDecimalsOf, mktDecimalsForPrice, mktRound, mktNormalizeQuote, mktNormalizeBar,
    mktNextBjMidnight, mktBjStamp, mktBjDay, mktIsQuotaText, mktDecodeGbk, mktParseJson,
    mktNameOf, mktNormCode, mktParseCodes, mktClampMinutes,
    mktIsPublicIp, mktIsFakeIpV4, mktAssertAllowedUrl, mktMakeGuardedLookup, mktFetchBounded, mktHttpsTransport,
    mktParseHf, mktParseFx, mktParseRt, mktParseQt, mktParseMinRow,
    mktCompactQuote, mktCompactEvent, mktCompactFlash, mktSseExtract, mktRpcFromBytes,
    mktJin10Create, mktJin10MockCreate, Jin10Source,
    createSourceManager, mktCreateMockSources, mktMockPrice,
  },
};

/* ---------- 命令行入口（仅技术验证；require 时不执行） ---------- */

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const has = (f) => argv.indexOf(f) >= 0;
    if (!has("--smoke")) {
      process.stderr.write("用法: node market-client.cjs --smoke [--mock] [--json]\n");
      process.exit(2);
      return;
    }
    /* 环境变量只有命令行入口读取（§6.6） */
    const envMock = process.env.JIN10_MOCK === "quota" || process.env.JIN10_MOCK === "badkey" || process.env.JIN10_MOCK === "down"
      ? process.env.JIN10_MOCK
      : (process.env.JIN10_MOCK ? "ok" : "");
    const mock = has("--mock") ? "ok" : envMock;
    const apiKey = mock ? "" : String(process.env.JIN10_API_KEY || "").trim();
    const client = createMarketClient({ apiKey, mock: mock || undefined, log() {} });
    const codes = MARKET_DEFAULT_WATCHLIST.slice();
    const res = await client.refreshQuotes(codes);
    const snap = client.snapshot({ codes });
    if (has("--json")) {
      process.stdout.write(JSON.stringify({
        mock: !!mock,
        ok: res.ok,
        failed: res.failed,
        error: res.error,
        quotes: snap.quotes.map((q) => ({
          code: q.code, name: q.name, price: q.price == null ? null : q.price,
          changePercent: q.changePercent == null ? null : q.changePercent,
          source: q.source == null ? null : q.source, pending: !!q.pending, stale: !!q.stale,
        })),
      }, null, 2) + "\n");
    } else {
      if (mock) process.stdout.write("(mock 模式：离线确定数据，非真实行情)\n");
      for (const q of snap.quotes) {
        const priceText = q.price == null ? "--" : q.price.toFixed(Math.min(q.decimals == null ? 2 : q.decimals, 4));
        const pctText = q.changePercent == null ? "--" : (q.changePercent > 0 ? "+" : "") + q.changePercent.toFixed(2) + "%";
        const srcText = q.pending ? "pending" : String(q.source == null ? "unknown" : q.source);
        process.stdout.write(q.code + " " + q.name + " " + priceText + " " + pctText + " " + srcText + "\n");
      }
    }
    const exitCode = res.ok.length > 0 ? 0 : 2;
    await client.stop();
    process.exit(exitCode);
  })().catch((e) => {
    process.stderr.write("smoke 失败: " + (e && e.message ? e.message : e) + "\n");
    process.exit(2);
  });
}
