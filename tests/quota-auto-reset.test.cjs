/* 自动使用 5 小时重置卡回归：
 * 纯函数边界（决策/配置/分级/提频/lastUsedAt 解析）+ 集成链路（实弹成功形状、
 * 复核否决、B/A 类止损、服务端冷却）。全程替身网络，零真实请求。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const Q = require(path.join(__dirname, "..", "quota-client.cjs"));

const ENV = { ZCODE_CREDENTIAL_SECRET: "test-secret" };
const KEY = Q.deriveCipherKey(ENV);
const T0 = 1700000000000;
const HOUR = 3600 * 1000;

function encryptValue(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:v1:" + iv.toString("base64url") + "." + c.getAuthTag().toString("base64url") + "." + ct.toString("base64url");
}
const flush = () => new Promise((r) => setTimeout(r, 5));
async function waitFor(fn) {
  for (let i = 0; i < 200; i++) { await flush(); if (fn()) return true; }
  return false;
}

const BOUNDARY_CFG = { enabled: true, min_used_percent: 98, max_card_expire_min: 120, expire_gate_mode: "or", cooldown_min: 10, high_water_poll_sec: 60 };   // 边界用例显式给值（or 模式）——不再搭默认值的便车
const MIN = 60 * 1000;
/* ---------- 纯函数：normalizeAutoResetCfg ---------- */
test("auto-reset cfg: missing/disabled defaults, strict enabled, clamps, threshold fail-closed", () => {
  for (const raw of [undefined, null]) {
    const c = Q.normalizeAutoResetCfg(raw);
    assert.equal(c.enabled, false);
    assert.equal(c.minUsedPercent, 98, "默认 98（主动核销门槛）");
    assert.equal(c.maxCardExpireMin, 30, "默认 30（卡进入到期前 30 分钟）");
    assert.equal(c.expireGateMode, "and", "默认且（and）模式，不动远期卡");
    assert.equal(c.cooldownMin, 10);
    assert.equal(c.highWaterPollSec, 60);
    assert.equal(c.thresholdsValid, true);
    assert.equal(c.configError, "");
  }
  assert.equal(Q.normalizeAutoResetCfg({ enabled: "yes" }).enabled, false);   // 仅 === true
  /* 配置对象在场但缺键（存量 config.json 只写过 enabled 的形状）：缺的键回落到新默认，不是旧默认 */
  const partial = Q.normalizeAutoResetCfg({ enabled: true });
  assert.deepEqual([partial.minUsedPercent, partial.maxCardExpireMin, partial.cooldownMin, partial.highWaterPollSec], [98, 30, 10, 60], "缺键回落 98/30/10/60");
  assert.equal(partial.thresholdsValid, true);
  const good = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 80, min_reset_remain_min: 60, max_card_expire_min: 45, cooldown_min: 5, high_water_poll_sec: 120 });
  assert.equal(good.enabled, true);
  assert.equal(good.minUsedPercent, 80);
  assert.equal(good.maxCardExpireMin, 45);
  assert.equal(good.thresholdsValid, true);
  /* v656：「距重置超过」（min_reset_remain_min）整键移除——归一化结果不再有该字段；存量配置里的残留键
   * 不读取、不判损坏（引擎直接无视，参数保存时由主进程写动作顺带清掉） */
  assert.equal("minResetRemainMin" in good, false, "归一化结果不再带 minResetRemainMin");
  const legacyKey = Q.normalizeAutoResetCfg({ enabled: true, min_reset_remain_min: 0 });
  assert.equal(legacyKey.thresholdsValid, true, "残留键哪怕越界也不判损坏");
  assert.equal(legacyKey.configError, "");
  const clamped = Q.normalizeAutoResetCfg({ enabled: true, cooldown_min: 9999, high_water_poll_sec: 1 });
  assert.equal(clamped.cooldownMin, 300);        // 越界钳位
  assert.equal(clamped.highWaterPollSec, 30);    // v621：提频下限 60→30
  /* max_card_expire_min 下限 1：0 属损坏 fail-closed——绝不静默钳成 1 分钟
   *（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）；存量 max=0（原「不限」）同款处理。 */
  const z = Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 0 });
  assert.equal(z.thresholdsValid, false, "max_card_expire_min=0 应判阈值损坏");
  assert.ok(z.configError, "max_card_expire_min=0 应带 configError");
  const one = Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 1 });
  assert.equal(one.thresholdsValid, true, "max_card_expire_min=1 是合法下限");
  assert.equal(one.maxCardExpireMin, 1);
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, high_water_poll_sec: 30 }).highWaterPollSec, 30);   // 新下限原样保留
  /* v656：已用额度下限回到 50——它现在是「主动核销」门槛（已用达到即核销，不看卡还有多久到期）。
   * 旧规则（只在卡临期时生效）下放宽过的 1~49 若照搬，升级后会在已用个位数时把卡烧掉：存量低值配置按
   * 阈值损坏 fail-closed 暂停（面板提示改到 50~100 保存即恢复），绝不静默钳成 50 替用户烧卡。 */
  for (const low of [1, 7, 10, 49]) {
    const legacy = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: low });
    assert.equal(legacy.thresholdsValid, false, "min_used_percent=" + low + " 低于下限 50：判阈值损坏");
    assert.equal(legacy.configError, "threshold invalid");
    assert.equal(legacy.enabled, true, "暂停不等于关闭（开关状态照常下发）");
  }
  const floor50 = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 50 });
  assert.equal(floor50.thresholdsValid, true, "50 是合法下限");
  assert.equal(floor50.minUsedPercent, 50);
  for (const ok of [51, 80, 95, 100]) assert.equal(Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: ok }).minUsedPercent, ok, "合法值原样保留（不钳位）");
  for (const bad of [0, 101, 98.5, "98", NaN]) {   // 阈值损坏 fail-closed（非整数 / 越界 / 非数）
    const broken = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: bad });
    assert.equal(broken.thresholdsValid, false, "min_used_percent=" + JSON.stringify(bad) + " 应判阈值损坏");
    assert.ok(broken.configError);
  }
  const nonObj = Q.normalizeAutoResetCfg("junk");
  assert.equal(nonObj.thresholdsValid, false);
  /* v625：已移除的 dry_run 同样 fail-closed——开关开着且 dry_run:true 判配置损坏（原因码单列，供界面提示）；
   * dry_run:false 与开关关着不拦；阈值同时损坏时先报阈值。 */
  const legacyDry = Q.normalizeAutoResetCfg({ enabled: true, dry_run: true });
  assert.equal(legacyDry.configError, "dry_run removed");
  assert.equal(legacyDry.thresholdsValid, false);
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, dry_run: false }).configError, "");
  assert.equal(Q.normalizeAutoResetCfg({ enabled: false, dry_run: true }).configError, "", "开关关着不判（拨开那一刻才拦）");
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, dry_run: "yes" }).configError, "", "仅 === true（与 enabled 同款严格）");
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, dry_run: true, min_used_percent: 0 }).configError, "threshold invalid");
  // 暂停期间不提频（thresholdsValid=false 是提频函数的同一道门）
  assert.equal(Q.autoHighWaterPollMs(legacyDry, T0, 98, [{ expireAt: T0 + 90 * MIN }], false, false, T0 + 3 * HOUR), 0, "dry_run 暂停期间不提频");
  assert.ok(Q.autoHighWaterPollMs(Q.normalizeAutoResetCfg(BOUNDARY_CFG), T0, 98, [{ expireAt: T0 + 90 * MIN }], false, false, T0 + 3 * HOUR) > 0, "CONTROL: 同条件去掉 dry_run 才提频");
});

/* ---------- 纯函数：evaluateAutoReset 三条规则边界 ---------- */
function evalInput(over) {
  const base = {
    cfg: Q.normalizeAutoResetCfg(BOUNDARY_CFG), nowMs: T0, quotaOn: true, resetOn: true,
    quota: { status: "ok", stale: false, credSource: "host", isTeam: false,
      fiveHour: { percent: 98, resetsAt: T0 + 3 * HOUR } },
    reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
      cards: [{ expireAt: T0 + 90 * MIN }], lastUsedAt: 0 },
    guard: { cooldownUntil: 0, frozen: false, inFlight: false },
  };
  return Object.assign(base, over);
}
const fire = (input) => Q.evaluateAutoReset(input);
const quotaAt = (percent, resetsIn) => ({ status: "ok", stale: false, credSource: "host", isTeam: false,
  fiveHour: { percent, resetsAt: resetsIn === null || resetsIn === undefined ? resetsIn : T0 + resetsIn } });
const cardsAt = (...cardsIn) => ({ status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
  cards: cardsIn.map((ms) => ({ expireAt: ms === null ? null : T0 + ms })), lastUsedAt: 0 });
/* 用给定配置跑一次判定（cfg 省略 = BOUNDARY_CFG：已用 98 / 卡到期少于 120 分）；cardIn 给数组 = 多张卡 */
const rule = (percent, resetsIn, cardIn, cfg) => fire(evalInput({ quota: quotaAt(percent, resetsIn),
  reset: Array.isArray(cardIn) ? cardsAt(...cardIn) : cardsAt(cardIn),
  ...(cfg ? { cfg: Q.normalizeAutoResetCfg(cfg) } : {}) }));

