const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const M = require(path.join(__dirname, "..", "model-puller.cjs"));

/* 建议下一条提示词（suggestNextPrompt）的协议与结果语义：
 * 合法无建议 / 空响应 / 推理无正文 必须可区分；上下文请求必须带 hasContext + 逐腿 contextGuard；
 * 助手正文保结尾。夹具沿用 model-puller-enhance.test.cjs 的 stub fetch + 临时 provider_config.json。 */

const MODELS_DEV_TEST_URL = "https://models.dev.test/json";

function tmpCfgPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zusage-sug-")), "provider_config.json");
}

function sampleCfg() {
  return {
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: "custom-relay", providerName: "中转", config: { access: { type: "api-key", apiKey: "sk-secret-1" }, api: { baseUrl: "https://relay.example.com", type: "openai-chat-completions" } } },
          { providerId: "anthropic-relay", providerName: "anthropic 型", config: { access: { type: "api-key", apiKey: "sk-ant-1" }, api: { baseUrl: "https://ant.example.com", type: "anthropic-messages" } } },
          { providerId: "responses-relay", providerName: "responses 型", config: { access: { type: "api-key", apiKey: "sk-resp-1" }, api: { baseUrl: "https://resp.example.com", type: "openai-responses" } } },
        ],
      },
    },
  };
}

function sseRes(events) {
  if (!events.some((e) => e.includes('"type":"message_start"'))) events.unshift('data: {"type":"message_start"}\n\n');
  if (!events.some((e) => e.includes('"type":"content_block_start"'))) events.splice(1, 0, 'data: {"type":"content_block_start","index":0}\n\n');
  events = events.map((e) => e.replace('"type":"content_block_delta","delta"', '"type":"content_block_delta","index":0,"delta"'));
  const stop = events.findIndex((e) => e.includes('"type":"message_delta"'));
  if (stop >= 0) events.splice(stop, 0, 'data: {"type":"content_block_stop","index":0}\n\n');
  const enc = new TextEncoder();
  let i = 0;
  return {
    ok: true, status: 200,
    body: { getReader() { return { read: async () => (i < events.length ? { done: false, value: enc.encode(events[i++]) } : { done: true }) }; } },
  };
}

function createPuller(file, routes) {
  const calls = [];
  const impl = async (url, requestOpts) => {
    if (url === MODELS_DEV_TEST_URL) return { ok: false, status: 503, body: { cancel() { } } };
    calls.push({ url, opts: requestOpts });
    const hit = routes.find((r) => r.url === url);
    if (!hit) throw new Error("unexpected url " + url);
    if (hit.sse) return hit.sse;
    if (hit.status) return { ok: false, status: hit.status, text: async () => hit.body || "" };
    return { ok: true, status: 200, text: async () => JSON.stringify(hit.body) };
  };
  const mp = M.createModelPuller({ customCfgPath: file, fetchImpl: impl, modelsDevUrl: MODELS_DEV_TEST_URL, modelsDevApiUrl: "" });
  return { mp, calls };
}

const TURNS = [{ role: "user", content: "修一下这个 bug" }, { role: "assistant", content: "已修复，要跑测试吗？" }];

function withCfg(fn) {
  const file = tmpCfgPath();
  fs.writeFileSync(file, JSON.stringify(sampleCfg()));
  return fn(file);
}

test("openai chat-completions: a real suggestion comes back as kind=suggestion", async () => {
  await withCfg(async (file) => {
    const { mp, calls } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "跑一下测试验证" } }] } },
    ]);
    const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, { lang: "zh-CN" });
    assert.equal(r.ok, true);
    assert.equal(r.kind, "suggestion");
    assert.equal(r.suggestion, "跑一下测试验证");
    const body = JSON.parse(calls[0].opts.body);
    assert.match(body.messages[0].content, /SUGGESTION MODE/);
    assert.equal(body.max_tokens, 512, "短输出但留足推理余量（320→512：思考型模型在长上下文里 320 会推理耗尽）");
  });
});

test("an explicit decline is a legitimate no_suggestion, not a failure", async () => {
  await withCfg(async (file) => {
    const { mp } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "NOTHING" } }] } },
    ]);
    const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r.ok, true);
    assert.equal(r.kind, "no_suggestion");
    assert.equal(r.suggestion, undefined);
  });
});

test("an empty body and a reasoning-only body are failures, never no_suggestion", async () => {
  await withCfg(async (file) => {
    const empty = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "   " } }] } },
    ]);
    const r1 = await empty.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r1.ok, false);
    assert.equal(r1.kind, "empty", "空响应不得伪装成合法无建议");

    const reasoning = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { reasoning_content: "思考中" } }] } },
    ]);
    const r2 = await reasoning.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r2.ok, false);
    assert.equal(r2.kind, "empty", "推理耗尽无正文不得伪装成合法无建议");
  });
});

test("anthropic SSE: a complete stream yields a suggestion", async () => {
  await withCfg(async (file) => {
    const sse = sseRes([
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"继续运行测试"}}\n\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]);
    const { mp, calls } = createPuller(file, [{ url: "https://ant.example.com/v1/messages", sse }]);
    const r = await mp.suggestNextPrompt("anthropic-relay", "glm-4.6", TURNS, {});
    assert.equal(r.ok, true);
    assert.equal(r.kind, "suggestion");
    assert.equal(r.suggestion, "继续运行测试");
    assert.equal(calls[0].url, "https://ant.example.com/v1/messages");
  });
});

