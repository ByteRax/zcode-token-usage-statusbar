/* src/overlay/05-resmon-settings.js —— 资源与性能中心 ⚙ 五分类设置（分区 HTML / change·click 委托 / 回填）。
 * 进程级纯函数分片：HTML 由 zuRcSetHtml() 产出，事件经 09 分片 panel 委托（.zu-rc 门控）进入
 * zuRcSetChange / zuRcSetClick，回填经 09 syncPanel → zuRcSetSync（集成者钩子）。配置修改一律
 * 经 zuRcSetCfg(patch)（05-resmon-registry：归一化、持久化、重发订阅、通知）；阈值关系非法由它
 * 拒绝并返回 {ok:false, errors}，本分片回填原生效值并显示行内红字。子 Tab 持久化 zusage3.resTab；
 * 子页（报告/A·B/探针/迁移/冲突）在本分区内覆盖、返回触发前 Tab。不新增竞争性全局弹窗；
 * 总开关是 cfg.enabled（2026-11-29 起与状态条「系统状态」格的开关 state.show.sysmon 分开，两套可并行显示；没有「展示位置」）。 */
var ZU_RC_TAB_KEY = "zusage3.resTab";
var ZU_RC_TABS = [
  ["display", "显示设置", "Display"],
  ["resources", "资源监控", "Resources"],
  ["observe", "性能观测", "Observe"],
  ["optimize", "性能优化", "Optimize"],
  ["maintenance", "维护诊断", "Maintenance"]
];
/* 采集间隔（UI 单位秒，写入毫秒；范围与主进程 RC_GROUPS 一致，见 interfaces §B.3） */
var ZU_RC_INT_FIELDS = [
  ["intervalMs", 2, 60, "CPU / 内存", "CPU / memory", "系统和 Electron 共用调度。", "System and Electron share one scheduler."],
  ["netIntervalMs", 2, 60, "网络接口", "Network interfaces", "物理接口计数器差分；重置不填 0。", "Physical-interface counter deltas; resets do not fill 0."],
  ["ioIntervalMs", 2, 60, "磁盘 I/O", "Disk I/O", "块设备读写计数差分；重置不填 0。", "Block-device counter deltas; resets do not fill 0."],
  ["diskIntervalMs", 30, 600, "系统磁盘容量", "System disk capacity", "文件系统容量，不扫描目录。", "Filesystem capacity, no directory scan."],
  ["dirScanIntervalMs", 30, 600, "应用 / 插件存储", "App / plugin storage", "低频、异步、限额目录扫描。", "Low-frequency bounded directory scan."],
  ["gpuIntervalMs", 3, 60, "GPU", "GPU", "能力检测后执行。", "Runs after capability detection."],
  ["tempIntervalMs", 5, 120, "温度", "Temperature", "传感器可访问时采集。", "Sampled when sensors are accessible."],
  ["batteryIntervalMs", 10, 600, "电池", "Battery", "无电池设备标记不适用。", "Marked not applicable without a battery."],
  ["procNetIntervalMs", 10, 60, "应用网络", "App network", "ZCode 进程树的收发字节；每次采样本身约 5 秒，下限 10 秒。", "Network bytes of the ZCode process tree; one sample itself takes ~5 s, so 10 s is the floor."]
];
/* 14 项补丁（9 常规 + 5 实验，v570 起含 stormGuard）；文案四要素：做什么 / 不做什么 / 代价 / 生效状态（尾缀 + 动态状态） */
var ZU_RC_PATCHES = [
  ["throttle", false, "渲染通知合并", "Render-notice coalescing",
    "仅合并经过验证的渲染通知，尾随必达；可能增加文字显示延迟。参考窗口见基础通知窗口，未在本机验证收益。", "Coalesces verified render notifications only, trailing delivery guaranteed; may add text-display latency. Reference window follows the base notice window; benefit not verified locally."],
  ["adaptive", false, "卡顿自适应节流", "Adaptive throttle",
    "有效帧 P95≥80/150ms 时参考下限 200/300ms；依赖通知合并与有效帧，不以过期数据自动降频。参考值，未在本机验证。", "When live frame P95 ≥80/150ms, raises the floor to 200/300ms (reference); needs notice coalescing and valid frames, never throttles on stale data. Reference values, not verified locally."],
  ["switchGuard", false, "切换会话保护", "Switch guard",
    "真实切换后 10 秒内参考下限 250ms；不延迟身份更新、不显示旧会话。参考值，未在本机验证。", "For 10s after a real switch, reference floor 250ms; never delays identity updates or shows a stale session. Reference values, not verified locally."],
  ["hidden", false, "后台降频", "Background slowdown",
    "后台约 1 秒一次，回前台补发；不暂停 Agent、网络或终态统计。", "About 1s cadence while hidden, catch-up on return; never pauses the agent, network or final stats."],
  ["bigSession", false, "大历史会话保护", "Big-session guard",
    "≥800 行且部分已载时仅拦安全的自动全量补拉；导航目录可能不完整，分享、导出、搜索等必须放行。目录语义需显式选择。", "At ≥800 rows with partial load, blocks only safe automatic full backfills; the navigation list may be incomplete while share, export and search always pass through. Directory semantics require explicit choice."],
  ["mask", false, "滚动遮罩优化", "Scroll mask",
    "滚动中仅给消息层加 mask-image，停滚约 180ms 恢复；不修改布局与滚动位置。", "Applies a mask-image to the message layer only while scrolling, restoring ~180ms after the scroll stops; no layout or scroll-position changes."],
  ["paneSwitch", false, "侧栏开合保护", "Sidebar toggle guard",
    "开合 420ms 窗口抑制经验证的过渡与 mask；可能取消开合动画，不影响其他组件。", "Suppresses verified transitions and masks for a 420ms toggle window; may cancel the open/close animation, other components unaffected."],
  ["paneHold", false, "面板常开保护", "Panel hold",
    "面板常开期参考通知下限 300ms，轻量减少 mask 与几何计算；不接管 guest、终端或预览内容。", "While a panel stays open, reference notice floor 300ms with lighter mask/geometry work; never takes over guest, terminal or preview content."],
  ["refocus", false, "回前台保护", "Refocus guard",
    "回前台 120ms 合并积压补发、700ms 参考 400ms 下限；不重复补发、不遮挡首屏、不丢焦点。", "On refocus, coalesces backlog for 120ms with a 700ms reference window; no duplicate flushes, no first-screen occlusion, focus preserved."],
  ["pace", true, "大会话翻页降频", "Large-session pacing",
    ">3000 行时自动补页最短 600ms，首调与挂载初期豁免；可能需再次滚动，不永久丢分页。", "Above 3000 rows, automatic backfill waits at least 600ms (first call and mount warm-up exempt); may need scrolling again, pagination never lost permanently."],
  ["cv", true, "长回合渲染减负", "Long-turn render relief",
    "仅屏外、非生成中的消息块跳过绘制（content-visibility），高度占位不变；需验证搜索、选择、复制与锚点。", "Skips painting only off-screen, non-generating message blocks (content-visibility) with heights reserved; search, selection, copy and anchors need verification."],
  ["quiet", true, "面板进一步合并", "Deeper panel coalescing",
    "面板期通知参考下限 300→400ms；有额外显示延迟，不复制旧角标定位。", "Raises the panel-period notice floor from 300 to 400ms (reference); adds display latency, no legacy badge positioning."],
  ["backfill", true, "切换后大页补页", "Post-switch larger backfill",
    "切换 30 秒内无参 loadOlder 且 ≤3000 行时参考 60→120 行；显式传参、草稿与超窗原样。", "Within 30s after a switch, argument-less loadOlder at ≤3000 rows requests 60→120 rows (reference); explicit arguments, drafts and oversized windows pass through."],
  ["stormGuard", true, "连续卡顿时放慢刷新", "Storm-period throttle",
    "实验 · 最近 10 秒 ≥6 帧 ≥100ms 长帧时把通知窗口抬到 300ms；只合并不丢通知，需要合并刷新与卡顿来源定位同时开着。", "Experimental · raises the notice window to 300ms when ≥6 frames ≥100ms occur within 10s; coalesces only, never drops notices, needs notice coalescing and LoAF attribution on."]
];
/* 15 项观测（timer/anchor 实验默认关） */
var ZU_RC_OBS_ITEMS = [
  ["frame", false, "帧间隔 / 投影提交", "Frame intervals / commits", "最近 30 秒真实帧窗口与投影序号；提交 ≠ 帧率。", "Real 30s frame window and projection sequence; commits are not frame rate."],
  ["longtask", false, "主线程长任务", "Main-thread long tasks", "≥50ms 的 Long Task 次数、最长与总阻塞。", "Count, longest and total blocking of ≥50ms Long Tasks."],
  ["laf", false, "长帧来源 LoAF", "Long-frame source (LoAF)", "≥100ms 长帧、强制布局及脚本来源（脚本名脱敏）。", "≥100ms long frames, forced layout and script origin (names redacted)."],
  ["lafCtx", false, "长帧上下文", "Long-frame context", "距通知、补发、滚动与提交的时间差；时间相关不等于因果。", "Time gaps to notify, backfill, scroll and commit; time correlation is not causation."],
  ["dom", false, "DOM / JS Heap", "DOM / JS Heap", "低频节点数量与堆内存（支持时）；不每帧遍历。", "Low-frequency node counts and heap size when supported; never per-frame walks."],
  ["scroll", false, "滚动诊断", "Scroll diagnostics", "滚动后 200ms 相关帧与事件计数；排除插件自身 UI。", "Frames within 200ms after scrolls plus event counts; plugin UI excluded."],
  ["input", false, "输入延迟", "Input latency", "按键到下一 rAF 的代理值；不读取按键或文本内容。", "Keydown-to-next-rAF proxy values; never reads keys or text content."],
  ["session", false, "多会话归因", "Multi-session attribution", "按窗口、分栏与匿名会话分桶（有界 5 桶参考）。", "Buckets by window, split and anonymous session (bounded to 5 reference buckets)."],
  ["older", false, "历史补页", "History backfill", "最近 10 次 loadOlder 的结算、行数增量与耗时。", "Last 10 loadOlder calls: settlement, row delta and duration."],
  ["switch", false, "会话切换", "Session switches", "切换后 2 秒帧 / 30 秒补页窗口；按窗口统计。", "2s frame / 30s backfill windows after switches; counted per window."],
  ["pane", false, "侧栏与回前台", "Sidebar & refocus", "侧栏开合与前后台切换归因。", "Attribution for sidebar toggles and foreground/background switches."],
  ["browser", false, "浏览器面板", "Browser panel", "仅选中的浏览器 guest 结构；不读 src、URL、标题或页面内容。", "Only the selected browser guest structure; never reads src, URLs, titles or page content."],
  ["internal", false, "插件任务插桩", "Plugin task tracing", "bridgeTick、track、flush 等自身任务墙钟耗时；不等同 CPU。", "Wall-clock of own tasks (bridgeTick, track, flush…); not CPU time."],
  ["jump", false, "画面跳动与左栏", "Visual jumps & sidebar", "只读：卡顿时画面跳了几下/多远/归类，以及左栏条目顺序与滚动位置；不读标题、项目名或任何文本。", "Read-only: how far/why the view jumped during jank, plus sidebar item order and scroll position; never reads titles, project names or any text."],
  ["timer", true, "第三方定时器归因", "Third-party timer attribution", "实验 · ≥50ms 同步回调归因（回调名/间隔/位置脱敏）；默认关。", "Experimental · attributes ≥50ms synchronous timer callbacks (name/interval/redacted location); off by default."],
  ["anchor", true, "滚动锚点诊断", "Scroll-anchor diagnostics", "新增只读观测：scrollTop 异常位移与补页前后锚点差；默认关。", "New read-only probe: abnormal scrollTop shifts and anchor deltas around backfills; off by default."]
];
/* 指标行「适用范围提示」（与 design 27 一致；以注册表 scopes 为兜底） */
var ZU_RC_METRIC_HINTS = {
  temperature: ["仅系统", "System only"], battery: ["仅系统", "System only"],
  gpu: ["能力检测", "Capability"], performance: ["窗口 / 任务", "Window / tasks"]
};
/* 「当前能力」分组（interfaces §B.3 caps 键；可用/部分/不可用 + 原因） */
var ZU_RC_CAP_GROUPS = [
  ["cpu:system|memory:system|storage:system", "系统 CPU / 内存 / 存储", "System CPU / memory / storage", "操作系统基础能力。", "Operating-system basics."],
  ["network:system|diskIo:system", "系统网络 / 磁盘 I/O", "System network / disk I/O", "物理接口与块设备计数器。", "Physical interface and block-device counters."],
  ["cpu:electron|memory:electron|processes:electron|performance:electron|network:electron|diskIo:electron|gpu:electron", "ZCode 应用采集", "ZCode app sampling", "ZCode 进程树（含 Agent、MCP 与任务进程）的 CPU、内存、进程级网络 / 磁盘 I/O / GPU，以及帧观测。", "CPU, memory, per-process network / disk I/O / GPU of the ZCode process tree (Agent, MCP and task processes included), plus frame observation."],
  ["cpu:plugin|memory:plugin", "插件独立 CPU / 内存", "Plugin-attributable CPU / memory", "仅可归属独立进程，不冒充独占。", "Attributable standalone processes only; never presented as exclusive."],
  ["gpu:system|temperature:system|battery:system", "GPU / 温度 / 电池", "GPU / temperature / battery", "按设备、权限与平台探测。", "Probed per device, permission and platform."]
];
var ZU_RC_SECTION_SEL = '.zu-settings-section[data-sec="resmon"]';
var zuRcSetHelpKey = "";      /* 当前展开的 ⓘ 帮助（会话内存态，不持久化） */
var zuRcSetDndBound = false;  /* document 级拖拽委托是否已注册（惰性一次） */
var zuRcSetStoreFn = null;    /* store 订阅句柄（预览/状态随帧原地刷新） */
var zuRcSetEscBound = null;   /* 子页 Escape 处理器（打开期间挂，关闭即摘） */
/* 主进程白名单动作接线状态（冷文件 inject-main 已实现；渲染端只消费，全部有界可弃） */
var zuRcLogFwdT = 0;          /* 诊断日志转发链 5s 自续定时器（仅日志开启期间存在） */
var zuRcLogFwdBusy = false;   /* 一批在途（8s 兜底未回不叠发） */
var zuRcLogCursor = 0;        /* 已转发事件游标（时间戳） */
var zuRcLogPatchSig = "";     /* 补丁状态签名（appliedState 变化才成行） */
var zuRcLogPending = null;    /* 在途/待重试批次（m-B：显式拒答保留本批，下一拍重发；成功或最终丢弃才清） */
var zuRcLogRetry = 0;         /* 当前批次已被显式拒答的次数（≤2，超过丢弃计数） */
var zuRcLogDropped = 0;       /* 本地丢弃行数（拒答 3 拍 / 8s 超时；状态行「本地丢弃 N」体现） */
var zuRcLogRestored = false;  /* m-A：本代际是否已按已启用配置补发过 log-config（每代一次） */
var zuRcLogStatAt = 0;        /* resmon-log-status 查询节流 */
var zuRcSetCapsReqAt = 0;     /* resmon-caps 请求节流 */
var zuRcSetMainCaps = null;   /* 主进程能力表（帧 caps 优先，二者取并集） */
var zuRcSetMigrateMirror = null; /* 主进程镜像的旧 lagfix 设置（只读渲染预览；绝不写 lagfix.settings.v1） */
var zuRcSetProbeAt = 0;       /* 探针发起时刻（与主进程 1s 频控对齐） */
var zuRcSetProbeBusy = false, zuRcSetProbeSeq = 0, zuRcSetProbeCancelAsked = false, zuRcSetProbeFb = 0, zuRcSetProbeCx = 0, zuRcSetProbeText = "";
var ZU_RC_SET_PROBE_TIMEOUT_MS = 1000;    /* 每个样本的超时（界面文案「12 次 · 超时 1000ms」与之对应） */
/* 渲染端兜底 = 主进程总预算 min(60s, 12 × timeoutMs + 20s) + 3s IPC 余量：由实际请求参数推导，不写死。
 * 兜底若短于主进程预算，会恰好丢掉窗口真卡顿时的读数（卡顿越重探针跑得越久） */
function zuRcSetProbeBudgetMs(timeoutMs) { return Math.min(60000, 12 * timeoutMs + 20000) + 3000; }
var ZU_RC_PAGE_TABS = { report: "maintenance", ab: "maintenance", probe: "maintenance", migrate: "maintenance", conflict: "maintenance" };

function zuRcSetEsc(s) {
  if (typeof zuRcEsc === "function") return zuRcEsc(s);
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function zuRcSetFail(where) {
  try { if (typeof FATAL !== "undefined" && FATAL) { FATAL.rcSetErr = (FATAL.rcSetErr || 0) + 1; FATAL.rcSetWhere = String(where || ""); } } catch (e) { }
}
/* 归一化前 V1 沙箱兜底（注册表分片缺场时仍可渲染，不抛 ReferenceError） */
function zuRcSetCfgSafe() {
  if (typeof zuRcCfg === "function") {
    try { var c = zuRcCfg(); if (c && typeof c === "object") return c; } catch (eCfg) { zuRcSetFail("cfg"); }
  }
  var base = (typeof normalizeSysmonCfg === "function") ? normalizeSysmonCfg(null) : { metrics: { cpu: 1, mem: 1, disk: 1 }, format: "auto", intervalMs: 5000, diskIntervalMs: 60000, warnColors: 1, projectVol: 1, systemVol: 1, thresholds: { cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10 } };
  base.schemaVersion = 2; base.enabled = true; base.skin = "C";
  base.enabledScopes = ["system", "electron", "plugin"]; base.activeScope = "system"; base.compareScopes = ["system", "electron"];
  base.metricOrder = (typeof ZU_RC_METRICS !== "undefined" && ZU_RC_METRICS) ? ZU_RC_METRICS.map(function (m) { return m.id; }) : [];
  base.metricPriority = {}; base.metrics = { cpu: true, memory: true, storage: true, network: true };
  base.autoCollapse = true; base.alertPriority = true; base.history = true;
  base.netIntervalMs = 5000; base.ioIntervalMs = 5000; base.dirScanIntervalMs = 120000; base.gpuIntervalMs = 5000; base.tempIntervalMs = 10000; base.batteryIntervalMs = 30000; base.procNetIntervalMs = 10000;
  base.observe = true; base.collectSec = 5; base.observations = {}; base.protectionMode = "observe"; base.patches = {}; base.customPatchSnapshot = {};
  base.throttleMs = 120; base.diagnostics = { log: false, logBudgetMB: 50, retentionDays: 14 };
  return base;
}
function zuRcSetOn(v) { return v === 1 || v === true; }
/* 均衡预设在当前 ZCode 版本是否可选：注册表分片的 zuPatchBalancedAvailable（当前宿主版本至少一项
 * 常规项登记为已验收）。分片缺席（切片沙箱）或读取出错一律按不可选——宁可不放开。 */
function zuRcSetBalancedAvailable() {
  try { return typeof zuPatchBalancedAvailable === "function" ? zuPatchBalancedAvailable() === true : false; } catch (e) { return false; }
}
function zuRcSetMaster() {
  var c = zuRcSetCfgSafe();   // 总开关 = cfg.enabled；与状态条「系统状态」格的开关（state.show.sysmon）无关
  return !!(c && c.enabled === true);
}
function zuRcSetTabGet() {
  var t = "";
  try { t = ls(ZU_RC_TAB_KEY, "display") || "display"; } catch (eTab) { }
  /* 兼容两种写入编码：本分片写裸字符串；tooltip 分片经 JSON.stringify 写 '"maintenance"' */
  if (t && typeof t === "string" && t.charAt(0) === "\"") {
    try { var p = JSON.parse(t); if (typeof p === "string") t = p; } catch (eJ) { }
  }
  for (var i = 0; i < ZU_RC_TABS.length; i++) if (ZU_RC_TABS[i][0] === t) return t;
  return "display";
}
function zuRcSetTabSet(tab) {
  for (var i = 0; i < ZU_RC_TABS.length; i++) if (ZU_RC_TABS[i][0] === tab) { lsSet(ZU_RC_TAB_KEY, tab); return tab; }
  return zuRcSetTabGet();
}
function zuRcSetStatus(entry) {
  /* appliedState → 本地化短标签（期望与实际分离；注册表缺场时只报配置值，不宣称已生效） */
  var map = {
    off: ["未启用", "Off"], applied: ["已生效", "Applied"], deferred: ["等待依赖", "Waiting for deps"],
    conflict: ["冲突暂停", "Conflict paused"], unverified: ["宿主未验证", "Host unverified"],
    hostReplaced: ["已被宿主替换", "Replaced by host"], selfDisabled: ["未启用", "Off"], restored: ["未启用", "Off"]
  };
  var m = entry && map[entry.appliedState];
  if (m) return m[zuRcSetLangEn()];
  return zuRcSetOn(entry && entry.requestedEnabled) ? ["已配置", "Configured"][zuRcSetLangEn()] : ["未启用", "Off"][zuRcSetLangEn()];
}
function zuRcSetLangEn() {
  try { return (typeof state !== "undefined" && state && state.lang === "en") ? 1 : 0; } catch (e) { return 0; }
}
function zuRcSetPatchStatusMap() {
  var out = {};
  if (typeof zuPatchStatus !== "function") return out;
  try {
    var list = zuPatchStatus() || [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].patchId) out[list[i].patchId] = list[i];
  } catch (eSt) { zuRcSetFail("patchStatus"); }
  return out;
}
function zuRcSetConflict() {
  if (typeof zuPatchConflict !== "function") return null;
  try { return zuPatchConflict() || null; } catch (eCf) { return null; }
}
/* §F 第 4 步「复检」出口（perf-patches）：仅当冲突信号全部是方法包装类（kind 以 wrap- 开头，
 * 无 static-* / window 全局 / DOM / 探测失败类信号）且补丁注册表提供只读 rebaseline 出口时，
 * 才显示「重新建立基线」——任何非包装类信号都说明外部痕迹不止方法包装，重建基线不安全。 */
