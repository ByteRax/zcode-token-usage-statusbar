"use strict";
// v179 自动压缩阈值 ⚙ 面板回归：模式/数值推导（acModeOf）、状态行与低阈值警告
// （syncAutoCompactInputs/acWarningText）、hover 阈值行文案（acInfoText）、
// 以及面板控件与主进程动作的源码契约。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readOverlaySource, sliceOverlay, getNamedSlice, readOverlayPart } = require("./helpers/overlay-extract.cjs");

const source = readOverlaySource();
/* 面板助手块（acModeOf/syncAutoCompactInputs/acTargetTokens/acWarningText/sendAutoCompactConfig）
 * 与 hover 阈值行（acInfoText）在实例闭包里同层，切片拼进同一沙箱即可互调 */
const helpers = getNamedSlice("autoCompactHelpers");
const infoText = getNamedSlice("autoCompactInfoText");
/* v191 token 数走 fmt()：单位转换三件套一并入沙箱（cnUnits/cnUnit 与 fmt 同一事实源） */
const unitSrc = sliceOverlay("  function cnUnits()", "  function ls(");
const fmtSrc = sliceOverlay("    function fmt(n, count) {", "    function countFmt(");
const cnUnitSrc = sliceOverlay("    function cnUnit(x)", "    function sec(");

function makePanel() {
  const fields = new Map();
  const node = (key) => {
    if (!fields.has(key)) {
      fields.set(key, { value: "", textContent: "", hidden: undefined, closest: () => fields.get(key).__row || null, classes: new Set(), classList: { toggle: (k, on) => { if (on) fields.get(key).classes.add(k); else fields.get(key).classes.delete(k); }, contains: (k) => fields.get(key).classes.has(k) } });
      fields.get(key).__row = { hidden: undefined };   // closest("label") 返回所在行桩（v190 hidden 断言用）
    }
    return fields.get(key);
  };
  /* querySelector 自动建节点：面板切片按类名取控件，缺失键也返回可写桩 */
  return { fields, node, panel: { querySelector: (sel) => node(sel) } };
}

function runHelpers({ state, lastBand } = {}) {
  const { fields, node, panel } = makePanel();
  const sandbox = {
    panel, state: state || { enginePatch: null }, lastBand: lastBand || null,
    L: (zh, en) => zh, document: { activeElement: null },
  };
  vm.runInNewContext(helpers, sandbox);
  return { sandbox, fields, node };
}

test("acModeOf 从阈值配置反推模式与数值（含损坏形状回退默认）", () => {
  const { sandbox } = runHelpers();
  const m = (cfg) => { const r = sandbox.acModeOf(cfg); return r.mode + "|" + r.value; };   // 跨 realm 对象比字段不比引用
  assert.equal(m(null), "default|");
  assert.equal(m([]), "default|");
  assert.equal(m({ enabled: false }), "disabled|");
  assert.equal(m({ enabled: true, thresholdPercent: 70 }), "percent|70");
  assert.equal(m({ enabled: true, thresholdTokens: 120000 }), "tokens|120000");
  assert.equal(m({ enabled: true, bufferTokens: 5000 }), "buffer|5000");
  assert.equal(m({ enabled: true }), "default|");
});