test("auto-reset evaluate: the used path fires on percent alone (97/98/100), whatever the card expiry", () => {
  const far = cardsAt(30 * 24 * HOUR);
  const no = fire(evalInput({ quota: quotaAt(97, 3 * HOUR), reset: far }));
  assert.equal(no.ok, false);
  assert.equal(no.reason, "below_percent");
  const hit = fire(evalInput({ quota: quotaAt(98, 3 * HOUR), reset: far }));
  assert.equal(hit.ok, true);
  assert.equal(hit.decision.via, "used", "已用达标记 used");
  assert.equal(hit.decision.cardRemainMs, 30 * 24 * HOUR, "主动出击不看卡还有多久到期（v656：旧规则要求卡临期）");
  assert.equal(hit.decision.percent, 98);
  assert.equal(fire(evalInput({ quota: quotaAt(100, 3 * HOUR), reset: far })).decision.via, "used");
  assert.equal(fire(evalInput({ quota: quotaAt(98, 30 * 24 * HOUR), reset: far })).decision.via, "used", "窗口刚开始也不等——已用达标即核销（被限流时即刻解锁）");
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: NaN, resetsAt: T0 + HOUR } } })).reason, "below_percent");
});
test("auto-reset evaluate: resetsAt null / passed window hard guard", () => {
  assert.equal(fire(evalInput({ quota: quotaAt(98, null) })).reason, "no_reset_time");
  assert.equal(fire(evalInput({ quota: quotaAt(98, "soon") })).reason, "no_reset_time");
  /* 「窗口必须仍未到期」的硬守卫：resetsAt 已过（服务端还没翻窗口、仍显示高用量）时烧卡毫无意义 */
  assert.equal(fire(evalInput({ quota: quotaAt(98, -HOUR) })).reason, "reset_passed", "已过期窗口");
  assert.equal(fire(evalInput({ quota: quotaAt(98, 0) })).reason, "reset_passed", "恰等于：须严格 > now");
  const live = fire(evalInput({ quota: quotaAt(98, 1) }));
  assert.equal(live.ok, true);
  assert.equal(live.decision.resetRemainMs, 1);
  assert.equal(fire(evalInput({ quota: quotaAt(50, -1), reset: cardsAt(29 * MIN) })).reason, "reset_passed", "窗口已过：临期兜底也不动");
  /* 原因优先序：窗口已过且没有可用卡同时成立时报 reset_passed（硬守卫先于 no_card）——两者都不核销，
   * 锁的只是记录里的原因不被调换 */
  assert.equal(fire(evalInput({ quota: quotaAt(98, -HOUR), reset: cardsAt() })).reason, "reset_passed", "窗口已过 + 无卡：先报窗口已过");
  assert.equal(fire(evalInput({ quota: quotaAt(98, 3 * HOUR), reset: cardsAt() })).reason, "no_card", "CONTROL：窗口未过 + 无卡才报 no_card");
});
test("auto-reset evaluate: no usable card → no_card even at 100%; safety buffer, expired and junk skipped, earliest wins regardless of order", () => {
  const q = quotaAt(100, 3 * HOUR);
  for (const cards of [[], [5000], [-60000], [null], ["x"], [5000, -HOUR, null]]) {
    const r = fire(evalInput({ quota: q, reset: cardsAt(...cards) }));
    assert.equal(r.ok, false, JSON.stringify(cards));
    assert.equal(r.reason, "no_card", JSON.stringify(cards) + "：没有可用卡");
  }
  assert.equal(fire(evalInput({ quota: q, reset: null })).reason, "stale_data");
  assert.equal(fire(evalInput({ quota: quotaAt(50, 3 * HOUR), reset: cardsAt() })).reason, "no_card", "没卡时先报 no_card（先于 below_percent：记录里要能看出是没卡）");
  const edge = fire(evalInput({ quota: q, reset: cardsAt(5001) }));   // 5s 安全缓冲是严格 >
  assert.equal(edge.ok, true);
  assert.equal(edge.decision.cardRemainMs, 5001);
  const mix = fire(evalInput({ quota: quotaAt(50, 2 * MIN), reset: cardsAt(30 * 24 * HOUR, -HOUR, 45 * MIN, null) }));   // 乱序 + 过期/非法混排：取最早到期的可用卡（窗口末尾收割）
  assert.equal(mix.ok, true);
  assert.equal(mix.decision.via, "end");
  assert.equal(mix.decision.cardRemainMs, 45 * MIN);
  const later = fire(evalInput({ quota: quotaAt(50, 3 * HOUR), reset: cardsAt(20 * MIN, 9 * MIN) }));   // 数组顺序不代表到期先后（远卡在前）
  assert.equal(later.ok, true);
  assert.equal(later.decision.via, "deadline");
  assert.equal(later.decision.cardRemainMs, 9 * MIN, "盯的是最早到期的那张（服务端核销的也是它）");
  /* 列表里只剩已过期卡、另有一张远期卡：可用的是远期那张，兜底/收割都不触发 */
  const onlyFar = rule(50, 3 * HOUR, [30 * 24 * HOUR, -HOUR]);
  assert.equal(onlyFar.ok, false);
  assert.equal(onlyFar.reason, "below_percent");
});
test("auto-reset v656: window-end harvest and expiry fallback fire below the used threshold, with fixed boundaries", () => {
  /* ① 三条都满足时记 used（主动出击优先） */
  assert.equal(rule(98, 2 * MIN, 20 * MIN).decision.via, "used");
  /* ② 窗口末尾收割：已用未达 98、最早到期的卡进了盯盘窗口（剩余 < 120 分）、距自然重置 ≤3 分钟 */
  const end = rule(50, 3 * MIN, 90 * MIN);
  assert.equal(end.ok, true);
  assert.equal(end.decision.via, "end");
  assert.deepEqual([end.decision.percent, end.decision.resetRemainMs, end.decision.cardRemainMs], [50, 3 * MIN, 90 * MIN]);
  assert.equal(rule(50, 3 * MIN + 1, 90 * MIN).reason, "below_percent", "距重置 >3 分钟：末尾窗口未到（上界含端点，恰等于触发）");
  assert.equal(rule(50, 3 * MIN, 120 * MIN).reason, "below_percent", "卡剩恰等于 120 分：未进盯盘窗口（严格 <）");
  assert.equal(rule(50, 3 * MIN, 120 * MIN - 1).decision.via, "end");
  assert.equal(rule(50, 3 * MIN, 400 * MIN).reason, "below_percent", "卡不在盯盘窗口：窗口末尾也不动它（离到期还早，留给后面更高的已用）");
  assert.equal(rule(50, 4 * HOUR, 90 * MIN).reason, "below_percent", "卡在盯盘窗口但窗口还早：继续等已用涨上去");
  assert.equal(rule(97, 3 * HOUR, 90 * MIN).reason, "below_percent", "三条都不满足：什么都不做");
  /* ③ 临期兜底：最早到期的卡只剩 <30 分钟，已用 ≥1% 即核销；与盯盘窗口无关 */
  const dl = rule(50, 3 * HOUR, 29 * MIN);
  assert.equal(dl.ok, true);
  assert.equal(dl.decision.via, "deadline");
  assert.equal(rule(50, 3 * HOUR, 30 * MIN).reason, "below_percent", "卡剩恰 30 分钟：兜底未到（严格 <）");
  assert.equal(rule(50, 3 * HOUR, 30 * MIN - 1).decision.via, "deadline");
  assert.equal(rule(50, 3 * HOUR, 29 * MIN, { enabled: true, min_used_percent: 98, max_card_expire_min: 5 }).decision.via, "deadline",
    "「卡到期少于」只管盯盘窗口：兜底不受它限制（填 5 分钟也不会让 29 分钟的卡白白过期）");
  /* ④ 兜底/收割的最低已用：0% 用卡等于白烧 */
  assert.equal(rule(0, 3 * MIN, 90 * MIN).reason, "below_percent");
  assert.equal(rule(0, 3 * HOUR, 29 * MIN).reason, "below_percent");
  assert.equal(rule(0.5, 3 * HOUR, 29 * MIN).reason, "below_percent");
  assert.equal(rule(1, 3 * HOUR, 29 * MIN).decision.via, "deadline");
  assert.equal(rule(1, 3 * MIN, 90 * MIN).decision.via, "end");
  /* ⑤ 卡与窗口同时逼近：先记 end（此刻核销换回的已用只多不少） */
  assert.equal(rule(50, 3 * MIN, 29 * MIN).decision.via, "end");
});
test("auto-reset evaluate: legacy max=0 config fails closed; a forged cfg never treats 0 as unlimited; floor 1 min is usable", () => {
  const legacy0 = Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 0 });   // v621：存量「不限」配置
  assert.equal(legacy0.thresholdsValid, false);
  const z = fire(evalInput({ quota: quotaAt(50, 3 * HOUR), reset: cardsAt(30 * 24 * HOUR), cfg: legacy0 }));
  assert.equal(z.ok, false);          // 绝不因远期卡触发
  assert.equal(z.reason, "config_error");   // 以配置损坏暂停，而非被钳成 1 分钟后静默改语义
  const min1 = { enabled: true, max_card_expire_min: 1 };
  assert.equal(rule(50, 2 * MIN, 59 * 1000, min1).decision.via, "end", "下限 1 分钟本身可用：卡剩 59s 且窗口只剩 2 分钟");
  assert.equal(rule(50, 3 * HOUR, 59 * 1000, min1).decision.via, "deadline");
  /* 判定函数自身的防线（上面 legacy0 在归一化就被拦，走不到这两行）：即便 cfg 被外部构造成
   * max=0 且 thresholdsValid=true（热换/注入/调用方绕过归一化），判定也不得把 0 当「不限」放行远期卡。 */
  const forged = Object.assign(Q.normalizeAutoResetCfg(BOUNDARY_CFG), { maxCardExpireMin: 0, thresholdsValid: true });
  for (const [percent, resetsIn] of [[50, 3 * MIN], [97, 3 * HOUR]]) {
    const f = fire(evalInput({ quota: quotaAt(percent, resetsIn), reset: cardsAt(30 * 24 * HOUR), cfg: forged }));
    assert.equal(f.ok, false, "max=0 不得被当成「不限」放行远期卡（窗口末尾也不行）");
  }
});
test("auto-reset evaluate: gates, cred source, staleness, cooldowns, frozen/busy", () => {
  assert.equal(fire(Object.assign(evalInput({}), { cfg: Q.normalizeAutoResetCfg({}) })).reason, "disabled");
  assert.equal(fire(Object.assign(evalInput({}), { quotaOn: false })).reason, "gates_off");
  assert.equal(fire(Object.assign(evalInput({}), { resetOn: false })).reason, "gates_off");
  assert.equal(fire(Object.assign(evalInput({}), { guard: { cooldownUntil: 0, frozen: true, inFlight: false } })).reason, "frozen");
  assert.equal(fire(Object.assign(evalInput({}), { guard: { cooldownUntil: 0, frozen: false, inFlight: true } })).reason, "busy");
  assert.equal(fire(Object.assign(evalInput({}), { quota: Object.assign(evalInput({}).quota, { stale: true }) })).reason, "stale_data");
  assert.equal(fire(Object.assign(evalInput({}), { reset: Object.assign(evalInput({}).reset, { stale: true }) })).reason, "stale_data");
  assert.equal(fire(Object.assign(evalInput({}), { quota: Object.assign(evalInput({}).quota, { credSource: "env" }) })).reason, "cred_source");
  assert.equal(fire(Object.assign(evalInput({}), { reset: Object.assign(evalInput({}).reset, { isTeam: true }) })).reason, "cred_source");
  assert.equal(fire(Object.assign(evalInput({}), { reset: Object.assign(evalInput({}).reset, { hasOauthJwt: false }) })).reason, "cred_source");
  assert.equal(fire(Object.assign(evalInput({}), { guard: { cooldownUntil: T0 + 1000, frozen: false, inFlight: false } })).reason, "cooldown");
  const used = fire(evalInput({ reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
    cards: [{ expireAt: T0 + 90 * 60000 }], lastUsedAt: T0 - 60000 } }));   // 服务端 1 分钟前刚核销：冷却内
  assert.equal(used.reason, "cooldown");
  assert.equal(fire(evalInput({ cfg: Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 0 }) })).reason, "config_error");
  assert.equal(fire(evalInput({ cfg: Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 10 }) })).reason, "config_error", "存量低阈值（旧规则下合法）升级后同样暂停，不在已用 10% 时烧卡");
});

