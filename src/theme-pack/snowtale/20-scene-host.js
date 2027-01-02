/* Bridge endpoint and instance lifecycle (spec §9.2). One activated boot yields one instance:
 * a window message listener that accepts only the whitelisted envelope, the session chain of
 * 07-document, and the settings UI of 21-settings-ui. Unknown message types are dropped and
 * counted; dispose removes every listener, timer, rAF, texture and canvas the pack created.
 * Host messages: hello, mount, env, invalidate, settings, suspend, resume, promote, ui, dispose, event (SnowFX 4.1).
 * A trial mount ignores covers until Core sends promote (07-document readGate), so the hidden
 * trial layer can produce the first frame while the settings panel that started the apply is open. */
/* 活实例让渡索引（IF-v1 §3.1）：instanceId → 该实例的诊断函数。包内模块态（同一次包装载的全部实例共享），
 * 不新增 window 全局（IF 冻结名单之外不发明名字）。实例销毁时单入口 __raxThemeDiag 据此让渡给剩余实例。 */
var ZU_THEME_INSTANCE_DIAGS = Object.create(null);
function zuThemeCreatePackInstance(boot) {
  var instanceId = String(boot.instance), nonce = String(boot.nonce), post = boot.post;
  var version = String(boot.version);   /* ready 回报的是锁钉住的版本（随热更新变化），不写死 */
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("invalid boot version");
  var contract = zuSnowSettingsContract();
  var disposed = false, phase = "ready", firstFrameSent = false, unknownMessages = 0;
  var session = null, ui = null, uiSlot = null, lastUi = null, generation = 0, mode = null, trial = false;
  var releaseObserver = null;
  /* SnowFX 4.1 离散事件账：seq 取收到的最大单调安全整数，旧代际／重复／乱序／畸形各记一桶（有界计数）。 */
  var EVENT_KINDS = ["success", "error", "retry", "inputPulse", "submitPulse"];
  var eventSeq = 0, eventGen = -1, eventDrops = { stale: 0, seq: 0, shape: 0 };
  /* RaxBox 2.1 W2（IF-v1.1 §B／§C）：link／policy 消费账——同一套代际／seq／键数纪律；trial 与 ui 模式
   * 不收不发（IF §B：只在 caps.link && mode==="live" 的实例间传递）。旧 data-zu-frostrink-frozen 属性
   * 读取保留兼容（无 link 帧时的回退相位源，与 obsidian 的读法同形）。 */
  var linkSeq = 0, linkGen = -1, linkDrops = { stale: 0, seq: 0, shape: 0 };
  var linkBus = typeof zuSnowLinkBus === "function" ? zuSnowLinkBus() : null;
  var frostAttrObserver = null;
  var res = zuThemeResCounter();
  /* IF-R2.0 §4a：按实例实计的唤醒计数（自激活起累计；采集器对区间两端取差）。字段与 wakes.py
   * 六生产者的事件单位一致：scheduled＝rAF 登记、fired＝rAF 回调实际执行、draw＝实际绘制、
   * layout＝强制布局读写（全量宿主重读）、workerTicks＝Worker 帧节拍（本包无 Worker，恒 0＝真值）、
   * audio＝音频启动、ipc＝主题自发 postMessage 出站尝试次数（含失败；三包统一口径，R2 A10 审计 F3）。增量点在各真实发生地（06/07/11/12/42），
   * 不用资源页单例冒充场景计数；drawBackends 按渲染后端分账（Canvas2D／GPU 各自的真实帧数）。 */
  var wakes = { scheduled: 0, fired: 0, draw: 0, layout: 0, workerTicks: 0, audio: 0, ipc: 0 };
  var wakesBackends = { canvas: 0, webgl: 0 };

  function nowMs() {
    try { return typeof performance === "object" && performance && typeof performance.now === "function" ? performance.now() : Date.now(); }
    catch (e) { return Date.now(); }
  }
  function send(type, payload) {
    if (disposed || typeof post !== "function") return;
    wakes.ipc++;
    var message = { __raxTheme: nonce, dir: "pkg", instance: instanceId, type: type };
    if (payload) Object.keys(payload).forEach(function (key) { message[key] = payload[key]; });
    try { post(message); } catch (e) { /* a dead bridge must not break the instance */ }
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
    /* fault＝能力撤回：在途交接先按 abort 处理（本地恢复，不发消息——Core 从生命周期得知）。 */
    if (linkBus) linkBus.abortLocal();
    phase = "degraded";
    var payload = { code: code };
    if (detail !== undefined) payload.detail = String(detail).slice(0, 200);
    send("fault", payload);
  }
  function onFirstFrame() {
    if (firstFrameSent || disposed) return;
    firstFrameSent = true;
    if (phase === "mounting") sendStatus("running");
    send("firstFrame", { t: nowMs() });
    wrapSceneStats();
  }
  /* 跨世界取元素：DOM 节点过不了 postMessage 的结构化克隆（浏览器抛 DataCloneError，mount 根本到不了包）。
   * Core 把实例 id 写在图层／设置槽元素的 data-zu-theme-instance／data-zu-theme-slot 属性上；两个世界共享同一份
   * DOM，这里按 id 查回同一个元素。同世界的调用方（单测）仍可直接给元素。 */
  function byRef(ref, attr) {
    if (!ref) return null;
    if (typeof ref.setAttribute === "function") return ref;
    return /^[0-9a-f]{32}$/.test(String(ref)) ? document.querySelector("[" + attr + '="' + ref + '"]') : null;
  }
  function onMount(msg) {
    if (session) return true;   /* Core 不重复载入：重复 mount 原地吸收 */
    var layer = byRef(msg.layer, "data-zu-theme-instance");
    mode = msg.mode;
    if (mode !== "live" && mode !== "trial" && mode !== "ui") { sendFault("init_failed", "invalid mount mode"); return true; }
    trial = mode === "trial";
    if (!contract.validateSettings(msg.settings) || !msg.runtime ||
        ["adaptive", "balanced", "eco"].indexOf(msg.runtime.quality) < 0 || !Number.isSafeInteger(msg.generation)) {
      sendFault("init_failed", "invalid mount payload");
      return true;
    }
    generation = msg.generation;
    /* IF-v1.1：live 实例挂 linkReport 发送器（trial/ui 不收不发）；用户上限由 runtime.quality 折算
     * （eco＝用户已选最低预算＝档 3；adaptive/balanced 不另设用户限制）。
     * IF-v2 §G：三个新设置键（weatherScene／buddyAutonomy／snowDetail）经总线进模拟——15-snow-pack
     * 的 sim.configure 白名单不改，挂载即转发（在 fixedStep 之前，legacy 用户第一时间回手动）。 */
    if (linkBus) {
      linkBus.setUserLevel(msg.runtime.quality === "eco" ? 3 : 0);
      linkBus.setWeather({ scene: msg.settings.weatherScene, autonomy: msg.settings.buddyAutonomy, detail: msg.settings.snowDetail });
      if (!trial && mode === "live") linkBus.attach(instanceId, generation, send);
      else linkBus.detach(instanceId);
    }
    sendStatus("mounting");
    session = zuThemeConnectDocument({ document: document, window: window, generation: generation,
      post: send, layer: layer, settings: msg.settings, runtime: msg.runtime, res: res, wakes: wakes, wakesBackends: wakesBackends,
      env: msg.env && typeof msg.env === "object" ? msg.env : null,
      inTrial: function () { return trial; }, onFirstFrame: onFirstFrame });
    if (!session) { sendFault("init_failed", "session unavailable"); return true; }
    /* Core 热换只标记并移除图层，不发 dispose。直接观察本实例的所有权标记，
     * 即使窗口隐藏、图层已离树也能拆掉旧读链。宿主临时摘层不带标记，仍可重挂。
     * A10 r2 N4：onRelease 可能同步 dispose("released")（图层复用类夹具／热换竞态）——
     * 中段被打穿后这里短路，不再登记 frostAttrObserver 等尾段资源（否则 dispose 已过、永不断开）。 */
    if (layer && typeof layer.hasAttribute === "function" && typeof window.MutationObserver === "function") {
      var onRelease = function () {
        if (layer.hasAttribute("data-zu-theme-released")) dispose("released");
      };
      releaseObserver = new window.MutationObserver(onRelease);
      releaseObserver.observe(layer, { attributes: true, attributeFilter: ["data-zu-theme-released"] });
      onRelease();
      if (disposed) return true;
    }
    /* 旧 Core／无 link 帧时的回退相位源：FrostRink 在冻结期把 data-zu-frostrink-frozen 写在文档根上
     * （frostrink/10-frost-layer setFrozenAttr，obsidian 同款读法）。有 link 帧后 link 相位优先。 */
    if (!disposed && linkBus && !frostAttrObserver && typeof window.MutationObserver === "function" && document.documentElement) {
      var root = document.documentElement;
      var readFrost = function () {
        try { linkBus.setAttrFrozen(typeof root.getAttribute === "function" && root.getAttribute("data-zu-frostrink-frozen") === "1"); } catch (e) { }
      };
      readFrost();
      frostAttrObserver = new window.MutationObserver(readFrost);
      frostAttrObserver.observe(root, { attributes: true, attributeFilter: ["data-zu-frostrink-frozen"] });
    }
    return true;
  }
  function onEnv(msg) {
    if (!session) return true;
    var before = session.env();
    session.setEnv({ busy: msg.busy, mobile: msg.mobile, panelOpen: msg.panelOpen,
      /* SnowFX 4.1：ai 快照只在 Core 能力确认后随 env 到（旧 Core 的 env 没有这个键＝中性）。 */
      ai: msg.ai && typeof msg.ai === "object" && !Array.isArray(msg.ai) ? msg.ai : null });
    var after = session.env();
    if (after.busy !== before.busy) session.workChanged();
    if (after.mobile !== before.mobile) session.invalidate();
    return true;
  }
  /* SnowFX 4.1 离散事件（Core → 包 type "event"）。来源信封已在 handle() 校验；这里校验载荷：
   * version/generation（必须等于 mount 时的当前代）/seq（单调安全整数，重复与乱序丢弃）/kind 白名单，
   * 键数与 kind 长度设上界（载荷大小）。不合格一律丢弃并计数，不重播、不排队。 */
  function onEventMsg(msg) {
    if (!session) { eventDrops.stale++; return true; }   /* 审查 B P3：mount 前到达的事件计入丢弃，不静默吸收 */
    if (msg.version !== 1 || typeof msg.kind !== "string" || EVENT_KINDS.indexOf(msg.kind) < 0 ||
        Object.keys(msg).length > 8 || msg.kind.length > 16) { eventDrops.shape++; return true; }
    if (msg.generation !== generation) { eventDrops.stale++; return true; }
    if (msg.generation !== eventGen) { eventGen = msg.generation; eventSeq = 0; }   /* 审查 A P3-12：换代即重置 seq 基线（Core 侧的 seq 随会话重计） */
    if (!Number.isSafeInteger(msg.seq) || msg.seq < 1 || msg.seq <= eventSeq) { eventDrops.seq++; return true; }
    eventSeq = msg.seq;
    try { session.pushEvent(msg.kind, msg.seq); } catch (e) { }
    return true;
  }
  /* IF-v1.1 §B：link（rinkPhase／buddyTransfer）与 §C policy（Core→包）。载荷校验走 33-link-protocol 的
   * 纯校验表（键数精确＋枚举＋source 白名单），代际／seq 纪律与 event 同款；不合格丢弃计数不转发。
   * 语义状态写入包内总线，模拟层按固定步取用；交接指令经总线同步路由给已绑定的模拟。 */
  function onLink(msg) {
    if (!session) { linkDrops.stale++; return true; }
    if (trial || mode !== "live") { linkDrops.stale++; return true; }   /* trial／ui 不收不发（IF §B） */
    var spec = typeof ZU_LINK_FRAMES === "object" && ZU_LINK_FRAMES ? ZU_LINK_FRAMES[msg.kind] : null;
    if (!spec || msg.version !== 1 || Object.keys(msg).length !== spec.keys || !spec.check(msg)) { linkDrops.shape++; return true; }
    if (msg.generation !== generation) { linkDrops.stale++; return true; }
    if (msg.generation !== linkGen) { linkGen = msg.generation; linkSeq = 0; }
    if (!Number.isSafeInteger(msg.seq) || msg.seq < 1 || msg.seq <= linkSeq) { linkDrops.seq++; return true; }
    linkSeq = msg.seq;
    if (!linkBus) return true;
    if (msg.kind === "rinkPhase") linkBus.setRinkPhase(msg.phase);
    else linkBus.command({ kind: msg.kind, token: msg.token, scene: msg.scene, reason: msg.reason });
    return true;
  }
  function onPolicy(msg) {
    if (!session) { linkDrops.stale++; return true; }
    if (trial || mode !== "live") { linkDrops.stale++; return true; }
    var modes = typeof ZU_POLICY_MODES === "object" && ZU_POLICY_MODES ? ZU_POLICY_MODES : [];
    var reasons = typeof ZU_POLICY_REASONS === "object" && ZU_POLICY_REASONS ? ZU_POLICY_REASONS : [];
    if (msg.version !== 1 || Object.keys(msg).length !== 10 || modes.indexOf(msg.mode) < 0 || reasons.indexOf(msg.reason) < 0 ||
        !Number.isSafeInteger(msg.level) || msg.level < 0 || msg.level > 3) { linkDrops.shape++; return true; }
    if (msg.generation !== generation) { linkDrops.stale++; return true; }
    if (msg.generation !== linkGen) { linkGen = msg.generation; linkSeq = 0; }
    if (!Number.isSafeInteger(msg.seq) || msg.seq < 1 || msg.seq <= linkSeq) { linkDrops.seq++; return true; }
    linkSeq = msg.seq;
    if (linkBus) {
      linkBus.setPolicy({ mode: msg.mode, level: msg.level, reason: msg.reason });
      /* W5-A04 真机回修（A03 主写文件，仅动此接线行）：策略帧写总线后同步唤模拟 flush 一次——
       * static 门停了渲染循环后 fixedStep 不再轮询总线，档位回升（static→auto/eco）必须靠本指令
       * 唤醒（10-snow-physics linkCommand 的 policyChanged 分支：linkTick＋翻转通知渲染门）。 */
      linkBus.command({ kind: "policyChanged" });
    }
    return true;
  }
  function onSettings(msg) {
    if (!session) return true;
    if (!contract.validateSettings(msg.settings)) return true;   /* 非法设置丢弃并计数，不动草稿 */
    if (linkBus && msg.runtime && msg.runtime.quality === "eco") linkBus.setUserLevel(3);   /* 用户上限随画质档热更 */
    /* IF-v2 §G：三个新设置键热更（情景手选立即接管；legacy 恢复手动目标）。 */
    if (linkBus) linkBus.setWeather({ scene: msg.settings.weatherScene, autonomy: msg.settings.buddyAutonomy, detail: msg.settings.snowDetail });
    session.applySettings(msg.settings, msg.runtime);
    return true;
  }
  function onSuspend() {
    if (session) { try { session.suspend(); } catch (e) { } }
    /* 遮挡挂起＝动画停：在途交接先按 abort 处理（本地恢复，不发消息）。 */
    if (linkBus) linkBus.abortLocal();
    sendStatus("suspended");
    return true;
  }
  function onResume() {
    sendStatus("running");
    if (session) {
      Promise.resolve(session.resume()).then(function (reason) {
        if (!reason) return;
        if (reason === "resume_refused") sendStatus("degraded", reason);
        else { try { session.invalidate(); } catch (e) { } }   /* host_changed 等瞬态：让下一拍重读自愈 */
      }, function () { sendStatus("degraded", "resume_refused"); });
    }
    return true;
  }
  function createUi(slot) {
    return zuThemeCreateSettingsUi({ slot: slot, post: send, contract: contract,
      statsClear: function () { send("statsClear", {}); },
      status: function () { try { return session ? session.status() : null; } catch (e) { return null; } },
      onFormLost: healUi });
  }
  function onUi(msg) {
    if (msg.open === false) {
      if (ui) { try { ui.close(); } catch (e) { } ui = null; }
      uiSlot = null; lastUi = null;
      return true;
    }
    var slot = byRef(msg.slot, "data-zu-theme-slot");
    if (!slot) return true;
    /* docs/theme-packages.md §8.3：onUi 检测 slot 节点变化防止绑定旧节点——Core 每次开弹框都建新槽
     * 元素（同名 data-zu-theme-slot 属性易主），旧界面仍绑着离树旧槽时再画字段用户永远看不见
     * （W3 候选缺陷 sfo-06：隐藏/恢复循环后 fields=0；frostrink/obsidian 均有此重绑，snowtale 漏了）。 */
    if (ui && uiSlot !== slot) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    lastUi = { settings: msg.settings, runtime: msg.runtime, stats: msg.stats };
    if (!ui) { uiSlot = slot; ui = createUi(slot); }
    ui.open({ settings: msg.settings, runtime: msg.runtime, stats: msg.stats });
    return true;
  }
  /* W3 包侧自愈：弹框仍开着（Core 恢复不重发 ui）而表单丢了——按最近一次 ui 载荷受控重建一次。
   * 槽节点还在（只是子树被清）时原地重绘、保留用户草稿；整槽被换时按实例属性重解析换绑当前节点。
   * 属性不在树上（无锚）不动，等 Core 的下一帧 ui。事件驱动（可见性边沿＋slot 观察器，见
   * 21-settings-ui），无轮询、隐藏期零 DOM 工作。 */
  function healUi() {
    if (disposed || !lastUi) return;
    var fresh = null;
    try { fresh = byRef(instanceId, "data-zu-theme-slot"); } catch (e) { fresh = null; }
    if (!fresh) return;
    if (ui && uiSlot === fresh) { try { if (ui.repaint() === true) return; } catch (e) { } }
    if (ui && uiSlot !== fresh) { try { ui.close(); } catch (e) { } ui = null; uiSlot = null; }
    if (!ui) { uiSlot = fresh; ui = createUi(fresh); }
    try { ui.open({ settings: lastUi.settings, runtime: lastUi.runtime, stats: lastUi.stats }); } catch (e) { }
  }
  function handle(data) {
    if (disposed || !data || typeof data !== "object" || Array.isArray(data)) return false;
    if (data.__raxTheme !== nonce || data.dir !== "host" || data.instance !== instanceId) return false;
    data = Object.assign({}, data);   /* 只收纯对象：先浅拷贝再读（spec §9.2） */
    switch (data.type) {
      /* IF-v1 §2.1／IF-v1.1 §A／IF-v2 §I：caps 只声明真实消费的能力（ai 快照、离散事件、实例诊断、冬日
       * 联动、策略仲裁、weatherSummary 源），值＝协议版本。 */
      case "hello": send("ready", { hostApi: 1, version: version, caps: { ai: 1, events: 1, diag: 1, link: 1, policy: 1, weather: 1 } }); return true;
      case "mount": return onMount(data);
      case "env": return onEnv(data);
      case "event": return onEventMsg(data);
      case "link": return onLink(data);
      case "policy": return onPolicy(data);
      case "invalidate": if (session) session.invalidate(); return true;
      case "promote":   /* 试用转正（提交成功）：此后读宿主几何照常尊重遮挡 */
        trial = false; sendStatus("running"); if (session) session.invalidate(); return true;
      case "settings": return onSettings(data);
      case "suspend": return onSuspend();
      case "resume": return onResume();
      case "ui": return onUi(data);
      case "statsView":   /* 统计晚到（Core 先发 ui 再补发）：只回填数字，不重建表单、不动草稿 */
        if (ui && data.stats && typeof data.stats === "object" && typeof ui.stats === "function") ui.stats(data.stats);
        return true;
      case "dispose": dispose("host"); return true;
      default: unknownMessages++; return false;
    }
  }
  function onMessage(event) {
    try {
      if (!event || event.source !== window) return;
      var data = event.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      handle(data);
    } catch (e) { sendStatus("degraded", "handler_error"); }
  }
  function dispose(reason) {
    if (disposed) return;
    disposed = true;
    phase = "disposed";
    /* 在途交接先按 abort 处理（本地恢复），再撤本实例的发送器与属性观察（IF-v1.1 §B：不必发消息）。 */
    if (linkBus) { linkBus.abortLocal(); linkBus.detach(instanceId); }
    if (frostAttrObserver) { try { frostAttrObserver.disconnect(); } catch (e) { } frostAttrObserver = null; }
    if (releaseObserver) { releaseObserver.disconnect(); releaseObserver = null; }
    if (ui) { try { ui.close(); } catch (e) { } ui = null; }
    uiSlot = null; lastUi = null;
    if (session) { try { session.dispose(); } catch (e) { } session = null; }
    try {
      window.removeEventListener("message", onMessage);
      if (res) res.add("listeners", -1);
    } catch (e) { }
    /* 诊断收尾（IF-v1 §3.1）：只删自己的 instance 键与自己的 themeId 键，别人的键不动；单入口若仍指向
     * 自己则让渡给仍在运行的剩余实例——没有剩余就保留自己（已销毁的 diag 返回零资源快照，既有契约：
     * dispose 后 instances=0、资源桶全零，供 T24 采样拆机残留）。__raxSceneStats 包装若仍是本实例的
     * 一并撤下（引擎桥按身份清场会被包装挡住，这里补完；新实例已重暴露时不动）。 */
    try {
      delete ZU_THEME_INSTANCE_DIAGS[instanceId];
      if (window.__raxThemeDiags && typeof window.__raxThemeDiags === "object") {
        if (window.__raxThemeDiags[instanceId] && typeof window.__raxThemeDiags[instanceId] === "function" &&
            window.__raxThemeDiags[instanceId].__zuInstance === instanceId) delete window.__raxThemeDiags[instanceId];
        /* 审查 F4：themeId 键是同包共用的锚——先让渡给同包仍在运行的实例（任一剩余），没有剩余才删。
         * 旧写法无条件删自己的 themeId 键，live＋trial 双实例、trial 先销毁时旧消费者失去锚。 */
        var heir = null;
        for (var key in ZU_THEME_INSTANCE_DIAGS) {
          if (Object.prototype.hasOwnProperty.call(ZU_THEME_INSTANCE_DIAGS, key)) { heir = ZU_THEME_INSTANCE_DIAGS[key]; break; }
        }
        if (window.__raxThemeDiags.snowtale && typeof window.__raxThemeDiags.snowtale === "function" &&
            window.__raxThemeDiags.snowtale.__zuInstance === instanceId) {
          if (heir) window.__raxThemeDiags.snowtale = heir;
          else delete window.__raxThemeDiags.snowtale;
        }
      }
      if (window.__raxThemeDiag === diag) {
        var rest = Object.keys(ZU_THEME_INSTANCE_DIAGS);
        if (rest.length) window.__raxThemeDiag = ZU_THEME_INSTANCE_DIAGS[rest[0]];
      }
      if (sceneStatsGet) {
        var d = Object.getOwnPropertyDescriptor(window, "__raxSceneStats");
        if (d && d.get === sceneStatsGet) delete window.__raxSceneStats;
        sceneStatsGet = null;
      }
    } catch (e) { }
  }
  try {
    window.addEventListener("message", onMessage);
    if (res) res.add("listeners", 1);
  } catch (e) { sendFault("init_failed", "no window"); }
  /* T24 leak sampling hook: lives only on the isolated world's window, survives dispose and
   * must report all-zero buckets afterwards (the hook itself is not a leak). */
  /* IF-v1 §3.1：__raxSceneStats() 输出附 instance（单例统计归属；其余字段不变）。包装在首帧后做一次——
   * 引擎桥挂载（GPU 路径）先于首帧暴露该句柄；Canvas2D 回退不暴露＝无句柄不包装（维持现状语义）。 */
  var sceneStatsGet = null;
  function wrapSceneStats() {
    if (sceneStatsGet) return;
    try {
      var d = Object.getOwnPropertyDescriptor(window, "__raxSceneStats");
      if (!d || typeof d.get !== "function") return;
      var inner = d.get;
      var wrap = function () {
        var stats = inner.call(window);
        if (stats && typeof stats === "object") { try { stats.instance = instanceId; } catch (e) { } }
        return stats;
      };
      Object.defineProperty(window, "__raxSceneStats", { configurable: true, get: wrap, set: d.set });
      sceneStatsGet = wrap;
    } catch (e) { }
  }
  /* IF-v1 §3.1（v1.0.1）：登记值优先是函数、读取时现算——资源页签靠相邻两拍 frames／t 前进差分，
   * 静态数据行会让差分永不前进。单入口与按实例登记共用这一个 diag：返回对象补五个归属字段
   * （instance/themeId/version/mode/t），mode 随 trial 标志与 mount mode 现算。 */
    try {
      var diag = function () {
        var counts = res.all(), st = null, link = null;
        try { st = session ? session.status() : null; } catch (e) { st = null; }
        try { link = linkBus ? linkBus.diag() : null; } catch (e) { link = null; }
        return { instance: instanceId, themeId: "snowtale", version: version,
          mode: trial ? "trial" : mode === "ui" ? "ui" : "live", t: Date.now(),
          instances: disposed ? 0 : 1,
          tickers: counts.tickers || 0, listeners: counts.listeners || 0, textures: counts.textures || 0,
          canvases: counts.canvases || 0, audioContexts: counts.audioContexts || 0, phase: phase,
          scene: st ? st.status : null, sceneReason: st ? st.reason : null, appearance: st ? st.appearance : null,
          dropped: unknownMessages, generation: generation,
          ai: st ? st.ai : null, events: st ? st.events : null,
          eventDrops: { stale: eventDrops.stale, seq: eventDrops.seq, shape: eventDrops.shape },
          /* IF-v1.1 §B／§C／IF-v2 §G 诊断字段：策略实到档与原因、冰场相位、link 丢弃账、天气三键（有界纯数据）。 */
          policyLevel: link ? link.policyLevel : 0, policyReason: link ? link.policyReason : null,
          rinkPhase: link ? link.rinkPhase : "waiting",
          weatherScene: link ? link.weatherScene : "legacy",
          linkDrops: { stale: linkDrops.stale, seq: linkDrops.seq, shape: linkDrops.shape },
          /* IF-R2.0 §4a：唤醒实计（累计整数，现算快照；调用方拿副本，改不动内部账）。 */
          wakes: { scheduled: wakes.scheduled, fired: wakes.fired, draw: wakes.draw, layout: wakes.layout,
            workerTicks: wakes.workerTicks, audio: wakes.audio, ipc: wakes.ipc },
          drawBackends: { canvas: wakesBackends.canvas, webgl: wakesBackends.webgl } };
      };
    diag.__zuInstance = instanceId;
    /* 登记表按实例 id 键（IF-v1 §3.1）；不存在则建为无原型对象，已有别人的键一律不动。
     * themeId 键（旧消费者）与 instance 键共用同一个现算函数。 */
    window.__raxThemeDiags = window.__raxThemeDiags && typeof window.__raxThemeDiags === "object" ? window.__raxThemeDiags : Object.create(null);
    window.__raxThemeDiags.snowtale = diag;
    window.__raxThemeDiags[instanceId] = diag;
    ZU_THEME_INSTANCE_DIAGS[instanceId] = diag;
    window.__raxThemeDiag = diag;
  } catch (e) { }
  return {
    handle: function (message) {
      try { return handle(message); } catch (e) { sendStatus("degraded", "handler_error"); return false; }
    },
    dispose: function () { dispose("api"); }
  };
}