test("状态行覆盖补丁全生命周期文案", () => {
  const applied = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", build: "3.17.1", config: { enabled: true, thresholdPercent: 70 } } } });
  applied.sandbox.syncAutoCompactInputs();
  assert.match(applied.node(".zu-ac-status").textContent, /已注入/);
  assert.match(applied.node(".zu-ac-status").textContent, /3\.17\.1/);
  const off = runHelpers({ state: { enginePatch: { enabled: false, state: "off" } } });
  off.sandbox.syncAutoCompactInputs();
  assert.match(off.node(".zu-ac-status").textContent, /开关关闭/);
  const only = runHelpers({ state: { enginePatch: { enabled: false, state: "off", summaryModelSupported: true, summaryModel: { providerId: "p", modelId: "m" } } } });
  only.sandbox.syncAutoCompactInputs();
  assert.match(only.node(".zu-ac-status").textContent, /新会话使用引擎默认阈值/);
  assert.doesNotMatch(only.node(".zu-ac-status").textContent, /压缩模型/);
  assert.equal(only.node(".zu-ac-value").__row.hidden, true);
  only.sandbox.state.enginePatch.state = "busy";
  only.sandbox.syncAutoCompactInputs();
  assert.match(only.node(".zu-ac-status").textContent, /占用/);
  const none = runHelpers({});
  none.sandbox.syncAutoCompactInputs();
  assert.match(none.node(".zu-ac-status").textContent, /未加载/);
  const bad = runHelpers({ state: { enginePatch: { enabled: true, state: "unsupported_build", lastError: "engine sha abc not in ENGINE_TARGETS" } } });
  bad.sandbox.syncAutoCompactInputs();
  assert.match(bad.node(".zu-ac-status").textContent, /支持名单/);
  assert.match(bad.node(".zu-ac-status").textContent, /engine sha abc/);
});

test("issue #191：引擎被单独热更（drifted）时状态行明示热更与 sha，不再拼 lastError 后缀", () => {
  const drift = runHelpers({ state: { enginePatch: { enabled: true, state: "unsupported_build", drifted: "3.17.2",
    engineSha256: "395307aba9b5" + "a".repeat(52),
    lastError: "engine sha 395307aba9b5 not in ENGINE_TARGETS" } } });
  drift.sandbox.syncAutoCompactInputs();
  const t = drift.node(".zu-ac-status").textContent;
  assert.match(t, /已被单独热更/);
  assert.match(t, /395307aba9b5/);
  assert.doesNotMatch(t, /ENGINE_TARGETS/, "sha 已内嵌，lastError 后缀不再重复拼接");
  // 旧主进程无 drifted 字段：保持原通用文案与 lastError 后缀（向后兼容）
  const generic = runHelpers({ state: { enginePatch: { enabled: true, state: "unsupported_build",
    engineSha256: "ffff", lastError: "engine sha ffff not in ENGINE_TARGETS" } } });
  generic.sandbox.syncAutoCompactInputs();
  const g = generic.node(".zu-ac-status").textContent;
  assert.match(g, /支持名单/);
  assert.match(g, /engine sha ffff/);
  // engineSha256 缺失的极端情况：仍明示热更，只是没有 sha 括注
  const nosha = runHelpers({ state: { enginePatch: { enabled: true, state: "unsupported_build", drifted: "3.17.2" } } });
  nosha.sandbox.syncAutoCompactInputs();
  assert.match(nosha.node(".zu-ac-status").textContent, /已被单独热更/);
});

test("数值框随主进程真值回写：percent/tokens 显示规整值，其它模式显示空（留空=跟随默认）", () => {
  const focused = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  focused.node(".zu-ac-value").value = "999";
  focused.sandbox.document.activeElement = focused.node(".zu-ac-value");
  focused.sandbox.syncAutoCompactInputs();
  assert.equal(focused.node(".zu-ac-value").value, "999", "编辑中的数值不被覆盖");
  const idle = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  idle.sandbox.syncAutoCompactInputs();
  assert.equal(idle.node(".zu-ac-value").value, "70");
  const tokens = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 300000 } } } });
  tokens.sandbox.syncAutoCompactInputs();
  assert.equal(tokens.node(".zu-ac-value").value, "300k", "v420 起 tokens 配置回显规整形式（手写配置不再被面板空值保存抹成 default）");
  const buffer = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, bufferTokens: 5000 } } } });
  buffer.sandbox.syncAutoCompactInputs();
  assert.equal(buffer.node(".zu-ac-value").value, "", "buffer 模式仍不在 UI 回显（协议保留未暴露）");
});

