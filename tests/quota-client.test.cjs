const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const path = require("path");

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

/* ---------- 加解密（与宿主 credentialCipherProvider 同语义的重写实现） ---------- */
const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const KEY = Q.deriveCipherKey(ENV);
function encryptValue(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}

test("decryptValue roundtrip, wrong key, bad format, plaintext passthrough", () => {
  const enc = encryptValue("eyJhbGciOi.abc");
  assert.equal(Q.decryptValue(enc, KEY), "eyJhbGciOi.abc");
  assert.equal(Q.decryptValue(enc, Q.deriveCipherKey({ ZCODE_CREDENTIAL_SECRET: "other" })), null);
  assert.equal(Q.decryptValue("enc:v1:only.two", KEY), null);
  assert.equal(Q.decryptValue("enc:v1:" + "A".repeat(16) + "." + "B".repeat(24) + ".", KEY), null);
  assert.equal(Q.decryptValue("enc:v3:future-envelope", KEY), null);   // 未知 enc: 版本按宿主语义拒绝，不当明文外发
  assert.equal(Q.decryptValue("plain-value", KEY), "plain-value");
  assert.equal(Q.decryptValue(42, KEY), 42);
});

/* ---------- v2 信封（宿主 3.18.0：OS keychain 随机密钥 + keyId 指纹） ---------- */
function sealV2Raw(key, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}
function v2Envelope(key, plain, source) {
  const keyId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
  return "enc:v2:" + (source || "os") + ":" + keyId + ":" + sealV2Raw(key, plain);
}
function fakeKeyring(secret) {
  const calls = { n: 0 };
  class E {
    constructor(service, account) { this.service = service; this.account = account; calls.n += 1; }
    async getPassword() { if (secret === null) throw new Error("no entry"); return secret; }
  }
  return { AsyncEntry: E, Entry: E, calls };
}
const V2KEY = crypto.randomBytes(32);
const V2SECRET = V2KEY.toString("base64url");

test("v2:os decrypt via default ctx + injected keyring; pending gate then warm; foreign keyId stays null", async () => {
  Q.setDefaultDecryptCtx({ credsPath: "/t/creds.json", env: {}, keyringMod: fakeKeyring(V2SECRET) });
  const enc = v2Envelope(V2KEY, "v2-token-abc");
  assert.equal(Q.decryptValue(enc, KEY), null);            // 缓存未热：fail-closed + pending
  assert.equal(Q.v2KeyPending(), true);
  await Q.ensureDefaultV2Key();
  assert.equal(Q.decryptValue(enc, KEY), "v2-token-abc");  // 预热后同同步调用点解密成功
  assert.equal(Q.v2KeyPending(), false);
  const other = crypto.randomBytes(32);
  assert.equal(Q.decryptValue(v2Envelope(other, "x"), KEY), null);   // keyId 失配：不跨钥强解
  await Q.ensureDefaultV2Key();                            // 重读仍是他钥信封 → 维持不可解
  assert.equal(Q.decryptValue(v2Envelope(other, "x"), KEY), null);
});

test("v2:env via ZCODE_CREDENTIAL_SECRET (host derivation sha256(secret)); source must match cache", async () => {
  const secret = "headless-managed-secret";                 // 任意 utf8：宿主对 env secret 无形状限制
  const key = crypto.createHash("sha256").update(secret).digest();
  Q.setDefaultDecryptCtx({ credsPath: "/t/creds2.json", env: { ZCODE_CREDENTIAL_SECRET: secret }, keyringMod: fakeKeyring(null) });
  await Q.ensureDefaultV2Key();
  assert.equal(Q.decryptValue(v2Envelope(key, "env-token", "env"), KEY), "env-token");
  assert.equal(Q.decryptValue(v2Envelope(key, "env-token", "os"), KEY), null);   // source 不符 → null
});

test("v2 malformed envelopes and unavailable keychain stay fail-closed without retry storm", async () => {
  const mod = fakeKeyring(null);
  Q.setDefaultDecryptCtx({ credsPath: "/t/creds3.json", env: {}, keyringMod: mod });
  await Q.ensureDefaultV2Key();   // keychain 抛错 → 无缓存 + 60 秒失败冷却
  assert.equal(Q.decryptValue("enc:v2:web:" + "a".repeat(24) + ":" + sealV2Raw(V2KEY, "x"), KEY), null);   // 非法 source
  assert.equal(Q.decryptValue("enc:v2:os:zz:" + sealV2Raw(V2KEY, "x"), KEY), null);                        // 非法 keyId
  assert.equal(Q.decryptValue("enc:v2:os", KEY), null);                                                    // 段数不足
  assert.equal(Q.decryptValue(v2Envelope(V2KEY, "x"), KEY), null);                                         // 无缓存
  assert.equal(Q.v2KeyPending(), false);   // 冷却期内不置 pending：调度器回退 60 秒低频
  await Q.ensureDefaultV2Key();            // 冷却期内再预热不得重打 keychain（防 1 秒风暴）
  assert.equal(mod.calls.n, 1);
});

test("v1 path unaffected by the v2 dispatcher", () => {
  assert.equal(Q.decryptValue(encryptValue("still-v1"), KEY), "still-v1");
});

test("v2:os keychain rotation: stale cache invalidated, re-read recovers", async () => {
  const kA = crypto.randomBytes(32), kB = crypto.randomBytes(32);
  const seq = [kA.toString("base64url"), kB.toString("base64url")];
  let calls = 0;
  const mod = { AsyncEntry: class { async getPassword() { return seq[Math.min(calls++, seq.length - 1)]; } } };
  Q.setDefaultDecryptCtx({ credsPath: "/t/rot.json", env: {}, keyringMod: mod });
  const eA = v2Envelope(kA, "tok-a"), eB = v2Envelope(kB, "tok-b");
  await Q.ensureDefaultV2Key();
  assert.equal(Q.decryptValue(eA, null), "tok-a");
  assert.equal(Q.decryptValue(eB, null), null);            // 换钥信封：keyId 失配 → 作废缓存
  await Q.ensureDefaultV2Key();                            // 重读得新钥
  assert.equal(Q.decryptValue(eB, null), "tok-b");         // 运行期自愈，无需重启
  assert.equal(Q.decryptValue(eA, null), null);            // 旧钥信封不再可解
});

test("v2:env secret file via ZCODE_CREDENTIAL_SECRET_FILE; unreadable and out-of-bounds fail closed", async () => {
  const secret = "f".repeat(40);
  const key = crypto.createHash("sha256").update(secret).digest();
  const d = Q.makeHostDecryptor({ credsPath: "/t/c.json", env: { ZCODE_CREDENTIAL_SECRET_FILE: "/t/sec" }, readFileRaw: () => secret, keyringMod: fakeKeyring(null) });
  await d.ensureKey();
  assert.equal(d.decrypt(v2Envelope(key, "tok", "env"), null), "tok");
  const d2 = Q.makeHostDecryptor({ credsPath: "/t/c.json", env: { ZCODE_CREDENTIAL_SECRET_FILE: "/t/sec" }, readFileRaw: () => { throw new Error("EACCES"); }, keyringMod: fakeKeyring(null) });
  await d2.ensureKey();
  assert.equal(d2.ctx.lastError, "managed secret file unreadable");
  assert.equal(d2.decrypt(v2Envelope(key, "tok", "env"), null), null);
  const d3 = Q.makeHostDecryptor({ credsPath: "/t/c.json", env: { ZCODE_CREDENTIAL_SECRET_FILE: "/t/sec" }, readFileRaw: () => "short", keyringMod: fakeKeyring(null) });
  await d3.ensureKey();
  assert.equal(d3.ctx.lastError, "managed secret file length invalid");
  const d4 = Q.makeHostDecryptor({ credsPath: "/t/c.json", env: { ZCODE_CREDENTIAL_SECRET_FILE: "/t/sec" }, readFileRaw: () => "f".repeat(4097), keyringMod: fakeKeyring(null) });
  await d4.ensureKey();
  assert.equal(d4.ctx.lastError, "managed secret file length invalid");   // 上界 4096
});

test("v2 both managed-secret envs set -> misconfigured fail-closed (host-throw mirror)", async () => {
  const d = Q.makeHostDecryptor({ credsPath: "/t/c.json", env: { ZCODE_CREDENTIAL_SECRET: "a", ZCODE_CREDENTIAL_SECRET_FILE: "/t/sec" }, keyringMod: fakeKeyring(V2SECRET) });
  await d.ensureKey();
  assert.equal(d.ctx.lastError, "managed secret misconfigured");
  assert.equal(d.ctx.cache.size, 0);                        // 不落钥、不外发
});

test("v2:os keychain addressing (service/account) and per-credsPath bucketing", async () => {
  const seen = [];
  const mod = { AsyncEntry: class { constructor(service, account) { seen.push([service, account]); } async getPassword() { return V2SECRET; } } };
  const pa = "C:\a\credentials.json", pb = "C:\b\credentials.json";
  const a = Q.makeHostDecryptor({ credsPath: pa, env: {}, keyringMod: mod });
  const b = Q.makeHostDecryptor({ credsPath: pb, env: {}, keyringMod: mod });
  await a.ensureKey(); await b.ensureKey();
  const hex = (x) => crypto.createHash("sha256").update(x).digest("hex");
  assert.deepEqual(seen[0], ["ZCode Credential Encryption", hex(pa)]);
  assert.deepEqual(seen[1], ["ZCode Credential Encryption", hex(pb)]);
  assert.equal(a.ctx.cache.size, 1);
  assert.equal(b.ctx.cache.size, 1);                        // 分桶互不串
  const e = v2Envelope(V2KEY, "tok");
  assert.equal(a.decrypt(e, null), "tok");
  assert.equal(b.decrypt(e, null), "tok");
});

test("v2 truncated-tag and malformed-keychain-secret envelopes stay null", async () => {
  Q.setDefaultDecryptCtx({ credsPath: "/t/tag.json", env: {}, keyringMod: fakeKeyring(V2SECRET) });
  await Q.ensureDefaultV2Key();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", V2KEY, iv);
  const ct = Buffer.concat([c.update("x", "utf8"), c.final()]).toString("base64url");
  const kid = crypto.createHash("sha256").update(V2KEY).digest("hex").slice(0, 24);
  assert.equal(Q.decryptValue("enc:v2:os:" + kid + ":" + iv.toString("base64url") + "." + crypto.randomBytes(12).toString("base64url") + "." + ct, null), null);   // tag 12 字节
  const mod2 = fakeKeyring("short");
  Q.setDefaultDecryptCtx({ credsPath: "/t/shape.json", env: {}, keyringMod: mod2 });
  await Q.ensureDefaultV2Key();
  assert.equal(Q.decryptValue(v2Envelope(V2KEY, "x"), null), null);   // keychain 返回畸形 secret → 冷却，不解
});

test("jwtExpMs reads exp; non-JWT yields null", () => {
  const payload = Buffer.from(JSON.stringify({ exp: 1793176110 })).toString("base64url");
  assert.equal(Q.jwtExpMs("h." + payload + ".s"), 1793176110 * 1000);
  assert.equal(Q.jwtExpMs("opaque-token"), null);
  assert.equal(Q.jwtExpMs(""), null);
});

/* ---------- 归一化 ---------- */
test("normalize: P0 real sample shape (TIME_LIMIT folded to tools, TOKENS_LIMIT window, models from details)", () => {
  const v = Q.normalizeQuotaBody({
    code: 200, msg: "操作成功", success: true,
    data: {
      level: "max",
      limits: [
        { type: "TIME_LIMIT", unit: 5, number: 1, usage: 4000, currentValue: 48, remaining: 3952, percentage: 1, nextResetTime: 1793176110955,
          usageDetails: [{ modelCode: "search-prime", displayName: "Search Prime", usage: 35 }] },
        { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 26, nextResetTime: 1793176110955 },
      ],
    },
  });
  assert.equal(v.level, "max");
  assert.equal(v.windows.fiveHour.percent, 26);
  assert.equal(v.windows.weekly, null);
  assert.equal(v.tools.total, 4000);
  assert.equal(v.tools.used, 48);
  assert.equal(v.tools.resetsAt, 1793176110955);
  assert.deepEqual(v.models, []);   // token 窗 usageDetails 为空；TIME_LIMIT 明细不算模型
  assert.deepEqual(v.unknownUnits, []);
});

test("normalize: percentage precision prefers self-compute; weekly unit=6; details collect models", () => {
  const v = Q.normalizeQuotaBody({ success: true, data: { limits: [
    { type: "tokens_limit", unit: 3, percentage: 1, usage: 4000, currentValue: 48, nextResetTime: 0,
      usageDetails: [{ modelCode: "glm-5.3-flash", displayName: "GLM-5.3-Flash", usage: 12 }, { modelCode: "glm-4.6", displayName: "GLM-4.6", usage: 3 }] },
    { type: "CREDIT_LIMIT", unit: 6, currentValue: 3, usage: 25 },
  ] } });
  assert.equal(v.windows.fiveHour.percent, 1.2);       // 48/4000 自算，不吃整数 1
  assert.equal(v.windows.fiveHour.resetsAt, null);      // 0 = 无重置（滚动窗）
  assert.equal(v.windows.weekly.percent, 12);           // 3/25，无 percentage 字段
  assert.deepEqual(v.models, ["GLM-5.3-Flash", "GLM-4.6"]);
});

test("normalize: unknown unit discarded with trace; missing-unit fallback fills fiveHour first (no reset first)", () => {
  const v = Q.normalizeQuotaBody({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", unit: 9, percentage: 40, nextResetTime: 1793176110955 },   // 未知 unit：丢弃留痕
    { type: "TOKENS_LIMIT", percentage: 10, nextResetTime: 1793176110999 },           // 缺 unit，有 reset → weekly 位
    { type: "TOKENS_LIMIT", percentage: 5 },                                          // 缺 unit，无 reset → fiveHour 位
  ] } });
  assert.deepEqual(v.unknownUnits, [9]);
  assert.equal(v.windows.fiveHour.percent, 5);
  assert.equal(v.windows.weekly.percent, 10);
});

test("normalize: weekly resets before five-hour at period end stays classified by unit (issue #3036 trap)", () => {
  const v = Q.normalizeQuotaBody({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 60, nextResetTime: 2000000000000 },
    { type: "TOKENS_LIMIT", unit: 6, percentage: 10, nextResetTime: 1000000000000 },
  ] } });
  assert.equal(v.windows.fiveHour.percent, 60);
  assert.equal(v.windows.weekly.percent, 10);
});

test("normalize: reset seconds auto-scale; string passthrough; no-plan envelope zh/en; other business error is retryable", () => {
  const v = Q.normalizeQuotaBody({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 1, nextResetTime: 1793176110 },
  ] } });
  assert.equal(v.windows.fiveHour.resetsAt, 1793176110 * 1000);
  const v2 = Q.normalizeQuotaBody({ success: true, data: { limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 1, nextResetTime: "2026-10-28T08:28:00Z" },
  ] } });
  assert.equal(v2.windows.fiveHour.resetsAt, "2026-10-28T08:28:00Z");

  assert.deepEqual(Q.normalizeQuotaBody({ code: 500, msg: "当前用户不存在coding plan", success: false }), { noPlan: true });
  assert.deepEqual(Q.normalizeQuotaBody({ code: 500, msg: "no coding plan not found for user", success: false }), { noPlan: true });
  assert.throws(() => Q.normalizeQuotaBody({ code: 500, msg: "内部服务错误", success: false }),
    (e) => e.code === "network_error");
  assert.throws(() => Q.normalizeQuotaBody({ success: true, data: {} }), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeQuotaBody(null), (e) => e.code === "parse_error");
});

test("resolveWanted: builtin families, team, custom provider", () => {
  assert.deepEqual(Q.resolveWanted("account:bigmodel-individual-coding-plan"), { family: "bigmodel" });
  assert.deepEqual(Q.resolveWanted("account:zai-pro-coding-plan"), { family: "zai" });
  assert.deepEqual(Q.resolveWanted("account:bigmodel-team-coding-plan"), { family: "bigmodel", team: true });
  assert.equal(Q.resolveWanted("new-provider"), null);
  assert.equal(Q.resolveWanted(""), null);
  assert.deepEqual(Q.resolveWanted("bigmodel-api"), { family: "bigmodel" });
  assert.deepEqual(Q.resolveWanted("bigmodel-api-2"), { family: "bigmodel" });
  assert.deepEqual(Q.resolveWanted("zai-api"), { family: "zai" });
  assert.equal(Q.resolveWanted("bigmodel-api-x"), null);
  assert.equal(Q.resolveWanted("my-bigmodel-api"), null);
});

/* ---------- 客户端状态机（注入 now/fetch/readFile） ---------- */
function deferred() {
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise: p, resolve, reject };
}
function fakeRes(status, body, headers) {
  return {
    status,
    headers: { get: (k) => ((headers || {})[String(k).toLowerCase()]) || null },
    text: async () => body,
  };
}
const flush = () => new Promise((r) => setTimeout(r, 5));
const OK_BODY = JSON.stringify({ success: true, data: { level: "max", limits: [
  { type: "TOKENS_LIMIT", unit: 3, percentage: 26, nextResetTime: 1793176110955 },
] } });
const T0 = 1700000000000;
const BIGMODEL_URL = "https://bigmodel.cn/api/monitor/usage/quota/limit";

/* credsRef.value 可变：模拟 credentials.json 刷新（密文变化） */
function makeClient({ creds, env } = {}) {
  const credsRef = { value: creds };
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}),   // 解密密钥与夹具加密同源
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    readFile: () => {
      if (credsRef.value === undefined || credsRef.value === null) throw new Error("ENOENT");
      return credsRef.value;
    },
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/biz/subscription/list") >= 0) {
        return Promise.resolve(fakeRes(200, SUB_OK));   // makeClient 场景默认订阅可用；订阅专项用例自建 client
      }
      const d = deferred();
      calls.push({ url, auth: init.headers.authorization, redirect: init.redirect, d });
      return d.promise;
    },
  });
  return { client, clock, calls, credsRef };
}
const CRED_FILE = (token) => ({ "oauth:bigmodel:access_token": encryptValue(token || "jwt.test.token") });

test("client: happy path with bare authorization header, TTL gate, view shape", async () => {
  const { client, clock, calls } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, BIGMODEL_URL);
  assert.equal(calls[0].auth, "jwt.test.token");          // bigmodel 裸头，无 Bearer
  assert.equal(calls[0].redirect, "manual");
  calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.providerId, "account:bigmodel-individual-coding-plan");
  assert.equal(v.level, "max");
  assert.equal(v.windows.fiveHour.percent, 26);
  assert.equal(v.stale, false);
  clock.t += Q.TTL_MS - 1;
  client.tick();
  assert.equal(calls.length, 1);                          // TTL 内不重复请求
  clock.t += 2;
  client.tick();
  assert.equal(calls.length, 2);                          // 过期重查
  calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
});

test("client: 401 freezes; credential refresh (ciphertext change) unfreezes; stale flag after TTL", async () => {
  const { client, clock, calls, credsRef } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  calls[0].d.resolve(fakeRes(401, "{}"));
  await flush();
  assert.equal(client.view().status, "auth_failed");
  clock.t += 60 * 60 * 1000;
  client.tick();
  assert.equal(calls.length, 1);                          // 冻结：不再请求
  client.credentialsChanged();
  client.tick();                                          // 密文没变：仍冻结
  assert.equal(calls.length, 1);
  credsRef.value = CRED_FILE("jwt.renewed.token");        // 宿主刷新了 token（新密文）
  client.credentialsChanged();
  client.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].auth, "jwt.renewed.token");
  calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
  clock.t += Q.TTL_MS + 1;
  assert.equal(client.view().stale, true);
});

test("hostCredDecrypt: zcodejwttoken / oauth:active_provider 不是额度端点认的业务 token，绝不作回退源（实测 401）", () => {
  let decrypted = [];
  const dec = (enc) => { decrypted.push(enc); return "PLAIN." + enc; };
  for (const fam of ["bigmodel", "zai"]) {
    const raw = { zcodejwttoken: "enc:v1:session.jwt", "oauth:active_provider": fam };
    assert.equal(Q.hostCredDecrypt(raw, fam, "oauth:" + fam + ":access_token", ENV, dec), null, fam + "：只剩会话 JWT 与 active_provider 时按未配置处理");
  }
  assert.deepEqual(decrypted, [], "会话 JWT 与 active_provider 不被解密，更不会被当成 Bearer 外发");
  assert.equal(Q.hostCredDecrypt({ "oauth:zai_cn:access_token": "Z" }, "zai", "oauth:zai:access_token", ENV, dec).token, "PLAIN.Z", "对照组：回退白名单里的新式键照常解出");
});

test("client: 宿主 3.18+ 新式登录态键回退（issue #391）——旧键缺席改读 linked_bigmodel/zai_cn，旧键在场行为不变", async () => {
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  /* ① 旧平铺键缺席：回退 oauth:linked_bigmodel 信封（解 JSON 取 accessToken），裸头命中 */
  const a = makeClient({ creds: { "oauth:linked_bigmodel": encryptValue(linkedJson("linked.jwt.token")) } });
  a.client.noteProvider("account:bigmodel-individual-coding-plan");
  a.client.tick();
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].auth, "linked.jwt.token");
  a.calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(a.client.view().status, "ok");
  /* ② 指纹跟随实际命中的回退信封：401 冻结后宿主换发（新信封）凭据变化即解冻重查 */
  a.clock.t += Q.TTL_MS + 1;
  a.client.tick();
  assert.equal(a.calls.length, 2);
  a.calls[1].d.resolve(fakeRes(401, "{}"));
  await flush();
  assert.equal(a.client.view().status, "auth_failed");
  a.credsRef.value = { "oauth:linked_bigmodel": encryptValue(linkedJson("linked.jwt.renewed")) };
  a.client.credentialsChanged();
  a.client.tick();
  assert.equal(a.calls.length, 3);
  assert.equal(a.calls[2].auth, "linked.jwt.renewed");
  a.calls[2].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(a.client.view().status, "ok");
  /* ③ 旧键在场时优先旧键：行为与指纹来源完全不变 */
  const b = makeClient({ creds: {
    "oauth:bigmodel:access_token": encryptValue("legacy.jwt.token"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.jwt.token")),
  } });
  b.client.noteProvider("account:bigmodel-individual-coding-plan");
  b.client.tick();
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].auth, "legacy.jwt.token");
  b.calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  /* ③' 旧键为空串等同缺席：文档声明的「缺失或空串才回退」 */
  const e = makeClient({ creds: {
    "oauth:bigmodel:access_token": "",
    "oauth:linked_bigmodel": encryptValue(linkedJson("empty.legacy.tok")),
  } });
  e.client.noteProvider("account:bigmodel-individual-coding-plan");
  e.client.tick();
  assert.equal(e.calls.length, 1);
  assert.equal(e.calls[0].auth, "empty.legacy.tok");
  e.calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  /* ④ 回退信封解不出可用 token（非 JSON / accessToken 缺失或非字符串）按 decryptFailed 降级，零请求 */
  for (const bad of ["not-json{", JSON.stringify({ userId: "u1", accessToken: 42 }), JSON.stringify({ userId: "u1" })]) {
    const c = makeClient({ creds: { "oauth:linked_bigmodel": encryptValue(bad) } });
    c.client.noteProvider("account:bigmodel-individual-coding-plan");
    c.client.tick();
    assert.equal(c.calls.length, 0, bad);
    assert.equal(c.client.view().status, "not_configured", bad);
    assert.equal(c.client.view().error, "credential decrypt failed", bad);
  }
  /* ⑤ zai 家族旧键缺席回退 oauth:zai_cn:access_token（信封即 token 本体），Bearer 头 */
  const d = makeClient({ creds: { "oauth:zai_cn:access_token": encryptValue("zai.cn.tok") } });
  d.client.noteProvider("account:zai-pro-coding-plan");
  d.client.tick();
  assert.equal(d.calls.length, 1);
  assert.equal(d.calls[0].auth, "Bearer zai.cn.tok");
  d.calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
});

test("client: 宿主 4.x 旧键在场但被服务端判死（HTTP 200+code 401 登录状态已过期）——自动改用新式键重试并记住偏好；业务 auth 改判 auth_failed（2026-12-10 现场）", async () => {
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  const DEAD_BODY = JSON.stringify({ code: 401, msg: "登录状态已过期", success: false });
  /* ① 旧键发第一枪 → 业务 401 → 新式键重试命中 → ok；下一轮直接走新式键（偏好记住，不再打旧键） */
  const a = makeClient({ creds: {
    "oauth:bigmodel:access_token": encryptValue("legacy.dead.tok"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.live.tok")),
  } });
  a.client.noteProvider("account:bigmodel-individual-coding-plan");
  a.client.tick();
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].auth, "legacy.dead.tok");
  a.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(a.calls.length, 2, "auth 判死自动用新式键重试");
  assert.equal(a.calls[1].auth, "linked.live.tok");
  a.calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(a.client.view().status, "ok");
  a.clock.t += Q.TTL_MS + 1;
  a.client.tick();
  assert.equal(a.calls.length, 3);
  assert.equal(a.calls[2].auth, "linked.live.tok", "偏好记住：后续轮直接走新式键");
  a.calls[2].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  /* ② 新式键也判死：错误按其分类结算（auth_failed 冻结），不陷旧键循环 */
  const b = makeClient({ creds: {
    "oauth:bigmodel:access_token": encryptValue("legacy.dead.tok"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.dead.tok")),
  } });
  b.client.noteProvider("account:bigmodel-individual-coding-plan");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(b.calls.length, 2);
  b.calls[1].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(b.client.view().status, "auth_failed");
  /* ③ 只有旧键：业务 401 判 auth_failed（原 network_error 文案误导「网络错误」），无新式键可试不空转 */
  const c = makeClient({ creds: CRED_FILE("legacy.dead.tok") });
  c.client.noteProvider("account:bigmodel-individual-coding-plan");
  c.client.tick();
  c.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(c.client.view().status, "auth_failed");
  assert.equal(c.client.view().error, "business 401: 登录状态已过期");
  assert.equal(c.calls.length, 1);
  /* ④ 新式键信封解不出 token：failover 不发第二次请求 */
  const f = makeClient({ creds: {
    "oauth:bigmodel:access_token": encryptValue("legacy.dead.tok"),
    "oauth:linked_bigmodel": encryptValue("not-json{"),
  } });
  f.client.noteProvider("account:bigmodel-individual-coding-plan");
  f.client.tick();
  f.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.client.view().status, "auth_failed");
  /* ⑤ zai 家族同链：旧键死 → zai_cn 键接上（Bearer 头） */
  const g = makeClient({ creds: {
    "oauth:zai:access_token": encryptValue("zai.dead.tok"),
    "oauth:zai_cn:access_token": encryptValue("zai.cn.live.tok"),
  } });
  g.client.noteProvider("account:zai-pro-coding-plan");
  g.client.tick();
  assert.equal(g.calls.length, 1);
  assert.equal(g.calls[0].auth, "Bearer zai.dead.tok");
  g.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(g.calls.length, 2);
  assert.equal(g.calls[1].auth, "Bearer zai.cn.live.tok");
  g.calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(g.client.view().status, "ok");
  /* ⑥ normalize 层：业务 401/登录态失效改判 auth_failed；普通业务错误维持 network_error */
  assert.throws(() => Q.normalizeQuotaBody({ code: 401, msg: "登录状态已过期", success: false }),
    (err) => err.code === "auth_failed" && /登录状态已过期/.test(err.message));
  assert.throws(() => Q.normalizeQuotaBody({ msg: "请先登录", success: false }),
    (err) => err.code === "auth_failed");
  assert.throws(() => Q.normalizeQuotaBody({ code: 500, msg: "内部服务错误", success: false }),
    (err) => err.code === "network_error");
});

