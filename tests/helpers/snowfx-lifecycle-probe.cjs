'use strict';
/* SnowFX 5.2 R4.2 · 生命周期探针（测试侧，生产分片零改动）。
 *
 * 经 theme-pack-load 的 hooks 注入点（buildPackFactorySource(hooks)）把工厂作用域里的构造器包一层记账后写回同一个绑定，
 * 记下每个 provider／渲染器（Canvas2D：11；Pixi：13）／模拟（10）／输入层（14）实例的创建、挂载、更新、暂停、恢复、释放，
 * 运行时（03）每次 reconcile 的进入与结局、宿主快照的签名与变化字段，慢帧降级（degrade／revoke）与恢复（07 的 recovery）
 * 的每一次调用。只读生产状态、不改任何判定：包装函数原样透传参数与返回值，异步 mount 的兑现／拒绝原样转交。
 *
 * - log 是测试级事件表（有界：超过 maxEvents 丢最旧并计 dropped），不进生产包；生产包里没有 hooks 注入行。
 * - 探针持有模拟对象的强引用（simulations 表），会延长它们的寿命——量 GC／内存的用例不要装探针。
 * - 只能看见工厂作用域里以函数声明存在的构造器；HOOK_SITES 改名由 theme-snowfx-52r42-clock 的源码契约钉住。 */

const MAX_EVENTS_DEFAULT = 6000;

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const sorted = Object.create(null);
    Object.keys(value).sort().forEach((key) => { sorted[key] = canonical(value[key]); });
    return sorted;
  }
  return value;
}
function errorText(error) { return String(error && error.message || error); }

