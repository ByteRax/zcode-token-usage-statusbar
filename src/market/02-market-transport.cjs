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
