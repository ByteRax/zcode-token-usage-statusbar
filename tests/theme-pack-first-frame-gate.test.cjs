"use strict";
/* 07-document.js 的遮挡网关：首帧前任何实例都忽略遮挡（2026-12-17 隔离宿主 #30）。
 * 试用实例为出首帧忽略遮挡是 T02 主路径；实载实例（回滚／重载后 Core 直接按 live 载入）同理——
 * 回滚是在设置面板里点的，面板本身在网关的遮挡清单里，不忽略则实载实例永远等不到首帧，
 * Core 停在 loading，雪景要等用户关掉面板才回来。Core 在首帧前一直隐藏实载图层，这一帧用户看不见。
 * 这里只接网关的接线：其余协作件全部打桩，读的就是网关喂给 reader 的判定。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const DOC_PATH = path.join(ROOT, "src/theme-pack/snowtale/07-document.js");

function load(gateResult) {
  const ctx = vm.createContext({ console, L: (zh) => zh });   /* 包内文案函数（构建期随包注入） */
  vm.runInContext(fs.readFileSync(DOC_PATH, "utf8"), ctx, { filename: "07-document.js" });
  const captured = { readGate: null, providerOptions: null, gateCalls: 0 };
  Object.assign(ctx, {
    zuSnowSettingsContract: () => ({ validateSettings: () => true, validateSession: () => true, defaults: () => ({}) }),
    zuThemeReadWorkspaceGate: () => { captured.gateCalls++; return Object.assign({ verified: true, capabilities: ["dom", "canvas2d"], channels: ["foreground", "interaction"] }, gateResult); },
    zuThemeExternalState: () => "none",
    zuThemeCreateHostReader: (options) => { captured.readGate = options.readGate; return { isCurrent: () => true }; },
    zuThemeSnowProvider: (options) => { captured.providerOptions = options; return { manifest: { capabilities: ["scene"] } }; },
    zuThemeRegistry: () => ({ register: () => ({ ok: true }), freeze() {}, resolve: () => ({ ok: true }) }),
    zuThemeLeaseBroker: () => ({}),
    zuThemeRuntime: () => ({ status: () => ({ status: "disabled" }), park: () => true, reconcile: () => ({ ok: true }) }),
    zuThemeCreateCoordinator: () => ({ start: () => true, dispose() {} }),
    zuThemeCreateHostWatch: () => { throw new Error("createWatch is not reached in this fixture"); },
  });
  return { ctx, captured };
}

const covered = { covered: true, modal: true };
const connect = (ctx, options) => ctx.zuThemeConnectDocument(Object.assign({ document: {}, window: {}, generation: 3, post() {}, layer: {}, settings: {},
  runtime: { quality: "adaptive" }, res: null, env: null }, options));

test("实载实例（非试用）：首帧前网关忽略遮挡，首帧后恢复读遮挡（#30：回滚后不关面板场景也要回来）", () => {
  const { ctx, captured } = load(covered);
  let frames = 0;
  const session = connect(ctx, { inTrial: () => false, onFirstFrame: () => { frames++; } });
  assert.ok(session && typeof session.status === "function");
  const before = captured.readGate();
  assert.equal(before.verified, true, "网关照常读宿主");
  assert.equal(before.covered, false, "首帧前：遮挡不拦实载实例");
  assert.equal(before.modal, false, "首帧前：按遮挡算的 modal 一并放行");
  assert.equal(captured.gateCalls, 1, "忽略遮挡靠改写判定，不是跳过网关");
  assert.equal(typeof captured.providerOptions.onFirstFrame, "function", "首帧回调由会话包一层再交给场景");
  captured.providerOptions.onFirstFrame();
  assert.equal(frames, 1);
  const after = captured.readGate();
  assert.equal(after.verified, true);
  assert.equal(after.covered, true, "首帧后：实载实例照常读遮挡（面板没关下一拍即挂起）");
  assert.equal(after.modal, true);
  captured.providerOptions.onFirstFrame();
  assert.equal(captured.readGate().covered, true, "重复的首帧回调不改变判定");
});

test("试用实例：首帧前后都忽略遮挡（转正前 Core 让隐藏图层继续出帧，行为不变）", () => {
  const { ctx, captured } = load(covered);
  connect(ctx, { inTrial: () => true, onFirstFrame: () => {} });
  assert.equal(captured.readGate().covered, false);
  captured.providerOptions.onFirstFrame();
  const gate = captured.readGate();
  assert.equal(gate.covered, false);
  assert.equal(gate.modal, false);
});

test("没有遮挡时判定原样透出；会话关闭后网关一律 verified:false", () => {
  const { ctx, captured } = load({ covered: false, modal: false });
  const session = connect(ctx, { inTrial: () => false, onFirstFrame: () => {} });
  const clear = captured.readGate();
  assert.equal(clear.covered, false);
  assert.equal(clear.modal, false);
  assert.equal(clear.scope, undefined, "设置里没有 scope 时不凭空加字段");
  captured.providerOptions.onFirstFrame();
  session.dispose();
  assert.deepEqual(JSON.parse(JSON.stringify(captured.readGate())), { verified: false });
});

test("网关读不到宿主（verified:false）时不做任何改写", () => {
  const { ctx, captured } = load({ verified: false });
  connect(ctx, { inTrial: () => false });
  const gate = captured.readGate();
  assert.equal(gate.verified, false);
  assert.equal("covered" in gate, false);
});

test("实载首帧后立即重读一次遮挡：首帧回调让宿主监看失效一次（下一拍重读网关，面板开着即挂起）；试用不调，等 Core 的 promote", () => {
  function run(inTrial) {
    const { ctx, captured } = load(covered);
    const invalidations = [];
    ctx.zuThemeCreateCoordinator = (options) => { captured.createWatch = options.createWatch; return { start: () => true, dispose() {} }; };
    ctx.zuThemeCreateHostWatch = () => ({ start: () => true, invalidate: (reason, hard) => { invalidations.push([reason, hard]); }, dispose() {} });
    const root = { isConnected: true, parentElement: {} };
    const document = { querySelector: (selector) => selector === '[data-root-workspace-surface="interactive"]' ? root : null };
    const session = connect(ctx, { document, layer: { setAttribute() {} }, inTrial: () => inTrial, onFirstFrame: () => {} });
    return { captured, invalidations, session };
  }
  const live = run(false);
  const liveWatch = live.captured.createWatch({ onUnsafe() {}, onStopped() {} });
  assert.equal(liveWatch.start(), true, "挂上宿主监看");
  live.captured.providerOptions.onFirstFrame();
  assert.deepEqual(live.invalidations, [["external", false]], "实载首帧：监看失效一次");
  liveWatch.dispose();
  const trial = run(true);
  const trialWatch = trial.captured.createWatch({ onUnsafe() {}, onStopped() {} });
  trialWatch.start();
  trial.captured.providerOptions.onFirstFrame();
  assert.deepEqual(trial.invalidations, [], "试用首帧：不主动重读（转正时 Core 的 promote 负责恢复读遮挡）");
});
