/* src/overlay/05-resmon-report.js —— 资源与性能中心：本地诊断报告 / A·B 验收模板 / lagfix 配置迁移与外部冲突视图 / 持久日志行脱敏 */
/* 接口契约：resource-center-interfaces.md（git 历史） §B.7；报告段落：plans/03 §6；迁移表：plans/03 §5 + phase0/01 §3。
 * 本分片是纯同步视图与纯函数：无定时器、无监听、无 observer、无浮层根、不发 pluginRequest，
 * 因此没有需要登记的 dispose 句柄；渲染入口由 05-resmon-settings / 05-resmon-tooltip 既有面板调用。
 * 依赖（均在其余 05-perf / 05-resmon 分片实现，此处只在函数体内按冻结接口调用）：
 *   registry: zuRcEsc zuRcCfg zuRcSetCfg zuRcMetricDef zuRcReasonText zuRcFmtMs zuRcFmtBytes
 *             zuRcFmtBytesFull zuRcFmtRate zuRcFmtInt zuRcFmtSec ZU_RC_METRICS ZU_RC_SCOPES
 *   store:    zuRcStoreGet zuRcStoreSample zuRcStoreEvents zuRcStorePerf zuRcStoreHasV2
 *   observe:  zuPerfSnapshot        patch: zuPatchStatus zuPatchConflict
 * 隐私红线（phase0/10 §5）：报告与日志行不含正文、按键、密钥、URL、完整路径；文本出口恒经 zuRcScrub。
 * 外部 lagfix 边界（plans/03 §4）：只读检测、fail-closed；不自动停用 / 卸载 / 修改其配置；
 * lagfix.settings.v1 只读导入、永不写入（防上游 storage 事件回环，phase0/01 §8 风险 10）。 */

var ZU_RC_REP_MAX_EVENTS = 8;      /* 报告事件时间线最多条数 */
var ZU_RC_REP_URL_PH = "[URL已脱敏]";
var ZU_RC_REP_PATH_PH = "[路径已脱敏]";
var ZU_RC_REP_KEY_PH = "[凭据已脱敏]";
var ZU_RC_LAGFIX_SINCE = 0;        /* 首次检测到外部信号的时刻（进程级记忆，重载即重置） */

/* lagfix.settings.v1 逐键迁移规则（plans/03 §5 + phase0/01 §3）。
 * st：ok=可导入  off=导入为关（补丁 / 实验 / T1 一律关）  skip=不导入  retired=已退役。
 * kind：bool=严格布尔  num=严格数值并钳制  tier=数值取最近档。
 * 「需验证」状态当前无键使用：上游补丁语义一律先导入为关，真机验收通过后才由用户手动开启。 */
var ZU_RC_MIG_RULES = [
  { k: "observe", st: "ok", kind: "bool", def: true, dst: "observe", zh: "只读性能观测总开关" },
  { k: "throttleMs", st: "ok", kind: "num", def: 120, min: 30, max: 1000, dst: "throttleMs", zh: "通知合并基础窗口 ms" },
  { k: "logMaxMB", st: "ok", kind: "tier", def: 50, clampMin: 5, clampMax: 1000, tiers: [20, 50, 100, 200], dst: "diagnostics.logBudgetMB", zh: "诊断日志预算（最近档）" },
  { k: "warnMs", st: "ok", kind: "num", def: 50, min: 1, max: 4999, dst: "thresholds.warnMs", zh: "帧 P95 预警阈值 ms" },
  { k: "badMs", st: "ok", kind: "num", def: 100, min: 2, max: 10000, dst: "thresholds.badMs", zh: "帧 P95 危险阈值 ms" },
  { k: "collectSec", st: "ok", kind: "tier", def: 5, clampMin: 1, clampMax: 120, tiers: [1, 3, 5, 10, 30], dst: "collectSec", zh: "观测聚合周期 s（最近档）" },
  { k: "scrollDiagOn", st: "ok", kind: "bool", def: true, dst: "observations.scroll", zh: "滚动观测" },
  { k: "sessionDiagOn", st: "ok", kind: "bool", def: true, dst: "observations.session", zh: "多会话观测" },
  { k: "inputLagOn", st: "ok", kind: "bool", def: true, dst: "observations.input", zh: "输入延迟观测" },
  { k: "lafDiagOn", st: "ok", kind: "bool", def: true, dst: "observations.laf", zh: "LoAF 观测" },
  { k: "lafCtxOn", st: "ok", kind: "bool", def: true, dst: "observations.lafCtx", zh: "LoAF 上下文观测" },
  { k: "paneDiagOn", st: "ok", kind: "bool", def: true, dst: "observations.pane", zh: "侧栏与回前台观测" },
  { k: "switchDiagOn", st: "ok", kind: "bool", def: true, dst: "observations.switch", zh: "会话切换观测" },
  { k: "throttleOn", st: "off", dst: "patches.throttle", zh: "渲染通知合并（补丁）" },
  { k: "adaptiveOn", st: "off", dst: "patches.adaptive", zh: "卡顿自适应节流（补丁）" },
  { k: "switchGuardOn", st: "off", dst: "patches.switchGuard", zh: "切换会话保护（补丁）" },
  { k: "hiddenSkipOn", st: "off", dst: "patches.hidden", zh: "后台降频（补丁）" },
  { k: "bigSessionOn", st: "off", dst: "patches.bigSession", zh: "大历史会话保护（补丁）" },
  { k: "maskOffOnScroll", st: "off", dst: "patches.mask", zh: "滚动遮罩优化（补丁）" },
  { k: "paneSwitchGuardOn", st: "off", dst: "patches.paneSwitch", zh: "侧栏开合保护（补丁）" },
  { k: "paneHoldOn", st: "off", dst: "patches.paneHold", zh: "面板常开保护（补丁）" },
  { k: "refocusGuardOn", st: "off", dst: "patches.refocus", zh: "回前台保护（补丁）" },
  { k: "loadOlderPaceOn", st: "off", dst: "patches.pace", zh: "大会话翻页降频（实验）" },
  { k: "turnContentVisOn", st: "off", dst: "patches.cv", zh: "长回合渲染减负（实验）" },
  { k: "panelQuietOn", st: "off", dst: "patches.quiet", zh: "面板进一步合并（实验）" },
  { k: "switchBackfillPageOn", st: "off", dst: "patches.backfill", zh: "切换后大页补页（实验）" },
  { k: "stormGuardOn", st: "off", dst: "patches.stormGuard", zh: "连续卡顿时放慢刷新（实验，上游 v0.4.6 新增键）" },
  { k: "timerDiagOn", st: "off", dst: "observations.timer", zh: "第三方定时器归因（T1 实验）" },
  { k: "badgeText", st: "skip", zh: "旧固定角标文本（并入新 UI，不迁移独立角标）" },
  { k: "badgeMode", st: "skip", zh: "旧固定角标模式（并入新 UI，不迁移独立角标）" },
  { k: "autoUpdateCheckOn", st: "skip", zh: "旧独立更新检查（更新复用本插件更新器，不导入为自动联网）" },
  { k: "badgeVisible", st: "retired", zh: "上游已退役（A8 起不再读取），不恢复" },
  { k: "loadOlderPageLimitOn", st: "retired", zh: "上游 v0.4.3 已退役，不恢复" }
];

var ZU_RC_REP_EVENT_ZH = {
  frame: "帧", commit: "投影提交", longtask: "长任务", laf: "长帧 LoAF", scroll: "滚动",
  input: "输入延迟", switch: "会话切换", pane: "侧栏开合", refocus: "回前台", browser: "浏览器面板",
  older: "历史补页", session: "多会话", timer: "定时器", task: "插件任务", dom: "DOM", heap: "JS Heap"
};

/* ---------------------------------------------------------------- 公共小工具 */

function zuRcRepIsN(v) { return typeof v === "number" && isFinite(v); }

function zuRcRepPad2(n) { return (n < 10 ? "0" : "") + n; }

function zuRcRepClock(ms) {
  var d = new Date(zuRcRepIsN(ms) ? ms : Date.now());
  try { return zuRcRepPad2(d.getHours()) + ":" + zuRcRepPad2(d.getMinutes()) + ":" + zuRcRepPad2(d.getSeconds()); } catch (e) { return "--:--:--"; }
}

function zuRcRepAge(ms) {
  if (!zuRcRepIsN(ms)) return null;
  var s = Math.round((Date.now() - ms) / 1000);
  if (s < 0) s = 0;
  if (s < 60) return s + "s";
  return Math.floor(s / 60) + "m" + zuRcRepPad2(s % 60) + "s";
}

function zuRcRepMsOr(v, na) { return zuRcRepIsN(v) ? zuRcFmtMs(v) : na; }
function zuRcRepPxOr(v, na) { return zuRcRepIsN(v) ? zuRcFmtInt(Math.round(v)) + "px" : na; }   // 位移量纲是像素不是毫秒（v0.4.6 报告段修正）
function zuRcRepIntOr(v, na) { return zuRcRepIsN(v) ? zuRcFmtInt(Math.round(v)) : na; }
/* 常规中位数（v0.4.6 口径）：偶数条取中间两值的平均，不是 nearest-rank 上中位。 */
function zuRcRepMedian(a) {
  if (!Array.isArray(a) || !a.length) return null;
  var s = a.slice().sort(function (x, y) { return x - y; });
  var m = s.length >> 1;
  return (s.length % 2) ? s[m] : (s[m - 1] + s[m]) / 2;
}

function zuRcRepPct(part, total) { return (zuRcRepIsN(part) && zuRcRepIsN(total) && total > 0) ? Math.round((part / total) * 100) + "%" : "—"; }

function zuRcRepReason(reason) {
  if (reason === null || reason === undefined || reason === "") return "";
  if (typeof zuRcReasonText === "function") { try { return String(zuRcReasonText(reason)); } catch (e) { } }
  return String(reason);
}

/* 报告各段生成兜底：任何一段异常都不得让整份报告失败。 */
function zuRcRepTry(out, fn) {
  try { fn(); } catch (e) { out.push(L("（该段生成异常，已跳过）", "(section skipped after an error)")); }
}

/* ---------------------------------------------------------------- 脱敏 */

/* 导出前强制过一遍：绝对路径（/Users/… /home/… /Volumes/… /private/var /tmp /var /etc /opt /usr、
 * 含空格路径段、~ …、C:\…）、URL（http/https/ws/wss/file）、疑似密钥（key=/token=/secret=/
 * password=/authorization=/client_secret=/access_token= 等带前缀参数名与 Bearer …）替换为占位符。 */
