/* src/overlay/05-quota-model-usage-tip.js —— v756 套餐消费周期联动布局（Quota Usage Insights · 协议冻结 v1 §5）。
 * 加载位置：文件名字典序落在 05-quota-detail-dialog.js 与 06-instance-dom-and-styles.js 之间、外层 IIFE 内部；
 * 顶层零副作用（只有 var/function 声明）：对 quotaTip 本体的监听统一在首次可交互打开时惰性挂（zuMuEnsureWiring）。
 * 两套布局：quotaTipHTML 里 d.q.modelUsage.v===1（且模式非 team/info/unavailable）→ 本分片渲染；否则 legacy 输出逐字节不变。
 * 新布局：顶部额度行 ↔ 底部周期 Tab 双向联动、六宫格指标、独立价格行；行为合同（选择记忆、请求时机、
 * 签名幂等、保活、外点、Esc/键盘、清理）见协议 §5.4。请求 quota-detail-usage 的响应/缓存/代际守卫照 §4.1。
 * 颜色一律 Token 包装（写法复用 tests/overlay-ui-token-wraps.test.cjs 快照里已登记的内层回退，不新增形态）；
 * 全部选择器以 .zusage-quota-tip.zu-mu 起头，不动全局 .tip 规则。 */

var zuMuSelMem = new Map();   /* 选择记忆："sid|sourceId" → {gen, id}；generation 变化清该源条目（协议 §5.4.1） */
var zuMuCache = new Map();    /* 渲染端响应缓存：cacheKey → {at, result}；显示可用任意龄快照，重发按新鲜窗判定 */
var zuMuInflight = null;      /* 在途请求 {key}；同键不重发（600ms 对账与 showQuotaTip 重入共享） */
var zuMuHideTimer = 0;        /* 保活延迟关（260ms 锚点离开 / 120ms 浮层离开）单槽 */
var zuMuDocArmed = false;     /* 外点关闭的 document pointerdown(capture) 是否在挂 */
var zuMuWired = false;        /* quotaTip 本体委托监听只挂一次（innerHTML 重建不丢） */
var zuMuPointerSel = null;    /* pointerdown 已响应的按钮（键盘原生 click 去重） */
var zuMuPointerSelAt = 0;     /* QUI-U-03：pointerdown 时刻；click 去重只在 600ms 内同一元素生效 */
var zuMuCur = null;           /* 当前可交互打开的渲染上下文（= quotaTip.__zuMuPending 的引用） */
var ZU_MU_FRESH_MS = 15000;   /* 渲染端新鲜窗：与域内 FRESH_MS 同节奏，重开同键零请求 */
var ZU_MU_ESC_SUPPRESS_MS = 400; /* Esc 还焦后锚点 focus 开浮层的抑制窗（focus→show 是既有 chip 行为） */
var zuMuNeedFullSent = false;     /* QUI-C-08（v1.3 §4.3）：过期回执 → need-full-snapshot 有界标记（每打开周期一次，关闭时清） */
var zuMuEscSuppressUntil = 0, zuMuEscAnchor = null;
var ZU_MU_FAIL_MS = 10000;    /* 整包失败冷却窗（协议 §5.4.11 v1.2）：期间重开不重发起进程 */

/* ---------- 小工具（纯函数，供 VM 直测挂 window.__zuMuTest） ---------- */
function zuMuEsc(s) {   // 与 quotaTipHTML 的 esc 同实体集：& < > "（远程字符串一律过这里再进 innerHTML）
  return zuEsc(String(s == null ? "" : s), { gt: true, quote: true });
}
function zuMuNow() {   // 抑制窗计时：performance.now 不随夹具的 Date.now 冻结走（VM 沙箱 0 值回退 Date.now）
  try { if (typeof performance !== "undefined" && performance && typeof performance.now === "function") { var t = performance.now(); if (t > 0) return t; } } catch (e) { }
  return Date.now();
}
function zuMuPad2(n) { return (n < 10 ? "0" : "") + n; }
function zuMuSep(n) {   // 千分位（VM 沙箱 toLocaleString 结果随环境漂，手拼保持确定性）
  var s = String(n), out = "", i = 0;
  if (s.indexOf(".") >= 0) return s;
  for (i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s[i];
  }
  return out;
}
function zuMuFxRate() {   // 汇率来源与 07 分片 fmtMoney 同源：state.data.fx.rate（USD 内部值）；无效回 0 走 $ 原值
  if (typeof state === "undefined" || !state || !state.data) return 0;
  var fx = state.data.fx;
  return fx && typeof fx.rate === "number" && isFinite(fx.rate) && fx.rate > 0 ? fx.rate : 0;
}
function zuMuMoney(usd) {   // ≈ 前缀的折合价格文本；usd 非 number → null（调用方显 "—"）
  if (typeof usd !== "number" || !isFinite(usd)) return null;
  return "≈ " + zuMoney(usd, zuMuFxRate(), { dp: 2, guard: "none" });
}
function zuMuLangEn() {
  return typeof state !== "undefined" && state && state.lang === "en";
}
function zuMuReasonText(reason) {   // 协议 §5.4.11（v1.2 整包失败段）reason 文案映射；未知码给通用文案，不露内部码
  var en = zuMuLangEn();
  return {
    stats_disabled: L("本机统计已关闭", "Local usage stats are off"),
    local_disabled: L("本机调用记录已关闭", "Local call records are off"),
    remote_ledger: L("远端会话的账本不在本机", "The remote session ledger is not on this machine"),
    unknown_provider: L("额度源尚未就绪", "Quota source is not ready"),
    no_source: L("额度源尚未就绪", "Quota source is not ready"),
    source_not_ready: L("额度源尚未就绪", "Quota source is not ready"),
    restart_required: L("主进程完全重启后生效", "Takes effect after a full restart"),
    stale_generation: L("额度账号已切换，请重新打开", "Quota account changed, please reopen"),
    stale_period: L("额度周期已更新", "Quota period changed"),   // QUI-C-05：滚动周期跨 5 分钟桶，中性文案
    timeout: L("本机消费查询超时", "Local usage query timed out"),
    spawn_failed: L("本机用量库不可用", "Local usage ledger is unavailable"),
    db_unavailable: L("本机用量库不可用", "Local usage ledger is unavailable"),
    bad_output: L("本机消费查询失败", "Local usage query failed"),
    too_large: L("本机消费查询失败", "Local usage query failed"),
    internal: L("本机消费查询失败", "Local usage query failed"),
    busy: L("本机消费查询失败", "Local usage query failed"),
    bad_request: L("请求无效", "Invalid request")
  }[reason] || (en ? "Local usage query failed" : L("本机消费查询失败", "本机消费查询失败"));
}
function zuMuPeriodLabel(id) {   // 协议 §2.5 文案键（Tab 与联动行的共享标签表）
  var en = zuMuLangEn();
  return {
    fiveHour: L("5 小时", "5 hours"), daily: L("日额度", "Daily"), weekly: L("周额度", "Weekly"),
    monthly: L("月额度", "Monthly"), plan: L("套餐池", "Plan pool"), subscription: L("本套餐", "Plan period"),
    recent5h: L("近 5 小时", "Last 5 hours"), recent24h: L("近 24 小时", "Last 24 hours"),
    recent7d: L("近 7 天", "Last 7 days"), recent30d: L("近 30 天", "Last 30 days"),
    localSince: L("本地记录", "Local records"), today: L("今天", "Today"), thisMonth: L("本月", "This month"),
    all: L("全部记录", "All records"), keyLifetime: L("Key 累计", "Key lifetime")
  }[id] || id;
}
function zuMuWinLabel(key) {   // 窗口行取冻结设计稿用词（quota-chip-responsive「tooltip 保留全称」的本意是不把 chip 缩写（5时/7天/月）带进 tooltip；「周额度/月额度」是全称不是缩写，不违背该条）
  return {
    daily: L("日额度", "Daily"), fiveHour: L("5 小时窗口", "5-hour window"),
    weekly: L("周额度", "Weekly"), monthly: L("月额度", "Monthly"), plan: L("套餐池", "Plan pool")
  }[key] || key;
}
function zuMuTpsText(v) {   // 平均输出速度：1 位小数 + 千分位整数段；无效 → null（显 "—"）
  if (typeof v !== "number" || !isFinite(v) || v < 0) return null;
  var r = String(Math.round(v * 10) / 10);
  var dot = r.indexOf(".");
  var intPart = dot >= 0 ? r.slice(0, dot) : r, frac = dot >= 0 ? r.slice(dot) : "";
  return zuMuSep(intPart) + frac;
}
function zuMuPctText(rate) {   // cacheHitRate 0..1 → "89.2%"；无效 → null
  if (typeof rate !== "number" || !isFinite(rate) || rate < 0 || rate > 1) return null;
  return Math.round(rate * 1000) / 10 + "%";
}
function zuMuStamp(ms, withDate) {   // MM-DD HH:mm / HH:mm（本地时区；设计稿窗口行与范围行的粒度）
  var d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  var hm = zuMuPad2(d.getHours()) + ":" + zuMuPad2(d.getMinutes());
  return withDate ? zuMuPad2(d.getMonth() + 1) + "-" + zuMuPad2(d.getDate()) + " " + hm : hm;
}
function zuMuStampFull(ms) {   // yyyy-MM-dd HH:mm:ss（本地时区；v789 窗口行重置时刻全格式，用户指定）
  var d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + zuMuPad2(d.getMonth() + 1) + "-" + zuMuPad2(d.getDate()) + " " +
    zuMuPad2(d.getHours()) + ":" + zuMuPad2(d.getMinutes()) + ":" + zuMuPad2(d.getSeconds());
}
function zuMuStampMin(ms) {   // yyyy-MM-dd HH:mm（12-14 用户令：范围行时间去掉秒；其余时间仍全格式）
  var d = new Date(ms);
  if (isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + zuMuPad2(d.getMonth() + 1) + "-" + zuMuPad2(d.getDate()) + " " +
    zuMuPad2(d.getHours()) + ":" + zuMuPad2(d.getMinutes());
}
function zuMuSameDay(a, b) {
  var x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
/* ---------- v793 倒计时（纯函数；nowMs 可注入以便冻结时间单测） ---------- */
var ZU_MU_CD_SEC = 1000, ZU_MU_CD_MIN = 60000, ZU_MU_CD_HOUR = 3600000, ZU_MU_CD_DAY = 86400000;
var ZU_MU_CD_MAX_MS = 60000;   /* 单次调度上限：时钟被调整/休眠唤醒后至多 60s 自愈；仍是单次链，非 setInterval */
var ZU_MU_CD_MIN_MS = 200;     /* 调度下限：冻结时钟或整除边界不致紧循环 */
var zuMuNowOverride = null;    /* 仅测试：冻结倒计时的「现在」；生产恒 null → 真实 Date.now() */
function zuMuNowMs() { return typeof zuMuNowOverride === "number" && isFinite(zuMuNowOverride) ? zuMuNowOverride : Date.now(); }
function zuMuParseTime(v) {   // 数字毫秒原样；字符串先按原串解析（不先格式化再反解），失败才走 qTimeS 归一化兜底
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v !== "string" || !v) return null;
  var t = Date.parse(v);
  if (!isFinite(t)) { try { t = Date.parse(qTimeS(v)); } catch (e) { t = NaN; } }
  return isFinite(t) ? t : null;
}
function zuMuCountdown(resetAtMs, nowMs, en) {   // → { kind:"ok"|"due"|"none", text, nextMs }；nextMs=到下一次文本变化的毫秒
  var out = { kind: "none", text: "", nextMs: 0 };
  if (typeof resetAtMs !== "number" || !isFinite(resetAtMs)) return out;
  var now = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  var rem = resetAtMs - now;
  if (!isFinite(rem)) return out;
  if (rem <= 0) { out.kind = "due"; return out; }   // 到点：调用方给中性文案，不自行认定额度已恢复
  var d = Math.floor(rem / ZU_MU_CD_DAY), h = Math.floor((rem % ZU_MU_CD_DAY) / ZU_MU_CD_HOUR);
  var m = Math.floor((rem % ZU_MU_CD_HOUR) / ZU_MU_CD_MIN), s = Math.floor((rem % ZU_MU_CD_MIN) / ZU_MU_CD_SEC);
  var unit;
  if (d > 0) { out.text = en ? d + "d" + (h ? " " + h + "h" : "") : d + "天" + (h ? h + "小时" : ""); unit = ZU_MU_CD_HOUR; }
  else if (h > 0) { out.text = en ? h + "h" + (m ? " " + m + "m" : "") : h + "小时" + (m ? m + "分" : ""); unit = ZU_MU_CD_MIN; }   // 整小时不显「0分」
  else if (m > 0) { out.text = en ? m + "m" : m + "分"; unit = ZU_MU_CD_MIN; }
  else { out.text = Math.max(1, s) + (en ? "s" : "秒"); unit = ZU_MU_CD_SEC; }   // 不足 1 秒按 1 秒，不显 0
  out.kind = "ok";
  out.nextMs = Math.max(1, rem - Math.floor(rem / unit) * unit);   // 到下一档边界（文本变化点）
  return out;
}
function zuMuTimeTiers(ms, nowMs, en) {   // 绝对时间三档降级：full / short（同年 MM-DD HH:mm:ss）/ today（同日「今日 HH:mm:ss」）
  var full = zuMuStampFull(ms);
  if (!full) return { full: "", short: "", today: "" };
  var d = new Date(ms), n = new Date(typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now());
  var sameYear = d.getFullYear() === n.getFullYear();
  var sameDay = sameYear && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  var hms = zuMuPad2(d.getHours()) + ":" + zuMuPad2(d.getMinutes()) + ":" + zuMuPad2(d.getSeconds());
  var short = sameYear ? zuMuPad2(d.getMonth() + 1) + "-" + zuMuPad2(d.getDate()) + " " + hms : full;   // 跨年带年份防歧义
  var today = sameDay ? (en ? "Today " : "今日 ") + hms : short;
  return { full: full, short: short, today: today };
}
function zuMuRangeText(p, asOfMs) {   // 协议 §5.4.11 范围行：同日/跨日/开区间/无起点；等待刷新给专文案
  var en = zuMuLangEn(), dash = en ? " — " : L(" 至 ", " 至 ");
  if (p && p.available === false && p.reason === "awaiting_refresh") {
    return L("额度窗口已重置，等待刷新", "Quota window reset; waiting for refresh");
  }
  var start = p && typeof p.startAtMs === "number" ? p.startAtMs : null;
  var end = p && typeof p.endAtMs === "number" ? p.endAtMs : null;
  if (start == null) return L("本地记录以来", "since local records began");
  /* endAtMs 是未来边界（次日 0 点/下月 1 日/reset 时刻）时统计区间实为 [start, now) → 显「至今」；
   * 已结束的固定窗（endAtMs ≤ now）才显「至 MM-DD HH:mm」。now 取调用方传入的 asOf（夹具冻结时钟同值）。 */
  var nowMs = typeof asOfMs === "number" && asOfMs > 0 ? asOfMs : Date.now();
  if (end != null && end > nowMs) end = null;
  var sTxt = zuMuStampMin(start);   // 12-14 用户令：范围行时间到分为止（重置行/工具行/页脚仍全格式带秒）
  if (end == null) return sTxt + (en ? " — now" : L(" 至今", " — now"));
  return sTxt + dash + zuMuStampMin(end);
}
function zuMuInstancesHash(periods) {   // 渲染端缓存键的实例指纹：可统计周期 instanceId 排序后 djb2 十六进制（§4.3 同语义）
  var ids = [], i;
  for (i = 0; i < periods.length; i++) ids.push(String(periods[i].instanceId || periods[i].id || ""));
  ids.sort();
  var h = 5381, s = ids.join("|");
  for (i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) & 0xffffffff; }
  var hex = (h >>> 0).toString(16);
  while (hex.length < 16) hex = "0" + hex;
  return hex;
}

