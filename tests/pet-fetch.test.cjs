/* pet-fetch.test.cjs（D）——03-fetch.cjs：IP 分类、URL 路由校验、DNS 守卫、有界下载
 * （transport/lookup 全注入，零真实联网——合同 §11.7 与 install-release.md「默认回归不得联网」）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { PassThrough } = require("stream");
const { getEventListeners } = require("node:events");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary({ slices: ["00-parse.cjs", "03-fetch.cjs"] });
const isPublicIp = pet.petIsPublicIp;
const assertAllowedUrl = pet.petAssertAllowedUrl;
const makeGuardedLookup = pet.petMakeGuardedLookup;
const fetchBounded = pet.petFetchBounded;
const LIMITS = pet.PET_FETCH_LIMITS;

const ROUTE = { hosts: ["raw.githubusercontent.com"], pathRe: /^\/legeling\/awesome-codex-pet\/main\/pets\/[a-z0-9-]+\/pet\.json$/ };
const URL_OK = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/cutepet--alice/pet.json";

function codeOf(fn) {
  try { fn(); } catch (e) { return e && e.code; }
  return null;
}

async function codeOfAsync(fn) {
  try { await fn(); } catch (e) { return e && e.code; }
  return null;
}

/* transport 桩：urlMap[absoluteUrl] → {statusCode, headers?, body?, hang?, onAbort?} */
function stubTransport(urlMap, calls) {
  return async function (url, opts) {
    if (calls) calls.push(url);
    const spec = urlMap[url];
    if (!spec) throw new Error("stub: unexpected url " + url);
    if (spec.hang) {
      return new Promise((resolve, reject) => {
        const on = () => reject(Object.assign(new Error("stub aborted"), { code: "cancelled" }));
        if (opts.signal && opts.signal.aborted) return on();
        opts.signal.addEventListener("abort", on);
      });
    }
    const stream = new PassThrough();
    Promise.resolve().then(() => {
      if (spec.body !== undefined) stream.end(spec.body);
    });
    return {
      statusCode: spec.statusCode || 200,
      headers: spec.headers || {},
      stream,
      abort: () => stream.destroy(),
    };
  };
}

test("petIsPublicIp rejects private/loopback/link-local/reserved/mapped addresses", () => {
  const bad = [
    "127.0.0.1", "10.0.0.9", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.1.1",
    "0.0.0.0", "100.64.0.1", "100.127.255.1", "198.18.0.1", "198.19.255.1", "240.1.2.3",
    "255.255.255.255", "224.0.0.1", "192.0.0.1", "192.0.2.9", "198.51.100.9", "203.0.113.9",
    "::", "::1", "fc00::1", "fd12::1", "fe80::1", "feb0::1", "ff02::1", "2001:db8::9",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "0:0:0:0:0:0:0:1",
    "", "not-an-ip", "::ffff:999.1.1.1",
  ];
  for (const ip of bad) assert.strictEqual(isPublicIp(ip), false, "expect private: " + ip);
});

test("petIsPublicIp accepts public addresses", () => {
  const good = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"];
  for (const ip of good) assert.strictEqual(isPublicIp(ip), true, "expect public: " + ip);
});

