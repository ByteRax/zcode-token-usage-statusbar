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
