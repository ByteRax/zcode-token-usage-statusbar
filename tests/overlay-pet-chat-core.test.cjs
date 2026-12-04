/* overlay-pet-chat-core.test.cjs（F）——05-pet-chat-core.js 纯逻辑：输入校验边界、模型来源
 * 选择（无隐式 fallback）、本地台词（原创 zh/en，确定性，source local）、净化规则与主进程
 * petChatSanitizeReply 输出对齐、硬危险形态、错误文案覆盖、轮数档、能力守卫。 */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const path = require("path");
const { readOverlayPart } = require("./helpers/overlay-extract.cjs");
const { loadPetLibrary } = require("./helpers/pet_load.cjs");

const SRC = readOverlayPart("05-pet-chat-core.js");
const sandbox = { console, Date, JSON, Math, Number, Object, Array, String, RegExp, isNaN, isFinite };
vm.runInNewContext(SRC, sandbox, { filename: "05-pet-chat-core.js" });
const {
  zuPetChatValidateText, zuPetChatPickModel, zuPetChatLocalReply, ZU_PET_CHAT_LOCAL_LINES,
  zuPetChatSanitizeReply, zuPetChatReplyDanger, zuPetChatErrorText, zuPetChatRoundsOptions,
  zuPetChatSupportedOf,
} = sandbox;

const host = (v) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v);

/* 主进程同规则实现（specs §3.2 单一规则源），两侧输出必须逐字节一致 */
const pet = loadPetLibrary({ slices: ["13-chat-service.cjs"] });

test("顶层零副作用", () => {
  assert.ok(!/\b(document|window|setTimeout|setInterval|addEventListener)\s*[.(]/.test(SRC));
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

test("本地台词：原创池 zh/en 对、确定性、CJK 判语种、source local", () => {
  assert.ok(ZU_PET_CHAT_LOCAL_LINES.length >= 6, "至少 6 组");
  for (const line of ZU_PET_CHAT_LOCAL_LINES) {
    assert.ok(line.zh && line.en);
    assert.ok(!/付费|购买|订阅|升级|优惠|buy|subscribe|upgrade|price/i.test(line.zh + line.en), "无营销/催付费");
  }
  const a = zuPetChatLocalReply("你好呀今天怎么样");
  const b = zuPetChatLocalReply("你好呀今天怎么样");
  assert.equal(a.text, b.text, "同文本确定性");
  assert.equal(a.source, "local");
  assert.equal(a.lang, "zh");
  assert.ok(ZU_PET_CHAT_LOCAL_LINES.some((l) => l.zh === a.text), "zh 文案出自原创池");
  const en = zuPetChatLocalReply("hello there my friend");
  assert.equal(en.lang, "en");
  assert.ok(ZU_PET_CHAT_LOCAL_LINES.some((l) => l.en === en.text));
  const forced = zuPetChatLocalReply("hello there my friend", "zh");
  assert.equal(forced.lang, "zh", "显式 lang 覆盖");
});

test("净化规则与主进程 petChatSanitizeReply 输出逐字节一致", () => {
  const samples = [
    "```js\ncode\n```\n看[这个](https://x.com) [动作:wave] <b>加粗</b> https://y.com **OK** `done`",
    "<think>思考</think>正文",
    "普通一句话",
    "![alt](https://img) ![alt2](https://img2)",
    "# 标题\n- 列表项\n* 另一项",
    "多行\n\n保留\n换行",
  ];
  for (const s of samples) {
    assert.equal(zuPetChatSanitizeReply(s), pet.petChatSanitizeReply(s), JSON.stringify(s.slice(0, 30)));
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

test("错误文案：枚举全覆盖、双语、未知回退 unavailable", () => {
  const codes = ["invalid", "busy", "consent_required", "unauthorized", "model_unavailable", "budget_exhausted", "cancelled", "timeout", "network", "unsafe_reply", "unavailable", "io_error"];
  for (const c of codes) {
    const hit = zuPetChatErrorText(c, "zh");
    assert.ok(hit.text.length > 0 && hit.code, c);
    assert.ok(zuPetChatErrorText(c, "en").text.length > 0, c);
  }
  assert.ok(zuPetChatErrorText("model_unavailable", "zh").text.indexOf("不自动换模型") >= 0, "明确无 fallback 文案");
  assert.ok(zuPetChatErrorText("timeout", "zh").text.indexOf("计入") >= 0, "超时计入预算如实告知");
  assert.equal(zuPetChatErrorText("nope", "zh").code, "unavailable");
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
