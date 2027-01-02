"use strict";
/* FIXOBS（R2 稳定性专项 W3 回归轮）R1：Obsidian 启用/试运行被 cover 门控拦死——设置面板开着点
 * 「启用」必 8s 超时 init_failed（真机：sceneReason=covered 不出首帧，health.failed 记
 * init_failed×4；面板关闭即过）。规格 §9.1 勘误① 与 #30①：首帧前任何实例（试用与实载）把
 * covered／modal 读作 false——面板本身就在网关遮挡清单里，不豁免则永远没有首帧；试用实例转正前
 * 继续忽略（隐藏图层里不停帧，promote 后恢复读遮挡）；hidden（visibilityState）不是遮挡，任何
 * 阶段都不豁免；首帧后实载实例恢复读遮挡（面板未关则下一拍挂起）。
 * 既有守卫 tests/theme-pack-first-frame-gate.test.cjs 只接了 snowtale 会话层（07-document.js 的
 * readGate 改写）；obsidian 的 20-scene-host.js 在 syncScene 里直接读网关，本文件把同一条规格
 * 钉在 obsidian 场景宿主上。断言纪律：actual/expected 一律数字／字符串／布尔，绝不含 DOM 节点。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fx = require("./helpers/obsidian-hidden-fixture.cjs");

const { loadObsidianSandbox, buildStage, activate, mountLive } = fx;

/* 网关遮挡开关：包住真实 zuThemeReadWorkspaceGate，把 verified 工作区的 covered/modal 按钮位翻转。
 * 默认「面板开着」（covered=true）——即真机缺陷现场。 */
function coverSwitch(ctx) {
  const real = ctx.zuThemeReadWorkspaceGate;
  const state = { covered: true };
  ctx.zuThemeReadWorkspaceGate = function (doc, win, mobile, busy) {
    const g = real(doc, win, mobile, busy);
    if (!g || !g.verified) return g;
    return Object.assign({}, g, { covered: state.covered, modal: state.covered });
  };
  return state;
}
const firstFramesOf = (posted) => posted.filter((m) => m.type === "firstFrame");

test("firstFrame①: 实载（live）＋面板遮挡——首帧必须照常发出（#30①：回滚/实载重载不关面板场景）", () => {
  const { ctx, doc } = loadObsidianSandbox({});
  buildStage(doc);
  const state = coverSwitch(ctx);
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  mountLive(ctx, api, inst, nonce, {}, "live");
  const frames = firstFramesOf(posted);
  assert.equal(frames.length, 1, "covered 下 mount 照常出首帧（基线在这里 8s 超时 init_failed）");
  assert.equal(frames[0].width, 1200, "首帧尺寸来自真实工作区矩形（非 {0,0} 占位帧）");
  assert.equal(frames[0].height, 800, "首帧尺寸来自真实工作区矩形（非 {0,0} 占位帧）");
  assert.equal(api.status().phase, "ready", "首帧后诊断相位 ready（首帧消息本身即 Core 的取件信号）");
  assert.equal(state.covered, true, "自证：全程面板遮挡在场");
  api.dispose();
});

test("firstFrame②: 试用（trial）＋面板遮挡——首帧照常（勘误①：应用按钮就在面板里）", () => {
  const { ctx, doc } = loadObsidianSandbox({});
  buildStage(doc);
  coverSwitch(ctx);
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  mountLive(ctx, api, inst, nonce, {}, "trial");
  const frames = firstFramesOf(posted);
  assert.equal(frames.length, 1, "试用实例 covered 下照常出首帧");
  assert.equal(frames[0].width, 1200);
  assert.equal(api.status().phase, "ready", "试用首帧后诊断相位 ready（Core 以首帧回 theme-ready）");
  api.dispose();
});

test("firstFrame③: 首帧后实载实例恢复读遮挡——面板未关下一拍挂起，撤走即恢复（#30① 后半句）", () => {
  const { ctx, doc, clock } = loadObsidianSandbox({});
  buildStage(doc);
  const state = coverSwitch(ctx);
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  mountLive(ctx, api, inst, nonce, {}, "live");
  assert.equal(firstFramesOf(posted).length, 1, "首帧先出（豁免只在首帧前）");
  const f0 = api.status().frames;
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > f0, "首帧后遮挡尚未生效拍：动画照常（正对照）");

  /* 下一拍（env 驱动 syncScene）：covered 开始计数——挂起 */
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: false, mobile: false, panelOpen: true });
  const f1 = api.status().frames;
  clock.pumpFrames(4, 16);
  assert.equal(api.status().frames, f1, "首帧后 covered 挂起：零帧推进（不得因豁免常开而漏挂起）");

  /* 面板关上：遮挡撤走，invalidate 重验后恢复 */
  state.covered = false;
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "invalidate" });
  const f2 = api.status().frames;
  clock.pumpFrames(4, 16);
  assert.ok(api.status().frames > f2, "遮挡撤走后恢复推进");
  api.dispose();
});

test("firstFrame④: 试用转正（promote）后恢复读遮挡——面板未关下一拍挂起（勘误①：豁免到转正为止）", () => {
  const { ctx, doc, clock } = loadObsidianSandbox({});
  buildStage(doc);
  coverSwitch(ctx);
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  mountLive(ctx, api, inst, nonce, {}, "trial");
  assert.equal(firstFramesOf(posted).length, 1, "试用首帧照常");
  const f0 = api.status().frames;
  clock.pumpFrames(3, 16);
  assert.ok(api.status().frames > f0, "转正前隐藏图层里不停帧（勘误①）");

  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "promote" });
  api.receive({ __raxTheme: nonce, dir: "host", instance: inst, type: "env", busy: false, mobile: false, panelOpen: true });
  const f1 = api.status().frames;
  clock.pumpFrames(4, 16);
  assert.equal(api.status().frames, f1, "promote 后 covered 恢复计数：面板未关下一拍挂起");
  api.dispose();
});

test("firstFrame⑤: hidden（visibilityState）不是遮挡——首帧前也不豁免；回前台后首帧照常补上", () => {
  const { ctx, doc } = loadObsidianSandbox({});
  buildStage(doc);
  coverSwitch(ctx); /* covered=true 全程在场：hidden 判定不得被遮挡豁免连带放行 */
  const posted = [];
  const { api, inst, nonce } = activate(ctx, posted);
  doc.visibilityState = "hidden";
  mountLive(ctx, api, inst, nonce, {}, "live");
  assert.equal(firstFramesOf(posted).length, 0, "隐藏中 mount 不出首帧（hidden 不在豁免范围）");

  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
  const frames = firstFramesOf(posted);
  assert.equal(frames.length, 1, "回前台后首帧照常（covered 豁免只服务首帧前）");
  assert.equal(frames[0].width, 1200, "回前台首帧尺寸来自真实工作区矩形");
  api.dispose();
});
