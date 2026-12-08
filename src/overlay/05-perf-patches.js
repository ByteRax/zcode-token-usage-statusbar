/* src/overlay/05-perf-patches.js —— 13 项宿主性能保护补丁 + T1 定时器观测的包装工厂与同步装卸。
 * 常量与算法的分域规格见 perf-patches.md（git 历史）
 * （上游参考 ck-ys/zcode-lagfix @ 520b224＝v0.4.5 与 v0.4.6＝16d1254b，MIT，© 2026 ck-ys；仅移植纪律与算法，不复制实现）。
 * 关键不变量：
 *   ① 合成统一下限：通知合并类补丁（throttle/adaptive/switchGuard/hidden/paneHold/quiet/refocus）
 *      只在一个 wrapper 内 max 抬高同一个窗口，绝不串联多个 timeout、绝不多层包装；
 *      有效间隔 = max(成本预算间隔（规则 12 缝），各场景下限)，只保留一个尾部定时器、尾随必达。
 *   ② 插件自有订阅直通：listener 带 __zuOwnListener === true 原样交给原始 subscribe（集成者在
 *      turn-stats.js 的 update 上打标记），成本仍由 turn-stats 规则 12 预算独占治理。
 *   ③ 内部定时器一律走模块装载时捕获的原始 setTimeout/setInterval，根本不进 T1 包装；
 *      T1 只记录同步执行 ≥50ms 的函数回调，不改调度/参数/返回/异常/clear 语义。
 *   ④ loadOlder 三件共用原生 store 发现（桥包装层不转发 loadOlder/loadAllOlder）：
 *      pace + backfill 共享唯一 loadOlder 包装（patchId "pace" 持层，backfill 镜像状态）；
 *      bigSession 独占 loadAllOlder；找不到原生 store 一律 unverified(store-not-found)，绝不猜。
 *   ⑤ CSS 类补丁（mask/paneSwitch/cv）只写 documentElement 的 data-zu-patch-<id> 属性 +
 *      一份常量 <style>，dispose 全清；选择器失配 → unverified(selector-missing)。 */

/* 模块装载时捕获的原始定时器：此刻 T1 必未安装（安装只发生在 zuPatchSync）。补丁内部
 * 定时器（mask 停滚、paneSwitch 420ms、refocus 120ms、bigSession 补偿退避）一律走这里的
 * setTimeout：周期性工作自续约，不新增 setInterval（轮播分片的「零新增 interval」源码契约覆盖本分片所在区段）。 */
var ZU_PATCH_RAW_SET_TIMEOUT = typeof setTimeout === "function" ? setTimeout : null;
var ZU_PATCH_RAW_CLEAR_TIMEOUT = typeof clearTimeout === "function" ? clearTimeout : null;

/* 内部定时器统一入口：走装载时捕获的原始实现，根本不进 T1 包装（自任务去重第一层） */
function zuPatchRawSetTimeout(fn, ms) {
  if (ZU_PATCH_RAW_SET_TIMEOUT) return ZU_PATCH_RAW_SET_TIMEOUT(fn, ms);
  if (typeof setTimeout === "function") return setTimeout(fn, ms);
  return null;
}
function zuPatchRawClearTimeout(t) {
  try { if (ZU_PATCH_RAW_CLEAR_TIMEOUT) ZU_PATCH_RAW_CLEAR_TIMEOUT(t); else if (typeof clearTimeout === "function") clearTimeout(t); } catch (e) { }
}
/* v0.4.6：插件自身定时回调计时——经观测分片的 zuPerfSelfWrap 包一层（单次同步耗时 ≥16ms 记一条 self），
 * 不改时机、参数、返回值。观测分片缺席（切片沙箱）时原样直通。 */
function zuPatchSelfTimeout(fn, ms) {
  try { if (typeof zuPerfSelfWrap === "function") return zuPatchRawSetTimeout(zuPerfSelfWrap(fn), ms); } catch (e) { }
  return zuPatchRawSetTimeout(fn, ms);
}

/* 场景下限常量（phase0/06 §1 原值）：throttle 基础窗口走 cfg.throttleMs（默认 120，clamp 30–1000） */
var ZU_PATCH_FLOOR_SWITCH_MS = 250;      // 真实切会话 10s 冷静期
var ZU_PATCH_SWITCH_WINDOW_MS = 10000;
var ZU_PATCH_FLOOR_HIDDEN_MS = 1000;     // 后台窗口（Chromium 后台定时器本就 1/min）
var ZU_PATCH_FLOOR_PANEHOLD_MS = 300;    // 面板常开期
var ZU_PATCH_FLOOR_QUIET_MS = 400;       // 面板期进一步合并（实验）
var ZU_PATCH_STORM_FLOOR_MS = 300;       // 连续卡顿风暴期（实验，v0.4.6）：与自适应最高一档相同
var ZU_PATCH_FLOOR_REFOCUS_MS = 400;     // 回前台 700ms 保护窗内
var ZU_PATCH_ADAPT_HI_MS = 300, ZU_PATCH_ADAPT_LO_MS = 200;   // 帧 P95 ≥150 / ≥80
var ZU_PATCH_FRAME_STALE_MS = 30000;     // 帧样本过期界（观测窗 30s）
var ZU_PATCH_PANE_GUARD_MS = 420;        // 200ms flex 过渡 + 220ms settle
var ZU_PATCH_PANE_SWITCH_DEDUPE_MS = 150;
var ZU_PATCH_SWITCH_DEDUPE_MS = 150;
var ZU_PATCH_MASK_IDLE_MS = 180;         // 停滚后恢复消息层遮罩
var ZU_PATCH_REFOCUS_DELAY_MS = 120;     // 回前台合并补发延迟
var ZU_PATCH_REFOCUS_GUARD_MS = 700;
var ZU_PATCH_REFOCUS_DEDUPE_MS = 500;
var ZU_PATCH_BIG_ROWS_GUARD = 800;       // rows.totalCount 超过才算大会话
var ZU_PATCH_SHARE_INTENT_MS = 15000;    // 点击分享按钮后的放行意图位
var ZU_PACE_MIN_ROWS = 3000;             // pace 只对大窗口生效
var ZU_PACE_INTERVAL_MS = 600;
var ZU_PACE_SCROLL_WINDOW_MS = 2000;     // 距最近时间线滚动 ≤2s 才算滚动触发
var ZU_PACE_INITIAL_WINDOW_MS = 5000;    // 挂载初 5s 豁免（冷快照修复补拉依赖）
var ZU_BACKFILL_WINDOW_MS = 30000;       // 真实切换后 30s 内
var ZU_BACKFILL_PAGE_LIMIT = 120;        // 协议默认 60、上限 200，120 留一倍余量
var ZU_BACKFILL_MAX_ROWS = 3000;
var ZU_PATCH_TIMER_MIN_MS = 50;          // T1 只记同步执行 ≥50ms
var ZU_PATCH_TIMER_SAMPLE = 10;          // v503：短定时的调度栈复采间隔（同一 handler 首次必抓，之后每 N 次抓 1 次）
var ZU_PATCH_RESUME_MAX_TRIES = 6;
var ZU_PATCH_RESUME_BACKOFF_MS = 600;    // stale/retryable-failure 退避 600ms×(attempt+1)
var ZU_PATCH_SELF_FAULT_LIMIT = 8;       // 运行态自禁用阈（不改持久配置）

var ZU_PATCH_TIMER_ID = "timer";
var ZU_PATCH_IDS = ZU_PATCH_REGULAR_IDS.concat(ZU_PATCH_EXPERIMENT_IDS).concat([ZU_PATCH_TIMER_ID]);
/* raw store 挂载时刻（perf 域）：pace 的挂载 5s 豁免窗口锚 */
var ZU_PATCH_STORE_PERF_AT = -1;

/* ---- 配置读取（zusage3.sysmonCfg v2，唯一事实源在 zuRcDefaultCfg/zuRcNormalizeCfg） ---- */
function zuPatchCfgGet() {
  try { var c = zuRcCfg(); if (c && typeof c === "object") return c; } catch (e) { }
  try { var c2 = state.sysmonCfg; if (c2 && typeof c2 === "object") return c2; } catch (e2) { }
  return null;
}
function zuPatchWants(id) {
  var c = zuPatchCfgGet();
  return !!(c && c.patches && typeof c.patches === "object" && c.patches[id] === true);
}
function zuPatchTimerWants() {
  var c = zuPatchCfgGet();
  return !!(c && c.observations && typeof c.observations === "object" && c.observations.timer === true);
}
function zuPatchThrottleBase() {
  var c = zuPatchCfgGet();
  var v = c && typeof c.throttleMs === "number" ? c.throttleMs : 120;
  if (!isFinite(v)) v = 120;
  return Math.min(1000, Math.max(30, Math.round(v)));
}

/* 成本预算缝（规则 12 合成）：集成者在 turn-stats.js subscribeStore 排定合并窗口时调用
 * zuPatchBudgetFloor(wait)，把「成本预算间隔」喂给统一下限；补丁只取 max，不串联。
 * 缺省 0 = 不抬（补丁关闭时插件行为逐字不变）。 */
var ZU_PATCH_BUDGET_MS = 0;
function zuPatchBudgetFloor(ms) {
  if (typeof ms === "number" && isFinite(ms) && ms > 0) ZU_PATCH_BUDGET_MS = Math.min(5000, Math.round(ms));
  else ZU_PATCH_BUDGET_MS = 0;
  return ZU_PATCH_BUDGET_MS;
}

/* ---- 基础探测 ---- */
function zuPatchDocHidden() {
  try { return typeof document === "object" && document && document.hidden === true; } catch (e) { return false; }
}
function zuPatchQueryOne(sel) {
  try { return typeof document === "object" && document && document.querySelector ? document.querySelector(sel) : null; } catch (e) { return null; }
}
function zuPatchPaneRootEl() {
  try {
    var nodes = typeof document === "object" && document && document.querySelectorAll ? document.querySelectorAll("div[data-session-pane-root]") : null;
    if (!nodes || !nodes.length) return null;
    for (var i = 0; i < nodes.length; i++) {
      var tid = "";
      try { tid = nodes[i].getAttribute("data-testid") || ""; } catch (e) { }
      if (tid.indexOf("workspace-main") >= 0) return nodes[i];
    }
    return nodes[0];
  } catch (e) { return null; }
}

/* ---- 原生 store 发现（桥包装层只有 getState/subscribe/off，不转发 loadOlder/loadAllOlder） ---- */
var ZU_PATCH_STORE_PANE = null, ZU_PATCH_STORE_GEN = null, ZU_PATCH_STORE_REF = null;
var ZU_PATCH_STORE_HINTS = ["store", "lease", "binding", "projectionStore", "conversationStore", "bundle", "value"];

function zuPatchLooksRawStore(o) {
  try {
    if (!o || (typeof o !== "object" && typeof o !== "function")) return false;
    return typeof o.subscribe === "function" && typeof o.getState === "function"
      && typeof o.loadOlder === "function" && o.subscribe.length === 1;
  } catch (e) { return false; }
}

/* 三份安装身份判定（zuPatchSync 的 identityCheck 与 zuPatchProbe 共用同一份，不抄第二份） */
function zuPatchIdentitySubscribe(t) {
  try { return typeof t.subscribe === "function" && t.subscribe.length === 1 && typeof t.getState === "function"; } catch (e) { return false; }
}
function zuPatchIdentityLoadAll(t) {
  try { return typeof t.loadAllOlder === "function"; } catch (e) { return false; }
}
function zuPatchIdentityLoadOlder(t) {
  try { return typeof t.loadOlder === "function"; } catch (e) { return false; }
}

function zuPatchSearchRaw(root, depth, box) {
  if (!root || (typeof root !== "object" && typeof root !== "function")) return null;
  if (depth > 3 || box.budget <= 0) return null;
  box.budget--;
  if (zuPatchLooksRawStore(root)) return root;
  for (var i = 0; i < ZU_PATCH_STORE_HINTS.length; i++) {
    var v = null;
    try { v = root[ZU_PATCH_STORE_HINTS[i]]; } catch (e) { continue; }
    if (!v || (typeof v !== "object" && typeof v !== "function")) continue;
    var hit = zuPatchSearchRaw(v, depth + 1, box);
    if (hit) return hit;
  }
  return null;
}

/* 从 SessionPane 根沿 fiber 有界搜索宿主原生 store：只接受同时满足
 * subscribe/getState/loadOlder 均为函数且 subscribe.length === 1 的对象；找不到返回 null。
 * 深度 ≤50 层 / 预算 6000 步 / hook 链 ≤60，单次同步完成；结果缓存到 pane 换代
 * （pane 节点或其 data-session-generation 变化即重搜，切换会话换 store 不吃旧缓存）。 */
function zuPatchFindRawStore(paneNode) {
  try {
    if (!paneNode || typeof paneNode !== "object") return null;
    var gen = "";
    try { gen = paneNode.getAttribute ? String(paneNode.getAttribute("data-session-generation") || "") : ""; } catch (e0) { gen = ""; }
    if (ZU_PATCH_STORE_PANE === paneNode && ZU_PATCH_STORE_GEN === gen && zuPatchLooksRawStore(ZU_PATCH_STORE_REF)) {
      return ZU_PATCH_STORE_REF;
    }
    var key = null, ks = null;
    try { ks = Object.keys(paneNode); } catch (e1) { ks = []; }
    for (var i = 0; i < ks.length; i++) {
      if (ks[i].indexOf("__reactFiber$") === 0 || ks[i].indexOf("__reactInternalInstance$") === 0) { key = ks[i]; break; }
    }
    if (!key) return null;
    var fiber = paneNode[key];
    var box = { budget: 6000 };
    for (var depth = 0; fiber && depth < 50 && box.budget > 0; depth++) {
      var hit = null, props = null, ms = null;
      try { props = fiber.memoizedProps; } catch (e2) { props = null; }
      try { ms = fiber.memoizedState; } catch (e3) { ms = null; }
      hit = zuPatchSearchRaw(props, 0, box);
      if (hit) { ZU_PATCH_STORE_PANE = paneNode; ZU_PATCH_STORE_GEN = gen; ZU_PATCH_STORE_REF = hit; return hit; }
      var hook = ms, guard = 0;
      while (hook && typeof hook === "object" && guard < 60 && box.budget > 0) {
        var hv = null;
        try { hv = hook.memoizedState; } catch (e4) { hv = null; }
        hit = zuPatchSearchRaw(hv, 0, box);
        if (hit) { ZU_PATCH_STORE_PANE = paneNode; ZU_PATCH_STORE_GEN = gen; ZU_PATCH_STORE_REF = hit; return hit; }
        try { hook = hook.next; } catch (e5) { break; }
        guard++;
      }
      try { fiber = fiber.return; } catch (e6) { break; }
    }
  } catch (e) { zuPatchFault("findRawStore"); }
  return null;
}