test("低阈值警告：目标低于当前用量才触发（200K 窗、85% 现值 vs 70% 目标）", () => {
  const warn = runHelpers({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } },
    lastBand: { cw: 200000, pct: 85 },
  });
  warn.sandbox.syncAutoCompactInputs();
  assert.match(warn.node(".zu-ac-status").textContent, /目标阈值低于当前用量/);
  assert.equal(warn.node(".zu-ac-status").classes.has("zu-ac-warn"), true);
  const calm = runHelpers({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } },
    lastBand: { cw: 200000, pct: 50 },
  });
  calm.sandbox.syncAutoCompactInputs();
  assert.doesNotMatch(calm.node(".zu-ac-status").textContent, /目标阈值低于当前用量/);
  assert.equal(calm.node(".zu-ac-status").classes.has("zu-ac-warn"), false);
  // 默认/禁用模式与缺窗口数据不误报
  const plain = runHelpers({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true } } },
    lastBand: { cw: 200000, pct: 95 },
  });
  plain.sandbox.syncAutoCompactInputs();
  assert.doesNotMatch(plain.node(".zu-ac-status").textContent, /目标阈值低于当前用量/);
});

test("acTargetTokens：三种模式换算与近似基准（21K 预留）", () => {
  const { sandbox } = runHelpers();
  const r = (mc, cw) => Math.round(sandbox.acTargetTokens(mc, cw));   // 浮点噪声：生产消费端各自 floor/round
  assert.equal(r({ mode: "percent", value: "70" }, 200000), 140000);   // v194：总窗口口径 70%×200,000（未触 eff 钳）
  assert.equal(r({ mode: "tokens", value: "120000" }, 200000), 120000);
  assert.equal(r({ mode: "buffer", value: "5000" }, 200000), 200000 - 21000 - 5000);
  assert.equal(sandbox.acTargetTokens({ mode: "default", value: "" }, 200000), null);
  assert.equal(sandbox.acTargetTokens({ mode: "disabled", value: "" }, 200000), null);
});

function runInfoText({ state, label } = {}) {
  const sandbox = {
    state: state || { enginePatch: null },
    L: (zh, en) => zh,
    ZU_CTX_TRIGGER: '[data-testid="chat-context-usage-trigger"]',
    nearestByRect: () => (label == null ? null : { getAttribute: () => label }),
  };
  /* acInfoText 依赖 acModeOf/acTargetTokens（同实例闭包）：helpers 块一并入沙箱 */
  vm.runInNewContext(readOverlayPart("00-ui-c-formatters.js") + "\n" + unitSrc + "\n" + fmtSrc + "\n" + cnUnitSrc + "\n" + helpers + "\n" + infoText + "\nacInfoText", sandbox);
  return sandbox.acInfoText;
}

test("acInfoText：补丁未生效返回空串（不渲染）", () => {
  assert.equal(runInfoText()({}), "");
  assert.equal(runInfoText({ state: { enginePatch: { enabled: false, state: "off" } } })({}), "");
  assert.equal(runInfoText({ state: { enginePatch: { enabled: true, state: "unsupported_build" } } })({}), "");
});

test("acInfoText：默认/禁用/百分比模式文案（aria 总量 → 标称窗口口径）", () => {
  const f = (ep) => runInfoText({ state: { enginePatch: ep }, label: "上下文已用 63,400 / 总量 200,000" });
  assert.match(f({ enabled: true, state: "applied" })({}), /跟随引擎默认/);
  assert.match(f({ enabled: true, state: "applied", config: { enabled: false } })({}), /已禁用/);
  const pct = f({ enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } })({});
  assert.match(pct, /~70%/);
  assert.match(pct, /140.0K token/);   // 沙箱 state 无 lang/cnNum → fmt 走 K 档；70%×200,000=140,000
});

test("acInfoText：解析不到总量时 tokens 模式给绝对值，percent/buffer 不硬算", () => {
  const f = (ep) => runInfoText({ state: { enginePatch: ep }, label: null });
  assert.match(f({ enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 125300 } })({}), /自动压缩阈值 125.3K token/);
  assert.doesNotMatch(f({ enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 125300 } })({}), /%/);
  assert.match(f({ enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } })({}), /自定义阈值/);   // 无窗口不硬算百分比
});

