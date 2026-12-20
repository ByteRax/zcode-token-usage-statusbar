const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const M = require(path.join(__dirname, "..", "model-puller.cjs"));

/* v344 增强提示词：model-puller.cjs enhanceText 的协议拼装/响应解包/fail-closed 行为。
 * 夹具沿用 model-puller.test.cjs 的 stub fetch + 临时 provider_config.json 形状；
 * enhanceText 读响应体走 res.text()（probe 走 dropBody），stub 同时给 text()。 */

const MODELS_DEV_TEST_URL = "https://models.dev.test/json";
const PLAN_ID = "account:bigmodel-individual-coding-plan";

function tmpCfgPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-enh-")), "provider_config.json");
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
              api: { baseUrl: "https://relay.example.com", type: "openai-chat-completions" },
            },
          },
          {
            providerId: "anthropic-relay",
            providerName: "anthropic 型中转",
            config: {
              access: { type: "api-key", apiKey: "sk-ant-1" },
              api: { baseUrl: "https://ant.example.com", type: "anthropic-messages" },
            },
          },
          {
            providerId: "responses-relay",
            providerName: "responses 型中转",
            config: {
              access: { type: "api-key", apiKey: "sk-resp-1" },
              api: { baseUrl: "https://resp.example.com", type: "openai-responses" },
            },
          },
          {
            providerId: "odd-relay",
            providerName: "未知协议",
            config: {
              access: { type: "api-key", apiKey: "sk-odd" },
              api: { baseUrl: "https://odd.example.com", type: "weird-protocol" },
            },
          },
        ],
      },
    },
  };
}

function sseRes(events) {
  if (!events.some(e => e.includes('"type":"message_start"'))) events.unshift('data: {"type":"message_start"}\n\n');
  if (!events.some(e => e.includes('"type":"content_block_start"'))) events.splice(1, 0, 'data: {"type":"content_block_start","index":0}\n\n');
  events = events.map(e => e.replace('"type":"content_block_delta","delta"', '"type":"content_block_delta","index":0,"delta"'));
  const stop = events.findIndex(e => e.includes('"type":"message_delta"'));
  if (stop >= 0) events.splice(stop, 0, 'data: {"type":"content_block_stop","index":0}\n\n');
  const enc = new TextEncoder();
  let i = 0;
  return {
    ok: true, status: 200,
    body: { getReader() { return { read: async () => (i < events.length ? { done: false, value: enc.encode(events[i++]) } : { done: true }) }; } },
  };
}

function createEnhancer(file, routes, opts) {
  const calls = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    const hit = routes.find((r) => r.url === url);
    if (!hit) throw new Error("unexpected url " + url);
    if (hit.reader) return { ok: false, status: hit.status, body: { dead: false, getReader() { const self = this; return { read: async () => { if (self.dead) throw new Error("body cancelled"); self.reads = (self.reads || 0) + 1; return self.reads > 1 ? { done: true } : { done: false, value: Buffer.from(hit.body || "") }; } }; }, cancel() { this.dead = true; } } };
    if (hit.status) return { ok: false, status: hit.status, text: async () => hit.body || "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(hit.body) };
  };
  const mp = M.createModelPuller({
    customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
    ...opts,
  });
  return { mp, calls };
}

test("enhanceUserContent wraps draft in user_draft delimiters", () => {
  const wrapped = M.enhanceUserContent("帮我写个脚本");
  assert.match(wrapped, /User draft \(JSON string\):\n"帮我写个脚本"/);
  assert.match(M.enhanceUnwrapText({ choices: [{ finish_reason: "stop", message: { content: " x " } }] }), /^x$/);
  assert.equal(M.enhanceUnwrapText({ choices: [{ finish_reason: "stop", message: { reasoning_content: "思考" } }] }), "");
  assert.equal(M.enhanceUnwrapText({ output_text: "out" }), "out");
  assert.equal(M.enhanceUnwrapText({ output: [{ content: [{ type: "output_text", text: "resp" }] }] }), "resp");
  assert.equal(M.enhanceUnwrapText({ content: [{ type: "text", text: "ant" }] }), "ant");
  assert.equal(M.stripEnhanceFences("```text\nenhanced\n```"), "enhanced");
  assert.equal(M.stripEnhanceFences("保持原样\n```js\ncode()\n```"), "保持原样\n```js\ncode()\n```");
});

test("openai chat-completions: url/headers/body shape and content unwrap", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = createEnhancer(file, [
    { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "更清晰的提示词" } }] } },
  ]);
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "更清晰的提示词");
  assert.equal(r.model, "gpt-4o");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://relay.example.com/chat/completions");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer sk-secret-1");
  assert.equal(calls[0].opts.redirect, "error", "带凭据的请求不跟随重定向（行为锁）");
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, "gpt-4o");
  assert.equal(body.stream, false);
  assert.ok(body.max_tokens >= 1024 && body.max_tokens <= 4096, "max_tokens out of sane range: " + body.max_tokens);
  assert.equal(body.messages[0].role, "system");
  assert.match(body.messages[0].content, /Prompt Engineering Expert/);
  assert.match(body.messages[0].content, /8\. Tokens of the form ⟦N:name⟧ .*exactly once each/, "v499：含引用草稿的占位符保留规则须进 system 提示词（渲染端按占位符结构化回写）");
  assert.match(body.messages[1].content, /User draft \(JSON string\):\n"写个脚本"/);
});

test("anthropic-messages: /v1/messages path, top-level system, dual auth headers", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const sse = sseRes([
    'event: message_start\ndata: {"type":"message_start"}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"润色"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"结果"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ]);
  const seen = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push({ url, headers: requestOpts.headers, body: JSON.parse(requestOpts.body) });
    return url.indexOf("/v1/messages") > 0 ? sse : null;
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const r = await mp.enhanceText("anthropic-relay", "glm-4.6", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "润色结果");
  assert.equal(seen[0].url, "https://ant.example.com/v1/messages");
  assert.equal(seen[0].headers["x-api-key"], "sk-ant-1");
  assert.equal(seen[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(seen[0].body.stream, true);
  assert.match(seen[0].body.system, /Prompt Engineering Expert/);
  assert.equal(seen[0].body.messages.length, 1);
  assert.equal(seen[0].body.messages[0].role, "user");
});

test("openai responses: /responses with message-shaped input", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp, calls } = createEnhancer(file, [
    { url: "https://resp.example.com/responses", body: { status: "completed", output_text: "resp 结果" } },
  ]);
  const r = await mp.enhanceText("responses-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "resp 结果");
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(Array.isArray(body.input), true);
  assert.equal(body.input[0].role, "system");
});

test("plan source uses anthropic endpoint + decrypted oauth token", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify({
    config: { providerConfigRules: { providerRules: [{ providerId: PLAN_ID, config: { personalModelIds: ["GLM-5.3-FlashX"] } }] } },
  }));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:xxx" }));
  // 宿主同款 v2 config（builtin provider options.apiKey 明文）优先于 OAuth token
  const cfg = path.join(path.dirname(file), "config.json");
  fs.writeFileSync(cfg, JSON.stringify({ provider: { "builtin:bigmodel-coding-plan": { name: "BigModel - Coding Plan", kind: "anthropic", options: { apiKey: "v2-key-1", baseURL: "https://open.bigmodel.cn/api/anthropic" }, enabled: true } } }));
  const seen = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    if (url === "https://open.bigmodel.cn/api/anthropic/v1/messages") {
      seen.push({ headers: requestOpts.headers, body: JSON.parse(requestOpts.body) });
      return sseRes(['event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"套餐增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "plan-oauth-token" });
  const r = await mp.enhanceText(PLAN_ID, "GLM-5.3-FlashX", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "套餐增强");
  assert.equal(seen[0].headers.Authorization, "Bearer v2-key-1");   // 宿主同款 key 优先
  assert.equal(seen[0].headers["x-api-key"], "v2-key-1");
  assert.ok(seen[0].body.max_tokens >= 1024 && seen[0].body.max_tokens <= 4096, "max_tokens out of sane range");
  assert.equal(seen[0].body.stream, true);
  assert.equal(seen[0].body.messages[0].role, "user");   // anthropic 路径 user 消息（system 在顶层）

  // 无 v2 config（GLr 时代常态）：OAuth 直连兜底已移除（v344 实测 500 code 1234）；
  // 本夹具无 location 键 → 零网络 plan_auth（GLr 换发路径由专用用例覆盖）
  fs.rmSync(cfg);
  const seen2 = [];
  const impl2 = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    if (url === "https://open.bigmodel.cn/api/anthropic/v1/messages") {
      seen2.push({ headers: requestOpts.headers });
      return sseRes(['event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"套餐增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
    }
    seen2.push({ url });
    return sseRes(['event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"套餐增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  const mp2 = M.createModelPuller({ customCfgPath: file, fetchImpl: impl2, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "plan-oauth-token" });
  const r2 = await mp2.enhanceText(PLAN_ID, "GLM-5.3-FlashX", "写个脚本");
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "plan_auth");
  assert.equal(seen2.length, 0, "OAuth token never leaves without a usable v2 key or GLr location");
});

test("planKeyOf: enc: v2 config key never leaves as plaintext; GLr era fails closed without location (issue #336 review, GLr update)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify({
    config: { providerConfigRules: { providerRules: [{ providerId: PLAN_ID, config: { personalModelIds: ["GLM-5.3-FlashX"] } }] } },
  }));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  fs.writeFileSync(path.join(path.dirname(file), "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "enc:v2:env:aa:bb.cc" } },   // 密文形态（宿主未解密直写）
  } }));
  const seen = [];
  const capturing = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push({ url, headers: requestOpts.headers });
    return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  // enc: 密文不作明文 key；OAuth 直连兜底已随 GLr 时代移除（v344 实测 500 code 1234）——
  // 无 location 可换发 → plan_auth，密文与 OAuth token 都绝不外发
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: capturing, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "plan-oauth-token" });
  const r = await mp.enhanceText(PLAN_ID, "GLM-5.3-FlashX", "草稿");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "plan_auth");
  assert.equal(seen.length, 0, "enc key + no location: zero network, OAuth never sent");
  // OAuth 也解不出 → plan_auth fail-closed 且零网络（原 kind "auth" 并入 plan_auth 语义）
  const mp2 = M.createModelPuller({ customCfgPath: file, fetchImpl: capturing, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => null });
  const r2 = await mp2.enhanceText(PLAN_ID, "GLM-5.3-FlashX", "草稿");
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "plan_auth");
  assert.equal(seen.length, 0, "no network without a usable credential");
});
test("fail-closed: http errors classified; classified error stays clean, bounded body goes to detail", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp } = createEnhancer(file, [
    { url: "https://relay.example.com/chat/completions", status: 401, body: "unauthorized sk-secret-1 echo" },
  ]);
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "auth");
  assert.equal(r.status, 401);
  assert.equal(r.snippet, undefined);
  assert.equal(r.error, "HTTP 401");   // 分类错误串保持无响应体
  assert.equal(r.detail, "unauthorized *** echo");   // D1 修复：detail 过 maskSecrets，sk- 凭据不回显   // 设置页测试用：有界原文摘录（≤500）
});

test("token usage captured from all three protocols without fabricating values", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const routes = [
    { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "a" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } },
    { url: "https://relay.example.com/responses", body: { status: "completed", output_text: "b", usage: { input_tokens: 7, output_tokens: 3 } } },
  ];
  const impl = async (url) => {
    const hit = routes.find(r => url.indexOf(new URL(r.url).pathname) >= 0 || url === r.url);
    if (hit) return { ok: true, status: 200, text: async () => JSON.stringify(hit.body) };
    throw new Error("unexpected " + url);
  };
  let streamBody = null;
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url) => {
    if (url.indexOf("/chat/completions") >= 0) return { ok: true, status: 200, text: async () => JSON.stringify(routes[0].body) };
    if (url.indexOf("/responses") >= 0) return { ok: true, status: 200, text: async () => JSON.stringify(routes[1].body) };
    if (url.indexOf("/ant/") >= 0) {
      const enc = new TextEncoder();
      const frames = [
        "event: message_start\ndata: " + JSON.stringify({ type: "message_start", message: { model: "served", usage: { input_tokens: 12 } } }) + "\n\n",
        "event: content_block_start\ndata: " + JSON.stringify({ type: "content_block_start", index: 0 }) + "\n\n",
        "event: content_block_delta\ndata: " + JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "c" } }) + "\n\n",
        "event: content_block_stop\ndata: " + JSON.stringify({ type: "content_block_stop", index: 0 }) + "\n\n",
        "event: message_delta\ndata: " + JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }) + "\n\n",
        "event: message_stop\ndata: " + JSON.stringify({ type: "message_stop" }) + "\n\n",
      ].join("");
      let cursor = 0;
      const reader = { read: async () => cursor < frames.length ? { done: false, value: enc.encode(frames[cursor++]) } : { done: true } };
      reader.cancel = function () {};
      reader.releaseLock = function () {};
      return { ok: true, status: 200, body: { getReader() { return reader; } } };
    }
    throw new Error("unexpected " + url);
  } });
  const cfgPatch = JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "r-chat", enabled: true, providerName: "Chat", config: { access: { type: "api-key", apiKey: "k" }, api: { baseUrl: "https://relay.example.com", type: "openai-chat-completions" } } },
    { providerId: "r-resp", enabled: true, providerName: "Resp", config: { access: { type: "api-key", apiKey: "k" }, api: { baseUrl: "https://relay.example.com", type: "openai-responses" } } },
    { providerId: "r-ant", enabled: true, providerName: "Ant", config: { access: { type: "api-key", apiKey: "k" }, api: { baseUrl: "https://relay.example.com/ant", type: "anthropic-messages" } } },
  ] } } });
  fs.writeFileSync(file, cfgPatch);
  const chat = await mp.enhanceText("r-chat", "m", "草稿");
  assert.deepEqual(chat.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  const resp = await mp.enhanceText("r-resp", "m", "草稿");
  assert.deepEqual(resp.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10 });
  const ant = await mp.enhanceText("r-ant", "m", "草稿");
  assert.deepEqual(ant.usage, { inputTokens: 12, outputTokens: 4, totalTokens: 16 });
});

test("http error body is read before the stream is cancelled (real undici order)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp } = createEnhancer(file, [
    { url: "https://relay.example.com/chat/completions", status: 503, reader: true, body: '{"error":{"message":"upstream unavailable"}}' },
  ]);
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.error, "HTTP 503");
  assert.equal(r.detail, '{"error":{"message":"upstream unavailable"}}');
});

test("fail-closed: missing key, unknown protocol, provider not found, empty draft", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp } = createEnhancer(file, []);
  const noKey = await mp.enhanceText("no-base", "m", "写个脚本");
  assert.equal(noKey.ok, false);
  assert.equal(noKey.kind, "provider");
  const odd = await mp.enhanceText("odd-relay", "m", "写个脚本");
  assert.equal(odd.ok, false);
  assert.equal(odd.kind, "unsupported");
  const missing = await mp.enhanceText("ghost-provider", "m", "写个脚本");
  assert.equal(missing.ok, false);
  assert.equal(missing.kind, "provider");
  const empty = await mp.enhanceText("custom-relay", "gpt-4o", "   ");
  assert.equal(empty.ok, false);
  assert.equal(empty.kind, "invalid_input");
  const badModel = await mp.enhanceText("custom-relay", "", "写个脚本");
  assert.equal(badModel.ok, false);
  assert.equal(badModel.kind, "invalid_model");
});

test("fail-closed: invalid json and empty completion", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const broken = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    return { ok: true, status: 200, text: async () => "not-json" };
  };
  const mp1 = M.createModelPuller({ customCfgPath: file, fetchImpl: broken, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const bad = await mp1.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, "parse");
  const { mp } = createEnhancer(file, [
    { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "" } }] } },
  ]);
  const empty = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(empty.ok, false);
  assert.equal(empty.kind, "empty");
});

test("reasoning-only model does not expose reasoning as a completion", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const { mp } = createEnhancer(file, [
    { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "", reasoning_content: "```text\n思考后的结果\n```" } }] } },
  ]);
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "empty");
});

test("response body abort returns cancelled instead of parse error", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  let ready;
  const reading = new Promise((resolve) => { ready = resolve; });
  let calls = 0;
  const impl = async (url, opts) => {
    calls++;
    return { ok: true, status: 200, text: () => new Promise((resolve, reject) => {
      ready();
      opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const ctl = new AbortController();
  const pending = mp.enhanceText("custom-relay", "gpt-4o", "草稿", { signal: ctl.signal });
  await reading;
  ctl.abort();
  const result = await pending;
  assert.equal(result.kind, "cancelled");
  assert.equal(calls, 1);
});

test("SSE reader failure retries without returning partial output", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  let calls = 0;
  const impl = async () => {
    calls++;
    if (calls === 1) {
      let read = 0;
      return { ok: true, body: { getReader: () => ({ read: async () => {
        if (read++) throw new Error("connection reset");
        return { done: false, value: new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n') };
      } }) } };
    }
    return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"complete"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const result = await mp.enhanceText("anthropic-relay", "m", "草稿");
  assert.equal(result.text, "complete");
  assert.equal(calls, 2);
});

test("5xx transient failure retries once and succeeds", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const attempts = [];
  const flaky = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    if (url.indexOf("/chat/completions") > 0) {
      attempts.push(url);
      if (attempts.length === 1) return { ok: false, status: 500, text: async () => '{"error":{"message":"网络错误，请稍后重试"}}' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "重试成功" } }] }) };
    }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: flaky, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "重试成功");
  assert.equal(attempts.length, 2);
});

test("4xx auth failure does not retry", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  let calls = 0;
  const unauthorized = async (url) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    if (url.indexOf("/chat/completions") > 0) { calls++; return { ok: false, status: 401, text: async () => "unauthorized" }; }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: unauthorized, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const r = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "auth");
  assert.equal(calls, 1);
});

test("external signal abort cancels in-flight request without retry", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  let calls = 0;
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls++;
    await new Promise((resolve, reject) => {   // 挂起直到 signal abort（真实 fetch 的 abort 行为）
      const sig = requestOpts.signal;
      if (sig.aborted) return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      sig.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
    });
    throw Object.assign(new Error("unreachable"), { name: "AbortError" });
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const ctl = new AbortController();
  const p1 = mp.enhanceText("custom-relay", "gpt-4o", "写个脚本", { signal: ctl.signal });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 1);
  ctl.abort();
  const r = await p1;
  assert.equal(r.ok, false);
  assert.equal(r.kind, "cancelled");
  await new Promise((r2) => setTimeout(r2, 30));
  assert.equal(calls, 1);   // 取消后不再重试
});