/* ---- 外部包装指纹信号（M1 fail-closed；perf-patches.md（git 历史） §E 方法包装指纹）----
 * 上游 lagfix 的包装带固定自有属性标记（store 三方法 /__lagfix/ 前缀）；window 定时器被非原生
 * 且非本插件 T1 的函数替换同理。zuRcLagfixDetect 并入本结果（typeof 守卫）；安装层另有注册表
 * ③b 硬门在每次包装前自检，不依赖本探测先行。探测全程 try/catch，抛错按 {kind:"probe-error"}
 * 返回（fail-closed）。 */
var ZU_PATCH_WRAP_ORIGS = new WeakMap();   // store → { subscribe, loadAllOlder, loadOlder } 首见原始引用快照

function zuPatchTimerNativeFn(fn) {
  try {
    if (typeof fn !== "function") return false;
    return /^\s*function\s+\w*\(\)\s*\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
  } catch (e) { return false; }
}

function zuPatchOwnTimerWrap(fn) {
  try {
    var p = ZU_PATCH_TIMER_PROBE;
    if (p && (fn === p.wrappedTimeout || fn === p.wrappedInterval)) return true;
    if (zuPatchOwnWrap(fn)) return true;   // restore 后的旧 probe 包装仍可识别（R2-A 同源登记）
  } catch (e) { }
  return false;
}

/* R3-A：带外部标记的包装识别——函数自身带 /__lagfix/ 前缀自有属性，或 store 上存在某个
 * /__lagfix/ 自有属性值是对象且其 .wrapped === 该函数（上游 lagfix 的记录形状，如
 * store.__lagfixThrottle = { orig, wrapped }）。首见快照据此给方法槽位打「带标记的外部
 * 包装」标记；探测异常按未标记处理（保持既有严格判定，不额外放宽）。 */
function zuPatchExtTaggedWrap(store, fn) {
  try {
    if (!fn || (typeof fn !== "object" && typeof fn !== "function")) return false;
    var fh = zuPatchLagfixMarkerHits(fn);
    if (fh && fh.length) return true;
    if (store && (typeof store === "object" || typeof store === "function")) {
      var names = Object.getOwnPropertyNames(store);
      for (var i = 0; i < names.length; i++) {
        if (typeof names[i] !== "string" || names[i].indexOf("__lagfix") !== 0) continue;
        var v = null;
        try { v = store[names[i]]; } catch (eV) { continue; }
        if (v && typeof v === "object" && v.wrapped === fn) return true;
      }
    }
  } catch (e) { }
  return false;
}

function zuPatchWrapSignals() {
  try {
    var out = [];
    var store = ZU_PATCH_STORE_REF;   // 最近一次发现的原生 store（未发现过为 null）
    if (store && (typeof store === "object" || typeof store === "function")) {
      /* (a) /__lagfix/ 自有属性标记：store 对象本身 + subscribe/loadAllOlder/loadOlder 三个方法 */
      var hits = [], names = [], i;
      try { names = Object.getOwnPropertyNames(store); } catch (e0) { return [{ kind: "probe-error" }]; }
      for (i = 0; i < names.length; i++) {
        if (typeof names[i] === "string" && names[i].indexOf("__lagfix") === 0) hits.push(names[i]);
      }
      var methods = ["subscribe", "loadAllOlder", "loadOlder"];
      for (var m = 0; m < methods.length; m++) {
        var fn = null;
        try { fn = store[methods[m]]; } catch (eM) { return [{ kind: "probe-error" }]; }
        if (fn && (typeof fn === "object" || typeof fn === "function")) {
          var mn = [];
          try { mn = Object.getOwnPropertyNames(fn); } catch (eN) { return [{ kind: "probe-error" }]; }
          for (var q = 0; q < mn.length; q++) {
            if (typeof mn[q] === "string" && mn[q].indexOf("__lagfix") === 0) hits.push(methods[m] + "." + mn[q]);
          }
        }
      }
      if (hits.length) out.push({ kind: "wrap-store", detail: hits.join(",") });
      /* (b) 首见快照比对（R2-A/R3-A）：漂移按可归属性分类，不把自家退场或带标记外部卸载
       * 误判成持续外部替换——
       *   current === 快照            → 无事；
       *   current 是自有包装           → 无事（本插件在位）；
       *   快照是自有包装（首见落在在位期、被污染）→ 与 ZU_PATCH_WRAP_SRC 里「包装时刻的被包引用」
       *     比对：current 已还原成该引用 = 本插件正常退场 → 刷快照不报信号；否则真漂移；
       *   快照是带标记的外部包装、current 不是本插件包装 → 外部已卸载（§F 第 4 步）→ 刷快照、
       *     清标记、不报信号；
       *   其余（快照与 current 都不是自有包装且不相等）→ wrap-replaced（真阳性，含无标记外部
       *     与宿主替换，fail-closed 不收编）。 */
      var snap = null;
      try { snap = ZU_PATCH_WRAP_ORIGS.get(store) || null; } catch (eW) { snap = null; }
      if (!snap) {
        try {
          var snapNew = { subscribe: store.subscribe, loadAllOlder: store.loadAllOlder, loadOlder: store.loadOlder, tagged: {} };
          for (var tm = 0; tm < methods.length; tm++) {
            if (zuPatchExtTaggedWrap(store, snapNew[methods[tm]])) snapNew.tagged[methods[tm]] = true;
          }
          ZU_PATCH_WRAP_ORIGS.set(store, snapNew);
        } catch (eS) { }
      } else {
        for (var r = 0; r < methods.length; r++) {
          var meth = methods[r], now2 = null;
          try { now2 = store[meth]; } catch (eC) { return [{ kind: "probe-error" }]; }
          if (now2 === snap[meth]) continue;
          if (zuPatchOwnWrap(now2)) continue;
          if (zuPatchOwnWrap(snap[meth]) && now2 === zuPatchWrapSrcOf(snap[meth])) {
            try { snap[meth] = now2; } catch (eR) { }
            continue;
          }
          if (snap.tagged && snap.tagged[meth]) {
            /* 带标记的外部包装已卸载：快照刷成当前引用并清标记，下一拍回到无信号基线 */
            try { snap[meth] = now2; snap.tagged[meth] = false; } catch (eT) { }
            continue;
          }
          out.push({ kind: "wrap-replaced", detail: meth });
        }
      }
    }
    /* (c) window 定时器非原生且非本插件 T1 包装（真机干净环境两者都是原生） */
    var tnames = ["setTimeout", "setInterval"];
    for (var t = 0; t < tnames.length; t++) {
      var tf = null;
      try { tf = window[tnames[t]]; } catch (eT) { return [{ kind: "probe-error" }]; }
      if (typeof tf === "function" && !zuPatchTimerNativeFn(tf) && !zuPatchOwnTimerWrap(tf)) {
        out.push({ kind: "wrap-timer", detail: tnames[t] });
      }
    }
    return out;
  } catch (e) {
    return [{ kind: "probe-error" }];
  }
}

/* ---- 会话切换信号（switchGuard / backfill 共用；MO 原地 sid 变化路径） ---- */
var ZU_PATCH_SWITCH_WALL_AT = 0;      // Date.now 域：switchGuard 10s 窗
var ZU_PATCH_SWITCH_PERF_AT = 0;      // perf 域
var ZU_PATCH_BACKFILL_AT = -1;        // perf 域：backfill 30s 窗入口（-1 = 未切换）
var ZU_PATCH_SWITCH_LAST_AT = -1e9;   // 150ms 去重
var ZU_PATCH_SWITCH_PREV_SID = "", ZU_PATCH_SWITCH_LAST_SID = "";
var ZU_PATCH_SID_MO = null;
var ZU_PATCH_STORE_DIRTY = false;     // M3：sid 一变 store 可能换代，下一帧强制重查重装

/* 真实切换判定：非 draft/空 sid 才算；A→B→A 往返合并为未切；150ms 双信号去重。
 * 脏标记与 store 发现缓存在任何 sid 变化（含 draft/往返/去重丢弃）时都置位——
 * 只要 pane 的 sid 属性动过，store 就可能已被宿主替换。 */
function zuPatchRecordSwitch(fromSid, toSid) {
  ZU_PATCH_STORE_DIRTY = true;
  ZU_PATCH_STORE_PANE = null; ZU_PATCH_STORE_GEN = null; ZU_PATCH_STORE_REF = null;
  var now = zuPatchNow();
  if (now - ZU_PATCH_SWITCH_LAST_AT < ZU_PATCH_SWITCH_DEDUPE_MS) return;
  if (toSid && toSid === ZU_PATCH_SWITCH_PREV_SID && fromSid === ZU_PATCH_SWITCH_LAST_SID) {
    ZU_PATCH_SWITCH_PREV_SID = fromSid;
    ZU_PATCH_SWITCH_LAST_AT = now;
    return;   // A→B→A 往返丢弃
  }
  ZU_PATCH_SWITCH_LAST_AT = now;
  ZU_PATCH_SWITCH_PREV_SID = fromSid || "";
  ZU_PATCH_SWITCH_LAST_SID = toSid || "";
  if (!toSid || toSid === "draft") return;
  ZU_PATCH_SWITCH_WALL_AT = Date.now();
  ZU_PATCH_SWITCH_PERF_AT = now;
  ZU_PATCH_BACKFILL_AT = now;
  ZU_PATCH_EFF_CACHE.at = -1e9;   // 冷静期下限立即生效
}

function zuPatchOnSidMutation(records) {
  try {
    if (stale()) return;
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (!rec || rec.attributeName !== "data-session-id" || !rec.target) continue;
      var to = "";
      try { to = rec.target.getAttribute("data-session-id") || ""; } catch (e) { continue; }
      zuPatchRecordSwitch(String(rec.oldValue || ""), to);
    }
  } catch (e) { zuPatchFault("sidMo"); }
}

/* 读并清 store 脏标记（M3）：门面 zuRcSyncModules 每帧消费；为真时即使签名未变也强制
 * 跑一次 zuPatchSync，让补丁迁到换代后的新 store（不新增定时器）。 */
function zuPatchTakeStoreDirty() {
  var v = ZU_PATCH_STORE_DIRTY;
  ZU_PATCH_STORE_DIRTY = false;
  return v;
}

/* R3-A 残余路径的用户授权重建基线（§F 第 4 步「复检」的显式出口，设置页「冲突暂停」子页
 * 经 typeof 守卫调用）：清空首见快照（换新 WeakMap，旧 store 下个检测拍按当前现场重记）、
 * 清外部冲突态（与 zuPatchExternal(null) 同款）、置 store 脏标记强制下一帧重跑 zuPatchSync。
 * 幂等；不碰任何宿主方法、不卸载外部包装——只把本插件的判定基线归零，供用户在卸载无标记
 * 外部 lagfix 后显式解除「卸载后持续报 wrap-replaced」的锁死。 */
function zuPatchRebaseline() {
  ZU_PATCH_WRAP_ORIGS = new WeakMap();
  try { zuPatchExternal(null); } catch (e) { }
  ZU_PATCH_STORE_DIRTY = true;
  return true;
}

var ZU_PATCH_SID_MO_TARGET = null;
function zuPatchSidProbeEnsure(paneEl) {
  if (ZU_PATCH_SID_MO) {
    if (ZU_PATCH_SID_MO_TARGET === paneEl) return true;
    /* MINOR 2：pane 节点被宿主重建（同 sid 同 generation）时旧节点上的观察已死——
     * 每次 sync 由调用方传入当前 pane 根，目标不一致即断开重挂，治理不静默丢失。 */
    try { ZU_PATCH_SID_MO.disconnect(); } catch (eD) { }
    ZU_PATCH_SID_MO_TARGET = null;
    if (!paneEl) { zuPatchSidProbeRelease(); return false; }
  }
  if (typeof MutationObserver !== "function" || !paneEl) return false;
  try {
    if (!ZU_PATCH_SID_MO) ZU_PATCH_SID_MO = new MutationObserver(zuPatchOnSidMutation);
    ZU_PATCH_SID_MO_TARGET = paneEl;
    ZU_PATCH_SID_MO.observe(paneEl, { attributes: true, attributeFilter: ["data-session-id"], attributeOldValue: true });
    return true;
  } catch (e) { ZU_PATCH_SID_MO = null; ZU_PATCH_SID_MO_TARGET = null; return false; }
}

function zuPatchSidProbeRelease() {
  try { if (ZU_PATCH_SID_MO) ZU_PATCH_SID_MO.disconnect(); } catch (e) { }
  ZU_PATCH_SID_MO = null;
  ZU_PATCH_SID_MO_TARGET = null;
}

/* ---- 面板信号（paneHold 常开检测 + paneSwitch 开合保护） ---- */
var ZU_PATCH_PANE_FRAME = null, ZU_PATCH_PANE_PANEL = null;
var ZU_PATCH_PANE_OPEN = false, ZU_PATCH_PANE_KNOWN = false;
var ZU_PATCH_PANE_MO = null, ZU_PATCH_PANE_GUARD_TIMER = null;
var ZU_PATCH_PANE_LAST_SWITCH_AT = -1e9, ZU_PATCH_PANE_LAST_SIGNAL = "";

/* 侧栏结构判定的只读部分（探测与 zuPatchPaneProbeSync 共用一份查询，不写任何模块态） */
function zuPatchPaneProbeQuery() {
  var frame = zuPatchQueryOne('[data-workspace-side-frame="true"]');
  var panel = null;
  if (frame) {
    try { panel = frame.closest ? frame.closest("[data-panel]") : null; } catch (e) { panel = null; }
  }
  return { frame: frame, panel: panel };
}

function zuPatchPaneProbeSync() {
  var q = zuPatchPaneProbeQuery();
  ZU_PATCH_PANE_FRAME = q.frame || null;
  ZU_PATCH_PANE_PANEL = q.panel || null;
  ZU_PATCH_PANE_KNOWN = !!ZU_PATCH_PANE_FRAME;
  return !!(ZU_PATCH_PANE_FRAME && ZU_PATCH_PANE_PANEL);
}