/* ---------- 选择记忆（§5.4.1） ---------- */
function zuMuMemKey(d) {
  return (d && typeof d.sid === "string" ? d.sid : "") + "|" + (d && d.sourceId != null ? String(d.sourceId) : "");
}
function zuMuMemGet(key, generation) {
  var e = zuMuSelMem.get(key);
  if (!e) return "";
  if (e.gen !== generation) { zuMuSelMem.delete(key); return ""; }   // 代际变化清该源条目
  return e.id;
}
function zuMuMemSet(key, generation, id) {
  if (zuMuSelMem.size >= 32) zuMuSelMem.delete(zuMuSelMem.keys().next().value);   // 有限 Map：最旧先出
  zuMuSelMem.set(key, { gen: generation, id: id });
}

/* ---------- 视图模型：一次计算，供建内联 HTML 与原地补丁共用 ---------- */
function zuMuStatuses(mu, result) {
  /* 每周期显示状态：无快照 → loading；整包失败 → 全部 error（协议 §5.4.11 v1.2：不得停在加载中）；
   * awaiting_refresh 保留 Tab 位；ok/empty/partial/error 照域回执。 */
  var out = {}, i;
  var failed = result && result.failed;
  for (i = 0; i < mu.periods.length; i++) {
    var p = mu.periods[i];
    if (p && p.available === false && p.reason === "awaiting_refresh") { out[p.id] = { kind: "awaiting" }; continue; }
    if (failed) { out[p.id] = { kind: "error", reason: result.reason }; continue; }
    var r = result && result.periods ? result.periods[p.id] : null;
    if (!r) { out[p.id] = { kind: "loading" }; continue; }
    out[p.id] = {
      kind: r.status === "ok" || r.status === "empty" || r.status === "partial" || r.status === "error" ? r.status : "loading",
      r: r
    };
  }
  return out;
}
function zuMuNumVal(st, pick) {   // 数值：ok/partial 取逐项真值（partial=部分指标缺失，其余仍可用，协议 §3.2）；empty 本机可证零显 0（求和/计数；速度位不走此处，见 QUI-D-06）；error/loading/awaiting → null（显 "—"）
  if (!st) return null;
  if (st.kind === "empty") return 0;
  if (st.kind !== "ok" && st.kind !== "partial") return null;
  var v = pick(st.r);
  return (typeof v === "number" && isFinite(v)) ? v : null;
}
function zuMuTokenText(n, titleOut) {   // 紧凑缩写（00-ui-c）：中文 cn 档、英文 kmb 档；完整数值进 title
  if (typeof n !== "number" || !isFinite(n) || n < 0) return null;
  if (titleOut) titleOut.value = zuMuSep(Math.round(n));
  return zuNumScale(n, zuMuLangEn() ? "kmb" : "cn");
}
function zuMuCallText(n) {   // 模型调用：整数 + 千分位；≥1 万的中文走 cn 缩写
  if (typeof n !== "number" || !isFinite(n) || n < 0) return null;
  if (!zuMuLangEn() && n >= 10000) return zuNumScale(n, "cn");
  return zuMuSep(Math.round(n));
}
function zuMuPriceInfo(st) {   // 价格行：金额文本 + 明细文案（协议 §5.4.11 / §5.3）
  if (!st || st.kind === "loading" || st.kind === "awaiting") {
    return { price: null, detail: L("正在聚合消费记录", "Aggregating local usage") };
  }
  if (st.kind === "error") return { price: null, detail: zuMuReasonText(st.reason) };
  var r = st.r, cost = r && r.metrics && r.metrics.equivalentApiCost;
  var cov = cost ? (typeof cost.pricedTokenCoverage === "number" && isFinite(cost.pricedTokenCoverage) ? cost.pricedTokenCoverage
    : (typeof cost.partial === "number" && isFinite(cost.partial) ? cost.partial : null)) : null;
  if ((r && r.warnings || []).indexOf("multi_currency") >= 0) return { price: null, detail: L("多币种未合并", "Multiple currencies not merged") };
  if (!cost) return { price: null, detail: L("价格未确认", "Price unconfirmed") };
  if (cost.quality === "none") return { price: null, detail: L("价格未确认", "Price unconfirmed") };
  if (cost.quality === "partial") {   // 部分估算：金额可能缺（null → 显 "—"），明细仍给已定价覆盖
    return {
      price: zuMuMoney(cost.amount),
      detail: cov != null
        ? L("部分估算 · 已定价 Token ", "Partial estimate · priced tokens ") + Math.round(cov * 100) + "%"
        : L("部分估算", "Partial estimate")
    };
  }
  if (cost.amount == null) return { price: null, detail: L("多币种未合并", "Multiple currencies not merged") };
  return { price: zuMuMoney(cost.amount), detail: L("历史账号未确认 · API 牌价估算", "Unverified historical account · API list-price estimate") };
}
function zuMuScopeText(st) {   // 范围行右侧（归属文案）
  if (!st || st.kind === "loading" || st.kind === "awaiting") return L("本机 · 加载中", "Local · loading");
  if (st.kind === "partial") return L("本机 · 部分记录", "Local · partial records");
  if (st.kind === "error") return L("本机消费暂不可用", "Local usage unavailable");
  return L("供应商本机记录", "Provider-local records");
}
function zuMuNoteText(mu, sts, selected) {   // 说明行（优先级：partial > error > loading > awaiting > ok 三态；empty 追加）
  var en = zuMuLangEn(), i, anyPartial = false, anyError = null, anyConfirmed = false, anyApprox = null, anyEmpty = false, anyLoading = false, anyAwait = false;
  for (i = 0; i < mu.periods.length; i++) {
    var p = mu.periods[i], s = sts[p.id];
    if (p.link === "confirmed") anyConfirmed = true;
    if (p.link === "approximate" && anyApprox == null) anyApprox = p;
    if (s && s.kind === "partial") anyPartial = true;
    if (s && s.kind === "error" && anyError == null) anyError = s.reason;
    if (s && s.kind === "empty") anyEmpty = true;
    if (s && s.kind === "loading") anyLoading = true;
    if (s && s.kind === "awaiting") anyAwait = true;
  }
  var txt;
  if (anyPartial) txt = L("缺失数据显示 —，不等于零；本机覆盖不代表账号完整", "Missing data shows —, which is not zero; local coverage does not represent the whole account");
  else if (anyError != null) txt = L("本机消费查询未完成 · ", "Local usage query did not complete · ") + zuMuReasonText(anyError) +
    (en ? " · the official quota is unaffected" : L(" · 官方额度不受影响", " · 官方额度不受影响"));
  else if (anyLoading) txt = L("加载中 · 原官方额度不受影响", "Loading · the official quota is unaffected");
  else if (anyAwait) txt = L("额度窗口已重置，等待刷新", "Quota window reset; waiting for refresh");
  else if (anyConfirmed) txt = L("额度为官方账号池 · 消费来自本机记录", "Quota is the official account pool · usage comes from local records");
  else if (anyApprox != null) txt = (en ? "The local " : L("本地", "本地")) + zuMuPeriodLabel(anyApprox.id) +
    (en ? " is not the official quota window; provider-local scope only" : L("不等于官方额度窗口；仅供应商范围", "不等于官方额度窗口；仅供应商范围"));
  else txt = L("余额来自服务商 · 消费来自本机 · 非官方账单", "Balance comes from the provider · usage from local records · not an official bill");
  if (anyEmpty && !anyPartial && !anyError && !anyLoading) {
    txt += en ? " · no local requests in this period" : L(" · 本机该时段无请求记录", " · 本机该时段无请求记录");
  }
  return txt;
}
function zuMuLinkMap(mu) {   // 窗口行 key → 关联周期（confirmed 优先；协议 §2.2 同窗不并存两档）
  var map = {}, i;
  for (i = 0; i < mu.periods.length; i++) {
    var p = mu.periods[i];
    if (!p || !p.quotaWindowKey) continue;
    var prev = map[p.quotaWindowKey];
    if (!prev || (prev.link !== "confirmed" && p.link === "confirmed")) map[p.quotaWindowKey] = p;
  }
  return map;
}
/* ---------- issue 1117：周窗配速线（纯函数；nowMs 可注入以便冻结时间单测） ----------
 * 周额度条按窗口时间等分 7 段（滚动 7 天窗即每段一天），竖线标「现在」在窗口里的位置：填充边越过线＝用量快于匀速。
 * 只用周期描述符自带的起止边界（confirmed 固定窗才画；近似窗、边界缺失、已到期等刷新的不画），不引入分日用量——
 * 额度与本地 token 统计互不推导（docs/rules/quota.md §5）。 */
