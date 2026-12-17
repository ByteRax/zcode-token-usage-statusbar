function zuThemeRecovery(win, eligible, retry) {
  var limited = false, attempted = false, timer = null, epoch = 0, stableSince = null;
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
      var remaining = 30000 - (win.performance.now() - stableSince);
      if (remaining > 0) { timer = win.setTimeout(probe, remaining); return; }
      attempted = true; limited = false; retry();
    }
    timer = win.setTimeout(probe, 30000);
  }
  function degrade() { limited = true; park(); resume(); }
  function reset() { park(); limited = false; attempted = false; }
  return { park: park, resume: resume, degrade: degrade, reset: reset, limited: function () { return limited; } };
}

/* Pack-side session for one mounted instance (spec §9.2). Config arrives through bridge
 * messages (mount/settings), host facts through env { busy, mobile, panelOpen }, and the
 * foreground-slot yield through suspend/resume; there is no plugin closure, no client and
 * no PC4 lease here. The layer element is built by Core and handed in via mount. */
function zuThemeConnectDocument(opts) {
  var doc = opts.document, win = opts.window, generation = opts.generation, post = opts.post;
  var contract = zuSnowSettingsContract();
  var closed = false, revision = 0, notifyListener = null;
  var env = { busy: opts.env && opts.env.busy !== undefined ? opts.env.busy !== false : true,
    mobile: !!(opts.env && opts.env.mobile), panelOpen: !!(opts.env && opts.env.panelOpen) };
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
  var reader = zuThemeCreateHostReader({ document: doc, window: win, readGate: readGate });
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
    statistics: statistics, res: opts.res || null,
    onBudget: function (budget) { if (budget.frames > 0) lastBudget = budget; },
    onFault: function (reason) { if (reason === "budget_long_frame") recovery.degrade(); },
    get root() { return layer; }, now: function () { return win.performance.now(); }, isCurrent: current,
    enableInteraction: true, snowballLabel: L("生成雪球，按左右方向键滚动", "Create a snowball, then roll with left or right arrow"),
    stackLabel: L("按 Shift+Enter 将三个大小不同的雪球堆成雪人", "Press Shift+Enter to stack three different-sized snowballs"),
    sceneLabels: { toggle: L("雪景操作", "Scene actions"), snowman: L("堆个雪人", "Build a snowman"), blizzard: L("暴雪爆发", "Blizzard burst"),
        "tree-add": L("加树", "Add tree"), "tree-clear": L("清除树", "Clear trees"),
        plow: L("立即铲雪", "Clear snow now"), sleigh: L("放飞雪橇", "Release sleigh"), reset: L("重置场景", "Reset scene") },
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
    result.protectedTruncated = verifiedHost ? verifiedHost.protectedTruncated === true : null;
    result.appearance = verifiedHost ? (verifiedHost.appearance === "light" ? "light" : "dark") : null;   /* T23：深浅色现读值，供真机取证 */
    result.external = zuThemeExternalState(doc, win);
    result.reduceMotion = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)").matches : null;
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
  function setEnv(next) {
    if (!next || typeof next !== "object") return;
    if (next.busy !== undefined) env.busy = next.busy !== false;
    if (next.mobile !== undefined) env.mobile = !!next.mobile;
    if (next.panelOpen !== undefined) env.panelOpen = !!next.panelOpen;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    recovery.reset();
    coordinator.dispose();
  }
  return { begin: function () { return true; }, applySettings: applySettings, setEnv: setEnv, env: function () { return { busy: env.busy, mobile: env.mobile, panelOpen: env.panelOpen }; },
    invalidate: invalidate, suspend: suspend, resume: resume, workChanged: workChanged, canSelectSnow: canSelectSnow,
    status: status, layer: function () { return layer; }, dispose: dispose };
}
