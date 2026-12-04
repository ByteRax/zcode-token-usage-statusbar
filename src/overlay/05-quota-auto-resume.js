  /* ---------- v603 套餐限额恢复自动续跑（specs/quota-auto-resume.md） ----------
   * 会话因 5 小时套餐限额中断（宿主横幅 data-testid="v4-session-quota-banner"）时记录该
   * 会话与横幅里的重置时间；到点（resetAt+90s）确认额度恢复后，在同一会话输入框填入固定
   * 续跑文案并点击发送键，只发一次。默认关（localStorage zusage3.autoResume 仅显式 "1"
   * 开），关闭时零足迹：不挂观察器、不挂定时器、不发请求。
   * 纯 DOM + 进程级 state.data.quota，不进实例闭包：region=从横幅上溯找到的含
   * v4-composer-input 的节点，sid 读宿主自有 data-session-id（与渲染桥 scope 属性同节点，
   * 不依赖桥补装）。发送复用 v108 压缩兜底通道的官方 E2E 输入桥（Lexical 直写 DOM 不进
   * EditorState，唯一官方写通道）+ v4-composer-send click，门控全部前置到 setText 之前
   * （拒绝不留残迹，同 v110 纪律）。恢复确认读 state.data.quota.sources 派生视图的
   * fiveHour 窗口（01-normalizers 归一化产物，与额度 chip tooltip 同源），刷新经既有
   * quota-refresh action（绕 TTL 与软冻结）；拿不到窗口按宿主横幅时间放行（重置时间是
   * 宿主自己的执行时刻，quota 确认只是防早发的冗余校验）。
   * 本分片顶层零副作用（与 05-task-background-running 同纪律）：由 spawnInstance 末尾
   * 幂等启动；周期工作一律 setTimeout 自续约（结算即清句柄并 unref），不新增任何
   * interval 类定时器（statusRotator 具名切片区段对周期定时器形状有全源计数契约）；
   * 换代（stale）后旧链下一拍自停并断开观察器。
   * 无 body 级浮层、无样式表，不涉 no-drag 四处登记。inject-main、快照协议、Python 零改动。 */
  var ZU_QR_BANNER_SEL = '[data-testid="v4-session-quota-banner"]';
  var ZU_QR_INPUT_SEL = '[data-testid="v4-composer-input"]';
  var ZU_QR_STOP_SEL = '[data-testid="v4-stop"]';
  var ZU_QR_SEND_SEL = '[data-testid="v4-composer-send"]';
  var ZU_QR_POLL_MS = 30000;          // 到期轮询节奏（隐藏窗口被节流到约 1 分钟粒度属预期）
  var ZU_QR_DEBOUNCE_MS = 400;        // 横幅出现/消失的观察去抖
  var ZU_QR_FIRE_BUFFER_MS = 90000;   // 宿主重置边界缓冲
  var ZU_QR_RETRY_MS = 120000;        // 未恢复/通道暂不可用的重试间隔
  var ZU_QR_MAX_ATTEMPTS = 3;         // 到点后最多尝试次数（含首次）
  var ZU_QR_COOLDOWN_MS = 1800000;    // 自动续跑后同会话冷却（防循环）
  var ZU_QR_EARLY_MS = 300000;        // 提前续跑的最短挂起时长（额度数据管道至少一轮刷新后才有可信读数）
  var ZU_QR_WIN_MATCH_MS = 900000;    // fiveHour 窗口与记录重置时刻的匹配带宽
  var ZU_QR_WIN_AHEAD_MS = 300000;    // 窗口重置时刻前移超过该值也算恢复
  var ZU_QR_STALE_PEND_MS = 600000;   // 读回持久化条目时 resetAt 已过期超过该值即丢弃
  var ZU_QR_KEEP_MS = 1800000;        // 已终结条目（已发送/已放弃）在 tooltip 上的保留时长
  var ZU_QR_LS_PREF = "zusage3.autoResume";
  var ZU_QR_LS_PEND = "zusage3.autoResumePend";
  var zuQarTimer = 0, zuQarDeb = 0, zuQarObs = null;
  var zuQarEntries = [];              // {sid, resetAt, recordedAt, attempts, nextTryAt, st, region, earlyAttempts, earlyNext, earlyDone}（early 三字段进程内，不落镜像）
  var zuQarLastFire = {};             // sid → 发送时刻（冷却与 tooltip「已发送」共用）

  function zuQarEnabled() {
    try {
      return typeof localStorage === "object" && localStorage && localStorage.getItem(ZU_QR_LS_PREF) === "1";
    } catch (e) { return false; }
  }
  /* ⚙ 行入口：写偏好并即时武装/停火。关闭不清 localStorage 挂起镜像——重开按 §6 读回。 */
  function zuQarSetPref(on) {
    try { localStorage.setItem(ZU_QR_LS_PREF, on ? "1" : "0"); } catch (e) { }
    if (on) zuQarBoot(); else zuQarStop();
  }
  function zuQarFail() {
    FATAL.qrErr = (FATAL.qrErr || 0) + 1;   // 计数与最近异常串分离（qrErrLast），消费方按数字判读
  }
  /* 横幅文案 → 重置时刻毫秒（本地时区）。只认宿主 v4 文案「限额将在 YYYY-MM-DD HH:MM:SS 重置」，
   * 宿主改版解析失败即不记录（fail-closed）。 */
  function zuQarParseReset(text) {
    var m = /\u9650\u989d\u5c06\u5728\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(text || ""));
    if (!m) return 0;
    var t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    return isFinite(t.getTime()) ? t.getTime() : 0;
  }
  /* 横幅 → 会话区：向上爬（≤8 层）找第一个包含 composer 输入框的祖先；找不到返回 null。
   * 每层只 querySelector 一次，region 即该层——横幅与输入卡同区的浅层包装，不外扩到整个窗格。 */
  function zuQarRegionOf(banner) {
    try {
      var lvl = banner.parentElement;
      for (var i = 0; lvl && i < 8; i++, lvl = lvl.parentElement) {
        if (typeof lvl.querySelector !== "function") break;
        if (lvl.querySelector(ZU_QR_INPUT_SEL)) return lvl;
      }
    } catch (e) { zuQarFail(); }
    return null;
  }
  function zuQarSidOf(region) {
    try {
      var pane = region.closest ? region.closest("[data-session-id]") : null;
      var sid = pane ? pane.getAttribute("data-session-id") : "";
      return sid ? String(sid) : "";
    } catch (e) { return ""; }
  }
  /* 几何可见：宿主可能以 display:none 残留 v4-stop 节点（仅 isConnected 会把可发送误判成生成中）；
   * 读矩形失败按可见处理——把「不在生成」误判成「在生成」只会少发，方向安全。 */
  function zuQarShown(el) {
    try {
      var r = el.getBoundingClientRect();
      return !!(r && r.width > 0 && r.height > 0);
    } catch (e) { return true; }
  }
  /* 依据持久化摘要找当前文档里的会话区：要求限额横幅在场且解析出的重置时刻一致、sid 匹配。 */
  function zuQarRefind(sid, resetAt) {
    try {
      var banners = document.querySelectorAll(ZU_QR_BANNER_SEL);
      for (var i = 0; i < banners.length; i++) {
        var r = zuQarRegionOf(banners[i]);
        if (!r) continue;
        if (zuQarParseReset(banners[i].textContent) !== resetAt) continue;
        if (zuQarSidOf(r) !== sid) continue;
        return r;
      }
    } catch (e) { zuQarFail(); }
    return null;
  }
  function zuQarPersist() {
    try {
      if (typeof localStorage !== "object" || !localStorage) return;
      var out = [], i;
      for (i = 0; i < zuQarEntries.length && out.length < 8; i++) {
        if (zuQarEntries[i].st !== "armed") continue;   // 镜像只存挂起条目；终结态靠 lastFire 与 tooltip 保留期
        out.push({ sid: zuQarEntries[i].sid, resetAt: zuQarEntries[i].resetAt, recordedAt: zuQarEntries[i].recordedAt, attempts: zuQarEntries[i].attempts, nextTryAt: zuQarEntries[i].nextTryAt });
      }
      localStorage.setItem(ZU_QR_LS_PEND, JSON.stringify(out));
    } catch (e) { }
  }
  /* 额度确认是否可用：planQuota 特性门关闭时 quota-refresh 是静默无操作（主进程 quotaEnabled/渲染端
   * 特性双重门），确认链拿不到新数据只会空转到 gaveup——此时跳过确认，按宿主横幅时刻放行。 */
  function zuQarConfirmActive() {
    try { return typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("planQuota") !== false; } catch (e) { return true; }
  }
  /* 恢复确认：true=可发送。扫描 fiveHour 窗口与记录重置时刻匹配的源；forEarly=false（到点路径）
   * 无任何匹配（未配置/不支持/数据缺席/全 stale）→ true（宿主横幅时刻为权威，放行）；
   * forEarly=true（提前路径）要求「明确显示已恢复」：matched>0 且全部恢复——无匹配不构成提前依据，
   * 否则 stale 数据会变成假阳性早发。 */
  function zuQarQuotaRecovered(resetAt, forEarly) {
    try {
      /* 数据整体缺席（quota_enabled 关 / 无任何源）：到点路径按宿主时刻放行；早发路径 fail-closed——
       * 「零证据」不构成「明确显示已恢复」（第 4 轮审查 MAJOR-1 实证复现）。 */
      if (typeof state !== "object" || !state || !state.data) return forEarly ? false : true;
      var quota = state.data.quota;
      if (!quota || typeof quota !== "object" || !quota.sources || typeof quota.sources !== "object") return forEarly ? false : true;
      var matched = 0, recovered = 0, sid;
      for (sid in quota.sources) {
        if (!Object.prototype.hasOwnProperty.call(quota.sources, sid)) continue;
        var sv = quota.sources[sid];
        /* stale/非 ok 源的窗口是「最近一次成功」的陈旧值：既不确认也不否决（与门关分支同一信任方向），
         * 全部 stale 时自然落入「无匹配 → 按宿主横幅时间放行」，不会被并行端点的 401 拖成 gaveup */
        if (sv && sv.status && sv.status !== "ok") continue;
        if (sv && sv.stale) continue;
        var win = sv && sv.windows && sv.windows.fiveHour;
        if (!win || typeof win.resetsAt !== "number" || !isFinite(win.resetsAt)) continue;
        var rAt = win.resetsAt < 1e12 ? win.resetsAt * 1000 : win.resetsAt;   // 秒/毫秒自适应（同 05-quota-detail-core）
        if (Math.abs(rAt - resetAt) > ZU_QR_WIN_MATCH_MS) continue;
        matched++;
        if (rAt > resetAt + ZU_QR_WIN_AHEAD_MS) recovered++;
        else if (typeof win.percent === "number" && isFinite(win.percent) && win.percent <= 90) recovered++;
      }
      return forEarly ? (matched > 0 && recovered === matched) : (!matched || recovered === matched);   // AND：别家账号先恢复不代表本会话套餐已恢复
    } catch (e) { return true; }
  }
  /* 单条目的一次尝试。返回后条目要么已终结（移除/标记），要么带新 nextTryAt 等待重试。 */
  function zuQarAttempt(entry, now, forEarly) {
    if (forEarly) {
      entry.earlyAttempts = (entry.earlyAttempts || 0) + 1;   // 早发预算独立（进程内），不烧到点预算
    } else {
      entry.attempts++;
    }
    var canRetry = (forEarly ? entry.earlyAttempts : entry.attempts) < ZU_QR_MAX_ATTEMPTS;
    var region = entry.region && entry.region.isConnected ? entry.region : zuQarRefind(entry.sid, entry.resetAt);
    if (!region) { zuQarFinish(entry, ""); return; }
    entry.region = region;
    if (entry.sid && zuQarSidOf(region) !== entry.sid) { zuQarFinish(entry, ""); return; }   // 会话已切换：不跨会话发送
    var input = null;
    try { input = region.querySelector(ZU_QR_INPUT_SEL); } catch (e) { }
    var api = null;
    try { api = input ? input.__zcodeLexicalInputE2E : null; } catch (e) { }
    var ready = false;
    try { ready = !!(input && api && input.getAttribute("data-e2e-lexical-bridge") === "ready"); } catch (e) { }
    if (!ready) { zuQarDefer(entry, now, canRetry, forEarly); return; }
    var stop = null;
    try { stop = region.querySelector(ZU_QR_STOP_SEL); } catch (e) { }
    if (stop && stop.isConnected && zuQarShown(stop)) { zuQarFinish(entry, ""); return; }   // 正在生成（可见）：用户已手动续跑，不打断不排队
    var send = null;
    try { send = region.querySelector(ZU_QR_SEND_SEL); } catch (e) { }
    if (!send || send.disabled) { zuQarDefer(entry, now, canRetry, forEarly); return; }
    var draft = "";
    try { draft = String(api.getText() || ""); } catch (e) { zuQarDefer(entry, now, canRetry, forEarly); return; }
    if (draft.replace(/\s+/g, "")) { zuQarFinish(entry, ""); return; }   // 草稿非空：绝不覆盖
    if (zuQarConfirmActive() && !zuQarQuotaRecovered(entry.resetAt, forEarly)) {
      try { if (typeof pluginRequest === "function") pluginRequest("quota-refresh"); } catch (e) { zuQarFail(); }
      zuQarDefer(entry, now, canRetry, forEarly);
      return;
    }
    try {
      api.setText(L("继续刚才因套餐额度用尽而中断的任务。", "Continue the task that was interrupted by the plan usage limit."));
      send.click();
      zuQarLastFire[entry.sid] = now;
      zuQarFinish(entry, "fired");
    } catch (e) {
      FATAL.qrErr = (FATAL.qrErr || 0) + 1;
      FATAL.qrErrLast = String((e && e.stack) || e);
      zuQarDefer(entry, now, canRetry, forEarly);
    }
  }
  /* 重试排程：attempts 未到顶则 +2min，否则标记放弃（保留供 tooltip 显示，到 KEEP_MS 由对账清）。 */
  function zuQarDefer(entry, now, canRetry, forEarly) {
    if (!canRetry) {
      if (forEarly) entry.earlyDone = true;   // 早发预算耗尽：只停早发，到点路径照常武装
      else entry.st = "gaveup";
      zuQarPersist();
      return;
    }
    if (forEarly) {
      entry.earlyNext = now + ZU_QR_RETRY_MS;   // 早发节奏在进程内（earlyNext/earlyAttempts 不落镜像，热重载后重新起算）
      return;
    }
    entry.nextTryAt = now + ZU_QR_RETRY_MS;
    zuQarPersist();   // attempts/nextTry 随排程落盘：到点 3 次预算跨热重载/重注入成立
  }
  /* 条目终结：从挂起列表移除（镜像同步）；st="fired" 已记 lastFire，"" 即静默丢弃。 */
  function zuQarFinish(entry, st) {
    var i = zuQarEntries.indexOf(entry);
    if (i >= 0) zuQarEntries.splice(i, 1);
    if (st === "fired") entry.st = "fired";
    zuQarPersist();
  }
  /* 到期处理：只碰 due 条目；已终结条目按保留期清理。 */
  function zuQarProcess(now) {
    var i, entry;
    for (i = zuQarEntries.length - 1; i >= 0; i--) {
      entry = zuQarEntries[i];
      if (entry.st !== "armed") {
        if (now - (entry.doneAt || 0) > ZU_QR_KEEP_MS) zuQarEntries.splice(i, 1);
        continue;
      }
      var due = now >= entry.resetAt + ZU_QR_FIRE_BUFFER_MS;
      if (due) {
        if (now < entry.nextTryAt) continue;   // 到点重试节奏（+2min/次，attempts 预算）
        zuQarAttempt(entry, now, false);
      } else if (!entry.earlyDone && now >= (entry.earlyNext || 0) && now - entry.recordedAt >= ZU_QR_EARLY_MS) {
        /* 提前恢复检测（重置卡/提前解锁，v607 引入、v609 修正）：依托额度链既有低频轮询（源 TTL
         * 10 分钟 + 主进程泵兜底），恢复后约 ≤11 分钟内数据转 fresh；「有匹配 fresh 源且全部恢复」
         * 才早发。数据整体缺席/无匹配/全 stale 都不早发（fail-closed，与到点路径「无匹配按宿主
         * 时刻放行」有意不同——v600 的 quota-poke 实不触达适配器源，已撤）。早发预算独立（3 次，
         * 进程内）：耗尽只停早发，到点路径预算重新计。 */
        if (zuQarConfirmActive() && zuQarQuotaRecovered(entry.resetAt, true)) {
          zuQarAttempt(entry, now, true);
        }
      }
      if (entry.st === "gaveup") entry.doneAt = now;
    }
  }
  /* 扫描：横幅在场且能解析出 region+sid+resetAt 的会话记为挂起（去重/改口覆盖/冷却拦截），
   * 同时清理由（region 断连且重查不到的条目）。 */
  function zuQarScan() {
    if (!zuQarEnabled()) return;   // 关闭态自守卫：观察器缺席时本函数也不会被调度，直调亦零足迹
    var now = Date.now(), seen = [], i, j, entry;
    var banners = null;
    try { banners = document.querySelectorAll(ZU_QR_BANNER_SEL); } catch (e) { }
    var list = banners ? banners : [];
    for (i = 0; i < list.length; i++) {
      var region = zuQarRegionOf(list[i]);
      if (!region) continue;
      var sid = zuQarSidOf(region);
      if (!sid) continue;   // fail-closed：无法核对会话身份不武装
      var resetAt = zuQarParseReset(list[i].textContent);
      if (!resetAt) continue;
      seen.push(sid);
      var hit = null;
      for (j = 0; j < zuQarEntries.length && !hit; j++) if (zuQarEntries[j].sid === sid && zuQarEntries[j].st === "armed") hit = zuQarEntries[j];
      if (hit) {   // 同会话改口：宿主更新重置时刻则以新值覆盖，已计划的尝试顺延重排
        if (hit.resetAt !== resetAt) { hit.resetAt = resetAt; hit.nextTryAt = resetAt + ZU_QR_FIRE_BUFFER_MS; hit.attempts = 0; hit.earlyAttempts = 0; hit.earlyDone = false; hit.earlyNext = 0; zuQarPersist(); }   // 改口即新窗：早发预算一并归零
        hit.region = region;
        continue;
      }
      var last = zuQarLastFire[sid] || 0;
      if (last && now - last < ZU_QR_COOLDOWN_MS) continue;   // 冷却：只记录不武装（见 zuQarLastFire 驱动的 tooltip 已发送行）
      var dup = null;
      for (j = 0; j < zuQarEntries.length && !dup; j++) if (zuQarEntries[j].sid === sid && zuQarEntries[j].st !== "armed") dup = zuQarEntries[j];
      if (dup) { zuQarEntries.splice(zuQarEntries.indexOf(dup), 1); }   // 终结态条目被新横幅顶替
      zuQarEntries.push({ sid: sid, resetAt: resetAt, recordedAt: now, attempts: 0, nextTryAt: resetAt + ZU_QR_FIRE_BUFFER_MS, st: "armed", region: region });
      zuQarPersist();
    }
    for (i = zuQarEntries.length - 1; i >= 0; i--) {
      entry = zuQarEntries[i];
      if (entry.st === "armed") {
        if (seen.indexOf(entry.sid) < 0) {
          if (entry.region && entry.region.isConnected) continue;   // 横幅被用户关掉但会话区还在：挂起保留（关闭提醒不等于放弃任务）
          if (now - entry.resetAt < ZU_QR_STALE_PEND_MS && zuQarRefind(entry.sid, entry.resetAt)) continue;   // 宿主重渲染瞬间：按 sid 重查一次
          zuQarEntries.splice(i, 1);
          zuQarPersist();
        }
      } else if (now - (entry.doneAt || 0) > ZU_QR_KEEP_MS) {
        zuQarEntries.splice(i, 1);
      }
    }
  }
  /* 额度 chip tooltip 状态行（01 分片 quotaTipHTML 第二参调用）：纯文本，无 HTML。 */
  function zuQarTipStatus(el) {
    try {
      if (!el || typeof el.getBoundingClientRect !== "function") return "";
      var now = Date.now(), i, entry, hh;
      for (i = 0; i < zuQarEntries.length; i++) {
        entry = zuQarEntries[i];
        if (entry.region && entry.region.contains(el)) {
          if (entry.st === "armed") {
            var d = new Date(entry.resetAt + ZU_QR_FIRE_BUFFER_MS);
            hh = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
            return L("将于 ", "Resumes at ") + hh + L(" 自动发送「继续」。", " — sends a continue message automatically.");
          }
          if (entry.st === "gaveup") return L("未确认额度恢复，已停止自动续跑。", "Quota recovery unconfirmed; auto-resume stopped.");
        }
      }
      var firedAt = 0, r = el.closest ? el.closest("[data-session-id]") : null;
      var cur = r ? r.getAttribute("data-session-id") : "";
      if (cur && zuQarLastFire[cur] && now - zuQarLastFire[cur] < ZU_QR_KEEP_MS) firedAt = zuQarLastFire[cur];
      if (firedAt) {
        var fd = new Date(firedAt);
        hh = ("0" + fd.getHours()).slice(-2) + ":" + ("0" + fd.getMinutes()).slice(-2);
        return L("已自动发送继续 ", "Auto-sent a continue message at ") + hh + "。";
      }
    } catch (e) { zuQarFail(); }
    return "";
  }
  function zuQarStop() {
    if (zuQarTimer) { try { clearTimeout(zuQarTimer); } catch (e) { } }
    if (zuQarDeb) { try { clearTimeout(zuQarDeb); } catch (e) { } }
    zuQarTimer = 0; zuQarDeb = 0;
    if (zuQarObs) { try { zuQarObs.disconnect(); } catch (e) { } }
    zuQarObs = null;
    zuQarEntries = [];
  }
  function zuQarScanDebounced() {
    if (zuQarDeb || typeof setTimeout !== "function") return;
    zuQarDeb = setTimeout(function () {
      zuQarDeb = 0;
      if (stale() || !zuQarEnabled()) return;
      try { zuQarScan(); } catch (e) { zuQarFail(); }
    }, ZU_QR_DEBOUNCE_MS);
    if (zuQarDeb && typeof zuQarDeb.unref === "function") zuQarDeb.unref();
  }
  function zuQarTick() {
    zuQarTimer = 0;
    if (stale() || !zuQarEnabled()) { zuQarStop(); return; }
    try { zuQarProcess(Date.now()); } catch (e) { zuQarFail(); }
    zuQarArm();
  }
  function zuQarArm() {
    if (zuQarTimer || typeof setTimeout !== "function") return;
    zuQarTimer = setTimeout(zuQarTick, ZU_QR_POLL_MS);
    if (zuQarTimer && typeof zuQarTimer.unref === "function") zuQarTimer.unref();
  }
  /* 启动（spawnInstance 末尾调用，幂等）：关→零足迹直接退；开→挂观察器、读回镜像、首扫、武装。 */
  function zuQarBoot() {
    if (typeof mobileMode !== "undefined" && mobileMode) return;
    if (!zuQarEnabled()) return;
    if (zuQarObs) { try { zuQarScan(); } catch (e) { zuQarFail(); } return; }
    if (typeof MutationObserver !== "function") return;
    try {
      zuQarObs = new MutationObserver(zuQarScanDebounced);
      zuQarObs.observe(document.body, { childList: true, subtree: true });
    } catch (e) { zuQarObs = null; zuQarFail(); return; }
    try { zuQarRestore(); } catch (e) { zuQarFail(); }
    try { zuQarScan(); } catch (e) { zuQarFail(); }
    zuQarArm();
  }
  /* 热重载/重注入后读回持久化条目：只采纳当前文档能看到对应限额横幅且 sid+重置时刻匹配的条目
   * （fail-closed：横幅已消失或会话不在场一律不恢复）；resetAt 已过期超过 STALE_PEND 丢弃。 */
  function zuQarRestore() {
    if (typeof localStorage !== "object" || !localStorage) return;
    var raw = null;
    try { raw = localStorage.getItem(ZU_QR_LS_PEND); } catch (e) { return; }
    if (!raw) return;
    var arr = null;
    try { arr = JSON.parse(raw); } catch (e) { try { localStorage.removeItem(ZU_QR_LS_PEND); } catch (e2) { } return; }
    if (!Array.isArray(arr)) return;
    var now = Date.now(), i;
    for (i = 0; i < arr.length && zuQarEntries.length < 8; i++) {
      var it = arr[i];
      if (!it || typeof it.sid !== "string" || !it.sid || typeof it.resetAt !== "number" || !isFinite(it.resetAt)) continue;
      if (it.resetAt + ZU_QR_STALE_PEND_MS < now) continue;
      var region = zuQarRefind(it.sid, it.resetAt);
      if (!region) continue;
      zuQarEntries.push({
        sid: it.sid, resetAt: it.resetAt, recordedAt: typeof it.recordedAt === "number" ? it.recordedAt : now,
        attempts: typeof it.attempts === "number" && it.attempts >= 0 && it.attempts < ZU_QR_MAX_ATTEMPTS ? it.attempts : 0,
        nextTryAt: typeof it.nextTryAt === "number" && isFinite(it.nextTryAt) ? it.nextTryAt : it.resetAt + ZU_QR_FIRE_BUFFER_MS,
        st: "armed", region: region
      });
    }
    zuQarPersist();
  }
