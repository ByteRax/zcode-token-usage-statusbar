const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const M = require(path.join(__dirname, "..", "model-puller.cjs"));

const MODELS_DEV_TEST_URL = "https://models.dev.test/json";
const { after } = require("node:test");
/* 假凭据文件走 os.tmpdir 独立目录：硬编码 "/tmp" 在 Windows 解析为 <cwd盘>:\tmp，
 * 盘上无该目录时整族套餐源用例失败（跨盘克隆红）。 */
const CREDS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-creds-"));
const CREDS = path.join(CREDS_DIR, "creds.json");
after(() => { try { fs.rmSync(CREDS_DIR, { recursive: true, force: true }); } catch (e) { } });
/* Electron（含 ELECTRON_RUN_AS_NODE）的 fs shim 拦截 app.asar 路径（目录树 mkdir 直接
 * ENOTDIR），假 @napi-rs/keyring 夹具只能在纯 Node 运行时构造。 */
const KEYRING_FIXTURE_SKIP = !!process.versions.electron && "Electron fs shim 拦截 app.asar 路径，假 keyring 夹具需纯 Node 运行时";

function tmpCfgPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-")), "provider_config.json");
}

function writeCfg(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function sampleCfg() {
  return {
    config: {
      providerConfigRules: {
        providerRules: [
          {
            providerId: "custom-relay",
            providerName: "我的中转",
            config: {
              access: { type: "api-key", apiKey: "sk-secret-1" },
              api: { baseUrl: "https://relay.example.com" },
              personalModelIds: ["gpt-4o"],
              modelOrder: ["gpt-4o", "glm-4.6"],
            },
          },
          {
            providerId: "plan-provider",
            providerName: "套餐型（不可拉取）",
            config: { access: { type: "coding-plan-api-key" }, api: { baseUrl: "https://bigmodel.cn" } },
          },
          {
            providerId: "no-base",
            providerName: "无 baseUrl",
            config: { access: { type: "api-key", apiKey: "sk-x" }, api: {} },
          },
        ],
      },
      modelConfigRules: {
        manualProviderModelRules: [],
        providerModelRules: [
          { modelId: "gpt-4o", providerId: "custom-relay", config: { enabled: true, properties: { contextWindow: 128000 } } },
        ],
      },
      someFutureKey: { keep: true },
    },
  };
}

function createPuller(file, routes) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    const hit = routes.find((r) => r.url === url);
    if (!hit) throw new Error("unexpected url " + url);
    if (hit.status && hit.status !== 200) return { ok: false, status: hit.status };
    return { ok: true, status: 200, json: async () => hit.body };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  return { mp, calls };
}
const providerCalls = (calls) => calls.filter((c) => c.url.indexOf("models.dev") < 0);   // 含默认 api.json 档位目录（#236 按需拉取）

/* ---------- 纯函数 ---------- */
/* ---------- 套餐源（v134）：OAuth 型智谱套餐 ---------- */
const PLAN_ID = "account:bigmodel-individual-coding-plan";
const PLAN_CFG = {
  config: {
    providerConfigRules: {
      providerRules: [
        { providerId: PLAN_ID, config: { personalModelIds: ["GLM-5.3-FlashX"], modelOrder: ["GLM-5.3", "GLM-5.3-Flash", "GLM-5.3-FlashX"] } },
      ],
    },
  },
};
/* 套餐模型列表候选端点：首选 OpenAI 形态 Coding Plan 列表，
 * Anthropic 形态降为次候选——后者对 OAuth 回 HTTP 200 + 错误信封（2026-11-24 实测）。 */
const PLAN_CODING_LIST_URL = "https://open.bigmodel.cn/api/coding/paas/v4/models";
const PLAN_ANTHROPIC_LIST_URL = "https://open.bigmodel.cn/api/anthropic/v1/models";
const ZAI_CODING_LIST_URL = "https://api.z.ai/api/coding/paas/v4/models";
const ZAI_ANTHROPIC_LIST_URL = "https://api.z.ai/api/anthropic/v1/models";
const EXPIRED_ENVELOPE = { code: 401, msg: "登录状态已过期", success: false };

function createPlanPuller(file, routes, opts) {
  let cancelled = 0;
  const impl = async (url, o) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel: () => cancelled++ } };
    const hit = routes.find((r) => r.url === url);
    if (!hit) throw new Error("unexpected url " + url);
    return { ok: true, status: 200, json: async () => hit.body, body: null, authHeader: o.headers.Authorization };
  };
  const mp = M.createModelPuller({
    customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS,
    decryptValue: () => "plan-oauth-token",
    ...opts,
  });
  return { mp, impl };
}

test("plan source: listed when token decrypts, hidden when it does not", async () => {
  const file = tmpCfgPath();
  writeCfg(file, PLAN_CFG);
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const { mp } = createPlanPuller(file, []);
  const r = await mp.listProviders();
  assert.equal(r.ok, true);
  assert.equal(r.providers.length, 1);
  assert.equal(r.providers[0].id, PLAN_ID);
  assert.equal(r.providers[0].name, "BigModel Coding Plan");
  assert.equal(r.providers[0].baseUrl, "https://open.bigmodel.cn/api/anthropic");
  assert.deepEqual(r.providers[0].modelIds, ["GLM-5.3-FlashX", "GLM-5.3", "GLM-5.3-Flash"]);   // personalModelIds+modelOrder 合并口径

  const noTok = createPlanPuller(file, [], { decryptValue: () => null });
  assert.equal((await noTok.mp.listProviders()).providers.length, 0);
  assert.equal((await noTok.mp.fetchModels(PLAN_ID)).error, "provider not found");
});

/* 宿主 3.18.0 起凭据是 enc:v2（密钥在系统钥匙串或 managed secret）。注入的 decryptValue 只认
 * v1：当前 quota-client 对 v2 返回 null，尚未重启的旧闭包则把密文原样透传——两种形态下都要
 * 经 quota-client 统一入口解出明文，解不开时绝不把密文当 token 外发。 */
function v2Credential(plain, key, source) {
  const crypto = require("crypto");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  const keyId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
  return "enc:v2:" + source + ":" + keyId + ":" + [iv, c.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
}
function v2EnvCredential(plain, secret) {
  return v2Credential(plain, require("crypto").createHash("sha256").update(secret).digest(), "env");
}
function planPullerWithCreds(t, creds, decryptValue, env, cfg) {
  const file = tmpCfgPath();
  writeCfg(file, cfg || PLAN_CFG);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-v2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const credentialsPath = path.join(dir, "credentials.json");
  fs.writeFileSync(credentialsPath, JSON.stringify(creds));
  const requests = [], redirects = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath, decryptValue, env,   // 档位目录与本用例无关
    fetchImpl: async (url, o) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      requests.push({ url, auth: o && o.headers && o.headers.Authorization });
      redirects.push(o && o.redirect);
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "glm-5.3" }] }), body: null };
    },
  });
  t.after(() => mp.dispose());
  return { mp, requests, redirects, credentialsPath };
}
function planPullerWithCredential(t, credential, decryptValue, env) {
  return planPullerWithCreds(t, { "oauth:bigmodel:access_token": credential }, decryptValue, env);
}
const Q_FOR_PULLER = require(path.join(__dirname, "..", "quota-client.cjs"));
/* 上游分发器架构：注入闭包=quota-client 的 decryptValue（v2 经模块级 defaultDec 解，用例须先绑定）；
 * 「热换竞窗里的旧透传闭包」形态只可能出现在旧模块仍在内存的窗口——那时 v2 必须被 enc: 闸拦下。 */
const INJECTED_DECRYPT_GENERATIONS = {
  "dispatcher (quota-client decryptValue)": (enc) => Q_FOR_PULLER.decryptValue(enc, Q_FOR_PULLER.deriveCipherKey({})),
  "stale passthrough closure (hot-swap race)": (enc) => enc,
};
function bindDecryptCtx(opts) { Q_FOR_PULLER.setDefaultDecryptCtx(opts); }

test("plan source: enc:v2 credential is decrypted through the dispatcher and requests carry the plaintext token", async (t) => {
  const secret = "model-puller-secret-0123456789abcdef";
  t.after(() => bindDecryptCtx({ env: process.env }));
  const { mp, requests, redirects, credentialsPath } = planPullerWithCredential(t, v2EnvCredential("plan.v2.token", secret),
    INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"], { ZCODE_CREDENTIAL_SECRET: secret });
  bindDecryptCtx({ env: { ZCODE_CREDENTIAL_SECRET: secret }, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath) });
  await Q_FOR_PULLER.ensureDefaultV2Key();
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer plan.v2.token" }]);
  assert.deepEqual(redirects, ["error"], "套餐列表带凭据：不跟随重定向（行为锁，不只是结构锁）");
});

test("plan source: an enc:v2 credential that cannot be decrypted is not a token — ciphertext never leaves", async (t) => {
  const secret = "model-puller-secret-0123456789abcdef";
  t.after(() => bindDecryptCtx({ env: process.env }));
  const undecryptable = {
    "env entry without the managed secret": [v2EnvCredential("plan.v2.token", secret), {}],
    "env entry with a different secret": [v2EnvCredential("plan.v2.token", secret), { ZCODE_CREDENTIAL_SECRET: "another-secret-0123456789abcdef" }],
    "os entry outside the host process (no keyring)": [v2EnvCredential("plan.v2.token", secret).replace("enc:v2:env:", "enc:v2:os:"), {}],
    "unknown future generation": ["enc:v9:whatever", {}],
    "corrupt v1 ciphertext": ["enc:v1:not.valid.ciphertext", {}],
  };
  for (const [what, [credential, env]] of Object.entries(undecryptable)) {
    for (const [label, decryptValue] of Object.entries(INJECTED_DECRYPT_GENERATIONS)) {
      const { mp, requests, credentialsPath } = planPullerWithCredential(t, credential, decryptValue, env);
      bindDecryptCtx({ env, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath) });   // 分发器按本用例环境取钥：本组场景本就不该解出
      await Q_FOR_PULLER.ensureDefaultV2Key();
      assert.equal((await mp.listProviders()).providers.length, 0, what + " / " + label);
      assert.equal((await mp.fetchModels(PLAN_ID)).error, "provider not found", what + " / " + label);
      assert.deepEqual(requests, [], what + " / " + label);
    }
  }
});

test("plan source: enc:v2:os credential — the first list starts the keyring read, afterwards the plan source pulls with the plaintext token", { skip: KEYRING_FIXTURE_SKIP }, async (t) => {
  /* 生产路径：不注入钥匙串句柄，经宿主资源目录解析宿主自带的 @napi-rs/keyring（这里用假目录顶替） */
  const crypto = require("crypto");
  const osKey = crypto.randomBytes(32);
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-host-"));
  const pkg = path.join(resources, "app.asar", "node_modules", "@napi-rs", "keyring");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(resources, "app.asar", "package.json"), "{}");
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@napi-rs/keyring", main: "index.js" }));
  fs.writeFileSync(path.join(pkg, "index.js"),
    "exports.AsyncEntry = class { async getPassword() { return " + JSON.stringify(osKey.toString("base64url")) + "; } };\n");
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true, writable: true });
  t.after(() => { delete process.resourcesPath; fs.rmSync(resources, { recursive: true, force: true }); bindDecryptCtx({ env: process.env }); });

  const { mp, requests, credentialsPath } = planPullerWithCredential(t, v2Credential("plan.os.token", osKey, "os"),
    INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"], {});
  bindDecryptCtx({ env: {}, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath), resourcesDir: resources });
  assert.equal((await mp.listProviders()).providers.length, 0);   // 密钥还没进缓存：这次列表不含套餐源，但已触发读取
  assert.deepEqual(requests, []);
  await Q_FOR_PULLER.ensureDefaultV2Key();
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer plan.os.token" }]);
});

/* ---------- 新式登录态键回退（issue #393）：planTokenOf 与额度链同走 hostCredDecrypt 单一实现 ---------- */
const LINKED_JSON = JSON.stringify({ userId: "u1", customerId: "c1", accessToken: "plan.alt.token" });
const BIGMODEL_MODELS_REQ = { url: PLAN_CODING_LIST_URL, auth: "Bearer plan.alt.token" };

test("plan source: 新式登录态（仅 linked_bigmodel）回退解 JSON 取 accessToken", async (t) => {
  /* stub 按信封区分结果：证明取的确实是回退信封，且 token 来自 JSON 字段而非信封本体 */
  const { mp, requests } = planPullerWithCreds(t, { "oauth:linked_bigmodel": LINKED_JSON },
    (enc) => (enc === LINKED_JSON ? LINKED_JSON : "WRONG-ENVELOPE"));
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests, [BIGMODEL_MODELS_REQ]);
});

test("plan source: linked_bigmodel 走 enc:v2:env（真实分发器）解 JSON 取 accessToken", async (t) => {
  const secret = "model-puller-secret-0123456789abcdef";
  t.after(() => bindDecryptCtx({ env: process.env }));
  const { mp, requests, credentialsPath } = planPullerWithCreds(t,
    { "oauth:linked_bigmodel": v2EnvCredential(LINKED_JSON, secret) },
    INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"], { ZCODE_CREDENTIAL_SECRET: secret });
  bindDecryptCtx({ env: { ZCODE_CREDENTIAL_SECRET: secret }, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath) });
  await Q_FOR_PULLER.ensureDefaultV2Key();
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests, [BIGMODEL_MODELS_REQ]);
});

test("plan source: 新旧键并存时旧键优先，行为不变", async (t) => {
  const { mp, requests } = planPullerWithCreds(t,
    { "oauth:bigmodel:access_token": "enc:flat", "oauth:linked_bigmodel": LINKED_JSON },
    (enc) => (enc === "enc:flat" ? "plan.old.token" : "SHOULD-NOT-BE-USED"));
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer plan.old.token" }]);
});

test("plan source: 回退信封取不出可用 token 按未配置降级，零请求不外发密文", async (t) => {
  const cases = [
    ["payload 缺 accessToken 字段", { "oauth:linked_bigmodel": '{"userId":"u1","customerId":"c1"}' }, (enc) => enc],
    ["解密结果非 JSON", { "oauth:linked_bigmodel": "enc:v9:whatever" }, () => "garbage-not-json"],
    ["未知代际经真实分发器解密失败", { "oauth:linked_bigmodel": "enc:v9:whatever" }, INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"]],
  ];
  for (const [what, creds, dv] of cases) {
    const { mp, requests } = planPullerWithCreds(t, creds, dv);
    assert.equal((await mp.listProviders()).providers.length, 0, what);
    assert.equal((await mp.fetchModels(PLAN_ID)).error, "provider not found", what);
    assert.deepEqual(requests, [], what);
  }
});

test("plan source: zai 家族 oauth:zai_cn:access_token 回退同构", async (t) => {
  const zaiId = "account:zai-individual-coding-plan";
  const zaiCfg = { config: { providerConfigRules: { providerRules: [{ providerId: zaiId, config: { personalModelIds: ["GLM-5.3"], modelOrder: ["GLM-5.3"] } }] } } };
  const { mp, requests } = planPullerWithCreds(t, { "oauth:zai_cn:access_token": "zai.cn.alt.tok" }, (enc) => enc, {}, zaiCfg);
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(zaiId)).ok, true);
  assert.deepEqual(requests, [{ url: ZAI_CODING_LIST_URL, auth: "Bearer zai.cn.alt.tok" }]);
});

test("plan source: 热换竞窗旧 quota-client 无 hostCredDecrypt 导出——回退旧平铺键直读，联动热换后自愈", async (t) => {
  const qPath = require.resolve(path.join(__dirname, "..", "quota-client.cjs"));
  const realEntry = require.cache[qPath];
  require.cache[qPath] = { id: qPath, filename: qPath, loaded: true, exports: {} };   // 旧代生：hostCredDecrypt/v2KeyRetryNow 均缺席
  t.after(() => { require.cache[qPath] = realEntry; });
  const flat = planPullerWithCreds(t, { "oauth:bigmodel:access_token": "enc:flat" }, () => "plan.old.token");
  assert.equal((await flat.mp.listProviders()).providers.length, 1, "旧平铺键路径不受影响");
  const alt = planPullerWithCreds(t, { "oauth:linked_bigmodel": LINKED_JSON }, () => LINKED_JSON);
  assert.equal((await alt.mp.listProviders()).providers.length, 0, "新式键取不到（旧代行为，等联动热换自愈）");
  assert.deepEqual(alt.requests, []);
  require.cache[qPath] = realEntry;   // 模拟联动热换：真模块归位（planTokenOf 每次调用现取 require）
  const healed = planPullerWithCreds(t, { "oauth:linked_bigmodel": LINKED_JSON }, () => LINKED_JSON);
  assert.equal((await healed.mp.listProviders()).providers.length, 1, "联动热换后同一实现生效（自愈半边）");
});

test("plan source: fetches the coding-plan models endpoint with oauth bearer and normalizes case", async () => {
  const file = tmpCfgPath();
  writeCfg(file, PLAN_CFG);
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  let seenAuth = "";
  const routes = [{
    url: PLAN_CODING_LIST_URL,
    get body() {
      return { data: [{ id: "glm-5.3-flashx" }, { id: "glm-4.7" }, { id: "glm-5.2" }, { id: "glm-5.4" }, { id: "glm-5.3-flashx-legal" }] };
    },
  }];
  const { mp } = createPlanPuller(file, routes);
  const origImpl = (await (async () => null)()) ;
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  /* 小写端点 → 宿主官方规范大小写，排序去重；GLM-5.4 / GLM-5.3-FlashX-Legal 是端点新出现而宿主
   * 规范表没有的条目（拼写取厂商 display_name），不补表就会以小写写入、与宿主内置的 GLM-5.4
   * 成两套写法 */
  assert.deepEqual(r.models, ["GLM-4.7", "GLM-5.2", "GLM-5.3-FlashX", "GLM-5.3-FlashX-Legal", "GLM-5.4"]);
  assert.equal(r.metaById["GLM-5.3-FlashX"], undefined);   // 套餐无元数据，纯 id 追加

  const r2 = await mp.applyModels(PLAN_ID, ["GLM-5.3-FlashX", "glm-4.7", "glm-5.4"]);
  assert.deepEqual(r2, { ok: true, added: 2 });   // FlashX 归一后命中已配置项；glm-4.7→GLM-4.7、glm-5.4→GLM-5.4 新增
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = after.config.providerConfigRules.providerRules[0].config;
  assert.ok(rule.personalModelIds.includes("GLM-4.7"));
  assert.ok(rule.personalModelIds.includes("GLM-5.4"));
  assert.ok(!rule.personalModelIds.includes("glm-4.7"));   // 不写小写重复项
  assert.ok(!rule.personalModelIds.includes("glm-5.4"));
});

