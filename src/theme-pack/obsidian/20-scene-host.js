/* Obsidian isolated-world bridge endpoint & lifecycle controller (spec §9.2, MIT).
 * Handles hello/mount/env/invalidate/promote/settings/suspend/resume/ui/statsView/dispose
 * plus window.__raxThemeDiag() for zero-leak diagnostics. */
function zuObsidianResCounter() {
  var counts = { tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 };
  return {
    add: function (k, d) { if (Object.prototype.hasOwnProperty.call(counts, k)) counts[k] = Math.max(0, counts[k] + d); },
    all: function () { return Object.assign({}, counts); }
  };
}

function zuObsidianIsIgnoredPointerTarget(target, isPress) {
  if (!target || typeof target.closest !== "function") return false;
  if (target.closest('[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper],.zu-settings,.zu-theme-cfg')) return true;
  if (!isPress) return false;
  return !!target.closest('button,a,input,textarea,select,label,summary,pre,code,[contenteditable="true"],[data-composer-layout],.chat-composer-input-surface');
}

/* 真机回修（W5-A07-03 缺陷 B）：遮挡面命中预筛——只做选择器匹配（纯 DOM 树遍历，零布局读取）。
 * 集合＝任务指定遮挡清单 ∪ 门控 covers 全集（05a-host-gate.js）：凡能翻转
 * zuThemeReadWorkspaceGate().covered 的遮挡面增删必命中；未命中的 DOM 变更零后续工作。
 * webview 停泊（data-sandbox-page-parking）等门控豁免场景会多触发一次门控重验，由 gate 判定为准。 */
var ZU_OBSIDIAN_COVER_SELECTOR = '.zu-settings.open,.zu-settings-backdrop,[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],[data-testid="settings-page"],[data-settings-content-frame],[data-settings-panel-frame],[data-automations-content],.zu-qd-dlg,webview';
function zuObsidianCoverHit(nodes) {
  if (!nodes || typeof nodes.length !== "number") return false;
  for (var i = 0; i < nodes.length; i++) {
    var n = nodes[i];
    if (!n || n.nodeType !== 1) continue;
    try {
      if (typeof n.matches === "function" && n.matches(ZU_OBSIDIAN_COVER_SELECTOR)) return true;
      if (typeof n.querySelector === "function" && n.querySelector(ZU_OBSIDIAN_COVER_SELECTOR)) return true;
    } catch (e) { }
  }
  return false;
}

/* 活实例让渡索引（IF-v1 §3.1，A10 r2 N3）：instanceId → 该实例的诊断函数。包内模块态（同一次
 * 包装载的全部实例共享），不新增 window 全局。实例销毁时 themeId 键（旧消费者锚）据此让渡给
 * 同包剩余实例，没有剩余才删——trial 先销毁不再让 live 旧消费者失锚（同 SnowTale r1-F4）。 */
var ZU_OBSIDIAN_INSTANCE_DIAGS = {};

function zuObsidianCreateInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuObsidianSettingsContract();
  var res = zuObsidianResCounter();
  var STYLE_ID = "zu-obsidian-theme-style";
  var ATTR_PALETTE = "data-zu-obsidian-palette";

  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var generation = 0, mode = null, trial = false, suspended = false;
  var settings = contract.defaults(), runtime = { quality: "adaptive" };
  var env = { busy: false, mobile: false, panelOpen: false, ai: null };
  var hostLayer = null, bgLayer = null, ui = null, uiSlot = null;
  var rimCtrl = null, horizonCtrl = null, rippleCtrl = null;
  var rafId = null, syncTimer = null, lastTs = 0, framesDrawn = 0;
  var activePalette = "obsidian", lastAppearance = "dark", lastIsHome = true;
  var blurPaused = false, lastHorizonMs = 0, lastRippleMs = 0;
  var lastFrameEl = null, lastFrameRect = null, lastCompRect = null, observedComp = null, observedFrame = null, listenersBound = false;
  var ro = null, mo = null, coverMo = null, wsMo = null, observedRoot = null, wsSyncTimer = null, submitKickTimer = null, pendingKickUntil = 0;
  /* IF-v1 §2.4：event 通道（caps.events）——合法事件记账并驱动语义状态光（W2 S3）：
   * success→庆祝（error 后 10s 内到达的 success 被抑制）、error→短红并记 lastErrorAt、
   * inputPulse／submitPulse→输入局部亮；旧代／重复／乱序／多余键一律丢弃并入 unknownMessages 同款计数。 */
  var EVENT_KINDS = ["success", "error", "retry", "inputPulse", "submitPulse"];
  var EVENT_KEYS = { __raxTheme: 1, dir: 1, instance: 1, type: 1, version: 1, generation: 1, seq: 1, kind: 1 };
  var lastEventSeq = null, lastEvent = null;
  /* IF-v1.1 B／C／D（W2）：rinkPhase 联动、policy 预算、语义状态光与 IME 合并的状态账 */
  var LINK_KEYS = { __raxTheme: 1, dir: 1, instance: 1, type: 1, version: 1, generation: 1, seq: 1, source: 1, kind: 1, phase: 1 };
  var LINK_PHASES = ["waiting", "freezing", "frozen", "thawing"];
  var lastLinkSeq = null, linkPhase = "waiting";
  var POLICY_MODES = ["auto", "quality", "eco", "focus", "static"];
  var POLICY_REASONS = ["user", "hidden", "focus", "reducedMotion", "busy", "pressure", "battery"];
  var POLICY_KEYS = { __raxTheme: 1, dir: 1, instance: 1, type: 1, version: 1, generation: 1, seq: 1, mode: 1, level: 1, reason: 1 };
  /* 预算阶梯（IF-v1.1 C：先减环境装饰，再减闲置帧率；0＝全额 3＝最低） */
  var POLICY_AMBIENT_FACTOR = [1, 0.7, 0.45, 0];
  var POLICY_INTERVAL_SCALE = [1, 1, 2.2, 2.2];
  var policyTarget = 0, effPolicyLevel = 0, policyMode = null, policyReason = null, lastPolicySeq = null, policyStepTimer = null;
  var lastErrorAt = null;
  var composing = false, imeCommitArmed = false, imeCommitTimer = null;
  var rimResyncPending = false;
  var lastPaused = false, lastSoftPaused = false;
  /* W4（IF-v2 §G）：2.1 光效控制器（lightFx≠legacy 时取代 rim 棱镜渲染同一输入框边）
   * 与 weatherSummary（IF-v2 §I，source=snowtale，独立 seq 账）与手动预览（06：模拟状态
   * 不冒充真实遥测，诊断行 preview:true；真实 env/event 到达即清预览）。 */
  var fxCtrl = null;
  var WEATHER_LIGHTS = ["warm", "cool", "neutral", "aurora", "holiday"];
  var WEATHER_SCENES = ["first", "light", "heavy", "storm", "clear", "aurora", "holiday"];
  var WEATHER_KEYS = { __raxTheme: 1, dir: 1, instance: 1, type: 1, version: 1, generation: 1, seq: 1, source: 1, kind: 1, scene: 1, wind: 1, light: 1 };
  var lastWeatherSeq = null, weatherLight = "neutral";
  var previewName = null, previewUntil = 0, previewTimer = null;
  /* R2（IF-R2.0 §5）：隐藏硬停——hiddenPaused＋hiddenGeneration 由隐藏处理第一句原子置位（先于
   * 几何／工作区 gate／强制绘制／异步初始化）；rimResync 的 rAF/定时器句柄入账可撤。
   * R2（IF-R2.0 §4a）：本实例的 wakes 主世界累计与两 Worker 槽（槽值由各控制器 info().workerCt 现算合并）。 */
  var hiddenPaused = false, hiddenGeneration = 0;
  var rimResyncRaf = null, rimResyncTimer = null;
  var wakes = { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 };
  var WAKES_ZERO = { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 };

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    wakes.ipc++; /* R2（IF-R2.0 §4a，W2 三包统一口径）：ipc＝主题自发 postMessage 出站尝试次数（含失败）——post 前计数，桥死不少计 */
    var msg = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (k) { msg[k] = payload[k]; });
    try { post(msg); } catch (e) { }
  }
  function sendStatus(next, detail) {
    if (disposed || next === phase) return;
    phase = next;
    var payload = { phase: next };
    if (detail !== undefined) payload.detail = detail;
    send("status", payload);
  }
  function sendFault(code, detail) {
    if (disposed) return;
    phase = "degraded";
    var payload = { code: code };
    if (detail !== undefined) payload.detail = String(detail).slice(0, 200);
    send("fault", payload);
  }
  function recordStat(metric) {
    if (disposed || mode !== "live") return;
    var delta = {};
    delta[metric] = 1;
    send("stats", { delta: delta });
  }
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }

  function fxEnabled() {
    return settings.enableRim === true && typeof settings.lightFx === "string" && settings.lightFx !== "legacy";
  }

  /* R2（IF-R2.0 §5）：隐藏硬停与回前台恢复。
   * enterHidden 的第一句就是「原子标记 paused＋换代际令牌」，先于几何、工作区 gate、强制绘制和
   * 异步初始化；随后按序硬停：主线程回退循环 → 延迟任务/定时器（rim/horizon/ripple/resize/语义光
   * 脉冲）→ 两 Worker（generation+ack 验停，超时安全销毁、回前台重建）→ 控制器暂停态下发。
   * 全程零 DOM 扫描、零布局读写、零强制绘制。 */
  function cancelDelayedWork() {
    if (syncTimer !== null) { try { window.clearTimeout(syncTimer); } catch (e) { } syncTimer = null; }
    if (wsSyncTimer !== null) { try { window.clearTimeout(wsSyncTimer); } catch (e) { } wsSyncTimer = null; }
    if (submitKickTimer !== null) { try { window.clearTimeout(submitKickTimer); } catch (e) { } submitKickTimer = null; }
    if (imeCommitTimer !== null) { try { window.clearTimeout(imeCommitTimer); } catch (e) { } imeCommitTimer = null; imeCommitArmed = false; }
    if (policyStepTimer !== null) { try { window.clearTimeout(policyStepTimer); } catch (e) { } policyStepTimer = null; }
    if (previewTimer !== null) { try { window.clearTimeout(previewTimer); } catch (e) { } previewTimer = null; }
    if (rimResyncRaf !== null) { try { window.cancelAnimationFrame(rimResyncRaf); } catch (e) { } rimResyncRaf = null; }
    if (rimResyncTimer !== null) { try { window.clearTimeout(rimResyncTimer); } catch (e) { } rimResyncTimer = null; }
    rimResyncPending = false;
  }
  function enterHidden() {
    hiddenPaused = true;
    hiddenGeneration++;
    var gen = hiddenGeneration;
    stopLoop();
    cancelDelayedWork();
    clearSemanticPreview();
    if (rimCtrl && typeof rimCtrl.clearPointer === "function") rimCtrl.clearPointer();
    if (fxCtrl && typeof fxCtrl.clearPointer === "function") fxCtrl.clearPointer();
    if (horizonCtrl && typeof horizonCtrl.hardStop === "function") horizonCtrl.hardStop(gen);
    if (rippleCtrl && typeof rippleCtrl.hardStop === "function") rippleCtrl.hardStop(gen);
    configureControllers(true, blurPaused);
  }
  function resumeFromHidden() {
    hiddenPaused = false;
    hiddenGeneration++;
    /* 不补过期成功光：语义光按到期时间在控制器内回落；这里只重建失能 Worker 并重验几何 */
    if (horizonCtrl && typeof horizonCtrl.resumeFromHidden === "function") horizonCtrl.resumeFromHidden();
    if (rippleCtrl && typeof rippleCtrl.resumeFromHidden === "function") rippleCtrl.resumeFromHidden();
    syncScene(true);
  }

  function applyPaletteCss() {
    if (typeof document === "undefined" || !document.documentElement) return;
    var nextPalette = zuObsidianResolvePalette(settings, lastAppearance);
    /* paletteSwitches 按基础配色计（2.1 变体随宿主明暗翻转不计切换） */
    var baseOf = typeof zuObsidianPaletteBaseOf === "function" ? zuObsidianPaletteBaseOf : function (id) { return id; };
    if (baseOf(nextPalette) !== baseOf(activePalette) && framesDrawn > 0) recordStat("paletteSwitches");
    activePalette = nextPalette;
    document.documentElement.setAttribute(ATTR_PALETTE, activePalette);
    var css = zuObsidianBuildPaletteCss(activePalette, settings);
    zuObsidianEnsureStyle(document, STYLE_ID, css);
  }

  function clearPaletteCss() {
    if (typeof document === "undefined") return;
    zuObsidianRemoveStyle(document, STYLE_ID);
    if (document.documentElement && typeof document.documentElement.removeAttribute === "function") {
      document.documentElement.removeAttribute(ATTR_PALETTE);
    }
  }

  function ensureBgLayer(frame) {
    if (!frame || typeof frame.insertBefore !== "function") return null;
    if (bgLayer && lastFrameEl !== frame) {
      if (typeof bgLayer.remove === "function") bgLayer.remove();
      bgLayer = null;
    }
    if (!bgLayer) {
      bgLayer = document.createElement("div");
      bgLayer.className = "zu-obs-bg-layer";
      bgLayer.setAttribute("aria-hidden", "true");
      bgLayer.setAttribute("data-zu-obsidian-bg", "1");
      frame.insertBefore(bgLayer, frame.firstChild || null);
      lastFrameEl = frame;
    }
    return bgLayer;
  }

  /* W2 预算与帧需求判据：min(用户上限, 策略上限)——用户上限是 ambientIntensity，策略上限按
   * effPolicyLevel 折减；本地安全上限=控制器内部的 ambient/enable/paused 守卫（IF-v1.1 C）。 */
  function effectiveAmbient() {
    var f = POLICY_AMBIENT_FACTOR[effPolicyLevel];
    return settings.ambientIntensity * (typeof f === "number" ? f : 1);
  }
  function staticActive() { return effPolicyLevel >= 3 || policyMode === "static"; }
  function horizonOffloaded() { return !!(horizonCtrl && typeof horizonCtrl.isOffloaded === "function" && horizonCtrl.isOffloaded()); }
  function rippleOffloaded() { return !!(rippleCtrl && typeof rippleCtrl.isOffloaded === "function" && rippleCtrl.isOffloaded()); }
  /* 主线程 rAF 只在「有东西要画」时继续：某效果启用且其控制器判定需要帧（动画中／有脏区）；
   * 全部静态收敛后 stopLoop 休眠，等下一次失效事件（不要轮询）。 */
  function effectWantsFrames() {
    if (disposed || suspended || blurPaused || lastPaused || hiddenPaused) return false;
    var amb = effectiveAmbient();
    if (amb <= 0.005) return false;
    if (settings.enableHorizon && !horizonOffloaded() && horizonCtrl && typeof horizonCtrl.needsFrame === "function" && horizonCtrl.needsFrame()) return true;
    if (settings.enableRipple && !rippleOffloaded() && rippleCtrl && typeof rippleCtrl.needsFrame === "function" && rippleCtrl.needsFrame()) return true;
    if (fxEnabled() && fxCtrl && typeof fxCtrl.needsFrame === "function" && fxCtrl.needsFrame()) return true;
    if (!fxEnabled() && rimCtrl && typeof rimCtrl.needsFrame === "function" && rimCtrl.needsFrame()) return true;
    return false;
  }

  function configureControllers(paused, softPaused) {
    /* R2（IF-R2.0 §5）：隐藏期任何配置下发都不得解除硬停——paused 一律钳为 true */
    if (hiddenPaused) paused = true;
    var effAmbient = effectiveAmbient();
    var frostAttr = false;
    try { frostAttr = !!(document.documentElement && typeof document.documentElement.getAttribute === "function" && document.documentElement.getAttribute("data-zu-frostrink-frozen") === "1"); } catch (e) { }
    /* 冻结判据：FrostRink 的 DOM 信号或 link rinkPhase（IF-v1.1 B.1）任一为 frozen */
    var frostFrozen = frostAttr || linkPhase === "frozen";
    if (horizonCtrl) {
      horizonCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        isHome: lastIsHome,
        enabled: settings.enableHorizon,
        paused: paused,
        softPaused: !!softPaused,
        frostTint: frostFrozen,
        ai: env.ai
      });
    }
    if (rippleCtrl) {
      rippleCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        isHome: lastIsHome,
        density: settings.rippleDensity,
        enabled: settings.enableRipple,
        paused: paused,
        softPaused: !!softPaused,
        frostTint: frostFrozen
      });
    }
    if (rimCtrl) {
      /* lightFx≠legacy 时输入框边由 14-light-fx 渲染，rim 棱镜（legacy 行为）关闭；
       * enableRim 仍是边光总闸。 */
      rimCtrl.configure({
        paletteId: activePalette,
        accent: settings.accent,
        ambient: effAmbient,
        enabled: settings.enableRim && !fxEnabled(),
        paused: paused,
        yieldScale: frostFrozen ? 0.55 : 1.0
      });
      /* 冻结时彩边平滑收为冰蓝；静态策略／零预算／暂停时就地上色，不因联动强制开启动画 */
      if (typeof rimCtrl.setIceMix === "function") {
        rimCtrl.setIceMix(frostFrozen ? 1 : 0, {
          animate: !staticActive() && settings.enableRim && effAmbient > 0.005 && !paused
        });
      }
      if (typeof rimCtrl.setWeatherTint === "function") {
        rimCtrl.setWeatherTint(weatherLight, {
          animate: !staticActive() && settings.enableRim && effAmbient > 0.005 && !paused
        });
      }
    }
    if (fxCtrl) {
      var palDef = typeof zuObsidianGetPalette === "function" ? zuObsidianGetPalette(activePalette) : null;
      fxCtrl.configure({
        mode: settings.lightFx,
        paletteId: activePalette,
        paletteDef: palDef,
        dark: lastAppearance !== "light",
        accent: settings.accent,
        ambient: effAmbient,
        intensity: settings.lightIntensity,
        width: settings.lightWidth,
        speed: settings.lightSpeed,
        spread: settings.lightSpread,
        saturation: settings.lightSaturation,
        enabled: fxEnabled(),
        paused: paused
      });
      fxCtrl.setWeatherLight(weatherLight, {
        animate: !staticActive() && fxEnabled() && effAmbient > 0.005 && !paused
      });
      fxCtrl.setAiPhase(env && env.ai ? env.ai.phase : "idle");
      fxCtrl.setRisk(env && env.ai ? env.ai.contextRisk || "normal" : "normal");
    }
  }

  /* W2（S2 / P1）：rim 纯位移失效路径——ResizeObserver 检测不到纯位移，滚动（capture）／
   * transitionrun（capture）／workspace 子树 mutation（父容器移动／节点重挂）都只打脏标＋合并成
   * 一帧后再读布局：先读完（FindComposer＋offsetParent），再写样式。静态策略走定时器重绘，不占 rAF。 */
  function markRimBoundsDirty() {
    if (disposed || hiddenPaused) return; /* R2：隐藏期只记脏、不排 rAF/timer（回前台重验） */
    if (rimCtrl && typeof rimCtrl.invalidateBounds === "function") rimCtrl.invalidateBounds();
    scheduleRimResync();
  }
  function scheduleRimResync() {
    if (disposed || hiddenPaused || rimResyncPending || typeof window.setTimeout !== "function") return;
    rimResyncPending = true;
    var fire = function () {
      rimResyncRaf = null;
      rimResyncTimer = null;
      rimResyncPending = false;
      if (disposed || hiddenPaused) return; /* 隐藏期到达的 resync 直接丢弃，回前台 syncScene(true) 重验 */
      resyncRimGeometry();
    };
    if (!staticActive() && typeof window.requestAnimationFrame === "function") {
      wakes.scheduled++;
      rimResyncRaf = window.requestAnimationFrame(fire);
    } else {
      rimResyncTimer = window.setTimeout(fire, 16);
    }
  }
  function resyncRimGeometry() {
    if (disposed || hiddenPaused || !rimCtrl) return;
    var comp = zuObsidianFindComposer(document, window);
    wakes.layout++;
    if (comp) {
      lastCompRect = comp.rect;
      rimCtrl.syncGeometry(comp);
    }
    if (typeof rimCtrl.clearBoundsDirty === "function") rimCtrl.clearBoundsDirty();
    renderFrame(0.016, true);
    if (effectWantsFrames()) startLoop();
  }

  /* W2（IF-v1.1 C）：policy 消费——校验后按「一次只改一级」逼近目标档，每档重配控制器与循环。 */
  function validPolicyFrame(msg) {
    var keys = Object.keys(msg), i;
    if (keys.length !== 10) return false;
    for (i = 0; i < keys.length; i++) { if (!POLICY_KEYS[keys[i]]) return false; }
    if (msg.version !== 1 || msg.generation !== generation) return false;
    if (typeof msg.seq !== "number" || !Number.isSafeInteger(msg.seq)) return false;
    if (lastPolicySeq !== null && msg.seq <= lastPolicySeq) return false;
    if (POLICY_MODES.indexOf(msg.mode) < 0 || POLICY_REASONS.indexOf(msg.reason) < 0) return false;
    return typeof msg.level === "number" && Number.isSafeInteger(msg.level) && msg.level >= 0 && msg.level <= 3;
  }
  function applyBudgetStep() {
    configureControllers(lastPaused, lastSoftPaused);
    if (effectWantsFrames()) startLoop();
    else stopLoop();
  }
  function stepPolicyToward(target) {
    if (effPolicyLevel === target) return;
    effPolicyLevel += target > effPolicyLevel ? 1 : -1;
    applyBudgetStep();
    if (effPolicyLevel !== target && typeof window.setTimeout === "function") {
      policyStepTimer = window.setTimeout(function () {
        policyStepTimer = null;
        if (!disposed) stepPolicyToward(target);
      }, 120);
    }
  }
  function onPolicyFrame(msg) {
    policyMode = msg.mode;
    policyReason = msg.reason;
    policyTarget = msg.level;
    /* 真机回修（W5-A07-03 缺陷 A）：档位步进的唤醒判据是 lastPaused／blurPaused，而 lastPaused
     * 只在 syncScene 里刷新——遮挡期间挂载（trial→promote）后遮挡撤走若无事件触发，旧值会让
     * 每一级 applyBudgetStep 的唤醒都被拒绝，档位回升也永不恢复。policy 变化频率极低（用户切档／
     * 系统状态迁移），这里先重读一次门控再步进，保证唤醒判据不过时；一次只改一级的步进语义不变。 */
    syncScene(false);
    if (policyStepTimer !== null) { try { window.clearTimeout(policyStepTimer); } catch (e) { } policyStepTimer = null; }
    stepPolicyToward(policyTarget);
  }

  /* W2（IF-v1.1 B.1）：rinkPhase 消费——冻结／解冻只改配色与角色，不强制开启未启用的动画；
   * 晚加入由 Core 回放当前快照，包侧只按消息逐条应用。 */
  function validLinkFrame(msg) {
    var keys = Object.keys(msg), i;
    if (keys.length !== 10) return false;
    for (i = 0; i < keys.length; i++) { if (!LINK_KEYS[keys[i]]) return false; }
    if (msg.version !== 1 || msg.generation !== generation) return false;
    if (typeof msg.seq !== "number" || !Number.isSafeInteger(msg.seq)) return false;
    if (lastLinkSeq !== null && msg.seq <= lastLinkSeq) return false;
    if (msg.source !== "frostrink" || msg.kind !== "rinkPhase") return false;
    return LINK_PHASES.indexOf(msg.phase) >= 0;
  }
  function applyLinkPhase(nextPhase) {
    linkPhase = nextPhase;
    configureControllers(lastPaused, lastSoftPaused);
    if (effectWantsFrames()) startLoop();
    else if ((rimCtrl && settings.enableRim && !staticActive()) || (fxEnabled() && fxCtrl)) renderFrame(0.016, true);
  }

  /* W4（IF-v2 §I）：weatherSummary——source=snowtale、键集恰好 12、独立 seq 账（按来源单调）。
   * 光边色调随 light 平滑响应；撤销（来源销毁／关闭联动）＝发 neutral 只撤外部偏移；
   * 静态策略／零预算不因此开启动画（就地上色）；绝不反向写天气或宿主配色。 */
  function validWeatherFrame(msg) {
    var keys = Object.keys(msg), i;
    if (keys.length !== 12) return false;
    for (i = 0; i < keys.length; i++) { if (!WEATHER_KEYS[keys[i]]) return false; }
    if (msg.version !== 1 || msg.generation !== generation) return false;
    if (typeof msg.seq !== "number" || !Number.isSafeInteger(msg.seq)) return false;
    if (lastWeatherSeq !== null && msg.seq <= lastWeatherSeq) return false;
    if (msg.source !== "snowtale" || msg.kind !== "weatherSummary") return false;
    if (WEATHER_SCENES.indexOf(msg.scene) < 0 || WEATHER_LIGHTS.indexOf(msg.light) < 0) return false;
    return typeof msg.wind === "number" && Number.isFinite(msg.wind) && msg.wind >= -1 && msg.wind <= 1;
  }
  function applyWeatherLight(nextLight) {
    if (nextLight === weatherLight) return;
    weatherLight = nextLight;
    configureControllers(lastPaused, lastSoftPaused);
    /* 有预算才做平滑缓动；否则控制器内就地上色（单帧强制贴色），不因天气强制开启动画 */
    if (effectWantsFrames()) startLoop();
    else if (fxEnabled() && fxCtrl) renderFrame(0.016, true);
    else if (rimCtrl && settings.enableRim && !staticActive()) renderFrame(0.016, true);
  }

  /* W4（06 任务反馈）：语义状态光统一入口——真实遥测（env.ai／event）与手动预览共用同一
   * 渲染通路；预览带 preview:true 诊断标记并 4s 自动回落，真实状态到达即刻清预览。 */
  function applySemanticState(name) {
    if (horizonCtrl && typeof horizonCtrl.setSemanticState === "function") horizonCtrl.setSemanticState(name);
    if (fxCtrl && typeof fxCtrl.setSemanticState === "function") fxCtrl.setSemanticState(name);
  }
  function clearSemanticPreview() {
    if (previewTimer !== null) { try { window.clearTimeout(previewTimer); } catch (e) { } previewTimer = null; }
    if (previewName === null) return;
    previewName = null;
    previewUntil = 0;
    if (fxCtrl && typeof fxCtrl.setSemanticPreview === "function") fxCtrl.setSemanticPreview(null);
    configureControllers(lastPaused, lastSoftPaused);
    if (effectWantsFrames()) startLoop();
  }
  function semanticPreviewActive() {
    return previewName !== null && Date.now() < previewUntil;
  }
  function setSemanticPreview(name) {
    if (disposed) return;
    previewName = String(name);
    previewUntil = Date.now() + 4000;
    if (fxCtrl && typeof fxCtrl.setSemanticPreview === "function") fxCtrl.setSemanticPreview(previewName);
    applySemanticState(previewName);
    if (previewTimer !== null) { try { window.clearTimeout(previewTimer); } catch (e) { } }
    previewTimer = window.setTimeout(function () {
      previewTimer = null;
      if (!disposed) clearSemanticPreview();
    }, 4300);
    if (effectWantsFrames()) startLoop();
    else renderFrame(0.016, true);
  }

  /* W2（S3）：语义状态光事件账——success 庆祝、error 短红＋10s 抑制窗、输入脉冲局部亮。
   * 取消（phase 回 idle 且无 success）不庆祝：env 边沿不再触发 tideSwell／绿光。 */
  function applyEventKind(kind) {
    clearSemanticPreview(); /* 真实遥测优先：预览不冒充、也不遮蔽真实状态 */
    if (kind === "error") {
      lastErrorAt = Date.now();
      applySemanticState("error");
      if (effectWantsFrames()) startLoop();
      return;
    }
    if (kind === "success") {
      /* 「失败后不播成功」：error 后 10s 内到达的 success 不播庆祝（IF-v1.1 D） */
      if (lastErrorAt !== null && Date.now() - lastErrorAt < 10000) return;
      if (rippleCtrl && settings.enableRipple && typeof rippleCtrl.triggerTideSwell === "function") rippleCtrl.triggerTideSwell();
      applySemanticState("long-task-complete");
      pulseHorizon(0.5, 0.95);
      if (effectWantsFrames()) startLoop();
      return;
    }
    if (kind === "submitPulse" || kind === "inputPulse") {
      applySemanticState("input-flash");
      if (rippleCtrl && settings.enableRipple && typeof rippleCtrl.triggerKeyRipple === "function" && lastFrameRect) {
        var baseL = lastCompRect ? (lastCompRect.x - lastFrameRect.x) / Math.max(1, lastFrameRect.width) : 0.25;
        var spanW = lastCompRect ? lastCompRect.width / Math.max(1, lastFrameRect.width) : 0.5;
        var ny = lastCompRect ? (lastCompRect.y + lastCompRect.height * 0.85 - lastFrameRect.y) / Math.max(1, lastFrameRect.height) : 0.86;
        rippleCtrl.triggerKeyRipple(baseL + spanW * 0.5, ny, Date.now());
      }
      if (effectWantsFrames()) startLoop();
    }
    /* retry：入账即可（lastEvent），不设专属视觉，避免与 error／success 抢语义 */
  }

  function measureCalmZones(frame, frameRect, compRect) {
    if (!lastIsHome || !frame || !frameRect || typeof frame.querySelectorAll !== "function") return [];
    var zones = [];
    var limitY = compRect ? compRect.y : frameRect.y + frameRect.height * 0.72;
    try {
      var nodes = frame.querySelectorAll("h1,h2,h3,p,span,div");
      for (var i = 0; i < nodes.length && zones.length < 2; i++) {
        var el = nodes[i];
        if (!el || el.children && el.children.length > 0) continue;
        var txt = el.textContent ? String(el.textContent).trim() : "";
        if (txt.length < 3 || txt.length > 48) continue;
        if (typeof el.closest === "function" && el.closest("button,[data-composer-layout],.zu-settings,.zu-theme-cfg")) continue;
        var cs = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
        var fs = cs ? parseFloat(cs.fontSize) : 0;
        if (!Number.isFinite(fs) || fs < 20) continue;
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || r.width < 80 || r.width > 920 || r.height < 20 || r.height > 120) continue;
        if (r.bottom > limitY + 12 || r.top < frameRect.y) continue;
        zones.push({ x: r.left - frameRect.x - 28, y: r.top - frameRect.y - 14, w: r.width + 56, h: r.height + 28 });
      }
    } catch (e) { }
    return zones;
  }

  function syncScene(forceDraw) {
    if (disposed || typeof document === "undefined" || typeof window === "undefined") return false;
    /* R2（IF-R2.0 §5）：隐藏期零 DOM 扫描／零布局读／零强制绘制——只把暂停态下发控制器。
     * （enterHidden 已先于本函数完成硬停；这里挡住隐藏期间 env/policy/link 等事件驱动的重验。） */
    if (hiddenPaused) {
      configureControllers(true, blurPaused);
      stopLoop();
      return true;
    }
    var gate = zuThemeReadWorkspaceGate(document, window, env.mobile, env.busy);
    if (!gate.verified) {
      /* R2：无工作区／shell 已断开的早退路径——先暂停（在 enterHidden 硬停之后），再早退。
       * 旧逻辑在此直接 return，控制器与回退循环沿用旧暂停态继续跑。 */
      lastPaused = true;
      lastSoftPaused = blurPaused;
      configureControllers(true, blurPaused);
      stopLoop();
      return false;
    }
    lastAppearance = gate.appearance || "dark";
    lastIsHome = gate.viewKind === "home";
    /* FIXOBS（R2 W3 回归 R1，规格 §9.1 勘误①/#30①）：首帧前任何实例（试用与实载）忽略遮挡——
     * 面板本身就在网关遮挡清单里，不豁免则「面板开着点启用/试用」永远没有首帧（真机 8s
     * init_failed）；试用转正（promote）前继续忽略，隐藏图层里不停帧。hidden（visibilityState）
     * 不是遮挡，任何阶段都不豁免。首帧后实载实例恢复读遮挡：面板未关则下一拍挂起。 */
    var coverExempt = trial || !firstFrameSent;
    var paused = suspended || gate.hidden || (gate.covered && !coverExempt);
    lastPaused = paused;
    lastSoftPaused = blurPaused;

    applyPaletteCss();

    /* R2（IF-R2.0 §4a）：一次全量 DOM 扫描＝gate＋workspace＋composer 的强制布局读，计一次 layout */
    wakes.layout++;
    var ws = zuObsidianFindWorkspaceFrame(document, window);
    var comp = zuObsidianFindComposer(document, window);
    lastCompRect = comp ? comp.rect : null;
    if (ws) {
      lastFrameRect = ws.rect;
      var layer = ensureBgLayer(ws.frame);
      if (layer) {
        if (!horizonCtrl) horizonCtrl = zuObsidianCreateHorizonGlow({
          doc: document, win: window,
          /* Worker 死亡回退后按需唤醒主循环（W0 缺口：回退后画面冻结直到下一次事件） */
          onWake: function () { if (!disposed && effectWantsFrames()) startLoop(); }
        });
        if (!rippleCtrl) rippleCtrl = zuObsidianCreateRippleField({
          doc: document, win: window,
          onRipple: function () { recordStat("rippleCount"); },
          onWake: function () { if (!disposed && effectWantsFrames()) startLoop(); }
        });
        horizonCtrl.mount(layer);
        rippleCtrl.mount(layer);
        horizonCtrl.resize(ws.rect.width, ws.rect.height);
        rippleCtrl.resize(ws.rect.width, ws.rect.height);
      }
    }
    if (!rimCtrl) {
      rimCtrl = zuObsidianCreateRimController({
        doc: document, win: window,
        onHover: function () { recordStat("rimHovers"); }
      });
    }
    if (fxCtrl && !fxEnabled()) {
      try { fxCtrl.dispose(); } catch (e) { }
      fxCtrl = null;
    }
    if (!fxCtrl && fxEnabled() && typeof zuObsidianCreateLightFx === "function") {
      fxCtrl = zuObsidianCreateLightFx({
        doc: document, win: window,
        onWake: function () { if (!disposed && effectWantsFrames()) startLoop(); }
      });
    }
    configureControllers(paused, blurPaused);
    if (rippleCtrl && typeof rippleCtrl.setCalmZones === "function") {
      if (ws) wakes.layout++; /* R2：静区扫描含 querySelectorAll＋getBoundingClientRect＋getComputedStyle */
      rippleCtrl.setCalmZones(ws ? measureCalmZones(ws.frame, ws.rect, lastCompRect) : []);
    }
    rimCtrl.syncGeometry(comp);
    if (fxCtrl) fxCtrl.syncGeometry(comp);
    if (ro && typeof ro.observe === "function") {
      try {
        if (ws && ws.frame !== observedFrame) {
          if (observedFrame && typeof ro.unobserve === "function") ro.unobserve(observedFrame);
          observedFrame = ws.frame;
          if (observedFrame) ro.observe(observedFrame);
        }
        var nextComp = comp ? comp.shell : null;
        if (nextComp !== observedComp) {
          if (observedComp && typeof ro.unobserve === "function") ro.unobserve(observedComp);
          observedComp = nextComp;
          if (observedComp) {
            ro.observe(observedComp);
            if (pendingKickUntil > nowMs()) triggerSubmitKick(observedComp);
          }
        }
      } catch (e) { }
    }
    if (ws && ws.root !== observedRoot && typeof window.MutationObserver === "function") {
      try {
        if (wsMo) wsMo.disconnect();
        observedRoot = ws.root;
        if (observedRoot) {
          wsMo = new window.MutationObserver(function () {
            if (disposed || hiddenPaused) return; /* R2：隐藏期不扫 DOM、不排 timer（回前台统一重验） */
            var disconnected = (bgLayer && bgLayer.isConnected === false) ||
              (observedFrame && observedFrame.isConnected === false) ||
              (observedComp && observedComp.isConnected === false);
            /* W2：非断连的子树变化也要求 rim 几何重验（父容器移动／节点重挂）——打脏标合并成一帧处理 */
            if (!disconnected) { markRimBoundsDirty(); return; }
            if (wsSyncTimer !== null) return;
            wsSyncTimer = window.setTimeout(function () { wsSyncTimer = null; if (!disposed) syncScene(true); }, 180);
          });
          wsMo.observe(observedRoot, { childList: true, subtree: true });
        }
      } catch (e) { wsMo = null; }
    }

    if (forceDraw || (!paused && !firstFrameSent)) {
      var drew = renderFrame(0.016, true);
      if (drew && !firstFrameSent) {
        firstFrameSent = true;
        send("firstFrame", { width: lastFrameRect ? lastFrameRect.width : 0, height: lastFrameRect ? lastFrameRect.height : 0 });
        sendStatus("ready");
      }
    }
    /* W2：rAF 休眠判据统一走 effectWantsFrames——静态收敛后停帧，下一次失效事件再唤醒 */
    if (effectWantsFrames()) startLoop();
    else stopLoop();
    return true;
  }

  function renderFrame(dt, force) {
    /* R2（IF-R2.0 §5）：强制 draw 不得越过暂停——隐藏／暂停／挂起下本函数直接拒绝（含 force=true） */
    if (disposed || hiddenPaused || suspended || lastPaused) return false;
    var ok = false;
    var t = nowMs();
    var amb = effectiveAmbient();
    var aiPhase = env && env.ai ? env.ai.phase : "idle";
    /* W2：闲置帧率随策略档折减（level 2 起翻倍以上；level 3 静态由 ambient=0 直接停绘） */
    var idleScale = POLICY_INTERVAL_SCALE[effPolicyLevel] || 1;
    var horizonInterval = ((aiPhase === "generating" || aiPhase === "tool") ? 42 : 33) * idleScale;
    if (horizonCtrl && settings.enableHorizon && !horizonOffloaded() && amb > 0.005 && (force || t - lastHorizonMs >= horizonInterval)) {
      var hDt = force || lastHorizonMs <= 0 ? dt : Math.min(0.08, Math.max(0.004, (t - lastHorizonMs) / 1000));
      lastHorizonMs = t;
      var hDrew = horizonCtrl.draw(hDt);
      if (hDrew) wakes.draw++; /* R2：主线程实际绘制（Worker 代跑不计主线程 draw） */
      ok = hDrew || ok;
    }
    if (rippleCtrl && settings.enableRipple && !rippleOffloaded() && amb > 0.005) {
      var rippleBusy = typeof rippleCtrl.isBusy === "function" && rippleCtrl.isBusy();
      var rippleInterval = (rippleBusy ? 0 : (lastIsHome ? 32 : 66)) * idleScale;
      if (force || t - lastRippleMs >= rippleInterval) {
        var rDt = force || lastRippleMs <= 0 ? dt : Math.min(0.08, Math.max(0.004, (t - lastRippleMs) / 1000));
        lastRippleMs = t;
        var rDrew = rippleCtrl.draw(rDt);
        if (rDrew) wakes.draw++;
        ok = rDrew || ok;
      }
    }
    /* W2（P1）：rim 不再每帧读布局——几何失效由 scroll／transitionrun／mutation／RO 触发
     * markRimBoundsDirty → 合并一帧后统一「读完再写」（resyncRimGeometry）。 */
    if (rimCtrl && settings.enableRim && !fxEnabled() && amb > 0.005) {
      var rimDrew = rimCtrl.draw(dt, force);
      if (rimDrew) wakes.draw++;
      ok = rimDrew || ok;
    }
    /* W4：2.1 光效层（lightFx≠legacy）——同一输入框边、同一失效路径；0 强度／禁用不驱动空循环 */
    if (fxCtrl && fxEnabled() && amb > 0.005) {
      var fxDrew = fxCtrl.draw(dt, force);
      if (fxDrew) wakes.draw++;
      ok = fxDrew || ok;
    }
    if (settings.enablePalette && !ok) ok = true;
    if (ok) framesDrawn++;
    return ok;
  }

  function stopLoop() {
    if (rafId !== null) {
      try { window.cancelAnimationFrame(rafId); } catch (e) { }
      rafId = null;
      res.add("tickers", -1);
    }
  }

  function startLoop() {
    /* W2：启动前即按实际需要判定——静态策略／零预算下不占任何 rAF 动画帧 */
    if (disposed || rafId !== null || suspended || blurPaused || hiddenPaused || !effectWantsFrames()) return;
    if (typeof window.requestAnimationFrame !== "function") return;
    lastTs = nowMs();
    res.add("tickers", 1);
    wakes.scheduled++;
    function tick(ts) {
      if (disposed || suspended || blurPaused || hiddenPaused || lastPaused) { stopLoop(); return; }
      wakes.fired++;
      var dt = Math.min(0.08, Math.max(0.004, ((ts || nowMs()) - lastTs) / 1000));
      lastTs = ts || nowMs();
      renderFrame(dt, false);
      if (effectWantsFrames()) { wakes.scheduled++; rafId = window.requestAnimationFrame(tick); }
      else stopLoop();
    }
    rafId = window.requestAnimationFrame(tick);
  }

  function onPointerMove(e) {
    if (disposed || suspended || hiddenPaused || !e) return;
    if (rimCtrl && settings.enableRim && !fxEnabled()) {
      var active = rimCtrl.updatePointer(e.clientX, e.clientY);
      if (active) startLoop();
    }
    if (fxCtrl && fxEnabled() && typeof fxCtrl.setPointer === "function") {
      if (fxCtrl.setPointer(e.clientX, e.clientY, true) && fxCtrl.needsFrame && fxCtrl.needsFrame()) startLoop();
    }
    if (lastFrameRect && !zuObsidianIsIgnoredPointerTarget(e.target, false)) {
      var lx = e.clientX - lastFrameRect.x;
      var ly = e.clientY - lastFrameRect.y;
      var nx = lastFrameRect.width > 0 ? lx / lastFrameRect.width : 0.5;
      var ny = lastFrameRect.height > 0 ? ly / lastFrameRect.height : 0.92;
      if (horizonCtrl && settings.enableHorizon && typeof horizonCtrl.setPointer === "function") {
        horizonCtrl.setPointer(nx, ny, true);
      }
      if (rippleCtrl && settings.enableRipple && typeof rippleCtrl.setPointer === "function") {
        rippleCtrl.setPointer(nx, ny, true);
      }
      if (rippleCtrl && settings.enableRipple && rippleCtrl.disturbMove(lx, ly, nowMs())) {
        startLoop();
      }
    }
  }

  function pulseHorizon(nx, strength) {
    if (settings.enableHorizon && settings.enableHorizonPulse !== false && horizonCtrl && typeof horizonCtrl.triggerPulse === "function") {
      horizonCtrl.triggerPulse(nx, strength);
    }
  }

  function triggerSubmitKick(compEl) {
    if (disposed) return;
    var el = compEl || observedComp;
    if (!el || typeof el.setAttribute !== "function") return;
    try { el.removeAttribute("data-zu-obs-submit-kick"); } catch (e) { }
    try { void el.offsetWidth; wakes.layout++; } catch (e) { } /* R2：强制布局读计入 */
    try { el.setAttribute("data-zu-obs-submit-kick", "1"); } catch (e) { }
    if (submitKickTimer !== null) { try { window.clearTimeout(submitKickTimer); } catch (e) { } submitKickTimer = null; }
    submitKickTimer = window.setTimeout(function () {
      submitKickTimer = null;
      try { if (el && typeof el.removeAttribute === "function") el.removeAttribute("data-zu-obs-submit-kick"); } catch (e) { }
    }, 440);
  }

  /* W2（03 §3 IME）：compositionstart/update/end 与 input 合并——组合期间不打字波、不触发 submit；
   * 最终一次实际上屏最多一次轻波（armed 单发），取消（空 data）为零；只读光标几何（选区矩形），
   * 读失败退输入区中心；全部监听 passive，绝不 preventDefault／stopPropagation／写 selection／抢焦点。 */
  function inComposerTarget(t) {
    return !!(t && typeof t.closest === "function" && t.closest("[data-composer-layout]"));
  }
  function onCompositionStart(e) {
    if (disposed || suspended || hiddenPaused || !e || !inComposerTarget(e.target)) return;
    composing = true;
    imeCommitArmed = false;
  }
  function onCompositionUpdate(e) {
    if (disposed || suspended || hiddenPaused || !e || !inComposerTarget(e.target)) return;
    composing = true;
  }
  function onCompositionEnd(e) {
    if (disposed || suspended || hiddenPaused || !e || !inComposerTarget(e.target)) return;
    composing = false;
    var text = typeof e.data === "string" ? e.data : "";
    if (!text) { imeCommitArmed = false; return; }   /* 取消／清空：零波 */
    imeCommitArmed = true;
    if (imeCommitTimer !== null) { try { window.clearTimeout(imeCommitTimer); } catch (er) { } }
    imeCommitTimer = window.setTimeout(function () { imeCommitTimer = null; imeCommitArmed = false; }, 350);
  }
  function onComposerInput(e) {
    if (disposed || suspended || hiddenPaused || !e || !inComposerTarget(e.target)) return;
    if (!imeCommitArmed) return;   /* 合并：仅 IME 上屏后的首个 input 触发；普通键入走 keydown 打字波 */
    imeCommitArmed = false;
    if (imeCommitTimer !== null) { try { window.clearTimeout(imeCommitTimer); } catch (er) { } imeCommitTimer = null; }
    fireCommitRipple(e.target);
  }
  function caretLightOrigin(targetEl) {
    var cx = null, cy = null;
    try {
      var sel = typeof window.getSelection === "function" ? window.getSelection() : null;
      if (sel && typeof sel.rangeCount === "number" && sel.rangeCount > 0 && typeof sel.getRangeAt === "function") {
        var rng = sel.getRangeAt(0);
        var b = rng && typeof rng.getBoundingClientRect === "function" ? rng.getBoundingClientRect() : null;
        if (b && b.right > 0 && b.bottom > 0) { cx = b.right; cy = b.top + b.height * 0.5; }
      }
    } catch (e) { cx = null; }
    if (cx === null && targetEl && typeof targetEl.getBoundingClientRect === "function") {
      try {
        var rb = targetEl.getBoundingClientRect();
        wakes.layout++; /* R2：光标几何兜底读一次布局 */
        if (rb && rb.width > 0 && rb.height > 0) { cx = rb.left + rb.width * 0.5; cy = rb.top + rb.height * 0.85; }
      } catch (e2) { cx = null; }
    }
    if (cx === null || !lastFrameRect || !(lastFrameRect.width > 0) || !(lastFrameRect.height > 0)) {
      var ny = 0.86;
      if (lastCompRect && lastFrameRect && lastFrameRect.height > 0) {
        ny = Math.max(0, Math.min(1, (lastCompRect.y + lastCompRect.height * 0.5 - lastFrameRect.y) / lastFrameRect.height));
      }
      return { nx: 0.5, ny: ny };
    }
    return {
      nx: Math.max(0, Math.min(1, (cx - lastFrameRect.x) / lastFrameRect.width)),
      ny: Math.max(0, Math.min(1, (cy - lastFrameRect.y) / lastFrameRect.height))
    };
  }
  function fireCommitRipple(targetEl) {
    if (disposed || !rippleCtrl || !settings.enableRipple || settings.enableTypingRipple === false) return;
    var o = caretLightOrigin(targetEl);
    if (typeof rippleCtrl.triggerKeyRipple === "function") rippleCtrl.triggerKeyRipple(o.nx, o.ny, nowMs());
    if (effectWantsFrames()) startLoop();
  }

  function emitLiftoffBurst(compEl) {
    if (settings.enableSubmitKick !== false) {
      pendingKickUntil = nowMs() + 420;
      triggerSubmitKick(compEl);
    }
    if (rimCtrl && settings.enableRim && !fxEnabled() && typeof rimCtrl.triggerSubmitFlash === "function") {
      rimCtrl.triggerSubmitFlash();
    }
    applySemanticState("running");
    if (!rippleCtrl || !settings.enableRipple || !lastFrameRect || typeof rippleCtrl.triggerLiftoffBurst !== "function") {
      startLoop();
      return;
    }
    var cx = lastCompRect ? (lastCompRect.x + lastCompRect.width * 0.5 - lastFrameRect.x) / Math.max(1, lastFrameRect.width) : 0.5;
    var cy = lastCompRect ? (lastCompRect.y + lastCompRect.height * 0.45 - lastFrameRect.y) / Math.max(1, lastFrameRect.height) : 0.68;
    rippleCtrl.triggerLiftoffBurst(cx, cy);
    pulseHorizon(cx, 1.35);
    startLoop();
  }

  function onPointerDown(e) {
    if (disposed || suspended || hiddenPaused || !e) return;
    var t = e.target;
    if (t && typeof t.closest === "function") {
      var sendBtn = t.closest('[data-testid="v4-composer-send"]');
      if (sendBtn && !sendBtn.disabled) {
        emitLiftoffBurst(sendBtn.closest("[data-composer-layout]"));
        return;
      }
    }
    if (rippleCtrl && settings.enableRipple && lastFrameRect && !zuObsidianIsIgnoredPointerTarget(t, true)) {
      var lx = e.clientX - lastFrameRect.x;
      var ly = e.clientY - lastFrameRect.y;
      rippleCtrl.disturb(lx, ly, 1.0, true);
      pulseHorizon(lastFrameRect.width > 0 ? lx / lastFrameRect.width : 0.5, 0.82);
      startLoop();
    }
  }

  function onKeyDown(e) {
    /* 组合输入期间（isComposing／keyCode 229／composition 标志）一律忽略：候选确认的 Enter
     * 不触发 submitPulse，打字波也不与 IME 上屏波叠加（03 §3）。 */
    if (disposed || suspended || hiddenPaused || !e || e.isComposing || e.keyCode === 229 || composing) return;
    var compEl = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-composer-layout]") : null;
    if (!compEl) return;
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (typeof document !== "undefined" && typeof document.querySelector === "function" &&
          document.querySelector('[data-radix-popper-content-wrapper] [role="listbox"],[data-radix-popper-content-wrapper] [role="menu"]')) {
        return;
      }
      var sendEl = typeof compEl.querySelector === "function" ? compEl.querySelector('[data-testid="v4-composer-send"]') : null;
      if (sendEl && sendEl.disabled) return;
      emitLiftoffBurst(compEl);
      return;
    }
    if (settings.enableTypingRipple !== false && settings.enableRipple && !e.metaKey && !e.ctrlKey && !e.altKey) {
      var k = String(e.key || "");
      if (k.length === 1 || k === "Backspace") {
        if (rippleCtrl && typeof rippleCtrl.triggerKeyRipple === "function" && lastFrameRect) {
          var baseL = lastCompRect ? (lastCompRect.x - lastFrameRect.x) / Math.max(1, lastFrameRect.width) : 0.25;
          var spanW = lastCompRect ? lastCompRect.width / Math.max(1, lastFrameRect.width) : 0.5;
          var nx = baseL + spanW * (0.12 + Math.random() * 0.76);
          var ny = lastCompRect ? (lastCompRect.y + lastCompRect.height * 0.85 - lastFrameRect.y) / Math.max(1, lastFrameRect.height) : 0.86;
          rippleCtrl.triggerKeyRipple(nx, ny, nowMs());
        }
      }
    }
  }

  function onPointerLeave() {
    if (rimCtrl) rimCtrl.clearPointer();
    if (fxCtrl && typeof fxCtrl.clearPointer === "function") fxCtrl.clearPointer();
    if (horizonCtrl && typeof horizonCtrl.setPointer === "function") horizonCtrl.setPointer(0.5, 0.92, false);
    if (rippleCtrl && typeof rippleCtrl.setPointer === "function") rippleCtrl.setPointer(0.5, 0.92, false);
  }

  function onVisibilityChange() {
    if (disposed) return;
    /* R2（IF-R2.0 §5）：隐藏→enterHidden（第一句原子标记＋换代际后硬停）；恢复→resumeFromHidden */
    var hiddenNow = false;
    try { hiddenNow = typeof document !== "undefined" && document.visibilityState === "hidden"; } catch (e) { hiddenNow = false; }
    if (hiddenNow) { enterHidden(); return; }
    if (hiddenPaused) { resumeFromHidden(); return; }
    syncScene(false);
  }

  function onWindowBlur() {
    if (disposed) return;
    /* R2：隐藏中的 blur 只走硬停通道，软暂停不得顶替（softPaused 语义仅限可见失焦） */
    var hiddenNow = false;
    try { hiddenNow = typeof document !== "undefined" && document.visibilityState === "hidden"; } catch (e) { hiddenNow = false; }
    if (hiddenNow) { if (!hiddenPaused) enterHidden(); return; }
    blurPaused = true;
    stopLoop();
    if (rimCtrl) rimCtrl.clearPointer();
    if (horizonCtrl) horizonCtrl.configure({ softPaused: true });
    if (rippleCtrl) rippleCtrl.configure({ softPaused: true });
  }

  function onWindowFocus() {
    if (disposed) return;
    blurPaused = false;
    applySemanticState("focus-fade");
    syncScene(true);
  }

  function onResize() {
    if (disposed) return;
    syncScene(true);
  }

  function onDocScroll() { markRimBoundsDirty(); }
  function onDocTransitionRun() { markRimBoundsDirty(); }

  function bindListeners() {
    if (listenersBound || typeof document === "undefined" || typeof window === "undefined") return;
    listenersBound = true;
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });
    document.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
    document.addEventListener("compositionstart", onCompositionStart, { passive: true });
    document.addEventListener("compositionupdate", onCompositionUpdate, { passive: true });
    document.addEventListener("compositionend", onCompositionEnd, { passive: true });
    document.addEventListener("input", onComposerInput, { passive: true });
    /* 纯位移失效源：scroll 不冒泡但 capture 可达；transitionrun 覆盖过渡引起的位移 */
    document.addEventListener("scroll", onDocScroll, { capture: true, passive: true });
    document.addEventListener("transitionrun", onDocTransitionRun, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
    res.add("listeners", 14);
    if (typeof window.ResizeObserver === "function") {
      try {
        ro = new window.ResizeObserver(function () { if (!disposed) syncScene(true); });
        if (document.documentElement) ro.observe(document.documentElement);
      } catch (e) { ro = null; }
    }
    if (typeof window.MutationObserver === "function" && document.documentElement) {
      try {
        mo = new window.MutationObserver(function () {
          if (disposed || hiddenPaused || syncTimer !== null) return; /* R2：隐藏期不排 timer */
          syncTimer = window.setTimeout(function () { syncTimer = null; if (!disposed) syncScene(false); }, 180);
        });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-zu-frostrink-frozen"] });
      } catch (e) { mo = null; }
    }
    /* 真机回修（W5-A07-03 缺陷 B）：遮挡面的出现／撤走不再依赖输入类事件碰巧落在遮挡窗口——
     * 全文档 childList+subtree 预筛观察：只有新增／删除节点命中遮挡选择器才排一次门控重验
     * （沿用 180ms 节流，与 attributes 观察共用 syncTimer）；预筛只做选择器匹配不读布局，
     * 未命中的 DOM 变更零后续工作；稳态零常驻定时器（timer 仅命中后排一次）。 */
    if (coverMo === null && typeof window.MutationObserver === "function") {
      var coverRoot = document.body || document.documentElement;
      if (coverRoot) {
        try {
          coverMo = new window.MutationObserver(function (muts) {
            if (disposed || hiddenPaused) return; /* R2：隐藏期不扫 DOM、不排 timer */
            for (var mi = 0; mi < muts.length; mi++) {
              var m = muts[mi];
              if (!m) continue;
              if (zuObsidianCoverHit(m.addedNodes) || zuObsidianCoverHit(m.removedNodes)) {
                if (syncTimer === null && typeof window.setTimeout === "function") {
                  syncTimer = window.setTimeout(function () { syncTimer = null; if (!disposed) syncScene(false); }, 180);
                }
                break;
              }
            }
          });
          coverMo.observe(coverRoot, { childList: true, subtree: true });
        } catch (e) { coverMo = null; }
      }
    }
  }

  function unbindListeners() {
    if (!listenersBound) return;
    listenersBound = false;
    try { document.removeEventListener("pointermove", onPointerMove); } catch (e) { }
    try { document.removeEventListener("pointerdown", onPointerDown, true); } catch (e) { }
    try { document.removeEventListener("pointerleave", onPointerLeave); } catch (e) { }
    try { document.removeEventListener("keydown", onKeyDown, true); } catch (e) { }
    try { document.removeEventListener("compositionstart", onCompositionStart); } catch (e) { }
    try { document.removeEventListener("compositionupdate", onCompositionUpdate); } catch (e) { }
    try { document.removeEventListener("compositionend", onCompositionEnd); } catch (e) { }
    try { document.removeEventListener("input", onComposerInput); } catch (e) { }
    try { document.removeEventListener("scroll", onDocScroll, true); } catch (e) { }
    try { document.removeEventListener("transitionrun", onDocTransitionRun, true); } catch (e) { }
    try { document.removeEventListener("visibilitychange", onVisibilityChange); } catch (e) { }
    try { window.removeEventListener("resize", onResize); } catch (e) { }
    try { window.removeEventListener("blur", onWindowBlur); } catch (e) { }
    try { window.removeEventListener("focus", onWindowFocus); } catch (e) { }
    res.add("listeners", -14);
    if (ro) { try { ro.disconnect(); } catch (e) { } ro = null; }
    observedComp = null; observedFrame = null;
    if (mo) { try { mo.disconnect(); } catch (e) { } mo = null; }
    if (coverMo) { try { coverMo.disconnect(); } catch (e) { } coverMo = null; }
    if (wsMo) { try { wsMo.disconnect(); } catch (e) { } wsMo = null; }
    observedRoot = null;
    rimResyncPending = false;
    if (rimResyncRaf !== null) { try { window.cancelAnimationFrame(rimResyncRaf); } catch (e) { } rimResyncRaf = null; }
    if (rimResyncTimer !== null) { try { window.clearTimeout(rimResyncTimer); } catch (e) { } rimResyncTimer = null; }
    if (syncTimer !== null) { try { window.clearTimeout(syncTimer); } catch (e) { } syncTimer = null; }
    if (wsSyncTimer !== null) { try { window.clearTimeout(wsSyncTimer); } catch (e) { } wsSyncTimer = null; }
    if (submitKickTimer !== null) { try { window.clearTimeout(submitKickTimer); } catch (e) { } submitKickTimer = null; }
    if (imeCommitTimer !== null) { try { window.clearTimeout(imeCommitTimer); } catch (e) { } imeCommitTimer = null; }
    if (policyStepTimer !== null) { try { window.clearTimeout(policyStepTimer); } catch (e) { } policyStepTimer = null; }
    if (previewTimer !== null) { try { window.clearTimeout(previewTimer); } catch (e) { } previewTimer = null; }
  }

  function diag() {
    var hInfo = horizonCtrl && typeof horizonCtrl.info === "function" ? horizonCtrl.info() : null;
    var rInfo = rippleCtrl && typeof rippleCtrl.info === "function" ? rippleCtrl.info() : null;
    /* R2（IF-R2.0 §4a）：本实例主世界累计行＋两 Worker 槽（控制器 info().workerCt 现算合并；
     * 按实例闭包持有，不用全局单例；无 Worker 时槽为零值——无活动即无计数，不伪造）。 */
    function workerSlot(info) {
      var ct = info && info.workerCt ? info.workerCt : null;
      return {
        scheduled: ct ? ct.scheduled : 0,
        fired: ct ? ct.fired : 0,
        draw: ct ? ct.draw : 0,
        layout: ct ? ct.layout : 0,
        workerTicks: ct ? ct.workerTicks : 0,
        audio: ct ? ct.audio : 0,
        ipc: ct ? ct.ipc : 0,
        lastPauseAckMs: info && typeof info.lastPauseAckMs === "number" ? info.lastPauseAckMs : null,
        pauseTimedOut: !!(info && info.pauseTimedOut),
        /* FIXOBS（R2 W3 回归 R4）：暂停窗口内已收未并的 Worker 尾账 ticks（诊断字段，不入 wakes 行） */
        pauseTrailTicks: info && typeof info.pauseTrailTicks === "number" ? info.pauseTrailTicks : 0
      };
    }
    var hzSlot = workerSlot(hInfo), rpSlot = workerSlot(rInfo);
    var wakesRow = {
      scheduled: wakes.scheduled,
      fired: wakes.fired,
      draw: wakes.draw,
      layout: wakes.layout,
      workerTicks: hzSlot.workerTicks + rpSlot.workerTicks,
      audio: wakes.audio,
      ipc: wakes.ipc
    };
    var out = {
      id: "obsidian",
      themeId: "obsidian",
      instance: instanceId,
      version: version,
      mode: mode,
      t: Date.now(),
      trial: trial,
      phase: phase,
      disposed: disposed,
      suspended: suspended,
      blurPaused: blurPaused,
      palette: activePalette,
      appearance: lastAppearance,
      isHome: lastIsHome,
      frames: framesDrawn,
      semantic: hInfo && hInfo.semantic ? hInfo.semantic : "idle",
      linkPhase: linkPhase,
      policyLevel: effPolicyLevel,
      policyReason: policyReason,
      effAmbient: Math.round(effectiveAmbient() * 1000) / 1000,
      lightFx: settings.lightFx,
      weatherLight: weatherLight,
      preview: semanticPreviewActive(),
      previewState: semanticPreviewActive() ? previewName : null,
      horizon: hInfo,
      ripple: rInfo,
      rim: rimCtrl ? rimCtrl.info() : null,
      resources: res.all(),
      unknownMessages: unknownMessages,
      /* R2（IF-R2.0 §4a）：唤醒计量行（隐藏硬停状态经 wakesWorkers 槽的 ack/超时字段观察；
       * 行有界契约 ≤32 键，不另加状态键） */
      wakes: wakesRow,
      wakesWorkers: { horizonWorker: hzSlot, rippleWorker: rpSlot }
    };
    if (lastEvent) out.lastEvent = { kind: lastEvent.kind, seq: lastEvent.seq, t: lastEvent.t };
    return out;
  }

  /* IF-v1 v1.0.1 §3.1：实例键登记值优先是函数，读取时现算（资源页签靠相邻两拍 frames／t 前进差分，
   * 静态数据行会让 frames 永不前进）。与 themeId 键共用同一个 diag 函数，返回对象已补
   * themeId／t（instance／version／mode 原有）五要素；row 为有界纯数据（可含 lastEvent）。 */
  function zeroDiagSnapshot() {
    return { instance: instanceId, themeId: "obsidian", disposed: true, phase: "disposed", instances: 0, tickers: 0, listeners: 0, textures: 0, canvases: 0, audioContexts: 0 };
  }

  function publishDiag() {
    try {
      if (typeof window !== "undefined") {
        diag.__zuInstance = instanceId;
        if (!window.__raxThemeDiags || typeof window.__raxThemeDiags !== "object") {
          window.__raxThemeDiags = Object.create(null);
        }
        window.__raxThemeDiags.obsidian = diag;
        window.__raxThemeDiags[instanceId] = diag;
        ZU_OBSIDIAN_INSTANCE_DIAGS[instanceId] = diag;
        window.__raxThemeDiag = diag;
      }
    } catch (e) { }
  }

  function mount(msg) {
    if (disposed) return;
    generation = Number(msg.generation) || generation;
    mode = msg.mode === "trial" ? "trial" : "live";
    trial = mode === "trial";
    var booted = msg.settings ? contract.repair(msg.settings) : null;
    if (booted) settings = JSON.parse(JSON.stringify(booted));
    if (msg.runtime) runtime = Object.assign({ quality: "adaptive" }, msg.runtime);
    if (msg.env) env = Object.assign(env, msg.env);
    hostLayer = byRef(msg.layer, "data-zu-theme-instance") || byRef(msg.host, "data-zu-theme-host");
    if (hostLayer && typeof hostLayer.setAttribute === "function") hostLayer.setAttribute("data-zu-theme-obsidian", "1");
    publishDiag();
    bindListeners();
    if (!syncScene(true)) {
      /* Retry once if DOM shell settles shortly after mount */
      sendStatus("ready");
      if (!firstFrameSent) {
        firstFrameSent = true;
        applyPaletteCss();
        send("firstFrame", { width: 0, height: 0 });
      }
    }
  }

  function applySettings(nextSettings, nextRuntime, skipRefresh) {
    var repaired = nextSettings ? contract.repair(nextSettings) : null;
    if (repaired) {
      settings = JSON.parse(JSON.stringify(repaired));
    }
    if (nextRuntime) runtime = Object.assign({ quality: "adaptive" }, nextRuntime);
    syncScene(true);
    if (ui && !skipRefresh) ui.refresh({ settings: settings, runtime: runtime });
  }

  function openUi(msg) {
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return;
    if (ui && uiSlot !== slot) { try { ui.close(); } catch (e) { } ui = null; }
    uiSlot = slot;
    if (!ui && typeof zuObsidianCreateSettingsUi === "function") {
      ui = zuObsidianCreateSettingsUi({
        slot: slot,
        post: function (type, payload) { send(type, payload); },
        contract: contract,
        L: L || function (zh) { return zh; },
        status: function () { return diag(); },
        onPreview: function (nextSettings, nextRuntime) { applySettings(nextSettings, nextRuntime, true); },
        /* W4（06 任务反馈）：手动预览——设置页「预览」按钮模拟状态，只走同一渲染通路并打
         * preview:true 诊断标记；真实遥测到达即清（applyEventKind／env 不经此入口）。 */
        onPreviewState: function (name) {
          if (name === null || name === undefined) clearSemanticPreview();
          else setSemanticPreview(name);
        }
      });
    }
    if (ui) ui.open({ settings: settings, runtime: runtime, stats: msg.stats || null });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopLoop();
    unbindListeners();
    if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (rimCtrl) { try { rimCtrl.dispose(); } catch (e) { } rimCtrl = null; }
    if (fxCtrl) { try { fxCtrl.dispose(); } catch (e) { } fxCtrl = null; }
    if (horizonCtrl) { try { horizonCtrl.dispose(); } catch (e) { } horizonCtrl = null; }
    if (rippleCtrl) { try { rippleCtrl.dispose(); } catch (e) { } rippleCtrl = null; }
    if (previewTimer !== null) { try { window.clearTimeout(previewTimer); } catch (e) { } previewTimer = null; }
    if (bgLayer && typeof bgLayer.remove === "function") bgLayer.remove();
    bgLayer = null;
    lastFrameEl = null;
    clearPaletteCss();
    if (hostLayer && typeof hostLayer.setAttribute === "function") {
      hostLayer.setAttribute("data-zu-theme-released", "1");
    }
    hostLayer = null;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      try { window.removeEventListener("message", onMessage); res.add("listeners", -1); } catch (e) { }
    }
    try {
      if (typeof window !== "undefined" && window.__raxThemeDiags && typeof window.__raxThemeDiags === "object") {
        delete ZU_OBSIDIAN_INSTANCE_DIAGS[instanceId];
        if (window.__raxThemeDiags[instanceId] && typeof window.__raxThemeDiags[instanceId] === "function" &&
            window.__raxThemeDiags[instanceId].__zuInstance === instanceId) delete window.__raxThemeDiags[instanceId];
        /* N3（A10 r2）：themeId 键是同包共用锚——先让渡给同包仍在运行的实例（任一剩余），
         * 没有剩余才删。旧写法无条件删自己的 themeId 键，live＋trial 双实例、trial 先销毁时旧消费者失锚。 */
        if (window.__raxThemeDiags.obsidian === diag) {
          var pkgHeir = null;
          for (var pk in ZU_OBSIDIAN_INSTANCE_DIAGS) {
            if (Object.prototype.hasOwnProperty.call(ZU_OBSIDIAN_INSTANCE_DIAGS, pk)) { pkgHeir = ZU_OBSIDIAN_INSTANCE_DIAGS[pk]; break; }
          }
          if (pkgHeir) window.__raxThemeDiags.obsidian = pkgHeir;
          else delete window.__raxThemeDiags.obsidian;
        }
        /* 单入口让渡（IF-v1 §3.1）：单入口仍指向自己时，让给仍在运行的其它实例——优先同包剩余实例，
         * 否则实例键／其它包 themeId 键上登记的诊断函数（v1.0.1）取最后一个；没有则留一个返回零资源
         * 快照的函数（dispose 后 instances=0、资源桶全零，既有契约）。 */
        if (window.__raxThemeDiag === diag) {
          var heir = null;
          for (var rk in ZU_OBSIDIAN_INSTANCE_DIAGS) {
            if (Object.prototype.hasOwnProperty.call(ZU_OBSIDIAN_INSTANCE_DIAGS, rk)) { heir = ZU_OBSIDIAN_INSTANCE_DIAGS[rk]; break; }
          }
          if (!heir) {
            var ks = Object.keys(window.__raxThemeDiags);
            for (var k = 0; k < ks.length; k++) {
              if (ks[k] === instanceId || ks[k] === "obsidian") continue;
              var val = window.__raxThemeDiags[ks[k]];
              if (typeof val === "function") heir = val;
            }
          }
          window.__raxThemeDiag = heir || zeroDiagSnapshot;
        }
      }
    } catch (e) { }
  }

  function onMessage(ev) {
    if (!ev || typeof ev !== "object") return;
    receive(ev.data);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    try { window.addEventListener("message", onMessage); res.add("listeners", 1); } catch (e) { }
  }

  /* IF-v1 §2.4 包侧义务：信封键集恰好（__raxTheme/dir/instance/type 之外只允许 version/generation/seq/kind）、
   * version===1、generation 等于 boot 代际、seq 安全整数且严格单调递增、kind 在白名单内。
   * 旧 Core 遇新包安全：事件是新 type，旧包落 default 计数。 */
  function validEventFrame(msg) {
    var keys = Object.keys(msg), i;
    if (keys.length !== 8) return false;
    for (i = 0; i < keys.length; i++) { if (!EVENT_KEYS[keys[i]]) return false; }
    if (msg.version !== 1 || msg.generation !== generation) return false;
    if (typeof msg.seq !== "number" || !Number.isSafeInteger(msg.seq)) return false;
    if (lastEventSeq !== null && msg.seq <= lastEventSeq) return false;
    return EVENT_KINDS.indexOf(msg.kind) >= 0;
  }

  function receive(msg) {
    if (disposed || !msg || typeof msg !== "object" || msg.__raxTheme !== nonce || msg.dir !== "host") return;
    if (msg.instance !== instanceId) return;
    switch (msg.type) {
      case "hello":
        /* IF-v1 §2.1 + IF-v1.1 A + IF-v2 §I：caps 声明本包真实消费的能力协议版本（Core 逐键判定，
         * 旧 Core 忽略多余键；weather 为 W4 消费端能力——光边色调随 weatherSummary.light 响应）。 */
        send("ready", { hostApi: 1, version: version, themeId: "obsidian", caps: { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 } });
        break;
      case "mount":
        mount(msg);
        break;
      case "env":
        /* IF-v1 §2.3：env 载荷平铺在信封上（busy／mobile／panelOpen／ai?），不嵌在 msg.env 下——
         * 1.0.7 一直读 msg.env（恒 undefined），Core 的忙闲／遮挡／ai 从未送达包内（主代理 W1 集成复验发现）。
         * W2 S3：相位回 idle 不再触发庆祝——取消（completedInterrupted）不产 success；完成/失败
         * 庆祝一律由离散 event（success／error）驱动，见 applyEventKind。 */
        {
          if (typeof msg.busy === "boolean") env.busy = msg.busy;
          if (typeof msg.mobile === "boolean") env.mobile = msg.mobile;
          if (typeof msg.panelOpen === "boolean") env.panelOpen = msg.panelOpen;
          env.ai = msg.ai && typeof msg.ai === "object" && typeof msg.ai.phase === "string" ? msg.ai : null;
        }
        syncScene(false);
        break;
      case "invalidate":
        syncScene(true);
        break;
      case "promote":
        mode = "live";
        trial = false;
        sendStatus("ready", "promoted");
        break;
      case "settings":
        applySettings(msg.settings, msg.runtime);
        break;
      case "suspend":
        suspended = true;
        stopLoop();
        configureControllers(true);
        break;
      case "resume":
        suspended = false;
        syncScene(true);
        break;
      case "ui":
        if (msg.open === false) {
          clearSemanticPreview(); /* 取消／关闭清理预览（06：恢复原状与原焦点由 UI 层同步做） */
          if (ui) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
        } else {
          openUi(msg);
        }
        break;
      case "statsView":
        if (ui && typeof ui.setStats === "function") ui.setStats(msg.stats || null);
        break;
      case "event":
        /* disposed 后 receive 顶部已拒收；初始化不重播（无事件账回放）。
         * W2 S3：合法事件更新 lastEvent 闭包账并驱动语义状态光（success 庆祝／error 短红＋抑制窗／
         * inputPulse·submitPulse 输入局部亮）；retry 只入账。 */
        if (!validEventFrame(msg)) { unknownMessages++; break; }
        lastEventSeq = msg.seq;
        lastEvent = { kind: msg.kind, seq: msg.seq, t: Date.now() };
        applyEventKind(msg.kind);
        break;
      case "link":
        /* IF-v1.1 B（W2）＋IF-v2 I（W4）：rinkPhase（source=frostrink，10 键）与 weatherSummary
         * （source=snowtale，12 键）各按来源验帧与单调 seq；旧代／重复／乱序／多余键丢弃并入
         * unknownMessages 同款计数；晚加入取 Core 回放的当前快照。 */
        if (msg.kind === "weatherSummary") {
          if (!validWeatherFrame(msg)) { unknownMessages++; break; }
          lastWeatherSeq = msg.seq;
          applyWeatherLight(msg.light);
          break;
        }
        if (!validLinkFrame(msg)) { unknownMessages++; break; }
        lastLinkSeq = msg.seq;
        applyLinkPhase(msg.phase);
        break;
      case "policy":
        /* IF-v1.1 C（W2）：policy 仲裁——包内 min(用户上限, 策略上限, 本地安全上限)，一次只改一级，
         * 先减环境装饰再减闲置帧率；static 只按失效重绘。降级档位与原因写进诊断行供面板显示。 */
        if (!validPolicyFrame(msg)) { unknownMessages++; break; }
        lastPolicySeq = msg.seq;
        onPolicyFrame(msg);
        break;
      case "dispose":
        dispose();
        break;
      default:
        unknownMessages++;
        break;
    }
  }

  return {
    handle: receive,
    receive: receive,
    dispose: dispose,
    status: diag
  };
}