var ZU_MU_PACE_SEGS = 7;   /* 等分段数（周窗 7 天） */
var ZU_MU_PACE_TOL = 2;    /* 「与匀速持平」容差（百分点）：线两侧 2pp 内不报快慢，防贴线时文案来回翻 */
function zuMuPace(link, nowMs) {   // → { pct, dayIdx }｜null；pct=窗口已过时间占比（0..100 钳位），dayIdx=当前段（0 起）
  if (!link || link.link !== "confirmed" || link.available === false) return null;
  var s = link.startAtMs, e = link.endAtMs;
  if (typeof s !== "number" || typeof e !== "number" || !isFinite(s) || !isFinite(e) || !(e > s)) return null;
  var now = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  var frac = (now - s) / (e - s);
  return { pct: Math.max(0, Math.min(100, frac * 100)), dayIdx: Math.min(ZU_MU_PACE_SEGS - 1, Math.max(0, Math.floor(frac * ZU_MU_PACE_SEGS))) };
}
function zuMuPacePos(pace, rem) {   // 线在条上的位置：已用口径＝已过时间；剩余口径＝匀速应有的剩余（100−已过）——两种口径下线都是「填充边按匀速该在的位置」
  return Math.round((rem ? 100 - pace.pct : pace.pct) * 10) / 10 + "%";
}
function zuMuPaceTitle(pace, usedPct, en) {   // 线的悬停说明：位置＋与匀速的快慢（usedPct 非 number 时只给位置）
  var day = pace.dayIdx + 1, elapsed = Math.round(pace.pct) + "%";
  var head = en ? "Line = now: day " + day + "/" + ZU_MU_PACE_SEGS + ", " + elapsed + " of the window elapsed"
    : "竖线＝当前时间位置：第 " + day + "/" + ZU_MU_PACE_SEGS + " 天，窗口已过 " + elapsed;
  if (typeof usedPct !== "number" || !isFinite(usedPct)) return head;
  var diff = usedPct - pace.pct;
  var verdict = diff > ZU_MU_PACE_TOL ? (en ? "ahead of even pace" : "比匀速快")
    : diff < -ZU_MU_PACE_TOL ? (en ? "behind even pace" : "比匀速慢") : (en ? "on even pace" : "与匀速持平");
  return head + (en ? " · " + Math.round(usedPct) + "% used, " + verdict : " · 已用 " + Math.round(usedPct) + "%，" + verdict);
}
function zuMuPaceTicksCss() {   // 7 段等分的 6 道分隔线：k/7 处 1px 竖线（k=1..6），画在透明底上；颜色复用次级文字 Token
  var c = "var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))", stops = [], k, p;
  for (k = 1; k < ZU_MU_PACE_SEGS; k++) {
    p = (k * 100 / ZU_MU_PACE_SEGS).toFixed(4) + "%";
    stops.push("transparent calc(" + p + " - .5px)", c + " calc(" + p + " - .5px)", c + " calc(" + p + " + .5px)", "transparent calc(" + p + " + .5px)");
  }
  return "linear-gradient(90deg," + stops.join(",") + ")";
}
function zuMuOtherSourcesRow(d, rem) {   // quotaTipHTML 的 otherSourcesRow 同款逻辑（其余启用源的摘要）
  if (!d.all || !d.all.sources || typeof d.all.sources !== "object") return "";
  var others = [];
  for (var sid in d.all.sources) {
    if (!Object.prototype.hasOwnProperty.call(d.all.sources, sid) || sid === d.all.active) continue;
    var sv = d.all.sources[sid];
    if (!sv || sv.status !== "ok") continue;
    var sum = sv.balance && typeof sv.balance.amount === "number" ? quotaBalanceText(sv.balance)
      : (sv.windows ? ["plan", "fiveHour", "weekly", "monthly"].map(function (k) {
          return sv.windows[k] && typeof sv.windows[k].percent === "number"
            ? Math.round(rem ? quotaRemainPct(sv.windows[k].percent) : sv.windows[k].percent) + "%" : null;
        }).filter(Boolean).join(" ") : "✓");
    var lbl = (d.srcLabels && (d.srcLabels[sid] || d.srcLabels[String(sid).split(":")[0]])) || sid;
    others.push(zuMuEsc(lbl) + " " + sum);
  }
  return others.length ? others.join(" · ") : "";
}
function zuMuView(d, el, nowArg) {
  /* 把 chip.__zuQ + 渲染端缓存合成一份渲染视图；struct=结构签名（变才重建），fields/fills/attrs=数值补丁面。
   * v793：nowArg 仅供倒计时/时间分层用（缺省真实 Date.now()，单测可冻结）；mu.asOfMs 的统计周期语义不变。 */
  var q = d.q || {}, mu = q.modelUsage, en = zuMuLangEn();
  var nowMs = typeof nowArg === "number" && isFinite(nowArg) ? nowArg : zuMuNowMs();
  var lowConf = !!(q.stale || (q.status && q.status !== "ok" && q.status !== "idle"));   // 快照过期/鉴权失效：不给精确倒计时
  var periods = mu && Array.isArray(mu.periods) ? mu.periods : [];
  var mismatch = !!(d.floating && d.provider === "" && d.sourceId && q.status === "ok");
  var noData = null;   // 底部一行替代 Tab/面板时的原因文案
  if (mismatch) noData = L("本机消费不可用 · 额度源与本会话供应商不一致", "Local usage unavailable · quota source does not match this session's provider");
  else if (d.remote === true) noData = L("本机消费不可用 · 远端会话账本不在本机", "Local usage unavailable · remote session ledger is not on this machine");
  else if (!mu || !mu.statsAvailable) noData = L("本机消费不可用 · ", "Local usage unavailable · ") +
    (mu && mu.statsUnavailableReason ? zuMuReasonText(mu.statsUnavailableReason) : L("本机统计已关闭", "Local usage stats are off"));
  var interactive = !noData && periods.length > 0;

  /* 选择：记忆 → 默认（§2.3；defaultId null 全不可用 → 第一个周期，面板显示其等待刷新原因） */
  var key = zuMuMemKey(d);
  var generation = mu ? String(mu.generation || "") : "";
  var byId = {}, i;
  for (i = 0; i < periods.length; i++) byId[periods[i].id] = periods[i];
  var selected = zuMuMemGet(key, generation);
  if (!selected || !byId[selected]) {
    selected = (mu && typeof mu.defaultId === "string" && byId[mu.defaultId]) ? mu.defaultId : (periods.length ? periods[0].id : "");
  }

  /* 渲染端快照：显示可用任意龄（数值不闪 —），重发与新鲜窗判定在 zuMuAfterShow */
  var hashSrc = periods.filter(function (p) { return p && p.available !== false; });
  var cacheKey = (d.sourceId != null && generation && hashSrc.length)
    ? d.sourceId + "|" + (d.provider || "") + "|" + generation + "|" + zuMuInstancesHash(hashSrc) : "";
  var hit = cacheKey ? zuMuCache.get(cacheKey) : null;
  var result = hit ? hit.result : null;
  var sts = interactive ? zuMuStatuses(mu, result) : {};
  var links = zuMuLinkMap(mu);

  /* ---- 标题/副标题（沿用既有拼接语义；周期文案移入副标题） ---- */
  var isBalance = d.mode && d.mode.kind === "balance";
  var title = isBalance ? L("账户余额", "Account balance") : L("套餐额度", "Plan quota");
  var pl = q.plan || null;
  var head = (pl && (pl.productName || pl.version))
    ? [pl.productName, pl.version].filter(Boolean).map(zuMuEsc).join(" · ")
    : zuMuEsc(q.label || (String(d.provider || "").indexOf("account:") === 0 || quotaFamilyOf(d.provider) ? quotaFamilyLabel(d.provider) : L("自定义供应商", "Custom provider"))) +
      (q.level ? " " + zuMuEsc(quotaLevelLabel(q.level)) : "");
  title += " · " + head;
  var sub = "";
  if (pl && pl.renewAt) sub = L("下次续费 ", "Renews ") + zuMuEsc(pl.renewAt);
  else if (pl && pl.validEnd) sub = L("有效期至 ", "Valid until ") + zuMuEsc(pl.validEnd);
  else if (q.subscription && q.subscription.expiresAt) sub = L("订阅截止 ", "Subscription ends ") + zuMuEsc(q.subscription.expiresAt);
  else if (isBalance && q.balance && q.balance.currency) sub = L("按量付费 · ", "Pay-as-you-go · ") + zuMuEsc(q.balance.currency);
  else if (q.quotaSummary) sub = L("API Key 限额", "API key limit");

  /* ---- 窗口行（顺序沿用 daily→fiveHour→weekly→monthly→plan） ---- */
  var rem = d.floating || (typeof state !== "undefined" && state && state.quotaRemain === 1);
  var asOf = mu && typeof mu.asOfMs === "number" ? mu.asOfMs : Date.now();
  var winKeys = ["daily", "fiveHour", "weekly", "monthly", "plan"];
  var w = q.windows || {};
  var wins = [];
  for (i = 0; i < winKeys.length; i++) {
    var wk = winKeys[i], e = w[wk];
    if (!e) continue;
    var pct = typeof e.percent === "number" && isFinite(e.percent) ? e.percent : null;
    var shown = pct == null ? null : Math.round((rem ? quotaRemainPct(pct) : pct) * 10) / 10;
    var amt = (e.used != null && e.total != null && e.remaining != null)
      ? quotaBalanceText({ amount: rem ? e.remaining : e.used, currency: e.currency }) + " / " + quotaBalanceText({ amount: e.total, currency: e.currency })
      : "";
    var resetAtMs = zuMuParseTime(e.resetsAt);   // v793：每个窗口只用自己的 resetsAt（不用工具额度/其他源/统计周期推算）
    var resetKind = resetAtMs == null ? "none" : (e.expires ? "expires" : "reset");
    var tiers = resetAtMs == null ? null : zuMuTimeTiers(resetAtMs, nowMs, en);
    var cd = resetAtMs == null ? { kind: "none", text: "", nextMs: 0 } : zuMuCountdown(resetAtMs, nowMs, en);
    var cdStatus = resetAtMs == null ? "none" : (lowConf ? "stale" : cd.kind);
    var cdLabel = "", cdText = "";
    if (cdStatus === "ok") {
      cdLabel = resetKind === "expires" ? (en ? "Expires in" : "距到期") : (en ? "Resets in" : "距重置");
      cdText = cd.text;
    } else if (cdStatus === "due") {
      cdText = en ? "Waiting for quota refresh" : "等待额度刷新";   // 到点只等现有额度链回新数据，不自行归零/认定恢复
    } else if (cdStatus === "stale") {
      cdLabel = en ? "Last query" : "上次查询";   // 过期快照：标来源，不给精确倒计时
    }
    var link = links[wk] || null;
    var pace = wk === "weekly" && pct != null ? zuMuPace(link, nowMs) : null;   // issue 1117：只有周窗画配速线（无百分比即无条，线也无处画）
    wins.push({
      key: wk, label: zuMuWinLabel(wk), link: link, pct: pct, shown: shown, amount: amt, pace: pace,
      high: shown != null && shown >= 70,
      resetAtMs: resetAtMs, resetKind: resetKind, countdownStatus: cdStatus,
      cdLabel: cdLabel, cdText: cdText,
      resetFull: tiers ? tiers.full : "", resetShort: tiers ? tiers.short : "", resetToday: tiers ? tiers.today : ""
    });
  }

  /* ---- 余额三列（仅 balance.amount） ---- */
  var bal = q.balance && typeof q.balance.amount === "number" && isFinite(q.balance.amount) ? q.balance : null;

  /* ---- 元信息行（文案沿用既有行，逐项转义） ---- */
  var meta = [];
  if (q.quotaSummary) {
    var sum = q.quotaSummary;
    meta.push([L("Key 总额度", "Key quota"), zuMuEsc((rem ? L("剩余 ", "remaining ") : L("已用 ", "used ")) +
      quotaBalanceText({ amount: rem ? sum.remaining : sum.used, currency: sum.currency }) + " / " +
      quotaBalanceText({ amount: sum.limit, currency: sum.currency }) + " · " + (rem ? L("已用 ", "used ") : L("剩余 ", "remaining ")) +
      quotaBalanceText({ amount: rem ? sum.used : sum.remaining, currency: sum.currency }))]);
  }
  if (q.subscription && q.subscription.expiresAt) meta.push([L("订阅截止", "Subscription ends"), zuMuEsc(q.subscription.expiresAt)]);
  var toolResetAt = null, toolCallsTxt = "", toolResetTxt = "", toolResetFull = "";
  if (q.tools && (q.tools.total != null || q.tools.used != null)) {
    /* v793：调用次数与重置时间拆成两个独立字段——次数保持正常可读，重置时间降级为次级小字，
     * 完整 yyyy-MM-dd HH:mm:ss 进 title（跨年带年份防歧义）；工具时间不加倒计时。 */
    toolCallsTxt = (q.tools.used == null ? "—" : q.tools.used) + " / " + (q.tools.total == null ? "—" : q.tools.total) + L(" 次", " calls");
    toolResetAt = zuMuParseTime(q.tools.resetsAt);
    if (toolResetAt != null) {
      var trTiers = zuMuTimeTiers(toolResetAt, nowMs, en);
      toolResetFull = trTiers.full;
      toolResetTxt = (en ? "resets " : "") + trTiers.short + (en ? "" : L(" 重置", " 重置"));
    }
    meta.push([L("内置工具", "Built-in tools"), "", "tools"]);
  }
  var models = Array.isArray(q.models) ? q.models : [], curM = String(d.model || "");
  if (isBalance) meta.push([L("当前模型", "Current model"), zuMuEsc(curM || "—"), "long"]);   // v796：余额面同样装原始模型名，与覆盖范围同用长名档（值小字＋标签列放开）
  else {
    var scopeTxt = models.length
      ? models.map(function (m) { return String(m).toLowerCase() === curM.toLowerCase() ? '<span class="qt-cur">' + zuMuEsc(m) + "</span>" : zuMuEsc(m); }).join(", ")
      : L("套餐内全部模型", "all models in the plan") + (curM ? L("（当前 ", " (current ") + '<span class="qt-cur">' + zuMuEsc(curM) + "</span>" + L("）", ")") : "");
    meta.push([L("覆盖范围", "Covers"), scopeTxt, "long"]);   // v796：原始模型名不可断词（deepseek-v4.1-flash-ultrafast 在 13px 下自然宽 338.8px > 值格 320px），走长名档
  }
  var othersTxt = zuMuOtherSourcesRow(d, rem);
  if (othersTxt) meta.push([L("其他源", "Other sources"), othersTxt]);
  var qrLine = (el && typeof zuQarTipStatus === "function") ? zuQarTipStatus(el) : "";
  if (qrLine) meta.push([L("自动续跑", "Auto-resume"), zuMuEsc(qrLine)]);

  /* ---- 面板数值（六宫格 + 价格行）：每个 field 恒有串值，补丁才不会留旧字 ---- */
  var fields = {}, titles = {};
  var st = interactive ? (sts[selected] || { kind: "loading" }) : null;
  var price = zuMuPriceInfo(st);
  var priceLabel = isBalance ? L("预估费用", "Est. cost")
    : (bal && q.balance && q.balance.currency && q.balance.currency !== "CNY" && q.balance.currency !== "USD")
      ? L("预估消耗", "Est. usage")
      : L("折合 API 价格", "Equivalent API price");
  if (interactive) {
    fields.range = zuMuRangeText(byId[selected], asOf);
    fields.scope = zuMuScopeText(st);   // 12-14 用户令：不再追加「· 非官方周期」（approximate 仍走窗口行中性描边与说明行文案）
    var mk = function (field, pick, fmt) {
      var titleBox = {};
      var txt = fmt(zuMuNumVal(st, pick), titleBox);
      fields[field] = txt != null ? txt : "—";
      if (titleBox.value) titles[field] = titleBox.value;
    };
    mk("total", function (r) { return r.metrics && r.metrics.totalTokens; }, zuMuTokenText);
    mk("input", function (r) { return r.metrics && r.metrics.inputTokens; }, zuMuTokenText);
    mk("output", function (r) { return r.metrics && r.metrics.outputTokens; }, zuMuTokenText);
    mk("cache", function (r) { return r.metrics && r.metrics.cacheReadTokens; }, function (n, box) {
      var cw = zuMuNumVal(st, function (r) { return r.metrics && r.metrics.cacheWriteTokens; });
      if (cw != null) box.value = (n != null ? zuMuSep(Math.round(n)) + " · " : "") + L("缓存写入 ", "cache write ") + zuMuSep(Math.round(cw));
      return zuMuTokenText(n, box.value == null ? box : {});
    });
    var hitTxt = (st.kind === "ok" || st.kind === "partial") && st.r.metrics && zuMuPctText(st.r.metrics.cacheHitRate);
    fields.hit = hitTxt ? (en ? "Hit rate " : L("命中率 ", "Hit rate ")) + hitTxt : "\u00a0";
    /* QUI-D-06：empty（区间无请求）没有速度样本 → "—"（DATA-04 无样本 —）；Token/次数是可证零显 0，速度不是 */
    var tps = zuMuTpsText(st.kind === "empty" ? null : zuMuNumVal(st, function (r) { return r.metrics && r.metrics.avgOutputTps; }));
    fields.tps = tps != null ? tps + " t/s" : "—";
    var calls = zuMuCallText(zuMuNumVal(st, function (r) { return r.metrics && r.metrics.requestCount; }));
    fields.calls = calls != null ? calls + (en ? " calls" : L(" 次", " calls")) : "—";
    fields.priceLabel = priceLabel;
    fields.priceDetail = price.detail;
    fields.price = price.price != null ? price.price : "—";
    /* v788：官方套餐消耗（bigmodel webToken 在场时随帧带 officialPlan）——订阅周期命中官方块时，
     * 总/输入/输出/缓存读取/命中率四格换官方真实值（范围行标「官方统计」）；速度/调用/折合价
     * 官方接口不提供，保持本机口径并已在范围行明示。官方块缺席（无 token/失效/非 bigmodel）逐字节回退本机。 */
    var off = mu && mu.officialPlan && byId[selected] && byId[selected].kind === "subscription" &&
      (st.kind === "ok" || st.kind === "partial") ? mu.officialPlan : null;
    if (off) {
      var boxO = {};
      var put = function (field, num, fmt) {
        var box = {}; var txt = fmt(num, box);
        fields[field] = txt != null ? txt : "—";
        if (box.value) titles[field] = box.value;
      };
      put("total", off.totalTokens, zuMuTokenText);
      put("input", off.inputTokens, zuMuTokenText);
      put("output", off.outputTokens, zuMuTokenText);
      put("cache", off.cachedInputTokens, function (n, box) {
        var unc = typeof off.uncachedInputTokens === "number" && isFinite(off.uncachedInputTokens) ? off.uncachedInputTokens : null;
        if (unc != null) box.value = (n != null ? zuMuSep(Math.round(n)) + " · " : "") + L("未缓存输入 ", "uncached input ") + zuMuSep(Math.round(unc));
        return zuMuTokenText(n, box.value == null ? box : {});
      });
      var offHit = typeof off.cacheHitRate === "number" && isFinite(off.cacheHitRate) ? zuMuPctText(off.cacheHitRate) : null;
      fields.hit = offHit ? (en ? "Hit rate " : L("命中率 ", "Hit rate ")) + offHit : "\u00a0";
      fields.scope = L("官方统计（速度/调用/折合价为本机估算）", "Official stats (speed/calls/price estimated locally)");
    }
  }

  /* ---- 脚注/说明 ---- */
  var foot = q.busy ? L("查询中…", "Querying…") : (q.fetchedAt ? L("更新于 ", "updated ") + qTimeS(q.fetchedAt) : "");   // v791 全格式
  if (q.stale) foot += L("（已过期，等待刷新）", " (stale, refreshing)");
  var err = q.status && q.status !== "ok" && q.status !== "idle" ? quotaStatusText(q.status) : "";
  if (err) foot += (foot ? " · " : "") + "⚠ " + err;
  fields.updated = foot;
  fields.note = interactive ? zuMuNoteText(mu, sts, selected) : "";

  /* ---- 数值补丁面：余额三列（QUI-U-02）/ 进度条宽度 / 行与 Tab 的选中态 ---- */
  if (bal) {
    fields["bal-big"] = quotaBalanceText(bal);
    var parts0 = bal.parts && bal.parts.length ? bal.parts : [];
    for (var bi = 0; bi < parts0.length && bi < 2; bi++) {
      fields["bal-s" + bi] = zuMuEsc(parts0[bi].label);
      fields["bal-a" + bi] = zuMuEsc(parts0[bi].amount);
    }
  }
  for (var mi = 0; mi < meta.length; mi++) if (meta[mi][2] !== "tools") fields["meta-" + mi] = meta[mi][1];   // QUI-U-02：元信息值进补丁面（已转义 HTML，patch 走 innerHTML）；工具行走专用字段
  if (toolCallsTxt) fields.tcalls = toolCallsTxt;
  if (toolResetAt != null) { fields.treset = toolResetTxt; titles.treset = toolResetFull; }
  var fills = {}, paces = {}, winAttrs = {}, winByPeriod = {}, tabAttrs = {};
  for (i = 0; i < wins.length; i++) {
    var x = wins[i];
    fields["wlabel-" + x.key] = x.label;
    fields["wamt-" + x.key] = x.amount;
    fields["wpct-" + x.key] = x.shown == null ? "—" : (rem ? L("剩余 ", "remaining ") : L("已用 ", "used ")) + x.shown + "%";
    if (x.resetAtMs != null) {   // v793：倒计时与绝对时间三档进补丁面；结构签名只记「重置区在不在/哪种语义」，不记实时倒计时值
      fields["wcdl-" + x.key] = x.cdLabel;
      fields["wcd-" + x.key] = x.cdText;
      fields["wrtf-" + x.key] = x.resetFull;
      fields["wrts-" + x.key] = x.resetShort;
      fields["wrtt-" + x.key] = x.resetToday;
      titles["wrt-" + x.key] = x.resetFull;
    }
    if (x.pct != null) fills[x.key] = Math.max(0, Math.min(100, x.shown)) + "%";
    if (x.pace) {   // issue 1117：线位置进补丁面（随时钟/口径变，不进结构签名；「有无线」才进签名）；悬停说明走 title 补丁键
      paces[x.key] = zuMuPacePos(x.pace, rem);
      titles["pace-" + x.key] = zuMuPaceTitle(x.pace, x.pct, en);
    }
    if (x.link) {
      var yes = x.link.id === selected, approx = x.link.link === "approximate";
      winAttrs[x.key] = { pressed: yes ? "true" : "false", selected: yes && !approx, linked: yes && approx ? "approximate" : "", high: x.high };
      winByPeriod[x.link.id] = winAttrs[x.key];
    }
  }
  for (i = 0; i < periods.length; i++) {
    var p2 = periods[i];
    tabAttrs[p2.id] = { selected: p2.id === selected, tabindex: p2.id === selected ? "0" : "-1" };
  }

  /* ---- 结构签名（数值之外的全部渲染形态；变更才重建 innerHTML） ---- */
  var struct = JSON.stringify([
    en, d.floating ? 1 : 0, title, sub, bal ? 1 : 0,
    bal && bal.parts ? bal.parts.slice(0, 2).map(function (pp) { return String(pp.label || ""); }) : [],
    meta.map(function (mrow) { return [mrow[0], mrow[2] || "", mrow[2] === "tools" && toolResetAt != null ? 1 : 0]; }),
    noData || "",
    periods.map(function (p) { return [p.id, p.instanceId, p.link || "", p.quotaWindowKey || ""]; }),
    wins.map(function (x2) { return [x2.key, x2.label, x2.link ? x2.link.id : "", x2.amount ? 1 : 0, x2.pct != null ? 1 : 0, x2.resetAtMs != null ? 1 : 0, x2.resetKind, x2.pace ? 1 : 0]; }),
    interactive ? 1 : 0, priceLabel, qrLine ? 1 : 0
  ]);

  return {
    mu: mu, d: d, el: el, interactive: interactive, noData: noData, periods: periods, byId: byId,
    selected: selected, key: key, generation: generation, cacheKey: cacheKey,
    srcId: d.sourceId != null ? String(d.sourceId) : "", providerId: d.provider || "",
    model: typeof d.model === "string" ? d.model : "",
    /* v888：本 pane 的（供应商，模型）是否命中分源映射。只在这里算一处（内联 chip、多来源清单条目、浮动卡三份描述符都带着
     * 整份额度视图 d.all）：命中时明细请求才带 modelId，由主进程按映射让明细跟着各自的源走；其余情形的请求与升版前逐字相同 */
    modelMapped: !!(typeof d.model === "string" && d.model && d.provider && d.all && d.all.byProviderModel &&
      Object.prototype.hasOwnProperty.call(d.all.byProviderModel, d.provider + "\x1f" + d.model)),
    sid: typeof d.sid === "string" ? d.sid : "", remote: d.remote === true,
    title: title, sub: sub, bal: bal, meta: meta, wins: wins, rem: rem, priceLabel: priceLabel,
    toolResetAt: toolResetAt,
    winByKey: wins.reduce(function (acc, w2) { acc[w2.key] = w2; return acc; }, {}),
    fields: fields, titles: titles, fills: fills, paces: paces, winAttrs: winAttrs, winByPeriod: winByPeriod, tabAttrs: tabAttrs,
    single: periods.length === 1, struct: struct
  };
}

