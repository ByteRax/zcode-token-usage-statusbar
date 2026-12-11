/* providers/05-jin10.cjs —— 金十源：Streamable HTTP MCP 客户端（两层 Token 清洗保留）+
 * 数据整理 + 适配器。协议：POST initialize → 取 Mcp-Session-Id → POST
 * notifications/initialized（失败不阻塞）→ POST tools/call（回带 Session-Id）；
 * JSON-RPC 2.0；响应可能是 JSON 或 SSE（逐行 data: 前缀抽 JSON-RPC）。
 * 2026-12-12 已用真实 Token 校准（样本见登记表 evidence）：响应为 SSE（data: 行内 JSON-RPC），工具入参
 * get_quote/get_kline 用 code、search_flash 用 keyword、list_flash 用 cursor；get_kline 的 time 是截止时点、
 * 最新在前、count ≤100、只回溯 24 小时。测试用注入传输的合成响应覆盖 JSON/SSE 双形态。
 * 首次 tools/call 前做一次 tools/list 比对：缺工具 → unsupported + detail="tool-missing"。
 * 错误特征：额度文案 /上限|额度|调用次数/ → quota；HTTP 401/403 → auth。
 * Token 只作为 Authorization 头存在于内存；错误/日志/导出一律不含 Token。 */
"use strict";

const PROV_JIN10_REQUIRED_TOOLS = ["get_quote", "get_kline", "list_calendar", "list_flash", "search_flash"];

/* 金十每日额度用尽的报错特征（照金十参考 isQuotaError）。 */
function provIsQuotaText(msg) {
  return /上限|额度|调用次数/.test(String(msg == null ? "" : msg));
}

/* SSE 响应里抽 JSON-RPC 消息：逐行取 data: 前缀，JSON.parse 直到拿到带 result/error 的消息。 */
function provSseExtract(text) {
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

/* 从响应字节抽 JSON-RPC 消息：整体是 JSON 或 SSE 两种形态。 */
function provRpcFromBytes(bytes) {
  const text = bytes == null ? "" : Buffer.from(bytes).toString("utf8");
  if (text.trimStart().slice(0, 1) === "{") return provParseJson(text, "jin10 响应 JSON 解析失败");
  return provSseExtract(text);
}

/* ---------- 金十 MCP 客户端（懒连接，失败后 reset 以便下次重试） ----------
 * 第一层 Token 清洗在客户端出口：所有对外错误消息里 apiKey 原文一律替换为 "sk-…"；
 * 第二层在源适配器（两层独立，MC-PROV-14）。 */
function provJin10ClientCreate(opts) {
  const apiKey = String((opts && opts.apiKey) || "");
  const transport = opts && opts.transport;
  let sid = null;
  let ready = false;
  let toolsChecked = false;
  let connecting = null;
  let nextId = 1;

  function scrubText(text) {
    const s = String(text == null ? "" : text);
    if (!apiKey || s.indexOf(apiKey) < 0) return s;
    return s.split(apiKey).join("sk-\u2026");
  }
  function scrubErr(e) {
    if (e && typeof e.message === "string") {
      const s = scrubText(e.message);
      if (s !== e.message) { try { e.message = s; } catch (err) { /* message 只读时放弃 */ } }
    }
    return e;
  }

  function reset() { sid = null; ready = false; toolsChecked = false; connecting = null; }

  function post(body, call) {
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      "Authorization": "Bearer " + apiKey,
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    return transport.fetch(MARKET_JIN10_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      limitBytes: 1024 * 1024,
    }, call);
  }

  function rpcErrMessage(err) {
    const m = scrubText(err && err.message ? String(err.message) : String(err));
    return m.length > 120 ? m.slice(0, 120) + "\u2026" : m;
  }

  async function ensureSession(call) {
    if (ready) return;
    if (!apiKey) throw mktErr("unconfigured", "未配置 jin10 Token");
    if (!connecting) {
      connecting = (async () => {
        const res = await post({
          jsonrpc: "2.0", id: nextId++, method: "initialize",
          params: {
            protocolVersion: "2025-03-26", capabilities: {},
            clientInfo: { name: "zcode-market-engine", version: "1.0.0" },
          },
        }, call).catch((e) => { throw scrubErr(e); });
        let msg;
        try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
        if (msg.error) throw mktErr("invalid_data", "jin10 initialize 失败: " + rpcErrMessage(msg.error));
        const sidHeader = res.headers && (res.headers["mcp-session-id"] != null ? res.headers["mcp-session-id"] : res.headers["Mcp-Session-Id"]);
        sid = sidHeader != null ? String(sidHeader) : null;
        /* notifications/initialized：无 id 通知；202/200 即可，失败不阻塞 */
        try { await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, call); } catch (e) { /* 忽略 */ }
        ready = true;
      })().catch((e) => { reset(); throw e; });
    }
    try { await connecting; connecting = null; } catch (e) { connecting = null; throw e; }
  }

  /* 首次 tools/call 前做一次 tools/list 比对：README/参考实现的工具名不作权威。 */
  async function ensureTools(call) {
    if (toolsChecked) return;
    const res = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} }, call).catch((e) => { throw scrubErr(e); });
    let msg;
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { throw scrubErr(e); }
    if (msg.error) throw mktErr("invalid_data", "jin10 tools/list 失败: " + rpcErrMessage(msg.error));
    const tools = msg.result && Array.isArray(msg.result.tools) ? msg.result.tools : [];
    const names = [];
    for (const t of tools) if (t && typeof t.name === "string") names.push(t.name);
    for (const required of PROV_JIN10_REQUIRED_TOOLS) {
      if (names.indexOf(required) < 0) {
        throw mktErr("unsupported", "jin10 tool missing: " + required, { detail: "tool-missing" });
      }
    }
    toolsChecked = true;
  }

  async function call(tool, args, call) {
    await ensureSession(call);
    await ensureTools(call);
    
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
    try { msg = provRpcFromBytes(res.bytes); } catch (e) { reset(); throw scrubErr(e); }
    if (msg.error) { reset(); throw mktErr("invalid_data", "jin10 " + tool + " 调用失败: " + rpcErrMessage(msg.error)); }
    const result = msg.result || {};
    const content = Array.isArray(result.content) ? result.content : [];
    let text = "";
    for (const c of content) {
      if (c && c.type === "text" && typeof c.text === "string") { text = c.text; break; }
    }
    if (result.isError) throw mktErr("invalid_data", "jin10 " + tool + " 返回错误: " + scrubText(text.slice(0, 120) || "unknown"));
    let payload;
    try { payload = provParseJson(text, "jin10 " + tool + " 返回异常"); } catch (e) { throw scrubErr(e); }
    if (payload.status !== 200) throw mktErr("invalid_data", "jin10 " + tool + " 上游错误: " + scrubText(payload.message != null ? payload.message : payload.status));
    return payload.data;
  }

  return {
    call,
    reset,
    close: async () => { reset(); },
    /* 测试钩子：探测 tools/list 是否已通过（不外发任何数据） */
    isReady() { return ready && toolsChecked; },
  };
}

