"use strict";
/* Theme 2.1 W2（IF-v1.1 §C，A02 Core 独占）：policy 低频策略仲裁（静态分配）。钉住：
 * - zuThemePolicyPref() 顶层接入点（A08 定义；缺席按 { mode:"auto", link:true }）。
 * - level 静态分配：mode 基线 quality 0／eco 2／focus 2／static 3／auto 闲 0，envBusy 至少 +1（busy）；
 *   文档隐藏 →3（hidden）；可见失焦 →至少 2（focus）；reason 取最严格项（同级 hidden>focus>user>busy）。
 * - 只在变化时发（用户切换立即发）；协商出 caps.policy 后立即发一次当前值；零能力实例不收。
 * - policyChanged() 与 window storage（zusage3.themePolicy／zusage3.themeLink）触发重算；
 *   visibilitychange／blur／focus 与 workChanged（忙边沿）同触发。
 * - status().policy 记 { mode, level, reason }（按任务书「每次改变记」——首次改变前无键，旧契约 status 形状不变）。
 * - 压力自适应 W2 不启用：无可靠全局耗时来源，且合同禁止为自适应常开诊断 IPC（报告里说明）。
 * 夹具与 tests/theme-link-arbiter.test.cjs 同型（可拨钟世界＋vm 分片），独立成文。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const CTX_FILES = ["05-theme-client.js", "05-theme-stats.js", "05-theme-session.js"];
const threePack = require("./helpers/theme-three-pack.cjs");   /* X20 集成用例（真实会话喂伪造 getBattery） */