test("client: 双键同轮俱死后冻结——宿主只刷新新式键（旧键停更）也要解冻，下一轮回退即命中（每日巡检 WDA-208）", async () => {
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  const DEAD_BODY = JSON.stringify({ code: 401, msg: "登录状态已过期", success: false });
  /* 「键没变」必须复用同一份密文：encryptValue 每次产生新密文，重新加密等于换了一把键 */
  const legacyEnc = encryptValue("legacy.dead.tok");
  const linkedDeadEnc = encryptValue(linkedJson("linked.dead.tok"));
  const a = makeClient({ creds: {
    "oauth:bigmodel:access_token": legacyEnc,
    "oauth:linked_bigmodel": linkedDeadEnc,
  } });
  a.client.noteProvider("account:bigmodel-individual-coding-plan");
  a.client.tick();
  a.calls[0].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  a.calls[1].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(a.client.view().status, "auth_failed");
  assert.equal(a.calls.length, 2);
  /* 冻结期间只动了别的家族的凭据：本族两把键的密文都没变，不得解冻空转 */
  a.clock.t += 60 * 60 * 1000;
  a.credsRef.value = {
    "oauth:bigmodel:access_token": legacyEnc,
    "oauth:linked_bigmodel": linkedDeadEnc,
    "oauth:zai:access_token": encryptValue("zai.somewhere.tok"),
  };
  a.client.credentialsChanged();
  a.client.tick();
  assert.equal(a.calls.length, 2, "无关凭据变化不解冻");
  /* 离线数日后回来：宿主刷新了登录态——4.x 只写新式键，旧键一个字节都没变 */
  a.clock.t += 3 * 24 * 3600 * 1000;
  a.credsRef.value["oauth:linked_bigmodel"] = encryptValue(linkedJson("linked.renewed.tok"));
  a.client.credentialsChanged();
  a.client.tick();
  assert.equal(a.calls.length, 3, "新式键被宿主刷新即解冻重查");
  assert.equal(a.calls[2].auth, "legacy.dead.tok", "冻结前没记住偏好：第一枪仍是旧键");
  a.calls[2].d.resolve(fakeRes(200, DEAD_BODY));
  await flush();
  assert.equal(a.calls.length, 4, "旧键判死 → 回退新式键");
  assert.equal(a.calls[3].auth, "linked.renewed.tok");
  a.calls[3].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(a.client.view().status, "ok");
  a.clock.t += Q.TTL_MS + 1;
  a.client.tick();
  assert.equal(a.calls[4].auth, "linked.renewed.tok", "偏好记住：后续轮直接走新式键");
  a.calls[4].d.resolve(fakeRes(200, OK_BODY));
  await flush();
});

test("client: no-plan freezes; manual refresh forces; env key overrides decrypt", async () => {
  const { client, calls } = makeClient({
    creds: null,
    env: { ZCODE_BIGMODEL_USAGE_API_KEY: "sk-env-key" },
  });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].auth, "sk-env-key");              // env key 优先于宿主凭据
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: 500, msg: "当前用户不存在coding plan", success: false })));
  await flush();
  assert.equal(client.view().status, "no_plan");
  client.tick();
  assert.equal(calls.length, 1);                          // 冻结
  client.refresh();                                       // 手动刷新绕过冻结
  assert.equal(calls.length, 2);
  calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
});

test("client: zai family uses Bearer; 429 reads retry-after; backoff ladder on network error", async () => {
  const { client, clock, calls } = makeClient({ creds: { "oauth:zai:access_token": encryptValue("zai.tok") } });
  client.noteProvider("account:zai-pro-coding-plan");
  client.tick();
  assert.equal(calls[0].url, "https://api.z.ai/api/monitor/usage/quota/limit");
  assert.equal(calls[0].auth, "Bearer zai.tok");
  calls[0].d.resolve(fakeRes(429, "{}", { "retry-after": "120" }));
  await flush();
  assert.equal(client.view().status, "rate_limited");
  clock.t += 119 * 1000;
  client.tick();
  assert.equal(calls.length, 1);
  clock.t += 2 * 1000;
  client.tick();
  assert.equal(calls.length, 2);
  calls[1].d.reject(new Error("ECONNRESET"));
  await flush();
  assert.equal(client.view().status, "network_error");
  clock.t += 30 * 1000;                                   // 第一档退避 30s
  client.tick();
  assert.equal(calls.length, 3);
  calls[2].d.reject(new Error("ECONNRESET"));
  await flush();
  clock.t += 2 * 60 * 1000;                               // 第二档 2min
  client.tick();
  assert.equal(calls.length, 4);
});

test("client: not_configured / decrypt failure fail-closed; unsupported team & custom provider", () => {
  const a = makeClient({ creds: null });
  a.client.noteProvider("account:bigmodel-individual-coding-plan");
  a.client.tick();
  assert.equal(a.client.view().status, "not_configured");
  assert.equal(a.calls.length, 0);

  const b = makeClient({ creds: { "oauth:bigmodel:access_token": "enc:v1:broken.value.here" } });
  b.client.noteProvider("account:bigmodel-individual-coding-plan");
  b.client.tick();
  assert.equal(b.client.view().status, "not_configured");
  assert.equal(b.client.view().error, "credential decrypt failed");
  assert.equal(b.calls.length, 0);

  const c = makeClient({ creds: CRED_FILE() });
  c.client.noteProvider("account:bigmodel-team-coding-plan");
  c.client.tick();
  /* 团队套餐（v331）：无选择（setting.json 无团队项）按未配置降级，fail-closed 零请求 */
  assert.equal(c.client.view().status, "not_configured");
  assert.equal(c.calls.length, 0);
  c.client.noteProvider("new-provider");
  c.client.tick();
  assert.equal(c.client.view().reason, "provider");
  assert.equal(c.calls.length, 0);
});

test("client: JWT near-expiry skips fetch (waits for host refresh); fresh JWT fetches", async () => {
  const soonJwt = "h." + Buffer.from(JSON.stringify({ exp: (T0 + 60 * 1000) / 1000 })).toString("base64url") + ".s";
  const a = makeClient({ creds: CRED_FILE(soonJwt) });
  a.client.noteProvider("account:bigmodel-individual-coding-plan");
  a.client.tick();
  assert.equal(a.calls.length, 0);                        // 临期（<2min）不发请求
  assert.equal(a.client._state.nextAt, T0 + 5 * 60 * 1000);

  const freshJwt = "h." + Buffer.from(JSON.stringify({ exp: (T0 + 3600 * 1000) / 1000 })).toString("base64url") + ".s";
  const b = makeClient({ creds: CRED_FILE(freshJwt) });
  b.client.noteProvider("account:bigmodel-individual-coding-plan");
  b.client.tick();
  assert.equal(b.calls.length, 1);
  b.calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(b.client.view().status, "ok");
});

test("client: provider switch mid-flight bumps epoch; late response of old pool is dropped", async () => {
  const { client, calls, credsRef } = makeClient({ creds: CRED_FILE() });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  assert.equal(calls.length, 1);
  client.noteProvider("account:zai-pro-coding-plan");     // 在途时切换 family
  client.tick();                                          // zai 凭据不在虚拟文件 → not_configured，不新发
  assert.equal(calls.length, 1);
  assert.equal(client.view().status, "not_configured");
  calls[0].d.resolve(fakeRes(200, OK_BODY));              // bigmodel 的旧响应迟到
  await flush();
  assert.equal(client.view().status, "not_configured");   // 被代际守卫丢弃，未覆盖新状态
  assert.equal(client.view().windows, undefined);
  credsRef.value = { "oauth:zai:access_token": encryptValue("zai.tok") };
  client.credentialsChanged();
  client.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://api.z.ai/api/monitor/usage/quota/limit");
  calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
});

test("client: same-family model switch keeps provider string (no churn), custom base URL from env", async () => {
  const { client, calls } = makeClient({ creds: CRED_FILE(), env: { ZCODE_BIGMODEL_USAGE_QUOTA_URL: "https://bigmodel.cn/api/monitor/usage/quota/limit" } });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.noteProvider("account:bigmodel-individual-coding-plan");   // 同串重复：无动作
  client.tick();
  assert.equal(calls.length, 1);
  client.dispose();   // 中止在途，无异常
});

/* ---------- 订阅元数据（v95.1：BigModel 套餐 version/productName/valid） ---------- */
const SUB_OK = JSON.stringify({ code: 200, success: true, data: [{
  id: "280777", agreementNo: "0b7ab55f", orderNo: "2026022825451fef",   // 敏感字段：解析必须丢弃
  productId: "product-7fd668", productName: "GLM Coding Max", version: "V1",
  status: "VALID", inCurrentPeriod: true, valid: "2026-02-28 16:28:31-2027-02-28 10:00:00",
  nextRenewTime: "2027-02-28", autoRenew: 0,
}] });

test("normalizeSubscriptionPlan: whitelist fields, valid-range parse, no-plan/ambiguity fail-closed", () => {
  const plan = Q.normalizeSubscriptionPlan(JSON.parse(SUB_OK), Date.parse("2026-10-22T04:00:00Z"));
  /* A03 additive：validStartMs/renewBoundaryMs（服务端日历 Asia/Shanghai 精确时刻）随白名单一起透出 */
  assert.deepEqual(plan, { version: "V1", productName: "GLM Coding Max", validStart: "2026-02-28", validEnd: "2027-02-28",
    validStartMs: 1772267311000, renewBoundaryMs: 1803830400000 });
  assert.ok(!JSON.stringify(plan).includes("orderNo") && !JSON.stringify(plan).includes("agreementNo"), "敏感字段不保留");
  assert.equal(Q.normalizeSubscriptionPlan({ data: [] }), null);                       // 无生效订阅
  assert.equal(Q.normalizeSubscriptionPlan({ data: [{ status: "EXPIRED", inCurrentPeriod: false }] }), null);
  assert.equal(Q.normalizeSubscriptionPlan({ data: [{ status: "VALID", inCurrentPeriod: true, productName: "A", version: "V1" },
    { status: "VALID", inCurrentPeriod: true, productName: "B", version: "V2" }] }), null);   // 多条生效：歧义不猜
  assert.equal(Q.normalizeSubscriptionPlan(null), null);
  assert.equal(Q.normalizeSubscriptionPlan({ data: {} }), null);
});

test("client: bigmodel fetch pulls subscription in parallel; plan lands in view(); zai skips it", async () => {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    readFile: () => CRED_FILE("jwt.test.token"),
    fetchImpl: (url, init) => {
      const d = deferred();
      calls.push({ url, init, d });
      return d.promise;
    },
  });
  clock.t = Date.parse("2026-10-22T04:00:00Z");   // 注入时钟落在订阅周期内：日期随 j.now() 贯穿
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  assert.equal(calls.length, 2, "额度+订阅并行");
  assert.ok(calls.some((c) => c.url.endsWith("/api/monitor/usage/quota/limit")));
  assert.ok(calls.some((c) => c.url.endsWith("/api/biz/subscription/list")));
  for (const c of calls) c.d.resolve(fakeRes(200, c.url.includes("subscription") ? SUB_OK : OK_BODY));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.plan.productName, "GLM Coding Max");
  assert.equal(v.plan.version, "V1");
  assert.equal(v.plan.validStart, "2026-02-28");
  assert.equal(v.plan.validEnd, "2027-02-28");

  // v790（#923）：凭据是宿主登录态时，套餐生效日一落地就多拉一条官方套餐消耗（宿主令牌兜底，同一把令牌）。
  // 它的成败与冷却由 tests/quota-official-plan.test.cjs 验；这里只钉「拉了、用的是宿主令牌」，并让它一直悬着
  // （在途不清 → 后续 tick 不重发），下面的计数只数额度与订阅两条主链。
  const isOfficial = (c) => c.url.includes("/api/monitor/token-usage/usage-detail");
  const main = () => calls.filter((c) => !isOfficial(c));
  const official = calls.filter(isOfficial);
  assert.equal(official.length, 1, "官方套餐消耗：套餐落地后拉一条");
  assert.equal(official[0].init.headers.authorization, "jwt.test.token", "官方套餐消耗用的是宿主登录态那把令牌");

  // 时钟越过续费日（同一陈旧行）：日期隐藏而非显示下一年
  clock.t = Date.parse("2027-06-01T04:00:00Z");
  client.tick();
  assert.equal(main().length, 4);
  for (const c of main().slice(2)) {
    c.d.resolve(fakeRes(200, c.url.includes("subscription") ? SUB_OK : OK_BODY));
  }
  await flush();
  assert.equal(client.view().plan.validEnd, "", "clock past renewal hides dates");

  // 订阅端点失败：额度照常、plan 丢弃
  clock.t += Q.TTL_MS + 1;
  client.tick();
  assert.equal(main().length, 6);
  assert.equal(calls.filter(isOfficial).length, 1, "在途未回：官方套餐消耗不重发");
  for (const c of main().slice(4)) {
    c.d.resolve(c.url.includes("subscription") ? fakeRes(404, "{}") : fakeRes(200, OK_BODY));
  }
  await flush();
  assert.equal(client.view().status, "ok");
  assert.equal(client.view().plan, null, "订阅失败静默降级");
});

test("client: zai family does not fetch subscription endpoint", async () => {
  const { client, calls } = makeClient({ creds: { "oauth:zai:access_token": encryptValue("zai.tok") } });
  client.noteProvider("account:zai-pro-coding-plan");
  client.tick();
  assert.equal(calls.length, 1, "仅额度一个请求");
  assert.ok(calls[0].url.includes("api.z.ai"));
  calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
  assert.equal(client.view().plan, null);
});

/* ---------- 自定义 provider 余额（v96.2：官方域直连 + OpenAI legacy 探测） ---------- */
function customCfgFile(entries) {
  return { config: { providerConfigRules: { providerRules: entries.map(([id, baseUrl, apiKey, name]) => (
    { providerId: id, providerName: name || id, config: { api: { type: "openai-chat-completions", baseUrl }, access: { type: "api-key", apiKey } } }
  )) } } };
}
const CUSTOM_OK_BODY = JSON.stringify({ success: true, data: { level: "", limits: [] } });

test("custom provider: deleting and recreating the cfg between calls with the same mtime/size does not revive a stale cache", (t) => {
  const fs = require("fs");
  const os = require("os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-qs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg = path.join(dir, "provider_config.json");
  const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
  const write = (host) => fs.writeFileSync(cfg, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "relay-provider", providerName: "relay", config: { api: { type: "openai-chat-completions", baseUrl: "https://" + host + "/v1" }, access: { type: "api-key", apiKey: "sk-x" } } },
  ] } } }));
  const fixed = 1700000002;   // 整秒：重建后 mtimeMs 可逐位相同；Windows 文件隧道化复用 birthtime，stamp 靠 ino/dev 判别重建
  write("relay0.example.com");
  fs.utimesSync(cfg, fixed, fixed);
  assert.equal(Q.resolveCustomProvider("relay-provider", read, cfg, "").baseUrl, "https://relay0.example.com/v1");
  const before = fs.statSync(cfg);
  fs.rmSync(cfg);   // 删除重建：writeFileSync 原地截断不换文件实例，不能代表隧道化场景
  write("relay9.example.com");   // 同长度替换：size 相同，缓存只能靠文件实例识别重建
  fs.utimesSync(cfg, fixed, fixed);
  const afterStat = fs.statSync(cfg);
  assert.equal(afterStat.size, before.size);
  assert.equal(afterStat.mtimeMs, before.mtimeMs);
  assert.equal(Q.resolveCustomProvider("relay-provider", read, cfg, "").baseUrl, "https://relay9.example.com/v1");
});

test("custom provider: official host (DeepSeek) hits its balance endpoint; view exposes balance", async () => {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => { throw new Error("ENOENT"); },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url) => {
      const d = deferred();
      calls.push({ url, d });
      return d.promise;
    },
  });
  // readFile 被凭据路径占用：这里凭据直接抛 ENOENT 即可（自定义分支不读凭据文件），
  // 但 resolveCustomProvider 也用同一 readFile —— 改为按路径分流。
  void client;
  const client2 = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    readFile: (p) => (p.endsWith("credentials.json") ? (() => { throw new Error("ENOENT"); })() : customCfgFile([["new-provider-4", "https://api.deepseek.com/v1", "sk-cfg-key"]])),
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url) => {
      const d = deferred();
      calls.push({ url, d });
      return d.promise;
    },
  });
  client2.noteProvider("new-provider-4");
  client2.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ is_available: true, balance_infos: [
    { currency: "CNY", total_balance: "110.00", granted_balance: "0.00", topped_up_balance: "110.00" },
  ] })));
  await flush();
  const v = client2.view();
  assert.equal(v.status, "ok");
  assert.deepEqual({ amount: v.balance.amount, currency: v.balance.currency }, { amount: 110, currency: "CNY" });
  assert.equal(v.windows, undefined);
  assert.equal(v.balance.parts, undefined, "granted=0 不拆分（parts 字段缺省，与 0 区分）");
});

test("custom provider: an enc: envelope in provider_config is not a credential — nothing is sent (gate mirrors model-puller, issue #440)", async () => {
  /* 复盘第 2 轮（增强链）：额度链读 provider_config 时此前不拦 enc:——密文会原样进 Authorization
   * 发往中转或官方域，换回 401 后冻结到凭据指纹变化。与 model-puller 规则路径同闸：按未配置处理。 */
  for (const key of ["enc:v2:os:k:iv.tag.ct", "  enc:v2:os:k:iv.tag.ct "]) {
    const { client, calls } = adapterClient({ cfgEntries: [["ds", "https://api.deepseek.com/v1", key]] });
    client.noteProvider("ds");
    client.tick();
    assert.equal(calls.length, 0, JSON.stringify({ key, urls: calls.map((c) => c.url) }));
    assert.equal(client.view().status, "not_configured", JSON.stringify({ key, status: client.view().status }));
  }
  /* 真实 key 两侧的空白被裁掉再发（宿主 schema 不 trim，粘贴常带尾随空白）： */
  const { client, calls } = adapterClient({ cfgEntries: [["ds", "https://api.deepseek.com/v1", "  sk-ds  "]] });
  client.noteProvider("ds");
  client.tick();
  assert.equal(calls.length, 1, JSON.stringify(calls.map((c) => c.url)));
  assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
  assert.equal(calls[0].auth, "Bearer sk-ds", "padded real key is trimmed before it is sent");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ is_available: true, balance_infos: [
    { currency: "CNY", total_balance: "1.00", granted_balance: "0.00", topped_up_balance: "1.00" },
  ] })));
  await flush();
  assert.equal(client.view().status, "ok");
});

test("custom provider: OpenAI legacy gateway with a finite pool computes remaining; unlimited pool stays hidden", async () => {
  const mk = (hard, totalUsage) => {
    const client = Q.createQuotaClient({
      env: Object.assign({}, ENV), now: () => T0,
      credsPath: "/virtual/credentials.json",
      readFile: (p) => (p.endsWith("credentials.json") ? (() => { throw new Error("ENOENT"); })() : customCfgFile([["gw1", "https://relay.example.com/v1", "sk-relay"]])),
      customCfgPath: "/virtual/provider_config.json",
      fetchImpl: (url) => Promise.resolve(fakeRes(200, url.endsWith("/subscription")
        ? JSON.stringify({ hard_limit_usd: hard })
        : JSON.stringify({ total_usage: totalUsage }))),
    });
    client.noteProvider("gw1");
    client.tick();
    return { client };
  };
  const a = mk(100, 2500);                       // $100 池，已用 $25
  await flush();
  assert.deepEqual(
    { a: a.client.view().balance.amount, c: a.client.view().balance.currency },
    { a: 75, c: "USD" });
  // 无限池（≥1e8，实测 OpenHubs 即此类）→ unsupported，chip 隐藏
  const b = mk(100000000, 0);
  await flush();
  assert.equal(b.client.view().status, "unsupported");
  assert.equal(b.client.view().reason, "gateway");
});

/* ---------- 阶段 B/C 适配器专项（各家真实形状夹具 + 陷阱断言） ---------- */
function adapterClient({ cfgEntries, secrets, env } = {}) {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) { throw new Error("ENOENT"); }
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return customCfgFile(cfgEntries || []);
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url, opts) => {
      const d = deferred();
      calls.push({ url, d, auth: opts && opts.headers && (opts.headers.authorization || opts.headers.Authorization) });
      return d.promise;
    },
  });
  return { client, clock, calls };
}

test("minimax: remaining% flipped to used%, weekly only when status==1, status==3 skipped", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["mm", "https://api.minimaxi.com/v1", "sk-mm"]] });
  client.noteProvider("mm");
  client.tick();
  assert.equal(calls[0].url, "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({
    base_resp: { status_code: 0, status_msg: "success" },
    model_remains: [
      { model_name: "video", current_interval_remaining_percent: 50 },
      { model_name: "general", current_interval_remaining_percent: 62, end_time: 1793176110955,
        current_weekly_status: 1, current_weekly_remaining_percent: 88, weekly_end_time: 1793262510955 },
    ],
  })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 38);     // 100-62 已用%
  assert.equal(v.windows.weekly.percent, 12);       // 100-88
  // weekly_status==3（无周限额，remaining 恒 100）：跳过不误显
  client.refreshSource("minimax"); void client.refresh; client.tick(true);
  await flush();
  const c2 = adapterClient({ cfgEntries: [["mm", "https://api.minimaxi.com/v1", "sk-mm"]] });
  c2.client.noteProvider("mm");
  c2.client.tick();
  c2.calls[0].d.resolve(fakeRes(200, JSON.stringify({
    base_resp: { status_code: 0 },
    model_remains: [{ model_name: "general", current_interval_remaining_percent: 62, end_time: 1, current_weekly_status: 3, current_weekly_remaining_percent: 100 }],
  })));
  await flush();
  assert.ok(!c2.client.view().windows.weekly, "status==3 不出周窗");
});

test("kimi: subscription shape (remaining 制) with KimiCLI UA; 401 falls back to moonshot PAYG balance", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["kimi", "https://api.kimi.com", "sk-kimi-coding"]] });
  client.noteProvider("kimi");
  client.tick();
  assert.equal(calls[0].url, "https://api.kimi.com/coding/v1/usages");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({
    limits: [{ detail: { limit: 200, remaining: 150, resetTime: 1793176110 } }],
    usage: { limit: 1000, remaining: 400, resetTime: 1793262510 },
  })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 25);   // (200-150)/200
  assert.equal(v.windows.weekly.percent, 60);     // (1000-400)/1000

  const b = adapterClient({ cfgEntries: [["kimi2", "https://api.kimi.com", "sk-payg"]] });
  b.client.noteProvider("kimi2");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(401, "{}"));   // 非订阅 Key
  await flush();
  // 回落链：/usages 401 → /usage 也试？authish 直接 break → PAYG
  const paygCalls = b.calls.filter((c) => c.url.indexOf("moonshot") >= 0);
  assert.ok(paygCalls.length >= 1, "回落 moonshot 余额端点");
  paygCalls[paygCalls.length - 1].d.resolve(fakeRes(200, JSON.stringify({ available_balance: 12345 })));
  await flush();
  const vb = b.client.view();
  assert.equal(vb.status, "ok");
  assert.equal(vb.balance.amount, 123.45, "人民币分→元");
});

/* ---------- Kimi 窗口三来源（形状转写自 magpie readKimiCode）：usages 占比 / limits 跨度分类 ---------- */

test("kimi: usages 占比窗（月度会员可能只给 shares）产出五时/周/月窗口", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["kimiu", "https://api.kimi.com/coding", "sk-kimi-u"]] });
  client.noteProvider("kimiu");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({
    usages: {
      limit_5h: { used_ratio: 0.4372, reset_time: "2026-12-01T12:00:00Z" },
      limit_7d: { usedRatio: 0.2, resetTime: 1793176110 },
      limit_month_code: { used_ratio: 0.12, resetAt: 1793176110000 },
    },
  })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 43.7);
  assert.equal(v.windows.fiveHour.resetsAt, "2026-12-01T12:00:00Z", "reset_time 写法收");
  assert.equal(v.windows.weekly.percent, 20);
  assert.equal(v.windows.weekly.resetsAt, 1793176110000, "秒级时间戳转毫秒");
  assert.equal(v.windows.monthly.percent, 12);
  assert.equal(v.windows.monthly.resetsAt, 1793176110000, "毫秒级时间戳原样");
});

test("kimi: limits 跨度分类（5h/周/月）+ 日窗跳过 + usage 不抢已分类周窗", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["kimil", "https://api.kimi.com", "sk-kimi-l"]] });
  client.noteProvider("kimil");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({
    limits: [
      { window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, remaining: 10, resetTime: 1793176110 } },
      { window: { duration: 7, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: 700, remaining: 350, resetTime: 1793176110 } },
      { window: { duration: 1, timeUnit: "TIME_UNIT_MONTH" }, detail: { limit: 3000, remaining: 600, resetTime: 1793176110 } },
      { window: { duration: 1, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: 50, remaining: 0, resetTime: 1793176110 } },
    ],
    usage: { limit: 1000, remaining: 400, resetTime: 1793262510 },
  })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 90);
  assert.equal(v.windows.weekly.percent, 50, "limits 周行优先于 usage");
  assert.equal(v.windows.monthly.percent, 80);
});

test("kimi: usages 占比覆盖计数窗；month_code 让位 month_total", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["kimis", "https://api.kimi.com", "sk-kimi-s"]] });
  client.noteProvider("kimis");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({
    limits: [{ window: { duration: 5, timeUnit: "TIME_UNIT_HOUR" }, detail: { limit: 100, remaining: 50, resetTime: 1793176110 } }],
    usages: {
      limit_5h: { used_ratio: 0.1, resetTime: 1793176110 },
      limit_month_total: { used_ratio: 0.3, resetTime: 1793176110 },
      limit_month_code: { used_ratio: 0.9, resetTime: 1793176110 },
    },
  })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 10, "占比覆盖计数窗");
  assert.equal(v.windows.monthly.percent, 30, "month_total 优先于 code 分项");
});

/* ---------- Kimi 无周限额套餐（对照 magpie 06a40ee56 TestReadKimiCodeNoWeek，issue #1091）：
 * usages 有可读占比窗却未点名 limit_7d（缺席或 null）→ 不出周窗，usage 的全周 allowance 残留不作数；
 * 无任何可读占比窗、或 limit_7d 点名了但读不出占比 → 保留 usage 计数周窗。
 * 「可读占比窗」＝读得出 used_ratio 的窗（占比 0 也算、哪一窗都算、读不出 ratio 的对象不算）；
 * 点名先看 snake 键，缺席或 null 时回退 camelCase 键。 ---------- */
/* 喂一份 /usages 应答并返回 client.view()：订阅应答解析不出任何窗口时适配器会回落查 moonshot 余额，
 * 这里顺手用固定余额应答，让回落路径也走到终态。 */
