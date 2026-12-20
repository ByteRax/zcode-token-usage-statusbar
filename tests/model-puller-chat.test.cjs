/* model-puller-chat.test.cjs（F）——src/puller/03 新增 chatComplete：
 * messages 装配（三协议）、max_tokens 透传、取消（预中止/在途）、system 聚合、同账号端点降级
 * （start-plan zcode.z.ai 401 → open.bigmodel.cn + GLr 换发，同一模型换端点）、失败不自动重试、
 * invalid 输入 fail-closed；并回归 completePrompt 既有语义不被本改动影响。
 * 夹具沿用 tests/model-puller-enhance.test.cjs 的形态（同仓库内按惯例各自持有，不跨文件导入）。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const M = require("../model-puller.cjs");

const MODELS_DEV_TEST_URL = "https://models.dev/api.json";

function tmpCfgPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-chat-")), "provider_config.json");
}

function sampleCfg() {
  return {
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "custom-relay", providerName: "我的中转", config: { access: { type: "api-key", apiKey: "sk-secret-1" }, api: { baseUrl: "https://relay.example.com", type: "openai-chat-completions" } } },
          { providerId: "anthropic-relay", providerName: "anthropic 型中转", config: { access: { type: "api-key", apiKey: "sk-ant-1" }, api: { baseUrl: "https://ant.example.com", type: "anthropic-messages" } } },
          { providerId: "responses-relay", providerName: "responses 型中转", config: { access: { type: "api-key", apiKey: "sk-resp-1" }, api: { baseUrl: "https://resp.example.com", type: "openai-responses" } } },
        ],
      },
    },
  };
}

function sseRes(events) {
  if (!events.some(e => e.includes('"type":"message_start"'))) events.unshift('data: {"type":"message_start","message":{"model":"srv-model","usage":{"input_tokens":7}}}\n\n');
  if (!events.some(e => e.includes('"type":"content_block_start"'))) events.splice(1, 0, 'data: {"type":"content_block_start","index":0}\n\n');
  events = events.map(e => e.replace('"type":"content_block_delta","delta"', '"type":"content_block_delta","index":0,"delta"'));
  const stop = events.findIndex(e => e.includes('"type":"message_delta"'));
  if (stop >= 0 && !events.some(e => e.includes('"type":"content_block_stop"'))) events.splice(stop, 0, 'data: {"type":"content_block_stop","index":0}\n\n');
  const enc = new TextEncoder();
  let i = 0;
  return { ok: true, status: 200, body: { getReader() { return { read: async () => (i < events.length ? { done: false, value: enc.encode(events[i++]) } : { done: true }) }; } } };
}

const SSE_OK = [
  'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"聊聊天"}}\n\n',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}\n\n',
  'data: {"type":"message_stop"}\n\n',
];

const MSGS = [
  { role: "system", content: "你是桌面宠物。" },
  { role: "user", content: "你好" },
  { role: "assistant", content: "嗯嗯" },
  { role: "user", content: "今天聊聊天气" },
];

function makePuller(file, routes, opts) {
  const calls = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    const hit = (routes || []).find((r) => typeof r.match === "function" ? r.match(url) : url === r.url);
    if (!hit) throw new Error("unexpected url " + url);
    if (hit.hangOnSignal) {
      return new Promise((resolve) => {
        const sig = requestOpts && requestOpts.signal;
        const on = () => resolve({ ok: false, status: 499, text: async () => "" });
        if (sig && sig.aborted) return on();
        if (sig) sig.addEventListener("abort", on, { once: true });
      });
    }
    if (hit.status) return { ok: false, status: hit.status, text: async () => hit.body || "", body: { cancel() { } } };
    if (hit.sse) return sseRes(hit.sse.slice());
    return { ok: true, status: 200, text: async () => JSON.stringify(hit.body) };
  };
  const mp = M.createModelPuller(Object.assign({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" }, opts || {}));
  return { mp, calls };
}

test("openai-chat-completions：messages 数组装配 + max_tokens + Bearer", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = makePuller(file, [{ match: (u) => u.indexOf("https://relay.example.com/chat/completions") === 0, body: { choices: [{ finish_reason: "stop", message: { content: " 回复 " } }], model: "srv-x", usage: { prompt_tokens: 3, completion_tokens: 2 } } }]);
  const r = await mp.chatComplete("custom-relay", "gpt-4o", MSGS, { maxTokens: 256 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, "回复");
  assert.equal(r.model, "gpt-4o");
  assert.equal(r.serverModel, "srv-x");
  assert.deepEqual(r.usage, { inputTokens: 3, outputTokens: 2, totalTokens: 5 });
  const c = calls[0];
  assert.equal(c.url, "https://relay.example.com/chat/completions");
  assert.equal(c.opts.headers.Authorization, "Bearer sk-secret-1");
  const body = JSON.parse(c.opts.body);
  assert.deepEqual(body.messages, MSGS, "messages 原样装配");
  assert.equal(body.max_tokens, 256);
  assert.equal(body.stream, false);
  assert.equal(body.temperature, undefined, "不传 temperature");
});

test("openai-responses：input 数组 + max_output_tokens", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = makePuller(file, [{ match: (u) => u.indexOf("https://resp.example.com/responses") === 0, body: { status: "completed", output_text: "resp 回复", usage: { input_tokens: 1, output_tokens: 1 } } }]);
  const r = await mp.chatComplete("responses-relay", "gpt-4o", MSGS, { maxTokens: 64 });
  assert.equal(r.ok, true);
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(body.input, MSGS);
  assert.equal(body.max_output_tokens, 64);
});

test("anthropic-messages：system 聚合顶层、messages 去掉 system、SSE 解析与 usage", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = makePuller(file, [{ match: (u) => u.indexOf("https://ant.example.com/v1/messages") === 0, sse: SSE_OK }]);
  const r = await mp.chatComplete("anthropic-relay", "glm-4.6", MSGS, { maxTokens: 100 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.text, "聊聊天");
  assert.deepEqual(r.usage, { inputTokens: 7, outputTokens: 4, totalTokens: 11 });
  const c = calls[0];
  assert.equal(c.url, "https://ant.example.com/v1/messages");
  const body = JSON.parse(c.opts.body);
  assert.equal(body.system, "你是桌面宠物。", "system 消息聚合进顶层 system 参数");
  assert.deepEqual(body.messages, MSGS.filter((m) => m.role !== "system"), "messages 只含 user/assistant");
  assert.equal(body.max_tokens, 100);
  assert.equal(body.stream, true);
});

test("invalid 输入 fail-closed：坏 messages 形状零网络", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = makePuller(file, []);
  assert.equal((await mp.chatComplete("custom-relay", "m", null)).kind, "invalid_input");
  assert.equal((await mp.chatComplete("custom-relay", "m", [])).kind, "invalid_input");
  assert.equal((await mp.chatComplete("custom-relay", "m", [{ role: "tool", content: "x" }])).kind, "invalid_input");
  assert.equal((await mp.chatComplete("custom-relay", "m", [{ role: "user" }])).kind, "invalid_input");
  assert.equal((await mp.chatComplete("custom-relay", "  ", MSGS)).kind, "invalid_model");
  assert.equal((await mp.chatComplete("unknown-relay", "m", MSGS)).kind, "provider");
  assert.equal(calls.length, 0, "全部零网络");
});

test("取消：预中止与在途中止都回 cancelled；失败不自动重试（单腿单次）", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const ctl = new AbortController();
  ctl.abort();
  const { mp, calls } = makePuller(file, [{ match: () => true, hangOnSignal: true }]);
  const r1 = await mp.chatComplete("custom-relay", "gpt-4o", MSGS, { signal: ctl.signal });
  assert.equal(r1.ok, false);
  assert.equal(r1.kind, "cancelled");
  assert.equal(calls.length, 0, "预中止零网络");
  const ctl2 = new AbortController();
  const p = mp.chatComplete("custom-relay", "gpt-4o", MSGS, { signal: ctl2.signal });
  await new Promise((r) => setTimeout(r, 10));
  ctl2.abort();
  const r2 = await p;
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "cancelled");
  const ctl3 = new AbortController();
  const { mp: mp3, calls: calls3 } = makePuller(file, [{ match: (u) => u.indexOf("relay.example.com") > 0, status: 500 }]);
  const r3 = await mp3.chatComplete("custom-relay", "gpt-4o", MSGS, { signal: ctl3.signal });
  assert.equal(r3.ok, false);
  assert.equal(r3.kind, "server");
  assert.equal(calls3.length, 1, "失败不自动重试");
});

/* ---------- 同账号端点降级（start-plan：zcode.z.ai 401 → open.bigmodel.cn + GLr） ---------- */