test("openai responses: output_text is unwrapped into a suggestion", async () => {
  await withCfg(async (file) => {
    const { mp } = createPuller(file, [
      { url: "https://resp.example.com/responses", body: { status: "completed", output_text: "生成完整实施提示词" } },
    ]);
    const r = await mp.suggestNextPrompt("responses-relay", "gpt-5", TURNS, {});
    assert.equal(r.ok, true);
    assert.equal(r.suggestion, "生成完整实施提示词");
  });
});

test("HTTP failures stay failures: 401 / 5xx / balance", async () => {
  await withCfg(async (file) => {
    const unauth = createPuller(file, [{ url: "https://relay.example.com/chat/completions", status: 401, body: "unauthorized" }]);
    const r1 = await unauth.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r1.ok, false);
    assert.notEqual(r1.kind, "no_suggestion");

    const server = createPuller(file, [{ url: "https://relay.example.com/chat/completions", status: 503, body: "boom" }]);
    const r2 = await server.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r2.ok, false);

    const balance = createPuller(file, [{ url: "https://relay.example.com/chat/completions", status: 429, body: '{"error":{"code":"1113","message":"余额不足或无可用资源包"}}' }]);
    const r3 = await balance.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r3.ok, false);
    assert.equal(r3.kind, "balance", "余额不足与限流必须分开");
  });
});

test("context requests carry hasContext and a per-leg guard; a denied leg never fetches", async () => {
  await withCfg(async (file) => {
    const { mp, calls } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "继续" } }] } },
    ]);
    const seen = [];
    const denied = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {
      hasContext: true,
      contextGuard: async (leg) => { seen.push(leg); return false; },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.kind, "context_unauthorized");
    assert.equal(calls.length, 0, "未授权腿零 fetch");
    assert.equal(seen.length, 1, "守卫在 fetch 之前执行");
    assert.equal(typeof seen[0].url, "string");

    const allowed = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {
      hasContext: true,
      contextGuard: async () => true,
    });
    assert.equal(allowed.ok, true);
    assert.equal(calls.length, 1);
  });
});

test("assistant text keeps its ending, user text keeps its beginning", async () => {
  await withCfg(async (file) => {
    const { mp, calls } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "继续" } }] } },
    ]);
    const longAssistant = "A".repeat(6000) + "TAIL-MARKER";
    const longUser = "HEAD-MARKER" + "U".repeat(6000);
    await mp.suggestNextPrompt("custom-relay", "gpt-4o", [{ role: "user", content: longUser }, { role: "assistant", content: longAssistant }], {});
    const body = JSON.parse(calls[0].opts.body);
    const sent = JSON.parse(body.messages[1].content).recentConversation;
    assert.ok(sent[0].content.startsWith("HEAD-MARKER"));
    assert.ok(sent[1].content.endsWith("TAIL-MARKER"), "助手结尾的结论与待确认问题必须保留");
  });
});

test("SUG21-D01: exact sentinels (NO_SUGGESTION / legacy NOTHING) are legitimate no_suggestion", async () => {
  await withCfg(async (file) => {
    for (const text of ["NO_SUGGESTION", "NOTHING"]) {
      const { mp } = createPuller(file, [
        { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: text } }] } },
      ]);
      const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
      assert.equal(r.ok, true);
      assert.equal(r.kind, "no_suggestion", text);
    }
  });
});

test("SUG21-D04: parser-rejected non-empty output is invalid_response, never no_suggestion", async () => {
  await withCfg(async (file) => {
    const { mp } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "我去看看设置" } }] } },
    ]);
    const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r.ok, false);
    assert.equal(r.kind, "invalid_response", "助手口吻/占位符输出不得伪装成合法无建议");
  });
});

test("an over-long suggestion is rejected as invalid_response, not rendered", async () => {
  await withCfg(async (file) => {
    const { mp } = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "继续".repeat(46) } }] } },
    ]);
    const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r.ok, false);
    assert.equal(r.kind, "invalid_response", "超过 90 字的输出按无效响应收口");
  });
});

test("the length gate boundary is 90: exactly 90 chars pass, 91+ are rejected", async () => {
  await withCfg(async (file) => {
    const at90 = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "继续".repeat(45) } }] } },
    ]);
    const r = await at90.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r.ok, true);
    assert.equal(r.kind, "suggestion");
    assert.equal(r.suggestion.length, 90, "90 字整放行");

    const at91 = createPuller(file, [
      { url: "https://relay.example.com/chat/completions", body: { choices: [{ finish_reason: "stop", message: { content: "继续".repeat(45) + "好" } }] } },
    ]);
    const r2 = await at91.mp.suggestNextPrompt("custom-relay", "gpt-4o", TURNS, {});
    assert.equal(r2.ok, false);
    assert.equal(r2.kind, "invalid_response", "91 字起按无效响应收口");
  });
});

test("turns must end with an assistant message", async () => {
  await withCfg(async (file) => {
    const { mp, calls } = createPuller(file, []);
    const r = await mp.suggestNextPrompt("custom-relay", "gpt-4o", [{ role: "user", content: "只有用户" }], {});
    assert.equal(r.ok, false);
    assert.equal(r.kind, "invalid_input");
    assert.equal(calls.length, 0);
  });
});