test("v191：阈值 token 数走 fmt()（中文万/亿与强制 KMB 同一转换链）", () => {
  const zh = runInfoText({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } }, lang: "zh", cnNum: 1 },
    label: "上下文已用 63,400 / 总量 200,000",
  });
  assert.match(zh({}), /~70%（14万 token）$/);   // 至多两位小数去尾零，数字与单位不留空格；设置值=显示值（v194 同口径）
  const clamped = runInfoText({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 99 } }, lang: "zh", cnNum: 1 },
    label: "上下文已用 63,400 / 总量 200,000",
  });
  assert.match(clamped({}), /~90%（17.9万 token）/);   // 99%×200,000=198,000 超有效窗口 179,000 → 钳在 eff
  const kmb = runInfoText({
    state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 125300 } }, lang: "zh", cnNum: 1, forceKmb: 1 },
    label: null,
  });
  assert.match(kmb({}), /自动压缩阈值 125.3K token/);   // 强制 KMB 开关同样由 fmt() 承接
});

test("v194：数值行 30-99 实时校验与提交拒绝", () => {
  const cfg = { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 91 } };
  const bad = runHelpers({ state: { enginePatch: cfg } });
  bad.sandbox.document.activeElement = bad.node(".zu-ac-value");   // 模拟输入中：非焦点时 sync 会用配置值覆写
  bad.node(".zu-ac-value").value = "999";
  bad.sandbox.syncAutoCompactInputs();
  assert.match(bad.node(".zu-ac-status").textContent, /30-99/);
  assert.equal(bad.node(".zu-ac-status").classes.has("zu-ac-warn"), true);
  const ok = runHelpers({ state: { enginePatch: cfg } });
  ok.node(".zu-ac-value").value = "91";
  ok.sandbox.syncAutoCompactInputs();
  assert.doesNotMatch(ok.node(".zu-ac-status").textContent, /30-99/);
  /* 提交拒绝：越界值不发起 pluginRequest，合法值原样通过 */
  let sent = null;
  const refusal = runHelpers({ state: { enginePatch: cfg } });
  refusal.sandbox.pluginRequest = (action, payload) => { sent = { action, payload }; };
  refusal.sandbox.showSettingsFeedback = () => { };
  refusal.node(".zu-ac-value").value = "999";
  refusal.sandbox.sendAutoCompactConfig();
  assert.equal(sent, null, "越界值不发起请求");
  refusal.node(".zu-ac-value").value = "50";
  refusal.sandbox.sendAutoCompactConfig();
  assert.ok(sent && sent.payload.value === 50, "合法值正常提交");
});

test("v426：模式下拉驱动 parseAcValue（percent/tokens 分签名）与回显 formatAcValue", () => {
  const { sandbox } = runHelpers();
  const p = (v, m) => { const r = sandbox.parseAcValue(v, m); return r ? r.mode + "|" + r.value : "null"; };
  assert.equal(p(""), "default|");
  assert.equal(p("   "), "default|");
  assert.equal(p("80", "percent"), "percent|80");
  assert.equal(p("30", "percent"), "percent|30");
  assert.equal(p("99", "percent"), "percent|99");
  assert.equal(p("29", "percent"), "null");
  assert.equal(p("100", "percent"), "null", "percent 模式 100+ 非法（域判定归下拉，不再猜）");
  assert.equal(p("300k", "percent"), "null", "k 后缀在 percent 模式非法");
  assert.equal(p("300k", "tokens"), "tokens|300000");
  assert.equal(p("300K", "tokens"), "tokens|300000");
  assert.equal(p("1.5m", "tokens"), "tokens|1500000");
  assert.equal(p("300000", "tokens"), "tokens|300000", "tokens 模式裸数字合法");
  assert.equal(p("99999", "tokens"), "null", "低于 100k 下限拒绝");
  assert.equal(p("300x", "tokens"), "null", "非法后缀拒绝");
  assert.equal(p("abc", "tokens"), "null");
  assert.equal(p("-5", "tokens"), "null");
  assert.equal(sandbox.formatAcValue("tokens", "300000"), "300k");
  assert.equal(sandbox.formatAcValue("tokens", 100000), "100k");
  assert.equal(sandbox.formatAcValue("tokens", "150500"), "150500", "不整除千位保持裸数字");
  assert.equal(sandbox.formatAcValue("percent", "80"), "80");
});

