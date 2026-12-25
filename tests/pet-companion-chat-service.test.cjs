/* pet-companion-chat-service.test.cjs（A03'）——src/pet/13-chat-service.cjs（PC4 Beta 重写）：
 * 本地路径零模型调用（无 puller 也可用，T091）、唯一语料源（vm 加载真实 16-corpus-data.cjs，
 * chat 类 35 条；选句不重复直到池尽）、意图/语言/人格过滤、AI 路径白名单（白名单外拒绝）、
 * 预算原子预留/超限拒绝/取消与失败记账 {budget:{used,limit}}、历史内存化（只 {role,text}、
 * 按 petKey 隔离、V1 遗留文件只读播种且绝不写盘、显式 delete 连带清理）、迟到回包丢弃
 * （代际）、切窗/卸载丢弃、缺 puller 时 send unavailable + models unavailable、输出限长与
 * 各钳制、busy 上限、X01 处置（无 reserveAuto、零定时器、本地路径无 fetch/https 可达）。
 * 零联网：chatComplete 全注入。 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { loadPetLibrary, ROOT } = require("./helpers/pet_load.cjs");

const pet = loadPetLibrary();
const T0 = 1700000000000;   // 固定锚点（本地日期断言只看预算文件行为，不依赖时区）

const KEY = "native:g";
const KEY2 = "native:c";
const MODELS = [{ providerId: "plan:p1", modelId: "glm-x", providerName: "GLM" }, { providerId: "host:custom", modelId: "m2", providerName: "" }];

/* ---------- 真实语料（vm 加载 16 分片，不依赖拼接产物） ---------- */

const CORPUS_SRC = fs.readFileSync(path.join(ROOT, "src", "pet", "16-corpus-data.cjs"), "utf8");
const corpusSandbox = { console, Math, Array, Object };
vm.runInNewContext(CORPUS_SRC, corpusSandbox, { filename: "16-corpus-data.cjs" });
const REAL_CORPUS = corpusSandbox.PC4_CORPUS_DATA;
const CHAT_ENTRIES = REAL_CORPUS.entries.filter(function (e) { return e.category === "chat"; });

/* 桩语料：7 条 chat（weight 可控）+ 2 条非 chat（必须被过滤掉）。 */
function stubCorpus() {
  const chat = [];
  for (let i = 1; i <= 7; i++) {
    chat.push({ id: "chat.question." + String(i).padStart(3, "0"), category: "chat", subtype: "question", zh: "桩问题" + i + "？", en: "Stub question " + i + "?", topics: ["general"], personas: i <= 4 ? ["default", "worker"] : ["calm"], tone: "soft", weight: i });
  }
  const other = [
    { id: "daily.x.001", category: "daily", subtype: "x", zh: "不是聊天", en: "not chat", topics: ["general"], personas: ["default"], tone: "soft", weight: 5 },
    { id: "work.typing.001", category: "work", subtype: "typing", zh: "也不是聊天", en: "also not chat", topics: ["code"], personas: ["default"], tone: "soft", weight: 5 },
  ];
  return { version: 1, count: chat.length + other.length, entries: chat.concat(other) };
}

/* ---------- 夹具 ---------- */

function makeSvc(opts) {
  const o = opts || {};
  const state = { calls: [], logs: [], pending: [] };
  let nowMs = o.now != null ? o.now : T0;
  const root = o.root || fs.mkdtempSync(path.join(os.tmpdir(), "pc4-chat-test-"));
  const svcDeps = {
    now: function () { return nowMs; },
    log: function () { state.logs.push(Array.prototype.slice.call(arguments).join(" ")); },
    root: root,
    fs: fs,
    corpus: o.corpus !== undefined ? o.corpus : stubCorpus(),
  };
  if (o.puller !== null) {
    let n = 0;
    svcDeps.puller = {
      chatModels: o.chatModels === undefined ? function () { return MODELS; } : o.chatModels,
      chatComplete: function (pid, mid, messages, opts2) {
        n++;
        state.calls.push({ pid: pid, mid: mid, messages: messages, opts: opts2, n: n });
        const fn = o.chatComplete || function () { return { ok: true, text: "我在呢。", model: mid }; };
        return Promise.resolve().then(function () { return fn(pid, mid, messages, opts2, n); });
      },
    };
  }
  const svc = pet.pc4CreateChatService(svcDeps);
  return {
    svc, state, root, deps: svcDeps,
    setNow: function (ms) { nowMs = ms; },
    advance: function (ms) { nowMs += ms; },
    completeCalls: function () { return state.calls.length; },
  };
}