/* aria-hidden 非 "false" 按「不知道」处理：宁可不加常开保护，也不误关渐隐/抬节流。 */
function zuPatchReadPaneOpen() {
  try { return !!ZU_PATCH_PANE_FRAME && ZU_PATCH_PANE_FRAME.getAttribute("aria-hidden") === "false"; } catch (e) { return false; }
}

function zuPatchPaneOpenNow() {
  return ZU_PATCH_PANE_KNOWN && zuPatchReadPaneOpen();
}

function zuPatchPaneGuardStart() {
  zuPatchRootAttr("paneSwitch", true);
  ZU_PATCH_EFF_CACHE.at = -1e9;
  if (ZU_PATCH_PANE_GUARD_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_PANE_GUARD_TIMER); ZU_PATCH_PANE_GUARD_TIMER = null; }
  ZU_PATCH_PANE_GUARD_TIMER = zuPatchRawSetTimeout(function () {
    ZU_PATCH_PANE_GUARD_TIMER = null;
    if (stale()) { return; }
    zuPatchRootAttr("paneSwitch", false);
    ZU_PATCH_EFF_CACHE.at = -1e9;
  }, ZU_PATCH_PANE_GUARD_MS);
}

function zuPatchOnPaneSwitch(source) {
  var now = zuPatchNow();
  if (now - ZU_PATCH_PANE_LAST_SWITCH_AT < ZU_PATCH_PANE_SWITCH_DEDUPE_MS && source && ZU_PATCH_PANE_LAST_SIGNAL && ZU_PATCH_PANE_LAST_SIGNAL !== source) {
    return;   // 同一次开合同时改 aria-hidden 与 panel class：150ms 内只认一个来源
  }
  ZU_PATCH_PANE_LAST_SWITCH_AT = now;
  if (source) ZU_PATCH_PANE_LAST_SIGNAL = source;
  if (zuPatchAppliedState("paneSwitch") === "applied") zuPatchPaneGuardStart();
  ZU_PATCH_EFF_CACHE.at = -1e9;
}

function zuPatchOnPaneMutation(records) {
  try {
    if (stale() || !ZU_PATCH_PANE_FRAME) return;
    var saw = false, src = "";
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (!rec) continue;
      if (rec.target === ZU_PATCH_PANE_FRAME && rec.attributeName === "aria-hidden") {
        var open = zuPatchReadPaneOpen();
        if (open !== ZU_PATCH_PANE_OPEN) { ZU_PATCH_PANE_OPEN = open; saw = true; src = "aria"; }
      } else if (ZU_PATCH_PANE_PANEL && rec.target === ZU_PATCH_PANE_PANEL && rec.attributeName === "class") {
        var cls = "", old = rec.oldValue || "";
        try { cls = ZU_PATCH_PANE_PANEL.getAttribute("class") || ""; } catch (e) { }
        // 宿主只在显式展开/收起时加 transition-[flex-grow]；拖拽改宽不加
        if (cls.indexOf("transition-[flex-grow]") >= 0 && old.indexOf("transition-[flex-grow]") < 0) {
          var open2 = zuPatchReadPaneOpen();
          if (open2 !== ZU_PATCH_PANE_OPEN) ZU_PATCH_PANE_OPEN = open2;
          saw = true;
          if (!src) src = "class";
        }
      }
    }
    if (saw) zuPatchOnPaneSwitch(src);
  } catch (e) { zuPatchFault("paneMo"); }
}

function zuPatchPaneSwitchProbeEnsure() {
  if (ZU_PATCH_PANE_MO) return true;
  if (typeof MutationObserver !== "function" || !ZU_PATCH_PANE_FRAME) return false;
  try {
    ZU_PATCH_PANE_MO = new MutationObserver(zuPatchOnPaneMutation);
    ZU_PATCH_PANE_MO.observe(ZU_PATCH_PANE_FRAME, { attributes: true, attributeFilter: ["aria-hidden"] });
    if (ZU_PATCH_PANE_PANEL) {
      ZU_PATCH_PANE_MO.observe(ZU_PATCH_PANE_PANEL, { attributes: true, attributeFilter: ["class"], attributeOldValue: true });
    }
    return true;
  } catch (e) { ZU_PATCH_PANE_MO = null; return false; }
}

function zuPatchPaneSwitchProbeRelease() {
  try { if (ZU_PATCH_PANE_MO) ZU_PATCH_PANE_MO.disconnect(); } catch (e) { }
  ZU_PATCH_PANE_MO = null;
  if (ZU_PATCH_PANE_GUARD_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_PANE_GUARD_TIMER); ZU_PATCH_PANE_GUARD_TIMER = null; }
  zuPatchRootAttr("paneSwitch", false);
  ZU_PATCH_PANE_LAST_SWITCH_AT = -1e9;
  ZU_PATCH_PANE_LAST_SIGNAL = "";
}

/* ---- 回前台（refocus）与后台补发 ---- */
var ZU_PATCH_BGFLUSHERS = [];
var ZU_PATCH_REFOCUS_UNTIL = 0, ZU_PATCH_LAST_REFOCUS_AT = -1e9, ZU_PATCH_LAST_BLUR_AT = -1;
var ZU_PATCH_REFOCUS_FLUSH_TIMER = null;
var ZU_PATCH_VIS_BOUND = false, ZU_PATCH_FOCUS_BOUND = false;

/* 每个合并订阅在 bgFlushers 登记一个只补发自己 pending 的 flusher；返回 true 才是真补发。 */
function zuPatchFlushBackgroundNow() {
  var list = ZU_PATCH_BGFLUSHERS.slice();
  for (var i = 0; i < list.length; i++) {
    try { list[i](); } catch (e) { }
  }
}

function zuPatchOnRefocus(source, now) {
  now = now || zuPatchNow();
  if (stale()) return;
  var fresh = !(now - ZU_PATCH_LAST_REFOCUS_AT < ZU_PATCH_REFOCUS_DEDUPE_MS);
  if (fresh) {
    ZU_PATCH_LAST_REFOCUS_AT = now;
    if (zuPatchWants("refocus")) {
      ZU_PATCH_REFOCUS_UNTIL = now + ZU_PATCH_REFOCUS_GUARD_MS;
      ZU_PATCH_EFF_CACHE.at = -1e9;
    }
  }
  if (zuPatchAppliedState("refocus") === "applied") {
    // 不在事件回调里同步遍历补发：先让窗口恢复/首帧，120ms 后合并到同一任务补发一次
    if (!ZU_PATCH_REFOCUS_FLUSH_TIMER) {
      ZU_PATCH_REFOCUS_FLUSH_TIMER = zuPatchRawSetTimeout(function () {
        ZU_PATCH_REFOCUS_FLUSH_TIMER = null;
        if (stale()) return;
        zuPatchFlushBackgroundNow();
      }, ZU_PATCH_REFOCUS_DELAY_MS);
    }
  } else {
    zuPatchFlushBackgroundNow();   // 基线：refocus 关闭时回前台仍立即补发挂起通知
  }
}

function zuPatchOnVisibilityChange() {
  try {
    if (zuPatchDocHidden()) return;
    zuPatchOnRefocus("visible");
  } catch (e) { }
}

function zuPatchOnWindowBlur() {
  try { ZU_PATCH_LAST_BLUR_AT = zuPatchNow(); } catch (e) { }
}

function zuPatchOnWindowFocus() {
  try {
    if (zuPatchDocHidden()) return;
    if (ZU_PATCH_LAST_BLUR_AT < 0) return;   // 首次加载的 focus 没有前置 blur，不算回前台
    ZU_PATCH_LAST_BLUR_AT = -1;
    zuPatchOnRefocus("focus");
  } catch (e) { }
}

function zuPatchVisListeners(on) {
  try {
    if (on && !ZU_PATCH_VIS_BOUND) {
      document.addEventListener("visibilitychange", zuPatchOnVisibilityChange);
      ZU_PATCH_VIS_BOUND = true;
    } else if (!on && ZU_PATCH_VIS_BOUND) {
      document.removeEventListener("visibilitychange", zuPatchOnVisibilityChange);
      ZU_PATCH_VIS_BOUND = false;
    }
  } catch (e) { }
}

function zuPatchFocusListeners(on) {
  try {
    if (on && !ZU_PATCH_FOCUS_BOUND) {
      window.addEventListener("blur", zuPatchOnWindowBlur);
      window.addEventListener("focus", zuPatchOnWindowFocus);
      ZU_PATCH_FOCUS_BOUND = true;
    } else if (!on && ZU_PATCH_FOCUS_BOUND) {
      window.removeEventListener("blur", zuPatchOnWindowBlur);
      window.removeEventListener("focus", zuPatchOnWindowFocus);
      ZU_PATCH_FOCUS_BOUND = false;
    }
  } catch (e) { }
}

/* ---- 滚动（mask 属性 + pace 的最近时间线滚动锚）；capture 阶段：scroll 不冒泡 ---- */
var ZU_PATCH_SCROLL_AT = -1;
var ZU_PATCH_MASK_TIMER = null, ZU_PATCH_MASK_DEADLINE = 0;
var ZU_PATCH_SCROLL_BOUND = false;
/* v0.4.6 遮罩自检：宿主 4.x 的消息层已经没有渐隐，开关开着也不再写 data-zu-patch-mask。
 * 判断在下一帧里读一次计算样式（样式本来就要在那一帧重算，不额外强制布局），不在滚动事件处理里同步执行，
 * 也不新增定时器。暂停观测期间不读文档、不写属性。判断结果只在内存，不写 localStorage。 */
var ZU_PATCH_MASK_STATE = -1;          /* -1 未判断 / 0 无遮罩 / 1 有遮罩 */
var ZU_PATCH_MASK_CHECKED_AT = 0;
var ZU_PATCH_MASK_EL = null;
var ZU_PATCH_MASK_RAF = 0;
var ZU_PATCH_MASK_RECHECK_MS = 60000;  /* 判断结果的有效期；只在滚动/面板重建时顺带复核，不新增定时器 */
var ZU_PATCH_MASK_RETRY_MS = 1000;     /* 判断不出时最多每秒重试一次，不锁满 60 秒 */
var ZU_PATCH_MESSAGE_LAYER_SEL = '[data-v4-timeline-message-layer="true"]';

function zuPatchMaskState() { return ZU_PATCH_MASK_STATE; }
function zuPatchMaskProbeCancel() {
  if (ZU_PATCH_MASK_RAF) { try { cancelAnimationFrame(ZU_PATCH_MASK_RAF); } catch (e) { } ZU_PATCH_MASK_RAF = 0; }
}
function zuPatchMaskProbeReset() {
  zuPatchMaskProbeCancel();
  ZU_PATCH_MASK_STATE = -1;
  ZU_PATCH_MASK_CHECKED_AT = 0;
  ZU_PATCH_MASK_EL = null;
}
function zuPatchMaskWanted() {
  return !!(zuPatchWants("mask") && zuPatchAppliedState("mask") === "applied");
}
function zuPatchMaskProbeSchedule() {
  if (!zuPatchMaskWanted() || ZU_PATCH_MASK_RAF) return;
  var now = zuPatchNow();
  var wait = ZU_PATCH_MASK_STATE === -1 ? ZU_PATCH_MASK_RETRY_MS : ZU_PATCH_MASK_RECHECK_MS;
  var isStale = !ZU_PATCH_MASK_CHECKED_AT || now - ZU_PATCH_MASK_CHECKED_AT >= wait;
  var gone = !!ZU_PATCH_MASK_EL && !ZU_PATCH_MASK_EL.isConnected;
  if (!(isStale || gone)) return;
  try { ZU_PATCH_MASK_RAF = requestAnimationFrame(zuPatchMaskJudge); } catch (e) { ZU_PATCH_MASK_RAF = 0; }
}
/* 遮罩判定的只读部分（v0.4.6 自检与 zuPatchProbe 共用同一份判定，不写任何状态）：
 * 返回 { state, el }；state -1 未判断（元素缺失或读不到计算样式）/ 0 无遮罩 / 1 有遮罩。
 * 抛错上抛给调用方（自检路径保持整体 catch → STATE=-1 的既有语义）。 */
function zuPatchMaskJudgeRead() {
  var el = null;
  if (typeof document.querySelector === "function") el = document.querySelector(ZU_PATCH_MESSAGE_LAYER_SEL);
  var v = null;
  if (el && typeof window.getComputedStyle === "function") {
    var cs = window.getComputedStyle(el);
    if (cs) v = String(cs.maskImage || cs.webkitMaskImage || "");
  }
  /* 读不到计算样式（或样式对象里没有这个属性）时保持「未判断」：不能把「没读到」说成「宿主已移除」 */
  if (v === null) return { state: -1, el: el };
  var t = String(v).trim();
  return { state: !t ? -1 : (/^none$/i.test(t) ? 0 : 1), el: el };
}

function zuPatchMaskJudge() {
  ZU_PATCH_MASK_RAF = 0;
  try {
    if (stale()) return;
    var r = zuPatchMaskJudgeRead();
    var next = r.state;
    ZU_PATCH_MASK_EL = r.el;
    ZU_PATCH_MASK_CHECKED_AT = zuPatchNow();
    ZU_PATCH_MASK_STATE = next;
    /* v0.4.6：判定即生效——有遮罩就地补属性与 180ms 定时器（首个滚动手势不再漏优化），
     * 没有则走 inactive 分支（幂等清理）。 */
    if (next === 1) {
      zuPatchRootAttr("mask", true);
      ZU_PATCH_MASK_DEADLINE = zuPatchNow() + ZU_PATCH_MASK_IDLE_MS;
      if (!ZU_PATCH_MASK_TIMER) ZU_PATCH_MASK_TIMER = zuPatchSelfTimeout(zuPatchMaskIdleCheck, ZU_PATCH_MASK_IDLE_MS);
    } else {
      zuPatchRootAttr("mask", false);
      if (ZU_PATCH_MASK_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_MASK_TIMER); ZU_PATCH_MASK_TIMER = null; }
      ZU_PATCH_MASK_DEADLINE = 0;
    }
  } catch (e) {
    ZU_PATCH_MASK_STATE = -1;
  }
}

function zuPatchMaskIdleCheck() {
  ZU_PATCH_MASK_TIMER = null;
  if (stale()) { zuPatchRootAttr("mask", false); return; }
  var left = ZU_PATCH_MASK_DEADLINE - zuPatchNow();
  if (left > 0 && zuPatchAppliedState("mask") === "applied") {
    // deadline + 单定时器自重排：不给每个 scroll 事件 clearTimeout 制造抖动
    ZU_PATCH_MASK_TIMER = zuPatchSelfTimeout(zuPatchMaskIdleCheck, Math.ceil(left));
    return;
  }
  ZU_PATCH_MASK_DEADLINE = 0;
  zuPatchRootAttr("mask", false);
}

