/* core/04-instruments.cjs —— 精选资产目录（V4：126 项；契约分册 §2）。
 * ID 规则 assetType:market:symbol（期货连续合约追加 :continuous 段）。assetType ∈ commodity / futures /
 * fx / crypto / index / equity / etf / macro。USD ≠ USDT、spot ≠ continuous、equity:SZSE:000001 ≠ index:SSE:000001。
 * providerSymbols 只列已核过字段序/代码形态的符号；未核实的映射不得进表，也不得路由（fail-closed）。
 * 等价性：只有同一 instrumentId 的结果可互相回退；跨 ID 一律不可（即使 symbol 相同）。
 *
 * V3 遗留（新浪 / 腾讯 / 东财，维护者决定准入，不扩大抓取面）：沿用 2026-12-05 联网实测登记的全部符号
 * （PR #682；新浪 hf_/fx_/sh/sz/rt_hk 族、腾讯 hf_/wh_/us/sh/sz/hk 族），一个都没新增。
 * V4 新增（2026-12-09 主代理联网逐项核对，样本见运行现场 raxbox-market-v4-run/s2/wire-samples/）：
 *  - coingecko：/coins/markets 返回里逐个核过的 coin id（27 个，含 avalanche-2 / ripple / polygon-ecosystem-token）。
 *  - coinbase：/products 列表里逐个核过的 -USD 现货产品（TRX-USD、USDC-USD 不存在故未登记）。
 *  - frankfurter：/v1/latest?base=EUR 返回的 31 币种表内按 "BASE/QUOTE" 组合（无 CNH，用 CNY 的只有 EUR/CNY）。
 *  - fred：fredgraph.csv 逐个序列取回 HTTP 200、表头 observation_date,<序列名> 核对的 10 个序列（引擎条件下
 *    的通过依据是带项目地址的缺省 UA，见准入登记）。
 *  - ustreasury：美国财政部「国债票面收益率曲线」年度 CSV 的 14 个期限列名逐字核对；其中 9 个期限新增为资产，
 *    2 Yr / 10 Yr / 30 Yr / 10Y−2Y 挂到已有的 DGS2 / DGS10 / DGS30 / T10Y2Y 上（同一观测量）。
 *  - tickflow：标的代码形态取自官方 OpenAPI 的规范示例（600000.SH / 000001.SZ / AAPL.US）；港股 N.HK 与
 *    A 股 ETF 按同一形态推导，线上待用合法 key 校准（凭据门控、默认关闭）。
 *  - finnhub：美股代码＝Ticker（官方 Swagger /quote 参数示例 AAPL）。
 *  - hithink（2026-12-12）：A 股 6 只个股、4 只 ETF 与 6 只 A 股指数的代码形态取自官方 REST 文档示例
 *    （600519.SH / 000001.SZ / 510300.SH / 000001.SH / 399001.SZ）；其余按同一形态 <代码>.<SH|SZ> 推导，
 *    线上待用合法 Key 校准（凭据门控、默认关闭）。
 * 全球指数（日经/富时/DAX/CAC/KOSPI/ASX/Bovespa）与现货铜：金十退役后暂无在册数据源——目录可检索、
 * 可加入自选，报价不可用（界面按「暂无数据源」展示，不编造行情）。 */
"use strict";

