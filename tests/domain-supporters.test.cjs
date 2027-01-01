"use strict";
// supporters 服务域切片回归：domain-supporters.cjs 正文直跑（去掉绑定行，沙箱顶层放 LOG/fs/path/
// setTimeout/clearTimeout/scope 与 deps 四件 HERE/deliverPluginRequest/httpsLib/netOnline；生产里
// setTimeout 是绑定行把 opTimeout 改名进来的操作定时器），验
// strictParse 文法、快照校验向量（tests/fixtures/supporters/，对拍语义同 tools/validate_supporters.py）、
// IPC 形状、TTL/节流/single-flight、缓存原子性与生命周期交接。内核接线（前缀路由、登记形状、状态帧
// 能力标记）由 tests/inject-main-runtime.test.cjs 的内核级用例验，这里的切片沙箱验不了。
// 沙箱 realm 对象一律经 plain()（JSON 往返）转宿主 realm 再 deepEqual（同 inject-quota-detail 写法）；
// 走网络的请求用 wire()：先发出、测试回一帧响应、再 await 回执（处理器把网络 await 完才回执）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const FIXTURES = path.join(__dirname, "fixtures", "supporters");
const DOMAIN_SRC = fs.readFileSync(path.join(__dirname, "..", "domain-supporters.cjs"), "utf8");
const BIND_LINE = DOMAIN_SRC.split("\n").find((line) => line.includes("__zusageBind(module)"));
const BODY = BIND_LINE ? DOMAIN_SRC.replace(BIND_LINE + "\n", "") : DOMAIN_SRC;   // 绑定行在切片之外（红灯占位还没有绑定行）
const CACHE_FILE = path.join("/fixture-runtime", "supporters-cache.json");   // 与域内 cachePath() 同样经 path.join：win32 上是反斜杠，桩的路径键才对得上
const SNAPSHOT_URL = "https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/supporters.json";
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const plain = (x) => JSON.parse(JSON.stringify(x));
const throwsParse = (fn, name) => assert.throws(fn, (e) => /strictParse: /.test(String(e && e.message)), name);   // 沙箱 realm 的 Error 过不了宿主 instanceof，只认消息
const throwsSnap = (fn, name) => assert.throws(fn, (e) => /supporters snapshot rejected: /.test(String(e && e.message)), name);
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const FIXED_NOW = Date.UTC(2026, 11, 9);   // 校验向量用固定时钟：pair-rev4-next 的 updatedAt（12-08T13:00Z）在发版当天上午还没过去，真实时钟会先撞「future」再撞「rollback」

function makeEnv(opts = {}) {
  const deliveries = [], logs = [], timers = [], httpsRequests = [];
  const files = new Map();
  const env = { failRename: false };
  const fsStub = {
    readFileSync: (p) => {
      if (!files.has(String(p))) throw Object.assign(new Error("ENOENT: " + p), { code: "ENOENT" });
      return files.get(String(p));
    },
    writeFileSync: (p, data, opts) => { files.set(String(p), String(data)); files.lastWriteMode = (opts && typeof opts === "object" && "mode" in opts) ? opts.mode : null; },
    renameSync: (from, to) => {
      if (env.failRename || !files.has(String(from))) throw new Error("rename blocked");
      files.set(String(to), files.get(String(from)));
      files.delete(String(from));
    },
    unlinkSync: (p) => { files.delete(String(p)); },
  };
  const httpsLib = {
    request: (url, opts2, cb) => {
      const req = new EventEmitter();
      req.url = url;
      req.method = opts2 && opts2.method;
      req.headers = opts2 && opts2.headers;
      req.budgetMs = 0;
      req.aborted = false;
      req.setTimeout = (ms, fn) => { req.budgetMs = ms; req.fireTimeout = fn; return req; };
      req.destroy = () => { req.aborted = true; return req; };
      req.end = () => { req.ended = true; httpsRequests.push(req); return req; };
      req.deliver = (statusCode, headers, body) => {   // 测试驱动：回一帧响应（同步走完域内的 data/end 处理）
        const res = new EventEmitter();
        res.statusCode = statusCode;
        res.headers = headers || {};
        res.setEncoding = () => { };
        cb(res);
        if (body !== undefined) res.emit("data", body);
        res.emit("end");
      };
      return req;
    },
  };
  const sandbox = {
    Buffer, URL, console: { error: (...a) => logs.push(a.join(" ")) },
    fs: fsStub, path,
    LOG: (...a) => logs.push(a.join(" ")),
    scope: { idle: () => Promise.resolve() },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, id: timers.length + 1 }); return timers.length; },   // 生产=绑定行的 opTimeout（操作定时器）
    clearTimeout: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    HERE: "/fixture-runtime",
    deliverPluginRequest: (wc, requestId, shape) => {
      if (wc && wc.isDestroyed()) return Promise.resolve(false);
      deliveries.push({ wcId: wc && wc.id, requestId, shape: JSON.parse(JSON.stringify(shape === undefined ? null : shape)) });
      return Promise.resolve(true);
    },
    httpsLib,
    netOnline: opts.netOnline || (() => true),
    module: { exports: { } },
  };
  vm.createContext(sandbox);
  vm.runInContext(BODY, sandbox, { filename: "domain-supporters.cjs" });
  const instance = sandbox.module.exports.create();
  instance.activate();
  const wc = { id: 1, isDestroyed: () => false };
  const send = async (req, target) => {   // 不走网络的请求：直接等回执
    await instance.api.handleRequest(req, target || wc);
    return deliveries[deliveries.length - 1];
  };
  const wire = (req, requestId) => {   // 走网络的请求：先发出 → 测试回响应 → await done
    const done = instance.api.handleRequest(Object.assign({ action: "supporters-get", requestId }, req), wc);
    assert.equal(httpsRequests[httpsRequests.length - 1].ended, true, "wire：请求已发出");
    return { done, req: httpsRequests[httpsRequests.length - 1] };
  };
  return {
    sandbox, instance, wc, send, wire, deliveries, logs, timers, httpsRequests, files,
    setFailRename: (v) => { env.failRename = v; },
    setCache: (validatedAtAgeMs, checkedAtAgeMs, dataText, etag) => {
      files.set(CACHE_FILE, JSON.stringify({ schemaVersion: 1, data: JSON.parse(dataText || fixture("valid-three.json")),
        etag: etag === undefined ? '"seed-etag"' : etag, checkedAt: iso(Date.now() - (checkedAtAgeMs === undefined ? 60e3 : checkedAtAgeMs)),
        validatedAt: iso(Date.now() - (validatedAtAgeMs === undefined ? 60e3 : validatedAtAgeMs)) }));
    },
    offline: () => { sandbox.netOnline = () => false; },
  };
}