/* ---------- 套餐模型列表候选链----------
 * 2026-11-24 实测：Anthropic 形态列表端点对 OAuth 登录令牌回 HTTP 200 + 错误信封
 * {"code":401,"msg":"登录状态已过期","success":false}；旧实现单端点且只看 res.ok，把信封当
 * 空列表报「no models in response」。同令牌打 OpenAI 形态 Coding Plan 列表正常出列表。 */

/* 候选链夹具：按 URL 分派响应（status=非 2xx、throws=读体抛错、timeout=超时异常、text=文本体、
 * byAuth=再按 Authorization 头分派），记录请求序。可选项：o.cfg 覆盖 provider_config；o.catalog 打开
 * 目录请求（MODELS_DEV_TEST_URL，不带凭据）。 */
function planListPuller(t, byUrl, opts) {
  const o = opts || {};
  const file = tmpCfgPath();
  writeCfg(file, o.cfg || PLAN_CFG);
  /* o.entryKey / o.entryId：与 provider_config.json 并置的 v2 config.json 宿主 builtin 条目明文 key（宿主对话同款） */
  let configPath = "";
  if (o.entryKey !== undefined) {
    const entry = { enabled: o.entryDisabled ? false : true, options: { apiKey: o.entryKey } };
    configPath = path.join(path.dirname(file), "config.json");
    fs.writeFileSync(configPath, JSON.stringify({ provider: { [o.entryId || "builtin:bigmodel-coding-plan"]: entry } }));
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-planlist-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const credentialsPath = path.join(dir, "credentials.json");
  fs.writeFileSync(credentialsPath, JSON.stringify(o.creds || { "oauth:bigmodel:access_token": "enc:xxx" }));
  const requests = [], cancels = [];   // cancels：非 2xx 响应体被显式取消的 URL（undici 连接卫生）
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: o.catalog ? MODELS_DEV_TEST_URL : "", modelsDevApiUrl: "", credentialsPath,
    decryptValue: o.decryptValue || (() => "plan-oauth-token"),
    fetchImpl: async (url, init) => {
      const auth = init.headers.Authorization;
      requests.push({ url, auth, redirect: init.redirect });
      const route = byUrl[url];
      const hit = route && route.byAuth ? route.byAuth[auth] : route;
      if (!hit) throw new Error("unexpected url " + url);
      if (hit.timeout) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
      if (hit.status && hit.status !== 200) return { ok: false, status: hit.status, body: { cancel() { cancels.push(url); } } };
      if (hit.text !== undefined) return { ok: true, status: 200, text: async () => hit.text, body: null };   // 文本体（GLr 换发响应）
      return { ok: true, status: 200, json: async () => { if (hit.throws) throw new SyntaxError("Unexpected token <"); return hit.body; }, body: null };
    },
  });
  t.after(() => mp.dispose());
  return { mp, requests, cancels, file, configPath };
}
const urls = (requests) => requests.map((q) => q.url);

test("plan list: primary coding-plan endpoint answers in place — one request, legacy endpoint untouched", async (t) => {
  const { mp, requests } = planListPuller(t, {
    [PLAN_CODING_LIST_URL]: { body: { object: "list", data: [
      { id: "glm-5.3", object: "model", created: 1786636800, owned_by: "z-ai" },
      { id: "glm-5.4", object: "model", created: 1795406400, owned_by: "z-ai" },
    ] } },
    [PLAN_ANTHROPIC_LIST_URL]: { body: EXPIRED_ENVELOPE },
  });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["GLM-5.3", "GLM-5.4"]);
  assert.equal(r.via, PLAN_CODING_LIST_URL);
  assert.deepEqual(urls(requests), [PLAN_CODING_LIST_URL]);
});

test("plan list: reported symptom — an HTTP 200 error envelope is a candidate failure, never an empty list", async (t) => {
  const { mp, requests } = planListPuller(t, {
    [PLAN_CODING_LIST_URL]: { body: EXPIRED_ENVELOPE },
    [PLAN_ANTHROPIC_LIST_URL]: { body: EXPIRED_ENVELOPE },
  });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, false);
  assert.equal(r.error, "HTTP 401");
  assert.deepEqual(urls(requests), [PLAN_CODING_LIST_URL, PLAN_ANTHROPIC_LIST_URL]);
});

test("plan list: every primary failure shape falls through to the legacy candidate", async (t) => {
  const anthropicList = { data: [{ created_at: "2026-08-14T00:00:00Z", display_name: "GLM-5.3-FlashX", id: "glm-5.3-flashx", type: "model" }],
    firstId: "glm-5.3-flashx", hasMore: false, lastId: "glm-5.3-flashx" };   // GLr 凭据下 Anthropic 端点的真实形状
  const shapes = [
    ["non-2xx", { status: 404 }],
    ["HTTP 200 error envelope", { body: EXPIRED_ENVELOPE }],
    ["object without a list array", { body: { foo: 1 } }],
    ["empty list", { body: { data: [] } }],
    ["unparseable payload", { throws: true }],
    ["timeout", { timeout: true }],
  ];
  for (const [what, primary] of shapes) {
    const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: primary, [PLAN_ANTHROPIC_LIST_URL]: { body: anthropicList } });
    const r = await mp.fetchModels(PLAN_ID);
    assert.equal(r.ok, true, what);
    assert.deepEqual(r.models, ["GLM-5.3-FlashX"], what);
    assert.equal(r.via, PLAN_ANTHROPIC_LIST_URL, what);
    assert.deepEqual(urls(requests), [PLAN_CODING_LIST_URL, PLAN_ANTHROPIC_LIST_URL], what + "：先首选后次候选，各一次");
  }
});

test("plan list: reports the last candidate's reason when every candidate fails", async (t) => {
  const cases = [
    ["非 2xx 后接错误信封", { status: 500 }, { body: EXPIRED_ENVELOPE }, "HTTP 401"],
    ["两个非 2xx", { status: 500 }, { status: 429 }, "HTTP 429"],
    ["信封 code 非 HTTP 语义（z.ai 形态）", { body: { code: 1001, msg: "Authentication parameter not received in Header", success: false } },
      { body: { code: 1001, success: false } }, "upstream error 1001"],
    ["信封无合法 code", { body: { success: false } }, { body: { success: false, code: "abc" } }, "upstream error"],
    ["候选全超时", { timeout: true }, { timeout: true }, "timeout"],
    ["候选全空列表", { body: { data: [] } }, { body: [] }, "no models in response"],
    /* 首选空列表后次候选的任何真实失败原因都必须保留（review MAJOR：残留的空列表曾把原因盖成 no models） */
    ["首选空列表 + 次候选错误信封", { body: { data: [] } }, { body: EXPIRED_ENVELOPE }, "HTTP 401"],
    ["首选空列表 + 次候选非 2xx", { body: { data: [] } }, { status: 401 }, "HTTP 401"],
    ["首选空列表 + 次候选读体抛错", { body: { data: [] } }, { throws: true }, "request failed"],
    ["顶层数组为空 + 次候选超时", { body: [] }, { timeout: true }, "timeout"],
  ];
  for (const [what, primary, legacy, expected] of cases) {
    const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: primary, [PLAN_ANTHROPIC_LIST_URL]: legacy });
    const r = await mp.fetchModels(PLAN_ID);
    assert.equal(r.ok, false, what);
    assert.equal(r.error, expected, what);
    assert.equal(requests.length, 2, what + "：两个候选都试过");
  }
});

test("plan list: every candidate carries the bearer token and never follows redirects", async (t) => {
  const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { status: 404 }, [PLAN_ANTHROPIC_LIST_URL]: { body: EXPIRED_ENVELOPE } });
  await mp.fetchModels(PLAN_ID);
  assert.deepEqual(requests, [
    { url: PLAN_CODING_LIST_URL, auth: "Bearer plan-oauth-token", redirect: "error" },
    { url: PLAN_ANTHROPIC_LIST_URL, auth: "Bearer plan-oauth-token", redirect: "error" },
  ]);
});

test("plan list: a non-empty list whose ids are all rejected reports the legacy reason", async (t) => {
  const { mp } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "x".repeat(400) }, { foo: 1 }, " "] } } });
  assert.deepEqual(await mp.fetchModels(PLAN_ID), { ok: false, error: "no models in response" });
});

test("plan list: non-2xx candidate bodies are cancelled, not left to pool-leak", async (t) => {
  const { mp, cancels } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { status: 404 }, [PLAN_ANTHROPIC_LIST_URL]: { status: 500 } });
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, false);
  assert.deepEqual(cancels, [PLAN_CODING_LIST_URL, PLAN_ANTHROPIC_LIST_URL]);
});

test("plan list: ids that differ only by case collapse to one canonical entry", async (t) => {
  const { mp } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3" }, { id: "GLM-5.3" }, { id: "glm-5.4" }] } } });
  assert.deepEqual((await mp.fetchModels(PLAN_ID)).models, ["GLM-5.3", "GLM-5.4"]);
});

/* 2026-12-29 起取凭据多一拍 await（条目 key → GLr → OAuth）：dispose 落在首候选发出之前，
 * 连首候选也不带凭据出门。此前锁的是「首候选已发出、次候选不发」，现在防线更收紧为零请求；
 * 取凭据之后的 disposed 复检还挡住不带凭据的目录请求（夹具打开目录，修复前它会出门一次）。 */
test("plan list: a disposed instance sends no candidate and no catalog request at all", async (t) => {
  const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: EXPIRED_ENVELOPE }, [PLAN_ANTHROPIC_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } } }, { catalog: true });
  const pending = mp.fetchModels(PLAN_ID);
  mp.dispose();
  assert.equal((await pending).ok, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(urls(requests), []);
});

/* ---------- 套餐列表凭据序（2026-12-29 现场）----------
 * 宿主 4.x 把刷新后的登录态写新式键、旧平铺键停更；旧 OAuth 令牌被列表端点判「登录状态已过期」
 * → 拉列表恒 HTTP 401（两端点实测：假令牌回业务码 1000「身份验证失败」，过期令牌回 401）。
 * 同机 v2 config.json 的 builtin 条目 key（宿主对话同款）打同两端点实测 200。
 * 列表链此前只认 OAuth；现在 bigmodel 个人源与探测链同序：条目 key → GLr 换发 → OAuth。
 * 可拉取门控不变（仍由 OAuth 登录态判定），团队源与 zai 家族照旧 OAuth。
 * 一轮里任一端点以鉴权拒绝、且整条端点链没拉到列表时回到 OAuth 再跑一轮：凡基线（仅 OAuth）能拉到的
 * 场景都能拉到；超时/网络/空列表自己不触发换凭据。 */
const LIST_ENTRY_KEY = "id.entrykey0123456789abcdef.secret01";   // 项目 key 形状 id.secret
const PLAN_TEAM_ID = "account:bigmodel-team-coding-plan";
const PLAN_START_ID = "account:bigmodel-start-plan";
const GLR_LIST_LOC_KEY = "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel", "74117772185376524", null, 1, "non-team"]));
const GLR_LIST_LOC_JSON = JSON.stringify({ organizationId: "org-9", projectId: "proj-8", apiKeyId: "key-7" });
const GLR_LIST_EXCHANGE_URL = "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-7/access_tokens";
const glrLocDecrypt = (enc) => (enc === "enc:loc-1" ? GLR_LIST_LOC_JSON : "plan-oauth-token");   // 只带 location 的凭据文件：其余信封都解成旧键 OAuth
const GLR_ALT_CREDS = { "oauth:bigmodel:access_token": "enc:old", "oauth:linked_bigmodel": "enc:linked", [GLR_LIST_LOC_KEY]: "enc:loc-1" };   // 宿主 4.x：旧平铺键在场但已判死，新式键才是活令牌
const glrAltDecrypt = (enc) => (enc === "enc:loc-1" ? GLR_LIST_LOC_JSON : enc === "enc:linked" ? JSON.stringify({ userId: "u-1", customerId: "c-1", accessToken: "alt-oauth-token" }) : "plan-oauth-token");

test("plan list: bigmodel individual rides the v2 entry key first — an expired OAuth token no longer decides the outcome", async (t) => {
  const { mp, requests } = planListPuller(t, {
    [PLAN_CODING_LIST_URL]: { body: { object: "list", data: [{ id: "glm-5.3" }, { id: "glm-5.4" }] } },
    [PLAN_ANTHROPIC_LIST_URL]: { body: EXPIRED_ENVELOPE },
  }, { entryKey: LIST_ENTRY_KEY });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["GLM-5.3", "GLM-5.4"]);
  /* 一次、带条目 key、不跟随重定向：OAuth 令牌不出场，也不先吃一次 401 再换 */
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer " + LIST_ENTRY_KEY, redirect: "error" }]);
});

test("plan list: an enc: ciphertext or disabled v2 entry is not a credential — the list still falls back to OAuth", async (t) => {
  const cases = [["enc: ciphertext entry key", { entryKey: "enc:v2:env:k:c" }], ["explicitly disabled entry", { entryKey: LIST_ENTRY_KEY, entryDisabled: true }]];
  for (const [what, opts] of cases) {
    const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } } }, opts);
    assert.equal((await mp.fetchModels(PLAN_ID)).ok, true, what);
    assert.deepEqual(requests.map((q) => q.auth), ["Bearer plan-oauth-token"], what + "：密文/禁用条目绝不外发");
  }
});

test("plan list: the team plan never rides the personal entry key or GLr location (issue #442) — it keeps the OAuth token", async (t) => {
  const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } } },
    { entryKey: LIST_ENTRY_KEY, creds: { "oauth:bigmodel:access_token": "enc:xxx", [GLR_LIST_LOC_KEY]: "enc:loc-1" }, decryptValue: glrLocDecrypt });
  assert.equal((await mp.fetchModels(PLAN_TEAM_ID)).ok, true);
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer plan-oauth-token", redirect: "error" }]);   // 零换发、零条目 key
});

test("plan list: the zai family keeps the OAuth token even when its own v2 entry key is on disk (its other credentials are unverified)", async (t) => {
  const { mp, requests, configPath } = planListPuller(t, { [ZAI_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } } },
    { entryKey: LIST_ENTRY_KEY, entryId: "builtin:zai-coding-plan", creds: { "oauth:zai:access_token": "enc:xxx" } });
  /* 负向用例自检夹具前提：条目确实写在 zai 键下，否则「不吃条目 key」是空转 */
  assert.ok(fs.existsSync(configPath), "夹具前提：config.json 已落盘");
  assert.ok(JSON.parse(fs.readFileSync(configPath, "utf8")).provider["builtin:zai-coding-plan"].options.apiKey === LIST_ENTRY_KEY, "夹具前提：zai 条目 key 已落盘");
  assert.equal((await mp.fetchModels("account:zai-individual-coding-plan")).ok, true);
  assert.deepEqual(requests, [{ url: ZAI_CODING_LIST_URL, auth: "Bearer plan-oauth-token", redirect: "error" }]);   // 新序只属 bigmodel 个人源
});

test("plan list: without a v2 entry key the bigmodel individual list rides the GLr-exchanged token", async (t) => {
  const { mp, requests } = planListPuller(t, {
    [GLR_LIST_EXCHANGE_URL]: { text: JSON.stringify({ code: 200, data: { enabled: true, accessToken: "glr-tok-1" } }) },
    [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3-flashx" }] } },
  }, { creds: { "oauth:bigmodel:access_token": "enc:xxx", [GLR_LIST_LOC_KEY]: "enc:loc-1" }, decryptValue: glrLocDecrypt });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["GLM-5.3-FlashX"]);
  assert.deepEqual(requests, [
    { url: GLR_LIST_EXCHANGE_URL, auth: "Bearer plan-oauth-token", redirect: "error" },   // 换发：OAuth 只发 bigmodel.cn 本域
    { url: PLAN_CODING_LIST_URL, auth: "Bearer glr-tok-1", redirect: "error" },           // 列表：换发 token，10 分钟 memo
  ]);
});

test("plan list: the entry key outranks the GLr location — start-plan (same family, non-team) rides the same order with zero exchange", async (t) => {
  const { mp, requests } = planListPuller(t, { [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } } },
    { entryKey: LIST_ENTRY_KEY, creds: { "oauth:bigmodel:access_token": "enc:xxx", [GLR_LIST_LOC_KEY]: "enc:loc-1" }, decryptValue: glrLocDecrypt });
  const r = await mp.fetchModels(PLAN_START_ID);
  assert.equal(r.ok, true);
  /* 条目 key 在就不换发（location 同时在盘）：个人两档同序，与探测链一致 */
  assert.deepEqual(requests, [{ url: PLAN_CODING_LIST_URL, auth: "Bearer " + LIST_ENTRY_KEY, redirect: "error" }]);
});