function call(svc, action, payload, wcId) {
  let wc;
  if (wcId === undefined) wc = { id: 1 };        // 缺省窗 1
  else if (wcId === null) wc = null;             // 显式 null = 无窗口身份
  else wc = { id: wcId };
  return Promise.resolve(svc.handle(action, payload || {}, wc)).then(function (r) { return JSON.parse(JSON.stringify(r)); });
}

function chatDir(root) { return path.join(root, "chat"); }
function legacyFile(root, petKey) {
  const safe = String(petKey).replace(/[^a-z0-9._-]/g, "_");
  return path.join(chatDir(root), safe + ".json");
}

/* 挂起式 chatComplete：记录调用，回执经 pending[].settle 手动放行；abort 即 reject
 * （ignoreAbort:true 模拟不理会中止信号的迟到回包）。 */
function hangComplete(state, opts) {
  return function (pid, mid, messages, opts2) {
    state.calls.push({ pid: pid, mid: mid, messages: messages, opts: opts2 });
    return new Promise(function (resolve, reject) {
      const entry = {
        settle: function (v) {
          const i = state.pending.indexOf(entry);
          if (i >= 0) state.pending.splice(i, 1);
          if (v && v.ok) resolve(v); else reject(v || Object.assign(new Error("cancelled"), { kind: "cancelled" }));
        },
      };
      state.pending.push(entry);
      if (!(opts && opts.ignoreAbort) && opts2 && opts2.signal) {
        opts2.signal.addEventListener("abort", function () { entry.settle(null); });
      }
    });
  };
}

const tick = function () { return new Promise(function (r) { setImmediate(r); }); };

/* ---------- 唯一语料源与本地路径（T091：本地聊天可用且不调用模型） ---------- */

test("唯一语料源：vm 加载真实 16 分片，chat 类齐全且无重复", () => {
  assert.ok(REAL_CORPUS && Array.isArray(REAL_CORPUS.entries), "PC4_CORPUS_DATA 可由 16 分片独立加载");
  assert.ok(CHAT_ENTRIES.length >= 35, "chat 类不少于配额下限 35 条");
  const ids = new Set();
  for (const e of CHAT_ENTRIES) {
    assert.ok(e.id && e.category === "chat" && e.zh && e.en && Array.isArray(e.personas) && e.personas.length, e.id);
    ids.add(e.id);
  }
  assert.equal(ids.size, CHAT_ENTRIES.length, "chat id 无重复");
});

test("本地发送零模型调用：无 puller 也可用、不建预算文件、零写盘（T091）", async () => {
  const h = makeSvc({ puller: null, corpus: REAL_CORPUS });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好呀", mode: "local" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.kind, "local");
  assert.equal(res.line.subtype, "greeting");
  assert.ok(res.line.id.indexOf("chat.") === 0, "line.id 出自唯一语料：" + res.line.id);
  assert.ok(CHAT_ENTRIES.some(function (e) { return e.id === res.line.id; }), "line.id 在真实 chat 池内");
  assert.ok(res.line.text && res.line.lang === "zh");
  assert.equal(h.completeCalls(), 0, "零 chatComplete 调用");
  assert.equal(res.budget, undefined, "本地路径零预算字段");
  assert.equal(fs.existsSync(chatDir(h.root)), false, "本地路径零写盘（不建目录不落文件）");
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist.messages, [], "本地路径不进历史");
  assert.equal(fs.existsSync(chatDir(h.root)), false, "历史也不建文件");
});

test("本地哨兵 model.providerId==='local' 等价 mode:'local'，同样零模型", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "晚安", model: { providerId: "local" } });
  assert.equal(res.ok, true);
  assert.equal(res.kind, "local");
  assert.equal(res.line.subtype, "night");
  assert.equal(h.completeCalls(), 0);
});

test("本地意图子型（轻量关键词表）：night/greeting/cheer/question/中性不过滤", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const cases = [["晚安", "night"], ["你好呀", "greeting"], ["加油，你可以的", "cheer"], ["这个怎么用？", "question"]];
  for (const [text, want] of cases) {
    const res = await call(h.svc, "chat-send", { petKey: KEY, text: text, mode: "local" });
    assert.equal(res.ok, true, text);
    assert.equal(res.line.subtype, want, text + " → " + want);
  }
  const neutral = await call(h.svc, "chat-send", { petKey: KEY, text: "嗯。", mode: "local" });
  assert.equal(neutral.ok, true);
  assert.ok(CHAT_ENTRIES.some(function (e) { return e.id === neutral.line.id; }));
});