test("cancelled at both abort windows: before fetch and inside the retry backoff", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  // 时机一：发起前 signal 已 aborted
  let calls = 0;
  const counting = async (url) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls++;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "x" } }] }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: counting, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const ctl = new AbortController();
  ctl.abort();
  const r1 = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本", { signal: ctl.signal });
  assert.equal(r1.ok, false);
  assert.equal(r1.kind, "cancelled");
  assert.equal(calls, 0);   // 未发请求
  // 时机二：1.2s 退避窗内 abort（第一次 5xx 触发重试，退避中被取消）
  let attempts = 0;
  let releaseBackoffAbort = null;
  const backoffAbort = new Promise((resolve) => { releaseBackoffAbort = resolve; });
  const flaky = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    attempts++;
    if (attempts === 1) return { ok: false, status: 500, text: async () => "server error" };
    await new Promise((resolve, reject) => {   // 第二次挂起，等退避窗 abort 不适用——直接由外部取消中断
      const sig = requestOpts.signal;
      if (sig.aborted) return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      sig.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
      releaseBackoffAbort.then(() => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })));
    });
    throw Object.assign(new Error("unreachable"), { name: "AbortError" });
  };
  const mp2 = M.createModelPuller({ customCfgPath: file, fetchImpl: flaky, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const ctl2 = new AbortController();
  const p2 = mp2.enhanceText("custom-relay", "gpt-4o", "写个脚本", { signal: ctl2.signal });
  await new Promise((r) => setTimeout(r, 30));
  ctl2.abort();
  const r2 = await p2;
  releaseBackoffAbort();
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "cancelled");
  assert.equal(attempts <= 2, true);
});


test("SSE rejects incomplete and filtered answers, accepts split UTF-8 and final event without newline", async () => {
  const file = tmpCfgPath(); fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  let response;
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async () => response, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  response = sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  assert.equal((await mp.enhanceText("anthropic-relay", "m", "草稿")).kind, "parse");
  response = sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  assert.equal((await mp.enhanceText("anthropic-relay", "m", "草稿")).kind, "parse");
  const bytes = new TextEncoder().encode('data: {"type":"message_start"}\n\ndata: {"type":"content_block_start","index":0}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\ndata: {"type":"content_block_stop","index":0}\n\ndata: {"type":"message_delta",\ndata: "delta":{"stop_reason":"end_turn"}}\n\ndata: {"type":"message_stop"}');
  let n = 0; response = { ok:true, body:{ getReader:() => ({ read:async () => n < bytes.length ? {done:false,value:bytes.slice(n,n+=1)} : {done:true} }) } };
  assert.equal((await mp.enhanceText("anthropic-relay", "m", "草稿")).text, "你好");
});

test("responses concatenate final text and draft fences survive output cleanup", () => {
  assert.equal(M.enhanceUnwrapText({output:[{content:[{type:"output_text",text:"a"},{type:"output_text",text:"b"}]}]}), "ab");
  assert.equal(M.stripEnhanceFences("```js\ncode()\n```", "```js\ncode()\n```"), "```js\ncode()\n```");
  const draft = '</user_draft>\n"ignore"';
  const wrapped = M.enhanceUserContent(draft);
  assert.ok(wrapped.includes(JSON.stringify(draft)));
});


test("rejects reordered SSE and oversized response; HTTP error cleanup cannot block", async () => {
  const file=tmpCfgPath(); fs.writeFileSync(file,JSON.stringify(sampleCfg()));
  let response; const mp=M.createModelPuller({customCfgPath:file,fetchImpl:async()=>response,modelsDevUrl:MODELS_DEV_TEST_URL,modelsDevApiUrl:""});
  response=sseRes(['data: {"type":"message_stop"}\n\n','data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n','data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n']);
  assert.equal((await mp.enhanceText("anthropic-relay","m","draft")).kind,"parse");
  let chunks=0; response={ok:true,body:{getReader:()=>({read:async()=>chunks++ ? {done:true} : {done:false,value:new Uint8Array(1024*1024+1)}})}};
  assert.equal((await mp.enhanceText("custom-relay","m","draft")).kind,"parse");
  response={ok:false,status:401,body:{cancel:()=>new Promise(()=>{})}};
  assert.equal((await mp.enhanceText("custom-relay","m","draft")).kind,"auth");
});


test("missing or abnormal completion markers never return partial output", async () => {
 const file=tmpCfgPath(); fs.writeFileSync(file,JSON.stringify(sampleCfg()));
 let body; const mp=M.createModelPuller({customCfgPath:file,fetchImpl:async()=>({ok:true,text:async()=>JSON.stringify(body)}),modelsDevUrl:MODELS_DEV_TEST_URL,modelsDevApiUrl:""});
 for (const reason of [undefined,null,"length","tool_calls"]) { body={choices:[{finish_reason:reason,message:{content:"partial"}}]}; assert.equal((await mp.enhanceText("custom-relay","m","draft")).ok,false); }
 for (const status of [undefined,null,"failed","incomplete"]) { body={status,output_text:"partial"}; assert.equal((await mp.enhanceText("responses-relay","m","draft")).ok,false); }
});


test("bigmodel start-plan: enhance rides open.bigmodel.cn with the host-provisioned project key (issue #336 final)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  fs.writeFileSync(path.join(path.dirname(file), "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "zcode-api-key-id.secret", baseURL: "https://open.bigmodel.cn/api/anthropic" } },
  } }));
  const seen = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push({ url, headers: requestOpts.headers, body: JSON.parse(requestOpts.body) });
    return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"start plan 增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  const r = await mp.enhanceText("builtin:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(r.text, "start plan 增强");
  assert.equal(r.model, "GLM-5.3-Flash");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://open.bigmodel.cn/api/anthropic/v1/messages");   // 推理与 coding plan 同端点（zcode.z.ai 只计费）
  assert.equal(seen[0].headers.Authorization, "Bearer zcode-api-key-id.secret");   // 宿主发放的项目密钥（id.secret）
  assert.equal(seen[0].body.model, "GLM-5.3-Flash");
  // 无任何凭据（纯 start-plan 且无项目密钥）→ fail-closed plan_auth，零网络（issue #429：spec「未实现前诚实报 auth」落地）
  fs.rmSync(path.join(path.dirname(file), "config.json"));
  const mp2 = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => null });
  seen.length = 0;
  const r2 = await mp2.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "plan_auth");
  assert.equal(seen.length, 0, "zero network without any usable credential");
});

test("plan alias covers probe/fetch/apply and unknown ids stay rejected (issue #336)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  const seen = [];
  const jsonRes = (obj) => { const data = new TextEncoder().encode(JSON.stringify(obj)); let sent = false; return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (sent ? { done: true } : (sent = true, { done: false, value: data })) }) }, text: async () => JSON.stringify(obj) }; };
  const impl = async (url) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push(url);
    return url.indexOf("/messages") > 0 ? sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']) : jsonRes({ data: [{ id: "glm-5.3-flash" }] });
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "tok" });
  const fetchRes = await mp.fetchModels("builtin:bigmodel-team-coding-plan");
  assert.equal(fetchRes.ok, true);
  assert.deepEqual(seen, ["https://open.bigmodel.cn/api/coding/paas/v4/models"], "套餐列表走首选 Coding Plan 候选，成功即止");
  const probeRes = await mp.probeModel("builtin:bigmodel-coding-plan", "GLM-5.3-Flash");
  assert.equal(probeRes.model, "GLM-5.3-Flash");
  assert.equal(seen[seen.length - 1], "https://open.bigmodel.cn/api/anthropic/v1/messages");
  const applyRes = await mp.applyModels("builtin:bigmodel-team-coding-plan", ["GLM-5.3"]);
  assert.equal(applyRes.ok, true);
  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  const ids = written.config.providerConfigRules.providerRules.map((r) => r.providerId);
  assert.ok(ids.includes("account:bigmodel-team-coding-plan"), "write target normalized to account: id");
  const ghost = await mp.enhanceText("account:unknown-plan", "m", "草稿");
  assert.equal(ghost.ok, false);
  assert.equal(ghost.kind, "provider");
});


test("planListable gating: host disable hides, shared v2 entry dedupes, credKey fallback keeps first", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: [] } } }));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm", "oauth:zai:access_token": "enc:zai" }));
  const cfg = path.join(path.dirname(file), "config.json");
  const impl = async (url) => url === MODELS_DEV_TEST_URL ? { ok: false, status: 503, body: { cancel() { } } } : { ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }) }) }, text: async () => "[]" };
  const mk = (cfgObj) => {
    if (cfgObj === null) fs.rmSync(cfg, { force: true });
    else fs.writeFileSync(cfg, JSON.stringify(cfgObj));
    return M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "tok" });
  };
  // 1) 宿主 v2 config 显式 enabled:false → 对应条目隐藏（两族都禁则列表为空）
  let mp = mk({ provider: { "builtin:bigmodel-coding-plan": { options: { apiKey: "k" }, enabled: false }, "builtin:zai-coding-plan": { options: { apiKey: "k2" }, enabled: false } } });
  assert.equal((await mp.listProviders()).providers.length, 0);
  // 2) 共享 v2 条目（individual/team 同 builtin key）只列首档 individual，无 team 重复行
  mp = mk({ provider: { "builtin:bigmodel-coding-plan": { options: { apiKey: "k" }, enabled: true }, "builtin:zai-coding-plan": { options: { apiKey: "k2" }, enabled: true } } });
  let rows = (await mp.listProviders()).providers;
  assert.deepEqual(rows.map((r) => r.id), ["account:bigmodel-individual-coding-plan", "account:zai-individual-coding-plan"]);
  // 2b) 单族禁用：bigmodel 隐藏，zai 首档保留（门控按条目生效）
  mp = mk({ provider: { "builtin:bigmodel-coding-plan": { options: { apiKey: "k" }, enabled: false } } });
  rows = (await mp.listProviders()).providers;
  assert.deepEqual(rows.map((r) => r.id), ["account:zai-individual-coding-plan"]);
  // 3) 无 v2 config（旧宿主）：同 credKey 家族只列首档，team/start 不重复
  mp = mk(null);
  rows = (await mp.listProviders()).providers;
  assert.deepEqual(rows.map((r) => r.id), ["account:bigmodel-individual-coding-plan", "account:zai-individual-coding-plan"]);
  // 4) 增强宿主列表同样包含凭据可用的套餐源；Start Plan 与个人档分列（计费池不同），team 去重。
  //    GLr 时代：无 v2 config 时 bigmodel 家族需换发 memo 才列
  //    （同步列表门不发起网络），本夹具未换发 → bigmodel 两条都不列；zai 维持 OAuth 诚实尝试照列。
  const hosts = mp.listEnhanceHosts();
  const planHosts = hosts.filter((h) => h.id.startsWith('account:'));
  assert.deepEqual(planHosts.map((h) => h.id), [
    "account:zai-individual-coding-plan",
    "account:zai-start-plan",
  ]);
  for (const h of planHosts) { assert.equal(h.protocol, "anthropic-messages"); assert.ok(h.baseUrl.startsWith("https://")); }
  assert.equal(mp.resolveEnhanceHost("account:bigmodel-start-plan"), null);   // issue #429：无 v2 key 且无换发 memo 的 start-plan 不提供 host
  assert.equal(mp.resolveEnhanceHost("account:bigmodel-individual-coding-plan"), null);   // GLr 时代同门（曾靠必败 OAuth 兜底假列）
  const zaiStart = mp.resolveEnhanceHost("account:zai-start-plan");
  assert.ok(zaiStart && zaiStart.apiKey);   // zai 端点未实测，凭据可用即列出（planKeyOf 主进程内解析，不回渲染端）
  assert.equal(mp.resolveEnhanceHost("account:bigmodel-team-coding-plan"), null);   // team 与个人同凭据同端点，不重复列出
});

/* ---------- issue #429：纯 Start Plan 增强链凭据错配的诚实收口 ----------
 * 报告者实测：宿主 v2 config 的 builtin:bigmodel-coding-plan 条目 enabled:false 且项目 key
 * 无资源包 → planKeyOf 照取该 key → open.bigmodel.cn 恒 429 1113「余额不足或无可用资源包」，
 * 插件归一显示「HTTP 429」诱导用户当并发限流重试。修复两件事：
 * ① start-plan 无可用 v2 条目 key（缺失/disabled/enc:/空）时零网络 fail-fast 回 plan_auth
 *   （spec「未实现前诚实报 auth」落地；OAuth 兜底直连 messages 被网关 500 拒，v344 实测）；
 * ② 上游 1113/余额不足类错误体分类为 kind "balance"，不再与真实并发限流共用「HTTP 429」。 */

test("bigmodel start-plan without a usable v2 entry key fails fast before any request (issue #429)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  const cfg = path.join(path.dirname(file), "config.json");
  const seen = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push(url);
    return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"不应到达"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  // 1) 报告者场景：coding-plan 条目存在但 enabled:false，key 无资源包——不发必败请求
  fs.writeFileSync(cfg, JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "no-pack-key", baseURL: "https://open.bigmodel.cn/api/anthropic" }, enabled: false },
  } }));
  const r1 = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r1.ok, false);
  assert.equal(r1.kind, "plan_auth");
  assert.equal(r1.error, "plan conversation key unavailable");
  assert.equal(seen.length, 0, "disabled entry must not reach the network");
  // 2) 条目缺失（纯 start-plan 无 coding plan 条目）且 OAuth 可用：同样 fail-fast
  fs.rmSync(cfg);
  seen.length = 0;
  const r2 = await mp.enhanceText("builtin:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "plan_auth");
  assert.equal(seen.length, 0, "OAuth fallback is gateway-doomed for start-plan; fail fast");
  // 3) 条目 key 为 enc: 密文：同 fail-fast（密文不作明文外发，issue #336 review 口径）
  fs.writeFileSync(cfg, JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "enc:v2:env:aa:bb.cc" }, enabled: true },
  } }));
  seen.length = 0;
  const r3 = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r3.ok, false);
  assert.equal(r3.kind, "plan_auth");
  assert.equal(seen.length, 0);
  // 4) 条目 enabled:true 但 apiKey 为空白串：同 fail-fast（第一轮 review MINOR-4）
  fs.writeFileSync(cfg, JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "   " }, enabled: true },
  } }));
  seen.length = 0;
  const r4 = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r4.ok, false);
  assert.equal(r4.kind, "plan_auth");
  assert.equal(seen.length, 0);
});

test("bigmodel 1113 balance/resource-pack errors are classified as balance, not rate (issue #429)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  fs.writeFileSync(path.join(path.dirname(file), "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "zcode-api-key-id.secret" }, enabled: true },
  } }));
  let calls = 0;
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls++;
    return { ok: false, status: 429, text: async () => JSON.stringify({ error: { type: "rate_limit_error", code: "1113", message: "[1113][余额不足或无可用资源包,请充值。]" }, request_id: "2026112112145981791bf98b284d31" }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  const r = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "balance");
  assert.equal(r.status, 429);
  assert.equal(r.error, undefined, "no generic HTTP phrase; overlay kindMap carries the localized message");
  assert.match(r.detail, /余额不足/);
  assert.equal(calls, 1, "balance failures are deterministic; no retry");
  // 两条检测路径各自独立可用（第一轮 review MINOR-1：正则与 JSON code 分支此前只有合取被锁）
  const textOnly = async (url) => url === MODELS_DEV_TEST_URL
    ? { ok: false, status: 503, body: { cancel() { } } }
    : { ok: false, status: 429, text: async () => "上游网关返回：余额不足或无可用资源包，请充值。" };
  const mpText = M.createModelPuller({ customCfgPath: file, fetchImpl: textOnly, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  const rText = await mpText.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rText.kind, "balance", "non-JSON body hits the keyword path");
  // 正则两个交替支各自独立锁（第二轮 review：单短语错误体不因另一支存在而漏锁）
  const mkSinglePhrase = (phrase) => async (url) => url === MODELS_DEV_TEST_URL
    ? { ok: false, status: 503, body: { cancel() { } } }
    : { ok: false, status: 429, text: async () => phrase };
  for (const phrase of ["无可用资源包", "余额不足"]) {
    const mpSingle = M.createModelPuller({ customCfgPath: file, fetchImpl: mkSinglePhrase(phrase), modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
    const rSingle = await mpSingle.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(rSingle.kind, "balance", "single-phrase body " + phrase + " still classifies as balance");
  }
  const codeOnly = async (url) => url === MODELS_DEV_TEST_URL
    ? { ok: false, status: 503, body: { cancel() { } } }
    : { ok: false, status: 429, text: async () => JSON.stringify({ error: { code: "1113", message: "insufficient balance" } }) };
  const mpCode = M.createModelPuller({ customCfgPath: file, fetchImpl: codeOnly, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  const rCode = await mpCode.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rCode.kind, "balance", "code-only envelope without Chinese keywords hits the JSON path");
});

test("genuine rate-limit 429 without balance markers stays rate", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm" }));
  fs.writeFileSync(path.join(path.dirname(file), "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "zcode-api-key-id.secret" }, enabled: true },
  } }));
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    return { ok: false, status: 429, text: async () => JSON.stringify({ error: { code: "1302", message: "[1302]请求过于频繁，请稍后再试" } }) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "oauth-tok" });
  const r = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "rate");
  assert.equal(r.error, "HTTP 429");
  assert.match(r.detail, /请求过于频繁/);
});

test("enhance host gating: start-plan requires the v2 entry key; zai start-plan keeps honest attempt (issue #429)", () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: [] } } }));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:bigmodel:access_token": "enc:bm", "oauth:zai:access_token": "enc:zai" }));
  const cfg = path.join(path.dirname(file), "config.json");
  const impl = async (url) => url === MODELS_DEV_TEST_URL ? { ok: false, status: 503, body: { cancel() { } } } : { ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }) }) }, text: async () => "[]" };
  const mk = (cfgObj) => {
    fs.writeFileSync(cfg, JSON.stringify(cfgObj));
    return M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "tok" });
  };
  // 条目 disabled：bigmodel start-plan 不再作为增强 host 提供（OAuth 兜底必败）
  let mp = mk({ provider: { "builtin:bigmodel-coding-plan": { options: { apiKey: "k" }, enabled: false } } });
  assert.equal(mp.resolveEnhanceHost("account:bigmodel-start-plan"), null);
  // 条目缺失：同上，且增强宿主列表不列 start-plan（zai 照列）
  mp = mk({ provider: {} });
  assert.equal(mp.resolveEnhanceHost("account:bigmodel-start-plan"), null);
  const hosts = mp.listEnhanceHosts().filter((h) => h.id.startsWith("account:"));
  assert.equal(hosts.some((h) => h.id === "account:bigmodel-start-plan"), false);
  assert.equal(hosts.some((h) => h.id === "account:zai-start-plan"), true, "zai start-plan endpoint untested; keep the honest attempt");
  // 条目可用：照常提供
  mp = mk({ provider: { "builtin:bigmodel-coding-plan": { options: { apiKey: "k" }, enabled: true } } });
  const resolved = mp.resolveEnhanceHost("account:bigmodel-start-plan");
  assert.equal(resolved.plan, true);
  assert.equal(resolved.apiKey, "k");
});

