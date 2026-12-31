'use strict';
/* W5-A04 真机回修：SnowTale static 档的 wants-frames 门（合同 03-CONTRACT:16「静态只按失效重绘」）。
 *
 * 真机缺陷（2026-12-31 隔离 ZCode 实例，w5/device/s7m-static-draw.json）：全局档切 static
 * （policy={mode:static,level:3,reason:user}）后，面板关着、无人输入，SnowTale 仍以 60fps 全量重绘
 * ——6 秒 __raxSceneStats().frames +360、2400×1600 画布 drawElements/drawElementsInstanced 13830 次，
 * 与 auto 档同量级；Obsidian 同时刻 0 帧（正确）。根因：渲染层的零 rAF 门从未接线——10-snow-physics
 * 的注释（A10 r2 N6）承诺「11-render／13-engine-bridge 消费 linkPolicy().static」，但两个文件里没有
 * 任何消费代码；模拟侧 staticHold 只冻结环境动画，渲染循环照常逐帧提交。
 *
 * 真机等价夹具＝真包工厂（20-scene-host 宿主消息链 →07-document→coordinator→15-snow-pack→
 * 13-engine-bridge）＋真 FX runtime（src/theme-engine 全文件装配：真 clock／visibility／resize／
 * pixi-renderer）＋Pixi 桩（Application.render 计数＝每帧一次全场景 GPU 提交，对应真机的
 * drawElements/drawElementsInstanced 计数口径）＋测试时钟（rAF 帧时间戳／performance.now／定时器同轴）。
 * policy 帧走宿主消息入口（20-scene-host.onPolicy），与真机链同形。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const pack = require('./helpers/theme-pack-load.cjs');
const sceneFx = require('./helpers/snowfx-scene-fixture.cjs');
const { createThemeTestClock } = require('./helpers/snowfx-test-clock.cjs');

const ENGINE_FILES = [
  'src/theme-engine/runtime/fx-events.js',
  'src/theme-engine/runtime/fx-batch.js',
  'src/theme-engine/runtime/fx-clock.js',
  'src/theme-engine/runtime/fx-quality.js',
  'src/theme-engine/runtime/fx-visibility.js',
  'src/theme-engine/runtime/fx-resize.js',
  'src/theme-engine/motion/rax-motion.js',
  'src/theme-engine/integration/host-surface-adapter.js',
  'src/theme-engine/renderers/pixi-renderer.js',
  'src/theme-engine/renderers/webgl2-renderer.js',
  'src/theme-engine/runtime/fx-runtime.js',
  'src/theme-engine/index.js'
];

/* 真 FX runtime（与 theme-engine-runtime.test.cjs 同一装配面）。只暴露 raxCreateThemeFxRuntime：
 * 不给 raxCreateInstancedQuadBatch——迷你 Pixi 桩没有真缓冲，45 的判定落 fx-no-instanced-quad
 * 回退 Sprite 池（帧门语义与绘制路径无关，每帧仍是一次 renderer.render 提交）。 */
function loadRealFx() {
  const ctx = { console, Math, JSON, Object, Array, Number, String, Set, Map, Promise, Error, TypeError, setTimeout, clearTimeout };
  vm.createContext(ctx);
  for (const rel of ENGINE_FILES) vm.runInContext(fs.readFileSync(path.join(pack.ROOT, rel), 'utf8'), ctx, { filename: rel });
  return { raxCreateThemeFxRuntime: ctx.raxCreateThemeFxRuntime };
}

/* Pixi 桩＝snowfx-scene-fixture 的 miniPixi（42-scene 挂载全链已验证的类面）＋计数版 Application
 * （init 成功＝GPU 路径建立；render() 计数＝本帧 GPU 提交一次）。gl 桩报 WebGL 2（fx 的 glFacts 与
 * 42 的 backend 判定读它）。 */