test("本地语言：req.lang 优先，缺省按 CJK 判", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const zh = await call(h.svc, "chat-send", { petKey: KEY, text: "hello", mode: "local", lang: "zh" });
  const entryZh = CHAT_ENTRIES.find(function (e) { return e.id === zh.line.id; });
  assert.equal(zh.line.lang, "zh");
  assert.equal(zh.line.text, entryZh.zh, "zh 行文本取语料 zh 字段");
  const en = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local", lang: "en" });
  const entryEn = CHAT_ENTRIES.find(function (e) { return e.id === en.line.id; });
  assert.equal(en.line.lang, "en");
  assert.equal(en.line.text, entryEn.en, "en 行文本取语料 en 字段");
});

test("本地 persona 过滤：有命中只在命中内选；无命中放宽人格不报错", async () => {
  const c = stubCorpus();
  const h = makeSvc({ corpus: c });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "为什么？", mode: "local", personaPreset: "calm" });
  assert.equal(res.ok, true);
  assert.ok(["chat.question.005", "chat.question.006", "chat.question.007"].indexOf(res.line.id) >= 0, "calm 桩条目内选：" + res.line.id);
  const h2 = makeSvc({ corpus: c });
  const res2 = await call(h2.svc, "chat-send", { petKey: KEY, text: "为什么？", mode: "local", personaPreset: "playful" });
  assert.equal(res2.ok, true, "人格无命中放宽到全池");
});

test("选句不重复直到池尽：真实 chat 池连发全不同，池尽后重开一轮", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const total = CHAT_ENTRIES.length;
  const seen = new Set();
  for (let i = 0; i < total; i++) {
    const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local" });
    assert.equal(res.ok, true, "第 " + (i + 1) + " 次");
    assert.ok(!seen.has(res.line.id), "第 " + (i + 1) + " 次不重复：" + res.line.id);
    seen.add(res.line.id);
  }
  assert.equal(seen.size, total, "整轮池尽");
  const again = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local" });
  assert.equal(again.ok, true, "池尽后重开展示环继续可用");
  assert.ok(seen.has(again.line.id));
});

test("本地展示环避开最近已展示（小池连发无重复）；两条发送链 petKey 互不影响", async () => {
  const h = makeSvc({});
  const seen = [];
  for (let i = 0; i < 7; i++) {
    const res = await call(h.svc, "chat-send", { petKey: KEY, text: "为什么？", mode: "local" });
    assert.equal(res.ok, true);
    assert.ok(seen.indexOf(res.line.id) < 0, "7 条桩池连发不重复");
    seen.push(res.line.id);
  }
  const h2 = makeSvc({});
  const r1 = await call(h2.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local" });
  const r2 = await call(h2.svc, "chat-send", { petKey: KEY2, text: "你好", mode: "local" });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true, "不同 petKey 各自有独立展示环与种子");
});

test("语料缺席 fail-closed：本地路径 unavailable（宁可不说）", async () => {
  const h = makeSvc({ puller: null, corpus: { version: 1, count: 0, entries: [] } });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local" });
  assert.equal(res.ok, false);
  assert.equal(res.error, "unavailable");
  assert.equal(h.completeCalls(), 0);
});

test("非 chat 条目不可达：本地选句只出自 category==='chat'（桩含 daily/work 干扰项）", async () => {
  const h = makeSvc({});
  for (let i = 0; i < 12; i++) {
    const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好 " + i, mode: "local" });
    assert.equal(res.ok, true);
    assert.equal(res.line.id.indexOf("chat."), 0, res.line.id);
  }
});

/* ---------- AI 路径：白名单、预算、输出限长、历史 ---------- */