/* ---------- strictParse：白名单文法（重复键 / 保留键名 / 深度 / 非有限数 / 尾随内容） ---------- */
test("strictParse: duplicates, reserved keys, depth, non-finite numbers and trailing content are all rejected; plain JSON round-trips", () => {
  const env = makeEnv();
  const { strictParse } = env.sandbox;
  assert.equal(typeof strictParse, "function", "strictParse 以函数声明暴露给切片测试");
  assert.deepEqual(plain(strictParse('{"a":[1,2,{"b":null}],"c":"\\u00e9x"}')), { a: [1, 2, { b: null }], c: "éx" });
  throwsParse(() => strictParse("1e999"), "非有限数字必须拒绝");
  throwsParse(() => strictParse('{"revision":1,"revision":2}'), "重复键必须拒绝");
  throwsParse(() => strictParse('{"__proto__":{}}'), "__proto__ 键必须拒绝");
  throwsParse(() => strictParse('{"constructor":1}'), "constructor 键必须拒绝");
  throwsParse(() => strictParse('{"supporters":[{"prototype":1}]}'), "prototype 键必须拒绝");
  throwsParse(() => strictParse("[".repeat(40) + "]".repeat(40)), "超深嵌套必须拒绝");
  assert.doesNotThrow(() => strictParse("[".repeat(30) + "]".repeat(30)), "深度恰 30 放行");
  throwsParse(() => strictParse("{} {}"), "尾随内容必须拒绝");
  throwsParse(() => strictParse('{"a":01}'), "前导零必须拒绝");
  throwsParse(() => strictParse('{"a":"\\x41"}'), "非 JSON 转义必须拒绝");
  throwsParse(() => strictParse('{"a":"raw\ttab"}'), "裸控制字符必须拒绝");
  throwsParse(() => strictParse('{"a":1,}'), "尾逗号必须拒绝");
});

/* ---------- 快照校验向量：fixtures 全量对拍 ---------- */
const RAW_TEXT_FIXTURES = ["invalid-dup-key.json", "invalid-proto-key.json", "invalid-truncated.json"];   // 在解析层就该炸的原始文本；invalid-not-object 解析得到数组，由校验器的根类型拒绝
test("validator vectors: every valid-*.json passes and every invalid-*.json is rejected", () => {
  const env = makeEnv();
  const { strictParse, validateSnapshot } = env.sandbox;
  for (const name of fs.readdirSync(FIXTURES).sort()) {
    const text = fixture(name);
    if (name.startsWith("valid-")) {
      assert.doesNotThrow(() => validateSnapshot(strictParse(text), { now: FIXED_NOW }), name);
    } else if (name.startsWith("invalid-")) {
      if (RAW_TEXT_FIXTURES.includes(name)) throwsParse(() => strictParse(text), name);
      else throwsSnap(() => validateSnapshot(strictParse(text), { now: FIXED_NOW }), name);
    }
  }
});