test("plan list: both candidates of one attempt carry the same credential, and a non-auth failure never triggers the OAuth retry", async (t) => {
  const fallsThrough = planListPuller(t, { [PLAN_CODING_LIST_URL]: { status: 500 }, [PLAN_ANTHROPIC_LIST_URL]: { body: { data: [{ id: "glm-5.3-flashx" }] } } }, { entryKey: LIST_ENTRY_KEY });
  const r = await fallsThrough.mp.fetchModels(PLAN_ID);
  assert.deepEqual([r.ok, r.via], [true, PLAN_ANTHROPIC_LIST_URL]);
  assert.deepEqual(fallsThrough.requests.map((q) => q.auth), ["Bearer " + LIST_ENTRY_KEY, "Bearer " + LIST_ENTRY_KEY]);   // 次候选仍是条目 key：整条端点链同一凭据

  const allDown = planListPuller(t, { [PLAN_CODING_LIST_URL]: { status: 500 }, [PLAN_ANTHROPIC_LIST_URL]: { status: 500 } }, { entryKey: LIST_ENTRY_KEY });
  const r2 = await allDown.mp.fetchModels(PLAN_ID);
  assert.deepEqual([r2.ok, r2.error], [false, "HTTP 500"]);
  assert.deepEqual(allDown.requests.map((q) => q.auth), ["Bearer " + LIST_ENTRY_KEY, "Bearer " + LIST_ENTRY_KEY]);   // 500 不是鉴权拒绝：不换 OAuth 再试

  const badRequest = planListPuller(t, { [PLAN_CODING_LIST_URL]: { status: 400 }, [PLAN_ANTHROPIC_LIST_URL]: { status: 400 } }, { entryKey: LIST_ENTRY_KEY });
  const r3 = await badRequest.mp.fetchModels(PLAN_ID);
  assert.deepEqual([r3.ok, r3.error], [false, "HTTP 400"]);
  assert.deepEqual(badRequest.requests.map((q) => q.auth), ["Bearer " + LIST_ENTRY_KEY, "Bearer " + LIST_ENTRY_KEY]);   // 400 同样不是：鉴权信号只有 401/403
});

test("plan list: an entry key rejected with auth errors falls back to the OAuth token — any list the baseline could reach stays reachable", async (t) => {
  const E = "Bearer " + LIST_ENTRY_KEY, O = "Bearer plan-oauth-token", C = PLAN_CODING_LIST_URL, A = PLAN_ANTHROPIC_LIST_URL;
  const list = { body: { data: [{ id: "glm-5.3" }] } };
  const http = (status) => ({ status }), env = (code) => ({ body: { code, msg: "x", success: false } });
  /* 每个鉴权信号一行、两端点只用该信号：任一成员被改坏都能单独变红 */
  const signals = [
    ["HTTP 401", http(401)], ["HTTP 403", http(403)],
    ["HTTP 200 + 信封 401（线上记录的真实形状）", env(401)], ["HTTP 200 + 信封 403", env(403)],
    ["HTTP 200 + 信封 1000（身份验证失败）", env(1000)], ["HTTP 200 + 信封 1001（未收到 Authorization）", env(1001)],
    ["HTTP 200 + 信封数字串 \"401\"（与 planEnvelopeError 同口径）", env("401")],
    ["HTTP 200 + 六位数字串 \"000401\"（解析上界，仍是 401）", env("000401")],
  ];
  for (const [what, signal] of signals) {
    const { mp, requests } = planListPuller(t, { [C]: { byAuth: { [E]: signal, [O]: list } }, [A]: { byAuth: { [E]: signal } } }, { entryKey: LIST_ENTRY_KEY });
    const r = await mp.fetchModels(PLAN_ID);
    assert.deepEqual({ ok: r.ok, via: r.via, error: r.error }, { ok: true, via: C, error: undefined }, what);
    assert.deepEqual(requests.map((q) => [q.url, q.auth]), [[C, E], [A, E], [C, O]], what);   // 条目 key 跑完整条端点链被拒 → OAuth 从首选端点重跑
  }
  /* 标志在一轮内粘滞：另一端点的非鉴权失败（HTTP 错误、超时、其它业务码信封、空列表）都不影响「换凭据」的判断 */
  const sticky = [
    ["HTTP 401 后次候选 500", http(401), { [A]: { byAuth: { [E]: http(500) } } }],
    ["信封 401 后次候选超时", env(401), { [A]: { byAuth: { [E]: { timeout: true } } } }],
    ["信封 401 后次候选其它业务码信封（1113 余额不足）", env(401), { [A]: { byAuth: { [E]: env(1113) } } }],
    ["HTTP 403 后次候选空列表", http(403), { [A]: { byAuth: { [E]: { body: { data: [] } } } } }],
  ];
  for (const [what, head, tail] of sticky) {
    const { mp, requests } = planListPuller(t, Object.assign({ [C]: { byAuth: { [E]: head, [O]: list } } }, tail), { entryKey: LIST_ENTRY_KEY });
    const r = await mp.fetchModels(PLAN_ID);
    assert.deepEqual({ ok: r.ok, via: r.via, error: r.error }, { ok: true, via: C, error: undefined }, what);
    assert.deepEqual(requests.map((q) => [q.url, q.auth]), [[C, E], [A, E], [C, O]], what);
  }
  /* 首选被拒但次候选认了同一凭据：就此止步，不再换凭据 */
  const kept = planListPuller(t, { [C]: { byAuth: { [E]: http(401) } }, [A]: { byAuth: { [E]: list } } }, { entryKey: LIST_ENTRY_KEY });
  const keptR = await kept.mp.fetchModels(PLAN_ID);
  assert.deepEqual({ ok: keptR.ok, via: keptR.via, error: keptR.error }, { ok: true, via: A, error: undefined });
  assert.deepEqual(kept.requests.map((q) => [q.url, q.auth]), [[C, E], [A, E]]);
  /* OAuth 也被拒：报 OAuth 那一轮的最后一错（基线口径） */
  const both = planListPuller(t, { [C]: { byAuth: { [E]: http(401), [O]: http(401) } }, [A]: { byAuth: { [E]: env(401), [O]: env(401) } } }, { entryKey: LIST_ENTRY_KEY });
  const bothR = await both.mp.fetchModels(PLAN_ID);
  assert.deepEqual({ ok: bothR.ok, via: bothR.via, error: bothR.error }, { ok: false, via: undefined, error: "HTTP 401" });
  assert.deepEqual(both.requests.map((q) => [q.url, q.auth]), [[C, E], [A, E], [C, O], [A, O]]);
});

test("plan list: only a well-formed auth code triggers the OAuth retry — odd code shapes and other business codes are just candidate failures", async (t) => {
  const E = "Bearer " + LIST_ENTRY_KEY, C = PLAN_CODING_LIST_URL, A = PLAN_ANTHROPIC_LIST_URL;
  for (const code of [" 401", "401.0", "4.01e2", "0x191", "+1001", "1e3", "0000401", 401.5, [401], [1000], null, 1113]) {
    const shape = { body: { code, msg: "x", success: false } };
    const { mp, requests } = planListPuller(t, { [C]: { byAuth: { [E]: shape } }, [A]: { byAuth: { [E]: shape } } }, { entryKey: LIST_ENTRY_KEY });
    const r = await mp.fetchModels(PLAN_ID);
    assert.equal(r.ok, false, String(code) + "：不是鉴权信号，不该拉到");
    assert.deepEqual(requests.map((q) => q.auth), [E, E], JSON.stringify(code) + "：怪形状或其它业务码不换凭据");
  }
});

test("plan list: when the exchange had to switch to the alt key, the retry rides that live OAuth token — not the legacy one the exchange just rejected", async (t) => {
  const G = "Bearer glr-tok-alt", ALT = "Bearer alt-oauth-token", OLD = "Bearer plan-oauth-token", C = PLAN_CODING_LIST_URL, A = PLAN_ANTHROPIC_LIST_URL;
  const { mp, requests } = planListPuller(t, {
    [GLR_LIST_EXCHANGE_URL]: { byAuth: {
      [OLD]: { text: JSON.stringify({ code: 401, msg: "令牌已过期或验证不正确", success: false }) },
      [ALT]: { text: JSON.stringify({ code: 200, data: { enabled: true, accessToken: "glr-tok-alt" } }) },
    } },
    [C]: { byAuth: { [G]: { status: 401 }, [OLD]: { status: 401 }, [ALT]: { body: { data: [{ id: "glm-5.3" }] } } } },
    [A]: { byAuth: { [G]: { body: EXPIRED_ENVELOPE } } },
  }, { creds: GLR_ALT_CREDS, decryptValue: glrAltDecrypt });
  const r = await mp.fetchModels(PLAN_ID);
  assert.deepEqual({ ok: r.ok, via: r.via, error: r.error }, { ok: true, via: C, error: undefined });
  /* 旧键换发被拒 → 新式键换发成功 → 换发 token 两端点被拒 → 回退到 await 之后重取的 OAuth（新式键，活的；旧键已被判死） */
  assert.deepEqual(requests.map((q) => q.auth), [OLD, ALT, G, G, ALT]);
});

test("plan list: the retry re-reads OAuth by the instance's key preference — a live legacy key is used even when a linked key exists", async (t) => {
  const E = "Bearer " + LIST_ENTRY_KEY, OLD = "Bearer plan-oauth-token", ALT = "Bearer alt-oauth-token", C = PLAN_CODING_LIST_URL, A = PLAN_ANTHROPIC_LIST_URL;
  const { mp, requests } = planListPuller(t, { [C]: { byAuth: { [E]: { status: 401 }, [OLD]: { body: { data: [{ id: "glm-5.3" }] } }, [ALT]: { status: 401 } } }, [A]: { byAuth: { [E]: { body: EXPIRED_ENVELOPE } } } },
    { entryKey: LIST_ENTRY_KEY, creds: GLR_ALT_CREDS, decryptValue: glrAltDecrypt });   // 条目 key 在：不换发，键偏好不翻转，旧键仍优先
  const r = await mp.fetchModels(PLAN_ID);
  assert.deepEqual({ ok: r.ok, via: r.via, error: r.error }, { ok: true, via: C, error: undefined });
  assert.deepEqual(requests.map((q) => [q.url, q.auth]), [[C, E], [A, E], [C, OLD]]);   // 按偏好取到旧键；不强制新式键优先（那把在这里是死的）
});

test("plan list: when the re-read OAuth comes back empty the retry is skipped — the pre-await snapshot is never put back", async (t) => {
  const E = "Bearer " + LIST_ENTRY_KEY, O = "Bearer plan-oauth-token", C = PLAN_CODING_LIST_URL, A = PLAN_ANTHROPIC_LIST_URL;
  let reads = 0;
  const { mp, requests } = planListPuller(t, { [C]: { byAuth: { [E]: { status: 401 }, [O]: { body: { data: [{ id: "glm-5.3" }] } } } }, [A]: { byAuth: { [E]: { body: EXPIRED_ENVELOPE } } } },
    { entryKey: LIST_ENTRY_KEY, decryptValue: () => (++reads >= 2 ? "" : "plan-oauth-token") });   // 第 1 次是可拉取门控；第 2 次是回退凭据的重取，从这次起返回空
  const r = await mp.fetchModels(PLAN_ID);
  assert.deepEqual({ ok: r.ok, via: r.via, error: r.error }, { ok: false, via: undefined, error: "HTTP 401" });
  assert.ok(reads >= 3, "夹具前提：重取确实发生过（门控、重取、指纹各读一次；不重取只有两次）");
  assert.deepEqual(requests.map((q) => q.auth), [E, E]);   // 重取为空：不回退，也不把 await 之前的旧键放回
});

test("plan list: when the GLr exchange rejects the legacy token and mints on the alt key, the pulled meta still lands on apply (fingerprint taken after the await)", async (t) => {
  const cfg = { config: Object.assign({}, PLAN_CFG.config, { modelConfigRules: { manualProviderModelRules: [], providerModelRules: [] } }) };   // 空的模型规则表：新模型走「无兄弟模板」最小骨架 + 拉取缓存的元数据
  const { mp, requests, file } = planListPuller(t, {
    [GLR_LIST_EXCHANGE_URL]: { byAuth: {
      "Bearer plan-oauth-token": { text: JSON.stringify({ code: 401, msg: "令牌已过期或验证不正确", success: false }) },
      "Bearer alt-oauth-token": { text: JSON.stringify({ code: 200, data: { enabled: true, accessToken: "glr-tok-alt" } }) },
    } },
    [PLAN_CODING_LIST_URL]: { body: { data: [{ id: "glm-4.7" }] } },
    [MODELS_DEV_TEST_URL]: { body: { "glm/glm-4.7": { id: "glm-4.7", modalities: { input: ["text", "image"], output: ["text"] }, tool_call: true } } },
  }, { cfg, catalog: true, creds: GLR_ALT_CREDS, decryptValue: glrAltDecrypt });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  /* 旧键换发被拒 → 新式键换发成功（键偏好随之翻转）→ 目录不带凭据 → 列表用换发 token */
  assert.deepEqual(requests.map((q) => q.auth), ["Bearer plan-oauth-token", "Bearer alt-oauth-token", undefined, "Bearer glr-tok-alt"]);
  const applied = await mp.applyModels(PLAN_ID, ["GLM-4.7"]);
  assert.deepEqual([applied.ok, applied.added], [true, 1]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "GLM-4.7" && x.providerId === PLAN_ID);
  assert.ok(rule, "新模型规则应已写入");   // 先断言存在，回归才以断言失败而非 TypeError 落地
  /* 拉取缓存指纹必须在取凭据之后算：偏好翻转后仍命中，目录元数据才写得上 */
  assert.ok(rule.config.properties.inputFormat.supportsImage === true, "元数据应随拉取缓存写入新模型规则");
});

test("plan list: zai family rides the same candidate chain on api.z.ai", async (t) => {
  const { mp, requests } = planListPuller(t, {
    [ZAI_CODING_LIST_URL]: { status: 404 },
    [ZAI_ANTHROPIC_LIST_URL]: { body: { data: [{ id: "glm-5.3" }] } },
  }, { creds: { "oauth:zai:access_token": "enc:xxx" } });
  const r = await mp.fetchModels("account:zai-individual-coding-plan");
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["GLM-5.3"]);
  assert.equal(r.via, ZAI_ANTHROPIC_LIST_URL);
  assert.deepEqual(urls(requests), [ZAI_CODING_LIST_URL, ZAI_ANTHROPIC_LIST_URL]);
});

test("planEnvelopeError: classifies HTTP 200 error envelopes without echoing server text", () => {
  assert.equal(M.planEnvelopeError(EXPIRED_ENVELOPE), "HTTP 401");
  assert.equal(M.planEnvelopeError({ code: "401", msg: "x", success: false }), "HTTP 401");
  assert.equal(M.planEnvelopeError({ code: 1001, success: false }), "upstream error 1001");
  assert.equal(M.planEnvelopeError({ success: false }), "upstream error");
  assert.equal(M.planEnvelopeError({ success: false, code: { nested: 1 } }), "upstream error");
  assert.equal(M.planEnvelopeError({ success: false, code: "<script>alert(1)</script>" }), "upstream error");   // 服务端文本不进错误串
  assert.equal(M.planEnvelopeError({ success: false, code: 99 }), "upstream error 99");   // 三位数以下不是 HTTP 语义
  assert.equal(M.planEnvelopeError({ success: false, code: 600 }), "upstream error 600");
  assert.equal(M.planEnvelopeError({ success: false, code: 100 }), "HTTP 100");   // 边界含
  assert.equal(M.planEnvelopeError({ success: false, code: 599 }), "HTTP 599");
  assert.equal(M.planEnvelopeError({ success: false, code: 401.5 }), "upstream error");   // 非整数不进错误串
  assert.equal(M.planEnvelopeError({ success: false, code: 200 }), "upstream error 200");   // 成功码不冒充 HTTP 状态
  assert.equal(M.planEnvelopeError({ success: false, code: 0 }), "upstream error 0");
  assert.equal(M.planEnvelopeError({ success: false, code: 199 }), "HTTP 199");
  assert.equal(M.planEnvelopeError({ success: false, code: 300 }), "HTTP 300");
  assert.equal(M.planEnvelopeError({ success: false, code: 299 }), "upstream error 299");
  /* 成功形状一律不是信封 */
  assert.equal(M.planEnvelopeError({ data: [{ id: "glm-5.3" }], firstId: "glm-5.3", hasMore: false, lastId: "glm-5.3" }), "");
  assert.equal(M.planEnvelopeError({ object: "list", data: [] }), "");
  assert.equal(M.planEnvelopeError({ code: 0, success: true, data: [] }), "");
  assert.equal(M.planEnvelopeError([{ id: "glm-5.3" }]), "");
  assert.equal(M.planEnvelopeError(null), "");
  assert.equal(M.planEnvelopeError("string"), "");
});

/* ---------- 套餐探测凭据序----------
 * 2026-11-24 实测：/api/anthropic/v1/messages 对 OAuth 登录令牌回 HTTP 401「登录状态已过期」，
 * GLr 项目令牌 200。探测凭据与增强链同序：bigmodel 家族先取运行时同款凭据，拿不到才回 OAuth。 */
const PROBE_LOC_KEY = "project-key-location:v1:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel", "acct-1", null, 1, "non-team"]));
const PROBE_LOC_JSON = JSON.stringify({ organizationId: "org-9", projectId: "proj-8", apiKeyId: "key-7" });
const PROBE_EXCHANGE_URL = "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-7/access_tokens";
const PLAN_MESSAGES_URL = "https://open.bigmodel.cn/api/anthropic/v1/messages";

/* 探测夹具：credentials / setting / v2 config 都落临时目录（不读本机真实 ~/.zcode/v2），按 URL 分派响应 */
function planProbePuller(t, opts) {
  const o = opts || {};
  const file = tmpCfgPath();
  writeCfg(file, PLAN_CFG);
  const dir = path.dirname(file);
  const credentialsPath = path.join(dir, "credentials.json");
  fs.writeFileSync(credentialsPath, JSON.stringify(o.creds || { "oauth:bigmodel:access_token": "enc:oauth-1" }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify(o.setting || {}));
  /* v2Entry.zaiKey：写到 zai 家族条目键（zai 个人与团队共用），默认写 bigmodel 条目键 */
  if (o.v2Entry) fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: { [o.v2Entry.zaiKey ? "builtin:zai-coding-plan" : "builtin:bigmodel-coding-plan"]: o.v2Entry } }));
  const requests = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: "", modelsDevApiUrl: "", credentialsPath,
    settingPath: path.join(dir, "setting.json"),
    decryptValue: (enc) => (enc === "enc:loc-1" ? PROBE_LOC_JSON : enc === "enc:oauth-1" ? "oauth-tok-1" : null),
    fetchImpl: async (url, init) => {
      requests.push({ url, auth: init.headers.Authorization, xApiKey: init.headers["x-api-key"] });
      const hit = o.byUrl[url];
      if (!hit) throw new Error("unexpected url " + url);
      if (hit.status && hit.status !== 200) return { ok: false, status: hit.status, text: async () => "", body: { cancel() { } } };
      return { ok: true, status: 200, text: async () => JSON.stringify(hit.body || {}) };
    },
  });
  t.after(() => mp.dispose());
  return { mp, requests, dir };
}

