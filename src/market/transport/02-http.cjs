/* transport/02-http.cjs —— 受控单跳传输与有界请求。
 * 单跳：Node https + 守卫 lookup（直连时钉住已校验地址）、agent:false、TLS 校验不关闭。
 * 有界请求：每跳重验白名单；301/302/303/307/308 手动跟随 ≤maxHops 跳；303（及 POST 的
 * 301/302）转 GET 丢 body；重定向之后的跳一律剥离凭据类请求头；deadline = min(5000,
 * call.deadlineMs)（MC-XPORT-05）；429 采集 Retry-After（MC-XPORT-06）；响应体流式
 * 累计超限即断（too_large detail）；定时器结算后一律 clearTimeout + unref。
 * D13：A 不自建代理；opts.proxy（{host,port}）存在时走 CONNECT 隧道，目标守卫不放松
 * （隧道靠专属 agent 的 createConnection 接进 https.request——agent:false 不认 options.createConnection）。 */
"use strict";

const mktHttps = require("node:https");
const mktDns = require("node:dns");
const mktNet = require("node:net");
const mktTls = require("node:tls");

function mktNetIsIP(s) { return mktNet.isIP(s); }
function mktDnsLookup(host, opts, cb) { return mktDns.lookup(host, opts, cb); }

/* CONNECT 隧道（D13）：向代理发 CONNECT host:port，拿到 200 后把 socket 交给 TLS。
 * 只在显式传入 opts.proxy 时启用；代理地址不守卫（用户显式配置的出口），目标地址守卫照常。 */
function mktConnectViaProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = mktNet.connect({ host: proxy.host, port: proxy.port });
    let done = false;
    const finish = (err, sock) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { socket.destroy(); } catch (e) { /* 已毁 */ } reject(err); return; }
      resolve(sock);
    };
    const timer = setTimeout(() => finish(mktErr("timeout", "proxy connect")), timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    socket.setTimeout(timeoutMs == null ? MKT_LIMITS.requestMs : timeoutMs, () => finish(mktErr("timeout", "proxy connect")));
    socket.once("error", (e) => finish(mktErr("network", "proxy error")));
    socket.once("connect", () => {
      socket.write("CONNECT " + host + ":" + port + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\n\r\n");
    });
    let head = "";
    const onData = (chunk) => {
      head += chunk.toString("latin1");
      const idx = head.indexOf("\r\n\r\n");
      if (idx < 0) return;
      socket.removeListener("data", onData);
      const statusOk = /^HTTP\/1\.[01] 200\b/.test(head);
      const rest = head.slice(idx + 4);
      if (!statusOk) { finish(mktErr("network", "proxy refused")); return; }
      socket.setTimeout(0);
      socket.pause();
      if (rest.length) socket.unshift(Buffer.from(rest, "latin1"));
      finish(null, socket);
    };
    socket.on("data", onData);
  });
}