test("avatar URL whitelist: dual-name (legacy repo and RaxBox) path prefixes accepted; similar owner/repo, encoded separators and non-webp refused", () => {
  const env = makeEnv();
  const ok = env.sandbox.validAvatarUrl;
  assert.equal(typeof ok, "function", "validAvatarUrl 以函数声明暴露给切片测试");
  // 旧名（A 阶段 supporters.json 实际在用）
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/a.webp"), true, "旧名前缀必须接受");
  // 新名（RaxBox 改名后 B 阶段起 supporters.json 可能出现；A 阶段读双名）
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/a.webp"), true, "新名前缀必须接受");
  // 相似 owner / 相似仓名一律拒绝（钉住 ByteRax 与两个仓名都逐字符精确）
  assert.equal(ok("https://raw.githubusercontent.com/ByteRaxx/zcode-token-usage-statusbar/supporters-data/assets/a.webp"), false, "相似 owner（旧名）必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRaxx/RaxBox/supporters-data/assets/a.webp"), false, "相似 owner（新名）必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBoxx/supporters-data/assets/a.webp"), false, "相似仓名必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/raxbox/supporters-data/assets/a.webp"), false, "仓名大小写必须敏感");
  // 编码分隔符拒绝（%2F 冒充路径分隔）
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax%2Fzcode-token-usage-statusbar/supporters-data/assets/a.webp"), false, "owner 编码分隔必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox%2Fsupporters-data/assets/a.webp"), false, "仓名编码分隔必须拒绝");
  // 文件名 RE 不变：.webp 以外拒绝
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/a.png"), false, "非 webp 必须拒绝");
  // 其他信任边界不变：host、query、hash、端口、userinfo
  assert.equal(ok("https://objects.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/a.webp"), false, "非 raw host 必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/a.webp?v=1"), false, "query 必须拒绝");
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/a.webp#x"), false, "hash 必须拒绝");
  // 缺省端口 443 与显式 443：new URL 规范化后 origin 相同、port 为空串，仍由前缀+RE 把关
  assert.equal(ok("https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/A.WebP"), false, "文件名大小写必须敏感");
});

test("validator extras: revision beyond MAX_SAFE and month year 0000 are rejected; an accepted revision bump passes", () => {
  const env = makeEnv();
  const { validateSnapshot } = env.sandbox;
  const base = JSON.parse(fixture("valid-three.json"));
  const big = plain(base);
  big.revision = 9007199254740992;
  throwsSnap(() => validateSnapshot(big, { now: FIXED_NOW }), "revision 超出安全整数必须拒绝");
  const zeroYear = plain(base);
  zeroYear.supporters[0].month = "0000-12";
  throwsSnap(() => validateSnapshot(zeroYear, { now: FIXED_NOW }), "月份年份 0000 必须拒绝");
  assert.doesNotThrow(() => validateSnapshot(base, { now: FIXED_NOW, previous: JSON.parse(fixture("valid-empty.json")) }), "rev0 → rev1 合法换代");
});

test("pair comparisons against the cached snapshot: rollback, same-revision-different-content and updatedAt rollback all rejected", () => {
  const env = makeEnv();
  const { strictParse, validateSnapshot } = env.sandbox;
  const rev5 = strictParse(fixture("pair-rev5-prev.json"));
  throwsSnap(() => validateSnapshot(strictParse(fixture("pair-rev4-next-ROLLBACK.json")), { now: FIXED_NOW, previous: rev5 }), "revision 回退");
  const rev3a = strictParse(fixture("pair-rev3-a.json"));
  throwsSnap(() => validateSnapshot(strictParse(fixture("pair-rev3-b-SAMEDIFF.json")), { now: FIXED_NOW, previous: rev3a }), "同 revision 内容不同");
  throwsSnap(() => validateSnapshot(strictParse(fixture("pair-rev3-a-newer.json")), { now: FIXED_NOW, previous: rev3a }), "revision 更高但 updatedAt 更早");
});

/* ---------- amount 可选键（v912）：键集、数值边界、匿名互斥、透传 ---------- */
test("amount: int and 2-decimal float accepted, 3-decimal/negative/zero/string/over-max rejected, anonymous amount rejected", () => {
  const env = makeEnv();
  const { validateSnapshot } = env.sandbox;
  const base = JSON.parse(fixture("valid-three.json"));
  const ok = plain(base);
  ok.supporters[0].amount = 19.99;
  assert.doesNotThrow(() => validateSnapshot(ok, { now: FIXED_NOW }), "两位小数浮点须接受（19.99*100 的浮点噪声须被抵消而非误拒）");
  for (const amount of [66.666, -20, 0, "20.00", 1000000.01]) {
    const doc = plain(base);
    doc.supporters[0].amount = amount;
    throwsSnap(() => validateSnapshot(doc, { now: FIXED_NOW }), "坏金额形态必须拒绝: " + amount);
  }
  const anon = JSON.parse(fixture("valid-with-avatar.json"));
  anon.supporters[1].amount = 20;
  throwsSnap(() => validateSnapshot(anon, { now: FIXED_NOW }), "匿名行带金额必须拒绝");
});