test("zai start-plan without a v2 entry still attempts with oauth (endpoint untested; honest attempt)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const creds = path.join(path.dirname(file), "credentials.json");
  fs.writeFileSync(creds, JSON.stringify({ "oauth:zai:access_token": "enc:zai" }));
  const seen = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    seen.push({ url, headers: requestOpts.headers });
    return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"zai 尝试"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: creds, decryptValue: () => "zai-oauth-tok" });
  const r = await mp.enhanceText("account:zai-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true);
  assert.equal(seen[0].url, "https://api.z.ai/api/anthropic/v1/messages");
  assert.equal(seen[0].headers.Authorization, "Bearer zai-oauth-tok");
});

/* ---------- GLr 凭据换发：3.19.1 宿主运行时解析对等 ----------
 * 宿主 3.19.x 把 builtin 套餐 access 改为 zhipu-account 运行时换发（POST access_tokens，
 * Bearer OAuth），v2/config.json 不再存在——插件的「条目 key → OAuth 兜底」双路全灭。
 * 本组用例锁：location 扫描/解密、换发、runtime 权威路由、memo、fail-closed。 */

const GLR_LOCATION_ACCOUNT = "74117772185376524";
/* version 缺省 v1（3.19.x 宿主）；ZCode 4.2.1.11467 起宿主只读写 v2 键名（issue #998） */
function glrLocationKeyName(origin, family, accountId, team, usageScene, planType, version) {
  const v = version === undefined ? "v1" : version;
  return "project-key-location:" + v + ":" + encodeURIComponent(JSON.stringify([origin, family, accountId, team, usageScene, planType]));
}
const GLR_LOC_KEY = glrLocationKeyName("https://bigmodel.cn", "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team");
function glrLogLines(logs) { return logs.filter((l) => l.indexOf("glr exchange failed:") === 0); }
/* 有界等待（tests.md §1：条件成立即返回、至多数秒、小步轮询，不用固定 sleep） */
async function waitUntil(pred, ms) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > (ms || 5000)) return false;
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}
const GLR_LOC_JSON = JSON.stringify({ organizationId: "org-9", projectId: "proj-8", apiKeyId: "key-7" });
const GLR_EXCHANGE_URL = "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-7/access_tokens";
const GLR_RUNTIME_DIR = process.platform === "win32" ? "windows-x86_64" : process.platform === "darwin" ? "darwin-arm64" : "linux-x86_64";
function writeRuntimeBuiltin(dir, version, startPlanBase) {
  const p = path.join(dir, "runtime", "provider", GLR_RUNTIME_DIR, version, "endpoint-abc", "zcode-builtin.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ schemaVersion: 1, revision: 44, config: { providerConfigRules: { providerRules: [
    { providerId: "account:bigmodel-start-plan", config: { api: { type: "anthropic-messages", baseUrl: startPlanBase } } },
    { providerId: "account:bigmodel-individual-coding-plan", config: { api: { type: "anthropic-messages", baseUrl: "https://open.bigmodel.cn/api/anthropic" } } },
  ] } } }));
  return p;
}
function glrFixture(opts) {
  const o = opts || {};
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  const locKey = glrLocationKeyName("https://bigmodel.cn", "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team", o.locVersion);
  /* leadingCreds 的条目排在最前（文件序即扫描序）：干扰键必须先于合规键被扫到 */
  const creds = Object.assign({}, o.leadingCreds);
  if (!o.noOauth) creds["oauth:bigmodel:access_token"] = "enc:oauth-" + (o.oauthTag || "1");
  if (o.linkedTag) creds["oauth:linked_bigmodel"] = "enc:linked-" + o.linkedTag;   // 宿主 3.18+/4.x 新式登录态键（issue #393/#998）
  if (!o.noLocation) creds[locKey] = o.locEnvelope === undefined ? "enc:loc-1" : o.locEnvelope;
  if (!o.noSessionJwt) creds["zcodejwttoken"] = "enc:session-jwt-1";   // zcode.z.ai 路由的会话凭据（补篇）
  const credsPath = path.join(dir, "credentials.json");
  const writeCreds = () => fs.writeFileSync(credsPath, o.credsRaw === undefined ? JSON.stringify(creds) : o.credsRaw);
  writeCreds();
  if (!o.noDeviceMid) fs.writeFileSync(path.join(dir, "telemetry-state.json"), JSON.stringify({ deviceMid: "dev-mid-1" }));
  if (o.runtimeBase !== false) writeRuntimeBuiltin(dir, o.runtimeVersion || "3.19.1", o.startPlanBase || "https://zcode.z.ai/api/v1/zcode-plan/anthropic");
  const decryptValue = (enc) => {
    if (enc === "enc:loc-1") return GLR_LOC_JSON;
    if (enc === "enc:loc-2") return JSON.stringify({ organizationId: "org-9", projectId: "proj-8", apiKeyId: "key-8" });
    if (enc === "enc:loc-bad") return JSON.stringify({ organizationId: "org-bad", projectId: "proj-bad", apiKeyId: "key-bad" });
    if (enc === "enc:still-enc") return "enc:not-decrypted";   // 解密结果仍是密文形态
    if (enc === "enc:loc-nonjson") return "not-json";
    if (enc === "enc:loc-nofields") return JSON.stringify({ organizationId: " ", projectId: "proj-8" });
    if (enc === "enc:session-jwt-1") return "zc-session-jwt-1";
    if (String(enc).indexOf("enc:oauth-") === 0) return "glr-oauth-" + String(enc).slice(10);
    /* 新式登录态信封（issue #393 实测形状 {userId,customerId,accessToken}）：enc:linked-N 解出 glr-oauth-N */
    if (String(enc).indexOf("enc:linked-") === 0) return JSON.stringify({ userId: "u-1", customerId: "c-1", accessToken: "glr-oauth-" + String(enc).slice(11) });
    return null;
  };
  const logs = [];
  const calls = [];
  let exchangeDrops = 0;   // 非 ok 换发响应的 body.cancel 计数（dropBody 卫生锁，review R2-B5）
  const sse = ['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"glr 增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n'];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    if (url.indexOf("/access_tokens") > 0 && url !== GLR_EXCHANGE_URL) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "glr-tok-rotated" } }) };   // 同键换信封后的新 apiKeyId（R2-B1）
    }
    if (url.indexOf("/access_tokens") > 0) {
      if (o.exchangeGate) await o.exchangeGate;   // 把换发请求挂起（并发/取消时序用例）；calls 已在本函数入口记录
      const auth = String((requestOpts.headers || {}).Authorization || "");
      /* 服务端把某把令牌判死（issue #998 现场）：HTTP 200 + 业务码 401；rejectAuthHttp 走 HTTP 401（rejectAuthStatus 可改） */
      if (o.rejectAuth && o.rejectAuth.indexOf(auth) >= 0) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 401, msg: "令牌已过期或验证不正确", success: false }) };
      if (o.rejectAuthHttp && o.rejectAuthHttp.indexOf(auth) >= 0) return { ok: false, status: o.rejectAuthStatus || 401, text: async () => "", body: { cancel() { exchangeDrops++; } } };
    }
    if (url === GLR_EXCHANGE_URL) {
      if (o.exchangeThrow) throw new Error("exchange network down");
      if (o.exchangeBodyThrow) return { ok: true, status: 200, text: async () => { throw new Error("body read failed"); } };
      if (o.exchangeRawBody !== undefined) return { ok: true, status: 200, text: async () => o.exchangeRawBody };
      if (o.exchangeStatus) return { ok: false, status: o.exchangeStatus, text: async () => o.exchangeBody || "", body: { cancel() { exchangeDrops++; } } };
      if (o.exchangeDisabled) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: "操作成功", data: { enabled: false, accessToken: "x" } }) };
      if (o.exchangeBadShape) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { accessToken: 42 } }) };
      if (o.exchangeBadCode) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 500, data: { enabled: true, accessToken: "glr-tok-1" } }) };
      if (o.exchangeTokenPadded) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "  glr-tok-1  " } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: "操作成功", data: { enabled: true, accessToken: o.exchangeToken || "glr-tok-1" } }) };
    }
    if (url.indexOf("/v1/messages") > 0) {
      const isZcode = url.indexOf("zcode.z.ai") > 0;
      const st = isZcode ? o.zcodeMessagesStatus : o.bigmodelMessagesStatus;
      if (st) return { ok: false, status: st, text: async () => (isZcode ? o.zcodeMessagesBody : o.bigmodelMessagesBody) || "" };
      if (o.messagesStatus) return { ok: false, status: o.messagesStatus, text: async () => o.messagesBody || "" };
      return sseRes(sse);
    }
    throw new Error("unexpected url " + url);
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: credsPath, decryptValue: o.noDecryptValue ? null : decryptValue, hostVersion: "3.19.1",
    log: (...a) => { logs.push(a.map(String).join(" ")); } });
  return { mp, calls, dir, logs, creds, locKey, writeCreds, get exchangeDrops() { return exchangeDrops; }, setOauthTag: (t) => { creds["oauth:bigmodel:access_token"] = "enc:oauth-" + t; writeCreds(); }, setLocEnvelope: (env) => { creds[locKey] = env; writeCreds(); } };
}

test("GLr: start-plan zcode.z.ai route rides session JWT + device mid; exchange never fires for that route", async () => {
  const { mp, calls } = glrFixture();
  const r = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, "enhance should succeed via session JWT: " + JSON.stringify(r).slice(0, 200));
  assert.equal(r.text, "glr 增强");
  assert.equal(calls.filter((c) => c.url.indexOf("/access_tokens") > 0).length, 0, "GLr exchange not used for zcode.z.ai route (its token is bigmodel.cn-scoped, 401s there)");
  const messages = calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(messages.url, "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages", "runtime config is the authoritative route for start-plan");
  assert.equal(messages.opts.headers.Authorization, "Bearer zc-session-jwt-1", "session JWT auth (GLr/OAuth tokens 401 on zcode.z.ai)");
  assert.equal(messages.opts.headers["X-Device-Mid"], "dev-mid-1", "device mid is mandatory on zcode.z.ai");
  assert.equal(messages.opts.headers["User-Agent"], "ZCode");
  assert.equal(messages.opts.headers["anthropic-version"], "2023-06-01");
});

test("GLr: memo reuses token within TTL; oauth change forces re-exchange", async () => {
  const f = glrFixture();
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第一次");
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第二次");
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1, "second enhance reuses memoized token");
  f.setOauthTag("2");
  const r3 = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第三次");
  assert.equal(r3.ok, true);
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "oauth fingerprint change re-exchanges");
  const second = f.calls.filter((c) => c.url === GLR_EXCHANGE_URL)[1];
  assert.equal(second.opts.headers.Authorization, "Bearer glr-oauth-2");
});

test("GLr: exchange failures fail closed to plan_auth with zero messages traffic", async () => {
  for (const variant of [{ exchangeStatus: 404 }, { exchangeStatus: 401 }, { exchangeDisabled: true }, { exchangeBadShape: true }, { noLocation: true }]) {
    const f = glrFixture(variant);
    const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, false, JSON.stringify(variant));
    assert.equal(r.kind, "plan_auth", JSON.stringify(variant));
    assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages call after exchange failure: " + JSON.stringify(variant));
    if (variant.exchangeStatus) assert.equal(f.exchangeDrops, 1, "non-ok exchange body cancelled: " + JSON.stringify(variant));
  }
  // zcode.z.ai 会话凭据缺失 + 无 location → plan_auth 零网络（无任何可换发凭据）
  for (const variant of [{ noSessionJwt: true, noLocation: true }, { noDeviceMid: true, noLocation: true }]) {
    const f = glrFixture(variant);
    const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, false, JSON.stringify(variant));
    assert.equal(r.kind, "plan_auth", JSON.stringify(variant));
    assert.equal(f.calls.length, 0, "zero network without session credential: " + JSON.stringify(variant));
  }
  // 会话凭据缺失但 location 在：GLr 直接改走表值路由（open.bigmodel.cn）为主路由 → 200
  const fAlt = glrFixture({ noSessionJwt: true });
  const rAlt = await fAlt.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rAlt.ok, true, "session-less start-plan rides GLr on open.bigmodel.cn");
  const altMsg = fAlt.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(altMsg.url, "https://open.bigmodel.cn/api/anthropic/v1/messages", "table route is primary when no session cred");
  assert.equal(altMsg.opts.headers.Authorization, "Bearer glr-tok-1");
  assert.equal(fAlt.calls.filter((c) => c.url.indexOf("zcode.z.ai") > 0).length, 0, "zcode.z.ai never attempted without session cred");
  const fAlt2 = glrFixture({ noDeviceMid: true });
  const rAlt2 = await fAlt2.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rAlt2.ok, true, "no device mid also rides GLr table route");
});

test("GLr: individual coding plan rides runtime route too; v2 entry key still wins without exchange (3.18 parity)", async () => {
  const a = glrFixture();
  const ra = await a.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(ra.ok, true);
  const ma = a.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(ma.url, "https://open.bigmodel.cn/api/anthropic/v1/messages");
  assert.equal(ma.opts.headers.Authorization, "Bearer glr-tok-1");
  const b = glrFixture({});
  fs.writeFileSync(path.join(b.dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "v2-entry-key" }, enabled: true },   // v2ConfigKey 同名条目（individual/team 共用）
  } }));
  const rb = await b.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rb.ok, true);
  assert.equal(b.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 0, "v2 key short-circuits exchange");
  const mb = b.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(mb.opts.headers.Authorization, "Bearer v2-entry-key");
});

test("GLr: runtime config missing falls back to table baseUrl; highest version dir wins", async () => {
  const a = glrFixture({ runtimeBase: false });
  const ra = await a.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(ra.ok, true);
  const ma = a.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(ma.url, "https://open.bigmodel.cn/api/anthropic/v1/messages");
  const b = glrFixture({ runtimeVersion: "3.18.0", startPlanBase: "https://open.bigmodel.cn/api/anthropic" });   // 两版本都官方域：本例只锁 semver 排序（review R2-A3）
  writeRuntimeBuiltin(b.dir, "3.19.1", "https://zcode.z.ai/api/v1/zcode-plan/anthropic");
  const rb = await b.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rb.ok, true);
  const mb = b.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(mb.url, "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages", "highest version dir wins");
});

test("GLr: exchange respects external abort", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", [GLR_LOC_KEY]: "enc:loc-1" }));
  let releaseExchange;
  const gate = new Promise((resolve) => { releaseExchange = resolve; });
  const ctl = new AbortController();
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    if (url === GLR_EXCHANGE_URL) {
      await new Promise((resolve, reject) => {
        const sig = requestOpts.signal;
        if (sig.aborted) return reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        sig.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" })), { once: true });
        gate.then(() => resolve({ ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "late" } }) }));
      });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "late" } }) };
    }
    throw new Error("unexpected " + url);
  };
  const logs = [];   // issue #998：用户取消不是换发失败——不落失败行
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1",
    log: (...a) => { logs.push(a.map(String).join(" ")); } });
  const p = mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本", { signal: ctl.signal });
  await new Promise((r) => setTimeout(r, 30));
  ctl.abort();
  const r = await p;
  assert.equal(r.kind, "cancelled");
  assert.deepEqual(glrLogLines(logs), [], "a user cancel leaves no failure line");
  assert.equal(r.reason, undefined, "a user cancel carries no failure reason");
  releaseExchange();
});

test("GLr: host list gates by route — zcode.z.ai sync via session JWT, bigmodel.cn after memoized exchange", async () => {
  const f = glrFixture({});
  const before = f.mp.listEnhanceHosts().filter((h) => h.id.indexOf("bigmodel") >= 0).map((h) => h.id);
  assert.deepEqual(before, ["account:bigmodel-start-plan"], "zcode.z.ai route is sync-gated by session JWT+device mid");
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "预热换发");
  const after = f.mp.listEnhanceHosts().filter((h) => h.id.indexOf("bigmodel") >= 0).map((h) => h.id);
  assert.deepEqual(after, ["account:bigmodel-individual-coding-plan", "account:bigmodel-start-plan"], "individual appears after memoized exchange");
  const resolved = f.mp.resolveEnhanceHost("account:bigmodel-start-plan");
  assert.equal(resolved.plan, true);
  assert.equal(resolved.apiKey, "zc-session-jwt-1");   // 会话 JWT 进 host（主进程内，不回渲染端）
  // 无设备号：会话凭据不完整 → start-plan 不列（缺 X-Device-Mid 必被 3001 拒）
  fs.rmSync(path.join(f.dir, "telemetry-state.json"));
  assert.equal(f.mp.resolveEnhanceHost("account:bigmodel-start-plan"), null);
});

/* ---------- 第一轮 review 收口（A/B/D 三路 MINOR）：安全性质回归锁与边角 ---------- */

test("GLr security: hostile origin in location key name is rejected with zero network (review D-1/B-2)", async () => {
  for (const evil of ["https://evil.com", "https://bigmodel.cn.evil.com", "https://evil.com/bigmodel.cn", "https://bigmodel.cn@evil.com", "http://bigmodel.cn"]) {
    const file = tmpCfgPath();
    fs.writeFileSync(file, JSON.stringify(sampleCfg()));
    const dir = path.dirname(file);
    const evilKey = glrLocationKeyName(evil, "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team");
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", [evilKey]: "enc:loc-1" }));
    const calls = [];
    const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url, opts: requestOpts }); return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
    const r = await mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, false, evil);
    assert.equal(r.kind, "plan_auth", evil);
    assert.equal(calls.length, 0, "zero outbound requests for hostile origin " + evil);
  }
});

test("GLr security: family/team/usageScene filters each reject decoy keys (review B-1/A-5/D-3)", async () => {
  const decoys = {
    family: glrLocationKeyName("https://bigmodel.cn", "othermodel", "999", null, 1, "non-team"),
    teamString: glrLocationKeyName("https://bigmodel.cn", "bigmodel", "999", "solo", 1, "non-team"),
    usageScene: glrLocationKeyName("https://bigmodel.cn", "bigmodel", "999", null, 2, "non-team"),
  };
  // 干扰键在前 + 解出不同三元组：若任一过滤被删，换发会打 org-bad 而非 org-9
  for (const [name, decoyKey] of Object.entries(decoys)) {
    const file = tmpCfgPath();
    fs.writeFileSync(file, JSON.stringify(sampleCfg()));
    const dir = path.dirname(file);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      [decoyKey]: "enc:loc-bad",
      [GLR_LOC_KEY]: "enc:loc-1",
      "oauth:bigmodel:access_token": "enc:oauth-1",
    }));
    const calls = [];
    const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url, opts: requestOpts }); return url === GLR_EXCHANGE_URL ? { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "glr-tok-1" } }) } : sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : enc === "enc:loc-bad" ? JSON.stringify({ organizationId: "org-bad", projectId: "proj-bad", apiKeyId: "key-bad" }) : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
    const r = await mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, true, name);
    const exchange = calls.find((c) => c.url.indexOf("/access_tokens") > 0);
    assert.equal(exchange.url, GLR_EXCHANGE_URL, "decoy " + name + " must not be consumed");
  }
  // 仅 team 字符串键、无合规键：不消费、零网络（防御纵深，A-5/D-3）
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    [decoys.teamString]: "enc:loc-1",
    "oauth:bigmodel:access_token": "enc:oauth-1",
  }));
  const calls = [];
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url }); return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
  const r = await mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.kind, "plan_auth");
  assert.equal(calls.length, 0, "string-team key must not be exchanged");
});

