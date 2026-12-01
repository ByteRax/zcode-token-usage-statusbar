'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readOverlayPart, readInjectSource } = require('./helpers/overlay-extract.cjs');

/* issue #549 设置接线（specs/project-custom-icons.md §5.6/F10）：
 * ⚙ 面板开关行与状态行在 06 分片 HTML；09 syncPanel 挂文档级同步、change 委托乐观更新；
 * 四处弹层登记对称（OWN_LAYER_SEL ↔ 00 自清 ↔ isOwnOverlay ↔ dispose）；no-drag 规则；
 * inject 动作分支。zuPicoUiSyncSettings 行为：勾选/置灰/三态提示随 store 真值。 */

const SIX = readOverlayPart('06-instance-dom-and-styles.js');
const NINE = readOverlayPart('09-instance-settings-and-notes.js');
const TEN = readOverlayPart('10-instance-subpanel-and-composer.js');
const BOOT = readOverlayPart('00-boot-state-i18n.js');
const DET = readOverlayPart('03-deterministic-turns-and-verbs.js');
const INJECT = readInjectSource();
const REG_SRC = readOverlayPart('05-project-icons-registry.js');
const STORE_SRC = readOverlayPart('05-project-icons-store.js');
const UI_SRC = readOverlayPart('05-project-icons-ui.js');

test('settings wiring: toggle row + status line in panel HTML; syncPanel and change hookups', () => {
  assert.ok(SIX.indexOf('class="zu-pico-enable"') >= 0, '06 设置行勾选框');
  assert.ok(SIX.indexOf('zu-pico-status-line') >= 0, '06 状态行');
  assert.ok(SIX.indexOf('为本机项目设置 Emoji 或内置图标') >= 0, '开关说明文案（关闭不删配置）');
  assert.ok(NINE.indexOf('zu-pico-enable') >= 0 && NINE.indexOf('zuPicoUiSyncSettings') >= 0, '09 syncPanel 挂同步');
  assert.ok(NINE.indexOf('t2.classList.contains("zu-pico-enable")') >= 0, '09 change 委托分支');
  assert.ok(NINE.indexOf('zuPicoStore.setEnabled') >= 0, 'change 走 store 动作');
  assert.ok(NINE.indexOf('zuPicoStore.probe(true)') >= 0, '冲突强制重探');
});

test('own-layer symmetry: .zu-pico-ov registered in OWN_LAYER_SEL, boot cleanup, isOwnOverlay, no-drag; dispose wired', () => {
  for (const [name, src] of [['06 no-drag', SIX], ['00 自清', BOOT], ['10 OWN_LAYER_SEL', TEN], ['10 isOwnOverlay', TEN]]) {
    assert.ok(src.indexOf('.zu-pico-ov') >= 0, `${name} 必须登记 .zu-pico-ov`);
  }
  assert.ok(DET.indexOf('zuPicoDispose') >= 0, '03 overlay 级 dispose 挂 zuPicoDispose');
  // AntiReworkContractTests 会做精确集合对称校验，这里只锁本功能类名在场
  const m = TEN.match(/var OWN_LAYER_SEL = "([^"]+)";/);
  assert.ok(m && m[1].indexOf('.zu-pico-ov') >= 0);
  assert.ok(SIX.indexOf('.zu-pico-ov{-webkit-app-region:no-drag}') >= 0 || SIX.indexOf('.zu-pico-ov,') >= 0, 'no-drag 规则含 picker 遮罩');
  assert.ok(INJECT.indexOf('"project-icons-read"') >= 0 && INJECT.indexOf('handleProjectIconsRequest') >= 0, 'inject 动作链分支在场');
});

function makeSandbox() {
  class FakeEl {
    constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; this.parentNode = null; this.listeners = {}; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
    get textContent() { return this._t || ''; }
    set textContent(v) { this._t = String(v); }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  }
  const box = new FakeEl('input');
  box.setAttribute('class', 'zu-pico-enable');
  const status = new FakeEl('div');
  status.setAttribute('class', 'zu-pico-status-line');
  const panel = new FakeEl('div');
  panel.appendChild(box);
  panel.appendChild(status);
  const sb = {
    document: {
      createElement: () => new FakeEl('span'),
      createElementNS: () => new FakeEl('svg'),
      getElementById: () => null,
      querySelectorAll: (sel) => (sel.indexOf('zu-pico-enable') >= 0 || sel.indexOf('zu-pico-status-line') >= 0) ? [box, status].filter((n) => n.attrs.class === sel.replace(/^\./, '').trim() || sel.indexOf(n.attrs.class.split(/\s+/)[0]) >= 0) : [],
      addEventListener() { }, removeEventListener() { },
      body: null, head: new FakeEl('head'),
    },
    window: { __zusagePluginRequests: [] },
    L: (zh) => zh,
    stale: () => false,
    MY_GEN: 1,
    FATAL: {},
    ZU_OPF_FILES_SEL: '[data-testid^="x"]',
    pluginRequest: () => 'r',
    MutationObserver: class { observe() { } disconnect() { } },
    performance: { now: () => 0 },   // 冻结 perf 时钟：heavy() 的跳拍门（v349）不吃墙钟，见 tests/test_fixture_portability.py
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() { },
    setTimeout: () => 0,
    clearTimeout() { },
    setInterval: () => 0,
    clearInterval() { },
    createVisibleInterval: () => 0,
    onVisibilityResume() { },
    KeyboardEvent: class { },
    zuConfirm() { },
    JSON, Object, Array, Number, String, Boolean, Date, Math, Set, Map, RegExp, Error, Promise,
  };
  vm.createContext(sb);
  vm.runInContext(REG_SRC, sb, { filename: 'r.js' });
  vm.runInContext(STORE_SRC, sb, { filename: 's.js' });
  vm.runInContext(UI_SRC, sb, { filename: 'u.js' });
  return { sb, box, status };
}

test('zuPicoUiSyncSettings: enabled+supported -> checked enabled; unsupported -> unchecked-disabled with hint', async () => {
  const { sb, box, status } = makeSandbox();
  const st = sb.zuPicoStore.get();
  st.supported = true;
  st.enabled = true;
  sb.zuPicoUiSyncSettings();
  assert.equal(box.checked, true);
  assert.equal(box.disabled, false);
  assert.equal(status.textContent, '');
  st.supported = false;
  st.enabled = false;
  sb.zuPicoUiSyncSettings();
  assert.equal(box.checked, false);
  assert.equal(box.disabled, true);
  assert.ok(status.textContent.indexOf('需要更新/重启') >= 0, '旧主进程提示重启');
  st.supported = true;
  st.state = 'corrupt';
  sb.zuPicoUiSyncSettings();
  assert.ok(status.textContent.indexOf('损坏') >= 0, '损坏提示');
  st.state = 'unsupported-schema';
  sb.zuPicoUiSyncSettings();
  assert.ok(status.textContent.indexOf('更新版本') >= 0, '未来 schema 提示');
});