test("amount flows through network → IPC shape → disk cache untouched (v912)", async () => {
  const env = makeEnv();
  const doc = JSON.parse(fixture("valid-amount.json"));
  const { done, req } = env.wire({ requestId: "amt1" });
  req.deliver(200, { etag: '"amt-etag"' }, fixture("valid-amount.json"));
  await done;
  assert.deepEqual(env.deliveries[0].shape.data, doc, "快照整包透传，amount 原样到达渲染端");
  assert.deepEqual(plain(JSON.parse(env.files.get(CACHE_FILE)).data), doc, "缓存存原文（读后重校验口径）");
});

/* ---------- IPC 形状 ---------- */
const INVALID = { ok: false, status: "error", data: null, reason: "invalid_request" };

test("IPC shapes: request validation rejects unknown actions, extra keys and non-boolean force", async () => {
  const env = makeEnv();
  await env.send({ action: "supporters-peek", requestId: "r1" });
  await env.send({ action: "supporters-get", requestId: "r2", extra: 1 });
  await env.send({ action: "supporters-get", requestId: "r3", force: "yes" });
  await env.send({ action: "supporters-get", requestId: "r4", force: 1 });
  assert.deepEqual(env.deliveries.map((d) => d.shape), [INVALID, INVALID, INVALID, INVALID]);
  assert.equal(env.httpsRequests.length, 0, "非法请求不发网络");
});

test("IPC shapes: GET carries only the frozen URL and whitelisted headers; a valid 200 answers ready and persists the cache", async () => {
  const env = makeEnv();
  const { done, req } = env.wire({ requestId: "ok1" });
  assert.equal(req.url, SNAPSHOT_URL);
  assert.equal(req.method, "GET");
  assert.deepEqual(plain(Object.assign({}, req.headers)), { Accept: "application/json, text/plain;q=0.8", "Accept-Encoding": "identity" }, "请求头仅 Accept 与 Accept-Encoding");
  assert.equal(req.headers.Cookie, undefined, "无 Cookie");
  assert.equal(req.headers.Authorization, undefined, "无 Auth");
  assert.equal(env.timers.length, 1, "预算看门狗已挂（5s 全程预算，操作定时器）");
  assert.equal(env.timers[0].ms, 5000, "单请求预算 5s");
  req.deliver(200, { etag: '"rev1-etag"' }, fixture("valid-three.json"));
  await done;
  assert.equal(env.timers.length, 0, "结算后看门狗已清");
  assert.deepEqual(env.deliveries[0].shape, { ok: true, status: "ready", data: JSON.parse(fixture("valid-three.json")), checkedAt: env.deliveries[0].shape.checkedAt, source: "network", stale: false });
  const stored = JSON.parse(env.files.get(CACHE_FILE));
  assert.deepEqual([stored.schemaVersion, stored.etag], [1, '"rev1-etag"'], "缓存含快照与 etag");
  assert.deepEqual(plain(stored.data), JSON.parse(fixture("valid-three.json")));
  assert.match(stored.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(stored.validatedAt, stored.checkedAt, "200 时 validatedAt 与 checkedAt 同步");
});

test("IPC shapes: an empty roster answers empty and a 304 refreshes checkedAt+validatedAt (data/updatedAt unchanged, TTL restarts)", async () => {
  const env = makeEnv();
  let w = env.wire({ requestId: "e1" });
  w.req.deliver(200, { etag: '"e0"' }, fixture("valid-empty.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.status, "empty", "空名单回 empty");
  const dataBefore = env.deliveries[0].shape.data;
  /* F2（复审）：内存缓存经 importState 播种陈旧 validatedAt（25h 前）——setCache 只写盘而 loadCache
   * 已装载不会重读，播种文件咬不住「删 validatedAt 续期行」的变异；同秒执行下旧值===新值同理 */
  env.instance.importState({ stateVersion: 1, snapshot: JSON.parse(fixture("valid-empty.json")), etag: '"e0"',
    checkedAt: iso(Date.now() - 3600e3), validatedAt: iso(Date.now() - 25 * 3600e3) });
  const seeded = env.instance.exportState();
  assert.ok(seeded.validatedAt < iso(Date.now()), "前置：内存缓存已播种陈旧 validatedAt（盘上要等 304 落盘才可见）");

  w = env.wire({ requestId: "nm", force: true });
  assert.equal(w.req.headers["If-None-Match"], '"e0"', "force 也带 If-None-Match");
  w.req.deliver(304, {}, undefined);
  await w.done;
  const s304 = env.deliveries[1].shape;
  assert.deepEqual(s304, { ok: true, status: "empty", data: dataBefore, checkedAt: s304.checkedAt, source: "network", stale: false }, "304：data/updatedAt 不变");
  assert.equal(s304.data.updatedAt, "2026-12-07T00:00:00Z");
  const stampAfter = JSON.parse(env.files.get(CACHE_FILE));
  assert.ok(stampAfter.checkedAt >= seeded.checkedAt, "304：checkedAt 更新并原子持久化");
  assert.equal(stampAfter.checkedAt, s304.checkedAt, "持久化的就是回执里的新 checkedAt");
  /* 304 也是一次成功验证（specs/architecture §3「成功检查刷新 validatedAt」）：validatedAt 同续、24h TTL 重启
   * （集成审查修正：只续 checkedAt 会让 TTL 不重启、下次打开多打一次网络） */
  assert.equal(stampAfter.validatedAt, s304.checkedAt, "304：validatedAt 从播种的陈旧值同步续期到本次检查时刻");
});

test("IPC shapes: 404 maps to unpublished; with a fresh cache the failure answers stale", async () => {
  let env = makeEnv();
  let w = env.wire({ requestId: "nf1" });
  w.req.deliver(404, {}, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "unpublished" }, "无缓存失败");

  env = makeEnv();
  env.setCache(60e3, 60e3);
  w = env.wire({ requestId: "nf2", force: true });
  w.req.deliver(404, {}, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: true, status: "stale", data: JSON.parse(fixture("valid-three.json")), checkedAt: env.deliveries[0].shape.checkedAt, source: "cache", stale: true, reason: "unpublished" }, "≤7 天缓存回 stale 形状");
});

test("IPC shapes: redirects are refused without following (reason http), with and without cache", async () => {
  let env = makeEnv();
  let w = env.wire({ requestId: "rd1" });
  w.req.deliver(302, { location: "https://evil.example/x" }, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "http" });
  assert.equal(env.httpsRequests.length, 1, "绝不跟随重定向：只有第一跳");

  env = makeEnv();
  env.setCache(60e3, 60e3);
  w = env.wire({ requestId: "rd2", force: true });
  w.req.deliver(301, { location: "https://evil.example/x" }, "");
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "http");
  assert.equal(env.deliveries[0].shape.stale, true, "带缓存回 stale 形状");
});

