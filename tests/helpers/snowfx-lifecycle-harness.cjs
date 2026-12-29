'use strict';
/* SnowFX 5.2 R4.2 · 生命周期台架（测试侧）：迷你 DOM（资源台账）＋测试时钟（或真实墙钟）＋生命周期探针＋包激活，一体装配。
 * 热更新（theme-snowfx-52r4-hot-cycle）、菜单开合矩阵（52r42-menu-continuity）、慢帧降级与恢复（52r42-recovery）、
 * 资源记账（52r42-resource-accounting）几组用例共用这一套夹具，行为与生产世界一致：
 *   - clock:'virtual'（缺省）：帧时间戳、performance.now()、定时器同一条单调时间轴，成本按计划注入（见 snowfx-test-clock）；
 *   - clock:'real'：墙钟 Date.now()＋真实执行成本（泵帧仍人工推进，一帧一个时间戳），只给「真实时间下的不变量」与量测用；
 *   - loader:'canvas2d'（缺省）：Pixi 桩初始化失败→Canvas2D 回退；loader:'engine'：假 runtime 挂载成功→Pixi 桥（场景在桩上到不了首帧）。
 * 菜单开合拆成四种可单独触发的事件：menu（DOM 里真加／删节点）、mutation（结构记录）、resizeObserver（几何槽）、winResize（window.resize）。 */

const pack = require('./theme-pack-load.cjs');
const fxs = require('./snowfx-scene-fixture.cjs');
const { createThemeTestClock } = require('./snowfx-test-clock.cjs');
const { createLifecycleProbe } = require('./snowfx-lifecycle-probe.cjs');

const NONCE = '2'.repeat(32), ID = '1'.repeat(32);
const MENU_EVENT_KINDS = ['menu', 'mutation', 'resizeObserver', 'winResize'];
const FAILING_PIXI = { Application: class { async init() { throw new Error('no webgl'); } }, Container: class {}, Sprite: class {},
  Texture: class { static from() { return {}; } }, CanvasSource: class {}, Shader: class {}, RendererType: { WEBGL: 1 }, Rectangle: class {}, Mesh: class {}, Geometry: class {} };

function makeBus() {
  return { handlers: new Map(), on(n, fn) { if (!this.handlers.has(n)) this.handlers.set(n, []); this.handlers.get(n).push(fn); return () => { const a = this.handlers.get(n) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }; },
    emit(n, ev) { for (const fn of (this.handlers.get(n) || []).slice()) fn(ev); } };
}
/* 引擎路径的 FX 桩：带事件总线的假 runtime（mount 成功、renderer 就绪）。 */
function engineFx() {
  const bus = makeBus(), log = { paused: [], resumed: [], disposed: 0, renders: 0 };
  const runtime = { events: bus, setScene() {}, mount: async () => true, getStatus: () => ({ renderer: 'pixi', frames: log.renders }), pause(r) { log.paused.push(r); }, resume(r) { log.resumed.push(r); },
    renderer: { ready: true, contextLost: false, render() { log.renders++; }, canvas: { style: { visibility: '' } } },
    update() {}, resize() {}, setTheme() {}, setQuality() {}, setReducedMotion() {}, dispose() { log.disposed++; } };
  return { bus, runtime, log, stub: { raxCreateThemeFxRuntime: () => runtime, raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) } };
}

