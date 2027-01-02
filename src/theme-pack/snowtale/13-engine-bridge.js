/* Thin bridge into the Theme FX package (fx@1.1.0) and the in-pack GPU scene (42-scene).
 * Zero raw colors, zero Pixi drawing code here; fails closed to Canvas2D. The renderer
 * dependencies arrive through the package loader (__raxRequire, bound in 90-entry); there
 * is no window.RaxThemeEngine / window.RaxPixi and no engine hot-swap listener — engine
 * updates are delivered as whole-instance replacement by the host. */
var ZU_THEME_ENGINE = { runtime: null, renderer: null, status: "unavailable", failures: 0, contextLostCooldownUntil: 0 };

function zuThemeCreatePixiRenderer(opts) {
  var win = opts.window, doc = opts.document;
  var pixi = PIXI, fx = FX;
  var res = opts.res || null;
  if (!fx || typeof fx.raxCreateThemeFxRuntime !== "function" || !pixi || !pixi.Application) return null;
  var runtime = null, scene = null, bindings = [], disposed = false, mounted = false, hostSnap = null;
  var lostTimer = null;   /* 2.1 A04-02：context 持续丢失的受控回退计时器（dispose 清理） */
  /* SnowFX v2（I03 减少动态效果）：冻结＝画一帧、停住时钟、画布保持可见——画面是同一套 GLSL 雪面与
   * 接触阴影的那一帧，只是不再动。宿主几何／外观变化、恢复、上下文恢复、隐藏再显示时只重绘一帧。 */
  var frozen = false, resizeTimer = null, covered = false;   /* covered＝被设置面板等盖住（画布隐藏）：冻结态这时不补帧，揭开时再补 */
  /* R2 零自唤醒（IF-R2.0 §5）：hidden 处理函数第一句原子换代——在途延迟任务（80ms resize 重绘票据）
   * 按旧票作废。票据单调，转 visible 不复位（旧票永远失配）。 */
  var hiddenEpoch = 0;
  /* 失焦降频（可见但窗口不在前台）：暂停 fx 60fps 时钟，改用本桥 30fps rAF 门控（物理 dt 照实推进，渲染与 GPU 减半）。 */
  var BLUR_FRAME_INTERVAL_MS = 1000 / 30 - 2;   /* 留 2ms 容差，防 60Hz vsync 抖动跌到 20fps */
  var blurred = false, throttling = false, throttleRaf = null, throttleLastAt = null, contextLostPaused = false;
  /* W5-A04 真机回修：static 档（policy mode=static，level 3）的 wants-frames 门——零自主动画帧＝
   * 停排 fx 时钟与失焦 rAF，只在失效（宿主几何／外观／可见性／上下文／策略档位变化）时重绘一次。
   * 档位来源是模拟的 linkPolicy()（与 staticHold 冻结同源）；policy 帧到达经 20-scene-host 接线的
   * policyChanged 指令唤醒门回调（fixedStep 停摆后唯一活信号）。挂载期已 static 则先 renderOnce 出
   * 真实首帧（ready/firstFrame 照发）再 pause——静态只按失效重绘，首帧不伪造。 */
  var policyStatic = false, staticGateOff = null, staticResizeBound = false;
  function applyPolicyStatic(next) {
    if (disposed || policyStatic === (next === true)) return;
    policyStatic = next === true;
    if (!policyStatic) { resumeActiveClock("policy_static_off"); return; }
    stopThrottleLoop();
    if (runtime && !contextLostPaused) { try { runtime.pause("policy_static"); } catch (e) { } }
    bindStaticResize();
  }
  /* 冻结态已有的背板保护同款：fx 自己的 ResizeObserver 在窗口 resize 时重设画布背板（内容清空），
   * static 没有逐帧渲染兜底——失效后补画一帧。监听进 bindings（dispose 统一拆），80ms 防抖共用了
   * frozen 的 resizeTimer；守卫判 frozen 与 policyStatic 两者，恢复 auto 后空转返回，不注销（无害）。 */
  function bindStaticResize() {
    if (staticResizeBound || typeof win.addEventListener !== "function") return;
    staticResizeBound = true;
    var onFrozenResize = function () {
      if (disposed || (!frozen && !policyStatic)) return;
      if (doc && doc.visibilityState !== "visible") return;   /* R2：隐藏期不排延迟重绘 */
      if (typeof opts.window.setTimeout !== "function") { api.renderOnce(); return; }
      var epochAtArm = hiddenEpoch;   /* R2：arm 时记代——转 hidden 换代后旧票据作废 */
      if (resizeTimer !== null) { try { opts.window.clearTimeout(resizeTimer); } catch (e) { } }
      resizeTimer = opts.window.setTimeout(function () {
        resizeTimer = null;
        if (epochAtArm !== hiddenEpoch || disposed || (frozen !== true && policyStatic !== true)) return;
        api.renderOnce();
      }, 80);
    };
    win.addEventListener("resize", onFrozenResize); bindings.push([win, "resize", onFrozenResize]);
    if (res) res.add("listeners", 1);
  }
  function stopThrottleLoop() {
    throttling = false;
    throttleLastAt = null;
    if (throttleRaf !== null) {
      try { if (typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(throttleRaf); } catch (e) { }
      throttleRaf = null;
    }
    if (scene && typeof scene.setThrottled === "function") { try { scene.setThrottled(false); } catch (e) { } }
  }
  function throttleTick(time) {
    throttleRaf = null;
    if (!throttling || disposed || covered || frozen || policyStatic || contextLostPaused || (doc && doc.visibilityState !== "visible")) {
      stopThrottleLoop();
      return;
    }
    if (Number.isFinite(time)) {
      if (throttleLastAt !== null && time < throttleLastAt) throttleLastAt = time;
      if (throttleLastAt === null || time - throttleLastAt >= BLUR_FRAME_INTERVAL_MS) {
        var dt = throttleLastAt === null ? 1 / 30 : Math.min(0.1, (time - throttleLastAt) / 1000);
        throttleLastAt = time;
        try {
          if (scene && typeof scene.step === "function") scene.step(dt, time / 1000);
          if (scene && typeof scene.render === "function") scene.render();
          if (runtime && runtime.renderer && runtime.renderer.ready && !runtime.renderer.contextLost) {
            runtime.renderer.render();
          }
        } catch (e) {
          stopThrottleLoop();
          fault("frame_error");
          return;
        }
      }
    }
    if (throttling && !disposed) {
      try { throttleRaf = win.requestAnimationFrame(throttleTick); }
      catch (e) { stopThrottleLoop(); fault("frame_unavailable"); }
    }
  }
  function enterBlurThrottle() {
    if (!runtime || disposed || covered || frozen || policyStatic || contextLostPaused || (doc && doc.visibilityState !== "visible")) return false;
    if (typeof win.requestAnimationFrame !== "function") return false;
    if (throttling) return true;
    throttling = true;
    throttleLastAt = null;
    if (scene && typeof scene.setThrottled === "function") { try { scene.setThrottled(true); } catch (e) { } }
    try { runtime.pause("blur_throttle"); } catch (e) { }
    try { throttleRaf = win.requestAnimationFrame(throttleTick); }
    catch (e) { stopThrottleLoop(); return false; }
    return true;
  }
  function resumeActiveClock(reason) {
    if (!runtime || disposed || covered || frozen || contextLostPaused || (doc && doc.visibilityState !== "visible")) return;
    /* W2·A04：恢复路径先清旧账（static 停帧路径也在内——阶梯只随逐帧 render 累积，清窗不影响门）：
     * 一段没有帧的空窗结束后，阶梯的降档／恢复连续计数清零（档位不动），从新块记证据不凑数。 */
    if (scene && typeof scene.resetLadderWindows === "function") { try { scene.resetLadderWindows(); } catch (e) { } }
    /* W5-A04 真机回修：static 档下任何「恢复时钟」事件（可见性恢复／聚焦／盖板揭开／上下文恢复）都只是
     * 一次失效——补画一帧，时钟不重启。fx runtime 内部的 visibility 直连可能已把 clock 拉起（它不经过
     * 本桥），这里显式停回去，否则 static 门被事件顶开（真机上逐帧绘制复燃的入口之一）。 */
    if (policyStatic) {
      try { runtime.pause("policy_static"); } catch (e) { }
      api.renderOnce();
      return;
    }
    if (blurred) { enterBlurThrottle(); return; }
    stopThrottleLoop();
    try { runtime.resume(reason); } catch (e) { }
  }
  /* 本实例挂在 window 上的只读诊断句柄（按属性名记下各自的取值函数）：ZU_THEME_ENGINE 是每次包实例化各一份的
   * 模块状态，跨实例并不共享——旧实例在新实例挂载之后才被释放时（候选先出首帧再交接），按模块状态判「归属」
   * 会把新实例刚挂上的句柄删掉（真机：更新后 __raxSceneStats／__raxGeometrySnapshot 消失，几何查看器失效）。
   * 释放时按句柄身份判断，只删自己挂上去的那一份。 */
  var exposed = Object.create(null);
  function expose(key, desc) {
    Object.defineProperty(win, key, desc);
    exposed[key] = { get: desc.get, set: desc.set };
  }
  var firstFrameSent = false, counted = false;
  var quality = opts.quality === "eco" ? "low" : "high";
  var tiers = { off: {}, low: { particles: 80 }, medium: { particles: 250 }, high: { particles: 340 }, ultra: { particles: 800 } };
  function onFirstFrameOnce() {
    if (firstFrameSent) return;
    firstFrameSent = true;
    try { if (typeof opts.onFirstFrame === "function") opts.onFirstFrame(); } catch (e) { }
  }
  function unbind() {
    while (bindings.length) {
      var b = bindings.pop();
      try { b[0].removeEventListener(b[1], b[2]); } catch (e) { }
      if (res) res.add("listeners", -1);
    }
  }
  function fault(reason) {
    if (disposed) return;
    try { win.__raxDiag = { stage: "fault", reason: reason, at: Date.now(), previous: win.__raxDiag || null }; } catch (e) { }
    api.dispose();
    try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
  }
  var api = {
    kind: "pixi",
    get ready() { return mounted && !disposed; },
    get status() { return ZU_THEME_ENGINE.status; },
    get canvas() { return runtime && runtime.renderer ? runtime.renderer.canvas : null; },
    mount: async function (host) {
      if (disposed || mounted) return mounted;
      try {
        if (!opts.root || (typeof opts.isCurrent === "function" && opts.isCurrent() !== true)) return false;
        hostSnap = host;
        runtime = fx.raxCreateThemeFxRuntime({
          window: win, document: doc, root: opts.root, Pixi: pixi, quality: quality, tiers: tiers,
          onQualityChange: function (level) {
            /* R04: a quality downgrade must actually shrink the particle budget, not just flip a
             * string. Only the ceiling changes; the user's density/flakeSize/wind are untouched. */
            var tier = tiers[level] || tiers.high, base = tiers.high.particles || 340;
            if (opts.simulation && typeof opts.simulation.setQualityBudget === "function" && tier.particles) {
              try { opts.simulation.setQualityBudget(tier.particles); } catch (err) { }
            }
          },
          onFault: function (reason) { fault(reason); }
        });
        scene = raxCreateSnowTaleScene({ Pixi: pixi, document: doc, simulation: opts.simulation, host: host,
          onFirstFrame: onFirstFrameOnce, res: res, quality: opts.quality, snowDetail: opts.snowDetail,
          wakes: opts.wakes || null, wakesBackends: opts.wakesBackends || null,   /* IF-R2.0 §4a：GPU 后端真实绘制计数出口（42-scene render 记 draw/webgl） */
          /* SnowFX 4.1 · F6：阶梯预算显式＝目标刷新周期 60Hz（不学观测帧间隔）；F14：每帧把风强回给 provider 驱动风声。 */
          budgetMs: RAX_SNOW_TARGET_BUDGET_MS, onWind: typeof opts.onWind === "function" ? opts.onWind : null,
          /* 阶梯计时用的单调毫秒：测试可注入，真实宿主取 performance.now。 */
          now: typeof opts.now === "function" ? opts.now : function () { var p = win.performance; return p && typeof p.now === "function" ? p.now() : Date.now(); } });
        runtime.setScene(scene);
        /* 2.1 A02-03：初始化链超时——GPU init 挂起（驱动差异/上下文饥饿）不能让 Application/GPU
         * 永不释放、重复重挂叠加泄漏。15s 无果按失败处置（dispose→Canvas2D 回落）；迟到的 mount
         * 兑现被 disposed 守卫吸收。 */
        var initTimer = null;
        var ok = await Promise.race([
          runtime.mount(),
          new Promise(function (resolve) {
            if (typeof opts.window.setTimeout === "function") initTimer = opts.window.setTimeout(function () { initTimer = null; resolve("timeout"); }, 15000);
            else resolve(false);
          }),
        ]);
        if (initTimer !== null) { try { opts.window.clearTimeout(initTimer); } catch (err) { } initTimer = null; }   /* 成功即撤销，不把挂载闭包拖到到期 */
        if (ok === "timeout" || !ok || runtime.getStatus().renderer !== "pixi" || disposed || (typeof opts.isCurrent === "function" && opts.isCurrent() !== true)) {
          /* 2.1 A02-05：超时/失败/代际失效的接管失败与 throw 同口径计入 failures（诊断可见） */
          ZU_THEME_ENGINE.failures++;
          try { win.__raxDiag = { stage: ok === "timeout" ? "runtime-mount-timeout" : "runtime-mount-failed", ok: ok, status: runtime ? runtime.getStatus() : null, failures: ZU_THEME_ENGINE.failures }; } catch (err) { }
          api.dispose();
          return false;
        }
        /* 复审 C3：单纯 hidden 是「暂停」（保留场景/高度场/纹理），不是 host_changed（销毁）。
         * 真正离开（pagehide/导航/关闭）由 dispose 链处置。 */
        var onVis = function () {
          if (disposed) return;
          if (doc.visibilityState === "visible") {
            if (covered) return;   /* 正被面板盖住：保持暂停，揭开时 resume 再启动 */
            if (frozen) { api.renderOnce(); return; }   /* 冻结态：隐藏再显示也不重启时钟，只补一帧（与 contextrestored／resume 同一守卫） */
            resumeActiveClock("visible");
          } else {
            /* R2 零自唤醒（IF-R2.0 §5）：第一句原子换代，先于任何几何读取与异步初始化；随后撤销
             * 在途延迟重绘票据并停掉降频循环。runtime.pause 保状态（复审查 C3：hidden 是暂停不是销毁）。 */
            hiddenEpoch++;
            if (resizeTimer !== null) { try { opts.window.clearTimeout(resizeTimer); } catch (e) { } resizeTimer = null; }
            stopThrottleLoop();
            try { runtime.pause("hidden"); } catch (e) { }
          }
        };
        doc.addEventListener("visibilitychange", onVis); bindings.push([doc, "visibilitychange", onVis]);
        if (res) res.add("listeners", 1);
        blurred = doc && typeof doc.hasFocus === "function" ? doc.hasFocus() !== true : false;
        if (typeof win.addEventListener === "function") {
          var onBlur = function () {
            if (disposed || blurred) return;
            blurred = true;
            if (!covered && !frozen && !contextLostPaused && doc.visibilityState === "visible") enterBlurThrottle();
          };
          var onFocus = function () {
            if (disposed || !blurred) return;
            blurred = false;
            if (throttling) resumeActiveClock("focus_restored");
          };
          win.addEventListener("blur", onBlur); bindings.push([win, "blur", onBlur]);
          win.addEventListener("focus", onFocus); bindings.push([win, "focus", onFocus]);
          if (res) res.add("listeners", 2);
        }
        /* 2.1 A04-02：GPU 上下文丢失的受控行为——丢失即暂停（语义同 hidden：保场景/高度场/纹理，
         * 不推进模拟不提交渲染，RAF 空转消除）；恢复即 resume（纹理/网格缓存已由渲染端整体重建）。
         * 持续 20s 无法恢复：按 onFault 受控回退 Canvas2D（pack revoke→重挂），回退后 60s 冷却内
         * 不再尝试 Pixi（防震荡；冷却到期自然恢复——有界，无永久锁，goal §32）。 */
        var bus = runtime.events && typeof runtime.events.on === "function" ? runtime.events : null;   // 守卫：测试替身的 runtime 可能没有事件总线
        var offContextLost = bus ? bus.on("contextlost", function () {
          if (disposed) return;
          contextLostPaused = true;
          stopThrottleLoop();
          try { runtime.pause("context_lost"); } catch (e) { }
          if (lostTimer === null && typeof opts.window.setTimeout === "function") {
            lostTimer = opts.window.setTimeout(function () {
              lostTimer = null;
              if (disposed) return;
              try { ZU_THEME_ENGINE.contextLostCooldownUntil = Date.now() + 60000; } catch (err) { }
              fault("context_lost_timeout");
            }, 20000);
          }
        }) : null;
        var offContextRestored = bus ? bus.on("contextrestored", function () {
          if (lostTimer !== null) { try { opts.window.clearTimeout(lostTimer); } catch (e) { } lostTimer = null; }
          if (disposed) return;
          contextLostPaused = false;
          if (frozen) { api.renderOnce(); return; }   /* 冻结态：缓冲已由场景按当前快照重建，补一帧即可 */
          if (covered) return;   /* 盖住期间恢复了上下文：保持暂停，不在面板底下空转渲染 */
          resumeActiveClock("context_restored");
        }) : null;
        if (typeof offContextLost === "function") opts.scope && opts.scope.defer && opts.scope.defer(offContextLost);
        if (typeof offContextRestored === "function") opts.scope && opts.scope.defer && opts.scope.defer(offContextRestored);
        if (opts.scope && typeof opts.scope.defer === "function") opts.scope.defer(api.dispose);
        ZU_THEME_ENGINE.runtime = runtime; ZU_THEME_ENGINE.status = "pixi";
        if (res) { res.add("canvases", 1); res.add("tickers", 1); counted = true; }
        try { win.__raxDiag = { stage: "mounted", renderer: "pixi", status: runtime.getStatus() }; } catch (err) { }
        mounted = true;
        /* W5-A04 真机回修：注册 static 门并做挂载期惰性检查——挂载期间（异步接管）policy 帧可能已到
         * （整组重挂发生在 static 期间、或 policy 先于门注册到达），此刻 fixedStep 未必跑过一拍，
         * flushLinkPolicy 立即轮询总线拿真实档位。已 static：先 renderOnce 出真实首帧（onFirstFrame 在
         * 这一次 scene.render 里发出，ready/firstFrame 不伪造），再停 fx 时钟——之后零帧，直到失效。 */
        if (opts.simulation && typeof opts.simulation.addStaticGate === "function") {
          staticGateOff = opts.simulation.addStaticGate(function (isStatic) { applyPolicyStatic(isStatic === true); });
        }
        if (opts.simulation && typeof opts.simulation.flushLinkPolicy === "function") {
          try { applyPolicyStatic(opts.simulation.flushLinkPolicy().static === true); } catch (e) { }
        }
        if (policyStatic && !covered) api.renderOnce();
        if (blurred && !covered && !frozen && !policyStatic && !contextLostPaused && doc.visibilityState === "visible") enterBlurThrottle();
        /* Expose live scene stats for external verification (read-only). */
        try {
          expose("__raxSceneStats", { configurable: true, get: function () {
            return scene && typeof scene.getStats === "function" ? scene.getStats() : null;
          } });
          expose("__raxTree", { configurable: true, get: function () {
            return scene && typeof scene.getTree === "function" ? scene.getTree() : null;
          } });
          expose("__raxGeometrySnapshot", { configurable: true, get: function () {
            return scene && typeof scene.getGeometry === "function" ? scene.getGeometry() : null;
          } });
          expose("__raxGeometryInspector", { configurable: true, get: function () {
            return !!(scene && typeof scene.getGeometry === "function" && scene._inspectorOn === true);
          }, set: function (v) { if (scene && typeof scene.setInspector === "function") scene.setInspector(v === true); } });
          /* 调试开关（仅本隔离世界可达）：打开后 __raxSceneStats().debug 才带帧时、预算与上传字节明细。 */
          expose("__raxSnowDebug", { configurable: true, get: function () {
            return !!(scene && typeof scene.getStats === "function" && scene.getStats().debug);
          }, set: function (v) { if (scene && typeof scene.setDebug === "function") scene.setDebug(v === true); } });
          /* SnowFX 5.2 R2（P1-06，仅调试、只在本隔离世界可达、不占设置键不持久化）：__raxSnowGpuMode 读当前生效的计算模式、
           * 写 "auto" | "cpu-only" | "mirror-validate" | "gpu-primary" 从下一个补丁生效——真实宿主上 AUTO 在快 CPU 机器落 cpu-only，
           * 没有这个开关就无法在真机上拿到 GPU_PRIMARY／MIRROR_VALIDATE 的端到端证据。非法值拒收并保持原值。 */
          expose("__raxSnowGpuMode", { configurable: true,
            get: function () { return opts.simulation && typeof opts.simulation.gpuDiagnostics === "function" ? opts.simulation.gpuDiagnostics().requestedMode : null; },
            set: function (v) { if (opts.simulation && typeof opts.simulation.setGpuMode === "function") opts.simulation.setGpuMode(v); } });
          /* SnowFX 5.2 R2 复核二（仅调试、只在本隔离世界可达、不占设置键不持久化）：__raxSnowPlow = <面的序号> 立刻对那个面手动出车
           * （等价于场景菜单里对这块面点「铲雪」）。自动清扫在持续降雪下总是先轮到输入框（Composer 的 65% 门最后裁决），
           * 地面英雄路线在预览里等不到——铲车各阶段的验收场景靠它点名地面。 */
          expose("__raxSnowPlow", { configurable: true,
            set: function (v) { if (opts.simulation && typeof opts.simulation.requestPlow === "function" && Number.isInteger(v) && v >= 0) opts.simulation.requestPlow("manual", v); } });
          /* A/B 开关（仅调试）：__raxSnowFlakePath = "sprite" | "instanced" 现场切换雪花绘制路径。 */
          expose("__raxSnowFlakePath", { configurable: true, get: function () {
            return scene && typeof scene.getStats === "function" && scene.getStats() ? scene.getStats().flakePath : null;
          }, set: function (v) { if (scene && typeof scene.setFlakePath === "function") scene.setFlakePath(v); } });
          /* 调试模式才带：FX 的帧提交耗时环（120 帧的 p50／p95／max，含 Pixi 提交），实例化 A/B 用；平时为 null。 */
          expose("__raxFrameCost", { configurable: true, get: function () {
            var st = scene && typeof scene.getStats === "function" ? scene.getStats() : null;
            return st && st.debug && runtime ? (runtime.getStatus().frameCost || null) : null;
          } });
        } catch (err) { }
        return true;
      } catch (e) {
        ZU_THEME_ENGINE.failures++;
        try { win.__raxDiag = { stage: "mount-failed", error: String(e && e.message || e), failures: ZU_THEME_ENGINE.failures }; } catch (err) { }
        api.dispose();
        return false;
      }
    },
    setAppearance: function (value) {
      if (scene && typeof scene.updateHost === "function" && hostSnap) {
        hostSnap.appearance = value === "light" ? "light" : "dark";
        scene.updateHost(hostSnap, null);
        if (frozen || policyStatic) this.renderOnce();   /* W5-A04：static 下外观变化＝一次失效，重绘一帧 */
      }
      return true;
    },
    /* Hot geometry update without tearing down the Pixi application: the runtime calls this when
     * only host-derived fields changed (Popover/dialog protected zones, surface rects). Keeps the
     * same renderer, canvas and scene so snow is never reset by a transient host mutation. */
    updateHost: function (nextHost) {
      if (!nextHost || !scene || typeof scene.updateHost !== "function") return false;
      hostSnap = nextHost;
      scene.updateHost(nextHost, null);
      if (frozen || policyStatic) this.renderOnce();   /* W5-A04：static 下宿主几何变化＝一次失效，重绘一帧 */
      return true;
    },
    /* 冻结：停时钟、留画面。重复调用无副作用；返回是否发生了状态变化。 */
    freeze: function () {
      if (!runtime || frozen) return false;
      frozen = true;
      stopThrottleLoop();
      try { runtime.pause("reduced_motion"); } catch (e) { }
      /* FX 自己的 ResizeObserver 会重设画布背板（内容清空）；冻结态没有逐帧渲染兜底，
       * 窗口 resize 后补画一帧。宿主重读后的 updateHost 还会再画一帧，带最新几何。 */
      var onFrozenResize = function () {
        if (!frozen || disposed) return;
        if (doc && doc.visibilityState !== "visible") return;   /* R2：隐藏期不排延迟重绘 */
        if (typeof opts.window.setTimeout !== "function") { api.renderOnce(); return; }
        var epochAtArm = hiddenEpoch;   /* R2：arm 时记代——转 hidden 换代后旧票据作废 */
        if (resizeTimer !== null) { try { opts.window.clearTimeout(resizeTimer); } catch (e) { } }
        resizeTimer = opts.window.setTimeout(function () {
          resizeTimer = null;
          if (epochAtArm !== hiddenEpoch || disposed || frozen !== true) return;
          api.renderOnce();
        }, 80);
      };
      if (typeof win.addEventListener === "function") {
        win.addEventListener("resize", onFrozenResize); bindings.push([win, "resize", onFrozenResize]);
        if (res) res.add("listeners", 1);
      }
      /* 画一帧再停：mount() 里已经启动的时钟在下一个 rAF 之前就被上面的 pause 取消，接管回调里一帧都来不及渲染；
       * 不在这里补一帧，换掉过渡 Canvas2D 之后留下的就是空白画布，要等下一次宿主变更才有人补画（P5 复审 R5）。
       * 这同时就是「首帧」：onFirstFrame 在这一帧里发出，提交依据不变。 */
      if (!covered) api.renderOnce();
      return true;
    },
    /* 只画一帧（模拟不推进）：场景按当前宿主几何重排后提交一次。
     * R2 零自唤醒（03-ZERO-WAKE §4）：重绘受 hidden／covered／contextLost／代际约束——隐藏窗口、
     * 盖板底下、上下文丢失暂停期与已失效代际一律不画（失效重绘等恢复可见的那一拍补）。 */
    renderOnce: function () {
      if (!runtime || !scene || disposed || covered || contextLostPaused) return false;
      if (doc && doc.visibilityState !== "visible") return false;
      if (typeof opts.isCurrent === "function" && opts.isCurrent() !== true) return false;
      try { scene.render(); if (runtime.renderer) runtime.renderer.render(); } catch (e) { return false; }
      return true;
    },
    get frozen() { return frozen; },
    /* Temporarily hide the scene (modal cover) without destroying the Pixi application: the
     * canvas stays mounted and keeps its textures, so uncovering resumes with zero blink. */
    suspend: function () {
      if (!runtime) return false;
      stopThrottleLoop();
      try { runtime.pause("covered"); } catch (e) { }
      covered = true;
      var c = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      if (c) c.style.visibility = "hidden";
      return true;
    },
    resume: function () {
      if (!runtime) return false;
      var c = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      if (c) c.style.visibility = "";
      covered = false;
      if (frozen) { this.renderOnce(); return true; }   /* 冻结态：揭开只补一帧，时钟不重启 */
      resumeActiveClock("covered_cleared");
      return true;
    },
    redraw: function () {
      if (!runtime || !runtime.renderer || disposed || covered || contextLostPaused) return false;
      if (doc && doc.visibilityState !== "visible") return false;   /* R2：强制绘制路径同受隐藏门约束 */
      runtime.renderer.render(); return true;
    },
    diagnostics: function () {
      var st = runtime ? runtime.getStatus() : { frames: 0 };
      var snap = opts.simulation && opts.simulation.snapshot ? opts.simulation.snapshot() : { flakes: [], balls: [], snowmen: [] };
      /* Real resource numbers, never placeholders: backingPixels from the live drawing buffer,
       * regions from the verified host snapshot this scene was last fed. */
      var canvas = runtime && runtime.renderer ? runtime.renderer.canvas : null;
      var regions = 0;
      if (hostSnap && Array.isArray(hostSnap.surfaces)) regions = hostSnap.surfaces.length;
      /* 复审 C2：runtime 的 contextLost 是「累计次数」（数字），不再误读成布尔。
       * contextLost=正在丢失或曾有丢失；contextLostCount/Restored 给精确计数。 */
      var lostNow = st.contextLostNow === true || st.contextLost === true;
      var lostCount = typeof st.contextLost === "number" ? st.contextLost : (st.contextLost === true ? 1 : 0);
      var sceneStats = scene && typeof scene.getStats === "function" ? scene.getStats() : null;
      return { kind: "pixi", renderer: "pixi", frames: st.frames || 0, particles: snap.flakes.length,
        objects: snap.balls.length + snap.snowmen.length,
        backingPixels: canvas ? (canvas.width * canvas.height) : 0, regions: regions,
        /* 降级标识（H04「允许的降级有标识」）与实际后端；帧时／上传字节明细只在调试模式的 __raxSceneStats().debug 里。 */
        backend: sceneStats ? sceneStats.backend : null, qualityTier: sceneStats ? sceneStats.qualityTier : 0,
        qualityReason: sceneStats ? sceneStats.qualityReason : null, pileGlsl: sceneStats ? sceneStats.pileGlsl : null,
        /* 雪花绘制路径与回退原因（实例化用不了时 fallback 记 fx-no-instanced-quad／no-gl／not-webgl2／glsl:…）。 */
        flakePath: sceneStats ? sceneStats.flakePath : null, flakePathFallback: sceneStats ? sceneStats.flakePathFallback : null,
        contextLost: lostNow || lostCount > 0, contextLostNow: lostNow,
        contextLostCount: lostCount, contextRestoredCount: st.contextRestored || 0,
        lastContextReason: st.lastContextReason || null, frozen: frozen,
        /* W5-A04 真机回修：wants-frames 门当前是否被 static 档关着（诊断可见，与模拟 linkPolicy().static 同源）。 */
        policyStatic: policyStatic,
        status: ZU_THEME_ENGINE.status, failures: ZU_THEME_ENGINE.failures };
    },
    dispose: function () {
      if (disposed) return;
      disposed = true; mounted = false;
      if (staticGateOff !== null) { try { staticGateOff(); } catch (e) { } staticGateOff = null; }
      policyStatic = false;
      stopThrottleLoop();
      if (lostTimer !== null) { try { opts.window.clearTimeout(lostTimer); } catch (e) { } lostTimer = null; }
      if (resizeTimer !== null) { try { opts.window.clearTimeout(resizeTimer); } catch (e) { } resizeTimer = null; }
      unbind();
      try { if (runtime) runtime.dispose(); } catch (e) { }
      /* Only the instance that still owns the shared slot may release it. A stale async mount
       * losing the takeover race must not delete a newer instance's diagnostic getters or
       * clobber the shared status (both are keyed to the module-level ZU_THEME_ENGINE). */
      var owns = runtime !== null ? ZU_THEME_ENGINE.runtime === runtime : ZU_THEME_ENGINE.runtime === null;
      if (owns) ZU_THEME_ENGINE.runtime = null;
      if (ZU_THEME_ENGINE.renderer === api) ZU_THEME_ENGINE.renderer = null;
      if (owns) {
        /* Release the read-only verification getters too, otherwise the disposed scene stays
         * reachable through the window closure until the next mount overwrites it — but only the
         * ones this instance defined: a newer instance may already have replaced them (see expose). */
        Object.keys(exposed).forEach(function (key) {
          try {
            var mine = exposed[key], current = Object.getOwnPropertyDescriptor(win, key);
            if (current && current.get === mine.get && current.set === mine.set) delete win[key];
          } catch (e) { }
        });
        ZU_THEME_ENGINE.status = "disposed";
      }
      if (res && counted) { res.add("canvases", -1); res.add("tickers", -1); counted = false; }
      runtime = null; scene = null;
    }
  };
  return api;
}

function zuThemeCreateEngineRenderer(opts) {
  if (opts.quality === "eco" || opts.preview === true) return null;
  /* 2.1 A04-02 防震荡：context_lost_timeout 受控回退后 60s 冷却内不再创建 Pixi 实例
   * （Canvas2D 服务；冷却到期自然恢复，无永久锁）。 */
  try {
    if (ZU_THEME_ENGINE.contextLostCooldownUntil && Date.now() < ZU_THEME_ENGINE.contextLostCooldownUntil) return null;
  } catch (e) { }
  try {
    var r = zuThemeCreatePixiRenderer(opts);
    if (!r) return null;
    ZU_THEME_ENGINE.renderer = r;
    return r;
  } catch (e) { return null; }
}