/* 默认单跳传输：→ {statusCode, headers, stream, abort} */
function mktHttpsRequest(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal */ }
      }
    };
    try {
      const u = new URL(urlStr);
      const headers = Object.assign({}, reqOpts.headers);
      /* V4：缺省自报身份 UA（调用方未给才补）。Node 默认不发 UA，而准入采样与线格式实测都是带 UA 做的——
         引擎发出去的请求必须与实测条件一致，否则等于启用未经验证的请求形态。 */
      if (reqOpts.headers == null || typeof reqOpts.headers !== "object" ||
          !Object.keys(reqOpts.headers).some((k) => String(k).toLowerCase() === "user-agent")) {
        headers["User-Agent"] = MKT_USER_AGENT;
      }
      if (reqOpts.body != null && headers["Content-Length"] == null) {
        headers["Content-Length"] = String(Buffer.byteLength(reqOpts.body));
      }
      const options = {
        method: reqOpts.method || "GET",
        headers,
        lookup: reqOpts.lookup,
        agent: false,   // 不复用连接：免代理环境变量、单请求自灭
      };
      const issue = (createConnection) => {
        if (createConnection) {
          // agent:false 时 Node 不看 options.createConnection（实测调用 0 次）：请求会绕开代理直连，隧道 socket
          // 被晾着直到超时。要让这一跳走 CONNECT 隧道，只能给它一个 createConnection 返回 TLS 套接字的专属 agent。
          const agent = new mktHttps.Agent({ keepAlive: false });
          agent.createConnection = createConnection;
          options.agent = agent;
        }
        req = mktHttps.request(u, options, (res) => {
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
        req.on("error", (e) => {
          if (settled) return;
          settled = true;
          cleanupSignal();
          reject(e);
        });
        req.setTimeout(reqOpts.idleMs || MKT_LIMITS.idleMs, () => {
          req.destroy(mktErr("timeout", "idle socket"));
        });
        if (reqOpts.signal) {
          onAbort = () => { try { req.destroy(mktErr("cancelled")); } catch (e) { /* 已毁 */ } };
          if (reqOpts.signal.aborted) onAbort();
          else reqOpts.signal.addEventListener("abort", onAbort);
        }
        if (reqOpts.body != null) req.end(String(reqOpts.body));
        else req.end();
      };
      if (reqOpts.proxy && reqOpts.proxy.host) {
        const proxy = reqOpts.proxy;
        mktConnectViaProxy(proxy, u.hostname, Number(u.port) || 443, reqOpts.idleMs || MKT_LIMITS.idleMs)
          .then((socket) => {
            issue(() => mktTls.connect({ socket, servername: u.hostname, rejectUnauthorized: true }));
          })
          .catch((e) => {
            if (settled) return;
            settled = true;
            cleanupSignal();
            reject(e);
          });
        return;
      }
      issue(null);
    } catch (e) { reject(e); return; }
  });
}

/* 读响应体：流式累计上限、signal 检查；超限断开（network + detail="too_large"）。 */
function mktReadBody(res, limitBytes, signal) {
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
      if (received > limitBytes) { finish(mktErr("network", "body over limit", { detail: "too_large" })); return; }
      chunks.push(c);
    });
    stream.on("end", () => { if (!done) finish(null, Buffer.concat(chunks)); });
    stream.on("aborted", () => finish(mktErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(mktErr("network", "closed-before-end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EMKTDNS" ? mktErr("network", "dns policy", { detail: "private-address" }) : mktErr("network", "read error"));
    });
  });
}

/* Retry-After 头解析：秒数或 HTTP 日期 → 相对毫秒；缺失/非法 → null。 */
function mktParseRetryAfterMs(value, nowMs) {
  if (value == null) return null;
  const s = String(value).trim();
  if (/^\d{1,6}$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isFinite(t)) return Math.max(0, t - (nowMs == null ? Date.now() : nowMs));
  return null;
}

/* 有界请求：mktFetchBounded(url, {method?, headers?, body?, limitBytes?, maxHops?, idleMs?}, call)。
 * call = {signal?, deadlineMs?, beforeHttp?}；单请求总时限 = min(MKT_LIMITS.requestMs, call.deadlineMs)。
 * beforeHttp（ADR D22，2026-12-06）：每次真实 HTTP（含重定向跳、数据源内部翻页、协议握手请求）
 * 发起前调用一次；返回 false 则该 HTTP 不发起，按 budget 拒绝——本地日预算在 transport 层逐
 * HTTP 计数（检查+占用同一段同步代码，无跨 await 窗口）。
 * 401/403 → auth；429 → rate_limit（带 retryAfterMs/retryAt）；其余非 2xx → http。
 * 策略拒绝（白名单外/私网/重定向被拒/超限）→ network + 脱敏 detail。 */
