/* overlay-pet-chat-core.test.cjs（A03'）——05-pet-chat-core.js（PC4 Beta 收敛重写）纯逻辑：
 * 本地选句走唯一语料 ZU_PC4_CORPUS（vm 加载 05-pet-corpus-data.js + 05-pet-chat-core.js）、
 * 无内嵌词库残留（对源码字符串断言旧词库文本不在）、意图关键词表与主进程输出一致、
 * AI 请求构造（载荷钳制 / 无隐式 fallback）、输入校验边界、模型来源选择、净化规则与主进程
 * pc4ChatSanitizeReply 输出对齐、硬危险形态、错误文案、能力守卫、浮窗几何。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("fs");
const path = require("path");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");
const { loadPetLibrary, ROOT } = require("./helpers/pet_load.cjs");

const SRC = readOverlayPart("05-pet-chat-core.js");
const CORPUS_SRC = fs.readFileSync(path.join(ROOT, "src", "overlay", "05-pet-corpus-data.js"), "utf8");
const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite };
vm.runInNewContext(CORPUS_SRC, sandbox, { filename: "05-pet-corpus-data.js" });
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-chat-core.js" });
const {
  zuPetChatValidateText, zuPetChatPickModel, zuPetChatLocalPick, zuPetChatPickFrom, zuPetChatIntentOf,
  zuPetChatSanitizeReply, zuPetChatReplyDanger, zuPetChatErrorText, zuPetChatRoundsOptions,
  zuPetChatSupportedOf, zuPetChatBuildSendReq, zuPetChatClampInt, ZU_PC4_CORPUS,
} = sandbox;

const host = (v) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v);

/* 主进程同规则实现（specs §3.2 单一规则源），两侧输出必须逐字节一致 */
const pet = loadPetLibrary({ slices: ["13-chat-service.cjs"] });