function zuPatchOnDocScroll(ev) {
  try {
    if (stale()) return;
    var el = ev && ev.target;
    if (!el || el === document) return;
    var hit = false;
    if (typeof el.matches === "function") hit = !!el.matches('[data-v4-timeline-scroll="true"]');
    if (!hit) return;
    if (zuPatchAppliedState("pace") === "applied") ZU_PATCH_SCROLL_AT = zuPatchNow();
    if (zuPatchAppliedState("mask") !== "applied") return;
    /* v0.4.6：首次滚动后的下一帧自检一次；宿主已无遮罩就不写属性、不挂定时器 */
    zuPatchMaskProbeSchedule();
    if (ZU_PATCH_MASK_STATE !== 1) return;
    zuPatchRootAttr("mask", true);
    ZU_PATCH_MASK_DEADLINE = zuPatchNow() + ZU_PATCH_MASK_IDLE_MS;
    if (!ZU_PATCH_MASK_TIMER) ZU_PATCH_MASK_TIMER = zuPatchSelfTimeout(zuPatchMaskIdleCheck, ZU_PATCH_MASK_IDLE_MS);
  } catch (e) { }
}

function zuPatchScrollListener(on) {
  try {
    if (on && !ZU_PATCH_SCROLL_BOUND) {
      document.addEventListener("scroll", zuPatchOnDocScroll, true);
      ZU_PATCH_SCROLL_BOUND = true;
    } else if (!on && ZU_PATCH_SCROLL_BOUND) {
      document.removeEventListener("scroll", zuPatchOnDocScroll, true);
      ZU_PATCH_SCROLL_BOUND = false;
      if (ZU_PATCH_MASK_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_MASK_TIMER); ZU_PATCH_MASK_TIMER = null; }
      ZU_PATCH_MASK_DEADLINE = 0;
      zuPatchMaskProbeReset();   /* v0.4.6：暂停观测时一并收起自检（摘属性、清定时器、取消未执行的判断） */
      zuPatchRootAttr("mask", false);
    }
  } catch (e) { }
}

/* ---- 分享意图位（bigSession 放行判定的一半） ---- */
var ZU_PATCH_SHARE_UNTIL = 0, ZU_PATCH_SHARE_BOUND = false;

function zuPatchOnShareClick(ev) {
  try {
    var t = ev && ev.target;
    if (t && t.closest && t.closest('[data-testid="conversation-share-trigger"]')) {
      ZU_PATCH_SHARE_UNTIL = Date.now() + ZU_PATCH_SHARE_INTENT_MS;
    }
  } catch (e) { }
}

function zuPatchShareListener(on) {
  try {
    if (on && !ZU_PATCH_SHARE_BOUND) {
      document.addEventListener("click", zuPatchOnShareClick, true);
      ZU_PATCH_SHARE_BOUND = true;
    } else if (!on && ZU_PATCH_SHARE_BOUND) {
      document.removeEventListener("click", zuPatchOnShareClick, true);
      ZU_PATCH_SHARE_BOUND = false;
      ZU_PATCH_SHARE_UNTIL = 0;
    }
  } catch (e) { }
}

function zuPatchShareActiveNow() {
  if (Date.now() < ZU_PATCH_SHARE_UNTIL) return true;
  return !!zuPatchQueryOne('[data-testid="conversation-share-popover"],[data-testid="conversation-share-selection-dock"],[data-testid="conversation-share-confirmation-dock"],[data-testid="conversation-share-permission-picker"]');
}

/* ---- CSS：一份常量 <style> + documentElement 属性（dispose 全清） ---- */
var ZU_PATCH_CSS_TEXT =
  '[data-zu-patch-mask="1"] [data-v4-timeline-message-layer="true"]{-webkit-mask-image:none !important;mask-image:none !important}' +
  '[data-zu-patch-paneSwitch="1"] [data-panel]:has([data-workspace-side-frame="true"]){transition-duration:0s !important}' +
  '[data-zu-patch-paneSwitch="1"] [data-v4-timeline-message-layer="true"]{-webkit-mask-image:none !important;mask-image:none !important}' +
  '[data-zu-patch-cv="1"] [data-v4-turn-unit="true"]:not([data-v4-running-live-tail]) [data-row-id]{content-visibility:auto;contain-intrinsic-size:auto 160px}';
var ZU_PATCH_STYLE_EL = null;

function zuPatchStyleEnsure() {
  if (ZU_PATCH_STYLE_EL) return;
  try {
    var el = document.createElement("style");
    el.id = "zu-patch-style";
    el.textContent = ZU_PATCH_CSS_TEXT;   // 固定常量串，无任何动态内容
    (document.head || document.documentElement).appendChild(el);
    ZU_PATCH_STYLE_EL = el;
  } catch (e) { ZU_PATCH_STYLE_EL = null; }
}

function zuPatchStyleRemove() {
  var el = ZU_PATCH_STYLE_EL;
  ZU_PATCH_STYLE_EL = null;
  if (!el) return;
  try { if (el.parentNode) el.parentNode.removeChild(el); } catch (e) { }
}

function zuPatchRootAttr(id, on) {
  try {
    var root = document.documentElement;
    if (!root || !root.setAttribute) return;
    var name = "data-zu-patch-" + id;
    if (on) {
      if (root.getAttribute(name) !== "1") root.setAttribute(name, "1");
    } else if (root.getAttribute(name) === "1") {
      root.removeAttribute(name);
    }
  } catch (e) { }
}

/* ---- 统一有效窗口（合成下限；phase0/06 §2） ----
 * 1s 缓存只装 adaptive/switchGuard/paneHold 三个慢变下限；成本预算间隔、quiet 与 refocus
 * 即时项不进缓存——预算每通知可变、面板一关/窗口一结束必须当拍恢复。 */
/* 1s 缓存按成分拆开（msAdaptive / msOther）：帧样本在两次 sync 之间过期（MINOR 5）时，
 * 消费侧仍能只剔除 adaptive 分量、保留 switchGuard/paneHold，不整缓存作废重算。 */
var ZU_PATCH_EFF_CACHE = { at: -1e9, msAdaptive: 0, msOther: 0 };
var ZU_PATCH_LISTENER_ERR = 0;

function zuPatchFrameFresh() {
  try {
    var s = zuRcStoreSample("performance", "electron");
    if (!s || typeof s !== "object") return false;
    var at = s.sampledAt;
    if (typeof at !== "number" || !isFinite(at) || Date.now() - at > ZU_PATCH_FRAME_STALE_MS) return false;
    var v = typeof s.value === "number" ? s.value : (s.values && typeof s.values.p95 === "number" ? s.values.p95 : NaN);
    return isFinite(v);
  } catch (e) { return false; }
}

function zuPatchAdaptiveFloor() {
  try {
    if (!zuPatchFrameFresh()) return 0;   // 过期样本不抬下限：观测停更后回落基础窗口，不沿用旧 P95
    var s = zuRcStoreSample("performance", "electron");
    if (!s || typeof s !== "object") return 0;
    var v = typeof s.value === "number" ? s.value : (s.values && typeof s.values.p95 === "number" ? s.values.p95 : NaN);
    if (!isFinite(v)) return 0;
    if (v >= 150) return ZU_PATCH_ADAPT_HI_MS;
    if (v >= 80) return ZU_PATCH_ADAPT_LO_MS;
    return 0;   // 健康 P95：样本有效但不抬窗口（不因低值 deferred）
  } catch (e) { return 0; }
}

/* v0.4.6 5.8 风暴期：stormGuard 补丁 + 合并刷新（throttle）+ 卡顿来源定位（laf 观测）同时开着才启用。
 * 数据只来自 LoAF 观察器回调（observe 分片），补丁侧只读它的 active 状态。 */
function zuPatchStormWanted() {
  try {
    var cfg = zuRcCfg();
    return !!(zuPatchWants("stormGuard") && cfg && cfg.observe && cfg.observations && cfg.observations.laf);
  } catch (e) { return false; }
}

function zuPatchEffMs(now) {
  var ms = zuPatchThrottleBase();
  if (ZU_PATCH_BUDGET_MS > ms) ms = ZU_PATCH_BUDGET_MS;   // 成本预算间隔：max 合成，不串联
  var cached;
  if (now - ZU_PATCH_EFF_CACHE.at < 1000) {
    cached = ZU_PATCH_EFF_CACHE.msOther;
    if (ZU_PATCH_EFF_CACHE.msAdaptive > 0 && zuPatchFrameFresh()) {
      if (ZU_PATCH_EFF_CACHE.msAdaptive > cached) cached = ZU_PATCH_EFF_CACHE.msAdaptive;
    }
  } else {
    cached = 0;
    var adaptMs = 0;
    if (zuPatchAppliedState("adaptive") === "applied") {
      adaptMs = zuPatchAdaptiveFloor();
      if (adaptMs > cached) cached = adaptMs;
    }
    var other = 0;
    if (zuPatchAppliedState("switchGuard") === "applied" && Date.now() - ZU_PATCH_SWITCH_WALL_AT < ZU_PATCH_SWITCH_WINDOW_MS) {
      if (ZU_PATCH_FLOOR_SWITCH_MS > other) other = ZU_PATCH_FLOOR_SWITCH_MS;
    }
    if (zuPatchAppliedState("paneHold") === "applied" && zuPatchPaneOpenNow()) {
      if (ZU_PATCH_FLOOR_PANEHOLD_MS > other) other = ZU_PATCH_FLOOR_PANEHOLD_MS;
    }
    if (other > cached) cached = other;
    ZU_PATCH_EFF_CACHE = { at: now, msAdaptive: adaptMs, msOther: other };
  }
  if (cached > ms) ms = cached;
  if (zuPatchAppliedState("quiet") === "applied" && zuPatchPaneOpenNow() && ZU_PATCH_FLOOR_QUIET_MS > ms) ms = ZU_PATCH_FLOOR_QUIET_MS;
  if (zuPatchAppliedState("refocus") === "applied" && ZU_PATCH_REFOCUS_UNTIL && now < ZU_PATCH_REFOCUS_UNTIL && ZU_PATCH_FLOOR_REFOCUS_MS > ms) ms = ZU_PATCH_FLOOR_REFOCUS_MS;
  /* v0.4.6 5.8：风暴期下限同样不进缓存——进入/退出都要当拍生效，退出后不拖尾 */
  if (zuPatchStormWanted()) {
    if (typeof zuPerfStormPrune === "function") zuPerfStormPrune(now);
    if (typeof zuPerfStormActive === "function" && zuPerfStormActive() && ZU_PATCH_STORM_FLOOR_MS > ms) ms = ZU_PATCH_STORM_FLOOR_MS;
  }
  return ms;
}

/* ---- throttle：渲染通知合并（唯一的核心包装器） ----
 * 只接管一参 subscribe(listener)；selector/未知签名原样放行；插件自有订阅（__zuOwnListener）
 * 直通原始 subscribe。窗口按 store 实例存 WeakMap（React 每 commit 重订阅，闭包级窗口会归零）；
 * trailing 必达：pending 必有唯一尾随定时器在窗口届满 fire，短轮终态最迟延迟一个下限窗口但不丢。 */
function zuPatchMakeThrottleSubscribe(origSubscribe) {
  var wins = new WeakMap();
  var sharedWin = { last: 0 };
  var gen = ZU_PATCH_GEN;
  function winOf(self) {
    if (!self || (typeof self !== "object" && typeof self !== "function")) return sharedWin;
    var w = wins.get(self);
    // last 初值 -1e9：页面启动早期 performance.now() 可能小于窗口，0 初值会让首个通知白等一个窗口
    if (!w) { w = { last: -1e9 }; wins.set(self, w); }
    return w;
  }
  return function (cb) {
    // 只接管标准一参订阅：把 selector 当 listener 包会让真 listener 永不触发，等于冻结 UI
    if (arguments.length !== 1 || typeof cb !== "function") return origSubscribe.apply(this, arguments);
    // 插件自有订阅直通：通知保真（无宿主窗口延迟），成本由规则 12 预算独占治理
    if (cb && cb.__zuOwnListener === true) return origSubscribe.call(this, cb);
    var self = this;
    var win = winOf(self);
    var timer = null, pending = false, lastArgs = null, lastThis = null;
    function fire() {
      // 代际已变（还原/换代/总撤）：已排的尾随回调不得再按旧参数补发（订阅已直通，补发即重复）
      if (gen !== ZU_PATCH_GEN) { lastArgs = null; lastThis = null; pending = false; return; }
      win.last = zuPatchNow();
      var args = lastArgs, deliverThis = lastThis;
      lastArgs = null;
      lastThis = null;
      try { cb.apply(deliverThis, args || []); } catch (e) {
        // 宿主 listener 的异常不向 React/宿主冒泡；每页只记一条诊断
        if (!ZU_PATCH_LISTENER_ERR) {
          ZU_PATCH_LISTENER_ERR = 1;
          try { var f = FATAL.patchListenerErr || (FATAL.patchListenerErr = { n: 0 }); f.n++; } catch (e2) { }
        }
      }
    }
    function wrapped() {
      // 旧闭包直通：还原/换代后旧订阅不再合并，立即放行（保留宿主调用 this）
      if (gen !== ZU_PATCH_GEN) return cb.apply(this, arguments);
      lastArgs = arguments;
      lastThis = this;
      // 运行态开关：关闭后已订阅组件立即恢复即时通知（不等待重订阅）
      if (!zuPatchWants("throttle")) {
        if (timer) { zuPatchRawClearTimeout(timer); timer = null; pending = false; }
        fire();
        return;
      }
      // 后台窗口：主动压到最多 1s 一通知；回前台补发由 refocus/visibility 路径完成，不丢终态
      if (zuPatchAppliedState("hidden") === "applied" && zuPatchDocHidden()) {
        if (!pending) {
          pending = true;
          timer = zuPatchSelfTimeout(function throttledFlush() { timer = null; pending = false; fire(); }, ZU_PATCH_FLOOR_HIDDEN_MS);
        }
        return;
      }
      var nowMs = zuPatchNow();
      var winMs = zuPatchEffMs(nowMs);
      var wait = win.last + winMs - nowMs;
      if (wait <= 0) {
        if (timer) { zuPatchRawClearTimeout(timer); timer = null; pending = false; }
        fire();
      } else if (!pending) {
        // 只在 pending 空时排一个尾随定时器：持续流式不无限推迟，窗口届满必达
        pending = true;
        timer = zuPatchSelfTimeout(function throttledFlush() { timer = null; pending = false; fire(); }, wait);
      }
    }
    var flushNow = function () {
      if (!pending || !timer) return false;
      zuPatchRawClearTimeout(timer);
      timer = null;
      pending = false;
      fire();
      return true;
    };
    var un = origSubscribe.call(self, wrapped);   /* 订阅成功才登记：宿主 store 的 subscribe 抛错时（flushNow 还没进清单）不留下永远退订不掉的清理项 */
    ZU_PATCH_BGFLUSHERS.push(flushNow);
    return function () {
      var i = ZU_PATCH_BGFLUSHERS.indexOf(flushNow);
      if (i >= 0) ZU_PATCH_BGFLUSHERS.splice(i, 1);
      if (timer) { zuPatchRawClearTimeout(timer); timer = null; pending = false; }
      try { if (typeof un === "function") un(); } catch (e) { }
    };
  };
}

