/* core/04-instruments.cjs —— 资产目录（契约分册 §2，A 阶段登记表 37 项）。
 * 2026-12-05 扩充（联网实测后登记，原始样本见运行现场 probe-20261205.log / probe2-20261205.log）：新增恒生科技、
 * 国企指数、科创50、中证500、美铜连续；钯金补两家代码；黄金 / 白银 / 铂金 / 三只能源与 8 个货币对补腾讯为第二来源
 * （腾讯 hf_ 与 wh 两族）；A 股 6 只指数补新浪为第二来源（新浪 sh/sz 族）。美元指数、VIX、int_ 全球指数、
 * DAX / CAC / KOSPI / ASX / Bovespa 的候选代码要么取不到、要么字段含义无法核实，未登记。
 * ID 规则 assetType:market:symbol（期货连续合约追加 :continuous 段）。
 * providerSymbols 只列已核过字段序的符号；未核实的映射不得进表，也不得路由（fail-closed）。
 * 等价性：只有同一 instrumentId 的结果可互相回退；跨 ID 一律不可（即使 symbol 相同）——
 * index:SSE:000001 ≠ equity:SZSE:000001（后者不在 A 阶段目录），USD ≠ USDT，
 * future_continuous 与 spot 永不等价。金十列来自参考实现代码表，未经真实 tools/list
 * 校准，准入前一律按未确认处理。 */
"use strict";