async function kimiViewOf(body) {
  const { client, calls } = adapterClient({ cfgEntries: [["kiminw", "https://api.kimi.com", "sk-kimi-nw"]] });
  client.noteProvider("kiminw");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify(body)));
  await flush();
  let fellBack = false;
  for (const c of calls) {
    if (c.url.indexOf("moonshot") < 0 || c.settled) continue;
    c.settled = true;
    c.d.resolve(fakeRes(200, JSON.stringify({ available_balance: 12345 })));
    fellBack = true;
  }
  if (fellBack) await flush();
  return client.view();
}
const NW_WEEK = { limit: 100, used: 30, resetTime: "2026-12-28T05:24:18.44Z" };
const NW_FIVE = { window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used: 44, resetTime: "2026-12-25T06:47:09.122865Z" } };
const NW_MONTH = { used_ratio: 0.1 };
const NW_CASES = [   // [名称, 应答, 期望窗口 → 已用比例, 期望窗口 → 重置时刻（可选）, 期望回落余额（可选）]
  // 对照上游 TestReadKimiCodeNoWeek 的 5 个场景
  ["usage 残留", { usage: NW_WEEK, limits: [NW_FIVE], usages: {
    limit_5h: { used_ratio: 0.4372, reset_time: "2026-12-25T06:47:08Z" },
    limit_month_total: { used_ratio: 0.7877, reset_time: "2027-01-17T00:00:00Z" }, limit_month_code: { used_ratio: 0.7877 } } },
    { fiveHour: 43.7, monthly: 78.8 }],
  ["limit_7d 为 null", { usage: NW_WEEK, usages: { limit_7d: null, limit_month_total: NW_MONTH } }, { monthly: 10 }],
  ["limit_7d 点名但读不出占比", { usage: NW_WEEK, usages: { limit_7d: { reset_time: "2026-12-28T05:24:18Z" }, limit_month_total: NW_MONTH } },
    { weekly: 30, monthly: 10 }],
  ["camelCase 点名", { usage: NW_WEEK, usages: { limit7d: {}, limit_month_total: NW_MONTH } }, { weekly: 30, monthly: 10 }],
  ["无任何可读占比窗", { usage: NW_WEEK, limits: [NW_FIVE], usages: {} }, { fiveHour: 44, weekly: 30 }, { weekly: "2026-12-28T05:24:18.44Z" }],
  // 门的口径
  ["snake 与 camelCase 双 null 同样不算点名", { usage: NW_WEEK, usages: { limit_7d: null, limit7d: null, limit_month_total: NW_MONTH } }, { monthly: 10 }],
  ["snake 键优先于 camelCase 键", { usage: NW_WEEK, usages: { limit_7d: { used_ratio: 0.1 }, limit7d: { used_ratio: 0.9 } } }, { weekly: 10 }],
  ["只有五时占比窗也不出周窗", { usage: NW_WEEK, usages: { limit_5h: { used_ratio: 0.5 } } }, { fiveHour: 50 }],
  ["占比为 0 的窗也算可读", { usage: NW_WEEK, usages: { limit_5h: { used_ratio: 0 } } }, { fiveHour: 0 }],
  ["占比对象读不出 ratio 不计数", { usage: NW_WEEK, usages: { limit_5h: { reset_time: "2026-12-25T06:47:08Z" } } },
    { weekly: 30 }, { weekly: "2026-12-28T05:24:18.44Z" }],
  // 被挪位的 usage 块自身的口径，及其后的回落路径
  ["usage 只给 remaining", { usage: { limit: 1000, remaining: 400, resetTime: 1793262510 }, usages: {} }, { weekly: 60 }, { weekly: 1793262510000 }],
  ["usage 的 used 与 remaining 并存时以 used 为准", { usage: { limit: 100, used: 30, remaining: 90 }, limits: [NW_FIVE], usages: {} },
    { fiveHour: 44, weekly: 30 }],
  ["usage 的 used 为 0 时不改取 remaining", { usage: { limit: 100, used: 0, remaining: 90 }, limits: [NW_FIVE], usages: {} }, { fiveHour: 44, weekly: 0 }],
  ["usage 比例按一位小数", { usage: { limit: 300, used: 100, resetTime: 1793262510 }, usages: {} }, { weekly: 33.3 }, { weekly: 1793262510000 }],
  ["usage 已用超限按 100 封顶", { usage: { limit: 100, used: 150 }, usages: {} }, { weekly: 100 }],
  ["usage 剩余超限按 0 封顶", { usage: { limit: 100, remaining: 150 }, usages: {} }, { weekly: 0 }],
  ["usage 的 limit 为 0 不出周窗", { usage: { limit: 0, used: 0 }, limits: [NW_FIVE], usages: {} }, { fiveHour: 44 }],
  ["usage 缺 used 与 remaining 不出周窗", { usage: { limit: 100 }, limits: [NW_FIVE], usages: {} }, { fiveHour: 44 }],
  ["无 usage 也无可读占比窗时回落 PAYG 余额", { usages: {} }, {}, undefined, 123.45],
];
for (const [name, body, want, resetsAt, payg] of NW_CASES) {
  test("kimi: usages 未点名 limit_7d 的套餐不出周窗 · " + name, async () => {
    const v = await kimiViewOf(body);
    assert.equal(v.status, "ok", "状态");
    const w = v.windows || {};
    assert.deepEqual(Object.keys(w).sort(), Object.keys(want).sort(), "窗口集合");
    for (const k of Object.keys(want)) assert.equal(w[k].percent, want[k], k + " 已用比例");
    for (const k of Object.keys(resetsAt || {})) assert.equal(w[k].resetsAt, resetsAt[k], k + " 重置时刻");
    if (payg !== undefined) assert.equal(v.balance && v.balance.amount, payg, "回落 PAYG 余额");
  });
}

/* ---------- Kimi 占比恒为 0 的窗改取同键计数（对照 magpie 06a40ee56 TestReadKimiCodeStuckShares；
 * 应答取自 kimi-code#3951／#3908、openchamber#8808）：Kimi 对部分账号的占比恒报 0、连已用尽的窗也是，
 * 同应答里的计数（limits 行、usage 周窗）却是对的。恒 0 的占比窗与同键计数窗的重置时刻是同一刻
 * （相差 ≤1 分钟，或任一方没给／认不出）时改取计数（连同计数的重置时刻与协议窗长）；
 * 重置时刻不同＝刚开的新窗，0 是对的；占比大于 0（哪怕四舍五入成 0.0）一律以占比为准。 ---------- */
const SW_CASES = [   // [名称, 应答, 期望窗口 → 已用比例, 期望窗口 → 重置时刻（可选）]
  // 对照上游 TestReadKimiCodeStuckShares 的 10 个应答
  ["已用尽的周（#3951）", { usage: { limit: "100", used: "100", resetTime: "2026-09-24T02:09:07.465Z" },
    usages: { limit_7d: { used_ratio: 0, reset_time: "2026-09-24T02:09:06Z" } } }, { weekly: 100 }, { weekly: "2026-09-24T02:09:07.465Z" }],
  ["无周窗的已用尽五时窗（#3908）", { limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
      detail: { limit: "100", used: "100", resetTime: "2026-09-18T18:33:41.100062Z" } }],
    usages: { limit_5h: { used_ratio: 0, reset_time: "2026-09-18T18:33:40Z" }, limit_month_total: { used_ratio: 0.0306, reset_time: "2026-10-19T00:00:00Z" } } },
    { fiveHour: 100, monthly: 3.1 }, { fiveHour: "2026-09-18T18:33:41.100062Z" }],
  ["五时与周两个窗口（#3908）", { usage: { limit: "100", used: "29", remaining: "71", resetTime: "2026-10-02T12:58:51.471957Z" },
      limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "88", remaining: "12", resetTime: "2026-10-01T01:58:51.471957Z" } }],
      usages: { limit_5h: { used_ratio: 0, reset_time: "2026-10-01T01:58:50Z" }, limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { fiveHour: 88, weekly: 29 }],
  ["占比窗没给重置时刻（#8808）", { limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
      detail: { limit: "100", used: "34", remaining: "66", resetTime: "2026-12-15T21:36:22.494915Z" } }], usages: { limit_5h: { used_ratio: 0 } } },
    { fiveHour: 34 }, { fiveHour: "2026-12-15T21:36:22.494915Z" }],
  ["计数窗没给重置时刻", { usage: { limit: "100", used: "60" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 60 }, { weekly: null }],
  ["周窗旁边是没用过的五时窗", { usage: { limit: "100", used: "30" }, limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "0" } }],
      usages: { limit_5h: { used_ratio: 0 }, limit_7d: { used_ratio: 0 } } }, { fiveHour: 0, weekly: 30 }],
  ["确实没用过", { usage: { limit: "100", used: "0", resetTime: "2026-10-02T12:58:51Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 0 }],
  ["刚开的新窗", { usage: { limit: "100", used: "90", resetTime: "2026-10-02T12:58:51Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-09T12:58:50Z" } } },
    { weekly: 0 }, { weekly: "2026-10-09T12:58:50Z" }],
  ["会动的占比以占比为准", { usage: { limit: "100", used: "90", resetTime: "2026-10-02T12:58:51Z" }, usages: { limit_7d: { used_ratio: 0.8951, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 89.5 }],
  ["有计数的月窗", { limits: [{ window: { duration: 1, timeUnit: "TIME_UNIT_MONTH" }, detail: { limit: "100", used: "50" } }],
      usages: { limit_month_total: { used_ratio: 0 }, limit_month_code: { used_ratio: 0.2 } } }, { monthly: 50 }],
  // 本移植的边界
  ["重置时刻相差刚好 60 秒算同一窗", { usage: { limit: 100, used: 70, resetTime: "2026-10-02T12:58:50Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:59:50Z" } } },
    { weekly: 70 }, { weekly: "2026-10-02T12:58:50Z" }],
  ["相差 61 秒算新窗", { usage: { limit: 100, used: 70, resetTime: "2026-10-02T12:58:50Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:59:51Z" } } },
    { weekly: 0 }, { weekly: "2026-10-02T12:59:51Z" }],
  ["认不出的重置时刻当没给", { usage: { limit: 100, used: 40, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: 0, reset_time: "soon" } } },
    { weekly: 40 }, { weekly: 1793262510000 }],
  ["只有日期没有时刻的重置当没给", { usage: { limit: 100, used: 70, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02" } } },
    { weekly: 70 }, { weekly: 1793262510000 }],
  ["极小但大于 0 的占比仍以占比为准", { usage: { limit: 100, used: 70, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: 0.00001 } } }, { weekly: 0 }],
  ["恒 0 的五时占比不拿周计数顶替", { usage: { limit: 100, used: 30, resetTime: "2026-10-02T12:58:51Z" }, usages: { limit_5h: { used_ratio: 0 }, limit_7d: { used_ratio: 0.5 } } },
    { fiveHour: 0, weekly: 50 }],
  ["恒 0 的周占比不拿五时计数顶替", { limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used: 88, resetTime: 1793176110 } }],
      usages: { limit_7d: { used_ratio: 0, reset_time: 1793176110 } } }, { fiveHour: 88, weekly: 0 }, { weekly: 1793176110000 }],
  ["直挂形计数窗同归五时档，可被恒 0 占比改取", { limits: [{ detail: { limit: 100, used: 60, resetTime: 1793176110 } }],
      usages: { limit_5h: { used_ratio: 0, reset_time: 1793176110000 } } }, { fiveHour: 60 }],
  ["limits 周行与 usage 周窗都在时先取 limits 周行", { limits: [{ window: { duration: 7, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: 700, remaining: 350, resetTime: 1793000000 } }],
      usage: { limit: 100, used: 90, resetTime: 1793000000 }, usages: { limit_7d: { used_ratio: 0, reset_time: 1793000000 } } }, { weekly: 50 }],
  ["limits 周行重置对不上时退而取 usage 周窗", { limits: [{ window: { duration: 7, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: 700, remaining: 350, resetTime: 1793000000 } }],
      usage: { limit: 100, used: 90, resetTime: 1793100000 }, usages: { limit_7d: { used_ratio: 0, reset_time: 1793100000 } } }, { weekly: 90 }, { weekly: 1793100000000 }],
  ["同键第二条 limits 行重置时刻对得上时也能被改取", { limits: [
      { window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used: 10, resetTime: 1793000000 } },
      { window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used: 90, resetTime: 1793100000 } }],
      usages: { limit_5h: { used_ratio: 0, reset_time: 1793100000 } } }, { fiveHour: 90 }, { fiveHour: 1793100000000 }],
  ["占比重置早于计数超 61 秒算新窗", { usage: { limit: 100, used: 90, resetTime: "2026-10-05T12:58:51Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 0 }, { weekly: "2026-10-02T12:58:50Z" }],
  ["占比重置早于计数刚好 60 秒算同一窗", { usage: { limit: 100, used: 70, resetTime: "2026-10-02T12:58:51Z" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:57:51Z" } } },
    { weekly: 70 }, { weekly: "2026-10-02T12:58:51Z" }],
  ["数字串的重置时刻按秒数比较：相同则改取", { usage: { limit: 100, used: 70, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: 0, reset_time: "1793262510" } } },
    { weekly: 70 }, { weekly: 1793262510000 }],
  ["数字串的重置时刻按秒数比较：不同则不改取", { usage: { limit: 100, used: 70, resetTime: 1793176110 }, usages: { limit_7d: { used_ratio: 0, reset_time: "1793262510" } } },
    { weekly: 0 }, { weekly: "1793262510" }],
  ["带空白的数字串重置时刻先去空白再按秒比较", { usage: { limit: 100, used: 70, resetTime: 1793176110 }, usages: { limit_7d: { used_ratio: 0, reset_time: " 1793262510 " } } },
    { weekly: 0 }, { weekly: " 1793262510 " }],
  ["计数窗 resetTime 为 0 当没给", { usage: { limit: 100, used: 70, resetTime: 0 }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 70 }, { weekly: null }],
  ["计数窗 resetTime 为数字串 0 也当没给", { usage: { limit: 100, used: 70, resetTime: "0" }, usages: { limit_7d: { used_ratio: 0, reset_time: "2026-10-02T12:58:50Z" } } },
    { weekly: 70 }, { weekly: "0" }],
  ["数字串按秒解释的阈值与 resetOf 一致", { usage: { limit: 100, used: 60, resetTime: 500000000000 }, usages: { limit_7d: { used_ratio: 0, reset_time: "500000000000" } } },
    { weekly: 60 }, { weekly: 500000000000000 }],
  ["负占比同样当恒 0 改取计数", { usage: { limit: 100, used: 60, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: -0.2, reset_time: 1793262510 } } },
    { weekly: 60 }, { weekly: 1793262510000 }],
  ["负占比没有同键计数可取时按 0 封顶", { usages: { limit_5h: { used_ratio: -0.2 } } }, { fiveHour: 0 }],
  ["占比超过 1 按 100 封顶且不改取", { usage: { limit: 100, used: 50, resetTime: 1793262510 }, usages: { limit_7d: { used_ratio: 1.2, reset_time: 1793262510 } } },
    { weekly: 100 }],
  ["非整除的计数比例按一位小数，改取后照原样透出", { limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 300, used: 100 } }],
      usages: { limit_5h: { used_ratio: 0 } } }, { fiveHour: 33.3 }],
];
for (const [name, body, want, resetsAt] of SW_CASES) {
  test("kimi: 占比恒为 0 的窗改取同键计数 · " + name, async () => {
    const v = await kimiViewOf(body);
    assert.equal(v.status, "ok", "状态");
    const w = v.windows || {};
    assert.deepEqual(Object.keys(w).sort(), Object.keys(want).sort(), "窗口集合");
    for (const k of Object.keys(want)) assert.equal(w[k].percent, want[k], k + " 已用比例");
    for (const k of Object.keys(resetsAt || {})) assert.equal(w[k].resetsAt, resetsAt[k], k + " 重置时刻");
  });
}

test("kimi: 恒 0 占比改取计数后带上计数窗的协议窗长，占比自己有效时照旧不带", async () => {
  const limits = [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used: 88, resetTime: 1793176110 } }];
  const taken = await kimiViewOf({ limits, usages: { limit_5h: { used_ratio: 0 } } });
  assert.equal(taken.windows.fiveHour.percent, 88);
  assert.equal(taken.windows.fiveHour.durationMs, 300 * 60000, "改取计数＝连同计数窗的协议窗长");
  const own = await kimiViewOf({ limits, usages: { limit_5h: { used_ratio: 0.1 } } });
  assert.equal(own.windows.fiveHour.percent, 10);
  assert.equal(own.windows.fiveHour.durationMs, undefined, "占比自己有效时不带协议窗长（既有口径）");
});

test("kimi: 无 window 字段的计数窗不带协议窗长，改取后也不带", async () => {
  const v = await kimiViewOf({ limits: [{ detail: { limit: 100, used: 60 } }], usages: { limit_5h: { used_ratio: 0 } } });
  assert.equal(v.windows.fiveHour.percent, 60);
  assert.equal(v.windows.fiveHour.durationMs, undefined, "认不出跨度就不透出 durationMs（不是 0）");
  assert.deepEqual(Object.keys(v.windows.fiveHour).sort(), ["percent", "resetsAt"], "窗对象只有比例与重置时刻两个键");
});

test("kimi: 同键多条 limits 行仍取首条有效，其余行只作恒 0 占比改取的候选", async () => {
  const row = (used) => ({ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: 100, used } });
  const v = await kimiViewOf({ limits: [row(10), row(90)], usage: { limit: 100, used: 30 }, usages: { limit_month_total: { used_ratio: 0.5 } } });
  assert.equal(v.windows.fiveHour.percent, 10, "首条有效的 limits 行落窗，第二条不顶替");
  assert.equal(v.windows.weekly, undefined, "有占比窗却未点名 limit_7d：usage 周窗照旧不出");
  assert.equal(v.windows.monthly.percent, 50);
});

test("kimi: api.kimi.ai 供应商的订阅链跟随其 host", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["kimiai", "https://api.kimi.ai/coding", "sk-kimi-ai"]] });
  client.noteProvider("kimiai");
  client.tick();
  assert.equal(calls[0].url, "https://api.kimi.ai/coding/v1/usages");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ usages: { limit_month_code: { used_ratio: 0.5, resetTime: 1793176110 } } })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.monthly.percent, 50);
});

test("commandcode: 4-call chain assembles windows + three-part credits balance", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["cc", "https://api.commandcode.ai/provider", "sk-cc"]] });
  client.noteProvider("cc");
  client.tick();
  const pathOf = (c) => c.url.replace("https://api.commandcode.ai", "").split("?")[0];
  assert.equal(pathOf(calls[0]), "/alpha/whoami");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ org: { id: "org1" } })));
  await flush();   // 链式：orgId 到位后才发后续三连（每步后重扫 calls）
  const byPath = () => { const m = {}; for (const c of calls) m[pathOf(c)] = c; return m; };
  assert.ok(byPath()["/alpha/billing/credits"], "credits 已发");
  assert.ok(byPath()["/alpha/billing/credits"].url.indexOf("orgId=org1") >= 0, "组织账号 credits 带 orgId");
  byPath()["/alpha/billing/credits"].d.resolve(fakeRes(200, JSON.stringify({
    credits: { monthlyCredits: 30, purchasedCredits: 50, freeCredits: 20 },
    windowLimits: { limited: true, fiveHour: { used: 25, cap: 100, resetAt: 1793176110955 }, weekly: { used: 60, cap: 200, resetAt: 1793262510955 } },
  })));
  await flush();
  byPath()["/alpha/billing/subscriptions"].d.resolve(fakeRes(200, JSON.stringify({ data: { currentPeriodStart: "2026-10-01", currentPeriodEnd: "2026-11-01", planId: "pro" } })));
  assert.ok(byPath()["/alpha/billing/subscriptions"].url.indexOf("orgId=org1") >= 0, "组织账号 subscriptions 带 orgId");
  await flush();
  byPath()["/alpha/usage/summary"].d.resolve(fakeRes(200, JSON.stringify({ totalCost: 100 })));
  assert.ok(byPath()["/alpha/usage/summary"].url.indexOf("orgId=org1") >= 0, "组织账号 usage/summary 带 orgId");
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 25);
  assert.equal(v.windows.weekly.percent, 30);
  assert.equal(v.windows.monthly.percent, 50);   // 100/(100+100)
  assert.deepEqual(v.balance.parts.map((p) => p.label), ["月度", "购买", "免费"]);
});

test("commandcode: personal account (whoami org:null) omits orgId on all three follow-up calls", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ccp", "https://api.commandcode.ai/provider", "sk-cc-p"]] });
  client.noteProvider("ccp");
  client.tick();
  const pathOf = (c) => c.url.replace("https://api.commandcode.ai", "").split("?")[0];
  assert.equal(pathOf(calls[0]), "/alpha/whoami");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ success: true, user: { id: "u1" }, org: null })));
  await flush();
  const byPath = () => { const m = {}; for (const c of calls) m[pathOf(c)] = c; return m; };
  const cred = byPath()["/alpha/billing/credits"];
  assert.ok(cred, "个人账号 credits 仍发出（不再抛 no org id）");
  assert.ok(cred.url.indexOf("orgId=") < 0, "个人账号 credits 不带 orgId");
  cred.d.resolve(fakeRes(200, JSON.stringify({
    credits: { monthlyCredits: 40, purchasedCredits: 20, freeCredits: 10 },
    windowLimits: { limited: true, fiveHour: { used: 20, cap: 125, resetAt: 1793176110955 }, weekly: { used: 90, cap: 300, resetAt: 1793262510955 } },
  })));
  await flush();
  const subs = byPath()["/alpha/billing/subscriptions"];
  assert.ok(subs.url.indexOf("orgId=") < 0, "个人账号 subscriptions 不带 orgId");
  subs.d.resolve(fakeRes(200, JSON.stringify({ data: { currentPeriodStart: "2026-10-01", currentPeriodEnd: "2026-11-01", planId: "personal" } })));
  await flush();
  const sum = byPath()["/alpha/usage/summary"];
  assert.ok(sum.url.indexOf("orgId=") < 0, "个人账号 usage/summary 不带 orgId");
  sum.d.resolve(fakeRes(200, JSON.stringify({ totalCost: 30 })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.windows.fiveHour.percent, 16);   // 20/125
  assert.equal(v.windows.weekly.percent, 30);     // 90/300
  assert.equal(v.windows.monthly.percent, 30);    // 30/(30+70)
  assert.equal(v.balance.amount, 70);
});

test("commandcode: org present without id stays parse_error, no silent scope downgrade", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ccb", "https://api.commandcode.ai/provider", "sk-cc-b"]] });
  client.noteProvider("ccb");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ org: {} })));
  await flush();
  assert.equal(client.view().status, "parse_error");
  assert.equal(calls.filter((c) => c !== calls[0]).length, 0, "形状坏时不发后续三连");
});

test("cline: three windows from data.limits percentUsed", async () => {
  const { client, calls } = adapterClient({ secrets: { sources: { cline: { enabled: true, apiKey: "sk-cline" } } } });
  client.noteProvider("other");   // 配置型：primary 无关，靠 enabled 激活
  client.tick();
  const c = calls.find((x) => x.url.indexOf("cline.bot") >= 0);
  assert.ok(c, "cline 源被 secrets 启用并查询");
  c.d.resolve(fakeRes(200, JSON.stringify({ data: { limits: [
    { type: "five_hour", percentUsed: 42 }, { type: "weekly", percentUsed: "17.5" }, { type: "monthly", percentUsed: 3 },
  ] } })));
  await flush();
  const sv = client.view().sources.cline;
  assert.equal(sv.status, "ok");
  assert.equal(sv.windows.fiveHour.percent, 42);
  assert.equal(sv.windows.weekly.percent, 17.5);
});

test("anthropic: explicit enable + env OAuth token; sub-quota windows dropped, main windows kept", async () => {
  const { client, calls } = adapterClient({ env: { ANTHROPIC_OAUTH_TOKEN: "oauth-tok" },
    secrets: { sources: { anthropic: { enabled: true } } } });   // 读第三方应用凭据须显式启用
  client.noteProvider("whatever");
  client.tick();
  const c = calls.find((x) => x.url.indexOf("api.anthropic.com") >= 0);
  assert.ok(c, "anthropic 源自动激活（env 凭据）");
  c.d.resolve(fakeRes(200, JSON.stringify({
    five_hour: { utilization: 55, resets_at: 1793176110 },
    seven_day: { utilization: 20, resets_at: 1793262510 },
    seven_day_sonnet: { utilization: 99, resets_at: 1793262510 },
  })));
  await flush();
  const sv = client.view().sources.anthropic;
  assert.equal(sv.status, "ok");
  assert.equal(sv.windows.fiveHour.percent, 55);
  assert.equal(sv.windows.weekly.percent, 20);
  assert.equal(sv.windows.weekly.resetsAt, 1793262510 * 1000);
});

test("deepseek: granted≠0 splits into 赠送/充值 parts", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ds", "https://api.deepseek.com/v1", "sk-ds"]] });
  client.noteProvider("ds");
  client.tick();
  assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ balance_infos: [
    { currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" },
  ] })));
  await flush();
  const v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.balance.amount, 110);
  assert.deepEqual(v.balance.parts, [{ label: "赠送", amount: 10 }, { label: "充值", amount: 100 }]);
});

test("deepseek: is_available=false with empty balance_infos is a legal zero balance", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ds", "https://api.deepseek.com/v1", "sk-ds"]] });
  client.noteProvider("ds");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ is_available: false, balance_infos: [] })));
  await flush();
  let v = client.view();
  assert.equal(v.status, "ok");
  assert.equal(v.balance.amount, 0);
  assert.equal(v.balance.currency, "CNY");

  // is_available 缺失且无条目：形状异常仍 parse_error，不冒充零余额
  const { client: c2, calls: calls2 } = adapterClient({ cfgEntries: [["ds", "https://api.deepseek.com/v1", "sk-ds"]] });
  c2.noteProvider("ds");
  c2.tick();
  calls2[0].d.resolve(fakeRes(200, JSON.stringify({ balance_infos: [] })));
  await flush();
  v = c2.view();
  assert.equal(v.status, "parse_error");
  assert.equal(v.balance, undefined);
});

test("mimo: cookie normalized (prefix/quotes/newlines), plan+compensation windows, balance parts, login-expired soft", async () => {
  assert.equal(Q.normalizeMimoCookie('Cookie: "userId=741;\napi-platform_serviceToken=abc"'), "userId=741; api-platform_serviceToken=abc");
  assert.equal(Q.normalizeMimoCookie("userId=1"), null, "缺 serviceToken 无效");
  const { client, calls } = adapterClient({ secrets: { sources: { mimo: { enabled: true, cookie: "userId=741; serviceToken=abc" } } } });
  client.noteProvider("x");
  client.tick();
  const usage = calls.find((c) => c.url.endsWith("/tokenPlan/usage"));
  usage.d.resolve(fakeRes(200, JSON.stringify({ data: { monthUsage: { items: [
    { name: "month_total_token", used: 40, limit: 200, percent: 0 },
    { name: "compensation_total_token", used: 10, limit: 100, percent: 0 },
  ] } } })));
  await flush();   // detail/balance 与 usage 无依赖，usage 返回后并行发出
  const det = calls.find((c) => c.url.endsWith("/tokenPlan/detail"));
  det.d.resolve(fakeRes(200, JSON.stringify({ data: { planCode: "p", currentPeriodEnd: "2026-11-01 00:00:00", expired: false } })));
  const bal = calls.find((c) => c.url.endsWith("/balance"));
  bal.d.resolve(fakeRes(200, JSON.stringify({ data: { balance: "66.50", currency: "CNY", cashBalance: "60.00", giftBalance: "6.50" } })));
  await flush();
  const sv = client.view().sources.mimo;
  assert.equal(sv.status, "ok");
  assert.equal(sv.windows.monthly.percent, 20);
  assert.equal(sv.windows.compensation.percent, 10);
  assert.equal(sv.windows.monthly.resetsAt, "2026-11-01 00:00 +08:00");
  assert.deepEqual(sv.balance.parts, [{ label: "充值", amount: 60 }, { label: "赠送", amount: 6.5 }]);
});

test("volcano: AFP probe empty falls back to CodingPlan; envelope error in HTTP 200 mapped to auth_failed", async () => {
  const { client, calls } = adapterClient({ secrets: { sources: { volcano: { enabled: true, accessKeyId: "ak", secretAccessKey: "sk" } } } });
  client.noteProvider("x");
  client.tick();
  const afp = calls.find((c) => c.url.indexOf("GetAFPUsage") >= 0);
  assert.ok(afp, "先探 Agent Plan");
  assert.ok(afp.url.indexOf("Action=GetAFPUsage&Region=cn-beijing&Version=2024-01-01") >= 0, "query 字母序");
  afp.d.resolve(fakeRes(200, JSON.stringify({ Result: { AFPFiveHour: { Quota: 0, Used: 0 } } })));   // Quota<=0 → 未订阅
  await flush();
  const cp = calls.find((c) => c.url.indexOf("GetCodingPlanUsage") >= 0);
  assert.ok(cp, "回落 Coding Plan");
  cp.d.resolve(fakeRes(200, JSON.stringify({ Result: { QuotaUsage: [
    { Level: "session", Percent: 70, ResetTime: 1793176110955 },
    { Level: "weekly", Percent: 25, ResetTime: 1793262510955 },
    { Level: "monthly", Percent: 10, ResetTime: 1793348910955 },
  ] } })));
  await flush();
  const sv = client.view().sources.volcano;
  assert.equal(sv.status, "ok");
  assert.equal(sv.windows.fiveHour.percent, 70);
  assert.equal(sv.windows.weekly.percent, 25);
  assert.equal(sv.windows.monthly.percent, 10);
  assert.equal(sv.plan.productName, "Coding Plan");
  assert.equal(sv.label, "火山方舟");
  assert.equal(sv.kind, "plan");
  // HTTP 200 带错误信封（签名错）：auth_failed
  const b = adapterClient({ secrets: { sources: { volcano: { enabled: true, accessKeyId: "ak", secretAccessKey: "sk" } } } });
  b.client.noteProvider("y");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(200, JSON.stringify({ ResponseMetadata: { Error: { Code: "InvalidAuthorization", Message: "bad signature" } } })));
  await flush();
  assert.equal(b.client.view().sources.volcano.status, "auth_failed");
});

/* ---------- issue #261: volcano detect 认领 Ark Agent Plan 自定义供应商为主显源 ---------- */

const ARK_PLAN_BASEURL = "https://ark.cn-beijing.volces.com/api/plan/v3";

