'use strict';
/* SnowFX 5.2 R4.2 · 测试时钟（测试侧）：生命周期用例里替代夹具的墙钟，让「帧时间戳」「performance.now()」「定时器」走同一条单调时间轴。
 *
 * 背景（P1-01 根因）：旧夹具的 rAF 时间戳是人工推进的 50ms 一步，performance.now() 却是 Date.now()——Canvas2D 渲染器用后者量
 * 每帧真实耗时（连续 3 帧 >50ms 即 budget_long_frame 降级），同一份生命周期用例在机器负载不同时会走进不同状态。
 *
 * 契约：
 *   1. 时间单调不倒退；now() 与 rAF 帧时间戳是同一个基准（帧时间戳＝回调开始那一刻的 now()）。
 *   2. advanceFrame(dt)：下一帧从 now+dt 开始；这一帧里**所有**在帧开始前登记且未取消的回调收到同一个帧时间戳；
 *      回调执行期间新登记的 rAF 进入下一帧；已取消的不再执行（计 callbacksCancelled）。
 *   3. 帧间隔（dt）与渲染耗时是两回事：耗时只经「成本」注入——setFrameCost({ simulation, draw }) 设每帧默认成本，
 *      setCostSequence([…]) 按帧排一份计划（用完回落到默认）；成本在模拟边界记账：探针（snowfx-lifecycle-probe）把
 *      simulation.advance 包成「消耗 simulation」，simulation.drawSnapshot 包成「消耗 draw」——两条后端每帧都走这两处，
 *      渲染器量到的 elapsed＝本帧实际被消耗的成本之和。不调用 advance／drawSnapshot 的帧（被 30fps 间隔门跳过的帧）零成本。
 *   4. 定时器（setTimeout／clearTimeout）在同一时间轴上：到期时刻 ≤ 目标时刻的定时器按到期先后执行（执行时 now()＝到期时刻），
 *      定时器里再排的 0ms 定时器在同一轮立刻执行（与真实事件循环一致；单轮上限 10000 次防死循环）。
 *   5. consume(ms)：手工推进时间（单调）；charge(kind)：按当前帧计划记一笔成本（探针用）。
 * 真实性能用例不用本时钟——那里的真实执行成本必须用高精度真实计时量（见 7.2 的分离纪律）。 */