test("IPC shapes: oversized, non-JSON and validation-failing bodies map to invalid_data; rollback maps to rollback", async () => {
  let env = makeEnv();
  let w = env.wire({ requestId: "b1" });
  w.req.deliver(200, {}, fixture("invalid-schema-2.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "invalid_data");

  env = makeEnv();
  w = env.wire({ requestId: "b2" });
  w.req.deliver(200, {}, fixture("invalid-truncated.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "invalid_data", "截断正文在解析层拒绝");

  env = makeEnv();
  w = env.wire({ requestId: "b3" });
  w.req.deliver(200, {}, "x".repeat(256 * 1024 + 1));
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "invalid_data", "超 256KiB 截断拒绝");
  assert.equal(w.req.aborted, true, "超限即断");

  env = makeEnv();
  env.setCache(3600e3, 3600e3, fixture("pair-rev3-a.json"));   // 缓存 rev3
  w = env.wire({ requestId: "b4", force: true });
  w.req.deliver(200, {}, fixture("pair-rev3-b-SAMEDIFF.json"));   // 网络 rev3 内容不同（pair-rev4-next 的 stamp 是「明天」，真实时钟下会先撞 future，回退向量在 FIXED_NOW 的校验用例里锁）
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "rollback", "同 revision 内容不同按 rollback 拒");
  assert.equal(env.deliveries[0].shape.stale, true, "回退不清缓存：旧名单照常展示");
});

test("IPC shapes: a 304 without a cached etag and an unknown status both map to http", async () => {
  let env = makeEnv();
  let w = env.wire({ requestId: "x1" });
  w.req.deliver(304, {}, undefined);
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "http" }, "无 etag+缓存的 304 按 http 失败");

  env = makeEnv();
  w = env.wire({ requestId: "x2" });
  w.req.deliver(503, {}, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "http" });
});

