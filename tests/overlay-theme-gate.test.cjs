"use strict";
/* 宿主几何网关 05a-host-gate.js 只属于 SnowTale 包；外部冲突探测 zuThemeExternalState
 * （05-theme-external.js）与 Core 共享：源码只此一份，既按名序进 overlay（面板用它禁用「应用」），
 * 也由构建器内联进包（§3.4 勘误）。除行为外还静态扫描：不出现插件闭包名与雪专属词汇；
 * 并看守归属——Core 分片不得回流网关、包源不得另存探测副本（常驻体积只计真正常驻的代码）。
 * 返回形状＝现网原形状（verified/mobile/covered/modal/viewKind/external/appearance/
 * reduceMotion/busy/capabilities/channels），包内 reader 与 registry.resolve 直接消费；
 * 唯一差异：能力清单泛化为 ["dom","canvas2d"]（+audio）。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const GATE_PATH = path.join(ROOT, "src/theme-pack/snowtale/05a-host-gate.js");
const EXTERNAL_PATH = path.join(ROOT, "src/overlay/05-theme-external.js");

function loadGate() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(EXTERNAL_PATH, "utf8"), ctx, { filename: "05-theme-external.js" });
  vm.runInContext(fs.readFileSync(GATE_PATH, "utf8"), ctx, { filename: "05a-host-gate.js" });
  return ctx;
}

/* 网关判定用的最小 DOM：visible() 走 checkVisibility＋getBoundingClientRect＋closest。 */
function node(tag, attrs, rect) {
  const full = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height });
  const self = {
    tagName: tag, isConnected: true, rect: full(rect || { x: 0, y: 0, width: 800, height: 600 }),
    attrs: attrs || {},
    hasAttribute: (name) => Object.hasOwn(self.attrs, name),
    getAttribute: (name) => (Object.hasOwn(self.attrs, name) ? self.attrs[name] : null),
    classList: { contains: (name) => String(self.attrs.class || "").split(/\s+/).includes(name) },
    checkVisibility: () => self.visible !== false,
    getBoundingClientRect: () => self.rect,
    closest(selector) {
      for (let cur = self; cur; cur = cur.parent) {
        const names = selector.split(",").map((s) => s.trim());
        for (const name of names) {
          const m = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(name);
          if (m && cur.attrs && Object.hasOwn(cur.attrs, m[1]) && (m[2] === undefined || cur.attrs[m[1]] === m[2])) return cur;
        }
      }
      return null;
    },
    querySelector(selector) {
      const m = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector);
      for (const child of self.children || []) {
        if (m && Object.hasOwn(child.attrs, m[1]) && (m[2] === undefined || child.attrs[m[1]] === m[2])) return child;
        const nested = child.querySelector && child.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    children: [],
    parent: null,
    get parentElement() { return self.parent; },
  };
  return self;
}

function world(opts) {
  opts = opts || {};
  const root = node("div", { "data-root-workspace-surface": "interactive" });
  const shell = node("div", { "data-workspace-shell": "" });
  const frame = node("div", { "data-workspace-conversation-frame": "" });
  const timeline = node("div", { "data-v4-timeline-scroll": "true" });
  frame.children = [timeline]; timeline.parent = frame;
  shell.children = [frame]; frame.parent = shell;
  root.children = [shell]; shell.parent = root;
  const doc = {
    visibilityState: opts.visibility || "visible",
    documentElement: node("html", { "data-zprism-theme": opts.prism || null, class: opts.dark ? "dark" : "" }),
    body: node("body"),
    getElementById(id) { return (opts.ids && opts.ids[id]) || null; },
    querySelectorAll(selector) {
      if (selector === '[data-root-workspace-surface="interactive"]') return opts.roots || [root];
      if (selector === '[data-radix-popper-content-wrapper]') return opts.poppers || [];
      return (opts.covers || []).filter((cover) => selector.includes(cover.selector)).map((cover) => cover.node);
    },
    elementFromPoint: () => null,
  };
  const win = {
    innerWidth: 1600, innerHeight: 1000,
    matchMedia: () => ({ matches: false }),
    AudioContext: opts.audio === false ? undefined : function AudioContext() {},
  };
  return { doc, win, root, shell, frame };
}