test("v436：切模式数值跟随换算（按当前会话窗口，未知按 1M；钳对侧合法域；空/非法/编辑中不动）", () => {
  const cvt = ({ value, to, lastBand }) => {
    const { sandbox, node } = runHelpers({ lastBand: lastBand === undefined ? null : lastBand });
    node(".zu-ac-value").value = value;
    sandbox.acConvertOnModeSwitch({ value: to });
    return node(".zu-ac-value").value;
  };
  // 双向主路径：65% ↔ 650k（1M 基准）、300k → 30%
  assert.equal(cvt({ value: "65", to: "tokens" }), "650k");
  assert.equal(cvt({ value: "650000", to: "percent" }), "65");
  assert.equal(cvt({ value: "300k", to: "percent" }), "30");
  assert.equal(cvt({ value: "80", to: "tokens" }), "800k");
  // 基准取 lastBand.cw；缺 lastBand 按默认 1M
  assert.equal(cvt({ value: "65", to: "tokens", lastBand: { cw: 200000, pct: 50 } }), "130k");
  assert.equal(cvt({ value: "150000", to: "percent", lastBand: { cw: 300000, pct: 40 } }), "50");
  // 对侧合法域钳制：percent 下限 30（100k/1M=10%→30）、tokens 下限 100k（30%×128k=38.4k→100k）、percent 上限 99
  assert.equal(cvt({ value: "30", to: "tokens" }), "300k", "边界自洽：30%×1M=300k");
  assert.equal(cvt({ value: "100000", to: "percent" }), "30", "100k/1M=10% 钳到下限 30");
  assert.equal(cvt({ value: "99", to: "tokens", lastBand: { cw: 128000, pct: 60 } }), "126720", "99%×128k=126720 ≥100k 合法（不整除千位显裸数字）");
  assert.equal(cvt({ value: "30", to: "tokens", lastBand: { cw: 128000, pct: 60 } }), "100k", "30%×128k=38.4k 钳到 100k 下限");
  assert.equal(cvt({ value: "1000000", to: "percent", lastBand: { cw: 500000, pct: 80 } }), "99", "1M/500k=200% 钳到上限 99");
  // 空/非法保持原样（交状态行校验提示），不伪造数值
  assert.equal(cvt({ value: "", to: "tokens" }), "");
  assert.equal(cvt({ value: "abc", to: "tokens" }), "abc");
  assert.equal(cvt({ value: "5", to: "tokens" }), "5", "5 不在 percent 域：不换算");
  // 用户正在编辑输入框时不覆盖
  const editing = runHelpers();
  editing.node(".zu-ac-value").value = "65";
  editing.sandbox.document = { activeElement: editing.node(".zu-ac-value") };
  editing.sandbox.acConvertOnModeSwitch({ value: "tokens" });
  assert.equal(editing.node(".zu-ac-value").value, "65", "编辑中不覆盖");
  // 集成序列（真机实报回归锁）：委托分支是「先 sync 回显已保存真值，再换算」——
  // 先换算会被 sync 的配置回显抹回原值（65→切 Token 数仍显 65）
  const seq = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 65 } } } });
  seq.sandbox.syncAutoCompactInputs();
  assert.equal(seq.node(".zu-ac-value").value, "65");
  seq.sandbox.acConvertOnModeSwitch({ value: "tokens" });
  assert.equal(seq.node(".zu-ac-value").value, "650k", "sync 之后再换算：65%→650k 不被回显抹掉");
  const seqRev = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 650000 } } } });
  seqRev.sandbox.syncAutoCompactInputs();
  seqRev.sandbox.acConvertOnModeSwitch({ value: "percent" });
  assert.equal(seqRev.node(".zu-ac-value").value, "65", "反向：650k→65");
  // v445：换算后状态行同步重算——换算前的 sync 是按新模式校验旧值（65 不在 tokens 域），
  // 留下的「⚠ Token 数需 ≥100k」不得继续挂在已合法的 650k 旁（纯显示不一致，落盘不受影响）。
  // 复盘第 2 轮：面板 change 委托的 .zu-ac-mode 分支从源码原样切出来执行（行为验证，不再用正则锁接线）
  const modeBranch = sliceOverlay('      if (t2.classList.contains("zu-ac-mode")) {', '      if (t2.type === "checkbox") {');
  assert.ok(!/zu-ac-value|zu-lang/.test(modeBranch), "切片只含模式下拉分支");
  const seqSt = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 65 } } } });
  seqSt.sandbox.document.activeElement = seqSt.node(".zu-ac-mode");   // 切模式下拉时它持有焦点：sync 不覆写选中项
  seqSt.sandbox.window = { __zusageDiag: {} };
  seqSt.node(".zu-ac-mode").classes.add("zu-ac-mode");   // 委托按类名认控件
  seqSt.node(".zu-ac-mode").value = "tokens";
  seqSt.sandbox.syncAutoCompactInputs();
  assert.match(seqSt.node(".zu-ac-status").textContent, /Token 数需 ≥100k/, "前置：旧值 65 按新模式校验为非法");
  assert.equal(seqSt.node(".zu-ac-status").classes.has("zu-ac-warn"), true);
  vm.runInNewContext("function onPanelChange(t2) {\n" + modeBranch + "\n}", seqSt.sandbox);   // 分支以 return 结尾，包成函数才能跑
  seqSt.sandbox.onPanelChange(seqSt.node(".zu-ac-mode"));   // 等同用户切模式下拉触发的委托分支
  assert.equal(seqSt.sandbox.window.__zusageDiag.acPanelErr, undefined, "委托分支未落入 catch");
  assert.equal(seqSt.node(".zu-ac-value").value, "650k", "委托分支：sync → 换算");
  assert.doesNotMatch(seqSt.node(".zu-ac-status").textContent, /⚠/, "换算成合法值后提示消失（分支里重算了状态行）");
  assert.equal(seqSt.node(".zu-ac-status").classes.has("zu-ac-warn"), false);
});