test("assertAllowedUrl accepts whitelisted https route and rejects everything else", () => {
  assert.strictEqual(assertAllowedUrl(URL_OK, ROUTE, false).hostname, "raw.githubusercontent.com");
  const cases = [
    ["http://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsafe_url"],
    ["https://user:pass@raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com:8443/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsafe_url"],
    ["https://evil.example.com/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsupported_host"],
    ["https://127.0.0.1/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com\\evil/", "unsafe_url"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/%2e%2e/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/..%2fpet.json", "unsafe_url"],
    // 明文点段与编码点段都在**原始串**预检里拦为 unsafe_url（第一轮审查 J-R1-MAIN-09：new URL() 会把
    // /a/../b 折叠成 /b，归一化之后再查就查不出来；此前靠折叠后 pathRe 不匹配才拒，码是 unsupported_host）
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/a/../pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/a/%2e/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/x/pet.json#frag", "unsafe_url"],
    ["https://raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/x/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com/other/repo/main/pets/x/pet.json", "unsupported_host"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/" + "x".repeat(600) + "/pet.json", "unsafe_url"],
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/a\nb/pet.json", "unsafe_url"],
  ];
  for (const [url, code] of cases) assert.strictEqual(codeOf(() => assertAllowedUrl(url, ROUTE, false)), code, url);
});

test("redirect violations use redirect_rejected even when root cause is host/path", () => {
  assert.strictEqual(codeOf(() => assertAllowedUrl("https://evil.example.com/x", ROUTE, true)), "redirect_rejected");
  assert.strictEqual(codeOf(() => assertAllowedUrl("https://raw.githubusercontent.com/other/path", ROUTE, true)), "redirect_rejected");
});

test("guarded lookup admits only the fake-ip range 198.18.0.0/15 (local TUN proxies); neighbors, IPv6 ULA and mixed results stay blocked", async () => {
  /* v554 真机验收：fake-ip 模式下系统解析器把一切域名解析到 198.18.x.x，严格公网判定会让画廊安装必然失败。
   * 只放行这一个段；isPublicIp 本身保持严格（上面的私网用例表里 198.18.0.1 / 198.19.255.1 仍判非公网）。 */
  assert.strictEqual(isPublicIp("198.18.4.116"), false, "predicate itself stays strict");
  const run = (addrs) => new Promise((resolve) => makeGuardedLookup((host, opts, cb) => cb(null, addrs))("example.com", {}, (err, addr) => resolve({ err, addr })));
  for (const ok of ["198.18.0.1", "198.18.4.116", "198.19.255.254"]) {
    const r = await run([{ address: ok, family: 4 }]);
    assert.strictEqual(r.err, null, "fake-ip admitted: " + ok);
    assert.strictEqual(r.addr, ok);
  }
  for (const bad of ["198.51.100.9", "100.64.0.1", "203.0.113.9", "fc00::1", "::ffff:10.0.0.1", "::1"]) {
    assert.strictEqual(isPublicIp(bad), false, "fixture really is non-public: " + bad);
    const fam = bad.indexOf(":") >= 0 ? 6 : 4;
    const r = await run([{ address: bad, family: fam }]);
    assert.strictEqual(r.err && r.err.code, "EPETDNS", "still blocked: " + bad);
  }
  const mixed = await run([{ address: "198.18.0.30", family: 4 }, { address: "10.0.0.1", family: 4 }]);
  assert.strictEqual(mixed.err && mixed.err.code, "EPETDNS", "a fake-ip answer mixed with a private address is rejected as a whole");
});

test("guarded lookup answers in the shape the caller asked for (all:true array for autoSelectFamily, 2-tuple otherwise)", async () => {
  /* v554 真机验收：Node ≥20 默认 autoSelectFamily，net 连接时带 all:true 要数组；只回单个地址会 ERR_INVALID_IP_ADDRESS。 */
  const impl = (host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }]);
  const all = await new Promise((resolve) => makeGuardedLookup(impl)("example.com", { all: true }, (err, list) => resolve({ err, list })));
  assert.strictEqual(all.err, null);
  assert.deepStrictEqual(all.list, [{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 }]);
  const one = await new Promise((resolve) => makeGuardedLookup(impl)("example.com", {}, (err, addr, fam) => resolve({ err, addr, fam })));
  assert.deepStrictEqual(one, { err: null, addr: "93.184.216.34", fam: 4 });
  const noOpts = await new Promise((resolve) => makeGuardedLookup(impl)("example.com", (err, addr) => resolve({ err, addr })));
  assert.deepStrictEqual(noOpts, { err: null, addr: "93.184.216.34" });
  const garbage = await new Promise((resolve) => makeGuardedLookup((h, o, cb) => cb(null, [{}, null]))("example.com", { all: true }, (err) => resolve(err)));
  assert.strictEqual(garbage && garbage.code, "EPETDNS", "entries without an address are not handed to the connector");
});

