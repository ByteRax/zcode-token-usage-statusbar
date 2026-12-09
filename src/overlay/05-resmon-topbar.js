/* src/overlay/05-resmon-topbar.js —— 资源中心顶部组件：宿主顶栏锚点对账挂载、三皮肤渲染、密度/自动折叠、范围菜单与 +N 菜单。
 * 接口：zuRcTopSync / zuRcTopMounted / zuRcTopWants / zuRcTopDispose。
 * 数据全部来自 zuRcStoreView(id, scope, ctx)；锚点 = header[data-testid="workspace-header"] > div > div:last-child
 * 首子节点之前（margin-right:8px、自身 no-drag），React 会挤位/清除 → 周期对账（600ms heavy 拍 + 本模块一个
 * ResizeObserver 与一个 MutationObserver，不新增 window resize/scroll）。宿主顶栏内容盒只有 32px：皮肤 A 高 30px。 */
var ZU_RC_TOP_CSS =
  ".zu-rc-root{-webkit-app-region:no-drag;margin-right:8px;flex:0 0 auto;align-self:center;display:flex;max-width:100%;" +
  "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
  "font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.2;color:var(--zu-ui-c-text,var(--color-foreground,#e2e2e2));}" +
  ".zu-rc-monitor{display:flex;align-items:stretch;gap:0;box-sizing:border-box;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));" +
  "border-radius:8px;height:28px;padding:2px 4px;background:var(--zu-ui-c-bg,var(--color-background,#171717));white-space:nowrap;max-width:100%;overflow:hidden;}" +
  ".zu-rc-skin-A.zu-rc-monitor{height:30px;}" +
  ".zu-rc-iconly.zu-rc-monitor{height:26px;padding:2px 5px;border-radius:7px;}" +
  ".zu-rc-root button{-webkit-app-region:no-drag;appearance:none;-webkit-appearance:none;box-sizing:border-box;background:transparent;border:0;" +
  "color:inherit;font:inherit;line-height:inherit;padding:2px 6px;margin:0;display:flex;align-items:center;gap:4px;border-radius:4px;cursor:pointer;}" +
  ".zu-rc-root button:focus-visible{outline:1px solid var(--zu-ui-c-border,var(--color-border,#888));outline-offset:-1px;}" +
  ".zu-rc-scope + .zu-rc-metric,.zu-rc-legend + .zu-rc-metric,.zu-rc-metric + .zu-rc-metric{border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));border-top-left-radius:0;border-bottom-left-radius:0;}" +
  ".zu-rc-mico{display:inline-flex;flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}" +
  ".zu-rc-mico svg,.zu-rc-legend svg,.zu-rc-ovf svg{width:13px;height:13px;}.zu-rc-scope svg{width:12px;height:12px;}" +
  ".zu-rc-scope-text{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));}" +
  ".zu-rc-legend{flex-direction:column;justify-content:center;gap:0;}" +
  ".zu-rc-leg-row{display:block;font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));line-height:1.15;text-align:left;}" +
  ".zu-rc-legend-inline{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));}" +
  ".zu-rc-mstack{display:flex;flex-direction:column;gap:1px;line-height:1.2;justify-content:center;min-width:0;}" +
  ".zu-rc-mpair{display:flex;align-items:baseline;gap:4px;}" +
  ".zu-rc-lab{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}" +
  ".zu-rc-val,.zu-rc-sep{white-space:nowrap;}" +
  ".zu-rc-val{font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:600;font-variant-numeric:tabular-nums;}" +
  ".zu-rc-sep{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}" +
  ".zu-rc-track{position:relative;flex:0 0 auto;height:2px;border-radius:2px;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));max-width:90px;overflow:hidden;margin-top:1px;}" +
  ".zu-rc-track i{position:absolute;left:0;top:0;bottom:0;border-radius:2px;background:currentColor;display:block;}" +
  ".zu-rc-ovf{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));background:var(--color-background-secondary,rgba(127,127,127,.18));border-radius:4px;padding:2px 5px;margin:0 2px;align-self:center;}" +
  ".zu-rc-muted{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}" +
  ".zu-rc-green{color:#40bd83;}.zu-rc-yellow{color:#e5b94e;}.zu-rc-red{color:#ed6666;}.zu-rc-dim{color:#8b8b8b;}.zu-rc-blue{color:#82aaff;}.zu-rc-purple{color:#c0a2ed;}" +
  ".zu-light .zu-rc-green{color:#087a4c;}.zu-light .zu-rc-yellow{color:#916400;}.zu-light .zu-rc-red{color:#bd3538;}" +
  ".zu-light .zu-rc-blue{color:#315fb9;}.zu-light .zu-rc-purple{color:#7c4ab1;}.zu-light .zu-rc-dim{color:#6b6b6b;}" +   // 浅色下弱化文字也要 ≥ 4.5:1（#8b8b8b 在 #fafafa 上只有 3.26:1）
  ".zu-rc-density-compact .zu-rc-lab,.zu-rc-density-minimal .zu-rc-lab," +
  ".zu-rc-density-compact .zu-rc-track,.zu-rc-density-minimal .zu-rc-track{display:none;}" +
  ".zu-rc-density-compact button{padding:2px 4px;}.zu-rc-density-minimal button{padding:2px 3px;}" +
  ".zu-rc-density-minimal .zu-rc-scope-text{display:none;}" +
  ".zu-rc-density-minimal .zu-rc-leg-row,.zu-rc-density-minimal .zu-rc-legend-inline{font-size:max(8px,calc(var(--ui-font-size,14px) - 6px));}" +
  ".zu-rc-menu{position:fixed;z-index:2147483000;-webkit-app-region:no-drag;box-sizing:border-box;min-width:150px;max-width:300px;max-height:60vh;overflow:auto;" +
  "padding:4px;border:1px solid var(--color-popover-border,var(--color-border,rgba(128,128,128,.3)));border-radius:8px;background:var(--zu-ui-c-bg,var(--color-background,#202020));" +
  "box-shadow:0 6px 20px rgba(0,0,0,.25);font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);" +
  "font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.3;color:var(--zu-ui-c-text,var(--color-foreground,#e2e2e2));}" +
  ".zu-rc-menu-title{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));padding:2px 6px 4px;white-space:nowrap;}" +
  ".zu-rc-menu button{display:flex;align-items:center;gap:6px;width:100%;text-align:left;background:transparent;border:0;color:inherit;font:inherit;" +
  "padding:4px 6px;border-radius:5px;cursor:pointer;white-space:nowrap;}" +
  ".zu-rc-menu button:hover{background:var(--color-background-secondary,rgba(127,127,127,.16));}" +
  ".zu-rc-menu button:focus-visible{outline:1px solid var(--zu-ui-c-border,var(--color-border,#888));outline-offset:-1px;}" +
  ".zu-rc-menu svg{width:13px;height:13px;flex:0 0 auto;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a0a0a0));}" +
  ".zu-rc-menu .zu-rc-grow{flex:1 1 auto;min-width:8px;overflow:hidden;text-overflow:ellipsis;}" +
  ".zu-rc-menu .zu-rc-sel{background:var(--color-background-secondary,rgba(127,127,127,.12));}" +
  ".zu-rc-menu .zu-rc-menu-val{font-variant-numeric:tabular-nums;font-weight:600;}";
/* 几何常量：下限沿用 demo 语义；标题最小安全宽 200px 与边距 28px 为宿主实测
 * （02-host-contract §2：拖拽行 p-2、右组 180px、标题簇 min-w-0 可收缩，挤压优先牺牲标题）。
 * 可用宽度不封顶（2026-11-29 用户决定：有空间就不折叠）。此前沿用 demo 的 620px 上限：2560px 宽的窗口上组件
 * 被卡在 620px、折掉 2 项，标题与组件之间却空着 1110px。标题预留与边距照旧，宽窗口上会话标题不会被挤穿。 */