test("IPC shapes: offline never touches the network; fresh cache is shown, expired cache only flips stale", async () => {
  const env1 = makeEnv();
  env1.offline();
  await env1.send({ action: "supporters-get", requestId: "off1" });
  assert.deepEqual(env1.deliveries[0].shape, { ok: false, status: "offline_disabled", data: null, stale: false, reason: "offline" }, "无缓存离线");
  assert.equal(env1.httpsRequests.length, 0);

  const env2 = makeEnv();   // 缓存先于首次请求落盘：懒加载锁的是第一次读盘的实况
  env2.setCache(3600e3, 3600e3);
  env2.offline();
  await env2.send({ action: "supporters-get", requestId: "off2" });
  assert.deepEqual(env2.deliveries[0].shape, { ok: false, status: "offline_disabled", data: JSON.parse(fixture("valid-three.json")), stale: false, checkedAt: env2.deliveries[0].shape.checkedAt, reason: "offline" }, "≤7 天缓存照常展示");
  assert.equal(env2.httpsRequests.length, 0);

  const env3 = makeEnv();
  env3.setCache(8 * 24 * 3600e3, 8 * 24 * 3600e3);
  env3.offline();
  await env3.send({ action: "supporters-get", requestId: "off3" });
  assert.deepEqual(env3.deliveries[0].shape, { ok: false, status: "offline_disabled", data: null, stale: true, checkedAt: env3.deliveries[0].shape.checkedAt, reason: "offline" }, ">7 天停止展示（按无可用缓存处理，checkedAt 留档）");
  assert.equal(env3.httpsRequests.length, 0);
});

/* ---------- TTL / 节流 / single-flight ---------- */
test("TTL: a cache validated within 5min answers with zero network; force or expiry goes to the wire", async () => {
  const env = makeEnv();
  env.setCache(60e3, 60e3);
  await env.send({ action: "supporters-get", requestId: "t1" });
  assert.deepEqual(env.deliveries[0].shape, { ok: true, status: "ready", data: JSON.parse(fixture("valid-three.json")), checkedAt: env.deliveries[0].shape.checkedAt, source: "cache", stale: false });
  assert.equal(env.httpsRequests.length, 0, "5min 内零网络");

  let w = env.wire({ requestId: "t2", force: true });
  assert.equal(env.httpsRequests.length, 1, "force 绕过 TTL");
  assert.equal(w.req.headers["If-None-Match"], '"seed-etag"');
  w.req.deliver(304, {}, undefined);
  await w.done;
  assert.equal(env.deliveries[1].shape.source, "network");

  env.setCache(25 * 3600e3, 25 * 3600e3, fixture("valid-three.json"));   // 重写磁盘不影响本代：缓存已懒加载进内存
  w = env.wire({ requestId: "t3", force: true });
  assert.equal(env.httpsRequests.length, 2);
  w.req.deliver(200, { etag: '"seed-etag"' }, fixture("valid-name-48.json"));
  await w.done;
  assert.equal(env.deliveries[2].shape.data.revision, 2, "换代整体替换（rev1 → rev2）");
});

test("TTL expiry: past 5min a non-force request goes to the wire", async () => {
  const env2 = makeEnv();
  env2.files.set(CACHE_FILE, JSON.stringify({ schemaVersion: 1, data: JSON.parse(fixture("valid-three.json")),
    etag: '"seed-etag"', checkedAt: iso(Date.now() - 25 * 3600e3), validatedAt: iso(Date.now() - 25 * 3600e3) }));
  const w = env2.wire({ requestId: "t4" });
  assert.equal(env2.httpsRequests.length, 1, "validatedAt 过 5min：非 force 也发请求");
  assert.equal(w.req.headers["If-None-Match"], '"seed-etag"', "带缓存的请求带 If-None-Match");
  w.req.deliver(200, { etag: '"seed-etag"' }, fixture("valid-name-48.json"));
  await w.done;
  assert.equal(env2.deliveries[0].shape.ok, true);
});

test("throttle: a 429 clamps Retry-After into [0,300000] and blocks even force; any failed attempt opens a 10s retry gap", async () => {
  const env = makeEnv();
  let w = env.wire({ requestId: "q1" });
  w.req.deliver(429, { "retry-after": "1000" }, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "rate_limited", retryAfterMs: 300000 }, "Retry-After 1000s 钳到 300s");

  await env.send({ action: "supporters-get", requestId: "q2", force: true });
  const gated = env.deliveries[1].shape;
  assert.equal(gated.ok, false);
  assert.equal(gated.reason, "rate_limited");
  assert.ok(gated.retryAfterMs > 0 && gated.retryAfterMs <= 300000, "期间 force 也回 rate_limited，retryAfterMs 是剩余毫秒");
  assert.equal(env.httpsRequests.length, 1, "被节流：没有第二个 GET");

  const env2 = makeEnv();
  w = env2.wire({ requestId: "q3" });
  w.req.deliver(429, { "retry-after": "2" }, "");
  await w.done;
  assert.equal(env2.deliveries[0].shape.retryAfterMs, 2000, "Retry-After 2s → 2000ms");
});

