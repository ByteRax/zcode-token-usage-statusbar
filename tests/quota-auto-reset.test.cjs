/* 自动使用 5 小时重置卡回归（specs/auto-reset-card.md）：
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

const BOUNDARY_CFG = { enabled: true, min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };   // v634：边界用例显式给值——不再搭默认值的便车（默认已改 1/20/2）
/* ---------- 纯函数：normalizeAutoResetCfg ---------- */
test("auto-reset cfg: missing/disabled defaults, strict enabled, clamps, threshold fail-closed", () => {
  for (const raw of [undefined, null]) {
    const c = Q.normalizeAutoResetCfg(raw);
    assert.equal(c.enabled, false);
    assert.equal(c.minUsedPercent, 1, "v634：默认 1");
    assert.equal(c.minResetRemainMin, 20, "v634：默认 20");
    assert.equal(c.maxCardExpireMin, 2, "v634：默认 2");
    assert.equal(c.thresholdsValid, true);
  }
  assert.equal(Q.normalizeAutoResetCfg({ enabled: "yes" }).enabled, false);   // 仅 === true
  const good = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 80, min_reset_remain_min: 60, max_card_expire_min: 45, cooldown_min: 5, high_water_poll_sec: 120 });
  assert.equal(good.enabled, true);
  assert.equal(good.maxCardExpireMin, 45);
  assert.equal(good.thresholdsValid, true);
  const clamped = Q.normalizeAutoResetCfg({ enabled: true, cooldown_min: 9999, high_water_poll_sec: 1 });
  assert.equal(clamped.cooldownMin, 300);        // 越界钳位
  assert.equal(clamped.highWaterPollSec, 30);    // v621：提频下限 60→30
  /* v621：五键下限统一为 1（用户拍板）。阈值两键的 0 属损坏 fail-closed——绝不静默钳成 1 分钟
   *（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）；存量 max=0（原「不限」）同款处理。 */
  for (const k of ["min_reset_remain_min", "max_card_expire_min"]) {
    const z = Q.normalizeAutoResetCfg({ enabled: true, [k]: 0 });
    assert.equal(z.thresholdsValid, false, k + "=0 应判阈值损坏");
    assert.ok(z.configError, k + "=0 应带 configError");
    const one = Q.normalizeAutoResetCfg({ enabled: true, [k]: 1 });
    assert.equal(one.thresholdsValid, true, k + "=1 是合法下限");
  }
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, min_reset_remain_min: 1 }).minResetRemainMin, 1);
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 1 }).maxCardExpireMin, 1);
  assert.equal(Q.normalizeAutoResetCfg({ enabled: true, high_water_poll_sec: 30 }).highWaterPollSec, 30);   // 新下限原样保留
  const floor10 = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 10 });   // v617 下限 50 放宽到 10
  assert.equal(floor10.thresholdsValid, true);
  assert.equal(floor10.minUsedPercent, 10);
  const seven = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 7 });   // v632：下限 10 改 1，7 合法
  assert.equal(seven.thresholdsValid, true);
  assert.equal(seven.minUsedPercent, 7, "合法值原样保留（不钳位）");
  const onePct = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 1 });   // v632：1 是合法下限
  assert.equal(onePct.thresholdsValid, true);
  assert.equal(onePct.minUsedPercent, 1);
  const broken = Q.normalizeAutoResetCfg({ enabled: true, min_used_percent: 0 });   // 阈值损坏 fail-closed（0 低于下限 1，绝不静默钳成 1%）
  assert.equal(broken.thresholdsValid, false);
  assert.ok(broken.configError);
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
  assert.equal(Q.autoHighWaterPollMs(legacyDry, T0, 98, [{ expireAt: T0 + 60 * 60 * 1000 }], false, false), 0, "dry_run 暂停期间不提频");
  assert.ok(Q.autoHighWaterPollMs(Q.normalizeAutoResetCfg(BOUNDARY_CFG), T0, 98, [{ expireAt: T0 + 60 * 60 * 1000 }], false, false) > 0, "CONTROL: 同条件去掉 dry_run 才提频");
});