test("AI 发送成功：预算 {used,limit}、回复形状、内存历史只 {role,text}", async () => {
  const h = makeSvc({
    corpus: REAL_CORPUS,
    chatComplete: function () { return { ok: true, text: "我在呢。", model: "glm-x", usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }; },
  });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好呀", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 20 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.kind, "model");
  assert.equal(res.reply.source, "model");
  assert.equal(res.reply.text, "我在呢。");
  assert.deepEqual(res.reply.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  assert.deepEqual(res.budget, { used: 1, limit: 20 });
  assert.equal(res.rounds, 1);
  assert.equal(h.completeCalls(), 1);
  const sent = h.state.calls[0];
  assert.deepEqual([sent.pid, sent.mid], ["plan:p1", "glm-x"]);
  assert.equal(sent.opts.maxTokens, 512, "缺省输出限长 512");
  assert.ok(sent.opts.signal && typeof sent.opts.signal.aborted === "boolean", "带可中止信号");
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.equal(hist.ok, true);
  assert.deepEqual(hist.messages, [{ role: "user", text: "你好呀" }, { role: "assistant", text: "我在呢。" }], "只保留 {role,text}");
  assert.equal(hist.rounds, 1);
  /* 用户文本只在内存：落盘的只有预算文件（不含用户文本），无历史文件。 */
  const names = fs.readdirSync(chatDir(h.root)).sort();
  assert.deepEqual(names, ["chat-budget.json"], "无历史文件，只有预算文件：" + names.join(","));
  const budgetDoc = JSON.parse(fs.readFileSync(path.join(chatDir(h.root), "chat-budget.json"), "utf8"));
  assert.equal(JSON.stringify(budgetDoc).indexOf("你好呀") < 0, true, "预算文件不含用户文本");
});

test("预算跨实例持久与超限拒绝；记账如实回 {budget:{used,limit}}", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc4-chat-budget-"));
  const h1 = makeSvc({ root: root, corpus: REAL_CORPUS });
  const r1 = await call(h1.svc, "chat-send", { petKey: KEY, text: "一", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  const r2 = await call(h1.svc, "chat-send", { petKey: KEY, text: "二", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  assert.deepEqual([r1.budget.used, r2.budget.used], [1, 2]);
  const r3 = await call(h1.svc, "chat-send", { petKey: KEY, text: "三", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, "budget_exhausted");
  assert.deepEqual(r3.budget, { used: 2, limit: 2 });
  assert.equal(h1.completeCalls(), 2, "超限请求不发起");
  /* 新实例（同 root）：预算延续；当日翻车立即拒绝。 */
  const h2 = makeSvc({ root: root, corpus: REAL_CORPUS });
  const r4 = await call(h2.svc, "chat-send", { petKey: KEY, text: "四", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  assert.equal(r4.ok, false);
  assert.deepEqual(r4.budget, { used: 2, limit: 2 });
  /* 当地日期滚动后归零。 */
  h2.advance(36 * 3600 * 1000);
  const r5 = await call(h2.svc, "chat-send", { petKey: KEY, text: "五", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  assert.equal(r5.ok, true);
  assert.deepEqual(r5.budget, { used: 1, limit: 2 });
  /* 损坏预算文件按未用处理，不静默重建语义之外的值。 */
  fs.writeFileSync(path.join(chatDir(root), "chat-budget.json"), "{not json", "utf8");
  const h3 = makeSvc({ root: root, corpus: REAL_CORPUS });
  const r6 = await call(h3.svc, "chat-send", { petKey: KEY, text: "六", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 2 });
  assert.equal(r6.ok, true);
  assert.deepEqual(r6.budget, { used: 1, limit: 2 });
});

test("白名单外模型拒绝：model_unavailable、不烧预算、零模型调用", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "nope", modelId: "m" } });
  assert.equal(res.ok, false);
  assert.equal(res.error, "model_unavailable");
  assert.equal(res.budget, undefined, "白名单拒绝发生在预留之前");
  assert.equal(h.completeCalls(), 0);
  assert.equal(fs.existsSync(chatDir(h.root)), false, "不建预算文件");
  const res2 = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "GLM-X" } });
  assert.equal(res2.ok, false, "大小写不同的写法同样按白名单精确匹配拒绝");
});

test("缺 puller：AI send unavailable（reason restart-required）、models unavailable、caps 不支持；本地不受影响", async () => {
  const h = makeSvc({ puller: null, corpus: REAL_CORPUS });
  assert.deepEqual(h.svc.caps(), { supported: false, reason: "restart-required" });
  const send = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(send.ok, false);
  assert.equal(send.error, "unavailable");
  const models = await call(h.svc, "chat-models", {});
  assert.equal(models.ok, false);
  assert.equal(models.error, "unavailable");
  const local = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "local" });
  assert.equal(local.ok, true, "本地路径不依赖 puller");
});

test("chat-models：白名单候选只透出 providerId/modelId/providerName", async () => {
  const h = makeSvc({});
  const res = await call(h.svc, "chat-models", {});
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, [
    { providerId: "plan:p1", modelId: "glm-x", providerName: "GLM" },
    { providerId: "host:custom", modelId: "m2", providerName: "" },
  ]);
  const h2 = makeSvc({ chatModels: function () { throw new Error("boom"); } });
  const res2 = await call(h2.svc, "chat-models", {});
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.models, [], "chatModels 抛错按空表处理（候选缺席不隐式换源）");
});

