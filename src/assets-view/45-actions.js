    /* ---------- 页面动作与数据流（界面分册 §8、§9、§12、§17）----------
       页面不自行轮询：打开与通知到达时取快照，快照说可以显示数据再取首页；滚到末尾取下一页。
       换绑与代际变化一律整页清空重来（saApi.bump 让在途回包作废）；同代际的刷新保留滚动与仍然存在的选中项。 */
    var SA_MASK_PHASES = ["unbound", "permission-denied", "unsupported-version", "remote-unavailable"];
    var SA_FILTER_INPUTS = { "sa-f-session": "session", "sa-f-source": "source", "sa-f-time": "time", "sa-f-status": "status",
      "sa-f-archived": "archived", "sa-f-agent": "agent", "sa-f-refs": "refs" };
    var SA_SESSIONS_MAX = 300;
    /* ---------- 文件动作（动作分册 §8、§9）----------
       页面只拿不透明句柄：入参只有 assetId / generation / viewCurrent，应答与通知里没有路径。
       结果靠视图通知到达；兜底是重新获得焦点 / 重新可见、至多 6 次翻倍短查询（250ms 起）与 65 秒处一次长查询。
       所有查询定时器在动作定稿（fileDrop）、换绑（clearData）、关闭（dispose）时清零。不长轮询。 */
    var SA_ACTION_TOOLS = { open: "assets_open", reveal: "assets_reveal", export: "assets_export", copyPath: "assets_copy_path" };
    /* 结果原因 → 文案键（动作分册 §5.5 与 §9 的原因表；同义的标记共用一句，表外的按 actions.fail 兜底） */
    var SA_ACTION_REASON = {
      zero_patch: "actions.reason.zero_patch", bridge_probing: "actions.reason.bridge_probing",
      bridge_unavailable: "actions.reason.bridge", timeout: "actions.reason.bridge", ticket_ttl: "actions.reason.bridge", replayed: "actions.reason.bridge",
      multi_window: "actions.reason.multi_window",
      invalid_path: "actions.reason.deny", outside_staging: "actions.reason.deny", deny_list: "actions.reason.deny",
      unsafe_destination: "actions.reason.deny", same_file: "actions.reason.deny",
      relative_path: "actions.reason.deny", unc_path: "actions.reason.deny", device_path: "actions.reason.deny",
      local_missing: "actions.reason.local_missing", not_regular_file: "actions.reason.not_regular_file",
      size_mismatch: "actions.reason.changed_file", view_current_required: "actions.reason.changed_file",
      too_large: "actions.reason.too_large", executable_file: "actions.reason.executable_file",
      no_original_file: "actions.reason.no_original_file", artifact_missing: "actions.reason.artifact_missing",
      write_failed: "actions.reason.write_failed", open_failed: "actions.reason.open_failed",
      busy: "actions.reason.busy", scope_changed: "actions.reason.scope_changed"
    };
    var SA_POLL_FIRST = 250;
    var SA_POLL_MAX = 6;
    var SA_POLL_LONG = 65000;
    var SA_POLL_COMPENSATE = 30000;   // 状态查询超时后的补偿查询：+30 秒一次，也失败才收口
    var saActions = {
      inited: false,
      started: false,
      unsubs: [],
      observer: null,
      listSeq: 0,
      snapSeq: 0,
      sessionsSeq: 0,
      notifyTimer: null,
      refreshTimer: null,
      searchDebounce: null,
      file: { byRef: {} },

      init: function () {
        if (saActions.inited) return;
        saActions.inited = true;
        var app = saSkeleton.root;
        saActions.searchDebounce = saUtil.debounce(function (value) { saActions.setFilter("query", value); }, 250);
        saActions.unsubs.push(saUtil.on(app, "click", saActions.onClick));
        saActions.unsubs.push(saUtil.on(app, "keydown", saActions.onKey));
        saActions.unsubs.push(saUtil.on(app, "input", saActions.onInput));
        saActions.unsubs.push(saUtil.on(app, "change", saActions.onChange));
        saActions.unsubs.push(saUtil.on(app, "dblclick", saActions.onDblClick));
        /* 等待动作结果的兜底触发（动作分册 §9）：从系统对话框回来时窗口重新获得焦点 / 重新可见 */
        saActions.unsubs.push(saUtil.on(window, "focus", saActions.onWake));
        saActions.unsubs.push(saUtil.on(document, "visibilitychange", saActions.onWake));
        saActions.unsubs.push(saStore.subscribe(saActions.onStore));
        if (typeof ResizeObserver === "function") {
          saActions.observer = new ResizeObserver(function () { saActions.updateWidth(); });
          saActions.observer.observe(app);
        } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("resize", saActions.updateWidth);
          saActions.unsubs.push(function () { window.removeEventListener("resize", saActions.updateWidth); });
        }
        saActions.updateWidth();
        // 初值与缺省相同时不会有变更通知：根元素上的分档要在这里先落一次，窄屏规则（如预览区高度）才生效
        document.documentElement.setAttribute("data-sa-width", saStore.state.width);
      },
      dispose: function () {
        saActions.unsubs.splice(0).forEach(function (off) { off(); });
        if (saActions.observer && typeof saActions.observer.disconnect === "function") saActions.observer.disconnect();
        saActions.observer = null;
        if (saActions.searchDebounce) saActions.searchDebounce.cancel();
        saActions.finishRefresh();
        saActions.fileStopTimers();
        if (saActions.notifyTimer != null) { clearTimeout(saActions.notifyTimer); saActions.notifyTimer = null; }
        saActions.inited = false;
        saActions.started = false;
      },
      onStore: function (state, changed) {
        if (changed.locale) {
          document.title = saI18n.t("core.title");
          document.documentElement.setAttribute("lang", state.locale === "en" ? "en" : "zh-CN");
        }
        if (changed.width) document.documentElement.setAttribute("data-sa-width", state.width);
      },

      /* ---------- 事件（全部委托在 #sa-app 上）---------- */
      onClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-drawer-mask") { saActions.select(""); return; }   // 点抽屉遮罩关详情
        var actionNode = target.closest("[data-sa-action]");
        if (actionNode) {
          var itemNode = target.closest("[data-sa-id]");
          if (saActions.runAction(actionNode.getAttribute("data-sa-action"), actionNode, itemNode ? itemNode.getAttribute("data-sa-id") : "")) {
            if (ev.preventDefault) ev.preventDefault();
            return;
          }
        }
        var tab = target.closest("[data-sa-type]");
        if (tab && tab.classList.contains("sa-tab")) { saActions.setFilter("type", tab.getAttribute("data-sa-type")); return; }
        var segBtn = target.closest("[data-sa-set-layout]");
        if (segBtn) { saActions.setLayout(segBtn.getAttribute("data-sa-set-layout")); return; }
        var head = target.closest("[data-sa-group]");
        if (head) { saItems.toggleGroup(head.getAttribute("data-sa-group")); return; }
        var row = target.closest("[data-sa-id]");
        if (row) saActions.select(row.getAttribute("data-sa-id"));
      },
      /* 动作名 → 行为；返回 true 表示已处理（不再往下做条目选择） */
      runAction: function (action, node, id) {
        var s = saStore.state;
        var asset = saItems.find(id || s.selectedId);
        switch (action) {
          case "scope-pick": saShell.openPicker(); return true;
          case "refresh": saActions.refresh(); return true;
          case "help": saShell.toggleHelp(!saStore.state.helpOpen); return true;
          case "filter-toggle": {
            var open = !s.filterRowOpen;
            saStore.set({ filterRowOpen: open });
            if (open) saActions.loadSessions();
            return true;
          }
          case "clear-filters": saActions.clearFilters(); return true;
          case "retry": saActions.retry(); return true;
          case "grant": saActions.requestGrant(); return true;
          case "detail-close": saActions.select(""); return true;
          case "preview":
            if (asset) saActions.openPreview(asset.assetId, node);
            return true;
          case "copy-name":
            if (asset) saShell.copyName(asset.name);
            return true;
          case "scope-session":
            saActions.pickSessionScope(node.getAttribute("data-sa-session") || (asset && asset.sessionId) || "");
            return true;
          case "scope-project": saActions.pickParentScope(); return true;
          case "refs-more": saDetail.loadMoreRefs(); return true;
          case "refs-open-session": saDetail.openRefSession(node.getAttribute("data-sa-ref") || ""); return true;
          case "file-open": saActions.runFile("open", asset); return true;
          case "file-reveal": saActions.runFile("reveal", asset); return true;
          case "file-export": saActions.runFile("export", asset); return true;
          case "file-copypath": saActions.runFile("copyPath", asset); return true;
          case "file-confirm": saActions.confirmChanged(); return true;
          case "file-cancel": saActions.dismissChanged(); return true;
          default: return false;
        }
      },
      onDblClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        var row = target.closest("[data-sa-id]");
        if (row) saActions.openPreview(row.getAttribute("data-sa-id"), row);
      },
      onInput: function (ev) {
        if (!ev.target || ev.target.id !== "sa-search") return;
        var value = typeof ev.target.value === "string" ? ev.target.value : "";
        saStore.set({ searchDraft: value });
        var query = value.trim();
        if (query.length > 200) {
          saActions.searchDebounce.cancel();   // 输入框里已经是超长词：此前在途的防抖一并撤掉，不发请求
          saShell.toast(saI18n.t("core.toast.queryTooLong"));
          return;
        }
        saActions.searchDebounce.call(query);
      },
      onChange: function (ev) {
        var key = SA_FILTER_INPUTS[ev.target && ev.target.id];
        if (key) {
          saActions.setFilter(key, ev.target.type === "checkbox" ? ev.target.checked === true : ev.target.value);
          return;
        }
        if (ev.target && ev.target.id === "sa-f-sort") saActions.setSort(ev.target.value);
      },
      onKey: function (ev) {
        if (ev.defaultPrevented) return;
        if (saItems.handleKey(ev)) return;
        var s = saStore.state;
        if (ev.key === "Tab" && s.selectedId && s.width !== "wide") return saActions.trapDetail(ev);   // 抽屉形态的详情是模态的
        if (ev.key !== "Escape") return;
        if (s.helpOpen) saShell.toggleHelp(false);
        else if (s.selectedId && s.width !== "wide") saActions.select("");   // 抽屉形态的详情：Esc 关闭
        else return;
        if (ev.preventDefault) ev.preventDefault();
      },

      /* 焦点陷阱：抽屉打开期间 Tab / Shift+Tab 只在抽屉内可操作的元素之间循环，到不了遮罩后面的列表与框架区 */
      trapDetail: function (ev) {
        var root = saSkeleton.el("sa-detail");
        if (!root) return false;
        var nodes = root.querySelectorAll("button, [tabindex]");
        var list = [];
        for (var i = 0; i < nodes.length; i += 1) if (!nodes[i].disabled && !nodes[i].hidden) list.push(nodes[i]);
        if (!list.length) return false;
        var at = list.indexOf(document.activeElement);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        list[next].focus();
        if (ev.preventDefault) ev.preventDefault();
        return true;
      },

      /* ---------- 数据流 ---------- */
      start: function () {
        if (saActions.started) return Promise.resolve();
        saActions.started = true;
        return saActions.reload();
      },
      isScanning: function () {
        var s = saStore.state;
        if (s.progress) return s.progress.state !== "complete";
        return s.snapshotStatus === "loading";
      },
      isMasked: function () { return SA_MASK_PHASES.indexOf(saStore.state.phase) >= 0; },
      /* 由快照状态与已加载的数据推导页面状态（界面分册 §8 的表） */
      derivePhase: function () {
        var s = saStore.state;
        var status = s.snapshotStatus;
        var phase;
        if (status === "unbound" || status === "permission-denied" || status === "unsupported-version" || status === "remote-unavailable") {
          phase = status;
        } else if (saActions.isScanning()) {
          phase = s.items.length ? "partial" : "loading";
        } else if (!s.items.length && !s.listLoaded) {
          phase = "loading";
        } else if (!s.items.length) {
          phase = saFilters.isDefault(s.filters) ? "empty" : "filtered-empty";
        } else {
          phase = s.scope.membersComplete ? "ready" : "partial";
        }
        saStore.set({ phase: phase });
      },
      applySnapshot: function (data) {
        var scope = data.scope && typeof data.scope === "object" ? data.scope : {};
        var caps = data.capabilities && typeof data.capabilities === "object" ? data.capabilities : {};
        var entry = data.entry && typeof data.entry === "object" ? data.entry : {};
        saStore.set({
          snapshotStatus: typeof data.status === "string" ? data.status : "error",
          generation: typeof data.generation === "number" ? data.generation : 0,
          scope: {
            kind: scope.kind === "project" || scope.kind === "session" ? scope.kind : "",
            label: typeof scope.label === "string" ? scope.label : "",
            sessions: typeof scope.sessions === "number" ? scope.sessions : 0,
            membersComplete: scope.membersComplete !== false
          },
          capabilities: { actions: caps.actions === true, preview: caps.preview === true, manualScope: caps.manualScope === true,
            actionsReason: typeof caps.actionsReason === "string" ? caps.actionsReason : "" },
          entry: { contextMenu: entry.contextMenu === true },
          progress: data.progress && typeof data.progress === "object" ? data.progress : null,
          snapshotCounts: data.counts && typeof data.counts === "object" ? data.counts : null,
          updatedAt: Date.now()
        });
        saActions.derivePhase();
      },
      /* 换绑、重置、发现未绑定时的统一清空：旧数据、选择、详情、缩略图与在途请求一律不留 */
      clearData: function (extra) {
        saApi.bump();
        saActions.listSeq += 1;
        saThumbs.reset();
        saLightbox.close();
        saActions.fileStopTimers();   // 换绑 / 重置：待定动作的查询定时器一并清零（动作分册 §9）
        saStore.set(Object.assign({
          items: [], nextCursor: null, filteredCount: 0, listLoaded: false, listLoading: false, moreLoading: false,
          selectedId: "", stale: false, fileActions: { pending: {}, ask: null },
          references: { items: [], nextCursor: null, loading: false, error: "" }, groupsCollapsed: {}
        }, extra || {}));
      },
      /* 取快照。回 null 表示没有可用的结果（失败、被顶掉或已作废） */
      refreshSnapshot: function () {
        var seq = ++saActions.snapSeq;
        return saApi.snapshot().then(function (r) {
          if (seq !== saActions.snapSeq) return null;
          if (!r.ok) {
            var s = saStore.state;
            if (r.code === "cancelled") return null;
            if (s.generation > 0 && (s.items.length || s.snapshotStatus)) { saStore.set({ stale: true }); return null; }
            saStore.set({ phase: "error", error: r.code === "timeout" ? "timeout" : r.code === "denied" ? "denied" : "unavailable", listLoaded: true });
            return null;
          }
          if (SA_MASK_PHASES.indexOf(r.data.status) >= 0) saActions.clearData();   // 未绑定 / 权限失效：旧数据一律不留（§8）
          saActions.applySnapshot(r.data);
          return r.data;
        });
      },
      /* 整页重置后重取：打开、选定新范围、加载失败后的重试。
         筛选与搜索词一并回到缺省（与被右键打开同一条路径）：旧范围的会话筛选对
         新范围没有意义，留着只会得到一个解释不了的空结果。布局与排序保留。 */
      reload: function (extra) {
        saActions.finishRefresh();
        saItems.resetScroll();
        var input = saSkeleton.el("sa-search");
        if (input) input.value = "";
        saActions.clearData(Object.assign({ filters: saFilters.defaults(), searchDraft: "",
          snapshotCounts: null, collectionCounts: null, sessionOptions: [], sessionsComplete: true,
          sessionsLoading: false, phase: "loading" }, extra || {}));
        saActions.sessionsSeq += 1;
        return saActions.refreshSnapshot().then(function (data) {
          if (!data || saActions.isMasked()) return;   // 未绑定 / 无权限 / 不支持：只显示遮罩，不取列表
          // 会话下拉的选项等筛选行第一次展开才取；筛选行本来就开着（换了范围）时补一次
          var more = saStore.state.filterRowOpen ? saActions.loadSessions() : null;
          return Promise.all([saActions.loadFirst(), more]);
        });
      },
      onNotify: function (uri) {
        if (uri && uri !== saApi.STATE_URI) return;
        if (saActions.notifyTimer != null) return;
        saActions.notifyTimer = saUtil.arm(saActions.sync, 500);   // 至多 500 ms 合并一次
      },
      sync: function () {
        saActions.notifyTimer = null;
        saActions.finishRefresh();
        saActions.pollFileActions();   // 通知到达：待定动作先查一次状态（动作分册 §9 的主通道）
        var wasGeneration = saStore.state.generation;
        var wasScanning = saActions.isScanning();
        return saActions.refreshSnapshot().then(function (data) {
          if (!data) return;
          if (saStore.state.generation !== wasGeneration) return saActions.reload({});   // 代际变了：整页清空重来
          if (wasScanning && !saActions.isScanning()) return saActions.loadFirst({ keepSelection: true });   // 扫描完成：静默重取首页
        });
      },
      /* 取首页（后来的调用顶掉先来的）；keepSelection 为真时保留滚动与仍然存在的选中项 */
      loadFirst: function (opts) {
        var keep = !!(opts && opts.keepSelection);
        var seq = ++saActions.listSeq;
        saStore.set({ listLoading: true });
        return saApi.list(saFilters.toParams(saStore.state.filters, saStore.state.sort)).then(function (r) {
          if (seq !== saActions.listSeq) return;
          if (!r.ok) { saActions.listFailed(r, false); return; }
          var d = r.data;
          var items = Array.isArray(d.items) ? d.items : [];
          var patch = {
            items: items,
            nextCursor: typeof d.nextCursor === "string" && d.nextCursor ? d.nextCursor : null,
            listLoaded: true, listLoading: false, moreLoading: false, stale: false,
            filteredCount: typeof d.filteredCount === "number" ? d.filteredCount : items.length,
            collectionCounts: d.counts && typeof d.counts === "object" ? d.counts : null,
            updatedAt: Date.now()
          };
          if (saStore.state.selectedId && !saItems.findIn(items, saStore.state.selectedId)) patch.selectedId = "";
          saStore.set(patch);
          if (d.complete === true && saActions.isScanning()) saActions.refreshSnapshot();
          saActions.derivePhase();
        });
      },
      loadMore: function () {
        var s = saStore.state;
        if (!s.nextCursor || s.moreLoading || s.listLoading) return Promise.resolve();
        saStore.set({ moreLoading: true });
        var params = saFilters.toParams(s.filters, s.sort);
        params.cursor = s.nextCursor;
        return saApi.list(params).then(function (r) {
          if (saStore.state.moreLoading === false && r.code === "cancelled") return;
          if (!r.ok) { saActions.listFailed(r, true); return; }
          var d = r.data;
          saStore.set({
            items: saStore.state.items.concat(Array.isArray(d.items) ? d.items : []),
            nextCursor: typeof d.nextCursor === "string" && d.nextCursor ? d.nextCursor : null,
            moreLoading: false, stale: false,
            filteredCount: typeof d.filteredCount === "number" ? d.filteredCount : saStore.state.filteredCount,
            updatedAt: Date.now()
          });
        });
      },
      listFailed: function (r, append) {
        var s = saStore.state;
        if (r.code === "cancelled") return;
        saStore.set({ listLoading: false, moreLoading: false });
        if (r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "scope_unbound" || r.code === "denied") {
          saActions.sync();
          return;
        }
        if (r.code === "unavailable" && r.reason === "cursor_mismatch") {   // 游标与数据不再对得上：回到首页重取
          saActions.loadFirst({ keepSelection: true });
          return;
        }
        if (!append && s.items.length === 0 && !s.listLoaded) {
          saStore.set({ phase: "error", error: r.code === "timeout" ? "timeout" : "unavailable", listLoaded: true });
          return;
        }
        saStore.set({ stale: true, listLoaded: true });   // 仍有同一代际的旧数据：保留并给出横幅
      },
      retry: function () {
        var s = saStore.state;
        if (s.phase === "error" && s.items.length === 0) return saActions.reload({});
        saStore.set({ stale: false });
        return saActions.refreshSnapshot().then(function (data) {
          if (data && !saActions.isMasked()) return saActions.loadFirst({ keepSelection: true });
        });
      },
      /* 头部刷新：转圈到通知到达或超时 */
      refresh: function () {
        var s = saStore.state;
        if (s.refreshing || !s.generation) return Promise.resolve();
        saStore.set({ refreshing: true });
        saActions.refreshTimer = saUtil.arm(saActions.finishRefresh, 8000);
        return saApi.refresh().then(function (r) {
          if (!r.ok) {
            saActions.finishRefresh();
            if (r.code === "timeout") saStore.set({ stale: true });
            else if (r.code !== "cancelled") saActions.sync();
          }
        });
      },
      finishRefresh: function () {
        if (saActions.refreshTimer != null) { clearTimeout(saActions.refreshTimer); saActions.refreshTimer = null; }
        if (saStore.state && saStore.state.refreshing) saStore.set({ refreshing: false });
      },
      /* 申请授权只由用户的显式点击触发 */
      requestGrant: function () {
        var fromPicker = saStore.state.picker.open;
        return saApi.requestGrant().then(function (r) {
          if (!r.ok || r.data.granted !== true) {
            if (!r.ok && r.code === "cancelled") return;
            if (!r.ok && r.code === "unavailable") {   // 宿主弹不出授权框：告诉用户另一条路
              saShell.toast(saI18n.t("core.toast.grantUnavailable"));
              return;
            }
            saShell.toast(saI18n.t(r.code === "denied" ? "core.toast.denied" : "core.toast.grantDenied"));
            return;
          }
          saShell.closePicker();
          return saActions.reload({}).then(function () {
            // 授权是在未绑定遮罩的选择器里申请的：授权后范围还在等人选，把选择器重新打开；已绑定的实例重取后直接恢复
            if (fromPicker && saStore.state.phase === "unbound") saShell.openPicker();
          });
        });
      },
      /* 会话下拉的选项：只在项目范围、筛选行第一次展开时取，至多 300 个成员 */
      loadSessions: function () {
        var s = saStore.state;
        if (s.scope.kind !== "project" || s.sessionsLoading || s.sessionOptions.length || !s.sessionsComplete) return Promise.resolve();
        saStore.set({ sessionsLoading: true });
        var seq = ++saActions.sessionsSeq;
        var seen = {};
        var options = [];
        function page(cursor, retried) {
          return saApi.sessions(cursor).then(function (r) {
            if (seq !== saActions.sessionsSeq) return;
            if (!r.ok) {
              if (r.reason === "cursor_mismatch" && !retried) return page(null, true);   // 成员清单变了：从头取一次
              saStore.set({ sessionsLoading: false });
              return;
            }
            (Array.isArray(r.data.items) ? r.data.items : []).forEach(function (item) {
              if (item && typeof item.sessionId === "string" && item.sessionId && !seen[item.sessionId]) {
                seen[item.sessionId] = true;
                options.push({ sessionId: item.sessionId, title: typeof item.title === "string" ? item.title : "", archived: item.archived === true });
              }
            });
            var next = typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null;
            if (next && options.length < SA_SESSIONS_MAX) return page(next, retried);
            var capped = options.length > SA_SESSIONS_MAX;   // 整页并入后可能越过 300：截到 300 并按未取全处理
            if (capped) options.length = SA_SESSIONS_MAX;
            saStore.set({ sessionOptions: options, sessionsComplete: !next && !capped, sessionsLoading: false });
          });
        }
        return page(null, false);
      },

      /* ---------- 动作 ---------- */
      select: function (id) {
        if (saStore.state.selectedId === id) return;
        if (id) saDetail.noteTrigger();   // 关闭详情后焦点回到选中的条目（开着详情换一条时跟着换）
        saStore.set({ selectedId: id && saItems.find(id) ? id : "" });
      },
      openPreview: function (id, trigger) {
        var asset = saItems.find(id);
        if (!asset) return;
        if (!saStore.state.capabilities.preview || !saUtil.previewMode(asset)) {
          saShell.toast(saI18n.t("items.thumb.unavailable"));
          return;
        }
        saActions.select(id);
        saLightbox.open(asset, trigger || null);
      },
      /* 任一筛选或排序变化：清游标、取首页、回到滚动顶部；选中项不在新结果里就取消选中
         （取消与否由首页回包按结果判定，不提前清：仍在结果里的选中项保留） */
      reloadList: function () {
        saItems.resetScroll();
        return saActions.loadFirst();
      },
      setFilter: function (key, value) {
        if (!(key in SA_FILTER_DEFAULTS)) return;
        if (saStore.state.filters[key] === value) return;   // 点了已经生效的选项：不重取
        var filters = Object.assign({}, saStore.state.filters);
        filters[key] = value;
        if (saStore.set({ filters: filters }).filters) saActions.reloadList();
      },
      setSort: function (sort) {
        if (SA_SORTS.indexOf(sort) < 0 || saStore.state.sort === sort) return;
        saStore.set({ sort: sort });
        saActions.reloadList();
      },
      setLayout: function (layout) {
        if (["grid", "list", "timeline"].indexOf(layout) < 0) return;
        saStore.set({ layout: layout });   // 布局切换不重取
      },
      clearFilters: function () {
        var input = saSkeleton.el("sa-search");
        if (saFilters.isDefault(saStore.state.filters) && !saStore.state.searchDraft) return;
        saActions.searchDebounce.cancel();
        saStore.set({ filters: saFilters.defaults(), searchDraft: "" });
        if (input) input.value = "";
        saActions.reloadList();
      },
      updateWidth: function () {
        var app = saSkeleton.root;
        var width = app ? app.clientWidth : 0;
        if (!width && typeof window !== "undefined") width = window.innerWidth || 0;
        var name = width >= 1000 ? "wide" : width >= 600 ? "mid" : "narrow";
        if (saStore.state.width !== name) saStore.set({ width: name });
      },
      /* 选定范围：与被右键打开走同一条路径——页面重置到新代际与新范围 */
      pickScope: function (token) {
        if (typeof token !== "string" || !token) return Promise.resolve();
        return saApi.selectScope(token).then(function (r) {
          if (!r.ok) { saActions.scopeFailed(r); return; }
          saShell.closePicker();
          return saActions.reload({});
        });
      },
      scopeFailed: function (r) {
        var key = r.code === "expired" ? "core.toast.expired"
          : r.code === "remote_unsupported" ? "core.toast.remote"
          : r.code === "denied" ? "core.toast.denied" : "core.toast.scopeFail";
        saShell.toast(saI18n.t(key));
        if (r.code === "denied") saShell.pickerDenied();
      },
      pickSessionScope: function (sessionId) {
        if (typeof sessionId !== "string" || !sessionId) return Promise.resolve();
        return saApi.targets({ session: sessionId }).then(function (r) {
          if (!r.ok) {
            if (r.code === "scope_mismatch") saShell.toast(saI18n.t("core.toast.scopeFail"));
            else saActions.scopeFailed(r);
            return;
          }
          saActions.pickFirstTarget(r.data, "core.toast.scopeFail");
        });
      },
      pickParentScope: function () {
        return saApi.targets({ parent: true }).then(function (r) {
          if (!r.ok) {
            if (r.code === "scope_mismatch") saShell.toast(saI18n.t("core.toast.noProject"));
            else saActions.scopeFailed(r);
            return;
          }
          saActions.pickFirstTarget(r.data, "core.toast.noProject");
        });
      },
      pickFirstTarget: function (data, failKey) {
        var first = data && Array.isArray(data.items) ? data.items[0] : null;
        if (first && typeof first.token === "string" && first.token) saActions.pickScope(first.token);
        else saShell.toast(saI18n.t(failKey));
      },

      /* ---------- 文件动作（动作分册 §8、§9）---------- */
      /* 启用矩阵：能力位为假 → 全部禁用（按 actionsReason 给原因）；已知不可用（missing / denied / unsupported）
         → 禁用并写原因；附件类（integrity 不是 mutable）→ 定位与复制路径禁用；同一资源有在途动作 → 禁用并显示在途文案 */
      fileGate: function (asset, which) {
        var s = saStore.state;
        var pend = s.fileActions.pending[asset.assetId];
        if (pend) return { disabled: true, title: saI18n.t(pend.action === "export" ? "actions.pendingExport" : "actions.pending") };
        if (asset.availability === "missing") return { disabled: true, title: saI18n.t("actions.reason.local_missing") };
        if (asset.availability === "denied") return { disabled: true, title: saI18n.t("actions.reason.deny") };
        if (asset.availability === "unsupported") return { disabled: true, title: saI18n.t("actions.reason.unsupported") };
        if ((which === "reveal" || which === "copyPath") && asset.integrity !== "mutable") {
          return { disabled: true, title: saI18n.t("actions.reason.no_file") };
        }
        return { disabled: false, title: "" };
      },
      /* 入口只有详情栏动作行与预览浮层工具栏（卡片与列表行不加入口）；同一资源一次只放一个动作 */
      runFile: function (action, asset) {
        if (!asset || !SA_ACTION_TOOLS[action]) return;
        var s = saStore.state;
        if (!s.capabilities.actions || s.fileActions.pending[asset.assetId]) return;
        /* 防御纵深：程序化派发（浮层、测试、以后的新入口）也绕不过启用矩阵——
           缺失 / 无权限 / 不支持 / 附件类的定位与复制路径在这里再拦一道 */
        if (saActions.fileGate(asset, action).disabled) return;
        var ask = s.fileActions.ask;
        if (ask && ask.assetId === asset.assetId) {   // 旧的问题还没答又起了别的动作：问题按被搁置处理
          saStore.set({ fileActions: Object.assign({}, s.fileActions, { ask: null }) });
        }
        saApi.fileAction(SA_ACTION_TOOLS[action], asset.assetId, false).then(function (r) {
          saActions.fileReply(action, asset.assetId, false, r);
        });
      },
      /* 票据写好（{actionRef, action}）→ 挂在途与查询调度；同步失败 → changed 问一次，其余按原因提示 */
      fileReply: function (action, assetId, viewCurrent, r) {
        if (r.ok) {
          var ref = r.data && typeof r.data.actionRef === "string" ? r.data.actionRef : "";
          if (!ref) { saShell.toast(saI18n.t("actions.fail")); return; }
          saActions.fileTrack(ref, action, assetId);
          return;
        }
        if (r.code === "cancelled") return;
        if (r.code === "changed") {
          if (!viewCurrent) {
            /* 资源已被后台刷新挤出列表时不再提问：问题渲染在详情栏的动作区里，列表里没有它就永远看不见，
               只会留下一个没人能答的悬挂状态——改按「文件已改变」提示收口（不造不可见的状态） */
            if (!saItems.find(assetId)) { saShell.toast(saI18n.t("actions.reason.changed_file")); return; }
            /* 问题渲染在详情栏的动作区里：浮层开着先收起（它是模态的，盖着详情栏；关闭时会把焦点送回触发元素，
               所以要赶在下面的落点之前），这份资源没选进详情栏时选进去（浮层里前后切换过就会这样）；
               最后一次更新把焦点交给详情分片的 settleFocus，落到「打开现在的文件」 */
            if (saLightbox.isOpen()) saLightbox.close();
            if (saStore.state.selectedId !== assetId) saActions.select(assetId);
            saDetail.askFocus = true;
            saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { ask: { assetId: assetId, action: action } }) });
            return;
          }
          saActions.fileFail(r);
          return;
        }
        if (r.code === "stale_generation" || r.code === "scope_unbound" || r.code === "scope_mismatch") { saActions.sync(); return; }
        saActions.fileFail(r);
      },
      failText: function (reason, code) {
        var key = reason && SA_ACTION_REASON[reason] ? SA_ACTION_REASON[reason]
          : code === "denied" ? "actions.reason.deny"
          : code && SA_ACTION_REASON[code] ? SA_ACTION_REASON[code]
          : "actions.fail";
        return saI18n.t(key);
      },
      fileFail: function (r) { saShell.toast(saActions.failText(r.reason, r.code)); },
      /* 在途登记：状态以 assets_action_status 为准；期间按钮由启用矩阵禁用（fileGate）。
         同一 actionRef 已有 entry（理论上不该发生，防御扩展进程重发票据）：先撤旧 entry 的全部调度再登记新的，
         短查询与长查询的预算不双耗 */
      fileTrack: function (actionRef, action, assetId) {
        var old = saActions.file.byRef[actionRef];
        if (old) saActions.fileClearTimers(old);
        var entry = { action: action, assetId: assetId, polls: 0, timer: null, longTimer: null, compTimer: null };
        saActions.file.byRef[actionRef] = entry;
        var pend = Object.assign({}, saStore.state.fileActions.pending);
        pend[assetId] = { actionRef: actionRef, action: action };
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { pending: pend }) });
        entry.timer = saUtil.arm(function () { entry.timer = null; saActions.fileStep(actionRef); }, SA_POLL_FIRST);
        entry.longTimer = saUtil.arm(function () { entry.longTimer = null; saActions.filePoll(actionRef); }, SA_POLL_LONG);
      },
      fileClearTimers: function (entry) {
        if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
        if (entry.longTimer != null) { clearTimeout(entry.longTimer); entry.longTimer = null; }
        if (entry.compTimer != null) { clearTimeout(entry.compTimer); entry.compTimer = null; }
      },
      /* 短查询步进：间隔 250ms 起翻倍，至多 6 次（250 / 500 / 1000 / 2000 / 4000 / 8000）；65 秒的长查询单独一拍 */
      fileStep: function (actionRef) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        entry.polls += 1;
        saActions.filePoll(actionRef);
        if (!saActions.file.byRef[actionRef]) return;   // 这一拍里定稿了：不再排下一拍
        if (entry.polls < SA_POLL_MAX) {
          entry.timer = saUtil.arm(function () { entry.timer = null; saActions.fileStep(actionRef); }, SA_POLL_FIRST * Math.pow(2, entry.polls));
        }
      },
      /* 状态查询：短链、长查询、兜底通道与补偿查询共用。opts.comp = 这次是补偿查询。
         超时 / 一时调不动（30-api 归一出的这两种没有 error，工具没给裁决）≠ 主桥死：
         不结算、保持 pending、停掉短链（别再喂注定挂死的查询），安排一次 +30 秒的补偿；
         迟到的原始查询失败不叠加、等补偿定夺；补偿自己再失败才按 failed/timeout 收口（提示照旧按原因表）。
         工具给了 error 是动作本身的失败裁决（30-api 原样透传），立即收口，不让用户多等 30 秒 */
      filePoll: function (actionRef, opts) {
        if (!saActions.file.byRef[actionRef]) return;
        return saApi.actionStatus(actionRef).then(function (r) {
          var entry = saActions.file.byRef[actionRef];
          if (!entry) return;   // 定稿 / 换绑 / 关闭后迟到的应答：丢弃
          if (!r.ok) {
            if (r.code === "cancelled") return;
            if (!r.error && (r.code === "timeout" || r.code === "unavailable")) {
              if (opts && opts.comp) { saActions.fileSettle(actionRef, "failed", r.reason || "", r.code); return; }
              if (entry.compTimer != null) return;   // 已有补偿在途：迟到的原始查询失败不再叠加
              if (entry.timer != null) { clearTimeout(entry.timer); entry.timer = null; }
              entry.compTimer = saUtil.arm(function () { entry.compTimer = null; saActions.filePoll(actionRef, { comp: true }); }, SA_POLL_COMPENSATE);
              return;
            }
            /* 句柄不在了（扩展进程换代或条目已清理，动作分册 §8）：结果拿不到，按失败收口，不悬着也不谎报成功 */
            saActions.fileSettle(actionRef, "failed", r.reason || "", r.code);
            return;
          }
          var d = r.data;
          var status = d && typeof d.status === "string" ? d.status : "";
          if (status === "succeeded" || status === "cancelled" || status === "failed") {
            /* scope_changed 的标记在应答顶层（{status:'cancelled', reason:'scope_changed'}）；老形状的 error.reason 兼容 */
            var reason = d && typeof d.reason === "string" && d.reason ? d.reason
              : d && d.error && typeof d.error.reason === "string" ? d.error.reason : "";
            saActions.fileSettle(actionRef, status, reason,
              d && d.error && typeof d.error.code === "string" ? d.error.code : "");
          }
        });
      },
      /* 终态：提示只用常量文案（没有路径与文件名）；成功在定稿之后才说，pending 从不提示。
         cancelled 且带 scope_changed 标记（范围切换把动作作废）给专属句，其余取消仍是一句「已取消」 */
      fileSettle: function (actionRef, status, reason, code) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        saActions.fileDrop(actionRef);
        if (status === "succeeded") saShell.toast(saI18n.t(SA_ACTION_TOOLS[entry.action] ? "actions.ok." + entry.action : "actions.fail"));
        else if (status === "cancelled") saShell.toast(saI18n.t(reason === "scope_changed" ? "actions.reason.scope_changed" : "actions.cancelled"));
        else saShell.toast(saActions.failText(reason, code));
      },
      fileDrop: function (actionRef) {
        var entry = saActions.file.byRef[actionRef];
        if (!entry) return;
        delete saActions.file.byRef[actionRef];
        saActions.fileClearTimers(entry);
        var pend = Object.assign({}, saStore.state.fileActions.pending);
        if (pend[entry.assetId] && pend[entry.assetId].actionRef === actionRef) delete pend[entry.assetId];
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { pending: pend }) });
      },
      /* 兜底触发共用：通知（sync）、重新获得焦点 / 重新可见；都不动短查询的预算 */
      pollFileActions: function () {
        Object.keys(saActions.file.byRef).forEach(function (actionRef) { saActions.filePoll(actionRef); });
      },
      onWake: function () {
        if (document.visibilityState === "hidden") return;
        saActions.pollFileActions();
      },
      /* 换绑 / 关闭：查询定时器清零、在途清空（回包到达后按 epoch 丢弃）。store 的清空走 clearData 的补丁 */
      fileStopTimers: function () {
        var entries = saActions.file.byRef;
        saActions.file.byRef = {};
        Object.keys(entries).forEach(function (actionRef) { saActions.fileClearTimers(entries[actionRef]); });
      },
      /* 已变动的文件：在详情栏里内联问一次（不用 confirm）。确认后带 viewCurrent: true 重发同一动作；取消什么都不做 */
      confirmChanged: function () {
        var ask = saStore.state.fileActions.ask;
        if (!ask || !SA_ACTION_TOOLS[ask.action]) return;
        saStore.set({ fileActions: Object.assign({}, saStore.state.fileActions, { ask: null }) });
        saApi.fileAction(SA_ACTION_TOOLS[ask.action], ask.assetId, true).then(function (r) {
          saActions.fileReply(ask.action, ask.assetId, true, r);
        });
      },
      dismissChanged: function () {
        var s = saStore.state;
        if (!s.fileActions.ask) return;
        saStore.set({ fileActions: Object.assign({}, s.fileActions, { ask: null }) });
      }
    };
