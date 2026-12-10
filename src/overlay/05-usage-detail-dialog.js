  /* ---------- 统计详情中心 · 弹框门面（specs/usage-detail-center.md §1–§4、usage-detail-query.md §6/§7；v2 修订） ----------
   * 文档级单例弹框 .zu-ud-dlg 挂 body（不在宿主 hover-card 子树里）。入口按钮在 07 分片四卡（另一分片），
   * 经 window.__zusageUsageDetail.open(scopeKind, scope, triggerEl) 打开（close / isOpen 同面）。
   * 纯逻辑（ZU_UD_VIEWS / ZU_UD_SCOPES / 请求构造 / 信封校验 / seq 会话 / 页缓存 / reason、warnings 枚举文案）
   * 在 05-usage-detail-core.js（同 IIFE 内声明，按固定契约按名直调；缺席时降级「需完全重启」壳，不发请求）。
   * 转义：本分片是进程级（07 实例闭包的 ttEsc/escAttr 不可达），全部动态字符串经 textContent/setAttribute
   * 写入、不拼 HTML（额度明细弹框 v514 同款纪律，DOM API 本身等价转义）；reason/warnings 只经
   * zuUdReasonText / zuUdWarningText 枚举映射，未知枚举走通用文案，绝不复述后端任意文本。
   * 修订要点（P3 规格 v2）：ZU_UD_VIEWS 含第七视图 turns（会话页签行内展开的查询视图，不是页签）；
   * 传输没有 cancel 通道——「拒旧」= seq 令牌 + 每窗 ≤2 条并发挤杀 + 20s kill 兜底，文案写「已放弃较早的查询」；
   * 空态信封省略 dataTimeRange/coverage/nextCursor，渲染端按缺键显 —，不把 undefined 当 0；
   * index_unknown_fullscan 注记每个打开周期至多显示一次。
   * 监听预算：仅文档级 keydown 一枚（open 挂 / close 摘）+ 打开期间一个 pane 归属 MutationObserver
   * （切会话失效：data-session-id / 工作区身份变化 → seq 递增 + 页缓存全清 + 各页签转 unavailable/scope_mismatch）；
   * 无 scroll/resize 监听（窄宽走 CSS 容器查询）；关闭态零查询、零定时器、零监听。
   * 顶层只有 var/function 声明；唯一顶层副作用是带 try 守卫的 window.__zusageUsageDetail 挂载
   * （00-boot-state-i18n.js 顶层挂 __zusageOverlay 同款；热重载旧代经 stale() 自卫）。 */

  /* ---------- 模块级状态（zuUd 前缀防碰撞；固定契约符号只引用不重声明） ---------- */
  var zuUdStyleEl = null;
  var zuUdRoot = null, zuUdCard = null, zuUdRefs = null;
  var zuUdOpen = false, zuUdKind = "today", zuUdScope = null;
  var zuUdOpener = null, zuUdTipRoot = null, zuUdPaneRoot = null, zuUdPaneKey = "";
  var zuUdSess = null;          /* zuUdCreateSession()：seq 会话令牌（打开/切页签/改筛选排序/换会话/关闭各自递增） */
  var zuUdTab = "overview";
  var zuUdTabs = null;          /* view -> 每页签独立六态状态 */
  var zuUdCache = null;         /* zuUdCreatePageCache(12)：LRU 页缓存，键 = scopeKey|view|filters 规范串|sort|cursor */
  var zuUdScopeKey = null;      /* 首个成功回包采纳主进程规范化 scopeKey，此后不匹配即丢弃（scope_mismatch） */
  var zuUdTurns = null;         /* 会话页签行内展开：{sid, st, reason, warnings, items, nextCursor, stack, loading} */
  var zuUdExp = null;           /* 模型页 provider 子行展开：{key}（进状态，防迟到回包重绘丢失） */
  var zuUdDebounce = 0, zuUdKeyBound = false, zuUdMo = null;
  var zuUdPending = {};         /* requestId -> 12s 兜底 timer（结算/关闭即 clearTimeout + unref） */
  var zuUdFallbackSeq = 0;      /* pluginRequest 返回 null/undefined 时的局部兜底键序号 */
  var zuUdComposing = false;    /* 搜索框 IME 组合态（防中文拼音输入过程触发去抖重绘打断选词） */
  var zuUdRenderPending = false, zuUdRenderTimer = 0; /* 组合期间异步回包的重绘延到组合结束 */
  var zuUdIdxNoteShown = false; /* index_unknown_fullscan 每打开周期至多显示一次 */
  var zuUdPct = null;           /* P4 百分位：overview「计算分布」按钮按需触发的小状态机 */
  var zuUdInvalid = false;     /* 切会话失效闸：scope_mismatch 之后零查询（筛选条禁用是 UI 层，各 fetch 入口是请求侧闸）；重新打开复位 */
  var zuUdExportNote = "";     /* 导出截断提示（超 5000 行只导前 5000 行）：页脚显示一行，下次导出 / 关闭清 */
  var ZU_UD_EXPORT_VIEWS = ["requests", "models", "sessions", "projects", "cost", "trend"];   /* P4 导出：overview/turns 不提供（usage-detail-export-density.md §1） */

  var ZU_UD_LIMIT = 50;         /* 行级分页默认页大小（枚举 {20,50,100}，首版 UI 固定 50） */
  var ZU_UD_REQ_MS = 12000;     /* 渲染端超时兜底（短于主进程 20s kill；结算 clearTimeout + unref） */
  var ZU_UD_SORTS = {
    overview: [],
    requests: ["time_desc", "token_desc"],
    models: ["token_desc", "requests_desc"],
    sessions: ["token_desc", "requests_desc", "last_desc"],
    projects: ["token_desc", "requests_desc"],
    cost: ["token_desc"],
    turns: [],                /* 与 zusage.py 的 turns 排序枚举一致：不带 sort（三端统一） */
    trend: ["time_desc"],
    percentiles: []
  };
  var ZU_UD_TABS = [
    { id: "overview", zh: "总览", en: "Overview" },
    { id: "requests", zh: "请求", en: "Requests" },
    { id: "models", zh: "模型", en: "Models" },
    { id: "sessions", zh: "会话", en: "Sessions" },
    { id: "projects", zh: "项目", en: "Projects" },
    { id: "trend", zh: "趋势", en: "Trend" },
    { id: "cost", zh: "费用", en: "Cost" }
  ];
  var ZU_UD_KIND_TITLES = [
    ["turn", "本轮", "This turn"], ["session", "本会话", "This session"], ["today", "今日", "Today"],
    ["project", "当前项目", "Current project"], ["all_projects", "全部项目", "All projects"]
  ];

  /* ---------- 小助手（document/L/state/FATAL 全部守卫，切片沙箱可安全求值） ---------- */
  function zuUdL(zh, en) { return typeof L === "function" ? L(zh, en) : zh; }
  function zuUdDoc() { return typeof document !== "undefined" ? document : null; }
  function zuUdFail(where, e) {
    try { if (typeof FATAL !== "undefined" && FATAL) FATAL.usageDetailErr = where + ": " + String((e && e.message) || e); } catch (e2) { }
  }
  function zuUdEl(tag, cls, text) {
    var el = zuUdDoc().createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }
  /* §8.3：供应商标识在首个「:」后放一个可断点（wbr）。account:… 形态的长标识原先整段不可断，
   * 把费用页签供应商列的最小宽度撑到一百多像素——默认弹框宽度下表格横向溢出约 30px（无头实测）。
   * wbr 不进 textContent；无冒号的标识原样落为纯文本。 */
  function zuUdIdText(host, id) {
    var ci = id.indexOf(":");
    if (ci < 0) { host.textContent = id; return host; }
    host.appendChild(zuUdEl("span", null, id.slice(0, ci + 1)));
    host.appendChild(zuUdEl("wbr"));
    host.appendChild(zuUdEl("span", null, id.slice(ci + 1)));
    return host;
  }
  /* §8.3：请求页签模型列的供应商标识截短——account:… 形态的标识有近四十个字符，默认弹框宽度（760px）下这一列
   * 只有约 100px，整段显示时副行折成三行、整行高度翻倍。超过 14 个码点截到 14 个加省略号（避免拆断 UTF-16 代理对），全文由调用处放进 title。 */
  function zuUdShortId(id) {
    var chars = Array.from(String(id || ""));
    return chars.length > 14 ? chars.slice(0, 14).join("") + "…" : String(id || "");
  }
  function zuUdIcon(name, size) {
    var wrap = zuUdEl("span");
    /* 统一图标工厂：本分片不新增 inline-svg 指纹；
     * 切片沙箱里工厂缺席时留空占位（真机与拼接产物里工厂恒在） */
    wrap.innerHTML = typeof zuIcon === "function" ? zuIcon(name, size) : "";
    return wrap.firstChild || wrap;
  }
  function zuUdViews() { try { return ZU_UD_VIEWS; } catch (e) { return ["overview", "requests", "models", "sessions", "projects", "cost", "turns", "trend", "percentiles"]; } }
  function zuUdScopes() { try { return ZU_UD_SCOPES; } catch (e) { return ["turn", "session", "today", "project", "all_projects"]; } }
  function zuUdCoreReady() {
    return typeof zuUdNormFilters === "function" && typeof zuUdBuildRequest === "function" &&
      typeof zuUdValidateEnvelope === "function" && typeof zuUdCreateSession === "function" &&
      typeof zuUdCreatePageCache === "function" && typeof zuUdCacheKey === "function";
  }
  /* 能力帧：与 quotaDetail 同位（inject-main 能力帧随插件状态推送）；旧主进程无 usageDetail 标记 =
   * 渲染端合成 restart_required（请求都不发，v2：错误枚举里没有该值）。兼容 boolean true 与
   * {supported:true} 两种帧形态，归一后交给 core 的 zuUdCapability 裁决。 */
  function zuUdCapsOn() {
    var raw = null;
    try {
      if (typeof window !== "undefined" && window.__zusagePluginState && typeof window.__zusagePluginState === "object") raw = window.__zusagePluginState.usageDetail;
    } catch (e) { }
    var norm = raw === true || !!(raw && typeof raw === "object" && raw.supported === true);
    if (typeof zuUdCapability !== "function") return false;
    try { return zuUdCapability({ usageDetail: norm }) === true; } catch (e) { return false; }
  }
  function zuUdLangZh() { return zuUdL("zh", "en") === "zh"; }
  function zuUdCnNum() {
    try { if (typeof state === "object" && state) return state.cnNum !== 0; } catch (e) { }
    return true;
  }
  function zuUdCostOn() {
    try { if (typeof state === "object" && state && state.cost === 0) return false; } catch (e) { }
    return true;
  }
  function zuUdTrim(v, cap) {
    var s = typeof v === "string" ? v : "";
    if (/[\x00-\x1f\x7f]/.test(s)) s = s.replace(/[\x00-\x1f\x7f]/g, "");
    s = s.trim();
    return s.slice(0, cap || 200);
  }
  function zuUdIsMs(v) { return typeof v === "number" && isFinite(v) && v > 0; }
  function zuUdNum(v) { return typeof v === "number" && isFinite(v) ? zuNumScale(v, zuUdLangZh() && zuUdCnNum() ? "cn" : "kmb") : "—"; }
  function zuUdRaw(v) { return typeof v === "number" && isFinite(v) ? String(Math.round(v)) : "—"; }
  /* 汇率来源与四卡同款：快照 state.data.fx.rate（唯一来源；不设「测试专用注入口」——夹具注入生产没有的键只会造出假绿。
   * 此前读的 state.fxRate 在生产里不存在，真机上弹框金额永远走「无汇率」的美元原值分支，与四卡口径不一致） */
  function zuUdFxRate() {
    try {
      if (typeof state === "object" && state) {
        var fx = state.data && state.data.fx;
        if (fx && typeof fx.rate === "number" && isFinite(fx.rate) && fx.rate > 0) return fx.rate;
      }
    } catch (e) { }
    return 0;
  }
  function zuUdMoney(v) {
    var rate = zuUdFxRate();
    /* 价表失败/缺键显 —（guard:"dash"），真实 0 照常显示 ¥0.00/$0.00（缺数据显示 —、真实 0 显 0） */
    return zuMoney(v, rate, { guard: "dash" });
  }
  function zuUdPad2(n) { return n < 10 ? "0" + n : String(n); }
  function zuUdParseLocalDate(s, nextDay) {   /* YYYY-MM-DD → 本地自然日零点（nextDay=true 为次日零点；与「今天」预设同口径，避免 UTC+8 偏移 8 小时与 DST 错位） */
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
    if (!m) return NaN;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return NaN;
    if (nextDay) dt.setDate(dt.getDate() + 1);
    return dt.getTime();
  }
  function zuUdDateInput(ms, prevDay) {   /* 毫秒 → <input type=date> 的本地 YYYY-MM-DD（prevDay=true 用日历回退一日，免 DST 偏移） */
    if (!zuUdIsMs(ms)) return "";
    try {
      var dt = new Date(ms);
      if (prevDay) dt.setDate(dt.getDate() - 1);
      return dt.getFullYear() + "-" + zuUdPad2(dt.getMonth() + 1) + "-" + zuUdPad2(dt.getDate());
    } catch (e) { return ""; }
  }
  function zuUdStamp(ms, timeOnly) {
    if (!(typeof ms === "number" && isFinite(ms) && ms > 0)) return "—";   /* 后端对缺失时刻归 0（缺失≠0）：显 —，不显 1970 */
    var s = zuStampValid(ms);
    if (!s) return "—";
    return timeOnly ? s.slice(11) : s.slice(5, 16);
  }
  function zuUdClearTimer() {
    if (zuUdDebounce) { try { clearTimeout(zuUdDebounce); } catch (e) { } zuUdDebounce = 0; }
    zuUdCancelPendingRender();
    var k;
    for (k in zuUdPending) {
      if (Object.prototype.hasOwnProperty.call(zuUdPending, k)) {
        try { clearTimeout(zuUdPending[k]); } catch (e2) { }
        delete zuUdPending[k];
      }
    }
  }
  function zuUdUnref(t) { try { if (t && typeof t.unref === "function") t.unref(); } catch (e) { } }
  function zuUdCancelPendingRender() {
    if (zuUdRenderTimer) { try { clearTimeout(zuUdRenderTimer); } catch (e) { } zuUdRenderTimer = 0; }
    zuUdRenderPending = false;
  }
  function zuUdRenderAfterQuery() {
    if (!zuUdOpen) return;
    if (zuUdComposing && zuUdRefs && zuUdRefs.qin) { zuUdRenderPending = true; return; }
    zuUdRender();
  }
  function zuUdFlushPendingRender() {
    if (!zuUdRenderPending || zuUdRenderTimer) return;
    zuUdRenderTimer = setTimeout(function () {
      zuUdRenderTimer = 0;
      if (zuUdOpen && zuUdRenderPending && !zuUdComposing) zuUdRender();
    }, 0); /* 留到下一任务，先接收 compositionend 后可能紧跟的最终 input */
    zuUdUnref(zuUdRenderTimer);
  }
  function zuUdMyGen() { return typeof MY_GEN === "number" && MY_GEN > 0 ? MY_GEN : 0; }   /* 信封校验的跨代全等参数：0 = 无代际（切片沙箱），退回尾段匹配 */

  /* ---------- 每页签独立六态状态 ---------- */
  function zuUdTabInit(view) {
    var sorts = ZU_UD_SORTS[view] || [];
    var t = {
      view: view, st: "loading", reason: null, warnings: [], items: [],
      nextCursor: null, stack: [], totalCount: null, asOfMs: null,
      coverage: null, meta: null, rangeTotal: null,
      q: "", sort: sorts[0] || "", range: (zuUdKind === "today" ? "today" : "7d"), customFrom: null, customTo: null, loading: false,   /* §8.3：今日入口默认「今天」，其余范围默认最近 7 天 */
      chartFilter: null,
      fromMs: null, toMs: null,
      stale: false,            /* 在途请求被切离作废：页签里的数据相对当前控件（搜索 / 排序 / 范围）已过期，切回须重发 */
      rangeFallback: null      /* 自定义日期不完整 / 次序颠倒时的回退原因（"incomplete" | "order"），渲染端给注记 */
    };
    zuUdResolveRange(t);                                       /* F1①：打开时解析一次并冻结时间窗 */
    return t;
  }
  function zuUdTabsReset() {
    var defs = zuUdViews(), o = {}, i;
    for (i = 0; i < defs.length; i++) { if (defs[i] !== "turns") o[defs[i]] = zuUdTabInit(defs[i]); }
    zuUdTabs = o;
  }
  function zuUdTabState(view) {
    if (!zuUdTabs) zuUdTabsReset();
    if (!zuUdTabs[view]) zuUdTabs[view] = zuUdTabInit(view);
    return zuUdTabs[view];
  }
  /* 费用关：cost 页签的 fail-closed 壳（零请求）。切到 cost 页签、停在 cost 期间改范围 / 重试 / 翻页共用 */
  function zuUdCostOffApply(t) {
    t.loading = false;
    t.st = "unavailable";
    t.reason = "cost_off";
    t.warnings = [];
    t.items = [];
    t.stack = [null];
    t.nextCursor = null;
    t.totalCount = null;
    t.asOfMs = null;
    t.coverage = null;
    t.meta = null;
    t.rangeTotal = null;
    t.stale = false;
  }

  /* ---------- 请求组装 ---------- */
  function zuUdScopePayload(kindOverride, sidOverride) {
    var k = kindOverride || zuUdKind, s = zuUdScope || {};
    var sid = zuUdTrim(sidOverride != null ? sidOverride : (s.sessionId || ""), 120);   /* F-1：null 与 undefined 同待（主路径 fetch 传 null） */
    if (k !== "turn" && k !== "session") sid = "";           /* 非 turn/session scope 时 sessionId 必须为空 */
    var exactPath = k === "project" && s.chartProjectExact === true;
    var out = {
      kind: k,
      sessionId: sid,
      directory: k === "project" ? (exactPath ? s.directory : zuUdTrim(s.directory, Infinity)) : "",   /* 图表下钻保留路径原文，其余沿用清洗规则；长度由 core 校验 */
      projectId: k === "project" ? zuUdTrim(s.projectId || "", 120) : "",
      turnEndedMs: (k === "turn" && zuUdIsMs(s.turnEndedMs)) ? s.turnEndedMs : null
    };
    if (exactPath) out.chartProjectExact = true;
    if (k === "turn" && zuUdTab === "requests") {
      var t = zuUdTabState("requests");
      if (t.chartFilter && t.chartFilter.turnId) out.chartTurnId = t.chartFilter.turnId;
    }
    return out;
  }
  /* 解析时间范围并冻结进页签状态（Review F1①）：只在页签初始化 / 用户改范围时求值一次 Date.now()，
   * 之后 filters 每次读同一窗口——页缓存键（含 fromMs/toMs 规范串）在翻页期间恒定，上一页才能命中缓存 */
  function zuUdResolveRange(t) {
    t.rangeFallback = null;
    if (t.range === "custom") {
      if (!zuUdIsMs(t.customFrom) || !zuUdIsMs(t.customTo)) t.rangeFallback = "incomplete";   /* 只填了一格 / 清空了一格：回退 7 天窗并给注记，不静默 */
      else if (t.customFrom >= t.customTo) t.rangeFallback = "order";                          /* 开始日期不早于结束日期 */
      else {
        t.fromMs = t.customFrom;
        t.toMs = t.customTo;
        return;
      }
    }
    if (t.range === "today") {   /* §8.3：「今天」= [今日当地零点, 明日零点)——与后端给昨日对比的判定窗逐字一致；按本地日历推导，不用 86400000 整除 */
      var d0 = new Date();
      d0.setHours(0, 0, 0, 0);
      t.fromMs = d0.getTime();
      d0.setDate(d0.getDate() + 1);
      t.toMs = d0.getTime();
      return;
    }
    var days = t.range === "30d" ? 30 : (t.range === "90d" ? 90 : 7);
    var to = Date.now();
    t.toMs = to;
    t.fromMs = to - days * 86400000;
  }
  /* 预期 scopeKey：主进程冷接线 usageDetailScopeKey 同款确定格式（local:<kind>:<sid|directory|>），
   * 渲染端本地计算、逐回包严格相等校验（usage-detail-query.md §1.2「渲染端不匹配即丢弃」） */
  function zuUdExpectedScopeKey(kindOverride, sidOverride) {
    var sp = zuUdScopePayload(kindOverride, sidOverride);
    return "local:" + sp.kind + ":" + (sp.sessionId || sp.directory || "");
  }
  function zuUdFiltersOf(view) {
    var t = zuUdTabState(view);
    var scoped = zuUdKind === "turn" || zuUdKind === "session";   /* turn/session 忽略时间范围（范围控件隐藏） */
    /* sort 只在 core 白名单内发送（overview 白名单为空 → 空串缺席，zuUdBuildRequest 才不拒） */
    var f = { fromMs: null, toMs: null, q: "", model: "", sort: (ZU_UD_SORTS[view] || []).indexOf(t.sort) >= 0 ? t.sort : "" };
    if (!scoped) { f.fromMs = t.fromMs; f.toMs = t.toMs; }       /* F1①：读冻结窗口，翻页期间缓存键恒定 */
    if (view === "requests" || view === "models") f.q = zuUdTrim(t.q, 120);
    if (view === "requests" && t.chartFilter) {
      var chart = t.chartFilter;
      f.fromMs = chart.fromMs; f.toMs = chart.toMs; f.chartRange = true;
      f.model = chart.model || ""; f.provider = chart.provider || ""; f.agent = chart.agent || "";
      f.source = chart.source || "";   // v642.2（review F-R2-02）：来源筛选随图筛选透传
    }
    return f;
  }

  /* ---------- 页缓存与取数 ---------- */
  function zuUdCacheGet(view, filters, cursor) {
    if (!zuUdScopeKey || !zuUdCache) return null;
    var norm = null;
    try { norm = zuUdNormFilters(filters); } catch (e) { return null; }
    if (norm === null) return null;                              /* 规范串可为空串（全缺省筛选），只拒 null */
    try { return zuUdCache.get(zuUdCacheKey(zuUdScopeKey, view, norm, filters.sort, cursor || null)) || null; } catch (e2) { return null; }
  }
  function zuUdCachePut(view, filters, cursor, data) {
    if (!zuUdScopeKey || !zuUdCache) return;
    var norm = null;
    try { norm = zuUdNormFilters(filters); } catch (e) { return; }
    if (norm === null) return;
    try { zuUdCache.put(zuUdCacheKey(zuUdScopeKey, view, norm, filters.sort, cursor || null), data); } catch (e2) { }
  }
  function zuUdQuerySucceeded(data) {
    return !!data && data.ok === true && (data.status === "ready" || data.status === "partial" || data.status === "empty");
  }
  function zuUdQueryFailure(data) {
    if (data && data.ok === false && (data.status === "error" || data.status === "unavailable")) {
      return { status: data.status, reason: typeof data.reason === "string" && data.reason ? data.reason : "internal" };
    }
    return { status: "error", reason: "bad_output" };
  }
  /* 渲染端采纳：缓存命中与回包共用一条路（append=下一页续拼） */
  function zuUdAdopt(view, data, append, sentSeq) {
    var t = zuUdTabState(view);
    t.loading = false;
    t.st = data && (data.status === "ready" || data.status === "partial" || data.status === "empty" ||
      data.status === "unavailable" || data.status === "error") ? data.status : "error";
    t.reason = data && typeof data.reason === "string" && data.reason ? data.reason : null;
    t.warnings = data && Array.isArray(data.warnings) ? data.warnings : [];
    t.asOfMs = data && zuUdIsMs(data.asOfMs) ? data.asOfMs : null;          /* 缺键显 —，不读 undefined 当 0 */
    t.totalCount = data && typeof data.totalCount === "number" && isFinite(data.totalCount) ? data.totalCount : null;
    t.nextCursor = data && typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null;
    t.coverage = data && data.coverage && typeof data.coverage === "object" ? data.coverage : null;
    t.meta = data && data.meta && typeof data.meta === "object" ? data.meta : null;
    t.rangeTotal = data && data.meta && data.meta.rangeTotal && typeof data.meta.rangeTotal.total === "number" && isFinite(data.meta.rangeTotal.total) ? data.meta.rangeTotal.total : null;   /* 占比分母 = meta.rangeTotal.total（models 视图；此前读的是不存在的信封顶层 total） */
    var fresh = data && Array.isArray(data.items) ? data.items : [];
    t.items = append ? t.items.concat(fresh) : fresh;
    /* F1②：边界栈不在这里清——只由页控制器（zuUdPage/applyFilters/下钻）与「回到首页」锚定维护，
     * 否则回退一页后 Prev 永久禁用 */
    if (sentSeq !== undefined) t.seq = sentSeq;
    t.stale = false;
    zuUdRenderAfterQuery();
  }
  function zuUdSetErr(view, sentSeq, reason, status, meta) {
    if (!zuUdOpen || zuUdSess.stale(sentSeq)) return;
    var t = zuUdTabState(view);
    t.loading = false;
    t.st = status === "unavailable" ? "unavailable" : "error";
    t.reason = reason || "internal";
    t.warnings = [];
    t.meta = meta && typeof meta === "object" ? meta : null;
    zuUdRenderAfterQuery();
  }
  /* 发起一页：缓存命中直接采纳；未命中经 pluginRequest 入队（主进程 usage-detail-<view> 分支）。 */
  function zuUdFetch(view, cursor, append, kindOverride, sidOverride, onOpen, pushCursor) {
    var t = zuUdTabState(view);
    if (typeof stale === "function" && stale()) { t.loading = false; return; }   /* 热更旧代：不再发请求 */
    if (zuUdInvalid) { t.loading = false; return; }                             /* 切会话失效后零查询 */
    if (view === "cost" && !zuUdCostOn()) {                                      /* 费用关统一 fail-closed：改范围 / 重试 / 翻页同样零请求 */
      zuUdCostOffApply(t);
      if (zuUdOpen) zuUdRender();
      return;
    }
    var filters = zuUdFiltersOf(view);
    var seq = zuUdSess.current();
    t.loading = true;
    var hit = (!append && !onOpen) ? zuUdCacheGet(view, filters, cursor) : null;
    if (zuUdQuerySucceeded(hit)) {
      if (cursor == null) t.stack = [null];                      /* F1②：缓存回首页同样锚定边界栈 */
      zuUdAdopt(view, hit, false, seq);
      return;
    }
    if (zuUdOpen) zuUdRender();
    var req = null;
    try {
      req = zuUdBuildRequest(zuUdMyGen(), seq, view,
        zuUdScopePayload(kindOverride, sidOverride), filters, ZU_UD_LIMIT, cursor || null);
    } catch (e) { zuUdFail("build", e); }
    if (!req || typeof pluginRequest !== "function") { t.loading = false; zuUdSetErr(view, seq, "bad_request"); return; }
    var myRid = null;
    var pendKey = null;
    var settled = false;
    var settle = function (result) {
      if (settled) return;
      settled = true;
      if (pendKey !== null) { try { if (zuUdPending[pendKey]) { clearTimeout(zuUdPending[pendKey]); delete zuUdPending[pendKey]; } } catch (e0) { } }
      if (!zuUdOpen) return;
      if (zuUdSess.stale(seq)) return;                                   /* 关闭/切页签/改筛选后的旧回包拒收 */
      if (view === "cost" && !zuUdCostOn()) {                            /* 在途期间费用被关：回包不采纳（页脚计数一并清，与取数入口的闸同口径） */
        zuUdCostOffApply(t);
        if (zuUdOpen) zuUdRender();
        return;
      }
      if (result && typeof result.id === "string" && myRid !== null && result.id !== myRid) return;
      var env = null;
      try {
        /* 短回执（{ok:false,status,reason}）由 core 校验器直通保留 §7 枚举 reason；成功信封由主进程回显队列 id（pluginRequest 生成的 requestId 在入队时覆盖 core 构造的 id，
         * 冷接线 parsed.requestId = key 回显）：信封校验的 seq 参数取该 id 尾段数字，
         * 即 center 规格 §2.3「requestId+seq 双匹配」的传输层落地；本分片 seq 拒旧仍由 sess.stale 承担 */
        var ridS = String(myRid !== null ? myRid : "");
        var ridTail = ridS.slice(ridS.lastIndexOf("-") + 1);
        var envSeq = /^\d+$/.test(ridTail) ? Number(ridTail) : seq;
        env = zuUdValidateEnvelope(result, envSeq, view, zuUdScopeKey, zuUdMyGen());
      } catch (e1) { zuUdFail("env", e1); }
      if (!env || !env.ok) {
        zuUdSetErr(view, seq, env && env.reason ? env.reason : "bad_output");
        return;
      }
      var d = env.data;
      if (!zuUdQuerySucceeded(d)) {
        var failure = zuUdQueryFailure(d);
        zuUdSetErr(view, seq, failure.reason, failure.status,
          d && d.ok === false ? d.meta : null);
        return;
      }
      if (pushCursor) t.stack.push(pushCursor);
      zuUdCachePut(view, filters, cursor, d);
      zuUdAdopt(view, d, append, seq);
      if (!append && cursor == null) t.stack = [null];           /* F1②：仅回首页（cursor==null）时锚定边界栈 */
    };
    try {
      myRid = pluginRequest("usage-detail-" + view, req, settle);
    } catch (e2) { zuUdFail("req", e2); zuUdSetErr(view, seq, "spawn_failed"); return; }
    if (!settled) {
      pendKey = myRid !== null && myRid !== undefined ? myRid : ("_fb_" + (++zuUdFallbackSeq));
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        try { delete zuUdPending[pendKey]; } catch (e3) { }
        zuUdSetErr(view, seq, "timeout");                                /* 渲染端 12s 兜底（短于主进程 20s kill） */
      }, ZU_UD_REQ_MS);
      zuUdUnref(timer);
      try { zuUdPending[pendKey] = timer; } catch (e4) { }
    }
  }

  /* ---------- 会话页签行内展开：历史轮次（usage-detail-turns，scope 仅 session；v2 查询契约） ---------- */
  function zuUdTurnsReset(sid) {
    zuUdTurns = { sid: sid, st: "loading", reason: null, warnings: [], items: [], nextCursor: null, stack: [null], loading: true, appended: false };   /* 边界栈同主分页：stack[0] = 首页；appended = 行是否为跨页累积 */
  }
  function zuUdTurnsFetch(cursor, append, stack) {
    if (!zuUdTurns || zuUdInvalid) return;
    var sid = zuUdTurns.sid;
    if (append || stack) zuUdTurns.loading = true;
    else zuUdTurnsReset(sid);                                    /* 首次展开重置；翻页成功后才提交新边界 */
    if (typeof stale === "function" && stale()) { zuUdTurns.loading = false; return; }
    var seq = zuUdSess.current();
    if (zuUdOpen) zuUdRender();
    var req = null;
    try {
      req = zuUdBuildRequest(zuUdMyGen(), seq, "turns",
        zuUdScopePayload("session", sid), { fromMs: null, toMs: null, q: "", model: "", sort: "" }, ZU_UD_LIMIT, cursor || null);   /* Python 侧 turns sort 枚举为空：不发 sort（接缝提示） */
    } catch (e) { zuUdFail("build-turns", e); }
    if (!req) { zuUdTurns.st = "error"; zuUdTurns.reason = "bad_request"; zuUdTurns.loading = false; if (zuUdOpen) zuUdRender(); return; }
    var myRid = null;
    var pendKey = null;
    var settled = false;
    var settle = function (result) {
      if (settled) return;
      settled = true;
      if (pendKey !== null) { try { if (zuUdPending[pendKey]) { clearTimeout(zuUdPending[pendKey]); delete zuUdPending[pendKey]; } } catch (e0) { } }
      if (!zuUdOpen || !zuUdTurns || zuUdTurns.sid !== sid) return;
      if (zuUdSess.stale(seq)) return;
      if (result && typeof result.id === "string" && myRid !== null && result.id !== myRid) return;
      var env = null;
      try {
        var ridS = String(myRid !== null ? myRid : "");
        var ridTail = ridS.slice(ridS.lastIndexOf("-") + 1);
        var envSeq = /^\d+$/.test(ridTail) ? Number(ridTail) : seq;
        env = zuUdValidateEnvelope(result, envSeq, "turns", zuUdExpectedScopeKey("session", sid), zuUdMyGen());
      } catch (e1) { zuUdFail("env-turns", e1); }
      if (!env || !env.ok) { zuUdTurns.st = "error"; zuUdTurns.reason = env && env.reason ? env.reason : "bad_output"; zuUdTurns.loading = false; if (zuUdOpen) zuUdRender(); return; }
      var d = env.data;
      if (!zuUdQuerySucceeded(d)) {
        var failure = zuUdQueryFailure(d);
        zuUdTurns.st = failure.status; zuUdTurns.reason = failure.reason; zuUdTurns.loading = false;
        if (zuUdOpen) zuUdRender();
        return;
      }
      zuUdTurns.st = d && d.status ? d.status : "error";
      zuUdTurns.reason = d && typeof d.reason === "string" && d.reason ? d.reason : null;
      zuUdTurns.warnings = d && Array.isArray(d.warnings) ? d.warnings : [];
      zuUdTurns.items = append && zuUdTurns.items ? zuUdTurns.items.concat(Array.isArray(d.items) ? d.items : []) : (Array.isArray(d.items) ? d.items : []);
      zuUdTurns.appended = !!append;
      zuUdTurns.nextCursor = d && typeof d.nextCursor === "string" && d.nextCursor ? d.nextCursor : null;
      zuUdTurns.loading = false;
      if (!append && stack) zuUdTurns.stack = stack;
      if (append && cursor) zuUdTurns.stack.push(cursor);           /* 追加页成功才压栈（原先只在非追加时压，Prev 永久禁用） */
      if (zuUdOpen) zuUdRender();
    };
    try { myRid = pluginRequest("usage-detail-turns", req, settle); } catch (e2) { zuUdFail("req-turns", e2); zuUdTurns.st = "error"; zuUdTurns.reason = "spawn_failed"; zuUdTurns.loading = false; if (zuUdOpen) zuUdRender(); return; }
    if (!settled) {
      pendKey = myRid !== null && myRid !== undefined ? myRid : ("_fb_" + (++zuUdFallbackSeq));
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        try { delete zuUdPending[pendKey]; } catch (e3) { }
        if (!zuUdOpen || !zuUdTurns || zuUdTurns.sid !== sid || zuUdSess.stale(seq)) return;
        zuUdTurns.st = "error"; zuUdTurns.reason = "timeout"; zuUdTurns.loading = false;
        if (zuUdOpen) zuUdRender();
      }, ZU_UD_REQ_MS);
      zuUdUnref(timer);
      try { zuUdPending[pendKey] = timer; } catch (e4) { }
    }
  }

  /* ---------- 样式表（宿主语义 Token + 包装回退位；一次注入；由启动自清 #zu-ud-style 清旧代） ---------- */
  var ZU_UD_CSS =
    ".zu-ud-dlg{position:fixed;inset:0;z-index:var(--zu-ui-z-modal,2147483647);display:flex;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--zu-ui-c-bg,var(--color-background,#111)) 45%,transparent);-webkit-app-region:no-drag;color-scheme:light}" +
    "html.dark .zu-ud-dlg{color-scheme:dark}" +
    ".zu-ud-card{position:relative;display:flex;flex-direction:column;width:min(760px,calc(100vw - 32px));max-height:min(720px,calc(100vh - 32px));background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:12px;box-shadow:var(--zu-ui-sh-popover,0 12px 36px rgba(0,0,0,.4));overflow:hidden;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:var(--ui-font-size,14px);line-height:1.45}" +
    ".zu-ud-head{display:flex;align-items:center;gap:10px;padding:12px 14px 10px 16px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));flex:none}" +
    ".zu-ud-ico{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));color:var(--zu-ui-c-primary,var(--color-primary,#669df6))}" +
    ".zu-ud-ttw{min-width:0;flex:1 1 auto}" +
    ".zu-ud-tt{font-weight:600;font-size:calc(var(--ui-font-size,14px) + 1px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-ud-sub{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".zu-ud-hbtn{appearance:none;border:none;background:none;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));min-width:28px;height:28px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0 4px;flex:none;font-family:inherit}" +
    ".zu-ud-hbtn:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
    ".zu-ud-srow{display:flex;align-items:center;gap:8px;padding:8px 16px 0;flex:none;flex-wrap:wrap;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad))}" +
    ".zu-ud-src{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));white-space:nowrap}" +
    ".zu-ud-src.zu-ud-ua-legacy{color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));border-color:color-mix(in srgb,var(--zu-ui-c-warning,var(--color-warning,#d3a84c)) 55%,transparent)}" +
    ".zu-ud-tabs{display:flex;gap:2px;padding:0 10px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));flex:none;flex-wrap:wrap}" +
    ".zu-ud-tab{appearance:none;border:none;background:none;padding:8px 10px 7px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));font-size:calc(var(--ui-font-size,14px) - 1px);font-family:inherit;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap}" +
    ".zu-ud-tab:hover{color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
    ".zu-ud-tab[aria-selected=true]{color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-weight:600;border-bottom-color:var(--zu-ui-c-primary,var(--color-primary,#669df6))}" +
    ".zu-ud-fbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 16px 0;flex:none}" +
    ".zu-ud-in,.zu-ud-sel{background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:8px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-size:calc(var(--ui-font-size,14px) - 2px);font-family:inherit;padding:5px 8px;min-width:0;color-scheme:inherit}" +
    ".zu-ud-in{appearance:none;flex:1 1 150px;max-width:240px}" +
    ".zu-ud-sel{max-width:160px;cursor:pointer}" +
    ".zu-ud-sel option{background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}" +
    ".zu-ud-in:focus,.zu-ud-sel:focus,.zu-ud-btn:focus-visible,.zu-ud-hbtn:focus-visible,.zu-ud-tab:focus-visible,.zu-ud-linkbtn:focus-visible{outline:1px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-border,#888)));outline-offset:1px}" +
    ".zu-ud-body{flex:1 1 auto;min-height:0;overflow:auto;padding:12px 16px;container-type:inline-size;position:relative;scrollbar-width:thin}" +
    ".zu-ud-foot{flex:none;padding:7px 16px 9px;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));font-size:calc(var(--ui-font-size,14px) - 3px)}" +
    ".zu-ud-card button{font-family:inherit}" +
    ".zu-ud-btn{appearance:none;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));border-radius:8px;padding:4px 10px;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer;display:inline-flex;align-items:center;gap:5px;min-height:26px;white-space:nowrap}" +
    ".zu-ud-btn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.09)))}" +
    ".zu-ud-btn:disabled{opacity:.45;cursor:default;pointer-events:none}" +
    ".zu-ud-linkbtn{appearance:none;border:none;background:none;padding:0;color:var(--zu-ui-c-primary,var(--color-primary,#669df6));cursor:pointer;font-size:inherit;font-family:inherit;text-decoration:underline;text-underline-offset:2px}" +
    ".zu-ud-kpis{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}" +
    ".zu-ud-kpi{min-width:0;background:var(--zu-ui-c-surface,var(--color-card,rgba(255,255,255,.04)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:10px;padding:10px 12px}" +
    ".zu-ud-kpi-l{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));margin-bottom:3px}" +
    ".zu-ud-kpi-v{font-size:calc(var(--ui-font-size,14px) + 10px);font-weight:700;font-variant-numeric:tabular-nums;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".zu-ud-kpi-s{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));margin-top:3px;font-variant-numeric:tabular-nums}" +
    "@container (min-width:440px){.zu-ud-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}" +
    "@container (min-width:640px){.zu-ud-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}}" +
    ".zu-ud-tbl{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}" +
    ".zu-ud-tbl th{text-align:left;font-weight:600;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));padding:5px 6px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));font-size:calc(var(--ui-font-size,14px) - 2px);white-space:nowrap}" +
    ".zu-ud-tbl td{padding:5px 6px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));font-size:calc(var(--ui-font-size,14px) - 1px);vertical-align:top;white-space:nowrap}" +
    ".zu-ud-tbl td.zu-ud-txt{white-space:normal}" +
    ".zu-ud-tblwrap{max-width:100%;overflow-x:auto;scrollbar-width:thin}" +
    ".zu-ud-tbl tr:hover td{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))}" +
    ".zu-ud-cellsub{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));margin-top:2px;font-variant-numeric:tabular-nums;white-space:normal}" +
    ".zu-ud-narrow-sub{display:none}" +
    ".zu-ud-trend-share{min-width:72px}" +
    ".zu-ud-cov-row{display:flex;align-items:center;gap:8px;margin-bottom:3px;font-variant-numeric:tabular-nums}" +
    ".zu-ud-cov-lbl{flex:0 0 84px;white-space:nowrap}" +
    ".zu-ud-cov-pct{flex:0 0 46px;text-align:right;white-space:nowrap}" +
    ".zu-ud-costparts{display:flex;flex-wrap:wrap;column-gap:8px}" +
    ".zu-ud-costparts>span{white-space:nowrap}" +
    ".zu-ud-nw{white-space:nowrap}" +
    "@container (max-width:439px){.zu-ud-opt{display:none}}" +
    "@container (max-width:439px){.zu-ud-narrow-sub{display:block}}" +
    ".zu-ud-badge{display:inline-flex;align-items:center;padding:0 6px;border-radius:999px;font-size:calc(var(--ui-font-size,14px) - 3px);border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));white-space:nowrap}" +
    ".zu-ud-notebar{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));border-radius:8px;padding:6px 10px;margin-bottom:10px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad))}" +
    ".zu-ud-note{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));font-size:calc(var(--ui-font-size,14px) - 3px);margin-top:5px;line-height:1.5}" +
    ".zu-ud-empty{padding:26px 8px;text-align:center;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-ud-errline{padding:26px 8px;text-align:center;color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));font-size:calc(var(--ui-font-size,14px) - 1px)}" +
    ".zu-ud-skel{height:12px;border-radius:6px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));animation:zuUdPulse 1.4s ease-in-out infinite;margin:9px 0}" +
    "@keyframes zuUdPulse{0%{opacity:.45}50%{opacity:.95}100%{opacity:.45}}" +
    "@media (prefers-reduced-motion:reduce){.zu-ud-skel{animation:none}}";

  function zuUdEnsureStyle() {
    var doc = zuUdDoc();
    if (!doc || !doc.body) return;
    if (zuUdStyleEl && zuUdStyleEl.parentElement) return;
    var el = null;
    try { el = doc.getElementById("zu-ud-style"); } catch (e) { el = null; }
    if (!el || String(el.tagName).toUpperCase() !== "STYLE") {
      el = doc.createElement("style");
      el.id = "zu-ud-style";
      try { (doc.head || doc.body).appendChild(el); } catch (e2) { return; }
    }
    el.textContent = ZU_UD_CSS;
    zuUdStyleEl = el;
  }

  /* ---------- 弹框骨架 ---------- */
  function zuUdBuildShell() {
    var doc = zuUdDoc();
    zuUdRoot = zuUdEl("div", "zu-ud-dlg");
    zuUdRoot.setAttribute("role", "dialog");
    zuUdRoot.setAttribute("aria-modal", "true");
    zuUdRoot.setAttribute("aria-labelledby", "zu-ud-title");
    try { zuUdRoot.style.setProperty("-webkit-app-region", "no-drag"); } catch (e) { }
    try { zuUdRoot.style.display = "flex"; } catch (e0) { }   /* F-2：内联兜底，通知壳不依赖样式表时序 */
    zuUdRoot.addEventListener("mousedown", function (e) {
      if (e.target === zuUdRoot) zuUdClose();              /* 遮罩点击关闭 */
    });
    zuUdCard = zuUdEl("div", "zu-ud-card");
    zuUdRoot.appendChild(zuUdCard);
    doc.body.appendChild(zuUdRoot);
  }
  function zuUdKindTitle() {
    var i, d;
    for (i = 0; i < ZU_UD_KIND_TITLES.length; i++) {
      d = ZU_UD_KIND_TITLES[i];
      if (d[0] === zuUdKind) return zuUdL(d[1], d[2]);
    }
    return zuUdTrim(zuUdKind, 40);
  }
  function zuUdScopeDesc() {
    var s = zuUdScope || {};
    if (zuUdKind === "turn" || zuUdKind === "session") {
      var sid = zuUdTrim(s.sessionId || "", 120);
      return sid ? zuUdL("本机 · ", "local · ") + sid : zuUdL("本机", "local");
    }
    if (zuUdKind === "project") {
      var dir = zuUdTrim(s.directory || "", 80);
      return dir ? zuUdL("本机 · ", "local · ") + dir : zuUdL("本机", "local");
    }
    return zuUdL("本机", "local");
  }

  /* ---------- 渲染 ---------- */
    function zuUdUaCapableView(view) {
      /* v738：统一范围只覆盖这些页签；sessions/projects/turns/trend 是设计 legacy（非部署未完成） */
      return { overview: 1, requests: 1, models: 1, cost: 1, chart: 1, percentiles: 1 }[String(view || "")] === 1;
    }
  function zuUdRender() {
    var doc = zuUdDoc();
    if (!doc || !zuUdCard) return;
    zuUdCancelPendingRender();
    var keepScroll = 0;
    try { keepScroll = zuUdRefs && zuUdRefs.body ? zuUdRefs.body.scrollTop : 0; } catch (e0) { }
    var keepFocusKey = null, keepSelStart = null, keepSelEnd = null;
    try {
      var ae0 = doc.activeElement;
      if (ae0 && zuUdCard.contains && zuUdCard.contains(ae0) && typeof ae0.getAttribute === "function") {
        keepFocusKey = ae0.getAttribute("data-zu-ud-focus");
        if (keepFocusKey === "qin" && typeof ae0.selectionStart === "number") {
          keepSelStart = ae0.selectionStart;
          keepSelEnd = typeof ae0.selectionEnd === "number" ? ae0.selectionEnd : keepSelStart;
        }
      }
    } catch (eF0) { }
    while (zuUdCard.firstChild) zuUdCard.removeChild(zuUdCard.firstChild);
    zuUdComposing = false;                                      /* 整卡重绘卸载旧输入节点：复位组合态，避免新节点收不到 compositionend 而永久卡死输入 */
    var refs = { tabBtns: [], tablist: null };

    /* 标题行：范围标题 + 关闭按钮 */
    var head = zuUdEl("div", "zu-ud-head");
    var ico = zuUdEl("div", "zu-ud-ico");
    ico.appendChild(zuUdIcon("activity", 16));
    head.appendChild(ico);
    var ttw = zuUdEl("div", "zu-ud-ttw");
    var tt = zuUdEl("div", "zu-ud-tt", zuUdL("统计详情", "Usage details"));
    tt.id = "zu-ud-title";
    ttw.appendChild(tt);
    ttw.appendChild(zuUdEl("div", "zu-ud-sub", zuUdKindTitle()));
    head.appendChild(ttw);
    var xb = zuUdEl("button", "zu-ud-hbtn");
    xb.type = "button";
    xb.setAttribute("data-zu-ud-focus", "close");
    xb.setAttribute("aria-label", zuUdL("关闭", "Close"));
    xb.setAttribute("title", zuUdL("关闭", "Close"));
    xb.appendChild(zuUdIcon("x", 14));
    xb.addEventListener("click", function () { zuUdClose(); });
    refs.close = xb;
    head.appendChild(xb);
    zuUdCard.appendChild(head);

    /* scope 行：数据源「本机」/ 范围描述 */
    var srow = zuUdEl("div", "zu-ud-srow");
    srow.appendChild(zuUdEl("span", "zu-ud-src", zuUdScopeDesc()));
    /* 3.2（Issue #862）：统一口径注记——session/turn 范围按当前页签 meta.ua 如实标注
     * 「主 + 已确认子代理」或「仅主（统一统计未生效）」；legacy 回包无 ua 键=后者，
     * 不把 combined 卡与 main-only 明细混展。 */
    (function () {
      var kind = String(zuUdKind || "");
      if (kind !== "session" && kind !== "turn") return;
      var t = zuUdTabState(zuUdTab);
      if (!t || t.st === "loading" || !t.meta) return;
      var uaOn = t.meta.ua === true;
      /* v738：sessions/projects/turns/trend 等页签是设计上的 legacy（统一范围只覆盖
       * overview/requests/models/cost/chart/percentiles），不是部署未完成——不给重启误导 */
      var uaCapable = zuUdUaCapableView(t.view);
      var cov = (uaOn && kind === "turn" && typeof t.meta.coverage === "number" && isFinite(t.meta.coverage) && t.meta.coverage < 1)
        ? zuUdL("（已确认覆盖 " + Math.round(t.meta.coverage * 100) + "%）", " (confirmed coverage " + Math.round(t.meta.coverage * 100) + "%)") : "";
      /* v321/F06：按 uaScope 区分「本轮无子」「子代理归属未确认」「无归属证据」
       * 与真 legacy（旧 Python 无信号）——只有最后者才提示重启 */
      var sig = String(t.meta.uaScope || "");
      var legacyText = zuUdL("范围：仅主代理（统一统计未生效，完全重启后重试）", "Scope: main agent only (unified stats pending full restart)");
      var neutralText = zuUdL("范围：仅主代理", "Scope: main agent only");
      var offText = sig === "no-children" ? zuUdL("范围：仅主代理（本轮无子代理）", "Scope: main agent only (no subagents this turn)")
        : sig === "children-unconfirmed" ? zuUdL("范围：仅主代理（子代理归属未确认）", "Scope: main agent only (subagent attribution unconfirmed)")
        : sig === "no-part-evidence" ? zuUdL("范围：仅主代理（无子代理归属证据）", "Scope: main agent only (no attribution evidence)")
        : (uaCapable ? legacyText : neutralText);
      srow.appendChild(zuUdEl("span", "zu-ud-src" + (uaOn ? "" : " zu-ud-ua-legacy"),
        uaOn ? zuUdL("范围：主代理 + 已确认子代理" + cov, "Scope: main agent + confirmed subagents" + cov)
          : offText));
    })();
    if (zuUdPaneKey === "__invalid__") srow.appendChild(zuUdEl("span", null, zuUdL("（会话已切换，数据已失效）", "(session switched; data invalidated)")));
    zuUdCard.appendChild(srow);

    /* Tab 行：七页签（turn 范围省略趋势），role=tablist / aria-selected / roving tabindex */
    var tabs = zuUdEl("div", "zu-ud-tabs");
    tabs.setAttribute("role", "tablist");
    var i, d, btn;
    var tabDefs = zuUdVisibleTabs();                              /* 与 zuUdTabMove 的索引同源：refs.tabBtns[i] = 可见页签 i */
    for (i = 0; i < tabDefs.length; i++) {
      (function (def, idx) {
        var b = zuUdEl("button", "zu-ud-tab", zuUdL(def.zh, def.en));
        b.type = "button";
        b.setAttribute("role", "tab");
        b.id = "zu-ud-tab-" + def.id;
        b.setAttribute("data-zu-ud-focus", "tab-" + def.id);
        var on = zuUdTab === def.id;
        b.setAttribute("aria-selected", on ? "true" : "false");
        b.setAttribute("tabindex", on ? "0" : "-1");        /* roving tabindex：方向键在页签间移动 */
        b.setAttribute("aria-controls", "zu-ud-panel");
        if (def.id === "cost" && !zuUdCostOn()) {               /* 费用关：页签禁用态 + 提示（零请求）；每次渲染重建，重开即恢复 */
          b.disabled = true;
          b.setAttribute("aria-disabled", "true");
          b.title = zuUdL("费用显示已关闭", "Cost display is off");
        }
        b.addEventListener("click", function () { zuUdSwitchTab(def.id); });
        refs.tabBtns.push(b);
        tabs.appendChild(b);
      })(tabDefs[i], i);
    }
    refs.tablist = tabs;
    zuUdCard.appendChild(tabs);

    /* 筛选行：按页签（搜索 / 排序 / 时间范围；turn、session scope 隐藏时间范围） */
    var t = zuUdTabState(zuUdTab);
    var scoped = zuUdKind === "turn" || zuUdKind === "session";
    var fbar = zuUdEl("div", "zu-ud-fbar");
    if (zuUdTab === "requests" || zuUdTab === "models") {
      var qin = zuUdEl("input", "zu-ud-in");
      qin.type = "text";
      qin.value = t.q;
      qin.setAttribute("data-zu-ud-focus", "qin");
      qin.setAttribute("placeholder", zuUdL("搜索模型或供应商", "Search model or provider"));
      qin.setAttribute("aria-label", zuUdL("搜索模型或供应商", "Search model or provider"));
      qin.addEventListener("compositionstart", function () {
        if (!zuUdRefs || zuUdRefs.qin !== qin) return;
        zuUdComposing = true;
        if (zuUdDebounce) { try { clearTimeout(zuUdDebounce); } catch (e) { } zuUdDebounce = 0; }
      });
      qin.addEventListener("compositionend", function () {
        if (!zuUdRefs || zuUdRefs.qin !== qin) return;
        zuUdComposing = false;
        zuUdOnSearch(qin.value);
        zuUdFlushPendingRender();
      });
      qin.addEventListener("input", function (ev) {
        if (!zuUdRefs || zuUdRefs.qin !== qin) return;
        if (zuUdComposing || (ev && ev.isComposing)) { zuUdTabState(zuUdTab).q = typeof qin.value === "string" ? qin.value : ""; return; }
        zuUdOnSearch(qin.value);
      });
      refs.qin = qin;
      fbar.appendChild(qin);
    }
    if (zuUdTab === "requests" && t.chartFilter) {
      var cf = t.chartFilter;
      var details = [cf.model, cf.provider, cf.agent, cf.source].filter(Boolean).join(" · ");
      if (cf.fromMs || cf.toMs) details += (details ? " · " : "") + zuUdStamp(cf.fromMs) + " — " + zuUdStamp(cf.toMs);
      fbar.appendChild(zuUdEl("span", "zu-ud-chart-filter", zuUdL("图表筛选：", "Chart filter: ") + (details || zuUdL("所选时间", "selected time"))));
      var clearChart = zuUdEl("button", "zu-ud-hbtn", zuUdL("清除筛选", "Clear filter"));
      clearChart.type = "button";
      clearChart.addEventListener("click", function () { zuUdApplyFilters(function (tt) { tt.chartFilter = null; }); });
      fbar.appendChild(clearChart);
    }

    var sorts = ZU_UD_SORTS[zuUdTab] || [];
    if (sorts.length > 1) {
      var ssel = zuUdEl("select", "zu-ud-sel");
      ssel.setAttribute("data-zu-ud-focus", "sort");
      ssel.setAttribute("aria-label", zuUdL("排序", "Sort"));
      var sortLab = { time_desc: ["最新优先", "Newest first"], token_desc: ["用量优先", "Top usage"], requests_desc: ["请求优先", "Top requests"], last_desc: ["最近完成", "Recently active"] };
      for (i = 0; i < sorts.length; i++) {
        var opt = zuUdEl("option", null, zuUdL(sortLab[sorts[i]] ? sortLab[sorts[i]][0] : sorts[i], sortLab[sorts[i]] ? sortLab[sorts[i]][1] : sorts[i]));
        opt.value = sorts[i];
        ssel.appendChild(opt);
      }
      ssel.value = t.sort;
      ssel.addEventListener("change", function () { zuUdApplyFilters(function (tt) { tt.sort = ssel.value; }); });
      fbar.appendChild(ssel);
    }
    if (!scoped && !t.chartFilter) {
      var rsel = zuUdEl("select", "zu-ud-sel");
      rsel.setAttribute("data-zu-ud-focus", "range");
      rsel.setAttribute("aria-label", zuUdL("时间范围", "Time range"));
      var ranges = [["today", "今天", "Today"], ["7d", "最近 7 天", "Last 7 days"], ["30d", "最近 30 天", "Last 30 days"], ["90d", "最近 90 天", "Last 90 days"], ["custom", "自定义", "Custom"]];
      for (i = 0; i < ranges.length; i++) {
        var ro = zuUdEl("option", null, zuUdL(ranges[i][1], ranges[i][2]));
        ro.value = ranges[i][0];
        rsel.appendChild(ro);
      }
      rsel.value = t.range;
      rsel.addEventListener("change", function () {
        zuUdApplyFilters(function (tt) { tt.range = rsel.value; zuUdResolveRange(tt); });   /* F1①：改范围才重解时间窗 */
        if (rsel.value === "custom") zuUdRender();
      });
      fbar.appendChild(rsel);
      if (t.range === "custom") {
        var from = zuUdEl("input", "zu-ud-in zu-ud-date");
        from.type = "date";
        from.setAttribute("data-zu-ud-focus", "date-from");
        var to = zuUdEl("input", "zu-ud-in zu-ud-date");
        to.type = "date";
        to.setAttribute("data-zu-ud-focus", "date-to");
        /* 按本地自然日解析与回填（与「今天」和后端自然日桶一致；半开结束时间 customTo 回填前一日） */
        from.value = zuUdDateInput(t.customFrom, false);
        to.value = zuUdDateInput(t.customTo, true);
        var fb = t.rangeFallback;
        if (fb) fbar.appendChild(zuUdEl("span", "zu-ud-note", fb === "order" ? zuUdL("开始日期须早于结束日期，暂按最近 7 天统计", "Start date must be earlier than end date; showing the last 7 days for now") : zuUdL("自定义日期还没填完整，暂按最近 7 天统计", "Custom dates are incomplete; showing the last 7 days for now")));
        var df = function (inp, isFrom) {
          zuUdApplyFilters(function (tt) {
            var v = zuUdParseLocalDate(inp.value, !isFrom);
            var clean = isFinite(v) ? v : null;
            if (isFrom) tt.customFrom = clean;                                            /* 清空一格 = 置空（不留旧值）：交给 zuUdResolveRange 判不完整 */
            else tt.customTo = clean;                                                     /* 半开：截至本地次日零点（DST 安全） */
            zuUdResolveRange(tt);                                 /* F1①：自定义日期变更即重解并冻结 */
          });
        };
        from.addEventListener("change", function () { df(from, true); });
        to.addEventListener("change", function () { df(to, false); });
        fbar.appendChild(from);
        fbar.appendChild(to);
      }
    }
    if (zuUdInvalid) {                                           /* 切会话失效后筛选条整体禁用（请求侧另有 zuUdFetch 闸） */
      try {
        var ctrls = fbar.querySelectorAll("input,select");
        for (i = 0; i < ctrls.length; i++) ctrls[i].disabled = true;
      } catch (eF) { }
    }
    if (fbar.children.length) zuUdCard.appendChild(fbar);

    /* 内容区（滚动；aria-live=polite；data-state 承载六态）。局部变量名避开独立 body token：
     * 棘轮 root-selector 对 foo(body, …) 调用形态误报（已知盲区，不加基线条目） */
    var panel = zuUdEl("div", "zu-ud-body");
    panel.id = "zu-ud-panel";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-live", "polite");
    panel.setAttribute("aria-labelledby", "zu-ud-tab-" + zuUdTab);
    panel.setAttribute("data-state", t.loading ? "loading" : t.st);
    panel.setAttribute("aria-busy", t.loading ? "true" : "false");   /* F-3：loading 占位行 + aria-busy */
    /* 当前项目范围的项目页签：后端复用会话排行行形状（center 规格 §3.5），按会话列渲染 */
    var rv = (zuUdTab === "projects" && zuUdKind === "project") ? "sessions" : zuUdTab;
    if (zuUdTab === "overview") zuUdRenderOverview(panel, t);
    else zuUdRenderRows(panel, t, rv);
    refs.body = panel;
    zuUdCard.appendChild(panel);

    /* 页脚：分页 + 已加载 N 条 +（totalCount 在场才显「共 N 条」）+ 取数于 + 口径注记 */
    var foot = zuUdEl("div", "zu-ud-foot");
    var pager = zuUdEl("div");
    pager.style.display = "flex";
    pager.style.alignItems = "center";
    pager.style.gap = "8px";
    pager.style.flexWrap = "wrap";
    if (zuUdTab !== "overview") {
      var pb = zuUdEl("button", "zu-ud-btn", zuUdL("上一页", "Prev"));
      pb.type = "button";
      pb.disabled = t.stack.length <= 1;
      pb.addEventListener("click", function () { zuUdPage(-1); });
      pager.appendChild(pb);
      var nb = zuUdEl("button", "zu-ud-btn", zuUdL("下一页", "Next"));
      nb.type = "button";
      nb.disabled = !t.nextCursor || t.loading;
      nb.addEventListener("click", function () { zuUdPage(1); });
      pager.appendChild(nb);
    }
    if (ZU_UD_EXPORT_VIEWS.indexOf(zuUdTab) >= 0 && !(zuUdTab === "cost" && !zuUdCostOn()) && typeof zuUdExportColumns === "function" && t.items.length) {   /* 费用关：不对旧费用行给导出入口 */
      var cb = zuUdEl("button", "zu-ud-btn", zuUdL("导出 CSV", "Export CSV"));   /* P4：只导当前页签已加载行；overview/turns 无入口 */
      cb.type = "button";
      cb.addEventListener("click", function () { zuUdExportCurrent("csv"); });
      pager.appendChild(cb);
      var jb2 = zuUdEl("button", "zu-ud-btn", zuUdL("导出 JSON", "Export JSON"));
      jb2.type = "button";
      jb2.addEventListener("click", function () { zuUdExportCurrent("json"); });
      pager.appendChild(jb2);
      if (!zuUdCostOn()) pager.appendChild(zuUdEl("span", null, zuUdL("费用列未包含（费用显示已关闭）", "Cost columns omitted (cost display is off)")));   /* 规格 §2.4：费用关时按钮旁注记 */
    }
    pager.appendChild(zuUdEl("span", null, (zuUdTab === "overview" || t.st === "unavailable") ? "" : zuUdL("已加载 " + t.items.length + " 条", "Loaded " + t.items.length + " rows")));   /* 不可用态（费用关 / 切会话失效 / 范围不支持）不谈加载条数 */
    if (zuUdExportNote) pager.appendChild(zuUdEl("span", null, zuUdExportNote));   /* 导出被 5000 行上限截断时的界面提示（文件内不注明） */
    if (t.totalCount !== null) pager.appendChild(zuUdEl("span", null, zuUdL("共 " + t.totalCount + " 条", t.totalCount + " rows total")));
    if (t.asOfMs !== null) {
      var asOf = zuUdEl("span", null, zuUdL("取数于 " + zuUdStamp(t.asOfMs, true), "As of " + zuUdStamp(t.asOfMs, true)));
      asOf.title = zuUdStamp(t.asOfMs, false);
      pager.appendChild(asOf);
    }
    foot.appendChild(pager);
    foot.appendChild(zuUdEl("div", "zu-ud-note", zuUdL(
      "口径：详情按完成时刻半开区间 [start,end) 统计，四卡旧口径为闭区间，恰零点边界可能相差 ±1 行；失败/取消的请求不在详情计数内；预估费用按当前牌价估算，非账单。",
      "Scope: details bucket rows by completion time in half-open [start,end) windows; the legacy four-card totals use closed ranges and may differ by ±1 row at exact midnight boundaries. Failed/canceled requests are not counted; cost figures estimate at current list prices, not bills.")));
    zuUdCard.appendChild(foot);

    zuUdRefs = refs;
    try { panel.scrollTop = keepScroll; } catch (e1) { }
    if (keepFocusKey && zuUdCard && typeof zuUdCard.querySelector === "function") {
      try {
        var rEl = zuUdCard.querySelector('[data-zu-ud-focus="' + keepFocusKey + '"]');
        if (rEl && !rEl.disabled && typeof rEl.focus === "function") {
          rEl.focus();
          if (keepFocusKey === "qin" && keepSelStart !== null && typeof rEl.setSelectionRange === "function") {
            rEl.setSelectionRange(keepSelStart, keepSelEnd);
          }
        }
      } catch (eF1) { }
    }
  }

  /* ---------- 六态内容 ---------- */
  function zuUdWarningsBar(doc0, warnings) {
    var bars = null;
    var i, w, txt;
    for (i = 0; i < warnings.length; i++) {
      w = warnings[i];
      if (w === "index_unknown_fullscan" && zuUdIdxNoteShown) continue;   /* 每打开周期至多显示一次（v2） */
      try { txt = zuUdWarningText(w, zuUdL); } catch (e) { txt = ""; }
      if (!txt) continue;                                                  /* 未知枚举不渲染（绝不复述任意文本） */
      if (w === "index_unknown_fullscan") zuUdIdxNoteShown = true;
      if (!bars) { bars = zuUdEl("div", "zu-ud-notebar"); if (doc0.firstChild) doc0.insertBefore(bars, doc0.firstChild); else doc0.appendChild(bars); }
      else bars.appendChild(zuUdEl("span", null, " · "));   /* §8.3：行内分隔符——块级元素会让「·」独占一行 */
      bars.appendChild(zuUdEl("span", null, txt));
    }
    return bars;
  }
  function zuUdReasonLine(doc0, reason, fallbackZh, fallbackEn) {
    var txt = "";
    try { txt = typeof zuUdReasonText === "function" ? zuUdReasonText(reason, zuUdL) : ""; } catch (e) { txt = ""; }
    if (!txt) txt = zuUdL(fallbackZh, fallbackEn);
    var line = zuUdEl("div", "zu-ud-errline", txt);
    doc0.appendChild(line);
    return line;
  }
  function zuUdLoadingRows(doc0) {
    var i;
    for (i = 0; i < 6; i++) doc0.appendChild(zuUdEl("div", "zu-ud-skel"));
  }
  function zuUdMkTable(doc0, cols) {
    var wrap = zuUdEl("div", "zu-ud-tblwrap");    /* §8.3：装不下时表内横向滚动，不撑破内容区 */
    var tbl = zuUdEl("table", "zu-ud-tbl");
    var thead = zuUdEl("thead");
    var trh = zuUdEl("tr");
    var i;
    for (i = 0; i < cols.length; i++) {
      var cls = cols[i].cls || (cols[i].opt ? "zu-ud-opt" : null);
      var th = zuUdEl("th", cls, cols[i].lab);
      th.setAttribute("scope", "col");
      if (cols[i].sort) th.setAttribute("aria-sort", cols[i].sort);
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    tbl.appendChild(thead);
    var tbody = zuUdEl("tbody");
    tbl.appendChild(tbody);
    wrap.appendChild(tbl);
    doc0.appendChild(wrap);
    return tbody;
  }
  function zuUdRenderOverview(doc0, t) {
    if (t.loading) { zuUdLoadingRows(doc0); doc0.appendChild(zuUdPctRegion(t)); return; }
    if (t.st === "unavailable" || t.st === "error") {
      zuUdReasonLine(doc0, t.reason, "暂时无法获取统计详情", "Usage details are temporarily unavailable");
      if (t.st === "error") zuUdRetryBtn(doc0, t);
      doc0.appendChild(zuUdPctRegion(t));
      return;
    }
    if (t.st === "empty") { doc0.appendChild(zuUdEl("div", "zu-ud-empty", zuUdL("本范围内无已完成请求", "No completed requests in this range"))); doc0.appendChild(zuUdPctRegion(t)); return; }
    if (t.warnings && t.warnings.length) zuUdWarningsBar(doc0, t.warnings);   /* partial / ready+注记（v2：渲染只按 status） */
    var o = t.items && t.items[0] && typeof t.items[0] === "object" ? t.items[0] : {};
    var kpis = zuUdEl("div", "zu-ud-kpis");
    var isTurn = zuUdKind === "turn";
    var cost = zuUdCostOn();
    function kpi(lab, val, sub) {
      var c = zuUdEl("div", "zu-ud-kpi");
      c.appendChild(zuUdEl("div", "zu-ud-kpi-l", lab));
      c.appendChild(zuUdEl("div", "zu-ud-kpi-v", val));
      if (sub) c.appendChild(zuUdEl("div", "zu-ud-kpi-s", sub));
      kpis.appendChild(c);
    }
    var parts = [];
    if (typeof o.bareInput === "number" && isFinite(o.bareInput)) parts.push(zuUdL("裸输入 " + zuUdNum(o.bareInput), "bare " + zuUdNum(o.bareInput)));
    if (typeof o.cacheRead === "number" && isFinite(o.cacheRead)) parts.push(zuUdL("缓存读 " + zuUdNum(o.cacheRead), "cache read " + zuUdNum(o.cacheRead)));
    if (typeof o.cacheWrite === "number" && isFinite(o.cacheWrite)) parts.push(zuUdL("缓存写 " + zuUdNum(o.cacheWrite), "cache write " + zuUdNum(o.cacheWrite)));
    kpi(zuUdL("总用量", "Total tokens"), zuUdNum(o.total), parts.join(" · ") || null);
    kpi(zuUdL("输入", "Input"), zuUdNum(o.input), typeof o.cacheRead === "number" && isFinite(o.cacheRead) ? zuUdL("含缓存读原值 " + zuUdRaw(o.cacheRead), "incl. cache read " + zuUdRaw(o.cacheRead)) : null);
    var hasReas = typeof o.reasoning === "number" && isFinite(o.reasoning);
    var hasPure = typeof o.pureOutput === "number" && isFinite(o.pureOutput);
    /* center §3.1 完整构成：非思考输出 / 思考输出——两键齐备才拆（后端键 pureOutput / reasoning）；只有思考键时退回「含思考」 */
    var outSub = hasReas && hasPure ? zuUdL("非思考 " + zuUdNum(o.pureOutput) + " · 思考 " + zuUdNum(o.reasoning), "non-reasoning " + zuUdNum(o.pureOutput) + " · reasoning " + zuUdNum(o.reasoning))
      : (hasReas ? zuUdL("含思考 " + zuUdNum(o.reasoning), "incl. reasoning " + zuUdNum(o.reasoning))
      : (o.reasoning === null ? zuUdL("该模型不上报思考", "model does not report reasoning") : null));
    kpi(zuUdL("输出", "Output"), zuUdNum(o.output), outSub);
    kpi(zuUdL("请求次数", "Requests"), zuUdRaw(o.requests), null);
    kpi(zuUdL("轮数", "Turns"), zuUdRaw(o.turns), null);
    if (!isTurn) kpi(zuUdL("会话数", "Sessions"), zuUdRaw(o.sessions), null);
    /* 三个均值读后端 overview 行键 averageDurationMs / averageTtftMs / rateTps（此前读的是不存在的 avg* 键，三格恒「—」） */
    kpi(zuUdL("平均耗时", "Avg duration"), typeof o.averageDurationMs === "number" && isFinite(o.averageDurationMs) ? (o.averageDurationMs / 1000).toFixed(1) + "s" : "—", null);
    kpi(zuUdL("平均首字延迟", "Avg TTFT"), typeof o.averageTtftMs === "number" && isFinite(o.averageTtftMs) ? Math.round(o.averageTtftMs) + "ms" : "—", null);
    kpi(zuUdL("加权均速", "Weighted t/s"), typeof o.rateTps === "number" && isFinite(o.rateTps) && o.rateTps > 0 ? o.rateTps.toFixed(1) + " t/s" : "—", null);
    if (cost) kpi(zuUdL("预估费用", "Est. cost"), zuUdMoney(o.costEstUsd), zuUdL("当前牌价估算", "at current prices"));
    if (cost && t.meta && typeof t.meta.perTurnAvgCostUsd === "number" && isFinite(t.meta.perTurnAvgCostUsd)) {
      kpi(zuUdL("每轮平均费", "Avg cost / turn"), zuUdMoney(t.meta.perTurnAvgCostUsd), zuUdL("按当前牌价估算 · 有价轮均摊", "estimate at current prices · priced turns only"));   /* P4 §3.2：缺失≠0，键省略即不渲染 */
    }
    /* v642.3（review F-R1-05，G2 field→UI 可达）：A3 overview 派生键消费——键省略即不渲染
     * （缺失≠0 语义同上）；costPerMillion 是「已计价集合（exact+fuzzy）」口径，非全量均价 */
    kpi(zuUdL("平均 Token/请求", "Avg tokens / req"), typeof o.avgTokensPerRequest === "number" && isFinite(o.avgTokensPerRequest) ? zuUdRaw(o.avgTokensPerRequest) : "—", null);
    kpi(zuUdL("缓存命中率", "Cache hit"), typeof o.cacheHit === "number" && isFinite(o.cacheHit) ? (o.cacheHit * 100).toFixed(1) + "%" : "—", null);
    if (typeof o.reasoningShare === "number" && isFinite(o.reasoningShare)) {
      kpi(zuUdL("思考占比", "Reasoning share"), (o.reasoningShare * 100).toFixed(1) + "%", zuUdL("按上报", "as reported"));
    }
    if (cost && typeof o.costPerRequest === "number" && isFinite(o.costPerRequest)) {
      kpi(zuUdL("每请求均价", "Avg cost / req"), zuUdMoney(o.costPerRequest), zuUdL("按当前牌价估算", "estimate at current prices"));
    }
    if (cost && typeof o.costPerMillion === "number" && isFinite(o.costPerMillion)) {
      kpi(zuUdL("每百万 Token 单价", "Cost / M tokens"), zuUdMoney(o.costPerMillion), zuUdL("已计价集合（exact+fuzzy）", "priced set (exact+fuzzy) only"));
    }
    doc0.appendChild(kpis);
    if (t.coverage && (zuUdIsMs(t.coverage.firstMs) || zuUdIsMs(t.coverage.lastMs))) {
      var cov = zuUdEl("div", "zu-ud-note", zuUdL(
        "覆盖：" + zuUdStamp(t.coverage.firstMs, false) + " — " + zuUdStamp(t.coverage.lastMs, false),
        "Coverage: " + zuUdStamp(t.coverage.firstMs, false) + " — " + zuUdStamp(t.coverage.lastMs, false)));
      doc0.appendChild(cov);
    }
    if (typeof o.rateCoverage === "number" && isFinite(o.rateCoverage)) {   /* center §3.1：有效速度覆盖率（rated / unrated，usage_stats.aggregate_requests 同口径；键省略即不渲染） */
      var ratedTxt = typeof o.ratedRequests === "number" ? "（有效 " + zuUdRaw(o.ratedRequests) + " 次" + (typeof o.unratedRequests === "number" ? "，未评 " + zuUdRaw(o.unratedRequests) + " 次" : "") + "）" : "";
      var ratedEn = typeof o.ratedRequests === "number" ? " (" + zuUdRaw(o.ratedRequests) + " rated" + (typeof o.unratedRequests === "number" ? ", " + zuUdRaw(o.unratedRequests) + " unrated" : "") + ")" : "";
      doc0.appendChild(zuUdEl("div", "zu-ud-note", zuUdL("有效速度覆盖率 " + (o.rateCoverage * 100).toFixed(1) + "%" + ratedTxt, "Rated speed coverage " + (o.rateCoverage * 100).toFixed(1) + "%" + ratedEn)));
    }
    var notes = zuUdEl("div", "zu-ud-note", zuUdL(
      "说明：失败/取消的请求不在详情计数内；轮数按 (session_id, turn_id) 计，与四卡的轮数口径不同；思考输出随模型上报能力而定（Claude 系不上报，显 —）。",
      "Notes: failed/canceled requests are not counted; turns are keyed by (session_id, turn_id), which differs from the four-card definitions; reasoning output depends on model reporting (Claude-family models omit it, shown as —)."));
    doc0.appendChild(notes);
    doc0.appendChild(zuUdPctRegion(t));                        /* P4 §2：显式按钮按需触发，不进总览默认 */
  }
  /* P4 百分位区（规格裁决②：显式二次点击才发查询） */
  function zuUdPctRegion(t) {
    var wrap = zuUdEl("div", "zu-ud-pct");
    wrap.style.marginTop = "12px";
    var btn = zuUdEl("button", "zu-ud-btn", zuUdL("计算分布", "Compute distribution"));
    btn.type = "button";
    btn.disabled = zuUdInvalid || !!(zuUdPct && zuUdPct.loading);   /* 在途禁重（单飞）；切会话失效后禁用 */
    if (zuUdInvalid) btn.title = zuUdL("会话已切换，数据已失效", "Session switched; data invalidated");
    btn.addEventListener("click", function () { zuUdPctFetch(); });
    wrap.appendChild(btn);
    if (!zuUdPct) return wrap;
    if (zuUdPct.loading) {
      wrap.appendChild(zuUdEl("div", "zu-ud-note", zuUdL("计算中…", "Computing…")));
      var i0;
      for (i0 = 0; i0 < 3; i0++) wrap.appendChild(zuUdEl("div", "zu-ud-skel"));
      return wrap;
    }
    if (zuUdPct.st === "unavailable" || zuUdPct.st === "error") {
      zuUdReasonLine(wrap, zuUdPct.reason, "暂时无法计算分布", "Distribution is temporarily unavailable");
      if (zuUdPct.meta && typeof zuUdPct.meta.candidateRows === "number" && isFinite(zuUdPct.meta.candidateRows)) {
        wrap.appendChild(zuUdEl("div", "zu-ud-note", zuUdL(
          "候选行 " + zuUdRaw(zuUdPct.meta.candidateRows) + " 超出采样上限，请缩小时间范围后重试。",
          "Candidate rows exceed the sampling cap; narrow the time range and retry.")));
      }
      return wrap;
    }
    if (zuUdPct.st === "empty") { wrap.appendChild(zuUdEl("div", "zu-ud-note", zuUdL("本范围内无已完成请求，无分布可算。", "No completed requests in this range."))); return wrap; }
    if (zuUdPct.warnings && zuUdPct.warnings.length) zuUdWarningsBar(wrap, zuUdPct.warnings);
    var tb = zuUdMkTable(wrap, [
      { lab: zuUdL("指标", "Metric") },
      { lab: zuUdL("P50", "P50") },
      { lab: zuUdL("P95", "P95") },
      { lab: zuUdL("有效样本 / 候选", "Samples / cand.") },
      { lab: zuUdL("覆盖率", "Coverage"), opt: 1 }
    ]);
    var names = { tps: ["速度 t/s", "Rate t/s"], ttft: ["首字延迟", "TTFT"], dur: ["耗时", "Duration"] };
    var i, r, tr, td;
    for (i = 0; i < zuUdPct.items.length; i++) {
      r = zuUdPct.items[i] || {};
      tr = zuUdEl("tr");
      var nm = names[r.metric] || [r.metric, r.metric];
      var isTps = r.metric === "tps";
      var fmt = function (v) {
        if (!(typeof v === "number" && isFinite(v))) return zuUdL("样本不足", "insufficient samples");   /* 门控 5/20 未过：键省略显「样本不足」，不显 0 */
        return isTps ? v.toFixed(1) + " t/s" : Math.round(v) + "ms";
      };
      td = zuUdEl("td", null, zuUdL(nm[0], nm[1]));
      tr.appendChild(td);
      td = zuUdEl("td", null, fmt(isTps ? r.p50Tps : r.p50Ms));
      tr.appendChild(td);
      td = zuUdEl("td", null, fmt(isTps ? r.p95Tps : r.p95Ms));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdRaw(r.sampleCount) + " / " + zuUdRaw(r.candidateCount));
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuPctOf(r.sampleCount, r.candidateCount));
      tr.appendChild(td);
      tb.appendChild(tr);
    }
    if (zuUdPct.meta && typeof zuUdPct.meta.rateCoverage === "number" && isFinite(zuUdPct.meta.rateCoverage)) {
      wrap.appendChild(zuUdEl("div", "zu-ud-note", zuUdL(
        "速度覆盖率 " + (zuUdPct.meta.rateCoverage * 100).toFixed(1) + "%（有效速度输出 ÷ 总输出）" + (zuUdPct.meta.coversApplied ? "；首块覆盖例外已应用" : "") + "。加权均速以总览为准。",
        "Rate coverage " + (zuUdPct.meta.rateCoverage * 100).toFixed(1) + "% (rated ÷ total output)" + (zuUdPct.meta.coversApplied ? "; first-token-covers applied" : "") + ". Weighted mean rate lives in Overview.")));
    }
    return wrap;
  }
  /* P4 百分位查询：显式触发；时间窗取总览页签冻结值（turn/session 忽略）；sort 必须缺席（白名单空） */
  function zuUdPctFetch() {
    if (!zuUdOpen || !zuUdSess || zuUdInvalid) return;            /* 切会话失效后零查询 */
    if (zuUdPct && zuUdPct.loading) return;                        /* 在途单飞：连点不再并发多条同 seq 请求（迟到旧包覆盖新值） */
    var ov = zuUdTabState("overview");
    var scoped = zuUdKind === "turn" || zuUdKind === "session";
    zuUdPct = { st: "loading", reason: null, warnings: [], items: [], meta: null, loading: true };
    var mine = zuUdPct;                                           /* 身份守卫：结算时状态已被替换 / 清空则丢弃 */
    var seq = zuUdSess.current();
    if (zuUdOpen) zuUdRender();
    var filters = { fromMs: scoped ? null : ov.fromMs, toMs: scoped ? null : ov.toMs, q: "", model: "", sort: "" };
    var req = null;
    try {
      req = zuUdBuildRequest(zuUdMyGen(), seq, "percentiles", zuUdScopePayload(), filters, ZU_UD_LIMIT, null);
    } catch (e) { zuUdFail("build-pct", e); }
    if (!req || typeof pluginRequest !== "function") { zuUdPct.st = "error"; zuUdPct.reason = "bad_request"; zuUdPct.loading = false; if (zuUdOpen) zuUdRender(); return; }
    var myRid = null;
    var pendKey = null;
    var settled = false;
    var settle = function (result) {
      if (settled) return;
      settled = true;
      if (pendKey !== null) { try { if (zuUdPending[pendKey]) { clearTimeout(zuUdPending[pendKey]); delete zuUdPending[pendKey]; } } catch (e0) { } }
      mine.loading = false;                                       /* 任何结算都复位在途：按钮不留永久禁用 */
      if (!zuUdOpen || zuUdPct !== mine) return;                 /* 作废路径（切离总览 / 改筛选 / 重试 / 下钻 / 失效）都已把 zuUdPct 置空或换新：迟到回包直接丢弃 */
      if (result && typeof result.id === "string" && myRid !== null && result.id !== myRid) return;
      var env = null;
      try {
        var ridS = String(myRid !== null ? myRid : "");
        var ridTail = ridS.slice(ridS.lastIndexOf("-") + 1);
        var envSeq = /^\d+$/.test(ridTail) ? Number(ridTail) : seq;
        env = zuUdValidateEnvelope(result, envSeq, "percentiles", zuUdExpectedScopeKey(), zuUdMyGen());
      } catch (e1) { zuUdFail("env-pct", e1); }
      zuUdPct.loading = false;
      if (!env || !env.ok) { zuUdPct.st = "error"; zuUdPct.reason = env && env.reason ? env.reason : "bad_output"; }
      else {
        var d = env.data;
        if (!zuUdQuerySucceeded(d)) {
          var failure = zuUdQueryFailure(d);
          zuUdPct.st = failure.status; zuUdPct.reason = failure.reason;
          zuUdPct.meta = d && d.ok === false && d.meta && typeof d.meta === "object" ? d.meta : null;
        } else {
          zuUdPct.st = d.status;
          zuUdPct.reason = typeof d.reason === "string" && d.reason ? d.reason : null;
          zuUdPct.warnings = Array.isArray(d.warnings) ? d.warnings : [];
          zuUdPct.items = Array.isArray(d.items) ? d.items : [];
          zuUdPct.meta = d.meta && typeof d.meta === "object" ? d.meta : null;
        }
      }
      if (zuUdOpen) zuUdRender();
    };
    try { myRid = pluginRequest("usage-detail-percentiles", req, settle); } catch (e2) { zuUdFail("req-pct", e2); zuUdPct.st = "error"; zuUdPct.reason = "spawn_failed"; zuUdPct.loading = false; if (zuUdOpen) zuUdRender(); return; }
    if (!settled) {
      pendKey = myRid !== null && myRid !== undefined ? myRid : ("_fb_" + (++zuUdFallbackSeq));
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        try { delete zuUdPending[pendKey]; } catch (e3) { }
        if (!zuUdOpen || zuUdPct !== mine || zuUdSess.stale(seq)) return;
        zuUdPct.st = "error"; zuUdPct.reason = "timeout"; zuUdPct.loading = false;
        if (zuUdOpen) zuUdRender();
      }, ZU_UD_REQ_MS);
      zuUdUnref(timer);
      try { zuUdPending[pendKey] = timer; } catch (e4) { }
    }
  }
  function zuUdRetryBtn(doc0, t) {
    var b = zuUdEl("button", "zu-ud-btn", zuUdL("重试", "Retry"));
    b.type = "button";
    b.addEventListener("click", function () {
      var tt = zuUdTabState(zuUdTab);
      tt.st = "loading";
      tt.reason = null;
      tt.stack = [];
      if (zuUdTab === "overview") zuUdPct = null;              /* 总览重来：在途 / 已算出的分布一并作废（同改筛选） */
      zuUdSess.next();
      zuUdFetch(zuUdTab, null, false, null, null, true);        /* 重试必须重新查询，不能命中先前首页缓存 */
    });
    var wrap = zuUdEl("div");
    wrap.style.textAlign = "center";
    wrap.style.padding = "10px 0 4px";
    wrap.appendChild(b);
    doc0.appendChild(wrap);
  }
  /* 牌价匹配层级文案（与四卡费用气泡同款；models / cost 两页签共用，不裸显 exact / fuzzy / default 枚举） */
  function zuUdTierText(tier) {
    return tier === "exact" ? zuUdL("精确牌价", "exact list price") : (tier === "fuzzy" ? zuUdL("近似牌价", "approximate match") : (tier === "default" ? zuUdL("默认牌价", "default fallback price") : ""));
  }
  function zuUdRowLabel(r, view) {
    var v = null;
    if (view === "models") v = r.modelId;
    else if (view === "sessions") v = r.title || r.sessionId;
    else if (view === "projects") {
      /* 后端行：name（项目名）/ projectKey={projectId,directoryKey}（身份回显对象，不能直接转字符串）/ unattributed=true（未归属桶）。
       * 显示名优先 name；缺 name 时退回目录键；未归属桶交下方统一兜底 */
      var pk = r.projectKey;
      v = r.name || (pk && typeof pk === "object" ? (pk.directoryKey || pk.projectId || "") : (typeof pk === "string" ? pk : "")) || r.directory || "";
    }
    else if (view === "cost") v = r.modelId;
    if (v === null || v === undefined || v === "") return view === "sessions" ? zuUdL("(无标题)", "(untitled)") : zuUdL("(未归属)", "(unlinked)");
    return String(v);
  }
  function zuUdRenderRows(doc0, t, view) {
    if (view === "cost" && !zuUdCostOn()) {                    /* 费用关：整个页签零请求零渲染（fail-closed） */
      doc0.appendChild(zuUdEl("div", "zu-ud-empty", zuUdL("费用显示已关闭", "Cost display is off")));
      doc0.appendChild(zuUdEl("div", "zu-ud-note", zuUdL(
        "可在状态条 ⚙ 设置 → 显示项里开启「预估费用」后再来查看分项费用。",
        "Turn on \"estimated cost\" under the gear menu → display items, then revisit this tab.")));
      return;
    }
    if (t.loading) { zuUdLoadingRows(doc0); return; }
    if (t.st === "unavailable" || t.st === "error") {
      zuUdReasonLine(doc0, t.reason, "暂时无法获取统计详情", "Usage details are temporarily unavailable");
      if (t.st === "error") zuUdRetryBtn(doc0, t);
      return;
    }
    if (t.st === "empty") { doc0.appendChild(zuUdEl("div", "zu-ud-empty", zuUdL("本范围内无已完成请求", "No completed requests in this range"))); return; }
    if (t.warnings && t.warnings.length) zuUdWarningsBar(doc0, t.warnings);
    var cost = zuUdCostOn();
    var i, r, tr, td, b;
    if (view === "requests") {
      var cols = [
        { lab: zuUdL("完成时间", "Completed"), sort: t.sort === "time_desc" ? "descending" : null },
        { lab: zuUdL("模型", "Model") },
        { lab: zuUdL("输入", "In") },
        { lab: zuUdL("输出", "Out") },
        { lab: zuUdL("合计", "Total"), sort: t.sort === "token_desc" ? "descending" : null },
        { lab: zuUdL("TTFT", "TTFT"), opt: 1 },
        { lab: zuUdL("速度", "t/s"), opt: 1 },
        { lab: zuUdL("耗时", "Dur"), opt: 1 }
      ];
      if (cost) cols.push({ lab: zuUdL("估价", "Est."), opt: 1 });
      cols.push({ lab: zuUdL("来源", "Source"), opt: 1 });
      var tb = zuUdMkTable(doc0, cols);
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        tr = zuUdEl("tr");
        td = zuUdEl("td", null, zuUdStamp(r.completedAt, false));
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-txt", zuUdTrim(r.modelId, 80) || "—");
        if (r.providerId) {   /* §8.3：长标识截短，全文进 title（原先整段显示，默认弹框宽度下副行折成三行把整行撑高） */
          var pid = zuUdTrim(r.providerId, 80);
          var psub = zuUdEl("div", "zu-ud-cellsub", zuUdShortId(pid));
          psub.title = pid;
          td.appendChild(psub);
        }
        var rNarrowParts = [];
        if (cost) rNarrowParts.push(zuUdMoney(r.costEstUsd));
        if (typeof r.rateTps === "number" && isFinite(r.rateTps) && r.rateTps > 0) rNarrowParts.push(r.rateTps.toFixed(1) + " t/s");
        var src = r.querySource === "main_turn" ? zuUdL("主轮", "main") : (r.querySource === "aux" ? zuUdL("辅助", "aux") : zuUdL("子代理", "sub"));
        rNarrowParts.push(src);
        var rNsub = zuUdEl("div", "zu-ud-cellsub zu-ud-narrow-sub", rNarrowParts.join(" · "));
        if (r.sessionId) {
          rNsub.appendChild(zuUdEl("span", null, " "));
          var njb = zuUdEl("button", "zu-ud-linkbtn", zuUdL("会话", "session"));
          njb.type = "button";
          (function (sid) { njb.addEventListener("click", function () { zuUdDrill(sid); }); })(String(r.sessionId));
          rNsub.appendChild(njb);
        }
        td.appendChild(rNsub);
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.input));
        if (typeof r.cacheRead === "number" && isFinite(r.cacheRead)) td.appendChild(zuUdEl("div", "zu-ud-cellsub zu-ud-nw", zuUdL("缓存读 " + zuUdNum(r.cacheRead), "cache " + zuUdNum(r.cacheRead))));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.output));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.total));   /* center §3.2：Token = 输入 / 输出 / 合计 */
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", typeof r.ttftMs === "number" && isFinite(r.ttftMs) && r.ttftMs > 0 ? Math.round(r.ttftMs) + "ms" : "—");
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", typeof r.rateTps === "number" && isFinite(r.rateTps) && r.rateTps > 0 ? r.rateTps.toFixed(1) : "—");
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", typeof r.genMs === "number" && isFinite(r.genMs) && r.genMs > 0 ? (r.genMs / 1000).toFixed(1) + "s" : "—");
        tr.appendChild(td);
        if (cost) {
          td = zuUdEl("td", "zu-ud-opt", zuUdMoney(r.costEstUsd));
          if (typeof r.tier === "string" && r.tier) td.title = zuUdTierText(r.tier) || zuUdTrim(r.tier, 20);
          tr.appendChild(td);
        }
        td = zuUdEl("td", "zu-ud-opt");
        td.appendChild(zuUdEl("span", "zu-ud-badge", src));
        if (r.sessionId) {
          td.appendChild(zuUdEl("span", null, " "));
          var jb = zuUdEl("button", "zu-ud-linkbtn", zuUdL("会话", "session"));
          jb.type = "button";
          (function (sid) { jb.addEventListener("click", function () { zuUdDrill(sid); }); })(String(r.sessionId));
          td.appendChild(jb);
        }
        tr.appendChild(td);
        tb.appendChild(tr);
      }
      return;
    }
    if (view === "models") {
      var mcols = [
        { lab: zuUdL("模型", "Model") },
        { lab: zuUdL("Token", "Tokens"), sort: t.sort === "token_desc" ? "descending" : null },
        { lab: zuUdL("请求", "Requests"), sort: t.sort === "requests_desc" ? "descending" : null },
        { lab: zuUdL("均速", "t/s"), opt: 1 },
        { lab: zuUdL("占比", "Share"), opt: 1 }
      ];
      if (cost) mcols.push({ lab: zuUdL("估价", "Est."), opt: 1 });
      var mtb = zuUdMkTable(doc0, mcols);
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        tr = zuUdEl("tr");
        td = zuUdEl("td", "zu-ud-txt");
        var subs = Array.isArray(r.providers) ? r.providers : (Array.isArray(r.subrows) ? r.subrows : []);
        if (subs.length) {
          var open = !!(zuUdExp && zuUdExp.key === String(r.modelId));
          b = zuUdEl("button", "zu-ud-linkbtn", (open ? "▾ " : "▸ ") + zuUdTrim(r.modelId, 80));
          b.type = "button";
          b.setAttribute("aria-expanded", open ? "true" : "false");
          (function (key) { b.addEventListener("click", function () { zuUdExp = zuUdExp && zuUdExp.key === key ? null : { key: key }; if (zuUdOpen) zuUdRender(); }); })(String(r.modelId));
          td.appendChild(b);
        } else {
          td.textContent = zuUdTrim(r.modelId, 80) || "—";
        }
        /* 行上的估价是全部供应商的费用合计；行上的 tier 只是首个供应商的层级——多个供应商且层级不一时，
         * 单写某一层会误导，改中性聚合文案（各供应商的层级在展开子行里） */
        var tierSet = {};
        for (var tsi = 0; tsi < subs.length; tsi++) if (subs[tsi] && typeof subs[tsi].tier === "string" && subs[tsi].tier) tierSet[subs[tsi].tier] = true;
        var mixedTiers = subs.length > 1 && Object.keys(tierSet).length > 1;
        if (typeof r.tier === "string" && r.tier) td.appendChild(zuUdEl("div", "zu-ud-cellsub", mixedTiers ? zuUdL("多供应商合计 · 各自牌价层级见展开", "sum across providers · per-provider tier in the expanded rows") : (zuUdTierText(r.tier) || zuUdTrim(r.tier, 20))));
        var mNarrowParts = [];
        if (cost) mNarrowParts.push(zuUdMoney(r.costEstUsd));
        if (typeof r.avgTps === "number" && isFinite(r.avgTps) && r.avgTps > 0) mNarrowParts.push(r.avgTps.toFixed(1) + " t/s");
        if (mNarrowParts.length) td.appendChild(zuUdEl("div", "zu-ud-cellsub zu-ud-narrow-sub", mNarrowParts.join(" · ")));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.total));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdRaw(r.requests));
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", typeof r.avgTps === "number" && isFinite(r.avgTps) && r.avgTps > 0 ? r.avgTps.toFixed(1) : "—");
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", t.rangeTotal !== null ? zuPctOf(r.total, t.rangeTotal) : "—");
        tr.appendChild(td);
        if (cost) {
          td = zuUdEl("td", "zu-ud-opt", zuUdMoney(r.costEstUsd));
          tr.appendChild(td);
        }
        mtb.appendChild(tr);
        if (subs.length && zuUdExp && zuUdExp.key === String(r.modelId)) {
          var j;
          for (j = 0; j < subs.length; j++) {
            var sr = subs[j] || {};
            tr = zuUdEl("tr");
            td = zuUdEl("td", "zu-ud-txt", "· " + zuUdTrim(sr.providerId, 80));
            if (cost) td.appendChild(zuUdEl("div", "zu-ud-cellsub zu-ud-narrow-sub", zuUdMoney(sr.costEstUsd)));
            tr.appendChild(td);
            td = zuUdEl("td", null, zuUdNum(sr.total));
            tr.appendChild(td);
            td = zuUdEl("td", null, zuUdRaw(sr.requests));
            tr.appendChild(td);
            td = zuUdEl("td", "zu-ud-opt", "—");
            tr.appendChild(td);
            td = zuUdEl("td", "zu-ud-opt", "—");
            tr.appendChild(td);
            if (cost) { td = zuUdEl("td", "zu-ud-opt", zuUdMoney(sr.costEstUsd)); tr.appendChild(td); }
            mtb.appendChild(tr);
          }
        }
      }
      return;
    }
    if (view === "sessions") {
      var scols = [
        { lab: zuUdL("会话", "Session") },
        { lab: zuUdL("Token", "Tokens"), sort: t.sort === "token_desc" ? "descending" : null },
        { lab: zuUdL("请求", "Requests"), sort: t.sort === "requests_desc" ? "descending" : null },
        { lab: zuUdL("轮数", "Turns"), opt: 1 }
      ];
      if (cost) scols.push({ lab: zuUdL("估价", "Est."), opt: 1 });
      scols.push({ lab: zuUdL("最近完成", "Last done"), opt: 1, sort: t.sort === "last_desc" ? "descending" : null });
      var stb = zuUdMkTable(doc0, scols);
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        tr = zuUdEl("tr");
        td = zuUdEl("td", "zu-ud-txt");
        var isSub = !!(r.isSubagent === true || r.subagent === true || (typeof r.sessionId === "string" && r.sessionId.indexOf("sess_subagent_") === 0));   /* 后端标记键 isSubagent；会话号前缀兜底 */
        if (isSub) td.appendChild(zuUdEl("span", "zu-ud-badge", zuUdL("子代理", "sub")));
        var nb2 = zuUdEl("button", "zu-ud-linkbtn", zuUdRowLabel(r, "sessions"));
        nb2.type = "button";
        (function (sid) { nb2.addEventListener("click", function () { if (zuUdTurns && zuUdTurns.sid === sid) { zuUdTurns = null; if (zuUdOpen) zuUdRender(); } else { zuUdTurnsReset(sid); zuUdTurnsFetch(null, false); } }); })(String(r.sessionId || ""));   /* 收起要重渲染（原先只清状态，DOM 不收） */
        td.appendChild(nb2);
        var qbtn = zuUdEl("button", "zu-ud-linkbtn", zuUdL("请求", "requests"));
        qbtn.type = "button";
        (function (sid) { qbtn.addEventListener("click", function () { zuUdDrill(sid); }); })(String(r.sessionId || ""));
        td.appendChild(zuUdEl("span", null, " "));
        td.appendChild(qbtn);
        if (cost) td.appendChild(zuUdEl("div", "zu-ud-cellsub zu-ud-narrow-sub", zuUdMoney(r.costEstUsd)));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.total));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdRaw(r.requests));
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", zuUdRaw(r.turns));
        tr.appendChild(td);
        if (cost) { td = zuUdEl("td", "zu-ud-opt", zuUdMoney(r.costEstUsd)); tr.appendChild(td); }
        td = zuUdEl("td", "zu-ud-opt", zuUdStamp(r.lastAt, false));
        tr.appendChild(td);
        stb.appendChild(tr);
        if (zuUdTurns && zuUdTurns.sid === String(r.sessionId || "")) {
          tr = zuUdEl("tr");
          td = zuUdEl("td", "zu-ud-txt");
          td.colSpan = scols.length;
          td.appendChild(zuUdRenderTurns(td, zuUdTurns));
          tr.appendChild(td);
          stb.appendChild(tr);
        }
      }
      return;
    }
    if (view === "projects") {
      var pcols = [
        { lab: zuUdL("项目", "Project") },
        { lab: zuUdL("Token", "Tokens"), sort: t.sort === "token_desc" ? "descending" : null },
        { lab: zuUdL("请求", "Requests"), sort: t.sort === "requests_desc" ? "descending" : null }
      ];
      if (cost) pcols.push({ lab: zuUdL("估价", "Est."), opt: 1 });
      var ptb = zuUdMkTable(doc0, pcols);
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        tr = zuUdEl("tr");
        td = zuUdEl("td", "zu-ud-txt", zuUdRowLabel(r, "projects"));
        if (r.unattributed === true || r.unlinked === true) td.appendChild(zuUdEl("div", "zu-ud-cellsub", zuUdL("未归属桶：父链无法归到已知项目", "Unlinked bucket: no known project on the parent chain")));
        if (cost) td.appendChild(zuUdEl("div", "zu-ud-cellsub zu-ud-narrow-sub", zuUdMoney(r.costEstUsd)));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdNum(r.total));
        tr.appendChild(td);
        td = zuUdEl("td", null, zuUdRaw(r.requests));
        tr.appendChild(td);
        if (cost) { td = zuUdEl("td", "zu-ud-opt", zuUdMoney(r.costEstUsd)); tr.appendChild(td); }
        ptb.appendChild(tr);
      }
      return;
    }
    if (view === "trend") {                                    /* P4 §1：小时/日桶 · 细条 · 昨日同期对比，纯文本无 SVG */
      var bucketNote = t.meta && t.meta.bucket === "hour" ? zuUdL("小时桶", "Hourly buckets") : (t.meta && t.meta.bucket === "day" ? zuUdL("日桶", "Daily buckets") : "");
      if (bucketNote) doc0.appendChild(zuUdEl("div", "zu-ud-note", bucketNote + (t.meta && t.meta.tzName ? " · " + t.meta.tzName : "") + zuUdL("；未观测/未来桶不画 0，当前桶为进行中。", "; unobserved/future buckets are not drawn as 0; the current bucket is partial.")));
      var stLab = { observed: null, "explicit-zero": ["无数据", "no data"], missing: ["未观测", "unobserved"], partial: ["进行中", "running"] };
      var maxTotal = 0;
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        if (r.state !== "missing" && typeof r.total === "number" && isFinite(r.total) && r.total > maxTotal) maxTotal = r.total;
      }
      /* §8.3 / history §1.4：「对比昨日」列只在后端提供昨日对比（范围恰为今日自然日）时渲染——
       * 范围非今日时 compare 键缺席，逐行写「昨日无数据」会把「本范围不做对比」说成「昨天没有数据」 */
      var hasCmp = !!(t.meta && t.meta.compare === "yesterday_hourly");
      var trendCols = [
        { lab: zuUdL("时段", "Bucket") },
        { lab: zuUdL("Token", "Tokens") },
        { lab: zuUdL("分布", "Share"), opt: 1, cls: "zu-ud-opt zu-ud-trend-share" },
        { lab: zuUdL("请求", "Requests"), opt: 1 }
      ];
      if (hasCmp) trendCols.push({ lab: zuUdL("对比昨日", "vs yesterday"), opt: 1 });
      var tb2 = zuUdMkTable(doc0, trendCols);
      for (i = 0; i < t.items.length; i++) {
        r = t.items[i] || {};
        tr = zuUdEl("tr");
        td = zuUdEl("td", null, zuUdTrim(r.label, 40) || "—");
        var sl = stLab[r.state];
        if (sl) td.appendChild(zuUdEl("div", "zu-ud-cellsub", zuUdL(sl[0], sl[1])));
        tr.appendChild(td);
        td = zuUdEl("td", null, r.state === "missing" ? "—" : zuUdNum(r.total));
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt zu-ud-trend-share");
        if (r.state !== "missing" && typeof r.total === "number" && isFinite(r.total) && r.total > 0 && maxTotal > 0) {
          var bar2 = zuUdEl("div");
          bar2.style.height = "8px";
          bar2.style.borderRadius = "999px";
          bar2.style.background = "var(--zu-ui-c-primary,var(--color-primary,#669df6))";
          bar2.style.width = Math.max(2, Math.round(r.total / maxTotal * 100)) + "%";
          td.appendChild(bar2);
        } else td.textContent = "—";
        tr.appendChild(td);
        td = zuUdEl("td", "zu-ud-opt", zuUdRaw(r.requests));
        tr.appendChild(td);
        if (hasCmp) {
          td = zuUdEl("td", "zu-ud-opt");
          var cmp;
          if (r.compareTotal === undefined || r.compareTotal === null || r.compareState === "missing") cmp = zuUdL("昨日无数据", "no data yesterday");
          else if (!(typeof r.total === "number" && isFinite(r.total) && r.total > 0) || !(typeof r.compareTotal === "number" && isFinite(r.compareTotal) && r.compareTotal > 0)) cmp = "—";
          else {
            var pctv = (r.total - r.compareTotal) / r.compareTotal * 100;
            cmp = (pctv >= 0 ? "+" : "\u2212") + Math.abs(pctv).toFixed(0) + "%";
          }
          td.textContent = cmp;
          tr.appendChild(td);
        }
        tb2.appendChild(tr);
      }
      return;
    }
    /* P4 §3.1：匹配层级覆盖条（exact/fuzzy/default 的 Token 占比，细条 + 百分比） */
    var cov = t.meta && t.meta.pricingCoverage && typeof t.meta.pricingCoverage === "object" ? t.meta.pricingCoverage : null;
    if (cov && typeof cov.totalTokens === "number" && isFinite(cov.totalTokens) && cov.totalTokens > 0) {
      var covWrap = zuUdEl("div", "zu-ud-cov");
      covWrap.style.marginBottom = "10px";
      var covNames = [["exactTokens", "精确牌价", "Exact rates"], ["fuzzyTokens", "近似牌价", "Fuzzy rates"], ["defaultTokens", "默认牌价", "Default rates"]];
      for (var ci = 0; ci < covNames.length; ci++) {
        var tkv = cov[covNames[ci][0]];
        /* 数值门控：非有限 / 负值 / 缺键按 0，钳在 [0,1]，不落地 NaN% 或越界条 */
        var ratio = (typeof tkv === "number" && isFinite(tkv) && tkv >= 0) ? Math.min(tkv / cov.totalTokens, 1) : 0;
        var line = zuUdEl("div", "zu-ud-cov-row");
        line.appendChild(zuUdEl("span", "zu-ud-cov-lbl", zuUdL(covNames[ci][1], covNames[ci][2])));
        var track = zuUdEl("div");
        track.style.flex = "1 1 auto";
        track.style.height = "6px";
        track.style.borderRadius = "999px";
        track.style.background = "var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))";
        track.style.overflow = "hidden";
        var fill = zuUdEl("div");
        fill.style.height = "100%";
        fill.style.width = Math.round(ratio * 100) + "%";
        fill.style.background = "var(--zu-ui-c-primary,var(--color-primary,#669df6))";
        track.appendChild(fill);
        line.appendChild(track);
        line.appendChild(zuUdEl("span", "zu-ud-cov-pct", (ratio * 100).toFixed(1) + "%"));
        covWrap.appendChild(line);
      }
      if (typeof cov.defaultGroups === "number" && cov.defaultGroups > 0) {
        covWrap.appendChild(zuUdEl("div", "zu-ud-note", zuUdL(cov.defaultGroups + " 组未匹配牌价，按兜底均价估算（非精确）。", cov.defaultGroups + " groups without a matched price are estimated at fallback rates (not exact).")));
      }
      if (doc0.firstChild) doc0.insertBefore(covWrap, doc0.firstChild);
      else doc0.appendChild(covWrap);
    }
    /* cost：模型 × 供应商分组，Token 六列拆分 + 分项费用（费用关闭时不进入本分支——页签层拦截） */
    var ccols = [
      { lab: zuUdL("模型", "Model") },
      { lab: zuUdL("供应商", "Provider") },
      { lab: zuUdL("裸输入", "Bare in"), opt: 1 },
      { lab: zuUdL("缓存读", "Cache rd"), opt: 1 },
      { lab: zuUdL("缓存写", "Cache wr"), opt: 1 },
      { lab: zuUdL("非思考输出", "Output"), opt: 1 },
      { lab: zuUdL("思考", "Reasoning"), opt: 1 },
      { lab: zuUdL("Token 合计", "Total"), sort: "descending" },
      { lab: zuUdL("估价", "Est.") }
    ];
    var ctb = zuUdMkTable(doc0, ccols);
    for (i = 0; i < t.items.length; i++) {
      r = t.items[i] || {};
      tr = zuUdEl("tr");
      td = zuUdEl("td", "zu-ud-txt", zuUdTrim(r.modelId, 80) || "—");
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-txt");
      zuUdIdText(td, zuUdTrim(r.providerId, 80) || "—");
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuUdNum(r.bareInput));
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuUdNum(r.cacheRead));
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuUdNum(r.cacheWrite));
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuUdNum(r.pureOutput != null ? r.pureOutput : (r.reasoning == null ? r.output : undefined)));   /* 「非思考输出」= 后端 pureOutput；该行无思考（reasoning 键缺席）时后端省略 pureOutput，回退总输出（此时二者相等） */
      tr.appendChild(td);
      td = zuUdEl("td", "zu-ud-opt", zuUdNum(r.reasoning));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdNum(r.total));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdMoney(r.costEstUsd));
      /* center §3.6：每组输入 / 缓存 / 输出费用分项 + 合计；行带 tier 与牌价版本标注
       * （后端键 costInput / costCacheRead / costCacheWrite / costOutput / tier / priceVersion；键省略即不渲染，0 是有效值） */
      var costParts = [];
      if (typeof r.costInput === "number" && isFinite(r.costInput)) costParts.push(zuUdL("输入 ", "in ") + zuUdMoney(r.costInput));
      if ((typeof r.costCacheRead === "number" && isFinite(r.costCacheRead)) || (typeof r.costCacheWrite === "number" && isFinite(r.costCacheWrite))) {
        costParts.push(zuUdL("缓存 ", "cache ") + zuUdMoney((typeof r.costCacheRead === "number" ? r.costCacheRead : 0) + (typeof r.costCacheWrite === "number" ? r.costCacheWrite : 0)));
      }
      if (typeof r.costOutput === "number" && isFinite(r.costOutput)) costParts.push(zuUdL("输出 ", "out ") + zuUdMoney(r.costOutput));
      if (costParts.length) {   /* §8.3：分项各自整体不折行、分项间可换行 */
        var cpWrap = zuUdEl("div", "zu-ud-cellsub zu-ud-costparts");
        for (var cpi = 0; cpi < costParts.length; cpi++) cpWrap.appendChild(zuUdEl("span", null, costParts[cpi]));
        td.appendChild(cpWrap);
      }
      var tierTxt = zuUdTierText(r.tier);
      if (tierTxt) {   /* 层级与牌价版本各自整体不折行（同分项的排法） */
        var tpWrap = zuUdEl("div", "zu-ud-cellsub zu-ud-costparts");
        tpWrap.appendChild(zuUdEl("span", null, tierTxt));
        if (typeof r.priceVersion === "string" && r.priceVersion) tpWrap.appendChild(zuUdEl("span", null, zuUdTrim(r.priceVersion, 24)));
        td.appendChild(tpWrap);
      }
      tr.appendChild(td);
      ctb.appendChild(tr);
    }
  }
  function zuUdRenderTurns(host, tn) {
    var wrap = zuUdEl("div", "zu-ud-turns");
    wrap.appendChild(zuUdEl("div", "zu-ud-kpi-l", zuUdL("最近轮次", "Recent turns")));
    if (tn.loading) { zuUdLoadingRows(wrap); return wrap; }
    if (tn.st === "unavailable" || tn.st === "error") {
      zuUdReasonLine(wrap, tn.reason, "暂时无法获取轮次", "Turns are temporarily unavailable");
      return wrap;
    }
    if (tn.st === "empty") { wrap.appendChild(zuUdEl("div", "zu-ud-empty", zuUdL("本会话暂无已完成轮次", "No completed turns for this session"))); return wrap; }
    if (tn.warnings && tn.warnings.length) zuUdWarningsBar(wrap, tn.warnings);
    var cols = [{ lab: zuUdL("轮序（近→远）", "Turn (recent first)") }, { lab: zuUdL("完成时刻", "Completed") }, { lab: zuUdL("Token", "Tokens") }, { lab: zuUdL("请求", "Requests") }];
    var tb = zuUdMkTable(wrap, cols);
    var i, r, tr, td;
    var pageBase = tn.appended ? 0 : (Math.max(tn.stack.length, 1) - 1) * ZU_UD_LIMIT;
    for (i = 0; i < tn.items.length; i++) {
      r = tn.items[i] || {};
      tr = zuUdEl("tr");
      /* 轮序 = 「最近第 N 轮」：追加模式行号即全序列号；上一页重取（单页）按边界栈深度还原页偏移。
       * 后端行键 lastAt（完成时刻）/ total / requests；无独立序号键（userMessageId 只是身份锚，不展示） */
      td = zuUdEl("td", null, String(pageBase + i + 1));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdStamp(r.lastAt, false));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdNum(r.total));
      tr.appendChild(td);
      td = zuUdEl("td", null, zuUdRaw(r.requests));
      tr.appendChild(td);
      tb.appendChild(tr);
    }
    var bar = zuUdEl("div");
    bar.style.display = "flex";
    bar.style.gap = "8px";
    bar.style.paddingTop = "6px";
    var pb = zuUdEl("button", "zu-ud-btn", zuUdL("上一页", "Prev"));
    pb.type = "button";
    pb.disabled = tn.stack.length <= 1 || tn.loading;         /* 边界栈同主分页：stack[0] = 首页，长度 1 即已在首页 */
    pb.addEventListener("click", function () {
      if (!zuUdTurns || zuUdTurns.stack.length <= 1 || zuUdTurns.loading) return;
      var st = zuUdTurns.stack.slice();
      st.pop();
      zuUdTurnsFetch(st[st.length - 1] || null, false, st);  /* 回到上一页边界重取（非追加），栈沿用弹出后的 */
    });
    bar.appendChild(pb);
    var nb = zuUdEl("button", "zu-ud-btn", zuUdL("下一页", "Next"));
    nb.type = "button";
    nb.disabled = !tn.nextCursor || tn.loading;
    nb.addEventListener("click", function () { if (zuUdTurns && zuUdTurns.nextCursor) zuUdTurnsFetch(zuUdTurns.nextCursor, true); });
    bar.appendChild(nb);
    wrap.appendChild(bar);
    return wrap;
  }

  /* ---------- 交互动作 ---------- */
  function zuUdSwitchTab(view) {
    if (!zuUdOpen || view === zuUdTab) return;
    if (zuUdViews().indexOf(view) < 0) return;
    if (view === "trend" && zuUdKind === "turn") return;   /* P4：turn×trend 回 scope_unsupported，入口已隐藏 */
    if (zuUdDebounce) {                                        /* F3：切页签取消在途去抖。搜索词已改进页签状态但查询还没发出：同样标过期，切回按当前搜索词重取 */
      try { clearTimeout(zuUdDebounce); } catch (eD) { }
      zuUdDebounce = 0;
      zuUdTabState(zuUdTab).stale = true;
    }
    var tOff = zuUdTabState(zuUdTab);
    if (zuUdComposing) tOff.stale = true;                     /* 组合开始可能取消了旧去抖；切回须按搜索框当前词取数 */
    if (tOff.loading) {                                        /* 切离页签：其在途请求已被下面的 seq 递增作废——在途标志复位（否则切回时
                                                                 * 「在途不重发」恒成立、骨架永久卡死），并标记数据过期（被作废的可能是改搜索 / 排序 / 范围后的
                                                                 * 查询：旧 items 还在，切回若不重发，表与控件就对不上） */
      tOff.loading = false;
      tOff.stale = true;
    }
    if (zuUdTab === "overview" && zuUdPct && zuUdPct.loading) zuUdPct = null;   /* 切离总览：在途的分布计算一并作废（切回恢复可点，不留「计算中」冻结） */
    zuUdTab = view;
    zuUdTurns = null;                                        /* 切页签拒旧：展开态一并作废 */
    zuUdExportNote = "";                                     /* 切页签清上页签的导出提示 */
    zuUdSess.next();
    if (view === "cost") {
      var tc = zuUdTabState("cost");
      if (!zuUdCostOn()) {
        zuUdCostOffApply(tc);
        zuUdRender();
        return;                                               /* 费用关：零请求（fail-closed） */
      }
      if (tc.reason === "cost_off") {                         /* F4：费用重开——清旧壳转可取态，本次切换即重取 */
        tc.st = "loading";
        tc.reason = null;
        tc.warnings = [];
        tc.items = [];
        tc.stack = [null];
        tc.nextCursor = null;
        tc.loading = false;
      }
    }
    var t2 = zuUdTabState(view);
    if (t2.stale) {                                             /* 切回：在途查询曾被作废 → 按当前控件状态重取首页（回到第 1 页），不留与控件不一致的旧数据 */
      t2.stale = false;
      t2.stack = [null];
      t2.nextCursor = null;
      zuUdRender();
      zuUdFetch(view, null, false);
    } else if (!t2.loading && t2.st === "loading" && !t2.items.length) zuUdFetch(view, null, false);   /* 首查在途被作废过：在途不重发 */
    else zuUdRender();
  }
  function zuUdApplyFilters(mut) {
    if (!zuUdOpen) return;
    var t = zuUdTabState(zuUdTab);
    mut(t);
    t.stack = [null];
    t.nextCursor = null;
    zuUdTurns = null;
    zuUdExportNote = "";                                     /* 筛选变化清旧导出提示 */
    if (zuUdTab === "overview") zuUdPct = null;                /* 分布依赖总览的冻结时间窗：窗口 / 范围变了，旧分布随之作废 */
    zuUdSess.next();                                          /* 改筛选/排序：seq 递增拒旧 */
    zuUdFetch(zuUdTab, null, false);
  }
  function zuUdOnSearch(v) {
    if (typeof stale === "function" && stale()) return;          /* 热更旧代：不再排去抖 */
    var t = zuUdTabState(zuUdTab);
    t.q = typeof v === "string" ? v : "";
    var view = zuUdTab;
    if (zuUdDebounce) { try { clearTimeout(zuUdDebounce); } catch (e) { } }
    zuUdDebounce = setTimeout(function () {                    /* 300ms 渲染端去抖，仅打开期间存在（关闭即清） */
      zuUdDebounce = 0;
      if (!zuUdOpen || view !== zuUdTab) return;               /* F3：去抖句柄与页签绑定，切页签不串扰 */
      if (typeof stale === "function" && stale()) return;        /* 热更旧代：到点不再发请求（否则向共享队列推幽灵请求） */
      zuUdApplyFilters(function (tt) { tt.q = t.q; });
    }, 300);
    zuUdUnref(zuUdDebounce);
  }
  /* P4 导出：只导当前页签已加载行；费用关时列函数自动剥费用列；超 5000 行由导出分片截断（meta.note 承载说明） */
  function zuUdExportCurrent(fmt) {
    if (!zuUdOpen || typeof zuUdExportColumns !== "function") return;
    var view = zuUdTab;
    if (ZU_UD_EXPORT_VIEWS.indexOf(view) < 0) return;
    if (view === "cost" && !zuUdCostOn()) return;               /* 费用关：不导旧费用行 */
    var lv = (view === "projects" && zuUdKind === "project") ? "sessions" : view;   /* 当前项目范围的项目页签是会话行形状：导出按会话列 */
    var t = zuUdTabState(view);
    var rows = Array.isArray(t.items) ? t.items : [];           /* 行键原样传入：导出列按 startMs / endMs / label / state 取值 */
    if (view === "projects") {
      /* 不导路径原文（导出规格 G6）：projectKey 是 {projectId, directoryKey} 对象，directoryKey 是完整路径——只投影 projectId */
      rows = rows.map(function (r) {
        var pk = r && r.projectKey;
        return Object.assign({}, r, { projectId: pk && typeof pk === "object" ? pk.projectId : (typeof pk === "string" ? pk : undefined) });
      });
    }
    /* 导出里的 scopeKey 与文件名不带路径原文：project 范围的 scopeKey 含工作区目录，只留范围种类与安全会话号 */
    var esp = zuUdScopePayload();
    var exportScopeKey = "local:" + esp.kind + ":" + (esp.sessionId || "");
    var pv = null;
    for (var pi = 0; pi < rows.length; pi++) { if (rows[pi] && typeof rows[pi].priceVersion === "string" && rows[pi].priceVersion) { pv = rows[pi].priceVersion; break; } }   /* 牌价版本取行级键（cost 视图每行带；其它视图无则省略） */
    var fxr = zuUdFxRate();
    var cost = zuUdCostOn();
    var cols = zuUdExportColumns(lv, { cost: cost });
    if (!cols.length || !rows.length) return;
    var meta = {
      view: lv, scopeKey: exportScopeKey,
      asOfMs: t.asOfMs != null ? t.asOfMs : undefined,
      costEstimate: cost,
      warnings: Array.isArray(t.warnings) ? t.warnings.slice() : [],
      /* 3.2（Issue #862）：导出元信息标明归属口径（统一范围 vs 仅主），不冒充全量 */
      attribution: (t.meta && t.meta.ua === true)
        ? { scope: "main+confirmed-subagents", coverage: typeof t.meta.coverage === "number" ? t.meta.coverage : undefined }
        : ((zuUdKind === "session" || zuUdKind === "turn")
          ? (zuUdUaCapableView(t.view)
            ? { scope: "main-only",
                reason: (t && t.meta && t.meta.uaScope)
                  ? (t.meta.uaScope === "children-unconfirmed" ? "children-unconfirmed" : undefined)
                  : "unified-pending-restart" }
            : { scope: "main-only" })
          : undefined),
      pricing: cost ? { estimate: true, label: "current-estimate", priceVersion: pv || undefined, fx: fxr > 0 ? fxr : undefined } : undefined,   /* 无汇率 / 无牌价版本时省略键 */
      note: zuUdL("仅含当前已加载行；费用为当前牌价估算，非账单。", "Only currently loaded rows; costs are current-price estimates, not bills.")
    };
    var out = fmt === "json" ? zuUdExportJson(rows, cols, meta) : zuUdExportCsv(rows, cols, meta);
    var ok = zuUdTriggerDownload(zuUdExportFilename(lv, exportScopeKey, Date.now(), fmt === "json" ? "json" : "csv"), out.text, fmt === "json" ? ZU_UD_EXPORT_MIME_JSON : ZU_UD_EXPORT_MIME_CSV);
    if (ok === false) {
      zuUdExportNote = zuUdL("导出失败，浏览器未允许下载", "Export failed; download was blocked");
      if (zuUdOpen) zuUdRender();
      return;
    }
    zuUdExportNote = out && out.truncated ? zuUdL("已导出前 " + out.rowCount + " 行（共 " + rows.length + " 行，可缩小时间范围）", "Exported the first " + out.rowCount + " rows (of " + rows.length + " loaded); narrow the time range") : "";
    if (zuUdOpen) zuUdRender();                                 /* 截断只在界面提示（文件内不注明）；成功无截断则同步清旧提示 */
  }
  function zuUdPage(dir) {
    if (!zuUdOpen) return;
    var t = zuUdTabState(zuUdTab);
    if (!t.stack.length) t.stack = [null];                     /* 边界栈：stack[i] = 第 i+1 页的 keyset 边界（首页 null） */
    if (dir > 0) {
      if (!t.nextCursor || t.loading) return;
      var nc = t.nextCursor;
      zuUdTurns = null;                                          /* 翻页作废在途的行内轮次展开（seq 递增后其回包被拒，不清则骨架永久卡死；同改筛选） */
      zuUdSess.next();
      zuUdFetch(zuUdTab, nc, true, null, null, false, nc);       /* 成功回包才压边界栈，失败不留脏栈 */
    } else {
      if (t.stack.length <= 1) return;
      t.stack.pop();
      var c = t.stack[t.stack.length - 1] || null;             /* 回到上一页边界重取（缓存键含 cursor，LRU 未逐出即命中） */
      zuUdTurns = null;
      zuUdSess.next();
      zuUdFetch(zuUdTab, c, false);
    }
  }
  function zuUdDrill(sid) {
    if (!zuUdOpen || !sid) return;
    zuUdKind = "session";
    zuUdScope = { sessionId: sid, directory: "", projectId: "", turnEndedMs: null };
    zuUdScopeKey = zuUdExpectedScopeKey();                    /* 下钻换 scope：预期键随新 scope 重算 */
    zuUdTurns = null;
    zuUdExp = null;
    zuUdPct = null;
    zuUdExportNote = "";
    if (zuUdCache) zuUdCache.clear();
    if (zuUdTabs) { var k; for (k in zuUdTabs) { if (Object.prototype.hasOwnProperty.call(zuUdTabs, k)) { var t = zuUdTabs[k]; t.stack = [null]; t.nextCursor = null; t.items = []; t.st = "loading"; t.loading = false; t.stale = false; } } }
    zuUdTab = "requests";
    zuUdSess.next();
    zuUdRender();
    zuUdFetch("requests", null, false);
  }

  /* ---------- 键盘：Esc 分层 / Tab 圈 / roving 方向键 ---------- */
  function zuUdVisibleTabs() {                                 /* 当前范围实际渲染的页签（turn 省略 trend）；渲染与方向键共用同一份 */
    var out = [], i;
    for (i = 0; i < ZU_UD_TABS.length; i++) {
      if (ZU_UD_TABS[i].id === "trend" && zuUdKind === "turn") continue;   /* P4：单轮无时间分布，不渲染趋势入口 */
      out.push(ZU_UD_TABS[i]);
    }
    return out;
  }
  function zuUdTabDisabled(id) { return id === "cost" && !zuUdCostOn(); }   /* 费用关：cost 页签禁用态 */
  function zuUdFocusables() {
    var out = [];
    try {
      var list = zuUdCard.querySelectorAll("button,select,input");
      for (var i = 0; i < list.length; i++) {
        /* roving tabindex：未选中的页签 tabindex=-1，不进 Tab 圈（方向键才切页签），否则 Tab 会停在非选中页签上 */
        if (!list[i].disabled && !(typeof list[i].getAttribute === "function" && list[i].getAttribute("tabindex") === "-1")) out.push(list[i]);
      }
    } catch (e) { }
    return out;
  }
  function zuUdTrap(e) {
    var list = zuUdFocusables();
    if (!list.length) return;
    var ae = null;
    try { ae = zuUdDoc().activeElement; } catch (er) { }
    var idx = list.indexOf(ae);
    if (idx === -1) { e.preventDefault(); try { list[0].focus(); } catch (er2) { } return; }
    var n = list.length;
    var next = e.shiftKey ? (idx <= 0 ? n - 1 : idx - 1) : (idx >= n - 1 ? 0 : idx + 1);
    e.preventDefault();
    e.stopPropagation();
    try { list[next].focus(); } catch (er3) { }
  }
  function zuUdTabMove(k) {
    var list = zuUdVisibleTabs(), n = list.length, i = 0, j, guard = 0;   /* 按可见页签索引：与 refs.tabBtns 一一对应（全量索引在 turn 范围下会越界） */
    for (j = 0; j < n; j++) if (list[j].id === zuUdTab) i = j;
    if (k === "Home") i = 0;
    else if (k === "End") i = n - 1;
    else if (k === "ArrowLeft") i = (i - 1 + n) % n;
    else if (k === "ArrowRight") i = (i + 1) % n;
    var dir = k === "Home" ? 1 : (k === "End" ? -1 : (k === "ArrowLeft" ? -1 : 1));   /* 禁用页签不可聚焦：沿移动方向顺延；Home / End 落在禁用项时朝可用一侧找 */
    while (zuUdTabDisabled(list[i].id) && guard++ < n) i = (i + dir + n) % n;
    if (guard > n) return;                                     /* 全禁（不会发生）：原地不动 */
    zuUdSwitchTab(list[i].id);
    try { if (zuUdRefs && zuUdRefs.tabBtns[i]) zuUdRefs.tabBtns[i].focus(); } catch (e) { }
  }
  function zuUdOnKey(e) {
    if (typeof stale === "function" && stale()) {              /* 热更旧代：自卫清理后不再吞键 */
      zuUdDisposeAll();
      return;
    }
    if (!zuUdOpen) return;
    if (e && (e.isComposing || e.keyCode === 229)) return;      /* IME 组合态不抢键 */
    var k = e && e.key;
    if (k === "Escape") {
      e.preventDefault();
      e.stopPropagation();                                     /* 打开期间 Escape 归弹框：先内层展开后弹框 */
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      if (zuUdTurns || zuUdExp) { zuUdTurns = null; zuUdExp = null; zuUdRender(); }
      else zuUdClose();
      return;
    }
    if (k === "Tab") { zuUdTrap(e); return; }
    if (k === "ArrowLeft" || k === "ArrowRight" || k === "Home" || k === "End") {
      var tabs = zuUdRefs && zuUdRefs.tablist ? zuUdRefs.tablist : null;
      var ae = null;
      try { ae = zuUdDoc().activeElement; } catch (er) { }
      if (tabs && ae && tabs.contains && tabs.contains(ae)) { e.preventDefault(); zuUdTabMove(k); }
    }
  }
  function zuUdBindKey() {
    var doc = zuUdDoc();
    if (!doc || zuUdKeyBound) return;
    try { doc.addEventListener("keydown", zuUdOnKey, true); zuUdKeyBound = true; } catch (e) { zuUdFail("key", e); }
  }
  function zuUdUnbindKey() {
    var doc = zuUdDoc();
    if (!doc || !zuUdKeyBound) return;
    try { doc.removeEventListener("keydown", zuUdOnKey, true); } catch (e) { }
    zuUdKeyBound = false;
  }

  /* ---------- pane 归属观察：切会话失效（projTipKey 同构的 sid+工作区身份键） ---------- */
  function zuUdPaneKeyOf(root) {
    try {
      if (!root || !root.getAttribute) return "";
      var sid = root.getAttribute("data-session-id") || "";
      var idn = root.getAttribute("data-zusage-workspace-identity") || "";
      var rid = root.getAttribute("data-zusage-remote-session-id") || "";   /* 观察器已监听此属性，键必须一起拼（否则属性变了也不触发失效） */
      return sid + "|" + idn + "|" + rid;
    } catch (e) { return ""; }
  }
  function zuUdWatchPane(root) {
    zuUdUnwatchPane();
    if (typeof MutationObserver !== "function" || !root || !root.getAttribute) return;
    zuUdPaneRoot = root;
    zuUdPaneKey = zuUdPaneKeyOf(root);
    try {
      zuUdMo = new MutationObserver(function () {
        if (typeof stale === "function" && stale()) { zuUdUnwatchPane(); return; }
        if (!zuUdOpen || !zuUdPaneRoot) return;
        if (zuUdPaneRoot.isConnected === false) { zuUdInvalidateScope(); zuUdUnwatchPane(); return; }   /* pane 节点被宿主整体替换：属性观察看不到，由父节点 childList 触发复核；失效后断开，不再随兄弟节点增删重复失效 */
        var k = zuUdPaneKeyOf(zuUdPaneRoot);
        if (k && k !== zuUdPaneKey) zuUdInvalidateScope();
      });
      zuUdMo.observe(root, { attributes: true, attributeFilter: ["data-session-id", "data-zusage-workspace-identity", "data-zusage-remote-session-id"] });
      if (root.parentElement) { try { zuUdMo.observe(root.parentElement, { childList: true }); } catch (e2) { } }
    } catch (e) { zuUdMo = null; }
  }
  function zuUdUnwatchPane() {
    try { if (zuUdMo) zuUdMo.disconnect(); } catch (e) { }
    zuUdMo = null;
    zuUdPaneRoot = null;
  }
  function zuUdInvalidateScope() {
    zuUdUnwatchPane();                                         /* 失效后断开观察器，避免兄弟节点增删反复触发重绘 */
    zuUdPaneKey = "__invalid__";
    zuUdInvalid = true;                                        /* 之后所有查询入口零请求（各 fetch 入口的闸） */
    zuUdSess.next();                                          /* 在途回包按 seq 拒旧（主进程侧随窗 ≤2 并发挤杀 + 20s kill 兜底，无 cancel 通道） */
    if (zuUdCache) zuUdCache.clear();
    zuUdScopeKey = null;
    zuUdTurns = null;
    zuUdExp = null;
    zuUdPct = null;
    if (zuUdTabs) {
      var k;
      for (k in zuUdTabs) {
        if (Object.prototype.hasOwnProperty.call(zuUdTabs, k)) {
          var t = zuUdTabs[k];
          t.st = "unavailable";
          t.reason = "scope_mismatch";
          t.warnings = [];
          t.items = [];
          t.stack = [];
          t.nextCursor = null;
          t.loading = false;
          t.stale = false;
        }
      }
    }
    if (zuUdOpen) zuUdRender();
  }

  /* ---------- 打开 / 关闭 / 释放 ---------- */
  /* 前置不可用壳（v2：restart_required 是渲染端合成状态——旧主进程没有 usage-detail- 分支，请求都不发；
   * remote_scope 不偷查本地）。不发任何查询。 */
  function zuUdNoticeShell(reason) {
    var doc = zuUdDoc();
    if (!doc || !doc.body) return;
    zuUdEnsureStyle();
    if (!zuUdRoot || !zuUdRoot.parentElement) zuUdBuildShell();
    zuUdOpen = true;
    while (zuUdCard.firstChild) zuUdCard.removeChild(zuUdCard.firstChild);
    var head = zuUdEl("div", "zu-ud-head");
    var ico = zuUdEl("div", "zu-ud-ico");
    ico.appendChild(zuUdIcon("info", 16));
    head.appendChild(ico);
    var ttw = zuUdEl("div", "zu-ud-ttw");
    var tt = zuUdEl("div", "zu-ud-tt", zuUdL("统计详情", "Usage details"));
    tt.id = "zu-ud-title";
    ttw.appendChild(tt);
    ttw.appendChild(zuUdEl("div", "zu-ud-sub", zuUdKindTitle()));
    head.appendChild(ttw);
    var xb = zuUdEl("button", "zu-ud-hbtn");
    xb.type = "button";
    xb.setAttribute("aria-label", zuUdL("关闭", "Close"));
    xb.appendChild(zuUdIcon("x", 14));
    xb.addEventListener("click", function () { zuUdClose(); });
    head.appendChild(xb);
    zuUdCard.appendChild(head);
    var bd = zuUdEl("div", "zu-ud-body");
    bd.appendChild(zuUdEl("div", "zu-ud-errline", reason === "remote_scope"
      ? zuUdL("远程会话不支持本地统计详情", "Remote sessions do not support local usage details")
      : zuUdL("统计详情需完全重启 ZCode 后可用", "Usage details require a full restart of ZCode")));
    zuUdCard.appendChild(bd);
    zuUdRefs = { close: xb };
    try { xb.focus(); } catch (e) { }
  }
  function zuUdOpenDialog(scopeKind, scope, triggerEl, opts) {
    var doc = zuUdDoc();
    if (!doc || !doc.body) return;
    if (typeof window !== "undefined" && window.__zusageMobileMode === true) return;   /* 移动远控页无插件请求通道 */
    if (typeof stale === "function" && stale()) return;        /* 热更旧代不再开门 */
    if (zuUdScopes().indexOf(scopeKind) < 0) return;
    if (zuUdOpen) zuUdClose();
    zuUdKind = scopeKind;
    zuUdScope = scope && typeof scope === "object" ? scope : {};
    /* 远端 pane：fail-closed，不偷查本地（center 规格 §1.2；scope.remote / remoteSessionId 由入口派生） */
    var isRemote = false;
    try {
      /* 远端判定三层：入口派生的 remote 标记、远端会话号、身份 / 会话号本身的远端形态（兜底：弹框自身对远端身份 fail-closed） */
      isRemote = zuUdScope.remote === true || !!(zuUdScope.remoteSessionId && String(zuUdScope.remoteSessionId).trim()) ||
        /^remote:(?:ssh|wsl|docker|server):/.test(String(zuUdScope.sessionId || "")) ||
        !!(zuUdScope.identity && typeof REMOTE_IDENTITY_RE !== "undefined" && REMOTE_IDENTITY_RE.test(String(zuUdScope.identity)));
    } catch (e) { }
    if (isRemote) {
      zuUdCaptureOpener(doc, triggerEl);                       /* 先捕获入口再建壳：壳会把焦点移到关闭按钮，之后捕获就还不回入口了 */
      zuUdNoticeShell("remote_scope");
      if (!zuUdKeyBound) zuUdBindKey();
      return;
    }
    /* 能力探测：标记缺失（旧主进程）→ 不发请求；core 缺席（拼接异常兜底）→ 同壳降级 */
    if (!zuUdCapsOn() || !zuUdCoreReady()) {
      zuUdCaptureOpener(doc, triggerEl);
      zuUdNoticeShell("restart_required");
      if (!zuUdKeyBound) zuUdBindKey();
      return;
    }
    zuUdEnsureStyle();
    if (!zuUdRoot || !zuUdRoot.parentElement) zuUdBuildShell();
    var wasOpen = zuUdOpen;
    zuUdOpen = true;
    if (!zuUdOpener) zuUdCaptureOpener(doc, triggerEl);
    if (!zuUdSess) zuUdSess = zuUdCreateSession();
    zuUdSess.next();                                           /* 打开：seq 递增，上一轮全部在途作废 */
    zuUdScopeKey = zuUdExpectedScopeKey();                     /* 预期键本地重算，逐回包严格校验 */
    zuUdIdxNoteShown = false;
    zuUdTabsReset();
    /* v535直跳：只认两个值：trend（合法页签；turn 范围不支持则回默认）与 percentiles（非页签：落总览并自动触发一次分布查询）；
     * cost / turns / 非法值一律回默认——按全量视图枚举放行会让费用关仍发费用查询、turn×trend 照发、非页签视图跌进费用表 */
    var dv = opts && typeof opts.view === "string" ? opts.view : "";
    var jumpPct = false;
    if (dv === "requests" && opts && opts.chartFilter && typeof opts.chartFilter === "object") {
      var incoming = opts.chartFilter, valid = true, selected = {};
      ["model", "provider", "agent", "source"].forEach(function (key) {
        if (incoming[key] != null && (typeof incoming[key] !== "string" || incoming[key].length > 120)) valid = false;
        else if (incoming[key]) selected[key] = zuUdTrim(incoming[key], 120);
      });
      if (incoming.turnId != null) {
        if (zuUdKind !== "turn" || typeof incoming.turnId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(incoming.turnId)) valid = false;
        else selected.turnId = incoming.turnId;
      }
      ["fromMs", "toMs"].forEach(function (key) {
        if (incoming[key] != null && !zuUdIsMs(incoming[key])) valid = false;
        else if (incoming[key] != null) selected[key] = incoming[key];
      });
      if (selected.fromMs && selected.toMs && selected.fromMs >= selected.toMs) valid = false;
      if (valid) { zuUdTab = "requests"; zuUdTabState("requests").chartFilter = selected; }
      else zuUdTab = "overview";
    }
    else if (dv === "trend" && zuUdKind !== "turn") zuUdTab = "trend";
    else { zuUdTab = "overview"; jumpPct = dv === "percentiles"; }
    zuUdInvalid = false;
    zuUdExportNote = "";
    zuUdTurns = null;
    zuUdExp = null;
    zuUdPct = null;
    if (zuUdCache) zuUdCache.clear();
    zuUdCache = zuUdCreatePageCache(12);
    try { zuUdRoot.style.display = "flex"; } catch (e1) { }
    zuUdRender();
    if (!wasOpen && !zuUdKeyBound) zuUdBindKey();
    zuUdWatchPane(opts && opts.paneRoot ? opts.paneRoot : zuUdPaneRootOf(triggerEl));   /* 入口按钮在挂 body 的 tooltip 里，沿父链找不到 pane 根：由入口显式传入 */
    zuUdFetch(zuUdTab, null, false, null, null, true);   /* 直跳页签的首页查询 */
    if (jumpPct) zuUdPctFetch();                           /* 直跳分布：按规格「点击即算一次」 */
    try { if (zuUdRefs && zuUdRefs.close) zuUdRefs.close.focus(); } catch (e2) { }
  }
  function zuUdPaneRootOf(el) {
    try {
      var root = el;
      while (root && !(root.hasAttribute && root.hasAttribute("data-session-id"))) root = root.parentElement;
      return root || null;
    } catch (e) { return null; }
  }
  function zuUdCaptureOpener(doc, triggerEl) {
    zuUdOpener = null;
    zuUdTipRoot = null;
    try { if (doc.activeElement && doc.activeElement !== doc.body) zuUdOpener = doc.activeElement; } catch (e) { }
    if (triggerEl) {
      if (!zuUdOpener) zuUdOpener = triggerEl;
      var root = triggerEl;
      while (root && !(root.classList && root.classList.contains && (root.classList.contains("zusage-tip-root") || root.classList.contains("zusage-root")))) root = root.parentElement;
      zuUdTipRoot = root || null;
    }
  }
  function zuUdRestoreFocus() {
    var doc = zuUdDoc();
    var target = zuUdOpener && zuUdOpener.isConnected ? zuUdOpener : null;
    if (!target) {
      /* 入口已被宿主重渲染销毁：归还条根（tip 根 → 状态条根） */
      try {
        target = (zuUdTipRoot && zuUdTipRoot.isConnected ? zuUdTipRoot : null) ||
          doc.querySelector(".zusage-tip-root") || doc.querySelector(".zusage-root") || null;
      } catch (e) { }
    }
    if (target) { try { target.focus(); } catch (e2) { } }
    zuUdOpener = null;
    zuUdTipRoot = null;
  }
  function zuUdClose() {
    if (zuUdSess) zuUdSess.next();                             /* 关闭：在途回包全部作废 */
    zuUdOpen = false;
    zuUdUnbindKey();
    zuUdUnwatchPane();
    zuUdClearTimer();                                          /* 去抖 + 12s 兜底全部结算清理 */
    if (zuUdCache) zuUdCache.clear();
    zuUdCache = null;
    zuUdTabs = null;
    zuUdTurns = null;
    zuUdExp = null;
    zuUdPct = null;
    zuUdScopeKey = null;
    zuUdInvalid = false;
    zuUdExportNote = "";
    zuUdComposing = false;
    var doc = zuUdDoc();
    try { if (zuUdRoot && zuUdRoot.parentElement) zuUdRoot.remove(); } catch (e) { }
    zuUdRoot = null; zuUdCard = null; zuUdRefs = null;
    if (doc) zuUdRestoreFocus();
  }
  /* 释放（热更旧代自卫 / 测试显式调用）：摘监听、断观察、清定时器与 DOM */
  function zuUdDisposeAll() {
    if (zuUdSess) zuUdSess.next();
    zuUdOpen = false;
    zuUdUnbindKey();
    zuUdUnwatchPane();
    zuUdClearTimer();
    if (zuUdCache) zuUdCache.clear();
    zuUdCache = null;
    zuUdTabs = null;
    zuUdTurns = null;
    zuUdExp = null;
    zuUdPct = null;
    zuUdScopeKey = null;
    zuUdComposing = false;
    zuUdInvalid = false;
    zuUdExportNote = "";
    var doc = zuUdDoc();
    if (doc) {
      try { if (zuUdRoot && zuUdRoot.parentElement) zuUdRoot.remove(); } catch (e) { }
      try { if (zuUdStyleEl && zuUdStyleEl.parentElement) zuUdStyleEl.parentElement.removeChild(zuUdStyleEl); } catch (e2) { }
    }
    zuUdRoot = null; zuUdCard = null; zuUdRefs = null; zuUdStyleEl = null;
    zuUdOpener = null; zuUdTipRoot = null;
  }

  /* ---------- 门面（名字冻结，07 分片入口调用点） ---------- */
  var ZuUd = {
    v: 1,
    open: function (scopeKind, scope, triggerEl, opts) { return zuUdOpenDialog(scopeKind, scope, triggerEl, opts); },
    close: function () { return zuUdClose(); },
    isOpen: function () { return zuUdOpen === true && !!(zuUdRoot && zuUdRoot.parentElement); },
    disposeAll: function () { return zuUdDisposeAll(); }         /* 代际释放入口（03 分片 disposeOverlay 调用；测试显式调用） */
  };
  try { if (typeof window !== "undefined") window.__zusageUsageDetail = ZuUd; } catch (e) { }
