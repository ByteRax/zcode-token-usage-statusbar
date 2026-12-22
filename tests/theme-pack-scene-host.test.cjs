'use strict';
/* 桥端点（规格 §9.2）全链路用例：信封校验、mount→firstFrame、env/settings/suspend/resume、
 * dispose 清零、统计增量、T20（WebGL2 不可用→Canvas2D 回落仍出首帧）。
 * FX/Pixi 以桩注入（隔离世界语义：包内拿不到主世界全局）；夹具 DOM 见 theme-pack-load.makeThemeDom。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const pack = require('./helpers/theme-pack-load.cjs');

const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };
const NULL_FX = { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: 'none' }), pause() {}, resume() {}, dispose() {} }),
  raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };

function makeHarness(options = {}) {
  const dom = pack.makeThemeDom({}, Object.assign({ make2dContext: pack.makeCtxStub }, options));
  const { exports } = pack.loadPack({ pixi: FAILING_PIXI, fx: NULL_FX,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  const instance = pack.activatePack(exports, dom, { post: (m) => sent.push(m) });
  const types = () => sent.map((m) => String(m.type) + (m.phase ? ':' + m.phase : '') + (m.code ? ':' + m.code : '')).join(',');
  /* rAF 时钟单调推进：重复 pump 不得让帧时间倒流（delta=max(0,…) 会停掉物理推进）。 */
  let clock = 0;
  async function pump(rounds = 6) {
    for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
      const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(clock += 50);
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    for (let i = 0; i < rounds && dom.win.rafFrames.size; i++) {
      const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(clock += 50);
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
  return { dom, exports, sent, instance, types, pump, tick() { return clock += 33; } };
}

test('信封校验：nonce/dir/instance 全等、只收纯对象、未知类型丢弃并计数', () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  assert.equal(h.instance.handle({ __raxTheme: 'x'.repeat(32), dir: 'host', instance: id, type: 'hello' }), false, 'nonce 不符丢弃');
  assert.equal(h.instance.handle({ __raxTheme: nonce, dir: 'pkg', instance: id, type: 'hello' }), false, '方向不符丢弃');
  assert.equal(h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: '9'.repeat(32), type: 'hello' }), false, '实例不符丢弃');
  assert.equal(h.instance.handle([1, 2, 3]), false, '数组不是纯对象');
  assert.equal(h.instance.handle('hello'), false, '字符串不是纯对象');
  assert.equal(h.instance.handle(null), false);
  assert.equal(h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'bogus' }), false, '未知类型丢弃');
  assert.equal(h.sent.length, 0, '被丢弃的消息不产生任何发送');
  assert.ok(h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'hello' }), '合法 hello 接受');
  assert.deepEqual(h.sent.map((m) => m.type), ['ready']);
  assert.equal(h.sent[0].hostApi, 1);
  assert.equal(h.sent[0].version, pack.packVersions().versions.snowtale, 'ready 版本随包 PKG_VERSION 自洽（升版不再漏改钉子）');
  assert.equal(h.dom.win.__raxThemeDiag().dropped, 1, '未知类型进诊断计数');
});

test('mount 载荷校验：坏模式／坏设置／坏运行时走 fault，不建会话', () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  const base = { __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 1, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' } };
  h.instance.handle({ ...base, mode: 'blast' });
  assert.equal(h.types(), 'fault:init_failed', '未知模式 fault');
  h.instance.handle({ ...base, settings: { ...pack.packDefaults(), density: 99999 } });
  assert.equal(h.types(), 'fault:init_failed,fault:init_failed', '非法设置 fault');
  h.instance.handle({ ...base, runtime: { quality: 'turbo' } });
  assert.equal(h.types(), 'fault:init_failed,fault:init_failed,fault:init_failed', '非法运行时 fault');
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'degraded');
  /* 合法 mount 仍可建会话（fault 不是终局锁）。 */
  h.instance.handle(base);
  assert.match(h.types(), /status:mounting/);
});