/* ---------- 纯函数：失败分级 / 提频 / lastUsedAt 解析 ---------- */
test("auto-reset classify: A/B/C buckets", () => {
  assert.equal(Q.classifyAutoUseFailure({ code: "auth_failed" }), "A");
  assert.equal(Q.classifyAutoUseFailure({ code: "network_error" }), "C");
  assert.equal(Q.classifyAutoUseFailure({ code: "rate_limited" }), "C");
  assert.equal(Q.classifyAutoUseFailure({ code: "use_rejected", envelope: { code: 400, msg: "指定的重置次数不可用，请刷新后重试" } }), "B");
  assert.equal(Q.classifyAutoUseFailure({ code: "use_rejected", envelope: { code: 400, msg: "重置次数不可用" } }), "B");   // 单词语料：删「不可用」关键词必红（M7）
  assert.equal(Q.classifyAutoUseFailure({ code: "use_rejected", envelope: { code: 401, msg: "登录状态已过期" } }), "A");
  assert.equal(Q.classifyAutoUseFailure({ code: "use_rejected", envelope: { code: 500, msg: "未知错误" } }), "C");
});
test("auto-reset high water: near the used threshold, the window end, or card expiry — only with a usable card; clamped; blocked/cooldown zero", () => {
  const cfg = Q.normalizeAutoResetCfg(BOUNDARY_CFG);   // 已用 98 / 卡到期少于 120 分
  const cards = [{ expireAt: T0 + 90 * MIN }];
  const bw = (poll) => Q.normalizeAutoResetCfg(Object.assign({}, BOUNDARY_CFG, { high_water_poll_sec: poll }));   // v634：窗口判定不再搭默认值的便车
  const FAR = T0 + 3 * HOUR;
  const hw = (percent, cs, resetsAt, c) => Q.autoHighWaterPollMs(c || cfg, T0, percent, cs, false, false, resetsAt);
  /* ① 接近主动阈值（已用 ≥ 阈值 − 8）：90 起提频，89 不提 */
  assert.equal(hw(89, cards, FAR), 0);    // 98-8-1：未进高水位
  assert.equal(hw(90, cards, FAR), 60000);
  assert.equal(hw(99, [], FAR), 0);       // 无卡
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, cards, true, false, FAR), 0);     // 冻结/在途
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, cards, false, true, FAR), 0);     // 冷却
  /* 已用接近阈值时不管卡离到期多远都快查（主动出击不看卡到期）；已用远低于阈值、卡又不临期、窗口也不在末尾：套餐窗稳态节奏 */
  assert.equal(hw(99, [{ expireAt: T0 + 400 * MIN }], FAR), 60000);
  assert.equal(hw(50, [{ expireAt: T0 + 400 * MIN }], FAR), 0);
  /* v656 ② 窗口末尾收割前 10 分钟转入快查（已用再低也要盯——末尾窗口只有 3 分钟）：
   * 距重置 ≤ 3+10 分钟、且最早到期的卡在盯盘窗口内 */
  assert.equal(hw(50, cards, T0 + 13 * MIN), 60000, "恰等于 3+10 分钟：已进入末尾窗口");
  assert.equal(hw(50, cards, T0 + 13 * MIN + 1), 0, "再晚 1ms：还没到");
  assert.equal(hw(50, cards, T0 + 3 * MIN), 60000, "末尾窗口内");
  assert.equal(hw(50, cards, T0 - 1), 0, "窗口已过：没有可收割的末尾");
  assert.equal(hw(50, cards, null), 0, "没有重置时间：无从判断末尾");
  assert.equal(hw(50, cards, undefined), 0, "旧调用方不传第 7 参：不因 undefined 抛错、也不误判末尾");
  assert.equal(hw(50, [{ expireAt: T0 + 400 * MIN }], T0 + 13 * MIN), 0, "卡不在盯盘窗口：末尾不盯");
  /* v656 ③ 临期兜底前 10 分钟转入快查（与盯盘窗口、「卡到期少于」都无关） */
  assert.equal(hw(50, [{ expireAt: T0 + 40 * MIN }], FAR), 0, "卡剩 40 分：未到兜底前 10 分钟");
  assert.equal(hw(50, [{ expireAt: T0 + 40 * MIN - 1 }], FAR), 60000);
  assert.equal(hw(50, [{ expireAt: T0 + 29 * MIN }], FAR), 60000);
  const narrow = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 95, max_card_expire_min: 5, expire_gate_mode: "or" });
  assert.equal(Q.autoHighWaterPollMs(narrow, T0, 50, [{ expireAt: T0 + 29 * MIN }], false, false, FAR), 60000,
    "「卡到期少于」填 5 分钟：兜底前照样快查（否则兜底窗口可能整段落在套餐窗的稳态节拍里）");
  /* 实参必须给足 7 个：少传时 FAR 会落到 blocked 形参（真值）恒返 0——断言会因「被拦」而绿，测不到目标条件 */
  assert.equal(Q.autoHighWaterPollMs(narrow, T0, 50, [{ expireAt: T0 + 400 * MIN }], false, false, FAR), 0, "已用远低于阈值、卡又不临期：不提频");
  assert.equal(Q.autoHighWaterPollMs(narrow, T0, 99, [{ expireAt: T0 + 400 * MIN }], false, false, FAR), 60000,
    "CONTROL：同一张远期卡、已用接近阈值（99 ≥ 95−8）照样快查——证明上面的 0 来自目标条件而非被拦");
  /* v656 ④ 已用额度调到 50 后高水位带随之下移（阈值 − 8） */
  const low = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 50, max_card_expire_min: 120, expire_gate_mode: "or" });
  assert.equal(Q.autoHighWaterPollMs(low, T0, 41, [{ expireAt: T0 + 400 * MIN }], false, false, FAR), 0);
  assert.equal(Q.autoHighWaterPollMs(low, T0, 42, [{ expireAt: T0 + 400 * MIN }], false, false, FAR), 60000);
  /* ⑤ 间隔取值与封顶 */
  assert.equal(hw(99, cards, FAR, bw(600)), Q.TTL_MS);   // 600s 超过套餐窗 TTL：封顶到 TTL_MS（2026-12-05 起 5 分钟；随 TTL 常量走，不写死数值）
  /* v621：快查间隔下限 60→30，提频地板必须同步——地板若仍写死 60s，填 30 就是假开关 */
  const p30 = bw(30);
  assert.equal(p30.highWaterPollSec, 30);
  assert.equal(hw(99, cards, FAR, p30), 30000);   // 30s 真生效（变异：地板回 60000 必红）
  assert.equal(hw(99, cards, FAR, bw(45)), 45000);
  assert.equal(hw(99, cards, FAR), 60000);    // 默认值仍 60s
  assert.equal(Q.autoHighWaterPollMs(null, T0, 99, cards, false, false, FAR), 0);
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, NaN, cards, false, false, FAR), 0);
});
test("auto-reset normalizeResetStatus.lastUsedAt: sec/ms adaptive, missing zero", () => {
  const v = Q.normalizeResetStatus({ code: 0, data: {
    available_five_hour_resets: [], available_week_resets: [],
    latest_five_hour_reset_history: { used_at: 1793176110 },
  } }, 1793176200000);
  assert.equal(v.lastUsedAt, 1793176110000);
  const vMs = Q.normalizeResetStatus({ code: 0, data: {
    available_five_hour_resets: [], available_week_resets: [],
    latest_five_hour_reset_history: { used_at: 1793176110955 },
  } }, 1793176200000);
  assert.equal(vMs.lastUsedAt, 1793176110955);
  const none = Q.normalizeResetStatus({ code: 0, data: { available_five_hour_resets: [], available_week_resets: [] } }, 1);
  assert.equal(none.lastUsedAt, 0);
});

/* ---------- 集成：createQuotaClient 全链路（替身网络 + 受控时钟 + 临时 config.json） ---------- */
const QUOTA_URL = "https://bigmodel.cn/api/monitor/usage/quota/limit";
const RESET_STATUS_URL = "https://zcode.z.ai/api/v1/coding-plan/reset/status";
const RESET_USE_URL = "https://zcode.z.ai/api/v1/coding-plan/reset/use";

function quotaBody(percent, resetsAt) {
  return JSON.stringify({ success: true, data: { level: "max", limits: [
    { type: "TOKENS_LIMIT", unit: 3, percentage: percent, nextResetTime: resetsAt },
  ] } });
}
function resetStatusBody(cardsMin, lastUsedSec) {
  const minutes = Array.isArray(cardsMin) ? cardsMin : [cardsMin];
  return JSON.stringify({ code: 0, success: true, data: {
    available_five_hour_resets: minutes.map((m) => ({ expire_at: Math.round((T0 + m * 60000) / 1000) })),
    available_week_resets: [],
    ...(lastUsedSec != null ? { latest_five_hour_reset_history: { used_at: lastUsedSec } } : {}),
  } });
}
const USE_OK = JSON.stringify({ code: 0, msg: "操作成功", data: { used: true }, success: true });
const KEY_DEAD_BODY = JSON.stringify({ code: 401, msg: "登录状态已过期", success: false });   // 服务端对已被判死登录键的业务信封（HTTP 200 + code 401，2026-12-13 现场实测形状）
const LIST_LAST_USED = "2023-11-14 18:30:00";
function resetListBody(cardMin) {   // 网页控制台列表端点形状（服务端 UTC+8 时间串；明细列表与上次重置时间由它补充）
  const minutes = Array.isArray(cardMin) ? cardMin : [cardMin];
  return JSON.stringify({ code: 200, msg: "操作成功", success: true, data: {
    fiveHourResets: minutes.map((m) => ({ expireTime: new Date(T0 + m * 60000 + 8 * HOUR).toISOString().slice(0, 19).replace("T", " "), grantType: "DIRECT", available: true })),
    weekResets: [], lastFiveHourResetTime: LIST_LAST_USED,
  } });
}

/* creds=自定义凭据对象（缺省单例）；resetList=开明细列表端点；deadAuth=一把已被服务端判死的登录键令牌——
 * bigmodel.cn 的额度与明细列表端点对它回业务 401 信封，zcode.z.ai 的 reset/status 照常放行（2026-12-13 现场） */