/* ---- loadOlder 共享包装（pace + backfill；patchId "pace" 持层，backfill 镜像状态） ---- */
function zuPatchReadLoadedRows(store) {
  try {
    var st = store && store.state ? store.state : null;
    var snap = st && st.snapshot;
    var rows = snap && snap.rows;
    var win = rows && rows.window;
    if (Array.isArray(win)) return win.length;
    if (win && typeof win.length === "number") return win.length;
  } catch (e) { }
  return null;
}

function zuPatchMakeLoadOlderWrap(orig) {
  var gen = ZU_PATCH_GEN;
  var callsSeen = 0;   // 包装生命周期内所有调用数（首调豁免判定与观测/开关解耦）
  var pace = { allowed: 0, skipped: 0, lastAllowedAt: -1e9 };
  var page = { applied: 0, passthrough: 0 };
  function callOrig(self, args) {
    // backfill：只对「真实切换后 30s 内、无参、行数 ≤3000」的补页改用 120 行；
    // 显式参数（含 undefined）一律原样直通且不计数；不跳过、不合并、不缓存
    if (zuPatchWants("backfill") && args.length === 0) {
      var since = ZU_PATCH_BACKFILL_AT >= 0 ? zuPatchNow() - ZU_PATCH_BACKFILL_AT : Infinity;
      var rows = zuPatchReadLoadedRows(self);
      if (since <= ZU_BACKFILL_WINDOW_MS && rows !== null && rows <= ZU_BACKFILL_MAX_ROWS) {
        page.applied++;
        return orig.call(self, ZU_BACKFILL_PAGE_LIMIT);
      }
      page.passthrough++;
    }
    return orig.apply(self, args);
  }
  var wrapped = function () {
    "use strict";
    // 旧闭包直通：还原/换 store/宿主替换后，旧引用必须彻底放行，不得再跳过或计数
    if (gen !== ZU_PATCH_GEN) return orig.apply(this, arguments);
    var firstSeen = callsSeen === 0;
    callsSeen++;
    // pace：只对「距最近时间线滚动 ≤2s」的调用降频；首调与挂载 5s 窗豁免
    //（SessionPane 冷快照修复补拉依赖豁免，宿主不重试被跳的游标拉取）
    if (zuPatchWants("pace")) {
      var pn = zuPatchNow();
      var initialHit = firstSeen || (ZU_PATCH_STORE_PERF_AT >= 0 && pn - ZU_PATCH_STORE_PERF_AT <= ZU_PACE_INITIAL_WINDOW_MS);
      var scrollHit = !initialHit && ZU_PATCH_SCROLL_AT >= 0 && pn - ZU_PATCH_SCROLL_AT <= ZU_PACE_SCROLL_WINDOW_MS;
      var bigEnough = false;
      if (scrollHit) {
        var rowsNow = zuPatchReadLoadedRows(this);
        bigEnough = rowsNow !== null && rowsNow > ZU_PACE_MIN_ROWS;
      }
      if (scrollHit && bigEnough) {
        if (pn - pace.lastAllowedAt < ZU_PACE_INTERVAL_MS) {
          pace.skipped++;
          // 返回已结算 promise：不碰原方法、不进明细、不计数——跳过的调用不消耗 backfill 的
          // 120 行页（pace 先判、backfill 后定页大小）；下一次滚动会带更新锚点自然重试
          return Promise.resolve();
        }
        pace.lastAllowedAt = pn;
      }
      pace.allowed++;
    }
    // 观测上报（perf-observe §B 补页观测）：只读记时延 / 成败 / 前后行数 / 触发分类，不改返回值
    var observe = typeof zuPerfOlderWrapped === "function" && (typeof zuPerfOlderWanted !== "function" || zuPerfOlderWanted());   // 观测键 older 关着就不做任何准备
    var t0 = observe ? zuPatchNow() : 0, rowsBefore = observe ? zuPatchReadLoadedRows(this) : null, trigger = "unknown";
    if (observe) {
      /* 带显式参数的调用是显式行为（搜索 / 分享等），不归进宿主自动补拉的 initial / scroll 桶。
       * 滚动时刻 ZU_PATCH_SCROLL_AT 只在 pace 补丁生效时才更新：只开 backfill 时滚动触发会记成 unknown */
      trigger = arguments.length > 0 ? "unknown"
        : firstSeen || (ZU_PATCH_STORE_PERF_AT >= 0 && t0 - ZU_PATCH_STORE_PERF_AT <= ZU_PACE_INITIAL_WINDOW_MS) ? "initial"
        : (ZU_PATCH_SCROLL_AT >= 0 && t0 - ZU_PATCH_SCROLL_AT <= ZU_PACE_SCROLL_WINDOW_MS) ? "scroll" : "unknown";
    }
    var self = this, report = function (ok, at) {
      try { zuPerfOlderWrapped({ t: Date.now(), mt: Math.round(t0), ms: at - t0, ok: ok, rowsBefore: rowsBefore, rowsAfter: zuPatchReadLoadedRows(self), trigger: trigger }); } catch (e) { }
    };
    var ret;
    // 主防线：原 Promise 引用 / this / 异常对象 / 加载状态原样保留（callOrig 单一出口）；观测只挂在旁边，不进这条链
    try { ret = callOrig(this, arguments); }   // 同步异常/原 Promise 引用/this/加载状态原样保留：callOrig 出口统一
    catch (e) { if (observe) report(false, zuPatchNow()); throw e; }
    if (observe) {
      if (ret && typeof ret.then === "function") ret.then(function () { report(true, zuPatchNow()); }, function () { report(false, zuPatchNow()); });
      else report(true, zuPatchNow());
    }
    return ret;
  };
  try { wrapped.__zuPatchPace = pace; } catch (e) { }
  try { wrapped.__zuPatchPage = page; } catch (e) { }
  return wrapped;
}

/* ---- bigSession：loadAllOlder 守卫（非分享场景返回已结算 not-enough-queries） ---- */
var ZU_PATCH_BLOCKED_STORE = null, ZU_PATCH_LOADALL_INFLIGHT_AT = 0, ZU_PATCH_RESUME_TIMER = null;
var ZU_PATCH_BIG_WAS_APPLIED = false;

function zuPatchMakeLoadAllGuard(orig) {
  var gen = ZU_PATCH_GEN;
  return function () {
    if (gen !== ZU_PATCH_GEN) return orig.apply(this, arguments);
    try {
      if (zuPatchWants("bigSession") && !zuPatchShareActiveNow()) {
        var st = this.state || {};
        var snap = st.snapshot;
        var rows = snap && snap.rows;
        var total = rows && rows.totalCount;
        var winRows = rows && rows.window;
        // window 形状异常按 0 行处理（fail-closed 宁多拦，不 fail-open）
        var loaded = Array.isArray(winRows) ? winRows.length : (winRows && typeof winRows.length === "number" ? winRows.length : 0);
        if (isFinite(total) && total >= ZU_PATCH_BIG_ROWS_GUARD && loaded < total) {
          // 记下被拦的是哪个 store：关保护时只补它（切会话后顶替会在错误会话全量补拉）
          ZU_PATCH_BLOCKED_STORE = this;
          ZU_PATCH_LOADALL_INFLIGHT_AT = Date.now() + 2000;
          try { var f = FATAL.patchBigBlocked || (FATAL.patchBigBlocked = { n: 0 }); f.n++; } catch (e2) { }
          return Promise.resolve({
            status: "not-enough-queries",
            logEpoch: (snap && snap.logEpoch) || "unknown",
            directoryRevision: st.turnNavigatorDirectoryRevision || 0,
          });
        }
      }
    } catch (e) {
      zuPatchSelfFault("bigSession");   // 判定异常不外抛：放行原方法（拦截是保护不是依赖）
    }
    return orig.apply(this, arguments);
  };
}

/* 关保护后的恢复补偿：只补真被拦的 store；2s 防抖不丢补偿（快速关→开→关最后一次也补）；
 * stale/retryable-failure 退避 600ms×(attempt+1)，最多 6 次。 */
function zuPatchResumeStore(st, tries) {
  if (stale() || !st) return;
  try {
    var r = st.loadAllOlder();
    if (r && typeof r.then === "function") {
      r.then(function (res) {
        var status = res && res.status;
        if ((status === "stale" || status === "retryable-failure") && tries < ZU_PATCH_RESUME_MAX_TRIES) {
          var backoff = ZU_PATCH_RESUME_BACKOFF_MS * (tries + 1);
          ZU_PATCH_LOADALL_INFLIGHT_AT = Date.now() + backoff;
          zuPatchRawSetTimeout(function () { zuPatchResumeStore(st, tries + 1); }, backoff);
        }
      }, function () { });
    }
  } catch (e) { zuPatchSelfFault("bigSession:resume"); }
}

function zuPatchResumeFullHistory(force) {
  var st = ZU_PATCH_BLOCKED_STORE;
  ZU_PATCH_BLOCKED_STORE = null;
  /* force=true（总关 / 移动模式 / dispose 的 teardown，以及层被验收门卸下、自禁用后的 zuPatchBigRetireResume）：
   * 配置项 bigSession 仍为 true（总开关 ≠ 补丁配置），但补丁已拆下、保护不再继续——必须照样补偿，
   * 否则被拦会话目录永久停在半截（M2）。 */
  if (!st || st.closed) return;
  if (!force && zuPatchWants("bigSession")) return;
  if (Date.now() < ZU_PATCH_LOADALL_INFLIGHT_AT) {
    ZU_PATCH_BLOCKED_STORE = st;
    if (!ZU_PATCH_RESUME_TIMER) {
      ZU_PATCH_RESUME_TIMER = zuPatchRawSetTimeout(function () {
        ZU_PATCH_RESUME_TIMER = null;
        var pending = ZU_PATCH_BLOCKED_STORE;
        ZU_PATCH_BLOCKED_STORE = null;
        if (pending && !pending.closed) zuPatchResumeStore(pending, 0);
      }, Math.max(50, ZU_PATCH_LOADALL_INFLIGHT_AT - Date.now()));
    }
    return;
  }
  zuPatchResumeStore(st, 0);
}

/* 保护不再继续的两种「拆层」退场——层被验收门卸下、或判定连续出错后自禁用（zuPatchSelfFault 已拆层）——
 * 都按 teardown 同口径补偿被拦的 store（M2）。先还原仍挂在旧 store 上的层（目标换代时新目标被拒、旧层还在位），
 * 否则补偿那一下 loadAllOlder 会被它自己拦成空操作。此前这两条路径只拆层不补偿，同步末句又把 WAS_APPLIED
 * 刷成 false，被拦目录永久停在半截。 */
function zuPatchBigRetireResume() {
  ZU_PATCH_BIG_WAS_APPLIED = false;
  if (ZU_PATCH_REG["bigSession"]) { try { zuPatchRestore("bigSession"); } catch (eR) { zuPatchFault("big:retire-restore"); } }
  try { zuPatchResumeFullHistory(true); } catch (e) { zuPatchFault("big:retire-resume"); }
}

/* 热重载接管路径的一次性补偿（MINOR 2，注册表 boot 经旧代门面 resumeBlocked 调用）：
 * 新代已 live、旧代 restoreAll 已把 loadAllOlder 还原成原方法，这里绕过 stale() 直接补拉一次
 * ——「旧代不再碰宿主」指不再挂保护，不是放弃已被拦会话的目录补齐；这是 dispose 未跑的异常
 * 路径里最后一次补齐机会。只补旧代自己记录的被拦 store，幂等（取走即清）。 */
function zuPatchResumeTakeover() {
  var st = ZU_PATCH_BLOCKED_STORE;
  ZU_PATCH_BLOCKED_STORE = null;
  if (!st || st.closed) return;
  try {
    var r = st.loadAllOlder();
    if (r && typeof r.then === "function") { r.then(function () { }, function () { }); }
  } catch (e) { }
}

/* ---- T1：第三方定时器归因（实验，默认关；只包 window 的 handler，不改任何语义） ---- */
var ZU_PATCH_TIMER_PROBE = null, ZU_PATCH_TIMER_LOST = false;
var ZU_PATCH_TIMER_ORIG_TIMEOUT = null, ZU_PATCH_TIMER_ORIG_INTERVAL = null;
var ZU_PATCH_TIMER_EXT_WRAP = "";    // 首装门命中时记外部包装的定时器名（sync 映射 conflict 用）

function zuPatchTimerSrcOf(handler) {
  var name = "";
  try { name = handler && handler.name ? String(handler.name) : ""; } catch (e) { }
  if (!name) name = "anonymous";
  return name.length > 80 ? name.slice(0, 80) : name;
}

/* 只保留 basename:line:col：去协议/目录/盘符/查询串（不记完整路径/源码/堆栈全文） */
function zuPatchTimerLoc(loc) {
  var s = String(loc || "").replace(/^file:\/\/\/?/i, "").trim();
  var m = s.match(/([^\\\/:\s]+):(\d+):(\d+)/);
  if (m) return m[1] + ":" + m[2] + ":" + m[3];
  return s.split(/[\\\/]/).pop() || "";
}

/* 调度时抓结构化栈，回调确认 ≥50ms 后才解析（T1 不能自己制造卡顿）；
 * 跳过 Error 头与自己的包装帧，首个外部帧命中本插件标识（overlay.js/zusage）→ 自任务。 */
