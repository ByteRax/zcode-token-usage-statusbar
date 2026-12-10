'use strict';
// 每日巡检 2026-12-11（WDA-170）：pushPluginState 每帧要读的四个同步视图——三个增强视图（供应商设置 /
// 上下文策略 / 自动建议用途授权）经 mainRuntime.callSync 进 enhance 域，额度明细的定位能力进 quota-detail 域。
// 监督核的 callSync 对「域 ready 但在用代没有该方法」是同步 throw（回退到上一代 LKG、或磁盘上混装着旧
// 域文件时就会命中）；不捕获会让整帧状态广播失败。这里钉住：域不在用与在用代缺方法回同一份「不可用」视图，
// 绝不自动放行；在用代有该方法则原样透传。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { sliceInject } = require('./helpers/overlay-extract.cjs');

/* inject-main.cjs 里三个同步视图函数所在的区段（结束锚是其后「渠道门控」注释的前缀）。 */
const viewBlock = sliceInject('function enhanceProviderView() {', '\n/* 渠道门控、发布说明拉取');
/* 额度明细的定位能力视图同样在 pushPluginState 的每帧路径上（quota-detail 域）：同款兜底（R3 终审 MAJOR-1）。 */
const quotaCapsBlock = sliceInject('function quotaDetailLocateCaps() {', '\n}\n', { includeEnd: true });

function views(mainRuntime) {
  const sandbox = vm.createContext({ mainRuntime });
  vm.runInContext(viewBlock + '\nthis.__views = { enhanceProviderView, enhanceContextView, suggestContextView };', sandbox);
  return sandbox.__views;
}
function quotaCaps(mainRuntime) {
  const sandbox = vm.createContext({ mainRuntime });
  vm.runInContext(quotaCapsBlock + '\nthis.__fn = quotaDetailLocateCaps;', sandbox);
  return sandbox.__fn;
}
const round = (v) => JSON.parse(JSON.stringify(v));   // 跨 realm 对象不能直接 deepEqual
const stale = { ready: () => true, callSync() { throw new Error('enhance: method missing in the active generation'); } };

test('同步视图区段可切出，且三个函数都在其中', () => {
  assert.ok(viewBlock.includes('function suggestContextView() {'), '切片含 suggestContextView');
  assert.ok(viewBlock.includes('function enhanceContextView() {'), '切片含 enhanceContextView');
  assert.ok(viewBlock.includes('function enhanceProviderView() {'), '切片含 enhanceProviderView');
});

test('域不在用（ready=false）：三个视图各回自己的不可读视图', () => {
  const v = views({ ready: () => false, callSync() { throw new Error('must not be called'); } });
  assert.equal(v.suggestContextView().autoConsent, false);
  assert.equal(v.enhanceContextView().capability, 0);
  assert.equal(v.enhanceProviderView().available, false);
  assert.deepEqual(round(views(null).suggestContextView()), { readable: false, autoConsent: false, revision: '', enabled: false, grantCount: 0 }, 'mainRuntime 未就绪同样回未授权');
});

test('在用代缺该方法（callSync 同步抛错）：不抛，回与「域不在用」逐字段相同的视图', () => {
  const off = views({ ready: () => false, callSync() { throw new Error('must not be called'); } });
  const v = views(stale);
  assert.deepEqual(round(v.suggestContextView()), round(off.suggestContextView()), '自动建议授权：读不到＝未授权');
  assert.deepEqual(round(v.enhanceContextView()), round(off.enhanceContextView()), '上下文策略：读不到＝不可读且不开启');
  assert.deepEqual(round(v.enhanceProviderView()), round(off.enhanceProviderView()), '供应商设置：读不到＝unreadable');
  assert.equal(v.enhanceProviderView().keyConfigured, false);
  assert.equal(v.enhanceContextView().enabled, false);
});

test('在用代有该方法：视图原样透传（不被兜底改写）', () => {
  const provider = { available: true, version: 1, revision: 7, mode: 'default', unreadable: false, keyConfigured: true, saveHistory: false };
  const policy = { capability: 1, readable: true, enabled: true, turns: 5, maxChars: 9000, allowFallback: true, revision: 'abcdef0123456789', grantCount: 2 };
  const consent = { readable: true, autoConsent: true, revision: 'abcdef0123456789', enabled: true, grantCount: 2 };
  const calls = [];
  const v = views({ ready: (g) => { calls.push(g); return true; }, callSync: (g, m) => ({ enhanceProviderView: provider, enhanceContextView: policy, suggestContextView: consent })[m] });
  assert.deepEqual(round(v.enhanceProviderView()), provider);
  assert.deepEqual(round(v.enhanceContextView()), policy);
  assert.deepEqual(round(v.suggestContextView()), consent);
  assert.deepEqual(calls, ['enhance', 'enhance', 'enhance']);
});

test('quotaDetailLocateCaps：域不在用 / 在用代缺该方法 → 回「不可用」形状（locate false），不抛、不自动放开定位与授权', () => {
  const unavailable = { locate: false, locateReason: 'extension_unavailable', grantSupported: false, sessionsGranted: null };
  const off = quotaCaps({ ready: () => false, callSync() { throw new Error('must not be called'); } });
  assert.deepEqual(round(off()), unavailable, '域不在用：与原实现同一份形状');
  const staleQuota = quotaCaps({ ready: () => true, callSync() { throw new Error('quota-detail: method missing in the active generation'); } });
  assert.deepEqual(round(staleQuota()), unavailable, '在用代缺该方法：与域不在用同一份形状（不抛）');
  const live = quotaCaps({ ready: () => true, callSync: () => ({ locate: true, locateReason: '', grantSupported: true, sessionsGranted: 0 }) });
  assert.deepEqual(round(live()), { locate: true, locateReason: '', grantSupported: true, sessionsGranted: 0 }, '在用代有该方法：原样透传');
  assert.deepEqual(round(quotaCaps(null)()), unavailable, 'mainRuntime 未就绪同样回不可用');
});