test("顶层零副作用", () => {
  assert.ok(!/\b(document|window|setTimeout|setInterval|addEventListener)\s*[.(]/.test(SRC));
});

test("X01：无内嵌词库残留（旧词库文本与 LOCAL_LINES 定义均已删除，唯一语料是 ZU_PC4_CORPUS）", () => {
  assert.ok(SRC.indexOf("我一直在这儿") < 0, "V1 内嵌台词文本已删");
  assert.ok(!/ZU_PET_CHAT_LOCAL_LINES\s*=/.test(SRC), "V1 词库定义已删（头注释的删除说明不在此列）");
  assert.ok(!/function zuPetChatLocalReply/.test(SRC), "V1 本地回复函数已删");
  assert.ok(/ZU_PC4_CORPUS/.test(SRC), "选句走唯一语料");
  assert.ok(typeof sandbox.ZU_PET_CHAT_LOCAL_LINES === "undefined");
});

test("唯一语料可达：chat 类 37 条在渲染端数据片中（与主进程 16 分片同源）", () => {
  const chats = ZU_PC4_CORPUS.entries.filter((e) => e.category === "chat");
  assert.ok(chats.length >= 35, "chat 条目数不少于配额下限 35");
  const petMain = loadPetLibrary({ slices: ["16-corpus-data.cjs"] });
  const mainChats = petMain.PC4_CORPUS_DATA.entries.filter((e) => e.category === "chat");
  assert.equal(chats.length, mainChats.length, "两端 chat 条目数一致");
  assert.deepEqual(
    chats.map((e) => e.id).join(","),
    mainChats.map((e) => e.id).join(","),
    "两端 chat id 集合一致（同源数据）"
  );
});

test("本地选句来自 ZU_PC4_CORPUS：意图子型 / 语言 / 语种缺省按 CJK 判", () => {
  const night = zuPetChatLocalPick({ text: "晚安" });
  assert.ok(night && night.id.indexOf("chat.") === 0, JSON.stringify(night));
  assert.equal(night.subtype, "night");
  assert.ok(ZU_PC4_CORPUS.entries.some((e) => e.id === night.id));
  assert.equal(night.text, ZU_PC4_CORPUS.entries.find((e) => e.id === night.id).zh, "缺省 CJK → zh 文本");
  const en = zuPetChatLocalPick({ text: "你好呀", lang: "en" });
  assert.equal(en.lang, "en");
  assert.equal(en.text, ZU_PC4_CORPUS.entries.find((e) => e.id === en.id).en);
  const neutral = zuPetChatLocalPick({ text: "嗯。" });
  assert.ok(neutral && ZU_PC4_CORPUS.entries.some((e) => e.id === neutral.id && e.category === "chat"));
});

test("本地选句：excludeIds 避开最近已展示；persona 过滤命中内选；语料缺席 null", () => {
  const seen = [];
  for (let i = 0; i < 6; i++) {
    const hit = zuPetChatLocalPick({ text: "这个为什么？", excludeIds: seen, seedText: "s" });
    assert.ok(hit, "第 " + (i + 1) + " 次有结果");
    assert.ok(seen.indexOf(hit.id) < 0, "避开已展示：" + hit.id);
    seen.push(hit.id);
  }
  /* persona 过滤：自建池验证命中内选与无命中放宽（真实 chat 语料的 personas 当前全覆盖，
   * 子集语义用可控池锁）。 */
  const pool = [
    { id: "chat.question.001", category: "chat", subtype: "question", zh: "甲", en: "a", personas: ["worker"], weight: 5 },
    { id: "chat.question.002", category: "chat", subtype: "question", zh: "乙", en: "b", personas: ["calm"], weight: 1 },
    { id: "chat.greeting.001", category: "chat", subtype: "greeting", zh: "丙", en: "c", personas: ["calm"], weight: 1 },
  ];
  const hitWorker = zuPetChatPickFrom(pool, { lang: "zh", subtype: "question", persona: "worker", excludeIds: [], seedText: "x" });
  assert.equal(hitWorker.id, "chat.question.001", "worker 只命中第一条");
  const hitCalm = zuPetChatPickFrom(pool, { lang: "zh", subtype: "question", persona: "calm", excludeIds: [], seedText: "x" });
  assert.equal(hitCalm.id, "chat.question.002");
  const hitNone = zuPetChatPickFrom(pool, { lang: "zh", subtype: "question", persona: "playful", excludeIds: [], seedText: "x" });
  assert.ok(hitNone && hitNone.id.indexOf("chat.question.") === 0, "人格无命中放宽 subtype 池");
  const hitExcluded = zuPetChatPickFrom(pool, { lang: "zh", subtype: "question", persona: "", excludeIds: ["chat.question.001", "chat.question.002"], seedText: "x" });
  assert.equal(hitExcluded.id, "chat.greeting.001", "question 池被排除尽 → 放宽到仅语言层（场景逐级放宽）");
  /* 语料片缺席：无 ZU_PC4_CORPUS 的独立沙箱里 fail-closed 回 null（宁可不说）。 */
  const bare = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite };
  vm.runInNewContext(SRC, bare, { filename: "05-pet-chat-core.js (bare)" });
  assert.equal(bare.zuPetChatLocalPick({ text: "晚安" }), null);
});

test("意图关键词表与主进程 pc4ChatIntentOf 输出一致（两端同表各自实现）", () => {
  const samples = ["晚安", "你好呀", "hello there", "加油，你可以的", "这个怎么用？", "为什么呀", "嗯。", "困了", "干得好！", "在吗", ""];
  for (const s of samples) assert.equal(zuPetChatIntentOf(s), pet.pc4ChatIntentOf(s), JSON.stringify(s));
});