test('mount live：真实渲染后单发 firstFrame；重复 mount 原地吸收；dispose 清零', async () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 1, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, env: { busy: false, mobile: false, panelOpen: false } });
  assert.match(h.types(), /status:mounting/);
  await h.pump();
  assert.match(h.types(), /status:running/);
  assert.equal(h.sent.filter((m) => m.type === 'firstFrame').length, 1, 'firstFrame 恰好一次（首帧真实渲染后）');
  assert.ok(h.sent.filter((m) => m.type === 'firstFrame')[0].t >= 0, 'firstFrame 携带时间戳');
  const before = h.sent.length;
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 2, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'eco' } });
  assert.equal(h.sent.length, before, '重复 mount 不重建会话');
  /* 统计增量：落雪经 onMetric 原样上报（去抖在 Core）。雪花落底需要真实下落时间，多泵几拍。 */
  for (let round = 0; round < 10 && !h.sent.some((m) => m.type === 'stats'); round++) {
    for (let i = 0; i < 40 && h.dom.win.rafFrames.size; i++) {
      const list = [...h.dom.win.rafFrames.entries()]; h.dom.win.rafFrames.clear();
      for (const [, fn] of list) fn(h.tick());
    }
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  }
  const stats = h.sent.filter((m) => m.type === 'stats');
  assert.ok(stats.length >= 1, '统计增量已上报');
  for (const message of stats) {
    const keys = Object.keys(message.delta);
    assert.ok(keys.length >= 1 && keys.length <= 16, 'delta 指标数 1..16');
    for (const key of keys) {
      assert.match(key, /^[a-z][A-Za-z0-9]{0,31}$/);
      assert.equal(Number.isSafeInteger(message.delta[key]) && message.delta[key] > 0, true, key);
    }
  }
  assert.equal(h.dom.win.__raxThemeDiag().canvases, 1);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'dispose', reason: 'native' });
  const diagAfterDispose = h.dom.win.__raxThemeDiag();
  assert.equal(diagAfterDispose.instances, 0, 'dispose 后 instances=0');
  assert.equal(diagAfterDispose.tickers + diagAfterDispose.listeners + diagAfterDispose.canvases + diagAfterDispose.textures + diagAfterDispose.audioContexts, 0, 'dispose 后资源计数全零（钩子保留，不算泄漏）');
  assert.equal(diagAfterDispose.phase, 'disposed');
  assert.equal(h.dom.win.rafFrames.size, 0, 'rAF 清零');
  assert.equal(h.dom.docEvents.size, 0, 'document 监听清零');
  assert.equal(h.dom.winEvents.size, 0, 'window 监听清零');
  const afterDispose = h.sent.length;
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'hello' });
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 3, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' } });
  assert.equal(h.sent.length, afterDispose, 'dispose 后不再收发任何消息');
});

test('env／invalidate／settings：busy 翻转与热更设置不动场景；非法设置丢弃', async () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 1, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, env: { busy: false, mobile: false, panelOpen: false } });
  await h.pump();
  assert.match(h.types(), /status:running/);
  const framesBefore = h.sent.filter((m) => m.type === 'firstFrame').length;
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'env', busy: true, mobile: false, panelOpen: true });
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'invalidate' });
  await h.pump();
  assert.equal(h.sent.filter((m) => m.type === 'firstFrame').length, framesBefore, 'env/invalidate 不重发 firstFrame');
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'running', 'busy 翻转只调节拍，不拆场景');
  const canvasesBefore = h.dom.win.__raxThemeDiag().canvases;
  const sentBefore = h.sent.length;
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'settings', settings: { ...pack.packDefaults(), density: 620, plowStyle: 'ice' }, runtime: { quality: 'balanced' } });
  await h.pump();
  assert.equal(h.dom.win.__raxThemeDiag().canvases, canvasesBefore, '热更设置不重挂画布');
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'running');
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'settings', settings: { ...pack.packDefaults(), gifts: 'yes' } });
  assert.ok(h.sent.slice(sentBefore).every((m) => m.type !== 'fault'), '非法设置静默丢弃（主进程已校验的信道防御）');
});

test('suspend／resume（PC4 让位）：挂起停拍保资源，归还后恢复运行', async () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'live', generation: 1, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, env: { busy: false, mobile: false, panelOpen: false } });
  await h.pump();
  const diag = h.dom.win.__raxThemeDiag();
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'suspend' });
  assert.match(h.types(), /status:suspended/);
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'suspended');
  assert.equal(h.dom.win.__raxThemeDiag().canvases, diag.canvases, '挂起不拆画布（visibility:hidden 语义）');
  await h.pump();
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'resume' });
  await h.pump();
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'running', '归还槽位后恢复运行');
});