test("guarded lookup binds connection to a fully public resolution", async () => {
  const good = makeGuardedLookup((host, opts, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]));
  await new Promise((resolve) => good("example.com", {}, (err, addr, family) => {
    assert.strictEqual(err, null);
    assert.strictEqual(addr, "93.184.216.34");
    resolve();
  }));
  const privateResult = makeGuardedLookup((host, opts, cb) => cb(null, [{ address: "10.0.0.1", family: 4 }]));
  await new Promise((resolve) => privateResult("example.com", {}, (err) => {
    assert.strictEqual(err && err.code, "EPETDNS");
    resolve();
  }));
  const mixed = makeGuardedLookup((host, opts, cb) => cb(null, [{ address: "8.8.8.8", family: 4 }, { address: "192.168.0.1", family: 4 }]));
  await new Promise((resolve) => mixed("example.com", {}, (err) => {
    assert.strictEqual(err && err.code, "EPETDNS");
    resolve();
  }));
  const dnsFail = makeGuardedLookup((host, opts, cb) => cb(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" })));
  await new Promise((resolve) => dnsFail("example.com", {}, (err) => {
    assert.ok(err && err.code === "ENOTFOUND");
    resolve();
  }));
  const empty = makeGuardedLookup((host, opts, cb) => cb(null, []));
  await new Promise((resolve) => empty("example.com", {}, (err) => {
    assert.strictEqual(err && err.code, "EPETDNS");
    resolve();
  }));
});

test("fetchBounded returns bounded bytes with hop trail", async () => {
  const calls = [];
  const res = await fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, transport: stubTransport({ [URL_OK]: { body: Buffer.from("hello pet") } }, calls),
  });
  assert.strictEqual(res.bytes.toString(), "hello pet");
  assert.deepStrictEqual(res.hops, [URL_OK]);
  assert.strictEqual(res.finalUrl, URL_OK);
  assert.strictEqual(calls.length, 1);
});

test("fetchBounded follows whitelisted redirects up to 3 hops", async () => {
  const u2 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/b/pet.json";
  const u3 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/c/pet.json";
  const map = {
    [URL_OK]: { statusCode: 302, headers: { location: u2 } },
    [u2]: { statusCode: 302, headers: { location: u3 } },
    [u3]: { body: Buffer.from("third") },
  };
  const res = await fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport: stubTransport(map) });
  assert.strictEqual(res.bytes.toString(), "third");
  assert.strictEqual(res.hops.length, 3);
});

test("fetchBounded rejects redirect outside whitelist and hop overflow", async () => {
  const evil = "https://evil.example.com/x";
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, transport: stubTransport({ [URL_OK]: { statusCode: 301, headers: { location: evil } } }),
  })), "redirect_rejected");
  const u2 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/b/pet.json";
  const u3 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/c/pet.json";
  const u4 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/d/pet.json";
  const u5 = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/e/pet.json";
  const chain = {
    [URL_OK]: { statusCode: 302, headers: { location: u2 } },
    [u2]: { statusCode: 302, headers: { location: u3 } },
    [u3]: { statusCode: 302, headers: { location: u4 } },
    [u4]: { statusCode: 302, headers: { location: u5 } },
    [u5]: { body: Buffer.from("never") },
  };
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport: stubTransport(chain) })), "redirect_rejected");
});

test("fetchBounded maps http status and missing location", async () => {
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, transport: stubTransport({ [URL_OK]: { statusCode: 404 } }),
  })), "http_error");
  try {
    await fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport: stubTransport({ [URL_OK]: { statusCode: 404 } }) });
  } catch (e) {
    assert.strictEqual(e.httpStatus, 404);
  }
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, transport: stubTransport({ [URL_OK]: { statusCode: 302 } }),
  })), "http_error");
});

test("fetchBounded enforces content-length precheck and stream ceiling", async () => {
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 16,
    transport: stubTransport({ [URL_OK]: { headers: { "content-length": "64" }, body: Buffer.alloc(64, 1) } }),
  })), "too_large");
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 16,
    transport: stubTransport({ [URL_OK]: { body: Buffer.alloc(64, 1) } }),
  })), "too_large");
});

test("fetchBounded reports progress and enforces total timeout", async () => {
  const seen = [];
  const res = await fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024,
    transport: stubTransport({ [URL_OK]: { body: Buffer.alloc(10, 3) } }),
    onProgress: (received, total) => seen.push([received, total]),
  });
  assert.ok(seen.length >= 1 && seen[seen.length - 1][0] === 10);
  assert.strictEqual(seen[0][1], null);   // 未声明 content-length → total null
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, totalMs: 15,
    transport: async () => new Promise(() => { }),   // 永不返回
  })), "timeout");
});

test("fetchBounded maps pre-aborted signal and transport rejections", async () => {
  const ctl = new AbortController();
  ctl.abort();
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, signal: ctl.signal, transport: stubTransport({ [URL_OK]: { body: Buffer.from("x") } }),
  })), "cancelled");
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024, transport: async () => { throw new Error("boom"); },
  })), "network");
});