function makeGpuPixi() {
  const { Pixi } = sceneFx.miniPixi();
  /* 42-scene 挂载用的容器面补齐（miniPixi 的 Node 只有 addChild）：纵深容器按序插入等。 */
  Pixi.Container.prototype.addChildAt = function (c, i) {
    c.parent = this; this.children.splice(Math.max(0, Math.min(i | 0, this.children.length)), 0, c); return c;
  };
  Pixi.Container.prototype.removeChild = function (c) {
    const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c;
  };
  Pixi.Container.prototype.getChildAt = function (i) { return this.children[i]; };
  /* r6：canvas DOM 事件登记（additive，既有用例不派发不受影响）——真机 contextrestored 链是
   * canvas webglcontextlost/restored → pixi-renderer（fx 2.1 A04-01 接线）→ fx 总线 → 13-engine-bridge，
   * 桩画布登记监听后测试按真链派发，不绕过任何一层。 */
  const stats = { renders: 0, canvasEvents: new Map() };
  Pixi.RendererType = { WEBGL: 1 };
  Pixi.Application = class {
    constructor() {
      this.ticker = { stop() { } };
      this.stage = new Pixi.Container();
      this.canvas = { width: 0, height: 0, style: {}, setAttribute() { },
        addEventListener(type, fn) {
          let list = stats.canvasEvents.get(type);
          if (!list) { list = []; stats.canvasEvents.set(type, list); }
          list.push(fn);
        },
        removeEventListener() { }, remove() { }, parentNode: null };
      this.renderer = {
        type: 1, resolution: 1,
        gl: { VERSION: 7937, getParameter: () => 'WebGL 2.0 (test-stub)', getExtension: () => null,
          getSupportedExtensions: () => [], getContextAttributes: () => ({ alpha: true }) },
        resize() { }
      };
      this.render = () => { stats.renders++; };
    }
    async init() { return this; }
    destroy() { }
  };
  return { Pixi, stats };
}

/* 扩展的 2D 上下文桩：makeCtxStub 之外补图集/装饰绘制面（drawImage／bezierCurveTo／measureText，
 * 40-scene-assets 的画法）。 */
function makeAssetCtxStub() {
  const ctx = pack.makeCtxStub();
  ctx.drawImage = () => { };
  ctx.bezierCurveTo = () => { };
  ctx.arcTo = () => { };
  ctx.measureText = () => ({ width: 8 });
  return ctx;
}

const ID = '1'.repeat(32), NONCE = '2'.repeat(32);

function makeHarness() {
  const clock = createThemeTestClock({ frameMs: 1000 / 60 });
  const dom = pack.makeThemeDom({}, { make2dContext: makeAssetCtxStub, clock });
  /* fx-resize 的 DPR 监看走 matchMedia(resolution)＋MediaQueryList.addEventListener（真浏览器语义）。 */
  dom.win.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
  const gpu = makeGpuPixi();
  const fx = loadRealFx();
  let rendererApi = null;
  const hooks = function (sites) {
    const orig = sites.zuThemeCreateEngineRenderer.get();   /* get/set 是工厂提供的函数对：get() 取当前绑定 */
    sites.zuThemeCreateEngineRenderer.set(function (opts) {
      const r = orig(opts);
      if (r) rendererApi = r;
      return r;
    });
  };
  const { exports } = pack.loadPack({ pixi: gpu.Pixi, fx,
    globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh },
    hooks });
  const sent = [];
  const h = { dom, clock, exports, sent, post: (m) => sent.push(m), gpu, rendererApi: () => rendererApi, inst: null };
  h.diag = () => h.dom.win.__raxThemeDiags[ID]();
  /* __raxSceneStats 两段历史形态：GPU 桥 expose 的 getter 返回 stats 对象；interim Canvas2D 先发首帧时
   * wrapSceneStats 不再重跑（20 层 firstFrame 单发门），故属性保持对象形态——两种都兼容读取。 */
  h.sceneFrames = () => {
    try {
      const v = h.dom.win.__raxSceneStats;
      const s = typeof v === 'function' ? v() : v;
      return s && typeof s.frames === 'number' ? s.frames : -1;
    } catch (e) { return -1; }
  };
  /* 泵挂载链（watch 首读→reconcile→interim Canvas2D→GPU 接管）：rAF 帧／到期定时器／微任务交替。 */
  h.settle = async function (rounds) {
    const limit = rounds || 60;
    for (let i = 0; i < limit; i++) {
      for (let k = 0; k < 4; k++) await new Promise((r) => setImmediate(r));
      const api = h.rendererApi();
      if (api && api.ready && api.diagnostics && api.diagnostics().renderer === 'pixi') break;
      h.clock.advanceFrame(1000 / 60);
    }
    for (let k = 0; k < 6; k++) await new Promise((r) => setImmediate(r));
  };
  /* 泵 N 秒的 60Hz 帧（假时钟）：每帧同时触发到期的宿主定时器（watch 节流／防抖都在这条轴上）。 */
  h.tickSeconds = function (secs) {
    const steps = Math.round(secs * 60);
    for (let i = 0; i < steps; i++) h.clock.advanceFrame(1000 / 60);
    return steps;
  };
  /* r6：事件窗口——记录渲染数 → 派发事件 → 微任务泵（揭盖的 resume 走 rt.reconcile 异步链）→
   * 泵 N 秒（缺省 2），返回该窗口的 GPU 提交增量。 */
  h.eventWindow = async function (dispatch, secs) {
    const before = h.gpu.stats.renders;
    dispatch();
    await h.settle(1);
    h.tickSeconds(secs === undefined ? 2 : secs);
    return h.gpu.stats.renders - before;
  };
  h.mountLive = async function () {
    const inst = pack.activatePack(h.exports, h.dom, { post: h.post });
    assert.equal(inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'hello' }), true);
    inst.handle(pack.packMount(inst, 1, { layer: h.dom.makeLayer() }));
    await h.settle();
    const api = h.rendererApi();
    assert.ok(api && api.ready, 'GPU 引擎桥已接管（真机等价：13-engine-bridge 挂载链）');
    assert.equal(api.diagnostics().renderer, 'pixi', '渲染后端＝pixi（真机 GPU 路径）');
    h.inst = inst;
    return inst;
  };
  h.policyFrame = function (seq, mode, level, reason) {
    return { __raxTheme: NONCE, dir: 'host', instance: ID, type: 'policy',
      version: 1, generation: 1, seq, mode, level, reason };
  };
  return h;
}