test("输出限长与钳制：outputLimit 64–1024、historyRounds 0–20、dailyLimit 0–500", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, outputLimit: 9999, historyRounds: 99, dailyLimit: 9999 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.budget, { used: 1, limit: 500 }, "dailyLimit 上钳 500");
  assert.equal(h.state.calls[0].opts.maxTokens, 1024, "outputLimit 上钳 1024");
  const h2 = makeSvc({ corpus: REAL_CORPUS });
  const res2 = await call(h2.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, outputLimit: 1, historyRounds: -3, dailyLimit: 0 });
  assert.equal(res2.ok, false);
  assert.equal(res2.error, "budget_exhausted");
  assert.deepEqual(res2.budget, { used: 0, limit: 0 }, "dailyLimit 下钳 0 → 立即超限");
  assert.equal(h2.completeCalls(), 0);
});

test("0 轮不带历史、多轮按存储顺序取尾；persona 进 system 且剥控制字符", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  await call(h.svc, "chat-send", { petKey: KEY, text: "第一问", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  const pending = [];
  h.state.calls.length = 0;
  const spy = function (pid, mid, messages, opts) {
    pending.push(messages);
    return { ok: true, text: "回" + pending.length };
  };
  h.deps.puller.chatComplete = spy;
  const r0 = await call(h.svc, "chat-send", { petKey: KEY, text: "零轮", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, historyRounds: 0, persona: "\u0000元气伙伴" });
  assert.equal(r0.ok, true);
  assert.equal(pending[0].length, 2, "0 轮 = system + user");
  assert.equal(pending[0][0].role, "system");
  assert.equal(pending[0][0].content.indexOf("元气伙伴"), 0, "persona 在 system 顶部且控制字符已剥");
  assert.equal(pending[0][pending[0].length - 1].content, "零轮");
  const r2 = await call(h.svc, "chat-send", { petKey: KEY, text: "两轮", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, historyRounds: 2 });
  assert.equal(r2.ok, true);
  assert.equal(pending[1].length, 6, "2 轮 = system + 4 历史 + user");
  assert.equal(pending[1][1].content, "第一问", "历史从最旧整轮取尾");
  assert.equal(pending[1][pending[1].length - 1].content, "两轮");
});

/* ---------- 取消 / 迟到回包 / busy ---------- */

test("取消：发起即计一次预算、回执 cancelled、不落历史", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state);
  const p = call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  await tick();
  await tick();
  assert.equal(h.state.calls.length, 1, "请求已发起");
  const cancel = await call(h.svc, "chat-cancel", {}, 1);
  assert.equal(cancel.ok, true);
  assert.equal(cancel.cancelled, 1);
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.error, "cancelled");
  assert.deepEqual(res.budget, { used: 1, limit: 20 }, "取消不退预算（发起即计一次）");
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist.messages, [], "取消不落历史");
  /* 代际推进：新一次发送走全新调用。 */
  h.deps.puller.chatComplete = function () { return { ok: true, text: "新的回复" }; };
  const again = await call(h.svc, "chat-send", { petKey: KEY, text: "再问", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(again.ok, true);
  assert.equal(again.reply.text, "新的回复");
  assert.equal(again.budget.used, 2);
});

test("迟到回包丢弃（代际）：取消后 chatComplete 才回成功——仍按 cancelled 结束、不落历史、不改预算", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state, { ignoreAbort: true });
  const p = call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  await tick();
  await tick();
  const cancel = await call(h.svc, "chat-cancel", {}, 1);
  assert.equal(cancel.ok, true);
  assert.equal(h.state.pending.length, 1, "桩回执仍挂起（不理会中止信号的迟到回包）");
  h.state.pending[0].settle({ ok: true, text: "迟到的回复" });
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.error, "cancelled");
  assert.deepEqual(res.budget, { used: 1, limit: 20 });
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist.messages, [], "迟到回包不落历史");
});