function makeAutoClient({ cfgObj, quotaPercent = 98, cardMin = 90, quotaResetsInMs = 3 * HOUR, useRes = USE_OK, useStatus = 200, recheckPercent = null, quotaGate = true, useFailFirst = false, onUpdate = null, dirOverride = null,
  creds = null, resetList = false, deadAuth = null } = {}) {
  const dir = dirOverride || fs.mkdtempSync(path.join(os.tmpdir(), "zusage-auto-reset-"));
  const writeCfg = (obj) => {
    const doc = { auto_reset_card: obj, other_key: 1, pad: ".".repeat(JSON.stringify(obj).length % 7) };   // pad 在 JSON 内部：长度必变且仍可解析
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(doc, null, 1));
  };
  if (cfgObj) writeCfg(cfgObj);
  const clock = { t: T0 };
  const calls = [];
  const state = { quotaPercent, cardMin, usedSec: null, recheckPercent, quotaCalls: 0, useCalls: 0, credsSwapped: false, swapCredsAtQuotaCall: 0,
    resetsIn: quotaResetsInMs, quotaStatus: 200, resetStatus: 200 };   // v656：resetsIn=窗口 nextResetTime 距 T0 毫秒数（默认 3 小时）；quotaStatus=外部重置同步用例把额度源打进错误态用
  const credsObj = creds || {   // 单例：密文稳定（随机 IV 若每次重建，凭据指纹逐次漂移，reset 结算恒早退）
    "oauth:bigmodel:access_token": encryptValue("oauth.tok"),
    "oauth:zai:access_token": encryptValue("zai.oauth.tok"),
    zcodejwttoken: encryptValue("zcode.jwt.tok"),
  };
  const credsObj2 = {   // 换凭据用单例（不同明文 → 不同指纹）
    "oauth:bigmodel:access_token": encryptValue("oauth.tok.2"),
    "oauth:zai:access_token": encryptValue("zai.oauth.tok.2"),
    zcodejwttoken: encryptValue("zcode.jwt.tok.2"),
  };
  const client = Q.createQuotaClient({
    env: Object.assign({}, ENV),
    now: () => clock.t,
    credsPath: "/virtual/credentials.json",
    settingPath: path.join(dir, "no-setting.json"),
    readFile: (p) => {
      if (String(p).indexOf("config.json") >= 0) return JSON.parse(fs.readFileSync(p, "utf8"));   // 配置真读（路径区分于凭据桩）
      return state.credsSwapped ? credsObj2 : credsObj;
    },
    quotaEnabled: () => quotaGate,
    resetEnabled: () => true,
    ...(resetList ? { resetList: true } : {}),
    runtimeDir: dir,
    ...(onUpdate ? { onUpdate: () => onUpdate(client) } : {}),   // 推帧探针：收到的就是推给渲染端的那一帧
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/biz/subscription/list") >= 0) return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ success: true, data: [] }) });
      if (url.indexOf("/api/monitor/usage/quota/limit") >= 0) {
        const nth = ++state.quotaCalls;
        if (state.swapCredsAtQuotaCall === nth) state.credsSwapped = true;   // 复核腿上换密文：POST 前凭据指纹复验命中
        const first = nth === 1;
        calls.push({ kind: "quota", url, auth: init.headers.authorization });
        if (deadAuth != null && init.headers.authorization === deadAuth) return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => KEY_DEAD_BODY });
        const pct = !first && state.recheckPercent != null ? state.recheckPercent : state.quotaPercent;
        return Promise.resolve({ status: state.quotaStatus, headers: { get: () => null }, text: async () => quotaBody(pct, T0 + state.resetsIn) });
      }
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        calls.push({ kind: "status", url, auth: init.headers["X-Bigmodel-Authorization"] });
        return Promise.resolve({ status: state.resetStatus, headers: { get: () => null }, text: async () => resetStatusBody(state.cardMin, state.usedSec) });
      }
      if (url.indexOf("/api/biz/customer-package-reset/list") >= 0) {
        calls.push({ kind: "list", url, auth: init.headers.authorization });
        const dead = deadAuth != null && init.headers.authorization === deadAuth;
        return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => (dead ? KEY_DEAD_BODY : resetListBody(state.cardMin)) });
      }
      if (url.indexOf("/api/v1/coding-plan/reset/use") >= 0) {
        calls.push({ kind: "use", url, method: init.method, headers: init.headers, body: init.body });
        if (useFailFirst && ++state.useCalls === 1) return Promise.reject(new Error("net boom"));   // 首次网络级失败（C 类，同键重试）
        return Promise.resolve({ status: useStatus, headers: { get: () => null }, text: async () => useRes });
      }
      calls.push({ kind: "other", url });
      return Promise.resolve({ status: 404, headers: { get: () => null }, text: async () => "{}" });
    },
  });
  client.noteProvider("account:bigmodel-individual-coding-plan");   // 激活 bigmodel 源（tick 才会拉额度链）
  return { client, clock, calls, writeCfg, dir, state };
}

test("auto-reset integration: real fire success shape, cooldown set, chains force-refreshed", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG });
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "use should be called");
  const use = h.calls.find((c) => c.kind === "use");
  assert.equal(use.method, "POST");
  const body = JSON.parse(use.body);
  assert.equal(body.reset_type, "FIVE_HOUR");
  assert.ok(/^[0-9a-f-]{36}$/.test(body.idempotency_key));
  assert.equal(use.headers["X-Bigmodel-Authorization"], "oauth.tok");   // 裸 OAuth，不套 Bearer
  assert.ok(use.headers.authorization.indexOf("Bearer ") === 0);
  assert.equal(use.headers["Bigmodel-Target-Type"], "PERSONAL");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.ok(h.client.view().autoReset.cooldownSec > 0);
  const log = h.client.view().autoReset.log;   // v613 事件环：v619 降噪后 hit/ok 在案（fire 不再记）
  assert.ok(log.some((e) => e.k === "hit"), "判定命中在案");
  assert.ok(log.some((e) => e.k === "ok"), "核销成功在案");
  assert.ok(!log.some((e) => e.k === "fire"), "fire 已降噪不记");
  /* v656：命中行与成功行都带 via（命中的那条规则；记录弹框据此显示「已用达标 / 窗口末尾收割 / 临期兜底」） */
  assert.equal(log.filter((e) => e.k === "hit").pop().via, "used", "已用 98 达标：命中行记 used");
  const okE = log.filter((e) => e.k === "ok").pop();
  assert.equal(okE.via, "used", "成功行记同一条规则");
  assert.equal(okE.bf, 2);   // v619 重置前剩余（替身命中 percent 98 → 剩余 2）
  assert.ok(await waitFor(() => typeof okE.af === "number"), "成功后首次新鲜结算补重置后剩余");
  assert.equal(okE.af, 2);   // 替身额度不变，重置后剩余同值
  /* 成功块自带 tick 强刷两条链：结算1 + 复核1 + 刷新1 = 3 次 quota；status 首轮两族2次 + 刷新1 = 3 */
  assert.ok(await waitFor(() => h.calls.filter((c) => c.kind === "quota").length >= 3));
  assert.ok(h.calls.filter((c) => c.kind === "status").length >= 3);
  assert.ok(await waitFor(() => h.client.view().autoReset.lastDecision && h.client.view().autoReset.lastDecision.reason === "cooldown"));   // 冷却期内重评 skip
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 1);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: fresh recheck veto blocks when live quota already recovered", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, recheckPercent: 30 });   // 复核时已回落
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.veto === "below_percent"));
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);   // 绝不拿缓存烧卡
  assert.ok(h.calls.filter((c) => c.kind === "quota").length >= 2);   // 结算 + 复核各一次
  assert.ok(h.client.view().autoReset.log.some((e) => e.k === "hit"), "首次判定命中在案");
  assert.ok(h.client.view().autoReset.log.some((e) => e.k === "veto" && e.x === "below_percent"), "复核否决在案");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: B-class card-unavailable backs off without freeze, status force-refreshed", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, useRes: JSON.stringify({ code: 400, msg: "指定的重置次数不可用，请刷新后重试", data: null, success: false }) });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.reason === "card_unavailable"));
  assert.equal(h.client.view().autoReset.frozen, false);
  assert.ok(await waitFor(() => h.calls.filter((c) => c.kind === "status").length >= 3));   // B 类立即刷 status 重判（首轮两族2 + 刷新1）
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 1);   // 不带同键重试
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: A-class 401 freezes; credentialsChanged thaws", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, useStatus: 401, useRes: JSON.stringify({ code: 401, msg: "unauthorized" }) });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.frozen === true));
  assert.ok(h.client.view().autoReset.frozenReason);
  h.client.credentialsChanged();
  assert.equal(h.client.view().autoReset.frozen, false);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: legacy key judged dead by the quota chain — reset chain, recheck and /use follow the live linked key instead of freezing on business 401 (2026-12-13)", async () => {
  /* 宿主 4.x 现场：旧平铺键在场但已被 bigmodel.cn 判「登录状态已过期」，新式键（linked）才是活 token；
   * zcode.z.ai 的 reset/status 对两把键都放行——重置卡链看起来健康，自动核销照常命中，随后死在
   * 第一步复核（额度端点）上：业务 401 → A 类冻结，核销请求发不出去（arc-log「判定命中→已冻结」）。 */
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  const creds = {
    "oauth:bigmodel:access_token": encryptValue("legacy.dead.tok"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.live.tok")),
    zcodejwttoken: encryptValue("zcode.jwt.tok"),
  };
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, creds, resetList: true, deadAuth: "legacy.dead.tok" });
  h.client.tick();
  for (let i = 0; i < 6 && !h.calls.some((c) => c.kind === "use"); i++) { await flush(); h.client.tick(); }   // 主桥兜底 tick：额度链判死记偏好后，reset 链按新键重查、下一拍评估
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "旧键判死后核销照常发出");
  const use = h.calls.find((c) => c.kind === "use");
  assert.equal(use.headers["X-Bigmodel-Authorization"], "linked.live.tok", "核销用活的新式键（裸 token）");
  assert.equal(use.headers.authorization, "Bearer zcode.jwt.tok");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.client.view().autoReset.frozen, false, "不再冻结");
  assert.equal(h.client.view().autoReset.log.some((e) => e.k === "freeze"), false, "记录里不再有冻结行");
  const quotaAuths = h.calls.filter((c) => c.kind === "quota").map((c) => c.auth);
  assert.equal(quotaAuths.filter((a) => a === "legacy.dead.tok").length, 1, "旧键只在额度链第一枪出现（判死即改用新式键重试）");
  assert.ok(quotaAuths.filter((a) => a === "linked.live.tok").length >= 3, "结算 + 核销前复核 + 成功后刷新都走新式键");
  assert.ok(await waitFor(() => { const r = h.client.view().resets.bigmodel; return r.status === "ok" && !!r.list; }),
    "明细列表恢复：偏好翻转＝凭据指纹变化，reset 链作废旧键那轮的结果并按新键重查");
  assert.equal(h.client.view().resets.bigmodel.list.fiveHour.length, 1);
  assert.equal(h.client.view().resets.bigmodel.lastFiveHour, LIST_LAST_USED);
  const lastOf = (kind) => h.calls.filter((c) => c.kind === kind).pop();
  assert.equal(lastOf("status").auth, "linked.live.tok", "重置卡状态查询改走新式键");
  assert.equal(lastOf("list").auth, "linked.live.tok", "明细列表改走新式键");
  const firstLive = h.calls.findIndex((c) => c.auth === "linked.live.tok");
  assert.ok(firstLive >= 0);
  assert.equal(h.calls.slice(firstLive).some((c) => c.auth === "legacy.dead.tok"), false, "判死之后任何端点都不再外发旧键");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: legacy key still alive — reset chain keeps it first even with a linked key present (issue #391 contract unchanged)", async () => {
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  const creds = {   // deadAuth 缺省：服务端对旧键照常放行，额度链不会记偏好
    "oauth:bigmodel:access_token": encryptValue("legacy.live.tok"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.untried.tok")),
    zcodejwttoken: encryptValue("zcode.jwt.tok"),
  };
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, creds, resetList: true });
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")));
  assert.equal(h.calls.find((c) => c.kind === "use").headers["X-Bigmodel-Authorization"], "legacy.live.tok", "旧键没被服务端判死就不换键");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.calls.some((c) => c.auth === "linked.untried.tok"), false, "新式键从不外发（旧键在场优先旧键）");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: the preference flip alone retires the reset state fetched with the legacy key — refetched with the linked key on the very next tick, no TTL wait", async () => {
  const linkedJson = (tok) => JSON.stringify({ userId: "u1", customerId: "c1", accessToken: tok });
  const creds = {
    "oauth:bigmodel:access_token": encryptValue("legacy.dead.tok"),
    "oauth:linked_bigmodel": encryptValue(linkedJson("linked.live.tok")),
    zcodejwttoken: encryptValue("zcode.jwt.tok"),
  };
  const h = makeAutoClient({ cfgObj: { enabled: false }, creds, resetList: true, deadAuth: "legacy.dead.tok" });   // 自动核销关着：只看两条链的取键与失效
  h.client.tick();
  await flush();   // 额度链：旧键判死 → 新式键重试 → 记偏好；期间没有第二次 tick
  const statusCalls = () => h.calls.filter((c) => c.kind === "status");
  assert.equal(statusCalls().length, 1, "判死前那一轮只查了一次 status");
  assert.equal(statusCalls()[0].auth, "legacy.dead.tok", "判死之前仍用旧键（status 端点放行，看不出异常）");
  assert.equal(h.client.view().resets.bigmodel.status, "idle", "偏好翻转＝凭据变化：旧键那轮的 reset 结果立即作废（不等 TTL）");
  h.client.tick();
  assert.ok(await waitFor(() => statusCalls().length >= 2), "下一拍即按新键重查");
  assert.equal(statusCalls()[1].auth, "linked.live.tok");
  assert.ok(await waitFor(() => { const r = h.client.view().resets.bigmodel; return r.status === "ok" && !!r.list; }), "重查后明细列表到位");
  assert.equal(h.calls.some((c) => c.kind === "use"), false, "自动核销关着：全程不发核销");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset v623: toggling enabled off then on thaws a freeze even with no successful settle in between", async () => {
  // R2 审查 MINOR 的回归：「开关重开解冻」的边沿曾只在 maybeAutoReset 里认——该函数只在结算成功后被调；
  // 关闭期间保活失效、bigmodel 源不再轮询时，「关过」没人观察到，重开后边沿丢失，冻结一直留着。
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, useStatus: 401, useRes: JSON.stringify({ code: 401, msg: "unauthorized" }) });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.frozen === true), "先冻结");
  await new Promise((r) => setTimeout(r, 30));   // 让冻结后的在途请求落定，避免干扰下面的拍
  const q0 = h.calls.filter((c) => c.kind === "quota").length;
  // 关闭：写配置后照常 tick（保存动作的同一拍），但不拨钟——没有源到期，整拍不产生结算
  h.writeCfg({ enabled: false });
  h.client.tick();
  assert.equal(h.client.view().autoReset.frozen, true, "关闭本身只记「关过」，不动止损态");
  // 重开：同样不经过任何成功结算
  h.writeCfg({ enabled: true });
  h.client.tick();
  assert.equal(h.calls.filter((c) => c.kind === "quota").length, q0, "对照组前提：这两拍确实没有新结算");
  assert.equal(h.client.view().autoReset.frozen, false, "开关重开应解冻，不依赖中间有过成功结算");
  assert.equal(h.client.view().autoReset.frozenReason, "");
  assert.ok(h.client.view().autoReset.log.some((e) => e.k === "thaw"), "解冻记入记录日志");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 1, "解冻本身不核销");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset v623: config turning broken during a retry backoff window still surfaces in the view", async () => {
  // R2 审查 MINOR 的回归：nextRetryAt 早退曾排在配置健康检查之前——B/C 类退避窗（最长 10 分钟）内
  // 配置变坏，即便有源结算这段也走不到：「最近决策」停在上一拍的结果，翻转帧也不推。
  const frames = [];
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, onUpdate: (c) => frames.push(c.view().autoReset),
    useRes: JSON.stringify({ code: 400, msg: "指定的重置次数不可用，请刷新后重试", data: null, success: false }) });   // B 类：短退避
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.reason === "card_unavailable"), "先进 B 类退避");
  await new Promise((r) => setTimeout(r, 30));   // 让 B 类的强刷结算落定
  assert.equal(h.client.view().autoReset.frozen, false, "未冻结（仍在退避窗内）");
  assert.equal(h.client.view().autoReset.configError, "", "对照组前提：配置此刻健康");
  // 退避窗内把配置改坏，再强制一次结算（用户点刷新 / 任一源到期）：不拨钟，仍在退避窗内
  h.writeCfg({ enabled: true, max_card_expire_min: 0 });
  frames.length = 0;
  h.client.tick(true);
  const bad = (f) => !!f && f.configError === "threshold invalid" && !!f.lastDecision && f.lastDecision.reason === "config_error";
  assert.ok(await waitFor(() => frames.some(bad)), "退避窗内配置变坏：推到渲染端的帧应带上 configError 与「配置无效」决策");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 1, "损坏后绝不再发核销");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: server-side lastUsedAt cooldown blocks even with cold in-memory state", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG });
  h.state.usedSec = Math.round((T0 - 60000) / 1000);   // 1 分钟前刚核销（<10min 冷却）
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastDecision && h.client.view().autoReset.lastDecision.reason === "cooldown"));
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

