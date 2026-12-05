/* providers/03-tencent.cjs —— 腾讯源适配器（契约分册 §4.2）。
 * qt 以 ~ 分隔（实测 A 股行 381 字段）：
 *   [1]名称 [2]代码（回校验） [3]现价 [4]昨收 [5]今开 [6]成交量 [30]时间 [31]涨跌额 [32]涨跌%
 *   [30] 按家族分（2026-12-05 实测）：sh/sz 是 YYYYMMDDHHMMSS（北京时间）；hk 是 "YYYY/MM/DD HH:MM:SS"
 *   （港铁时间，与北京时间同为 UTC+8，照常解析）；us 是 "YYYY-MM-DD HH:MM:SS" 且为美东时间——不能当
 *   北京时间解，保持 null（数据时间未知，不猜）。
 *   [33]最高 [34]最低；none_match 占位行跳过。另有两族布局不同，按代码前缀分派（见下方两个解析器）：
 *   hf_ 外盘期货（逗号分隔）、wh 外汇（22 字段）。
 * 分时行 "HHMM 价格 量 额"；date 字段 YYYYMMDD 或空（盘中美股），空时兜底 qt[30] 前 10 位。
 * m5 行 [YYYYMMDDHHMM, open, close, high, low, volume, {}, 涨跌%]——close 是 [2]、
 * high 是 [3]、low 是 [4]。m5 仅 sh/sz（A 股指数 4 只）；close/volume 转 IntradayPoint +
 * mixed-interval 警告（D09：分时不是 K 线）；固定窗口 320 根，240 根窗口不被 100 截断。
 * 量单位：A 股口径=手。恒指/美指无 4h 深度窗口 → unavailable。
 * 日K fqkline/get（2026-12-05 实测）：行 [日期, 开, 收, 高, 低, 量]——第 2 位是收盘不是最高；键 day（指数无复权）。
 * 覆盖 sh/sz、hk 与美股（美股必须用带点的代码 us.DJI，不带点只给当天 1 根）；hf_ / wh 报 param error。
 * 量：A 股是手（×100 成股，与新浪同日逐根核对一致）、港股是港元成交额、美股是股。 */
"use strict";

/* 代码位回校验（防串号）：返回行的 [2] 必须与请求代码对应——sh/sz/bj、hk 去市场前缀，us 前加「.」
 * （usDJI → .DJI，2026-12-05 实测）。对不上就当这一行不是我们要的，不拿别的资产行顶替。 */
function mktTencentExpectedQtCode(sym) {
  const s = String(sym == null ? "" : sym);
  if (/^(sh|sz|bj|hk)/.test(s)) return s.slice(2);
  if (/^us/.test(s)) return "." + s.slice(2);
  return null;
}

function mktTencentParseQtTime(raw, sym) {
  const s = String(raw == null ? "" : raw).trim();
  const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (m) return /^hk/.test(String(sym == null ? "" : sym)) ? provParseBj(m[1] + "-" + m[2] + "-" + m[3], m[4] + ":" + m[5] + ":" + m[6]) : null;
  return provParseBjCompact(s);
}

function mktTencentParseQt(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  const expected = mktTencentExpectedQtCode(sym);
  if (expected != null && String(f[2] == null ? "" : f[2]) !== expected) return null;
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[4]);
  const ts = mktTencentParseQtTime(f[30], sym);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[31]) != null ? provNum(f[31]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[32]) != null ? provNum(f[32]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[5]),
    high: provNum(f[33]),
    low: provNum(f[34]),
    volume: provNum(f[6]),                          // A 股口径=手（manifest 声明）
    providerTimestamp: ts,
  });
}

/* 分时行 "0930 3657.99 3744124 6233609466.50" → 点；day 为空时由调用方兜底。 */
function mktTencentParseMinRow(row, day) {
  const parts = String(row).trim().split(/\s+/);
  if (parts.length < 2) return null;
  const hhmm = parts[0], price = provNum(parts[1]);
  if (!/^\d{4}$/.test(hhmm) || price == null) return null;
  if (!day) return null;
  const ts = provParseBj(day, hhmm.slice(0, 2) + ":" + hhmm.slice(2));
  if (ts == null) return null;
  return { timestamp: ts, price, volume: provNum(parts[2]) };
}

/* 外盘期货 hf_（逗号分隔，2026-12-05 实测）：[0]现价 [1]涨跌% [2]买价 [3]卖价 [4]最高 [5]最低 [6]时间
 * [7]昨收 [8]今开 [12]日期 [13]名称——与新浪 hf_ 同构，只是 [1] 是涨跌% 而非昨收；[3] 同样是卖价不是今开。 */