test("plan probe: rides the exchanged GLr token on messages when a project location exists — OAuth never reaches messages", async (t) => {
  const { mp, requests } = planProbePuller(t, {
    creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" },
    byUrl: {
      [PROBE_EXCHANGE_URL]: { body: { code: 200, msg: "操作成功", data: { enabled: true, accessToken: "glr-tok-1", tokenType: "Bearer", expiresIn: 3634 } } },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  const r = await mp.probeModel(PLAN_ID, "GLM-5.3-FlashX");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  const exchanges = requests.filter((q) => q.url === PROBE_EXCHANGE_URL);
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].auth, "Bearer oauth-tok-1", "OAuth 只用于换发");
  const messages = requests.filter((q) => q.url === PLAN_MESSAGES_URL);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].auth, "Bearer glr-tok-1");
  assert.equal(messages[0].xApiKey, "glr-tok-1", "鉴权双头都是 GLr token");
  await mp.probeModel(PLAN_ID, "GLM-5.3");
  assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length, 1, "memo：第二次探测复用 token，不再换发");
  assert.equal(requests.filter((q) => q.url === PLAN_MESSAGES_URL)[1].auth, "Bearer glr-tok-1");
});

/* issue #998：ZCode 4.2.1.11467 起宿主把 location 键名换代为 v2（后缀不变）并删掉 v1 键。探测链
 * 与增强链共用同一换发入口——v2 键名下探测必须照样骑换发令牌，而不是静默回落 OAuth
 * （该网关对 OAuth 登录令牌回 401）。 */
const PROBE_LOC_KEY_V2 = "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel", "acct-1", null, 1, "non-team"]));
test("plan probe: rides the exchanged GLr token with the host's v2 location key name (issue #998)", async (t) => {
  const { mp, requests } = planProbePuller(t, {
    creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY_V2]: "enc:loc-1" },
    byUrl: {
      [PROBE_EXCHANGE_URL]: { body: { code: 200, data: { enabled: true, accessToken: "glr-tok-1" } } },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  const r = await mp.probeModel(PLAN_ID, "GLM-5.3-FlashX");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length, 1, "exchange fires for the v2 key name");
  assert.deepEqual(requests.filter((q) => q.url === PLAN_MESSAGES_URL).map((q) => q.auth), ["Bearer glr-tok-1"], "messages ride the exchanged token, not the OAuth fallback");
});

test("plan probe: concurrent probes share one exchange instead of minting a token each", async (t) => {
  const { mp, requests } = planProbePuller(t, {
    creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" },
    byUrl: {
      [PROBE_EXCHANGE_URL]: { body: { code: 200, data: { enabled: true, accessToken: "glr-tok-1" } } },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  const results = await Promise.all([1, 2, 3, 4].map(() => mp.probeModel(PLAN_ID, "GLM-5.3")));
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length, 1, "渲染端并发 4：换发只发一次");
  assert.deepEqual(requests.filter((q) => q.url === PLAN_MESSAGES_URL).map((q) => q.auth), ["Bearer glr-tok-1", "Bearer glr-tok-1", "Bearer glr-tok-1", "Bearer glr-tok-1"]);
  assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length + 3, 4);
});

test("plan probe: the shared exchange is keyed on the credential file — a credential change mid-flight is not shared", async (t) => {
  const creds = { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" };
  const { mp, requests, dir } = planProbePuller(t, {
    creds,
    byUrl: {
      [PROBE_EXCHANGE_URL]: { body: { code: 200, data: { enabled: true, accessToken: "glr-tok-1" } } },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  const first = mp.probeModel(PLAN_ID, "GLM-5.3");
  /* 两次调用之间凭据文件被宿主重写（内容变化）：第二个调用不得搭上按旧凭据发起的换发 */
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify(creds) + "\n");
  const second = mp.probeModel(PLAN_ID, "GLM-5.4");
  assert.ok((await first).ok && (await second).ok);
  assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length, 2);
});

test("plan probe: zai family keeps OAuth even when a v2 entry key exists (unmeasured family, behaviour unchanged)", async (t) => {
  const { mp, requests } = planProbePuller(t, {
    creds: { "oauth:zai:access_token": "enc:oauth-1" },
    v2Entry: { options: { apiKey: "entry-key-1", baseURL: "https://api.z.ai/api/anthropic" }, zaiKey: true },
    byUrl: { ["https://api.z.ai/api/anthropic/v1/messages"]: { body: {} } },
  });
  assert.equal((await mp.probeModel("account:zai-individual-coding-plan", "GLM-5.3")).ok, true);
  assert.deepEqual(requests.map((q) => q.auth), ["Bearer oauth-tok-1"]);
});

test("plan probe: a v2 entry key (3.18 hosts) wins and no exchange fires", async (t) => {
  const { mp, requests } = planProbePuller(t, {
    creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" },
    v2Entry: { options: { apiKey: "entry-key-1", baseURL: "https://open.bigmodel.cn/api/anthropic" } },
    byUrl: { [PLAN_MESSAGES_URL]: { body: {} } },
  });
  const r = await mp.probeModel(PLAN_ID, "GLM-5.3");
  assert.equal(r.ok, true);
  assert.deepEqual(requests.map((q) => [q.url, q.auth]), [[PLAN_MESSAGES_URL, "Bearer entry-key-1"]]);
});

test("plan probe: falls back to OAuth only when the runtime credential is unavailable (previous behaviour)", async (t) => {
  const shapes = [
    ["no project location", { creds: { "oauth:bigmodel:access_token": "enc:oauth-1" }, byUrl: { [PLAN_MESSAGES_URL]: { body: {} } } }, 0],
    ["exchange answers enabled:false", { creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" },
      byUrl: { [PROBE_EXCHANGE_URL]: { body: { code: 200, data: { enabled: false, accessToken: "glr-tok-1" } } }, [PLAN_MESSAGES_URL]: { body: {} } } }, 1],
    ["exchange is 404 (location stale)", { creds: { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" },
      byUrl: { [PROBE_EXCHANGE_URL]: { status: 404 }, [PLAN_MESSAGES_URL]: { body: {} } } }, 1],
  ];
  for (const [what, opts, exchanges] of shapes) {
    const { mp, requests } = planProbePuller(t, opts);
    const r = await mp.probeModel(PLAN_ID, "GLM-5.3");
    assert.equal(r.ok, true, what);
    assert.equal(requests.filter((q) => q.url === PROBE_EXCHANGE_URL).length, exchanges, what);
    assert.deepEqual(requests.filter((q) => q.url === PLAN_MESSAGES_URL).map((q) => q.auth), ["Bearer oauth-tok-1"], what);
  }
});

test("plan probe: team source rides the team PAT, never personal credentials — and fails closed without it", async (t) => {
  const keysUrl = "https://bigmodel.cn/api/biz/v1/organization/org-team-9/projects/proj-team-8/api_keys";
  /* issue #481：线上条目密钥 ID 在 apiKey（无 apiKeyId 字段），PAT 响应 expiresAt 为秒级 */
  const teamKey = { name: "zcode-team-api-key", keyType: 2, apiKey: "9f3c6a1e5b7d4c2a8e0f1a2b3c4d5e6f" };
  const patUrl = keysUrl + "/" + teamKey.apiKey + "/access_tokens";
  const teamPatBody = { code: 200, msg: "操作成功", data: { enabled: true, accessToken: "team-pat-1", expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
  const creds = { "oauth:bigmodel:access_token": "enc:oauth-1", [PROBE_LOC_KEY]: "enc:loc-1" };   // 个人 location 在盘：团队源绝不能拿它换发
  const withTeam = planProbePuller(t, {
    creds,
    setting: { providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: "org-team-9", projectId: "proj-team-8" } } },
    byUrl: {
      "https://bigmodel.cn/api/biz/customer/getCustomerInfo": { body: { code: 200, data: { organizations: [{ organizationId: "org-team-9", projects: [{ projectId: "proj-team-8" }] }] } } },
      [keysUrl]: { body: { code: 200, data: [teamKey] } },
      [patUrl]: { body: teamPatBody },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  assert.equal((await withTeam.mp.probeModel("account:bigmodel-team-coding-plan", "GLM-5.3")).ok, true);
  assert.equal(withTeam.requests.some((q) => q.url === PROBE_EXCHANGE_URL), false, "个人 location 没有被拿去换发");
  assert.deepEqual(withTeam.requests.filter((q) => q.url === PLAN_MESSAGES_URL).map((q) => q.auth), ["Bearer team-pat-1"]);

  /* 并发探测共享同一次 PAT 三步换发 */
  const burst = planProbePuller(t, {
    creds,
    setting: { providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: "org-team-9", projectId: "proj-team-8" } } },
    byUrl: {
      "https://bigmodel.cn/api/biz/customer/getCustomerInfo": { body: { code: 200, data: { organizations: [{ organizationId: "org-team-9", projects: [{ projectId: "proj-team-8" }] }] } } },
      [keysUrl]: { body: { code: 200, data: [teamKey] } },
      [patUrl]: { body: teamPatBody },
      [PLAN_MESSAGES_URL]: { body: {} },
    },
  });
  const four = await Promise.all([1, 2, 3, 4].map(() => burst.mp.probeModel("account:bigmodel-team-coding-plan", "GLM-5.3")));
  assert.ok(four.every((r) => r.ok), JSON.stringify(four).slice(0, 200));
  assert.equal(burst.requests.filter((q) => q.url === patUrl).length, 1, "并发 4：PAT 换发只发一次");
  assert.equal(burst.requests.some((q) => q.url === PROBE_EXCHANGE_URL), false, "团队源不碰个人 location");
  /* memo 复用（issue #481）：秒级 expiresAt 换算成毫秒后才与 Date.now() 可比——不换算时
   * memo 永不命中，换发结束后再探测一次就会重签 PAT（修复前这里红：共 2 次）。 */
  const again = await burst.mp.probeModel("account:bigmodel-team-coding-plan", "GLM-5.3");
  assert.equal(again.ok, true, JSON.stringify(again).slice(0, 200));
  assert.equal(burst.requests.filter((q) => q.url === patUrl).length, 1, "PAT 未到期：后续探测复用 memo，不再签发");

  /* 未切团队：PAT 拿不到即 fail-closed——账号级 OAuth 令牌属个人池，团队源绝不拿它打 messages
   * （issue #442 同门；review MAJOR：回退 OAuth 曾把个人令牌发到团队源的探测） */
  const noTeam = planProbePuller(t, { creds, byUrl: { [PLAN_MESSAGES_URL]: { body: {} } } });
  const denied = await noTeam.mp.probeModel("account:bigmodel-team-coding-plan", "GLM-5.3");
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "auth");
  assert.deepEqual(noTeam.requests, [], "零请求：不换发、不打 messages");
});

test("plan source: applyModels bootstraps personal rule on fresh env (issue #226)", async () => {
  const file = tmpCfgPath();
  /* 全新环境：宿主初始 encode 的形状（schemaVersion + 空规则两容器），从未手动保存过模型；
   * 预置一条无关 api-key 规则，断言自建是追加不是替换 */
  writeCfg(file, {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "custom-relay", config: { access: { type: "api-key", apiKey: "sk-1" }, api: { baseUrl: "https://relay.example.com" } } },
        ],
      },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    },
  });
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const { mp } = createPlanPuller(file, []);
  const r = await mp.applyModels(PLAN_ID, ["GLM-5.3-FlashX", "glm-5.3"]);
  assert.deepEqual(r, { ok: true, added: 2 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const rules = after.config.providerConfigRules.providerRules;
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0], {   // 无关规则原样保留
    providerId: "custom-relay",
    config: { access: { type: "api-key", apiKey: "sk-1" }, api: { baseUrl: "https://relay.example.com" } },
  });
  const rule = rules[1];
  /* 严格同构：无 providerName/enabled/access 等多余键（宿主 strict schema + superRefine） */
  assert.deepEqual(rule, {
    providerId: PLAN_ID,
    config: { personalModelIds: ["GLM-5.3-FlashX", "GLM-5.3"], modelOrder: ["GLM-5.3-FlashX", "GLM-5.3"] },
  });
  assert.deepEqual(after.config.modelConfigRules.providerModelRules, [
    { modelId: "GLM-5.3-FlashX", providerId: PLAN_ID, config: { enabled: true } },   // 宿主 addPersonalModel 最小骨架
    { modelId: "GLM-5.3", providerId: PLAN_ID, config: { enabled: true } },
  ]);
  assert.deepEqual(after.config.modelConfigRules.manualProviderModelRules, []);
  assert.equal(after.schemaVersion, 1);   // 宿主版本键原样保留
});

test("plan source: applyModels refuses when providerRules is not an in-file array (no host skeleton rebuild)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, { schemaVersion: 1, config: {} });   // providerConfigRules 缺失：结构缺口过大
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const { mp } = createPlanPuller(file, []);
  assert.equal((await mp.applyModels(PLAN_ID, ["GLM-5.3"])).error, "provider not found");
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(after.config, {});   // 未动文件结构

  const nonArray = tmpCfgPath();   // providerRules 存在但非数组：同一守卫拒绝
  writeCfg(nonArray, { schemaVersion: 1, config: { providerConfigRules: { providerRules: {} } } });
  const mpNA = M.createModelPuller({
    customCfgPath: nonArray, fetchImpl: async () => null, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS, decryptValue: () => "plan-oauth-token",
  });
  assert.equal((await mpNA.applyModels(PLAN_ID, ["GLM-5.3"])).error, "provider not found");
  assert.deepEqual(JSON.parse(fs.readFileSync(nonArray, "utf8")).config.providerConfigRules, { providerRules: {} });

  const missing = tmpCfgPath();   // 文件不存在：不代宿主创建 provider_config.json
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const mp2 = M.createModelPuller({
    customCfgPath: missing, fetchImpl: async () => null, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS, decryptValue: () => "plan-oauth-token",
  });
  assert.equal((await mp2.applyModels(PLAN_ID, ["GLM-5.3"])).error, "provider not found");
  assert.equal(fs.existsSync(missing), false);
});

test("plan source: applyModels without modelConfigRules writes only id lists", async () => {
  const file = tmpCfgPath();
  writeCfg(file, { schemaVersion: 1, config: { providerConfigRules: { providerRules: [] } } });
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const { mp } = createPlanPuller(file, []);
  const r = await mp.applyModels(PLAN_ID, ["GLM-5.3"]);
  assert.deepEqual(r, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(after.config.modelConfigRules, undefined);   // 不越权创建规则容器，只写 id 列表
  assert.deepEqual(after.config.providerConfigRules.providerRules[0].config, { personalModelIds: ["GLM-5.3"], modelOrder: ["GLM-5.3"] });
});

test("non-ok response bodies are cancelled (undici connection hygiene)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  let cancelled = 0;
  const impl = async (url) => {
    if (url === MODELS_DEV_TEST_URL) {
      return { ok: false, status: 500, body: { cancel: () => { cancelled++; } } };
    }
    if (url === "https://relay.example.com/v1/models") {
      return { ok: false, status: 404, body: { cancel: () => { cancelled++; } } };
    }
    return { ok: true, status: 200, json: async () => ["m1"], body: null };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.equal(cancelled, 2);   // 目录 500 + 候选 404 两条非 ok 响应都被显式取消
});

test("slow catalog does not block the popup: grace window caps the wait", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  let settled = false;
  const impl = async (url) => {
    if (url === MODELS_DEV_TEST_URL) {
      return new Promise((resolve) => {
        const t = setTimeout(() => { settled = true; resolve({ ok: true, status: 200, json: async () => ({}) }); }, 5000);
        if (t && typeof t.unref === "function") t.unref();
      });
    }
    return { ok: true, status: 200, json: async () => ["fast-model"], body: null };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, catalogGraceMs: 60 });
  const started = Date.now();
  const r = await mp.fetchModels("custom-relay");
  const elapsed = Date.now() - started;
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["fast-model"]);
  assert.ok(elapsed < 1000, "should not wait for the slow catalog, took " + elapsed + "ms");   // 宽限封顶，不等 5s 目录
  assert.equal(r.metaById["fast-model"], undefined);   // 目录未到：无元数据降级
  assert.equal(settled, false);
});

test("catalog failure is cached briefly: retry within TTL skips the network wait", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  let devCalls = 0;
  const impl = async (url) => {
    if (url === MODELS_DEV_TEST_URL) { devCalls++; return { ok: false, status: 503, body: null }; }
    return { ok: true, status: 200, json: async () => ["m1"], body: null };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  await mp.fetchModels("custom-relay");
  const r2 = await mp.fetchModels("custom-relay");
  assert.equal(r2.ok, true);
  assert.equal(devCalls, 1);   // 第二次拉取不再等目录超时（失败缓存生效）
});

test("candidateUrls: v{N} segments, plain base, compat-suffix stripping (cc-switch semantics)", () => {
  assert.deepEqual(M.candidateUrls("https://x.com/v1"), ["https://x.com/v1/models"]);   // 版本段在路径中，不再补 /v1
  assert.deepEqual(M.candidateUrls("https://x.com"), ["https://x.com/v1/models", "https://x.com/models"]);
  assert.deepEqual(M.candidateUrls("https://x.com/"), ["https://x.com/v1/models", "https://x.com/models"]);
  assert.deepEqual(M.candidateUrls("  "), []);
  // 智谱 Coding Plan：/v4 结尾 → /models 主候选 + /v1/models 兜底次候选
  assert.deepEqual(M.candidateUrls("https://open.bigmodel.cn/api/coding/paas/v4"),
    ["https://open.bigmodel.cn/api/coding/paas/v4/models", "https://open.bigmodel.cn/api/coding/paas/v4/v1/models"]);
  // Anthropic 兼容子路径剥离：追加根路径两组
  assert.deepEqual(M.candidateUrls("https://api.deepseek.com/anthropic"),
    ["https://api.deepseek.com/anthropic/v1/models", "https://api.deepseek.com/anthropic/models",
      "https://api.deepseek.com/v1/models", "https://api.deepseek.com/models"]);
  // 阿里百炼 /apps/anthropic：额外追加 compatible-mode 路径
  assert.deepEqual(M.candidateUrls("https://dashscope.aliyuncs.com/apps/anthropic"),
    ["https://dashscope.aliyuncs.com/apps/anthropic/v1/models", "https://dashscope.aliyuncs.com/apps/anthropic/models",
      "https://dashscope.aliyuncs.com/v1/models", "https://dashscope.aliyuncs.com/models",
      "https://dashscope.aliyuncs.com/compatible-mode/v1/models"]);
  assert.deepEqual(M.candidateUrls(""), []);
});