test('真机回修①：static 档下稳定 10 秒零绘制——GPU 场景帧计数与 Application.render 提交全部停住', async () => {
  const h = makeHarness();
  await h.mountLive();
  /* auto 基线：循环活着（每帧一次提交），与本轮修复前的行为一致。 */
  const renders0 = h.gpu.stats.renders;
  h.tickSeconds(1);
  const rendersAuto = h.gpu.stats.renders - renders0;
  assert.ok(rendersAuto >= 50, 'auto 档基线：1 秒约 60 次提交（实得 ' + rendersAuto + '）');
  assert.equal(h.diag().policyLevel, 0, '初始档 0');

  /* 全局档切 static（真机同载荷：policy={mode:static,level:3,reason:user}）。 */
  assert.equal(h.inst.handle(h.policyFrame(1, 'static', 3, 'user')), true);
  const api = h.rendererApi();
  assert.equal(api.diagnostics().policyStatic, true, 'wants-frames 门已关（诊断可见）');

  /* 稳定 10 秒：绘制调用 0、runtime 帧与场景帧不前进。 */
  const renders1 = h.gpu.stats.renders;
  const runtimeFrames1 = api.diagnostics().frames;
  const sceneFrames1 = h.sceneFrames();
  assert.ok(sceneFrames1 >= 0, '__raxSceneStats 句柄在（真实首帧已过）');
  h.tickSeconds(10);
  assert.equal(h.gpu.stats.renders - renders1, 0, '10 秒零 GPU 提交');
  assert.equal(api.diagnostics().frames - runtimeFrames1, 0, '10 秒 runtime 帧不前进');
  assert.equal(h.sceneFrames(), sceneFrames1, '10 秒场景帧不前进');
});

test('真机回修②：static 下失效一次恰重绘一次——宿主 busy 变化热迁移后补一帧，循环不复燃', async () => {
  const h = makeHarness();
  await h.mountLive();
  assert.equal(h.inst.handle(h.policyFrame(1, 'static', 3, 'user')), true);
  const api = h.rendererApi();
  assert.equal(api.diagnostics().policyStatic, true);
  h.tickSeconds(1);
  const renders1 = h.gpu.stats.renders;

  /* 失效一次：env.busy 翻转 → workChanged → 宿主重读 → 同主题热迁移（provider.updateHost →
   * renderer.updateHost）→ static 语义＝恰一次失效重绘。 */
  assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'env', busy: true }), true);
  h.tickSeconds(2);   /* watch 节流窗＋热迁移＋补帧都在这条时间轴上 */
  const drawn = h.gpu.stats.renders - renders1;
  assert.ok(drawn >= 1 && drawn <= 2, '失效恰重绘一次（±1 抗计数相位，实得 ' + drawn + '）');

  /* 重绘之后仍是静态：继续 3 秒零提交。 */
  const renders2 = h.gpu.stats.renders;
  h.tickSeconds(3);
  assert.equal(h.gpu.stats.renders - renders2, 0, '重绘后循环未复燃');
  assert.equal(api.diagnostics().policyStatic, true, '门保持关闭');
});

