    /* ---------- 条目区（界面分册 §13）：网格 / 列表 / 时间线 + 虚拟化 ----------
       三种布局都先摊平等高的行，只挂载滚动窗口附近的行（上下各过扫 600 像素）。行高是这里的常量，
       同时写进行元素的内联 height；行绝对定位、按 translateY 摆放。布局切换不重取数据。 */
    var SA_GRID_MIN = 140;
    var SA_GRID_MAX = 220;
    var SA_GRID_GAP = 10;
    var SA_CARD_META = 86;
    var SA_OVERSCAN = 600;
    var SA_ROW_H = { list: 48, head: 32, tlHead: 36, tlGap: 10, more: 36 };
    var SA_AVAIL_LABELS = ["available", "missing", "denied", "changed", "unknown", "unsupported", "remote"];
    var saItems = {
      inited: false,
      unsubs: [],
      resizeObserver: null,
      rows: [],
      total: 0,
      mounted: {},
      thumbBoxes: [],
      byId: {},
      perRow: 1,
      cardW: SA_GRID_MIN,
      thumbH: 88,
      rowH: SA_GRID_MIN * 10 / 16 + SA_CARD_META,

      init: function () {
        if (saItems.inited) return;
        saItems.inited = true;
        saItems.unsubs.push(saStore.subscribe(saItems.onStore));
        saItems.unsubs.push(saUtil.on(saSkeleton.el("sa-scroll"), "scroll", saItems.onScroll, { passive: true }));
        /* 滚动容器的宽度变化（窗格拉伸、宽屏详情开合）不改状态分档也要重排网格 */
        if (typeof ResizeObserver === "function") {
          saItems.resizeObserver = new ResizeObserver(function () { saItems.onResize(); });
          saItems.resizeObserver.observe(saSkeleton.el("sa-scroll"));
        }
        saItems.rebuild();
      },
      dispose: function () {
        saItems.unsubs.splice(0).forEach(function (off) { off(); });
        if (saItems.resizeObserver && typeof saItems.resizeObserver.disconnect === "function") saItems.resizeObserver.disconnect();
        saItems.resizeObserver = null;
        saItems.unmountAll();
        saItems.rows = [];
        saItems.byId = {};
        saItems.total = 0;
        saItems.inited = false;
      },
      find: function (id) { return id && Object.prototype.hasOwnProperty.call(saItems.byId, id) ? saItems.byId[id] : null; },
      findIn: function (items, id) {
        for (var i = 0; i < items.length; i += 1) { if (items[i] && items[i].assetId === id) return items[i]; }
        return null;
      },
      onStore: function (state, changed) {
        var rebuild = !!(changed.items || changed.layout || changed.width || changed.groupsCollapsed || changed.locale);
        if (changed.locale) saItems.unmountAll();   // 行元素按键复用：换语言先把挂载的行全部卸下再重建
        if (rebuild) saItems.rebuild();
        if (rebuild || changed.selectedId) saItems.syncSelection();
        if (changed.moreLoading) saItems.updateMore();
        if (changed.locale) saShell.attr(saSkeleton.el("sa-scroll"), "aria-label", saI18n.t("items.list.label"));
      },

      /* ---------- 摊平成行 ---------- */
      measure: function (scroll) {
        var width = (scroll && scroll.clientWidth) || (typeof window !== "undefined" && window.innerWidth) || 0;
        var pad = saStore.state && saStore.state.width === "narrow" ? 20 : 24;   // 滚动容器的左右内边距（与样式分片的断点一致）
        var avail = Math.max(0, width - pad);
        /* 列数：先按最大卡片宽取最少的列数，再受「不小于最小卡片宽」约束——宽屏得到少而大的卡片，窄屏不会挤出小于 140 的列 */
        var per = Math.max(1, Math.ceil((avail + SA_GRID_GAP) / (SA_GRID_MAX + SA_GRID_GAP)));
        var most = Math.max(1, Math.floor((avail + SA_GRID_GAP) / (SA_GRID_MIN + SA_GRID_GAP)));
        per = Math.min(per, most);
        var card = Math.min(SA_GRID_MAX, (avail - SA_GRID_GAP * (per - 1)) / per);
        saItems.perRow = per;
        saItems.cardW = card;
        saItems.thumbH = Math.round(card * 10 / 16);
        saItems.rowH = saItems.thumbH + SA_CARD_META;
      },
      /* 时间线分组：项目范围按主会话，会话范围按日期；组间按组内最新时间降序 */
      group: function (items, scopeKind) {
        var groups = [];
        var index = {};
        items.forEach(function (asset) {
          var key = scopeKind === "session" ? "d" + saItems.dayKey(asset.lastSeenAt) : "s" + (asset.sessionId || asset.sessionTitle || "");
          if (!index[key]) {
            index[key] = { key: key, label: scopeKind === "session" ? saItems.dayLabel(asset.lastSeenAt) : asset.sessionTitle || saI18n.t("items.timeline.untitled"), latest: 0, items: [] };
            groups.push(index[key]);
          }
          index[key].items.push(asset);
          if ((asset.lastSeenAt || 0) > index[key].latest) index[key].latest = asset.lastSeenAt || 0;
        });
        groups.sort(function (a, b) { return b.latest - a.latest || (a.key < b.key ? -1 : 1); });
        return groups;
      },
      dayKey: function (ms) {
        var d = new Date(ms || 0);
        return d.getFullYear() + "-" + saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
      },
      dayLabel: function (ms) {
        var d = new Date(ms || 0);
        var lang = saI18n.lang;
        var today = saItems.dayKey(Date.now());
        var yesterday = saItems.dayKey(Date.now() - 86400000);
        var key = saItems.dayKey(ms);
        if (key === today) return saI18n.t("items.timeline.today");
        if (key === yesterday) return saI18n.t("items.timeline.yesterday");
        var sameYear = d.getFullYear() === new Date().getFullYear();
        if (lang === "en") return SA_MONTHS_EN[d.getMonth()] + " " + d.getDate() + (sameYear ? "" : ", " + d.getFullYear());
        return sameYear ? saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate()) : String(d.getFullYear()) + "-" + saPad2(d.getMonth() + 1) + "-" + saPad2(d.getDate());
      },
      rebuild: function () {
        var s = saStore.state;
        if (!s) return;
        saItems.measure(saSkeleton.el("sa-scroll"));
        var items = s.items;
        var rows = [];
        var byId = {};
        items.forEach(function (asset) { if (asset && typeof asset.assetId === "string") byId[asset.assetId] = asset; });
        saItems.byId = byId;
        if (s.layout === "grid") {
          for (var g = 0; g < items.length; g += saItems.perRow) {
            /* 键里带几何：卡片宽变了（窗格拉伸、宽屏详情开合）同一行才会重建，卡片的内联宽度不会停留旧值 */
            rows.push({ kind: "grid", key: "g" + saItems.perRow + ":" + saItems.cardW + ":" + items[g].assetId, h: saItems.rowH, items: items.slice(g, g + saItems.perRow) });
          }
        } else if (s.layout === "list") {
          rows.push({ kind: "head", key: "head", h: SA_ROW_H.head });
          items.forEach(function (asset, i) {
            rows.push({ kind: "row", key: "r" + (i === items.length - 1 ? "!" : "") + asset.assetId, h: SA_ROW_H.list, asset: asset, last: i === items.length - 1 });
          });
        } else {
          saItems.group(items, s.scope.kind).forEach(function (group) {
            /* 分组头的键带折叠标记：折叠状态变化时重建头部（aria-expanded 与箭头类才跟着换） */
            rows.push({ kind: "tlhead", key: "t" + group.key + (s.groupsCollapsed[group.key] ? "!" : ""), h: SA_ROW_H.tlHead + SA_ROW_H.tlGap, group: group, collapsed: !!s.groupsCollapsed[group.key] });
            if (s.groupsCollapsed[group.key]) return;
            group.items.forEach(function (asset, i) {
              /* 键带布局前缀与末行标记：布局切换、末行换位时旧行元素不复用（外层类名与内层结构不同） */
              rows.push({ kind: "row", key: "w" + (i === group.items.length - 1 ? "!" : "") + asset.assetId, h: SA_ROW_H.list, asset: asset, timeline: true, last: i === group.items.length - 1 });
            });
          });
        }
        if (s.nextCursor) rows.push({ kind: "more", key: "more", h: SA_ROW_H.more });
        saItems.rows = rows;
        saItems.total = rows.reduce(function (sum, row) { return sum + row.h; }, 0);
        saItems.render();
      },
      /* 只挂载滚动窗口附近的行；同一位置换了内容才重建元素 */
      render: function () {
        var scroll = saSkeleton.el("sa-scroll");
        var canvas = saSkeleton.el("sa-canvas");
        if (!scroll || !canvas) return;
        var top = (scroll.scrollTop || 0) - SA_OVERSCAN;
        var bottom = (scroll.scrollTop || 0) + (scroll.clientHeight || 0) + SA_OVERSCAN;
        var offset = 0;
        var keep = {};
        saItems.rows.forEach(function (row, index) {
          var inWindow = offset + row.h >= top && offset <= bottom;
          var node = saItems.mounted[index];
          if (inWindow) {
            keep[index] = true;
            if (!node || node.saKey !== row.key) {
              if (node) saItems.unmount(index, node);
              node = saItems.buildRow(row, index);
              node.saKey = row.key;
              saItems.mounted[index] = node;
              canvas.appendChild(node);
              saItems.attachThumbs(node);
            }
            node.style.setProperty("transform", "translateY(" + offset + "px)");
            node.style.setProperty("height", row.h + "px");
          } else if (node) {
            saItems.unmount(index, node);
          }
          offset += row.h;
        });
        Object.keys(saItems.mounted).forEach(function (index) {
          if (!keep[index]) saItems.unmount(Number(index), saItems.mounted[index]);
        });
        canvas.style.setProperty("height", Math.max(saItems.total, 1) + "px");
        saItems.syncSelection();
      },
      unmount: function (index, node) {
        saItems.detachThumbs(node);
        if (node.parentNode) node.parentNode.removeChild(node);
        delete saItems.mounted[index];
      },
      unmountAll: function () {
        Object.keys(saItems.mounted).forEach(function (index) { saItems.unmount(Number(index), saItems.mounted[index]); });
        var canvas = saSkeleton.el("sa-canvas");
        if (canvas) saUtil.clear(canvas);
      },
      attachThumbs: function (node) {
        var boxes = node.querySelectorAll("[data-sa-thumb]");
        var list = [];
        for (var i = 0; i < boxes.length; i += 1) {
          list.push(boxes[i]);
          saThumbs.attach(boxes[i], saItems.find(boxes[i].getAttribute("data-sa-thumb")));
        }
        if (list.length) saItems.thumbBoxes.push([node, list]);
      },
      detachThumbs: function (node) {
        saItems.thumbBoxes = saItems.thumbBoxes.filter(function (pair) {
          if (pair[0] !== node) return true;
          pair[1].forEach(function (box) { saThumbs.detach(box); });
          return false;
        });
      },

      /* ---------- 行元素 ---------- */
      availabilityLabel: function (asset) {
        var value = asset.availability;
        return saI18n.t("core.avail." + (SA_AVAIL_LABELS.indexOf(value) >= 0 ? value : "unknown"));
      },
      /* 「不可用」= 已知不可用的四种，一张白名单，与数据层 `availability=unavailable` 筛选逐字对齐（视图栏的计数也走它）。
         `unknown` 是文件引用核对前的常态（数据分册 §5.7、§8：核对后没变也回到 unknown），按不可用处置会让没核对过的
         引用全挂警示（真机取证：勾上「显示文件引用」后视图栏把它们全计入了「N 个不可用」）。写成白名单而不是
         「不是 available 也不是 unknown」：两处口径跟着数据层的表走，数据层以后多出一种可用性取值时不会悄悄分叉 */
      unavailableKinds: { missing: true, denied: true, changed: true, unsupported: true },
      isUnavailable: function (asset) {
        return Object.prototype.hasOwnProperty.call(saItems.unavailableKinds, asset.availability) === true;
      },
      buildRow: function (row, index) {
        var s = saStore.state;
        if (row.kind === "grid") {
          var gridRow = saUtil.el("div", "sa-row sa-gridrow");
          row.items.forEach(function (asset) { gridRow.appendChild(saItems.card(asset)); });
          return gridRow;
        }
        if (row.kind === "head") {
          var head = saUtil.el("div", "sa-row sa-row-head");
          var headRow = saUtil.el("div", "sa-listhead");
          ["name", "source", "session", "size", "time", "status"].forEach(function (name) {
            /* 类名与条目行的列一一对应（「时间」列两边都是 sa-col-date）：窄屏 / 中屏按类名隐藏列，表头必须跟着行同进同退
               （真机取证：表头单独叫 sa-col-time 时窄屏下「时间」留在表头、「状态」被挤成零宽） */
            headRow.appendChild(saUtil.el("span", "sa-col sa-col-" + (name === "time" ? "date" : name) + (name === "size" || name === "time" || name === "status" ? " sa-num" : ""), { text: saI18n.t("items.col." + name) }));
          });
          head.appendChild(headRow);
          return head;
        }
        if (row.kind === "more") {
          var more = saUtil.el("div", "sa-row sa-row-more");
          more.appendChild(saUtil.el("div", "sa-more", { text: s.moreLoading ? saI18n.t("items.more.loading") : "" }));
          return more;
        }
        if (row.kind === "tlhead") {
          var headOuter = saUtil.el("div", "sa-row sa-tlrow sa-tl-head" + (row.collapsed ? " sa-collapsed" : ""));
          var headCell = saUtil.el("div", "sa-tlcell");
          var headInner = saUtil.el("div", "sa-tlhead", { attrs: { "data-sa-group": row.group.key, tabindex: "0", role: "button" } });
          headInner.setAttribute("aria-expanded", row.collapsed ? "false" : "true");
          /* 可访问名称不另设：内容里的分组名与计数比一句通用的「折叠或展开分组」更有信息量 */
          saUtil.add(headInner,
            saUtil.icon("down", "sa-chevron"),
            saUtil.el("span", "sa-tltitle sa-ellipsis", { text: row.group.label, title: row.group.label }),
            saUtil.el("span", "sa-tlcount sa-num", { text: saI18n.t("items.timeline.count", { n: row.group.items.length }) }));
          headCell.appendChild(headInner);
          headOuter.appendChild(headCell);
          headOuter.style.setProperty("padding-top", SA_ROW_H.tlGap + "px");   // 组间间距算在分组头的行高里
          return headOuter;
        }
        var outer = saUtil.el("div", "sa-row sa-row-item" + (row.timeline ? " sa-tlrow sa-tl-item" + (row.last ? " sa-tl-last" : "") : "") + (row.last ? " sa-row-last" : ""));
        var inner = saItems.listRow(row.asset);
        if (row.timeline) {
          var cell = saUtil.el("div", "sa-tlcell");
          cell.appendChild(inner);
          outer.appendChild(cell);
        } else {
          outer.appendChild(inner);
        }
        return outer;
      },
      /* 卡片：缩略图位（图片且可用时由 saThumbs 填入 img，否则是占位）、引用标签、文件名与元信息。
         缩略图管线交接的 box 是 .sa-thumb 里面的 .sa-thumb-media 子层（管线会整体改写该层的 className，
         详情栏的缩略图同款）——.sa-tag 与定位它的 .sa-thumb 不能交出去。 */
      card: function (asset) {
        var unavailable = saItems.isUnavailable(asset);
        var art = saUtil.fileArt(asset);
        var card = saUtil.el("div", "sa-card", { attrs: { "data-sa-id": asset.assetId, tabindex: "0", role: "button", "aria-selected": "false" } });
        card.setAttribute("aria-label", asset.name);
        card.style.setProperty("width", saItems.cardW + "px");
        var thumb = saUtil.el("div", "sa-thumb");
        thumb.style.setProperty("height", saItems.thumbH + "px");
        var media = saUtil.el("div", "sa-thumb-media", { attrs: { "data-sa-thumb": asset.assetId } });
        saItems.fileArt(media, art);
        thumb.appendChild(media);
        thumb.appendChild(saUtil.el("span", "sa-tag sa-num" + (unavailable ? " sa-tag-warn" : ""), {
          text: unavailable ? saI18n.t("items.tag.unavailable") : saI18n.t("items.tag.refs", { n: asset.referenceCount || 0 }) }));
        var meta = saUtil.el("div", "sa-meta");
        var kind = saUtil.el("div", "sa-meta-line");
        saUtil.add(kind, saUtil.el("span", "sa-ellipsis", { text: saUtil.fmtSize(asset.sizeBytes) + " · " + saI18n.t("core.source." + (asset.source || "unknown")) }));
        saUtil.add(meta,
          saUtil.el("div", "sa-fname sa-ellipsis", { text: asset.name, title: asset.name }),
          kind);
        if (saStore.state.scope.kind === "project" && asset.sessionTitle) {
          var session = saUtil.el("div", "sa-meta-line");
          saUtil.add(session, saUtil.icon("folder"), saUtil.el("span", "sa-ellipsis", { text: asset.sessionTitle, title: asset.sessionTitle }));
          meta.appendChild(session);
        }
        var end = saUtil.el("div", "sa-meta-end");
        saUtil.add(end, saUtil.el("span", "sa-ellipsis sa-num", { text: saUtil.fmtDate(asset.lastSeenAt, saI18n.lang) }));
        if (unavailable) saUtil.add(end, saUtil.el("span", "sa-warn-text", { text: saItems.availabilityLabel(asset) }));
        meta.appendChild(end);
        card.appendChild(thumb);
        card.appendChild(meta);
        return card;
      },
      /* 占位图：类型图标 + 扩展名；note 给出时改写成原因。
         只往容器上加自己的类，不覆盖已有类名——缩略图位自带的 .sa-thumb（定位 .sa-tag 的锚点）必须保留 */
      fileArt: function (box, art, note) {
        saUtil.clear(box);
        box.classList.add("sa-fileart", art.tone);
        saUtil.add(box, saUtil.icon(art.icon, "sa-icon-lg"),
          saUtil.el("span", note ? "sa-fileart-note" : "sa-fileart-caption", { text: note || art.ext || "" }));
      },
      listRow: function (asset) {
        var unavailable = saItems.isUnavailable(asset);
        var art = saUtil.fileArt(asset);
        var row = saUtil.el("div", "sa-listrow", { attrs: { "data-sa-id": asset.assetId, tabindex: "0", role: "button", "aria-selected": "false" } });
        row.setAttribute("aria-label", asset.name);
        var iconBox = saUtil.el("span", "sa-typeicon " + art.tone);
        iconBox.appendChild(saUtil.icon(art.icon));
        var sub = saUtil.el("div", "sa-listsub sa-ellipsis", { text: saI18n.t("items.tag.refs", { n: asset.referenceCount || 0 }) });
        /* 已知不可用的资源在次要行再挂一段「· 缺失」：状态列在中屏（时间线在中屏与窄屏）由样式收起，收起后行里
           就没有任何提示了（原型的次要行同样带「· 缺失」）；状态列看得见时两处是同一句话 */
        if (unavailable) sub.appendChild(saUtil.el("span", "sa-warn-text", { text: " · " + saItems.availabilityLabel(asset) }));
        var file = saUtil.add(saUtil.el("div", "sa-listfile"), iconBox,
          saUtil.add(saUtil.el("div", "sa-listfile-text"),
            saUtil.el("div", "sa-fname sa-ellipsis", { text: asset.name, title: asset.name }),
            /* 次要行不折行：行高是定值（虚拟化按它摆位置），折了行会压到下一行上（真机取证：窗格 240 时「1 次引用」折成两行） */
            sub));
        saUtil.add(row, file,
          saUtil.el("span", "sa-col sa-col-source sa-ellipsis", { text: saI18n.t("core.source." + (asset.source || "unknown")) }),
          saUtil.el("span", "sa-col sa-col-session sa-ellipsis", { text: asset.sessionTitle || "", title: asset.sessionTitle || "" }),
          saUtil.el("span", "sa-col sa-col-size sa-num", { text: saUtil.fmtSize(asset.sizeBytes) }),
          saUtil.el("span", "sa-col sa-col-date sa-num", { text: saUtil.fmtDate(asset.lastSeenAt, saI18n.lang) }));
        /* 状态列两种行都带：时间线行在中屏、窄屏由样式分片收起，宽屏保留（缺失资源在时间线里也看得到状态） */
        saUtil.add(row, saUtil.el("span", "sa-col sa-col-status" + (unavailable ? " sa-warn-text" : ""), { text: saItems.availabilityLabel(asset) }));
        return row;
      },
      updateMore: function () {
        var text = saStore.state.moreLoading ? saI18n.t("items.more.loading") : "";
        Object.keys(saItems.mounted).forEach(function (index) {
          var row = saItems.rows[index];
          if (row && row.kind === "more") saItems.mounted[index].firstChild.textContent = text;
        });
      },
      syncSelection: function () {
        var id = saStore.state.selectedId;
        Object.keys(saItems.mounted).forEach(function (index) {
          var nodes = saItems.mounted[index].querySelectorAll("[data-sa-id]");
          for (var i = 0; i < nodes.length; i += 1) {
            var selected = nodes[i].getAttribute("data-sa-id") === id;
            nodes[i].classList.toggle("sa-selected", selected);
            nodes[i].setAttribute("aria-selected", selected ? "true" : "false");
          }
        });
      },

      /* ---------- 滚动、焦点与键盘 ---------- */
      /* 容器尺寸变化（窗格拉伸、宽屏详情开合）：几何没变就不重排 */
      onResize: function () {
        if (!saItems.inited || !saStore.state) return;
        var per = saItems.perRow;
        var card = saItems.cardW;
        saItems.measure(saSkeleton.el("sa-scroll"));
        if (saItems.perRow === per && saItems.cardW === card) return;
        saItems.rebuild();
      },
      onScroll: function () {
        saItems.render();
        var s = saStore.state;
        var scroll = saSkeleton.el("sa-scroll");
        if (s.nextCursor && !s.moreLoading && !s.listLoading && scroll.scrollTop + (scroll.clientHeight || 0) >= (scroll.scrollHeight || saItems.total) - (scroll.clientHeight || 0) * 2) {
          saActions.loadMore();   // 距末尾两屏以内取下一页
        }
      },
      resetScroll: function () {
        var scroll = saSkeleton.el("sa-scroll");
        if (scroll && scroll.scrollTop) scroll.scrollTop = 0;
      },
      toggleGroup: function (key) {
        if (!key) return;
        var collapsed = Object.assign({}, saStore.state.groupsCollapsed);
        collapsed[key] = !collapsed[key];
        saStore.set({ groupsCollapsed: collapsed });   // 记忆只在本次页面生命周期内、按代际隔离（换绑即清）
      },
      rowIndexOf: function (id) {
        for (var i = 0; i < saItems.rows.length; i += 1) {
          var row = saItems.rows[i];
          if (row.kind === "row" && row.asset.assetId === id) return i;
          if (row.kind === "grid" && row.items.some(function (asset) { return asset.assetId === id; })) return i;
        }
        return -1;
      },
      /* 键盘只在焦点落在条目区内的条目或分组头上时接管；返回 true 表示已处理 */
      handleKey: function (ev) {
        var target = ev.target;
        if (!target || typeof target.closest !== "function") return false;
        var key = ev.key;
        var itemNode = target.closest("[data-sa-id]");
        if (!itemNode) {
          var head = target.closest("[data-sa-group]");
          if (head && (key === "Enter" || key === " ")) {
            saItems.toggleGroup(head.getAttribute("data-sa-group"));
            if (ev.preventDefault) ev.preventDefault();
            return true;
          }
          return false;
        }
        if (key !== " " && key !== "Enter" && key !== "ArrowDown" && key !== "ArrowUp" && key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return false;
        var id = itemNode.getAttribute("data-sa-id");
        var index = saItems.rowIndexOf(id);
        if (index < 0) return false;
        if (ev.preventDefault) ev.preventDefault();
        if (key === " " || key === "Enter") {
          var wasSelected = saStore.state.selectedId === id;
          saActions.select(id);
          if (key === "Enter" && wasSelected) saActions.openPreview(id, itemNode);   // 已选中时回车打开预览
          return true;
        }
        var pos = saItems.neighbor(index, id, key);
        if (pos) saItems.focusAt(pos.row, pos.col);
        return true;
      },
      /* 方向键的目标：{row, col}；列表与时间线上下，网格四向（同列优先，末行退到最后一列） */
      neighbor: function (index, id, key) {
        var s = saStore.state;
        var rows = saItems.rows;
        var grid = s.layout === "grid";
        function isItem(row) { return grid ? row.kind === "grid" : row.kind === "row"; }
        function step(from, delta) {
          for (var i = from + delta; i >= 0 && i < rows.length; i += delta) { if (isItem(rows[i])) return i; }
          return -1;
        }
        var col = 0;
        if (grid && rows[index]) {
          col = rows[index].items.indexOf(saItems.find(id));
          if (col < 0) col = 0;
        }
        var target = -1;
        if (key === "Home") target = step(-1, 1);
        else if (key === "End") rows.forEach(function (row, i) { if (isItem(row)) target = i; });
        else if (key === "ArrowDown") target = step(index, 1);
        else if (key === "ArrowUp") target = step(index, -1);
        else if (grid && key === "ArrowLeft" && col > 0) return { row: index, col: col - 1 };
        else if (grid && key === "ArrowRight" && rows[index] && col + 1 < rows[index].items.length) return { row: index, col: col + 1 };
        if (target < 0 || !rows[target]) return null;
        return { row: target, col: grid ? Math.min(col, rows[target].items.length - 1) : 0 };
      },
      focusAt: function (index, col) {
        saItems.ensureVisible(index);
        var node = saItems.mounted[index];
        var targets = node ? node.querySelectorAll("[data-sa-id]") : [];
        if (targets && targets[col]) targets[col].focus();
      },
      ensureVisible: function (index) {
        var scroll = saSkeleton.el("sa-scroll");
        if (!scroll) return;
        var top = 0;
        for (var i = 0; i < index; i += 1) top += saItems.rows[i].h;
        var row = saItems.rows[index];
        var viewTop = scroll.scrollTop || 0;
        var viewHeight = scroll.clientHeight || 0;
        if (top < viewTop) scroll.scrollTop = Math.max(0, top - 4);
        else if (top + row.h > viewTop + viewHeight) scroll.scrollTop = top + row.h - viewHeight + 4;
        saItems.render();
      }
    };