test("AI 请求构造：钳制与形状；无隐式 fallback（模型解析不出拒绝，不落本地）", () => {
  const base = { petKey: "native:g", text: "你好", mode: "follow", cfg: {}, sessModel: { providerId: "sp", modelId: "sm" } };
  const r = zuPetChatBuildSendReq(base);
  assert.equal(r.ok, true);
  assert.deepEqual(host(r.payload.model), { providerId: "sp", modelId: "sm" });
  assert.equal(r.payload.outputLimit, 512, "缺省 512");
  assert.equal(r.payload.historyRounds, 6);
  assert.equal(r.payload.dailyLimit, 20);
  assert.equal(r.payload.mode, "follow");
  const clamped = zuPetChatBuildSendReq(Object.assign({}, base, { outputLimit: 9999, historyRounds: 99, dailyLimit: -5, mode: "fixed", cfg: { providerId: "p", modelId: "m" } }));
  assert.equal(clamped.ok, true);
  assert.deepEqual([clamped.payload.outputLimit, clamped.payload.historyRounds, clamped.payload.dailyLimit, clamped.payload.mode], [1024, 20, 0, "fixed"]);
  const local = zuPetChatBuildSendReq({ petKey: "native:g", text: "你好", mode: "local", cfg: {}, sessModel: null });
  assert.deepEqual(host(local.payload.model), { providerId: "local" }, "local 哨兵");
  assert.equal(local.payload.mode, "local");
  const noModel = zuPetChatBuildSendReq({ petKey: "native:g", text: "你好", mode: "follow", cfg: {}, sessModel: null });
  assert.deepEqual(host(noModel), { ok: false, error: "model_unavailable" }, "follow 无会话模型明确不可用，不隐式换本地");
  const fixedHalf = zuPetChatBuildSendReq({ petKey: "native:g", text: "你好", mode: "fixed", cfg: { providerId: "p" }, sessModel: null });
  assert.equal(fixedHalf.ok, false);
  const persona = zuPetChatBuildSendReq(Object.assign({}, base, { persona: "元气", personaPreset: "worker" }));
  assert.equal(persona.payload.persona, "元气");
  assert.equal(persona.payload.personaPreset, "worker");
  const bad = zuPetChatBuildSendReq({ petKey: "native:g", text: "", mode: "local", cfg: {} });
  assert.deepEqual(host(bad), { ok: false, error: "invalid" });
});

test("整数钳制纯函数：非整数回默认、越界收边界", () => {
  assert.equal(zuPetChatClampInt(7, 0, 20, 6), 7);
  assert.equal(zuPetChatClampInt("7", 0, 20, 6), 6);
  assert.equal(zuPetChatClampInt(7.5, 0, 20, 6), 6);
  assert.equal(zuPetChatClampInt(-1, 0, 20, 6), 0);
  assert.equal(zuPetChatClampInt(99, 0, 20, 6), 20);
  assert.equal(zuPetChatClampInt(NaN, 64, 1024, 512), 512);
});

test("输入校验：1–4000 码点、无控制字符、非字符串拒绝", () => {
  assert.equal(zuPetChatValidateText("a").ok, true);
  assert.equal(zuPetChatValidateText("x".repeat(4000)).ok, true, "恰 4000 码点合法");
  assert.equal(zuPetChatValidateText("x".repeat(4001)).ok, false);
  assert.equal(zuPetChatValidateText("").ok, false);
  assert.equal(zuPetChatValidateText("😀".repeat(4000)).ok, true, "代理对按码点计（4000 码点）");
  assert.equal(zuPetChatValidateText("😀".repeat(4001)).ok, false);
  assert.equal(zuPetChatValidateText("a\u0000b").ok, false);
  assert.equal(zuPetChatValidateText("a\u001bb").ok, false);
  assert.equal(zuPetChatValidateText("a\nb\tc").ok, true, "换行与制表允许");
  assert.equal(zuPetChatValidateText(null).ok, false);
  assert.equal(zuPetChatValidateText(42).ok, false);
});

test("模型来源选择：local 哨兵 / fixed / follow，不可用返回 null（无隐式 fallback）", () => {
  assert.deepEqual(host(zuPetChatPickModel("local", {}, null)), { providerId: "local" });
  assert.deepEqual(host(zuPetChatPickModel("fixed", { providerId: "p", modelId: "m" }, null)), { providerId: "p", modelId: "m" });
  assert.equal(zuPetChatPickModel("fixed", { providerId: "p" }, null), null, "fixed 半配置不可用");
  assert.equal(zuPetChatPickModel("fixed", {}, null), null);
  assert.deepEqual(host(zuPetChatPickModel("follow", {}, { providerId: "sp", modelId: "sm" })), { providerId: "sp", modelId: "sm" });
  assert.equal(zuPetChatPickModel("follow", {}, null), null, "follow 无会话模型不可用");
  assert.equal(zuPetChatPickModel("follow", {}, { providerId: "sp" }), null);
  assert.equal(zuPetChatPickModel("follow", {}, "junk"), null);
  assert.deepEqual(host(zuPetChatPickModel(undefined, {}, null)), null);
});