test('真机回修③：static→auto 档位回升后循环恢复且无补帧风暴——每帧恰一次提交，无追债爆发', async () => {
  const h = makeHarness();
  await h.mountLive();
  assert.equal(h.inst.handle(h.policyFrame(1, 'static', 3, 'user')), true);
  h.tickSeconds(2);
  const api = h.rendererApi();
  assert.equal(api.diagnostics().policyStatic, true);
  const framesStatic = api.diagnostics().frames;

  /* 回升 auto：门重开，时钟恢复（fx resume 自带 park＝accumulator 清零，不追帧）。 */
  assert.equal(h.inst.handle(h.policyFrame(2, 'auto', 0, 'user')), true);
  assert.equal(api.diagnostics().policyStatic, false, '门已重开');
  const renders1 = h.gpu.stats.renders;
  const steps = h.tickSeconds(2);
  const delta = h.gpu.stats.renders - renders1;
  assert.ok(delta >= steps - 2, '恢复逐帧（' + delta + '/' + steps + '）');
  assert.ok(delta <= steps, '无补帧风暴（每帧至多一次提交，实得 ' + delta + '）');
  assert.ok(api.diagnostics().frames > framesStatic, 'runtime 帧继续前进');
  assert.equal(api.diagnostics().policyStatic, false, '稳定运行后门仍开');
});

test('真机回修④：static 期间整组重挂仍出真实首帧（ready/firstFrame 不伪造），随后继续零帧', async () => {
  const h = makeHarness();
  await h.mountLive();
  h.tickSeconds(1);   /* 泵过首帧：interim Canvas2D／GPU 接管的首帧信号在这条轴上发出 */
  assert.equal(h.inst.handle(h.policyFrame(1, 'static', 3, 'user')), true);
  const api0 = h.rendererApi();
  assert.equal(api0.diagnostics().policyStatic, true);
  h.tickSeconds(1);
  const firstFramesBefore = h.sent.filter((m) => m.type === 'firstFrame').length;
  assert.ok(firstFramesBefore >= 1, '首次挂载已有真实首帧');

  /* static 期间设置变化 → revision++ → 同主题整组重挂（既有路径）。firstFrame 是实例级单发门
   * （20-scene-host，整组重挂不重发＝既有语义）；「真实首帧不伪造」的证据＝新场景真的画了：
   * static 下新挂载经惰性取档走「renderOnce 一次（真实 GPU 提交）→停」，__raxSceneStats().frames ≥1。 */
  const settings = Object.assign(pack.packDefaults(), { density: 900 });
  assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'settings',
    settings, runtime: { quality: 'adaptive' } }), true);
  await h.settle();
  assert.equal(h.sent.filter((m) => m.type === 'firstFrame').length, firstFramesBefore,
    'firstFrame 单发门保持（整组重挂不重发，既有语义）');
  assert.ok(h.sceneFrames() >= 1, 'static 下重挂仍真实出帧（新场景 renderOnce 真画了一帧）');

  /* 新实例的 static 门同样生效：再给 10 秒，零提交。 */
  const api1 = h.rendererApi();
  assert.ok(api1 && api1.ready, '新引擎桥已接管');
  assert.equal(api1.diagnostics().policyStatic, true, '新挂载初始检查识别 static（挂载期惰性取档）');
  const renders1 = h.gpu.stats.renders;
  h.tickSeconds(10);
  assert.equal(h.gpu.stats.renders - renders1, 0, '重挂后 10 秒零提交');
});

/* r6 补钉（r5 报告如实记录的缺口）：static 早退分支在 resumeActiveClock 里挡的是「事件路径」——
 * 用例①—④走 policyFrame 进出档／宿主 busy／重挂，全部不经过事件路径；hidden→visible、focus·blur、
 * 揭盖（宿主 suspend/resume 消息链）、contextrestored（canvas DOM 事件→fx 总线→桥）这四条
 * resumeActiveClock 的调用方此前只有行为级自证（r5：变异态 2 秒涨 119 帧、还原态恰 1 帧失效重绘），
 * 没有静态用例守护。用例⑤把它们钉进套件，用例⑥做非 static 对照——变异时⑤红⑥绿，还原后双绿，
 * 用例自身有双向判别力，不存在「都绿」的假阴性。 */