const GLR_LOCATION_ACCOUNT = "74117772185376524";
/* version 缺省 v1（3.19.x 宿主）；ZCode 4.2.1.11467 起宿主只读写 v2 键名（issue #998） */
function glrLocationKeyName(origin, family, accountId, team, usageScene, planType, version) {
  const v = version === undefined ? "v1" : version;
  return "project-key-location:" + v + ":" + encodeURIComponent(JSON.stringify([origin, family, accountId, team, usageScene, planType]));
}
const GLR_LOC_JSON = JSON.stringify({ organizationId: "org-9", projectId: "proj-8", apiKeyId: "key-7" });
const GLR_EXCHANGE_URL = "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-7/access_tokens";
const GLR_RUNTIME_DIR = process.platform === "win32" ? "windows-x86_64" : process.platform === "darwin" ? "darwin-arm64" : "linux-x86_64";

function chatGlrFixture(opts) {
  const o = opts || {};
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  const locKey = glrLocationKeyName("https://bigmodel.cn", "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team", o.locVersion);
  const creds = { "oauth:bigmodel:access_token": "enc:oauth-1", [locKey]: "enc:loc-1", "zcodejwttoken": "enc:session-jwt-1" };
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify(creds));
  fs.writeFileSync(path.join(dir, "telemetry-state.json"), JSON.stringify({ deviceMid: "dev-mid-1" }));
  const rt = path.join(dir, "runtime", "provider", GLR_RUNTIME_DIR, "3.19.1", "endpoint-abc", "zcode-builtin.json");
  fs.mkdirSync(path.dirname(rt), { recursive: true });
  fs.writeFileSync(rt, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "account:bigmodel-start-plan", config: { api: { type: "anthropic-messages", baseUrl: "https://zcode.z.ai/api/v1/zcode-plan/anthropic" } } },
  ] } } }));
  const decryptValue = (enc) => {
    if (enc === "enc:loc-1") return GLR_LOC_JSON;
    if (enc === "enc:session-jwt-1") return "zc-session-jwt-1";
    if (String(enc).indexOf("enc:oauth-") === 0) return "glr-oauth-1";
    return null;
  };
  const calls = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    if (url === GLR_EXCHANGE_URL) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: "ok", data: { enabled: true, accessToken: o.exchangeToken || "glr-fallback-tok" } }) };
    if (url.indexOf("/v1/messages") > 0) {
      const isZcode = url.indexOf("zcode.z.ai") > 0;
      if (isZcode && o.zcodeStatus) return { ok: false, status: o.zcodeStatus, text: async () => "", body: { cancel() { } } };
      return sseRes(SSE_OK.slice());
    }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue, hostVersion: "3.19.1" });
  return { mp, calls };
}