test("timeout: the 5s budget watchdog fires once, destroys the request and maps to timeout; a late body is ignored", async () => {
  const env = makeEnv();
  const done = env.instance.api.handleRequest({ action: "supporters-get", requestId: "to1" }, env.wc);
  const req = env.httpsRequests[0];
  assert.equal(env.timers.length, 1);
  assert.equal(env.timers[0].ms, 5000);
  env.timers[0].fn();
  await done;
  assert.equal(req.aborted, true, "超时 destroy");
  assert.deepEqual(env.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "timeout" });
  req.deliver(200, {}, fixture("valid-three.json"));   // 迟到的响应体
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.deliveries.length, 1, "迟到回包不再回执");
  assert.equal(env.files.has(CACHE_FILE), false, "迟到回包不落盘");
});

test("retry after a non-429 failure opens the same 10s gap", async () => {
  const env = makeEnv();
  const w = env.wire({ requestId: "g1" });
  w.req.deliver(404, {}, "");
  await w.done;
  assert.equal(env.deliveries[0].shape.reason, "unpublished");
  await env.send({ action: "supporters-get", requestId: "g2" });
  assert.equal(env.deliveries[1].shape.reason, "rate_limited", "显式重试距上次失败 <10s → rate_limited");
  assert.ok(env.deliveries[1].shape.retryAfterMs > 9000 && env.deliveries[1].shape.retryAfterMs <= 10000, "retryAfterMs 是剩余毫秒");
  assert.equal(env.httpsRequests.length, 1);
});

test("single-flight: two windows share one in-flight GET and receive the identical result", async () => {
  const env = makeEnv();
  const wc2 = { id: 2, isDestroyed: () => false };
  const p1 = env.instance.api.handleRequest({ action: "supporters-get", requestId: "w1" }, env.wc);
  const p2 = env.instance.api.handleRequest({ action: "supporters-get", requestId: "w2" }, wc2);
  assert.equal(env.httpsRequests.length, 1, "第二个调用者等同一 Promise：不重复发 GET");
  env.httpsRequests[0].deliver(200, { etag: '"sf"' }, fixture("valid-three.json"));
  await Promise.all([p1, p2]);
  assert.deepEqual(env.deliveries[0].shape, env.deliveries[1].shape, "同一结果");
  assert.deepEqual([env.deliveries[0].wcId, env.deliveries[1].wcId, env.deliveries[0].requestId, env.deliveries[1].requestId], [1, 2, "w1", "w2"], "各自窗口各拿一份回执");
});