const MKT_INSTRUMENTS = [
  { id: "commodity:spot:XAUUSD", symbol: "XAUUSD", name: { zh: "现货黄金", en: "Spot Gold" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XAU", tencent: "hf_XAU", jin10: "XAUUSD" }, defaultWatch: true },
  { id: "commodity:spot:XAGUSD", symbol: "XAGUSD", name: { zh: "现货白银", en: "Spot Silver" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 3, providerSymbols: {  sina: "hf_XAG", tencent: "hf_XAG", jin10: "XAGUSD" }, defaultWatch: true },
  { id: "commodity:spot:XPTUSD", symbol: "XPTUSD", name: { zh: "现货铂金", en: "Spot Platinum" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XPT", tencent: "hf_XPT", jin10: "XPTUSD" } },
  { id: "commodity:spot:XPDUSD", symbol: "XPDUSD", name: { zh: "现货钯金", en: "Spot Palladium" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "USD/oz", kind: "spot", group: "commodity", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "hf_XPD", tencent: "hf_XPD", jin10: "XPDUSD" } },
  { id: "commodity:spot:COPPER", symbol: "COPPER", name: { zh: "现货铜", en: "Spot Copper" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: null, kind: "spot", group: "commodity", region: "GLOBAL", precision: 4, providerSymbols: { jin10: "COPPER" }, unitUnverified: true },
  { id: "futures:NYMEX:CL:continuous", symbol: "CL:continuous", name: { zh: "WTI原油连续", en: "WTI Crude" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", group: "futures", region: "US", precision: 2, providerSymbols: { sina: "hf_CL", tencent: "hf_CL" } },
  { id: "futures:ICE:BRN:continuous", symbol: "BRN:continuous", name: { zh: "布伦特原油连续", en: "Brent Crude" }, exchange: "ICE", timezone: "Europe/London", currency: "USD", quoteUnit: "USD/bbl", kind: "future_continuous", group: "futures", region: "GLOBAL", precision: 2, providerSymbols: { sina: "hf_OIL", tencent: "hf_OIL" } },
  { id: "futures:NYMEX:NG:continuous", symbol: "NG:continuous", name: { zh: "天然气连续", en: "Natural Gas" }, exchange: "NYMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USD/MMBtu", kind: "future_continuous", group: "futures", region: "US", precision: 3, providerSymbols: { sina: "hf_NG", tencent: "hf_NG" } },
  { id: "futures:COMEX:HG:continuous", symbol: "HG:continuous", name: { zh: "美铜连续", en: "COMEX Copper" }, exchange: "COMEX", timezone: "America/New_York", currency: "USD", quoteUnit: "USc/lb", kind: "future_continuous", group: "futures", region: "US", precision: 4, providerSymbols: { sina: "hf_HG", tencent: "hf_HG" }, unitUnverified: true },
  /* 外汇 ID 形态 fx:<基础币>:<计价币>（market=基础币、symbol 段=计价币，与 index:SSE:000001 同构；symbol 字段是货币对串）。
     沿用 V3 的 9 个 ID 不改名；V4 新增 8 对同一形态。 */
  { id: "fx:EUR:USD", symbol: "EURUSD", name: { zh: "欧元/美元", en: "EUR/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_seurusd", tencent: "whEURUSD", frankfurter: "EUR/USD", jin10: "EURUSD" } },
  { id: "fx:USD:JPY", symbol: "USDJPY", name: { zh: "美元/日元", en: "USD/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: {  sina: "fx_susdjpy", tencent: "whUSDJPY", frankfurter: "USD/JPY", jin10: "USDJPY" }, defaultWatch: true },
  { id: "fx:GBP:USD", symbol: "GBPUSD", name: { zh: "英镑/美元", en: "GBP/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_sgbpusd", tencent: "whGBPUSD", frankfurter: "GBP/USD", jin10: "GBPUSD" } },
  { id: "fx:USD:CNH", symbol: "USDCNH", name: { zh: "美元/离岸人民币", en: "USD/CNH" }, exchange: "OTC", timezone: "UTC", currency: "CNH", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { sina: "fx_susdcnh" } },
  { id: "fx:USD:CHF", symbol: "USDCHF", name: { zh: "美元/瑞郎", en: "USD/CHF" }, exchange: "OTC", timezone: "UTC", currency: "CHF", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdchf", tencent: "whUSDCHF", frankfurter: "USD/CHF", jin10: "USDCHF" } },
  { id: "fx:AUD:USD", symbol: "AUDUSD", name: { zh: "澳元/美元", en: "AUD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_saudusd", tencent: "whAUDUSD", frankfurter: "AUD/USD", jin10: "AUDUSD" } },
  { id: "fx:USD:CAD", symbol: "USDCAD", name: { zh: "美元/加元", en: "USD/CAD" }, exchange: "OTC", timezone: "UTC", currency: "CAD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdcad", tencent: "whUSDCAD", frankfurter: "USD/CAD", jin10: "USDCAD" } },
  { id: "fx:NZD:USD", symbol: "NZDUSD", name: { zh: "纽元/美元", en: "NZD/USD" }, exchange: "OTC", timezone: "UTC", currency: "USD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_snzdusd", tencent: "whNZDUSD", frankfurter: "NZD/USD", jin10: "NZDUSD" } },
  { id: "fx:USD:HKD", symbol: "USDHKD", name: { zh: "美元/港元", en: "USD/HKD" }, exchange: "OTC", timezone: "UTC", currency: "HKD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: {  sina: "fx_susdhkd", tencent: "whUSDHKD", frankfurter: "USD/HKD", jin10: "USDHKD" } },
  { id: "fx:EUR:JPY", symbol: "EURJPY", name: { zh: "欧元/日元", en: "EUR/JPY" }, exchange: "OTC", timezone: "UTC", currency: "JPY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "EUR/JPY" } },
  { id: "fx:EUR:GBP", symbol: "EURGBP", name: { zh: "欧元/英镑", en: "EUR/GBP" }, exchange: "OTC", timezone: "UTC", currency: "GBP", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "EUR/GBP" } },
  { id: "fx:EUR:CNY", symbol: "EURCNY", name: { zh: "欧元/人民币", en: "EUR/CNY" }, exchange: "OTC", timezone: "UTC", currency: "CNY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "EUR/CNY" } },
  { id: "fx:USD:SGD", symbol: "USDSGD", name: { zh: "美元/新加坡元", en: "USD/SGD" }, exchange: "OTC", timezone: "UTC", currency: "SGD", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/SGD" } },
  { id: "fx:USD:KRW", symbol: "USDKRW", name: { zh: "美元/韩元", en: "USD/KRW" }, exchange: "OTC", timezone: "UTC", currency: "KRW", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "USD/KRW" } },
  { id: "fx:USD:INR", symbol: "USDINR", name: { zh: "美元/印度卢比", en: "USD/INR" }, exchange: "OTC", timezone: "UTC", currency: "INR", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 2, providerSymbols: { frankfurter: "USD/INR" } },
  { id: "fx:USD:TRY", symbol: "USDTRY", name: { zh: "美元/土耳其里拉", en: "USD/TRY" }, exchange: "OTC", timezone: "UTC", currency: "TRY", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/TRY" } },
  { id: "fx:USD:MXN", symbol: "USDMXN", name: { zh: "美元/墨西哥比索", en: "USD/MXN" }, exchange: "OTC", timezone: "UTC", currency: "MXN", quoteUnit: "rate", kind: "fx_pair", group: "fx", region: "GLOBAL", precision: 4, providerSymbols: { frankfurter: "USD/MXN" } },
  { id: "crypto:spot:BTCUSD", symbol: "BTCUSD", name: { zh: "比特币", en: "Bitcoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "bitcoin", coinbase: "BTC-USD" }, defaultWatch: true },
  { id: "crypto:spot:ETHUSD", symbol: "ETHUSD", name: { zh: "以太坊", en: "Ethereum" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "ethereum", coinbase: "ETH-USD" } },
  { id: "crypto:spot:SOLUSD", symbol: "SOLUSD", name: { zh: "Solana", en: "Solana" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "solana", coinbase: "SOL-USD" } },
  { id: "crypto:spot:XRPUSD", symbol: "XRPUSD", name: { zh: "瑞波币", en: "XRP" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "ripple", coinbase: "XRP-USD" } },
  { id: "crypto:spot:DOGEUSD", symbol: "DOGEUSD", name: { zh: "狗狗币", en: "Dogecoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 5, providerSymbols: { coingecko: "dogecoin", coinbase: "DOGE-USD" } },
  { id: "crypto:spot:ADAUSD", symbol: "ADAUSD", name: { zh: "艾达币", en: "Cardano" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "cardano", coinbase: "ADA-USD" } },
  { id: "crypto:spot:AVAXUSD", symbol: "AVAXUSD", name: { zh: "雪崩", en: "Avalanche" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "avalanche-2", coinbase: "AVAX-USD" } },
  { id: "crypto:spot:LINKUSD", symbol: "LINKUSD", name: { zh: "Chainlink", en: "Chainlink" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "chainlink", coinbase: "LINK-USD" } },
  { id: "crypto:spot:DOTUSD", symbol: "DOTUSD", name: { zh: "波卡", en: "Polkadot" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "polkadot", coinbase: "DOT-USD" } },
  { id: "crypto:spot:LTCUSD", symbol: "LTCUSD", name: { zh: "莱特币", en: "Litecoin" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "litecoin", coinbase: "LTC-USD" } },
  { id: "crypto:spot:BCHUSD", symbol: "BCHUSD", name: { zh: "比特币现金", en: "Bitcoin Cash" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 2, providerSymbols: { coingecko: "bitcoin-cash", coinbase: "BCH-USD" } },
  { id: "crypto:spot:SUIUSD", symbol: "SUIUSD", name: { zh: "Sui", en: "Sui" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "sui", coinbase: "SUI-USD" } },
  { id: "crypto:spot:HYPEUSD", symbol: "HYPEUSD", name: { zh: "Hyperliquid", en: "Hyperliquid" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 3, providerSymbols: { coingecko: "hyperliquid", coinbase: "HYPE-USD" } },
  { id: "crypto:spot:POLUSD", symbol: "POLUSD", name: { zh: "Polygon", en: "Polygon" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 4, providerSymbols: { coingecko: "polygon-ecosystem-token", coinbase: "POL-USD" } },
  { id: "crypto:spot:SHIBUSD", symbol: "SHIBUSD", name: { zh: "柴犬币", en: "Shiba Inu" }, exchange: "CRYPTO", timezone: "UTC", currency: "USD", quoteUnit: "USD", kind: "crypto", group: "crypto", region: "GLOBAL", precision: 7, providerSymbols: { coingecko: "shiba-inu", coinbase: "SHIB-USD" } },
  { id: "index:SSE:000001", symbol: "000001", name: { zh: "上证指数", en: "SSE Composite" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sh000001", tencent: "sh000001", jin10: "000001", hithink: "000001.SH" }, defaultWatch: true },
  { id: "index:CSI:000300", symbol: "000300", name: { zh: "沪深300", en: "CSI 300" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sh000300", tencent: "sh000300", jin10: "000300", hithink: "000300.SH" } },
  { id: "index:CSI:000905", symbol: "000905", name: { zh: "中证500", en: "CSI 500" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: { sina: "sh000905", tencent: "sh000905", hithink: "000905.SH" } },
  { id: "index:SSE:000688", symbol: "000688", name: { zh: "科创50", en: "STAR 50" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: { sina: "sh000688", tencent: "sh000688", hithink: "000688.SH" } },
  { id: "index:SZSE:399001", symbol: "399001", name: { zh: "深证成指", en: "SZSE Component" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sz399001", tencent: "sz399001", jin10: "399001", hithink: "399001.SZ" } },
  { id: "index:SZSE:399006", symbol: "399006", name: { zh: "创业板指", en: "ChiNext" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "点", kind: "index", group: "index", region: "CN", precision: 2, providerSymbols: {  sina: "sz399006", tencent: "sz399006", jin10: "399006", hithink: "399006.SZ" } },
  { id: "index:HKEX:HSI", symbol: "HSI", name: { zh: "恒生指数", en: "Hang Seng" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: {  sina: "rt_hkHSI", tencent: "hkHSI", jin10: "HSI" }, defaultWatch: true },
  { id: "index:HKEX:HSTECH", symbol: "HSTECH", name: { zh: "恒生科技", en: "Hang Seng Tech" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: { sina: "rt_hkHSTECH", tencent: "hkHSTECH" } },
  { id: "index:HKEX:HSCEI", symbol: "HSCEI", name: { zh: "国企指数", en: "Hang Seng CEI" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "点", kind: "index", group: "index", region: "HK", precision: 2, providerSymbols: { sina: "rt_hkHSCEI", tencent: "hkHSCEI" } },
  { id: "index:US:DJI", symbol: "DJI", name: { zh: "道琼斯", en: "Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: {  tencent: "usDJI", jin10: "DJI" } },
  { id: "index:US:SPX", symbol: "SPX", name: { zh: "标普500", en: "S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: {  tencent: "usINX", jin10: "SPX" }, defaultWatch: true },
  { id: "index:US:NDX", symbol: "NDX", name: { zh: "纳斯达克100", en: "Nasdaq 100" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "点", kind: "index", group: "index", region: "US", precision: 2, providerSymbols: { tencent: "usNDX" } },
  { id: "index:JP:N225", symbol: "N225", name: { zh: "日经225", en: "Nikkei 225" }, exchange: "TSE", timezone: "Asia/Tokyo", currency: "JPY", quoteUnit: "点", kind: "index", group: "index", region: "JP", precision: 2, providerSymbols: { jin10: "N225" } },
  { id: "index:UK:FTSE", symbol: "FTSE", name: { zh: "富时100", en: "FTSE 100" }, exchange: "LSE", timezone: "Europe/London", currency: "GBp", quoteUnit: "点", kind: "index", group: "index", region: "UK", precision: 2, providerSymbols: { jin10: "FTSE" }, unitUnverified: true },
  { id: "index:DE:GDAXI", symbol: "GDAXI", name: { zh: "德国DAX", en: "DAX" }, exchange: "XETR", timezone: "Europe/Berlin", currency: "EUR", quoteUnit: "点", kind: "index", group: "index", region: "EU", precision: 2, providerSymbols: { jin10: "GDAXI" } },
  { id: "index:FR:FCHI", symbol: "FCHI", name: { zh: "法国CAC40", en: "CAC 40" }, exchange: "EURONEXT", timezone: "Europe/Paris", currency: "EUR", quoteUnit: "点", kind: "index", group: "index", region: "EU", precision: 2, providerSymbols: { jin10: "FCHI" } },
  { id: "index:KR:KS11", symbol: "KS11", name: { zh: "韩国KOSPI", en: "KOSPI" }, exchange: "KRX", timezone: "Asia/Seoul", currency: "KRW", quoteUnit: "点", kind: "index", group: "index", region: "KR", precision: 2, providerSymbols: { jin10: "KS11" } },
  { id: "index:AU:AXJO", symbol: "AXJO", name: { zh: "澳洲ASX200", en: "ASX 200" }, exchange: "ASX", timezone: "Australia/Sydney", currency: "AUD", quoteUnit: "点", kind: "index", group: "index", region: "AU", precision: 2, providerSymbols: { jin10: "AXJO" } },
  { id: "index:BR:BVSP", symbol: "BVSP", name: { zh: "巴西Bovespa", en: "Bovespa" }, exchange: "B3", timezone: "America/Sao_Paulo", currency: "BRL", quoteUnit: "点", kind: "index", group: "index", region: "BR", precision: 2, providerSymbols: { jin10: "BVSP" } },
  { id: "equity:US:AAPL", symbol: "AAPL", name: { zh: "苹果", en: "Apple" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "AAPL", tickflow: "AAPL.US" } },
  { id: "equity:US:MSFT", symbol: "MSFT", name: { zh: "微软", en: "Microsoft" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "MSFT", tickflow: "MSFT.US" } },
  { id: "equity:US:NVDA", symbol: "NVDA", name: { zh: "英伟达", en: "NVIDIA" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "NVDA", tickflow: "NVDA.US" } },
  { id: "equity:US:GOOGL", symbol: "GOOGL", name: { zh: "谷歌 A", en: "Alphabet (A)" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "GOOGL", tickflow: "GOOGL.US" } },
  { id: "equity:US:AMZN", symbol: "AMZN", name: { zh: "亚马逊", en: "Amazon" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "AMZN", tickflow: "AMZN.US" } },
  { id: "equity:US:META", symbol: "META", name: { zh: "Meta", en: "Meta Platforms" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "META", tickflow: "META.US" } },
  { id: "equity:US:TSLA", symbol: "TSLA", name: { zh: "特斯拉", en: "Tesla" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "TSLA", tickflow: "TSLA.US" } },
  { id: "equity:US:JPM", symbol: "JPM", name: { zh: "摩根大通", en: "JPMorgan Chase" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "JPM", tickflow: "JPM.US" } },
  { id: "equity:US:V", symbol: "V", name: { zh: "Visa", en: "Visa" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "V", tickflow: "V.US" } },
  { id: "equity:US:KO", symbol: "KO", name: { zh: "可口可乐", en: "Coca-Cola" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "KO", tickflow: "KO.US" } },
  { id: "equity:US:XOM", symbol: "XOM", name: { zh: "埃克森美孚", en: "Exxon Mobil" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "XOM", tickflow: "XOM.US" } },
  { id: "equity:US:WMT", symbol: "WMT", name: { zh: "沃尔玛", en: "Walmart" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "equity", group: "equity", region: "US", precision: 2, providerSymbols: { finnhub: "WMT", tickflow: "WMT.US" } },
  { id: "etf:US:SPY", symbol: "SPY", name: { zh: "标普500 ETF", en: "SPDR S&P 500" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "SPY", tickflow: "SPY.US" } },
  { id: "etf:US:QQQ", symbol: "QQQ", name: { zh: "纳指100 ETF", en: "Invesco QQQ" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "QQQ", tickflow: "QQQ.US" } },
  { id: "etf:US:DIA", symbol: "DIA", name: { zh: "道指 ETF", en: "SPDR Dow Jones" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "DIA", tickflow: "DIA.US" } },
  { id: "etf:US:IWM", symbol: "IWM", name: { zh: "罗素2000 ETF", en: "iShares Russell 2000" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "IWM", tickflow: "IWM.US" } },
  { id: "etf:US:VTI", symbol: "VTI", name: { zh: "全市场 ETF", en: "Vanguard Total Market" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "VTI", tickflow: "VTI.US" } },
  { id: "etf:US:GLD", symbol: "GLD", name: { zh: "黄金 ETF", en: "SPDR Gold Shares" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "GLD", tickflow: "GLD.US" } },
  { id: "etf:US:SLV", symbol: "SLV", name: { zh: "白银 ETF", en: "iShares Silver Trust" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "SLV", tickflow: "SLV.US" } },
  { id: "etf:US:TLT", symbol: "TLT", name: { zh: "20年美债 ETF", en: "iShares 20+ Year Treasury" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "etf", region: "US", precision: 2, providerSymbols: { finnhub: "TLT", tickflow: "TLT.US" } },
  { id: "etf:US:XLK", symbol: "XLK", name: { zh: "科技板块", en: "Technology Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLK", tickflow: "XLK.US" } },
  { id: "etf:US:XLF", symbol: "XLF", name: { zh: "金融板块", en: "Financial Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLF", tickflow: "XLF.US" } },
  { id: "etf:US:XLE", symbol: "XLE", name: { zh: "能源板块", en: "Energy Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLE", tickflow: "XLE.US" } },
  { id: "etf:US:XLV", symbol: "XLV", name: { zh: "医疗板块", en: "Health Care Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLV", tickflow: "XLV.US" } },
  { id: "etf:US:XLY", symbol: "XLY", name: { zh: "可选消费板块", en: "Consumer Discretionary Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLY", tickflow: "XLY.US" } },
  { id: "etf:US:XLI", symbol: "XLI", name: { zh: "工业板块", en: "Industrial Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLI", tickflow: "XLI.US" } },
  { id: "etf:US:XLP", symbol: "XLP", name: { zh: "必需消费板块", en: "Consumer Staples Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLP", tickflow: "XLP.US" } },
  { id: "etf:US:XLU", symbol: "XLU", name: { zh: "公用事业板块", en: "Utilities Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLU", tickflow: "XLU.US" } },
  { id: "etf:US:XLRE", symbol: "XLRE", name: { zh: "房地产板块", en: "Real Estate Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLRE", tickflow: "XLRE.US" } },
  { id: "etf:US:XLC", symbol: "XLC", name: { zh: "通信服务板块", en: "Communication Services Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLC", tickflow: "XLC.US" } },
  { id: "etf:US:XLB", symbol: "XLB", name: { zh: "原材料板块", en: "Materials Select Sector" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "USD", kind: "etf", group: "sector", region: "US", precision: 2, providerSymbols: { finnhub: "XLB", tickflow: "XLB.US" } },
  { id: "equity:SSE:600519", symbol: "600519", name: { zh: "贵州茅台", en: "Kweichow Moutai" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "600519.SH", hithink: "600519.SH" } },
  { id: "equity:SZSE:000001", symbol: "000001", name: { zh: "平安银行", en: "Ping An Bank" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "000001.SZ", hithink: "000001.SZ" } },
  { id: "equity:SZSE:300750", symbol: "300750", name: { zh: "宁德时代", en: "CATL" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "300750.SZ", hithink: "300750.SZ" } },
  { id: "equity:SSE:601318", symbol: "601318", name: { zh: "中国平安", en: "Ping An Insurance" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "601318.SH", hithink: "601318.SH" } },
  { id: "equity:SSE:600036", symbol: "600036", name: { zh: "招商银行", en: "China Merchants Bank" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "600036.SH", hithink: "600036.SH" } },
  { id: "equity:SZSE:000858", symbol: "000858", name: { zh: "五粮液", en: "Wuliangye" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "equity", group: "equity", region: "CN", precision: 2, providerSymbols: { tickflow: "000858.SZ", hithink: "000858.SZ" } },
  { id: "etf:SSE:510300", symbol: "510300", name: { zh: "沪深300ETF", en: "CSI 300 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "510300.SH", hithink: "510300.SH" } },
  { id: "etf:SSE:510500", symbol: "510500", name: { zh: "中证500ETF", en: "CSI 500 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "510500.SH", hithink: "510500.SH" } },
  { id: "etf:SZSE:159915", symbol: "159915", name: { zh: "创业板ETF", en: "ChiNext ETF" }, exchange: "SZSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "159915.SZ", hithink: "159915.SZ" } },
  { id: "etf:SSE:588000", symbol: "588000", name: { zh: "科创50ETF", en: "STAR 50 ETF" }, exchange: "SSE", timezone: "Asia/Shanghai", currency: "CNY", quoteUnit: "CNY", kind: "etf", group: "etf", region: "CN", precision: 2, providerSymbols: { tickflow: "588000.SH", hithink: "588000.SH" } },
  { id: "equity:HKEX:0700", symbol: "0700", name: { zh: "腾讯控股", en: "Tencent Holdings" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "0700.HK" } },
  { id: "equity:HKEX:9988", symbol: "9988", name: { zh: "阿里巴巴", en: "Alibaba Group" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "9988.HK" } },
  { id: "equity:HKEX:0005", symbol: "0005", name: { zh: "汇丰控股", en: "HSBC Holdings" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "0005.HK" } },
  { id: "equity:HKEX:1299", symbol: "1299", name: { zh: "友邦保险", en: "AIA Group" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "1299.HK" } },
  { id: "equity:HKEX:3690", symbol: "3690", name: { zh: "美团", en: "Meituan" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "3690.HK" } },
  { id: "equity:HKEX:1810", symbol: "1810", name: { zh: "小米集团", en: "Xiaomi Corp" }, exchange: "HKEX", timezone: "Asia/Hong_Kong", currency: "HKD", quoteUnit: "HKD", kind: "equity", group: "equity", region: "HK", precision: 2, providerSymbols: { tickflow: "1810.HK" } },
  { id: "macro:US:DGS10", symbol: "DGS10", name: { zh: "10年期美债收益率", en: "US 10Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "10 Yr", fred: "DGS10" }, frequency: "daily", defaultWatch: true },
  { id: "macro:US:DGS2", symbol: "DGS2", name: { zh: "2年期美债收益率", en: "US 2Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "2 Yr", fred: "DGS2" }, frequency: "daily" },
  { id: "macro:US:DGS30", symbol: "DGS30", name: { zh: "30年期美债收益率", en: "US 30Y Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "30 Yr", fred: "DGS30" }, frequency: "daily" },
  { id: "macro:US:T10Y2Y", symbol: "T10Y2Y", name: { zh: "10Y−2Y 期限利差", en: "10Y−2Y Treasury Spread" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "10 Yr-2 Yr", fred: "T10Y2Y" }, frequency: "daily" },
  { id: "macro:US:DFF", symbol: "DFF", name: { zh: "联邦基金有效利率", en: "Effective Federal Funds Rate" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { fred: "DFF" }, frequency: "daily" },
  { id: "macro:US:CPIAUCSL", symbol: "CPIAUCSL", name: { zh: "CPI（城市消费者，季调）", en: "CPI (All Urban Consumers, SA)" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "index", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { fred: "CPIAUCSL" }, frequency: "monthly" },
  { id: "macro:US:UNRATE", symbol: "UNRATE", name: { zh: "失业率", en: "Unemployment Rate" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 1, providerSymbols: { fred: "UNRATE" }, frequency: "monthly" },
  { id: "macro:US:PAYEMS", symbol: "PAYEMS", name: { zh: "非农就业人数", en: "Total Nonfarm Payrolls" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "千人", kind: "macro", group: "macro", region: "US", precision: 0, providerSymbols: { fred: "PAYEMS" }, frequency: "monthly" },
  { id: "macro:US:DTWEXBGS", symbol: "DTWEXBGS", name: { zh: "美元指数（联储广义）", en: "Nominal Broad U.S. Dollar Index" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "index", kind: "macro", group: "macro", region: "US", precision: 4, providerSymbols: { fred: "DTWEXBGS" }, frequency: "daily" },
  { id: "macro:US:GDPC1", symbol: "GDPC1", name: { zh: "实际 GDP", en: "Real GDP" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "十亿 2017 美元", kind: "macro", group: "macro", region: "US", precision: 1, providerSymbols: { fred: "GDPC1" }, frequency: "quarterly" },
  /* 美国财政部票面收益率曲线（ustreasury，免 key 官方源）：与 DGS2 / DGS10 / DGS30 / T10Y2Y 是同一观测量（逐观察日与
   * FRED 样本相等，见运行现场 s2/wire-samples/probe/ust-fred-compare.json），那四项另挂 ustreasury 符号互为来源；
   * 下面是财政部文件独有、FRED 符号未经核实故不登记的期限。providerSymbols.ustreasury = 官方 CSV 的列名（逐字核对）。 */
  { id: "macro:US:UST1M", symbol: "UST1M", name: { zh: "1个月美债收益率", en: "US 1-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "1 Mo" }, frequency: "daily" },
  { id: "macro:US:UST2M", symbol: "UST2M", name: { zh: "2个月美债收益率", en: "US 2-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "2 Mo" }, frequency: "daily" },
  { id: "macro:US:UST3M", symbol: "UST3M", name: { zh: "3个月美债收益率", en: "US 3-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "3 Mo" }, frequency: "daily" },
  { id: "macro:US:UST6M", symbol: "UST6M", name: { zh: "6个月美债收益率", en: "US 6-Month Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "6 Mo" }, frequency: "daily" },
  { id: "macro:US:UST1Y", symbol: "UST1Y", name: { zh: "1年期美债收益率", en: "US 1-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "1 Yr" }, frequency: "daily" },
  { id: "macro:US:UST3Y", symbol: "UST3Y", name: { zh: "3年期美债收益率", en: "US 3-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "3 Yr" }, frequency: "daily" },
  { id: "macro:US:UST5Y", symbol: "UST5Y", name: { zh: "5年期美债收益率", en: "US 5-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "5 Yr" }, frequency: "daily" },
  { id: "macro:US:UST7Y", symbol: "UST7Y", name: { zh: "7年期美债收益率", en: "US 7-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "7 Yr" }, frequency: "daily" },
  { id: "macro:US:UST20Y", symbol: "UST20Y", name: { zh: "20年期美债收益率", en: "US 20-Year Treasury Yield" }, exchange: "US", timezone: "America/New_York", currency: "USD", quoteUnit: "%", kind: "macro", group: "macro", region: "US", precision: 3, providerSymbols: { ustreasury: "20 Yr" }, frequency: "daily" },
];


/* 索引：无原型宿主查表，继承属性名穿透不了（MC-CORE-02）。 */
const MKT_INSTRUMENT_BY_ID = Object.create(null);
for (const ins of MKT_INSTRUMENTS) MKT_INSTRUMENT_BY_ID[ins.id] = ins;

const MKT_INSTRUMENT_BY_PROVIDER = Object.create(null);
function mktIndexProviderSymbols(ins) {
  for (const pid of Object.keys(ins.providerSymbols)) {
    const sym = ins.providerSymbols[pid];
    if (!sym) continue;
    let table = MKT_INSTRUMENT_BY_PROVIDER[pid];
    if (!table) { table = Object.create(null); MKT_INSTRUMENT_BY_PROVIDER[pid] = table; }
    table[sym] = ins.id;
  }
}
for (const ins of MKT_INSTRUMENTS) mktIndexProviderSymbols(ins);

/* ---- 自定义资产（V4：用户经在线搜索添加；只存标识符与显示名，不含任何行情） ---- */
/* 目录是只读常量，自定义资产登记在独立的运行期索引里：条目形态受 mktNormalizeCustomInstrument 严格校验，
 * 与内置目录同一 ID 即拒绝（内置目录优先），同一进程内幂等。上限 MKT_LIMITS.customInstrumentsMax。 */
/* 市场命名空间 → 币种 / 时区的事实（ID 第二段是市场命名空间：上交所的股票以人民币计价、按上海时间交易，
 * 这是市场的事实，不是猜测）。条目没给 currency / timezone 时按它补；不在表里的市场不猜（币种 null、时区 UTC）。
 * THS 是同花顺指数 / 板块（由 A 股成分股算出）：人民币口径、北京时间，没有对应交易所。 */
const MKT_CUSTOM_MARKET_FACTS = Object.create(null);
MKT_CUSTOM_MARKET_FACTS.SSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.CSI = { currency: "CNY", timezone: "Asia/Shanghai" };   // 中证指数（目录里沪深 300 / 中证 500 的命名空间）
MKT_CUSTOM_MARKET_FACTS.SZSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.BSE = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.THS = { currency: "CNY", timezone: "Asia/Shanghai" };
MKT_CUSTOM_MARKET_FACTS.HKEX = { currency: "HKD", timezone: "Asia/Hong_Kong" };
MKT_CUSTOM_MARKET_FACTS.US = { currency: "USD", timezone: "America/New_York" };
MKT_CUSTOM_MARKET_FACTS.spot = { currency: "USD", timezone: "UTC" };   // 现货加密（coingecko 在线候选拼出的 crypto:spot:*，与内置同口径）
const MKT_CUSTOM_INSTRUMENTS = Object.create(null);   // id → ins（无原型）
function mktNormalizeCustomInstrument(raw) {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  const m = /^(commodity|futures|fx|crypto|index|equity|etf|fund|sector):([A-Za-z0-9]{1,12}):([A-Za-z0-9._-]{1,32})$/.exec(id);
  if (!m || mktIsOwn(MKT_INSTRUMENT_BY_ID, id)) return null;             // 形态不符或与内置目录撞名：拒绝
  const assetType = m[1];
  const market = m[2];
  const symbol = m[3];
  /* LeekFund 线（LK-04）：fund 只收六位代码；sector 只收数字（含连字符的板内 id）。逐类收紧，其余照旧。 */
  if (assetType === "fund" && !/^\d{6}$/.test(symbol)) return null;
  /* LK-04 修订（P2 波）：新浪板块 node id 是字母前缀（hangye_ZA01/concept_xx）——放宽为字母数字开头、
   * 字母数字_- 组合、≤32；仍禁冒号/点/斜杠（ID 按冒号切分），拒绝其余注入面。 */
  if (assetType === "sector" && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(symbol)) return null;
  const nameZh = typeof raw.name === "string" ? raw.name.trim() : (raw.name && typeof raw.name.zh === "string" ? raw.name.zh.trim() : "");
  const nameEn = raw.name && typeof raw.name.en === "string" && raw.name.en.trim() !== "" ? raw.name.en.trim() : nameZh;
  if (!nameZh || nameZh.length > 40 || nameEn.length > 60) return null;
  const ps = raw.providerSymbols && typeof raw.providerSymbols === "object" && !Array.isArray(raw.providerSymbols) ? raw.providerSymbols : null;
  if (!ps) return null;
  const clean = Object.create(null);
  for (const pid of Object.keys(ps)) {
    if (!/^[a-z0-9-]{1,24}$/.test(pid)) return null;
    const sym = ps[pid];
    if (typeof sym !== "string" || sym === "" || sym.length > 48) return null;
    clean[pid] = sym;
  }
  const exchange = typeof raw.exchange === "string" && /^[A-Za-z0-9]{1,12}$/.test(raw.exchange) ? raw.exchange : market;
  const facts = mktIsOwn(MKT_CUSTOM_MARKET_FACTS, market) || null;
  const currency = typeof raw.currency === "string" && /^[A-Z]{3}$/.test(raw.currency) ? raw.currency
    : (facts ? facts.currency : null);                     // 没给：按市场事实补；不在表里的市场不猜
  const tz = typeof raw.timezone === "string" && /^[A-Za-z_]+(\/[A-Za-z_+\-]+){0,2}$/.test(raw.timezone) ? raw.timezone
    : (facts ? facts.timezone : "UTC");
  return {
    id,
    symbol,
    name: { zh: nameZh, en: nameEn },
    exchange,
    timezone: tz,
    currency,
    /* 指数是点位不是货币金额（与内置指数同口径）；场外基金没有盘中价格单位（null）；板块是指数点。
     * group 特判（LK-04/R1-A09 C7）：sector 不能落进被 11 只美股行业 ETF 占用的旧 sector 组。 */
    quoteUnit: assetType === "fx" ? "rate" : assetType === "index" || assetType === "sector" ? "点" : assetType === "fund" ? null : currency,
    kind: assetType,
    group: assetType === "sector" ? "board" : assetType,
    region: market,
    precision: 4,
    providerSymbols: clean,
    custom: true,
  };
}
function mktRegisterCustomInstruments(list) {
  if (!Array.isArray(list)) return { added: 0, rejected: 0, removed: 0 };
  const next = Object.create(null);
  let rejected = 0;
  for (const raw of list.slice(0, MKT_LIMITS.customInstrumentsMax)) {
    const ins = mktNormalizeCustomInstrument(raw);
    if (!ins) { rejected++; continue; }
    next[ins.id] = ins;
  }
  let removed = 0;
  for (const id of Object.keys(MKT_CUSTOM_INSTRUMENTS)) {
    if (!next[id]) { removed++; delete MKT_CUSTOM_INSTRUMENTS[id]; }
  }
  let added = 0;
  let updated = 0;
  for (const id of Object.keys(next)) {
    if (!MKT_CUSTOM_INSTRUMENTS[id]) added++;
    else if (JSON.stringify(MKT_CUSTOM_INSTRUMENTS[id]) !== JSON.stringify(next[id])) updated++;   // 同 id 改了名称/符号：provider 索引要重建
    MKT_CUSTOM_INSTRUMENTS[id] = next[id];
  }
  return { added, rejected, removed, updated };
}
function mktCustomInstruments() {
  return Object.keys(MKT_CUSTOM_INSTRUMENTS).map((id) => MKT_CUSTOM_INSTRUMENTS[id]);
}
/* 全量目录（内置 + 自定义）的只读数组视图：登记表重建 provider 时用。 */
function mktAllInstruments() {
  const custom = mktCustomInstruments();
  return custom.length ? MKT_INSTRUMENTS.concat(custom) : MKT_INSTRUMENTS;
}

/* 查目录：未登记 → undefined（fail-closed，调用方回 unsupported 零请求）。 */
function mktInstrumentOf(id) {
  if (typeof id !== "string" || id === "") return undefined;
  return mktIsOwn(MKT_INSTRUMENT_BY_ID, id) || mktIsOwn(MKT_CUSTOM_INSTRUMENTS, id);
}

/* provider 符号 → instrumentId（quote.batch 逐项归一用）；未登记符号 → undefined。 */
function mktInstrumentIdByProviderSymbol(providerId, symbol) {
  const table = MKT_INSTRUMENT_BY_PROVIDER[providerId];
  if (!table || typeof symbol !== "string" || symbol === "") return undefined;
  return mktIsOwn(table, symbol);
}

/* 熔断键的 market 维（引擎分册 §2.4 四元键）：取资产目录的 exchange（OTC / NYMEX / SSE …，与 MC-SVC-11 的键形
 * 一致）。 */
function mktInstrumentMarket(ins) {
  if (!ins || typeof ins.exchange !== "string" || !ins.exchange) return "global";
  return ins.exchange;
}

/* 等价性判定唯一入口：只有同一 instrumentId 等价（契约分册 §2 规则 1–3）。 */
function mktSameInstrument(a, b) {
  return typeof a === "string" && a === b;
}

/* 默认自选（ID 形态）＝目录里标 defaultWatch 的行：直接从同一份表派生，永不漂移。
   V4：这 8 项就是契约 §8.1 的首次启动精选预设（挂载 PRESET_WATCHLIST / 主进程域同名预设的集合必须与它一致，顺序以预设为准）。 */
const MKT_DEFAULT_WATCHLIST = MKT_INSTRUMENTS.filter((ins) => ins.defaultWatch === true).map((ins) => ins.id);
const MKT_DEFAULT_CHIP_INSTRUMENT = "commodity:spot:XAUUSD";

/* instrument.search 的本地检索（零请求）：keyword 命中 symbol / 中文名 / 英文名 / id（大小写不敏感）；
 * market 可按 exchange / kind / group / region 过滤；offset/limit 分页，page 回传 total。
 * 每条带 providerIds（目录里登记了该资产的源，按默认优先级排序）——「目录可用」与「报价可用」由调用方
 * 对照在册数据源区分，这里不联网。 */
function mktSearchInstruments(keyword, market, limit, offset) {
  const kw = String(keyword == null ? "" : keyword).trim().toLowerCase();
  const cap = limit == null ? 20 : limit;
  const off = Math.max(0, Math.floor(Number(offset) || 0));
  const mk = market ? String(market).toLowerCase() : "";
  const out = [];
  let total = 0;
  const all = mktAllInstruments();
  for (const ins of all) {
    if (mk) {
      const fields = [ins.exchange, ins.kind, ins.group, ins.region].map((x) => String(x == null ? "" : x).toLowerCase());
      if (fields.indexOf(mk) < 0) continue;
    }
    const hay = (ins.symbol + " " + ins.name.zh + " " + ins.name.en + " " + ins.id).toLowerCase();
    if (kw && hay.indexOf(kw) < 0) continue;
    if (total >= off && out.length < cap) {
      out.push({
        instrumentId: ins.id, symbol: ins.symbol, name: ins.name, exchange: ins.exchange,
        currency: ins.currency, quoteUnit: ins.quoteUnit, kind: ins.kind, group: ins.group, region: ins.region,
        providerIds: Object.keys(ins.providerSymbols), custom: ins.custom === true,
      });
    }
    total++;
  }
  return { items: out, total, offset: off, limit: cap };
}