test("volcano: Ark Agent Plan custom provider claimed as composite primary source", async () => {
  const { client, calls } = adapterClient({
    cfgEntries: [["volcengine-agent-plan", ARK_PLAN_BASEURL, ""]],
    secrets: { sources: { volcano: { enabled: true, accessKeyId: "ak", secretAccessKey: "sk" } } },
  });
  client.noteProvider("volcengine-agent-plan");
  client.tick();
  assert.ok(calls[0].url.indexOf("https://open.volcengineapi.com/?") === 0,
    "primary 解析为 volcano 复合源，直接走官方端点而非 ark 域 relay 探测");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ Result: { AFPFiveHour: { Quota: 400, Used: 48, ResetTime: 1793176110955 } } })));
  await flush();
  const v = client.view();
  const sv = v.sources["volcano:volcengine-agent-plan"];
  assert.ok(sv, "rememberProvider 生成复合源 id");
  assert.equal(sv.status, "ok");
  assert.equal(sv.label, "火山方舟");
  assert.equal(sv.kind, "plan");
  assert.equal(sv.plan.productName, "Agent Plan");
  assert.equal(sv.windows.fiveHour.percent, 12);
  assert.equal(v.active, "volcano:volcengine-agent-plan");
  assert.ok(!("volcano" in v.sources), "vendorCovered: 复合源在集时裸 volcano 源不重复激活（同一 AK/SK 不双请求）");
  assert.equal(calls.length, 1, "只发 AFP 探测一次（非空即返）");
  client.setProviders(["volcengine-agent-plan"]);
  client.tick();
  assert.equal(calls.length, 1, "detect ctx 必须稳定：setProviders 泵同步重判后不换代重发（ctx 掺随机字段的变异曾致每次同步 epoch+1、清值重发）");
  assert.equal(client.view().sources["volcano:volcengine-agent-plan"].status, "ok", "窗口值保留");
});

test("volcano: usage-based /api/v3 baseUrl and spoofed host fall back to custom relay probing", async () => {
  const usage = adapterClient({ cfgEntries: [["p1", "https://ark.cn-beijing.volces.com/api/v3", ""]] });
  usage.client.noteProvider("p1");
  usage.client.tick();
  assert.ok(usage.calls[0].url.indexOf("https://ark.cn-beijing.volces.com/api/v3/") === 0,
    "按量版无套餐查询语义，不认领，仍落 custom relay 探测");
  const spoof = adapterClient({ cfgEntries: [["p1", "https://ark.cn-beijing.volces.com.evil.example/api/plan/v3", ""]] });
  spoof.client.noteProvider("p1");
  spoof.client.tick();
  assert.ok(spoof.calls[0].url.indexOf("https://ark.cn-beijing.volces.com.evil.example/") === 0,
    "官方域须精确匹配，伪装子域不认领");
  const sibling = adapterClient({ cfgEntries: [["p2", "https://ark.cn-beijing.volces.com/api/planx", ""]] });
  sibling.client.noteProvider("p2");
  sibling.client.tick();
  assert.ok(sibling.calls[0].url.indexOf("https://ark.cn-beijing.volces.com/api/planx/") === 0,
    "/api/planx 兄弟路径不认领（路径前缀判定不得用裸 indexOf）");
});

test("volcano: composite id honors explicit enabled=false (disabled) and missing creds (not_configured, no request)", () => {
  const off = adapterClient({
    cfgEntries: [["volcengine-agent-plan", ARK_PLAN_BASEURL, ""]],
    secrets: { sources: { volcano: { enabled: false, accessKeyId: "ak", secretAccessKey: "sk" } } },
  });
  off.client.noteProvider("volcengine-agent-plan");
  off.client.tick();
  assert.equal(off.client.view().sources["volcano:volcengine-agent-plan"].status, "disabled",
    "⚙ 显式关闭归 disabled 隐藏 chip，不误报「暂不支持」");
  assert.ok(!off.calls.length, "关闭源不联网");
  const nocred = adapterClient({ cfgEntries: [["volcengine-agent-plan", ARK_PLAN_BASEURL, ""]] });
  nocred.client.noteProvider("volcengine-agent-plan");
  nocred.client.tick();
  assert.equal(nocred.client.view().sources["volcano:volcengine-agent-plan"].status, "not_configured",
    "无 AK/SK 归本源报未配置（引导去 ⚙），不落 custom 报 unsupported");
  assert.ok(!nocred.calls.length, "无凭据不发请求");
});

test("scnet: extras-driven ledger; missing extras soft-hides", async () => {
  const { client, calls } = adapterClient({ secrets: { sources: { scnet: { enabled: true, planCredits: 240000 } } } });
  client.noteProvider("x");
  client.noteSnapshotExtras({ scnet: { source: "estimate", credits_used: 96000, plan_credits: 240000, resets_at: 1793348910955 } });
  client.tick();
  await flush();
  const sv = client.view().sources.scnet;
  assert.equal(sv.status, "ok");
  assert.equal(sv.windows.monthly.percent, 40);
  assert.equal(calls.length, 0, "ledger 源零网络请求");
  client.noteSnapshotExtras({ scnet: { source: "none" } });
  client.refreshSource("scnet");
  await flush();
  assert.equal(client.view().sources.scnet.status, "no_plan");
});

test("zai family skips subscription; multi-source scheduler refreshes defaultOn adapters in background", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["z", "https://api.z.ai/api/anthropic", "sk-z"]] });
  client.noteProvider("account:zai-pro-coding-plan");
  client.tick();
  // primary zai：无凭据 → not_configured；自定义 z 域名无零配置适配器命中
  const zai = client.view().sources.zai;
  assert.equal(zai.status, "not_configured");
  assert.equal(calls.filter((c) => c.url.indexOf("subscription") >= 0).length, 0, "zai 不拉订阅");
});

test("B2: two custom relay providers hold isolated source states (custom:<pid>)", async () => {
  const clock = { t: T0 };
  const calls = [];
  const cfg = () => customCfgFile([
    ["gw-a", "https://a.example.com/v1", "sk-a"],
    ["gw-b", "https://b.example.com/v1", "sk-b"],
  ]);
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => (p.endsWith("credentials.json") ? (() => { throw new Error("ENOENT"); })() : cfg()),
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: (url) => {
      if (url.endsWith("/v1/usage")) return Promise.resolve(fakeRes(404, "{}"));
      const d = deferred();
      calls.push({ url, d });
      return d.promise;
    },
  });
  client.noteProvider("gw-a");
  client.tick();
  await flush();
  assert.equal(calls[0].url, "https://a.example.com/v1/dashboard/billing/subscription");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ hard_limit_usd: 50 })));
  await flush();
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ total_usage: 1000 })));   // a 池 $50 已用 $10 → 40
  await flush();
  assert.equal(client.view().balance.amount, 40);
  // 切到 gw-b：独立源，a 的在途/状态不影响 b
  client.noteProvider("gw-b");
  client.tick();
  await flush();
  assert.equal(calls[2].url, "https://b.example.com/v1/dashboard/billing/subscription");
  assert.equal(client._states.get("custom:gw-a").value.balance.amount, 40, "a 状态保留");
  calls[2].d.resolve(fakeRes(200, JSON.stringify({ hard_limit_usd: 200 })));
  await flush();
  calls[3].d.resolve(fakeRes(200, JSON.stringify({ total_usage: 50000 })));   // b 池 $200 已用 $500 → 透支 300？
  await flush();
  assert.equal(client.view().balance.amount, -300, "b 是独立数字（哪怕为负也如实展示）");
});

test("B3: scnet no_plan unfreezes when snapshot extras arrive", async () => {
  const { client } = adapterClient({ secrets: { sources: { scnet: { enabled: true, planCredits: 240000 } } } });
  client.noteProvider("x");
  client.tick();
  await flush();
  assert.equal(client.view().sources.scnet.status, "no_plan", "extras 未到：软隐藏冻结");
  client.noteSnapshotExtras({ scnet: { source: "estimate", credits_used: 48000, plan_credits: 240000, resets_at: null } });
  client.tick();
  await flush();
  const sv = client.view().sources.scnet;
  assert.equal(sv.status, "ok", "extras 到位即解冻重查");
  assert.equal(sv.windows.monthly.percent, 20);
});


test('live provider set schedules all panes, preserving in-flight work and cache on model changes', async () => {
  const { client, calls } = adapterClient({ cfgEntries: [
    ['ds-a', 'https://api.deepseek.com/v1', 'sk-a'],
    ['ds-b', 'https://api.deepseek.com/v1', 'sk-b'],
  ] });
  client.setProviders(['ds-a', 'ds-b']);
  client.tick();
  assert.equal(calls.length, 2, 'both pane accounts are scheduled despite sharing a vendor');
  const firstState = client._states.get('deepseek:ds-a');
  const firstFlight = firstState.inFlight;
  client.setProviders(['ds-b', 'ds-a', 'ds-a']);
  client.tick();
  assert.equal(calls.length, 2, 'same selection map is idempotent and de-duplicated');
  assert.equal(firstState.inFlight, firstFlight, 'reconciling panes does not abort existing work');
  const body = amount => JSON.stringify({ balance_infos: [
    { currency: 'CNY', total_balance: String(amount), granted_balance: '0', topped_up_balance: String(amount) },
  ] });
  calls[0].d.resolve(fakeRes(200, body(10)));
  calls[1].d.resolve(fakeRes(200, body(25)));
  await flush();
  const view = client.view();
  assert.equal(view.sources[view.byProvider['ds-a']].balance.amount, 10);
  assert.equal(view.sources[view.byProvider['ds-b']].balance.amount, 25, 'different API keys never share vendor state');
  client.setProviders(['ds-a', 'ds-b']);
  client.tick();
  assert.equal(calls.length, 2, 'same provider, another model reuses TTL');
  client.setProviders([]);
  client.tick();
  assert.deepEqual(client.view().byProvider, {}, 'closed panes remove their selection mappings');
  client.setProviders(['ds-b']);
  client.tick();
  assert.equal(calls.length, 2, 'switching back reuses that account cache');
});

test('switching a live pane set drops old relay results without exposing Coding Plan as a fallback', async () => {
  const { client, calls } = adapterClient({ cfgEntries: [
    ['relay-a', 'https://a.example.com/v1', 'sk-a'],
    ['relay-b', 'https://b.example.com/v1', 'sk-b'],
  ] });
  client.setProviders(['relay-a']);
  client.tick();
  const oldEpoch = client._states.get('custom:relay-a').epoch;
  client.setProviders(['relay-b']);
  client.tick();
  assert.ok(client._states.get('custom:relay-a').epoch > oldEpoch, 'leaving the relay invalidates its in-flight response');
  assert.equal(client.view().byProvider['relay-a'], undefined);
  assert.equal(client.view().byProvider['relay-b'], 'custom:relay-b');
  const relayBody = fakeRes(200, JSON.stringify({ hard_limit_usd: 100000000 }));
  calls[0].d.resolve(relayBody);   // relay-a /v1/usage 探测（epoch 已失效，迟到结果被丢弃）
  calls[1].d.resolve(relayBody);   // relay-b /v1/usage 探测：非 sub2api JSON → null → 转 legacy
  await flush();                   // 等 legacy 回退探测入队（统一版先探 /v1/usage）
  for (const late of calls.slice(2)) late.d.resolve(relayBody);   // legacy：hard≥1e8 判按量无固定池
  await flush();
  assert.equal(client.view().active, 'custom:relay-b');
  assert.equal(client.view().sources['custom:relay-b'].status, 'unsupported');
  assert.equal(client.view().sources['custom:relay-a'].status, 'idle', 'late failure cannot mutate the departed pool');
});


test('vendor settings status and manual refresh cover provider-scoped account sources', async () => {
  const { client, calls } = adapterClient({ cfgEntries: [['ds-a', 'https://api.deepseek.com/v1', 'sk-a']] });
  client.setProviders(['ds-a']);
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ balance_infos: [
    { currency: 'CNY', total_balance: '10', granted_balance: '0', topped_up_balance: '10' },
  ] })));
  await flush();
  const config = client.sourcesConfig().find(s => s.id === 'deepseek');
  assert.equal(config.status, 'ok');
  assert.equal(config.keyConfigured, true);
  assert.equal(config.keySource, 'provider_config');
  client.refreshSource('deepseek');
  assert.equal(calls.length, 2, 'vendor refresh reaches its provider-specific source');
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ balance_infos: [
    { currency: 'CNY', total_balance: '9', granted_balance: '0', topped_up_balance: '9' },
  ] })));
  await flush();
  assert.equal(client.view().sources['deepseek:ds-a'].balance.amount, 9);
});

const SUB2API_USAGE = {
  isValid: true, mode: 'unrestricted', unit: 'USD', remaining: 66.90158933, planName: 'Fixture subscription',
  subscription: { daily_limit_usd: 100, daily_usage_usd: 33.09841067,
    weekly_limit_usd: 250, weekly_usage_usd: 45.91393736,
    monthly_limit_usd: 1000, monthly_usage_usd: 69.38740268,
    expires_at: '2027-04-25T13:06:06.850682+08:00' },
};

test('sub2api subscription normalizes all windows without labelling daily remaining as wallet balance', () => {
  const value = Q.normalizeSub2api(SUB2API_USAGE);
  assert.equal(value.kind, 'plan');
  assert.equal(value.label, 'sub2api');
  assert.equal(value.windows.daily.percent, 33.1);
  assert.equal(value.windows.weekly.percent, 18.4);
  assert.equal(value.windows.monthly.percent, 6.9);
  assert.ok(Math.abs(value.windows.daily.remaining - SUB2API_USAGE.remaining) < 1e-9);
  assert.equal(value.windows.daily.used, 33.09841067);
  assert.equal(value.balance, undefined);
  assert.equal(value.windows.daily.resetsAt, null, 'no inferred reset time');
  assert.equal(value.subscription.expiresAt, SUB2API_USAGE.subscription.expires_at);
  assert.deepEqual(Q.normalizeSub2api({ isValid: true, mode: 'balance', unit: 'USD', remaining: 0 }),
    { label: 'sub2api', kind: 'balance', balance: { amount: 0, currency: 'USD' } });
  assert.equal(Q.normalizeSub2api({ remaining: 10 }), null, 'ambiguous JSON not classified');
  assert.throws(() => Q.normalizeSub2api({ ...SUB2API_USAGE, isValid: false }), e => e.code === 'auth_failed');
  assert.throws(() => Q.normalizeSub2api({ ...SUB2API_USAGE, subscription: {} }), e => e.code === 'parse_error');
});

test('sub2api query stays same-origin and handles configured root or /v1 prefix exactly once', async () => {
  for (const [base, endpoint] of [
    ['https://relay.example.com', 'https://relay.example.com/v1/usage'],
    ['https://relay.example.com/v1/', 'https://relay.example.com/v1/usage'],
    ['https://relay.example.com/proxy/v1', 'https://relay.example.com/proxy/v1/usage'],
  ]) {
    assert.equal(Q.relayQuotaUrls(base).sub2api, endpoint);
    const { client, calls } = adapterClient({ cfgEntries: [['gw', base, 'fake-key']] });
    client.noteProvider('gw'); client.tick();
    assert.equal(calls[0].url, endpoint);
    calls[0].d.resolve(fakeRes(200, JSON.stringify(SUB2API_USAGE)));
    await flush();
    assert.equal(calls.length, 1, 'matched protocol stops probing legacy');
    assert.equal(client.view().windows.daily.percent, 33.1);
    assert.equal(client.view().label, 'sub2api');
    assert.equal(client.view().subscription.expiresAt, SUB2API_USAGE.subscription.expires_at);
    assert.equal(client.view().balance, null);
  }
  assert.throws(() => Q.relayQuotaUrls('https://user:pass@relay.example.com'), e => e.code === 'parse_error');
  assert.throws(() => Q.relayQuotaUrls('http://relay.example.com'), e => e.code === 'parse_error');
});

test('sub2api 401 and 429 are classified, not masked as unsupported with extra probes', async () => {
  for (const [code, status] of [[401, 'auth_failed'], [429, 'rate_limited']]) {
    const { client, calls } = adapterClient({ cfgEntries: [['gw', 'https://relay.example.com/v1', 'fake-key']] });
    client.noteProvider('gw'); client.tick();
    calls[0].d.resolve(fakeRes(code, '{}'));
    await flush();
    assert.equal(client.view().status, status);
    assert.equal(calls.length, 1);
  }
});

test('legacy fallback cannot turn a failed or missing usage query into a full balance', async () => {
  const { client, calls } = adapterClient({ cfgEntries: [['gw', 'https://relay.example.com/v1', 'fake-key']] });
  client.noteProvider('gw'); client.tick();
  calls[0].d.resolve(fakeRes(404, '{}')); await flush();
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ hard_limit_usd: 100 }))); await flush();
  calls[2].d.resolve(fakeRes(200, '{}')); await flush();
  assert.equal(client.view().status, 'parse_error');
  assert.equal(client.view().balance, undefined);
});


test('audited official balances accept zero, require complete totals and retain SiliconFlow region', async () => {
  const cases = [
    ['ds', 'https://api.deepseek.com/v1', { balance_infos: [{ currency: 'CNY', total_balance: '0', granted_balance: '0', topped_up_balance: '0' }] }, 0, 'CNY', 'https://api.deepseek.com/user/balance'],
    ['sf-cn', 'https://api.siliconflow.cn/v1', { data: { balance: '1', chargeBalance: '9', totalBalance: '10' } }, 10, 'CNY', 'https://api.siliconflow.cn/v1/user/info'],
    ['sf-en', 'https://api.siliconflow.com/v1', { data: { balance: '1', totalBalance: '10' } }, 10, 'USD', 'https://api.siliconflow.com/v1/user/info'],
  ];
  for (const [id, base, body, amount, currency, url] of cases) {
    const { client, calls } = adapterClient({ cfgEntries: [[id, base, 'fake-key']] });
    client.noteProvider(id); client.tick();
    assert.equal(calls[0].url, url);
    calls[0].d.resolve(fakeRes(200, JSON.stringify(body))); await flush();
    assert.equal(client.view().balance.amount, amount);
    assert.equal(client.view().balance.currency, currency);
  }
  const { client, calls } = adapterClient({ cfgEntries: [['sf', 'https://api.siliconflow.cn/v1', 'fake-key']] });
  client.noteProvider('sf'); client.tick(); calls[0].d.resolve(fakeRes(410, '{}')); await flush();
  assert.equal(client.view().status, 'unsupported');
  assert.equal(client.view().reason, 'endpoint_retired');
});

test('OpenRouter account credits require an explicit management key, not the inference key', async () => {
  const plain = adapterClient({ cfgEntries: [['or', 'https://openrouter.ai/api/v1', 'inference-key']] });
  plain.client.noteProvider('or'); plain.client.tick();
  assert.equal(plain.calls.length, 0);
  assert.equal(plain.client.view().status, 'not_configured');
  for (const [body, status, amount] of [
    [{ data: { total_credits: 20, total_usage: 5 } }, 'ok', 15],
    [{ data: { total_credits: 20 } }, 'parse_error', undefined],
  ]) {
    const x = adapterClient({ env: { OPENROUTER_MANAGEMENT_KEY: 'management-key' } });
    x.client.tick();
    assert.equal(x.calls.length, 1, 'env-only management credential activates the adapter');
    x.calls[0].d.resolve(fakeRes(200, JSON.stringify(body))); await flush();
    const view = x.client.view().sources.openrouter;
    assert.equal(view.status, status);
    if (status === 'ok') assert.equal(view.balance.amount, amount);
    else assert.equal(view.balance, undefined, 'missing usage never becomes zero spend');
  }
});

test('env-only credentials activate enabled vendor adapters, explicit per-source opt-out prevents requests', async () => {
  for (const [env, id] of [
    [{ DEEPSEEK_API_KEY: 'ds' }, 'deepseek'], [{ SILICONFLOW_API_KEY: 'sf' }, 'siliconflow'],
  ]) {
    const x = adapterClient({ env }); x.client.tick();
    assert.equal(x.calls.length, 1, id + ' env credential reaches fetch');
    x.client.dispose();
  }
  // 额度分级：minimax/kimi/commandcode 改为 Tier 2 且 defaultOn:false——
  // 仅凭 env key 不再自动激活，须在 ⚙ 面板显式打开（sources.<id>.enabled === true）才发请求
  for (const [env, id] of [
    [{ MINIMAX_API_KEY: 'mm' }, 'minimax'], [{ KIMI_CODING_API_KEY: 'kimi' }, 'kimi'],
    [{ COMMANDCODE_API_KEY: 'cc' }, 'commandcode'],
  ]) {
    const off = adapterClient({ env }); off.client.tick();
    assert.equal(off.calls.length, 0, id + ' env credential alone no longer auto-activates');
    assert.equal(off.client.sourcesConfig().find(x => x.id === id).enabled, false);
    const on = adapterClient({ env, secrets: { sources: { [id]: { enabled: true } } } });
    on.client.tick();
    assert.equal(on.calls.length, 1, id + ' explicitly enabled with an env-only credential reaches fetch');
    off.client.dispose(); on.client.dispose();
  }
  const cline = adapterClient({ env: { CLINE_API_KEY: 'cline' }, secrets: { sources: { cline: { enabled: true } } } });
  cline.client.tick();
  assert.equal(cline.calls.length, 1, 'explicitly enabled cline with env-only credential reaches fetch');
  cline.client.dispose();
  const off = adapterClient({ cfgEntries: [['ds', 'https://api.deepseek.com/v1', 'ds']],
    env: { DEEPSEEK_API_KEY: 'env-ds' }, secrets: { sources: { deepseek: { enabled: false } } } });
  off.client.noteProvider('ds'); off.client.tick();
  assert.equal(off.calls.length, 0, 'primary also honors vendor opt-out');
  assert.equal(off.client.view().status, 'disabled');
  assert.equal(off.client.sourcesConfig().find(x => x.id === 'deepseek').enabled, false);
});

test('BigModel write-only settings key is consumed even without a host login credential', async () => {
  const x = adapterClient({ secrets: { sources: { bigmodel: { enabled: true, apiKey: 'explicit-key' } } } });
  x.client.noteProvider('account:bigmodel-individual-coding-plan'); x.client.tick();
  assert.equal(x.calls.length, 2);
  for (const c of x.calls) c.d.resolve(fakeRes(200, c.url.includes('subscription') ? SUB_OK : OK_BODY));
  await flush();
  assert.equal(x.client.view().status, 'ok');
});


test('default-on vendor activates from a saved credential, while explicit disable blocks manual refresh too', async () => {
  const config = { sources: { deepseek: { apiKey: 'configured-key' } } };
  const x = adapterClient({ secrets: config }); x.client.tick();
  assert.equal(x.calls.length, 1, 'saving a default-on source key is sufficient to activate');
  x.calls[0].d.resolve(fakeRes(200, JSON.stringify({ balance_infos: [
    { currency: 'CNY', total_balance: '0', granted_balance: '0', topped_up_balance: '0' },
  ] }))); await flush();
  config.sources.deepseek.enabled = false;
  x.client.credentialsChanged(); x.client.tick(); x.client.refreshSource('deepseek');
  assert.equal(x.calls.length, 1, 'explicit opt-out is enforced at the request entry');
});

test('sub2api malformed subscription or unknown mode never becomes a wallet balance', () => {
  for (const subscription of [[], '', 'invalid', 5, true]) {
    assert.throws(() => Q.normalizeSub2api({ ...SUB2API_USAGE, subscription }), e => e.code === 'parse_error');
  }
  for (const mode of ['unknown', '', 'unrestricted', 'subscription', 'quota']) {
    assert.throws(() => Q.normalizeSub2api({ isValid: true, mode, unit: 'USD', remaining: 50 }), e => e.code === 'parse_error');
  }
});


const SUBSCRIPTION_NOW = Date.parse('2026-10-22T04:00:00Z');
function subscriptionSample(fields) {
  return { success: true, data: [{
    status: 'VALID', inCurrentPeriod: true, productName: 'GLM Coding Max', version: 'V1',
    valid: '2027-03-14 10:00 ~ 2028-03-14 10:00',
    currentRenewTime: '2026-03-14', nextRenewTime: '2027-03-14', billingCycle: 'annually',
    autoRenew: 0, ...fields,
  }] };
}

test('subscription expiry prefers the current renewal boundary over a future annual valid interval', () => {
  for (const autoRenew of [false, 0]) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ autoRenew }), SUBSCRIPTION_NOW);
    assert.equal(plan.validStart, '2026-03-14');
    assert.equal(plan.validEnd, '2027-03-14');
    assert.equal(plan.renewAt, undefined);
    assert.doesNotMatch(JSON.stringify(plan), /2028-03-14/);
    assert.equal(plan.billingCycle, undefined, 'only normalized presentation fields cross the snapshot boundary');
  }
});

test('automatic renewal exposes the next charge date without claiming a final expiry', () => {
  for (const autoRenew of [true, 1]) {
    assert.deepEqual(Q.normalizeSubscriptionPlan(subscriptionSample({ autoRenew }), SUBSCRIPTION_NOW), {
      version: 'V1', productName: 'GLM Coding Max',
      validStart: '2026-03-14', validEnd: '', renewAt: '2027-03-14',
      validStartMs: 1773417600000, renewBoundaryMs: 1805040000000,   // A03 additive：服务端日历精确时刻
    });
  }
});

test('only a valid interval containing today may supply a missing renewal boundary', () => {
  const current = '2026-03-14 10:00:00-2027-03-14 10:00:00';
  for (const nextRenewTime of [undefined, '', 'not-a-date', '2027-02-30', '2026-01-01']) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ valid: current, nextRenewTime }), SUBSCRIPTION_NOW);
    assert.equal(plan.validStart, '2026-03-14');
    assert.equal(plan.validEnd, '2027-03-14');
  }
  for (const valid of [
    '2027-03-14 10:00 ~ 2028-03-14 10:00', // future period
    '2025-03-14 ~ 2026-03-14',             // expired period
    '2027-03-14 ~ 2026-03-14',             // reversed
    '2026-02-30 ~ 2027-03-14',             // invalid calendar day
    'not-a-range',
  ]) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ valid, nextRenewTime: '', currentRenewTime: '' }), SUBSCRIPTION_NOW);
    assert.equal(plan.validEnd, '', 'unconfirmed valid interval cannot become the expiry');
    assert.equal(plan.validStart, '');
    assert.equal(plan.productName, 'GLM Coding Max');
    assert.equal(plan.version, 'V1');
  }
});

test('auto-renew without an explicit next charge date labels a current interval only as the current period', () => {
  const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ autoRenew: 1, nextRenewTime: '',
    valid: '2026-03-14 10:00 ~ 2027-03-14 10:00' }), SUBSCRIPTION_NOW);
  assert.equal(plan.validEnd, '');
  assert.equal(plan.renewAt, undefined);
  assert.equal(plan.periodEnd, '2027-03-14');
});

test('renewal-day morning keeps the current-period expiry instead of jumping to next year', () => {
  const plan = Q.normalizeSubscriptionPlan(subscriptionSample({}), Date.parse('2027-03-14T09:00:00+08:00'));
  assert.equal(plan.validEnd, '2027-03-14');
  assert.doesNotMatch(JSON.stringify(plan), /2028-03-14/);
});

test('charged instant passed: next period genuinely current for manual; stale auto-renew hides dates', () => {
  // 非自动续费：10:00 已过，valid 新周期（2027-03-14 10:00~2028-03-14 10:00）真实生效
  const manual = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime: '2027-03-14 10:00:00' }),
    Date.parse('2027-03-14T11:00:00+08:00'));
  assert.equal(manual.validStart, '2027-03-14');
  assert.equal(manual.validEnd, '2028-03-14', 'next period really started; showing it is correct');
  // 自动续费陈旧行（已扣费但 nextRenewTime 未更新）：不知道新扣费日，隐藏日期不猜
  const auto = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime: '2027-03-14 10:00:00', autoRenew: 1 }),
    Date.parse('2027-03-14T11:00:00+08:00'));
  assert.equal(auto.validEnd, '');
  assert.equal(auto.renewAt, undefined);
});

test('legal datetime nextRenewTime keeps renewAt/expiry like the host mapper accepts', () => {
  const cases = [
    ['2027-03-14 10:00:00', 1, 'renewAt'],
    ['2027-03-14T10:00:00+08:00', 1, 'renewAt'],
    ['2027-03-14T02:00:00Z', 1, 'renewAt'],
    ['2027-03-14 10:00', 0, 'validEnd'],
  ];
  for (const [nextRenewTime, autoRenew, key] of cases) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime, autoRenew }), SUBSCRIPTION_NOW);
    assert.equal(plan[key], '2027-03-14', nextRenewTime);
  }
});