function docWith(ids, revision) {
  const V = { frostrink: "1.2.2", snowtale: "1.5.17", obsidian: "1.0.7" }, locks = {};
  for (const id of ids) locks[id] = { themeId: id, version: V[id], digest: "dg-" + id };
  return { schemaVersion: 3, revision, activeThemeIds: ids.slice(), locks, previousLocks: {}, runtime: { quality: "adaptive" }, settings: {} };
}
function clientStub(doc) {
  const api = { requests: [], subs: [], evtSubs: [], current: doc };
  api.snapshot = () => api.current && JSON.parse(JSON.stringify(api.current));
  api.subscribe = (fn) => { api.subs.push(fn); return () => { const i = api.subs.indexOf(fn); if (i >= 0) api.subs.splice(i, 1); }; };
  api.onEvent = (fn) => { api.evtSubs.push(fn); return () => { const i = api.evtSubs.indexOf(fn); if (i >= 0) api.evtSubs.splice(i, 1); }; };
  api.publish = (next) => { api.current = next; api.subs.slice().forEach((fn) => fn()); };
  api.request = (action, payload, done) => { api.requests.push({ action, payload, done }); return "r" + api.requests.length; };
  api.lang = () => "zh";
  api.tokens = () => ({ scene: {}, color: {} });
  api.loadError = () => null;
  return api;
}
function mkEl(tag) {
  const node = { tagName: tag || "div", attrs: {}, children: [], style: { cssText: "" } };
  node.setAttribute = (k, v) => { node.attrs[k] = String(v); };
  node.getAttribute = (k) => (Object.hasOwn(node.attrs, k) ? node.attrs[k] : null);
  node.hasAttribute = (k) => Object.hasOwn(node.attrs, k);
  node.removeAttribute = (k) => { delete node.attrs[k]; };
  node.appendChild = (c) => { node.children.push(c); return c; };
  node.remove = () => {};
  return node;
}
function makeWorld() {
  const world = { posted: [], messageHandler: null, listeners: new Map(), now: 0, timers: new Map(), tseq: 0, focused: true };
  world.document = {
    visibilityState: "visible", hidden: false,
    hasFocus: () => world.focused,
    documentElement: mkEl(), body: mkEl(), createElement: () => mkEl(),
    addEventListener: (name, fn) => world.listeners.set(name, fn),
    removeEventListener: (name) => world.listeners.delete(name),
  };
  world.document.body.isConnected = true;
  world.window = {
    addEventListener(name, fn) { if (name === "message") world.messageHandler = fn; world.listeners.set(name, fn); },
    removeEventListener(name) { if (name === "message") world.messageHandler = null; world.listeners.delete(name); },
    postMessage(msg) { world.posted.push(JSON.parse(JSON.stringify(msg))); },
    setTimeout(fn, ms) { const id = ++world.tseq; world.timers.set(id, { fn, at: world.now + (ms || 0) }); return id; },
    clearTimeout(id) { world.timers.delete(id); },
  };
  world.fire = (name, ev) => { const fn = world.listeners.get(name); if (fn) fn(Object.assign({ type: name }, ev || {})); return !!fn; };
  world.receive = (data, source) => {
    if (!world.messageHandler) throw new Error("session did not register a message listener");
    world.messageHandler({ source: source === undefined ? world.window : source, data });
  };
  return world;
}
function makeHarness(opts) {
  opts = opts || {};
  const ctx = vm.createContext(Object.assign({ setTimeout, clearTimeout }, opts.sandbox));
  for (const name of CTX_FILES) vm.runInContext(fs.readFileSync(path.join(ROOT, "src/overlay", name), "utf8"), ctx, { filename: name });
  const world = makeWorld();
  const client = clientStub(docWith([], 0));
  const pref = Object.assign({ mode: "auto", link: true }, opts.pref || {});
  if (opts.noPref !== true) ctx.zuThemePolicyPref = () => pref;
  ctx.zuThemeEnvAcquire = () => ({ ok: true, token: { owner: "theme" } });
  ctx.zuThemeEnvRelease = () => true;
  /* X20：会话构造时即惰性探测 navigator.getBattery()（win.navigator 路径），必须在建会话前就位。 */
  if (opts.navigator) world.window.navigator = opts.navigator;
  else if (opts.battery) world.window.navigator = { getBattery: () => Promise.resolve(opts.battery) };
  const raw = ctx.zuThemeCreateSession({
    client, document: world.document, window: world.window, generation: 1, now: () => world.now,
    statistics: { record() {}, query(c, done) { done({ ok: true, today: {}, total: {} }); } },
  });
  return { ctx, client, world, pref, raw,
    session: { status: () => JSON.parse(JSON.stringify(raw.status())), drops: () => JSON.parse(JSON.stringify(raw.drops())), policyChanged: () => raw.policyChanged(), workChanged: raw.workChanged, dispose: raw.dispose } };
}
const R = { id: "4".repeat(32), nonce: "d".repeat(32) };   /* obsidian 载体实例 */
const S = { id: "3".repeat(32), nonce: "c".repeat(32) };   /* snowtale 载体实例（第二实例用） */
const IDS = { obsidian: R, snowtale: S };
let mountRev = 0;
function mount(h, themes) {
  mountRev += 1;
  h.client.publish(docWith(themes, mountRev));
  for (const req of h.client.requests) {
    if (req.action !== "theme-load" || req.done === null) continue;
    const t = req.payload.themeId, r = IDS[t];
    assert.ok(r, "夹具表里有该主题: " + t);
    req.done({ ok: true, instance: r.id, nonce: r.nonce, lockDigest: "dg-" + t, version: "1.0.0" });
    req.done = null;
  }
}
const readyOf = (h, id, caps) => h.world.receive(Object.assign({ __raxTheme: id.nonce, dir: "pkg", instance: id.id, type: "ready", hostApi: 1, version: "1.0.0" }, caps ? { caps } : {}));
const policyTo = (h) => h.world.posted.filter((m) => m.type === "policy" && m.instance === R.id);
/* X20 低电量夹具：伪 BatteryManager（level/charging 可编程、事件手动 fire、remove 有账可查）。 */
function makeBattery(level, charging) {
  const ls = new Map();
  const b = {
    level, charging, removed: [],
    addEventListener(n, f) { if (!ls.has(n)) ls.set(n, []); ls.get(n).push(f); },
    removeEventListener(n, f) { b.removed.push(n); const l = ls.get(n); if (l) { const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); } },
    fire(n) { for (const f of (ls.get(n) || []).slice()) f(); },
    count(n) { return (ls.get(n) || []).length; },
  };
  return b;
}
const flushBat = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };   /* 放行 getBattery 的 Promise 链 */

