/* Event-driven invalidation for an active theme; never started for native. */
function zuThemeCreateHostWatch(opts) {
  var doc = opts.document, win = opts.window, reader = opts.reader, roots = opts.roots, res = opts.res || null;
  var wakes = opts.wakes || null;   /* IF-R2.0 §4a：按实例实计（rAF 登记／回调实际执行） */
  var started = false, disposed = false, focused = false, frame = null, frameEpoch = 0, mutation = null, resize = null, bindings = [], ancestry = [];
  var externalObserver = null;
  var resizeObserved = [];
  /* Reconcile the extra resize targets (composer dock / layout / git capsule). Only
   * increases were synced before, and only once at start(): a React remount that swaps
   * these elements left the old detached nodes observed (strong refs, no callbacks) and
   * the new nodes blind. Structure marks now re-sync; detached entries are pruned. */
  var structureResyncPending = false;
  function syncResizeTargets() {
    structureResyncPending = false;
    if (!resize) return;
    for (var ri = 0; ri < roots.length; ri++) {
      var rNode = roots[ri];
      if (!rNode || typeof rNode.querySelectorAll !== "function") continue;
      var extras = rNode.querySelectorAll('[data-v4-composer-dock-content="true"],[data-composer-layout],[data-status-capsule="git"]');
      for (var ei = 0; ei < extras.length && ei < 16; ei++) {
        if (resizeObserved.indexOf(extras[ei]) < 0) {
          try { resize.observe(extras[ei]); resizeObserved.push(extras[ei]); } catch (err) { }
        }
      }
    }
  }
  function pruneResizeTargets() {
    for (var i = resizeObserved.length - 1; i >= 0; i--) {
      if (resizeObserved[i].isConnected !== false) continue;
      try { resize.unobserve(resizeObserved[i]); } catch (err) { }
      resizeObserved.splice(i, 1);
    }
  }
  /* Structural mutations during AI streaming arrive at frame rate; each one triggers a full host
   * re-read (timeline-wide querySelectorAll + thousands of getComputedStyle). Coalesce structural
   * re-reads to at most one per 100ms. Text-only mutations (characterData during streaming) used
   * to schedule a full re-read at frame rate too — they only move reading/protected zones, so
   * they get their own slower 150ms window. Scroll marks, window resize events and
   * ResizeObserver callbacks (the frame-rate storm sources) go through the geometry slot
   * instead of one full read per frame; rarer marks and the activation read stay immediate. */
  var STRUCTURE_MIN_INTERVAL_MS = 100, TEXT_MIN_INTERVAL_MS = 150, GEOMETRY_MIN_INTERVAL_MS = 100;
  /* Read-storm governor. A full re-read costs tens of ms of forced layout on a large host; while
   * marks keep arriving (streaming, scroll storms, window resize) the base windows alone let
   * reads run back-to-back, saturate the renderer main thread and push frame P95 into the
   * hundreds of ms. Track an EWMA of actual read cost and raise the effective window while reads
   * are expensive; step back down only after several consecutive cheap reads so one fast read
   * cannot flip-flop the level. Deliberately self-contained: the pack cannot see the overlay's
   * frame metrics, and read cost is the load the pack itself inflicts on the host. */
  var GOV_WINDOWS_MS = [0, 250, 500, 1000], GOV_COST_L1_MS = 33, GOV_CHEAP_STREAK = 8, GOV_IDLE_RESET_MS = 30000;
  var gov = { cost: 0, level: 0, cheap: 0, lastAt: -Infinity };
  function govObserve(costMs) {
    gov.cost = gov.cost === 0 ? costMs : gov.cost * 0.75 + costMs * 0.25;
    var want = gov.cost >= GOV_COST_L1_MS * 3 ? 3 : gov.cost >= GOV_COST_L1_MS * 2 ? 2 : gov.cost >= GOV_COST_L1_MS ? 1 : 0;
    if (want >= gov.level) { gov.level = want; gov.cheap = 0; return; }
    if (costMs >= GOV_COST_L1_MS) { gov.cheap = 0; return; }   /* 迟滞：昂贵读打断廉价连击 */
    if (++gov.cheap >= GOV_CHEAP_STREAK) { gov.level--; gov.cheap = 0; }
  }
  function nowMs() {
    var perf = typeof doc.defaultView !== "undefined" && doc.defaultView && doc.defaultView.performance;
    return perf && typeof perf.now === "function" ? perf.now() : Date.now();
  }
  function govTimeRead(read) {
    var now = nowMs();
    /* After a long quiet period the stored level describes a storm that is long over; the
     * step-down streak needs reads to progress, so without this reset recovery would wait for
     * eight whole windows of reads. Reset on idle instead. */
    if (now - gov.lastAt > GOV_IDLE_RESET_MS) { gov.cost = 0; gov.level = 0; gov.cheap = 0; }
    gov.lastAt = now;
    var t0 = nowMs();
    var result = read();
    govObserve(nowMs() - t0);
    return result;
  }
  var throttle = {
    structure: { min: STRUCTURE_MIN_INTERVAL_MS, last: -Infinity, timer: null, ticket: 0 },
    text: { min: TEXT_MIN_INTERVAL_MS, last: -Infinity, timer: null, ticket: 0 },
    geometry: { min: GEOMETRY_MIN_INTERVAL_MS, last: -Infinity, timer: null, ticket: 0 }
  };
  function throttleFire(kind) {
    var slot = throttle[kind];
    var later = nowMs();
    slot.last = later;
    /* P1 (review R2): a throttle timer armed while visible can fire after the window was
     * hidden. Reading then fails the gate as unverified_view, which the coordinator treats
     * as fatal and tears the geometry down — exactly what hiding must never do. Mirror the
     * immediate path's hidden short-circuit: drop this read, keep the window marked read
     * (the visibility mark itself already delivered the park). R2 zero-wake: the hidden
     * gate at mark() now revokes these timers outright, so this only guards a revoke that
     * raced with an already-dispatched callback. */
    if (doc.visibilityState !== "visible") return;
    if (kind === "structure" || kind === "geometry") syncResizeTargets();
    try { reader.invalidate(); } catch (e) { fail(); return; }
    try { opts.onSnapshot(govTimeRead(function () { return reader.read(); })); } catch (e) { fail(); }
  }
  /* R2 零自唤醒（IF-R2.0 §5）：撤销全部未决延迟任务——本帧 rAF 与结构／文本／几何三个节流窗口的
   * 定时器与票据。票据只增不回绕：已派发到事件队列、还没执行的旧回调按旧票自弃。 */
  function revokeDeferred() {
    frameEpoch++;
    if (frame !== null) { try { win.cancelAnimationFrame(frame); } catch (e) { } frame = null; }
    Object.keys(throttle).forEach(function (kind) {
      var slot = throttle[kind];
      if (slot.timer !== null) { try { win.clearTimeout(slot.timer); } catch (e) { } slot.timer = null; }
      slot.ticket++;
    });
  }
  /* Returns true when the mark was absorbed into the throttle window. */
  function throttleAbsorb(reason, kind) {
    var slot = throttle[kind];
    var now = nowMs();
    if (typeof win.setTimeout !== "function" || typeof win.clearTimeout !== "function") { slot.last = now; return false; }   // 无定时器能力的宿主：直接放行
    var effMin = slot.min > GOV_WINDOWS_MS[gov.level] ? slot.min : GOV_WINDOWS_MS[gov.level];
    if (now - slot.last < effMin) {
      if (slot.timer === null) {
        var ticket = ++slot.ticket;
        slot.timer = win.setTimeout(function () {
          slot.timer = null;
          if (ticket !== slot.ticket || !started || disposed) return;
          /* Use the SAME clock as the comparison above, otherwise the mixed epochs make
           * now - slot.last hugely negative and throttle every later change. */
          throttleFire(kind);
        }, effMin - (now - slot.last));
      }
      return true;
    }
    slot.last = now;
    return false;
  }
  function watchExternal() {
    if (!externalObserver) return;
    externalObserver.disconnect();
    if (doc.head) externalObserver.observe(doc.head, { childList: true });
    externalObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-zprism-theme"] });
    ["zprism-theme-style", "zprism-beam", "zprism-rim", "zprism-aura", "zb-prism-caret"].forEach(function (name) {
      var node = doc.getElementById(name);
      if (node) externalObserver.observe(node, { childList: true, attributes: true, attributeFilter: ["hidden", "class", "style", "media", "disabled", "id"] });
    });
  }
  function bind(target, type, fn, capture) {
    bindings.push([target, type, fn, capture]);
    target.addEventListener(type, fn, capture);
    if (res) res.add("listeners", 1);
  }
  function dispose() {
    if (disposed) return;
    disposed = true; started = false;
    frameEpoch++;
    if (frame !== null) { try { win.cancelAnimationFrame(frame); } catch (e) { } frame = null; }
    Object.keys(throttle).forEach(function (kind) {
      var slot = throttle[kind];
      if (slot.timer !== null) { try { win.clearTimeout(slot.timer); } catch (e) { } slot.timer = null; }
      slot.ticket++;
    });
    if (mutation) { try { mutation.disconnect(); } catch (e) { } mutation = null; }
    if (externalObserver) { try { externalObserver.disconnect(); } catch (error) { } externalObserver = null; }
    if (resize) { try { resize.disconnect(); } catch (e) { } resize = null; }
    while (bindings.length) {
      var item = bindings.pop();
      try { item[0].removeEventListener(item[1], item[2], item[3]); } catch (e) { }
      if (res) res.add("listeners", -1);
    }
    try { reader.invalidate(); } catch (e) { }
  }
  function fail() {
    dispose();
    try { if (typeof opts.onStopped === "function") opts.onStopped(); } catch (e) { }
  }
  function mark(reason, structural) {
    if (!started || disposed) return;
    /* R2 零自唤醒（03-ZERO-WAKE §4／IF-R2.0 §5）：hidden 判定先于节流入队——隐藏期间的任何标记
     * 不再进入节流窗口（不 arm 定时器／票据）、不触发 onUnsafe、不失效、不读宿主。结构变化只记
     * dirty（structureResyncPending，恢复后首帧补 resync），并撤销可见期遗留的未决延迟任务（票据
     * 换代）。恢复可见由 visibility 标记走即时路径补一次全读——节流窗口未被隐藏期标记污染，读不
     * 会被吞、也不产生隐藏期的定时器唤醒。 */
    if (doc.visibilityState !== "visible") {
      if (structural && reason === "structure") structureResyncPending = true;
      revokeDeferred();
      return;
    }
    if (structural && reason === "structure") {
      structureResyncPending = true;   // B2：React 单次替换未必进节流窗口——rAF 读路径按标志补 resync
      if (throttleAbsorb(reason, "structure")) {
        try { opts.onUnsafe(reason); } catch (e) { fail(); return; }
        return;
      }
    } else if (reason === "text" && !structural) {
      /* Text-only mutations keep the scene alive (no onUnsafe/park) but must not trigger a
       * full host re-read at frame rate; one re-read per 150ms window is plenty for
       * reading-zone migration during streaming. */
      if (throttleAbsorb(reason, "text")) return;
    }
    if (structural) { try { reader.invalidate(); } catch (e) { fail(); return; } }
    if (reason !== "text" || structural || doc.visibilityState !== "visible") {
      try { opts.onUnsafe(reason); } catch (e) { fail(); return; }
    }
    if (doc.visibilityState !== "visible") {
      frameEpoch++;
      if (frame !== null) { try { win.cancelAnimationFrame(frame); } catch (e) { } frame = null; }
      return;
    }
    /* Scroll marks, window resize events and ResizeObserver callbacks used to arm a fresh read
     * per frame (rAF only coalesced marks that arrived within the same frame). During scroll
     * storms or window drag-resize that meant a full re-read at frame rate — the same storm the
     * structure slot already guards against. Absorb them into the geometry slot; rarer marks
     * (fonts/external/visibility) and the activation read keep the immediate per-frame path. */
    if ((reason === "scroll" || reason === "resize" || reason === "geometry") && throttleAbsorb(reason, "geometry")) return;
    if (frame !== null) return;
    try {
      var ticket = ++frameEpoch;
      if (wakes) wakes.scheduled++;
      frame = win.requestAnimationFrame(function () {
        if (wakes) wakes.fired++;
        if (ticket !== frameEpoch) return;
        frame = null;
        if (!started || disposed || doc.visibilityState !== "visible") return;
        try { pruneResizeTargets(); if (structureResyncPending) syncResizeTargets(); } catch (e) { }
        if (roots.some(function (root, index) {
          if (root.isConnected !== true) return true;
          var parent = root.parentElement, chain = ancestry[index];
          for (var i = 0; i < chain.length; i++) {
            if (parent !== chain[i]) return true;
            parent = parent.parentElement;
          }
          return parent !== null;
        })) {
          try { reader.invalidate(); } catch (e) { fail(); return; }
          try { opts.onUnsafe("detached"); } catch (e) { }
          fail();
          return;
        }
        try { watchExternal(); opts.onSnapshot(govTimeRead(function () { return reader.read(); })); } catch (e) { fail(); }
      });
    } catch (e) { fail(); }
  }
  function start() {
    if (disposed) return false;
    if (started) return true;
    if (!Array.isArray(roots) || !roots.length || roots.length > 4 || typeof opts.onUnsafe !== "function" ||
        typeof opts.onSnapshot !== "function" || typeof opts.MutationObserver !== "function" || typeof opts.ResizeObserver !== "function") return false;
    try {
      ancestry = [];
      for (var i = 0; i < roots.length; i++) {
        if (!roots[i] || roots[i] === doc.body || roots[i] === doc.documentElement || roots[i].isConnected !== true || !roots[i].parentElement) return false;
        var chain = [], parent = roots[i].parentElement;
        while (parent && chain.length < 128) { chain.push(parent); parent = parent.parentElement; }
        if (parent || roots.indexOf(roots[i]) !== i || chain.some(function (node) { return roots.indexOf(node) >= 0; })) return false;
        ancestry.push(chain);
      }
      started = true;
      focused = true;
      if (doc.documentElement && typeof doc.getElementById === "function") externalObserver = new opts.MutationObserver(function () { mark("external", false); });
      bind(doc, "visibilitychange", function () { mark("visibility", false); }, false);
      bind(win, "resize", function () { mark("resize", false); }, false);
      bind(win, "scroll", function () { mark("scroll", false); }, true);
      /* 2.1 A03-02 兜底：无 mutation 的布局变化（图片解码完成换尺寸/懒加载占位塌缩）也必须触达
       * 几何——捕获相 load 事件按 structure 标记走节流（CP1 A03：dirty 标记对这类变化失明，
       * reading/protected 区会停在旧值直到下一次滚动）。字体交换由下面的 fonts 事件标脏。 */
      bind(doc, "load", function (event) {
        var node = event && event.target;
        if (node && node.tagName === "IMG") mark("structure", true);
      }, true);
      /* SnowFX v2：字体就绪与会话中途按需加载完成的换装会改布局，却没有任何 DOM mutation、
       * resize 或 scroll——以前只能等下一次滚动兜底。字体事件只标脏，下一帧合并读矩形再写。 */
      if (doc.fonts && typeof doc.fonts.addEventListener === "function") {
        var onFonts = function () { mark("fonts", false); };
        bind(doc.fonts, "loadingdone", onFonts, false);
        if (doc.fonts.ready && typeof doc.fonts.ready.then === "function") {
          doc.fonts.ready.then(function () { if (!disposed) mark("fonts", false); }, function () { });
        }
      }
      /* SnowFX v2（I03）：系统「减少动态效果」偏好翻转只标脏——下一次读取带出新的 reduceMotion，它参与
       * 关键观测（05-host），运行时据此在动画与静态画面之间整组重配。V1 曾有意忽略该偏好。 */
      /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」——不再监听该媒体查询。 */
      mutation = new opts.MutationObserver(function (records) {
        // The top bar's absolutely positioned meter fill cannot move a host surface.
        if (records && records.length) {
          records = records.filter(function (record) {
            var node = record.target;
            if (!node) return true;
            if (record.type === "attributes" && record.attributeName === "style" && node.tagName === "I" &&
              node.style && node.style.length === 1 && node.style[0] === "width" && typeof node.matches === "function" &&
              node.matches(".zu-rc-mstack > .zu-rc-track > i")) return false;
            /* PC4 像素桌宠舞台与角色为绝对定位浮层，行走 transform / 动画不会改变宿主几何，
             * 必须过滤以避免桌宠每走一步就拆机重建 Pixi 画布导致雪花速度闪烁。 */
            if (typeof node.closest === "function" && node.closest(".zu-mascot-stage,[data-zu-theme-layer]")) return false;
            return true;
          });
          if (!records.length) return;
        }
        var textOnly = records && records.length && records.every(function (record) {
          if (record.type === "characterData") return true;
          if (record.type !== "childList") return false;
          return Array.prototype.every.call(record.addedNodes, function (node) { return node.nodeType === 3; }) &&
            Array.prototype.every.call(record.removedNodes, function (node) { return node.nodeType === 3; });
        });
        if (textOnly) mark("text", false); else mark("structure", true);
      });
      resize = new opts.ResizeObserver(function () { mark("geometry", false); });
      for (var j = 0; j < roots.length; j++) {
        mutation.observe(roots[j], { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "inert", "hidden", "open", "role", "aria-modal", "aria-hidden", "data-root-workspace-surface"] });
        /* 2.1 A03-03：链上观察补 subtree——portal 弹窗（body > div#portal-root > dialog）挂在
         * 链上节点的孙代时，childList-only 看不见其开合 → covered 永不置位（雪盖弹窗）或
         * covered 挂起不自愈。记录量翻倍但下游 100/150ms 节流吸收；真机性能由 R15 复测。 */
        for (var k = 0; k < ancestry[j].length; k++) mutation.observe(ancestry[j][k], { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "inert", "aria-hidden"] });
        resize.observe(roots[j]);
      }
      syncResizeTargets();
      mark("start", false);
      return !disposed;
    } catch (e) { fail(); return false; }
  }
  return { start: start, invalidate: mark, dispose: dispose };
}