test('malformed times inside the valid interval reject the whole fallback', () => {
  for (const valid of [
    '2026-03-14 25:99 ~ 2027-03-14 99:99',
    '2026-03-14 10:00 ~ 2027-03-14 25:00',
  ]) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ valid, nextRenewTime: '', currentRenewTime: '' }), SUBSCRIPTION_NOW);
    assert.equal(plan.validEnd, '', valid);
    assert.equal(plan.validStart, '');
  }
});

test('subscription dates validate the calendar, avoid year subtraction and keep the service calendar day', () => {
  const leap = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime: '2028-02-29', currentRenewTime: '2026-02-29' }), SUBSCRIPTION_NOW);
  assert.equal(leap.validEnd, '2028-02-29', 'use the explicit boundary rather than subtracting one year');
  assert.equal(leap.validStart, '', 'invalid calendar start is not exposed');
  for (const nextRenewTime of ['2027-03-14 25:00', '2027-03-14junk', '2027-13-01', '2027-00-10', '2027-03-14T10:00+08:99']) {
    const plan = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime, currentRenewTime: '' }), SUBSCRIPTION_NOW);
    assert.equal(plan.validEnd, '', nextRenewTime);
  }
  const day = Date.parse('2026-10-21T16:30:00Z'); // already 2026-10-22 in the BigModel service calendar
  const future = Q.normalizeSubscriptionPlan(subscriptionSample({ nextRenewTime: '', currentRenewTime: '',
    valid: '2026-10-21 00:00 ~ 2026-10-22 00:00' }), day);
  assert.equal(future.validEnd, '', 'end of yesterday\'s interval is not a current entitlement');
});


/* ---------- issue #68：apiKey 模式连接（bigmodel-api[-N] / zai-api[-N]） ---------- */
function apiKeyRules(rules) {
  return { config: { providerConfigRules: { providerRules: rules.map(([id, type, apiKey, baseUrl]) => (
    { providerId: id, providerName: id, config: { access: { type, apiKey }, api: baseUrl ? { baseUrl } : {} } }
  )) } } };
}
function apiKeyClient({ rules, creds, env, secrets }) {
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}), now: () => T0,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    customCfgPath: "/virtual/provider_config.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) { if (!creds) throw new Error("ENOENT"); return creds; }
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return apiKeyRules(rules || []);
    },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url, auth: init.headers.authorization, d }); return d.promise; },
  });
  return { client, calls };
}
const quotaCalls = (x) => x.calls.filter((c) => c.url.indexOf("/quota/limit") >= 0);

test("apiKey mode: bigmodel-api-2 coding-plan key hits the quota endpoint with a bare header and fills the isolated source", async () => {
  const x = apiKeyClient({ rules: [["bigmodel-api", "api-key", "sk-plain"], ["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]] });
  x.client.noteProvider("bigmodel-api-2");
  x.client.tick();
  const q = quotaCalls(x);
  assert.equal(q.length, 1);
  assert.equal(q[0].url, BIGMODEL_URL);
  assert.equal(q[0].auth, "sk-plan");
  for (const c of x.calls) c.d.resolve(fakeRes(200, c.url.indexOf("subscription") >= 0 ? SUB_OK : OK_BODY));
  await flush();
  const v = x.client.view();
  assert.equal(v.byProvider["bigmodel-api-2"], "bigmodel:bigmodel-api-2");
  assert.equal(v.sources["bigmodel:bigmodel-api-2"].status, "ok");
  assert.equal(v.sources["bigmodel:bigmodel-api-2"].windows.fiveHour.percent, 26);
  assert.equal(v.sources["bigmodel:bigmodel-api-2"].keySource, undefined);
  assert.ok(!JSON.stringify(v).includes("sk-plan"), "key never reaches the view");
});

test("apiKey mode: plain provider session still prefers the family coding-plan key over its own plain key", async () => {
  const x = apiKeyClient({ rules: [["bigmodel-api", "api-key", "sk-plain"], ["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]] });
  x.client.noteProvider("bigmodel-api");
  x.client.tick();
  assert.equal(quotaCalls(x)[0].auth, "sk-plan");
  x.client.dispose();
  const y = apiKeyClient({ rules: [["bigmodel-api", "api-key", "sk-plain"]] });
  y.client.noteProvider("bigmodel-api");
  y.client.tick();
  assert.equal(quotaCalls(y)[0].auth, "sk-plain");   // 无编码套餐 key：用自身 key，交服务端判 no_plan
  y.client.dispose();
});

test("apiKey mode: zai-api uses Bearer on api.z.ai and never borrows a bigmodel key", async () => {
  const x = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-bm"], ["zai-api", "api-key", "sk-zai"]] });
  x.client.noteProvider("zai-api");
  x.client.tick();
  const q = quotaCalls(x);
  assert.equal(q.length, 1);
  assert.equal(q[0].url, "https://api.z.ai/api/monitor/usage/quota/limit");
  assert.equal(q[0].auth, "Bearer sk-zai");
  x.client.dispose();
  const none = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-bm"]] });
  none.client.noteProvider("zai-api");
  none.client.tick();
  assert.equal(none.calls.length, 0);
  assert.equal(none.client.view().sources["zai:zai-api"].status, "not_configured");
  none.client.dispose();
});

test("apiKey mode: env and write-only settings keys outrank provider_config; OAuth credentials do not outrank it", () => {
  const env = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]], env: { ZCODE_BIGMODEL_USAGE_API_KEY: "sk-env" } });
  env.client.noteProvider("bigmodel-api-2"); env.client.tick();
  assert.equal(quotaCalls(env)[0].auth, "sk-env");
  const sec = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]], secrets: { sources: { bigmodel: { apiKey: "sk-set" } } } });
  sec.client.noteProvider("bigmodel-api-2"); sec.client.tick();
  assert.equal(quotaCalls(sec)[0].auth, "sk-set");
  const oauth = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]], creds: CRED_FILE("jwt.oauth.token") });
  oauth.client.noteProvider("bigmodel-api-2"); oauth.client.tick();
  assert.equal(quotaCalls(oauth)[0].auth, "sk-plan");
  for (const x of [env, sec, oauth]) x.client.dispose();
});

test("apiKey mode: provider key aimed at a third-party base URL is never sent to the official domain", () => {
  const x = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-leak", "https://relay.example.com/v1"]] });
  x.client.noteProvider("bigmodel-api-2"); x.client.tick();
  assert.equal(x.calls.length, 0);
  const ok = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-ok", "https://open.bigmodel.cn/api/coding/paas/v4"]] });
  ok.client.noteProvider("bigmodel-api-2"); ok.client.tick();
  assert.equal(quotaCalls(ok)[0].auth, "sk-ok");
  const evil = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-evil", "https://bigmodel.cn.evil.com"]] });
  evil.client.noteProvider("bigmodel-api-2"); evil.client.tick();
  assert.equal(evil.calls.length, 0);
  for (const c of [x, ok, evil]) c.client.dispose();
});

test("apiKey mode: replacing the provider key unfreezes a no_plan source; key file change is the only trigger", async () => {
  const rules = [["bigmodel-api", "api-key", "sk-old"]];
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => T0, credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json", customCfgPath: "/virtual/provider_config.json",
    readFile: (p) => { if (p.endsWith("credentials.json")) throw new Error("ENOENT"); if (p.endsWith("quota-secrets.json")) return { sources: {} }; return apiKeyRules(rules); },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url, auth: init.headers.authorization, d }); return d.promise; },
  });
  const quotaOnly = () => calls.filter((c) => c.url.indexOf("/quota/limit") >= 0);
  client.noteProvider("bigmodel-api"); client.tick();
  quotaOnly()[0].d.resolve(fakeRes(200, JSON.stringify({ code: 500, msg: "当前用户不存在coding plan", success: false })));
  for (const c of calls) if (c.url.indexOf("subscription") >= 0) c.d.resolve(fakeRes(200, "{}"));
  await flush();
  assert.equal(client.view().sources["bigmodel:bigmodel-api"].status, "no_plan");
  client.tick();
  assert.equal(quotaOnly().length, 1);   // 冻结
  rules[0][2] = "sk-new";
  client.credentialsChanged(); client.tick();
  assert.equal(quotaOnly().length, 2);
  assert.equal(quotaOnly()[1].auth, "sk-new");
  client.dispose();
});

/* ---------- 变异审查补充（issue #68） ---------- */
const sendKey = (rules, provider, opts) => {
  const x = apiKeyClient(Object.assign({ rules }, opts || {}));
  x.client.noteProvider(provider); x.client.tick();
  const a = quotaCalls(x).map((c) => c.auth);
  x.client.dispose();
  return a;
};

test("apiKey mode: zai-api baseUrl host gate (official ok; lookalikes and bigmodel hosts rejected)", () => {
  const mk = (u) => [["zai-api", "api-key", "sk-z", u]];
  assert.deepEqual(sendKey(mk("https://api.z.ai/api/coding/paas/v4"), "zai-api"), ["Bearer sk-z"]);
  assert.deepEqual(sendKey(mk("https://z.ai"), "zai-api"), ["Bearer sk-z"]);
  assert.deepEqual(sendKey(mk("https://evilz.ai/v1"), "zai-api"), []);          // 无左边界
  assert.deepEqual(sendKey(mk("https://api.z.ai.evil.com/v1"), "zai-api"), []);  // 无右锚
  assert.deepEqual(sendKey(mk("https://open.bigmodel.cn/api/paas/v4"), "zai-api"), []); // 跨家族域
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", "sk-b", "https://api.z.ai/v1"]], "bigmodel-api"), []);
});

test("apiKey mode: bigmodel host gate needs a dot boundary and parseable URL", () => {
  const mk = (u) => [["bigmodel-api", "api-key", "sk-b", u]];
  assert.deepEqual(sendKey(mk("https://evilbigmodel.cn/v1"), "bigmodel-api"), []);
  assert.deepEqual(sendKey(mk("relay.example.com/v1"), "bigmodel-api"), []);        // 无 scheme：URL 抛错，fail-closed
  assert.deepEqual(sendKey(mk("https://evil.com#.bigmodel.cn"), "bigmodel-api"), []); // 以 URL 解析的 hostname 为准
  assert.deepEqual(sendKey(mk("https://open.bigmodel.cn:8443/v1"), "bigmodel-api"), ["sk-b"]);
});

test("apiKey mode: key selection order (own plan > any plan in config order > own plain > first plain), skips empty and third-party keys", () => {
  const P = "zhipu-coding-plan-api-key";
  // 两个编码套餐 key：自身的优先，否则按配置顺序取第一个
  assert.deepEqual(sendKey([["bigmodel-api", P, "sk-p1"], ["bigmodel-api-2", P, "sk-p2"]], "bigmodel-api-2"), ["sk-p2"]);
  assert.deepEqual(sendKey([["bigmodel-api-2", P, "sk-p2"], ["bigmodel-api-3", P, "sk-p3"], ["bigmodel-api", "api-key", "sk-x"]], "bigmodel-api"), ["sk-p2"]);
  // 无套餐 key：自身普通 key 优先于配置里靠前的同家族普通 key
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", "sk-a"], ["bigmodel-api-2", "api-key", "sk-b"]], "bigmodel-api-2"), ["sk-b"]);
  // 自身无可用 key（空 key / 指向第三方）：退到同家族首个可用 key
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", ""], ["bigmodel-api-2", "api-key", "sk-b"]], "bigmodel-api"), ["sk-b"]);
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", "sk-relay", "https://relay.example.com"], ["bigmodel-api-2", "api-key", "sk-b"]], "bigmodel-api"), ["sk-b"]);
  // 空 key 不得被当作"可用"选中（否则会以空 Authorization 发请求）
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", ""]], "bigmodel-api"), []);
  // 同家族多个普通 key，自身不在其中：取配置顺序第一个
  assert.deepEqual(sendKey([["bigmodel-api-2", "api-key", "sk-2"], ["bigmodel-api-3", "api-key", "sk-3"]], "bigmodel-api"), ["sk-2"]);
  // accessType 须以 coding-plan-api-key 结尾
  assert.deepEqual(sendKey([["bigmodel-api", "api-key", "sk-a"], ["bigmodel-api-2", "coding-plan-api-key-legacy", "sk-b"]], "bigmodel-api"), ["sk-a"]);
});

test("apiKey mode: OAuth (account:*) sessions never pick provider_config keys; apiKey provider without key falls back to OAuth", () => {
  const oauth = CRED_FILE("jwt.oauth.token");
  const x = apiKeyClient({ rules: [["bigmodel-api-2", "zhipu-coding-plan-api-key", "sk-plan"]], creds: oauth });
  x.client.noteProvider("account:bigmodel"); x.client.tick();
  assert.notEqual(quotaCalls(x)[0].auth, "sk-plan");
  x.client.dispose();
  const y = apiKeyClient({ rules: [], creds: oauth });
  y.client.noteProvider("bigmodel-api"); y.client.tick();
  assert.equal(quotaCalls(y).length, 1);   // 回退宿主 OAuth（按产品决定调整本断言，但必须钉死一种行为）
  y.client.dispose();
});

test("apiKey mode: provider id shape is strict (no bare family, no suffix, no case folding)", () => {
  for (const p of ["bigmodel", "zai", "bigmodel-api-x", "zai-api-", "zai-apix", "BigModel-API", "bigmodel-api-2-x", "x-zai-api"]) {
    assert.equal(Q.resolveWanted(p), null, p);
  }
  assert.deepEqual(Q.resolveWanted("zai-api-12"), { family: "zai" });
});

test("apiKey mode: raw key never appears in fingerprints or state", () => {
  const x = apiKeyClient({ rules: [["bigmodel-api", "api-key", "sk-secret-123"]] });
  x.client.noteProvider("bigmodel-api"); x.client.tick();
  for (const st of x.client._states.values()) assert.ok(!JSON.stringify({ fp: st.fingerprint, v: st.value, e: st.lastError }).includes("sk-secret-123"));
  x.client.dispose();
});

/* ---------- v102 预设模板 ---------- */
test("sourcesConfig ships static presets, keyUrl and non-secret baseUrl", () => {
  const { client } = adapterClient({ secrets: { sources: { minimax: { apiKey: "sk-mm", baseUrl: "https://api.minimax.io/" } } } });
  const mm = client.sourcesConfig().find(s => s.id === "minimax");
  assert.deepEqual(mm.presets, [
    { label: "国内站", labelEn: "China", value: "https://api.minimaxi.com" },
    { label: "国际站", labelEn: "Global", value: "https://api.minimax.io" },
  ]);
  assert.equal(mm.keyUrl, "https://platform.minimaxi.com");
  assert.equal(mm.baseUrl, "https://api.minimax.io/");   // 域名回显（模板高亮用），非凭据
  assert.equal(mm.apiKey, undefined, "apiKey must never reach sourcesConfig");
  const ds = client.sourcesConfig().find(s => s.id === "deepseek");
  assert.equal(ds.presets, undefined);
  assert.equal(ds.keyUrl, "https://platform.deepseek.com/api_keys");
  assert.equal(client.sourcesConfig().find(s => s.id === "custom"), undefined);
});

test("siliconflow honours the preset baseUrl only for trusted hosts and derives the currency", async () => {
  const { client, calls } = adapterClient({
    secrets: { sources: { siliconflow: { apiKey: "sk-sf", baseUrl: "https://api.siliconflow.com" } } },
  });
  client.tick();
  assert.equal(calls[0].url, "https://api.siliconflow.com/v1/user/info");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ data: { totalBalance: "9.5" } })));   // 响应无 currency：按域推导
  await flush();
  const st = client.view().sources.siliconflow;
  assert.equal(st.balance.amount, 9.5);
  assert.equal(st.balance.currency, "USD");
});

test("siliconflow falls back to the default origin for untrusted preset hosts", async () => {
  const { client, calls } = adapterClient({
    secrets: { sources: { siliconflow: { apiKey: "sk-sf", baseUrl: "https://evil.example.com" } } },
  });
  client.tick();
  assert.equal(calls[0].url, "https://api.siliconflow.cn/v1/user/info");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ data: { totalBalance: "1", currency: "CNY" } })));
  await flush();
  assert.equal(client.view().sources.siliconflow.status, "ok");
});

test("explicitly disabled sources report status 'disabled' instead of a fake idle", () => {
  const { client } = adapterClient({ secrets: { sources: { deepseek: { enabled: false, apiKey: "sk-ds" } } } });
  const ds = client.sourcesConfig().find(s => s.id === "deepseek");
  assert.equal(ds.enabled, false);
  assert.equal(ds.status, "disabled");   // 旧逻辑在无激活账号时会透传 idle，面板出现「开关已关却显示待查询」
});

/* ---------- 2026-10-24 夜间扫描回归：Kimi 余额零值/回落门 + 火山 post 状态分类 ---------- */

test("kimi: PAYG zero balance is a legal value, not parse_error", async () => {
  const b = adapterClient({ cfgEntries: [["kimi0", "https://api.kimi.com", "sk-payg0"]] });
  b.client.noteProvider("kimi0");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(401, "{}"));   // 非订阅 Key → PAYG 回落
  await flush();
  const paygCalls = b.calls.filter((c) => c.url.indexOf("moonshot") >= 0);
  paygCalls[paygCalls.length - 1].d.resolve(fakeRes(200, JSON.stringify({ available_balance: 0 })));
  await flush();
  const v = b.client.view();
  assert.equal(v.status, "ok", "零余额可显示（旧实现被 || 短路成 parse_error 30 分钟退避）");
  assert.equal(v.balance.amount, 0);
});

test("kimi: transient subscription-endpoint failures do not masquerade as PAYG balance", async () => {
  const b = adapterClient({ cfgEntries: [["kimi5", "https://api.kimi.com", "sk-x"]] });
  b.client.noteProvider("kimi5");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(502, "bad gateway"));   // /usages 瞬时失败
  await flush();
  const second = b.calls.find((c) => c.url.endsWith("/coding/v1/usage"));
  assert.ok(second, "回落尝试第二订阅端点");
  second.d.resolve(fakeRes(500, "boom"));              // 也失败
  await flush();
  await flush();
  const moonshot = b.calls.filter((c) => c.url.indexOf("moonshot") >= 0);
  assert.equal(moonshot.length, 0, "订阅端点瞬时失败不得查 PAYG 余额冒充套餐");
  const sv = b.client.view();
  assert.equal(sv.status, "network_error", "按网络错误分类进入常规退避");
});

test("volcano post: non-JSON gateway error page maps to network_error, not 30-min parse_error", async () => {
  const b = adapterClient({ secrets: { sources: { volcano: { enabled: true, accessKeyId: "ak", secretAccessKey: "sk" } } } });
  b.client.noteProvider("volcano");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(502, "<html>Gateway Timeout</html>"));   // AFP 探测：瞬时失败被有意吞掉继续探 CodingPlan
  await flush();
  const cp = b.calls.find((c) => c.url.indexOf("GetCodingPlanUsage") >= 0);
  cp.d.resolve(fakeRes(502, "<html>Gateway Timeout</html>"));
  await flush();
  const sv = b.client.view().sources.volcano;
  assert.equal(sv.status, "network_error", "非 JSON 错误页按状态分类走阶梯退避（旧实现 parse_error 30 分钟）");
});

test("volcano post: 400 with JSON signature envelope stays auth_failed (envelope precedes status)", async () => {
  const b = adapterClient({ secrets: { sources: { volcano: { enabled: true, accessKeyId: "bad", secretAccessKey: "bad" } } } });
  b.client.noteProvider("volcano");
  b.client.tick();
  b.calls[0].d.resolve(fakeRes(400, JSON.stringify({ ResponseMetadata: { Error: { Code: "SignatureDoesNotMatch" } } })));
  await flush();
  assert.equal(b.client.view().sources.volcano.status, "auth_failed");
});

/* ---------- 2026-10-24 第 4 轮回归：team 词边界 / 坏 baseUrl 归 unsupported ---------- */

test("team detection uses exact provider ids: substring-only ids are not team plans", () => {
  assert.deepEqual(Q.resolveWanted("account:bigmodel-team-coding-plan"), { family: "bigmodel", team: true });
  assert.deepEqual(Q.resolveWanted("account:zai-team-coding-plan"), { family: "zai", team: true });
  assert.deepEqual(Q.resolveWanted("account:zai-team"), { family: "zai" });   // 非规范形沿家族前缀，不误判团队
  const steam = Q.resolveWanted("account:steam-promo");   // 含 "team" 子串的假想 id
  assert.ok(!steam || !steam.unsupported || steam.unsupported !== "team",
    "substring match must not misclassify: " + JSON.stringify(steam));
});

test("empty/invalid relay baseUrl classifies as unsupported, not parse_error", () => {
  assert.throws(() => Q.relayQuotaUrls(""), e => e.code === "unsupported");
  assert.throws(() => Q.relayQuotaUrls("not a url"), e => e.code === "unsupported");
  // scheme/userinfo 安全门维持既有分类（parse_error），测试 976-977 已锁定
});

/* ---------- v135 重置卡轮询器（独立链：reset/status 只读，绝不调 /opportunity） ---------- */
const RESET_URL = "https://zcode.z.ai/api/v1/coding-plan/reset/status";   // 实测定案：ZCode API 基址，与 OAuth token 端点同源
const RESET_ZAI_URL = RESET_URL;   // 两族同端点，仅 X-Bigmodel-Authorization 凭据键不同
const RESET_BODY = JSON.stringify({ code: 0, success: true, data: {
  available_five_hour_resets: [{ expire_at: 1793176110 }],   // 秒级
  available_week_resets: [{ expire_at: 1793176110955 }],      // 毫秒级
} });
const RESET_EMPTY = JSON.stringify({ code: 0, success: true, data: { available_five_hour_resets: [], available_week_resets: [] } });
const RESET_LIST_URL = "https://bigmodel.cn/api/biz/customer-package-reset/list?targetType=PERSONAL";
const RESET_LIST_BODY = JSON.stringify({ code: 200, msg: "操作成功", success: true, data: {
  customerId: 1, targetType: "PERSONAL", organizationId: null, projectId: null,
  lastFiveHourResetTime: "2026-10-28 14:48:26", lastWeekResetTime: null,
  fiveHourResets: [
    { recordId: 7, grantType: "GLOBAL", expireTime: "2026-12-22 23:59:59", available: true },
    { recordId: 6, grantType: "GLOBAL", expireTime: "2026-10-26 20:20:00", available: false },
    { recordId: 5, grantType: "GLOBAL", expireTime: "2026-10-20 20:20:00", available: false },   // 超 7 天不采信
  ],
  weekResets: [],
} });
const RESET_CREDS = (jwt) => ({
  "oauth:bigmodel:access_token": encryptValue("oauth.tok"),
  "oauth:zai:access_token": encryptValue("zai.oauth.tok"),
  zcodejwttoken: encryptValue(jwt || "zcode.jwt.tok"),
});

test("reset normalize: sec/ms adaptive, expired filtered, empty arrays legal, missing arrays parse_error", () => {
  const v = Q.normalizeResetStatus({
    code: 0, success: true,
    data: { available_five_hour_resets: [{ expire_at: 1793176110 }, { expire_at: 1793176110955 }, { expire_at: 1 }],
            available_week_resets: [{ expire_at: 1793176110 }] },
  }, 1793176100000);
  assert.deepEqual(v.fiveHour.map((c) => c.expireAt), [1793176110000, 1793176110955]);   // 秒→毫秒、过期卡滤除
  assert.deepEqual(v.week.map((c) => c.expireAt), [1793176110000]);
  assert.equal(v.count, 3);
  assert.equal(v.expireAt, 1793176110000);   // 最早到期
  const zero = Q.normalizeResetStatus({ code: 0, success: true, data: { available_five_hour_resets: [], available_week_resets: [] } }, 1);
  assert.equal(zero.count, 0);
  assert.equal(zero.expireAt, 0);
  assert.throws(() => Q.normalizeResetStatus({ code: 0, success: true, data: {} }, 1), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeResetStatus(null, 1), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeResetStatus({ code: 0, data: { available_five_hour_resets: [] } }, 1), (e) => e.code === "parse_error");
  assert.throws(() => Q.normalizeResetStatus({ code: 0, data: { available_five_hour_resets: [], available_week_resets: {} } }, 1), (e) => e.code === "parse_error");
});

test("reset normalize: retain seven-day history, count only valid cards, earliest across families", () => {
  const now = 1800000000000, day = 86400000;
  const v = Q.normalizeResetStatus({ code: 0, data: {
    available_five_hour_resets: [now - 7 * day - 1, now - 7 * day, now, now + 5000].map(expire_at => ({ expire_at })),
    available_week_resets: [{ expire_at: now + 1000 }, { expire_at: now - 1 }],
  } }, now);
  assert.deepEqual(v.fiveHour.map(c => c.expireAt), [now - 7 * day, now, now + 5000]);
  assert.deepEqual(v.week.map(c => c.expireAt), [now - 1, now + 1000]);
  assert.equal(v.count, 2);
  assert.equal(v.expireAt, now + 1000);
});

test("reset normalize: numeric zero envelope and every card timestamp are required", () => {
  const data = { available_five_hour_resets: [], available_week_resets: [] };
  for (const code of [undefined, null, "0", NaN, Infinity]) {
    assert.throws(() => Q.normalizeResetStatus({ code, data }, T0), (e) => e.code === "parse_error");
  }
  for (const code of [200, 3301, -1]) {
    assert.throws(() => Q.normalizeResetStatus({ code, data }, T0), (e) => e.code === "network_error");
  }
  assert.throws(() => Q.normalizeResetStatus({ code: 0, success: false, data }, T0), (e) => e.code === "network_error");
  assert.throws(() => Q.normalizeResetStatus({ code: 0, ...data }, T0), (e) => e.code === "parse_error");
  for (const bad of [null, {}, { expire_at: 0 }, { expire_at: -1 }, { expire_at: "1793176110" },
    { expire_at: NaN }, { expire_at: Infinity }, { expire_at: null }]) {
    for (const key of ["available_five_hour_resets", "available_week_resets"]) {
      const invalid = Object.assign({}, data, { [key]: [{ expire_at: 1793176110 }, bad] });
      assert.throws(() => Q.normalizeResetStatus({ code: 0, data: invalid }, T0),
        (e) => e.code === "parse_error", key + " rejects " + String(bad && bad.expire_at));
    }
  }
});

function makeResetClient({ creds = RESET_CREDS(), reset = true, quota = true, resetOk = true, listOk = true, resetList = false } = {}) {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    readFile: () => creds,
    quotaEnabled: () => quota,
    resetEnabled: () => reset,
    resetList,
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/biz/subscription/list") >= 0) return Promise.resolve(fakeRes(200, SUB_OK));
      if (url.indexOf("/api/biz/customer-package-reset/list") >= 0) {
        const d = deferred();
        calls.push({ url, headers: init.headers, d });
        if (listOk === "http503") { d.resolve(fakeRes(503, "server gone")); return d.promise; }
        d.resolve(fakeRes(200, listOk === false ? JSON.stringify({ code: 500, msg: "boom", success: false }) : RESET_LIST_BODY));
        return d.promise;
      }
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        const d = deferred();
        calls.push({ url, headers: init.headers, d });
        d.resolve(fakeRes(200, resetOk ? RESET_BODY : RESET_EMPTY));
        return d.promise;
      }
      const d = deferred();
      calls.push({ url, headers: init.headers, d });
      return d.promise;
    },
  });
  return { client, clock, calls };
}


test("reset list normalize: per-card whitelist with grantType, 7-day expired, bad shape null", () => {
  const t = Date.parse("2026-10-28T12:00:00+08:00");
  const v = Q.normalizeResetList({ code: 200, success: true, data: {
    fiveHourResets: [
      { recordId: 7, grantType: "GLOBAL", expireTime: "2026-12-22 23:59:59", available: true },
      { recordId: 6, grantType: "GLOBAL", expireTime: "2026-10-26 20:20:00", available: false },   // 7 天内过期：保留
      { recordId: 5, grantType: "GLOBAL", expireTime: "2026-10-20 20:20:00", available: false },   // 超 7 天：丢弃
      { grantType: "GLOBAL", expireTime: "garbage", available: false },                            // 非法时间：丢弃
      { grantType: "GLOBAL", expireTime: "2026-10-27 09:00:00" },                                  // 缺 available 按未使用
    ],
    weekResets: [{ grantType: "WEEK", expireTime: "2026-10-27 09:00:00", available: false }],
    lastFiveHourResetTime: "2026-10-28 14:48:26", lastWeekResetTime: null,
  } }, t);
  assert.deepEqual(v.list.fiveHour.map((c) => [c.expireAt, c.grantType, c.available]), [
    [Date.parse("2026-10-26T20:20:00+08:00"), "GLOBAL", false],
    [Date.parse("2026-10-27T09:00:00+08:00"), "GLOBAL", false],
    [Date.parse("2026-12-22T23:59:59+08:00"), "GLOBAL", true],
  ]);
  assert.deepEqual(v.list.week.map((c) => [c.expireAt, c.grantType, c.available]),
    [[Date.parse("2026-10-27T09:00:00+08:00"), "WEEK", false]]);
  assert.equal(v.lastFiveHour, "2026-10-28 14:48:26");
  assert.equal(v.lastWeek, null);
  for (const bad of [null, {}, { code: 500, success: false, data: {} },
    { code: 200, data: {} }, { code: 200, data: { fiveHourResets: [] } }]) {
    assert.equal(Q.normalizeResetList(bad, t), null, JSON.stringify(bad));
  }
});