/* ---------- 纯函数：evaluateAutoReset 三条件边界 ---------- */
function evalInput(over) {
  const base = {
    cfg: Q.normalizeAutoResetCfg(BOUNDARY_CFG), nowMs: T0, quotaOn: true, resetOn: true,
    quota: { status: "ok", stale: false, credSource: "host", isTeam: false,
      fiveHour: { percent: 98, resetsAt: T0 + 3 * HOUR } },
    reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
      cards: [{ expireAt: T0 + 90 * 60000 }], lastUsedAt: 0 },
    guard: { cooldownUntil: 0, frozen: false, inFlight: false },
  };
  return Object.assign(base, over);
}
const fire = (input) => Q.evaluateAutoReset(input);

test("auto-reset evaluate: percent boundary 97/98/100", () => {
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 97, resetsAt: T0 + 3 * HOUR } } })).reason, "below_percent");
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: T0 + 3 * HOUR } } })).ok, true);
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 100, resetsAt: T0 + 3 * HOUR } } })).ok, true);
});
test("auto-reset evaluate: resetsAt null and strict-greater boundary", () => {
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: null } } })).reason, "no_reset_time");
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: T0 + 120 * 60000 } } })).reason, "reset_soon");   // 恰等于：严格 > 不触发
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: T0 + 120 * 60000 + 1 } } })).ok, true);
  assert.equal(fire(evalInput({ quota: { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: T0 - HOUR } } })).reason, "reset_soon");   // 已过期窗口
});
test("auto-reset evaluate: card window strict-less, safety buffer, legacy max=0 fails closed, expired skipped", () => {
  const q = { status: "ok", stale: false, credSource: "host", isTeam: false, fiveHour: { percent: 98, resetsAt: T0 + 3 * HOUR } };
  assert.equal(fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: [{ expireAt: T0 + 120 * 60000 }], lastUsedAt: 0 } })).reason, "no_card_in_window");   // 恰等于：严格 <
  assert.equal(fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: [{ expireAt: T0 + 120 * 60000 - 1 }], lastUsedAt: 0 } })).ok, true);
  assert.equal(fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: [{ expireAt: T0 + 5000 }], lastUsedAt: 0 } })).reason, "no_card_in_window");   // ≤5s 安全缓冲
  assert.equal(fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true, cards: [{ expireAt: T0 - 60000 }], lastUsedAt: 0 } })).reason, "no_card_in_window");   // 已过期卡
  const mix = fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
    cards: [{ expireAt: T0 + 30 * 24 * HOUR }, { expireAt: T0 + 45 * 60000 }], lastUsedAt: 0 } }));   // 升序：远卡跳过取近卡
  assert.equal(mix.ok, true);
  assert.equal(mix.decision.cardRemainMs, 45 * 60000);
  const legacy0 = Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 0 });   // v621：存量「不限」配置
  assert.equal(legacy0.thresholdsValid, false);
  const z = fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
    cards: [{ expireAt: T0 + 30 * 24 * HOUR }], lastUsedAt: 0 }, cfg: legacy0 }));
  assert.equal(z.ok, false);          // 绝不因远期卡触发
  assert.equal(z.reason, "config_error");   // 以配置损坏暂停，而非被钳成 1 分钟后静默改语义
  const min1 = fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
    cards: [{ expireAt: T0 + 59 * 1000 }], lastUsedAt: 0 }, cfg: Q.normalizeAutoResetCfg({ enabled: true, max_card_expire_min: 1 }) }));
  assert.equal(min1.ok, true);        // 下限 1 分钟本身可用：卡剩 59s 触发
  /* 判定函数自身的防线（上面 legacy0 在归一化就被拦，走不到这两行）：即便 cfg 被外部构造成
   * max=0 且 thresholdsValid=true（热换/注入/调用方绕过归一化），判定也不得把 0 当「不限」放行远期卡。 */
  const forged = fire(evalInput({ quota: q, reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
    cards: [{ expireAt: T0 + 30 * 24 * HOUR }], lastUsedAt: 0 },
    cfg: Object.assign(Q.normalizeAutoResetCfg(BOUNDARY_CFG), { maxCardExpireMin: 0, thresholdsValid: true }) }));
  assert.equal(forged.ok, false, "max=0 不得被当成「不限」放行远期卡");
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
test("auto-reset high water: only near threshold with usable card, clamped, blocked/cooldown zero", () => {
  const cfg = Q.normalizeAutoResetCfg(BOUNDARY_CFG);
  const cards = [{ expireAt: T0 + 90 * 60000 }];
  const bw = (poll) => Q.normalizeAutoResetCfg(Object.assign({}, BOUNDARY_CFG, { high_water_poll_sec: poll }));   // v634：窗口判定不再搭默认值的便车
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 89, cards, false, false), 0);    // 98-8-1：未进高水位
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 90, cards, false, false), 60000);
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, [], false, false), 0);       // 无卡
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, cards, true, false), 0);     // 冻结/在途
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, cards, false, true), 0);     // 冷却
  assert.equal(Q.autoHighWaterPollMs(bw(600), T0, 99, cards, false, false), Q.TTL_MS);   // 600s 超过套餐窗 TTL：封顶到 TTL_MS（2026-12-05 起 5 分钟；随 TTL 常量走，不写死数值）
  assert.equal(Q.autoHighWaterPollMs(Q.normalizeAutoResetCfg(BOUNDARY_CFG), T0, 99, [{ expireAt: T0 + 400 * 60000 }], false, false), 0);   // 卡不在到期窗口附近
  /* v621：快查间隔下限 60→30，提频地板必须同步——地板若仍写死 60s，填 30 就是假开关 */
  const p30 = bw(30);
  assert.equal(p30.highWaterPollSec, 30);
  assert.equal(Q.autoHighWaterPollMs(p30, T0, 99, cards, false, false), 30000);   // 30s 真生效（变异：地板回 60000 必红）
  assert.equal(Q.autoHighWaterPollMs(bw(45), T0, 99, cards, false, false), 45000);
  assert.equal(Q.autoHighWaterPollMs(cfg, T0, 99, cards, false, false), 60000);    // 默认值仍 60s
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

