/* 03-fetch.cjs（D）——受限下载传输。合同 §8：Node https.get + 自定义 lookup（解析全部地址 →
 * 逐个过 isPublicIp → 只回合规地址给连接，防 DNS 重绑定），TLS 校验默认开，手动重定向 ≤3 跳
 * 且每跳重验主机/路径/解析；总时限 20s、空闲 30s；流式累计超限即断；请求头只许固定 UA 与
 * petdex 资产的常量 Referer；不走系统代理（fail-closed；本机 TUN 的 fake-ip 段 198.18.0.0/15
 * 单独放行，见 petIsFakeIpV4）。路由白名单由服务层（06）构造传入，
 * 本分片只做校验。零依赖 Node 内置；transport / lookupImpl 可注入打桩（测试零联网）。
 * 依赖 00-parse 的 petErr。 */
const petHttps = require("https");
const petDns = require("dns");
const petNet = require("net");

const PET_FETCH_LIMITS = {
  totalMs: 20000,
  idleMs: 30000,
  maxHops: 3,
  urlMax: 512,
  manifestBytes: 256 * 1024,
  scriptBytes: 2 * 1024 * 1024,
  atlasBytes: 16 * 1024 * 1024,
  zipBytes: 20 * 1024 * 1024,   // codex-pet-share：单 ZIP 含 manifest+atlas（store 压缩=两者之和+开销）
};
const PET_FETCH_UA = "zcode-token-usage-statusbar-pet-library";
const PETDEX_REFERER = "https://petdex.dev/";
/* transport 拒绝里允许原样上抛的既有 petErr code（其余非 petErr 归 network / cancelled） */
const PET_FETCH_ERR_CODES = {};
["network", "timeout", "http_error", "too_large", "redirect_rejected", "cancelled", "unsupported_host",
  "unsafe_url"].forEach(function (c) { PET_FETCH_ERR_CODES[c] = true; });

function petFetchLimitBytes(kind) {
  if (kind === "manifest") return PET_FETCH_LIMITS.manifestBytes;
  if (kind === "script") return PET_FETCH_LIMITS.scriptBytes;
  if (kind === "atlas") return PET_FETCH_LIMITS.atlasBytes;
  if (kind === "zip") return PET_FETCH_LIMITS.zipBytes;
  return 0;
}

/* ---------- IP 分类 ---------- */

function petIpParseV4(str) {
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
function petIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = petIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + (((v4[0] << 8) | v4[1]).toString(16)) + ":" + (((v4[2] << 8) | v4[3]).toString(16));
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

function petIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + 192.0.2/24 TEST-NET
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；一切保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。 */
function petIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = petIpParseV4(ip);
  if (v4) return petIpV4Public(v4);
  const w = petIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [ (w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255 ];
  /* IPv6：白名单 2000::/3（全球单播）再排除 IANA 特殊用途段；IPv4 嵌入形只认两种前缀逐字相等的形态
   * （v4-mapped ::ffff:0:0/96、NAT64 64:ff9b::/96），且只认尾 32 位为公网。此前是黑名单式，漏放行一批非公网段
   * （第一轮审查 J-R1-MAIN-08）；第二轮 J-R2-MAIN-01 又指出前 6 个字必须逐字校验：只看第 6 字 = 0xFFFF 会把
   * fe80::ffff:x / fc00::ffff:x / ff02::ffff:x 这类尾 32 位像公网 IPv4 的链路本地、ULA、组播全部放行，
   * RFC 2765 SIIT ::ffff:0:0:0/96 也不是公网地址。 */
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||   // ::ffff:0:0/96
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);                     // 64:ff9b::/96
  if (v4Embedded) return petIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;                                   // 只认 2000::/3
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;                      // 2001::/23 IETF 保留（Teredo / benchmarking / ORCHID）
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;                            // 2001:db8::/32 文档
  if (w[0] === 0x2002) return false;                                              // 2002::/16 6to4（内嵌 IPv4 不可信）
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;                      // 3fff::/20 文档
  return true;
}

/* ---------- URL 路由校验 ---------- */