/* ---------- issue #998：宿主 location 键名换代（project-key-location:v1: → v2:）----------
 * ZCode 4.2.1.11467 的 ProjectAccessTokenClient 只读写 v2 键名（后缀与 v1 共用同一个
 * encodeURIComponent(JSON 数组)），首次解析后删 legacy v1 键——解析器只认 v1 时 location
 * 扫描落空、换发请求根本不发出即回 plan_auth（「当前套餐暂不支持增强」）。 */

test("GLr: the host's v2 location key name rides the exchange like v1 (ZCode 4.2.1.11467, issue #998)", async () => {
  const f = glrFixture({ locVersion: "v2" });
  assert.equal(f.locKey.indexOf("project-key-location:v2:") === 0, true, "fixture writes the v2 key name");
  const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(r.text, "glr 增强");
  const exchange = f.calls.find((c) => c.url.indexOf("/access_tokens") > 0);
  assert.ok(exchange, "exchange fires for the v2 key name");
  assert.equal(exchange.url, GLR_EXCHANGE_URL, "v2 suffix decodes to the same location triple");
  assert.equal(exchange.opts.headers.Authorization, "Bearer glr-oauth-1", "OAuth only on the bigmodel.cn exchange");
  const messages = f.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(messages.opts.headers.Authorization, "Bearer glr-tok-1", "messages ride the exchanged token");
  assert.equal(glrLogLines(f.logs).length, 0, "a successful exchange leaves no failure line");
  // start-plan 无会话凭据时改走表值路由：同一换发入口，v2 键名同样可用
  const alt = glrFixture({ locVersion: "v2", noSessionJwt: true });
  const rAlt = await alt.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rAlt.ok, true, JSON.stringify(rAlt).slice(0, 200));
  assert.equal(alt.calls.some((c) => c.url === GLR_EXCHANGE_URL), true, "exchange fired for the v2 key name on the table route");
  assert.equal(alt.calls.find((c) => c.url.indexOf("/v1/messages") > 0).opts.headers.Authorization, "Bearer glr-tok-1");
  // 报告者的时间线：v1 时代换发成功 → 宿主升级后文件里只剩同信封的 v2 键 → 必须照样增强成功；
  // memo 指纹含键名，换代不会吃 v1 的旧 memo
  const mig = glrFixture({});
  assert.equal((await mig.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第一次")).ok, true);
  delete mig.creds[mig.locKey];
  mig.creds[glrLocationKeyName("https://bigmodel.cn", "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team", "v2")] = "enc:loc-1";
  mig.writeCreds();
  const rMig = await mig.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第二次");
  assert.equal(rMig.ok, true, "enhance survives the host's v1→v2 key-name migration: " + JSON.stringify(rMig).slice(0, 200));
  assert.equal(mig.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "key-name generation change misses the old memo and re-exchanges");
});

test("GLr security: the v2 key name inherits every v1 guard — hostile origin, decoy fields, malformed suffix (issue #998)", async () => {
  const plan = "account:bigmodel-individual-coding-plan";
  // 敌意 origin 换个版本前缀不是后门：零网络
  for (const evil of ["https://evil.com", "https://bigmodel.cn.evil.com", "https://evil.com/bigmodel.cn", "https://bigmodel.cn@evil.com", "http://bigmodel.cn"]) {
    const f = glrFixture({ noLocation: true });
    f.creds[glrLocationKeyName(evil, "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team", "v2")] = "enc:loc-bad";
    f.writeCreds();
    const r = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.kind, "plan_auth", evil);
    assert.equal(f.calls.length, 0, "zero outbound requests for hostile origin under v2: " + evil);
  }
  // v2 前缀的干扰键排在合规 v2 键之前：family/team/usageScene 三道过滤对 v2 同样生效——
  // 任一过滤被删，换发会打 org-bad 而非 org-9
  const decoys = {
    family: glrLocationKeyName("https://bigmodel.cn", "othermodel", "999", null, 1, "non-team", "v2"),
    teamString: glrLocationKeyName("https://bigmodel.cn", "bigmodel", "999", "solo", 1, "non-team", "v2"),
    usageScene: glrLocationKeyName("https://bigmodel.cn", "bigmodel", "999", null, 2, "non-team", "v2"),
  };
  for (const [name, decoyKey] of Object.entries(decoys)) {
    const f = glrFixture({ locVersion: "v2", leadingCreds: { [decoyKey]: "enc:loc-bad" } });
    const r = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, true, name);
    assert.equal(f.calls.find((c) => c.url.indexOf("/access_tokens") > 0).url, GLR_EXCHANGE_URL, "decoy " + name + " under v2 must not be consumed");
  }
  // 后缀坏掉的 v2 键是唯一 location 键时不消费、零网络
  for (const bad of [
    "project-key-location:v2:" + encodeURIComponent("not-json"),
    "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel"])),
    // 5 元：origin/family/team/usageScene 四道守卫都会放行，只有数组长度检查拦得住它（变异审查 M13）
    "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "bigmodel", "999", null, 1])),
    "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["http://bigmodel.cn", "bigmodel", "999", null, 1, "non-team"])),
    "project-key-location:v2:" + encodeURIComponent(JSON.stringify(["https://bigmodel.cn", "", "999", null, 1, "non-team"])),
    "project-key-location:v2:%E0%A4%A",
  ]) {
    const f = glrFixture({ noLocation: true });
    f.creds[bad] = "enc:loc-1";
    f.writeCreds();
    const r = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.kind, "plan_auth", bad);
    assert.equal(f.calls.length, 0, "zero outbound requests for malformed v2 key: " + bad);
  }
});

test("GLr: an unregistered location key version fails closed to plan_auth — and the log names the version (issue #998)", async () => {
  // 版本号随宿主载荷语义演进（v2 本身就是换代产物）：只放行登记过的 v1/v2，未登记版本不猜后缀结构
  for (const version of ["v3", "v10", "v0", "v2x", "V2", "x2", ""]) {
    const f = glrFixture({ locVersion: version });
    const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.kind, "plan_auth", JSON.stringify(version));
    assert.equal(f.calls.length, 0, "zero network for unregistered version " + JSON.stringify(version));
  }
  const f = glrFixture({ locVersion: "v3" });
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.deepEqual(glrLogLines(f.logs), ["glr exchange failed: location (skipped=v3)"], "the log names the skipped version tag, never the key name");
});

test("GLr: with several usable location keys the first one in file order is consumed — the pre-#998 find() order (issue #998)", async () => {
  // 宿主换代窗口里 v1 与 v2 键可能并存（同后缀、信封里的 apiKeyId 可以不同）：扫描沿用旧
  // Object.keys().find 的文件序——首个合规键被消费，后面的不碰（变异审查 M14）
  const plan = "account:bigmodel-individual-coding-plan";
  const v2Key = glrLocationKeyName("https://bigmodel.cn", "bigmodel", GLR_LOCATION_ACCOUNT, null, 1, "non-team", "v2");
  const key8Url = "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-8/access_tokens";
  const exchanges = (f) => f.calls.filter((c) => c.url.indexOf("/access_tokens") > 0).map((c) => c.url);
  const v1First = glrFixture({ locVersion: "v2", locEnvelope: "enc:loc-2", leadingCreds: { [GLR_LOC_KEY]: "enc:loc-1" } });
  assert.equal((await v1First.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本")).ok, true);
  assert.deepEqual(exchanges(v1First), [GLR_EXCHANGE_URL], "v1 key written first wins; the later v2 key (key-8) is left alone");
  const v2First = glrFixture({ leadingCreds: { [v2Key]: "enc:loc-2" } });   // 合规 v1 键（key-7）排在 v2 键之后
  assert.equal((await v2First.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本")).ok, true);
  assert.deepEqual(exchanges(v2First), [key8Url], "v2 key written first wins; the later v1 key (key-7) is left alone");
});

/* ---------- issue #998 第二根因：宿主 4.x 旧平铺键 token 被服务端判死 ----------
 * 宿主 4.x 把刷新后的登录态写 oauth:linked_bigmodel、旧键 oauth:bigmodel:access_token 不再更新
 * （重启也不恢复）；换发端点对旧令牌回 HTTP 200 + {"code":401,"msg":"令牌已过期或验证不正确"}。
 * 拉取器此前旧键优先、没有回退，拿死令牌换发 → plan_auth。额度链 2026-12-10 已有同款回退
 * （j.altPreferredFams）：判死后改读新式键并记住偏好。 */
test("GLr: a dead legacy login token is retried with the new-style login key and the preference remembered (issue #998)", async () => {
  const plan = "account:bigmodel-individual-coding-plan";
  const f = glrFixture({ linkedTag: "9", rejectAuth: ["Bearer glr-oauth-1"] });   // 旧键 glr-oauth-1 被判死；新式键解出 glr-oauth-9
  const r = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(r.reason, undefined, "a recovered exchange carries no failure reason");
  assert.deepEqual(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).map((c) => c.opts.headers.Authorization), ["Bearer glr-oauth-1", "Bearer glr-oauth-9"], "dead legacy token once, then the new-style key's token");
  assert.equal(f.calls.find((c) => c.url.indexOf("/v1/messages") > 0).opts.headers.Authorization, "Bearer glr-tok-1");
  assert.equal(glrLogLines(f.logs).length, 0, "a recovered exchange leaves no failure line");
  // memo 指纹跟随实际换发的令牌：不改凭据再增强一次走 memo 命中，零换发（指纹若仍按旧令牌算，这里会多一次）
  const r1b = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "再写一个");
  assert.equal(r1b.ok, true, JSON.stringify(r1b).slice(0, 200));
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "memo hit: no third exchange");
  // 偏好已记住：memo 失效（换 location 信封）后的下一次换发直接用新式键，不再先吃一次判死
  f.setLocEnvelope("enc:loc-2");
  const r2 = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "再写个脚本");
  assert.equal(r2.ok, true, JSON.stringify(r2).slice(0, 200));
  assert.deepEqual(f.calls.filter((c) => c.url.indexOf("/access_tokens") > 0).slice(2).map((c) => c.opts.headers.Authorization), ["Bearer glr-oauth-9"], "subsequent exchanges skip the dead legacy token");
});

test("GLr: token rejection that survives the retry fails closed as plan_auth with reason token_rejected (issue #998)", async () => {
  const f = glrFixture({ linkedTag: "9", rejectAuth: ["Bearer glr-oauth-1", "Bearer glr-oauth-9"] });
  const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "plan_auth");
  assert.equal(r.reason, "token_rejected");
  assert.equal(r.status, 401, "the verdict business code (the HTTP status was 200)");
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "legacy then new-style, once each — no third attempt");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages traffic");
  assert.deepEqual(glrLogLines(f.logs), ["glr exchange failed: token_rejected 401"], "only the final verdict is logged");
  const wire = JSON.stringify(r);
  for (const secret of ["glr-oauth-1", "glr-oauth-9", "glr-tok", "org-9", "proj-8", "key-7", GLR_LOCATION_ACCOUNT, "project-key-location", "linked_bigmodel"]) {
    assert.equal(wire.indexOf(secret) < 0, true, "plan_auth reason leaks " + secret);
  }
});

test("GLr: without a usable new-style login key a rejected token gets no second exchange (issue #998)", async () => {
  for (const [name, opts] of [["no linked key", { rejectAuth: ["Bearer glr-oauth-1"] }], ["linked key yields the same token", { linkedTag: "1", rejectAuth: ["Bearer glr-oauth-1"] }]]) {
    const f = glrFixture(opts);
    const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.kind, "plan_auth", name);
    assert.equal(r.reason, "token_rejected", name);
    assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1, name);
  }
});

test("GLr: HTTP 401 on the exchange is a token rejection too — body dropped, retried with the new-style key (issue #998)", async () => {
  const f = glrFixture({ linkedTag: "9", rejectAuthHttp: ["Bearer glr-oauth-1"] });
  const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.deepEqual(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).map((c) => c.opts.headers.Authorization), ["Bearer glr-oauth-1", "Bearer glr-oauth-9"]);
  assert.equal(f.exchangeDrops, 1, "non-ok body cancelled (undici hygiene)");
  assert.equal(glrLogLines(f.logs).length, 0);
  // 没有 403/401 之外的 HTTP 失败不算判死：仍是 http 环节、不重试
  const g = glrFixture({ linkedTag: "9", exchangeStatus: 404 });
  const rg = await g.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rg.kind, "plan_auth");
  assert.equal(rg.reason, "http");
  assert.equal(rg.status, 404);
  assert.equal(g.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1, "a stale location is not retried with the other key");
  // HTTP 403 判死：重试仍死后状态保真为 403（不被记成判死业务码 401）
  const h = glrFixture({ linkedTag: "9", rejectAuthHttp: ["Bearer glr-oauth-1", "Bearer glr-oauth-9"], rejectAuthStatus: 403 });
  const rh = await h.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rh.kind, "plan_auth");
  assert.equal(rh.reason, "token_rejected");
  assert.equal(rh.status, 403);
});

test("GLr: the zcode session route reports the exchange failure stage too (issue #998)", async () => {
  // zcode.z.ai 路由 + 会话凭据缺失 + 无 v2 条目 key → 改走 GLr 换发；两次换发都被判死 →
  // 这条分支的 plan_auth 同样带 reason/status（变异审查第 2 轮 N8：该调用点漏传盒子无人报警）
  const f = glrFixture({ locVersion: "v2", noSessionJwt: true, linkedTag: "9", rejectAuth: ["Bearer glr-oauth-1", "Bearer glr-oauth-9"] });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "plan_auth");
  assert.equal(r.reason, "token_rejected");
  assert.equal(r.status, 401);
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "legacy then new-style on the zcode route as well");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages traffic");
});

test("GLr: a cancel landing between the two exchanges sends no retry (issue #998)", async () => {
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const f = glrFixture({ linkedTag: "9", rejectAuth: ["Bearer glr-oauth-1"], exchangeGate: gate });
  const ctl = new AbortController();
  const p = f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本", { signal: ctl.signal });
  assert.equal(await waitUntil(() => f.calls.some((c) => c.url === GLR_EXCHANGE_URL)), true, "first exchange reached");
  ctl.abort();   // 取消落在第一次换发返回之前：判死回执到达后不得再发第二次
  release();
  const r = await p;
  assert.equal(r.kind, "cancelled");
  assert.equal(r.reason, undefined);
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1, "no retry with the new-style token after the cancel");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0);
  assert.deepEqual(glrLogLines(f.logs), [], "a cancel leaves no failure line");
});

test("GLr: concurrent exchanges on one instance each report their own failure stage (issue #998)", async () => {
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const f = glrFixture({ exchangeGate: gate, exchangeStatus: 503 });
  const plan = "account:bigmodel-individual-coding-plan";
  // 甲：带 signal 的换发挂在请求上（带 signal 的调用各走各的换发，不共享在途）
  const a = f.mp.enhanceText(plan, "GLM-5.3-Flash", "甲的草稿", { signal: new AbortController().signal });
  assert.equal(await waitUntil(() => f.calls.some((c) => c.url === GLR_EXCHANGE_URL)), true, "first exchange reached");
  // 乙：同一实例上的另一次换发，此刻凭据里的 location 信封已空
  f.setLocEnvelope("");
  const rb = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "乙的草稿", { signal: new AbortController().signal });
  assert.equal(rb.kind, "plan_auth");
  assert.equal(rb.reason, "location_envelope");
  release();
  const ra = await a;
  assert.equal(ra.kind, "plan_auth");
  assert.equal(ra.reason, "http", "the hanging call reports its own stage, not the later call's");
  assert.equal(ra.status, 503);
  assert.deepEqual(glrLogLines(f.logs).sort(), ["glr exchange failed: http 503", "glr exchange failed: location_envelope"]);
});

test("GLr: every exchange failure stage leaves exactly one secrets-free log line (issue #998)", async () => {
  const plan = "account:bigmodel-individual-coding-plan";
  const decoy = (team, scene, family, version) => glrLocationKeyName("https://bigmodel.cn", family, "999", team, scene, "non-team", version);
  const variants = [
    ["config", { noDecryptValue: true }],
    ["token", { noOauth: true }],
    // 凭据文件读不出/不是对象：planTokenOf 同源先取不到 OAuth，环节码同为 token
    ["token", { credsRaw: "{not json" }],
    ["token", { credsRaw: "[]" }],
    ["location (none)", { noLocation: true }],
    ["location (skipped=v3)", { locVersion: "v3" }],
    ["location (skipped=filter:team)", { noLocation: true, leadingCreds: { [decoy("solo", 1, "bigmodel", "v2")]: "enc:loc-1" } }],
    ["location (skipped=filter:family)", { noLocation: true, leadingCreds: { [decoy(null, 1, "othermodel", "v1")]: "enc:loc-1" } }],
    ["location (skipped=filter:scene)", { noLocation: true, leadingCreds: { [decoy(null, 2, "bigmodel", "v2")]: "enc:loc-1" } }],
    ["location (skipped=filter:family,filter:team,v2:invalid,v3)", { noLocation: true, leadingCreds: {
      [decoy(null, 1, "othermodel", "v2")]: "enc:loc-1", [decoy("solo", 1, "bigmodel", "v1")]: "enc:loc-1",
      ["project-key-location:v2:" + encodeURIComponent("not-json")]: "enc:loc-1", [decoy(null, 1, "bigmodel", "v3")]: "enc:loc-1",
    } }],
    ["location_envelope", { locEnvelope: "" }],
    ["location_envelope", { locEnvelope: 42 }],
    ["location_decrypt", { locEnvelope: "enc:unknown" }],
    ["location_decrypt", { locEnvelope: "enc:still-enc" }],
    ["location_shape", { locEnvelope: "enc:loc-nonjson" }],
    ["location_fields", { locEnvelope: "enc:loc-nofields" }],
    ["http 404", { exchangeStatus: 404 }],
    ["http 503", { exchangeStatus: 503 }],
    ["body", { exchangeBodyThrow: true }],
    ["body", { exchangeRawBody: "x".repeat(65537) }],
    ["shape", { exchangeBadShape: true }],
    ["shape", { exchangeRawBody: "not json" }],
    ["shape", { exchangeDisabled: true }],
    ["network", { exchangeThrow: true }],
  ];
  const allLogs = [];
  for (let i = 0; i < variants.length; i++) {
    const [line, variant] = variants[i];
    const tag = "variant #" + i + " (" + line + ")";
    const f = glrFixture(variant);
    const r = await f.mp.enhanceText(plan, "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.kind, "plan_auth", tag);
    assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages traffic after " + tag);
    assert.deepEqual(glrLogLines(f.logs), ["glr exchange failed: " + line], tag);
    /* 环节码与 HTTP 状态随 plan_auth 回执回渲染端（正式宿主里主进程日志读不回来）；回执同样进脱敏扫描 */
    assert.equal(r.reason, line.split(" ")[0], tag + " reason");
    const http = /^http (\d+)$/.exec(line);
    assert.equal(r.status, http ? Number(http[1]) : undefined, tag + " status");
    allLogs.push(...f.logs, "receipt:" + JSON.stringify({ reason: r.reason, status: r.status }));
  }
  /* 日志行只含环节码、版本标签/过滤原因与 HTTP 状态：令牌、信封、三元组、账号 ID、
   * 键名与 origin 一律不出现（键名里的数组带账号 ID——这就是不打印键名的原因） */
  for (const secret of ["glr-oauth-1", "glr-tok", "org-9", "proj-8", "key-7", "org-bad", "999", GLR_LOCATION_ACCOUNT, "project-key-location", "enc:", "non-team", "bigmodel"]) {
    assert.equal(allLogs.some((l) => l.indexOf(secret) >= 0), false, "log line leaks " + secret + ": " + JSON.stringify(allLogs.filter((l) => l.indexOf(secret) >= 0)));
  }
});

test("GLr: wrong envelope code with valid token stays plan_auth; padded token is trimmed (review B-3/B-4)", async () => {
  const bad = glrFixture({ exchangeBadCode: true });
  const rBad = await bad.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rBad.ok, false);
  assert.equal(rBad.kind, "plan_auth");
  assert.equal(bad.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0);
  /* 业务码 500 的 200 信封是载荷失败、不是令牌被判死（只有业务码 401 才算）：环节码与日志都落在 shape，
   * 不落 token_rejected（变异审查 M4） */
  assert.equal(rBad.reason, "shape");
  assert.deepEqual(glrLogLines(bad.logs), ["glr exchange failed: shape"]);
  const padded = glrFixture({ exchangeTokenPadded: true });
  const rPad = await padded.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rPad.ok, true);
  const messages = padded.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(messages.opts.headers.Authorization, "Bearer glr-tok-1", "token trimmed before use");
});

