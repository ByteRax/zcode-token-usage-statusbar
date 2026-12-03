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