function createLifecycleProbe(options = {}) {
  const maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0 ? options.maxEvents : MAX_EVENTS_DEFAULT;
  const clock = options.clock || null;
  const log = [];
  const counters = Object.create(null);
  const ids = { provider: 0, renderer: 0, simulation: 0, input: 0, watch: 0 };
  const simulations = new Map();          /* id → 模拟对象（测试级强引用） */
  const simIds = new WeakMap();           /* 模拟对象 → id */
  const renderers = new Map();            /* id → { kind, live } */
  const inputs = new Map();               /* id → { live } */
  const providers = new Map();            /* id → { live } */
  const recoveries = [];                  /* 每个 recovery 实例的 limited 现值 */
  const lastHost = { value: null };
  let dropped = 0, seq = 0, reconcileSeq = 0, latestSim = null;
  function bump(name, n = 1) { counters[name] = (counters[name] || 0) + n; }
  function emit(kind, fields) {
    if (log.length >= maxEvents) { log.shift(); dropped++; }
    const event = Object.assign({ seq: ++seq, kind }, fields || {});
    log.push(event);
    bump(kind);
    return event;
  }
  function settle(result, onValue, onError) {
    if (result && typeof result.then === 'function') return result.then(onValue, onError);
    return onValue(result);
  }
  /* 与生产同一口径的签名（03 的 configSignature／signature、15 的 physicalSignature），只读、只给诊断看。 */
  function describeHost(host, config) {
    if (!host) return { hostSig: null, configSig: null, geometrySig: null, changedKeys: [] };
    const settings = config && config.settings, runtime = config && config.runtime;
    const configSig = fnv1a(JSON.stringify([config && config.activeThemeId, canonical(settings), runtime === undefined ? { quality: 'adaptive' } : runtime]));
    const hostSig = fnv1a(JSON.stringify(canonical(host)));
    const geometrySig = fnv1a(JSON.stringify([host.viewport, host.snowViewport || null, (host.surfaces || []).map((surface) =>
      [surface.id, surface.epoch, surface.rect, surface.role || null, surface.paneKey || null, surface.raised || null, surface.radii || null, surface.occluders || null, surface.supportSpan || null, surface.maxDepth || null])]));
    const changedKeys = [];
    if (lastHost.value) {
      for (const key of Object.keys(host)) if (JSON.stringify(host[key]) !== JSON.stringify(lastHost.value[key])) changedKeys.push(key);
      for (const key of Object.keys(lastHost.value)) if (!(key in host)) changedKeys.push('-' + key);
    }
    lastHost.value = host;
    return { hostSig, configSig, geometrySig, changedKeys, budgetLimited: host.budgetLimited === true, revision: config ? config.revision : undefined };
  }
  const simRef = (sim) => (sim ? (simIds.has(sim) ? simIds.get(sim) : 'unknown') : null);
  function tagRenderer(api, kind, record) {
    if (!api || typeof api !== 'object') return api;
    const id = ++ids.renderer;
    if (record) record.id = id;
    renderers.set(id, { kind, live: true });
    emit('renderer.create', { id, kind });
    for (const name of ['mount', 'updateHost', 'suspend', 'resume', 'park', 'dispose', 'redraw', 'setAppearance', 'freeze', 'renderOnce']) {
      if (typeof api[name] !== 'function') continue;
      const original = api[name];
      api[name] = function () {
        if (name === 'dispose') {
          /* dispose 在生产里是幂等的、会被多条释放路径各调一次（scope.close、接管的 then、fault）：只记第一次，重复调用另计。 */
          const first = renderers.get(id).live;
          const result = original.apply(this, arguments);
          if (first) { renderers.get(id).live = false; emit('renderer.dispose', { id, kind }); } else emit('renderer.dispose.again', { id, kind });
          return result;
        }
        const done = (failed, value) => emit('renderer.' + name, { id, kind, [failed ? 'error' : 'result']: failed ? errorText(value) : value });
        return settle(original.apply(this, arguments), (value) => { done(false, value); return value; }, (error) => { done(true, error); throw error; });
      };
    }
    return api;
  }
  function tagSimulation(sim) {
    const id = ++ids.simulation;
    simulations.set(id, sim);
    simIds.set(sim, id);
    latestSim = sim;
    emit('simulation.create', { id, stateVersion: sim && sim.stateVersion });
    /* 装了测试时钟时，成本在模拟边界记账（snowfx-test-clock 契约 3）：两条后端每帧都调一次 advance 与一次 drawSnapshot。 */
    if (clock && sim && typeof sim.advance === 'function') {
      const advance = sim.advance, drawSnapshot = sim.drawSnapshot;
      sim.advance = function () { clock.charge('simulation'); return advance.apply(this, arguments); };
      if (typeof drawSnapshot === 'function') sim.drawSnapshot = function () { clock.charge('draw'); return drawSnapshot.apply(this, arguments); };
    }
    return sim;
  }
  function tagInput(api) {
    if (!api || typeof api !== 'object') return api;
    const id = ++ids.input;
    inputs.set(id, { live: true });
    emit('input.create', { id });
    for (const name of ['mount', 'dispose', 'suspend', 'resume', 'updateSurfaces']) {
      if (typeof api[name] !== 'function') continue;
      const original = api[name];
      api[name] = function () {
        const first = name === 'dispose' ? inputs.get(id).live : true;
        const result = original.apply(this, arguments);
        if (name === 'dispose') inputs.get(id).live = false;
        emit('input.' + name + (name === 'dispose' && !first ? '.again' : ''), { id, result });
        return result;
      };
    }
    return api;
  }
  function tagProvider(descriptor) {
    if (!descriptor || typeof descriptor.create !== 'function') return descriptor;
    const originalCreate = descriptor.create;
    descriptor.create = function () {
      const instance = originalCreate.apply(this, arguments);
      const id = ++ids.provider;
      providers.set(id, { live: true });
      emit('provider.create', { id });
      for (const name of ['prepare', 'mount', 'updateHost', 'suspend', 'resume', 'dispose', 'geometryState', 'suspendInteraction']) {
        if (typeof instance[name] !== 'function') continue;
        const original = instance[name];
        instance[name] = function (ctx) {
          if (name === 'mount' && ctx && typeof ctx === 'object') {
            /* 运行时交给挂载的 degrade／revoke 回调：包一层只记事件，判定仍由运行时做。 */
            for (const cb of ['degrade', 'revoke']) {
              if (typeof ctx[cb] !== 'function') continue;
              const originalCb = ctx[cb];
              ctx[cb] = function (reason) { emit(cb, { provider: id, reason: reason || null }); return originalCb.apply(this, arguments); };
            }
            if (ctx.geometryState) latestSim = ctx.geometryState;
            emit('provider.mount', { id, budgetLimited: !!(ctx.host && ctx.host.budgetLimited === true), quality: ctx.runtime ? ctx.runtime.quality : null, retained: simRef(ctx.geometryState) });
          }
          let result;
          const first = name === 'dispose' ? providers.get(id).live : true;
          try { result = original.apply(this, arguments); }
          catch (error) { emit('provider.' + name + '.done', { id, error: errorText(error) }); throw error; }
          if (name === 'dispose') providers.get(id).live = false;
          emit('provider.' + name + '.done' + (name === 'dispose' && !first ? '.again' : ''), Object.assign({ id, result }, name === 'dispose' ? { reason: arguments[0] || null } : {},
            name === 'geometryState' ? { simulation: simRef(result) } : {}));
          return result;
        };
      }
      return instance;
    };
    return descriptor;
  }
  function tagRuntime(api) {
    if (!api || typeof api.reconcile !== 'function') return api;
    const originalReconcile = api.reconcile, originalShutdown = api.shutdown, originalPark = api.park;
    api.reconcile = function (config, host) {
      const n = ++reconcileSeq;
      emit('reconcile.begin', Object.assign({ n }, describeHost(host, config)));
      const end = (fields) => emit('reconcile.end', Object.assign({ n }, fields));
      try {
        return settle(originalReconcile.apply(this, arguments), (result) => {
          end({ ok: !!(result && result.ok), reason: result ? result.reason || null : null, degraded: !!(result && result.degraded), suspended: !!(result && result.suspended) });
          return result;
        }, (error) => { end({ ok: false, reason: 'throw', error: errorText(error) }); throw error; });
      } catch (error) { end({ ok: false, reason: 'throw', error: errorText(error) }); throw error; }
    };
    api.shutdown = function (reason) { emit('runtime.shutdown', { reason: reason || null }); return originalShutdown.apply(this, arguments); };
    api.park = function (reason) { const ok = originalPark.apply(this, arguments); emit('runtime.park', { reason: reason || null, ok }); return ok; };
    return api;
  }
  function tagRecovery(original, win, eligible, retry) {
    const state = { limited: false };
    /* recovery 只用 win 的 performance／setTimeout／clearTimeout：给它一个同接口的壳，把它排的探测定时器精确记下来
       （宿主监看的节流定时器不在此列，「恢复探测始终只有一个」才数得准）。 */
    const probes = new Set();
    const shell = {
      performance: win.performance,
      setTimeout(fn, ms) { const id = win.setTimeout(function () { probes.delete(id); return fn.apply(this, arguments); }, ms); probes.add(id); return id; },
      clearTimeout(id) { probes.delete(id); return win.clearTimeout(id); },
    };
    const api = original.call(this, shell, eligible, function () { emit('recovery.retry'); return retry.apply(this, arguments); });
    state.limited = api.limited();
    recoveries.push(state);
    state.probes = probes;
    for (const name of ['park', 'resume', 'degrade', 'reset']) {
      const method = api[name];
      api[name] = function () { const result = method.apply(this, arguments); state.limited = api.limited(); emit('recovery.' + name, { limited: state.limited, probes: probes.size }); return result; };
    }
    return api;
  }
  function tagWatch(api) {
    if (!api || typeof api !== 'object') return api;
    const id = ++ids.watch;
    emit('watch.create', { id });
    for (const name of ['start', 'invalidate', 'dispose']) {
      if (typeof api[name] !== 'function') continue;
      const original = api[name];
      api[name] = function () { const result = original.apply(this, arguments); emit('watch.' + name, { id, reason: arguments[0] || null, result }); return result; };
    }
    return api;
  }
  function tagSession(api) {
    if (!api || typeof api !== 'object') return api;
    for (const name of ['suspend', 'resume', 'invalidate', 'dispose']) {
      if (typeof api[name] !== 'function') continue;
      const original = api[name];
      api[name] = function () {
        const reason = arguments[0] || null;
        const record = (value) => emit('session.' + name, { reason, result: value });
        return settle(original.apply(this, arguments), (value) => { record(value); return value; }, (error) => { record(errorText(error)); throw error; });
      };
    }
    return api;
  }
  /* 安装：把每个构造器换成「记一次调用、原样转交」的包装，写回工厂作用域里的同一个绑定。 */
  function hooks(sites) {
    const wrap = (site, before) => {
      const original = site.get();
      site.set(function () {
        const result = before ? before.call(this, original, arguments) : original.apply(this, arguments);
        emit('construct.' + (original.name || 'anonymous'));
        return result;
      });
    };
    const withFault = (opts, kind, record) => {
      if (opts && typeof opts.onFault === 'function') {
        const onFault = opts.onFault;
        opts.onFault = function (reason) { emit('renderer.fault', { id: record.id, kind, reason: reason || null }); return onFault.apply(this, arguments); };
      }
    };
    wrap(sites.zuSnowCreateSimulation, function (original, args) { return tagSimulation(original.apply(this, args)); });
    wrap(sites.zuThemeCreateRenderer, function (original, args) {
      const record = { id: null };
      withFault(args[0], 'canvas2d', record);
      return tagRenderer(original.apply(this, args), 'canvas2d', record);
    });
    wrap(sites.zuThemeCreatePixiRenderer, function (original, args) {
      const record = { id: null };
      withFault(args[0], 'pixi', record);
      return tagRenderer(original.apply(this, args), 'pixi', record);
    });
    /* zuThemeCreateEngineRenderer 只记一次构造（它内部调 zuThemeCreatePixiRenderer，实例由那边记，不重复打标）。 */
    wrap(sites.zuThemeCreateEngineRenderer);
    wrap(sites.zuSnowCreateInput, function (original, args) { return tagInput(original.apply(this, args)); });
    wrap(sites.zuThemeSnowProvider, function (original, args) { return tagProvider(original.apply(this, args)); });
    wrap(sites.zuThemeRuntime, function (original, args) { return tagRuntime(original.apply(this, args)); });
    wrap(sites.zuThemeRecovery, function (original, args) { return tagRecovery.call(this, original, args[0], args[1], args[2]); });
    wrap(sites.zuThemeCreateHostWatch, function (original, args) { return tagWatch(original.apply(this, args)); });
    wrap(sites.zuThemeConnectDocument, function (original, args) { return tagSession(original.apply(this, args)); });
  }
  /* 雪面状态采样（给「状态连续性」用例比对菜单／降级／恢复前后的高度场与账本；在采样点现读，不逐帧记录）。 */
  function snowState(simulation) {
    if (!simulation) return null;
    const ledger = simulation.ledger(), snap = simulation.snapshot();
    let peak = 0, columns = 0;
    const heights = [];
    for (const pile of snap.piles) { for (const h of pile.heights) { heights.push(h); if (h > peak) peak = h; columns++; } }
    return { input: ledger.input, pile: ledger.pile, error: ledger.error, active: ledger.active, peak, columns, heights, clock: snap.clock, landed: snap.landedFlakes,
      plow: snap.plow ? { region: snap.plow.region, tripId: snap.plow.tripId, phase: snap.plow.vm, x: snap.plow.x } : null, flakes: snap.flakes.length };
  }
  function summary() {
    const liveRenderers = {};
    for (const entry of renderers.values()) if (entry.live) liveRenderers[entry.kind] = (liveRenderers[entry.kind] || 0) + 1;
    return { events: seq, dropped, providersCreated: ids.provider, providersLive: [...providers.values()].filter((p) => p.live).length,
      renderersCreated: ids.renderer, renderersLive: liveRenderers, simulationsCreated: ids.simulation,
      inputsCreated: ids.input, inputsLive: [...inputs.values()].filter((i) => i.live).length, watchesCreated: ids.watch,
      reconciles: reconcileSeq, recoveryLimited: recoveries.length ? recoveries[recoveries.length - 1].limited : null, counters: Object.assign({}, counters) };
  }
  function events(kind) { return log.filter((event) => !kind || event.kind === kind || event.kind.startsWith(kind + '.')); }
  return { hooks, log, events, summary, snowState, simulation: (id) => simulations.get(id) || null, latestSimulation: () => latestSim, simulationId: simRef,
    get counters() { return counters; }, get dropped() { return dropped; },
    /* 排上还没触发的恢复探测定时器数（最近一个 recovery 实例）。 */
    recoveryProbes: () => (recoveries.length ? recoveries[recoveries.length - 1].probes.size : 0) };
}

module.exports = { createLifecycleProbe, fnv1a, canonical };