function mktFetchBounded(urlStr, opts, call) {
  opts = opts || {};
  const call_ = call == null ? {} : call;
  const transport = opts.transport || mktHttpsRequest;
  const maxHops = opts.maxHops != null ? opts.maxHops : MKT_LIMITS.maxHops;
  const idleMs = opts.idleMs != null ? opts.idleMs : MKT_LIMITS.idleMs;
  const limitBytes = opts.limitBytes || MKT_LIMITS.maxBodyBytes;
  const proxy = opts.proxy || null;
  const totalMs = Math.min(MKT_LIMITS.requestMs, call_.deadlineMs != null ? Math.max(1, call_.deadlineMs) : MKT_LIMITS.requestMs);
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
    const clearTimers = () => {
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(mktErr("timeout", "idle")), Math.min(idleMs, totalMs));
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    totalTimer = setTimeout(() => fail(mktErr("timeout", "request deadline")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    (async () => {
      try {
        let current = String(urlStr || "");
        let hopMethod = opts.method || "GET";
        let hopHeaders = opts.headers || {};
        let hopBody = opts.body;
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw mktErr("cancelled");
          if (call_.signal && call_.signal.aborted) throw mktErr("cancelled");
          const u = mktAssertAllowedUrl(current, hop > 0);
          if (hop > maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
          /* 逐 HTTP 预算闸（ADR D22）：URL 校验通过、即将发起前检查+占用；被拒则本跳不发。 */
          if (typeof call_.beforeHttp === "function" && !call_.beforeHttp()) {
            throw mktErr("budget", "local daily budget reached");
          }
          bumpIdle();
          let res;
          try {
            res = await transport(u.href, {
              method: hopMethod,
              headers: hopHeaders,
              body: hopBody,
              lookup: mktMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal || call_.signal,
              idleMs: Math.min(idleMs, totalMs),
              proxy,
            });
          } catch (e) {
            if (e instanceof MarketError) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted) || (call_.signal && call_.signal.aborted)) {
              throw mktErr("cancelled");
            }
            throw mktErr("network", "transport error");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && (res.headers.location != null ? res.headers.location : null);
            if (!loc) throw mktErr("http", "redirect without location", { httpStatus: status });
            if (hop === maxHops) throw mktErr("network", "too many redirects", { detail: "redirect-rejected:hops" });
            const locRaw = String(loc);
            const locProblem = mktRawUrlProblem(locRaw);
            if (locProblem) throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:" + locProblem });
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw mktErr("network", "redirect rejected", { detail: "redirect-rejected:bad-location" }); }
            /* RFC 7231：303 一律转 GET 并丢 body；301/302 惯例上对 POST 同样转 GET（307/308 保持原样） */
            if (status === 303 || ((status === 301 || status === 302) && hopMethod === "POST")) {
              hopMethod = "GET";
              hopBody = null;
            }
            /* 重定向之后一律不带凭据类请求头（无论目标是否同主机）。V4 改白名单：只保留无凭据的通用头——
               x-api-key / X-Finnhub-Token / x-cg-demo-api-key 这类自定义凭据头靠逐个列黑名单迟早漏一个；
               Referer 等站点标识头一并丢（跳到别的源就不该再冒充原站引用）。 */
            if (hopHeaders && typeof hopHeaders === "object") {
              const stripped = {};
              for (const k of Object.keys(hopHeaders)) {
                if (!MKT_REDIRECT_SAFE_HEADERS.test(k)) continue;
                stripped[k] = hopHeaders[k];
              }
              hopHeaders = stripped;
            }
            continue;
          }
          if (status === 401 || status === 403) {
            throw mktErr("auth", "upstream rejected credentials", { httpStatus: status });
          }
          if (status === 429) {
            const wait = mktParseRetryAfterMs(res.headers && res.headers["retry-after"], Date.now());
            const err = mktErr("rate_limit", "rate limited", { httpStatus: 429 });
            if (wait != null) {
              err.retryAfterMs = wait;
              err.retryAt = Date.now() + wait;
            }
            throw err;
          }
          if (!(status >= 200 && status < 300)) {
            throw mktErr("http", "upstream status", { httpStatus: status });
          }
          const declaredRaw = Number(res.headers && (res.headers["content-length"] != null ? res.headers["content-length"] : 0));
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > limitBytes) {
            throw mktErr("network", "body over limit", { detail: "too_large" });
          }
          bumpIdle();
          const bytes = await mktReadBody(res, limitBytes, opts.signal || call_.signal);
          settled = true;
          clearTimers();
          abortCurrent = null;
          resolve({ statusCode: status, headers: res.headers || {}, bytes });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