test("ZU_THEME_CAPS 含 policy:1；zuThemePolicyPref 缺席按 { mode:'auto', link:true }（默认档位零变化零发送）", () => {
  const h = makeHarness({ noPref: true });
  assert.deepEqual(JSON.parse(JSON.stringify(h.ctx.ZU_THEME_CAPS)), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 });
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1, "协商出 caps.policy 立即发一次当前值");
  assert.deepEqual(policyTo(h)[0], { __raxTheme: R.nonce, dir: "host", instance: R.id, type: "policy", version: 1, generation: 1, seq: 1, mode: "auto", level: 0, reason: "user" }, "缺省接入点：auto／0／user，键集精确");
  assert.equal(h.session.status().policy, undefined, "无变化不记 status().policy（旧契约 status 形状不变）");
  h.session.dispose();
});

test("level 静态分配真值表：五档×忙闲＋隐藏＋失焦；reason 取最严格项", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1, "ready 时发一次当前值");
  /* 暖场：先离开启动默认档，保证真值表第一行（auto/0/user）本身就是一次「变化」，status().policy 有账可查 */
  h.pref.mode = "quality";
  h.session.policyChanged();
  assert.equal(policyTo(h).length, 2);
  /* [mode, busy, focusState, hidden] → [level, reason]；focusState: "focus"|"blur"。
   * 驱动顺序：先 workChanged（忙边沿沿新输入重算）再 policyChanged（兜剩余变化），每行至多一次发布。 */
  const ROWS = [
    ["auto", false, "focus", false, 0, "user"],
    ["quality", false, "focus", false, 0, "user"],
    ["eco", false, "focus", false, 2, "user"],
    ["focus", false, "focus", false, 2, "user"],
    ["static", false, "focus", false, 3, "user"],
    ["auto", true, "focus", false, 1, "busy"],
    ["quality", true, "focus", false, 1, "busy"],
    ["eco", true, "focus", false, 3, "busy"],
    ["focus", true, "focus", false, 3, "busy"],
    ["static", true, "focus", false, 3, "user", "同级取 user（用户档平级优先于 busy）"],
    ["auto", false, "blur", false, 2, "focus"],
    ["quality", true, "blur", false, 2, "focus"],
    ["eco", false, "blur", false, 2, "focus"],
    ["auto", true, "blur", false, 2, "focus"],
    ["auto", false, "focus", true, 3, "hidden"],
    ["static", true, "focus", true, 3, "hidden"],
    ["eco", true, "blur", true, 3, "hidden"],
  ];
  let prev = { mode: "quality", level: 0, reason: "user", frames: 2 };   /* 暖场后的当前值 */
  for (const [mode, busy, focusState, hidden, level, reason, note] of ROWS) {
    h.pref.mode = mode;
    h.world.focused = focusState === "focus";
    h.world.document.visibilityState = hidden ? "hidden" : "visible";
    h.world.document.hidden = hidden === true;
    h.session.workChanged(busy);
    h.session.policyChanged();
    const p = h.session.status().policy;
    assert.deepEqual(p, { mode, level, reason }, (note || "") + " " + [mode, busy ? "busy" : "idle", focusState, hidden ? "hidden" : "visible"].join("/"));
    const frames = policyTo(h);
    const same = prev.mode === mode && prev.level === level && prev.reason === reason;
    assert.equal(frames.length, prev.frames + (same ? 0 : 1), same ? "真值不变不重发" : "变化立即发一帧");
    const f = frames[frames.length - 1];
    assert.deepEqual({ mode: f.mode, level: f.level, reason: f.reason }, { mode, level, reason }, "帧载荷与 status().policy 一致");
    assert.equal(f.seq, frames.length, "seq 按目标单调");
    prev = { mode, level, reason, frames: frames.length };
  }
  /* busy 撤销：workChanged 闲边沿本身触发重算，回落 auto 闲时 0／user */
  h.pref.mode = "auto";
  h.world.focused = true;
  h.world.document.hidden = false;
  h.world.document.visibilityState = "visible";
  h.session.workChanged(false);
  const frames = policyTo(h);
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 0, reason: "user" });
  assert.equal(frames.length, prev.frames + 1, "闲边沿发布一帧");
  assert.equal(frames[frames.length - 1].reason, "user");
  h.session.dispose();
});

