"use strict";
/* 压缩模型 ⚙ 面板回归：独立压缩模型与思考强度下拉。
 * 覆盖：summaryModelSupported 门控显隐、跟随会话默认、思考档位可选/可省略、跨供应商前置确认（取消不写盘）、
 * 保存成功/失败回滚、旧确认弹窗防覆盖、面板关闭不查询、空目录缓存与广播不丢缓存。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("fs");
const path = require("path");

const part09 = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "09-instance-settings-and-notes.js"), "utf8");
const part06 = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "06-instance-dom-and-styles.js"), "utf8");

function slice(src, startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a + startMark.length);
  assert.ok(a >= 0 && b > a, "slice anchors found: " + startMark);
  return src.slice(a, b);
}
const cmSrc = slice(part09, "    var cmEditSerial =", "    function showSettingsFeedback(error, pending, detail) {");

function makeSelect() {
  const el = { value: "", disabled: false, children: [], options: [], _text: "" };
  Object.defineProperty(el, "textContent", {
    enumerable: true,
    get() { return el._text; },
    set(v) { el._text = String(v == null ? "" : v); el.children.length = 0; el.options = el.children; },
  });
  Object.defineProperty(el, "selectedOptions", { get() { return el.options.filter(o => o.value === el.value); } });
  el.appendChild = function (child) { el.children.push(child); el.options = el.children; };
  return el;
}
function plain(v) { return JSON.parse(JSON.stringify(v)); }

function harness(initState, opts) {
  const selects = { ".zu-cm-model": makeSelect(), ".zu-cm-level": makeSelect() };
  const wrap = { hidden: true };
  const fetchBtn = { disabled: false, closest(sel) { return sel === ".zu-cm-fetch" ? this : null; },
    setAttribute(name, value) { this[name] = String(value); } };
  let click, now = 1000;
  let isOpen = !(opts && opts.open === false);
  const panel = {
    parentNode: {}, setAttribute() {},
    classList: {
      contains(sel) { return sel === "open" && isOpen; },
      add(sel) { if (sel === "open") isOpen = true; },
    },
    addEventListener(type, fn) { if (type === "click") click = fn; },
    querySelector(sel) {
      if (sel === ".zu-cm-fetch") return fetchBtn;
      if (sel === ".zu-cm-wrap") return wrap;
      return selects[sel] || null;
    },
  };
  const doc = { activeElement: null, createElement: () => ({ textContent: "", value: "" }) };
  const requests = [], confirms = [], forgotten = [], feedback = [], timers = new Set();
  const sandbox = {
    panel, state: initState || {}, document: doc, window: {}, console,
    L: (zh) => zh,
    Date: { now: () => now },
    setTimeout(fn, ms) { const timer = { fn, at: now + ms }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
    forgetPluginRequest(id) { if (id) forgotten.push(id); },
    pluginRequest(action, payload, cb) {
      if (opts && opts.blocked) return "";
      requests.push({ action, payload, cb });
      return "rid-" + requests.length;
    },
    showSettingsFeedback(error, pending) { feedback.push({ error, pending: !!pending }); },
    zuConfirm(title, desc, okText, onOk) { confirms.push({ title, desc, okText, onOk }); },
    zuFeatureEnabled: () => true, inactive: () => false,
  };
  vm.runInNewContext("var __dummy;\n" + cmSrc + "\nthis.__api = { syncCompactModelControls, syncCompactLevelOptions, onCompactModelChanged, onCompactLevelChanged, cmSaved };", sandbox);
  const openSrc = slice(part09, "    function openSettings(opts) {", "    var __perfDiagOwner =");
  Object.assign(sandbox, {
    syncPanel: sandbox.__api.syncCompactModelControls, gear: { setAttribute() {} },
    activeSettingsSec: () => "general", updDotOn: () => false, clearSettingsLegacyInline() {},
    syncSettingsViewport() {}, subPopClose() {}, hideTip() {},
  });
  vm.runInNewContext(openSrc, sandbox);
  const clickSrc = slice(part09, '    panel.addEventListener("click", function (e) {', '      var pinBtn =');
  vm.runInNewContext(clickSrc + "\n});", sandbox);
  const modelRequests = () => requests.filter((r) => r.payload.mode === "summary-model");
  const listRequests = () => requests.filter((r) => r.payload.mode === "summary-list");
  return {
    api: sandbox.__api, state: sandbox.state, selects, wrap, requests, modelRequests, listRequests, confirms,
    fetchBtn, doc, timers, forgotten, feedback,
    openPanel(v) { if (v) assert.equal(sandbox.openSettings(), true); else isOpen = false; },
    advance(ms) {
      now += ms;
      for (const timer of timers) if (timer.at <= now) { timers.delete(timer); timer.fn(); }
    },
    fetchModels() { click({ target: fetchBtn, preventDefault() {} }); },
    loadCatalog(models) {
      const before = listRequests().length;
      this.fetchModels();
      assert.equal(listRequests().length, before + 1);
      listRequests()[before].cb({ ok: true, config: { models } });
    },
  };
}

test("独立模型能力门控；仅点击才获取列表，在途防重，完成后可立即刷新", () => {
  const h = harness({ enginePatch: { enabled: true, state: "applied", summaryModelSupported: false } });
  h.api.syncCompactModelControls(true);
  assert.equal(h.wrap.hidden, true, "引擎不支持独立压缩模型时整块隐藏");
  h.fetchModels();
  assert.equal(h.listRequests().length, 0, "能力门控关闭时不请求目录");
  h.state.enginePatch.summaryModelSupported = true;
  const catalog = [
    { providerId: "zai", modelId: "glm-5.4", providerName: "智谱", levels: ["low", "high", "max"], defaultLevel: "max" },
  ];
  h.api.syncCompactModelControls(true);
  assert.equal(h.wrap.hidden, false);
  assert.equal(h.listRequests().length, 0);
  h.fetchModels();
  assert.equal(h.fetchBtn.disabled, true);
  h.fetchModels();
  assert.equal(h.listRequests().length, 1);
  h.listRequests()[0].cb({ ok: true, config: { models: [] } });
  assert.equal(h.fetchBtn.disabled, false);
  h.loadCatalog(catalog);
  assert.equal(h.selects[".zu-cm-model"].children.length, 2);
  assert.equal(h.selects[".zu-cm-model"].value, "", "默认回显跟随会话模型");
  assert.equal(h.selects[".zu-cm-level"].disabled, true, "未选模型时思考强度不可编辑");
  assert.equal(h.listRequests().length, 2, "目录返回后不重复请求");
});

test("跨服务商确认框 Enter 尊重取消按钮焦点", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "01-git-and-doc-tooltips.js"), "utf8");
  const buttons = [], doc = {
    body: { appendChild() {} },
    addEventListener(type, fn) { this[type] = fn; },
    removeEventListener(type) { delete this[type]; },
    createElement(tag) {
      const node = { appendChild() {}, contains: el => buttons.includes(el), focus() { doc.activeElement = this; },
        addEventListener(type, fn) { this[type] = fn; } };
      if (tag === "button") buttons.push(node);
      return node;
    },
  };
  const confirm = vm.runInNewContext(slice(src, "function zuConfirm(", "/* 打开提示词增强设置分区") + "\nzuConfirm", {
    document: doc, stale: () => false, L: zh => zh,
  });
  let saves = 0;
  for (const cancel of [true, false]) {
    buttons.length = 0;
    confirm("压缩模型", "跨服务商", "确认使用", () => saves++);
    if (cancel) buttons.find(b => b.className === "zu-compact-cancel").focus();
    doc.keydown({ key: "Enter", preventDefault() {}, stopPropagation() {} });
    assert.equal(saves, cancel ? 0 : 1);
    assert.equal(doc.keydown, undefined);
  }
});

test("切换不同服务商先弹确认；取消不写盘，确认后写入配置；思考档位可选可省略", () => {
  const catalog = [
    { providerId: "zai", modelId: "glm-5.4", providerName: "智谱", levels: ["low", "high", "max"], defaultLevel: "max" },
    { providerId: "zai", modelId: "glm-5.3-flash", providerName: "智谱", levels: ["low", "high"], defaultLevel: "high" },
  ];
  const h = harness({ enginePatch: { enabled: false, state: "off", summaryModelSupported: true, summaryModel: null } });
  h.api.syncCompactModelControls(true);
  assert.equal(h.wrap.hidden, false, "阈值关闭时仍可获取并选择压缩模型");
  h.loadCatalog(catalog);
  h.selects[".zu-cm-model"].value = JSON.stringify(["zai", "glm-5.4"]);
  h.api.onCompactModelChanged();
  assert.equal(h.confirms.length, 1, "首次跨供应商必须确认");
  assert.match(h.confirms[0].desc, /代码内容|历史/);
  assert.equal(h.modelRequests().length, 0, "未确认前绝不写盘");
  assert.equal(h.selects[".zu-cm-model"].value, "", "确认前视觉保持原选择");

  // 点确认：不指定思考强度时 payload 不带 reasoningLevel
  h.confirms[0].onOk();
  assert.equal(h.modelRequests().length, 1);
  assert.equal(h.modelRequests()[0].action, "autocompact-config");
  assert.equal(h.modelRequests()[0].payload.mode, "summary-model");
  assert.deepEqual(plain(h.modelRequests()[0].payload.value), { expected: null, next: { providerId: "zai", modelId: "glm-5.4" } });
  const cfg = { enabled: true, summaryModel: { providerId: "zai", modelId: "glm-5.4" } };
  h.modelRequests()[0].cb({ ok: true, config: cfg });
  assert.equal(h.state.enginePatch.summaryModel.modelId, "glm-5.4");
  assert.equal(h.selects[".zu-cm-level"].value, "", "未选档位时回显默认项");

  // 同供应商换档位：payload 带 reasoningLevel，不重复弹窗
  h.api.syncCompactModelControls(true);
  assert.equal(h.selects[".zu-cm-level"].disabled, false, "模型有档位时档位可选");
  assert.ok(h.selects[".zu-cm-level"].children.some((o) => o.value === "low"));
  h.selects[".zu-cm-level"].value = "low";
  h.api.onCompactLevelChanged();
  assert.equal(h.confirms.length, 1, "同供应商修改档位不再弹窗");
  assert.deepEqual(plain(h.modelRequests()[1].payload.value.next), { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
  h.modelRequests()[1].cb({ ok: true, config: { enabled: true, summaryModel: h.modelRequests()[1].payload.value.next } });
  assert.equal(h.state.enginePatch.summaryModel.reasoningLevel, "low");

  // 换回默认档位 → 请求不带 reasoningLevel
  h.api.syncCompactModelControls(true);
  h.selects[".zu-cm-level"].value = "";
  h.api.onCompactLevelChanged();
  assert.deepEqual(plain(h.modelRequests()[2].payload.value.expected), { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
  assert.equal(h.modelRequests()[2].payload.value.next.reasoningLevel, undefined);
  h.modelRequests()[2].cb({ ok: true, config: { enabled: true, summaryModel: { providerId: "zai", modelId: "glm-5.4" } } });

  // 切回跟随会话模型 → value=null
  h.api.syncCompactModelControls(true);
  h.selects[".zu-cm-model"].value = "";
  h.api.onCompactModelChanged();
  assert.equal(h.modelRequests()[3].payload.value.next, null);
  assert.equal(h.listRequests().length, 1, "保存模型、调整档位和切回跟随会话均不再获取目录");
});

test("模型与服务商标识含分隔符时，修改档位不会误切服务商", () => {
  const a = { providerId: "p", modelId: "x::m" }, b = { providerId: "p::x", modelId: "m" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: b } });
  h.loadCatalog([a, b].map(m => ({ ...m, levels: ["low", "high"] })));
  const model = h.selects[".zu-cm-model"];
  assert.notEqual(model.children[1].value, model.children[2].value);
  h.selects[".zu-cm-level"].value = "low";
  h.api.onCompactLevelChanged();
  assert.deepEqual(plain(h.modelRequests()[0].payload.value.next), { ...b, reasoningLevel: "low" });
  h.modelRequests()[0].cb({ ok: false });
  model.value = model.children[1].value;
  h.api.onCompactModelChanged();
  assert.equal(h.confirms.length, 1);
});

test("保存失败回滚下拉视觉状态；切模型不继承上一模型档位", () => {
  const catalog = [
    { providerId: "a", modelId: "m1", providerName: "A", levels: ["low", "high"], defaultLevel: "high" },
    { providerId: "b", modelId: "m2", providerName: "B", levels: ["low", "high", "max"], defaultLevel: "max" },
  ];
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { providerId: "a", modelId: "m1", reasoningLevel: "low" } } });
  h.api.syncCompactModelControls(true);
  h.loadCatalog(catalog);
  assert.equal(h.selects[".zu-cm-model"].value, JSON.stringify(["a", "m1"]));
  assert.equal(h.selects[".zu-cm-level"].value, "low");

  // 切到另一个供应商 m2 → 确认后提交不带旧档位
  h.selects[".zu-cm-model"].value = JSON.stringify(["b", "m2"]);
  h.api.onCompactModelChanged();
  h.confirms[0].onOk();
  assert.equal(h.modelRequests()[0].payload.value.next.reasoningLevel, undefined, "切换模型不继承上一模型档位");
  // 主进程拒绝
  h.modelRequests()[0].cb({ ok: false, error: "boom" });
  assert.equal(h.selects[".zu-cm-model"].value, JSON.stringify(["a", "m1"]), "保存失败后回滚到下拉框原保存模型");
  assert.equal(h.selects[".zu-cm-level"].value, "low", "保存失败后档位回滚原保存值");
  assert.equal(h.state.enginePatch.summaryModel.modelId, "m1");
});

test("无思考档位配置的模型仍可展示与保存，有档位时读取并显示", () => {
  const catalog = [
    { providerId: "p", modelId: "plain", providerName: "P", levels: [], defaultLevel: "" },
    { providerId: "p", modelId: "m1", providerName: "P", levels: ["low", "high"], defaultLevel: "high" },
  ];
  const hPlain = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { providerId: "p", modelId: "plain" } } });
  hPlain.api.syncCompactModelControls(true);
  hPlain.loadCatalog(catalog);
  assert.equal(hPlain.selects[".zu-cm-model"].value, JSON.stringify(["p", "plain"]));
  assert.ok(hPlain.selects[".zu-cm-model"].children.some((o) => o.value === JSON.stringify(["p", "m1"])), "无档位模型不因缺少 levels 被过滤");
  assert.equal(hPlain.selects[".zu-cm-level"].disabled, true, "无档位模型禁用档位下拉，但不影响模型选择");

  const hLevel = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { providerId: "p", modelId: "m1" } } });
  hLevel.api.syncCompactModelControls(true);
  hLevel.loadCatalog(catalog);
  assert.equal(hLevel.selects[".zu-cm-model"].value, JSON.stringify(["p", "m1"]));
  assert.equal(hLevel.selects[".zu-cm-level"].disabled, false, "有档位模型可选思考强度");
  assert.equal(hLevel.selects[".zu-cm-level"].value, "", "未保存档位时显示默认项而非自动补默认档");
  assert.ok(hLevel.selects[".zu-cm-level"].children.some((o) => o.value === "low"));
  assert.ok(hLevel.selects[".zu-cm-level"].children.some((o) => o.value === "high"));
});

test("面板关闭不请求目录；空目录也缓存；状态广播替换 enginePatch 不触发重复查询", () => {
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: null } }, { open: false });
  h.api.syncCompactModelControls(true);
  h.api.syncCompactModelControls(true);
  assert.equal(h.listRequests().length, 0, "设置面板关闭时不查询模型目录");

  h.openPanel(true);
  h.api.syncCompactModelControls(true);
  assert.equal(h.listRequests().length, 0);
  h.advance(60000);
  h.loadCatalog([]);
  assert.equal(h.listRequests().length, 1, "空目录回执后不立即重查");

  // 模拟主进程状态广播替换 state.enginePatch（不含目录字段）
  h.state.enginePatch = plain({ summaryModelSupported: true, summaryModel: null, summaryModelError: null });
  h.api.syncCompactModelControls(true);
  assert.equal(h.listRequests().length, 1, "目录缓存不依赖被广播替换的 enginePatch 对象");

  h.openPanel(false);
  h.api.syncCompactModelControls(true);
  h.advance(60000);
  h.openPanel(true);
  h.api.syncCompactModelControls();
  assert.equal(h.listRequests().length, 1, "超过原 TTL 再次打开仍不请求");
});

test("未获取时能回显已保存的模型和只读档位，可直接切回跟随会话", () => {
  const summaryModel = { providerId: "p", modelId: "m", reasoningLevel: "high" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel } });
  h.api.syncCompactModelControls();
  const model = h.selects[".zu-cm-model"], level = h.selects[".zu-cm-level"];
  assert.equal(model.value, JSON.stringify(["p", "m"]));
  assert.equal(model.disabled, false);
  assert.equal(level.value, "high");
  assert.ok(level.children.some(o => o.value === "high"));
  assert.equal(level.disabled, true);
  model.value = "";
  h.api.onCompactModelChanged();
  assert.equal(h.modelRequests()[0].payload.value.next, null);
  h.modelRequests()[0].cb({ ok: true, config: {} });
  assert.equal(level.value, "");
  assert.equal(h.listRequests().length, 0);
});

test("能力撤回后只保留已保存模型和跟随会话；有缓存也不能获取、改档或换模型", () => {
  const summaryModel = { providerId: "p", modelId: "a", reasoningLevel: "low" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel } });
  h.loadCatalog([{ ...summaryModel, levels: ["low", "high"] }, { providerId: "p", modelId: "b" }]);
  const model = h.selects[".zu-cm-model"], level = h.selects[".zu-cm-level"];
  h.doc.activeElement = level;
  h.state.enginePatch.summaryModelSupported = false;
  h.api.syncCompactModelControls();
  assert.equal(h.wrap.hidden, false);
  assert.deepEqual(model.children.map(o => o.value), ["", JSON.stringify(["p", "a"])]);
  assert.equal(model.value, JSON.stringify(["p", "a"]));
  assert.equal(model.disabled, false);
  assert.equal(level.value, "low");
  assert.equal(level.disabled, true);
  assert.equal(h.fetchBtn.disabled, true);
  assert.equal(h.fetchBtn["aria-busy"], "false");
  h.fetchModels();
  assert.equal(h.listRequests().length, 1);
  level.value = "high";
  h.api.onCompactLevelChanged();
  model.value = JSON.stringify(["p", "b"]);
  h.api.onCompactModelChanged();
  assert.equal(h.modelRequests().length, 0);
  model.value = "";
  h.api.onCompactModelChanged();
  assert.equal(h.modelRequests()[0].payload.value.next, null);
  h.modelRequests()[0].cb({ ok: true, config: {} });
  assert.equal(h.wrap.hidden, true);
});

test("档位聚焦期间另一窗口切换模型，旧档位事件不得写回旧模型", () => {
  const a = { providerId: "p", modelId: "a" }, b = { providerId: "q", modelId: "b", reasoningLevel: "high" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: a } });
  h.loadCatalog([a, b].map(m => ({ ...m, levels: ["low", "high"] })));
  const level = h.selects[".zu-cm-level"];
  h.doc.activeElement = level;
  h.state.enginePatch = { summaryModelSupported: true, summaryModel: b };
  h.api.syncCompactModelControls();
  level.value = "low";
  h.api.onCompactLevelChanged();
  assert.equal(h.modelRequests().length, 0);
  assert.equal(h.selects[".zu-cm-model"].value, JSON.stringify(["q", "b"]));
  assert.equal(level.value, "high");
});

test("聚焦期间另一窗口改模型或同模型档位，旧下拉事件不得覆盖新选择", () => {
  const a = { providerId: "p", modelId: "a" }, b = { providerId: "p", modelId: "b" };
  for (const editModel of [true, false]) {
    const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: a } });
    h.loadCatalog([a, b].map(m => ({ ...m, levels: ["low", "high"] })));
    const model = h.selects[".zu-cm-model"], level = h.selects[".zu-cm-level"];
    const active = h.doc.activeElement = editModel ? model : level;
    h.state.enginePatch.summaryModel = { ...(editModel ? b : a), reasoningLevel: "high" };
    h.api.syncCompactModelControls();
    active.value = editModel ? JSON.stringify(["p", "b"]) : "low";
    if (editModel) h.api.onCompactModelChanged(); else h.api.onCompactLevelChanged();
    assert.equal(h.modelRequests().length, 0);
    assert.equal(model.value, editModel ? JSON.stringify(["p", "b"]) : JSON.stringify(["p", "a"]));
    assert.equal(level.value, "high");
  }
});

test("手动刷新移除已保存档位时仍回显真值，并允许改回默认", () => {
  const model = { providerId: "p", modelId: "a" };
  for (const levels of [["low"], []]) {
    const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { ...model, reasoningLevel: "high" } } });
    h.loadCatalog([{ ...model, levels }]);
    const level = h.selects[".zu-cm-level"];
    assert.equal(level.value, "high");
    assert.equal(level.disabled, false);
    assert.equal(h.modelRequests().length, 0);
    level.value = "";
    h.api.onCompactLevelChanged();
    assert.deepEqual(plain(h.modelRequests()[0].payload.value.next), model);
  }
});

test("保存未入队立即回滚、解除锁定并允许重试", () => {
  const opts = { blocked: true };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { providerId: "p", modelId: "a" } } }, opts);
  h.api.syncCompactModelControls();
  const model = h.selects[".zu-cm-model"];
  model.value = "";
  h.api.onCompactModelChanged();
  assert.equal(model.disabled, false);
  assert.equal(model.value, JSON.stringify(["p", "a"]));
  assert.deepEqual(h.feedback.at(-1), { error: true, pending: false });
  assert.equal(h.timers.size, 0);
  opts.blocked = false;
  model.value = "";
  h.api.onCompactModelChanged();
  assert.equal(h.modelRequests().length, 1);
});

test("获取超时保留旧目录并可重试，迟到回执不覆盖新目录", () => {
  const h = harness({ enginePatch: { summaryModelSupported: true } });
  h.loadCatalog([{ providerId: "p", modelId: "a" }]);
  h.fetchModels();
  h.advance(20000);
  assert.equal(h.fetchBtn.disabled, false);
  assert.equal(h.fetchBtn.textContent, "获取失败，重试");
  assert.ok(h.forgotten.includes("rid-2"));
  const model = h.selects[".zu-cm-model"];
  assert.equal(model.children[1].value, JSON.stringify(["p", "a"]));
  h.loadCatalog([{ providerId: "p", modelId: "b" }]);
  h.listRequests()[1].cb({ ok: true, config: { models: [] } });
  assert.equal(model.children[1].value, JSON.stringify(["p", "b"]));
  assert.equal(h.timers.size, 0);
});

test("保存超时回滚并解除锁定，迟到回执不得结束新请求或覆盖新值", () => {
  const sm = { providerId: "p", modelId: "a", reasoningLevel: "low" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: sm } });
  h.loadCatalog([{ ...sm, levels: ["low", "high"] }]);
  const level = h.selects[".zu-cm-level"];
  level.value = "high";
  h.api.onCompactLevelChanged();
  h.advance(20000);
  assert.equal(level.disabled, false);
  assert.equal(level.value, "low");
  assert.ok(h.forgotten.includes("rid-2"));
  assert.deepEqual(h.feedback.at(-1), { error: true, pending: false });
  const late = () => h.modelRequests()[0].cb({ ok: true, config: { summaryModel: { ...sm, reasoningLevel: "high" } } });
  late();
  assert.equal(level.value, "low", "未重试时迟到回执也无效");
  level.value = "";
  h.api.onCompactLevelChanged();
  late();
  assert.equal(level.disabled, true);
  assert.equal(h.state.enginePatch.summaryModel.reasoningLevel, "low");
  h.modelRequests()[1].cb({ ok: true, config: { summaryModel: h.modelRequests()[1].payload.value.next } });
  late();
  assert.equal(level.value, "");
  assert.equal(h.state.enginePatch.summaryModel.reasoningLevel, undefined);
  assert.equal(h.timers.size, 0);
});

test("保存回执晚于另一窗口的新模型广播，不覆盖新配置", () => {
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: { providerId: "p", modelId: "a" } } });
  h.api.syncCompactModelControls();
  const model = h.selects[".zu-cm-model"];
  model.value = "";
  h.api.onCompactModelChanged();
  const summaryModel = { providerId: "q", modelId: "b" }, config = { summaryModel, enabled: true };
  h.state.enginePatch = { summaryModelSupported: true, summaryModel, config };
  h.api.syncCompactModelControls();
  h.modelRequests()[0].cb({ ok: true, config: {} });
  assert.equal(model.disabled, false);
  assert.equal(model.value, JSON.stringify(["q", "b"]));
  assert.equal(h.state.enginePatch.config, config);
});

test("获取按钮区分初始、进行中、有效模型数量、请求失败及空列表", () => {
  const summaryModel = { providerId: "old", modelId: "saved" };
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel } });
  h.api.syncCompactModelControls();
  assert.equal(h.fetchBtn.textContent, "获取模型列表");
  h.fetchModels();
  assert.equal(h.fetchBtn.textContent, "获取中…");
  assert.equal(h.fetchBtn["aria-busy"], "true");
  const models = [null, {}, { providerId: "p", modelId: "a" }, { providerId: "p", modelId: "b" }];
  h.listRequests()[0].cb({ ok: true, config: { models } });
  assert.equal(h.fetchBtn["aria-busy"], "false");
  assert.equal(h.fetchBtn.textContent, "刷新模型列表（2）", "不统计跟随会话、旧模型回显及无效记录");
  h.fetchModels();
  h.listRequests()[1].cb({ ok: true, config: {} });
  h.api.syncCompactModelControls();
  assert.equal(h.fetchBtn.textContent, "获取失败，重试");
  assert.equal(h.selects[".zu-cm-model"].children.length, 4);
  h.loadCatalog([]);
  assert.equal(h.fetchBtn.textContent, "未获取到模型，重新获取");
  assert.equal(h.selects[".zu-cm-model"].value, JSON.stringify(["old", "saved"]));
  h.loadCatalog(models);
  assert.equal(h.fetchBtn.textContent, "刷新模型列表（2）");
  assert.equal(h.modelRequests().length, 0);
});

test("获取未入队或失败可重试；关闭后返回只保留列表，重开后显示", () => {
  const opts = { blocked: true };
  const h = harness({ enginePatch: { summaryModelSupported: true } }, opts);
  h.api.syncCompactModelControls();
  h.fetchModels();
  assert.equal(h.fetchBtn.disabled, false);
  assert.equal(h.fetchBtn.textContent, "获取失败，重试");
  opts.blocked = false;
  h.fetchModels();
  h.openPanel(false);
  h.listRequests()[0].cb({ ok: true, config: { models: [{ providerId: "p", modelId: "m" }] } });
  const model = h.selects[".zu-cm-model"];
  assert.equal(model.children.length, 1);
  h.openPanel(true);
  h.api.syncCompactModelControls();
  assert.equal(h.fetchBtn.disabled, false);
  assert.equal(model.children[1].value, JSON.stringify(["p", "m"]));
  assert.equal(h.fetchBtn.textContent, "刷新模型列表（1）");
  h.fetchModels();
  h.listRequests()[1].cb({ ok: false });
  assert.equal(h.fetchBtn.textContent, "获取失败，重试");
  assert.equal(h.fetchBtn.disabled, false);
  assert.equal(model.children[1].value, JSON.stringify(["p", "m"]));
  h.loadCatalog([]);
  assert.equal(model.children.length, 1);
});

test("06 分片模板带归属类前缀与焦点样式、版本号递增", () => {
  assert.match(part06, /<button type="button" class="zu-cm-fetch\b/);
  assert.ok(part06.includes('class="zu-cm-model"'), "模型下拉类名就位");
  assert.ok(part06.includes('class="zu-cm-level"'), "思考强度下拉类名就位");
  assert.ok(part06.includes(".zu-settings .zu-cm-model:focus-visible"), "键盘焦点样式就位");
  const version = /var VERSION = "v(\d+)"/.exec(part06);
  assert.ok(version && Number(version[1]) >= 907, "独立压缩模型从 v907 起可用");
});

test("独立审查回归：旧确认弹窗晚确认不得覆盖后发出的选择", () => {
  const catalog = [
    { providerId: "zai", modelId: "glm-5.4", providerName: "智谱", levels: ["low", "high"], defaultLevel: "high" },
    { providerId: "oai", modelId: "gpt", providerName: "OpenAI", levels: ["low", "high"], defaultLevel: "high" },
  ];
  const h = harness({ enginePatch: { summaryModelSupported: true, summaryModel: null } });
  h.api.syncCompactModelControls(true);
  h.loadCatalog(catalog);
  // 弹窗 A：选择智谱 glm-5.4
  h.selects[".zu-cm-model"].value = JSON.stringify(["zai", "glm-5.4"]);
  h.api.onCompactModelChanged();
  assert.equal(h.confirms.length, 1);
  // 弹窗 A 还没点确认，用户又选了 oai/gpt 并确认弹窗 B
  h.selects[".zu-cm-model"].value = JSON.stringify(["oai", "gpt"]);
  h.api.onCompactModelChanged();
  assert.equal(h.confirms.length, 2);
  h.confirms[1].onOk();
  assert.equal(h.modelRequests().length, 1, "只有弹窗 B 发出请求");
  assert.equal(h.modelRequests()[0].payload.value.next.providerId, "oai");
  // 此时才回头点弹窗 A 的确认 → 必须被忽略
  h.confirms[0].onOk();
  assert.equal(h.modelRequests().length, 1, "旧弹窗晚确认被忽略，不覆盖新选择");
});
