"use strict";
/* 压缩模型引擎补丁回归：在不启动 ZCode、不发真实请求的前提下，
 * 从本机 4.2.1 原版引擎提取真实 compactActiveConversationImpl 函数体，打补丁后在 vm 沙箱里跑模拟模型。
 * 验证：手动/自动/超窗统一选模、思考档位、失败回退、用户取消不回退、摘要后恢复仍用主模型、无损还原。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const vm = require("vm");

const ep = require("../engine-patch.cjs");
const target421 = ep.ENGINE_TARGETS.find((x) => x.build === "4.2.1");
const summary = target421.summary;

function sha256hex(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

/* 从压缩 bundle 中提取命名函数源码（跳过字符串字面量括号，按参数圆括号配平找函数体起点） */
function extractFn(src, sig) {
  const start = src.indexOf(sig);
  if (start < 0) throw new Error("fn not found: " + sig);
  let pd = 0, bodyStart = -1;
  for (let i = src.indexOf("(", start); i < src.length; i++) {
    if (src[i] === "(") pd++;
    else if (src[i] === ")") { pd--; if (pd === 0) { bodyStart = src.indexOf("{", i); break; } }
  }
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") {
      const q = c; i++;
      for (; i < src.length; i++) {
        if (src[i] === "\\") { i++; continue; }
        if (src[i] === q) break;
      }
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error("unterminated function");
}

/* 提取宿主 4.2.1 的 JRc 源码并剥除本插件已注入的补丁段（兼容剥除上一迭代替换体），不依赖装机补丁状态 */
const PREV_SUMMARY_REPLACEMENTS = [
  '$=this.getToolRegistry(),W=fEe(Mpe(this,l)),__zsl0=l,__zoriginW=W,__zsmFb=0;',
  'for(;;)try{let __z0=(l=(__zsmFb?__zsl0:function(){try{var c=globalThis.__zusageCompactSummaryModel&&globalThis.__zusageCompactSummaryModel(),s=c&&c.providerId&&c.modelId?{providerId:String(c.providerId),modelId:String(c.modelId)}:null,v=c&&(c.reasoningLevel||c.defaultLevel);if(!s)return __zsl0;if(v)s.options={reasoningLevel:String(v)};var m=zk(this,{selection:s});return m||__zsl0}catch(e){return __zsl0}}.call(this)),W=(l===__zsl0?__zoriginW:fEe(Mpe(this,l))),j=(o.getContinuationTools?.()??this.getTools(l)),0),X=this.latestConversationMessageId',
  'l=__zsl0;let gt=dyi(this,ie,Y),Ve=gt,',
  'catch(X){if(l!==__zsl0&&!Rg(X,o.abortSignal)){__zsmFb=1;continue}if(i===hd.Auto',
];
function cleanEngineSource() {
  const p = path.join(process.env.LOCALAPPDATA || "", "Programs", "ZCode", "resources", "glm", "zcode.cjs");
  if (!fs.existsSync(p)) return null;
  let cur = fs.readFileSync(p, 'utf8');
  const st = ep.stripSummaryPatchFromText(cur, summary);
  if (st.error) return null;
  cur = st.output;
  const proList = [ep.PROLOGUE, ep.PROLOGUE_CAP_V2, ep.PROLOGUE_BASE, ep.PROLOGUE_V1, ep.PROLOGUE_V2].slice().sort((a, b) => b.length - a.length);
  for (const pro of proList) { if (cur.includes('\n' + pro)) { cur = cur.replace('\n' + pro, ''); break; } }
  return cur.replace(target421.replacement, () => target421.anchor);
}
function loadCleanBundle() {
  const cur = cleanEngineSource();
  if (!cur || sha256hex(cur) !== target421.engineSha256) return null;
  return cur;
}

/* 4.2.3／4.2.4 原版：macOS 安装备份（.pre-acthreshold-* 即装钩子前的原版）或未装钩子的当前引擎，按登记 sha 认。 */
function loadCleanMacBundle(build) {
  const target = ep.ENGINE_TARGETS.find((x) => x.build === build);
  const macResources = "/Applications/ZCode.app/Contents/Resources/glm";
  const candidates = [path.join(process.env.LOCALAPPDATA || "", "Programs", "ZCode", "resources", "glm", "zcode.cjs"),
    path.join(macResources, "zcode.cjs"),
    ...(() => { try { return fs.readdirSync(macResources).filter((f) => f.startsWith(".pre-acthreshold-")).map((f) => path.join(macResources, f)); } catch { return []; } })()];
  for (const p of candidates) {
    try {
      const cur = fs.readFileSync(p, "utf8");
      if (sha256hex(cur) === target.engineSha256) return cur;
    } catch { /* 换下一候选 */ }
  }
  return null;
}
const loadClean423Bundle = () => loadCleanMacBundle("4.2.3");
const loadClean424Bundle = () => loadCleanMacBundle("4.2.4");
/* 锚点所在的整个 async 函数（从锚点向前找最近的 `async function NAME(`，按花括号配平截到函数体结束；跳过字符串字面量） */
function extractEnclosingAsyncFn(src, innerIdx) {
  const head = src.lastIndexOf("async function ", innerIdx);
  if (head < 0) throw new Error("no enclosing async function");
  let i = src.indexOf("(", head), pd = 0;
  for (; i < src.length; i++) { if (src[i] === "(") pd++; else if (src[i] === ")") { pd--; if (pd === 0) break; } }
  const bodyStart = src.indexOf("{", i);
  let depth = 0;
  for (let j = bodyStart; j < src.length; j++) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") { const q = c; j++; for (; j < src.length; j++) { if (src[j] === "\\") { j++; continue; } if (src[j] === q) break; } continue; }
    if (c === "{") depth++; else if (c === "}") { depth--; if (depth === 0) return src.slice(head, j + 1); }
  }
  throw new Error("unterminated function");
}
/* 替换体自由标识符守卫：替换体（去掉自成一体的选模 IIFE）引用的每个标识符都必须在原版压缩函数里出现过——
 * 混淆名逐构建轮换（4.2.4：取消谓词 Rg→Pg），照搬上一构建的替换体会引用压缩作用域里不存在的名字。 */
