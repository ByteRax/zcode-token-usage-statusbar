      /* ---------- toast ---------- */
      function showToast(msg) {
        var toast = $("mktToast");
        toast.textContent = msg;
        toast.classList.remove("hidden");
        if (S.ui.toastTimer) clearTimeout(S.ui.toastTimer);
        S.ui.toastTimer = setTimeout(function () { toast.classList.add("hidden"); }, 2200);
      }

      /* ---------- 弹层容器 ---------- */
      // 按 data-pkey 找控件：内容区、浮层、导航、头部工具栏（后两者在内容区之外）
      function byKey(key) {
        var sel = "[data-pkey=" + JSON.stringify(String(key)) + "]";
        return $("mktContent").querySelector(sel) || $("mktOverlay").querySelector(sel) ||
          ($("mktNav") ? $("mktNav").querySelector(sel) : null) || ($("mktHead") ? $("mktHead").querySelector(sel) : null);
      }
      // 记下打开对话框的控件：关闭时焦点还给它。菜单项都是先关菜单再执行，走到这里时焦点已经不在浮层里
      function rememberOpener() {
        var a = document.activeElement;
        if (a && a.getAttribute && a.getAttribute("data-pkey")) S.ui.opener = a.getAttribute("data-pkey");
      }
      // 只收浮层、不动焦点：马上要开另一个浮层时用（那个浮层会重新登记入口）
      function dismissOverlays() {
        clear($("mktOverlay"));
        S.ui.menu = null;
        S.ui.dialog = null;
        S.ui.alertRefresh = null;
        pruneNotes();
      }
      function closeOverlays() {
        dismissOverlays();
        // 焦点还给入口：浮层一清，焦点本来会掉回页面开头，下一个 Tab 只能从头走（R26 键盘焦点）
        var opener = S.ui.opener;
        S.ui.opener = null;
        if (opener) { var back = byKey(opener); if (back && back.focus) back.focus(); }
      }
      function openDialog(title, bodyEl) {
        rememberOpener();   // 记下入口（从菜单项打开时，菜单已先关、焦点已回到菜单的锚点）
        // 这里不走 closeOverlays()：bodyEl 里禁用控件的说明锚点在挂进弹层前还查不到引用，先 prune 会把它们误清成悬空引用
        clear($("mktOverlay"));
        S.ui.menu = null;
        S.ui.dialog = title;
        var wrap = el("div", "modal");
        wrap.setAttribute("data-modal", "");
        var dlg = el("div", "dialog");
        dlg.setAttribute("role", "dialog");
        dlg.setAttribute("aria-modal", "true");
        dlg.setAttribute("aria-label", title);
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", title));
        var x = iconBtn("close", t("close"), "close");
        x.addEventListener("click", closeOverlays);
        head.appendChild(x);
        dlg.appendChild(head);
        dlg.appendChild(bodyEl);
        wrap.appendChild(dlg);
        wrap.addEventListener("click", function (ev) { if (ev.target === wrap) closeOverlays(); });
        $("mktOverlay").appendChild(wrap);
        pruneNotes();   // 弹层挂好之后再清没人引用的说明
        return dlg;
      }
      function openMenu(anchor, items) {
        dismissOverlays();   // 不还焦点：新菜单马上登记自己的入口
        S.ui.opener = anchor && anchor.getAttribute && anchor.getAttribute("data-pkey") ? anchor.getAttribute("data-pkey") : null;
        var menu = el("div", "menu");
        menu.setAttribute("role", "menu");
        items.forEach(function (it) {
          if (!it) return;
          var b = el("button", null, it.label);
          b.setAttribute("type", "button");
          b.setAttribute("role", "menuitem");
          b.setAttribute("data-pkey", "menu:" + it.label);   // 菜单项按文案定位（同一菜单内文案唯一）
          if (it.disabled) disableWithReason(b, it.reason, "menu-" + (++S.ui.noteSeq));   // 禁用项带原因（title + 读屏）
          else b.addEventListener("click", function () { closeOverlays(); it.run(); });
          menu.appendChild(b);
        });
        $("mktOverlay").appendChild(menu);
        S.ui.menu = menu;
        var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 10, bottom: 10, right: 60, top: 0 };
        // 菜单留在视口里：锚点贴右缘时向左收，贴底缘时改到锚点上方（窄栏 360px 下「更多」就在右下角，
        // 不收就有一半在屏幕外、被 body 的 overflow:hidden 裁掉点不到）
        var vw = document.body.clientWidth || 0, vh = document.body.clientHeight || 0;
        var mw = menu.clientWidth || 0, mh = menu.clientHeight || 0;
        var left = Math.max(6, rect.left);
        if (vw && mw) left = Math.max(6, Math.min(left, vw - mw - 6));
        var top = rect.bottom + 4;
        if (vh && mh && top + mh > vh - 6) top = Math.max(6, rect.top - mh - 4);
        menu.style.left = left + "px";
        menu.style.top = top + "px";
        return menu;
      }

      /* ---------- 渲染分派（结构签名变化才全渲，数据刷新走 keyed patch —— R10） ---------- */
      function structSig() {
        var d = S.snaps.detail, inst = d && d.data && d.data.instrument ? d.data.instrument.instrumentId : "";
        var mk = S.snaps.market, wk = S.snaps.watch;
        var mItems = mk && mk.data && mk.data.items ? mk.data.items.length : -1;
        var wItems = wk && wk.data && wk.data.items ? wk.data.items.length : -1;
        var off = S.module && S.module.enabled === false ? 1 : 0;
        var mOk = mk ? (mk.ok ? 1 : 0) : -1;
        var wOk = wk ? (wk.ok ? 1 : 0) : -1;
        var macOk = S.snaps.macro ? (S.snaps.macro.ok ? 1 : 0) : -1;
        return [S.page, S.layout, S.locale, S.market.category, S.market.sort, S.market.mode, S.watch.mode,   // 语言变了也算结构变：整页重渲，不留半页旧语言
          S.watch.group, S.watch.sort, S.watch.manage,
          S.detail.period, S.detail.indicator, S.detail.sub, S.detail.zoom, S.detail.pan, inst, S.detail.compare || "",
          S.curveOpen ? 1 : 0, macOk,
          mItems, wItems, off, mOk, wOk].join("|");
      }
      function patchOrRender(force) {
        // 工作区两页走 keyed patch；其余页（设置/诊断/日历/资讯/预警/关闭态）整页重渲
        // （设置页输入由 restoreUI 按 data-pkey 恢复焦点/值/光标）
        if (force || (S.page !== "market" && S.page !== "watch" && S.page !== "funds") || structSig() !== S.lastSig) {
          render();
          return;
        }
        patch();
      }
      // 输入法组合期间不整页重渲：换掉正在组合的输入框会打断组合（中文/日文输到一半被清掉）。
      // 组合结束后补渲一次；焦点已离开组合中的控件就视为组合已结束（个别输入法漏发 compositionend 也不至于卡住）。
      var composingEl = null;
      function isComposing() {
        return !!(composingEl && document.activeElement === composingEl);
      }
      function render() {
        if (isComposing()) { S.renderDeferred = true; return; }
        S.renderDeferred = false;
        S.lastSig = structSig();
        renderHeader();   // 标题/工具栏随 locale 重渲（meta.locale 以快照为准）
        renderNav();
        var ui = grabUI();
        var content = $("mktContent");
        clear(content);
        if (!S.booted) {
          content.appendChild(el("div", "empty", t("boot")));
          return;
        }
        // 模块关闭：业务页整屏关闭态 + 启用入口（settings/diagnostics 照常可用，契约 §1 硬规则 1）
        if (S.module && S.module.enabled === false &&
            ["market", "watch", "calendar", "news", "alerts", "funds", "sectors", "portfolio", "dataCenter"].indexOf(S.page) >= 0) {
          var closed = el("div", "empty");
          closed.appendChild(el("div", null, t("enabledOff")));
          var open = el("button", "outline", t("openSettings"));
          open.setAttribute("type", "button");
          pkey(open, "open-settings");
          open.style.marginTop = "10px";
          open.addEventListener("click", function () { gotoSecondary("settings"); });
          closed.appendChild(open);
          content.appendChild(closed);
          updateStatusbar();
          updateBanner();
          return;
        }
        if (S.curveOpen && S.page === "market") renderCurve(content);
        else if (S.page === "market" || S.page === "watch") renderWorkspace(content);
        else if (S.page === "funds") renderFunds(content);
        else if (S.page === "sectors") renderBoards(content);
        else if (S.page === "portfolio") renderPortfolio(content);
        else if (S.page === "dataCenter") renderDataCenter(content);
        else if (S.page === "settings") renderSettings(content);
        else if (S.page === "diagnostics") renderDiagnostics(content);
        else if (S.page === "calendar") renderCalendar(content);
        else if (S.page === "news") renderNews(content);
        else if (S.page === "alerts") renderAlerts(content);
        restoreUI(ui);
        narrowMarks();
        revealSelectedChip();
        pruneNotes();
        updateStatusbar();
        updateBanner();
      }
      function patch() {
        if (S.page === "market" || S.page === "watch") {
          patchWorkspace();
        } else if (S.page === "funds") {
          patchFunds();   // 基金页同样走 keyed patch：行按 instrumentId 复用节点（R10）
        }
        pruneNotes();
        updateStatusbar();
        updateBanner();
      }
      // 刷新前记录输入焦点/选中/滚动（R10）；恢复发生在每次 render 尾部
      function grabUI() {
        var ui = { scroll: [], active: null };
        var keys = ["list-pane", "detail", "right-rail", "page"];
        keys.forEach(function (cls) {
          var nodes = $("mktContent").querySelectorAll("." + cls);
          for (var i = 0; i < nodes.length; i++) {
            ui.scroll.push({ cls: cls, i: i, top: nodes[i].scrollTop });
          }
        });
        // 列表真正滚到哪，另外记一份：窄栏里滚的是整个 .shell（列表栏自己不滚），进详情后列表收起、容器不再可滚，
        // 位置自己留不住。只读列表还显示着的那一份（详情态读到的 0 不是真的）
        var sh = $("mktContent").querySelector("[data-shell]");
        if (sh && !sh.classList.contains("show-detail")) {
          var lp = sh.querySelector(".list-pane");
          S.listTop = Math.max(sh.scrollTop || 0, lp ? lp.scrollTop || 0 : 0);
        }
        var dlg = $("mktOverlay").querySelector(".dialog .results");
        if (dlg) ui.scroll.push({ cls: "__results", i: 0, top: dlg.scrollTop });
        var act = document.activeElement;
        if (act && act.getAttribute && act.getAttribute("data-pkey")) {
          ui.active = {
            key: act.getAttribute("data-pkey"),
            start: act.selectionStart, end: act.selectionEnd,
            value: act.value
          };
        }
        return ui;
      }
      function restoreUI(ui) {
        if (!ui) return;
        ui.scroll.forEach(function (sc) {
          var node = null;
          if (sc.cls === "__results") node = $("mktOverlay").querySelector(".dialog .results");
          else {
            var nodes = $("mktContent").querySelectorAll("." + sc.cls);
            node = nodes[sc.i] || null;
          }
          if (node) node.scrollTop = sc.top;
        });
        // 窄栏回到列表：滚动容器是整个 .shell，把记住的列表位置放回去（上面的 keyed 恢复只认 .list-pane）
        if (S.layout === "narrow" && S.listTop > 0 && !narrowDetailOpen()) {
          var shell = $("mktContent").querySelector("[data-shell]");
          if (shell) shell.scrollTop = S.listTop;
        }
        if (ui.active) {
          // 键里可能带引号/反斜杠（条目 id 由数据源给）：按字符串字面量转义，选择器不会因语法错误让整次恢复抛错
          var node = byKey(ui.active.key);
          if (node && node.focus) {
            if (node.disabled === true) {   // 焦点所在控件重渲后变禁用（如缩放到头）：焦点落到主图，不丢回 body
              var fb = $("mktContent").querySelector('[data-pkey="chart"]');
              if (fb && fb.focus) fb.focus();
              return;
            }
            if (ui.active.value !== undefined && node.value !== undefined) node.value = ui.active.value;
            node.focus();
            if (node.setSelectionRange && ui.active.start != null) {
              try { node.setSelectionRange(ui.active.start, ui.active.end == null ? ui.active.start : ui.active.end); } catch (e) { /* 非文本框 */ }
            }
          }
        }
      }