test("只在变化时发；policyChanged() 重复调用同态零帧；用户切换立即发（不等定时器）", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1);
  h.session.policyChanged();
  h.session.policyChanged();
  assert.equal(policyTo(h).length, 1, "同态重算不发");
  h.pref.mode = "eco";
  h.session.policyChanged();
  assert.equal(policyTo(h).length, 2, "用户切换立即发");
  assert.equal(policyTo(h)[1].mode, "eco");
  assert.equal(h.world.timers.size, 0, "发布不依赖定时器");
  h.session.dispose();
});

test("storage 事件重算：zusage3.themePolicy／zusage3.themeLink 触发，无关键不触发；多窗口同步语义", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1);
  h.pref.mode = "quality";
  assert.equal(h.world.fire("storage", { key: "unrelated.key" }), true, "storage 监听在位");
  assert.equal(policyTo(h).length, 1, "无关键不重算");
  assert.equal(h.world.fire("storage", { key: "zusage3.themeLink" }), true, "link 键同样触发重算入口");
  assert.equal(policyTo(h).length, 2, "zusage3.themeLink 触发 policy 重算并发布");
  assert.equal(policyTo(h)[1].mode, "quality");
  h.pref.mode = "static";
  assert.equal(h.world.fire("storage", { key: "zusage3.themePolicy" }), true);
  assert.equal(policyTo(h).length, 3, "zusage3.themePolicy 触发重算");
  assert.equal(policyTo(h)[2].mode, "static");
  assert.equal(policyTo(h)[2].level, 3);
  h.session.dispose();
});

test("零能力实例不收 policy；后协商实例只拿当前值（不重放历史）", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  readyOf(h, R, null);   /* 无 caps：零能力 */
  h.pref.mode = "eco";
  h.session.policyChanged();
  h.session.workChanged(true);
  assert.equal(policyTo(h).length, 0, "无 caps.policy 不收");
  assert.equal(h.world.posted.some((m) => m.type === "policy"), false);
  h.session.workChanged(false);   /* 撤忙：当前值回到 eco 基线（仍无能力实例，零帧） */
  /* 重复 ready 幂等：已协商为零能力的实例再来带 caps 的 ready 不会重新协商——
   * 后协商实例走新挂载（snowtale），协商出 caps.policy 后只拿当前值一帧。 */
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 0, "重复 ready 不重新协商（幂等）");
  mount(h, ["obsidian", "snowtale"]);
  readyOf(h, S, { policy: 1 });
  const frames = h.world.posted.filter((m) => m.type === "policy" && m.instance === S.id);
  assert.equal(frames.length, 1, "协商后只发一次当前值");
  assert.equal(frames[0].mode, "eco");
  assert.equal(frames[0].level, 2, "eco 基线 2");
  assert.equal(frames[0].reason, "user");
  assert.equal(frames[0].seq, 1);
  assert.equal(policyTo(h).length, 0, "零能力的 obsidian 全程零 policy 帧");
  h.session.dispose();
});