/* route = { hosts: [hostname...], pathRe: RegExp }；isRedirect=true 时违规统一 redirect_rejected。 */
/* 原始字符串预检（绝对 URL 与重定向 Location 共用）：new URL() 会把 /a/../b 归一成 /b、把 :443 抹掉、
 * 把 %2e 当成 .，归一化之后再查就全查不出来（第一轮审查 J-R1-MAIN-09；第二轮 J-R2-MAIN-04 指出重定向的
 * Location 同样必须先查原始串）。返回 detail，干净则返回 null。与 00-parse.petParseHttpsUrl 同口径。 */
function petRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit port";   // 绝对与协议相对（//）形态都查显式端口（J-R2F-02）
  return null;
}

function petAssertAllowedUrl(raw, route, isRedirect) {
  const code = isRedirect ? "redirect_rejected" : "unsafe_url";
  const bad = (detail) => petErr(code, detail);
  if (typeof raw !== "string" || !raw) throw bad("empty");
  if (raw.length > PET_FETCH_LIMITS.urlMax) throw bad("too long");
  const problem = petRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("parse"); }
  if (u.protocol !== "https:") throw bad("protocol");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (petNet.isIP(host)) throw bad("ip literal");
  const allowed = route && Array.isArray(route.hosts) && route.hosts.indexOf(host) >= 0;
  if (!allowed) throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "host " + host.slice(0, 60));
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot segment");
  }
  if (route.pathRe && !route.pathRe.test(u.pathname)) {
    throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "path");
  }
  return u;
}

/* ---------- DNS 守卫：解析结果与连接地址绑定 ---------- */

/* fake-ip 兼容（v554 隔离实例真机验收发现）：Clash / Mihomo / sing-box 等本机 TUN 代理的 fake-ip 模式下，
 * 系统解析器把**一切**域名都解析到 198.18.0.0/15（RFC 2544 基准测试段，公网不可路由），连接由本机
 * TUN 设备按域名截走。严格按 isPublicIp 判，会让这类网络环境下画廊安装必然失败（EPETDNS）。
 * 这里只对这一个段放行：它不是任何内网编址，普通网络下连过去也没有服务可达；端到端安全性仍由
 * TLS 主机名校验保证（握手不过就不会发出任何请求）。其余私网 / 回环 / 链路本地 / 组播 / 其它
 * 保留段照旧拒绝；解析结果里混进任何其它非公网地址也整条拒绝。isPublicIp 本身保持严格。 */
function petIsFakeIpV4(addr) {
  const v4 = petIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

function petMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || petDns.lookup;
  return function petGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EPETDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!petIsPublicIp(addr) && !petIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked " + String(addr || "?").slice(0, 40));
          e.code = "EPETDNS";
          cb(e);
          return;
        }
      }
      /* 按调用方要的形状回：Node ≥20 的 autoSelectFamily 默认开，net 连接时带 all:true 来要整个数组
       * （只回单个地址会得到 ERR_INVALID_IP_ADDRESS，v554 真机验收发现）；旧的二元形状照旧支持。 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EPETDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

/* ---------- 默认单跳传输（Node https） ---------- */

function petHttpsTransport(urlStr, reqOpts) {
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
      req = petHttps.get(u, { headers: reqOpts.headers, lookup: reqOpts.lookup, agent: false }, (res) => {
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
    req.setTimeout(reqOpts.idleMs || PET_FETCH_LIMITS.idleMs, () => {
      req.destroy(petErr("timeout", "idle socket"));
    });
    if (reqOpts.signal) {
      onAbort = () => { try { req.destroy(petErr("cancelled")); } catch (e) { /* 已毁 */ } };
      if (reqOpts.signal.aborted) onAbort();
      else reqOpts.signal.addEventListener("abort", onAbort);
    }
  });
}