test("同账号端点降级：zcode.z.ai 401 → GLr 换发 → open.bigmodel.cn 同模型成功", async () => {
  const { mp, calls } = chatGlrFixture({ zcodeStatus: 401 });
  const r = await mp.chatComplete("account:bigmodel-start-plan", "GLM-5.3-Flash", MSGS, { maxTokens: 128 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.equal(r.text, "聊聊天");
  assert.equal(r.model, "GLM-5.3-Flash", "同一模型，只换端点");
  const zcodeLeg = calls.find((c) => c.url.indexOf("zcode.z.ai") > 0);
  assert.ok(zcodeLeg, "主腿 zcode.z.ai");
  assert.equal(JSON.parse(zcodeLeg.opts.body).max_tokens, 128);
  assert.ok(calls.some((c) => c.url === GLR_EXCHANGE_URL), "GLr 换发");
  const fbLeg = calls.filter((c) => c.url.indexOf("open.bigmodel.cn/api/anthropic/v1/messages") > 0);
  assert.equal(fbLeg.length, 1, "降级腿一次");
  assert.equal(fbLeg[0].opts.headers.Authorization, "Bearer glr-fallback-tok");
  assert.equal(JSON.parse(fbLeg[0].opts.body).model, "GLM-5.3-Flash");
});

/* issue #998：ZCode 4.2.1.11467 起宿主把 location 键名换代为 v2（后缀不变）并删掉 v1 键。
 * 宠物聊天的同账号端点降级走同一换发入口——v2 键名下必须照样换发降级，而不是降级腿缺席。 */
test("同账号端点降级：宿主 v2 location 键名（ZCode 4.2.1.11467）同样换发降级（issue #998）", async () => {
  const { mp, calls } = chatGlrFixture({ zcodeStatus: 401, locVersion: "v2" });
  const r = await mp.chatComplete("account:bigmodel-start-plan", "GLM-5.3-Flash", MSGS, { maxTokens: 128 });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  assert.ok(calls.some((c) => c.url === GLR_EXCHANGE_URL), "GLr 换发（v2 键名）");
  const fbLeg = calls.filter((c) => c.url.indexOf("open.bigmodel.cn/api/anthropic/v1/messages") > 0);
  assert.equal(fbLeg.length, 1, "降级腿一次");
  assert.equal(fbLeg[0].opts.headers.Authorization, "Bearer glr-fallback-tok");
});

test("zcode 会话路由带 X-Device-Mid；无降级必要（200）时只打一腿", async () => {
  const { mp, calls } = chatGlrFixture({});
  const r = await mp.chatComplete("account:bigmodel-start-plan", "GLM-5.3-Flash", MSGS);
  assert.equal(r.ok, true);
  const legs = calls.filter((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(legs.length, 1);
  assert.equal(legs[0].opts.headers["X-Device-Mid"], "dev-mid-1");
  assert.equal(legs[0].opts.headers.Authorization, "Bearer zc-session-jwt-1");
  assert.equal(calls.some((c) => c.url === GLR_EXCHANGE_URL), false, "成功腿不换发");
});

/* ---------- completePrompt 回归（既有语义不被本改动影响） ---------- */

test("completePrompt 既有语义回归：enhanceText 装配与 stripEnhanceFences 不受本改动影响", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = makePuller(file, [{ match: (u) => u.indexOf("https://relay.example.com/chat/completions") === 0, body: { choices: [{ finish_reason: "stop", message: { content: "```text\nenhanced\n```" } }] } }]);
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "user 草稿", { maxTokens: 999 });
  assert.equal(r.ok, true);
  assert.equal(r.text, "enhanced", "草稿围栏剥离语义不变");
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.messages.length, 2, "completePrompt 仍是单 system+user 两元素装配");
  assert.equal(body.messages[0].role, "system");
  assert.ok(body.messages[1].content.indexOf("user 草稿") >= 0);
  assert.equal(body.max_tokens, 999);
  assert.ok(typeof mp.chatComplete === "function", "chatComplete 在实例上导出");
});

/* 集成期补锁（主 Agent）：宠物聊天的同步「可用模型白名单」（inject-main deps.chatModels → 聊天服务对每次
 * follow/fixed 请求查表）。零联网：本用例的 fetchImpl 对任何 URL 都抛 unexpected url。凭据路径指到不存在的
 * 文件，套餐源一律无凭据（不读本机真实 ~/.zcode）。 */
test("chatModelCandidates：同步白名单——带 key 的自定义供应商 × 已声明模型；无 key 不列；无凭据的套餐源不列；可重复调", () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules[0].config.personalModelIds = ["gpt-4o", "gpt-4o-mini"];
  cfg.config.providerConfigRules.providerRules.push({ providerId: "no-key-relay", providerName: "无 key", config: { access: { type: "api-key", apiKey: "" }, api: { baseUrl: "https://nokey.example.com", type: "openai-chat-completions" }, personalModelIds: ["x-1"] } });
  fs.writeFileSync(file, JSON.stringify(cfg));
  const { mp, calls } = makePuller(file, [], { credentialsPath: path.join(path.dirname(file), "no-such-credentials.json") });
  const list = mp.chatModelCandidates();
  assert.equal(calls.length, 0, "零联网");
  const mine = list.filter((m) => m.providerId === "custom-relay").map((m) => m.modelId).sort();
  assert.deepEqual(mine, ["gpt-4o", "gpt-4o-mini"], "已声明模型进入白名单");
  assert.equal(list.some((m) => m.providerId === "no-key-relay"), false, "无 key 的供应商不列");
  assert.equal(list.some((m) => /coding-plan|start-plan/.test(String(m.providerId))), false, "无凭据的套餐源不列");
  assert.ok(list.every((m) => typeof m.providerId === "string" && m.providerId && typeof m.modelId === "string" && m.modelId), "条目形状 {providerId, modelId}");
  assert.deepEqual(mp.chatModelCandidates(), list, "可重复调、结果稳定");
  assert.equal(typeof mp.chatComplete, "function", "chatComplete 仍在实例上导出");
});

