/* pet-fetch.test.cjs（D）——03-fetch.cjs：IP 分类、URL 路由校验、DNS 守卫、有界下载
 * （transport/lookup 全注入，零真实联网——合同 §11.7 与 install-release.md「默认回归不得联网」）。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { PassThrough } = require("stream");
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
    // 明文点段被 URL 规范化折叠后不再匹配 pathRe → unsupported_host（仍是拒绝，码不同）；
    // 编码点段（%2e%2e）由原始串检查拦为 unsafe_url。
    ["https://raw.githubusercontent.com/legeling/awesome-codex-pet/main/pets/a/../pet.json", "unsupported_host"],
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
