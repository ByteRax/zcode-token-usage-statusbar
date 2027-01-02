'use strict';
/* FX6（R2 稳定性专项 W2）：三真包夹具的真实执行 Worker 替身（03 §「验收细化」：
 * 「fixture 使用有独立调度的可计数 Worker 替身或真实 Worker；现有假 Worker 只收 postMessage
 * 时须补真实执行 Worker 代码的测试，不能伪造数值」）。
 *
 * 职责：给包世界（createThreePackWorld 的 ctxB）提供 `Worker`／`Blob`／`URL.createObjectURL`／
 * `OffscreenCanvas`（最小面）。包源（12-horizon-glow.js 的 zuObsidianHorizonWorkerMain、
 * 13-chat-ripple.js 的 zuObsidianRippleWorkerMain）在激活时用 `fn.toString()` 拼成 Blob 文本
 * `"(function NAME() {...})();"`——本替身截获该文本，在**独立 vm 上下文**里真实执行它：
 * Worker 里的 self.onmessage 协议分支（init/resize/state/cfg/impulse/pause/dispose→ack/stats）
 * 是包源原文在跑，rAF／定时器节拍真实发生，stats.ct 实计随上报合并进包侧 wakesWorkers
 * （workerTicks 在可见期前进、隐藏期停摆、恢复后单链），不伪造任何数值。
 *
 * 执行方式（二选一里选 vm，理由）：
 *   ✅ 独立 vm 上下文＋同一测试时钟驱动的独立事件循环（本文件）——Worker 的 rAF/定时器挂在
 *      createThemeTestClock 的同一条时间轴上，夹具 advance() 是唯一推时入口（IF-R2.0 §1），
 *      elapsed 精确等于 targetMs、隐藏稳态计数确定地为 0、ack 时延确定地 < 400ms 超时。
 *   ❌ node:worker_threads 真线程——自带第二条墙钟时间轴与真实事件循环，advance() 无法驱动
 *      其 rAF，节点数/节拍数随机器负载抖动，190s 窗口的「隐藏稳态恰为 0」不可确定断言。
 *
 * 归因纪律：Worker 内的 rAF/定时器直接挂时钟（不经 dom.win 的夹具台账包装）——Worker 节拍
 * 按 IF-R2.0 §4a 走 stats.ct→wakesWorkers 合并账，不混入主线程包实例的 wakeRows。
 * ack 协议：Worker 代码自己回 ack（真实分支）；suppressAck 开关只把 ack 从回程路上摘下
 * （宿主收不到→400ms 验停超时→terminate，负向用例用），不代 Worker 回任何消息。
 */

const vm = require('node:vm');

