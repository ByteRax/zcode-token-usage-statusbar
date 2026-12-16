      /* ---------- 全局事件 ---------- */
      function bindGlobal() {
        document.addEventListener("keydown", function (ev) {
          // 输入法组合中的按键归输入法：打拼音时按 Esc 是取消候选词，不该把弹层连同草稿一起关掉
          //（Safari 式的收尾按键不带 isComposing、只带 keyCode 229，一并放过）
          if (ev.isComposing || ev.keyCode === 229) return;
          if (ev.key === "Escape") {
            closeOverlays();
            if (S.curveOpen) { S.curveOpen = false; patchOrRender(true); }
            return;
          }
          if ((ev.metaKey || ev.ctrlKey) && (ev.key === "k" || ev.key === "K")) {
            ev.preventDefault();
            openSearch();
          }
        });
        // compositionstart/end 冒泡到 document：记下正在组合的控件，组合期间 render() 顺延（见 isComposing）
        document.addEventListener("compositionstart", function (ev) { composingEl = (ev && ev.target) || null; });
        document.addEventListener("compositionend", function () {
          composingEl = null;
          if (S.renderDeferred) setTimeout(function () { if (S.renderDeferred) render(); }, 0);   // 让组合收尾那次 input 先落地再补渲
        });
        // 头部工具栏（事件委托，重渲不用重绑）
        $("mktToolbar").addEventListener("click", function (ev) {
          var b = ev.target && ev.target.closest ? ev.target.closest("[data-tool]") : null;
          if (!b) return;
          var act = b.getAttribute("data-tool");
          if (act === "search") openSearch();
          else if (act === "refresh") onRefresh();
          else if (act === "colormode") toggleColorMode();
          else if (act === "settings") gotoSecondary("settings");
        });
      }
      function toggleColorMode() {
        // cn → intl → neutral（LF-103）→ cn 三态循环；生效仍以 settings 快照回读为准（回执驱动）
        var next = S.colorMode === "cn" ? "intl" : S.colorMode === "intl" ? "neutral" : "cn";
        void doAction({ action: "settings.update", values: { market_color_mode: next } });
      }
      function onRefresh() {
        if (S.module && S.module.enabled === false) { showToast(t("refreshOff")); return; }
        // 只刷新当前页/当前周期（R08：日K 模式不发分时）；回执 {tasks, failed} 如实提示（契约 §4）
        var scopes = [];
        if (S.curveOpen && S.page === "market") scopes.push("macro");
        else if (S.page === "market") scopes.push("market");
        else if (S.page === "watch") scopes.push("watch");
        else if (S.page === "calendar") scopes.push("calendar");
        else if (S.page === "news") scopes.push("news");
        else if (S.page === "alerts") scopes = [];
        else if (S.page === "funds") scopes.push("funds");   // 刷新只刷当前页（契约增补 §4 refresh 扩 scope）
        else if (S.page === "sectors") scopes.push("sectors");   // 板块页（V4）：refresh scope 同款扩法
        else if (S.page === "dataCenter") scopes.push("dataCenter");
        else if (S.page === "portfolio") scopes = [];   // 资产页是本地账本域：无引擎刷新 scope，末尾 refreshVisible 重拉分节即刷新
        else if (S.page === "settings" || S.page === "diagnostics") scopes = [];
        if (S.detail.instrumentId && (S.page === "market" || S.page === "watch") && !S.curveOpen) {
          scopes.push("detail");
        }
        if (S.layout === "wide" && (S.page === "market" || S.page === "watch") && !S.curveOpen) scopes.push("rail");
        var sends = scopes.map(function (scope) {
          var input = { action: "refresh", scope: scope };
          if (scope === "detail") {
            input.instrumentId = S.detail.instrumentId;
            input.period = S.detail.period; // 当前周期；日K 不请求分时
          }
          if (scope === "calendar" && finite(S.cal.fromMs) && finite(S.cal.toMs)) {
            input.fromMs = S.cal.fromMs;
            input.toMs = S.cal.toMs;
          }
          if (scope === "dataCenter") input.list = S.dc.list;   // dataCenter 刷新带当前列表（契约增补 §4）
          return callTool("market_action", input).then(function (raw) { return parseRes(raw); }).catch(function () { return null; });
        });
        Promise.all(sends).then(function (rs) {
          var bad = rs.some(function (r) { return r && r.ok === false; });
          var failed = rs.reduce(function (n, r) { return n + (r && r.data && finite(r.data.failed) ? r.data.failed : 0); }, 0);
          if (bad) showToast(t("saveFail"));
          else if (failed > 0) showToast(t("refreshed") + " · " + t("hist_failed") + " " + failed);
          else showToast(t("refreshed"));
        });
        refreshVisible();
      }

      /* ---------- 启动 ---------- */
      renderHeader();
      renderNav();
      render();
      bindGlobal();
      observeLayout();
      observeVisibility();
      window.zcode.ready().then(function () {
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) {
          applyTheme(ctx);
          render();
        });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) scheduleMergedRefresh();
        });
        if (window.zcode.subscribeResource) void window.zcode.subscribeResource(STATE_URI);
        S.booted = true;
        render();
        refreshVisible();
        void fetchSection("settings", {});   // 全局配置（涨跌配色/Chip）只此一次引导拉取
        sendVisibility();
      });
    })();
  </script>
</body>
</html>