/* ---------- v621：配置损坏的可观测性（存量 max=0 真机实证的缺陷） ----------
 * 真机现象：引擎已判 configError 暂停，但面板停在旧帧、仍显「待命中」+ 旧值——配置损坏路径早退不推 onUpdate。
 * 这里锁三件事：①损坏体现在视图（configError + 原始值回显，非钳位值）；②损坏期间绝不核销；③修好即恢复。 */
test("auto-reset v621: broken config shows in view with raw value, never fires, resumes when fixed", async () => {
  // 全新实例直接以损坏配置启动（不先跑一次成功核销，避开冷却干扰）
  const h = makeAutoClient({ cfgObj: { enabled: true, min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 0, cooldown_min: 10, high_water_poll_sec: 60 } });   // 残留的 min_reset_remain_min 不读取、不判损坏
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset && h.client.view().autoReset.configError === "threshold invalid"),
    "损坏应体现在视图（而非停在旧帧显待命中）");
  const v = h.client.view().autoReset;
  assert.equal(v.cfg.max_card_expire_min, 0, "回显原始值 0，而非钳位后的 1——用户一眼看出错在哪");
  assert.equal(v.cfg.min_used_percent, 98, "其余合法键原样回显");
  assert.equal("min_reset_remain_min" in v.cfg, false, "已移除的键不下发（面板按 view.cfg 逐键回填，不下发才不会去动不存在的输入框）");
  assert.equal(v.lastDecision.reason, "config_error", "以配置损坏暂停");
  assert.equal(v.enabled, true, "开关状态照常下发（损坏不等于关闭）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0, "损坏期间绝不发核销");
  // 修好配置：视图恢复健康、回显归一值
  h.writeCfg({ enabled: true, min_used_percent: 98, max_card_expire_min: 90, cooldown_min: 10, high_water_poll_sec: 60 });
  h.client.tick();
  assert.ok(await waitFor(() => !h.client.view().autoReset.configError), "修好配置后应恢复");
  assert.equal(h.client.view().autoReset.cfg.max_card_expire_min, 90);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset v621: config broken mid-run halts an otherwise-armed setup", async () => {
  // 临期兜底前 10 分钟起转入快查（已用 50 + 卡剩 31 分）：bigmodel 源 nextAt 被提到 60s；拨钟 61s 即可触发一次新结算让判定重跑
  //（不拨钟则源仍在缓存期，改配置后判定根本不跑——用例会因「本来就不会核销」而假绿，已用对照组证伪过一次）
  // v656 起已用达标即核销，「已用 98 + 卡在窗内」的旧布景第一拍就开火，改用临期兜底布景：
  // 起手卡剩 31 分（兜底窗口 30 分之外）不核销；拨钟 61s 后卡剩 <30 分，临期兜底本该触发。
  const ARMED = { cfgObj: { enabled: true, max_card_expire_min: 90 }, quotaPercent: 50, cardMin: 31 };
  const uses = (x) => x.calls.filter((c) => c.kind === "use").length;
  const h = makeAutoClient(ARMED);
  h.client.tick();
  // 运行中改成存量「不限」：兜底条件下一拍就会满足，也必须停下
  h.writeCfg({ enabled: true, max_card_expire_min: 0 });
  for (let i = 0; i < 4; i++) {
    h.clock.t += 61 * 1000;
    h.client.tick();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(h.client.view().autoReset.configError, "threshold invalid", "损坏体现在视图");
  assert.equal(uses(h), 0, "多拍内恒不核销");
  // 对照：同一路径保持合法值 —— 必须真的核销，证明上面的 0 是「配置损坏拦下的」而非路径没走到
  const g = makeAutoClient(ARMED);
  g.client.tick();
  assert.equal(uses(g), 0, "对照组前提：起手（卡剩 31 分）三条件都未满足");
  g.writeCfg({ enabled: true, max_card_expire_min: 120 });   // 同样经历一次写配置（路径对齐），值合法
  for (let i = 0; i < 4; i++) {
    g.clock.t += 61 * 1000;
    g.client.tick();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(uses(g) > 0, "CONTROL: 合法值下同路径应真的核销");
  assert.ok(await waitFor(() => g.client.view().autoReset.lastResult && g.client.view().autoReset.lastResult.ok === true));
  assert.equal(g.client.view().autoReset.log.filter((e) => e.k === "ok").pop().via, "deadline", "对照组走的是临期兜底");
  fs.rmSync(h.dir, { recursive: true, force: true });
  fs.rmSync(g.dir, { recursive: true, force: true });
});

/* ---------- v625：已移除的 dry_run fail-closed ----------
 * dry_run 自 v617 整键移除、引擎不再读取——此前存量 dry_run:true 被无视，以为还在试运行的用户会真实烧卡。
 * 锁四件事：①开关开着 + dry_run:true 体现在视图且绝不核销；②对照组证明同配置只是去掉 dry_run 就真的核销；
 * ③dry_run:false 不拦；④去掉该键（对应设置里点「保存」）即恢复并真的核销。 */
test("auto-reset v625: legacy dry_run:true fails closed, surfaces in the view, never fires; removing the key resumes", async () => {
  const base = { min_used_percent: 98, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };   // 已用 98 ≥ 阈值：主动出击本来就会触发
  const uses = (x) => x.calls.filter((c) => c.kind === "use").length;
  const h = makeAutoClient({ cfgObj: Object.assign({ enabled: true, dry_run: true }, base) });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset && h.client.view().autoReset.configError === "dry_run removed"),
    "存量 dry_run 应体现在视图（原因码），而不是被无视");
  const v = h.client.view().autoReset;
  assert.equal(v.enabled, true, "开关状态照常下发（暂停不等于关闭）");
  assert.equal(v.cfg.max_card_expire_min, 120, "阈值合法：原始值照常回显");
  assert.ok(await waitFor(() => v.lastDecision && v.lastDecision.reason === "config_error"), "结算后以配置损坏落判定");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(uses(h), 0, "dry_run:true 期间绝不发核销");
  // 对照：同一路径、同配置，仅去掉 dry_run —— 必须真的核销，证明上面是被 dry_run 拦下的而非路径没走到
  const g = makeAutoClient({ cfgObj: Object.assign({ enabled: true }, base) });
  g.client.tick();
  assert.ok(await waitFor(() => uses(g) > 0), "CONTROL: 去掉 dry_run 后同配置应真的核销");
  // dry_run:false 不拦（本意就是真实模式）
  const f = makeAutoClient({ cfgObj: Object.assign({ enabled: true, dry_run: false }, base) });
  f.client.tick();
  assert.equal(f.client.view().autoReset.configError, "", "dry_run:false 不判配置损坏");
  assert.ok(await waitFor(() => uses(f) > 0), "CONTROL: dry_run:false 真的核销");
  // 去掉该键即恢复（对应设置里点「保存」后主进程清键）：同一实例先暂停、后放行
  h.writeCfg(Object.assign({ enabled: true }, base));
  assert.ok(await waitFor(() => !h.client.view().autoReset.configError), "去掉 dry_run 后视图恢复健康");
  h.client.tick(true);
  assert.ok(await waitFor(() => uses(h) > 0), "恢复后应真的核销");
  for (const d of [h.dir, g.dir, f.dir]) fs.rmSync(d, { recursive: true, force: true });
});

