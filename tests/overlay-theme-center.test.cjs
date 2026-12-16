"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ctx = vm.createContext({setTimeout, clearTimeout, });
for (const file of ["05-theme-config.js", "05-theme-draft.js", "05-theme-center.js"]) vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/overlay", file), "utf8"), ctx);
function fixture(diagnostics, authority) {
  const contract = ctx.zuThemeConfigContract(), events = new Map(), nodes = [], listeners = [];
  let doc = contract.defaults(), request = null;
  function node(key, value, type) {
    const attrs = { [key]: value };
    const item = { attrs, type: type || "", value: "", checked: false, hidden: false, disabled: false, textContent: "",
      getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; }, setAttribute(name, v) { attrs[name] = String(v); },
      removeAttribute(name) { delete attrs[name]; }, hasAttribute(name) { return Object.hasOwn(attrs, name); },
      closest() { return this.hasAttribute("data-theme-tab") || this.hasAttribute("data-theme-action") || this.hasAttribute("data-theme-preset") ? this : null; }, focus() { this.focused = true; } };
    nodes.push(item); return item;
  }
  const tabs = ["library", "custom", "advanced"].map(v => node("data-theme-tab", v));
  for (const name of ["library", "custom", "advanced"]) node("data-theme-pane", name);
  const wind = node("data-theme-field", "wind", "range"), snowballs = node("data-theme-field", "snowballs", "checkbox");
  const snowmen = node("data-theme-field", "snowmen", "checkbox"), reason = node("data-theme-reason", "snowmen");
  const density = node("data-theme-field", "density", "range"); node("data-theme-value", "density"); node("data-theme-reason", "density");
  node("data-theme-value", "wind");
  for (const key of ["accumulation", "windowSnow", "dockSnow", "cornerSnow", "blizzard", "autoClear", "trees", "sleigh", "santa", "gifts", "treePlacement", "sleighIntervalMin", "sweepIntervalMin", "maxPileDepth", "flakeSize", "plowSpeed", "buddyPuppy"]) {
    const type = ["treePlacement", "sleighIntervalMin", "sweepIntervalMin"].includes(key) ? "select-one" :
      ["maxPileDepth", "flakeSize", "plowSpeed", "buddyPuppy"].includes(key) ? "range" : "checkbox";
    node("data-theme-field", key, type); node("data-theme-reason", key);
    if (type === "range") node("data-theme-value", key);
  }
  const master = node("data-theme-master", "", "checkbox");
  for (const value of ["classic", "christmas", "gingerbread", "ice"]) node("data-theme-field", "plowStyle", "radio").value = value;
  const presets = ["winter", "christmas"].map(v => node("data-theme-preset", v));
  const actions = Object.fromEntries(["native", "snow", "apply", "reset", "cancel", "rebase"].map(name => [name, node("data-theme-action", name)]));
  for (const id of ["builtin.native", "builtin.snowtale"]) { node("data-theme-card", id); node("data-theme-current", id); }
  node("data-theme-availability", ""); node("data-theme-status", "");
  node("data-theme-diagnostics", ""); node("data-theme-budget", "");
  const root = { addEventListener(name, fn) { events.set(name, fn); }, removeEventListener(name) { events.delete(name); }, contains(item) { return nodes.includes(item); },
    querySelectorAll(selector) { const match = /^\[([^\]]+)\]$/.exec(selector); return match ? nodes.filter(item => item.hasAttribute(match[1])) : []; },
    querySelector(selector) { const match = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector); return match ? nodes.find(item => item.hasAttribute(match[1]) && (match[2] === undefined || item.getAttribute(match[1]) === match[2])) || null : null; } };
  const client = { snapshot: () => JSON.parse(JSON.stringify(doc)), subscribe(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
    apply(expected, candidate, done) { request = { expected, candidate, done }; } };
  const center = ctx.zuThemeCreateCenter({ root, client: authority || client, contract, diagnostics, L: (zh, en) => zh, isSnowReady: () => false });
  function dispatch(name, target, extra = {}) { events.get(name)({ target, preventDefault() {}, ...extra }); }
  return { center, root, events, listeners, tabs, wind, density, snowballs, snowmen, reason, master, presets, actions, dispatch,
    setDoc(next) { doc = next; }, get request() { return request; } };
}