test("reset list enrichment: merged into view when enabled, silent on failure, absent when gate off", async () => {
  const on = makeResetClient({ resetList: true });
  on.clock.t = Date.parse("2026-10-28T12:00:00+08:00");   // 夹具过期卡以该时钟判 7 天窗口（10-20 卡恰超 7 天）
  on.client.tick();
  await flush();
  const big = on.client.view().resets.bigmodel;
  assert.equal(big.status, "ok");
  assert.deepEqual(big.list.fiveHour.map((c) => [c.grantType, c.available]), [["GLOBAL", false], ["GLOBAL", true]]);   // expireAt 升序（夹具：10-26 过期 + 12-22 可用）
  assert.equal(big.lastFiveHour, "2026-10-28 14:48:26");
  assert.equal(on.client.view().resets.zai.list, undefined);   // zai 族无列表端点
  const fail = makeResetClient({ resetList: true, listOk: false });
  fail.clock.t = on.clock.t;
  fail.client.tick();
  await flush();
  assert.equal(fail.client.view().resets.bigmodel.status, "ok");   // 列表失败静默降级
  assert.equal(fail.client.view().resets.bigmodel.list, undefined);
  const off = makeResetClient({ resetList: false });
  off.clock.t = on.clock.t;
  off.client.tick();
  await flush();
  assert.equal(off.client.view().resets.bigmodel.list, undefined);
  assert.ok(!off.calls.some((c) => c.url === RESET_LIST_URL), "gate off: no list request");
});

test("reset client: headers (Bearer jwt + bare X-Bigmodel-Authorization + PERSONAL), sec/ms parse, 2min TTL", async () => {
  const { client, clock, calls } = makeResetClient({ resetList: true });
  client.tick();
  await flush();
  const resetCalls = calls.filter((c) => c.url === RESET_URL);
  assert.equal(resetCalls.length, 2);   // 两族同端点，凭据键区分
  const bm = resetCalls.find((c) => c.headers["X-Bigmodel-Authorization"] === "oauth.tok");
  const zai = resetCalls.find((c) => c.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok");
  assert.ok(bm && zai);
  assert.equal(bm.headers.authorization, "Bearer zcode.jwt.tok");
  assert.equal(bm.headers["X-Bigmodel-Authorization"], "oauth.tok");   // 裸 token，不套 Bearer
  assert.equal(bm.headers["Bigmodel-Target-Type"], "PERSONAL");
  const listCall = calls.find((c) => c.url === RESET_LIST_URL);
  assert.ok(listCall, "list endpoint fetched for bigmodel family");
  assert.equal(listCall.headers.authorization, "oauth.tok");   // 裸 OAuth，与 subscription 同款
  let v = client.view().resets.bigmodel;
  assert.equal(v.status, "ok");
  assert.equal(v.count, 2);
  assert.equal(v.expireAt, 1793176110000);
  assert.equal(v.stale, false);
  clock.t += Q.RESET_TTL_MS - 1;
  client.tick();
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 2);   // TTL 内不重查（两族各一次）
  clock.t += 2;
  client.tick();
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 4);   // 过期重查（两族再各一次）
});

test("reset client: 旧平铺键缺席回退新式登录态键（issue #391）——X-Bigmodel-Authorization 用回退 token", async () => {
  const creds = {
    "oauth:linked_bigmodel": encryptValue(JSON.stringify({ userId: "u1", customerId: "c1", accessToken: "linked.oauth.tok" })),
    "oauth:zai_cn:access_token": encryptValue("zai.cn.oauth.tok"),
    zcodejwttoken: encryptValue("zcode.jwt.tok"),
  };
  const { client, calls } = makeResetClient({ creds, resetList: true });
  client.tick();
  await flush();
  const resetCalls = calls.filter((c) => c.url === RESET_URL);
  assert.equal(resetCalls.length, 2);
  const bm = resetCalls.find((c) => c.headers["X-Bigmodel-Authorization"] === "linked.oauth.tok");
  const zai = resetCalls.find((c) => c.headers["X-Bigmodel-Authorization"] === "zai.cn.oauth.tok");
  assert.ok(bm && zai);
  assert.equal(bm.headers.authorization, "Bearer zcode.jwt.tok");   // 个人模式仍要 jwt 搭配
  assert.equal(bm.headers["Bigmodel-Target-Type"], "PERSONAL");
  const listCall = calls.find((c) => c.url === RESET_LIST_URL);
  assert.ok(listCall);
  assert.equal(listCall.headers.authorization, "linked.oauth.tok");   // 列表子链同样用回退 token（裸头）
});

test("reset list enrichment: list follows the status cadence (TTL round refetches both, poke round refetches status alone), force still fetches, failed attempt also counts", async () => {
  const on = makeResetClient({ resetList: true });
  on.clock.t = Date.parse("2026-10-28T12:00:00+08:00");
  on.client.tick();
  await flush();
  const listCalls = () => on.calls.filter((c) => c.url === RESET_LIST_URL).length;
  const statusCalls = () => on.calls.filter((c) => c.url === RESET_URL).length;
  assert.equal(statusCalls(), 2);   // 两族 status
  assert.equal(listCalls(), 1);
  on.clock.t += Q.RESET_POKE_GAP_MS;
  on.client.pokeReset();   // TTL 内的事件唤醒：列表上次尝试未满 TTL
  await flush();
  assert.equal(statusCalls(), 4);
  assert.equal(listCalls(), 1, "TTL 内 poke 轮不打列表");
  assert.equal(on.client.view().resets.bigmodel.list.fiveHour.length, 2);   // 保留上次成功列表
  on.clock.t += Q.RESET_TTL_MS;   // 恰等 status 下一次刷新时刻
  on.client.tick();
  await flush();
  assert.equal(statusCalls(), 6, "两族 status 照常重查");
  assert.equal(listCalls(), 2, "status 到期重查的同一轮重打列表（徽标张数与 tooltip 明细同轮落库）");
  on.client.refresh();   // force 绕过子 TTL
  await flush();
  assert.equal(listCalls(), 3, "force 强制打列表");
  const fail = makeResetClient({ resetList: true, listOk: false });
  fail.clock.t = on.clock.t;
  fail.client.tick();
  await flush();
  assert.equal(fail.calls.filter((c) => c.url === RESET_LIST_URL).length, 1);
  fail.clock.t += Q.RESET_POKE_GAP_MS;   // 失败尝试也计时：TTL 内 poke 轮不重试
  fail.client.pokeReset();
  await flush();
  assert.equal(fail.calls.filter((c) => c.url === RESET_URL).length, 4);
  assert.equal(fail.calls.filter((c) => c.url === RESET_LIST_URL).length, 1, "列表失败静默降级且按尝试计时");
  fail.clock.t += Q.RESET_TTL_MS;
  fail.client.tick();
  await flush();
  assert.equal(fail.calls.filter((c) => c.url === RESET_LIST_URL).length, 2, "下一个 status 轮再试");
  assert.equal(Q.RESET_LIST_TTL_MS, Q.RESET_TTL_MS, "列表与 status 同节奏");
});

test("reset client: pokeReset soft-refreshes after 30s gap only; gate off no-ops", async () => {
  const { client, clock, calls } = makeResetClient();
  client.tick();
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 2);
  assert.equal(client.pokeReset(), 0);   // 防抖窗口内不重查
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 2);
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client.pokeReset(), 2);   // 超过防抖：两族都唤醒（TTL 未到也拉新）
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 4);
  const off = makeResetClient({ reset: false });
  assert.equal(off.client.pokeReset(), 0);   // 门控关闭=0，不发请求
  assert.equal(off.calls.length, 0);
});

test("reset client: pokeReset skips auth-frozen family and in-flight fetch", async () => {
  const credsRef = { value: RESET_CREDS() };
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => credsRef.value,
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      const d = deferred();
      calls.push({ url, headers: init.headers, d });
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        const isZai = init.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok";
        d.resolve(fakeRes(isZai ? 401 : 200, isZai ? "{}" : RESET_BODY));
      }
      return d.promise;
    },
  });
  client.tick();
  await flush();
  assert.equal(client.view().resets.zai.status, "auth_failed");
  clock.t += Q.RESET_POKE_GAP_MS + 1;
  const zaiCalls = () => calls.filter((c) => c.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok").length;
  assert.equal(client.pokeReset(), 1);   // 只唤醒 bigmodel
  await flush();
  assert.equal(zaiCalls(), 1, "auth 冻结族 poke 不发请求");
  const hang = { ds: [] };
  const creds2 = RESET_CREDS();   // 固定密文：每次调用重新加密会漂移凭据指纹，结算即被重置
  const client2 = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => creds2,
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      const d = deferred(); hang.ds.push(d); return d.promise;   // 挂起：两族各自保持在途
    },
  });
  client2.tick();
  assert.equal(client2.pokeReset(), 0, "在途不重入");
  hang.ds.forEach((d) => d.resolve(fakeRes(200, RESET_BODY)));
  await flush();
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client2.pokeReset(), 2, "结算后可正常唤醒");
  await flush();
});

test("reset client: pokeReset never wakes failing families (backoff and retry-after stay authoritative)", async () => {
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => RESET_CREDS(),
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      const d = deferred();
      calls.push({ url, headers: init.headers, d });
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        const isZai = init.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok";
        d.resolve(fakeRes(isZai ? 429 : 503, isZai ? "{}" : "down"));
      }
      return d.promise;
    },
  });
  client.tick();
  await flush();
  assert.notEqual(client.view().resets.bigmodel.status, "ok");
  assert.notEqual(client.view().resets.zai.status, "ok");
  const before = calls.length;
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client.pokeReset(), 0, "失败族不唤醒：退避阶梯与 retry-after 权威，事件不越过");
  await flush();
  assert.equal(calls.length, before, "失败态 poke 零网络请求");
});

test("reset client: pokeReset counts only families with usable credentials", async () => {
  const { client, clock, calls } = makeResetClient({
    creds: { "oauth:bigmodel:access_token": encryptValue("oauth.tok"), zcodejwttoken: encryptValue("zcode.jwt.tok") },
  });
  client.tick();
  await flush();
  assert.equal(client.view().resets.bigmodel.status, "ok");
  assert.equal(client.view().resets.zai.status, "not_configured");
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client.pokeReset(), 1, "只唤醒有凭据的 ok 族（!fingerprint 守卫可观察）");
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 2, "首查 1 次 + poke 拉新 1 次；无凭据的 zai 族零请求");
});

/* ---------- v616 pokeHover：悬停 tooltip 查看即拉新（60s 事件节流，源+族同唤醒） ---------- */
test("hover poke: wakes ok sources immediately; 60s event throttle independent of data age", async () => {
  assert.equal(Q.HOVER_POKE_GAP_MS, 60000, "1 分钟事件防抖常量");
  const { client, clock, calls } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(client.pokeHover(), 1, "ok 态源被唤醒");
  await flush();
  assert.equal(calls.length, 2, "hover poke 立即重查（不等泵 tick）");
  calls[1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.pokeHover(), 0, "60s 事件窗内防抖（与数据龄无关）");
  clock.t += 1;
  await flush();
  assert.equal(calls.length, 2, "防抖窗内零网络请求");
  clock.t += Q.HOVER_POKE_GAP_MS;
  assert.equal(client.pokeHover(), 1, "窗口过后再放行一次（即便数据仍「新鲜」）");
  await flush();
  assert.equal(calls.length, 3);
  calls[2].d.resolve(fakeRes(200, OK_BODY));
  await flush();
});

test("hover poke: never wakes failing or in-flight sources; gates off no-op without consuming window", async () => {
  const { client, clock, calls } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  calls[0].d.resolve(fakeRes(503, "down"));   // network_error → 退避
  await flush();
  assert.equal(client.view().status, "network_error");
  assert.equal(client.pokeHover(), 0, "失败态不被唤醒：退避权威，事件不越过");
  await flush();
  assert.equal(calls.length, 1, "退避中的源 hover poke 零请求");
  clock.t += Q.HOVER_POKE_GAP_MS;   // 空转 poke 也消耗事件窗（节流先行）；窗口过后源仍在退避，依旧不唤醒
  assert.equal(client.pokeHover(), 0);
  await flush();
  assert.equal(calls.length, 1);
  const hang = makeClient({ creds: CRED_FILE("jwt.test.token") });
  hang.client.noteProvider("account:bigmodel-individual-coding-plan");
  hang.client.tick();   // 在途挂起
  assert.equal(hang.client.pokeHover(), 0, "在途不重入");
  const off = makeResetClient({ quota: false, reset: false });
  assert.equal(off.client.pokeHover(), 0, "两门全关：直接 0（不发请求、不耗节流窗）");
  await flush();
  assert.equal(off.calls.length, 0, "门关零请求");
});

test("hover poke: stamp order — gate-open empty poke consumes the window; exact GAP boundary passes", async () => {
  const { client, clock, calls } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  const t0 = clock.t;
  // TTL 到期的第二轮拉新失败 → 源退避（无可唤醒源）；此时 hover 空转（poked=0）也盖章
  clock.t = t0 + Q.TTL_MS + 1;
  client.tick();
  calls[1].d.resolve(fakeRes(503, "down"));
  await flush();
  assert.equal(client.view().status, "network_error");
  const t1 = clock.t;
  assert.equal(client.pokeHover(), 0, "空转 poke：无唤醒（返回 0）");
  assert.equal(client.pokeHover(), 0, "盖章后立重入同样 0（节流先行证据）");
  await flush();
  // 不推节流窗，仅让退避到期并恢复 ok：若「仅唤醒才盖章」这里会被放行唤醒（变异 M1' 在此转红）
  clock.t = t1 + 30 * 1000;   // network_error 首档退避 30s 到期
  client.tick();
  calls[2].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.view().status, "ok");
  const before = calls.length;
  assert.equal(client.pokeHover(), 0, "窗口被空转 poke 消耗：源已可唤醒也不放行（盖章次序锁）");
  await flush();
  assert.equal(calls.length, before, "不放行即零请求");
  clock.t = t1 + Q.HOVER_POKE_GAP_MS;   // 恰等 GAP：`<` 与 `<=` 的分界（变异 M2 在此转红）
  assert.equal(client.pokeHover(), 1, "恰等 HOVER_POKE_GAP_MS 放行");
  await flush();
  assert.equal(calls.length, before + 1, "恰等边界放行并立即拉新");
  calls[calls.length - 1].d.resolve(fakeRes(200, OK_BODY));
  await flush();
});

test("hover poke: in-flight refetch from an earlier hover is not reentered after the window passes", async () => {
  const { client, clock, calls } = makeClient({ creds: CRED_FILE("jwt.test.token") });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  calls[0].d.resolve(fakeRes(200, OK_BODY));
  await flush();
  assert.equal(client.pokeHover(), 1, "唤醒并立即拉新（fetch 挂起保持 inFlight）");
  await flush();
  assert.equal(calls.length, 2);
  clock.t += Q.HOVER_POKE_GAP_MS;   // 节流窗已过：唯一拦住重入的是 inFlight 守卫（变异 M5 在此转红）
  assert.equal(client.pokeHover(), 0, "在途拉新不重入");
  await flush();
  assert.equal(calls.length, 2, "在途期零新请求");
  calls[1].d.resolve(fakeRes(200, OK_BODY));   // 收尾结算，不留挂起
  await flush();
});

test("hover poke: wakes reset families without the 30s data-age gate (event throttle is the only guard)", async () => {
  const { client, clock, calls } = makeResetClient({ quota: false });
  client.tick();
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 2);
  assert.equal(client.pokeReset(), 0, "对照：数据龄 30s 门内 pokeReset 不唤醒");
  assert.equal(client.pokeHover(), 2, "pokeHover 无数据龄门：两族 ok 即唤醒");
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 4, "立即重查");
  clock.t += 1;
  assert.equal(client.pokeHover(), 0, "60s 事件窗内防抖");
  clock.t += Q.HOVER_POKE_GAP_MS;
  assert.equal(client.pokeHover(), 2, "窗口过后再放行");
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_URL).length, 6);
});

test("reset list enrichment: HTTP-level failure also counts as attempt (no retry on a poke round, retry on the next status round)", async () => {
  const on = makeResetClient({ resetList: true, listOk: "http503" });
  on.clock.t = Date.parse("2026-10-28T12:00:00+08:00");
  on.client.tick();
  await flush();
  const listCalls = () => on.calls.filter((c) => c.url === RESET_LIST_URL).length;
  assert.equal(listCalls(), 1);
  assert.equal(on.client.view().resets.bigmodel.status, "ok");   // 列表失败不拖累 status 主链
  on.clock.t += Q.RESET_POKE_GAP_MS;
  on.client.pokeReset();
  await flush();
  assert.equal(on.calls.filter((c) => c.url === RESET_URL).length, 4, "poke 轮两族 status 照常重查");
  assert.equal(listCalls(), 1,
    "HTTP 层失败同样按尝试计时，TTL 内不重试");
  on.clock.t += Q.RESET_TTL_MS;   // 下一次 status 刷新
  on.client.tick();
  await flush();
  assert.equal(listCalls(), 2, "下一个 status 轮恢复重试");
});

test("reset list enrichment: at the exact RESET_TTL_MS boundary status and list refetch in the same round", async () => {
  const on = makeResetClient({ resetList: true });
  on.clock.t = Date.parse("2026-10-28T12:00:00+08:00");
  on.client.tick();
  await flush();
  const t0 = on.clock.t;
  on.clock.t = t0 + Q.RESET_TTL_MS;   // 恰等 status 到期边界：t === nextAt
  on.client.tick();
  await flush();
  assert.equal(on.calls.filter((c) => c.url === RESET_URL).length, 4, "恰等边界 status 重查");
  assert.equal(on.calls.filter((c) => c.url === RESET_LIST_URL).length, 2, "同一轮列表重打（>= 语义）");
});

test("reset list enrichment: the next refresh and the list stamp share the visible fetchedAt when the clock advances between calls", async () => {
  /* 回归形态=结算段分两次取时钟：listFetchedAt 比 nextAt 的基准晚，tick 恰等于 nextAt 的那一轮
   * t - listFetchedAt < TTL，列表隔一轮才重打；可见 fetchedAt 与下一次刷新的基准也差 1ms。 */
  const clock = { t: T0 };
  const rc = RESET_CREDS();
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t++,   // 每次取值递增 1ms
    credsPath: "/virtual/credentials.json", readFile: () => rc,
    quotaEnabled: () => false, resetEnabled: () => true, resetList: true,
    fetchImpl: (url) => {
      const d = deferred();
      calls.push(url);
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) d.resolve(fakeRes(200, RESET_BODY));
      else if (url.indexOf(RESET_LIST_URL) >= 0) d.resolve(fakeRes(200, RESET_LIST_BODY));
      return d.promise;
    },
  });
  const listCalls = () => calls.filter((u) => u === RESET_LIST_URL).length;
  client.tick();
  await flush();
  assert.equal(listCalls(), 1);
  const due = client.view().resets.bigmodel.fetchedAt + Q.RESET_TTL_MS;   // 可见更新时刻 + TTL = 下一次刷新时刻
  clock.t = due;
  client.tick();
  await flush();
  assert.ok(client.view().resets.bigmodel.fetchedAt > due, "恰等 nextAt 即重查 status");
  assert.equal(listCalls(), 2, "status 到期的同一轮列表到期重打，不隔轮");
});

test("reset list enrichment: a newly issued card reaches status and list in the same TTL round, so badge count matches tooltip rows", async () => {
  /* 2026-11-25 实报：徽标 3、tooltip 未到期 2 行——新发的卡只在 status 里，列表还停在上一轮 */
  const clock = { t: Date.parse("2026-11-25T18:00:50+08:00") };
  const base = clock.t;
  const far = base + 26 * 86400000, soon = base + 2 * 3600000;
  const server = { issued: false };
  const rc = RESET_CREDS();
  const statusBody = () => JSON.stringify({ code: 0, data: {
    available_five_hour_resets: [far, far].concat(server.issued ? [soon] : []).map((ms) => ({ expire_at: ms / 1000 })),
    available_week_resets: [] } });
  const listBody = () => JSON.stringify({ code: 200, success: true, data: {
    lastFiveHourResetTime: null, lastWeekResetTime: null, weekResets: [],
    fiveHourResets: [
      { grantType: "DIRECT", expireTime: "2026-11-24 20:04:20", available: false },   // 近 7 天过期：进列表、不计未到期
      { grantType: "GLOBAL", expireTime: "2026-12-22 23:59:59", available: true },
      { grantType: "GLOBAL", expireTime: "2026-12-22 23:59:59", available: true },
    ].concat(server.issued ? [{ grantType: "DIRECT", expireTime: "2026-11-25 20:00:54", available: true }] : []) } });
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => rc,
    quotaEnabled: () => false, resetEnabled: () => true, resetList: true,
    fetchImpl: (url) => {
      const d = deferred();
      if (url.indexOf(RESET_URL) >= 0) d.resolve(fakeRes(200, statusBody()));
      else if (url.indexOf(RESET_LIST_URL) >= 0) d.resolve(fakeRes(200, listBody()));
      return d.promise;
    },
  });
  const live = (cards) => cards.filter((c) => c.expireAt > clock.t);
  const badgeVsRows = () => {
    const e = client.view().resets.bigmodel;   // 渲染端：徽标张数读 fiveHour/week，tooltip 行读 list
    return { badge: live(e.fiveHour.concat(e.week)).length, rows: live(e.list.fiveHour.concat(e.list.week)).length };
  };
  client.tick();
  await flush();
  assert.deepEqual(badgeVsRows(), { badge: 2, rows: 2 });
  server.issued = true;   // 两个接口都多了一张 20:00:54 到期的直发卡
  clock.t = base + Q.RESET_POKE_GAP_MS;
  client.pokeReset();
  await flush();
  assert.deepEqual(badgeVsRows(), { badge: 3, rows: 2 },
    "TTL 内 poke 只刷 status：徽标先于明细（已知残余）");
  clock.t += Q.RESET_TTL_MS;   // 下一次 status 刷新：列表若还按更长的独立周期，这一轮就对不上
  client.tick();
  await flush();
  assert.deepEqual(badgeVsRows(), { badge: 3, rows: 3 }, "status 到期轮同轮重打列表，两边对齐");
});

test("reset client: pokeReset skips an in-flight refresh of an ok family", async () => {
  const clock = { t: T0 };
  const calls = [];
  const rc = RESET_CREDS();   // 固定密文，防指纹漂移在结算回调里重置状态
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => rc,
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        const d = deferred();
        calls.push({ url, d });
        if (calls.length >= 2) return d.promise;   // 第二轮挂起：TTL 到期泵已发、仍在途
        d.resolve(fakeRes(200, RESET_BODY));
        return d.promise;
      }
      return new Promise(() => {});
    },
  });
  client.tick();
  await flush();
  assert.equal(client.view().resets.bigmodel.status, "ok");
  clock.t += Q.RESET_TTL_MS + 1;
  client.tick();                       // TTL 到期拉新：在途挂起，status 仍 ok
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client.pokeReset(), 0, "ok 族在途时 poke 不置账不重入");
  calls.forEach((c) => c.d.resolve(fakeRes(200, RESET_BODY)));
  await flush();
  clock.t += Q.RESET_POKE_GAP_MS;
  assert.equal(client.pokeReset(), 2, "结算后恢复可唤醒");
  await flush();
});

test("reset list enrichment: transport failure after a good round keeps the last list (no gap)", async () => {
  const clock = { t: Date.parse("2026-10-28T12:00:00+08:00") };
  const calls = [];
  const rc = RESET_CREDS();   // 固定密文，防指纹漂移在结算回调里重置状态
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => rc,
    quotaEnabled: () => false, resetEnabled: () => true, resetList: true,
    fetchImpl: (url, init) => {
      const d = deferred();
      calls.push({ url, d });
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        d.resolve(fakeRes(200, RESET_BODY));
      } else if (url.indexOf(RESET_LIST_URL) >= 0) {
        d.resolve(calls.filter((c) => c.url === RESET_LIST_URL).length >= 2
          ? fakeRes(503, "gone") : fakeRes(200, RESET_LIST_BODY));
      }
      return d.promise;
    },
  });
  client.tick();
  await flush();
  assert.ok(client.view().resets.bigmodel.list, "首轮 list 成功落库");
  const t0 = clock.t;
  clock.t = t0 + Q.RESET_TTL_MS;   // 恰等 status 到期，这轮 list 传输失败
  client.tick();
  await flush();
  assert.equal(calls.filter((c) => c.url === RESET_LIST_URL).length, 2);
  assert.ok(client.view().resets.bigmodel.list, "503 轮沿用上一轮 list，tooltip 不开天窗");
});

test("reset client: missing zcodejwttoken fails closed without any request", async () => {
  const { client, calls } = makeResetClient({ creds: { "oauth:bigmodel:access_token": encryptValue("oauth.tok") } });
  client.tick();
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(client.view().resets.bigmodel.status, "not_configured");
});

test("reset client: disabled gate exposes no resets field and never fetches; zai family queried too", async () => {
  const off = makeResetClient({ reset: false });
  off.client.tick();
  await flush();
  assert.equal(off.calls.length, 0);
  assert.equal(off.client.view().resets, undefined);
  const on = makeResetClient();
  on.client.tick();
  await flush();
  const urls = on.calls.map((c) => c.url).sort();
  assert.deepEqual(urls, [RESET_ZAI_URL, RESET_URL]);   // 两族并行（字典序）
  assert.equal(on.client.view().resets.zai.status, "ok");
});

test("reset client: quota off + reset on queries reset only; 401 freezes to fingerprint change", async () => {
  const credsRef = { value: RESET_CREDS() };
  const clock = { t: T0 };
  const calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => credsRef.value,
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      const d = deferred();
      calls.push({ url, headers: init.headers, d });
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        const isZai = init.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok";   // 两族同端点，按凭据键区分
        d.resolve(fakeRes(isZai ? 401 : 200, isZai ? "{}" : RESET_BODY));
      }
      return d.promise;
    },
  });
  client.noteProvider("account:bigmodel-individual-coding-plan");
  client.tick();
  await flush();
  assert.equal(calls.length, 2);   // 两族 reset 照查
  assert.ok(calls.every((c) => c.url.indexOf("/api/v1/coding-plan/reset/status") >= 0), "quota off: only reset endpoints queried, no monitor");
  assert.equal(client.view().sources.bigmodel.status, "idle");   // 额度条目未被查询（无数据）
  assert.equal(client.view().sources.bigmodel.windows, undefined);
  assert.equal(client.view().resets.bigmodel.count, 2);
  clock.t += Q.RESET_TTL_MS + 1;
  client.tick();   // zai 401 → 冻结
  await flush();
  assert.equal(client.view().resets.zai.status, "auth_failed");
  clock.t += 60 * 60 * 1000;
  client.tick();
  await flush();
  const zaiCalls = () => calls.filter((c) => c.headers["X-Bigmodel-Authorization"] === "zai.oauth.tok").length;
  assert.equal(zaiCalls(), 1);   // 冻结不再请求
  credsRef.value = RESET_CREDS("zcode.jwt.renewed");
  client.credentialsChanged();
  client.tick();
  await flush();
  assert.ok(zaiCalls() > 1, "credential refresh unfreezes reset chain");
});