/* ---------- v656：三条规则各自走通全链路，记录标明命中了哪条 ---------- */
test("auto-reset v656: window-end harvest fires through the full chain and the log says which rule hit", async () => {
  // 已用 50（未达 98）、卡剩 90 分（在 120 分盯盘窗口内）、窗口只剩 2 分钟：此刻核销换回的已用就是本窗峰值
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 50, cardMin: 90, quotaResetsInMs: 2 * MIN });
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "窗口末尾收割应真的核销");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  const log = h.client.view().autoReset.log;
  assert.equal(log.filter((e) => e.k === "hit").pop().via, "end");
  const okE = log.filter((e) => e.k === "ok").pop();
  assert.equal(okE.via, "end", "成功行带 via：记录弹框据此显示「窗口末尾收割」");
  assert.equal(okE.p, 50);
  assert.equal(okE.bf, 50, "重置前剩余 = 100 − 已用 50");
  // 对照：同一布景把窗口拨回 3 小时 —— 末尾窗口未到，继续等已用涨上去
  const g = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 50, cardMin: 90, quotaResetsInMs: 3 * HOUR });
  g.client.tick();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(g.calls.filter((c) => c.kind === "use").length, 0, "CONTROL: 窗口还早时同样的已用/卡不核销");
  for (const d of [h.dir, g.dir]) fs.rmSync(d, { recursive: true, force: true });
});
test("auto-reset v656: expiry fallback fires far from the window end; with no card nothing fires even at 100%", async () => {
  const uses = (x) => x.calls.filter((c) => c.kind === "use").length;
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 50, cardMin: 29 });   // 窗口还早（3 小时）：卡剩 29 分，兜底
  h.client.tick();
  assert.ok(await waitFor(() => uses(h) === 1), "临期兜底应真的核销");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.client.view().autoReset.log.filter((e) => e.k === "ok").pop().via, "deadline");
  // 没有可用的卡：已用 100% 也不发请求
  const n = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 100, cardMin: [] });
  n.client.tick();
  assert.ok(await waitFor(() => n.client.view().autoReset.lastDecision && n.client.view().autoReset.lastDecision.reason === "no_card"), "决策落 no_card");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(uses(n), 0, "没卡可烧");
  for (const d of [h.dir, n.dir]) fs.rmSync(d, { recursive: true, force: true });
});
test("auto-reset v656: the window end is watched at the fast-poll pace even with used quota far below the threshold (resetsAt wired into the high-water poll)", async () => {
  // 已用 50（远低于 98）、卡剩 90 分（在盯盘窗口内）、窗口只剩 5 分钟（收割前 10 分钟已开始盯盘）：
  // bigmodel 源被提到 60s 一拍；拨两次钟（各 61s）后窗口只剩不到 3 分钟，末尾收割真的核销。
  // 若提频不认窗口末尾（autoHighWaterCall 漏传 resetsAt），源停在套餐窗 TTL 的稳态节奏——
  // 这 5 分钟整段落在一次缓存期里、一次结算都没有，收割窗口被整段错过（下面的「61s 后确有一次新结算」必红）。
  const uses = (x) => x.calls.filter((c) => c.kind === "use").length;
  const quotas = (x) => x.calls.filter((c) => c.kind === "quota").length;
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 50, cardMin: 90, quotaResetsInMs: 5 * MIN });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastDecision && h.client.view().autoReset.lastDecision.reason === "below_percent"), "起手：窗口还剩 5 分钟，未到收割点");
  assert.equal(uses(h), 0);
  const settled = quotas(h);
  h.clock.t += 61 * 1000;
  h.client.tick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(quotas(h), settled + 1, "快查：61s 后确有一次新结算（稳态节奏下源仍在缓存期，不会有）");
  assert.equal(uses(h), 0, "窗口还剩约 4 分钟：仍未到收割点");
  h.clock.t += 61 * 1000;
  h.client.tick();
  assert.ok(await waitFor(() => uses(h) === 1), "窗口只剩不到 3 分钟：末尾收割真的核销");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.client.view().autoReset.log.filter((e) => e.k === "ok").pop().via, "end");
  fs.rmSync(h.dir, { recursive: true, force: true });
});
test("auto-reset v656: a legacy low-threshold config (used 1%) pauses instead of burning cards at 1% used; saving 50 resumes", async () => {
  // 旧规则（v632：已用阈值下限 1，只在卡临期时生效）下的实测配置形状 1/30/2。新规则里 min_used_percent 是
  // 「已用达到即核销」的门槛——1% 照搬就是一用卡就烧。升级后按配置损坏暂停（fail-closed），面板提示改到 50~100。
  const uses = (x) => x.calls.filter((c) => c.kind === "use").length;
  const h = makeAutoClient({ cfgObj: { enabled: true, min_used_percent: 1, min_reset_remain_min: 30, max_card_expire_min: 2, cooldown_min: 10, high_water_poll_sec: 60 }, quotaPercent: 1 });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset && h.client.view().autoReset.configError === "threshold invalid"), "存量低阈值按配置损坏暂停");
  const v = h.client.view().autoReset;
  assert.equal(v.enabled, true, "开关状态照常下发（暂停不等于关闭）");
  assert.ok(await waitFor(() => { const cur = h.client.view().autoReset; return cur.lastDecision && cur.lastDecision.reason === "config_error"; }), "结算后以配置损坏落判定");
  assert.equal(v.cfg.min_used_percent, 1, "回显原始值 1（不是钳位后的 50）——用户看得出是哪一项不合法");
  assert.equal("min_reset_remain_min" in v.cfg, false, "已移除的键不下发");
  assert.equal(uses(h), 0, "已用 1% 绝不核销");
  // 用户把已用额度改到 50 保存：恢复并真的核销（替身已用 98 ≥ 50，主动出击）。
  // 强刷一次结算（同 v625 用例）：判定挂在源结算之后，源仍在缓存期时不会重跑——保存动作本身只让主进程 tick 一拍
  h.writeCfg({ enabled: true, min_used_percent: 50, max_card_expire_min: 720, cooldown_min: 10, high_water_poll_sec: 60 });
  h.client.tick();
  assert.ok(await waitFor(() => !h.client.view().autoReset.configError), "改到合法值后视图恢复健康");
  h.state.quotaPercent = 98;   // 替身额度换成 98（≥ 新阈值 50）：主动出击条件满足
  h.client.tick(true);
  assert.ok(await waitFor(() => uses(h) === 1), "恢复后应真的核销");
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.client.view().autoReset.log.filter((e) => e.k === "ok").pop().via, "used");
  assert.deepEqual([h.client.view().autoReset.cfg.min_used_percent, h.client.view().autoReset.cfg.max_card_expire_min], [50, 720], "健康时回显归一值");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

/* ---------- v656：界面文案里的固定数 = 引擎常量；已用额度下限四层同值；默认值三处同值 ---------- */
test("auto-reset v656: the fixed numbers in the settings copy equal the engine constants; the used-quota floor agrees across all four layers", () => {
  const root = path.join(__dirname, "..");
  const rd = (p) => fs.readFileSync(path.join(root, p), "utf8");
  const at = (percent, resetsIn, cardIn) => Q.evaluateAutoReset({ cfg: Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 98, max_card_expire_min: 120 }),
    nowMs: T0, quotaOn: true, resetOn: true, quota: quotaAt(percent, resetsIn), reset: cardsAt(cardIn),
    guard: { cooldownUntil: 0, frozen: false, inFlight: false } });
  /* 引擎侧行为观测（不读常量名：常量改名或内联后锁仍然有效） */
  const END_MIN = 3, DEADLINE_MIN = 30, MIN_GAIN = 1;
  assert.equal(at(50, END_MIN * MIN, 90 * MIN).decision.via, "end");
  assert.equal(at(50, (END_MIN + 1) * MIN, 90 * MIN).ok, false);
  assert.equal(at(50, 3 * HOUR, (DEADLINE_MIN - 1) * MIN).decision.via, "deadline");
  assert.equal(at(50, 3 * HOUR, DEADLINE_MIN * MIN).ok, false);
  assert.equal(at(MIN_GAIN, 3 * HOUR, 29 * MIN).decision.via, "deadline");
  assert.equal(at(MIN_GAIN, END_MIN * MIN, 90 * MIN).decision.via, "end");
  assert.equal(at(0, 3 * HOUR, 29 * MIN).ok, false, "已用 0% 时临期兜底不触发");
  assert.equal(at(0, END_MIN * MIN, 90 * MIN).ok, false, "已用 0% 时窗口末尾收割不触发");
  /* 门槛数值：二分找「刚好触发」的已用百分比，与 1% 的差不得超过 0.0005 个百分点。
   * 逐点探针（0.99、0.5 …）总会给门槛被悄悄下移留缝，二分把缝压到容差以内；两条规则各测一次 */
  const lowestTrigger = (resetsIn, cardIn) => {
    let lo = 0, hi = MIN_GAIN;   // lo 不触发、hi 触发（上面几条断言已保证）
    while (hi - lo > 1e-4) {
      const mid = (lo + hi) / 2;
      if (at(mid, resetsIn, cardIn).ok) hi = mid; else lo = mid;
    }
    return hi;
  };
  assert.ok(Math.abs(lowestTrigger(3 * HOUR, 29 * MIN) - MIN_GAIN) <= 5e-4, "临期兜底的门槛就是 1%");
  assert.ok(Math.abs(lowestTrigger(END_MIN * MIN, 90 * MIN) - MIN_GAIN) <= 5e-4, "窗口末尾收割的门槛就是 1%");
  /* 界面说明文案（分片源码）里的同一组数：改了引擎常量却没改文案，这里必红 */
  const s09 = rd("src/overlay/09-instance-settings-and-notes.js");
  /* 四条正则都右锚到字符串字面量收尾：句尾被追加别的话（例如「0% 也算」）必红 */
  const zh = /本窗口只剩 (\d+) 分钟且已用 (\d+)% 以上也会用掉", "/.exec(s09), zh2 = /卡只剩不到 (\d+) 分钟且已用 (\d+)% 以上时同样用掉（任一满足即触发）。"/.exec(s09);
  const en = /window has (\d+) min left and (\d+)% is used"\)/.exec(s09), en2 = /a card within (\d+) min of expiry is used once (\d+)% is used \(any one of these triggers\)\."/.exec(s09);
  assert.ok(zh && zh2 && en && en2, "说明文案的两句在场（中英各两处）");
  /* 规则二（窗口末尾收割）与规则三（临期兜底）都带 1% 门槛：两处的 1% 都要与引擎同值，文案不得把规则二写成不带门槛 */
  assert.deepEqual([zh[1], zh[2], zh2[1], zh2[2]], [String(END_MIN), String(MIN_GAIN), String(DEADLINE_MIN), String(MIN_GAIN)], "中文说明的固定数与引擎同值");
  assert.deepEqual([en[1], en[2], en2[1], en2[2]], [String(END_MIN), String(MIN_GAIN), String(DEADLINE_MIN), String(MIN_GAIN)], "英文说明的固定数与引擎同值");
  /* 已用额度下限 50：引擎归一化 / 输入框 min / 界面校验表 / 主进程白名单 */
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 49 }).thresholdsValid, false);
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 50 }).thresholdsValid, true);
  const s06 = rd("src/overlay/06-instance-dom-and-styles.js");
  const inputAt = s06.indexOf('data-arc-key="min_used_percent"');
  assert.ok(inputAt > 0, "已用额度输入框在场");
  assert.ok(s06.slice(inputAt, inputAt + 60).includes('min="50" max="100"'), "输入框 min=50 max=100");
  assert.ok(/var ARC_RANGES = \{ min_used_percent: \[50, 100\], max_card_expire_min: \[1, 43200\], cooldown_min: \[1, 300\], high_water_poll_sec: \[30, 600\] \};/.test(s09), "界面校验表");
  assert.ok(/AUTO_RESET_CARD_KEYS = \{[^}]*min_used_percent: \[50, 100\]/.test(rd("domain-settings.cjs")), "主进程白名单（settings 域；域文件的健康检查另锁同一组数）");
  /* 默认值：引擎 / 示例配置 / 用户文档 */
  const d = Q.normalizeAutoResetCfg(null);
  assert.deepEqual([d.minUsedPercent, d.maxCardExpireMin, d.expireGateMode, d.cooldownMin, d.highWaterPollSec], [98, 30, "and", 10, 60]);
  assert.deepEqual(JSON.parse(rd("config.example.json")).auto_reset_card,
    { enabled: false, min_used_percent: 98, max_card_expire_min: 30, expire_gate_mode: "and", cooldown_min: 10, high_water_poll_sec: 60 });
  const sec = /\n## 自动使用 5 小时重置卡\n([\s\S]*?)(?=\n## |$)/.exec(rd("docs/user-guide.md"));   // 文档该节（到下一个二级标题为止）
  assert.ok(sec, "用户文档有该节");
  assert.ok(/默认 98%/.test(sec[1]) && /默认 30 分钟/.test(sec[1]) && /默认`且`/.test(sec[1]), "用户文档写明默认 98 / 且 / 30");
});

