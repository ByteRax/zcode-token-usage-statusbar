      /* ---------- 工作区（市场/自选共用外壳） ---------- */
      function currentRows() {
        var snap = S.snaps[S.page];
        return snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
      }
      function rowById(id) {
        var rows = currentRows();
        if (rows) {
          for (var i = 0; i < rows.length; i++) if (rows[i].instrumentId === id) return rows[i];
        }
        var mk = S.snaps.market, wk = S.snaps.watch; // 跨分节找（详情选中项可能不在当前页）
        var pools = [mk && mk.data && mk.data.items, wk && wk.data && wk.data.items];
        for (var p = 0; p < pools.length; p++) {
          var arr = pools[p];
          if (arr) for (var k = 0; k < arr.length; k++) if (arr[k].instrumentId === id) return arr[k];
        }
        return null;
      }
      function renderWorkspace(content) {
        var shell = el("section", "shell");
        shell.setAttribute("data-shell", "");
        if (S.layout === "narrow" && S.detail.instrumentId && narrowDetailOpen()) shell.classList.add("show-detail");
        shell.appendChild(buildListPane());
        shell.appendChild(buildDetailPane());
        var rail = el("aside", "right-rail");
        rail.setAttribute("data-railpane", "");
        fillRail(rail);
        shell.appendChild(rail);
        content.appendChild(shell);
      }
      function narrowDetailOpen() {
        return S.detail.instrumentId !== null && S._narrowDetail === true;
      }
      function patchWorkspace() {
        var shell = $("mktContent").querySelector("[data-shell]");
        if (!shell) { render(); return; }
        var ui = grabUI();
        // 列表 keyed patch
        var pane = shell.querySelector(".list-pane");
        if (pane) {
          var rows = currentRows() || [];
          var heat = pageMode() === "heat" && !(S.page === "watch" && S.watch.manage);
          var list = pane.querySelector(".rows");
          if (list) {
            if (heat) fillHeatCells(list, rows);
            else keyedList(list, rows);
          }
          var count = pane.querySelector("[data-rowcount]");
          if (count) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        }
        // 详情与右栏整块按当前快照刷新（输入控件都在列表/弹层，详情区重建不抢焦点）
        var detailWrap = shell.querySelector("[data-detailpane]");
        if (detailWrap) {
          var nu = buildDetailPane();
          detailWrap.parentNode.replaceChild(nu, detailWrap);
        }
        var rail = shell.querySelector("[data-railpane]");
        if (rail) fillRail(rail);
        restoreUI(ui);
        narrowMarks();
      }

      /* ---------- 左栏（列表/热力图） ---------- */
      function listHeadMeta() {
        return S.page === "watch"
          ? { title: t("myWatch"), chips: watchGroups(), sel: S.watch.group, act: "group" }
          : { title: t("globalMarket"), chips: marketCategories(), sel: S.market.category, act: "cat" };
      }
      function marketCategories() {
        var snap = S.snaps.market;
        var cats = snap && snap.data && snap.data.categories;
        if (!Array.isArray(cats) || !cats.length) return [{ id: "all", count: 0 }];
        return cats;
      }
      function watchGroups() {
        var snap = S.snaps.watch;
        var gs = snap && snap.data && snap.data.groups;
        if (!Array.isArray(gs) || !gs.length) return [{ id: "all", name: null, count: 0 }];
        return gs;
      }
      function buildListPane() {
        var meta = listHeadMeta();
        var pane = el("aside", "list-pane");
        pane.setAttribute("data-scrollkey", "list");
        var head = el("div", "pane-head");
        head.appendChild(el("span", "pane-title", meta.title));
        var tools = el("div", "pane-tools");   // 计数与图标按钮成组靠右：栏窄／字号大时装不下就整组换行，不会有谁落单到标题下面
        var rows = currentRows() || [];
        var count = el("span", "small muted", S.page === "watch"
          ? tf("watchLimitN", rows.length, watchLimits().watchlistMax)   // 上限 200 如实呈现（G）
          : rows.length + " " + tn("itemOne", "itemsUnit", rows.length));
        count.setAttribute("data-rowcount", "");
        tools.appendChild(count);
        var curveBtn = null;
        if (S.page === "market" && S.market.category === "macro") {
          curveBtn = el("button", "outline", t("curveEntry"));
          curveBtn.setAttribute("type", "button");
          curveBtn.setAttribute("data-tool", "curve");
          pkey(curveBtn, "curve");
          curveBtn.addEventListener("click", openCurve);   // 宏观芯片下的收益率曲线入口（F/G27）
        }
        var manageRow = null;
        if (S.page === "watch" && S.watch.manage) {
          manageRow = el("div", "manage-row");   // 批量管理的按钮独占标题下面一行：最多八个，比栏宽时在行内折行，不挤出栏外、也不拆散图标按钮
          manageRow.appendChild(manageTools());
        } else if (S.page === "watch") {
          var add = iconBtn("plus", t("addAsset"), "search", "add-asset");   // 与头栏「搜索资产」同图标：焦点键分开
          add.addEventListener("click", openSearch);
          tools.appendChild(add);
        }
        if (S.page === "market" || S.page === "watch") {
          var modeOn = pageMode() === "heat";
          var modeBtn = iconBtn(modeOn ? "list" : "grid", modeOn ? t("modeList") : t("modeHeat"), "mode");
          modeBtn.addEventListener("click", function () {
            if (S.page === "watch") S.watch.mode = S.watch.mode === "heat" ? "list" : "heat";
            else S.market.mode = S.market.mode === "heat" ? "list" : "heat";
            patchOrRender(true);
          });
          tools.appendChild(modeBtn);
        }
        var moreBtn = iconBtn("more", t("moreActions"), "listmenu");
        moreBtn.addEventListener("click", function () { openListMenu(moreBtn); });
        tools.appendChild(moreBtn);
        head.appendChild(tools);
        if (manageRow) head.appendChild(manageRow);
        if (curveBtn) {   // 曲线入口独占标题下面一行：挤在标题行里，栏窄时（两栏布局的列表只有 300 多像素）会把「更多」挤到下一行落单
          var curveRow = el("div", "curve-row");
          curveRow.appendChild(curveBtn);
          head.appendChild(curveRow);
        }
        pane.appendChild(head);
        // chips
        var chips = el("div", "chips");
        meta.chips.forEach(function (c) {
          var label;
          if (c.name != null) label = nameOf(c.name, S.locale);            // 用户组以快照 name 为准
          else if (c.id === "all") label = t("groupAll");
          else label = t("cat_" + c.id) !== "cat_" + c.id ? t("cat_" + c.id) : c.id; // 目录分类/内置组按 id 本地化
          var b = el("button", null, label);
          b.setAttribute("type", "button");
          if (finite(c.count)) b.setAttribute("aria-label", label + " · " + c.count);
          if (meta.sel === c.id) b.classList.add("sel");
          b.setAttribute("data-pkey", "chip:" + S.page + ":" + c.id);
          b.addEventListener("click", function () {
            if (S.page === "watch") S.watch.group = c.id; else S.market.category = c.id;
            closeOverlays();
            dropStaleIntent(S.page);   // 新选择下面不拿旧类目 / 旧分组的行充数（R05）
            render();
            void fetchSection(S.page, sectionParams(S.page));
          });
          chips.appendChild(b);
        });
        pane.appendChild(chips);
        // 表头
        var thead = el("div", "table-head");
        thead.appendChild(el("span", null, t("colAsset")));
        thead.appendChild(el("span", "right", t("colSpark")));
        var sortBtn = el("button", "right", t("colQuote") + " " + (S.market.sort === "change_desc" || (S.page === "watch" && S.watch.sort === "change_desc") ? "↓" : "↕"));
        sortBtn.setAttribute("type", "button");
        sortBtn.setAttribute("aria-label", t("sortChangeDesc"));
        sortBtn.setAttribute("data-pkey", "sort");
        sortBtn.addEventListener("click", function () { toggleSort(); });
        thead.appendChild(sortBtn);
        pane.appendChild(thead);
        // 行区（分节失败 → 错误空态，不留无解释的空白）
        var listSnap = S.snaps[S.page];
        var list = el("div", "rows");
        list.setAttribute("role", "listbox");
        list.addEventListener("keydown", onListKey);   // 键盘 Up/Down（热力图四方向）：见 onListKey
        // 首帧未到（或切换类目 / 分组后旧意图的帧已撤下）＝加载态；分节失败 → 错误空态；有帧且为空才是「没有匹配资产」
        if (!listSnap) list.appendChild(el("div", "empty", t("loading")));
        else if (listSnap.ok === false && !listSnap.data) {
          list.appendChild(el("div", "empty", errText(listSnap.error)));
        } else if (pageMode() === "heat" && !(S.page === "watch" && S.watch.manage)) fillHeatCells(list, rows);
        else keyedList(list, rows);
        if (listSnap && listSnap.ok !== false && !rows.length) list.appendChild(el("div", "empty", t("noMatch")));
        pane.appendChild(list);
        pane.appendChild(el("div", "footer-note", S.page === "watch" ? t("manageHint") : t("browseHint")));
        return pane;
      }
      function toggleSort() {
        if (S.page === "watch") {
          S.watch.sort = S.watch.sort === "change_desc" ? "manual" : "change_desc";
        } else {
          S.market.sort = S.market.sort === "change_desc" ? "default" : "change_desc";
        }
        dropStaleIntent(S.page);
        render();
        void fetchSection(S.page, sectionParams(S.page));
      }
      // 列表键盘（PRODUCT §A「键盘 Up/Down/Enter」）。
      // 宽/中档（列表与详情并排）：上下键移动「选中」，详情随动，焦点跟到新行。
      // 窄档（选中即进详情）：上下键只移动焦点、不发详情请求，Enter 才选中并进详情——否则每按一下都被带离列表。
      // Enter 不在这里处理：行是原生按钮，Enter/空格由浏览器触发 click（与鼠标同一入口）。
      // 热力图同属资产网格：左右 ±1、上下 ±一行（宽/中档 3 列、窄档 2 列，与 CSS 一致）。到头原地不动，也不让页面滚动。
      function onListKey(ev) {
        var k = ev && ev.key;
        var cols = 0;
        if (k === "ArrowDown") cols = 1;
        else if (k === "ArrowUp") cols = -1;
        else if (k === "ArrowRight") cols = 1;
        else if (k === "ArrowLeft") cols = -1;
        else return;
        var list = $("mktContent").querySelector(".rows");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-asset-select]"));
        if (!cells.length) return;
        var heat = list.classList.contains("heatmap");
        if (heat) { if (k === "ArrowDown" || k === "ArrowUp") cols *= S.layout === "narrow" ? 2 : 3; }   // 上下＝一行（窄档 2 列、其余 3 列）
        else if (k === "ArrowLeft" || k === "ArrowRight") return;   // 列表态只管上下
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + cols));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (S.layout !== "narrow") selectInstrument(node.getAttribute("data-asset-select"));   // 全渲后行节点重建，焦点由 data-pkey 恢复
        var live = $("mktContent").querySelector('[data-pkey="' + (heat ? "heat:" : "row:") + node.getAttribute("data-asset-select") + '"]');
        if (live && live.scrollIntoView) live.scrollIntoView({ block: "nearest" });
      }
      function pageMode() {
        return (S.page === "watch" ? S.watch.mode : S.market.mode) || "list";
      }
      function rowLabel(row) {
        return nameOf(row.name, S.locale) || row.symbol || row.instrumentId;
      }
      // keyed patch：行按 instrumentId 复用节点，只改文本/类名（R10）
      function keyedList(list, rows) {
        list.classList.remove("heatmap");   // 列表态撤掉热力网格容器类
        var existing = {};
        var kids = Array.prototype.slice.call(list.children);
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && existing[id] === undefined) existing[id] = k;
        });
        var keep = {};
        rows.forEach(function (row, i) {
          var node = existing[row.instrumentId];
          if (node && (node.tagName !== "BUTTON" || S.watch.manage)) {
            // 结构不符（热力格复用 / 管理态重建）：旧节点先摘除再重建，防同 id 双节点
            list.removeChild(node);
            existing[row.instrumentId] = null;
            node = null;
          }
          if (!node) node = buildRow(row);
          else updateRow(node, row);
          keep[row.instrumentId] = true;
          var ref = list.children[i] || null;
          if (ref !== node) list.insertBefore(node, ref);
        });
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          // 只回收自己管理的行节点；错误/空态说明等无 id 节点保留（patch 不清解释性内容）
          if (id && !keep[id]) list.removeChild(k);
        });
      }
      function buildRow(row) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-instrument-id", row.instrumentId);
        b.setAttribute("data-asset-select", row.instrumentId);   // R01：可点击资产选择的稳定命名基线
        b.setAttribute("data-pkey", "row:" + row.instrumentId);
        b.addEventListener("click", function () { selectInstrument(row.instrumentId); });
        b.addEventListener("contextmenu", function (ev) {
          ev.preventDefault();
          openRowMenu(ev, row.instrumentId);
        });
        if (S.page === "watch" && S.watch.manage) {
          // 拖拽排序（manual 序才可用；HTML5 DnD，放手后 watch.reorder CAS 提交 —— G/R22）
          var canDrag = S.watch.sort === "manual";
          b.setAttribute("draggable", canDrag ? "true" : "false");
          b.title = canDrag ? t("dragHandle") : t("dragDisabled");
          if (canDrag) {
            b.addEventListener("dragstart", function (ev) {
              S._dragId = row.instrumentId;
              if (ev && ev.dataTransfer) { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", row.instrumentId); }
            });
            b.addEventListener("dragend", function () { S._dragId = null; });
            b.addEventListener("dragover", function (ev) {
              if (!S._dragId || S._dragId === row.instrumentId) return;
              if (ev && ev.preventDefault) ev.preventDefault();
              b.classList.add("drop-mark");   // 插入位指示
            });
            b.addEventListener("dragleave", function () { b.classList.remove("drop-mark"); });
            b.addEventListener("drop", function (ev) {
              b.classList.remove("drop-mark");
              if (!S._dragId || S._dragId === row.instrumentId) return;
              if (ev && ev.preventDefault) ev.preventDefault();
              var rows = currentRows() || [];
              var order = rows.map(function (r) { return r.instrumentId; });
              var fromI = order.indexOf(S._dragId);
              if (fromI < 0) { S._dragId = null; return; }
              var overRect = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, height: 0 };
              var before = !(ev && finite(ev.clientY) && overRect.height && ev.clientY >= overRect.top + overRect.height / 2);
              order.splice(fromI, 1);
              var targetI = order.indexOf(row.instrumentId);
              order.splice(before ? targetI : targetI + 1, 0, S._dragId);
              S._dragId = null;
              commitReorder(order);
            });
          }
        }
        updateRow(b, row);
        return b;
      }
      function updateRow(node, row) {
        if (node.getAttribute("data-instrument-id") !== row.instrumentId) node.setAttribute("data-instrument-id", row.instrumentId);
        node.classList.toggle("selected", S.detail.instrumentId === row.instrumentId);
        node.setAttribute("aria-pressed", S.detail.instrumentId === row.instrumentId ? "true" : "false");
        clear(node);
        // 名称 / 代码 + 过期缓存标
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", rowLabel(row)));
        var sym = el("div", "symbol", row.symbol || "");
        if (row.quality && row.quality.freshness === "stale") sym.textContent += " · " + t("cached");
        nameBox.appendChild(sym);
        // 自选页：所属分组的徽标（一个资产可属多个组；契约 §4 watch.group.assign）
        if (S.page === "watch" && Array.isArray(row.groups) && row.groups.length) {
          var gDefs = watchGroups();
          row.groups.slice(0, 3).forEach(function (gid) {
            var gDef = null;
            for (var gi = 0; gi < gDefs.length; gi++) if (gDefs[gi].id === gid) { gDef = gDefs[gi]; break; }
            if (!gDef) return;
            nameBox.appendChild(el("span", "badge", gDef.name != null ? nameOf(gDef.name, S.locale) : gid));
            nameBox.appendChild(document.createTextNode(" "));
          });
          if (row.groups.length > 3) nameBox.appendChild(el("span", "tiny muted", "+" + (row.groups.length - 3)));
        }
        node.appendChild(nameBox);
        // 迷你趋势：有真实点才画（画布常在，无数据不落笔）。快照没内嵌 spark 时用本会话已取到的（契约 §3.4）
        var sparkWrap = el("span");
        var cv = el("canvas", "spark");
        cv.setAttribute("aria-hidden", "true");
        sparkWrap.appendChild(cv);
        node.appendChild(sparkWrap);
        var got = rowSpark(row);
        drawWhenLaidOut(cv, function () { drawSpark(cv, got ? got.points : null); });
        // 现价 / 涨跌幅（逐行真值；不可用/无源分开呈现 —— R02/R03）
        var q = row.quote;
        var quoteBox = el("span", "right");
        if (!q) {
          quoteBox.appendChild(el("div", "quote num", "—"));
          var na = el("div", "move num muted", row.error && row.error.detail === "no-source" ? t("noSourceShort") : t("quoteNA"));
          na.title = row.error ? errText(row.error) : "";
          quoteBox.appendChild(na);
        } else {
          quoteBox.appendChild(el("div", "quote num", fmtNum(q.price, row.precision)));
          quoteBox.appendChild(el("div", "move num" + dirOf(q.changePercent), fmtPct(q.changePercent)));
        }
        node.appendChild(quoteBox);
        // 管理态：勾选（批量编辑）/ 上移 / 下移 / 高频钉选 / 移除
        if (S.page === "watch" && S.watch.manage) {
          var tools = el("span", "row-manage");
          var picked = !!S.watch.selected[row.instrumentId];
          var pick = miniBtn("check", tf(picked ? "unselectRow" : "selectRow", rowLabel(row)), function () {
            if (S.watch.selected[row.instrumentId]) delete S.watch.selected[row.instrumentId];
            else S.watch.selected[row.instrumentId] = true;
            render();   // 行内勾选态与头部的「批量操作（N）」一起更新；焦点经 data-pkey 回到本按钮
          });
          pick.setAttribute("data-pkey", "pick:" + row.instrumentId);
          pick.setAttribute("aria-pressed", picked ? "true" : "false");
          tools.appendChild(pick);
          tools.appendChild(miniBtn("up", t("moveUp"), function () { moveRow(row.instrumentId, -1); }, "row-up:" + row.instrumentId));
          tools.appendChild(miniBtn("down", t("moveDown"), function () { moveRow(row.instrumentId, 1); }, "row-down:" + row.instrumentId));
          var hfMax = watchLimits().highFreqMax;
          var hfFull = !row.highFreq && finite(hfMax) && watchHfCount() >= hfMax;
          var hf = miniBtn("star", row.highFreq ? t("hfUnpin") : (hfFull ? tf("hfMax", hfMax) : t("hfPin")), function () {
            void doAction({ action: "watch.setHighFreq", instrumentId: row.instrumentId, pinned: !row.highFreq });
          });
          hf.setAttribute("data-pkey", "row-hf:" + row.instrumentId);
          if (hfFull) hf.disabled = true;   // 满 12 个：禁用并说明（G）
          tools.appendChild(hf);
          tools.appendChild(miniBtn("trash", t("removeWatch"), function () { void doAction({ action: "watch.remove", instrumentId: row.instrumentId }); }, "row-remove:" + row.instrumentId));
          node.appendChild(tools);
        }
      }
      function watchLimits() {
        var snap = S.snaps.watch;
        return (snap && snap.data && snap.data.limits) || { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 };
      }
      function watchHfCount() {
        var wl = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.watchlist;
        if (wl && finite(wl.highFreq)) return wl.highFreq;
        var rows = currentRows() || [];
        return rows.filter(function (r) { return r.highFreq === true; }).length;
      }
      function miniBtn(icon, label, run, key) {
        var b = el("button", null);
        b.setAttribute("type", "button");
        b.setAttribute("aria-label", label);
        b.setAttribute("title", label);
        b.setAttribute("data-pkey", key);
        b.appendChild(svgIcon(icon));
        b.addEventListener("click", function (ev) { ev.stopPropagation(); run(); });
        return b;
      }
      // 热力图：等面积格子，涨跌幅三档着色；过期/不可用不染色显示中性；范围/分档/样本说明
      function fillHeatCells(list, rows) {
        clear(list);
        list.classList.add("heatmap");   // 等面积网格容器（3 列；窄栏 2 列）
        var hi = -Infinity, lo = Infinity;
        rows.forEach(function (r) {
          var c = r.quote && r.quote.changePercent;
          if (heatColorable(r) && finite(c)) { if (c > hi) hi = c; if (c < lo) lo = c; }
        });
        rows.forEach(function (row) {
          var c = row.quote && row.quote.changePercent;
          var paintable = heatColorable(row) && finite(c);
          var cls = "heat";
          if (paintable) {
            cls += c >= 0 ? " up" : " down";
            var abs = Math.abs(c);
            if (abs < 1) cls += " t1";
            else if (abs < 2) cls += " t2";   // 三档深浅；≥2% 全饱和
          } else {
            cls += " neutral";   // 过期／不可用：中性，不染色（G）
          }
          var cell = el("button", cls);
          cell.setAttribute("type", "button");
          cell.setAttribute("data-instrument-id", row.instrumentId);
          cell.setAttribute("data-asset-select", row.instrumentId);   // R01：热力格同样可选中资产
          cell.setAttribute("data-pkey", "heat:" + row.instrumentId); // 重渲后恢复键盘焦点
          cell.setAttribute("title", rowLabel(row) + " · " + (finite(c) ? fmtPct(c) : t("heatNeutral")) +
            " · " + (row.quality ? (t("fr_" + (row.quality.freshness || "unknown")) !== "fr_" + (row.quality.freshness || "unknown") ? t("fr_" + (row.quality.freshness || "unknown")) : (row.quality.freshness || "")) : ""));
          cell.appendChild(el("span", null, rowLabel(row)));
          cell.appendChild(el("b", "num", finite(c) ? fmtPct(c) : "—"));
          cell.addEventListener("click", function () { selectInstrument(row.instrumentId); });
          list.appendChild(cell);
        });
        var note = el("div", "footer-note", finite(hi) ? tf("heatNote", fmtPct(lo), fmtPct(hi), rows.length) : t("heatRangeNone"));
        list.appendChild(note);
        list.appendChild(el("div", "footer-note", tf("heatLegend", 1, 2)));
      }
      // 数据只取行自己的 quote.changePercent 与 quality.freshness：过期/未知 freshness 不染色
      function heatColorable(row) {
        var fr = row && row.quality && row.quality.freshness;
        return fr === "live" || fr === "delayed";
      }
      // 自选手动排序（键盘等价入口；拖拽在 manage 工具上）
      function moveRow(id, dir) {
        var snap = S.snaps.watch;
        var rows = snap && snap.data && snap.data.items;
        if (!rows) return;
        var order = rows.map(function (r) { return r.instrumentId; });
        var i = order.indexOf(id);
        var j = i + dir;
        if (i < 0 || j < 0 || j >= order.length) return;
        var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
        commitReorder(order);
      }
      function commitReorder(order) {
        var snap = S.snaps.watch;
        var rev = snap && snap.data ? snap.data.revision : 0;
        void doAction({ action: "watch.reorder", order: order, expectedRevision: finite(rev) ? rev : 0 })
          .then(function (res) {
            if (res && res.ok) showToast(t("reorderDone"));
            else if (res && res.error && res.error.code === "conflict") showToast(t("reorderConflict")); // 冲突专属文案（doAction 的通用提示会被覆盖）
          });
      }

      /* ---------- 右键菜单（收藏/移除、创建预警、设为输入框行情芯片、加入分组） ---------- */
      function openRowMenu(ev, id) {
        var row = rowById(id);
        var items = [];
        if (row && row.watched) items.push({ label: t("removeWatch"), run: function () { void doAction({ action: "watch.remove", instrumentId: id }); } });
        else items.push({ label: t("addWatch"), run: function () { void doAction({ action: "watch.add", instrumentId: id }); } });
        items.push({ label: t("createAlert"), run: function () { openAlertDialog(id); } });
        items.push({ label: t("setChip"), run: function () { void doAction({ action: "watch.setChip", instrumentId: id }).then(function (r) { if (r && r.ok) showToast(t("chipSet")); }); } });
        if (row && row.watched) {   // 高频钉选：满 12 个禁用并说明（G/R22）
          var hfMaxM = watchLimits().highFreqMax;
          var hfFullM = !row.highFreq && watchHfCount() >= hfMaxM;
          items.push({
            label: row.highFreq ? t("hfUnpin") : t("hfPin"),
            disabled: hfFullM,
            reason: hfFullM ? tf("hfMax", hfMaxM) : "",
            run: function () { void doAction({ action: "watch.setHighFreq", instrumentId: id, pinned: !row.highFreq }); }
          });
        }
        var groups = watchGroups().filter(function (g) { return g.id !== "all"; });
        var anchor = ev.target && ev.target.closest ? ev.target.closest(".asset-row") || ev.target : document.body;
        if (groups.length) {
          // 已在的组标 ✓、点了移出；没在的组点了加入。契约 §4：assign 只加入，groupId:null 才移出（且是移出全部）
          var inGroups = row && Array.isArray(row.groups) ? row.groups : [];
          groups.forEach(function (g) {
            var member = inGroups.indexOf(g.id) >= 0;
            items.push({
              label: (member ? "✓ " : "") + t(member ? "removeFromGroup" : "addToGroup") + " · " + (g.name != null ? nameOf(g.name, S.locale) : g.id),
              run: function () { void setGroupMembership(row, g.id, !member); }
            });
          });
        } else if (!S.snaps.watch) {
          // 组清单还没拉过：懒拉一次自选快照后重开菜单（菜单不假造组名）
          items.push({
            label: t("addToGroup") + " ›",
            run: function () {
              void fetchSection("watch", sectionParams("watch")).then(function () { openRowMenu(ev, id); });
            }
          });
        } else items.push({ label: t("noGroups"), disabled: true });
        openMenu(anchor, items);
      }
      // 加入 / 移出分组（契约 §4 watch.group.assign：assign 只加入；groupId:null＝移出全部分组）。
      // 没在自选里的行先加自选（挂载只接受自选内的资产）；移出单个组＝先移出全部，再把其余的组逐个加回。
      async function setGroupMembership(row, gid, add) {
        var id = row.instrumentId;
        if (!row.watched) {
          var added = await doAction({ action: "watch.add", instrumentId: id });
          if (!added || added.ok === false) return;
        }
        var r = await doAction({ action: "watch.group.assign", instrumentId: id, groupId: add ? gid : null });
        if (!r || r.ok === false) return;
        if (!add) {
          var keep = (Array.isArray(row.groups) ? row.groups : []).filter(function (x) { return x !== gid; });
          for (var i = 0; i < keep.length; i++) {
            var back = await doAction({ action: "watch.group.assign", instrumentId: id, groupId: keep[i] });
            if (!back || back.ok === false) return;
          }
        }
        showToast(t(add ? "groupAssigned" : "groupRemoved"));
      }
      // 更多菜单（列表头）
      function openListMenu(anchor) {
        var items = [
          { label: S.market.sort === "change_desc" ? t("sortDefault") : t("sortChangeDesc"), run: toggleSort }
        ];
        if (S.page === "watch") {
          items.push({ label: t("sortName"), run: function () { S.watch.sort = "name"; dropStaleIntent("watch"); render(); void fetchSection("watch", sectionParams("watch")); } });
          items.push({ label: t("sortManual"), run: function () { S.watch.sort = "manual"; dropStaleIntent("watch"); render(); void fetchSection("watch", sectionParams("watch")); } });
          items.push({ label: t(S.watch.manage ? "manageDone" : "manage"), run: function () { S.watch.manage = !S.watch.manage; S.watch.selected = {}; render(); } });
          items.push({ label: t("importJson"), run: openImportDialog });
          items.push({ label: t("exportJson"), run: exportWatch });
        }
        items.push({ label: t("manageSources"), run: function () { gotoSecondary("settings"); } });   /* settings 是次级页：不在 PAGES，gotoPage 会静默 return（v800 真机反馈修复） */
        openMenu(anchor, items);
      }