test("v426：模式下拉回显、分模式校验与提交", () => {
  const cfg = { enabled: true, state: "applied", config: { enabled: true, thresholdTokens: 300000 } };
  /* 回显：tokens 配置 → select= tokens + 输入框 300k；default 配置 → select=percent + 输入框空 */
  const shown = runHelpers({ state: { enginePatch: cfg } });
  shown.sandbox.syncAutoCompactInputs();
  assert.equal(shown.node(".zu-ac-mode").value, "tokens", "tokens 配置回显下拉选中 Token 数");
  assert.equal(shown.node(".zu-ac-value").value, "300k", "tokens 配置回显规整形式");
  const blank = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true } } } });
  blank.sandbox.syncAutoCompactInputs();
  assert.equal(blank.node(".zu-ac-mode").value, "percent", "default 配置下拉显示百分比（留空=默认）");
  assert.equal(blank.node(".zu-ac-value").value, "");
  /* percent 模式非法值：状态行提示且不发起请求 */
  let sent = null;
  const gap = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  gap.sandbox.document.activeElement = gap.node(".zu-ac-value");   // 模拟输入中：非焦点时 sync 会用配置值覆写
  gap.sandbox.pluginRequest = (action, extra, done) => { sent = { action, extra }; };
  gap.sandbox.showSettingsFeedback = () => { };
  gap.node(".zu-ac-value").value = "500";
  gap.sandbox.syncAutoCompactInputs();
  assert.match(gap.node(".zu-ac-status").textContent, /30-99/);
  gap.sandbox.sendAutoCompactConfig();
  assert.equal(sent, null, "percent 模式非法值不发起请求");
  /* 切下拉到 tokens：同一值立即按新模式提示（select change 只重校验不提交；select 保持焦点=编辑态，回显守卫不回写） */
  gap.node(".zu-ac-mode").value = "tokens";
  gap.sandbox.document.activeElement = gap.node(".zu-ac-mode");
  gap.sandbox.syncAutoCompactInputs();
  assert.match(gap.node(".zu-ac-status").textContent, /100k/);
  /* tokens 模式 k 后缀提交且回执后回显规整形式 */
  const k = runHelpers({ state: { enginePatch: cfg } });
  k.sandbox.pluginRequest = (action, extra, done) => { sent = { action, extra }; done({ ok: true, config: { enabled: true, thresholdTokens: 300000 } }); };
  k.sandbox.showSettingsFeedback = () => { };
  k.sandbox.inactive = () => false;
  k.node(".zu-ac-mode").value = "tokens";
  k.node(".zu-ac-value").value = "300k";
  k.sandbox.sendAutoCompactConfig();
  assert.equal(JSON.stringify(sent), '{"action":"autocompact-config","extra":{"mode":"tokens","value":300000}}', "k 后缀按 tokens 提交");
  assert.equal(k.node(".zu-ac-value").value, "300k", "回执后回显规整形式");
  /* percent 模式照旧直提数字 */
  const pct = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  pct.sandbox.pluginRequest = (action, extra, done) => { sent = { action, extra }; done({ ok: true, config: { enabled: true, thresholdPercent: 85 } }); };
  pct.sandbox.showSettingsFeedback = () => { };
  pct.sandbox.inactive = () => false;
  pct.node(".zu-ac-mode").value = "percent";
  pct.node(".zu-ac-value").value = "85";
  pct.sandbox.sendAutoCompactConfig();
  assert.equal(JSON.stringify(sent), '{"action":"autocompact-config","extra":{"mode":"percent","value":85}}', "percent 模式直提数字");
});

