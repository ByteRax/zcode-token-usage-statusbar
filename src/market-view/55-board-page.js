      /* ---------- 板块页（sectors 一级页 + sectorDetail 下钻；契约增补 §3/LK-07，A7 挂载） ----------
         行业列表（名称/涨跌幅/排序 default|change_desc/本地搜索过滤）＋我的关注芯片行
         （关注 = instrument.custom.add 落表 + watch.add 加自选，走现有自选机制——目录外资产
         先落自定义表再加自选，与搜索候选同一链路）＋成分下钻（板块行情头＋成分分页表，
         行点击走现有 detail 通道，快捷动作：加自选/预警——预警仅 quotable 行，不放假按钮）。
         数据事实全部来自挂载：sectors/sectorDetail 分节（A7 形状）＋动作回执；视图不重算。
         三态照 dc 页：加载 / 失败（词典文案）/ 源未启用（unavailable·no-source → 整页禁用态＋
         人话原因＋去设置；结构级真禁用——没有行、没有可点的假按钮，键盘可达）。 */
      S.board = { id: null, sort: "default", keyword: "", offset: 0, limit: 20 };
      // 排序枚举与挂载入参白名单一致（SECTORS_SORTS：default/change_desc；flow_desc 无在册流源不接）
      var BOARD_SORTS = ["default", "change_desc"];
      function boardIdOf(row) {
        if (!row) return null;
        if (typeof row.candidateId === "string" && row.candidateId) return row.candidateId;
        return row.sectorId ? "sector:SINA:" + row.sectorId : null;
      }
      function boardItems() {
        var d = S.snaps.sectors && S.snaps.sectors.data;
        return d && Array.isArray(d.items) ? d.items : null;
      }
      function boardRowById(id) {
        var items = boardItems();
        if (items) for (var i = 0; i < items.length; i++) if (boardIdOf(items[i]) === id) return items[i];
        return null;
      }
      // 已关注板块：来自 watch 分节（自选里 sector: 前缀的资产）——与组芯片同一份数据，不另造真相
      function boardWatchedIds() {
        var items = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : null;
        var out = {};
        (items || []).forEach(function (r) {
          if (r && typeof r.instrumentId === "string" && r.instrumentId.indexOf("sector:") === 0) out[r.instrumentId] = true;
        });
        return out;
      }
      function boardsRefetch() {
        dropStaleIntent("sectors");   // 换意图：旧意图的帧撤下（R05）
        render();
        void fetchSection("sectors", sectionParams("sectors"));
        sendVisibility();
      }
      function openBoardDetail(id) {
        if (!id || S.board.id === id) { patchOrRender(true); return; }
        S.board.id = id;
        S.board.offset = 0;
        S.snaps.sectorDetail = null;   // 旧板块详情立即失效（R01）
        render();
        void fetchSection("sectorDetail", sectionParams("sectorDetail"));
        sendVisibility();
      }
      function closeBoardDetail() {
        S.board.id = null;
        S.board.offset = 0;
        S.snaps.sectorDetail = null;
        render();
        sendVisibility();
      }
      // 关注开关（走现有自选机制）：目录内直接 watch.add；目录外（unsupported/not-in-catalog）按搜索候选
      // 同一链路先 instrument.custom.add 落自定义表再 watch.add。回执驱动：成功才翻状态（watch 分节回读）。
      function boardWatchAdd(id, name, syms) {
        if (!id) return;
        void doAction({ action: "watch.add", instrumentId: id }).then(function (res) {
          if (res && res.ok) return;
          var err = res && res.error;
          if (!(err && err.code === "unsupported" && err.detail === "not-in-catalog")) return;   // 其余错误 doAction 已提示
          if (!isPlainObj(syms) || !Object.keys(syms).length) return;   // 无 providerSymbols 落不了表：不加（不造候选）
          void doAction({ action: "instrument.custom.add", id: id, name: name || id, providerSymbols: syms })
            .then(function (res2) { if (res2 && res2.ok) void doAction({ action: "watch.add", instrumentId: id }); });
        });
      }
      function boardWatchToggle(row) {
        boardWatchAdd(boardIdOf(row), nameOf(row && row.name, S.locale) || (row && row.sectorId), row && row.providerSymbols);
      }
      function boardUnwatch(id) {
        void doAction({ action: "watch.remove", instrumentId: id });
      }

      /* ---------- 一级页：行业列表 ---------- */
      function renderBoards(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.board.id) { page.appendChild(buildBoardDetail()); content.appendChild(page); return; }
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("boardTitle")));
        var count = el("span", "small muted", "");
        count.setAttribute("data-board-count", "");
        head.appendChild(count);
        page.appendChild(head);
        var tools = el("div", "topline");
        // 搜索（本地过滤列表）：sectors 分节一次交全量（≤100 行），过滤在视图内存里做，不发请求
        var qIn = el("input");
        qIn.setAttribute("type", "search");
        qIn.setAttribute("placeholder", t("boardSearchPh"));
        qIn.setAttribute("aria-label", t("boardSearchPh"));
        qIn.value = S.board.keyword;
        pkey(qIn, "board-search");
        qIn.addEventListener("keydown", function (ev) {
          if (ev && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
            S.board.keyword = String(qIn.value || "").trim().slice(0, 64);
            patchOrRender(true);   // 本地过滤：只重渲，不重拉
          }
        });
        tools.appendChild(qIn);
        // 排序（契约增补 §3 枚举 default/change_desc）：换 sort 即新意图，走分节入参重拉
        var sortSel = el("select");
        sortSel.setAttribute("aria-label", t("boardSortLabel"));
        pkey(sortSel, "board-sort");
        BOARD_SORTS.forEach(function (k) {
          var o = el("option", null, t("sortBoard_" + k));
          o.value = k;
          if (S.board.sort === k) o.selected = true;
          sortSel.appendChild(o);
        });
        sortSel.addEventListener("change", function () {
          S.board.sort = BOARD_SORTS.indexOf(sortSel.value) >= 0 ? sortSel.value : "default";
          boardsRefetch();
        });
        tools.appendChild(sortSel);
        page.appendChild(tools);
        var snap = S.snaps.sectors;
        if (!snap) { page.appendChild(el("div", "empty", t("loading"))); content.appendChild(page); return; }
        if (snap.ok === false && !snap.data) {
          page.appendChild(boardDisabledNote(snap.error, "sectors"));
          content.appendChild(page);
          return;
        }
        page.appendChild(buildBoardWatchChips());
        var all = boardItems() || [];
        var kw = S.board.keyword.toLowerCase();
        var rows = kw ? all.filter(function (r) {
          return [r && nameOf(r.name, S.locale), r && r.sectorId, r && r.candidateId].join(" ").toLowerCase().indexOf(kw) >= 0;
        }) : all;
        if (count) count.textContent = all.length + " " + tn("itemOne", "itemsUnit", all.length);
        if (!all.length) { page.appendChild(el("div", "empty", t("boardEmpty"))); appendBoardSrcLine(page, snap); content.appendChild(page); return; }
        if (!rows.length) { page.appendChild(el("div", "empty", t("boardFilterNone"))); content.appendChild(page); return; }
        var list = el("div", "rows");
        list.setAttribute("data-board-rows", "");
        list.setAttribute("aria-label", t("boardTitle"));
        list.addEventListener("keydown", boardListKey);
        rows.forEach(function (r) { list.appendChild(buildBoardRow(r)); });
        page.appendChild(list);
        appendBoardSrcLine(page, snap);
        // 关注清单懒拉（芯片行来自 watch 分节；帧到后 patchOrRender 整页重渲补上）
        if (!S.snaps.watch && !S._boardWatchAsked) {
          S._boardWatchAsked = true;
          void fetchSection("watch", sectionParams("watch"));
        }
        content.appendChild(page);
      }
      // 源未启用（unavailable/unsupported·no-source）→ 整页禁用态：人话原因＋去设置（键盘可达，
      // 结构级真禁用——不出行、不出假按钮）；其余错误照词典（dc 页三态同款）。
      function boardDisabledNote(err, tag) {
        var code = err && err.code;
        var box = el("div", "empty");
        if (code === "unavailable" || code === "unsupported") {
          box.setAttribute("data-board-off", tag || "");   // 结构级禁用态标记（测试与读屏定位用；网络失败不带）
          box.appendChild(el("div", "warn", t("boardNoSrc")));
          var go = el("button", "outline", t("boardGoSettings"));
          go.setAttribute("type", "button");
          pkey(go, "board-go-settings");
          go.style.marginTop = "10px";
          go.addEventListener("click", function () { gotoSecondary("settings"); });
          box.appendChild(go);
        } else {
          box.appendChild(el("div", null, fundSectionErr(err)));
        }
        return box;
      }
      function buildBoardWatchChips() {
        var chips = el("div", "chips");
        chips.setAttribute("data-board-chips", "");
        chips.setAttribute("aria-label", t("boardWatched"));
        var ids = boardWatchedIds();
        var items = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : [];
        var watched = items.filter(function (r) { return r && ids[r.instrumentId]; });
        if (!watched.length) {
          chips.appendChild(el("span", "tiny muted", t("boardWatchEmpty")));
          return chips;
        }
        watched.forEach(function (r) {
          var b = el("button", S.board.id === r.instrumentId ? "sel" : "", rowLabel(r));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "bchip:" + r.instrumentId);
          b.addEventListener("click", function () { openBoardDetail(r.instrumentId); });
          chips.appendChild(b);
        });
        return chips;
      }
      // 行结构照 38-locate：容器行内主键（进详情）＋关注键并列——button 不嵌 button（合法 DOM）。
      // 关注态真相在 watch 分节（自选里 sector: 前缀资产）；watch 分节未到时缺省「加关注」，回执驱动翻面。
      function buildBoardRow(row) {
        var id = boardIdOf(row);
        var line = el("div", "asset-row");
        var b = el("button", "grow");
        b.setAttribute("type", "button");
        if (id) { b.setAttribute("data-board-select", id); b.setAttribute("data-pkey", "brow:" + id); }
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", nameOf(row.name, S.locale) || row.sectorId || id || "—"));
        nameBox.appendChild(el("div", "symbol", row.sectorId || ""));
        b.appendChild(nameBox);
        b.appendChild(el("span", "right"));
        var pct = el("span", "right");
        pct.appendChild(el("div", "move num" + dirOf(row.changePercent), fmtPct(row.changePercent)));
        b.appendChild(pct);
        b.addEventListener("click", function () { openBoardDetail(id); });
        line.appendChild(b);
        var watched = !!boardWatchedIds()[id];
        var star = iconBtn("star", watched ? t("boardUnwatch") : t("boardWatch"), "board-watch:" + id, "board-watch:" + id);
        if (watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          if (watched) boardUnwatch(id); else boardWatchToggle(row);
        });
        line.appendChild(star);
        return line;
      }
      // 列表键盘：上下移动焦点并滚进可视区（funds 列表同款）
      function boardListKey(ev) {
        var k = ev && ev.key;
        if (k !== "ArrowDown" && k !== "ArrowUp") return;
        var list = $("mktContent").querySelector("[data-board-rows]");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-board-select]"));
        if (!cells.length) return;
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
      }
      // 来源行：数据源署名＋取回时刻（六元信封，不借行上的）
      function appendBoardSrcLine(page, snap) {
        var line = el("div", "small muted flex wrap src-line");
        var pid = isPlainObj(snap.source) && snap.source.providerId ? snap.source.providerId : null;
        if (pid) line.appendChild(el("span", null, t("srcTime") + " " + sourceName(pid)));
        line.appendChild(el("span", "mono", fmtTimeSec(isPlainObj(snap.timing) && finite(snap.timing.fetchedAt) ? snap.timing.fetchedAt : null)));
        if (line.children.length) page.appendChild(line);
      }

      /* ---------- 下钻：板块详情（行情头＋成分分页表） ---------- */
      function buildBoardDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-boarddetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var id = S.board.id;
        var snap = S.snaps.sectorDetail;
        var row = boardRowById(id);
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "board-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeBoardDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", (row && nameOf(row.name, S.locale)) || (isPlainObj(snap && snap.data) && isPlainObj(snap.data.instrument) && snap.data.instrument.sectorId) || id || ""));
        top.appendChild(el("div", "grow"));
        wrap.appendChild(top);
        if (!snap) { wrap.appendChild(el("div", "empty", t("loading"))); return wrap; }
        if (snap.ok === false && !snap.data) {
          wrap.appendChild(boardDisabledNote(snap.error, "sectorDetail"));
          return wrap;
        }
        var d = snap.data || {};
        // 行情头：涨跌幅来自板块行（sectors 分节行真值；quote 块挂载恒 null——不造板块指数行情）
        var head = el("div", "flex wrap");
        head.appendChild(el("span", "price num" + dirOf(row ? row.changePercent : null), fmtPct(row ? row.changePercent : null)));
        var m = isPlainObj(d.members) ? d.members : null;
        var page0 = m && Array.isArray(m.page) ? m.page : [];
        var lead = null;
        for (var i = 0; i < page0.length; i++) { if (page0[i] && finite(page0[i].changePercent)) { lead = page0[i]; break; } }
        if (lead) {
          head.appendChild(el("span", "small muted", t("boardLeader") + " " + (lead.name || lead.symbol || "—") + " "));
          head.appendChild(el("span", "num" + dirOf(lead.changePercent), fmtPct(lead.changePercent)));
        }
        wrap.appendChild(head);
        if (m && m.error && !Array.isArray(m.page)) {
          wrap.appendChild(el("div", "empty", errText(m.error)));   // 成分块级错误如实上屏
          return wrap;
        }
        wrap.appendChild(buildBoardMembers(d));
        return wrap;
      }
      // 成分表：列＝名称/代码/现价/涨跌幅/换手/权重（权重挂载恒 null → 「—」，不造权重）。
      // 行点击→个股详情（现有 detail 通道；symbol 直接进目录解析，目录外由 detail 分节如实报未知）；
      // 行内快捷动作：加自选（链路同 boardWatchToggle）＋预警（仅 quotable 行，成分行不带 quotable 就不出）。
      function buildBoardMembers(d) {
        var body = el("div");
        body.appendChild(el("h3", null, t("boardMembers")));
        var m = isPlainObj(d.members) ? d.members : null;
        var rows = m && Array.isArray(m.page) ? m.page : null;
        if (!rows || !rows.length) { body.appendChild(el("div", "empty", t("boardMembersEmpty"))); return body; }
        if (m && finite(m.asOf)) body.appendChild(el("div", "tiny muted", tf("boardAsOf", m.asOf)));
        var tbl = el("table", "curve-points");
        tbl.setAttribute("data-board-members", "");
        var tr = el("tr");
        [t("boardColName"), t("boardColCode"), t("boardColPrice"), t("boardColChange"), t("boardColTurnover"), t("boardColWeight"), ""].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r, i) {
          var sym = r && typeof r.symbol === "string" ? r.symbol : "";
          var row = el("tr");
          row.setAttribute("data-board-member", sym);
          row.setAttribute("tabindex", "0");
          row.setAttribute("aria-label", t("boardOpenDetail") + " " + ((r && r.name) || sym));
          row.addEventListener("click", function () { openMemberDetail(sym); });
          row.addEventListener("keydown", function (ev) {
            if (ev && (ev.key === "Enter" || ev.key === " ") && !ev.isComposing) {
              if (ev.preventDefault) ev.preventDefault();
              openMemberDetail(sym);
            }
          });
          row.appendChild(el("td", null, (r && r.name) || "—"));
          row.appendChild(el("td", "mono", (r && r.code) || sym || "—"));
          row.appendChild(el("td", "num", r && finite(r.trade) ? fmtNum(r.trade, 2) : "—"));
          row.appendChild(el("td", "num" + dirOf(r && r.changePercent), fmtPct(r ? r.changePercent : null)));
          row.appendChild(el("td", "num", r && finite(r.turnoverRatio) ? fmtNum(r.turnoverRatio, 2) + "%" : "—"));   // 换手无方向：不带正负号
          var w = r ? r.weight : null;
          row.appendChild(el("td", "num", w == null ? "—" : String(w)));   // 权重恒 null：如实「—」
          var act = el("td");
          var mid = "equity:CN:" + sym;
          var addB = iconBtn("star", t("boardAddWatchRow"), "member-watch:" + sym, "member-watch:" + sym);
          addB.addEventListener("click", function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            boardWatchAdd(mid, r && r.name, { "sina-boards": sym });
          });
          act.appendChild(addB);
          if (r && r.quotable === true) {   // 预警仅 quotable 行（成分行缺 quotable 就不出——不放假按钮）
            var bell = iconBtn("bell", t("boardAlertRow"), "member-alert:" + sym, "member-alert:" + sym);
            bell.addEventListener("click", function (ev) {
              if (ev && ev.stopPropagation) ev.stopPropagation();
              openAlertDialog(mid);
            });
            act.appendChild(bell);
          }
          row.appendChild(act);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        body.appendChild(boardMembersPager(m));
        return body;
      }
      // 成分行点击 → 个股详情：与 38-locate 的 locateJump 同序（gotoPage 换页 → selectInstrument 换资产），
      // 走现有工作区详情通道；S.detail 已开着时 gotoPage 的 refreshVisible 会先续报旧资产一次——locate 同款既有行为
      function openMemberDetail(sym) {
        if (!sym) return;
        gotoPage("market");
        selectInstrument("equity:CN:" + sym);
      }
      // 成分分页：上游无 total（如实）——上一页看 offset，下一页看 hasMore；到头禁用并说明
      function boardMembersPager(m) {
        var off = m && finite(m.offset) ? m.offset : S.board.offset;
        var lim = m && finite(m.limit) ? m.limit : S.board.limit;
        var bar = el("div", "topline");
        bar.appendChild(el("span", "small muted num", tf("boardLoadedRows", (Array.isArray(m && m.page) ? m.page.length : 0) + off)));
        var prev = el("button", "outline", t("dcPrev"));
        prev.setAttribute("type", "button");
        pkey(prev, "board-prev");
        if (off > 0) prev.addEventListener("click", function () { S.board.offset = Math.max(0, off - lim); boardMembersRefetch(); });
        else disableWithReason(prev, t("dcFirstPage"), "board-page-first");
        bar.appendChild(prev);
        var next = el("button", "outline", t("dcNext"));
        next.setAttribute("type", "button");
        pkey(next, "board-next");
        if (m && m.hasMore === true) next.addEventListener("click", function () { S.board.offset = off + lim; boardMembersRefetch(); });
        else disableWithReason(next, t("dcLastPage"), "board-page-last");
        bar.appendChild(next);
        return bar;
      }
      function boardMembersRefetch() {
        dropStaleIntent("sectorDetail");
        render();
        void fetchSection("sectorDetail", sectionParams("sectorDetail"));
        sendVisibility();
      }
