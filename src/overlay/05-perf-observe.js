/* src/overlay/05-perf-observe.js —— 资源中心只读性能观测：帧/长任务/LoAF/滚动/输入/多会话/切换/侧栏/回前台/浏览器/T1/锚点，样本与事件入渲染端共享 store（规格见 perf-observe.md（git 历史）） */

/* ---------- 常量（阈值与窗口取 phase0/05 §1 原文；环容量按 240Hz 设计）---------- */
var ZU_PERF_WINDOW_MS = 30000;          /* 帧统计真实 30s 时间窗（按时间裁剪，不是固定帧数） */
var ZU_PERF_RING_MAX = 7200;            /* 30s × 240Hz */
var ZU_PERF_RAF_IDLE_MS = 5000;         /* 空载退避：最近交互信号比这更旧且无消费者 → rAF 不再自续 */
var ZU_PERF_WANT_Q_MS = 250;            /* 消费面探测的极短缓存：同一拍内 kick 兜底与采集体不重复查 DOM */
var ZU_PERF_SCROLL_RING_MAX = 7200;
var ZU_PERF_SCROLL_HOLD_MS = 200;       /* 滚动后 200ms 内的 rAF 帧才入滚动环 */
var ZU_PERF_INPUT_RING_MAX = 3600;
var ZU_PERF_INPUT_MAX_LAG_MS = 60000;   /* ≥60s 的输入代理样本丢弃 */
var ZU_PERF_COMMIT_RING_MAX = 3600;
var ZU_PERF_COMMIT_MAX_IV = 60000;      /* 提交间隔 >60s 不入环 */
var ZU_PERF_LAF_CTX_WINDOW_MS = 1000;
var ZU_PERF_LAF_MIN_DETAIL_MS = 100;    /* LoAF 明细门 */
var ZU_PERF_LAF_DETAIL_MAX = 10;        /* LoAF/T1 明细 FIFO 容量 */
var ZU_PERF_SESSION_MAX = 5;            /* 多会话桶上限 */
var ZU_PERF_BUCKET_RING_MAX = 512;
var ZU_PERF_SWITCH_RING_MAX = 10;
var ZU_PERF_SWITCH_DEDUPE_MS = 150;
var ZU_PERF_SWITCH_WINDOW_MS = 2000;    /* 切换后帧切片 */
var ZU_PERF_SWITCH_TAIL_MS = 30000;     /* 切换后长帧/补页归并窗 */
var ZU_PERF_SWITCH_F2_MAX = 512;
var ZU_PERF_PANE_DEDUPE_MS = 150;
var ZU_PERF_PANE_WINDOW_MS = 800;
var ZU_PERF_PANE_GUARD_MS = 420;
var ZU_PERF_PANE_RING_MAX = 240;
var ZU_PERF_PANE_SAMPLE_MS = 250;
var ZU_PERF_REFOCUS_DEDUPE_MS = 500;
var ZU_PERF_REFOCUS_WINDOW_MS = 800;
var ZU_PERF_REFOCUS_RING_MAX = 240;
var ZU_PERF_TIMER_DETAIL_MAX = 10;
var ZU_PERF_DOM_INTERVAL_MS = 60000;
var ZU_PERF_DOM_RING_MAX = 8;
var ZU_PERF_TASK_RING_MAX = 1440;
var ZU_PERF_ERR_LIMIT = 50;             /* 错误熔断：计满自停（上游 ERR_LIMIT 同款） */
var ZU_PERF_ANCHOR_JUMP_PX = 96;        /* 锚点异常位移阈值（默认关） */
/* v0.4.6 画面跳动 / 左栏 / 自身回调 / 风暴期（上游 lagfix v0.4.6 参考值） */
var ZU_PERF_JUMP_MIN_PX = 120;          /* 相邻两次时间线 scroll 的 scrollTop 差 */
var ZU_PERF_JUMP_INPUT_MS = 200;        /* 这段时间内有过输入就不算跳动 */
var ZU_PERF_JUMP_LOADOLDER_MS = 500;    /* 距最近一次成功补页完成 */
var ZU_PERF_JUMP_BOTTOM_PX = 8;         /* 落点距底部不足这个值算「回到底部」 */
var ZU_PERF_JUMP_RING_MAX = 10;
var ZU_PERF_NAV_ITEM_SEL = "[data-task-item-key]";
var ZU_PERF_NAV_SCROLL_JUMP_PX = 32;    /* 左栏一行的高度 */
var ZU_PERF_NAV_RING_MAX = 10;
var ZU_PERF_SELF_MIN_MS = 16;           /* 插件自身回调单次同步耗时门 */
var ZU_PERF_SELF_RING_MAX = 10;
var ZU_PERF_STORM_WINDOW_MS = 10000;
var ZU_PERF_STORM_ENTER = 6;            /* 10 秒环内长帧数达到它进入风暴期 */
var ZU_PERF_STORM_EXIT = 3;             /* 降到它以下退出；两侧留缓冲避免边界抖动 */
var ZU_PERF_STORM_FLOOR_MS = 300;       /* 与自适应最高一档相同，不新增更高档位 */
var ZU_PERF_OWN_UI_SEL = ".zu-arc-logdlg,.zusage-root,.zusage-tip-root,.zusage-panel,.zu-settings-backdrop,.zu-mp-host,.zu-mp-ov,.zu-more-panel,.zu-trace-panel,.zu-rot-pk-dlg,.zu-qd-dlg,.zu-ud-dlg,.zu-qd-entries,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-dlg,.zu-pet3-chat,[class*=\"zu-rc-\"]";
ZU_PERF_OWN_UI_SEL += ",.zu-theme-cfg"; /* zu-theme-wire：主题「自定义配置」弹框是插件自有 UI */
var ZU_PERF_OBS_KEYS = ["frame", "longtask", "laf", "lafCtx", "dom", "scroll", "input", "session", "older", "switch", "pane", "browser", "internal", "jump", "timer", "anchor"];
var ZU_PERF_OBS_DEFAULT = { frame: 1, longtask: 1, laf: 1, lafCtx: 1, dom: 1, scroll: 1, input: 1, session: 1, older: 1, switch: 1, pane: 1, browser: 1, internal: 1, jump: 1, timer: 0, anchor: 0 };
/* FRAME_TIERS 六档文案（phase0/05 §1.2 原文阈值；档位只定文案，染色走 warnMs/badMs 统一阈值） */
var ZU_PERF_FRAME_TIERS = [
  { max: 20, zh: "极流畅", en: "Silky", color: "#2ea043" },
  { max: 35, zh: "流畅", en: "Smooth", color: "#3fb950" },
  { max: 50, zh: "正常", en: "Normal", color: "#58a6ff" },
  { max: 80, zh: "轻微", en: "Mild lag", color: "#d29922" },
  { max: 120, zh: "卡", en: "Janky", color: "#f0883e" },
  { max: Infinity, zh: "很卡", en: "Very janky", color: "#f85149" }
];

/* ---------- 模块状态 ---------- */
var zuPerfS = null;            /* 非 null = 已启动 */
var zuPerfRafGen = 0;          /* rAF 代际：stop/重启 ++，旧回调凭 gen 自灭（防双链） */
var zuPerfRafHandle = 0;       /* 在途 rAF 句柄：stop 时 cancel，不留挂起回调 */
var zuPerfPrevDispose = null;  /* 被包装的上一段 __zusageDispose */
var zuPerfSentFp = {};         /* 明细环 version key：未变化发 [] */

function zuPerfR1(x) { x = Number(x); return isFinite(x) ? Math.round(x * 10) / 10 : null; }
function zuPerfRound(x) { x = Number(x); return isFinite(x) ? Math.round(x) : null; }
function zuPerfTrunc(s, n) { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n) : s; }
function zuPerfHash(s) {  /* 匿名短哈希（base36），用于事件 w/p/s 与来源编号 */
  var h = 5381, i, str = String(s == null ? "" : s);
  for (i = 0; i < str.length; i++) { h = ((h << 5) + h + str.charCodeAt(i)) & 0x7fffffff; }
  return h.toString(36);
}
function zuPerfHashNum(s) { var h = zuPerfHash(s), n = parseInt(h, 36); return isFinite(n) ? n : 0; }

/* ---------- 环形缓冲（容量按 240Hz 设计，迭代旧→新）---------- */
function zuPerfRingNew(cap) { return { a: [], i: 0, cap: cap }; }
function zuPerfRingPush(r, v) {
  if (r.a.length < r.cap) { r.a.push(v); return; }
  r.a[r.i] = v;
  r.i = (r.i + 1) % r.cap;
}
function zuPerfRingEach(r, fn) {
  var len = r.a.length, start = r.a.length >= r.cap ? r.i : 0, k;
  for (k = 0; k < len; k++) { fn(r.a[(start + k) % len]); }
}
function zuPerfWindowVals(r, now, win) {
  var vals = [];
  zuPerfRingEach(r, function (e) { if (e && now - e.t <= win) vals.push(e.ms); });
  return vals;
}
/* ---------- 帧环（双 Float64Array 定长环形，2026-11-30 起零每帧对象分配；迭代旧→新）---------- */
function zuPerfFramePush(s, t, ms) {
  if (s.frameN < ZU_PERF_RING_MAX) { s.frameT[s.frameN] = t; s.frameMs[s.frameN] = ms; s.frameN++; return; }
  s.frameT[s.frameI] = t; s.frameMs[s.frameI] = ms;
  s.frameI = (s.frameI + 1) % ZU_PERF_RING_MAX;
}
function zuPerfFrameEach(s, fn) {
  var total = s.frameN, start = s.frameN >= ZU_PERF_RING_MAX ? s.frameI : 0, k, idx;
  for (k = 0; k < total; k++) { idx = (start + k) % ZU_PERF_RING_MAX; fn(s.frameT[idx], s.frameMs[idx]); }
}
function zuPerfFrameVals(s, now, win) {   /* 窗内 ms 值（旧→新），与原对象环 zuPerfWindowVals 逐值等价 */
  var vals = [];
  zuPerfFrameEach(s, function (t, ms) { if (now - t <= win) vals.push(ms); });
  return vals;
}
function zuPerfSortedStats(vals) {  /* vals 升序后取 P50/P95/mean/max/n（round((len-1)*p) 索引，phase0/05 §1.1） */
  var n = vals.length, i, sum = 0;
  vals.sort(function (a, b) { return a - b; });
  for (i = 0; i < n; i++) { sum += vals[i]; }
  return {
    n: n,
    p50: n ? vals[Math.round((n - 1) * 0.5)] : null,
    p95: n ? vals[Math.round((n - 1) * 0.95)] : null,
    mean: n ? zuPerfR1(sum / n) : null,
    max: n ? vals[n - 1] : null
  };
}

/* ---------- 档位与判定（phase0/05 §1.2）---------- */
function zuPerfTierOf(p95) {
  if (p95 == null || !isFinite(p95)) return null;
  for (var i = 0; i < ZU_PERF_FRAME_TIERS.length; i++) { if (p95 < ZU_PERF_FRAME_TIERS[i].max) return ZU_PERF_FRAME_TIERS[i]; }
  return ZU_PERF_FRAME_TIERS[ZU_PERF_FRAME_TIERS.length - 1];
}
function zuPerfThresholdColor(v) {  /* 颜色唯一口径：>=badMs 红、>=warnMs 黄、否则绿；档位不染色 */
  var s = zuPerfS;
  var warn = s ? s.opts.warnMs : 50, bad = s ? s.opts.badMs : 100;
  if (v == null || !isFinite(v)) return null;
  if (v >= bad) return "#f85149";
  if (v >= warn) return "#d29922";
  return "#3fb950";
}
function zuPerfVerdictOf(fs, commitRate) {
  if (fs.max != null && fs.max > 500) return { zh: "卡死", en: "Frozen", color: "#f85149" };
  if (fs.max != null && fs.max >= 300) return { zh: "刚卡过", en: "Just stalled", color: "#f0883e" };
  if (!fs.n) {  /* 无有效帧：有提交无帧不宣称流畅（spec §C，中性提示不染色）；完全无信号 = 空闲 */
    return (commitRate > 0) ? { zh: "无帧样本", en: "No frame samples", color: null } : { zh: "空闲", en: "Idle", color: "#8b949e" };
  }
  var tier = zuPerfTierOf(fs.p95);
  return { zh: tier.zh, en: tier.en, color: zuPerfThresholdColor(fs.p95) };
}

/* ---------- store 出口（平行模块缺席时静默降级）---------- */
function zuPerfPublish(key, sample) {
  try { if (typeof zuRcStorePublish === "function") zuRcStorePublish(key, sample); } catch (e) { }
}
function zuPerfEvent(k, v, q, ctx, sid, paneKey) {
  var s = zuPerfS;
  if (!s) return;
  var rec = { t: Date.now(), mt: Math.round(perfMs()), k: k, w: s.winId, p: paneKey ? zuPerfHash(paneKey) : null, s: sid ? zuPerfHash(sid) : null, v: v || {}, q: q == null ? "measured" : q };
  if (ctx) rec.ctx = ctx;
  try { if (typeof zuRcStoreEventPush === "function") zuRcStoreEventPush(rec); } catch (e) { }
}