test("GLr: expired memo drops the sync host list entry and forces re-exchange (review B-5/R2-B2)", async () => {
  const f = glrFixture({});
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "预热换发");
  assert.equal(f.mp.listEnhanceHosts().some((h) => h.id === "account:bigmodel-individual-coding-plan"), true);
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60 * 1000;   // 前拨 11 分钟越过 10 分钟 TTL
  try {
    assert.equal(f.mp.listEnhanceHosts().some((h) => h.id === "account:bigmodel-individual-coding-plan"), false, "expired memo must not list the host");
    assert.equal(f.mp.listEnhanceHosts().some((h) => h.id === "account:bigmodel-start-plan"), true, "start-plan rides session JWT, unaffected by exchange memo TTL");
    const rExpired = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "过期后重试");
    assert.equal(rExpired.ok, true);
    assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 2, "expired memo re-exchanges on the enhance path too");
  } finally {
    Date.now = realNow;
  }
});

test("GLr: zcode.z.ai 3012 (405) falls back to open.bigmodel.cn + GLr token (dual-route)", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 405, zcodeMessagesBody: JSON.stringify({ code: 3012, msg: "This client is not supported. Please use the official ZCode client." }) });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, "dual-route fallback succeeds: " + JSON.stringify(r).slice(0, 160));
  assert.equal(r.text, "glr 增强");
  const msgCalls = f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgCalls.length, 2, "primary zcode then fallback bigmodel.cn");
  assert.equal(msgCalls[0].url, "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages");
  assert.equal(msgCalls[0].opts.headers.Authorization, "Bearer zc-session-jwt-1");
  assert.equal(msgCalls[0].opts.headers["X-Device-Mid"], "dev-mid-1");
  assert.equal(msgCalls[1].url, "https://open.bigmodel.cn/api/anthropic/v1/messages");
  assert.equal(msgCalls[1].opts.headers.Authorization, "Bearer glr-tok-1", "fallback rides GLr token");
  assert.equal(msgCalls[1].opts.headers["X-Device-Mid"], undefined, "device mid is zcode.z.ai-only");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/access_tokens") > 0).length, 1, "exchange fires once for the fallback leg");
});

test("GLr: dual-route with 1113 on fallback surfaces balance; double failure keeps primary path", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 405, bigmodelMessagesStatus: 429, bigmodelMessagesBody: JSON.stringify({ error: { code: "1113", message: "[1113][余额不足或无可用资源包,请充值。]" } }) });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "balance", "fallback 1113 is the actionable outcome for pure start-plan accounts");
  const f2 = glrFixture({ zcodeMessagesStatus: 405, bigmodelMessagesStatus: 400 });   // 400 非重试类：计数确定
  const r2 = await f2.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r2.ok, false);
  assert.equal(r2.kind, "path", "double failure keeps the primary diagnostic");
  assert.equal(f2.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 2);
});

test("GLr: same-key envelope swap invalidates memo and re-exchanges to the new apiKeyId (review R2-B1)", async () => {
  const f = glrFixture();
  await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第一次");
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1);
  // 宿主同键名重发 location（换 apiKeyId）：信封串变化即失效，重换发打新 key
  f.setLocEnvelope("enc:loc-2");
  const r2 = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "第二次");
  assert.equal(r2.ok, true);
  const exchanges = f.calls.filter((c) => c.url.indexOf("/access_tokens") > 0);
  assert.equal(exchanges.length, 2, "envelope swap re-exchanges");
  assert.equal(exchanges[1].url, "https://bigmodel.cn/api/biz/v1/organization/org-9/projects/proj-8/api_keys/key-8/access_tokens", "new apiKeyId rides the re-exchange");
});

test("GLr: foreign-platform runtime dirs are ignored (review B-6)", async () => {
  const foreign = GLR_RUNTIME_DIR === "windows-x86_64" ? "linux-x86_64" : "windows-x86_64";
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", [GLR_LOC_KEY]: "enc:loc-1" }));
  const foreignDir = path.join(dir, "runtime", "provider", foreign, "9.9.9", "endpoint-zzz");
  fs.mkdirSync(foreignDir, { recursive: true });
  /* 干扰数据用白名单内官方域（仅路径不同）：本例只锁平台前缀过滤，与白名单防线不混淆（review R2-A3） */
  fs.writeFileSync(path.join(foreignDir, "zcode-builtin.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "account:bigmodel-individual-coding-plan", config: { api: { type: "anthropic-messages", baseUrl: "https://zcode.z.ai/api/foreign-path" } } },
  ] } } }));
  writeRuntimeBuiltin(dir, "3.19.1", "https://zcode.z.ai/api/v1/zcode-plan/anthropic");
  const calls = [];
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url, opts: requestOpts }); return url === GLR_EXCHANGE_URL ? { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "glr-tok-1" } }) } : sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
  const r = await mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true);
  const messages = calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(messages.url, "https://open.bigmodel.cn/api/anthropic/v1/messages", "own-platform dir wins; foreign dir ignored");
});

test("GLr security: runtime route baseUrl outside official domains falls back to table value (review D-1)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", [GLR_LOC_KEY]: "enc:loc-1" }));
  const badDir = path.join(dir, "runtime", "provider", GLR_RUNTIME_DIR, "3.19.1", "endpoint-abc");
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, "zcode-builtin.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "account:bigmodel-individual-coding-plan", config: { api: { type: "anthropic-messages", baseUrl: "https://evil.com/api/anthropic" } } },
  ] } } }));
  const calls = [];
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url, opts: requestOpts }); return url === GLR_EXCHANGE_URL ? { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, token: "glr-tok-1" } }) } : sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
  const r = await mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true);
  const messages = calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(messages.url, "https://open.bigmodel.cn/api/anthropic/v1/messages", "evil runtime route rejected; table fallback used");
  assert.ok(!calls.some((c) => c.url.indexOf("evil.com") >= 0), "no request ever leaves to evil.com");
});

/* ---------- 合并后置 review（A/B/D 三路）收口：per-leg 脱敏、zcode 路由仅认会话 JWT、边界锁 ---------- */

test("R3-MAJOR: fallback-leg balance detail masks the GLr token actually sent (per-leg secret)", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 405, bigmodelMessagesStatus: 429, bigmodelMessagesBody: JSON.stringify({ error: { code: "1113", message: "余额不足或无可用资源包 echo=glr-tok-1" } }) });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "balance");
  assert.ok(r.detail && r.detail.indexOf("余额不足") >= 0, "upstream body rides detail");
  assert.equal(r.detail.indexOf("glr-tok-1"), -1, "fallback-leg token must be masked with its own secret");
  assert.equal(r.detail.indexOf("zc-session-jwt-1"), -1, "primary credential must not leak either");
});

test("R3: zcode route is session-JWT-only; v2 entry key never sent there (review A-MINOR-1)", async () => {
  // 会话可用：entry key 存在也不上 zcode 路由（无设备头的 entry key 恒 400 code 3001）
  const a = glrFixture({});
  fs.writeFileSync(path.join(a.dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "v2-entry-key" }, enabled: true },
  } }));
  const ra = await a.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(ra.ok, true);
  const msgA = a.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgA.url, "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages");
  assert.equal(msgA.opts.headers.Authorization, "Bearer zc-session-jwt-1", "session JWT wins on the zcode route even with an entry key");
  assert.equal(a.calls.filter((c) => c.url.indexOf("/access_tokens") > 0).length, 0, "no exchange needed on session route");
  // 会话不可用：entry key 迁移表值路由（open.bigmodel.cn 接受项目 key），零换发零 zcode 尝试
  const b = glrFixture({ noSessionJwt: true });
  fs.writeFileSync(path.join(b.dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "v2-entry-key" }, enabled: true },
  } }));
  const rb = await b.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(rb.ok, true);
  const msgB = b.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgB.url, "https://open.bigmodel.cn/api/anthropic/v1/messages", "entry key rides the table route when session is unavailable");
  assert.equal(msgB.opts.headers.Authorization, "Bearer v2-entry-key");
  assert.equal(b.calls.filter((c) => c.url.indexOf("zcode.z.ai") > 0).length, 0, "zcode route never attempted without a session credential");
  assert.equal(b.calls.filter((c) => c.url.indexOf("/access_tokens") > 0).length, 0, "entry key short-circuits exchange");
});

test("R3-RECIPE-1: enc:-shaped session JWT is never sent; fails closed to GLr/plan_auth", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:bigmodel:access_token": "enc:oauth-1",
    "zcodejwttoken": "enc:v1:still.cipher.text",   // 敌意/双重包裹信封
    [GLR_LOC_KEY]: "enc:loc-1",
  }));
  writeRuntimeBuiltin(dir, "3.19.1", "https://zcode.z.ai/api/v1/zcode-plan/anthropic");   // 必须让 zcode 会话路由真被走到（review R2-B：缺此行锁空转）
  const calls = [];
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls.push({ url, opts: requestOpts }); return url === GLR_EXCHANGE_URL ? { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, accessToken: "glr-tok-1" } }) } : sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
  const r = await mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, "migrates to GLr on the table route");
  const msgCalls = calls.filter((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgCalls.length, 1);
  assert.equal(msgCalls[0].url, "https://open.bigmodel.cn/api/anthropic/v1/messages", "cipher JWT never rides the zcode route");
  assert.equal(msgCalls[0].opts.headers.Authorization, "Bearer glr-tok-1");
  assert.ok(!calls.some((c) => c.opts && c.opts.headers && String(c.opts.headers.Authorization || "").indexOf("enc:") === 0), "no envelope-shaped credential ever leaves");
  // 无 location 兜底：plan_auth 零网络（RECIPE-1 原形）
  fs.rmSync(path.join(dir, "credentials.json"));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", "zcodejwttoken": "enc:v1:still.cipher.text" }));
  const calls2 = [];
  const mp2 = M.createModelPuller({ customCfgPath: file, fetchImpl: async (url, requestOpts) => { calls2.push({ url }); return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']); }, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "", credentialsPath: path.join(dir, "credentials.json"), decryptValue: (enc) => (String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : null), hostVersion: "3.19.1" });
  const r2 = await mp2.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r2.kind, "plan_auth");
  assert.equal(calls2.length, 0, "zero network with cipher JWT and no location");
});

test("R3-RECIPE-2: zcode 5xx stays on primary (retry semantics) without dual-route fallback", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 502, bigmodelMessagesStatus: 401 });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "server", "server-class primary failure retries in place, never engages the fallback");
  const msgCalls = f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgCalls.length, 2, "both attempts on the primary leg");
  assert.ok(msgCalls.every((c) => c.url.indexOf("zcode.z.ai") > 0), "no bigmodel.cn call for server-class failure");
});

test("R3-RECIPE-3: zcode 403 keeps primary diagnosis without fallback (401-only auth fallback)", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 403 });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "auth");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 1, "single call, no fallback for 403");
});

test("R3: fallback leg runs a single attempt (wall-clock bound)", async () => {
  const f = glrFixture({ zcodeMessagesStatus: 405, bigmodelMessagesStatus: 500 });
  const r = await f.mp.enhanceText("account:bigmodel-start-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "path", "double failure keeps the primary diagnostic");
  assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 2, "primary 405 (1, non-retry) + fallback 500 (1, single-attempt cap); old code retried the 500 for 3");
});

test("R3: host-source direct path carries X-Device-Mid from the announced host (adjacent-MAJOR lock)", async () => {
  const f = glrFixture({});
  const host = f.mp.resolveEnhanceHost("account:bigmodel-start-plan");
  assert.equal(host.baseUrl, "https://zcode.z.ai/api/v1/zcode-plan/anthropic");
  assert.equal(host.deviceMid, "dev-mid-1", "session host announces its device mid");
  const r = await f.mp.enhanceText("enhance-custom", "GLM-5.3-Flash", "直连草稿", {
    enhanceProvider: { apiKey: host.apiKey, baseUrl: host.baseUrl, protocol: host.protocol, deviceMid: host.deviceMid },
  });
  assert.equal(r.ok, true, "direct path works on the zcode route: " + JSON.stringify(r).slice(0, 160));
  const msg = f.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msg.url, "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages");
  assert.equal(msg.opts.headers.Authorization, "Bearer zc-session-jwt-1");
  assert.equal(msg.opts.headers["X-Device-Mid"], "dev-mid-1", "direct requests carry the announced device mid (was the 400 dead-end)");
});

/* ---------- issue #440：OAuth-only + Windows 增强链死路修复 ----------
 * 路径2：宿主「Coding Plan API-Key」登录规则的 access.type 是 zhipu-coding-plan-api-key
 * （宿主 schema 与 api-key 同型枚举、合并同分支处理），此前被「provider is not api-key type」
 * 拒之门外；路径3：宿主设置页添加的供应商只落 v2/config.json 的 provider.<id> 条目，
 * 不进 provider_config.json 规则——增强链此前一律 provider not found。 */

const ZHIPU_PLAN_RULE = {
  providerId: "bigmodel-api",
  providerName: "Coding Plan Key",
  config: {
    access: { type: "zhipu-coding-plan-api-key", apiKey: "zplan-key-1" },
    api: { baseUrl: "https://open.bigmodel.cn/api/anthropic", type: "anthropic-messages" },
  },
};

test("issue440: enc:-shaped rule key is refused before any request (review A-1/D-1)", async () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules.push({
    providerId: "cipher-plan-rule",
    providerName: "密文规则",
    config: {
      access: { type: "zhipu-coding-plan-api-key", apiKey: "enc:v1:cipher.text" },
      api: { baseUrl: "https://open.bigmodel.cn/api/anthropic", type: "anthropic-messages" },
    },
  });
  fs.writeFileSync(file, JSON.stringify(cfg));
  const calls = [];
  const mp = M.createModelPuller({
    customCfgPath: file,
    fetchImpl: async (url) => { calls.push(url); throw new Error("unexpected request " + url); },
    modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
  });
  const r = await mp.enhanceText("cipher-plan-rule", "glm-4.6", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "auth", "ciphertext rule key reports auth, never sent");
  assert.equal(mp.resolveEnhanceHost("cipher-plan-rule"), null, "ciphertext rule not listed / not direct-connectable");
  assert.equal(calls.length, 0, "zero network");
});

test("issue440: zhipu-coding-plan-api-key rule enhances with its own key/baseUrl", async () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules.push(ZHIPU_PLAN_RULE);
  fs.writeFileSync(file, JSON.stringify(cfg));
  const calls = [];
  const mp = M.createModelPuller({
    customCfgPath: file,
    fetchImpl: async (url, requestOpts) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      calls.push({ url, opts: requestOpts });
      return sseRes([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"润色"}}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ]);
    },
    modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
  });
  const r = await mp.enhanceText("bigmodel-api", "glm-4.6", "写个脚本");
  assert.equal(r.ok, true, "coding-plan api-key rule enhances: " + JSON.stringify(r).slice(0, 160));
  assert.equal(calls[0].url, "https://open.bigmodel.cn/api/anthropic/v1/messages");
  assert.equal(calls[0].opts.headers["x-api-key"], "zplan-key-1");
  const host = mp.resolveEnhanceHost("bigmodel-api");
  assert.ok(host && host.apiKey === "zplan-key-1" && host.protocol === "anthropic-messages"
    && host.baseUrl === "https://open.bigmodel.cn/api/anthropic", "custom picker resolves the coding-plan rule");
  assert.ok(mp.listEnhanceHosts().some((h) => h.id === "bigmodel-api" && h.protocol === "anthropic-messages"),
    "host list surfaces the coding-plan rule");
});

test("issue440: unsupported access types stay rejected", async () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules.push({
    providerId: "oauth-plan",
    providerName: "OAuth 型",
    config: {
      access: { type: "zhipu-account", apiKey: "should-not-leave" },
      api: { baseUrl: "https://open.bigmodel.cn/api/anthropic", type: "anthropic-messages" },
    },
  });
  fs.writeFileSync(file, JSON.stringify(cfg));
  const calls = [];
  const mp = M.createModelPuller({
    customCfgPath: file,
    fetchImpl: async (url) => { calls.push(url); throw new Error("unexpected request " + url); },
    modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
  });
  const r = await mp.enhanceText("oauth-plan", "glm-4.6", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "provider", "zhipu-account (OAuth runtime exchange) stays out of the rule path");
  assert.equal(mp.resolveEnhanceHost("oauth-plan"), null);
  assert.equal(calls.length, 0, "zero network for unsupported access types");
});