test("center exposes refresh as a callable lightweight resync entry", () => {
  const h = fixture();
  assert.equal(typeof h.center.refresh, "function");
  h.center.refresh();   // v802: 就绪跃迁轻量重同步入口,空态调用不抛
});

test("schema 99 stays byte-identical, stops the scene and reports the unsupported version to an open editor", t => {
  const os = require("node:os"), root = fs.mkdtempSync(path.join(os.tmpdir(), "theme-version-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["client", "coordinator"]) vm.runInContext(fs.readFileSync(path.join(__dirname, `../src/overlay/05-theme-${name}.js`), "utf8"), ctx);
  const file = path.join(root, "theme-config.json"), bytes = '{"schemaVersion":99,"future":true}\n';
  fs.writeFileSync(file, bytes);
  const contract = ctx.zuThemeConfigContract(), store = require("../src/theme-store.cjs").createThemeStore({ root, contract });
  let deliver, stops = 0, watches = 0;
  const client = ctx.zuThemeCreateClient({ contract, target: {}, isAvailable: () => true,
    request(action, payload, callback) { deliver = callback; return "read"; } });
  client.start();
  const coordinator = ctx.zuThemeCreateCoordinator({ client, contract, runtime: { shutdown() { stops++; } }, createWatch() { watches++; } });
  coordinator.start();
  const f = fixture(null, client); f.center.open(); deliver(store.get());
  assert.equal(stops, 1); assert.equal(watches, 0); assert.equal(client.snapshot(), null);
  assert.equal(f.actions.apply.disabled, true); assert.equal(f.master.disabled, true);
  assert.match(f.root.querySelector("[data-theme-status]").textContent, /不支持此主题配置版本/);
  assert.equal(fs.readFileSync(file, "utf8"), bytes); assert.deepEqual(fs.readdirSync(root), ["theme-config.json"]);
  f.center.close(); coordinator.dispose(); client.dispose();
});

test("density slider syncs legacy tier names and numeric values without disabling the editor", () => {
  /* Regression: sync() referenced densitySliderValue, which used to be undefined, so the whole
   * editor threw during its first sync and every control stayed disabled with the status text
   * "主题配置不可用或仍在加载。" even though the client had a valid document. */
  const contract = ctx.zuThemeConfigContract();
  /* Legacy tier centres MUST match theme-store.cjs / 05-theme-snow-physics.js legacyDensity
   * (low 40 / medium 170 / high 340); otherwise the thumb shows a density that is not falling. */
  for (const [stored, expectedThumb] of [["medium", 170], ["low", 40], ["high", 340], [515, 515]]) {
    const doc = contract.defaults(); doc.revision = 7; doc.activeThemeId = "builtin.snowtale";
    doc.packSettings["builtin.snowtale"].density = stored;
    const f = fixture(null, { snapshot: () => JSON.parse(JSON.stringify(doc)), subscribe() { return () => {}; }, apply() {} });
    f.center.open();
    assert.equal(f.master.disabled, false, `master must be usable for density ${JSON.stringify(stored)}`);
    assert.equal(f.density.disabled, false);
    assert.equal(f.density.value, String(expectedThumb));
    assert.equal(f.root.querySelector("[data-theme-status]").textContent, "配置已同步；实际场景状态需单独确认。");
    f.center.close();
  }
});

test("plow choices keep distinct values, cancel restores the verified choice and apply submits the draft", () => {
  const f = fixture(); f.center.open(); f.dispatch("click", f.tabs[1]);
  const radios = f.root.querySelectorAll("[data-theme-field]").filter(item => item.type === "radio");
  const checked = () => radios.filter(r => r.checked).map(r => r.value);
  assert.deepEqual(checked(), ["classic"]);
  radios[2].checked = true; f.dispatch("change", radios[2]);
  assert.deepEqual(checked(), ["gingerbread"]); assert.equal(f.request, null);
  f.dispatch("click", f.actions.cancel); assert.deepEqual(checked(), ["classic"]);
  f.dispatch("click", f.tabs[1]); radios[3].checked = true; f.dispatch("change", radios[3]);
  f.dispatch("click", f.actions.apply);
  assert.equal(f.request.candidate.packSettings["builtin.snowtale"].plowStyle, "ice"); f.center.close();
});

test("merged customize tab shows diagnostics for selected, suspended and last-render data without leaking unknown values", () => {
  let info = { requested: "builtin.snowtale", effective: null, owner: "pc4", reason: "covered", reduceMotion: true,
    lastBudget: { regions: 3, particles: 16, pixels: 1200000 } };
  const editor = fixture(() => info);
  editor.center.open(); editor.dispatch("click", editor.tabs[1]);
  const note = editor.root.querySelector("[data-theme-diagnostics]"), budget = editor.root.querySelector("[data-theme-budget]");
  assert.match(note.textContent, /SnowTale.*未运行.*PC4.*遮挡/);
  assert.match(note.textContent, /减少动效：开（SnowTale 忽略）/);
  assert.match(budget.textContent, /上次绘制.*3.*16.*1200000/);
  info = { ...info, revision: 9, buildGen: 12, capabilities: { sound: false },
    liveBudget: { regions: 1, frames: 22, objects: 4, armedHandles: 2, pixels: 80000, particles: 8 } };
  editor.center.sync();
  assert.match(note.textContent, /配置版本：9.*加载代次：12.*音频：不可用/);
  assert.doesNotMatch(note.textContent, /伙伴接口/);
  assert.match(budget.textContent, /当前场景.*80000.*绘制帧数：22.*场景对象：4.*交互控件：2/);
  assert.doesNotMatch(budget.textContent, /1200000/);
  info = { requested: "builtin.native", effective: "builtin.native", owner: "constructor", reason: "private-example", lastBudget: { pixels: "private-example" } };
  editor.center.sync(); assert.doesNotMatch(note.textContent + budget.textContent, /private-example|function Object/);
  info = null; editor.center.sync(); assert.match(note.textContent, /不可用/); editor.center.close();
});

test("presets only edit their declared draft fields and match exactly", () => {
  const f = fixture(); f.center.open(); f.dispatch("click", f.tabs[1]);
  f.wind.value = "0.6"; f.dispatch("input", f.wind);
  f.dispatch("click", f.presets[0]);
  assert.equal(f.presets[0].attrs["aria-pressed"], "true");
  assert.equal(f.request, null);
  f.dispatch("click", f.presets[1]);
  assert.equal(f.presets[0].attrs["aria-pressed"], "false");
  assert.equal(f.presets[1].attrs["aria-pressed"], "true");
  f.dispatch("click", f.actions.apply);
  const settings = f.request.candidate.packSettings["builtin.snowtale"];
  assert.equal(settings.wind, 0.6); assert.equal(settings.windowSnow, true); assert.equal(settings.gifts, true);
  assert.equal(f.request.candidate.activeThemeId, "builtin.native");
  f.center.close();
});

test("dependent controls explain disabled states, keep their draft values and respect both gift sources", () => {
  const f = fixture(); f.center.open(); f.dispatch("click", f.tabs[1]);
  const field = key => f.root.querySelector(`[data-theme-field="${key}"]`);
  const toggle = (key, value) => { field(key).checked = value; f.dispatch("change", field(key)); };
  const check = (key, disabled) => {
    assert.equal(field(key).disabled, disabled, key);
    assert.equal(!!f.root.querySelector(`[data-theme-reason="${key}"]`).textContent, disabled, key);
  };
  for (const [parent, children] of Object.entries({ snowballs: ["snowmen"],
    trees: ["treePlacement"], sleigh: ["santa", "sleighIntervalMin"], autoClear: ["sweepIntervalMin"], accumulation: ["maxPileDepth", "windowSnow"] })) {
    toggle(parent, false); children.forEach(key => check(key, true));
    toggle(parent, true); children.forEach(key => check(key, false));
    toggle(parent, false);
    if (parent === "trees") check("gifts", false);
  }
  check("gifts", true);
  toggle("trees", true); check("gifts", false);
  toggle("gifts", false);
  assert.equal(f.request, null); f.dispatch("click", f.actions.apply);
  const saved = f.request.candidate.packSettings["builtin.snowtale"];
  assert.equal(saved.santa, true); assert.equal(saved.snowmen, true);
  assert.equal(saved.sleighIntervalMin, 10); assert.equal(saved.buddyPuppy, 1); assert.equal(saved.windowSnow, true); f.center.close();
});

test("center preserves native settings until an explicit apply and blocks unavailable SnowTale", () => {
  const f = fixture(); assert.equal(f.center.open(), true);
  assert.equal(f.actions.snow.disabled, true);
  assert.equal(f.master.disabled, true);
  f.dispatch("click", f.tabs[1]);
  f.wind.value = "0.5"; f.dispatch("input", f.wind);
  assert.equal(f.wind.attrs["aria-valuetext"], "右风");
  assert.equal(f.request, null);
  f.snowballs.checked = false; f.dispatch("change", f.snowballs);
  assert.equal(f.snowmen.disabled, true);
  assert.match(f.reason.textContent, /雪球/);
  f.dispatch("click", f.actions.apply);
  assert.equal(f.request.expected, 0);
  assert.equal(f.request.candidate.activeThemeId, "builtin.native");
  assert.equal(f.request.candidate.packSettings["builtin.snowtale"].wind, 0.5);
  f.center.close();
  assert.equal(f.events.size, 0);
  assert.equal(f.listeners.length, 0);
});

test("center rebinds a rebuilt settings section without discarding its draft", () => {
  const old = fixture(), replacement = fixture();
  old.center.open(); old.dispatch("click", old.tabs[1]);
  old.wind.value = "0.6"; old.dispatch("input", old.wind);
  assert.equal(old.center.rebind(replacement.root), true);
  assert.equal(old.events.size, 0);
  assert.equal(replacement.wind.value, "0.6");
  replacement.dispatch("click", replacement.actions.apply);
  assert.equal(old.request.candidate.packSettings["builtin.snowtale"].wind, 0.6);
  old.center.close();
  assert.equal(replacement.events.size, 0);
  assert.equal(old.listeners.length, 0);
});

test("center tabs support arrow navigation and stable tabpanel identifiers", () => {
  const f = fixture(); f.center.open();
  f.dispatch("keydown", f.tabs[0], { key: "ArrowRight" });
  assert.equal(f.tabs[1].attrs["aria-selected"], "true");
  assert.equal(f.tabs[1].focused, true);
  assert.equal(f.tabs[0].tabIndex, -1);
  f.center.close();
  const html = ctx.zuThemeCenterHtml((zh, en) => en, "pane-1");
  assert.match(html, /aria-controls="zu-theme-pane-1-pane-custom"/);
  assert.match(html, /role="tabpanel" id="zu-theme-pane-1-pane-custom"/);
  assert.match(html, /aria-describedby="zu-theme-pane-1-reason-snowmen"/);
  assert.match(html, /id="zu-theme-pane-1-reason-snowmen"/);
});

test("open settings rebuilds its theme navigation when capability disappears or returns", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/12-instance-mount-and-boot.js"), "utf8");
  const match = source.match(/themeCapabilityChanged: function \(\) \{([\s\S]*?)\n      \},\n      rebuild:/);
  assert.ok(match);
  let visible = true, built = false, stopped = 0, builds = 0, syncs = 0, activated = 0, started = 0, currentSec = "display";
  const oldClient = {}, liveClient = {};
  const sandbox = { zuThemeClient: liveClient, zuThemeCenterInstance: null, zuThemeCenterInstanceClient: null,
    zuThemeClientRef: () => sandbox.zuThemeClient, panel: { classList: { contains: () => true } },
    zuThemeCenterStop: () => { stopped++; sandbox.zuThemeCenterInstance = null; sandbox.zuThemeCenterInstanceClient = null; },
    zuThemeCenterStart: () => { started++; },
    activeSettingsSec: () => currentSec, zuSectionVisible: () => visible,
    buildPanel: () => { builds++; sandbox.zuThemeNavAtBuild = visible; }, syncPanel: () => { syncs++; },
    activateSettingsSec: () => { activated++; }, zuThemeNavAtBuild: built };
  const callback = vm.runInNewContext("(function () {" + match[1] + "\n})", sandbox);
  callback();
  assert.equal(builds, 1);
  visible = false; sandbox.zuThemeClient = null; callback();
  assert.equal(stopped, 1); assert.equal(builds, 2);
  visible = true; sandbox.zuThemeClient = {}; callback();
  assert.equal(builds, 3); assert.equal(syncs, 3); assert.equal(activated, 3);

  /* Regression: the live client was replaced while the center stayed bound to the disposed one.
   * The theme section must be rebuilt with the new client instead of rendering disabled forever. */
  sandbox.zuThemeNavAtBuild = true; visible = true; sandbox.zuThemeClient = liveClient;
  sandbox.zuThemeCenterInstance = {}; sandbox.zuThemeCenterInstanceClient = oldClient; currentSec = "theme";
  callback();
  assert.equal(stopped, 2, "stale center must be closed");
  assert.equal(started, 1, "theme center must restart with the live client");
  /* Nav visibility unchanged and client matches the center: nothing to rebuild. */
  sandbox.zuThemeClient = liveClient;
  sandbox.zuThemeCenterInstance = {}; sandbox.zuThemeCenterInstanceClient = liveClient;
  callback();
  assert.equal(stopped, 2); assert.equal(started, 1);
});

test("the theme section is offered only while the theme client is live (no inert controls before a full restart)", () => {
  /* Regression (seen in a real browser): with the new overlay on the old bootstrap — the state every user is
   * in between the update and the restart — no theme client exists, zuThemeCenterStart() returns early and
   * the section showed its static markup: an enabled master switch and Apply buttons wired to nothing. */
  const source = fs.readFileSync(path.join(__dirname, "../src/overlay/06-instance-dom-and-styles.js"), "utf8");
  const start = source.indexOf("    function zuSectionVisible(id) {");
  assert.notEqual(start, -1, "zuSectionVisible must stay discoverable");
  const end = source.indexOf("\n    }", start) + "\n    }".length;
  const fnSource = "(" + source.slice(start, end).trim() + ")";
  const visible = (client, declared) => {
    const sandbox = { zuSectionMobileOnly: () => false, zuFeatOn: () => true };
    if (declared) sandbox.zuThemeClient = client;
    return vm.runInNewContext(fnSource, sandbox)("theme");
  };
  assert.equal(visible(undefined, false), false, "shard sliced without the client (VM sandbox): hidden");
  assert.equal(visible(null, true), false, "capability absent (old bootstrap before a full restart, or the domain never came up): hidden");
  assert.equal(visible({}, true), true, "live client: the entry is offered");
  const other = vm.runInNewContext(fnSource, { zuSectionMobileOnly: () => false, zuFeatOn: () => true });
  assert.equal(other("display"), true, "sections without a rule stay visible");
  assert.equal(other("quota"), true, "feature-gated sections keep their own rule");
});