function createThemeTestClock(options = {}) {
  const frameMs = Number.isFinite(options.frameMs) ? options.frameMs : 50;
  const cost = (value) => (Number.isFinite(value) && value >= 0 ? value : 0);
  let defaults = { simulation: cost(options.simulationCostMs), draw: cost(options.drawCostMs) };
  const sequence = [];
  const frames = new Map();     /* 登记着、还没轮到的 rAF 回调（id → fn） */
  const live = new Map();       /* 帧开始后到执行之间的取消仍要生效：以这张表为准判断回调还活着 */
  const timers = new Map();
  const stats = { framesRun: 0, framesScheduled: 0, callbacksRun: 0, callbacksCancelled: 0, timersSet: 0, timersRun: 0, timersCleared: 0, charged: 0, chargedBy: { simulation: 0, draw: 0 } };
  let now = 0, nextFrame = 0, nextTimer = 0, peakPending = 0;
  let current = null;   /* 正在执行的帧：{ start, plan }；不在帧回调里时为 null */
  const MAX_TIMERS_PER_ADVANCE = 10000;
  function plan() { return current ? current.plan : defaults; }
  function charge(kind, amount) {
    const ms = amount === undefined ? cost(plan()[kind]) : cost(amount);
    if (!(ms > 0)) return 0;
    now += ms;
    stats.charged += ms;
    if (kind) stats.chargedBy[kind] = (stats.chargedBy[kind] || 0) + ms;
    return ms;
  }
  function fireDue(target) {
    let fired = 0;
    for (;;) {
      let pick = null;
      for (const [id, timer] of timers) if (timer.at <= target && (!pick || timer.at < pick[1].at || (timer.at === pick[1].at && id < pick[0]))) pick = [id, timer];
      if (!pick) break;
      timers.delete(pick[0]);
      if (pick[1].at > now) now = pick[1].at;
      stats.timersRun++;
      if (++fired > MAX_TIMERS_PER_ADVANCE) throw new Error('test clock: timer loop exceeded ' + MAX_TIMERS_PER_ADVANCE + ' firings');
      pick[1].fn();
    }
    return fired;
  }
  function advanceFrame(dt) {
    const step = dt === undefined ? frameMs : cost(dt);
    const start = now + step;
    fireDue(start);
    now = start;
    const pending = [...frames.entries()];
    frames.clear();
    current = { start, plan: sequence.length ? Object.assign({ simulation: 0, draw: 0 }, sequence.shift()) : defaults };
    let ran = 0;
    try {
      for (const [id, fn] of pending) {
        /* 帧开始后才被取消的回调不再执行（取消已在 cancelAnimationFrame 里计过数）；执行期间登记的进下一帧（frames 已清空，新登记落在下一帧）。 */
        if (live.get(id) !== fn || typeof fn !== 'function') { live.delete(id); continue; }
        live.delete(id);
        stats.callbacksRun++;
        ran++;
        fn(start);
      }
    } finally {
      current = null;
      stats.framesRun++;
    }
    return ran;
  }
  function advanceTime(ms) {
    const target = now + cost(ms);
    const fired = fireDue(target);
    if (now < target) now = target;
    return fired;
  }
  const performance = { now: () => now, timeOrigin: 0 };
  return {
    now: () => now,
    performance,
    advanceFrame,
    advanceTime,
    consume: (ms) => { const step = cost(ms); now += step; return now; },
    charge,
    setFrameCost(next) {
      if (next && typeof next === 'object') defaults = { simulation: cost(next.simulation), draw: cost(next.draw) };
      else defaults = { simulation: cost(next), draw: 0 };
      return defaults;
    },
    setCostSequence(list) {
      sequence.length = 0;
      for (const entry of Array.isArray(list) ? list : []) {
        sequence.push(entry && typeof entry === 'object' ? Object.assign({ simulation: 0, draw: 0 }, entry) : { simulation: cost(entry), draw: 0 });
      }
      return sequence.length;
    },
    get frameMs() { return frameMs; },
    get frameCost() { return Object.assign({}, defaults); },
    get pendingCostSequence() { return sequence.length; },
    get currentFrameStart() { return current ? current.start : null; },
    get stats() { return stats; },
    get frames() { return frames; },
    get timers() { return timers; },
    get pendingTimers() { return timers.size; },
    get pendingFrames() { return frames.size; },
    get peakPending() { return peakPending; },
    requestAnimationFrame: (fn) => { const id = ++nextFrame; frames.set(id, fn); live.set(id, fn); stats.framesScheduled++; if (frames.size > peakPending) peakPending = frames.size; return id; },
    cancelAnimationFrame: (id) => { const had = live.delete(id); frames.delete(id); if (had) stats.callbacksCancelled++; return had; },
    setTimeout: (fn, ms) => { timers.set(++nextTimer, { fn, at: now + cost(ms), ms: cost(ms) }); stats.timersSet++; return nextTimer; },
    clearTimeout: (id) => { const had = timers.delete(id); if (had) stats.timersCleared++; return had; },
    /* 只执行到期时刻 ≤ now 的定时器（不推进时间）。 */
    runDueTimers: () => fireDue(now),
    fireTimer: (id) => { const timer = timers.get(id); if (!timer) return false; timers.delete(id); stats.timersRun++; timer.fn(); return true; },
    /* 下一帧的计划（只读）：给用例核对「这一帧量到的成本确实是计划里的那一份」。 */
    peekCost: () => (sequence.length ? Object.assign({ simulation: 0, draw: 0 }, sequence[0]) : defaults),
  };
}

module.exports = { createThemeTestClock };