test("v438：tokens 模式低于 100k 失焦自动钳 100k 回显并提交；非数字与 percent 非法仍提示不提交", () => {
  const clamp = (value, mode) => {
    let sent = null;
    const k = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true } } } });
    /* v438 复审（M3 存活变异）：桩不同步回执——回执回调末尾 syncAutoCompactInputs 会按主进程
     * 真值回写 "100k"，掩盖钳制分支的即时回显；去掉 done 后 shown 断言才真正锁 v438 行为 */
    k.sandbox.pluginRequest = (action, extra) => { sent = { action, extra }; };
    k.sandbox.showSettingsFeedback = () => { };
    k.sandbox.inactive = () => false;
    k.node(".zu-ac-mode").value = mode;
    k.node(".zu-ac-value").value = value;
    k.sandbox.sendAutoCompactConfig();
    return { sent, shown: k.node(".zu-ac-value").value };
  };
  const bare = clamp("65", "tokens");
  assert.equal(JSON.stringify(bare.sent), '{"action":"autocompact-config","extra":{"mode":"tokens","value":100000}}', "裸数字 65 钳 100000 提交");
  assert.equal(bare.shown, "100k", "输入框回显规整 100k");
  assert.equal(clamp("65k", "tokens").sent.extra.value, 100000, "65k 同样钳 100k");
  assert.equal(clamp("99999", "tokens").sent.extra.value, 100000, "99999 钳 100k");
  assert.equal(clamp("abc", "tokens").sent, null, "非数字不钳不提交");
  assert.equal(clamp("5", "percent").sent, null, "percent 模式非法不钳（域窄保持提示）");
});

