/* src/overlay/05-resmon-fastfetch.js —— 硬件传感器增强（Fastfetch 可选组件）卡片：状态机、IPC 封装
 * （zuRcFfReq）、推送接收入口（window.__zusageFastfetch）、错误短码文案与卡片渲染（zuRcFfCardHtml）。
 * 契约：fastfetch-sensor-enhancement.md（git 历史） §6（StatusSnapshot 形状与 ERROR_CODES）、§9（IPC 动作 /
 * 推送 / 旧 loader 握手）、§10、§11（UI 合同）与 A04 报告 A.1 状态矩阵。卡片只读规格 §6/§10 列出
 * 的字段，绝不自拟后端不产出的键；渲染端本地态仅保留旧 loader（restart-required）、原生确认框挂起
 * 态（installing 之前的中性「等待确认」）与最近一次无快照变化的瞬时回执提示（如 busy / user-declined）。
 * 进程级分片：顶层只声明 var/function 与安全守卫的推送挂载；跨模块调用一律在函数体内 typeof 守卫；
 * 零 setInterval、零周期进度轮询：状态在面板打开 / 切「资源监控」/ 热重注入后拉一次基线，其余靠推送。 */
  var zuRcFfSnap = null;            // 最近一次 StatusSnapshot（经 seq 单调去重；规格 §6 原样）
  var zuRcFfSeq = -1;               // 已接受的最大 seq：乱序 / 同 seq 推送丢弃
  var zuRcFfRestart = false;        // 渲染端本地态：旧 loader → component:"restart-required"
  var zuRcFfPending = null;         // { kind } 原生确认框挂起中（installing 之前的中性等待确认态）
  var zuRcFfNotice = null;          // { code, neutral } 无新快照时的瞬时操作回执提示（如 busy/cancelled/too-late）
  var zuRcFfStatusAt = 0;           // 基线拉取节流（1s；面板打开 / 切 Tab / 热重注入后至多一条）
  var zuRcFfStatusInFlight = false;
  var zuRcFfLastLive = "";          // aria-live 上次播报文本：阶段变化或下载百分比跨 10% 才更新
  var zuRcFfCopyTimer = 0;          // 复制诊断反馈定时器（dispose 清理）
  var zuRcFfCopied = false;         // 复制诊断短时反馈标记
  var zuRcFfFocusRet = null;        // Tooltip 引导打开设置前聚焦的元素（关闭面板时还原）
  var zuRcFfPushFn = null;          // 本代挂到 window.__zusageFastfetch 的函数引用（dispose 自删比对）
  var zuRcFfReqTimers = [];         // 在途 zuRcFfReq 兜底定时器集合（dispose 统一清理）

  function zuRcFfBlocked() {
    return (typeof window !== "undefined" && !!window.__zusageMobileMode) ||
      (typeof supportsFeature === "function" && !supportsFeature("systemStatus"));
  }
  function zuRcFfSaveLast() {
    try {
      if (typeof window !== "undefined" && window) {
        window.__zusageFastfetchLast = { snap: zuRcFfSnap, seq: zuRcFfSeq, restart: zuRcFfRestart };
      }
    } catch (e) { }
  }
  function zuRcFfRestoreLast() {
    try {
      if (typeof window !== "undefined" && window && window.__zusageFastfetchLast && typeof window.__zusageFastfetchLast === "object") {
        var prev = window.__zusageFastfetchLast;
        if (prev.snap && typeof prev.snap === "object") zuRcFfSnap = prev.snap;
        if (typeof prev.seq === "number" && isFinite(prev.seq)) zuRcFfSeq = prev.seq;
        if (prev.restart === true) zuRcFfRestart = true;
      }
    } catch (e) { }
  }
  function zuRcFfHasOldLoaderState() {
    try {
      var ps = typeof window !== "undefined" && window ? window.__zusagePluginState : null;
      return !!(ps && typeof ps === "object" && ps.fastfetch !== 1);
    } catch (e) { return false; }
  }

  function zuRcFfT(zh, en) { return typeof L === "function" ? L(zh, en) : zh; }
  function zuRcFfSafeCode(v) {
    if (typeof v !== "string") return "";
    var s = v.replace(/[^\x20-\x7e]/g, "");
    return s.length <= 48 ? s : s.slice(0, 48);
  }
  function zuRcFfEsc(s) {
    if (typeof zuRcEsc === "function") return zuRcEsc(s);
    return String(s === undefined || s === null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function zuRcFfFmtB(n, full) {
    if (typeof n !== "number" || !isFinite(n) || n < 0) return "";
    if (full && typeof zuRcFmtBytesFull === "function") return zuRcFmtBytesFull(n);
    if (typeof zuRcFmtBytes === "function") return zuRcFmtBytes(n);
    var mb = 1024 * 1024, kb = 1024;
    if (n >= mb) return (Math.round(n / mb * 10) / 10) + (full ? " MB" : "M");
    if (n >= kb) return (Math.round(n / kb * 10) / 10) + (full ? " KB" : "K");
    return Math.round(n) + "B";
  }

  function zuRcFfIsRestartRequired() {
    if (zuRcFfRestart === true) return true;
    if (zuRcFfHasOldLoaderState()) {
      zuRcFfRestart = true;
      zuRcFfSaveLast();
      return true;
    }
    return false;
  }
  function zuRcFfSetRestartRequired() {
    if (zuRcFfRestart) return;
    zuRcFfRestart = true;
    zuRcFfPending = null;
    zuRcFfNotice = null;
    zuRcFfSaveLast();
    zuRcFfCardSync();
  }
  function zuRcFfIsNeutralCode(code) {
    return code === "cancelled" || code === "user-declined" || code === "busy" || code === "too-late" || code === "stale-operation";
  }

  /* 错误短码 → 双语文案（覆盖规格 §6 全部 20 个 ERROR_CODES + 渲染端 timeout） */
  function zuRcFfErrText(code) {
    var map = {
      "network-timeout": ["网络超时（已自动重试仍失败）；可改用「导入官方 ZIP」（同一 SHA256 校验）", "Network timed out (auto-retried, still failing); use \"Import official ZIP\" instead (same SHA256 check)"],
      "network-failed": ["网络请求失败（已自动重试仍失败）；可改用「导入官方 ZIP」（同一 SHA256 校验）", "Network request failed (auto-retried, still failing); use \"Import official ZIP\" instead (same SHA256 check)"],
      "checksum-mismatch": ["校验失败，未运行下载文件", "Checksum mismatch; the downloaded file was never run"],
      "archive-invalid": ["压缩包无效或不符合安全校验规则", "Archive is invalid or failed safety checks"],
      "unsupported-platform": ["当前平台不支持此组件", "This component is not supported on the current platform"],
      "architecture-mismatch": ["组件架构与本机不匹配", "Component architecture does not match this machine"],
      "version-mismatch": ["版本与已批准清单不一致", "Version does not match the approved manifest"],
      "execution-failed": ["组件运行失败", "Component failed to run"],
      "permission-limited": ["权限受限，未提权执行", "Permission limited; no elevation attempted"],
      "cancelled": ["已取消", "Cancelled"],
      "user-declined": ["已取消确认", "Confirmation declined"],
      "too-late": ["已进入完成阶段，无法取消", "Already committing; too late to cancel"],
      "stale-operation": ["该操作已结束", "This operation is no longer active"],
      "busy": ["已有操作正在进行，请稍候", "Another operation is in progress"],
      "disk-space": ["磁盘空间不足", "Not enough disk space"],
      "read-only-path": ["安装目录不可写", "Install directory is not writable"],
      "integrity-failed": ["组件完整性校验失败，请重新安装或重新授权", "Integrity check failed; reinstall or re-authorize"],
      "manifest-unapproved": ["资产清单未通过审批，暂不可安装", "Asset manifest is not approved; installation is disabled"],
      "not-installed": ["组件尚未安装，请先安装", "Component is not installed yet"],
      "dependency-unavailable": ["宿主 Python 运行时不可用，无法开始安装", "Host Python runtime is unavailable; installation cannot start"],
      timeout: ["请求超时，请稍后重试", "Request timed out; please try again"]
    };
    var pair = map[code];
    if (pair) return zuRcFfT(pair[0], pair[1]);
    return zuRcFfSafeCode(code) || zuRcFfT("未知错误", "Unknown error");
  }
  function zuRcFfPlatformReasonText(reason) {
    var map = {
      "linux-hwmon": ["系统使用内置 hwmon，无需安装", "The system uses built-in hwmon; no installation needed"],
      "target-disabled": ["此架构暂未开放一键安装（原生验证中）", "One-click install is not yet enabled for this architecture (native validation pending)"],
      "os-too-old": ["系统版本低于已验证基线", "OS version is below the verified baseline"],
      "unknown-platform": ["当前平台不在支持范围内", "Current platform is not supported"],
      "manifest-unapproved": ["资产清单未通过审批，暂不可安装", "Asset manifest is not approved; installation is disabled"]
    };
    var pair = map[reason];
    if (pair) return zuRcFfT(pair[0], pair[1]);
    return zuRcFfSafeCode(reason) || zuRcFfT("当前平台不支持", "Not supported on this platform");
  }
  function zuRcFfSensorText(sensor) {
    if (sensor === "partial") {
      var cov = "";
      try {
        if (typeof zuRcStoreSample === "function") {
          var smp = zuRcStoreSample("temperature", "system");
          if (smp && typeof smp === "object") {
            if (typeof smp.coverage === "string" && smp.coverage) cov = smp.coverage;
            else if (smp.values && typeof smp.values.coverage === "string" && smp.values.coverage) cov = smp.values.coverage;
          }
        }
      } catch (e) { cov = ""; }
      if (cov === "gpu-only") return zuRcFfT("部分可用（仅 GPU，CPU 未提供）", "Partial (GPU only; CPU unavailable)");
      if (cov === "cpu-only") return zuRcFfT("部分可用（仅 CPU，GPU 未提供）", "Partial (CPU only; GPU unavailable)");
      return zuRcFfT("部分可用（仅部分传感器可读）", "Partial (only some sensors readable)");
    }
    var map = {
      available: ["全部可读", "All readable"],
      unknown: ["尚未采集", "Not sampled yet"],
      unavailable: ["硬件未提供可读温度传感器", "No readable temperature sensor exposed"],
      "permission-limited": ["权限受限（未提权）", "Permission limited (no elevation)"],
      error: ["采集异常", "Sampling error"],
      checking: ["正在检测…", "Detecting…"]
    };
    var pair = map[sensor];
    if (pair) return zuRcFfT(pair[0], pair[1]);
    return zuRcFfSafeCode(sensor) || zuRcFfT("未知", "Unknown");
  }
  /* 操作种类词：活跃操作的徽标、取消按钮按 op.kind 区分（install / update / reinstall / import）；
   * 返回 [中文名, 英文名(小写), 英文进行时] */
  function zuRcFfKindWord(kind) {
    if (kind === "update") return ["更新", "update", "Updating"];
    if (kind === "reinstall") return ["重装", "reinstall", "Reinstalling"];
    if (kind === "import") return ["导入", "import", "Importing"];
    return ["安装", "install", "Installing"];
  }
  /* 失败播报 / 失败提示用的种类词：[中文名, 英文名（首字母大写）]。
   * 已安装态下的失败只可能来自 update / reinstall / import；其它取值按更新处理（第四轮复核 R4-7：播报要与正文用同一套词） */
  function zuRcFfFailedKindWord(kind) {
    if (kind === "import") return ["导入", "Import"];
    if (kind === "reinstall") return ["重装", "Reinstall"];
    return ["更新", "Update"];
  }
  function zuRcFfPhaseBadge(phase, kind) {
    var w = zuRcFfKindWord(kind);
    var map = {
      resolving: [w[0] + "中", w[2]],
      downloading: [w[0] + "中", w[2]],
      verifying: ["校验中", "Verifying"],
      extracting: ["解压中", "Extracting"],
      testing: ["验证中", "Testing"],
      committing: ["正在完成" + w[0], "Finishing " + w[1]]
    };
    var pair = map[phase];
    return pair ? zuRcFfT(pair[0], pair[1]) : zuRcFfT(w[0] + "中", w[2]);
  }
  function zuRcFfPhaseText(phase) {
    var map = {
      resolving: ["正在解析官方发布信息…", "Resolving official release info…"],
      downloading: ["正在下载官方组件…", "Downloading the official component…"],
      verifying: ["正在校验 SHA-256 与文件完整性…", "Verifying SHA-256 and file integrity…"],
      extracting: ["正在安全解压运行文件…", "Extracting files safely…"],
      testing: ["正在验证组件版本与最小采样…", "Verifying component version and minimal sample…"],
      committing: ["正在原子提交新版本，请稍候…", "Committing the new version atomically…"]
    };
    var pair = map[phase];
    return pair ? zuRcFfT(pair[0], pair[1]) : zuRcFfT("正在处理…", "Working…");
  }
  function zuRcFfSourceText(source) {
    if (source === "managed") return zuRcFfT("插件托管", "Plugin-managed");
    if (source === "external") return zuRcFfT("系统安装 · 非插件托管", "System install · not plugin-managed");
    return "";
  }
  function zuRcFfExternalLabel(label) {
    var map = {
      "homebrew-arm": ["Homebrew (Apple Silicon)", "Homebrew (Apple Silicon)"],
      "homebrew-intel": ["Homebrew (Intel)", "Homebrew (Intel)"],
      "macports": ["MacPorts", "MacPorts"],
      "program-files": ["Program Files", "Program Files"],
      "winget": ["WinGet", "WinGet"],
      "scoop": ["Scoop", "Scoop"]
    };
    var pair = map[label];
    return pair ? zuRcFfT(pair[0], pair[1]) : (zuRcFfSafeCode(label) || zuRcFfT("系统候选", "System copy"));
  }

  /* ---------- IPC 封装：默认 8s；原生确认框类动作放宽至 120s（确认框打开期间请求挂起）。
   * 兜底定时器结算后立即 clearTimeout + unref；识别两套旧 loader 未知动作错误原文（§9）。 */
  function zuRcFfIsOldLoaderReply(res) {
    if (!res || res.ok !== false) return false;
    var err = typeof res.error === "string" ? res.error : "";
    if (/^unknown (resmon )?action/i.test(err)) return true;
    try {
      var ps = typeof window !== "undefined" && window ? window.__zusagePluginState : null;
      if (ps && typeof ps === "object" && ps.fastfetch !== 1 && !res.errorCode && err && err !== "renderer timeout") return true;
    } catch (e) { }
    return false;
  }
  function zuRcFfReq(action, payload, cb) {
    var done = typeof cb === "function" ? cb : function () { };
    if (zuRcFfBlocked()) {
      done({ ok: false, error: "feature unavailable", errorCode: "dependency-unavailable" });
      return;
    }
    if (typeof pluginRequest !== "function") {
      done({ ok: false, error: "pluginRequest unavailable", errorCode: "dependency-unavailable" });
      return;
    }
    var isLong = /^resmon-fastfetch-(install|update|reinstall|import|use-external|uninstall)$/.test(action);
    var timeoutMs = isLong ? 120000 : 8000;
    var settled = false, reqId = "", timer = null;
    function dropTimer() {
      if (timer !== null) {
        var idx = zuRcFfReqTimers.indexOf(timer);
        if (idx >= 0) zuRcFfReqTimers.splice(idx, 1);
        try { clearTimeout(timer); } catch (eC) { }
        timer = null;
      }
    }
    function finish(res) {
      if (settled) return;
      settled = true;
      dropTimer();
      done(res);
    }
    timer = setTimeout(function () {
      dropTimer();
      if (settled) return;
      if (typeof stale === "function" && stale()) { settled = true; return; }
      if (reqId && typeof forgetPluginRequest === "function") { try { forgetPluginRequest(reqId); } catch (eF) { } }
      finish({ ok: false, error: "renderer timeout", errorCode: "timeout" });
    }, timeoutMs);
    zuRcFfReqTimers.push(timer);
    if (timer && typeof timer.unref === "function") timer.unref();
    try {
      reqId = pluginRequest(action, payload || {}, function (res) {
        var r = res && typeof res === "object" ? res : { ok: false, error: "empty reply" };
        if (zuRcFfIsOldLoaderReply(r)) zuRcFfSetRestartRequired();
        finish(r);
      });
      if (!reqId && !settled) {
        finish({ ok: false, error: "request blocked", errorCode: "dependency-unavailable" });
      }
    } catch (eP) {
      finish({ ok: false, error: String((eP && eP.message) || eP) });
    }
  }

  /* 基线拉取：仅面板打开 / 切到「资源监控」/ 热重注入后拉一次，1s 节流 + 单飞，不做周期轮询 */
  function zuRcFfStatusRequest(force) {
    zuRcFfInstallPush();
    if (zuRcFfBlocked()) return;
    if (zuRcFfIsRestartRequired() || zuRcFfStatusInFlight || typeof pluginRequest !== "function") return;
    if (typeof stale === "function" && stale()) return;
    var now = Date.now();
    if (!force && zuRcFfStatusAt && now - zuRcFfStatusAt < 1000) return;
    zuRcFfStatusAt = now;
    zuRcFfStatusInFlight = true;
    zuRcFfReq("resmon-fastfetch-status", {}, function (res) {
      zuRcFfStatusInFlight = false;
      if (typeof stale === "function" && stale()) return;
      if (res && res.ok === true && res.status && typeof res.status === "object") zuRcFfOnPush(res.status);
    });
  }

  /* 推送入口：seq 单调去重（乱序 / 同 seq 丢弃）；合法推送抵达即刷新卡片子树与节流播报 */
  function zuRcFfOnPush(snap) {
    if (!snap || typeof snap !== "object" || typeof snap.component !== "string") return;
    if (typeof snap.seq !== "number" || !isFinite(snap.seq)) return;
    if (snap.seq <= zuRcFfSeq) return;
    zuRcFfSeq = snap.seq;
    zuRcFfSnap = snap;
    if (snap.component === "installing" || snap.component === "uninstalling" || snap.component === "authorizing" || (snap.operation && snap.operation.id)) zuRcFfPending = null;
    if (zuRcFfNotice && (snap.component === "installing" || snap.component === "uninstalling" || snap.component === "authorizing" || snap.component === "ready" || (snap.operation && snap.operation.id))) zuRcFfNotice = null;
    zuRcFfSaveLast();
    zuRcFfCardSync();
  }
  function zuRcFfInstallPush() {
    if (typeof window === "undefined" || !window) return;
    if (zuRcFfPushFn && window.__zusageFastfetch === zuRcFfPushFn) return;
    zuRcFfPushFn = function (snap) {
      if (typeof stale === "function" && stale()) return;
      try { zuRcFfOnPush(snap); } catch (e) { try { if (typeof FATAL !== "undefined" && FATAL) FATAL.rcFfErr = String((e && e.message) || e); } catch (e2) { } }
    };
    try { window.__zusageFastfetch = zuRcFfPushFn; } catch (eW) { }
  }
  /* Tooltip「重新检测」：单次有界探测 */
  function zuRcFfTest() {
    if (zuRcFfBlocked() || zuRcFfIsRestartRequired()) return;
    zuRcFfReq("resmon-fastfetch-test", {}, function (res) {
      if (typeof stale === "function" && stale()) return;
      if (res && res.ok === true && res.status && typeof res.status === "object") zuRcFfOnPush(res.status);
    });
  }

  /* 维护诊断只读字段（脱敏：只输出白名单短码与版本号，不含绝对路径 / URL / 外部 stdout） */
  function zuRcFfDiag() {
    var s = zuRcFfSnap;
    var p = s && s.platform && typeof s.platform === "object" ? s.platform : null;
    var op = s && s.operation && typeof s.operation === "object" ? s.operation : null;
    var last = s && s.lastOperation && typeof s.lastOperation === "object" ? s.lastOperation : null;
    return {
      component: zuRcFfIsRestartRequired() ? "restart-required" : zuRcFfSafeCode(s && s.component),
      version: zuRcFfSafeCode(s && s.version),
      pinnedVersion: zuRcFfSafeCode(s && s.pinnedVersion),
      source: zuRcFfSafeCode(s && s.source),
      sensor: zuRcFfSafeCode(s && s.sensor),
      platform: zuRcFfSafeCode(p && p.target),
      phase: zuRcFfSafeCode(op && op.phase),
      errorCode: zuRcFfSafeCode((op && op.errorCode) || (s && s.error) || (last && last.errorCode) || (zuRcFfNotice && zuRcFfNotice.code)),
      updateAvailable: !!(s && s.updateAvailable === true)
    };
  }
  function zuRcFfFocusRemember(el) { zuRcFfFocusRet = el || null; }
  function zuRcFfFocusRestore() {
    var el = zuRcFfFocusRet;
    zuRcFfFocusRet = null;
    try {
      if (el && el.isConnected && typeof el.focus === "function") el.focus();
    } catch (e) { }
  }
  function zuRcFfDispose() {
    if (zuRcFfCopyTimer) { try { clearTimeout(zuRcFfCopyTimer); } catch (e) { } zuRcFfCopyTimer = 0; }
    for (var ti = 0; ti < zuRcFfReqTimers.length; ti++) {
      try { clearTimeout(zuRcFfReqTimers[ti]); } catch (eT) { }
    }
    zuRcFfReqTimers = [];
    zuRcFfCopied = false;
    zuRcFfPending = null;
    zuRcFfNotice = null;
    zuRcFfStatusInFlight = false;
    zuRcFfFocusRet = null;
    zuRcFfLastLive = "";
    try {
      if (typeof window !== "undefined" && window && zuRcFfPushFn && window.__zusageFastfetch === zuRcFfPushFn) delete window.__zusageFastfetch;
    } catch (eD) { }
    zuRcFfPushFn = null;
  }

  /* ---------- 渲染辅助 ---------- */
  function zuRcFfMasterOff() {
    try { var c = typeof zuRcCfg === "function" ? zuRcCfg() : null; return !!(c && c.enabled === false); } catch (e) { return false; }
  }
  function zuRcFfTempOff() {
    try {
      var c = typeof zuRcCfg === "function" ? zuRcCfg() : null;
      return !(c && c.metrics && c.metrics.temperature === true);
    } catch (e) { return true; }
  }
  function zuRcFfOffTitle() {
    if (typeof zuRcSetOffMaster === "function") { try { return zuRcSetOffMaster(); } catch (e) { } }
    return zuRcFfT("主开关已关闭", "Master switch is off");
  }
  function zuRcFfBtn(act, label, opts) {
    opts = opts || {};
    var cls = "zu-rc-btn zu-rc-ff-btn" + (opts.pri ? " zu-rc-pri" : "");
    return '<button type="button" class="' + cls + '" data-zu-rc-ff-act="' + zuRcFfEsc(act) + '"' +
      (opts.cand ? ' data-zu-rc-ff-cand="' + zuRcFfEsc(opts.cand) + '"' : "") +
      (opts.disabled ? " disabled" : "") +
      (opts.title ? ' title="' + zuRcFfEsc(opts.title) + '"' : "") +
      ' aria-label="' + zuRcFfEsc(opts.aria || label) + '">' + zuRcFfEsc(label) + "</button>";
  }
  function zuRcFfBadge(txt, cls) {
    return '<span class="zu-rc-ff-badge ' + (cls || "zu-rc-ff-b-subtle") + '">' + zuRcFfEsc(txt) + "</span>";
  }
  function zuRcFfProgressHtml(op) {
    var det = op.phase === "downloading" && typeof op.totalBytes === "number" && isFinite(op.totalBytes) && op.totalBytes > 0;
    var pctTxt = "", bytesTxt = "", tryTxt = "";
    if (det) {
      var rec = typeof op.receivedBytes === "number" && isFinite(op.receivedBytes) && op.receivedBytes > 0 ? op.receivedBytes : 0;
      var pct = Math.min(100, Math.max(0, Math.round(rec / op.totalBytes * 100)));
      pctTxt = pct + "%";
      bytesTxt = zuRcFfFmtB(rec, true) + " / " + zuRcFfFmtB(op.totalBytes, true);
    } else if (op.phase === "downloading" && typeof op.receivedBytes === "number" && isFinite(op.receivedBytes) && op.receivedBytes > 0) {
      bytesTxt = zuRcFfFmtB(op.receivedBytes, true);
    }
    /* attempts 是可选字段（旧主进程不推、热文件可能先于冷文件部署）：读不到或首试不显示 */
    if (op.phase === "downloading" && typeof op.attempts === "number" && op.attempts > 1) {
      tryTxt = (pctTxt || bytesTxt ? " · " : "") + zuRcFfT("第 " + op.attempts + " 次尝试", "attempt " + op.attempts);
    }
    return '<div class="zu-rc-ff-prog' + (det ? "" : " zu-rc-ff-prog-ind") + '"><i' + (det ? ' style="width:' + pctTxt + '"' : "") + "></i></div>" +
      (pctTxt || bytesTxt ? '<div class="zu-rc-ff-meta">' + zuRcFfEsc(pctTxt + (pctTxt && bytesTxt ? " · " : "") + bytesTxt + tryTxt) + "</div>" : "");
  }
  /* 播报文本：仅在阶段/状态变化或下载百分比跨 10% 档位时改变，禁止逐字节播报（§11） */
  function zuRcFfComputeLiveMsg() {
    if (zuRcFfIsRestartRequired()) return zuRcFfT("请完全重启 ZCode 以启用硬件传感器组件接口", "Fully restart ZCode to enable the hardware sensor component interface");
    if (zuRcFfPending) {
      if (zuRcFfPending.kind === "detect") return zuRcFfT("正在检测已安装组件与传感器…", "Detecting installed components and sensors…");
      return zuRcFfT("等待确认…", "Waiting for confirmation…");
    }
    var s = zuRcFfSnap;
    if (!s) return "";
    var op = s.operation && typeof s.operation === "object" ? s.operation : null;
    if (op && op.id) {
      var msg = zuRcFfPhaseText(op.phase);
      if (op.phase === "downloading" && typeof op.totalBytes === "number" && isFinite(op.totalBytes) && op.totalBytes > 0) {
        var rec = typeof op.receivedBytes === "number" && isFinite(op.receivedBytes) && op.receivedBytes > 0 ? op.receivedBytes : 0;
        var pct10 = Math.min(100, Math.max(0, Math.floor(Math.round(rec / op.totalBytes * 100) / 10) * 10));
        msg += " " + pct10 + "%";
      }
      return msg;
    }
    if (s.component === "checking") return zuRcFfT("正在检测已安装组件与传感器…", "Detecting installed components and sensors…");
    if (s.component === "uninstalling") return zuRcFfT("正在卸载…", "Uninstalling…");
    if (s.component === "authorizing") return zuRcFfT("正在验证外部 Fastfetch…（最长约 20 秒）", "Verifying external Fastfetch… (up to ~20s)");
    if (s.component === "ready") {
      var last = s.lastOperation && typeof s.lastOperation === "object" ? s.lastOperation : null;
      if (last && last.phase === "failed") {
        var fw = zuRcFfFailedKindWord(last.kind);
        return zuRcFfT(fw[0] + "未完成：", fw[1] + " did not complete: ") + zuRcFfErrText(last.errorCode);
      }
      if (last && last.phase === "cancelled") return zuRcFfT("已取消，仍使用当前版本", "Cancelled; still using the current version");
      return zuRcFfT("Fastfetch 已安装 · ", "Fastfetch installed · ") + zuRcFfSensorText(s.sensor);
    }
    if (s.component === "failed") {
      var last2 = s.lastOperation && typeof s.lastOperation === "object" ? s.lastOperation : null;
      var code = s.error || (last2 && last2.errorCode) || "";
      if (code === "integrity-failed") return zuRcFfT("完整性异常：", "Integrity check failed: ") + zuRcFfErrText(code);
      if ((last2 && last2.phase === "cancelled") || code === "cancelled" || code === "user-declined") return zuRcFfT("安装已取消", "Installation cancelled");
      return zuRcFfT("安装失败：", "Install failed: ") + zuRcFfErrText(code);
    }
    return "";
  }
  /* 读取当前 store 温度样本作为卡片只读展示（不触发采样、不改 zuRcRcBlock；过期标明时间不冒充实时） */
  function zuRcFfReadingHtml() {
    if (typeof zuRcStoreSample !== "function") return "";
    var smp = null;
    try { smp = zuRcStoreSample("temperature", "system"); } catch (e) { smp = null; }
    if (!smp || smp.state !== "ok") return "";
    var cfg = null;
    try { cfg = typeof zuRcCfg === "function" ? zuRcCfg() : null; } catch (e2) { cfg = null; }
    var staleNow = false;
    try { staleNow = typeof zuRcStale === "function" && cfg ? zuRcStale(smp, cfg) : false; } catch (e3) { staleNow = false; }
    var vals = smp.values && typeof smp.values === "object" ? smp.values : null;
    var sensors = vals && Array.isArray(vals.sensors) ? vals.sensors : null;
    var parts = [];
    if (sensors && sensors.length) {
      for (var i = 0; i < sensors.length && i < 6; i++) {
        var it = sensors[i];
        if (!it || typeof it !== "object" || typeof it.c !== "number" || !isFinite(it.c)) continue;
        parts.push(zuRcFfEsc(it.name || (it.kind === "gpu" ? "GPU" : "CPU")) + " " + zuRcFfEsc((Math.round(it.c * 10) / 10) + "°C"));
      }
    } else if (typeof smp.value === "number" && isFinite(smp.value)) {
      var kindLbl = vals && vals.primaryKind === "gpu" ? zuRcFfT("GPU 温度", "GPU temperature") : zuRcFfT("CPU 温度", "CPU temperature");
      parts.push(zuRcFfEsc(kindLbl + " " + (Math.round(smp.value * 10) / 10) + "°C"));
    }
    if (!parts.length) return "";
    var ageNote = "";
    if (staleNow && typeof smp.sampledAt === "number" && isFinite(smp.sampledAt)) {
      var sec = Math.max(0, Math.round((Date.now() - smp.sampledAt) / 1000));
      ageNote = " · " + zuRcFfT("已过期（" + sec + "s 前）", "stale (" + sec + "s ago)");
    }
    return '<div class="zu-rc-ff-reading">' + parts.join(" · ") + zuRcFfEsc(ageNote) + "</div>";
  }

  /* 卡片内容 HTML（不含外层容器与 aria-live 节点，供首帧渲染与原地刷新共享） */
  function zuRcFfContentHtml() {
    var s = zuRcFfSnap;
    var p = s && s.platform && typeof s.platform === "object" ? s.platform : null;
    var op = s && s.operation && typeof s.operation === "object" ? s.operation : null;
    var last = s && s.lastOperation && typeof s.lastOperation === "object" ? s.lastOperation : null;
    var masterOff = zuRcFfMasterOff();
    var offTitle = masterOff ? zuRcFfOffTitle() : "";
    var icon = typeof zuRcIcon === "function" ? zuRcIcon("temperature", "zu-rc-ico") : "";
    var headPrefix = '<div class="zu-rc-ff-head"><span class="zu-rc-ff-title"><span class="zu-rc-ff-ico">' + icon + '</span><span class="zu-rc-ff-name">Fastfetch</span></span>';
    var btn = function (act, label, opts) {
      opts = opts || {};
      var dis = !!(masterOff || opts.disabled);
      var title = opts.disabled && opts.title ? opts.title : (masterOff ? offTitle : (opts.title || ""));
      return zuRcFfBtn(act, label, Object.assign({}, opts, { disabled: dis, title: title }));
    };
    var noticeHtml = "";
    if (zuRcFfNotice && zuRcFfNotice.code) {
      noticeHtml = '<div class="zu-rc-ff-notice' + (zuRcFfNotice.neutral ? "" : " zu-rc-ff-notice-warn") + '">' +
        zuRcFfEsc(zuRcFfErrText(zuRcFfNotice.code)) + "</div>";
    }
    var copyFeedback = zuRcFfCopied ? '<span class="zu-rc-ff-meta">' + zuRcFfEsc(zuRcFfT("已复制诊断摘要", "Diagnostics copied")) + "</span>" : "";

    /* #19 旧 loader（§9 握手；渲染端本地态） */
    if (zuRcFfIsRestartRequired()) {
      return headPrefix + zuRcFfBadge(zuRcFfT("需重启", "Restart required"), "zu-rc-ff-b-warn") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("请完全重启 ZCode 以启用硬件传感器组件接口", "Fully restart ZCode to enable the hardware sensor component interface")) + "</div></div>" +
        '<div class="zu-rc-ff-btns">' +
        btn("detect", zuRcFfT("检测已有 Fastfetch", "Detect existing Fastfetch"), { disabled: true, title: zuRcFfT("需完全重启 ZCode", "Fully restart ZCode first") }) +
        "</div>";
    }

    var hasOp = !!(op && op.id);
    /* 本地检测中或原生确认框挂起态（installing / operation 之前的中性态；取消框回到原态） */
    if (zuRcFfPending && !hasOp) {
      if (zuRcFfPending.kind === "detect") {
        return headPrefix + zuRcFfBadge(zuRcFfT("检测中", "Detecting"), "zu-rc-ff-b-info") + "</div>" +
          '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("正在检测已安装组件与传感器…", "Detecting installed components and sensors…")) + "</div>" +
          '<div class="zu-rc-ff-prog zu-rc-ff-prog-ind"><i></i></div>' + noticeHtml + "</div>" +
          '<div class="zu-rc-ff-btns">' + btn("detect", zuRcFfT("检测已有 Fastfetch", "Detect existing Fastfetch"), { disabled: true }) + "</div>";
      }
      return headPrefix + zuRcFfBadge(zuRcFfT("等待确认", "Waiting for confirmation"), "zu-rc-ff-b-subtle") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("等待确认… 请在弹出的系统确认框中选择。", "Waiting for confirmation… Choose an option in the system dialog.")) + "</div>" +
        '<div class="zu-rc-ff-prog zu-rc-ff-prog-ind"><i></i></div></div>';
    }

    var comp = s ? s.component : "checking";

    /* #4-#9 活跃操作（任意 component，只要 operation 非空即渲染进度/阶段/取消并禁用互斥按钮） */
    if (hasOp) {
      var cDis = op.phase === "committing" || op.cancellable === false;
      var opW = zuRcFfKindWord(op.kind);
      var cTitle = op.phase === "committing" ? zuRcFfT("正在完成" + opW[0] + "，已不可取消", "Committing; cannot cancel now") : "";
      return headPrefix + zuRcFfBadge(zuRcFfPhaseBadge(op.phase, op.kind), "zu-rc-ff-b-info") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfPhaseText(op.phase)) + "</div>" +
        zuRcFfProgressHtml(op) + noticeHtml + "</div>" +
        '<div class="zu-rc-ff-btns">' +
        btn("cancel", zuRcFfT("取消" + opW[0], "Cancel"), { disabled: cDis, title: cTitle, aria: zuRcFfT("取消" + opW[0], "Cancel " + opW[1]) }) +
        "</div>";
    }

    /* #18 不支持平台 / Linux hwmon */
    if (comp === "unsupported") {
      var reason = (p && p.reason) || "";
      var line = reason === "linux-hwmon"
        ? zuRcFfT("系统使用内置 hwmon，无需安装", "The system uses built-in hwmon; no installation needed")
        : zuRcFfT("当前平台不支持一键安装：", "One-click install is not supported on this platform: ") + zuRcFfPlatformReasonText(reason);
      return headPrefix + zuRcFfBadge(zuRcFfT("平台说明", "Platform note"), "zu-rc-ff-b-subtle") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(line) + "</div></div>";
    }

    /* #2 检测中（或尚未收到首条基线） */
    if (comp === "checking") {
      return headPrefix + zuRcFfBadge(zuRcFfT("检测中", "Detecting"), "zu-rc-ff-b-info") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("正在检测已安装组件与传感器…", "Detecting installed components and sensors…")) + "</div>" +
        '<div class="zu-rc-ff-prog zu-rc-ff-prog-ind"><i></i></div>' + noticeHtml + "</div>" +
        '<div class="zu-rc-ff-btns">' + btn("detect", zuRcFfT("检测已有 Fastfetch", "Detect existing Fastfetch"), { disabled: true }) + "</div>";
    }

    /* 卸载中 / 外部授权验证中（后端新瞬态，operation 为 null） */
    if (comp === "uninstalling") {
      return headPrefix + zuRcFfBadge(zuRcFfT("卸载中", "Uninstalling"), "zu-rc-ff-b-info") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("正在卸载…", "Uninstalling…")) + "</div>" +
        '<div class="zu-rc-ff-prog zu-rc-ff-prog-ind"><i></i></div>' + noticeHtml + "</div>";
    }
    if (comp === "authorizing") {
      return headPrefix + zuRcFfBadge(zuRcFfT("验证中", "Authorizing"), "zu-rc-ff-b-info") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("正在验证外部 Fastfetch…（最长约 20 秒）", "Verifying external Fastfetch… (up to ~20s)")) + "</div>" +
        '<div class="zu-rc-ff-prog zu-rc-ff-prog-ind"><i></i></div>' + noticeHtml + "</div>";
    }

    /* 外部候选列表渲染辅助（external-found 与 failed 共用） */
    var renderExtCands = function (list) {
      var out = "";
      if (!Array.isArray(list)) return out;
      for (var ci = 0; ci < list.length && ci < 8; ci++) {
        var cd = list[ci];
        if (!cd || typeof cd !== "object") continue;
        var cid = zuRcFfSafeCode(cd.candidateId);
        if (!cid) continue;
        out += '<div class="zu-rc-ff-cand"><span class="zu-rc-ff-meta">' + zuRcFfEsc(zuRcFfExternalLabel(cd.label)) + "</span>" +
          btn("use-external", zuRcFfT("授权使用系统版本", "Authorize system install"), { cand: cid, aria: zuRcFfT("授权使用系统版本：", "Authorize system install: ") + zuRcFfExternalLabel(cd.label) }) +
          "</div>";
      }
      return out;
    };
    var cancelNoticeHtml = (!noticeHtml && last && last.phase === "cancelled")
      ? '<div class="zu-rc-ff-notice">' + zuRcFfEsc(zuRcFfT("已取消", "Cancelled")) + "</div>" : "";

    /* #17 安装失败 / 完整性异常 / 取消 */
    if (comp === "failed") {
      var fCode = s.error || (last && last.errorCode) || "";
      var isIntegrity = fCode === "integrity-failed";
      var isCancel = !isIntegrity && ((last && last.phase === "cancelled") || fCode === "cancelled" || fCode === "user-declined");
      var isBusy = !isIntegrity && fCode === "busy";
      var bTxt = isIntegrity ? zuRcFfT("完整性异常", "Integrity check failed")
        : isCancel ? zuRcFfT("已取消", "Cancelled")
        : isBusy ? zuRcFfT("操作忙", "Busy")
        : zuRcFfT("安装失败", "Install failed");
      var bCls = isCancel || isBusy ? "zu-rc-ff-b-subtle" : "zu-rc-ff-b-danger";
      var fCandHtml = renderExtCands(s.external);
      var fBtns = btn("retry-install", zuRcFfT("重试安装", "Retry install"), { pri: true }) +
        btn("import", zuRcFfT("导入官方 ZIP", "Import official ZIP")) +
        (s.source === "external" ? btn("revoke", zuRcFfT("取消授权", "Revoke authorization"), { title: zuRcFfT("只删除授权指针，不动外部文件", "Only removes the authorization pointer; external files are untouched") }) : "") +
        (isCancel || isIntegrity ? btn("detect", zuRcFfT("检测已有 Fastfetch", "Detect existing Fastfetch")) : "") +
        (isCancel ? "" : btn("copy-diag", zuRcFfT("复制诊断", "Copy diagnostics")));
      return headPrefix + zuRcFfBadge(bTxt, bCls) + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfErrText(fCode)) + "</div>" + fCandHtml + noticeHtml + "</div>" +
        '<div class="zu-rc-ff-btns">' + fBtns + copyFeedback + "</div>";
    }

    /* #3 发现外部系统版本 */
    if (comp === "external-found") {
      var candHtml = renderExtCands(s.external);
      var extBtns = btn("install", zuRcFfT("安装插件托管版本", "Install managed copy"), { pri: true }) +
        btn("import", zuRcFfT("导入官方 ZIP", "Import official ZIP"));
      return headPrefix + zuRcFfBadge(zuRcFfT("发现系统版本", "System copy found"), "zu-rc-ff-b-warn") + "</div>" +
        '<div class="zu-rc-ff-body"><div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("系统安装 · 非插件托管。使用外部程序前需你确认，插件不会修改或删除外部文件。", "System install · not plugin-managed. Using an external program requires your confirmation; this plugin never modifies or deletes external files.")) + "</div>" +
        candHtml + cancelNoticeHtml + noticeHtml + "</div>" +
        '<div class="zu-rc-ff-btns">' + extBtns + "</div>";
    }

    /* #1 未安装（absent） */
    if (comp === "absent") {
      var platTarget = zuRcFfSafeCode(p && (p.target || (p.os && p.arch ? p.os + "-" + p.arch : p.os || "")));
      var pinVer = zuRcFfSafeCode(s.pinnedVersion);
      var bytesTxt = s.asset && typeof s.asset.bytes === "number" && s.asset.bytes > 0 ? zuRcFfFmtB(s.asset.bytes, true) : "";
      var metaParts = [platTarget, pinVer, bytesTxt].filter(Boolean);
      var noAsset = !(s.asset && typeof s.asset === "object");
      var platBad = !!(p && p.supported === false);
      var unapproved = s.error === "manifest-unapproved" || (p && p.reason === "manifest-unapproved");
      var instDis = noAsset || platBad || unapproved;
      var instTitle = unapproved ? zuRcFfErrText("manifest-unapproved")
        : platBad ? zuRcFfPlatformReasonText(p && p.reason)
        : noAsset ? zuRcFfT("当前平台没有已批准的安装资产", "No approved install asset for this platform") : "";
      var body = '<div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("可读取设备支持的 CPU/GPU 温度；部分硬件无法提供读数。按需安装，不需要包管理器或管理员权限。", "Reads supported CPU/GPU temperatures; some hardware does not expose readings. Installed on demand; no package manager or administrator rights needed.")) + "</div>";
      if (metaParts.length) body += '<div class="zu-rc-ff-meta">' + zuRcFfEsc(metaParts.join(" · ")) + "</div>";
      if (p && p.os === "win32") body += '<div class="zu-rc-ff-meta">' + zuRcFfEsc(zuRcFfT("CPU 温度可能来自 ACPI 温区；不安装驱动或自动提权。", "CPU temperature may come from ACPI thermal zones; no driver install or elevation.")) + "</div>";
      if (instDis && instTitle) body += '<div class="zu-rc-ff-meta">' + zuRcFfEsc(instTitle) + "</div>";
      var abBtns = btn("install", zuRcFfT("一键安装 Fastfetch", "Install Fastfetch"), { pri: true, disabled: instDis, title: instTitle }) +
        btn("import", zuRcFfT("导入官方 ZIP", "Import official ZIP"), { disabled: unapproved, title: unapproved ? instTitle : "" }) +
        btn("detect", zuRcFfT("检测已有 Fastfetch", "Detect existing Fastfetch"));
      return headPrefix + zuRcFfBadge(zuRcFfT("未安装", "Not installed"), "zu-rc-ff-b-subtle") + "</div>" +
        '<div class="zu-rc-ff-body">' + body + cancelNoticeHtml + noticeHtml + "</div>" +
        '<div class="zu-rc-ff-btns">' + abBtns + "</div>";
    }

    /* #10-#16 已安装（ready，含更新/重装失败保留 ready） */
    var isExt = s.source === "external";
    var updateFailed = !!(last && last.phase === "failed");
    var warnSensor = s.sensor === "permission-limited" || s.sensor === "error";
    var rBadgeCls = (warnSensor || updateFailed) ? "zu-rc-ff-b-warn" : "zu-rc-ff-b-ok";
    var srcTxt = zuRcFfSourceText(s.source);
    var verStr = zuRcFfSafeCode(s.version) || "—";
    var tempOff = zuRcFfTempOff();
    var rBody = '<div class="zu-rc-ff-meta">' + zuRcFfEsc(zuRcFfT("当前版本 ", "Version ") + verStr + (srcTxt ? " · " + srcTxt : "")) + "</div>";
    if (!tempOff) rBody += zuRcFfReadingHtml();
    var sensorLine = zuRcFfT("传感器：", "Sensors: ") + zuRcFfSensorText(s.sensor);
    if (s.sensor === "error" && s.error) {
      sensorLine += zuRcFfT("（", " (") + zuRcFfErrText(s.error) + zuRcFfT("）", ")");
    }
    rBody += '<div class="zu-rc-ff-line">' + zuRcFfEsc(sensorLine) + "</div>";
    if (s.elevated === true) {
      rBody += '<div class="zu-rc-ff-meta">' + zuRcFfEsc(zuRcFfT("管理员权限下仅采集 GPU 温度（不加载驱动模块）。", "Under administrator rights only GPU temperatures are sampled (driver modules are avoided).")) + "</div>";
    }
    if (updateFailed) {
      var fk = zuRcFfFailedKindWord(last.kind);
      rBody += '<div class="zu-rc-ff-notice zu-rc-ff-notice-warn">' +
        zuRcFfEsc(zuRcFfT(fk[0] + "未完成，仍使用 " + verStr + "（" + zuRcFfErrText(last.errorCode) + "）",
          fk[1] + " did not complete; still using " + verStr + " (" + zuRcFfErrText(last.errorCode) + ")")) + "</div>";
    }
    var enableTempBtn = "";
    if (tempOff) {
      rBody += '<div class="zu-rc-ff-line">' + zuRcFfEsc(zuRcFfT("已安装，开启温度监控后采样", "Installed; turn on temperature monitoring to sample")) + "</div>";
      enableTempBtn = btn("enable-temp", zuRcFfT("开启温度监控", "Enable temperature monitoring"), { pri: true });
    }
    var rBtns = enableTempBtn + btn("test", zuRcFfT("重新检测", "Re-detect"));
    if (isExt) {
      rBtns += btn("install", zuRcFfT("改用托管版本", "Switch to managed copy")) +
        btn("revoke", zuRcFfT("取消授权", "Revoke authorization"), { title: zuRcFfT("只删除授权指针，不动外部文件", "Only removes the authorization pointer; external files are untouched") });
    } else {
      if (updateFailed) {
        /* 导入失败不渲染「重试更新」：用户的动作是导入，旁边的「导入官方 ZIP」就是重试入口 */
        var retryAct = last.kind === "reinstall" ? "reinstall" : "update";
        var retryLbl = last.kind === "reinstall" ? zuRcFfT("重试重装", "Retry reinstall") : zuRcFfT("重试更新", "Retry update");
        rBtns += (last.kind === "import" ? "" : btn(retryAct, retryLbl)) + btn("import", zuRcFfT("导入官方 ZIP", "Import official ZIP")) + btn("copy-diag", zuRcFfT("复制诊断", "Copy diagnostics"));
      }
      if (!updateFailed || last.kind !== "reinstall") rBtns += btn("reinstall", zuRcFfT("重新安装", "Reinstall"));
      rBtns += btn("uninstall", zuRcFfT("卸载", "Uninstall"));
      if (s.updateAvailable === true && (!updateFailed || last.kind !== "update")) {
        rBtns += btn("update", zuRcFfT("更新至 v", "Update to v") + (zuRcFfSafeCode(s.pinnedVersion) || ""), { pri: !enableTempBtn });
      }
    }
    return headPrefix + zuRcFfBadge(zuRcFfT("已安装", "Installed"), rBadgeCls) + "</div>" +
      '<div class="zu-rc-ff-body">' + rBody + cancelNoticeHtml + noticeHtml + "</div>" +
      '<div class="zu-rc-ff-btns">' + rBtns + copyFeedback + "</div>";
  }

  /* 卡片完整 HTML（移动远控页或不支持 systemStatus 返回 ""） */
  function zuRcFfCardHtml() {
    if (zuRcFfBlocked()) return "";
    zuRcFfInstallPush();
    var liveMsg = zuRcFfComputeLiveMsg();
    if (liveMsg) zuRcFfLastLive = liveMsg;
    return '<div class="zu-settings-card zu-rc-card zu-rc-ff-card" data-zu-rc-ff-card tabindex="-1">' +
      '<div class="zu-rc-ff-content" data-zu-rc-ff-content>' + zuRcFfContentHtml() + "</div>" +
      '<div class="zu-rc-ff-live" data-zu-rc-ff-live role="status" aria-live="polite" aria-atomic="true">' + zuRcFfEsc(liveMsg) + "</div>" +
      "</div>";
  }

  /* 卡片原地刷新：只更新 [data-zu-rc-ff-content]，绝不重建「资源监控」Tab、不夺走外部输入框焦点与滚动位置；
   * 若焦点在卡内按钮上则原地恢复同 action 按钮焦点；[data-zu-rc-ff-live] 仅在阶段/10% 档位变化时更新。 */
  function zuRcFfCardSync() {
    if (typeof document === "undefined" || !document.querySelector) return;
    var card = null;
    try { card = document.querySelector("[data-zu-rc-ff-card]"); } catch (e) { return; }
    if (!card) return;
    var content = null, liveEl = null;
    try {
      content = card.querySelector("[data-zu-rc-ff-content]");
      liveEl = card.querySelector("[data-zu-rc-ff-live]");
    } catch (eQ) { }
    var html = "";
    try { html = zuRcFfContentHtml(); } catch (e2) { return; }
    var focusAct = "", focusCand = "", inCard = false;
    try {
      var act = document.activeElement;
      if (act && typeof card.contains === "function" && card.contains(act)) {
        inCard = true;
        if (act.getAttribute) {
          focusAct = act.getAttribute("data-zu-rc-ff-act") || "";
          focusCand = act.getAttribute("data-zu-rc-ff-cand") || "";
        }
      }
    } catch (eF) { }
    if (content) {
      if (content.__zuFfSig !== html) {
        try {
          content.innerHTML = html;
          content.__zuFfSig = html;
        } catch (eSet) { }
      }
    } else if (card.__zuFfSig !== html) {
      try {
        card.innerHTML = '<div class="zu-rc-ff-content" data-zu-rc-ff-content>' + html + "</div>" +
          '<div class="zu-rc-ff-live" data-zu-rc-ff-live role="status" aria-live="polite" aria-atomic="true"></div>';
        card.__zuFfSig = html;
        liveEl = card.querySelector ? card.querySelector("[data-zu-rc-ff-live]") : null;
      } catch (eSet2) { }
    }
    var liveMsg = zuRcFfComputeLiveMsg();
    if (liveEl && liveMsg !== zuRcFfLastLive) {
      zuRcFfLastLive = liveMsg;
      try { liveEl.textContent = liveMsg; } catch (eL) { }
    }
    if (inCard) {
      try {
        var nextBtn = null;
        if (focusAct && card.querySelector) {
          var sel = '[data-zu-rc-ff-act="' + focusAct.replace(/"/g, "") + '"]' + (focusCand ? '[data-zu-rc-ff-cand="' + focusCand.replace(/"/g, "") + '"]' : "");
          nextBtn = card.querySelector(sel);
        }
        if (nextBtn && !nextBtn.disabled && typeof nextBtn.focus === "function") nextBtn.focus();
        else if (typeof card.focus === "function") card.focus();
      } catch (eFr) { }
    }
  }

  /* ---------- 点击委托（由 zuRcSetClick 转发）---------- */
  function zuRcFfClick(btnEl) {
    if (!btnEl || btnEl.disabled) return true;
    if (zuRcFfBlocked()) return true;
    var act = btnEl.getAttribute ? btnEl.getAttribute("data-zu-rc-ff-act") : "";
    if (!act) return true;
    var s = zuRcFfSnap;
    var op = s && s.operation && typeof s.operation === "object" ? s.operation : null;
    var markPending = function (kind) {
      zuRcFfNotice = null;
      zuRcFfPending = { kind: kind };
      zuRcFfCardSync();
    };
    var onReply = function (res) {
      if (typeof stale === "function" && stale()) { zuRcFfPending = null; return; }
      zuRcFfPending = null;
      if (res && res.ok === true) {
        zuRcFfNotice = null;
        if (res.status && typeof res.status === "object") zuRcFfOnPush(res.status);
        else zuRcFfStatusRequest(true);
      } else if (res && res.ok === false && !zuRcFfRestart) {
        var code = zuRcFfSafeCode(res.errorCode);
        if (code) zuRcFfNotice = { code: code, neutral: zuRcFfIsNeutralCode(code) };
      }
      zuRcFfCardSync();
    };
    if (act === "install" || act === "retry-install") { markPending("install"); zuRcFfReq("resmon-fastfetch-install", {}, onReply); return true; }
    if (act === "update") { markPending("update"); zuRcFfReq("resmon-fastfetch-update", {}, onReply); return true; }
    if (act === "reinstall") { markPending("reinstall"); zuRcFfReq("resmon-fastfetch-reinstall", {}, onReply); return true; }
    if (act === "import") { markPending("import"); zuRcFfReq("resmon-fastfetch-import", {}, onReply); return true; }
    if (act === "use-external") {
      var cand = btnEl.getAttribute("data-zu-rc-ff-cand") || "";
      if (!cand) return true;
      markPending("use-external");
      zuRcFfReq("resmon-fastfetch-use-external", { candidateId: String(cand).slice(0, 64) }, onReply);
      return true;
    }
    if (act === "uninstall" || act === "revoke") { markPending("uninstall"); zuRcFfReq("resmon-fastfetch-uninstall", {}, onReply); return true; }
    if (act === "cancel") {
      if (!op || !op.id) return true;
      zuRcFfReq("resmon-fastfetch-cancel", { operationId: String(op.id).slice(0, 64) }, function (res) {
        if (typeof stale === "function" && stale()) return;
        if (res && res.ok === true) {
          zuRcFfNotice = { code: "cancelled", neutral: true };
          zuRcFfStatusRequest(true);
        } else if (res && res.ok === false && !zuRcFfRestart) {
          var code = zuRcFfSafeCode(res.errorCode);
          if (code) zuRcFfNotice = { code: code, neutral: zuRcFfIsNeutralCode(code) };
          if (code === "too-late") zuRcFfStatusRequest(true);
        }
        zuRcFfCardSync();
      });
      return true;
    }
    if (act === "detect") { markPending("detect"); zuRcFfReq("resmon-fastfetch-detect", {}, onReply); return true; }
    if (act === "test") { zuRcFfNotice = null; zuRcFfReq("resmon-fastfetch-test", {}, onReply); return true; }
    if (act === "enable-temp") {
      try { if (typeof zuRcSetCfg === "function") zuRcSetCfg({ metrics: { temperature: true } }); } catch (eC) { }
      zuRcFfCardSync();
      return true;
    }
    if (act === "copy-diag") {
      var d = zuRcFfDiag(), parts = [];
      if (d.component) parts.push("component=" + d.component);
      if (d.version) parts.push("version=" + d.version);
      if (d.pinnedVersion) parts.push("pinned=" + d.pinnedVersion);
      if (d.source) parts.push("source=" + d.source);
      if (d.sensor) parts.push("sensor=" + d.sensor);
      if (d.platform) parts.push("platform=" + d.platform);
      if (d.phase) parts.push("phase=" + d.phase);
      if (d.errorCode) parts.push("error=" + d.errorCode);
      try {
        var nav = typeof navigator !== "undefined" ? navigator : null;
        if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") nav.clipboard.writeText(parts.join("; "));
      } catch (eB) { }
      zuRcFfCopied = true;
      if (zuRcFfCopyTimer) { try { clearTimeout(zuRcFfCopyTimer); } catch (eT) { } }
      zuRcFfCopyTimer = setTimeout(function () { zuRcFfCopyTimer = 0; zuRcFfCopied = false; zuRcFfCardSync(); }, 1800);
      if (zuRcFfCopyTimer && typeof zuRcFfCopyTimer.unref === "function") zuRcFfCopyTimer.unref();
      zuRcFfCardSync();
      return true;
    }
    return true;
  }

  /* 顶层安全恢复热重载交接态并挂载推送入口（不读 mobileMode / stale，不启定时器；切片沙箱无 window 时静默跳过） */
  if (typeof window !== "undefined" && window) {
    zuRcFfRestoreLast();
    zuRcFfInstallPush();
  }