/* ---------- 配置归一（opts 只来自 zuPerfSync 的 zuRcCfg 或显式 zuPerfStart）---------- */
function zuPerfOptsFromRaw(raw) {
  var o = raw && typeof raw === "object" ? raw : {};
  var obsRaw = o.observations && typeof o.observations === "object" ? o.observations : {};
  var obs = {}, i, k;
  for (i = 0; i < ZU_PERF_OBS_KEYS.length; i++) {
    k = ZU_PERF_OBS_KEYS[i];
    obs[k] = typeof obsRaw[k] === "boolean" ? (obsRaw[k] ? 1 : 0) : ZU_PERF_OBS_DEFAULT[k];
  }
  var collect = [1, 3, 5, 10, 30].indexOf(o.collectSec) >= 0 ? o.collectSec : 5;
  var warn = Number(o.warnMs), bad = Number(o.badMs);
  if (!isFinite(warn) || warn < 1 || warn > 4999) warn = 50;
  if (!isFinite(bad) || bad < 2 || bad > 10000) bad = 100;
  if (warn >= bad) { warn = 50; bad = 100; }  /* 阈值关系非法回默认（zuRcSetCfg 已拒绝，此处兜底） */
  return { collectSec: collect, warnMs: warn, badMs: bad, observations: obs };
}
function zuPerfOptsFromCfg(cfg) {
  if (!cfg || typeof cfg !== "object") return null;
  return zuPerfOptsFromRaw({
    collectSec: cfg.collectSec,
    warnMs: cfg.thresholds && cfg.thresholds.warnMs,
    badMs: cfg.thresholds && cfg.thresholds.badMs,
    observations: cfg.observations
  });
}
function zuPerfAnyObs(obs) {
  for (var i = 0; i < ZU_PERF_OBS_KEYS.length; i++) { if (obs[ZU_PERF_OBS_KEYS[i]]) return true; }
  return false;
}

/* ---------- 判定辅助 ---------- */
function zuPerfElVisible(el) {
  try {
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkVisibilityCSS: true })) return false;
    var r = el.getBoundingClientRect();
    return !!(r && r.width > 0 && r.height > 0);
  } catch (e) { return false; }
}
function zuPerfPaneRoots() {
  var roots = [];
  try { roots = Array.prototype.slice.call(document.querySelectorAll("div[data-session-pane-root][data-session-id]")); } catch (e) { roots = []; }
  if (!roots.length) {
    try { roots = Array.prototype.slice.call(document.querySelectorAll("[data-session-id][data-projection-seq]")); } catch (e) { roots = []; }
  }
  return roots;
}
function zuPerfPaneKeyOf(el) {
  try { return el.getAttribute("data-testid") || ("root" + zuPerfHashNum(el.getAttribute("data-session-id"))); } catch (e) { return "root"; }
}
function zuPerfLagOf(ts, st, en) {  /* 信号在帧开始前 = round(start-ts)；帧内（含帧首）= 0；帧后/未发生 = null */
  if (ts == null) return null;
  if (ts < st) return Math.round(st - ts);
  if (ts <= en) return 0;
  return null;
}
function zuPerfLafCtxOf(st, en) {  /* flush/notify/scroll 取滞后最小者，同 lag 取更早 ts，同毫秒按 flush→notify→scroll */
  var s = zuPerfS;
  var cands = [["flush", s ? s.lastFlushAt : null], ["notify", s ? s.lastNotifyAt : null], ["scroll", s ? s.lastScrollAt : null]];
  var best = null, i, ts, lag;
  for (i = 0; i < cands.length; i++) {
    ts = cands[i][1];
    if (ts == null) continue;
    lag = zuPerfLagOf(ts, st, en);
    if (lag == null) continue;
    if (best == null || lag < best.lag || (lag === best.lag && ts < best.ts)) best = { src: cands[i][0], lag: lag, ts: ts };
  }
  return best;
}

/* ---------- 启动 / 停止 / 同步 ---------- */
function zuPerfStart(opts) {
  if (window.__zusageMobileMode === true) return null;  /* 移动远控页：不挂载、不采集 */
  if (typeof stale === "function" && stale()) return null;
  var next = zuPerfOptsFromRaw(opts);
  if (zuPerfS) { zuPerfApplyOpts(next); return { gen: window.__zusageGen || 0 }; }
  var s = {
    opts: next,
    gen: window.__zusageGen || 0,
    startedAt: Date.now(),
    monoAtStart: perfMs(),
    hidden: !!document.hidden,
    visibleAt: document.hidden ? null : perfMs(),
    hiddenAt: null,
    hadBlur: false,
    lastRefocusAt: null,
    err: 0,
    winId: zuPerfHash(String(Math.random()) + String(Date.now())),
    rafLast: 0,
    frameT: new Float64Array(ZU_PERF_RING_MAX), frameMs: new Float64Array(ZU_PERF_RING_MAX),
    frameN: 0, frameI: 0,
    frameAllMax: 0,
    rafWanted: true,   /* 帧统计有无消费者（zuPerfFramesWanted 的缓存，采集拍 / kick 路径刷新） */
    wantQAt: -2147483648, wantQV: true,   /* 消费面探测（含一次设置面板 DOM 查询）的 250ms 结果缓存 */
    lastNotifyAt: null, notifyCount: 0,
    lastFlushAt: null,
    lastScrollAt: null,
    lastCommitAt: null,
    commitRing: zuPerfRingNew(ZU_PERF_COMMIT_RING_MAX),
    commitCount: 0, commitRate: null,
    paneSeq: {}, paneSid: {},
    mo: null, moKey: null,
    perfObs: null, obsTimer: 0,
    ltSupported: 0, lafSupported: 0,
    lt: { count: 0, max: 0, totalMs: 0 },
    ltAll: { count: 0, max: 0, totalMs: 0 },   /* 自挂载以来累计（2026-12-04）：不随采集拍清零 */
    laf: { count: 0, max: 0, detail: { items: [], fp: 0 } },
    lafAll: { count: 0, max: 0 },
    lafCtxCounts: { flush: 0, notify: 0, scroll: 0, other: 0 },
    scrollEl: null, scroll: { detected: 0, ring: zuPerfRingNew(ZU_PERF_SCROLL_RING_MAX), events: 0, anyEvents: 0 },
    input: { supported: 0, ring: zuPerfRingNew(ZU_PERF_INPUT_RING_MAX), pendingAt: null },
    inputSel: null, keyAttached: false,
    sidebarEl: null, paneLastW: null, paneNextAt: 0, paneDedupeAt: 0, paneWindowAt: null,
    paneRO: null, paneROEl: null,   /* 侧栏宽度 ResizeObserver（2026-12-04）：归属观测器，stop disconnect；paneROEl = 当前盯的元素 */
    paneBtnT: null, paneBtnB: null, /* 面板开合按钮缓存：isConnected 失效才重查，拍内只读 data-state 属性 */
    pane: { detected: 0, open: null, panelOpen: null, panelPx: null, switches: 0, ring: zuPerfRingNew(ZU_PERF_PANE_RING_MAX), guardHits: 0 },
    refocus: { hiddenMs: null, sinceVisibleMs: null, ring: zuPerfRingNew(ZU_PERF_REFOCUS_RING_MAX), flushes: 0, guardHits: 0 },
    refocusWindowAt: null,
    buckets: {}, bucketCount: 0,
    switchRecs: [], switchActive: null, switchDedupeAt: 0, lastSwitchAt: null, switchFp: 0,
    older: { detected: 0, scrollEl: null, sid: undefined, minNum: null, scrollTop: 0, anchorId: null, anchorRel: null, detail: { items: [], fp: 0 }, wrapped: 0 },
    anchor: { lastSt: null },
    /* v0.4.6：画面跳动 / 左栏 / 自身回调 / 风暴期（只读，随 jump 观测与 laf 观测） */
    jump: { lastByEl: new WeakMap(), lastInputAt: 0, lastLoadOlderOkAt: 0, stat: { n: 0, max: 0, follow: 0, loadOlder: 0, bottom: 0, other: 0 }, ring: [], fp: 0 },
    nav: { order: null, scroller: null, scrollTop: null, stat: { reorder: 0, moved: 0, scrollJump: 0, maxPx: 0 }, ring: [], fp: 0 },
    self: { count: 0, max: 0, ring: [], fp: 0 },
    storm: { ring: [], active: false, hits: 0 },
    dom: { count: null, heapMB: null, turns: null, ring: zuPerfRingNew(ZU_PERF_DOM_RING_MAX), peak: null },
    domLastAt: 0,
    browser: { focus: null, webview: null, sentKey: null },
    timer: { supported: null, count: 0, max: 0, epoch: 0, detail: { items: [], fp: 0 } },
    tasks: {},
    listeners: [],
    collectTimer: 0
  };
  zuPerfS = s;
  window.__zuPerfFlush = function (ms) { zuPerfMark("flush", ms); };   /* turn-stats.js 合并批尾部耗时入口（独立脚本只能经全局） */
  window.__zuPerfNotify = function () {  /* 集成者在 turn-stats.js subscribeStore.update() 顶部调用；仅计数（µs 级） */
    var st = zuPerfS;
    if (!st) return;
    var t = perfMs();
    st.lastNotifyAt = t;
    st.notifyCount++;
  };
  zuPerfAddListener(document, "scroll", zuPerfOnScroll, true);
  zuPerfAddListener(document, "visibilitychange", zuPerfOnVisibility, false);
  zuPerfAddListener(window, "blur", zuPerfOnBlur, false);
  zuPerfAddListener(window, "focus", zuPerfOnFocus, false);
  zuPerfAddListener(window, "pagehide", zuPerfOnPagehide, false);
  zuPerfJumpInputListeners(!!next.observations.jump);   /* v0.4.6：画面跳动归因的四个输入监听 */
  try {
    if (!FATAL.perf) FATAL.perf = { on: 0, t: 0, err: 0 };  /* 诊断原地更新，不替换共享引用 */
    FATAL.perf.on = 1;
    FATAL.perf.t = s.startedAt;
  } catch (e) { }
  zuPerfArmDisposeChain();
  zuPerfCollectTick();                 /* 首拍：探测宿主契约 + 立即挂 MO/会话桶 + 排下拍 */
  zuPerfArmObserver();
  try { if (typeof zuRcStoreSubscribe === "function") zuRcStoreSubscribe(zuPerfOnStoreNotify); } catch (e) { }
  zuPerfRafKick();                     /* 空载退避：无消费者且无交互时链从启动起就停排（采集拍兜底会再查） */
  return { gen: s.gen };
}
function zuPerfStop() {  /* 幂等：撤 observer / rAF / 监听 / MO / 全局 hook，清 ring */
  var s = zuPerfS;
  if (!s) return;
  zuPerfS = null;
  zuPerfRafGen++;
  if (zuPerfRafHandle) { try { cancelAnimationFrame(zuPerfRafHandle); } catch (e) { } zuPerfRafHandle = 0; }
  zuPerfSentFp = {};
  try { if (typeof zuRcStoreUnsubscribe === "function") zuRcStoreUnsubscribe(zuPerfOnStoreNotify); } catch (e) { }
  if (s.obsTimer) { try { clearTimeout(s.obsTimer); } catch (e) { } s.obsTimer = 0; }
  if (s.collectTimer) { try { clearTimeout(s.collectTimer); } catch (e) { } s.collectTimer = 0; }
  if (s.perfObs) { try { s.perfObs.disconnect(); } catch (e) { } }
  if (s.mo) { try { s.mo.disconnect(); } catch (e) { } }
  if (s.paneRO) { try { s.paneRO.disconnect(); } catch (e) { } }   /* 侧栏宽度 RO 随 stop 撤（2026-12-04） */
  for (var i = 0; i < s.listeners.length; i++) {
    var li = s.listeners[i];
    try { li.tgt.removeEventListener(li.type, li.fn, li.cap); } catch (e) { }
  }
  zuPerfJumpInputListeners(false);   /* v0.4.6：画面跳动归因的四个输入监听随 stop 摘除 */
  try { delete window.__zuPerfFlush; } catch (e) { window.__zuPerfFlush = undefined; }
  try { delete window.__zuPerfNotify; } catch (e) { window.__zuPerfNotify = undefined; }
  try { if (FATAL.perf) { FATAL.perf.on = 0; } } catch (e) { }
}
function zuPerfSync() {  /* 读 zuRcCfg()：主开关 + observe + 至少一项观测 → start/apply，否则 stop */
  if (window.__zusageMobileMode === true) { zuPerfStop(); return; }
  if (typeof stale === "function" && stale()) return;
  var cfg = (typeof zuRcCfg === "function") ? zuRcCfg() : null;
  var mainOn = zuRcMasterOn();   /* 资源中心总开关 cfg.enabled */
  var opts = mainOn ? zuPerfOptsFromCfg(cfg) : null;
  if (!opts || !cfg.observe || !zuPerfAnyObs(opts.observations)) { zuPerfStop(); return; }
  if (zuPerfS) { zuPerfApplyOpts(opts); return; }
  zuPerfStart(opts);
}
function zuPerfApplyOpts(next) {
  var s = zuPerfS;
  if (!s) return;
  var secChanged = next.collectSec !== s.opts.collectSec;
  var jumpWasOn = !!(s.opts.observations && s.opts.observations.jump);
  s.opts = next;
  if (secChanged && s.collectTimer) {
    try { clearTimeout(s.collectTimer); } catch (e) { }
    s.collectTimer = setTimeout(zuPerfCollectTick, next.collectSec * 1000);
  }
  zuPerfKeydownGate();
  zuPerfJumpInputListeners(!!next.observations.jump);   /* v0.4.6：画面跳动归因的四个输入监听随开关装卸 */
  /* v0.4.6：关再开「画面跳动归因」时一并清「最近一次成功补页」的时刻——重新开启后 500ms 内的
   * 跳动不因旧时刻被误归为「紧跟补页」。统计与明细环不清（会话内累计口径不变）。 */
  if (!jumpWasOn && !!(next.observations && next.observations.jump) && s.jump) s.jump.lastLoadOlderOkAt = 0;
  if (s.collectTimer) zuPerfSyncMoTargets();  /* 首拍之前 opts 即最终态，无需提前挂 */
  if (!zuPerfRafHandle) zuPerfRafKick();      /* 配置变化（如 performance 指标打开）后重查退避 */
}
function zuPerfAddListener(tgt, type, fn, cap) {
  try { tgt.addEventListener(type, fn, cap); } catch (e) { return; }
  if (zuPerfS) zuPerfS.listeners.push({ tgt: tgt, type: type, fn: fn, cap: cap });
}