test("fetchBounded rejects when transport stream closes before end", async () => {
  const t = async () => {
    const stream = new PassThrough();
    stream.end(Buffer.from("half"));
    stream.destroy();
    return { statusCode: 200, headers: {}, stream, abort: () => stream.destroy() };
  };
  assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport: t })), "network");
});

/* 第一轮审查 J-R1-MAIN-08 / 09 的回归 */
test("IPv6 policy is an allowlist (2000::/3 minus special-purpose ranges); IPv4-embedded forms validate the tail", () => {
  const blocked = ["::7f00:1", "::0a00:0001", "::ffff:0:127.0.0.1", "64:ff9b:1::127.0.0.1", "100::1", "fec0::1", "2002:7f00:0001::1", "2001::1",
    "2001:db8:1::1", "2001:2::1", "3fff::1", "::", "::1", "fc00::1", "fe80::1", "ff02::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "::192.168.1.1", "2001:10::1"];
  for (const ip of blocked) assert.strictEqual(isPublicIp(ip), false, "blocked: " + ip);
  const ok = ["2606:2800:220:1:248:1893:25c8:1946", "2400:3200::1", "2001:4860:4860::8888", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8", "64:ff9b::808:808"];
  for (const ip of ok) assert.strictEqual(isPublicIp(ip), true, "public: " + ip);
});

test("IPv4-embedded IPv6 forms need the full 96-bit prefix: link-local / ULA / multicast with a public-looking tail and RFC 2765 SIIT stay blocked (J-R2-MAIN-01)", () => {
  const bypass = ["fe80::ffff:1.1.1.1", "fc00::ffff:8.8.8.8", "fd12:3456:789a::ffff:1.1.1.1", "ff02::ffff:1.1.1.1", "100::ffff:1.1.1.1",
    "2001:db8::ffff:1.1.1.1", "2002:7f00:1::ffff:1.1.1.1", "::1:0:0:0:ffff:1.1.1.1", "fec0::ffff:8.8.8.8", "::ffff:0:8.8.8.8", "::ffff:0:1.1.1.1"];
  for (const ip of bypass) assert.strictEqual(isPublicIp(ip), false, "blocked: " + ip);
  for (const ip of ["::ffff:8.8.8.8", "64:ff9b::808:808"]) assert.strictEqual(isPublicIp(ip), true, "public: " + ip);
});

test("redirect Location is checked as a raw string before URL() normalizes it; clean locations still follow (J-R2-MAIN-04)", async () => {
  const target = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/b/pet.json";
  const cases = {
    "dot-dot-abs": "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/x/../b/pet.json",
    "dot-dot-rel": "../b/pet.json",
    "explicit-443": "https://raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/b/pet.json",
    "encoded-dot": "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/%2e%2e/b/pet.json",
    "fragment": target + "#x",
    "backslash": "https://raw.githubusercontent.com/legeling\\awesome-codex-pet/main/pets/b/pet.json",
  };
  for (const name of Object.keys(cases)) {
    const transport = stubTransport({ [URL_OK]: { statusCode: 302, headers: { location: cases[name] } }, [target]: { body: Buffer.from("x") } });
    assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport })), "redirect_rejected", name);
  }
  const calls = [];
  const ok = await fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024,
    transport: stubTransport({ [URL_OK]: { statusCode: 302, headers: { location: "/legeling/awesome-codex-pet/main/pets/b/pet.json" } }, [target]: { body: Buffer.from("ok") } }, calls),
  });
  assert.strictEqual(Buffer.from(ok.bytes).toString(), "ok", "a clean relative Location still follows");
  assert.deepStrictEqual(calls, [URL_OK, target]);
});

test("assertAllowedUrl checks the raw string before URL() normalizes it (dot segments, %2e, fragment, explicit :443)", () => {
  const base = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/";
  for (const u of [
    base + "a/../pet.json", base + "a/./pet.json", base + "a/%2e/pet.json", base + "x/pet.json#evil",
    "https://raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/x/pet.json",
    base + "x/%00pet.json", base + "x/pet%252e%252e", base + "x/pet.json ",
  ]) {
    assert.strictEqual(codeOf(() => assertAllowedUrl(u, ROUTE, true)), "redirect_rejected", "redirect mode: " + u);
    assert.strictEqual(codeOf(() => assertAllowedUrl(u, ROUTE, false)), "unsafe_url", "root mode: " + u);
  }
});

