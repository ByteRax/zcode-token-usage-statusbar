'use strict';
/* A03「雪世界」W1·实例诊断登记（IF-v1 §2.1／§3.1，含 v1.0.1 勘误）：同一 vm 上下文（同一隔离世界
 * window）里同包（snowtale）live＋trial 两个实例——
 * - ready 载荷声明 caps={ai,events,diag}，hostApi/version 形状不变（§2.1）；
 * - __raxThemeDiags 按 instance 键登记、登记值是函数（读取时现算，t 前进；mode 随 promote 翻转），
 *   登记表是 Object.create(null)（§3.1）；
 * - dispose 只删自己的 instance 键与自己的 themeId 键；单入口 __raxThemeDiag 让渡给剩余实例；
 *   全部销毁后返回零资源快照（既有契约：instances=0、资源桶全零、phase="disposed"）；
 * - __raxSceneStats() 输出附 instance（单例统计归属，其它字段不变），dispose 后句柄清理。
 * 装载方式与 tests/theme-pack-scene-host.test.cjs 同源：真包工厂经 helpers/theme-pack-load.cjs 进空沙箱。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');

const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: 'none' }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function makeHarness() {
  const dom = pack.makeThemeDom({}, { make2dContext: pack.makeCtxStub });
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  return { dom, exports, sent, post: (m) => sent.push(m) };
}

test('双实例登记：值是现算函数且按 instance 独立、mode 正确可翻转；dispose 只删自己的键并让渡单入口；全销毁后零资源快照', async () => {
  const h = makeHarness();
  const idA = '1'.repeat(32), nonceA = '2'.repeat(32);
  const idB = '3'.repeat(32), nonceB = '4'.repeat(32);
  const live = pack.activatePack(h.exports, h.dom, { n: 1, post: h.post });
  const trial = pack.activatePack(h.exports, h.dom, { n: 3, post: h.post });
  assert.equal(live.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'hello' }), true);
  live.handle(pack.packMount(live, 1, { layer: h.dom.makeLayer() }));
  trial.handle(pack.packMount(trial, 3, { mode: 'trial', layer: h.dom.makeLayer() }));
  const reg = h.dom.win.__raxThemeDiags;
  assert.ok(reg, '登记表已建');
  assert.equal(Object.getPrototypeOf(reg), null, '登记表是 Object.create(null)');
  assert.equal(typeof reg[idA], 'function', '登记值是函数（读取时现算）');
  assert.equal(typeof reg[idB], 'function', '登记值是函数（读取时现算）');
  assert.notEqual(reg[idA], reg[idB], '两实例各自登记、互不相同');
  const rowA = reg[idA](), rowB = reg[idB]();
  assert.equal(rowA.instance, idA);
  assert.equal(rowB.instance, idB);
  assert.equal(rowA.themeId, 'snowtale');
  assert.equal(rowB.themeId, 'snowtale');
  assert.equal(rowA.mode, 'live', 'live 实例 mode=live');
  assert.equal(rowB.mode, 'trial', 'trial 实例 mode=trial');
  assert.equal(rowA.version, pack.entryVersion());
  assert.equal(rowB.version, pack.entryVersion());
  /* 现算语义：连续两次调用 t 前进（资源页签靠相邻两拍差分）。 */
  const t1 = reg[idA]().t;
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(reg[idA]().t > t1, '连续两次调用 t 前进');
  /* promote：trial 实例的行 mode 翻转为 live（现算，随 trial 标志）。 */
  assert.equal(trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'promote' }), true);
  assert.equal(reg[idB]().mode, 'live', 'promote 后行 mode 翻转为 live');
  for (const row of [reg[idA](), reg[idB]()]) {
    const keys = Object.keys(row);
    assert.ok(keys.length <= 32, '总键 ≤ 32');
    for (const key of keys) {
      const v = row[key];
      if (typeof v === 'number') assert.equal(Number.isFinite(v), true, key + ' 数值有限');
      if (typeof v === 'string') assert.ok(v.length <= 64, key + ' 字符串 ≤ 64');
    }
  }
  /* 单入口是最后激活者（trial 实例）。 */
  assert.equal(h.dom.win.__raxThemeDiag.__zuInstance, idB);
  /* 销毁单入口持有者（trial）：只删自己的 instance 键与自己的 themeId 键；单入口让渡给剩余 live 实例。 */
  assert.equal(trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'dispose' }), true);
  assert.equal(reg[idB], undefined, '自己的 instance 键已删');
  assert.equal(reg[idA]().mode, 'live', '剩余实例的键不动');
  /* 审查 F4：themeId 键是同包共用锚——trial 先销毁时让渡给存活的 live 实例，不再无条件删。 */
  assert.equal(reg.snowtale.__zuInstance, idA, 'themeId 键让渡给存活的 live 实例（旧消费者不失锚）');
  assert.equal(h.dom.win.__raxThemeDiag.__zuInstance, idA, '单入口让渡给剩余实例');
  assert.equal(h.dom.win.__raxThemeDiag().instances, 1, '让渡后单入口反映存活实例');
  /* 全部销毁：没有剩余实例 → 保留一个返回零资源快照的函数（既有契约）。 */
  assert.equal(live.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'dispose' }), true);
  assert.equal(reg[idA], undefined);
  assert.equal(Object.keys(reg).length, 0, '登记表清空（只动过自己的键）');
  const zero = h.dom.win.__raxThemeDiag();
  assert.equal(zero.instances, 0, 'instances=0');
  assert.equal(zero.tickers + zero.listeners + zero.textures + zero.canvases + zero.audioContexts, 0, '资源桶全零');
  assert.equal(zero.phase, 'disposed');
});

