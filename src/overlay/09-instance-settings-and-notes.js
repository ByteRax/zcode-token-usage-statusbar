    /* ---------- 设置面板 ---------- */
    /* v172 待办指纹 → v208 仅待重启：marker mtime 代际（旧主进程缺 markerAt 时退 "?"）。
       红点只承载「需重启 ZCode」：更新成功且可热重载、发现新版本未安装等场景一律不亮；
       红点显示 = 指纹非空 且 ≠ 已查看指纹；点进「插件更新」分区即写 LS.updSeen 记为已查看 */
    function updFingerprint(u) {
      if (!u || !u.restartRequired) return "";
      return String(u.markerAt || "?");
    }
    function syncUpdateDots(on) {
      /* gear 在 buildPanel 首调（issue #55 时序）后才赋值：首轮 syncUpdate 可能读不到，防御 undefined */
      var gearDot = gear && gear.querySelector(".zu-gear-dot");
      if (gearDot) gearDot.style.display = on ? "block" : "none";
      var navDot = panel.querySelector('.zu-navitem[data-sec="update"] .zu-nav-dot');
      if (navDot) navDot.style.display = on ? "block" : "none";
    }
    /* v177：分量级比较——只要求 seen 覆盖当前全部分量：分量退出不复亮，出现新分量才复亮。
     * v208 起指纹仅待重启单分量，本比较仍保留以兼容旧版写入的「代际|版本」已查看串。 */
    function updSeenCovers(seen, fp) {
      if (!fp) return true;
      if (!seen) return false;
      if (seen === fp) return true;
      var parts = fp.split("|");
      for (var i = 0; i < parts.length; i++) {
        if (("|" + seen + "|").indexOf("|" + parts[i] + "|") < 0) return false;
      }
      return true;
    }
    function ackUpdateDots() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) { syncUpdateDots(false); return; }
      var fp = updFingerprint(state.pluginUpdate);
      if (!fp) return;
      var covered = false;
      try {
        covered = updSeenCovers(localStorage.getItem(LS.updSeen) || "", fp);
        if (!covered) localStorage.setItem(LS.updSeen, fp);   // 幂等：已覆盖不写（也避免触发多余 storage 事件）
      } catch (e) { }
      /* v177：已覆盖也要收敛本窗口红点——相同状态推送被 JSON 等值短路，漏收 storage 事件的
       * 窗口只能靠这次自愈；早退只跳过跨实例广播 */
      syncUpdateDots(false);
      if (covered) return;
      try { instances.forEach(function (inst) { inst.syncUpdate(); }); } catch (e) { }   // v172 同窗其余实例（多分栏）立刻收敛
    }
    /* v208 红点亮判定单一出口：syncUpdate 与齿轮跳转共用（restartNotice 关闭时不亮） */
    function updDotOn() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) return false;
      if (state.restartNotice === false) return false;
      var fp = updFingerprint(state.pluginUpdate);
      if (!fp) return false;
      var seen = "";
      try { seen = localStorage.getItem(LS.updSeen) || ""; } catch (eDotSeen) { }
      return !updSeenCovers(seen, fp);
    }
    var zuThemeCenterInstance = null, zuThemeCenterInstanceClient = null;
    function zuThemeCenterStop() {
      if (zuThemeCenterInstance) { try { zuThemeCenterInstance.close(); } catch (e) { } }
      zuThemeCenterInstance = null; zuThemeCenterInstanceClient = null;
    }
    function zuThemeCenterStart() {
      /* A center built for an earlier (disposed) client must be rebuilt, otherwise its
       * snapshot stays null forever and every control renders disabled. */
      if (zuThemeCenterInstance && typeof zuThemeClientRef === "function" && zuThemeClientRef() !== zuThemeCenterInstanceClient) zuThemeCenterStop();
      if (zuThemeCenterInstance || typeof zuThemeCreateCenter !== "function" || typeof zuThemeClient === "undefined" || !zuThemeClient ||
          !zuSectionVisible("theme")) return;
      var section = panel.querySelector('.zu-settings-section[data-sec="theme"]');
      if (!section) return;
      try {
        zuThemeCenterInstance = zuThemeCreateCenter({ root: section, client: zuThemeClient, L: L, /* zu-theme-wire */
          session: typeof zuThemeSession !== "undefined" ? zuThemeSession : null, /* zu-theme-wire */
          navigate: function (sec) { try { activateSettingsSec(sec); } catch (eNav) { } } }); /* zu-theme-wire */
        zuThemeCenterInstanceClient = zuThemeClient;
        if (!zuThemeCenterInstance.open()) zuThemeCenterStop();
      } catch (e) { zuThemeCenterStop(); }
    }
    function zuThemeCenterRebind() {
      if (!zuThemeCenterInstance) return;
      var section = panel.querySelector('.zu-settings-section[data-sec="theme"]');
      if (!section || !zuSectionVisible("theme")) { zuThemeCenterStop(); return; }
      try { if (!zuThemeCenterInstance.rebind(section)) zuThemeCenterStop(); } catch (e) { zuThemeCenterStop(); }
    }
    /* v208 分区切换单一出口：导航点击与齿轮待重启跳转共用；切入「插件更新」即 ack（点进分区红点消失） */
    function activateSettingsSec(sec) {
      if (typeof srcOrderReset === "function") srcOrderReset();   /* 套餐额度行序：进入分区按当下状态重排（展示期间冻结，见 syncQuotaSources） */
      if (sec !== "enhance-provider" && typeof epTest !== "undefined" && epTest && epTest.id && typeof epTestStop === "function") epTestStop(L("测试已取消。", "Test cancelled."));
      state.settingsSec = sec || "display";
      persist();
      if (state.settingsSec === "update") ackUpdateDots();
      try { syncNotes(); } catch (eSecNotes) { }   // v202：进入更新分区按需加载日志（失败静默，syncUpdate 下一轮兜底）
      var cur = activeSettingsSec();
      panel.querySelectorAll(".zu-settings-section[data-sec]").forEach(function (s) {
        s.hidden = s.getAttribute("data-sec") !== cur;
      });
      if (cur === "theme") zuThemeCenterStart(); else zuThemeCenterStop();
      /* 底部实时预览随分区启停（切走即清定时器，不留空转）。本函数会被 settings/speed
       * 测试单独切片进隔离 VM——跨切片引用一律 typeof 守卫（zuRotatorSyncPanel 同款）。 */
      if (cur === "rotator") {
        if (typeof rotPreview !== "undefined" && typeof ensureRotPreviewTimer === "function") {
          rotPreview.panelEl = panel;
          rotPreview.secEl = panel.querySelector('[data-sec="rotator"]');
          ensureRotPreviewTimer();
          renderRotPreview();
        }
      } else if (typeof rotPreview !== "undefined" && rotPreview.timer) {
        clearInterval(rotPreview.timer);
        rotPreview.timer = null;
      }
      if (cur === "mascot") {
        /* PC4 Beta 四区 hub：进入分区不再强制回管理页——Tab 与滚动位置存
         * UI session，关闭重开保留（X12：旧「动画预览」「互动设置」页入口已随 hub 骨架移除；
         * 右键直达的强制落页由 12 分片 openMascotSettings 的 setTab("manage")→roster 别名承担）。
         * 预览样式表归还仍归 zuMascotStopPreview。typeof 守卫兼容切片沙箱。 */
        if (typeof zuMascotStopPreview === "function") zuMascotStopPreview();
      } else if (typeof zuMascotStopPreview === "function") {
        zuMascotStopPreview();
      }
      panel.querySelectorAll(".zu-navitem").forEach(function (b) {
        if (b.getAttribute("data-sec") === cur) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
      });
      var navBody = panel.querySelector(".zu-settings-body");
      if (navBody) navBody.scrollTop = 0;
      syncSettingsScroll();
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();
      /* 进入套餐额度分区即刻按当下档位重排（冻结序已在函数开头清掉）：源列表只在 syncPanel 里重建，而内容不变的
       * 推送会被去重——不在这里重绘，切走再切回会停在旧的冻结序，直到下一次额度状态变化才纠正。 */
      if (state.settingsSec === "quota" && typeof syncQuotaSources === "function") {
        try { syncQuotaSources(); } catch (eSecSrc) { try { window.__zusageDiag.quotaSrcErr = String((eSecSrc && eSecSrc.stack) || eSecSrc); } catch (_) { } }
        if (typeof syncQuotaFloatSettings === "function") syncQuotaFloatSettings();
      }
      if (state.settingsSec === "display" && typeof syncQuotaBarToggle === "function") syncQuotaBarToggle();   // 排序卡「套餐额度」行下的供应商列表：进入分区按当下数据填行
      if (cur === "enhance-provider" && typeof syncEnhanceCtx === "function") syncEnhanceCtx();   // v521：进入分区刷新会话上下文卡      /* 账号管家分区：进入即拉状态+订阅帧，离开退订（09-account-hub-settings 分片，typeof 守卫兼容切片沙箱） */
      if (state.settingsSec === "accountHub") {
        if (typeof zuAccountHubSecActive === "function") { try { zuAccountHubSecActive(); } catch (eAhAct) { } }
      } else if (typeof zuAccountHubSecStop === "function") {
        try { zuAccountHubSecStop(); } catch (eAhStop) { }
      }
      /* v635 行情分区：进入即拉一次 market-config-get（2s 节流；之后靠主进程 {marketSettings} 推送跟进，无轮询） */
      if (state.settingsSec === "market" && typeof zuMktSecActive === "function") { try { zuMktSecActive(panel); } catch (eMktAct) { } }

    }
    function canStartEnhanceTest() {
      var supported = typeof supportsFeature === "function" ? supportsFeature("promptEnhance") : !(typeof mobileMode !== "undefined" && mobileMode);
      return supported && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance")) && state.enhanceEnabled !== false && !state.enhancePending;
    }
    /* 授权并进「建议下一条提示词」开关（12-11 维护者拍板）：自动外发授权不再有独立按钮，
     * 开关的显示态与保存都要同时管 suggest_enabled 与 suggest_context.autoConsent。 */
    function suggestConsentNow() { var u = state.pluginUpdate; return !!(u && u.suggestContext && u.suggestContext.autoConsent === true); }
    function syncEnhanceControls() {
      /* 平台硬门（supportsFeature）决定主开关只读；恢复支持但专属键未清的待解锁态仅允许
       * 主开关 .zu-enhance-toggle 可点（checked=false, disabled=false），建议提示词与上下文卡保持禁用。 */
      var supported = typeof supportsFeature === "function" ? supportsFeature("promptEnhance") : !(typeof mobileMode !== "undefined" && mobileMode);
      var enabled = supported && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance"));
      var pending = state.enhancePending;
      var toggle = panel.querySelector(".zu-enhance-toggle");
      if (toggle) {
        toggle.checked = enabled && (pending ? pending.enabled : state.enhanceEnabled !== false);
        toggle.disabled = !supported || !!pending;
      }
      var suggestToggle = panel.querySelector(".zu-suggest-enable");
      if (suggestToggle) {
        var suggestPending = state.suggestPending;
        /* 授权并进开关：显示态＝功能开且已授权（历史上「功能开着但没授权」的机器显示为关，
         * 必须用户亲手打开才算授权，不静默替人授权）；pending 期间按用户刚点的值显示 */
        suggestToggle.checked = enabled && (suggestPending ? suggestPending.enabled : (state.suggestEnabled !== false && suggestConsentNow()));
        suggestToggle.disabled = !enabled || !!suggestPending;
      }
      var run = panel.querySelector(".zu-ep-test-run");
      if (run) run.disabled = !canStartEnhanceTest() || !!(typeof epTest !== "undefined" && epTest && epTest.id);
      if (typeof syncEnhanceCtx === "function") syncEnhanceCtx();
    }
    /* ---------- v521 会话上下文设置卡（issue #553；prompt-enhance.md（git 历史）「会话上下文」） ----------
     * 待保存/回滚与主开关同款：改控件即进 pending（锁控件+广播），enhance-context-save 确认后清 pending，
     * 失败/超时回最近确认值。旧主进程无 enhanceContext 视图或能力不足 → 整卡禁用（视为关闭，不发请求）；
     * 主增强开关关闭时整卡 disabled 但保留值。跨切片引用一律 typeof 守卫（enhanceCtx* 在 11 分片）。 */
    var ZU_EC_TURN_OPTS = [1, 3, 5, 10], ZU_EC_CHAR_OPTS = [4000, 8000, 12000, 20000];
    function ecView() { var u = state.pluginUpdate; return u && u.enhanceContext; }
    function ecUsable() { var c = ecView(); return !!(c && c.capability === 1 && c.readable); }
    function ecConfirmedValues() {
      var pending = state.enhanceCtxPending;
      if (pending) return pending.values;
      var c = ecView();
      return { enabled: !!(c && c.enabled === true), turns: (c && c.turns) || 3, maxChars: (c && c.maxChars) || 12000, allowFallback: !!(c && c.allowFallback) };
    }
    function syncEnhanceCtx() {
      var box = panel.querySelector(".zu-ec-toggle");
      if (!box) return;
      var c = ecView(), usable = ecUsable(), pending = state.enhanceCtxPending || null;
      var enhSupported = typeof supportsFeature === "function" ? supportsFeature("promptEnhance") : !(typeof mobileMode !== "undefined" && mobileMode);
      var enhEnabled = enhSupported && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance"));
      var readOnly = !enhEnabled || !!state.enhancePending;
      var enabledNow = pending ? !!pending.values.enabled : !!(c && c.enabled === true);
      var mainOff = state.enhanceEnabled === false;
      box.checked = !readOnly && enabledNow;
      box.disabled = readOnly || !!pending || !usable || mainOff;
      var body = panel.querySelector(".zu-ec-body");
      if (body) body.hidden = !enabledNow;
      var lock = !usable || !!pending || mainOff;
      var vals = pending ? pending.values : c;
      var turns = panel.querySelector(".zu-ec-turns"), chars = panel.querySelector(".zu-ec-chars"), fb = panel.querySelector(".zu-ec-fallback");
      if (turns) { turns.value = String((vals && vals.turns) || 3); turns.disabled = lock; }
      if (chars) { chars.value = String((vals && vals.maxChars) || 12000); chars.disabled = lock; }
      if (fb) { fb.checked = !!(vals && vals.allowFallback); fb.disabled = lock; }
      var st = panel.querySelector(".zu-ec-status");
      if (st) {
        st.textContent = !c ? L("上下文增强需更新主进程后可用；当前仅增强草稿。", "Context enhancement needs an updated main process; drafts only for now.")
          : c.capability !== 1 ? L("上下文增强需更新或重启后可用。", "Context enhancement requires an update or restart.")
          : !c.readable ? L("上下文配置不可读，已按关闭处理；请检查运行目录权限。", "Context settings are unreadable and treated as off; check runtime directory permissions.")
          : mainOff ? L("增强提示词按钮已关闭，上下文设置保留。", "The prompt enhance button is off; context settings are retained.")
          : "";
      }
    }
    function ecSaveRequest(values) {
      if (state.enhanceCtxPending) { syncEnhanceCtx(); return; }   // 待保存期间不接受第二次变更（主开关同款）
      var pending = state.enhanceCtxPending = { values: values, timer: 0, id: "" };
      function syncAll() {
        if (!inactive()) syncEnhanceCtx();
        try { instances.forEach(function (inst) { if (inst.syncUpdate) inst.syncUpdate(); }); } catch (eEcSync) { }
      }
      function finish(result) {
        if (stale() || state.enhanceCtxPending !== pending) return;
        if (pending.timer) { clearTimeout(pending.timer); pending.timer = 0; }
        forgetPluginRequest(pending.id);
        state.enhanceCtxPending = null;
        if (result && result.ok === true && result.context && state.pluginUpdate) state.pluginUpdate.enhanceContext = result.context;   // 广播前的本地即时同步（幂等）
        syncAll();
        if (!inactive()) showSettingsFeedback(!(result && result.ok === true), false);
      }
      pending.timer = setTimeout(finish, 20000);   // 主进程配置写入上限 15s，另留投递时间
      pending.timer.unref?.();
      pending.id = pluginRequest("enhance-context-save", { policy: values }, finish);
      syncAll();
    }
    function ecChange(values) {
      var enhSupported = typeof supportsFeature === "function" ? supportsFeature("promptEnhance") : !(typeof mobileMode !== "undefined" && mobileMode);
      var enhEnabled = enhSupported && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance"));
      if (!enhEnabled || state.enhanceCtxPending || !ecUsable()) { syncEnhanceCtx(); return; }
      ecSaveRequest(values);
    }
    function ecToggleChanged(box) {
      var v = ecConfirmedValues();
      v.enabled = !!box.checked;
      ecChange(v);
    }
    function ecValueChanged() {
      var v = ecConfirmedValues();
      var t = panel.querySelector(".zu-ec-turns"), m = panel.querySelector(".zu-ec-chars"), f = panel.querySelector(".zu-ec-fallback");
      if (t && ZU_EC_TURN_OPTS.indexOf(parseInt(t.value, 10)) >= 0) v.turns = parseInt(t.value, 10);
      if (m && ZU_EC_CHAR_OPTS.indexOf(parseInt(m.value, 10)) >= 0) v.maxChars = parseInt(m.value, 10);
      if (f) v.allowFallback = !!f.checked;
      ecChange(v);
    }
    function syncUpdate() {
      var updatesEnabled = typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("pluginUpdates");
      var enhanceSupported = typeof supportsFeature !== "function" || supportsFeature("promptEnhance");
      var enhanceOn = typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance");
      var u = state.pluginUpdate;
      /* 增强/建议的同步：已启用时全量同步；恢复支持但未解锁时仅同步主开关为可点关闭态，不消费广播。 */
      if (enhanceOn) {
        syncEnhanceControls();
        if (typeof epReconcile === "function") epReconcile(u && u.enhanceProvider);
        if (typeof enhanceCtxTick === "function") enhanceCtxTick();   // v521：策略代际变化时取消在途上下文请求（revoked/changed）
        if (typeof epTest !== "undefined" && epTest && typeof epTestSignature === "function" && epTest.signature && epTest.signature !== epTestSignature()) {
          if (epTest.id) epTestStop(L("配置已变化，请重新测试。", "Settings changed; test again."));
          else if (epTest.result) { epTest.status = L("上次测试结果（配置已变化）", "Previous test result (settings changed)"); epTestRender(); }
        }
      } else if (enhanceSupported) {
        syncEnhanceControls();
      }
      /* 更新区块的回填（自动更新勾选、重启按钮、红点、日志预取与状态行）整体受 pluginUpdates 门控；
       * 函数不在此早退——下方额度/推送/回答统计/上下文洞察/阈值等同步与「插件更新」无关，
       * 早退会让这些控件在单独关闭更新功能后停止跟随真值（v544/v545 审查修复）。 */
      var updatesSupported = typeof supportsFeature !== "function" || supportsFeature("pluginUpdates");
      updatesEnabled = updatesEnabled && updatesSupported;
      if (!updatesEnabled) {
        syncUpdateDots(false);
        /* 平台不支持时置灰；平台恢复支持但专属键未清时保持关闭态且允许用户点击开启解锁。 */
        var cbOff = panel.querySelector(".zu-auto-update");
        if (cbOff) { cbOff.checked = false; cbOff.disabled = !updatesSupported; }
        var rnOff = panel.querySelector(".zu-restart-notice");
        if (rnOff) { rnOff.checked = false; rnOff.disabled = !updatesSupported; }
        var chkOff = panel.querySelector('[data-update=check]');
        if (chkOff) chkOff.disabled = true;
        var updOff = panel.querySelector('[data-update=update]');
        if (updOff) updOff.disabled = true;
        /* 底栏与更新区的两枚「重启 ZCode」共用 data-update=relaunch：功能关闭时隐藏并禁用
         * （兼容仅提供 querySelector 的切片沙箱）。 */
        var offBtns = panel.querySelectorAll ? panel.querySelectorAll('[data-update=relaunch]') : null;
        if (!offBtns || !offBtns.length) {
          var soloOff = panel.querySelector ? panel.querySelector('[data-update=relaunch]') : null;
          offBtns = soloOff ? [soloOff] : [];
        }
        for (var oi = 0; oi < offBtns.length; oi++) { offBtns[oi].hidden = true; offBtns[oi].disabled = true; }
        var offBanner = panel.querySelector(".zu-upd-banner");
        if (offBanner) offBanner.hidden = true;
        if (typeof syncProgress === "function") syncProgress(null);
      } else {
      var active = !!(u && u.supported);
      var version = panel.querySelector(".zu-settings-version");
      version.textContent = active && u.currentVersion ? u.currentVersion : "";
      version.hidden = !version.textContent;
      var cb = panel.querySelector(".zu-auto-update");
      cb.checked = !!(u && u.auto);
      cb.disabled = !active;
      /* 重启提醒开关真值不依赖更新器可用性（主进程无条件推送 restartNotice，缺省开；change 时代乐观更新） */
      var rn = panel.querySelector(".zu-restart-notice");
      if (rn) { rn.checked = state.restartNotice !== false; rn.disabled = false; }
      panel.querySelector('[data-update=check]').disabled = !active || !!u.busy;
      panel.querySelector('[data-update=update]').disabled = !active || !!u.busy || u.phase !== "available";
      /* v379 底栏新增「重启 ZCode」按钮：与更新区按钮同 data-update=relaunch、共用点击状态机，
       * 两处同步 armed/sent/禁用/待重启高亮文案；索引 0=更新区内，1=底栏 */
      var relaunchBtns = panel.querySelectorAll ? panel.querySelectorAll('[data-update=relaunch]') : null;
      if (!relaunchBtns || !relaunchBtns.length) {
        var soloBtn = panel.querySelector ? panel.querySelector('[data-update=relaunch]') : null;
        relaunchBtns = soloBtn ? [soloBtn] : [];
      }
      var relaunchDead = !!(u && u.relaunchSupported !== true);   // v180 issue #158：主进程缺能力标记（旧版）→ relaunch 指令必然无人接收
      var relaunchSent = false;   // v244：重启请求已发出，状态推送重建状态行时保持「正在重启」态
      for (var si = 0; si < relaunchBtns.length; si++) {
        var sBtn = relaunchBtns[si];
        if (sBtn && sBtn.dataset && sBtn.dataset.sent === "1") { relaunchSent = true; break; }
      }
      /* v577：仅下载/安装真正落盘时禁重启；纯检查阶段（慢网下检查可卡数分钟，待重启场景恰在
       * 重启后头几分钟）不再禁用——重启打断检查无害（下轮 tick 重来），旧口径 busy 门让
       * 「点击重启 ZCode」横幅配一枚点不动的按钮（2026-12-03 实机：启动 auto tick 慢网检查
       * 期间两枚重启按钮 disabled）。 */
      var updInstalling = !!(u && (u.installActive || u.phase === "downloading" || u.phase === "updating"));
      for (var ri = 0; ri < relaunchBtns.length; ri++) {
        var rBtn = relaunchBtns[ri];
        rBtn.hidden = relaunchDead;   // 降级为下方提示文案：浮层热更/主进程冷加载错位窗口里按钮「点了没反应」
        /* 重启不依赖更新器：仅下载/安装进行中禁用（u 为 null 时仍可点）。issue #548：更新恢复阶段 busy 已清零，
         * 但上一个更新器实例留下的安装进程仍存活（installActive，更新器读取时现探）时同样禁用。 */
        rBtn.disabled = relaunchSent || updInstalling || relaunchDead;
        rBtn.classList.toggle("zu-rr-armed", !!(u && u.restartRequired));
      }
      /* v172 待办红点 → v208 仅待重启：需重启且未查看时亮 ⚙ 与「插件更新」导航点；其他窗口经各自 syncUpdate 收敛 */
      syncUpdateDots(updDotOn());
      /* v413：待重启红点亮起即后台预取日志（悬停零等待）。pluginRequest 参与判定是为了
       * VM 切片安全——不含 00 分片定义的切片沙箱里 typeof 为 undefined，整链跳过不抛错。
       * 预取链不参与实例存亡：异常只记诊断，绝不沿 buildPanel → spawnInstance 拖垮条挂载。 */
      try {
        if (updDotOn() && typeof updNotePrefetch === "function" && typeof pluginRequest === "function") updNotePrefetch();
      } catch (eUpdNote) { try { window.__zusageDiag.updNoteErr = String((eUpdNote && eUpdNote.stack) || eUpdNote); } catch (_) { } }
      var messages = {
        idle: L("尚未检测", "Not checked yet"),
        checking: L("正在检查更新…", "Checking for updates…"),
        available: L("发现新版本", "Update available"),
        current: L("当前已是最新版本", "Up to date"),
        downloading: L("正在下载更新…", "Downloading update…"),
        updating: L("正在安装更新…", "Installing update…"),
        updated: L("插件已更新；请重开会话以加载新版插件组件", "Plugin updated; start a new session to load the new components"),
        error: L("更新失败：", "Update failed: ") + (u && u.error || ""),
      };
      var text = !active ? L("仅支持已安装的 zusage-marketplace 用户插件；更新通道未就绪时需先升级插件并重启 ZCode。", "Requires the installed user plugin from zusage-marketplace. Upgrade the plugin and restart ZCode if the update channel is not ready.") : messages[u.phase] || messages.idle;
      if (!active && u && u.error) text += "\n" + messages.error;
      if (active && u.currentVersion) text += "\n" + L("当前版本：", "Current version: ") + u.currentVersion;
      if (active && u.latestVersion) text += (u.channel === "release" ? L(" · Release 版本：", " · Release version: ") : L(" · 市场版本：", " · Marketplace version: ")) + u.latestVersion;
      if (active && u.channel) text += "\n" + L("更新来源：", "Update source: ") + (u.channel === "release" ? (u.channelHost === "gitcode" ? L("GitCode 正式 Release（校验 ZIP 与 SHA256）", "stable GitCode Release (validated ZIP and SHA256)") : u.mirror ? L("GitHub 正式 Release（经 GitCode 镜像下载，校验 ZIP 与 SHA256）", "stable GitHub Release (downloaded via the GitCode mirror, validated ZIP and SHA256)") : L("GitHub 正式 Release（校验 ZIP 与 SHA256）", "stable GitHub Release (validated ZIP and SHA256)"))
        : u.channel === "market" ? (u.channelHost === "gitcode" ? L("GitCode 仓库源码（由插件管理器直接更新）", "GitCode repository source (updated directly by the plugin manager)") : L("GitHub 仓库源码（由插件管理器直接更新）", "GitHub repository source (updated directly by the plugin manager)"))
        : L("本地目录市场", "local directory marketplace"));
      if (active && u.releaseUrl) text += "\n" + u.releaseUrl;
      if (active && u.checkedAt) text += "\n" + L("上次成功检查：", "Last successful check: ") + new Date(u.checkedAt).toLocaleString(state.lang === "en" ? "en-US" : "zh-CN");
      /* v259 持久化的上次更新失败原因（issue #247）：浮层复活后也能看到检查期失败；
       * phase=error 时 u.error 已在状态行展示，不重复 */
      if (active && u.phase !== "error" && u.lastError && typeof u.lastError.message === "string" && u.lastError.message)
        text += "\n" + L("上次更新失败：", "Last update failed: ") + u.lastError.message
          + (Number.isSafeInteger(u.lastError.at) && u.lastError.at ? "（" + new Date(u.lastError.at).toLocaleString(state.lang === "en" ? "en-US" : "zh-CN") + "）" : "");
      if (u && (u.phase === "updating" || u.phase === "downloading")) text += "\n" + L("关闭自动更新仅阻止后续安装；已开始的安装会继续完成", "Turning automatic updates off stops future installs; an install already started will finish");
      /* v208 已更新待重启提示条：替代原状态行追加文案；旧主进程（relaunchDead）无重启按钮，
       * 提示条不显示，保留原文字指引与下方 relaunchDead 降级提示 */
      var updBanner = panel.querySelector(".zu-upd-banner");
      if (updBanner) {
        var bannerOn = !!(u && u.restartRequired && !relaunchDead);
        updBanner.hidden = !bannerOn;
        /* v359（issue #321）：桥补装 pending 也写重启标记（无 version 键，markerVersion 空
         * 串）——此时「已更新成功」不实，改中性文案；版本可匹配（更新安装）保持原文。 */
        if (bannerOn) updBanner.textContent =
          (u.markerVersion ? L("已更新成功，点击重启 ZCode 即可生效", "Update installed — click Restart ZCode to apply")
                           : L("有待生效的改动，点击重启 ZCode", "Pending changes — click Restart ZCode to apply"));
      }
      if (u && u.restartRequired && relaunchDead) text += "\n" + L("主进程或关闭热更新的文件已更新，需重启 ZCode", "Restart ZCode to load main-process updates or files with hot reload disabled");
      if (relaunchDead) text += "\n" + L("「重启 ZCode」需要新版主进程支持：当前主进程是旧版本，请完全退出 ZCode 后重新打开。", "Restarting ZCode needs a newer main process: the running main process is outdated — quit ZCode completely and reopen it.");
      if (u && u.skipped && u.skipped.length) text += "\n" + L("保留本地热修（未覆盖）：", "Local edits preserved (not overwritten): ") + u.skipped.join(", ");
      /* v140 API 限流兜底也失败时引导显式切 GitCode 渠道（错误签名在 plugin-updater catalogFallback） */
      if (u && u.phase === "error" && /渠道清单回退/.test(u.error || "")) text += "\n" + L("GitHub API 不可达且清单回退失败；可改用国内 GitCode 镜像渠道：安装或更新 zcode 插件 https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode", "GitHub API is unreachable and the catalog fallback failed; switch to the GitCode mirror: install or update the zcode plugin https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode");
      if (relaunchSent) text += "\n" + L("已发出重启请求：ZCode 正在退出全部窗口并自动重新打开；等待会话与扩展子进程退出通常需要几秒到几十秒，请稍候。", "Restart request sent: ZCode is closing all windows and will reopen automatically; waiting for session and extension child processes to exit can take a few seconds to tens of seconds.");
      /* v523 生效方式说明：与用户指南「更新与热加载的生效方式」同口径。普通模块热重载无需刷新，
       * 注入壳等冷文件需完全退出 ZCode 再打开；放在状态行末尾，所有更新相位都能看到。 */
      text += "\n" + L("生效方式：状态条脚本、统计查询与主进程模块更新后自动热重载，无需刷新页面；客户端注入壳、加载路径或引擎补丁等变更需完全退出并重新打开 ZCode。", "How updates apply: status bar scripts, statistics queries and main-process modules hot-reload automatically with no page refresh; changes to the client injection shell, load paths or engine patches require quitting and reopening ZCode completely.");
      panel.querySelector(".zu-update-status").textContent = text;
      syncProgress(active ? u : null);
      }   // end of updatesEnabled block
      /* ↓ 与「插件更新」无关的回填一律在门控块之外（v545 审查修复：此前误包进 updatesEnabled 分支） */
      /* 套餐额度消耗明细：六个偏好随主进程真值回填（旧主进程缺能力标记时全部禁用并提示重启） */
      syncQuotaDetailPrefs(panel);
      /* v497 远控页面按 supportsFeature 隐藏管理行后，本块只剩桌面语义；旧的 mobile 只读
       * 分支已随「禁用复选框+页面只读提示」形态退役，不再保留。 */
      var mobileBox = panel.querySelector(".zu-mobile-relay");
      if (mobileBox) {
        mobileBox.checked = state.mobileRelaySupported === true && (state.mobileRelayPending
          ? state.mobileRelayPending.enabled === true : state.mobileRelayEnabled === true);
        mobileBox.disabled = state.mobileRelaySupported !== true || !!state.mobileRelayPending;
      }
      var mobileStatus = panel.querySelector(".zu-mobile-relay-status");
      if (mobileStatus) mobileStatus.textContent = state.mobileRelaySupported !== true
        ? L("需要新版桌面插件主进程支持；请完全退出并重启 ZCode，仍不可用时请升级桌面插件。", "Requires a newer desktop plugin main process; quit ZCode completely and restart it, or upgrade the desktop plugin if still unavailable.")
        : state.mobileRelayPending ? L("操作已发出，等待确认…", "Sent; awaiting confirmation…") : "";
      /* 逐问速率行开关勾选态：state.rateLine 由主进程推送（或 change 时代乐观更新） */
      var rl = panel.querySelector(".zu-rate-line");
      if (rl) rl.checked = state.rateLine;
      var qe = panel.querySelector(".zu-quota-enable");   // v95：勾选态由主进程推送的 quotaEnabled 决定
      if (qe) qe.checked = state.quotaEnabled;
      var re = panel.querySelector(".zu-rst-enable");   // v135：勾选态由主进程推送的 resetBadgeEnabled 决定
      if (re) re.checked = state.resetBadge;
      var qr = panel.querySelector(".zu-qresume");   // v603：纯渲染端偏好，localStorage 直读（缺省关）
      if (qr && typeof zuQarEnabled === "function") qr.checked = zuQarEnabled();
      var sa = panel.querySelector(".zu-sa-enable");   // v660：勾选态由主进程推送的 sessionAssets.enabled 决定
      if (sa) {
        sa.checked = !!(state.sessionAssets && state.sessionAssets.enabled === true);
        sa.disabled = !state.sessionAssets;   // 旧主进程不推 sessionAssets 字段（冷文件未重启）：置灰
      }
      var saStatus = panel.querySelector(".zu-sa-status-line");
      if (saStatus) saStatus.textContent = !state.sessionAssets
        ? L("需要新版桌面插件主进程支持；请完全退出并重启 ZCode，仍不可用时请升级桌面插件。", "Requires a newer desktop plugin main process; quit ZCode completely and restart it, or upgrade the desktop plugin if still unavailable.")
        : "";
      var ie = panel.querySelector(".zu-insights-entry");   // v504：勾选态由主进程推送的 insightsEntryEnabled 决定
      if (ie) { ie.checked = state.insightsEntryEnabled !== false; ie.disabled = !state.insightsEntrySupported; }   // 旧主进程不推该字段（冷文件未重启）：置灰
      var ieStatus = panel.querySelector(".zu-insights-entry-status");
      if (ieStatus) ieStatus.textContent = !state.insightsEntrySupported
        ? L("需要新版桌面插件主进程支持；请完全退出并重启 ZCode，仍不可用时请升级桌面插件。", "Requires a newer desktop plugin main process; quit ZCode completely and restart it, or upgrade the desktop plugin if still unavailable.") : "";
      var sj = panel.querySelector(".zu-heal-second-jump");   // v684：勾选态由主进程推送的 healSecondJumpEnabled 决定
      if (sj) { sj.checked = state.healSecondJumpEnabled === true; sj.disabled = !state.healSecondJumpSupported; }   // 旧主进程不推该字段（冷文件未重启）：置灰
      var sjStatus = panel.querySelector(".zu-heal-second-jump-status");
      if (sjStatus) sjStatus.textContent = !state.healSecondJumpSupported
        ? L("需要新版桌面插件主进程支持；请完全退出并重启 ZCode，仍不可用时请升级桌面插件。", "Requires a newer desktop plugin main process; quit ZCode completely and restart it, or upgrade the desktop plugin if still unavailable.") : "";
      if (panel.querySelector(".zu-pico-enable")) {
        /* issue #549：打开设置页即强制重探一次（单飞+缓存内的 force 通道）——瞬时读失败
           曾把 supported 永久打成 false 且无自愈入口（R1 审查 A-MIN5）。 */
        if (typeof zuPicoStore === "object" && zuPicoStore) { try { zuPicoStore.probe(true); } catch (ePico) { } }
        if (typeof zuPicoUiSyncSettings === "function") zuPicoUiSyncSettings();   // 勾选/置灰/提示一体同步
      }
      var ac = panel.querySelector(".zu-ac-enable");   // v179：勾选态由主进程推送的 enginePatch.enabled 决定
      if (ac) ac.checked = !!(state.enginePatch && state.enginePatch.enabled);
      try { syncAutoCompactInputs(); } catch (eAc) { try { window.__zusageDiag.acPanelErr = String((eAc && eAc.stack) || eAc); } catch (_) { } }   // 防御：阈值面板渲染失败不得拖垮 syncPanel（同 syncQuotaSources 先例）
      try { syncQuotaSources(); } catch (eSrc) { try { window.__zusageDiag.quotaSrcErr = String((eSrc && eSrc.stack) || eSrc); } catch (_) { } }   // 防御：多源列表渲染失败不得拖垮实例创建（实测 SRC_FIELD_LABELS 时序可致整条状态条消失）
      try { syncNotes(); } catch (eNotes) { try { window.__zusageDiag.notesErr = String((eNotes && eNotes.stack) || eNotes); } catch (_) { } }   // 防御：更新日志渲染失败不得拖垮整个 ⚙ 面板（同 syncQuotaSources 先例）
    }
    /* ---------- v202 更新日志卡片（数据链：pluginRequest("release-notes"/"-list") → 主进程
     * 按注册 Release 渠道代拉 GitHub/GitCode 发布说明并缓存；渲染进程只传 version/force） ---------- */
    /* 状态变量必须在早期 buildPanel()（issue #55 时序）之前赋值：var 只提升声明不提升初始值，
     * 曾实测 buildPanel→syncUpdate→syncNotes 在赋值前执行把 notesSel 读成 undefined。 */
    /* 渠道：Release 渠道取本渠道 Release（verified）；market（源码）渠道取注册仓库的
     * 同号 Release 作参考正文（verified:false，浮层标注未核实）；本地目录无仓库身份，离线。 */
    function notesChannelOf(u) {
      if (!u || !u.channel || u.channel === "local") return null;
      return { flavor: u.channelHost === "gitcode" ? "gitcode" : "github", verified: u.channel === "release" };
    }
    /* 默认日志选择（唯一依据是主进程推送的可靠状态，不猜）：
     * 待重启=已装完成（markerVersion 实际写入运行目录的版本，退 pendingRelease 目标）→
     * 下载/安装中=安装目标 → 失败=保留失败目标并标注未安装 → 有新版=可用目标 → 已是最新=当前版本。 */
    function notesDefaultTarget(u) {
      if (!u || !u.supported) return null;
      if (u.restartRequired) {
        var pending = u.pendingRelease && u.pendingRelease.release;
        var v = typeof u.markerVersion === "string" && u.markerVersion ? u.markerVersion
          : pending && typeof pending.version === "string" && pending.version ? pending.version : "";
        if (v) return { version: v, status: "installed-restart" };
        if (u.phase === "updated" && u.latestVersion) return { version: u.latestVersion, status: "installed-restart" };
        return { unknown: true, status: "installed-restart" };   // 待重启但版本身份无法确定：明示，不拿其他版本冒充
      }
      if (u.phase === "downloading" || u.phase === "updating") {
        var pr = u.pendingRelease && u.pendingRelease.release;
        var v2 = pr && typeof pr.version === "string" && pr.version ? pr.version : u.latestVersion;
        return v2 ? { version: v2, status: "installing" } : null;
      }
      if (u.phase === "error" && u.lastFailure && typeof u.lastFailure.version === "string" && u.lastFailure.version) {
        return { version: u.lastFailure.version, status: "failed" };
      }
      if (u.phase === "updated" && u.latestVersion) return { version: u.latestVersion, status: "current" };   // 热文件已重载，无待重启
      if (u.phase === "available" && u.latestVersion) return { version: u.latestVersion, status: "available" };
      if (u.phase === "current" && u.currentVersion) return { version: u.currentVersion, status: "current" };
      /* 未触发检查更新（idle/检查失败等）：当前已装版本就是可靠身份，直接展示它的日志；
       * 该版本无 Release 时如实提示，可转历史版本。渠道未知也发起拉取——主进程按注册
       * 渠道门控，market/local 会被拒绝且不产生任何网络请求。 */
      if (u.currentVersion) return { version: u.currentVersion, status: "current" };
      return null;
    }
    /* ---------- v413 齿轮悬停更新日志卡：待重启红点亮起时，悬停 ⚙ 直接展示待重启版本的
     * Release 日志（形态对标宿主 UpdateReleaseNotesTooltip，规则见 overlay-ui.md）。
     * 数据独立于设置页 notesResult——面板有粘性历史选择，两边不能互相干扰；主进程 1h
     * 缓存兜底多窗与面板的重复请求。悬停只读不 ack，红点已读仍以点进「插件更新」分区为准。 */
    /* 保留 buildPanel 期懒初始化的对象：赋值行在 spawn 体内执行晚于 buildPanel 首拍
     * （issue #55 var 只提升声明的同款时序），无条件重赋会丢掉首拍预取的在途状态、
     * 令其结果被 seq 守卫弃收后重发一轮（v416 补充防御；崩溃根因见 updNoteEnsure）。 */
    var updNoteState = updNoteState || { version: "", seq: 0, loading: false, result: null, error: null };
    function updNoteTargetVersion() {
      var def = notesDefaultTarget(state.pluginUpdate);
      return def && !def.unknown && def.version ? def.version : "";
    }
    function updNoteEnsure() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) return false;
      /* issue #55 时序翻版防御：模块级赋值在 IIFE 深处，而 buildPanel 首轮经 syncUpdate →
       * updNotePrefetch 同步到达此处时可能尚未执行（v1.5.2 同款「读到 undefined 拖垮实例创建」，
       * 3.19.1 实机 coordErr 实证：spawn 半途夭折、主条整条不挂）。红点亮起才走得到本行。 */
      if (!updNoteState) updNoteState = { version: "", seq: 0, loading: false, result: null, error: null };
      var v = updNoteTargetVersion();
      if (!v) return false;
      if (updNoteState.version === v && (updNoteState.loading || updNoteState.result || updNoteState.error)) {
        updNoteRefreshTip();   // 持续悬停中（syncUpdate 每拍钩子）超时/迟到回包也能即时重画；签名幂等无 DOM 抖动
        return false;
      }
      var seq = ++updNoteState.seq;
      updNoteState.version = v; updNoteState.loading = true; updNoteState.result = null; updNoteState.error = null;
      updNoteState.at = Date.now();
      pluginRequest("release-notes", { version: v, force: false }, function (result) {
        if (inactive() || seq !== updNoteState.seq) return;   // 乱序/实例销毁守卫：旧结果不覆盖新状态
        updNoteState.loading = false;
        updNoteState.result = result && result.ok ? result : null;
        updNoteState.error = result && !result.ok ? result : null;
        updNoteRefreshTip();
      });
      return true;
    }
    function updNotePrefetch() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) return;
      updNoteEnsure();
    }   // 红点亮起即后台拉取（syncUpdate 钩子），悬停到达时多半已就绪
    function updNoteRefreshTip() {
      if (!gear) return;
      gear.__zuUpdHtml = updNoteHtml();
      if (typeof renderUpdNoteTip === "function" && typeof updNoteTipFor !== "undefined" && updNoteTipFor === gear) renderUpdNoteTip();
    }
    function updNoteHtml() {
      var v = updNoteState.version;
      if (!v) return "";
      var r = updNoteState.result;
      var subs = [];
      if (r && r.publishedAt) {
        var d = notesFmtDate(r.publishedAt);
        if (d) subs.push(d);
      }
      subs.push(L("已安装待重启，重启 ZCode 后生效", "Installed, pending restart — takes effect after restarting ZCode"));
      if (r && r.mirror) subs.push(L("GitCode 镜像（GitHub 限流回退）", "GitCode mirror (GitHub rate-limit fallback)"));
      else if (r && r.verified === false) subs.push(L("参考：同号 Release，未核实与本渠道一致", "reference: same-version release, parity with this source unverified"));
      var head = '<div class="zu-un-head"><div class="zu-un-title">' + mEsc("v" + v + L(" 更新日志", " release notes")) +
        '</div><div class="zu-un-sub">' + mEsc(subs.join(" · ")) + "</div></div>";
      var body;
      /* 回执丢失兜底（与设置页 NOTES_LOADING_TIMEOUT_MS 同款）：超时把 loading 转为可读错误，
       * 卡对同版本不再永挂「正在加载」；下一次悬停/回包到达即按新状态重画 */
      var timedOut = updNoteState.loading && Date.now() - (updNoteState.at || 0) > NOTES_LOADING_TIMEOUT_MS;
      var err = timedOut ? { reason: "network" } : updNoteState.error;
      if (updNoteState.loading && !err) {
        body = '<div class="zu-un-note">' + L("正在加载更新日志…", "Loading release notes…") + "</div>";
      } else if (err) {
        var reason = String(err.reason || "");
        var errText = String(err.error || err.message || "");
        var text = /^unknown action:/.test(errText) ? L("当前主进程为旧版本，暂不支持在线更新日志。", "The main process is outdated; online release notes are unavailable.")
          : reason === "rate-limited" ? L("暂时无法获取（API 限流）", "Temporarily unavailable (rate limited)")
          : reason === "missing" ? L("该版本暂无发布日志", "No release notes for this version")
          : reason === "unsupported-channel" || reason === "unsupported" ? L("当前来源暂不支持在线日志", "Online release notes are unavailable for this source")
          : L("暂时无法获取更新日志", "Temporarily unable to load release notes");
        body = '<div class="zu-un-note">' + text + L("　详情见 ⚙ → 插件更新。", " — see ⚙ → Plugin updates.") + "</div>";
      } else if (r && typeof r.body === "string" && r.body) {
        body = notesHtml(r.body, true).html;   // 全量渲染（64KB 钳制 + 升级注意节高亮），超帽由卡内滚动承接
      } else {
        body = '<div class="zu-un-note">' + L("暂无正文内容。", "No content.") + "</div>";
      }
      return head + '<div class="zu-un-body">' + body + "</div>";
    }
    function onGearUpdEnter() {
      if (!updDotOn()) return;   // 红点灭（含 restartNotice:false、已 ack）不弹
      if (panel.classList.contains("open")) return;   // 面板开着：更高优先级界面，不弹卡
      try { updNoteEnsure(); } catch (eUpdEns) { }
      updNoteRefreshTip();
      if (gear.__zuUpdHtml && typeof showUpdNoteTip === "function") showUpdNoteTip(gear);
    }
    function onGearUpdLeave() {
      if (typeof scheduleUpdNoteHide === "function") scheduleUpdNoteHide();
    }
    function notesPickTarget(u) {
      var def = notesDefaultTarget(u);
      if (notesSel.explicit && notesSel.version) {
        if (def && def.version === notesSel.version) return { def: def, target: def };   // 选择已被默认追上：按真实状态显示，粘性自然失效
        return { def: def, target: { version: notesSel.version, status: "history" } };
      }
      return { def: def, target: def };
    }
    function notesStatusBadge(status) {
      return {
        "installed-restart": L("已安装，待重启", "Installed, restart pending"),
        "installing": L("安装中", "Installing"),
        "failed": L("更新失败，未安装成功", "Update failed, not installed"),
        "available": L("可用版本", "Available version"),
        "current": L("当前版本", "Current version"),
        "history": L("历史版本", "History"),
      }[status] || "";
    }
    /* Release 页链接：版本为稳定语义版时指向具体 tag，否则回退 releases 列表页（market 参考入口） */
    function notesReleasePageUrl(flavor, repository, version) {
      var base = flavor === "gitcode" ? "https://gitcode.com/" : "https://github.com/";
      if (typeof repository !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repository) || repository.length > 200) return "";
      return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)
        ? base + repository + "/releases/tag/v" + version
        : base + repository + "/releases";
    }
    /* GitCode 的 tag 深链页对本项目（API 创建的）Release 一律「找不到或无权限」——平台路由
     * bug，2026-11-04 匿名实测；/releases 列表页正常。发布页链接对 GitCode 一律落到列表页，
     * GitHub 保持精确 tag 深链。 */
    function notesReachablePageUrl(url) {
      return typeof url === "string" && /^https:\/\/gitcode\.com\/[^/\s]+\/[^/\s]+\/releases\/tag\//.test(url)
        ? url.replace(/\/releases\/tag\/[^/?#]*$/, "/releases") : url;
    }
    /* 渠道未知（未检查过）时从已验证回复的发布页 URL 推导来源标签 */
    function notesHostLabel(notes) {
      var url = notes && notes.url;
      return /^https:\/\/github\.com\//.test(String(url || "")) ? "GitHub"
        : /^https:\/\/gitcode\.com\//.test(String(url || "")) ? "GitCode" : "";
    }
    function notesFmtDate(iso) {
      var t = Date.parse(String(iso || ""));
      return isFinite(t) ? new Date(t).toLocaleDateString(state.lang === "en" ? "en-US" : "zh-CN") : "";
    }
    /* ---------- 受限 Markdown：转义优先的 GFM 子集（对齐宿主更新日志渲染形态）----------
     * 支持 标题/嵌套列表(缩进上限已天然钳 3 层)/任务清单/GFM 管道表格/引用/分隔线/围栏代码/
     * 行内代码/粗斜体(粗内可套斜)/删除线(~~双波浪，宿主 singleTilde:false 同款)/链接/裸 URL；
     * HTML 一律按文本显示（宿主对 markdown 格式同款），图片默认禁用（只留 alt 文本不发请求），
     * 链接仅 https 且带上限，点击走 openExternal。_下划线强调不支持（避免 snake_case 误判）。 */
    function notesSafeLinkUrl(u) {
      return typeof u === "string" && u.length <= 600 && /^https:\/\/\S+$/.test(u) ? u : "";   // 与点击侧同款大小写敏感：HTTPS:// 渲染为文本，不产出死链按钮
    }
    /* ---------- T073 更新日志关联：本仓编号解析与社区话题入口（specs/community.md §5）----------
     * 更新日志卡片就是本插件自己的更新记录：正文里的裸 #<n> 确定指本仓（GitHub 同仓自动链接语义）；
     * 完整链接只有精确指向本仓 issues|pull/<n> 才算本仓帖，跨仓链接（含其它仓库的同形链接）保持
     * 原外链行为；非法编号（0、前导零、非数字、超上限）不识别。上限与扩展侧 ISSUE_MAX 同值（31 位有符号
     * 正整数），社区工具链同样只收这个域。 */
    var ZU_NOTES_REPO_WEB = "https://github.com/ByteRax/zcode-token-usage-statusbar";
    var ZU_NOTES_ISSUE_MAX = 2147483647;
    /* 本仓帖链接 → 帖号：只认 https＋仓库段＋issues|pull＋非零开头的纯数字（可带尾斜杠）；带查询、锚点、
     * 评论锚、多余路径或前导零的一律不认（保持原外链）。非本仓/非帖链接返回 0。 */
    function zuNotesRepoIssueOf(u) {
      var m = /^https:\/\/github\.com\/ByteRax\/zcode-token-usage-statusbar\/(?:issues|pull)\/([1-9]\d{0,9})\/?$/.exec(String(u || ""));
      var n = m ? Number(m[1]) : 0;
      return n >= 1 && n <= ZU_NOTES_ISSUE_MAX ? n : 0;
    }
    /* 社区话题入口按钮：复用 .zu-notes-lnk 的样式与键盘可达性，另带 .zu-notes-topic＋data-issue 供
     * 点击分派走 openCommunity({issue})；data-href 是旧宿主退回原帖的外跳地址（双校验后才外跳）。
     * 裸 #n 用 issues 规范页（GitHub 对 PR 号自动重定向到 /pull/<n>），有来源链接时原样保留。 */
    function zuNotesTopicBtn(n, href, label) {
      var back = zuNotesRepoIssueOf(href) ? href : ZU_NOTES_REPO_WEB + "/issues/" + n;
      return '<button type="button" class="zu-notes-lnk zu-notes-topic" data-issue="' + n + '" data-href="' + mEsc(back) + '">' +
        (label ? mEsc(label) : "#" + n) + "</button>";
    }
    function notesInline(text) {
      var out = "", last = 0, m;
      var re = /(`+)([\s\S]*?)\1|!\[([^\]]*)\]\(([^)\s]{1,600})\)|\[([^\]]{0,200})\]\(([^)\s]{1,600})\)|\*\*((?:[^*\n]|\*(?!\*)){1,300}?)\*\*|\*([^*\s][^*\n]{0,300}?)\*|~~([^~\n]{1,300}?)~~|(https:\/\/[^\s<>()\[\]{}"“”‘’]{4,400})|#([1-9]\d{0,9})\b/g;
      while ((m = re.exec(text))) {
        out += mEsc(text.slice(last, m.index));
        if (m[1] !== undefined) out += "<code>" + mEsc(m[2]) + "</code>";
        else if (m[3] !== undefined) out += mEsc(m[3] || L("图片", "image"));   // 图片禁用：仅 alt 文本
        else if (m[5] !== undefined) {
          var href = notesSafeLinkUrl(m[6]);
          var repoIssue = href ? zuNotesRepoIssueOf(href) : 0;   // T073：本仓帖链接 → 社区话题入口；跨仓原样外链
          out += repoIssue ? zuNotesTopicBtn(repoIssue, href, m[5])
            : href ? '<button type="button" class="zu-notes-lnk" data-href="' + mEsc(href) + '">' + (mEsc(m[5]) || mEsc(href)) + "</button>"
            : mEsc(m[5]) + "（" + mEsc(m[6]) + "）";
        } else if (m[7] !== undefined) out += "<strong>" + notesInline(m[7]) + "</strong>";
        else if (m[8] !== undefined) out += "<em>" + notesInline(m[8]) + "</em>";
        else if (m[9] !== undefined) out += "<del>" + notesInline(m[9]) + "</del>";
        else if (m[11] !== undefined) {   // T073：裸 #<n>（更新日志卡片=本插件更新记录，确定指本仓）
          var refIssue = Number(m[11]);
          out += refIssue >= 1 && refIssue <= ZU_NOTES_ISSUE_MAX ? zuNotesTopicBtn(refIssue, "", "") : mEsc(m[0]);
        } else {
          var bare = notesSafeLinkUrl(m[10]);
          var bareIssue = bare ? zuNotesRepoIssueOf(bare) : 0;
          out += bareIssue ? zuNotesTopicBtn(bareIssue, bare, "")
            : bare ? '<button type="button" class="zu-notes-lnk" data-href="' + mEsc(bare) + '">' + mEsc(bare) + "</button>" : mEsc(m[10]);
        }
        last = re.lastIndex;
      }
      return out + mEsc(text.slice(last));
    }
    /* 表格行拆格：首尾管道只作边界符，\| 转义为字面竖线 */
    function notesSplitRow(line) {
      var s = String(line).trim(), cells = [], cur = "";
      if (s.charAt(0) === "|") s = s.slice(1);
      if (!/\\\|$/.test(s) && s.charAt(s.length - 1) === "|") s = s.slice(0, -1);
      for (var i = 0; i < s.length; i++) {
        var c = s.charAt(i);
        if (c === "\\" && s.charAt(i + 1) === "|") { cur += "|"; i++; continue; }
        if (c === "|") { cells.push(cur.trim()); cur = ""; continue; }
        cur += c;
      }
      cells.push(cur.trim());
      return cells;
    }
    /* 分隔行 → 对齐数组（:-- left / :--: center / --: right / --- ""）；列数与表头不符即非表格 */
    function notesSepAlign(line, cols) {
      var cells = notesSplitRow(line), align = [];
      if (cells.length !== cols) return null;
      for (var i = 0; i < cells.length; i++) {
        if (!/^:?-+:?$/.test(cells[i])) return null;
        var l = cells[i].charAt(0) === ":", r = cells[i].charAt(cells[i].length - 1) === ":";
        align.push(l && r ? "center" : r ? "right" : l ? "left" : "");
      }
      return align;
    }
    /* 标题文本收尾（关闭 # 串）：去尾部空白 → 去关闭 # 串 → 再去其前空白。纯循环，无回溯。 */
    function notesHeadingText(text) {
      var end = text.length;
      while (end > 0 && /\s/.test(text.charAt(end - 1))) end--;
      var body = end;
      while (body > 0 && text.charAt(body - 1) === "#") body--;
      while (body > 0 && /\s/.test(text.charAt(body - 1))) body--;
      return text.slice(0, body > 0 ? body : end);   // 整段只有 #（如「# #」）没有正文可剥：保留，不出空标题
    }
    function notesBlocks(md) {
      var lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
      var blocks = [], para = null, list = null, quote = null, code = null, codeText = null;
      function closePara() { if (para) { blocks.push({ type: "p", text: para.join("\n") }); para = null; } }
      function closeList() { if (list) { blocks.push({ type: "list", ordered: list.levels[0].ordered, items: list.levels[0].items }); list = null; } }
      function closeQuote() { if (quote) { blocks.push({ type: "quote", text: quote.join("\n") }); quote = null; } }
      function closeAll() { closePara(); closeList(); closeQuote(); }
      /* 分隔行：≥2 列（每列至少一个 -），单列表与 `---` 分隔线/集合语义冲突不收 */
      var reSep = /^\s{0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (code !== null) {
          if (/^\s*(```|~~~)\s*$/.test(line)) { blocks.push({ type: "pre", text: codeText || "" }); code = null; }
          else codeText = codeText === null ? line : codeText + "\n" + line;
          continue;
        }
        if (/^\s*(```|~~~)/.test(line)) { closeAll(); code = "```"; codeText = null; continue; }
        if (/^\s*$/.test(line)) { closeAll(); continue; }
        /* v445：标题行改「线性捕获 + JS 收尾」。旧式 /(.+?)\s*#*\s*$/ 对「# 字 + 长串空格 + 尾字」
         * 是三次方回溯（4000 空格约 10 秒、65532 空格按外推约 70 分钟）；红点预取即同步渲染，
         * 一条这样的标题行就能把渲染进程卡死。 */
        var heading = /^(\s{0,3})(#{1,6})\s+([\s\S]+)$/.exec(line);   // [\s\S]：`.` 过不了 U+2028/2029，那会让 `.+` 回退成二次方重扫
        if (heading) { closeAll(); blocks.push({ type: "h", level: Math.min(3, heading[2].length), text: notesHeadingText(heading[3]) }); continue; }
        if (/^\s{0,3}(?:-\s*){3,}$/.test(line) || /^\s{0,3}(?:\*\s*){3,}$/.test(line) || /^\s{0,3}(?:_\s*){3,}$/.test(line)) { closeAll(); blocks.push({ type: "hr" }); continue; }
        /* GFM 表格：表头行含管道 + 次行为合法分隔行才成表；表体收到空行或首个无管道行为止，
         * 单元格补齐/截断到表头列数（列钳即表头列数，行钳 200），其余行交回主循环重处理 */
        if (line.indexOf("|") >= 0 && i + 1 < lines.length && reSep.test(lines[i + 1])) {
          var head = notesSplitRow(line), align = notesSepAlign(lines[i + 1], head.length);
          if (align) {
            closeAll();
            var rows = [];
            for (i += 2; i < lines.length && rows.length < 200; i++) {
              if (/^\s*$/.test(lines[i]) || lines[i].indexOf("|") < 0) break;
              var cells = notesSplitRow(lines[i]);
              for (var c = cells.length; c < head.length; c++) cells.push("");
              if (cells.length > head.length) cells = cells.slice(0, head.length);
              rows.push(cells);
            }
            blocks.push({ type: "table", head: head, rows: rows, align: align });
            i--;   // 抵消外层 ++，让终止行回到主循环
            continue;
          }
        }
        var item = /^(\s{0,12})(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
        if (item) {
          closePara(); closeQuote();
          var ordered = /^\s{0,12}\d/.test(line);
          if (list && list.levels[0].ordered !== ordered) closeList();
          if (!list) list = { base: -1, levels: [null, null, null] };
          if (list.base < 0) list.base = item[1].length;
          /* 层级按相对首项缩进每 2 空格一级；缩进捕获上限 12 ⇒ 天然 ≤3 层，无需额外钳制 */
          var lvl = Math.min(2, Math.max(0, Math.floor((item[1].length - list.base) / 2)));
          while (lvl > 0 && !list.levels[lvl - 1]) lvl--;   // 跳级无父挂靠就地上移，绝不丢条目
          var txt = item[2], task = /^\[([xX ])\]\s+/.exec(txt);
          var it = { text: task ? txt.slice(task[0].length) : txt, task: task ? task[1] !== " " : null, children: null };
          if (lvl === 0) {
            if (!list.levels[0]) list.levels[0] = { ordered: ordered, items: [] };
            list.levels[0].items.push(it);
          } else {
            var pArr = list.levels[lvl - 1].items, parent = pArr[pArr.length - 1];
            if (!parent.children) parent.children = { ordered: ordered, items: [] };
            list.levels[lvl] = parent.children;   // 回落再嵌套时挂到当前父项， siblings 各自成树
            parent.children.items.push(it);
          }
          continue;
        }
        var q = /^\s{0,3}>\s?(.*)$/.exec(line);
        if (q) { closePara(); closeList(); (quote = quote || []).push(q[1]); continue; }
        closeList(); closeQuote();
        (para = para || []).push(line);   // 段内软换行按作者换行保留
      }
      if (code !== null) blocks.push({ type: "pre", text: codeText || "" });
      closeAll();
      return blocks;
    }
    function notesListHtml(node, depth) {
      var out = node.ordered ? "<ol>" : "<ul>";
      for (var i = 0; i < node.items.length; i++) {
        var it = node.items[i];
        out += "<li>" + (it.task === null ? "" : '<input type="checkbox" disabled' + (it.task ? " checked" : "") + ">") + notesInline(it.text);
        if (it.children && depth < 3) out += notesListHtml(it.children, depth + 1);
        out += "</li>";
      }
      return out + (node.ordered ? "</ol>" : "</ul>");
    }
    function notesCellAttr(al) { return al ? ' style="text-align:' + al + '"' : ""; }
    function notesBlockHtml(b) {
      if (b.type === "h") return '<div class="zu-notes-h zu-notes-h' + b.level + '">' + notesInline(b.text) + "</div>";
      if (b.type === "list") return notesListHtml(b, 1);
      if (b.type === "table") {
        var out = "<table><thead><tr>", c;
        for (c = 0; c < b.head.length; c++) out += "<th" + notesCellAttr(b.align[c]) + ">" + notesInline(b.head[c]) + "</th>";
        out += "</tr></thead><tbody>";
        for (var r = 0; r < b.rows.length; r++) {
          out += "<tr>";
          for (c = 0; c < b.rows[r].length; c++) out += "<td" + notesCellAttr(b.align[c]) + ">" + notesInline(b.rows[r][c]) + "</td>";
          out += "</tr>";
        }
        return out + "</tbody></table>";
      }
      if (b.type === "quote") return "<blockquote>" + notesInline(b.text).replace(/\n/g, "<br>") + "</blockquote>";
      if (b.type === "pre") return "<pre><code>" + mEsc(b.text) + "</code></pre>";
      if (b.type === "hr") return "<hr>";
      return "<p>" + notesInline(b.text).replace(/\n/g, "<br>") + "</p>";
    }
    /* 按标题分节：只用于折叠预览与「升级注意」置顶；正文渲染永远完整，不靠标题截内容 */
    function notesSectionsOf(blocks) {
      var sections = [], cur = null;
      for (var i = 0; i < blocks.length; i++) {
        if (!cur || blocks[i].type === "h") {
          if (cur) sections.push(cur);
          cur = { title: blocks[i].type === "h" ? blocks[i].text : "", blocks: [] };
        }
        cur.blocks.push(blocks[i]);
      }
      if (cur) sections.push(cur);
      return sections;
    }
    function notesIsAttn(title) {
      return /升级|注意|兼容|Breaking|Upgrade|Attention|Important|⚠/i.test(String(title || ""));
    }
    function notesSectionHtml(sec) {
      var out = "";
      for (var i = 0; i < sec.blocks.length; i++) out += notesBlockHtml(sec.blocks[i]);
      return out;
    }
    function notesListLen(items) {
      var n = 0;
      for (var i = 0; i < items.length; i++) n += String(items[i].text || "").length + (items[i].children ? notesListLen(items[i].children.items) : 0);
      return n;
    }
    function notesSectionLen(sec) {
      var n = String(sec.title || "").length;
      for (var i = 0; i < sec.blocks.length; i++) {
        var b = sec.blocks[i];
        n += String(b.text || "").length + (b.items ? notesListLen(b.items) : 0) +
          (b.head ? b.head.join("").length + b.rows.join("").length : 0);
      }
      return n;
    }
    /* 折叠预览：整节切分（不截半节），预览取前面的节到约 600 字符为止；「升级注意」类
     * 标题的节无论位置都完整可见并高亮。折叠态明确提示还有更多内容，不静默丢弃。 */
    /* 渲染入口：正文先钳长（缓存层也会截，这里兜底直传路径），4 连以上反引号归一为
     * 三连——行内代码正则对长反引号串是多项式回溯（实测 8KB 数百 ms、64KB 分钟级），
     * 外部正文不可信，必须在进正则前拆掉引爆串。 */
    var NOTES_MAX_RENDER_CHARS = 64 * 1024;
    function notesHtml(md, expanded) {
      md = String(md || "").slice(0, NOTES_MAX_RENDER_CHARS).replace(/`{4,}/g, "```");
      var sections = notesSectionsOf(notesBlocks(md));
      var attn = [], normal = [];
      for (var i = 0; i < sections.length; i++) (notesIsAttn(sections[i].title) ? attn : normal).push(sections[i]);
      if (expanded) {
        var full = "";
        for (i = 0; i < normal.length; i++) full += notesSectionHtml(normal[i]);
        for (i = 0; i < attn.length; i++) full += '<div class="zu-notes-attn">' + notesSectionHtml(attn[i]) + "</div>";
        return { html: full, more: false };
      }
      var html = "", count = 0, shown = 0;
      for (i = 0; i < normal.length; i++) {
        if (count >= 600 && shown > 0) break;
        html += notesSectionHtml(normal[i]); count += notesSectionLen(normal[i]); shown++;
      }
      for (i = 0; i < attn.length; i++) html += '<div class="zu-notes-attn">' + notesSectionHtml(attn[i]) + "</div>";
      return { html: html, more: shown < normal.length };
    }
    function requestNotes(version, force) {
      if (!version || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates"))) return;
      var seq = ++notesReqSeq;
      notesLoadedVersion = version; notesResult = null; notesError = { reason: "loading" };
      notesAutoTriedVersion = version;   // 手动/切换请求自己负责加载：防止 syncNotes 自动分支对同版本再触发（重复拉取反馈环）
      notesRequestedAt = Date.now();
      syncNotes();
      pluginRequest("release-notes", { version: version, force: force === true }, function (result) {
        if (inactive() || seq !== notesReqSeq) return;   // 乱序/实例销毁守卫：旧结果不覆盖新选择
        notesResult = result && result.ok ? result : null;
        notesError = result && !result.ok ? result : null;
        syncNotes();
      });
    }
    function requestNotesList(force) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) return;
      var seq = ++notesListSeq;
      notesHistoryState = "loading";
      renderNotesHistory();
      pluginRequest("release-notes-list", { force: force === true }, function (result) {
        if (inactive() || seq !== notesListSeq) return;
        notesHistory = result && result.ok && Array.isArray(result.releases) ? result : null;
        notesHistoryError = result && !result.ok ? result : null;
        notesHistoryState = "done";
        renderNotesHistory();
      });
    }
    function renderNotesHistory() {
      var histPanel = panel.querySelector(".zu-notes-history");
      if (!histPanel || histPanel.hidden) return;
      var rows = notesHistory && notesHistory.releases;
      var cur = notesPickTarget(state.pluginUpdate).target;
      var sig = notesHistoryState + "|" + (rows ? rows.map(function (r) { return r.tag; }).join(",") : "") +
        "|" + (notesHistoryError ? String(notesHistoryError.reason || notesHistoryError.error || "err") : "") +
        "|" + (cur && cur.version ? cur.version : "");   // 选中版本变化也要重绘（aria-current 即时迁移）
      if (sig === notesHistorySig) return;
      notesHistorySig = sig;
      var html = "";
      if (notesHistoryState === "loading") html = '<div class="zu-notes-hist-note">' + L("正在加载历史版本…", "Loading version history…") + "</div>";
      else if (!rows) {
        var reason = notesHistoryError ? String(notesHistoryError.reason || "") : "";
        var errText = notesHistoryError ? String(notesHistoryError.error || notesHistoryError.message || "") : "";
        html = '<div class="zu-notes-hist-note">' + (/^unknown action:/.test(errText) ? L("当前主进程为旧版本，暂不支持在线历史版本。", "The main process is outdated; online history is unavailable.")
          : reason === "rate-limited" ? L("暂时无法获取历史版本（API 限流），可稍后重试。", "Version history is temporarily unavailable (rate limited); try again later.")
          : reason === "unsupported-channel" || reason === "unsupported" ? L("当前来源暂不支持在线日志。", "Online release notes are not available for this source.")
          : reason ? L("暂时无法获取历史版本，可重试。", "Version history is temporarily unavailable; retry.")
          : L("暂无历史版本记录。", "No version history yet.")) + "</div>";
        if (reason && reason !== "unsupported-channel" && reason !== "unsupported" && !/^unknown action:/.test(errText)) {
          html += '<button type="button" class="zu-notes-hist-retry">' + L("重试", "Retry") + "</button>";   // 失败态给重试入口（force 绕过缓存）
        }
      } else {
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          html += '<button type="button" class="zu-notes-hist-item" data-version="' + mEsc(r.version) + '"' +
            (cur && cur.version === r.version ? ' aria-current="true"' : "") + '><span class="zu-notes-hist-ver">' + mEsc(r.tag) +
            '</span><span class="zu-notes-hist-name">' + mEsc(r.name !== r.tag ? r.name : notesFmtDate(r.publishedAt)) + "</span></button>";
        }
        html += '<div class="zu-notes-hist-note">' + L("仅列出正式发布的版本；更早的历史版本可能未收录。", "Stable releases only; older versions may be missing.") + "</div>";
      }
      histPanel.innerHTML = html;
    }
    function syncNotes() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates")) return;
      var u = state.pluginUpdate;
      var badge = panel.querySelector(".zu-notes-badge");
      var meta = panel.querySelector(".zu-notes-meta");
      var body = panel.querySelector(".zu-notes-body");
      var histBtn = panel.querySelector(".zu-notes-history-btn");
      var backBtn = panel.querySelector(".zu-notes-back");
      var toggle = panel.querySelector(".zu-notes-toggle");
      var link = panel.querySelector(".zu-notes-link");
      var retry = panel.querySelector(".zu-notes-retry");
      var histPanel = panel.querySelector(".zu-notes-history");
      if (!badge || !meta || !body || !histBtn || !backBtn || !toggle || !link || !retry || !histPanel) return;
      var ch = notesChannelOf(u);
      var pick = notesPickTarget(u);
      var def = pick.def, target = pick.target;
      /* 空状态：渠道明确为 market/local 时不联网（market 有注册仓库时给明确标注的参考链接）；
       * 版本身份缺失时明示，不冒充。渠道未知但有当前版本时不再空转——走下方正常流程，
       * 由主进程渠道门控裁决（本地/源码渠道会被拒绝且零网络开销）。 */
      var emptyKey = "";
      if (!target) emptyKey = !u || !u.supported ? "inactive" : "nomatch";
      else if (target.unknown) emptyKey = "unknown";   // 待重启但版本身份无法确定：明示，不冒充
      else if (!ch && u && u.channel === "local") emptyKey = "local";   // 本地目录：无仓库身份，不联网
      if (emptyKey) {
        notesBodySig = ""; body.innerHTML = ""; body.setAttribute("aria-busy", "false");
        badge.textContent = ""; badge.style.display = "none";
        meta.textContent = emptyKey === "local" ? L("本地目录来源不联网，暂无更新日志。", "Directory sources stay offline; no release notes.")
          : emptyKey === "unknown" ? L("已安装待重启，但无法确定本次安装的版本，暂不显示更新日志。", "Waiting for restart, but the installed version can't be determined; notes are hidden.")
          : L("尚未检查或没有可靠的版本身份；检查更新后这里会显示对应版本的日志。", "No reliable version identity yet; run a check to see matching notes.");
        histBtn.hidden = true; histPanel.hidden = true;
        backBtn.hidden = true;
        toggle.hidden = true; retry.hidden = true;
        link.hidden = true; link.removeAttribute("data-href");
        return;
      }
      /* Release 渠道：按 target 拉取并渲染 */
      var visible = panel.classList.contains("open") && activeSettingsSec() === "update";
      if (visible && notesAutoTriedVersion !== target.version) {
        notesAutoTriedVersion = target.version;   // 每个目标只自动拉一次；失败后靠手动重试，不做高频轮询
        requestNotes(target.version, false);
        return;
      }
      if (notesError && notesError.reason === "loading" && Date.now() - notesRequestedAt > NOTES_LOADING_TIMEOUT_MS) {
        notesError = { reason: "network", message: "timeout" };   // 回执丢失兜底：不再永挂「正在加载」，转可重试
      }
      var loading = notesError && notesError.reason === "loading" && notesLoadedVersion === target.version;
      var status = target.status === "history" ? "history" : def && def.version === target.version ? def.status : "history";
      badge.style.display = "";
      badge.textContent = notesStatusBadge(status) + " · v" + target.version;
      badge.classList.toggle("zu-notes-warn", status === "failed");
      /* 未核实标注：market（源码）渠道展示的是注册仓库的同号 Release，不冒充本渠道已核实内容 */
      var unverified = (ch ? ch.verified === false : notesLoadedVersion === target.version &&
        !!(notesResult && notesResult.verified === false));
      var srcLabel = ch ? (ch.flavor === "gitcode" ? "GitCode" : "GitHub")
        : notesHostLabel(notesLoadedVersion === target.version ? notesResult : null);
      if (notesLoadedVersion === target.version && notesResult && notesResult.mirror) {
        srcLabel = L("GitCode 镜像（GitHub 限流回退）", "GitCode mirror (GitHub rate-limit fallback)");   // 镜像回退如实标注实际来源
      }
      var metaText = notesLoadedVersion === target.version && notesResult && notesResult.cachedAt
        ? (srcLabel ? L("来源：", "Source: ") + srcLabel : "") +
          (notesResult.stale ? L(" · 正在显示缓存，最近获取：", " · showing cache, fetched: ") : L(" · 缓存于：", " · cached: ")) + (isFinite(notesResult.cachedAt) ? notesFmtDate(new Date(Math.min(notesResult.cachedAt, 8.64e15)).toISOString()) : "")
        : loading ? L("正在加载更新日志…", "Loading release notes…")
        : srcLabel ? L("来源：", "Source: ") + srcLabel + (ch && ch.flavor === "gitcode" && u.channelRepo ? " · " + u.channelRepo : "") : "";
      if (unverified && notesLoadedVersion === target.version && notesResult) {
        metaText += (metaText ? " " : "") + L("· 参考：同号 Release，未核实与本渠道一致", "· reference: same-version release, parity with this source unverified");
      }
      meta.textContent = metaText;
      var notesProved = notesLoadedVersion === target.version &&
        ((notesResult && typeof notesResult.url === "string") || (notesError && notesError.reason === "missing"));
      histBtn.hidden = !(ch || notesProved);   // 渠道已知或已被回复证实为 Release 渠道才提供历史版本
      /* 粘性选择的返回入口：默认目标存在且与当前不同时可见；安装状态变化时由此轻量收敛 */
      var backVisible = !!(notesSel.explicit && def && def.version && def.version !== target.version);
      backBtn.hidden = !backVisible;
      if (backVisible) backBtn.textContent = L("返回默认版本 v", "Back to v") + def.version;
      if (histPanel.hidden) notesHistorySig = "";   // 收起后下次展开强制重绘（状态可能已变）；开合只由用户点击驱动
      var pageUrl = ch ? notesReleasePageUrl(ch.flavor, u.channelRepo, target.version) : "";
      if (notesLoadedVersion === target.version && notesResult && notesResult.mirror && typeof notesResult.url === "string" &&
          notesResult.url.length <= 600 && /^https:\/\/(github|gitcode)\.com\//.test(notesResult.url)) {
        pageUrl = notesResult.url;   // 镜像回退：链接指向内容实际来源的发布页
      }
      if (!pageUrl && notesProved && notesResult && typeof notesResult.url === "string" &&
          notesResult.url.length <= 600 && /^https:\/\/(github|gitcode)\.com\//.test(notesResult.url)) pageUrl = notesResult.url;
      pageUrl = notesReachablePageUrl(pageUrl);   // 主路径与镜像/未核实回退统一：GitCode tag 深链是平台 bug 页，落到可达的列表页
      if (pageUrl) {
        link.hidden = false; link.setAttribute("data-href", pageUrl);
        link.textContent = unverified ? L("参考：发布页（未核实与本渠道一致）", "Reference: releases page (parity unverified)") : L("完整发布说明", "Full release notes");
      }
      else { link.hidden = true; link.removeAttribute("data-href"); }
      retry.hidden = !(notesError && notesLoadedVersion === target.version && ["rate-limited", "network", "error"].indexOf(notesError.reason) >= 0);
      /* 正文：签名幂等——内容没变不重建，保滚动位置与焦点 */
      var rendered = null, html = "", sig = "";
      if (loading) { html = '<p class="zu-notes-more">' + L("正在加载更新日志…", "Loading release notes…") + "</p>"; sig = "loading|" + target.version; }
      else if (notesResult && notesLoadedVersion === target.version && typeof notesResult.body === "string") {
        rendered = notesHtml(notesResult.body, notesExpanded);
        html = rendered.html;
        if (rendered.more) html += '<p class="zu-notes-more">' + L("还有更多内容，点下方「展开全部」。", "More content below — use \"Expand\" to show it all.") + "</p>";
        sig = "ok|" + target.version + "|" + notesExpanded + "|" + html.length;
      } else if (notesError && notesLoadedVersion === target.version) {
        var reason = String(notesError.reason || "");
        html = '<p class="zu-notes-more">' + (reason === "missing" ? L("此版本暂无更新日志（可能尚未发布 Release）。", "No release notes for this version (release may not exist yet).")
          : reason === "rate-limited" ? L("暂时无法获取（API 限流），可点「重试」。", "Temporarily unavailable (rate limited); use \"Retry\".")
          : reason === "unsupported-channel" || reason === "unsupported" ? L("当前来源暂不支持在线日志。", "Online release notes are not available for this source.")
          : /^unknown action:/.test(String(notesError.error || "")) ? L("当前主进程为旧版本，暂不支持在线日志。", "The main process is outdated; online notes are unavailable.")
          : reason === "loading" ? L("正在加载更新日志…", "Loading release notes…")
          : L("暂时无法获取，可点「重试」。", "Temporarily unavailable; use \"Retry\".")) + "</p>";
        sig = "err|" + target.version + "|" + reason;
      } else { html = '<p class="zu-notes-more">' + L("正在加载更新日志…", "Loading release notes…") + "</p>"; sig = "pending|" + target.version; }
      if (sig !== notesBodySig || (!body.innerHTML && html)) {   // 后者：buildPanel 重建骨架后闭包签名残留，强制回填正文
        notesBodySig = sig;
        body.innerHTML = html;
        body.setAttribute("aria-busy", loading ? "true" : "false");
      }
      /* v520（issue #573）：折叠预览已包含全部内容（折叠渲染 more=false，展开/收起渲染相同）且未处于
       * 展开态时，按钮一并隐藏——只按「日志已加载」显示会让短日志出现点了没反应的死按钮。展开态
       * 渲染恒 more=false（内容已全部显示），不能用它判定：按当前态判会把「收起」入口误藏，故加 !notesExpanded */
      toggle.hidden = !(notesResult && notesLoadedVersion === target.version) ||
        !!(rendered && rendered.more === false && !notesExpanded);
      toggle.textContent = notesExpanded ? L("收起", "Collapse") : L("展开全部", "Expand all");
      if (notesHistoryState === "" && !histPanel.hidden) requestNotesList(false);
    }
    /* ---------- v179 自动压缩阈值（⚙ 面板渲染与提交的单一出口） ---------- */
    /* v426：模式由 .zu-ac-mode 下拉显式选择（v420 双域隐式约定废弃），解析按下拉值驱动——
     * percent=30-99 整数；tokens=≥100000，保留 k/K/M 后缀（如 300k）；留空=default；
     * 其余（含另一模式的合法值）=null。writeConfig/引擎 hook 同限，此处拦截只为不把非法值发出去。 */
    function parseAcValue(raw, mode) {
      var s = String(raw == null ? "" : raw).trim();
      if (s === "") return { mode: "default", value: "" };
      if (mode !== "tokens") {
        var p = Math.round(Number(s));
        return isFinite(p) && p >= 30 && p <= 99 ? { mode: "percent", value: p } : null;
      }
      var m = s.match(/^(\d+(?:\.\d+)?)([kKmM])$/);
      var n = Math.round(m ? parseFloat(m[1]) * (m[2].toLowerCase() === "k" ? 1000 : 1000000) : Number(s));
      return isFinite(n) && n >= 100000 ? { mode: "tokens", value: n } : null;
    }
    /* v420：tokens 模式回显规整形式（整除千位显示 k 后缀，如 300000→300k） */
    function formatAcValue(mode, value) {
      var n = Number(value);
      if (mode !== "tokens" || !isFinite(n)) return String(value);
      return n >= 1000 && n % 1000 === 0 ? (n / 1000) + "k" : String(n);
    }
    /* v436：切模式时数值跟随换算（percent↔tokens 双向），基准=当前会话上下文窗口
     * （lastBand.cw，与 acWarningText 同源），取不到按 1,000,000 兜底。仅本侧合法值
     * 才换算（空/非法保持原样，交状态行校验提示），结果钳进对侧合法域
     * （tokens≥100k、percent 30-99）。只改输入框显示，不提交——仍由 input change 落盘。 */
    function acConvertOnModeSwitch(sel) {
      var input = panel.querySelector(".zu-ac-value");
      if (!input || document.activeElement === input) return;
      var toMode = sel.value === "tokens" ? "tokens" : "percent";
      var parsed = parseAcValue(input.value, toMode === "tokens" ? "percent" : "tokens");
      if (!parsed || parsed.mode === "default") return;   // 空=default：切模式保持留空语义，不伪造数值
      var cw = lastBand && isFinite(lastBand.cw) && lastBand.cw > 0 ? lastBand.cw : 1000000;
      var n = toMode === "tokens" ? Math.round(cw * parsed.value / 100) : Math.round(parsed.value / cw * 100);
      input.value = formatAcValue(toMode, toMode === "tokens" ? Math.max(100000, n) : Math.min(99, Math.max(30, n)));
    }
    function acModeOf(cfg) {
      if (!cfg || typeof cfg !== "object") return { mode: "default", value: "" };
      if (cfg.enabled === false) return { mode: "disabled", value: "" };
      if (isFinite(cfg.thresholdPercent)) return { mode: "percent", value: String(cfg.thresholdPercent) };
      if (isFinite(cfg.thresholdTokens)) return { mode: "tokens", value: String(cfg.thresholdTokens) };
      if (isFinite(cfg.bufferTokens)) return { mode: "buffer", value: String(cfg.bufferTokens) };
      return { mode: "default", value: "" };
    }
    function syncAutoCompactInputs() {
      var input = panel.querySelector(".zu-ac-value");   // v188：留空=跟随引擎默认；v420：tokens 回显（300k 规整形式）
      var modeSel = panel.querySelector(".zu-ac-mode");   // v426：模式下拉（percent/tokens）
      var cur = acModeOf(state.enginePatch && state.enginePatch.config);
      if (input && document.activeElement !== input) input.value = cur.mode === "percent" || cur.mode === "tokens" ? formatAcValue(cur.mode, cur.value) : "";
      if (modeSel && document.activeElement !== modeSel) modeSel.value = cur.mode === "tokens" ? "tokens" : "percent";   // default/disabled/buffer 显示 percent（buffer 协议保留不暴露）
      /* v190：注入开关关闭时数值行没有意义，整行隐藏 */
      var acRow = input && input.closest ? input.closest("label") : null;
      if (acRow) acRow.hidden = !!(state.enginePatch && state.enginePatch.enabled === false) || state.enginePatch == null;
      acRefreshStatusLine();
      try { syncCompactModelControls(); } catch (eCm) { if (typeof window !== "undefined" && window.__zusageDiag) window.__zusageDiag.cmPanelErr = String((eCm && eCm.stack) || eCm); }
    }
    /* v445：状态行（引擎状态 + 数值行按当前模式的实时校验提示）单独成函数——切模式
     * 换算后只重算它，不回写输入框（整段 sync 会把换算结果抹回已保存值；而换算前的
     * sync 是按新模式校验旧值，留下的「百分比需在 30-99」红字会挂在已合法的新值旁）。 */
    function acRefreshStatusLine() {
      var node = panel.querySelector(".zu-ac-status");
      if (!node) return;
      var input = panel.querySelector(".zu-ac-value"), modeSel = panel.querySelector(".zu-ac-mode");
      var ep = state.enginePatch;
      var text = "";
      if (!ep) text = L("主进程补丁模块未加载；完全重启 ZCode 后可用。", "Engine patch module not loaded; fully restart ZCode first.");
      else if (!ep.enabled && ep.state === "off") text = L("阈值开关关闭：新会话使用引擎默认阈值。", "Threshold switch off: new sessions use the built-in threshold.");
      else {
        var m = {
          applied: L("已注入", "Injected"),
          unsupported_build: L("当前客户端引擎版本不在支持名单，等待插件更新", "This engine build is not supported yet; wait for a plugin update"),
          engine_missing: L("未找到引擎文件", "Engine file not found"),
          busy: L("引擎文件被占用，重启 ZCode 后重试", "Engine file is busy; restart ZCode and retry"),
          error: L("注入失败", "Injection failed"),
        };
        /* v225（issue #191）：桌面 build 已登记而引擎 sha 脱钩 = 引擎文件被单独热更，
         * 与"全新桌面版本"分开明示；lastError 后缀此时与 sha 重复，不再拼接。 */
        var drift = ep.state === "unsupported_build" && ep.drifted;
        var sha12 = typeof ep.engineSha256 === "string" && ep.engineSha256.length >= 12 ? ep.engineSha256.slice(0, 12) : "";
        var base = drift
          ? L("客户端引擎文件已被单独热更" + (sha12 ? "（sha " + sha12 + "…）" : "") + "，自动压缩阈值暂不可用；等待插件适配，可将该 sha 前缀反馈给维护者加快登记",
              "The engine file was hot-updated separately" + (sha12 ? " (sha " + sha12 + "…)" : "") + "; the auto-compact threshold is unavailable until the plugin adapts — reporting this sha prefix to the maintainer speeds up registration")
          : (m[ep.state] || ep.state);
        text = base + (ep.build ? " · " + ep.build : "") +
          (ep.state === "applied" ? L("；已运行会话保持旧阈值，新会话生效", "; running sessions keep the old threshold, new sessions apply") : "") +
          (ep.lastError && ep.state !== "applied" && !drift ? " · " + ep.lastError : "");
      }
      var warn = acWarningText();
      /* v194→v426：数值行实时校验按 .zu-ac-mode 下拉模式——percent 30-99、tokens ≥100k（支持 k/M 后缀），非法在状态行提示，提交侧同步拒绝 */
      var acv = input && input.value != null ? String(input.value).trim() : "";
      var acMode = modeSel && modeSel.value === "tokens" ? "tokens" : "percent";
      var bad = acv !== "" && !parseAcValue(acv, acMode);
      var msg = (bad ? (acMode === "tokens" ? L("⚠ Token 数需 ≥100k，支持 k/M 后缀（如 300k）；数字低于 100k 失焦自动取 100k", "⚠ Tokens must be ≥100k; k/M suffix allowed (e.g. 300k); numbers below 100k are clamped to 100k on blur")
        : L("⚠ 百分比需在 30-99 之间", "⚠ Percent must be between 30 and 99")) : "") +
        (warn ? (bad ? "\n" : "") + warn : "");
      node.textContent = text + (msg ? "\n" + msg : "");
      node.classList.toggle("zu-ac-warn", !!(warn || bad));
    }
    function acTargetTokens(mc, cw) {
      if (mc.mode === "default" || mc.mode === "disabled") return null;
      var RESERVE = 21000;   // 引擎输出预留上限（policy.ts PREFLIGHT 常量；实际 min(maxOut,21K)，此处近似）
      var th = mc.mode === "percent" ? Math.min(cw * (parseFloat(mc.value) / 100), cw - RESERVE)   // v194：总窗口口径（与引擎 hook 同式），极端值钳在有效窗口内
        : mc.mode === "tokens" ? parseFloat(mc.value)
          : (cw - RESERVE) - parseFloat(mc.value);
      return isFinite(th) ? th : null;
    }
    function acWarningText() {
      var ep = state.enginePatch;
      if (!ep || !ep.enabled || ep.state !== "applied") return "";
      var mc = acModeOf(ep.config);
      var cw = lastBand && lastBand.cw;
      var cur = lastBand && isFinite(lastBand.pct) ? lastBand.pct : null;
      if (!cw || cur == null) return "";
      var th = acTargetTokens(mc, cw);
      if (th == null) return "";
      return th / cw * 100 < cur ? L("⚠ 目标阈值低于当前用量，可能立即触发压缩", "⚠ Target threshold is below current usage; compaction may trigger immediately") : "";
    }
    function sendAutoCompactConfig() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("autoCompactThreshold")) return;
      var input = panel.querySelector(".zu-ac-value");
      if (!input) return;
      var value = input.value.trim();
      /* v194→v426：按下拉模式解析（percent 30-99；tokens ≥100k 支持 k/M），非法不提交（状态行实时提示），避免非法值写进 autocompact.json。
       * v438：tokens 模式纯数字/带 kM 后缀但低于 100k（如 65、65k）失焦自动钳到 100k 回显并提交（用户规格）；非数字仍提示不提交。 */
      var modeSel = panel.querySelector(".zu-ac-mode");
      var acIsTokens = !!(modeSel && modeSel.value === "tokens");
      var parsed = parseAcValue(value, acIsTokens ? "tokens" : "percent");
      if (value !== "" && !parsed) {
        if (acIsTokens && /^\d+(?:\.\d+)?[kKmM]?$/.test(value)) {
          input.value = formatAcValue("tokens", 100000);
          parsed = { mode: "tokens", value: 100000 };
        } else { showSettingsFeedback(true); return; }
      }
      showSettingsFeedback(false, true);
      /* v188：留空=跟随引擎默认（default，value 不上线）；v420：有值按解析模式提交（percent/tokens） */
      pluginRequest("autocompact-config", { mode: parsed.mode, value: parsed.mode === "default" ? undefined : parsed.value }, function (result) {
        if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("autoCompactThreshold"))) return;
        if (result.ok) {
          if (result.config) { if (!state.enginePatch) state.enginePatch = { enabled: false, state: "off" }; state.enginePatch.config = result.config; }
          showSettingsFeedback(false, false);
        } else showSettingsFeedback(true);
        syncAutoCompactInputs();   // 成败都回写主进程真值（失败回滚为主进程现值）
      });
    }
    function srcStatusText(sv) {
      if (sv.busy) return L("查询中…", "Querying…");
      if (sv.circuitOpen === true) {   // 单源熔断：中性提示 + 本地时间；字段缺失（旧主进程）不渲染，行为与此前逐字一致
        var cu = new Date(sv.circuitUntil);
        var hhmm = typeof sv.circuitUntil === "number" && isFinite(sv.circuitUntil) && !isNaN(cu.getTime())
          ? ("0" + cu.getHours()).slice(-2) + ":" + ("0" + cu.getMinutes()).slice(-2) : "";
        return hhmm ? L("连续查询失败，已暂停自动查询，将于 " + hhmm + " 重试", "Repeated query failures; automatic queries are paused until " + hhmm)
          : L("连续查询失败，已暂停自动查询", "Repeated query failures; automatic queries are paused");
      }
      var m = { ok: L("查询成功", "Query succeeded"), idle: L("待查询", "pending"), not_configured: L("未配置凭据", "credential missing"),
        disabled: L("已关闭", "off"),
        auth_failed: L("认证失效", "auth failed"), no_plan: L("无订阅", "no subscription"),
        rate_limited: L("限流中", "rate limited"), network_error: L("查询失败", "failed"),
        parse_error: L("响应异常", "bad response"), unsupported: L("不支持", "unsupported") };
      return m[sv.status] || sv.status || "";
    }

    var cmEditSerial = 0, cmBusy = false;
    var cmCatalogSnapshot = [], cmFetchState = "idle", cmRenderedSupported = null, cmRenderedModel = null;
    function cmPanelOpen() {
      return !!(panel.classList && typeof panel.classList.contains === "function" && panel.classList.contains("open"));
    }
    function cmSupported() { return !!(state.enginePatch && state.enginePatch.summaryModelSupported); }
// 目录、保存可并行；每个请求只结算一次，未入队或回调被淘汰时也要解锁。
    function cmRequest(payload, done) {
      var settled = false, id = "", timer = setTimeout(finish, 20000);
      timer.unref?.();
      function finish(result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        forgetPluginRequest(id);
        if (!inactive()) done(result);
      }
      id = pluginRequest("autocompact-config", payload, finish);
      if (!id) finish();
    }
    function fetchCompactModelCatalog() {
      if (!cmSupported() || cmFetchState === "loading" || inactive() || !cmPanelOpen()) return;
      cmFetchState = "loading";
      syncCompactFetchButton();
      cmRequest({ mode: "summary-list" }, function (res) {
        if (res && res.ok && res.config && Array.isArray(res.config.models)) {
          cmCatalogSnapshot = res.config.models.filter(function (m) { return m && m.providerId && m.modelId; });
          cmFetchState = "loaded";
        } else cmFetchState = "failed";
        if (cmPanelOpen()) syncCompactModelControls(true);
      });
    }
    function syncCompactFetchButton() {
      var btn = panel.querySelector(".zu-cm-fetch");
      if (!btn) return;
      var count = cmCatalogSnapshot.length, label = L("获取模型列表", "Fetch models");
      if (cmFetchState === "loading") label = L("获取中…", "Fetching…");
      else if (cmFetchState === "failed") label = L("获取失败，重试", "Fetch failed. Retry");
      else if (cmFetchState === "loaded") label = count
        ? L("刷新模型列表（" + count + "）", "Refresh models (" + count + ")")
        : L("未获取到模型，重新获取", "No models found. Retry");
      btn.disabled = !cmSupported() || cmFetchState === "loading";
      btn.setAttribute("aria-busy", String(cmFetchState === "loading"));
      if (btn.textContent !== label) btn.textContent = label;
    }
    function cmSaved() {
      var sm = state.enginePatch && state.enginePatch.summaryModel;
      return sm && sm.providerId && sm.modelId ? sm : null;
    }
    function cmKey(m) { return m ? JSON.stringify([m.providerId, m.modelId]) : ""; }
    function cmCatalog() { return cmSupported() ? cmCatalogSnapshot : []; }
    function cmFind(key) {
      var catalog = cmCatalog();
      for (var i = 0; i < catalog.length; i++) if (cmKey(catalog[i]) === key) return catalog[i];
      return null;
    }
    function cmFillSelect(sel, items, current, labelFor) {
      sel.textContent = "";
      for (var i = 0; i < items.length; i++) {
        var opt = document.createElement("option");
        opt.value = items[i].value;
        opt.textContent = labelFor(items[i]);
        sel.appendChild(opt);
      }
      sel.value = current;
      if (sel.value !== current && items.length) sel.value = items[0].value;
    }
    function syncCompactModelControls(force) {
      var wrap = panel.querySelector(".zu-cm-wrap");
      if (!wrap) return;
      var supported = cmSupported(), saved = cmSaved();
      wrap.hidden = !supported && !saved;
      if (wrap.hidden || !cmPanelOpen()) return;
      syncCompactFetchButton();
      var mSel = panel.querySelector(".zu-cm-model"), lSel = panel.querySelector(".zu-cm-level");
      if (!mSel || !lSel || cmBusy) return;
      if (!force && supported === cmRenderedSupported && (document.activeElement === mSel || document.activeElement === lSel)) return;
      cmRenderedSupported = supported;
      cmRenderedModel = saved;
      var catalog = cmCatalog(), currentVal = cmKey(saved);
      var savedInCatalog = saved && cmFind(currentVal);
      var items = [{ value: "", key: "", model: null }];
      for (var i = 0; i < catalog.length; i++) items.push({ value: cmKey(catalog[i]), key: cmKey(catalog[i]), model: catalog[i] });
      if (saved && !savedInCatalog) items.splice(1, 0, { value: currentVal, key: currentVal, model: { providerId: saved.providerId, modelId: saved.modelId, providerName: saved.providerId, levels: [] } });
      cmFillSelect(mSel, items, currentVal, function (it) {
        if (!it.model) return L("跟随会话模型", "Follow session model");
        return String(it.model.providerName || it.model.providerId) + " · " + it.model.modelId;
      });
      mSel.title = saved ? mSel.selectedOptions[0].textContent : "";
      mSel.disabled = cmBusy;
      syncCompactLevelOptions();
    }
    function syncCompactLevelOptions(forceDefault) {
      var lSel = panel.querySelector(".zu-cm-level"), mSel = panel.querySelector(".zu-cm-model");
      if (!lSel || !mSel) return;
      var key = mSel.value || "", found = cmFind(key);
      var saved = cmSaved();
      var levels = found && Array.isArray(found.levels) ? found.levels : [];
      var defLevel = found && found.defaultLevel ? found.defaultLevel : (levels.length ? levels[levels.length - 1] : "");
      var curLevel = "";
      if (!forceDefault && saved && key === cmKey(saved) && saved.reasoningLevel) curLevel = saved.reasoningLevel;
      var items = [{ value: "", text: defLevel ? L("默认（" + defLevel + "）", "Default (" + defLevel + ")") : L("默认档位", "Default level") }];
      for (var j = 0; j < levels.length; j++) items.push({ value: levels[j], text: levels[j] });
      if (curLevel && levels.indexOf(curLevel) < 0) items.push({ value: curLevel, text: curLevel + (found ? L("（已移除）", " (removed)") : "") });
      cmFillSelect(lSel, items, curLevel, function (it) { return it.text; });
      lSel.disabled = cmBusy || !found || (!levels.length && !curLevel);
    }
    function cmMatchesSaved(model) {
      var saved = cmSaved();
      return cmKey(saved) === cmKey(model) && (saved && saved.reasoningLevel) === (model && model.reasoningLevel);
    }
    function sendCompactModelConfig(next, serial, prevSaved) {
      if (cmBusy || !cmMatchesSaved(prevSaved)) { syncCompactModelControls(true); return; }
      if (next && !cmSupported()) { showSettingsFeedback(true, false, L("当前引擎不支持独立压缩模型", "This engine does not support a separate compaction model")); syncCompactModelControls(true); return; }
      cmBusy = true;
      var mSel = panel.querySelector(".zu-cm-model"), lSel = panel.querySelector(".zu-cm-level");
      if (mSel) mSel.disabled = true;
      if (lSel) lSel.disabled = true;
      showSettingsFeedback(false, true);
      cmRequest({ mode: "summary-model", value: { expected: prevSaved, next: next } }, function (result) {
        if (serial !== cmEditSerial) return;
        cmBusy = false;
        var ep = state.enginePatch, ok = !!(result && result.ok && result.config);
// 主进程先广播再回执；已收到新模型或档位时以广播为准。
        if (ok && ep && cmMatchesSaved(prevSaved)) {
          ep.config = result.config;
          ep.summaryModel = result.config.summaryModel || null;
        }
        var err = !ok && result ? String(result.error || "") : "";
// 「reasoning level not supported」含档位已下线的场景——刷新列表救不回，提示要指明另选档位。
        showSettingsFeedback(!ok, false,
          err === "summary reasoning level not supported" ? L("该档位已下线，请另选档位", "This level is no longer offered; pick another")
            : /^(refresh model catalog|summary model not in host catalog)$/.test(err) ? L("请刷新模型列表后重试", "Refresh the model list and retry") : "");
        syncCompactModelControls(true);
      });
    }
    function onCompactModelChanged() {
      if (cmBusy || !cmMatchesSaved(cmRenderedModel)) { syncCompactModelControls(true); return; }
      var mSel = panel.querySelector(".zu-cm-model");
      if (!mSel) return;
      var key = mSel.value || "", found = cmFind(key);
      var prev = cmSaved();
      var issuedAt = ++cmEditSerial;
      syncCompactModelControls(/* 确认或写入前仍显示已保存的选择 */ true);
      if (!key && prev) { sendCompactModelConfig(null, issuedAt, prev); return; }
      if (!found) return;
      var sm = { providerId: found.providerId, modelId: found.modelId };
      var crossProvider = !prev || prev.providerId !== found.providerId;
      function commit() {
        if (issuedAt !== cmEditSerial) { syncCompactModelControls(true); return; }
        sendCompactModelConfig(sm, issuedAt, prev);
      }
      if (crossProvider) {
        if (typeof zuConfirm !== "function") return;
        var provLabel = String(found.providerName || found.providerId);
        zuConfirm(
          L("使用独立模型压缩上下文？", "Use a separate model for compaction?"),
          L("手动、自动和超窗压缩的摘要都将改由「" + provLabel + " · " + found.modelId + "」生成（含会话历史与代码内容），会话主模型不变；该设置对所有桌面会话生效。所选模型不可用时会自动回退会话模型。仅对新加载补丁引擎的会话生效。",
            "Summaries for manual, auto and overflow compaction will be generated by \"" + provLabel + " · " + found.modelId + "\" (including chat history and code). Your chat model stays unchanged, and this applies to all desktop sessions. Falls back to the session model on failure. Applies to sessions running the patched engine."),
          L("确认使用", "Use this model"),
          commit
        );
      } else commit();
    }
    function onCompactLevelChanged() {
      if (cmBusy) { syncCompactLevelOptions(); return; }
      var mSel = panel.querySelector(".zu-cm-model"), lSel = panel.querySelector(".zu-cm-level");
      if (!mSel || !lSel || !mSel.value) return;
// 聚焦时广播不重建下拉，旧档位不能连带写回另一窗口已换掉的模型。
      var found = cmFind(mSel.value);
      if (!found || lSel.disabled || !cmMatchesSaved(cmRenderedModel) || !cmRenderedModel ||
          found.providerId !== cmRenderedModel.providerId || found.modelId !== cmRenderedModel.modelId) { syncCompactModelControls(true); return; }
      var sm = { providerId: found.providerId, modelId: found.modelId };
      var lv = String(lSel.value || "").trim();
      if (lv) sm.reasoningLevel = lv;
      var serial = ++cmEditSerial;
      sendCompactModelConfig(sm, serial, cmSaved());
    }
    function showSettingsFeedback(error, pending, detail) {
      var node = panel.querySelector(".zu-settings-feedback-status");
      if (!node) return;
      node.textContent = pending ? (state.pluginUpdate && state.pluginUpdate.feedbackVersion >= 1 ? L("操作已发出，等待确认…", "Sent; awaiting confirmation…") : L("操作已发出；保存确认需重启后端", "Sent; restart the backend for save confirmation")) : error ? (detail || L("保存失败，请重试", "Save failed; try again")) : L("已保存", "Saved");
      node.classList.toggle("zu-feedback-error", !!error);
    }
    function showSourceFeedback(id, error, pending, text) {
      sourceFeedback[id] = { error: !!error, pending: !!pending, text: text || "" };   // text：千问登录等自定义反馈（重建行时保留）
      var rows = panel.querySelectorAll(".zu-src-row[data-src]");
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].getAttribute("data-src") !== String(id)) continue;
        var node = rows[i].querySelector(".zu-src-feedback");
        if (!node) return;
        node.textContent = text || (pending ? (state.pluginUpdate && state.pluginUpdate.feedbackVersion >= 1 ? L("操作已发出，等待确认…", "Sent; awaiting confirmation…") : L("操作已发出；保存确认需重启后端", "Sent; restart the backend for save confirmation")) : error ? L("操作失败，请重试", "Action failed; try again") : L("已保存", "Saved"));
        node.classList.toggle("zu-feedback-error", !!error);
        return;
      }
    }
    /* ---------- v132 模型拉取（收编 zcode-model-puller，挂宿主设置页）----------
     * 挂载点：官方「模型设置 → 自定义供应商」的「+ 添加模型」按钮左侧（锚
     * data-testid=model-provider-add-model-button），与额度 chip 同款 enhance/restore
     * 契约（render/heavy 双对账 + 位置兜回，React 不清理手动属性/兄弟节点）。
     * 供应商归属：优先读设置页表单里的 http(s) Base URL 匹配主进程供应商列表，唯一命中
     * 直接拉取；否则单供应商直用、多供应商弹选择。模型 id 是远端 /models 响应内容，弹窗
     * 全部 innerHTML 拼接处经 mEsc 转义。mpAsk 25s 兜底：旧主进程不识别 action 时提示
     * 完全重启而非永久 loading。 */
    var mpModal = null, mpHostBtn = null;
    var mpWaiters = [];
    var MP_HOST_ANCHOR = '[data-testid="model-provider-add-model-button"]';
    /* v309 确认前自动探测：勾选 ≤24 个才逐个发最小请求验证（并发 4），全部通过才写入；
     * 有失败自动取消勾选并保留弹窗展示原因（可重新勾选强制添加）。数量上限防异常全选
     * 大列表时弹窗被探测阻塞（>24 直接保存，与旧版行为一致）。 */
    var MP_TEST_MAX = 24, MP_TEST_CONC = 4;
    function mEsc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
    function mpAsk(action, extra, done, timeoutMs) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) return "";
      var settled = false, requestId = "";
      function cancel() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        var index = mpWaiters.indexOf(cancel);
        if (index >= 0) mpWaiters.splice(index, 1);
        if (typeof pluginRequestCallbacks !== "undefined") delete pluginRequestCallbacks[requestId];
      }
      function finish(result) {
        if (settled) return;
        cancel();
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) return;
        done(result || { ok: false, error: "no response" });
      }
      var timer = setTimeout(function () { finish(null); }, timeoutMs || 25000);
      if (timer && typeof timer.unref === "function") timer.unref();
      mpWaiters.push(cancel);
      requestId = pluginRequest(action, extra, finish);
    }
    function mpErrorText(err) {
      var s = (err && err.error) || err || "";
      if (s === "no response") {
        return L("请求超时：多候选端点全部无响应，或主进程仍是旧版（模型拉取需完全退出并重开 ZCode 加载）。", "Timed out: every candidate endpoint hung, or the main process is outdated (fully quit and reopen ZCode to load model pulling).");
      }
      if (s === "unavailable") {
        return L("主进程可能仍是旧版：模型拉取需完全退出并重开 ZCode 加载。", "The main process may be outdated: fully quit and reopen ZCode to load model pulling.");
      }
      return String(s);
    }
    /* 探测结果 → 人话（v309）：path 类必须带宿主实际请求 URL——Base URL 少 /v1 这类错配
     * 的诊断价值全在这一行；kind 与主进程 classifyProbeStatus 对齐，摘录已在主进程脱敏 */
    function mpProbeFailText(result) {
      var r = result || {};
      var kind = String(r.kind || "");
      var detail = (r.url ? "\n" + r.url : "") + (r.snippet ? "\n" + r.snippet : "");
      if (kind === "auth") return L("鉴权失败：API Key 无效或无权限（HTTP " + (r.status || "?") + "）", "Auth failed: API key invalid or unauthorized (HTTP " + (r.status || "?") + ")") + detail;
      if (kind === "path") return L("路径不匹配（HTTP " + (r.status || "?") + "）：宿主实际请求 " + (r.url || "") + "。OpenAI 兼容接口的 Base URL 通常需要以 /v1 结尾；Anthropic 协议由客户端自动补 /v1、无需手写。",
        "Path mismatch (HTTP " + (r.status || "?") + "): the client actually requests " + (r.url || "") + ". OpenAI-compatible base URLs usually need to end with /v1; the Anthropic protocol auto-appends /v1.") + (r.snippet ? "\n" + r.snippet : "") +
        (r.tried && r.tried.length ? "\n" + L("已尝试自动修复（候选也失败）：" + r.tried.join("、"), "Auto-repair tried (candidate also failed): " + r.tried.join(", ")) : "");
      if (kind === "rate") return L("被限流（HTTP 429）：模型可达但被限流，稍后重试。", "Rate limited (HTTP 429): reachable but throttled; retry later.") + detail;
      if (kind === "bad_request") return L("请求被拒绝（HTTP 400）：模型名可能不存在或参数不被接受。", "Rejected (HTTP 400): the model id may not exist or params are not accepted.") + detail;
      if (kind === "server") return L("服务端错误（HTTP " + (r.status || "?") + "）。", "Server error (HTTP " + (r.status || "?") + ").") + detail;
      if (kind === "timeout") return L("超时：网关无响应（15 秒）。", "Timed out: gateway not responding (15s).") + detail;
      if (kind === "network") return L("网络错误：无法连接。", "Network error: cannot connect.") + detail;
      if (kind === "provider") return L("供应商配置不可用。", "Provider config unavailable.") + detail;
      if (kind === "unsupported") return L("该接口类型不支持自动探测。", "This API type does not support auto testing.") + detail;
      if (kind === "reasoning") return L("思考档位被上游拒绝（HTTP " + (r.status || "?") + "）：自动写实未成功" + (r.accepted && r.accepted.length ? "，上游接受 " + r.accepted.join("/") : "") + "。可稍后在模型设置的思考下拉手动选择。", "Reasoning level rejected by the upstream (HTTP " + (r.status || "?") + "): auto-heal failed" + (r.accepted && r.accepted.length ? "; the upstream accepts " + r.accepted.join("/") : "") + ". Pick a level later in the model settings.") + detail;
      return L("请求失败" + (r.status ? "（HTTP " + r.status + "）" : "") + "。", "Request failed" + (r.status ? " (HTTP " + r.status + ")" : "") + ".") + detail;
    }
    /* 弹窗行元数据（v130）：ctx/out 可见小字，档位与全量进 title；数值 k/M 紧凑格式。
     * issue #236：无任何证据（无 meta 或全空）时给「未获取配置」中性小字，不再静默按默认写入；
     * 主进程目录补拉中（effortsFetching）时换成「档位补拉中…」状态，用户知道在等什么。 */
    function mpMetaParts(meta, fetching) {
      /* v312：能力/输入正证据也算「获取到配置」——只有能力的模型不再误显「未获取配置」 */
      var hasCaps = !!(meta && ((meta.inputFormat && (meta.inputFormat.supportsImage || meta.inputFormat.supportsPdf || meta.inputFormat.supportsVideo || meta.inputFormat.supportsAudio))
        || meta.supportsJsonSchemaOutput === true || meta.supportsMidConversationSystem === true || meta.supportsToolCall === false));
      if (!meta || (!meta.contextWindow && !meta.maxOutputTokens && !(meta.efforts && meta.efforts.length) && !hasCaps)) {
        if (fetching) {
          return {
            visible: L("档位补拉中…", "efforts pulling…"),
            title: L("思考档位目录正在后台补拉，完成后重新拉取即可显示", "The reasoning-level catalog is being fetched in the background; pull again once it lands"),
          };
        }
        return {
          visible: L("未获取配置", "no config fetched"),
          title: L("未获取到提供商侧配置，写入后保持 ZCode 默认（思考档位/上下文等可在模型设置手动调整）", "No provider-side config fetched; ZCode defaults apply after sync (adjust reasoning/context in model settings)"),
        };
      }
      var fmt = function (n) {
        n = +n;
        if (!isFinite(n) || n <= 0) return "";
        if (n >= 1000000) return (Math.round(n / 100000) / 10) + "M";
        if (n >= 1000) return Math.round(n / 1000) + "k";
        return String(n);
      };
      var visible = [], title = [];
      if (meta.contextWindow) { visible.push(L("上下文 " + fmt(meta.contextWindow), "ctx " + fmt(meta.contextWindow))); title.push("ctx " + fmt(meta.contextWindow)); }
      if (meta.maxOutputTokens) { visible.push(L("输出 " + fmt(meta.maxOutputTokens), "out " + fmt(meta.maxOutputTokens))); title.push("out " + fmt(meta.maxOutputTokens)); }
      if (meta.efforts && meta.efforts.length) title.push(L("思考档位 ", "reasoning ") + meta.efforts.join("/"));
      /* v312 能力/输入匹配徽标：写实的正证据一览（图/PDF/JSON） */
      var caps = [];
      if (meta.inputFormat && meta.inputFormat.supportsImage) caps.push(L("图", "img"));
      if (meta.inputFormat && meta.inputFormat.supportsPdf) caps.push("PDF");
      if (meta.supportsJsonSchemaOutput) caps.push("JSON");
      if (caps.length) { visible.push(caps.join("·")); title.push(caps.join("/")); }
      if (!visible.length && !title.length) return null;
      return { visible: visible.join(" · "), title: title.join(" · ") };
    }
    /* 通用弹窗壳：body 级遮罩（面板同族变量配色），Esc/遮罩/✕ 关闭，返回遮罩节点供调用方绑内容事件 */
    function openMpShell(titleText, bodyHtml) {
      cleanupMpModal();
      var ov = document.createElement("div");
      ov.className = "zu-mp-ov";
      ov.innerHTML = '<div class="zu-mp-modal" role="dialog" aria-modal="true" aria-label="' + mEsc(titleText || L("选择要同步的模型", "Choose models to sync")) + '">' +
        (titleText ? '<div class="zu-mp-head"><div class="zu-mp-title">' + mEsc(titleText) + '</div>' +
        '<button type="button" class="zu-mp-close" aria-label="' + L("关闭", "Close") + '">✕</button></div>' :
        '<button type="button" class="zu-mp-close zu-mp-close-abs" aria-label="' + L("关闭", "Close") + '">✕</button>') + bodyHtml + "</div>";
      ov.classList.toggle("zu-light", !themeDark);   // 弹窗不在 bar 作用域，自带类随主题换装
      document.body.appendChild(ov);
      mpModal = ov;
      mpModalDispose = cleanupMpModal;
      mpModalThemeSync = function (lite) { ov.classList.toggle("zu-light", lite); };
      ov.querySelector(".zu-mp-close").addEventListener("click", cleanupMpModal);
      ov.addEventListener("mousedown", function (e) { if (e.target === ov) cleanupMpModal(); });
      /* Esc 升捕获相 + stopPropagation 对齐词包查看 rotPkKey 协议（05 分片）：mp 壳是视口
       * 最顶层（z-index 拉满），Esc 必须先关弹窗——冒泡相监听会被焦点所在面板的 keydown
       * （closeSettings+stopPropagation）截胡，弹窗留存而设置面板被关（v342 实报） */
      function onEsc(e) {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        cleanupMpModal();
      }
      document.addEventListener("keydown", onEsc, true);
      ov.__zuMpEsc = onEsc;
      return ov;
    }
    /* v652 联系与支持弹窗：设置底栏入口（specs/contact-support.md），同一弹窗并排展示二维码卡——
     * v864 起三卡（联系我 / 打赏我 / 领红包）等宽等高、绿金红三色强调；艺术码按宿主主题取深/浅版，纯本地零联网。
     * 二维码可点击放大：弹窗内预览层展示白底黑白标准码（最高扫码兼容）；Escape 分层——第一次关预览、
     * 第二次关弹窗，关预览后焦点回到原二维码按钮。艺术码加载失败自动降级同类型标准码一次，标准码再失败
     * 给占位与重试（不循环、不跨卡替换，live region 播报）。生命周期令牌 = gen（弹窗代际：关闭/主题换装
     * 递增）× cardAttempt（每卡尝试序号）× img.isConnected，所有异步 load/error 回调先核验再动 DOM；
     * 焦点打开落关闭钮、Tab 循环、关闭经 mpWaiters 还焦入口；状态不持久化、不写任何配置。 */
    function openContactSupportModal() {
      /* 重复打开：no-op，聚焦当前弹窗 */
      if (mpModal && mpModal.classList && mpModal.classList.contains("zu-cs-ov")) {
        var againBtn = mpModal.querySelector(".zu-mp-close");
        if (againBtn && againBtn.focus) againBtn.focus();
        return mpModal;
      }
      var triggerEl = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : (panel.querySelector(".zu-settings-contact") || null);
      /* 卡片数据驱动：类型（对应 ZU_CS_QR_ASSETS 键）、图标、标题、说明与放大预览文案全在这张表里 */
      var ZU_CS_META = [
        { type: "contact", icon: "chat", title: L("联系我", "Contact Me"),
          hint: L("微信扫码 · 交流与建议", "WeChat · Feedback"),
          previewTitle: L("微信联系作者", "Contact via WeChat"),
          previewHint: L("微信扫一扫添加作者", "Scan with WeChat to contact the author"),
          alt: L("微信二维码", " WeChat QR code") },
        { type: "support", icon: "coffee", title: L("打赏我", "Buy Me a Coffee"),
          hint: L("微信扫码 · 请我喝杯咖啡", "WeChat · Buy me a coffee"),
          previewTitle: L("微信赞赏作者", "Support via WeChat"),
          previewHint: L("微信扫一扫赞赏作者", "Scan with WeChat to support the author"),
          alt: L("微信二维码", " WeChat QR code") },
        { type: "redpacket", icon: "redpacket", title: L("领红包", "Claim a Reward"),
          hint: L("支付宝扫码 · 领取红包", "Alipay · Claim a reward"),
          previewTitle: L("支付宝扫码领红包", "Claim an Alipay Reward"),
          previewHint: L("打开支付宝扫一扫领取红包", "Scan with Alipay to claim your reward"),
          previewNote: L("红包金额及领取条件以支付宝活动页面为准。", "Rewards and eligibility are subject to the terms shown in Alipay."),
          alt: L("支付宝红包二维码", " Alipay reward QR code") }
      ];
      var OVERVIEW_TITLE = L("联系与支持", "Contact & Support");
      var bodyHtml = '<div class="zu-cs-overview"><p class="zu-cs-sub">' +
        L("欢迎交流使用体验，感谢你对开源项目的支持。", "Feedback is welcome. Thank you for supporting this open-source project.") + '</p><div class="zu-cs-cards">';
      for (var mi = 0; mi < ZU_CS_META.length; mi++) {
        var mm = ZU_CS_META[mi];
        bodyHtml += '<article class="zu-cs-card zu-cs-card-' + mm.type + '"><h3 class="zu-cs-card-title"><span class="zu-cs-ico" aria-hidden="true">' + zuIcon(mm.icon, 17) + '</span>' + mm.title + '</h3>' +
          '<div class="zu-cs-qrbox" data-zu-cs-box="' + mm.type + '"></div>' +
          '<p class="zu-cs-hint">' + mm.hint + '</p></article>';
      }
      bodyHtml += '</div></div>' +
        /* v685 名单互切入口（specs/supporters.md）：内容底部、上边框分隔的单行按钮，单层切换到名单弹窗；
         * 移动远控页不渲染（与底栏入口同门，TEST-MATRIX IPC02） */
        ((typeof mobileMode !== "undefined" && mobileMode) ? "" : '<div class="zu-cs-supnav"><button type="button" class="zu-cs-supnav-btn">' + L("查看支持者名单", "View supporters") + ' <span class="zu-cs-supnav-arrow" aria-hidden="true">›</span></button></div>') +
        '<p class="zu-cs-live zu-cs-sr" role="status" aria-live="polite"></p>' +
        /* 放大预览层（v870）：盖在弹窗内容区之上，说明/标准码由 openPreview 按卡片填入；无标题行，
         * 右上唯一「✕」钮——外观关闭形、语义是返回（aria/悬停提示报「返回」）：只关预览回总览，
         * 不关整个弹窗（关弹窗仍走 Escape 分层/遮罩/壳关闭钮） */
        '<div class="zu-cs-preview" hidden>' +
          '<button type="button" class="zu-cs-preview-back" aria-label="' + L("返回", "Back") + '" data-tip="' + L("返回", "Back") + '">✕</button>' +
          '<div class="zu-cs-preview-body">' +
            '<div class="zu-cs-preview-qrbox"><img class="zu-cs-preview-img" alt="" draggable="false"></div>' +
            '<p class="zu-cs-preview-hint"></p>' +
            '<p class="zu-cs-preview-note"></p>' +
          '</div></div>';

      var gen = 0;                                  /* 弹窗代际：主题换装/清理时递增，旧回调一律丢弃 */
      var cardStyle = {}, cardFailed = {}, cardAttempt = {};
      for (var si = 0; si < ZU_CS_META.length; si++) {   /* 当前样式 / 链是否耗尽 / 尝试序号，按卡片类型分键 */
        cardStyle[ZU_CS_META[si].type] = "art";
        cardFailed[ZU_CS_META[si].type] = false;
        cardAttempt[ZU_CS_META[si].type] = 0;
      }

      function metaOf(type) {
        for (var i = 0; i < ZU_CS_META.length; i++) if (ZU_CS_META[i].type === type) return ZU_CS_META[i];
        return ZU_CS_META[0];
      }
      function assetOf(type, style) {
        var a = typeof ZU_CS_QR_ASSETS === "undefined" ? null : ZU_CS_QR_ASSETS[type];
        if (!a) return "";
        if (style === "standard") return a.standard || "";
        return themeDark ? (a.artDark || "") : (a.artLight || "");
      }
      function setLive(text) {
        var live = ov.querySelector(".zu-cs-live");
        if (live && live.textContent !== undefined) live.textContent = text || "";
      }
      function failBox(type) {
        var box = document.createElement("div");
        box.className = "zu-cs-qr zu-cs-qr-fail";
        var t = document.createElement("span");
        t.className = "zu-cs-failtext";
        t.textContent = L("二维码暂不可用", "QR code temporarily unavailable");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "zu-cs-retry zu-cs-btn";
        btn.textContent = L("重试", "Retry");
        btn.addEventListener("click", function () {
          if (!ov.isConnected) return;
          cardFailed[type] = false;          /* 状态机 Retry：同卡新尝试，重置为艺术码加载 */
          cardStyle[type] = "art";
          cardAttempt[type]++;
          renderQr(ov.querySelector('[data-zu-cs-box="' + type + '"]'), type);
        });
        box.appendChild(t);
        box.appendChild(btn);
        return box;
      }
      /* 渲染一张二维码：按当前 cardStyle 装载；同一次尝试内 art 失败自动降级 standard 一次，
       * standard 再失败置 cardFailed 并给占位（状态机 LoadingArt/LoadingStandard/Failed）。
       * 图片包在放大按钮里（整码可点，data-zu-cs-qr 供弹窗级委托识别）。 */
      function renderQr(container, type) {
        if (!container) return;
        container.innerHTML = "";
        if (cardFailed[type] || !assetOf(type, cardStyle[type]) || !assetOf(type, "standard")) {
          cardFailed[type] = true;
          container.appendChild(failBox(type));
          return;
        }
        var meta = metaOf(type);
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "zu-cs-qrbtn";
        btn.setAttribute("data-zu-cs-qr", type);
        btn.setAttribute("data-tip", L("点击放大二维码", "Click to enlarge QR code"));
        btn.setAttribute("aria-label", meta.title + L("（点击放大二维码）", " (click to enlarge)"));
        var img = document.createElement("img");
        img.className = "zu-cs-img";
        img.alt = meta.title + meta.alt;
        img.draggable = false;
        var myGen = gen, myAttempt = ++cardAttempt[type], seq = 0;
        function alive() { return myGen === gen && myAttempt === cardAttempt[type] && ov.isConnected && img.isConnected; }
        function assign(src) { seq++; img.__zuCsSeq = seq; img.src = src; }
        img.addEventListener("load", function () {
          if (!alive() || img.__zuCsSeq !== seq) return;
          setLive("");
        });
        img.addEventListener("error", function () {
          if (!alive() || img.__zuCsSeq !== seq) return;
          if (cardStyle[type] === "art") {
            cardStyle[type] = "standard";    /* 同一尝试内自动降级同类型标准码一次，绝不跨卡替换 */
            assign(assetOf(type, "standard"));
            return;
          }
          cardFailed[type] = true;
          container.innerHTML = "";
          container.appendChild(failBox(type));
          setLive(meta.title + L("二维码加载失败", " QR code failed to load"));
        });
        btn.appendChild(img);
        container.appendChild(btn);
        assign(cardStyle[type] === "standard" ? assetOf(type, "standard") : assetOf(type, "art"));
      }
      var ov = openMpShell(OVERVIEW_TITLE, bodyHtml);
      ov.classList.add("zu-cs-ov");   /* openMpShell 写死 className，弹窗专属样式靠此后加类生效（v342 同款） */
      var modal = ov.querySelector(".zu-mp-modal");
      var head = ov.querySelector(".zu-mp-head");
      var overview = ov.querySelector(".zu-cs-overview");
      var previewLayer = ov.querySelector(".zu-cs-preview");
      var pvImg = ov.querySelector(".zu-cs-preview-img");
      var pvHint = ov.querySelector(".zu-cs-preview-hint");
      var pvNote = ov.querySelector(".zu-cs-preview-note");
      var previewType = "", previewReturn = null;
      /* 预览图加载失败（内嵌 data URI，概率极低）：藏图并经 live region 播报，下次打开预览时清空重取 */
      pvImg.addEventListener("error", function () {
        if (!previewType) return;
        pvImg.hidden = true;
        setLive(L("二维码加载失败", " QR code failed to load"));
      });
      /* 放大预览：只换资源与文案、不重建节点；总览区与标题栏置 inert＋aria-hidden，焦点落右上「返回」。
       * 标题只进对话框 aria-label（v867 去掉可见标题行），读屏仍报当前预览的是哪张码 */
      function openPreview(type, fromBtn) {
        var meta = metaOf(type);
        var src = assetOf(type, "standard");
        if (!src || cardFailed[type]) return;
        previewType = type;
        previewReturn = fromBtn || null;
        pvHint.textContent = meta.previewHint;
        pvNote.textContent = meta.previewNote || "";
        pvNote.hidden = !meta.previewNote;
        pvImg.alt = meta.previewTitle + meta.alt;
        pvImg.hidden = false;
        setLive("");
        pvImg.src = src;
        head.setAttribute("inert", "");
        head.setAttribute("aria-hidden", "true");
        overview.setAttribute("inert", "");
        overview.setAttribute("aria-hidden", "true");
        modal.setAttribute("aria-label", meta.previewTitle);
        previewLayer.hidden = false;
        var back = ov.querySelector(".zu-cs-preview-back");
        if (back && back.focus) back.focus();
      }
      function closePreview(restoreFocus) {
        if (!previewType) return;
        var type = previewType;
        previewType = "";
        previewLayer.hidden = true;
        pvImg.removeAttribute("src");
        head.removeAttribute("inert");
        head.removeAttribute("aria-hidden");
        overview.removeAttribute("inert");
        overview.removeAttribute("aria-hidden");
        modal.setAttribute("aria-label", OVERVIEW_TITLE);
        if (restoreFocus) {
          /* 原按钮已随主题换装重渲染时，回到同类型当前按钮 */
          var target = previewReturn && previewReturn.isConnected !== false ? previewReturn : ov.querySelector('[data-zu-cs-qr="' + type + '"]');
          if (target && target.focus) { try { target.focus(); } catch (e) { } }
        }
        previewReturn = null;
      }
      /* 点击放大：弹窗级委托（二维码按钮无逐卡监听）；预览层右上「返回」回总览并还焦——预览层没有独立
       * 关闭钮，关整个弹窗仍走 Escape（分层）/遮罩/壳关闭钮（v867 用户反馈：预览 ✕ 直接关弹窗太重） */
      ov.addEventListener("click", function (e) {
        var t = e.target;
        var btn = t && t.closest ? t.closest("[data-zu-cs-qr]") : null;
        if (btn) openPreview(btn.getAttribute("data-zu-cs-qr"), btn);
      });
      ov.querySelector(".zu-cs-preview-back").addEventListener("click", function () { closePreview(true); });
      /* Escape 分层：接管壳的捕获相监听（同一位置、同一 flag，cleanupMpModal 照常摘除）——预览开着时
       * 只关预览，否则沿用壳行为关整个弹窗；不叠第二个 Escape 监听 */
      var shellEsc = ov.__zuMpEsc;
      var onEsc = function (e) {
        if (e.key !== "Escape") return;
        if (previewType) {
          e.preventDefault();
          e.stopPropagation();
          closePreview(true);
          return;
        }
        shellEsc(e);
      };
      document.removeEventListener("keydown", shellEsc, true);
      document.addEventListener("keydown", onEsc, true);
      ov.__zuMpEsc = onEsc;
      /* Tab 焦点循环（捕获相，随弹窗清理摘除）：预览开着时只在预览层内循环 */
      var tabTrap = function (e) {
        if (e.key !== "Tab") return;
        var nodes = (previewType ? previewLayer : ov).querySelectorAll("button");
        var els = [];
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i];
          if (el.hidden || (el.closest && el.closest("[hidden]"))) continue;   /* 自身或祖先隐藏（如收起的预览层）不可达 */
          if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) continue;
          els.push(el);
        }
        if (!els.length) return;
        var active = document.activeElement;
        var inside = active && ov.contains ? ov.contains(active) : false;
        if (e.shiftKey && (active === els[0] || !inside)) { e.preventDefault(); els[els.length - 1].focus(); }
        else if (!e.shiftKey && (active === els[els.length - 1] || !inside)) { e.preventDefault(); els[0].focus(); }
      };
      document.addEventListener("keydown", tabTrap, true);
      /* 清理：走 mpWaiters（cleanupMpModal 关壳时统一回调），还焦仅在入口仍存在时执行（状态机 Dispose） */
      function csCleanup() {
        var idx = mpWaiters.indexOf(csCleanup);
        if (idx >= 0) mpWaiters.splice(idx, 1);
        gen++;
        document.removeEventListener("keydown", tabTrap, true);
        if (triggerEl && triggerEl.focus && triggerEl.isConnected !== false) { try { triggerEl.focus(); } catch (e) { } }
      }
      mpWaiters.push(csCleanup);
      /* 主题换装：包装 mpModalThemeSync（壳自带 zu-light 同步之后追加）——艺术码重取当前主题资源并
       * 递增 gen 作废旧回调；保持标准码选择（状态机 Theme changed）。预览层只展示标准码，无需换装。 */
      var prevThemeSync = mpModalThemeSync;
      mpModalThemeSync = function (lite) {
        if (prevThemeSync) prevThemeSync(lite);
        if (!ov.isConnected) return;
        gen++;
        for (var i = 0; i < ZU_CS_META.length; i++) {
          var type = ZU_CS_META[i].type;
          if (cardFailed[type]) continue;
          /* 艺术码重取新主题资源；标准码卡（含降级在途）也照常重渲染以保持选择——
           * 否则在途标准码回调被 gen 作废后无人重建，后续 error 会被吞掉（R2 MINOR-1） */
          renderQr(ov.querySelector('[data-zu-cs-box="' + type + '"]'), type);
        }
      };
      for (var ri = 0; ri < ZU_CS_META.length; ri++) renderQr(ov.querySelector('[data-zu-cs-box="' + ZU_CS_META[ri].type + '"]'), ZU_CS_META[ri].type);
      /* v685 名单互切：入口只读（不读名单、不发请求）；v701 起名单无查询态，互切只重开视图（supLastGood 秒开） */
      var supnavBtn = ov.querySelector(".zu-cs-supnav-btn");
      if (supnavBtn) supnavBtn.addEventListener("click", function () { openSupportersModal(); });
      var closeBtn = ov.querySelector(".zu-mp-close");
      if (closeBtn && closeBtn.focus) closeBtn.focus();   /* 打开时聚焦可见关闭按钮 */
      return ov;
    }
    /* v685 支持者名单弹窗：设置底栏「鸣谢与支持」入口（specs/supporters.md），复用 openMpShell 壳的
     * 只读公开名单视图（九态：loading/ready/empty/refreshing/stale/error/offline 有缓存与无缓存/
     * unavailable）。数据只经 supporters-get 单向按需读取；渲染端对回包全字段运行时类型防御，
     * 坏形立即按错误处理；名单内容一律 textContent（绝不把动态数据喂 innerHTML，innerHTML 仅限
     * 静态骨架与 zuIcon 图标）。排序只用可公开字段：month 降序、null 月最后、同月按 id 字符串升序。
     * 生命周期令牌 = requestSeq（请求代际：清理/重发递增、回执先经回调表摘除）× ov.isConnected，
     * 迟到 IPC 一律丢弃；本地 12s 兜底超时（unref）。
     * v701 方案 A+ 紧凑改版（2026-12-08 设计定稿）：名单即主体——头部压缩为「标题行+一行次级感谢
     * 文案」，五列自适应网格最多完整六行（v913 起，原三行）、超出仅名单区独立滚动（@container 按名单实际宽度降列，
     * 样式见 06 分片）；旧「折叠 9 条/展开/31+ 搜索筛选分页」机制随滚动视图整体移除（长名单滚动即
     * 达），链路查询态 supChainState 随之删除，⇄ 二维码弹窗保持单层互切（重开零查询态）。语言切换
     * 随面板重建、无持久化；主题切换保持重渲、零新请求。 */
    /* v698 上一次有效快照（会话级内存，跨弹窗开关保留、重启即清）：打开名单先渲它（refreshing 态）
     * 再后台更新——消除「每次打开都在读取名单」的空窗（用户 2026-12-08 体验反馈）。 */
    var supLastGood = null;
    function openSupportersModal() {
      /* 重复打开：no-op，聚焦当前弹窗 */
      if (mpModal && mpModal.classList && mpModal.classList.contains("zu-sup-ov")) {
        var againSup = mpModal.querySelector(".zu-mp-close");
        if (againSup && againSup.focus) againSup.focus();
        return mpModal;
      }
      var triggerEl = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : (panel.querySelector(".zu-settings-supporters") || panel.querySelector(".zu-settings-contact") || null);
      var capable = false;
      try { capable = !!(window && window.__zusagePluginState && window.__zusagePluginState.supporters === true); } catch (eSupCap) { }
      var TITLE = L("鸣谢与支持", "Supporters");
      var requestSeq = 0;          /* 请求代际：清理/重发递增，旧回执作废（迟到达丢弃的唯一令牌） */
      var liveRequestId = "";      /* 在途 pluginRequest id：清理时从回调表摘除（照 mpAsk cancel 手法） */
      var inflight = false;
      var supView = {
        data: null,                /* 校验通过的快照 {schemaVersion,revision,updatedAt,supporters:[...]} */
        updatedAt: "", checkedAt: "", stale: false,
        refreshing: false,         /* 刷新本地态：保持旧布局，仅状态行提示 */
        kind: capable ? "loading" : "unavailable"   /* loading|ready|error|offlinenodata|unavailable；empty 为派生形态 */
      };
      var bodyHtml = '<div class="zu-sup-body">' +
        /* v701 方案 A+ 头部：标题行（壳 title+心形）下仅一行左对齐次级感谢文案；大心 Hero、
         * 「因为有你们」副标题删除（2026-12-08 设计定稿 §4） */
        '<p class="zu-sup-sub">' + L("感谢每一份支持，让开源持续发生。", "Thank you for keeping open source going.") + '</p>' +
        '<div class="zu-sup-rule" aria-hidden="true"></div>' +
        /* 工具栏单行：左名单标题，右真实人数 + 刷新（v701 Tooltip 改「刷新支持者名单」） */
        '<div class="zu-sup-listhead"><strong>' + L("支持者名单", "Supporters list") + '</strong><span class="zu-sup-metarow"><span class="zu-sup-count" hidden></span>' +
        '<button type="button" class="zu-sup-refresh" aria-label="' + L("刷新支持者名单", "Refresh supporters") + '" title="' + L("刷新支持者名单", "Refresh supporters") + '">' + zuIcon("refresh", 14) + '</button></span></div>' +
        '<p class="zu-sup-status" role="status" aria-live="polite" hidden></p>' +
        /* v701：Grid 与滚动容器拆分——外层 .zu-sup-scroll 只在超过行高上限时滚（v913 起六行，overscroll 不外传后方页面），
         * 内层 .zu-sup-grid 五列自适应，列数按名单实际宽度 @container 降列（CSS 见 06 分片） */
        '<div class="zu-sup-scroll"><div class="zu-sup-grid" hidden></div></div>' +
        '<div class="zu-sup-statebox" role="status" aria-live="polite" hidden></div>' +
        /* v701 底栏单行：左声明右支持按钮；「支持不分多少」感谢句删除（顶部已致谢，设计 §9） */
        '<div class="zu-sup-foot"><small class="zu-sup-foot-note">' + L("排名不分先后 · 支持自愿，不影响任何功能", "No ranking · Voluntary support never affects features") + '</small>' +
        '<button type="button" class="zu-sup-cta">' + zuIcon("heart", 14) + L("支持项目", "Support the project") + '</button></div>' +
        '</div>';
      var ov = openMpShell(TITLE, bodyHtml);
      ov.classList.add("zu-sup-ov");   /* openMpShell 写死 className，弹窗专属样式靠此后加类生效（v342 同款） */
      /* 标题行心形（specs §1「标题行：心形线性 icon」；壳 title 是纯文本，后处理注入不改壳签名；v701 放大到 18px） */
      var supTitleEl = ov.querySelector(".zu-mp-title");
      if (supTitleEl && typeof supTitleEl.insertBefore === "function") {   /* 切片 DOM 桩无 insertBefore：图标是纯视觉，缺守卫会全红 */
        var supTitleIco = document.createElement("span");
        supTitleIco.setAttribute("aria-hidden", "true");
        supTitleIco.innerHTML = typeof zuIcon === "function" ? zuIcon("heart", 18) : "";
        supTitleEl.insertBefore(supTitleIco, supTitleEl.firstChild);
      }
      var countEl = ov.querySelector(".zu-sup-count");
      var refreshBtn = ov.querySelector(".zu-sup-refresh");
      var statusEl = ov.querySelector(".zu-sup-status");
      var gridEl = ov.querySelector(".zu-sup-grid");
      var stateEl = ov.querySelector(".zu-sup-statebox");
      var SUP_AV_LIGHT = [["#e4eee9", "#4e7b69"], ["#eee9f6", "#7863a0"], ["#e6edf5", "#547ba2"], ["#f3e9dc", "#906b42"]];
      var SUP_AV_DARK = [["#30443d", "#a2c9b7"], ["#3b354c", "#c0b1df"], ["#344151", "#a8c6e5"], ["#4b3d2e", "#e1bf94"]];
      var supSegmenter = null;
      function supDatePart(s) {
        var m = /^\s*(\d{4}-\d{2}-\d{2})/.exec(String(s == null ? "" : s));
        return m ? m[1] : String(s == null ? "" : s);
      }
      function supRows() { return supView.data && Array.isArray(supView.data.supporters) ? supView.data.supporters : []; }
      function supDisplayName(r) { return (r.anonymous || !r.name) ? L("匿名支持者", "Anonymous supporter") : r.name; }
      function supSorted() {
        return supRows().slice().sort(function (a, b) {   /* 只用可公开字段：month 降序、null 最后、同月 id 升序 */
          if (a.month === b.month) return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
          if (!a.month) return 1;
          if (!b.month) return -1;
          return a.month < b.month ? 1 : -1;
        });
      }
      function supAvPair(id) {   /* id 十六进制串求和 mod 4，按当前主题取低饱和双主题对 */
        var s = 0, str = String(id == null ? "" : id);
        for (var i = 0; i < str.length; i++) {
          var v = parseInt(str.charAt(i), 16);
          if (!isNaN(v)) s += v;
        }
        return (ov.classList.contains("zu-light") ? SUP_AV_LIGHT : SUP_AV_DARK)[s % 4];
      }
      function supFirstGrapheme(name) {   /* 具名首字：有 Intl.Segmenter 按字素簇，否则码点位 */
        var s = String(name == null ? "" : name);
        if (!s) return "";
        try {
          if (typeof Intl !== "undefined" && Intl.Segmenter) {
            if (!supSegmenter) supSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
            var it = supSegmenter.segment(s)[Symbol.iterator].next();
            if (it && !it.done && it.value && it.value.segment) return it.value.segment;
          }
        } catch (eSupSeg) { }
        return Array.from(s)[0] || "";
      }
      function supPersonEl(r) {   /* 名单内容一律 textContent：href/点击/跳转一律无（div 非按钮） */
        var p = document.createElement("div");
        p.className = "zu-sup-person";
        var av = document.createElement("span");
        av.className = "zu-sup-avatar";
        av.setAttribute("aria-hidden", "true");
        var pair = supAvPair(r.id);
        if (av.style && av.style.setProperty) { av.style.setProperty("--zu-sup-av-bg", pair[0]); av.style.setProperty("--zu-sup-av-fg", pair[1]); }
        if (r.anonymous) av.innerHTML = zuIcon("heart", 14);
        else av.textContent = supFirstGrapheme(r.name);
        if (r.avatar && typeof document.createElement === "function") {   /* v690 授权头像：域/渲染端双白名单后属性赋值，绝不进 innerHTML；加载失败露出首字 */
          var pic = document.createElement("img");
          pic.className = "zu-sup-avatar-img";
          pic.alt = "";
          pic.draggable = false;
          pic.referrerPolicy = "no-referrer";
          pic.addEventListener("error", function () {
            if (av.contains(pic)) av.removeChild(pic);   /* contains：生产与切片桩（parentElement 链）都成立 */
          });
          pic.src = r.avatar;
          if (av.style && av.style.position !== undefined) av.style.position = "relative";
          av.appendChild(pic);
        }
        var tx = document.createElement("span");
        tx.className = "zu-sup-text";
        var nm = document.createElement("span");
        nm.className = "zu-sup-name";
        var dn = supDisplayName(r);
        nm.textContent = dn;
        var sub = [];
        if (r.month) sub.push(String(r.month).replace(/-/g, "."));   /* v691：YYYY-MM-DD → 2026.12.08 */
        if (typeof r.amount === "number" && isFinite(r.amount) && r.amount > 0) sub.push("¥" + r.amount.toFixed(2));   /* v912：授权金额（域已白名单，渲染端兜底非正数不显） */
        nm.title = dn + (sub.length ? " · " + sub.join(" · ") : "");   /* v701：悬停 Tooltip=完整昵称+支持日期/金额（设计 §6.5） */
        tx.appendChild(nm);
        if (sub.length) {
          var mo = document.createElement("span");
          mo.className = "zu-sup-month";
          mo.textContent = sub.join(" · ");   /* v912：日期与金额同行「2026.12.29 · ¥20.00」，不增卡片行高 */
          tx.appendChild(mo);
        }
        p.appendChild(av);
        p.appendChild(tx);
        return p;
      }
      function supStateStrong(txt) { var el = document.createElement("strong"); el.textContent = txt; stateEl.appendChild(el); }
      function supStateDesc(txt) { var el = document.createElement("span"); el.textContent = txt; stateEl.appendChild(el); }
      function supStateIcon(name) { var w = document.createElement("span"); w.setAttribute("aria-hidden", "true"); w.innerHTML = zuIcon(name, 22); stateEl.appendChild(w); }
      function supStateBtn(cls, txt, fn) { var b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = txt; b.addEventListener("click", fn); stateEl.appendChild(b); }
      function supFillStatebox(mode) {   /* "loading"|"empty"|"error"|"offline"|"unavailable"（v701 起 no_match 随搜索移除） */
        while (stateEl.children.length) stateEl.removeChild(stateEl.children[0]);
        if (mode === "loading") { supStateStrong(L("正在读取名单…", "Loading supporters…")); return; }
        if (mode === "empty") { supStateIcon("heart"); supStateStrong(L("暂无公开支持者名单", "No public supporters yet")); supStateDesc(L("感谢每一份心意。", "Thank you for every bit of support.")); return; }
        if (mode === "error") {
          supStateIcon("warning"); supStateStrong(L("暂时无法获取名单", "Unable to load supporters")); supStateDesc(L("请稍后重试。", "Please try again later."));
          supStateBtn("zu-sup-retry", L("重试", "Retry"), function () { if (!ov.isConnected) return; startSupFetch(true); });
          return;
        }
        if (mode === "offline") { supStateIcon("warning"); supStateStrong(L("当前离线，无法获取名单", "Offline · cannot load supporters")); supStateDesc(L("离线策略已禁止网络请求。", "Network requests are disabled by policy.")); return; }
        if (mode === "unavailable") { supStateIcon("warning"); supStateStrong(L("当前版本暂不支持获取名单", "Supporters are unavailable in this version")); supStateDesc(L("二维码仍可正常使用。", "QR codes remain available.")); return; }
      }
      function renderSupAll() {
        var n = supRows().length;
        refreshBtn.disabled = supView.kind === "unavailable" || inflight;
        refreshBtn.classList.toggle("zu-sup-spin", inflight);   /* v701：刷新中轻量旋转（全局规则：不设减少动效降级） */
        /* 状态行 */
        if (supView.kind === "ready" && supView.refreshing) {
          statusEl.hidden = false;
          statusEl.classList.remove("zu-sup-status-warn");
          statusEl.textContent = L("正在刷新，保留已有名单…", "Refreshing · keeping the current list…");
        } else if (supView.kind === "ready" && supView.stale) {
          /* 「更新于」日期行已按用户指定移除（2026-12-08）：仅在离线缓存/刷新中时状态行才出现 */
          statusEl.hidden = false;
          statusEl.classList.add("zu-sup-status-warn");
          statusEl.textContent = L("离线缓存 · 最近检查 ", "Cached offline · last checked ") + supDatePart(supView.checkedAt);
        } else {
          statusEl.hidden = true;
          statusEl.textContent = "";
        }
        /* 人数：人数=快照总数；REFRESHING 保持旧布局照常显示（specs §3）；loading/错误系不显示 */
        if (supView.kind === "ready") {
          countEl.hidden = false;
          countEl.textContent = n === 0 ? L("共 0 位支持者", "0 supporters") : (n === 1 ? L("共 1 位支持者", "1 supporter") : L("共 " + n + " 位支持者", n + " supporters"));
        } else {
          countEl.hidden = true;
          countEl.textContent = "";
        }
        /* 主区：网格 or 状态盒（互斥）。v701：全量渲染进独立滚动区，最多完整六行（v913）、超出仅名单区滚 */
        var gridOn = supView.kind === "ready" && n > 0;
        stateEl.hidden = gridOn;
        gridEl.hidden = !gridOn;
        if (gridOn) {
          var list = supSorted();
          while (gridEl.children.length) gridEl.removeChild(gridEl.children[0]);
          for (var i = 0; i < list.length; i++) gridEl.appendChild(supPersonEl(list[i]));
        } else {
          while (gridEl.children.length) gridEl.removeChild(gridEl.children[0]);
          supFillStatebox(supView.kind === "ready" ? "empty"
            : supView.kind === "loading" ? "loading"
              : supView.kind === "error" ? "error"
                : supView.kind === "offlinenodata" ? "offline" : "unavailable");
        }
      }
      /* 回包防御：坏形立即按错误处理（绝不渲染未校验数据） */
      function supValidSnapshot(d) {
        if (!d || typeof d !== "object" || Array.isArray(d)) return null;
        if (typeof d.schemaVersion !== "number" || !isFinite(d.schemaVersion) || d.schemaVersion < 1) return null;
        if (typeof d.revision !== "number" || !isFinite(d.revision) || d.revision < 0) return null;
        if (typeof d.updatedAt !== "string" || !d.updatedAt) return null;
        if (!Array.isArray(d.supporters)) return null;
        var rows = [];
        for (var i = 0; i < d.supporters.length; i++) {
          var r = d.supporters[i];
          if (!r || typeof r !== "object" || Array.isArray(r)) return null;
          if (typeof r.id !== "string" || !r.id) return null;
          /* 匿名行契约 name===null（domain 校验器同语义）：具名行必须非空字符串——
           * 两形态都严判，匿名行带名字或具名行缺名字整包按坏形拒绝（v685 集成审查修复） */
          if (r.anonymous === true) { if (r.name !== null || r.month !== null) return null; }
          else if (typeof r.name !== "string" || !r.name) return null;
          if (r.month !== null && (typeof r.month !== "string" || !/^\d{4}-\d{2}(-\d{2})?$/.test(r.month))) return null;
          /* 头像 URL（v690）：只认数据分支 assets/ 的 .webp（与域同前缀规则，渲染端兜底）；其余一律按无头像 */
          var av = (typeof r.avatar === "string" &&
            /^https:\/\/raw\.githubusercontent\.com\/ByteRax\/zcode-token-usage-statusbar\/supporters-data\/assets\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.webp$/.test(r.avatar)) ? r.avatar : null;
          /* 金额（v912）：具名行只认正数、≤2 位小数（与域同式抵消浮点噪声），其余形态按未公开丢弃；匿名行一律 null */
          var am = r.anonymous === true ? null
            : (typeof r.amount === "number" && isFinite(r.amount) && r.amount > 0
              && Math.round(r.amount * 100) / 100 === r.amount) ? r.amount : null;
          rows.push({ id: r.id, anonymous: r.anonymous === true, name: r.name, month: r.month, avatar: av, amount: am });
        }
        return { schemaVersion: d.schemaVersion, revision: d.revision, updatedAt: d.updatedAt, supporters: rows };
      }
      function supApply(result) {
        var res = (result && typeof result === "object") ? result : null;
        var snap = res ? supValidSnapshot(res.data) : null;
        supView.refreshing = false;
        if (res && res.ok === true) {
          if (!snap) { supView.kind = "error"; supView.data = null; supView.stale = false; renderSupAll(); return; }
          supView.data = snap;
          supView.updatedAt = snap.updatedAt;
          supView.checkedAt = typeof res.checkedAt === "string" && res.checkedAt ? res.checkedAt : snap.updatedAt;
          supView.stale = res.stale === true || res.status === "stale";
          supView.kind = "ready";
          supLastGood = { data: supView.data, updatedAt: supView.updatedAt, checkedAt: supView.checkedAt, stale: supView.stale };   /* v698：留作下次打开的即时底图 */
          renderSupAll();
          return;
        }
        var st = res ? String(res.status || "error") : "error";
        if (st === "offline_disabled") {
          if (snap) {   /* 离线但有缓存：按 STALE 式展示 */
            supView.data = snap;
            supView.updatedAt = snap.updatedAt;
            supView.checkedAt = typeof res.checkedAt === "string" && res.checkedAt ? res.checkedAt : snap.updatedAt;
            supView.stale = true;
            supView.kind = "ready";
          } else {
            supView.kind = "offlinenodata";
            supView.data = null;
            supView.stale = false;
          }
        } else if (st === "unavailable") {
          supView.kind = "unavailable";
          supView.data = null;
          supView.stale = false;
        } else if (snap) {
          /* 失败（error/timeout/rate_limited）但回包带可用缓存：按 STALE 式收编保留名单（specs §3
           * STALE「保留数据」；v685 对抗审查 A8-P1 修复——刷新失败/节流不得把可见名单打成错误态） */
          supView.data = snap;
          supView.updatedAt = snap.updatedAt;
          supView.checkedAt = typeof res.checkedAt === "string" && res.checkedAt ? res.checkedAt : snap.updatedAt;
          supView.stale = true;
          supView.kind = "ready";
        } else {   /* 无任何可用数据：error / timeout / 未知一律错误视图（unpublished 同视图：诚实「暂时无法获取」） */
          supView.kind = "error";
        }
        renderSupAll();
      }
      function startSupFetch(force) {
        if (!capable || inflight) return;
        if (typeof pluginRequest !== "function") return;
        var hadData = supView.kind === "ready" && supRows().length > 0;
        if (hadData) supView.refreshing = true;   /* REFRESHING：保持旧布局，仅状态行提示 */
        else supView.kind = "loading";
        inflight = true;
        renderSupAll();
        requestSeq++;
        var mySeq = requestSeq, settled = false;
        var timer = setTimeout(function () {   /* 本地 12s 兜底：超时按 reason:"timeout" 处理 */
          if (settled || mySeq !== requestSeq || !ov.isConnected) return;
          supSettle({ ok: false, status: "error", reason: "timeout", data: null });
        }, 12000);
        if (timer && typeof timer.unref === "function") timer.unref();
        function supSettle(result) {
          if (settled || mySeq !== requestSeq) return;   /* 迟到回执闸：requestSeq×settled×isConnected（回执先经回调表摘除，双保险） */
          settled = true;
          inflight = false;
          clearTimeout(timer);
          if (liveRequestId && typeof pluginRequestCallbacks !== "undefined") { delete pluginRequestCallbacks[liveRequestId]; }
          liveRequestId = "";
          supApply(result);
        }
        liveRequestId = pluginRequest("supporters-get", { force: force === true }, supSettle);
      }
      /* Tab 焦点循环（捕获相）：v701 起名单视图无输入控件（搜索/筛选随紧凑化移除），圈焦只含按钮 */
      var supTrap = function (e) {
        if (e.key !== "Tab") return;
        var nodes = ov.querySelectorAll("button");
        var els = [];
        for (var i = 0; i < nodes.length; i++) {
          var el = nodes[i];
          if (el.hidden) continue;
          if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) continue;
          els.push(el);
        }
        if (!els.length) return;
        var active = document.activeElement;
        var inside = active && ov.contains ? ov.contains(active) : false;
        if (e.shiftKey && (active === els[0] || !inside)) { e.preventDefault(); els[els.length - 1].focus(); }
        else if (!e.shiftKey && (active === els[els.length - 1] || !inside)) { e.preventDefault(); els[0].focus(); }
      };
      document.addEventListener("keydown", supTrap, true);
      /* 清理：走 mpWaiters（cleanupMpModal 关壳时统一回调）；requestSeq++ 作废迟到回执并从回调表摘除。
       * v701：链路查询态已随搜索/分页删除，任何关闭路径（Esc/✕/遮罩/切往二维码）都只做资源回收与还焦。 */
      function supCleanup() {
        var idx = mpWaiters.indexOf(supCleanup);
        if (idx >= 0) mpWaiters.splice(idx, 1);
        requestSeq++;
        if (liveRequestId && typeof pluginRequestCallbacks !== "undefined") { delete pluginRequestCallbacks[liveRequestId]; liveRequestId = ""; }
        document.removeEventListener("keydown", supTrap, true);
        var focusTarget = triggerEl;
        if (!focusTarget || focusTarget.isConnected === false) focusTarget = panel.querySelector(".zu-settings-supporters") || panel.querySelector(".zu-settings-contact");
        if (focusTarget && focusTarget.focus && focusTarget.isConnected !== false) { try { focusTarget.focus(); } catch (eSupFocus) { } }
      }
      mpWaiters.push(supCleanup);
      /* 主题换装：包装 mpModalThemeSync——保持当前视图重渲，零网络（头像双主题色随 zu-light 换挡） */
      var prevSupThemeSync = mpModalThemeSync;
      mpModalThemeSync = function (lite) {
        if (prevSupThemeSync) prevSupThemeSync(lite);
        if (!ov.isConnected) return;
        renderSupAll();
      };
      refreshBtn.addEventListener("click", function () { if (refreshBtn.disabled) return; startSupFetch(true); });
      ov.querySelector(".zu-sup-cta").addEventListener("click", function () {
        openContactSupportModal();   /* 单层切换：openMpShell 入口自带 cleanupMpModal（v701 起无链路查询态可存） */
      });
      if (capable) {
        /* v698：有上次有效快照就先渲它（保持旧名单 + 「正在刷新」提示），回包后原位更新——
         * 首次打开（无快照）仍走 loading→回包，跨重启由域磁盘缓存兜底（24h 内毫秒级回）。 */
        if (supLastGood && supView.kind === "loading") {
          supView.data = supLastGood.data;
          supView.updatedAt = supLastGood.updatedAt;
          supView.checkedAt = supLastGood.checkedAt;
          supView.stale = supLastGood.stale;
          supView.kind = "ready";
        }
        startSupFetch(false);   /* startSupFetch 内 hadData 判定 ready+有行 → refreshing=true（保持旧布局） */
      } else renderSupAll();
      var closeSupBtn = ov.querySelector(".zu-mp-close");
      if (closeSupBtn && closeSupBtn.focus) closeSupBtn.focus();   /* 打开聚焦可见关闭按钮，无别的元素抢焦点 */
      return ov;
    }
    /* 模型选择弹窗：勾选（已添加默认不选/新模型默认全选）、搜索、快捷批选，确认后
     * model-pull-apply 最小写回；成功即关闭，宿主模型列表数秒内自动刷新。 */
    function openMpModal(provider, models, metaById, effortsFetching) {
      var metaById2 = metaById || Object.create(null);   // 与 v130 纪律一致：远端数据键一律 null 原型
      var existing = Object.create(null);   // null 原型：模型 id 来自远端，"__proto__" 等键必须可写
      for (var i = 0; i < provider.modelIds.length; i++) existing[provider.modelIds[i]] = true;
      var sel = Object.create(null), newCount = 0;
      for (i = 0; i < models.length; i++) { sel[models[i]] = !existing[models[i]]; if (sel[models[i]]) newCount++; }
      var rows = "";
      for (i = 0; i < models.length; i++) {
        var mid = models[i];
        var meta = mpMetaParts(metaById2[mid], effortsFetching);
        rows += '<label class="zu-mp-item" data-mpid="' + mEsc(mid) + '" title="' + mEsc(meta ? meta.title : mid) + '"><input type="checkbox" data-mpid="' + mEsc(mid) + '"' + (sel[mid] ? " checked" : "") + ">" +
          '<span class="zu-mp-id">' + mEsc(mid) + "</span>" +
          (meta && meta.visible ? '<span class="zu-mp-meta">' + mEsc(meta.visible) + "</span>" : "") +
          (existing[mid] ? '<span class="zu-mp-badge zu-mp-old">' + L("已添加", "Added") + "</span>"
            : '<span class="zu-mp-badge zu-mp-new">' + L("新模型", "New") + "</span>") + "</label>";
      }
      var ov = openMpShell("",
        '<div class="zu-mp-head2"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="zu-mp-bolt"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>' +
        '<span class="zu-mp-title">' + mEsc(L("选择要同步的模型 (共 " + models.length + " 个，待添加新模型 " + newCount + " 个)", "Choose models to sync (" + models.length + " total, " + newCount + " new)")) + "</span></div>" +
        '<div class="zu-mp-sub">' + mEsc(provider.name || provider.id) + "</div>" +
        '<div class="zu-mp-tools"><input type="text" class="zu-mp-search" placeholder="' + L("搜索模型名称…", "Search model names…") + '" aria-label="' + L("搜索模型", "Search models") + '">' +
        '<div class="zu-mp-quick"><button type="button" class="zu-mp-all">' + L("全选", "All") + "</button>" +
        '<button type="button" class="zu-mp-none">' + L("清空", "None") + "</button>" +
        '<button type="button" class="zu-mp-fresh">' + L("仅选新模型", "New only") + " (" + newCount + ")</button></div></div>" +
        '<div class="zu-mp-items">' + rows + "</div>" +
        (effortsFetching ? '<div class="zu-mp-note">' + mEsc(L("思考档位目录正在后台补拉（约数 MB，不阻塞本轮），完成后重新拉取即可显示档位。", "The reasoning-level catalog is being fetched in the background (a few MB, non-blocking); pull again once it lands to show levels.")) + "</div>" : "") +
        '<div class="zu-mp-note">' + mEsc(L("仅新增写入：已有显式配置不会被覆盖；未获取到配置的模型保持 ZCode 默认值。确认会向供应商发送检测请求，可能消耗额度；验证后可修复路径、补全缺失配置。", "Append-only: existing explicit configs are never overwritten; models without fetched config keep ZCode defaults. Confirmation sends provider test requests that may consume quota; verified paths and missing settings may be repaired.")) + "</div>" +
        '<div class="zu-mp-fix" role="status" aria-live="polite"></div>' +
        '<div class="zu-mp-warn" role="status" aria-live="polite"></div>' +
        '<div class="zu-mp-err" role="status" aria-live="polite"></div>' +
        '<div class="zu-mp-foot"><span class="zu-mp-count"></span>' +
        '<div class="zu-mp-actions"><button type="button" class="zu-mp-cancel">' + L("取消", "Cancel") + "</button>" +
        '<button type="button" class="zu-mp-ok">' + L("确认添加并保存", "Confirm and save") + ' (<span class="zu-mp-okn">0</span>)</button></div></div>');
      var items = ov.querySelector(".zu-mp-items");
      var countNode = ov.querySelector(".zu-mp-count");
      var okBtn = ov.querySelector(".zu-mp-ok");
      var errNode = ov.querySelector(".zu-mp-err");
      var fixNode = ov.querySelector(".zu-mp-fix");
      var warnNode = ov.querySelector(".zu-mp-warn");
      var busy = false, tested = Object.create(null), forced = Object.create(null);
      function setBusy(value) {
        busy = value;
        var controls = [okBtn, ov.querySelector(".zu-mp-all"), ov.querySelector(".zu-mp-none"), ov.querySelector(".zu-mp-fresh")];
        var inputs = items.querySelectorAll("input");
        for (var i = 0; i < inputs.length; i++) inputs[i].disabled = value;
        for (var j = 0; j < controls.length; j++) controls[j].disabled = value;
        if (!value) refreshCounts();
      }
      function refreshCounts() {
        var n = 0;
        for (var k in sel) if (Object.prototype.hasOwnProperty.call(sel, k) && sel[k]) n++;
        countNode.textContent = L("已选中 " + n + " / " + models.length + " 个模型", n + " / " + models.length + " selected");
        ov.querySelector(".zu-mp-okn").textContent = String(n);
        okBtn.disabled = busy || n === 0;
      }
      items.addEventListener("change", function (e) {
        var id = e.target.getAttribute && e.target.getAttribute("data-mpid");
        if (id == null || !Object.prototype.hasOwnProperty.call(sel, id)) return;
        if (busy) { e.target.checked = !!sel[id]; return; }
        sel[id] = e.target.checked;
        forced[id] = !!sel[id] && tested[id] === "failed";
        refreshCounts();
      });
      ov.querySelector(".zu-mp-search").addEventListener("input", function (e) {
        var kw = e.target.value.toLowerCase().trim();
        var nodes = items.querySelectorAll(".zu-mp-item");
        for (var j = 0; j < nodes.length; j++) {
          nodes[j].hidden = nodes[j].getAttribute("data-mpid").toLowerCase().indexOf(kw) < 0;
        }
      });
      function setAll(value, onlyNew) {
        if (busy) return;
        var nodes = items.querySelectorAll(".zu-mp-item");
        for (var j = 0; j < nodes.length; j++) {
          var id = nodes[j].getAttribute("data-mpid");
          var v = onlyNew ? !existing[id] : value;
          sel[id] = v;
          if (tested[id] === "failed") forced[id] = false;
          var cb = nodes[j].querySelector("input");
          if (cb) cb.checked = v;
        }
        refreshCounts();
      }
      ov.querySelector(".zu-mp-all").addEventListener("click", function () { setAll(true, false); });
      ov.querySelector(".zu-mp-none").addEventListener("click", function () { setAll(false, false); });
      ov.querySelector(".zu-mp-fresh").addEventListener("click", function () { setAll(false, true); });
      ov.querySelector(".zu-mp-cancel").addEventListener("click", cleanupMpModal);
      refreshCounts();
      /* 行内探测状态 chip（v309）：惰性插入到徽标前；原因走 data-tip 伪元素气泡（v310：
       * 宿主内原生 title 气泡不弹——v307 同款实证，速度卡模型行先例），从 chip 左侧水平
       * 弹出、行内垂直居中，避开 .zu-mp-items 的 overflow:auto 裁剪。 */
      function mpRowOf(mid) {
        var nodes = items.querySelectorAll(".zu-mp-item");
        for (var j = 0; j < nodes.length; j++) {
          if (nodes[j].getAttribute("data-mpid") === mid) return nodes[j];
        }
        return null;
      }
      function mpSetRowTest(mid, cls, text, tip) {
        var row = mpRowOf(mid);
        if (!row) return;
        var node = row.querySelector(".zu-mp-tst");
        if (!node) {
          node = document.createElement("span");
          var badge = row.querySelector(".zu-mp-badge");
          if (badge) row.insertBefore(node, badge); else row.appendChild(node);
        }
        node.className = "zu-mp-tst " + cls;
        node.textContent = text;
        if (tip) { node.setAttribute("data-tip", tip); node.setAttribute("aria-label", text + " " + tip); }
        else { node.removeAttribute("data-tip"); node.removeAttribute("aria-label"); }
      }
      function mpClearRowTests() {
        var nodes = items.querySelectorAll(".zu-mp-tst");
        for (var j = 0; j < nodes.length; j++) nodes[j].remove();
      }
      function mpApply(picked) {
        setBusy(true);
        okBtn.firstChild.nodeValue = L("正在保存…", "Saving…") + " (";
        mpAsk("model-pull-apply", { providerId: provider.id, models: picked }, function (result) {
          if (inactive() || mpModal !== ov) return;
          if (result && result.ok) {
            cleanupMpModal();   // 写回完成：宿主模型列表数秒内自动刷新
            return;
          }
          setBusy(false);
          okBtn.firstChild.nodeValue = L("确认添加并保存", "Confirm and save") + " (";
          errNode.textContent = mpErrorText(result);
        });
      }
      /* 先探测后保存（v309）：worker 池逐模型 model-pull-probe（主进程镜像宿主 URL 语义），
       * 行内 chip 即时刷新；全过自动写入，有失败自动取消勾选并保留弹窗。旧主进程回
       * unknown action 时降级为直接保存（与旧版行为一致）。
       * v310：主进程对路径错配（404/405）自动修复 Base URL（±/v1 实测命中即写回配置），
       * 探测结果带 repaired 标记——汇总区绿字披露写回结果，不再让用户手改配置。
       * v311：辅助档位被严格上游拒绝时（reasoning_effort "none" 类 400）自动写实合法档位
       * 表（values[0] 是宿主测试/辅助调用的最低档），effortFixed 标记同区披露。 */
      function mpProbeThenApply(picked, checking) {
        setBusy(true);
        var done = 0, active = 0, cursor = 0, closed = false;
        var failed = [];
        var repairs = [];   // 去重后的修复/匹配披露列表
        var repairSeen = Object.create(null);
        var capSeen = Object.create(null);   // v312 能力实测写入的项（image/jsonSchema/midConv）
        var toolHistoryWarned = false;   // v313 通道不支持工具调用历史（代理任务工具轮会失败，纯对话可用）
        var specSeen = Object.create(null);   // v314 规格补全（contextWindow/maxOutputTokens）
        function label() {
          okBtn.firstChild.nodeValue = L("正在检测 " + done + "/" + checking.length + "…", "Testing " + done + "/" + checking.length + "…") + " (";
        }
        function settle() {
          if (closed) return;
          closed = true;
          if (Object.keys(capSeen).length) {
            repairs.push(L("能力匹配：", "capability match: ") + Object.keys(capSeen).map(function (k) {
              return k === "image" ? L("图片", "image") : k === "jsonSchema" ? L("结构化输出", "structured output") : L("中段系统消息", "mid-conversation system");
            }).join("/"));
          }
          if (Object.keys(specSeen).length) {
            repairs.push(L("规格补全：", "spec backfilled: ") + Object.keys(specSeen).map(function (k) {
              return k === "contextWindow" ? L("上下文窗口", "context window") : L("输出上限", "output limit");
            }).join("/"));
          }
          warnNode.textContent = toolHistoryWarned
            ? L("警告：该模型通道拒绝了测试用工具调用历史，代理任务的工具轮次可能失败；请确认通道兼容性后再使用。", "Warning: this model channel rejected the test tool-call history; agent tool turns may fail. Check the channel compatibility before use.")
            : "";
          if (repairs.length) {
            fixNode.textContent = L("已自动匹配配置（已有模型已写入，新模型保存时写入）：", "Auto-matched settings (existing models saved; new models saved on confirmation): ") + repairs.join(L("；", "; "));
          }
          if (!failed.length && !repairs.length && !toolHistoryWarned) { mpApply(picked); return; }
          for (var j = 0; j < failed.length; j++) {
            sel[failed[j]] = false;
            var row = mpRowOf(failed[j]);
            if (row) { var cb = row.querySelector("input"); if (cb) cb.checked = false; }
          }
          setBusy(false);
          okBtn.firstChild.nodeValue = L("确认添加并保存", "Confirm and save") + " (";
          if (!failed.length) {
            errNode.textContent = L("检测完成，请查看以上说明后再次确认保存。", "Testing complete. Review the details above, then confirm again to save.");
            return;
          }
          errNode.textContent = L("自动检测：", "Auto test: ") + (checking.length - failed.length) +
            L(" 个可用，", " ok, ") + failed.length +
            L(" 个失败（已取消勾选；悬停「失败」看原因，重新勾选可强制添加）。", " failed (unchecked; hover the failed badge for the reason, re-check to force-add).");
        }
        function finishOne(mid, result) {
          done++;
          var sec = result && typeof result.latencyMs === "number" ? (Math.round(result.latencyMs / 100) / 10) + "s" : "";
          if (result) {
            if (result.repaired && result.repaired.from && result.repaired.to) {
              var key = result.repaired.from + ">" + result.repaired.to;
              if (!repairSeen[key]) { repairSeen[key] = 1; repairs.push("Base URL " + result.repaired.from + " → " + result.repaired.to); }
            }
            if (result.effortFixed && Array.isArray(result.effortFixed.values) && result.effortFixed.values.length) {
              var ek = provider.id + ">" + mid + ">effort";
              if (!repairSeen[ek]) { repairSeen[ek] = 1; repairs.push(L("思考档位 → ", "reasoning levels → ") + result.effortFixed.values.join("/")); }
            }
            if (Array.isArray(result.capabilitiesFixed)) {
              for (var ck = 0; ck < result.capabilitiesFixed.length; ck++) capSeen[result.capabilitiesFixed[ck]] = 1;
            }
            if (result.warnings && result.warnings.indexOf("toolHistory") >= 0) toolHistoryWarned = true;
            if (Array.isArray(result.specEnriched)) {
              for (var sk = 0; sk < result.specEnriched.length; sk++) specSeen[result.specEnriched[sk]] = 1;
            }
          }
          if (result && result.ok) {
            tested[mid] = "ok";
            mpSetRowTest(mid, "zu-mp-tst-ok", L("可用" + (sec ? " " + sec : ""), "ok" + (sec ? " " + sec : "")), result.url || "");
          } else {
            tested[mid] = "failed";
            failed.push(mid);
            mpSetRowTest(mid, "zu-mp-tst-fail", L("失败", "failed"), mpProbeFailText(result));
          }
          label();
          pump();
          if (done >= checking.length) settle();
        }
        function pump() {
          while (!closed && active < MP_TEST_CONC && cursor < checking.length) {
            var mid = checking[cursor++];
            active++;
            (function (m) {
              mpAsk("model-pull-probe", { providerId: provider.id, model: m, caps: true }, function (result) {
                active--;
                if (closed) return;
                if (inactive() || mpModal !== ov) { closed = true; return; }   // 弹窗已关：不再起下一轮
                if (result && typeof result.error === "string" && result.error.indexOf("unknown action") === 0) {
                  closed = true;   // 旧主进程不识别探测：降级直接保存
                  mpClearRowTests();
                  errNode.textContent = L("主进程较旧，已跳过自动检测。", "Main process outdated; the auto test was skipped.");
                  mpApply(picked);
                  return;
                }
                finishOne(m, result);
              }, 90000);   // v312：探测 + 修复 + 重试 + 能力实测（3×6s）最坏约 70s，兜底放宽到 90s
            })(mid);
          }
        }
        for (var i = 0; i < checking.length; i++) mpSetRowTest(checking[i], "zu-mp-tst-run", L("检测中", "testing"), "");
        label();
        pump();
      }
      okBtn.addEventListener("click", function () {
        if (busy) return;
        var picked = [];
        for (var j = 0; j < models.length; j++) if (sel[models[j]]) picked.push(models[j]);
        if (!picked.length) return;
        errNode.textContent = "";
        if (picked.length > MP_TEST_MAX) { mpApply(picked); return; }   // 数量过多不阻塞：直接保存
        var checking = picked.filter(function (m) { return tested[m] !== "ok" && !forced[m]; });
        if (!checking.length) { mpApply(picked); return; }
        mpProbeThenApply(picked, checking);
      });
    }
    /* ==================== T017 社区讨论打开入口（specs/community.md §3.1、community-bridge-contract.md §3.1/3.4/3.5） ====================
     * 底栏「社区讨论」统一入口：先 closeSettings(false)（不还焦点：页面即将被社区视图接管），再经
     * nativeContext 请求宿主打开独立社区视图。关闭面板只有这一个动作，不触碰输入框内容与任何未保存
     * 草稿（含核销参数以外的存储一律不读不写）；桥缺席（旧闭包无 requestHostAction）按 unsupported 处理。
     * done 结构化处理（T021 按契约 §3.4 升级为按 requestId 的在途记录）：accepted=文件落地仅受理在途；
     * opened（或旧主进程无 phase 的单次 ok:true）=终态，静默收起等待 UI；ok:false=终态，superseded
     * 静默（被同窗新请求归并，不是用户可见错误），其余按 communityOpenHint 映射提示，可重试类
     * （timeout/open_failed/host-unavailable/internal/busy）带「重试」按钮；任一终态之后的回执只进实例
     * 计数器，不驱动 UI、不抢焦点、不误报。
     * T021 在途状态机（§3.6 超时全表；全部一次性定时器、unref、零周期）：
     *   第一次点击起 500ms 合并窗——窗内再点复用在途不重发；窗外再点发新请求并把旧记录作废
     *   （forgetPluginRequest 主动注销旧回调，旧请求后续回执含 superseded 由 00 分片 seam 静默丢弃）；
     *   1.5s 无终态→等待提示「正在打开社区讨论…」（非错误样式、无按钮、不自动隐藏，终态即收）；
     *   18s 无终态→结束等待 UI，提示「未确认」＋手动重试，并把该 id 的回调换成迟到汇（原 done 即刻
     *   失效＝记录注销；不走 forgetPluginRequest 是为让迟到回执仍能进实例计数器——seam 找不到回调会
     *   整条丢弃、计数读不到；汇条目由 seam 在迟到终态投递后自删，dispose 兜底清理）。
     * 全程无自动重发：任何失败后只有用户再点设置按钮或点提示条「重试」才发新请求（同 openCommunity
     * 路径，含 closeSettings 幂等）。提示承载：body 直挂瞬态提示条——面板已随 closeSettings 整树脱离
     * 文档，不能用面板内状态行；照本分片 arcLogDlg「弹层挂 body」先例（面板容器带 transform，固定定位
     * 后代会被困在面板盒）。错误／未确认提示 6s 自动隐藏，定时器 unref；清理入口 zuCommunityHintDispose
     * （重开面板即清；实例 dispose 由 12 分片 zuCommunityOpenDispose 接线，含在途记录与全部定时器）。
     * 落点注：原拟置于 openSupportersModal 前，但既有 overlay-settings／overlay-contact-support 测试以
     * 「openContactSupportModal→模型选择弹窗」零网络 URL 切片覆盖该区间，为不改既有测试移至本空档
     * （openMpModal 与 cleanupMpModal 之间，无既有切片跨越；同一实例闭包，作用域要求不变）。 */
    var ZU_CMTY_ISSUES_URL = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues";
    var ZU_CMTY_ISSUE_MAX = 2147483647;   /* T073：issue 定位上限（与 notes 区 ZU_NOTES_ISSUE_MAX、扩展侧 ISSUE_MAX 同值） */
    var ZU_CMTY_HINT_MS = 6000;   /* 错误／未确认提示条驻留：带「访问原帖」「重试」按钮，比纯文案略长 */
    var ZU_CMTY_MERGE_MS = 500;   /* 合并窗（§3.6）：自第一次点击起算，窗内再点复用在途不重发 */
    var ZU_CMTY_WAIT_MS = 1500;   /* 等待提示（§3.6）：自第一次点击起 1.5s 无终态即出现 */
    var ZU_CMTY_CAP_MS = 18000;   /* 等待上限（§3.6）：自第一次点击起 18s 无终态即结束等待并提示未确认 */
    var zuCmtyHintNode = null;
    var zuCmtyHintTimer = 0;
    var zuCmtyInFlight = null;   /* 按 requestId 的在途记录 { id, t0, hintTimer, capTimer }（§3.4：同时至多一条） */
    var zuCmtyEverReq = false;   /* 本实例是否发起过社区请求：无 id 回执在从未发起时按旧单回执语义直呈（直调兼容） */
    var zuCmtyIssuing = false;   /* 正在发请求：壳门控会在 requestHostAction 内同步回调 done（此时在途记录尚未建立，按当次终态直呈，不算迟到） */
    var zuCmtyClickIssue = 0;    /* T073：本次点击携带的 issue（同步回执发生在在途记录建立前，终态直呈路径据此退回该帖） */
    var zuCmtyLateCount = 0;     /* 迟到／无主回执计数（实例内日志，测试可读；不刷 console） */
    var zuCmtySinkIds = null;    /* 已换迟到汇的 requestId 集（seam 自删后的残留由 dispose 兜底清理） */
    function communityOpenHint(res) {
      /* 错误回执 → 提示文案（纯函数便于测试）：18s 上限的 unconfirmed 带重试；unsupported 家族给解释
       * （重试无益，不给重试）；§3.5 可重试枚举带「重试」，其余错误只带错误码。 */
      if (!res || typeof res !== "object" || res.ok !== false) return null;
      var err = typeof res.error === "string" ? res.error : "";
      if (err === "unconfirmed") {
        return { text: L("打开社区的请求未确认完成（等待超时），可重试。", "Opening the community wasn't confirmed in time (wait timeout); try again."), gated: false, retry: true };
      }
      var gated = res.kind === "unsupported" || err.indexOf("unknown action") >= 0 ||
        err.indexOf("invalid viewId") >= 0 || err.indexOf("market settings action failed") >= 0;
      if (gated) {
        return { text: L("当前宿主或主进程暂不支持在此打开社区，可前往 GitHub 查看。", "This host or main process can't open the community here yet — you can view it on GitHub."), gated: true };
      }
      var retryable = err === "timeout" || err === "open_failed" || err === "host-unavailable" ||
        err === "internal" || err === "busy";
      return { text: L("打开社区未成功（" + err + "），可重试。", "Couldn't open the community (" + err + "); try again."), gated: false, retry: retryable };
    }
    function zuCmtyIssueUrl(n) {
      /* T073：帖号 → 本仓原帖页（退回外跳的固定目标；只认已过校验的正整数，防御式再验一次） */
      return Number.isSafeInteger(n) && n >= 1 && n <= ZU_CMTY_ISSUE_MAX ? ZU_CMTY_ISSUES_URL + "/" + n : "";
    }
    function zuCommunityHintDispose() {
      if (zuCmtyHintTimer) { try { clearTimeout(zuCmtyHintTimer); } catch (eHintT) { } }
      zuCmtyHintTimer = 0;
      try { if (zuCmtyHintNode && zuCmtyHintNode.parentNode) zuCmtyHintNode.parentNode.removeChild(zuCmtyHintNode); } catch (eHintR) { }
      zuCmtyHintNode = null;
    }
    function zuCommunityHintShow(hint) {
      if (!hint) return;
      var doc = typeof document !== "undefined" ? document : null;
      if (!doc || typeof doc.createElement !== "function" || !doc.body || typeof doc.body.appendChild !== "function") return;   // VM 切片桩缺件静默跳过
      zuCommunityHintDispose();
      var bar = doc.createElement("div");
      bar.className = "zu-cmty-hint";
      /* 样式四项全走 Token 消费（字面量只在 var() 回退位）：层级 z-modal、字号同分片 2849 行
       * calc(--ui-font-size−1px) 写法（原 13px=14−1）、底色 surface-alt/popover 浮层通知面
       * （已登记内层写法，同 06 分片设置系 data-tip）、阴影 sh-popover（原几何留回退位）。 */
      if (bar.style) bar.style.cssText = "position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:var(--zu-ui-z-modal,2147483647);display:flex;align-items:center;gap:10px;max-width:min(92vw,560px);padding:8px 12px;border-radius:10px;font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif);font-size:calc(var(--ui-font-size,14px) - 1px);line-height:1.4;white-space:nowrap;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-alt,var(--color-popover,#20242e));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)));box-shadow:var(--zu-ui-sh-popover,0 6px 18px rgba(0,0,0,.35))";
      var txt = doc.createElement("span");
      txt.className = "zu-cmty-hint-text";
      txt.textContent = hint.text;   /* 错误码等动态内容只走 textContent，绝不喂字符串拼接的富文本 */
      bar.appendChild(txt);
      if (!hint.wait) {   /* 等待提示非错误样式：纯文案、无按钮、不自动隐藏（终态或上限即收） */
        var btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "zu-cmty-hint-open";
        if (btn.style) btn.style.cssText = "flex:0 0 auto;padding:3px 10px;border-radius:6px;font:inherit;cursor:pointer;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)))";
        btn.textContent = L("访问原帖", "View on GitHub");
        /* T073：hint.href（issue 入口的退回目标，构造侧已验）优先；协议与目标双校验后才外跳，不自动浏览 */
        var fallback = typeof hint.href === "string" && /^https:\/\//.test(hint.href) && hint.href.length <= 600
          ? hint.href : ZU_CMTY_ISSUES_URL;
        btn.addEventListener("pointerdown", function (ev) {   /* tests.md §6：浮层内可点击控件 pointerdown 即响应（宿主失焦不吞点击） */
          if (ev && ev.stopPropagation) ev.stopPropagation();
          if (ev && ev.preventDefault) ev.preventDefault();
          openHelpUrl(fallback);
        });
        btn.addEventListener("keydown", function (ev) {   /* 键盘等价路径 */
          if (ev && (ev.key === "Enter" || ev.key === " ")) {
            if (ev.preventDefault) ev.preventDefault();
            openHelpUrl(fallback);
          }
        });
        bar.appendChild(btn);
        if (hint.retry) {
          var rb = doc.createElement("button");
          rb.type = "button";
          rb.className = "zu-cmty-hint-retry";
          if (rb.style) rb.style.cssText = "flex:0 0 auto;padding:3px 10px;border-radius:6px;font:inherit;cursor:pointer;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.07)))";
          rb.textContent = L("重试", "Retry");
          rb.addEventListener("pointerdown", function (ev) {   /* 手动重试同 openCommunity 一条路径（无自动重发） */
            if (ev && ev.stopPropagation) ev.stopPropagation();
            if (ev && ev.preventDefault) ev.preventDefault();
            openCommunity();
          });
          rb.addEventListener("keydown", function (ev) {   /* 键盘等价路径 */
            if (ev && (ev.key === "Enter" || ev.key === " ")) {
              if (ev.preventDefault) ev.preventDefault();
              openCommunity();
            }
          });
          bar.appendChild(rb);
        }
      }
      doc.body.appendChild(bar);
      zuCmtyHintNode = bar;
      if (!hint.wait && typeof setTimeout === "function") {
        zuCmtyHintTimer = setTimeout(function () {
          zuCmtyHintTimer = 0;
          zuCommunityHintDispose();
        }, ZU_CMTY_HINT_MS);
        if (zuCmtyHintTimer && typeof zuCmtyHintTimer.unref === "function") zuCmtyHintTimer.unref();   /* 遮挡节流拖长也不挡进程退出 */
      }
    }
    function zuCmtyRecordClear(rec) {
      /* 清一只在途记录的两只一次性定时器（1.5s 等待提示＋18s 上限）；幂等，不动提示条 */
      if (rec && rec.hintTimer) { try { clearTimeout(rec.hintTimer); } catch (eCmtyH) { } rec.hintTimer = 0; }
      if (rec && rec.capTimer) { try { clearTimeout(rec.capTimer); } catch (eCmtyC) { } rec.capTimer = 0; }
    }
    function zuCmtyArmLateSink(id) {
      /* 18s 上限注销：把该 id 的原 done 换成迟到汇（原回调即刻失效＝记录注销）。不直接 forgetPluginRequest
       * ——那样迟到回执会被 00 分片 seam 整条丢弃、实例计数器读不到；seam 投递前会删表项，故汇被调用时
       * 自续回表，让后续迟到回执持续只计数（不驱动 UI、不抢焦点）；条目由 dispose 兜底摘除。 */
      if (!id || typeof pluginRequestCallbacks !== "object" || !pluginRequestCallbacks) return;
      var sink = function () {
        zuCmtyLateCount++;
        if (typeof pluginRequestCallbacks === "object" && pluginRequestCallbacks) pluginRequestCallbacks[id] = sink;
      };
      pluginRequestCallbacks[id] = sink;
      zuCmtySinkIds = zuCmtySinkIds || {};
      zuCmtySinkIds[id] = true;
    }
    function zuCommunityOpenDispose() {
      /* 实例 dispose（12 分片接线）：在途记录与两只定时器、上限迟到汇、提示条全部随实例销毁 */
      if (zuCmtyInFlight) {
        var rec = zuCmtyInFlight;
        zuCmtyInFlight = null;
        zuCmtyRecordClear(rec);
        if (typeof forgetPluginRequest === "function") forgetPluginRequest(rec.id);   /* 在途回调随实例注销 */
      }
      if (zuCmtySinkIds) {
        for (var sid in zuCmtySinkIds) {
          if (typeof forgetPluginRequest === "function") forgetPluginRequest(sid);
        }
        zuCmtySinkIds = null;
      }
      zuCommunityHintDispose();
    }
    function zuCmtyTerminal(rec, res) {
      /* 终态统一出口：清在途与两只定时器、收起等待提示；终态成功静默（T073 例外：issue 定位被旧
       * 主进程丢弃时明示「无法定位」并退原帖选项）；superseded 静默（被同窗新请求归并，不是用户
       * 可见错误，§3.5）；其余错误按 communityOpenHint 映射提示——issue 入口的「访问原帖」退回该帖
       * 原帖页（协议与目标双校验后才外跳），不自动浏览。 */
      if (rec) {
        if (zuCmtyInFlight === rec) zuCmtyInFlight = null;
        zuCmtyRecordClear(rec);
      }
      zuCommunityHintDispose();   /* 收起等待提示（若在）；无提示时幂等 */
      if (!res || typeof res !== "object") return;
      if (res.ok === true) {
        if (rec && rec.issue && rec.noEcho) {
          zuCommunityHintShow({ text: L("已打开社区讨论；当前主进程暂不支持定位到指定帖，可前往 GitHub 查看。", "Community opened; this main process can't jump to a specific topic yet — you can view it on GitHub."), href: zuCmtyIssueUrl(rec.issue) });
        }
        return;
      }
      if (res.error === "superseded") return;
      var hint = communityOpenHint(res);
      if (hint && rec && rec.issue) hint.href = zuCmtyIssueUrl(rec.issue);   /* T073：退回该帖原帖而非 issues 列表 */
      zuCommunityHintShow(hint);
    }
    function zuCommunityOpenResult(res) {
      /* done 的结构化处理入口（§3.1/3.2/3.4/3.5）：按 res.id 匹配在途记录；不匹配（他窗、已终态、
       * 已注销、被新请求作废）只进实例计数器，不驱动 UI、不抢焦点、不误报；无 id 的回执（旧主进程
       * 单回执或直调）按当前在途归属，从未发起过时保持旧单回执语义直呈。 */
      if (!res || typeof res !== "object") return;
      var rec;
      if (typeof res.id === "string") {
        if (!zuCmtyInFlight || zuCmtyInFlight.id !== res.id) { zuCmtyLateCount++; return; }
        rec = zuCmtyInFlight;
      } else {
        rec = zuCmtyInFlight;
        if (!rec && zuCmtyEverReq && !zuCmtyIssuing) { zuCmtyLateCount++; return; }
        if (!rec && zuCmtyClickIssue) rec = { issue: zuCmtyClickIssue };   /* T073：同步直呈路径保留本次点击的 issue 上下文（退回该帖） */
      }
      if (res.ok === true && res.phase === "accepted") {
        if (!rec) zuCmtyLateCount++;
        else if (rec.issue && res.issue !== rec.issue) rec.noEcho = true;   /* T073：accepted 无 issue 回显＝主进程不认该字段（旧主进程按旧形状受理），opened 后明示 */
        return;   /* 仅受理在途（文件落地）：继续等终态，不显示成功 */
      }
      zuCmtyTerminal(rec, res);
    }
    function openCommunity(opts) {
      /* opts 兼容三种调用面：无参（提示条「重试」）、DOM event（设置底栏/导航入口 T022/T026，无 issue
       * 字段不受影响）、{issue:n}（T073 更新日志话题入口）。issue 只认 1..2147483647 的安全整数，非法
       * 值一律按普通打开处理（负载不带字段，旧形状逐字不变）。preventDefault 由调用分支负责（面板委托已做）。 */
      var issue = opts && typeof opts === "object" && Number.isSafeInteger(opts.issue) &&
        opts.issue >= 1 && opts.issue <= ZU_CMTY_ISSUE_MAX ? opts.issue : 0;
      zuCmtyClickIssue = issue;   /* T073：同步回执路径（壳门控/桥缺席）发生在在途记录建立前，据此保留退回目标 */
      closeSettings(false);   /* 不还焦点给齿轮（restoreFocus=false）：页面即将被社区视图接管 */
      var now = Date.now();
      if (zuCmtyInFlight) {
        if (now - zuCmtyInFlight.t0 < ZU_CMTY_MERGE_MS) return;   /* 合并窗内：复用在途不重发（§3.6；issue 点击同规，在途语义不变） */
        /* 窗外再点：旧记录作废——主动注销旧回调（其后续回执含 superseded 由 seam 静默丢弃）并清旧定时器 */
        var old = zuCmtyInFlight;
        zuCmtyInFlight = null;
        zuCmtyRecordClear(old);
        if (typeof forgetPluginRequest === "function") forgetPluginRequest(old.id);
      }
      zuCommunityHintDispose();   /* 重发即清旧提示条（等待／错误一视同仁） */
      if (typeof requestHostAction !== "function") { zuCmtyTerminal(issue ? { issue: issue } : null, { ok: false, kind: "unsupported" }); return; }   // 桥缺席按 unsupported（typeof 守卫兼容 VM 切片与旧闭包）
      zuCmtyIssuing = true;
      var rid = requestHostAction("nativeContext", "open-ext-view", issue ? { viewId: "community", issue: issue } : { viewId: "community" }, zuCommunityOpenResult);
      zuCmtyIssuing = false;
      zuCmtyEverReq = true;
      if (!rid) return;   /* 门控拒绝（回执已同步送达）或入队失败：无回执通道，不挂等待定时器 */
      var rec = { id: rid, t0: now, hintTimer: 0, capTimer: 0, issue: issue };
      if (typeof setTimeout === "function") {
        rec.hintTimer = setTimeout(function () {
          rec.hintTimer = 0;
          if (zuCmtyInFlight === rec) zuCommunityHintShow({ text: L("正在打开社区讨论…", "Opening community discussion…"), wait: true });
        }, ZU_CMTY_WAIT_MS);
        if (rec.hintTimer && typeof rec.hintTimer.unref === "function") rec.hintTimer.unref();
        rec.capTimer = setTimeout(function () {
          rec.capTimer = 0;
          if (zuCmtyInFlight !== rec) return;
          zuCmtyInFlight = null;
          zuCmtyArmLateSink(rec.id);   /* 18s 上限：原回调注销（换迟到汇），此后到达的回执只计数（§3.6） */
          zuCmtyTerminal(rec, { ok: false, error: "unconfirmed" });
        }, ZU_CMTY_CAP_MS);
        if (rec.capTimer && typeof rec.capTimer.unref === "function") rec.capTimer.unref();
      }
      zuCmtyInFlight = rec;
    }

    function cleanupMpModal() {
      if (!mpModal) return;
      var pending = mpWaiters.slice();
      for (var i = 0; i < pending.length; i++) pending[i]();
      if (mpModal.__zuMpEsc) document.removeEventListener("keydown", mpModal.__zuMpEsc, true);   // 捕获相注册必须同 flag 摘除
      mpModal.remove();
      mpModal = null;
      mpModalDispose = null;
      mpModalThemeSync = null;
    }
    /* 供应商归属（v132 读宿主源码定案，主判定=当前选择的供应商）：左侧导航项
     * testid=model-provider-nav-item-<nodeKey>，custom 供应商 nodeKey=custom:<providerId>
     * （utils.tsx createCustomProviderNodeKey），选中项 data-state="selected"（Navigation.tsx）
     * ——取选中 custom 项的 providerId 与主进程列表精确匹配，编辑草稿未保存也不影响归属。
     * 兜底链：Base URL 匹配（专用 testid model-provider-base-url-input 优先，表单启发式探测
     * 次之）→ 单供应商直用 → 多供应商弹选择。preset/套餐导航项（非 custom: 前缀）不误归属。 */
    function detectSelectedCustomProviderId(anchor) {
      try {
        var nodes = document.querySelectorAll('[data-testid^="model-provider-nav-item-"][data-state="selected"]');
        for (var i = 0; i < nodes.length; i++) {
          var nodeKey = (nodes[i].getAttribute("data-testid") || "").replace(/^model-provider-nav-item-/, "");
          try { window.__zusageDiag.mpSel = nodeKey.slice(0, 140); } catch (e) { }   // 诊断：真实选中 nodeKey 形态
          var m = /^custom:(.+)$/.exec(nodeKey);
          if (m) return m[1];
          /* v134 内置套餐源：BigModel 付费套餐详情页可拉取（OAuth token 对 anthropic
           * models 端点有效，实测 200）。实机诊断：BigModel 导航项与 Start Plan 导航项
           * 共用 nodeKey=preset:account:bigmodel-start-plan——按详情内容区分：页内含
           * 付费卡（GLM Coding Max）才归属付费套餐；纯 Start Plan 免费卡页（模型由
           * 服务端随卡指定、无 models 端点实测 404）不放行不显示按钮 */
          if (/account:bigmodel-individual-coding-plan$/.test(nodeKey)) return nodeKey.slice(nodeKey.indexOf(":") + 1);
          if (/account:bigmodel-start-plan$/.test(nodeKey)) {
            var container = anchor, depth = 0, hasPaidCard = false;
            for (; container && container !== document.body && depth < 8; depth++) {
              container = container.parentElement;
              if (container && container.querySelector && container.querySelector('[data-testid="model-provider-enabled-switch"]')) break;
            }
            try {
              hasPaidCard = !!(container && container.textContent && container.textContent.indexOf("GLM Coding Max") >= 0);
            } catch (e) { }
            return hasPaidCard ? "account:bigmodel-individual-coding-plan" : "";
          }
        }
      } catch (e) { }
      return "";
    }
    function matchProviderById(providers, providerId) {
      var want = String(providerId || "");
      if (!want) return null;
      for (var i = 0; i < providers.length; i++) {
        if (String(providers[i].id) === want) return providers[i];
      }
      return null;
    }
    function matchProviderByBaseUrl(providers, baseUrl) {
      var want = String(baseUrl || "").trim().replace(/\/+$/, "").toLowerCase();
      if (!want) return null;
      var hits = [];
      for (var i = 0; i < providers.length; i++) {
        var b = String(providers[i].baseUrl || "").replace(/\/+$/, "").toLowerCase();
        if (b === want) hits.push(providers[i]);
      }
      return hits.length === 1 ? hits[0] : null;
    }
    function detectMpProviderBaseUrl(anchor) {
      try {
        var el = document.querySelector('[data-testid="model-provider-base-url-input"]');
        if (el) {
          var v = String(el.value || "").trim();
          if (/^https?:\/\//i.test(v)) return v;
        }
      } catch (e) { }
      var node = anchor;
      for (var i = 0; i < 8 && node && node !== document.body; i++) {
        node = node.parentElement;
        if (!node || !node.querySelectorAll) continue;
        var inputs = node.querySelectorAll("input:not([type=password]):not([type=checkbox]):not([type=radio])");
        if (inputs.length >= 2) {   // 表单容器（Base URL + 其它字段同框）
          for (var j = 0; j < inputs.length; j++) {
            var v = String(inputs[j].value || "").trim();
            if (/^https?:\/\//i.test(v)) return v;
          }
        }
      }
      return "";
    }
    function startMpHostFetch(provider, hostBtn) {
      mpAsk("model-pull-fetch", { providerId: provider.id }, function (result) {
        if (inactive()) return;
        if (hostBtn) setMpHostBusy(hostBtn, false);   // 弹窗出现/失败即解除（不再有异步步骤）
        if (!result || !result.ok) { openMpNotice(mpErrorText(result)); return; }
        openMpModal(provider, result.models || [], result.metaById || {}, result.effortsFetching);
      });
    }
    function openMpNotice(text) {
      openMpShell(L("模型拉取", "Model puller"), '<div class="zu-mp-note">' + mEsc(text) + "</div>");
    }
    function openMpProviders(providers) {
      var rows = "";
      for (var i = 0; i < providers.length; i++) {
        rows += '<button type="button" class="zu-mp-row zu-mp-pick" data-mp="' + mEsc(providers[i].id) + '">' +
          '<span class="zu-mp-name">' + mEsc(providers[i].name || providers[i].id) + "</span>" +
          '<span class="zu-mp-url">' + mEsc(providers[i].baseUrl) + "</span>" +
          '<span class="zu-mp-count">' + L("已有 " + providers[i].modelIds.length + " 个模型", providers[i].modelIds.length + " model(s) configured") + "</span></button>";
      }
      var ov = openMpShell(L("选择供应商", "Choose a provider"), '<div class="zu-mp-list">' + rows + "</div>");
      ov.addEventListener("click", function (e) {
        var pick = e.target.closest && e.target.closest(".zu-mp-pick");
        if (!pick) return;
        var id = pick.getAttribute("data-mp");
        for (var i = 0; i < providers.length; i++) {
          if (providers[i].id === id) { cleanupMpModal(); startMpHostFetch(providers[i]); return; }
        }
      });
    }
    function setMpHostBusy(btn, busy) {
      if (busy) {
        btn.setAttribute("aria-busy", "true");
        if (btn.lastChild && btn.lastChild.nodeType === 3) {
          btn.__zuMpLabel = btn.lastChild.nodeValue;
          btn.lastChild.nodeValue = L("拉取中…", "Pulling…");
        }
      } else {
        btn.removeAttribute("aria-busy");
        if (btn.__zuMpLabel && btn.lastChild && btn.lastChild.nodeType === 3) btn.lastChild.nodeValue = btn.__zuMpLabel;
      }
    }
    /* 从列表里选出要拉取的供应商。选中的是套餐源（account:*）而列表里没有它时返回 pending：
     * 套餐 token 靠系统钥匙串里的密钥解密、密钥异步到位，列表可能暂时不含它——这时绝不能
     * 落到「只有一个供应商就用它」的兜底上，那会把请求改投到别的供应商。 */
    function pickMpProvider(providers, selectedId, baseUrl) {
      var byId = matchProviderById(providers, selectedId);
      if (byId) return { provider: byId };
      if (/^account:/.test(selectedId || "")) return { pending: true };
      return { provider: matchProviderByBaseUrl(providers, baseUrl) || (providers.length === 1 ? providers[0] : null) };
    }
    function onMpHostClick(e) {
      e.preventDefault();
      e.stopPropagation();
      if (inactive()) { restoreModelPuller(); return; }   // 热更后旧实例闭包不得再开弹窗
      var self = e.currentTarget;
      if (self.getAttribute("aria-busy") === "true") return;
      setMpHostBusy(self, true);   // loading 覆盖全程：list 是本地读取（毫秒级），真正的网络耗时在 fetch 阶段
      askMpList(self, false, detectSelectedCustomProviderId(self));   // 点击时同步采样选中项
    }
    function askMpList(self, retried, wanted) {
      mpAsk("model-pull-list", undefined, function (result) {
        if (inactive()) { restoreModelPuller(); return; }
        var providers = result && result.ok && Array.isArray(result.providers) ? result.providers : null;
        if (!providers) { setMpHostBusy(self, false); openMpNotice(mpErrorText(result)); return; }
        /* 判定用点击时刻的选中项：400ms 等待期间宿主可能重渲染详情区/切换导航，重读 DOM 会把
         * 选中态读丢，从而落回「只有一个供应商就用它」——那会把拉取改投到别的供应商。 */
        var selectedId = wanted || detectSelectedCustomProviderId(self);
        var pick = pickMpProvider(providers, selectedId, detectMpProviderBaseUrl(self));
        if (pick.pending) {
          if (!retried) {   // 首次列表会触发取钥：稍等重问一次
            setTimeout(function () { if (inactive()) { restoreModelPuller(); return; } askMpList(self, true, selectedId); }, 400);
            return;
          }
          setMpHostBusy(self, false);
          openMpNotice(L("当前套餐的登录凭据暂时不可用，请稍后重试。", "The sign-in credential for this plan is not available right now. Try again shortly."));
          return;
        }
        if (!providers.length) {
          setMpHostBusy(self, false);
          openMpNotice(L("未找到 API Key 型自定义供应商：先在「模型设置 → 自定义供应商」里添加一个（填写 Base URL 与 API Key）再来。", "No API-key custom provider found: add one under Model settings first (base URL + API key), then pull."));
          return;
        }
        if (pick.provider) startMpHostFetch(pick.provider, self);   // busy 延续到 fetch 回调（弹窗出现/失败才解除）
        else { setMpHostBusy(self, false); openMpProviders(providers); }
      });
    }
    /* 宿主设置页挂载（额度 chip 同款契约）：锚按钮左侧前插、幂等复用、位置兜回；
     * 设置页关即锚失 → restore 摘除。按钮视觉复刻原生 secondary 视格（同页 Tailwind
     * utility），⚡ 图标 stroke currentColor 与文字同色。 */
    function enhanceModelPuller() {
      if (inactive()) { restoreModelPuller(); return; }
      /* 锚 testid 全局唯一：内置/套餐页（BigModel/Start Plan）的「添加模型」同款 testid，
       * 但那些供应商的模型由宿主管——只有选中的是 custom 供应商时才挂按钮 */
      var btn = null;
      try { btn = document.querySelector(MP_HOST_ANCHOR); } catch (e) { }
      if (!detectSelectedCustomProviderId(btn)) { restoreModelPuller(); return; }
      try { window.__zusageDiag.mpAnchor = btn ? "1" : "0"; } catch (e) { }   // 诊断：锚按钮存在性
      if (!btn || !btn.parentElement) { restoreModelPuller(); return; }
      var wrap = btn.parentElement;
      var mine = mpHostBtn;
      if (!mine || !mine.isConnected || mine.parentElement !== wrap) {
        if (mine && mine.isConnected) mine.remove();
        mine = null;
        for (var i = 0; i < wrap.children.length; i++) {
          if (wrap.children[i].classList && wrap.children[i].classList.contains("zu-mp-host")) { mine = wrap.children[i]; break; }
        }
        if (!mine) {
          mine = document.createElement("button");
          mine.type = "button";
          mine.className = "zu-mp-host group/host inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-colors outline-none select-none gap-1 px-2 h-7 text-ui-base rounded-lg bg-secondary text-foreground hover:bg-secondary/80 border border-transparent disabled:pointer-events-none disabled:opacity-50 ml-auto";   /* ml-auto：锚容器是 justify-between，三子项会被均匀分布——吃掉剩余空间贴紧「添加模型」左侧 */
          mine.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 auto"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.2 19.1 19.1"/></svg>' + L("拉取模型", "Pull models");
          mine.addEventListener("click", onMpHostClick);
        }
        mpHostBtn = mine;
      }
      if (mine.nextElementSibling !== btn) wrap.insertBefore(mine, btn);   // 位置兜回：始终紧贴「添加模型」左侧
    }
    function restoreModelPuller() {
      if (mpHostBtn && mpHostBtn.isConnected) mpHostBtn.remove();
      mpHostBtn = null;
    }
    /* 套餐额度行序：rank = 活动（active === true，即已配凭据、
     * 在活动集合里）记 2 + 勾选（enabled，面板复选框同款）记 1，降序后序号兜底（不依赖排序稳定性），实际四档：
     * 勾选且活动 > 仅活动（内置 BigModel/Z.ai 行靠宿主登录态在用时开关可以是关的）> 勾选但未进活动集合
     * （默认开启未配密钥）> 其余，同档保持既有相对顺序。只按 active 排，关闭的行会按原序号插在勾选的行之间
     * （真机：mimo/volcano/scnet 插在 siliconflow 与 opencode 之间、ollama 插在 r4 与 stepfun 之间）；让勾选
     * 压过活动，无密钥的默认源会排到唯一在用的 BigModel 行之上。旧主进程两个字段都可能缺席 → 退化为勾选
     * 在前；都没有时全同序 = 原顺序逐字不变。
     * 展示期间冻结行序（srcOrder = 本次展示用过的源 id 序）：成员不变、只是档位翻转（勾选、配钥后在用）时
     * 沿用冻结序，行不挪位——否则勾选后主进程一回推该行就跳档，鼠标底下换成别的行，连点两行易误触。冻结只在
     * 面板打开且停在套餐额度分区时成立；重排发生在首次展示、进入本分区（activateSettingsSec）、打开面板（齿轮
     * 点击分支，以及 11 分片精简模式 chip 的「打开设置」/右键镜像路径）、面板关闭（06 分片 closeSettings）、源成员增减与实例重建（新实例从空序开始）时。清除入口都经
     * typeof 守卫调用（本函数区会被测试单独切片进隔离 VM）。 */
    var srcOrder = null;
    function srcOrderReset() { srcOrder = null; }
    /* issue 982：套餐额度分区回填——显示位置 / 来源名称 / 最多直接显示 / 浮窗样式四个下拉的选中值与可用态，再同步
     * 排序卡「套餐额度」行的开关与供应商列表（与「显示位置」是同一状态的两处视图）。沿用旧函数名（多处调用点与
     * 切片测试按它定位）。本函数区会被测试单独切片进隔离 VM：跨分片符号一律 typeof 守卫。 */
    function syncQuotaFloatSettings() {
      var display = panel.querySelector(".zu-quota-display");
      if (!display) return;
      var floating = state.quotaDisplay === "floating";
      if (display.value !== state.quotaDisplay) display.value = state.quotaDisplay;
      var style = panel.querySelector(".zu-quota-float-style");
      if (style) { style.disabled = !floating; if (style.value !== state.quotaFloatStyle) style.value = state.quotaFloatStyle; }
      var labelStyle = panel.querySelector(".zu-quota-label-style"), maxVisible = panel.querySelector(".zu-quota-max-visible");
      var on = state.quotaEnabled !== false;
      if (labelStyle) { labelStyle.disabled = !on; if (labelStyle.value !== state.quotaLabelStyle) labelStyle.value = state.quotaLabelStyle; }
      if (maxVisible) { maxVisible.disabled = !on; if (maxVisible.value !== state.quotaMaxVisible) maxVisible.value = state.quotaMaxVisible; }
      var remain = panel.querySelector(".zu-quota-remain");
      if (remain) remain.disabled = floating;
      /* Quota Monitor 1.1 R2（作用域）：「来源名称」「最多直接显示」只作用于工具栏 / 状态栏的组内折叠；浮窗恒为单来源、
       * 始终带完整名称——两个控件在浮窗位置不显示（偏好原值保留，切回即恢复）。精简样式下状态条隐藏、额度回
       * 工具栏：给出提示，退出精简即回到原位置（渲染门在 07 分片，不在此改状态）。「不显示」档（issue 1112）不回退
       * 工具栏，这条提示只属于输入框工具栏档。 */
      var scope = panel.querySelector(".zu-quota-inline-only");
      if (scope && scope.hidden !== floating) scope.hidden = floating;
      var compact = panel.querySelector(".zu-quota-compact-note");
      if (compact) {
        var compactOn = !!state.quotaBarOn && state.quotaDisplay === "inline" && state.theme === "compact";
        if (compact.hidden !== !compactOn) compact.hidden = !compactOn;
      }
      if (typeof syncQuotaBarToggle === "function") syncQuotaBarToggle();
    }
    /* 排序卡「套餐额度」行的开关与供应商列表跟 state 对齐（开关＝状态条上的额度格，独立于「显示位置」）：勾选态直接
     * 写回；行下的供应商列表整块显隐随开关（节点保留，排序卡整卡重建后由 refreshLayoutEditor 末尾再回到这里对齐）；
     * 开关开着才按 id 对账列表行。开关关着时已选的供应商原样保留在偏好里，只是不显示、不订阅。 */
    function syncQuotaBarToggle() {
      var cb = panel.querySelector(".zu-layout-quota");
      if (!cb) return;
      var on = !!state.quotaBarOn;
      if (cb.checked !== on) cb.checked = on;
      var wrap = panel.querySelector(".zu-quota-pinned-wrap");
      if (wrap && wrap.hidden !== !on) wrap.hidden = !on;   // 值不变不写（hidden 属性反射恒为布尔）
      if (on && typeof syncQuotaPinnedList === "function") syncQuotaPinnedList();
    }
    /* issue 982 固定来源多选列表。候选＝已固定的来源（含当下不可用的：保留合法不可用选择，标「暂不可用」且可取消）
     * ∪ 已发现的来源（查询结果里的键）∪ 已配置的裸源（沿旧下拉的枚举口径：显式启用且配了密钥，或已知套餐族）。
     * 已勾选的按固定顺序排在前面、可拖动与上下移；其余候选按 id 稳定排序跟在后。行内只放脱敏来源名、实例区分
     * 与状态或额度——不放 key、凭据或原始异常。
     * Quota Monitor 1.1 R2（设置刷新）：行是按稳定 id 登记的真实节点（quotaPinRows）。结构（增删移）只在候选集合或
     * 固定顺序变化时对账；值变化（百分比 / 窗口 / 金额与币种 / Key 剩余与币种 / 状态 / busy / stale / 语言 / 实例名 /
     * 停用态）只改对应行的文本、状态与 aria——焦点、滚动与勾选不丢。行视图与签名同源（quotaPinRowView），金额用
     * 有限数判断：零是有效余额，缺失才是空。拖动期间到达的结构变化延后到 drop / dragend 再按最新 id 重算。 */
    var quotaPinListSig = "", quotaPinStructSig = "", quotaPinStructDirty = false;
    var quotaPinRows = new Map(), quotaPinEmpty = null, quotaPinBox = null;   // id → 行部件；空态提示节点；当前承载行的列表节点
    function quotaPinCandidates() {
      var entries = (typeof lastQuotaAll !== "undefined" && lastQuotaAll && lastQuotaAll.sources && typeof lastQuotaAll.sources === "object") ? lastQuotaAll.sources : {};
      var configured = new Map((state.quotaSources || []).map(function (meta) { return [meta.id, meta]; }));
      var pinned = Array.isArray(state.quotaPinnedSources) ? state.quotaPinnedSources : [];
      var out = [], seen = {};
      function push(id, entry) {
        if (typeof id !== "string" || !id || seen[id]) return;
        seen[id] = true; out.push({ id: id, entry: entry && typeof entry === "object" ? entry : null });
      }
      pinned.forEach(function (id) { push(id, Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : null); });
      /* v836（用户口径五度校准，「已配置」=真有凭据/数据）：候选＝查到过可用数据的条目（entry 存在且不是
       * not_configured／unsupported／disabled——⚙ 开关开着但没配 Key 的源查不到数据，不算已配置）∪ 宿主已有中转
       * （custom:<pid>，provider_config 里带 Key）∪ 查询结果里发现过的可用条目。已勾选的始终保留。 */
      function usableEntry(entry) {
        return !!entry && entry.status !== "not_configured" && entry.status !== "unsupported" && entry.status !== "disabled";
      }
      configured.forEach(function (meta, id) {
        if (seen[id] || !meta || meta.status === "disabled") return;
        var entry = Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : null;
        if (!usableEntry(entry) && meta.keyConfigured !== true && id.indexOf("custom:") !== 0) return;
        push(id, entry);
      });
      var rest = Object.keys(entries).sort();
      rest.forEach(function (id) {
        if (seen[id]) return;
        var entry = Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : null, meta = configured.get(id.split(":")[0]);
        if ((meta && meta.status === "disabled") || (entry && entry.status === "disabled")) return;
        if (!usableEntry(entry) && id.indexOf("custom:") !== 0) return;
        push(id, entry);
      });
      return out;
    }
    /* 行视图（签名与渲染同源）：名称 / 实例 / 状态或额度 / 停用态 / 到限禁选。名称与实例走 textContent、额度串由
     * quotaItemValueHtml 内部转义——本函数不拼接未转义 HTML。过期值带可感知标记。 */
    function quotaPinRowView(c, on, atLimit) {
      var id = c.id, entry = c.entry, colon = id.indexOf(":");
      var fam = colon < 0 ? id : id.slice(0, colon), inst = colon >= 0 ? id.slice(colon + 1) : "";
      /* v837：meta 先按完整 id 查（custom:<pid> 的 label／planLabel 在自己的条目上，族键是泛 custom） */
      var meta = (state.quotaSources || []).find(function (s) { return s && s.id === id; }) ||
                 (state.quotaSources || []).find(function (s) { return s && s.id === fam; });
      var disabled = !!(meta && meta.status === "disabled") || !!(entry && entry.status === "disabled");
      var famLabel = (meta && meta.planLabel) || (entry && entry.status !== "disabled" && entry.label) || (meta && meta.label) || fam;
      var stateHtml;
      if (disabled) stateHtml = L("已停用", "Disabled");
      else if (!entry) stateHtml = on ? L("暂不可用", "Unavailable") : "";
      else if (entry.busy || entry.status === "idle") stateHtml = L("查询中", "Checking");
      else {
        try {
          var mode = typeof quotaPinnedMode === "function" ? quotaPinnedMode(entry) : null;
          stateHtml = mode && typeof quotaItemValueHtml === "function" ? quotaItemValueHtml(mode, "short") : "";
        } catch (eVal) { stateHtml = ""; }
        if (stateHtml && entry.stale) stateHtml += ' <span class="zu-pin-stale">' + L("过期", "stale") + "</span>";
      }
      return { name: String(famLabel).slice(0, 32), inst: inst && inst !== famLabel ? String(inst).slice(0, 32) : "", stateHtml: stateHtml, disabled: disabled };
    }
    function quotaPinRowBuild(id) {   // 行节点：结构一次建成，此后只改文本 / 状态 / aria
      function el(tag, cls, parent) { var n = document.createElement(tag); if (cls) n.className = cls; return parent ? parent.appendChild(n) : n; }
      var ico = typeof zuIcon === "function" ? zuIcon : function () { return ""; };
      var row = el("div", "zu-pin-row");
      row.setAttribute("role", "listitem"); row.setAttribute("data-zu-pin", id); row.setAttribute("data-zu-key", "pin:" + id);
      var grip = el("span", "zu-pin-grip", row);
      grip.setAttribute("aria-hidden", "true");
      var main = el("label", "zu-pin-main", row);
      var check = el("input", "zu-pin-check", main);
      check.setAttribute("type", "checkbox"); check.setAttribute("data-zu-pin-check", id);
      var name = el("span", "zu-pin-name", main), nm = el("span", "zu-pin-nm", name), inst = el("small", "zu-pin-inst", name);
      var stateEl = el("span", "zu-pin-state", main);
      var actions = el("span", "zu-pin-actions", row);
      var up = el("button", "zu-pin-up", actions), down = el("button", "zu-pin-down", actions);
      up.setAttribute("type", "button"); up.setAttribute("data-zu-pin-move", id); up.setAttribute("data-dir", "-1");
      up.setAttribute("aria-label", L("上移", "Move up")); up.innerHTML = ico("up", 12);
      down.setAttribute("type", "button"); down.setAttribute("data-zu-pin-move", id); down.setAttribute("data-dir", "1");
      down.setAttribute("aria-label", L("下移", "Move down")); down.innerHTML = ico("down", 12);
      check.checked = false; check.disabled = false; up.disabled = true; down.disabled = true; inst.hidden = true;   // 初始态显式落定（真实 DOM 的缺省值）
      return { row: row, check: check, nm: nm, inst: inst, state: stateEl, up: up, down: down };
    }
    /* 结构对账：按稳定 id 建行 / 删行 / 归位（就地移动节点，不重建）；空列表给提示节点 */
    function quotaPinReconcile(box, list) {
      var keep = {};
      list.forEach(function (c) { keep[c.id] = true; });
      quotaPinRows.forEach(function (r, id) { if (!keep[id]) { r.row.remove(); quotaPinRows.delete(id); } });
      if (!list.length) {
        if (!quotaPinEmpty) {
          quotaPinEmpty = document.createElement("div");
          quotaPinEmpty.className = "zu-pin-empty";
          quotaPinEmpty.textContent = L("还没有可选的供应商：在 ⚙「套餐额度」的数据源里启用并配置后，会出现在这里。", "No providers to pick yet: enable and configure one under Plan quota and it shows up here.");
        }
        if (quotaPinEmpty.parentElement !== box) box.appendChild(quotaPinEmpty);
        return;
      }
      if (quotaPinEmpty && quotaPinEmpty.parentElement === box) quotaPinEmpty.remove();
      list.forEach(function (c, i) {
        var r = quotaPinRows.get(c.id);
        if (!r) { r = quotaPinRowBuild(c.id); quotaPinRows.set(c.id, r); }
        if (box.children[i] !== r.row) box.insertBefore(r.row, box.children[i] || null);
      });
    }
    function quotaPinRowApply(r, v, pos, of, atLimit) {   // 值更新：只写变了的字段（勾选框、焦点、滚动不受扰）
      var on = pos >= 0;
      if (r.nm.textContent !== v.name) r.nm.textContent = v.name;
      if (r.inst.textContent !== v.inst) r.inst.textContent = v.inst;
      if (!!r.inst.hidden !== !v.inst) r.inst.hidden = !v.inst;
      if (r.state.innerHTML !== v.stateHtml) r.state.innerHTML = v.stateHtml;
      var dis = !!v.disabled || (atLimit && !on);   // 到限只禁用未选项：已选仍可移动和取消，解除后立即恢复
      if (!!r.check.disabled !== dis) r.check.disabled = dis;
      if (r.check.checked !== on) r.check.checked = on;   // 被拒绝的勾选（到限）在这里弹回
      var aria = L("显示 ", "Show ") + v.name + (v.inst ? " · " + v.inst : "");
      if (r.check.getAttribute("aria-label") !== aria) r.check.setAttribute("aria-label", aria);
      if (r.row.getAttribute("draggable") !== (on ? "true" : "false")) r.row.setAttribute("draggable", on ? "true" : "false");
      if (r.row.classList.contains("zu-pin-off") === on) r.row.classList.toggle("zu-pin-off", !on);
      var upDis = !(on && pos > 0), downDis = !(on && pos < of - 1);
      if (!!r.up.disabled !== upDis) r.up.disabled = upDis;
      if (!!r.down.disabled !== downDis) r.down.disabled = downDis;
    }
    function quotaPinLimitNote(atLimit, focusIt) {   // 到限提示：常驻在列表下方（role=status），被拒的勾选把焦点引到它
      var note = panel.querySelector(".zu-pin-limit");
      if (!note) return;
      var cap = typeof ZU_QUOTA_SOURCE_MAX === "number" ? ZU_QUOTA_SOURCE_MAX : 16;
      var text = atLimit ? L("已选满 " + cap + "/" + cap + "，取消一个后可再添加", cap + "/" + cap + " selected; uncheck one to add more") : "";
      if (!!note.hidden !== !atLimit) note.hidden = !atLimit;
      if (note.textContent !== text) note.textContent = text;
      if (atLimit && focusIt) {
        if (typeof ariaLiveState !== "undefined" && ariaLiveState) ariaLiveState.textContent = text;
        if (note.focus) note.focus();
      }
    }
    function syncQuotaPinnedList() {
      var box = panel.querySelector(".zu-quota-pinned-list");
      if (!box) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { box.innerHTML = ""; return; }
      if (quotaPinBox !== box) {   // 列表换了宿主（排序卡整卡重建 / 面板重建 / 语言重建）：旧行节点已脱离文档，按新盒全部重建
        quotaPinBox = box; quotaPinRows.clear(); quotaPinEmpty = null; quotaPinStructSig = ""; quotaPinListSig = "";
      }
      var pinned = Array.isArray(state.quotaPinnedSources) ? state.quotaPinnedSources : [];
      var list = quotaPinCandidates(), atLimit = pinned.length >= (typeof ZU_QUOTA_SOURCE_MAX === "number" ? ZU_QUOTA_SOURCE_MAX : 16);
      var views = list.map(function (c) { return quotaPinRowView(c, pinned.indexOf(c.id) >= 0, atLimit); });
      var sig = JSON.stringify([state.lang, pinned, list.map(function (c) { return c.id; }), views, atLimit]);
      if (sig === quotaPinListSig && box.__zuPinRendered) return;
      quotaPinListSig = sig;
      box.__zuPinRendered = true;
      var structSig = JSON.stringify([list.map(function (c) { return c.id; }), pinned]);
      if (structSig !== quotaPinStructSig) {
        if (typeof zuPinDragId !== "undefined" && zuPinDragId) quotaPinStructDirty = true;   // 拖动中不增删移行：值照常更新，drop / dragend 后按最新 id 重算
        else { quotaPinStructSig = structSig; quotaPinStructDirty = false; quotaPinReconcile(box, list); }
      }
      for (var i = 0; i < list.length; i++) {
        var r = quotaPinRows.get(list[i].id);
        if (r) quotaPinRowApply(r, views[i], pinned.indexOf(list[i].id), pinned.length, atLimit);
      }
      quotaPinLimitNote(atLimit, false);
    }
    /* 固定顺序变更的唯一写入口：规范化（合法完整 id、保序去重、最多 16 个）→ 与当前规范值相同不写回不重报 →
     * 定向落盘 → 重报订阅（顺序不进订阅签名，重排不会多一次拉取）→ 重绘。第 17 个被拒：保持此前顺序、提示到限，
     * 返回 false（不静默挤掉旧项——主进程对超限数组整条原子拒绝，连同一消息里的其它选择都会丢）。 */
    function quotaPinApply(list, focusLimit) {
      var next = typeof zuQuotaPinListCommit === "function" ? zuQuotaPinListCommit(list) : null;
      if (!next) { quotaPinListSig = ""; syncQuotaPinnedList(); quotaPinLimitNote(true, !!focusLimit); return false; }
      var cur = Array.isArray(state.quotaPinnedSources) ? state.quotaPinnedSources : [];
      var same = next.length === cur.length && next.every(function (id, i) { return id === cur[i]; });
      if (!same) {
        state.quotaPinnedSources = next;
        if (typeof persistQuotaSourcePrefs === "function") persistQuotaSourcePrefs();
        if (typeof reportQuotaSelections === "function") reportQuotaSelections();
      }
      quotaPinListSig = "";
      syncQuotaPinnedList();
      if (typeof renderAll === "function") renderAll(false);
      return true;
    }
    function quotaPinMove(id, dir, focusBack) {   // 键盘 / 按钮移动：越端点不动；重绘后焦点回到同一行的同向按钮
      var list = (state.quotaPinnedSources || []).slice(), from = list.indexOf(id), to = from + dir;
      if (from < 0 || to < 0 || to >= list.length) { if (focusBack && from < 0) quotaPinRestoreFocus(id, 0); return false; }
      list.splice(from, 1); list.splice(to, 0, id);
      quotaPinApply(list);
      if (focusBack) quotaPinRestoreFocus(id, dir);
      return true;
    }
    function quotaPinRestoreFocus(id, dir) {   // 焦点跟随原来源；同向按钮到端点被禁用时回到该行可用控件（另一向按钮 → 勾选框）
      var r = typeof quotaPinRows !== "undefined" && quotaPinRows ? quotaPinRows.get(id) : null;
      if (!r || !r.row.isConnected) return;
      var want = dir < 0 ? r.up : r.down, target = null;
      if (dir !== 0 && !want.disabled) target = want;
      else if (!r.down.disabled) target = r.down;
      else if (!r.up.disabled) target = r.up;
      else target = r.check.disabled ? null : r.check;
      if (target && target.focus) target.focus();
    }
    /* 源列表按推送状态增量重建（JSON 签名没变不重绘，避免打断正在输入的凭据框） */
    function syncQuotaSources() {
      var box = panel.querySelector(".zu-src-list");
      if (!box) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { box.innerHTML = ""; return; }
      var list = state.quotaSources || [];
      var ranked = list.map(function (sv, ix) { return { sv: sv, ix: ix }; }).sort(function (p, q) {
        return ((q.sv.active === true ? 2 : 0) + (q.sv.enabled === true ? 1 : 0)) - ((p.sv.active === true ? 2 : 0) + (p.sv.enabled === true ? 1 : 0)) || p.ix - q.ix;
      }).map(function (ent) { return ent.sv; });
      /* 只在「面板打开且停在套餐额度分区」时冻结行序（与 syncUpdate 的可见性判定同款）：成员没变、只是档位
       * 翻转时沿用上次的行序，行不挪位。面板关着或停在别的分区时，每次推送都按当下状态重排且不记序——否则
       * 关闭期间的档位翻转会被旧序吞掉，重开时显示过期顺序（每次插件推送都会走到这里，面板关着也走）。
       * typeof 守卫：本函数与 activeSettingsSec 会被单独切片进隔离 VM。 */
      var shown = false, onDisplay = false;
      try {
        var secLive = panel.classList && panel.classList.contains("open") ? (typeof activeSettingsSec === "function" ? activeSettingsSec() : "quota") : "";
        shown = secLive === "quota"; onDisplay = secLive === "display";
      } catch (eShown) { shown = false; }
      if (shown && typeof syncQuotaFloatSettings === "function") syncQuotaFloatSettings();   // issue 982：不限浮窗位置（状态或额度随推送保鲜，内部签名去重）
      if (onDisplay && typeof syncQuotaBarToggle === "function") syncQuotaBarToggle();   // 供应商列表挂在排序卡（显示分区）的「套餐额度」行下，同样随推送保鲜
      var frozen = shown && typeof srcOrder !== "undefined" ? srcOrder : null;
      var ids = list.map(function (sv) { return String(sv.id); });
      if (frozen && frozen.length === ids.length && ids.every(function (id) { return frozen.indexOf(id) !== -1; })) {
        var bySrc = {};
        list.forEach(function (sv) { bySrc[String(sv.id)] = sv; });
        list = frozen.map(function (id) { return bySrc[id]; });
      } else {
        srcOrder = shown ? ranked.map(function (sv) { return String(sv.id); }) : null;
        list = ranked;
      }
      var sig = JSON.stringify([list, sourceFeedback]);
      if (sig === srcListSig && box.children && box.children.length) return;
      /* 正在输入凭据的源行不重建：状态推送（如别家查询完成）会翻转签名，重建会丢焦点丢内容 */
      try {
        var act = document.activeElement;
        if (act && act.classList && act.classList.contains("zu-src-field") && box.contains && box.contains(act)) return;
      } catch (e) { }
      srcListSig = sig;
      /* 源 id/label 可含用户自定义 provider 名（custom:<providerId> 等），经 innerHTML 拼接前
       * 统一转义；属性值经 HTML 解码读回，转义对 data-src 寻址透明。 */
      var aEsc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
      var html = "";
      for (var i2 = 0; i2 < list.length; i2++) {
        var sv = list[i2];
        var credFields = "";
        for (var f = 0; f < (sv.credentialFields || []).length; f++) {
          var field = sv.credentialFields[f];
          var isCred = field === "apiKey" || field === "cookie" || field === "token" || field === "secretAccessKey";
          credFields += '<input type="' + (isCred ? "password" : "text") + '" class="zu-src-field" data-src="' + aEsc(sv.id) +
            '" data-field="' + aEsc(field) + '" placeholder="' + aEsc((SRC_FIELD_LABELS || {})[field] || field) +
            (isCred && sv.keyConfigured ? L("（已配置，输入以更换）", " (configured)") : "") + '" autocomplete="off">';
        }
        var pr = sv.presets || [], chips = "", curBase = String(sv.baseUrl || "").replace(/\/+$/, "");
        for (var p2 = 0; p2 < pr.length; p2++) {
          chips += '<button type="button" class="zu-src-preset' + (curBase && curBase === String(pr[p2].value || "").replace(/\/+$/, "") ? " on" : "") +
            '" data-src="' + aEsc(sv.id) + '" data-base="' + aEsc(pr[p2].value) + '" title="' + aEsc(pr[p2].value) + '">' + L(pr[p2].label, pr[p2].labelEn || pr[p2].label) + '</button>';
        }
        /* 等级徽标与熔断态「立即重试」（单源熔断规格）：字段缺失（旧主进程、旧 quota-client）时徽标不渲染、
         * 刷新按钮维持原文案；重试按钮复用既有 .zu-src-refresh 与 quota-src-refresh 强制刷新动作，只换文案。
         * 熔断态下按钮不受开关状态禁用：熔断态也会出现在开关关着但在用的行上（靠宿主登录态的内置 BigModel 行），
         * 只在 busy 时禁用；非熔断态沿用既有规则（开关未勾选或 busy 禁用）。
         * 徽标用中性色（不着警示色），样式内联：06 分片的样式表不在本次改动范围。 */
        var tierBadge = sv.tier === "experimental" ? '<span class="zu-src-tier" style="flex:0 0 auto;font-weight:400;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.3;padding:1px 7px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));white-space:nowrap" title="' + L("实验性：未经真实账号实测，解析与展示可能不准", "Experimental: not verified against a real account; parsing and display may be inaccurate") + '">' + L("实验性", "Experimental") + '</span>' : "";
        var circuitRetry = sv.circuitOpen === true;
        var refreshLabel = circuitRetry ? L("立即重试", "Retry now") : L("立即刷新", "Refresh now");
        var refreshTitle = circuitRetry ? L("跳过熔断等待，立即重新查询该源", "Re-query this source now, skipping the circuit-breaker wait") : L("跳过缓存，立即重新查询该源", "Re-query this source now, skipping the cache");
        var refreshBody = circuitRetry ? '<span style="font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.4;white-space:nowrap">' + L("立即重试", "Retry now") + '</span>' : "↻";
        html += '<div class="zu-src-row" data-src="' + aEsc(sv.id) + '">' +
          '<label class="zu-src-name"><input type="checkbox" class="zu-src-enable" data-src="' + aEsc(sv.id) + '"' + (sv.enabled ? " checked" : "") + '>' +
          '<span>' + aEsc(sv.label) + (sv.unverified ? "*" : "") + '</span></label>' +
          tierBadge +
          '<span class="zu-src-status" role="status" aria-live="polite">' + srcStatusText(sv) + '</span>' +
          (sv.keyUrl ? '<button type="button" class="zu-src-keyurl" data-url="' + aEsc(sv.keyUrl) + '" aria-label="' + L("打开控制台获取 API Key", "Open the console to get an API key") + '" title="' + L("打开控制台获取 API Key", "Open the console to get an API key") + '">' + L("获取 Key ↗", "Get key ↗") + '</button>' : "") +
          /* issue #399：千问套餐凭据是平台登录态而非 API Key，走官方设备码授权（面板起流 →
           * 浏览器确认 → 主进程持久化）；旧主进程不识别该动作时按 unknown action 降级提示。 */
          (sv.id === "qianwen" ? '<button type="button" class="zu-src-signin" data-src="qianwen" aria-label="' + L("登录千问平台授权额度查询", "Sign in to the Qianwen platform for quota access") + '" title="' + L("打开浏览器完成官方设备码授权后查询套餐额度", "Opens the browser for the official device-code sign-in") + '">' + L("登录 ↗", "Sign in ↗") + '</button>' : "") +
          '<button type="button" class="zu-src-refresh" data-src="' + aEsc(sv.id) + '" aria-label="' + refreshLabel + '" title="' + refreshTitle + '"' + ((sv.enabled || circuitRetry) && !sv.busy ? "" : " disabled") + ' aria-busy="' + (!!sv.busy) + '">' + refreshBody + '</button>' +
          (chips ? '<span class="zu-src-presets">' + chips + '</span>' : "") +
          '<span class="zu-src-fields">' + credFields + '</span>' +
          '<span class="zu-src-feedback' + (sourceFeedback[sv.id] && sourceFeedback[sv.id].error ? ' zu-feedback-error' : '') + '" role="status" aria-live="polite">' +
          /* text 可能含服务端响应串（千问 account/status）：重建行走 innerHTML 必须转义（即时反馈走 textContent 无此问题） */
          (sourceFeedback[sv.id] ? aEsc(sourceFeedback[sv.id].text) || (sourceFeedback[sv.id].pending ? (state.pluginUpdate && state.pluginUpdate.feedbackVersion >= 1 ? L("操作已发出，等待确认…", "Sent; awaiting confirmation…") : L("操作已发出；保存确认需重启后端", "Sent; restart the backend for save confirmation")) : sourceFeedback[sv.id].error ? L("操作失败，请重试", "Action failed; try again") : L("已保存", "Saved")) : "") + '</span></div>';
      }
      box.innerHTML = html;
    }
    /* ---------- issue #399 千问设备码登录（面板侧）：start → openExternal 授权页 →
     * 每 2s 轮询 state 直至 done/failed。轮询不绑定按钮节点：源列表按签名整表重建（点击
     * 写入的「等待浏览器授权…」反馈本身就会翻转签名，面板重开/切语言也重建），旧节点一
     * 断连，旧实现的轮询就静默停摆、起流回执也不再开授权页，反馈卡在「等待」。存活只看
     * waiting + 代际 gen（新一轮点击、实例销毁都让旧回调自弃）；面板关着也照常轮询，
     * done/failed 的反馈写进 sourceFeedback，重开面板随行重建显示。 ---------- */
    var qianwenSignin = { timer: 0, waiting: false, gen: 0 };
    function stopQianwenPoll() {
      qianwenSignin.gen += 1;
      if (qianwenSignin.timer) { clearTimeout(qianwenSignin.timer); qianwenSignin.timer = 0; }
      qianwenSignin.waiting = false;
    }
    function pollQianwenState(gen) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { stopQianwenPoll(); return; }
      qianwenSignin.timer = setTimeout(function () {
        qianwenSignin.timer = 0;
        if (gen !== qianwenSignin.gen || !qianwenSignin.waiting) return;
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { stopQianwenPoll(); return; }
        pluginRequest("quota-qianwen-signin-state", {}, function (res) {
          if (gen !== qianwenSignin.gen || !qianwenSignin.waiting) return;
          if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { stopQianwenPoll(); return; }
          if (!res || res.ok !== true) { stopQianwenPoll(); showSourceFeedback("qianwen", true, false, L("登录状态查询不可用", "Sign-in status unavailable")); return; }
          if (res.state === "pending") { pollQianwenState(gen); return; }
          stopQianwenPoll();
          if (res.state === "done") showSourceFeedback("qianwen", false, false, res.account ? L("已登录 ", "Signed in: ") + res.account : L("已登录", "Signed in"));
          else if (res.state === "failed") showSourceFeedback("qianwen", true, false, res.error || L("登录失败", "Sign-in failed"));
          /* idle：流已不在（关额度开关会取消在途登录；主进程重启后同样如此）——给中性终态，
           * 否则行上一直停在「等待浏览器授权…」 */
          else showSourceFeedback("qianwen", false, false, L("登录已取消", "Sign-in cancelled"));
        });
      }, 2000);
    }
    function onQianwenSigninClick() {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) return;
      stopQianwenPoll();
      showSourceFeedback("qianwen", false, true, L("等待浏览器授权…", "Waiting for approval in the browser…"));
      var gen = qianwenSignin.gen;
      pluginRequest("quota-qianwen-signin", {}, function (res) {
        if (gen !== qianwenSignin.gen) return;   // 回执迟到：期间又点了一次或实例已销毁，旧流作废
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota")) { stopQianwenPoll(); return; }
        if (res && res.ok && res.url) {
          var zu = window.zcode;   // 客户端 openExternal 桥优先（系统默认浏览器），window.open 被内置浏览器接管仅兜底
          if (zu && typeof zu.openExternal === "function") zu.openExternal(res.url);
          else window.open(res.url, "_blank", "noopener");
          qianwenSignin.waiting = true;
          pollQianwenState(gen);
        } else {
          /* 主进程回执是英文固定串：已知串映射本地化，未知串脱敏兜底（错误正文可能来自桥层） */
          var msg = String((res && res.error) || "");
          if (/unknown action|restart required/i.test(msg)) msg = L("需完全重启 ZCode 后可用", "Restart ZCode to enable");
          else if (/quota disabled/i.test(msg)) msg = L("额度查询已关闭", "Quota queries are off");
          else if (/sign-in unavailable|unavailable/i.test(msg)) msg = L("登录功能暂不可用，请重试", "Sign-in unavailable; try again");
          else if (msg) msg = L("登录不可用", "Sign-in unavailable");   // 未知回执不原样上屏
          else msg = L("登录不可用", "Sign-in unavailable");
          showSourceFeedback("qianwen", true, false, msg);
        }
      });
    }
    /* 更新进度条（v89）。主进程 updater 在 downloading/updating 阶段推送
     * progress = { stage: download|verify|install|sync, loaded?, total? }：
     * 下载条在 download 阶段按字节比例，之后一律 100%；安装条没有字节口径（宿主插件管理器
     * 不报进度），按校验→安装→同步三段推进并用扫光表示仍在活动。旧版主进程不带 progress
     * 字段（热更新的渲染端先于主进程重启生效），此时整块隐藏，只保留原有状态文案。 */
    function formatBytes(n) {
      n = Math.max(0, +n || 0);
      if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
      if (n >= 1024) return Math.round(n / 1024) + " KB";
      return n + " B";
    }
    function setProgressBar(box, key, ratio, active, label) {
      var row = box.querySelector('[data-progress="' + key + '"]');
      if (!row) return;
      var pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
      var fill = row.querySelector(".zu-progress-fill");
      fill.style.width = pct + "%";
      fill.classList.toggle("active", !!active);
      row.querySelector(".zu-progress-track").setAttribute("aria-valuenow", String(pct));
      row.querySelector(".zu-progress-track").setAttribute("aria-label", key === "download" ? L("下载进度", "Download progress") : L("安装阶段", "Installation stage"));
      row.querySelector(".zu-progress-value").textContent = label;
    }
    function syncProgress(u) {
      var box = panel.querySelector(".zu-update-progress");
      if (!box) return;
      var p = u && u.progress;
      var show = !!(p && typeof p.stage === "string" && (u.phase === "downloading" || u.phase === "updating"));
      box.hidden = !show;
      if (!show) return;
      var idx = PROGRESS_STAGES.indexOf(p.stage);
      var total = +p.total > 0 ? +p.total : 0, loaded = Math.max(0, +p.loaded || 0);
      var dlRatio = idx > 0 ? 1 : (total ? loaded / total : 0);
      var dlLabel = idx > 0 ? "100%"
        : total ? Math.round(Math.min(1, loaded / total) * 100) + "% · " + formatBytes(loaded) + " / " + formatBytes(total)
        : formatBytes(loaded);
      setProgressBar(box, "download", dlRatio, idx <= 0, dlLabel);
      var install = {
        verify: [.15, L("校验中", "Verifying")],
        install: [.55, L("安装中", "Installing")],
        sync: [.9, L("同步中", "Syncing")],
      }[p.stage] || [0, L("等待下载完成", "Waiting for download")];
      setProgressBar(box, "install", install[0], idx > 0, install[1]);
    }
    var epTest = { id: "", timer: 0, draft: "", result: "", status: "", failed: false, generation: 0, testedDraft: "", signature: "" };
    function epTestSignature() {
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
      var scope = typeof enhanceCurrentScope === "function" ? enhanceCurrentScope() : "";
      if (typeof readQuotaSelection === "function") readQuotaSelection();
      var selection = typeof quotaSelection !== "undefined" ? quotaSelection : null;
      return JSON.stringify([ep && ep.revision, ep && ep.mode, scope, selection && selection.providerId, selection && selection.modelId]);
    }
    function epTestRender() {
      var draft = panel.querySelector(".zu-ep-test-draft"), result = panel.querySelector(".zu-ep-test-result");
      if (!draft || !result || !epTest) return;
      draft.value = epTest.draft; result.textContent = epTest.result;
      panel.querySelector(".zu-ep-test-empty").hidden = !!epTest.result;
      var status = panel.querySelector(".zu-ep-test-status");
      status.textContent = epTest.status;
      status.classList.toggle("zu-ep-test-err", !!epTest.failed);
      syncEnhanceControls();
      panel.querySelector(".zu-ep-test-cancel").hidden = !epTest.id;
    }
    function epTestStop(message, failed) {
      if (!epTest) return;
      var id = epTest.id; epTest.id = ""; epTest.generation++; if (message) epTest.failed = !!failed;
      if (epTest.timer) { clearTimeout(epTest.timer); epTest.timer = 0; }
      if (id) { epTest.result = ""; epTest.testedDraft = ""; }
      if (id) { forgetPluginRequest(id); pluginRequest("prompt-enhance-cancel", { requestId: id }); }
      if (message) epTest.status = message;
      epTestRender();
    }
    function epTestStart() {
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider, draft = epTest.draft;
      if ((typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) || !canStartEnhanceTest() || epTest.id) return;
      if (!draft.trim() || draft.length > 20000) { epTest.status = L("请输入 1–20000 字符的草稿。", "Enter a draft of 1–20000 characters."); epTestRender(); return; }
      if (!ep || ep.capability !== 1 || ep.unreadable || epSaving || epConflict || !Number.isSafeInteger(epSavedRevision)) { epTest.status = L("增强配置暂不可用，请稍后重试。", "Enhancement settings are temporarily unavailable; retry."); epTestRender(); return; }
      var editingMode = epValue(".zu-ep-mode"), useDraftForm = editingMode === "custom";
      var form = null, key = epValue(".zu-ep-key").trim();
      if (useDraftForm) {
        form = epForm();
        if (!form.providerId && form.source === "host") { epTest.status = L("请先点击选择一个供应商，再测试。", "Select a provider card before testing."); epTestRender(); return; }
        if (!form.model) { epTest.status = L("请先填写增强模型。", "Enter the enhancement model first."); epTestRender(); return; }
        if (form.source === "manual" && !form.baseUrl) { epTest.status = L("请先填写 Base URL。", "Enter the Base URL first."); epTestRender(); return; }
      }
      if (typeof readQuotaSelection === "function") readQuotaSelection();
      var sel = typeof quotaSelection !== "undefined" ? quotaSelection : null;
      var scope = typeof enhanceCurrentScope === "function" ? enhanceCurrentScope() : "";
      if (!useDraftForm) {
        if (ep.mode === "custom") { epTest.status = L("已保存配置为自定义模式；如需按当前会话模型测试，请先保存。", "Saved settings are custom; save first to test with the session model."); epTestRender(); return; }
        if (!scope || !sel || !sel.providerId || !sel.modelId) { epTest.status = L("无法确认当前会话模型，暂不能测试。", "Current session model cannot be verified."); epTestRender(); return; }
      }
      var signature = epTestSignature(), generation = ++epTest.generation, started = Date.now(), id = "";
      epTest.result = ""; epTest.testedDraft = "";
      epTest.status = L("正在增强…", "Enhancing…"); epTest.signature = signature;
      id = pluginRequest(useDraftForm ? "prompt-enhance-v2" : "prompt-enhance", useDraftForm ? { revision: ep.revision, text: draft, source: "test", form: { source: form.source, providerId: form.providerId, baseUrl: form.baseUrl, protocol: form.protocol, model: form.model }, formApiKey: form.source === "manual" && key ? key : undefined } : { providerId: sel.providerId, modelId: sel.modelId, text: draft, source: "test" }, function (res) {
        if (!epTest || epTest.id !== id || epTest.generation !== generation || inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) return;
        var formChanged = useDraftForm && JSON.stringify(epForm()) !== JSON.stringify(form);
        if (signature !== epTestSignature() || formChanged || draft !== epTest.draft) { epTestStop(L("配置或草稿已变化，请重新测试。", "Settings or draft changed; test again.")); return; }
        epTest.id = ""; if (epTest.timer) clearTimeout(epTest.timer); epTest.timer = 0;
        if (res && res.ok && typeof res.text === "string" && res.text) {
          var providerLabel = "";
          if (useDraftForm) providerLabel = form.source === "host" ? (function () { var hf = panel.querySelector(".zu-ep-host"), o = hf && hf.options[hf.selectedIndex]; return o && o.textContent || form.providerId; })() : (form.baseUrl || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
          else providerLabel = sel.providerId;
          var sentModel = useDraftForm ? form.model : sel.modelId;
          var served = res.serverModel && typeof res.serverModel === "string" ? res.serverModel : sentModel;
          epTest.result = res.text; epTest.testedDraft = draft; epTest.failed = false;
          epTest.status = L("测试成功 · ", "Test succeeded · ") + providerLabel + " · " + sentModel + (served !== sentModel ? L("（服务端返回：", " (server: ") + served + "）" : "") + L(" · 耗时 ", " · ") + ((Date.now() - started) / 1000).toFixed(1) + "s";
          if (typeof enhanceHistoryAdd === "function") enhanceHistoryAdd({ requestId: id, source: "test", providerName: providerLabel, modelId: sentModel, originalText: draft, enhancedText: res.text, usage: res.usage || null, createdAt: new Date().toISOString(), durationMs: Date.now() - started });
        }
        else {
          var raw = res && typeof res.error === "string" ? res.error : "";
          var detail = res && res.detail ? String(res.detail).replace(/\s+/g, " ").trim().slice(0, 600) : "";
          var internal = {
            "enhance provider settings changed": L("已保存配置已变化，请重新打开设置后再试。", "Saved settings changed; reopen settings and try again."),
            "restart required": L("请完全重启 ZCode 后重试。", "Fully restart ZCode and retry."),
            "provider unavailable": L("供应商不可用，请重新选择并检查其配置。", "Provider unavailable; reselect it and check its settings."),
            "unsupported platform": L("当前平台暂不支持该操作。", "Not supported on this platform."),
            "cancelled": L("操作已取消。", "Cancelled."),
            "disabled": L("增强功能已关闭。", "Prompt enhancement is disabled."),
            "model downgraded": L("已按要求拒绝降级：服务端返回了不同的模型", "Fallback rejected as requested: the server served a different model"),
            /* issue #429：start-plan 无可用 v2 项目 key 的 fail-fast 短语本地化（balance 类
             * 失败 error 置空、detail 携带脱敏上游正文，走下方 detail 分支展示） */
            "plan conversation key unavailable": L("当前套餐暂不支持增强（无可用的对话凭据）。", "This plan has no usable conversation credential; enhancement is unavailable.")
          };
          epTest.failed = true;
          var teamText = res && res.kind === "team_auth" ? enhanceTeamAuthText(res) : "";   // v473：团队凭据换发失败带环节文案（issue #481）
          if (teamText) epTest.status = teamText + L("。", ".");
          else if (internal[raw]) epTest.status = internal[raw] + (detail ? "：" + detail : "");
          else if (detail || /^HTTP /.test(raw)) epTest.status = L("增强失败：", "Enhancement failed: ") + (detail || raw);
          else epTest.status = L("增强失败，请检查已保存的供应商、模型与网络。", "Enhancement failed; check the saved provider, model and network.");
        }
        epTestRender();
      });
      epTest.id = id;
      epTest.timer = setTimeout(function () { if (epTest && epTest.id === id) epTestStop(L("测试超时，请重试。", "Test timed out; retry."), true); }, 75000);
      epTestRender();
    }
    /* v473（issue #481）：团队套餐凭据换发失败的环节文案，工具栏增强与设置页测试区共用。主进程
     * 回执 kind "team_auth" + reason 环节码（固定枚举，只含环节与性质）+ 可选 HTTP status。只认
     * 表内 reason，表外码回空串：工具栏回落 error 短语、设置页测试区回落通用失败文案（主进程比渲染端
     * 新时不致空白）；文案=「团队凭据换发失败（…）」。 */
    function enhanceTeamAuthText(res) {
      var why = {
        token: L("登录凭据不可用", "login credential unavailable"),
        selection: L("宿主未切换到团队套餐", "host is not on the team plan"),
        customer_http: L("第 1 步校验团队失败", "step 1 (verify team) failed"),
        customer_mismatch: L("第 1 步未找到所选团队", "step 1: selected team not found"),
        customer_shape: L("第 1 步响应异常", "step 1: unexpected response"),
        keys_http: L("第 2 步读取团队密钥失败", "step 2 (list team keys) failed"),
        keys_missing: L("第 2 步未找到团队密钥", "step 2: team key not found"),
        keys_shape: L("第 2 步响应异常", "step 2: unexpected response"),
        pat_http: L("第 3 步签发团队令牌失败", "step 3 (issue team token) failed"),
        pat_shape: L("第 3 步响应异常", "step 3: unexpected response"),
        network: L("网络请求失败或超时", "network request failed or timed out"),
      };
      var code = res && typeof res.reason === "string" ? res.reason : "";
      if (!code || !Object.prototype.hasOwnProperty.call(why, code)) return "";
      var status = res && Number.isInteger(res.status) && res.status > 0 ? res.status : 0;
      return L("团队凭据换发失败", "Team credential exchange failed") + L("（", " (") + why[code]
        + (status ? L("，HTTP ", ", HTTP ") + status : "") + L("）", ")");
    }
    /* v828（issue 998）：个人套餐凭据换发失败的环节文案，工具栏增强用（设置页测试区走自定义
     * 供应商，不经此链）。主进程回执 kind "plan_auth" + reason 环节码（固定枚举，只含环节与性质）
     * + 可选 status。只认表内 reason，表外码回空串：回落 kindMap 的「当前套餐暂不支持增强」通用
     * 文案（主进程比渲染端新时不致空白）；文案=「凭据换发失败（…）」。正式宿主里主进程日志读不
     * 回来，这里是用户看得到失败环节、反馈得了的唯一通道。token_rejected 的 status 是判死业务码
     * 而非 HTTP 状态，不拼进文案。 */
    function enhancePlanAuthText(res) {
      var why = {
        config: L("插件未装配解密能力", "plugin decryptor not wired"),
        token: L("登录凭据不可用", "login credential unavailable"),
        location: L("未找到项目定位信息", "project location not found"),
        location_envelope: L("项目定位信息为空", "project location entry is empty"),
        location_decrypt: L("项目定位信息解密失败", "project location could not be decrypted"),
        location_shape: L("项目定位信息格式异常", "project location has an unexpected shape"),
        location_fields: L("项目定位信息缺少字段", "project location is missing required fields"),
        token_rejected: L("登录凭据已失效", "login credential was rejected"),
        http: L("换发请求被拒绝", "exchange request rejected"),
        body: L("换发响应读取失败", "exchange response unreadable"),
        shape: L("换发响应异常", "unexpected exchange response"),
        network: L("网络请求失败或超时", "network request failed or timed out"),
      };
      var code = res && typeof res.reason === "string" ? res.reason : "";
      if (!code || !Object.prototype.hasOwnProperty.call(why, code)) return "";
      var status = code === "token_rejected" ? 0 : (res && Number.isInteger(res.status) && res.status > 0 ? res.status : 0);
      return L("凭据换发失败", "Credential exchange failed") + L("（", " (") + why[code]
        + (status ? L("，HTTP ", ", HTTP ") + status : "") + L("）", ")");
    }
    function epRisk(value) {
      try {
        var u = new URL(value), hn = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (hn.indexOf("::ffff:") === 0) hn = hn.slice(7);   // IPv4-mapped IPv6 还原为点分四段再判私网
        var h = hn, p = h.split(".").map(Number);
        return u.protocol === "http:" || h === "localhost" || /\.(localhost|local|internal)$/.test(h) || h.indexOf(".") < 0 || h === "::1" || /^(fc|fd|fe[89ab])/i.test(h) || (p.length === 4 && p.every(function (n) { return Number.isInteger(n) && n >= 0 && n <= 255; }) && (p[0] === 10 || p[0] === 127 || p[0] === 192 && p[1] === 168 || p[0] === 172 && p[1] >= 16 && p[1] <= 31 || p[0] === 169 && p[1] === 254));
      } catch (e) { return false; }
    }
    var epEditVersion = 0, epHostRequest = 0, epModelRequest = 0, epHostsLoaded = false, epSavedRevision = -1, epCleanVersion = 0, epSaving = false, epConflict = false, epSavedFormJson = null;
    function epDirty() { return epSavedFormJson !== null && JSON.stringify(epForm()) !== epSavedFormJson; }
    function epSyncDirtyStatus() {
      var status = panel.querySelector(".zu-ep-status");
      if (epDirty()) status.textContent = L("配置未保存", "Unsaved changes");
      else if (status.textContent === L("配置未保存", "Unsaved changes")) status.textContent = "";
    }
    function epApplySaved(ep) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) return;
      var mode = panel.querySelector(".zu-ep-mode");
      if (!mode || !ep || ep.unreadable) return;
      mode.__zuInitialized = true; mode.value = ep.mode || "default";
      panel.querySelector(".zu-ep-source").value = ep.mode === "default" ? "default" : (ep.source || "manual");
      panel.querySelector(".zu-ep-url").value = ep.baseUrl || "";
      panel.querySelector(".zu-ep-protocol").value = ep.protocol || "openai-chat-completions";
      panel.querySelector(".zu-ep-model").value = ep.model || "";
      panel.querySelector(".zu-ep-key").value = "";
      var host = panel.querySelector(".zu-ep-host");
      host.value = ep.providerId || ""; host.__zuPendingId = ep.providerId || "";
      var allowBox = panel.querySelector(".zu-ep-allow-downgrade");
      if (allowBox) allowBox.checked = ep.allowDowngrade !== false;
      var saveBox = panel.querySelector(".zu-ep-save-history");
      if (saveBox) saveBox.checked = ep.saveHistory !== false;
      epSavedRevision = ep.revision; epCleanVersion = epEditVersion; epConflict = false;
      epSavedFormJson = JSON.stringify(epForm());
      epModelRequest++; epModelListReset();
      if (ep.mode === "custom" && ep.source === "host") epApplyModelCache(epForm());
      panel.querySelector(".zu-ep-reload").hidden = true;
      panel.querySelector(".zu-ep-status").textContent = "";
      epRender();
      if (ep.mode === "custom" && ep.source === "host") epLoadHosts(false);   // 打开/重载优先用缓存，刷新按钮才强制拉取
    }
    function epReconcile(ep) {
      var mode = panel.querySelector(".zu-ep-mode");
      if (typeof epSavedRevision !== "number" || !mode || !ep || ep.unreadable || !Number.isSafeInteger(ep.revision)) return;
      if (!mode.__zuInitialized) { epApplySaved(ep); return; }
      if (ep.revision <= epSavedRevision || epSaving) return;
      if (!epDirty()) { epApplySaved(ep); return; }
      epConflict = true; epModelRequest++;
      panel.querySelector(".zu-ep-status").textContent = L("其他窗口已修改配置；草稿已保留，请重新载入后再保存。", "Settings changed in another window. Your draft is retained; reload before saving.");
      panel.querySelector(".zu-ep-reload").hidden = false;
    }
    function epCaptureDraft() {
      var mode = panel.querySelector(".zu-ep-mode");
      if (!mode || !mode.__zuInitialized) return null;
      var values = {};
      ["mode", "source", "url", "protocol", "model", "key", "preset", "search"].forEach(function (name) { var el = panel.querySelector(".zu-ep-" + name); if (el) values[name] = el.value; });
      var host = panel.querySelector(".zu-ep-host");
      values.host = host ? host.value || host.__zuPendingId || "" : "";
      var allowBox = panel.querySelector(".zu-ep-allow-downgrade"), saveBox = panel.querySelector(".zu-ep-save-history");
      if (allowBox) values.allowDowngrade = allowBox.checked;
      if (saveBox) values.saveHistory = saveBox.checked;
      return values;
    }
    function epRestoreDraft(values) {
      if (!values || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) return;
      ["mode", "source", "url", "protocol", "model", "key", "preset", "search"].forEach(function (name) { var el = panel.querySelector(".zu-ep-" + name); if (el && typeof values[name] === "string") el.value = values[name]; });
      var mode = panel.querySelector(".zu-ep-mode"), host = panel.querySelector(".zu-ep-host");
      if (!mode || !host) return;
      mode.__zuInitialized = true; host.__zuPendingId = values.host || "";
      var allowBox = panel.querySelector(".zu-ep-allow-downgrade"), saveBox = panel.querySelector(".zu-ep-save-history");
      if (allowBox && typeof values.allowDowngrade === "boolean") allowBox.checked = values.allowDowngrade;
      if (saveBox && typeof values.saveHistory === "boolean") saveBox.checked = values.saveHistory;
      epHostRequest++; epModelRequest++; epHostsLoaded = false;
      epRender();
      var reload = panel.querySelector(".zu-ep-reload"), status = panel.querySelector(".zu-ep-status");
      if (reload) reload.hidden = !epConflict;
      if (status && epSaving) status.textContent = L("保存结果待确认，请勿重复提交。", "Save outcome pending; do not resubmit yet.");
      else if (status && epConflict) status.textContent = L("其他窗口已修改配置；草稿已保留，请重新载入后再保存。", "Settings changed in another window. Your draft is retained; reload before saving.");
      else if (status) epSyncDirtyStatus();
      if (values.mode === "custom" && values.source === "host") { epLoadHosts(false); epApplyModelCache({ source: "host", providerId: values.host || "", baseUrl: values.url || "", protocol: values.protocol || "" }); }
    }
    function epValue(selector) { var el = panel.querySelector(selector); return el ? el.value : ""; }
    function epForm() { var acb = panel.querySelector(".zu-ep-allow-downgrade"), scb = panel.querySelector(".zu-ep-save-history"); return { mode: epValue(".zu-ep-mode"), source: epValue(".zu-ep-source"), providerId: epValue(".zu-ep-host"), baseUrl: epValue(".zu-ep-url").trim(), protocol: epValue(".zu-ep-protocol"), model: epValue(".zu-ep-model"), allowDowngrade: !acb || acb.checked, saveHistory: !scb || scb.checked }; }
    function epRender() {
      var f = epForm(), custom = f.mode === "custom", host = f.source === "host";
      panel.querySelector(".zu-ep-default").hidden = custom;
      panel.querySelector(".zu-ep-custom").hidden = !custom;
      panel.querySelector(".zu-ep-host-panel").hidden = !custom || !host;
      panel.querySelector(".zu-ep-manual-panel").hidden = !custom || host;
      var warning = panel.querySelector(".zu-ep-warning");
      warning.hidden = !custom || !epRisk(f.baseUrl);
      warning.textContent = L("此地址使用 HTTP 或本机／内网连接，Key 与草稿可能发送至该目标，请确认服务可信。", "This HTTP or local/intranet target may receive your key and draft. Verify that you trust it.");
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
      panel.querySelector(".zu-ep-key-state").textContent = ep && ep.keyConfigured ? L("已保存 API Key", "API key saved") : L("尚未保存 API Key", "No saved API key");
      panel.querySelector(".zu-ep-remove").disabled = !(ep && ep.keyConfigured);
      panel.querySelector(".zu-ep-remove").hidden = !(ep && ep.keyConfigured);
    }
    var epHostCache = null, epHostCacheAt = 0, epModelCache = {};   // 实例级内存缓存：供应商列表 5 分钟、模型列表按目标 10 分钟；刷新/拉取强制走网络
    function epRenderHosts(providers) {
      var select = panel.querySelector(".zu-ep-host"), grid = panel.querySelector(".zu-ep-host-grid"), old = select.value || select.__zuPendingId || "";
      select.textContent = ""; grid.textContent = "";
      var empty = document.createElement("option"); empty.value = ""; empty.textContent = L("请选择供应商", "Select a provider"); select.appendChild(empty);
      providers.forEach(function (p) {
        var option = document.createElement("option"); option.value = p.id; option.textContent = p.name; option.dataset.url = p.baseUrl; option.dataset.protocol = p.protocol; select.appendChild(option);
        var card = document.createElement("button"); card.type = "button"; card.className = "zu-ep-host-card"; card.dataset.id = p.id;
        var title = document.createElement("strong"); title.textContent = p.name;
        var meta = document.createElement("small"), domain = p.baseUrl;
        try { domain = new URL(p.baseUrl).host; } catch (e) { }
        meta.textContent = domain + " · " + p.protocol;
        var mark = document.createElement("span"); mark.className = "zu-ep-host-check"; mark.textContent = L("✓ 已选择", "✓ Selected"); mark.hidden = p.id !== old;
        card.appendChild(title); card.appendChild(meta); card.appendChild(mark); card.setAttribute("aria-pressed", p.id === old ? "true" : "false"); grid.appendChild(card);
      });
      select.value = old; select.__zuPendingId = "";
      return old;
    }
    function epApplyModelCache(form) {
      var list = epModelListReset();   // 目标变化先清空旧列表，避免残留上一个供应商的模型
      var key = JSON.stringify([form.source, form.providerId, form.baseUrl, form.protocol]);
      var hit = epModelCache[key];
      if (!hit || Date.now() - hit.at > 600000) return false;
      hit.models.forEach(function (id) { list.appendChild(epModelItem(id)); });
      panel.querySelector(".zu-ep-model-status").textContent = L("模型列表（缓存）· 正在自动更新。", "Model list (cached); auto-refreshing.");
      return true;
    }
    /* v704 增强模型候选下拉：原生 datalist 弹窗是 Chromium 管理的浏览器级 popup、不随
     * .zu-settings-body 滚动重定位（滚动即脱节），改为 row 内 absolute 自绘浮层——处于滚动流内
     * 天然跟随，零定位 JS/零滚动监听。交互对齐原生习惯：聚焦/点击/输入弹出并按输入子串过滤，
     * ↑↓ 环绕高亮 + Enter 选中，Esc（菜单开着才 stopPropagation）/外点（document 捕获
     * pointerdown，open 挂 close 摘）/focusout 关闭；选中经合成 input 事件走既有脏状态与测试区
     * 失效链，手输能力不变。VM 切片纪律：面板桩可能缺 setAttribute/addEventListener，逐点守卫。 */
    var epModelMenu = { open: false, index: -1, outside: null, supp: false, up: false };
    function epModelItem(id) {
      var item = document.createElement("button");
      item.type = "button"; item.className = "zu-ep-model-item"; item.tabIndex = -1;   // 项不走 Tab 序（↑↓ 导航），Tab 离开输入框经 focusout 关菜单
      if (item.setAttribute) { item.setAttribute("role", "option"); item.setAttribute("aria-selected", "false"); }
      item.dataset.value = id; item.textContent = id;
      return item;
    }
    function epModelMenuOutsideOff() {
      if (epModelMenu.outside && typeof document !== "undefined" && document.removeEventListener) document.removeEventListener("pointerdown", epModelMenu.outside, true);
      epModelMenu.outside = null;
    }
    /* v724 贴底翻转：候选列表在滚动流内向下展开，输入框下方可视空间不足时会被 .zu-settings-body 裁掉
     * （实测 900×500 窗、输入框距滚动体底 120px 时 246px 的列表裁掉 130px）。开菜单与设置滚动时按下方／上方
     * 可视空间择优：下方放不下且上方更宽裕就向上展开，所选一侧仍放不下就限高让列表内部滚动；关闭即复位。
     * 不新增 scroll 监听（CV-03 只许减少）：滚动重判挂在 06 的 syncSettingsScroll 上，菜单关着即返回。 */
    function epModelMenuPlace() {
      if (typeof epModelMenu === "undefined" || !epModelMenu || !epModelMenu.open) return;   // 菜单关着即返回；typeof 守卫兼容只带本函数的切片沙箱
      var input = panel.querySelector(".zu-ep-model"), list = panel.querySelector(".zu-ep-model-list");
      if (!input || !list || !input.getBoundingClientRect || !list.getBoundingClientRect) return;
      var body = panel.querySelector(".zu-settings-body");
      var ir = input.getBoundingClientRect(), vh = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : Infinity;
      var below = vh - ir.bottom, above = ir.top;
      if (body && body.getBoundingClientRect) {
        var br = body.getBoundingClientRect();
        below = Math.min(below, br.bottom - ir.bottom);
        above = Math.min(above, ir.top - br.top);
      }
      var need = Math.min(246, list.scrollHeight + 2), up = below < need && above > below;
      var cap = Math.max(96, Math.floor((up ? above : below) - 4));
      if (up !== epModelMenu.up) {
        epModelMenu.up = up;
        if (list.classList && list.classList.toggle) list.classList.toggle("zu-ep-model-list--up", up);
      }
      if (list.style && list.style.maxHeight !== (cap < 246 ? cap + "px" : "")) list.style.maxHeight = cap < 246 ? cap + "px" : "";
    }
    function epModelListReset() {
      epModelMenu.open = false; epModelMenu.index = -1; epModelMenuOutsideOff();
      var list = panel.querySelector(".zu-ep-model-list");
      if (list) { list.textContent = ""; list.hidden = true; }
      var input = panel.querySelector(".zu-ep-model");
      if (input && input.setAttribute) input.setAttribute("aria-expanded", "false");
      return list;
    }
    function epModelMenuClose() {
      if (!epModelMenu.open) return;
      epModelMenu.open = false; epModelMenu.index = -1; epModelMenu.supp = false;   // 关闭一并清回声抑制，杜绝跨开关残留
      epModelMenuOutsideOff();
      var list = panel.querySelector(".zu-ep-model-list");
      if (list) list.hidden = true;
      var input = panel.querySelector(".zu-ep-model");
      if (input && input.setAttribute) input.setAttribute("aria-expanded", "false");
      epModelMenu.up = false;   // v724：复位贴底翻转
      if (list && list.classList && list.classList.remove) list.classList.remove("zu-ep-model-list--up");
      if (list && list.style) list.style.maxHeight = "";
    }
    function epModelMenuVisible(list) {
      var out = [];
      for (var i = 0; i < list.children.length; i++) if (!list.children[i].hidden) out.push(list.children[i]);
      return out;
    }
    function epModelMenuHighlight(items) {
      for (var i = 0; i < items.length; i++) {
        var on = i === epModelMenu.index;
        if (items[i].classList && items[i].classList.toggle) items[i].classList.toggle("zu-ep-model-cur", on);
        if (items[i].setAttribute) items[i].setAttribute("aria-selected", on ? "true" : "false");
      }
      var cur = items[epModelMenu.index];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });   // 长列表环绕时高亮项保持可见
    }
    function epModelMenuSync(input) {
      var list = panel.querySelector(".zu-ep-model-list");
      if (!list) return 0;
      var q = input.value.trim().toLowerCase(), vis = 0;
      for (var i = 0; i < list.children.length; i++) {
        var hit = !q || list.children[i].textContent.toLowerCase().indexOf(q) >= 0;
        list.children[i].hidden = !hit;
        if (hit) vis++;
      }
      return vis;
    }
    function epModelMenuOpen() {
      var input = panel.querySelector(".zu-ep-model"), list = panel.querySelector(".zu-ep-model-list");
      if (!input || !list || !list.children.length) { epModelMenuClose(); return; }
      if (!epModelMenuSync(input)) { epModelMenuClose(); return; }
      if (epModelMenu.open) { epModelMenuPlace(); return; }   // v724：已开时按子串过滤后列表变矮，重判方向
      epModelMenu.open = true; epModelMenu.index = -1;
      epModelMenuHighlight(epModelMenuVisible(list));   // 重开全灭旧高亮：过滤/Esc 循环后残影行不再带 cur/aria-selected
      list.hidden = false;
      if (input.setAttribute) input.setAttribute("aria-expanded", "true");
      epModelMenuPlace();   // v724：先按当前滚动位置定方向与限高，再挂外点监听
      if (typeof document !== "undefined" && document.addEventListener) {
        epModelMenu.outside = function (e) {
          if (typeof inactive === "function" && inactive()) { epModelMenuOutsideOff(); return; }   // 实例已销毁（热重载换代）自摘，不留 document 级残留
          var t = e && e.target; if (!t || !(t.closest && t.closest(".zu-ep-model-row"))) epModelMenuClose();
        };
        document.addEventListener("pointerdown", epModelMenu.outside, true);
      }
    }
    function epModelMenuPick(id) {
      var input = panel.querySelector(".zu-ep-model");
      epModelMenuClose();
      if (!input || typeof id !== "string" || !id || input.value === id) return;
      input.value = id;
      epModelMenu.supp = true;   // 选中后的回声 input 不重开菜单（贴近原生：选中即收起，再输入才重现）
      input.dispatchEvent(new Event("input", { bubbles: true }));   // 走既有脏状态/测试区失效链（panel input 委托）
      /* 不再 input.focus()：候选 pointerdown 已 preventDefault、键盘路径焦点本就在输入框，
       * 这里再 focus 会在焦点偶发不在输入框时触发 focusin 把刚收起的菜单重新弹开（真机实证） */
    }
    function epModelMenuKey(e) {
      var input = e.target;
      if (!input || !input.classList || !input.classList.contains("zu-ep-model")) return false;
      if (e.isComposing || e.keyCode === 229) return true;   // IME 组合态不抢键（01 分片 onKeydown 同口径）
      if (e.key === "Escape") { if (epModelMenu.open) { epModelMenuClose(); e.stopPropagation(); } return true; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return true;
      var list = panel.querySelector(".zu-ep-model-list");
      if (!list) return true;
      if (e.key === "Enter") {
        if (epModelMenu.open && epModelMenu.index >= 0) {
          var items = epModelMenuVisible(list), it = items[epModelMenu.index], id = it && (it.dataset && it.dataset.value || it.getAttribute && it.getAttribute("data-value"));
          if (id) { e.preventDefault(); epModelMenuPick(id); }
        }
        return true;
      }
      e.preventDefault();
      epModelMenuOpen();
      var items = epModelMenuVisible(list);
      if (!epModelMenu.open || !items.length) return true;
      epModelMenu.index = epModelMenu.index < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : (epModelMenu.index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      epModelMenuHighlight(items);
      return true;
    }
    function epModelsErrorText(result) {
      var error = result && result.error || "";
      return error === "restart required" ? L("请完全重启 ZCode 后重试。", "Fully restart ZCode and retry.") : error === "settings changed" ? L("配置版本已变化，请重新载入后重试。", "Settings changed; reload and retry.") : error === "provider unavailable" ? L("供应商不可用，请重新选择并检查其配置。", "Provider unavailable; reselect it and check its settings.") : error === "unsupported platform" ? L("当前平台暂不支持该操作。", "Not supported on this platform.") : error === "cancelled" ? L("操作已取消，输入已保留。", "Cancelled; your edits were retained.") : /^HTTP (401|403)$/.test(error) ? L("模型接口拒绝访问，请检查供应商凭据或权限。", "Model endpoint denied access; check credentials and permissions.") : /^HTTP (404|405)$/.test(error) ? L("该地址不支持模型列表，请手动填写模型 ID。", "This endpoint does not support model lists; enter a model ID.") : L("模型列表获取失败，请检查网络与接口地址，或手动输入模型 ID。", "Failed to fetch models; check network and endpoint, or enter a model ID.");
    }
    function epRequestModels(f, formApiKey, done) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) return false;
      var ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
      if (!ep || !ep.available || ep.unreadable || epSaving || epConflict || !Number.isSafeInteger(epSavedRevision)) return false;
      var serial = ++epModelRequest, version = epEditVersion;
      var req = { revision: epSavedRevision, form: { source: f.source, providerId: f.providerId, baseUrl: f.baseUrl, protocol: f.protocol } };
      if (f.source === "manual" && formApiKey) req.formApiKey = formApiKey;
      pluginRequest("enhance-provider-models", req, function (result) {
        if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) || serial !== epModelRequest || version !== epEditVersion) return;
        var list = panel.querySelector(".zu-ep-model-list");
        if (result && result.ok && Array.isArray(result.models)) {
          epModelListReset();
          result.models.forEach(function (id) { list.appendChild(epModelItem(id)); });
          epModelCache[JSON.stringify([f.source, f.providerId, f.baseUrl, f.protocol])] = { models: result.models.slice(0, 200), at: Date.now() };
        }
        done && done(result);
      });
      return true;
    }
    function epLoadHosts(force) {
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) return;
      if (epHostsLoaded && !force) return;
      var status = panel.querySelector(".zu-ep-host-status");
      if (!force && epHostCache && Date.now() - epHostCacheAt < 300000) {   // 缓存命中：同步渲染，不发请求
        epHostsLoaded = true;
        var old = epRenderHosts(epHostCache);
        status.textContent = !epHostCache.length ? L("没有可用供应商：请检查启用状态、协议和凭据，或使用手动配置。", "No compatible providers. Check their status, protocol and credentials, or use manual configuration.") : "";
        return;
      }
      var serial = ++epHostRequest;
      if (!force) {   // 硬盘缓存先行：主进程直接回上次拉取的列表，新鲜数据随后覆盖
        pluginRequest("enhance-provider-list", { cached: true }, function (res) {
          if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) || epHostsLoaded || !res || !res.ok || !Array.isArray(res.providers)) return;
          epHostsLoaded = true; epHostCache = res.providers; epHostCacheAt = Date.now();
          epRenderHosts(res.providers);
          status.textContent = !res.providers.length ? L("没有可用供应商：请检查启用状态、协议和凭据，或使用手动配置。", "No compatible providers. Check their status, protocol and credentials, or use manual configuration.") : "";
        });
      }
      status.textContent = L("正在加载供应商…", "Loading providers…");
      pluginRequest("enhance-provider-list", {}, function (result) {
        if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance")) || serial !== epHostRequest) return;
        if (!result || !result.ok || !Array.isArray(result.providers)) { epHostsLoaded = false; status.textContent = L("供应商加载失败，请刷新重试。", "Failed to load providers. Refresh to retry."); return; }
        epHostsLoaded = true; epHostCache = result.providers; epHostCacheAt = Date.now();
        var old = epRenderHosts(result.providers);
        status.textContent = !result.providers.length ? L("没有可用供应商：请检查启用状态、协议和凭据，或使用手动配置。", "No compatible providers. Check their status, protocol and credentials, or use manual configuration.") : old && panel.querySelector(".zu-ep-host").value !== old ? L("已保存的供应商不可用，请重新选择。", "The saved provider is unavailable; select another.") : "";
      });
    }
    function qdQdStatus(panel, text) {
      try {
        var st = panel && panel.querySelector ? panel.querySelector(".zu-qd-pref-status") : null;
        if (st) st.textContent = text || "";
      } catch (e) { }
    }
    var qdGrantBusy = false;
    /* VM 切片纪律：面板桩可能没有 querySelectorAll / getAttribute，全部 typeof 守卫，缺件静默跳过 */
    function syncQuotaDetailPrefs(panel) {
      try {
        var qd = state.quotaDetail && state.quotaDetail.supported === true ? state.quotaDetail : null;
        var boxes = panel && typeof panel.querySelectorAll === "function" ? panel.querySelectorAll(".zu-qd-pref") : null;
        if (boxes && typeof boxes.forEach === "function") boxes.forEach(function (box) {
          if (!box || typeof box.getAttribute !== "function") return;
          var key = String(box.getAttribute("data-pref") || "");
          box.checked = !!(qd && qd[key] === true);
          box.disabled = !qd;
        });
        var keep = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-qd-retention") : null;
        if (keep) {
          keep.value = qd && (qd.retentionDays === 30 || qd.retentionDays === 180) ? String(qd.retentionDays) : "90";
          keep.disabled = !qd;
        }
        var range = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-qd-range") : null;
        if (range) {
          var pref = "30d";
          try { pref = localStorage.getItem("zusage3.qdRange") || "30d"; } catch (e) { }
          range.value = pref === "today" || pref === "7d" ? pref : "30d";
        }
        var cache = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-qd-cache") : null;
        if (cache) {
          var cm = qd && qd.cacheMinutes;
          cache.value = cm === 5 || cm === 30 ? String(cm) : "10";
          cache.disabled = !qd;
        }
        var grantBtn = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-qd-grant") : null;
        var grantNote = panel && typeof panel.querySelector === "function" ? panel.querySelector(".zu-qd-grant-note") : null;
        if (grantBtn) {
          if (!qd || qd.locate !== true) {
            grantBtn.disabled = true;
            grantBtn.textContent = L("授权会话跳转", "Authorize session jump");
            if (grantNote) grantNote.textContent = L("需要启用 ZCode 扩展插件并重启后可用。", "Requires the ZCode plugin extension to be enabled and restarted.");
          } else if (qd.grantSupported !== true) {
            grantBtn.disabled = true;
            grantBtn.textContent = L("授权会话跳转", "Authorize session jump");
            if (grantNote) grantNote.textContent = L("请前往 ZCode 设置 → 插件 → 详情页「权限」手动授权。", "Please go to ZCode Settings → Plugins → Permissions to grant access.");
          } else if (qd.sessionsGranted === true) {
            grantBtn.disabled = true;
            grantBtn.textContent = L("已授权会话跳转", "Session jump authorized");
            if (grantNote) grantNote.textContent = L("已获得 ZCode 会话写入权限，可在明细抽屉点击「在 ZCode 中打开」。", "Session write permission is granted; you can use Open in ZCode in detail drawers.");
          } else {
            grantBtn.disabled = !!qdGrantBusy;
            grantBtn.textContent = qdGrantBusy ? L("请在弹窗中确认…", "Confirm in dialog…") : L("授权会话跳转", "Authorize session jump");
            if (grantNote) grantNote.textContent = qd.sessionsGranted === false
              ? L("尚未授予权限，点击按钮由 ZCode 弹出官方授权确认框。", "Not granted yet. Click to open ZCode's official consent dialog.")
              : L("用于明细抽屉「在 ZCode 中打开」功能；点击后由 ZCode 弹出官方授权确认框。", "Used by Open in ZCode in detail drawers; clicking triggers ZCode's official consent dialog.");
          }
        }
        if (typeof mobileMode !== "undefined" && mobileMode) qdQdStatus(panel, L("这些开关在远控页面只读，请在桌面状态条 ⚙ 里修改。", "These switches are read-only on the Remote Control page; change them from ⚙ on the desktop status bar."));
        else if (!qd && range) qdQdStatus(panel, L("需要新版插件主进程：完全退出并重启 ZCode 后可用。", "Requires the newer plugin main process: quit ZCode completely and restart."));
        else if (range) qdQdStatus(panel, "");
      } catch (e) { }
    }
    /* v535：统计卡密度三选一（显示分区，zusage3.density）——buildPanel 的显示分区 HTML
     * 在 06 分片（不在本分片），这里于面板同步时幂等注入既有控件原语（.zu-theme-title /
     * .zu-theme-options / .pnote），保存链与 v226 对齐 radio 同款（change 委托→setDensity→render）。 */
    function zuDensityEnsure(panel) {
      try {
        var sec = panel.querySelector('.zu-settings-section[data-sec="display"]');
        if (!sec || sec.querySelector(".zu-density-choice")) return;
        var block = '<div class="zu-theme-title">' + L("统计卡密度", "Stats card density") + '</div>' +
          '<div class="zu-theme-options" role="radiogroup" aria-label="' + L("统计卡密度", "Stats card density") + '">' +
          '<label><input type="radio" class="zu-density-choice" name="zu-density-' + (panel.id || "p") + '" value="compact"' + (state.density === "compact" ? " checked" : "") + '><span>' + L("紧凑", "Compact") + '</span></label>' +
          '<label><input type="radio" class="zu-density-choice" name="zu-density-' + (panel.id || "p") + '" value="standard"' + (state.density !== "compact" && state.density !== "detail" ? " checked" : "") + '><span>' + L("标准", "Standard") + '</span></label>' +
          '<label><input type="radio" class="zu-density-choice" name="zu-density-' + (panel.id || "p") + '" value="detail"' + (state.density === "detail" ? " checked" : "") + '><span>' + L("详细", "Detailed") + '</span></label></div>' +
          '<div class="pnote">' + L("仅调整排版间距与默认可见行数（紧凑：前 3；标准：模型前 6、项目前 5；详细：前 8），不隐藏缓存命中率、构成条或分析页签。切换即时生效。", "Adjusts spacing and default visible rows only (Compact: 3; Standard: 6 models / 5 projects; Detailed: 8). Cache hit rate, composition bars, and analysis tabs stay visible across all densities. Applies immediately.") + '</div>';
        var anchor = sec.querySelector(".zu-just-block");
        if (anchor && anchor.insertAdjacentHTML) anchor.insertAdjacentHTML("afterend", block);
        else if (sec.insertAdjacentHTML) sec.insertAdjacentHTML("afterbegin", block);
      } catch (e) { }
    }
    /* v613 自动使用 5 小时重置卡：真值源=额度视图 quota.autoReset；
     * 写入走主进程动作 auto-reset-card（键白名单+范围校验非法整包拒绝）；dirty 输入不回填防打字被覆盖 */
    function arcFmtClock(ts, sec, withYear) {
      var d = new Date(ts);
      function p2(x) { return x < 10 ? "0" + x : "" + x; }
      return (withYear ? d.getFullYear() + "-" : "") + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + (sec ? ":" + p2(d.getSeconds()) : "");
    }
    var ARC_ERR_DRY_RUN = "dry_run removed";   // v625：引擎对存量 dry_run:true 的 configError 原因码（src/quota/05-auto-reset.cjs）
    function arcStatusText(v) {
      if (!v) return L("需更新插件后可用。", "Requires a plugin update.");
      /* v625：存量 dry_run（v617 已移除的试运行键）让引擎判配置损坏。开关行只有一行宽，这里只放短状态；
       * 原因与出口放触发说明那一行（syncArcDesc）。 */
      if (v.configError === ARC_ERR_DRY_RUN) return L("已暂停：点「保存」恢复", "Paused: click Save to resume");
      if (v.configError) return L("配置无效已暂停：在下方修正后保存。", "Invalid config paused it: fix values below and save.");
      if (v.frozen) return L("已暂停：", "Paused: ") + (v.frozenReason || L("未知原因", "unknown"));
      if (v.enabled !== true) return L("已关闭", "Off");
      var head = L("待命中", "Armed");
      var tail = [];
      if (v.cooldownSec > 0) tail.push(L("冷却 ", "Cooldown ") + v.cooldownSec + "s");
      if (v.lastResult && v.lastResult.ok === true && v.lastResult.at) tail.push(L("上次核销 ", "Last used ") + arcFmtClock(v.lastResult.at));
      else if (v.lastResult && v.lastResult.veto) tail.push(L("复核否决 ", "Vetoed ") + v.lastResult.veto);
      var ld = v.lastDecision;
      if (ld && ld.ok === true) tail.push(L("判定 ", "Check ") + ld.percent + "%");
      return head + (tail.length ? " · " + tail.join(" · ") : "");
    }
    var ARC_RANGES = { min_used_percent: [50, 100], max_card_expire_min: [1, 43200], cooldown_min: [1, 300], high_water_poll_sec: [30, 600] };   // v621：其余键下限 1、快查 30；min_reset_remain_min 整键移除；已用额度下限 50（主动核销门槛，输入框 min、主进程白名单、引擎归一化四层同值）
    var ARC_NAMES = { min_used_percent: ["已用额度", "Used quota"],
      max_card_expire_min: ["卡到期少于", "Card expires in"], cooldown_min: ["冷却", "Cooldown"], high_water_poll_sec: ["快查间隔", "Fast poll"] };   /* 「距重置超过」随参数移除；「已用阈值」更名「已用额度」（12-05 用户要求）。设置校验与说明文案共用，防两处漂移 */
    /* 记录弹框用的「命中了哪条规则」：与引擎 decision.via 的取值同词（used / end / deadline） */
    var ARC_VIA = { used: ["已用达标", "used quota reached"], end: ["窗口末尾收割", "window-end harvest"], deadline: ["临期兜底", "expiry fallback"] };
    function arcDescText(cfg) {
      /* 触发条件说明（人话，随参数实时变化）：三条规则任一满足即核销 + 两句安全兜底。
       * 三个固定数（末尾 3 分钟 / 兜底 30 分钟 / 已用 1%）是引擎常量 AUTO_END_MS / AUTO_DEADLINE_MS /
       * AUTO_MIN_GAIN_PERCENT，由 tests/quota-auto-reset.test.cjs 的同值锁对照。一张卡换回的额度 = 核销那一刻的
       * 已用百分比，所以规则都朝「尽量等已用高」排，兜底那条只保证卡不作废。 */
      if (!cfg) return L("开启后，在下方设置何时自动用掉重置卡。", "Once on, set below when a reset card is used automatically.");
      var used = cfg.min_used_percent, exp = cfg.max_card_expire_min, cd = cfg.cooldown_min;
      var tail = "";
      if (cfg.expire_gate_mode === "and") {
        if (exp <= 30) {
          tail = L("卡剩不到 30 分钟且已用 ≥ 1% 时会自动保底用掉（远期卡绝对不动；你设的「卡到期少于 ", "Cards under 30 min of expiry (≥ 1% used) are automatically saved so they don't go to waste (far-off cards stay safe; your ") + exp + L(" 分」已被 30 分钟保底线覆盖）。", " min limit is covered by the 30 min safety floor).");
        } else {
          tail = L("只动 ", "Only touches cards expiring within ") + exp + L(" 分钟内要过期的卡（远期卡不动）：已用 ", " min (far-off cards stay safe): uses right away at ") + used + L("% 时立刻用掉，或本窗口只剩 3 分钟（已用 ≥ 1%）时用掉；卡剩不到 30 分钟（已用 ≥ 1%）也会保底用掉。", "% quota or with 3 min left in the window (≥ 1% used); cards under 30 min (≥ 1% used) are also saved.");
        }
      } else {
        var s1 = L("当 5 小时额度已用 ", "When the 5-hour quota is ") + used + "%" + L(" 时立即自动用掉最早到期的重置卡", ", the earliest-expiring card is used right away");
        var s2 = L("；手头有 ", ". While a card expires within ") + exp + L(" 分钟内要过期的卡时，本窗口只剩 3 分钟且已用 1% 以上也会用掉", " min, it is also used when the window has 3 min left and 1% is used");   /* 收割与兜底同样受 1% 门槛约束（引擎 evaluateAutoReset） */
        tail = s1 + s2 + L("；卡只剩不到 30 分钟且已用 1% 以上时同样用掉（任一满足即触发）。", "; a card within 30 min of expiry is used once 1% is used (any one of these triggers).");
      }
      if (Number.isFinite(cd) && cd > 0) tail += L("用完后 ", " After use it waits ") + cd + L(" 分钟内不再重复用；", " min before using another; ");
      else tail += L("用完后冷却期内不再重复用；", " No repeat use during the cooldown; ");
      return tail + L("连续出错会自动暂停。", "repeated failures pause this automatically.");
    }
    function arcGetOp() {
      var sel = panel.querySelector("select.zu-arc-op");
      return sel && sel.value === "or" ? "or" : "and";
    }
    function arcSetOp(mode) {
      var sel = panel.querySelector("select.zu-arc-op");
      if (sel) sel.value = mode === "or" ? "or" : "and";
    }
    function syncArcDesc() {
      var node = panel.querySelector(".zu-arc-desc");
      if (!node) return;
      /* v625：存量 dry_run 让引擎判配置损坏时，这一行显原因与出口（状态头只有一行宽，只放短句）；
       * 不拼触发说明——功能此刻是暂停的，像会触发的句子会误导。原因码由 syncAutoResetBlock 从额度视图记到 state。 */
      if (state.arcCfgError === ARC_ERR_DRY_RUN) {
        node.textContent = L("配置里还留着已停用的试运行开关（dry_run），自动核销已暂停。点「保存」会清除它并恢复。", "Your config still has the retired dry-run switch (dry_run), so automatic use is paused. Click Save to clear it and resume.");
        return;
      }
      var inputs = panel.querySelectorAll(".zu-arc-num[data-arc-key]");
      var cfg = {};
      for (var i = 0; i < inputs.length; i++) {
        var raw = String(inputs[i].value).trim();
        cfg[inputs[i].getAttribute("data-arc-key")] = raw === "" ? NaN : Number(raw);   // 空串必须判未填：Number("") 是 0，会显「已用 0%」误导
      }
      if (!Number.isFinite(cfg.min_used_percent) || !Number.isFinite(cfg.max_card_expire_min)) {
        node.textContent = L("请填写完整的触发条件（已用额度 / 卡到期）。", "Fill in all trigger values (used / card expiry).");
        return;
      }
      /* v621：任一值越界（含存量损坏配置回显的 0）显「哪项不合法、下限多少」——
       * 不拼触发说明（「有 0 分钟内要过期的卡时自动用掉…」读起来像会触发，与状态行「已暂停」打架） */
      for (var k in ARC_RANGES) {
        var v = cfg[k];
        if (!Number.isFinite(v)) continue;   // 冷却/快查未填不在这里拦（上面只拦三键）；保存时统一校验
        if (v < ARC_RANGES[k][0] || v > ARC_RANGES[k][1]) {
          node.textContent = L(ARC_NAMES[k][0], ARC_NAMES[k][1]) + L(" 需为 ", " must be a whole number from ") + ARC_RANGES[k][0] + "~" + ARC_RANGES[k][1] + L(" 的整数，修正后才会自动用卡。", "; fix it to enable automatic use.");
          return;
        }
      }
      cfg.expire_gate_mode = arcGetOp();
      node.textContent = arcDescText(cfg);
    }
    function syncAutoResetBlock() {
      var arcBox = panel.querySelector(".zu-auto-reset-card");
      var arcParams = panel.querySelector(".zu-auto-reset-params");
      if (!arcBox || !arcParams) return;
      var view = lastQuotaAll && lastQuotaAll.autoReset && typeof lastQuotaAll.autoReset === "object" ? lastQuotaAll.autoReset : null;
      var stale = state.autoResetActionStale === true;
      arcBox.disabled = !view || stale;
      if (view) arcBox.checked = view.enabled === true;
      arcParams.classList.toggle("zu-arc-off", !view || stale || view.enabled !== true);
      if (view && view.cfg) {
        for (var ak in view.cfg) {
          var ai = arcParams.querySelector('.zu-arc-num[data-arc-key="' + ak + '"]');
          if (ai && document.activeElement !== ai && !(state.arcDirty && state.arcDirty[ak])) ai.value = view.cfg[ak];
        }
        if (!(state.arcDirty && state.arcDirty.expire_gate_mode)) arcSetOp(view.cfg.expire_gate_mode === "or" ? "or" : "and");
      }
      var ast = panel.querySelector(".zu-arc-status-head");   // v613：状态内联在分区标题行后
      if (ast) {
        ast.textContent = stale ? "· " + L("设置需完全重启 ZCode 后生效", "Takes effect after ZCode fully restarts.")
          : "· " + (view ? arcStatusText(view) : L("需更新插件后可用", "Requires a plugin update"));
      }
      state.arcCfgError = view && view.configError ? String(view.configError) : "";   // v625：syncArcDesc 据此决定是否显 dry_run 暂停原因
      syncArcDesc();
      syncArcLogDlg();
    }
    function arcEsc(t) {
      return String(t).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
    }
    function arcEventLabel(k, x) {
      /* v679 ext=ZCode 客户端自己核销了 5 小时卡（宿主 autoplay；非本引擎），引擎在观察到 lastUsedAt 前进时记 */
      var map = { hit: L("判定命中", "Hit"), ok: L("核销成功", "Card used"), ext: L("ZCode 已自动用卡", "Auto-used by ZCode"),
        veto: L("复核否决", "Vetoed"), fail: L("失败", "Failed"), freeze: L("已冻结", "Frozen"), thaw: L("已解冻", "Thawed") };
      if (map[k]) return map[k];
      return arcEsc(k);   // v619 降噪后事件只剩使用前后与异常；未知 kind 原样转义
    }
    function arcLogDlgOwner() {
      /* 实例令牌：多窗格多实例各有一个 body 级记录弹框，归属校验靠它（typeof 守卫兼容 VM 切片沙箱） */
      return typeof settingsOwnerId === "string" ? settingsOwnerId : "";
    }
    function arcLogDlgFind() {
      /* 只找**本实例**的 body 级弹框（按迁挂时打的令牌），绝不用无主的全局选择器——
       * 多实例下无主查询会让 B 实例删掉/隐藏 A 的节点，A 的「查看记录」此后永久失灵（R2 审查 MAJOR） */
      var own = arcLogDlgOwner();
      if (!document.body || !document.body.children) return null;
      var kids = document.body.children;
      for (var i = 0; i < kids.length; i++) {
        var el = kids[i];
        if (el && el.className === "zu-arc-logdlg" && el.__zuArcOwner === own) return el;
      }
      return null;
    }
    function arcLogDlgEl() {
      /* v619：设置面板容器带 transform（fixed 的 containing block）且 overflow:hidden——弹框留在面板内
       * 会被困在面板盒并被裁掉，改挂 body（与其它弹层同款）。
       * 归属：迁挂时打本实例令牌；面板重建（新 panel 实例）产生的新标记让位给 body 上本实例既有的那个。
       * 点击委托绑在 panel 上，节点挂 body 后不在其子树——×/遮罩在节点上自绑（幂等）。 */
      var inner = panel.querySelector(".zu-arc-logdlg");
      if (!document.body || !document.body.appendChild) return inner;   // VM 切片桩：无 body 退回面板内查找
      var d = arcLogDlgFind();
      if (inner && inner !== d) {
        inner.__zuArcOwner = arcLogDlgOwner();   // 迁挂前先打令牌：之后任何实例都只认自己的节点
        document.body.appendChild(inner);
        d = inner;
      }
      if (d && !d.__zuArcWired) {
        d.__zuArcWired = true;
        d.addEventListener("click", function (ev) {
          if (ev.target === d || (ev.target.closest && ev.target.closest(".zu-arc-logdlg-close"))) { d.hidden = true; arcLogDlgEsc(null, false); }
        });
      }
      return d;
    }
    /* v623：弹框打开期间挂 document 捕获阶段的 Escape 监听（统计详情弹框同款）。弹框根登记为设置面板的
     * 子模态后，面板自己的 Escape 处理会整体让位（hasOwnChildModal），这里不接就没人都关得了它。
     * 关闭 / 关面板 / dispose 三处摘除；同一时刻至多一个监听，重复挂不叠加。 */
    var arcEscFn = null;
    function arcLogDlgEsc(dlg, on) {
      if (on && !arcEscFn) {
        if (!document || typeof document.addEventListener !== "function") return;
        arcEscFn = function (e) {
          if (e && (e.isComposing || e.keyCode === 229)) return;   // IME 组合态不抢键
          if (!e || e.key !== "Escape" || !dlg || dlg.hidden) return;
          dlg.hidden = true;
          arcLogDlgEsc(null, false);
          if (e.preventDefault) e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
        };
        document.addEventListener("keydown", arcEscFn, true);
      } else if (!on && arcEscFn) {
        var fn = arcEscFn;
        arcEscFn = null;   // 先清引用：替身环境里 removeEventListener 不生效时，残留监听也只空转
        try { document.removeEventListener("keydown", fn, true); } catch (e) { }
      }
    }
    function syncArcLogDlg() {
      /* v623：只读现成节点、不在这里迁挂——面板在实例启动时就会同步一次，迁挂留到真正打开弹框那一步
       * （「查看记录」入口先调 arcLogDlgEl）。未显式打开（hidden !== false）直接返回：闭着的弹框既不渲染行
       * 也不补图标。此前启动即克隆图标，遇到没有该图标源的环境会抛错，整个实例都起不来。 */
      var dlg = arcLogDlgFind() || panel.querySelector(".zu-arc-logdlg");
      if (!dlg || dlg.hidden !== false) return;
      var ico = dlg.querySelector(".zu-arc-logico");
      if (ico && !ico.firstChild) {   // v619 克隆侧栏已渲染的统计图标节点：源码不新增内联 SVG（UI 棘轮按文件计数）
        var src = panel.querySelector('.zu-navitem[data-sec="stats"] svg');
        if (src) ico.appendChild(src.cloneNode(true));
      }
      var view = lastQuotaAll && lastQuotaAll.autoReset && typeof lastQuotaAll.autoReset === "object" ? lastQuotaAll.autoReset : null;
      var rows = view && Array.isArray(view.log) ? view.log.slice().reverse() : [];
      var tb = dlg.querySelector("tbody");
      var empty = dlg.querySelector(".zu-arc-logempty");
      if (empty) empty.hidden = rows.length > 0;
      if (tb) tb.innerHTML = rows.map(function (e2) {
        /* v619：时间到秒；核销成功行附重置前（bf）/重置后（af）剩余百分比，其余行仍 p% + 说明 */
        var wLabel = e2.w === "week" ? L("周额度 ", "weekly quota ") : L("5 小时额度 ", "5-hour quota ");   // v633：说明标注额度窗口（缺省按 5 小时：本功能 reset_type 只用 FIVE_HOUR）
        var det = (e2.p === null || e2.p === undefined ? "" : wLabel + arcEsc(e2.p) + "%");
        if (e2.k === "ext") det = L("ZCode 客户端自己用的，非本插件", "Used by the ZCode app itself, not this plugin");   // v679：宿主核销行——引擎只记事件种类与目标卡，人话在这里出
        else if (e2.bf !== undefined && e2.bf !== null) det += (det ? " · " : "") + L("剩余 ", "remaining ") + arcEsc(e2.bf) + "%" + (e2.af !== undefined && e2.af !== null ? " → " + arcEsc(e2.af) + "%" : "");
        else if (e2.x) det += (det ? " " : "") + arcEsc(e2.x);
        if (e2.via && ARC_VIA[e2.via]) det += (det ? " · " : "") + L(ARC_VIA[e2.via][0], ARC_VIA[e2.via][1]);   // 命中了哪条规则（旧条目无 via：原样不显）
        var evCell = arcEventLabel(e2.k, e2.x);   // v633：事件附目标卡（卡片数据无卡号，按到期时间指认）
        if (e2.ce && typeof e2.ce === "number" && Number.isFinite(e2.ce)) evCell += L("（" + arcFmtClock(e2.ce, false, true) + " 到期的卡）", " (card expiring " + arcFmtClock(e2.ce, false, true) + ")");   // 英文用半角括号（与静态文案同口径）
        return "<tr><td>" + arcFmtClock(e2.at, true, true) + "</td><td>" + evCell + "</td><td>" + det + "</td></tr>";
      }).join("");
    }
    /* v626：分区自己的反馈位——「保存」与开关的操作反馈内联在状态头之后（读作「· 待命中 · 判定 62% · 已保存」），
     * 不写设置底部那条全局反馈行（所有分区共用；12-05 用户要求）。文案与底部同款；只描述最近一次点击的结果，
     * 编辑任一参数即清（「已保存」不能挂在未保存的改动旁）；状态头由额度视图每帧刷新，两个节点互不覆盖 */
    function arcFeedback(text, error) {
      var node = panel.querySelector(".zu-arc-feedback");
      if (!node) return;
      node.textContent = text ? " · " + text : "";   // 「 · 」与状态头内部的分隔同款
      node.classList.toggle("zu-feedback-error", !!error);
    }
    /* v631：写动作的成功回执带 applied（主进程返回的写入后全量配置，实测 v613 起的旧主进程也带）。
     * 把 enabled / cfg 立即种进本实例缓存的额度视图，面板状态头、参数锁与说明不再等下一班数据帧
     * （低频源 TTL 下滞后可达分钟级；12-05 用户实测拨开开关后「已关闭」挂了几秒）。
     * 形状不对（缺键、非数、enabled 非布尔）返回 false 不种——宁可不种，不种半个视图；调用点保持原行为。
     * 补充（12-05 用户实报）：纯开关补丁的首次开启 applied 只有 {enabled}（配置里还没有数值键），此时沿用视图既有
     * cfg 只种 enabled（函数内）——数值键没被写动作碰过，既有 cfg 就是现行真值。 */
    function arcSeedApplied(applied, paramSave) {
      if (!applied || typeof applied !== "object" || Array.isArray(applied) || typeof applied.enabled !== "boolean") return false;
      var base = lastQuotaAll && typeof lastQuotaAll === "object" ? lastQuotaAll : {};
      var prev = base.autoReset && typeof base.autoReset === "object" ? base.autoReset : {};
      var cfg = {};
      var full = true;
      for (var k in ARC_RANGES) {
        var v = applied[k];
        if (typeof v !== "number" || !Number.isFinite(v)) { full = false; break; }
        cfg[k] = v;
      }
      if (!full) {
        /* 首次拨开关时配置里还没有数值键，applied 只有 {enabled}——全量校验会整单拒种，状态头
         * 停在上一班的「已关闭」、参数卡锁着，要等下一班额度帧（低频源可达分钟级；12-05 用户实报）。
         * prev.cfg 缺席仍不种；参数保存（补丁含数值键）applied 却缺键属异形回执，维持原样拒种。 */
        if (paramSave || !prev.cfg || typeof prev.cfg !== "object") return false;
        lastQuotaAll = Object.assign({}, base, { autoReset: Object.assign({}, prev, { enabled: applied.enabled }) });   // 不可变替换，cfg 原样保留
        return true;
      }
      var seeded = Object.assign({}, prev, { enabled: applied.enabled, cfg: cfg });   // frozen / 冷却 / 记录等引擎侧字段原样保留
      cfg.expire_gate_mode = (applied.expire_gate_mode === "or" || applied.expire_gate_mode === "and")
        ? applied.expire_gate_mode : (prev.cfg && prev.cfg.expire_gate_mode === "or" ? "or" : "and");
      if (paramSave) seeded.configError = "";   // 参数保存五键全量写且过校验：阈值 / 试运行两类 configError 已消除；只拨开关保留（v625 语义）
      lastQuotaAll = Object.assign({}, base, { autoReset: seeded });   // 不可变替换：绝不原地改共享帧对象
      return true;
    }
    function saveAutoResetPrefs() {
      var ranges = ARC_RANGES;   // v621：与说明文案越界提示同源
      var patch = {};
      for (var k in ranges) {
        var el = panel.querySelector('.zu-arc-num[data-arc-key="' + k + '"]');
        if (!el) continue;
        var v = Number(el.value);
        if (el.value === "" || !Number.isFinite(v) || Math.round(v) !== v || v < ranges[k][0] || v > ranges[k][1]) {
          /* v617：失败提示带字段与合法范围（用户实报填 10 只见笼统「保存失败」看不出原因） */
          arcFeedback(L(ARC_NAMES[k][0], ARC_NAMES[k][1]) + L(" 需为 ", " must be a whole number from ") + ranges[k][0] + "~" + ranges[k][1] + L(" 的整数", ""), true);
          return;
        }
        patch[k] = v;
      }
      patch.expire_gate_mode = arcGetOp();
      arcFeedback(L("操作已发出，等待确认…", "Sent; awaiting confirmation…"));
      pluginRequest("auto-reset-card", { patch: patch }, function (result) {
        if (inactive()) return;
        if (result && result.ok === true) {
          state.arcDirty = null;
          if (arcSeedApplied(result.applied, true)) syncAutoResetBlock();   // v631：种入成功才重画；旧回执（无 applied）保持原行为
          arcFeedback(L("已保存", "Saved"));
          return;
        }
        var unknownArc = !!(result && result.error && String(result.error).indexOf("unknown action") === 0);   // 旧主进程回执带动作名后缀
        if (unknownArc) state.autoResetActionStale = true;
        syncAutoResetBlock();
        /* 动作 unknown（inject-main 冷文件未重启）不是可重试失败——stale 后参数卡已整卡 zu-arc-off
         * （pointer-events:none）点不了，「请重试」只会诱导用户反复点一个必然失败的按钮；改显与状态头
         * 同向的重启指引（复用增强分区既有双语文案）。其它失败（主进程写配置抛错等）仍可重试，保留原文案 */
        arcFeedback(unknownArc ? L("请完全重启 ZCode 后重试。", "Fully restart ZCode and retry.") : L("保存失败，请重试", "Save failed; try again"), true);
      });
    }
    function syncPanel() {
      /* v535：夹具切片（syncPanel 起始的区间）不含 zuDensityEnsure——typeof 守卫保持切片可载；
       * 生产分片恒已定义，注入不受影响 */
      if (typeof zuDensityEnsure === "function") zuDensityEnsure(panel);
      panel.querySelectorAll('.zu-theme-choice').forEach(function (r) {
        r.checked = state.theme === r.value;
      });
      panel.querySelectorAll('.zu-just-choice').forEach(function (r) {
        r.checked = state.barJust === r.value;
      });
      panel.querySelectorAll('.zu-cs-choice').forEach(function (r) {   // v779（issue 903）：布局三键回填；v784 getAttribute 守卫（VM 切片沙箱桩元素）
        if (typeof r.getAttribute !== "function") return;
        var g = r.getAttribute("data-cs");
        r.checked = (g === "layout" ? state.csLayout : g === "divider" ? state.csDivider : state.csPillMode) === r.value;
      });
      var csMergeBox2 = panel.querySelector(".zu-cs-merge");   // v779：合并速度状态回填
      if (csMergeBox2) csMergeBox2.checked = !!state.csMergeSpeed;
      if (typeof zuCsBlockSync === "function") zuCsBlockSync();   // v779：非药丸样式时布局块置灰；v784 typeof 守卫（VM 切片沙箱）
      panel.querySelectorAll('.zu-density-choice').forEach(function (r) {
        r.checked = state.density === r.value;
      });
      panel.querySelectorAll("input[type=checkbox][data-k]").forEach(function (cb) {
        /* 资源中心分区（.zu-rc）的复选框不按 state.show 回填（勾选态归 zuRcSetSync，见 06 分片同款说明） */
        if (cb.closest && cb.closest(".zu-rc")) return;
        cb.checked = !!state.show[cb.dataset.k];
      });
      /* v352 排序卡回填（v249 双回填契约）：radio 选中态按 state.barPriority；
       * 行序与 state.barOrder 漂移（他实例已改）时整卡重建。 */
      panel.querySelectorAll(".zu-layout-row").forEach(function (row) {
        var key = row.dataset.zuLayoutKey;
        row.querySelectorAll(".zu-layout-prio input").forEach(function (r) {
          r.checked = (state.barPriority[key] || "normal") === r.value;
        });
      });
      var domOrder = Array.prototype.map.call(panel.querySelectorAll(".zu-layout-row"), function (row) { return row.dataset.zuLayoutKey; });
      var expectedOrder = (state.barOrder || []).filter(function (key) {
        return key !== "sysmon" || typeof supportsFeature !== "function" || supportsFeature("systemStatus");
      });
      if (domOrder.length && domOrder.join("|") !== expectedOrder.join("|")) refreshLayoutEditor(null, null);
      /* v356 系统状态配置卡回填（他窗 storage 同步/重建后值态一致）；预览行由 sysmonTick 帧驱动。
       * 切片沙箱纪律：state.sysmonCfg 可能缺字段，守卫回退归一化缺省。 */
      var sysCfgL = (state.sysmonCfg && state.sysmonCfg.thresholds) ? state.sysmonCfg : normalizeSysmonCfg(null);
      panel.querySelectorAll(".zu-syscfg-m").forEach(function (cb) {
        var k = cb.getAttribute("data-sysm");
        if (k && sysCfgL.metrics[k] !== undefined) cb.checked = !!sysCfgL.metrics[k];
      });
      panel.querySelectorAll(".zu-syscfg-vol").forEach(function (cb) {
        var k = cb.getAttribute("data-sysm");
        if (k === "projectVol") cb.checked = !!sysCfgL.projectVol;
        else if (k === "systemVol") cb.checked = !!sysCfgL.systemVol;
      });
      var sysWarnBox = panel.querySelector(".zu-syscfg-warn");
      if (sysWarnBox) sysWarnBox.checked = !!sysCfgL.warnColors;
      var sysFmt = panel.querySelector(".zu-syscfg-fmt");
      if (sysFmt) sysFmt.value = sysCfgL.format;
      var sysInt = panel.querySelector(".zu-syscfg-int");
      if (sysInt) sysInt.value = String(Math.round(sysCfgL.intervalMs / 1000));
      var sysDInt = panel.querySelector(".zu-syscfg-dint");
      if (sysDInt) sysDInt.value = String(Math.round(sysCfgL.diskIntervalMs / 1000));
      panel.querySelectorAll(".zu-syscfg-th").forEach(function (inp) {
        var k = inp.getAttribute("data-th");
        if (k && sysCfgL.thresholds[k] !== undefined) inp.value = String(sysCfgL.thresholds[k]);
      });
      var thErrSync = panel.querySelector("[data-zu-sys-therr]");   // v362：他窗同步后阈值关系提示跟随新值
      if (thErrSync) {
        var syncIssues = sysThresholdIssues(sysCfgL);
        if (syncIssues.length) { thErrSync.textContent = syncIssues.join(L("；", "; ")); thErrSync.hidden = false; }
        else {
          thErrSync.hidden = true;
          panel.querySelectorAll(".zu-syscfg-th.zu-syscfg-bad").forEach(function (inp2) { inp2.classList.remove("zu-syscfg-bad"); });
        }
      }
      panel.querySelector(".zu-ctxov").value = state.ctxOv;
      var rstCdhIn = panel.querySelector(".zu-rst-cdh");
      if (rstCdhIn) rstCdhIn.value = String(state.resetCdh);
      var kmbBox = panel.querySelector(".zu-force-kmb");
      if (kmbBox) kmbBox.checked = !!state.forceKmb;
      var cnBox = panel.querySelector(".zu-cn-num");
      if (cnBox) cnBox.checked = !!state.cnNum;
      var ppBox = panel.querySelector(".zu-pp-enable");
      if (ppBox) ppBox.checked = !!state.projPath;
      var ctxEnhBox = panel.querySelector(".zu-ctx-enh");
      if (ctxEnhBox) ctxEnhBox.checked = !!state.ctxEnh;
      var bgBadgeBox = panel.querySelector(".zu-task-bg-badge");
      if (bgBadgeBox) bgBadgeBox.checked = !!state.taskBgBadge;
      var projRunSpinBox = panel.querySelector(".zu-proj-run-spin");
      if (projRunSpinBox) projRunSpinBox.checked = !!state.projRunSpin;
      var sessRunSpinBox = panel.querySelector(".zu-sess-run-spin");
      if (sessRunSpinBox) sessRunSpinBox.checked = !!state.sessRunSpin;
      var ctxBkdBox = panel.querySelector(".zu-ctx-bkd");
      if (ctxBkdBox) ctxBkdBox.checked = !!state.ctxBkd;
      var qAutorunBox = panel.querySelector(".zu-q-autorun");
      if (qAutorunBox) qAutorunBox.checked = !!state.qAutorun;   // v582：ZCode 增强·队列卡住自动执行
      if (typeof syncAutoResetBlock === "function") syncAutoResetBlock();   // v613：ZCode 增强·自动使用 5 小时重置卡（跨切片 typeof 守卫，真值源=额度视图 quota.autoReset）
      var errRetryBox = panel.querySelector(".zu-err-retry");   // v628：ZCode 增强·聊天报错自动重试（真值源=分片偏好，跨切片 typeof 守卫）
      if (errRetryBox) errRetryBox.checked = typeof zuCerEnabled === "function" ? zuCerEnabled() : false;
      var evSpeedBox = panel.querySelector(".zu-ev-speed");   // S07：通用·事件归约器实时速度（v754 自 ZCode 增强分区迁入；真值源=localStorage zusage3.evSpeed，与 wire 的 optIn 同一解析——v754 起缺省开，仅形状合法偏好的显式 false 才关）
      if (evSpeedBox) {
        try {
          var _evRaw = globalThis.localStorage && localStorage.getItem("zusage3");
          var _evPrefs = _evRaw ? JSON.parse(_evRaw) : null;
          evSpeedBox.checked = !(_evPrefs && typeof _evPrefs === "object" && !Array.isArray(_evPrefs) && _evPrefs.evSpeed === false);
        } catch (e) { evSpeedBox.checked = true; }   // v754：损坏 JSON 同缺键按默认开（消费端 fail-safe 回 legacy）
      }
      var errMinsSel = panel.querySelector(".zu-err-mins");
      if (errMinsSel) errMinsSel.value = String(typeof zuCerMins === "function" ? zuCerMins() : 1);
      var smoothCaretBox = panel.querySelector(".zu-smooth-caret-cfg");
      if (smoothCaretBox) smoothCaretBox.checked = !!state.smoothCaret;
      var mr = state.mascotRoster || { c: 1, k: 1, d: 1, w: 1, m: 1 };
      var mDotColors = {
        c: "rgb" + "(217,119,87)", k: "rgb" + "(148,127,214)", d: "rgb" + "(215,223,239)",
        w: "rgb" + "(78,111,255)", m: "rgb" + "(232,140,64)", g: "rgb" + "(94,101,220)"
      };
      panel.querySelectorAll(".zu-mascot-card").forEach(function (card) {
        var rk = card.getAttribute("data-roster");
        var on = !!mr[rk];
        card.setAttribute("aria-pressed", on ? "true" : "false");
        var pill = card.querySelector(".zu-mascot-pill");
        if (pill) pill.textContent = on ? L("上场中", "Active") : L("休息中", "Resting");
        var dot = card.querySelector(".zu-mascot-dot");
        if (dot && mDotColors[rk]) dot.style.background = mDotColors[rk];
      });
      var mPreset = (mr.g && mr.c && mr.k && mr.d && mr.w && mr.m) ? "five_crabs" : mr.g ? "custom" : (mr.c && mr.k && mr.d && mr.w && mr.m) ? "quad_crabs"
        : (mr.c && mr.k && mr.d && mr.w && !mr.m) ? "quad"
          : (mr.c && mr.k && !mr.d && !mr.w && !mr.m) ? "duo"
            : (!mr.c && !mr.k && !mr.d && !mr.w && !mr.m) ? (typeof zuMascotMasterOf === "function" && zuMascotMasterOf() ? "custom" : "off") : "custom";   // v554：原生阵容全空但启用了第三方宠物 → 仍在场，不算「全员休息」（master 派生）
      panel.querySelectorAll(".zu-mascot-preset-btn").forEach(function (btn) {
        btn.setAttribute("aria-pressed", btn.getAttribute("data-mpreset") === mPreset ? "true" : "false");
      });
      var mascotHabBox = panel.querySelector(".zu-mascot-habitat-enable");
      if (mascotHabBox) mascotHabBox.checked = state.mascotHabitat !== 0;
      if (typeof zuPetLibSyncPanel === "function") { try { zuPetLibSyncPanel(panel); } catch (e) { } }   // v554：「我的宠物」卡回填（05-pet-library-ui）
      if (typeof zuPetCenter !== "undefined" && zuPetCenter) { try { zuPetCenter.sync(panel); } catch (ePcSync) { } }   // v574：三 Tab 接线/分页/回填（05-pet-center-ui）
      var cptBox = panel.querySelector(".zu-cpt-btn");
      if (cptBox) cptBox.checked = !!state.ctxCpt;
      var costBox = panel.querySelector(".zu-cost-enable");
      if (costBox) costBox.checked = !!state.cost;
      var cwBox = panel.querySelector(".zu-cmdk-widen");
      if (cwBox) cwBox.checked = !!state.cmdkW;
      var cmpAnnBox = panel.querySelector(".zu-cmp-ann");
      if (cmpAnnBox) cmpAnnBox.checked = !!state.cmpAnn;
      var tipClickBox = panel.querySelector(".zu-tip-click");
      if (tipClickBox) tipClickBox.checked = !!state.tipClick;
      var hudModeBox = panel.querySelector(".zu-hud-mode");   /* 性能洞察：偏好不在 state 里（05-perf-hud-core 惰性缓存），经它读 */
      if (hudModeBox) hudModeBox.checked = !!(typeof zuHudOn === "function" && zuHudOn());
      var hudLiveBox = panel.querySelector(".zu-hud-live");
      if (hudLiveBox) hudLiveBox.checked = !(typeof zuHudLiveOn === "function" && !zuHudLiveOn());
      var tipHoverMsSel = panel.querySelector(".zu-tip-hover-ms");
      if (tipHoverMsSel) tipHoverMsSel.value = String(parseInt(state.tipHoverMs, 10) || 0);
      var devKeepTipBox = panel.querySelector(".zu-dev-keep-tip");
      if (devKeepTipBox) devKeepTipBox.checked = !!state.devKeepTip;
      var qrBox = panel.querySelector(".zu-quota-remain");
      if (qrBox) qrBox.checked = !!state.quotaRemain;
      if (typeof syncQuotaFloatSettings === "function") syncQuotaFloatSettings();
      if (typeof epReconcile === "function") epReconcile(state.pluginUpdate && state.pluginUpdate.enhanceProvider);
      if (typeof epSyncDirtyStatus === "function") epSyncDirtyStatus();
      if (typeof syncEnhanceCtx === "function") syncEnhanceCtx();   // v521：会话上下文卡回填（广播/他窗同步后即时收敛）
      if (typeof zuRotatorSyncPanel === "function") zuRotatorSyncPanel(panel);
      if (typeof zuRcSettingsSync === "function") zuRcSettingsSync(panel);   // v500：资源中心分区回填（跨窗同步 / 预设切换后即时生效）
      if (typeof zuMktSettingsSync === "function") zuMktSettingsSync(panel);   // v635：行情分区回填（面板打开后首次拉取也在这里触发）
      syncUpdate();
    }
    var relaunchAckTimer = 0;   /* v177：relaunch 回执超时（v244 起主进程回执随投递即返，含 1s 轮询约 1s 量级；超时≈旧主进程） */
    var relaunchAliveTimer = 0; /* v244：ok 回执后 90s 仍存活兜底——防状态机永久卡死；窗口可能已被 v245 hide，主进程 15s unhide 哨兵负责恢复可见 */
    var relaunchConfirmTimer = 0; /* v379 review：二次确认 5s 还原定时器——发送/dispose 时清理，防面板重建后旧定时器误清新按钮的确认态 */
    var relaunchSeq = 0;          /* v379 review：每次发送递增的代际号——4s/回执/90s 回调据此丢弃过期回执，防重建后迟到 ok 重挂 alive 误清新一轮重启 */
    /* v379：底栏与更新区的「重启 ZCode」按钮共用同一状态机——点其中一个，两处同步 armed/文案/禁用。
       测试桩无 querySelectorAll 时退回单按钮，保持既有单按钮契约不变。 */
    function relaunchSiblings(active) {
      var all = panel.querySelectorAll ? panel.querySelectorAll('[data-update=relaunch]') : null;
      return all && all.length ? Array.prototype.slice.call(all) : [active];
    }
    function eachRelaunch(active, fn) {
      var arr = relaunchSiblings(active);
      for (var ri = 0; ri < arr.length; ri++) fn(arr[ri]);
    }
    /* v379：ok 回执守卫读「当前 DOM」任一同 action 按钮是否处于 sent=1——
       不能读闭包捕获的 button（面板重建后它已脱离 DOM，sent 陈旧），否则 4s 超时还原后
       迟到 ok 会误挂 90s alive 兜底，进而误清新一轮重启状态。 */
    function eachRelaunchSends(active) {
      var arr = relaunchSiblings(active);
      for (var ri = 0; ri < arr.length; ri++) {
        if (arr[ri] && arr[ri].dataset && arr[ri].dataset.sent === "1") return true;
      }
      return false;
    }

    /* issue 982 固定来源行的拖动排序（HTML5 DnD，排序卡同款）：只拖已勾选的行；把手 / 行体起拖，勾选框与按钮上不起拖。
     * 监听登记在排序卡拖拽段（下方切片锚「自定义排序：HTML Drag and Drop」起）之前，不占既有切片的第 0 位。 */
    var zuPinDragId = "";
    function zuPinDragClean() {
      var wasDragging = !!zuPinDragId;
      zuPinDragId = "";
      try { panel.querySelectorAll(".zu-drag-over").forEach(function (el) { el.classList.remove("zu-drag-over"); }); } catch (e) { }
      /* R2：拖动期间被推迟的结构刷新（新增可用项 / 他窗重排或删除）在这里统一补做——drop / dragend / 取消都经本函数，
       * 基于最新 id 重算；被拖的来源若已在拖动中被移除，drop 处按 from<0 取消本次移动，不复活旧值。
       * 固定行拖动结束即重算一次（拖动中到达的变更可能没赶上一次同步），别的拖拽（排序卡）结束不触碰本列表。 */
      if (wasDragging || quotaPinStructDirty) { quotaPinStructDirty = false; quotaPinListSig = ""; syncQuotaPinnedList(); }
    }
    panel.addEventListener("dragstart", function (e) {
      var row = e.target && e.target.closest && e.target.closest(".zu-pin-row");
      if (!row) return;
      if (e.target.closest && e.target.closest("input,button")) { e.preventDefault(); return; }
      zuPinDragId = row.getAttribute("data-zu-pin") || "";
      if (!zuPinDragId || (state.quotaPinnedSources || []).indexOf(zuPinDragId) < 0) { e.preventDefault(); return; }
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", zuPinDragId); }
    });
    panel.addEventListener("dragover", function (e) {
      if (!zuPinDragId) return;
      var row = e.target && e.target.closest && e.target.closest(".zu-pin-row");
      if (!row) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      var over;
      try { over = panel.querySelector(".zu-pin-row.zu-drag-over"); } catch (eQ) { over = null; }
      if (over && over !== row && over.classList) over.classList.remove("zu-drag-over");
      if (!row.classList.contains("zu-drag-over")) row.classList.add("zu-drag-over");
    });
    panel.addEventListener("drop", function (e) {
      if (!zuPinDragId) return;
      var row = e.target && e.target.closest && e.target.closest(".zu-pin-row");
      var moving = zuPinDragId;
      zuPinDragClean();
      if (!row) return;
      e.preventDefault();
      var list = (state.quotaPinnedSources || []).slice(), from = list.indexOf(moving), target = list.indexOf(row.getAttribute("data-zu-pin"));
      if (from < 0 || target < 0 || from === target) return;
      list.splice(from, 1); list.splice(target, 0, moving);
      quotaPinApply(list);
    });
    panel.addEventListener("dragend", zuPinDragClean);

    /* 自定义排序：HTML Drag and Drop + 明确的键盘上下移动按钮，均沿用展示配置存储。
     * v352：单根 .zu-layout-card 整卡替换；焦点目标被 disabled 时回退同行可用控件。 */
    var zuDragKey = "", zuDragOverRow = null;
    function refreshLayoutEditor(focusKey, focusSelector) {
      var oldCard = panel.querySelector(".zu-layout-card:not(.zu-syscfg)");   // v362 review A2：显式排除系统状态卡（同为 zu-layout-card，DOM 序耦合曾靠 buildPanel 顺序隐式保证）
      if (!oldCard) return;
      var container = document.createElement("div");
      container.innerHTML = barOrderSettingsHtml();
      var updated = container.firstElementChild;
      if (!updated || !updated.classList || !updated.classList.contains("zu-layout-card")) return;
      oldCard.replaceWith(updated);
      if (typeof syncQuotaBarToggle === "function") syncQuotaBarToggle();   // 开关开时「套餐额度」行下带出供应商列表节点：整卡重建后按 id 重新对账行
      if (focusKey && focusSelector) {
        var row = panel.querySelector('.zu-layout-row[data-zu-layout-key="' + focusKey + '"]');
        var focus = row && row.querySelector(focusSelector);
        if (focus && focus.disabled) {   // 移到端点后同向按钮已禁用：焦点回退同行可用控件
          focus = row.querySelector(".zu-layout-action:not(:disabled)") ||
                  row.querySelector(".zu-layout-prio input:not(:disabled)");
        }
        if (focus && focus.focus) focus.focus();
      }
    }
    function announceLayout(key) {
      var pos = state.barOrder.indexOf(key);
      if (pos < 0 || !ariaLiveState) return;
      var t = ZU_BAR_TITLES[key] || [key, key];
      ariaLiveState.textContent = L(t[0], t[1]) + L(" 已移至第 ", " moved to position ") + (pos + 1) + (state.lang === "en" ? "" : " 位");
    }
    function applyLayoutOrder(next, focusKey, focusSelector) {
      state.barOrder = zuBarOrderNormalize(next);
      persistBarOrder();
      refreshLayoutEditor(focusKey, focusSelector);
      if (focusKey && focusSelector) announceLayout(focusKey);   // 键盘排序播报；鼠标拖放不还焦点不播报
      foldDirty = true;   // v359：显式联动折叠重算（render 路径经 didRebuild 本会置位，此处防御短路；同级右先折的候选位次跟手）
      if (typeof csMode !== "undefined" && csMode && typeof csSyncWidth === "function") csSyncWidth();   // v779：行态格分侧（order）随 barOrder 即时重排；v784 typeof 守卫
      renderAll(false);
    }
    panel.addEventListener("dragstart", function (e) {
      var row = e.target && e.target.closest && e.target.closest(".zu-layout-row");
      if (!row || (e.target.closest && e.target.closest("input,select,button"))) { e.preventDefault(); return; }
      zuDragKey = row.dataset.zuLayoutKey;
      if (!zuDragKey || state.barOrder.indexOf(zuDragKey) < 0) { e.preventDefault(); return; }
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", zuDragKey);
      }
    });
    panel.addEventListener("dragover", function (e) {
      var row = e.target && e.target.closest && e.target.closest(".zu-layout-row");
      if (!zuDragKey) return;
      if (!row) {   // 行间隙：清掉上一行高亮，不让描边滞留
        if (zuDragOverRow) { zuDragOverRow.classList.remove("zu-drag-over"); zuDragOverRow = null; }
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      if (zuDragOverRow !== row) {   // prevRow 记忆：命中行变化才摘/挂类，避免 dragover 高频全面板扫描
        if (zuDragOverRow) zuDragOverRow.classList.remove("zu-drag-over");
        row.classList.add("zu-drag-over");
        zuDragOverRow = row;
      }
    });
    panel.addEventListener("dragleave", function (e) {
      var row = e.target && e.target.closest && e.target.closest(".zu-layout-row");
      if (row && (!e.relatedTarget || !row.contains(e.relatedTarget))) {
        if (zuDragOverRow === row) zuDragOverRow = null;
        row.classList.remove("zu-drag-over");
      }
    });
    panel.addEventListener("drop", function (e) {
      var row = e.target && e.target.closest && e.target.closest(".zu-layout-row");
      if (!row || !zuDragKey) return;
      e.preventDefault();
      var target = row.dataset.zuLayoutKey, from = state.barOrder.indexOf(zuDragKey), to = state.barOrder.indexOf(target);
      var moving = zuDragKey;
      zuDragKey = "";
      if (from < 0 || to < 0 || from === to) return;
      var order = state.barOrder.slice();
      order.splice(from, 1);
      order.splice(to, 0, moving);
      applyLayoutOrder(order, moving, null);   // HTML5 DnD 期间焦点本不在行上，鼠标拖放不还焦点
    });
    panel.addEventListener("dragend", function () {
      zuDragKey = "";
      if (zuDragOverRow) { zuDragOverRow.classList.remove("zu-drag-over"); zuDragOverRow = null; }
      panel.querySelectorAll(".zu-drag-over").forEach(function (el) { el.classList.remove("zu-drag-over"); });
    });
    panel.addEventListener("click", function (e) {
      /* 原生复选框的勾选切换由浏览器完成且不走 click 委托；未启用（含恢复支持待解锁态）时整区拦截
       * click 委托动作，不放宽到 label，避免分区内其他包裹在 label 里的按钮绕过门控。 */
      if (((typeof supportsFeature === "function" && !supportsFeature("pluginUpdates")) ||
           (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates"))) && e.target.closest &&
          (e.target.closest("[data-update]") || e.target.closest('.zu-settings-section[data-sec="update"]'))) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota") && e.target.closest &&
          e.target.closest(".zu-src-preset,.zu-src-refresh,.zu-src-signin,.zu-src-keyurl,.zu-qd-grant")) return;
      if (e.target.closest && e.target.closest(".zu-cm-fetch")) {
        fetchCompactModelCatalog();
        return;
      }
      /* issue 982：供应商列表行的上下移动（键盘可达；重绘后焦点回到同一行） */
      var pinBtn = e.target.closest && e.target.closest("[data-zu-pin-move]");
      if (pinBtn && !pinBtn.disabled) {
        e.preventDefault();
        quotaPinMove(pinBtn.getAttribute("data-zu-pin-move"), Number(pinBtn.getAttribute("data-dir")) || 0, true);
        return;
      }
      if (((typeof supportsFeature === "function" && !supportsFeature("promptEnhance")) ||
           (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) && e.target.closest &&
          e.target.closest('[data-sec="enhance-provider"]')) return;
      if (typeof zuAccountHubClick === "function" && e.target && e.target.closest && e.target.closest(".zu-ah") && zuAccountHubClick(e)) return;   // 账号管家分区（09-account-hub-settings 分片）
      if (typeof zuRcSettingsClick === "function" && e.target && e.target.closest && e.target.closest(".zu-rc") && zuRcSettingsClick(e.target)) return;   // v500：资源中心设置分区
      if (typeof zuMktSettingsClick === "function" && e.target && e.target.closest && e.target.closest(".zu-mkt") && zuMktSettingsClick(e.target)) return;   // v635：行情设置分区
      var arcSave = e.target.closest && e.target.closest(".zu-arc-save");
      if (arcSave) { saveAutoResetPrefs(); return; }   // v613：自动核销卡参数保存（整包提交）
      if (e.target.closest && e.target.closest(".zu-arc-logbtn")) {
        var dlg2 = arcLogDlgEl();
        if (dlg2) { dlg2.hidden = false; syncArcLogDlg(); arcLogDlgEsc(dlg2, true); }
        return;
      }   // v613：唤起自动核销记录弹框
      if (e.target.closest && e.target.closest(".zu-arc-logdlg-close")) {
        var dlg3 = arcLogDlgEl();
        if (dlg3) dlg3.hidden = true;
        arcLogDlgEsc(null, false);
        return;
      }
      if (e.target.classList && e.target.classList.contains("zu-arc-logdlg")) { e.target.hidden = true; arcLogDlgEsc(null, false); return; }   // 点遮罩关闭
      var testButton = e.target.closest && e.target.closest(".zu-ep-test-run,.zu-ep-test-cancel");
      if (testButton) {
        if (testButton.classList.contains("zu-ep-test-run")) epTestStart();
        else if (testButton.classList.contains("zu-ep-test-cancel")) epTestStop(L("测试已取消。", "Test cancelled."));
        return;
      }
      var qdGrantBtn = e.target.closest && e.target.closest(".zu-qd-grant");
      if (qdGrantBtn) {
        if (qdGrantBtn.disabled || qdGrantBusy || !(state.quotaDetail && state.quotaDetail.supported === true)) return;
        qdGrantBusy = true;
        qdGrantBtn.disabled = true;
        qdGrantBtn.textContent = L("请在弹窗中确认…", "Confirm in dialog…");
        qdQdStatus(panel, "");
        try {
          if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.setSuspended === "function") zuSettingsCoord.setSuspended(settingsOwnerId, true);
          else panel.style.display = "none";
        } catch (eDisp) { }   // 临时让位：panel 与遮罩同藏，避免盖住宿主确认框
        pluginRequest("quota-detail-grant", {}, function (rGrant) {
          if (stale()) return;
          qdGrantBusy = false;
          try {
            if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.setSuspended === "function") zuSettingsCoord.setSuspended(settingsOwnerId, false);
            else panel.style.display = "";
          } catch (eDisp2) { }
          if (rGrant && rGrant.ok === true) {
            if (state.quotaDetail) state.quotaDetail.sessionsGranted = !!rGrant.granted;
            qdQdStatus(panel, rGrant.granted ? L("已授予会话跳转权限。", "Session jump permission granted.") : L("未授予权限（已取消）。", "Permission not granted (cancelled)."));
          } else {
            qdQdStatus(panel, L("无法弹出授权窗口，请前往 ZCode 设置 → 插件 → 权限手动开启。", "Could not open consent dialog; grant it in ZCode Settings → Plugins → Permissions."));
          }
          syncQuotaDetailPrefs(panel);
        });
        return;
      }
      var epCard = e.target.closest && e.target.closest(".zu-ep-host-card");
      if (epCard) {
        var hostSelect = panel.querySelector(".zu-ep-host"); hostSelect.value = epCard.dataset.id;
        hostSelect.dispatchEvent(new Event("change", { bubbles: true }));
        panel.querySelectorAll(".zu-ep-host-card").forEach(function (card) { card.setAttribute("aria-pressed", card === epCard ? "true" : "false"); var mark = card.querySelector(".zu-ep-host-check"); if (mark) mark.hidden = card !== epCard; });
        return;
      }
      if (e.target.classList && e.target.classList.contains("zu-ep-model")) { epModelMenuOpen(); return; }   // v704：焦点中再点击输入框，重开/重过滤候选列表
      var epAction = e.target.closest && e.target.closest(".zu-ep-save,.zu-ep-hosts,.zu-ep-models,.zu-ep-remove,.zu-ep-reload");
      if (epAction) {
        var epStatus = panel.querySelector(".zu-ep-status"), ep = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
        if (!ep || !ep.available || ep.unreadable) {
          epStatus.textContent = ep && ep.platformLimited
            ? L("当前平台暂不支持自定义增强供应商配置与历史落盘；增强历史仅本次运行内存可用。", "Custom enhancement provider settings and on-disk history are not supported on this platform; history stays in memory for this run only.")
            : L("增强配置不可用，请检查权限或重启 ZCode。", "Enhancement settings unavailable; check permissions or restart ZCode.");
          return;
        }
        if (epAction.classList.contains("zu-ep-reload")) {
          if (epDirty()) zuConfirm(L("重新载入配置", "Reload settings"), L("重新载入将丢弃当前未保存的修改，继续吗？", "Reloading will discard unsaved edits. Continue?"), L("继续", "Continue"), function () { epApplySaved(ep); });
          else epApplySaved(ep);
          return;
        }
        if (epAction.classList.contains("zu-ep-hosts")) { epLoadHosts(true); return; }
        if (epSaving || epConflict || ep.revision !== epSavedRevision) { epReconcile(ep); epStatus.textContent = L("配置已变化或正在保存，请等待或重新载入。", "Settings changed or a save is pending; wait or reload."); return; }
        var remove = epAction.classList.contains("zu-ep-remove"), save = epAction.classList.contains("zu-ep-save") || remove;
        var f = epForm(), keyField = panel.querySelector(".zu-ep-key"), key = keyField.value, revision = epSavedRevision, version = epEditVersion;
        if (!remove && f.mode === "custom" && f.source === "host" && !f.providerId) { epStatus.textContent = L("请先点击选择一个供应商，再拉取模型或保存。", "Select a provider card before fetching models or saving."); return; }
        if (!save) {   // 拉取模型走共享请求通道（自动/手动同款）
          var modelStatus = panel.querySelector(".zu-ep-model-status") || epStatus;
          modelStatus.textContent = L("正在获取模型…", "Fetching models…");
          var okReq = epRequestModels(f, key, function (result) {
            modelStatus.textContent = result && result.ok ? (result.models.length ? L("模型列表已获取；可输入或选择模型。", "Model list fetched; enter or select a model.") : L("模型列表为空，请手动输入模型 ID。", "No models returned; enter a model ID.")) : epModelsErrorText(result);
          });
          if (!okReq) modelStatus.textContent = L("增强配置暂不可用，请稍后重试。", "Enhancement settings are temporarily unavailable; retry.");
          return;
        }
        var proceed = function () {
        var opts = { revision: revision }, action = "enhance-provider-save";
        opts.changes = remove ? { keyAction: "clear" } : f.mode === "default" ? { mode: "default", allowDowngrade: !!f.allowDowngrade, saveHistory: !!f.saveHistory, keyAction: "keep" } : { mode: f.mode, source: f.source, providerId: f.providerId, baseUrl: f.baseUrl, protocol: f.protocol, model: f.model, allowDowngrade: !!f.allowDowngrade, saveHistory: !!f.saveHistory, keyAction: key ? "replace" : "keep" };
        if (!remove && key && f.source === "manual" && f.mode === "custom") opts.changes.apiKey = key;
        epAction.disabled = true; epAction.setAttribute && epAction.setAttribute("aria-busy", "true");
        epSaving = true;
        epStatus.textContent = L("正在保存配置…", "Saving settings…");
        var settled = false;
        var timer = setTimeout(function () { if (settled) return; epStatus.textContent = L("保存结果待确认，请勿重复提交。", "Save outcome pending; do not resubmit yet."); }, 15000);
        pluginRequest(action, opts, function (result) {
          if (settled) return; settled = true; clearTimeout(timer); epAction.disabled = false;
          epSaving = false;
          if (inactive()) return;
          epStatus = panel.querySelector(".zu-ep-status"); keyField = panel.querySelector(".zu-ep-key");
          if (result && result.ok && result.provider) {
            var latest = state.pluginUpdate && state.pluginUpdate.enhanceProvider;
            epSavedRevision = result.provider.revision;
            if (!latest || latest.revision <= result.provider.revision) {
              if (state.pluginUpdate) state.pluginUpdate.enhanceProvider = result.provider;
              latest = result.provider;
            }
            if (!remove && epEditVersion === version && keyField.value === key) { keyField.value = ""; epCleanVersion = version; }
            epSavedFormJson = JSON.stringify(epForm());   // v350.1 保存成功即以当前表单为新已保存基准：否则重开面板经 epSyncDirtyStatus 用旧基准比对，误报「配置未保存」
            epStatus.textContent = remove ? L("已移除保存的 Key；其他未保存修改仍保留。", "Saved key removed; other unsaved edits are retained.") : epEditVersion === version ? L("配置已保存", "Settings saved") : L("已保存先前的配置；当前修改未保存。", "Previous settings saved; current edits remain unsaved.");
            epRender(); epReconcile(latest); return;
          }
          epReconcile(state.pluginUpdate && state.pluginUpdate.enhanceProvider);
          var error = result && result.error || "";
          epStatus.textContent = error === "restart required" ? L("请完全重启 ZCode 后重试。", "Fully restart ZCode and retry.") : error === "settings changed" ? L("配置版本已变化，请重新载入后重试。", "Settings changed; reload and retry.") : error === "provider unavailable" ? L("供应商不可用，请重新选择并检查其配置。", "Provider unavailable; reselect it and check its settings.") : error === "unsupported platform" ? L("当前平台暂不支持该操作。", "Not supported on this platform.") : error === "cancelled" ? L("操作已取消，输入已保留。", "Cancelled; your edits were retained.") : L("保存失败，请检查配置后重试；输入已保留。", "Save failed; check settings and retry. Your edits were retained.");
        });
        };
        if (remove) {
          zuConfirm(L("移除 API Key", "Remove API key"), L("确定移除已保存的 API Key？", "Remove the saved API key?"), L("移除", "Remove"), proceed);
          return;
        }
        proceed();
      }

      var reset = e.target.closest && e.target.closest(".zu-layout-reset");
      if (reset) {
        state.barPriority = zuBarPriorityNormalize(null);
        persistBarPriority();
        applyLayoutOrder(ZU_BAR_KEYS.slice(), null, null);
        var newReset = panel.querySelector(".zu-layout-reset");
        if (newReset && newReset.focus) newReset.focus();   // 整卡替换后焦点跟到新按钮，键盘用户不被甩出
        return;
      }
      var shift = e.target.closest && e.target.closest("[data-zu-shift]");
      if (shift) {
        var row = shift.closest(".zu-layout-row"), key = row && row.dataset.zuLayoutKey;
        var from = state.barOrder.indexOf(key), to = from + Number(shift.dataset.zuShift);
        if (from >= 0 && to >= 0 && to < state.barOrder.length) {
          var next = state.barOrder.slice();
          next.splice(from, 1); next.splice(to, 0, key);
          applyLayoutOrder(next, key, '[data-zu-shift="' + shift.dataset.zuShift + '"]');
        }
        return;
      }
      /* v779 胶囊分界锚：添加 / 删除 / 移动（↑↓ 把锚移到相邻格，越端点即最前/最后）。
       * 改完 refreshLayoutEditor 重建伪行 + csRelayout 即时重排行内 order/分界线 */
      var capsVis = e.target.closest && e.target.closest("[data-zu-caps-vis]");
      if (capsVis) {
        var cvType = capsVis.getAttribute("data-zu-caps-vis");
        if (cvType) {
          setCsNativeHide(state.csNativeHide.indexOf(cvType) >= 0
            ? state.csNativeHide.filter(function (x) { return x !== cvType; })
            : state.csNativeHide.concat(cvType));
          refreshLayoutEditor(null, null);
        }
        return;
      }
      if (e.target.closest && e.target.closest("[data-zu-csdiv-add]")) {
        var csLast = state.barOrder[state.barOrder.length - 1];
        if (csLast && state.csDivs.indexOf(csLast) < 0 && state.csDivs.length < 4) {
          setCsDivs(state.csDivs.concat(csLast));
          refreshLayoutEditor(null, null);
        }
        return;
      }
      var csDel = e.target.closest && e.target.closest("[data-zu-csdiv-del]");
      if (csDel) {
        var csDelKey = csDel.getAttribute("data-zu-csdiv-del");
        if (state.csDivs.indexOf(csDelKey) >= 0) {
          setCsDivs(state.csDivs.filter(function (x) { return x !== csDelKey; }));
          refreshLayoutEditor(null, null);
        }
        return;
      }
      var csShiftBtn = e.target.closest && e.target.closest("[data-zu-cs-shift]");
      if (csShiftBtn) {
        var csKind = csShiftBtn.getAttribute("data-zu-cs-shift");
        var csDir = Number(csShiftBtn.getAttribute("data-zu-cs-dir")) || 0;
        var ord = state.barOrder;
        if (csKind === "native") {
          var np = state.csNativeAfter === "__start__" ? -1 : state.csNativeAfter === "__end__" ? ord.length : ord.indexOf(state.csNativeAfter);
          var nn = Math.max(-1, Math.min(ord.length, np + csDir));
          setCsNativeAfter(nn < 0 ? "__start__" : nn >= ord.length ? "__end__" : ord[nn]);
          refreshLayoutEditor(null, null);
        } else {
          var dKey = csShiftBtn.getAttribute("data-zu-cs-key");
          var dp = ord.indexOf(dKey), dn = Math.max(0, Math.min(ord.length - 1, dp + csDir));
          var dNext = ord[dn];
          if (dNext && dNext !== dKey && state.csDivs.indexOf(dNext) < 0) {
            setCsDivs(state.csDivs.map(function (x) { return x === dKey ? dNext : x; }));
            refreshLayoutEditor(null, null);
          }
        }
        return;
      }
      if (typeof zuRotatorPanelClick === "function" && zuRotatorPanelClick(e, panel)) return;
      if (typeof zuPetLibPanelClick === "function" && zuPetLibPanelClick(e, panel)) return;   // v554：「我的宠物」卡与控件（05-pet-library-ui）
      var navItem = e.target.closest && e.target.closest(".zu-navitem");
      if (navItem && navItem.getAttribute("data-sec") === "update" && typeof supportsFeature === "function" && !supportsFeature("pluginUpdates")) return;
      if (navItem && navItem.getAttribute("data-sec") === "update") ackUpdateDots();   // v172：含已停留时再点
      if (navItem && !navItem.hasAttribute("aria-current")) {
        activateSettingsSec(navItem.dataset.sec);
        return;
      }
      if (e.target.closest && e.target.closest(".zu-settings-close")) {
        closeSettings(true);
        return;
      }
      if (e.target.closest && e.target.closest(".zu-mascot-guide")) {
        var guideUrl = state.lang === "en"
          ? "https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/README.en.md#how-do-i-interact-with-the-pets"
          : "https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/README.md#怎么和宠物互动";
        var zg = window.zcode;
        if (zg && typeof zg.openExternal === "function") zg.openExternal(guideUrl);
        else window.open(guideUrl, "_blank", "noopener");
        return;
      }
      var rosterCard = e.target.closest && e.target.closest(".zu-mascot-card");
      if (rosterCard) {
        var rk = rosterCard.getAttribute("data-roster");
        if (!state.mascotRoster) state.mascotRoster = { c: 1, k: 1, d: 1, w: 1, m: 1 };
        if (rk) state.mascotRoster[rk] = state.mascotRoster[rk] ? 0 : 1;
        /* v554：可见 actor 上限按「原生 + 已启用的第三方宠物」合计——超限撤回本次
         * 启用并在「我的宠物」卡提示，不静默让其它宠物休息。旧调用链（无宠物库分片的 VM 夹具）没有这两个函数，照旧放行。 */
        var capRes = typeof zuMascotCapCheck === "function" ? zuMascotCapCheck() : null;
        if (capRes && !capRes.ok) {
          if (rk) state.mascotRoster[rk] = state.mascotRoster[rk] ? 0 : 1;
          if (typeof zuPetLibNotice === "function") { try { zuPetLibNotice(capRes.msg || ""); } catch (e2) { } }
          syncPanel();
          return;
        }
        var mr1 = state.mascotRoster;
        state.mascotEnabled = (typeof zuMascotMasterOf === "function" ? zuMascotMasterOf() :
          (mr1.c || mr1.k || mr1.d || mr1.w || mr1.m || mr1.g)) ? 1 : 0;   // v554：master = 原生阵容任一在场 || 第三方宠物任一启用
        state.mascotMode = !state.mascotEnabled ? "off" : (mr1.g && mr1.c && mr1.k && mr1.d && mr1.w && mr1.m) ? "five_crabs" : mr1.g ? "custom" : (mr1.c && mr1.k && mr1.d && mr1.w && mr1.m) ? "quad_crabs" : (mr1.c && mr1.k && mr1.d && mr1.w && !mr1.m) ? "quad" : (mr1.c && mr1.k && !mr1.d && !mr1.w && !mr1.m) ? "duo" : "custom";
        persist();
        if (typeof zuMascotSyncEnabled === "function") zuMascotSyncEnabled();
        if (state.mascotEnabled && typeof wantedEl !== "undefined" && wantedEl && typeof zuMascotNotify === "function") zuMascotNotify(wantedEl);
        /* v574：预览只在活动 Tab——管理 Tab 内改阵容只重挂预览舞台当且仅当预览 Tab 活跃（05-pet-center-ui） */
        if (typeof zuMascotMountPreview === "function" && (!(typeof zuPetCenter !== "undefined" && zuPetCenter) || zuPetCenter.getTab() === "preview")) zuMascotMountPreview(panel.querySelector(".zu-mascot-preview-stage"));
        syncPanel();
        return;
      }
      var mPresetBtn = e.target.closest && e.target.closest(".zu-mascot-preset-btn");
      if (mPresetBtn) {
        var mp = mPresetBtn.getAttribute("data-mpreset") || "quad_crabs";
        var prevRoster = state.mascotRoster;
        var nextRoster = mp === "duo" ? { c: 1, k: 1, d: 0, w: 0, m: 0 }
          : mp === "quad" ? { c: 1, k: 1, d: 1, w: 1, m: 0 }
            : mp === "off" ? { c: 0, k: 0, d: 0, w: 0, m: 0 }
              : { c: 1, k: 1, d: 1, w: 1, m: 1 };
        if (mp === "five_crabs") nextRoster.g = 1;
        state.mascotRoster = nextRoster;
        if (mp !== "off" && typeof zuMascotCapCheck === "function") {
          var capP = zuMascotCapCheck();
          if (capP && !capP.ok) {
            state.mascotRoster = prevRoster;
            if (typeof zuPetLibNotice === "function") { try { zuPetLibNotice(capP.msg); } catch (eC) { } }
            syncPanel();
            return;
          }
        }
        state.mascotMode = mp;
        /* v554：「全员休息」同时清掉第三方宠物的启用选择（主进程配置 CAS 写入，回执后 master 重算；失败会在
         * 「我的宠物」卡提示且不提前关掉仍在场的第三方宠）。其它旧预设只改原生阵容，不动第三方宠物。 */
        var restSent = false;
        if (mp === "off" && typeof zuPetLibRestAll === "function") { try { restSent = !!zuPetLibRestAll(); } catch (e2) { } }
        state.mascotEnabled = mp === "off" ? (restSent && typeof zuMascotMasterOf === "function" && zuMascotMasterOf() ? 1 : 0) : 1;
        persist();
        if (typeof zuMascotSyncEnabled === "function") zuMascotSyncEnabled();
        if (state.mascotEnabled && typeof wantedEl !== "undefined" && wantedEl && typeof zuMascotNotify === "function") zuMascotNotify(wantedEl);
        if (typeof zuMascotMountPreview === "function" && (!(typeof zuPetCenter !== "undefined" && zuPetCenter) || zuPetCenter.getTab() === "preview")) zuMascotMountPreview(panel.querySelector(".zu-mascot-preview-stage"));
        syncPanel();
        return;
      }
      var poseBtn = e.target.closest && e.target.closest(".zu-mascot-pose-btn");
      if (poseBtn) {
        var nextPose = poseBtn.getAttribute("data-pose") || "idle";
        panel.querySelectorAll(".zu-mascot-pose-btn").forEach(function (b) {
          b.setAttribute("aria-pressed", b === poseBtn ? "true" : "false");
        });
        if (typeof zuMascotMountPreview === "function") zuMascotMountPreview(panel.querySelector(".zu-mascot-preview-stage"), nextPose);
        return;
      }
      var presetBtn = e.target.closest && e.target.closest(".zu-src-preset");
      if (presetBtn) {
        if (presetBtn.dataset.src && presetBtn.dataset.base) pluginRequest("quota-src-key", { id: presetBtn.dataset.src, field: "baseUrl", value: presetBtn.dataset.base }, function (result) {
          if (!inactive()) showSourceFeedback(presetBtn.dataset.src, !result.ok, false);
        });
        return;
      }
      var srcBtn = e.target.closest && e.target.closest(".zu-src-refresh");
      if (srcBtn && !srcBtn.disabled) {
        pluginRequest("quota-src-refresh", { id: srcBtn.dataset.src });
        return;
      }
      var zuCredit = e.target.closest && e.target.closest("[data-zu-credit]");
      if (zuCredit) {
        e.preventDefault();
        var creditUrl = zuCredit.getAttribute("data-href") || "";
        if (/^https:\/\//.test(creditUrl) && creditUrl.length <= 600) {   // 与 .zu-notes-lnk 同款双重校验
          var zv = window.zcode;
          if (zv && typeof zv.openExternal === "function") zv.openExternal(creditUrl);
          else window.open(creditUrl, "_blank", "noopener");
        }
        return;
      }
      if (e.target.closest && e.target.closest(".zu-settings-contact")) {
        openContactSupportModal();
        return;
      }
      /* v685 鸣谢与支持（specs/supporters.md）：委托只开名单弹窗，零直接请求（能力帧在弹窗内部判定） */
      if (e.target.closest && e.target.closest(".zu-settings-supporters")) {
        openSupportersModal();
        return;
      }
      if (e.target.closest && e.target.closest(".zu-settings-feedback")) {
        /* 优先走客户端 zcode 桥（IPC → 主进程 shell.openExternal，系统默认浏览器）；
           window.open 会被客户端内置浏览器接管，仅作无桥环境兜底 */
        var issuesUrl = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues";
        openHelpUrl(issuesUrl);
        return;
      }
      /* T017（specs/community.md §3.1）：「社区讨论」统一入口——先关面板（不还焦点）再经
       * nativeContext 请求打开独立社区视图；不支持时只提示＋用户主动访问原帖，不自动外跳。 */
      if (e.target.closest && e.target.closest(".zu-settings-community")) {
        e.preventDefault();
        openCommunity(e);
        return;
      }
      /* ---------- v202 更新日志卡片交互 ---------- */
      /* T073（specs/community.md §5）：更新日志里的本仓编号入口——点击经社区打开链打开页面并定位到
       * 该帖（openCommunity({issue})，合并窗与回执语义与普通入口同规）；门控不支持／主进程不认字段时
       * 由回执链明确提示并提供该帖「访问原帖」选项，不自动外跳。data-issue/data-href 渲染侧已过滤，
       * 这里双校验后才携带。 */
      var notesTopicBtn = e.target.closest && e.target.closest(".zu-notes-topic");
      if (notesTopicBtn) {
        e.preventDefault();
        var topicIssue = Number(notesTopicBtn.getAttribute("data-issue"));
        var topicHref = notesTopicBtn.getAttribute("data-href") || "";
        if (Number.isSafeInteger(topicIssue) && topicIssue >= 1 && topicIssue <= ZU_NOTES_ISSUE_MAX &&
            /^https:\/\//.test(topicHref) && topicHref.length <= 600) {
          openCommunity({ issue: topicIssue });
        }
        return;
      }
      var notesLnk = e.target.closest && e.target.closest(".zu-notes-lnk");
      if (notesLnk) {
        var notesUrl = notesLnk.getAttribute("data-href") || "";
        if (/^https:\/\//.test(notesUrl) && notesUrl.length <= 600) {   // 双重校验：渲染时已过滤，点击再验一次
          openHelpUrl(notesUrl);
        }
        return;
      }
      var notesHistBtn = e.target.closest && e.target.closest(".zu-notes-history-btn");
      if (notesHistBtn) {
        var notesHistPanel = panel.querySelector(".zu-notes-history");
        if (notesHistPanel) {
          notesHistPanel.hidden = !notesHistPanel.hidden;
          notesHistorySig = "";
          if (!notesHistPanel.hidden && (notesHistoryState === "" ||
              (notesHistoryState === "done" && notesHistoryError && !notesHistory))) requestNotesList(false);   // 首次展开或上次失败：重新拉取
          renderNotesHistory();
        }
        return;
      }
      var notesHistItem = e.target.closest && e.target.closest(".zu-notes-hist-item");
      if (notesHistItem && notesHistItem.getAttribute("data-version")) {
        notesSel = { version: notesHistItem.getAttribute("data-version"), explicit: true };   // 粘性：轮询不切回
        renderNotesHistory();
        syncNotes();
        return;
      }
      var notesRetryBtn = e.target.closest && e.target.closest(".zu-notes-retry");
      if (notesRetryBtn && !notesRetryBtn.hidden) {
        var retryTarget = notesPickTarget(state.pluginUpdate).target;
        if (retryTarget && retryTarget.version) requestNotes(retryTarget.version, true);
        return;
      }
      var notesHistRetryBtn = e.target.closest && e.target.closest(".zu-notes-hist-retry");
      if (notesHistRetryBtn) {
        requestNotesList(true);   // force：绕过缓存重拉历史列表
        return;
      }
      var notesToggleBtn = e.target.closest && e.target.closest(".zu-notes-toggle");
      if (notesToggleBtn && !notesToggleBtn.hidden) {
        notesExpanded = !notesExpanded;
        syncNotes();
        return;
      }
      var notesLinkBtn = e.target.closest && e.target.closest(".zu-notes-link");
      if (notesLinkBtn && !notesLinkBtn.hidden) {
        var notesPageUrl = notesLinkBtn.getAttribute("data-href") || "";
        if (/^https:\/\//.test(notesPageUrl) && notesPageUrl.length <= 600) {
          openHelpUrl(notesPageUrl);
        }
        return;
      }
      var notesBackBtn = e.target.closest && e.target.closest(".zu-notes-back");
      if (notesBackBtn) {
        notesSel = { version: "", explicit: false };   // 回到默认目标（安装状态已变化时也由此收敛）
        syncNotes();
        return;
      }
      var button = e.target.closest && e.target.closest("[data-update]");
      if (button && !button.disabled) {
        if (button.dataset.update !== "relaunch") { pluginRequest(button.dataset.update); return; }
        var pu = state.pluginUpdate;
        if (pu && pu.relaunchSupported !== true) {   // v180 issue #158：防能力标记首推前的渲染窗口——主进程无 relaunch 能力时不发指令，直接给手动指引
          eachRelaunch(button, function (b) {
            b.dataset.armed = "0";
            if (!pu.restartRequired) b.classList.remove("zu-rr-armed");   // 待重启高亮仍由 syncUpdate 按 restartRequired 校正
            b.textContent = L("重启 ZCode", "Restart ZCode");
          });
          var puEl = panel.querySelector(".zu-update-status");
          if (puEl) puEl.textContent = L("「重启 ZCode」需要新版主进程支持：当前主进程是旧版本，请完全退出 ZCode 后重新打开。", "Restarting ZCode needs a newer main process: the running main process is outdated — quit ZCode completely and reopen it.");
          return;
        }
        /* v172 重启会关闭所有窗口：二次确认（首次变确认文案，5s 未再点还原）再发 relaunch 动作。
         * v244 退出等待期可达数十秒（宿主 app.quit 优雅退出链要关窗并逐个终止会话/扩展子进程）：
         * 发出即进入「正在重启…」禁用态并写预期文案，不再「发出即恢复」伪装无反应；
         * 4s 无回执 / ok:false 失败 / 90s 仍存活三路全部还原按钮。
         * v379：底栏与更新区两枚按钮同步全部状态（confirm/armed/sent/文案/禁用）。 */
        if (button.dataset.armed === "1") {
          if (relaunchConfirmTimer) { clearTimeout(relaunchConfirmTimer); relaunchConfirmTimer = 0; }   // v379：发送即取消 5s 确认还原，防旧定时器误清新按钮
          var mySeq = ++relaunchSeq;   // v379：本次发送代际——下方 4s/回执/90s 回调只认自己这一代，过期回调直接丢弃
          eachRelaunch(button, function (b) {
            b.dataset.armed = "0";
            if (!(state.pluginUpdate && state.pluginUpdate.restartRequired)) b.classList.remove("zu-rr-armed");
            b.dataset.sent = "1";   // syncUpdate 状态推送重建状态行时据此保持禁用与提示
            b.disabled = true;
            b.textContent = L("正在重启…", "Restarting…");
          });
          var stEl = panel.querySelector(".zu-update-status");
          if (stEl) stEl.textContent = L("已发出重启请求：ZCode 正在退出全部窗口并自动重新打开；等待会话与扩展子进程退出通常需要几秒到几十秒，请稍候。", "Restart request sent: ZCode is closing all windows and will reopen automatically; waiting for session and extension child processes to exit can take a few seconds to tens of seconds.");
          if (relaunchAckTimer) clearTimeout(relaunchAckTimer);
          relaunchAckTimer = setTimeout(function () {
            relaunchAckTimer = 0;
            if (relaunchSeq !== mySeq) return;   // v379：过期回执超时（已被新一次发送取代）不得还原状态
            /* v177：旧 pollPluginRequests 白名单外动作 splice 后静默丢弃（无 ok:false 回执）——
             * 超时明确告知手动完全退出；v244 起同时还原「正在重启」态。 */
            eachRelaunch(button, function (b) {
              b.dataset.sent = "";
              b.disabled = false;
              b.textContent = L("重启 ZCode", "Restart ZCode");
            });
            var stEl = panel.querySelector(".zu-update-status");
            if (stEl) stEl.textContent = L("未收到重启回执：ZCode 主进程可能是旧版，请手动完全退出并重新打开。", "No receipt for the restart request; the ZCode main process may be outdated — quit ZCode completely and reopen it manually.");
          }, 4000);
          pluginRequest("relaunch", undefined, function (result) {
            if (relaunchSeq !== mySeq) return;   // v379：迟到回执属于旧代际（面板重建/新一轮重启），整段丢弃
            if (relaunchAckTimer) { clearTimeout(relaunchAckTimer); relaunchAckTimer = 0; }
            if (result && result.ok === false) {
              eachRelaunch(button, function (b) {
                b.dataset.sent = "";
                b.disabled = false;
                b.textContent = L("重启 ZCode", "Restart ZCode");
              });
              var stEl = panel.querySelector(".zu-update-status");
              if (stEl) stEl.textContent = /^unknown action:/.test(String(result.error || ""))
                ? L("重启请求未被识别：ZCode 主进程是旧版本，请完全退出 ZCode 后重新打开。", "The restart request was not recognized: the ZCode main process is outdated — quit ZCode completely and reopen it.")
                : L("重启请求失败：", "Restart failed: ") + (result.error || "");
            } else if (result && result.ok && eachRelaunchSends(button)) {
              /* v244：ok 后保持「正在重启」态（状态文案发送时已写，回执不改写）；挂 90s 仍存活
               * 兜底——quit 被会话/扩展阻止时按钮不能永久卡死（4s 超时已还原则跳过）。
               * 正常路径渲染进程随窗口退出先于本定时器消亡，回调不再执行。 */
              if (relaunchAliveTimer) clearTimeout(relaunchAliveTimer);
              relaunchAliveTimer = setTimeout(function () {
                relaunchAliveTimer = 0;
                if (relaunchSeq !== mySeq) return;   // v379：过期 alive 兜底不得误清新一轮重启状态
                eachRelaunch(button, function (b) {
                  b.dataset.sent = "";
                  b.disabled = false;
                  b.textContent = L("重启 ZCode", "Restart ZCode");
                });
                var stEl = panel.querySelector(".zu-update-status");
                if (stEl) stEl.textContent = L("ZCode 仍未退出（可能被会话或扩展子进程阻止）：可再次点击重启，或手动完全退出后重新打开。", "ZCode has not exited (it may be blocked by a session or extension child process): click restart again, or quit ZCode completely and reopen it.");
              }, 90000);
            }
          });
        } else {
          eachRelaunch(button, function (b) {
            b.dataset.armed = "1";
            b.classList.add("zu-rr-armed");
            b.textContent = L("再次点击确认重启", "Click again to confirm restart");
          });
          if (relaunchConfirmTimer) clearTimeout(relaunchConfirmTimer);
          relaunchConfirmTimer = setTimeout(function () {
            relaunchConfirmTimer = 0;
            eachRelaunch(button, function (b) {
              if (b.dataset.armed === "1") {
                b.dataset.armed = "0";
                if (!(state.pluginUpdate && state.pluginUpdate.restartRequired)) b.classList.remove("zu-rr-armed");
                b.textContent = L("重启 ZCode", "Restart ZCode");
              }
            });
          }, 5000);
        }
        return;
      }
      var keyBtn = e.target.closest && e.target.closest(".zu-src-keyurl");
      if (keyBtn) {
        /* 获取 Key：走客户端 openExternal 桥（系统默认浏览器），无桥环境 window.open 兜底 */
        var ku = keyBtn.getAttribute("data-url") || "";
        if (ku) {
          var zk = window.zcode;
          if (zk && typeof zk.openExternal === "function") zk.openExternal(ku);
          else window.open(ku, "_blank", "noopener");
        }
        return;
      }
      var signinBtn = e.target.closest && e.target.closest(".zu-src-signin");
      if (signinBtn) { onQianwenSigninClick(); return; }   // issue #399：千问设备码登录（不传节点：轮询按代际存活，见 onQianwenSigninClick）
    });
    gear.addEventListener("click", function (e) {
      e.stopPropagation();
      openSettings({ toggle: true, focusOrigin: document.activeElement });
    });
    /* v566 统一设置打开入口：全部 8 处入口收编于此，
     * 负责 document 级单活切换、先 .open 后 syncPanel 与失败全量回滚、桌面模态遮罩与
     * 焦点初始化，以及移动模式非模态兼容。 */
    function openSettings(opts) {
      if (inactive()) return false;
      if (typeof zuCommunityHintDispose === "function") zuCommunityHintDispose();   /* T017：重开面板即收走上一条社区打开提示（陈旧错误不滞留） */
      opts = opts && typeof opts === "object" ? opts : {};
      var alreadyOpen = panel.classList.contains("open");
      if (opts.toggle && alreadyOpen) { closeSettings(true); return false; }
      if (alreadyOpen) {
        if (opts.section) {
          activateSettingsSec(opts.section);
          var navCur = panel.querySelector('.zu-navitem[data-sec="' + opts.section + '"]');
          if (navCur && navCur.focus) navCur.focus();
        }
        syncSettingsViewport();
        return true;
      }
      previousPanelFocus = opts.focusOrigin !== undefined ? opts.focusOrigin : document.activeElement;
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.beginOpen === "function") {
        zuSettingsCoord.beginOpen(settingsOwnerId);
      }
      if (typeof srcOrderReset === "function") srcOrderReset();   /* 套餐额度行序：开面板按当下状态重排（展示期间冻结，见 syncQuotaSources） */
      if (typeof zuThemeNavAtBuild !== "undefined" && zuThemeNavAtBuild !== zuSectionVisible("theme")) buildPanel();
      if (!panel.parentNode && !panel.parentElement) document.body.appendChild(panel);   /* 关闭态面板不在文档：打开瞬间挂回 body，高度锁定等几何读数都在挂回之后 */
      panel.classList.add("open");   /* 先置打开态再 syncPanel：预览引擎认领 panelEl 以 .open 为前提（顺序错配=首开预览空白） */
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // v356：设置页开着即订阅采样（预览用真实数据；签名不变零开销；typeof 守卫兼容切片沙箱）
      /* PC4 Beta 四区 hub：关闭再开保留 UI session 的 Tab 与滚动位置，不再强制回管理页（X12） */
      try { syncPanel(); } catch (eOpenSync) { closeSettings(false); throw eOpenSync; }   /* syncPanel 抛错走完整幂等清理，不残留半开面板或遮罩 */
      /* 显式指定 section 时直达目标分区（不误 ack 待重启红点）；普通打开保留待重启红点自动落 update */
      if (opts.section) {
        activateSettingsSec(opts.section);
      } else if (activeSettingsSec() === "update") ackUpdateDots();
      else if (updDotOn()) activateSettingsSec("update");
      else if (activeSettingsSec() === "accountHub" && typeof zuAccountHubSecActive === "function") zuAccountHubSecActive();
      if (activeSettingsSec() === "theme") zuThemeCenterStart();
      /* PC4 Beta 四区 hub：直达 mascot 分区保留 UI session 的 Tab，预览不自动启动 */
      var isModal = !(typeof mobileMode !== "undefined" && mobileMode);
      panel.setAttribute("aria-modal", isModal ? "true" : "false");
      gear.setAttribute("aria-expanded", "true");
      clearSettingsLegacyInline();
      if (typeof zuSettingsCoord === "object" && zuSettingsCoord && typeof zuSettingsCoord.activate === "function") {
        zuSettingsCoord.activate({
          ownerId: settingsOwnerId,
          gen: typeof MY_GEN !== "undefined" ? MY_GEN : 0,
          panel: panel,
          gear: gear,
          isModal: isModal,
          isLight: !themeDark,
          close: closeSettings,
          syncViewport: syncSettingsViewport,
          syncScroll: syncSettingsScroll,
          isSuspended: function () { return !!qdGrantBusy; }
        });
      }
      syncSettingsViewport();
      subPopClose(false, "gear-open");   // 与子代理统一浮层互斥（v49→v217）
      hideTip(true, "gear-open");   // 移向齿轮的路上可能触发过条目 tooltip，开面板时一并收掉
      if (typeof hideUpdNoteTip === "function") hideUpdNoteTip();   // v413：悬停日志卡与面板互斥
      var activeNav = panel.querySelector('.zu-navitem[aria-current="page"]');
      var closeBtn = panel.querySelector(".zu-settings-close");
      if (activeNav && activeNav.focus) activeNav.focus();   // v671：恢复基线语义（768 号 PR 重写时误删，键盘开 ⚙ 焦点留在面板外、面板内 Esc 失效；670 号批未覆盖）
      else if (closeBtn && closeBtn.focus) closeBtn.focus();
      if (typeof syncPerfDiagRow === "function") syncPerfDiagRow();
      return true;
    }
    var __perfDiagOwner = "pd" + Math.floor(Math.random() * 1e9);   /* v670：本实例的体检属主令牌（dispose 只取消自己武装的采样） */
    function syncPerfDiagRow() {   /* v670：设置面板「性能体检」行——武装/复制/状态显示 */
      if (typeof __perfDiag === "undefined" || !__perfDiag || !panel.querySelector) return;
      try {
        var pdRow = panel.querySelector("[data-zu-perf-diag]");
        var pdStat = pdRow && pdRow.querySelector ? pdRow.querySelector("[data-zu-perf-stat]") : null;
        if (!pdRow) {
          var hostCard = panel.querySelector('section[data-sec="general"] .zu-settings-card') || panel;
          pdRow = document.createElement("div");
          pdRow.setAttribute("data-zu-perf-diag", "1");
          pdRow.className = "zu-update-actions";
          pdRow.style.cssText = "display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:8px 0 2px;";
          var pdArmBtn = document.createElement("button");
          pdArmBtn.type = "button";
          pdArmBtn.textContent = L("武装 10s 性能体检", "Arm 10s perf checkup");
          var pdCopyBtn = document.createElement("button");
          pdCopyBtn.type = "button";
          pdCopyBtn.textContent = L("复制体检摘要", "Copy perf summary");
          pdStat = document.createElement("span");
          pdStat.setAttribute("data-zu-perf-stat", "1");
          pdStat.className = "pnote";
          pdStat.style.margin = "0";
          pdArmBtn.addEventListener("click", function () {
            __perfDiag.arm(__perfDiagOwner);   /* v670：记属主令牌 */
            pdStat.textContent = L("已武装：关闭设置切回对话自动采样 10s", "Armed: close settings to sample 10s");
          });
          pdCopyBtn.addEventListener("click", function () {   /* v670：copySummary 对异步 writeText 回 Promise，两头都接、拒绝如实报未复制 */
            var pdDone = function (v) { pdStat.textContent = v ? L("已复制脱敏摘要", "Summary copied") : L("尚无体检数据", "No result yet"); };
            var pdRv = __perfDiag.copySummary();
            if (pdRv && typeof pdRv.then === "function") pdRv.then(pdDone, function () { pdDone(false); });
            else pdDone(pdRv);
          });
          pdRow.appendChild(pdArmBtn);
          pdRow.appendChild(pdCopyBtn);
          pdRow.appendChild(pdStat);
          hostCard.appendChild(pdRow);
        }
        if (pdStat && __perfDiag.getState) {
          var st = __perfDiag.getState();
          var res = __perfDiag.getResult ? __perfDiag.getResult() : null;
          if (st.running) pdStat.textContent = L("正在后台采样 10s…", "Sampling 10s in background…");
          else if (st.armed) pdStat.textContent = L("已武装：关闭设置切回对话自动采样 10s", "Armed: close settings to sample 10s");
          else if (res) pdStat.textContent = L("最近体检：", "Last checkup: ") + (res.verdict === "nodata" ? L("无数据（窗口无帧）", "no data (no frames)") : res.verdict) + " (P95 " + res.p95Ms + "ms)";   /* v670：无帧样本如实显示 */
        }
      } catch (ePd) { }
    }
    gear.__zuOpenSettings = openSettings;   /* v566：供外层分片（如 05-resmon-tooltip）走统一入口直达分区，不误 ack 待重启红点 */
    /* v413：待重启红点时悬停/聚焦 ⚙ 弹更新日志卡（壳与收放是 01 分片文档级单例）。
     * 绑定放在 click 注册之后——大量 VM 切片以「gear.addEventListener("click"」收尾，
     * 放前面会被一并切进无 gear 桩的沙箱求值而 ReferenceError。 */
    gear.addEventListener("mouseenter", onGearUpdEnter);
    gear.addEventListener("focus", onGearUpdEnter);
    gear.addEventListener("mouseleave", onGearUpdLeave);
    gear.addEventListener("blur", onGearUpdLeave);
    gear.addEventListener("keydown", function (e) { if (e.key === "Escape" && typeof hideUpdNoteTip === "function") hideUpdNoteTip(); });
    /* v704 增强模型候选下拉事件（菜单实现在 epModelsErrorText 上方 v704 注记处）：focusin/点击
     * 弹出、keydown 导航、候选 pointerdown 选中（preventDefault 防焦点转移，Windows Chromium 的
     * button mousedown 夺焦会让 click 前的 blur 先关菜单，preventDefault 后两平台同稳）、focusout
     * 关闭；外点关闭随 open 挂/摘（epModelMenuOutsideOff）。 */
    panel.addEventListener("focusin", function (e) { if (e.target && e.target.classList && e.target.classList.contains("zu-ep-model")) epModelMenuOpen(); });
    panel.addEventListener("keydown", function (e) { epModelMenuKey(e); });
    panel.addEventListener("pointerdown", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var item = t.closest(".zu-ep-model-item");
      if (!item) return;
      e.preventDefault();
      epModelMenuPick(item.dataset && item.dataset.value || item.getAttribute && item.getAttribute("data-value") || "");
    });
    panel.addEventListener("focusout", function (e) { if (e.target && e.target.classList && e.target.classList.contains("zu-ep-model")) epModelMenuClose(); });
    panel.addEventListener("input", function (e) {
      var field = e.target;
      if (((typeof supportsFeature === "function" && !supportsFeature("promptEnhance")) ||
           (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance"))) &&
          field.closest && field.closest('[data-sec="enhance-provider"]')) return;
      if (field.classList && field.classList.contains("zu-src-field")) field.__zuEditVersion = (field.__zuEditVersion || 0) + 1;
      if (field.classList && field.classList.contains("zu-ep-test-draft")) {
        epTest.draft = field.value;
        if (epTest.id) epTestStop(L("草稿已变化，请重新测试。", "Draft changed; test again."));
        else if (epTest.result && epTest.draft !== epTest.testedDraft) { epTest.status = L("上次测试结果", "Previous test result"); epTestRender(); }
        return;
      }
      if (field.closest && field.closest(".zu-ep")) {
        if (!field.classList.contains("zu-ep-search")) {
          if (epTest.id) epTestStop(L("配置已变化，请重新测试。", "Settings changed; test again."));
          else if (epTest.result) { epTest.status = L("上次测试结果（配置已变化）", "Previous test result (settings changed)"); epTestRender(); }
        }
        if (field.classList.contains("zu-ep-search")) {
          var q = field.value.toLowerCase(); panel.querySelectorAll(".zu-ep-host-card").forEach(function (card) { card.hidden = card.textContent.toLowerCase().indexOf(q) < 0; });
        } else {
          epEditVersion++; epSyncDirtyStatus(); epRender();
          if (field.classList.contains("zu-ep-model")) {   // v704：选中回声消费 supp 抑制一次重开；正常输入照常弹出/过滤
            if (epModelMenu.supp) epModelMenu.supp = false;
            else epModelMenuOpen();
          }
        }
      }
    });
    panel.addEventListener("change", function (e) {
      if (typeof zuAccountHubChange === "function" && e.target && e.target.closest && e.target.closest(".zu-ah") && zuAccountHubChange(e.target)) return;   // 账号管家分区（09-account-hub-settings 分片）
      if (typeof zuRcSettingsChange === "function" && e.target && e.target.closest && e.target.closest(".zu-rc") && zuRcSettingsChange(e.target)) return;   // v500：资源中心设置分区
      if (typeof zuMktSettingsChange === "function" && e.target && e.target.closest && e.target.closest(".zu-mkt") && zuMktSettingsChange(e.target)) return;   // v635：行情设置分区
      var t2 = e.target;
      if (typeof supportsFeature === "function" && !supportsFeature("nativeContext") && t2.classList &&
          (t2.classList.contains("zu-ctx-enh") || t2.classList.contains("zu-ctx-bkd"))) return;
      if (typeof supportsFeature === "function" && !supportsFeature("compactAction") && t2.classList && t2.classList.contains("zu-cpt-btn")) return;
      if (typeof supportsFeature === "function" && !supportsFeature("promptEnhance") && t2.closest && t2.closest('[data-sec="enhance-provider"]')) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("promptEnhance") && t2.closest && t2.closest('[data-sec="enhance-provider"]') &&
          !(t2.classList && t2.classList.contains("zu-enhance-toggle"))) return;
      if (typeof supportsFeature === "function" && !supportsFeature("planQuota") && t2.classList &&
          (t2.classList.contains("zu-src-enable") || t2.classList.contains("zu-src-field") ||
           t2.classList.contains("zu-quota-enable") || t2.classList.contains("zu-quota-remain") ||
           t2.classList.contains("zu-quota-select") || t2.classList.contains("zu-qd-pref") || t2.classList.contains("zu-pin-check") ||
           t2.classList.contains("zu-layout-quota") ||
           t2.classList.contains("zu-qd-selcfg") || t2.classList.contains("zu-qd-grant") ||
           t2.classList.contains("zu-rst-enable") || t2.classList.contains("zu-rst-cdh"))) return;
      if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("planQuota") && t2.classList &&
          (t2.classList.contains("zu-src-enable") || t2.classList.contains("zu-src-field") ||
           t2.classList.contains("zu-quota-remain") || t2.classList.contains("zu-quota-select") || t2.classList.contains("zu-pin-check") ||
           t2.classList.contains("zu-rst-cdh") || t2.classList.contains("zu-layout-quota"))) return;
      if (t2.classList && t2.classList.contains("zu-ep-test-draft")) return;
      /* v521 会话上下文卡：控件变更即时保存（pending → 确认/回滚，主开关同款） */
      if (t2.classList && t2.classList.contains("zu-cm-model")) { onCompactModelChanged(); return; }
      if (t2.classList && t2.classList.contains("zu-cm-level")) { onCompactLevelChanged(); return; }
      if (t2.classList && t2.classList.contains("zu-ec-toggle")) { ecToggleChanged(t2); return; }
      if (t2.classList && (t2.classList.contains("zu-ec-turns") || t2.classList.contains("zu-ec-chars") || t2.classList.contains("zu-ec-fallback"))) { ecValueChanged(); return; }
      if (t2.closest && t2.closest(".zu-ep")) {
        if (t2.classList.contains("zu-ep-source")) {
          panel.querySelector(".zu-ep-mode").value = t2.value === "default" ? "default" : "custom";   // 合并后的来源选择驱动隐藏模式位
          if (t2.value === "manual" && epValue(".zu-ep-preset") === "") {   // 首次切到手动来源：默认带出 Zhipu GLM 预设（地址/协议），Key 与模型仍留空
            var zhipu = null;
            (typeof ZU_EP_PRESETS !== "undefined" ? ZU_EP_PRESETS : []).forEach(function (g) { g.items.forEach(function (it) { if (it[0] === "zhipu-cn") zhipu = it; }); });
            if (zhipu) { panel.querySelector(".zu-ep-preset").value = "zhipu-cn"; panel.querySelector(".zu-ep-url").value = zhipu[2]; panel.querySelector(".zu-ep-protocol").value = zhipu[3]; panel.querySelector(".zu-ep-model").value = ""; }
          }
        }
        if (epTest.id) epTestStop(L("配置已变化，请重新测试。", "Settings changed; test again."));
        else if (epTest.result) { epTest.status = L("上次测试结果（配置已变化）", "Previous test result (settings changed)"); epTestRender(); }
        else { epTest.status = ""; epTestRender(); }   // 清掉过期提示（如错误/校验文案），不带入新模式
        if (t2.classList.contains("zu-ep-source") || t2.classList.contains("zu-ep-protocol")) {
          panel.querySelector(".zu-ep-model").value = "";
          epModelListReset();
        }
        if (t2.classList.contains("zu-ep-preset")) {
          var found = null;
          (typeof ZU_EP_PRESETS !== "undefined" ? ZU_EP_PRESETS : []).forEach(function (g) { g.items.forEach(function (it) { if (it[0] === t2.value) found = it; }); });
          if (found) { panel.querySelector(".zu-ep-url").value = found[2]; panel.querySelector(".zu-ep-protocol").value = found[3]; panel.querySelector(".zu-ep-model").value = ""; }
        }
        var hostApplied = false;
        if (t2.classList.contains("zu-ep-host") || t2.classList.contains("zu-ep-source") && t2.value === "host") {
          var hostField = panel.querySelector(".zu-ep-host"), selected = hostField.options[hostField.selectedIndex];
          if (selected && selected.value) {
            panel.querySelector(".zu-ep-url").value = selected.dataset.url || ""; panel.querySelector(".zu-ep-protocol").value = selected.dataset.protocol || ""; panel.querySelector(".zu-ep-model").value = "";
            hostApplied = true;
          }
        }
        epEditVersion++; epSyncDirtyStatus(); epRender();
        if (hostApplied) {   // 自动拉取放在版本号递增之后，回包不被同一事件的脏标记误判过期
          var targetForm = epForm(), autoStatus = panel.querySelector(".zu-ep-model-status");
          epApplyModelCache(targetForm);
          if (!epRequestModels(targetForm, "", function (result) {
            autoStatus.textContent = result && result.ok ? (result.models.length ? L("模型列表已获取；可输入或选择模型。", "Model list fetched; enter or select a model.") : L("模型列表为空，请手动输入模型 ID。", "No models returned; enter a model ID.")) : epModelsErrorText(result);
          })) autoStatus.textContent = "";
        }
        if (epValue(".zu-ep-mode") === "custom" && epValue(".zu-ep-source") === "host") epLoadHosts(false);
      }
      if (t2.classList && t2.closest && t2.closest(".zu-layout-prio")) {
        var prioBox = t2.closest(".zu-layout-prio"), key = prioBox && prioBox.dataset.zuPriority;
        if (ZU_BAR_KEYS.indexOf(key) >= 0 && !t2.disabled) {
          state.barPriority[key] = ["high", "normal", "low"].indexOf(t2.value) >= 0 ? t2.value : ZU_BAR_PRIORITY_DEFAULT[key];
          persistBarPriority();
          renderAll(false);
        }
        return;
      }
      if (typeof zuRotatorPanelChange === "function" && zuRotatorPanelChange(e, panel)) return;
      /* v356 系统状态配置卡（.zu-syscfg-*）：本地纯展示偏好，改完即持久化+重渲染，
       * 不走主进程 config；want 签名含 cfg JSON，间隔/目标变化自动重发订阅。
       * 裸赋值（阈值/间隔）之后必须再过一次归一化 clamp——HTML min/max 不拦键入
       * （review M3：输入 0/-5/999999 会绕过 clamp 造成恒危险或永不过期）。 */
      if (t2.classList && (t2.classList.contains("zu-syscfg-m") || t2.classList.contains("zu-syscfg-vol") || t2.classList.contains("zu-syscfg-warn"))) {
        var sysKey = t2.getAttribute("data-sysm");
        /* 运行期归一化（V2）：保留资源中心的 V2 键——此前这里调 V1 归一化，改一下开关就把总开关 enabled 写丢、顶栏被拆 */
        var sc2 = normalizeSysmonCfgRuntime(Object.assign({}, state.sysmonCfg));
        if (t2.classList.contains("zu-syscfg-m") && sysKey && sc2.metrics[sysKey] !== undefined) {
          sc2.metrics[sysKey] = t2.checked ? 1 : 0;
          /* V2 归一化以规范键优先（memory / storage），旧键只是别名：改旧键时同步规范键，否则这次勾选不生效 */
          if (sysKey === "mem") sc2.metrics.memory = sc2.metrics.mem;
          else if (sysKey === "disk") sc2.metrics.storage = sc2.metrics.disk;
        }
        else if (t2.classList.contains("zu-syscfg-vol") && (sysKey === "projectVol" || sysKey === "systemVol")) sc2[sysKey] = t2.checked;
        else if (t2.classList.contains("zu-syscfg-warn")) sc2.warnColors = t2.checked ? 1 : 0;
        state.sysmonCfg = normalizeSysmonCfgRuntime(sc2);
        persistSysmonCfg();
        sysmonWantRecalc(true);
        renderAll(false);
        try { sysmonApplyFace(); } catch (eSysFace) { }
        return;
      }
      if (t2.classList && t2.classList.contains("zu-syscfg-fmt")) {
        var sc3 = normalizeSysmonCfgRuntime(Object.assign({}, state.sysmonCfg));   // 运行期归一化（V2）：保留资源中心的 V2 键
        sc3.format = ["auto", "full", "compact", "minimal"].indexOf(t2.value) >= 0 ? t2.value : "auto";
        state.sysmonCfg = normalizeSysmonCfgRuntime(sc3);
        persistSysmonCfg();
        sysmonWantRecalc(true);
        renderAll(false);
        try { sysmonApplyFace(); } catch (eSysFmt) { }
        return;
      }
      if (t2.classList && (t2.classList.contains("zu-syscfg-int") || t2.classList.contains("zu-syscfg-dint") || t2.classList.contains("zu-syscfg-th"))) {
        var nSys = Math.floor(Number(t2.value));
        if (t2.value === "" || !isFinite(nSys)) return;   // 清空/乱码：不写不回填（Number("") 是 0，必须单独拦——review A2）
        var sc4 = normalizeSysmonCfgRuntime(Object.assign({}, state.sysmonCfg));   // 运行期归一化（V2）：保留资源中心的 V2 键
        if (t2.classList.contains("zu-syscfg-int")) sc4.intervalMs = nSys * 1000;
        else if (t2.classList.contains("zu-syscfg-dint")) sc4.diskIntervalMs = nSys * 1000;
        else {
          var thKey = t2.getAttribute("data-th");
          if (!thKey || sc4.thresholds[thKey] === undefined) return;
          sc4.thresholds[thKey] = nSys;
        }
        var sc5 = normalizeSysmonCfgRuntime(sc4);   // clamp 是唯一事实源（范围越界在此生效）；运行期归一化（V2）
        /* 关系校验（v362）：CPU/内存 warn<crit、磁盘 warn>crit。非法不写入（不悄悄交换、
         * 不静默落错误配置），回填原生效值 + 行内红字 + 输入框红边；合法则写入并回填
         * clamp 后的实际生效值（HTML min/max 不拦键入，回填让用户看到真实生效数字）。 */
        if (t2.classList.contains("zu-syscfg-th")) {
          var candIssues = sysThresholdIssues(sc5);
          if (candIssues.length) {
            t2.value = String(state.sysmonCfg.thresholds[t2.getAttribute("data-th")]);
            t2.classList.add("zu-syscfg-bad");
            var errBox3 = panel.querySelector("[data-zu-sys-therr]");
            if (errBox3) { errBox3.textContent = candIssues.join(L("；", "; ")) + L("（已保留原值）", " (previous value kept)"); errBox3.hidden = false; }
            return;
          }
          t2.classList.remove("zu-syscfg-bad");
          t2.value = String(sc5.thresholds[t2.getAttribute("data-th")]);
        } else if (t2.classList.contains("zu-syscfg-int")) {
          t2.value = String(Math.round(sc5.intervalMs / 1000));
        } else {
          t2.value = String(Math.round(sc5.diskIntervalMs / 1000));
        }
        state.sysmonCfg = sc5;
        var errBox4 = panel.querySelector("[data-zu-sys-therr]");
        if (errBox4) {
          var stIssues = sysThresholdIssues(state.sysmonCfg);
          if (stIssues.length) { errBox4.textContent = stIssues.join(L("；", "; ")); errBox4.hidden = false; }
          else errBox4.hidden = true;
        }
        if (!sysThresholdIssues(state.sysmonCfg).length) {   // v362 review A1：关系恢复合法后清掉所有残留红边（跨字段修复场景）
          panel.querySelectorAll(".zu-syscfg-th.zu-syscfg-bad").forEach(function (inp2) { inp2.classList.remove("zu-syscfg-bad"); });
        }
        persistSysmonCfg();
        sysmonWantRecalc(true);
        renderAll(false);
        try { sysmonApplyFace(); } catch (eSysNum) { }
        return;
      }
      if (t2.classList.contains("zu-theme-choice")) {
        if (t2.checked && (t2.value === "default" || t2.value === "pill" || t2.value === "compact")) {
          if (ls(LS.autoCompact, "")) lsSet(LS.autoCompact, "");   // v226：手动改档即解除全关自动精简（无标记不写，保持持久化写面干净）
          setBarTheme(t2.value);
          if (typeof zuCsBlockSync === "function") zuCsBlockSync();   // v779：输入框药丸布局块仅药丸样式可选，切样式即时置灰/解禁；v784 typeof 守卫
        }
        return;
      }
      if (t2.classList.contains("zu-just-choice")) {
        if (t2.checked) setBarJust(t2.value);   // v226：默认样式水平对齐（均分/居左/居右）
        return;
      }
      if (t2.classList.contains("zu-cs-choice")) {   // v779（issue 903）：输入框药丸布局三键（唯一写入口 setCsPref）
        if (t2.checked) setCsPref(String(t2.getAttribute("data-cs") || ""), t2.value);
        return;
      }
      if (t2.classList && t2.classList.contains("zu-cs-merge")) {   // v779：合并速度状态开关
        setCsPref("mergeSpeed", t2.checked ? "1" : "0");
        return;
      }
      if (t2.classList.contains("zu-density-choice")) {
        /* v535：密度切换即写 localStorage 并重画当前实例（即时生效，下一帧四卡跟随） */
        if (t2.checked) { setDensity(t2.value); if (state.data) render(state.data); }
        return;
      }
      if (t2.classList.contains("zu-auto-update")) {
        if (typeof supportsFeature === "function" && !supportsFeature("pluginUpdates")) return;
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("pluginUpdates");
        /* 解锁当下 state.pluginUpdate 仍是隐藏态剥离后的残帧（无 supported），不立即调 syncUpdate()
         * 避免把刚勾上的开关弹回 unchecked+disabled；等主进程写 config.json 后广播完整帧自动刷新。 */
        pluginRequest("auto", t2.checked);
        return;
      }
      if (t2.classList.contains("zu-qd-pref")) {
        var qdKey = String(t2.getAttribute("data-pref") || "");
        if (["tool", "mcp", "local", "compare", "snapshot"].indexOf(qdKey) < 0 || !(state.quotaDetail && state.quotaDetail.supported === true)) return;
        var qdPatch = {}; qdPatch[qdKey] = t2.checked === true;
        var qdBox = t2; qdBox.disabled = true;
        pluginRequest("quota-detail-prefs", qdPatch, function (rQd) {
          if (stale()) return;
          qdBox.disabled = false;
          if (!(rQd && rQd.ok === true)) qdQdStatus(panel, L("保存失败：主进程未确认。", "Save failed: the main process did not confirm."));
          syncQuotaDetailPrefs(panel);
        });
        return;
      }
      if (t2.classList.contains("zu-qd-cache")) {
        var qdMin = t2.value === "5" ? 5 : t2.value === "30" ? 30 : 10;
        if (!(state.quotaDetail && state.quotaDetail.supported === true)) return;
        pluginRequest("quota-detail-prefs", { cacheMinutes: qdMin }, function (rQd3) {
          if (stale()) return;
          if (!(rQd3 && rQd3.ok === true)) qdQdStatus(panel, L("保存失败：主进程未确认。", "Save failed: the main process did not confirm."));
          syncQuotaDetailPrefs(panel);
        });
        return;
      }
      if (t2.classList.contains("zu-qd-retention") || t2.classList.contains("zu-qd-range")) {
        if (t2.classList.contains("zu-qd-range")) {
          var qdRange = t2.value === "today" || t2.value === "7d" ? t2.value : "30d";
          try { localStorage.setItem("zusage3.qdRange", qdRange); } catch (e) { }
          return;   // 纯渲染端偏好：不写 config.json
        }
        var qdDays = t2.value === "30" ? 30 : t2.value === "180" ? 180 : 90;
        if (!(state.quotaDetail && state.quotaDetail.supported === true)) return;
        pluginRequest("quota-detail-prefs", { retentionDays: qdDays }, function (rQd2) {
          if (stale()) return;
          if (!(rQd2 && rQd2.ok === true)) qdQdStatus(panel, L("保存失败：主进程未确认。", "Save failed: the main process did not confirm."));
          syncQuotaDetailPrefs(panel);
        });
        return;
      }
      if (t2.classList.contains("zu-mobile-relay")) {
        /* pending 跨 pane 共享；只改变待确认勾选，采集仍以已确认配置为准。
         * 来源 pane 被摘除后回执仍须释放共享 pending，旧代际回执由 stale 拒收。
         * v497/v545 功能门：本端不支持管理时
         * 回填即返回，不进 pending、不排队桌面配置请求；恢复支持后勾选开启先清本地专属关闭键。
         * typeof 守卫兼容无 00 分片适配接线的切片沙箱（缺函数按旧契约回退 mobileMode）。 */
        var relayBlocked = typeof supportsFeature === "function" ? !supportsFeature("manageRelayPush") : (typeof mobileMode !== "undefined" && mobileMode);
        if (relayBlocked || state.mobileRelaySupported !== true || state.mobileRelayPending) { syncUpdate(); return; }
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("manageRelayPush");
        var mobileSave = state.mobileRelayPending = { enabled: t2.checked === true, confirmed: false };
        function syncMobilePanels() {
          syncUpdate();
          instances.forEach(function (inst) { inst.syncUpdate(); });
        }
        syncMobilePanels();
        showSettingsFeedback(false, true);
        pluginRequest("mobile-relay", mobileSave.enabled, function (result) {
          if (stale() || state.mobileRelayPending !== mobileSave) return;
          state.mobileRelayPending = null;
          /* 主进程先广播实际值再回执；兼容回执先到的情况，后续广播仍可覆盖。
           * 失败没有乐观配置要撤回：移除 pending 即回到最近确认的真值。 */
          if (result && result.ok === true && !mobileSave.confirmed) state.mobileRelayEnabled = mobileSave.enabled;
          syncMobilePanels();
          if (!inactive()) showSettingsFeedback(!(result && result.ok === true), false);
        });
        return;
      }
      if (t2.classList.contains("zu-restart-notice")) {
        if (typeof supportsFeature === "function" && !supportsFeature("pluginUpdates")) return;
        var wasUpdLocked = typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("pluginUpdates");
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("pluginUpdates");
        /* 乐观更新勾选态，真值以主进程写 config.json 后回推的 restartNotice 为准 */
        var requestedNotice = t2.checked, previousNotice = state.restartNotice;
        state.restartNotice = requestedNotice;
        showSettingsFeedback(false, true);
        pluginRequest("restart-notice", requestedNotice, function (result) {
          if (inactive()) return;
          if (result.ok) {
            showSettingsFeedback(false, false);
            if (wasUpdLocked) {
              if (state.pluginUpdate && state.pluginUpdate.supported) syncUpdate();
              else if (typeof syncUpdateDots === "function" && typeof updDotOn === "function") syncUpdateDots(updDotOn());
            }
            return;
          }
          state.restartNotice = previousNotice;
          syncPanel();
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-src-enable")) {
        var sourceToggle = t2, sourceWasEnabled = !t2.checked;
        showSourceFeedback(t2.dataset.src, false, true);
        pluginRequest("quota-src", { id: t2.dataset.src, enabled: t2.checked }, function (result) {
          if (inactive()) return;
          if (!result.ok) sourceToggle.checked = sourceWasEnabled;
          showSourceFeedback(sourceToggle.dataset.src, !result.ok, false);
        });
        return;
      }
      if (t2.classList.contains("zu-src-field")) {
        if (t2.dataset.src && t2.dataset.field) {
          var field = t2, editVersion = field.__zuEditVersion || 0;
          showSourceFeedback(field.dataset.src, false, true);
          pluginRequest("quota-src-key", { id: field.dataset.src, field: field.dataset.field, value: field.value }, function (result) {
            if (inactive()) return;
            if (result.ok && field.type === "password" && document.activeElement !== field && (field.__zuEditVersion || 0) === editVersion) field.value = "";
            showSourceFeedback(field.dataset.src, !result.ok, false);
          });
        }
        return;
      }
      if (t2.classList.contains("zu-qresume")) {   // v603：限额恢复自动续跑，纯渲染端偏好
        if (typeof zuQarSetPref === "function") zuQarSetPref(!!t2.checked);
        return;
      }
      if (t2.classList.contains("zu-err-retry")) {   // v628：聊天报错自动重试，纯渲染端偏好
        if (typeof zuCerSetPref === "function") zuCerSetPref(!!t2.checked);
        return;
      }
      if (t2.classList.contains("zu-ev-speed")) {   // S07：事件归约器实时速度（纯渲染端偏好）
        try {
          var _evRaw = globalThis.localStorage && localStorage.getItem("zusage3");
          var _evPrefs = _evRaw ? JSON.parse(_evRaw) : {};
          if (!_evPrefs || typeof _evPrefs !== "object" || Array.isArray(_evPrefs)) _evPrefs = {};
          if (t2.checked) delete _evPrefs.evSpeed;   // v754 开=缺省（opt-out），未写过偏好不落键
          else _evPrefs.evSpeed = false;             // v754 关=显式 opt-out
          if (globalThis.localStorage) localStorage.setItem("zusage3", JSON.stringify(_evPrefs));
        } catch (e) { return; }   // 存储不可写：开关回弹由下次 syncPanel 回填
        // 生命周期即刻生效：关闭 → 全量 detach（关闭态零挂载）；开启 → 下次
        // store 绑定（切会话/重绑）自动挂载，与 wire 的生效模型一致。
        if (typeof ZUsageEventReducerWire !== "undefined" && ZUsageEventReducerWire) {
          if (t2.checked) { /* 挂载由重绑触发，无需主动 */ }
          else ZUsageEventReducerWire.detachAll();
        }
        return;
      }
      if (t2.classList.contains("zu-err-mins")) {   // v628：自动重试间隔（分钟）
        if (typeof zuCerSetMins === "function") zuCerSetMins(t2.value);
        return;
      }
      if (t2.classList.contains("zu-quota-enable")) {
        if (typeof supportsFeature === "function" && !supportsFeature("planQuota")) return;
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("planQuota");
        /* v95：乐观更新，真值以主进程写 config.json 的 quota_enabled 后回推为准；关闭时
           chip 在下一次 heavy 对账点摘除，主进程停止解密与联网 */
        var requestedQuota = t2.checked;
        var previousQuota = state.quotaEnabled;
        state.quotaEnabled = requestedQuota;
        showSettingsFeedback(false, true);
        pluginRequest("quota", requestedQuota, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.quotaEnabled = previousQuota;
          syncPanel();
          showSettingsFeedback(true);
        });
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-enhance-toggle")) {
        var enhanceBlocked = typeof supportsFeature === "function" ? !supportsFeature("promptEnhance") : (typeof mobileMode !== "undefined" && mobileMode);
        if (enhanceBlocked || state.enhancePending) { syncEnhanceControls(); return; }
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("promptEnhance");
        /* 待保存的勾选态在同窗口共享，不提前改变真正的工具栏开关。 */
        var enhanceSave = state.enhancePending = { enabled: t2.checked, timer: 0, id: "" };
        function syncEnhancePanels() {
          if (!inactive()) syncEnhanceControls();
          instances.forEach(function (inst) { inst.syncUpdate(); });
        }
        function finishEnhanceSave(result) {
          if (stale() || state.enhancePending !== enhanceSave) return;
          clearTimeout(enhanceSave.timer);
          forgetPluginRequest(enhanceSave.id);
          state.enhancePending = null;
          syncEnhancePanels();
          if (!inactive()) showSettingsFeedback(!(result && result.ok === true), false);
        }
        syncEnhancePanels();
        showSettingsFeedback(false, true);
        enhanceSave.timer = setTimeout(finishEnhanceSave, 20000);   // 主进程配置写入上限 15s，另留投递时间
        enhanceSave.timer.unref?.();
        enhanceSave.id = pluginRequest("enhance", enhanceSave.enabled, finishEnhanceSave);
        return;
      }
      if (t2.classList.contains("zu-suggest-enable")) {
        var suggestSupported = typeof supportsFeature === "function" ? supportsFeature("promptEnhance") : !(typeof mobileMode !== "undefined" && mobileMode);
        var suggestEnabledGate = suggestSupported && (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("promptEnhance"));
        if (!suggestEnabledGate || state.suggestPending) { syncEnhanceControls(); return; }
        var suggestSave = state.suggestPending = { enabled: !!t2.checked, timer: 0, id: "", consentId: "" };
        function syncSuggestPanels() {
          if (!inactive()) syncEnhanceControls();
          instances.forEach(function (inst) { inst.syncUpdate(); });
        }
        function finishSuggestSave(result) {
          if (stale() || state.suggestPending !== suggestSave) return;
          clearTimeout(suggestSave.timer);
          if (suggestSave.id) forgetPluginRequest(suggestSave.id);
          if (suggestSave.consentId) forgetPluginRequest(suggestSave.consentId);
          state.suggestPending = null;
          if (result && result.ok === true) {
            state.suggestEnabled = suggestSave.enabled;
            if (typeof zuSuggestSyncEnabled === "function") zuSuggestSyncEnabled();
          }
          syncSuggestPanels();
          if (!inactive()) showSettingsFeedback(!(result && result.ok === true), false);
        }
        /* 授权并进开关：打开＝同时授权自动外发，关闭＝同时撤销。主进程仍按 autoConsent 独立闸，
         * 授权写失败按整体失败收口——显示态回落到真实配置，不会假装已授权。 */
        function afterSuggestSave(result) {
          if (stale() || state.suggestPending !== suggestSave) return;
          if (!(result && result.ok === true)) { finishSuggestSave(result); return; }
          var wantConsent = suggestSave.enabled;
          if (wantConsent === suggestConsentNow()) { finishSuggestSave(result); return; }
          suggestSave.id = "";
          /* 第二跳另起一份 20s 预算：两跳各是一次主进程配置写入（各至多 15s）。沿用首跳发起时的定时器，
           * 首跳慢时第二跳只剩「20s − 首跳耗时」，会先被判失败；随后授权写成功、广播又把开关翻成磁盘真值。 */
          clearTimeout(suggestSave.timer);
          suggestSave.timer = setTimeout(finishSuggestSave, 20000);
          if (suggestSave.timer && typeof suggestSave.timer.unref === "function") suggestSave.timer.unref();
          suggestSave.consentId = pluginRequest("suggest-context-consent", { consent: wantConsent }, function (cres) {
            if (stale() || state.suggestPending !== suggestSave) return;
            if (cres && cres.ok === true && cres.suggestContext && state.pluginUpdate) state.pluginUpdate.suggestContext = cres.suggestContext;
            finishSuggestSave(cres && cres.ok === true ? result : cres);
          });
        }
        syncSuggestPanels();
        showSettingsFeedback(false, true);
        suggestSave.timer = setTimeout(finishSuggestSave, 20000);
        if (suggestSave.timer && typeof suggestSave.timer.unref === "function") suggestSave.timer.unref();
        suggestSave.id = pluginRequest("suggest", { enabled: suggestSave.enabled }, afterSuggestSave);
        return;
      }
      if (t2.classList.contains("zu-rst-enable")) {
        /* v135：乐观更新，真值以主进程写 config.json 的 reset_badge_enabled 后回推为准 */
        var requestedRst = t2.checked;
        var previousRst = state.resetBadge;
        state.resetBadge = requestedRst;
        showSettingsFeedback(false, true);
        pluginRequest("quota-reset", requestedRst, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.resetBadge = previousRst;
          syncPanel();
          showSettingsFeedback(true);
        });
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-sa-enable")) {
        /* v660：乐观更新，真值以主进程写 config.json 的 session_assets_enabled 后的推送帧为准；
           扩展进程 10 秒轮询同一文件，写入后自行挂载/卸载，这里不需要重绘。旧主进程不认识这个动作：
           勾选框已置灰，这里兜底不发并回显真值 */
        if (!state.sessionAssets) { syncUpdate(); return; }
        var requestedSa = t2.checked;
        var previousSa = state.sessionAssets.enabled === true;
        state.sessionAssets = Object.assign({}, state.sessionAssets, { enabled: requestedSa });
        showSettingsFeedback(false, true);
        pluginRequest("session-assets", requestedSa, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.sessionAssets = Object.assign({}, state.sessionAssets, { enabled: previousSa });
          syncUpdate();
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-insights-entry")) {
        /* v504：乐观更新，真值以主进程写 config.json 的 insights_entry_enabled 后回推为准；扩展进程监听
           配置文件，写入后自行重打左侧导航条目的可见性，这里不需要重绘 */
        if (!state.insightsEntrySupported) { syncUpdate(); return; }   // 旧主进程不认识这个动作：勾选框已置灰，这里兜底不发并回显真值
        var requestedIe = t2.checked;
        var previousIe = state.insightsEntryEnabled;
        state.insightsEntryEnabled = requestedIe;
        showSettingsFeedback(false, true);
        pluginRequest("insights-entry", requestedIe, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.insightsEntryEnabled = previousIe;
          syncUpdate();   // 回显逻辑在 syncUpdate（勾选态随 state.insightsEntryEnabled），与广播路径同一条
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-heal-second-jump")) {
        /* v684：乐观更新，真值以主进程写 config.json 的 heal_second_jump_enabled 后回推为准。旧主进程
           不认识这个动作：勾选框已置灰，这里兜底不发并回显真值 */
        if (!state.healSecondJumpSupported) { syncUpdate(); return; }
        var requestedSj = t2.checked;
        var previousSj = state.healSecondJumpEnabled === true;
        state.healSecondJumpEnabled = requestedSj;
        showSettingsFeedback(false, true);
        pluginRequest("heal-second-jump", requestedSj, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.healSecondJumpEnabled = previousSj;
          syncUpdate();   // 回显逻辑在 syncUpdate（勾选态随 state.healSecondJumpEnabled），与广播路径同一条
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-pico-enable")) {
        /* issue #549：乐观关闭/开启自定义项目图标；真值以主进程写 project-icons.json 后的
           __zusageProjectIcons 广播为准（渲染端 store 订阅即刷勾选态）。旧主进程（未重启）
           时勾选框已置灰，这里兜底不发并回显真值。冲突（他窗并发改动）→ 强制重探再回显。 */
        if (typeof zuPicoStore !== "object" || !zuPicoStore || zuPicoStore.get().supported !== true) {
          if (typeof zuPicoUiSyncSettings === "function") zuPicoUiSyncSettings();
          return;
        }
        var requestedPico = t2.checked;
        showSettingsFeedback(false, true);
        zuPicoStore.setEnabled(requestedPico, zuPicoStore.get().revision, function (result) {
          if (inactive()) return;
          if (result && result.ok) { showSettingsFeedback(false, false); return; }   // 广播统一换代
          if (result && result.error === "conflict") zuPicoStore.probe(true);
          if (typeof zuPicoUiSyncSettings === "function") zuPicoUiSyncSettings();
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-ac-enable")) {
        if (typeof supportsFeature === "function" && !supportsFeature("autoCompactThreshold")) return;
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("autoCompactThreshold");
        /* v179：乐观更新，真值以主进程打补丁/还原后回推的 enginePatch 为准。
           补丁即时写引擎文件；已运行 agent 子进程保持旧代码，下个 spawn/重启起用。 */
        var requestedAc = t2.checked;
        var previousAc = !!(state.enginePatch && state.enginePatch.enabled);
        if (state.enginePatch) state.enginePatch.enabled = requestedAc;
        showSettingsFeedback(false, true);
        pluginRequest("autocompact-patch", requestedAc, function (result) {
          if (inactive() || (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("autoCompactThreshold"))) return;
          if (result.ok) {
            if (result.enginePatch) state.enginePatch = result.enginePatch;
            showSettingsFeedback(false, false);
          } else {
            if (state.enginePatch) state.enginePatch.enabled = previousAc;
            showSettingsFeedback(true);
          }
          syncAutoCompactInputs();
        });
        return;
      }
      if (t2.classList.contains("zu-rate-line")) {
        if (typeof supportsFeature === "function" && !supportsFeature("turnStatsLine")) return;
        if (t2.checked && typeof zuFeatureClearHidden === "function") zuFeatureClearHidden("turnStatsLine");
        /* 乐观更新勾选态，真值以主进程写 config.json 后回推的 rateLine 为准 */
        var requestedRateLine = t2.checked;
        var previousRateLine = state.rateLine;
        state.rateLine = requestedRateLine;
        scanRateLines();
        scanDeterministicLines();   // v71：关=撤下确定性历史行，开=立即重扫补行
        showSettingsFeedback(false, true);
        pluginRequest("rate-line", requestedRateLine, function (result) {
          if (inactive()) return;
          if (result.ok) { showSettingsFeedback(false, false); return; }
          state.rateLine = previousRateLine;
          scanRateLines();
          scanDeterministicLines();
          syncPanel();
          showSettingsFeedback(true);
        });
        return;
      }
      if (t2.classList.contains("zu-force-kmb")) {
        /* v173：独立持久化（不进 persist 批量写），避免多窗口旧快照互相覆盖 */
        var nextForceKmb = t2.checked ? 1 : 0;
        if (nextForceKmb !== state.forceKmb) {
          richTextUnitEpoch++;
          richTextAttempts = {};
        }
        state.forceKmb = nextForceKmb;
        lsSet(LS.forceKmb, state.forceKmb ? "1" : "0");
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-cn-num")) {
        var nextCn = t2.checked ? 1 : 0;
        if (nextCn !== state.cnNum) {
          /* v177：与 forceKmb 同款在途竞态守卫——切换前在途的旧单位 turn-text 响应
           * 被 epoch 守卫拒绝，不再以旧万/亿格式写进缓存（已缓存行按契约不重算） */
          richTextUnitEpoch++;
          richTextAttempts = {};
        }
        state.cnNum = nextCn;
        persist();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-pp-enable")) {
        /* v136：纯展示偏好存 localStorage；<html> 属性门控样式即时生效，无需重建 */
        state.projPath = t2.checked ? 1 : 0;
        persist();
        applyProjPath();
        return;
      }
      if (t2.classList.contains("zu-ctx-enh")) {
        /* v156：增强开关即时生效——下一拍 render/heavy 对账走 enhanceCtxButton 的关闭分支
         * 还原/重挂；这里直接调一次让按钮形态立即切换，不等对账周期 */
        state.ctxEnh = t2.checked ? 1 : 0;
        persist();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-q-autorun")) {
        /* v582：队列卡住自动执行——纯渲染偏好；heavy 对账拍（600ms）按 8s 滞留门驱动
         * zuQueueAutorunTick，关掉即停 */
        state.qAutorun = t2.checked ? 1 : 0;
        persist();
        return;
      }
      if (t2.classList.contains("zu-auto-reset-card")) {
        /* v613：乐观翻转，真值以主进程写 config.json 后推送的 quota.autoReset.enabled 为准；
         * 置灰态（旧 quota-client/动作过期）不会进这里——disabled 控件不发 change */
        var requestedArc = t2.checked;
        arcFeedback(L("操作已发出，等待确认…", "Sent; awaiting confirmation…"));   // v626：反馈内联在状态头之后，不走底部全局反馈行
        pluginRequest("auto-reset-card", { patch: { enabled: requestedArc } }, function (result) {
          if (inactive()) return;
          if (result && result.ok === true) {
            if (arcSeedApplied(result.applied, false)) syncAutoResetBlock();   // v631：种入成功才重画；旧回执（无 applied）保持原行为
            arcFeedback(L("已保存", "Saved"));
            return;
          }
          t2.checked = !requestedArc;
          var unknownArcT = !!(result && result.error && String(result.error).indexOf("unknown action") === 0);   // 旧主进程回执带动作名后缀
          if (unknownArcT) state.autoResetActionStale = true;
          syncAutoResetBlock();
          /* 动作 unknown 同保存路径——改显重启指引（开关回滚 + 参数卡已置灰，无可重试之处）；
           * 其它失败保留「保存失败，请重试」 */
          arcFeedback(unknownArcT ? L("请完全重启 ZCode 后重试。", "Fully restart ZCode and retry.") : L("保存失败，请重试", "Save failed; try again"), true);
        });
        return;
      }
      if ((t2.classList.contains("zu-arc-num") || t2.classList.contains("zu-arc-op")) && t2.getAttribute("data-arc-key")) {
        if (!state.arcDirty || typeof state.arcDirty !== "object") state.arcDirty = {};
        state.arcDirty[t2.getAttribute("data-arc-key")] = true;   // 编辑中不回填（syncAutoResetBlock 跳过）
        syncArcDesc();   // v620：说明随输入实时变
        arcFeedback("");   // v626：一动参数就清掉上一次的反馈
        return;
      }
      if (t2.classList.contains("zu-task-bg-badge")) {
        /* v523：后台标识显示开关——纯渲染偏好；下一次对账（≤1200ms）自动摘除/补上，
         * 无需手工调 zuTbrSync（进程级文档对象，对账拍本就常驻） */
        state.taskBgBadge = t2.checked ? 1 : 0;
        persist();
        return;
      }
      if (t2.classList.contains("zu-proj-run-spin")) {
        /* v578：项目行转圈开关——下一次对账（≤1500ms）自动摘除/补上，无需手工调 zuProjRunSync */
        state.projRunSpin = t2.checked ? 1 : 0;
        persist();
        return;
      }
      if (t2.classList.contains("zu-sess-run-spin")) {
        /* v578：会话行转圈开关——下一次对账（≤1500ms）换出/换回样式表里的行首抑制规则 */
        state.sessRunSpin = t2.checked ? 1 : 0;
        persist();
        return;
      }
      if (t2.classList.contains("zu-ctx-bkd")) {
        /* v487：构成明细增强开关即时生效——关闭即摘除弹层内已注入的估算 Token 数并收起气泡，
         * 开启即原位重挂，不等 Observer/heavy 对账周期 */
        state.ctxBkd = t2.checked ? 1 : 0;
        persist();
        if (!state.ctxBkd && typeof hideCtxBkdTip === "function") hideCtxBkdTip();
        syncCompactBtn();
        return;
      }
      if (t2.classList.contains("zu-smooth-caret-cfg")) {
        state.smoothCaret = t2.checked ? 1 : 0;
        persist();
        if (typeof zuCaretSyncEnabled === "function") zuCaretSyncEnabled();
        return;
      }
      if (t2.classList.contains("zu-mascot-habitat-enable")) {
        state.mascotHabitat = t2.checked ? 1 : 0;
        persist();
        if (typeof zuMascotSyncEnabled === "function") zuMascotSyncEnabled();
        return;
      }
      if (t2.classList.contains("zu-cpt-btn")) {
        /* v200：压缩按钮开关即时生效——关闭立即摘除弹层内已注入按钮（确认框理论上进
         * 不到这里：弹框遮罩挡住齿轮，兜底关掉），开启即重挂；阈值行/说明行同拍顶到
         * 按钮原位，不等 Observer/heavy 对账周期 */
        state.ctxCpt = t2.checked ? 1 : 0;
        persist();
        if (!state.ctxCpt && compactDlg) closeCompactDlg();
        syncCompactBtn();
        return;
      }
      if (t2.classList.contains("zu-cost-enable")) {
        /* v202：费用行开关即时生效——纯展示偏好，立即重渲染让四格 tooltip/模型明细/
         * 紧凑摘要同拍带上或去掉费用行。v376：费用开关随 turn-text 请求透传给
         * token_rate.py（--no-cost），换代拒绝在途旧费用态回执。与 cn/forceKmb 同款：
         * 已缓存行按契约不重算（切开关后的新轮才带新费用态）——不能清 richTextCache，
         * 它覆盖本窗口所有轮，而 turn-text 只能重取当前活跃轮，清缓存会让历史轮永久
         * 降级为简化占位（丢模型 id/分级耗时/费用等 v376 格式）。 */
        var nextCost = t2.checked ? 1 : 0;
        if (nextCost !== state.cost) {
          richTextUnitEpoch++;
          richTextAttempts = {};
        }
        state.cost = nextCost;
        persist();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-layout-quota")) {
        /* 排序卡「套餐额度」开关＝状态条上的额度格，独立于「显示位置」（可并存）：开→状态条出格、行下展开供应商
         * 列表；关→收起。工具栏 / 浮窗照常按「显示位置」显示，互不影响。开关启停会改变固定来源的订阅集合——重报
         * 一次（签名不变则不发）。不走 data-k：那是 state.show 的显隐键。 */
        state.quotaBarOn = !!t2.checked;
        lsSet(LS.quotaBarOn, state.quotaBarOn ? "1" : "0");
        if (typeof syncQuotaFloatSettings === "function") syncQuotaFloatSettings();
        if (typeof reportQuotaSelections === "function") reportQuotaSelections();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-quota-select")) {
        /* issue 982：显示位置三选（读写两侧同一归一函数）、来源名称 / 最多直接显示各按白名单归一；全部即时生效并
         * 落盘。显示位置与排序卡「套餐额度」开关相互独立，这里不动开关；签名不变则不重报订阅。 */
        if (t2.classList.contains("zu-quota-display")) {
          state.quotaDisplay = zuQuotaDisplayNormalize(t2.value);
          lsSet(LS.quotaDisplay, state.quotaDisplay);
        } else if (t2.classList.contains("zu-quota-float-style")) {
          state.quotaFloatStyle = t2.value === "bar" || t2.value === "segments" ? t2.value : "battery";
          lsSet(LS.quotaFloatStyle, state.quotaFloatStyle);
        } else if (t2.classList.contains("zu-quota-label-style")) {
          state.quotaLabelStyle = zuQuotaLabelStyleNormalize(t2.value);
          lsSet(LS.quotaLabelStyle, state.quotaLabelStyle);
        } else if (t2.classList.contains("zu-quota-max-visible")) {
          state.quotaMaxVisible = zuQuotaMaxVisibleNormalize(t2.value);
          lsSet(LS.quotaMaxVisible, state.quotaMaxVisible);
        }
        syncQuotaFloatSettings();
        if (typeof reportQuotaSelections === "function") reportQuotaSelections();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-pin-check")) {   // issue 982：勾选 / 取消固定来源（勾到末尾；取消只移除这一项）
        var pinId = t2.getAttribute && t2.getAttribute("data-zu-pin-check");
        if (!zuQuotaSourceIdValid(pinId)) return;
        var pinList = (state.quotaPinnedSources || []).slice(), pinAt = pinList.indexOf(pinId);
        if (t2.checked && pinAt < 0) pinList.push(pinId);
        if (!t2.checked && pinAt >= 0) pinList.splice(pinAt, 1);
        quotaPinApply(pinList, t2.checked && pinAt < 0);   // 新勾选被拒（已到 16 个）：提示到限并把焦点引到提示
        return;
      }
      if (t2.classList.contains("zu-quota-remain")) {
        /* v251：额度显示口径切换——纯渲染偏好，立即重渲染让 chip 面分段数字与 aria、
         * 悬停明细（quotaTip）同拍改口径；档位色不受影响（恒按已用判定） */
        state.quotaRemain = t2.checked ? 1 : 0;
        persist();
        renderAll(false);
        return;
      }
      if (t2.classList.contains("zu-cmdk-widen")) {
        /* v146：同款纯展示偏好 + <html> 属性门控即时生效，无需重建 */
        state.cmdkW = t2.checked ? 1 : 0;
        persist();
        applyCmdkW();
        return;
      }
      if (t2.classList.contains("zu-cmp-ann")) {
        /* v421：压缩分隔线统计标注开关（⚙ 回答统计分区，缺省开）——纯展示偏好即时生效，
         * 关=摘除本 pane 标注、开=按内存记录补回（syncCompactionRows 幂等），无需重建 */
        state.cmpAnn = t2.checked ? 1 : 0;
        persist();
        syncCompactionRows();
        return;
      }
      if (t2.classList.contains("zu-tip-click")) {
        /* v249：纯渲染偏好，即时生效（下一次 mousemove/click 即按新模式判定） */
        state.tipClick = t2.checked ? 1 : 0;
        persist();
        return;
      }
      if (t2.classList.contains("zu-hud-mode")) {
        /* 性能洞察（RaxBox Performance 2.0）：纯渲染偏好，即时生效——浮层正开着就先收（内容模式变了），
         * 速度格下一次构建 tooltip 时按新模式出内容；同窗其它窗格的实例共用同一份偏好，下一拍自然跟上 */
        if (typeof zuHudSetMode === "function") zuHudSetMode(t2.checked ? "v4" : "classic");
        if (typeof tipFor !== "undefined" && tipFor) hideTip(true, "gear-open");
        /* 精简主题的速率 chip 浮层是模块级共享元素，不经上面的 hideTip：内容模式变了同样先收，
         * 不然固定着的 chip HUD 会带着旧模式的内容留挂（R2 审查 F-6） */
        if (typeof tpsTipFor !== "undefined" && tpsTipFor && typeof hideTpsTip === "function") hideTpsTip();
        /* 没有实时链的会话（数据库回退分支）速度格的提示串是渲染时预建的：按上一帧立刻重画一遍，
         * 不然要等下一次统计帧才换成新模式的内容 */
        if (typeof render === "function" && state.data) render(state.data);   // 与统计帧同一入口、同一份数据
        return;
      }
      if (t2.classList.contains("zu-hud-live")) {
        if (typeof zuHudSetLive === "function") zuHudSetLive(t2.checked);
        return;
      }
      if (t2.classList.contains("zu-tip-hover-ms")) {
        /* v439：纯渲染偏好，即时生效——撤掉在途排程，下一次 mousemove 按新门槛排程；
         * v440：chip 单槽同撤（review 一致性：键盘改档时指针恰好停在 chip 上的边角） */
        var thm1 = parseInt(t2.value, 10);
        state.tipHoverMs = thm1 > 0 ? thm1 : 0;
        persist();
        tipHoverCancel();
        zuChipHoverDisarm();
        return;
      }
      if (t2.classList.contains("zu-dev-keep-tip")) {
        /* v297.3：开发者调试开关，即时生效（下一次收起判定即按新模式）；
         * v762（issue #879）：切换时立即协调增强历史浮层——转常驻撤在途收起并补状态提示，
         * 转普通且指针不在面板内即排收起。开关本身不因手动关闭浮层而改变。 */
        state.devKeepTip = t2.checked ? 1 : 0;
        persist();
        if (typeof ehDevKeepChanged === "function") ehDevKeepChanged();
        return;
      }
      if (t2.name === "zu-lang") {
        if (t2.value !== state.lang) {
          /* v177：cnUnits() 依赖 state.lang，zh↔en 翻转 turn-text 的 cn 分量——与 cnNum/
           * forceKmb 同款在途竞态守卫，拒掉旧单位格式的在途回复。v543（issue #607）起请求还带
           * lang 分量：同一守卫一并拒掉旧语言的在途回执；已缓存的富文本行按既有契约不重算 */
          richTextUnitEpoch++;
          richTextAttempts = {};
        }
        state.lang = t2.value;
        persist();
        buildPanel();   // 面板自身文案随语言重建（含 radio 勾选态）
        if (typeof syncPerfDiagRow === "function") syncPerfDiagRow();
        rebuildExcBubble();
        renderAll(true);   // 条面单位与 tooltip 文案随语言刷新（含各实例面板文案重建）
        gear.setAttribute("aria-label", L("打开状态条设置", "Open status bar settings"));
        var languageInput = panel.querySelector('input[name="zu-lang"][value="' + state.lang + '"]');
        if (languageInput && languageInput.focus) languageInput.focus();
        return;
      }
      if (t2.classList.contains("zu-ac-value")) {
        /* v179→v188：数值变化即提交（留空=跟随引擎默认；主进程归一白名单后写
           autocompact.json，引擎 hook 每轮决策读——下一轮即生效，无需重启） */
        sendAutoCompactConfig();
        return;
      }
      if (t2.classList.contains("zu-ac-mode")) {
        if (typeof zuFeatureEnabled === "function" && !zuFeatureEnabled("autoCompactThreshold")) return;
        /* v426→v436：切模式先重校验并回显已保存真值，再按当前窗口换算数值（空/非法保持原样），
         * 仍不提交——改值后由 input change 落盘。换算必须在 sync 之后：sync 会把输入框回写为
         * 已保存配置的回显（真机实报：先换算会被 sync 抹回原值，65→切 Token 数仍显 65）。 */
        syncAutoCompactInputs();
        try { acConvertOnModeSwitch(t2); acRefreshStatusLine(); } catch (eAcCvt) { try { window.__zusageDiag.acPanelErr = String((eAcCvt && eAcCvt.stack) || eAcCvt); } catch (_) { } }
        return;
      }
      if (t2.type === "checkbox") {
        if (t2.dataset.k === "git" && typeof supportsFeature === "function" && !supportsFeature("gitStatus")) return;
        if (t2.dataset.k === "sysmon" && typeof supportsFeature === "function" && !supportsFeature("systemStatus")) return;
        state.show[t2.dataset.k] = t2.checked ? 1 : 0;
        persist();
        if (t2.dataset.k === "git") publishPaneDemand();   // v96：开/关即时更新上报路径集（开启时顺带触发首查）
        if (t2.dataset.k) autoCompactOnShow(t2.dataset.k, !!t2.checked);   // v226：六格全关自动转精简/重开恢复
      } else if (t2.classList.contains("zu-ctxov")) {
        state.ctxOv = t2.value.trim();
        persist();
      } else if (t2.classList.contains("zu-rst-cdh")) {
        var cdh = parseInt(t2.value.trim(), 10);
        state.resetCdh = cdh >= 1 && cdh <= 24 * 7 ? cdh : 24;   // 1–168 小时，非法回退默认 24
        persist();
        renderAll(false);   // 阈值即时生效：徽标倒计时随 heavy/render 对账刷新
      }
      renderAll(false);
    });
    listenGlobal(document, "mousedown", function (e) {
      /* v80：面板挂 body 后 bar.contains 不再覆盖面板自身，点面板内部不能关。
       * 面板上层的 body 级弹框（词包查看 .zu-rot-pk-dlg / 模型选择 .zu-mp-ov）不算「面板外」：
       * 点遮罩/✕ 只关弹框本身，不联动关设置面板。遮罩关闭与面板外点判定同在 mousedown、
       * target 阶段先执行并已把 rotPkDlg/mpModal 置 null——按 target 向上匹配弹框根类名，
       * 弹框已 detach 时 closest 仍沿残留子树命中（用户复报：点弹框外仍连关设置） */
      var t = e.target;
      var inModal = !!(t && t.closest && t.closest(".zu-arc-logdlg,.zu-rot-pk-dlg,.zu-mp-ov,.zu-trace-panel,.zu-compact-dlg,.zu-hud-lens,.zu-qd-dlg,.zu-ud-dlg,.zu-pet-lib-dlg,.zu-pet3-menu,.zu-pet3-dlg,.zu-pet3-chat,.zu-pico-ov,.zu-settings-backdrop"));   // v342 补压缩弹框，v554 补宠物库弹框，v566 补项目图标选择器与设置中心遮罩，v704 补执行追踪面板，v761 补 HUD 镜头气泡
      inModal = inModal || !!(t && t.closest && t.closest(".zu-theme-cfg")); /* zu-theme-wire：面板上层的主题「自定义配置」弹框不算「面板外」，点遮罩只关弹框 */
      /* v566：桌面端设置中心为模态窗口，遮罩默认不通过背景点击关闭（防误丢凭据草稿/测试状态）；
       * 仅移动非模态模式保留外点关闭。子代理浮层外点关闭不变。 */
      if (typeof mobileMode !== "undefined" && mobileMode && !qdGrantBusy && panel.classList.contains("open") && !inModal && !bar.contains(t) && !panel.contains(t)) {
        closeSettings(false);
        previousPanelFocus = null;
      }
      if (subPopOpen() && !inModal && !bar.contains(t) && !subPanel.contains(t)) subPopClose(false, "outside");
    });
    if (typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("openProjectFolder")) {
      listenGlobal(document, "click", onProjRowClick);   // v137：编辑项目弹窗源文件夹行点击打开文件管理器（随实例 dispose 摘除）
    }