/* 最小 2d 桩（OffscreenCanvas atlas 用：fillText/fillStyle/font 等，无真实像素）。 */
function makeStub2d() {
  return {
    canvas: null, fillStyle: '', font: '', textAlign: '', textBaseline: '', globalAlpha: 1,
    clearRect() {}, fillRect() {}, fillText() {}, save() {}, restore() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
}

/* 最小 WebGL2 桩：着色器/链接/纹理/上传全成活，绘制全 no-op（worker 的 ctD 自计，不需要这里记）。 */
function makeFakeGL() {
  const gl = {
    isContextLost: () => false,
    createShader: () => ({}), shaderSource() {}, compileShader() {},
    getShaderParameter: () => true, deleteShader() {}, getShaderInfoLog: () => '',
    createProgram: () => ({}), attachShader() {}, linkProgram() {},
    getProgramParameter: () => true, deleteProgram() {},
    getUniformLocation: () => ({}),
    createTexture: () => ({}), bindTexture() {}, texParameteri() {},
    texImage2D() {}, texSubImage2D() {}, pixelStorei() {}, activeTexture() {},
    viewport() {}, clearColor() {}, clear() {}, useProgram() {},
    uniform1f() {}, uniform2f() {}, uniform3f() {}, uniform1i() {}, uniform4fv() {},
    drawArrays() {}, getExtension: () => null,
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    TEXTURE_2D: 5, RGBA: 6, UNSIGNED_BYTE: 7, TEXTURE_MIN_FILTER: 8, TEXTURE_MAG_FILTER: 9,
    LINEAR: 10, NEAREST: 11, CLAMP_TO_EDGE: 12, TEXTURE_WRAP_S: 13, TEXTURE_WRAP_T: 14,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 15, TEXTURE0: 16, TEXTURE1: 17, TRIANGLES: 18, COLOR_BUFFER_BIT: 19,
  };
  return gl;
}

/* 从 Blob 文本识别包 Worker 名（与 wakesWorkers 槽名对齐）。 */
function workerNameOf(script) {
  if (script.indexOf('zuObsidianHorizonWorkerMain') >= 0) return 'horizonWorker';
  if (script.indexOf('zuObsidianRippleWorkerMain') >= 0) return 'rippleWorker';
  return null;
}

function createThreePackWorkerHarness(opts = {}) {
  const clock = opts.clock;
  if (!clock || typeof clock.requestAnimationFrame !== 'function' || typeof clock.advanceFrame !== 'function') {
    throw new Error('three-pack-worker-harness: 必须传 createThemeTestClock() 实例（同一测试时钟驱动 Worker 事件循环）');
  }
  const gpu = opts.gpu !== false;                       /* false＝Worker 内 webgl2 不可用（无 GPU 负向） */
  const disabled = new Set(opts.disable || []);         /* disable: ['rippleWorker']＝该 Worker 创建即抛（回退负向） */
  const suppressAck = Object.assign({ horizonWorker: false, rippleWorker: false }, opts.suppressAck || {});
  let urlSeq = 0;
  const blobByURL = new Map();
  const instances = [];                                  /* 每个真实执行的 Worker 实例一份账 */

  class FakeBlob {
    constructor(parts, opts2) {
      this.parts = Array.from(parts || []).map(String);
      this.type = opts2 && opts2.type ? String(opts2.type) : '';
    }
    toString() { return this.parts.join(''); }
    get size() { return this.toString().length; }
  }

  class FakeOffscreenCanvas {
    constructor(w, h) { this.width = Math.max(0, Math.round(Number(w) || 0)); this.height = Math.max(0, Math.round(Number(h) || 0)); }
    getContext(kind) {
      if (kind === '2d') return makeStub2d();
      if (kind === 'webgl2') return gpu ? makeFakeGL() : null;
      return null;
    }
  }

  /* 宿主→Worker 同步派发；Worker→宿主同步回程（ack 在同一拍内到达＝验停时延确定，且隐藏窗
   * 内不欠消息账）。消息不 structuredClone：同线程 vm 传引用即可（真实 Worker 的拷贝语义由
   * 「Worker 代码从不改写已发消息」保证，与 A04 spawnRealWorkerMain 同口径）。 */
  function deliverToHost(rec, msg) {
    if (rec.terminated) return;
    rec.sentToHost++;
    if (msg && msg.type === 'ack' && suppressAck[rec.name]) { rec.ackSuppressed++; return; }
    if (rec.workerRef && typeof rec.workerRef.onmessage === 'function') rec.workerRef.onmessage({ data: msg });
  }

  class HarnessWorker {
    constructor(url) {
      const blob = blobByURL.get(String(url));
      if (!blob) throw new Error('three-pack-worker-harness: 未知 blob url ' + url);
      const script = blob.toString();
      const name = workerNameOf(script);
      if (name && disabled.has(name)) throw new Error('three-pack-worker-harness: ' + name + ' 被禁用（回退负向用例）');
      const rec = {
        name: name || ('worker-' + (++urlSeq)),
        pending: 0, maxPending: 0, terminated: false,
        received: 0, sentToHost: 0, ackSuppressed: 0,
        frames: new Set(), timers: new Set(),
      };
      this._rec = rec;
      rec.workerRef = this;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      instances.push(rec);
      const wself = { postMessage: (m) => deliverToHost(rec, m) };
      const wctx = vm.createContext({
        self: wself,
        console,
        performance: clock.performance,   /* Worker 内 performance.now＝同一测试时钟（确定性节拍） */
        OffscreenCanvas: FakeOffscreenCanvas,
        requestAnimationFrame: (fn) => {
          if (typeof fn !== 'function') return 0;
          let id = 0;
          id = clock.requestAnimationFrame(function (ts) {
            if (rec.frames.has(id)) { rec.frames.delete(id); rec.pending--; }
            if (!rec.terminated) fn(ts);
          });
          rec.frames.add(id); rec.pending++;
          if (rec.pending > rec.maxPending) rec.maxPending = rec.pending;
          return id;
        },
        cancelAnimationFrame: (id) => { if (rec.frames.delete(id)) rec.pending--; clock.cancelAnimationFrame(id); },
        setTimeout: (fn, ms) => {
          if (typeof fn !== 'function') return 0;
          let id = 0;
          id = clock.setTimeout(function () { rec.timers.delete(id); if (!rec.terminated) fn(); }, ms);
          rec.timers.add(id);
          return id;
        },
        clearTimeout: (id) => { rec.timers.delete(id); clock.clearTimeout(id); },
      });
      rec.ctx = wctx;
      vm.runInContext(script, wctx, { filename: 'blob:three-pack-' + rec.name });
      rec.dispatch = (msg) => {
        if (rec.terminated) return;
        rec.received++;
        try { if (typeof wself.onmessage === 'function') wself.onmessage({ data: msg }); }
        catch (e) { if (typeof this.onerror === 'function') this.onerror({ message: String(e && e.message || e) }); }
      };
    }
    postMessage(msg) { if (this._rec) this._rec.dispatch(msg); }
    terminate() {
      const rec = this._rec;
      if (!rec || rec.terminated) return;
      rec.terminated = true;
      for (const id of rec.frames) clock.cancelAnimationFrame(id);
      rec.frames.clear(); rec.pending = 0;
      for (const id of rec.timers) clock.clearTimeout(id);
      rec.timers.clear();
    }
  }

  /* 交包世界的最小 Worker/Blob/URL 面（只进 packBase，不进主世界）。 */
  const FakeURL = {
    createObjectURL(blob) {
      const url = 'blob:three-pack-worker-' + (++urlSeq);
      blobByURL.set(url, blob);
      return url;
    },
    revokeObjectURL(url) { blobByURL.delete(String(url)); },
  };
  const harness = {
    FakeBlob, FakeOffscreenCanvas, HarnessWorker, FakeURL,
    install(win) { win.Blob = FakeBlob; win.Worker = HarnessWorker; win.URL = FakeURL; },
    /* 夹具给包世界画布补的最小面：worker-webgl2 路径经 transferControlToOffscreen 摘画布。 */
    makeOffscreen() {
      const off = new FakeOffscreenCanvas(0, 0);
      return off;
    },
    /* 观测面（按 Worker 名聚合多个实例——验停超时重建后同名两实例）。 */
    stats() {
      const byName = new Map();
      for (const rec of instances) {
        let agg = byName.get(rec.name);
        if (!agg) byName.set(rec.name, agg = { name: rec.name, pending: 0, maxPending: 0, received: 0, sentToHost: 0, ackSuppressed: 0, terminated: 0, live: 0, instances: 0 });
        agg.instances++;
        agg.received += rec.received; agg.sentToHost += rec.sentToHost; agg.ackSuppressed += rec.ackSuppressed;
        if (rec.terminated) agg.terminated++; else { agg.live++; agg.pending += rec.pending; }
        agg.maxPending = Math.max(agg.maxPending, rec.maxPending);
      }
      return [...byName.values()];
    },
    pendingOf(name) { return harness.stats().find((s) => s.name === name)?.pending || 0; },
    maxPendingOf(name) { return harness.stats().find((s) => s.name === name)?.maxPending || 0; },
    /* 恢复段「并行链峰值」测量：把各实例 maxPending 清零后重新累计（只重置观测账，不碰 Worker）。 */
    resetPeaks() { for (const rec of instances) rec.maxPending = rec.pending; },
    suppressAck,   /* 负向开关：suppressAck.rippleWorker = true 后宿主收不到该 Worker 的 ack */
  };
  return harness;
}

module.exports = { createThreePackWorkerHarness };