test("gate passes a visible desktop workspace and reports the frozen field set", () => {
  const gate = loadGate();
  const result = JSON.parse(JSON.stringify(gate.zuThemeReadWorkspaceGate(world({ prism: "zai-dark", dark: true }).doc, world().win, false, false)));
  delete result.external;
  assert.deepEqual(result, { verified: true, mobile: false, covered: false, modal: false, viewKind: "workspace",
    appearance: "dark", reduceMotion: false, busy: false,   // matchMedia 桩 matches:false → reduceMotion false
    capabilities: ["dom", "canvas2d", "audio"], channels: ["foreground", "interaction"] });
  const noAudio = world({ audio: false });
  const cold = JSON.parse(JSON.stringify(gate.zuThemeReadWorkspaceGate(noAudio.doc, noAudio.win, false, true)));
  assert.deepEqual(cold.capabilities, ["dom", "canvas2d"], "无 AudioContext 时不报 audio");
  assert.equal(cold.busy, true, "busy 透传（≠false 即 true）");
  assert.equal(cold.external, "none");
});

test("gate rejects mobile, hidden page, broken workspace and external conflict", () => {
  const gate = loadGate();
  assert.equal(gate.zuThemeReadWorkspaceGate(world().doc, world().win, true, false).verified, false);
  const hidden = world({ visibility: "hidden" });
  assert.equal(gate.zuThemeReadWorkspaceGate(hidden.doc, hidden.win, false, false).verified, false);
  const noRoot = world({ roots: [] });
  assert.equal(gate.zuThemeReadWorkspaceGate(noRoot.doc, noRoot.win, false, false).verified, false);
  const inert = world();
  inert.root.attrs.inert = "";
  assert.equal(gate.zuThemeReadWorkspaceGate(inert.doc, inert.win, false, false).verified, false);
  const noFrame = world();
  noFrame.frame.attrs = {};
  assert.equal(gate.zuThemeReadWorkspaceGate(noFrame.doc, noFrame.win, false, false).verified, false);
  const ambiguous = world({ roots: [world().root, world().root] });   // 两个工作区根：宿主状态不明，不验证
  assert.equal(ambiguous.doc.querySelectorAll('[data-root-workspace-surface="interactive"]').length, 2);
  assert.equal(gate.zuThemeReadWorkspaceGate(ambiguous.doc, ambiguous.win, false, false).verified, false);
  const offline = world();
  offline.frame.isConnected = false;   // 会话帧已离线
  assert.equal(gate.zuThemeReadWorkspaceGate(offline.doc, offline.win, false, false).verified, false);
  const prism = node("div", { id: "zprism-beam" });
  prism.rect = { x: 10, y: 10, width: 40, height: 20, left: 10, top: 10, right: 50, bottom: 30 };
  const conflict = world({ ids: { "zprism-beam": prism }, prism: "zai-dark" });
  const r3 = gate.zuThemeReadWorkspaceGate(conflict.doc, conflict.win, false, false);
  /* 原形状：外部冲突不压 verified，由调用方以 external 字段让位（Core 包装规则同此） */
  assert.equal(r3.verified, true);
  assert.equal(r3.external, "possible_conflict");
});

test("ancestor aria-hidden is exempt only when hideOthers tagged it and a Radix popper shell is in the document", () => {
  const gate = loadGate();
  const shell = [node("div", { "data-radix-popper-content-wrapper": "" })];
  const run = (poppers, attrs, parent) => { const w = world({ poppers }); Object.assign(w.root.attrs, attrs); if (parent) w.root.parent = parent; return gate.zuThemeReadWorkspaceGate(w.doc, w.win, false, false); };
  /* 宿主「选择模型」＝Radix Popover modal:true：开着时 aria-hidden 包的 hideOthers 给弹层以外的节点挂
   * aria-hidden="true" 并加自己的标记 data-aria-hidden="true"，弹层壳（PopperContent wrapper）同拍在文档里。
   * 工作区仍是真视图：网关放行（2026-12-24 真机：此前选模型雪景整片消失）。这一支在本机 4.2.1 上实测
   * 不点火（根的祖先没被标，被标的是输入壳与芯片的祖先），是同族防御——所以判据必须窄：只豁免带标记的。 */
  const tagged = { "aria-hidden": "true", "data-aria-hidden": "true" };
  assert.equal(run(shell, tagged).verified, true, "带标记＋壳在场：放行");
  assert.equal(run(shell, tagged).covered, false, "锚定弹层不是遮挡，不挂起");
  assert.equal(run([], tagged).verified, false, "壳不在场（弹层已关）：维持原保护");
  assert.equal(run(shell, { "aria-hidden": "true" }).verified, false, "不带标记的 aria-hidden（宿主自己藏的视图）：即使 Tooltip 等弹层壳在场也不豁免");
  assert.equal(run(shell, { inert: "" }).verified, false, "inert 一律不豁免（真模态对话框会让整棵子树 inert）");
  assert.equal(run(shell, { inert: "", "aria-hidden": "true", "data-aria-hidden": "true" }).verified, false, "inert 即使同时带 hideOthers 标记也不豁免");
  assert.equal(run(shell, tagged, node("div", { inert: "" })).verified, false, "被豁免的命中之外还有更远的 inert：仍判败");
});