/* ---------- 保活：焦点 pane 离开 BigModel（2026-12-04 真机实证的缺口） ---------- */
test("auto-reset keep-alive: pane on another provider still polls bigmodel and fires a real use", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG });
  h.client.noteProvider("");   // 焦点 pane 不在任何 BigModel 模型上
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true),
    "keep-alive should poll bigmodel and reach a real use");
  assert.ok(h.calls.filter((c) => c.kind === "quota").length >= 1);
  const src = h.client.view().sources.bigmodel;
  assert.equal(src.status, "ok");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset keep-alive off: cfg disabled or quota gate off → bigmodel not polled", async () => {
  for (const opt of [{ cfgObj: { enabled: false } }, { cfgObj: BOUNDARY_CFG, quotaGate: false }]) {
    const h = makeAutoClient(opt);
    h.client.noteProvider("");
    h.client.tick();
    await waitFor(() => h.calls.filter((c) => c.kind === "status").length >= 1);   // reset 链独立照常
    assert.equal(h.calls.filter((c) => c.kind === "quota").length, 0, JSON.stringify(opt));
    assert.equal(h.client.view().autoReset.lastResult, null);
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});

test("auto-reset integration: C-class timeout retries once with the SAME idempotency key", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, useFailFirst: true });
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.filter((c) => c.kind === "use").length >= 1));
  h.clock.t = T0 + 3 * 60000;   // 拨过 C 类 2 分钟退避窗：reset 链下轮结算到期，重评再开火
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.filter((c) => c.kind === "use").length >= 2), "retry should happen");
  const bodies = h.calls.filter((c) => c.kind === "use").map((c) => JSON.parse(c.body).idempotency_key);
  assert.equal(bodies[0], bodies[1]);   // 同一幂等键（服务端去重安全）
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 2);   // 成功后不再重试
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset integration: credential changed between decision and POST vetoes with cred_changed, recovers after", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG });
  h.state.swapCredsAtQuotaCall = 2;   // 首次开火的复核腿上换密文 → POST 前指纹复验命中
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.veto === "cred_changed"));
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);   // 换凭据后绝不发写请求
  h.state.credsSwapped = false;   // 换回凭据：下轮结算用新凭据正常开火
  h.clock.t = T0 + 3 * 60000;
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.filter((c) => c.kind === "use").length >= 1));
  assert.ok(await waitFor(() => h.client.view().autoReset.lastResult && h.client.view().autoReset.lastResult.ok === true));
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset expire_gate_mode=and: gates used rule by card expiry, preserves deadline, skips far high-water poll", () => {
  const andCfg = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 95, max_card_expire_min: 120, expire_gate_mode: "and", cooldown_min: 10, high_water_poll_sec: 60 });
  assert.equal(andCfg.expireGateMode, "and");
  assert.equal(andCfg.thresholdsValid, true);

  // 非法值 fail-closed
  const badCfg = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 95, max_card_expire_min: 120, expire_gate_mode: "xor" });
  assert.equal(badCfg.thresholdsValid, false);

  // 远期卡（30 天后到期）即使已用 100% 也不触发
  const farCards = [{ expireAt: T0 + 30 * 24 * HOUR }];
  const farRes = Q.evaluateAutoReset({
    cfg: andCfg, nowMs: T0, quotaOn: true, resetOn: true,
    quota: quotaAt(100, T0 + 2 * HOUR),
    reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: farCards, lastUsedAt: 0 },
    guard: { cooldownUntil: 0, frozen: false, inFlight: false },
  });
  assert.equal(farRes.ok, false);
  assert.equal(farRes.reason, "below_percent");

  // 进 120 分钟门限内且 >= 95% 立即触发 used
  const nearCards = [{ expireAt: T0 + 90 * MIN }];
  const nearRes = Q.evaluateAutoReset({
    cfg: andCfg, nowMs: T0, quotaOn: true, resetOn: true,
    quota: quotaAt(95, T0 + 2 * HOUR),
    reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: nearCards, lastUsedAt: 0 },
    guard: { cooldownUntil: 0, frozen: false, inFlight: false },
  });
  assert.equal(nearRes.ok, true);
  assert.equal(nearRes.decision.via, "used");

  // 提频：远期卡即使 90%（>= 95 - 8）在 and 模式下也不提前快查；进门限后才快查
  assert.equal(Q.autoHighWaterPollMs(andCfg, T0, 90, farCards, false, false, T0 + 2 * HOUR), 0);
  assert.equal(Q.autoHighWaterPollMs(andCfg, T0, 90, nearCards, false, false, T0 + 2 * HOUR), 60000);
});

/* ---------- 外部重置同步（12-07 用户报告：宿主自己核销 5 小时卡后，两张 chip 各按各的节拍滞后）----------
 * 引擎决策层全程不触发（percent 30 远低于阈值），纯验展示一致性：任一条链先观察到重置证据，
 * 另一条按需唤醒；只唤 ok 态；同一事件至多一唤。请求计数全部用绝对值（成功块会把刷新落袋，增量会漏）。 */
test("auto-reset external sync: a window restart seen by the quota source wakes the reset chain", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();   // 等结算尾（seen 记账）落定
  assert.equal(qc(), 1); assert.equal(sc(), 2, "首见 resetsAt 只记账不唤醒（两族各一次）");
  /* 外部翻窗（宿主核销或自然滚动）：窗口端点前跳 6 小时；reset 链在额度源下次结算前已刷新过 */
  h.state.resetsIn = 9 * HOUR;
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 4), "reset 链 2 分钟 TTL 到期常规刷新");
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 6));
  assert.equal(qc(), 1, "额度源 5 分钟 TTL 未到：不拉");
  h.clock.t += 1 * MIN;   // T0+5min：额度源 TTL 到期
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 2));
  assert.ok(await waitFor(() => sc() >= 7), "翻窗证据唤醒 reset 链：额外一次 status（仅 bigmodel，zai 未到期）");
  await flush(); await flush();
  assert.equal(qc(), 2); assert.equal(sc(), 7); assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: a new lastUsedAt seen by the reset chain wakes the quota source", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* 外部核销发生在额度源上次结算（T0）之后 30 秒：reset 链 2 分钟 TTL 到期观察到时，额度源数据早于事件 */
  h.state.usedSec = Math.round((T0 + 30 * 1000) / 1000);
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 4), "reset 链常规刷新（两族）");
  assert.ok(await waitFor(() => qc() >= 2), "lastUsedAt 新值唤醒额度源（不等 5 分钟 TTL）");
  await flush(); await flush();
  assert.equal(qc(), 2); assert.equal(sc(), 4, "唤醒不连带 reset 链重复拉（在途守卫）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: server clock lag cannot suppress the wake (local observation order gates)", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* used_at 是服务端时间：读数早于额度源上次结算（服务端钟滞后的形状）时，跨钟直接比会漏唤。
   * 新鲜度门两端都用本地观察序（额度数据是否早于 reset 链这次观察）——钟差不漏唤，
   * 代价只是额度恰已新鲜时多一次幂等拉取（12-07 真机形状下额度链已新鲜，白拉一次不会显错数）。 */
  h.state.usedSec = Math.round((T0 - 30 * 1000) / 1000);
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 4));
  assert.ok(await waitFor(() => qc() >= 2), "reset 链观察到事件即唤醒，服务端钟差不抑制");
  await flush(); await flush();
  assert.equal(qc(), 2);
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: a chain in error/backoff is never woken (poke discipline)", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* 第一次外部核销把额度源拖进错误退避（唤醒本身也只拿到 500）；等它失败落定、退避阶梯爬到长档，
   * 再来第二次外部核销——reset 链观察到新 lastUsedAt 时额度源已是错误态：事件不得越过退避语义。 */
  h.state.quotaStatus = 500;
  h.state.usedSec = Math.round((T0 + 30 * 1000) / 1000);
  h.clock.t += 2 * MIN; h.client.tick();   // reset 观察到核销 → 唤醒 → 额度源尝试即 500（T0+2min，退避 30s）
  assert.ok(await waitFor(() => qc() >= 2 && sc() >= 4));
  await flush(); await flush();
  h.clock.t += 1 * MIN; h.client.tick();   // T0+3min：额度源退避到期常规重试，仍 500（退避升到 2 分钟）
  assert.ok(await waitFor(() => qc() >= 3));
  await flush(); await flush();
  h.state.usedSec = Math.round((T0 + 150 * 1000) / 1000);   // 第二次外部核销（新 lastUsedAt）
  h.clock.t += 1 * MIN; h.client.tick();   // T0+4min：reset 链到期观察到；额度源退避未到（T0+5min）不常规重试
  assert.ok(await waitFor(() => sc() >= 6));
  await flush(); await flush();
  assert.equal(qc(), 3, "错误态的额度源不被新事件唤醒（退避语义保留；ok 门拦截）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: server clock slightly ahead — the same lastUsedAt never wakes twice", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* 服务端时钟略超前：used_at 落在本地「未来」。seen 记账把同一 lastUsedAt 值钉死为一次事件——
   * 否则额度源 fetchedAt 永远追不上它，reset 链每拍都会重复唤醒（稳态每 2 分钟多一次请求）。 */
  h.state.usedSec = Math.round((T0 + 3 * MIN) / 1000);
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => qc() >= 2 && sc() >= 4));
  await flush(); await flush();
  h.clock.t += 2 * MIN; h.client.tick();   // reset 链下一拍：同一 lastUsedAt 不得再唤
  assert.ok(await waitFor(() => sc() >= 6));
  await flush(); await flush();
  assert.equal(qc(), 2, "同一 lastUsedAt 只唤醒一次（seen 记账挡时钟偏斜重复唤）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: a resetsAt jump within the slack does not wake the reset chain", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* 30 秒前跳 < 60 秒裕量（AUTO_RESTART_SLACK_MS）：服务端秒级抖动不算翻窗，钉住裕量语义 */
  h.state.resetsIn = 3 * HOUR + 30 * 1000;
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 4));
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 6));
  h.clock.t += 1 * MIN; h.client.tick();   // 额度源结算带上 30 秒前跳的 resetsAt
  assert.ok(await waitFor(() => qc() >= 2));
  await flush(); await flush();
  assert.equal(qc(), 2);
  assert.equal(sc(), 6, "裕量内前跳不唤醒 reset 链");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: the reset chain in error/backoff is never woken by a window restart", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  await flush(); await flush();
  /* 镜像额度源方向的退避用例：reset 链按 30s→2min→10min 退避爬梯期间，额度源观察到翻窗——
   * 事件不得越过 reset 链的退避语义（ok 门拦截），只多各次到期重试本身 */
  h.state.resetStatus = 500;
  h.state.resetsIn = 9 * HOUR;
  h.clock.t += 2 * MIN; h.client.tick();      // reset 链到期尝试 → 500（退避 30 秒）
  assert.ok(await waitFor(() => sc() >= 4));
  await flush(); await flush();
  h.clock.t += 30 * 1000; h.client.tick();    // T0+2.5min：退避到期再试 → 500（退避升 2 分钟）
  assert.ok(await waitFor(() => sc() >= 6));
  await flush(); await flush();
  h.clock.t += 2 * MIN; h.client.tick();      // T0+4.5min：第三试 → 500（退避 10 分钟）
  assert.ok(await waitFor(() => sc() >= 8));
  await flush(); await flush();
  h.clock.t += 30 * 1000; h.client.tick();    // T0+5min：额度源 TTL 到期结算（带翻窗）；reset 链退避未到
  assert.ok(await waitFor(() => qc() >= 2));
  await flush(); await flush();
  assert.equal(qc(), 2);
  assert.equal(sc(), 8, "错误退避中的 reset 链不被翻窗事件唤醒（ok 门拦截）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset external sync: still syncs chips while the config is broken (runs before the configError early-return)", async () => {
  /* min_used_percent=7 低于下限 50 → 阈值损坏 fail-closed：核销判定暂停，但 chip 一致性照常 */
  const h = makeAutoClient({ cfgObj: { enabled: true, min_used_percent: 7, max_card_expire_min: 120, expire_gate_mode: "or", cooldown_min: 10, high_water_poll_sec: 60 }, quotaPercent: 30, cardMin: 90 });
  const qc = () => h.calls.filter((c) => c.kind === "quota").length;
  const sc = () => h.calls.filter((c) => c.kind === "status").length;
  h.client.tick();
  assert.ok(await waitFor(() => qc() >= 1 && sc() >= 2));
  assert.ok(await waitFor(() => h.client.view().autoReset.lastDecision && h.client.view().autoReset.lastDecision.reason === "config_error"));
  await flush(); await flush();
  h.state.resetsIn = 9 * HOUR;
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 4));
  h.clock.t += 2 * MIN; h.client.tick();
  assert.ok(await waitFor(() => sc() >= 6));
  h.clock.t += 1 * MIN; h.client.tick();   // 额度源结算带翻窗：sync 在 configError 早退之前，照常唤醒 reset 链
  assert.ok(await waitFor(() => qc() >= 2));
  assert.ok(await waitFor(() => sc() >= 7), "配置损坏期间外部重置同步照常（chip 一致性与核销判定解耦）");
  await flush(); await flush();
  assert.equal(qc(), 2); assert.equal(sc(), 7);
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