const JS_KEYWORDS = new Set(["var", "let", "function", "return", "try", "catch", "continue", "if", "this", "globalThis", "String", "true", "false", "null", "undefined", "typeof", "new", "throw"]);
function assertReplacementIdentsSeen(rep, seen, where) {
  const outside = rep.replace(/function\(\)\{try\{.*?\}\.call\(this\)/, "0");
  for (const id of outside.match(/[A-Za-z_$][\w$]*/g) || []) {
    if (id.startsWith("__z") || JS_KEYWORDS.has(id)) continue;
    assert.ok(seen.has(id), where + "：替换体引用的 " + id + " 在原版压缩函数里不存在（混淆名轮换？）");
  }
}
function loadCleanFn() {
  const cur = loadCleanBundle();
  if (!cur) return null;
  const fn = extractFn(cur, 'async function JRc(');
  return fn.includes('__zsmFb') ? null : fn;
}

/* 最小 runtime / 依赖桩：只拦截模型请求与事件记录，压缩主流程、保留段选择、附件组装、
 * 上下文恢复、catch/continue 与 finally 全部执行提取出来的真实宿主代码。 */
function makeRunner(fnSrc, summaryCfg, bundle, opts = {}) {
  // 取消判定谓词的混淆名随构建轮换（4.2.1/4.2.3=Rg，4.2.4=Pg）：按被测替换体所用之名打桩，另一名不定义——替换体引错名字会在 catch 里抛 ReferenceError
  const cancelName = opts.cancelName || "Rg";
  const calls = [];
  const behavior = { fails: {}, inputSizes: [] };
  const models = [
    ["magpie", "gpt-6.3-astra", ["low", "high"]],
    ["other", "glm-5.4", ["high"]],
    ["zai", "glm-5.4", ["low", "medium"]],
    ["zai", "plain", ["disabled"]],
  ].map(([providerId, modelId, values]) => ({ providerId, modelId, config: {
    optionSpecs: { reasoningLevel: { values } }, properties: { contextWindow: 272000 },
  } }));
  // 实机回归直接使用宿主的目录投影和档位校验；无宿主的夹具也不允许工厂自行补档。
  const host = bundle && vm.runInNewContext(`({catalog: ${extractFn(bundle, "function VBi(")}, validate: ${extractFn(bundle, "function Qye(")}})`);
  const providers = [...new Set(models.map((m) => m.providerId))].map((providerId) => ({
    providerId, models: models.filter((m) => m.providerId === providerId),
  }));
  const modelCatalogPort = host ? host.catalog({ registry: { getView: () => ({ providers }) }, currentSelection: () => SESSION_MODEL }) : {
    listModels: () => models.map(({ providerId, modelId, config }) => ({
      providerId, modelId, defaultReasoningLevel: config.optionSpecs.reasoningLevel.values.at(-1),
    })),
  };
  function validate(sel) {
    const model = models.find((m) => m.providerId === sel.providerId && m.modelId === sel.modelId);
    if (!model || !(host ? host.validate(model, sel).ok : model.config.optionSpecs.reasoningLevel.values.includes(sel.options?.reasoningLevel))) {
      throw new Error("factory rejected");
    }
  }
  const sandbox = {
    console, Date, Promise, Object, Number, String, Boolean, Math, Error, Array, JSON, Map, Set, WeakSet,
    crypto: { randomUUID: () => "uuid-" + Math.random().toString(36).slice(2) },
    Th: { Started: "started", Completed: "completed", Retrying: "retrying", Skipped: "skipped" },
    He: { TurnComplete: "turn", CompactCompleted: "compact_completed", CompactStarted: "compact_started", ModelRequest: "model_request", ModelComplete: "model_complete", CompactBoundary: "compact_boundary" },
    hd: { Manual: "manual", Auto: "auto", Reactive: "reactive" },
    Lae: "Agent",
    behavior, modelCatalogPort, validate,
    recordCall: (entry) => calls.push(entry),
  };
  if (summaryCfg !== undefined) sandbox.__zusageCompactSummaryModel = () => summaryCfg;

  const prelude = [
    "var yyi=3;",
    "function ku(s){ if(s && s.aborted){ var e=new Error('aborted'); e.__cancel=true; throw e; } }",
    "function dWe(i){ return i; }",
    "function GMt(i){ return i; }",
    "function zk(self, input){ var sel = input.selection; validate(sel); return { providerId: sel.providerId, modelId: sel.modelId, options: sel.options, properties: { contextWindow: 272000, inputFormat: {} }, optionSpecs: { maxOutputTokens: { max: 32000 } } }; }",
    "function bpe(){ return false; }",
    "function lWe(o){ return { shouldPreserveRecent: o.trigger !== 'manual', groups: [o.entries.slice(0, -2), o.entries.slice(-2)] }; }",
    "function YRc(o){ var src = o.activeEntries || o.entries || []; var keep = o.trigger === 'manual' ? [] : src.slice(-2); return { entriesForSummary: keep.length ? src.slice(0, -2) : src, preservedEntries: keep, groupsPreserved: keep.length ? 1 : 0 }; }",
    "function EEe(x){ return x; }",
    "function LEe(x){ return EEe(x); }",
    "function AEe(){ return 237000; }",
    "var __seq = 0;",
    "function Fl(){ return 'msg' + (++__seq); }",
    "function Pl(){ return 'part' + (++__seq); }",
    "function r(f){ return f; }",
    "function mee(){ return true; }",
    "function kVe(self, type, payload){ self.timeline.push({ type: type, status: payload && payload.status }); }",
    "function Mpe(self, l){ return { contextWindow: l.properties.contextWindow, maxOutputTokens: l.optionSpecs.maxOutputTokens.max }; }",
    "function zpe(self, l){ return Mpe(self, l); }",
    "function mEe(c){ return Math.min(c.maxOutputTokens, Math.max(21000, Math.floor(c.contextWindow * 0.08))); }",
    "function fEe(c){ return c.contextWindow - mEe(c); }",
    "function SEe(c){ return fEe(c); }",
    "function XRc(self, l){ return mEe(Mpe(self, l)); }",
    "function FS(t, x){ return t || {}; }",
    "function nMt(){ return 'SUMMARIZE'; }",
    "function D7n(){ return null; }",
    "function N7n(o){ return o.cause.tooLong ? o.entriesForSummary.slice(2) : null; }",
    "function ZRc(i){ return i !== 'auto'; }",
    "function J5(self, t){ behavior.inputSizes.push(t.entries.length); return { request: { messages: [{ role: 'user', content: 'history-for-' + t.model.providerId }], tools: t.tools, toolSearchEnabled: false } }; }",
    "function MEe(m){ return { messages: m, capabilityProjection: {}, mediaBudgetProjection: {} }; }",
    "function l2t(){} function u2t(){} function gai(m){ return { messages: m }; } function _ai(){}",
    "function HRc(){ return null; } function ar(t){ return t; } function Gk(){ return null; }",
    "async function myi(e){ recordCall({ providerId: e.model.providerId, modelId: e.model.modelId, level: e.model.options.reasoningLevel, maxOut: e.request.maxOutputTokens }); var key = e.model.providerId + '/' + e.model.modelId; var b = behavior.fails[key]; if(b && b.remaining > 0){ b.remaining--; if(b.tooLong){ b.tooLong=false; throw Object.assign(new Error('too long'), { tooLong: true }); } if(b.abort){ b.abort(); var ce = new Error('cancelled'); ce.__cancel = true; throw ce; } var err = new Error('provider down'); err.retryable = true; throw err; } return { text: '<summary>by ' + key + '</summary>', finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 20, reasoningTokens: 0 }, content: [{ type: 'text', text: 'ok' }] }; }",
    "async function DE(){} function " + cancelName + "(e, s){ return !!(s && s.aborted) || !!(e && e.__cancel); }",
    "function XAt(){ return false; } function t2(err){ return !!err.tooLong; }",
    "function BWn(o){ var e = new Error((o.cause && o.cause.message) || 'too long'); e.retryable = true; return e; }",
    "function lyi(){ return null; } function uyi(){} function dyi(self, r){ return r.text; }",
    "function xvi(self, r){ return dyi(self, r); }",
    "async function IYo(){ return null; } async function T7n(){ return { entries: [], readFileStateEntries: [] }; } async function cpi(){ return null; }",
    "function lpi(){ return null; } function V3o(){ return []; } function NCt(){ return { boundaryId: 'b1' }; } function dMt(){ return 'b1'; }",
    "function H3o(){ return false; } function NEe(){ return null; } function QWe(){ return null; } function YWe(){ return null; } function Ppi(){ return []; }",
    "function Ipi(){ return []; } async function f9n(){ return []; } function $si(){ return true; } function zMt(){ return null; }",
    "async function l0i(){ return { hasContext: false }; } function iyi(){ return []; } function dEt(){ return false; } function _u(){ return {}; }",
    "function sMt(v){ return v; } async function lai(){ return { keptMessageCount: 0 }; } function R7n(){ return 0; } function Ln(x){ return x; }",
    "function fai(p, lo, o){ return (o.preservedEntries || []).concat([{ message: { role: 'user', content: lo.content } }]); }",
    "function uMt(u){ return u; } function lMt(x){ return x; } function u0i(){} function H2t(a, b){ return b; }",
    "function GRc(t){ if(t.hasError) throw t.error; } function I7n(){} function upi(){} function ww(){} function BNt(){}",
    "function Ndi(){ return false; } function mT(e, o){ recordCall({ phase: 'context-rebuild', modelId: o.model && o.model.modelId }); return o.turnRequestEntries; } function Epe(){}",
    "function KRc(){ return true; } function JMt(){ return 'retry'; }",
    "function BV(){ return {}; } function iyi(){ return []; } function uMt(u){ return u; } function BV2(){ return 0; }",
    fnSrc,
    "this.runCompact = function(opts) {",
    "  var runtime = {",
    "    config: { compact: {}, taskType: 'main', toolSearch: {}, envInfo: {} },",
    "    messageHistory: { borrowReadOnlyRuntimeEntries: function(){ return opts.history; }, replaceMessages: function(v){ this.replaced = v; } },",
    "    runtimeTaskRegistry: { all: function(){ return []; } },",
    "    modelCatalogPort: modelCatalogPort,",
    "    getSessionModelSelection: function(){ return opts.sessionModel; },",
    "    getTools: function(m){ return [{ name: 'Read', forModel: m.providerId }]; },",
    "    getToolRegistry: function(){ return new Map(); },",
    "    createEvent: function(type, payload){ return { type: type, payload: payload }; },",
    "    appendEvent: async function(event){ if(behavior.failBoundary && event.type === He.CompactBoundary){ behavior.failBoundary=false; throw new Error('boundary failed'); } },",
    "    buildCompactTimelinePayload: function(d, x){ return Object.assign({}, d, x); },",
    "    finishCompactTimelineFailure: async function(){},",
    "    persistCompactSummary: async function(id, content, raw, Di, tr, extra){ this.__summary = content; recordCall({ phase: 'persist-summary-model', modelId: extra && extra.model && extra.model.modelId }); },",
    "    createModelStatusSink: function(){ return null; },",
    "    extractToolCallsFromResult: function(){ return []; },",
    "    mcpServerStatusFacts: {}, timeline: [], branchGeneration: 1, contextInitialized: false,",
    "    now: function(){ return new Date(1700000000000); }, initializeMcp: async function(){},",
    "  };",
    "  return JRc.call(runtime, null, {}, [], opts).then(function(res){ return { res: res, runtime: runtime }; });",
    "};",
  ].join("\n");

  vm.runInNewContext(prelude, sandbox, { filename: "compact-model-sandbox.js" });
  return {
    run(opts) { return sandbox.runCompact(opts); },
    calls,
    behavior,
  };
}

const HISTORY = [
  { message: { role: "user", content: "u1" } },
  { message: { role: "assistant", content: "a1" } },
  { message: { role: "user", content: "u2" } },
  { message: { role: "assistant", content: "a2" } },
];
const SESSION_MODEL = { providerId: "magpie", modelId: "gpt-6.3-astra", options: { reasoningLevel: "high" } };

test("摘要模型补丁：往返字节级一致，锚点不全时 fail-closed", (t) => {
  const clean = loadCleanFn();
  if (!clean) { t.skip("本机未找到干净 4.2.1 引擎，跳过 bundle 实码用例"); return; }
  const bundle = loadCleanBundle();
  assert.ok(bundle, "干净 4.2.1 完整引擎字节就绪");
  const built = ep.applySummaryPatchToText(bundle, summary);
  assert.equal(built.error, undefined);
  assert.ok(summary.replacements.every((rep) => built.output.split(rep).length === 2));
  assert.ok(built.output.includes(summary.prologue), "独立配置 hook 已注入引擎文件头");
  assert.equal(ep.stripSummaryPatchFromText(built.output, summary).output, bundle, "逆还原逐字节等于原版");
  assert.equal(ep.applySummaryPatchToText(built.output, summary).error, "summary_already_patched");
  const broken = bundle.replace(summary.anchors[3], "");
  assert.ok(ep.applySummaryPatchToText(broken, summary).error);
});

test("严格工厂：按提供商和模型取默认档，显式档优先，同模型不同档仍独立选模", async () => {
  // 最小压缩循环执行真实替换体，CI 没有本机 4.2.1 时也覆盖选模。
  const [init, loop, , onError] = summary.replacements;
  const compact = `async function JRc(e,t,n,o){
    let i=o.trigger,l=zk(this,{selection:this.getSessionModelSelection()}),j,${init}
    ${loop};return await myi({model:l,request:{}})}${onError})throw X;throw X}
  }`;
  for (const [cfg, modelId, level] of [
    [{ providerId: "zai", modelId: "glm-5.4" }, "glm-5.4", "medium"],
    [{ providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" }, "glm-5.4", "low"],
    [{ providerId: "zai", modelId: "plain" }, "plain", "disabled"],
    [{ providerId: "magpie", modelId: SESSION_MODEL.modelId }, SESSION_MODEL.modelId, "high"],
    [{ providerId: "missing", modelId: "glm-5.4" }, SESSION_MODEL.modelId, "low"],
  ]) {
    const r = makeRunner(compact, Object.freeze(cfg));
    await r.run({ trigger: "manual", sessionModel: { ...SESSION_MODEL, options: { reasoningLevel: "low" } } });
    assert.deepEqual(r.calls.map((c) => [c.modelId, c.level]), [[modelId, level]]);
  }
});

test("4.2.3 替换体：同一组选模/档位语义在轮换符号下成立", async () => {
  // 与上方 4.2.1 兜底同表复跑 4.2.3 替换体；CI 没有本机 4.2.3 原版也覆盖选模。
  const s423 = ep.ENGINE_TARGETS.find((x) => x.build === "4.2.3").summary;
  const [init, loop, , onError] = s423.replacements;
  const compact = `async function JRc(e,t,n,o){
    let i=o.trigger,l=zk(this,{selection:this.getSessionModelSelection()}),j,${init}
    ${loop};return await myi({model:l,request:{}})}${onError})throw X;throw X}
  }`;
  for (const [cfg, modelId, level] of [
    [{ providerId: "zai", modelId: "glm-5.4" }, "glm-5.4", "medium"],
    [{ providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" }, "glm-5.4", "low"],
    [{ providerId: "zai", modelId: "plain" }, "plain", "disabled"],
    [{ providerId: "magpie", modelId: SESSION_MODEL.modelId }, SESSION_MODEL.modelId, "high"],
    [{ providerId: "missing", modelId: "glm-5.4" }, SESSION_MODEL.modelId, "low"],
  ]) {
    const r = makeRunner(compact, Object.freeze(cfg));
    await r.run({ trigger: "manual", sessionModel: { ...SESSION_MODEL, options: { reasoningLevel: "low" } } });
    assert.deepEqual(r.calls.map((c) => [c.modelId, c.level]), [[modelId, level]]);
  }
});

test("4.2.4 替换体：选模/档位语义与失败回退／取消不回退在取消谓词 Pg 下成立", async () => {
  // 4.2.4 的取消判定谓词由 Rg 轮换为 Pg：桩只定义 Pg；替换体若仍引 Rg，catch 内抛 ReferenceError、回退链全断
  const s424 = ep.ENGINE_TARGETS.find((x) => x.build === "4.2.4").summary;
  const [init, loop, , onError] = s424.replacements;
  assert.ok(onError.includes("!Pg(Y,o.abortSignal)"), "4.2.4 的 catch 替换体用原生同名的取消谓词 Pg");
  const compact = `async function JRc(e,t,n,o){
    let i=o.trigger,l=zk(this,{selection:this.getSessionModelSelection()}),j,x=[],k=[],T=0,v,_={preservedEntries:[]},${init}
    ${loop};return await myi({model:l,request:{}})}${onError})throw X;throw X}
  }`;
  for (const [cfg, modelId, level] of [
    [{ providerId: "zai", modelId: "glm-5.4" }, "glm-5.4", "medium"],
    [{ providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" }, "glm-5.4", "low"],
    [{ providerId: "zai", modelId: "plain" }, "plain", "disabled"],
    [{ providerId: "magpie", modelId: SESSION_MODEL.modelId }, SESSION_MODEL.modelId, "high"],
    [{ providerId: "missing", modelId: "glm-5.4" }, SESSION_MODEL.modelId, "low"],
  ]) {
    const r = makeRunner(compact, Object.freeze(cfg), undefined, { cancelName: "Pg" });
    await r.run({ trigger: "manual", sessionModel: { ...SESSION_MODEL, options: { reasoningLevel: "low" } } });
    assert.deepEqual(r.calls.map((c) => [c.modelId, c.level]), [[modelId, level]]);
  }
  const r2 = makeRunner(compact, { providerId: "zai", modelId: "glm-5.4" }, undefined, { cancelName: "Pg" });
  r2.behavior.fails["zai/glm-5.4"] = { remaining: 2 };
  await r2.run({ trigger: "auto", history: HISTORY, sessionModel: SESSION_MODEL });
  assert.deepEqual(r2.calls.filter((c) => c.providerId).map((c) => c.providerId), ["zai", "magpie"], "独立模型非取消失败：回退主模型一次");
  const ac = new AbortController();
  const r3 = makeRunner(compact, { providerId: "zai", modelId: "glm-5.4" }, undefined, { cancelName: "Pg" });
  r3.behavior.fails["zai/glm-5.4"] = { remaining: 2, abort: () => ac.abort() };
  await assert.rejects(r3.run({ trigger: "auto", history: HISTORY, sessionModel: SESSION_MODEL, abortSignal: ac.signal }));
  assert.deepEqual(r3.calls.filter((c) => c.providerId).map((c) => c.providerId), ["zai"], "用户取消：不回退重试");
});

test("4.2.4 原版摘要补丁：往返字节级一致；替换体自由标识符都在原版压缩函数里（Rg→Pg 轮换守卫）", (t) => {
  const bundle = loadClean424Bundle();
  if (!bundle) { t.skip("本机未找到干净 4.2.4 引擎原版"); return; }
  const s424 = ep.ENGINE_TARGETS.find((x) => x.build === "4.2.4").summary;
  const built = ep.applySummaryPatchToText(bundle, s424);
  assert.equal(built.error, undefined);
  assert.ok(s424.replacements.every((rep) => built.output.split(rep).length === 2));
  assert.ok(built.output.includes(s424.prologue), "独立配置 hook 已注入引擎文件头");
  assert.equal(ep.stripSummaryPatchFromText(built.output, s424).output, bundle, "逆还原逐字节等于原版");
  assert.equal(ep.applySummaryPatchToText(built.output, s424).error, "summary_already_patched");
  const broken = bundle.replace(s424.anchors[3], "");
  assert.ok(ep.applySummaryPatchToText(broken, s424).error);
  const fn = extractEnclosingAsyncFn(bundle, bundle.indexOf(s424.anchors[0]));
  assert.ok(s424.anchors.every((a) => fn.includes(a)), "四锚同在一个压缩函数里");
  const seen = new Set(fn.match(/[A-Za-z_$][\w$]*/g));
  s424.replacements.forEach((rep, i) => assertReplacementIdentsSeen(rep, seen, "4.2.4 替换体 " + i));
  assert.ok(!seen.has("Rg") && seen.has("Pg"), "原版压缩函数的取消谓词是 Pg、不是 4.2.3 的 Rg");
  assert.ok(bundle.includes("function zk("), "选模工厂 zk 仍在引擎里");
});

test("4.2.3 原版摘要补丁：往返字节级一致（本机安装备份即干净原版）", (t) => {
  const bundle = loadClean423Bundle();
  if (!bundle) { t.skip("本机未找到干净 4.2.3 引擎原版"); return; }
  const s423 = ep.ENGINE_TARGETS.find((x) => x.build === "4.2.3").summary;
  const built = ep.applySummaryPatchToText(bundle, s423);
  assert.equal(built.error, undefined);
  assert.ok(s423.replacements.every((rep) => built.output.split(rep).length === 2));
  assert.ok(built.output.includes(s423.prologue), "独立配置 hook 已注入引擎文件头");
  assert.equal(ep.stripSummaryPatchFromText(built.output, s423).output, bundle, "逆还原逐字节等于原版");
  assert.equal(ep.applySummaryPatchToText(built.output, s423).error, "summary_already_patched");
  const broken = bundle.replace(s423.anchors[3], "");
  assert.ok(ep.applySummaryPatchToText(broken, s423).error);
});

test("手动/自动/超窗压缩统一用指定模型和档位，原生恢复段使用会话主模型", async (t) => {
  const clean = loadCleanFn();
  if (!clean) { t.skip("本机未找到干净 4.2.1 引擎"); return; }
  const cleanBundle = loadCleanBundle();
  if (!cleanBundle) { t.skip("本机未找到干净 4.2.1 完整引擎"); return; }
  const patched = extractFn(ep.applySummaryPatchToText(cleanBundle, summary).output, "async function JRc(");
  for (const trigger of ["manual", "auto", "reactive"]) {
    const r0 = makeRunner(clean, null);
    const base = await r0.run({ trigger, history: HISTORY, sessionModel: SESSION_MODEL });
    assert.equal(r0.calls.filter((c) => c.providerId).length, 1);
    assert.equal(r0.calls[0].providerId, "magpie");

    const r1 = makeRunner(patched, null);
    await r1.run({ trigger, history: HISTORY, sessionModel: SESSION_MODEL });
    assert.equal(JSON.stringify(r1.calls.filter((c) => c.providerId)), JSON.stringify(r0.calls.filter((c) => c.providerId)), "跟随会话模型时行为与原版完全一致（含输出预算与档位）");

    const r2 = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4" }, cleanBundle);
    const res = await r2.run({ trigger, history: HISTORY, sessionModel: SESSION_MODEL });
    assert.equal(res.res.outcome, "compacted");
    assert.equal(r2.calls.filter((c) => c.providerId).length, 1);
    assert.equal(r2.calls[0].providerId, "zai");
    assert.equal(r2.calls[0].modelId, "glm-5.4");
    assert.equal(r2.calls[0].level, "medium", "未指定思考强度时使用目标模型默认档，而非会话档位");
    assert.ok(res.runtime.__summary.includes("zai/glm-5.4"), "落库摘要来自指定压缩模型");
    assert.ok(res.runtime.messageHistory.replaced.length > 0, "原生上下文替换完成");
    const persistCalls = r2.calls.filter((c) => c.phase === "persist-summary-model");
    assert.equal(persistCalls.length, 1, "压缩持久化被调用一次");
    assert.equal(persistCalls[0].modelId, "gpt-6.3-astra", "持久化压缩边界记录的必须是会话主模型而非摘要模型");
    const rebuildCalls = r2.calls.filter((c) => c.phase === "context-rebuild");
    for (const rc of rebuildCalls) assert.equal(rc.modelId, "gpt-6.3-astra", "压缩后上下文重建必须仍用会话主模型");
  }

  const low = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
  await low.run({ trigger: "auto", history: HISTORY, sessionModel: SESSION_MODEL });
  assert.equal(low.calls.find((c) => c.providerId).level, "low");
});

test("独立模型创建或请求失败自动回退会话模型；用户取消不回退重试", async (t) => {
  const clean = loadCleanFn();
  if (!clean) { t.skip("本机未找到干净 4.2.1 引擎"); return; }
  const cleanBundle = loadCleanBundle();
  if (!cleanBundle) { t.skip("本机未找到干净 4.2.1 完整引擎"); return; }
  const patched = extractFn(ep.applySummaryPatchToText(cleanBundle, summary).output, "async function JRc(");

  // 1. 工厂拒绝模型（未登录/已下架）→ 回退主模型
  const r1 = makeRunner(patched, { providerId: "missing", modelId: "x", reasoningLevel: "low" });
  const res1 = await r1.run({ trigger: "manual", history: HISTORY, sessionModel: SESSION_MODEL });
  assert.equal(res1.res.outcome, "compacted");
  assert.deepEqual(r1.calls.filter((c) => c.providerId).map((c) => c.providerId), ["magpie"], "工厂拒绝时不向无效模型发请求");

  // 2. 自动压缩指定模型请求失败 → 回退主模型一次
  const r2 = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4" });
  r2.behavior.fails["zai/glm-5.4"] = { remaining: 2 };
  const res2 = await r2.run({ trigger: "auto", history: HISTORY, sessionModel: SESSION_MODEL });
  assert.equal(res2.res.outcome, "compacted");
  assert.deepEqual(r2.calls.filter((c) => c.providerId).map((c) => c.providerId), ["zai", "magpie"]);

  // 3. 用户取消：绝不回退重试
  const ac = new AbortController();
  const r3 = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4" });
  r3.behavior.fails["zai/glm-5.4"] = { remaining: 2, abort: () => ac.abort() };
  await assert.rejects(r3.run({ trigger: 'auto', history: HISTORY, sessionModel: SESSION_MODEL, abortSignal: ac.signal }));
  assert.equal(JSON.stringify(r3.calls.filter((c) => c.providerId).map((c) => c.providerId)), JSON.stringify(["zai"]), "取消后不得再向主模型发起回退请求");
});

test("独立模型裁剪后失败，主模型从初始分段重新压缩", async (t) => {
  const bundle = loadCleanBundle();
  if (!bundle) return t.skip("本机未找到干净 4.2.1 引擎");
  const patched = extractFn(ep.applySummaryPatchToText(bundle, summary).output, "async function JRc(");
  const runner = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4" });
  runner.behavior.fails["zai/glm-5.4"] = { remaining: 2, tooLong: true };
  await runner.run({ trigger: "manual", history: HISTORY, sessionModel: SESSION_MODEL });
  assert.deepEqual(runner.calls.filter((c) => c.providerId).map((c) => c.providerId), ["zai", "zai", "magpie"]);
  assert.deepEqual(runner.behavior.inputSizes, [4, 2, 4]);
});

test("摘要已保存后边界事件失败，不再向会话模型重复请求和保存", async (t) => {
  const bundle = loadCleanBundle();
  if (!bundle) return t.skip("本机未找到干净 4.2.1 引擎");
  const patched = extractFn(ep.applySummaryPatchToText(bundle, summary).output, "async function JRc(");
  const runner = makeRunner(patched, { providerId: "zai", modelId: "glm-5.4" });
  runner.behavior.failBoundary = true;
  await assert.rejects(runner.run({ trigger: "manual", history: HISTORY, sessionModel: SESSION_MODEL }), /boundary failed/);
  assert.deepEqual(runner.calls.filter((c) => c.providerId).map((c) => c.providerId), ["zai"]);
  assert.equal(runner.calls.filter((c) => c.phase === "persist-summary-model").length, 1);
});

test("normalizeSummaryModel 与 autocompact.json 写入保留阈值字段、可逆开关", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-cfg-"));
  try {
    fs.mkdirSync(path.join(root, "glm"), { recursive: true });
    fs.writeFileSync(path.join(root, "glm", "zcode.cjs"), '"use strict";var x=1;');
    const p = ep.createEnginePatcher({ runtime: root, resourcesPath: root, isEnabled: () => true });
    fetchFixtureCatalog(t, p);
    // 直接预写一份阈值配置
    fs.writeFileSync(p.configPath, JSON.stringify({ enabled: true, thresholdPercent: 85 }));
    const saved = p.writeConfig("summary-model", { providerId: "zai", modelId: "glm-5.4" });
    assert.equal(saved.thresholdPercent, 85, "改压缩模型不得清掉已设置的阈值百分比");
    assert.deepEqual(saved.summaryModel, { providerId: "zai", modelId: "glm-5.4" });
    assert.equal("reasoningLevel" in saved.summaryModel, false, "未指定档位时不写入、也不自动补默认档");
    // 写阈值也不得抹掉 summaryModel
    p.writeConfig("tokens", 300000);
    assert.deepEqual(p.readSummaryModel(), saved.summaryModel, "改阈值不得清掉压缩模型");
    assert.equal(p.status().summaryModel.modelId, "glm-5.4");
    // 显式档位照常保存
    const explicit = p.writeConfig("summary-model", { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
    assert.deepEqual(explicit.summaryModel, { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
    // 切回默认清空 summaryModel，阈值保持
    const cleared = p.writeConfig("summary-model", null);
    assert.equal(cleared.summaryModel, undefined);
    assert.equal(cleared.thresholdTokens, 300000);
    assert.equal(p.readSummaryModel(), null);
    // 非法输入拒绝
    assert.throws(() => p.writeConfig("summary-model", { providerId: "bad path", modelId: "x" }), /invalid/);
    assert.throws(() => p.writeConfig("summary-model", 123), /must be an object/);
    const cat = [
      { providerId: "p", modelId: "m", levels: ["low", "high"], defaultLevel: "high" },
      { providerId: "p", modelId: "plain", levels: [], defaultLevel: "" },
    ];
    assert.deepEqual(ep.normalizeSummaryModel({ providerId: "p", modelId: "m" }, cat), { providerId: "p", modelId: "m" }, "目录有档位也不自动回填默认档");
    assert.deepEqual(ep.normalizeSummaryModel({ providerId: "p", modelId: "m", reasoningLevel: "low" }, cat), { providerId: "p", modelId: "m", reasoningLevel: "low" });
    assert.throws(() => ep.normalizeSummaryModel({ providerId: "p", modelId: "m", reasoningLevel: "max" }, cat), /reasoning level/);
    assert.deepEqual(ep.normalizeSummaryModel({ providerId: "p", modelId: "plain" }, cat), { providerId: "p", modelId: "plain" }, "无档位模型不要求档位");
    assert.throws(() => ep.normalizeSummaryModel({ providerId: "p", modelId: "plain", reasoningLevel: "low" }, cat), /reasoning level/, "刷新后无档位时拒绝旧窗口提交显式档位");
    for (const invalid of [{ providerId: "p ", modelId: "m" }, { providerId: "p", modelId: " m" }]) {
      assert.throws(() => ep.normalizeSummaryModel(invalid, cat), /invalid summary model identity/);
    }
    // normalize 白名单校验：非法档位清空
    assert.deepEqual(ep.normalizeSummaryModel({ providerId: "p", modelId: "m", reasoningLevel: 'bad"level' }, null), { providerId: "p", modelId: "m" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function isolateCatalogEnv(t, root) {
  for (const key of ["ZCODE_DESKTOP_HOME_DIR", "ZCODE_DATA_BASE_DIR", "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE", "ZCODE_BUILTIN_PROVIDER_CONFIG_FILE"]) {
    const prev = process.env[key];
    t.after(() => {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    });
    delete process.env[key];
  }
  process.env.ZCODE_DESKTOP_HOME_DIR = root;
  process.env.ZCODE_DATA_BASE_DIR = root;
}

test("仅手动获取读取目录；保存与清空不探测文件，重复获取重新读取", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-manual-"));
  isolateCatalogEnv(t, root);
  try {
    const p = ep.createEnginePatcher({ runtime: root, resourcesPath: root, isEnabled: () => true });
    const v2 = path.join(root, ".zcode", "v2"), file = path.join(v2, "provider_config.json");
    fs.mkdirSync(v2, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ config: {
      providerConfigRules: { providerRules: [{ providerId: "p", enabled: true, config: { personalModelIds: ["m"] } }] },
      modelConfigRules: { providerModelRules: [{ providerId: "p", modelId: "m", config: { enabled: true } }] },
    } }));
    const reads = [], probes = [];
    for (const [name, calls] of [["readFileSync", reads], ["statSync", probes]]) {
      const original = fs[name];
      t.mock.method(fs, name, function (f, ...args) {
        if (f === file) calls.push(f);
        return original.call(this, f, ...args);
      });
    }
    p.writeConfig("summary-model", null);
    assert.deepEqual(reads, []);
    assert.deepEqual(probes, []);
    assert.equal(p.writeConfig("summary-list").models[0].modelId, "m");
    p.writeConfig("summary-list");
    assert.equal(reads.length, 2, "即便文件未变化也重新读取");
    fs.writeFileSync(file, "{}");
    const model = { providerId: "p", modelId: "m" };
    assert.deepEqual(p.writeConfig("summary-model", model).summaryModel, model);
    assert.throws(() => p.writeConfig("summary-model", { ...model, modelId: "other" }), /not in host catalog/);
    p.writeConfig("summary-model", null);
    assert.equal(reads.length, 2);
    assert.deepEqual(probes, []);
    fs.writeFileSync(file, '{"apiKey":"sk-SECRET",');
    assert.throws(() => p.writeConfig("summary-list"), { message: "unable to read host model catalog" });
    assert.throws(() => p.writeConfig("summary-model", { ...model, modelId: "other" }), /not in host catalog/, "读取失败应保留上次目录快照");
    fs.writeFileSync(file, "{}");
    assert.deepEqual(p.writeConfig("summary-list").models, []);
    assert.throws(() => p.writeConfig("summary-model", { expected: null, next: model }), /not in host catalog/, "空快照也要拒绝其他窗口的旧列表");
    assert.equal(p.writeConfig("summary-model", null).summaryModel, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fetchFixtureCatalog(t, ...patchers) {
  const { root, v2, write } = catalogFixture(t);
  const providers = { p: ["m", "other"], zai: ["glm-5.4"], a: ["m"], b: ["m"], "p ": ["m"], bad: [" m"] };
  write(path.join(v2(root), "provider_config.json"), { config: {
    providerConfigRules: { providerRules: Object.entries(providers).map(([providerId, personalModelIds]) => ({ providerId, config: { personalModelIds } })) },
    modelConfigRules: { providerModelRules: Object.entries(providers).flatMap(([providerId, ids]) => ids.map(modelId => ({
      providerId, modelId, config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["low", "high"] } } },
    }))) },
  } });
  for (const p of patchers) {
    const models = p.writeConfig("summary-list").models;
    assert.equal(models.length, 5);
    assert.ok(models.every(m => m.providerId === m.providerId.trim() && m.modelId === m.modelId.trim()));
  }
}

function catalogFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-paths-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  isolateCatalogEnv(t, root);
  const v2 = (base) => path.join(base, ".zcode", "v2");
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "\uFEFF" + JSON.stringify(value));
  };
  const personal = (file, providerId) => write(file, { config: {
    providerConfigRules: { providerRules: [{ providerId, config: { personalModelIds: ["m"] } }] },
    modelConfigRules: { providerModelRules: [{ providerId, modelId: "m", config: { enabled: true } }] },
  } });
  const ids = () => ep.readCompactModelCatalog({ resourcesPath: root }).map((m) => m.providerId);
  return { root, v2, write, personal, ids, setting: path.join(v2(root), "setting.json") };
}

test("模型目录固定在桌面 home 读取 setting，仅绝对 dataBaseDir 优先于环境变量", (t) => {
  const { root, v2, write, personal, ids, setting } = catalogFixture(t);
  const moved = path.join(root, "moved"), fallback = path.join(root, "fallback");
  process.env.ZCODE_DATA_BASE_DIR = fallback;
  personal(path.join(v2(moved), "provider_config.json"), "moved");
  personal(path.join(v2(fallback), "provider_config.json"), "fallback");
  write(setting, { dataBaseDir: ` ${moved} ` });
  assert.deepEqual(ids(), ["moved"]);
  write(setting, { dataBaseDir: "relative" });
  assert.deepEqual(ids(), ["fallback"]);
});

test("模型目录尊重两个 provider 环境覆盖，按 home 连接选择过滤内置 account:zai-", (t) => {
  const { root, v2, write, personal, ids, setting } = catalogFixture(t);
  write(setting, { providerFamilyConnectionSelections: { zai: { kind: "team-coding-plan", organizationId: "org", projectId: "project" } } });
  personal(path.join(v2(root), "provider_config.json"), "ignored");
  process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = "~/custom.json";
  process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = path.join(root, "builtin.json");
  personal(path.join(root, "custom.json"), "custom");
  const providers = ["account:zai-team-coding-plan", "account:zai-individual-coding-plan", "unconfigured"];
  write(process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, { config: {
    providerConfigRules: { providerRules: providers.map((providerId) => ({ providerId, config: { builtinModelIds: ["b"] } })) },
    modelConfigRules: { modelRules: [{ modelMatch: "b", config: { enabled: true } }] },
  } });
  const team = ["custom", "account:zai-team-coding-plan"], personalOnly = ["custom", "account:zai-individual-coding-plan"];
  assert.deepEqual(ids(), team);
  const legacy = { modelProviderFamilySelectedKeys: { zai: "team-plan:builtin:zai-coding-plan:name:org:project" } };
  write(setting, legacy);
  assert.deepEqual(ids(), team);
  write(setting, { ...legacy, providerFamilyConnectionSelections: { zai: { kind: "team-coding-plan", organizationId: "org" } } });
  assert.deepEqual(ids(), personalOnly, "不完整的新式团队选择不沿用旧团队");
  write(setting, {});
  assert.deepEqual(ids(), personalOnly);
});

test("模型目录缺文件或合法空对象返回空列表，配置损坏或读取失败只报通用错误", (t) => {
  const { root, v2, write, ids, setting } = catalogFixture(t);
  assert.deepEqual(ids(), []);
  for (const file of [setting, path.join(v2(root), "provider_config.json"), path.join(root, "config", "provider", "zcode-builtin.json")]) {
    write(file, {});
    assert.deepEqual(ids(), []);
    fs.writeFileSync(file, "sk-SECRET invalid JSON");
    assert.throws(ids, { message: "unable to read host model catalog" });
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    assert.throws(ids, { message: "unable to read host model catalog" });
    fs.rmdirSync(file);
  }
});

test("模型目录严格合并宿主规则，不输出凭据，含思考档位与默认档", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-cat-"));
  isolateCatalogEnv(t, home);
  try {
    const v2 = path.join(home, ".zcode", "v2");
    fs.mkdirSync(v2, { recursive: true });
    fs.writeFileSync(path.join(v2, "setting.json"), JSON.stringify({ providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } } }));
    fs.writeFileSync(path.join(v2, "provider_config.json"), JSON.stringify({
      config: {
        providerOrder: ["custom-p"],
        providerConfigRules: {
          providerRules: [{
            providerId: "custom-p", providerName: "自定义供应商", enabled: true,
            config: { access: { type: "api-key", apiKey: "sk-SECRET" }, api: { type: "openai-chat-completions", baseUrl: "https://example.test/v1" }, personalModelIds: ["m-a", "m-b", "m-disabled", "m-c"], modelOrder: ["m-a", "m-b", "m-disabled", "m-c"] },
          }],
        },
        modelConfigRules: {
          providerModelRules: [
            { providerId: "custom-p", modelId: "m-a", config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["low", "high"] } } } },
            { providerId: "custom-p", modelId: "m-b", config: { enabled: true } },
            { providerId: "custom-p", modelId: "m-disabled", config: { enabled: false } },
            { providerId: "custom-p", modelId: "m-c", config: { enabled: true, optionSpecs: null } },
          ],
          manualProviderModelRules: [],
        },
      },
    }));
    const builtinCfg = path.join(home, "builtin.json");
    fs.writeFileSync(builtinCfg, JSON.stringify({
      config: {
        providerConfigRules: { providerRules: [] },
        modelConfigRules: {
          modelRules: [{ modelMatch: "m-[ab]", config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["disabled", "enabled"] } } } }],
          modelApiRules: [], providerSiteRules: [], templateModelRules: [],
          builtinProviderModelRules: [{ providerId: "custom-p", modelId: "m-b", config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["low", "medium", "high"] } } } }],
        },
      },
    }));
    const list = ep.readCompactModelCatalog({ home, v2Dir: v2, builtinCfgPath: builtinCfg });
    assert.equal(list.length, 3, "禁用的模型不列入候选，无思考档位的模型仍保留");
    const a = list.find((m) => m.modelId === "m-a"), b = list.find((m) => m.modelId === "m-b"), c = list.find((m) => m.modelId === "m-c");
    assert.deepEqual(a.levels, ["low", "high"]);
    assert.equal(a.defaultLevel, "high");
    assert.equal(b.defaultLevel, "high", "exact 规则覆盖通配默认规则");
    assert.deepEqual(c.levels, [], "无档位配置模型返回空档位");
    assert.equal(c.defaultLevel, "");
    assert.ok(!JSON.stringify(list).includes("sk-SECRET"), "输出绝不携带凭据");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test("出厂摘要配方仅登记已验证版本，旧代替换体只用于还原", () => {
  assert.deepEqual(ep.ENGINE_TARGETS.filter((x) => x.summary).map((x) => x.build), ["4.2.4", "4.2.3", "4.2.1"]);
  assert.equal(summary.anchors.length, 4);
  assert.equal(summary.replacements.length, summary.anchors.length);
  assert.deepEqual(summary.legacy[0], PREV_SUMMARY_REPLACEMENTS);
  assert.equal(sha256hex(JSON.stringify(summary.legacy[1])), "9c75556586b17655f0d32b4ea5aad0cdff073b04e9a687a6b70f652e06f7b5d7", "修复默认档前已部署的 V2 替换体必须能逐字节识别");
});

// 独立的小型测试条目，不模拟任何宿主版本；没有本机引擎也能验证配方选择和升级边界。
function recipeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-recipe-"));
  const file = path.join(root, "glm", "zcode.cjs");
  const original = '"use strict";\nthreshold();compact();\n';
  const target = {
    build: "fixture", engineSha256: sha256hex(original), anchor: "threshold();",
    replacement: "globalThis." + ep.MARK + "();", prologue: ep.PROLOGUE,
    summary: {
      anchors: ["compact();"], replacements: ["__zsmFb = 1;"], legacy: [["__zsmFb = 2;"]],
      prologue: "globalThis." + ep.SUMMARY_MARK + " = () => null;",
    },
  };
  ep.ENGINE_TARGETS.push(target);
  t.after(() => {
    ep.ENGINE_TARGETS.splice(ep.ENGINE_TARGETS.indexOf(target), 1);
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(path.dirname(file));
  const create = (appVersion = target.build, enabled = true) => ep.createEnginePatcher({ runtime: root, resourcesPath: root, appVersion, isEnabled: () => enabled });
  const threshold = ep.buildPatchedSource(original, target).output;
  const current = ep.insertPrologue(threshold.replace("compact();", "__zsmFb = 1;"), target.summary.prologue);
  return { file, create, target, original, threshold, current };
}

test("阈值关闭也可首次选模型；切换阈值只增删阈值补丁，跟随会话时完整还原", (t) => {
  const { file, create, target, original, current } = recipeFixture(t);
  fs.writeFileSync(file, original);
  const summaryOnly = ep.applySummaryPatchToText(original, target.summary).output;
  const model = { providerId: "p", modelId: "m" };
  const startOff = () => create(target.build, false);
  const patcher = startOff(), next = startOff();
  fetchFixtureCatalog(t, patcher, next);
  const sentinel = () => JSON.parse(fs.readFileSync(path.join(path.dirname(patcher.configPath), "engine-patch.json")));
  assert.equal(patcher.syncStartup(), "off");
  assert.equal(patcher.status().summaryModelSupported, true, "支持选模不等于已经安装");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  patcher.writeConfig("percent", 73);
  patcher.writeConfig("summary-model", model);
  assert.equal(fs.readFileSync(file, "utf8"), summaryOnly);
  assert.equal(sentinel().patched, true);
  assert.equal(sentinel().summaryModel, true);
  assert.equal(next.syncStartup(), "off");
  assert.equal(next.status().enabled, false);
  assert.equal(next.status().summaryModelSupported, true);
  assert.equal(fs.readFileSync(file, "utf8"), summaryOnly);
  assert.equal(next.ensure(), "applied");
  assert.equal(fs.readFileSync(file, "utf8"), current);
  assert.equal(next.restore(), "off", "兼容现有主桥关闭阈值的调用");
  assert.equal(fs.readFileSync(file, "utf8"), summaryOnly);
  assert.deepEqual(next.status().summaryModel, model);
  const read = fs.readFileSync;
  const spy = t.mock.method(fs, "readFileSync", function (f, ...args) {
    assert.notEqual(f, file, "模型或档位热切换不读引擎");
    return read.call(this, f, ...args);
  });
  next.writeConfig("summary-model", { ...model, reasoningLevel: "high" });
  next.writeConfig("summary-model", { ...model, modelId: "other" });
  spy.mock.restore();
  next.writeConfig("summary-model", null);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(sentinel().patched, false);
  assert.equal(next.status().summaryModelSupported, true);
  assert.equal(next.status().config.thresholdPercent, 73);
  assert.equal(next.status().summaryModel, null);
  next.ensure();
  next.writeConfig("summary-model", model);
  next.writeConfig("summary-model", null);
  assert.equal(fs.readFileSync(file, "utf8"), current, "阈值开启时保留热切换钩子");
  next.restore();
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("阈值关闭时首次选模失败不保存，配置写入失败撤销空钩子，清空优先停用", (t) => {
  const { file, create, target, original } = recipeFixture(t);
  fs.writeFileSync(file, original);
  const patcher = create(target.build, false);
  patcher.syncStartup();
  fetchFixtureCatalog(t, patcher);
  const model = { providerId: "p", modelId: "m" };
  const rename = fs.renameSync;
  let busy = file;
  t.mock.method(fs, "renameSync", function (src, dest) {
    if (dest === busy) throw Object.assign(new Error("occupied"), { code: "EBUSY" });
    return rename(src, dest);
  });
  assert.throws(() => patcher.writeConfig("summary-model", model), /occupied/);
  assert.equal(patcher.status().state, "busy");
  assert.equal(patcher.readSummaryModel(), null);
  busy = patcher.configPath;
  assert.throws(() => patcher.writeConfig("summary-model", model), /occupied/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  busy = null;
  patcher.writeConfig("summary-model", model);
  busy = file;
  patcher.writeConfig("summary-model", null);
  assert.equal(patcher.status().state, "busy");
  assert.equal(patcher.readSummaryModel(), null);
  busy = null;
  assert.equal(create(target.build, false).syncStartup(), "off");
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("关闭阈值时配置暂不可读不丢已装摘要，恢复读取后仍能清除模型", (t) => {
  const { file, create, target, original, current } = recipeFixture(t);
  const model = { providerId: "p", modelId: "m" };
  const patcher = create(target.build, false);
  fs.writeFileSync(file, current);
  fs.writeFileSync(patcher.configPath, JSON.stringify({ summaryModel: model }));
  const read = fs.readFileSync;
  const spy = t.mock.method(fs, "readFileSync", function (f, ...args) {
    if (f === patcher.configPath) throw Object.assign(new Error("locked"), { code: "EACCES" });
    return read.call(this, f, ...args);
  });
  patcher.syncStartup();
  assert.equal(fs.readFileSync(file, "utf8"), ep.applySummaryPatchToText(original, target.summary).output);
  assert.throws(() => patcher.writeConfig("percent", 91), /locked/);
  spy.mock.restore();
  assert.deepEqual(patcher.status().summaryModel, model);
  patcher.writeConfig("summary-model", null);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("关闭阈值时引擎占用，仍能停用已选模型", (t) => {
  const { file, create, original, current } = recipeFixture(t);
  const patcher = create();
  fs.writeFileSync(file, current);
  patcher.syncStartup();
  fetchFixtureCatalog(t, patcher);
  patcher.writeConfig("summary-model", { providerId: "p", modelId: "m" });
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", function (src, dest) {
    if (dest === file) throw Object.assign(new Error("occupied"), { code: "EBUSY" });
    return rename(src, dest);
  });
  assert.equal(patcher.restore(), "busy");
  assert.equal(patcher.status().summaryModelSupported, true);
  assert.equal(fs.readFileSync(file, "utf8"), current);
  patcher.writeConfig("summary-model", null);
  assert.equal(patcher.readSummaryModel(), null);
  assert.equal(patcher.status().state, "busy");
  assert.notEqual(fs.readFileSync(file, "utf8"), original);
});

test("阈值关闭时按已有模型升级旧补丁，指纹漂移只还原，残片不写盘", (t) => {
  const { file, create, target, original, current, threshold } = recipeFixture(t);
  const model = { providerId: "p", modelId: "m" };
  const summaryOnly = ep.applySummaryPatchToText(original, target.summary).output;
  const off = () => create(target.build, false);
  fs.writeFileSync(off().configPath, JSON.stringify({ summaryModel: model }));
  for (const source of [original, threshold, current, current.replace("Fb = 1", "Fb = 2"), summaryOnly]) {
    fs.writeFileSync(file, source);
    assert.equal(off().syncStartup(), "off");
    assert.equal(fs.readFileSync(file, "utf8"), summaryOnly);
    fs.writeFileSync(file, source + "// drift");
    const p = off();
    p.syncStartup();
    assert.equal(p.status().summaryModelSupported, false);
    assert.deepEqual(p.readSummaryModel(), model);
    assert.equal(fs.readFileSync(file, "utf8"), original + "// drift");
  }
  const broken = current.replace("Fb = 1", "Fb = 3");
  fs.writeFileSync(file, broken);
  assert.equal(off().syncStartup(), "error");
  assert.equal(fs.readFileSync(file, "utf8"), broken);
});

test("按登记配方安装、升级阈值旧版和摘要旧代，重复启动不叠加，关闭逐字节还原", (t) => {
  const { file, create, target, original, threshold, current } = recipeFixture(t);
  const legacy = current.replace("__zsmFb = 1;", "__zsmFb = 2;");
  for (const input of [original, threshold, threshold.replace(target.prologue, ep.PROLOGUE_BASE), legacy, current]) {
    fs.writeFileSync(file, input);
    const patcher = create();
    assert.equal(patcher.ensure(), "applied");
    assert.equal(patcher.status().summaryModelSupported, true);
    assert.equal(fs.readFileSync(file, "utf8"), current);
    assert.equal(patcher.restore(), "off");
    assert.equal(fs.readFileSync(file, "utf8"), original);
  }
  const summaryOnly = ep.applySummaryPatchToText(original, target.summary).output;
  fs.writeFileSync(file, summaryOnly);
  assert.equal(create().restore(), "off");
  assert.equal(fs.readFileSync(file, "utf8"), original, "可单独卸载摘要补丁");
  for (const suffix of ["", "// changed\n"]) {
    fs.writeFileSync(file, summaryOnly + suffix);
    const patcher = create();
    assert.equal(patcher.ensure(), "applied");
    assert.equal(patcher.status().summaryModelSupported, !suffix, "只剩摘要时也要核验原版");
    assert.equal(fs.readFileSync(file, "utf8"), (suffix ? threshold : current) + suffix);
    assert.equal(create().ensure(), "applied");
    assert.equal(create().restore(), "off");
    assert.equal(fs.readFileSync(file, "utf8"), original + suffix);
  }
});

test("仅剩完整摘要但不满足阈值兜底时只卸载摘要，不安装阈值", (t) => {
  const { file, create, target, original } = recipeFixture(t);
  for (const [version, suffix] of [["unknown", "// changed\n"], [target.build, target.anchor]]) {
    const drift = original + suffix;
    fs.writeFileSync(file, ep.applySummaryPatchToText(drift, target.summary).output);
    const patcher = create(version);
    assert.equal(patcher.ensure(), "unsupported_build");
    assert.equal(patcher.status().summaryModelSupported, false);
    assert.equal(fs.readFileSync(file, "utf8"), drift);
  }
});

test("指纹漂移只保留阈值；摘要 hook 缺失、重复或错位时不接手、不沿用上次能力", (t) => {
  const { file, create, target, original, threshold, current } = recipeFixture(t);
  const drift = "// changed\n";
  for (const input of [original, threshold, current]) {
    fs.writeFileSync(file, input + drift);
    for (let i = 0; i < 2; i++) {
      const patcher = create();
      assert.equal(patcher.ensure(), "applied");
      assert.equal(patcher.status().summaryModelSupported, false);
      assert.equal(fs.readFileSync(file, "utf8"), threshold + drift);
    }
  }
  const hook = "\n" + target.summary.prologue;
  const missing = current.replace(hook, "");
  const patcher = create();
  const partialOnly = original.replace("compact();", "__zsmFb = 1;");
  const damagedHook = current.replace("function _cen()", "function _cen2()");
  const damagedHeader = current.replace("request capture hook", "request capture hooX");
  for (const broken of [missing, current + hook, missing + hook, partialOnly, damagedHook, damagedHeader]) {
    fs.writeFileSync(file, current);
    assert.equal(patcher.ensure(), "applied");
    assert.equal(patcher.status().summaryModelSupported, true);
    fs.writeFileSync(file, broken);
    assert.equal(patcher.ensure(), "error");
    assert.equal(patcher.status().summaryModelSupported, false);
    assert.equal(patcher.restore(), "error");
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  }
});

test("4.2.1 同版本字节漂移仅允许阈值兜底，重建 patcher 后也不能升级为摘要补丁", (t) => {
  const clean = loadCleanBundle();
  if (!clean) { t.skip("本机引擎非 4.2.1 官方原版"); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-drift-"));
  try {
    const file = path.join(root, "glm", "zcode.cjs");
    fs.mkdirSync(path.dirname(file));
    const drift = clean + "\n/* same anchors, different build bytes */\n";
    fs.writeFileSync(file, drift);
    const thresholdOnly = ep.buildPatchedSource(drift, target421).output;
    const opts = { runtime: root, resourcesPath: root, appVersion: "4.2.1.1", isEnabled: () => true };
    for (let i = 0; i < 2; i++) {
      const patcher = ep.createEnginePatcher(opts);
      assert.equal(patcher.syncStartup(), "applied");
      assert.equal(patcher.status().summaryModelSupported, false, "启动次数：" + (i + 1));
      assert.equal(patcher.status().summaryModelError, "engine_sha_unverified_for_summary");
      assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(thresholdOnly));
      assert.equal(JSON.parse(fs.readFileSync(path.join(root, "engine-patch.json"))).engineSha256, sha256hex(drift));
    }
    assert.equal(ep.createEnginePatcher(opts).restore(), "off");
    assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(drift));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("createEnginePatcher 在干净 4.2.1 引擎副本上端到端打补丁与完整还原", (t) => {
  const clean = loadCleanBundle();
  if (!clean) { t.skip("本机引擎非 4.2.1 官方原版"); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-e2e-"));
  try {
    const glmDir = path.join(root, "glm");
    fs.mkdirSync(glmDir, { recursive: true });
    fs.writeFileSync(path.join(glmDir, "zcode.cjs"), clean);
    const patcher = ep.createEnginePatcher({ runtime: root, resourcesPath: root, isEnabled: () => true, log: () => {} });
    assert.equal(patcher.ensure(), "applied");
    assert.equal(patcher.status().summaryModelSupported, true);
    const once = fs.readFileSync(path.join(glmDir, "zcode.cjs"), "utf8");
    assert.equal(patcher.ensure(), "applied");
    assert.equal(patcher.status().summaryModelSupported, true);
    assert.equal(fs.readFileSync(path.join(glmDir, "zcode.cjs"), "utf8"), once);
    for (const previous of summary.legacy) {
      let legacy = once;
      summary.replacements.forEach((rep, i) => { legacy = legacy.replace(rep, () => previous[i]); });
      fs.writeFileSync(path.join(glmDir, "zcode.cjs"), legacy);
      assert.equal(patcher.ensure(), "applied");
      assert.equal(patcher.status().summaryModelSupported, true);
      assert.equal(sha256hex(fs.readFileSync(path.join(glmDir, "zcode.cjs"))), sha256hex(once), "旧代摘要升级后与全新安装完全一致");
    }
    assert.equal(patcher.restore(), "off");
    assert.equal(patcher.status().summaryModelSupported, true, "阈值关闭仍支持选模");
    const file = path.join(glmDir, "zcode.cjs");
    assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(clean));
    fetchFixtureCatalog(t, patcher);
    patcher.writeConfig("summary-model", { providerId: "zai", modelId: "glm-5.4" });
    const summaryOnly = ep.applySummaryPatchToText(clean, summary).output;
    assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(summaryOnly));
    assert.equal(patcher.ensure(), "applied");
    assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(once));
    assert.equal(patcher.restore(), "off");
    assert.equal(sha256hex(fs.readFileSync(file)), sha256hex(summaryOnly));
    patcher.writeConfig("summary-model", null);
    assert.equal(fs.readFileSync(file, "utf8"), clean);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("主进程拒绝在途的旧模型修改、清空和旧档位，不将前置条件写入配置", (t) => {
  const { file, create, original } = recipeFixture(t);
  fs.writeFileSync(file, original);
  const p = create();
  p.syncStartup();
  const a = { providerId: "a", modelId: "m" }, b = { providerId: "b", modelId: "m" };
  fetchFixtureCatalog(t, p);
  const save = (expected, next) => p.writeConfig("summary-model", { expected, next });
  assert.deepEqual(save(null, a).summaryModel, a);
  assert.deepEqual(save(a, b).summaryModel, b);
  for (const next of [null, { ...a, reasoningLevel: "high" }, { ...a, modelId: "other" }]) {
    assert.throws(() => save(a, next), /selection changed/);
  }
  const low = { ...b, reasoningLevel: "low" };
  save(b, low);
  assert.throws(() => save(b, a), /selection changed/);
  assert.deepEqual(p.readConfig(), { summaryModel: low });
  assert.deepEqual(save(low, null), {});
});

test("旧配置带空白的身份按原值回显和比对，只允许清空或换成合法选项", (t) => {
  const { file, create, original } = recipeFixture(t);
  fs.writeFileSync(file, original);
  const p = create(), invalid = { providerId: "p ", modelId: "m" }, valid = { providerId: "p", modelId: "m" };
  fs.writeFileSync(p.configPath, JSON.stringify({ summaryModel: invalid }));
  p.syncStartup();
  assert.deepEqual(p.status().summaryModel, invalid);
  const save = (expected, next) => p.writeConfig("summary-model", { expected, next });
  assert.throws(() => save(valid, null), /selection changed/);
  assert.deepEqual(save(invalid, null), {});
  fs.writeFileSync(p.configPath, JSON.stringify({ summaryModel: invalid }));
  fetchFixtureCatalog(t, p);
  assert.throws(() => save(invalid, invalid), /invalid summary model identity/);
  assert.deepEqual(save(invalid, valid).summaryModel, valid);
});

test("热换后未重新获取目录时，拒绝旧窗口的选模，仍可清空", (t) => {
  const { file, create, original } = recipeFixture(t);
  const { root, v2, personal } = catalogFixture(t);
  fs.writeFileSync(file, original);
  const p = create(), model = { providerId: "a", modelId: "m" };
  assert.deepEqual(p.writeConfig("summary-list").models, []);
  const fresh = create();
  fresh.syncStartup();
  const select = () => fresh.writeConfig("summary-model", { expected: null, next: model });
  assert.throws(select, /refresh model catalog/);
  assert.throws(() => fresh.writeConfig("summary-model", model), /refresh model catalog/, "旧格式同样不能沿用过期目录");
  assert.equal(fresh.readSummaryModel(), null);
  personal(path.join(v2(root), "provider_config.json"), "a");
  fresh.writeConfig("summary-list");
  assert.deepEqual(select().summaryModel, model);
  assert.deepEqual(create().writeConfig("summary-model", { expected: model, next: null }), {});
});

test("组合补丁漂移且阈值锚点重复时仍移除摘要，保留模型配置", (t) => {
  const { file, create, target, original, current } = recipeFixture(t);
  const p = create();
  const model = { providerId: "p", modelId: "m" };
  fs.writeFileSync(p.configPath, JSON.stringify({ summaryModel: model }));
  fs.writeFileSync(file, current + target.anchor);
  assert.equal(p.syncStartup(), "error");
  assert.equal(p.status().lastError, "anchor_count_2");
  assert.equal(fs.readFileSync(file, "utf8"), original + target.anchor);
  assert.deepEqual(p.status().summaryModel, model);
  p.writeConfig("summary-model", null);
  assert.equal(p.status().summaryModel, null);
});

test("仅残留新旧抓包段时拒绝重复注入或还原，不改写引擎", (t) => {
  const { file, create, original } = recipeFixture(t);
  for (const capture of [ep.CAPTURE_PROLOGUE, ep.CAPTURE_PROLOGUE_V2]) {
    const input = ep.insertPrologue(original, capture);
    fs.writeFileSync(file, input);
    for (const action of ["ensure", "restore"]) {
      assert.equal(create()[action](), "error", action);
      assert.equal(fs.readFileSync(file, "utf8"), input);
    }
  }
});

test("仅剩摘要头或独有标记时拒绝按同构建重新打补丁", (t) => {
  const { file, create, original } = recipeFixture(t);
  for (const fragment of [summary.prologue.split("globalThis.")[0], "__zsmUsed=0;", "__zoriginW=W;"]) {
    const input = ep.insertPrologue(original, fragment);
    fs.writeFileSync(file, input);
    assert.equal(create().ensure(), "error");
    assert.equal(create().restore(), "error");
    assert.equal(fs.readFileSync(file, "utf8"), input);
  }
});

test("旧版摘要钩子可无损升级，未知钩子拒绝改写", (t) => {
  const { file, create, target, current } = recipeFixture(t);
  const old = summary.legacyPrologues[0];
  assert.equal(sha256hex(old), "4f0f1cd6228be5d81aeaa3b45f3899c9bd40b4c3099faa3ead7a586f99a867f9");
  const stub = target.summary.prologue;
  Object.assign(target.summary, { prologue: summary.prologue, legacyPrologues: [old] });
  const before = current.replace(stub, () => old);
  fs.writeFileSync(file, before);
  assert.equal(create().ensure(), "applied");
  assert.equal(fs.readFileSync(file, "utf8"), current.replace(stub, () => summary.prologue));
  const unknown = before.replace("mtimeMs", "otherTime");
  fs.writeFileSync(file, unknown);
  assert.equal(create().ensure(), "error");
  assert.equal(fs.readFileSync(file, "utf8"), unknown);
});

test("旧开发桥仅传模块所在目录时，热换后配置也指向引擎的用户目录", (t) => {
  const { root } = catalogFixture(t);
  t.mock.method(os, "homedir", () => root);
  const p = ep.createEnginePatcher({ runtime: path.dirname(require.resolve("../engine-patch.cjs")), resourcesPath: root });
  assert.equal(p.configPath, path.join(root, ".zcode", "zcode-token-usage-statusbar", "autocompact.json"));
});

test("开发安装配置跟随引擎固定目录，卸载标记即时停用热读", (t) => {
  const { file, original } = recipeFixture(t);
  const root = path.dirname(path.dirname(file));
  const configDir = path.join(root, ".zcode", "zcode-token-usage-statusbar");
  fs.writeFileSync(file, original);
  const p = ep.createEnginePatcher({ runtime: root, configDir, resourcesPath: root, isEnabled: () => true });
  p.syncStartup();
  fetchFixtureCatalog(t, p);
  p.writeConfig("summary-model", { providerId: "p", modelId: "m" });
  assert.equal(p.configPath, path.join(configDir, "autocompact.json"));
  assert.ok(fs.existsSync(path.join(root, "engine-patch.json")));
  const box = { require: name => name === "os" ? { homedir: () => root } : require(name) };
  vm.runInNewContext(summary.prologue, box);
  assert.equal(box[ep.SUMMARY_MARK]().modelId, "m");
  fs.writeFileSync(path.join(configDir, ".plugin-overlay-optout"), "");
  assert.equal(box[ep.SUMMARY_MARK](), null);
});

test("摘要钩子临时读取失败后同 mtime 重试", () => {
  let reads = 0, ino = 1;
  const fake = { existsSync: () => false, statSync: () => ({ mtimeMs: 12, ino }), readFileSync() {
    if (!reads++) throw new Error("busy");
    if (ino === 2) return "{}";
    return JSON.stringify({ summaryModel: { providerId: "p", modelId: "m" } });
  } };
  const box = { require: name => name === "fs" ? fake : require(name) };
  vm.runInNewContext(summary.prologue, box);
  assert.equal(box[ep.SUMMARY_MARK](), null);
  assert.equal(box[ep.SUMMARY_MARK]()?.modelId, "m");
  assert.equal(box[ep.SUMMARY_MARK]()?.modelId, "m");
  assert.equal(reads, 2);
  ino = 2;
  assert.equal(box[ep.SUMMARY_MARK](), null, "同时间戳原子替换后不得继续使用已清空的模型");
});

test("真实 SUMMARY_HOOK_PROLOGUE 在引擎环境读取 autocompact.json 并缓存生效", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zu-hook-home-"));
  try {
    const cfgDir = path.join(root, ".zcode", "zcode-token-usage-statusbar");
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgFile = path.join(cfgDir, "autocompact.json");
    fs.writeFileSync(cfgFile, JSON.stringify({ enabled: true, thresholdPercent: 85, summaryModel: { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" } }));
    const box = {};
    box.globalThis = box;
    vm.runInNewContext(summary.prologue, {
      globalThis: box, require: (name) => name === "os" ? { homedir: () => root } : require(name), Date,
    });
    assert.equal(typeof box.__zusageCompactSummaryModel, "function");
    assert.deepEqual(JSON.parse(JSON.stringify(box.__zusageCompactSummaryModel())), { providerId: "zai", modelId: "glm-5.4", reasoningLevel: "low" });
    // 未指定档位时不自动补默认档
    fs.writeFileSync(cfgFile, JSON.stringify({ enabled: true, thresholdPercent: 85, summaryModel: { providerId: "zai", modelId: "glm-5.4" } }));
    fs.utimesSync(cfgFile, new Date(), new Date(Date.now() + 1000));
    assert.deepEqual(JSON.parse(JSON.stringify(box.__zusageCompactSummaryModel())), { providerId: "zai", modelId: "glm-5.4" });
    // 改写为默认跟随会话（去掉 summaryModel）→ 返回 null
    fs.writeFileSync(cfgFile, JSON.stringify({ enabled: true, thresholdPercent: 85 }));
    fs.utimesSync(cfgFile, new Date(), new Date(Date.now() + 2000));
    assert.equal(box.__zusageCompactSummaryModel(), null);
    // 文件损坏时回 null 不抛错
    fs.writeFileSync(cfgFile, "{not json");
    fs.utimesSync(cfgFile, new Date(), new Date(Date.now() + 3000));
    assert.equal(box.__zusageCompactSummaryModel(), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("独立审查回归：同模型配置零差异、restore 清理标记、半打/残片拒绝写盘", async (t) => {
  const clean = loadCleanFn();
  const bundle = loadCleanBundle();
  if (!clean || !bundle) { t.skip("本机未找到干净 4.2.1 引擎"); return; }
  const patched = extractFn(ep.applySummaryPatchToText(bundle, summary).output, "async function JRc(");
  // 1. 所选模型与当前会话主模型完全相同且档位相同时，直接用原实例（同引用），原生预算分毫不变
  const rSame = makeRunner(patched, { providerId: "magpie", modelId: "gpt-6.3-astra", reasoningLevel: "high" });
  await rSame.run({ trigger: "auto", history: HISTORY, sessionModel: SESSION_MODEL });
  const onlySame = rSame.calls.filter((c) => c.providerId);
  assert.equal(onlySame.length, 1);
  assert.equal(onlySame[0].maxOut, 21760, "同模型时输出预算与原生完全一致");
  // 若所选同模型但请求失败，也不得把它当成「独立模型失败」做回退重试翻倍
  const rSameFail = makeRunner(patched, { providerId: "magpie", modelId: "gpt-6.3-astra", reasoningLevel: "high" });
  rSameFail.behavior.fails["magpie/gpt-6.3-astra"] = { remaining: 1 };
  await rSameFail.run({ trigger: "manual", history: HISTORY, sessionModel: SESSION_MODEL }).catch(() => {});
  assert.equal(rSameFail.calls.filter((c) => c.providerId).length, 1, "同模型失败不触发额外回退重试");

  // 2. 缺 1 处替换体的半打/残片引擎，strip 与 restore 均拒绝写盘，绝不写入半还原死代码
  const fullPatched = ep.applySummaryPatchToText(bundle, summary).output;
  const partial = fullPatched.replace(summary.replacements[2], summary.replacements[2].replace("let gt=", "let corruptedGt="));
  const stripRes = ep.stripSummaryPatchFromText(partial, summary);
  assert.ok(stripRes.error, "残片缺失一处时逆向还原必须拒绝");
  assert.ok(!stripRes.output || stripRes.output === partial, "失败时不产出部分还原文本");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-cm-partial-"));
  try {
    fs.mkdirSync(path.join(root, "glm"), { recursive: true });
    fs.writeFileSync(path.join(root, "glm", "zcode.cjs"), bundle);
    const p2 = ep.createEnginePatcher({ runtime: root, resourcesPath: root, isEnabled: () => true, log: () => {} });
    assert.equal(p2.ensure(), "applied");
    assert.equal(p2.status().summaryModelSupported, true);
    // 人为损坏第 3 处替换体模拟半打文件
    fs.writeFileSync(path.join(root, "glm", "zcode.cjs"), partial);
    assert.equal(p2.restore(), "error", "引擎文件被部分篡改时 restore 失败关闭");
    assert.equal(fs.readFileSync(path.join(root, "glm", "zcode.cjs"), "utf8"), partial, "失败时引擎字节保持不动");
    // 正常引擎上关闭阈值且未选模型时，保留选模能力，但清理补丁标记。
    fs.writeFileSync(path.join(root, "glm", "zcode.cjs"), bundle);
    const p3 = ep.createEnginePatcher({ runtime: root, resourcesPath: root, isEnabled: () => true, log: () => {} });
    assert.equal(p3.ensure(), "applied");
    assert.equal(p3.status().summaryModelSupported, true);
    assert.equal(p3.restore(), "off");
    assert.equal(p3.status().summaryModelSupported, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "engine-patch.json"))).patched, false);
    assert.equal(sha256hex(fs.readFileSync(path.join(root, "glm", "zcode.cjs"))), sha256hex(bundle));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