var ZU_RC_TOP_MIN_AVAIL = 27, ZU_RC_TOP_TITLE_MIN = 200, ZU_RC_TOP_MARGIN = 28;
var ZU_RC_TOP_TITLE_FLOOR = 48;   // 标题挤压下限：常规档位为标题预留 TITLE_MIN；最后一级图标入口只要求不把标题挤到下限以下（designs/11：360px 仍有图标入口）
var zuRcTopRoot = null, zuRcTopMon = null, zuRcTopLead = null, zuRcTopOvf = null, zuRcTopOvfTxt = null;
var zuRcTopItems = [];
var zuRcTopHidden = [], zuRcTopScopes = [], zuRcTopDensity = "full";
var zuRcTopIconMode = false, zuRcTopForced = false, zuRcTopVisible = false;
var zuRcTopAvail = 0, zuRcTopAvailNarrow = 0, zuRcTopDecidedAt = -1, zuRcTopDirty = true, zuRcTopCfgSig = "";
var zuRcTopGeomDirty = true;   /* 宽度可能变化的信号：初值、重挂插入、ResizeObserver 回调置位，run 消费后清零 */
var zuRcTopWhy = "pending";   /* 最近一次决策的结论：pending（还没决策过）/ mounted / no-anchor / narrow。总开关、位置、整窗远端、指标全关、配置读不到不靠它——zuRcTopStatus 按当前配置现算，开关刚翻转时读不到过时的原因 */
var zuRcTopSyncAt = 0, zuRcTopSyncTimer = 0;
var zuRcTopMenuEl = null, zuRcTopMenuKind = "", zuRcTopMenuAnchor = null, zuRcTopMenuSig = "";
var zuRcTopRO = null, zuRcTopMO = null, zuRcTopDocOn = false;
var zuRcTopStoreFn = null, zuRcTopStoreBound = false;
function zuRcTopAlive() {
  return !stale() && window.__zusageMobileMode !== true;
}
function zuRcTopCfgSafe() {
  try { if (typeof zuRcCfg === "function") return zuRcCfg() || null; } catch (e) { }
  return null;
}
function zuRcTopIconSvg(name) {
  try { if (typeof zuRcIcon === "function") return zuRcIcon(name, "") || ""; } catch (e) { }
  return "";
}
function zuRcTopEsc(s) {
  try { if (typeof zuRcEsc === "function") return zuRcEsc(s); } catch (e) { }
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function zuRcTopName(def) {
  return state && state.lang === "en" ? (def.en || def.zh) : (def.zh || def.en);
}
function zuRcTopShort(def) {
  return state && state.lang === "en" ? (def.shortEn || def.en || def.zh) : (def.short || def.zh);
}
function zuRcTopFull(def) {
  return state && state.lang === "en" ? (def.en || def.zh) : (def.zh || def.short || def.en);
}
function zuRcTopScopeDefOf(id) {
  try {
    if (typeof zuRcScopeDef === "function") return zuRcScopeDef(id);
    if (typeof ZU_RC_SCOPES !== "undefined" && ZU_RC_SCOPES) {
      for (var i = 0; i < ZU_RC_SCOPES.length; i++) if (ZU_RC_SCOPES[i].id === id) return ZU_RC_SCOPES[i];
    }
  } catch (e) { }
  return { id: id, zh: id, short: id, en: id, shortEn: id, icon: "monitor" };
}
function zuRcTopMetricDefOf(id) {
  try {
    if (typeof zuRcMetricDef === "function") { var d = zuRcMetricDef(id); if (d) return d; }
    if (typeof ZU_RC_METRICS !== "undefined" && ZU_RC_METRICS) {
      for (var i = 0; i < ZU_RC_METRICS.length; i++) if (ZU_RC_METRICS[i].id === id) return ZU_RC_METRICS[i];
    }
  } catch (e) { }
  return { id: id, zh: id, en: id, icon: id };
}
/* ---- 入口：幂等对账（内部 250ms 节流，几何判定带 24px 双向迟滞） ---- */
function zuRcTopSync() {
  if (window.__zusageMobileMode === true) { zuRcTopTeardown(); return; }   // 移动端不渲染设置分区，状态行不可达
  if (stale()) return;
  /* 未启用零开销：总开关关时不进节流、不留定时器（曾挂载过才拆一次）。
   * 节流定时器只能为「确实要重判几何」而存在——否则功能关闭时每次对账拍都会留一个 250ms 尾随定时器。 */
  var cfg0 = zuRcTopCfgSafe();
  if (!cfg0 || !zuRcMasterOn()) {
    if (zuRcTopRoot) { zuRcTopTeardown(); }
    return;   // 这条出口不经过 zuRcTopRun，也不写原因码：总开关 / 配置读不到由 zuRcTopStatus 按当前配置现算 */
  }
  var now = Date.now();
  var wait = 250 - (now - zuRcTopSyncAt);
  if (wait > 0) {
    if (!zuRcTopSyncTimer) {
      zuRcTopSyncTimer = setTimeout(function () {
        zuRcTopSyncTimer = 0;
        if (zuRcTopAlive()) { zuRcTopSyncAt = Date.now(); zuRcTopRun(); }
      }, wait + 1);
    }
    return;
  }
  zuRcTopSyncAt = now;
  zuRcTopRun();
}
function zuRcTopMounted() {
  return !!(zuRcTopVisible && zuRcTopRoot && zuRcTopRoot.isConnected !== false && zuRcTopRoot.parentNode);
}
function zuRcTopStatus() {   /* 设置页用：只读，不触发任何挂载决策、不量几何 */
  if (zuRcTopMounted()) return { why: "mounted", mounted: true };
  if (window.__zusageMobileMode === true) return { why: "off", mounted: false };
  var cfg = zuRcTopCfgSafe();
  if (!cfg) return { why: "unavailable", mounted: false };
  if (!zuRcMasterOn()) return { why: "off", mounted: false };
  if (zuRcTopAllRemote()) return { why: "remote", mounted: false };
  if (!zuRcTopVisibleList(cfg, zuRcTopScopesFor(cfg)).length) return { why: "empty", mounted: false };
  /* 走到这里说明按配置应该挂：没挂只可能是上一次决策的几何结论；其余（开关刚翻转、决策还没跑）一律等判定 */
  return { why: (zuRcTopWhy === "no-anchor" || zuRcTopWhy === "narrow") ? zuRcTopWhy : "pending", mounted: false };
}
function zuRcTopWants() {
  var want = zuRcTopMounted();
  if (want && !zuRcMasterOn()) want = false;
  return { want: want, details: false };
}
function zuRcTopDispose() {
  zuRcTopTeardown();
  if (zuRcTopOvfCheck) {   /* 下一帧溢出复核：dispose 即撤销，不留孤儿回调 */
    try { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(zuRcTopOvfCheck); } catch (e) { }
    try { if (typeof clearTimeout === "function") clearTimeout(zuRcTopOvfCheck); } catch (e) { }
    zuRcTopOvfCheck = 0;
  }
  if (zuRcTopSyncTimer) { clearTimeout(zuRcTopSyncTimer); zuRcTopSyncTimer = 0; }
}
/* ---- 守卫撤除（可重挂）与销毁清理 ---- */
function zuRcTopTeardown() {
  zuRcTopCloseMenu();
  if (zuRcTopRO) { try { zuRcTopRO.disconnect(); } catch (e) { } zuRcTopRO = null; }
  if (zuRcTopMO) { try { zuRcTopMO.disconnect(); } catch (e) { } zuRcTopMO = null; }
  if (zuRcTopDocOn) {
    try { document.removeEventListener("pointerdown", zuRcTopDocDown, true); } catch (e) { }
    try { document.removeEventListener("keydown", zuRcTopDocKey, true); } catch (e) { }
    zuRcTopDocOn = false;
  }
  if (zuRcTopStoreBound && zuRcTopStoreFn) {
    try { if (typeof zuRcStoreUnsubscribe === "function") zuRcStoreUnsubscribe(zuRcTopStoreFn); } catch (e) { }
  }
  zuRcTopStoreBound = false; zuRcTopStoreFn = null;
  if (zuRcTopRoot) { try { zuRcTopRoot.remove(); } catch (e) { } }
  zuRcTopRoot = null; zuRcTopMon = null; zuRcTopLead = null; zuRcTopOvf = null; zuRcTopOvfTxt = null;
  zuRcTopItems = []; zuRcTopHidden = []; zuRcTopScopes = [];
  zuRcTopIconMode = false; zuRcTopForced = false; zuRcTopVisible = false;
  zuRcTopDecidedAt = -1; zuRcTopDirty = true; zuRcTopCfgSig = ""; zuRcTopGeomDirty = true;
}
function zuRcTopDocDown(e) {
  if (stale() || !zuRcTopMenuEl) return;
  var t = e && e.target;
  if (t && zuRcTopMenuEl.contains(t)) return;
  if (t && zuRcTopMenuAnchor && typeof zuRcTopMenuAnchor.contains === "function" && zuRcTopMenuAnchor.contains(t)) return;
  zuRcTopCloseMenu();
}
function zuRcTopDocKey(e) {
  if (stale() || !zuRcTopMenuEl) return;
  var k = e && e.key;
  if (k === "Escape" || k === "Esc") {
    zuRcTopCloseMenu();
    if (e && typeof e.stopPropagation === "function") e.stopPropagation();
  }
}
function zuRcTopOnStore() {
  if (zuRcTopAlive()) zuRcTopSync();
}
/* ---- 主流程 ---- */
/* 整窗皆远端（所有带 sid 的 pane 都带工作区身份）→ 顶栏显示的是本机资源，fail-closed 不挂 */
function zuRcTopAllRemote() {
  var list = null;
  try { list = typeof instances !== "undefined" ? instances : null; } catch (e) { list = null; }
  if (!list || !list.length) return false;
  var n = 0, remote = 0;
  for (var i = 0; i < list.length; i++) {
    try {
      var inst = list[i];
      if (!inst || typeof inst.getScope !== "function") continue;
      var sc = inst.getScope();
      if (!sc || !sc.sid) continue;
      n++;
      if (sc.identity) remote++;
    } catch (e) { }
  }
  return n > 0 && remote === n;
}
function zuRcTopRun() {
  if (stale()) return;
  if (window.__zusageMobileMode === true) { zuRcTopTeardown(); return; }
  if (!zuRcMasterOn()) { zuRcTopTeardown(); return; }
  var cfg = zuRcTopCfgSafe();
  if (!cfg) { zuRcTopTeardown(); return; }
  if (zuRcTopAllRemote()) {
    zuRcTopTeardown();
    try { FATAL.rcTopRemote = 1; } catch (e) { }
    return;
  }
  try { if (FATAL.rcTopRemote) FATAL.rcTopRemote = 0; } catch (e) { }
  /* 先算可见列表：全指标关闭走隐藏入口（保留观察器与订阅），不建根不重挂，防「建根→拆」每拍循环 */
  var scopes = zuRcTopScopesFor(cfg);
  var list = zuRcTopVisibleList(cfg, scopes);
  if (!list.length) {
    zuRcTopScopes = scopes;
    zuRcTopCloseMenu();
    zuRcTopHideEntry("empty");
    return;
  }
  var anc = zuRcTopFindAnchor();
  if (!anc) {
    zuRcTopTeardown();
    zuRcTopWhy = "no-anchor";
    try { FATAL.rcAnchor = "none"; } catch (e) { }
    return;
  }
  try { if (FATAL.rcAnchor === "none") FATAL.rcAnchor = 0; } catch (e) { }
  var sig = zuRcTopCfgSigOf(cfg);
  if (sig !== zuRcTopCfgSig) { zuRcTopCfgSig = sig; zuRcTopDirty = true; }
  zuRcTopEnsureMounted(anc);
  /* 宽度变化信号只来自 ResizeObserver / 重挂插入（GeomDirty）；数据帧与 600ms 拍不做几何重测 */
  var avail = zuRcTopAvail, availMoved = false;
  if (zuRcTopGeomDirty) {
    zuRcTopGeomDirty = false;
    avail = zuRcTopAvailWidth(anc);
    zuRcTopAvail = avail;
    zuRcTopAvailNarrow = zuRcTopAvailWidth(anc, ZU_RC_TOP_TITLE_FLOOR);   // 图标入口一级的安全判定：标题不被挤到下限以下即可
    /* 迟滞按「当前形态实际依据的可用宽度」算：常规形态看 avail；图标形态 / 入口隐藏时看两者较大值
       （重挂只能经图标一级发生，常规值在钳底区间里恒 27 看不到变化，否则隐藏后永不回升、图标形态下标题被挤穿也不重判） */
    availMoved = Math.abs(zuRcTopEffAvail(avail) - zuRcTopDecidedAt) >= 24;
  }
  var need = zuRcTopDirty || zuRcTopDecidedAt < 0 || availMoved;
  if (!need) {
    /* 原地写值；刚写过值（内容可能变宽）才复核溢出——复核延到下一帧：
     * 写后同步 getBoundingClientRect 是强制回流；tabular-nums 数值等宽，正常复核为空转，仍超宽才置脏重判 */
    if (zuRcTopWriteValues(cfg)) zuRcTopArmOverflowCheck();
  }
  if (need) {
    zuRcTopDecide(cfg, avail, scopes, list);
    zuRcTopDecidedAt = zuRcTopEffAvail(avail);
    zuRcTopDirty = false;
  }
  if (zuRcTopMenuEl) zuRcTopRefreshMenu(cfg);
  zuRcTopSyncLite();
}
function zuRcTopEffAvail(avail) {
  return (zuRcTopIconMode || !zuRcTopVisible) ? Math.max(avail, zuRcTopAvailNarrow) : avail;
}
/* 溢出复核的在途句柄（rAF 优先，切片沙箱退 16ms 定时器）；teardown 撤销 */
var zuRcTopOvfCheck = 0;
function zuRcTopArmOverflowCheck() {
  if (zuRcTopOvfCheck) return;
  var run = function () {
    zuRcTopOvfCheck = 0;
    if (!zuRcTopAlive() || !zuRcTopMounted()) return;
    if (zuRcTopMeasure() > zuRcTopAvail + 1) { zuRcTopDirty = true; zuRcTopRun(); }
  };
  try {
    if (typeof requestAnimationFrame === "function") zuRcTopOvfCheck = requestAnimationFrame(run);
    else if (typeof setTimeout === "function") zuRcTopOvfCheck = setTimeout(run, 16);
  } catch (e) { zuRcTopOvfCheck = 0; }
}
function zuRcTopCfgSigOf(cfg) {
  var m = cfg.metrics || {};
  return [cfg.skin, cfg.format, cfg.activeScope, cfg.autoCollapse ? 1 : 0, cfg.alertPriority ? 1 : 0,
    (cfg.enabledScopes || []).join(","), (cfg.compareScopes || []).join(","), (cfg.metricOrder || []).join(","),
    ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime", "performance"].map(function (k) { return m[k] ? 1 : 0; }).join("")].join("|");
}
function zuRcTopFindAnchor() {
  try {
    var h = document.querySelector('header[data-testid="workspace-header"]');
    if (!h || h.isConnected === false) return null;
    var row = h.firstElementChild;
    if (!row) return null;
    var group = row.lastElementChild;
    if (!group || typeof group.getBoundingClientRect !== "function") return null;
    if (typeof group.querySelector !== "function" || !group.querySelector("button")) return null;
    return { header: h, row: row, group: group };
  } catch (e) { return null; }
}
function zuRcTopAvailWidth(anc, titleMin) {
  var w = 0, natW = 0, lead = 0, r;
  try { r = anc.row.getBoundingClientRect(); if (r && r.width) w = r.width; } catch (e) { }
  if (!w) { try { r = anc.header.getBoundingClientRect(); if (r && r.width) w = r.width; } catch (e) { } }
  try { r = anc.group.getBoundingClientRect(); if (r && r.width) natW = r.width; } catch (e) { }
  /* 标题簇左缘到行右缘才是「标题 + 原生按钮 + 本组件」的分配空间。宿主标题栏行首有左侧区域（ZCode 4.0.0 真机
   * 标题簇从 x=237 开始，行从 x=5 开始）：按整个行宽算会多出 232px「可用」，窄窗下顶栏比应占的宽 232px，把会话
   * 标题挤成 0（2026-11-29 真机验收 1024 / 800 / 360px 三档实测）。标题簇 = 行首格；它被挤到 0 宽时左缘不动。 */
  try {
    var tc = anc.row.firstElementChild;
    if (tc && tc !== anc.group && tc.getBoundingClientRect) {
      var tr = tc.getBoundingClientRect(), rr = anc.row.getBoundingClientRect();
      if (rr && tr && rr.right > tr.left) lead = Math.max(0, tr.left - rr.left);
    }
  } catch (eLead) { lead = 0; }
  /* 规格的「原生操作组实测宽」不含本组件自己：根已挂在操作组里时，把它占的宽度（自身 + 外边距 + 与原生项的列间距）
   * 减回去。不减的话挂载后可用宽度凭空少一截，中等窗口宽度下显隐取决于历史路径（2026-11-29 夹具验收实证：
   * 375~420px 一侧挂载后即判放不下，360px 按设计应留的图标入口整体消失）。 */
  if (zuRcTopRoot && zuRcTopRoot.parentNode === anc.group) {
    var own = 0, mr = 0, gap = 0;
    try { own = zuRcTopRoot.getBoundingClientRect().width || 0; } catch (eOwn) { }
    try { mr = parseFloat(getComputedStyle(zuRcTopRoot).marginRight) || 0; } catch (eMr) { }
    try { gap = parseFloat(getComputedStyle(anc.group).columnGap) || 0; } catch (eGap) { }
    natW = Math.max(0, natW - own - mr - gap);
  }
  return Math.max(ZU_RC_TOP_MIN_AVAIL, w - lead - (titleMin || ZU_RC_TOP_TITLE_MIN) - natW - ZU_RC_TOP_MARGIN);
}
function zuRcTopMeasure() {
  try {
    var r = zuRcTopMon.getBoundingClientRect();
    if (r && typeof r.width === "number" && isFinite(r.width)) return r.width;
  } catch (e) { }
  return 1e9;
}
function zuRcTopEnsureMounted(anc) {
  if (!zuRcTopRoot) {
    zuRcTopRoot = document.createElement("div");
    zuRcTopRoot.className = "zu-rc-root";
    zuRcTopRoot.setAttribute("data-zusage-rc", "top");
    var st = document.createElement("style");
    st.textContent = ZU_RC_TOP_CSS;
    zuRcTopRoot.appendChild(st);
    zuRcTopMon = document.createElement("div");
    zuRcTopRoot.appendChild(zuRcTopMon);
  }
  /* 残骸清扫只在重挂对账（根脱管/换锚）时做；已连接的热路径不做全文档查询 */
  if (!(zuRcTopRoot.parentNode === anc.group && anc.group.firstElementChild === zuRcTopRoot)) {
    var olds = null;
    try { olds = document.querySelectorAll(".zu-rc-root,.zu-rc-menu"); } catch (e) { }
    if (olds) {
      for (var i = 0; i < olds.length; i++) {
        var o = olds[i];
        if (o !== zuRcTopRoot && o !== zuRcTopMenuEl && typeof o.remove === "function") {
          try { o.remove(); } catch (e) { }
        }
      }
    }
    try { anc.group.insertBefore(zuRcTopRoot, anc.group.firstChild); zuRcTopDirty = true; zuRcTopGeomDirty = true; } catch (e) { }
  }
  if (typeof ResizeObserver === "function" && !zuRcTopRO) {
    try {
      zuRcTopRO = new ResizeObserver(function () { if (zuRcTopAlive()) { zuRcTopGeomDirty = true; zuRcTopSync(); } });
      zuRcTopRO.observe(anc.header);
    } catch (e) { zuRcTopRO = null; }
  } else if (zuRcTopRO && zuRcTopRO.__zuTarget !== anc.header) {
    try { if (zuRcTopRO.__zuTarget && zuRcTopRO.unobserve) zuRcTopRO.unobserve(zuRcTopRO.__zuTarget); } catch (e) { }
    try { zuRcTopRO.observe(anc.header); } catch (e) { }
  }
  if (zuRcTopRO) zuRcTopRO.__zuTarget = anc.header;
  if (typeof MutationObserver === "function") {
    if (!zuRcTopMO) {
      try {
        /* 自身写值 / 写 title / 写样式的批次（target 全在组件内）不回环进对账；
         * 宿主 React 重写、锚点换节点、根被摘除等外部变更 target 在组件外，照旧触发 */
        zuRcTopMO = new MutationObserver(function (muts) {
          if (!zuRcTopAlive()) return;
          if (muts && muts.length) {
            for (var mi = 0; mi < muts.length; mi++) {
              var mt = muts[mi] && muts[mi].target;
              if (!(zuRcTopRoot && zuRcTopRoot.contains(mt))) { zuRcTopSync(); return; }
            }
            return;
          }
          zuRcTopSync();
        });
        zuRcTopMO.observe(anc.header, { childList: true, subtree: true });
        zuRcTopMO.__zuTarget = anc.header;
      } catch (e) { zuRcTopMO = null; }
    } else if (zuRcTopMO.__zuTarget !== anc.header) {
      /* 宿主替换 header 节点后随新锚重挂，不留死节点订阅 */
      try { zuRcTopMO.disconnect(); } catch (e) { }
      try { zuRcTopMO.observe(anc.header, { childList: true, subtree: true }); zuRcTopMO.__zuTarget = anc.header; } catch (e) { }
    }
  }
  zuRcTopEnsureDoc();
  if (!zuRcTopStoreBound && typeof zuRcStoreSubscribe === "function") {
    zuRcTopStoreFn = zuRcTopOnStore;
    try { zuRcStoreSubscribe(zuRcTopStoreFn); zuRcTopStoreBound = true; } catch (e) { zuRcTopStoreFn = null; }
  }
}
function zuRcTopEnsureDoc() {
  if (zuRcTopDocOn || typeof document.addEventListener !== "function") return;
  zuRcTopDocOn = true;
  document.addEventListener("pointerdown", zuRcTopDocDown, true);
  document.addEventListener("keydown", zuRcTopDocKey, true);
}
function zuRcTopSyncLite() {
  var light = false;
  try { light = !(document.documentElement && document.documentElement.classList && document.documentElement.classList.contains("dark")); } catch (e) { }
  try { if (zuRcTopRoot) zuRcTopRoot.classList.toggle("zu-light", light); } catch (e) { }
  try { if (zuRcTopMenuEl) zuRcTopMenuEl.classList.toggle("zu-light", light); } catch (e) { }
}
/* ---- 范围与指标清单（配对合法性：去重、过滤到已启用、不足从启用范围按注册表序补齐） ---- */
function zuRcTopScopesFor(cfg) {
  var out = [], en = [], all = (typeof ZU_RC_SCOPES !== "undefined" && ZU_RC_SCOPES) ? ZU_RC_SCOPES : [];
  for (var i = 0; i < all.length; i++) {
    if ((cfg.enabledScopes || []).indexOf(all[i].id) >= 0) en.push(all[i].id);
  }
  if (!en.length) return out;
  if (cfg.skin === "C") {
    var a = cfg.activeScope;
    out.push(en.indexOf(a) >= 0 ? a : en[0]);
    return out;
  }
  var cs = cfg.compareScopes || [];
  for (var j = 0; j < cs.length; j++) if (en.indexOf(cs[j]) >= 0 && out.indexOf(cs[j]) < 0) out.push(cs[j]);
  for (var k = 0; k < en.length && out.length < 2; k++) if (out.indexOf(en[k]) < 0) out.push(en[k]);
  return out.slice(0, 2);
}
function zuRcTopVisibleList(cfg, scopes) {
  var out = [], order = cfg.metricOrder || [];
  for (var i = 0; i < order.length; i++) {
    var id = order[i];
    if (!(cfg.metrics && cfg.metrics[id])) continue;
    var def = zuRcTopMetricDefOf(id);
    if (!def) continue;
    var ok = false;
    for (var j = 0; j < scopes.length; j++) {
      try { if (typeof zuRcApplicable !== "function" || zuRcApplicable(id, scopes[j])) { ok = true; break; } } catch (e) { ok = true; break; }
    }
    if (ok) out.push(def);
  }
  return out;
}
/* ---- 显示模式与自动折叠判定（demo renderMonitor 语义：先降档、再逐项折叠、再图标、最后隐藏） ---- */
function zuRcTopDecide(cfg, avail, scopes, list) {
  if (!scopes) scopes = zuRcTopScopesFor(cfg);
  zuRcTopScopes = scopes;
  if (!list) list = zuRcTopVisibleList(cfg, scopes);
  if (!list.length) { zuRcTopHideEntry("empty"); return; }
  var dens = cfg.format === "auto" ? ["full", "compact", "minimal"] : [["full", "compact", "minimal"].indexOf(cfg.format) >= 0 ? cfg.format : "full"];
  var i, d;
  for (i = 0; i < dens.length; i++) {
    d = dens[i];
    if (zuRcTopTryFit(list, [], d)) { zuRcTopMarkVisible(); return; }
  }
  var lastD = dens[dens.length - 1];
  if (cfg.autoCollapse) {
    var allIds = zuRcTopIdsOf(list), shownIds = allIds.slice();
    var drop = zuRcTopDropOrder(list, cfg);
    for (i = 0; i < drop.length; i++) {
      shownIds = shownIds.filter(function (x) { return x !== drop[i]; });
      var hiddenIds = allIds.filter(function (x) { return shownIds.indexOf(x) < 0; });
      if (shownIds.length && zuRcTopTryFit(zuRcTopDefsOf(list, shownIds), hiddenIds, lastD)) { zuRcTopMarkVisible(); return; }
    }
    if (zuRcTopTryIcon(list, cfg, false, zuRcTopAvailNarrow)) { zuRcTopMarkVisible(); return; }
    zuRcTopHideEntry();
    return;
  }
  /* autoCollapse=false：不逐项折叠；空间不足仍强制安全降级（极简 → 图标入口）并提示 */
  if (zuRcTopTryIcon(list, cfg, true, zuRcTopAvailNarrow)) { zuRcTopMarkVisible(); return; }
  zuRcTopHideEntry();
}
function zuRcTopIdsOf(list) {
  return list.map(function (d) { return d.id; });
}
function zuRcTopDefsOf(list, ids) {
  return list.filter(function (d) { return ids.indexOf(d.id) >= 0; });
}
function zuRcTopMarkVisible() {
  zuRcTopVisible = true;
  zuRcTopWhy = "mounted";
  try { if (FATAL.rcTopHidden) FATAL.rcTopHidden = 0; } catch (e) { }
}
function zuRcTopHideEntry(why) {
  zuRcTopVisible = false;
  zuRcTopWhy = why === "empty" ? "pending" : "narrow";   /* 指标全关不是几何结论：原因由 zuRcTopStatus 按配置现算，这里只把结论复位 */
  if (zuRcTopRoot) { try { zuRcTopRoot.remove(); } catch (e) { } }
  try { FATAL.rcTopHidden = 1; } catch (e) { }
}
function zuRcTopDropOrder(list, cfg) {
  var order = zuRcTopIdsOf(list);
  function rank(def) {
    var p = cfg.metricPriority && cfg.metricPriority[def.id];
    if (p !== "high" && p !== "normal" && p !== "low") p = def.prio;
    var base = p === "high" ? 3 : p === "normal" ? 2 : 1;
    return (cfg.alertPriority && zuRcTopDanger(def.id) ? 10 : 0) + base;
  }
  return order.slice().sort(function (a, b) {
    var ra = rank(zuRcTopMetricDefOf(a)), rb = rank(zuRcTopMetricDefOf(b));
    return ra - rb || order.indexOf(b) - order.indexOf(a);
  });
}
function zuRcTopDanger(id) {
  for (var i = 0; i < zuRcTopScopes.length; i++) {
    var vm = zuRcTopVM(id, zuRcTopScopes[i]);
    if (vm && vm.cls === "red") return true;
  }
  return false;
}
/* ---- 渲染 ---- */
function zuRcTopTryFit(defs, hiddenIds, dens) {
  zuRcTopDensity = dens;
  zuRcTopIconMode = false;
  zuRcTopRender(defs, hiddenIds, dens);
  return zuRcTopMeasure() <= zuRcTopAvail + 1;
}
function zuRcTopTryIcon(list, cfg, forced, avail) {
  zuRcTopDensity = "minimal";
  zuRcTopIconMode = true;
  zuRcTopForced = !!forced;
  zuRcTopHidden = zuRcTopIdsOf(list);
  if (!zuRcTopMon) return false;
  var cfgSkin = (cfg && cfg.skin) || "C";
  var focusIn = null;
  try {
    var ae = document.activeElement;
    if (ae && zuRcTopMon.contains(ae)) focusIn = "icon";
  } catch (e) { }
  zuRcTopSetCls(zuRcTopMon, "zu-rc-monitor zu-rc-skin-" + cfgSkin + " zu-rc-density-minimal zu-rc-iconly");
  while (zuRcTopMon.firstChild) { try { zuRcTopMon.removeChild(zuRcTopMon.firstChild); } catch (e) { break; } }
  zuRcTopLead = null; zuRcTopOvf = null; zuRcTopOvfTxt = null; zuRcTopItems = [];
  var btn = document.createElement("button");
  btn.className = "zu-rc-scope zu-rc-iconbtn";
  btn.setAttribute("type", "button");
  btn.setAttribute("data-rc-icon", "1");
  btn.setAttribute("aria-label", L("资源与性能监控", "Resources & performance"));
  btn.setAttribute("title", L("资源与性能监控", "Resources & performance") + (forced ? " · " + L("空间不足，已临时折叠", "Not enough room") : ""));
  var ico = document.createElement("span");
  ico.className = "zu-rc-mico";
  btn.appendChild(ico);
  zuRcTopMon.appendChild(btn);
  zuRcTopBindTip(btn, function () { return "overview"; }, null);
  if (focusIn === "icon" && btn.focus) { try { btn.focus(); } catch (e) { } }
  zuRcTopWriteValues(cfg);
  var ok = zuRcTopMeasure() <= (avail || zuRcTopAvail) + 1;
  if (!ok) { zuRcTopIconMode = false; }
  return ok;
}
function zuRcTopRender(defs, hiddenIds, dens) {
  var cfg = zuRcTopCfgSafe();
  if (!cfg || !zuRcTopMon) return;
  var skin = cfg.skin === "A" || cfg.skin === "B" ? cfg.skin : "C";
  var focusId = null;
  try {
    var ae = document.activeElement;
    if (ae && ae.getAttribute && zuRcTopMon.contains(ae)) focusId = ae.getAttribute("data-metric");
  } catch (e) { }
  zuRcTopSetCls(zuRcTopMon, "zu-rc-monitor zu-rc-skin-" + skin + " zu-rc-density-" + dens);
  while (zuRcTopMon.firstChild) { try { zuRcTopMon.removeChild(zuRcTopMon.firstChild); } catch (e) { break; } }
  zuRcTopItems = []; zuRcTopLead = null; zuRcTopOvf = null; zuRcTopOvfTxt = null;
  var dual = zuRcTopScopes.length > 1;
  zuRcTopLead = zuRcTopBuildLead(cfg, skin, dual);
  if (zuRcTopLead) zuRcTopMon.appendChild(zuRcTopLead);
  for (var i = 0; i < defs.length; i++) {
    var rec = zuRcTopBuildItem(defs[i], skin, dual);
    zuRcTopItems.push(rec);
    zuRcTopMon.appendChild(rec.btn);
  }
  if (hiddenIds && hiddenIds.length) {
    zuRcTopOvf = document.createElement("button");
    zuRcTopOvf.className = "zu-rc-ovf";
    zuRcTopOvf.setAttribute("type", "button");
    var oIco = document.createElement("span");
    oIco.className = "zu-rc-mico";
    zuRcTopOvfTxt = document.createElement("span");
    zuRcTopOvf.appendChild(oIco);
    zuRcTopOvf.appendChild(zuRcTopOvfTxt);
    zuRcTopOvf.addEventListener("click", function () {
      if (stale()) return;
      zuRcTopOpenMenu("more", zuRcTopOvf);
    });
    zuRcTopMon.appendChild(zuRcTopOvf);
  }
  if (focusId) {
    var b = null;
    try { b = zuRcTopMon.querySelector('[data-metric="' + focusId + '"]'); } catch (e) { }
    if (b && b.focus) { try { b.focus(); } catch (e) { } }
  }
  zuRcTopHidden = (hiddenIds || []).slice();
  try {
    var ds = zuRcTopMon.dataset || (zuRcTopMon.dataset = {});
    ds.visible = zuRcTopIdsOf(defs).join(",");
    ds.folded = zuRcTopHidden.join(",");
    ds.density = dens;
  } catch (e) { }
  zuRcTopWriteValues(cfg);
}
function zuRcTopBuildLead(cfg, skin, dual) {
  var btn, ico, txt;
  if (skin === "C" || !dual) {
    btn = document.createElement("button");
    btn.className = "zu-rc-scope";
    btn.setAttribute("type", "button");
    var sd = zuRcTopScopeDefOf(zuRcTopScopes[0] || "system");
    ico = document.createElement("span");
    ico.className = "zu-rc-mico";
    ico.innerHTML = zuRcTopIconSvg(sd.icon || "monitor");
    btn.appendChild(ico);
    txt = document.createElement("span");
    txt.className = "zu-rc-scope-text";
    txt.textContent = zuRcTopShort(sd);
    btn.appendChild(txt);
    if (skin === "C") {
      var down = document.createElement("span");
      down.className = "zu-rc-mico";
      down.innerHTML = zuRcTopIconSvg("down");
      btn.appendChild(down);
      btn.setAttribute("aria-label", L("切换监控范围", "Switch monitoring scope"));
      btn.setAttribute("aria-haspopup", "menu");
    }
    btn.setAttribute("title", zuRcTopFull(sd));
    btn.addEventListener("click", function () {
      if (stale()) return;
      if (zuRcTopMenuEl && zuRcTopMenuKind === "scope") zuRcTopCloseMenu();
      else zuRcTopOpenMenu("scope", btn);
    });
    return btn;
  }
  btn = document.createElement("button");
  btn.className = "zu-rc-legend";
  btn.setAttribute("type", "button");
  btn.setAttribute("aria-haspopup", "menu");
  var s1 = zuRcTopScopeDefOf(zuRcTopScopes[0]), s2 = zuRcTopScopeDefOf(zuRcTopScopes[1]);
  if (skin === "A") {
    var r1 = document.createElement("span"), r2 = document.createElement("span");
    r1.className = "zu-rc-leg-row";
    r1.textContent = zuRcTopShort(s1);
    r2.className = "zu-rc-leg-row" + (s2.id === "electron" ? " zu-rc-blue" : s2.id === "plugin" ? " zu-rc-purple" : "");
    r2.textContent = zuRcTopShort(s2);
    btn.appendChild(r1);
    btn.appendChild(r2);
  } else {
    var inl = document.createElement("span");
    inl.className = "zu-rc-legend-inline";
    inl.textContent = zuRcTopShort(s1) + "/" + zuRcTopShort(s2);
    btn.appendChild(inl);
  }
  btn.setAttribute("title", L("选择对比范围", "Compare scopes"));
  btn.addEventListener("click", function () {
    if (stale()) return;
    if (zuRcTopMenuEl && zuRcTopMenuKind === "scope") zuRcTopCloseMenu();
    else zuRcTopOpenMenu("scope", btn);
  });
  return btn;
}
function zuRcTopBuildItem(def, skin, dual) {
  var btn = document.createElement("button");
  btn.className = "zu-rc-metric";
  btn.setAttribute("type", "button");
  btn.setAttribute("data-metric", def.id);
  var ico = document.createElement("span");
  ico.className = "zu-rc-mico";
  btn.appendChild(ico);
  var rec = { id: def.id, def: def, btn: btn, ico: ico, lab: null, val: null, val2: null, sep: null, track: null, trackI: null };
  /* 单值栈形（C、A/B 单范围回退、performance 帧值合一）含进度线槽；B 双值是行内「值/值」无双值栈 */
  var stackForm = !(skin === "B" && dual) || zuRcTopWindowSingle(def);
  if (stackForm) {
    var st = document.createElement("span");
    st.className = "zu-rc-mstack";
    var pair = document.createElement("span");
    pair.className = "zu-rc-mpair";
    rec.lab = document.createElement("span");
    rec.lab.className = "zu-rc-lab";
    rec.val = document.createElement("span");
    rec.val.className = "zu-rc-val";
    pair.appendChild(rec.lab);
    pair.appendChild(rec.val);
    st.appendChild(pair);
    if (dual && !zuRcTopWindowSingle(def)) {
      rec.val2 = document.createElement("span");
      rec.val2.className = "zu-rc-val";
      st.appendChild(rec.val2);
    } else {
      rec.track = document.createElement("span");
      rec.track.className = "zu-rc-track";
      rec.trackI = document.createElement("i");
      rec.track.appendChild(rec.trackI);
      rec.track.style.display = "none";
      st.appendChild(rec.track);
    }
    btn.appendChild(st);
  } else {
    rec.lab = document.createElement("span");
    rec.lab.className = "zu-rc-lab";
    rec.val = document.createElement("span");
    rec.val.className = "zu-rc-val";
    rec.sep = document.createElement("span");
    rec.sep.className = "zu-rc-sep";
    rec.sep.textContent = "/";
    rec.val2 = document.createElement("span");
    rec.val2.className = "zu-rc-val";
    btn.appendChild(rec.lab);
    btn.appendChild(rec.val);
    btn.appendChild(rec.sep);
    btn.appendChild(rec.val2);
  }
  var metricId = def.id;
  zuRcTopBindTip(btn, function () { return zuRcTopTabFor(metricId); }, metricId);
  return rec;
}
function zuRcTopBindTip(el, tabFn, metricId) {
  el.addEventListener("mouseenter", function () {
    if (stale() || typeof zuChipHoverArm !== "function") return;
    var mT = el;
    zuChipHoverArm(mT, function () {
      if (stale() || typeof zuRcTipShow !== "function") return;
      zuRcTipShow(mT, tabFn(), metricId, false);
    });
  });
  el.addEventListener("mouseleave", function () {
    if (typeof zuChipHoverDisarm === "function") zuChipHoverDisarm(el);
  });
  el.addEventListener("focus", function () {
    if (stale() || typeof zuRcTipShow !== "function") return;
    zuRcTipShow(el, tabFn(), metricId, false);
  });
  el.addEventListener("click", function () {
    if (stale() || typeof zuRcTipShow !== "function") return;
    zuRcTipShow(el, tabFn(), metricId, true);
  });
}
function zuRcTopTabFor(metricId) {
  if (metricId === "performance") return "performance";
  var cfg = zuRcTopCfgSafe();
  if (cfg && cfg.skin === "C" && zuRcTopScopes[0]) return zuRcTopScopes[0];
  return "overview";
}
/* performance 特例：frame 标记（注册表）声明哪些范围的值是同一份窗口帧 P95；两个含宿主帧的范围同时
 * 显示时只显示一次帧值（值取 frame.sample 对应样本），不伪造双值；单含宿主帧范围退化为单值段。 */
function zuRcTopWindowSingle(def) {
  if (!def || !def.frame) return false;
  var fs = def.frame.scopes || [], n = 0;
  for (var i = 0; i < zuRcTopScopes.length; i++) if (fs.indexOf(zuRcTopScopes[i]) >= 0) n++;
  return n >= 2;
}
/* 段值取样：窗口帧范围统一取 frame.sample 样本（同一份数据），其余范围取自身 */
function zuRcTopScopeSampleOf(def, scope) {
  if (def && def.frame && (def.frame.scopes || []).indexOf(scope) >= 0) return def.frame.sample || scope;
  return scope;
}
function zuRcTopHeadText(h) {
  if (typeof h === "string") return h;
  if (h && h.length >= 2) return L(h[0], h[1]);
  if (h && h.length) return String(h[0]);
  return "";
}
function zuRcTopHeadLabel(def, scope) {
  var h = null;
  if (def && def.frame && (def.frame.scopes || []).indexOf(scope) >= 0) h = def.frame.head;
  if (!h && def && def.head) h = def.head[scope];
  var t = zuRcTopHeadText(h);
  return t || zuRcTopName(def);
}
function zuRcTopVM(id, scope) {
  var fallback = { state: "unknown", text: "—", cls: "dim", sev: "normal", pct: null };
  try {
    if (typeof zuRcStoreView === "function") {
      var v = zuRcStoreView(id, scope, {
        cfg: zuRcTopCfgSafe(), now: Date.now(),
        projectPath: typeof zuRcActiveProjectPath === "function" ? zuRcActiveProjectPath() : null,
        density: zuRcTopDensity
      });
      if (v) return v;
    }
  } catch (e) { }
  return fallback;
}
function zuRcTopValCls(vm) {
  var c = vm && vm.cls ? String(vm.cls) : "";
  return c === "green" || c === "yellow" || c === "red" || c === "dim" || c === "blue" || c === "purple" || c === "muted" ? "zu-rc-" + c : "";
}
/* ---- 原地写值（对比后再写，避免同值 DOM 写入触发宿主 MutationObserver 回环；返回是否写过任何值） ---- */
/* v728：只有一个文字子节点时原地改它的 nodeValue——textContent 赋值按 DOM 语义是「删掉全部子节点再插一个新文字节点」，
 * 每次都触发主区域的 :has() 子树失效（真机 trace：25 秒 18 次文字节点插入，每次都排 :has() 失效、合并成 10 次子树失效、每次约 26ms 样式重算）。
 * 没有子节点（首写）或子节点不是单个文字节点时退回 textContent。 */
function zuRcTopSetTxt(el, s) {
  if (!el || el.textContent === s) return false;
  var f = el.firstChild;
  if (f && f.nodeType === 3 && !f.nextSibling) f.nodeValue = s;
  else el.textContent = s;
  return true;
}
function zuRcTopSetCls(el, s) { if (el && el.className !== s) { el.className = s; return true; } return false; }
/* v728：对比基准改为「上次写入后的序列化结果」。原实现拿源串直接比 innerHTML——图标源串是自闭合 <rect/>，
 * 浏览器序列化成 <rect></rect>，两边永远不等，等于每个采样拍都把所有图标拆掉重建（真机 trace：25 秒 341 次
 * 节点插入）。节点插入会让宿主主区域整棵子树被判失效（:has() 子树失效，失效集对应 Tailwind group-has 规则；
 * 每拍重算 361～1458 个元素的样式）。外部改写过内容时序列化对不上缓存，照常重写。与 01 的 zuHtmlSet 同一机制（顶栏分片的
 * 切片沙箱不带 01，这里自带实现）。 */
function zuRcTopSetHtml(el, s) {
  if (!el) return false;
  var c = el.__zuRcHtml, same = false;
  if (c && c.src === s) { try { same = el.innerHTML === c.out; } catch (e) { same = false; } }   // 读不了当前内容：当「不同」，照常写
  if (same) return false;
  el.innerHTML = s;
  try { el.__zuRcHtml = { src: s, out: el.innerHTML }; } catch (e) { }
  return true;
}
function zuRcTopWriteValues(cfg) {
  if (!zuRcTopMon) return false;
  var ch = false;
  if (zuRcTopIconMode) {
    var btn = zuRcTopMon.querySelector('[data-rc-icon="1"]');
    if (!btn) return false;
    var dg = false, i;
    var list = zuRcTopHidden || [];
    for (i = 0; i < list.length; i++) if (zuRcTopDanger(list[i])) { dg = true; break; }
    ch = zuRcTopSetCls(btn, "zu-rc-scope zu-rc-iconbtn" + (dg ? " zu-rc-red" : " zu-rc-muted")) || ch;
    var icoEl = btn.querySelector(".zu-rc-mico") || btn.firstElementChild;
    if (icoEl) ch = zuRcTopSetHtml(icoEl, zuRcTopIconSvg(dg ? "warning" : "activity")) || ch;
    return ch;
  }
  var dual = zuRcTopScopes.length > 1;
  for (var k = 0; k < zuRcTopItems.length; k++) {
    var rec = zuRcTopItems[k], def = rec.def;
    var ws = zuRcTopWindowSingle(def);
    var segA = zuRcTopScopes[0];
    var segB = rec.val2 ? zuRcTopScopes[1] : null;
    var sA = zuRcTopScopeSampleOf(def, segA);
    var sB = segB ? zuRcTopScopeSampleOf(def, segB) : null;
    var vmA = zuRcTopVM(def.id, sA);
    var vmB = rec.val2 ? zuRcTopVM(def.id, sB) : null;
    var labTxt = (ws || !dual) ? zuRcTopHeadLabel(def, segA) : zuRcTopName(def);
    ch = zuRcTopSetTxt(rec.lab, labTxt) || ch;
    ch = zuRcTopSetCls(rec.val, zuRcTopJoinCls("zu-rc-val", zuRcTopValCls(vmA))) || ch;
    ch = zuRcTopSetTxt(rec.val, vmA.text) || ch;
    if (rec.val2 && vmB) {
      ch = zuRcTopSetCls(rec.val2, zuRcTopJoinCls("zu-rc-val", zuRcTopValCls(vmB))) || ch;
      ch = zuRcTopSetTxt(rec.val2, vmB.text) || ch;
    }
    var danger = vmA.cls === "red" || !!(vmB && vmB.cls === "red");
    ch = zuRcTopSetHtml(rec.ico, zuRcTopIconSvg(danger ? "warning" : (def.icon || def.id))) || ch;
    ch = zuRcTopSetCls(rec.ico, zuRcTopJoinCls("zu-rc-mico", danger ? "zu-rc-red" : "")) || ch;
    if (rec.track) {
      var show = zuRcTopDensity === "full" && segA === "system" && vmA.pct != null && isFinite(vmA.pct);
      var cur = rec.track.style.display || "";
      var want = show ? "" : "none";
      if (cur !== want) { rec.track.style.display = want; ch = true; }
      if (show) {
        var wi = Math.max(0, Math.min(100, vmA.pct)) + "%";
        if (rec.trackI.style.width !== wi) { rec.trackI.style.width = wi; ch = true; }
        ch = zuRcTopSetCls(rec.track, zuRcTopJoinCls("zu-rc-track", zuRcTopValCls(vmA))) || ch;
      }
    }
    var titleParts = [labTxt];
    titleParts.push(zuRcTopFull(zuRcTopScopeDefOf(segA)) + ": " + vmA.text);
    if (segB && vmB) titleParts.push(zuRcTopFull(zuRcTopScopeDefOf(segB)) + ": " + vmB.text);
    var titleStr = titleParts.join(" · ");
    if (rec.btn.getAttribute("title") !== titleStr) { rec.btn.setAttribute("title", titleStr); ch = true; }
    var ariaStr = L("查看", "View ") + labTxt + L("详情", " details");
    if (rec.btn.getAttribute("aria-label") !== ariaStr) { rec.btn.setAttribute("aria-label", ariaStr); ch = true; }
  }
  return zuRcTopWriteBadge() || ch;
}
function zuRcTopJoinCls(a, b) {
  return b ? a + " " + b : a;
}
function zuRcTopWriteBadge() {
  if (!zuRcTopOvf) return false;
  var ch = false;
  var n = (zuRcTopHidden || []).length;
  if (!n) {
    if (zuRcTopOvf.style.display !== "none") { zuRcTopOvf.style.display = "none"; ch = true; }
    return ch;
  }
  var dg = false;
  for (var i = 0; i < zuRcTopHidden.length; i++) if (zuRcTopDanger(zuRcTopHidden[i])) { dg = true; break; }
  ch = zuRcTopSetCls(zuRcTopOvf, "zu-rc-ovf" + (dg ? " zu-rc-red" : "")) || ch;
  var oIco = null;
  try { oIco = zuRcTopOvf.querySelector(".zu-rc-mico"); } catch (e) { }
  if (oIco) ch = zuRcTopSetHtml(oIco, zuRcTopIconSvg(dg ? "warning" : "")) || ch;
  ch = zuRcTopSetTxt(zuRcTopOvfTxt, "+" + n) || ch;
  var aria = L("更多 " + n + " 个指标", n + " more metrics");
  if (zuRcTopOvf.getAttribute("aria-label") !== aria) { zuRcTopOvf.setAttribute("aria-label", aria); ch = true; }
  if (zuRcTopOvf.style.display === "none") { zuRcTopOvf.style.display = ""; ch = true; }
  return ch;
}
/* ---- 菜单（body 级、no-drag、外点/Esc 关、数据更新维持焦点与滚动位置） ---- */
function zuRcTopOpenMenu(kind, anchorEl) {
  var cfg = zuRcTopCfgSafe();
  if (!cfg || !document || !document.body) return;
  if (!zuRcTopMenuEl) {
    zuRcTopMenuEl = document.createElement("div");
    zuRcTopMenuEl.className = "zu-rc-menu";
    zuRcTopMenuEl.setAttribute("role", "menu");
    zuRcTopMenuEl.addEventListener("click", zuRcTopMenuClick);
    zuRcTopMenuEl.addEventListener("keydown", zuRcTopMenuKey);
    document.body.appendChild(zuRcTopMenuEl);
  }
  zuRcTopMenuKind = kind;
  zuRcTopMenuAnchor = anchorEl || null;
  var menuHtml = zuRcTopMenuHtml(kind, cfg);
  zuRcTopMenuEl.innerHTML = menuHtml;
  zuRcTopMenuSig = menuHtml;   /* v728：签名记源串——原记写后的序列化结果，菜单行带自闭合图标，源串与它恒不等 */
  zuRcTopPlaceMenu(anchorEl);
  zuRcTopSyncLite();
}
function zuRcTopCloseMenu() {
  if (zuRcTopMenuEl) { try { zuRcTopMenuEl.remove(); } catch (e) { } }
  zuRcTopMenuEl = null; zuRcTopMenuKind = ""; zuRcTopMenuAnchor = null; zuRcTopMenuSig = "";
}
function zuRcTopPlaceMenu(anchorEl) {
  if (!zuRcTopMenuEl || !anchorEl) return;
  var r = null;
  try { r = anchorEl.getBoundingClientRect(); } catch (e) { }
  if (!r) return;
  var w = zuRcTopMenuEl.offsetWidth || 0;
  var vw = window.innerWidth || 0;
  var left = Math.max(8, Math.min(vw - w - 8, r.right - w));
  zuRcTopMenuEl.style.left = left + "px";
  zuRcTopMenuEl.style.top = (r.bottom + 5) + "px";
}
function zuRcTopMenuHtml(kind, cfg) {
  var html = "", en = [], all = (typeof ZU_RC_SCOPES !== "undefined" && ZU_RC_SCOPES) ? ZU_RC_SCOPES : [];
  for (var i = 0; i < all.length; i++) if ((cfg.enabledScopes || []).indexOf(all[i].id) >= 0) en.push(all[i]);
  if (kind === "scope" && (cfg.skin === "C" || en.length < 2)) {
    var cur = zuRcTopScopes[0] || cfg.activeScope;
    html += '<div class="zu-rc-menu-title">' + zuRcTopEsc(L("监控范围", "Monitoring scope")) + "</div>";
    for (i = 0; i < en.length; i++) {
      var sd = en[i], sel = sd.id === cur;
      html += '<button type="button" role="menuitemradio" class="zu-rc-menu-row' + (sel ? " zu-rc-sel" : "") + '" data-rc-scope="' + zuRcTopEsc(sd.id) + '"' +
        (sel ? ' aria-checked="true"' : ' aria-checked="false"') + ">" + zuRcTopIconSvg(sd.icon || "monitor") +
        '<span class="zu-rc-grow">' + zuRcTopEsc(zuRcTopFull(sd)) + "</span>" + (sel ? zuRcTopIconSvg("check") : "") + "</button>";
    }
    return html;
  }
  if (kind === "scope") {
    html += '<div class="zu-rc-menu-title">' + zuRcTopEsc(L("对比范围", "Compare scopes")) + "</div>";
    var curPair = zuRcTopScopes.join(",");
    for (i = 0; i < en.length; i++) {
      for (var j = i + 1; j < en.length; j++) {
        var a = en[i], b = en[j], pair = a.id + "," + b.id, selPair = curPair === pair;
        html += '<button type="button" role="menuitemradio" class="zu-rc-menu-row' + (selPair ? " zu-rc-sel" : "") + '" data-rc-pair="' + zuRcTopEsc(pair) + '"' +
          (selPair ? ' aria-checked="true"' : ' aria-checked="false"') + ">" + zuRcTopIconSvg(a.icon || "monitor") +
          '<span class="zu-rc-grow">' + zuRcTopEsc(zuRcTopShort(a)) + " + " + zuRcTopEsc(zuRcTopShort(b)) + "</span>" +
          (selPair ? zuRcTopIconSvg("check") : "") + "</button>";
      }
    }
    return html;
  }
  /* +N 菜单：已折叠指标（当前范围适用且已启用） */
  var hidden = (zuRcTopHidden || []).map(function (id) { return zuRcTopMetricDefOf(id); }).filter(function (d) { return d; });
  html += '<div class="zu-rc-menu-title">' + zuRcTopEsc(L("已折叠指标 · " + hidden.length + " 项", "Collapsed · " + hidden.length)) + "</div>";
  for (i = 0; i < hidden.length; i++) {
    var d = hidden[i];
    var dg = zuRcTopDanger(d.id);
    var vals = [], cls0 = "";
    for (var s = 0; s < zuRcTopScopes.length; s++) {
      var vm = zuRcTopVM(d.id, zuRcTopScopes[s]);
      if (s === 0) cls0 = zuRcTopValCls(vm);
      vals.push(zuRcTopEsc(vm.text));
    }
    html += '<button type="button" role="menuitem" class="zu-rc-menu-row" data-rc-metric="' + zuRcTopEsc(d.id) + '">' +
      zuRcTopIconSvg(dg ? "warning" : (d.icon || d.id)) + '<span class="zu-rc-grow">' + zuRcTopEsc(zuRcTopName(d)) + "</span>" +
      (vals.length ? '<span class="zu-rc-menu-val' + (cls0 ? " " + cls0 : "") + '">' + vals.join(" / ") + "</span>" : "") + "</button>";
  }
  html += '<button type="button" role="menuitem" class="zu-rc-menu-row" data-rc-overview="1">' + zuRcTopIconSvg("activity") +
    '<span class="zu-rc-grow">' + zuRcTopEsc(L("查看全部资源", "View all resources")) + "</span></button>";
  return html;
}
function zuRcTopRefreshMenu(cfg) {
  if (!zuRcTopMenuEl) return;
  /* v728 审查回归：菜单开着时顶栏做了整行重判（配置签名变化 / 可用宽变动 / 重挂对账），锚点按钮被换下——脱离节点的
   * 矩形全零，再按它定位会把菜单瞬移到视口左上角。锚点已不在文档里就直接关菜单 */
  if (zuRcTopMenuAnchor && !zuRcTopMenuAnchor.isConnected) { zuRcTopCloseMenu(); return; }
  var html = zuRcTopMenuHtml(zuRcTopMenuKind, cfg);
  /* v728：内容没变只重新定位、不重建。签名原记写后的序列化结果、与源串恒不等，这条早退从未命中，菜单于是每拍
   * 重建兼重新定位；签名改记源串后早退真的会走到，锚点移位（数值变宽把范围按钮挤走）时菜单仍要跟着走。 */
  if (html === zuRcTopMenuSig) { zuRcTopPlaceMenu(zuRcTopMenuAnchor); return; }
  var sc = 0, focusKey = null;
  try {
    sc = zuRcTopMenuEl.scrollTop || 0;
    var ae = document.activeElement;
    if (ae && ae.getAttribute && zuRcTopMenuEl.contains(ae)) {
      focusKey = ae.getAttribute("data-rc-metric") || ae.getAttribute("data-rc-scope") || ae.getAttribute("data-rc-pair");
    }
  } catch (e) { }
  zuRcTopMenuEl.innerHTML = html;
  zuRcTopMenuSig = html;   /* v728：同上，记源串 */
  try { zuRcTopMenuEl.scrollTop = sc; } catch (e) { }
  if (focusKey) {
    var nb = null;
    try {
      nb = zuRcTopMenuEl.querySelector('[data-rc-metric="' + focusKey + '"]') ||
        zuRcTopMenuEl.querySelector('[data-rc-scope="' + focusKey + '"]') ||
        zuRcTopMenuEl.querySelector('[data-rc-pair="' + focusKey + '"]');
    } catch (e) { }
    if (nb && nb.focus) { try { nb.focus(); } catch (e) { } }
  }
  zuRcTopPlaceMenu(zuRcTopMenuAnchor);
}
function zuRcTopMenuClick(e) {
  if (stale()) return;
  var btn = null;
  try { btn = e.target && e.target.closest ? e.target.closest("button") : null; } catch (e2) { }
  if (!btn || !zuRcTopMenuEl || !zuRcTopMenuEl.contains(btn)) return;
  var pair = btn.getAttribute("data-rc-pair");
  if (pair) {
    var ps = pair.split(",");
    if (typeof zuRcSetCfg === "function") { try { zuRcSetCfg({ compareScopes: [ps[0], ps[1]] }); } catch (e) { } }
    zuRcTopCloseMenu();
    return;
  }
  var sc = btn.getAttribute("data-rc-scope");
  if (sc) {
    if (typeof zuRcSetCfg === "function") { try { zuRcSetCfg({ activeScope: sc }); } catch (e) { } }
    zuRcTopCloseMenu();
    return;
  }
  var mid = btn.getAttribute("data-rc-metric");
  if (mid) {
    /* 先以仍连接的锚开 Tooltip，再关菜单——行按钮随菜单移除会脱管，被 zuRcTipShow 的 isConnected 守卫拦掉 */
    var anc = zuRcTopMenuTipAnchor();
    if (typeof zuRcTipShow === "function") zuRcTipShow(anc, zuRcTopTabFor(mid), mid, true);
    zuRcTopCloseMenu();
    return;
  }
  if (btn.getAttribute("data-rc-overview")) {
    var anc2 = zuRcTopMenuTipAnchor();
    if (typeof zuRcTipShow === "function") zuRcTipShow(anc2, "overview", null, true);
    zuRcTopCloseMenu();
  }
}
/* Tooltip 锚：优先建菜单时记下的锚（+N 按钮/图例，仍在监控条内），退化到监控根；必须仍连接 */
function zuRcTopMenuTipAnchor() {
  var a = zuRcTopMenuAnchor;
  if (a && a.isConnected !== false) return a;
  if (zuRcTopOvf && zuRcTopOvf.isConnected !== false) return zuRcTopOvf;
  if (zuRcTopRoot && zuRcTopRoot.isConnected !== false) return zuRcTopRoot;
  return null;
}
function zuRcTopMenuKey(e) {
  if (stale() || !zuRcTopMenuEl) return;
  var k = e && e.key;
  if (k !== "ArrowDown" && k !== "ArrowUp" && k !== "Down" && k !== "Up") return;
  var rows = null;
  try { rows = zuRcTopMenuEl.querySelectorAll('button[role="menuitemradio"],button[role="menuitem"]'); } catch (e1) { }
  if (!rows || !rows.length) return;
  var idx = -1, i, ae = null;
  try { ae = document.activeElement; } catch (e2) { }
  if (ae) for (i = 0; i < rows.length; i++) if (rows[i] === ae) { idx = i; break; }
  var nxt = (k === "ArrowDown" || k === "Down") ? (idx + 1) % rows.length : (idx <= 0 ? rows.length - 1 : idx - 1);
  if (rows[nxt] && rows[nxt].focus) {
    try { if (e && typeof e.preventDefault === "function") e.preventDefault(); } catch (e3) { }
    try { rows[nxt].focus(); } catch (e4) { }
  }
}