test('T20：WebGL2 不可用时 Canvas2D 回落照常出首帧（GPU 桩 mount 失败）', async () => {
  const h = makeHarness();
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode: 'trial', generation: 1, layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'balanced' }, env: { busy: false, mobile: false, panelOpen: false } });
  await h.pump();
  assert.equal(h.sent.filter((m) => m.type === 'firstFrame').length, 1, 'Canvas2D 路径出首帧');
  assert.equal(h.dom.win.__raxThemeDiag().phase, 'running');
  assert.ok(h.sent.every((m) => m.type !== 'fault'), '回落不是故障');
});

test('ui 消息：未 mount 时安全渲染设置表单，open:false 清空', () => {
  const h = makeHarness();
  const TEl = require('./helpers/mini-dom.cjs').TEl;
  const slot = new TEl('div');
  const n = 1, nonce = '2'.repeat(32), id = '1'.repeat(32);
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'ui', open: false });
  assert.equal(h.sent.length, 0, 'open:false 且无界面时无操作');
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'ui', slot, settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, open: true });
  assert.ok(slot.querySelectorAll('[data-theme-field]').length >= 31, '表单字段渲染');
  assert.deepEqual(h.sent.map((m) => m.type), [], '打开表单不发 edit（草稿变化才发）');
  /* 真桥端点下的 edit 帧（2026-12-17 隔离宿主 #15）：旧单参 post 写法把整个载荷塞进 type，Core 判未知类型丢弃 */
  const depth = slot.querySelector('[data-theme-field="maxPileDepth"]');
  depth.value = '40';
  slot.listeners.find(([type]) => type === 'input')[1]({ target: depth });
  const edit = h.sent.at(-1);
  assert.equal(h.sent.length, 1);
  assert.equal(edit.type, 'edit', 'type 是字符串');
  assert.equal(edit.dir, 'pkg');
  assert.equal(edit.instance, id);
  assert.equal(edit.__raxTheme, nonce);
  assert.equal(edit.valid, true);
  assert.equal(edit.settings.maxPileDepth, 40);
  assert.equal(JSON.stringify(edit.runtime), '{"quality":"adaptive"}', 'vm 跨界对象按序列化比对');
  assert.equal(Object.keys(edit).length, 7, '信封 4 键＋载荷 3 键（settings/runtime/valid）');
  h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'ui', slot, open: false });
  assert.equal(slot.innerHTML, '', '关闭清空槽位');
});