test("净化规则与主进程 pc4ChatSanitizeReply 输出逐字节一致", () => {
  const samples = [
    "```js\ncode\n```\n看[这个](https://x.com) [动作:wave] <b>加粗</b> https://y.com **OK** `done`",
    "<think>思考</think>正文",
    "普通一句话",
    "![alt](https://img) ![alt2](https://img2)",
    "# 标题\n- 列表项\n* 另一项",
    "多行\n\n保留\n换行",
  ];
  for (const s of samples) {
    assert.equal(zuPetChatSanitizeReply(s), pet.pc4ChatSanitizeReply(s), JSON.stringify(s.slice(0, 30)));
  }
  assert.ok(zuPetChatSanitizeReply(samples[0]).indexOf("看这个") >= 0);
  assert.ok(zuPetChatSanitizeReply(samples[0]).indexOf("http") < 0);
});

test("硬危险形态：script/javascript:/控制字符拒绝；普通文本放行", () => {
  assert.equal(zuPetChatReplyDanger("<script>alert(1)</script>"), true);
  assert.equal(zuPetChatReplyDanger("<SCRIPT >"), true);
  assert.equal(zuPetChatReplyDanger("go javascript:alert(1)"), true);
  assert.equal(zuPetChatReplyDanger("JAVASCRIPT: x"), true);
  assert.equal(zuPetChatReplyDanger("a\u0007b"), true);
  assert.equal(zuPetChatReplyDanger("a\u001bb"), true);
  assert.equal(zuPetChatReplyDanger("普通中文<script>混排"), true);
  assert.equal(zuPetChatReplyDanger("正常文本\n第二行\t制表"), false);
  assert.equal(zuPetChatReplyDanger("说 <b>加粗</b> 只是标签"), false, "普通 HTML 标签交给净化而非拒绝");
  assert.equal(zuPetChatReplyDanger(""), false);
});

test("错误文案：枚举全覆盖、双语、未知回退 unavailable；无 consent_required（V2 无自动 AI）", () => {
  const codes = ["invalid", "busy", "unauthorized", "model_unavailable", "budget_exhausted", "cancelled", "timeout", "network", "unsafe_reply", "unavailable", "io_error"];
  for (const c of codes) {
    const hit = zuPetChatErrorText(c, "zh");
    assert.ok(hit.text.length > 0 && hit.code, c);
    assert.ok(zuPetChatErrorText(c, "en").text.length > 0, c);
  }
  assert.ok(zuPetChatErrorText("model_unavailable", "zh").text.indexOf("不自动换模型") >= 0, "明确无 fallback 文案");
  assert.ok(zuPetChatErrorText("timeout", "zh").text.indexOf("计入") >= 0, "超时计入预算如实告知");
  assert.equal(zuPetChatErrorText("nope", "zh").code, "unavailable");
  assert.equal(zuPetChatErrorText("consent_required", "zh").code, "unavailable", "V2 已无同意门错误码");
});

test("轮数档与能力守卫", () => {
  assert.deepEqual(host(zuPetChatRoundsOptions()), [0, 2, 6, 10, 20]);
  assert.deepEqual(host(zuPetChatSupportedOf(null)), { supported: false, reason: "probe" });
  assert.deepEqual(host(zuPetChatSupportedOf({ chat: { supported: false, reason: "restart-required" } })), { supported: false, reason: "restart-required" });
  assert.deepEqual(host(zuPetChatSupportedOf({ chat: { supported: true } })), { supported: true });
  assert.deepEqual(host(zuPetChatSupportedOf({})), { supported: false, reason: "restart-required" });
  assert.deepEqual(host(zuPetChatSupportedOf({ chat: "junk" })), { supported: false, reason: "restart-required" });
});

/* ---------- v595：浮窗几何与宠物名映射（specs §5.4）---------- */
const {
  zuPetChatFitSize, zuPetChatFitPos, zuPetChatKindOfPetKey, zuPetChatTimeLabel, ZU_PET_CHAT_NATIVE_KIND,
} = sandbox;

