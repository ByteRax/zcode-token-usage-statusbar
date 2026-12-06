    /* ---------- 骨架（界面分册 §11）----------
       整棵结构由 build() 用 createElement 一次建好（不解析 HTML）。样式分片、条目区分片与详情分片都按这里
       的 id / 类名 / 钩子写——改这里要同时改三处，并由骨架契约测试锁住。骨架里不放任何文案：
       文案由框架区渲染按当前语言填进 .sa-*-label / .sa-kpi-label-text 这些占位节点。 */
    var saSkeleton = {
      built: false,
      root: null,
      doc: null,
      layers: [],
      build: function (doc) {
        if (saSkeleton.built && saSkeleton.root) return saSkeleton.root;
        doc = doc || document;
        var el = saUtil.el;
        var add = saUtil.add;
        function iconBtn(id, action, icon, cls) {
          var node = el("button", cls || "sa-btn sa-btn-icon", { id: id, attrs: { type: "button", "data-sa-action": action } });
          node.appendChild(saUtil.icon(icon));
          return node;
        }
        function iconWrap(cls, icon) {
          var node = el("span", cls);
          node.appendChild(saUtil.icon(icon));
          return node;
        }

        var app = el("div", "sa-app", { id: "sa-app",
          attrs: { "data-sa-layout": "grid", "data-sa-width": "narrow", "data-sa-phase": "loading", "data-sa-detail": "none" } });

        var logo = iconWrap("sa-logo", "images");
        var header = add(el("header", "sa-header"),
          add(el("div", "sa-heading"), logo,
            add(el("div", "sa-heading-text"),
              el("div", "sa-title", { id: "sa-title" }),
              el("div", "sa-sub", { id: "sa-sub" }))),
          add(el("div", "sa-actions"),
            add(el("button", "sa-btn sa-btn-ghost", { id: "sa-scope-btn", attrs: { type: "button", "data-sa-action": "scope-pick" } }),
              saUtil.icon("switch"),
              el("span", "sa-btn-label", { id: "sa-scope-btn-label" })),
            iconBtn("sa-refresh-btn", "refresh", "refresh"),
            iconBtn("sa-help-btn", "help", "help")));

        var scopebar = add(el("section", "sa-scopebar"),
          iconWrap("sa-scope-icon", "folder"),
          el("span", "sa-pill sa-pill-accent", { id: "sa-scope-kind" }),
          el("span", "sa-scope-name", { id: "sa-scope-name" }),
          el("span", "sa-pill sa-pill-muted", { id: "sa-scope-hint" }));

        var kpis = el("section", "sa-kpis", { id: "sa-kpis" });
        [["all", "images"], ["image", "image"], ["other", "file"], ["sessions", "message"]].forEach(function (kpi) {
          var label = el("span", "sa-kpi-label");
          label.appendChild(saUtil.icon(kpi[1]));
          label.appendChild(el("span", "sa-kpi-label-text"));
          var box = el("div", "sa-kpi", { attrs: { "data-sa-kpi": kpi[0] } });
          add(box, label, el("strong", "sa-kpi-num sa-num", { text: "—" }), el("small", "sa-kpi-sub"));
          kpis.appendChild(box);
        });

        var tabs = el("nav", "sa-tabs", { id: "sa-tabs" });
        [""].concat(SA_TYPES).forEach(function (type) {
          var tab = el("button", "sa-tab", { attrs: { type: "button", "data-sa-type": type, "aria-pressed": "false" } });
          add(tab, saUtil.icon(type ? SA_TYPE_ICON[type] : "images"),
            el("span", "sa-tab-label"), el("span", "sa-tab-count sa-num"));
          tabs.appendChild(tab);
        });

        var search = el("label", "sa-search");
        add(search, saUtil.icon("search"),
          el("input", "sa-search-input", { id: "sa-search",
            attrs: { type: "search", autocomplete: "off", spellcheck: "false", "aria-label": "" } }));
        var filterToggle = el("button", "sa-btn", { id: "sa-filter-toggle",
          attrs: { type: "button", "data-sa-action": "filter-toggle", "aria-expanded": "false", "aria-controls": "sa-filter-row" } });
        add(filterToggle, saUtil.icon("filter"),
          el("span", "sa-btn-label", { id: "sa-filter-toggle-label" }),
          el("span", "sa-badge sa-num", { id: "sa-filter-count", props: { hidden: true } }));
        var seg = el("div", "sa-seg", { id: "sa-layout-seg", attrs: { role: "group", "aria-label": "" } });
        [["grid", "grid"], ["list", "list"], ["timeline", "timeline"]].forEach(function (layout) {
          var node = el("button", "sa-seg-btn", { attrs: { type: "button", "data-sa-set-layout": layout[0], "aria-pressed": "false" } });
          add(node, saUtil.icon(layout[1]), el("span", "sa-seg-label"));
          seg.appendChild(node);
        });
        var filterbar = add(el("section", "sa-filterbar"), search, filterToggle, seg);

        var filterRow = el("div", "sa-filter-row", { id: "sa-filter-row", props: { hidden: true } });
        ["sa-f-session", "sa-f-source", "sa-f-time", "sa-f-status", "sa-f-archived", "sa-f-sort"].forEach(function (id) {
          filterRow.appendChild(el("select", "sa-select", { id: id, attrs: { "aria-label": "" } }));
        });
        ["sa-f-agent", "sa-f-refs"].forEach(function (id) {
          var check = el("label", "sa-check");
          add(check, el("input", "", { id: id, attrs: { type: "checkbox" } }), el("span", "sa-check-label"));
          filterRow.appendChild(check);
        });

        var viewbar = add(el("div", "sa-viewbar"),
          el("span", "sa-result", { id: "sa-result" }),
          el("button", "sa-btn sa-btn-ghost", { id: "sa-clear", attrs: { type: "button", "data-sa-action": "clear-filters" }, props: { hidden: true } }));
        var banner = add(el("div", "sa-banner", { id: "sa-banner", attrs: { role: "status" }, props: { hidden: true } }),
          iconWrap("sa-banner-icon", "alert"),
          el("span", "sa-banner-text", { id: "sa-banner-text" }),
          el("button", "sa-btn sa-btn-ghost", { id: "sa-banner-retry", attrs: { type: "button", "data-sa-action": "retry" }, props: { hidden: true } }));

        var scroll = add(el("section", "sa-scroll", { id: "sa-scroll", attrs: { tabindex: "0", "aria-label": "" } }),
          el("div", "sa-canvas", { id: "sa-canvas" }));
        var overlay = el("div", "sa-overlay", { id: "sa-overlay", props: { hidden: true } });
        var detail = el("aside", "sa-detail", { id: "sa-detail", attrs: { "aria-label": "" }, props: { hidden: true } });
        add(detail,
          add(el("div", "sa-detail-head"),
            el("div", "sa-detail-title", { id: "sa-detail-title" }),
            iconBtn("sa-detail-close", "detail-close", "x")),
          el("div", "sa-detail-body", { id: "sa-detail-body" }));
        var main = add(el("main", "sa-main", { id: "sa-main" }), scroll, overlay, detail);

        var footer = add(el("footer", "sa-footer"),
          el("span", "sa-foot", { id: "sa-foot-left" }),
          el("span", "sa-foot", { id: "sa-foot-right" }));

        var mask = el("div", "sa-mask", { id: "sa-mask", props: { hidden: true } });
        add(mask, add(el("div", "sa-mask-card"),
          iconWrap("sa-mask-icon", "images"),
          el("div", "sa-mask-title", { id: "sa-mask-title" }),
          el("div", "sa-mask-text", { id: "sa-mask-text" }),
          el("div", "sa-mask-actions", { id: "sa-mask-actions" })));

        add(app, header, scopebar, kpis, tabs, filterbar, filterRow, viewbar, banner, main, footer, mask,
          el("div", "sa-drawer-mask", { id: "sa-drawer-mask", props: { hidden: true } }));

        var help = el("div", "sa-help", { id: "sa-help", attrs: { role: "dialog", "aria-label": "" }, props: { hidden: true } });
        add(help,
          el("div", "sa-help-title", { id: "sa-help-title" }),
          el("div", "sa-help-lines", { id: "sa-help-lines" }),
          iconBtn("sa-help-close", "help-close", "x", "sa-btn sa-btn-icon sa-help-close"));

        var picker = el("div", "sa-picker", { id: "sa-picker",
          attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "sa-picker-title" }, props: { hidden: true } });
        var pickerBack = iconBtn("sa-picker-back", "picker-back", "left");
        pickerBack.hidden = true;
        var pickerSearch = el("label", "sa-search sa-picker-search");
        add(pickerSearch, saUtil.icon("search"),
          el("input", "sa-search-input", { id: "sa-picker-query",
            attrs: { type: "search", autocomplete: "off", spellcheck: "false", "aria-label": "" } }));
        var pickerMore = el("button", "sa-btn", { id: "sa-picker-more", attrs: { type: "button", "data-sa-action": "picker-more" }, props: { hidden: true } });
        var pickerGrant = el("button", "sa-btn sa-btn-primary", { id: "sa-picker-grant", attrs: { type: "button", "data-sa-action": "grant" }, props: { hidden: true } });
        add(picker,
          add(el("div", "sa-picker-dialog"),
            add(el("div", "sa-picker-head"), pickerBack,
              el("div", "sa-picker-title", { id: "sa-picker-title" }),
              el("div", "sa-picker-sub", { id: "sa-picker-sub" }),
              iconBtn("sa-picker-close", "picker-close", "x")),
            pickerSearch,
            el("div", "sa-picker-list", { id: "sa-picker-list" }),
            add(el("div", "sa-picker-foot"),
              el("div", "sa-picker-error", { id: "sa-picker-error" }), pickerGrant, pickerMore)));

        var lightbox = el("div", "sa-lightbox", { id: "sa-lightbox",
          attrs: { role: "dialog", "aria-modal": "true", "aria-labelledby": "sa-lb-name" }, props: { hidden: true } });
        var zoomOut = iconBtn("sa-lb-zoom-out", "lb-zoom-out", "minus");
        var zoomIn = iconBtn("sa-lb-zoom-in", "lb-zoom-in", "plus");
        var fitBtn = el("button", "sa-btn", { id: "sa-lb-fit", attrs: { type: "button", "data-sa-action": "lb-fit" } });
        add(fitBtn, saUtil.icon("fit"), el("span", "sa-btn-label", { id: "sa-lb-fit-label" }));
        /* 文件动作工具栏（动作分册 §9）：能力位为真才显示（saLightbox.actionBar 控制显隐与启用）。
           复制文件名保持在最后——预览浮层的 Tab 循环与焦点落点都按「复制文件名是末项」写 */
        var fileBar = el("div", "sa-dialogfoot-group", { id: "sa-lb-fileactions", props: { hidden: true } });
        [["sa-lb-open", "file-open", "open"], ["sa-lb-reveal", "file-reveal", "folder"],
          ["sa-lb-export", "file-export", "save"], ["sa-lb-copypath", "file-copypath", "copy"]].forEach(function (row) {
          var node = el("button", "sa-btn", { id: row[0], attrs: { type: "button", "data-sa-action": row[1] } });
          add(node, saUtil.icon(row[2]), el("span", "sa-btn-label", { id: row[0] + "-label" }));
          fileBar.appendChild(node);
        });
        var copyBtn = el("button", "sa-btn", { id: "sa-lb-copy", attrs: { type: "button", "data-sa-action": "lb-copy" } });
        add(copyBtn, saUtil.icon("copy"), el("span", "sa-btn-label", { id: "sa-lb-copy-label" }));
        add(lightbox,
          add(el("div", "sa-dialog", { id: "sa-lb-dialog" }),
            add(el("div", "sa-dialoghead"),
              add(el("div", "sa-dialoghead-text"),
                el("div", "sa-lb-name", { id: "sa-lb-name" }),
                el("div", "sa-lb-sub", { id: "sa-lb-sub" })),
              iconBtn("sa-lb-close", "lb-close", "x")),
            el("div", "sa-lb-body", { id: "sa-lb-body", attrs: { tabindex: "0" } }),
            add(el("div", "sa-dialogfoot"),
              add(el("div", "sa-dialogfoot-group"),
                iconBtn("sa-lb-prev", "lb-prev", "left"), iconBtn("sa-lb-next", "lb-next", "right"),
                zoomOut, el("span", "sa-lb-zoom sa-num", { id: "sa-lb-zoom" }), zoomIn, fitBtn),
              fileBar,
              add(el("div", "sa-dialogfoot-group"), copyBtn))));

        var toast = el("div", "sa-toast", { id: "sa-toast", attrs: { role: "status" }, props: { hidden: true } });

        add(doc.body, app, help, picker, lightbox, toast);
        saSkeleton.built = true;
        saSkeleton.root = app;
        saSkeleton.doc = doc;
        saSkeleton.layers = [app, help, picker, lightbox, toast];
        return app;
      },
      el: function (id) { return saSkeleton.doc ? saSkeleton.doc.getElementById(id) : null; },
      /* 卸载：整棵骨架从文档里摘掉（关闭页面后不留节点，再次 build 也不会长出第二份） */
      dispose: function () {
        (saSkeleton.layers || []).forEach(function (node) { if (node && node.parentNode) node.parentNode.removeChild(node); });
        saSkeleton.layers = [];
        saSkeleton.built = false;
        saSkeleton.root = null;
        saSkeleton.doc = null;
      }
    };