function createLifecycleHarness(options = {}) {
  const loader = options.loader || 'canvas2d';
  const clockOption = options.clock === undefined ? 'virtual' : options.clock;
  const frameMs = Number.isFinite(options.frameMs) ? options.frameMs : 50;
  const clock = clockOption === 'virtual' ? createThemeTestClock({ frameMs, simulationCostMs: options.simulationCostMs, drawCostMs: options.drawCostMs }) : (clockOption === 'real' ? null : clockOption);
  const dom = pack.makeThemeDom(options.rects || {}, { make2dContext: options.make2dContext || pack.makeCtxStub, clock, wallClock: clockOption === 'real' });
  const probe = createLifecycleProbe({ clock, maxEvents: options.maxEvents });
  const engine = loader === 'engine' ? engineFx() : null;
  const pixi = loader === 'engine' ? Object.assign({}, fxs.miniPixi().Pixi, { Application: class { async init() { throw new Error('unused'); } } }) : FAILING_PIXI;
  const fx = engine ? engine.stub : { raxCreateThemeFxRuntime: () => ({ events: { on: () => () => {} }, setScene() {}, mount: async () => false, getStatus: () => ({ renderer: 'none' }), pause() {}, resume() {}, dispose() {} }),
    raxCreateShaderLayer: () => ({}), raxCreateSurfaceRegistry: () => ({}) };
  const loaded = pack.loadPack({ pixi, fx, hooks: probe.hooks, globals: { window: dom.win, document: dom.doc, performance: dom.win.performance, ZU_TOKENS: pack.PACK_TOKENS, L: (zh) => zh } });
  const sent = [];
  return build(pack.activatePack(loaded.exports, dom, { post: (m) => sent.push(m) }));
  function build(inst) {
    const frames = [];
    let frameNo = 0, manualTime = 0;
    const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
    /* 泵帧：与原热更用例同一节奏（两半、每半最多 rounds 帧、半间让微任务跑完）。 */
    async function pump(rounds = 8) {
      let ran = 0;
      for (let half = 0; half < 2; half++) {
        for (let i = 0; i < rounds; i++) {
          if (clock) { if (!clock.pendingFrames) break; frameNo++; clock.advanceFrame(frameMs); ran++; }
          else {
            if (!dom.win.rafFrames.size) break;
            frameNo++;
            const list = [...dom.win.rafFrames.entries()]; dom.win.rafFrames.clear();
            const record = { n: frameNo, ms: 0, callbacks: 0 };
            const stamp = (manualTime += frameMs);
            for (const [, fn] of list) { const t0 = process.hrtime.bigint(); fn(stamp); record.ms += Number(process.hrtime.bigint() - t0) / 1e6; record.callbacks++; }
            frames.push(record);
            ran++;
          }
        }
        await flush();
      }
      return ran;
    }
    const mount = (settings, extra) => inst.handle(Object.assign({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'mount', mode: 'live', generation: 1, layer: dom.makeLayer(),
      settings: Object.assign({}, pack.packDefaults(), settings || {}), runtime: { quality: 'adaptive' }, env: { busy: false, mobile: false, panelOpen: false } }, extra || {}));
    const disposeMsg = (reason) => inst.handle({ __raxTheme: NONCE, dir: 'host', instance: ID, type: 'dispose', reason: reason || 'native' });
    const observers = (kind) => [...dom.ledger.observers].filter((o) => !o.closed && (!kind || o.kind === kind));
    function toggle(kinds, extra) {
      const menu = dom.doc.createElement('div'); menu.setAttribute('role', 'listbox');
      const openRec = { type: 'childList', target: dom.root, addedNodes: [menu], removedNodes: [] }, closeRec = { type: 'childList', target: dom.root, addedNodes: [], removedNodes: [menu] };
      const mutation = (rec) => { for (const o of observers('mutation')) o.fn([rec]); };
      const geometry = () => { for (const o of observers('resize')) o.fn([]); };
      if (kinds.includes('menu')) dom.root.appendChild(menu);
      extra && extra(h, 'open', menu);
      if (kinds.includes('mutation')) mutation(openRec);
      if (kinds.includes('resizeObserver')) geometry();
      if (kinds.includes('winResize')) dom.win.emit('resize', {});
      return { menu, close() { menu.remove(); if (kinds.includes('mutation')) mutation(closeRec); extra && extra(h, 'close', menu); } };
    }
    async function runMenu(times, kinds = MENU_EVENT_KINDS, extra) {
      for (let k = 0; k < times; k++) { const t = toggle(kinds, extra); await pump(2); t.close(); await pump(2); }
    }
    const h = { dom, clock, probe, engine, loader, instance: inst, sent, frames, pump, mount, disposeMsg, observers, toggle, runMenu,
      get frameNo() { return frameNo; },
      diag: () => { const d = dom.win.__raxThemeDiag(); const out = {}; for (const k of ['instances', 'tickers', 'listeners', 'textures', 'canvases', 'audioContexts', 'phase', 'scene', 'sceneReason', 'generation']) out[k] = d[k]; return out; },
      faults: () => sent.filter((m) => m.type === 'fault'),
      statuses: () => sent.filter((m) => m.type === 'status').map((m) => m.phase + (m.detail ? ':' + m.detail : '')),
      resources: () => dom.ledger.summary(clock),
      pendingRaf: () => (clock ? clock.pendingFrames : dom.win.rafFrames.size),
      snow: () => probe.snowState(probe.latestSimulation()),
      /* 恢复探测定时器数（不含宿主监看的节流定时器） */
      recoveryProbes: () => probe.recoveryProbes(),
      /* 最近一次 provider 挂载的事实（预算受限？沿用了哪个模拟） */
      lastMount: () => probe.events("provider.mount").filter((e) => e.kind === "provider.mount").pop() || null,
      /* 页面隐藏／恢复（真实语义：document 上的全部 visibilitychange 监听都收到）。 */
      hide() { dom.doc.visibilityState = 'hidden'; dom.doc.emit('visibilitychange', {}); },
      show() { dom.doc.visibilityState = 'visible'; dom.doc.emit('visibilitychange', {}); },
      /* K：承载面几何真的变了——输入卡片左右挪 dx 再挪回；L：Radix 模态弹层的 aria-hidden 包裹＋弹层壳在文档里（读取器应豁免）。 */
      shiftCard: (dx) => (hh, phase) => { const card = dom.card; if (!card.__rect) card.__rect = card.getBoundingClientRect; const shift = phase === 'open' ? dx : 0;
        card.getBoundingClientRect = shift ? () => { const r = card.__rect(); return { left: r.left + shift, top: r.top, width: r.width, height: r.height, right: r.right + shift, bottom: r.bottom }; } : card.__rect; },
      radixModal: () => (hh, phase) => {
        if (phase === 'open') {
          hh.__marked = { hasAttribute: (n) => n === 'aria-hidden', getAttribute: (n) => (n === 'aria-hidden' || n === 'data-aria-hidden' ? 'true' : null), parentElement: null };
          for (const el of [dom.card, dom.composer, dom.timeline, dom.shell, dom.frame]) { el.__closest = el.closest; el.closest = (sel) => (sel.includes('aria-hidden') ? hh.__marked : el.__closest(sel)); }
          hh.__popper = dom.doc.createElement('div'); hh.__popper.setAttribute('data-radix-popper-content-wrapper', '');
          hh.__qsa = dom.doc.querySelectorAll;
          dom.doc.querySelectorAll = (sel) => (sel.includes('data-radix-popper-content-wrapper') ? [hh.__popper] : hh.__qsa(sel));
        } else {
          for (const el of [dom.card, dom.composer, dom.timeline, dom.shell, dom.frame]) if (el.__closest) { el.closest = el.__closest; delete el.__closest; }
          dom.doc.querySelectorAll = hh.__qsa;
        }
      } };
    return h;
  }
}

module.exports = { createLifecycleHarness, MENU_EVENT_KINDS, NONCE, ID,
  /* 雪面状态连续性（§8.4）：累计落雪只增不减、账本闭合（质量守恒）、物理时间不倒退、峰高没有被抹平重来。
     不比「雪堆桶」质量单调：伙伴滚雪球、堆雪人、起雪檐都把质量从雪堆桶挪到别的桶，桶间此消彼长是正常推进。 */
  assertSnowContinuity(assert, before, after, label) {
    assert.ok(after.landed >= before.landed, label + "：累计落雪只增不减：" + after.landed + " vs " + before.landed);
    assert.ok(Math.abs(after.error) <= Math.max(1e-6 * after.input, 1e-9), label + "：账本闭合（质量守恒）：" + after.error);
    assert.ok(after.clock >= before.clock, label + "：物理时间不倒退：" + after.clock + " vs " + before.clock);
    assert.ok(after.peak >= before.peak * 0.5 && after.columns === before.columns, label + "：峰高没有被抹平重来、列数不变：" + JSON.stringify([before.peak, after.peak, before.columns, after.columns]));
  } };