function zuPatchTimerCallerInfo(err) {
  try {
    var stack = String((err && err.stack) || "");
    var lines = stack.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i] || "";
      if (!line) continue;
      if (line.indexOf("zuPatchTimerCallerInfo") >= 0
        || line.indexOf("zuPatchWrappedTimeout") >= 0
        || line.indexOf("zuPatchWrappedInterval") >= 0) continue;
      if (/^\s*Error\b/.test(line)) continue;
      var m = line.match(/[(@]([^()]*?)[)]?$/) || line.match(/([^\s]+)$/);
      var locPart = m ? m[1] : line;
      var self = /overlay\.js|zusage/i.test(String(locPart));
      return { self: self, loc: zuPatchTimerLoc(locPart) };
    }
  } catch (e) { }
  return { self: false, loc: "" };
}

function zuPatchTimerProbeLive(p) {
  try {
    return !!(p && p.active && window.setTimeout === p.wrappedTimeout && window.setInterval === p.wrappedInterval);
  } catch (e) { return false; }
}

/* 记录出口：交给观测模块 zuPerfTimerRecord；rec = { t, mt, ms, interval, name, loc }。
 * probe 失配（宿主换引用）→ 丢样本并标 lost，绝不把失配期数据算进来。 */
function zuPatchTimerRecord(probe, startPerf, startedAt, delayMs, kind, handler, callerErr) {
  try {
    if (!probe || !probe.active || ZU_PATCH_TIMER_PROBE !== probe || !zuPatchTimerProbeLive(probe)) {
      ZU_PATCH_TIMER_LOST = true;
      return;
    }
    var ms = zuPatchNow() - startPerf;
    if (!(ms >= ZU_PATCH_TIMER_MIN_MS)) return;
    if (handler && handler.__zuOwnTask) return;   // 插件自有任务由 zuPerfMark 独立归因，不与 T1 重复
    var caller = zuPatchTimerCallerInfo(callerErr);
    if (caller.self) return;   // 自身调用栈：既不计明细也不计数
    if (typeof zuPerfTimerRecord === "function") {
      var d = typeof delayMs === "number" && isFinite(delayMs) && delayMs > 0 ? Math.round(delayMs) : 0;
      zuPerfTimerRecord({ t: startedAt, mt: startPerf, ms: Math.round(ms), interval: d, kind: kind, name: zuPatchTimerSrcOf(handler), loc: caller.loc || "" });
    }
  } catch (e) { zuPatchFault("timerRecord"); }
}

/* v503（perf-patches.md（git 历史） T1 采样）：调度栈抓取占本包装开销的九成以上（Node 实测 1.22µs/次里约 1.13µs），
 * 探针开启时等于放大它要观测的卡顿。短定时（delay < ZU_PATCH_TIMER_MIN_MS）按回调函数采样：同一个 handler
 * 首次调度必抓（自任务判定与调用点归因都靠它），之后每 ZU_PATCH_TIMER_SAMPLE 次复采一次；其余调度复用该
 * handler 最近一次抓到的结构化栈（解析仍推迟到回调确认 ≥ 阈值）。长定时不采样。WeakMap 不可用的极简沙箱
 * 退回每次都抓。 */
function zuPatchTimerCallerErr(probe, handler, delay, ctor) {
  var cache = probe.callers, known = false;
  var short = !(typeof delay === "number" && isFinite(delay) && delay >= ZU_PATCH_TIMER_MIN_MS);
  if (cache && short) {
    try { known = cache.has(handler); } catch (eH) { known = false; }
    if (known && ++probe.n % ZU_PATCH_TIMER_SAMPLE !== 0) return cache.get(handler);
  }
  var err = null;
  try {
    err = {};
    if (typeof Error.captureStackTrace === "function") Error.captureStackTrace(err, ctor);
    else err = new Error();
  } catch (e) { err = null; }
  if (cache && err) { try { cache.set(handler, err); } catch (eS) { } }
  return err;
}

/* 装卸 T1 包装。fail-closed：window 方法不可写/装一半失败 → 整体回滚（返回 false → unverified）；
 * 已有 probe 且宿主换了引用 → 先还原仍指向旧包装的一侧并标 lost，绝不覆盖宿主新实现。 */
function zuPatchTimerProbeSet(on) {
  var want = !!on;
  if (want && ZU_PATCH_TIMER_PROBE) {
    if (zuPatchTimerProbeLive(ZU_PATCH_TIMER_PROBE)) return true;   // 已装上：复用，不套两层
    var old = ZU_PATCH_TIMER_PROBE;
    old.active = false;
    ZU_PATCH_TIMER_PROBE = null;
    ZU_PATCH_TIMER_LOST = true;
    try {
      if (window.setTimeout === old.wrappedTimeout) {
        if (old.hadOwnTimeout) window.setTimeout = old.timeout;
        else delete window.setTimeout;
      }
      if (window.setInterval === old.wrappedInterval) {
        if (old.hadOwnInterval) window.setInterval = old.interval;
        else delete window.setInterval;
      }
    } catch (e) { }
  }
  if (!want) {
    var p = ZU_PATCH_TIMER_PROBE;
    ZU_PATCH_TIMER_PROBE = null;
    ZU_PATCH_TIMER_LOST = false;
    ZU_PATCH_TIMER_EXT_WRAP = "";
    if (p) {
      p.active = false;
      try {
        if (window.setTimeout === p.wrappedTimeout) {
          if (p.hadOwnTimeout) window.setTimeout = p.timeout;
          else delete window.setTimeout;
        }
        if (window.setInterval === p.wrappedInterval) {
          if (p.hadOwnInterval) window.setInterval = p.interval;
          else delete window.setInterval;
        }
      } catch (e2) { }
    }
    return false;
  }
  // 单层/冲突判定：记录过 orig 且当前引用既非 orig 又非我们上次的 wrapped → 外部包装，fail-closed
  try {
    if ((ZU_PATCH_TIMER_ORIG_TIMEOUT && window.setTimeout !== ZU_PATCH_TIMER_ORIG_TIMEOUT && !(ZU_PATCH_TIMER_PROBE && window.setTimeout === ZU_PATCH_TIMER_PROBE.wrappedTimeout))
      || (ZU_PATCH_TIMER_ORIG_INTERVAL && window.setInterval !== ZU_PATCH_TIMER_ORIG_INTERVAL && !(ZU_PATCH_TIMER_PROBE && window.setInterval === ZU_PATCH_TIMER_PROBE.wrappedInterval))) {
      return false;
    }
  } catch (ePre) { }
  // R3（MINOR 1）：B.6 安装门对 T1 首装同样生效——将要包装的 window 定时器当前值非原生且
  // 不是本插件 T1 包装（与 wrapSignals(c) 同款判定）→ T1 整体不装（两个定时器都不包），
  // 状态由 sync 映射为 conflict/external-wrap-timer，并把信号喂 zuPatchExternal（fail-closed）。
  try {
    var extTimerName = "";
    var gateNames = ["setTimeout", "setInterval"];
    for (var gi = 0; gi < gateNames.length; gi++) {
      var gfn = null;
      try { gfn = window[gateNames[gi]]; } catch (eG2) { gfn = null; }
      if (typeof gfn === "function" && !zuPatchTimerNativeFn(gfn) && !zuPatchOwnTimerWrap(gfn)) { extTimerName = gateNames[gi]; break; }
    }
    if (extTimerName) {
      ZU_PATCH_TIMER_EXT_WRAP = extTimerName;
      try { zuPatchExternal({ signals: [{ kind: "wrap-timer", detail: extTimerName }] }); } catch (eExt) { zuPatchFault("timerGate"); }
      return false;
    }
  } catch (eGate) { zuPatchFault("timerGate"); }
  ZU_PATCH_TIMER_EXT_WRAP = "";
  if (typeof window.setTimeout !== "function" || typeof window.setInterval !== "function") return false;
  var origTimeout = window.setTimeout;
  var origInterval = window.setInterval;
  var hadOwnTimeout = false, hadOwnInterval = false;
  try { hadOwnTimeout = Object.prototype.hasOwnProperty.call(window, "setTimeout"); } catch (eH) { hadOwnTimeout = true; }
  try { hadOwnInterval = Object.prototype.hasOwnProperty.call(window, "setInterval"); } catch (eH2) { hadOwnInterval = true; }
  var probe = { active: true, timeout: origTimeout, interval: origInterval, wrappedTimeout: null, wrappedInterval: null, hadOwnTimeout: hadOwnTimeout, hadOwnInterval: hadOwnInterval, n: 0, callers: null };
  try { probe.callers = typeof WeakMap === "function" ? new WeakMap() : null; } catch (eWm) { probe.callers = null; }
  var zuPatchWrappedTimeout = function (handler, delay) {
    if (!probe.active || ZU_PATCH_TIMER_PROBE !== probe || !zuPatchTimerProbeLive(probe)) return origTimeout.apply(window, arguments);
    if (typeof handler !== "function") return origTimeout.apply(window, arguments);   // 字符串等原样直通
    var callerErr = zuPatchTimerCallerErr(probe, handler, delay, zuPatchWrappedTimeout);
    var args = Array.prototype.slice.call(arguments, 2);
    var fn = function () {
      if (!probe.active || ZU_PATCH_TIMER_PROBE !== probe || !zuPatchTimerProbeLive(probe)) return handler.apply(this, args);
      var startedAt = Date.now();
      var t0 = zuPatchNow();
      try {
        return handler.apply(this, args);
      } finally {
        zuPatchTimerRecord(probe, t0, startedAt, delay, "timeout", handler, callerErr);
      }
    };
    return origTimeout.apply(window, [fn].concat(Array.prototype.slice.call(arguments, 1)));
  };
  var zuPatchWrappedInterval = function (handler, delay) {
    if (!probe.active || ZU_PATCH_TIMER_PROBE !== probe || !zuPatchTimerProbeLive(probe)) return origInterval.apply(window, arguments);
    if (typeof handler !== "function") return origInterval.apply(window, arguments);
    var callerErr = zuPatchTimerCallerErr(probe, handler, delay, zuPatchWrappedInterval);
    var args = Array.prototype.slice.call(arguments, 2);
    var fn = function () {
      if (!probe.active || ZU_PATCH_TIMER_PROBE !== probe || !zuPatchTimerProbeLive(probe)) return handler.apply(this, args);
      var startedAt = Date.now();
      var t0 = zuPatchNow();
      try {
        return handler.apply(this, args);
      } finally {
        zuPatchTimerRecord(probe, t0, startedAt, delay, "interval", handler, callerErr);
      }
    };
    return origInterval.apply(window, [fn].concat(Array.prototype.slice.call(arguments, 1)));
  };
  probe.wrappedTimeout = zuPatchWrappedTimeout;
  probe.wrappedInterval = zuPatchWrappedInterval;
  // R2-A：T1 包装创建即登记自有集合 + 被包引用；卸载后漂移判定与安装硬门仍可识别自家历史包装
  try { ZU_PATCH_OWN_WRAPS.add(zuPatchWrappedTimeout); ZU_PATCH_WRAP_SRC.set(zuPatchWrappedTimeout, origTimeout); } catch (eOwnT) { }
  try { ZU_PATCH_OWN_WRAPS.add(zuPatchWrappedInterval); ZU_PATCH_WRAP_SRC.set(zuPatchWrappedInterval, origInterval); } catch (eOwnI) { }
  var wrote = false;
  try {
    window.setTimeout = zuPatchWrappedTimeout;
    window.setInterval = zuPatchWrappedInterval;
    wrote = window.setTimeout === zuPatchWrappedTimeout && window.setInterval === zuPatchWrappedInterval;
  } catch (e) { wrote = false; }
  if (!wrote) {
    // 冻结/不可写：回滚已换上的那一半，不能留下半个包装
    try {
      if (window.setTimeout === zuPatchWrappedTimeout) {
        if (hadOwnTimeout) window.setTimeout = origTimeout;
        else delete window.setTimeout;
      }
      if (window.setInterval === zuPatchWrappedInterval) {
        if (hadOwnInterval) window.setInterval = origInterval;
        else delete window.setInterval;
      }
    } catch (e2) { }
    return false;
  }
  ZU_PATCH_TIMER_PROBE = probe;
  ZU_PATCH_TIMER_LOST = false;
  ZU_PATCH_TIMER_ORIG_TIMEOUT = origTimeout;
  ZU_PATCH_TIMER_ORIG_INTERVAL = origInterval;
  return true;
}

/* T1 在位状态（只读、无副作用；观测快照的 timer.supported / timer.lost 消费）：
 * installed = 本插件包装当前挂在 window.setTimeout 与 window.setInterval 上；
 * lost = probe 在册但引用已失配（被宿主/外部替换），或失配后 probe 已清的丢样本态；
 * 从未安装或已正常卸载 → 两者都 false。 */
function zuPatchTimerProbeState() {
  var out = { installed: false, lost: false };
  try {
    var p = ZU_PATCH_TIMER_PROBE;
    if (p && zuPatchTimerProbeLive(p)) { out.installed = true; return out; }
    if (p) { out.lost = true; return out; }
    if (ZU_PATCH_TIMER_LOST) out.lost = true;
  } catch (e) { }
  return out;
}

/* ---- 运行态自禁用：只置 selfDisabled 并还原，不改 localStorage/config 持久开关 ---- */
var ZU_PATCH_FAULTS = {};
var ZU_PATCH_SELF_DISABLED = {};

function zuPatchSelfFault(id) {
  var n = (ZU_PATCH_FAULTS[id] || 0) + 1;
  ZU_PATCH_FAULTS[id] = n;
  if (n >= ZU_PATCH_SELF_FAULT_LIMIT) ZU_PATCH_SELF_DISABLED[id] = true;
  if (ZU_PATCH_SELF_DISABLED[id]) {
    try { zuPatchRestore(id); } catch (e) { }
    zuPatchStatusState(id, "selfDisabled", "self-fault");
  }
  return n;
}

/* ---- 监听/探针总装卸 ---- */
function zuPatchAllListeners(on) {
  /* 可见性监听只跟随过了宿主验证门的 refocus / hidden（门在各分支里判；这里按同一判定提前挂，未过门的按「关闭」同款不挂） */
  var vis = on && ((zuPatchWants("refocus") && zuPatchHostVerified("refocus")) || (zuPatchWants("hidden") && zuPatchHostVerified("hidden")));
  zuPatchVisListeners(vis);
  zuPatchFocusListeners(on && zuPatchWants("refocus"));
  var scroll = on && (zuPatchWants("mask") || zuPatchWants("pace"));
  zuPatchScrollListener(scroll);
  zuPatchShareListener(on && zuPatchAppliedState("bigSession") === "applied");
}