test("reset client: credential revocation and replacement invalidate cached and in-flight data", async () => {
  const credsRef = { value: RESET_CREDS() }, calls = [];
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => T0,
    credsPath: "/virtual/credentials.json", readFile: () => credsRef.value,
    quotaEnabled: () => false, resetEnabled: () => true,
    fetchImpl: (url, init) => {
      assert.equal(url, RESET_URL);
      assert.ok(!init.method || init.method === "GET");
      const d = deferred(); calls.push({ d, init }); return d.promise;
    },
  });
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 2);
  credsRef.value = {};
  client.credentialsChanged();
  assert.equal(client.view().resets.bigmodel.count, undefined);
  calls[1].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.zai.count, undefined);
  credsRef.value = RESET_CREDS("new.jwt");
  client.tick();
  const old = calls[2];
  credsRef.value = RESET_CREDS("other.jwt");
  client.credentialsChanged();
  client.tick();
  old.d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, undefined);
  calls[4].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 0);
  client.dispose();
  calls[5].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.zai.count, undefined);
});

test("reset client: failure keeps last success value and flags stale", async () => {
  const clock = { t: T0 };
  let fail = false;
  const calls = [], creds = RESET_CREDS();
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t,
    credsPath: "/virtual/credentials.json", readFile: () => creds,
    resetEnabled: () => true,
    fetchImpl: (url) => {
      const d = deferred();
      calls.push({ url, d });
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) d.resolve(fakeRes(fail ? 503 : 200, fail ? "boom" : RESET_BODY));
      return d.promise;
    },
  });
  client.tick();
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 2);
  fail = true;
  clock.t += Q.RESET_TTL_MS + 1;
  client.tick();
  await flush();
  const v = client.view().resets.bigmodel;
  assert.equal(v.count, 2);        // 最近成功值保留
  assert.equal(v.stale, true);     // 超 TTL 未刷新成功
  assert.equal(v.status, "network_error");
});

/* 所有输入与请求均为虚拟夹具；fetch 故意忽略 abort，验证迟到结果不能写入。 */
function controlledResetClient(onUpdate) {
  const gate = { enabled: true }, creds = { value: RESET_CREDS() }, clock = { t: T0 };
  const calls = [], updates = [];
  let client;
  client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => clock.t, defaultHome: "/virtual",
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    customCfgPath: "/virtual/provider_config.json", builtinCfgPath: "/virtual/builtin.json",
    readFile: (p) => {
      // resolveQuotaPaths 会把 credsPath 过 path.resolve：POSIX 上 /virtual/… 原样，win32 上
      // 成了 <cwd 盘>:\virtual\…——比较前同样归一化，否则夹具抛错、凭据读成 null，
      // 这批重置卡用例在 Windows 上恒红（secretsPath 不经归一化，保持字面量）。
      if (p === path.resolve("/virtual/credentials.json")) return creds.value;
      if (p === "/virtual/quota-secrets.json") return { sources: {} };
      throw new Error("unexpected virtual path: " + p);
    },
    quotaEnabled: () => false, resetEnabled: () => gate.enabled,
    onUpdate: () => {
      updates.push(client.view().resets);
      if (onUpdate) onUpdate({ client, gate, creds, calls, updates });
    },
    fetchImpl: (url, init) => {
      assert.equal(url, RESET_URL);
      assert.equal(init.method, "GET");
      const d = deferred();
      calls.push({ d, init });
      return d.promise;
    },
  });
  return { client, gate, creds, clock, calls, updates };
}

test("reset client: subscribers observe busy false after success and failure", async (t) => {
  const { client, calls, updates } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  assert.equal(client.view().resets.bigmodel.busy, true);
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(updates.at(-1).bigmodel.status, "ok");
  assert.equal(updates.at(-1).bigmodel.count, 2);
  assert.equal(updates.at(-1).bigmodel.busy, false);
  assert.equal(updates.filter((v) => v.bigmodel && v.bigmodel.status === "ok").length, 1);
  calls[1].d.resolve(fakeRes(503, "failed"));
  await flush();
  assert.equal(updates.at(-1).zai.status, "network_error");
  assert.equal(updates.at(-1).zai.busy, false);
});

test("quota client: plan/balance TTL values are pinned (2026-12-05 user spec, 5 minutes)", () => {
  /* 数值钉死：符号化断言（clock.t += Q.TTL_MS）会随常量漂移，回退旧节奏（10/15 分钟）不可检（变异 M14 实证全绿）。 */
  assert.equal(Q.TTL_MS, 5 * 60 * 1000, "套餐窗稳态 5 分钟");
  assert.equal(Q.TTL_BALANCE_MS, 5 * 60 * 1000, "余额源与套餐窗同节奏");
});

test("reset client: TTL is exactly two minutes, including boundary and busy refresh", async (t) => {
  const { client, clock, calls } = controlledResetClient();
  t.after(() => client.dispose());
  assert.equal(Q.RESET_TTL_MS, 120000);
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  calls[1].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  clock.t += 119999;
  client.tick();
  assert.equal(calls.length, 2);
  clock.t += 1;
  client.tick();
  assert.equal(calls.length, 4);
  assert.equal(client.view().resets.bigmodel.busy, true);
  assert.equal(client.view().resets.bigmodel.stale, false);
  clock.t += 1;
  assert.equal(client.view().resets.bigmodel.stale, true);
});

test("reset client: closing gate aborts requests and re-enable cannot expose another account's cache", async (t) => {
  const { client, gate, creds, calls, updates } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 2);
  assert.equal(client.view().resets.zai.busy, true);
  gate.enabled = false;
  client.sourcesConfig();   // 宿主关闭开关后会先广播设置状态
  assert.equal(calls[1].init.signal.aborted, true);
  assert.equal(client.view().resets, undefined);
  creds.value = RESET_CREDS("another.account.jwt");
  gate.enabled = true;
  assert.equal(client.view().resets.bigmodel?.count, undefined);   // 首次读取早于 tick
  client.tick();
  assert.equal(calls.length, 4);
  assert.equal(client.view().resets.zai.busy, true);
  const count = updates.length;
  calls[1].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(updates.length, count, "废弃请求不得推送或清除新请求 busy");
  assert.equal(client.view().resets.zai.busy, true);
  assert.equal(client.view().resets.zai.count, undefined);
  calls[3].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  assert.equal(client.view().resets.zai.count, 0);
  assert.equal(updates.at(-1).zai.busy, false);
});

test("reset client: a request settled after an unobserved gate closure is discarded", async (t) => {
  const { client, gate, creds, calls, updates } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  gate.enabled = false;   // 没有 tick/view 的关闭：结算回调自身也必须检查门控
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(calls[0].init.signal.aborted, true);
  assert.equal(calls[1].init.signal.aborted, true);
  const n = updates.length;
  calls[1].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(updates.length, n);
  creds.value = RESET_CREDS("another.account.jwt");
  gate.enabled = true;
  assert.equal(client.view().resets.bigmodel?.count, undefined);
  client.tick();
  assert.equal(calls.length, 4);
});

test("reset client: completed callback changing credentials cannot clear replacement busy", async (t) => {
  const { client, creds, calls, updates } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(updates.at(-1).bigmodel.busy, false);
  creds.value = RESET_CREDS("new.account.jwt");
  client.credentialsChanged();
  assert.equal(calls[1].init.signal.aborted, true);
  assert.equal(client.view().resets.bigmodel.count, undefined);
  client.tick();
  assert.equal(calls.length, 4);
  assert.equal(client.view().resets.bigmodel.busy, true);
  calls[1].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.busy, true);
  assert.equal(client.view().resets.zai.busy, true);
  assert.equal(client.view().resets.zai.count, undefined);
  creds.value = {};
  client.credentialsChanged();
  assert.equal(calls[2].init.signal.aborted, true);
  assert.equal(calls[3].init.signal.aborted, true);
  calls[2].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.status, "not_configured");
  assert.equal(client.view().resets.bigmodel.count, undefined);
});

test("reset client: credentials changed in the initial subscriber callback are never sent stale", async (t) => {
  let changed = false;
  const fixture = controlledResetClient(({ client, creds, updates }) => {
    const bigmodel = updates.at(-1)?.bigmodel;
    if (changed || !bigmodel || bigmodel.status !== "idle") return;
    changed = true;
    creds.value = RESET_CREDS("replacement.jwt");
    client.credentialsChanged();
  });
  const { client, calls } = fixture;
  t.after(() => client.dispose());
  client.tick();
  assert.equal(changed, true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.init.headers.authorization === "Bearer replacement.jwt"));
  calls[0].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 0);
});

test("reset client: synchronous settlement callback starts a replacement without old cleanup clearing it", async (t) => {
  let replaced = false;
  const fixture = controlledResetClient(({ client, creds, updates }) => {
    const bigmodel = updates.at(-1)?.bigmodel;
    if (replaced || !bigmodel || bigmodel.status !== "ok" || bigmodel.busy) return;
    replaced = true;
    creds.value = RESET_CREDS("replacement.jwt");
    client.credentialsChanged();
    client.tick();
  });
  const { client, calls, updates } = fixture;
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(replaced, true);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].init.signal.aborted, true);
  assert.equal(client.view().resets.bigmodel.busy, true);
  assert.equal(client.view().resets.bigmodel.count, undefined);
  const beforeLateResponse = updates.length;
  calls[1].d.resolve(fakeRes(503, "failed"));
  await flush();
  assert.equal(updates.length, beforeLateResponse);
  assert.equal(client.view().resets.zai.busy, true);
  calls[2].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 0);
  assert.equal(updates.at(-1).bigmodel.busy, false);
});

test("reset client: late cleanup cannot clear a new request started by the completed callback", async (t) => {
  let restarted = false;
  const fixture = controlledResetClient(({ client, updates }) => {
    const bigmodel = updates.at(-1)?.bigmodel;
    if (restarted || !bigmodel || bigmodel.status !== "ok" || bigmodel.busy) return;
    restarted = true;
    client.tick(true);
  });
  const { client, calls } = fixture;
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(restarted, true);
  assert.equal(calls.length, 3);
  assert.equal(client.view().resets.bigmodel.busy, true);
  calls[2].d.resolve(fakeRes(200, RESET_EMPTY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 0);
  assert.equal(client.view().resets.bigmodel.busy, false);
});

test("reset client: view and completion revalidate changed credentials without watcher notification", async (t) => {
  const { client, creds, calls } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.count, 2);
  creds.value = RESET_CREDS("replacement.jwt");
  const view = client.view();
  assert.equal(view.resets.bigmodel.count, undefined);
  assert.equal(view.resets.zai.busy, false);
  assert.equal(calls[1].init.signal.aborted, true);
  client.tick();
  creds.value = {};
  calls[2].d.resolve(fakeRes(200, RESET_BODY));
  await flush();
  assert.equal(client.view().resets.bigmodel.status, "not_configured");
  assert.equal(client.view().resets.bigmodel.count, undefined);
});

test("reset client: unchanged missing or invalid credentials do not emit repeated updates", (t) => {
  const { client, creds, calls, updates } = controlledResetClient();
  t.after(() => client.dispose());
  creds.value = {};
  client.tick();
  const first = updates.length;
  assert.equal(first, 2, "两族初次变为未配置各通知一次");
  assert.equal(updates.at(-1).bigmodel.status, "not_configured");
  assert.equal(updates.at(-1).zai.status, "not_configured");
  client.tick();
  client.tick();
  assert.equal(updates.length, first);
  assert.equal(calls.length, 0);
  assert.equal(client.view().resets.bigmodel.status, "not_configured");
  creds.value = { "oauth:bigmodel:access_token": "enc:v1:bad", zcodejwttoken: "enc:v1:bad" };
  client.tick();
  assert.ok(updates.length > first, "解密状态变化需要通知");
  const second = updates.length;
  assert.equal(client.view().resets.bigmodel.error, "credential decrypt failed");
  client.tick();
  assert.equal(updates.length, second);
  creds.value = {};
  client.tick();
  assert.equal(client.view().resets.bigmodel.error, "");
  assert.ok(updates.length > second, "错误消失需要通知");
});

test("reset client: business errors and invalid card timestamps never become a successful empty result", async (t) => {
  const { client, calls, clock } = controlledResetClient();
  t.after(() => client.dispose());
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: 3301, data: {
    available_five_hour_resets: [], available_week_resets: [],
  } })));
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ code: 0, data: {
    available_five_hour_resets: [{ expire_at: "bad" }], available_week_resets: [],
  } })));
  await flush();
  assert.equal(client.view().resets.bigmodel.status, "network_error");
  assert.equal(client.view().resets.bigmodel.count, undefined);
  assert.equal(client.view().resets.zai.status, "parse_error");
  assert.equal(client.view().resets.zai.count, undefined);
  clock.t += 30 * 1000;
  client.tick();
  assert.equal(calls.length, 3, "业务错误走短退避；格式错误暂不重查");
});

test("reset client: Bearer-prefixed JWT is sent once and expiry is checked", async (t) => {
  const { client, creds, clock, calls } = controlledResetClient();
  t.after(() => client.dispose());
  const expired = "header." + Buffer.from(JSON.stringify({ exp: Math.floor(clock.t / 1000) + 60 })).toString("base64url") + ".sig";
  creds.value = RESET_CREDS("Bearer " + expired);
  client.tick();
  assert.equal(calls.length, 0, "带 Bearer 的临期 JWT 也不得发出请求");
  creds.value = RESET_CREDS("bearer actual.jwt.value");
  client.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.authorization, "bearer actual.jwt.value");
  assert.equal(calls[0].init.headers["X-Bigmodel-Authorization"], "oauth.tok");
});

/* ---------- 千问 Token Plan（issue #399，unverified：端点/字段转写自 magpie 与官方 CLI） ---------- */
const QN_BASE = "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1";
const QN_CODE_REPLY = JSON.stringify({ Data: { Token: "devtok1", ExpiresIn: 300,
  VerificationUrl: "https://account.qianwenai.com/sso/OIDCAuth?app_type=qianwenai_cli&auth_token=devtok1", Interval: 0.001 }, Success: true });
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) {
  const end = Date.now() + (ms || 2000);
  while (Date.now() < end) { if (fn()) return; await waitMs(10); }
  assert.ok(fn(), "waitFor timeout");
}
function qnClient({ cfgEntries, secrets, fetchImpl, saveSecrets, clock, env } = {}) {
  return Q.createQuotaClient({
    env: Object.assign({}, ENV, env || {}),
    now: () => (clock ? clock.t : T0),
    credsPath: "/virtual/credentials.json",
    secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) throw new Error("ENOENT");
      if (p.endsWith("quota-secrets.json")) return secrets || { sources: {} };
      return customCfgFile(cfgEntries || []);
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: fetchImpl || (() => Promise.reject(new Error("no fetch"))),
    saveSecrets: saveSecrets === undefined ? (() => { }) : saveSecrets,
  });
}

test("qianwen: token-plan host and sk-sp- key on qianwenaiapi.com are claimed; bailian/qwencloud/payg stay custom", () => {
  const claimed = adapterClient({ cfgEntries: [["qwen-token-plan-team-cn", QN_BASE, "sk-sp-x"]] });
  claimed.client.noteProvider("qwen-token-plan-team-cn");
  claimed.client.tick();
  assert.ok(!claimed.calls.length, "认领后无登录态不联网");
  assert.equal(claimed.client.view().sources["qianwen:qwen-token-plan-team-cn"].status, "not_configured",
    "无凭据归本源报未配置（引导 ⚙ 登录），不落 custom 报 unsupported");
  const byKey = adapterClient({ cfgEntries: [["p2", "https://maas.qianwenaiapi.com/v1", "sk-sp-y"]] });
  byKey.client.noteProvider("p2");
  byKey.client.tick();
  assert.ok(byKey.client.view().sources["qianwen:p2"], "同族域 + sk-sp- 前缀仍认领");
  for (const [id, base, key] of [
    ["b1", "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "sk-sp-b"],
    ["b2", "https://token-plan.maas.qwencloudapi.com/v1", "sk-sp-c"],
    ["b3", "https://maas.qianwenaiapi.com/compatible-mode/v1", "sk-payg"],
  ]) {
    const c = adapterClient({ cfgEntries: [[id, base, key]] });
    c.client.noteProvider(id);
    c.client.tick();
    assert.ok(c.calls.length >= 1 && c.calls[0].url.indexOf(base) === 0,
      id + " 不认领，仍落 custom relay 探测");
  }
});

test("qianwen: mint + cs-data gateway yield weekly/monthly windows; console token cached by access fingerprint", async () => {
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-1", account: "a@example.com" } } },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  assert.equal(calls.length, 1, "先换控制台令牌");
  assert.equal(calls[0].url, "https://cli.qianwenai.com/data/v2/api.json");
  assert.equal(calls[0].init.headers.authorization, "Bearer acc-1");
  assert.equal(calls[0].init.headers["user-agent"], "qianwen-cli/1.11.0");
  assert.equal(JSON.parse(calls[0].init.body).action, "GenerateCLIAccessToken");
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-1" } })));
  await flush();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.indexOf("https://cs-data.qianwenai.com/cli/api.json?action=BroadScopeAspnGateway&product=sfm_bailian&api=") === 0);
  assert.ok(decodeURIComponent(calls[1].url).indexOf("zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage") > 0);
  assert.equal(calls[1].init.headers.authorization, "Bearer cli-1");
  const form = new URLSearchParams(calls[1].init.body);
  assert.equal(form.get("region"), "cn-beijing");
  assert.equal(JSON.parse(form.get("params")).Data.cornerstoneParam.consoleSite, "QIANWENAI");
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { success: true,
    DataV2: { ret: ["SUCCESS::调用成功"], data: { code: "SUCCESS", success: true,
      data: { per1MonthPercentage: 0.25, per1MonthResetTime: 1780000000000, per1WeekPercentage: 0.4, per1WeekResetTime: 1779000000000 } } } } })));
  await flush();
  const v = client.view();
  const sv = v.sources["qianwen:p1"];
  assert.equal(sv.status, "ok");
  assert.equal(sv.label, "千问 Token Plan");
  assert.equal(sv.windows.monthly.percent, 25);
  assert.equal(sv.windows.monthly.resetsAt, 1780000000000);
  assert.equal(sv.windows.weekly.percent, 40);
  assert.equal(v.active, "qianwen:p1");
  assert.ok(!("qianwen" in v.sources), "vendorCovered：复合源在集时裸源不重复激活");
  client.tick(true);
  await flush();
  assert.equal(calls.length, 3, "控制台令牌按指纹缓存 20 分钟：手动刷新只补 usage 一跳");
  assert.ok(calls[2].url.indexOf("https://cs-data.qianwenai.com/") === 0);
  client.dispose();
});

test("qianwen: mint ConsoleNeedLogin freezes auth_failed; usage NotLogined re-mints once then freezes without a loop", async () => {
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-2" } } },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "ConsoleNeedLogin", message: "Please login first", successResponse: false })));
  await flush();
  assert.equal(client.view().sources["qianwen:p1"].status, "auth_failed");
  assert.equal(calls.length, 1, "换令牌即被拒：不再打 usage");
  client.tick(true);
  await flush();
  assert.equal(calls.length, 2, "显式刷新越过软冻结是既有语义（force 跳过 auth 短路）；指纹未变不解冻的是自动轮询");
  client.dispose();

  const calls2 = [];
  const client2 = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-3" } } },
    fetchImpl: (url, init) => { const d = deferred(); calls2.push({ url: String(url), init, d }); return d.promise; },
  });
  client2.noteProvider("p1");
  client2.tick();
  const notLogged = JSON.stringify({ code: "200", successResponse: true, data: { success: false, errorCode: "BailianGateway.Login.NotLogined", errorMsg: "not logined" } });
  calls2[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-1" } })));
  await flush();
  calls2[1].d.resolve(fakeRes(200, notLogged));
  await flush();
  calls2[2].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-2" } })));
  await flush();
  calls2[3].d.resolve(fakeRes(200, notLogged));
  await flush();
  assert.equal(calls2.length, 4, "缓存令牌被拒重换一次：mint→usage→mint→usage，无第三轮");
  assert.equal(client2.view().sources["qianwen:p1"].status, "auth_failed", "新令牌仍被拒=平台登录态失效");
  client2.dispose();
});

test("qianwen: usage without per-window fields stays parse_error (team seat account or no personal plan)", async () => {
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-4" } } },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-1" } })));
  await flush();
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { success: true, DataV2: { data: { data: { fiveHourCredits: 120, weeklyCredits: 900 } } } } })));
  await flush();
  assert.equal(client.view().sources["qianwen:p1"].status, "parse_error", "团队 seat 字段不解析，不显示 0%");
  client.dispose();
});

test("qianwen: expired platform session is not_configured without requests", () => {
  const c = adapterClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "old", tokenExpiresAt: T0 - 1000 } } },
  });
  c.client.noteProvider("p1");
  c.client.tick();
  assert.equal(c.client.view().sources["qianwen:p1"].status, "not_configured");
  assert.ok(!c.calls.length, "过期登录态不发请求（无 refresh token，须重登）");
});

test("qianwen sign-in: device flow completes, verifies PKCE and persists session via saveSecrets; dispose stops polling", async () => {
  const saves = [];
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    saveSecrets: (mutate) => { const sec = { sources: {} }; mutate(sec.sources); saves.push(sec.sources); },
  });
  const started = client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  assert.ok(calls[0].url.indexOf("https://t.qianwenai.com/cli/device/code?client_id=") === 0);
  const codeQ = new URLSearchParams(new URL(calls[0].url).search);
  assert.equal(codeQ.get("code_challenge_method"), "S256");
  calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
  const r = await started;
  assert.ok(r.ok && r.url.indexOf("https://account.qianwenai.com/sso/OIDCAuth") === 0, "返回授权页 URL");
  assert.equal(client.qianwenSignInState().state, "pending");
  await waitFor(() => calls.length >= 2, 3000);   // 首拍 Interval 0.001s → 下限 100ms
  const pollQ = new URLSearchParams(new URL(calls[1].url).search);
  assert.equal(pollQ.get("token"), "devtok1");
  assert.equal(crypto.createHash("sha256").update(pollQ.get("code_verifier")).digest("base64url"), codeQ.get("code_challenge"),
    "code_verifier 与 code_challenge 构成 S256 关系");
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "authorization_pending" }, Success: true })));
  await waitFor(() => calls.length >= 3, 3000);
  calls[2].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "complete",
    Credentials: { AccessToken: "acc-9", ExpireTime: "2099-01-02T03:04:05Z", User: { Id: "u1", Email: "a@example.com" } } }, Success: true })));
  await waitFor(() => saves.length >= 1);
  assert.equal(saves[0].qianwen.token, "acc-9");
  assert.equal(saves[0].qianwen.account, "a@example.com");
  assert.equal(saves[0].qianwen.tokenExpiresAt, Date.parse("2099-01-02T03:04:05Z"));
  const st = client.qianwenSignInState();
  assert.equal(st.state, "done");
  assert.equal(st.account, "a@example.com");
  client.dispose();
  const n = calls.length;
  await waitMs(300);
  assert.equal(calls.length, n, "dispose 后不再轮询");
});

test("qianwen sign-in: cancel drops state and stops the poll chain", async () => {
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
  await waitFor(() => calls.length >= 2, 3000);
  client.qianwenSignInCancel();
  assert.equal(client.qianwenSignInState().state, "idle");
  const n = calls.length;
  calls[n - 1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "authorization_pending" }, Success: true })));
  await waitMs(300);
  assert.equal(calls.length, n, "取消后在途/后续轮询不再发生");
  client.dispose();
});

const QN_CODE = (fields) => JSON.stringify(Object.assign({ Data: Object.assign({ Token: "devtok1", ExpiresIn: 300,
  VerificationUrl: "https://account.qianwenai.com/sso/OIDCAuth?auth_token=devtok1", Interval: 0.001 }, fields), Success: true }));
const QN_POLL_PENDING = JSON.stringify({ Data: { Status: "authorization_pending" }, Success: true });
const QN_POLL_COMPLETE = JSON.stringify({ Data: { Status: "complete",
  Credentials: { AccessToken: "acc-9", ExpireTime: "2099-01-02T03:04:05Z", User: { Id: "u1", Email: "a@example.com" } } }, Success: true });

test("qianwen sign-in: authorization URL is judged on the parsed URL, handed out normalized, and cleared once the flow ends", async () => {
  const cases = [
    { raw: "  https://account.qianwenai.com/sso/OIDCAuth?auth_token=devtok1\n", want: "https://account.qianwenai.com/sso/OIDCAuth?auth_token=devtok1" },
    { raw: "https://account.qianwenai.com/x\t.evil.com", want: "https://account.qianwenai.com/x.evil.com" },   // 控制字符被解析器吃掉，不随原始串出门
    { raw: "https://evil.com@account.qianwenai.com/sso?auth_token=devtok1", want: "" },   // userinfo 形（地址栏可误导）拒
    { raw: "http://account.qianwenai.com/sso?auth_token=devtok1", want: "" },             // 明文协议拒（设备码不得走 http）
    { raw: "https://qianwenai.com/sso", want: "" },                                        // 裸域拒
  ];
  for (const c of cases) {
    const client = qnClient({
      fetchImpl: () => Promise.resolve(fakeRes(200, QN_CODE({ VerificationUrl: c.raw }))),
    });
    const r = await client.qianwenSignInStart();
    if (!c.want) {
      assert.equal(r.ok, false, "拒绝: " + JSON.stringify(c.raw));
      assert.equal(r.url, undefined, "拒绝时不回任何地址");
      assert.equal(client.qianwenSignInState().state, "failed");
    } else {
      assert.equal(r.ok, true, JSON.stringify(c.raw));
      assert.equal(r.url, c.want, "交给 openExternal 的是解析归一后的 href");
      assert.equal(client.qianwenSignInState().url, c.want, "pending 态取到同一归一地址");
    }
    client.dispose();
  }
  // done 之后地址清空：授权页 URL 带设备码 auth_token，终态不再对外提供
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    saveSecrets: () => { },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE()));
  await waitFor(() => calls.length >= 2, 3000);
  assert.ok(client.qianwenSignInState().url, "前置：pending 态有地址");
  calls[1].d.resolve(fakeRes(200, QN_POLL_COMPLETE));
  await waitFor(() => client.qianwenSignInState().state === "done", 3000);
  assert.equal(client.qianwenSignInState().url, "", "done 后地址清空");
  client.dispose();
});

test("qianwen sign-in: slow_down lengthens the interval and the longer interval persists (RFC 8628)", async () => {
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), t: Date.now(), d }); return d.promise; },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE({ Interval: 0.1 })));   // 基准间隔 100ms
  await waitFor(() => calls.length >= 2, 3000);
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "slow_down" }, Success: true })));
  await waitFor(() => calls.length >= 3, 3000);                  // 期望 ≥ 200ms
  calls[2].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "slow_down" }, Success: true })));
  await waitFor(() => calls.length >= 4, 3000);                  // 期望 ≥ 400ms
  calls[3].d.resolve(fakeRes(200, QN_POLL_PENDING));
  await waitFor(() => calls.length >= 5, 3000);                  // 期望仍 ≥ 400ms（不回落基准）
  client.dispose();
  const gap = (i) => calls[i + 1].t - calls[i].t;                 // 定时器只会晚不会早：下界断言不受机器负载影响
  assert.ok(gap(1) >= 170, "slow_down 后间隔翻倍到 ≥200ms，实际 " + gap(1));
  assert.ok(gap(2) >= 370, "再次 slow_down 继续翻倍到 ≥400ms，实际 " + gap(2));
  assert.ok(gap(3) >= 370, "加长后的间隔沿用、不回落基准，实际 " + gap(3));
});

test("qianwen sign-in: a complete reply arriving after cancel is discarded (no token saved)", async () => {
  const saves = [];
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    saveSecrets: (mutate) => { const sec = { sources: {} }; mutate(sec.sources); saves.push(sec.sources); },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE()));
  await waitFor(() => calls.length >= 2, 3000);
  client.qianwenSignInCancel();
  calls[1].d.resolve(fakeRes(200, QN_POLL_COMPLETE));   // 用户取消后平台才回 complete
  await waitMs(300);
  assert.equal(saves.length, 0, "取消后迟到的 complete 不落盘");
  assert.equal(client.qianwenSignInState().state, "idle");
  assert.equal(calls.length, 2, "也不再续拍");
  client.dispose();
});

