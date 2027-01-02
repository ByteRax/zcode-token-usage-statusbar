function zuThemeRecovery(win, eligible, retry) {
  var limited = false, attempted = false, timer = null, epoch = 0, stableSince = null, recoveredAt = null;
  var STABLE_MS = 30000;   /* 恢复探测要的「宿主安静」时长；也是恢复后再次降级仍肯再试一次所需的稳定动画时长 */
  function park() {
    epoch++; stableSince = null;
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  }
  function resume() {
    if (!limited || attempted || timer !== null || !eligible()) return;
    var ticket = ++epoch;
    stableSince = win.performance.now();
    function probe() {
      if (ticket !== epoch) return;
      timer = null;
      if (!eligible()) { park(); return; }
      var remaining = STABLE_MS - (win.performance.now() - stableSince);
      if (remaining > 0) { timer = win.setTimeout(probe, remaining); return; }
      attempted = true; limited = false; recoveredAt = win.performance.now(); retry();
    }
    timer = win.setTimeout(probe, STABLE_MS);
  }
  function degrade() {
    /* SnowFX 5.2 R4.2（P1-02）：恢复过一次之后再降级——恢复出来的动画态如果已经稳定跑满一个稳定窗，说明上一次恢复是成功的、
       这次慢帧是新的一次事件，再给一次恢复机会；恢复后不到一个稳定窗又降级＝这台机器现在就是画不动，保持静态（防震荡）。
       旧写法 attempted 一旦置位就 latch 到监看重建，第二次慢帧之后整个会话静态到底。每个周期至少「稳定窗静态＋稳定窗动画」，
       重建频率有界（与第一次恢复同一个界）。 */
    if (attempted && recoveredAt !== null && win.performance.now() - recoveredAt >= STABLE_MS) attempted = false;
    limited = true; park(); resume();
  }
  function reset() { park(); limited = false; attempted = false; recoveredAt = null; }
  return { park: park, resume: resume, degrade: degrade, reset: reset, limited: function () { return limited; } };
}

/* Pack-side session for one mounted instance (spec §9.2). Config arrives through bridge
 * messages (mount/settings), host facts through env { busy, mobile, panelOpen } plus the
 * SnowFX 4.1 optional ai snapshot, discrete scene events through type "event" (pushEvent,
 * only the latest one is kept for takeEvent), and the foreground-slot yield through
 * suspend/resume; there is no plugin closure, no client and no PC4 lease here. The layer
 * element is built by Core and handed in via mount. */