test("sanitizeModelIds: filters, dedupes, caps", () => {
  assert.deepEqual(M.sanitizeModelIds([" a ", "a", "b", 42, null, "b\nc", "x".repeat(201)]), ["a", "b"]);
  const many = Array.from({ length: 600 }, (_, i) => "m" + i);
  assert.equal(M.sanitizeModelIds(many).length, 512);
  assert.equal(M.sanitizeModelIds("not-an-array").length, 0);
});

test("parseModelsPayload: openai data / ollama models / result / bare array", () => {
  assert.deepEqual(M.parseModelsPayload({ data: [{ id: "a" }, { id: "b" }] }), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(M.parseModelsPayload({ models: [{ name: "llama3" }] }), [{ name: "llama3" }]);
  assert.deepEqual(M.parseModelsPayload({ result: ["a"] }), ["a"]);
  assert.deepEqual(M.parseModelsPayload(["a", { id: "b" }]), ["a", { id: "b" }]);
  assert.deepEqual(M.parseModelsPayload({ error: "nope" }), []);
  assert.deepEqual(M.parseModelsPayload(null), []);
});

/* ---------- 元数据提取（字段别名全集） ---------- */
test("extractModelMeta: slug alias and models/ prefix stripping (cc-switch catalog shape)", () => {
  assert.equal(M.extractModelMeta({ slug: "glm-5.3" }).id, "glm-5.3");   // 智谱 Responses {models:[{slug}]}
  assert.equal(M.extractModelMeta({ name: "models/gemini-2.0-flash" }).id, "gemini-2.0-flash");   // Gemini 风格前缀
  assert.equal(M.extractModelMeta({ id: "openai/gpt" }).id, "openai/gpt");   // id 优先且不剥前缀
});

test("extractModelMeta: id/modelId/name/model aliases, context/output aliases, top_provider", () => {
  assert.deepEqual(M.extractModelMeta(" bare-id "), { id: "bare-id", contextWindow: 0, maxOutputTokens: 0, modalities: null, vision: undefined, efforts: [] });
  const m1 = M.extractModelMeta({ modelId: "m1", contextWindow: 200000, limits: { output: 32000 } });
  assert.equal(m1.id, "m1");
  assert.equal(m1.contextWindow, 200000);
  assert.equal(m1.maxOutputTokens, 32000);
  const m2 = M.extractModelMeta({
    name: "m2", context_window: "400000", max_completion_tokens: 64000,
    top_provider: { max_completion_tokens: 8192 },
  });
  assert.equal(m2.contextWindow, 400000);
  assert.equal(m2.maxOutputTokens, 64000);   // 供应商顶层优先于 top_provider
  const m3 = M.extractModelMeta({ id: "m3", top_provider: { max_completion_tokens: 8192 } });
  assert.equal(m3.maxOutputTokens, 8192);
  assert.equal(M.extractModelMeta(42).id, "");
});

test("extractModelMeta: modalities, vision flag, efforts dedupe+cap", () => {
  const m = M.extractModelMeta({
    id: "x",
    architecture: { input_modalities: ["text", "image", "Image"], vision: true },
    supported_efforts: ["off", "high", "off", "", 42, "max"],
  });
  assert.deepEqual(m.modalities, ["text", "image"]);
  assert.equal(m.vision, true);
  assert.deepEqual(m.efforts, ["off", "high", "max"]);
  assert.equal(M.extractModelMeta({ id: "y", supports_vision: false }).vision, false);
  assert.equal(M.extractModelMeta({ id: "z", supported_efforts: Array.from({ length: 30 }, (_, i) => "e" + i) }).efforts.length, 16);
});

test("catalogEntries/matchCatalogEntry: exact, basename, ambiguity rejected", () => {
  const entries = M.catalogEntries({
    "openai/gpt-4o": { id: "gpt-4o", limit: { context: 128000, output: 16384 } },
    "vendor-a/dup": { id: "dup", context_length: 1000 },
    "vendor-b/dup": { id: "dup", context_length: 2000 },
    "google/gemini-3-pro": { id: "gemini-3-pro", architecture: { input_modalities: ["text", "image"] } },
  });
  assert.equal(M.matchCatalogEntry(entries, "gpt-4o").model.context_length, undefined);
  assert.ok(M.matchCatalogEntry(entries, "gpt-4o"));
  assert.ok(M.matchCatalogEntry(entries, "OpenAI/GPT-4O"));   // 大小写归一
  assert.ok(M.matchCatalogEntry(entries, "gemini-3-pro"));
  assert.equal(M.matchCatalogEntry(entries, "nope"), null);
  assert.equal(M.matchCatalogEntry(entries, "dup"), null);   // 双条目歧义：宁缺毋滥
  assert.equal(M.canonicalBasename("gcli/gemini-3-pro"), "gemini-3-pro");
  assert.equal(M.canonicalBasename("go-x/y"), "y");
});

test("inputFormatFrom: modalities map to sparse host bits; vision bool fallback; none → null", () => {
  assert.deepEqual(M.inputFormatFrom(["text", "image", "pdf"], undefined),
    { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true });
  assert.deepEqual(M.inputFormatFrom(["vision"], undefined),
    { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: false });
  assert.deepEqual(M.inputFormatFrom(undefined, false), { supportsImage: false });
  assert.equal(M.inputFormatFrom(undefined, undefined), null);
});

test("extractModelMeta: efforts sorted by strength ladder; unknown words keep order at tail (#236)", () => {
  /* 宿主默认档=values 末项、辅助调用取首项：写入前必须按强度梯排序，供应商/目录原始顺序不可信 */
  assert.deepEqual(M.extractModelMeta({ id: "x", supported_efforts: ["high", "none", "low"] }).efforts, ["none", "low", "high"]);
  assert.deepEqual(M.extractModelMeta({ id: "x", supported_efforts: ["max", "off"] }).efforts, ["off", "max"]);
  assert.deepEqual(M.extractModelMeta({ id: "x", supported_efforts: ["mega", "medium", "beta"] }).efforts, ["medium", "mega", "beta"]);
  assert.deepEqual(M.extractModelMeta({ id: "x", supported_efforts: ["High", "low", "HIGH"] }).efforts, ["low", "High", "HIGH"]);   // 梯子按小写判级，去重仍大小写敏感
});

test("extractModelMeta: GitHub Copilot capabilities aliases (#236 实测格式)", () => {
  const m = M.extractModelMeta({
    id: "copilot-x",
    capabilities: {
      supports: { reasoning_effort: ["medium", "low", "high"], vision: true },
      limits: { max_context_window_tokens: 200000, max_output_tokens: 16384 },
    },
  });
  assert.deepEqual(m.efforts, ["low", "medium", "high"]);
  assert.equal(m.contextWindow, 200000);
  assert.equal(m.maxOutputTokens, 16384);
  assert.equal(m.vision, true);
  assert.equal(M.extractModelMeta({ id: "n", capabilities: {} }).contextWindow, 0);
});

/* ---------- listProviders ---------- */
test("listProviders: only api-key providers with baseUrl; modelIds merged; no apiKey in output", () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = mp.listProviders();
  assert.equal(r.ok, true);
  assert.equal(r.providers.length, 1);
  const p = r.providers[0];
  assert.equal(p.id, "custom-relay");
  assert.equal(p.name, "我的中转");
  assert.equal(p.baseUrl, "https://relay.example.com");
  assert.equal(p.hasKey, true);
  assert.deepEqual(p.modelIds, ["gpt-4o", "glm-4.6"]);
  assert.equal(JSON.stringify(r).includes("sk-secret-1"), false);
});

test("listProviders: missing file and broken json fail closed", () => {
  const missing = M.createModelPuller({ customCfgPath: tmpCfgPath() });
  assert.equal(missing.listProviders().ok, false);
  const file = tmpCfgPath();
  fs.writeFileSync(file, "{broken");
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = mp.listProviders();
  assert.equal(r.ok, false);
  assert.deepEqual(r.providers, []);
});

/* ---------- fetchModels ---------- */
test("fetchModels: first candidate 404 falls through; auth headers only on provider request", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const { mp, calls } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://relay.example.com/v1/models", status: 404 },
    { url: "https://relay.example.com/models", body: { data: [{ id: "b" }, { id: "a" }] } },
  ]);
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["a", "b"]);
  assert.equal(r.via, "https://relay.example.com/models");
  const pc = providerCalls(calls);
  assert.equal(pc.length, 2);
  assert.equal(pc[0].opts.headers.Authorization, "Bearer sk-secret-1");
  assert.equal(pc[0].opts.headers["x-api-key"], "sk-secret-1");
  const devCall = calls.find((c) => c.url === MODELS_DEV_TEST_URL);
  assert.equal(devCall.opts.headers.Authorization, undefined);   // key 绝不发往公共目录
  assert.equal(JSON.stringify(r).includes("sk-secret-1"), false);
});

test("fetchModels: no key omits auth headers; unknown/coding-plan provider rejected", async () => {
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules[0].config.access.apiKey = "";
  const file = tmpCfgPath();
  writeCfg(file, cfg);
  const { mp, calls } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://relay.example.com/v1/models", body: ["m1"] },
  ]);
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.equal(providerCalls(calls)[0].opts.headers.Authorization, undefined);
  assert.equal((await mp.fetchModels("no-such-provider")).error, "provider not found");
  assert.equal((await mp.fetchModels("plan-provider")).error, "provider not found");
});

test("fetchModels: 401 aborts immediately (credential issue), 404/405 fall through", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const { mp, calls } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, status: 500 },   // 目录挂了
    { url: "https://relay.example.com/v1/models", status: 401 },
    { url: "https://relay.example.com/models", body: ["never-reached"] },
  ]);
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, false);
  assert.equal(r.error, "HTTP 401");   // 凭据问题不空耗后续候选超时（cc-switch 同款）
  assert.equal(providerCalls(calls).length, 1);

  const file2 = tmpCfgPath();
  writeCfg(file2, sampleCfg());
  const { mp: mp2, calls: calls2 } = createPuller(file2, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://relay.example.com/v1/models", status: 405 },
    { url: "https://relay.example.com/models", body: { nothing: true } },
  ]);
  const r2 = await mp2.fetchModels("custom-relay");
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "no models in response");   // 405/404=路径问题，继续试完报最后错误
  assert.equal(providerCalls(calls2).length, 2);
});

test("fetchModels: catalog fills missing metadata; provider fields win; bare-string items ok", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const { mp } = createPuller(file, [
    {
      url: MODELS_DEV_TEST_URL, body: {
        "openai/gpt-4o": { id: "gpt-4o", limit: { context: 128000, output: 16384 }, architecture: { input_modalities: ["text", "image"] } },
        "test/relay-only": { id: "relay-only", context_length: 777 },
      },
    },
    {
      url: "https://relay.example.com/v1/models", body: {
        data: [
          "gpt-4o",                                  // 裸字符串：全部走目录
          { id: "relay-only", max_output_tokens: 4096 },   // 供应商部分字段：ctx 由目录补、output 供应商优先
          { id: "unknown-model", supported_efforts: ["off", "high"] },   // 目录没有：只带供应商字段
        ],
      },
    },
  ]);
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["gpt-4o", "relay-only", "unknown-model"]);
  assert.deepEqual(r.metaById["gpt-4o"],
    { contextWindow: 128000, maxOutputTokens: 16384, inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: false } });
  assert.deepEqual(r.metaById["relay-only"], { contextWindow: 777, maxOutputTokens: 4096 });
  assert.deepEqual(r.metaById["unknown-model"], { efforts: ["off", "high"] });
});

test("fetchModels: prototype-key model ids survive (null-prototype metaById)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    {
      url: "https://relay.example.com/v1/models", body: {
        data: ["__proto__", "constructor", { id: "meta-proto", supported_efforts: ["off"] }],
      },
    },
  ]);
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.deepEqual(r.models, ["__proto__", "constructor", "meta-proto"]);
  assert.equal(Object.getPrototypeOf(r.metaById), null);   // null 原型：原型污染键不可能
  assert.deepEqual(r.metaById["meta-proto"], { efforts: ["off"] });   // "__proto__" 是普通自有键，可写可读
  r.metaById["__proto__"] = { efforts: ["low"] };
  assert.deepEqual(r.metaById["__proto__"], { efforts: ["low"] });
});

/* ---------- applyModels ---------- */
test("applyModels: appends ids, clones template, keeps unknown keys, writes backup", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = await mp.applyModels("custom-relay", ["glm-4.6", "new-model", "glm-4.6"]);
  assert.equal(r.ok, true);
  assert.deepEqual(r, { ok: true, added: 1 });   // glm-4.6 已声明，仅 new-model 新增
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = after.config.providerConfigRules.providerRules[0].config;
  assert.deepEqual(rule.personalModelIds, ["gpt-4o", "new-model"]);
  assert.deepEqual(rule.modelOrder, ["gpt-4o", "glm-4.6", "new-model"]);
  const rules = after.config.modelConfigRules.providerModelRules;
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[1], { modelId: "new-model", providerId: "custom-relay", config: { enabled: true, properties: { contextWindow: 128000 } } });
  assert.deepEqual(after.config.someFutureKey, { keep: true });
  assert.deepEqual(after.config.modelConfigRules.manualProviderModelRules, []);
  assert.ok(fs.existsSync(file + ".zusage-bak"));
});

test("applyModels: all models already declared writes nothing new", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const before = fs.readFileSync(file, "utf8");
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = await mp.applyModels("custom-relay", ["gpt-4o", "glm-4.6"]);
  assert.deepEqual(r, { ok: true, added: 0 });
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("applyModels: rejects unknown provider, broken json, and fully-invalid model lists", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const mp = M.createModelPuller({ customCfgPath: file });
  assert.equal((await mp.applyModels("ghost", ["a"])).error, "provider not found");
  assert.equal((await mp.applyModels("plan-provider", ["a"])).error, "provider not found");
  assert.equal((await mp.applyModels("custom-relay", ["  ", 42, ""])).error, "no valid models");

  const broken = tmpCfgPath();
  fs.writeFileSync(broken, "{oops");
  const mp2 = M.createModelPuller({ customCfgPath: broken });
  assert.equal((await mp2.applyModels("custom-relay", ["a"])).error, "provider not found");
});

test("applyModels: provider without template rules still updates id lists, leaves rules untouched", async () => {
  const cfg = sampleCfg();
  cfg.config.modelConfigRules = {};
  const file = tmpCfgPath();
  writeCfg(file, cfg);
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = await mp.applyModels("custom-relay", ["fresh-1"]);
  assert.equal(r.ok, true);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(after.config.modelConfigRules, {});   // 无 providerModelRules：不新建结构
  assert.deepEqual(after.config.providerConfigRules.providerRules[0].config.personalModelIds, ["gpt-4o", "fresh-1"]);
});

test("applyModels: writes fetched metadata into new model entries; existing entries untouched", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    {
      url: "https://relay.example.com/v1/models", body: {
        data: [
          { id: "brand-new", context_length: 262144, max_output_tokens: 32000, architecture: { input_modalities: ["text", "image", "pdf"] }, supported_efforts: ["off", "low", "high"] },
        ],
      },
    },
  ]);
  await mp.fetchModels("custom-relay");
  const r = await mp.applyModels("custom-relay", ["brand-new"]);
  assert.deepEqual(r, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const rules = after.config.modelConfigRules.providerModelRules;
  const entry = rules.find((x) => x.modelId === "brand-new");
  assert.deepEqual(entry.config.properties.contextWindow, 262144);
  assert.deepEqual(entry.config.properties.inputFormat, { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true });
  assert.deepEqual(entry.config.optionSpecs.reasoningLevel.values, ["off", "low", "high"]);
  assert.equal(entry.config.optionSpecs.maxOutputTokens.max, 32000);
  // 已有模型条目原样保留（手改保护）
  const gpt = rules.find((x) => x.modelId === "gpt-4o");
  assert.deepEqual(gpt.config, { enabled: true, properties: { contextWindow: 128000 } });
});

test("applyModels: template is the richest sibling, not the last one", async () => {
  const cfg = sampleCfg();
  const rules = cfg.config.modelConfigRules.providerModelRules;
  // 末条是贫瘠配置（仅 enabled），首条最丰富（能力位+推理档+输出上限）
  rules.push({ modelId: "poor-tail", providerId: "custom-relay", config: { enabled: true } });
  rules[0].config.optionSpecs = {
    reasoningLevel: { values: ["low", "medium", "high"] },
    maxOutputTokens: { max: 32000 },
  };
  const file = tmpCfgPath();
  writeCfg(file, cfg);
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://relay.example.com/v1/models", body: { data: ["brand-new"] } },
  ]);
  await mp.fetchModels("custom-relay");
  await mp.applyModels("custom-relay", ["brand-new"]);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "brand-new");
  assert.deepEqual(entry.config.properties.contextWindow, 128000);   // 继承自最富兄弟而非贫瘠末条
  assert.deepEqual(entry.config.optionSpecs.reasoningLevel.values, ["low", "medium", "high"]);
  assert.equal(entry.config.optionSpecs.maxOutputTokens.max, 32000);
});

