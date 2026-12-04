/* src/overlay/05-resmon-registry.js —— 资源中心注册表：三范围、11 项指标、图标、配置 schema v2 归一化、格式化与严重度判定（specs/resource-center-interfaces.md §B.3） */
  /* ---------- 资源中心（specs/resource-performance-center.md）：注册表与配置 v2。
   * 本分片是进程级模块：只声明 var 与 function，顶层不调用其它模块、不触 DOM。
   * V1 的 normalizeSysmonCfg（00 分片）逐字保留；zuRcRegNormalize 在其结果上叠加 V2 键，
   * 旧键旧值一律带走、新增项按默认（不强开）。 */
  var ZU_RC_SCOPES = [
    { id: "system", zh: "整机系统", short: "系统", en: "System", shortEn: "System", icon: "monitor" },
    { id: "electron", zh: "ZCode 应用", short: "应用", en: "ZCode app", shortEn: "App", icon: "app" },   // 范围 = ZCode 进程树（specs/app-scope-process-tree.md），键名沿用 electron
    { id: "plugin", zh: "插件自身", short: "插件", en: "This plugin", shortEn: "Plugin", icon: "puzzle" }
  ];
  /* 默认显示序即数组序。pct：该范围是否百分比型（顶部 2px 进度线）；head：顶部标签覆盖
   * （性能在系统/Electron 范围都是当前宿主窗口帧 P95，只显示一次并标注「帧 P95」，插件范围标「任务」）。 */
  var ZU_RC_METRICS = [
    { id: "cpu", zh: "CPU", en: "CPU", icon: "cpu", scopes: ["system", "electron", "plugin"],
      unit: { system: "percent", electron: "percent", plugin: "percent" }, on: true, prio: "high", pct: { system: true, electron: true, plugin: true } },
    { id: "memory", zh: "内存", en: "Memory", icon: "memory", scopes: ["system", "electron", "plugin"],
      unit: { system: "percent", electron: "bytes", plugin: "bytes" }, on: true, prio: "high", pct: { system: true } },
    { id: "storage", zh: "存储", en: "Storage", icon: "storage", scopes: ["system", "electron", "plugin"],
      unit: { system: "bytes", electron: "bytes", plugin: "bytes" }, on: true, prio: "normal", pct: { system: true } },
    { id: "network", zh: "网络", en: "Network", icon: "network", scopes: ["system", "electron", "plugin"],
      unit: { system: "bytes/s", electron: "bytes/s", plugin: "bytes/s" }, on: true, prio: "normal", pct: {} },
    { id: "diskIo", zh: "磁盘 I/O", en: "Disk I/O", icon: "diskIo", scopes: ["system", "electron", "plugin"],
      unit: { system: "bytes/s", electron: "bytes/s", plugin: "bytes/s" }, on: false, prio: "low", pct: {} },
    { id: "gpu", zh: "GPU", en: "GPU", icon: "gpu", scopes: ["system", "electron", "plugin"],
      unit: { system: "percent", electron: "percent", plugin: "percent" }, on: false, prio: "normal", pct: { system: true } },
    { id: "temperature", zh: "温度", en: "Temperature", icon: "temperature", scopes: ["system"],
      unit: { system: "celsius" }, on: false, prio: "low", pct: {} },
    { id: "battery", zh: "电池", en: "Battery", icon: "battery", scopes: ["system"],
      unit: { system: "percent" }, on: false, prio: "low", pct: { system: true } },
    { id: "processes", zh: "进程", en: "Processes", icon: "processes", scopes: ["system", "electron", "plugin"],
      unit: { system: "count", electron: "count", plugin: "count" }, on: false, prio: "low", pct: {} },
    { id: "uptime", zh: "运行时间", en: "Uptime", icon: "uptime", scopes: ["system", "electron", "plugin"],
      unit: { system: "seconds", electron: "seconds", plugin: "seconds" }, on: false, prio: "low", pct: {} },
    { id: "performance", zh: "性能", en: "Performance", icon: "performance", scopes: ["system", "electron", "plugin"],
      unit: { system: "load", electron: "ms", plugin: "ms" }, on: false, prio: "high", pct: {},
      /* 帧值只归属窗口：system 与 electron 两个范围在顶栏合成一段「帧 P95」（值取 electron 样本）——只显示一次、
       * 不伪造双值；plugin 段标签「任务」。head 的值是 [zh, en]，消费方按语言取。 */
      frame: { scopes: ["system", "electron"], sample: "electron", head: ["帧 P95", "Frame P95"] },
      head: { electron: ["帧 P95", "Frame P95"], plugin: ["任务", "Task"] } }
  ];
  /* 观测项（16）：timer（T1）与 anchor（滚动锚点）是实验项，默认关；jump（画面跳动与左栏，v0.4.6）默认开。 */
  var ZU_RC_OBS_KEYS = ["frame", "longtask", "laf", "lafCtx", "dom", "scroll", "input", "session", "older", "switch", "pane", "browser", "internal", "jump", "timer", "anchor"];
  var ZU_RC_OBS_OFF = { timer: true, anchor: true };
  /* 宿主补丁：9 常规 + 5 实验，全部默认关。 */
  var ZU_RC_PATCH_KEYS = ["throttle", "adaptive", "switchGuard", "hidden", "bigSession", "mask", "paneSwitch", "paneHold", "refocus", "pace", "cv", "quiet", "backfill", "stormGuard"];
  var ZU_RC_PATCH_REGULAR = ["throttle", "adaptive", "switchGuard", "hidden", "bigSession", "mask", "paneSwitch", "paneHold", "refocus"];   // 前九项常规；其后五项实验永不进「均衡」
  var ZU_RC_COLLECT_SEC = [1, 3, 5, 10, 30];
  var ZU_RC_LOG_MB = [20, 50, 100, 200];
  /* 24×24 线性图标（stroke 1.7 currentColor），统一 viewBox，无 Emoji 无联网字体。 */
  /* 图标本体已迁入 00 分片 ZU_ICONS（specs/ui-design-system.md §5）：本表是其别名视图，逐键转发读取；
   * 键集合与迁移前的图标字典完全一致（不含兜底 dot），zuRcIcon 的拼接逻辑与渲染产物逐字节不变。 */
  var ZU_RC_ICONS = (function () {
    var keys = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime",
      "performance", "activity", "monitor", "app", "puzzle", "settings", "down", "up", "left", "right",
      "warning", "pin", "download", "copy", "refresh", "info", "x", "check", "grip", "layout",
      "wrench", "zap", "list", "eye", "clock", "panel", "search"];
    var view = {}, i;
    for (i = 0; i < keys.length; i++) {
      (function (k) {
        Object.defineProperty(view, k, { enumerable: true, configurable: true, get: function () { return ZU_ICONS[k]; } });
      })(keys[i]);
    }
    return view;
  })();
  function zuRcMetricDef(id) {
    for (var i = 0; i < ZU_RC_METRICS.length; i++) if (ZU_RC_METRICS[i].id === id) return ZU_RC_METRICS[i];
    return null;
  }
  function zuRcScopeDef(id) {
    for (var i = 0; i < ZU_RC_SCOPES.length; i++) if (ZU_RC_SCOPES[i].id === id) return ZU_RC_SCOPES[i];
    return ZU_RC_SCOPES[0];
  }
  function zuRcIcon(name, cls) {
    var p = ZU_RC_ICONS[name] || ZU_RC_ICONS.activity;
    return '<svg class="' + (cls ? cls : "zu-rc-ico") + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + "</svg>";
  }
  /* 注册表层面的适用性：温度/电池只对系统范围有定义；其余三元都在表内（取不到由样本 state 表达）。 */
  function zuRcApplicable(id, scope) {
    var def = zuRcMetricDef(id);
    return !!(def && def.scopes.indexOf(scope) >= 0);
  }
  function zuRcDefaultCfg() {
    var m = {}, prio = {}, order = [], patches = {}, obs = {}, i, d, k;
    for (i = 0; i < ZU_RC_METRICS.length; i++) {
      d = ZU_RC_METRICS[i];
      m[d.id] = !!d.on; prio[d.id] = d.prio; order.push(d.id);
    }
    m.mem = m.memory; m.disk = m.storage;   // 旧键别名（V1 读路径零改动）
    for (i = 0; i < ZU_RC_PATCH_KEYS.length; i++) patches[ZU_RC_PATCH_KEYS[i]] = false;
    for (i = 0; i < ZU_RC_OBS_KEYS.length; i++) obs[ZU_RC_OBS_KEYS[i]] = !ZU_RC_OBS_OFF[ZU_RC_OBS_KEYS[i]];
    return {
      schemaVersion: 2, enabled: true, skin: "C", format: "auto",
      enabledScopes: ["system", "electron", "plugin"], activeScope: "system", compareScopes: ["system", "electron"],
      metricOrder: order, metricPriority: prio,
      metrics: m, autoCollapse: true, alertPriority: true,
      intervalMs: 5000, diskIntervalMs: 60000, warnColors: true, projectVol: true, systemVol: true,
      netIntervalMs: 5000,   // 2026-11-30 起 5s（对齐 cpu 拍合并推帧）；下限 2000 保留，老配置显式存过的 2000 不重置
      ioIntervalMs: 5000, dirScanIntervalMs: 120000, gpuIntervalMs: 5000, tempIntervalMs: 10000, batteryIntervalMs: 30000,
      procNetIntervalMs: 10000,
      history: true,
      thresholds: { cpuWarn: 80, cpuCrit: 90, memWarn: 85, memCrit: 90, diskFreeWarn: 15, diskFreeCrit: 10, warnMs: 50, badMs: 100, batteryLow: 20 },
      observe: true, collectSec: 5, observations: obs,
      protectionMode: "observe", patches: patches, customPatchSnapshot: Object.assign({}, patches), throttleMs: 120,
      diagnostics: { log: false, logBudgetMB: 50, retentionDays: 14 }
    };
  }
  /* 注册表顶层 var 是否已赋值：00 分片加载期调用归一化前必须先探测（函数提升、var 赋值不提升） */
  function zuRcRegReady() { return Array.isArray(ZU_RC_METRICS) && Array.isArray(ZU_RC_SCOPES); }
  function zuRcRegNormalize(raw, strict) {
    var c = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    var dflt = zuRcDefaultCfg();
    var out = normalizeSysmonCfg(c);   // V1 键：旧值保留、clamp 规则不变
    function bool(v, dflt) { return v === 0 || v === false ? false : v === 1 || v === true ? true : dflt; }
    function clamp(v, lo, hi, dflt) { var n = Math.floor(Number(v)); return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; }
    function intv(v, lo, hi, dflt) { var n = Number(v); return isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt; }
    function obj(v) { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
    function inList(v, list, dflt) { return list.indexOf(v) >= 0 ? v : dflt; }
    var i, k, def;
    /* 指标开关：规范键优先，v1 对象只有旧键时读旧键（mem→memory、disk→storage），双键同值写回 */
    var m = obj(c.metrics), metrics = {};
    for (i = 0; i < ZU_RC_METRICS.length; i++) {
      def = ZU_RC_METRICS[i];
      var legacy = def.id === "memory" ? "mem" : def.id === "storage" ? "disk" : null;
      var v = c.metrics && c.metrics[def.id] !== undefined ? c.metrics[def.id] : legacy && m[legacy] !== undefined ? m[legacy] : undefined;
      metrics[def.id] = bool(v, def.on);
    }
    metrics.mem = metrics.memory; metrics.disk = metrics.storage;
    /* 范围：白名单去重，至少一范围；当前范围与配对随之修正（配对不重复、只剩一范围则单值） */
    var scopes = [];
    if (Array.isArray(c.enabledScopes)) {
      for (i = 0; i < c.enabledScopes.length && scopes.length < 4; i++) {
        if (ZU_RC_SCOPES.some(function (s) { return s.id === c.enabledScopes[i]; }) && scopes.indexOf(c.enabledScopes[i]) < 0) scopes.push(c.enabledScopes[i]);
      }
    }
    if (!scopes.length) scopes = Array.isArray(c.enabledScopes) ? ["system"] : dflt.enabledScopes.slice();   // 缺键取默认三范围；显式给空才退单范围
    var active = scopes.indexOf(c.activeScope) >= 0 ? c.activeScope : scopes[0];
    var pair = [];
    if (Array.isArray(c.compareScopes)) {
      for (i = 0; i < c.compareScopes.length && pair.length < 2; i++) {
        if (scopes.indexOf(c.compareScopes[i]) >= 0 && pair.indexOf(c.compareScopes[i]) < 0) pair.push(c.compareScopes[i]);
      }
    }
    for (i = 0; i < scopes.length && pair.length < 2; i++) if (pair.indexOf(scopes[i]) < 0) pair.push(scopes[i]);
    /* 排序：去重剔非法，缺项按注册表序补尾；优先级非法回注册表默认 */
    var order = [];
    if (Array.isArray(c.metricOrder)) {
      for (i = 0; i < c.metricOrder.length; i++) if (zuRcMetricDef(c.metricOrder[i]) && order.indexOf(c.metricOrder[i]) < 0) order.push(c.metricOrder[i]);
    }
    for (i = 0; i < ZU_RC_METRICS.length; i++) if (order.indexOf(ZU_RC_METRICS[i].id) < 0) order.push(ZU_RC_METRICS[i].id);
    var pr = obj(c.metricPriority), prio = {};
    for (i = 0; i < ZU_RC_METRICS.length; i++) {
      def = ZU_RC_METRICS[i];
      prio[def.id] = inList(pr[def.id], ["high", "normal", "low"], def.prio);
    }
    var th = out.thresholds, tr = obj(c.thresholds);
    var warnMs = clamp(tr.warnMs, 1, 4999, dflt.thresholds.warnMs), badMs = clamp(tr.badMs, 2, 10000, dflt.thresholds.badMs);
    if (badMs <= warnMs && !strict) badMs = Math.min(10000, warnMs + 1);   // 读入的遗留非法关系按上游同款修正；写入路径（strict）交由 zuRcSetCfg 拒绝
    th.warnMs = warnMs; th.badMs = badMs;
    th.batteryLow = clamp(tr.batteryLow, 1, 99, dflt.thresholds.batteryLow);
    var obs = {}, ob = obj(c.observations);
    for (i = 0; i < ZU_RC_OBS_KEYS.length; i++) { k = ZU_RC_OBS_KEYS[i]; obs[k] = bool(ob[k], dflt.observations[k]); }
    var patches = {}, pa = obj(c.patches);
    for (i = 0; i < ZU_RC_PATCH_KEYS.length; i++) { k = ZU_RC_PATCH_KEYS[i]; patches[k] = bool(pa[k], false); }
    var snap = {}, sn = obj(c.customPatchSnapshot);
    for (i = 0; i < ZU_RC_PATCH_KEYS.length; i++) { k = ZU_RC_PATCH_KEYS[i]; snap[k] = bool(sn[k], false); }
    var dg = obj(c.diagnostics);
    var mode = inList(c.protectionMode, ["observe", "balanced", "custom"], "observe");
    if (mode === "observe") for (i = 0; i < ZU_RC_PATCH_KEYS.length; i++) patches[ZU_RC_PATCH_KEYS[i]] = false;   // 仅观测：补丁恒关
    var collect = Number(c.collectSec);
    out = Object.assign(out, {
      schemaVersion: 2,
      /* 总开关（2026-11-29 起与状态条「系统状态」格的开关 state.show.sysmon 分开）：默认开（2026-11-30 用户决定）——
       * 显式布尔照用，缺键或其它值按开；只有显式关才关，关过一次就一直保持关。
       * 原 location 键（顶部 / 原状态栏位置）同时删除：顶栏只挂标题栏，读到的旧值一律忽略。 */
      enabled: bool(c.enabled, true),
      skin: inList(c.skin, ["A", "B", "C"], "C"),
      enabledScopes: scopes, activeScope: active, compareScopes: pair,
      metricOrder: order, metricPriority: prio, metrics: metrics,
      autoCollapse: bool(c.autoCollapse, true), alertPriority: bool(c.alertPriority, true),
      netIntervalMs: intv(c.netIntervalMs, 2000, 60000, dflt.netIntervalMs),
      ioIntervalMs: intv(c.ioIntervalMs, 2000, 60000, dflt.ioIntervalMs),
      dirScanIntervalMs: intv(c.dirScanIntervalMs, 30000, 600000, dflt.dirScanIntervalMs),
      gpuIntervalMs: intv(c.gpuIntervalMs, 3000, 60000, dflt.gpuIntervalMs),
      tempIntervalMs: intv(c.tempIntervalMs, 5000, 120000, dflt.tempIntervalMs),
      batteryIntervalMs: intv(c.batteryIntervalMs, 10000, 600000, dflt.batteryIntervalMs),
      procNetIntervalMs: intv(c.procNetIntervalMs, 10000, 60000, dflt.procNetIntervalMs),   // 应用范围的进程级网络（组 pnet）
      history: bool(c.history, true),
      observe: bool(c.observe, true),
      collectSec: ZU_RC_COLLECT_SEC.indexOf(collect) >= 0 ? collect : dflt.collectSec,
      observations: obs,
      protectionMode: mode, patches: patches, customPatchSnapshot: snap,
      throttleMs: clamp(c.throttleMs, 30, 1000, dflt.throttleMs),
      diagnostics: {
        log: bool(dg.log, false),
        logBudgetMB: ZU_RC_LOG_MB.indexOf(Number(dg.logBudgetMB)) >= 0 ? Number(dg.logBudgetMB) : dflt.diagnostics.logBudgetMB,
        retentionDays: clamp(dg.retentionDays, 1, 30, dflt.diagnostics.retentionDays)
      }
    });
    for (k in c) if (Object.prototype.hasOwnProperty.call(c, k) && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = c[k];   // 未知键保留
    delete out.location;   // 例外：「展示位置」已删除（2026-11-29），旧配置里的值不再随未知键保留下去
    return out;
  }
  function zuRcCfg() { return state.sysmonCfg; }
  /* 采集需求块：metrics 是顶部展示门，不参与采样（§D「详情有需求才采集」）——details=false
   * 只报已启用；details=true（Tooltip 打开）时总览与三范围详情 Tab 上报全部注册指标（11 个规范 id，
   * mem/disk 别名不进列表；详情面旁路顶部展示门：趋势选择器可访未启用项、详情 Tab 全指标渲染），
   * 性能 / 诊断 Tab 全部本地数据、只报已启用（不额外要求主进程采集）。
   * scopes（2026-11-30 空载治理）：details=false 且设置页不在场时只报顶栏实际展示的范围（zuRcTopScopesFor），
   * 主进程不再为未展示范围后台跑 nettop / ps 进程树 / 目录扫描；details=true 按 Tab 懒订阅（总规格 §4.2）：
   * 总览本来就全显示、恢复全部启用范围；system/electron/plugin 详情 Tab 只报该 Tab 范围叠加顶栏展示所需；
   * 性能 / 诊断 Tab 只保顶栏展示所需；⚙ 设置页打开（zuRcSetPanelOpen，三皮肤卡实值预览与「当前能力」
   * 要读全部启用范围）恒恢复全部启用范围。已知取舍：默认悬停打开的是总览 Tab，「悬停瞬间」的派生量
   * 不因此减少；从详情 Tab 离开再进别的范围要等 ≤ 一个采集周期出数。切范围 / 切 Tab 走
   * sysmonWantRecalc 重发 → syncExtras 立即补采首拍。 */
  function zuRcRcBlock(cfg, details) {
    var ids = [], i;
    var tab = details && typeof zuRcTipActiveTab === "function" ? String(zuRcTipActiveTab() || "overview") : "overview";   // Tooltip 分片缺席（切片沙箱）按总览处理（旧行为）
    var enabledOnly = !details || tab === "performance" || tab === "diagnostics";
    for (i = 0; i < ZU_RC_METRICS.length; i++) {
      if (enabledOnly && !cfg.metrics[ZU_RC_METRICS[i].id]) continue;
      ids.push(ZU_RC_METRICS[i].id);
    }
    var scopes = null;
    var panelOpen = typeof zuRcSetPanelOpen === "function" && zuRcSetPanelOpen();   // ⚙ 设置页是 V2 全范围消费者（总规格 §4.2）
    var top = typeof zuRcTopScopesFor === "function" ? zuRcTopScopesFor(cfg) : null;
    if (!top || !top.length) top = null;
    if (details || panelOpen) {
      if (panelOpen || !top || tab === "overview") scopes = cfg.enabledScopes.slice();   // 设置页 / 总览：全部启用范围
      else if (tab === "system" || tab === "electron" || tab === "plugin") {
        scopes = top.slice();   // 详情 Tab：该 Tab 范围 + 顶栏展示所需（顶栏可能与 Tab 不同范围）
        if (cfg.enabledScopes.indexOf(tab) >= 0 && scopes.indexOf(tab) < 0) scopes.push(tab);
      } else scopes = top.slice();   // performance / diagnostics：全部本地数据，只保顶栏展示所需
    } else if (top) scopes = top;
    if (!scopes || !scopes.length) scopes = cfg.enabledScopes.slice();   // 顶栏分片缺席（切片沙箱）时退回旧行为
    return {
      proto: 2, metrics: ids, scopes: scopes,
      intervals: {
        cpu: cfg.intervalMs, disk: cfg.diskIntervalMs, dirs: cfg.dirScanIntervalMs, net: cfg.netIntervalMs,
        io: cfg.ioIntervalMs, gpu: cfg.gpuIntervalMs, temp: cfg.tempIntervalMs, batt: cfg.batteryIntervalMs, pnet: cfg.procNetIntervalMs
      },
      details: !!details
    };
  }
  /* 配置写入的唯一出口：深合并已知嵌套键 → 候选归一化 → 阈值关系校验（非法不写入，回填原生效值）
   * → 持久化 → 重发订阅 → 通知监听者。 */
  function zuRcSetCfg(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, errors: [{ key: "", msg: "invalid patch" }] };
    var cur = zuRcCfg(), next = JSON.parse(JSON.stringify(cur)), k;
    var NESTED = ["metrics", "thresholds", "observations", "patches", "customPatchSnapshot", "diagnostics", "metricPriority"];
    for (k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      if (NESTED.indexOf(k) >= 0 && patch[k] && typeof patch[k] === "object" && !Array.isArray(patch[k])) {
        next[k] = Object.assign({}, next[k] || {}, patch[k]);
      } else next[k] = patch[k];
    }
    /* 预设语义：离开 custom 前存快照；切到 custom 恢复快照；切到均衡、或已在均衡再选一次都取「当前 ZCode 版本已验收常规项」
     * （v505：此前只在模式变化时取，宿主升级后残留的均衡配置再点均衡不会刷新到当前版本的集合）；仅观测恒全关。
     * 离开 custom 时调用方显式带了快照对象就以它为准（「一键还原」「恢复默认」要清空快照，切「仅观测」要保留），
     * 没带才自动存当前的补丁选择——此前无条件存，两个还原入口显式带来的全关快照被盖掉，切回自定义会把已清掉的补丁恢复出来。 */
    var toMode = patch.protectionMode;
    var snapGiven = !!(patch.customPatchSnapshot && typeof patch.customPatchSnapshot === "object" && !Array.isArray(patch.customPatchSnapshot));
    if (toMode && toMode !== cur.protectionMode) {
      if (cur.protectionMode === "custom" && !snapGiven) next.customPatchSnapshot = Object.assign({}, cur.patches);
      if (toMode === "custom") next.patches = Object.assign({}, next.customPatchSnapshot);
    }
    if (toMode === "balanced") {
      var set = typeof zuPatchBalancedSet === "function" ? zuPatchBalancedSet() : {};
      var bp = {};
      for (var bi = 0; bi < ZU_RC_PATCH_KEYS.length; bi++) bp[ZU_RC_PATCH_KEYS[bi]] = ZU_RC_PATCH_REGULAR.indexOf(ZU_RC_PATCH_KEYS[bi]) >= 0 && ZU_RC_PATCH_KEYS[bi] !== "bigSession" && set[ZU_RC_PATCH_KEYS[bi]] === true;
      next.patches = bp;
    }
    if (patch.patches && toMode === undefined && next.protectionMode !== "custom") next.protectionMode = "custom";   // 逐项改动即进入自定义
    if (next.protectionMode === "custom") next.customPatchSnapshot = Object.assign({}, next.patches);
    next = zuRcRegNormalize(next, true);
    var th = next.thresholds, errors = [];
    function bad(key, msg) { errors.push({ key: key, msg: msg }); }
    if (th.cpuWarn >= th.cpuCrit) bad("thresholds.cpuWarn", L("CPU 预警阈值必须小于危险阈值", "CPU warn threshold must be below crit threshold"));
    if (th.memWarn >= th.memCrit) bad("thresholds.memWarn", L("内存预警阈值必须小于危险阈值", "Memory warn threshold must be below crit threshold"));
    if (th.diskFreeWarn <= th.diskFreeCrit) bad("thresholds.diskFreeWarn", L("磁盘可用率预警阈值必须大于危险阈值", "Disk-free warn threshold must be above crit threshold"));
    if (th.warnMs >= th.badMs) bad("thresholds.warnMs", L("帧 P95 预警阈值必须小于危险阈值", "Frame warn threshold must be below crit threshold"));
    if (errors.length) return { ok: false, errors: errors };
    state.sysmonCfg = next;
    try { if (typeof persistSysmonCfg === "function") persistSysmonCfg(); } catch (e) { }
    try { if (typeof sysmonWantRecalc === "function") sysmonWantRecalc(true); } catch (e) { }
    if (typeof zuRcStoreNotify === "function") zuRcStoreNotify("cfg");
    return { ok: true, cfg: next };
  }
  function zuRcReasonText(reason) {
    var map = {
      "shared-process": ["与宿主共享进程，无法拆分", "Shared with the host process; cannot be isolated"],
      "no-attribution": ["本平台没有按进程的 GPU 时间数据（macOS 才有）", "No per-process GPU time data on this platform (macOS only)"],
      "no-process-traffic": ["本平台没有按进程读流量的接口（macOS 才有）", "No per-process traffic API on this platform (macOS only)"],
      "no-process-io": ["当前平台或范围没有按进程读磁盘 I/O 的实现", "No per-process disk I/O implementation for this platform or scope"],
      "no-process-tree": ["取不到 ZCode 的进程树", "Could not read the ZCode process tree"],
      "no-helper": ["读不到采样助手（需要可用的 Python 解释器与 ctypes）", "No sampling helper (needs a working Python interpreter with ctypes)"],
      "helper-mismatch": ["磁盘 I/O 助手与系统接口对不上，已停用", "Disk I/O helper mismatched the OS interface; disabled"],
      "helper-failed": ["采样助手异常退出", "Sampling helper exited abnormally"],
      "no-gpu": ["本机没有可读的 GPU 上下文", "No readable GPU contexts on this machine"],
      "scope-not-applicable": ["该范围没有这项指标", "Not applicable to this scope"],
      "no-sensor": ["本机硬件没有提供可读的传感器（不提权）", "No readable sensor is exposed by this hardware (no elevation)"],
      "fastfetch-not-installed": ["尚未安装 Fastfetch 传感器组件", "Fastfetch sensor component is not installed"],
      "integrity-failed": ["传感器组件完整性校验失败", "Sensor component integrity check failed"],
      "busy": ["传感器探测正忙，请稍候", "Sensor probe is busy"],
      "aborted": ["传感器采样已中止", "Sensor sampling was aborted"],
      "no-battery": ["本机没有电池", "No battery on this machine"],
      "no-electron": ["当前进程不是 Electron 主进程", "Not running inside the Electron main process"],
      "platform-unsupported": ["本平台不支持", "Not supported on this platform"],
      timeout: ["采集超时", "Sampling timed out"],
      "collector-error": ["采集器异常", "Collector error"],
      "store-not-found": ["未找到可验证的宿主会话存储", "No verifiable host session store"],
      "not-permitted": ["权限不足", "Permission denied"],
      "cmd-failed": ["系统命令失败", "System command failed"],
      "parse-failed": ["输出解析失败", "Failed to parse output"]
    };
    var pair = map[reason];
    return pair ? (state.lang === "en" ? pair[1] : pair[0]) : (reason || "");
  }
  function zuRcEsc(s) {
    return String(s === undefined || s === null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  /* dec=true：十进制（1000 进制，KB/MB/GB/TB）——磁盘容量专用，对齐 macOS 设置与苹果标称容量
   * （1024 进制天生差 7.4%，2026-12-04 用户反馈 mac26 对照储存空间对不上）；内存、网络与目录扫描字节仍二进制。 */
  function zuRcFmtBytes(b, dec) {
    if (typeof b !== "number" || !isFinite(b) || b < 0) return "—";
    var base = dec ? 1000 : 1024;
    var tb = base * base * base * base, gb = base * base * base, mb = base * base, kb = base;
    function t1(n) { return n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10); }
    function u(p) { return dec ? " " + p + "B" : p; }
    if (b >= tb) return t1(b / tb) + u("T");
    if (b >= gb) return t1(b / gb) + u("G");
    if (b >= mb) return t1(b / mb) + u("M");
    if (b >= kb) return t1(b / kb) + u("K");
    return Math.round(b) + "B";
  }
  function zuRcFmtBytesFull(b, dec) {
    var s = zuRcFmtBytes(b, dec);
    return s === "—" || /B$/.test(s) ? s : s.replace(/([KMGT])$/, " $1B");
  }
  function zuRcFmtRate(bps, full) { return (full ? zuRcFmtBytesFull(bps) : zuRcFmtBytes(bps)) + "/s"; }
  function zuRcFmtSec(s) {
    if (typeof s !== "number" || !isFinite(s) || s < 0) return "—";
    var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    if (d >= 1) return d + "d " + h + "h";
    if (h >= 1) return h + "h " + m + "m";
    if (m >= 1) return m + "m";
    return Math.floor(s) + "s";
  }
  function zuRcFmtMs(v) {
    if (typeof v !== "number" || !isFinite(v) || v < 0) return "—";
    return (v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)) + "ms";
  }
  function zuRcFmtInt(n) {
    if (typeof n !== "number" || !isFinite(n)) return "—";
    var s = String(Math.round(n)), out = "", i;
    for (i = 0; i < s.length; i++) {
      if (i && (s.length - i) % 3 === 0) out += ",";
      out += s.charAt(i);
    }
    return out;
  }
  /* 瞬时严重度（纯函数）：阈值边界含等号；过期 / 非 ok 样本不参与（既不冒充正常也不冒充危险）。
   * extra.freePct 供存储传入主卷可用率。 */
  function zuRcSevOf(id, scope, sample, cfg, now, extra) {
    cfg = cfg || zuRcCfg();
    var th = cfg.thresholds;
    if (!sample || sample.state !== "ok" || zuRcStale(sample, cfg, now)) return "normal";
    var v = sample.value, vals = sample.values || {};
    if (id === "cpu" && scope === "system" && typeof v === "number") return v >= th.cpuCrit ? "critical" : v >= th.cpuWarn ? "warning" : "normal";
    if (id === "memory" && scope === "system" && typeof vals.pct === "number") return vals.pct >= th.memCrit ? "critical" : vals.pct >= th.memWarn ? "warning" : "normal";
    if (id === "storage" && scope === "system" && extra && typeof extra.freePct === "number") return extra.freePct <= th.diskFreeCrit ? "critical" : extra.freePct <= th.diskFreeWarn ? "warning" : "normal";
    if (id === "performance" && scope !== "system" && typeof v === "number") return v >= th.badMs ? "critical" : v >= th.warnMs ? "warning" : "normal";
    if (id === "battery" && scope === "system" && typeof v === "number") return v <= 5 ? "critical" : v <= th.batteryLow ? "warning" : "normal";
    return "normal";
  }
  function zuRcStale(sample, cfg, now) {
    if (!sample || typeof sample.sampledAt !== "number") return false;
    var iv = sample.sampleIntervalMs || cfg.intervalMs || 5000;
    return (now === undefined ? Date.now() : now) - sample.sampledAt > Math.max(3 * iv, 20000);
  }
  /* 防抖：预警需连续 2 个不同采样时间确认才亮，危险立即生效，回落 1 拍即还原。计数按「采样拍」推进——
   * 同一 sampledAt 重复调用是幂等的（只读当前档），所以多个消费者可以各自调用。
   * 状态键 = 指标:范围（存储按项目路径再分键，项目卷换了从零起步）。 */
  var ZU_RC_SEV = {};
  var ZU_RC_SEV_RANK = { normal: 0, warning: 1, critical: 2 };
  var ZU_RC_SEV_SIG_OBJ = null, ZU_RC_SEV_SIG = "";   // 阈值签名按对象身份缓存：配置没换就不重复序列化（顶栏每个可见指标每拍都会调）
  function zuRcSevSmoothed(id, scope, sample, cfg, now, extra) {
    cfg = cfg || zuRcCfg();
    var key = id + ":" + scope + (extra && extra.key ? ":" + extra.key : "");
    var s = ZU_RC_SEV[key] || (ZU_RC_SEV[key] = { level: "normal", hits: 0, stamp: null });
    var target = zuRcSevOf(id, scope, sample, cfg, now, extra);
    var stamp = sample && sample.sampledAt;
    if (cfg.thresholds !== ZU_RC_SEV_SIG_OBJ) { ZU_RC_SEV_SIG_OBJ = cfg.thresholds; ZU_RC_SEV_SIG = JSON.stringify(cfg.thresholds); }
    var sig = ZU_RC_SEV_SIG;
    if (!sample || sample.state !== "ok") { s.level = "normal"; s.hits = 0; s.stamp = stamp || null; return "normal"; }
    if (zuRcStale(sample, cfg, now)) { s.level = "normal"; s.hits = 0; s.stamp = stamp; return "normal"; }
    if (typeof stamp === "number" && typeof s.stamp === "number" && stamp - s.stamp > Math.max(3 * (sample.sampleIntervalMs || cfg.intervalMs), 20000)) { s.level = "normal"; s.hits = 0; }
    if (typeof stamp === "number" && stamp === s.stamp) {
      if (s.sig !== sig) {
        s.hits = 0;
        if (target === "critical" || ZU_RC_SEV_RANK[target] < ZU_RC_SEV_RANK[s.level]) s.level = target;
      }
      s.sig = sig;
      return s.level;
    }
    s.sig = sig;
    s.stamp = stamp;
    if (ZU_RC_SEV_RANK[target] > ZU_RC_SEV_RANK[s.level]) {
      s.hits++;
      if (target === "critical" || s.hits >= 2) { s.level = target; s.hits = 0; }
    } else if (target !== s.level) { s.level = target; s.hits = 0; }
    else s.hits = 0;
    return s.level;
  }
  function zuRcSevReset() { ZU_RC_SEV = {}; }