/* ---------- HTML 构建 ---------- */
function zuMuCss() {
  var t = ".zusage-quota-tip.zu-mu";
  return '<style>' +
    /* 壳：宽 450 帽、纵滚不裁（.tip 基类 pre-line 改 normal）；.qt-mu 是窄档容器查询的容器 */
    t + "{white-space:normal;width:min(450px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow-y:auto;scrollbar-width:thin}" +
    t + " .qt-mu{container-type:inline-size;min-width:0}" +
    t + " button{font:inherit;color:inherit;cursor:pointer;border:0;background:transparent;text-align:left;padding:0}" +
    /* 标题/副标题/余额三列 */
    t + " .qt-mu-h{font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));margin:0;overflow-wrap:anywhere}" +
    t + " .qt-mu-sub{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 2px);margin-top:4px;overflow-wrap:anywhere}" +
    t + " .qt-mu-bal{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:7px;padding:4px 0 8px}" +
    t + " .qt-mu-bal>div{min-width:0}" +
    t + " .qt-mu-bs{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 2px);overflow-wrap:anywhere}" +
    t + " .qt-mu-big{font-size:calc(var(--ui-font-size,14px) + 6px);font-weight:600;color:var(--zu-ui-c-success,var(--color-success,#46bf72));font-variant-numeric:tabular-nums;overflow-wrap:anywhere;line-height:1.25}" +
    t + " .qt-mu-amt{font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-variant-numeric:tabular-nums;overflow-wrap:anywhere;line-height:1.25}" +
    /* 窗口行：可联动的行是 button；选中=亮度+内描边，approximate=中性内描边；字重恒定防加宽跳动 */
    t + " .qt-mu-wins{display:flex;flex-direction:column;gap:4px}" +
    t + " .qt-mu-win{display:block;width:100%;min-width:0;border-radius:6px;padding:5px 7px;box-shadow:inset 0 0 0 1px transparent}" +
    t + " .qt-mu-win[data-selected=true]{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));box-shadow:inset 0 0 0 1px var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))}" +
    t + " .qt-mu-win[data-linked=approximate]{box-shadow:inset 0 0 0 1px var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)))}" +
    t + " .qt-mu-win:hover:not([data-selected=true]){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
    t + " .qt-mu-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}" +
    t + " .qt-mu-label{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:600;min-width:0;overflow-wrap:anywhere}" +
    t + " .qt-mu-win[data-selected=true] .qt-mu-label{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    t + " .qt-mu-right{display:flex;gap:8px;justify-content:flex-end;align-items:baseline;flex-wrap:wrap;text-align:right;min-width:0}" +
    t + " .qt-mu-val{font-variant-numeric:tabular-nums;font-weight:600;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere}" +
    t + " .qt-mu-used{color:var(--zu-ui-c-success,var(--color-success,#46bf72))}" +
    t + " .qt-mu-warn{color:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
    t + " .qt-mu-small{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:400}" +
    /* v793 重置区：独立一行——左=时钟图标+距重置标签+倒计时（该窗口的第二核心信息），右=绝对时间（次级）。
     * 倒计时用高对比前景；绝对时间与图标用次级文字色；颜色全复用既有语义 Token（无新增色值/无动画/无渐变）。
     * 字号相对浮层基准（.tip 的 --ui-font-size − 1px）：百分比 +1px、倒计时 +2px、标签与绝对时间 −2px。 */
    t + " .qt-mu-rst{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-top:4px;min-width:0;flex-wrap:wrap}" +
    t + " .qt-mu-rst-l{display:flex;align-items:baseline;gap:5px;min-width:0}" +
    t + " .qt-mu-clock{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));align-self:center;flex:0 0 auto}" +
    t + " .qt-mu-cdl{font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));white-space:nowrap}" +
    t + " .qt-mu-cd{font-size:calc(var(--ui-font-size,14px) + 1px);font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-variant-numeric:tabular-nums;white-space:nowrap}" +
    t + " .qt-mu-cd.qt-mu-cd-soft{font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
    t + " .qt-mu-rt{position:relative;font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-variant-numeric:tabular-nums;text-align:right;min-width:0;white-space:nowrap}" +
    /* 空文本（到点无标签 / 过期无倒计时）保留 1px 盒子：不塌成零矩形（视觉合同硬断言），也不让行高随状态跳变 */
    t + " .qt-mu-cdl:empty,.qt-mu-cd:empty{display:inline-block;min-width:1px;min-height:1px}" +
    /* 降级档不占文档流但保留非零矩形（display:none 会被视觉合同的「零矩形」硬断言判失败）：绝对定位靠右、不可见、不吃指针 */
    t + " .qt-mu-rt-s,.qt-mu-rt-t{position:absolute;right:0;top:0;visibility:hidden;pointer-events:none}" +
    t + " .qt-mu-track{display:block;height:4px;border-radius:5px;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));margin-top:5px;overflow:hidden}" +
    t + " .qt-mu-fill{display:block;height:100%;border-radius:5px;background:var(--zu-ui-c-success,var(--color-success,#46bf72))}" +
    t + " .qt-mu-fill.qt-mu-high{background:var(--zu-ui-c-warning,var(--color-warning,#ff8a30))}" +
    /* issue 1117 周窗配速：槽按窗口时间等分 7 段——6 道分隔线画在槽的 ::before（压在填充之上），竖线标「现在」。
     * 4px 槽高内画不出可辨的刻度：分隔线与竖线都探出槽外 3px（落在槽上 5px／下 4px 的外边距里，不碰文字），槽因此放开 overflow
     * （填充自带 5px 圆角，裁不裁一样）。分隔线 1px 次级灰、竖线 2px 前景色，贴线时可辨；线不吃指针，悬停说明挂在槽的 title 上。 */
    t + " .qt-mu-track.qt-mu-track-pace{position:relative;overflow:visible}" +
    t + " .qt-mu-track-pace::before{content:\"\";position:absolute;left:0;right:0;top:-3px;bottom:-3px;pointer-events:none;background:" + zuMuPaceTicksCss() + "}" +
    t + " .qt-mu-pace{position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;border-radius:1px;background:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));pointer-events:none}" +
    /* 元信息行 */
    t + " .qt-mu-meta{padding:5px 7px;min-height:24px}" +
    t + " .qt-mu-mrow{display:flex;gap:8px;margin:3px 0;align-items:flex-start}" +
    t + " .qt-mu-mrow .qt-mu-ml{flex:0 0 auto;min-width:78px;white-space:nowrap;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-weight:500}" +
    t + " .qt-mu-mrow .qt-mu-mv2{min-width:0;flex:1;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));overflow-wrap:anywhere;text-align:right}" +
    /* v796 长模型名行（覆盖范围/当前模型）：值降 −2px 次级档；标签列放开到内容宽（4 字标签 48px，min-width:78px 白占 30px），
     * 两项合计给值格腾出约 45px，450 帽内单行容下 deepseek 这类长名；放不下仍走 anywhere 优雅换行 */
    t + " .qt-mu-mrow .qt-mu-mv2.qt-mu-mv-long{font-size:calc(var(--ui-font-size,14px) - 2px)}" +
    t + " .qt-mu-mrow .qt-mu-ml.qt-mu-ml-long{min-width:0}" +
    /* v793 内置工具行：调用次数正常可读，重置时间降级为次级小字（独立 span + 完整时间进 title） */
    t + " .qt-mu-tools{display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:baseline;gap:2px 6px}" +
    t + " .qt-mu-tcalls{font-size:calc(var(--ui-font-size,14px) - 2px);font-weight:500;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));font-variant-numeric:tabular-nums}" +
    t + " .qt-mu-treset{font-size:calc(var(--ui-font-size,14px) - 4px);font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-variant-numeric:tabular-nums;white-space:nowrap}" +
    /* 分隔线（上下 10px） */
    t + " .qt-mu-div{height:1px;background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));margin:10px 0}" +
    /* Tab 条：单行横滚、全字重 600（选中靠亮度+内描边，不改字重防跳动） */
    t + " .qt-mu-tabs{display:flex;gap:3px;white-space:nowrap;overflow-x:auto;padding:2px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));border-radius:7px;scrollbar-width:thin}" +
    t + " .qt-mu-tabs[hidden]{display:none}" +
    t + " .qt-mu-tab{font-weight:600;flex:1 0 auto;border-radius:5px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));padding:5px 9px;box-shadow:inset 0 0 0 1px transparent;line-height:1.5}" +
    t + " .qt-mu-tab:hover:not([aria-selected=true]){color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    t + " .qt-mu-tab[aria-selected=true]{background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));box-shadow:inset 0 0 0 1px var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))}" +
    /* 面板：范围行/六宫格/价格行 */
    t + " .qt-mu-range{font-size:calc(var(--ui-font-size,14px) - 2px);min-height:34px;padding:7px 0 5px;display:flex;justify-content:space-between;align-items:flex-start;gap:6px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
    t + " .qt-mu-scope{text-align:right;min-width:0;overflow-wrap:anywhere}" +
    t + " .qt-mu-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));column-gap:10px;row-gap:10px;min-width:0}" +
    t + " .qt-mu-m{min-width:0;min-height:53px;display:flex;flex-direction:column;align-items:flex-start;gap:2px}" +
    t + " .qt-mu-ml{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 2px);overflow-wrap:anywhere}" +
    t + " .qt-mu-mv{font-size:calc(var(--ui-font-size,14px) + 4px);line-height:1.25;letter-spacing:-.25px;max-width:100%;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;font-weight:600;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))}" +
    t + " .qt-mu-md{color:var(--zu-ui-c-success,var(--color-success,#46bf72));font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.35;min-height:14px;overflow-wrap:anywhere}" +
    t + " .qt-mu-price{min-height:42px;display:flex;align-items:center;justify-content:space-between;gap:10px}" +
    t + " .qt-mu-pl{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}" +
    t + " .qt-mu-pd{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));overflow-wrap:anywhere}" +
    t + " .qt-mu-pa{font-size:calc(var(--ui-font-size,14px) + 8px);font-weight:600;color:var(--zu-ui-c-success,var(--color-success,#46bf72));text-align:right;letter-spacing:-.3px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;line-height:1.2}" +
    /* 脚注/说明/不可用行 */
    t + " .qt-mu-foot{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:calc(var(--ui-font-size,14px) - 2px);display:flex;align-items:flex-start;justify-content:space-between;gap:7px;min-height:16px}" +
    t + " .qt-mu-foot span{min-width:0;overflow-wrap:anywhere}" +
    t + " .qt-mu-note{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));min-height:15px;margin-top:5px;overflow-wrap:anywhere}" +
    t + " .qt-mu-nodata{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));margin:10px 0;overflow-wrap:anywhere}" +
    /* 键盘焦点环：与仓内可键盘浮层控件同款（focus Token + 2px outline） */
    t + " .qt-mu-win:focus-visible,.zusage-quota-tip.zu-mu .qt-mu-tab:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:2px}" +
    t + " .qt-mu-panel:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c8ff)));outline-offset:-1px}" +
    /* 窄档（浮层自身 ≤350px）：六宫格 2 列、尺寸按原型 @media 收紧 */
    "@container (max-width:350px){" +
    t + " .qt-mu-bal{gap:6px}" +
    t + " .qt-mu-big{font-size:calc(var(--ui-font-size,14px) + 4px)}" +
    t + " .qt-mu-amt{font-size:inherit}" +
    t + " .qt-mu-right{gap:5px}" +
    t + " .qt-mu-small{font-size:calc(var(--ui-font-size,14px) - 3px)}" +
    t + " .qt-mu-range{flex-wrap:wrap}" +
    t + " .qt-mu-scope{text-align:left}" +
    t + " .qt-mu-metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px 12px}" +
    t + " .qt-mu-mv{font-size:calc(var(--ui-font-size,14px) + 3px)}" +
    t + " .qt-mu-pa{font-size:calc(var(--ui-font-size,14px) + 5px)}" +
    /* v793 窄档降级：绝对时间先退到同年 MM-DD HH:mm:ss；倒计时字号档位不动（层级表在任何宽度都成立，放不下走逻辑换行） */
    t + " .qt-mu-rt-f{position:absolute;right:0;top:0;visibility:hidden;pointer-events:none}" +
    t + " .qt-mu-rt-s{position:static;visibility:visible;pointer-events:auto}}" +
    "@container (max-width:260px){" +
    t + " .qt-mu-rt-s{position:absolute;right:0;top:0;visibility:hidden;pointer-events:none}" +
    t + " .qt-mu-rt-t{position:static;visibility:visible;pointer-events:auto}}" +
    /* 末档（≤230px）：可见绝对时间全部退场，完整时间只留在 title（悬停/读屏可及）；
     * 容器保留 1px 盒子，不塌成零矩形（视觉合同硬断言），title 键也不丢 */
    "@container (max-width:230px){" +
    t + " .qt-mu-rt-t{position:absolute;right:0;top:0;visibility:hidden;pointer-events:none}" +
    t + " .qt-mu-rt{display:inline-block;min-width:1px;min-height:1px}}" +
    "</style>";
}
function zuMuBalanceHtml(bal, view) {   // 余额三列：首格大字绿，parts 逐项转义；内容进补丁面（QUI-U-02）
  var f = view ? view.fields : null;
  var cells = '<div><div class="qt-mu-bs">' + L("可用余额", "Available") + '</div><div class="qt-mu-big" data-qi-f="bal-big">' + (f && f["bal-big"] != null ? f["bal-big"] : quotaBalanceText(bal)) + "</div></div>";   // QUI-P：设计稿首格标签
  var parts = bal.parts && bal.parts.length ? bal.parts : [];
  for (var i = 0; i < parts.length && i < 2; i++) {
    cells += '<div><div class="qt-mu-bs" data-qi-f="bal-s' + i + '">' + (f && f["bal-s" + i] != null ? f["bal-s" + i] : zuMuEsc(parts[i].label)) + '</div><div class="qt-mu-amt" data-qi-f="bal-a' + i + '">' + (f && f["bal-a" + i] != null ? f["bal-a" + i] : zuMuEsc(parts[i].amount)) + "</div></div>";
  }
  return '<div class="qt-mu-bal">' + cells + "</div>";
}
function zuMuResetRowHtml(x, f) {   // v793：独立重置区——时钟图标 + 距重置标签 + 倒计时（左）｜绝对时间三档（右）
  var k = x.key;
  var ico = typeof zuIcon === "function" ? zuIcon("clock", 12, "qt-mu-clock") : "";   // 复用 ZU_ICONS，不写字面 svg
  return '<span class="qt-mu-rst">' +
    '<span class="qt-mu-rst-l">' + ico +
      '<span class="qt-mu-cdl" data-qi-f="wcdl-' + k + '">' + zuMuEsc(f["wcdl-" + k] || "") + "</span>" +
      '<span class="qt-mu-cd' + (x.countdownStatus === "ok" ? "" : " qt-mu-cd-soft") + '" data-qi-f="wcd-' + k + '">' + zuMuEsc(f["wcd-" + k] || "") + "</span>" +
    "</span>" +
    '<span class="qt-mu-rt" data-qi-ttl="wrt-' + k + '" title="' + zuMuEsc(f["wrtf-" + k] || "") + '">' +
      '<span class="qt-mu-rt-f" data-qi-f="wrtf-' + k + '">' + zuMuEsc(f["wrtf-" + k] || "") + "</span>" +
      '<span class="qt-mu-rt-s" data-qi-f="wrts-' + k + '">' + zuMuEsc(f["wrts-" + k] || "") + "</span>" +
      '<span class="qt-mu-rt-t" data-qi-f="wrtt-' + k + '">' + zuMuEsc(f["wrtt-" + k] || "") + "</span>" +
    "</span>" +
  "</span>";
}
function zuMuWinHtml(x, view) {
  var f = view.fields;
  var right = (x.amount ? '<span class="qt-mu-val" data-qi-f="wamt-' + x.key + '">' + zuMuEsc(x.amount) + "</span>" : "") +
    '<span class="qt-mu-val ' + (x.high ? "qt-mu-warn" : "qt-mu-used") + '" data-qi-f="wpct-' + x.key + '">' + zuMuEsc(f["wpct-" + x.key]) + "</span>";
  /* issue 1117：周窗 confirmed 固定窗的槽带配速刻度与「现在」竖线；悬停说明挂槽的 title（2px 线不吃指针，悬停不到） */
  var track = x.pct != null
    ? '<span class="qt-mu-track' + (x.pace ? " qt-mu-track-pace" : "") + '"' +
        (x.pace ? ' data-qi-ttl="pace-' + x.key + '" title="' + zuMuEsc(view.titles["pace-" + x.key] || "") + '"' : "") + ">" +
      '<span class="qt-mu-fill' + (x.high ? " qt-mu-high" : "") + '" data-qi-fill="' + x.key + '" style="width:' + (view.fills[x.key] || "0%") + '"></span>' +
      (x.pace ? '<span class="qt-mu-pace" data-qi-pace="' + x.key + '" aria-hidden="true" style="left:' + (view.paces[x.key] || "0%") + '"></span>' : "") +
      "</span>"
    : "";
  var resetRow = x.resetAtMs != null ? zuMuResetRowHtml(x, f) : "";   // v793：重置区独立成行（第一行只剩名称与百分比）
  var inner = '<span class="qt-mu-row"><span class="qt-mu-label" data-qi-f="wlabel-' + x.key + '">' + zuMuEsc(x.label) + "</span>" +
    '<span class="qt-mu-right">' + right + "</span></span>" + track + resetRow;
  if (x.link) {
    return '<button type="button" class="qt-mu-win" data-qi-period="' + zuMuEsc(x.link.id) + '" aria-pressed="false" data-selected="false" data-linked="">' + inner + "</button>";
  }
  return '<div class="qt-mu-win qt-mu-plain">' + inner + "</div>";
}
var ZU_MU_METRIC_LABELS = {
  total: ["总 Token", "Total tokens"], input: ["输入 Token", "Input tokens"], output: ["输出 Token", "Output tokens"],
  cache: ["缓存读取", "Cache read"], tps: ["平均输出速度", "Avg output speed"], calls: ["模型调用", "Model calls"]
};
function zuMuMetricHtml(fieldKey, fd) {
  var lab = ZU_MU_METRIC_LABELS[fieldKey] || [fieldKey, fieldKey];
  var hasTtl = fieldKey === "total" || fieldKey === "input" || fieldKey === "output" || fieldKey === "cache";   // 完整数值进 title（§4.5.11）
  var txt = fd && fd[fieldKey] != null ? fd[fieldKey] : "—";
  var mdKey = fieldKey === "cache" ? "hit" : "md-" + fieldKey;
  var md = fd && fd[mdKey] != null ? fd[mdKey] : "\u00a0";
  return '<span class="qt-mu-m"><span class="qt-mu-ml">' + L(lab[0], lab[1]) + '</span>' +
    '<strong class="qt-mu-mv" data-qi-f="' + fieldKey + '"' + (hasTtl ? ' data-qi-ttl="' + fieldKey + '"' : "") + ">" + zuMuEsc(txt) + "</strong>" +
    '<span class="qt-mu-md" data-qi-f="' + mdKey + '">' + (md === "\u00a0" ? md : zuMuEsc(md)) + "</span></span>";
}
function quotaModelUsageHTML(d, el) {
  /* 入口（quotaTipHTML 分支调用）：算视图 → 存 quotaTip.__zuMuPending 供 zuMuSyncShell/zuMuAfterShow 消费 → 返回整串。 */
  var view = zuMuView(d, el);
  if (typeof quotaTip !== "undefined" && quotaTip) quotaTip.__zuMuPending = view;
  var i, out = zuMuCss() + '<div class="qt-mu">';
  var fd = view.fields;   // 构建期就写入当前值（首屏免二次补丁；补丁只做增量对账）
  out += '<div class="qt-mu-h">' + view.title + "</div>";
  if (view.sub) out += '<div class="qt-mu-sub">' + view.sub + "</div>";
  if (view.bal) out += zuMuBalanceHtml(view.bal, view);
  if (view.wins.length) {
    out += '<div class="qt-mu-wins">';
    for (i = 0; i < view.wins.length; i++) out += zuMuWinHtml(view.wins[i], view);
    out += "</div>";
  }
  if (view.meta.length) {
    out += '<div class="qt-mu-meta">';
    for (i = 0; i < view.meta.length; i++) {
      if (view.meta[i][2] === "tools") {   // v793：调用次数与重置时间拆成两个独立 span（完整时间进 title）
        out += '<div class="qt-mu-mrow"><span class="qt-mu-ml">' + view.meta[i][0] + '</span><span class="qt-mu-mv2 qt-mu-tools">' +
          '<span class="qt-mu-tcalls" data-qi-f="tcalls">' + zuMuEsc(fd.tcalls || "") + "</span>" +
          (view.toolResetAt != null ? '<span class="qt-mu-treset" data-qi-f="treset" data-qi-ttl="treset" title="' + zuMuEsc(view.titles.treset || "") + '">' + zuMuEsc(fd.treset || "") + "</span>" : "") +
          "</span></div>";
        continue;
      }
      var mLong = view.meta[i][2] === "long";   // v796：长模型名行——标签列放开到内容宽、值降 −2px 小字档
      out += '<div class="qt-mu-mrow"><span class="qt-mu-ml' + (mLong ? " qt-mu-ml-long" : "") + '">' + view.meta[i][0] + '</span><span class="qt-mu-mv2' + (mLong ? " qt-mu-mv-long" : "") + '" data-qi-f="meta-' + i + '">' + view.meta[i][1] + "</span></div>";
    }
    out += "</div>";
  }
  out += '<div class="qt-mu-div"></div>';
  if (view.interactive) {
    if (!view.single) {
      out += '<div class="qt-mu-tabs" role="tablist" aria-label="' + L("统计周期", "Usage period") + '">';
      for (i = 0; i < view.periods.length; i++) {
        var p = view.periods[i];
        var ta = view.tabAttrs[p.id] || {};
        out += '<button type="button" class="qt-mu-tab" role="tab" id="zu-mu-tab-' + zuMuEsc(p.id) + '" data-qi-period="' + zuMuEsc(p.id) +
          '" aria-selected="' + (ta.selected ? "true" : "false") + '" tabindex="' + (ta.selected ? "0" : "-1") + '" aria-controls="zu-mu-panel">' + zuMuEsc(zuMuPeriodLabel(p.id)) + "</button>";
      }
      out += "</div>";
    }
    out += '<section class="qt-mu-panel" id="zu-mu-panel" role="tabpanel" tabindex="0"' +
      (view.single ? "" : ' aria-labelledby="zu-mu-tab-' + zuMuEsc(view.selected) + '"') + ">" +
      '<div class="qt-mu-range"><span data-qi-f="range">' + zuMuEsc(fd.range) + '</span><span class="qt-mu-scope" data-qi-f="scope">' + zuMuEsc(fd.scope) + "</span></div>" +
      '<div class="qt-mu-metrics">' + zuMuMetricHtml("total", fd) + zuMuMetricHtml("input", fd) + zuMuMetricHtml("output", fd) +
      zuMuMetricHtml("cache", fd) + zuMuMetricHtml("tps", fd) + zuMuMetricHtml("calls", fd) + "</div>" +
      '<div class="qt-mu-div"></div>' +
      '<div class="qt-mu-price"><div><div class="qt-mu-pl" data-qi-f="priceLabel">' + zuMuEsc(fd.priceLabel) + '</div><div class="qt-mu-pd" data-qi-f="priceDetail">' + zuMuEsc(fd.priceDetail) + "</div></div>" +
      '<strong class="qt-mu-pa" data-qi-f="price">' + zuMuEsc(fd.price) + "</strong></div></section>";
  } else if (view.noData) {
    out += '<div class="qt-mu-nodata" data-qi-f="nodata">' + zuMuEsc(view.noData) + "</div>";
  }
  out += '<div class="qt-mu-div"></div>' +
    '<div class="qt-mu-foot"><span data-qi-f="updated">' + zuMuEsc(fd.updated) + '</span><span>' + (d.floating ? L("点击 ↻ 刷新", "Click ↻ to refresh") : L("点击 chip 刷新", "Click chip to refresh")) + "</span></div>" +
    '<div class="qt-mu-note" data-qi-f="note">' + zuMuEsc(fd.note) + "</div>";
  out += "</div>";
  return out;
}