test("anchored-popup exemption is one predicate in every place (SnowTale gate and reader, FrostRink gate and composer reader)", () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  /* 判据函数体从 `var hit =` 到 `return false;`：三处去空白后必须逐字相同（循环、壳条件、inert 先判、逐层上溯任一处改坏都会红） */
  const body = (file) => { const m = /var hit = node && typeof node\.closest[\s\S]*?return false;/.exec(read(file)); assert.ok(m, file + " 里找不到判据函数体"); return m[0].replace(/\s+/g, ""); };
  const expected = body("src/theme-pack/snowtale/05a-host-gate.js");
  assert.ok(expected.includes('hasAttribute("inert")||!(anchoredPopup&&') && expected.includes('getAttribute("data-aria-hidden")==="true"'), "判据函数体抽错了位置");
  assert.equal(body("src/theme-pack/snowtale/05-host.js"), expected, "reader 的判据函数体与网关不同步（改一处必改全部）");
  assert.equal(body("src/theme-pack/frostrink/05a-host-gate.js"), expected, "FrostRink 的判据函数体与 SnowTale 不同步（改一处必改全部）");
  assert.equal((read("src/theme-pack/snowtale/05a-host-gate.js").match(/hiddenForScene\(roots\[0\]\)/g) || []).length, 1, "SnowTale 网关查工作区根");
  assert.equal((read("src/theme-pack/snowtale/05-host.js").match(/hiddenForScene\(el\)/g) || []).length, 1, "reader 查每个节点");
  assert.equal((read("src/theme-pack/frostrink/05a-host-gate.js").match(/zuFrostRinkA11yHidden\(/g) || []).length, 3, "FrostRink 的网关与输入壳读取都走同一判据（定义 1 处＋调用 2 处）");
});

test("a dialog inside a Radix popper shell is an anchored popup, not a cover", () => {
  const gate = loadGate();
  /* 宿主「选择模型」面板＝Radix Popover 内容，默认 role="dialog"：开着时命中 covers 清单，
   * covered→suspend 把画布藏掉＝主题肉眼消失（2026-12-24 真机 CDP 实证 canvas visibility:hidden）。
   * 壳（PopperContent wrapper）内跳过；真对话框不在壳里，照常算遮挡。 */
  const wrapper = node("div", { "data-radix-popper-content-wrapper": "" });
  const panel = node("div", { role: "dialog" });
  panel.parent = wrapper;
  const open = world({ covers: [{ selector: '[role="dialog"]', node: panel }], poppers: [wrapper] });
  const r = gate.zuThemeReadWorkspaceGate(open.doc, open.win, false, false);
  assert.equal(r.verified, true);
  assert.equal(r.covered, false, "壳内 dialog 不是遮挡：雪景继续画");
  const bare = world({ covers: [{ selector: '[role="dialog"]', node: node("div", { role: "dialog" }) }] });
  const r2 = gate.zuThemeReadWorkspaceGate(bare.doc, bare.win, false, false);
  assert.equal(r2.covered, true, "壳不在场时维持遮挡判定");
  /* 壳内的 alertdialog／aria-modal 与 dialog 同一规则：壳内一律算锚定弹层（Radix 的 Select、菜单内容
   * 带这类角色时也走 Popper 壳）；真对话框直挂 body、不在壳里。 */
  const alert = node("div", { role: "alertdialog", "aria-modal": "true" });
  alert.parent = wrapper;
  const inShell = world({ covers: [{ selector: '[role="alertdialog"],[aria-modal="true"]', node: alert }], poppers: [wrapper] });
  assert.equal(gate.zuThemeReadWorkspaceGate(inShell.doc, inShell.win, false, false).covered, false, "壳内 alertdialog／aria-modal 同属锚定弹层：不算遮挡");
});