function zuThemeConnectDocument(opts) {
  var doc = opts.document, win = opts.window, generation = opts.generation, post = opts.post;
  var contract = zuSnowSettingsContract();
  var closed = false, revision = 0, notifyListener = null;
  var env = { busy: opts.env && opts.env.busy !== undefined ? opts.env.busy !== false : true,
    mobile: !!(opts.env && opts.env.mobile), panelOpen: !!(opts.env && opts.env.panelOpen),
    /* SnowFX 4.1：ai 快照（Core 能力确认后随 env 到；缺省 null＝中性——模拟层按无联动处理）。 */
    ai: null };
  var settings = opts.settings ? JSON.parse(JSON.stringify(opts.settings)) : contract.defaults();
  var runtime = opts.runtime ? { quality: opts.runtime.quality } : { quality: "adaptive" };
  var providedLayer = opts.layer || null;
  var layer = null, invalidation = null, activeWatch = null, verifiedHost = null, lastBudget = null;
  var firstFrameSeen = false;
  function current(value) { return !closed && value === generation; }
  function docSnapshot() {
    return { revision: revision, activeThemeId: "snowtale", settings: JSON.parse(JSON.stringify(settings)),
      runtime: JSON.parse(JSON.stringify(runtime)) };
  }
  /* 首帧前任何实例都忽略遮挡，只为出首帧：插件自己的设置面板也在网关的遮挡清单里，不忽略则「在面板里
   * 点应用」永远等不到首帧、试用超时失败（T02「首帧成功后仅提交一次」的主路径）。实载实例同理：回滚后
   * Core 直接按 live 重新载入上一个版本，而回滚就是在面板里点的——不忽略则它永远等不到首帧，Core 停在
   * loading，雪景要等用户关掉面板才回来（2026-12-17 隔离宿主 #30）。Core 在首帧前一直隐藏图层（试用与
   * 实载都是），这一帧用户看不见；首帧后恢复读遮挡——面板未关时下一拍即挂起。试用实例转正前（Core 发
   * promote 前）继续忽略，隐藏图层里不停帧。 */
  function readGate() {
    if (!current(generation)) return { verified: false };
    var observation = zuThemeReadWorkspaceGate(doc, win, env.mobile === true, env.busy);
    if (observation.verified) {
      observation.scope = settings.scope;
      if (!firstFrameSeen || (typeof opts.inTrial === "function" && opts.inTrial() === true)) { observation.covered = false; observation.modal = false; }
    }
    return observation;
  }
  var reader = (function () {
    var raw = zuThemeCreateHostReader({ document: doc, window: win, readGate: readGate });
    var wakes = opts.wakes || null;   /* IF-R2.0 §4a：一次全量宿主重读＝一次强制布局读写（getComputedStyle 批） */
    return { read: function () { if (wakes) wakes.layout++; return raw.read(); },
      isCurrent: function (snapshot, value) { return raw.isCurrent(snapshot, value); },
      invalidate: function () { return raw.invalidate(); } };
  })();
  var recovery = zuThemeRecovery(win, function () {
    return current(generation) && !!activeWatch && !!verifiedHost &&
      doc.visibilityState === "visible" && reader.isCurrent(verifiedHost);
  }, function () { activeWatch.invalidate("budget_probe", false); });
  /* Raw increments only: the debounce, admission and flush discipline live in Core
   * (05-theme-stats.js, spec §3.4). */
  var statistics = {
    record: function (metric) {
      if (closed || typeof post !== "function") return;
      var delta = {}; delta[metric] = 1;
      post("stats", { delta: delta });   /* post 与桥同型：(type, payload)，信封由桥端点统一加 */
    },
    flush: function () { }
  };
  var snow = zuThemeSnowProvider({ document: doc, window: win, rng: Math.random,
    statistics: statistics, res: opts.res || null, wakes: opts.wakes || null, wakesBackends: opts.wakesBackends || null,
    onBudget: function (budget) { if (budget.frames > 0) lastBudget = budget; },
    onFault: function (reason) { if (reason === "budget_long_frame") recovery.degrade(); },
    get root() { return layer; }, now: function () { return win.performance.now(); }, isCurrent: current,
    enableInteraction: true, snowballLabel: L("生成雪球，按左右方向键滚动", "Create a snowball, then roll with left or right arrow"),
    stackLabel: L("按 Shift+Enter 将三个大小不同的雪球堆成雪人", "Press Shift+Enter to stack three different-sized snowballs"),
    sceneLabels: { toggle: L("雪景操作", "Scene actions"), snowman: L("堆个雪人", "Build a snowman"), blizzard: L("暴雪爆发", "Blizzard burst"),
        "tree-add": L("加树", "Add tree"), "tree-clear": L("清除树", "Clear trees"),
        plow: L("立即铲雪", "Clear snow now"), sleigh: L("放飞雪橇", "Release sleigh"), reset: L("重置场景", "Reset scene"),
        /* SnowFX 4.1 · F3：三项玩法入口（缺标签即不出现——兼容门） */
        meteor: L("召唤流星", "Summon meteor"), snowball: L("发雪球", "Launch snowball"), cannon: L("瞄准炮", "Aim cannon") },
    subscribeAi: function (fn) { aiSink = typeof fn === "function" ? fn : null; return function () { if (aiSink === fn) aiSink = null; }; },
    subscribeInteractionInvalidation: function (callback) {
      if (invalidation) throw new Error("duplicate interaction owner");
      invalidation = callback;
      return function () { if (invalidation === callback) invalidation = null; };
    },
    onFirstFrame: function () {
      firstFrameSeen = true;
      if (!(typeof opts.inTrial === "function" && opts.inTrial() === true)) invalidate();   // 实载：首帧后立即重读一次遮挡（面板开着下一拍即挂起）；试用等 Core 的 promote
      if (typeof opts.onFirstFrame !== "function") return;
      try { opts.onFirstFrame(); } catch (e) { /* a diagnostics callback must never break the frame */ }
    } });
  var registry = zuThemeRegistry();
  if (!registry.register(snow).ok) return null;
  registry.freeze();
  var rt = zuThemeRuntime({ registry: registry, broker: zuThemeLeaseBroker(), generation: generation,
    AbortController: win.AbortController, isCurrent: function (snapshot, value) {
      return current(value) && !!layer && layer.isConnected && reader.isCurrent(snapshot);
    } });
  function createWatch(callbacks) {
    var root = doc.querySelector('[data-root-workspace-surface="interactive"]');
    if (!root || !root.isConnected || !root.parentElement || !current(generation)) return null;
    var owned = providedLayer;
    if (!owned || typeof owned.setAttribute !== "function") return null;
    owned.setAttribute("data-zu-theme-layer", String(generation));
    var watch = zuThemeCreateHostWatch({ document: doc, window: win, reader: reader, roots: [root],
      MutationObserver: win.MutationObserver, ResizeObserver: win.ResizeObserver, res: opts.res || null,
      wakes: opts.wakes || null,
      onUnsafe: function (reason) {
        verifiedHost = null; recovery.park();
        /* 交互手柄只在宿主根失联时收回。滚动／缩放／结构变更／外部主题变化只是几何过期：场景照常，
         * 下一拍 onSnapshot 若宿主几何变了就走 provider.updateHost 热迁移，interaction.updateSurfaces
         * 按新矩形重建手柄；几何没变则手柄原地不动。以前不问原因一律销毁，而输入层 dispose 后无法
         * 重挂：首次滚动后 ❄ 与场景菜单永久消失（每日巡检 2026-12-16 WDA-273）。 */
        if (invalidation && reason === "detached") invalidation();
        callbacks.onUnsafe(reason);
      },
      onStopped: callbacks.onStopped, onSnapshot: function (result) {
        if (activeWatch !== watch || !current(generation)) return;
        /* 网关只报宿主通用能力（dom/canvas2d+audio，规格 §8.5.1）；场景能力清单由包自报并
         * 在 resolve/mount 消费前并入——registry 的「manifest ⊆ host」检查语义保持不变。 */
        if (result && result.ok && result.snapshot && Array.isArray(result.snapshot.capabilities)) {
          result = { ok: true, snapshot: Object.assign({}, result.snapshot,
            { capabilities: result.snapshot.capabilities.concat(snow.manifest.capabilities) }) };
        }
        var previous = verifiedHost;
        verifiedHost = result && result.ok ? result.snapshot : null;
        if (!verifiedHost || (previous && previous.rev !== verifiedHost.rev)) recovery.park();
        if (verifiedHost && recovery.limited()) {
          recovery.resume();
          result = { ok: true, snapshot: Object.assign({}, verifiedHost, { budgetLimited: true }) };
        }
        /* 图层的所有权在 Core：Core 销毁会话时先投递 dispose（postMessage，异步到包）再摘图层，而宿主监看沿祖先链观察到
         * body，摘除本身就是一次结构变更——这一拍读数可能先于 dispose 到达。不带这道门就会把已销毁实例的图层挂回去，
         * 随后包被销毁、清空子节点，留下一个空壳图层（2026-12-17 隔离实例 100 次快速切换实测，#33）。
         * Core 摘除前打 data-zu-theme-released；宿主自己摘掉图层（实例仍在）时没有标记，照旧挂回。 */
        if (result && result.ok && owned && !owned.isConnected && !owned.hasAttribute("data-zu-theme-released") && current(generation) && root.isConnected) {
          root.parentElement.appendChild(owned);
        }
        callbacks.onSnapshot(result);
      } });
    return {
      start: function () {
        if (!current(generation) || !root.isConnected || layer) return false;
        layer = owned; activeWatch = watch;
        return watch.start();
      },
      invalidate: watch.invalidate,
      dispose: function () {
        if (activeWatch === watch) {
          activeWatch = null; verifiedHost = null; recovery.reset();
        }
        watch.dispose();
        if (layer === owned) layer = null;
      }
    };
  }
  /* Coordinator shim: the client role is filled by the bridge config the scene host holds. */
  var coordinator = zuThemeCreateCoordinator({ client: {
      subscribe: function (fn) { notifyListener = fn; return function () { if (notifyListener === fn) notifyListener = null; }; },
      snapshot: function () { return closed ? null : docSnapshot(); }
    }, registry: registry, runtime: rt, contract: { validate: contract.validateSession }, createWatch: createWatch,
    setTimeout: function (fn, ms) { return win.setTimeout(fn, ms); }, clearTimeout: function (id) { win.clearTimeout(id); } });
  if (!coordinator.start()) { coordinator.dispose(); return null; }
  function canSelectSnow() {
    var observation = readGate();
    return observation.verified === true && (observation.external === "none" || observation.external === "detected") && typeof win.AbortController === "function" &&
      typeof win.ResizeObserver === "function" && typeof win.MutationObserver === "function" &&
      registry.resolve("snowtale", { hostId: "zcode", channels: observation.channels,
        capabilities: observation.capabilities.concat(snow.manifest.capabilities) }).ok;
  }
  function status() {
    var result = rt.status();
    result.requested = "snowtale";
    result.generation = generation;
    result.capabilities = { audio: typeof win.AudioContext === "function" };
    result.lastBudget = lastBudget ? Object.assign({}, lastBudget) : null;
    result.ai = env.ai ? JSON.parse(JSON.stringify(env.ai)) : null;
    result.events = { last: lastEvent ? JSON.parse(JSON.stringify(lastEvent)) : null,
      counts: eventCounts ? JSON.parse(JSON.stringify(eventCounts)) : {} };
    result.protectedTruncated = verifiedHost ? verifiedHost.protectedTruncated === true : null;
    result.appearance = verifiedHost ? (verifiedHost.appearance === "light" ? "light" : "dark") : null;   /* T23：深浅色现读值，供真机取证 */
    result.external = zuThemeExternalState(doc, win);
    result.reduceMotion = false;   /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」 */
    if (recovery.limited() && result.status === "ready") { result.status = "degraded"; result.reason = "budget_long_frame"; }
    return result;
  }
  function applySettings(nextSettings, nextRuntime) {
    if (closed || !contract.validateSettings(nextSettings)) return false;
    settings = JSON.parse(JSON.stringify(nextSettings));
    if (nextRuntime && ["adaptive", "balanced", "eco"].indexOf(nextRuntime.quality) >= 0) runtime = { quality: nextRuntime.quality };
    revision++;
    if (notifyListener) { try { notifyListener(docSnapshot()); } catch (e) { } }
    return true;
  }
  function invalidate() {
    if (closed || !activeWatch) return;
    try { activeWatch.invalidate("external", false); } catch (e) { }
  }
  /* Foreground slot yield (PC4 让位): stop painting, keep every resource; the resume path
   * goes through reconcile, whose same-signature branch only restarts painting. */
  function suspend() {
    if (closed) return false;
    return rt.park("covered");
  }
  function resume() {
    if (closed || !verifiedHost) return Promise.resolve("no_host");
    var attempt = rt.reconcile(docSnapshot(), verifiedHost);
    return Promise.resolve(attempt).then(function (result) {
      return result && result.ok ? null : (result && result.reason || "failed");
    }, function () { return "failed"; });
  }
  function workChanged() {
    if (closed || !activeWatch || !verifiedHost) return;
    if (verifiedHost.busy !== env.busy) activeWatch.invalidate("work", false);
  }
  /* SnowFX 4.1：ai 快照与离散事件。ai 只存规范化后的值（相位/风险枚举、速度钳到 0..2000 的有限数或 null），
   * Core 侧已归一，这里再防一道（旧 Core 或畸形载荷不会写出非法形状）；事件只存最近一条待取（takeEvent 取走即清）
   * 加固定五种键的计数——上限有界，dispose 后不再接受。喂给模拟（simulation.setAiState／onSceneEvent）的接线在
   * 15-snow-pack（主代理），经 status().ai／status().events／takeEvent() 取数。 */
  var AI_PHASES = ["idle", "thinking", "generating", "tool", "unknown"];
  var AI_RISKS = ["normal", "warn", "critical", "unknown"];
  var EVENT_KINDS = ["success", "error", "retry", "inputPulse", "submitPulse"];
  var lastEvent = null, eventCounts = null;
  function sanitizeAi(ai) {
    var out = { version: 1,
      phase: ai && AI_PHASES.indexOf(ai.phase) >= 0 ? ai.phase : "unknown",
      speedTps: ai && typeof ai.speedTps === "number" && isFinite(ai.speedTps) ? Math.max(0, Math.min(2000, ai.speedTps)) : null,
      contextRisk: ai && AI_RISKS.indexOf(ai.contextRisk) >= 0 ? ai.contextRisk : "unknown",
      quotaRisk: ai && AI_RISKS.indexOf(ai.quotaRisk) >= 0 ? ai.quotaRisk : "unknown" };
    return out;
  }
  var aiSink = null;   /* SnowFX 4.1：provider 登记的 ai 快照／事件接收器（15-snow-pack），未登记时零开销 */
  function pushEvent(kind, seq) {
    if (closed || EVENT_KINDS.indexOf(kind) < 0) return false;
    if (!eventCounts) eventCounts = {};
    eventCounts[kind] = (eventCounts[kind] || 0) + 1;
    lastEvent = { kind: kind, seq: Number.isSafeInteger(seq) ? seq : eventCounts[kind], at: Math.round(win.performance.now()) };
    if (aiSink) { try { aiSink(null, kind); } catch (e) { } }   /* SnowFX 4.1：推给 provider → 模拟（庆祝／轻反馈） */
    return true;
  }
  function takeEvent() {
    var e = lastEvent;
    lastEvent = null;
    return e ? JSON.parse(JSON.stringify(e)) : null;
  }
  function setEnv(next) {
    if (!next || typeof next !== "object") return;
    if (next.busy !== undefined) env.busy = next.busy !== false;
    if (next.mobile !== undefined) env.mobile = !!next.mobile;
    if (next.panelOpen !== undefined) env.panelOpen = !!next.panelOpen;
    if (next.ai && typeof next.ai === "object" && !Array.isArray(next.ai)) {
      env.ai = sanitizeAi(next.ai);
      if (aiSink) { try { aiSink(env.ai, null); } catch (e) { } }   /* SnowFX 4.1：ai 快照推给 provider → 模拟的天气目标 */
    } else if (next.ai === null) {
      env.ai = null;   /* 审查 1 MINOR-1：Core 明确撤回 ai（旧 Core 回退／能力关闭）时清快照，诊断不再显示旧值 */
      if (aiSink) { try { aiSink(null, null); } catch (e) { } }   /* 复审 A：撤回也通知 provider → 模拟回中性，不留「诊断已清、天气仍按旧速度」的漂移 */
    }
  }
  function dispose() {
    if (closed) return;
    closed = true;
    recovery.reset();
    coordinator.dispose();
  }
  return { begin: function () { return true; }, applySettings: applySettings, setEnv: setEnv, env: function () { return { busy: env.busy, mobile: env.mobile, panelOpen: env.panelOpen }; },
    invalidate: invalidate, suspend: suspend, resume: resume, workChanged: workChanged, canSelectSnow: canSelectSnow,
    pushEvent: pushEvent, takeEvent: takeEvent,
    status: status, layer: function () { return layer; }, dispose: dispose };
}