/* ---------- 原地补丁（签名幂等：结构没变只动文本/属性，不重建交互中的 DOM） ---------- */
function zuMuWalk(root, fn) {   // children 索引遍历（HTMLCollection 非数组；真实 DOM 与 VM 桩同形）
  var c = root.children;
  if (!c) return;
  for (var i = 0; i < c.length; i++) {
    fn(c[i]);
    zuMuWalk(c[i], fn);
  }
}
function zuMuSetText(el, txt) {
  var s = txt == null ? "" : String(txt);
  if (el.textContent !== s) el.textContent = s;
}
function zuMuPatch(view) {
  if (typeof quotaTip === "undefined" || !quotaTip) return;
  var ae = typeof document !== "undefined" ? document.activeElement : null;
  var focusId = ae && ae.id && String(ae.id).indexOf("zu-mu-tab-") === 0 ? String(ae.id) : null;
  zuMuWalk(quotaTip, function (node) {
    if (!node.getAttribute) return;
    var tf = node.getAttribute("data-qi-ttl");
    if (tf) {   // 完整数值进 title（§4.5.11）
      var tv = view.titles[tf];
      var curT = node.title || "";
      if (tv != null && curT !== String(tv)) node.title = String(tv);
      else if (tv == null && curT) node.title = "";
    }
    var f = node.getAttribute("data-qi-f");
    if (f) {
      if (f === "nodata") zuMuSetText(node, view.noData || "");
      else if (view.fields[f] != null) {
        if (f.indexOf("bal-") === 0 || f.indexOf("meta-") === 0) {
          if (node.innerHTML !== view.fields[f]) node.innerHTML = view.fields[f];   // QUI-U-02：已转义 HTML（余额符号/qt-cur 高亮），只写自己拼的串
        } else zuMuSetText(node, view.fields[f]);
      }
      if (f.indexOf("wcd-") === 0 && node.classList && typeof node.classList.toggle === "function") {   // v793：倒计时强弱样式随状态翻转
        node.classList.toggle("qt-mu-cd-soft", zuMuCdSoftOf(view.winByKey && view.winByKey[f.slice(4)]));
      }
      if (f.indexOf("wpct-") === 0) {   // ≥70% 走警示色（阈值翻转时补丁跟随）
        var wa = view.winAttrs[f.slice(5)];
        node.classList.toggle("qt-mu-warn", !!(wa && wa.high));
        node.classList.toggle("qt-mu-used", !(wa && wa.high));
      }
      return;
    }
    var fillKey = node.getAttribute("data-qi-fill");
    if (fillKey) {
      var wv = view.fills[fillKey];
      var target = wv != null ? wv : "0%";
      if (node.style.width !== target) node.style.width = target;
      node.classList.toggle("qt-mu-high", !!(view.winAttrs[fillKey] && view.winAttrs[fillKey].high));
      return;
    }
    var paceKey = node.getAttribute("data-qi-pace");
    if (paceKey) {   // issue 1117：配速线位置随时钟/口径变化只改 left（线元素在不在由结构签名决定）
      var pTarget = view.paces[paceKey];
      if (pTarget != null && node.style.left !== pTarget) node.style.left = pTarget;
      return;
    }
    var per = node.getAttribute("data-qi-period");
    if (per) {
      var tab = view.tabAttrs[per];
      if (tab && node.classList.contains("qt-mu-tab")) {
        node.setAttribute("aria-selected", tab.selected ? "true" : "false");
        node.setAttribute("tabindex", tab.tabindex);
        return;
      }
      var row = view.winByPeriod[per];
      if (row) {
        node.setAttribute("aria-pressed", row.pressed);
        node.setAttribute("data-selected", row.selected ? "true" : "false");
        node.setAttribute("data-linked", row.linked);
      }
    }
  });
  if (view.interactive && !view.single && view.selected) {
    var panel = quotaTip.querySelector("#zu-mu-panel");
    if (panel && panel.setAttribute && panel.getAttribute("aria-labelledby") !== "zu-mu-tab-" + view.selected) {
      panel.setAttribute("aria-labelledby", "zu-mu-tab-" + view.selected);
    }
  }
  if (focusId) {
    var tabEl = quotaTip.querySelector("#" + focusId);
    if (tabEl && typeof tabEl.focus === "function") tabEl.focus({ preventScroll: true });
  }
}