test("applyModels: template specs with map expressions are not overwritten; plain values updated", async () => {
  const cfg = sampleCfg();
  const tpl = cfg.config.modelConfigRules.providerModelRules[0].config;
  tpl.optionSpecs = {
    reasoningLevel: { values: ["off", "high"], map: "off->none;high->high" },
    maxOutputTokens: { max: 8192, map: "maxOutput" },
  };
  const file = tmpCfgPath();
  writeCfg(file, cfg);
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    {
      url: "https://relay.example.com/v1/models", body: {
        data: [{ id: "meta-model", context_length: 99000, max_output_tokens: 99000, supported_efforts: ["low"] }],
      },
    },
  ]);
  await mp.fetchModels("custom-relay");
  await mp.applyModels("custom-relay", ["meta-model"]);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "meta-model");
  assert.deepEqual(entry.config.optionSpecs.reasoningLevel, { values: ["off", "high"], map: "off->none;high->high" });
  assert.deepEqual(entry.config.optionSpecs.maxOutputTokens, { max: 8192, map: "maxOutput" });
  assert.equal(entry.config.properties.contextWindow, 99000);   // 无 map 概念的字段照常写实
});

test("applyModels: no fetch cache (stale id path) still appends with pure template", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const mp = M.createModelPuller({ customCfgPath: file });
  const r = await mp.applyModels("custom-relay", ["no-fetch-before"]);
  assert.deepEqual(r, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "no-fetch-before");
  assert.deepEqual(entry.config, { enabled: true, properties: { contextWindow: 128000 } });
});

test("applyModels: preserves original file mode (posix)", { skip: process.platform === "win32" }, async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  fs.chmodSync(file, 0o600);
  const mp = M.createModelPuller({ customCfgPath: file });
  await mp.applyModels("custom-relay", ["mode-check"]);
  const mode = fs.statSync(file).mode & 0o777;
  assert.equal(mode, 0o600);
});

/* ---------- issue #236：拉取时同步写实提供商侧模型配置 ---------- */

const FRESH_CFG = () => ({
  schemaVersion: 1,
  config: {
    providerConfigRules: {
      providerRules: [
        { providerId: "fresh-relay", config: { access: { type: "api-key", apiKey: "sk-fresh" }, api: { baseUrl: "https://fresh.example.com" } } },
      ],
    },
    modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
  },
});

test("applyModels: fresh api-key provider with zero siblings writes minimal skeleton plus evidenced meta (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, FRESH_CFG());
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://fresh.example.com/v1/models", body: { data: [{ id: "new-1", context_length: 262144, architecture: { input_modalities: ["text", "image"] }, supported_efforts: ["high", "low"] }] } },
  ]);
  await mp.fetchModels("fresh-relay");
  const r = await mp.applyModels("fresh-relay", ["new-1"]);
  assert.deepEqual(r, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules[0];
  /* 最小骨架同构宿主 addPersonalModel；有据字段直接写实——稀疏个人规则字段级覆盖内置，
   * map 继承宿主 apiType catch-all（选中档位原样透传），绝不生成 map */
  assert.deepEqual(entry, {
    modelId: "new-1", providerId: "fresh-relay",
    config: {
      enabled: true,
      properties: { contextWindow: 262144, inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: false } },
      optionSpecs: { reasoningLevel: { values: ["low", "high"] } },
    },
  });
  assert.deepEqual(after.config.modelConfigRules.manualProviderModelRules, []);   // 红线：手动规则容器绝不写入
});

test("applyModels: fresh api-key provider with bare string list writes only enabled skeleton (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, FRESH_CFG());
  const { mp } = createPuller(file, [
    { url: MODELS_DEV_TEST_URL, body: {} },
    { url: "https://fresh.example.com/v1/models", body: { data: ["plain-1"] } },
  ]);
  await mp.fetchModels("fresh-relay");
  const r = await mp.applyModels("fresh-relay", ["plain-1"]);
  assert.deepEqual(r, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules[0];
  assert.deepEqual(entry.config, { enabled: true });   // 无据不写：骨架即全部
});

test("api.json efforts catalog: on-demand background fetch, merged from cache on next pull (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  let apiCalls = 0;
  const impl = async (url) => {
    if (url === "https://models.dev/api.json") {
      apiCalls++;
      return {
        ok: true, status: 200, body: null,
        json: async () => ({
          p1: { models: {
            "glm-5.2": { reasoning_options: [{ type: "effort", values: ["max", "medium", "high"] }] },
          } },
          p2: { models: {
            "ok-model": { reasoning_options: [{ type: "effort", values: ["medium", "low"] }, { type: "effort", values: [null, "high"] }, { type: "budget_tokens", min: 1, max: 8 }] },
          } },
        }),
      };
    }
    if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
    if (url === "https://relay.example.com/v1/models") return { ok: true, status: 200, body: null, json: async () => ({ data: ["glm-5.2", "ok-model"] }) };
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.equal(r.metaById["glm-5.2"], undefined);   // 首轮：目录未就绪，按需触发后台拉取不阻塞
  assert.equal(r.effortsFetching, true);   // #236：触发后台补拉时渲染端据此显示「档位补拉中」
  let merged = false;
  for (let i = 0; i < 50 && !merged; i++) {   // 等后台目录落地（stub 全微任务链，2ms 轮询足够）
    await new Promise((resolve) => setTimeout(resolve, 2));
    const probe = await mp.fetchModels("custom-relay");
    if (probe.metaById["ok-model"] && probe.metaById["ok-model"].efforts.length) {
      merged = true;
      assert.deepEqual(probe.metaById["ok-model"].efforts, ["low", "medium", "high"]);   // 多 option 合并 + null 过滤 + 梯子排序
      assert.equal(probe.metaById["glm-5.2"].efforts.join("/"), "medium/high/max");
    }
  }
  assert.ok(merged, "api catalog efforts never merged");
  const callsAfter = apiCalls;
  await mp.fetchModels("custom-relay");
  assert.equal(apiCalls, callsAfter);   // 缓存 1h：后续拉取不再打网络
  assert.equal(apiCalls, 1);
});

test("api.json efforts catalog: toggle-only and cross-provider ambiguous entries are skipped (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const impl = async (url) => {
    if (url === "https://models.dev/api.json") {
      return {
        ok: true, status: 200, body: null,
        json: async () => ({
          p1: { models: { "t-only": { reasoning_options: [{ type: "toggle" }] }, "dup-model": { reasoning_options: [{ type: "effort", values: ["low"] }] } } },
          p2: { models: { "dup-model": { reasoning_options: [{ type: "effort", values: ["high"] }] } } },
        }),
      };
    }
    if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, body: null, json: async () => ({ data: ["t-only", "dup-model"] }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  await mp.fetchModels("custom-relay");
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 2));   // 等缓存落地
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.equal(r.metaById["t-only"], undefined);    // toggle=内置默认两档已覆盖，不采纳
  assert.equal(r.metaById["dup-model"], undefined);   // 跨 provider 歧义：宁缺毋滥
});

test("api.json efforts catalog: empty modelsDevApiUrl disables the source entirely", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  let apiCalls = 0;
  const impl = async (url) => {
    if (url === "https://models.dev/api.json") { apiCalls++; throw new Error("must not fetch"); }
    if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: true, status: 200, body: null, json: async () => ({ data: ["m1"] }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(apiCalls, 0);
});

test("plan source: catalog fills GLM meta within grace; apply writes evidenced fields (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, {
    config: {
      providerConfigRules: { providerRules: [{ providerId: PLAN_ID, config: { personalModelIds: [], modelOrder: [] } }] },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    },
  });
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const impl = async (url) => {
    if (url === PLAN_CODING_LIST_URL) {
      return { ok: true, status: 200, body: null, json: async () => ({ data: [{ id: "glm-5.2" }] }) };
    }
    if (url === MODELS_DEV_TEST_URL) {
      return { ok: true, status: 200, body: null, json: async () => ({ "zhipuai/glm-5.2": { id: "glm-5.2", limit: { context: 200000, output: 32000 }, architecture: { input_modalities: ["text", "image"] } } }) };
    }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({
    customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS, decryptValue: () => "plan-oauth-token",
  });
  const r = await mp.fetchModels(PLAN_ID);
  assert.equal(r.ok, true);
  assert.deepEqual(r.metaById["GLM-5.2"], { contextWindow: 200000, maxOutputTokens: 32000, inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: false } });
  const r2 = await mp.applyModels(PLAN_ID, ["GLM-5.2"]);
  assert.deepEqual(r2, { ok: true, added: 1 });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const entry = after.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "GLM-5.2");
  assert.deepEqual(entry.config, {
    enabled: true,
    properties: { contextWindow: 200000, inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: false } },
    optionSpecs: { maxOutputTokens: { max: 32000 } },
  });
});

/* ---------- #236 缓存落盘与 24h 刷新 ---------- */

const API_STUB_URL = "https://models.dev/api.json";   // 默认 modelsDevApiUrl

function apiIndexPayload() {
  return {
    p1: { models: {
      "glm-5.2": { reasoning_options: [{ type: "effort", values: ["max", "high"] }] },
      "solo-model": { reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }] },
    } },
    pa: { models: { "dup-model": { reasoning_options: [{ type: "effort", values: ["low"] }] } } },
    pb: { models: { "dup-model": { reasoning_options: [{ type: "effort", values: ["high"] }] } } },
  };
}

test("api.json efforts cache: persists lightweight index; fresh process uses it with zero network (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-cache-"));
  const cacheFile = path.join(cacheDir, "model-efforts-cache.json");
  let apiCalls = 0;
  const listing = { ok: true, status: 200, body: null, json: async () => ({ data: ["glm-5.2", "dup-model", "solo-model"] }) };
  const mp1 = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) { apiCalls++; return { ok: true, status: 200, body: null, json: async () => apiIndexPayload() }; }
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return listing;
    },
  });
  const r1 = await mp1.fetchModels("custom-relay");
  assert.equal(r1.effortsFetching, true);   // 首轮无索引：触发后台下载
  for (let i = 0; i < 50 && apiCalls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 2));
  await new Promise((resolve) => setTimeout(resolve, 10));   // 等解析+落盘链走完
  assert.equal(apiCalls, 1);
  const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.equal(saved.v, 1);
  assert.ok(saved.at > 0);
  assert.deepEqual(saved.e["glm-5.2"], ["high", "max"]);   // 索引按小写归一 + 梯排序
  assert.deepEqual(saved.e["solo-model"], ["low", "medium", "high"]);
  assert.equal(saved.e["dup-model"], null);   // 跨 provider 歧义：落盘为 null 永不采纳
  assert.ok(saved.b && typeof saved.b === "object");

  /* 冷启动（模拟重启）：全新实例、api URL 一律拒绝，档位纯来自缓存文件 */
  const mp2 = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) { apiCalls++; throw new Error("must not fetch"); }
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return listing;
    },
  });
  const r2 = await mp2.fetchModels("custom-relay");
  assert.equal(r2.effortsFetching, undefined);   // 索引新鲜：不触发刷新
  assert.deepEqual(r2.metaById["glm-5.2"].efforts, ["high", "max"]);
  assert.deepEqual(r2.metaById["solo-model"].efforts, ["low", "medium", "high"]);
  assert.equal(r2.metaById["dup-model"], undefined);   // 歧义键不采纳
  assert.equal(apiCalls, 1);   // 全程零下载
});

test("api.json efforts cache: index older than 24h still merges and triggers one refresh (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-stale-"));
  const cacheFile = path.join(cacheDir, "model-efforts-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({ v: 1, at: Date.now() - 25 * 3600 * 1000, e: { "glm-5.2": ["high", "max"] }, b: {} }));
  let apiCalls = 0;
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) { apiCalls++; return { ok: true, status: 200, body: null, json: async () => apiIndexPayload() }; }
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, body: null, json: async () => ({ data: ["glm-5.2"] }) };
    },
  });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.deepEqual(r.metaById["glm-5.2"].efforts, ["high", "max"]);   // stale-while-revalidate：旧索引先顶上
  assert.equal(r.effortsFetching, true);   // 同时触发后台刷新
  for (let i = 0; i < 50 && apiCalls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 2));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(apiCalls, 1);
  const savedAt = JSON.parse(fs.readFileSync(cacheFile, "utf8")).at;
  assert.ok(savedAt > Date.now() - 60 * 1000);   // 刷新后文件时间戳已重置
  const r2 = await mp.fetchModels("custom-relay");
  assert.equal(r2.effortsFetching, undefined);   // 新索引 24h 内不再刷新
  assert.equal(apiCalls, 1);
});

test("api.json efforts cache: corrupt cache file is ignored and re-downloaded (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-bad-"));
  const cacheFile = path.join(cacheDir, "model-efforts-cache.json");
  fs.writeFileSync(cacheFile, "{broken");
  let apiCalls = 0;
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) { apiCalls++; return { ok: true, status: 200, body: null, json: async () => apiIndexPayload() }; }
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, body: null, json: async () => ({ data: ["glm-5.2"] }) };
    },
  });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.effortsFetching, true);
  for (let i = 0; i < 50 && apiCalls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 2));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(apiCalls, 1);
  const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));   // 损坏文件被有效索引覆盖
  assert.deepEqual(saved.e["glm-5.2"], ["high", "max"]);
});

test("api.json efforts cache: basename fallback via index when mid absent (#236)", () => {
  const entries = M.apiCatalogEntries({ p1: { models: { "glm-5.2": { reasoning_options: [{ type: "effort", values: ["low", "max"] }] } } } });
  const index = M.buildEffortsIndex(entries);
  assert.deepEqual(index.e["glm-5.2"], ["low", "max"]);
  assert.deepEqual(index.b["glm-5.2"], ["low", "max"]);
});

test("api.json efforts cache: malformed key shapes fail closed to empty cache and re-download (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-shape-"));
  const cacheFile = path.join(cacheDir, "model-efforts-cache.json");
  /* 字符串/数字冒充词表：穿透到 values 会写坏宿主 provider_config 规则（整份配置解析失败） */
  fs.writeFileSync(cacheFile, JSON.stringify({ v: 1, at: Date.now(), e: { "glm-x": "high" }, b: {} }));
  let apiCalls = 0;
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) { apiCalls++; return { ok: true, status: 200, body: null, json: async () => apiIndexPayload() }; }
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, body: null, json: async () => ({ data: ["glm-5.2"] }) };
    },
  });
  const r = await mp.fetchModels("custom-relay");
  assert.equal(r.ok, true);
  assert.equal(r.effortsFetching, true);   // 非法形状=空缓存：走重新下载
  for (let i = 0; i < 50 && apiCalls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 2));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(apiCalls, 1);
  const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));   // 非法文件被合法索引覆盖
  assert.deepEqual(saved.e["glm-5.2"], ["high", "max"]);
  assert.equal("glm-x" in saved.e, false);
});

test("api.json efforts cache: prototype-named model ids stay fail-closed through the file-loaded index (#236)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, sampleCfg());
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-proto-"));
  const cacheFile = path.join(cacheDir, "model-efforts-cache.json");
  /* b.constructor 为 JSON.parse 的自有 null 键（合法形状）；e/b 均无 toString/hasOwnProperty 自有键 */
  fs.writeFileSync(cacheFile, JSON.stringify({ v: 1, at: Date.now(), e: { "glm-5.2": ["high", "max"] }, b: { constructor: null } }));
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, cachePath: cacheFile,
    fetchImpl: async (url) => {
      if (url === API_STUB_URL) throw new Error("must not fetch");
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      return { ok: true, status: 200, body: null, json: async () => ({ data: ["constructor", "toString", "hasOwnProperty", "glm-5.2"] }) };
    },
  });
  const r = await mp.fetchModels("custom-relay");   // 锁定双保险回归：sanitize 重建 null 原型图后删单守卫行为中性，守卫+null 原型双删须被本用例捕获
  assert.equal(r.ok, true);
  assert.deepEqual(r.metaById["glm-5.2"].efforts, ["high", "max"]);   // 合法键正常命中
  assert.equal(r.metaById["constructor"], undefined);   // 原型名不穿透（fail-closed 宁缺毋滥）
  assert.equal(r.metaById["toString"], undefined);
  assert.equal(r.metaById["hasOwnProperty"], undefined);
});

/* ---------- v309 模型探测：确认添加前按宿主同款语义发最小请求 ---------- */

test("probe URL helpers: anthropic base gains /v1, status classes, secrets masked", () => {
  assert.equal(M.anthropicBaseWithV1("https://relay.example.com"), "https://relay.example.com/v1");   // 宿主 normalizeAnthropicBaseURL 同款：无 /v1 补 /v1
  assert.equal(M.anthropicBaseWithV1("https://relay.example.com/"), "https://relay.example.com/v1");   // 尾斜杠先剥
  assert.equal(M.anthropicBaseWithV1("https://relay.example.com/v1"), "https://relay.example.com/v1");   // 已带 /v1 不重复
  assert.equal(M.anthropicBaseWithV1("https://open.bigmodel.cn/api/anthropic"), "https://open.bigmodel.cn/api/anthropic/v1");
  assert.equal(M.anthropicBaseWithV1(""), "");
  assert.equal(M.classifyProbeStatus(401), "auth");
  assert.equal(M.classifyProbeStatus(403), "auth");
  assert.equal(M.classifyProbeStatus(404), "path");
  assert.equal(M.classifyProbeStatus(405), "path");
  assert.equal(M.classifyProbeStatus(429), "rate");
  assert.equal(M.classifyProbeStatus(400), "bad_request");
  assert.equal(M.classifyProbeStatus(500), "server");
  assert.equal(M.classifyProbeStatus(503), "server");
  assert.equal(M.classifyProbeStatus(418), "http");
  const masked = M.maskSecrets('{"error":"Invalid token sk-LiveAbcdef123456 for Bearer sk-SecretValue99"}');
  assert.equal(masked, '{"error":"Invalid token sk-*** for Bearer sk-***"}');
  assert.ok(!masked.includes("Abcdef123456") && !masked.includes("SecretValue99"));
});

function probeCfg(types) {
  return {
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "chat-relay", config: { access: { type: "api-key", apiKey: "sk-secret-1" }, api: { type: "openai-chat-completions", baseUrl: "https://relay.example.com" } } },
          { providerId: "resp-relay", config: { access: { type: "api-key", apiKey: "sk-secret-2" }, api: { type: "openai-responses", baseUrl: "https://relay.example.com/v1/" } } },
          { providerId: "claude-relay", config: { access: { type: "api-key", apiKey: "sk-secret-3" }, api: { type: "anthropic-messages", baseUrl: "https://relay.example.com" } } },
          { providerId: "weird-relay", config: { access: { type: "api-key", apiKey: "sk-secret-4" }, api: { type: "future-api", baseUrl: "https://relay.example.com" } } },
        ],
      },
    },
  };
}