function zuRcSetRebaselineOk(cf) {
  if (typeof zuPatchRebaseline !== "function" || !cf) return false;
  var sigs = cf.signals;
  if (!sigs || typeof sigs.length !== "number" || !sigs.length) return false;
  for (var i = 0; i < sigs.length; i++) {
    var kd = sigs[i] && typeof sigs[i] === "object" ? sigs[i].kind : sigs[i];
    if (typeof kd !== "string" || kd.indexOf("wrap-") !== 0) return false;
  }
  return true;
}
function zuRcSetThresholdIssues(c) {
  /* 四组关系（interfaces §B.3）：CPU/内存 warn<crit、磁盘 warn>crit、性能 warnMs<badMs */
  var t = (c && c.thresholds) || {}, out = [];
  if (typeof t.cpuWarn === "number" && t.cpuWarn >= t.cpuCrit) out.push(L("CPU：预警阈值需小于危险阈值", "CPU: warn must be below crit"));
  if (typeof t.memWarn === "number" && t.memWarn >= t.memCrit) out.push(L("内存：预警阈值需小于危险阈值", "Memory: warn must be below crit"));
  if (typeof t.diskFreeWarn === "number" && t.diskFreeWarn <= t.diskFreeCrit) out.push(L("磁盘可用率：预警阈值需大于危险阈值", "Disk free: warn must be above crit"));
  if (typeof t.warnMs === "number" && t.warnMs >= t.badMs) out.push(L("帧 P95：预警阈值需小于危险阈值", "Frame P95: warn must be below crit"));
  return out;
}
/* ---------- 行模板 ---------- */
function zuRcSetRow(opt) {
  /* opt: {name, desc, ctrl, help, state, offReason, fid} */
  var h = '<div class="zu-rc-row' + (opt.offReason ? " zu-rc-off" : "") + '"><div class="zu-rc-rmain"><div class="zu-rc-rhead">' +
    '<span class="zu-rc-rname">' + opt.name + '</span>';
  if (opt.help) h += '<button type="button" class="zu-rc-help" data-zu-rc-help="' + zuRcSetEsc(opt.help) + '" data-zu-rc-fid="help:' + zuRcSetEsc(opt.help) + '"' +
    ' aria-expanded="' + (zuRcSetHelpKey === opt.help ? "true" : "false") + '" title="' + zuRcSetEsc(L("查看说明", "Details")) + '">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg></button>';
  if (opt.state) h += '<span class="zu-rc-rstate">' + opt.state + "</span>";
  if (opt.offReason) h += '<span class="zu-rc-roff">' + opt.offReason + "</span>";
  h += "</div>";
  if (opt.desc) h += '<div class="zu-rc-rdesc">' + opt.desc + "</div>";
  h += '</div><div class="zu-rc-rctl">' + opt.ctrl + "</div></div>";
  if (opt.help && zuRcSetHelpKey === opt.help) h += '<div class="zu-rc-helpbody" data-zu-rc-helpbody="' + zuRcSetEsc(opt.help) + '">' + zuRcSetHelpBody(opt.help) + "</div>";
  return h;
}
function zuRcSetSwitch(cls, attr, on, disabled, fid) {
  return '<input type="checkbox" class="' + cls + '" ' + attr + (on ? " checked" : "") + (disabled ? " disabled" : "") +
    (fid ? ' data-zu-rc-fid="' + zuRcSetEsc(fid) + '"' : "") + ">";
}
function zuRcSetSel(cls, opts, val, disabled, fid, label) {
  var h = '<select class="' + cls + '"' + (disabled ? " disabled" : "") + (fid ? ' data-zu-rc-fid="' + zuRcSetEsc(fid) + '"' : "") +
    (label ? ' aria-label="' + zuRcSetEsc(label) + '"' : "") + ">";
  for (var i = 0; i < opts.length; i++) {
    var o = opts[i];
    h += '<option value="' + zuRcSetEsc(o[0]) + '"' + (String(o[0]) === String(val) ? " selected" : "") + ">" + zuRcSetEsc(o[1]) + "</option>";
  }
  return h + "</select>";
}
function zuRcSetNum(cls, attrs, val, min, max, disabled, fid, label, unit) {
  return '<span class="zu-rc-numwrap"><input type="number" class="zu-rc-num ' + cls + '" min="' + min + '" max="' + max + '" step="1" value="' + zuRcSetEsc(val) + '"' +
    attrs + (disabled ? " disabled" : "") + (fid ? ' data-zu-rc-fid="' + zuRcSetEsc(fid) + '"' : "") +
    (label ? ' aria-label="' + zuRcSetEsc(label) + '"' : "") + ">" + (unit ? '<span class="zu-rc-unit">' + unit + "</span>" : "") + "</span>";
}
function zuRcSetBtn(cls, dataAttr, label, disabled, fid, title) {
  return '<button type="button" class="zu-rc-btn ' + cls + '" ' + dataAttr + (disabled ? " disabled" : "") +
    (fid ? ' data-zu-rc-fid="' + zuRcSetEsc(fid) + '"' : "") + (title ? ' title="' + zuRcSetEsc(title) + '"' : "") + ">" + label + "</button>";
}
function zuRcSetCap(t) { return '<div class="zu-rc-cap">' + t + "</div>"; }
function zuRcSetNote(t) { return '<div class="zu-rc-note">' + t + "</div>"; }
/* ---------- 帮助文案（四要素，08 §5） ---------- */
function zuRcSetHelpItem(key) {
  var i, it;
  for (i = 0; i < ZU_RC_PATCHES.length; i++) if ("patch:" + ZU_RC_PATCHES[i][0] === key) it = ZU_RC_PATCHES[i];
  if (it) return { kind: "patch", id: it[0], exp: it[1], name: it[2], nameEn: it[3], desc: it[4], descEn: it[5] };
  for (i = 0; i < ZU_RC_OBS_ITEMS.length; i++) if ("obs:" + ZU_RC_OBS_ITEMS[i][0] === key) it = ZU_RC_OBS_ITEMS[i];
  if (it) return { kind: "obs", id: it[0], exp: it[1], name: it[2], nameEn: it[3], desc: it[4], descEn: it[5] };
  return null;
}
function zuRcSetHelpBody(key) {
  var it = zuRcSetHelpItem(key);
  if (!it) return "";
  var en = zuRcSetLangEn();
  var body = en ? it.descEn : it.desc;
  if (it.kind === "patch") {
    body += en
      ? " Status: shows Applied only after this plugin's wrapper registers successfully; all pause while an external lagfix is detected."
      : "生效状态：仅在本插件注册包装成功后显示已生效；检测到外部 lagfix 时全部暂停。";
    if (it.exp) body += en ? " Off by default; not recommended until the A/B benefit and correctness gates pass." : "默认关闭；A/B 收益与正确性门禁通过前不推荐启用。";
  } else if (it.id === "timer") {
    body += en ? " Read-only: never changes scheduling, arguments, return/exception/clear semantics; originals restored when off." : "只读观测：不改调度、参数、返回/异常/clear 语义；关闭后恢复原定时器。";
  } else if (it.id === "anchor") {
    body += en ? " Off by default; read-only and never forces scrolls." : "默认关；只读，不强制滚动。";
  }
  if (it.kind === "obs") body += en ? " Read-only; never reads conversation text, key characters, URLs or full paths." : "只读；不读会话正文、按键字符、URL 或完整路径。";
  if (it.kind === "patch" && typeof zuPatchStatus === "function") {
    var st = zuRcSetPatchStatusMap()[it.id];
    if (st) body += (en ? " Current: " : "当前：") + zuRcSetStatus(st);
  }
  return zuRcSetEsc(body);
}
/* ---------- 皮肤预览（真实数据；采集中 / 主开关关显 —） ---------- */
function zuRcSetPvVal(id, scope, cfg) {
  if (!zuRcSetMaster() || typeof zuRcStoreView !== "function") return "—";
  try {
    var v = zuRcStoreView(id, scope, { cfg: cfg, now: Date.now(), projectPath: "", density: "minimal" });
    return (v && v.text) ? v.text : "—";
  } catch (ePv) { return "—"; }
}
function zuRcSetSkinPreview(skin, c) {
  var scopes = (c.enabledScopes && c.enabledScopes.length ? c.enabledScopes : ["system"]);
  var s = scopes[0], b = scopes[1] || s;
  var ids = skin === "B" ? ["cpu", "memory"] : ["cpu", "memory", "storage"];
  var h = '<span class="zu-rc-spv" aria-hidden="true">';
  if (skin === "C") h += '<span class="zu-rc-dim">' + zuRcSetEsc(zuRcSetScopeName(c.activeScope || s)) + "⌄</span>";
  for (var i = 0; i < ids.length; i++) {
    var x = zuRcSetPvVal(ids[i], skin === "C" ? (c.activeScope || s) : s, c);
    h += '<span class="zu-rc-spv-it">' + zuRcSetIcon(ids[i]) + (skin === "A"
      ? '<span class="zu-rc-stack"><b class="zu-rc-green">' + zuRcSetEsc(x) + "</b>" + '<span class="zu-rc-blue">' + zuRcSetEsc(zuRcSetPvVal(ids[i], b, c)) + "</span></span>"
      : skin === "B"
        ? '<b class="zu-rc-green">' + zuRcSetEsc(x) + '</b><span class="zu-rc-dim">/</span><span class="zu-rc-blue">' + zuRcSetEsc(zuRcSetPvVal(ids[i], b, c)) + "</span>"
        : '<b class="zu-rc-green">' + zuRcSetEsc(x) + "</b>") + "</span>";
  }
  if (skin === "B") h += '<span class="zu-rc-dim">+1</span>';
  return h + "</span>";
}
function zuRcSetScopeName(id) {
  var map = { system: ["整机系统", "System"], electron: ["ZCode 应用", "ZCode app"], plugin: ["插件自身", "Plugin"] };
  var m = map[id] || map.system;
  return m[zuRcSetLangEn()];
}
function zuRcSetIcon(name) {
  if (typeof zuRcIcon === "function") {
    try { return '<span class="zu-rc-mico">' + zuRcIcon(name, "") + "</span>"; } catch (eIc) { }
  }
  return "";
}
function zuRcSetMetricDef(id) {
  if (typeof ZU_RC_METRICS === "undefined" || !ZU_RC_METRICS) return null;
  for (var i = 0; i < ZU_RC_METRICS.length; i++) if (ZU_RC_METRICS[i].id === id) return ZU_RC_METRICS[i];
  return null;
}
function zuRcSetMetricName(id) {
  var d = zuRcSetMetricDef(id);
  if (d) return zuRcSetEsc(zuRcSetLangEn() ? (d.en || d.zh || id) : (d.zh || d.en || id));
  return zuRcSetEsc(id);
}
function zuRcSetMetricHint(id, def) {
  if (ZU_RC_METRIC_HINTS[id]) return L(ZU_RC_METRIC_HINTS[id][0], ZU_RC_METRIC_HINTS[id][1]);
  var sc = def && def.scopes;
  if (sc && sc.length && sc.length < 3) {
    var names = [];
    for (var i = 0; i < sc.length; i++) names.push(zuRcSetScopeName(sc[i]));
    return zuRcSetEsc(names.join("/"));
  }
  return L("多范围", "Multi-scope");
}
/* ---------- 子 Tab：显示设置 ---------- */
function zuRcSetOffMaster() { return L("主开关已关闭", "Master switch is off"); }
function zuRcSetTopNote(master) {
  var st = null;
  try { st = typeof zuRcTopStatus === "function" ? zuRcTopStatus() : null; } catch (e) { st = null; }
  if (!st || typeof st.why !== "string") return "";
  var why = st.why, zh, en;
  /* 兜底分支只给中性文案：过时或未知的原因码不得冒充某一种具体原因（审查 18 M-1） */
  if (master === false && why !== "unavailable") { zh = "顶部入口：总开关已关闭"; en = "Top entry: master switch is off"; }
  else if (why === "mounted") { zh = "顶部入口：已挂载"; en = "Top entry: mounted"; }
  else if (why === "remote") { zh = "顶部入口：本窗分栏都是远端会话，不显示本机指标"; en = "Top entry: every pane in this window is a remote session; local metrics are not shown"; }
  else if (why === "empty") { zh = "顶部入口：全部指标已关闭，入口隐藏"; en = "Top entry: hidden because every metric is turned off"; }
  else if (why === "no-anchor") { zh = "顶部入口：没找到可用的顶栏位置，暂不显示"; en = "Top entry: no usable top-bar position for now"; }
  else if (why === "narrow") { zh = "顶部入口：窗口太窄，暂时隐藏；拉宽窗口后自动恢复"; en = "Top entry: hidden while the window is this narrow; it comes back when the window gets wider"; }
  else if (why === "unavailable") { zh = "顶部入口：暂时不可用（读不到配置）"; en = "Top entry: unavailable (settings could not be read)"; }
  else { zh = "顶部入口：等待布局判定"; en = "Top entry: waiting for the layout decision"; }
  return '<div class="zu-rc-note" data-zu-rc-topnote="' + zuRcSetEsc(why) + '">' + L(zh, en) + "</div>";
}
function zuRcSetTopNoteRefresh(panelEl) {
  /* 状态行跟随顶栏决策原地刷新（zuRcSetSync ≤1 秒一次）：面板开着时开关翻转、窗口变窄，不必等下一次重渲染 */
  if (!panelEl || !panelEl.querySelector) return;
  var tn = null;
  try { tn = panelEl.querySelector("[data-zu-rc-topnote]"); } catch (e) { tn = null; }
  if (!tn) return;
  var m = /^<div class="zu-rc-note" data-zu-rc-topnote="([^"]*)">([\s\S]*)<\/div>$/.exec(zuRcSetTopNote(zuRcSetMaster()));
  if (!m) return;
  try {
    if (tn.getAttribute("data-zu-rc-topnote") !== m[1]) tn.setAttribute("data-zu-rc-topnote", m[1]);
    if (tn.textContent !== m[2]) tn.textContent = m[2];   // 文案是纯文本（无实体），textContent 与 innerHTML 等价
  } catch (eN) { }
}
function zuRcSetDisplayHtml(c) {
  var master = zuRcSetMaster();
  var scopes = (c.enabledScopes && c.enabledScopes.length ? c.enabledScopes : ["system"]);
  var fmt = c.format || "auto";
  var h = "";
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("启用资源与性能中心", "Enable resource & performance center"),
      desc: L("总开关：开启后才有顶栏、新增采集、观测与宿主补丁；关闭后清除这些，保留配置。与状态条里的「系统状态」格是两个独立的开关，可以同时开着。", "Master switch: the top component, extra sampling, observation and host patches exist only while it is on; turning it off removes them and keeps your settings. It is independent of the status bar's System status cell, so both can be on at once."),
      ctrl: zuRcSetSwitch("zu-rc-master", 'data-k="sysmon"', master, false, "master"),
      state: master ? L("已开启", "On") : L("已关闭", "Off")
    }) + zuRcSetTopNote(master) + "</div>";
  h += zuRcSetCap(L("资源监控皮肤", "Monitor skin"));
  h += '<div class="zu-rc-skins">';
  var skinDefs = [
    ["A", "双层融合", "Dual-layer", "两个范围，上下排列", "Two scopes stacked"],
    ["B", "单行融合", "Single-row", "两个范围，单行对照", "Two scopes on one row"],
    ["C", "范围切换", "Scope switch", "单范围 · 默认", "One scope · default"]
  ];
  for (var i = 0; i < skinDefs.length; i++) {
    var sd = skinDefs[i];
    h += '<button type="button" class="zu-rc-skin' + (c.skin === sd[0] ? " zu-rc-on" : "") + '" data-zu-rc-skin="' + sd[0] + '" data-zu-rc-fid="skin:' + sd[0] + '"' +
      (master ? "" : " disabled") + ' aria-pressed="' + (c.skin === sd[0] ? "true" : "false") + '">' +
      '<span class="zu-rc-skin-head"><i class="zu-rc-radio" aria-hidden="true"></i><b>' + sd[0] + " · " + L(sd[1], sd[2]) + "</b></span>" +
      zuRcSetSkinPreview(sd[0], c) +
      '<span class="zu-rc-skin-desc">' + L(sd[3], sd[4]) + "</span></button>";
  }
  h += "</div>" + zuRcSetNote(L("预览使用真实采样：无帧或采集中显示 —，不使用演示数字。", "Previews use real samples; they show — while loading or without frames — never demo numbers."));
  h += zuRcSetCap(L("展示与监控范围", "Display & monitored scopes"));
  h += '<div class="zu-settings-card zu-rc-card">';
  h += zuRcSetRow({
    name: L("显示模式", "Format"),
    desc: L("皮肤不变；按实际容器宽度降级。", "Skin unchanged; degrades with the real container width."),
    ctrl: zuRcSetSel("zu-rc-sel zu-rc-fmt", [["auto", L("自动适配", "Auto")], ["full", L("完整", "Full")], ["compact", L("紧凑", "Compact")], ["minimal", L("极简", "Minimal")]], fmt, !master, "fmt", L("显示模式", "Format")),
    offReason: master ? "" : zuRcSetOffMaster()
  });
  var scopeDefs = [["system", "整机系统", "System"], ["electron", "ZCode 应用", "ZCode app"], ["plugin", "插件自身", "Plugin"]];
  for (var sc = 0; sc < scopeDefs.length; sc++) {
    var sid = scopeDefs[sc][0];
    var lastOn = scopes.length === 1 && scopes.indexOf(sid) >= 0;
    h += zuRcSetRow({
      name: L(scopeDefs[sc][1], scopeDefs[sc][2]),
      desc: sid === "plugin" ? L("仅可归属资源，不冒充独占 CPU/内存。", "Attributable resources only; never presented as exclusive CPU/memory.") : "",
      ctrl: zuRcSetSwitch("zu-rc-scope", 'data-zu-rc-scope="' + sid + '"', scopes.indexOf(sid) >= 0, !master || lastOn, "scope:" + sid),
      offReason: master ? (lastOn ? L("至少保留一个范围", "Keep at least one scope") : "") : zuRcSetOffMaster()
    });
  }
  if (c.skin === "C") {
    var activeOpts = [];
    for (var ai = 0; ai < scopes.length; ai++) activeOpts.push([scopes[ai], zuRcSetScopeName(scopes[ai])]);
    h += zuRcSetRow({
      name: L("当前监控范围", "Active scope"),
      desc: L("顶部范围切换实时生效，不重采样不清历史。", "The top-bar scope switch takes effect live; no resampling, history kept."),
      ctrl: zuRcSetSel("zu-rc-sel zu-rc-active", activeOpts, c.activeScope, !master, "active", L("当前监控范围", "Active scope")),
      offReason: master ? "" : zuRcSetOffMaster()
    });
  } else if (scopes.length > 1) {
    var pairOpts = [];
    for (var pi = 0; pi < scopes.length; pi++) for (var pj = pi + 1; pj < scopes.length; pj++) {
      pairOpts.push([scopes[pi] + "," + scopes[pj], zuRcSetScopeName(scopes[pi]) + " + " + zuRcSetScopeName(scopes[pj])]);
    }
    h += zuRcSetRow({
      name: L("融合范围", "Compared scopes"),
      desc: L("仅顶部展示两个范围；第三范围仍在详情。", "Only two scopes show at the top; the third stays in details."),
      ctrl: zuRcSetSel("zu-rc-sel zu-rc-pair", pairOpts, (c.compareScopes || []).join(","), !master, "pair", L("融合范围", "Compared scopes")),
      offReason: master ? "" : zuRcSetOffMaster()
    });
  }
  h += zuRcSetRow({
    name: L("自动折叠", "Auto collapse"),
    desc: L("空间不足时保留原生工具栏操作。", "Keeps native toolbar actions when space runs short."),
    ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="autoCollapse"', zuRcSetOn(c.autoCollapse), !master, "autoCollapse"),
    offReason: master ? "" : zuRcSetOffMaster()
  });
  h += zuRcSetRow({
    name: L("危险指标优先", "Alert-first"),
    desc: L("仅提高折叠保留等级，不改用户顺序。", "Only raises fold-keep priority; never changes your order."),
    ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="alertPriority"', zuRcSetOn(c.alertPriority), !master, "alertPriority"),
    offReason: master ? "" : zuRcSetOffMaster()
  });
  h += "</div>";
  h += zuRcSetMetricListHtml(c, master);
  return h;
}
function zuRcSetMetricListHtml(c, master) {
  var order = (c.metricOrder && c.metricOrder.length ? c.metricOrder : []).slice();
  var prio = c.metricPriority || {}, metrics = c.metrics || {};
  var nOn = 0;
  for (var i = 0; i < order.length; i++) if (zuRcSetMetricOn(metrics, order[i])) nOn++;
  var h = zuRcSetCap(L("指标排序与显示 · ", "Metric order & display · ") + nOn + "/11");
  h += '<div class="zu-rc-mtools"><span class="zu-rc-dim">' + L("拖拽或上下移动 · 优先级独立于排序", "Drag or move up/down · priority is independent of order") + "</span>" +
    zuRcSetBtn("", 'data-zu-rc-act="allon"', L("全部启用", "Enable all"), !master, "allon") +
    zuRcSetBtn("", 'data-zu-rc-act="mreset"', L("恢复默认", "Reset"), !master, "mreset") + "</div>";
  h += '<div class="zu-settings-card zu-rc-card zu-rc-mlist" data-zu-rc-mlist>' + zuRcSetMetricRowsHtml(c, master, order) + "</div>";
  var moveOpts = [];
  for (var m = 0; m < order.length; m++) moveOpts.push([order[m], zuRcSetMetricName(order[m])]);
  h += '<div class="zu-rc-mkey"><label class="zu-rc-dim" for="zu-rc-movesel">' + L("键盘辅助排序", "Keyboard ordering") + "</label>" +
    zuRcSetSel("zu-rc-sel zu-rc-movesel", moveOpts, order[0], !master, "movesel", L("键盘辅助排序", "Keyboard ordering")).replace("<select ", '<select id="zu-rc-movesel" ') +
    zuRcSetBtn("", 'data-zu-rc-act="moveup"', "↑ " + L("上移", "Up"), !master, "moveup") +
    zuRcSetBtn("", 'data-zu-rc-act="movedown"', "↓ " + L("下移", "Down"), !master, "movedown") + "</div>";
  return h;
}
function zuRcSetMetricRowsHtml(c, master, order) {
  var prio = c.metricPriority || {}, metrics = c.metrics || {};
  var h = "";
  for (var r = 0; r < order.length; r++) {
    var id = order[r], def = zuRcSetMetricDef(id);
    var pv = prio[id] || (def && def.prio) || "low";
    h += '<div class="zu-rc-mrow" draggable="' + (master ? "true" : "false") + '" data-zu-rc-mid="' + zuRcSetEsc(id) + '">' +
      '<span class="zu-rc-grip" aria-hidden="true"><svg viewBox="0 0 10 16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg></span>' +
      '<span class="zu-rc-mname">' + zuRcSetIcon(id) + "<span>" + zuRcSetMetricName(id) + "</span></span>" +
      '<span class="zu-rc-mhint">' + zuRcSetMetricHint(id, def) + "</span>" +
      zuRcSetSel("zu-rc-sel zu-rc-mprio", [["high", L("高优先", "High")], ["normal", L("普通", "Normal")], ["low", L("低优先", "Low")]], pv, !master, "mprio:" + id, zuRcSetMetricName(id) + L(" 优先级", " priority")) +
      '<span class="zu-rc-mshow-w">' + zuRcSetSwitch("zu-rc-mshow", 'data-zu-rc-mid="' + zuRcSetEsc(id) + '"', zuRcSetMetricOn(metrics, id), !master, "mshow:" + id) + "</span>" +
      '<span class="zu-rc-mshift">' +
      zuRcSetBtn("zu-rc-mbtn", 'data-zu-rc-shift="-1" data-zu-rc-mid="' + zuRcSetEsc(id) + '"', "↑", !master || r === 0, "mup:" + id, L("上移 ", "Move up ") + zuRcSetMetricName(id)) +
      zuRcSetBtn("zu-rc-mbtn", 'data-zu-rc-shift="1" data-zu-rc-mid="' + zuRcSetEsc(id) + '"', "↓", !master || r === order.length - 1, "mdown:" + id, L("下移 ", "Move down ") + zuRcSetMetricName(id)) +
      "</span></div>";
  }
  return h;
}
function zuRcSetMetricOn(metrics, id) {
  /* 11 项规范键；V1 别名键（mem/disk）仅在规范键缺席时兜底 */
  var v = metrics[id];
  if (v !== undefined) return zuRcSetOn(v);
  if (id === "memory" && metrics.mem !== undefined) return zuRcSetOn(metrics.mem);
  if (id === "storage" && metrics.disk !== undefined) return zuRcSetOn(metrics.disk);
  return id === "cpu" || id === "memory" || id === "storage" || id === "network";
}
/* ---------- 子 Tab：资源监控 ---------- */
function zuRcSetResourcesHtml(c) {
  var master = zuRcSetMaster();
  var h = "";
  if (typeof zuRcFfCardHtml === "function") {
    var ff = zuRcFfCardHtml();
    if (ff) h += zuRcSetCap(L("硬件传感器增强", "Hardware sensor enhancement")) + ff;
  }
  h += zuRcSetCap(L("采集间隔", "Sampling intervals"));
  h += '<div class="zu-settings-card zu-rc-card">';
  for (var i = 0; i < ZU_RC_INT_FIELDS.length; i++) {
    var f = ZU_RC_INT_FIELDS[i];
    h += zuRcSetRow({
      name: L(f[3], f[4]), desc: L(f[5], f[6]),
      ctrl: zuRcSetNum("zu-rc-int", ' data-zu-rc-int="' + f[0] + '"', Math.round((c[f[0]] || 0) / 1000), f[1], f[2], !master, "int:" + f[0], L(f[3], f[4]) + L(" 采样秒数", " seconds"), L("秒", "s")),
      offReason: master ? "" : zuRcSetOffMaster()
    });
  }
  h += "</div>";
  h += zuRcSetCap(L("磁盘监控与历史", "Disk scope & history"));
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("项目卷", "Project volume"), desc: L("当前本地项目所在卷优先。", "The current local project's volume comes first."),
      ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="projectVol"', zuRcSetOn(c.projectVol), !master, "projectVol"), offReason: master ? "" : zuRcSetOffMaster()
    }) +
    zuRcSetRow({
      name: L("系统卷", "System volume"), desc: L("APFS 共享容器不重复求和。", "APFS shared containers are never double-counted."),
      ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="systemVol"', zuRcSetOn(c.systemVol), !master, "systemVol"), offReason: master ? "" : zuRcSetOffMaster()
    }) +
    zuRcSetRow({
      name: L("历史趋势", "History"), desc: L("有界内存 15 分钟；不默认长期落盘。", "Bounded 15-minute in-memory ring; nothing persisted by default."),
      ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="history"', zuRcSetOn(c.history), !master, "history"), offReason: master ? "" : zuRcSetOffMaster()
    }) + "</div>";
  h += zuRcSetCap(L("颜色告警与阈值", "Color alerts & thresholds"));
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("颜色告警", "Color alerts"), desc: L("识别状态不只依赖颜色（同时有警告三角图标）。", "State never relies on color alone (a warning triangle always accompanies it)."),
      ctrl: zuRcSetSwitch("zu-rc-b", 'data-zu-rc-key="warnColors"', zuRcSetOn(c.warnColors), !master, "warnColors"), offReason: master ? "" : zuRcSetOffMaster()
    });
  var th = c.thresholds || {};
  h += '<div class="zu-rc-ths">';
  h += '<span class="zu-rc-thh">' + L("指标", "Metric") + '</span><span class="zu-rc-thh">' + L("预警", "Warn") + '</span><span class="zu-rc-thh">' + L("危险", "Crit") + "</span>";
  h += '<span class="zu-rc-thl">' + L("CPU 使用率", "CPU usage") + "</span>" + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="cpuWarn"', th.cpuWarn, 1, 100, !master, "th:cpuWarn", "CPU warn %", "%") + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="cpuCrit"', th.cpuCrit, 1, 100, !master, "th:cpuCrit", "CPU critical %", "%");
  h += '<span class="zu-rc-thl">' + L("内存使用率", "Memory usage") + "</span>" + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="memWarn"', th.memWarn, 1, 100, !master, "th:memWarn", "Memory warn %", "%") + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="memCrit"', th.memCrit, 1, 100, !master, "th:memCrit", "Memory critical %", "%");
  h += '<span class="zu-rc-thl">' + L("磁盘可用率", "Disk free") + "</span>" + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="diskFreeWarn"', th.diskFreeWarn, 0, 100, !master, "th:diskFreeWarn", "Disk free warn %", "%") + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="diskFreeCrit"', th.diskFreeCrit, 0, 100, !master, "th:diskFreeCrit", "Disk free critical %", "%");
  h += '<span class="zu-rc-thl">' + L("电池低量", "Battery low") + "</span>" + zuRcSetNum("zu-rc-th", ' data-zu-rc-th="batteryLow"', th.batteryLow, 1, 99, !master, "th:batteryLow", L("电池低量百分比", "Battery low %"), "%") + '<span class="zu-rc-thl"></span>';
  var issues = zuRcSetThresholdIssues(c);
  h += '<div class="zu-rc-therr" data-zu-rc-therr' + (issues.length ? "" : " hidden") + ">" + (issues.length ? zuRcSetEsc(issues.join(L("；", "; "))) : "") + "</div>";
  h += "</div>";
  h += zuRcSetNote(L("CPU/内存按使用率（≥触发），磁盘按可用率（≤触发），阈值含边界值；非法关系不写入并保留原生效值。", "CPU/memory by usage (≥ triggers), disk by free ratio (≤ triggers), inclusive bounds; invalid relations are rejected and the previous values kept."));
  h += "</div>";
  h += zuRcSetCapsHtml(c);
  return h;
}
function zuRcSetCapsHtml(c) {
  var h = zuRcSetCap(L("当前能力", "Current capabilities"));
  if (typeof zuRcStoreHasV2 !== "function" || !zuRcStoreHasV2()) {
    return h + '<div class="zu-settings-card zu-rc-card">' + zuRcSetNote(L("需要完全重启 ZCode 以加载新采样器；收到新版数据后此处显示各项能力。", "Fully restart ZCode to load the new sampler; capabilities appear here once new-format data arrives.")) + "</div>";
  }
  var store = null;
  try { store = (typeof zuRcStoreGet === "function") ? zuRcStoreGet() : null; } catch (eG) { }
  /* 能力表并集：主进程能力表（resmon-caps）打底，帧自带 caps 优先（字段同键时以帧为准） */
  var caps = Object.assign({}, zuRcSetMainCaps || {}, (store && store.caps) || {});
  h += '<div class="zu-settings-card zu-rc-card">';
  for (var i = 0; i < ZU_RC_CAP_GROUPS.length; i++) {
    var g = ZU_RC_CAP_GROUPS[i], keys = g[0].split("|");
    var worst = "available", unknown = 0, reason = "";
    for (var k = 0; k < keys.length; k++) {
      var st = caps[keys[k]];
      if (!st) { unknown++; continue; }
      if (st === "unavailable") { worst = "unavailable"; if (!reason) reason = zuRcSetKeyReason(keys[k]); }
      else if (st === "partial" && worst !== "unavailable") { worst = "partial"; if (!reason) reason = zuRcSetKeyReason(keys[k]); }
    }
    var cls, label;
    if (unknown === keys.length) { cls = "zu-rc-dim"; label = L("未知", "Unknown"); }
    else if (worst === "unavailable") { cls = "zu-rc-dim"; label = L("不可用", "Unavailable"); }
    else if (worst === "partial") { cls = "zu-rc-yellow"; label = L("部分", "Partial"); }
    else { cls = "zu-rc-green"; label = L("可用", "Available"); }
    h += '<div class="zu-rc-caprow"><span class="zu-rc-capname">' + L(g[1], g[2]) + '<small class="zu-rc-capdesc">' + L(g[3], g[4]) + "</small></span>" +
      '<span class="' + cls + '">' + label + (reason ? '<span class="zu-rc-capreason">' + zuRcSetEsc(reason) + "</span>" : "") + "</span></div>";
  }
  h += "</div>";
  return h;
}
function zuRcSetKeyReason(key) {
  /* 从样本取原因码并本地化（caps 只带状态，原因在样本） */
  var idx = key.indexOf(":");
  var id = idx > 0 ? key.slice(0, idx) : key, scope = idx > 0 ? key.slice(idx + 1) : "system";
  try {
    var smp = (typeof zuRcStoreSample === "function") ? zuRcStoreSample(id, scope) : null;
    if (smp && smp.reason && typeof zuRcReasonText === "function") return zuRcReasonText(smp.reason);
  } catch (eR) { }
  return "";
}
/* ---------- 子 Tab：性能观测 ---------- */
function zuRcSetObserveHtml(c) {
  var master = zuRcSetMaster(), obs = zuRcSetOn(c.observe);
  var obsOff = obs ? "" : L("性能观测已关闭", "Observation is off");
  var masterOff = master ? "" : zuRcSetOffMaster();
  var th = c.thresholds || {};
  var h = '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("启用性能观测", "Enable observation"),
      desc: L("只读观测；关闭后暂停依赖实时观测的自适应补丁。不读会话正文、不改消息、不上传日志。", "Read-only observation; adaptive patches that depend on live frames pause when off. Never reads conversation text, edits messages or uploads logs."),
      ctrl: zuRcSetSwitch("zu-rc-observe", 'data-zu-rc-key="observe"', obs, !master, "observe"),
      offReason: masterOff
    }) +
    zuRcSetRow({
      name: L("采样间隔", "Collect period"),
      desc: L("观测聚合周期；帧窗口始终为真实 30 秒。", "Aggregation period; the frame window is always a real 30 seconds."),
      ctrl: zuRcSetSel("zu-rc-sel zu-rc-collect", [["1", "1 " + L("秒", "s")], ["3", "3 " + L("秒", "s")], ["5", "5 " + L("秒", "s")], ["10", "10 " + L("秒", "s")], ["30", "30 " + L("秒", "s")]], String(c.collectSec || 5), !master || !obs, "collect", L("采样间隔", "Collect period")),
      offReason: masterOff || obsOff
    }) +
    zuRcSetRow({
      name: L("帧 P95 预警 / 危险", "Frame P95 warn / crit"),
      desc: L("统一阈值；不以历史峰值永久告警。参考值，未在本机验证。", "One shared threshold; historical peaks never latch alerts. Reference values, not verified locally."),
      ctrl: zuRcSetNum("zu-rc-th zu-rc-ms", ' data-zu-rc-th="warnMs"', th.warnMs, 1, 4999, !master || !obs, "th:warnMs", "Frame P95 warn ms", "ms") +
        zuRcSetNum("zu-rc-th zu-rc-ms", ' data-zu-rc-th="badMs"', th.badMs, 2, 10000, !master || !obs, "th:badMs", "Frame P95 critical ms", "ms"),
      offReason: masterOff || obsOff
    }) + "</div>";
  h += zuRcSetCap(L("观测与归因", "Observation & attribution"));
  h += '<div class="zu-settings-card zu-rc-card">';
  for (var i = 0; i < ZU_RC_OBS_ITEMS.length; i++) {
    var it = ZU_RC_OBS_ITEMS[i];
    var on = (c.observations && c.observations[it[0]] !== undefined) ? zuRcSetOn(c.observations[it[0]]) : !it[1];
    h += zuRcSetRow({
      name: L(it[2], it[3]),
      desc: L(it[4], it[5]),
      ctrl: zuRcSetSwitch("zu-rc-obs", 'data-zu-rc-obs="' + it[0] + '"', on, !master || !obs, "obs:" + it[0]),
      help: "obs:" + it[0],
      state: it[1] ? '<span class="zu-rc-exp">' + L("实验", "Experimental") + "</span>" : "",
      offReason: masterOff || obsOff
    });
  }
  h += "</div>";
  h += zuRcSetNote(L("只读观测的 loadOlder 包装同样需要身份验证和冲突保护；观测开关不代表所有平台数据均可用。", "The read-only loadOlder wrapper still needs identity verification and conflict guards; enabling observation does not make data available on every platform."));
  return h;
}
/* ---------- 子 Tab：性能优化 ---------- */
function zuRcSetOptimizeHtml(c) {
  var master = zuRcSetMaster();
  var obsOn = zuRcSetOn(c.observe);
  var conflict = zuRcSetConflict();
  var mode = c.protectionMode || "observe";
  var patches = c.patches || {};
  var statusMap = zuRcSetPatchStatusMap();
  var probeMap = zuRcSetPatchProbes();   /* 只读探测：仅本分区渲染时执行一次 */
  var modeOff = mode === "observe" ? L("仅观测模式下停用", "Disabled in Observe-only mode") : "";
  var confOff = conflict ? L("冲突暂停", "Conflict paused") : "";
  var h = "";
  if (conflict) {
    h += '<div class="zu-rc-warnbanner" role="alert">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 21.5 20h-19z"/><path d="M12 9.8v4.7m0 3h.01"/></svg>' +
      "<span>" + L("检测到外部 zcode-lagfix；新增宿主补丁暂停，原插件配置不被修改。", "External zcode-lagfix detected; new host patches pause and the other plugin's config is not touched.") + "</span>" +
      zuRcSetBtn("", 'data-zu-rc-act="conflict"', L("查看", "Details"), false, "conflictdetail") + "</div>";
  }
  h += '<div class="zu-rc-presets">';
  /* 均衡卡片随当前 ZCode 版本的验收记录放开或禁用（v505）：原因直接写在卡面上，title 给完整说明 */
  var balOk = zuRcSetBalancedAvailable();
  var presets = [
    ["observe", "仅观测", "Observe-only", "默认 · 不接管宿主", "Default · never takes over the host", ""],
    ["balanced", "均衡", "Balanced",
      balOk ? "只开当前 ZCode 已验收的优化" : "当前 ZCode 版本未验收",
      balOk ? "Only items verified on this ZCode build" : "Not verified on this ZCode build yet",
      balOk ? L("一键开启在当前 ZCode 版本上通过真机验收的常规优化；实验项与大历史拦截仍需逐项手动开启。ZCode 升级后要重新验收才可再选。",
                "Turn on the regular optimizations that passed real-host acceptance on this ZCode build; experimental items and the large-history guard still need enabling one by one. A new ZCode build needs re-acceptance first.")
            : L("均衡只提供在当前 ZCode 版本上通过真机验收的常规优化；当前版本还没有验收记录，暂不可选。",
                "Balanced only offers regular optimizations that passed real-host acceptance on this ZCode build; this build has no acceptance record yet.")],
    ["custom", "自定义", "Custom", "逐项启用", "Enable per item", ""]
  ];
  for (var i = 0; i < presets.length; i++) {
    var p = presets[i], on = mode === p[0], dis = !master || (p[0] === "balanced" && !balOk);
    h += '<button type="button" class="zu-rc-preset' + (on ? " zu-rc-on" : "") + '" data-zu-rc-mode="' + p[0] + '" data-zu-rc-fid="mode:' + p[0] + '"' +
      (p[0] === "balanced" ? ' data-zu-rc-balanced="' + (balOk ? "ready" : "unverified") + '"' : "") +
      (dis ? " disabled" : "") + ' aria-pressed="' + (on ? "true" : "false") + '"' + (p[5] ? ' title="' + zuRcSetEsc(p[5]) + '"' : "") + ">" +
      '<span class="zu-rc-preset-head"><b>' + L(p[1], p[2]) + "</b>" + (on ? '<span class="zu-rc-blue">✓</span>' : "") + "</span>" +
      '<span class="zu-rc-preset-desc">' + L(p[3], p[4]) + "</span></button>";
  }
  h += "</div>";
  h += zuRcSetCap(L("常规优化", "Regular optimizations"));
  h += '<div class="zu-settings-card zu-rc-card">';
  var thrOn = zuRcSetOn(patches.throttle);
  h += zuRcSetRow({
    name: L("基础通知窗口", "Base notice window"),
    desc: L("30–1000ms；不与插件消费预算串联。参考值，未在本机验证。", "30–1000ms; never chained with the plugin's own consumption budget. Reference values, not verified locally."),
    ctrl: zuRcSetNum("zu-rc-num zu-rc-ms", ' data-zu-rc-num="throttleMs"', c.throttleMs, 30, 1000, !master || mode === "observe" || !thrOn, "throttleMs", L("基础通知窗口（毫秒）", "Base notice window (ms)"), "ms"),
    offReason: master ? (mode === "observe" ? modeOff : (!thrOn ? L("依赖通知合并", "Needs notice coalescing") : "")) : zuRcSetOffMaster()
  });
  for (var pi = 0; pi < ZU_RC_PATCHES.length; pi++) {
    var it = ZU_RC_PATCHES[pi], pid = it[0], isExp = it[1];
    if (isExp) continue;
    var dep = zuRcSetPatchDepReason(pid, patches, obsOn, modeOff, confOff);
    var st = statusMap[pid];
    h += zuRcSetRow({
      name: L(it[2], it[3]), desc: "",
      ctrl: zuRcSetSwitch("zu-rc-patch", 'data-zu-rc-patch="' + pid + '"', zuRcSetOn(patches[pid]), !master || !!dep, "patch:" + pid),
      help: "patch:" + pid,
      state: zuRcSetStateLabel(pid, patches, st, probeMap[pid]),
      offReason: master ? dep : zuRcSetOffMaster()
    });
  }
  h += "</div>";
  h += zuRcSetCap(L("实验性优化 · 默认关闭", "Experimental · off by default"));
  h += '<div class="zu-settings-card zu-rc-card">';
  for (var ei = 0; ei < ZU_RC_PATCHES.length; ei++) {
    var eit = ZU_RC_PATCHES[ei];
    if (!eit[1]) continue;
    var edep = zuRcSetPatchDepReason(eit[0], patches, obsOn, modeOff, confOff);
    h += zuRcSetRow({
      name: L(eit[2], eit[3]),
      desc: L(eit[4], eit[5]),
      ctrl: zuRcSetSwitch("zu-rc-patch", 'data-zu-rc-patch="' + eit[0] + '"', zuRcSetOn(patches[eit[0]]), !master || !!edep, "patch:" + eit[0]),
      help: "patch:" + eit[0],
      state: '<span class="zu-rc-exp">' + L("实验", "Experimental") + "</span> " + zuRcSetStateLabel(eit[0], patches, statusMap[eit[0]], probeMap[eit[0]]),
      offReason: master ? edep : zuRcSetOffMaster()
    });
  }
  h += "</div>";
  h += zuRcSetNote(L("配置启用 ≠ 已生效 ≠ 有收益；正式版需验证当前 ZCode 版本与补丁身份，实验只有 A/B 达标后才允许推荐。", "Configured ≠ applied ≠ beneficial; the current ZCode build and patch identity must verify, and experiments are only recommended after their A/B gates pass."));
  h += '<div class="zu-rc-actions">' + zuRcSetBtn("", 'data-zu-rc-act="restore"', "↺ " + L("一键还原新增宿主补丁", "Restore all new host patches"), !master, "restore") + '<span class="zu-rc-actstat" data-zu-rc-actstat></span></div>';
  return h;
}
function zuRcSetPatchDepReason(pid, patches, obs, modeOff, confOff) {
  if (confOff) return confOff;
  if (modeOff) return modeOff;
  if ((pid === "adaptive" || pid === "switchGuard" || pid === "hidden" || pid === "quiet" || pid === "stormGuard") && !zuRcSetOn(patches.throttle)) return L("依赖通知合并", "Needs notice coalescing");
  if (pid === "adaptive" && !obs) return L("依赖性能观测", "Needs live observation");
  if (pid === "stormGuard" && !obs) return L("依赖卡顿来源定位", "Needs LoAF attribution");
  if (pid === "quiet" && !zuRcSetOn(patches.paneHold)) return L("依赖面板常开保护", "Needs panel hold");
  return "";
}
/* 补丁只读适用性探测（perf-patches.md（git 历史） §D；zuPatchProbe 实现在补丁分片，注册表分片缺席
 * 或单项抛错 → 该项无探测结果，行内不写探测文案）。只在补丁分区渲染（本函数被
 * zuRcSetOptimizeHtml 调用）时触发，不进同步拍。 */