/* ---------- 壳同步与 show/hide 生命周期（01 分片 showQuotaTip/hideQuotaTip 调用） ---------- */
function zuMuClearPending() {
  if (typeof quotaTip !== "undefined" && quotaTip) quotaTip.__zuMuPending = null;
}
function zuMuSyncShell(el, html) {
  /* 返回 true=内容已写（mu 重建或原地补丁）；false=legacy 走调用方原逻辑。 */
  if (typeof quotaTip === "undefined" || !quotaTip) return false;
  var view = quotaTip.__zuMuPending || null;
  if (!view) {
    if (zuMuHasCls(quotaTip, "zu-mu")) {
      quotaTip.classList.remove("zu-mu");
      quotaTip.style.maxWidth = "";   // 回落 cssText 里既有的 520px 帽（legacy 逐字节还原）
      quotaTip.__zuMuStruct = "";
      zuMuDetachDoc();
    }
    zuMuCdStop();   // v793：回退 legacy 布局即停倒计时调度
    return false;
  }
  if (typeof quotaTip.classList.add === "function") quotaTip.classList.add("zu-mu");
  quotaTip.style.maxWidth = "min(450px,calc(100vw - 16px))";   // 内联帽压过 cssText 的 520px（协议 §5.2）
  if (quotaTip.__zuMuStruct !== view.struct) {
    var ae = typeof document !== "undefined" ? document.activeElement : null;
    var focusId = ae && ae.id && String(ae.id).indexOf("zu-mu-tab-") === 0 ? String(ae.id) : null;
    quotaTip.innerHTML = html;   // 结构变了才重写；重建后焦点恢复到同 id 的 Tab（§5.4.7）
    if (focusId) {
      var tabEl = quotaTip.querySelector("#" + focusId);
      if (tabEl && typeof tabEl.focus === "function") tabEl.focus({ preventScroll: true });
    }
    quotaTip.__zuMuStruct = view.struct;
  }
  zuMuPatch(view);
  quotaTip.__zuTipSig = html;   // 签名按新串记账：legacy 比对路径不重写
  return true;
}
function zuMuInteractiveOpen() {
  if (typeof quotaTip === "undefined" || !quotaTip || typeof quotaTipFor === "undefined" || !quotaTipFor) return false;
  if (quotaTip.style.display !== "block" || !zuMuHasCls(quotaTip, "zu-mu")) return false;
  return !!(zuMuCur && zuMuCur.interactive);
}
/* issue 982：多来源清单面板（锚的视图 mode.kind==="group"，面板里有 ↻ 与名称按钮）同属可交互浮层——
 * 锚点离开延迟关、指针得以跨间隙进面板（协议 §5.4.4 语义的扩展；单源 legacy 明细仍立即关）。 */
