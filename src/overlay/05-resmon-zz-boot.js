/* src/overlay/05-resmon-zz-boot.js —— 资源中心门面：既有分片只调用这里（帧入口、对账拍、采样意愿、设置钩子、统一销毁）；文件名的 zz 保证排在其余 05-resmon-* 分片之后 */
  /* ---------- 资源中心门面。
   * 00/06/07/09/11/12 分片里的钩子一律 typeof 守卫后调用本文件的函数；本文件再分派到各模块，
   * 每一步自带 try/catch——资源中心任何异常都不得外溢到既有统计链。 */
  var zuRcBootSig = "";
  var zuRcBootConflictAt = 0;
  var zuRcBootConflict = null;
  var zuRcBootGenSig = null;         // store 换代签名（sid 列表 + pane generation 列表）；null = 未计算
  var zuRcBootScan = null;           // 主进程静态安装痕迹 { since, signals: [...] }（m-1，resmon-lagfix-scan）
  var zuRcBootScanPending = false;   // 静态扫描在途标记（8s 超时兜底清除）
  var zuRcBootScanTimer = null;      // 8s 兜底定时器句柄（dispose 一并清，不留残留句柄）
  var zuRcBootScanSeq = 0;           // 静态扫描请求序号（迟到旧拍回调按序号丢弃，不覆写最新证据）
  var zuRcBootPaneSeq = new WeakMap(); // pane 根元素 → 递增序号（节点重建换新实例即换新序号，MINOR 2）
  var zuRcBootPaneNext = 1;
  function zuRcNormalizeCfg(raw) { return zuRcRegNormalize(raw); }
  function zuRcMobile() { try { return window.__zusageMobileMode === true; } catch (e) { return false; } }
  /* 资源中心总开关 = cfg.enabled（2026-11-29 起与状态条「系统状态」格的开关 state.show.sysmon 分开，两套可并行显示） */
  function zuRcMasterOn() { try { var c = zuRcCfg(); return !!(c && c.enabled === true); } catch (e) { return false; } }
  /* 顶栏展示「当前项目卷」用的项目路径：只取当前可见的本地 pane（无远端身份且有工作区路径），
   * 远端 / 带工作区身份的分栏不提供——绝不以全局 last-session 推断。 */
  function zuRcActiveProjectPath() {
    for (var i = 0; i < instances.length; i++) {
      try {
        var inst = instances[i];
        if (!inst || typeof inst.getScope !== "function") continue;
        var sc = inst.getScope();
        if (sc && sc.sid && !sc.identity && sc.workspacePath) return sc.workspacePath;
      } catch (e) { }
    }
    return "";
  }
  function zuRcWantsSamples() {
    if (zuRcMobile() || (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) || !zuRcMasterOn()) return false;
    if (typeof zuRcTopWants === "function" && zuRcTopWants().want) return true;
    return !!(typeof zuRcTipWants === "function" && zuRcTipWants().want);
  }
  function zuRcWantsDetails() {
    var a = typeof zuRcTopWants === "function" ? zuRcTopWants() : null;
    var b = typeof zuRcTipWants === "function" ? zuRcTipWants() : null;
    return !!(a && a.details || b && b.details);
  }
  /* store 换代签名（R2-B 兜底 + MINOR 2）：遍历 instances 取 sid + 全部 pane 根的
   * 「节点序号:data-session-generation」拼短串——≤ 实例/pane 数次属性读 + WeakMap 查询、
   * 无几何读取、无 MutationObserver 依赖。节点序号经 WeakMap 给每个 pane 根元素分配递增
   * 值：宿主重建 pane 节点（同 sid 同 generation、store 换实例）时签名仍变化，驱动重装。
   * 任一 store 类补丁在位才计算（全关恒空串，零 DOM 读）。 */
  function zuRcStoreGenSig() {
    var parts = [];
    try {
      if (typeof instances !== "undefined" && instances && typeof instances.length === "number") {
        for (var i = 0; i < instances.length; i++) {
          var inst = instances[i];
          if (!inst || typeof inst.getScope !== "function") continue;
          var sc = null;
          try { sc = inst.getScope(); } catch (eS) { sc = null; }
          parts.push(String((sc && sc.sid) || ""));
        }
      }
    } catch (eI) { }
    try {
      var nodes = typeof document === "object" && document && document.querySelectorAll ? document.querySelectorAll("div[data-session-pane-root]") : null;
      if (nodes) {
        for (var j = 0; j < nodes.length; j++) {
          var g = "", idx = 0;
          try { g = nodes[j].getAttribute("data-session-generation") || ""; } catch (eG) { }
          try {
            idx = zuRcBootPaneSeq.get(nodes[j]) || 0;
            if (!idx) { idx = zuRcBootPaneNext++; zuRcBootPaneSeq.set(nodes[j], idx); }
          } catch (eN) { idx = 0; }
          parts.push(idx ? idx + ":" + g : g);
        }
      }
    } catch (eQ) { }
    return parts.join("|");
  }
  /* 主进程静态安装痕迹：30 秒检测拍随行发一次
   * resmon-lagfix-scan（插件登记 zcode-lagfix@、app.asar 注入行、运行目录运行件、.lagfix-optout/
   * pending/锁；settings.json 镜像在渲染端 localStorage 信号里已覆盖）。单在途；8 秒未回清在途标记
   * （定时器结算即清 + unref）；整包失败/超时/旧主进程不认识该动作 → 本拍不计静态证据，下一拍重试，
   * 不虚报冲突；单项读取失败（null）由下方按「存在（未知）」计（fail-closed）。 */
  function zuRcBootScanRequest() {
    if (zuRcMobile() || (typeof supportsFeature === "function" && !supportsFeature("systemStatus")) || typeof pluginRequest !== "function" || zuRcBootScanPending) return;
    zuRcBootScanPending = true;
    var seq = ++zuRcBootScanSeq;   // MINOR 3：回调携带请求序号，仅接受最新一拍
    var done = false;
    var finish = function () {
      if (done) return;
      done = true;
      zuRcBootScanPending = false;
      if (zuRcBootScanTimer) { try { clearTimeout(zuRcBootScanTimer); } catch (e) { } zuRcBootScanTimer = null; }
    };
    try {
      zuRcBootScanTimer = setTimeout(function () { zuRcBootScanTimer = null; finish(); }, 8000);
      if (zuRcBootScanTimer && typeof zuRcBootScanTimer === "object" && typeof zuRcBootScanTimer.unref === "function") zuRcBootScanTimer.unref();
    } catch (eT) { zuRcBootScanTimer = null; }
    try {
      pluginRequest("resmon-lagfix-scan", {}, function (res) {
        try {
          if (seq !== zuRcBootScanSeq) return;   // 迟到的旧拍回调：一律丢弃，不覆写当前证据
        } catch (eSeq) { return; }
        finish();
        try {
          if (stale()) return;
          /* MINOR 4：只有 ok:true 才替换 zuRcBootScan——整包失败/unknown action/超时保留上一次
           * 成功拿到的静态证据（标 stale 语义由消费方按旧 since 呈现），冲突不因失败一拍熄灭。 */
          if (res && res.ok === true) {
            var list = [];
            var items = [["installed", res.installed], ["pending", res.pending], ["optout", res.optout], ["asar-marked", res.asarMarked]];
            for (var i = 0; i < items.length; i++) {
              if (items[i][1] === false) continue;
              list.push({
                kind: "static-" + items[i][0],
                detail: items[i][1] === true
                  ? L("静态安装痕迹命中：", "static install trace hit: ") + items[i][0]
                  : L("静态项不可读，按存在（未知）计入：", "static item unreadable, counted as present (unknown): ") + items[i][0],
              });
            }
            zuRcBootScan = { since: Date.now(), signals: list };
          }
          /* 非 ok:true（整包失败 / unknown action / 无回包形状）不写 zuRcBootScan：保留上一次
           * 成功拿到的静态证据（stale），冲突不因失败一拍熄灭；在途标记已由 finish() 释放。 */
        } catch (eP) { }
      });
    } catch (eReq) { finish(); }
  }
  /* 静态证据只读出口（05-resmon-report 的 zuRcLagfixDetect 并入点；boot 分片缺席时消费方静默跳过） */
  function zuRcBootScanGet() { return zuRcBootScan; }
  /* 观测器与补丁随配置同步：签名不变零开销（只剩一次小签名计算）；外部 lagfix 只读检测 30 秒一次，结果变化即重同步补丁。
   * 检测入口抛错按 probe-error 形状计入（fail-closed，绝不按「确认无外部」清冲突）。
   * 签名未变但 store 脏标记为真（M3 会话切换换 store）或换代签名变化（R2-B 兜底，不依赖 sid MO）
   * 时仍强制跑一次 zuPatchSync。
   * 触发点有两个：帧入口 zuRcOnFrame 与对账拍 zuRcTick。只有帧入口时总开关关不掉观测——关总开关即退订，
   * 主进程只给 want=true 的窗口推帧，「停用」永远等不到帧（2026-11-29 真机验收后夹具复现：观测器一直跑到
   * 下一帧才停）。对账拍每 600ms 补调一次：关总开关后至多一拍内停用，配置变更也不再依赖下一帧。
   * 对账拍在总开关关着时也会走到这里，所以外部 lagfix 的 30 秒检测拍只在总开关开时发：关着时没有补丁能在位，
   * 用不上冲突态；也不能让从不开资源中心的用户在启动时平白挨一次 resmon-lagfix-scan（主进程读 asar 约 200ms）。 */
  function zuRcSyncModules() {
    var cfg = zuRcCfg(), now = Date.now(), sig, signals = null, master = zuRcMasterOn();
    if (master && now - zuRcBootConflictAt > 30000) {
      zuRcBootConflictAt = now;
      try { if (typeof zuRcLagfixDetect === "function") signals = zuRcLagfixDetect(); } catch (e) { signals = { since: Date.now(), signals: [{ kind: "probe-error" }] }; }
      zuRcBootConflict = signals;
      if (typeof zuPatchExternal === "function") { try { zuPatchExternal(signals); } catch (e) { } }
      zuRcBootScanRequest();
    }
    try {
      sig = JSON.stringify([master ? 1 : 0, cfg.observe, cfg.collectSec, cfg.thresholds.warnMs, cfg.thresholds.badMs,
        cfg.observations, cfg.protectionMode, cfg.patches, cfg.throttleMs, !!zuRcBootConflict]);
    } catch (e) { sig = ""; }
    var genSig = "";
    try {
      /* 换代签名只在总开关开时算：关着时没有 store 类补丁能在位，对账拍每拍去数 pane 节点是白花 */
      genSig = (master && typeof zuPatchWants === "function" && (zuPatchWants("throttle") || zuPatchWants("bigSession") || zuPatchWants("pace") || zuPatchWants("backfill") || zuPatchWants("switchGuard"))) ? zuRcStoreGenSig() : "";
    } catch (eGen) { genSig = ""; }
    var genChanged = genSig !== zuRcBootGenSig;
    zuRcBootGenSig = genSig;
    if (sig === zuRcBootSig) {
      var storeDirty = false;
      try { storeDirty = typeof zuPatchTakeStoreDirty === "function" ? !!zuPatchTakeStoreDirty() : false; } catch (eDirty) { storeDirty = false; }
      /* adaptive 的状态行要跟上帧样本新鲜度（样本过期时装的层，醒来后自己对账回 applied；转后台后回落）：
         只在请求了 adaptive 且上一次同步写过它的「已生效 / 帧观测不可用」时才读一次样本，稳定时不触发同步 */
      var adaptiveStale = false;
      try { adaptiveStale = typeof zuPatchAdaptiveStatusStale === "function" && zuPatchAdaptiveStatusStale() === true; } catch (eAd) { adaptiveStale = false; }
      if (!storeDirty && !genChanged && !adaptiveStale) return;
    }
    zuRcBootSig = sig;
    if (typeof zuPerfSync === "function") { try { zuPerfSync(); } catch (e) { FATAL.perfSyncErr = String((e && e.message) || e); } }
    if (typeof zuPatchSync === "function") { try { zuPatchSync(); } catch (e) { FATAL.patchSyncErr = String((e && e.message) || e); } }
  }
  /* 帧入口（00 分片 __zusageSysmon 写完 V1 后调用） */
  function zuRcOnFrame(frame) {
    if (stale() || zuRcMobile()) return;
    var ipcT0 = nowMs();
    try {
      zuRcExpose();
      var collectT0 = nowMs();
      zuRcStoreOnFrame(frame);
      if (typeof zuPerfMark === "function") zuPerfMark("collect", nowMs() - collectT0);
      zuRcSyncModules();
      zuRcTopSync();
      zuRcSettingsLive(nowMs());
    } catch (e) { FATAL.rcFrameErr = String((e && e.stack) || e); }
    if (typeof zuPerfMark === "function") zuPerfMark("ipc", nowMs() - ipcT0);
  }
  /* 对账拍（12 分片 heavy() 末尾，600ms）：顶栏内部自带 250ms 节流 + 24px 迟滞。
   * 模块同步排在顶栏对账之前：关总开关后已经没有帧，观测 / 补丁的停用只能靠这一拍；顶栏那一步出什么错都不该挡住它。 */
  var zuRcBootTipOn = false;   /* Tooltip 开态缓存：翻转沿才付一次 kick（空载退避的 ≤600ms 恢复出口） */
  function zuRcTick() {
    if (stale() || zuRcMobile()) return;
    try {
      zuRcExpose(); zuRcSyncModules(); zuRcTopSync(); zuRcSettingsLive(nowMs());
      if (typeof zuRcTipIsOpen === "function") {
        var tipOn = zuRcTipIsOpen() === true;
        if (tipOn !== zuRcBootTipOn) { zuRcBootTipOn = tipOn; if (typeof zuPerfRafKick === "function") zuPerfRafKick(); }
      }
    } catch (e) { FATAL.rcTickErr = String((e && e.stack) || e); }
  }
  function nowMs() { return typeof perfMs === "function" ? perfMs() : Date.now(); }
  /* 插件自身任务插桩（perf-observe.md（git 历史），plans/03 §1「插件内部任务」）：包一层只计墙钟耗时的壳，
   * 原函数体一字不改；观测模块缺席时原样返回。墙钟耗时不是 CPU 时间。 */
  function zuRcMarked(name, fn) {
    if (typeof fn !== "function" || typeof zuPerfMark !== "function" || typeof perfMs !== "function") return fn;
    var shell = {};
    shell[name] = function () {
      var t0 = perfMs();
      try { return fn.apply(this, arguments); } finally { zuPerfMark(name, perfMs() - t0); }
    };
    return shell[name];
  }
  var zuRcBootSetSyncAt = 0;
  /* ⚙ 面板的「资源与性能中心」分区在可视区内时随拍回填（≤ 1 次/秒；输入焦点与滚动由设置模块自行保持） */
  function zuRcSettingsLive(now) {
    if (typeof zuRcSetSync !== "function" || typeof document === "undefined") return;
    var sec = null;
    try { sec = document.querySelector('.zusage-panel.open .zu-settings-section[data-sec="resmon"]'); } catch (eQ) { sec = null; }
    var visible = !!(sec && !sec.hidden);
    if (typeof zuRcSetPanelOnSet === "function") zuRcSetPanelOnSet(visible);   /* 设置页 = 消费者：可见即申请全范围采样，离开即收回 */
    if (now - zuRcBootSetSyncAt < 1000 || !visible) return;
    zuRcBootSetSyncAt = now;
    zuRcSetSync(sec);
  }
  /* 本地诊断 / 验收句柄（QA harness 与排障用，与 window.__zusageDiag 同类；不是遥测、不自动开启任何功能）：
   * 只读访问 + 与设置面板等价的配置入口；热更新后由新代际替换。 */
  function zuRcExpose() {
    try {
      if (window.__zusageRc && window.__zusageRc.gen === MY_GEN) return;
      Object.defineProperty(window, "__zusageRc", { configurable: true, enumerable: false, writable: true, value: {
        gen: MY_GEN,
        cfg: function () { return zuRcCfg(); },
        setCfg: function (patch) { return zuRcSetCfg(patch); },
        master: function (on) {   // 资源中心总开关，与设置面板「启用资源与性能中心」等价；不碰 state.show.sysmon（那是状态条「系统状态」格的开关）。
          // 不传参数只读：此前 !!on 把缺省参数当 false 写回，只想读状态的 QA 调用会把总开关关掉（2026-11-30）
          try { if (on !== undefined && typeof zuRcSetCfg === "function") zuRcSetCfg({ enabled: !!on }); } catch (e) { }
          return zuRcMasterOn();
        },
        store: function () { return zuRcStoreGet(); },
        sample: function (id, scope) { return zuRcStoreSample(id, scope); },
        view: function (id, scope, ctx) { return zuRcStoreView(id, scope, ctx || {}); },
        tip: function (selector, tab, metricId, pin) {
          var el = document.querySelector(selector);
          if (!el) return false;
          zuRcTipShow(el, tab || "overview", metricId || "", pin !== false);
          return true;
        },
        tipHide: function () { zuRcTipHide(); },
        topSync: function () { zuRcTopSync(); },
        mounted: function () { return zuRcMounted(); },
        patches: function () { return typeof zuPatchStatus === "function" ? zuPatchStatus() : null; },
        /* 只读适用性探测：按需调用，绝不安装/包装/写属性/改配置；
         * 主会话真机验收前经 Runtime.evaluate 调它取全部补丁的 {patchId, applicable, detail}。 */
        patchProbes: function () { try { return typeof zuPatchProbesAll === "function" ? zuPatchProbesAll() : null; } catch (ePr) { return null; } },
        conflict: function () { return typeof zuPatchConflict === "function" ? zuPatchConflict() : null; },
        perf: function () { return zuRcStorePerf(); },
        report: function () { return typeof zuRcReportText === "function" ? zuRcReportText() : null; },
        lagfix: function () { return typeof zuRcLagfixDetect === "function" ? zuRcLagfixDetect() : null; }
      } });
    } catch (e) { }
  }
  function zuRcMounted() {
    try { return !!(typeof zuRcTopMounted === "function" && zuRcTopMounted()); } catch (e) { return false; }
  }
  function zuRcSettingsHtml() {
    try { return typeof zuRcSetHtml === "function" ? zuRcSetHtml() : ""; } catch (e) { FATAL.rcSetErr = String((e && e.message) || e); return ""; }
  }
  function zuRcSettingsChange(el) {
    try { return typeof zuRcSetChange === "function" ? zuRcSetChange(el) : false; } catch (e) { FATAL.rcSetErr = String((e && e.message) || e); return false; }
  }
  function zuRcSettingsClick(el) {
    try { return typeof zuRcSetClick === "function" ? zuRcSetClick(el) : false; } catch (e) { FATAL.rcSetErr = String((e && e.message) || e); return false; }
  }
  function zuRcSettingsSync(panel) {
    try { if (typeof zuRcSetSync === "function") zuRcSetSync(panel); } catch (e) { FATAL.rcSetErr = String((e && e.message) || e); }
  }
  function zuRcDispose() {
    var fns = ["zuRcTipDispose", "zuRcSetDispose", "zuRcTopDispose", "zuPatchDispose", "zuPerfStop", "zuRcStoreDispose"], i;
    for (i = 0; i < fns.length; i++) {
      try {
        if (fns[i] === "zuRcTipDispose" && typeof zuRcTipDispose === "function") zuRcTipDispose();
        else if (fns[i] === "zuRcSetDispose" && typeof zuRcSetDispose === "function") zuRcSetDispose();
        else if (fns[i] === "zuRcTopDispose" && typeof zuRcTopDispose === "function") zuRcTopDispose();
        else if (fns[i] === "zuPatchDispose" && typeof zuPatchDispose === "function") zuPatchDispose();
        else if (fns[i] === "zuPerfStop" && typeof zuPerfStop === "function") zuPerfStop();
        else if (fns[i] === "zuRcStoreDispose" && typeof zuRcStoreDispose === "function") zuRcStoreDispose();
      } catch (e) { }
    }
    zuRcBootSig = "";
    zuRcBootConflict = null;
    zuRcBootConflictAt = 0;
    zuRcBootGenSig = null;
    zuRcBootPaneSeq = new WeakMap();
    zuRcBootPaneNext = 1;
    zuRcBootScan = null;
    zuRcBootScanPending = false;
    try { if (zuRcBootScanTimer) clearTimeout(zuRcBootScanTimer); } catch (eScanT) { }
    zuRcBootScanTimer = null;
    try { if (window.__zusageRc && window.__zusageRc.gen === MY_GEN) delete window.__zusageRc; } catch (e) { }   // 不把旧代闭包留在 window 上
  }
  /* 挂进既有的代际清理链：00 分片在新代注入首行调用 window.__zusageDispose()——先撤本代顶栏 / Tooltip /
   * 观测器 / 补丁，再走上一环（disposeOverlay）。顶层唯一语句，不读其它模块的顶层变量。
   * 03 分片的 disposeOverlay 只在「链顶是自己」时删 window 句柄；本包装恒为链顶，所以由这里复刻同款自删（O8）——
   * 仍有第三方包在本包装之上时不删，与基线语义一致。 */
  (function () {
    var prevDispose = window.__zusageDispose;
    var rcDispose = function () {
      try { zuRcDispose(); } finally {
        try { if (prevDispose) prevDispose(); } finally {
          if (window.__zusageDispose === rcDispose) {
            try {
              delete window.__zusageDispose;
              delete window.__zusageUpdate;
              delete window.__zusagePluginUpdate;
              delete window.__zusagePluginResult;
              delete window.__zusageGitState;
              delete window.__zusageDeliverTurnText;
              delete window.__zusageSidWs;
              delete window.__zusagePaneScopes;
              window.__zusageOverlay = false;
            } catch (e) { }
          }
        }
      }
    };
    window.__zusageDispose = rcDispose;
  })();
  /* 顶层第二句（此时注册表分片的 var 已赋值）：把 00 分片顶层读进来的配置升级到 schema v2。
   * 00 分片顶层求值时注册表的 var 还没赋值，loadSysmonCfg 只能走 V1 归一化——它返回的是只含 8 个 V1 键的新对象，
   * V2 键（总开关 enabled / 皮肤 / 范围 / 观测 / 补丁 / 指标排序…）全被剥掉。所以这里必须回 localStorage 重读原文
   * 再交给 V2 归一化，V2 键才留得下来（2026-11-29 审查发现：此前每次注入 V2 键都回默认——总开关每次热重载 / 重启
   * 被打回关，「v2 缺 enabled 按开迁移」永不生效）。00 顶层那句与本句之间没有任何对 sysmonCfg 的写入，重读是安全的；
   * 读不到 LS（切片沙箱）或原文损坏时退回用内存里的 V1 对象升级：旧键旧值原样带走、新增项按默认。
   * 失败只保留 V1 配置不外溢。 */
  (function () {
    try {
      if (typeof zuRcRegNormalize === "function" && state && state.sysmonCfg && state.sysmonCfg.schemaVersion !== 2) {
        var rawBoot = state.sysmonCfg;
        try { if (typeof ls === "function" && typeof LS !== "undefined" && LS && LS.sysmonCfg) rawBoot = JSON.parse(ls(LS.sysmonCfg, "null")); } catch (eLs) { rawBoot = state.sysmonCfg; }
        state.sysmonCfg = zuRcRegNormalize(rawBoot);
      }
    } catch (e) { }
  })();