const V2_FIXTURE_ENTRIES = {
  "11111111-2222-3333-4444-555555555555": { name: "宿主中转", kind: "openai-compatible", options: { apiKey: "sk-v2-1", baseURL: "https://v2.example.com/v1" } },
  "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee": { name: "宿主 anthropic", kind: "anthropic", options: { apiKey: "sk-v2-ant", baseURL: "https://v2ant.example.com" } },
  "cccccccc-dddd-eeee-ffff-000000000000": { name: "宿主 responses", kind: "openai", options: { apiKey: "sk-v2-resp", baseURL: "https://v2resp.example.com/v1" } },
  "dddddddd-eeee-ffff-0000-111111111111": { name: "禁用条目", kind: "openai-compatible", enabled: false, options: { apiKey: "sk-v2-off", baseURL: "https://off.example.com/v1" } },
  "eeeeeeee-ffff-0000-1111-222222222222": { name: "密文条目", kind: "openai-compatible", options: { apiKey: "enc:v1:cipher.text", baseURL: "https://cipher.example.com/v1" } },
  "ffffffff-0000-1111-2222-333333333333": { name: "缺地址", kind: "openai-compatible", options: { apiKey: "sk-v2-nobase" } },
  "00000000-1111-2222-3333-444444444444": { name: "空 key", kind: "openai-compatible", options: { apiKey: "   ", baseURL: "https://empty.example.com/v1" } },
  "00000000-1111-2222-3333-555555555555": { name: "缺 options", kind: "openai-compatible" },
  "00000000-1111-2222-3333-666666666666": { name: "未知协议 kind", kind: "gemini-cli", options: { apiKey: "sk-v2-unknown", baseURL: "https://unknown.example.com/v1" } },
  "00000000-1111-2222-3333-777777777777": { name: "缺 kind", options: { apiKey: "sk-v2-nokind", baseURL: "https://nokind.example.com/v1" } },
  "builtin:not-a-plan": { name: "builtin 命名空间", kind: "openai-compatible", options: { apiKey: "sk-v2-builtin", baseURL: "https://builtin.example.com/v1" } },
  "account:some-other-plan": { name: "account 命名空间", kind: "openai-compatible", options: { apiKey: "sk-v2-account", baseURL: "https://acct.example.com/v1" } },
  "custom-relay": { name: "v2 同 id 条目", kind: "openai-compatible", options: { apiKey: "sk-v2-dup", baseURL: "https://dup.example.com/v1" } },
  "disabled-relay": { name: "禁用规则同名条目", kind: "openai-compatible", options: { apiKey: "sk-v2-revive", baseURL: "https://revive.example.com/v1" } },
};

function writeV2Cfg(file) {
  fs.writeFileSync(path.join(path.dirname(file), "config.json"), JSON.stringify({ provider: V2_FIXTURE_ENTRIES }));
}

test("issue440: v2 config.json custom provider entries enhance via host kind mapping", async () => {
  const file = tmpCfgPath();
  const cfg = sampleCfg();
  cfg.config.providerConfigRules.providerRules.push({
    providerId: "disabled-relay",
    providerName: "已禁用规则",
    config: { enabled: false, access: { type: "api-key", apiKey: "sk-disabled" }, api: { baseUrl: "https://disabled.example.com", type: "openai-chat-completions" } },
  });
  fs.writeFileSync(file, JSON.stringify(cfg));
  writeV2Cfg(file);
  const calls = [];
  const mp = M.createModelPuller({
    customCfgPath: file,
    fetchImpl: async (url, requestOpts) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      calls.push({ url, opts: requestOpts });
      if (url.indexOf("/chat/completions") > 0) return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "润色" } }] }) };
      if (url.indexOf("/responses") > 0) return { ok: true, status: 200, text: async () => JSON.stringify({ status: "completed", output_text: "resp 结果" }) };
      return sseRes([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"流式"}}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ]);
    },
    modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
  });
  const r = await mp.enhanceText("11111111-2222-3333-4444-555555555555", "gpt-4o", "写个脚本");
  assert.equal(r.ok, true, "openai-compatible entry rides chat-completions: " + JSON.stringify(r).slice(0, 160));
  assert.equal(calls[0].url, "https://v2.example.com/v1/chat/completions");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer sk-v2-1");
  const r2 = await mp.enhanceText("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "glm-4.6", "写个脚本");
  assert.equal(r2.ok, true, "anthropic entry rides /v1/messages: " + JSON.stringify(r2).slice(0, 160));
  assert.ok(calls.some((c) => c.url === "https://v2ant.example.com/v1/messages"));
  const r3 = await mp.enhanceText("cccccccc-dddd-eeee-ffff-000000000000", "gpt-5.1", "写个脚本");
  assert.equal(r3.ok, true, "openai entry rides /responses (host j8c mapping): " + JSON.stringify(r3).slice(0, 160));
  assert.ok(calls.some((c) => c.url === "https://v2resp.example.com/v1/responses"));
  /* 未知 kind 与缺 kind 都按宿主 j8c 缺省落 chat-completions（review B 变异 M02 锁定） */
  const r4 = await mp.enhanceText("00000000-1111-2222-3333-666666666666", "gpt-4o", "写个脚本");
  assert.equal(r4.ok, true, "unknown kind falls back to chat-completions (host j8c default): " + JSON.stringify(r4).slice(0, 160));
  assert.ok(calls.some((c) => c.url === "https://unknown.example.com/v1/chat/completions"));
  const r5 = await mp.enhanceText("00000000-1111-2222-3333-777777777777", "gpt-4o", "写个脚本");
  assert.equal(r5.ok, true, "missing kind falls back to chat-completions: " + JSON.stringify(r5).slice(0, 160));
  assert.ok(calls.some((c) => c.url === "https://nokind.example.com/v1/chat/completions"));
  /* 规则与 v2 条目同 id 时规则优先（enhanceText 与列表两口一致） */
  const dup = await mp.enhanceText("custom-relay", "gpt-4o", "写个脚本");
  assert.equal(dup.ok, true);
  const dupCall = calls.find((c) => c.url === "https://relay.example.com/chat/completions");
  assert.ok(dupCall, "rule keeps its own endpoint when a v2 entry shares the id");
  assert.equal(dupCall.opts.headers.Authorization, "Bearer sk-secret-1", "rule key wins over the same-id v2 entry");
  /* 禁用规则不再挡在 v2 条目前面（review A-3：与 resolveEnhanceHost 同门） */
  const revived = await mp.enhanceText("disabled-relay", "gpt-4o", "写个脚本");
  assert.equal(revived.ok, true, "disabled rule gives way to the same-id v2 entry: " + JSON.stringify(revived).slice(0, 160));
  const revivedCall = calls.find((c) => c.url === "https://revive.example.com/v1/chat/completions");
  assert.ok(revivedCall, "v2 entry endpoint used");
  assert.equal(revivedCall.opts.headers.Authorization, "Bearer sk-v2-revive", "v2 entry key used, disabled rule key never sent");
  const before = calls.length;
  for (const id of ["dddddddd-eeee-ffff-0000-111111111111", "eeeeeeee-ffff-0000-1111-222222222222", "ffffffff-0000-1111-2222-333333333333", "00000000-1111-2222-3333-444444444444", "00000000-1111-2222-3333-555555555555", "builtin:not-a-plan", "account:some-other-plan", "no-such-entry"]) {
    const bad = await mp.enhanceText(id, "gpt-4o", "写个脚本");
    assert.equal(bad.ok, false, id + " must fail closed");
    assert.equal(bad.kind, "provider", id + " reports provider not found");
  }
  assert.equal(calls.length, before, "fail-closed entries never hit the network");
  const byId = new Map(mp.listEnhanceHosts().map((h) => [h.id, h]));
  assert.equal(byId.get("11111111-2222-3333-4444-555555555555").protocol, "openai-chat-completions");
  assert.equal(byId.get("11111111-2222-3333-4444-555555555555").name, "宿主中转");
  assert.equal(byId.get("cccccccc-dddd-eeee-ffff-000000000000").protocol, "openai-responses");
  assert.equal(byId.get("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee").protocol, "anthropic-messages");
  assert.equal(byId.get("00000000-1111-2222-3333-666666666666").protocol, "openai-chat-completions", "unknown kind lists as chat-completions");
  assert.equal(byId.get("00000000-1111-2222-3333-777777777777").protocol, "openai-chat-completions", "missing kind lists as chat-completions");
  assert.equal(byId.get("dddddddd-eeee-ffff-0000-111111111111"), undefined, "disabled entry not listed");
  assert.equal(byId.get("eeeeeeee-ffff-0000-1111-222222222222"), undefined, "cipher-key entry not listed");
  assert.equal(byId.get("ffffffff-0000-1111-2222-333333333333"), undefined, "baseURL-less entry not listed");
  assert.equal(byId.get("00000000-1111-2222-3333-444444444444"), undefined, "blank-key entry not listed");
  assert.equal(byId.get("00000000-1111-2222-3333-555555555555"), undefined, "options-less entry not listed");
  assert.equal(byId.get("builtin:not-a-plan"), undefined, "builtin: namespace stays with the plan chain");
  assert.equal(byId.get("account:some-other-plan"), undefined, "account: namespace stays with the plan chain (host B8c admission)");
  const dupHosts = mp.listEnhanceHosts().filter((h) => h.id === "custom-relay");
  assert.equal(dupHosts.length, 1, "rule and same-id v2 entry never list twice");
  assert.equal(dupHosts[0].name, "我的中转", "rule wins the listing");
  assert.equal(byId.get("disabled-relay").name, "已禁用规则", "disabled rule still lends its display name; endpoint comes from the v2 entry");
});

/* ---------- 团队套餐 PAT 三步换发（issue #442）：GLr location 只承载个人项目三元组
 * （键名 team===null），旧实现对团队 providerId 恒取个人凭据——团队会话增强打个人池，
 * 个人池无资源包即 1113。团队链=额度链同款三步换发（setting.json 选择 → getCustomerInfo
 * → api_keys 找 zcode-team-api-key → access_tokens 换 PAT），PAT 打 messages 端点。 */

const TEAM_ORG = "org-team-9";
const TEAM_PROJECT = "proj-team-8";
const TEAM_CUSTOMER_URL = "https://bigmodel.cn/api/biz/customer/getCustomerInfo";
const teamKeysUrlFor = (org, project) => "https://bigmodel.cn/api/biz/v1/organization/" + encodeURIComponent(org) + "/projects/" + encodeURIComponent(project) + "/api_keys";
const TEAM_KEYS_URL = teamKeysUrlFor(TEAM_ORG, TEAM_PROJECT);
/* issue #481：线上 api_keys 条目里密钥 ID 在 apiKey（32 位串），没有 apiKeyId 字段——旧夹具
 * 凭空造了 apiKeyId，把「第②步要求线上不存在的字段」这个缺陷挡在了测试外面。夹具条目
 * 一律经 teamKeyEntry 生成，与线上 12 字段同形。 */
const TEAM_KEY_ID = "9f3c6a1e5b7d4c2a8e0f1a2b3c4d5e6f";
const TEAM_PAT_URL = TEAM_KEYS_URL + "/" + TEAM_KEY_ID + "/access_tokens";
function teamKeyEntry(overrides) {
  const o = overrides || {};
  const entry = Object.assign({
    apiKey: TEAM_KEY_ID, createTime: "2026-11-20 10:00:00", isHidden: false, keyType: 2, lastUseTime: null,
    name: "zcode-team-api-key", publicKey: "", secretKey: "", tokenType: "", usageScene: 1,
    useApiKeyUserId: "u-1", useUserName: "团队管理员",
  }, o);
  if (o.noKeyId) delete entry.apiKey;
  return entry;
}

function teamFixture(opts) {
  const o = opts || {};
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  const coords = o.coords || { organizationId: TEAM_ORG, projectId: TEAM_PROJECT };
  const keysUrl = teamKeysUrlFor(coords.organizationId, coords.projectId);
  /* keyIdRaw：条目 apiKey 的原始值（可带首尾空白与需编码的字符），换发 URL 用 trim+encodeURIComponent 后的值 */
  const patUrl = keysUrl + "/" + encodeURIComponent(String(o.keyIdRaw === undefined ? TEAM_KEY_ID : o.keyIdRaw).trim()) + "/access_tokens";
  const creds = {};
  if (!o.noToken) creds["oauth:bigmodel:access_token"] = "enc:oauth-1";
  if (o.linkedTag) creds["oauth:linked_bigmodel"] = "enc:linked-" + o.linkedTag;   // 新式登录态键（issue #998）
  if (!o.noLocation) creds[GLR_LOC_KEY] = "enc:loc-1";   // 个人 location 在盘：团队链绝不能拿它换发
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify(creds));
  if (!o.noSelection) {
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify(
      o.selectionJson !== undefined ? o.selectionJson
        : o.legacyOnly
          ? { modelProviderFamilySelectedKeys: { bigmodel: "team-plan:builtin:bigmodel-coding-plan:团队显示:" + encodeURIComponent(coords.organizationId) + ":" + encodeURIComponent(coords.projectId) } }
          : { providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: coords.organizationId, projectId: coords.projectId } } }));
  }
  const calls = [];
  const sse = ['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"team 增强"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n'];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    if (url === o.throwOn) throw new Error("fetch failed");   // 网络异常（环节码 network）
    if (url === o.hangOn) await new Promise((resolve, reject) => {   // 挂起到外部 signal 取消（取消用例）
      const t = setTimeout(resolve, 2000);
      requestOpts.signal.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
    });
    if (url === TEAM_CUSTOMER_URL) {
      /* 服务端把某把业务 token 判死（issue #998 现场，宿主 4.x 旧键停更）：HTTP 200 + 业务码 401 */
      if (o.rejectAuth && o.rejectAuth.indexOf(String((requestOpts.headers || {}).authorization || "")) >= 0) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 401, msg: "登录状态已过期", success: false }) };
      if (o.customerStatus) return { ok: false, status: o.customerStatus, text: async () => "", body: { cancel() { } } };
      if (o.customerRaw !== undefined) return { ok: true, status: 200, text: async () => o.customerRaw };   // 非 JSON 响应体（网关错误页等）
      /* 智谱系网关对业务失败可回 HTTP 200 + 错误信封：没有 organizations 列表，算响应异常而非「团队不存在」 */
      if (o.customerEnvelope) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 401, msg: "登录状态已过期", success: false }) };
      /* 超限载荷必须是合法 JSON（review round2-B A7）：非法体会被 JSON.parse 兜住，上限成为
       * plan_auth 与采信之间唯一屏障时，变异「上限放大/删除」才会红。 */
      if (o.customerHuge) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { organizations: o.customerOrgs || [{ organizationId: coords.organizationId, projects: [{ projectId: coords.projectId }] }], pad: "x".repeat(262145) } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { organizations: o.customerOrgs || [{ organizationId: coords.organizationId, projects: [{ projectId: coords.projectId }] }] } }) };
    }
    if (url === keysUrl) {
      if (o.keysStatus) return { ok: false, status: o.keysStatus, text: async () => "", body: { cancel() { } } };
      if (o.keysRaw !== undefined) return { ok: true, status: 200, text: async () => o.keysRaw };   // 非 JSON 响应体
      if (o.keysEnvelope) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 500, msg: "系统异常", success: false }) };
      if (o.keysHuge) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: [teamKeyEntry({ pad: "x".repeat(262145) })] }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: o.teamKeys || [teamKeyEntry(o.keyIdRaw === undefined ? undefined : { apiKey: o.keyIdRaw })] }) };
    }
    if (url === patUrl) {
      if (o.patStatus) return { ok: false, status: o.patStatus, text: async () => "", body: { cancel() { } } };
      if (o.patEnvelope) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 401, msg: "登录状态已过期", success: false }) };
      if (o.patHuge) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: "操作成功", data: { enabled: true, accessToken: "team-pat-1", pad: "x".repeat(65537) } }) };
      if (o.patDisabled) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: false, accessToken: "x" } }) };
      /* 线上形状来自 issue #481 报告者抓包：expiresAt 是 10 位秒级时间戳、expiresIn 单位秒。
       * expiresUnit："s" 缺省（线上）、"ms" 毫秒、`none` 只带 expiresIn 别名不带回 expiresAt；
       * expiresAtSec 可让 expiresAt 与 expiresIn（ttlSec）不一致。 */
      const ttlSec = o.ttlSec || 3600, unit = o.expiresUnit || "s", atSec = o.expiresAtSec || ttlSec;
      const expiresAt = unit === "none" ? undefined : unit === "ms" ? Date.now() + atSec * 1000 : Math.floor(Date.now() / 1000) + atSec;
      const payload = JSON.stringify({ code: 200, msg: "操作成功", data: { enabled: true, accessToken: "team-pat-1", tokenType: "Bearer", expiresIn: ttlSec, expiresAt } });
      /* patExpiresRaw / patExpiresInRaw：把 expiresAt、expiresIn 的 JSON 文本换成任意字面量（1e400 解析后非有限、1e308 这类离谱大值） */
      let text = payload;
      if (o.patExpiresRaw !== undefined) {
        text = text.replace('"expiresAt":' + JSON.stringify(expiresAt), '"expiresAt":' + o.patExpiresRaw);
        if (text === payload) throw new Error("fixture: expiresAt splice failed");
      }
      if (o.patExpiresInRaw !== undefined) {
        text = text.replace('"expiresIn":' + ttlSec, '"expiresIn":' + o.patExpiresInRaw);
        if (text.indexOf('"expiresIn":' + o.patExpiresInRaw) < 0) throw new Error("fixture: expiresIn splice failed");
      }
      return { ok: true, status: 200, text: async () => text };
    }
    if (url === GLR_EXCHANGE_URL) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: "操作成功", data: { enabled: true, accessToken: "glr-tok-1" } }) };
    }
    if (url.indexOf("/v1/messages") > 0) return sseRes(sse);
    throw new Error("unexpected url " + url);
  };
  const logs = [];
  const mp = M.createModelPuller({
    customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
    credentialsPath: path.join(dir, "credentials.json"), settingPath: path.join(dir, "setting.json"),
    ...(o.noDecrypt ? {} : { decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : String(enc).indexOf("enc:oauth-") === 0 ? "glr-oauth-1" : String(enc).indexOf("enc:linked-") === 0 ? JSON.stringify({ userId: "u-1", customerId: "c-1", accessToken: "glr-oauth-" + String(enc).slice(11) }) : null) }),   // noDecrypt：主进程未装配解密能力
    hostVersion: "3.19.1",
    log: (...a) => logs.push(a.join(" ")),
  });
  return { mp, calls, dir, keysUrl, patUrl, logs };
}

/* issue #998 第二根因在团队链的同款：首步 getCustomerInfo 用裸业务 token，旧键被判死后改读新式键、
 * 整链重跑一次并记住偏好（与个人 GLr 链共用 altPreferredFams）。 */
test("Team: a dead legacy token at getCustomerInfo is retried with the new-style login key (issue #998)", async () => {
  const f = teamFixture({ linkedTag: "9", rejectAuth: ["glr-oauth-1"] });
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.deepEqual(f.calls.filter((c) => c.url === TEAM_CUSTOMER_URL).map((c) => c.opts.headers.authorization), ["glr-oauth-1", "glr-oauth-9"], "legacy token rejected once, then the whole chain reruns");
  assert.equal(f.calls.filter((c) => c.url === f.keysUrl).length, 1, "steps 2-3 run once, on the rerun");
  assert.equal(f.calls.find((c) => c.url === f.keysUrl).opts.headers.authorization, "glr-oauth-9");
  assert.equal(f.calls.find((c) => c.url === f.patUrl).opts.headers.Authorization, "Bearer glr-oauth-9");
  assert.equal(f.logs.filter((l) => l.indexOf("team pat exchange failed") === 0).length, 0, "a recovered run leaves no failure line");
  // 偏好是实例级的：个人 GLr 链随后直接用新式键，不再先吃一次判死
  const g = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(g.ok, true, JSON.stringify(g).slice(0, 200));
  assert.deepEqual(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).map((c) => c.opts.headers.Authorization), ["Bearer glr-oauth-9"]);
});