/* v593：条目带 providerName——设置页「聊天模型」下拉的分组标签（pet-lib-chat-models 原样透出）。只多这一个字段。 */
test("chatModelCandidates：条目带 providerName——取供应商显示名；无名供应商为空串；条目仍只有三个字段", () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules[0].config.personalModelIds = ["gpt-4o"];
  cfg.config.providerConfigRules.providerRules.push({ providerId: "nameless", providerName: "", config: { access: { type: "api-key", apiKey: "sk-x" }, api: { baseUrl: "https://n.example.com", type: "openai-chat-completions" }, personalModelIds: ["m-a"] } });
  fs.writeFileSync(file, JSON.stringify(cfg));
  const { mp, calls } = makePuller(file, [], { credentialsPath: path.join(path.dirname(file), "no-such-credentials.json") });
  const list = mp.chatModelCandidates();
  assert.equal(calls.length, 0, "零联网");
  const mine = list.filter((m) => m.providerId === "custom-relay");
  assert.deepEqual(mine.map((m) => m.modelId), ["gpt-4o"]);
  assert.ok(mine.every((m) => m.providerName === "我的中转"), "自定义供应商取 providerName：" + JSON.stringify(mine));
  const unnamed = list.filter((m) => m.providerId === "nameless");
  assert.deepEqual(unnamed.map((m) => m.modelId), ["m-a"]);
  assert.ok(unnamed.every((m) => m.providerName === ""), "无名供应商 → 空串：" + JSON.stringify(unnamed));
  assert.ok(list.every((m) => Object.keys(m).sort().join(",") === "modelId,providerId,providerName"), "条目只有三个字段：" + JSON.stringify(list[0]));
});