test("可见性监听：visibilitychange／blur／focus 重算并只在变化时发；dispose 拆监听", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1);
  h.world.document.visibilityState = "hidden";
  h.world.document.hidden = true;
  assert.equal(h.world.fire("visibilitychange"), true, "document visibilitychange 监听在位");
  assert.equal(policyTo(h).length, 2, "隐藏 → level 3");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 3, reason: "hidden" });
  h.world.document.visibilityState = "visible";
  h.world.document.hidden = false;
  h.world.fire("visibilitychange");
  assert.equal(policyTo(h).length, 3, "恢复可见回落");
  h.world.focused = false;
  assert.equal(h.world.fire("blur"), true, "window blur 监听在位");
  assert.equal(policyTo(h).length, 4, "失焦 → 至少 2 focus");
  assert.equal(policyTo(h)[3].reason, "focus");
  h.world.focused = true;
  h.world.fire("focus");
  assert.equal(policyTo(h).length, 5, "回焦恢复");
  h.session.dispose();
  assert.equal(h.world.fire("visibilitychange"), false, "dispose 拆掉 visibilitychange 监听");
  assert.equal(h.world.fire("blur"), false, "dispose 拆掉 blur 监听");
  assert.equal(h.world.fire("storage", { key: "zusage3.themePolicy" }), false, "dispose 拆掉 storage 监听");
  const n = policyTo(h).length;
  h.session.policyChanged();
  assert.equal(policyTo(h).length, n, "dispose 后重算为空操作");
});

test("status().policy 按变化记账：首次改变前无键（既有 status 形状不变），改变后为 { mode, level, reason }", () => {
  const h = makeHarness();
  mount(h, ["obsidian"]);
  const st0 = h.session.status();
  assert.equal(st0.policy, undefined, "未变化：无 policy 键（保护旧契约整对象 deepEqual 的既有套件）");
  readyOf(h, R, { policy: 1 });
  h.pref.mode = "focus";
  h.session.policyChanged();
  assert.deepEqual(h.session.status().policy, { mode: "focus", level: 2, reason: "user" });
  h.session.dispose();
});

test("X20 低电量真值表加行：auto/quality → 2/battery；static → 3/user（用户更严）；充电中与 >20% 不产生；低电量＋失焦 → 2/battery（高于 focus）；低电量＋隐藏 → 3/hidden", async () => {
  const b = makeBattery(0.15, false);
  const h = makeHarness({ battery: b });
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  assert.equal(policyTo(h).length, 1, "ready 即发当前值（探测尚未 resolve：仍是 auto/0/user）");
  assert.deepEqual({ mode: policyTo(h)[0].mode, level: policyTo(h)[0].level, reason: policyTo(h)[0].reason }, { mode: "auto", level: 0, reason: "user" });
  await flushBat();
  assert.equal(policyTo(h).length, 2, "BatteryManager 到位后低电量生效一帧");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 2, reason: "battery" });
  h.pref.mode = "quality";
  h.session.policyChanged();
  assert.deepEqual(h.session.status().policy, { mode: "quality", level: 2, reason: "battery" }, "quality＋低电量 → 2/battery");
  h.pref.mode = "static";
  h.session.policyChanged();
  assert.deepEqual(h.session.status().policy, { mode: "static", level: 3, reason: "user" }, "static＋低电量 → 3/user（用户档更严，纯靠 level 让 user 胜出）");
  h.pref.mode = "auto";
  h.session.policyChanged();
  b.charging = true;
  b.fire("chargingchange");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 0, reason: "user" }, "充电中不产生 battery 候选");
  b.charging = false;
  b.fire("chargingchange");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 2, reason: "battery" }, "拔电回到低电量");
  b.level = 0.21;
  b.fire("levelchange");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 0, reason: "user" }, "21% 未充电不产生 battery 候选");
  b.level = 0.15;
  b.fire("levelchange");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 2, reason: "battery" }, "回到 15% 恢复低电量档");
  h.world.focused = false;
  h.world.fire("blur");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 2, reason: "battery" }, "低电量＋失焦 → 2/battery（battery 高于 focus）");
  h.world.document.hidden = true;
  h.world.document.visibilityState = "hidden";
  h.world.fire("visibilitychange");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 3, reason: "hidden" }, "低电量＋隐藏 → 3/hidden（hidden 最严）");
  h.session.dispose();
});

