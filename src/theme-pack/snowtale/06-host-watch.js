/* Event-driven invalidation for an active theme; never started for native. */
function zuThemeCreateHostWatch(opts) {
  var doc = opts.document, win = opts.window, reader = opts.reader, roots = opts.roots, res = opts.res || null;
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
   * they get their own slower 150ms window. Scroll stays immediate. */
  var STRUCTURE_MIN_INTERVAL_MS = 100, TEXT_MIN_INTERVAL_MS = 150;
  var throttle = {
    structure: { min: STRUCTURE_MIN_INTERVAL_MS, last: -Infinity, timer: null, ticket: 0 },
    text: { min: TEXT_MIN_INTERVAL_MS, last: -Infinity, timer: null, ticket: 0 }
  };
  function throttleFire(kind) {
    var slot = throttle[kind], perf = typeof doc.defaultView !== "undefined" && doc.defaultView && doc.defaultView.performance;
    var later = perf && typeof perf.now === "function" ? perf.now() : Date.now();
    slot.last = later;
    /* P1 (review R2): a throttle timer armed while visible can fire after the window was
     * hidden. Reading then fails the gate as unverified_view, which the coordinator treats
     * as fatal and tears the geometry down — exactly what hiding must never do. Mirror the
     * immediate path's hidden short-circuit: drop this read, keep the window marked read
     * (the visibility mark itself already delivered the park). */
    if (doc.visibilityState !== "visible") return;
    if (kind === "structure") syncResizeTargets();
    try { reader.invalidate(); } catch (e) { fail(); return; }
    try { opts.onSnapshot(reader.read()); } catch (e) { fail(); }
  }
  /* Returns true when the mark was absorbed into the throttle window. */
  function throttleAbsorb(reason, kind) {
    var slot = throttle[kind];
    var perf = typeof doc.defaultView !== "undefined" && doc.defaultView && doc.defaultView.performance;
    var now = perf && typeof perf.now === "function" ? perf.now() : Date.now();
    if (typeof win.setTimeout !== "function" || typeof win.clearTimeout !== "function") { slot.last = now; return false; }   // 无定时器能力的宿主：直接放行
    if (now - slot.last < slot.min) {
      if (slot.timer === null) {
        var ticket = ++slot.ticket;
        slot.timer = win.setTimeout(function () {
          slot.timer = null;
          if (ticket !== slot.ticket || !started || disposed) return;
          /* Use the SAME clock as the comparison above, otherwise the mixed epochs make
           * now - slot.last hugely negative and throttle every later change. */
          throttleFire(kind);
        }, slot.min - (now - slot.last));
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
    if (frame !== null) return;
    try {
      var ticket = ++frameEpoch;
      frame = win.requestAnimationFrame(function () {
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
        try { watchExternal(); opts.onSnapshot(reader.read()); } catch (e) { fail(); }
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
      try {
        var motionQuery = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null;
        if (motionQuery && typeof motionQuery.addEventListener === "function") bind(motionQuery, "change", function () { mark("reduced_motion", false); }, false);
      } catch (e) { }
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