test("gate keeps covered on the verified shape but parked sandbox webviews are not covers", () => {
  const gate = loadGate();
  const covered = world({ covers: [{ selector: '[role="dialog"]', node: Object.assign(node("div", { role: "dialog" }), { rect: { x: 0, y: 0, width: 400, height: 300, left: 0, top: 0, right: 400, bottom: 300 } }) }] });
  const r2 = gate.zuThemeReadWorkspaceGate(covered.doc, covered.win, false, false);
  assert.equal(r2.verified, true);
  assert.equal(r2.covered, true);
  assert.equal(r2.modal, true, "covered 即 modal（视图判定）");
  /* 停车中的插件沙箱 webview 保持布局盒但不算遮挡（GOAL §6 沿用） */
  const parked = world({ covers: [{ selector: "webview", node: Object.assign(node("WEBVIEW", {}), { attrs: {}, parent: node("div", { "data-sandbox-page-parking": "true" }) }) }] });
  const r4 = gate.zuThemeReadWorkspaceGate(parked.doc, parked.win, false, false);
  assert.equal(r4.verified, true);
  assert.equal(r4.covered, false);
});

test("gate degrades to a cold result instead of throwing on a broken environment", () => {
  const gate = loadGate();
  assert.deepEqual(JSON.parse(JSON.stringify(gate.zuThemeReadWorkspaceGate(null, null, false, false))), { verified: false });
  assert.equal(gate.zuThemeReadWorkspaceGate({}, {}, false, false).verified, false);
});

test("zuThemeExternalState keeps its reported shapes", () => {
  const gate = loadGate();
  const plain = world();
  assert.equal(gate.zuThemeExternalState(plain.doc, plain.win), "none");
  const prism = world({ prism: "zai-dark", ids: { "zusage-theme-style": null } });
  assert.ok(["none", "detected"].includes(gate.zuThemeExternalState(prism.doc, prism.win)));
  assert.equal(gate.zuThemeExternalState(null, null), "unknown");
});

test("gate and shared probe sources are free of plugin closure names and snow vocabulary", () => {
  const src = fs.readFileSync(GATE_PATH, "utf8") + fs.readFileSync(EXTERNAL_PATH, "utf8");
  for (const word of ["instances", "state", "pluginRequest", "snow", "flake", "zusage", "PC4_", "zuMascot", "MY_GEN", "mobileMode", "builtin", "packSettings"]) {
    assert.ok(!src.includes(word), `gate source must not contain "${word}"`);
  }
  const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  for (const word of ["instances", "pluginRequest", "snow", "flake"]) {
    assert.ok(!stripped.includes(word), `gate code must not contain "${word}"`);
  }
});

test("ownership: the gate ships only inside the package; the shared probe has exactly one source", () => {
  const read = (file) => fs.readFileSync(file, "utf8");
  const overlayDir = path.join(ROOT, "src/overlay");
  let probeShards = 0;
  for (const name of fs.readdirSync(overlayDir)) {
    if (!name.endsWith(".js")) continue;
    const text = read(path.join(overlayDir, name));
    assert.ok(!text.includes("zuThemeReadWorkspaceGate"), `Core 分片 ${name} 不得携带网关：Core 没有调用方，常驻体积只计真正常驻的代码`);
    if (name !== "05-theme-external.js") assert.ok(!text.includes("function zuThemeExternalState"), `Core 分片 ${name} 不得另存探测副本`);
    if (text.includes("function zuThemeExternalState")) probeShards++;
  }
  assert.equal(probeShards, 1, "外部冲突探测在 Core 恰有一份源码（05-theme-external.js）");
  const packDir = path.join(ROOT, "src/theme-pack/snowtale");
  assert.ok(fs.existsSync(GATE_PATH), "网关源码在包目录内");
  assert.ok(read(GATE_PATH).includes("zuThemeExternalState("), "网关经共享探测取 external");
  for (const name of fs.readdirSync(packDir)) {
    assert.ok(!read(path.join(packDir, name)).includes("function zuThemeExternalState"), `包分片 ${name} 不得自带探测副本（由构建器内联）`);
  }
});
