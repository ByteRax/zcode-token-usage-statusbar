    /* ---------- 详情栏（界面分册 §16）：缩略图、属性、动作与引用列表 ----------
       选中条目后显示。P3 只渲染能用的动作：快速预览、复制文件名、切到该会话或所属项目的范围；
       文件动作（打开、定位、另存为）等 capabilities.actions 为真才有，这里不摆假按钮。 */
    var saDetail = {
      inited: false,
      unsubs: [],
      refsSeq: 0,
      sig: "",
      assetSig: "",
      refsSig: "",
      thumbBox: null,
      trigger: null,
      enterFocus: false,
      askFocus: false,      // 刚提出「文件变了」的问题：下一次 settleFocus 把焦点送到「打开现在的文件」

      init: function () {
        if (saDetail.inited) return;
        saDetail.inited = true;
        saDetail.unsubs.push(saStore.subscribe(saDetail.onStore));
      },
      dispose: function () {
        saDetail.unsubs.splice(0).forEach(function (off) { off(); });
        if (saDetail.thumbBox) saThumbs.detach(saDetail.thumbBox);
        saDetail.thumbBox = null;
        saDetail.sig = saDetail.assetSig = saDetail.refsSig = "";
        saDetail.trigger = null;
        saDetail.enterFocus = false;
        saDetail.askFocus = false;
        saDetail.inited = false;
      },
      onStore: function (state, changed) {
        if (changed.selectedId || changed.items || changed.capabilities || changed.scope || changed.locale || changed.fileActions) saDetail.render();
        else if (changed.references) saDetail.renderRefs();
      },

      render: function () {
        var s = saStore.state;
        var t = saI18n.t;
        var body = saSkeleton.el("sa-detail-body");
        if (!body) return;
        var asset = saItems.find(s.selectedId);
        saShell.labeled("sa-detail", t("core.detail.title"));
        saShell.labeled("sa-detail-close", t("core.detail.close"), t("core.detail.close"));
        var pend = asset && s.fileActions.pending[asset.assetId] ? s.fileActions.pending[asset.assetId].action : "";
        var ask = asset && s.fileActions.ask && s.fileActions.ask.assetId === asset.assetId ? s.fileActions.ask.action : "";
        var sig = asset ? [asset.assetId, s.generation, saI18n.lang, s.scope.kind, s.capabilities.preview, s.capabilities.actions, s.capabilities.manualScope,
          s.capabilities.actionsReason, pend, ask].join("|") : "";
        if (sig === saDetail.sig) { saDetail.renderRefs(); return; }
        saDetail.sig = sig;
        /* 只有选中的资源或代际变了才重取引用；语言、能力位变化只重画，已有的引用不重复调工具 */
        var assetSig = asset ? [asset.assetId, s.generation].join("|") : "";
        var refsChanged = assetSig !== saDetail.assetSig;
        saDetail.assetSig = assetSig;
        if (saDetail.thumbBox) { saThumbs.detach(saDetail.thumbBox); saDetail.thumbBox = null; }
        saUtil.clear(body);
        if (!asset) {
          if (saDetail.trigger && saDetail.trigger.isConnected !== false) { try { saDetail.trigger.focus(); } catch (e) { /* ignore */ } }
          saDetail.trigger = null;
          return;
        }
        var mode = saUtil.previewMode(asset);
        var art = saUtil.fileArt(asset);
        /* 缩略图：点击打开预览；不能预览的不挂动作 */
        var thumb = saUtil.el("div", "sa-detail-thumb" + (mode ? "" : " sa-not-previewable"));
        var media = saUtil.el("div", "sa-thumb-media " + art.tone);
        saItems.fileArt(media, art);
        thumb.appendChild(media);
        saDetail.thumbBox = media;
        if (mode) thumb.setAttribute("data-sa-action", "preview");

        var name = saUtil.el("div", "sa-detail-name", { text: asset.name, title: asset.name });
        var sub = saUtil.el("div", "sa-detail-sub", { text: saDetail.typeLabel(asset) + " · " + t("core.source." + (asset.source || "unknown")) });
        var props = saUtil.el("dl", "sa-props");
        saDetail.prop(props, "core.detail.props.size", saUtil.fmtSize(asset.sizeBytes));
        saDetail.prop(props, "core.detail.props.status", saItems.availabilityLabel(asset));
        saDetail.prop(props, "core.detail.props.integrity", t(asset.integrity === "mutable" ? "core.integrity.mutable" : "core.integrity.snapshot"));
        saDetail.prop(props, "core.detail.props.time", saUtil.fmtDate(asset.lastSeenAt, saI18n.lang));
        saDetail.prop(props, "core.detail.props.refs", t("core.detail.refsValue", { n: asset.referenceCount || 0 }));
        if (asset.dimensions && asset.dimensions.width && asset.dimensions.height) {
          saDetail.prop(props, "core.detail.props.dimensions", t("core.detail.props.dimensionsValue", { w: asset.dimensions.width, h: asset.dimensions.height }));
        }

        var actions = saUtil.el("div", "sa-detail-actions");
        var previewBtn = saUtil.btn("preview", "eye", t("core.detail.preview"), { cls: "sa-btn sa-btn-primary sa-btn-span" });
        var canPreview = s.capabilities.preview && !!mode;
        previewBtn.disabled = !canPreview;
        previewBtn.title = mode ? t("core.detail.preview") : t("items.thumb.unavailable");   // 置灰的原因只与资源本身有关
        actions.appendChild(previewBtn);
        actions.appendChild(saUtil.btn("copy-name", "copy", t("core.detail.copyName")));
        if (s.scope.kind === "project") {
          var sessionBtn = saUtil.btn("scope-session", "message", t("core.detail.scopeSession"));
          sessionBtn.disabled = !s.capabilities.manualScope || !asset.sessionId;
          actions.appendChild(sessionBtn);
        } else if (s.scope.kind === "session") {
          var projectBtn = saUtil.btn("scope-project", "folder", t("core.detail.scopeProject"));
          projectBtn.disabled = !s.capabilities.manualScope;
          actions.appendChild(projectBtn);
        }
        /* 文件动作行（动作分册 §9）：能力位为真才渲染四个按钮（启用矩阵在 fileGate），不摆假按钮；
           能力位为假时只给一行说明，按 actionsReason 写具体原因。在途显示在途文案；changed 的内联确认也在这里 */
        if (s.capabilities.actions) {
          [["open", "open", "file-open"], ["reveal", "folder", "file-reveal"], ["export", "save", "file-export"], ["copyPath", "copy", "file-copypath"]]
            .forEach(function (row) {
              var gate = saActions.fileGate(asset, row[0]);
              var label = t(row[0] === "copyPath" ? "actions.copyPath" : "actions." + row[0]);
              var btn = saUtil.btn(row[2], row[1], label, { title: gate.title || label });
              if (gate.disabled || pend || ask) btn.disabled = true;
              if (ask) btn.setAttribute("title", t("actions.changed.question"));
              actions.appendChild(btn);
            });
          if (pend) {
            actions.appendChild(saUtil.el("div", "sa-detail-note", { text: t(pend === "export" ? "actions.pendingExport" : "actions.pending") }));
          }
          if (ask) {
            var askBox = saUtil.el("div", "sa-ask");
            askBox.appendChild(saUtil.el("div", "sa-ask-text", { text: t("actions.changed.question") }));
            var askRow = saUtil.el("div", "sa-ask-actions");
            askRow.appendChild(saUtil.btn("file-confirm", "check", t("actions.changed.confirm"), { cls: "sa-btn sa-btn-primary" }));
            askRow.appendChild(saUtil.btn("file-cancel", "", t("actions.changed.cancel")));
            askBox.appendChild(askRow);
            actions.appendChild(askBox);
          }
        } else {
          actions.appendChild(saUtil.el("div", "sa-detail-note", { text: saDetail.capNote(s) }));
        }

        var refs = saUtil.el("div", "sa-refs", { id: "sa-detail-refs" });
        saUtil.add(refs, saUtil.el("div", "sa-refs-title", { text: t("core.detail.refs") }), saUtil.el("div", "", { id: "sa-detail-reflist" }));

        saUtil.add(body, thumb, name, sub, props, actions, refs);
        saThumbs.attach(media, asset);
        /* 抽屉形态：焦点进入。详情先于框架区渲染，这一刻抽屉还是 hidden 的——隐藏着的节点 focus() 无效
           （真机取证：焦点停在条目上）。这里只记下意图，等框架区把抽屉显示出来后由 settleFocus 落定 */
        saDetail.enterFocus = s.width !== "wide" || saDetail.askFocus;
        if (refsChanged) saDetail.loadRefs();
        else saDetail.renderRefs();
      },
      /* 抽屉显示出来之后才把焦点移进去；期间选中已被取消或已是宽屏侧栏时不再移 */
      settleFocus: function () {
        if (!saDetail.enterFocus) return;
        saDetail.enterFocus = false;
        var s = saStore.state;
        var root = saSkeleton.el("sa-detail");
        var closeBtn = saSkeleton.el("sa-detail-close");
        /* 刚提出的问题（文件变了，要打开的是现在的文件）：焦点直接落到「打开现在的文件」——宽布局的详情栏一直可见，也走这里 */
        if (saDetail.askFocus) {
          saDetail.askFocus = false;
          var confirm = saSkeleton.root.querySelector('[data-sa-action="file-confirm"]');
          if (confirm && root && !root.hidden && confirm.isConnected !== false) { confirm.focus(); return; }
        }
        if (!s.selectedId || s.width === "wide" || !root || root.hidden || !closeBtn) return;
        closeBtn.focus();
      },
      /* 记下触发元素（选中前的焦点），关闭后焦点回去 */
      noteTrigger: function () {
        var active = saSkeleton.doc.activeElement;
        saDetail.trigger = active && active.getAttribute && active.hasAttribute("data-sa-id") ? active : null;
      },
      prop: function (dl, key, value) {
        var row = saUtil.el("div", "sa-prop");
        saUtil.add(row, saUtil.el("dt", "", { text: saI18n.t(key) }), saUtil.el("dd", "sa-num", { text: value }));
        dl.appendChild(row);
      },
      typeLabel: function (asset) {
        return saI18n.t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other"));
      },
      /* 能力位为假时动作区下方的说明：快照给了 actionsReason（零补丁 / 探测中 / 主桥够不着）就写具体原因，
         没给（旧扩展进程）才用「将在后续版本提供」这句 */
      capNote: function (s) {
        var reason = s.capabilities.actionsReason;
        var key = reason === "zero_patch" ? "actions.reason.zero_patch"
          : reason === "bridge_probing" ? "actions.reason.bridge_probing"
          : reason === "bridge_unavailable" ? "actions.reason.bridge" : "";
        return saI18n.t(key || "core.detail.actionsNote");
      },
      /* 引用列表首页：换选中项时重取（详情与引用各只有一条在途，后来的顶掉先来的） */
      loadRefs: function () {
        var s = saStore.state;
        var asset = saItems.find(s.selectedId);
        if (!asset) return Promise.resolve();
        var seq = ++saDetail.refsSeq;
        saDetail.refsSig = "";
        saStore.set({ references: { items: [], nextCursor: null, loading: true, error: "" } });
        return saApi.references(asset.assetId).then(function (r) {
          if (seq !== saDetail.refsSeq) return;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            /* 实例失效类错误并入 sync：失效后只点详情也能走到快照、按需转遮罩，
               不把错误码字符串挂在引用区就算完（§8 的统一清空路径接手后续） */
            if (r.code === "scope_unbound" || r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "denied") {
              saStore.set({ references: { items: [], nextCursor: null, loading: false, error: "" } });
              saActions.sync();
              return;
            }
            saStore.set({ references: { items: [], nextCursor: null, loading: false, error: r.code } });
            return;
          }
          saStore.set({ references: { items: Array.isArray(r.data.items) ? r.data.items : [],
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null, loading: false, error: "" } });
        });
      },
      loadMoreRefs: function () {
        var s = saStore.state;
        var asset = saItems.find(s.selectedId);
        if (!asset || !s.references.nextCursor || s.references.loading) return Promise.resolve();
        var seq = saDetail.refsSeq;
        saStore.set({ references: Object.assign({}, s.references, { loading: true }) });
        return saApi.references(asset.assetId, s.references.nextCursor).then(function (r) {
          if (seq !== saDetail.refsSeq) return;
          if (!r.ok) {
            if (r.code === "cancelled") return;
            if (r.code === "scope_unbound" || r.code === "scope_mismatch" || r.code === "stale_generation" || r.code === "denied") {
              saStore.set({ references: { items: [], nextCursor: null, loading: false, error: "" } });
              saActions.sync();
              return;
            }
            saStore.set({ references: Object.assign({}, saStore.state.references, { loading: false }) });
            return;
          }
          var cur = saStore.state.references;
          saStore.set({ references: Object.assign({}, cur, {
            items: cur.items.concat(Array.isArray(r.data.items) ? r.data.items : []),
            nextCursor: typeof r.data.nextCursor === "string" && r.data.nextCursor ? r.data.nextCursor : null, loading: false }) });
        });
      },
      /* 「打开来源会话」（总纲 §7 的 assets_open_session；宿主事实 §8）：成功只提示（宿主自己接管跳转），
         宿主没有会话导航入口（navigation_unsupported）给专属句，其余错误按失败原因表 */
      openRefSession: function (refId) {
        if (typeof refId !== "string" || !refId) return;
        return saApi.openSession(refId).then(function (r) {
          if (r.ok) { saShell.toast(saI18n.t("actions.nav.ok")); return; }
          if (r.code === "navigation_unsupported") { saShell.toast(saI18n.t("actions.nav.unsupported")); return; }
          if (r.code === "cancelled") return;
          saShell.toast(saActions.failText(r.reason, r.code));
        });
      },
      renderRefs: function () {
        var s = saStore.state;
        var t = saI18n.t;
        var list = saSkeleton.el("sa-detail-reflist");
        var refs = s.references;
        if (!list || !saItems.find(s.selectedId)) return;
        var sig = [refs.items.length, saI18n.lang, refs.loading, refs.error, s.scope.kind].join("|");
        if (sig === saDetail.refsSig) return;
        saDetail.refsSig = sig;
        saUtil.clear(list);
        if (refs.loading && !refs.items.length) list.appendChild(saUtil.el("div", "sa-loading", { text: t("core.detail.loading") }));
        refs.items.forEach(function (ref) {
          if (!ref || typeof ref !== "object") return;
          var title = typeof ref.sessionTitle === "string" ? ref.sessionTitle : "";
          var meta = saUtil.fmtDate(ref.time, saI18n.lang);
          var clickable = s.scope.kind === "project" && s.capabilities.manualScope && typeof ref.sessionId === "string" && !!ref.sessionId;
          var row = saUtil.el(clickable ? "button" : "div", "sa-refrow", clickable
            ? { attrs: { type: "button", "data-sa-action": "scope-session", "data-sa-session": ref.sessionId, title: t("core.detail.ref.open") } }
            : {});
          var iconBox = saUtil.el("span", "sa-typeicon");
          iconBox.appendChild(saUtil.icon("message"));
          var text = saUtil.el("div");
          var nameLine = saUtil.el("span", "sa-refname sa-ellipsis", { text: title || t("items.timeline.untitled"), title: title });
          if (ref.inherited === true) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.inherited") }));
          if (ref.agentRole) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.agent") }));
          if (ref.archived === true) saUtil.add(nameLine, saUtil.el("span", "sa-reftag", { text: t("core.detail.ref.archived") }));
          saUtil.add(text, nameLine, saUtil.el("span", "sa-refmeta sa-ellipsis", { text: meta }));
          /* 「打开来源会话」：只要有 refId 就渲染，不设能力门（宿主有没有这个入口只有调用才知道）。
             图标按钮不占标题的省略空间；点击经 assets_open_session 跳转，失败按码提示（§16） */
          if (typeof ref.refId === "string" && ref.refId) {
            /* 引用行本身是 button：内层导航不能再用 button（嵌套非法），用 span 挂同一套 data-sa-action 委托 */
            var nav = saUtil.el("span", "sa-btn sa-btn-ghost");
            nav.setAttribute("data-sa-action", "refs-open-session");
            nav.setAttribute("data-sa-ref", ref.refId);
            nav.setAttribute("role", "button");
            nav.setAttribute("aria-label", t("actions.nav.open"));
            nav.setAttribute("title", t("actions.nav.open"));
            saUtil.add(nav, saUtil.icon("message"));
            saUtil.add(row, nav);
          }
          saUtil.add(row, iconBox, text, clickable ? saUtil.icon("right") : null);
          list.appendChild(row);
        });
        if (!refs.items.length && !refs.loading && refs.error) {
          list.appendChild(saUtil.el("div", "sa-loading", { text: t("core.detail.refsError") }));
        }
        if (refs.nextCursor) {
          var more = saUtil.btn("refs-more", "", t("core.detail.refsMore"), { cls: "sa-btn sa-btn-ghost sa-refs-more" });
          more.disabled = refs.loading;
          list.appendChild(more);
        }
      }
    };