/* dispose 链包装（phase0/05 §2）：首启时把 zuPerfStop 接进既有 __zusageDispose 前段 */
function zuPerfArmDisposeChain() {
  try {
    if (window.__zusageDispose === zuPerfDisposeChain) return;
    zuPerfPrevDispose = window.__zusageDispose;
    window.__zusageDispose = zuPerfDisposeChain;
  } catch (e) { }
}
function zuPerfDisposeChain() {
  try { zuPerfStop(); } finally {
    var prev = zuPerfPrevDispose;
    zuPerfPrevDispose = null;
    if (typeof prev === "function") { try { prev(); } catch (e) { } }
    /* 链顶是自己时复刻 03 分片 disposeOverlay 的句柄自删（O8）：被本环包住的 disposeOverlay 与资源中心的 rcDispose
     * 都只认「链顶是自己」，而观测一启动链顶恒为本环——不复刻的话八个别名会连同旧代闭包留在 window 上
     * （总开关 2026-11-30 起默认开，这条成了默认路径）。仍有第三方包在本环之上时不删，与基线语义一致。 */
    if (window.__zusageDispose === zuPerfDisposeChain) {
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

/* 规则 21的隐藏判定：整源里走 00 分片的 zuDocHidden，切片沙箱里缺席时就地判；
 * 无 document 或读取抛错按可见处理——与 createVisibleInterval 同语义。 */
function zuPerfDocHidden() {
  try {
    if (typeof zuDocHidden === "function") return zuDocHidden() === true;
    return typeof document !== "undefined" && !!document && document.hidden === true;
  } catch (e) { return false; }
}

/* ---------- 事件监听（scroll / keydown / visibility / focus）---------- */
function zuPerfOnScroll(ev) {
  var s = zuPerfS;
  /* v0.4.6：画面跳动归因独立于滚动诊断——两者任一开着都要收时间线滚动事件 */
  if (!s || (!s.opts.observations.scroll && !s.opts.observations.jump) || (typeof stale === "function" && stale())) return;
  var el = null;
  try { el = ev && ev.target ? ev.target : null; } catch (e) { el = null; }
  if (!el || (el.nodeType !== 1 && el.nodeType !== 9)) return;
  if (el.nodeType === 1) {
    var own = null;
    try { own = el.closest ? el.closest(ZU_PERF_OWN_UI_SEL) : null; } catch (e) { own = null; }
    if (own) return;  /* 插件自身 UI 滚动不计 */
  }
  var t = perfMs();
  var isTl = !!(s.scrollEl && el === s.scrollEl);
  if (isTl) {
    if (s.opts.observations.scroll) s.scroll.events++;
    s.lastScrollAt = t;  /* LoAF 上下文 scroll 信号只认时间线滚动 */
    if (s.opts.observations.jump) zuPerfJumpTick(s, el);   /* v0.4.6：画面跳动归因（只读） */
    var sid = null;
    try {
      var root = el.closest ? el.closest("[data-session-pane-root]") : null;
      sid = root ? root.getAttribute("data-session-id") : null;
    } catch (e) { sid = null; }
    if (sid && s.buckets[sid]) {
      s.buckets[sid].lastActive = t;  /* LRU 只按真实提交/滚动更新 */
      s.buckets[sid].hasScroll = t;   /* 滚动后 200ms 内的帧在 rAF 侧入桶环 */
    }
  } else {
    /* 非时间线滚动只在会话 pane 子树或 document 级才计 anyEvents */
    var any = el.nodeType === 9 || el === document.documentElement;
    if (!any) {
      try { any = !!(el.closest && el.closest("[data-session-pane-root]")); } catch (e) { any = false; }
    }
    if (any) s.scroll.anyEvents++;
  }
  zuPerfRafKick();   /* 交互恢复帧链（时间线滚动在上一分支已更新 lastScrollAt，kick 的空载判定据此放行） */
}

/* ---------- v0.4.6 画面跳动归因（只读，默认开）----------
 * 时间线滚动容器相邻两次 scroll 事件的 scrollTop 相差 ≥120px，且前 200ms 没有滚轮/触摸/指针/滚动键输入
 * → 记一次跳动。四个输入监听只在内存里写一个时间戳，不记录、不上报任何输入内容。不改滚动位置、不拦截事件、
 * 不新增 rAF 和定时器。监听挂在捕获阶段：宿主或别的脚本 stopPropagation() 时冒泡阶段到不了 document。 */
var ZU_PERF_JUMP_KEYS = { ArrowUp: 1, ArrowDown: 1, PageUp: 1, PageDown: 1, Home: 1, End: 1, " ": 1 };
var ZU_PERF_JUMP_INPUT_BOUND = false;
function zuPerfJumpInput() { if (zuPerfS) zuPerfS.jump.lastInputAt = perfMs(); }
function zuPerfJumpKeydown(ev) {
  try {
    if (!ev) return;
    var k = ev.key != null ? String(ev.key) : "";
    if (ZU_PERF_JUMP_KEYS[k] || ev.code === "Space") zuPerfJumpInput();
  } catch (e) { }
}
function zuPerfJumpInputListeners(on) {
  try {
    if (on && !ZU_PERF_JUMP_INPUT_BOUND) {
      document.addEventListener("wheel", zuPerfJumpInput, { passive: true, capture: true });
      document.addEventListener("touchstart", zuPerfJumpInput, { passive: true, capture: true });
      document.addEventListener("pointerdown", zuPerfJumpInput, { passive: true, capture: true });
      document.addEventListener("keydown", zuPerfJumpKeydown, { passive: true, capture: true });
      ZU_PERF_JUMP_INPUT_BOUND = true;
    } else if (!on && ZU_PERF_JUMP_INPUT_BOUND) {
      document.removeEventListener("wheel", zuPerfJumpInput, true);
      document.removeEventListener("touchstart", zuPerfJumpInput, true);
      document.removeEventListener("pointerdown", zuPerfJumpInput, true);
      document.removeEventListener("keydown", zuPerfJumpKeydown, true);
      ZU_PERF_JUMP_INPUT_BOUND = false;
    }
  } catch (e) { }
}
function zuPerfJumpTick(s, el) {
  var st = null;
  try { st = el.scrollTop; } catch (e) { st = null; }
  if (typeof st !== "number" || !isFinite(st)) return;
  var now = perfMs();
  var prev = s.jump.lastByEl.get(el);
  if (prev !== undefined) {
    var delta = st - prev, px = Math.abs(delta);
    if (px >= ZU_PERF_JUMP_MIN_PX && !(s.jump.lastInputAt > 0 && now - s.jump.lastInputAt <= ZU_PERF_JUMP_INPUT_MS)) {
      /* 按顺序取第一个命中：跟随输出 → 刚补页 → 回到底部 → 其它 */
      var kind = "other";
      if (el.getAttribute("data-following") === "true") kind = "follow";
      else if (s.jump.lastLoadOlderOkAt > 0 && now - s.jump.lastLoadOlderOkAt <= ZU_PERF_JUMP_LOADOLDER_MS) kind = "loadOlder";
      else if (delta > 0 && typeof el.scrollHeight === "number" && typeof el.clientHeight === "number" && el.scrollHeight - st - el.clientHeight < ZU_PERF_JUMP_BOTTOM_PX) kind = "bottom";
      s.jump.stat.n++;
      if (px > s.jump.stat.max) s.jump.stat.max = Math.round(px);
      s.jump.stat[kind]++;
      s.jump.ring.push({ t: Date.now(), px: Math.round(px), kind: kind });
      if (s.jump.ring.length > ZU_PERF_JUMP_RING_MAX) s.jump.ring.shift();
      s.jump.fp++;
      zuPerfEvent("jump", { px: Math.round(px), kind: kind }, "measured");
    }
  }
  /* 基线只记在自己的容器上：容器换了元素自然没有基线，不跨容器比较 */
  s.jump.lastByEl.set(el, st);
}

/* ---------- v0.4.6 左栏只读观测（并入 jump 观测）----------
 * 每次采集读一次 [data-task-item-key] 的顺序与左栏滚动位置；顺序数组与 key 只在内存里比较，
 * 样本里只有计数与位移。不读标题、项目名或任何文本，不新增监听器 / 定时器。 */
function zuPerfNavDiff(prev, cur) {
  var pos = Object.create(null), i;
  for (i = 0; i < prev.length; i++) pos[prev[i]] = i;
  var seq = [];
  for (i = 0; i < cur.length; i++) {
    var p = pos[cur[i]];
    if (p !== undefined) seq.push(p);
  }
  if (seq.length < 2) return 0;
  var tails = [];
  for (i = 0; i < seq.length; i++) {
    var lo = 0, hi = tails.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (tails[mid] <= seq[i]) lo = mid + 1; else hi = mid; }
    if (lo === tails.length) tails.push(seq[i]); else tails[lo] = seq[i];
  }
  return seq.length - tails.length;
}
function zuPerfNavFindScroller(first) {
  var p = first.parentNode;
  while (p) {
    var oy = "";
    try { oy = String(window.getComputedStyle(p).overflowY || ""); } catch (e) { return null; }
    if (oy === "auto" || oy === "scroll") return p;
    p = p.parentNode;
  }
  return null;
}
function zuPerfNavTick(s, t) {
  if (!s.opts.observations.jump) return;
  try {
    var items = document.querySelectorAll(ZU_PERF_NAV_ITEM_SEL);
    var order = [], i;
    for (i = 0; i < items.length; i++) order.push(items[i].getAttribute("data-task-item-key") || "");
    var top = null;
    if (order.length) {
      var first = items[0];
      if (!(s.nav.scroller && s.nav.scroller.isConnected && s.nav.scroller.contains && s.nav.scroller.contains(first))) s.nav.scroller = zuPerfNavFindScroller(first);
      if (s.nav.scroller) { var st = s.nav.scroller.scrollTop; if (typeof st === "number" && isFinite(st)) top = st; }
    } else {
      s.nav.scroller = null;
    }
    var px = null;
    if (top !== null && s.nav.scrollTop !== null) px = Math.abs(top - s.nav.scrollTop);
    if (order.length && s.nav.order && s.nav.order.length) {
      var moved = zuPerfNavDiff(s.nav.order, order);
      if (moved > 0) {
        s.nav.stat.reorder++;
        s.nav.stat.moved += moved;
        s.nav.ring.push({ t: Date.now(), moved: moved, px: px === null ? null : Math.round(px) });
        if (s.nav.ring.length > ZU_PERF_NAV_RING_MAX) s.nav.ring.shift();
        s.nav.fp++;
        zuPerfEvent("nav", { moved: moved, px: px === null ? null : Math.round(px) }, "measured");
      }
    }
    if (px !== null && px >= ZU_PERF_NAV_SCROLL_JUMP_PX) {
      s.nav.stat.scrollJump++;
      if (px > s.nav.stat.maxPx) s.nav.stat.maxPx = Math.round(px);
    }
    s.nav.order = order;
    s.nav.scrollTop = top;
  } catch (e) { }
}

/* ---------- v0.4.6 插件自身回调计时（只读，随观测开）----------
 * 经插件定时器通道调度的回调，单次同步耗时 ≥16ms 记一条 self={count, max, detail:[{t, ms, fn}]}；
 * 不改时机、参数、返回值，异常原样抛出。 */
function zuPerfSelfRecord(fn, t0) {
  try {
    var s = zuPerfS;
    if (!s || !s.opts.observations.internal || (typeof stale === "function" && stale())) return;
    var ms = perfMs() - t0;
    if (!(ms >= ZU_PERF_SELF_MIN_MS)) return;
    var r = Math.round(ms);
    s.self.count++;
    if (r > s.self.max) s.self.max = r;
    var nm = "";
    try { nm = fn && fn.name ? String(fn.name) : ""; } catch (e) { }
    s.self.ring.push({ t: Date.now(), ms: r, fn: zuPerfTrunc(nm, 64) });
    if (s.self.ring.length > ZU_PERF_SELF_RING_MAX) s.self.ring.shift();
    s.self.fp++;
  } catch (e) { }
}
function zuPerfSelfWrap(fn) {
  /* v0.4.6：幂等——同一回调重复包装只记一次，避免计时叠加 */
  if (fn && fn.__zuSelfWrapped) return fn;
  var wrapped = function () {
    var s = zuPerfS;
    if (!s || !s.opts.observations.internal) return fn.apply(this, arguments);
    var t0 = perfMs();
    try { return fn.apply(this, arguments); } finally { zuPerfSelfRecord(fn, t0); }
  };
  /* 函数名沿用原回调：长帧/定时器明细里的名字不因包装而变成包装函数名 */
  try { Object.defineProperty(wrapped, "name", { value: fn && fn.name ? String(fn.name) : "", configurable: true }); } catch (e) { }
  try { Object.defineProperty(wrapped, "__zuSelfWrapped", { value: true, configurable: true }); } catch (e) { }
  return wrapped;
}

/* ---------- v0.4.6 风暴期节流（实验，默认关）----------
 * 数据只来自 LoAF 观察器回调：不新增监听器、定时器、rAF 或 PerformanceObserver。
 * 进入/退出在三个时点评估：压入新时间戳、每次计算通知窗口、每次采集。 */
function zuPerfStormWanted() {
  var s = zuPerfS;
  if (!s || !s.opts.observations.laf) return false;
  /* 风暴期是实验补丁 stormGuard 的一部分：补丁分片缺席（切片沙箱）或开关关时一律不启用 */
  try { if (typeof zuPatchStormWanted === "function") return zuPatchStormWanted() === true; } catch (e) { }
  return false;
}
function zuPerfStormPrune(now) {
  var s = zuPerfS;
  if (!s) return;
  var cut = now - ZU_PERF_STORM_WINDOW_MS, n = 0;
  while (n < s.storm.ring.length && s.storm.ring[n] < cut) n++;
  if (n) s.storm.ring.splice(0, n);
  /* 两侧留缓冲：≥6 帧进入、<3 帧退出，避免在边界上反复切换 */
  if (!s.storm.active) {
    if (s.storm.ring.length >= ZU_PERF_STORM_ENTER) { s.storm.active = true; s.storm.hits++; }
  } else if (s.storm.ring.length < ZU_PERF_STORM_EXIT) {
    s.storm.active = false;
  }
}
function zuPerfStormNote() {
  if (!zuPerfStormWanted()) return;
  var s = zuPerfS;
  s.storm.ring.push(perfMs());
  zuPerfStormPrune(perfMs());
}
function zuPerfStormActive() { var s = zuPerfS; return !!(s && s.storm.active); }

/* 宿主版本（主进程 app.getVersion() 随插件状态推送；读不到为 null，不影响注入） */
function zuPerfHostVersion() {
  try {
    var st = window.__zusagePluginState;
    if (st && typeof st === "object" && typeof st.hostVersion === "string" && st.hostVersion) return zuPerfTrunc(st.hostVersion, 32);
  } catch (e) { }
  return null;
}

function zuPerfOnKeydown(ev) {
  var s = zuPerfS;
  if (!s || !s.opts.observations.input || (typeof stale === "function" && stale())) return;
  if (s.input.pendingAt != null) return;  /* 连按只记第一个（最坏等待） */
  var el = null;
  try { el = ev && ev.target && ev.target.nodeType === 1 ? ev.target : null; } catch (e) { el = null; }
  if (!el) return;
  var hit = null;
  try { hit = el.closest ? el.closest(s.inputSel) : null; } catch (e) { hit = null; }
  if (!hit) return;
  s.input.pendingAt = perfMs();  /* 只记时间戳，从不读 ev.key/value */
  zuPerfRafKick();   /* 输入待结算：恢复帧链结算输入滞后 */
}
function zuPerfOnVisibility() {
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return;
  var t = perfMs();
  s.hidden = !!document.hidden;
  if (s.hidden) {
    s.hiddenAt = t;
    s.rafLast = 0;  /* 后台不算长帧：清基线（P01） */
    return;
  }
  s.visibleAt = t;
  s.refocus.sinceVisibleMs = 0;
  var hiddenMs = null;
  if (s.hiddenAt != null) { hiddenMs = Math.round(t - s.hiddenAt); s.hiddenAt = null; s.refocus.hiddenMs = hiddenMs; }
  zuPerfRefocusHit(t, hiddenMs);
  /* 规则 21：隐藏期间 rAF 链已熄火（隐藏帧不自调度），切回可见在这里重启——模块级单链，全部实例 / 分栏共享，
   * 不占 00 分片的补拍登记表（那里恒为四个模块级单槽）。本监听随 start 挂、stop / dispose 摘，是本模块自己的。
   * 回前台本身是交互信号（refocusWindowAt 在途），kick 的空载判定不会把它拦下 */
  zuPerfRafKick();
}
function zuPerfOnBlur() {
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return;
  s.hadBlur = true;
}
function zuPerfOnFocus() {
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return;
  if (!s.hadBlur) return;  /* 首次 focus（无前置 blur）不算回前台 */
  s.hadBlur = false;
  var t = perfMs(), hiddenMs = null;
  if (s.hiddenAt != null) { hiddenMs = Math.round(t - s.hiddenAt); s.hiddenAt = null; s.refocus.hiddenMs = hiddenMs; }
  zuPerfRefocusHit(t, hiddenMs);
}
function zuPerfRefocusHit(t, hiddenMs) {
  var s = zuPerfS;
  if (!s) return;
  if (s.lastRefocusAt != null && t - s.lastRefocusAt < ZU_PERF_REFOCUS_DEDUPE_MS) { s.lastRefocusAt = t; return; }  /* 双信号 500ms 去重 */
  s.lastRefocusAt = t;
  s.refocus.flushes++;
  s.refocusWindowAt = t;
  if (hiddenMs != null) zuPerfEvent("refocus", { hiddenMs: hiddenMs }, "measured");
}
function zuPerfOnPagehide() {
  if (zuPerfS) zuPerfStop();  /* 页面卸载：撤全部句柄（对齐上游 onPageUnload；SPA 换页不走这里，由 stale() 兜底） */
}

/* ---------- rAF 链（单链独占，rafGen 防双链；帧窗 = 真实 30s）---------- */
/* 帧统计的消费面（perf-observe.md（git 历史） §B 空载退避；2026-12-04 收窄）：顶栏 performance 指标、Tooltip
 *（含其详情/设置入口）、⚙ 设置面板。补丁不再是消费方——全部补丁吃 LoAF/longtask 事件与自有插桩
 *（PerformanceObserver 回调 / zuPerfMark），没有一个读帧环或逐帧序列，把「任一补丁开」当消费方会让
 * 补丁用户在静止期白跑 60Hz 帧链（真机 profile 0.57–0.69%）。配置读不到 metrics 键（切片沙箱 / 未升级
 * 配置）按有人消费处理，不因读不到而停摆。 */
function zuPerfFramesWanted(s) {
  if (!s.opts.observations.frame) return false;
  var t = perfMs();
  if (t - s.wantQAt < ZU_PERF_WANT_Q_MS) return s.wantQV;   /* 同拍多次 kick 只付一次探测 */
  var v = false;
  var cfg = (typeof zuRcCfg === "function") ? zuRcCfg() : null;
  if (!cfg || typeof cfg !== "object" || !cfg.metrics || typeof cfg.metrics !== "object") v = true;   /* 配置读不到（切片沙箱）：按有人消费处理 */
  else if (cfg.metrics.performance) v = true;
  else if (typeof zuRcTipIsOpen === "function" && zuRcTipIsOpen()) v = true;
  else {
    try { if (document.querySelector(".zusage-panel.zu-settings.open")) v = true; } catch (e) { }
  }
  s.wantQAt = t; s.wantQV = v;
  return v;
}
/* 空载判定（只读在内存信号）：5s 内无滚动 / 提交 / 切换、无待结算输入、无面板与回前台帧窗在途，
 * 且帧统计无人消费。真在途的帧窗（paneWindowAt / refocusWindowAt / switchActive）说明刚发生过交互。 */
function zuPerfRafIdle(s) {
  var t = perfMs();
  if (s.input.pendingAt != null) return false;
  if (s.lastScrollAt != null && t - s.lastScrollAt < ZU_PERF_RAF_IDLE_MS) return false;
  if (s.lastCommitAt != null && t - s.lastCommitAt < ZU_PERF_RAF_IDLE_MS) return false;
  if (s.lastSwitchAt != null && t - s.lastSwitchAt < ZU_PERF_RAF_IDLE_MS) return false;
  if (s.refocusWindowAt != null || s.paneWindowAt != null || s.switchActive) return false;
  return !s.rafWanted;
}
/* 交互 / 可见 / store 通知 / 采集拍兜底的统一恢复口：刷新消费面缓存，退避条件不成立才重排链 */
function zuPerfRafKick() {
  var s = zuPerfS;
  if (!s || zuPerfRafHandle || zuPerfDocHidden()) return;
  if (typeof stale === "function" && stale()) return;
  s.rafWanted = zuPerfFramesWanted(s);
  if (!zuPerfRafIdle(s)) zuPerfRafSchedule();
}
/* store 通知（帧到达 / 本地样本）：Tooltip 打开 → sysmonWantRecalc → 主进程补帧 → 这里恢复帧链。
 * 链在跑时第一行即返回，通知路径只多一次句柄判断。 */
function zuPerfOnStoreNotify() {
  if (!zuPerfRafHandle) zuPerfRafKick();
}
/* 排帧回调预分配槽池（2026-12-04 空载治理）：requestAnimationFrame 的入参恒是池内 4 个稳定闭包之一，
 * 排帧路径零每帧对象分配；每个槽记自己排帧时的代际与句柄，被 stop 取消的旧槽回调迟到时两项比对失配
 * 自灭、不动新链句柄（语义与旧「闭包捕获 id 比对」一致）。stop/start 轮换槽位，4 槽覆盖任意重启序列。 */
var ZU_PERF_RAF_SLOTS = 4;
var zuPerfRafSlotFns = null, zuPerfRafSlotGen = null, zuPerfRafSlotId = null, zuPerfRafSlotIdx = 0;
function zuPerfRafFireFor(slot) {
  return function () {
    if (zuPerfRafSlotGen[slot] !== zuPerfRafGen || zuPerfRafSlotId[slot] !== zuPerfRafHandle) return;   /* 旧代 / 被取消的迟到回调自灭 */
    zuPerfRafSlotId[slot] = 0;
    zuPerfRafHandle = 0;
    if (!zuPerfS) return;
    try { zuPerfRafTick(); } catch (e) {
      zuPerfBumpErr(e);
      /* 异常后续帧（AGENTS.md §4）：tick 半途抛错时尾部的 zuPerfRafSchedule 没执行，这里补排——
       * 否则帧 / 输入滞后 / 滚动持有整条采样链静默死亡，而快照仍报 started:true。熔断或 stop 后 zuPerfS 为空，自然不续 */
      if (zuPerfRafSlotGen[slot] === zuPerfRafGen && zuPerfS) zuPerfRafSchedule();
    }
  };
}
function zuPerfRafSlotsInit() {
  if (zuPerfRafSlotFns) return;
  zuPerfRafSlotFns = []; zuPerfRafSlotGen = []; zuPerfRafSlotId = [];
  for (var i = 0; i < ZU_PERF_RAF_SLOTS; i++) { zuPerfRafSlotFns.push(zuPerfRafFireFor(i)); zuPerfRafSlotGen.push(-1); zuPerfRafSlotId.push(0); }
}
function zuPerfRafSchedule() {
  if (zuPerfRafHandle) return;   /* 单链独占：已挂帧不叠第二条。排帧点现有四处（start 收尾、帧尾、切回可见、采集拍兜底），
                                 * start 的首拍是同步跑的——兜底与收尾曾在此各排一帧排成双链（2026-11-30），在此合流 */
  zuPerfRafSlotsInit();
  var slot = zuPerfRafSlotIdx;
  zuPerfRafSlotIdx = (zuPerfRafSlotIdx + 1) % ZU_PERF_RAF_SLOTS;
  zuPerfRafSlotGen[slot] = zuPerfRafGen;
  try {
    var id = requestAnimationFrame(zuPerfRafSlotFns[slot]);
    zuPerfRafSlotId[slot] = id;
    zuPerfRafHandle = id;
  } catch (e) { zuPerfBumpErr(e); }
}
function zuPerfRafTick() {
  var s = zuPerfS;
  if (!s) return;
  if (typeof stale === "function" && stale()) return;  /* 代际过期：链自灭 */
  /* 隐藏帧：早退且不再自调度（规则 21，与 track 同款——后台不排帧）；切回可见由 zuPerfOnVisibility 重启，
   * visibilitychange 丢失时由采集拍兜底自愈 */
  if (zuPerfDocHidden()) { s.hidden = true; s.rafLast = 0; return; }
  /* 空载退避：不采帧也不再自续；rafLast 清零防退避时长冒充长帧。
   * 交互 / 可见 / store 通知 / 采集拍兜底经 zuPerfRafKick 复查后恢复 */
  if (zuPerfRafIdle(s)) { s.rafLast = 0; return; }
  var t = perfMs();
  if (s.rafLast > 0) {
    var ms = t - s.rafLast;
    if (ms > 0 && ms < ZU_PERF_COMMIT_MAX_IV) {
      zuPerfFramePush(s, t, ms);
      if (ms > s.frameAllMax) s.frameAllMax = ms;
      if (ms >= 300) zuPerfEvent("frame", { ms: zuPerfRound(ms) }, "measured");  /* 停顿证据（≥300 = 刚卡过档） */
      if (s.opts.observations.scroll && s.lastScrollAt != null && t - s.lastScrollAt <= ZU_PERF_SCROLL_HOLD_MS) {
        zuPerfRingPush(s.scroll.ring, { t: t, ms: ms });
      }
      if (s.opts.observations.pane && s.paneWindowAt != null) {
        if (t - s.paneWindowAt <= ZU_PERF_PANE_WINDOW_MS) {
          zuPerfRingPush(s.pane.ring, { t: t, ms: ms });
          if (t - s.paneWindowAt <= ZU_PERF_PANE_GUARD_MS) s.pane.guardHits++;
        } else { s.paneWindowAt = null; }
      }
      if (s.opts.observations.session || s.opts.observations.switch) {
        for (var sid in s.buckets) {
          var b = s.buckets[sid];
          if (b.hasScroll && t - b.hasScroll <= ZU_PERF_SCROLL_HOLD_MS) zuPerfRingPush(b.scrollRing, { t: t, ms: ms });
        }
      }
      if (s.refocusWindowAt != null) {
        if (t - s.refocusWindowAt <= ZU_PERF_REFOCUS_WINDOW_MS) {
          zuPerfRingPush(s.refocus.ring, { t: t, ms: ms });
          s.refocus.guardHits++;
        } else { s.refocusWindowAt = null; }
      }
      if (s.opts.observations.switch && s.switchActive) {
        var rec = s.switchActive;
        if (t - rec.mt <= ZU_PERF_SWITCH_TAIL_MS) {
          if (t - rec.mt <= ZU_PERF_SWITCH_WINDOW_MS && rec.f2.length < ZU_PERF_SWITCH_F2_MAX) rec.f2.push(ms);
          else if (t - rec.mt > ZU_PERF_SWITCH_WINDOW_MS && !rec.settled) { rec.settled = 1; s.switchFp++; }  /* 内容变化：指纹前进 */
        } else { s.switchActive = null; }
      }
    }
  }
  s.rafLast = t;
  if (s.opts.observations.input && s.input.pendingAt != null) {
    var lag = Math.round(t - s.input.pendingAt);
    s.input.pendingAt = null;
    if (lag >= 0 && lag < ZU_PERF_INPUT_MAX_LAG_MS) {
      zuPerfRingPush(s.input.ring, { t: t, ms: lag });
      zuPerfEvent("input", { ms: lag }, "measured");
    }
  }
  if (s.opts.observations.pane && typeof ResizeObserver !== "function") zuPerfPaneSample(t);   /* RO 在场时宽度走 RO 回调，帧内不再轮询 rect */
  /* 帧尾：仍不空载才续链（消费面缓存由采集拍 / kick 路径刷新，这里只读在内存交互信号） */
  if (!zuPerfRafIdle(s)) zuPerfRafSchedule();
  else s.rafLast = 0;
}

/* ---------- 侧栏 / 面板观测（宽度差分 + data-state；选择器失配 detected:false）----------
 * 2026-12-04 空载治理：宽度采样由 ResizeObserver 驱动（此前每 250ms 轮询 getBoundingClientRect，
 * 真机 profile 0.43–0.57% 强制布局）。RO 在场时 rAF 帧与采集拍都不再读 rect；宿主无 RO（切片沙箱 /
 * 旧内核）回退原轮询。不新增全局 resize 监听。 */
function zuPerfPaneEnsureRO(s) {  /* 侧栏元素变化时重挂 RO；RO 缺席/未开启观测为 no-op */
  if (typeof ResizeObserver !== "function") return;
  if (!s.sidebarEl || s.sidebarEl.isConnected === false) {   /* 元素被宿主换掉（isConnected=false）→ 重查选择器 */
    try { s.sidebarEl = document.querySelector('aside[data-testid="sidebar"]'); } catch (e) { s.sidebarEl = null; }
  }
  if (s.paneROEl === s.sidebarEl) return;
  if (!s.paneRO) {
    try { s.paneRO = new ResizeObserver(function (entries) { zuPerfPaneOnRO(s, entries); }); } catch (e) { s.paneRO = null; return; }
  }
  if (s.paneROEl) { try { s.paneRO.unobserve(s.paneROEl); } catch (e0) { } s.paneROEl = null; }
  if (s.sidebarEl) {
    try { s.paneRO.observe(s.sidebarEl); s.paneROEl = s.sidebarEl; } catch (e1) { s.paneROEl = null; }
  }
}
function zuPerfPaneOnRO(s, entries) {  /* RO 回调（布局干净时机送达）：border-box 宽与 gBCR().width 同口径；只读样本，不挂定时器 */
  if (!s || !s.opts || !s.opts.observations.pane) return;
  var w = null;
  try {
    var en = entries && entries.length ? entries[entries.length - 1] : null;
    if (en && en.borderBoxSize && en.borderBoxSize.length && typeof en.borderBoxSize[0].inlineSize === "number") {
      w = en.borderBoxSize[0].inlineSize;
    } else if (s.sidebarEl && s.sidebarEl.isConnected !== false) {
      w = s.sidebarEl.getBoundingClientRect().width;
    }
  } catch (e) { w = null; }
  zuPerfPaneApplyWidth(s, w, perfMs());
}
function zuPerfPaneApplyWidth(s, w, t) {  /* 宽度差分：>2px 且过 150ms 去重记一次开合 + 800ms 帧窗（语义与轮询期一致） */
  if (typeof w === "number" && isFinite(w) && w > 0) {
    s.pane.detected = 1;
    s.pane.panelPx = Math.round(w);
    if (s.paneLastW != null && Math.abs(w - s.paneLastW) > 2 && t - s.paneDedupeAt >= ZU_PERF_PANE_DEDUPE_MS) {
      s.paneDedupeAt = t;
      s.pane.switches++;
      s.paneWindowAt = t;
      s.pane.open = w > s.paneLastW ? 1 : 0;
      zuPerfEvent("pane", { open: s.pane.open, w: Math.round(w) }, "measured");
    }
    s.paneLastW = w;
  } else {
    s.pane.detected = 0;
    s.paneLastW = null;
    s.pane.panelPx = null;
  }
}
function zuPerfPaneButtons(s) {  /* 面板开合：按钮 data-state；元素缓存（isConnected 失效才重查），getAttribute 不触发布局 */
  var st = null;
  try {
    var bt = s.paneBtnT, bp = s.paneBtnB;
    if (!bt || bt.isConnected === false) { try { bt = document.querySelector('[data-testid="terminal-toggle"]'); } catch (e0) { bt = null; } s.paneBtnT = bt; }
    if (!bp || bp.isConnected === false) { try { bp = document.querySelector('[data-testid="side-pane-toggle"]'); } catch (e1) { bp = null; } s.paneBtnB = bp; }
    var v1 = bt ? bt.getAttribute("data-state") : null;
    var v2 = bp ? bp.getAttribute("data-state") : null;
    if (v1 === "open" || v2 === "open") st = 1;
    else if (v1 === "closed" || v2 === "closed") st = 0;
  } catch (e) { st = null; }
  s.pane.panelOpen = st;
}
function zuPerfPaneSample(t) {  /* RO 缺席时的回退：250ms 轮询宽度；RO 在场时只重挂 RO + 读按钮属性 */
  var s = zuPerfS;
  if (!s || !s.opts.observations.pane) return;
  if (typeof ResizeObserver === "function") {
    zuPerfPaneEnsureRO(s);
    zuPerfPaneButtons(s);
    return;
  }
  if (s.paneNextAt && t < s.paneNextAt) return;
  s.paneNextAt = t + ZU_PERF_PANE_SAMPLE_MS;
  if (!s.sidebarEl || s.sidebarEl.isConnected === false) {
    try { s.sidebarEl = document.querySelector('aside[data-testid="sidebar"]'); } catch (e) { s.sidebarEl = null; }
  }
  var w = null;
  try { w = s.sidebarEl ? s.sidebarEl.getBoundingClientRect().width : null; } catch (e) { w = null; }
  zuPerfPaneApplyWidth(s, w, t);
  zuPerfPaneButtons(s);
}

/* ---------- 提交速率 / 会话切换（MutationObserver 只盯 pane 根 data-projection-seq）---------- */
function zuPerfMoWanted() {
  var s = zuPerfS;
  return !!(s && (s.opts.observations.frame || s.opts.observations.switch || s.opts.observations.session));
}
function zuPerfAttachMo() {
  var s = zuPerfS;
  if (!s || !zuPerfMoWanted() || typeof MutationObserver !== "function") return;
  if (!s.mo) {
    try { s.mo = new MutationObserver(zuPerfOnMo); } catch (e) { s.mo = null; return; }
  }
  zuPerfSyncMoTargets();
}
function zuPerfSyncMoTargets() {
  var s = zuPerfS;
  if (!s) return;
  if (!zuPerfMoWanted() || !s.mo) { if (s.mo) { try { s.mo.disconnect(); } catch (e) { } } s.moKey = null; return; }
  var roots = zuPerfPaneRoots(), key = "", i;
  for (i = 0; i < roots.length; i++) { key += zuPerfPaneKeyOf(roots[i]) + "|"; }
  if (key === s.moKey) return;
  s.moKey = key;
  try { s.mo.disconnect(); } catch (e) { }
  for (i = 0; i < roots.length; i++) {
    try { s.mo.observe(roots[i], { attributes: true, attributeFilter: ["data-projection-seq", "data-session-id"] }); } catch (e) { }
  }
}
function zuPerfOnMo(muts) {
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return;
  try {
    var t = perfMs();
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (!m || m.type !== "attributes") continue;
      var isSeq = m.attributeName === "data-projection-seq";
      if (!isSeq && m.attributeName !== "data-session-id") continue;
      var el = m.target;
      var sid = null, seq = null;
      try { sid = el.getAttribute("data-session-id"); seq = el.getAttribute("data-projection-seq"); } catch (e) { }
      zuPerfSidCheck(el, sid, t);          /* sid 检查先于 seq（phase0/05 §1.1）；sid 原地切换不依赖 seq 同批变更 */
      if (isSeq && s.opts.observations.frame) zuPerfCommitHit(sid, seq, t);
    }
    zuPerfRafKick();   /* 投影提交 / sid 变化 = 交互信号：恢复帧链（同值重写不算提交，kick 的空载判定会拦下） */
  } catch (e) { zuPerfBumpErr(e); }
}
function zuPerfCommitHit(sid, seq, t) {
  var s = zuPerfS;
  if (!s) return;
  var key = sid || "?";
  var pc = s.paneSeq[key] || (s.paneSeq[key] = { seq: null, primed: false, lastAt: null });
  if (seq === pc.seq) return;  /* 同值不计 */
  pc.seq = seq;
  if (sid) {
    /* 会话桶归属先于间隔口径：真实提交即活跃（LRU 只按真实提交/滚动更新） */
    if (s.buckets[sid]) { s.buckets[sid].lastActive = t; s.buckets[sid].commits++; }
    else if (s.opts.observations.session) {
      zuPerfAdmitBucket(sid, t);  /* 活跃路径建桶：满 5 走 LRU 淘汰 */
      if (s.buckets[sid]) s.buckets[sid].commits++;
    }
  }
  if (s.hidden) { pc.primed = true; pc.lastAt = t; return; }   /* 暂停期只推进基线 */
  if (!pc.primed) { pc.primed = true; pc.lastAt = t; return; } /* 首变（primed）不算间隔 */
  if (pc.lastAt != null) {
    var iv = t - pc.lastAt;
    if (iv > 0 && iv < ZU_PERF_COMMIT_MAX_IV) {
      zuPerfRingPush(s.commitRing, { t: t, ms: iv });
      s.commitCount++;
    }
  }
  pc.lastAt = t;
  s.lastCommitAt = t;  /* LoAF 上下文 commit 信号 */
}
function zuPerfSidCheck(el, sid, t) {
  var s = zuPerfS;
  if (!s || !s.opts.observations.switch || sid == null) return;
  var key = zuPerfPaneKeyOf(el);
  var prev = s.paneSid[key];
  if (prev === sid) return;
  s.paneSid[key] = sid;
  if (prev == null) return;  /* 首次发现不算切换 */
  if (t - s.switchDedupeAt < ZU_PERF_SWITCH_DEDUPE_MS && s.switchRecs.length) {
    var last = s.switchRecs[s.switchRecs.length - 1];
    if (last && last.from === sid) { s.switchRecs.pop(); s.switchActive = s.switchRecs.length ? s.switchRecs[s.switchRecs.length - 1] : null; s.switchFp++; s.switchDedupeAt = t; return; }  /* A→B→A 往返合并：活动记录跟着退回，尾随窗计数不落空 */
    last.to = sid;
    last.mt = t;
    s.switchFp++;
    s.switchDedupeAt = t;
    return;
  }
  s.switchDedupeAt = t;
  if (s.switchActive && t - s.switchActive.mt <= ZU_PERF_SWITCH_WINDOW_MS) { s.switchActive.settledEarly = 1; s.switchFp++; }
  var b = s.buckets[prev];
  s.switchRecs.push({
    t: Date.now(), mt: t, from: prev, to: sid,
    domBefore: b ? b.dom : null, turnsBefore: b ? b.turns : null,  /* 冻结走缓存，绝不扫 DOM */
    f2: [], lafN30s: 0, lafMs30s: 0, loN30s: 0, loRows30s: null,
    settled: 0, settledEarly: 0
  });
  if (s.switchRecs.length > ZU_PERF_SWITCH_RING_MAX) s.switchRecs.shift();
  s.switchFp++;
  s.switchActive = s.switchRecs[s.switchRecs.length - 1];
  s.lastSwitchAt = t;
  s.frameAllMax = 0;  /* attach/切会话以来 max 单列（切会话重置） */
  zuPerfEvent("switch", { fromH: zuPerfHashNum(prev) }, "measured", null, sid, zuPerfPaneKeyOf(el));
}

/* ---------- 多会话桶（有界 5 桶 LRU）---------- */
function zuPerfAdmitBucket(sid, t) {
  var s = zuPerfS;
  if (!s || !sid || sid === "draft") return;  /* 占位不占名额 */
  if (s.buckets[sid]) return;
  if (s.bucketCount >= ZU_PERF_SESSION_MAX) {
    var victim = null;
    for (var k in s.buckets) {
      var b = s.buckets[k];
      if (!victim || b.lastActive < victim.lastActive ||
        (b.lastActive === victim.lastActive && (b.firstSeenAt < victim.firstSeenAt ||
          (b.firstSeenAt === victim.firstSeenAt && k < victim.sid)))) { victim = b; }
    }
    if (victim) { delete s.buckets[victim.sid]; s.bucketCount--; }
  }
  s.buckets[sid] = {
    sid: sid, firstSeenAt: t, lastActive: t, commits: 0, bornAt: t,
    visible: 0, dom: null, turns: null, hasScroll: null,
    scrollRing: zuPerfRingNew(ZU_PERF_BUCKET_RING_MAX)
  };
  s.bucketCount++;
}
function zuPerfSyncSessions() {
  var s = zuPerfS;
  if (!s || !s.opts.observations.session) return;
  var roots = zuPerfPaneRoots(), t = perfMs(), i;
  for (i = 0; i < roots.length; i++) {
    var el = roots[i], sid = null;
    try { sid = el.getAttribute("data-session-id"); } catch (e) { sid = null; }
    if (!sid || sid === "draft") continue;
    var pk = zuPerfPaneKeyOf(el);
    if (!(pk in s.paneSid)) s.paneSid[pk] = sid;  /* 发现即建立切换基线（首个 MO 变更才算切换） */
    if (!s.buckets[sid]) {
      /* 发现路径（admit=false）：满 5 不建桶不淘汰，防抖动 */
      if (s.bucketCount < ZU_PERF_SESSION_MAX) {
        zuPerfAdmitBucket(sid, t);
        if (s.buckets[sid]) s.buckets[sid].lastActive = t;  /* 发现不算活跃：压回 bornAt */
      }
    }
    if (s.buckets[sid]) s.buckets[sid].visible = zuPerfElVisible(el) ? 1 : 0;
  }
}

/* ---------- PerformanceObserver（单实例两次 observe；延迟首挂 + try/catch 判支持）---------- */
function zuPerfArmObserver() {
  var s = zuPerfS;
  if (!s || typeof PerformanceObserver !== "function") return;
  if (s.obsTimer) { try { clearTimeout(s.obsTimer); } catch (e) { } }
  s.obsTimer = setTimeout(function () {
    var st = zuPerfS;
    if (!st || (typeof stale === "function" && stale())) return;
    st.obsTimer = 0;
    try {
      var obs = new PerformanceObserver(function (list) { zuPerfOnPerfEntries(list); });
      var ok = false;
      try { obs.observe({ type: "longtask", buffered: false }); ok = true; st.ltSupported = 1; } catch (e) { }
      try { obs.observe({ type: "long-animation-frame", buffered: false }); ok = true; st.lafSupported = 1; } catch (e) { }
      if (ok) st.perfObs = obs;
    } catch (e) { zuPerfBumpErr(e); }
  }, 0);
}
function zuPerfOnPerfEntries(list) {
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return;
  var entries = [];
  try { entries = list.getEntries() || []; } catch (e) { return; }
  for (var i = 0; i < entries.length; i++) {
    try { zuPerfOnPerfEntry(entries[i]); } catch (e) { zuPerfBumpErr(e); }
  }
}
function zuPerfOnPerfEntry(en) {
  var s = zuPerfS;
  if (!s || !en) return;
  var type = en.entryType;
  var ms = Number(en.duration);
  if (!isFinite(ms) || ms < 0) return;
  if (type === "longtask") {
    if (!s.opts.observations.longtask) return;
    s.lt.count++;
    if (ms > s.lt.max) s.lt.max = ms;
    s.lt.totalMs += ms;
    s.ltAll.count++;   /* 自挂载以来累计（2026-12-04）：不随采集拍清零 */
    if (ms > s.ltAll.max) s.ltAll.max = ms;
    s.ltAll.totalMs += ms;
    /* v728：起点随事件下发（performance.now 口径取整；缺 startTime 记 null 不猜）——诊断时间线据此把落在
     * 同一长帧区间内的长任务并入该帧（同一次停顿不重复上报）。统计计数口径不变。 */
    var ltSt = Number(en.startTime);
    zuPerfEvent("longtask", { ms: zuPerfRound(ms), st: isFinite(ltSt) ? Math.round(ltSt) : null }, "measured");
    return;
  }
  if (type !== "long-animation-frame") return;
  if (!s.opts.observations.laf) return;
  var st = Number(en.startTime), stReal = isFinite(st);   /* stReal：起点是实测值（可随事件下发）还是下面的兜底猜测 */
  if (!stReal) st = perfMs() - ms;  /* 个别探针/旧实现缺 startTime：按「刚结束」处理 */
  var en2 = st + ms;
  s.laf.count++;
  if (ms > s.laf.max) s.laf.max = ms;
  s.lafAll.count++;
  if (ms > s.lafAll.max) s.lafAll.max = ms;
  /* styleMs = 所有脚本 forcedStyleAndLayoutDuration 求和（帧级对象无此字段） */
  var scriptsRaw = en.scripts || [], styleMs = 0, i, sc;
  for (i = 0; i < scriptsRaw.length; i++) {
    sc = scriptsRaw[i] || {};
    var fsm = Number(sc.forcedStyleAndLayoutDuration);
    if (isFinite(fsm)) styleMs += fsm;
  }
  var src = "other", lag = null, since = { notify: null, flush: null, scroll: null, commit: null };
  if (s.opts.observations.lafCtx) {
    since.notify = zuPerfLagOf(s.lastNotifyAt, st, en2);
    since.flush = zuPerfLagOf(s.lastFlushAt, st, en2);
    since.scroll = zuPerfLagOf(s.lastScrollAt, st, en2);
    since.commit = zuPerfLagOf(s.lastCommitAt, st, en2);
    var best = zuPerfLafCtxOf(st, en2);
    src = best ? best.src : "other";
    lag = best ? best.lag : null;
    s.lafCtxCounts[src] = (s.lafCtxCounts[src] || 0) + 1;
  }
  var fnName = null, invType = null;   /* 最贵脚本函数名/触发类型：明细级才有（≥100ms），事件 ctx 一并携带（2026-12-04，持久日志归因用） */
  if (ms >= ZU_PERF_LAF_MIN_DETAIL_MS) {
    var scripts = [], top = null;
    for (i = 0; i < scriptsRaw.length; i++) {
      sc = scriptsRaw[i] || {};
      var d = Number(sc.duration);
      if (!top || (isFinite(d) ? d : 0) > (Number(top.duration) || 0)) top = sc;
      scripts.push({ n: zuPerfBaseName(sc.name), ms: isFinite(d) ? zuPerfRound(d) : 0, inv: zuPerfTrunc(sc.invoker, 120) });
    }
    scripts.sort(function (a, b) { return b.ms - a.ms; });
    scripts = scripts.slice(0, 5);
    /* v0.4.6：最贵脚本的函数名/触发类型；来源为空时靠它们区分 zusage、宿主片段与本插件 */
    fnName = (top && top.sourceFunctionName != null) ? zuPerfTrunc(top.sourceFunctionName, 64) : null;
    invType = (top && top.invokerType != null) ? zuPerfTrunc(top.invokerType, 24) : null;
    /* v0.4.6：帧起点→样式/布局开始、样式/布局开始→帧结束；缺失/≤0/晚于帧结束时两段为 null（不猜） */
    var preMs = null, renderMs = null;
    var sls = Number(en.styleAndLayoutStart);
    if (isFinite(sls) && sls > 0 && sls <= st + ms + 1) { preMs = Math.max(0, Math.round(sls - st)); renderMs = Math.max(0, Math.round(st + ms - sls)); }
    s.laf.detail.items.push({
      t: Date.now(), ms: zuPerfRound(ms), styleMs: zuPerfRound(styleMs),
      src: src, lag: lag, sinceNotify: since.notify, sinceFlush: since.flush,
      sinceScroll: since.scroll, sinceCommit: since.commit, scripts: scripts,
      fn: fnName, type: invType, preMs: preMs, renderMs: renderMs
    });
    if (s.laf.detail.items.length > ZU_PERF_LAF_DETAIL_MAX) s.laf.detail.items.shift();
    s.laf.detail.fp++;
    if (zuPerfStormWanted()) zuPerfStormNote();   /* v0.4.6：风暴期节流只吃 ≥100ms 的 LoAF 长帧 */
  }
  if (s.opts.observations.switch && s.switchActive && Date.now() - s.switchActive.t <= ZU_PERF_SWITCH_TAIL_MS) {
    s.switchActive.lafN30s++;
    s.switchActive.lafMs30s += ms;  /* 30s 长帧 live 累加 */
  }
  /* 事件 ctx：归因信号 + lag 恒在；fn/type 只在明细级长帧（≥100ms）且有值时加（2026-12-04，持久日志归因用） */
  var lafCtx = { src: src, lag: lag == null ? -1 : lag };
  if (fnName) lafCtx.fn = fnName;
  if (invType) lafCtx.type = invType;
  zuPerfEvent("laf", { ms: zuPerfRound(ms), styleMs: zuPerfRound(styleMs), scripts: scriptsRaw.length, st: stReal ? Math.round(st) : null }, "measured", lafCtx);   /* 猜出来的起点不下发（null = 不参与「长任务并入长帧」判定） */
}
function zuPerfBaseName(u) {  /* 脚本只留 basename：去 query/hash，data:/blob: 返回空，认反斜杠，硬截 64 */
  if (typeof u !== "string" || !u) return "";
  if (u.indexOf("data:") === 0 || u.indexOf("blob:") === 0) return "";
  var s = u.split("#")[0].split("?")[0];
  var i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\")) + 1;
  s = s.slice(i);
  return s.length > 64 ? s.slice(0, 64) : s;
}
function zuPerfBumpErr(e) {
  var s = zuPerfS;
  if (!s) return;
  s.err++;
  try { if (FATAL.perf) { FATAL.perf.err = s.err; } } catch (e2) { }
  if (s.err >= ZU_PERF_ERR_LIMIT) zuPerfStop();  /* 错误熔断自停，绝不半死运行 */
}

/* ---------- 插件自身任务插桩（墙钟 ≠ CPU；timer 归另一路的包装）---------- */
function zuPerfMark(name, ms) {  /* 永不抛 */
  try {
    if (typeof name !== "string" || !name) return;
    var v = Number(ms);
    if (!isFinite(v) || v < 0) return;
    if (name === "flush") {  /* 插桩复用为 LoAF 上下文 flush 信号（turn-stats flush 合并批尾部） */
      var s0 = zuPerfS;
      if (s0) s0.lastFlushAt = perfMs();
    }
    var s = zuPerfS;
    if (!s || !s.opts.observations.internal) return;
    var tk = s.tasks[name] || (s.tasks[name] = { count: 0, totalMs: 0, max: 0, ring: zuPerfRingNew(ZU_PERF_TASK_RING_MAX) });
    tk.count++;
    tk.totalMs += v;
    if (v > tk.max) tk.max = v;
    zuPerfRingPush(tk.ring, { t: perfMs(), ms: v });
    if (v >= 8) zuPerfEvent("task", { ms: zuPerfR1(v) }, "measured", { name: name });  /* name ∈ 固定插桩名单 = 枚举 */
  } catch (e) { }
}
function zuPerfTimerRecord(rec) {  /* 补丁模块 T1 定时器归因：rec = { t, mt, ms, interval, name, loc }（冻结接口 §B.5，发送侧 05-perf-patches.js）；只存最近 10 条；字符串再截断一道（隐私守卫） */
  try {
    var s = zuPerfS;
    if (!s || !s.opts.observations.timer || !rec || typeof rec !== "object") return;
    var ms = Number(rec.ms);
    if (!isFinite(ms) || ms < 0) return;
    var iv = Number(rec.interval);
    var delay = (isFinite(iv) && iv >= 0) ? Math.round(iv) : null;  /* interval 缺失/非有限数 = 未知，不落 0 假值 */
    var src = zuPerfTrunc(rec.name, 80) || "anonymous";
    var invoker = zuPerfTrunc(rec.loc, 120);
    var kind = rec.kind === "interval" ? "interval" : "timeout";
    s.timer.detail.items.push({
      t: typeof rec.t === "number" ? rec.t : Date.now(),
      ms: zuPerfR1(ms),
      delay: delay,
      kind: kind,
      src: src,
      invoker: invoker
    });
    if (s.timer.detail.items.length > ZU_PERF_TIMER_DETAIL_MAX) s.timer.detail.items.shift();
    s.timer.detail.fp++;
    s.timer.count++;
    if (ms > s.timer.max) s.timer.max = ms;
    zuPerfEvent("timer", { ms: zuPerfR1(ms), delay: delay, kind: kind }, "measured", { src: src, invoker: invoker });
  } catch (e) { }
}
function zuPerfTimerSnapshotOut() {  /* T1 快照：观测关/未启用 → null；启用时经补丁分片探针取 installed/lost（探针缺席 = 从未装上，supported:false，不与 lost 混列） */
  var s = zuPerfS;
  if (!s || !s.opts.observations.timer) return null;
  var probe = null;
  try { if (typeof zuPatchTimerProbeState === "function") probe = zuPatchTimerProbeState(); } catch (e) { probe = null; }
  return {
    supported: !!(probe && typeof probe === "object" && probe.installed),
    lost: !!(probe && typeof probe === "object" && probe.lost),
    epoch: s.timer.epoch,
    count: s.timer.count,
    max: zuPerfR1(s.timer.max),
    detail: zuPerfDetailOut(s.timer.detail, "timer")
  };
}

/* ---------- 宿主契约探测（找不到选择器 → detected:false / supported:false，不猜、不显 0）---------- */
function zuPerfProbeHost() {
  var s = zuPerfS;
  if (!s) return;
  var o = s.opts.observations;
  if (o.scroll || o.older || o.anchor || o.jump) {
    var el = null;
    try { el = document.querySelector('[data-testid="v4-timeline"]'); } catch (e) { el = null; }
    if (!el) { try { el = document.querySelector('[data-v4-timeline-scroll="true"]'); } catch (e) { el = null; } }
    s.scrollEl = el || null;
    s.scroll.detected = el ? 1 : 0;
  }
  if (o.input) {
    var sel = null;
    try { sel = document.querySelector(".chat-composer-input-surface") ? ".chat-composer-input-surface" : null; } catch (e) { sel = null; }
    if (!sel) { try { sel = document.querySelector('[data-testid="v4-composer"]') ? '[data-testid="v4-composer"]' : null; } catch (e) { sel = null; } }
    s.inputSel = sel;
    s.input.supported = sel ? 1 : 0;
  }
  zuPerfKeydownGate();
}
function zuPerfKeydownGate() {  /* 输入选择器失配 → 不挂 keydown（「输入延迟不可用」） */
  var s = zuPerfS;
  if (!s) return;
  var want = !!(s.opts.observations.input && s.input.supported && s.inputSel);
  if (want === s.keyAttached) return;
  if (want) zuPerfAddListener(document, "keydown", zuPerfOnKeydown, true);
  else {
    try { document.removeEventListener("keydown", zuPerfOnKeydown, true); } catch (e) { }
    for (var i = s.listeners.length - 1; i >= 0; i--) {
      if (s.listeners[i].type === "keydown") s.listeners.splice(i, 1);
    }
  }
  s.keyAttached = want;
}
function zuPerfCountTurns() {  /* 回合计数：无时间线 → null；有行但无回合标记 → null（不伪造 0） */
  try {
    var tl = document.querySelector('[data-testid="v4-timeline"]') || document.querySelector('[data-v4-timeline-scroll="true"]');
    if (!tl) return null;
    var a = document.querySelectorAll('[data-v4-turn-unit="true"]').length;
    if (a) return a;
    var b = document.querySelectorAll('[data-row-kind="turnHeader"]').length;
    if (b) return b;
    return document.querySelectorAll("[data-row-id]").length ? null : 0;
  } catch (e) { return null; }
}

/* ---------- 补页差分（桥未转发 loadOlder：不包装 store 方法，只读时间线 DOM）----------
 * 宿主时间线是视口虚拟列表（@tanstack/react-virtual，只渲染视口附近的行）：DOM 里的首行跟着滚动走，不是已加载窗口的第一行，
 * 所以「首行 id 变化 / 变小」本身证明不了补页——向上滚动同样会让首行 id 变小（2026-11-29 真机：scrollTop 44511 时渲染出的首行
 * 在 34804px 处）。一次补页要三件事同时成立，缺一不记：
 *   ① 渲染出的行里出现了比上一拍更小的行 id（更早的行进到了上方）；
 *   ② 上一拍的「视口锚行」（视口顶下第一行）还在渲染；
 *   ③ 锚行在滚动内容里的绝对位置下移了至少 ZU_PERF_OLDER_MIN_SHIFT_PX——用户滚动不改变这个位置，只有上方插入内容才会。
 * 宁可漏记：补页与滚动落在同一采集间隔内、补页太高把锚行挤出渲染区时不记。这是推断（q=estimated），事件带推断的插入高度。 */
var ZU_PERF_OLDER_MIN_SHIFT_PX = 16;
function zuPerfRowIdNum(id) { return /^\d+$/.test(String(id)) ? Number(id) : null; }
function zuPerfOlderReset(s) {
  s.older.minNum = null; s.older.scrollTop = 0; s.older.anchorId = null; s.older.anchorRel = null;
}
function zuPerfOlderTick(t) {
  var s = zuPerfS;
  if (!s || !s.opts.observations.older) return;
  if (!s.scrollEl) { s.older.detected = 0; zuPerfOlderReset(s); return; }
  s.older.detected = 1;
  /* 基线作废的三种情形：观测的时间线元素换了（分屏重排 / 重挂载）、所属会话换了（切会话后行 id 是另一套，首行必然不同） */
  if (s.older.scrollEl !== s.scrollEl) { s.older.scrollEl = s.scrollEl; zuPerfOlderReset(s); }
  var sid = null;
  try { var pe = s.scrollEl.closest ? s.scrollEl.closest("[data-session-pane-root][data-session-id]") : null; sid = pe ? pe.getAttribute("data-session-id") : null; } catch (e) { sid = null; }
  if (sid !== s.older.sid) { s.older.sid = sid; zuPerfOlderReset(s); }
  var tl = s.scrollEl, rows = null, tr = null, st = 0;
  try { rows = tl.querySelectorAll("[data-row-id]"); tr = tl.getBoundingClientRect(); st = tl.scrollTop || 0; } catch (e) { rows = null; }
  if (!rows || !rows.length || !tr) { zuPerfOlderReset(s); return; }
  var minNum = null, anchorEl = null, visId = null, visRel = null, i, el, idStr, n, rr;
  for (i = 0; i < rows.length; i++) {
    el = rows[i];
    try { idStr = el.getAttribute("data-row-id"); } catch (e) { idStr = null; }
    n = zuPerfRowIdNum(idStr);
    if (n !== null && (minNum === null || n < minNum)) minNum = n;
    if (s.older.anchorId != null && idStr === s.older.anchorId) anchorEl = el;
    if (visId === null) {   /* 视口顶下第一行（零高度的标记行不算） */
      try { rr = el.getBoundingClientRect(); } catch (e) { rr = null; }
      if (rr && rr.height > 0 && rr.bottom > tr.top + 0.5) { visId = idStr; visRel = rr.top - tr.top; }
    }
  }
  if (minNum === null) { zuPerfOlderReset(s); return; }   /* 行 id 不是数字串：判不了，不记 */
  if (s.older.minNum !== null && minNum < s.older.minNum && anchorEl && s.older.anchorRel != null) {
    var shift = 0;
    try { shift = ((anchorEl.getBoundingClientRect().top - tr.top) + st) - (s.older.anchorRel + s.older.scrollTop); } catch (e) { shift = 0; }
    if (shift >= ZU_PERF_OLDER_MIN_SHIFT_PX) {
      var px = Math.round(shift);
      s.older.detail.items.push({ t: Date.now(), mt: Math.round(t), prepend: 1, px: px });
      if (s.older.detail.items.length > ZU_PERF_LAF_DETAIL_MAX) s.older.detail.items.shift();
      s.older.detail.fp++;
      zuPerfEvent("older", { prepend: 1, px: px }, "estimated");
      if (s.opts.observations.switch && s.switchActive && t - s.switchActive.mt <= ZU_PERF_SWITCH_TAIL_MS) s.switchActive.loN30s++;
    }
  }
  s.older.minNum = minNum; s.older.scrollTop = st; s.older.anchorId = visId; s.older.anchorRel = visRel;
}
/* 包装可用时（perf-patches §G 的 loadOlder 包装已装上）由包装器上报：时延 / 成败 / 前后行数 / 触发分类。
 * 只读记录。resolve ≠ 加载成功——行数前后如实，不推断；读不到的行数记 null */
function zuPerfOlderWrapped(rec) {
  var s = zuPerfS;
  if (!s || !s.opts.observations.older || !rec || typeof rec !== "object") return;
  var num = function (x) { return typeof x === "number" && isFinite(x) ? x : null; };
  var t = perfMs();
  var trigger = rec.trigger === "initial" || rec.trigger === "scroll" ? rec.trigger : "unknown";
  var item = {
    t: num(rec.t) != null ? Math.round(rec.t) : Date.now(), mt: num(rec.mt) != null ? Math.round(rec.mt) : Math.round(t),
    ms: zuPerfRound(num(rec.ms)), ok: rec.ok === true, rowsBefore: num(rec.rowsBefore), rowsAfter: num(rec.rowsAfter), trigger: trigger
  };
  s.older.wrapped++;
  if (item.ok) s.jump.lastLoadOlderOkAt = perfMs();   /* v0.4.6：画面跳动「紧跟补页」归因基准 */
  s.older.detail.items.push(item);
  if (s.older.detail.items.length > ZU_PERF_LAF_DETAIL_MAX) s.older.detail.items.shift();
  s.older.detail.fp++;
  zuPerfEvent("older", { ms: item.ms, ok: item.ok, rowsBefore: item.rowsBefore, rowsAfter: item.rowsAfter }, "measured", { trigger: trigger, mode: "wrapped" });
  if (s.opts.observations.switch && s.switchActive && item.ok && item.mt - s.switchActive.mt <= ZU_PERF_SWITCH_TAIL_MS) {
    s.switchActive.loN30s++;   /* 真正打到原方法并返回的那次才算；pace 跳过的不上报 */
  }
}
/* 观测键 older 关着时包装器不必做任何上报准备（省掉每次 loadOlder 的时钟与行数读取） */
function zuPerfOlderWanted() {
  var s = zuPerfS;
  return !!(s && s.opts.observations.older);
}

/* ---------- 锚点（只读 scrollTop 异常位移，默认关）---------- */
function zuPerfAnchorTick(t) {
  var s = zuPerfS;
  if (!s) return;
  if (!s.opts.observations.anchor || !s.scrollEl) { s.anchor.lastSt = null; return; }
  var st = null;
  try { st = s.scrollEl.scrollTop; } catch (e) { st = null; }
  if (typeof st === "number" && isFinite(st)) {
    if (s.anchor.lastSt != null) {
      var d = st - s.anchor.lastSt;
      if (Math.abs(d) >= ZU_PERF_ANCHOR_JUMP_PX && s.scroll.events === 0 && s.scroll.anyEvents === 0) {
        zuPerfEvent("anchor", { d: zuPerfRound(d), st: zuPerfRound(st) }, "measured");
      }
    }
    s.anchor.lastSt = st;
  }
}

/* ---------- DOM / Heap（低频 60s；9k 节点全量计数本身就是可观测成本）---------- */
function zuPerfDomTick(t) {
  var s = zuPerfS;
  if (!s || !s.opts.observations.dom) return;
  if (t - s.domLastAt < ZU_PERF_DOM_INTERVAL_MS) return;
  s.domLastAt = t;
  var n = null;
  try { n = document.getElementsByTagName("*").length; } catch (e) { n = null; }
  if (n != null) {
    s.dom.count = n;
    zuPerfRingPush(s.dom.ring, { t: t, ms: n });
    var peak = null;
    zuPerfRingEach(s.dom.ring, function (e) { if (t - e.t <= ZU_PERF_WINDOW_MS && (peak == null || e.ms > peak)) peak = e.ms; });
    s.dom.peak = peak;
  }
  var heap = null;
  try { heap = (typeof performance === "object" && performance && performance.memory) ? performance.memory.usedJSHeapSize : null; } catch (e) { heap = null; }
  s.dom.heapMB = (typeof heap === "number" && isFinite(heap)) ? Math.round(heap / 1048576) : null;
  s.dom.turns = zuPerfCountTurns();
  var key, roots = zuPerfPaneRoots();
  for (key in s.buckets) {  /* 会话桶每 60s 采一次 DOM/turn（挂缓存，切换冻结绝不现扫） */
    var b = s.buckets[key], root = null, i;
    for (i = 0; i < roots.length; i++) {
      var sid = null;
      try { sid = roots[i].getAttribute("data-session-id"); } catch (e) { sid = null; }
      if (sid === key) { root = roots[i]; break; }
    }
    if (root) {
      try { b.dom = root.getElementsByTagName("*").length; } catch (e) { b.dom = null; }
    }
  }
}

/* ---------- 浏览器面板（纯查表；不读 src/URL/标题/内容）---------- */
function zuPerfBrowserTick() {
  var s = zuPerfS;
  if (!s || !s.opts.observations.browser) { if (s) { s.browser.focus = null; s.browser.webview = null; } return; }
  var focus = null;
  try { focus = document.hasFocus() ? 1 : 0; } catch (e) { focus = null; }
  s.browser.focus = focus;
  s.browser.webview = zuPerfReadWebview();
  var key = s.browser.focus + ":" + s.browser.webview + ":" + s.pane.panelOpen;
  if (key !== s.browser.sentKey) {
    s.browser.sentKey = key;
    var v = {};
    if (s.browser.focus != null) v.focus = s.browser.focus;
    if (s.browser.webview != null) v.webview = s.browser.webview;
    if (s.pane.panelOpen != null) v.paneOpen = s.pane.panelOpen;
    zuPerfEvent("browser", v, "measured");
  }
}
function zuPerfReadWebview() {  /* 1/0/null 三态：有 browser-use 标记但都未选中 → 0；异常 → null；不得回退 0 */
  try {
    var panelClosed = !!(zuPerfS && zuPerfS.pane.panelOpen === 0);   /* 面板确认关闭：不可能有可见 guest（specs §B 空载短路） */
    if (document.querySelector("[data-browser-use-tab-id]")) {
      if (panelClosed) return 0;
      var w = document.querySelector('[data-browser-use-tab-id]:not([aria-hidden="true"]) webview');
      return w ? 1 : 0;
    }
    if (panelClosed) {
      /* 不做逐 webview 的 getClientRects 布局读取；按 webview 元素存在性回 0/null（隐藏不可见即 0，语义不变） */
      return document.querySelector('webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]') ? 0 : null;
    }
    var w2 = document.querySelector('[data-side-pane-content-slot] [data-slot="tabs-content"][data-state="active"] webview[data-testid="browser-webview"]');
    if (w2) return 1;
    var all = document.querySelectorAll('webview[data-testid="browser-webview"], webview[partition="persist:zcode-embedded-browser"]');
    for (var i = 0; i < all.length; i++) {
      try { if (all[i].getClientRects && all[i].getClientRects().length > 0) return 1; } catch (e) { }
    }
    return all.length ? 0 : null;
  } catch (e) { return null; }
}

/* ---------- 采集拍（每 collectSec：发布样本 + 周期清零 + 探测对账）---------- */
/* 采集拍：单拍抛错不杀采集链——记错后照常排下一拍（AGENTS.md §4）；拍内 stop（错误熔断 / 代际失效）后不排，不留孤儿定时器 */
function zuPerfCollectTick() {
  var s = zuPerfS;
  if (!s) return;
  s.collectTimer = 0;
  /* 规则 21（与 createVisibleInterval 同语义）：文档隐藏时不跑采集体（宿主契约探测 + DOM 探测 + 会话桶对账），
   * 只续链——定时器拓扑不变（周期仍是 collectSec，dispose 语义照旧），隐藏期任务回调为 0 */
  if (!zuPerfDocHidden()) {
    try { zuPerfCollectTickBody(); } catch (e) { zuPerfBumpErr(e); }
    /* 兜底自愈（同 heavy 之于 track）：visibilitychange 丢失时 rAF 链不会自己醒来——文档可见且未挂帧，
     * 每个采集周期至多补排一次；拍内 stop（错误熔断 / 代际失效）后 zuPerfS 已换，不排 */
    if (zuPerfS === s && !zuPerfRafHandle && !zuPerfDocHidden()) {
      /* 链熄着而文档可见：visibilitychange 丢失（只翻 hidden 没派事件）后由这里接管可见转变——快照里的 hidden / visibleAt
       * 一并复位（否则帧已在采样，快照还停在「已暂停」），并按切回可见的口径记一次回前台 */
      if (s.hidden) zuPerfOnVisibility(); else zuPerfRafKick();
    }
  }
  if (zuPerfS !== s || s.collectTimer) return;
  s.collectTimer = setTimeout(zuPerfCollectTick, s.opts.collectSec * 1000);
}
function zuPerfCollectTickBody() {
  var s = zuPerfS;
  if (!s) return;
  if (typeof stale === "function" && stale()) { zuPerfStop(); return; }
  var t = perfMs(), now = Date.now();
  s.rafWanted = zuPerfFramesWanted(s);   /* 消费面每拍刷新（Tooltip / ⚙ 面板开合、指标开关、补丁启停） */
  zuPerfProbeHost();
  zuPerfAttachMo();
  zuPerfSyncMoTargets();
  zuPerfSyncSessions();
  if (s.opts.observations.pane) { s.paneNextAt = 0; zuPerfPaneSample(t); }
  zuPerfBrowserTick();
  /* 空闲跳拍（specs §B 补页观测）：滚动与提交信号都超过一个采集周期（且都发生过）时，本拍不扫时间线行；
   * 基线保留，恢复活动后下一拍照常判差（元素 / 会话被换的情形由 zuPerfOlderTick 的基线作废分支兜住） */
  var periodMs = s.opts.collectSec * 1000;
  var scrollIdle = s.lastScrollAt != null && t - s.lastScrollAt > periodMs;
  var commitIdle = s.opts.observations.frame ? (s.lastCommitAt != null && t - s.lastCommitAt > periodMs) : false;
  if (!(scrollIdle && commitIdle)) zuPerfOlderTick(t);
  zuPerfAnchorTick(t);
  zuPerfNavTick(s, t);   /* v0.4.6：左栏只读观测（每次采集读一次顺序与滚动位置） */
  if (zuPerfStormWanted()) zuPerfStormPrune(t);   /* v0.4.6：风暴期进入/退出在采集拍评估 */
  zuPerfDomTick(t);
  /* 提交速率（拍内计数 / 周期秒） */
  s.commitRate = zuPerfR1(s.commitCount / s.opts.collectSec);
  var commitP50 = null, commitP95 = null, commitN = 0;
  var cv = zuPerfWindowVals(s.commitRing, t, ZU_PERF_WINDOW_MS);
  commitN = cv.length;
  var cs = zuPerfSortedStats(cv.slice());
  commitP50 = cs.p50; commitP95 = cs.p95;
  /* 帧统计（真实 30s 窗） */
  var fv = zuPerfFrameVals(s, t, ZU_PERF_WINDOW_MS);
  var fs = zuPerfSortedStats(fv.slice());
  var verdict = zuPerfVerdictOf(fs, s.commitRate != null ? s.commitRate : s.commitCount);
  s.lastFrameStats = fs;
  s.lastVerdict = verdict;
  /* 样本一：performance:electron（frame 关时不发布） */
  if (s.opts.observations.frame) {
    zuPerfPublish("performance:electron", {
      state: fs.n ? "ok" : "loading",
      quality: "measured",
      sampledAt: now,
      sampleIntervalMs: s.opts.collectSec * 1000,
      unit: "ms",
      value: fs.n ? fs.p95 : null,
      values: {
        p50: fs.p50, max: fs.max, n: fs.n,
        longTasks: s.lt.count,
        longTaskTotalMs: zuPerfR1(s.lt.totalMs),
        commitRate: s.commitRate,
        maxSinceAttach: zuPerfR1(s.frameAllMax) || 0
      },
      source: "raf"
    });
  }
  /* 样本二：performance:plugin（internal 关时不发布） */
  if (s.opts.observations.internal) {
    var tasks = [], name, maxP95 = null;
    for (name in s.tasks) {
      var tk = s.tasks[name];
      var tv = zuPerfWindowVals(tk.ring, t, ZU_PERF_WINDOW_MS);
      var ts = zuPerfSortedStats(tv.slice());
      tasks.push({ name: name, count: tk.count, avg: tk.count ? zuPerfR1(tk.totalMs / tk.count) : null, p95: ts.p95, max: zuPerfR1(tk.max) });
      if (ts.p95 != null && (maxP95 == null || ts.p95 > maxP95)) maxP95 = ts.p95;
    }
    zuPerfPublish("performance:plugin", {
      state: maxP95 == null ? "loading" : "ok",  /* 窗内无有效样本 = 未知（value null），有效 0 保留 */
      sampledAt: now,
      sampleIntervalMs: s.opts.collectSec * 1000,
      unit: "ms",
      value: maxP95,
      values: { tasks: tasks },
      detail: { tasks: tasks },
      source: "task-wall"
    });
  }
  /* 周期口径清零（collect finally 清周期计数，phase0/05 §1.1） */
  s.lt.count = 0; s.lt.max = 0; s.lt.totalMs = 0;
  s.laf.count = 0; s.laf.max = 0;
  s.lafCtxCounts = { flush: 0, notify: 0, scroll: 0, other: 0 };
  s.scroll.events = 0; s.scroll.anyEvents = 0;
  s.commitCount = 0;
  s.timer.count = 0; s.timer.max = 0; s.timer.epoch++;
  /* 下一拍由 zuPerfCollectTick 包装层统一排：这里不再重挂（拍内同步 stop 的判断也在那里） */
}

/* ---------- 快照（纯数据；明细环未变化发 []，version key 同上游）---------- */
function zuPerfDetailOut(entry, key) {
  if (entry.fp === zuPerfSentFp[key]) return [];
  zuPerfSentFp[key] = entry.fp;
  return entry.items.slice();
}
function zuPerfFrameSeries() {  /* 30s 逐帧样本（旧→新，{t: epoch ms, ms}），供 Tooltip 帧柱状图；无样本返回 null */
  var s = zuPerfS;
  if (!s || (typeof stale === "function" && stale())) return null;
  var t = perfMs(), all = [];
  zuPerfFrameEach(s, function (ft, fms) {
    if (t - ft <= ZU_PERF_WINDOW_MS) all.push({ t: ft, ms: fms });
  });
  if (!all.length) return null;
  var step = Math.ceil(all.length / 360), out = [], i;  /* 高刷降采样，保时间分布不伪造密度 */
  var epochOf = function (e) { return s.startedAt + Math.round(e.t - s.monoAtStart); };
  for (i = 0; i < all.length; i += step) {
    out.push({ t: epochOf(all[i]), ms: all[i].ms });
  }
  var lastE = all[all.length - 1];
  if (out[out.length - 1].t !== epochOf(lastE)) out.push({ t: epochOf(lastE), ms: lastE.ms });  /* 恒含最新样本 */
  return out;
}
function zuPerfSnapshot() {
  var s = zuPerfS;
  if (!s) {
    return { started: false, gen: (typeof window !== "undefined" && window.__zusageGen) || 0 };
  }
  if (typeof stale === "function" && stale()) return { started: false, gen: s.gen };
  var t = perfMs(), now = Date.now();
  var fv = zuPerfFrameVals(s, t, ZU_PERF_WINDOW_MS);
  var fs = zuPerfSortedStats(fv.slice());
  var verdict = zuPerfVerdictOf(fs, s.commitRate != null ? s.commitRate : s.commitCount);
  var cv = zuPerfWindowVals(s.commitRing, t, ZU_PERF_WINDOW_MS);
  var cs = zuPerfSortedStats(cv.slice());
  var commitN = cs.n;
  var sv = zuPerfWindowVals(s.scroll.ring, t, ZU_PERF_WINDOW_MS);
  var ss = zuPerfSortedStats(sv.slice());
  var iv = zuPerfWindowVals(s.input.ring, t, ZU_PERF_WINDOW_MS);
  var is2 = zuPerfSortedStats(iv.slice());
  var pv = zuPerfWindowVals(s.pane.ring, t, ZU_PERF_WINDOW_MS);
  var ps = zuPerfSortedStats(pv.slice());
  var rv = zuPerfWindowVals(s.refocus.ring, t, ZU_PERF_WINDOW_MS);
  var rs = zuPerfSortedStats(rv.slice());
  var tier = zuPerfTierOf(fs.p95);
  var sessions = [], sidKey;
  for (sidKey in s.buckets) {
    var b = s.buckets[sidKey];
    var dt = Math.round((t - b.bornAt) / 1000);
    var bv = zuPerfWindowVals(b.scrollRing, t, ZU_PERF_WINDOW_MS);
    var bs = zuPerfSortedStats(bv.slice());
    sessions.push({
      sid: String(b.sid).slice(0, 8),
      visible: b.visible,
      lastActive: Math.round(b.lastActive),
      frames: b.commits,
      commitRate: dt >= 1 ? zuPerfR1(b.commits / dt) : null,
      mountedTurns: b.turns,
      dom: b.dom,
      scrollP95: bs.p95
    });
  }
  sessions.sort(function (x, y) { return y.lastActive - x.lastActive; });
  sessions = sessions.slice(0, ZU_PERF_SESSION_MAX);
  var switchItems = [], i;
  for (i = 0; i < s.switchRecs.length; i++) {
    var rc = s.switchRecs[i];
    var f2s = zuPerfSortedStats(rc.f2.slice());
    switchItems.push({
      t: rc.t, mt: Math.round(rc.mt),
      from: String(rc.from).slice(0, 8), to: String(rc.to).slice(0, 8),
      domBefore: rc.domBefore, turnsBefore: rc.turnsBefore,
      f2n: f2s.n, f2p95: f2s.p95, f2max: f2s.max,
      lafN30s: rc.lafN30s, lafMs30s: zuPerfR1(rc.lafMs30s),
      loN30s: rc.loN30s, loRows30s: rc.loRows30s,
      settled: rc.settled, settledEarly: rc.settledEarly
    });
  }
  var sinceVisibleMs = (s.visibleAt != null && !s.hidden) ? Math.round(t - s.visibleAt) : null;
  var sinceSwitchMs = s.lastSwitchAt != null ? Math.round(t - s.lastSwitchAt) : null;
  var tasksOut = {}, name;
  for (name in s.tasks) {
    var tk = s.tasks[name];
    var tv = zuPerfWindowVals(tk.ring, t, ZU_PERF_WINDOW_MS);
    var ts2 = zuPerfSortedStats(tv.slice());
    tasksOut[name] = { count: tk.count, totalMs: zuPerfR1(tk.totalMs), avg: tk.count ? zuPerfR1(tk.totalMs / tk.count) : null, p95: ts2.p95, max: zuPerfR1(tk.max) };
  }
  return {
    started: true,
    gen: s.gen,
    at: now,
    mono: Math.round(t),
    collectSec: s.opts.collectSec,
    warnMs: s.opts.warnMs,
    badMs: s.opts.badMs,
    observations: s.opts.observations,
    supported: {
      longtask: s.ltSupported, laf: s.lafSupported,
      input: s.input.supported, scroll: s.scroll.detected,
      pane: s.pane.detected, heap: s.dom.heapMB != null ? 1 : 0
    },
    frame: {
      p50: fs.p50, p95: fs.p95, mean: fs.mean, max: fs.max, n: fs.n,
      allTimeMax: zuPerfR1(s.frameAllMax),
      paused: s.hidden ? 1 : 0,
      tier: tier ? tier.zh : null,
      tierEn: tier ? tier.en : null,
      tierColor: tier ? tier.color : null,
      verdictZh: verdict.zh, verdictEn: verdict.en, verdictColor: verdict.color
    },
    commit: { p50: cs.p50, p95: cs.p95, n: commitN, rate: s.commitRate },
    longTask: {
      supported: s.ltSupported, count: s.lt.count, max: zuPerfR1(s.lt.max), totalMs: zuPerfR1(s.lt.totalMs),
      sinceStart: { count: s.ltAll.count, max: zuPerfR1(s.ltAll.max), totalMs: zuPerfR1(s.ltAll.totalMs) }   /* 2026-12-04：自挂载以来累计 */
    },
    laf: {
      supported: s.lafSupported, count: s.laf.count, max: zuPerfR1(s.laf.max),
      sinceStart: { count: s.lafAll.count, max: zuPerfR1(s.lafAll.max) },
      ctxCounts: { flush: s.lafCtxCounts.flush, notify: s.lafCtxCounts.notify, scroll: s.lafCtxCounts.scroll, other: s.lafCtxCounts.other },
      detail: zuPerfDetailOut(s.laf.detail, "laf")
    },
    scroll: {
      detected: s.scroll.detected,
      p95: ss.p95, max: ss.max,
      events: s.scroll.events, anyEvents: s.scroll.anyEvents,
      mismatch: (s.scroll.anyEvents > 0 && s.scroll.events === 0) ? 1 : 0
    },
    input: { supported: s.input.supported, p95: is2.p95, max: is2.max, samples: is2.n },
    dom: { count: s.dom.count, peak: s.dom.peak, heapMB: s.dom.heapMB, turns: s.dom.turns },
    sessions: sessions,
    older: { detected: s.older.detected, wrapped: s.older.wrapped, events: zuPerfDetailOut(s.older.detail, "older") },
    switch: { items: zuPerfDetailOut({ items: switchItems, fp: s.switchFp }, "switch") },
    pane: {
      detected: s.pane.detected, open: s.pane.open, panelOpen: s.pane.panelOpen, panelPx: s.pane.panelPx,
      switches: s.pane.switches, switchP95: ps.p95, switchMax: ps.max, guardHits: s.pane.guardHits
    },
    refocus: {
      hiddenMs: s.refocus.hiddenMs, sinceVisibleMs: sinceVisibleMs,
      p95: rs.p95, max: rs.max, flushes: s.refocus.flushes, guardHits: s.refocus.guardHits
    },
    browser: {
      focus: s.browser.focus, webview: s.browser.webview, paneOpen: s.pane.panelOpen,
      sinceVisibleMs: sinceVisibleMs, sinceSwitchMs: sinceSwitchMs,
      refocusRecent: (sinceVisibleMs != null && sinceVisibleMs <= 3000) ? 1 : 0,
      switchRecent: (sinceSwitchMs != null && sinceSwitchMs <= 30000) ? 1 : 0
    },
    timer: zuPerfTimerSnapshotOut(),
    tasks: tasksOut,
    /* v0.4.6：画面跳动 / 左栏 / 自身回调 / 风暴期 / 遮罩自检 / 宿主版本（只读） */
    jump: s.opts.observations.jump ? { n: s.jump.stat.n, max: s.jump.stat.max, follow: s.jump.stat.follow, loadOlder: s.jump.stat.loadOlder, bottom: s.jump.stat.bottom, other: s.jump.stat.other, detail: zuPerfDetailOut({ items: s.jump.ring, fp: s.jump.fp }, "jump") } : null,
    nav: s.opts.observations.jump ? { reorder: s.nav.stat.reorder, moved: s.nav.stat.moved, scrollJump: s.nav.stat.scrollJump, maxPx: s.nav.stat.maxPx, detail: zuPerfDetailOut({ items: s.nav.ring, fp: s.nav.fp }, "nav") } : null,
    self: s.opts.observations.internal ? { count: s.self.count, max: s.self.max, detail: zuPerfDetailOut({ items: s.self.ring, fp: s.self.fp }, "self") } : null,
    storm: (typeof zuPatchStormWanted === "function" && zuPatchStormWanted()) ? { on: 1, active: s.storm.active ? 1 : 0, hits: s.storm.hits } : null,
    mask: (typeof zuPatchMaskState === "function" ? zuPatchMaskState() : null),
    host: zuPerfHostVersion(),
    notify: { count: s.notifyCount, lastAgoMs: s.lastNotifyAt != null ? Math.round(t - s.lastNotifyAt) : null }
  };
}
