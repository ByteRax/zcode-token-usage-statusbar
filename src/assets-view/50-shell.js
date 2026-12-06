    /* ---------- 框架区渲染、状态层、帮助弹层、范围选择器、提示（界面分册 §8、§10、§11、§17）----------
       骨架由 saSkeleton.build 建好；这里只往占位节点里填文案与状态。每次状态变化整段重画，
       写入都是幂等的（文本没变不写、下拉选项按签名比对后才重建）。 */
    var saShell = {
      inited: false,
      unsubs: [],
      toastTimer: null,
      pickerSeq: 0,
      lastScopeIcon: null,
      overlaySig: "",
      maskSig: "",
      helpSig: "",
      pickerSig: "",

      init: function () {
        if (saShell.inited) return;
        saShell.inited = true;
        saShell.unsubs.push(saStore.subscribe(saShell.render));
        var help = saSkeleton.el("sa-help");
        var picker = saSkeleton.el("sa-picker");
        saShell.unsubs.push(saUtil.on(help, "click", saShell.onHelpClick));
        saShell.unsubs.push(saUtil.on(help, "keydown", saShell.onHelpKey));
        saShell.unsubs.push(saUtil.on(picker, "click", saShell.onPickerClick));
        saShell.unsubs.push(saUtil.on(picker, "keydown", saShell.onPickerKey));
        saShell.unsubs.push(saUtil.on(saSkeleton.el("sa-picker-query"), "input", saShell.onPickerInput));
        saShell.unsubs.push(saUtil.on(document, "click", saShell.onDocClick));
        saShell.render(saStore.state, {});
      },
      dispose: function () {
        saShell.unsubs.splice(0).forEach(function (off) { off(); });
        if (saShell.toastTimer != null) { clearTimeout(saShell.toastTimer); saShell.toastTimer = null; }
        saShell.inited = false;
        saShell.lastScopeIcon = null;
        saShell.overlaySig = saShell.maskSig = saShell.helpSig = saShell.pickerSig = "";
      },

      /* ---------- 小工具 ---------- */
      text: function (id, value) {
        var node = saSkeleton.el(id);
        if (!node) return;
        var text = value == null ? "" : String(value);
        if (node.textContent !== text) node.textContent = text;
      },
      /* 分段文本：每段各占一个不折行的 span，段间以「 · 」相连——窄窗格下只在段与段之间换行，不会把一个词拆出孤字；
         全文没变就不碰 DOM */
      segments: function (node, parts) {
        if (!node) return;
        var text = parts.join("");
        if (node.getAttribute("data-sa-text") === text) return;
        node.textContent = "";
        parts.forEach(function (part, index) {
          if (index > 0) node.appendChild(document.createTextNode(" \u00b7 "));
          node.appendChild(saUtil.el("span", "sa-nowrap", { text: part }));
        });
        node.setAttribute("data-sa-text", text);
      },
      attr: function (node, name, value) {
        if (!node) return;
        if (value == null || value === "") {
          if (node.hasAttribute(name)) node.removeAttribute(name);
        } else if (node.getAttribute(name) !== String(value)) {
          node.setAttribute(name, String(value));
        }
      },
      hidden: function (node, value) { if (node && node.hidden !== !!value) node.hidden = !!value; },
      labeled: function (id, label, title) {
        var node = saSkeleton.el(id);
        if (!node) return;
        if (title) saShell.attr(node, "title", title);
        saShell.attr(node, "aria-label", label);
      },
      /* 下拉选项：签名没变就不碰 DOM（展开中的下拉不会被重画打断） */
      fillSelect: function (select, entries, value) {
        var sig = entries.map(function (entry) { return entry[0] + "\u0001" + entry[1] + (entry[2] ? "\u0004" : ""); }).join("\u0002") + "\u0003" + value;
        if (select.getAttribute("data-sa-sig") === sig) return;
        saUtil.clear(select);
        entries.forEach(function (entry) {
          select.appendChild(saUtil.el("option", "", { text: entry[1], props: { value: entry[0], disabled: entry[2] === true } }));
        });
        select.setAttribute("data-sa-sig", sig);
        select.value = value;
      },
      countOf: function (counts, key) {
        return counts && counts.byType && typeof counts.byType[key] === "number" ? counts.byType[key] : null;
      },
      isMask: function (phase) { return SA_MASK_PHASES.indexOf(phase) >= 0; },

      /* ---------- 框架区 ---------- */
      render: function (state, changed) {
        var s = state;
        if (!s || !saSkeleton.root) return;
        var app = saSkeleton.root;
        var t = saI18n.t;
        var masked = saShell.isMask(s.phase);
        var scanning = saActions.isScanning();
        var detailMode = s.selectedId ? (s.width === "wide" ? "side" : "drawer") : "none";
        saShell.attr(app, "data-sa-layout", s.layout);
        saShell.attr(app, "data-sa-width", s.width);
        saShell.attr(app, "data-sa-phase", s.phase);
        saShell.attr(app, "data-sa-detail", detailMode);
        saShell.attr(app, "data-sa-masked", masked ? "1" : null);
        saShell.hidden(saSkeleton.el("sa-detail"), detailMode === "none");
        saShell.hidden(saSkeleton.el("sa-drawer-mask"), detailMode !== "drawer");
        saDetail.settleFocus();   // 抽屉此刻才可见：详情分片记下的「焦点进入」在这里落定

        /* 头部 */
        saShell.text("sa-title", t("core.title"));
        saShell.text("sa-sub", t("core.subtitle"));
        saShell.text("sa-scope-btn-label", t("core.scope.switch"));
        saShell.labeled("sa-scope-btn", t("core.scope.switch"), t("core.scope.switch"));
        saShell.labeled("sa-refresh-btn", t("core.refresh"), t("core.refresh"));
        saShell.labeled("sa-help-btn", t("core.help"), t("core.help"));
        saShell.hidden(saSkeleton.el("sa-refresh-btn"), masked);   // 没有绑定范围时刷新无事可做：按钮收起
        var refreshBtn = saSkeleton.el("sa-refresh-btn");
        if (refreshBtn.classList.contains("sa-btn-spin") !== s.refreshing) refreshBtn.classList.toggle("sa-btn-spin", s.refreshing);

        /* 范围条 */
        var kind = s.scope.kind;
        var scopeIcon = saSkeleton.el("sa-scope-icon");
        if (scopeIcon && saShell.lastScopeIcon !== kind) {
          saUtil.clear(scopeIcon);
          scopeIcon.appendChild(saUtil.icon(kind === "project" ? "folder" : kind === "session" ? "message" : "images"));
          saShell.lastScopeIcon = kind;
        }
        saShell.text("sa-scope-kind", kind ? t("core.scope." + kind) : "");
        saShell.hidden(saSkeleton.el("sa-scope-kind"), !kind);
        var name = saSkeleton.el("sa-scope-name");
        saShell.text("sa-scope-name", s.scope.label || "—");
        saShell.attr(name, "title", s.scope.label);
        saShell.text("sa-scope-hint", kind ? t("core.scope.hint." + kind) : "");
        saShell.hidden(saSkeleton.el("sa-scope-hint"), !kind);

        /* KPI：与类型导航同一份「当前集合」的全范围计数（缺省集合时就是快照里的那份） */
        var counts = s.collectionCounts || s.snapshotCounts;
        var discovered = s.progress && typeof s.progress.discoveredAssets === "number" ? s.progress.discoveredAssets : 0;
        var assets = counts && typeof counts.assets === "number" ? counts.assets : null;
        var images = saShell.countOf(counts, "image");
        saShell.kpi("all", !counts ? "—" : scanning ? discovered : assets,
          !counts ? "" : scanning ? t("core.kpi.all.scanning", { n: discovered }) : t("core.kpi.all.sub"), t("core.kpi.all"));
        saShell.kpi("image", images === null ? "—" : images, t("core.kpi.image.sub"), t("core.kpi.image"));
        saShell.kpi("other", assets === null || images === null ? "—" : Math.max(0, assets - images), t("core.kpi.other.sub"), t("core.kpi.other"));
        var sessions = kind === "project" ? s.scope.sessions : kind === "session" ? 1 : null;
        saShell.kpi("sessions", sessions === null ? "—" : String(sessions) + (s.scope.membersComplete ? "" : "+"), t("core.kpi.sessions.sub"), t("core.kpi.sessions"));

        /* 类型导航：数字是当前集合的全范围分类计数 */
        var tabCounts = s.collectionCounts || counts;
        var tabs = saSkeleton.el("sa-tabs");
        saShell.attr(tabs, "aria-label", t("core.type.nav"));
        var tabList = tabs.querySelectorAll("[data-sa-type]");
        for (var i = 0; i < tabList.length; i += 1) {
          var tab = tabList[i];
          var type = tab.getAttribute("data-sa-type");
          saShell.attr(tab, "aria-pressed", type === s.filters.type ? "true" : "false");
          var label = tab.querySelector(".sa-tab-label");
          var text = type ? t("core.type." + type) : t("core.type.all");
          if (label && label.textContent !== text) label.textContent = text;
          var num = tab.querySelector(".sa-tab-count");
          var value = type ? saShell.countOf(tabCounts, type) : tabCounts && typeof tabCounts.assets === "number" ? tabCounts.assets : null;
          if (num && num.textContent !== (value === null ? "" : String(value))) num.textContent = value === null ? "" : String(value);
          saShell.attr(tab, "title", text);
        }

        /* 筛选条 */
        var search = saSkeleton.el("sa-search");
        saShell.attr(search, "placeholder", t("core.search.placeholder"));
        saShell.labeled("sa-search", t("core.search.placeholder"));
        saShell.text("sa-filter-toggle-label", t("core.filter"));
        saShell.attr(saSkeleton.el("sa-filter-toggle"), "aria-expanded", s.filterRowOpen ? "true" : "false");
        var active = saFilters.count(s.filters);
        saShell.text("sa-filter-count", String(active));
        saShell.hidden(saSkeleton.el("sa-filter-count"), active === 0);
        var seg = saSkeleton.el("sa-layout-seg");
        saShell.attr(seg, "aria-label", t("core.layout.nav"));
        var segList = seg.querySelectorAll("[data-sa-set-layout]");
        for (var j = 0; j < segList.length; j += 1) {
          var layout = segList[j].getAttribute("data-sa-set-layout");
          saShell.attr(segList[j], "aria-pressed", layout === s.layout ? "true" : "false");
          var segLabel = segList[j].querySelector(".sa-seg-label");
          if (segLabel && segLabel.textContent !== t("core.layout." + layout)) segLabel.textContent = t("core.layout." + layout);
          saShell.attr(segList[j], "title", t("core.layout." + layout));
        }
        saShell.hidden(saSkeleton.el("sa-filter-row"), !s.filterRowOpen);
        if (s.filterRowOpen) saShell.renderFilters(s);

        /* 视图栏 */
        var byAvailability = s.collectionCounts && s.collectionCounts.byAvailability ? s.collectionCounts.byAvailability : {};
        var unavailable = 0;
        /* 与「不可用」筛选同一口径：已知不可用的四种才算（表在 saItems.unavailableKinds，与数据层同一张） */
        Object.keys(byAvailability).forEach(function (key) { if (saItems.isUnavailable({ availability: key })) unavailable += byAvailability[key]; });
        var result = s.listLoaded || s.items.length
          ? t("core.result", { shown: s.items.length, total: s.filteredCount, layout: t("core.layout." + s.layout) })
          : "";
        /* 「K 个不可用」自成一段：窗格拖到最窄（约 240）时整句放不下，原先在任意字间折行，「不可用」被拆成
          「… · 1 个不可」+「用」（2026-12-06 真机取证，时间线布局——比「网格」多一个字） */
        saShell.segments(saSkeleton.el("sa-result"), result && unavailable > 0 ? [result, t("core.result.unavailable", { n: unavailable })] : [result]);
        saShell.text("sa-clear", t("core.clear"));
        saShell.hidden(saSkeleton.el("sa-clear"), saFilters.isDefault(s.filters));

        /* 横幅 */
        var bannerText = "";
        var bannerWarn = false;
        if (s.stale) { bannerText = t("core.banner.stale"); bannerWarn = true; }
        else if (scanning && s.items.length) bannerText = t("core.banner.scanning", { n: discovered });
        else if (!scanning && s.phase === "partial") bannerText = t("core.banner.incomplete");
        var banner = saSkeleton.el("sa-banner");
        saShell.text("sa-banner-text", bannerText);
        saShell.hidden(banner, !bannerText);
        banner.classList.toggle("sa-banner-warn", bannerWarn);
        saShell.hidden(saSkeleton.el("sa-banner-retry"), !s.stale);
        saShell.text("sa-banner-retry", t("core.retry"));
        if (bannerText) banner.setAttribute("aria-label", bannerText);

        saShell.renderOverlay(s, scanning, discovered);
        saShell.renderMask(s, masked);

        /* 页脚 */
        var footState = s.stale ? "failed" : s.phase === "error" ? "error" : scanning ? "scanning" : s.phase === "loading" ? ""
          : s.scope.membersComplete ? "complete" : "incomplete";
        var left = saSkeleton.el("sa-foot-left");
        var footText = t("core.footer.index") + (footState ? " · " + t("core.footer." + footState) : "");
        saUtil.clear(left);   // 状态点只是文字前的一个小圆点，不是整段文字的底色
        if (footState === "scanning" || footState === "failed" || footState === "error") {
          saUtil.add(left, saUtil.el("span", "sa-dot" + (footState === "scanning" ? " sa-dot-warn" : " sa-dot-err")));
        }
        left.appendChild(document.createTextNode(footText));
        saShell.text("sa-foot-right", saUtil.validTime(s.updatedAt) ? t("core.footer.right", { time: saUtil.fmtTime(s.updatedAt) }) : "—");
        saShell.renderHelp(s);
        saShell.renderPicker(s);
      },
      kpi: function (key, number, sub, label) {
        var node = saSkeleton.root.querySelector('[data-sa-kpi="' + key + '"]');
        if (!node) return;
        var labelNode = node.querySelector(".sa-kpi-label-text");
        if (labelNode && labelNode.textContent !== label) labelNode.textContent = label;
        saShell.kpiText(node.querySelector(".sa-kpi-num"), number);
        saShell.kpiText(node.querySelector(".sa-kpi-sub"), sub);
      },
      kpiText: function (node, value) {
        if (node && node.textContent !== String(value)) node.textContent = String(value);
      },
      renderFilters: function (s) {
        var t = saI18n.t;
        var sessionEntries = [["", t("core.filter.session.all")]];
        s.sessionOptions.forEach(function (option) {
          sessionEntries.push([option.sessionId, option.title || t("items.timeline.untitled")]);
        });
        if (!s.sessionsComplete) sessionEntries.push(["", t("core.filter.session.more"), true]);
        var sourceEntries = [["", t("core.filter.source.all")]];
        SA_SOURCE_VALUES.forEach(function (value) { sourceEntries.push([value, t("core.source." + value)]); });
        var statusEntries = [["", t("core.filter.status.all")], ["available", t("core.avail.available")], ["unavailable", t("core.filter.status.unavailable")]];
        ["missing", "denied", "changed", "unsupported", "unknown"].forEach(function (value) { statusEntries.push([value, t("core.avail." + value)]); });
        var timeEntries = [["", t("core.filter.time.all")], ["today", t("core.filter.time.today")], ["week", t("core.filter.time.week")]];
        var archivedEntries = SA_ARCHIVED_VALUES.map(function (value) { return [value, t("core.filter.archived." + value)]; });
        var sortEntries = SA_SORTS.map(function (value) { return [value, t("core.sort." + value)]; });
        saShell.select("sa-f-session", sessionEntries, s.filters.session, t("items.col.session"));
        saShell.select("sa-f-source", sourceEntries, s.filters.source, t("items.col.source"));
        saShell.select("sa-f-time", timeEntries, s.filters.time, t("core.filter.time.all"));
        saShell.select("sa-f-status", statusEntries, s.filters.status, t("core.filter.status.all"));
        saShell.select("sa-f-archived", archivedEntries, s.filters.archived, t("core.filter.archived.include"));
        saShell.select("sa-f-sort", sortEntries, s.sort, t("core.sort.recent"));
        saSkeleton.el("sa-f-session").hidden = s.scope.kind !== "project";   // 会话范围不出现会话下拉
        saShell.check("sa-f-agent", s.filters.agent, t("core.filter.agent"));
        saShell.check("sa-f-refs", s.filters.refs, t("core.filter.refs"));
      },
      select: function (id, entries, value, label) {
        var node = saSkeleton.el(id);
        if (!node) return;
        saShell.attr(node, "aria-label", label);
        saShell.fillSelect(node, entries, value || "");
        if (node.value !== (value || "")) node.value = value || "";
      },
      check: function (id, checked, label) {
        var input = saSkeleton.el(id);
        if (!input) return;
        if (input.checked !== !!checked) input.checked = !!checked;
        var text = input.parentNode && input.parentNode.querySelector(".sa-check-label");
        if (text && text.textContent !== label) text.textContent = label;
      },

      /* ---------- 状态层（条目区里的骨架、空态、失败态）---------- */
      renderOverlay: function (s, scanning, discovered) {
        var t = saI18n.t;
        var overlay = saSkeleton.el("sa-overlay");
        var show = !s.items.length && ["loading", "empty", "filtered-empty", "error"].indexOf(s.phase) >= 0;
        saShell.hidden(overlay, !show);
        if (!show) {
          // 状态层退场：卸掉里面的骨架占位等子节点，签名一并作废（下次显示按当时的状态重画）
          if (saShell.overlaySig) { saUtil.clear(overlay); saShell.overlaySig = ""; }
          return;
        }
        var sig = [s.phase, s.snapshotStatus ? "1" : "0", scanning ? discovered : -1, s.error, saI18n.lang, s.capabilities.manualScope ? "1" : "0"].join("|");
        if (sig === saShell.overlaySig) return;
        saShell.overlaySig = sig;
        saUtil.clear(overlay);
        function line(cls, icon, text) {
          var node = saUtil.el("div", cls);
          if (icon) node.appendChild(saUtil.icon(icon));
          if (text != null) node.textContent = text;
          return node;
        }
        function actions() {
          var box = saUtil.el("div", "sa-overlay-actions");
          if (s.phase === "error") saUtil.add(box, saUtil.btn("retry", "", t("core.retry")));
          else if (s.phase === "filtered-empty") saUtil.add(box, saUtil.btn("clear-filters", "", t("core.clear")));
          if (s.phase !== "loading" && s.capabilities.manualScope) saUtil.add(box, saUtil.btn("scope-pick", "", t("core.scope.switch")));
          return box;
        }
        if (s.phase === "loading") {
          if (scanning) {
            var grid = saUtil.el("div", "sa-skel-grid");
            for (var i = 0; i < 12; i += 1) grid.appendChild(saUtil.el("div", "sa-skel"));
            saUtil.add(overlay, grid, line("sa-overlay-title", "", t("core.overlay.scanning", { n: discovered })));
          } else {
            var spin = saUtil.el("div", "sa-overlay-icon");
            var spinIcon = saUtil.icon("refresh");
            spinIcon.classList.add("sa-lb-spin");
            spin.appendChild(spinIcon);
            saUtil.add(overlay, spin, line("sa-overlay-text", "", t("core.overlay.connecting")));
          }
        } else if (s.phase === "empty") {
          saUtil.add(overlay, line("sa-overlay-icon", "folder"), line("sa-overlay-title", "", t("core.empty.title")),
            line("sa-overlay-text", "", t("core.empty.text")), actions());
        } else if (s.phase === "filtered-empty") {
          saUtil.add(overlay, line("sa-overlay-icon", "search"), line("sa-overlay-title", "", t("core.filtered.title")),
            line("sa-overlay-text", "", t("core.filtered.text")), actions());
        } else {
          saUtil.add(overlay, line("sa-overlay-icon", "alert"), line("sa-overlay-title", "", t("core.error.title")),
            line("sa-overlay-text", "", t("core.error." + (s.error || "unavailable"))), actions());
        }
      },

      /* ---------- 全页遮罩（未绑定 / 无权限 / 不支持 / 远程）---------- */
      renderMask: function (s, masked) {
        var t = saI18n.t;
        var mask = saSkeleton.el("sa-mask");
        saShell.hidden(mask, !masked);
        if (!masked) return;
        var sig = [s.phase, s.entry.contextMenu ? "1" : "0", saI18n.lang, s.capabilities.manualScope ? "1" : "0"].join("|");
        if (sig === saShell.maskSig) return;
        saShell.maskSig = sig;
        var icons = { unbound: "images", "permission-denied": "lock", "unsupported-version": "alert", "remote-unavailable": "globe" };
        saUtil.clear(saSkeleton.el("sa-mask-text"));
        saUtil.add(saSkeleton.el("sa-mask-text"), saUtil.el("p", "", { text: t("core.mask." + s.phase + ".text") }));
        if (s.phase === "unbound" && s.entry.contextMenu) {
          saUtil.add(saSkeleton.el("sa-mask-text"), saUtil.el("p", "sa-mask-hint", { text: t("core.mask.unbound.hint") }));
        }
        saShell.text("sa-mask-title", t("core.mask." + s.phase + ".title"));
        var iconBox = saSkeleton.root.querySelector(".sa-mask-icon");
        if (iconBox) {
          saUtil.clear(iconBox);
          iconBox.appendChild(saUtil.icon(icons[s.phase] || "images"));
        }
        var box = saUtil.clear(saSkeleton.el("sa-mask-actions"));
        if (s.phase === "permission-denied") saUtil.add(box, saUtil.btn("grant", "", t("core.grant"), { cls: "sa-btn sa-btn-primary" }));
        if (s.capabilities.manualScope) saUtil.add(box, saUtil.btn("scope-pick", "", t("core.scope.switch")));
      },

      /* ---------- 帮助弹层 ---------- */
      renderHelp: function (s) {
        var help = saSkeleton.el("sa-help");
        saShell.hidden(help, !s.helpOpen);
        var sig = saI18n.lang;
        if (sig === saShell.helpSig) return;
        saShell.helpSig = sig;
        saShell.text("sa-help-title", saI18n.t("core.help.title"));
        saShell.labeled("sa-help", saI18n.t("core.help.title"));
        saShell.labeled("sa-help-close", saI18n.t("core.help.close"), saI18n.t("core.help.close"));
        var lines = saUtil.clear(saSkeleton.el("sa-help-lines"));
        ["1", "2", "3", "4"].forEach(function (n) {
          var row = saUtil.el("div", "sa-help-line");
          saUtil.add(row, saUtil.icon("info"), saUtil.el("span", "", { text: saI18n.t("core.help." + n) }));
          lines.appendChild(row);
        });
      },
      toggleHelp: function (open) {
        var was = saStore.state.helpOpen;
        if (was === !!open) return;
        saStore.set({ helpOpen: !!open });
        if (open) {
          var close = saSkeleton.el("sa-help-close");
          if (close) close.focus();
        } else {
          var btn = saSkeleton.el("sa-help-btn");
          if (btn && saSkeleton.doc.activeElement && saSkeleton.el("sa-help").contains(saSkeleton.doc.activeElement)) btn.focus();
        }
      },
      onHelpClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        var node = target.closest("[data-sa-action]");
        if (node && node.getAttribute("data-sa-action") === "help-close") saShell.toggleHelp(false);
      },
      onHelpKey: function (ev) {
        if (ev.key === "Escape") { saShell.toggleHelp(false); if (ev.preventDefault) ev.preventDefault(); }
      },
      onDocClick: function (ev) {
        var s = saStore.state;
        var help = saSkeleton.el("sa-help");
        if (!s || !s.helpOpen) return;
        var target = ev.target;
        if (target && typeof target.closest === "function" && target.closest("#sa-help")) return;   // 弹层自己的点击由上面的监听处理
        /* 帮助按钮的这一次点击先在根上把弹层打开、再冒泡到这里：不能当成「点了外面」立刻关掉 */
        if (target && typeof target.closest === "function" && target.closest('[data-sa-action="help"]')) return;
        if (target === help) return;
        saShell.toggleHelp(false);
      },

      /* ---------- 范围选择器（界面分册 §17）---------- */
      openPicker: function () {
        var s = saStore.state;
        if (!s.capabilities.manualScope) return;
        saStore.set({ helpOpen: false, picker: Object.assign({}, saFreshState().picker, { open: true }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) { input.value = ""; input.focus(); }
        saShell.loadTargets(null);
      },
      closePicker: function () {
        if (!saStore.state.picker.open) return;
        saShell.pickerSeq += 1;
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { open: false }) });
        var btn = saSkeleton.el("sa-scope-btn");
        if (btn && saSkeleton.doc.activeElement && saSkeleton.el("sa-picker").contains(saSkeleton.doc.activeElement)) btn.focus();
      },
      pickerDenied: function () {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { code: "denied", error: saI18n.t("core.picker.denied") }) });
      },
      /* 列可选范围：先列项目，点某一行进入它的会话列表；每层都有「加载更多」 */
      loadTargets: function (cursor) {
        var s = saStore.state;
        var p = s.picker;
        if (!p.open) return Promise.resolve();
        var seq = ++saShell.pickerSeq;
        saStore.set({ picker: Object.assign({}, p, { loading: true, error: "", code: "" }) });
        var params = p.level === "sessions" ? { project: p.parentToken } : {};
        if (cursor) params.cursor = cursor;
        return saApi.targets(params).then(function (r) {
          if (seq !== saShell.pickerSeq || !saStore.state.picker.open) return;
          var cur = saStore.state.picker;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            var key = r.code === "expired" ? "core.toast.expired" : r.code === "denied" ? "core.picker.denied" : "core.toast.scopeFail";
            saStore.set({ picker: Object.assign({}, cur, { loading: false, code: r.code, error: saI18n.t(key) }) });
            return;
          }
          var items = Array.isArray(r.data.items) ? r.data.items : [];
          saStore.set({ picker: Object.assign({}, cur, {
            items: cursor ? cur.items.concat(items) : items,
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null,
            loading: false, code: "", error: ""
          }) });
        });
      },
      drill: function (token, label) {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { level: "sessions", parentToken: token, parentLabel: label, items: [], nextCursor: null, query: "" }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) input.value = "";
        saShell.loadTargets(null);
      },
      backToProjects: function () {
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { level: "projects", parentToken: "", parentLabel: "", items: [], nextCursor: null, query: "" }) });
        var input = saSkeleton.el("sa-picker-query");
        if (input) input.value = "";
        saShell.loadTargets(null);
      },
      onPickerInput: function (ev) {
        var value = typeof ev.target.value === "string" ? ev.target.value : "";
        saStore.set({ picker: Object.assign({}, saStore.state.picker, { query: value }) });
      },
      /* 下钻用的项目名按令牌从已加载的条目里取（标签是用户数据，只进文本，不进属性——§18） */
      pickerLabel: function (token) {
        var items = saStore.state.picker.items;
        for (var i = 0; i < items.length; i += 1) {
          if (items[i] && items[i].token === token && typeof items[i].label === "string") return items[i].label;
        }
        return "";
      },
      onPickerClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-picker") { saShell.closePicker(); return; }   // 点遮罩关闭
        var actionNode = target.closest("[data-sa-action]");
        var action = actionNode ? actionNode.getAttribute("data-sa-action") : "";
        var row = target.closest("[data-sa-token]");
        if (action === "picker-close") { saShell.closePicker(); return; }
        if (action === "picker-back") { saShell.backToProjects(); return; }
        if (action === "picker-more") { saShell.loadTargets(saStore.state.picker.nextCursor); return; }
        if (action === "grant") { saActions.requestGrant(); return; }
        if (!row || row.getAttribute("aria-disabled") === "true") return;
        var token = row.getAttribute("data-sa-token");
        if (action === "picker-whole") { saActions.pickScope(token); return; }   // 项目行上的「查看整个项目」
        if (row.getAttribute("data-sa-kind") === "session") { saActions.pickScope(token); return; }
        saShell.drill(token, saShell.pickerLabel(token));
      },
      onPickerKey: function (ev) {
        var picker = saSkeleton.el("sa-picker");
        if (ev.key === "Escape") { saShell.closePicker(); if (ev.preventDefault) ev.preventDefault(); return; }
        if (ev.key !== "Tab") return;
        var focusables = picker.querySelectorAll("[data-sa-token], button, input");
        var list = [];
        for (var i = 0; i < focusables.length; i += 1) {
          var node = focusables[i];
          if (node.hidden || node.disabled || (node.parentNode && node.parentNode.hidden)) continue;
          list.push(node);
        }
        if (!list.length) return;
        var active = saSkeleton.doc.activeElement;
        var at = list.indexOf(active);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        if (next !== at || at === -1) {
          list[next].focus();
          if (ev.preventDefault) ev.preventDefault();
        }
      },
      renderPicker: function (s) {
        var t = saI18n.t;
        var picker = saSkeleton.el("sa-picker");
        var p = s.picker;
        saShell.hidden(picker, !p.open);
        if (!p.open) return;
        var sessionsLevel = p.level === "sessions";
        saShell.text("sa-picker-title", t(sessionsLevel ? "core.picker.title.sessions" : "core.picker.title.projects"));
        saShell.text("sa-picker-sub", sessionsLevel ? p.parentLabel : "");
        saSkeleton.el("sa-picker-back").hidden = !sessionsLevel;
        saShell.labeled("sa-picker-back", t("core.picker.back"), t("core.picker.back"));
        saShell.labeled("sa-picker-close", t("core.picker.close"), t("core.picker.close"));
        var query = saSkeleton.el("sa-picker-query");
        var placeholder = t(sessionsLevel ? "core.picker.search.sessions" : "core.picker.search.projects");
        saShell.attr(query, "placeholder", placeholder);
        saShell.labeled("sa-picker-query", placeholder);
        saShell.text("sa-picker-more", t("core.picker.more"));
        saShell.hidden(saSkeleton.el("sa-picker-more"), !p.nextCursor);
        var grant = saSkeleton.el("sa-picker-grant");
        saShell.text("sa-picker-grant", t("core.grant"));
        saShell.hidden(grant, p.code !== "denied");
        saShell.text("sa-picker-error", p.error);
        // 底栏只有错误说明、「去授权」和「加载更多」三样：都没有就整条收起（空结果不留一条带分隔线的空栏）
        saShell.hidden(grant.parentNode, !(p.error || p.nextCursor || p.code === "denied"));
        var sig = [p.items.length, p.query, saI18n.lang, p.loading, sessionsLevel].join("|") + "#" +
          p.items.map(function (item) { return item && typeof item.token === "string" ? item.token : ""; }).join(",");
        if (sig === saShell.pickerSig) return;
        saShell.pickerSig = sig;
        var list = saUtil.clear(saSkeleton.el("sa-picker-list"));
        var needle = p.query.trim().toLowerCase();
        var shown = 0;
        p.items.forEach(function (item) {
          if (!item || typeof item.token !== "string") return;
          var label = typeof item.label === "string" ? item.label : "";
          if (needle && label.toLowerCase().indexOf(needle) < 0) return;
          shown += 1;
          var project = item.kind !== "session";
          var disabled = project && item.remote === true;
          var row = saUtil.el("div", "sa-pickrow", { attrs: {
            "data-sa-token": item.token, "data-sa-kind": project ? "project" : "session",
            role: "button", tabindex: "0" } });
          saShell.attr(row, "aria-disabled", disabled ? "true" : null);
          saShell.attr(row, "aria-label", label + (disabled ? " (" + t("core.picker.remote") + ")" : ""));
          var iconBox = saUtil.el("span", "sa-pickicon");
          iconBox.appendChild(saUtil.icon(project ? "folder" : "message"));
          var meta = disabled ? t("core.picker.remote") : !project && item.archived ? t("core.picker.archived") : "";
          var text = saUtil.add(saUtil.el("div", "sa-picktext"),
            saUtil.el("span", "sa-pickname sa-ellipsis", { text: label || "—" }),
            saUtil.el("span", "sa-pickmeta sa-ellipsis", { text: meta }));
          saUtil.add(row, iconBox, text);
          if (project) saUtil.add(row, saUtil.btn("picker-whole", "", t("core.picker.whole"), { cls: "sa-btn sa-btn-ghost", disabled: disabled, hidden: disabled }));
          list.appendChild(row);
        });
        // 请求失败（没授权 / 令牌过期 / 取不到范围）时列表区留空：说明只在底栏的错误行，这里再写一句会让人以为真的没有范围
        // （真机取证：没授权时列表区写「没有匹配的项」、底栏写「需要会话读取授权」，两句话互相打架）。
        // 加载成功但一条都没有是另一回事：没有搜索词是「没有可选的范围」，按搜索词筛空了才是「没有匹配的项」
        if (!shown && !p.error) {
          list.appendChild(saUtil.el("div", "sa-loading", { text: p.loading ? t("core.picker.loading")
            : p.items.length ? t("core.picker.empty") : t("core.picker.none") }));
        }
      },

      /* ---------- 提示与复制 ---------- */
      toast: function (message) {
        var node = saSkeleton.el("sa-toast");
        if (!node) return;
        if (saShell.toastTimer != null) clearTimeout(saShell.toastTimer);
        saShell.text("sa-toast", message);
        node.hidden = false;
        saShell.toastTimer = saUtil.arm(function () { saShell.toastTimer = null; node.hidden = true; }, 2600);
      },
      copyName: function (name) {
        return saUtil.copyText(name).then(function (ok) {
          saShell.toast(saI18n.t(ok ? "core.toast.copied" : "core.toast.clipboard"));
          return ok;
        });
      }
    };
