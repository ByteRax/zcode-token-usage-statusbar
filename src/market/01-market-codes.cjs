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