function probePuller(file, handler) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL });
  return { mp, calls };
}

test("probe mirrors host URL semantics: openai types never gain /v1, anthropic does", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const { mp, calls } = probePuller(file, () => ({ ok: true, status: 200 }));
  const ok1 = await mp.probeModel("chat-relay", "gemini-3.8-flash");
  assert.equal(ok1.ok, true);
  assert.equal(ok1.url, "https://relay.example.com/chat/completions");   // 回归锚：Base URL 少 /v1 时不补——宿主 createOpenAICompatible 同款，2026-11-09 OpenHub-Gemini 405 实案 */
  assert.equal(ok1.status, 200);
  assert.ok(typeof ok1.latencyMs === "number");
  const ok2 = await mp.probeModel("resp-relay", "gpt-6.1-sol");
  assert.equal(ok2.url, "https://relay.example.com/v1/responses");   // trailing slash stripped, /v1 kept as user wrote
  const ok3 = await mp.probeModel("claude-relay", "claude-sonnet-5-5");
  assert.equal(ok3.url, "https://relay.example.com/v1/messages");   // anthropic 宿主 normalize 同款补 /v1
  const bases = calls.filter((c) => { const b = JSON.parse(c.opts.body); return b.reasoning_effort === undefined && b.reasoning === undefined && (b.max_tokens === 16 || b.max_output_tokens === 16); });   // v311 起基础探测后还有 aux 档位验证请求（responses 型 aux 用嵌套 reasoning 字段），按形状定位
  assert.equal(bases.length, 3);
  const req = bases[0].opts;
  assert.equal(req.method, "POST");
  assert.equal(req.headers.Authorization, "Bearer sk-secret-1");
  assert.equal(req.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(req.body), { model: "gemini-3.8-flash", messages: [{ role: "user", content: "ping" }], max_tokens: 16, stream: false });
  const req3 = bases[2].opts;
  assert.equal(req3.headers["x-api-key"], "sk-secret-3");   // 宿主 withAnthropicAuthorizationHeader 同款双头
  assert.equal(req3.headers["anthropic-version"], "2023-06-01");
  assert.equal(req3.headers.Authorization, "Bearer sk-secret-3");
  assert.deepEqual(JSON.parse(req3.body), { model: "claude-sonnet-5-5", max_tokens: 16, messages: [{ role: "user", content: "ping" }] });
});

test("probe classifies failures and masks the error snippet", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const { mp } = probePuller(file, (url) => {
    if (url.endsWith("/chat/completions")) return { ok: false, status: 405, text: async () => '<html>405 for key sk-LiveZzzz9999</html>' };
    if (url.endsWith("/v1/messages")) return { ok: false, status: 401, text: async () => '{"error":{"message":"Invalid token sk-LiveAbcdef123456"}}' };
    if (url.endsWith("/responses")) throw Object.assign(new Error("boom"), { name: "TimeoutError" });
    return { ok: true, status: 200 };
  });
  const p405 = await mp.probeModel("chat-relay", "gemini-3.8-flash");
  assert.equal(p405.ok, false);
  assert.equal(p405.kind, "path");   // 405=路径不对（OpenHub 实案），展示宿主实际请求 URL
  assert.equal(p405.status, 405);
  assert.equal(p405.url, "https://relay.example.com/chat/completions");
  assert.ok(p405.snippet.includes("405") && !p405.snippet.includes("sk-LiveZzzz9999"));
  const p401 = await mp.probeModel("claude-relay", "claude-sonnet-5-5");
  assert.equal(p401.kind, "auth");
  assert.ok(p401.snippet.includes("sk-***") && !p401.snippet.includes("Abcdef123456"));
  const pTimeout = await mp.probeModel("resp-relay", "gpt-6.1-sol");
  assert.equal(pTimeout.kind, "timeout");
  const net = probePuller(file, () => { throw new Error("ECONNREFUSED"); });
  const pNet = await net.mp.probeModel("chat-relay", "m");
  assert.equal(pNet.kind, "network");
});

test("probe fail-closed on structural problems; plan source probes anthropic messages with oauth bearer", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const seen = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS, decryptValue: () => "plan-oauth-token",
    fetchImpl: async (url, opts) => { seen.push({ url, auth: opts.headers.Authorization }); return { ok: true, status: 200 }; },
  });
  assert.equal((await mp.probeModel("missing", "m")).kind, "provider");
  assert.equal((await mp.probeModel("weird-relay", "m")).kind, "unsupported");
  assert.equal((await mp.probeModel("chat-relay", "bad\x01id")).kind, "invalid_model");
  assert.equal((await mp.probeModel("chat-relay", "")).kind, "invalid_model");
  const plan = await mp.probeModel(PLAN_ID, "GLM-5.3-FlashX");
  assert.equal(plan.ok, true);
  assert.equal(seen[seen.length - 1].url, "https://open.bigmodel.cn/api/anthropic/v1/messages");   // 套餐源与运行协议同源（Anthropic messages）
  assert.equal(seen[seen.length - 1].auth, "Bearer plan-oauth-token");
});

/* ---------- v310 路径错配自动修复：±/v1 候选实测命中即写回 provider_config ---------- */

test("probe auto-repairs a missing /v1 base, retests and persists the fix", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const { mp, calls } = probePuller(file, (url) => {
    if (url === "https://relay.example.com/chat/completions") return { ok: false, status: 405, text: async () => "405" };   // OpenHub 实案形状
    if (url === "https://relay.example.com/v1/chat/completions") return { ok: true, status: 200 };
    throw new Error("unexpected " + url);
  });
  const r = await mp.probeModel("chat-relay", "gemini-3.8-flash");
  assert.equal(r.ok, true);
  assert.equal(r.url, "https://relay.example.com/v1/chat/completions");
  assert.deepEqual(r.repaired, { from: "https://relay.example.com", to: "https://relay.example.com/v1" });
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = saved.config.providerConfigRules.providerRules.find((p) => p.providerId === "chat-relay");
  assert.equal(rule.config.api.baseUrl, "https://relay.example.com/v1");   // 修复写回 provider_config
  assert.equal(fs.existsSync(file + ".zusage-bak"), true);   // 与 applyModels 同款滚动备份
  assert.ok(calls.some((c) => c.url === "https://relay.example.com/v1/chat/completions" && JSON.parse(c.opts.body).model === "gemini-3.8-flash"));   // 修复后按新 base 重试
});

test("probe auto-repairs an extra /v1 by stripping it (reverse direction)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const { mp } = probePuller(file, (url) => {
    if (url === "https://relay.example.com/v1/responses") return { ok: false, status: 404, text: async () => "404" };
    if (url === "https://relay.example.com/responses") return { ok: true, status: 200 };
    throw new Error("unexpected " + url);
  });
  const r = await mp.probeModel("resp-relay", "gpt-6.1-sol");
  assert.equal(r.ok, true);
  assert.deepEqual(r.repaired, { from: "https://relay.example.com/v1", to: "https://relay.example.com" });
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = saved.config.providerConfigRules.providerRules.find((p) => p.providerId === "resp-relay");
  assert.equal(rule.config.api.baseUrl, "https://relay.example.com");
});

test("probe repair discloses tried candidates when they also fail; config untouched", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const { mp } = probePuller(file, () => ({ ok: false, status: 405, text: async () => "405" }));
  const r = await mp.probeModel("chat-relay", "gemini-3.8-flash");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "path");
  assert.deepEqual(r.tried, ["https://relay.example.com/v1/chat/completions"]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule = saved.config.providerConfigRules.providerRules.find((p) => p.providerId === "chat-relay");
  assert.equal(rule.config.api.baseUrl, "https://relay.example.com");   // 未命中不写回
});

test("probe repair is single-flight per provider: one candidate test and one write for concurrent probes", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  const variantHits = [];
  const { mp } = probePuller(file, (url) => {
    if (url === "https://relay.example.com/chat/completions") return { ok: false, status: 405, text: async () => "405" };
    if (url === "https://relay.example.com/v1/chat/completions") { variantHits.push(1); return { ok: true, status: 200 }; }
    throw new Error("unexpected " + url);
  });
  const [a, b, c] = await Promise.all([
    mp.probeModel("chat-relay", "m1"),
    mp.probeModel("chat-relay", "m2"),
    mp.probeModel("chat-relay", "m3"),
  ]);
  assert.equal(variantHits.length, 7, "单飞语义：变体 URL 命中 = 1 次候选实测 + 3 次修复后重试 + 3 次 aux 档位验证（v311；候选实测单飞破坏时远大于此）");   // 候选实测单飞
  assert.ok(a.repaired && b.repaired && c.repaired, "并发探测共享同一次修复，各自重试均带 repaired 标记");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.config.providerConfigRules.providerRules.find((p) => p.providerId === "chat-relay").config.api.baseUrl, "https://relay.example.com/v1");
});

test("probe repair never touches anthropic/plan sources (no mismatch dimension)", async () => {
  const file = tmpCfgPath();
  writeCfg(file, probeCfg());
  fs.writeFileSync(CREDS, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  const urls = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL,
    credentialsPath: CREDS, decryptValue: () => "plan-oauth-token",
    fetchImpl: async (url) => { urls.push(url); return { ok: false, status: 404, text: async () => "404" }; },
  });
  const claude = await mp.probeModel("claude-relay", "claude-sonnet-5-5");   // anthropic 型宿主自动补 /v1：无 ±/v1 错配
  assert.equal(claude.kind, "path");
  assert.equal(claude.tried, undefined);
  const plan = await mp.probeModel(PLAN_ID, "GLM-5.3-FlashX");
  assert.equal(plan.kind, "path");
  assert.equal(urls.filter((u) => u.indexOf("/messages") > 0).length, 2);   // 各一次原始请求，无修复候选
  assert.ok(urls.every((u) => u.indexOf("/chat/completions") < 0));
  assert.equal(M.probeRepairCandidates("", "openai-chat-completions").length, 0);
  assert.equal(M.probeRepairCandidates("https://x", "anthropic-messages").length, 0);
  assert.deepEqual(M.probeRepairCandidates("https://x/", "openai-responses"), [{ base: "https://x/v1", url: "https://x/v1/responses" }]);
});

/* ---------- v311 辅助档位写实：values[0] wire 值被严格上游拒绝时自动修复 ---------- */

test("reasoning helpers: aux wire mapping and accepted-set parsing stop at the boundary", () => {
  assert.equal(M.auxWireValue("disabled"), "none");   // 内置两档最低 disabled 的 catch-all wire 值（宿主测试实际发送的词）
  assert.equal(M.auxWireValue("enabled"), "high");
  assert.equal(M.auxWireValue("minimal"), "minimal");
  assert.deepEqual(M.reasoningWireField("openai-chat-completions", "low"), { reasoning_effort: "low" });
  assert.deepEqual(M.reasoningWireField("openai-responses", "low"), { reasoning: { effort: "low" } });
  const real = '[{"error":{"code":400,"message":"Expected \'reasoning_effort\' to be one of: \'high\', \'low\', \'max\', \'medium\', \'minimal\'; found \'none\'.","status":"INVALID_ARGUMENT"}}]';
  const parsed = M.acceptedEffortsFromSnippet(real);
  assert.deepEqual(parsed, ["high", "low", "max", "medium", "minimal"]);   // 真实报错形状（用户实报）
  assert.equal(parsed.includes("none"), false);   // "found 'none'" 在分号之后，不是接受集成员
  assert.equal(M.acceptedEffortsFromSnippet("some other error"), null);
});

function auxProbeCfg() {
  return {
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "gem-relay", config: { access: { type: "api-key", apiKey: "sk-secret-1" }, api: { type: "openai-chat-completions", baseUrl: "https://relay.example.com/v1" } } },
        ],
      },
      modelConfigRules: {
        manualProviderModelRules: [],
        providerModelRules: [
          { modelId: "gemini-3.8-flash", providerId: "gem-relay", config: { enabled: true } },
        ],
      },
    },
  };
}

test("aux probe: default none rejected heals the ladder parsed from the error text", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const bodies = [];
  const { mp } = probePuller(file, (url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (body.reasoning_effort === undefined || body.reasoning_effort === "none") {
      return { ok: body.reasoning_effort === undefined, status: 400, text: async () => '[{"error":{"code":400,"message":"Expected \'reasoning_effort\' to be one of: \'high\', \'low\', \'max\', \'medium\', \'minimal\'; found \'none\'.","status":"INVALID_ARGUMENT"}}]' };
    }
    return { ok: true, status: 200 };
  });
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash");
  assert.equal(r.ok, true);
  assert.deepEqual(r.effortFixed, { values: ["minimal", "low", "medium", "high", "max"] });   // 梯序∩接受集
  // 基础探测不带 reasoning 字段；aux 验证发 "none" 被拒；写实验证发 "minimal"
  assert.equal(bodies[0].reasoning_effort, undefined);
  assert.equal(bodies[1].reasoning_effort, "none");
  assert.equal(bodies[2].reasoning_effort, "minimal");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash" && x.providerId === "gem-relay");
  assert.deepEqual(modelRule.config.optionSpecs.reasoningLevel.values, ["minimal", "low", "medium", "high", "max"]);   // 稀疏 values-only 写实
  assert.equal(modelRule.config.enabled, true);   // 原有键保留
  assert.equal(modelRule.config.optionSpecs.reasoningLevel.map, undefined);   // 绝不生成 map（红线）
});

test("aux probe: healthy upstream (accepts none) is left untouched", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const { mp, calls } = probePuller(file, () => ({ ok: true, status: 200 }));
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash");
  assert.equal(r.ok, true);
  assert.equal(r.effortFixed, undefined);
  assert.equal(calls.length, 2);   // 基础 + aux 验证，无写实请求
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(modelRule.config.optionSpecs, undefined);   // 无据不写
});

test("aux probe: written values[0] is validated; unparseable error falls back to per-candidate probing", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const rule = JSON.parse(fs.readFileSync(file, "utf8"));
  rule.config.modelConfigRules.providerModelRules[0].config = { enabled: true, optionSpecs: { reasoningLevel: { values: ["none", "minimal", "high"] } } };
  writeCfg(file, rule);
  const seen = [];
  const { mp } = probePuller(file, (url, opts) => {
    const effort = JSON.parse(opts.body).reasoning_effort;
    seen.push(effort === undefined ? "(base)" : effort);
    if (effort === undefined || effort === "none") return { ok: effort === undefined, status: 400, text: async () => '{"error":{"message":"Invalid reasoning_effort value."}}' };   // 无接受集可解析但点名词段
    return { ok: true, status: 200 };   // minimal 起全部可用
  });
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash");
  assert.equal(r.ok, true);
  assert.deepEqual(r.effortFixed, { values: ["minimal"] });   // 写实前 values[0]="none"（梯排序后），被拒；解析失败逐候选，minimal 首个可用
  assert.deepEqual(seen, ["(base)", "none", "minimal"]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.deepEqual(modelRule.config.optionSpecs.reasoningLevel.values, ["minimal"]);
});

test("aux probe: nothing passes fails closed with reasoning kind; config untouched", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const { mp } = probePuller(file, (url, opts) => {
    const effort = JSON.parse(opts.body).reasoning_effort;
    if (effort === undefined) return { ok: true, status: 200 };
    return { ok: false, status: 400, text: async () => '[{"error":{"message":"Expected \'reasoning_effort\' to be one of: \'high\', \'low\', \'max\', \'medium\', \'minimal\'; found \'none\'."}}]' };
  });
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "reasoning");   // 渲染端给「思考档位被上游拒绝」文案 + 接受集披露
  assert.deepEqual(r.accepted, ["high", "low", "max", "medium", "minimal"]);
  assert.equal(r.snippet.includes("sk-"), false);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(modelRule.config.optionSpecs, undefined);   // 修复不成不动配置
});

test("aux probe: un-added model heals fetchCache metadata for the follow-up apply write", async () => {
  const file = tmpCfgPath();
  const noModelRule = auxProbeCfg();
  noModelRule.config.modelConfigRules.providerModelRules = [];   // 未添加场景：无模型规则，写实只能进 fetchCache 元数据
  writeCfg(file, noModelRule);
  fs.writeFileSync(path.join(CREDS_DIR, "models-list.json"), "");   // 无消费者的历史哨兵文件，同 CREDS 走 os.tmpdir（原 /tmp 字面量在 Windows 解析为 <cwd盘>:\tmp）
  const mp = M.createModelPuller({
    customCfgPath: file,
    fetchImpl: async (url, opts) => {
      if (url.endsWith("/v1/models")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "gemini-3.8-flash", supported_efforts: ["none", "minimal", "high"] }] }) };
      const effort = JSON.parse(opts.body).reasoning_effort;
      if (effort === undefined || effort === "none") return { ok: effort === undefined, status: 400, text: async () => '[{"error":{"message":"Expected \'reasoning_effort\' to be one of: \'high\', \'low\', \'max\', \'medium\', \'minimal\'; found \'none\'."}}]' };
      return { ok: true, status: 200 };
    },
    modelsDevUrl: MODELS_DEV_TEST_URL,
  });
  await mp.fetchModels("gem-relay");   // 拉取会话建立 fetchCache（supported_efforts 含 none）
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash");
  assert.equal(r.ok, true);
  assert.deepEqual(r.effortFixed, { values: ["minimal", "low", "medium", "high", "max"] });   // 上游接受集是权威（声明里的 none 本就被拒）
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash"), undefined);   // 探测不新建规则（防与 applyModels 双写）
  const applied = await mp.applyModels("gem-relay", ["gemini-3.8-flash"]);
  assert.equal(applied.ok, true);
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = after.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash" && x.providerId === "gem-relay");
  assert.deepEqual(modelRule.config.optionSpecs.reasoningLevel.values, ["minimal", "low", "medium", "high", "max"]);   // applyModels 按修复后元数据落盘
});

/* ---------- v312 输入类型/模型能力自动匹配：目录一致性收割 + 确认流正证据实测 ---------- */