function zuQtPanelOpen() {
  try {
    return !!(typeof quotaTipFor !== "undefined" && quotaTipFor && quotaTipFor.__zuQ && quotaTipFor.__zuQ.mode &&
      quotaTipFor.__zuQ.mode.kind === "group" && typeof quotaTip !== "undefined" && quotaTip && quotaTip.style.display === "block");
  } catch (e) { return false; }
}
function zuMuScheduleHideIfInteractive(anchor) {   // 协议 §5.4.4：可交互时锚点离开延迟 260ms；不可交互走既有立即关
  if (quotaTipFor !== anchor) return false;
  if (zuQtPanelOpen()) {   // issue 982：清单面板——同款延迟关
    if (!zuMuHideTimer) zuMuHideTimer = setTimeout(function () { zuMuHideTimer = 0; hideQuotaTip(); }, 260);
    return true;
  }
  if (!zuMuInteractiveOpen()) return false;
  if (!zuMuHideTimer) {
    zuMuHideTimer = setTimeout(function () { zuMuHideTimer = 0; hideQuotaTip(); }, 260);
  }
  return true;
}
function zuMuLeave(anchor) {   // 11 分片 chip/floating mouseleave 的接线入口：true=调用方不要再关（已按可交互浮层延迟关，
  // 让指针能跨间隙进浮层；或浮层属于别的锚点——别的锚点的离开不关它，QUI-U-01）；false=交给调用方按既有语义立即关。绝不抛错。
  try {
    if (typeof quotaTipFor !== "undefined" && quotaTipFor && quotaTipFor !== anchor) return true;
    return !!(typeof zuMuScheduleHideIfInteractive === "function" && zuMuScheduleHideIfInteractive(anchor));
  } catch (e) { return false; }
}
function zuMuBlurKeepsTip(anchor) {   // 11 分片 chip / 浮动刷新按钮 blur 的接线入口：true=焦点进了浮层不关，其余 false。绝不抛错。
  try {
    var ae = typeof document !== "undefined" ? document.activeElement : null;
    return !!(zuMuInteractiveOpen() && ae && ae !== anchor && typeof quotaTip.contains === "function" && quotaTip.contains(ae));
  } catch (e) { return false; }
}
function zuMuCancelHide() {
  if (zuMuHideTimer) { clearTimeout(zuMuHideTimer); zuMuHideTimer = 0; }
}
function zuMuEnter(anchor) {   // 11 分片锚点 mouseenter/focus 的接线入口：指针/焦点真正回到本锚点才取消待定的离开隐藏。
  // v792：数据刷新的重画（showQuotaTip 的「悬停中数据刷新」路径）不得取消——指针已走远时那会让浮层一直悬挂。
  try {
    if (typeof quotaTipFor !== "undefined" && quotaTipFor && quotaTipFor !== anchor) return;   // 浮层属于别的锚点：别人的离开排程照走
    zuMuCancelHide();
  } catch (e) { }
}
function zuMuOnHide() {   // hideQuotaTip 的 mu 侧清理：定时器清零、外点监听即摘、壳复位（含 dispose/stale 路径）
  zuMuCancelHide();
  zuMuCdStop();   // v793：关闭即停倒计时调度（不留后台任务）
  zuMuDetachDoc();
  zuMuNeedFullSent = false;   // QUI-C-08：打开周期结束，下个周期可再触发一次补推
  zuMuCur = null;
  try {
    if (typeof quotaTip !== "undefined" && quotaTip) {
      if (zuMuHasCls(quotaTip, "zu-mu")) {
        quotaTip.classList.remove("zu-mu");
        quotaTip.style.maxWidth = "";
        quotaTip.__zuMuStruct = "";
      }
      quotaTip.__zuMuPending = null;
    }
  } catch (e) { }
}
function zuMuHasCls(el, name) {   // classList 判能：VM 切片沙箱的桩元素可能没有 DOMTokenList
  var cl = el && el.classList;
  return !!(cl && typeof cl.contains === "function" && cl.contains(name));
}
function zuMuArmDoc() {   // 外点关闭：单实例 document pointerdown(capture)，关闭即摘（含 hideQuotaTip 路径）
  if (zuMuDocArmed || typeof document === "undefined" || !document.addEventListener) return;
  zuMuDocArmed = true;
  document.addEventListener("pointerdown", zuMuDocDown, true);
}
function zuMuDetachDoc() {
  if (!zuMuDocArmed || typeof document === "undefined" || !document.removeEventListener) return;
  zuMuDocArmed = false;
  document.removeEventListener("pointerdown", zuMuDocDown, true);
}
function zuMuDocDown(e) {
  if (!zuMuInteractiveOpen() && !zuQtPanelOpen()) { zuMuDetachDoc(); return; }   // Quota Monitor 1.1 R2：多来源清单面板同样外点即关
  var t = e && e.target;
  if (!t) return;
  if (quotaTip.contains(t)) return;
  if (quotaTipFor && (t === quotaTipFor || (quotaTipFor.contains && quotaTipFor.contains(t)))) return;
  hideQuotaTip();
}

/* ---------- v793 倒计时调度：整个浮层一个单次定时器，只在可见期间运行 ---------- */
var zuMuCdTimer = 0;
var zuMuCdResumeReg = false;
function zuMuCdShown() {   // 浮层在场且是 mu 壳（legacy 内容不跑倒计时）
  if (typeof quotaTip === "undefined" || !quotaTip) return false;
  if (quotaTip.style.display !== "block" || !zuMuHasCls(quotaTip, "zu-mu") || !zuMuCur) return false;
  if (quotaTip.isConnected === false) return false;   // 壳已从文档摘除（实例销毁）：停表
  var anchor = zuMuCur.el;
  if (anchor && anchor.isConnected === false) return false;   // 锚点已销毁：停表，等下一帧重画再武装
  return true;
}
function zuMuCdStop() {
  if (zuMuCdTimer) { clearTimeout(zuMuCdTimer); zuMuCdTimer = 0; }
}
function zuMuCdSoftOf(x) { return !(x && x.countdownStatus === "ok"); }   // 到点/过期/无倒计时 → 次级样式
function zuMuCdStatusChanged(prev, next) {   // 补丁路径的翻转检测：任一窗口倒计时状态变化（到点/恢复）→ 行高变了要重摆
  if (!prev || !prev.winByKey || !next || !next.wins) return false;
  for (var i = 0; i < next.wins.length; i++) {
    var p = prev.winByKey[next.wins[i].key];
    if (p && p.countdownStatus !== next.wins[i].countdownStatus) return true;
  }
  return false;
}
function zuMuCdSyncDom(v) {   // 只改倒计时与绝对时间三档文本、配速线的位置与说明（不重建 DOM、不测量布局、不发请求）
  zuMuWalk(quotaTip, function (node) {
    if (!node.getAttribute) return;
    var paceKey = node.getAttribute("data-qi-pace");   // issue 1117：配速线位置随倒计时同一拍推进
    if (paceKey) {
      if (v.paces[paceKey] != null && node.style.left !== v.paces[paceKey]) node.style.left = v.paces[paceKey];
      return;
    }
    var pt = node.getAttribute("data-qi-ttl");   // issue 1117：配速槽的悬停说明同一拍对账（其余 title 键归 zuMuPatch）
    if (pt && pt.indexOf("pace-") === 0 && v.titles[pt] != null && node.title !== v.titles[pt]) node.title = v.titles[pt];
    var f = node.getAttribute("data-qi-f");
    if (!f) return;
    if (f.indexOf("wcd") !== 0 && f.indexOf("wrt") !== 0) return;
    if (v.fields[f] != null) zuMuSetText(node, v.fields[f]);
    if (f.indexOf("wcd-") === 0 && node.classList && typeof node.classList.toggle === "function") {
      node.classList.toggle("qt-mu-cd-soft", zuMuCdSoftOf(v.winByKey && v.winByKey[f.slice(4)]));   // 状态翻转（到点）时样式跟随
    }
  });
}
function zuMuCdApply(v, nowMs) {   // 按真实当前时间重算各窗口倒计时与配速线位置；返回到下一次文本变化的毫秒（0=无需再排）
  if (!v || !v.wins || !v.wins.length) return 0;
  var en = zuMuLangEn(), next = 0, changed = false, flipped = false;
  for (var i = 0; i < v.wins.length; i++) {
    var x = v.wins[i];
    if (x.resetAtMs == null) continue;
    var cd = zuMuCountdown(x.resetAtMs, nowMs, en);
    var st = x.countdownStatus === "stale" ? "stale" : cd.kind;   // 过期快照不随时间翻转（不给精确倒计时）
    var txt = st === "stale" ? "" : (st === "due" ? (en ? "Waiting for quota refresh" : "等待额度刷新") : cd.text);
    /* 标签随状态走：到点后「距重置/距到期」要撤掉，否则会读成「距重置 等待额度刷新」 */
    var lbl = st === "ok" ? (x.resetKind === "expires" ? (en ? "Expires in" : "距到期") : (en ? "Resets in" : "距重置"))
      : (st === "stale" ? (en ? "Last query" : "上次查询") : "");
    if (v.fields["wcd-" + x.key] !== txt) { v.fields["wcd-" + x.key] = txt; changed = true; }
    if (v.fields["wcdl-" + x.key] !== lbl) { v.fields["wcdl-" + x.key] = lbl; changed = true; }
    if (x.countdownStatus !== st) { x.countdownStatus = st; changed = true; flipped = true; }   // ok→due 翻转要跟着改样式
    x.cdText = txt; x.cdLabel = lbl;
    var tiers = zuMuTimeTiers(x.resetAtMs, nowMs, en);   // 「今日」形态跨天会变，一并对账
    if (v.fields["wrtt-" + x.key] !== tiers.today) { v.fields["wrtt-" + x.key] = tiers.today; changed = true; }
    if (v.fields["wrts-" + x.key] !== tiers.short) { v.fields["wrts-" + x.key] = tiers.short; changed = true; }
    if (cd.kind === "ok" && cd.nextMs > 0) next = next === 0 ? cd.nextMs : Math.min(next, cd.nextMs);
  }
  for (i = 0; i < v.wins.length; i++) {   // issue 1117：带配速线的窗口，位置与说明随倒计时同一拍按当前时钟重算（无线的窗口不算）
    var xw = v.wins[i];
    if (!xw.pace || !xw.link) continue;
    var np = zuMuPace(xw.link, nowMs);
    if (!np) continue;
    var pos = zuMuPacePos(np, v.rem), pt2 = zuMuPaceTitle(np, xw.pct, en);
    if (v.paces[xw.key] !== pos) { v.paces[xw.key] = pos; changed = true; }
    if (v.titles["pace-" + xw.key] !== pt2) { v.titles["pace-" + xw.key] = pt2; changed = true; }
    xw.pace = np;
  }
  if (changed) zuMuCdSyncDom(v);
  if (flipped && typeof zuTipPlace === "function" && v.el) {   // v793-R1：翻转改行高（到点字号回次级/英文窄屏换行），按锚点重摆防盖住 chip
    try { zuTipPlace(v.el); } catch (ePlace) { }
  }
  return next;
}
function zuMuCdArm() {   // 打开/重画后调用：立即按真实时间算一次，再按下一次变化时刻排单次定时器（重入不叠加）
  zuMuCdStop();
  if (!zuMuCdShown()) return;
  var next = zuMuCdApply(zuMuCur, zuMuNowMs());
  if (!(next > 0)) return;   // 全部到期或无效：不排（等新帧重画再武装）
  zuMuCdTimer = setTimeout(zuMuCdTick, Math.max(ZU_MU_CD_MIN_MS, Math.min(next, ZU_MU_CD_MAX_MS)));
  if (!zuMuCdResumeReg && typeof onVisibilityResume === "function") {   // 隐藏期停表；切回可见按真实时间重算（复用既有可见性机制）
    zuMuCdResumeReg = true;
    onVisibilityResume(function () { if (zuMuCdShown()) zuMuCdArm(); }, 150);
  }
}
function zuMuCdTick() {
  zuMuCdTimer = 0;
  if (!zuMuCdShown()) return;
  if (typeof zuDocHidden === "function" && zuDocHidden()) return;   // 隐藏期不续排（切回可见由 onVisibilityResume 重新武装）
  var next = zuMuCdApply(zuMuCur, zuMuNowMs());
  if (next > 0) zuMuCdTimer = setTimeout(zuMuCdTick, Math.max(ZU_MU_CD_MIN_MS, Math.min(next, ZU_MU_CD_MAX_MS)));
}

/* ---------- 请求调度与响应守卫（协议 §4.1/§5.4.5/§5.4.8） ---------- */
function zuMuCacheStore(key, result, failed, noRetry) {   // failed=整包失败条目（10s 内不重发）；noRetry=bad_request 等本键永久不重试
  if (!key) return;
  var srcId = String(result && result.sourceId != null ? result.sourceId : "");
  var kills = [];
  zuMuCache.forEach(function (v, k) {
    /* 同源换代际的旧条目即弃；超量先丢最旧（Map 迭代序=插入序） */
    if (k === key) return;
    if ((srcId && String(k).indexOf(srcId + "|") === 0) || zuMuCache.size - kills.length >= 8) kills.push(k);
  });
  for (var i = 0; i < kills.length; i++) zuMuCache.delete(kills[i]);
  zuMuCache.set(key, { at: Date.now(), result: result, failed: !!failed, noRetry: !!noRetry });
}
function zuMuAfterShow(el) {
  if (typeof quotaTip === "undefined" || !quotaTip) return;
  zuMuEnsureWiring();
  /* v792：这里不再取消离开隐藏——本函数既被指针/焦点进入触发，也被「悬停中数据刷新」重画触发，
   * 后者会取消已排程的隐藏，让指针走远后的浮层一直悬挂。取消只走 zuMuEnter（真进入）与浮层 mouseenter。 */
  if (zuMuEscSuppressUntil > zuMuNow() && quotaTipFor === zuMuEscAnchor) { hideQuotaTip(); return; }   // Esc 还焦触发锚点 focus 开浮层：同锚点抑制窗内立即回收
  /* Quota Monitor 1.1 R2：多来源清单面板是可交互浮层（↻ / 名称按钮）——外点即关。经 ··· 菜单打开时指针既不在锚上也不在
     面板里，两侧的 mouseleave 都不会来：不接外点，面板会一直盖在状态行上（隔离浏览器 toolbar@641 实录：下一档宽度的原生胶囊
     中心点被面板盖住）。 */
  if (zuQtPanelOpen()) { zuMuArmDoc(); return; }
  var view = quotaTip.__zuMuPending || null;
  if (!view) { zuMuCur = null; zuMuCdStop(); return; }
  zuMuCur = view;
  zuMuCdArm();   // v793：打开即按真实时间算倒计时，并按下一次变化时刻排单次定时器（重入不叠加）
  if (!view.interactive) return;   // 无 Tab/面板（不可用/不一致/远端）：只展示原因，不发请求
  zuMuArmDoc();
  if (!view.cacheKey || view.remote || !view.providerId || typeof pluginRequest !== "function") return;
  var hit = zuMuCache.get(view.cacheKey);
  if (hit) {
    if (hit.noRetry) return;   // bad_request 类：等代际或实例变化（键含两者），本键不再发起
    if (Date.now() - hit.at < (hit.failed ? ZU_MU_FAIL_MS : ZU_MU_FRESH_MS)) return;   // 新鲜快照/失败冷却期内：零请求
  }
  if (zuMuInflight && zuMuInflight.key === view.cacheKey) return;   // 在途：600ms 对账与重入不重发
  if (typeof pluginRequest !== "function") return;
  var extra = { providerId: view.providerId, generation: view.generation, remote: false };
  if (view.sid) extra.sid = view.sid;   // 无会话 id（草稿/新会话）不发该键：空串会被域判 bad_request
  /* 只在「该供应商已按模型分源、且本 pane 的模型在映射里」时才带 modelId（描述符里的 modelMapped，由窗格实例算好）：
   * 其余情形的请求与升版前逐字相同——部署过程中新渲染端先热更、明细域文件后生效时，旧域的请求白名单里没有这个键，
   * 带上会整包 bad_request。渲染端不挑源、不传范围，源由主进程按映射定。 */
  if (view.model && view.modelMapped) extra.modelId = view.model;
  var reqKey = view.cacheKey, reqView = view;
  zuMuInflight = { key: reqKey };
  pluginRequest("quota-detail-usage", extra, function (result) {
    if (zuMuInflight && zuMuInflight.key === reqKey) zuMuInflight = null;
    zuMuOnResult(el, reqKey, reqView, result);
  });
}