test("X20 电池事件：仅在状态实际变化时重算（同态重复事件零帧）；dispose 对两种事件各调一次 removeEventListener，此后事件不触发任何发送", async () => {
  const b = makeBattery(0.15, false);
  const h = makeHarness({ battery: b });
  mount(h, ["obsidian"]);
  readyOf(h, R, { policy: 1 });
  await flushBat();
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 2, reason: "battery" });
  const n0 = policyTo(h).length;
  b.fire("levelchange");
  b.fire("chargingchange");
  assert.equal(policyTo(h).length, n0, "同态重复事件零帧（只在变化时发）");
  b.level = 0.9;
  b.fire("levelchange");
  assert.equal(policyTo(h).length, n0 + 1, "状态实际变化触发一次重算并发帧");
  assert.deepEqual(h.session.status().policy, { mode: "auto", level: 0, reason: "user" }, "脱离低电量回落");
  b.fire("levelchange");
  assert.equal(policyTo(h).length, n0 + 1, "同值事件再不触发");
  assert.equal(b.count("levelchange"), 1, "levelchange 监听在位");
  assert.equal(b.count("chargingchange"), 1, "chargingchange 监听在位");
  h.session.dispose();
  assert.deepEqual(b.removed.slice().sort(), ["chargingchange", "levelchange"], "dispose 对两种事件各调用一次 removeEventListener");
  assert.equal(b.count("levelchange"), 0, "levelchange 监听已拆");
  assert.equal(b.count("chargingchange"), 0, "chargingchange 监听已拆");
  b.level = 0.05;
  b.fire("levelchange");
  b.fire("chargingchange");
  assert.equal(policyTo(h).length, n0 + 1, "dispose 后事件不触发任何发送");
});

test("X20 缺省环境：getBattery 不存在行为不变；getBattery 抛错／Promise 拒绝／resolve 形状不对 → 静默、策略不变", async () => {
  /* 无 navigator（既有夹具默认环境）：策略照常，补一行显式账 */
  const h0 = makeHarness();
  mount(h0, ["obsidian"]);
  readyOf(h0, R, { policy: 1 });
  h0.pref.mode = "eco";
  h0.session.policyChanged();
  assert.deepEqual(h0.session.status().policy, { mode: "eco", level: 2, reason: "user" }, "无电池输入时行为与既有真值表一致");
  h0.session.dispose();
  /* getBattery 同步抛错：不冒泡、策略照常 */
  const h1 = makeHarness({ navigator: { getBattery() { throw new Error("battery api broken"); } } });
  mount(h1, ["obsidian"]);
  readyOf(h1, R, { policy: 1 });
  h1.session.workChanged(true);
  assert.deepEqual(h1.session.status().policy, { mode: "auto", level: 1, reason: "busy" }, "getBattery 抛错被吞、忙档照常");
  await flushBat();
  h1.session.workChanged(false);
  assert.deepEqual(h1.session.status().policy, { mode: "auto", level: 0, reason: "user" }, "抛错后仍无 battery 候选");
  h1.session.dispose();
  /* Promise 拒绝：静默（session 的 onRejected 兜住，不产生 unhandled rejection） */
  const h2 = makeHarness({ navigator: { getBattery: () => Promise.reject(new Error("denied")) } });
  mount(h2, ["obsidian"]);
  readyOf(h2, R, { policy: 1 });
  await flushBat();
  h2.pref.mode = "eco";
  h2.session.policyChanged();
  assert.deepEqual(h2.session.status().policy, { mode: "eco", level: 2, reason: "user" }, "拒绝后策略不受影响");
  h2.session.dispose();
  /* resolve 形状不对（null／缺 addEventListener 的对象）：静默、不产生 battery 候选 */
  for (const bad of [null, {}, { level: 0.1, charging: false }]) {
    const h = makeHarness({ navigator: { getBattery: () => Promise.resolve(bad) } });
    mount(h, ["obsidian"]);
    readyOf(h, R, { policy: 1 });
    await flushBat();
    h.pref.mode = "quality";
    h.session.policyChanged();
    assert.deepEqual(h.session.status().policy, { mode: "quality", level: 0, reason: "user" }, "形状不对（" + JSON.stringify(bad) + "）静默、策略不变");
    h.session.dispose();
  }
});