function zuRcScrub(text) {
  var s = String(text === null || text === undefined ? "" : text);
  s = s.replace(/https?:\/\/[^\s"'<>）)】。，；]+/g, ZU_RC_REP_URL_PH);
  s = s.replace(/wss?:\/\/[^\s"'<>）)】。，；]+/g, ZU_RC_REP_URL_PH);
  s = s.replace(/file:\/\/[^\s"'<>）)】。，；]+/gi, ZU_RC_REP_URL_PH);
  s = s.replace(/[A-Za-z]:\\[^\s"'<>）)】。，；]+/g, ZU_RC_REP_PATH_PH);
  /* Unix 根路径（含 /Volumes /private/var /tmp 等）整体替换；含空格段仅在「空格 + 段名 + /」
   * 时并入同一路径（如 App Support/x、My Disk/d.bin），纯散文词后无 / 不吞，防误吃普通句子。 */
  s = s.replace(/\/(?:Users|home|Volumes|private|var|tmp|etc|opt|usr)\/[^\s"'<>）)】。，；]+(?: [^\s"'<>）)】。，；]+\/[^\s"'<>）)】。，；]*)*/g, ZU_RC_REP_PATH_PH);
  s = s.replace(/~[\\/][^\s"'<>）)】。，；]+/g, ZU_RC_REP_PATH_PH);   // ~[\\/]：Windows 波浪线反斜杠形态（2026-11-30 审查）
  s = s.replace(/\b((?:[A-Za-z0-9_-]+_)?(?:key|token|secret|password|authorization|apikey|api_key))[=:]\S+/gi, "$1=" + ZU_RC_REP_KEY_PH);
  s = s.replace(/Bearer\s+\S+/gi, "Bearer " + ZU_RC_REP_KEY_PH);
  return s;
}

/* ---------------------------------------------------------------- 报告文本 */

/* 一份报告共享同一份观测快照：zuPerfSnapshot 的明细环按 fp 去重（zuPerfDetailOut），段段现取会让
 * 第二个及之后的消费段拿到空明细（长帧构成/自身回调名等「假 0」）——报告入口置一次起点，
 * zuRcRepPerfSnap 在本份内只算一次并复用（含 sessions/jump 等既有段的同源饥饿）。 */
var ZU_RC_REP_SNAP_ONCE = undefined;

function zuRcReportText() {
  ZU_RC_REP_SNAP_ONCE = null;   // 本份报告起点：其后首次取快照算出并冻结到报告结束
  var out = [];
  out.push(L("资源与性能中心 · 本地诊断报告", "Resource & Performance Center · local diagnostic report"));
  out.push(L("生成时间 ", "generated at ") + zuRcRepClock() +
    L(" · 本报告为本地只读观察数据，已脱敏：不含会话正文、按键内容、密钥、URL 与完整路径。",
      " · read-only local observations, scrubbed: no message content, key input, secrets, URLs or full paths."));
  zuRcRepTry(out, function () { zuRcRepEnv(out); });
  zuRcRepTry(out, function () { zuRcRepMetrics(out); });
  zuRcRepTry(out, function () { zuRcRepFrame(out); });
  zuRcRepTry(out, function () { zuRcRepFrameMix(out); });
  zuRcRepTry(out, function () { zuRcRepScrollDom(out); });
  zuRcRepTry(out, function () { zuRcRepSessions(out); });
  zuRcRepTry(out, function () { zuRcRepTasks(out); });
  zuRcRepTry(out, function () { zuRcRepJumpNav(out); });
  zuRcRepTry(out, function () { zuRcRepStorm(out); });
  zuRcRepTry(out, function () { zuRcRepPatches(out); });
  zuRcRepTry(out, function () { zuRcRepEvents(out); });
  zuRcRepTry(out, function () { zuRcRepOverhead(out); });
  zuRcRepTry(out, function () { zuRcRepLimits(out); });
  ZU_RC_REP_SNAP_ONCE = undefined;   // 报告结束解除冻结，报告外的单段调用行为不变
  return zuRcScrub(out.join("\n"));
}

function zuRcRepPerfSnap() {
  if (ZU_RC_REP_SNAP_ONCE !== undefined) {
    if (ZU_RC_REP_SNAP_ONCE === null) {
      var s0 = null;
      try { if (typeof zuPerfSnapshot === "function") s0 = zuPerfSnapshot(); } catch (e) { s0 = null; }
      if (!s0 && typeof zuRcStorePerf === "function") { try { s0 = zuRcStorePerf(); } catch (e2) { s0 = null; } }
      ZU_RC_REP_SNAP_ONCE = (s0 && typeof s0 === "object") ? s0 : null;
    }
    return ZU_RC_REP_SNAP_ONCE;
  }
  var snap = null;
  try { if (typeof zuPerfSnapshot === "function") snap = zuPerfSnapshot(); } catch (e) { snap = null; }
  if (!snap && typeof zuRcStorePerf === "function") { try { snap = zuRcStorePerf(); } catch (e2) { snap = null; } }
  return snap && typeof snap === "object" ? snap : null;
}

function zuRcRepObserveOn() {
  var cfg = zuRcCfg();
  return !!(cfg && cfg.observe);
}

function zuRcRepSec(out, title) { out.push(""); out.push("[" + title + "]"); }

/* 段 1：环境 / 版本 / 能力 */
function zuRcRepEnv(out) {
  zuRcRepSec(out, L("环境与版本", "environment"));
  var ps = null;
  try { ps = window.__zusagePluginState; } catch (e) { ps = null; }
  /* 插件版本：plugin-updater.cjs 推送键是 currentVersion；旧键 version 优先保留（2026-12-04 修正「未取得」） */
  var ver = null;
  if (ps && typeof ps === "object") {
    if (typeof ps.version === "string" && ps.version.length <= 32) ver = ps.version;
    else if (typeof ps.currentVersion === "string" && ps.currentVersion.length <= 32) ver = ps.currentVersion;
  }
  out.push(L("插件版本：", "plugin version: ") + (ver || L("未取得", "unavailable")));
  /* v0.4.6：宿主版本随插件状态推送（app.getVersion()）；旧主进程未推送时如实标注 */
  var hostVer = ps && typeof ps.hostVersion === "string" && ps.hostVersion ? String(ps.hostVersion).slice(0, 32) : null;
  out.push(L("宿主版本：", "host version: ") + (hostVer || L("未取得（旧主进程未推送）", "unavailable (older main process)")));
  var plat = null;
  try { plat = navigator.platform; } catch (e2) { plat = null; }
  out.push(L("宿主平台：", "host platform: ") + (plat ? String(plat).slice(0, 32) : L("未知", "unknown")));
  var cfg = zuRcCfg();
  out.push(L("配置 schema：", "config schema: ") + (cfg && zuRcRepIsN(cfg.schemaVersion) ? "v" + cfg.schemaVersion : L("未知", "unknown")));
  var hasV2 = false;
  try { hasV2 = zuRcStoreHasV2() === true; } catch (e3) { hasV2 = false; }
  out.push(L("主进程 V2 资源帧：", "main-process V2 frame: ") + (hasV2
    ? L("已收到", "received")
    : L("未收到（尚未收到 V2 资源帧；旧主进程需完全重启以加载新采样器）", "not received yet (older main process needs a full restart)")));
  var caps = null;
  try { var st = zuRcStoreGet(); caps = st && st.caps; } catch (e4) { caps = null; }
  if (caps && typeof caps === "object") {
    var parts = [];
    for (var k in caps) {
      if (!Object.prototype.hasOwnProperty.call(caps, k)) continue;
      var v = caps[k];
      if (typeof v === "number" || typeof v === "boolean") parts.push(k + "=" + v);
      else if (typeof v === "string" && v.length <= 24) parts.push(k + "=" + v);
      else parts.push(k + "=…");
      if (parts.length >= 12) break;
    }
    out.push(L("能力（caps）：", "capabilities: ") + (parts.length ? parts.join("; ") : L("空", "empty")));
  } else {
    out.push(L("能力（caps）：未采集（尚未收到资源帧）", "capabilities: not collected (no resource frame yet)"));
  }
  try { if (window.__zusageMobileMode) out.push(L("当前为移动远控页：无宿主主进程采样。", "mobile remote page: no host sampling here.")); } catch (e5) { }
  if (typeof zuRcFfDiag === "function") {
    try {
      var ff = zuRcFfDiag();
      if (ff && ff.component) {
        var ffParts = [ff.component];
        if (ff.version) ffParts.push("v" + ff.version);
        if (ff.source) ffParts.push(ff.source);
        if (ff.sensor) ffParts.push("sensor=" + ff.sensor);
        if (ff.errorCode) ffParts.push("err=" + ff.errorCode);
        out.push(L("硬件传感器组件（Fastfetch）：", "hardware sensor (Fastfetch): ") + ffParts.join(" · "));
      }
    } catch (eFf) { }
  }
}

/* 段 2：11 指标及质量（逐项 state/quality/样本年龄，不可用写原因，绝不写假 0） */
function zuRcRepMetrics(out) {
  zuRcRepSec(out, L("资源指标 · 状态与质量", "resource metrics · state and quality"));
  var cfg = zuRcCfg();
  var scopes = cfg && Array.isArray(cfg.enabledScopes) && cfg.enabledScopes.length ? cfg.enabledScopes : ["system", "electron", "plugin"];
  var metrics = (typeof ZU_RC_METRICS !== "undefined" && ZU_RC_METRICS) || [];
  if (!metrics.length) { out.push(L("注册表不可用。", "registry unavailable.")); return; }
  for (var i = 0; i < metrics.length; i++) {
    var m = metrics[i];
    if (!m || !m.id) continue;
    var cells = [];
    for (var j = 0; j < scopes.length; j++) {
      var scope = scopes[j];
      cells.push(scope + "=" + zuRcRepMetricCell(m, scope, cfg));
    }
    out.push("  " + (m.zh || m.id) + "（" + m.id + "）：" + cells.join(L("　", " | ")));
  }
  out.push(L("  边界：系统包含应用资源，应用可能包含插件资源，三个范围不可直接相加；有效 0 与不可用分别陈述。",
    "  scope note: system ⊃ electron ⊃ plugin; scopes must not be summed; a real 0 is never an \"unavailable\"."));
}

function zuRcRepMetricCell(m, scope, cfg) {
  var mOn = !cfg || !cfg.metrics || cfg.metrics[m.id] !== false;
  var scopesOk = !m.scopes || !m.scopes.length || m.scopes.indexOf(scope) >= 0;
  if (!scopesOk) return L("不适用", "n/a");
  if (!mOn) return L("未采集（指标未启用）", "not collected (metric off)");
  var s = null;
  try { s = zuRcStoreSample(m.id, scope); } catch (e) { s = null; }
  if (!s || typeof s !== "object") return L("未采集（等待资源帧或宿主不支持）", "not collected (awaiting frame / unsupported)");
  var txt = zuRcRepSampleVal(m, s, scope);
  var head = txt === null ? L("值不可用", "value unavailable") : txt;
  var meta = String(s.state || "unknown") + (s.quality ? "/" + s.quality : "");
  var age = zuRcRepAge(s.sampledAt);
  var line = head + "（" + meta;
  if (age) line += L("，样本 ", ", sample ") + age + L(" 前", " ago");
  var why = zuRcRepReason(s.reason);
  if (why && s.state && s.state !== "ok") line += L("，原因：", ", reason: ") + why;
  return line + "）";
}

function zuRcRepSampleVal(m, s, scope) {
  var unit = (m.unit && m.unit[scope]) || m.unit || "";
  /* memory:system 的真实样本（sysmon os.totalmem）：value 是已用字节、values.pct 才是百分比。注册表口径写 percent，
   * 直接拿 value 套 percent 会输出「11112947712%」（2026-12-04 真机报告实证）——样本带 pct 就按 pct，并附已用 / 总量。 */
  if (m.id === "memory" && s.values && typeof s.values === "object" && zuRcRepIsN(s.values.pct)) {
    var memTxt = Math.round(s.values.pct * 10) / 10 + "%";
    if (zuRcRepIsN(s.values.used) && zuRcRepIsN(s.values.total)) {
      memTxt += L("（已用 ", " (used ") + zuRcFmtBytes(s.values.used) + L(" / 总量 ", " / total ") + zuRcFmtBytes(s.values.total) + L("）", ")");
    }
    return memTxt;
  }
  if (zuRcRepIsN(s.value)) {
    var v = s.value;
    if (unit === "percent") return Math.round(v * 10) / 10 + "%";
    if (unit === "bytes") return zuRcFmtBytes(v);
    if (unit === "bytes/s") return zuRcFmtRate(v);
    if (unit === "count") return zuRcFmtInt(Math.round(v));
    if (unit === "celsius") return Math.round(v) + "°C";
    if (unit === "seconds") return zuRcFmtSec(v);
    if (unit === "ms") return zuRcFmtMs(v);
    return String(Math.round(v * 100) / 100);
  }
  var vals = s.values;
  if (vals && typeof vals === "object") {
    if (zuRcRepIsN(vals.rx) && zuRcRepIsN(vals.tx)) return "↓" + zuRcFmtRate(vals.rx) + " ↑" + zuRcFmtRate(vals.tx);
    if (zuRcRepIsN(vals.read) && zuRcRepIsN(vals.write)) return L("读 ", "R ") + zuRcFmtRate(vals.read) + L(" 写 ", " / W ") + zuRcFmtRate(vals.write);
  }
  /* 采集成功但没有标量：storage:system 是逐卷表（statfs 按卷，跨卷汇总无意义，样本不带 value / values），
   * 写「值不可用」会与括号里的 ok 自相矛盾（2026-12-04 真机报告实证）——如实说明是已采集的卷表 */
  if (s.state === "ok") {
    return m.id === "storage" ? L("已采集（卷表，无数值汇总）", "collected (volume table, no scalar)")
      : L("已采集（无数值汇总）", "collected (no scalar)");
  }
  return null;
}

/* 段 3：帧 / 提交 / 长任务 / LoAF */
function zuRcRepFrame(out) {
  zuRcRepSec(out, L("帧 / 提交 / 长任务 / LoAF", "frames / commits / long tasks / LoAF"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var fr = snap.frame;
  if (fr && typeof fr === "object") {
    out.push(L("帧间隔（30 秒真实窗）：P50 ", "frame interval (30s window): P50 ") + zuRcRepMsOr(fr.p50, L("无样本", "n/a")) +
      " · P95 " + zuRcRepMsOr(fr.p95, L("无样本", "n/a")) +
      L(" · 窗口最长 ", " · max in window ") + zuRcRepMsOr(fr.max, L("无样本", "n/a")) +
      L(" · 以来最长 ", " · longest since attach ") + zuRcRepMsOr(fr.allTimeMax !== undefined ? fr.allTimeMax : fr.windowMax, L("无样本", "n/a")) +
      " · n=" + zuRcRepIntOr(fr.n, "0"));
    if (!zuRcRepIsN(fr.p95)) out.push(L("  无有效帧：不宣称流畅（窗口隐藏或刚启动）。", "  no valid frames: smoothness is not claimed (hidden or just started)."));
  } else {
    out.push(L("帧间隔：未采集（帧观测未运行）。", "frame interval: not collected."));
  }
  var cm = snap.commit;
  if (cm && typeof cm === "object") {
    out.push(L("投影提交（通知≈提交，非帧率）：P50 ", "commits (notification≈commit, not fps): P50 ") + zuRcRepMsOr(cm.p50, L("无样本", "n/a")) +
      " · P95 " + zuRcRepMsOr(cm.p95, L("无样本", "n/a")) + " · n=" + zuRcRepIntOr(cm.n, "0"));
  }
  var lt = snap.longTask;
  if (lt && typeof lt === "object" && (zuRcRepIsN(lt.count) || zuRcRepIsN(lt.max))) {
    /* 周期值每个采集拍清零；sinceStart（2026-12-04）是自挂载以来累计——两种口径并陈，不再自相矛盾 */
    var ltAll = lt.sinceStart && typeof lt.sinceStart === "object" ? lt.sinceStart : null;
    out.push(L("Long Task（≥50ms）：本周期 ", "long tasks (≥50ms): period ") + zuRcRepIntOr(lt.count, "0") + L(" 次 · 最长 ", " · max ") + zuRcRepMsOr(lt.max, L("无样本", "n/a")) +
      (ltAll
        ? L("；以来累计 ", "; since attach ") + zuRcRepIntOr(ltAll.count, "0") + L(" 次 · 累计最长 ", " · max ") + zuRcRepMsOr(ltAll.max, L("无样本", "n/a")) +
          (zuRcRepIsN(ltAll.totalMs) ? L(" · 累计阻塞 ", " · blocked ") + zuRcFmtMs(ltAll.totalMs) : "")
        : "") +
      L("（周期值每个采集拍清零）", " (period counters reset each collect tick)"));
  } else {
    out.push(L("Long Task：不支持（宿主无 LongTask API）——不能用帧模拟，不填 0。", "long tasks: unsupported (no LongTask API); never faked from frames."));
  }
  var laf = snap.laf;
  if (laf && typeof laf === "object") {
    if (laf.supported === false) {
      out.push(L("LoAF：不支持（宿主无 long-animation-frame）。", "LoAF: unsupported."));
    } else {
      var ctx = laf.ctxCounts && typeof laf.ctxCounts === "object" ? laf.ctxCounts : (laf.ctx && typeof laf.ctx === "object" ? laf.ctx : {});
      var lafAll = laf.sinceStart && typeof laf.sinceStart === "object" ? laf.sinceStart : null;
      out.push(L("LoAF：本周期 ", "LoAF: period count ") + zuRcRepIntOr(laf.count, "0") + L(" 次 · 最长 ", " · max ") + zuRcRepMsOr(laf.max, L("无样本", "n/a")) +
        (lafAll
          ? L("；以来累计 ", "; since attach ") + zuRcRepIntOr(lafAll.count, "0") + L(" 次 · 累计最长 ", " · max ") + zuRcRepMsOr(lafAll.max, L("无样本", "n/a"))
          : "") +
        L(" · 上下文计数 notify=", " · ctx notify=") + zuRcRepIntOr(ctx.notify, "0") + " flush=" + zuRcRepIntOr(ctx.flush, "0") +
        " scroll=" + zuRcRepIntOr(ctx.scroll, "0") + " other=" + zuRcRepIntOr(ctx.other, "0") +
        L(" · 保留明细 ", " · kept details ") + (Array.isArray(laf.detail) ? laf.detail.length : 0) + L(" 条", ""));
      out.push(L("  LoAF 明细只含脚本 basename、函数名、触发类型与时长（v0.4.6 起补 preMs/renderMs 两段），不含路径与行列；脚本来源为宿主 renderer，不能归因浏览器 guest 内部。",
        "  LoAF details keep script basenames, function names, invoker types and durations (v0.4.6 adds preMs/renderMs), never paths or line/column; host renderer attribution cannot reach browser guests."));
      var det = Array.isArray(laf.detail) ? laf.detail : [];
      if (det.length) {
        var top = det[det.length - 1] || {};
        var fnTxt = top.fn ? String(top.fn).slice(0, 64) : L("（未记录）", "(not recorded)");
        var typeTxt = top.type ? String(top.type).slice(0, 24) : L("（未记录）", "(not recorded)");
        out.push(L("  最近一条长帧：最贵脚本 ", "  last long frame: costliest script ") + fnTxt +
          L(" · 触发类型 ", " · invoker type ") + typeTxt +
          L(" · 样式布局前 ", " · pre-layout ") + zuRcRepMsOr(top.preMs, L("未记录", "n/a")) +
          L(" / 后 ", " / render ") + zuRcRepMsOr(top.renderMs, L("未记录", "n/a")));
      }
    }
  } else {
    out.push(L("LoAF：未采集。", "LoAF: not collected."));
  }
}

/* 段 4：滚动 / 输入 / DOM / Heap */
function zuRcRepScrollDom(out) {
  zuRcRepSec(out, L("滚动 / 输入 / DOM / Heap", "scroll / input / DOM / heap"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var sc = snap.scroll;
  if (sc && typeof sc === "object") {
    out.push(L("滚动（事件后 200ms 窗）：P95 ", "scroll (200ms after events): P95 ") + zuRcRepMsOr(sc.p95, L("无样本", "n/a")) +
      L(" · 最长 ", " · max ") + zuRcRepMsOr(sc.max, L("无样本", "n/a")) +
      L(" · 计时事件 ", " · timed events ") + zuRcRepIntOr(sc.events, "0") +
      L(" / 全部滚动 ", " / all scroll events ") + zuRcRepIntOr(sc.anyEvents, "0") +
      (sc.mismatch === true ? L(" · 选择器失配（计时事件为 0 但有滚动）", " · selector mismatch (scrolls seen, none timed)") : ""));
  } else {
    out.push(L("滚动：未采集。", "scroll: not collected."));
  }
  var inp = snap.input;
  if (inp && typeof inp === "object" && (zuRcRepIsN(inp.p95) || zuRcRepIsN(inp.max))) {
    out.push(L("输入延迟（按键→下一帧代理值，不读取内容）：P95 ", "input latency (keydown→rAF proxy, no content): P95 ") + zuRcRepMsOr(inp.p95, L("无样本", "n/a")) +
      L(" · 最长 ", " · max ") + zuRcRepMsOr(inp.max, L("无样本", "n/a")) + " · n=" + zuRcRepIntOr(inp.samples, "0"));
  } else {
    out.push(L("输入延迟：不可用（输入框选择器失配或未采样）；代理值缺失不填 0。", "input latency: unavailable (selector mismatch or not sampled); never filled with 0."));
  }
  /* 快照的 dom 是对象 {count, peak, heapMB, turns}（2026-12-04 修正：此前读裸数字恒显「无样本/宿主不支持」）；
   * 旧快照的裸数字形状保留兜底。 */
  var dm = snap.dom && typeof snap.dom === "object" ? snap.dom
    : (zuRcRepIsN(snap.dom) ? { count: snap.dom, peak: snap.domPeak, heapMB: snap.heapMB } : null);
  out.push(L("DOM 节点：", "DOM nodes: ") + zuRcRepIntOr(dm ? dm.count : null, L("无样本", "n/a")) +
    L("（30s 峰值 ", " (30s peak ") + zuRcRepIntOr(dm ? dm.peak : null, L("无样本", "n/a")) + "）");
  out.push(L("JS Heap：", "JS heap: ") + (dm && zuRcRepIsN(dm.heapMB)
    ? Math.round(dm.heapMB) + " MB" + L("（performance.memory 口径，非独占物理内存）", " (performance.memory, not exclusive physical memory)")
    : L("宿主不支持（performance.memory 缺失）。", "unsupported (performance.memory missing).")));
}

/* 段 4b：长帧构成（v0.4.6 归因可信化）——基于 ≥100ms 长帧明细环（最近 N 条，本段为下界）。
 * 四类并排：本插件（最贵脚本来自 zusage-overlay.js 注入；其中落在帧时间范围内的自身回调按 self
 * 环计入，差值即「回调之后同一任务里的其它工作」）/ 无脚本帧（按 renderMs 占比 ≥50% 拆「样式/
 * 布局」与「脚本之外」）/ 第三方（按最贵脚本函数名或来源聚合前 3）。明细里从未出现注入脚本身份
 * 时如实提示「源码地址可能未生效」——此时本插件帧会被计入第三方，不下假结论。 */
function zuRcRepFrameMix(out) {
  zuRcRepSec(out, L("长帧构成（≥100ms 长帧明细环，下界）", "long-frame mix (≥100ms detail ring, lower bound)"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var laf = snap.laf && typeof snap.laf === "object" ? snap.laf : null;
  if (snap.observations && !snap.observations.laf) { out.push(L("未采集（LoAF 观测关闭）。", "not collected (LoAF observation off).")); return; }
  if (laf && laf.supported === false) { out.push(L("宿主不支持 LoAF，无长帧明细可归因。", "host lacks LoAF support; no long-frame details to attribute.")); return; }
  /* 生产快照的 detail 是 zuPerfDetailOut 的数组切片；对象带 items 的旧形状只作兜底 */
  var det = (laf && Array.isArray(laf.detail)) ? laf.detail
    : (laf && laf.detail && Array.isArray(laf.detail.items)) ? laf.detail.items : [];
  if (!det.length) { out.push(L("暂无 ≥100ms 长帧明细（近期没有长帧）。", "no ≥100ms long-frame details yet (no long frames recently).")); return; }
  var plugin = [], noScript = [], third = [], sawOwnSrc = false;
  function topOf(it) { var sc = Array.isArray(it.scripts) && it.scripts.length ? it.scripts[0] : null; return (sc && typeof sc.n === "string") ? sc.n : ""; }
  for (var i = 0; i < det.length; i++) {
    var it = det[i] || {};
    var scripts = Array.isArray(it.scripts) ? it.scripts : [];
    if (!scripts.length) noScript.push(it);
    else if (topOf(it) === "zusage-overlay.js") plugin.push(it);
    else third.push(it);
    for (var w = 0; w < scripts.length; w++) if (scripts[w] && scripts[w].n === "zusage-overlay.js") { sawOwnSrc = true; break; }
  }
  function sumMs(list) { var t = 0; for (var k = 0; k < list.length; k++) if (zuRcRepIsN(list[k].ms)) t += list[k].ms; return t; }
  var n = det.length, totalMs = sumMs(det);
  /* self 环：t 是回调结束的墙钟，与长帧明细的 t（帧结束墙钟）同源——落在 [帧起点, 帧结束+5ms]
   * 的回调耗时计入该帧；每条 self 只归属一帧，不重复计入。 */
  var selfRaw = snap.self && snap.self.detail ? snap.self.detail : null;
  var selfItems = Array.isArray(selfRaw) ? selfRaw : (selfRaw && Array.isArray(selfRaw.items)) ? selfRaw.items : [];
  var selfUsed = {};
  function selfMsIn(fr) {
    if (!zuRcRepIsN(fr.t) || !zuRcRepIsN(fr.ms)) return 0;
    var lo = fr.t - fr.ms, sum = 0;
    for (var k = 0; k < selfItems.length; k++) {
      if (selfUsed[k]) continue;
      var st = selfItems[k] || {};
      if (!zuRcRepIsN(st.t) || !zuRcRepIsN(st.ms)) continue;
      if (st.t >= lo && st.t <= fr.t + 5) { sum += st.ms; selfUsed[k] = 1; }
    }
    return sum;
  }
  if (plugin.length) {
    var plugMs = sumMs(plugin);
    out.push(L("本插件（最贵脚本 = zusage-overlay.js 注入）：", "own plugin (top script = zusage-overlay.js injection): ") +
      plugin.length + "/" + n + L(" 帧 · 总时长 ", " frames · total ") + zuRcFmtMs(Math.round(plugMs)) +
      L(" · 占比 ", " · share ") + zuRcRepPct(plugMs, totalMs));
    if (snap.self === null || snap.self === undefined) {
      out.push(L("  自身回调未采集（self 观测关闭），「回调之后其它工作」差值不计。", "  own callbacks not collected (self observation off); remainder not computed."));
    } else {
      var selfSum = 0;
      for (var p = 0; p < plugin.length; p++) selfSum += selfMsIn(plugin[p]);
      out.push(L("  其中自身回调 ", "  own callbacks ") + zuRcFmtMs(Math.round(selfSum)) +
        L(" · 回调之后同一任务里的其它工作 ", " · other work in the same task after callbacks ") + zuRcFmtMs(Math.round(Math.max(0, plugMs - selfSum))));
    }
  } else {
    out.push(L("本插件：无（没有最贵脚本来自 zusage-overlay.js 的长帧）。", "own plugin: none (no long frame whose top script is the zusage-overlay.js injection)."));
  }
  if (noScript.length) {
    var styleN = 0;
    for (var q = 0; q < noScript.length; q++) {
      if (zuRcRepIsN(noScript[q].renderMs) && zuRcRepIsN(noScript[q].ms) && noScript[q].renderMs * 2 >= noScript[q].ms) styleN++;
    }
    out.push(L("无脚本帧：", "no-script frames: ") + noScript.length + "/" + n +
      L(" 帧 · 样式/布局 ", " frames · style/layout ") + styleN +
      L(" · 脚本之外的任务 ", " · tasks beyond scripts ") + (noScript.length - styleN) +
      L("（renderMs 占比 ≥50% 归样式/布局，读不到 renderMs 归脚本之外）", " (renderMs share ≥50% counts as style/layout; unreadable renderMs counts as beyond scripts)"));
  } else {
    out.push(L("无脚本帧：无。", "no-script frames: none."));
  }
  if (third.length) {
    var byKey = {};
    for (var t = 0; t < third.length; t++) {
      var it3 = third[t] || {};
      var key = (typeof it3.fn === "string" && it3.fn) ? it3.fn : (topOf(it3) || L("来源未知", "unknown source"));
      key = String(key).slice(0, 48);
      if (!byKey[key]) byKey[key] = { n: 0, ms: 0 };
      byKey[key].n++;
      if (zuRcRepIsN(it3.ms)) byKey[key].ms += it3.ms;
    }
    var keys = Object.keys(byKey).sort(function (a, b) { return byKey[b].n - byKey[a].n || byKey[b].ms - byKey[a].ms; });
    out.push(L("第三方（按最贵脚本函数名/来源，前 3）：", "third-party (by top script fn/source, top 3): ") +
      third.length + "/" + n + L(" 帧 · 总时长 ", " frames · total ") + zuRcFmtMs(Math.round(sumMs(third))) +
      L(" · 占比 ", " · share ") + zuRcRepPct(sumMs(third), totalMs));
    for (var k3 = 0; k3 < keys.length && k3 < 3; k3++) {
      out.push("  " + keys[k3] + " × " + byKey[keys[k3]].n + L(" · 总时长 ", " · total ") + zuRcFmtMs(Math.round(byKey[keys[k3]].ms)));
    }
  } else {
    out.push(L("第三方：无。", "third-party: none."));
  }
  if (!sawOwnSrc) out.push(L("注：明细里没有出现 zusage-overlay.js 脚本来源——注入源码地址可能未生效，本插件的长帧会被计入第三方。",
    "note: no zusage-overlay.js script source in details — the injected sourceURL may not be in effect; own long frames would be counted as third-party."));
}

/* 段 5：多会话 / 补页 / 切换 / 侧栏 / 回前台 / 浏览器 */
function zuRcRepSessions(out) {
  zuRcRepSec(out, L("多会话 / 补页 / 切换 / 侧栏 / 回前台 / 浏览器", "sessions / loadOlder / switches / pane / refocus / browser"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var ses = Array.isArray(snap.sessions) ? snap.sessions : [];
  if (ses.length) {
    var lines = [];
    for (var i = 0; i < ses.length && i < 5; i++) {
      var b = ses[i] || {};
      /* 快照的 visible 是 1/0（未知为 null）；布尔只兼容旧形状（2026-12-04 修正恒「?」） */
      lines.push("sid=" + (typeof b.sid === "string" ? b.sid.slice(0, 8) : "?") +
        L(" 可见=", " visible=") + (b.visible === true || b.visible === 1 ? "Y" : b.visible === false || b.visible === 0 ? "N" : "?") +
        (zuRcRepIsN(b.frames) ? " frames=" + b.frames : "") +
        (zuRcRepIsN(b.dom) ? " DOM=" + zuRcFmtInt(b.dom) : "") +
        (zuRcRepIsN(b.scrollP95) ? " scrollP95=" + zuRcFmtMs(b.scrollP95) : ""));
    }
    out.push(L("多会话分桶（≤5，LRU）：", "session buckets (≤5, LRU): ") + ses.length + L(" 个", ""));
    for (var j = 0; j < lines.length; j++) out.push("  " + lines[j]);
    out.push(L("  边界：多窗 / 多分栏共享 renderer，帧不能独占归属到单个会话。", "  note: panes share one renderer; frames cannot be owned by a single session."));
  } else {
    out.push(L("多会话：未采集（无会话桶样本）。", "sessions: not collected (no bucket samples)."));
  }
  /* 补页历史在 snap.older.events（2026-12-04 修正：此前读 snap.loadOlder / snap.scroll.loadOlder 恒空）；
   * 差分推断条目（prepend:1）没有耗时与行数，按推断口径单列。旧字段保留兜底。 */
  var old = Array.isArray(snap.older && snap.older.events) ? snap.older.events
    : (Array.isArray(snap.loadOlder) ? snap.loadOlder : (snap.scroll && Array.isArray(snap.scroll.loadOlder) ? snap.scroll.loadOlder : []));
  if (old.length) {
    var last = old[old.length - 1] || {};
    if (last.prepend === 1 && !zuRcRepIsN(last.ms)) {
      out.push(L("历史补页（最近 ", "loadOlder (last ") + old.length + L(" 条）：最近一次为差分推断", "): last is a diff estimate") +
        (zuRcRepIsN(last.px) ? L("，插入高度约 ", ", inserted ≈ ") + zuRcFmtInt(Math.round(last.px)) + "px" : "") +
        L("（推断值，非实测耗时）", " (estimated, not a measured duration)"));
    } else {
      out.push(L("历史补页（最近 ", "loadOlder (last ") + old.length + L(" 条）：最近一次 ", "): last call ") +
        (zuRcRepIsN(last.ms) ? zuRcFmtMs(last.ms) : L("耗时未知", "duration n/a")) +
        (zuRcRepIsN(last.rowsBefore) && zuRcRepIsN(last.rowsAfter)
          ? L("，行数 ", ", rows ") + zuRcFmtInt(last.rowsBefore) + " → " + zuRcFmtInt(last.rowsAfter)
          : L("，行数未知（store 形状失配）", ", rows unknown (store shape mismatch)")) +
        (last.ok === false ? L(" · 未正常结算", " · not settled") : "") +
        (last.trigger && typeof last.trigger === "string" ? L(" · 触发 ", " · trigger ") + last.trigger : ""));
    }
    /* v0.4.6：按触发方式三类聚合（滚动 / 初始 / 其它）。明细环只留最近 N 条，密集爆发会丢记录，
     * 本段为下界，不回退成 0。行数 = rowsAfter−rowsBefore 求和（负值不计）；耗时只算有 ms 的条目；
     * 差分推断条目（prepend:1，无耗时无行数）不进聚合。中位为常规中位数。 */
    var agg = { scroll: { n: 0, rows: 0, ms: [], bad: 0 }, initial: { n: 0, rows: 0, ms: [], bad: 0 }, other: { n: 0, rows: 0, ms: [], bad: 0 } };
    for (var oi = 0; oi < old.length; oi++) {
      var oe = old[oi] || {};
      if (oe.prepend === 1 && !zuRcRepIsN(oe.ms)) continue;
      var oc = agg[oe.trigger === "scroll" ? "scroll" : oe.trigger === "initial" ? "initial" : "other"];
      oc.n++;
      if (oe.ok === false) oc.bad++;
      if (zuRcRepIsN(oe.rowsBefore) && zuRcRepIsN(oe.rowsAfter) && oe.rowsAfter > oe.rowsBefore) oc.rows += (oe.rowsAfter - oe.rowsBefore);
      if (zuRcRepIsN(oe.ms)) oc.ms.push(oe.ms);
    }
    var aggRows = [], aggNames = [["scroll", L("滚动触发", "scroll-triggered")], ["initial", L("初始加载", "initial load")], ["other", L("其它/未知触发", "other/unknown trigger")]];
    for (var ai = 0; ai < aggNames.length; ai++) {
      var ac = agg[aggNames[ai][0]];
      if (!ac.n) continue;
      var total = null;
      if (ac.ms.length) { total = 0; for (var mi = 0; mi < ac.ms.length; mi++) total += ac.ms[mi]; }   // 全部无耗时→null 显「—」，不假 0
      aggRows.push("  " + aggNames[ai][1] + " × " + ac.n +
        L(" · 行数 ", " · rows ") + zuRcFmtInt(ac.rows) +
        L(" · 总耗时 ", " · total ") + zuRcRepMsOr(total, "—") +
        L(" · 中位 ", " · median ") + zuRcRepMsOr(zuRcRepMedian(ac.ms), "—") +
        L(" · 最长 ", " · max ") + zuRcRepMsOr(ac.ms.length ? Math.max.apply(null, ac.ms) : null, "—") +
        (ac.bad ? L(" · 未结算 ", " · unsettled ") + ac.bad : ""));
    }
    if (aggRows.length) {
      out.push(L("  按触发方式（明细环只留最近 " + old.length + " 条，本段为下界）：", "  by trigger (ring keeps last " + old.length + "; lower bound):"));
      for (var ri = 0; ri < aggRows.length; ri++) out.push(aggRows[ri]);
    }
  } else {
    out.push(L("历史补页：未采集（近期无调用或未包装）。", "loadOlder: not collected (no recent calls)."));
  }
  var sw = snap.switch || {};
  var swItems = Array.isArray(sw.items) ? sw.items : [];
  if (swItems.length) {
    var lastSw = swItems[swItems.length - 1] || {};
    out.push(L("会话切换：最近 ", "session switches: last ") + swItems.length +
      L(" 次（最近一次 ", " (last at ") + zuRcRepClock(lastSw.t || lastSw.at || lastSw.mt) +
      (zuRcRepIsN(lastSw.f2p95) ? L("，2s 帧 P95 ", ", 2s frame P95 ") + zuRcFmtMs(lastSw.f2p95) : "") + "）");
  } else {
    out.push(L("会话切换：近期无切换样本。", "session switches: no recent samples."));
  }
  var pn = snap.pane;
  if (pn && typeof pn === "object") {
    if (pn.detected === false || pn.detected === 0) {
      out.push(L("侧栏：未检测到侧栏结构（detected=false，不猜测选择器）。", "pane: side frame not detected (detected=false)."));
    } else {
      out.push(L("侧栏：开合 ", "pane: switches ") + zuRcRepIntOr(pn.switches, "0") +
        L(" 次 · P95 ", " · P95 ") + zuRcRepMsOr(pn.switchP95, L("无样本", "n/a")) +
        (pn.open === true || pn.open === 1 ? L(" · 当前", " · now ") + L("开", "open")
          : pn.open === false || pn.open === 0 ? L(" · 当前", " · now ") + L("关", "closed") : ""));
    }
  } else {
    out.push(L("侧栏：未采集。", "pane: not collected."));
  }
  var rf = snap.refocus;
  if (rf && typeof rf === "object" && (zuRcRepIsN(rf.hiddenMs) || zuRcRepIsN(rf.p95))) {
    out.push(L("回前台：后台 ", "refocus: hidden ") + (zuRcRepIsN(rf.hiddenMs) ? Math.round(rf.hiddenMs / 1000) + "s" : L("未知", "n/a")) +
      L(" · 恢复后帧 P95 ", " · frame P95 after visible ") + zuRcRepMsOr(rf.p95, L("无样本", "n/a")) +
      L(" · 补发 ", " · flushes ") + zuRcRepIntOr(rf.flushes, "0"));
  } else {
    out.push(L("回前台：近期无回前台样本。", "refocus: no recent samples."));
  }
  var br = snap.browser;
  if (br && typeof br === "object") {
    out.push(L("浏览器面板：文档焦点=", "browser pane: doc focus=") + tri(br.focus) +
      L(" · 选中 guest=", " · selected guest=") + tri(br.webview) +
      L("（未知不可视为无；不读 guest 的 src / 标题 / 内容）", " (unknown never reads as none; guest src/title/content unread)"));
  } else {
    out.push(L("浏览器面板：未采集。", "browser pane: not collected."));
  }
  /* 快照字段是 1/0/null 三态数字；布尔只兼容旧形状（2026-12-04 修正：1/0 曾恒显「未知」） */
  function tri(v) { return v === true || v === 1 ? "Y" : v === false || v === 0 ? "N" : L("未知", "unknown"); }
}

/* 段 6：T1 / 自有慢任务 */
function zuRcRepTasks(out) {
  zuRcRepSec(out, L("T1 / 自有慢任务", "T1 timers / own slow tasks"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var tm = snap.timer;
  if (tm && typeof tm === "object" && tm.supported === true) {
    var det = Array.isArray(tm.detail) ? tm.detail.length : 0;
    out.push(L("T1 第三方定时器归因（实验）：", "T1 timer attribution (experimental): ") +
      L("周期 ≥50ms 同步回调 ", "period sync callbacks ≥50ms ") + zuRcRepIntOr(tm.count, "0") +
      L(" 次 · 最长 ", " · max ") + zuRcRepMsOr(tm.max, L("无样本", "n/a")) +
      L(" · 保留 ", " · kept ") + det + L(" 条", " entries"));
    if (tm.lost === true) out.push(L("注意：T1 包装已被宿主替换，采样不完整。", "Note: T1 wrapper was replaced by the host; sampling is incomplete."));
  } else if (tm && typeof tm === "object" && tm.lost === true) {
    out.push(L("T1 定时器归因：包装已被宿主替换，采样不完整。", "T1 timer attribution: wrapper replaced by the host; sampling incomplete."));
  } else {
    out.push(L("T1 定时器归因：未采集（实验默认关闭，或宿主包装不可用）。", "T1 timer attribution: not collected (experimental switch off by default)."));
  }
  var tasks = snap.tasks && typeof snap.tasks === "object" ? snap.tasks : null;
  var names = tasks ? Object.keys(tasks) : [];
  if (names.length) {
    out.push(L("自有任务插桩（墙钟耗时，非 CPU；与 T1 互不归因）：", "own task marks (wall clock, not CPU):"));
    for (var i = 0; i < names.length && i < 12; i++) {
      var t = tasks[names[i]] || {};
      var mean = zuRcRepIsN(t.count) && zuRcRepIsN(t.totalMs) && t.count > 0 ? t.totalMs / t.count : null;
      out.push("  " + names[i] + " × " + zuRcRepIntOr(t.count, "0") +
        L(" 均值 ", " mean ") + zuRcRepMsOr(mean, "—") +
        " P95 " + zuRcRepMsOr(t.p95, "—") +
        L(" 最大 ", " max ") + zuRcRepMsOr(t.max, "—"));
    }
  } else {
    out.push(L("自有任务：暂无插桩样本。", "own tasks: no marks yet."));
  }
}

/* 段 6b：画面跳动 / 左栏 / 遮罩自检 / 自身回调（v0.4.6 只读归因） */
function zuRcRepJumpNav(out) {
  zuRcRepSec(out, L("画面跳动 / 左栏 / 遮罩自检 / 自身回调", "visual jumps / sidebar / mask self-check / own callbacks"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var jp = snap.jump;
  if (jp && typeof jp === "object") {
    out.push(L("画面跳动（相邻 scroll 位移 ≥120px 且前 200ms 无输入）：", "visual jumps (adjacent scroll ≥120px, no input in prior 200ms): ") +
      L("共 ", "total ") + zuRcRepIntOr(jp.n, "0") + L(" 次 · 最大 ", " · max ") + zuRcRepPxOr(jp.max, L("无样本", "n/a")) +
      L(" · 跟随输出 ", " · follow ") + zuRcRepIntOr(jp.follow, "0") +
      L(" / 紧跟补页 ", " / loadOlder ") + zuRcRepIntOr(jp.loadOlder, "0") +
      L(" / 回到底部 ", " / bottom ") + zuRcRepIntOr(jp.bottom, "0") +
      L(" / 其它 ", " / other ") + zuRcRepIntOr(jp.other, "0"));
    out.push(L("  只读：不改滚动位置、不拦截按键，不记录任何输入内容。", "  read-only: never moves the scroll, never blocks keys, records no input content."));
  } else {
    out.push(L("画面跳动：未采集（开关关闭）。", "visual jumps: not collected (switch off)."));
  }
  var nv = snap.nav;
  if (nv && typeof nv === "object") {
    out.push(L("左栏（只读顺序与滚动位置，不读标题/项目名）：", "sidebar (order & scroll position only, no titles/project names): ") +
      L("重排 ", "reorder ") + zuRcRepIntOr(nv.reorder, "0") + L(" 次 · 最少 ", " · min moved ") + zuRcRepIntOr(nv.moved, "0") +
      L(" 条换位 · 滚动跳变 ", " · scroll jumps ") + zuRcRepIntOr(nv.scrollJump, "0") + L(" 次 · 最大 ", " · max ") + zuRcRepPxOr(nv.maxPx, L("无样本", "n/a")));
  } else {
    out.push(L("左栏：未采集（开关关闭）。", "sidebar: not collected (switch off)."));
  }
  var mk = snap.mask;
  out.push(L("遮罩项自检：", "mask self-check: ") + (mk === 1 ? L("宿主仍有渐隐遮罩，按开关生效", "host still has the fade mask; follows the switch")
    : mk === 0 ? L("宿主已无渐隐遮罩，自动停用（不写属性、不挂定时器）", "host has no fade mask; auto-disabled (no attribute, no timer)")
      : L("未判断（还没有时间线或读不到样式）", "undetermined (no timeline yet or style unreadable)")));
  var sf = snap.self;
  if (sf && typeof sf === "object") {
    out.push(L("插件自身回调（单次同步 ≥16ms）：", "own callbacks (sync ≥16ms): ") + zuRcRepIntOr(sf.count, "0") +
      L(" 次 · 最长 ", " · max ") + zuRcRepMsOr(sf.max, L("无样本", "n/a")));
    var det = Array.isArray(sf.detail) ? sf.detail : [];
    if (det.length) {
      var names = {};
      for (var i = 0; i < det.length; i++) { var nm = det[i] && det[i].fn ? String(det[i].fn) : "anonymous"; names[nm] = (names[nm] || 0) + 1; }
      var arr = [], k;
      for (k in names) if (Object.prototype.hasOwnProperty.call(names, k)) arr.push([k, names[k]]);
      arr.sort(function (a, b) { return b[1] - a[1]; });
      var tops = [];
      for (i = 0; i < arr.length && i < 3; i++) tops.push(arr[i][0] + "×" + arr[i][1]);
      out.push(L("  回调名前 3：", "  top callbacks: ") + tops.join(", "));
    }
  } else {
    out.push(L("插件自身回调：未采集。", "own callbacks: not collected."));
  }
}

/* 段 6c：连续卡顿风暴期（实验） */
function zuRcRepStorm(out) {
  zuRcRepSec(out, L("连续卡顿风暴期（实验）", "storm-period throttle (experimental)"));
  if (!zuRcRepObserveOn()) { out.push(L("未采集（性能观测开关关闭）。", "not collected (observe switch off).")); return; }
  var snap = zuRcRepPerfSnap();
  if (!snap) { out.push(L("未采集（尚无观测快照）。", "not collected (no observation snapshot yet).")); return; }
  var st = snap.storm;
  if (st && typeof st === "object") {
    out.push(L("风暴期：开关开 · 采样时", "storm: on · at sample ") + (st.active === 1 ? L("处于连续卡顿", "in storm") : L("未处于连续卡顿", "not in storm")) +
      L(" · 进入 ", " · entered ") + zuRcRepIntOr(st.hits, "0") + L(" 次（只合并不丢通知）", " times (coalesce only, never drop)"));
  } else {
    out.push(L("风暴期：未启用（实验默认关闭，或依赖的合并刷新 / 卡顿来源定位未开）。", "storm: off (experimental default off, or required coalescing / LoAF attribution off)."));
  }
}

/* 段 7：补丁请求与生效状态 */
function zuRcRepPatches(out) {
  zuRcRepSec(out, L("补丁请求与生效状态", "patch requests and applied state"));
  var cfg = zuRcCfg();
  out.push(L("保护模式：", "protection mode: ") + (cfg && cfg.protectionMode ? cfg.protectionMode : L("未知", "unknown")));
  var conflict = null;
  try { conflict = zuPatchConflict(); } catch (e) { conflict = null; }
  if (conflict) {
    var sigs = Array.isArray(conflict.signals) ? conflict.signals.length : 0;
    out.push(L("外部冲突：生效中（自 ", "external conflict: active (since ") + zuRcRepClock(conflict.since) +
      L("，", ", ") + sigs + L(" 类信号）——新增宿主补丁暂停，资源监控与只读观测照常。", " signal kinds) — new host patches paused; monitoring and read-only observation continue."));
  }
  var rows = [];
  try { rows = zuPatchStatus() || []; } catch (e2) { rows = []; }
  if (rows.length) {
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i] || {};
      out.push("  " + String(r.patchId || "?") + L("：请求=", ": requested=") + (r.requestedEnabled ? "on" : "off") +
        L(" 实际=", " applied=") + String(r.appliedState || "off") +
        (r.reason ? L(" 原因=", " reason=") + String(r.reason).slice(0, 60) : "") +
        /* 状态条目可带字符串 hint（2026-12-04；另一条线可能加）：typeof 守卫，不依赖该字段存在，截 80 */
        (typeof r.hint === "string" && r.hint ? L(" 提示=", " hint=") + r.hint.slice(0, 80) : "") +
        (zuRcRepIsN(r.appliedAt) ? L(" 生效=", " at=") + zuRcRepClock(r.appliedAt) : ""));
    }
    out.push(L("  期望（配置）与实际（Registry）分开陈述；配置启用不代表已生效或有收益。",
      "  requested vs applied are separate; a config toggle alone proves neither application nor benefit."));
  } else {
    out.push(L("无补丁请求记录（仅观测模式或全部关闭）。", "no patch requests (observe-only or all off)."));
  }
}

/* 段 8：性能关联事件（只陈述时间相关） */
function zuRcRepEvents(out) {
  zuRcRepSec(out, L("性能关联事件（最近 ", "recent performance events (last ") + ZU_RC_REP_MAX_EVENTS + L(" 条）", ")"));
  var evs = [];
  try { evs = zuRcStoreEvents() || []; } catch (e) { evs = []; }
  if (!evs.length) {
    out.push(L("未采集（暂无事件；事件由观测在滚动 / 切换 / 补页等场景产生）。",
      "not collected (no events yet; events come from scroll / switch / loadOlder observations)."));
    return;
  }
  /* v0.4.6：按事件时间稳定排序——时钟回拨或多窗交错时 push 顺序不等于发生顺序 */
  evs = evs.slice().sort(function (a, b) {
    var ta = a && zuRcRepIsN(a.t) ? a.t : (a && zuRcRepIsN(a.sampledAt) ? a.sampledAt : 0);
    var tb = b && zuRcRepIsN(b.t) ? b.t : (b && zuRcRepIsN(b.sampledAt) ? b.sampledAt : 0);
    return ta - tb;
  });
  var start = Math.max(0, evs.length - ZU_RC_REP_MAX_EVENTS);
  for (var i = start; i < evs.length; i++) {
    var ev = evs[i] || {};
    var t = zuRcRepIsN(ev.t) ? ev.t : ev.sampledAt;
    var kind = ev.k || ev.kind || ev.type || ev.metricId || ev.name || "event";   // 性能事件（perf-observe zuPerfEvent）的类别字段是 k、量值在 v
    out.push("  " + zuRcRepClock(zuRcRepIsN(t) ? t : null) + " " + (ZU_RC_REP_EVENT_ZH[kind] || kind) + zuRcRepEventVals(ev));
  }
  out.push(L("  边界：事件只记录发生时刻与量值；与资源样本（CPU / 内存等，秒级采样）只陈述时间先后，不构成因果或归责。",
    "  note: events carry time and magnitude only; correlation with resource samples is temporal, never causal blame."));
}

function zuRcRepEventVals(ev) {
  var src = ev.values && typeof ev.values === "object" ? ev.values : (ev.v && typeof ev.v === "object" ? ev.v : ev);
  var parts = [];
  for (var k in src) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    if (k === "t" || k === "sampledAt" || k === "at" || k === "kind" || k === "type" || k === "metricId" || k === "name") continue;
    if (k === "k" || k === "mt" || k === "w" || k === "p" || k === "s" || k === "q") continue;   // 类别 / 单调钟 / 匿名窗、分栏、会话标识 / 证据质量：不是量值，不进报告
    var v = src[k];
    if (zuRcRepIsN(v)) { parts.push(k + "=" + (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 100) / 100)); if (parts.length >= 3) break; }
  }
  return parts.length ? "：" + parts.join(" ") : "";
}

/* 段 9：资源监控自身开销 */
function zuRcRepOverhead(out) {
  zuRcRepSec(out, L("资源监控自身开销", "monitor self overhead"));
  var snap = zuRcRepPerfSnap();
  var tasks = snap && snap.tasks && typeof snap.tasks === "object" ? snap.tasks : null;
  if (tasks) {
    var n = 0, total = 0, max = 0, names = Object.keys(tasks);
    for (var i = 0; i < names.length; i++) {
      var t = tasks[names[i]] || {};
      if (zuRcRepIsN(t.count)) n += t.count;
      if (zuRcRepIsN(t.totalMs)) total += t.totalMs;
      if (zuRcRepIsN(t.max) && t.max > max) max = t.max;
    }
    out.push(L("自有插桩任务合计：", "own task marks total: ") + zuRcFmtInt(n) + L(" 次 · 墙钟累计 ", " calls · wall total ") + zuRcFmtMs(total) +
      L(" · 单次最大 ", " · single max ") + zuRcFmtMs(max));
    /* A1-5：P95 与「普通 UI 更新 P95 <4ms」目标对照，超标的单列一行（只陈述数值，不归责） */
    var over = [], i2;
    for (i2 = 0; i2 < names.length; i2++) {
      var tk = tasks[names[i2]] || {};
      if (zuRcRepIsN(tk.p95) && tk.p95 > 4) over.push(names[i2]);
    }
    if (over.length) {
      out.push(L("P95 超过普通 UI 更新目标（4ms）的任务（仅陈述数值，不归责）：", "tasks above the 4ms UI-update P95 target (figures only, no blame):"));
      for (i2 = 0; i2 < over.length && i2 < 12; i2++) {
        var ot = tasks[over[i2]] || {};
        out.push("  " + over[i2] + " × " + zuRcRepIntOr(ot.count, "0") + " · P95 " + zuRcRepMsOr(ot.p95, "—"));
      }
    } else {
      out.push(L("全部自有任务 30s 窗 P95 均 ≤4ms（普通 UI 更新目标）。", "all own tasks within the 4ms UI-update P95 target (30s window)."));
    }
  } else {
    out.push(L("自有任务统计：未采集（观测未运行）。", "own task stats: not collected."));
  }
  out.push(L("历史趋势为 15 分钟内存环形缓冲，有界；持久日志默认关闭，未启用时不写任何文件。",
    "history is a bounded 15-minute in-memory ring; the persistent log is off by default and writes nothing."));
  out.push(L("开销目标参考：整机 CPU 增量 <0.5 个百分点；普通 UI 更新 P95 <4ms；≥30 分钟无持续增长。",
    "overhead targets: <0.5pp total CPU delta; UI update P95 <4ms; no growth over 30min."));
}

/* 段 10：A/B 与限制 */
function zuRcRepLimits(out) {
  zuRcRepSec(out, L("A/B 与限制", "A/B and limitations"));
  out.push(L("A/B 验收：本报告不含 A/B 测量结果；正式对比须按「A/B 验收模板」在真实宿主执行（同设备 / 宿主 / 会话与操作序列，每组 ≥3 次）。",
    "A/B: this report contains no benchmark results; run the bundled A/B template on the real host (same device/host/session, ≥3 runs per group)."));
  out.push(L("限制：", "limitations:"));
  out.push(L("  - 帧间隔与 LoAF 属当前 Renderer 窗口归因，不能证明浏览器 guest 内部性能；窗口冻结期间的停顿在恢复后才呈现。",
    "  - frame/LoAF attribution covers this renderer only, never browser guests; freezes render after recovery."));
  out.push(L("  - P95 为 30 秒滚动窗，可能包含更早尖峰；无有效帧时不宣称流畅。",
    "  - P95 is a rolling 30s window and may include older spikes; no valid frames means smoothness is never claimed."));
  out.push(L("  - 共享进程 CPU / 内存不可独立归属，显示为不可用而非 0；估算与部分覆盖均带标注。",
    "  - shared-process CPU/memory cannot be split; shown as unavailable, never as 0; estimates are marked."));
  out.push(L("  - 事件与资源样本只陈述时间相关；候选解释需另行验证，本报告不给概率、不归责。",
    "  - event/sample correlation is temporal only; no probabilities, no blame."));
  out.push(L("  - 报告已经脱敏；导出前请再核对预览（复制 / 下载均在渲染端完成）。",
    "  - report is scrubbed; re-check the preview before export (copy/download happen in the renderer)."));
}

/* ---------------------------------------------------------------- HTML 视图 */

/* v517：文字色走语义 Token——此前写的 --color-fg / --color-fg-subtle 在宿主 4.0.0 里并不存在，深色回退值在浅色主题下
 * 原样生效（近白字压浅底，Windows 巡检 2026-12-01 真机核对宿主变量表）。Token 样式表缺席时回落宿主变量，再回落原值。 */
function zuRcRepViewCss() {
  return '<style>' +
    '.zu-rc-repv{font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.6;color:var(--zu-ui-c-text,var(--color-foreground,#e2e2e2));font-family:var(--font-sans,-apple-system,"Segoe UI","Noto Sans CJK SC",sans-serif)}' +
    '.zu-rc-repv pre{white-space:pre-wrap;font:11px/1.6 ui-monospace,Menlo,Consolas,"Noto Sans Mono CJK SC",monospace;background:var(--color-bg-subtle,rgba(127,127,127,.08));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(127,127,127,.35)));border-radius:7px;padding:12px;max-height:420px;overflow:auto;margin:8px 0}' +
    '.zu-rc-repv table{border-collapse:collapse;width:100%;margin:8px 0;font-variant-numeric:tabular-nums}' +
    '.zu-rc-repv th,.zu-rc-repv td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(127,127,127,.25)));vertical-align:top;overflow-wrap:anywhere;font-weight:inherit}' +
    '.zu-rc-repv th{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a0a0a0));font-weight:400;font-size:10px;background:var(--color-bg-subtle,rgba(127,127,127,.07))}' +
    '.zu-rc-repv .zu-rc-flag{display:flex;gap:7px;align-items:flex-start;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#e5b94e));color:var(--zu-ui-c-warning,var(--color-warning,#e5b94e));border-radius:6px;padding:8px 10px;margin:8px 0}' +
    '.zu-rc-repv .zu-rc-note{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a0a0a0));font-size:11px;margin:6px 0}' +
    '.zu-rc-repv h4{font-size:13px;margin:14px 0 6px;font-weight:600}' +
    '.zu-rc-repv ul{margin:6px 0;padding-left:18px}' +
    '.zu-rc-repv li{margin:4px 0}' +
    '.zu-rc-repv .zu-rc-ok{color:var(--zu-ui-c-success,var(--color-success,#40bd83))}' +
    '.zu-rc-repv .zu-rc-warn{color:var(--zu-ui-c-warning,var(--color-warning,#e5b94e))}' +
    '.zu-rc-repv .zu-rc-dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a0a0a0))}' +
    '</style>';
}

function zuRcReportHtml() {
  return '<div class="zu-rc-repv zu-rc-report-view">' + zuRcRepViewCss() +
    '<h4>' + zuRcEsc(L("本地诊断报告", "Local diagnostic report")) + '</h4>' +
    '<div class="zu-rc-note">' + zuRcEsc(L("预览并导出脱敏文本；复制 / 下载在渲染端完成，落盘须经主进程白名单动作。",
      "Scrubbed text preview; copy/download stay in the renderer, any file write goes through whitelisted main-process actions.")) + '</div>' +
    '<pre class="zu-rc-report-text">' + zuRcEsc(zuRcReportText()) + '</pre>' +
    '</div>';
}

/* ---------------------------------------------------------------- A/B 验收模板 */

function zuRcAbTemplateHtml() {
  var cols = [L("指标", "metric"), L("A 原版", "A original"), L("B 仅观测", "B observe-only"), L("C 常规保护", "C proven guards"), L("D 单项实验", "D single experiment")];
  var rows = [
    [L("帧 P95", "frame P95"), "base", "t", "t", "t"],
    [L("最长帧", "longest frame"), "t", "t", "t", "t"],
    [L("长任务", "long tasks"), "t", "t", "t", "t"],
    [L("LoAF", "LoAF"), "t", "t", "t", "t"],
    [L("CPU 增量", "CPU delta"), "base", "t", "t", "t"],
    [L("内存", "memory"), "base", "t", "t", "t"],
    [L("滚动 P95", "scroll P95"), "t", "t", "t", "t"],
    [L("补页 / 1000 行", "loadOlder / 1000 rows"), "t", "t", "t", "t"],
    [L("锚点漂移", "anchor drift"), "t", "t", "t", "t"],
    [L("监控自身开销", "monitor overhead"), "base", "t", "t", "t"]
  ];
  function cell(kind) { return "<td>" + zuRcEsc(kind === "base" ? L("基线", "baseline") : L("待实测", "to measure")) + "</td>"; }
  var tbody = "";
  for (var i = 0; i < rows.length; i++) {
    tbody += "<tr><td>" + zuRcEsc(rows[i][0]) + "</td>" + cell(rows[i][1]) + cell(rows[i][2]) + cell(rows[i][3]) + cell(rows[i][4]) + "</tr>";
  }
  var thead = "<tr>";
  for (var c = 0; c < cols.length; c++) thead += "<th>" + zuRcEsc(cols[c]) + "</th>";
  thead += "</tr>";
  var record =
    L("平台/设备：                 宿主/Electron/Node：\n", "Device/platform:            Host/Electron/Node:\n") +
    L("目标SHA/上游SHA：            实际运行目录/代际证据：\n", "Target SHA/upstream SHA:    runtime dir/generation evidence:\n") +
    L("用例ID：                     测试级别 fixture / Electron / ZCode：\n", "Case ID:                    level fixture / Electron / ZCode:\n") +
    L("前置条件与步骤：\n", "Preconditions and steps:\n") +
    L("预期：                       实际：\n", "Expected:                   Actual:\n") +
    L("截图/日志/原始样本：\n", "Screenshots/logs/raw samples:\n") +
    L("状态 PASS / FAIL / BLOCKED / NOT_RUN：\n", "Status PASS / FAIL / BLOCKED / NOT_RUN:\n") +
    L("限制/后续：", "Limits/follow-ups:");
  return '<div class="zu-rc-repv zu-rc-ab-view">' + zuRcRepViewCss() +
    '<h4>' + zuRcEsc(L("A/B 对比 · 验收模板", "A/B comparison · acceptance template")) + '</h4>' +
    '<div class="zu-rc-flag">' + zuRcEsc(L("待测模板，不是测量结果：下表全部为「待实测」占位，不含任何已测数值。",
      "Template pending measurement, NOT results: every cell is a placeholder; no measured values exist here.")) + '</div>' +
    '<div class="zu-rc-note">' + zuRcEsc(L("真实数据须在同一设备 / OS / 宿主 / Electron / 会话历史 / 分屏 / 操作脚本 / 采样周期下采集，窗口可见性一致，冷 / 热缓存分组，交替或随机顺序。",
      "Real data requires identical device/OS/host/Electron/session history/split/operation script/sampling, same window visibility, cold/hot cache groups, alternating or random order.")) + '</div>' +
    '<table class="zu-rc-ab-table"><thead>' + thead + '</thead><tbody>' + tbody + '</tbody></table>' +
    '<h4>' + zuRcEsc(L("场景清单", "Scenario checklist")) + '</h4>' +
    '<div>' + zuRcEsc(L("空闲 / 短会话 / 千轮长会话 / 高频流式 / 连续输入与 IME / 快速滚动 / 自动补页 / 切换会话 / 侧栏开合 / 面板常开 / 内置浏览器 / 后台恢复 / 多窗口。隐藏窗单独测试，不计入前台收益。",
      "idle / short session / 1000-turn session / streaming / typing+IME / fast scroll / auto backfill / session switch / pane toggle / open panel / embedded browser / refocus / multi-window. Hidden windows are measured separately and never count as foreground gains.")) + '</div>' +
    '<h4>' + zuRcEsc(L("协议要点与收益门禁", "Protocol and gating")) + '</h4>' +
    '<ul>' +
    '<li>' + zuRcEsc(L("每组重复 ≥3 次；记录原始样本、样本数、P50 / P95 / max 及波动。", "≥3 runs per group; record raw samples, counts, P50/P95/max and variance.")) + '</li>' +
    '<li>' + zuRcEsc(L("基线为同一真实宿主，不使用无头浏览器代替；不同时开启原 lagfix 与本插件补丁。", "Baseline is the same real host, never headless Chrome; upstream lagfix and local patches never run at the same time.")) + '</li>' +
    '<li>' + zuRcEsc(L("实验收益门禁（参考上游，非当前结果）：翻页降频 / 屏外减负 / 面板进一步合并核心指标可重复改善 ≥20%；切换后大页补页按每 1000 实际新增行：调用次数下降 ≥30%，总耗时下降 ≥20% 或滚动 P95 / 长任务下降 ≥10%；切换后 2s 帧退化 ≤10%，顶部空白 ≤300ms，锚点漂移 ≤48px，DOM 峰值增加 ≤20%。",
      "Gains gate (upstream reference, not current results): pace/cv/quiet core metrics repeatable ≥20%; switch backfill per 1000 real rows: calls −≥30%, total time −≥20% or scroll P95 / long tasks −≥10%; 2s post-switch frame regression ≤10%, blank top ≤300ms, anchor drift ≤48px, DOM peak +≤20%.")) + '</li>' +
    '<li>' + zuRcEsc(L("监控自身开销门禁：整机 CPU 增量 <0.5 个百分点，普通 UI 更新 P95 <4ms，缓存有界（数 MB 内），≥30 分钟无持续增长。",
      "Overhead gate: <0.5pp total CPU delta, UI update P95 <4ms, bounded caches (a few MB), no growth for ≥30min.")) + '</li>' +
    '<li>' + zuRcEsc(L("收益与正确性门禁须同时通过；未达标保持实验默认关闭，不修改测量口径达标，不作收益宣传。",
      "Gain and correctness gates must both pass; failing experiments stay off, metrics are never redefined to pass, gains are not advertised.")) + '</li>' +
    '</ul>' +
    '<h4>' + zuRcEsc(L("结果记录模板", "Result record template")) + '</h4>' +
    '<pre class="zu-rc-ab-record">' + zuRcEsc(record) + '</pre>' +
    '</div>';
}

/* ---------------------------------------------------------------- lagfix 迁移 */

function zuRcRepMigParse(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { obj: raw };
  if (typeof raw === "string") {
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { return { err: L("解析失败：输入不是合法 JSON。", "parse failed: input is not valid JSON.") }; }
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return { obj: obj };
    return { err: L("解析失败：顶层必须是设置对象。", "parse failed: top level must be a settings object.") };
  }
  return { err: L("解析失败：未提供 lagfix.settings.v1 内容。", "parse failed: no lagfix.settings.v1 content given.") };
}

function zuRcRepMigRule(k) {
  for (var i = 0; i < ZU_RC_MIG_RULES.length; i++) if (ZU_RC_MIG_RULES[i].k === k) return ZU_RC_MIG_RULES[i];
  return null;
}

/* 逐键求值：{v, note, bad}；bad=类型非法（按默认）。 */
function zuRcRepMigEval(rule, val) {
  if (rule.kind === "bool") {
    if (typeof val === "boolean") return { v: val, note: "" };
    return { v: rule.def, note: L("类型非法，按默认 ", "wrong type, default ") + rule.def, bad: true };
  }
  if (!zuRcRepIsN(val)) return { v: rule.def, note: L("类型非法，按默认 ", "wrong type, default ") + rule.def, bad: true };
  if (rule.kind === "num") {
    var v = Math.min(rule.max, Math.max(rule.min, val));
    return { v: v, note: v !== val ? L("钳制 ", "clamped ") + val + " → " + v : "" };
  }
  if (rule.kind === "tier") {
    var c = Math.min(rule.clampMax, Math.max(rule.clampMin, val));
    var best = rule.tiers[0];
    for (var i = 1; i < rule.tiers.length; i++) {
      if (Math.abs(rule.tiers[i] - c) < Math.abs(best - c)) best = rule.tiers[i];
    }
    return { v: best, note: best !== val ? val + " → " + best + L("（最近档）", " (nearest step)") : "" };
  }
  return { v: rule.def, note: "" };
}

function zuRcRepMigStatusText(st) {
  if (st === "ok") return L("可导入", "importable");
  if (st === "off") return L("导入为关", "imported as OFF");
  if (st === "verify") return L("需验证", "needs verification");
  if (st === "skip") return L("不导入", "not imported");
  if (st === "retired") return L("已退役", "retired");
  return L("未知键 · 忽略", "unknown key · ignored");
}

function zuRcRepShortVal(v) {
  var s = "";
  try { s = JSON.stringify(v); } catch (e) { s = String(v); }
  if (s === undefined) s = "null";
  if (s.length > 40) s = s.slice(0, 37) + "…";
  return s;
}

/* 迁移预览：逐字段映射表；含阈值配对修正与补丁一律关。只展示，不写任何配置。 */
function zuRcMigratePreviewHtml(raw) {
  var parsed = zuRcRepMigParse(raw);
  var body;
  if (parsed.err) {
    body = '<div class="zu-rc-flag">' + zuRcEsc(parsed.err) + '</div>';
  } else {
    var obj = parsed.obj;
    var keys = Object.keys(obj);
    var eff = zuRcRepMigEffective(obj);
    if (!keys.length) {
      body = '<div class="zu-rc-note">' + zuRcEsc(L("输入为空设置对象：没有可迁移的键。", "Input is an empty settings object: nothing to migrate.")) + '</div>';
    } else {
      var rows = "";
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var val = obj[k];
        var rule = zuRcRepMigRule(k);
        var dst = "—", target = "—", status, note;
        if (!rule) {
          status = L("未知键 · 忽略", "unknown key · ignored");
          note = L("不在迁移白名单，跳过。", "not on the migration whitelist; skipped.");
        } else if (rule.st === "skip") {
          status = L("不导入", "not imported");
          note = rule.zh;
        } else if (rule.st === "retired") {
          status = L("已退役", "retired");
          note = rule.zh;
        } else if (rule.st === "off") {
          status = L("导入为关", "imported as OFF");
          dst = rule.dst;
          target = "false";
          note = L("补丁 / 实验 / T1 一律导入为关；如需启用，真机验收后手动逐项开启。", "patches / experiments / T1 always import OFF; enable manually after on-host validation.");
        } else {
          dst = rule.dst;
          var res = zuRcRepMigEval(rule, val);
          status = L("可导入", "importable") + (res.bad ? L(" · 类型非法按默认", " · wrong type, default used") : "");
          if (k === "warnMs") {
            target = String(eff.warn);
            note = rule.zh + (eff.badFixed ? L("；badMs 配对修正为 warnMs+1=", "; badMs pair fixed to warnMs+1=") + eff.bad : "");
          } else if (k === "badMs") {
            target = String(eff.bad);
            note = rule.zh + (eff.badFixed ? L("；badMs≤warnMs，已修正为 warnMs+1=", "; badMs≤warnMs, raised to warnMs+1=") + eff.bad : "");
          } else {
            target = String(res.v);
            note = rule.zh + (res.note ? L("；", "; ") + res.note : "");
          }
        }
        rows += "<tr><td>" + zuRcEsc(k) + "</td><td>" + zuRcEsc(zuRcScrub(zuRcRepShortVal(val))) + "</td><td>" + zuRcEsc(dst) +
          "</td><td>" + zuRcEsc(target) + "</td><td>" + zuRcEsc(status) +
          (note ? '<div class="zu-rc-note">' + zuRcEsc(note) + '</div>' : "") + "</td></tr>";
      }
      body = '<table class="zu-rc-mig-table"><thead><tr>' +
        "<th>" + zuRcEsc(L("旧键", "old key")) + "</th><th>" + zuRcEsc(L("旧值", "old value")) + "</th><th>" + zuRcEsc(L("目标键", "target")) +
        "</th><th>" + zuRcEsc(L("目标值", "target value")) + "</th><th>" + zuRcEsc(L("迁移状态", "status")) + "</th></tr></thead><tbody>" + rows + "</tbody></table>";
    }
    body += '<div class="zu-rc-note">' + zuRcEsc(L("确认后才写入；只导入上表白名单键，所有补丁 / 实验 / T1 一律为关；lagfix.settings.v1 只读，永不写回。",
      "Nothing is written until you confirm; only whitelisted keys import, every patch / experiment / T1 imports OFF; lagfix.settings.v1 is read-only and never written back.")) + '</div>';
    body += '<div class="zu-rc-note">' + zuRcEsc(L("不卸载、不停用外部插件，也不修改其配置；导入后请自行停用旧插件并核实信号消失。",
      "The external plugin is never uninstalled, disabled or modified; after importing, disable it yourself and verify the signals disappear.")) + '</div>';
  }
  return '<div class="zu-rc-repv zu-rc-mig-view">' + zuRcRepViewCss() +
    '<h4>' + zuRcEsc(L("迁移预览 · lagfix.settings.v1 → 本插件 v2 配置", "Migration preview · lagfix.settings.v1 → local v2 config")) + '</h4>' + body + '</div>';
}

/* 计算生效阈值（warnMs/badMs 配对修正，含只导入其一的场景）：
 * 返回 { warn, bad, badFixed }。 */
function zuRcRepMigEffective(obj) {
  var cur = null;
  try { cur = zuRcCfg(); } catch (e) { cur = null; }
  var curWarn = cur && cur.thresholds && zuRcRepIsN(cur.thresholds.warnMs) ? cur.thresholds.warnMs : 50;
  var curBad = cur && cur.thresholds && zuRcRepIsN(cur.thresholds.badMs) ? cur.thresholds.badMs : 100;
  var warn = curWarn, bad = curBad, badFixed = false;
  var rWarn = zuRcRepMigRule("warnMs"), rBad = zuRcRepMigRule("badMs");
  if (Object.prototype.hasOwnProperty.call(obj, "warnMs")) warn = zuRcRepMigEval(rWarn, obj.warnMs).v;
  if (Object.prototype.hasOwnProperty.call(obj, "badMs")) bad = zuRcRepMigEval(rBad, obj.badMs).v;
  if (bad <= warn && (Object.prototype.hasOwnProperty.call(obj, "warnMs") || Object.prototype.hasOwnProperty.call(obj, "badMs"))) {
    bad = Math.min(10000, warn + 1);
    badFixed = true;
  }
  return { warn: warn, bad: bad, badFixed: badFixed };
}

/* 用户显式确认后的白名单导入：只写「可导入」与「导入为关」两类键；
 * 对 lagfix.settings.v1 只读、永不写入；不调用外部插件任何函数。 */
function zuRcMigrateApply(raw) {
  try {
    if (window.__zusageMobileMode) return { ok: false, applied: [], skipped: [], errors: [{ key: "", msg: L("移动远控页不执行配置导入。", "config import is not available on the mobile remote page.") }] };
  } catch (eGuard) { }
  var parsed = zuRcRepMigParse(raw);
  if (parsed.err) return { ok: false, applied: [], skipped: [], errors: [{ key: "", msg: parsed.err }] };
  var obj = parsed.obj;
  var patch = {};
  var applied = [];
  var skipped = [];
  var eff = zuRcRepMigEffective(obj);
  function setPath(path, value) {
    var parts = path.split(".");
    var node = patch;
    for (var i = 0; i < parts.length - 1; i++) {
      if (!node[parts[i]] || typeof node[parts[i]] !== "object") node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
  }
  var warnTouched = false, badTouched = false;
  var keys = Object.keys(obj);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var rule = zuRcRepMigRule(k);
    if (!rule) { skipped.push({ key: k, reason: L("未知键，忽略", "unknown key, ignored") }); continue; }
    if (rule.st === "skip") { skipped.push({ key: k, reason: L("不导入：", "not imported: ") + rule.zh }); continue; }
    if (rule.st === "retired") { skipped.push({ key: k, reason: L("已退役，不恢复：", "retired, not restored: ") + rule.zh }); continue; }
    if (rule.st === "off") {
      setPath(rule.dst, false);
      applied.push({ from: k, to: rule.dst, value: false });
      continue;
    }
    var res = zuRcRepMigEval(rule, obj[k]);
    if (k === "warnMs") { setPath("thresholds.warnMs", eff.warn); applied.push({ from: k, to: rule.dst, value: eff.warn }); warnTouched = true; continue; }
    if (k === "badMs") { setPath("thresholds.badMs", eff.bad); applied.push({ from: k, to: rule.dst, value: eff.bad }); badTouched = true; continue; }
    setPath(rule.dst, res.v);
    applied.push({ from: k, to: rule.dst, value: res.v });
  }
  /* 只迁移阈值之一时，另一侧一并携带生效值，避免 zuRcSetCfg 因 warn≥bad 拒绝整包。 */
  if ((warnTouched || badTouched) && !warnTouched) { setPath("thresholds.warnMs", eff.warn); applied.push({ from: "warnMs", to: "thresholds.warnMs", value: eff.warn, carried: true }); }
  if ((warnTouched || badTouched) && !badTouched) { setPath("thresholds.badMs", eff.bad); applied.push({ from: "badMs", to: "thresholds.badMs", value: eff.bad, carried: true }); }
  var res2 = null;
  try { res2 = zuRcSetCfg(patch); } catch (e) { res2 = { ok: false, errors: [{ key: "", msg: L("写入配置异常。", "config write threw.") }] }; }
  if (!res2 || res2.ok !== true) {
    return { ok: false, applied: [], skipped: skipped, errors: (res2 && res2.errors) || [{ key: "", msg: L("配置校验未通过，未写入。", "config validation failed; nothing written.") }] };
  }
  return { ok: true, applied: applied, skipped: skipped };
}

/* ---------------------------------------------------------------- 外部 lagfix 检测 */

/* 渲染端只读联合检测（phase0/01 §4 渲染端可见信号）；未知 / 异常按「可能存在」计入（fail-closed）。
 * 只判断存在性，不读取任何标志的值（__lagfixDataDir 等可能含路径）；不调用外部插件函数、不删任何文件。 */
function zuRcLagfixDetect() {
  var signals = [];
  var mobile = false;
  try { mobile = window.__zusageMobileMode === true; } catch (e0) { }
  if (mobile) {
    return { since: Date.now(), signals: [{ kind: "mobile-page", detail: L("移动远控页无法探测宿主渲染端，按可能存在计入（fail-closed）。", "mobile remote page cannot probe the host renderer; counted as possibly present (fail-closed).") }] };
  }
  var flagged = [], prelude = [];
  var flagNames = ["__lagfixObs", "__lagfixOff", "__lagfixSettings", "__lagfixCollect", "__lagfixDiag", "__lagfixTest"];
  var preludeNames = ["__lagfixDataDir", "__lagfixLogStats", "__lagfixUpdate"];
  try {
    for (var i = 0; i < flagNames.length; i++) {
      if (window[flagNames[i]]) {
        if (flagNames[i] === "__lagfixObs") signals.push({ kind: "observer-flag", detail: L("window.__lagfixObs 已置位：渲染端观察器可能正在运行。", "window.__lagfixObs is set: an observer may be running.") });
        else flagged.push(flagNames[i]);
      }
    }
    for (var j = 0; j < preludeNames.length; j++) {
      if (window[preludeNames[j]]) prelude.push(preludeNames[j]);
    }
    if (flagged.length) signals.push({ kind: "console-flag", detail: L("检测到控制台全局：", "console globals found: ") + flagged.join(", ") });
    if (prelude.length) signals.push({ kind: "prelude-flag", detail: L("检测到注入 prelude 全局：", "injection prelude globals found: ") + prelude.join(", ") });
  } catch (eWin) {
    signals.push({ kind: "probe-error", detail: L("window 标志探测异常，按可能存在计入（fail-closed）。", "window flag probe threw; counted as possibly present (fail-closed).") });
  }
  try {
    var domHits = [];
    if (document.querySelector("[data-lagfix-overlay]")) domHits.push("data-lagfix-overlay");
    if (document.querySelector("[data-lagfix-stats]")) domHits.push("data-lagfix-stats");
    if (document.querySelector("[data-lagfix-panel]")) domHits.push("data-lagfix-panel");
    if (domHits.length) signals.push({ kind: "dom-node", detail: L("检测到旧角标 / 统计卡 / 面板节点：", "legacy badge / stats / panel nodes found: ") + domHits.join(", ") });
  } catch (eDom) {
    signals.push({ kind: "probe-error", detail: L("DOM 探测异常，按可能存在计入（fail-closed）。", "DOM probe threw; counted as possibly present (fail-closed).") });
  }
  try {
    var de = document.documentElement;
    var attrHits = [];
    var attrs = ["data-lagfix-scroll", "data-lagfix-pane-switch", "data-lagfix-pane-open", "data-lagfix-cv"];
    for (var a = 0; a < attrs.length; a++) {
      if (de && de.getAttribute(attrs[a]) !== null) attrHits.push(attrs[a]);
    }
    if (attrHits.length) signals.push({ kind: "dom-attr", detail: L("documentElement 存在 lagfix 状态属性：", "documentElement carries lagfix state attributes: ") + attrHits.join(", ") });
  } catch (eAttr) {
    signals.push({ kind: "probe-error", detail: L("状态属性探测异常，按可能存在计入（fail-closed）。", "attribute probe threw; counted as possibly present (fail-closed).") });
  }
  try {
    var ls = window.localStorage;
    if (ls && ls.getItem("lagfix.settings.v1") !== null) {
      signals.push({ kind: "localstorage", detail: L("localStorage 存在 lagfix.settings.v1（旧插件设置）。", "localStorage contains lagfix.settings.v1 (previous plugin settings).") });
    }
  } catch (eLs) {
    signals.push({ kind: "probe-error", detail: L("localStorage 读取异常，按可能存在计入（fail-closed）。", "localStorage read threw; counted as possibly present (fail-closed).") });
  }
  /* 旧设置只读带出（迁移子页消费 det.settings）：lagfix.settings.v1 能解析成对象时原样携带；
   * 键不存在 / 解析失败 / 不是对象 → null。绝不写该键。 */
  var settingsOut = null;
  try {
    var ls2 = window.localStorage;
    var rawSettings = ls2 ? ls2.getItem("lagfix.settings.v1") : null;
    if (typeof rawSettings === "string" && rawSettings) {
      var parsedSettings = JSON.parse(rawSettings);
      if (parsedSettings && typeof parsedSettings === "object") settingsOut = parsedSettings;
    }
  } catch (eSettings) { settingsOut = null; }
  /* 方法包装指纹（§E）：补丁分片在场时并入其探测结果（store 标记 / 引用快照漂移 / window 定时器
   * 包装）；并入点抛错按 probe-error 计入，绝不按「确认无外部」处理（fail-closed）。 */
  try {
    if (typeof zuPatchWrapSignals === "function") {
      var ws = zuPatchWrapSignals();
      if (ws && ws.length) {
        for (var wsi = 0; wsi < ws.length; wsi++) {
          var wsg = ws[wsi];
          if (!wsg || typeof wsg.kind !== "string" || !wsg.kind) continue;
          var wDetail = "";
          if (wsg.kind === "wrap-store") wDetail = L("宿主 store 方法带外部 lagfix 包装标记：", "host store methods carry external lagfix wrapper markers: ") + (wsg.detail || "");
          else if (wsg.kind === "wrap-replaced") wDetail = L("宿主方法引用与首见快照不一致（可能被外部包装）：", "host method reference differs from the first-seen snapshot (possibly externally wrapped): ") + (wsg.detail || "");
          else if (wsg.kind === "wrap-timer") wDetail = L("window 定时器已被非原生函数包装：", "window timer is wrapped by a non-native function: ") + (wsg.detail || "");
          else wDetail = L("包装指纹探测异常，按可能存在计入（fail-closed）。", "wrapper fingerprint probe threw; counted as possibly present (fail-closed).");
          signals.push({ kind: wsg.kind, detail: wDetail });
        }
      }
    }
  } catch (eWrap) {
    signals.push({ kind: "probe-error", detail: L("包装指纹探测异常，按可能存在计入（fail-closed）。", "wrapper fingerprint probe threw; counted as possibly present (fail-closed).") });
  }
  /* 主进程静态安装痕迹（复审 11 m-1）：30 秒检测拍经 resmon-lagfix-scan 取回、存 zuRcBootScan
   * （boot 分片），这里只读并入渲染端信号之后——kind 用 static-<项名>，detail 只含短名（无路径全文）。
   * boot 分片缺席（单独装载）时静默跳过；并入点抛错按 probe-error 计入（fail-closed）。 */
  try {
    if (typeof zuRcBootScanGet === "function") {
      var bootScan = zuRcBootScanGet();
      if (bootScan && bootScan.signals && bootScan.signals.length) {
        for (var bsi = 0; bsi < bootScan.signals.length; bsi++) {
          var bsg = bootScan.signals[bsi];
          if (bsg && typeof bsg.kind === "string" && bsg.kind) {
            signals.push({ kind: bsg.kind, detail: typeof bsg.detail === "string" ? bsg.detail : "" });
          }
        }
      }
    }
  } catch (eBootScan) {
    signals.push({ kind: "probe-error", detail: L("静态安装痕迹并入异常，按可能存在计入（fail-closed）。", "static trace merge threw; counted as possibly present (fail-closed).") });
  }
  if (!signals.length) return null;
  if (!ZU_RC_LAGFIX_SINCE) ZU_RC_LAGFIX_SINCE = Date.now();
  return { since: ZU_RC_LAGFIX_SINCE, signals: signals, settings: settingsOut };
}

/* ---------------------------------------------------------------- 冲突视图 */

function zuRcConflictKindText(kind) {
  var map = {
    "observer-flag": L("渲染端观察器标志", "renderer observer flag"),
    "console-flag": L("控制台全局标志", "console globals"),
    "prelude-flag": L("注入 prelude 全局", "injection prelude globals"),
    "dom-node": L("旧角标 / 统计卡 / 面板节点", "legacy badge / stats / panel nodes"),
    "dom-attr": L("documentElement 状态属性", "documentElement state attributes"),
    "localstorage": L("旧插件设置（localStorage）", "previous settings (localStorage)"),
    "wrap-store": L("store 方法外部包装标记", "store method wrapper markers"),
    "wrap-replaced": L("store 方法引用与快照不符", "store method reference drift"),
    "wrap-timer": L("window 定时器外部包装", "window timer external wrapper"),
    "mobile-page": L("无法探测（移动页）", "unprobeable (mobile page)"),
    "probe-error": L("探测异常（按可能存在）", "probe error (counted as present)")
  };
  return map[kind] || L("未知信号（按可能存在处理）", "unknown signal (counted as possibly present)");
}

function zuRcConflictHtml(signals) {
  var list = Array.isArray(signals) ? signals : (signals && Array.isArray(signals.signals) ? signals.signals : []);
  var rows = "";
  var unknown = list.length === 0;
  for (var i = 0; i < list.length; i++) {
    var s = list[i] || {};
    var kind = String(s.kind || "unknown");
    if (kind === "unknown") unknown = true;
    rows += "<li><b>" + zuRcEsc(zuRcConflictKindText(kind)) + "</b>" +
      (s.detail ? '<div class="zu-rc-note">' + zuRcEsc(String(s.detail)) + '</div>' : "") + "</li>";
  }
  if (unknown) {
    rows += "<li><b>" + zuRcEsc(L("未知信号（按可能存在处理）", "unknown signal (counted as possibly present)")) + "</b>" +
      '<div class="zu-rc-note">' + zuRcEsc(L("存在无法判断的状态时按冲突处理（fail-closed）。", "undeterminable state is treated as conflict (fail-closed).")) + '</div></li>';
  }
  return '<div class="zu-rc-repv zu-rc-conflict-view">' + zuRcRepViewCss() +
    '<div class="zu-rc-flag">' + zuRcEsc(L("检测到外部 zcode-lagfix：新增宿主补丁已暂停（fail-closed）。",
      "External zcode-lagfix detected: new host patches are paused (fail-closed).")) + '</div>' +
    '<h4>' + zuRcEsc(L("检测到的信号", "Detected signals")) + '</h4>' +
    '<ul class="zu-rc-conflict-signals">' + rows + '</ul>' +
    '<h4>' + zuRcEsc(L("当前影响", "Impact")) + '</h4>' +
    '<ul>' +
    '<li>' + zuRcEsc(L("新增宿主补丁全部暂停，不包装宿主方法；资源监控与只读观测照常运行。",
      "All new host patches pause and no host method is wrapped; resource monitoring and read-only observation keep running.")) + '</li>' +
    '<li>' + zuRcEsc(L("不调用外部插件任何函数，不自动停用、不卸载、不修改其配置或日志。",
      "No external plugin function is called; nothing is auto-disabled, uninstalled or reconfigured.")) + '</li>' +
    '</ul>' +
    '<h4>' + zuRcEsc(L("如何解除", "How to resolve")) + '</h4>' +
    '<ul>' +
    '<li>' + zuRcEsc(L("1. 由你自行停用 / 卸载旧插件（必要时完全退出 ZCode）。", "1. Disable or uninstall the old plugin yourself (fully quit ZCode if needed).")) + '</li>' +
    '<li>' + zuRcEsc(L("2. 重新打开本视图核实上述信号消失（__lagfixObs 不再置位、无注入痕迹）。", "2. Reopen this view and verify the signals are gone (no __lagfixObs, no injection traces).")) + '</li>' +
    '<li>' + zuRcEsc(L("3. 之后在本插件设置中显式启用所需补丁并通过能力检查。", "3. Then enable the desired patches explicitly in this plugin's settings after capability checks.")) + '</li>' +
    '</ul>' +
    '<div class="zu-rc-note">' + zuRcEsc(L("如需沿用旧配置，先在「迁移预览」核对逐字段映射并确认；导入只写白名单键，补丁一律为关。",
      "To reuse old settings, review the migration preview and confirm first; imports touch whitelisted keys only, patches always OFF.")) + '</div>' +
    '</div>';
}

/* ---------------------------------------------------------------- 持久日志行（渲染端辅助） */

/* 把样本 / 事件转成可写入日志的脱敏 JSON 行：只含数值、布尔、枚举 / 短哈希字符串
 * （[A-Za-z0-9_.:@-]，≤64 字符）；路径 / URL / 自由文本等一律丢弃；深度 ≤3。 */
function zuRcLogLines(kind, rec) {
  var line = { k: /^[A-Za-z0-9_-]{1,32}$/.test(String(kind === null || kind === undefined ? "" : kind)) ? String(kind) : "log", t: Date.now() };
  if (rec && typeof rec === "object") zuRcRepLogWalk(rec, line, 0);
  try { return JSON.stringify(line); } catch (e) { return '{"k":"log","err":"serialize"}'; }
}

function zuRcRepLogWalk(src, dst, depth) {
  for (var k in src) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(k)) continue;
    var v = src[k];
    if (typeof v === "number" && isFinite(v)) {
      dst[k] = Math.round(v * 1000) / 1000;
    } else if (typeof v === "boolean") {
      dst[k] = v;
    } else if (typeof v === "string" && v.length <= 64 && /^[A-Za-z0-9_.:@-]+$/.test(v)) {
      dst[k] = v;
    } else if (v && typeof v === "object" && !Array.isArray(v) && depth < 3) {
      var sub = {};
      zuRcRepLogWalk(v, sub, depth + 1);
      var has = false;
      for (var sk in sub) { if (Object.prototype.hasOwnProperty.call(sub, sk)) { has = true; break; } }
      if (has) dst[k] = sub;
    }
    /* 数组与不合规字符串（含空格 / 斜杠的长文本、路径、URL、正文）一律不进日志 */
  }
}

/* 主进程回执 {enabled, bytes, files} → 文案；字段缺失或类型未知显「未知」（缺字段 ≠ 显式 false）。 */
function zuRcLogStatusText(status) {
  if (!status || typeof status !== "object") return L("未知", "unknown");
  if (status.enabled === false) return L("未启用", "off");
  if (status.enabled !== true) return L("未知", "unknown");
  var out = L("已启用", "on");
  out += " · ";
  out += zuRcRepIsN(status.bytes) ? zuRcFmtBytesFull(status.bytes) : L("未知", "unknown");
  out += " / ";
  out += zuRcRepIsN(status.files) ? zuRcFmtInt(Math.round(status.files)) + L(" 个文件", " files") : L("未知", "unknown");
  return out;
}