test('真机回修⑤：static 下事件不顶门——hidden→visible／blur·focus／揭盖／contextrestored 全只补失效一帧', async () => {
  const h = makeHarness();
  await h.mountLive();
  assert.equal(h.inst.handle(h.policyFrame(1, 'static', 3, 'user')), true);
  const api = h.rendererApi();
  assert.equal(api.diagnostics().policyStatic, true, 'wants-frames 门已关（诊断可见）');
  h.tickSeconds(1);

  /* 窗口一 hidden→visible：真机＝工作区切走再切回。fx 的 visibility 直连先收到（此刻 runtime 仍
   * paused，直连不拉钟），桥的 onVis 随后到——resumeActiveClock 必须 static 早退：补一帧、钟停回去。 */
  let d = await h.eventWindow(() => {
    h.dom.doc.visibilityState = 'hidden';
    h.dom.doc.emit('visibilitychange');
    h.dom.doc.visibilityState = 'visible';
    h.dom.doc.emit('visibilitychange');
  });
  assert.ok(d >= 1 && d <= 2, 'hidden→visible：恰失效重绘一帧（±1 抗计数相位，实得 ' + d + '）');

  /* 窗口二 blur→focus：static 下失焦降频被 enterBlurThrottle 拒绝（throttling 恒 false），
   * 聚焦无可恢复——两事件都零帧。 */
  d = await h.eventWindow(() => {
    h.dom.win.emit('blur');
    h.dom.win.emit('focus');
  });
  assert.equal(d, 0, 'blur→focus：零帧（降频未进入、聚焦无可恢复，实得 ' + d + '）');

  /* 窗口三 揭盖：真宿主消息链 suspend→resume（面板盖住→揭开），session→rt.park→provider→api。 */
  d = await h.eventWindow(() => {
    assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'suspend' }), true);
    assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'resume' }), true);
  });
  assert.ok(d >= 1 && d <= 2, '揭盖：恰失效重绘一帧（实得 ' + d + '）');

  /* 窗口四 contextrestored：真 canvas DOM 事件链（webglcontextlost/restored → pixi-renderer →
   * fx 总线 → 桥）。lost 走受控暂停，restored 在 20s 回退窗内到达，resumeActiveClock 早退补一帧。 */
  d = await h.eventWindow(() => {
    h.gpu.stats.canvasEvents.get('webglcontextlost')[0]({ preventDefault() {} });
    h.gpu.stats.canvasEvents.get('webglcontextrestored')[0]();
  });
  assert.ok(d >= 1 && d <= 2, 'contextrestored：恰失效重绘一帧（实得 ' + d + '）');

  /* 收尾静置 2 秒：四个事件窗口之后循环没有复燃，门还关着。 */
  const quiet = h.gpu.stats.renders;
  h.tickSeconds(2);
  assert.equal(h.gpu.stats.renders - quiet, 0, '事件后静置 2 秒零提交（门未被顶开）');
  assert.equal(api.diagnostics().policyStatic, true, '门保持关闭');
});

test('真机回修⑥：非 static 下同一批事件照常恢复逐帧——四个事件窗口 2 秒均为逐帧提交', async () => {
  const h = makeHarness();
  await h.mountLive();
  h.tickSeconds(1);
  const api = h.rendererApi();
  assert.equal(api.diagnostics().policyStatic, false, '全程未进 static');
  const frames0 = api.diagnostics().frames;

  /* 同一批事件、同一顺序（与用例⑤逐窗对齐）。60fps 满速 2 秒≈120、30fps 降频≈60，阈 50 两个口径都安全。 */
  let d = await h.eventWindow(() => {
    h.dom.doc.visibilityState = 'hidden';
    h.dom.doc.emit('visibilitychange');
    h.dom.doc.visibilityState = 'visible';
    h.dom.doc.emit('visibilitychange');
  });
  assert.ok(d >= 50, 'hidden→visible：恢复逐帧（2 秒实得 ' + d + '）');

  d = await h.eventWindow(() => {
    h.dom.win.emit('blur');
    h.dom.win.emit('focus');
  });
  assert.ok(d >= 50, 'blur→focus：聚焦恢复逐帧（实得 ' + d + '）');

  d = await h.eventWindow(() => {
    assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'suspend' }), true);
    assert.equal(h.inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'resume' }), true);
  });
  assert.ok(d >= 50, '揭盖：恢复逐帧（实得 ' + d + '）');

  d = await h.eventWindow(() => {
    h.gpu.stats.canvasEvents.get('webglcontextlost')[0]({ preventDefault() {} });
    h.gpu.stats.canvasEvents.get('webglcontextrestored')[0]();
  });
  assert.ok(d >= 50, 'contextrestored：恢复逐帧（实得 ' + d + '）');

  assert.ok(api.diagnostics().frames > frames0, 'runtime 帧持续前进');
  assert.equal(api.diagnostics().policyStatic, false, '全程未进 static');
});