/* ---------- 金十源适配器（manifest 声明 + execute 统一签名） ---------- */

function mktJin10SourceCreate(instruments) {
  const all = instruments == null ? MKT_INSTRUMENTS : instruments;
  const byId = Object.create(null);
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) byId[ins.id] = ins;
  }
  const allIds = [];
  for (const ins of all) {
    if (ins && ins.providerSymbols && ins.providerSymbols.jin10) allIds.push(ins.id);
  }
  /* 每实例唯一用户档 Token（setCredential 注入；替换即整体重建客户端） */
  let client = null;
  let clientKey = "";

  function clientFor(call) {
    const key = String((call && call.credential) || "");
    if (!client || clientKey !== key) {
      client = provJin10ClientCreate({ apiKey: key, transport: call.transport });
      clientKey = key;
    }
    return client;
  }

  const manifest = {
    id: "jin10",
    version: "2026.12",
    authType: "bearer",
    priority: PROV_DEFAULT_PRIORITY.jin10,
    attribution: "金十数据",
    admission: "APPROVED",   /* 2026-12-12 解禁：登记表 APPROVED、需凭据、默认关闭；自述与登记表保持一致。 */
    rateLimit: { kind: "daily-tool-quota", verified: false },
    cachePolicy: { persist: false, redistribute: false, strictest: true },
    capabilities: [
      { capability: "quote.latest", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "chart.intraday", instrumentIds: allIds, quality: "live", limits: { maxBodyBytes: 1024 * 1024, ranges: ["1h", "4h", "1d"] } },
      { capability: "calendar.economic", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
      { capability: "news.search", instrumentIds: null, quality: "live", limits: { maxBodyBytes: 1024 * 1024 } },
    ],
  };

  function symbolFor(instrumentId) {
    const ins = mktIsOwn(byId, instrumentId);
    return ins && ins.providerSymbols.jin10 ? ins.providerSymbols.jin10 : null;
  }

  function toQuote(id, d, nowMs) {
    const o = d == null ? {} : d;
    const price = provNum(o.close);
    if (price == null) throw mktErr("invalid_data", "jin10 quote: no close");
    /* 线上 time 是带秒与 +08:00 的 ISO（2026-12-12 实测）：能整体解析就整体解析，保住秒；
     * 旧形态「2026-12-04 15:30」仍走日期＋时分（不交给 Date.parse：它按本地时区解析，非东八区会偏移）。 */
    const timeText = String(o.time == null ? "" : o.time);
    const isoTs = /^\d{4}-\d\d-\d\dT/.test(timeText) ? Date.parse(timeText) : NaN;
    const ts = Number.isFinite(isoTs) ? isoTs : provParseBj(timeText.slice(0, 10), timeText.slice(11, 16));
    const bad = provCheckTimestamp(ts, nowMs, MKT_LIMITS.quoteMaxAgeMs);
    if (bad) throw bad;
    return provQuote({
      instrumentId: id,
      name: o.name == null ? null : String(o.name),
      price,
      change: provNum(o.ups_price),
      changePercent: provNum(o.ups_percent),
      open: provNum(o.open),
      high: provNum(o.high),
      low: provNum(o.low),
      previousClose: null,            // 上游无昨收字段：null，不由 change 反推
      volume: provNum(o.volume),
      providerTimestamp: ts,
    });
  }

  /* get_kline：time 是终点、往前取、降序返回；引擎归一为升序。count 合法域 1–100，
   * 自源内钳位；翻页按 100 根/页由服务层调度。 */
  function toPoints(d) {
    const rows = d && Array.isArray(d.klines) ? d.klines : [];
    if (!rows.length) throw mktErr("unavailable", "jin10 kline: empty", { detail: "empty-series" });
    const points = [];
    for (const r of rows) {
      const o = r == null ? {} : r;
      let ts = provNum(o.time);
      if (ts != null && ts < 1e12) ts = ts * 1000;   // 金十 time 秒级 → 引擎内部 ms
      ts = ts == null ? null : Math.floor(ts);
      const price = provNum(o.close);
      if (ts == null || price == null) continue;
      points.push({ timestamp: ts, price, volume: provNum(o.volume) });
    }
    points.sort((a, b) => a.timestamp - b.timestamp);
    return points;
  }

  function toEvents(rows) {
    const events = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const pubTime = String(o.pub_time == null ? "" : o.pub_time);
      const ts = pubTime ? provParseBj(pubTime.slice(0, 10), pubTime.slice(11, 16)) : null;
      const title = o.title == null ? null : String(o.title);
      const star = provNum(o.star);
      const affectTxt = o.affect_txt == null ? null : String(o.affect_txt);   // 上游方向文案：利多/利好 → bullish，利空 → bearish，其余不猜
      const affect = affectTxt === "利多" || affectTxt === "利好" ? "bullish"
        : (affectTxt === "利空" ? "bearish" : null);
      events.push({
        id: "jin10:" + provStableHash(pubTime + "|" + title),   // 上游无 id：稳定哈希
        sourceId: "jin10",
        scheduledAt: ts,
        timezone: "Asia/Shanghai",
        title,
        importance: star != null && star >= 1 && star <= 5 ? star : null,   // 金十 star 1–5 直通
        actual: o.actual == null ? null : String(o.actual),
        forecast: o.consensus == null ? null : String(o.consensus),
        previous: o.previous == null ? null : String(o.previous),
        unit: null,
        status: o.actual != null ? "released" : "scheduled",
        affect,
        updatedAt: null,
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { events, providerTimestamp: latest };
  }

  function toFlashItems(rows, keyword) {
    const items = [];
    let latest = null;
    for (const r of rows == null ? [] : rows) {
      const o = r == null ? {} : r;
      const time = String(o.time == null ? "" : o.time);
      let ts = Date.parse(time);
      if (!Number.isFinite(ts)) ts = provParseBj(time.slice(0, 10), time.slice(11, 16));
      if (!Number.isFinite(ts)) ts = null;
      const content = o.content == null ? "" : String(o.content);
      const title = o.title != null ? String(o.title) : (content.length > 60 ? content.slice(0, 60) : content);
      items.push({
        id: "jin10:" + provStableHash(time + "|" + content),
        providerId: "jin10",
        publishedAt: ts,               // 真实时间未知不伪造（null）
        title,
        summary: content,
        url: o.url != null && o.url !== "" ? String(o.url) : null,
        importance: provNum(o.star),
        tags: keyword != null ? ["search"] : [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    return { items, providerTimestamp: latest };
  }

  async function execute(request, call) {
    const cap = request.capability;
    const c = clientFor(call);
    const mapErr = (e) => {
      /* 第二层 Token 清洗（源适配器出口；与客户端出口相互独立） */
      if (e && typeof e.message === "string") {
        const key = String(call.credential || "");
        if (key && e.message.indexOf(key) >= 0) {
          try { e.message = e.message.split(key).join("sk-\u2026"); } catch (err) { /* 只读放弃 */ }
        }
      }
      if (e instanceof MarketError) {
        if (e.httpStatus === 401 || e.httpStatus === 403) return mktErr("auth", "jin10 认证失败：Token 无效或无权限", { httpStatus: e.httpStatus });
        if (provIsQuotaText(e.message)) return mktErr("quota", "jin10 额度用尽");
        return e;
      }
      if (e && e.code === "cancelled") return mktErr("cancelled");
      return mktErr("network", "jin10 " + cap + " request failed");
    };
    try {
      if (cap === "quote.latest") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        const d = await c.call("get_quote", { code }, call);
        const q = toQuote(id, d, call.now);
        return { quotes: [q], providerTimestamp: q.providerTimestamp };
      }
      if (cap === "chart.intraday") {
        const id = request.instrumentId;
        const code = symbolFor(id);
        if (!code) throw mktErr("unsupported", "jin10: no symbol for instrument");
        /* get_kline 的 count 合法域是 1–100（超出自源内钳位）；time 是终点、往前取、降序
         * 返回——引擎归一为升序并按 100 根/页翻页补齐（MC-PROV-13）。 */
        const want = request.params && request.params.points != null ? Math.max(1, Math.min(480, Math.floor(request.params.points))) : 240;
        let collected = [];
        let timeCursor;
        const maxPages = Math.min(5, Math.ceil(want / 100));
        for (let page = 0; page < maxPages; page++) {
          const args = page === 0 ? { code, count: Math.min(100, want) } : { code, count: 100, time: timeCursor };
          const d = await c.call("get_kline", args, call);
          const pagePoints = toPoints(d);
          for (const p of pagePoints) collected.push(p);
          collected.sort((a, b) => a.timestamp - b.timestamp);
          const deduped = [];
          const seen = Object.create(null);
          for (const p of collected) {
            if (seen[p.timestamp]) continue;
            seen[p.timestamp] = true;
            deduped.push(p);
          }
          collected = deduped;
          if (collected.length >= want) break;
          /* get_kline 的 time 参数是秒级终点：翻页游标 = 上一页最旧点（ms）换算秒 − 1 */
          timeCursor = Math.floor(collected[0].timestamp / 1000) - 1;
        }
        const points = collected.slice(-want);
        /* 时间守卫（provCheckIntradaySeries）：升序、不在未来；最新一点距今 ≤16 个自然日（序列没死）；
         * 返回窗口内最老一点不早于「最新 − 16 个自然日」。翻页并入的历史点不逐点卡年龄。 */
        const bad = provCheckIntradaySeries(collected, call.now, MKT_LIMITS.intradayDepthSpanMs, want);
        if (bad) throw bad;
        return { points, providerTimestamp: points.length ? points[points.length - 1].timestamp : null, warnings: [] };
      }
      if (cap === "calendar.economic") {
        const d = await c.call("list_calendar", {}, call);
        const out = toEvents(d);
        return { events: out.events, providerTimestamp: out.providerTimestamp };
      }
      if (cap === "news.feed") {
        const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : null;
        const d = await c.call("list_flash", cur ? { cursor: cur } : {}, call);
        const o = d == null ? {} : d;
        const out = toFlashItems(Array.isArray(o.items) ? o.items : [], null);
        return {
          items: out.items,
          cursor: o.next_cursor != null && o.next_cursor !== "" ? String(o.next_cursor) : null,
          hasMore: !!(o.has_more),
          providerTimestamp: out.providerTimestamp,
        };
      }
      if (cap === "news.search") {
        const kw = request.params && request.params.keyword != null ? String(request.params.keyword) : "";
        if (!kw) throw mktErr("invalid_data", "jin10 search: empty keyword");
        const d = await c.call("search_flash", { keyword: kw }, call);
        const rows = Array.isArray(d) ? d : (d && Array.isArray(d.items) ? d.items : []);
        const out = toFlashItems(rows, kw);
        return { items: out.items, cursor: null, hasMore: false, providerTimestamp: out.providerTimestamp };
      }
      throw mktErr("unsupported", "jin10: capability not declared");
    } catch (e) {
      throw mapErr(e);
    }
  }

  return {
    id: "jin10",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor,
    execute,
  };
}