test("protocol-relative redirect //host:443/path is rejected by raw precheck while clean relative and query locations still follow (J-R2F-02)", async () => {
  const target = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/b/pet.json";
  const rejected = {
    "proto-rel-443": "//raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/b/pet.json",
    "triple-slash-443": "///raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/b/pet.json",
    "https-triple-slash-443": "https:///raw.githubusercontent.com:443/legeling/awesome-codex-pet/main/pets/b/pet.json",
    "proto-rel-evil-host": "//evil.example.com/legeling/awesome-codex-pet/main/pets/b/pet.json",
  };
  for (const name of Object.keys(rejected)) {
    const transport = stubTransport({ [URL_OK]: { statusCode: 302, headers: { location: rejected[name] } }, [target]: { body: Buffer.from("x") } });
    assert.strictEqual(await codeOfAsync(() => fetchBounded(URL_OK, { route: ROUTE, limitBytes: 1024, transport })), "redirect_rejected", name);
  }
  const okRel = await fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024,
    transport: stubTransport({ [URL_OK]: { statusCode: 302, headers: { location: "/legeling/awesome-codex-pet/main/pets/b/pet.json" } }, [target]: { body: Buffer.from("rel") } }),
  });
  assert.strictEqual(Buffer.from(okRel.bytes).toString(), "rel");
  const targetQ = target + "?v=1.2";
  const okQuery = await fetchBounded(URL_OK, {
    route: ROUTE, limitBytes: 1024,
    transport: stubTransport({ [URL_OK]: { statusCode: 302, headers: { location: targetQ } }, [targetQ]: { body: Buffer.from("q") } }),
  });
  assert.strictEqual(Buffer.from(okQuery.bytes).toString(), "q");
});

/* 响应体读取接入 AbortSignal：取消后不再等流结束；监听器在所有出口移除 */
test("petReadBody: 下载中途 abort -> cancelled 且流被销毁；注册前已 aborted 立即拒绝；成功路径同样移除监听", async () => {
  const tracked = () => {
    const stream = new PassThrough();
    const state = { destroyed: false };
    const orig = stream.destroy.bind(stream);
    stream.destroy = function () { state.destroyed = true; return orig(); };
    return { stream, state };
  };
  const outcome = (promise, ms) => Promise.race([
    promise.then(() => "resolved", (e) => (e && e.code) || "rejected"),
    new Promise((r) => setTimeout(() => r("timeout"), ms)),
  ]);
  // 中途 abort
  const ctl = new AbortController();
  const a = tracked();
  const pa = pet.petReadBody({ headers: {}, stream: a.stream }, 1024, null, () => {}, ctl.signal);
  a.stream.write(Buffer.alloc(10, 1));
  assert.equal(getEventListeners(ctl.signal, "abort").length, 1, "等待期间挂着 1 个 abort 监听");
  ctl.abort();
  assert.equal(await outcome(pa, 1000), "cancelled", "abort 后以 cancelled 落定");
  assert.equal(a.state.destroyed, true, "abort 后流被销毁");
  assert.equal(getEventListeners(ctl.signal, "abort").length, 0, "落定后监听器移除");
  // 注册前已 aborted：立即拒绝，哪怕流随后就结束也不得 resolve
  const done = new AbortController();
  done.abort();
  const b = tracked();   // 不喂数据也不结束：只能靠注册前的 aborted 检查立即拒绝（数据回调里的同款检查没有机会触发）
  assert.equal(await outcome(pet.petReadBody({ headers: {}, stream: b.stream }, 1024, null, () => {}, done.signal), 1000), "cancelled");
  assert.equal(getEventListeners(done.signal, "abort").length, 0);
  // 正常结束：移除监听
  const ctl2 = new AbortController();
  const c = tracked();
  const pc = pet.petReadBody({ headers: {}, stream: c.stream }, 1024, null, () => {}, ctl2.signal);
  c.stream.end(Buffer.from("ok"));
  assert.equal((await pc).toString(), "ok");
  assert.equal(getEventListeners(ctl2.signal, "abort").length, 0, "成功路径同样移除监听");
});