function zuMuOnResult(anchor, reqKey, reqView, result) {
  /* 响应守卫（§5.4.8）；整包失败按 §5.4.11 v1.2 落 error 态并记 10s 冷却（不得停在加载中）。 */
  if (!result || typeof result !== "object" || !reqView) return;
  var failedEntry = null;
  if (result.ok !== true) {   // 整包失败：失败条目进缓存（10s 冷却 / bad_request 不重试），屏上按 error 态显示
    var reason = typeof result.reason === "string" && result.reason ? result.reason : "internal";
    /* QUI-C-08（协议 v1.3 §4.3）：过期回执不能用旧视图重发——子进程按域的当前视图算 instanceId，
     * 旧 reqView 核对必再被丢弃（白发一次进程、屏面停在加载态）。改发一次 need-full-snapshot
     * 请主进程立即补推全量帧（带最新 modelUsage/generation），新帧走正常 showQuotaTip →
     * zuMuAfterShow 以新 cacheKey 发新请求。有界：每个打开周期一次（关闭时清）；第二次仍 stale 才写失败缓存显中性提示。 */
    if (reason === "stale_generation" || reason === "stale_period") {
      /* QUI-C-09：浮层已关（或已换锚点）时才到的过期回执＝补推前置条件不满足：直接丢弃，不写失败缓存
       * （否则 10s 内重开同键停在「额度周期已更新」而不重查；数据不失真但白等一轮冷却） */
      if (quotaTipFor !== anchor || quotaTip.style.display !== "block") return;
      if (!zuMuNeedFullSent && typeof pluginRequest === "function") {
        zuMuNeedFullSent = true;
        pluginRequest("need-full-snapshot");
        return;
      }
    }
    failedEntry = { failed: true, reason: reason };
  } else {
    if (String(result.sourceId) !== reqView.srcId) return;
    if (String(result.generation) !== reqView.generation) return;
    if (!result.periods || typeof result.periods !== "object") return;
    var curIds = {}, id;
    for (var i = 0; i < reqView.periods.length; i++) curIds[reqView.periods[i].id] = String(reqView.periods[i].instanceId || reqView.periods[i].id);
    for (id in result.periods) {
      if (!Object.prototype.hasOwnProperty.call(result.periods, id)) continue;
      if (!curIds[id]) return;   // 消失的周期：整包丢弃
      var p = result.periods[id];
      if (p && p.instanceId != null && String(p.instanceId) !== curIds[id]) return;
    }
  }
  zuMuCacheStore(reqKey, failedEntry || result, !!failedEntry, !!(result && result.reason === "bad_request"));
  /* 数值落地：当前打开视图与请求同键即可重建（showQuotaTip 重入会换视图对象，键不变）；
   * 结构签名不变 → 只补丁数值，不重建交互中的 DOM（§5.4.6）。 */
  var curView = zuMuCur || (typeof quotaTip !== "undefined" && quotaTip ? quotaTip.__zuMuPending : null);
  if (curView && curView.cacheKey === reqKey && typeof quotaTip !== "undefined" && quotaTip &&
      quotaTipFor === anchor && quotaTip.style.display === "block") {
    var fresh = zuMuView(curView.d, curView.el);
    var flipped = zuMuCdStatusChanged(curView, fresh);   // v793-R2：回执补丁路径的翻转不走 cdApply，这里补重摆（否则短暂不按锚点摆位）
    if (quotaTip.__zuMuPending === curView) quotaTip.__zuMuPending = fresh;
    if (zuMuCur === curView) zuMuCur = fresh;
    zuMuPatch(fresh);
    if (flipped && typeof zuTipPlace === "function" && fresh.el) { try { zuTipPlace(fresh.el); } catch (eFlip) { } }
  }
}

/* ---------- 交互（协议 §5.4.2/3：pointerdown 响应、键盘 roving、Esc、外点） ---------- */
function zuMuEnsureWiring() {
  if (zuMuWired || typeof quotaTip === "undefined" || !quotaTip || !quotaTip.addEventListener) return;
  zuMuWired = true;
  quotaTip.addEventListener("mouseenter", zuMuCancelHide);
  quotaTip.addEventListener("mouseleave", zuMuTipLeave);
  quotaTip.addEventListener("pointerdown", zuMuTipPointerDown);
  quotaTip.addEventListener("mousedown", zuMuTipMouseDown);
  quotaTip.addEventListener("click", zuMuTipClick);
  quotaTip.addEventListener("keydown", zuMuTipKeyDown);
  quotaTip.addEventListener("pointerup", zuMuPointerDone);
  quotaTip.addEventListener("pointercancel", zuMuPointerDone);
  if (typeof window !== "undefined" && !window.__zuMuTest) {
    window.__zuMuTest = {   // 仅供测试的纯函数挂钩（VM 用例直测选择记忆/签名/守卫/文案）
      view: zuMuView, memGet: zuMuMemGet, memSet: zuMuMemSet, memKey: zuMuMemKey, rangeText: zuMuRangeText,
      esc: zuMuEsc, instancesHash: zuMuInstancesHash, priceInfo: zuMuPriceInfo, noteText: zuMuNoteText,
      selMem: function () { return zuMuSelMem; }, cache: function () { return zuMuCache; },
      inflight: function () { return zuMuInflight; }, cur: function () { return zuMuCur; },
      statusChanged: function (a, b) { return zuMuCdStatusChanged(a, b); },
      select: zuMuSelect, keepsTip: zuMuBlurKeepsTip, interactiveOpen: zuMuInteractiveOpen, cacheStore: zuMuCacheStore,
      onResult: zuMuOnResult, periodLabel: zuMuPeriodLabel, tps: zuMuTpsText, scopeText: zuMuScopeText,
      onHide: zuMuOnHide, leave: zuMuLeave, syncShell: zuMuSyncShell,
      countdown: zuMuCountdown, timeTiers: zuMuTimeTiers, parseTime: zuMuParseTime, setNow: function (ms) { zuMuNowOverride = ms; },
      cdArm: zuMuCdArm, cdStop: zuMuCdStop, cdTimer: function () { return zuMuCdTimer; },
      pace: zuMuPace, pacePos: zuMuPacePos, paceTitle: zuMuPaceTitle
    };
  }
}
function zuMuPointerDone() {   // QUI-U-03：按下后拖出再松开等 click 被取消时，延迟清 pointerSel 防吞后续键盘 click
  if (zuMuPointerSel) setTimeout(function () { zuMuPointerSel = null; }, 0);
}
function zuMuTipLeave() {
  if (zuQtPanelOpen()) {   // issue 982：清单面板——指针离开面板 120ms 后关（同 mu 口径）
    if (!zuMuHideTimer) zuMuHideTimer = setTimeout(function () { zuMuHideTimer = 0; hideQuotaTip(); }, 120);
    return;
  }
  if (!quotaTip.classList.contains("zu-mu")) return;   // legacy 内容不经此（离开关闭归 chip mouseleave 链）
  /* v792：不再要求「可交互」——帧变不可交互（无周期/不可用）时外点监听已摘，这里再返回就没人关了，浮层悬挂。 */
  if (quotaTip.style.display !== "block") return;
  if (!zuMuHideTimer) {
    zuMuHideTimer = setTimeout(function () { zuMuHideTimer = 0; hideQuotaTip(); }, 120);
  }
}
function zuMuTipMouseDown(e) {
  if (!quotaTip.classList.contains("zu-mu")) return;
  e.stopPropagation();   // 浮层内所有 pointer/click 不冒泡到宿主（§5.4.2）
  e.preventDefault();    // 防宿主失焦/流式重绘吞掉点击（tests.md §6 门禁：焦点在 pointerdown 里显式落位）
}
function zuMuTipPointerDown(e) {
  if (!quotaTip.classList.contains("zu-mu")) return;
  e.stopPropagation();
  var per = e.target && e.target.closest ? e.target.closest("[data-qi-period]") : null;
  if (!per || per.tagName !== "BUTTON") return;
  zuMuPointerSel = per;
  zuMuPointerSelAt = Date.now();
  if (typeof per.focus === "function") per.focus({ preventScroll: true });
  if (per.classList.contains("qt-mu-win") || per.classList.contains("qt-mu-tab")) {
    zuMuSelect(per.getAttribute("data-qi-period"));   // 窗口行与 Tab 在 pointerdown 同步生效（tpsTabActivate 同款问题）
  }
}
function zuMuTipClick(e) {
  if (!quotaTip.classList.contains("zu-mu")) return;
  e.stopPropagation();
  var per = e.target && e.target.closest ? e.target.closest("[data-qi-period]") : null;
  if (!per || per.tagName !== "BUTTON") return;
  if (zuMuPointerSel === per && Date.now() - zuMuPointerSelAt < 600) { zuMuPointerSel = null; return; }   // QUI-U-03：pointerdown 已处理且 600ms 内：鼠标 click 去重（残留/过期不再吞键盘 click）
  zuMuSelect(per.getAttribute("data-qi-period"));   // 键盘原生 click（无 pointerdown）路径
}
function zuMuSelect(id) {   // 行/Tab 共用选择路径：只改本地选择，不发 quota-poke/refresh（§5.4.2）
  var v = zuMuCur;
  if (!v || !v.interactive || !v.byId[id]) return;
  zuMuMemSet(v.key, v.generation, id);
  if (id === v.selected) { zuMuPatch(v); return; }
  var fresh = zuMuView(v.d, v.el);   // memSet 后重算：selected 已指向新 id，fields 跟随
  if (quotaTip.__zuMuPending === v) quotaTip.__zuMuPending = fresh;
  if (zuMuCur === v) zuMuCur = fresh;
  zuMuPatch(fresh);
  zuMuScrollTabIntoView(fresh.selected);
}
function zuMuScrollTabIntoView(id) {   // 选中 Tab 滚到可见（单行横滚；元素级 scrollLeft，无监听）
  if (typeof quotaTip === "undefined" || !quotaTip) return;
  var rail = quotaTip.querySelector(".qt-mu-tabs");
  var tab = id ? quotaTip.querySelector("#zu-mu-tab-" + id) : null;
  if (!rail || !tab || rail.hidden) return;
  try {
    var a = tab.getBoundingClientRect(), b = rail.getBoundingClientRect();
    if (a.left < b.left) rail.scrollLeft -= b.left - a.left + 2;
    else if (a.right > b.right) rail.scrollLeft += a.right - b.right + 2;
  } catch (e) { }
}
function zuMuTipKeyDown(e) {
  if (!quotaTip.classList.contains("zu-mu")) return;
  var key = e && e.key;
  if (key === "Escape") {
    var ae = typeof document !== "undefined" ? document.activeElement : null;
    if (!ae || !quotaTip.contains(ae)) return;   // 只在焦点确实在浮层内时处理
    e.stopPropagation();
    e.preventDefault();
    var anchor = quotaTipFor;
    hideQuotaTip();
    zuMuEscSuppressUntil = zuMuNow() + ZU_MU_ESC_SUPPRESS_MS;
    zuMuEscAnchor = anchor;
    if (anchor && typeof anchor.focus === "function") anchor.focus({ preventScroll: true });   // 焦点还给锚点（focus 开浮层由抑制窗回收）
    return;
  }
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
  var t = e.target;
  if (!t || !t.classList || !t.classList.contains("qt-mu-tab")) return;
  var v = zuMuCur;
  if (!v || !v.interactive) return;
  var tabs = [], i;
  for (i = 0; i < v.periods.length; i++) tabs.push(v.periods[i].id);
  var idx = tabs.indexOf(v.selected);
  if (key === "Home") idx = 0;
  else if (key === "End") idx = tabs.length - 1;
  else idx = (idx + (key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  e.preventDefault();
  e.stopPropagation();
  var id = tabs[idx];
  zuMuSelect(id);
  var tab = quotaTip.querySelector("#zu-mu-tab-" + id);
  if (tab && typeof tab.focus === "function") tab.focus({ preventScroll: true });   // 选择跟随焦点
  zuMuScrollTabIntoView(id);
}
function zuMuAnchorKeyDown(e) {   // 锚点 chip：ArrowUp/Down 把焦点移入选中 Tab（既有 Enter/Space 刷新链不动）
  if (e && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    if (!zuMuInteractiveOpen() || quotaTipFor !== this) return;
    e.preventDefault();
    e.stopPropagation();
    var id = zuMuCur && zuMuCur.selected;
    var tab = id ? quotaTip.querySelector("#zu-mu-tab-" + id) : null;
    if (tab && typeof tab.focus === "function") tab.focus({ preventScroll: true });
  }
}