function mktTencentParseHf(raw, instrumentId, nowMs) {
  const m = /="([^"]*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split(",");
  const price = provNum(f[0]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[7]);
  const ts = provParseBj(f[12], f[6]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[13] == null || f[13] === "" ? null : f[13],
    price,
    previousClose: prev,
    change: prev != null ? provRound(price - prev, 4) : null,
    changePercent: prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null,
    open: provNum(f[8]),
    high: provNum(f[4]),
    low: provNum(f[5]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 外汇 wh（~ 分隔 22 字段，2026-12-05 实测）：[1]名称 [2]代码 [3]现价 [5]时间（YYYYMMDDHHMMSS） [6]昨收
 * [7]今开 [8]最高 [9]最低 [12]涨跌额 [13]涨跌%；[4] 恒为 0 不用。比新浪 fx_s 多今开与可信的涨跌幅。 */
function mktTencentParseWh(raw, instrumentId, nowMs, sym) {
  const m = /="(.*)"/.exec(String(raw));
  if (!m) return null;
  const f = m[1].split("~");
  if (f.length < 22) return null;
  if (String(f[2] == null ? "" : f[2]) !== String(sym == null ? "" : sym).slice(2)) return null;   // 代码位回校验
  const price = provNum(f[3]);
  if (price == null || price <= 0) return null;
  const prev = provNum(f[6]);
  const ts = provParseBjCompact(f[5]);
  const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
  if (bad) throw bad;
  return provQuote({
    instrumentId,
    name: f[1] == null || f[1] === "" ? null : f[1],
    price,
    previousClose: prev,
    change: provNum(f[12]) != null ? provNum(f[12]) : (prev != null ? provRound(price - prev, 4) : null),
    changePercent: provNum(f[13]) != null ? provNum(f[13]) : (prev != null && prev !== 0 ? provRound((price - prev) / prev * 100, 2) : null),
    open: provNum(f[7]),
    high: provNum(f[8]),
    low: provNum(f[9]),
    volume: null,
    providerTimestamp: ts,
  });
}

/* 按代码族分派：hf_ 外盘期货、wh 外汇走各自的布局，其余（sh/sz/hk/us）走通用 qt。 */
function mktTencentParseRow(raw, sym, instrumentId, nowMs) {
  if (/^hf_/.test(sym)) return mktTencentParseHf(raw, instrumentId, nowMs);
  if (/^wh/.test(sym)) return mktTencentParseWh(raw, instrumentId, nowMs, sym);
  return mktTencentParseQt(raw, instrumentId, nowMs, sym);
}

function mktTencentCreate(instruments) {
  const byId = Object.create(null);
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) byId[ins.id] = ins;
  }
  const capIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.tencent) capIds.push(ins.id);
  }
  /* 日K：sh/sz/hk/us 有（fqkline/get 不认 hf_ / wh）。 */
  const ohlcIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) ohlcIds.push(id);
  }

  /* 分时只有 sh/sz/hk/us 有（minute/query 不认 hf_ / wh，2026-12-05 实测）：这两族不声明 chart.intraday，
   * 免得每问一次都打一枪空请求再回退。 */
  const minuteIds = [];
  for (const id of capIds) {
    if (/^(sh|sz|hk|us)/.test(mktIsOwn(byId, id).providerSymbols.tencent)) minuteIds.push(id);
  }
  /* m5 深度窗口仅 sh/sz（A 股指数 4 只）；恒指/美指无 → 4h unavailable。 */
  const deep4h = [];
  for (const id of capIds) {
    const ins = mktIsOwn(byId, id);
    if (ins && ins.providerSymbols.tencent && /^(sh|sz)/.test(ins.providerSymbols.tencent)) deep4h.push(id);
  }

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.tencent ? ins.providerSymbols.tencent : null;
  }

  const manifest = {
    id: "tencent",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.tencent,
    attribution: "腾讯财经",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false, volumeUnit: { "CN": "手" } },
    capabilities: [
      { capability: "quote.latest", instrumentIds: capIds, quality: "live", limits: { maxBodyBytes: 256 * 1024 } },
      { capability: "quote.batch", instrumentIds: capIds, quality: "live", limits: { batchMax: 32, maxBodyBytes: 512 * 1024 } },
      { capability: "chart.intraday", instrumentIds: minuteIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"], deep4hInstrumentIds: deep4h } },
      { capability: "chart.ohlc", instrumentIds: ohlcIds, quality: "live", limits: { maxBars: 320, maxBodyBytes: 1024 * 1024 } },
    ],
  };

  async function fetchQt(symbols, call) {
    let res;
    try {
      res = await call.transport.fetch("https://qt.gtimg.cn/q=" + symbols.map(encodeURIComponent).join(","), {
        method: "GET", limitBytes: 512 * 1024,
      }, call);
    } catch (e) { throw provWrapErr(e, "tencent", "quote"); }
    return provDecode(res.bytes, call);
  }

  function parseQtBlock(text) {
    const out = [];
    for (const line of text.split(";")) {
      const codeMatch = /v_(\w+)=/.exec(line);
      if (!codeMatch) continue;
      const raw = line.trim();
      if (raw.indexOf("none_match") >= 0) continue;   // 无匹配代码的占位行跳过
      out.push({ tencentCode: codeMatch[1], raw });
    }
    return out;
  }

  async function executeQuote(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const text = await fetchQt([sym], call);
    const rows = parseQtBlock(text);
    for (const r of rows) {
      if (r.tencentCode.toLowerCase() !== sym.toLowerCase()) continue;
      const q = mktTencentParseRow(r.raw, sym, id, call.now);
      if (!q) throw mktErr("parse", "tencent quote: unparsable row");
      return { quotes: [q], providerTimestamp: q.providerTimestamp };
    }
    throw mktErr("parse", "tencent quote: row missing");
  }

  async function executeBatch(request, call) {
    const ids = Array.isArray(request.instrumentIds) ? request.instrumentIds : [];
    if (!ids.length || ids.length > 32) throw mktErr("invalid_data", "tencent: batch size out of range");
    const symbols = [];
    for (const id of ids) {
      const s = symbolFor(id);
      if (!s) throw mktErr("unsupported", "tencent: no symbol for instrument");
      symbols.push(s);
    }
    const text = await fetchQt(symbols, call);
    const rows = parseQtBlock(text);
    const byCode = Object.create(null);
    for (const r of rows) byCode[r.tencentCode.toLowerCase()] = r.raw;
    const quotes = [];
    let latest = null;
    for (let i = 0; i < ids.length; i++) {
      const s = symbols[i].toLowerCase();
      const raw = mktIsOwn(byCode, s);
      if (!raw) continue;                            // none_match 已跳过；缺失项不留伪造行
      const q = mktTencentParseRow(raw, symbols[i], ids[i], call.now);
      if (!q) continue;
      quotes.push(q);
      if (q.providerTimestamp != null && (latest == null || q.providerTimestamp > latest)) latest = q.providerTimestamp;
    }
    if (!quotes.length) throw mktErr("parse", "tencent batch: no usable rows");
    return { quotes, providerTimestamp: latest };
  }

  /* 分时 + （A 股 4h 深度）m5 close/volume 转点序列。 */
  async function executeIntraday(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym) throw mktErr("unsupported", "tencent: no symbol for instrument");
    const range = request.params && request.params.range != null ? request.params.range : "1h";
    const want = request.params && request.params.points != null ? request.params.points : (range === "1h" ? 60 : range === "4h" ? 240 : 240);
    if (range === "4h" && deep4h.indexOf(id) < 0) {
      throw mktErr("unavailable", "tencent: 4h depth only for sh/sz", { detail: "range-unsupported" });
    }
    let body;
    try {
      const res = await call.transport.fetch("https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" + encodeURIComponent(sym), {
        method: "GET", limitBytes: 1024 * 1024,
      }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯分时 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.intraday"); }
    const node = body && body.data ? mktIsOwn(body.data, sym) : null;
    const rows = node && node.data && Array.isArray(node.data.data) ? node.data.data : [];
    if (!rows.length) throw mktErr("unavailable", "tencent intraday: empty series", { detail: "empty-series" });

    /* date 双形态：YYYYMMDD（A股）或空（盘中美股）；空时兜底 qt[30] 前 10 位。 */
    let day = (node.data && node.data.date != null ? String(node.data.date) : "").replace(/\//g, "-");
    if (/^\d{8}$/.test(day)) day = day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
    if (!day) {
      const qtArr = node.qt && mktIsOwn(node.qt, sym) ? node.qt[sym] : null;
      const t30 = qtArr && qtArr[30] ? String(qtArr[30]).replace(/\D/g, "").slice(0, 8) : "";
      day = t30.length === 8 ? t30.slice(0, 4) + "-" + t30.slice(4, 6) + "-" + t30.slice(6) : "";
    }
    const warnings = [];
    const points = [];
    for (const r of rows) {
      const p = mktTencentParseMinRow(r, day);
      if (p) points.push(p);
    }
    points.sort((a, b) => a.timestamp - b.timestamp);

    /* A 股 4h：用 5 分钟 K 线补深度（320 根 ≈ 11 个交易日）；close/volume 转 IntradayPoint。 */
    if (range === "4h" || range === "1d") {
      if (deep4h.indexOf(id) >= 0) {
        let m5 = null;
        try {
          const kres = await call.transport.fetch("https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=" + encodeURIComponent(sym) + ",m5,,320,1", {
            method: "GET", limitBytes: 1024 * 1024,
          }, call);
          m5 = provParseJson(provDecodeUtf8(kres.bytes), "腾讯五分钟线 JSON 解析失败");
        } catch (e) { m5 = null; }   // 分时已可用；m5 失败不致命
        if (m5) {
          const arr = m5 && m5.data && mktIsOwn(m5.data, sym) && Array.isArray(m5.data[sym].m5) ? m5.data[sym].m5 : [];
          for (const k of arr) {
            const iso = String(k[0]).replace(/(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/, "$1-$2-$3T$4:$5:00+08:00");
            const ts = Date.parse(iso);
            if (!Number.isFinite(ts)) continue;
            points.push({ timestamp: ts, price: provNum(k[2]), volume: provNum(k[5]) });   // close→price；high=[3]/low=[4] 不冒充
          }
          points.sort((a, b) => a.timestamp - b.timestamp);
          /* m5 与当日分时重叠时段去重（保留先到的分时精度） */
          const seen = Object.create(null);
          const deduped = [];
          for (const p of points) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          points.length = 0;
          for (const p of deduped) points.push(p);
          warnings.push("mixed-interval");
        }
      }
    }
    if (!points.length) throw mktErr("unavailable", "tencent intraday: no usable rows", { detail: "empty-series" });
    /* 时间守卫（provCheckIntradaySeries）：全量查升序与未来；过期只针对最终返回的窗口（先截窗口再守卫）。
     * 深度窗（4h/1d）会把 320 根 m5（≈ 5–7 个 A 股交易日，跨 7–9 个自然日）并进来，逐点卡年龄会把整次
     * 查询判成 invalid_data。窗口内：最新一根距今 ≤16 个自然日（序列没死；周末与长假休市照常返回，
     * 实时性由服务层 freshness 标）；最老一根不早于「最新 − 跨度上限」（1h 窗 48h；深度窗 16 个自然日）。 */
    const out = points.slice(-want);
    const bad = provCheckIntradaySeries(points, call.now, range === "1h" ? MKT_LIMITS.intradayMaxAgeMs : MKT_LIMITS.intradayDepthSpanMs, want);
    if (bad) throw bad;
    return { points: out, providerTimestamp: points[points.length - 1].timestamp, warnings };
  }

  /* 日K（指数无复权：param 末段留空，不带 qfq）。 */
  async function executeOhlc(request, call) {
    const id = request.instrumentId;
    const sym = symbolFor(id);
    if (!sym || !/^(sh|sz|hk|us)/.test(sym)) throw mktErr("unsupported", "tencent: no daily kline for instrument");
    const code = /^us/.test(sym) ? "us." + sym.slice(2) : sym;
    const limit = request.params && request.params.limit != null ? request.params.limit : 120;
    const url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" + encodeURIComponent(code + ",day,,," + limit + ",");
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 1024 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "腾讯日K JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "tencent", "chart.ohlc"); }
    const node = body && body.data ? mktIsOwn(body.data, code) : null;
    const key = node && Array.isArray(mktIsOwn(node, "day")) ? "day" : null;   // 只认实测过的 day（指数无复权）
    if (!key) throw mktErr("unavailable", "tencent kline: empty series", { detail: "empty-series" });
    const scale = /^(sh|sz)/.test(sym) ? 100 : 1;   // A 股手 → 股
    const bars = provBars(node[key], (r) => (Array.isArray(r) ? [r[0], r[1], r[3], r[4], r[2], r[5]] : null), scale);
    if (!bars.length) throw mktErr("unavailable", "tencent kline: no usable rows", { detail: "empty-series" });
    const bad = provCheckOhlcSeries(bars, call.now);   // 序列已死 / 末根在未来 → 不当活数据给出去
    if (bad) throw bad;
    return { bars: bars.slice(-limit) };
  }

  async function execute(request, call) {
    if (request.capability === "quote.latest") return executeQuote(request, call);
    if (request.capability === "quote.batch") return executeBatch(request, call);
    if (request.capability === "chart.intraday") return executeIntraday(request, call);
    if (request.capability === "chart.ohlc") return executeOhlc(request, call);
    throw mktErr("unsupported", "tencent: capability not declared");
  }

  return {
    id: "tencent",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