/* ---------- 记录日志落盘：runtimeDir/arc-log.json 跨重启延续（内存环 30 → 本地环 100） ---------- */
const arcPathOf = (dir) => path.join(dir, "arc-log.json");
function readArcLog(dir) {
  return JSON.parse(fs.readFileSync(arcPathOf(dir), "utf8"));
}
function writeArcLog(dir, arr) {
  fs.writeFileSync(arcPathOf(dir), JSON.stringify(arr));
}
function bareClient(dir) {   // 同 runtimeDir 二次装配：模拟重启/热换（只读回，不 tick）
  return Q.createQuotaClient({
    env: Object.assign({}, ENV), now: () => Date.now(),
    credsPath: "/virtual/credentials.json", settingPath: path.join(dir, "no-setting.json"),
    readFile: () => ({}), runtimeDir: dir,
    fetchImpl: () => Promise.resolve({ status: 404, headers: { get: () => null }, text: async () => "{}" }),
  });
}

test("auto-reset arc log: events persist to runtimeDir/arc-log.json and restore on reassembly", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG });
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "use should be called");
  assert.ok(await waitFor(() => h.client.view().autoReset.log.some((e) => e.k === "ok")), "核销成功在案");
  const disk = readArcLog(h.dir);   // arcLog 内落盘是同步的：事件在案即可读
  assert.ok(disk.length >= 2, "hit/ok 已落盘");
  assert.equal(disk.filter((e) => e.k === "ok").pop().via, "used", "via 附加键随行落盘");
  assert.equal(disk.filter((e) => e.k === "ok").pop().bf, 2, "bf 补齐即落盘（独立于 af 结算点）");
  const okE = h.client.view().autoReset.log.filter((e) => e.k === "ok").pop();
  assert.equal(okE.bf, 2, "push 后就地补 bf");
  assert.ok(await waitFor(() => typeof okE.af === "number"), "首次新鲜结算补 af");
  const dok = readArcLog(h.dir).filter((e) => e.k === "ok").pop();
  assert.equal(dok.bf, 2, "bf 补齐点已再落盘");
  assert.equal(dok.af, okE.af, "af 补齐点已再落盘");
  const b = bareClient(h.dir);   // 重新装配：历史记录读回延续
  const blog = b.view().autoReset.log;
  assert.equal(blog.length, disk.length, "读回条数 == 末次写盘条数");
  assert.equal(blog.filter((e) => e.k === "ok").pop().at, disk.filter((e) => e.k === "ok").pop().at, "ok 行时间戳一致");
  if (process.platform !== "win32") assert.equal(fs.statSync(arcPathOf(h.dir)).mode & 0o777, 0o600, "0600（与同目录 secrets 收敛一致）");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset arc log: load drops malformed entries, caps at 100 keeping the newest tail", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-load-"));
  const seed = [];
  for (let i = 0; i < 120; i++) seed.push({ at: 1000 + i, k: "old" + i, p: i, x: "e" + i });
  seed.push({ at: "no", k: "bad-at" }, { k: "no-at" }, { at: 888888, k: 42 }, null, "junk");
  const extra = {};
  extra.via = "used";   // 键序=插入序：via 先登记进前 8 个名额，f0–f9 只再收 7 个
  for (let i = 0; i < 10; i++) extra["f" + i] = "v";
  seed.push(Object.assign({ at: 999999, k: "x".repeat(99), s: "y".repeat(99), obj: { a: 1 }, nil: null }, extra));
  writeArcLog(dir, seed);
  const log = bareClient(dir).view().autoReset.log;
  assert.equal(log.length, 100, "超限截尾留最新 100");
  assert.equal(log[0].k, "old21", "121 条有效里最旧 21 条连同 5 个坏条目被剔");
  const weird = log[log.length - 1];
  assert.equal(weird.k, "x".repeat(24), "超长 k 截到 24");
  assert.equal(weird.via, "used", "短字符串附加键回灌");
  assert.equal(weird.s, "y".repeat(80), "超长字符串截到 80");
  assert.ok(!("obj" in weird) && !("nil" in weird), "对象/空值附加键丢弃");
  assert.equal(Object.keys(weird).filter((k) => ["at", "k", "p", "x"].indexOf(k) < 0).length, 8, "附加键最多回灌 8 个");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("auto-reset arc log: corrupt file fails open, next event re-persists validly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-bad-"));
  fs.writeFileSync(arcPathOf(dir), "{oops");
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, dirOverride: dir });
  assert.deepEqual(h.client.view().autoReset.log, [], "损坏文件按空环启动，不抛");
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "链路照常");
  assert.ok(Array.isArray(readArcLog(dir)) && readArcLog(dir).length >= 2, "下一事件起重写合法文件");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("auto-reset arc log: restored history survives new events; disk append trims at 100", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-trim-"));
  const seed = [];
  for (let i = 0; i < 99; i++) seed.push({ at: 5000 + i, k: "seed" + i, p: null, x: "" });
  writeArcLog(dir, seed);
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, dirOverride: dir });
  assert.equal(h.client.view().autoReset.log.length, 99, "重启前 99 条读回");
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.log.some((e) => e.k === "ok")), "本轮核销成功");
  const disk = readArcLog(dir);
  assert.equal(disk.length, 100, "99+hit+ok=101 → 磁盘同样截到 100");
  assert.equal(disk[0].k, "seed1", "最旧一条被挤出");
  assert.equal(disk[98].k, "hit");
  assert.equal(disk[99].k, "ok", "新会话事件接在历史之后");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("auto-reset arc log: veto (no-ok) events persist on their own write point", async () => {
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, recheckPercent: 30 });   // 复核 30% < 98：命中被否决，只记 veto 不记 ok
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset.log.some((e) => e.k === "veto")), "veto 在案");
  assert.equal(h.calls.some((c) => c.kind === "use"), false, "未烧卡");
  assert.ok(readArcLog(h.dir).some((e) => e.k === "veto"), "无 ok 路径的事件靠 arcLog 自身写点落盘");
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset arc log: hostile prototype-chain keys in the file never leak into entries", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-proto-"));
  fs.writeFileSync(arcPathOf(dir), '[{"at":1,"k":"old"},{"at":2,"k":"proto","__proto__":{"polluted":1},"constructor":"c","toString":"t","hasOwnProperty":"h"},"junk-str"]');
  const log = bareClient(dir).view().autoReset.log;
  assert.equal(log.length, 2, "非对象条目剔除、两条有效回灌");
  assert.equal([].concat(Object.keys(log[1])).sort().join(","), "at,k,p,x", "只留基础四键（原型链键名全被 in 守卫拦下）");
  assert.equal({}.polluted, undefined, "无全局原型污染");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("auto-reset arc log: persistence failures never touch the main chain", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-arc-ro-"));
  fs.mkdirSync(arcPathOf(dir));   // 记录文件位被占成目录：读 EISDIR、rename 失败，必须全部静默
  const h = makeAutoClient({ cfgObj: BOUNDARY_CFG, dirOverride: dir });
  assert.deepEqual(h.client.view().autoReset.log, [], "读失败按空环");
  h.client.tick();
  assert.ok(await waitFor(() => h.calls.some((c) => c.kind === "use")), "核销主链照常");
  assert.ok(await waitFor(() => h.client.view().autoReset.log.some((e) => e.k === "ok")), "事件照记（仅内存）");
  assert.ok(fs.statSync(arcPathOf(dir)).isDirectory(), "磁盘位未被破坏");
  fs.rmSync(dir, { recursive: true, force: true });
});
