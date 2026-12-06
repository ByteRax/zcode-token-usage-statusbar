    /* ---------- 页面动作与数据流（界面分册 §8、§9、§12、§17）----------
       页面不自行轮询：打开与通知到达时取快照，快照说可以显示数据再取首页；滚到末尾取下一页。
       换绑与代际变化一律整页清空重来（saApi.bump 让在途回包作废）；同代际的刷新保留滚动与仍然存在的选中项。 */
    var SA_MASK_PHASES = ["unbound", "permission-denied", "unsupported-version", "remote-unavailable"];
    var SA_FILTER_INPUTS = { "sa-f-session": "session", "sa-f-source": "source", "sa-f-time": "time", "sa-f-status": "status",
      "sa-f-archived": "archived", "sa-f-agent": "agent", "sa-f-refs": "refs" };
    var SA_SESSIONS_MAX = 300;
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
          capabilities: { actions: caps.actions === true, preview: caps.preview === true, manualScope: caps.manualScope === true },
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
        saStore.set(Object.assign({
          items: [], nextCursor: null, filteredCount: 0, listLoaded: false, listLoading: false, moreLoading: false,
          selectedId: "", stale: false,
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
      }
    };