/* 读响应体：流式累计上限、空闲喂狗、signal 检查。 */
function petReadBody(res, limitBytes, onProgress, bumpIdle, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
    const declared = Number.isSafeInteger(declaredRaw) && declaredRaw > 0 ? declaredRaw : null;
    const stream = res.stream;
    let onAbort = null;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      if (onAbort && signal && typeof signal.removeEventListener === "function") {
        try { signal.removeEventListener("abort", onAbort); } catch (e0) { /* ignore */ }
      }
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    if (signal) {
      onAbort = () => { finish(petErr("cancelled")); };
      if (signal.aborted) { onAbort(); return; }
      if (typeof signal.addEventListener === "function") {
        try { signal.addEventListener("abort", onAbort); } catch (e1) { /* ignore */ }
      }
    }
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(petErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(petErr("too_large", "stream")); return; }
      chunks.push(c);
      if (typeof onProgress === "function") { try { onProgress(received, declared); } catch (e) { /* 进度回调自吞 */ } }
      bumpIdle();
    });
    stream.on("end", () => {
      if (done) return;
      if (declared && received !== declared) finish(petErr("network", "incomplete"));
      else finish(null, Buffer.concat(chunks));
    });
    stream.on("aborted", () => finish(petErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(petErr("network", "closed before end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EPETDNS" ? petErr("network", "dns policy") : petErr("network", e && e.code ? e.code : "read"));
    });
  });
}

/* 有界下载：fetchBounded(url, {route, limitBytes, signal?, onProgress?, transport?, lookupImpl?,
 * maxHops?, totalMs?, idleMs?, referer?}) → Promise<{bytes, finalUrl, hops}>。
 * 每跳 assertAllowedUrl + transport 内每跳 guardedLookup；301/302/303/307/308 手动跟随 ≤maxHops。 */
function petFetchBounded(urlStr, opts) {
  opts = opts || {};
  const transport = opts.transport || petHttpsTransport;
  const maxHops = opts.maxHops != null ? opts.maxHops : PET_FETCH_LIMITS.maxHops;
  const totalMs = opts.totalMs != null ? opts.totalMs : PET_FETCH_LIMITS.totalMs;
  const idleMs = opts.idleMs != null ? opts.idleMs : PET_FETCH_LIMITS.idleMs;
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
    totalTimer = setTimeout(() => fail(petErr("timeout", "total")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(petErr("timeout", "idle")), idleMs);
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    (async () => {
      try {
        let current = String(urlStr || "");
        const hops = [];
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw petErr("cancelled");
          const u = petAssertAllowedUrl(current, opts.route, hop > 0);
          hops.push(u.href);
          if (hop > maxHops) throw petErr("redirect_rejected", "too many redirects");
          bumpIdle();
          const headers = { "User-Agent": PET_FETCH_UA };
          if (opts.referer) headers["Referer"] = opts.referer;
          let res;
          try {
            res = await transport(u.href, {
              headers,
              lookup: petMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal,
              idleMs,
            });
          } catch (e) {
            /* transport 拒绝：petErr 原样上抛；cancelled（signal/destroy 语义）优先；其余归 network */
            if (e && typeof e.code === "string" && Object.prototype.hasOwnProperty.call(PET_FETCH_ERR_CODES, e.code)) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted)) throw petErr("cancelled");
            throw petErr("network", e && e.code ? String(e.code).slice(0, 40) : "transport");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && res.headers.location;
            if (!loc) throw petErr("http_error", "redirect without location");
            if (hop === maxHops) throw petErr("redirect_rejected", "too many redirects");
            const locRaw = String(loc);
            const locProblem = petRawUrlProblem(locRaw);   // 先查原始 Location，再做 URL 归一化（J-R2-MAIN-04）
            if (locProblem) throw petErr("redirect_rejected", locProblem);
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw petErr("redirect_rejected", "bad location"); }
            continue;
          }
          if (status !== 200) {
            const e = petErr("http_error", "status " + status);
            e.httpStatus = status;
            throw e;
          }
          const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > opts.limitBytes) {
            throw petErr("too_large", "content-length");
          }
          bumpIdle();
          const bytes = await petReadBody(res, opts.limitBytes, opts.onProgress, bumpIdle, opts.signal);
          settled = true;
          if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          abortCurrent = null;
          resolve({ bytes, finalUrl: hops[hops.length - 1], hops });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