/* ---------- 缓存 ---------- */
test("cache: a corrupt file is treated as no cache and the fetch proceeds", async () => {
  const env = makeEnv();
  env.files.set(CACHE_FILE, "{oops");
  const w = env.wire({ requestId: "c1" });
  assert.equal(env.httpsRequests.length, 1, "损坏缓存按无缓存");
  assert.equal(w.req.headers["If-None-Match"], undefined, "没有旧 etag 就不带 If-None-Match");
  w.req.deliver(200, {}, fixture("valid-three.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.ok, true);
});

test("cache: a snapshot that fails revalidation on read is discarded", async () => {
  const env = makeEnv();
  env.setCache(3600e3, 3600e3, fixture("invalid-name-49.json"));
  const w = env.wire({ requestId: "c2" });
  assert.equal(env.httpsRequests.length, 1, "读后重新校验：坏快照按无缓存");
  w.req.deliver(200, {}, fixture("valid-three.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.ok, true);
});

test("cache atomicity: a failing rename keeps the old file, cleans the tmp and still answers from memory", async () => {
  const env = makeEnv();
  let w = env.wire({ requestId: "a1" });
  w.req.deliver(200, { etag: '"r0"' }, fixture("valid-empty.json"));
  await w.done;
  const before = env.files.get(CACHE_FILE);
  env.setFailRename(true);
  w = env.wire({ requestId: "a2", force: true });
  w.req.deliver(200, { etag: '"r1"' }, fixture("valid-three.json"));
  await w.done;
  assert.equal(env.deliveries[1].shape.ok, true, "缓存写失败不抛、回执仍成功（内存有数）");
  assert.equal(env.deliveries[1].shape.status, "ready");
  assert.equal(env.files.get(CACHE_FILE), before, "旧缓存文件原样");
  assert.equal([...env.files.keys()].some((k) => String(k).endsWith(".tmp")), false, "tmp 已清");
  assert.ok(env.logs.some((l) => l.includes("supporters cache write failed")), "只记失败事实");
  await env.send({ action: "supporters-get", requestId: "a3" });
  assert.equal(env.deliveries[2].shape.data.revision, 1, "内存快照仍在：后续请求直接答缓存");
  assert.equal(env.httpsRequests.length, 2, "a3 没有再发 GET");
});

test("cache display window: stale fallback needs checkedAt within 7 days", async () => {
  const env = makeEnv();
  env.setCache(25 * 3600e3, 2 * 24 * 3600e3);   // validatedAt 过 5min：非 force 也发请求；checkedAt 2 天：失败可回 stale
  let w = env.wire({ requestId: "d1" });
  w.req.deliver(500, {}, "");
  await w.done;
  assert.deepEqual(env.deliveries[0].shape, { ok: true, status: "stale", data: JSON.parse(fixture("valid-three.json")), checkedAt: env.deliveries[0].shape.checkedAt, source: "cache", stale: true, reason: "http" });

  const env2 = makeEnv();
  env2.setCache(9 * 24 * 3600e3, 8 * 24 * 3600e3);   // checkedAt 8 天：>7 天按无可用缓存
  w = env2.wire({ requestId: "d2", force: true });
  w.req.deliver(404, {}, "");
  await w.done;
  assert.deepEqual(env2.deliveries[0].shape, { ok: false, status: "error", data: null, reason: "unpublished" }, "缓存过期：失败不回 stale");
});

/* ---------- 生命周期 ---------- */
test("lifecycle: quiesce waits for the in-flight attempt to settle", async () => {
  const env = makeEnv();
  const done = env.instance.api.handleRequest({ action: "supporters-get", requestId: "l1" }, env.wc);
  let quiesced = false;
  const q = env.instance.quiesce().then(() => { quiesced = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(quiesced, false, "在途 GET 未结算前不放行");
  env.httpsRequests[0].deliver(200, {}, fixture("valid-three.json"));
  await done;
  await q;
  assert.equal(quiesced, true, "结算后排水完成");
});

test("lifecycle: exportState/importState hands over snapshot+etag+timestamps only; the new instance answers without network", async () => {
  const env = makeEnv();
  const w = env.wire({ requestId: "h1" });
  w.req.deliver(200, { etag: '"handoff"' }, fixture("valid-three.json"));
  await w.done;
  const st = env.instance.exportState();
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(st))), JSON.stringify(st), "交接状态是纯数据（JSON 往返无损，无 Promise/timer）");
  assert.deepEqual([st.stateVersion, st.etag], [1, '"handoff"']);
  assert.match(st.validatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

  const next = makeEnv();
  next.instance.importState(JSON.parse(JSON.stringify(st)));
  await next.send({ action: "supporters-get", requestId: "h2" });
  assert.deepEqual(next.deliveries[0].shape, { ok: true, status: "ready", data: JSON.parse(fixture("valid-three.json")), checkedAt: next.deliveries[0].shape.checkedAt, source: "cache", stale: false }, "交接后免网络直答");
  assert.equal(next.httpsRequests.length, 0);

  const cold = makeEnv();
  cold.instance.importState({ stateVersion: 1, lastAttemptAt: Date.now() - 1000, retryNotBefore: Date.now() + 5000 });
  await cold.send({ action: "supporters-get", requestId: "h3" });
  assert.equal(cold.deliveries[0].shape.reason, "rate_limited", "retryNotBefore 随代交接");
  assert.equal(cold.httpsRequests.length, 0);
});

test("lifecycle: after dispose the late completion neither delivers nor persists (old generation must not write cache)", async () => {
  const env = makeEnv();
  const done = env.instance.api.handleRequest({ action: "supporters-get", requestId: "x1" }, env.wc);
  assert.equal(env.httpsRequests.length, 1);
  env.wc.isDestroyed = () => true;   // 窗口已随旧代销毁
  env.instance.dispose();
  env.httpsRequests[0].deliver(200, { etag: '"late"' }, fixture("valid-three.json"));
  await done;
  assert.equal(env.deliveries.length, 0, "wc 已销毁：不回执");
  assert.equal(env.files.has(CACHE_FILE), false, "旧代迟到结算不写缓存");
  await env.instance.quiesce();   // dispose 后再排水也不挂
});

test("number semantics pinned: 1.0/9e15 exponent forms are value-normalized (runtime lenient, publisher-strict), revision 0 empty seed accepted", async () => {
  const env = makeEnv();
  const w = env.wire({ requestId: "num1" });
  const loose = fixture("valid-empty.json").replace('"revision": 0', '"revision": 1.0');
  w.req.deliver(200, {}, loose);
  await w.done;
  assert.equal(env.deliveries[0].shape.status, "empty", "1.0 值语义归一为 1，运行时接受（发布侧 Python 工具按语法整数拒绝，见域注释口径备案）");
});

test("cache file is written with mode 0600 (A7 P2: POSIX best-effort per spec)", async () => {
  const env = makeEnv();
  const w = env.wire({ requestId: "m1" });
  w.req.deliver(200, { etag: '"m"' }, fixture("valid-empty.json"));
  await w.done;
  assert.equal(env.deliveries[0].shape.ok, true);
  if (process.platform !== "win32") {
    assert.equal(env.files.lastWriteMode, 0o600, "缓存 tmp 以 0600 写入（rename 保留其权限；persistCache 是域内唯一写盘点）");
  }
});