/* ---- zuPatchSync：读 zuRcCfg() 与冲突态，逐项安装/还原（期望与实际分离的唯一写点） ---- */
function zuPatchDeclare() {
  for (var i = 0; i < ZU_PATCH_IDS.length; i++) {
    var id = ZU_PATCH_IDS[i];
    var want = id === ZU_PATCH_TIMER_ID ? zuPatchTimerWants() : zuPatchWants(id);
    zuPatchStatusEntry(id, want);
  }
}

function zuPatchStampAll(state, reason) {
  for (var i = 0; i < ZU_PATCH_IDS.length; i++) zuPatchStatusState(ZU_PATCH_IDS[i], state, reason);
}

function zuPatchTeardownAll(reason) {
  // 先还原（拆包装 + 代际推进），清完各路句柄后再做 bigSession 恢复补偿（M2，与配置单关路径同序）：
  // 补偿若在还原前执行，会被仍在位的 loadAllOlder 包装再次拦截（cfg.patches.bigSession
  // 与总开关是两回事，包装还在时 zuPatchWants 仍为 true）；若在 RESUME_TIMER 清理前排定，
  // 又会被自己的清理行清掉——所以补偿必须放在清理之后。
  zuPatchRestoreAll(reason);
  zuPatchTimerProbeSet(false);
  zuPatchSidProbeRelease();
  zuPatchPaneSwitchProbeRelease();
  ZU_PATCH_PANE_KNOWN = false;
  ZU_PATCH_PANE_OPEN = false;
  zuPatchAllListeners(false);
  if (ZU_PATCH_REFOCUS_FLUSH_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_REFOCUS_FLUSH_TIMER); ZU_PATCH_REFOCUS_FLUSH_TIMER = null; }
  if (ZU_PATCH_RESUME_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_RESUME_TIMER); ZU_PATCH_RESUME_TIMER = null; }
  ZU_PATCH_REFOCUS_UNTIL = 0;
  ZU_PATCH_LAST_BLUR_AT = -1;
  ZU_PATCH_EFF_CACHE = { at: -1e9, msAdaptive: 0, msOther: 0 };
  // bigSession 曾拦过且还没补：总关/移动模式（同代内）执行恢复补偿（force：保护不再继续，配置不改）。
  // 只看「被拦的 store 还没补」——层被验收门卸下 / 自禁用时 WAS_APPLIED 已被置 false，补偿可能还排在 2s 防抖
  // 定时器里（上面刚被清掉）；此时再要求 WAS_APPLIED 会让这次补偿永久丢失。
  // stale（代际失效）路径里补偿实际是 no-op——zuPatchResumeStore 首行 stale() 直接放弃，旧代
  // 不再碰宿主；热重载接管路径的旧代补偿由注册表 boot 经门面 resumeBlocked 入口补跑（MINOR 2）。
  if (ZU_PATCH_BLOCKED_STORE) {
    ZU_PATCH_BIG_WAS_APPLIED = false;
    try { zuPatchResumeFullHistory(true); } catch (e) { }
  }
  ZU_PATCH_BIG_WAS_APPLIED = false;
  zuPatchStyleRemove();
  zuPatchMaskProbeReset();   /* v0.4.6：撤自检（摘属性、清定时器、取消未执行的判断） */
  zuPatchRootAttr("mask", false);
  zuPatchRootAttr("cv", false);
  zuPatchStampAll("off", String(reason || ""));
}

/* 非包装类补丁的宿主验证门（冻结接口 §B.6：未登记的补丁即使配置开启也只到 unverified、不安装）。
   包装类经 zuPatchInstall 第 ⑤ 步过门；直接改 CSS 属性 / 挂监听 / DOM 契约的五个分支（refocus、paneHold、
   mask、paneSwitch、cv）原先没有这道门——2026-11-29 真机验收里 mask 在未登记宿主上直接 applied 才暴露。
   未放行时各分支按「关闭」分支同款撤干净已生效的部分，再由这里记 unverified。 */
function zuPatchDirectGate(id) {
  if (zuPatchHostVerified(id)) return true;
  zuPatchStatusState(id, "unverified", "host-unverified");
  return false;
}

/* ---- 只读适用性探测----
 * zuPatchProbe(patchId) 只做目标发现与身份判断：绝不调用安装、不包装任何方法、不写目标属性、
 * 不改配置、不挂 observer/定时器/监听。返回 { patchId, applicable, detail }：
 *   true  = 目标结构在本宿主存在、身份校验会通过（装上即生效）；
 *   false = 装上也是空操作或安装必然拒绝（结构缺失已证实 / 身份不过 / 目标被外部占用 / 能力不支持）；
 *   null  = 无法只读判定（pane、消息层、回合单元等挂载点尚未出现属时机问题，或支持性判不了）。
 * detail 是稳定原因码（ok / pane-not-mounted / store-not-found / identity-mismatch /
 * external-wrap*:… / pane-not-found / mo-unsupported / loaf-unsupported / loaf-unknown /
 * mask-image-none / message-layer-missing / mask-style-unreadable / turn-unit-missing /
 * timer-frozen / unknown-id / probe-error）。
 * 判定复用安装路径的同一批函数（zuPatchFindRawStore、三份 identity、注册表包装指纹硬门、
 * 遮罩与侧栏判定的只读部分），不维护第二份判定。触发点只有两处：设置页补丁分区打开、
 * 门面按需调用（__zusageRc.patchProbes / __zuPatchRegistry.probes）；不进 zuPatchSync，
 * zuPatchStatus 不做 DOM 查询。 */
var ZU_PATCH_TURN_UNIT_SEL = '[data-v4-turn-unit="true"]';

function zuPatchLoafSupported() {
  try {
    if (typeof PerformanceObserver !== "function") return false;
    var t = PerformanceObserver.supportedEntryTypes;
    if (!t || typeof t.indexOf !== "function") return null;
    return t.indexOf("long-animation-frame") >= 0;
  } catch (e) { return null; }
}

/* store 类补丁的公共发现路径（返回 null = 已能给出结论之外的前置失败由调用方处理）；
 * 返回 { raw, gateHit }：raw 为发现的 store（可能 null），gateHit 为包装指纹硬门命中串。 */
function zuPatchProbeStoreFind() {
  var pane = zuPatchPaneRootEl();
  if (!pane) return { raw: null, miss: "pane-not-mounted" };
  var raw = zuPatchFindRawStore(pane);
  if (!raw) return { raw: null, miss: "store-not-found" };
  var gateHit = zuPatchInstallWrapGate(raw, "subscribe");
  if (gateHit) return { raw: null, miss: gateHit };
  return { raw: raw, miss: "" };
}

function zuPatchProbe(patchId) {
  var out = { patchId: typeof patchId === "string" ? patchId : "", applicable: null, detail: "unknown-id" };
  try {
    if (!out.patchId || ZU_PATCH_IDS.indexOf(patchId) < 0) return out;
    /* stormGuard：先查 LoAF 能力（宿主不支持 = 装上也永远进不了风暴期），再走 store 结构 */
    if (patchId === "stormGuard") {
      var loaf = zuPatchLoafSupported();
      if (loaf === false) { out.applicable = false; out.detail = "loaf-unsupported"; return out; }
      if (loaf === null) { out.detail = "loaf-unknown"; return out; }
    }
    /* store 类与骑在 throttle 层上的状态类：同一个 store 发现路径 */
    if (patchId === "throttle" || patchId === "bigSession" || patchId === "pace" || patchId === "backfill"
      || patchId === "adaptive" || patchId === "switchGuard" || patchId === "hidden" || patchId === "quiet"
      || patchId === "stormGuard") {
      var f = zuPatchProbeStoreFind();
      if (f.miss) { out.detail = f.miss; if (f.miss.indexOf("external-wrap") === 0) out.applicable = false; return out; }
      if (patchId === "bigSession") {
        out.applicable = zuPatchIdentityLoadAll(f.raw) === true;
        out.detail = out.applicable ? "ok" : "identity-mismatch";
        return out;
      }
      if (patchId === "pace" || patchId === "backfill") {
        out.applicable = zuPatchIdentityLoadOlder(f.raw) === true;
        out.detail = out.applicable ? "ok" : "identity-mismatch";
        return out;
      }
      /* quiet 的生效还需要侧栏结构（面板常开判定）；缺失按时机问题 null */
      if (patchId === "quiet") {
        var q = zuPatchPaneProbeQuery();
        if (!q.frame || !q.panel) { out.detail = "pane-not-found"; return out; }
      }
      out.applicable = zuPatchIdentitySubscribe(f.raw) === true;
      out.detail = out.applicable ? "ok" : "identity-mismatch";
      return out;
    }
    if (patchId === "paneHold" || patchId === "paneSwitch") {
      var p = zuPatchPaneProbeQuery();
      if (!p.frame || !p.panel) { out.detail = "pane-not-found"; return out; }
      if (patchId === "paneSwitch" && typeof MutationObserver !== "function") {
        out.applicable = false; out.detail = "mo-unsupported"; return out;
      }
      out.applicable = true; out.detail = "ok";
      return out;
    }
    if (patchId === "refocus") {
      out.applicable = typeof document !== "undefined";
      out.detail = out.applicable ? "ok" : "doc-unavailable";
      return out;
    }
    if (patchId === "mask") {
      var m = zuPatchMaskJudgeRead();   /* 抛错由外层 catch 转 probe-error */
      if (m.state === 1) { out.applicable = true; out.detail = "ok"; return out; }
      if (m.state === 0) { out.applicable = false; out.detail = "mask-image-none"; return out; }
      out.detail = m.el ? "mask-style-unreadable" : "message-layer-missing";
      return out;
    }
    if (patchId === "cv") {
      if (!zuPatchQueryOne(ZU_PATCH_TURN_UNIT_SEL)) { out.detail = "turn-unit-missing"; return out; }
      out.applicable = true; out.detail = "ok";
      return out;
    }
    if (patchId === "timer") {
      var gS = zuPatchInstallWrapGate(window, "setTimeout");
      if (gS) { out.applicable = false; out.detail = gS; return out; }
      var gI = zuPatchInstallWrapGate(window, "setInterval");
      if (gI) { out.applicable = false; out.detail = gI; return out; }
      var dS = null, dI = null;
      try { dS = Object.getOwnPropertyDescriptor(window, "setTimeout"); } catch (eD1) { dS = null; }
      try { dI = Object.getOwnPropertyDescriptor(window, "setInterval"); } catch (eD2) { dI = null; }
      var writable = function (d) { return !!d && (d.writable === true || typeof d.set === "function") && d.configurable !== false; };
      if (dS === null || dI === null) { out.detail = "timer-desc-unreadable"; return out; }
      if (!writable(dS) || !writable(dI)) { out.applicable = false; out.detail = "timer-frozen"; return out; }
      out.applicable = true; out.detail = "ok";
      return out;
    }
  } catch (eProbe) { out.applicable = null; out.detail = "probe-error"; }
  return out;
}

function zuPatchProbesAll() {
  var out = [];
  for (var i = 0; i < ZU_PATCH_IDS.length; i++) {
    var r = null;
    try { r = zuPatchProbe(ZU_PATCH_IDS[i]); } catch (eP) { r = { patchId: ZU_PATCH_IDS[i], applicable: null, detail: "probe-error" }; }
    out.push(r);
  }
  return out;
}