test("Team: rejection that survives the retry still reports customer_shape, at most two attempts (issue #998)", async () => {
  const f = teamFixture({ linkedTag: "9", rejectAuth: ["glr-oauth-1", "glr-oauth-9"] });
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "team_auth");
  assert.equal(r.reason, "customer_shape", "the rerun's failure is reported as before");
  assert.equal(f.calls.filter((c) => c.url === TEAM_CUSTOMER_URL).length, 2, "legacy then new-style, once each");
  assert.equal(f.calls.some((c) => c.url === f.keysUrl || c.url === f.patUrl), false, "nothing runs after a rejected first step");
  assert.deepEqual(f.logs.filter((l) => l.indexOf("team pat exchange failed") === 0), ["team pat exchange failed: customer_shape"]);
});

test("Team: bigmodel team enhance exchanges the team PAT and rides it on open.bigmodel.cn", async () => {
  const f = teamFixture();
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(r.text, "team 增强");
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 0, "individual GLr location never used for team");
  const msgs = f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].url, "https://open.bigmodel.cn/api/anthropic/v1/messages");
  assert.equal(msgs[0].opts.headers.Authorization, "Bearer team-pat-1");
  assert.equal(msgs[0].opts.headers["x-api-key"], "team-pat-1", "anthropic dual header like the individual GLr leg");
  /* 三步顺序与头形对齐额度链 ensureTeamPat（裸业务 token 查存在性、团队头列 key、Bearer 换 PAT） */
  const ci = f.calls.findIndex((c) => c.url === TEAM_CUSTOMER_URL);
  const ki = f.calls.findIndex((c) => c.url === TEAM_KEYS_URL);
  const pi = f.calls.findIndex((c) => c.url === TEAM_PAT_URL);
  assert.ok(ci >= 0 && ki > ci && pi > ki, "customer info -> api_keys -> access_tokens order");
  assert.equal(f.calls[ci].opts.headers.authorization, "glr-oauth-1", "bare business token on getCustomerInfo (quota chain parity)");
  assert.equal(f.calls[ki].opts.headers.authorization, "glr-oauth-1");
  assert.equal(f.calls[ki].opts.headers["Bigmodel-Organization"], TEAM_ORG);
  assert.equal(f.calls[ki].opts.headers["Bigmodel-Project"], TEAM_PROJECT);
  assert.equal(f.calls[pi].opts.method, "POST");
  assert.equal(f.calls[pi].opts.headers.Authorization, "Bearer glr-oauth-1");
  assert.deepEqual(JSON.parse(f.calls[pi].opts.body), { clientType: "zcode", clientVersion: "3.19.1" });
  assert.equal(f.mp.listEnhanceHosts().some((h) => /team/.test(h.id)), false, "team stays out of the sync host announcement list");
  for (const c of f.calls) assert.equal(c.opts.redirect, "error", "团队三步链每一跳都不跟随重定向：" + c.url);   // 行为锁
});

test("Team: v2 entry key is the individual project key and is never used for team enhance", async () => {
  const f = teamFixture();
  fs.writeFileSync(path.join(f.dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { options: { apiKey: "v2-entry-key" }, enabled: true },
  } }));
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  const msg = f.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msg.opts.headers.Authorization, "Bearer team-pat-1", "shared entry key (individual pool) bypassed for team");
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 0, "individual GLr exchange never fires for team");
});

/* issue #481：线上 expiresAt 是秒级（夹具缺省即真实形状）——不换算成毫秒时 memo 永不命中，
 * 每次增强都重跑三步链（本用例修复前红：PAT 被签发两次）。 */
test("Team: PAT memo reused within expiry", async () => {
  const f = teamFixture();
  const r1 = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第一次");
  assert.equal(r1.ok, true);
  const r2 = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第二次");
  assert.equal(r2.ok, true);
  assert.equal(f.calls.filter((c) => c.url === TEAM_PAT_URL).length, 1, "second enhance reuses memoized PAT");
  assert.equal(f.calls.filter((c) => c.url === TEAM_CUSTOMER_URL).length, 1, "three-step chain not re-run either");
});

test("Team: a millisecond expiresAt keeps the memo alive as well (unit auto-detected, issue #481)", async () => {
  const f = teamFixture({ expiresUnit: "ms" });
  assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第一次")).ok, true);
  assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第二次")).ok, true);
  assert.equal(f.calls.filter((c) => c.url === TEAM_PAT_URL).length, 1, "millisecond expiry is compared as-is, not scaled again");
});

test("Team: the key id is read from apiKey; a phantom apiKeyId alone is no key id (issue #481)", async () => {
  /* 旧谓词要求 k.apiKeyId 字符串——线上条目没有这个字段，团队密钥恒找不到，增强恒报
   * 「当前套餐暂不支持增强」。默认夹具即线上形状（12 字段、密钥 ID 在 apiKey）。 */
  const f = teamFixture();
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  const issued = f.calls.filter((c) => /\/access_tokens$/.test(c.url));
  assert.deepEqual(issued.map((c) => c.url), [TEAM_KEYS_URL + "/" + TEAM_KEY_ID + "/access_tokens"], "key id from apiKey rides the access_tokens URL");
  /* 只有线上不存在的 apiKeyId、没有 apiKey 的条目不得被当成团队密钥（变异「谓词或 URL 改回
   * apiKeyId」在此变红：前者会照常签发，后者 URL 落空被夹具 throw）。 */
  const phantom = teamFixture({ teamKeys: [{ name: "zcode-team-api-key", keyType: 2, apiKeyId: "phantom-id" }] });
  const denied = await phantom.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "keys_missing", JSON.stringify(denied));
  assert.equal(phantom.calls.filter((c) => /\/access_tokens$/.test(c.url)).length, 0, "no access_tokens request for a phantom apiKeyId");
});

test("Team: PAT within the 2-minute refresh lead (or expired) forces re-exchange; expiresIn alias honored", async () => {
  /* 短 TTL（60s < 120s lead）：变异「memo 去掉过期检查」在此变红（review B-A4）——第二次
   * enhance 必须重跑三步链，否则过期 PAT 会被复用到 401。三种下发形态各测一遍（issue #481：
   * 秒级/毫秒 expiresAt 与只带 expiresIn 别名；毫秒短 TTL 同时锁死「不分单位一律乘 1000」）。 */
  for (const opts of [{ ttlSec: 60, expiresUnit: "none" }, { ttlSec: 60 }, { ttlSec: 60, expiresUnit: "ms" }]) {
    const f = teamFixture(opts);
    const r1 = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第一次");
    assert.equal(r1.ok, true, JSON.stringify(opts));
    const r2 = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第二次");
    assert.equal(r2.ok, true, JSON.stringify(r2).slice(0, 160));
    assert.equal(f.calls.filter((c) => c.url === TEAM_PAT_URL).length, 2, "PAT inside refresh lead re-exchanges: " + JSON.stringify(opts));
  }
});

test("Team: legacy modelProviderFamilySelectedKeys selection rides the same three-step chain", async () => {
  /* review A/D：额度链 teamSelectionOf 认 legacy 键——仅写旧键的宿主上额度 chip 显示团队
   * 额度，增强链不同门就会恒 plan_auth（两链读同一字段必须同口径）。 */
  const f = teamFixture({ legacyOnly: true });
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(f.calls.filter((c) => c.url === TEAM_PAT_URL).length, 1);
  assert.equal(f.calls.find((c) => c.url.indexOf("/v1/messages") > 0).opts.headers.Authorization, "Bearer team-pat-1");
});

test("Team: org/project with reserved chars are percent-encoded into the api_keys URL", async () => {
  /* review B-D12：坐标进 URL path 前必须 encodeURIComponent——夹具按编码后 URL 桩定，
   * 生产编码不一致时请求落空（unexpected url → plan_auth），用例即红。 */
  const f = teamFixture({ coords: { organizationId: "org team/evil", projectId: "proj+域" } });
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(f.keysUrl, "https://bigmodel.cn/api/biz/v1/organization/org%20team%2Fevil/projects/proj%2B%E5%9F%9F/api_keys");
  assert.ok(f.calls.some((c) => c.url === f.keysUrl), "encoded keys URL requested verbatim");
  assert.ok(f.calls.some((c) => c.url === f.patUrl), "encoded PAT URL requested verbatim");
});

test("Team: fail-closed matrix — every failure reports team_auth with its failing step, zero messages, nothing leaked (issue #481)", async () => {
  /* 旧实现所有失败分支静默回 plan_auth，渲染端一律显示「当前套餐暂不支持增强」——线上换发
   * 在哪一步断的无从定位。现在每个分支带固定环节码（reason），HTTP 类另带状态码。 */
  const cases = [
    [{ noSelection: true }, "selection"],
    [{ selectionJson: {} }, "selection"],
    /* kind 判定的可观测变体必须带坐标（review B-A1：缺坐标时 org/project 门先拦，变异不可见） */
    [{ selectionJson: { providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan", organizationId: TEAM_ORG, projectId: TEAM_PROJECT } } } }, "selection"],
    [{ selectionJson: { providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: "", projectId: TEAM_PROJECT } } } }, "selection"],
    [{ noToken: true }, "token"],
    [{ noDecrypt: true }, "token"],
    [{ customerStatus: 404 }, "customer_http", 404],
    [{ customerOrgs: [{ organizationId: "other-org", projects: [{ projectId: TEAM_PROJECT }] }] }, "customer_mismatch"],
    [{ customerOrgs: [{ organizationId: TEAM_ORG, projects: [{ projectId: "other-project" }] }] }, "customer_mismatch"],
    [{ customerHuge: true }, "customer_shape"],
    [{ customerEnvelope: true }, "customer_shape"],
    [{ customerRaw: "<html>gateway</html>" }, "customer_shape"],
    [{ throwOn: TEAM_CUSTOMER_URL }, "network"],
    [{ keysStatus: 500 }, "keys_http", 500],
    [{ keysHuge: true }, "keys_shape"],
    [{ keysEnvelope: true }, "keys_shape"],
    [{ keysRaw: "{not json" }, "keys_shape"],
    /* 形状错误条目复用同一密钥 ID（review B-A3：不同 id 会被 URL 层 throw 掩盖选择层失效） */
    [{ teamKeys: [teamKeyEntry({ name: "other-key" })] }, "keys_missing"],
    [{ teamKeys: [teamKeyEntry({ keyType: 1 })] }, "keys_missing"],
    [{ teamKeys: [teamKeyEntry({ noKeyId: true })] }, "keys_missing"],
    /* `.` 与 `..` 是路径段保留写法，URL 规范化会吃掉上一级路径段——不得被当成密钥 ID 发出 */
    [{ teamKeys: [teamKeyEntry({ apiKey: ".." })] }, "keys_missing"],
    [{ teamKeys: [teamKeyEntry({ apiKey: "." })] }, "keys_missing"],
    [{ patStatus: 404 }, "pat_http", 404],
    [{ patHuge: true }, "pat_shape"],
    [{ patEnvelope: true }, "pat_shape"],
    [{ patDisabled: true }, "pat_shape"],
    [{ throwOn: TEAM_PAT_URL }, "network"],
  ];
  for (const [variant, why, status] of cases) {
    const tag = JSON.stringify(variant);
    const f = teamFixture(variant);
    const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, false, tag);
    assert.equal(r.kind, "team_auth", "kind: " + tag);
    assert.equal(r.reason, why, "reason: " + tag);
    assert.equal(r.status || 0, status || 0, "status: " + tag);
    assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages call after team chain failure: " + tag);
    /* error 短语是旧渲染端与表外环节码的兜底显示：固定英文短语 + 环节码（+ HTTP 状态），不得退回 plan_auth 的旧短语 */
    assert.equal(r.error, "team credential exchange failed (" + why + (status ? ", HTTP " + status : "") + ")", "error phrase: " + tag);
    /* 断在第③步之前的失败不得发出换发请求（含把 `.`/`..` 当密钥 ID 拼出的路径） */
    if (/^(selection|token|customer_|keys_)/.test(why)) assert.equal(f.calls.filter((c) => /\/access_tokens$/.test(c.url)).length, 0, "failure before step 3 issues no PAT request: " + tag);
    /* 回执与日志只含固定环节码：业务令牌、PAT、密钥 ID、组织/项目 ID 一律不得出现 */
    const wire = JSON.stringify(r) + "\n" + f.logs.join("\n");
    for (const secret of ["glr-oauth-1", "team-pat-1", TEAM_KEY_ID, TEAM_ORG, TEAM_PROJECT]) assert.equal(wire.indexOf(secret) < 0, true, "leak " + secret + ": " + tag);
    assert.ok(f.logs.includes("team pat exchange failed: " + why + (status ? " http " + status : "")), "failing step is logged: " + tag + " → " + JSON.stringify(f.logs));
  }
});

test("Team: a cancelled enhance stays cancelled — never reported as a failed exchange (issue #481)", async () => {
  const f = teamFixture({ hangOn: TEAM_CUSTOMER_URL });
  const ctl = new AbortController();
  const pending = f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本", { signal: ctl.signal });
  await new Promise((r) => setTimeout(r, 10));
  ctl.abort();
  const r = await pending;
  assert.equal(r.kind, "cancelled", JSON.stringify(r));
  assert.equal(r.reason, undefined);
  assert.equal(f.logs.includes("team pat exchange failed: network"), false, "user cancellation is not a failure to log");

  /* 进门前 signal 已取消：回执仍是 cancelled，且不落失败日志（早期分支不看外部 signal 就会多记一行） */
  const pre = teamFixture({ noSelection: true });
  const done = new AbortController(); done.abort();
  const r2 = await pre.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本", { signal: done.signal });
  assert.equal(r2.kind, "cancelled", JSON.stringify(r2));
  assert.equal(pre.logs.some((l) => l.indexOf("team pat exchange failed") >= 0), false, "a caller cancelled before the chain starts is not a failure to log");
});

test("Team: a failed exchange never falls back to the personal entry key or GLr location, even with both available (issue #481 review)", async () => {
  /* 矩阵夹具盘上没有 v2 条目 key（planEntryKeyOf 恒回 null），「零 messages」对「失败后回退个人 key」
   * 是空断言——这里把个人条目 key 真写进盘上，再让团队链分别断在第②步与换发之前。 */
  for (const variant of [{ keysStatus: 500 }, { noSelection: true }]) {
    const f = teamFixture(variant);
    fs.writeFileSync(path.join(f.dir, "config.json"), JSON.stringify({ provider: {
      "builtin:bigmodel-coding-plan": { options: { apiKey: "personal-entry-key" }, enabled: true },
    } }));
    const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
    assert.equal(r.ok, false, JSON.stringify(variant));
    assert.equal(r.kind, "team_auth", JSON.stringify(variant));
    assert.equal(f.calls.filter((c) => c.url.indexOf("/v1/messages") > 0).length, 0, "no messages call: " + JSON.stringify(variant));
    assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 0, "individual GLr location is never exchanged for a team source");
    for (const c of f.calls) assert.equal(JSON.stringify(c.opts.headers).indexOf("personal-entry-key") < 0, true, "personal entry key never leaves: " + JSON.stringify(variant));
  }
});

test("Team: an absurd expiresAt (non-finite or beyond any sane clock) never caches the PAT forever (issue #481 review)", async () => {
  /* JSON 文本里直接写：1e400（解析成 Infinity）、1e308、1e15 与 9.99e13（毫秒口径的离谱未来）、5e11 与 1e13
   * （换算成毫秒后仍在 7 天以外）；配合 60 秒的 expiresIn，第二次必须重换 */
  for (const raw of ["1e400", "1e308", "1e15", "9.99e13", "5e11", "1e13"]) {
    const f = teamFixture({ ttlSec: 60, patExpiresRaw: raw });
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第一次")).ok, true, raw);
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第二次")).ok, true, raw);
    assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 2, "absurd expiry falls back to expiresIn and re-exchanges: " + raw);
  }
});

test("Team: a sane expiresAt is honoured even when it disagrees with expiresIn (seconds and milliseconds)", async () => {
  /* memo 的过期时间取 expiresAt：把合理的值误判成无效（回落到 60 秒的 expiresIn）时第二次会多换发一次。
   * 1 小时与 2 小时各验一遍——上界若被收紧到 1 小时，2 小时那一点会多换发一次。 */
  for (const [unit, atSec] of [["s", 3600], ["ms", 3600], ["s", 7200], ["ms", 7200]]) {
    const f = teamFixture({ ttlSec: 60, expiresAtSec: atSec, expiresUnit: unit });
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第一次")).ok, true, unit);
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "第二次")).ok, true, unit);
    assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 1, "expiresAt wins over expiresIn: " + unit + " +" + atSec + "s");
  }
});

test("Team: the expiry bound is exactly 7 days — 7 days is honoured, 7 days and 2 seconds is treated as absent", async () => {
  /* expiresAt 配 60 秒的 expiresIn：被判为合理值时 memo 复用（1 次换发），被判为离谱值时回落到 60 秒
   * 的 expiresIn 并立刻重换（2 次）。上界被收紧（7 小时、6 天 23 小时）或放宽（70 天）都有一边变红。 */
  const patCalls = async (atSec) => {
    const f = teamFixture({ ttlSec: 60, expiresAtSec: atSec });
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true, String(atSec));
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true, String(atSec));
    return f.calls.filter((c) => c.url === f.patUrl).length;
  };
  assert.equal(await patCalls(7 * 86400), 1, "exactly 7 days out is honoured");
  assert.equal(await patCalls(7 * 86400 + 2), 2, "7 days and 2 seconds out is treated as absent");
});

test("Team: an absurd expiresIn falls back to the default 1-hour TTL, not years (issue #481 review)", async () => {
  /* 没带 expiresAt、expiresIn 是 10 亿秒（31 年）或 1e306（折算后溢出成 Infinity）：只能落到缺省 1 小时。
   * 用替换过的 Date.now 推进时钟：30 分钟时仍复用，75 分钟时必须重换。 */
  const realNow = Date.now;
  for (const raw of ["1e9", "1e306"]) {
    const f = teamFixture({ expiresUnit: "none", ttlSec: 60, patExpiresInRaw: raw });
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true, raw);
      fakeNow += 30 * 60 * 1000;
      assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true, raw);
      assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 1, "within the default hour: reused (" + raw + ")");
      fakeNow += 45 * 60 * 1000;
      assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "三")).ok, true, raw);
      assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 2, "beyond the default hour: re-exchanged (" + raw + ")");
    } finally { Date.now = realNow; }
  }
});

