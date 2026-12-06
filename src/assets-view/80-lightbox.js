    /* ---------- 预览浮层（界面分册 §15）----------
       图片：工具回包字节 → 对象地址 → img（同一时刻只保留一个对象地址，切换或关闭即回收）；
       文本：只经 textContent 写进 pre，HTML / Markdown / SVG 源码只作纯文本；其余类型给文件属性。
       不可用资源不能打开预览。打开时记下触发元素，关闭后焦点回去；打开期间 Tab 在浮层内循环。 */
    var SA_LB_MIN = 0.5;
    var SA_LB_MAX = 3;
    var SA_LB_LINES = 100;
    var SA_LB_COLS = 200;
    var SA_LB_CSV_COLS = 20;
    var SA_LB_REASON = { artifact_missing: 1, local_missing: 1, denied: 1, changed: 1, unsupported_mime: 1, too_large: 1, busy: 1,
      timeout: 1, stale_generation: 1, scope_mismatch: 1, schema_unsupported: 1 };
    /* 浮层工具栏的文件动作（动作分册 §9）：钩子名 → 动作键 */
    var SA_LB_FILE = { "file-open": "open", "file-reveal": "reveal", "file-export": "export", "file-copypath": "copyPath" };
    var saLightbox = {
      inited: false,
      shown: false,
      unsubs: [],
      asset: null,
      trigger: null,
      seq: 0,
      url: null,
      data: null,
      mode: "",
      zoom: 1,
      fit: 1,
      natural: { w: 0, h: 0 },
      drag: null,

      init: function () {
        if (saLightbox.inited) return;
        saLightbox.inited = true;
        var root = saSkeleton.el("sa-lightbox");
        var body = saSkeleton.el("sa-lb-body");
        saLightbox.unsubs.push(saUtil.on(root, "click", saLightbox.onClick));
        saLightbox.unsubs.push(saUtil.on(root, "keydown", saLightbox.onKey));
        saLightbox.unsubs.push(saUtil.on(root, "focusout", saLightbox.onFocusOut));
        saLightbox.unsubs.push(saUtil.on(body, "wheel", saLightbox.onWheel, { passive: false }));
        saLightbox.unsubs.push(saUtil.on(body, "pointerdown", saLightbox.onPointerDown));
        saLightbox.unsubs.push(saUtil.on(body, "pointermove", saLightbox.onPointerMove));
        saLightbox.unsubs.push(saUtil.on(body, "pointerup", saLightbox.onPointerUp));
        saLightbox.unsubs.push(saUtil.on(body, "pointercancel", saLightbox.onPointerUp));
        saLightbox.unsubs.push(saStore.subscribe(saLightbox.onStore));
        saLightbox.texts();
      },
      dispose: function () {
        saLightbox.close();
        saLightbox.unsubs.splice(0).forEach(function (off) { off(); });
        saLightbox.inited = false;
      },
      onStore: function (state, changed) {
        /* 文件动作的在途状态 / 能力位变化：工具栏的显隐与启用跟着走（动作分册 §9） */
        if (changed.fileActions || changed.capabilities) saLightbox.actionBar();
        if (!changed.locale) return;
        saLightbox.texts();
        /* 语言切换即时重渲染浮层里的文案：文本与属性视图按已拿到的回包重画，不重新调工具 */
        if (!saLightbox.shown || !saLightbox.asset) return;
        if (saLightbox.mode === "text" && saLightbox.data) saLightbox.textView(saLightbox.data, saLightbox.asset);
        else if (saLightbox.mode === "metadata") saLightbox.metaView(saLightbox.asset);
      },
      texts: function () {
        var t = saI18n.t;
        saShell.labeled("sa-lightbox", t("preview.title"));
        saShell.labeled("sa-lb-close", t("preview.close"), t("preview.close"));
        saShell.labeled("sa-lb-prev", t("preview.prev"), t("preview.prev"));
        saShell.labeled("sa-lb-next", t("preview.next"), t("preview.next"));
        saShell.labeled("sa-lb-zoom-in", t("preview.zoomIn"), t("preview.zoomIn"));
        saShell.labeled("sa-lb-zoom-out", t("preview.zoomOut"), t("preview.zoomOut"));
        saShell.labeled("sa-lb-fit", t("preview.fit"), t("preview.fit"));
        saShell.labeled("sa-lb-copy", t("preview.copyName"), t("preview.copyName"));
        saShell.text("sa-lb-fit-label", t("preview.fit"));
        saShell.text("sa-lb-copy-label", t("preview.copyName"));
        if (saLightbox.shown) saLightbox.header();
        saLightbox.actionBar();
      },
      /* 文件动作工具栏（动作分册 §9）：能力位为真且浮层里有资源时才显示，不摆假按钮；
         启用矩阵与详情栏同源（saActions.fileGate）；「文件变了」的问题压着这份资源时四按钮全禁用、
         title 用问题句（与详情栏动作区一致）；另存为待定期间该按钮位置显示专属文案 */
      actionBar: function () {
        var bar = saSkeleton.el("sa-lb-fileactions");
        var asset = saLightbox.asset;
        var s = saStore.state;
        var show = !!(bar && s && s.capabilities.actions && asset && saLightbox.shown);
        saShell.hidden(bar, !show);
        if (!show) return;
        var ask = s.fileActions.ask && s.fileActions.ask.assetId === asset.assetId ? s.fileActions.ask : null;
        [["sa-lb-open", "open"], ["sa-lb-reveal", "reveal"], ["sa-lb-export", "export"], ["sa-lb-copypath", "copyPath"]]
          .forEach(function (row) {
            var btn = saSkeleton.el(row[0]);
            if (!btn) return;
            var gate = saActions.fileGate(asset, row[1]);
            var label = saI18n.t(row[1] === "copyPath" ? "actions.copyPath" : "actions." + row[1]);
            btn.disabled = gate.disabled || !!ask;
            var title = ask ? saI18n.t("actions.changed.question") : (gate.disabled ? gate.title : label);
            saShell.attr(btn, "title", title);
            saShell.labeled(btn.id, label, title);
          });
        var pend = s.fileActions.pending[asset.assetId];
        saShell.text("sa-lb-export-label", saI18n.t(pend && pend.action === "export" ? "actions.pendingExport" : "actions.export"));
      },
      isOpen: function () { return saLightbox.shown; },

      open: function (asset, trigger) {
        if (!asset || !saUtil.previewMode(asset)) return;   // 不可用的资源不能打开预览（入口已给原因，这里兜底）
        saLightbox.trigger = trigger || null;
        saLightbox.shown = true;
        saSkeleton.el("sa-lightbox").hidden = false;
        saStore.set({ helpOpen: false });
        saLightbox.show(asset);
        saLightbox.actionBar();
        var close = saSkeleton.el("sa-lb-close");
        if (close) close.focus();
      },
      /* 关闭后焦点回去的落点，关闭时才定（浮层开着的时候触发元素可能已被重画掉）：触发元素本身；
         它聚焦不了（详情缩略图是个 div）或已不在页面里时，退到详情关闭按钮，再退到选中的条目——
         真机上焦点掉到 body 的话，键盘用户要重新 Tab 一整圈 */
      landing: function (trigger, asset) {
        var out = [];
        var detail = saSkeleton.el("sa-detail");
        var close = saSkeleton.el("sa-detail-close");
        var nodes = saSkeleton.root.querySelectorAll("[data-sa-id]");
        var id = asset ? asset.assetId : "";
        for (var i = 0; i < nodes.length; i += 1) {
          if (id && nodes[i].getAttribute("data-sa-id") === id && nodes[i].getAttribute("aria-selected") === "true") out.push(nodes[i]);
        }
        if (detail && !detail.hidden && close) out.unshift(close);
        if (trigger) out.unshift(trigger);
        for (var j = 0; j < out.length; j += 1) if (saLightbox.canFocus(out[j])) return out[j];
        return null;
      },
      canFocus: function (node) {
        if (!node || node.disabled === true || node.isConnected === false) return false;
        for (var cur = node; cur; cur = cur.parentNode) {
          if (cur.hidden === true) return false;
          if (cur === saSkeleton.el("sa-lightbox")) return false;   // 浮层自己里面的按钮不能当落点
        }
        var tag = String(node.tagName || "").toUpperCase();
        return tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "A" || node.hasAttribute("tabindex");
      },
      close: function () {
        if (!saLightbox.shown) return;
        saLightbox.shown = false;
        saLightbox.seq += 1;
        saLightbox.release();
        saLightbox.data = null;
        saLightbox.drag = null;
        var root = saSkeleton.el("sa-lightbox");
        if (root) root.hidden = true;
        var target = saLightbox.landing(saLightbox.trigger, saLightbox.asset);
        saLightbox.trigger = null;
        if (target) { try { target.focus(); } catch (e) { /* ignore */ } }
      },
      release: function () {
        if (saLightbox.url) { try { URL.revokeObjectURL(saLightbox.url); } catch (e) { /* ignore */ } }
        saLightbox.url = null;
      },
      /* 当前已加载条目里可预览的那些（前后切换只在它们之间移动） */
      previewables: function () {
        return saStore.state.items.filter(function (asset) { return !!saUtil.previewMode(asset); });
      },
      show: function (asset) {
        var seq = ++saLightbox.seq;
        saLightbox.asset = asset;
        saLightbox.release();
        saLightbox.data = null;
        saLightbox.mode = saUtil.previewMode(asset);
        saLightbox.zoom = 1;
        saLightbox.drag = null;
        saLightbox.header();
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        body.scrollTop = 0;
        body.scrollLeft = 0;
        saLightbox.controls();
        if (!saLightbox.mode) { saLightbox.status("error", "preview.reason.default"); return; }
        if (saLightbox.mode === "metadata") { saLightbox.metaView(asset); return; }
        saLightbox.status("", "preview.loading");
        saApi.preview(asset.assetId, saLightbox.mode).then(function (r) {
          if (seq !== saLightbox.seq) return;   // 已切换或关闭：回包丢弃
          if (!r.ok) {
            if (r.code === "cancelled") return;
            saLightbox.status("error", "preview.reason." + (SA_LB_REASON[r.code] ? r.code : "default"));
            return;
          }
          /* 失败应答不走 error 通道而是 {state: "<错误码>"}：不查 state 会拿 undefined 当内容展示 */
          var d = r.data;
          if (!d || d.state !== "ok") {
            saLightbox.status("error", "preview.reason." + (d && typeof d.state === "string" && SA_LB_REASON[d.state] ? d.state : "default"));
            return;
          }
          saLightbox.data = d;
          if (saLightbox.mode === "image") saLightbox.imageView(d);
          else saLightbox.textView(d, asset);
        });
      },
      header: function () {
        var asset = saLightbox.asset;
        if (!asset) return;
        var list = saLightbox.previewables();
        var at = list.indexOf(asset);
        saShell.text("sa-lb-name", asset.name);
        var name = saSkeleton.el("sa-lb-name");
        if (name) name.setAttribute("title", asset.name);
        var parts = [saI18n.t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other")),
          saI18n.t("core.source." + (asset.source || "unknown")), saUtil.fmtSize(asset.sizeBytes)];
        if (at >= 0) parts.push(saI18n.t("preview.position", { n: at + 1, total: list.length }));
        saShell.text("sa-lb-sub", parts.join(" · "));
      },
      controls: function () {
        var list = saLightbox.previewables();
        var at = list.indexOf(saLightbox.asset);
        var image = saLightbox.mode === "image" && !!saLightbox.url;
        var prev = saSkeleton.el("sa-lb-prev");
        var next = saSkeleton.el("sa-lb-next");
        var zoomIn = saSkeleton.el("sa-lb-zoom-in");
        var zoomOut = saSkeleton.el("sa-lb-zoom-out");
        var fit = saSkeleton.el("sa-lb-fit");
        if (prev) prev.disabled = at <= 0;
        if (next) next.disabled = at < 0 || at >= list.length - 1;
        if (zoomIn) zoomIn.disabled = !image || saLightbox.zoom >= SA_LB_MAX;
        if (zoomOut) zoomOut.disabled = !image || saLightbox.zoom <= SA_LB_MIN;
        if (fit) fit.disabled = !image;
        saShell.text("sa-lb-zoom", image ? Math.round(saLightbox.zoom * 100) + "%" : "");
      },
      /* 状态提示（加载中 / 失败）：icon 为空时是转圈 */
      status: function (cls, key) {
        saLightbox.data = null;
        var node = saUtil.el("div", "sa-lb-status" + (cls ? " " + cls : ""));
        var icon = saUtil.icon(cls === "error" ? "alert" : "refresh");
        if (cls !== "error") icon.classList.add("sa-lb-spin");
        saUtil.add(node, icon, saUtil.el("div", "", { text: saI18n.t(key) }));
        if (cls === "error") saUtil.add(node, saUtil.btn("lb-retry", "", saI18n.t("preview.retry")));
        saUtil.clear(saSkeleton.el("sa-lb-body"));
        saSkeleton.el("sa-lb-body").appendChild(node);
        saLightbox.controls();   // 没有图就没有缩放：解码失败时地址已回收，工具栏跟着置灰（2026-12-06 真机取证：按钮看着能点，点了没反应）
        saLightbox.holdFocus();  // 「重试」正聚焦时被换掉：焦点别跟着掉出去
      },
      /* 焦点圈：浮层开着时焦点不出浮层。浮层的键盘都在浮层根上监听，焦点一出去 Esc、方向键就全失灵，而鼠标把焦点弄丢
         有三条路（2026-12-06 真机取证，后台窗口与焦点仿真两种模式下一致）：点置灰的按钮、点标题这类不可聚焦的地方、
         点「重试」（按钮随即被移除）——三条路都让焦点落到 body。Tab 键的循环只管键盘挪动，管不到鼠标。所以浮层根上再听
         focusout：焦点要落到浮层外面（relatedTarget 不在浮层里，或是空）就拉回来——先回刚失去焦点的那个元素（它已被移除、
         置灰或藏起来时聚焦不上），不行就落到内容区。只在本页面仍有焦点时拉：焦点是去了宿主的别的文档（点了视图外面）
         时不拦。浮层关闭时主动把焦点送回触发元素，那时浮层已经不算开着，不拦 */
      onFocusOut: function (ev) {
        if (!saLightbox.shown || !saSkeleton.doc.hasFocus()) return;
        var root = saSkeleton.el("sa-lightbox");
        var next = ev ? ev.relatedTarget : null;
        if (next && root.contains(next)) return;
        var from = ev ? ev.target : null;
        if (from && typeof from.focus === "function") from.focus();
        saLightbox.holdFocus();
      },
      /* 浮层开着而焦点不在浮层里：落到内容区（两个调用方都只在浮层开着时调） */
      holdFocus: function () {
        if (!saSkeleton.doc.hasFocus()) return;
        var root = saSkeleton.el("sa-lightbox");
        var active = saSkeleton.doc.activeElement;
        if (active && root.contains(active)) return;
        var body = saSkeleton.el("sa-lb-body");
        if (body) body.focus();
      },
      note: function (text) {
        if (!text) return null;
        return saUtil.el("div", "sa-lb-note", { text: text });
      },
      imageView: function (data) {
        var bytes = saUtil.b64ToBytes(data.data);
        if (!bytes) { saLightbox.status("error", "preview.reason.undecodable"); return; }   // base64 不合法（契约外）：按解不开处理
        var blob = saUtil.bytesToBlob(bytes, data.mime);
        var url = URL.createObjectURL(blob);
        var seq = saLightbox.seq;
        saLightbox.url = url;
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var stage = saUtil.el("div", "sa-lb-stage");
        var img = saUtil.el("img", "sa-preview-img");
        img.setAttribute("alt", saLightbox.asset.name);
        img.setAttribute("decoding", "async");
        img.addEventListener("load", function () {
          if (seq !== saLightbox.seq || saLightbox.url !== url) return;
          saLightbox.natural = { w: img.naturalWidth || data.width || 1, h: img.naturalHeight || data.height || 1 };
          saLightbox.applyZoom();
          saLightbox.probe(img, url, seq);
        });
        img.addEventListener("error", function () {
          if (seq !== saLightbox.seq) return;
          saLightbox.release();
          saLightbox.status("error", "preview.reason.undecodable");   // 回包是工具核过魔数的字节：解不开是内容问题，原文件在
        });
        img.setAttribute("src", url);   // 只可能是本页用工具回包字节建出的 blob: 对象地址
        stage.appendChild(img);
        body.appendChild(stage);
        var box = body.getBoundingClientRect ? body.getBoundingClientRect() : { width: 0, height: 0 };
        saLightbox.natural = { w: data.width || 1, h: data.height || 1 };
        saLightbox.fitScale(box.width, box.height);
        saLightbox.applyZoom();
        saLightbox.controls();
      },
      /* 解码探针：只认 img 的 error 不够。Chromium 对「文件头完好、数据坏」的位图照样给 <img> 派发 load（naturalWidth 取自
         文件头），不派发 error，img.decode() 则一直不结算——2026-12-06 真机取证：这种图的预览是一片空白、缩放工具栏照常可用。
         同一份字节 createImageBitmap 是拒绝的（InvalidStateError）。所以 load 之后再拿这张已解码的图铸一次位图：解不开就拒绝，
         不会把字节重新解码一遍；铸出来的位图随手关掉。宿主没有 createImageBitmap 时不探（维持只认 error） */
      probe: function (img, url, seq) {
        if (typeof createImageBitmap !== "function") return;
        createImageBitmap(img).then(function (bitmap) {
          if (bitmap && typeof bitmap.close === "function") bitmap.close();
        }, function () {
          if (seq !== saLightbox.seq || saLightbox.url !== url) return;
          saLightbox.release();
          saLightbox.status("error", "preview.reason.undecodable");
        });
      },
      /* 适应窗口的基准比例：1 倍 = 适应窗口（留边距，且不放大原图） */
      fitScale: function (width, height) {
        var w = Number(width) || 0;
        var h = Number(height) || 0;
        if (!w || !h || !saLightbox.natural.w || !saLightbox.natural.h) { saLightbox.fit = 1; return; }
        saLightbox.fit = Math.min((w - 32) / saLightbox.natural.w, (h - 32) / saLightbox.natural.h, 1);
        if (!(saLightbox.fit > 0)) saLightbox.fit = 1;
      },
      applyZoom: function () {
        var body = saSkeleton.el("sa-lb-body");
        var img = body.querySelector(".sa-preview-img");
        if (!img) return;
        var rect = body.getBoundingClientRect ? body.getBoundingClientRect() : { width: body.clientWidth || 0, height: body.clientHeight || 0 };
        saLightbox.fitScale(rect.width || body.clientWidth || 0, rect.height || body.clientHeight || 0);
        var scale = saLightbox.fit * saLightbox.zoom;
        img.style.setProperty("width", Math.round(saLightbox.natural.w * scale) + "px");
        img.style.setProperty("height", Math.round(saLightbox.natural.h * scale) + "px");
        saLightbox.controls();
      },
      setZoom: function (value) {
        if (saLightbox.mode !== "image" || !saLightbox.url) return;
        var next = saUtil.clamp(Math.round(value * 100) / 100, SA_LB_MIN, SA_LB_MAX);
        if (next === saLightbox.zoom) return;
        saLightbox.zoom = next;
        saLightbox.applyZoom();
      },
      /* 文本：只经 textContent 写入；显示截到前 100 行、每行前 200 列（CSV 是逗号分隔字段，另截到 20 列），
         截了哪一样就说明哪一样 */
      textView: function (data, asset) {
        var raw = typeof data.text === "string" ? data.text : "";
        var csv = !!asset && asset.type === "spreadsheet";
        var lines = raw.split("\n");
        var cutLines = lines.length > SA_LB_LINES;
        var cutCols = false;
        function cut(line) {
          if (csv) {
            var fields = line.split(",");
            if (fields.length > SA_LB_CSV_COLS) { cutCols = true; return fields.slice(0, SA_LB_CSV_COLS).join(","); }
            return line;
          }
          if (line.length > SA_LB_COLS) { cutCols = true; return line.slice(0, SA_LB_COLS); }
          return line;
        }
        var shown = lines.slice(0, SA_LB_LINES).map(cut);
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var pre = saUtil.el("pre", "sa-preview-text");
        pre.textContent = shown.join("\n");   // 纯文本：HTML / Markdown / SVG 源码绝不渲染
        var notes = [];
        if (cutLines) notes.push(saI18n.t("preview.text.lines"));
        if (cutCols) notes.push(saI18n.t("preview.text.cols", { n: csv ? SA_LB_CSV_COLS : SA_LB_COLS }));
        if (data.truncated === true) notes.push(saI18n.t("preview.text.bytes"));
        saUtil.add(body, notes.length ? saLightbox.note(notes.join(" · ")) : null, pre);
      },
      metaView: function (asset) {
        var t = saI18n.t;
        var art = saUtil.fileArt(asset);
        var body = saUtil.clear(saSkeleton.el("sa-lb-body"));
        var box = saUtil.el("div", "sa-lb-meta " + art.tone);
        var icon = saUtil.icon(art.icon);
        icon.classList.add("sa-icon-lg");
        var props = saUtil.el("dl", "sa-lb-props");
        function prop(key, value) {
          var row = saUtil.el("div", "sa-prop");
          saUtil.add(row, saUtil.el("dt", "", { text: t(key) }), saUtil.el("dd", "sa-num", { text: value }));
          props.appendChild(row);
        }
        prop("preview.meta.type", t("core.type." + (SA_TYPES.indexOf(asset.type) >= 0 ? asset.type : "other")));
        if (asset.mime) prop("preview.meta.mime", asset.mime);
        prop("preview.meta.size", saUtil.fmtSize(asset.sizeBytes));
        if (asset.dimensions && asset.dimensions.width) prop("preview.meta.dimensions", t("core.detail.props.dimensionsValue", { w: asset.dimensions.width, h: asset.dimensions.height }));
        saUtil.add(box, icon, saUtil.el("div", "", { text: t("preview.meta.title") }), saUtil.el("div", "", { text: t("preview.meta.text") }), props);
        body.appendChild(box);
      },
      /* 前后切换：只在当前已加载条目里可预览的那些之间移动 */
      navigate: function (delta) {
        var list = saLightbox.previewables();
        var at = list.indexOf(saLightbox.asset);
        var next = at + delta;
        if (next < 0 || next >= list.length) return;
        saLightbox.show(list[next]);
      },

      /* ---------- 浮层内的交互 ---------- */
      onClick: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.id === "sa-lightbox") { saLightbox.close(); return; }   // 点遮罩关闭
        var node = target.closest("[data-sa-action]");
        var action = node ? node.getAttribute("data-sa-action") : "";
        if (action === "lb-close") saLightbox.close();
        else if (action === "lb-prev") saLightbox.navigate(-1);
        else if (action === "lb-next") saLightbox.navigate(1);
        else if (action === "lb-zoom-in") saLightbox.setZoom(saLightbox.zoom + 0.25);
        else if (action === "lb-zoom-out") saLightbox.setZoom(saLightbox.zoom - 0.25);
        else if (action === "lb-fit") saLightbox.setZoom(1);
        else if (action === "lb-copy" && saLightbox.asset) saShell.copyName(saLightbox.asset.name);
        else if (action === "lb-retry" && saLightbox.asset) saLightbox.show(saLightbox.asset);
        else if (SA_LB_FILE[action]) {   // 文件动作工具栏：同一启用矩阵，置灰的按钮不响应
          if (!node.disabled) saActions.runFile(SA_LB_FILE[action], saLightbox.asset);
        }
      },
      onWheel: function (ev) {
        if (saLightbox.mode !== "image" || !saLightbox.url) return;
        if (ev.preventDefault) ev.preventDefault();
        saLightbox.setZoom(saLightbox.zoom + (ev.deltaY < 0 ? 0.1 : -0.1));   // 滚轮步进 0.1
      },
      onPointerDown: function (ev) {
        if (saLightbox.mode !== "image" || saLightbox.zoom <= 1) return;
        var target = ev.target;
        var body = saSkeleton.el("sa-lb-body");
        if (!target || !body || !body.contains(target)) return;
        var img = body.querySelector(".sa-preview-img");
        if (!img) return;
        saLightbox.drag = { x: ev.clientX, y: ev.clientY, left: body.scrollLeft, top: body.scrollTop };
        img.classList.add("sa-dragging");
        if (img.setPointerCapture) { try { img.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ } }   // 指针捕获
        if (ev.preventDefault) ev.preventDefault();
      },
      onPointerMove: function (ev) {
        var drag = saLightbox.drag;
        if (!drag) return;
        var body = saSkeleton.el("sa-lb-body");
        body.scrollLeft = drag.left - (ev.clientX - drag.x);   // 大于 1 倍时按住拖拽平移
        body.scrollTop = drag.top - (ev.clientY - drag.y);
      },
      onPointerUp: function () {
        var body = saSkeleton.el("sa-lb-body");
        var img = body && body.querySelector ? body.querySelector(".sa-preview-img") : null;
        if (img) img.classList.remove("sa-dragging");
        saLightbox.drag = null;
      },
      onKey: function (ev) {
        var key = ev.key;
        if (key === "Escape") { saLightbox.close(); if (ev.preventDefault) ev.preventDefault(); return; }
        if (key === "Tab") { saLightbox.trap(ev); return; }
        if (key === "ArrowLeft") saLightbox.navigate(-1);
        else if (key === "ArrowRight") saLightbox.navigate(1);
        else if (key === "+" || key === "=") saLightbox.setZoom(saLightbox.zoom + 0.25);
        else if (key === "-") saLightbox.setZoom(saLightbox.zoom - 0.25);
        else if (key === "0") saLightbox.setZoom(1);
        else return;
        if (ev.preventDefault) ev.preventDefault();
      },
      /* 焦点陷阱：Tab 在浮层内循环 */
      trap: function (ev) {
        var root = saSkeleton.el("sa-lightbox");
        var nodes = root.querySelectorAll("button, [tabindex]");
        var list = [];
        for (var i = 0; i < nodes.length; i += 1) if (!nodes[i].disabled && !nodes[i].hidden) list.push(nodes[i]);
        if (!list.length) return;
        var at = list.indexOf(saSkeleton.doc.activeElement);
        var next = ev.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
        if (next !== at || at === -1) {
          list[next].focus();
          if (ev.preventDefault) ev.preventDefault();
        }
      }
    };