/* 审查 F4：trial 先销毁、live 仍存活——__raxThemeDiags.snowtale 让渡给 live 的现算函数（mode 恒 live、
 * t 前进），旧消费者不失去 themeId 锚；live 也销毁后才清键。 */
test('themeId 锚让渡：trial 先销毁后 __raxThemeDiags.snowtale 仍指向存活的 live 实例，live 销毁后才清键', async () => {
  const h = makeHarness();
  const idA = '1'.repeat(32), nonceA = '2'.repeat(32);
  const idB = '3'.repeat(32), nonceB = '4'.repeat(32);
  const live = pack.activatePack(h.exports, h.dom, { n: 1, post: h.post });
  const trial = pack.activatePack(h.exports, h.dom, { n: 3, post: h.post });
  live.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'hello' });
  live.handle(pack.packMount(live, 1, { layer: h.dom.makeLayer() }));
  trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'hello' });
  trial.handle(pack.packMount(trial, 3, { mode: 'trial', layer: h.dom.makeLayer() }));
  const reg = h.dom.win.__raxThemeDiags;
  assert.equal(reg.snowtale.__zuInstance, idB, '初始：单入口最后激活者是 trial');
  assert.equal(trial.handle({ __raxTheme: nonceB, dir: 'host', instance: idB, type: 'dispose' }), true);
  assert.equal(reg.snowtale.__zuInstance, idA, 'trial 先销毁：themeId 锚让渡给存活的 live 实例');
  const t1 = reg.snowtale().t;
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(reg.snowtale().t > t1, '让渡后 themeId 锚仍是现算函数（t 前进）');
  assert.equal(reg.snowtale().mode, 'live');
  assert.equal(live.handle({ __raxTheme: nonceA, dir: 'host', instance: idA, type: 'dispose' }), true);
  assert.equal(reg.snowtale, undefined, '没有剩余实例才清 themeId 键');
  assert.equal(h.dom.win.__raxThemeDiag().instances, 0, '零资源快照契约不变');
});

test('ready 载荷：caps 声明 ai/events/diag，hostApi/version 形状不变（IF-v1 §2.1）', () => {
  const h = makeHarness();
  const nonce = '2'.repeat(32), id = '1'.repeat(32);
  const inst = pack.activatePack(h.exports, h.dom, { n: 1, post: h.post });
  assert.equal(inst.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'hello' }), true);
  assert.deepEqual(h.sent.map((m) => m.type), ['ready']);
  const ready = h.sent[0];
  assert.equal(ready.hostApi, 1, 'hostApi 形状不变');
  assert.equal(ready.version, pack.entryVersion(), 'version＝锁钉版本（boot.version）');
  /* caps 对象产自 vm 世界，拷到宿主侧再比对（deepStrictEqual 按原型判等）。 */
  assert.deepEqual(Object.assign({}, ready.caps), { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 }, 'caps 只声明真实消费的能力（W2 link/policy、W4 weather，IF-v2 §I）');
});

test('__raxSceneStats() 附 instance：其它字段不变；dispose 后句柄清理（IF-v1 §3.1）', async () => {
  const h = makeHarness();
  const nonce = '2'.repeat(32), id = '1'.repeat(32);
  /* 包装发生在首帧后，作用于「已暴露」的句柄（生产里由 13-engine-bridge 在 GPU 挂载时暴露；
   * Canvas2D 回退不暴露＝无句柄不包装）。这里预先放一个等价 getter 模拟已暴露状态。 */
  Object.defineProperty(h.dom.win, '__raxSceneStats', { configurable: true, get: () => ({ pileMode: 'none', frames: 3 }) });
  const inst = pack.activatePack(h.exports, h.dom, { n: 1, post: h.post });
  inst.handle(pack.packMount(inst, 1, { layer: h.dom.makeLayer() }));
  for (let i = 0; i < 20 && !h.sent.some((m) => m.type === 'firstFrame'); i++) {
    const list = [...h.dom.win.rafFrames.entries()]; h.dom.win.rafFrames.clear();
    for (const [, fn] of list) fn(i * 50);
    for (let j = 0; j < 5; j++) await new Promise((r) => setImmediate(r));
  }
  assert.ok(h.sent.some((m) => m.type === 'firstFrame'), '首帧已出（包装时机在首帧后）');
  /* 句柄语义与生产一致：getter 返回统计对象（domain-theme DIAG_SCRIPT／resmon 都是读属性，不调用）。 */
  const stats = h.dom.win.__raxSceneStats;
  assert.ok(stats, '句柄可读');
  assert.equal(stats.instance, id, '输出附 instance');
  assert.equal(stats.pileMode, 'none', '其它字段不变');
  assert.equal(stats.frames, 3, '其它字段不变');
  inst.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'dispose' });
  assert.equal(h.dom.win.__raxSceneStats, undefined, 'dispose 后本实例的包装句柄清理');
  assert.equal(Object.keys(h.dom.win.__raxThemeDiags).length, 0, '登记行已删');
});