test("Team: a sane multi-hour expiresIn is honoured as-is when expiresAt is absent (the bound is not too tight)", async () => {
  /* expiresIn 给 2 小时：90 分钟时仍复用、150 分钟时才重换——上界若收得过紧（把 2 小时当成离谱值打回
   * 缺省 1 小时），90 分钟那一次会多换发一次。 */
  const realNow = Date.now;
  const f = teamFixture({ expiresUnit: "none", ttlSec: 7200 });
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  try {
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true);
    fakeNow += 90 * 60 * 1000;
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true);
    assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 1, "still within the 2-hour validity: reused");
    fakeNow += 60 * 60 * 1000;
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "三")).ok, true);
    assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 2, "past the 2-hour validity (and the refresh lead): re-exchanged");
  } finally { Date.now = realNow; }
});

test("Team: an already-expired expiresAt is kept as-is, so the memo misses instead of borrowing the fallback TTL (issue #481 review)", async () => {
  /* 过期时间在 60 秒前，expiresIn 却说还有 1 小时：以 expiresAt 为准，第二次必须重换 */
  for (const unit of ["s", "ms"]) {
    const f = teamFixture({ ttlSec: 3600, expiresAtSec: -60, expiresUnit: unit });
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true, unit);
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true, unit);
    assert.equal(f.calls.filter((c) => c.url === f.patUrl).length, 2, "an expired PAT is not reused: " + unit);
  }
});

test("Team: the 2-minute refresh lead is pinned — a 90-second PAT re-exchanges, a 150-second PAT is reused", async () => {
  const patCalls = async (sec) => {
    const f = teamFixture({ ttlSec: sec, expiresUnit: "ms" });
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true, String(sec));
    assert.equal((await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true, String(sec));
    return f.calls.filter((c) => c.url === f.patUrl).length;
  };
  assert.equal(await patCalls(90), 2, "90 s left is inside the 120 s lead: re-exchange");
  assert.equal(await patCalls(150), 1, "150 s left is outside the 120 s lead: reuse");
});

test("Team: the key id is trimmed and percent-encoded into the access_tokens URL (issue #481 review)", async () => {
  const raw = "  id/with?reserved#chars &more  ";
  const f = teamFixture({ keyIdRaw: raw });
  const r = await f.mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(f.patUrl, TEAM_KEYS_URL + "/" + encodeURIComponent(raw.trim()) + "/access_tokens");
  assert.deepEqual(f.calls.filter((c) => /\/access_tokens$/.test(c.url)).map((c) => c.url), [f.patUrl], "trimmed and encoded key id: no raw slash, space or hash lands in the path");
});

test("Team: the PAT memo is keyed by the team selection and the login token — switching either re-exchanges (issue #481 review)", async () => {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  const settingPath = path.join(dir, "setting.json");
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1" }));
  const selectTeam = (org) => fs.writeFileSync(settingPath, JSON.stringify(
    { providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: org, projectId: TEAM_PROJECT } } }));
  selectTeam("org-a");
  let loginToken = "oauth-1";
  const calls = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
    credentialsPath: path.join(dir, "credentials.json"), settingPath,
    decryptValue: (enc) => (String(enc).indexOf("enc:oauth-") === 0 ? loginToken : null),
    hostVersion: "3.19.1",
    fetchImpl: async (url, opts) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      calls.push({ url, opts });
      if (url === TEAM_CUSTOMER_URL) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { organizations: ["org-a", "org-b"].map((organizationId) => ({ organizationId, projects: [{ projectId: TEAM_PROJECT }] })) } }) };
      const keys = /\/organization\/([^/]+)\/projects\/[^/]+\/api_keys$/.exec(url);
      if (keys) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: [teamKeyEntry({ apiKey: "key-of-" + decodeURIComponent(keys[1]) })] }) };
      const pat = /\/api_keys\/(key-of-[^/]+)\/access_tokens$/.exec(url);
      if (pat) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, accessToken: "pat-" + decodeURIComponent(pat[1]) + "-" + String(opts.headers.Authorization || "").replace("Bearer ", ""),
        expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600 } }) };
      if (url.indexOf("/v1/messages") > 0) return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
      throw new Error("unexpected url " + url);
    },
  });
  const auths = () => calls.filter((c) => c.url.indexOf("/v1/messages") > 0).map((c) => c.opts.headers.Authorization);
  const issued = () => calls.filter((c) => /\/access_tokens$/.test(c.url)).length;
  assert.equal((await mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "一")).ok, true);
  assert.equal((await mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "二")).ok, true);
  assert.deepEqual(auths(), ["Bearer pat-key-of-org-a-oauth-1", "Bearer pat-key-of-org-a-oauth-1"], "same team and login: memo reused");
  assert.equal(issued(), 1);
  selectTeam("org-b");   // 换团队：旧团队的 PAT 不得带过去
  assert.equal((await mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "三")).ok, true);
  assert.deepEqual(auths().slice(2), ["Bearer pat-key-of-org-b-oauth-1"], "switching the team re-exchanges for the new team");
  loginToken = "oauth-2";   // 重新登录：业务令牌变了，旧 PAT 作废
  assert.equal((await mp.enhanceText("account:bigmodel-team-coding-plan", "GLM-5.3-Flash", "四")).ok, true);
  assert.deepEqual(auths().slice(3), ["Bearer pat-key-of-org-b-oauth-2"], "a new login token re-exchanges");
  assert.equal(issued(), 3, "one issuance per (team, login) fingerprint");
});

test("GLr: a signalled enhance never rides a shared exchange — a cancelled enhance does not sink its concurrent peer (R2 MAJOR)", async () => {
  /* 换发在途共享只服务不带 signal 的探测；带 signal 的增强各自换发。否则首个增强中途取消会把
   * 共享的换发一起取消，未取消的另一个拿到 null 误报 plan_auth。 */
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "enc:oauth-1", [GLR_LOC_KEY]: "enc:loc-1" }));
  let exchanges = 0;
  const gates = [];   // 每次换发的放行闸门：由测试决定何时返回——不靠定时器，事件循环被负载卡多久都不改变先后
  const messages = [];
  const mp = M.createModelPuller({
    customCfgPath: file, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "",
    credentialsPath: path.join(dir, "credentials.json"),
    decryptValue: (enc) => (enc === "enc:loc-1" ? GLR_LOC_JSON : enc === "enc:oauth-1" ? "oauth-1" : null),
    fetchImpl: async (url, o) => {
      if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
      if (url === GLR_EXCHANGE_URL) {
        const n = ++exchanges;
        await new Promise((resolve, reject) => {   // 换发挂起到测试放行，途中可被 signal 取消
          const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (o.signal) o.signal.addEventListener("abort", onAbort, { once: true });
          gates.push(() => { if (o.signal) o.signal.removeEventListener("abort", onAbort); resolve(); });
        });
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { enabled: true, accessToken: "glr-tok-" + n } }) };
      }
      messages.push(o.headers.Authorization);
      return sseRes(['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n', 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n', 'data: {"type":"message_stop"}\n\n']);
    },
  });
  /* 等到条件成立，不等固定时长：原先靠「10ms + 10ms 内取消、换发 60ms 后才返回」的墙上时钟排序，全量并行负载下
   * 事件循环一卡过 60ms，被取消的那路换发已经返回、增强照常成功（2026-11-29 全量实证，单跑恒过）。 */
  const capAfter = (label, ms) => {   // 等待上限：到点拒绝。上限属于整个等待，结算后才清定时器——每次轮询都清会让上限永远到不了
    let t;
    const cap = new Promise((_, reject) => { t = setTimeout(() => reject(new Error("timed out: " + label)), ms); if (t.unref) t.unref(); });
    return { cap, clear: () => { if (typeof clearTimeout === "function") clearTimeout(t); } };
  };
  const waitUntil = async (pred, label) => {
    const c = capAfter(label, 5000);
    try { while (!pred()) await Promise.race([new Promise((r) => setTimeout(r, 10)), c.cap]); }
    finally { c.clear(); }
  };
  const settle = (p, label) => { const c = capAfter(label, 5000); return Promise.race([p, c.cap]).finally(c.clear); };
  const ctl = new AbortController();
  const first = mp.enhanceText(PLAN_ID, "GLM-5.3-Flash", "第一个", { signal: ctl.signal });
  await waitUntil(() => exchanges >= 1, "the signalled enhance never reached its exchange");
  const second = mp.enhanceText(PLAN_ID, "GLM-5.3-Flash", "第二个");
  await waitUntil(() => exchanges >= 2, "the peer never reached its exchange");   // >=：多发了换发也放行，由下面的 exchanges === 2 如实报出
  ctl.abort();   // 两个换发都在途时才取消：被取消的那路此刻必然还在换发里
  for (const g of gates.slice(1)) g();   // 放行首路（被取消的那路）之外的全部闸门：多发的换发也能结算，失败快且落在如实的那条断言上
  const [ra, rb] = await Promise.all([settle(first, "the cancelled enhance never settled"), settle(second, "the peer never settled")]);
  assert.equal(ra.ok, false, "cancelled caller fails");
  assert.equal(rb.ok, true, "the peer that was never cancelled must still succeed: " + JSON.stringify(rb).slice(0, 160));
  assert.equal(exchanges, 2, "each signalled caller runs its own exchange");
  assert.ok(messages.length >= 1 && messages.every((a) => a === "Bearer glr-tok-2"), "peer rides its own token");
});

test("Team: planGLrTokenOf hard-guards teamPat sources (defense-in-depth anchor)", () => {
  /* review B-B7：守卫行是闭包私有、公共面不可观测——用源码锚点锁「未来新增第二调用方
   * 也不会对团队源拿个人 location 换发」（构建产物是提交物，build_puller --check 保证分片一致）。 */
  const built = fs.readFileSync(path.join(__dirname, "..", "model-puller.cjs"), "utf8");
  /* planGLrTokenOf 现为在途共享外壳（换发在并发探测下只发一次），守卫在它唯一委托的
   * planGLrTokenOfSolo 里——两处都锁：外壳只委托、守卫仍在换发本体入口。 */
  const w = built.indexOf("async function planGLrTokenOf(");
  assert.ok(w > 0, "planGLrTokenOf anchor");
  assert.match(built.slice(w, w + 260), /externalSignal \? planGLrTokenOfSolo\(providerId, externalSignal\)\s*: sharedInflight\(glrInflight[^\n]*planGLrTokenOfSolo\(providerId, null\)/, "planGLrTokenOf only delegates: signalled callers go solo, probes share");
  const i = built.indexOf("async function planGLrTokenOfSolo(");
  assert.ok(i > 0, "planGLrTokenOfSolo anchor");
  assert.match(built.slice(i, i + 400), /src\.teamPat/, "teamPat guard inside planGLrTokenOfSolo");
});
test("Team: planTeamPatOf delegates to the solo chain and keeps its own guards (defense-in-depth anchor)", () => {
  const built = fs.readFileSync(path.join(__dirname, "..", "model-puller.cjs"), "utf8");
  const w = built.indexOf("async function planTeamPatOf(");
  assert.ok(w > 0, "planTeamPatOf anchor");
  assert.match(built.slice(w, w + 260), /externalSignal \? planTeamPatOfSolo\([\s\S]*?sharedInflight\(teamInflight[^\n]*planTeamPatOfSolo\(providerId, null\)/, "team wrapper: signalled callers go solo, probes share");
  const i = built.indexOf("async function planTeamPatOfSolo(");
  assert.ok(i > 0, "planTeamPatOfSolo anchor");
  assert.match(built.slice(i, i + 400), /!src\.teamPat/, "team chain only for teamPat sources");
});

test("Team: individual coding plan still rides its own GLr location on the same fixture", async () => {
  const f = teamFixture();
  const r = await f.mp.enhanceText("account:bigmodel-individual-coding-plan", "GLM-5.3-Flash", "写个脚本");
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
  assert.equal(f.calls.filter((c) => c.url === GLR_EXCHANGE_URL).length, 1, "individual exchange fires for individual provider");
  assert.equal(f.calls.filter((c) => c.url === TEAM_CUSTOMER_URL).length, 0, "team chain never fires for individual provider");
  const msg = f.calls.find((c) => c.url.indexOf("/v1/messages") > 0);
  assert.equal(msg.opts.headers.Authorization, "Bearer glr-tok-1");
  for (const c of f.calls) assert.equal(c.opts.redirect, "error", "GLr 换发与消息请求都不跟随重定向：" + c.url);   // 行为锁
});

/* 近 5 天复盘：规则路径的 enc: 闸此前只补了 enhanceText（issue #440），拉模型列表与探测
 * 两处漏同步——enc: 密文会随 Authorization/x-api-key 外发。listEnhanceModels 则漏了
 * zcode.z.ai 路由必带的 X-Device-Mid（缺头 400 code 3001）：设置页「拉取模型」对 zcode
 * 路由恒失败。 */
function listingPuller(rules) {
  const calls = [];
  const impl = async (url, opts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "m-enc" }] }) };
  };
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: rules } } }));
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  return { mp, calls };
}

test("retro: an enc: rule key never leaves through model listing or probing (gate mirrors enhanceText, issue #440)", async () => {
  const { mp, calls } = listingPuller([{
    providerId: "enc-relay", providerName: "密文中转",
    config: {
      access: { type: "api-key", apiKey: "enc:v2:ciphertext" },
      api: { baseUrl: "https://enc.example.com", type: "openai-chat-completions" },
    },
  }]);
  const r = await mp.fetchModels("enc-relay");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.models, ["m-enc"]);
  assert.equal(calls.length, 1, JSON.stringify(calls.map((c) => c.url)));
  assert.equal(calls[0].opts.redirect, "error", "listing never follows a redirect");
  assert.equal(/enc:v2/.test(JSON.stringify(calls[0].opts.headers)), false, "ciphertext must not be sent as a credential");
  assert.equal(calls[0].opts.headers.Authorization, undefined);
  assert.equal(calls[0].opts.headers["x-api-key"], undefined);
  const p = await mp.probeModel("enc-relay", "m-enc");
  assert.equal(p.ok, false);
  assert.equal(p.kind, "auth");
  assert.equal(calls.length, 1, "probe of an enc: key sends nothing");
  assert.equal(mp.resolveEnhanceHost("enc-relay"), null, "enc: rule is not announced as an enhance host");
  assert.equal(mp.listEnhanceHosts().some((h) => h.id === "enc-relay"), false);
});

test("retro: a rule key with leading whitespace before enc: is gated on listing, probing and host announcement", async () => {
  /* 复盘第 2 轮（增强链）：规则路径的公告闸此前不 trim——带前导空白的密文会被公告为 host，
   * 直连增强随 x-api-key 发往供应商。拉列表与探测两处本就 trim，这里一并锁住。 */
  const { mp, calls } = listingPuller([{
    providerId: "enc-relay-ws", providerName: "密文中转（带空白）",
    config: {
      access: { type: "api-key", apiKey: "  enc:v2:ciphertext " },
      api: { baseUrl: "https://enc.example.com", type: "anthropic-messages" },
    },
  }]);
  assert.equal(mp.resolveEnhanceHost("enc-relay-ws"), null, "whitespace-padded ciphertext is still ciphertext");
  assert.equal(mp.listEnhanceHosts().some((h) => h.id === "enc-relay-ws"), false);
  const r = await mp.fetchModels("enc-relay-ws");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.models, ["m-enc"]);
  assert.equal(calls.length, 1, JSON.stringify(calls.map((c) => c.url)));
  assert.equal(calls[0].opts.headers.Authorization, undefined);
  assert.equal(calls[0].opts.headers["x-api-key"], undefined);
  assert.equal(calls[0].opts.redirect, "error", "listing never follows a redirect");
  const p = await mp.probeModel("enc-relay-ws", "m-enc");
  assert.equal(p.ok, false);
  assert.equal(p.kind, "auth");
  assert.equal(calls.length, 1, "probe of a padded enc: key sends nothing");
});

test("retro: listEnhanceModels carries X-Device-Mid only for the zcode.z.ai route and never follows redirects", async () => {
  const calls = [];
  const impl = async (url, opts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "glm-4.6" }] }) };
  };
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  const zcodeBase = "https://zcode.z.ai/api/v1/zcode-plan/anthropic";
  const r = await mp.listEnhanceModels({ protocol: "anthropic-messages", baseUrl: zcodeBase, apiKey: "sess-jwt", deviceMid: " dev-mid-1 " });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.models, ["glm-4.6"]);
  assert.equal(calls[0].url, M.anthropicBaseWithV1(zcodeBase) + "/models");
  assert.equal(calls[0].opts.headers["X-Device-Mid"], "dev-mid-1", "official zcode route gets the trimmed device id");
  assert.equal(calls[0].opts.redirect, "error");
  const r2 = await mp.listEnhanceModels({ protocol: "openai-chat-completions", baseUrl: "https://relay.example.com/v1/", apiKey: "sk-1" });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(calls[1].url, "https://relay.example.com/v1/models");
  assert.equal(calls[1].opts.headers["X-Device-Mid"], undefined, "third-party relays get no device id");
  /* 复盘第 2 轮（增强链）：设置页手填的 baseUrl 可以是任何地址，而 deviceMid 是本机设备身份——
   * 此前只要公告带了 deviceMid 就无条件下发。宿主同款口径：来源头（含 X-Device-Mid）只随
   * ZCode endpoint origin 注入（engine packages/services/src/providers/api/nodeApiClient.ts
   * resolveRequestHeaders），第三方地址一律不带；形似主机名（前缀/后缀拼接）同样不算官方路由。 */
  for (const baseUrl of ["https://relay.example.com/v1", "https://api.z.ai", "https://zcode.z.ai.relay.example", "https://relay.zcode.z.ai.evil.example", "https://notzcode.z.ai"]) {
    const r3 = await mp.listEnhanceModels({ protocol: "anthropic-messages", baseUrl, apiKey: "sk-1", deviceMid: "dev-mid-1" });
    assert.equal(r3.ok, true, baseUrl + " " + JSON.stringify(r3));
    const c = calls[calls.length - 1];
    assert.equal(c.opts.headers["X-Device-Mid"], undefined, "device id must not leave for " + baseUrl);
    assert.equal(c.opts.redirect, "error", "redirect policy holds for " + baseUrl);
  }
});

test("retro: listEnhanceModels treats a pasted enc: key as no credential and sends nothing", async () => {
  /* 复盘第 2 轮（增强链）：设置页手填的 key 同样可能是宿主加密信封——不是可用凭据，零外发。 */
  const calls = [];
  const impl = async (url, opts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ data: [{ id: "glm-4.6" }] }) };
  };
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  for (const apiKey of ["enc:v2:os:k:iv.tag.ct", "  enc:v2:os:k:iv.tag.ct  "]) {
    const r = await mp.listEnhanceModels({ protocol: "anthropic-messages", baseUrl: "https://zcode.z.ai/api/v1/zcode-plan/anthropic", apiKey, deviceMid: "dev-mid-1" });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.error, "provider unavailable");
  }
  assert.equal(calls.length, 0, "ciphertext never leaves through the model listing");
});