test("chat-cancel 无窗口身份拒绝；切窗（cancelByWc）只中止本窗在途", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state);
  const noWc = await call(h.svc, "chat-cancel", {}, null);
  assert.equal(noWc.ok, false);
  assert.equal(noWc.error, "invalid");
  const p1 = call(h.svc, "chat-send", { petKey: KEY, text: "窗1", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  const p2 = call(h.svc, "chat-send", { petKey: KEY2, text: "窗2", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 2);
  await tick();
  await tick();
  h.svc.cancelByWc(1);
  const r1 = await p1;
  assert.equal(r1.error, "cancelled", "窗 1 被中止");
  assert.equal(h.state.pending.length, 1, "窗 2 仍在途");
  h.state.pending[0].settle({ ok: true, text: "窗2回复" });
  const r2 = await p2;
  assert.equal(r2.ok, true, "窗 2 不受影响");
});

test("sync / dispose：全部在途按 cancelled 结束、不落历史", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state);
  const p1 = call(h.svc, "chat-send", { petKey: KEY, text: "甲", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  await tick();
  await tick();
  h.svc.sync();
  const r1 = await p1;
  assert.equal(r1.error, "cancelled");
  const p2 = call(h.svc, "chat-send", { petKey: KEY, text: "乙", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  await tick();
  await tick();
  h.svc.dispose();
  const r2 = await p2;
  assert.equal(r2.error, "cancelled");
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist.messages, []);
});

test("busy 上限：每 pet/窗 1 个在途、全局 2 个", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state);
  const a = call(h.svc, "chat-send", { petKey: KEY, text: "一", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  const b = call(h.svc, "chat-send", { petKey: KEY2, text: "二", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 2);
  await tick();
  await tick();
  const dup = await call(h.svc, "chat-send", { petKey: KEY, text: "三", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  assert.equal(dup.ok, false);
  assert.equal(dup.error, "busy");
  const third = await call(h.svc, "chat-send", { petKey: "native:d", text: "四", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 3);
  assert.equal(third.ok, false);
  assert.equal(third.error, "busy");
  assert.equal(third.detail, "global");
  assert.equal(h.state.pending.length, 2);
  const e0 = h.state.pending[0], e1 = h.state.pending[1];   // settle 会把条目从 pending 摘除，先取引用
  e0.settle({ ok: true, text: "回一" });
  e1.settle({ ok: true, text: "回二" });
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
});

test("泵烙键 wire 形状（I-P2a）：{action,requestId,protocol} 整包打 handle 不再 invalid；未知载荷键仍 fail-closed", async () => {
  const h = makeSvc({});
  /* 生产链泵把传输键烙进 req 整包转发（R7 probe7 [C1-C3] 实证）：整包打 handle 须 ok。 */
  const res = await call(h.svc, "chat-models", { action: "chat-models", requestId: "x", protocol: 2 });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.models.length, 2, "烙键剥除后正常出候选");
  /* 带载荷键的 action 同样受理：传输键剥除后按键表校验。 */
  const h2 = makeSvc({ corpus: REAL_CORPUS });
  const local = await call(h2.svc, "chat-send", { action: "chat-send", requestId: "y", protocol: 2, petKey: KEY, text: "你好", mode: "local" });
  assert.equal(local.ok, true, JSON.stringify(local));
  assert.equal(local.kind, "local");
  /* 真正的未知载荷键（非传输键）仍 invalid。 */
  const bad = await call(h2.svc, "chat-history", { requestId: "z", petKey: KEY, evil: 1 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid");
});

/* ---------- 失败回执与净化 ---------- */

test("失败回执如实：kind→error 映射、budget 保留、不隐式换模型不隐式落本地", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { return { ok: false, kind: "timeout" }; } });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(res.ok, false);
  assert.equal(res.error, "timeout");
  assert.deepEqual(res.budget, { used: 1, limit: 20 });
  const cases = { network: "network", auth: "unauthorized", plan_auth: "unauthorized", weird: "unavailable" };
  for (const kind of Object.keys(cases)) {
    const h2 = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { return { ok: false, kind: kind }; } });
    const r = await call(h2.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
    assert.equal(r.error, cases[kind], kind);
  }
  const hThrow = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { throw new Error("boom"); } });
  const rThrow = await call(hThrow.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(rThrow.error, "network", "reject 无 kind → network");
});

test("回复净化与危险拒绝：硬危险 unsafe_reply；空回复 unavailable；历史不写", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { return { ok: true, text: "<script>alert(1)</script>" }; } });
  const res = await call(h.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(res.ok, false);
  assert.equal(res.error, "unsafe_reply");
  const h2 = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { return { ok: true, text: "看[这个](https://x.com) `code` **粗**" }; } });
  const res2 = await call(h2.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(res2.ok, true);
  assert.equal(res2.reply.text, "看这个 code 粗", "净化后纯文本");
  const h3 = makeSvc({ corpus: REAL_CORPUS, chatComplete: function () { return { ok: true, text: "```js\n```" }; } });
  const res3 = await call(h3.svc, "chat-send", { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(res3.ok, false);
  assert.equal(res3.error, "unavailable", "净化后为空按不可用");
});

/* ---------- 历史隔离、V1 只读播种与显式 delete ---------- */

test("历史按 petKey 隔离；上限 20 轮（40 条）从最旧整轮丢弃", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  await call(h.svc, "chat-send", { petKey: KEY, text: "g1", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  await call(h.svc, "chat-send", { petKey: KEY2, text: "c1", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  const hg = await call(h.svc, "chat-history", { petKey: KEY });
  const hc = await call(h.svc, "chat-history", { petKey: KEY2 });
  assert.equal(hg.messages[0].text, "g1");
  assert.equal(hc.messages[0].text, "c1");
  assert.equal(hg.messages.length, 2);
  for (let i = 0; i < 22; i++) {
    await call(h.svc, "chat-send", { petKey: KEY, text: "g" + (i + 2), mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" }, dailyLimit: 500 });
  }
  const big = await call(h.svc, "chat-history", { petKey: KEY });
  assert.equal(big.messages.length, 40, "内存历史上限 20 轮");
  assert.equal(big.messages[0].text, "g4", "从最旧整轮丢弃");
  assert.equal(big.rounds, 20);
});

test("V1 遗留历史只读播种：同路径 0600 保持、字节不变、只取 {role,text} 最近 20 轮；delete 连带清理", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc4-chat-legacy-"));
  const file = legacyFile(root, KEY);
  fs.mkdirSync(chatDir(root), { recursive: true, mode: 0o700 });
  const legacy = { schemaVersion: 1, petKey: KEY, messages: [] };
  for (let i = 0; i < 25; i++) {
    legacy.messages.push({ role: "user", text: "旧问" + i, at: T0 + i, source: "model" });
    legacy.messages.push({ role: "assistant", text: "旧答" + i, at: T0 + i, source: "model", usage: { totalTokens: 9 } });
  }
  const before = JSON.stringify(legacy);
  fs.writeFileSync(file, before, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
  const h = makeSvc({ root: root, corpus: REAL_CORPUS });
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.equal(hist.ok, true);
  assert.equal(hist.messages.length, 40, "只播种最近 20 轮");
  assert.deepEqual(hist.messages[0], { role: "user", text: "旧问5" }, "剥元数据取 {role,text}，从最旧整轮丢弃");
  assert.deepEqual(hist.messages[39], { role: "assistant", text: "旧答24" });
  assert.equal(fs.readFileSync(file, "utf8"), before, "播种只读不改字节");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "0600 保持");
  /* AI 发送后遗留文件仍原样（用户文本不写盘）。 */
  await call(h.svc, "chat-send", { petKey: KEY, text: "新问", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } });
  assert.equal(fs.readFileSync(file, "utf8"), before, "AI 链不回写遗留文件");
  const hist2 = await call(h.svc, "chat-history", { petKey: KEY });
  assert.equal(hist2.messages.length, 40, "内存历史上限 20 轮：播种 40 + 本轮 2 → 裁掉最旧一轮");
  assert.deepEqual(hist2.messages[0], { role: "user", text: "旧问6" }, "裁掉的是最旧整轮");
  assert.deepEqual(hist2.messages[39], { role: "assistant", text: "我在呢。" }, "最新一轮在尾部");
  /* 显式 delete：清内存 + 移除遗留文件。 */
  const del = await call(h.svc, "chat-delete", { petKey: KEY });
  assert.equal(del.ok, true);
  assert.equal(fs.existsSync(file), false, "遗留文件按同路径移除");
  const hist3 = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist3.messages, []);
});

test("损坏 / 超限 V1 遗留文件按空播种、原字节保留；delete 时移除", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc4-chat-corrupt-"));
  fs.mkdirSync(chatDir(root), { recursive: true, mode: 0o700 });
  const bad = legacyFile(root, KEY);
  fs.writeFileSync(bad, "{broken", "utf8");
  const h = makeSvc({ root: root, corpus: REAL_CORPUS });
  const hist = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(hist.messages, [], "损坏遗留按空历史");
  assert.equal(fs.readFileSync(bad, "utf8"), "{broken", "损坏文件原样保留（不备份改名不覆盖）");
  const big = legacyFile(root, KEY2);
  fs.writeFileSync(big, "x".repeat(2 * 1024 * 1024 + 1), "utf8");
  const h2 = makeSvc({ root: root, corpus: REAL_CORPUS });
  const hist2 = await call(h2.svc, "chat-history", { petKey: KEY2 });
  assert.deepEqual(hist2.messages, [], "超 2MiB 不读入内存");
  const del = await call(h2.svc, "chat-delete", { petKey: KEY2 });
  assert.equal(del.ok, true);
  assert.equal(fs.existsSync(big), false);
});

test("chat-delete 连带取消同 petKey 在途（I-P2b）：迟到成功回包不复活历史；其它 petKey 不受影响", async () => {
  const h = makeSvc({ corpus: REAL_CORPUS });
  h.deps.puller.chatComplete = hangComplete(h.state, { ignoreAbort: true });
  const p1 = call(h.svc, "chat-send", { petKey: KEY, text: "甲", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 1);
  const p2 = call(h.svc, "chat-send", { petKey: KEY2, text: "乙", mode: "follow", model: { providerId: "plan:p1", modelId: "glm-x" } }, 2);
  await tick();
  await tick();
  assert.equal(h.state.pending.length, 2, "两个在途都已发起");
  const del = await call(h.svc, "chat-delete", { petKey: KEY });
  assert.equal(del.ok, true);
  /* 迟到的成功回包此刻才放行：KEY 的在途已被 delete 移除（代际失效）→ 按 cancelled 结束。 */
  h.state.pending[0].settle({ ok: true, text: "迟到的回复" });
  const r1 = await p1;
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "cancelled");
  assert.deepEqual(r1.budget, { used: 1, limit: 20 }, "发起即计一次，delete 取消不退回");
  const histA = await call(h.svc, "chat-history", { petKey: KEY });
  assert.deepEqual(histA.messages, [], "delete 后迟到成功回包不复活历史");
  /* 其它 petKey 的在途不受本次 delete 影响：正常成功落历史。 */
  h.state.pending[0].settle({ ok: true, text: "正常回复" });
  const r2 = await p2;
  assert.equal(r2.ok, true);
  assert.equal(r2.reply.text, "正常回复");
  const histB = await call(h.svc, "chat-history", { petKey: KEY2 });
  assert.deepEqual(histB.messages, [{ role: "user", text: "乙" }, { role: "assistant", text: "正常回复" }]);
});

test("非法请求：坏 petKey / 空文 / 超长 / 控制字符 / 未知 action / chat-delete 坏键", async () => {
  const h = makeSvc({});
  for (const payload of [
    { petKey: "lib:x", text: "你好", mode: "local" },
    { petKey: KEY, text: "", mode: "local" },
    { petKey: KEY, text: "x".repeat(4001), mode: "local" },
    { petKey: KEY, text: "a\u0000b", mode: "local" },
    { petKey: KEY, text: "你好", mode: "follow", model: { providerId: "plan:p1" } },
    { petKey: KEY, text: "你好", mode: "follow", model: "glm-x" },
  ]) {
    const res = await call(h.svc, "chat-send", payload);
    assert.equal(res.ok, false, JSON.stringify(payload).slice(0, 40));
    assert.equal(res.error, "invalid");
  }
  const badHist = await call(h.svc, "chat-history", { petKey: "nope" });
  assert.equal(badHist.error, "invalid");
  const badDel = await call(h.svc, "chat-delete", { petKey: "nope" });
  assert.equal(badDel.error, "invalid");
  const badAction = await call(h.svc, "chat-send-auto", {});
  assert.equal(badAction.ok, false);
  assert.equal(badAction.kind, "unsupported");
});

/* ---------- X01/X07 处置：无自动入口、零定时器、本地路径无联网可达 ---------- */

test("X01：无 reserveAuto、无自动预留口、零定时器、本地路径无 fetch/https 可达", () => {
  const h = makeSvc({});
  assert.equal(typeof h.svc.reserveAuto, "undefined", "reserveAuto 已删除");
  assert.equal(typeof h.svc.handle, "function");
  const src = fs.readFileSync(path.join(ROOT, "src", "pet", "13-chat-service.cjs"), "utf8");
  assert.ok(!/function reserveAuto|reserveAuto\s*:/.test(src), "源码无 reserveAuto 定义与导出（头注释的删除说明不在此列）");
  assert.ok(!/\b(setTimeout|setInterval)\s*\(/.test(src), "零定时器");
  const localSegment = src.slice(src.indexOf("function sendLocal"), src.indexOf("function handleChatSend"));
  assert.ok(localSegment.length > 100, "本地路径段存在");
  assert.ok(!/\bfetch\s*\(|https?:\/\//.test(localSegment), "本地路径无 fetch/https 引用可达");
  const caps = h.svc.caps();
  assert.deepEqual(caps, { supported: true });
});