test('T02 主路径：试用实例在遮挡（设置面板）开着时也出首帧；promote 后恢复读遮挡；live 实例首帧前同样忽略遮挡（#30）', async () => {
  const nonce = '2'.repeat(32), id = '1'.repeat(32);
  const env = { busy: false, mobile: false, panelOpen: true };
  const mount = (h, mode, generation) => h.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'mount', mode, generation,
    layer: h.dom.makeLayer(), settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, env });
  const diag = (h) => h.dom.win.__raxThemeDiag();
  /* 对照（2026-12-17 隔离宿主 #30）：live 实例首帧前同样忽略遮挡。回滚／热重载后 Core 是按 live 重新载入的，
   * 而回滚就是在面板里点的——此前 live 尊重遮挡（面板开着场景不挂载），它就永远等不到首帧，Core 停在 loading，
   * 雪景要等用户关掉面板才回来。Core 在首帧前一直隐藏图层（这一帧用户看不见）；首帧后恢复读遮挡。 */
  const live = makeHarness({ cover: true });
  mount(live, 'live', 1);
  await live.pump(12);
  assert.equal(live.sent.filter((m) => m.type === 'firstFrame').length, 1, 'live：遮挡下也出首帧（首帧前忽略遮挡）');
  assert.equal(diag(live).scene, 'suspended', 'live：首帧后恢复读遮挡，遮挡未撤即挂起');
  assert.match(String(diag(live).sceneReason), /covered/);
  live.dom.setCover(null);
  live.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'invalidate' });
  await live.pump(12);
  assert.equal(diag(live).scene, 'ready', 'live：遮挡撤走后恢复绘制');
  assert.equal(live.sent.filter((m) => m.type === 'firstFrame').length, 1, 'live：firstFrame 只发一次');

  /* 试用：同一遮挡下照常挂载并出首帧——Core 在首帧后才提交，这一帧画在隐藏图层里。 */
  const trial = makeHarness({ cover: true });
  mount(trial, 'trial', 1);
  await trial.pump(12);
  assert.equal(trial.sent.filter((m) => m.type === 'firstFrame').length, 1, 'trial：遮挡下也出首帧');
  assert.equal(diag(trial).scene, 'ready');
  /* 转正：恢复读遮挡，面板仍开着 → 挂起（停画、保资源，观感与现网一致）。 */
  assert.equal(trial.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'promote' }), true);
  await trial.pump(6);
  assert.equal(diag(trial).scene, 'suspended');
  assert.match(String(diag(trial).sceneReason), /covered/);
  assert.equal(diag(trial).canvases, 1, '挂起不拆资源');
  /* 面板关掉：下一拍恢复绘制，不重建会话（firstFrame 不再发第二次）。 */
  trial.dom.setCover(null);
  trial.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'invalidate' });
  await trial.pump(12);
  assert.equal(diag(trial).scene, 'ready');
  assert.equal(trial.sent.filter((m) => m.type === 'firstFrame').length, 1, 'firstFrame 仍只发一次');
  /* 未转正的试用不会因 promote 之外的任何消息放弃忽略遮挡：env 不改变试用语义。 */
  const trial2 = makeHarness({ cover: true });
  mount(trial2, 'trial', 1);
  trial2.instance.handle({ __raxTheme: nonce, dir: 'host', instance: id, type: 'env', busy: true, mobile: false, panelOpen: true });
  await trial2.pump(12);
  assert.equal(trial2.sent.filter((m) => m.type === 'firstFrame').length, 1, 'trial：env 后仍忽略遮挡');
});

test('statsView 消息：只回填统计卡，不重建表单、不动草稿；没有界面或形状不对时忽略（2026-12-17 隔离宿主 #25）', () => {
  const h = makeHarness();
  const TEl = require('./helpers/mini-dom.cjs').TEl;
  const slot = new TEl('div');
  const nonce = '2'.repeat(32), id = '1'.repeat(32);
  const to = (type, extra) => h.instance.handle(Object.assign({ __raxTheme: nonce, dir: 'host', instance: id, type }, extra));
  assert.equal(to('statsView', { stats: { today: {}, total: {} } }), true, '没有界面时安全忽略');
  to('ui', { slot, settings: pack.packDefaults(), runtime: { quality: 'adaptive' }, open: true, stats: { today: {}, total: {} } });
  const note = slot.querySelector('[data-theme-stats]');
  assert.match(note.textContent, /落雪 0，雪人 0，清扫 0/, 'ui 先带空账：缺键按 0，不出 undefined');
  const depth = slot.querySelector('[data-theme-field="maxPileDepth"]');
  depth.value = '40';
  slot.listeners.find(([type]) => type === 'input')[1]({ target: depth });   // 草稿改了还没关面板
  const editsBefore = h.sent.length;
  assert.equal(to('statsView', { stats: { today: { landedFlakes: 12 }, total: { landedFlakes: 100 } } }), true);
  assert.match(slot.querySelector('[data-theme-stats]').textContent, /今日：落雪 12，雪人 0，清扫 0。累计：落雪 100/, '只回填统计卡');
  assert.equal(h.sent.length, editsBefore, '回填统计不发 edit');
  assert.ok(slot.querySelector('[data-theme-field="maxPileDepth"]') === depth, '表单没有重建：还是同一个输入框');
  assert.equal(depth.value, '40', '在拖的草稿值还在');
  assert.equal(to('statsView', { stats: null }), true, '形状不对忽略');
  assert.equal(to('statsView', { stats: 'x' }), true);
  assert.equal(to('statsView'), true);
  assert.match(slot.querySelector('[data-theme-stats]').textContent, /落雪 12/, '坏形状不改统计卡');
});
