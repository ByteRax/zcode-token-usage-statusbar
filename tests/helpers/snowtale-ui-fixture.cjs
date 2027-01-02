'use strict';
/* SnowTale 设置弹框（21-settings-ui ＋ 20-scene-host onUi）会话级失效夹具（W3 回归，sfo-06 缺陷态）。
 *
 * 形态：makeThemeDom 全链路实例（不 mount——ui 消息路径无会话依赖，theme-pack-scene-host 已钉）＋
 * mini-dom TEl 槽元素挂进 TEl 文档链（isConnected 走 nodeType 9 回链）。真实宿主语义的两件事必须仿真：
 * ① Core 只把 data-zu-theme-slot 实例属性写在「当前」槽元素上，包侧 byRef 经 document.querySelector 解析
 *    （跨世界取元素的既有通道，20-scene-host.byRef）——夹具包装 doc.query支持该选择器；
 * ② MutationObserver 桩不自动派发回调，宿主在隐藏期清/换槽子树后由用例手动投递（等价浏览器微任务节拍）。
 * 断言纪律：actual/expected 一律标量；计数用 TEl 的 innerHTMLSets（包侧 DOM 写入次数）。 */
const pack = require('./theme-pack-load.cjs');
const { TEl, load } = require('./mini-dom.cjs');

const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: 'none' }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function makeUiHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  /* 槽元素文档链：TEl 根（nodeType 9）→ body → 槽；isConnected 沿 parentNode 回链为真。 */
  const uiRoot = new TEl('#ui-document'); uiRoot.nodeType = 9;
  const uiBody = new TEl('body'); uiRoot.appendChild(uiBody);
  dom.doc.body = uiBody;
  const baseQuery = dom.doc.querySelector;
  dom.doc.querySelector = (sel) => {
    if (/^\[data-zu-theme-slot="[0-9a-f]{32}"\]$/.test(String(sel))) return uiBody.querySelector(String(sel));
    return baseQuery.call(dom.doc, sel);
  };
  /* 收集包内创建的 MutationObserver（桩记录 observe/disconnect；回调由用例投递）。 */
  const observers = [];
  const BaseMO = dom.win.MutationObserver;
  dom.win.MutationObserver = class extends BaseMO {
    constructor(fn) { super(fn, 'mutation'); observers.push(this); }
  };
  const sent = [];
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const instance = pack.activatePack(exports, dom, { post: (m) => sent.push(m) });
  const id = '1'.repeat(32), nonce = '2'.repeat(32);
  function makeSlot() {
    const slot = new TEl('div');
    slot.setAttribute('data-zu-theme-slot', id);
    uiBody.appendChild(slot);
    return slot;
  }
  function ui(slot, extra = {}) {
    return instance.handle(Object.assign({ __raxTheme: nonce, dir: 'host', instance: id, type: 'ui',
      slot, settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, open: true, stats: { today: {}, total: {} } }, extra));
  }
  function closeUi() {
    return instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'ui', open: false });
  }
  function fields(slot) { return slot.querySelectorAll('[data-theme-field]').length; }
  function visibility(state) { dom.doc.visibilityState = state; dom.doc.emit('visibilitychange', {}); }
  function deliverMutations() { for (const o of observers) if (o.closed !== true) o.fn([], o); }
  function wipeSlot(slot) { load(slot, ''); }   // 宿主清空子树：不计入包侧写入计数
  return { dom, sent, instance, id, nonce, makeSlot, ui, closeUi, fields, visibility, deliverMutations, wipeSlot, uiBody, observers };
}

module.exports = { makeUiHarness };