function zuRcSetPatchProbes() {
  var out = {};
  if (typeof zuPatchProbe !== "function") return out;
  for (var i = 0; i < ZU_RC_PATCHES.length; i++) {
    var r = null;
    try { r = zuPatchProbe(ZU_RC_PATCHES[i][0]); } catch (eP) { r = null; }
    if (r && typeof r === "object" && r.patchId) out[r.patchId] = r;
  }
  return out;
}
/* hint 分类码 → 本地化短文案（码的枚举与优先级见注册表 zuPatchStatusHint；未知码不显示） */
function zuRcSetHintLabel(hint) {
  var map = {
    "host-version-missing": ["未拿到 ZCode 版本号（主进程未推送）", "ZCode version unknown (main process did not report)"],
    "host-unregistered": ["当前 ZCode 版本没有验收记录", "No acceptance record for this ZCode build"],
    "patch-unverified": ["此优化未在当前 ZCode 版本验收", "Not accepted on this ZCode build"],
    "experimental": ["实验项：需逐项显式开启", "Experimental: enable explicitly per item"],
    "self-noop": ["已知空操作：已自动停用", "Known no-op: auto-disabled"],
    "self-disabled": ["连续异常：已自动停用", "Repeated faults: auto-disabled"]
  };
  var m = map[hint];
  return m ? m[zuRcSetLangEn()] : "";
}
/* 探测结论 → 行内说明；只有 applicable === false（装上也是空操作/安装必然拒绝）才写 */
function zuRcSetProbeLabel(probe) {
  if (probe && typeof probe === "object" && probe.applicable === false) {
    return zuRcSetLangEn() ? "This ZCode build has no target for this optimization" : "当前 ZCode 没有这项优化作用的目标";
  }
  return "";
}
function zuRcSetStateLabel(pid, patches, st, probe) {
  var en = zuRcSetLangEn();
  if (st && st.appliedState === "conflict") return '<span class="zu-rc-yellow">' + L("冲突暂停", "Conflict paused") + "</span>";
  var extra = "";
  var pl = zuRcSetProbeLabel(probe);
  if (pl) extra += zuRcSetEsc(pl);
  var hint = (st && typeof st.hint === "string") ? zuRcSetHintLabel(st.hint) : "";
  if (hint) extra += (extra ? L("；", "; ") : "") + zuRcSetEsc(hint);
  var base = st ? zuRcSetStatus(st) : (zuRcSetOn(patches[pid]) ? (en ? "Configured" : "已配置") : (en ? "Off" : "未启用"));
  return zuRcSetEsc(base) + (extra ? ' <span class="zu-rc-dim">· ' + extra + "</span>" : "");
}
/* ---------- 子 Tab：维护诊断 ---------- */
function zuRcSetLogStat(c) {
  if (!zuRcSetOn(c.diagnostics && c.diagnostics.log)) return L("未启用", "Off");
  var d = null;
  try { if (typeof zuRcStoreV1Frame === "function") { var f = zuRcStoreV1Frame(); if (f && f.diagLog) d = f.diagLog; } } catch (eF) { }
  if (!d && typeof window !== "undefined") { try { d = window.__zuRcDiagLog; } catch (eW) { } }
  if (d && typeof d === "object" && isFinite(d.bytes)) {
    var size = (typeof zuRcFmtBytes === "function") ? zuRcFmtBytes(d.bytes) : String(d.bytes);
    return size + " · " + (isFinite(d.files) ? d.files : "?") + " " + L("个文件", "files");
  }
  return L("未知", "Unknown");
}
function zuRcSetMaintHtml(c) {
  var master = zuRcSetMaster();
  var mode = c.protectionMode || "observe";
  var modeNames = { observe: ["仅观测", "Observe-only"], balanced: ["均衡", "Balanced"], custom: ["自定义", "Custom"] };
  var mn = modeNames[mode] || modeNames.observe;
  var conflict = zuRcSetConflict();
  var lag = "";
  if (typeof zuRcLagfixDetect === "function") {
    try {
      var det = zuRcLagfixDetect();
      if (det) {
        var n = Array.isArray(det) ? det.length : (det.signals && det.signals.length ? det.signals.length : 0);
        lag = '<span class="zu-rc-yellow">' + L("检测到外部 lagfix 信号", "External lagfix signals detected") + (n ? " ×" + n : "") + "</span>";
      } else lag = '<span class="zu-rc-green">' + L("未检测到", "None detected") + "</span>";
    } catch (eL) { lag = '<span class="zu-rc-dim">' + L("检测不可用", "Detection unavailable") + "</span>"; }
  } else lag = '<span class="zu-rc-dim">' + L("检测不可用", "Detection unavailable") + "</span>";
  var diag = c.diagnostics || {};
  var h = '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("当前模式", "Current mode"), desc: master ? "" : L("总开关关闭：仅保留配置。", "Master switch is off: settings are kept."),
      ctrl: '<span class="' + (master ? "zu-rc-green" : "zu-rc-dim") + '">' + L(mn[0], mn[1]) + "</span>"
    }) +
    zuRcSetRow({
      name: L("宿主 / 上游参考", "Host / upstream reference"),
      desc: L("上游 lagfix v0.4.6（参考提交 520b224f 基线 + 16d1254b 增量，只读移植参考，未在本机验证）。", "Upstream lagfix v0.4.6 (baseline 520b224f + delta 16d1254b, read-only porting reference, not verified locally)."),
      /* 闭合标签在 zuRcSetEsc 之外：写进实参会被转义成正文（夹具截图里徽标显示成字面 v?</span>，2026-11-29 用例矩阵核对发现） */
      ctrl: '<span class="zu-rc-pill">' + zuRcSetEsc("v" + ((typeof state !== "undefined" && state && state.pluginUpdate && state.pluginUpdate.version) || "?")) + "</span>"
    }) +
    zuRcSetRow({
      name: L("外部 lagfix 检测", "External lagfix detection"),
      desc: L("不自动停用或卸载外部插件。", "Never disables or uninstalls the other plugin."),
      ctrl: lag + (conflict ? " " + zuRcSetBtn("", 'data-zu-rc-act="conflict"', L("详情", "Details"), false, "conflictdetail2") : "")
    }) + "</div>";
  h += zuRcSetCap(L("本地日志", "Local logs"));
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({
      name: L("持久诊断日志", "Persistent diagnostics log"),
      desc: L("默认关闭；只记录必要指标及匿名事件。", "Off by default; only necessary metrics and anonymous events."),
      ctrl: zuRcSetSwitch("zu-rc-dlog", 'data-zu-rc-key="diaglog"', zuRcSetOn(diag.log), !master, "diaglog"),
      offReason: master ? "" : zuRcSetOffMaster()
    }) +
    zuRcSetRow({
      name: L("日志预算", "Log budget"),
      desc: L("白名单清理，不删活动日志或其他插件文件。", "Whitelist cleanup only; never deletes active logs or other plugins' files."),
      ctrl: zuRcSetSel("zu-rc-sel zu-rc-budget", [["20", "20 MB"], ["50", "50 MB"], ["100", "100 MB"], ["200", "200 MB"]], String(diag.logBudgetMB || 50), !master || !zuRcSetOn(diag.log), "budget", L("日志预算", "Log budget")),
      offReason: master ? (zuRcSetOn(diag.log) ? "" : L("依赖诊断日志", "Needs the diagnostics log")) : zuRcSetOffMaster()
    }) +
    zuRcSetRow({
      name: L("保留天数", "Retention"),
      desc: L("默认 14 天，实际按安全清理规则。", "Default 14 days; actual cleanup follows the safe retention rules."),
      ctrl: zuRcSetNum("zu-rc-num", ' data-zu-rc-num="retentionDays"', diag.retentionDays || 14, 1, 30, !master || !zuRcSetOn(diag.log), "retention", L("保留天数", "Retention days"), L("天", "d")),
      offReason: master ? (zuRcSetOn(diag.log) ? "" : L("依赖诊断日志", "Needs the diagnostics log")) : zuRcSetOffMaster()
    }) +
    zuRcSetRow({
      name: L("当前日志状态", "Current log status"),
      desc: L("读取主进程状态；未启用 / 未知时如实显示。", "Reads main-process state; shown as off or unknown when unavailable."),
      ctrl: '<span class="zu-rc-logsize" data-zu-rc-logstat>' + zuRcSetEsc(zuRcSetLogStat(c)) + "</span>"
    }) + "</div>";
  h += zuRcSetCap(L("报告与工具", "Reports & tools"));
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({ name: L("诊断报告", "Diagnostics report"), desc: L("查看、复制或下载脱敏文本。", "View, copy or download the redacted text."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="report"', L("查看", "View"), false, "openreport") }) +
    zuRcSetRow({ name: L("A/B 性能对比", "A/B comparison"), desc: L("验收模板（待测表，不是测量结果）。", "Acceptance template (to-be-measured table, not results)."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="ab"', L("预览", "Preview"), false, "openab") }) +
    zuRcSetRow({ name: L("外部响应探针", "External response probe"), desc: L("Windows WM_NULL；仅手动、有超时、可取消。", "Windows WM_NULL; manual only, with timeout and cancel."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="probe"', L("说明", "About"), false, "openprobe") }) +
    zuRcSetRow({ name: L("导入 lagfix 配置", "Import lagfix settings"), desc: L("需用户授权；仅导入白名单，不自动启用补丁。", "Requires consent; whitelist import only, patches never auto-enabled."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="migrate"', L("预览迁移", "Preview import"), false, "openmigrate") }) +
    zuRcSetRow({ name: L("还原宿主行为", "Restore host behavior"), desc: L("保留只读观测与既有性能治理。", "Keeps read-only observation and existing governance."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="restore"', L("还原", "Restore"), !master, "restore2") }) +
    "</div>";
  h += zuRcSetCap(L("重置与更新", "Reset & updates"));
  h += '<div class="zu-settings-card zu-rc-card">' +
    zuRcSetRow({ name: L("恢复默认设置", "Restore defaults"), desc: L("仅重置本插件新增配置，不动既有状态条配置。", "Resets only this plugin's new settings; existing status bar settings untouched."), ctrl: zuRcSetBtn("", 'data-zu-rc-act="resetall"', L("重置", "Reset"), false, "resetall") }) +
    zuRcSetRow({
      name: L("更新 / 反馈", "Updates / feedback"),
      desc: L("复用插件既有更新器与「插件更新」分区，不接入第二个更新器。", "Reuses the plugin's updater and its Plugin updates section; no second updater."),
      ctrl: '<span class="zu-rc-dim">' + L("由宿主插件管理", "Managed by the host plugin") + "</span>"
    }) + "</div>";
  return h;
}
/* ---------- 子页（分区内覆盖，返回触发前 Tab） ---------- */
function zuRcSetSubpageHtml(page, root) {
  var back = '<div class="zu-rc-actions">' + zuRcSetBtn("", 'data-zu-rc-act="back"', "‹ " + L("返回维护诊断", "Back to Maintenance"), false, "back") + "</div>";
  var h = '<div class="zu-rc-subpage" data-zu-rc-page="' + zuRcSetEsc(page) + '">';
  if (page === "report") {
    var body = "";
    try { body = (typeof zuRcReportHtml === "function") ? (zuRcReportHtml() || "") : ""; } catch (eR) { zuRcSetFail("report"); }
    h += "<h3>" + L("本地诊断报告", "Local diagnostics report") + "</h3><p>" + L("预览并导出脱敏文本；报告不包含会话正文、密钥、URL 或完整路径。", "Preview and export the redacted text; it never contains conversation text, secrets, URLs or full paths.") + "</p>" +
      '<pre class="zu-rc-report" data-zu-rc-report>' + (body || zuRcSetEsc(L("报告模块未就绪。", "Report module not ready."))) + "</pre>" +
      '<div class="zu-rc-actions">' + zuRcSetBtn("zu-rc-pri", 'data-zu-rc-act="copyreport"', L("复制报告", "Copy report"), false, "copyreport") +
      zuRcSetBtn("", 'data-zu-rc-act="dlreport"', L("下载 TXT", "Download TXT"), false, "dlreport") + '<span class="zu-rc-actstat" data-zu-rc-actstat></span></div>';
  } else if (page === "ab") {
    var ab = "";
    try { ab = (typeof zuRcAbTemplateHtml === "function") ? (zuRcAbTemplateHtml() || "") : ""; } catch (eA) { zuRcSetFail("ab"); }
    h += "<h3>" + L("A/B 对比 · 验收模板", "A/B comparison · acceptance template") + "</h3><p>" + L("下表为验收结构，不是测量结果；真实数据须在同设备、同宿主、同会话、同操作序列下采集。所有数值标注「参考值，未在本机验证」。", "The table is an acceptance structure, not measurements; real data needs the same device, host, session and operation sequence. Every number is marked 'reference, not verified locally'.") + "</p>" +
      (ab || '<div class="zu-rc-note">' + L("A/B 模板模块未就绪。", "A/B template module not ready.") + "</div>") +
      '<div class="zu-rc-note">' + L("实验收益与正确性门禁均需通过；未通过保持默认关闭。", "Experiments need both benefit and correctness gates to pass; otherwise they stay off.") + "</div>";
  } else if (page === "probe") {
    var isWin = false;
    try { isWin = typeof navigator !== "undefined" && /Win/i.test(String(navigator.platform || "")); } catch (eP) { }
    h += "<h3>" + L("Windows 外部响应探针", "Windows external response probe") + "</h3><p>" +
      L("参考上游 tools/lagfix-probe.py：用 WM_NULL 测窗口消息泵延迟，仅手动触发、有超时与取消；不注入、不读窗口内容。", "After the upstream tools/lagfix-probe.py: measures window message-pump latency with WM_NULL, manual only, with timeout and cancel; no injection, never reads window content.") + "</p>" +
      '<div class="zu-rc-note">' + (isWin
        ? L("本机平台：Windows — 该探针适用（仍需手动运行）。", "This platform: Windows — the probe applies (manual run required).")
        : L("本机平台：非 Windows — 不适用（该能力仅 Windows 提供）。", "This platform: not Windows — not applicable (Windows-only capability).")) + "</div>" +
      '<div class="zu-rc-actions">' + zuRcSetBtn("", 'data-zu-rc-act="runprobe"', L("运行探测（12 次 · 超时 1000ms）", "Run probe (12 samples · 1000ms timeout)"), zuRcSetProbeBusy, "runprobe") +
      zuRcSetBtn("", 'data-zu-rc-act="cancelprobe"' + (zuRcSetProbeBusy ? "" : ' style="display:none"'), L("取消探测", "Cancel probe"), false, "cancelprobe") +
      '<span class="zu-rc-actstat" data-zu-rc-probestat>' + zuRcSetEsc(zuRcSetProbeText || (isWin ? "" : L("仅 Windows 可用", "Windows only"))) + "</span></div>";   /* 重渲染沿用最近的状态文案（探测中 / 正在取消… / 结果） */
  } else if (page === "migrate") {
    var raw = null;
    try {
      var det2 = (typeof zuRcLagfixDetect === "function") ? zuRcLagfixDetect() : null;
      if (det2 && typeof det2 === "object") raw = (det2.settings && typeof det2.settings === "object") ? det2.settings : null;
    } catch (eM) { }
    if (!raw && zuRcSetMigrateMirror && typeof zuRcSetMigrateMirror === "object") raw = zuRcSetMigrateMirror;   /* 渲染端检测不到 → 主进程镜像（resmon-migrate-read，只读） */
    var tbl = "";
    if (raw && typeof zuRcMigratePreviewHtml === "function") {
      try { tbl = zuRcMigratePreviewHtml(raw) || ""; } catch (eT) { zuRcSetFail("migrate"); }
    }
    h += "<h3>" + L("迁移预览", "Import preview") + "</h3><p>" +
      L("需用户明确选择旧 lagfix 配置并确认；下表为映射预览，不读取实际文件。", "You must explicitly pick the old lagfix config and confirm; the table is a mapping preview and reads no real files.") + "</p>" +
      (raw
        ? (tbl || '<div class="zu-rc-note">' + L("映射表模块未就绪。", "Mapping module not ready.") + "</div>")
        : '<div class="zu-rc-note">' + L("未检测到外部 lagfix 配置；检测到后再来导入。", "No external lagfix settings detected; import again after detection.") + "</div>") +
      '<div class="zu-rc-note">' + L("不卸载外部插件，不自动开启任何宿主补丁；补丁与实验一律导入为关。", "The other plugin is never uninstalled and no host patch is auto-enabled; patches and experiments always import as off.") + "</div>" +
      (raw ? '<div class="zu-rc-actions">' + zuRcSetBtn("zu-rc-pri", 'data-zu-rc-act="applymigrate"', L("导入白名单配置", "Import whitelisted settings"), false, "applymigrate") + '<span class="zu-rc-actstat" data-zu-rc-actstat></span></div>' : "");
  } else if (page === "conflict") {
    var chtml = "";
    var cf = zuRcSetConflict();
    if (cf && typeof zuRcConflictHtml === "function") {
      try { chtml = zuRcConflictHtml(cf.signals || cf) || ""; } catch (eC) { zuRcSetFail("conflict"); }
    }
    /* §F 第 4 步：全部信号均为方法包装类且注册表提供出口时，给「已卸载外部插件后重建基线」按钮（带确认） */
    var rb = zuRcSetRebaselineOk(cf)
      ? '<div class="zu-rc-actions">' + zuRcSetBtn("zu-rc-pri", 'data-zu-rc-act="rebaseline"', L("我已卸载外部插件，重新建立基线", "I uninstalled the other plugin — rebuild the baseline"), false, "rebaseline") + '<span class="zu-rc-actstat" data-zu-rc-actstat></span></div>'
      : "";
    h += "<h3>" + L("外部冲突详情", "External conflict details") + "</h3><p>" +
      L("检测到外部 zcode-lagfix 时，本插件新增宿主补丁暂停（fail-closed）；只读资源监控与观测照常，外部插件不被修改。", "While an external zcode-lagfix is detected, this plugin's new host patches pause (fail-closed); read-only monitoring and observation continue, and the other plugin is never modified.") + "</p>" +
      (chtml || '<div class="zu-rc-note">' + L("当前未持有冲突信号明细。", "No conflict signal details available right now.") + "</div>") + rb;
  } else {
    return "";
  }
  return h + back + "</div>";
}
/* ---------- 分区 HTML ---------- */
function zuRcSetInner(c, page) {
  var tab = zuRcSetTabGet();
  var h = "<style>" +
    '.zu-rc{min-width:0}' +
    '.zu-rc .zu-rc-tabs{display:flex;gap:6px;overflow-x:auto;padding:2px 0 10px;scrollbar-width:thin}' +
    '.zu-rc .zu-rc-tab{flex:0 0 auto;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:8px;padding:5px 11px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));background:transparent;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-rc .zu-rc-tab.zu-rc-on{color:var(--zu-ui-c-text,var(--color-foreground,#fff));border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(87,199,255,.12)))}' +
    '.zu-rc .zu-rc-cap{font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:calc(var(--ui-font-size,14px) - 1px);margin:12px 0 6px}' +
    '.zu-rc .zu-rc-note{padding:8px 2px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}' +
    '.zu-rc .zu-rc-card{margin:0 0 10px;padding:0 12px 6px}' +
    '.zu-rc .zu-rc-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));min-width:0}' +
    '.zu-rc .zu-rc-row:last-child{border-bottom:0}' +
    '.zu-rc .zu-rc-rmain{min-width:0;flex:1 1 auto}' +
    '.zu-rc .zu-rc-rhead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}' +
    '.zu-rc .zu-rc-rname{font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#fff))}' +
    '.zu-rc .zu-rc-rdesc{font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));margin-top:2px}' +
    '.zu-rc .zu-rc-rctl{flex:0 0 auto;display:flex;align-items:center;gap:8px}' +
    '.zu-rc .zu-rc-row.zu-rc-off .zu-rc-rname,.zu-rc .zu-rc-row.zu-rc-off .zu-rc-rdesc{opacity:.55}' +
    '.zu-rc .zu-rc-rstate{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap}' +
    '.zu-rc .zu-rc-roff{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b));white-space:nowrap}' +
    '.zu-rc .zu-rc-help{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:5px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}' +
    '.zu-rc .zu-rc-help svg{width:13px;height:13px}' +
    '.zu-rc .zu-rc-helpbody{margin:-4px 0 10px;padding:8px 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.55;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#b8b8b8))}' +
    '.zu-rc .zu-rc-sel{height:28px;padding:0 6px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);max-width:220px}' +
    '.zu-rc .zu-rc-num{width:56px;height:28px;padding:0 7px;box-sizing:border-box;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#fff));font-family:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);font-variant-numeric:tabular-nums;text-align:right}' +
    '.zu-rc .zu-rc-num.zu-rc-bad{border-color:#f85149}' +
    '.zu-rc .zu-rc-numwrap{display:inline-flex;align-items:center;gap:5px}' +
    '.zu-rc .zu-rc-unit{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}' +
    '.zu-rc .zu-rc-therr{color:#f85149;font-size:calc(var(--ui-font-size,14px) - 2px);grid-column:1/-1;padding-top:4px}' +
    '.zu-rc .zu-rc-btn{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;padding:5px 10px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:transparent;white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-rc .zu-rc-btn:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}' +
    '.zu-rc .zu-rc-btn:disabled{opacity:.4;cursor:default}' +
    '.zu-rc .zu-rc-btn.zu-rc-pri{background:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));color:var(--zu-ui-c-bg,var(--color-background,#13161e))}' +
    '.zu-rc .zu-rc-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 2px}' +
    '.zu-rc .zu-rc-actstat{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}' +
    '.zu-rc .zu-rc-skins{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;padding:0 0 6px}' +
    '.zu-rc .zu-rc-skin{display:flex;flex-direction:column;gap:7px;align-items:stretch;text-align:left;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:10px;padding:10px;background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,#fff));min-width:0}' +
    '.zu-rc .zu-rc-skin.zu-rc-on{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}' +
    '.zu-rc .zu-rc-skin:disabled{opacity:.45;cursor:default}' +
    '.zu-rc .zu-rc-skin-head{display:flex;align-items:center;gap:6px;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
    '.zu-rc .zu-rc-radio{width:11px;height:11px;border:1px solid var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));border-radius:50%;flex:0 0 auto}' +
    '.zu-rc .zu-rc-skin.zu-rc-on .zu-rc-radio{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));background:radial-gradient(circle,var(--zu-ui-c-accent,var(--color-brand,#57c7ff)) 0 3px,transparent 3.5px)}' +
    '.zu-rc .zu-rc-spv{display:flex;align-items:center;gap:6px;flex-wrap:wrap;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:7px;padding:6px 8px;font-variant-numeric:tabular-nums;font-size:calc(var(--ui-font-size,14px) - 2px);min-height:26px;box-sizing:border-box}' +
    '.zu-rc .zu-rc-spv-it{display:inline-flex;align-items:center;gap:3px;min-width:0}' +
    '.zu-rc .zu-rc-stack{display:inline-flex;flex-direction:column;line-height:1.15}' +
    '.zu-rc .zu-rc-green{color:#3fb950}.zu-rc .zu-rc-blue{color:#58a6ff}.zu-rc .zu-rc-yellow{color:#d29922}.zu-rc .zu-rc-dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b))}' +
    '.zu-rc .zu-rc-skin-desc{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b))}' +
    '.zu-rc .zu-rc-mico{display:inline-flex;width:14px;height:14px}.zu-rc .zu-rc-mico svg{width:14px;height:14px}' +
    '.zu-rc .zu-rc-mtools{display:flex;align-items:center;gap:8px;justify-content:flex-end;padding:0 2px 6px;flex-wrap:wrap}' +
    '.zu-rc .zu-rc-mtools .zu-rc-dim{margin-right:auto}' +
    '.zu-rc .zu-rc-mlist{padding-bottom:10px}' +
    '.zu-rc .zu-rc-mrow{display:grid;grid-template-columns:12px minmax(0,1fr) auto auto auto auto;column-gap:8px;align-items:center;min-height:40px;padding:5px 6px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;margin:5px 0 0;min-width:0;background:var(--zu-ui-c-surface,var(--color-card,transparent))}' +
    '.zu-rc .zu-rc-mrow.zu-rc-drag-over{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}' +
    '.zu-rc .zu-rc-grip{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b));cursor:grab}' +
    '.zu-rc .zu-rc-mname{display:flex;align-items:center;gap:6px;min-width:0;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#fff))}' +
    '.zu-rc .zu-rc-mname>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.zu-rc .zu-rc-mhint{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b));white-space:nowrap}' +
    '.zu-rc .zu-rc-mshow-w{display:inline-flex;align-items:center}' +
    '.zu-rc .zu-rc-mshift{display:inline-flex;gap:4px}' +
    '.zu-rc .zu-rc-mbtn{padding:3px 7px;min-width:26px}' +
    '.zu-rc .zu-rc-mkey{display:flex;align-items:center;gap:8px;padding:8px 2px;flex-wrap:wrap}' +
    '.zu-rc .zu-rc-ths{display:grid;grid-template-columns:minmax(0,1.2fr) 86px 86px;column-gap:10px;row-gap:6px;align-items:center;padding:6px 0 0}' +
    '.zu-rc .zu-rc-thh{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))}' +
    '.zu-rc .zu-rc-thl{font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#fff));min-width:0}' +
    '.zu-rc .zu-rc-exp{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));border-radius:5px;padding:0 5px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap}' +
    '.zu-rc .zu-rc-presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;padding:0 0 6px}' +
    '.zu-rc .zu-rc-preset{display:flex;flex-direction:column;gap:4px;text-align:left;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.12)));border-radius:10px;padding:10px;background:transparent;color:var(--zu-ui-c-text,var(--color-foreground,#fff));min-width:0}' +
    '.zu-rc .zu-rc-preset.zu-rc-on{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}' +
    '.zu-rc .zu-rc-preset:disabled{opacity:.5;cursor:default}' +
    '.zu-rc .zu-rc-preset-head{display:flex;align-items:center;justify-content:space-between;gap:6px}' +
    '.zu-rc .zu-rc-preset-desc{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b))}' +
    '.zu-rc .zu-rc-warnbanner{display:flex;align-items:center;gap:8px;border:1px solid rgba(210,153,34,.45);border-radius:9px;padding:8px 10px;margin:0 0 10px;color:#d29922;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5}' +
    '.zu-rc .zu-rc-warnbanner svg{width:15px;height:15px;flex:0 0 auto}' +
    '.zu-rc .zu-rc-caprow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));min-width:0}' +
    '.zu-rc .zu-rc-caprow:last-child{border-bottom:0}' +
    '.zu-rc .zu-rc-capname{display:flex;flex-direction:column;min-width:0;font-size:calc(var(--ui-font-size,14px) - 1px);color:var(--zu-ui-c-text,var(--color-foreground,#fff))}' +
    '.zu-rc .zu-rc-capdesc{font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b))}' +
    '.zu-rc .zu-rc-capreason{margin-left:6px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8b8b8b))}' +
    '.zu-rc .zu-rc-pill{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.16)));border-radius:6px;padding:1px 7px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap}' +
    '.zu-rc .zu-rc-report{max-height:300px;overflow:auto;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:9px;padding:10px;font-family:var(--font-mono,ui-monospace,monospace);font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)))}' +
    '.zu-rc .zu-rc-subpage h3{margin:4px 0 4px;font-size:calc(var(--ui-font-size,14px) + 2px)}' +
    '.zu-rc .zu-rc-subpage p{margin:0 0 10px;font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.6;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#b8b8b8))}' +
    '.zu-rc .zu-rc-subtable{width:100%;border-collapse:collapse;font-size:calc(var(--ui-font-size,14px) - 2px);margin:4px 0 10px}' +
    '.zu-rc .zu-rc-subtable th,.zu-rc .zu-rc-subtable td{border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.08)));padding:6px 8px;text-align:left;vertical-align:top}' +
    '@media (max-width:620px){.zu-rc .zu-rc-row{flex-wrap:wrap}.zu-rc .zu-rc-rctl{flex:1 1 100%;justify-content:flex-end}.zu-rc .zu-rc-mrow{grid-template-columns:12px minmax(0,1fr) auto auto auto}.zu-rc .zu-rc-mhint{display:none}}' +
    "</style>";
  /* 子 Tab 条（窄屏横向滑动，主内容不横滚） */
  h += '<div class="zu-rc-tabs" role="tablist" aria-label="' + zuRcSetEsc(L("资源与性能分类", "Resource & performance categories")) + '">';
  for (var i = 0; i < ZU_RC_TABS.length; i++) {
    var t = ZU_RC_TABS[i];
    h += '<button type="button" class="zu-rc-tab' + (t[0] === tab ? " zu-rc-on" : "") + '" role="tab" aria-selected="' + (t[0] === tab ? "true" : "false") + '" data-zu-rc-tab="' + t[0] + '" data-zu-rc-sub="' + t[0] + '" data-zu-rc-fid="tab:' + t[0] + '">' + L(t[1], t[2]) + "</button>";
  }
  h += "</div>";
  h += '<div class="zu-rc-body" data-zu-rc-body>' + (page ? zuRcSetSubpageHtml(page, null) : zuRcSetTabHtml(tab, c)) + "</div>";
  return h;
}
/* 分区根：buildPanel 经门面 zuRcSettingsHtml() → zuRcSetHtml() 拼进 <section data-sec="resmon">；
 * <style> 挂根内，随根替换去旧挂新不累积。 */
function zuRcSetHtml() {
  if (typeof window !== "undefined" && window.__zusageMobileMode) return "";
  if (typeof ZU_RC_METRICS === "undefined" || typeof zuRcSetCfg !== "function") {
    return '<div class="zu-rc" data-zu-rc-root><div class="zu-rc-note">资源与性能中心配置模块未加载（缺少 05-resmon-registry 分片）。</div></div>';
  }
  return '<div class="zu-rc" data-zu-rc-root>' + zuRcSetInner(zuRcSetCfgSafe(), "") + "</div>";
}
function zuRcSetTabHtml(tab, c) {
  if (tab === "display") return zuRcSetDisplayHtml(c);
  if (tab === "resources") return zuRcSetResourcesHtml(c);
  if (tab === "observe") return zuRcSetObserveHtml(c);
  if (tab === "optimize") return zuRcSetOptimizeHtml(c);
  if (tab === "maintenance") return zuRcSetMaintHtml(c);
  return "";
}
/* 子页状态存根元素属性（多面板各自独立；重建后自然关闭） */
function zuRcSetPageOf(root) {
  try { return (root && root.__zuRcPage) || ""; } catch (e) { return ""; }
}
function zuRcSetSetPage(root, page) {
  try { root.__zuRcPage = page || ""; } catch (e) { }
}
/* 原位重渲染：整根替换 root.innerHTML（<style> 在根内，随替换去旧挂新不累积）；
 * 保留分区滚动与焦点（按 data-zu-rc-fid 归位）；无 DOM 沙箱静默跳过（配置已写入，
 * 下次 buildPanel/syncPanel 生效）。 */
function zuRcSetRerender(el) {
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  if (!root || typeof root.innerHTML !== "string" || typeof root.querySelector !== "function") return false;
  var sec = root.closest ? root.closest(ZU_RC_SECTION_SEL) : null;
  var body = sec && sec.parentElement;
  var scroll = 0;
  try { scroll = body ? body.scrollTop : 0; } catch (eS) { }
  var fid = "";
  try {
    var af = (typeof document !== "undefined" && document.activeElement) || null;
    if (af && root.contains(af)) fid = af.getAttribute("data-zu-rc-fid") || "";
  } catch (eF) { }
  var inner = zuRcSetInner(zuRcSetCfgSafe(), zuRcSetPageOf(root));
  if (!inner) return false;
  try { root.innerHTML = inner; } catch (eH) { zuRcSetFail("rerender"); return false; }
  try { root.__zuRcSig = zuRcSetTabGet() + "|" + zuRcSetPageOf(root); } catch (eSig) { }   /* 渲染签名：zuRcSetOpenSub 的幂等判据 */
  try {
    if (body && body.scrollTo) body.scrollTop = scroll;
    if (fid) {
      var tgt = root.querySelector('[data-zu-rc-fid="' + String(fid).replace(/"/g, "") + '"]');
      if (tgt && tgt.focus) tgt.focus();
    }
  } catch (eR2) { }
  return true;
}
/* ---------- 配置写入统一出口 ---------- */
function zuRcSetApply(patch) {
  if (typeof zuRcSetCfg !== "function") return { ok: false, errors: [{ key: "", msg: "registry missing" }] };
  try { var r = zuRcSetCfg(patch); return (r && typeof r === "object") ? r : { ok: false, errors: [] }; } catch (e) { zuRcSetFail("apply"); return { ok: false, errors: [{ key: "", msg: String((e && e.message) || e) }] }; }
}
function zuRcSetShallowCopy(o) {
  var out = {};
  if (o && typeof o === "object") for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
  return out;
}
/* 行内红字（.zu-rc-bad 红边 + [data-zu-rc-therr] 红字），范式同 06 sysThresholdIssues/.zu-syscfg-therr */
function zuRcSetErrBox(el) {
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  if (root && root.querySelector) { try { return root.querySelector("[data-zu-rc-therr]"); } catch (eQ) { return null; } }
  return null;
}
function zuRcSetShowThErr(el, errors) {
  var box = zuRcSetErrBox(el), msgs = [];
  for (var i = 0; i < (errors || []).length; i++) {
    var m = errors[i] && errors[i].msg;
    if (m) msgs.push(String(m));
  }
  if (!msgs.length) msgs.push(L("阈值关系无效，已保留原生效值", "Invalid threshold relation; the previous value was kept"));
  if (box) { try { box.textContent = msgs.join(L("；", "; ")); box.hidden = false; } catch (eT) { } }
}
function zuRcSetClearThErr(el) {
  var box = zuRcSetErrBox(el);
  if (box) { try { box.hidden = true; box.textContent = ""; } catch (eT) { } }
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  if (root && root.querySelectorAll) {
    var bads = root.querySelectorAll(".zu-rc-num.zu-rc-bad");
    for (var i = 0; i < bads.length; i++) bads[i].classList.remove("zu-rc-bad");
  }
}
/* 数字输入统一流：清空/乱码不写不回填；成功回填 clamp 后实际生效值；拒绝回退原生效值+红字 */
function zuRcSetNumApply(el, buildPatch, readBack) {
  var raw = el.value;
  var n = Math.floor(Number(raw));
  if (raw === "" || !isFinite(n)) return false;
  var before = zuRcSetCfgSafe();
  var res = zuRcSetApply(buildPatch(n));
  if (res && res.ok) {
    el.classList.remove("zu-rc-bad");
    var now = readBack(zuRcSetCfgSafe());
    if (now !== null && now !== undefined) { try { el.value = String(now); } catch (eV) { } }
    zuRcSetClearThErr(el);
  } else {
    var old = readBack(before);
    if (old !== null && old !== undefined) { try { el.value = String(old); } catch (eV2) { } }
    el.classList.add("zu-rc-bad");
    zuRcSetShowThErr(el, res && res.errors);
  }
  return true;
}
function zuRcSetIntSec(key) { return Math.round(((zuRcSetCfgSafe()[key]) || 0) / 1000); }
/* ---------- change 委托（09 分片 .zu-rc 门控后调用；返回是否已处理） ---------- */
function zuRcSetChange(el) {
  if (!el || !el.classList || (typeof window !== "undefined" && window.__zusageMobileMode)) return false;
  if (el.classList.contains("zu-rc-master")) { zuRcSetMasterApply(el); return true; }
  if (el.classList.contains("zu-rc-movesel")) return true;   /* 键排选择器仅承载当前项，不落配置 */
  if (el.classList.contains("zu-rc-fmt")) { zuRcSetApply({ format: ["auto", "full", "compact", "minimal"].indexOf(el.value) >= 0 ? el.value : "auto" }); zuRcSetRerender(el); return true; }
  if (el.classList.contains("zu-rc-active")) { zuRcSetApply({ activeScope: el.value }); zuRcSetRerender(el); return true; }
  if (el.classList.contains("zu-rc-pair")) {
    var pr = String(el.value || "").split(",");
    if (pr.length === 2 && pr[0] && pr[1] && pr[0] !== pr[1]) zuRcSetApply({ compareScopes: pr });
    zuRcSetRerender(el);   /* 非法配对不改配置，回填恢复 */
    return true;
  }
  if (el.classList.contains("zu-rc-collect")) { var cs = parseInt(el.value, 10); zuRcSetApply({ collectSec: [1, 3, 5, 10, 30].indexOf(cs) >= 0 ? cs : 5 }); zuRcSetRerender(el); return true; }
  if (el.classList.contains("zu-rc-budget")) { var mb = parseInt(el.value, 10); zuRcSetApply({ diagnostics: { logBudgetMB: [20, 50, 100, 200].indexOf(mb) >= 0 ? mb : 50 } }); zuRcSetLogConfig(); return true; }
  if (el.classList.contains("zu-rc-mprio")) {
    var row = el.closest ? el.closest(".zu-rc-mrow") : null;
    var mid = row && row.getAttribute ? row.getAttribute("data-zu-rc-mid") : "";
    if (mid && ["high", "normal", "low"].indexOf(el.value) >= 0) { var p = {}; p[mid] = el.value; zuRcSetApply({ metricPriority: p }); }
    return true;
  }
  if (el.classList.contains("zu-rc-scope")) { zuRcSetScopeToggle(el); return true; }
  if (el.classList.contains("zu-rc-b") || el.classList.contains("zu-rc-observe")) {
    var bk = el.getAttribute("data-zu-rc-key");
    if (bk && ["autoCollapse", "alertPriority", "projectVol", "systemVol", "history", "warnColors", "observe"].indexOf(bk) >= 0) {
      var bp = {}; bp[bk] = !!el.checked;
      zuRcSetApply(bp);
      if (bk === "observe") zuRcSetRerender(el);   /* 观测开关联动依赖行禁用态 */
    }
    return true;
  }
  if (el.classList.contains("zu-rc-dlog")) { zuRcSetApply({ diagnostics: { log: !!el.checked } }); zuRcSetLogConfig(); zuRcSetRerender(el); return true; }
  if (el.classList.contains("zu-rc-mshow")) {
    var mid2 = el.getAttribute("data-zu-rc-mid");
    if (mid2) {
      var mm = {}; mm[mid2] = !!el.checked;
      if (mid2 === "memory") mm.mem = !!el.checked;
      if (mid2 === "storage") mm.disk = !!el.checked;
      zuRcSetApply({ metrics: mm });
      zuRcSetRerender(el);   /* 标题 n/11 计数跟随 */
    }
    return true;
  }
  if (el.classList.contains("zu-rc-obs")) {
    var ok2 = el.getAttribute("data-zu-rc-obs");
    if (ok2) { var ob = {}; ob[ok2] = !!el.checked; zuRcSetApply({ observations: ob }); }
    return true;
  }
  if (el.classList.contains("zu-rc-patch")) { zuRcSetPatchToggle(el); zuRcSetRerender(el); return true; }
  if (el.classList.contains("zu-rc-int")) {
    var ik = el.getAttribute("data-zu-rc-int");
    if (!ik) return true;
    zuRcSetNumApply(el, function (n) { var p = {}; p[ik] = n * 1000; return p; }, function (c) { return Math.round((c[ik] || 0) / 1000); });   /* 秒 → 毫秒 */
    return true;
  }
  if (el.classList.contains("zu-rc-th")) {
    var tk = el.getAttribute("data-zu-rc-th");
    if (!tk) return true;
    zuRcSetNumApply(el, function (n) { var p = {}; p[tk] = n; return { thresholds: p }; }, function (c) { return c.thresholds ? c.thresholds[tk] : undefined; });
    return true;
  }
  if (el.classList.contains("zu-rc-num")) {
    var nk = el.getAttribute("data-zu-rc-num");
    if (nk === "throttleMs") zuRcSetNumApply(el, function (n) { return { throttleMs: n }; }, function (c) { return c.throttleMs; });
    else if (nk === "retentionDays") { zuRcSetNumApply(el, function (n) { return { diagnostics: { retentionDays: n } }; }, function (c) { return c.diagnostics ? c.diagnostics.retentionDays : undefined; }); zuRcSetLogConfig(); }
    return true;
  }
  return false;
}
function zuRcSetMasterApply(el) {
  /* 写 cfg.enabled（持久化 + 重发订阅 + 通知 store）；不碰 state.show.sysmon——那是状态条「系统状态」格自己的开关 */
  var on = !!(el && el.checked);
  var res = zuRcSetApply({ enabled: on });
  if (!(res && res.ok)) { try { el.checked = !on; } catch (eC) { } zuRcSetFail("master"); return; }
  if (typeof sysmonWantRecalc === "function") { try { sysmonWantRecalc(true); } catch (eW) { } }
  zuRcSetLogConfig();   /* 总开关关闭即停转发/关主进程日志；重开按当前配置恢复 */
  zuRcSetRerender(el);
}
function zuRcSetScopeToggle(el) {
  var id = el.getAttribute("data-zu-rc-scope");
  var c = zuRcSetCfgSafe();
  var scopes = (c.enabledScopes || []).slice();
  var i = scopes.indexOf(id);
  if (el.checked && i < 0) scopes.push(id);
  if (!el.checked && i >= 0) scopes.splice(i, 1);
  if (!scopes.length) { try { el.checked = true; } catch (eC) { } return; }   /* 至少保留一范围 */
  var patch = { enabledScopes: scopes };
  if (scopes.indexOf(c.activeScope) < 0) patch.activeScope = scopes[0];
  var pair = [], cs = c.compareScopes || [];
  for (var k = 0; k < cs.length; k++) if (scopes.indexOf(cs[k]) >= 0 && pair.indexOf(cs[k]) < 0) pair.push(cs[k]);
  for (var k2 = 0; k2 < scopes.length && pair.length < 2; k2++) if (pair.indexOf(scopes[k2]) < 0) pair.push(scopes[k2]);
  patch.compareScopes = pair.slice(0, 2);
  zuRcSetApply(patch);
  zuRcSetRerender(el);
}
function zuRcSetPatchToggle(el) {
  var id = el.getAttribute("data-zu-rc-patch");
  if (!id) return;
  var c = zuRcSetCfgSafe();
  var next = {};
  for (var i = 0; i < ZU_RC_PATCHES.length; i++) next[ZU_RC_PATCHES[i][0]] = zuRcSetOn((c.patches || {})[ZU_RC_PATCHES[i][0]]);
  next[id] = !!el.checked;
  /* 单项补丁变更即进入自定义并同步快照（demo setVal patch.* 同语义） */
  zuRcSetApply({ protectionMode: "custom", patches: zuRcSetShallowCopy(next), customPatchSnapshot: zuRcSetShallowCopy(next) });
}
function zuRcSetModeApply(mode) {
  var c = zuRcSetCfgSafe();
  if (mode === "observe") {
    var off = {};
    for (var i = 0; i < ZU_RC_PATCHES.length; i++) off[ZU_RC_PATCHES[i][0]] = false;
    zuRcSetApply({ protectionMode: "observe", patches: off, customPatchSnapshot: (c.customPatchSnapshot && typeof c.customPatchSnapshot === "object") ? c.customPatchSnapshot : zuRcSetShallowCopy(c.patches || {}) });
  } else if (mode === "custom") {
    var snap = (c.customPatchSnapshot && typeof c.customPatchSnapshot === "object") ? c.customPatchSnapshot : {};
    zuRcSetApply({ protectionMode: "custom", patches: zuRcSetShallowCopy(snap) });
  } else if (mode === "balanced") {
    /* v505：当前 ZCode 版本有已验收常规项才可选；配置注册表切 balanced 时取 zuPatchBalancedSet()。
       到达这里但当前宿主未验收（卡片已禁用；或宿主升级后旧页面残留的点击）→ 忽略，不写配置 */
    if (!zuRcSetBalancedAvailable()) return;
    zuRcSetApply({ protectionMode: "balanced" });
  }
}
function zuRcSetMove(id, delta, el) {
  var c = zuRcSetCfgSafe();
  var order = (c.metricOrder || []).slice();
  var i = order.indexOf(id);
  if (i < 0) return;
  var j = i + delta;
  if (j < 0 || j >= order.length) return;   /* 首/尾不动（demo move 边界同款） */
  order.splice(i, 1);
  order.splice(j, 0, id);
  zuRcSetApply({ metricOrder: order });
  zuRcSetRerender(el);
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  if (root && root.querySelector) {
    var sel = root.querySelector(".zu-rc-movesel");
    if (sel) { try { sel.value = id; } catch (eS) { } }   /* 移动后 select 保持当前项（demo 同款） */
  }
}
/* ---------- 动作（click 委托） ---------- */
function zuRcSetConfirmWrap(title, desc, okText, onOk) {
  if (typeof zuConfirm !== "function") { onOk(); return; }   /* 沙箱降级：直接执行（测试桩同签名） */
  zuConfirm(title, desc, okText, onOk);
}
function zuRcSetActStat(el, text) {
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  if (!root || !root.querySelector) return;
  var box = root.querySelector("[data-zu-rc-actstat]");
  if (box) { try { box.textContent = text || ""; } catch (eS) { } }
}
function zuRcSetAllMetrics() {
  var m = {};
  var order = zuRcSetCfgSafe().metricOrder || [];
  for (var i = 0; i < order.length; i++) {
    m[order[i]] = true;
    if (order[i] === "memory") m.mem = true;
    if (order[i] === "storage") m.disk = true;
  }
  return zuRcSetApply({ metrics: m });
}
function zuRcSetResetMetrics() {
  var d = (typeof zuRcDefaultCfg === "function") ? zuRcDefaultCfg() : null;
  if (!d) return { ok: false, errors: [] };
  return zuRcSetApply({ metrics: zuRcSetShallowCopy(d.metrics), metricPriority: zuRcSetShallowCopy(d.metricPriority || {}), metricOrder: (d.metricOrder || []).slice() });
}
function zuRcSetRestoreAll(el) {
  zuRcSetConfirmWrap(
    L("还原新增宿主补丁", "Restore new host patches"),
    L("将关闭全部新增宿主补丁并回到「仅观测」；只读观测、资源监控与既有性能治理保留。", "Turns off every new host patch and returns to Observe-only; read-only observation, monitoring and existing governance are kept."),
    L("还原", "Restore"),
    function () {
      var off = {};
      for (var i = 0; i < ZU_RC_PATCHES.length; i++) off[ZU_RC_PATCHES[i][0]] = false;
      var res = zuRcSetApply({ protectionMode: "observe", patches: zuRcSetShallowCopy(off), customPatchSnapshot: zuRcSetShallowCopy(off) });
      if (typeof zuPatchRestoreAll === "function") { try { zuPatchRestoreAll("settings-restore"); } catch (eR) { zuRcSetFail("restoreAll"); } }
      zuRcSetRerender(el);
      zuRcSetActStat(el, (res && res.ok) ? L("已还原新增宿主补丁；只读观测与既有性能治理保留", "New host patches restored; read-only observation and existing governance kept") : L("还原失败，请重试", "Restore failed; try again"));
    });
}
/* 「恢复默认设置」的重置补丁：只把资源中心自己的 V2 配置写回默认。总开关与状态条「系统状态」格共用的 V1 键
 * （00 分片 normalizeSysmonCfg 归一的那一组，含 metrics 的 CPU / 内存 / 存储三个显示开关）沿用当前生效值——
 * 2026-11-30 之前把整份默认对象原样写入：重置一次就把总开关关掉、把状态条那一格的间隔与阈值一并打回默认，
 * 与设置行文案相反。 */
function zuRcSetResetPatch() {
  var cur = zuRcSetCfgSafe(), d = (typeof zuRcDefaultCfg === "function") ? zuRcDefaultCfg() : null;
  if (!d || !cur) return null;
  d.enabled = cur.enabled === true;
  if (typeof normalizeSysmonCfg !== "function") return d;
  var v1 = normalizeSysmonCfg(cur), k;
  for (k in v1) {
    if (!Object.prototype.hasOwnProperty.call(v1, k)) continue;
    if (k === "metrics") { d.metrics.cpu = v1.metrics.cpu; d.metrics.memory = d.metrics.mem = v1.metrics.mem; d.metrics.storage = d.metrics.disk = v1.metrics.disk; }
    else if (k === "thresholds") Object.assign(d.thresholds, v1.thresholds);
    else d[k] = v1[k];
  }
  return d;
}
function zuRcSetResetAll(el) {
  zuRcSetConfirmWrap(
    L("恢复默认设置", "Restore defaults"),
    L("仅重置资源与性能中心的新增配置（皮肤、阈值、观测与补丁开关等），不动既有状态条显示配置与主开关。", "Resets only the resource center's own settings (skin, thresholds, observation, patches…); existing status bar display settings and the master switch are untouched."),
    L("重置", "Reset"),
    function () {
      var p = zuRcSetResetPatch();
      if (!p) { zuRcSetActStat(el, L("恢复失败：默认配置不可用", "Reset failed: defaults unavailable")); return; }
      var res = zuRcSetApply(p);
      zuRcSetRerender(el);
      zuRcSetActStat(el, (res && res.ok) ? L("已恢复默认设置", "Defaults restored") : L("恢复失败，请重试", "Reset failed; try again"));
    });
}
function zuRcSetMigrateRaw() {
  try {
    var det = (typeof zuRcLagfixDetect === "function") ? zuRcLagfixDetect() : null;
    if (det && typeof det === "object" && det.settings && typeof det.settings === "object") return det.settings;
  } catch (e) { zuRcSetFail("migrateRaw"); }
  return (zuRcSetMigrateMirror && typeof zuRcSetMigrateMirror === "object") ? zuRcSetMigrateMirror : null;
}
/* ---------- 主进程白名单动作接线（inject-main 冷文件已实现；渲染端只消费） ---------- */
/* 千分位（注册表缺席时兜底；设置分片测试沙箱只桩部分注册表符号） */
function zuRcSetFmtInt(n) {
  if (typeof zuRcFmtInt === "function") { try { return zuRcFmtInt(n); } catch (e) { } }
  return (n === null || n === undefined || !isFinite(n)) ? "—" : String(Math.round(n));
}
function zuRcSetLogWant() {
  var c = zuRcSetCfgSafe(), dg = c.diagnostics || {};
  return !!(zuRcSetMaster() && zuRcSetOn(dg.log));
}
/* 启停持久诊断日志：写配置走 zuRcSetCfg（diagnostics.log 已在 change 路径落），主进程侧经
 * resmon-log-config 同步开关/预算/保留；关闭、总开关关、stale、dispose 停转发并清定时器。 */
/* 统一门控：远控页或本端未支持 systemStatus 时不发 resmon-* 主进程请求，避免先起兜底定时器干等超时。 */
function zuRcSetBlocked() {
  return (typeof window !== "undefined" && !!window.__zusageMobileMode) ||
    (typeof supportsFeature === "function" && !supportsFeature("systemStatus"));
}
function zuRcSetLogConfig() {
  var c = zuRcSetCfgSafe(), dg = c.diagnostics || {};
  var on = zuRcSetLogWant();
  if (typeof pluginRequest !== "function" || zuRcSetBlocked()) { if (!on) zuRcSetLogStop(); return; }
  try {
    pluginRequest("resmon-log-config", {
      enabled: !!on,
      budgetMB: [20, 50, 100, 200].indexOf(Number(dg.logBudgetMB)) >= 0 ? Number(dg.logBudgetMB) : 50,
      retentionDays: Math.min(30, Math.max(1, Math.round(Number(dg.retentionDays) || 14)))
    }, function (res) {
      if (typeof stale === "function" && stale()) { zuRcSetLogStop(); return; }
      if (!(res && res.ok === true)) zuRcSetLogStop();   /* 主进程拒绝：不转发，状态行如实显示 */
    });
  } catch (eL) { zuRcSetLogStop(); }
  if (on) {
    /* 从当前时刻起只转发新事件（不重放开启前的历史）；补丁状态基线一并重建 */
    zuRcLogCursor = Date.now();
    var st0 = (typeof zuPatchStatus === "function") ? zuPatchStatus() || [] : [];
    var sig0 = [];
    for (var i = 0; i < st0.length; i++) sig0.push(String(st0[i] && st0[i].patchId || "?") + "=" + String(st0[i] && st0[i].appliedState || "?"));
    zuRcLogPatchSig = sig0.join("|");
    zuRcSetLogArm();
  } else zuRcSetLogStop();
}
/* 有界脱敏行：只留可打印 ASCII、截 200（主进程行上限 512、控制字符/URL/凭据兜底丢弃） */
function zuRcSetLogLine(s) {
  return String(s == null ? "" : s).replace(/[^\x20-\x7e]/g, " ").trim().slice(0, 200);
}
function zuRcSetLogClock(t) {
  var d = new Date(t), p2 = function (n) { return (n < 10 ? "0" : "") + n; };
  return p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
}
var ZU_RC_LOG_BATCH_MAX = 50;   /* 与主进程 RESMON_LOG_MAX_LINES 对齐（2026-12-04 起；此前 20 行/拍在持续事件流下贴上限被截断） */
/* 归因短标识守卫：任务名来自固定插桩名单（枚举）、函数名取自 LoAF 明细；正则不合规一律省略，绝不写自由文本 */
function zuRcSetLogIdent(s) {
  return typeof s === "string" && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(s) ? s : null;
}
/* 采集一批（≤50 行）：来源限于 store 性能事件时间线（时间/种类/数值/质量码 + 归因短标识）与补丁状态变化；
 * 归因只取 task 事件 ctx.name（固定插桩名单枚举）与 laf 事件的 style/scripts（明细级长帧另带 fn/type，
 * 由观测分片在 ≥100ms 时写入事件 ctx）；不含路径 / URL / 标题 / 正文 / 按键。 */
function zuRcSetLogCollect() {
  var lines = [];
  try {
    var evs = (typeof zuRcStoreEvents === "function") ? zuRcStoreEvents() : [], i;
    for (i = 0; i < evs.length && lines.length < ZU_RC_LOG_BATCH_MAX; i++) {
      var e = evs[i];
      if (!e || typeof e.t !== "number" || e.t <= zuRcLogCursor) continue;
      var v = e.v && typeof e.v === "object" ? e.v : {};
      var c = e.ctx && typeof e.ctx === "object" ? e.ctx : {};
      var ms = typeof v.ms === "number" ? Math.round(v.ms) : -1;
      var extra = "";
      if (e.k === "task") {
        var nm = zuRcSetLogIdent(c.name);
        if (nm) extra += " name=" + nm;
      } else if (e.k === "laf") {
        if (typeof v.styleMs === "number" && isFinite(v.styleMs)) extra += " style=" + Math.round(v.styleMs);
        if (typeof v.scripts === "number" && isFinite(v.scripts)) extra += " scripts=" + Math.round(v.scripts);
        var fn = zuRcSetLogIdent(c.fn);
        var ty = zuRcSetLogIdent(c.type);
        if (fn) extra += " fn=" + fn;
        if (ty) extra += " type=" + ty;
      }
      /* v728：长帧 / 长任务的起点（离线对账「长任务是否落在同一长帧内」用；数值量值，非自由文本） */
      if ((e.k === "laf" || e.k === "longtask") && typeof v.st === "number" && isFinite(v.st)) extra += " st=" + Math.round(v.st);
      var ln = zuRcSetLogLine("evt " + String(e.k || "?") + " at=" + zuRcSetLogClock(e.t) + (ms >= 0 ? " ms=" + ms : "") + extra + (e.q && e.q !== "measured" ? " q=" + e.q : ""));
      if (ln) lines.push(ln);
      if (e.t > zuRcLogCursor) zuRcLogCursor = e.t;
    }
    var st = (typeof zuPatchStatus === "function") ? zuPatchStatus() || [] : [];
    var sig = [], j;
    for (j = 0; j < st.length; j++) sig.push(String(st[j] && st[j].patchId || "?") + "=" + String(st[j] && st[j].appliedState || "?"));
    var sigS = sig.join("|");
    if (sigS !== zuRcLogPatchSig) {
      if (zuRcLogPatchSig) {
        var old = {}, parts = zuRcLogPatchSig ? zuRcLogPatchSig.split("|") : [];
        for (j = 0; j < parts.length; j++) { var kv0 = parts[j].split("="); old[kv0[0]] = kv0[1]; }
        for (j = 0; j < sig.length && lines.length < ZU_RC_LOG_BATCH_MAX; j++) {
          var kv = sig[j].split("=");
          if (old[kv[0]] !== undefined && old[kv[0]] !== kv[1]) {
            var pl = zuRcSetLogLine("patch " + kv[0] + " " + kv[1]);
            if (pl) lines.push(pl);
          }
        }
      }
      zuRcLogPatchSig = sigS;
    }
  } catch (eC) { }
  return lines;
}
/* 发送一批（m-B）：显式拒答（ok:false）保留本批，下一拍重发同一批（主进程按行幂等去重），
 * 最多重试 2 次；仍失败或 8s 未回 → 丢弃本批并计入本地丢弃计数（状态行「本地丢弃 N」），
 * 不静默消失。结算即清兜底定时器并 unref。 */
function zuRcSetLogSend(lines) {
  if (!lines.length || typeof pluginRequest !== "function" || zuRcSetBlocked()) return;
  var settled = false, fb = null;
  function settle(outcome) {
    if (settled) return;
    settled = true;
    if (fb !== null) { try { clearTimeout(fb); } catch (e) { } fb = null; }
    zuRcLogFwdBusy = false;
    if (outcome === "ok") { zuRcLogPending = null; zuRcLogRetry = 0; return; }
    /* 拒答 / 超时：日志已关或代际已换 → 直接弃置（不再有消费方，不计丢弃）；否则走重试/丢弃计数 */
    var want = false;
    try { want = zuRcSetLogWant(); } catch (eW) { }
    if (!want) { zuRcLogPending = null; zuRcLogRetry = 0; return; }
    if (outcome === "reject" && zuRcLogRetry < 2) { zuRcLogPending = lines; zuRcLogRetry++; return; }
    zuRcLogDropped += lines.length;
    zuRcLogPending = null;
    zuRcLogRetry = 0;
  }
  try {
    zuRcLogFwdBusy = true;
    zuRcLogPending = lines;
    fb = setTimeout(function () { settle("timeout"); }, 8000);   /* 8s 未回：本批作废不重试，计入丢弃 */
    if (fb && typeof fb.unref === "function") fb.unref();
    pluginRequest("resmon-log-append", { lines: lines }, function (res) { settle(res && res.ok === true ? "ok" : "reject"); });
  } catch (e) { settle("timeout"); }
}
function zuRcSetLogArm() {
  if (zuRcLogFwdT || typeof setTimeout !== "function") return;
  if (!zuRcSetLogWant()) return;
  zuRcLogFwdT = setTimeout(zuRcSetLogFwdTick, 5000);
  if (zuRcLogFwdT && typeof zuRcLogFwdT.unref === "function") zuRcLogFwdT.unref();
}
function zuRcSetLogFwdTick() {
  zuRcLogFwdT = 0;
  if (typeof stale === "function" && stale()) return;   /* 旧代际不自续（dispose 链另行清理） */
  if (!zuRcSetLogWant()) return;
  if (!zuRcLogFwdBusy) zuRcSetLogSend(zuRcLogPending || zuRcSetLogCollect());   /* 有待重试批次：先重发同批 */
  zuRcSetLogArm();
}
function zuRcSetLogStop() {
  if (zuRcLogFwdT) { try { clearTimeout(zuRcLogFwdT); } catch (e) { } }
  zuRcLogFwdT = 0;
  zuRcLogFwdBusy = false;
  zuRcLogPending = null;
  zuRcLogRetry = 0;
}
/* 状态行（节流 5s）：resmon-log-status → [data-zu-rc-logstat] 原地更新；中性呈现，无日志「未启用」。 */
function zuRcSetLogStatusRefresh(force) {
  if (typeof pluginRequest !== "function" || zuRcSetBlocked() || typeof document === "undefined" || !document.querySelector) return;
  var now = Date.now();
  if (!force && now - zuRcLogStatAt < 5000) return;
  zuRcLogStatAt = now;
  try {
    pluginRequest("resmon-log-status", {}, function (res) {
      if (typeof stale === "function" && stale()) return;
      var el = null;
      try { el = document.querySelector(ZU_RC_SECTION_SEL + " [data-zu-rc-logstat]"); } catch (eQ) { }
      if (!el) return;
      try {
        if (res && res.ok === true && res.enabled) {
          var size = (typeof zuRcFmtBytes === "function") ? zuRcFmtBytes(res.bytes) : String(res.bytes);
          var ringDrop = (typeof zuRcStoreEventDropped === "function") ? zuRcStoreEventDropped() : 0;
          el.textContent = L("启用 · ", "On · ") + size + " · " + zuRcSetFmtInt(res.files) + L(" 个文件", " files") +
            " · " + (res.retentionDays || "?") + L(" 天", "d") +
            (res.dropped ? " · " + L("丢弃 ", "dropped ") + zuRcSetFmtInt(res.dropped) : "") +
            (zuRcLogDropped ? " · " + L("本地丢弃 ", "locally dropped ") + zuRcSetFmtInt(zuRcLogDropped) : "") +
            /* 事件环 200 容量溢出（2026-12-04）：与主进程丢弃、转发失败丢弃是三种口径，分开陈述不混淆 */
            (ringDrop ? " · " + L("事件环丢弃 ", "ring dropped ") + zuRcSetFmtInt(ringDrop) : "");
        } else if (res && res.ok === true) el.textContent = L("未启用", "Off");
        else el.textContent = L("状态未知（需完全重启加载采样器）", "unknown (fully restart to load the sampler)");
      } catch (eW) { }
    });
  } catch (eR) { }
}
/* 能力表并集（打开资源子页时节流拉一次）：旧主进程拒答保持现状（「需完全重启」提示不变）。 */
function zuRcSetCapsRefresh(force) {
  if (typeof pluginRequest !== "function" || zuRcSetBlocked()) return;
  if (typeof zuRcStoreHasV2 === "function" && !zuRcStoreHasV2()) return;
  var now = Date.now();
  if (!force && now - zuRcSetCapsReqAt < 60000) return;
  zuRcSetCapsReqAt = now;
  try {
    pluginRequest("resmon-caps", {}, function (res) {
      if (typeof stale === "function" && stale()) return;
      if (!(res && res.ok === true) || !res.caps || typeof res.caps !== "object") return;
      zuRcSetMainCaps = res.caps;
      try {
        var el = (typeof document !== "undefined" && document.querySelector) ? document.querySelector(ZU_RC_SECTION_SEL + " .zu-rc") : null;
        if (el && zuRcSetTabGet() === "resources" && !zuRcSetPageOf(el)) zuRcSetRerender(el);   /* 仍在资源子页：原地并入 */
      } catch (eR2) { }
    });
  } catch (eC) { }
}
/* 迁移预览来源兜底：渲染端 det.settings 为 null 时取主进程镜像（resmon-migrate-read，只读；
 * 两者都无 → 子页维持「未检测到」。绝不写 lagfix.settings.v1。 */
function zuRcSetMigrateMirrorFetch() {
  if (zuRcSetMigrateMirror || typeof pluginRequest !== "function" || zuRcSetBlocked()) return;
  try {
    pluginRequest("resmon-migrate-read", { source: "lagfix-settings" }, function (res) {
      if (typeof stale === "function" && stale()) return;
      if (!(res && res.ok === true) || !res.settings || typeof res.settings !== "object") return;
      zuRcSetMigrateMirror = res.settings;
      try {
        var el = (typeof document !== "undefined" && document.querySelector) ? document.querySelector(ZU_RC_SECTION_SEL + " .zu-rc") : null;
        if (el && zuRcSetPageOf(el) === "migrate") zuRcSetRerender(el);   /* 仍在迁移子页：原地补渲染 */
      } catch (eR2) { }
    });
  } catch (eM) { }
}
/* 窗口响应探测（仅 Windows；主进程 P/Invoke WM_NULL）：结果展示时延分位与是否超时；失败显原因。 */
function zuRcSetProbeRoot(el) {
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  try {   /* 面板重渲染后 el 已被换掉：以文档里活着的那个面板为准，状态不写进游离节点 */
    var live = typeof document !== "undefined" && document.querySelector ? document.querySelector(".zu-rc [data-zu-rc-probestat]") : null;
    var r2 = live && live.closest ? live.closest(".zu-rc") : null;
    if (r2) root = r2;
  } catch (e) { }
  return root;
}
function zuRcSetProbeStat(el, text) {
  zuRcSetProbeText = text || "";
  var root = zuRcSetProbeRoot(el);
  if (!root || !root.querySelector) return;
  var box = root.querySelector("[data-zu-rc-probestat]");
  if (box) { try { box.textContent = zuRcSetProbeText; } catch (eS) { } }
}
/* 忙态落到按钮上：运行禁用、取消可见。不重渲染面板（保留滚动位置与焦点） */
function zuRcSetProbeSync(el) {
  var root = zuRcSetProbeRoot(el);
  if (!root || !root.querySelector) return;
  var run = null, cx = null;
  try { run = root.querySelector('[data-zu-rc-act="runprobe"]'); cx = root.querySelector('[data-zu-rc-act="cancelprobe"]'); } catch (eQ) { }
  if (run) { try { run.disabled = !!zuRcSetProbeBusy; } catch (e1) { } }
  if (cx) { try { cx.style.display = zuRcSetProbeBusy ? "" : "none"; } catch (e2) { } }
}
/* 结算：清两个兜底定时器、复位忙态、写状态行、复原按钮。序号对不上 = 这次探测已被取代，不动。
 * supersede：由取消或兜底结算时作废这次探测的在途回执（序号前进），迟到的结果不得覆盖「已取消 / 超时」 */
function zuRcSetProbeFinish(el, seq, text, supersede) {
  if (seq !== zuRcSetProbeSeq) return;
  if (supersede) zuRcSetProbeSeq++;
  if (zuRcSetProbeFb) { try { clearTimeout(zuRcSetProbeFb); } catch (e) { } zuRcSetProbeFb = 0; }
  if (zuRcSetProbeCx) { try { clearTimeout(zuRcSetProbeCx); } catch (e) { } zuRcSetProbeCx = 0; }
  zuRcSetProbeBusy = false;
  zuRcSetProbeCancelAsked = false;
  if (typeof stale === "function" && stale()) { zuRcSetProbeText = ""; return; }   /* 面板已关/已换代：只复位状态，不碰 DOM */
  zuRcSetProbeStat(el, text);
  zuRcSetProbeSync(el);
}
function zuRcSetProbeRun(el) {
  if (zuRcSetProbeBusy) {   /* 运行按钮此时是禁用的；程序化再点只提示，不改写「正在取消…」 */
    if (!zuRcSetProbeCancelAsked) zuRcSetProbeStat(el, L("探测进行中", "probe already running"));
    return;
  }
  if (typeof pluginRequest !== "function" || zuRcSetBlocked()) { zuRcSetProbeStat(el, L("主进程桥不可用", "bridge unavailable")); return; }
  var now = Date.now();
  if (now - zuRcSetProbeAt < 1000) { zuRcSetProbeStat(el, L("探测过于频繁，请稍候", "probe rate limited")); return; }
  zuRcSetProbeAt = now;
  var seq = ++zuRcSetProbeSeq;
  zuRcSetProbeBusy = true;
  zuRcSetProbeCancelAsked = false;
  zuRcSetProbeStat(el, L("探测中…", "probing…"));
  zuRcSetProbeSync(el);
  zuRcSetProbeFb = setTimeout(function () { zuRcSetProbeFinish(el, seq, L("探测超时", "probe timed out"), true); }, zuRcSetProbeBudgetMs(ZU_RC_SET_PROBE_TIMEOUT_MS));
  if (zuRcSetProbeFb && typeof zuRcSetProbeFb.unref === "function") zuRcSetProbeFb.unref();
  try {
    pluginRequest("resmon-probe", { timeoutMs: ZU_RC_SET_PROBE_TIMEOUT_MS }, function (res) {
      if (typeof stale === "function" && stale()) { zuRcSetProbeFinish(el, seq, ""); return; }
      var text;
      if (res && res.error === "cancelled") text = L("已取消", "cancelled");
      else if (zuRcSetProbeCancelAsked) text = L("已取消", "cancelled");   /* 取消与结果赛跑：按用户意图，不回写结果 */
      else if (res && res.ok === true) {
        var bad = (zuRcSetCfgSafe().thresholds || {}).badMs || 100, d = new Date();
        /* 结果带本地时刻：面板关了再开、或隔了很久再翻回这一页，不会把旧读数当成现在的 */
        var hh = d.getHours(), mm = d.getMinutes();
        text = (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm + " · P50 " + zuRcSetFmtInt(res.p50Ms) + "ms · " + L("最大 ", "max ") + zuRcSetFmtInt(res.maxMs) + "ms · " +
          L("样本 ", "samples ") + (res.samples && res.samples.length ? res.samples.length : "?") +
          (res.maxMs >= bad ? " · " + L("疑似停顿", "possible stall") : "");
      } else if (res && res.error === "probe timed out") text = L("探测超时", "probe timed out");   /* 主进程的总预算先到期：与渲染端兜底同一句话 */
      else if (res && res.error === "windows-only") text = L("仅 Windows 可用", "Windows only");
      else if (res && res.error === "probe already running") text = L("探测进行中（本窗口已有一次在途）", "probe already running in this window");
      else text = L("探测失败：", "probe failed: ") + (res && res.error ? String(res.error).slice(0, 80) : L("未知原因", "unknown"));
      zuRcSetProbeFinish(el, seq, text);
    });
  } catch (eP) { zuRcSetProbeFinish(el, seq, L("探测失败：", "probe failed: ") + String((eP && eP.message) || eP)); }
}
/* 手动取消（plans/03「有超时/取消」）：不回写结果；迟到的探针回执按序号丢弃 */
function zuRcSetProbeCancel(el) {
  if (!zuRcSetProbeBusy) { zuRcSetProbeStat(el, L("没有进行中的探测", "no probe in flight")); return; }
  var seq = zuRcSetProbeSeq;
  zuRcSetProbeCancelAsked = true;
  zuRcSetProbeStat(el, L("正在取消…", "cancelling…"));
  if (zuRcSetProbeCx) { try { clearTimeout(zuRcSetProbeCx); } catch (e) { } zuRcSetProbeCx = 0; }
  if (typeof pluginRequest !== "function" || zuRcSetBlocked()) { zuRcSetProbeFinish(el, seq, L("已取消", "cancelled"), true); return; }
  zuRcSetProbeCx = setTimeout(function () { zuRcSetProbeCx = 0; zuRcSetProbeFinish(el, seq, L("已请求取消（主进程未应答）", "cancel requested (main process did not answer)"), true); }, 1500);
  if (zuRcSetProbeCx && typeof zuRcSetProbeCx.unref === "function") zuRcSetProbeCx.unref();
  try {
    pluginRequest("resmon-probe-cancel", {}, function (res) {
      if (zuRcSetProbeCx) { try { clearTimeout(zuRcSetProbeCx); } catch (e) { } zuRcSetProbeCx = 0; }
      if (zuRcSetProbeSeq !== seq || !zuRcSetProbeBusy) return;   /* 探针回执已先结算，或已被更新的探测取代 */
      if (res && res.ok === true) { zuRcSetProbeFinish(el, seq, L("已取消", "cancelled"), true); return; }
      if (res && res.error === "no probe in flight") { zuRcSetProbeFinish(el, seq, L("已取消", "cancelled"), true); return; }   /* 探针已自行结束：在途结果也不再回写 */
      zuRcSetProbeCancelAsked = false;   /* 其它错误：取消没生效，保持忙态等探针自己结算 */
      zuRcSetProbeStat(el, L("取消未生效：", "cancel did not take effect: ") + (res && res.error ? String(res.error).slice(0, 80) : L("未知原因", "unknown")));
    });
  } catch (eC) {
    if (zuRcSetProbeCx) { try { clearTimeout(zuRcSetProbeCx); } catch (e) { } zuRcSetProbeCx = 0; }
    zuRcSetProbeCancelAsked = false;
    zuRcSetProbeStat(el, L("取消未生效：", "cancel did not take effect: ") + String((eC && eC.message) || eC));
  }
}
function zuRcSetCopyReport(el) {
  var txt = "";
  try { txt = (typeof zuRcReportText === "function") ? (zuRcReportText() || "") : ""; } catch (e) { }
  function done(ok) { zuRcSetActStat(el, ok ? L("已复制报告", "Report copied") : L("复制权限受限，请选择报告文本手动复制", "Clipboard blocked; select the report text to copy manually")); }
  var nav = (typeof navigator !== "undefined") ? navigator : null;
  if (txt && nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
    try { nav.clipboard.writeText(txt).then(function () { done(true); }, function () { done(false); }); return; } catch (eC) { }
  }
  done(false);
}
function zuRcSetDlReportBlob(txt, el) {
  try {
    if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL || typeof document === "undefined") throw new Error("unavailable");
    var url = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
    var a = document.createElement("a");
    a.href = url;
    a.download = "zusage-resmon-report.txt";
    (document.body || document.documentElement).appendChild(a);
    a.click();
    if (a.parentElement && a.parentElement.removeChild) a.parentElement.removeChild(a);
    var t = setTimeout(function () { try { URL.revokeObjectURL(url); } catch (eR) { } clearTimeout(t); }, 4000);
    zuRcSetActStat(el, L("已触发浏览器下载", "Browser download triggered"));
  } catch (eD) { zuRcSetActStat(el, L("下载失败：环境不可用", "Download failed: environment unavailable")); }
}
function zuRcSetDlReport(el) {
  var txt = "";
  try { txt = (typeof zuRcReportText === "function") ? (zuRcReportText() || "") : ""; } catch (eT) { }
  if (!txt) { zuRcSetActStat(el, L("报告为空，未保存", "Report is empty; nothing saved")); return; }
  /* 主路径：主进程白名单动作 resmon-report-save（固定目录、1B–256KB、时间戳防覆盖、原子写）；
   * 桥不可用 / 旧主进程拒答 / 超时未回 → 回退 Blob <a download>。 */
  var settled = false, fbTimer = null;
  function fallback() {
    if (settled) return;
    settled = true;
    if (fbTimer !== null) { clearTimeout(fbTimer); fbTimer = null; }
    zuRcSetDlReportBlob(txt, el);
  }
  try {
    if (typeof pluginRequest !== "function" || zuRcSetBlocked()) { fallback(); return; }
    fbTimer = setTimeout(fallback, 8000);
    pluginRequest("resmon-report-save", { text: txt }, function (res) {
      if (fbTimer !== null) { clearTimeout(fbTimer); fbTimer = null; }
      if (settled) return;
      if (typeof stale === "function" && stale()) { settled = true; return; }
      if (res && res.ok === true && res.path) { settled = true; zuRcSetActStat(el, L("已保存：", "Saved: ") + res.path); }
      else fallback();
    });
  } catch (eD) { fallback(); }
}
function zuRcSetApplyMigrate(el) {
  var raw = zuRcSetMigrateRaw();
  if (!raw) { zuRcSetActStat(el, L("未检测到外部 lagfix 配置", "No external lagfix settings detected")); return; }
  zuRcSetConfirmWrap(
    L("导入 lagfix 配置", "Import lagfix settings"),
    L("仅导入白名单字段；补丁与实验一律导入为关，外部插件不被卸载或修改。", "Whitelisted fields only; patches and experiments import as off, and the other plugin is never uninstalled or modified."),
    L("导入", "Import"),
    function () {
      var ok = false, errMsg = "";
      try {
        var r = (typeof zuRcMigrateApply === "function") ? zuRcMigrateApply(raw) : null;
        ok = !!(r && r.ok === true);   /* 真实返回形状 {ok,applied,skipped,errors}；对象 !== false 恒真，勿回退旧判定 */
        if (!ok && r && r.errors && r.errors.length && r.errors[0] && r.errors[0].msg) errMsg = String(r.errors[0].msg);
      } catch (eA) { ok = false; zuRcSetFail("migrateApply"); }
      zuRcSetActStat(el, ok
        ? L("已导入白名单配置；补丁保持关闭，可在「性能优化」逐项启用", "Whitelist imported; patches stay off — enable them individually in Optimize")
        : (errMsg ? L("导入失败：", "Import failed: ") + errMsg : L("导入失败，已保留当前配置", "Import failed; current settings kept")));
      if (ok) zuRcSetRerender(el);
    });
}
/* §F 第 4 步「复检」：用户声明已卸载外部 lagfix 后重建方法包装基线（zuPatchRebaseline 只读安全：
 * 清本插件快照与冲突态、不碰宿主方法、不卸载外部）。确认文案必须讲清叠加风险。 */
function zuRcSetRebaseline(el) {
  if (typeof zuPatchRebaseline !== "function") return;
  zuRcSetConfirmWrap(
    L("重新建立基线", "Rebuild the baseline"),
    L("仅在你已卸载外部 lagfix 类插件后使用：确认后会把当前的方法引用重新当作干净基线；外部插件仍在时使用，可能导致本插件补丁叠加在外部包装之上。", "Use only after you have uninstalled the other lagfix-type plugin: the current method references will be treated as a clean baseline; if it is still present, this plugin's patches may stack on top of its wrappers."),
    L("重新建立基线", "Rebuild baseline"),
    function () {
      try { zuPatchRebaseline(); } catch (eRb) { zuRcSetFail("rebaseline"); }
      zuRcSetRerender(el);
    });
}
function zuRcSetOpenPage(root, page, trigger) {
  zuRcSetSetPage(root, page);
  try { root.__zuRcTrigger = trigger || ""; } catch (eT) { }
  zuRcSetEscBind(root);
}
function zuRcSetClosePage(root, el) {
  zuRcSetSetPage(root, "");
  zuRcSetEscUnbind();
  zuRcSetRerender(el);
  var fid = "";
  try { fid = (root && root.__zuRcTrigger) || ""; } catch (eF) { }
  if (fid && root && root.querySelector) {
    var tgt = root.querySelector('[data-zu-rc-fid="' + String(fid).replace(/"/g, "") + '"]');
    if (tgt && tgt.focus) tgt.focus();   /* 焦点回触发按钮（08 §3） */
  }
}
/* 幂等打开指定子页（跨模块入口：Tooltip「诊断报告」等）。sub 可为子页名（report/ab/probe/migrate/conflict
 * → 维护诊断分区的覆盖子页）或子 Tab 名；写 Tab 键、置子页状态、重渲染分区内容——与用户手点子 Tab +
 * 子页按钮等价（activateSettingsSec 只切 hidden 不重建，直接调本函数避免「高亮变内容不动」）。
 * 幂等判据是「上次渲染签名」（每次 zuRcSetRerender 更新）：Tab 键可能已被调用方先行写入，
 * 不能拿 Tab 键本身当「内容已一致」的证据。 */
function zuRcSetOpenSub(sub) {
  try {
    if (typeof window !== "undefined" && window.__zusageMobileMode) return false;
    var tab = "", page = "";
    if (sub && ZU_RC_PAGE_TABS[sub]) { tab = ZU_RC_PAGE_TABS[sub]; page = sub; }
    else {
      for (var i = 0; i < ZU_RC_TABS.length; i++) if (ZU_RC_TABS[i][0] === sub) { tab = sub; break; }
    }
    if (!tab) return false;
    if (typeof document === "undefined" || !document.querySelector) return false;
    var root = document.querySelector(ZU_RC_SECTION_SEL + " .zu-rc");
    if (!root) return false;
    if (page === "migrate") zuRcSetMigrateMirrorFetch();
    if (tab === "resources") {
      zuRcSetCapsRefresh(false);
      if (typeof zuRcFfStatusRequest === "function") zuRcFfStatusRequest(false);
    }
    if (root.__zuRcSig === tab + "|" + page) return true;   /* 幂等：分区内容已按该 Tab+子页渲染，不重写 DOM */
    zuRcSetTabSet(tab);
    zuRcSetSetPage(root, page);
    if (page) { try { root.__zuRcTrigger = ""; } catch (eT) { } zuRcSetEscBind(root); }
    else zuRcSetEscUnbind();
    zuRcSetRerender(root);
    return true;
  } catch (e) { zuRcSetFail("openSub"); return false; }
}
function zuRcSetAction(act, btn, el) {
  var root = el && el.closest ? el.closest(".zu-rc") : null;
  var c, res;
  if (act === "allon") { zuRcSetAllMetrics(); zuRcSetRerender(el); return true; }
  if (act === "mreset") { zuRcSetResetMetrics(); zuRcSetRerender(el); return true; }
  if (act === "moveup" || act === "movedown") {
    var sel = root && root.querySelector ? root.querySelector(".zu-rc-movesel") : null;
    var id = sel ? sel.value : "";
    if (id) zuRcSetMove(id, act === "moveup" ? -1 : 1, el);
    return true;
  }
  if (act === "restore") { zuRcSetRestoreAll(el); return true; }
  if (act === "resetall") { zuRcSetResetAll(el); return true; }
  if (act === "report" || act === "ab" || act === "probe" || act === "migrate" || act === "conflict") {
    if (root) zuRcSetOpenPage(root, act, btn && btn.getAttribute ? (btn.getAttribute("data-zu-rc-fid") || "") : "");
    if (act === "migrate") zuRcSetMigrateMirrorFetch();   /* 渲染端检测不到时经主进程镜像补渲染 */
    zuRcSetRerender(el);
    return true;
  }
  if (act === "back") { if (root) zuRcSetClosePage(root, el); return true; }
  if (act === "copyreport") { zuRcSetCopyReport(el); return true; }
  if (act === "dlreport") { zuRcSetDlReport(el); return true; }
  if (act === "applymigrate") { zuRcSetApplyMigrate(el); return true; }
  if (act === "runprobe") { zuRcSetProbeRun(el); return true; }
  if (act === "cancelprobe") { zuRcSetProbeCancel(el); return true; }
  if (act === "rebaseline") { zuRcSetRebaseline(el); return true; }
  return false;
}
function zuRcSetClick(el) {
  if (!el || !el.closest || (typeof window !== "undefined" && window.__zusageMobileMode)) return false;
  var t = el.closest(".zu-rc-tab");
  if (t) {
    var tab = t.getAttribute("data-zu-rc-tab");
    if (tab) {
      zuRcSetTabSet(tab);
      var rt = el && el.closest ? el.closest(".zu-rc") : null;
      if (rt && zuRcSetPageOf(rt)) { zuRcSetSetPage(rt, ""); zuRcSetEscUnbind(); }   /* 子页打开时切 Tab：一并关子页，防「高亮变内容不动」死键 */
      if (tab === "resources") {
        zuRcSetCapsRefresh(false);   /* 打开资源子页：先拉主进程能力表并入，再拉 Fastfetch 状态基线 */
        if (typeof zuRcFfStatusRequest === "function") zuRcFfStatusRequest(false);
      }
      if (tab === "maintenance") zuRcSetLogStatusRefresh(true);   /* 打开维护诊断：立即刷日志状态行 */
      zuRcSetRerender(el);
    }
    return true;
  }
  t = el.closest(".zu-rc-skin");
  if (t) {
    if (!t.disabled) {
      var sk = t.getAttribute("data-zu-rc-skin");
      if (["A", "B", "C"].indexOf(sk) >= 0) { zuRcSetApply({ skin: sk }); zuRcSetRerender(el); }
    }
    return true;
  }
  t = el.closest(".zu-rc-preset");
  if (t) {
    if (!t.disabled) { zuRcSetModeApply(t.getAttribute("data-zu-rc-mode")); zuRcSetRerender(el); }
    return true;
  }
  var shift = el.closest("[data-zu-rc-shift]");
  if (shift) {
    if (!shift.disabled) zuRcSetMove(shift.getAttribute("data-zu-rc-mid"), parseInt(shift.getAttribute("data-zu-rc-shift"), 10) || 0, el);
    return true;
  }
  t = el.closest(".zu-rc-help");
  if (t) {
    var hk = t.getAttribute("data-zu-rc-help");
    zuRcSetHelpKey = (zuRcSetHelpKey === hk) ? "" : hk;
    zuRcSetRerender(el);
    return true;
  }
  var ffAct = el.closest("[data-zu-rc-ff-act]");
  if (ffAct && typeof zuRcFfClick === "function") return zuRcFfClick(ffAct);
  var act = el.closest("[data-zu-rc-act]");
  if (act) return zuRcSetAction(act.getAttribute("data-zu-rc-act"), act, el);
  return false;
}
/* ---------- 子页 Escape（capture，打开期间挂载，关闭/stale 即摘） ---------- */
function zuRcSetEscBind(root) {
  zuRcSetEscUnbind();
  if (typeof document === "undefined" || !document.addEventListener) return;
  zuRcSetEscBound = function (e) {
    if (!e || e.key !== "Escape") return;
    if (typeof stale === "function" && stale()) { zuRcSetEscUnbind(); return; }
    e.preventDefault();
    e.stopPropagation();
    zuRcSetEscUnbind();
    if (root) zuRcSetClosePage(root, root);
  };
  document.addEventListener("keydown", zuRcSetEscBound, true);
}
function zuRcSetEscUnbind() {
  if (zuRcSetEscBound && typeof document !== "undefined" && document.removeEventListener) {
    try { document.removeEventListener("keydown", zuRcSetEscBound, true); } catch (e) { }
  }
  zuRcSetEscBound = null;
}
/* ---------- 指标行拖拽（document 级委托，惰性注册；仅 .zu-rc-mrow，交互控件排除） ---------- */
var zuRcSetDragKey = "", zuRcSetDragRow = null;
function zuRcSetDndGuard() {
  if (typeof stale === "function" && stale()) { zuRcSetDndUnbind(); return true; }
  return false;
}
function zuRcSetOnDragStart(e) {
  if (zuRcSetDndGuard()) return;
  var row = e.target && e.target.closest && e.target.closest(".zu-rc-mrow");
  /* 非本方指标行（宿主文件树→输入框等页面其它 HTML5 DnD）绝不拦截：document 级 capture
   * 监听一旦在 dragstart 上 preventDefault，全局拖拽在起拖阶段即被取消，drop 永远不会发生。 */
  if (!row) return;
  if (e.target.closest && e.target.closest("input,select,button")) { e.preventDefault(); return; }
  zuRcSetDragKey = row.getAttribute("data-zu-rc-mid") || "";
  if (!zuRcSetDragKey) { e.preventDefault(); return; }
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", zuRcSetDragKey); } catch (eD) { } }
}
function zuRcSetOnDragOver(e) {
  if (zuRcSetDndGuard()) return;
  if (!zuRcSetDragKey) return;
  var row = e.target && e.target.closest && e.target.closest(".zu-rc-mrow");
  if (!row) {
    if (zuRcSetDragRow) { zuRcSetDragRow.classList.remove("zu-rc-drag-over"); zuRcSetDragRow = null; }
    return;
  }
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  if (zuRcSetDragRow !== row) {
    if (zuRcSetDragRow) zuRcSetDragRow.classList.remove("zu-rc-drag-over");
    row.classList.add("zu-rc-drag-over");
    zuRcSetDragRow = row;
  }
}
function zuRcSetOnDragLeave(e) {
  if (zuRcSetDndGuard()) return;
  var row = e.target && e.target.closest && e.target.closest(".zu-rc-mrow");
  if (row && (!e.relatedTarget || !row.contains(e.relatedTarget))) {
    if (zuRcSetDragRow === row) zuRcSetDragRow = null;
    row.classList.remove("zu-rc-drag-over");
  }
}
function zuRcSetOnDrop(e) {
  if (zuRcSetDndGuard()) return;
  var row = e.target && e.target.closest && e.target.closest(".zu-rc-mrow");
  if (!row || !zuRcSetDragKey) return;
  e.preventDefault();
  var target = row.getAttribute("data-zu-rc-mid") || "";
  var c = zuRcSetCfgSafe();
  var order = (c.metricOrder || []).slice();
  var from = order.indexOf(zuRcSetDragKey), to = order.indexOf(target);
  var moving = zuRcSetDragKey;
  zuRcSetDragKey = "";
  if (zuRcSetDragRow) { zuRcSetDragRow.classList.remove("zu-rc-drag-over"); zuRcSetDragRow = null; }
  if (from < 0 || to < 0 || from === to) return;
  order.splice(from, 1);
  order.splice(to, 0, moving);
  zuRcSetApply({ metricOrder: order });
  zuRcSetRerender(row);
}
function zuRcSetOnDragEnd() {
  zuRcSetDragKey = "";
  if (zuRcSetDragRow) { zuRcSetDragRow.classList.remove("zu-rc-drag-over"); zuRcSetDragRow = null; }
}
function zuRcSetDndBind() {
  if (zuRcSetDndBound || typeof document === "undefined" || !document.addEventListener) return;
  zuRcSetDndBound = true;
  document.addEventListener("dragstart", zuRcSetOnDragStart, true);
  document.addEventListener("dragover", zuRcSetOnDragOver, true);
  document.addEventListener("dragleave", zuRcSetOnDragLeave, true);
  document.addEventListener("drop", zuRcSetOnDrop, true);
  document.addEventListener("dragend", zuRcSetOnDragEnd, true);
}
function zuRcSetDndUnbind() {
  if (!zuRcSetDndBound || typeof document === "undefined" || !document.removeEventListener) { zuRcSetDndBound = false; return; }
  try {
    document.removeEventListener("dragstart", zuRcSetOnDragStart, true);
    document.removeEventListener("dragover", zuRcSetOnDragOver, true);
    document.removeEventListener("dragleave", zuRcSetOnDragLeave, true);
    document.removeEventListener("drop", zuRcSetOnDrop, true);
    document.removeEventListener("dragend", zuRcSetOnDragEnd, true);
  } catch (e) { }
  zuRcSetDndBound = false;
}
/* ---------- 预览随帧原地刷新（store 订阅；不重建不夺焦点） ---------- */
function zuRcSetRefreshPreviews() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  var cards;
  try { cards = document.querySelectorAll(".zu-rc-skin"); } catch (eQ) { return; }
  if (!cards || !cards.length) return;
  var c = zuRcSetCfgSafe();
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i], sk = card.getAttribute("data-zu-rc-skin");
    var pv = card.querySelector ? card.querySelector(".zu-rc-spv") : null;
    if (pv && sk) { try { pv.innerHTML = zuRcSetSkinPreview(sk, c); } catch (eP) { } }
  }
}
/* 设置页是 V2 样本的消费者（三皮肤卡实值预览 + 「当前能力」读全部启用范围，总规格 §4.2）：
 * 分区可见期间申请全范围采样，离开即收回（翻转沿才发订阅重算；标志本身只是布尔，读路径零成本）。 */
var ZU_RC_SET_PANEL_ON = false;
function zuRcSetPanelOpen() { return ZU_RC_SET_PANEL_ON === true; }
function zuRcSetPanelOnSet(on) {
  on = on === true;
  if (ZU_RC_SET_PANEL_ON === on) return;
  ZU_RC_SET_PANEL_ON = on;
  if (!on && typeof zuRcFfFocusRestore === "function") { try { zuRcFfFocusRestore(); } catch (eFr) { } }
  /* 打开即扩、关闭即收。必须 force：00 分片的发送签名只含 want / cfg / 项目路径、不含 rc 块——顶栏消费中
   * （want=true、details=false、cfg 未变）非 force 的重发会被签名去重吞掉，扩与收都到不了主进程 */
  try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(true); } catch (e) { }
}
function zuRcSetStoreBind() {
  if (zuRcSetStoreFn || typeof zuRcStoreSubscribe !== "function") return;
  zuRcSetStoreFn = function () {
    if (typeof stale === "function" && stale()) { zuRcSetDispose(); return; }
    try { zuRcSetRefreshPreviews(); } catch (eR) { zuRcSetFail("preview"); }
    try { if (typeof zuRcFfCardSync === "function") zuRcFfCardSync(); } catch (eFf) { }
  };
  try { zuRcStoreSubscribe(zuRcSetStoreFn); } catch (eS) { zuRcSetStoreFn = null; }
}
function zuRcSetDispose() {
  zuRcSetPanelOnSet(false);   /* 代际销毁 / stale 收尾：全范围申请一并收回 */
  zuRcSetEscUnbind();
  zuRcSetDndUnbind();
  zuRcSetLogStop();   /* 诊断日志转发链随代际撤净 */
  if (typeof zuRcFfDispose === "function") { try { zuRcFfDispose(); } catch (eFd) { } }
  if (zuRcSetStoreFn && typeof zuRcStoreUnsubscribe === "function") { try { zuRcStoreUnsubscribe(zuRcSetStoreFn); } catch (e) { } }
  zuRcSetStoreFn = null;
}
/* ---------- 回填（09 syncPanel → zuRcSetSync(panel)；幂等，不夺焦点不重置滚动） ---------- */
function zuRcSetSync(panelEl) {
  if (!panelEl || !panelEl.querySelectorAll) return;
  if (typeof window !== "undefined" && window.__zusageMobileMode) return;
  zuRcSetStoreBind();   /* 面板打开即订阅：皮肤预览/能力随帧原地刷新；幂等 */
  zuRcSetDndBind();
  var c = zuRcSetCfgSafe();
  function q(sel) { try { return panelEl.querySelectorAll(sel); } catch (e) { return []; } }
  var i, el, k;
  var tab = zuRcSetTabGet();
  var tabs = q(".zu-rc-tab");
  for (i = 0; i < tabs.length; i++) {
    var on = tabs[i].getAttribute("data-zu-rc-tab") === tab;
    try { tabs[i].classList[on ? "add" : "remove"]("zu-rc-on"); tabs[i].setAttribute("aria-selected", on ? "true" : "false"); } catch (eT) { }
  }
  var master = panelEl.querySelector(".zu-rc-master");
  if (master) master.checked = zuRcSetMaster();
  zuRcSetTopNoteRefresh(panelEl);
  var scopes = (c.enabledScopes || []).slice();
  var sc = q(".zu-rc-scope");
  for (i = 0; i < sc.length; i++) {
    var sid = sc[i].getAttribute("data-zu-rc-scope");
    if (sid) sc[i].checked = scopes.indexOf(sid) >= 0;
  }
  var bools = q(".zu-rc-b, .zu-rc-observe, .zu-rc-dlog");
  for (i = 0; i < bools.length; i++) {
    k = bools[i].getAttribute("data-zu-rc-key");
    if (!k) continue;
    if (k === "diaglog") bools[i].checked = zuRcSetOn(c.diagnostics && c.diagnostics.log);
    else bools[i].checked = zuRcSetOn(c[k]);
  }
  var sels = [
    [".zu-rc-fmt", c.format, "auto"],
    [".zu-rc-active", c.activeScope, scopes[0] || "system"],
    [".zu-rc-pair", (c.compareScopes || []).join(","), ""],
    [".zu-rc-collect", String(c.collectSec || 5), "5"],
    [".zu-rc-budget", String((c.diagnostics && c.diagnostics.logBudgetMB) || 50), "50"]
  ];
  for (var s2 = 0; s2 < sels.length; s2++) {
    var box = q(sels[s2][0]);
    for (i = 0; i < box.length; i++) {
      var want = String(sels[s2][1] == null ? sels[s2][2] : sels[s2][1]);
      try { if (box[i].value !== want) box[i].value = want; } catch (eV) { }   /* 无该 option 时保持原值不抛 */
    }
  }
  /* 周期回填守卫（M-3）：焦点所在控件跳过 value 回填（change 在 blur/Enter 才提交，未提交值
   * 不得被配置值覆写）；红边与红字只在写入成功路径（zuRcSetNumApply/zuRcSetClearThErr）清除，
   * 回填一律不改写错误状态。 */
  var actEl = null;
  try { actEl = (typeof document !== "undefined" && document) ? document.activeElement : null; } catch (eAc) { actEl = null; }
  var ints = q(".zu-rc-int");
  for (i = 0; i < ints.length; i++) {
    if (actEl && ints[i] === actEl) continue;
    var ik = ints[i].getAttribute("data-zu-rc-int");
    if (ik) { try { ints[i].value = String(Math.round((c[ik] || 0) / 1000)); } catch (eI) { } }
  }
  var ths = q(".zu-rc-th");
  for (i = 0; i < ths.length; i++) {
    if (actEl && ths[i] === actEl) continue;
    var tk = ths[i].getAttribute("data-zu-rc-th");
    if (tk && c.thresholds && c.thresholds[tk] !== undefined) {
      try { ths[i].value = String(c.thresholds[tk]); } catch (eTh) { }
    }
  }
  var nums = q(".zu-rc-num");
  for (i = 0; i < nums.length; i++) {
    if (actEl && nums[i] === actEl) continue;
    var nk = nums[i].getAttribute("data-zu-rc-num");
    if (nk === "throttleMs") { try { nums[i].value = String(c.throttleMs); } catch (eN) { } }
    else if (nk === "retentionDays") { try { nums[i].value = String((c.diagnostics && c.diagnostics.retentionDays) || 14); } catch (eN2) { } }
  }
  var obs = q(".zu-rc-obs");
  for (i = 0; i < obs.length; i++) {
    var ok3 = obs[i].getAttribute("data-zu-rc-obs");
    if (ok3) {
      var dflt = true;
      for (var oi = 0; oi < ZU_RC_OBS_ITEMS.length; oi++) if (ZU_RC_OBS_ITEMS[oi][0] === ok3) dflt = !ZU_RC_OBS_ITEMS[oi][1];
      obs[i].checked = (c.observations && c.observations[ok3] !== undefined) ? zuRcSetOn(c.observations[ok3]) : dflt;
    }
  }
  var pts = q(".zu-rc-patch");
  for (i = 0; i < pts.length; i++) {
    var pk = pts[i].getAttribute("data-zu-rc-patch");
    if (pk) pts[i].checked = zuRcSetOn((c.patches || {})[pk]);
  }
  /* 指标行：值回填 + 行序漂移整卡重建（barOrder 卡同范式）；焦点按 fid 归位由重建器负责 */
  var mrows = q(".zu-rc-mrow");
  if (mrows.length) {
    var domOrder = [];
    for (i = 0; i < mrows.length; i++) domOrder.push(mrows[i].getAttribute("data-zu-rc-mid"));
    var wantOrder = (c.metricOrder || []).join("|");
    if (domOrder.join("|") !== wantOrder) {
      var list = panelEl.querySelector("[data-zu-rc-mlist]");
      if (list && typeof list.innerHTML === "string") {
        try { list.innerHTML = zuRcSetMetricRowsHtml(c, zuRcSetMaster(), (c.metricOrder || []).slice()); } catch (eL) { zuRcSetFail("listSync"); }
      }
    } else {
      var prios = q(".zu-rc-mprio");
      for (i = 0; i < prios.length; i++) {
        var prow = prios[i].closest ? prios[i].closest(".zu-rc-mrow") : null;
        var pid2 = prow ? prow.getAttribute("data-zu-rc-mid") : "";
        if (pid2) { try { prios[i].value = (c.metricPriority && c.metricPriority[pid2]) || "low"; } catch (eP2) { } }
      }
      var shows = q(".zu-rc-mshow");
      for (i = 0; i < shows.length; i++) {
        var mid3 = shows[i].getAttribute("data-zu-rc-mid");
        if (mid3) shows[i].checked = zuRcSetMetricOn(c.metrics || {}, mid3);
      }
    }
  }
  /* 阈值红字不随回填改写（M-3）：错误提示只由写入成功路径清除，保持到用户下一次修改该字段 */
  zuRcSetRefreshPreviews();
  /* m-A：诊断日志转发随已启用配置自恢复——页面重载 / 热更换代后主进程 enabled 仍是内存态 true，
   * 但渲染端转发链没装配。每代际首次 sync 补发一次 resmon-log-config（幂等；总开关关 / 移动模式 /
   * stale 不做；移动模式在函数入口已 return）。 */
  if (!zuRcLogRestored) {
    zuRcLogRestored = true;
    try {
      if (!(typeof stale === "function" && stale()) && zuRcSetLogWant()) zuRcSetLogConfig();
    } catch (eLR) { }
  }
  /* 主进程动作按需刷新（节流内聚在本函数）：维护诊断 → 日志状态行；资源 → 能力表并集（排前）+ Fastfetch 状态基线 */
  try {
    var tabNow = zuRcSetTabGet();
    if (tabNow === "maintenance") zuRcSetLogStatusRefresh(false);
    if (tabNow === "resources") {
      zuRcSetCapsRefresh(false);
      if (typeof zuRcFfCardSync === "function") zuRcFfCardSync();
      if (typeof zuRcFfStatusRequest === "function") zuRcFfStatusRequest(false);
    }
  } catch (eT) { }
}