/* 默认自选 6 个标 defaultWatch:true；WTI 为可添加候选标 candidate:true。 */
const MKT_INSTRUMENTS = [
  { id: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XAU", tencent: "hf_XAU", jin10: "XAUUSD" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XAGUSD", symbol: "XAGUSD", name: { zh: "现货白银", en: "Spot Silver" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XAG", tencent: "hf_XAG", jin10: "XAGUSD" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XPTUSD", symbol: "XPTUSD", name: { zh: "现货铂金", en: "Spot Platinum" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XPT", tencent: "hf_XPT", jin10: "XPTUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "commodity:spot:XPDUSD", symbol: "XPDUSD", name: { zh: "现货钯金", en: "Spot Palladium" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", providerSymbols: { sina: "hf_XPD", tencent: "hf_XPD", jin10: "XPDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "commodity:spot:COPPER", symbol: "COPPER", name: { zh: "现货铜", en: "Spot Copper" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: null, kind: "spot", providerSymbols: { sina: null, tencent: null, jin10: "COPPER" }, defaultWatch: false, candidate: false, unitUnverified: true },
  { id: "futures:NYMEX:CL:continuous", symbol: "CL", name: { zh: "WTI原油连续", en: "WTI Crude" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", providerSymbols: { sina: "hf_CL", tencent: "hf_CL", jin10: "USOIL" }, defaultWatch: false, candidate: true, unitUnverified: false },
  { id: "futures:ICE:BRN:continuous", symbol: "BRN", name: { zh: "布伦特原油连续", en: "Brent" }, exchange: "ICE", timezone: "Europe/London", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", providerSymbols: { sina: "hf_OIL", tencent: "hf_OIL", jin10: "UKOIL" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "futures:NYMEX:NG:continuous", symbol: "NG", name: { zh: "天然气连续", en: "Nat Gas" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/MMBtu", kind: "future_continuous", providerSymbols: { sina: "hf_NG", tencent: "hf_NG", jin10: "NGAS" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "futures:COMEX:HG:continuous", symbol: "HG", name: { zh: "美铜连续", en: "COMEX Copper" }, exchange: "COMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USc/lb", kind: "future_continuous", providerSymbols: { sina: "hf_HG", tencent: "hf_HG", jin10: null }, defaultWatch: false, candidate: true, unitUnverified: true },
  { id: "fx:EUR:USD", symbol: "EURUSD", name: { zh: "欧元/美元", en: "EUR/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_seurusd", tencent: "whEURUSD", jin10: "EURUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:JPY", symbol: "USDJPY", name: { zh: "美元/日元", en: "USD/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdjpy", tencent: "whUSDJPY", jin10: "USDJPY" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "fx:GBP:USD", symbol: "GBPUSD", name: { zh: "英镑/美元", en: "GBP/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_sgbpusd", tencent: "whGBPUSD", jin10: "GBPUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:CNH", symbol: "USDCNH", name: { zh: "美元/离岸人民币", en: "USD/CNH" }, exchange: "OTC", timezone: "UTC", currency: "CNH", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdcnh", tencent: null, jin10: "USDCNH" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "fx:USD:CHF", symbol: "USDCHF", name: { zh: "美元/瑞郎", en: "USD/CHF" }, exchange: "OTC", timezone: "UTC", currency: "CHF", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdchf", tencent: "whUSDCHF", jin10: "USDCHF" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:AUD:USD", symbol: "AUDUSD", name: { zh: "澳元/美元", en: "AUD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_saudusd", tencent: "whAUDUSD", jin10: "AUDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:CAD", symbol: "USDCAD", name: { zh: "美元/加元", en: "USD/CAD" }, exchange: "OTC", timezone: "UTC", currency: "CAD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdcad", tencent: "whUSDCAD", jin10: "USDCAD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:NZD:USD", symbol: "NZDUSD", name: { zh: "纽元/美元", en: "NZD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_snzdusd", tencent: "whNZDUSD", jin10: "NZDUSD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "fx:USD:HKD", symbol: "USDHKD", name: { zh: "美元/港元", en: "USD/HKD" }, exchange: "OTC", timezone: "UTC", currency: "HKD", quoteUnit: "rate", kind: "fx_pair", providerSymbols: { sina: "fx_susdhkd", tencent: "whUSDHKD", jin10: "USDHKD" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SSE:000001", symbol: "000001.SH", name: { zh: "上证指数", en: "SSE Composite" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000001", tencent: "sh000001", jin10: "000001" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "index:CSI:000300", symbol: "000300.SH", name: { zh: "沪深300", en: "CSI 300" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000300", tencent: "sh000300", jin10: "000300" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:CSI:000905", symbol: "000905.SH", name: { zh: "中证500", en: "CSI 500" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000905", tencent: "sh000905", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SSE:000688", symbol: "000688.SH", name: { zh: "科创50", en: "STAR 50" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sh000688", tencent: "sh000688", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SZSE:399001", symbol: "399001.SZ", name: { zh: "深证成指", en: "SZSE Comp" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sz399001", tencent: "sz399001", jin10: "399001" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:SZSE:399006", symbol: "399006.SZ", name: { zh: "创业板指", en: "ChiNext" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", providerSymbols: { sina: "sz399006", tencent: "sz399006", jin10: "399006" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSI", symbol: "HSI", name: { zh: "恒生指数", en: "Hang Seng" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSI", tencent: "hkHSI", jin10: "HSI" }, defaultWatch: true, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSTECH", symbol: "HSTECH", name: { zh: "恒生科技", en: "Hang Seng Tech" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSTECH", tencent: "hkHSTECH", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:HKEX:HSCEI", symbol: "HSCEI", name: { zh: "国企指数", en: "Hang Seng CEI" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", providerSymbols: { sina: "rt_hkHSCEI", tencent: "hkHSCEI", jin10: null }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:JP:N225", symbol: "N225", name: { zh: "日经225", en: "Nikkei 225" }, exchange: "TSE", timezone: "Asia/Tokyo", currency: "JPY", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "N225" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:DJI", symbol: "DJI", name: { zh: "道琼斯", en: "Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usDJI", jin10: "DJI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:SPX", symbol: "SPX", name: { zh: "标普500", en: "S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usINX", jin10: "SPX" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:US:NDX", symbol: "NDX", name: { zh: "纳斯达克100", en: "Nasdaq 100" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: "usNDX", jin10: "NDX" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:UK:FTSE", symbol: "FTSE", name: { zh: "富时100", en: "FTSE 100" }, exchange: "LSE", timezone: "Europe/London", currency: "GBp", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "FTSE" }, defaultWatch: false, candidate: false, unitUnverified: true },
  { id: "index:DE:GDAXI", symbol: "GDAXI", name: { zh: "德国DAX", en: "DAX" }, exchange: "XETR", timezone: "Europe/Berlin", currency: "EUR", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "GDAXI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:FR:FCHI", symbol: "FCHI", name: { zh: "法国CAC40", en: "CAC40" }, exchange: "EURONEXT", timezone: "Europe/Paris", currency: "EUR", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "FCHI" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:KR:KS11", symbol: "KS11", name: { zh: "韩国KOSPI", en: "KOSPI" }, exchange: "KRX", timezone: "Asia/Seoul", currency: "KRW", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "KS11" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:AU:AXJO", symbol: "AXJO", name: { zh: "澳洲ASX200", en: "ASX 200" }, exchange: "ASX", timezone: "Australia/Sydney", currency: "AUD", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "AXJO" }, defaultWatch: false, candidate: false, unitUnverified: false },
  { id: "index:BR:BVSP", symbol: "BVSP", name: { zh: "巴西Bovespa", en: "Bovespa" }, exchange: "B3", timezone: "America/Sao_Paulo", currency: "BRL", quoteUnit: "点", kind: "index", providerSymbols: { sina: null, tencent: null, jin10: "BVSP" }, defaultWatch: false, candidate: false, unitUnverified: false },
];

/* 索引：无原型宿主查表，继承属性名穿透不了（MC-CORE-02）。 */
const MKT_INSTRUMENT_BY_ID = Object.create(null);
for (const ins of MKT_INSTRUMENTS) MKT_INSTRUMENT_BY_ID[ins.id] = ins;

const MKT_INSTRUMENT_BY_PROVIDER = Object.create(null);
for (const pid of ["sina", "tencent", "jin10"]) {
  const m = Object.create(null);
  for (const ins of MKT_INSTRUMENTS) {
    const sym = ins.providerSymbols[pid];
    if (sym) m[sym] = ins.id;
  }
  MKT_INSTRUMENT_BY_PROVIDER[pid] = m;
}

/* 查目录：未登记 → undefined（fail-closed，调用方回 unsupported 零请求）。 */
function mktInstrumentOf(id) {
  if (typeof id !== "string" || id === "") return undefined;
  return mktIsOwn(MKT_INSTRUMENT_BY_ID, id);
}

/* provider 符号 → instrumentId（quote.batch 逐项归一用）；未登记符号 → undefined。 */
function mktInstrumentIdByProviderSymbol(providerId, symbol) {
  const table = MKT_INSTRUMENT_BY_PROVIDER[providerId];
  if (!table || typeof symbol !== "string" || symbol === "") return undefined;
  return mktIsOwn(table, symbol);
}

/* 熔断键的 market 维（引擎分册 §2.4 四元键）：取资产目录的 exchange（OTC / NYMEX / SSE …，与 MC-SVC-11 的键形
 * 一致）。目录没有单独的 market 字段，此前恒为 "global"，单市场失败会连带冻结同一数据源的其它市场。 */
function mktInstrumentMarket(ins) {
  if (!ins || typeof ins.exchange !== "string" || !ins.exchange) return "global";
  return ins.exchange;
}

/* 等价性判定唯一入口：只有同一 instrumentId 等价（契约分册 §2 规则 1–3）。 */
function mktSameInstrument(a, b) {
  return typeof a === "string" && a === b;
}

/* 默认自选（ID 形态）＝目录里标 defaultWatch 的行（M09 对齐，2026-12-06）：直接从同一份表派生，永不漂移；
 * 增删默认品种只改上面的 defaultWatch 标志。芯片默认品种。 */
const MKT_DEFAULT_WATCHLIST = MKT_INSTRUMENTS.filter((ins) => ins.defaultWatch === true).map((ins) => ins.id);
const MKT_DEFAULT_CHIP_INSTRUMENT = "commodity:spot:XAUUSD";

/* instrument.search 的本地检索：keyword 命中 symbol / 中文名 / 英文名 / id（大小写不敏感）。
   keyword 省略或为空 = 不过滤，列出目录（仍受 market 与 limit 约束）——自选页「添加资产」的目录这样取全表（MCP market_list_instruments 已随服务移除）。 */
function mktSearchInstruments(keyword, market, limit) {
  const kw = String(keyword == null ? "" : keyword).trim().toLowerCase();
  const cap = limit == null ? 20 : limit;
  const out = [];
  for (const ins of MKT_INSTRUMENTS) {
    if (market && String(market).toLowerCase() !== String(ins.exchange).toLowerCase() &&
      String(market).toLowerCase() !== String(ins.kind).toLowerCase()) continue;
    const hay = (ins.symbol + " " + ins.name.zh + " " + ins.name.en + " " + ins.id).toLowerCase();
    if (!kw || hay.indexOf(kw) >= 0) {
      out.push({
        instrumentId: ins.id, symbol: ins.symbol, name: ins.name, exchange: ins.exchange,
        currency: ins.currency, quoteUnit: ins.quoteUnit, kind: ins.kind,
      });
      if (out.length >= cap) break;
    }
  }
  return out;
}