function makeAutoClient({ cfgObj, quotaPercent = 98, cardMin = 90, useRes = USE_OK, useStatus = 200, recheckPercent = null, quotaGate = true, useFailFirst = false, onUpdate = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-auto-reset-"));
  const writeCfg = (obj) => {
    const doc = { auto_reset_card: obj, other_key: 1, pad: ".".repeat(JSON.stringify(obj).length % 7) };   // pad 在 JSON 内部：长度必变且仍可解析
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(doc, null, 1));
  };
  if (cfgObj) writeCfg(cfgObj);
  const clock = { t: T0 };
  const calls = [];
  const state = { quotaPercent, cardMin, usedSec: null, recheckPercent, quotaCalls: 0, useCalls: 0, credsSwapped: false, swapCredsAtQuotaCall: 0 };
  const credsObj = {   // 单例：密文稳定（随机 IV 若每次重建，凭据指纹逐次漂移，reset 结算恒早退）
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
    runtimeDir: dir,
    ...(onUpdate ? { onUpdate: () => onUpdate(client) } : {}),   // 推帧探针：收到的就是推给渲染端的那一帧
    fetchImpl: (url, init) => {
      if (url.indexOf("/api/biz/subscription/list") >= 0) return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ success: true, data: [] }) });
      if (url.indexOf("/api/monitor/usage/quota/limit") >= 0) {
        const nth = ++state.quotaCalls;
        if (state.swapCredsAtQuotaCall === nth) state.credsSwapped = true;   // 复核腿上换密文：POST 前凭据指纹复验命中
        const first = nth === 1;
        calls.push({ kind: "quota", url });
        const pct = !first && state.recheckPercent != null ? state.recheckPercent : state.quotaPercent;
        return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => quotaBody(pct, T0 + 3 * HOUR) });
      }
      if (url.indexOf("/api/v1/coding-plan/reset/status") >= 0) {
        calls.push({ kind: "status", url });
        return Promise.resolve({ status: 200, headers: { get: () => null }, text: async () => resetStatusBody(state.cardMin, state.usedSec) });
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
  const okE = log.filter((e) => e.k === "ok").pop();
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
  const h = makeAutoClient({ cfgObj: { enabled: true, min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 0, cooldown_min: 10, high_water_poll_sec: 60 } });
  h.client.tick();
  assert.ok(await waitFor(() => h.client.view().autoReset && h.client.view().autoReset.configError === "threshold invalid"),
    "损坏应体现在视图（而非停在旧帧显待命中）");
  const v = h.client.view().autoReset;
  assert.equal(v.cfg.max_card_expire_min, 0, "回显原始值 0，而非钳位后的 1——用户一眼看出错在哪");
  assert.equal(v.cfg.min_used_percent, 98, "其余合法键原样回显");
  assert.equal(v.lastDecision.reason, "config_error", "以配置损坏暂停");
  assert.equal(v.enabled, true, "开关状态照常下发（损坏不等于关闭）");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0, "损坏期间绝不发核销");
  // 修好配置：视图恢复健康、回显归一值
  h.writeCfg({ enabled: true, min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 90, cooldown_min: 10, high_water_poll_sec: 60 });
  h.client.tick();
  assert.ok(await waitFor(() => !h.client.view().autoReset.configError), "修好配置后应恢复");
  assert.equal(h.client.view().autoReset.cfg.max_card_expire_min, 90);
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("auto-reset v621: config broken mid-run halts an otherwise-armed setup", async () => {
  // 高水位提频：已用 98% + 有近到期卡 → bigmodel 源 nextAt 被提到 60s；拨钟 61s 即可触发一次新结算让判定重跑
  //（不拨钟则源仍在缓存期，改配置后判定根本不跑——用例会因「本来就不会核销」而假绿，已用对照组证伪过一次）
  const h = makeAutoClient({ cfgObj: { enabled: true, max_card_expire_min: 90 } });
  h.client.tick();
  // 运行中改成存量「不限」：三条件本会满足（98% / 卡剩 90 分在窗内），也必须停下
  h.writeCfg({ enabled: true, max_card_expire_min: 0 });
  for (let i = 0; i < 4; i++) {
    h.clock.t += 61 * 1000;
    h.client.tick();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(h.client.view().autoReset.configError, "threshold invalid", "损坏体现在视图");
  assert.equal(h.calls.filter((c) => c.kind === "use").length, 0, "多拍内恒不核销");
  // 对照：同一路径写回合法值 —— 必须真的核销，证明上面的 0 是「配置损坏拦下的」而非路径没走到
  const g = makeAutoClient({ cfgObj: { enabled: true, max_card_expire_min: 90 } });
  g.client.tick();
  g.writeCfg({ enabled: true, max_card_expire_min: 120 });   // 窗须 > 卡剩余（拨钟后约 86 分），否则恒 no_card_in_window——对照组自己就假绿
  for (let i = 0; i < 4; i++) {
    g.clock.t += 61 * 1000;
    g.client.tick();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(g.calls.filter((c) => c.kind === "use").length > 0, "CONTROL: 合法值下同路径应真的核销");
  assert.ok(await waitFor(() => g.client.view().autoReset.lastResult && g.client.view().autoReset.lastResult.ok === true));
  fs.rmSync(h.dir, { recursive: true, force: true });
  fs.rmSync(g.dir, { recursive: true, force: true });
});

/* ---------- v625：已移除的 dry_run fail-closed（specs/auto-reset-card.md §2） ----------
 * dry_run 自 v617 整键移除、引擎不再读取——此前存量 dry_run:true 被无视，以为还在试运行的用户会真实烧卡。
 * 锁四件事：①开关开着 + dry_run:true 体现在视图且绝不核销；②对照组证明同配置只是去掉 dry_run 就真的核销；
 * ③dry_run:false 不拦；④去掉该键（对应设置里点「保存」）即恢复并真的核销。 */
test("auto-reset v625: legacy dry_run:true fails closed, surfaces in the view, never fires; removing the key resumes", async () => {
  const base = { min_used_percent: 98, min_reset_remain_min: 120, max_card_expire_min: 120, cooldown_min: 10, high_water_poll_sec: 60 };   // 窗 120 > 卡剩余 90：三条本来都满足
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