test("catalog agreement: ambiguous multi-provider hits resolve only when all agree", () => {
  const entries = M.catalogEntries({
    "a/flash-x": { id: "flash-x", modalities: { input: ["text", "image", "pdf"], output: ["text"] }, tool_call: false },
    "b/flash-x": { id: "flash-x", modalities: { input: ["text", "image", "pdf"], output: ["text"] }, tool_call: false },
  });
  assert.equal(entries.length, 2);
  assert.equal(M.matchCatalogEntry(entries, "flash-x"), null);   // 逐条匹配仍守歧义
  const caps = M.agreedCapabilities(entries, "flash-x");
  assert.deepEqual(caps.inputFormat, { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true });
  assert.equal(caps.supportsToolCall, false);   // 显式 false 负证据采纳
  assert.equal(caps.supportsJsonSchemaOutput, undefined);   // 目录缺字段不猜
  const disagree = M.catalogEntries({
    "a/flash-y": { id: "flash-y", modalities: { input: ["text"], output: ["text"] } },
    "b/flash-y": { id: "flash-y", modalities: { input: ["text", "image"], output: ["text"] } },
  });
  assert.equal(M.agreedCapabilities(disagree, "flash-y").inputFormat, undefined);   // 分歧放弃
  const gap = M.catalogEntries({
    "a/flash-z": { id: "flash-z", modalities: { input: ["text", "pdf"], output: ["text"] } },
    "b/flash-z": { id: "flash-z", tool_call: true },   // 一条缺模态证据：该字段整体放弃（tool_call 一致 false/true 与模态互不影响）
  });
  assert.equal(M.agreedCapabilities(gap, "flash-z").inputFormat, undefined);
});

test("capability probes write positive evidence only; explicit user false is never overridden", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const kinds = [];
  const { mp, calls } = probePuller(file, (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.tools) { kinds.push("toolHistory"); return { ok: true, status: 200 }; }
    if (Array.isArray(body.messages) && body.messages.length === 3) { kinds.push("midConv"); return { ok: true, status: 200 }; }
    if (body.response_format) { kinds.push("jsonSchema"); return { ok: true, status: 200 }; }
    if (Array.isArray(body.messages) && Array.isArray(body.messages[0].content)) { kinds.push("image"); return { ok: true, status: 200 }; }
    kinds.push(body.reasoning_effort === undefined ? "base" : "aux");
    return { ok: true, status: 200 };
  });
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.capabilitiesFixed, ["image", "jsonSchema", "midConv"]);
  assert.equal(r.warnings, undefined);   // stub 全 200：工具历史正常
  assert.deepEqual(kinds, ["base", "aux", "image", "jsonSchema", "midConv", "toolHistory"]);   // 顺序契约（v313 末位工具历史探测）
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash" && x.providerId === "gem-relay");
  assert.equal(modelRule.config.properties.inputFormat.supportsImage, true);
  assert.equal(modelRule.config.properties.supportsJsonSchemaOutput, true);
  assert.equal(modelRule.config.properties.supportsMidConversationSystem, true);
  assert.equal(modelRule.config.properties.supportsToolCall, undefined);

  // 用户显式 false 不被覆盖；已证实的字段不再重复探测
  const cfg2 = JSON.parse(fs.readFileSync(file, "utf8"));
  cfg2.config.modelConfigRules.providerModelRules[0].config.properties.supportsJsonSchemaOutput = false;
  writeCfg(file, cfg2);
  const seen2 = [];
  const mp2 = M.createModelPuller({
    customCfgPath: file, fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      seen2.push(body.tools ? "toolHistory" : body.response_format ? "jsonSchema" : (Array.isArray(body.messages) && body.messages.length === 3) ? "midConv" : Array.isArray(body.messages) && Array.isArray(body.messages[0].content) ? "image" : "other");
      return { ok: true, status: 200 };
    }, modelsDevUrl: MODELS_DEV_TEST_URL,
  });
  const r2 = await mp2.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(r2.capabilitiesFixed, undefined);   // image/midConv 已在规则、jsonSchema 用户显式 false：正证据全部跳过
  assert.deepEqual(seen2, ["other", "other", "toolHistory"]);   // base+aux 计 other；仅剩 toolHistory 警告级探测（无 fetchCache 会话不去重）
  const saved2 = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved2.config.modelConfigRules.providerModelRules[0].config.properties.supportsJsonSchemaOutput, false);
});

test("capability probes fail open: 4xx/network writes nothing", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const { mp } = probePuller(file, (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.tools) return { ok: true, status: 200 };   // 工具历史正常
    if (Array.isArray(body.messages) && body.messages.length === 3) return { ok: false, status: 400, text: async () => "bad" };
    if (body.response_format) return { ok: true, status: 200 };
    if (Array.isArray(body.messages) && Array.isArray(body.messages[0].content)) throw new Error("ECONNRESET");
    return { ok: true, status: 200 };
  });
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.capabilitiesFixed, ["jsonSchema"]);   // 只有正证据项写入
  assert.equal(r.warnings, undefined);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(modelRule.config.properties.inputFormat, undefined);   // 图片探测网络失败：不写
  assert.equal(modelRule.config.properties.supportsMidConversationSystem, undefined);   // 400：不写
  assert.equal(modelRule.config.properties.supportsJsonSchemaOutput, true);
});

test("capability probes only run with the caps flag and only for chat-completions", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  let capRequests = 0;
  const { mp } = probePuller(file, (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.response_format || (Array.isArray(body.messages) && (body.messages.length === 3 || Array.isArray(body.messages[0].content)))) capRequests++;
    return { ok: true, status: 200 };
  });
  await mp.probeModel("gem-relay", "gemini-3.8-flash");   // 无 caps 标志
  assert.equal(capRequests, 0);
  // 未落盘模型 + 无拉取会话：无处写实，不虚报
  const r = await mp.probeModel("gem-relay", "un-added-model", { caps: true });
  assert.equal(r.ok, true);
  assert.equal(r.capabilitiesFixed, undefined);
});

test("tool-history probe: channel rejection warns without writing config; session-deduped", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  let toolHistoryCalls = 0;
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL,
    fetchImpl: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      if (url.endsWith("/v1/models")) return { ok: true, status: 200, json: async () => ({ data: ["gemini-3.8-flash"] }) };   // 预热 fetchCache（拉取会话）
      if (body && body.tools) {
        toolHistoryCalls++;
        return { ok: false, status: 400, text: async () => '{"error":{"code":"400001","message":"Invalid request parameters."}}' };
      }
      return { ok: true, status: 200 };
    },
  });
  await mp.fetchModels("gem-relay");
  const r1 = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(r1.ok, true);   // 模型本身可达，警告不判失败
  assert.deepEqual(r1.warnings, ["toolHistory"]);
  assert.deepEqual(r1.capabilitiesFixed, ["image", "jsonSchema", "midConv"]);   // 正证据项照常实测写入
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(modelRule.config.properties.supportsJsonSchemaOutput, true);   // 正证据落盘
  assert.equal(modelRule.config.properties.supportsToolCall, undefined);   // 警告性质：toolHistory 绝不写配置（supportsToolCall:false 会让宿主对带工具请求直接报错）
  const r2 = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(toolHistoryCalls, 1, "探测结论按拉取会话去重（fetchCache 标记）");
  assert.deepEqual(r2.warnings, ["toolHistory"]);   // 去重后仍回放缓存结论
});

test("fetchModels merges agreed capabilities into meta; applyModels persists them", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const mp = M.createModelPuller({
    customCfgPath: file,
    modelsDevUrl: MODELS_DEV_TEST_URL,
    fetchImpl: async (url, opts) => {
      if (url === MODELS_DEV_TEST_URL) {
        return { ok: true, status: 200, json: async () => ({
          "a/gem-amb": { id: "gem-amb", modalities: { input: ["text", "image", "pdf"], output: ["text"] }, tool_call: false },
          "b/gem-amb": { id: "gem-amb", modalities: { input: ["text", "image", "pdf"], output: ["text"] }, tool_call: false },
        }) };
      }
      if (url.endsWith("/v1/models")) return { ok: true, status: 200, json: async () => ({ data: ["gem-amb"] }) };
      return { ok: true, status: 200 };
    },
  });
  const r = await mp.fetchModels("gem-relay");
  assert.equal(r.ok, true);
  const meta = r.metaById["gem-amb"];
  assert.deepEqual([meta.inputFormat.supportsImage, meta.inputFormat.supportsPdf, meta.supportsToolCall], [true, true, false]);
  const applied = await mp.applyModels("gem-relay", ["gem-amb"]);
  assert.equal(applied.ok, true);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gem-amb" && x.providerId === "gem-relay");
  assert.equal(modelRule.config.properties.inputFormat.supportsPdf, true);
  assert.equal(modelRule.config.properties.supportsToolCall, false);
});

/* ---------- v314 规格补全：确认流用拉取会话元数据回填缺失的窗口/输出上限 ---------- */

test("spec enrichment backfills missing contextWindow/maxOutputTokens; never overwrites", async () => {
  const file = tmpCfgPath();
  writeCfg(file, auxProbeCfg());
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL,
    fetchImpl: async (url, opts) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: true, status: 200, json: async () => ({}) };
      if (url.endsWith("/v1/models")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "gemini-3.8-flash", limit: { context: 1048576, output: 65536 } }] }) };
      return { ok: true, status: 200 };
    },
  });
  await mp.fetchModels("gem-relay");   // 拉取会话建立 meta（1048576/65536）
  const r = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.specEnriched, ["contextWindow", "maxOutputTokens"]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const modelRule = saved.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(modelRule.config.properties.contextWindow, 1048576);
  assert.equal(modelRule.config.optionSpecs.maxOutputTokens.max, 65536);   // 89642 事故的回归锁：baseline 不再落内置 128000
  assert.equal(modelRule.config.optionSpecs.reasoningLevel, undefined);   // 不越权动其它键

  // 已写值不覆盖（append-only 语义延展到补全）：窗口已有值保持，仅回填缺失的输出上限
  const before = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule0 = before.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  rule0.config.properties.contextWindow = 128000;   // 用户侧已写：绝不覆盖
  delete rule0.config.optionSpecs.maxOutputTokens;
  writeCfg(file, before);
  const r2 = await mp.probeModel("gem-relay", "gemini-3.8-flash", { caps: true });
  assert.deepEqual(r2.specEnriched, ["maxOutputTokens"]);
  const saved2 = JSON.parse(fs.readFileSync(file, "utf8"));
  const rule2 = saved2.config.modelConfigRules.providerModelRules.find((x) => x.modelId === "gemini-3.8-flash");
  assert.equal(rule2.config.properties.contextWindow, 128000);   // 中转报告值不被目录 1M 覆盖
  assert.equal(rule2.config.optionSpecs.maxOutputTokens.max, 65536);
});

/* 生产装配形态：主桥不传 env（MP 用 process.env 兜底），也不注入钥匙串句柄（经宿主资源目录解析）。 */
test("plan source: process.env.ZCODE_CREDENTIAL_SECRET is used when no env option is passed (production wiring)", async (t) => {
  const crypto = require("crypto");
  const prev = process.env.ZCODE_CREDENTIAL_SECRET;
  process.env.ZCODE_CREDENTIAL_SECRET = "process-env-secret-0123456789abcdef";
  t.after(() => { if (prev === undefined) delete process.env.ZCODE_CREDENTIAL_SECRET; else process.env.ZCODE_CREDENTIAL_SECRET = prev; });
  const key = crypto.createHash("sha256").update(process.env.ZCODE_CREDENTIAL_SECRET).digest();
  const { mp, requests, credentialsPath } = planPullerWithCredential(t, v2Credential("plan.env.token", key, "env"),
    INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"], undefined);   // 不传 env：分发器经 defaultDec 读 process.env
  bindDecryptCtx({ env: process.env, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath) });
  await Q_FOR_PULLER.ensureDefaultV2Key();
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests.map((r) => r.auth), ["Bearer plan.env.token"]);
});

test("plan source: shares the module-level host-key cache with the quota chain on the same credentials path", { skip: KEYRING_FIXTURE_SKIP }, async (t) => {
  const crypto = require("crypto");
  const osKey = crypto.randomBytes(32);
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-shared-"));
  const pkg = path.join(resources, "app.asar", "node_modules", "@napi-rs", "keyring");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(resources, "app.asar", "package.json"), "{}");
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@napi-rs/keyring", main: "index.js" }));
  fs.writeFileSync(path.join(pkg, "index.js"),
    "let opens = 0;\n" +
    "exports.AsyncEntry = class { constructor() { opens++; } async getPassword() { return " + JSON.stringify(osKey.toString("base64url")) + "; } };\n" +
    "exports.__opens = () => opens;\n");
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true, writable: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-creds-"));
  t.after(() => { delete process.resourcesPath; fs.rmSync(resources, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); });
  const credsPath = path.join(dir, "credentials.json");
  fs.writeFileSync(credsPath, JSON.stringify({ "oauth:bigmodel:access_token": v2Credential("plan.shared", osKey, "os") }));

  const entry = JSON.parse(fs.readFileSync(credsPath, "utf8"))["oauth:bigmodel:access_token"];
  bindDecryptCtx({ env: {}, credsPath, credsDir: path.dirname(credsPath), resourcesDir: resources });
  assert.equal(Q_FOR_PULLER.decryptValue(entry, null), null);   // 先经分发器触发读取（额度链同款入口）
  await Q_FOR_PULLER.ensureDefaultV2Key();
  assert.equal(Q_FOR_PULLER.decryptValue(entry, null), "plan.shared");

  const file = tmpCfgPath();
  writeCfg(file, PLAN_CFG);
  const requests = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: credsPath,
    decryptValue: INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"],   // 主桥闭包=分发器（生产形态）
    fetchImpl: async (url, o) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      requests.push({ url, auth: o && o.headers && o.headers.Authorization });
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "glm-5.3" }] }), body: null };
    },
  });
  t.after(() => { mp.dispose(); bindDecryptCtx({ env: process.env }); });
  assert.equal((await mp.listProviders()).providers.length, 1, "缓存命中：首次列表就含套餐源（传错路径会变 0）");
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
  assert.deepEqual(requests.map((r) => r.auth), ["Bearer plan.shared"]);
  const keyring = require(path.join(pkg, "index.js"));
  const keyringMod2 = require(path.join(pkg, "index.js"));
  assert.equal(globalThis.__zusageMpSharedOpens === undefined ? keyringMod2.__opens() : keyringMod2.__opens(), 1, "额度与模型拉取共用同一份缓存：只开过一次钥匙串条目");
});

test("plan source: 每次用户触达都越过取钥重试窗——钥匙串解锁后再点一次就能拉到套餐源", { skip: KEYRING_FIXTURE_SKIP }, async (t) => {
  const crypto = require("crypto");
  const osKey = crypto.randomBytes(32);
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-mp-retry-"));
  const pkg = path.join(resources, "app.asar", "node_modules", "@napi-rs", "keyring");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(resources, "app.asar", "package.json"), "{}");
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@napi-rs/keyring", main: "index.js" }));
  const state = { reads: 0, secret: null };   // 第一次读：无条目（如钥匙串还没解锁）；之后：有
  fs.writeFileSync(path.join(pkg, "index.js"),
    "exports.AsyncEntry = class { constructor() {} async getPassword() { state.reads++; return state.secret; } };\n".replace(/state\./g, "globalThis.__mpRetryState."));
  globalThis.__mpRetryState = state;
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true, writable: true });
  t.after(() => { delete process.resourcesPath; delete globalThis.__mpRetryState; fs.rmSync(resources, { recursive: true, force: true }); });

  const { mp, credentialsPath } = planPullerWithCredential(t, v2Credential("plan.retried", osKey, "os"),
    INJECTED_DECRYPT_GENERATIONS["dispatcher (quota-client decryptValue)"], {});
  bindDecryptCtx({ env: {}, credsPath: credentialsPath, credsDir: path.dirname(credentialsPath), resourcesDir: resources });
  assert.equal((await mp.listProviders()).providers.length, 0);   // 第一次：读不到钥（进冷却）
  assert.equal(state.reads, 1);
  globalThis.__mpRetryState.secret = osKey.toString("base64url");   // 钥匙串解锁了
  await new Promise((r) => setImmediate(r));                        // 等首次读取结算；planTokenOf 的 v2KeyRetryNow 随第二次列表触发
  const second = await mp.listProviders();
  assert.equal(state.reads, 2, "再点一次立即重读钥匙串，不必等 60 秒冷却");
  assert.deepEqual(second.providers.map((x) => x.id), [], "同步接口本拍还看不到刚解锁的钥");
  await new Promise((r) => setImmediate(r));
  assert.equal((await mp.listProviders()).providers.length, 1);
  assert.equal((await mp.fetchModels(PLAN_ID)).ok, true);
});

test("retro: every credentialed fetch in the bundled puller pins redirect \"error\" (only the public catalog fetch may follow)", () => {
  const { callSites, requiredModules } = require("./helpers/js-scan.cjs");
  const src = fs.readFileSync(path.join(__dirname, "..", "model-puller.cjs"), "utf8");
  /* 带凭据的请求不跟随重定向：否则 Authorization/x-api-key 会随 3xx 被带到别的源。
   * 结构锁扫拼接产物里每个 fetchImpl( 调用；各请求另有 redirect 行为断言，结构锁只是兜底。 */
  const calls = callSites(src, "fetchImpl");
  assert.ok(calls.length >= 1, "fetch 调用数: " + calls.length);   // 不钉下界：合法地增删调用不该假红
  const following = calls.filter((c) => !/redirect: "error"/.test(c.text));
  assert.equal(following.length, 1, "只有无凭据的目录请求可以跟随重定向，越界的行: " + following.map((c) => c.line).join(","));
  assert.match(following[0].text, /^fetchImpl\(url, \{ headers: headers, signal: AbortSignal\.timeout\(timeout/, "豁免的必须是无凭据目录请求");
  /* 网络入口只有注入的 fetchImpl：不得绕开它直调全局 fetch，也不得自带 http/net 模块 */
  assert.equal(callSites(src, "fetch").length, 0, "不得直调 fetch(");
  for (const mod of requiredModules(src)) {
    assert.ok(["crypto", "electron", "fs", "os", "path", "./quota-client.cjs"].includes(mod), "意外的模块依赖: " + mod);
  }
});