test("X20 三包集成：低电量经真实会话下发 policy 2/battery——caps.policy 的 snowtale/obsidian 实到，frostrink 不声明该能力零帧", async () => {
  const b = makeBattery(0.15, false);
  const w = threePack.createThreePackWorld({ battery: b });
  await w.mountLiveInOrder(["snowtale", "frostrink", "obsidian"]);
  await w.waitAllReady();
  await flushBat();   /* 会话构造时已惰性探测：Promise 在挂载期间的 pump 里 resolve，低电量生效 */
  assert.deepEqual(w.status().policy, { mode: "auto", level: 2, reason: "battery" }, "Core 侧低电量档已生效并记账");
  /* 包内 generation 从 mount 帧才学习：ready 协商即发的 policy 帧先于 mount 到达会被包按 generation
   * 纪律丢弃（既有协议行为）。挂载完成后用充电状态的真实变化驱动两次重算，变化帧（generation 1）
   * 才会被真包接受——这正是「低电量变化实时下发」的链路证据。 */
  b.charging = true;
  b.fire("chargingchange");
  assert.deepEqual(w.status().policy, { mode: "auto", level: 0, reason: "user" }, "插电回落");
  b.charging = false;
  b.fire("chargingchange");
  assert.deepEqual(w.status().policy, { mode: "auto", level: 2, reason: "battery" }, "拔电回低电量");
  for (const id of ["snowtale", "obsidian"]) {
    const rec = w.instanceOfTheme(id, "live");
    const frames = w.hostFrames(rec.instance, "policy");
    assert.ok(frames.length >= 3, id + " 收到协商帧与两次变化帧");
    const f = frames[frames.length - 1];
    assert.deepEqual({ mode: f.mode, level: f.level, reason: f.reason }, { mode: "auto", level: 2, reason: "battery" }, id + " 实到 2/battery");
  }
  {
    const rec = w.instanceOfTheme("frostrink", "live");
    assert.equal(w.hostFrames(rec.instance, "policy").length, 0, "frostrink 不声明 caps.policy 不收 policy 帧");
  }
  /* 包内消费：obsidian 的 effPolicyLevel 每 120ms 步进一级（夹具 fireTimer 无时间语义，扫一段 id 放行）；
   * snowtale 的 diag policyLevel 是包内模拟层实到档（受模拟时钟节奏约束），钉 setPolicy 的 reason 落账。 */
  for (let sweep = 0; sweep < 6; sweep++) {
    for (let id = 1; id <= 400; id++) w.dom.win.fireTimer(id);
    const row = w.diagRow(w.instanceOfTheme("obsidian", "live").instance);
    if (row && row.policyLevel >= 2) break;
  }
  {
    const row = w.diagRow(w.instanceOfTheme("obsidian", "live").instance);
    assert.ok(row && row.policyLevel >= 2 && row.policyReason === "battery", "obsidian 包内档位步进到 ≥2 且 reason=battery");
  }
  {
    const row = w.diagRow(w.instanceOfTheme("snowtale", "live").instance);
    assert.ok(row && row.policyReason === "battery", "snowtale setPolicy 落账（diag policyReason=battery）");
  }
  w.disposeSession();
});