test("qianwen sign-in: each poll's 15s kill timer is cleared once that poll settles", async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
  const kills = new Set(), cleared = new Set();
  globalThis.setTimeout = function (fn, ms, ...rest) { const h = realSet.call(globalThis, fn, ms, ...rest); if (ms === 15 * 1000) kills.add(h); return h; };
  globalThis.clearTimeout = function (h) { cleared.add(h); return realClear.call(globalThis, h); };
  const calls = [];
  const saves = [];
  let client;
  try {
    client = qnClient({
      fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
      saveSecrets: (mutate) => { const sec = { sources: {} }; mutate(sec.sources); saves.push(sec.sources); },
    });
    client.qianwenSignInStart();
    await waitFor(() => calls.length >= 1);
    calls[0].d.resolve(fakeRes(200, QN_CODE()));
    await waitFor(() => calls.length >= 2, 3000);
    calls[1].d.resolve(fakeRes(200, QN_POLL_PENDING));
    await waitFor(() => calls.length >= 3, 3000);
    calls[2].d.resolve(fakeRes(200, QN_POLL_COMPLETE));
    await waitFor(() => saves.length >= 1, 3000);
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
    if (client) client.dispose();
  }
  assert.ok(kills.size >= 2, "每拍都挂了 15s 兜底，实际 " + kills.size);
  assert.ok([...kills].every((h) => cleared.has(h)), "结算后兜底定时器全部清掉（不悬挂事件循环）");
});

test("qianwen: negative window percentage is parse_error (never rendered as 0%); server errorMsg never reaches the error text", async () => {
  // 每次换一个 token：失败态按凭据指纹冻结，同指纹的下一个 client 实例不会再发请求
  const run = async (usageBody, token) => {
    const calls = [];
    const client = qnClient({
      cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
      secrets: { sources: { qianwen: { token } } },
      fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    });
    client.noteProvider("p1");
    client.tick();
    calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-1" } })));
    await flush();
    calls[1].d.resolve(fakeRes(200, usageBody));
    await flush();
    const row = JSON.parse(JSON.stringify(client.view().sources["qianwen:p1"]));
    client.dispose();
    return row;
  };
  const negative = await run(JSON.stringify({ code: "200", successResponse: true, data: { success: true,
    DataV2: { data: { data: { per1WeekPercentage: -0.1 } } } } }), "acc-5");
  assert.equal(negative.status, "parse_error", "负值窗口不解析、不冒充 0%");
  const boom = await run(JSON.stringify({ code: "500", successResponse: false, data: { success: false,
    errorCode: "ConsoleBoom", errorMsg: "SENTINEL_SERVER_TEXT token=abc" } }), "acc-6");
  assert.equal(boom.status, "network_error");
  assert.ok(!JSON.stringify(boom).includes("SENTINEL_SERVER_TEXT"), "服务端 errorMsg 不进错误链: " + JSON.stringify(boom));
  assert.ok(/ConsoleBoom/.test(JSON.stringify(boom)), "只回 errorCode，足以定位");
});

test("qianwen sign-in: complete reply tolerated in lowercase, numeric and BOM forms", async () => {
  const forms = [
    { body: JSON.stringify({ status: "COMPLETE", credentials: { access_token: "a4", expire_time: "2026-11-16T10:33:07Z", user: { id: "u4", email: "f@x.com" } } }), token: "a4", account: "f@x.com" },
    { body: JSON.stringify({ Data: { Status: "complete", Credentials: { User: { Id: 1355664028184579 }, ExpireTime: 1794825187, AccessToken: "a2" } }, Success: true }), token: "a2", account: "1355664028184579", expiresAt: 1794825187000 },
    { body: "\uFEFF" + JSON.stringify({ Data: { Status: "complete", Credentials: { AccessToken: "a3", ExpireTime: "2026-11-16T10:33:07Z" } }, Success: true }), token: "a3", account: "" },
  ];
  for (const f of forms) {
    const saves = [];
    const calls = [];
    const client = qnClient({
      fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
      saveSecrets: (mutate) => { const sec = { sources: {} }; mutate(sec.sources); saves.push(sec.sources); },
    });
    client.qianwenSignInStart();
    await waitFor(() => calls.length >= 1);
    calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
    await waitFor(() => calls.length >= 2, 3000);
    calls[1].d.resolve(fakeRes(200, f.body));
    await waitFor(() => saves.length >= 1, 3000);
    assert.equal(saves[0].qianwen.token, f.token);
    assert.equal(saves[0].qianwen.account, f.account);
    if (f.expiresAt != null) assert.equal(saves[0].qianwen.tokenExpiresAt, f.expiresAt, "数字秒 ExpireTime 须换算毫秒（resolveCred 按毫秒比较）");
    client.dispose();
  }
});

test("qianwen sign-in: failures end failed and never quote tokens from unreadable replies", async () => {
  const secret = "RACvIlWJhWxaUYewyXHz_SgmSyiLPM_L0ONnalpn1ACWdmhz0Qq";
  const cases = [
    { body: JSON.stringify({ Data: { Status: "weird", Credentials: { AccessToken: secret, RefreshToken: secret + "x" } } }), why: "平台返回未知状态" },
    { body: JSON.stringify([{ Data: { Status: "complete", Credentials: { AccessToken: secret } } }]), why: "平台返回未知形态" },
    { body: JSON.stringify({ Data: { Status: "complete" }, Success: true }), why: "平台未返回令牌" },
    { body: JSON.stringify({ Data: { Status: "access_denied" }, Success: true }), why: "授权被拒绝" },
    { status: 400, body: JSON.stringify({ Code: "DeviceCode.Expired", Message: "token expired" }), why: "登录页已过期" },
  ];
  for (const c of cases) {
    const calls = [];
    const client = qnClient({
      fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    });
    client.qianwenSignInStart();
    await waitFor(() => calls.length >= 1);
    calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
    await waitFor(() => calls.length >= 2, 3000);
    calls[1].d.resolve(fakeRes(c.status || 200, c.body));
    await waitFor(() => client.qianwenSignInState().state === "failed", 3000);
    const st = client.qianwenSignInState();
    assert.ok(st.error.indexOf(c.why) >= 0, "失败原因可读: " + st.error);
    assert.ok(st.error.indexOf(secret.slice(0, 20)) < 0, "错误文案绝不引用 token");
    client.dispose();
  }
});

test("qianwen sign-in: start without saveSecrets (old assembly) reports unavailable", async () => {
  const client = qnClient({ saveSecrets: null });
  const r = await client.qianwenSignInStart();
  assert.equal(r.ok, false);
  assert.equal(r.error, "sign-in unavailable");
  client.dispose();
});

/* ---------- review 补强（B/D 路变异猎杀用例） ---------- */

test("qianwen: sourcesConfig maps qianwen to the token field (manual paste lands where resolveCred reads)", () => {
  const client = qnClient({});
  const row = client.sourcesConfig().find((x) => x.id === "qianwen");
  assert.ok(row, "qianwen 源在 ⚙ 列表");
  assert.deepEqual(row.credentialFields, ["token"], "手填通道必须是 token 字段——apiKey 字段的值 resolveCred 不读");
  client.dispose();
});

test("qianwen: token-plan host claims even without an sk-sp- key (payg-style key on plan host)", () => {
  const c = adapterClient({ cfgEntries: [["qn-x", QN_BASE, "sk-payg"]] });
  c.client.noteProvider("qn-x");
  c.client.tick();
  assert.ok(c.client.view().sources["qianwen:qn-x"], "官方 plan 域精确命中即认领，key 前缀只是第二信号");
  assert.ok(!c.calls.length);
});

test("qianwen: console token cache expires after the 20min TTL", async () => {
  const clock = { t: T0 };
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-ttl" } } },
    clock,
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-1" } })));
  await flush();
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { success: true, DataV2: { data: { data: { per1WeekPercentage: 0.1 } } } } })));
  await flush();
  clock.t += 20 * 60 * 1000 + 1000;   // 过 TTL：强制刷新须重换控制台令牌
  client.tick(true);
  await flush();
  assert.equal(JSON.parse(calls[2].init.body).action, "GenerateCLIAccessToken", "TTL 过期后重新 mint");
  client.dispose();
});

test("qianwen: mint refuses an echoed cliAccessToken and a missing successResponse", async () => {
  for (const [name, reply] of [
    ["echoed token", JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "acc-x" } })],
    ["missing successResponse", JSON.stringify({ code: "200", data: { cliAccessToken: "cli-9" } })],
  ]) {
    const calls = [];
    const client = qnClient({
      cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
      secrets: { sources: { qianwen: { token: "acc-x" } } },
      fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
    });
    client.noteProvider("p1");
    client.tick();
    calls[0].d.resolve(fakeRes(200, reply));
    await flush();
    assert.equal(client.view().sources["qianwen:p1"].status, "network_error", name + ": mint 守卫拒收，不发 usage");
    assert.equal(calls.length, 1, name);
    client.dispose();
  }
});

test("qianwen: unknown window lengths are dropped, never masked as a known window", async () => {
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    secrets: { sources: { qianwen: { token: "acc-u" } } },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  calls[0].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { cliAccessToken: "cli-u" } })));
  await flush();
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ code: "200", successResponse: true, data: { success: true, DataV2: { data: { data: { per2WeekPercentage: 0.5, per2WeekResetTime: 1780000000000 } } } } })));
  await flush();
  assert.equal(client.view().sources["qianwen:p1"].status, "parse_error", "未知窗长丢弃后无可显示窗：parse_error 不冒名 fiveHour");
  client.dispose();
});

test("qianwen: env access token reaches the mint endpoint as Bearer", async () => {
  const calls = [];
  const client = qnClient({
    cfgEntries: [["p1", QN_BASE, "sk-sp-k"]],
    env: { ZCODE_QIANWEN_ACCESS_TOKEN: "env-tok-1" },
    fetchImpl: (url, init) => { const d = deferred(); calls.push({ url: String(url), init, d }); return d.promise; },
  });
  client.noteProvider("p1");
  client.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.authorization, "Bearer env-tok-1", "env 凭据优先且发 mint 端点");
  client.dispose();
});

test("qianwen sign-in: dispose during an in-flight poll stops the chain for good", async () => {
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
  await waitFor(() => calls.length >= 2, 3000);   // 首拍轮询在途
  client.dispose();   // 首拍未放行时销毁：旧流必须停在 idle，放行后不得继续
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "authorization_pending" }, Success: true })));
  const n = calls.length;
  await waitMs(400);
  assert.equal(calls.length, n, "dispose 后放行的在途轮询不得再排下一拍");
  assert.equal(client.qianwenSignInState().state, "idle", "销毁流状态归 idle，不卡 pending");
});

test("qianwen sign-in: poll past the page deadline ends failed without further requests", async () => {
  const clock = { t: T0 };
  const calls = [];
  const client = qnClient({
    clock,
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));   // ExpiresIn 300s → deadline = T0+300s
  await waitFor(() => calls.length >= 2, 3000);   // 首拍 device/token 在途
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "authorization_pending" }, Success: true })));
  clock.t = T0 + 301 * 1000;   // 推时钟跨过 deadline：下一拍 poll 在 fetch 前检查即失败
  await waitFor(() => client.qianwenSignInState().state === "failed", 3000);
  assert.equal(calls.length, 2, "deadline 检查先于发请求：结束后不再轮询");
  assert.ok(client.qianwenSignInState().error.indexOf("过期") >= 0);
  client.dispose();
});

test("qianwen sign-in: saveSecrets failure ends failed instead of reporting done", async () => {
  const calls = [];
  const client = qnClient({
    fetchImpl: (url) => { const d = deferred(); calls.push({ url: String(url), d }); return d.promise; },
    saveSecrets: () => { throw new Error("disk full"); },
  });
  client.qianwenSignInStart();
  await waitFor(() => calls.length >= 1);
  calls[0].d.resolve(fakeRes(200, QN_CODE_REPLY));
  await waitFor(() => calls.length >= 2, 3000);
  calls[1].d.resolve(fakeRes(200, JSON.stringify({ Data: { Status: "complete", Credentials: { AccessToken: "acc-s" } }, Success: true })));
  await waitFor(() => client.qianwenSignInState().state === "failed", 3000);
  assert.ok(client.qianwenSignInState().error.indexOf("保存失败") >= 0);
  client.dispose();
});

test("retro: both fetch gateways in the bundled quota client pin redirect \"manual\" (credentials never ride a 3xx)", () => {
  /* 额度链全部请求只经两个 fetch 入口；跟随重定向会把 Authorization/cookie 带到别的源。
   * 结构锁扫拼接产物（行为锁在各自适配器用例里）。 */
  const { callSites, requiredModules } = require("./helpers/js-scan.cjs");
  const src = require("fs").readFileSync(path.join(__dirname, "..", "quota-client.cjs"), "utf8");
  const calls = callSites(src, "fetchImpl");
  assert.equal(calls.length, 2, "额度链 fetch 入口数: " + calls.length);
  for (const c of calls) assert.match(c.text, /redirect: "manual"/, "line " + c.line + " 必须钉 redirect:manual");
  /* 网络入口只有注入的 fetchImpl：不得直调全局 fetch，也不得自带 http/net 模块 */
  assert.equal(callSites(src, "fetch").length, 0, "不得直调 fetch(");
  for (const mod of requiredModules(src)) {
    assert.ok(["crypto", "fs", "os", "path"].includes(mod), "意外的模块依赖: " + mod);
  }
});

/* A03 additive：normalizeQuotaBody 窗口条目的 unit/classified（周期引擎区分官方归类与 unclassified 兜底） */
test("normalizeQuotaBody: window entries carry unit and classified additive fields", () => {
  const v = Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: 10, nextResetTime: 1796021651 },
    { type: "TOKENS_LIMIT", unit: 6, percentage: 20, nextResetTime: 1796626451 },
  ] } });
  assert.deepEqual(v.windows.fiveHour, { percent: 10, resetsAt: 1796021651000, details: [], unit: 3, classified: true });
  assert.deepEqual(v.windows.weekly, { percent: 20, resetsAt: 1796626451000, details: [], unit: 6, classified: true });

  const fb = Q.normalizeQuotaBody({ code: 200, success: true, data: { level: "max", limits: [
    { type: "CREDIT_LIMIT", percentage: 30, nextResetTime: 1796021655 },
    { type: "CREDIT_LIMIT", percentage: 40, nextResetTime: 1796021659 },
  ] } });
  assert.equal(fb.windows.fiveHour.classified, false, "unclassified 兜底塞入必须可区分");
  assert.equal(fb.windows.fiveHour.unit, null);
  assert.equal(fb.windows.weekly.classified, false);
  assert.equal(fb.windows.weekly.unit, null);
});

/* ---------- issue 982 多来源额度监控：固定来源数组订阅（setProviders 第二参） ----------
 * 固定来源与 pane 当前来源共用同一套每源状态：各自 TTL / 去重 / 凭据代际；取消固定不打断别处仍在消费的在途请求。 */
const dsBalance = (amount, currency = "CNY") => JSON.stringify({ balance_infos: [
  { currency, total_balance: String(amount), granted_balance: "0", topped_up_balance: String(amount) },
] });

test("issue 982: a pinned account source with no live pane is queried from a cold start (pinned only)", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ds-a", "https://api.deepseek.com/v1", "sk-a"]] });
  client.setProviders([], ["deepseek:ds-a"]);
  assert.equal(client.view().active, "", "a pinned source never becomes the pane primary");
  client.tick();
  assert.equal(calls.length, 1, "pinned-only source is queried although no pane uses it");
  assert.match(calls[0].auth, /sk-a/, "the account's own credential is used");
  calls[0].d.resolve(fakeRes(200, dsBalance(7.5)));
  await flush();
  const src = client.view().sources["deepseek:ds-a"];
  assert.equal(src.status, "ok");
  assert.deepEqual({ amount: src.balance.amount, currency: src.balance.currency }, { amount: 7.5, currency: "CNY" }, "balance keeps its currency and is never turned into a percentage");
  assert.equal(src.stale, false, "fresh result is not stale");
  /* 同一集合重复上报：签名不变不重查（重排顺序同理——签名是去重排序后的集合） */
  client.setProviders([], ["deepseek:ds-a"]);
  client.setProviders([], ["deepseek:ds-a"]);
  client.tick();
  assert.equal(calls.length, 1, "re-reporting the same pinned set is a no-op");
  /* 取消固定：不再查询；复合账户源保留 TTL 内缓存供切回即用 */
  client.setProviders([], []);
  client.tick();
  assert.equal(calls.length, 1, "unpinning stops querying that source");
  assert.equal(client.view().sources["deepseek:ds-a"].balance.amount, 7.5, "TTL cache survives unpinning for an instant switch back");
  /* 显式空数组是权威：不把上一轮的固定源并回 */
  client.setProviders([]);
  client.tick();
  assert.equal(calls.length, 1);
});

test("issue 982: same-family instances and the bare vendor source coexist as separate sources", async () => {
  /* 两个 DeepSeek 账号（各自的 provider key）＋ 裸厂商源。既有凭据优先级是 env → quota-secrets → provider_config：
   * 这里不为厂商配 secrets 级 key（配了会覆盖全家族），各账户实例用自己的 key，裸源无凭据即未配置。 */
  const { client, calls } = adapterClient({
    cfgEntries: [["ds-a", "https://api.deepseek.com/v1", "sk-a"], ["ds-b", "https://api.deepseek.com/v1", "sk-b"]],
  });
  client.setProviders([], ["deepseek", "deepseek:ds-a", "deepseek:ds-b"]);
  client.tick();
  assert.equal(calls.length, 2, "each account instance is queried with its own credential (never merged by vendor prefix)");
  assert.deepEqual(calls.map((c) => c.auth), ["Bearer sk-a", "Bearer sk-b"]);
  assert.equal(client.view().sources.deepseek, undefined, "the bare vendor source has no credential of its own: it is absent from the view (the renderer shows a pinned-but-missing source as unavailable, never falling back)");
  calls[0].d.resolve(fakeRes(200, dsBalance(2, "USD")));
  calls[1].d.resolve(fakeRes(200, dsBalance(3)));
  await flush();
  const v = client.view();
  assert.deepEqual(["deepseek:ds-a", "deepseek:ds-b"].map((id) => v.sources[id].balance.amount), [2, 3], "same vendor, two accounts, two states");
  assert.equal(v.sources["deepseek:ds-a"].balance.currency, "USD", "each source keeps its own currency");
  /* 完整 id 才是同一个来源：重复上报同一实例只查一次；重排固定顺序不是新订阅 */
  client.setProviders([], ["deepseek:ds-b", "deepseek", "deepseek:ds-a", "deepseek:ds-b"]);
  client.tick();
  assert.equal(calls.length, 2, "duplicate ids collapse; reordering the pinned list is not a new subscription");
});

test("issue 982: five panes pinning three sources produce exactly one subscription per unique source", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [
    ["ds-a", "https://api.deepseek.com/v1", "sk-a"], ["ds-b", "https://api.deepseek.com/v1", "sk-b"],
    ["ds-c", "https://api.deepseek.com/v1", "sk-c"],
  ] });
  client.setProviders(["ds-a", "ds-c", "ds-a", "ds-b", "ds-c"], ["deepseek:ds-a", "deepseek:ds-b", "deepseek:ds-c", "deepseek:ds-a", "deepseek:ds-b"]);
  client.tick();
  assert.equal(calls.length, 3, "three unique sources, three requests — no per-pane or per-duplicate fan-out");
  assert.deepEqual(calls.map((c) => c.auth).sort(), ["Bearer sk-a", "Bearer sk-b", "Bearer sk-c"]);
});

test("issue 982: unpinning one source does not abort a request another consumer still needs", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [
    ["ds-a", "https://api.deepseek.com/v1", "sk-a"], ["ds-b", "https://api.deepseek.com/v1", "sk-b"],
  ] });
  client.setProviders(["ds-a"], ["deepseek:ds-a", "deepseek:ds-b"]);
  client.tick();
  assert.equal(calls.length, 2);
  const flightA = client._states.get("deepseek:ds-a").inFlight;
  /* 取消固定 ds-a，但 pane 仍在用 ds-a：其在途请求不得被中止；只固定的 ds-b 被取消后也不中止（复合源保留在途） */
  client.setProviders(["ds-a"], ["deepseek:ds-b"]);
  assert.equal(client._states.get("deepseek:ds-a").inFlight, flightA, "a source still consumed by a pane keeps its in-flight request");
  calls[0].d.resolve(fakeRes(200, dsBalance(11)));
  calls[1].d.resolve(fakeRes(200, dsBalance(22)));
  await flush();
  assert.equal(client.view().sources["deepseek:ds-a"].balance.amount, 11, "the late response still lands for the pane that needs it");
  assert.equal(client.view().sources["deepseek:ds-b"].balance.amount, 22);
});

test("issue 982: after the account credential changes, the old in-flight response cannot overwrite the new account", async () => {
  const cfg = [["ds-a", "https://api.deepseek.com/v1", "sk-old"]];
  const { client, calls } = adapterClient({ cfgEntries: cfg });
  client.setProviders([], ["deepseek:ds-a"]);
  client.tick();
  assert.equal(calls.length, 1);
  const oldCall = calls[0];
  /* 换号：同 providerId 换 key → credentialsChanged 重判上下文，旧代际响应作废 */
  cfg[0][2] = "sk-new";
  client.credentialsChanged();
  client.tick();
  assert.equal(calls.length, 2, "the new credential triggers a fresh query");
  assert.match(calls[1].auth, /sk-new/);
  calls[1].d.resolve(fakeRes(200, dsBalance(99)));
  await flush();
  assert.equal(client.view().sources["deepseek:ds-a"].balance.amount, 99);
  oldCall.d.resolve(fakeRes(200, dsBalance(1)));   // 旧账号的迟到响应
  await flush();
  assert.equal(client.view().sources["deepseek:ds-a"].balance.amount, 99, "the stale generation is discarded by the epoch guard");
  assert.equal(client.view().sources["deepseek:ds-a"].stale, false);
});

test("issue 982: network failure is marked per source, and a same-identity cache past TTL is marked stale", async () => {
  const { client, calls, clock } = adapterClient({ cfgEntries: [["ds-a", "https://api.deepseek.com/v1", "sk-a"]] });
  client.setProviders([], ["deepseek:ds-a"]);
  client.tick();
  calls[0].d.resolve(fakeRes(200, dsBalance(5)));
  await flush();
  assert.equal(client.view().sources["deepseek:ds-a"].status, "ok");
  /* 同身份缓存过了 TTL：值保留并标 stale（下一次 tick 自动重查） */
  clock.t += 6 * 60 * 1000;
  assert.equal(client.view().sources["deepseek:ds-a"].stale, true, "expired cache of the same identity is marked stale, not silently fresh");
  client.tick();
  assert.equal(calls.length, 2, "TTL expiry schedules a refetch");
  calls[1].d.resolve({ ok: false, status: 500, text: async () => "boom" });
  await flush();
  const src = client.view().sources["deepseek:ds-a"];
  assert.equal(src.status, "network_error", "network failure is visible on that source only");
  assert.equal(typeof src.error, "string");
  assert.doesNotMatch(String(src.error), /sk-a/, "the credential never leaks into the error text");
});

test("issue 982: a well-formed but unknown source id is accepted by the loader and never queried by the client", async () => {
  const { client, calls } = adapterClient({ cfgEntries: [["ds-a", "https://api.deepseek.com/v1", "sk-a"]] });
  client.setProviders([], ["unknown-vendor", "deepseek:ds-a", "custom:x\"y", "custom:bad\nid"]);
  client.tick();
  assert.deepEqual(calls.map((c) => c.auth), ["Bearer sk-a"], "only the known adapter's source is queried; unknown / malformed ids produce no request");
  assert.equal(client.view().sources["unknown-vendor"], undefined, "unknown ids never appear as a source");
});

/* ---------- 复审 B 路变异网：⚙ 注册表的宿主中转准入（custom:<pid>） ---------- */
test("custom provider registry: a host relay without apiKey is not admitted; with one it is listed off by default under keySource provider_config", () => {
  const mk = (entries) => Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => T0,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => (p.endsWith("credentials.json") ? (() => { throw new Error("ENOENT"); })() : customCfgFile(entries)),
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: () => new Promise(() => {}),
  });
  const without = mk([["gw-nk", "https://nk.example.com/v1", ""]]).sourcesConfig().filter(s => s.id === "custom:gw-nk");
  assert.deepEqual(without, [], "a host relay without apiKey is not admitted (a listed-but-unusable source would mislead)");
  const src = mk([["gw-ok", "https://ok.example.com/v1", "sk-ok"]]).sourcesConfig().find(s => s.id === "custom:gw-ok");
  assert.ok(src, "a host relay with baseUrl+apiKey is listed");
  assert.equal(src.enabled, false, "default off — the user opts in under the settings panel");
  assert.equal(src.defaultOn, false, "not on by default either");
  assert.equal(src.keySource, "provider_config", "credentials come from the host provider config");
  assert.equal(src.keyConfigured, true, "the key is already configured (host-held)");
  assert.deepEqual(src.credentialFields, ["apiKey"]);
  assert.equal(src.kind, "custom");
  assert.equal(src.baseUrl, "https://ok.example.com/v1");
});

test("custom provider registry: an official plan key (bigmodel-api, coding-plan) marks the native plan source configured with the enhance-grid name", () => {
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => T0,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => {
      if (p.endsWith("credentials.json")) throw new Error("ENOENT");
      if (p.endsWith("quota-secrets.json")) return { sources: {} };
      return { config: { providerConfigRules: { providerRules: [
        { providerId: "bigmodel-api", providerName: "BigModel API", config: { api: { type: "openai-chat-completions", baseUrl: "https://open.bigmodel.cn/v1" }, access: { type: "zhipu-coding-plan-api-key", apiKey: "sk-plan-key" } } },
      ] } } };
    },
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: () => new Promise(() => {}),
  });
  const native = client.sourcesConfig().find((s) => s.id === "bigmodel");
  assert.ok(native, "the native bigmodel source is registered");
  assert.equal(native.planLabel, "BigModel Coding Plan", "the plan name matches the enhance grid (PLAN_SOURCES)");
  assert.equal(native.keyConfigured, true, "a host-side plan key counts as configured");
  assert.equal(client.sourcesConfig().find((s) => s.id === "custom:bigmodel-api"), undefined, "the plan provider does not double as a custom relay");
});

test("custom provider registry: a host provider already claimed by a dedicated adapter has no custom:<pid> twin row (the twin was dead — enabling it never queried)", () => {
  const mkc = (entries) => Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => T0,
    credsPath: "/virtual/credentials.json", secretsPath: "/virtual/quota-secrets.json",
    readFile: (p) => (p.endsWith("credentials.json") ? (() => { throw new Error("ENOENT"); })() : customCfgFile(entries)),
    customCfgPath: "/virtual/provider_config.json",
    fetchImpl: () => new Promise(() => {}),
  });
  const rows = mkc([["r4gw", "https://api.r4.codes/v1", "sk-r4"], ["magpie", "http://127.0.0.1:3425", "gw-key"],
    ["gw-ok", "https://ok.example.com/v1", "sk-ok"]]).sourcesConfig();
  assert.equal(rows.find((s) => s.id === "custom:r4gw"), undefined, "official-domain relay: the r4 adapter's row stands for it");
  assert.equal(rows.find((s) => s.id === "custom:magpie"), undefined, "magpie gateway: the magpie adapter's row stands for it");
  assert.equal(rows.find((s) => s.id === "r4").id, "r4");
  assert.ok(rows.find((s) => s.id === "custom:gw-ok"), "a relay no adapter claims keeps its custom row");
});

test("custom provider registry: turning a relay off in the settings stops its polling and reports disabled (per-id key honored)", async () => {
  const off = adapterClient({
    cfgEntries: [["gw-off", "https://off.example.com/v1", "sk-off"]],
    secrets: { sources: { "custom:gw-off": { enabled: false } } },
  });
  off.client.noteProvider("gw-off");
  off.client.tick();
  await flush();
  await flush();
  assert.equal(off.calls.length, 0, "a settings-disabled relay never polls");
  const sv = off.client.view().sources["custom:gw-off"];
  assert.ok(sv, "the source is still known to the view");
  assert.equal(sv.status, "disabled", "entryView reports disabled rather than a stale value");
  const reg = off.client.sourcesConfig().find(s => s.id === "custom:gw-off");
  assert.equal(reg.enabled, false, "the registry reflects the off state");
  assert.equal(reg.busy, false, "no in-flight flag while disabled");

  const on = adapterClient({
    cfgEntries: [["gw-on", "https://on.example.com/v1", "sk-on"]],
    secrets: { sources: { "custom:gw-on": { enabled: true } } },
  });
  on.client.noteProvider("gw-on");
  on.client.tick();
  assert.equal(on.calls.length, 1, "an enabled relay still polls");
  assert.ok(on.calls[0].url.indexOf("https://on.example.com/") === 0, "the request goes to the relay host");
  on.calls[0].d.resolve(fakeRes(404, "{}"));
  await flush();
});