function zuPatchSync() {
  if (stale()) { zuPatchTeardownAll("stale"); return; }
  try { if (window.__zusageMobileMode === true) { zuPatchTeardownAll("mobile-mode"); return; } } catch (eM) { }
  zuPatchBoot();
  zuPatchDeclare();
  var master = zuRcMasterOn();   /* 资源中心总开关 cfg.enabled */
  if (!master) { zuPatchTeardownAll("master-off"); return; }
  if (ZU_PATCH_EXTERNAL) {
    // 外部 lagfix 冲突：这里撤干净**全部**已装补丁再统一标 deferred——zuPatchExternal 只还原包装类，
    // mask / paneSwitch / cv 的样式与根属性、滚动 / 分享 / 可见性 / 焦点监听、sid 与 pane 两个观察器
    // 会一直挂到 master-off / stale / dispose 才撤（2026-11-30 审查）。teardown 幂等，观测照常独立
    zuPatchTeardownAll("external-conflict");
    zuPatchStampAll("deferred", "external-conflict");
    return;
  }
  zuPatchAllListeners(true);

  /* 原生 store：任一 store 类补丁需要时做一次有界发现（缓存到 pane 换代） */
  var needStore = zuPatchWants("throttle") || zuPatchWants("bigSession") || zuPatchWants("pace") || zuPatchWants("backfill");
  var raw = needStore ? zuPatchFindRawStore(zuPatchPaneRootEl()) : null;

  /* throttle：渲染通知合并 */
  if (zuPatchWants("throttle")) {
    if (ZU_PATCH_SELF_DISABLED["throttle"]) {
      zuPatchStatusState("throttle", "selfDisabled", "self-fault");
    } else if (raw) {
      zuPatchInstall({
        patchId: "throttle", owner: "perf-patches", target: raw, method: "subscribe", kind: "storeSubscribe",
        identityCheck: zuPatchIdentitySubscribe,
        wrapperFactory: zuPatchMakeThrottleSubscribe,
      });
    } else {
      // 会话 pane 尚未挂载是时机问题（下个同步拍重试），不是身份问题 → deferred
      zuPatchStatusState("throttle", "deferred", "store-not-found");
    }
  } else if (ZU_PATCH_REG["throttle"]) {
    zuPatchRestore("throttle");
  } else {
    zuPatchStatusState("throttle", "off", "");
  }

  /* adaptive：帧自适应下限（依赖 throttle + 帧观测；观测关闭或样本过期 → deferred）。
   * 状态型补丁（adaptive / switchGuard / hidden / quiet）与直接改 DOM 的五个分支一样要过宿主验证门（冻结接口 §B.6）：
   * 生效点在 throttle 包装的分支里、只认 applied 状态，不过门就不能是 applied——2026-11-29 的补门只覆盖了
   * refocus / paneHold / mask / paneSwitch / cv，这四个漏了（2026-11-30 审查：部分登记的宿主上会直接生效）。 */
  if (zuPatchWants("adaptive")) {
    if (!zuPatchDirectGate("adaptive")) { /* unverified：生效点只认 applied，状态即运行态 */ }
    else if (zuPatchAppliedState("throttle") !== "applied") zuPatchStatusState("adaptive", "deferred", "needs-throttle");
    else if (!zuPatchFrameFresh()) zuPatchStatusState("adaptive", "deferred", "frame-obs-unavailable");
    else zuPatchStatusState("adaptive", "applied", "");
  } else {
    zuPatchStatusState("adaptive", "off", "");
  }

  /* sid 换代探针（R2-B）：任一 store 类补丁（throttle/bigSession/pace/backfill/switchGuard）在位
   * 即挂载——sid 一变 store 就可能换代，脏标记/换代签名驱动重装；全部关闭才释放。
   * switchGuard 的状态行只反映它自己的期望与依赖（needs-throttle 不再释放探针，探针同时服务
   * 其它 store 类补丁）。 */
  var sidWanted = zuPatchWants("throttle") || zuPatchWants("bigSession") || zuPatchWants("pace") || zuPatchWants("backfill")
    || (zuPatchWants("switchGuard") && zuPatchHostVerified("switchGuard"));   /* switchGuard 未过验证门：不因它挂探针（门在下面判） */
  var sidPaneEl = sidWanted ? zuPatchPaneRootEl() : null;
  var sidProbeOk = sidPaneEl ? zuPatchSidProbeEnsure(sidPaneEl) : false;
  if (zuPatchWants("switchGuard")) {
    if (!zuPatchDirectGate("switchGuard")) { /* unverified：不挂探针、不进包装的换代保护分支 */ }
    else if (zuPatchAppliedState("throttle") !== "applied") zuPatchStatusState("switchGuard", "deferred", "needs-throttle");
    else if (!sidProbeOk) zuPatchStatusState("switchGuard", "deferred", "pane-not-found");
    else zuPatchStatusState("switchGuard", "applied", "");
  } else {
    zuPatchStatusState("switchGuard", "off", "");
  }
  if (!sidWanted) zuPatchSidProbeRelease();

  /* hidden：后台降频（实际生效点在 throttle wrapper 的 hidden 分支，MINOR 4）——throttle 未
   * 实际生效时按依赖缺失标 deferred needs-throttle，不虚标 applied。 */
  if (zuPatchWants("hidden")) {
    if (!zuPatchDirectGate("hidden")) { /* unverified：包装的 hidden 分支只认 applied */ }
    else if (zuPatchAppliedState("throttle") !== "applied") zuPatchStatusState("hidden", "deferred", "needs-throttle");
    else zuPatchStatusState("hidden", "applied", "");
  } else {
    zuPatchStatusState("hidden", "off", "");
  }

  /* refocus：回前台合并（独立；visibility/blur/focus 监听） */
  if (zuPatchWants("refocus")) {
    if (!zuPatchDirectGate("refocus")) {
      zuPatchFocusListeners(false);
      if (ZU_PATCH_REFOCUS_FLUSH_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_REFOCUS_FLUSH_TIMER); ZU_PATCH_REFOCUS_FLUSH_TIMER = null; }
      ZU_PATCH_REFOCUS_UNTIL = 0;
    } else {
      zuPatchVisListeners(true);
      zuPatchFocusListeners(true);
      zuPatchStatusState("refocus", "applied", "");
    }
  } else {
    zuPatchFocusListeners(false);
    if (ZU_PATCH_REFOCUS_FLUSH_TIMER) { zuPatchRawClearTimeout(ZU_PATCH_REFOCUS_FLUSH_TIMER); ZU_PATCH_REFOCUS_FLUSH_TIMER = null; }
    ZU_PATCH_REFOCUS_UNTIL = 0;
    zuPatchStatusState("refocus", "off", "");
  }

  /* paneHold：面板常开保护（pane DOM 契约） */
  if (zuPatchWants("paneHold")) {
    if (!zuPatchDirectGate("paneHold")) {
      ZU_PATCH_PANE_KNOWN = false;
      ZU_PATCH_PANE_OPEN = false;
    } else if (zuPatchPaneProbeSync()) {
      ZU_PATCH_PANE_OPEN = zuPatchReadPaneOpen();
      zuPatchStatusState("paneHold", "applied", "");
    } else {
      zuPatchStatusState("paneHold", "deferred", "pane-not-found");
    }
  } else {
    ZU_PATCH_PANE_KNOWN = false;
    ZU_PATCH_PANE_OPEN = false;
    zuPatchStatusState("paneHold", "off", "");
  }

  /* quiet：面板期进一步合并（依赖 throttle + paneHold） */
  if (zuPatchWants("quiet")) {
    if (!zuPatchDirectGate("quiet")) { /* unverified：包装的 quiet 分支只认 applied */ }
    else if (zuPatchAppliedState("throttle") !== "applied") zuPatchStatusState("quiet", "deferred", "needs-throttle");
    else if (zuPatchAppliedState("paneHold") !== "applied") zuPatchStatusState("quiet", "deferred", "needs-paneHold");
    else zuPatchStatusState("quiet", "applied", "");
  } else {
    zuPatchStatusState("quiet", "off", "");
  }

  /* stormGuard：连续卡顿时放慢刷新（实验；依赖 throttle + laf 观测） */
  if (zuPatchWants("stormGuard")) {
    if (!zuPatchDirectGate("stormGuard")) { /* unverified：包装的风暴期分支只认 applied */ }
    else if (zuPatchAppliedState("throttle") !== "applied") zuPatchStatusState("stormGuard", "deferred", "needs-throttle");
    else if (!zuPatchStormWanted()) zuPatchStatusState("stormGuard", "deferred", "needs-laf");
    else zuPatchStatusState("stormGuard", "applied", "");
  } else {
    zuPatchStatusState("stormGuard", "off", "");
  }

  /* mask：滚动期关消息层遮罩（CSS 属性补丁；选择器失配 → unverified） */
  if (zuPatchWants("mask")) {
    if (!zuPatchDirectGate("mask")) {
      zuPatchScrollListener(zuPatchWants("pace"));
      zuPatchRootAttr("mask", false);
    } else if (!zuPatchQueryOne('[data-v4-timeline-message-layer="true"]')) {
      zuPatchStatusState("mask", "unverified", "selector-missing");
      zuPatchRootAttr("mask", false);
    } else {
      zuPatchStyleEnsure();
      zuPatchScrollListener(true);
      zuPatchStatusState("mask", "applied", "");
      zuPatchMaskProbeSchedule();   /* v0.4.6：首次同步 / 面板重建时自检一次消息层遮罩（状态先置 applied） */
    }
  } else {
    zuPatchScrollListener(zuPatchWants("pace"));
    zuPatchMaskProbeReset();
    zuPatchRootAttr("mask", false);
    zuPatchStatusState("mask", "off", "");
  }

  /* paneSwitch：开合 420ms 保护（CSS + MutationObserver） */
  if (zuPatchWants("paneSwitch")) {
    if (!zuPatchDirectGate("paneSwitch")) {
      zuPatchPaneSwitchProbeRelease();
    } else if (!zuPatchPaneProbeSync() || !zuPatchPaneSwitchProbeEnsure()) {
      zuPatchStatusState("paneSwitch", "unverified", "selector-missing");
      zuPatchPaneSwitchProbeRelease();
    } else {
      ZU_PATCH_PANE_OPEN = zuPatchReadPaneOpen();
      zuPatchStyleEnsure();
      zuPatchStatusState("paneSwitch", "applied", "");
    }
  } else {
    zuPatchPaneSwitchProbeRelease();
    zuPatchStatusState("paneSwitch", "off", "");
  }

  /* cv：turn 行 content-visibility（CSS 属性补丁） */
  if (zuPatchWants("cv")) {
    if (!zuPatchDirectGate("cv")) {
      zuPatchRootAttr("cv", false);
    } else if (!zuPatchQueryOne(ZU_PATCH_TURN_UNIT_SEL)) {
      zuPatchStatusState("cv", "unverified", "selector-missing");
      zuPatchRootAttr("cv", false);
    } else {
      zuPatchStyleEnsure();
      zuPatchRootAttr("cv", true);
      zuPatchStatusState("cv", "applied", "");
    }
  } else {
    zuPatchRootAttr("cv", false);
    zuPatchStatusState("cv", "off", "");
  }

  /* bigSession：loadAllOlder 守卫（永不进均衡；关闭时只补真被拦的 store） */
  if (zuPatchWants("bigSession")) {
    if (ZU_PATCH_SELF_DISABLED["bigSession"]) {
      zuPatchStatusState("bigSession", "selfDisabled", "self-fault");
      /* v505：自禁用拆层后同样补偿被拦的 store。还原会把状态行写成 off，调完把自禁用态写回。 */
      if (ZU_PATCH_BIG_WAS_APPLIED) { zuPatchBigRetireResume(); zuPatchStatusState("bigSession", "selfDisabled", "self-fault"); }
    } else if (raw) {
      var stBig = zuPatchInstall({
        patchId: "bigSession", owner: "perf-patches", target: raw, method: "loadAllOlder", kind: "storeMethod",
        identityCheck: zuPatchIdentityLoadAll,
        wrapperFactory: zuPatchMakeLoadAllGuard,
      });
      /* v505：已在位的层被验收门卸下（旁路撤除 / ZCode 升到未登记版本）= 保护不再继续，补偿被拦的 store。
         只认验收门这一种拒绝：identity 失败发生在「新目标」上，旧层仍挂在旧 store 上、保护还在，不在此处补偿
         （关闭补丁时关闭分支会还原并补偿）。还原会把状态行写成 off，调完把拒绝原因写回。 */
      if (ZU_PATCH_BIG_WAS_APPLIED && stBig.appliedState === "unverified" && stBig.reason === "host-unverified") {
        zuPatchBigRetireResume();
        zuPatchStatusState("bigSession", "unverified", "host-unverified");
      }
      zuPatchShareListener(zuPatchAppliedState("bigSession") === "applied");
    } else {
      zuPatchStatusState("bigSession", "unverified", "store-not-found");
    }
  } else {
    zuPatchShareListener(false);
    if (ZU_PATCH_REG["bigSession"] || ZU_PATCH_BIG_WAS_APPLIED) {
      zuPatchRestore("bigSession");
      if (ZU_PATCH_BLOCKED_STORE) {
        try { zuPatchResumeFullHistory(); } catch (eR) { }
      }
    }
    zuPatchStatusState("bigSession", "off", "");
  }
  ZU_PATCH_BIG_WAS_APPLIED = zuPatchAppliedState("bigSession") === "applied";

  /* pace + backfill：共享唯一 loadOlder 包装（patchId "pace" 持层；backfill 镜像层状态） */
  var paceWants = zuPatchWants("pace"), backfillWants = zuPatchWants("backfill");
  if (paceWants || backfillWants) {
    if (!raw) {
      zuPatchStatusState("pace", "unverified", "store-not-found");
      zuPatchStatusState("backfill", "unverified", "store-not-found");
    } else {
      var stPace = zuPatchInstall({
        patchId: "pace", owner: "perf-patches", target: raw, method: "loadOlder", kind: "storeMethod",
        identityCheck: zuPatchIdentityLoadOlder,
        wrapperFactory: zuPatchMakeLoadOlderWrap,
      });
      if (stPace.appliedState === "applied" && ZU_PATCH_STORE_PERF_AT < 0) ZU_PATCH_STORE_PERF_AT = zuPatchNow();
      zuPatchStatusState("pace", stPace.appliedState === "applied" ? "applied" : stPace.appliedState, stPace.reason);
      zuPatchStatusState("backfill", stPace.appliedState === "applied" ? (backfillWants ? "applied" : "off") : stPace.appliedState, stPace.reason);
    }
  } else {
    if (ZU_PATCH_REG["pace"]) zuPatchRestore("pace");
    ZU_PATCH_STORE_PERF_AT = -1;
    zuPatchStatusState("pace", "off", "");
    zuPatchStatusState("backfill", "off", "");
  }

  /* T1：observations.timer（实验；宿主验证门同样生效） */
  if (zuPatchTimerWants()) {
    if (ZU_PATCH_SELF_DISABLED[ZU_PATCH_TIMER_ID]) {
      zuPatchStatusState(ZU_PATCH_TIMER_ID, "selfDisabled", "self-fault");
    } else if (!zuPatchHostVerified(ZU_PATCH_TIMER_ID)) {
      zuPatchTimerProbeSet(false);   // v505：已在位的 T1 包装同样随门卸下（旁路撤除后不留层，与 zuPatchInstall 复用分支同口径）
      zuPatchStatusState(ZU_PATCH_TIMER_ID, "unverified", "host-unverified");
    } else {
      var okT = zuPatchTimerProbeSet(true);
      if (!okT && ZU_PATCH_TIMER_EXT_WRAP) {
        /* MINOR 1：首装遇外部定时器包装 → conflict（非 unverified），B.6 门对 T1 生效 */
        zuPatchStatusState(ZU_PATCH_TIMER_ID, "conflict", "external-wrap-timer");
      } else {
        zuPatchStatusState(ZU_PATCH_TIMER_ID, okT ? "applied" : "unverified", okT ? "" : (ZU_PATCH_TIMER_LOST ? "timer-lost" : "timer-frozen"));
      }
    }
  } else {
    zuPatchTimerProbeSet(false);
    zuPatchStatusState(ZU_PATCH_TIMER_ID, "off", "");
  }
}

/* ---- 补丁侧 dispose 清理（冻结入口是注册表的 zuPatchDispose，先走这里再清注册表状态）：
 * 撤全部包装/监听/observer/CSS/定时器，热重载后新代际不残留旧句柄。 ---- */
function zuPatchTeardownDispose() {
  try { zuPatchTeardownAll("dispose"); } catch (e) { zuPatchFault("dispose"); }
  ZU_PATCH_FAULTS = {};
  ZU_PATCH_SELF_DISABLED = {};
  ZU_PATCH_STORE_PANE = null;
  ZU_PATCH_STORE_GEN = null;
  ZU_PATCH_STORE_REF = null;
  ZU_PATCH_STORE_PERF_AT = -1;
  ZU_PATCH_STORE_DIRTY = false;
  ZU_PATCH_TIMER_ORIG_TIMEOUT = null;
  ZU_PATCH_TIMER_ORIG_INTERVAL = null;
  ZU_PATCH_TIMER_LOST = false;
  ZU_PATCH_TIMER_EXT_WRAP = "";
  ZU_PATCH_BGFLUSHERS.length = 0;
  ZU_PATCH_BUDGET_MS = 0;
}