test("v190：注入开关关闭（或主进程未加载）时数值行整行隐藏", () => {
  const off = runHelpers({ state: { enginePatch: { enabled: false, state: "off" } } });
  off.sandbox.syncAutoCompactInputs();
  assert.equal(off.fields.get(".zu-ac-value").__row.hidden, true, "开关关 → 数值行隐藏");
  const none = runHelpers({});
  none.sandbox.syncAutoCompactInputs();
  assert.equal(none.fields.get(".zu-ac-value").__row.hidden, true, "主进程未加载 → 隐藏");
  const on = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  on.sandbox.syncAutoCompactInputs();
  assert.equal(on.fields.get(".zu-ac-value").__row.hidden, false, "开启 → 显示");
});

test("阈值行的 hidden 必须覆盖面板 label 的 flex 布局", () => {
  assert.ok(source.includes(".zu-settings label[hidden]:has(> .zu-ac-pair){display:none}"));
});

test("源码契约：设置控件、动作路由与状态种子齐备", () => {
  for (const needle of ["zu-ac-enable", "zu-ac-value", "zu-ac-status", "zu-ac-hint",
    'pluginRequest("autocompact-patch"', "autocompact-config", "sendAutoCompactConfig"]) {
    assert.ok(source.includes(needle), "overlay.js 缺少 " + needle);
  }
  assert.ok(source.includes('class="zu-ac-mode"') && source.includes('value="tokens"'), "v426：模式下拉回归（percent/tokens 两项）");
  assert.match(source, /\.zu-ac-info\{display:flex;align-items:baseline;justify-content:space-between/);   // v192 两端对齐，「调整」居右
  assert.doesNotMatch(source, /\.zu-ac-info\{[^}]*margin/);   // v193 行上禁止任何 margin 声明（:where() 零权重的 space-y-3 会被类名权重压掉，间距必须整段交给容器）
  assert.match(source, /enginePatch: \(window\.__zusagePluginState && window\.__zusagePluginState\.enginePatch\) \|\| null/);   // 状态种子
  assert.match(source, /if \(s && s\.enginePatch && typeof s\.enginePatch === "object"\) state\.enginePatch = s\.enginePatch/);   // v172 纪律：__zusagePluginUpdate 拷贝行
  assert.match(source, /syncAutoCompactInputs\(\);\s*$/m);   // syncPanel 对账
});

test("sendAutoCompactConfig：留空提交 default，有值提交 percent；失败回执后回写主进程真值", () => {
  const requests = [];
  const { sandbox, node } = runHelpers({ state: { enginePatch: { enabled: true, state: "applied", config: { enabled: true, thresholdPercent: 70 } } } });
  sandbox.pluginRequest = (action, extra, done) => {
    requests.push({ action, extra });
    done({ ok: true, config: extra.mode === "default" ? { enabled: true } : { enabled: true, thresholdPercent: Number(extra.value) } });
    return "req-1";
  };
  sandbox.showSettingsFeedback = () => { };
  sandbox.inactive = () => false;
  node(".zu-ac-value").value = "";
  sandbox.sendAutoCompactConfig();
  assert.equal(JSON.stringify(requests[requests.length - 1]), '{"action":"autocompact-config","extra":{"mode":"default"}}', "留空=default（value undefined 不上线）");
  assert.equal(node(".zu-ac-value").value, "");
  node(".zu-ac-value").value = "85";
  sandbox.sendAutoCompactConfig();
  assert.equal(JSON.stringify(requests[requests.length - 1]), '{"action":"autocompact-config","extra":{"mode":"percent","value":85}}', "有值=percent");
  assert.equal(node(".zu-ac-value").value, "85", "成功回执后显示主进程归一值");
  // 失败回执：数值回滚为主进程现值（v194 起越界值在客户端已被拒，此处用合法值走服务端拒绝）
  sandbox.pluginRequest = (action, extra, done) => { done({ ok: false, error: "invalid value for percent" }); };
  node(".zu-ac-value").value = "50";
  sandbox.sendAutoCompactConfig();
  assert.equal(node(".zu-ac-value").value, "85", "失败回滚为主进程现值");
});