test("大小钳制（v595）：最小 280×220、最大不超视口（与浮窗 CSS 的 max-width / max-height 同口径）；视口比最小值还小时以视口为准", () => {
  assert.deepEqual(host(zuPetChatFitSize(340, 440, 1024, 768)), { w: 340, h: 440 }, "范围内原样");
  assert.deepEqual(host(zuPetChatFitSize(10, 10, 1024, 768)), { w: 280, h: 220 }, "低于最小值：抬到最小值");
  assert.deepEqual(host(zuPetChatFitSize(9999, 9999, 1024, 768)), { w: 1008, h: 744 }, "超过视口：收到 100vw - 16 / 100vh - 24");
  assert.deepEqual(host(zuPetChatFitSize(9999, 9999, 200, 100)), { w: 200, h: 100 }, "视口比最小值小：以视口为准");
  assert.deepEqual(host(zuPetChatFitSize(340, 440, 300, 250)), { w: 284, h: 226 }, "小视口：收到视口减留白");
});

test("位置钳制（v595）：整窗留在视口内；窗比视口大时贴左 / 贴顶", () => {
  assert.deepEqual(host(zuPetChatFitPos(100, 50, 340, 440, 1024, 768)), { left: 100, top: 50 }, "范围内原样");
  assert.deepEqual(host(zuPetChatFitPos(-50, -10, 340, 440, 1024, 768)), { left: 0, top: 0 }, "左上越界");
  assert.deepEqual(host(zuPetChatFitPos(5000, 5000, 340, 440, 1024, 768)), { left: 684, top: 328 }, "右下越界");
  assert.deepEqual(host(zuPetChatFitPos(500, 500, 2000, 2000, 1024, 768)), { left: 0, top: 0 }, "窗比视口大");
});

test("宠物键到物种名（v595）：与 05-pixel-mascot.js 的身份键表互为反向；第三方与未知键回 null", () => {
  assert.equal(zuPetChatKindOfPetKey("native:g"), "glm");
  assert.equal(zuPetChatKindOfPetKey("native:m2"), "wizard");
  for (const bad of ["lib:some-pack", "native:zzz", "native:", "native", "", null, undefined, "NATIVE:G", "native:g x"]) {
    assert.equal(zuPetChatKindOfPetKey(bad), null, String(bad));
  }
  const mascot = readOverlayPart("05-pixel-mascot.js");
  const m = /var ZU_MASCOT_PETKEY_NATIVE = \{([^}]*)\}/.exec(mascot);
  assert.ok(m, "舞台的身份键表还在原处（表挪走了要同步改这条测试）");
  const forward = {};
  for (const [, kind, key] of m[1].matchAll(/([a-z]+):\s*"([a-z0-9]+)"/g)) forward[key] = kind;
  assert.ok(Object.keys(forward).length >= 9, "舞台表解析到条目");
  assert.deepEqual(host(ZU_PET_CHAT_NATIVE_KIND), forward, "两张表互为反向，逐项一致");
});

test("消息时间标签（v595）：毫秒数与可解析字符串给 HH:MM；0 / 负数 / 坏值回空串", () => {
  const d = new Date(2026, 11, 4, 8, 5);
  assert.equal(zuPetChatTimeLabel(d.getTime()), "08:05");
  assert.equal(zuPetChatTimeLabel(d.toISOString()), "08:05", "ISO 字符串按本地时区显示同一时刻");
  assert.equal(zuPetChatTimeLabel(new Date(2026, 0, 1, 23, 59).getTime()), "23:59");
  for (const bad of [0, -1, NaN, null, undefined, "", "not a date", {}, []]) assert.equal(zuPetChatTimeLabel(bad), "", String(bad));
});

/* zuPetChatPickFrom 直接覆盖：非 chat 条目不可达（与主进程同放宽链语义） */
test("选句池过滤：只收 category==='chat' 且语言文本非空的条目", () => {
  const pool = [
    { id: "daily.a.001", category: "daily", subtype: "a", zh: "日常", en: "daily", personas: ["default"], weight: 5 },
    { id: "chat.question.001", category: "chat", subtype: "question", zh: "", en: "empty zh", personas: ["default"], weight: 5 },
    { id: "chat.greeting.001", category: "chat", subtype: "greeting", zh: "你好", en: "hi", personas: ["default"], weight: 5 },
  ];
  const hit = zuPetChatPickFrom(pool, { lang: "zh", subtype: "", persona: "", excludeIds: [], seedText: "x" });
  assert.ok(hit);
  assert.equal(hit.id, "chat.greeting.001");
  assert.equal(zuPetChatPickFrom([], { lang: "zh", subtype: "", persona: "" }), null);
});
