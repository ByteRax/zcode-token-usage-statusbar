      /* ---------- 基金页（funds 一级页 + fundDetail 详情视图；契约增补 §3/LK-07） ----------
         行＝watch 行形状 + fund 块：navDate/navPublishedAt 双时间、unitNav/accumulatedNav、
         货基 per10k/sevenDay 专用显示（不冒充价格涨跌）、estimateAvailable:false 人话「估值未开放」。
         正式 NAV 与估值永不同框替代；隐私开时金额字段全 null+masked（占位，绝不显示金额）。 */
      S.funds = { group: "all", keyword: "", sort: "manual", offset: 0, limit: 50 };
      // navRange：净值走势窗（fundDetail 入参 range，缺省 3m；queryKey 含 range）；histOpen：历史表折叠态
      S.fund = { id: null, tab: "overview", navRange: "3m", histOpen: true };
      // sort 枚举与挂载入参白名单一致（契约增补 §3）；金额类两项依赖账本金额，缺席/隐私开时禁用并说明
      var FUNDS_SORTS = ["manual", "nav_date", "estimate_change_desc", "estimate_change_asc", "amount_desc", "profit_desc", "name"];
      var FUNDS_AMOUNT_SORTS = { amount_desc: true, profit_desc: true };
      function privacyOn() {
        var sc = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.config;
        return !!(sc && sc.market_privacy_mode === true);
      }
      // 账本金额是否可用：看行上的真值（fundAmounts 非 masked 或 pnl 在场），不靠配置推断
      function fundsHasAmounts() {
        var items = S.snaps.funds && S.snaps.funds.ok !== false && S.snaps.funds.data && Array.isArray(S.snaps.funds.data.items)
          ? S.snaps.funds.data.items : null;
        if (!items) return false;
        return items.some(function (r) {
          return r && ((r.fundAmounts && r.fundAmounts.masked !== true) || isPlainObj(r.pnl));
        });
      }
      // 旧挂载收新分节 → invalid-input/detail:section：按兼容口径给人话（契约增补 §9），其余错误照词典
      function fundSectionErr(err) {
        var code = err && err.code;
        if ((code === "invalid-input" || code === "invalid_input") && String((err && err.detail) || "") === "section") return t("fdNeedUpdate");
        return errText(err);
      }
      function fundsRefetch() {
        S.funds.offset = 0;
        dropStaleIntent("funds");   // 换意图：旧意图的帧撤下，不拿旧行充数（R05）
        render();
        void fetchSection("funds", sectionParams("funds"));
        sendVisibility();
      }
      function renderFunds(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.fund.id) {   // 详情视图：行点击进入，替换列表（返回键回列表）
          page.appendChild(buildFundDetail());
          content.appendChild(page);
          return;
        }
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("fundsTitle")));
        var count = el("span", "small muted", "");
        count.setAttribute("data-funds-count", "");
        head.appendChild(count);
        page.appendChild(head);
        var tools = el("div", "topline");
        // 搜索（代码/名称）：回车检索；组合输入中的回车是上屏不是检索（底契约 §7.22）
        var qIn = el("input");
        qIn.setAttribute("type", "search");
        qIn.setAttribute("placeholder", t("fundSearchPh"));
        qIn.setAttribute("aria-label", t("fundSearchPh"));
        qIn.value = S.funds.keyword;
        pkey(qIn, "funds-search");
        qIn.addEventListener("keydown", function (ev) {
          if (ev && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
            S.funds.keyword = String(qIn.value || "").trim().slice(0, 64);   // 入参白名单 keyword ≤64
            fundsRefetch();
          }
        });
        tools.appendChild(qIn);
        // 排序（契约增补 §3 枚举）：金额类在隐私开启或账本缺席时禁用并带原因（title + #mktNotes 读屏锚点）
        var sortSel = el("select");
        sortSel.setAttribute("aria-label", t("fundSortLabel"));
        pkey(sortSel, "funds-sort");
        var privacy = privacyOn();
        var hasAmt = fundsHasAmounts();
        FUNDS_SORTS.forEach(function (k) {
          var o = el("option", null, t("sortFund_" + k));
          o.value = k;
          if (S.funds.sort === k) o.selected = true;
          if (FUNDS_AMOUNT_SORTS[k]) {
            var why = privacy ? t("fundSortOffPrivacy") : (hasAmt ? "" : t("fundSortOffNA"));
            if (why) disableWithReason(o, why, "funds-sort-off:" + k);
          }
          sortSel.appendChild(o);
        });
        sortSel.addEventListener("change", function () {
          S.funds.sort = FUNDS_SORTS.indexOf(sortSel.value) >= 0 ? sortSel.value : "manual";
          fundsRefetch();
        });
        tools.appendChild(sortSel);
        page.appendChild(tools);
        page.appendChild(buildFundChips());
        // 表头 + 行区（keyed patch 目标：行按 instrumentId 复用节点，只改文本/类名——R10）
        var thead = el("div", "table-head");
        thead.appendChild(el("span", null, t("fColAsset")));
        thead.appendChild(el("span", "right", t("fColNav")));
        thead.appendChild(el("span", "right", t("fColEst")));
        page.appendChild(thead);
        var snap = S.snaps.funds;
        var rows = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (rows) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        var list = el("div", "rows");
        list.setAttribute("role", "listbox");
        list.setAttribute("aria-label", t("fundsTitle"));
        list.setAttribute("data-funds-rows", "");
        list.addEventListener("keydown", fundsListKey);
        if (!rows) list.appendChild(fundsStateNote(snap));
        else {
          fundsKeyedList(list, rows);
          if (!rows.length) list.appendChild(fundsStateNote(snap));
        }
        page.appendChild(list);
        content.appendChild(page);
        // 组清单懒拉（组芯片来自 watch 分节，与自选分组同一份；帧到后 patchFunds 原地重建芯片行，不动输入）
        if (!S.snaps.watch && !S._fundsGroupsAsked) {
          S._fundsGroupsAsked = true;
          void fetchSection("watch", sectionParams("watch"));
        }
      }
      // 分节级空态/错误态说明（keyed patch 不清解释性内容，行出现时由 fundsKeyedList 摘掉）
      function fundsStateNote(snap) {
        var n = el("div", "empty");
        n.setAttribute("data-funds-empty", "");
        if (!snap) n.textContent = t("loading");
        else if (snap.ok === false && !snap.data) n.textContent = fundSectionErr(snap.error);
        else n.textContent = t("fundEmpty");   // 「没有基金」只在列表回来了且确实为空时说（与自选同口径）
        return n;
      }
      function buildFundChips() {
        var chips = el("div", "chips");
        chips.setAttribute("data-funds-chips", "");
        watchGroups().forEach(function (g) {
          var label = g.id === "all" ? t("groupAll") : (g.name != null ? nameOf(g.name, S.locale) : g.id);
          var b = el("button", S.funds.group === g.id ? "sel" : "", label);
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "fchip:" + g.id);
          if (finite(g.count)) b.setAttribute("aria-label", label + " · " + g.count);
          b.addEventListener("click", function () {
            if (S.funds.group === g.id) return;
            S.funds.group = g.id;
            fundsRefetch();
          });
          chips.appendChild(b);
        });
        return chips;
      }
      function fundsKeyedList(list, rows) {
        Array.prototype.slice.call(list.children).forEach(function (k) {
          /* A6b-O2 真机缺陷修复：setAttribute(x,"") 取回是空串（falsy），原条件恒假＝摘空态的分支
           * 从未生效——真机上「还没有基金」残留在新行下方。改按 null 判定。 */
          if (k.getAttribute && k.getAttribute("data-funds-empty") != null) list.removeChild(k);   // 有行就摘掉空态说明
        });
        var kids = Array.prototype.slice.call(list.children);
        var existing = {};
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && existing[id] === undefined) existing[id] = k;
        });
        var keep = {};
        rows.forEach(function (row, i) {
          var node = existing[row.instrumentId];
          if (!node) node = buildFundRow(row);
          else updateFundRow(node, row);
          keep[row.instrumentId] = true;
          var ref = list.children[i] || null;
          if (ref !== node) list.insertBefore(node, ref);
        });
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && !keep[id]) list.removeChild(k);
        });
      }
      function buildFundRow(row) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-instrument-id", row.instrumentId);
        b.setAttribute("data-asset-select", row.instrumentId);
        b.setAttribute("data-pkey", "frow:" + row.instrumentId);
        b.addEventListener("click", function () { openFundDetail(row.instrumentId); });
        updateFundRow(b, row);
        return b;
      }
      function fundPublishedAt(v) {
        if (finite(v)) return fmtDate(v) + " " + fmtTime(v);
        return String(v == null ? "" : v);
      }
      // 行内容（updateFundRow 全量重画行内文本；节点与焦点由 keyed patch 保住——R10）
      function updateFundRow(node, row) {
        node.classList.toggle("selected", S.fund.id === row.instrumentId);
        node.setAttribute("aria-pressed", S.fund.id === row.instrumentId ? "true" : "false");
        clear(node);
        var f = isPlainObj(row.fund) ? row.fund : {};
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", rowLabel(row)));
        var sym = el("div", "symbol", row.symbol || row.instrumentId);
        if (row.quality && row.quality.freshness === "stale") sym.textContent += " · " + t("cached");
        nameBox.appendChild(sym);
        node.appendChild(nameBox);
        // 净值列：普通基金＝单位净值＋净值日期（QDII 追加披露时刻）；货基＝万份收益＋七日年化（无单位净值，如实说明）
        var navBox = el("span", "right");
        if (finite(f.unitNav)) {
          navBox.appendChild(el("div", "quote num", fmtNum(f.unitNav, 4)));
          var navSub = el("div", "tiny num muted", tf("fundNavAt", f.navDate || "—"));
          if (f.navPublishedAt) navSub.textContent += " · " + tf("fundPubAt", fundPublishedAt(f.navPublishedAt));
          navBox.appendChild(navSub);
        } else if (finite(f.per10kYield) || finite(f.sevenDayAnnualized)) {
          navBox.appendChild(el("div", "quote num", finite(f.per10kYield) ? fmtNum(f.per10kYield, 4) : "—"));
          navBox.appendChild(el("div", "tiny num muted", t("fund7d") + " " + fmtPct(f.sevenDayAnnualized)));
          navBox.title = t("fundMMFNote");
        } else {
          navBox.appendChild(el("div", "quote num", "—"));
          navBox.appendChild(el("div", "tiny muted", tf("fundNavAt", f.navDate || "—")));
        }
        node.appendChild(navBox);
        // 估值列：estimateAvailable:false → 「估值未开放」（本期估值源缺席是常态；有在册批量估值源才出数值）。
        // 正向块（契约增补 §3，estimate != null）：估值涨跌＋估计净值＋估值时刻/来源小字——与 NAV 列并列独立，永不同框替代
        var estBox = el("span", "right");
        var est = f.estimate;
        if (isPlainObj(est) && f.estimateAvailable !== false) {
          estBox.appendChild(el("div", "move num" + dirOf(est.changePercent), fmtPct(est.changePercent)));
          if (finite(est.estimatedNav)) estBox.appendChild(el("div", "tiny num muted", fmtNum(est.estimatedNav, 4)));
          var estMeta = [];
          if (est.estimateTime) estMeta.push(tf("fundEstAt", fundPublishedAt(est.estimateTime)));
          if (est.source && est.source.providerId) estMeta.push(sourceName(est.source.providerId));
          if (estMeta.length) estBox.appendChild(el("div", "tiny muted", estMeta.join(" · ")));
        } else {
          estBox.appendChild(el("div", "move muted", t("fundEstClosed")));
        }
        // 金额行（今日盈亏）：隐私开或行级 masked → 「已遮蔽」占位；账本缺席 → 不显示（不冒充 0）
        var masked = privacyOn() || !!(row.fundAmounts && row.fundAmounts.masked === true);
        var pnl = isPlainObj(row.pnl) ? row.pnl : null;
        if (masked) estBox.appendChild(el("div", "tiny muted", t("fundMasked")));
        else if (pnl && finite(pnl.todayProfit)) {
          estBox.appendChild(el("div", "tiny num" + dirOf(pnl.todayProfit), tf("fundToday", fmtNum(pnl.todayProfit, 2))));
        }
        node.appendChild(estBox);
      }
      // 键盘：上下移动焦点并滚进可视区；行是原生按钮，Enter/空格触发 click 进详情（PRODUCT §A）
      function fundsListKey(ev) {
        var k = ev && ev.key;
        if (k !== "ArrowDown" && k !== "ArrowUp") return;
        var list = $("mktContent").querySelector("[data-funds-rows]");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-asset-select]"));
        if (!cells.length) return;
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
      }
      function patchFunds() {
        var content = $("mktContent");
        var ui = grabUI();
        if (S.fund.id) {   // 详情视图开着：详情块整体重建（无输入控件），列表原样不动
          var pageEl = content.querySelector(".page");
          var old = pageEl && pageEl.querySelector("[data-funddetail]");
          if (old) old.parentNode.replaceChild(buildFundDetail(), old);
          restoreUI(ui);
          return;
        }
        var chips = content.querySelector("[data-funds-chips]");
        if (chips) chips.parentNode.replaceChild(buildFundChips(), chips);   // 组清单晚到：芯片行原地重建
        var snap = S.snaps.funds;
        var rows = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        var list = content.querySelector("[data-funds-rows]");
        if (!list) { render(); return; }
        if (rows) {
          fundsKeyedList(list, rows);
          if (!rows.length) list.appendChild(fundsStateNote(snap));   // 空列表的说明在 patch 路径同样在场
          var count = content.querySelector("[data-funds-count]");
          if (count) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        } else {
          render();   // 错误帧 / 意图撤帧：整页重渲出空态或错误文案
        }
        restoreUI(ui);
      }

      /* ---------- fundDetail 详情视图（tab：overview/holdings/profile；queryKey 含 tab） ---------- */
      function openFundDetail(id) {
        if (!id || S.fund.id === id) { patchOrRender(true); return; }
        S.fund.id = id;
        S.fund.tab = "overview";
        S.snaps.fundDetail = null;   // 旧资产详情立即失效（R01）
        render();
        void fetchSection("fundDetail", sectionParams("fundDetail"));
        sendVisibility();
      }
      function closeFundDetail() {
        S.fund.id = null;
        S.snaps.fundDetail = null;
        render();
        sendVisibility();
      }
      function fundRowById(id) {
        var items = S.snaps.funds && S.snaps.funds.data && Array.isArray(S.snaps.funds.data.items) ? S.snaps.funds.data.items : null;
        if (items) {
          for (var i = 0; i < items.length; i++) if (items[i].instrumentId === id) return items[i];
        }
        return null;
      }
      function buildFundDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-funddetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var snap = S.snaps.fundDetail;
        var data = snap && snap.data;
        var inst = data && isPlainObj(data.instrument) ? data.instrument : {};
        var frow = fundRowById(S.fund.id) || {};
        // 顶行（加载/错误态也在）：返回 + 名称/代码 + 收藏；预警入口只对有场内报价 facet 的份额出现
        //（纯场外不出现，也不放假按钮——契约增补 §4）
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "fund-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeFundDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", nameOf(inst.name, S.locale) || rowLabel(frow)));
        top.appendChild(el("span", "muted small mono", inst.symbol || frow.symbol || ""));
        top.appendChild(el("div", "grow"));
        var watched = frow.watched === true || (data && data.watched === true);
        wrap.appendChild(top);
        // tab 子导航（加载态也在场：回包未到也能换 tab；换 tab 先撤旧帧再拉——R05，queryKey 含 tab）
        var tabNav = el("div", "subnav");
        [["overview", t("sub_overview")], ["holdings", t("fdHoldTab")], ["profile", t("fdProfTab")]].forEach(function (pair) {
          var b = el("button", null, pair[1]);
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "ftab:" + pair[0]);
          if (S.fund.tab === pair[0]) b.classList.add("sub-active");
          b.addEventListener("click", function () { switchFundTab(pair[0]); });
          tabNav.appendChild(b);
        });
        wrap.appendChild(tabNav);
        // 净值走势的时间范围切换（tab=overview）：加载态也在场——换窗不必等回包（与 tab 导航同款 UX）
        if (S.fund.tab === "overview") wrap.appendChild(buildNavRangeBar());
        if (!data) {
          // R01/R05：换资产或换 tab 后旧帧已撤下 → 加载态；分节失败 → 错误文案
          wrap.appendChild(el("div", "empty", snap && snap.error ? fundSectionErr(snap.error) : t("loading")));
          return wrap;
        }
        var star = iconBtn("star", watched ? t("removeWatch") : t("addWatch"), "fund-watch");
        if (watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          void doAction({ action: watched ? "watch.remove" : "watch.add", instrumentId: inst.instrumentId });
        });
        top.appendChild(star);
        if (inst.quotable === true) {
          var bell = iconBtn("bell", t("createAlert"), "fund-alert");
          bell.addEventListener("click", function () { openAlertDialog(inst.instrumentId); });
          top.appendChild(bell);
        }
        // NAV 块（形状冻结）：普通基金 unitNav/accumulatedNav；货基只有 per10k/sevenDay——不显示伪造价格涨跌
        var nav = isPlainObj(data.nav) ? data.nav : {};
        var hasUnit = finite(nav.unitNav);
        var priceRow = el("div", "flex wrap");
        priceRow.appendChild(hasUnit ? el("span", "price num", fmtNum(nav.unitNav, 4))
          : el("span", "price num", finite(nav.per10kYield) ? fmtNum(nav.per10kYield, 4) : "—"));
        priceRow.appendChild(el("span", "muted small", hasUnit ? t("fundNavUnit") : (finite(nav.per10kYield) ? t("fundPer10k") : "")));
        if (finite(nav.accumulatedNav)) priceRow.appendChild(el("span", "muted small", t("fundNavAcc") + " " + fmtNum(nav.accumulatedNav, 4)));
        if (finite(nav.sevenDayAnnualized)) priceRow.appendChild(el("span", "muted small num", t("fund7d") + " " + fmtPct(nav.sevenDayAnnualized)));
        wrap.appendChild(priceRow);
        if (!hasUnit && (finite(nav.per10kYield) || finite(nav.sevenDayAnnualized))) {
          wrap.appendChild(el("div", "tiny muted", t("fundMMFNote")));
        }
        // 双时间：净值日期 + 披露时刻（QDII 披露晚于净值日——两个都如实给）
        var timeRow = el("div", "flex wrap");
        timeRow.appendChild(el("span", "small muted", tf("fundNavAt", nav.navDate || "—")));
        if (nav.navPublishedAt) timeRow.appendChild(el("span", "small muted", tf("fundPubAt", fundPublishedAt(nav.navPublishedAt))));
        if (nav.currency) timeRow.appendChild(el("span", "small muted", nav.currency));
        wrap.appendChild(timeRow);
        // NAV 块自己的来源/时间/质量（六元信封逐块独立，不借别块的）
        var navLine = el("div", "small muted flex wrap src-line");
        navLine.appendChild(el("span", null, t("srcTime") + " " + (isPlainObj(nav.source) && nav.source.providerId ? sourceName(nav.source.providerId) : "—")));
        navLine.appendChild(el("span", "mono", fmtTimeSec(isPlainObj(nav.timing) && finite(nav.timing.fetchedAt) ? nav.timing.fetchedAt : null)));
        var nq = isPlainObj(nav.quality) ? nav.quality.freshness : null;
        if (nq && nq !== "live") {
          var frKey = "fr_" + nq;
          navLine.appendChild(el("span", nq === "stale" ? "warn" : "", t(frKey) !== frKey ? t(frKey) : String(nq)));
        }
        wrap.appendChild(navLine);
        // estimate 独立块：estimateAvailable:false 或缺席 → 人话；估值与正式净值永不同框替代（LK-06）。
        // 正向块（estimate != null）：估计净值/涨跌＋估值时刻＋基准净值日（双时间）＋来源小字，与上方 NAV 块并列
        var est = isPlainObj(data.estimate) ? data.estimate : null;
        var estRow = el("div", "flex wrap");
        if (est && est.estimateAvailable !== false && (finite(est.estimatedNav) || finite(est.changePercent))) {
          estRow.appendChild(el("span", "small muted", t("fColEst")));
          if (finite(est.estimatedNav)) estRow.appendChild(el("span", "num", fmtNum(est.estimatedNav, 4)));
          estRow.appendChild(el("span", "num" + dirOf(est.changePercent), fmtPct(est.changePercent)));
          if (est.estimateTime) estRow.appendChild(el("span", "small muted", tf("fundEstAt", fundPublishedAt(est.estimateTime))));
          if (est.baseNavDate) estRow.appendChild(el("span", "small muted", tf("fundEstBase", est.baseNavDate)));
          if (est.source && est.source.providerId) estRow.appendChild(el("span", "small muted", t("srcTime") + " " + sourceName(est.source.providerId)));
        } else {
          estRow.appendChild(el("span", "small muted", t("fColEst") + " · " + t("fundEstClosed")));
        }
        wrap.appendChild(estRow);
        // tab 子导航（换 tab 先撤旧帧再拉新 tab——queryKey 含 tab，R05）已在顶部渲染
        wrap.appendChild(buildFundTabBody(data));
        return wrap;
      }
      function switchFundTab(tab) {
        if (S.fund.tab === tab) return;
        S.fund.tab = tab;
        S.snaps.fundDetail = null;
        patchOrRender(true);
        void fetchSection("fundDetail", sectionParams("fundDetail"));
      }
      function buildFundTabBody(data) {
        var body = el("div");
        if (S.fund.tab === "holdings") return buildFundHoldings(data);
        if (S.fund.tab === "profile") return buildFundProfile(data);
        // 概览：净值走势（Canvas 线图，V4/LF-039 视图面）＋净值历史表（可折叠；观察日序列缺口如实——不插值、不补行）
        var hist = isPlainObj(data.history) ? data.history : null;
        var pts = hist && Array.isArray(hist.points) ? hist.points : null;
        body.appendChild(buildNavChart(hist));
        var head = el("div", "flex");
        head.appendChild(el("h3", null, t("fdHist")));
        var tg = el("button", "small", S.fund.histOpen ? t("fdHistHide") : t("fdHistShow"));
        tg.setAttribute("type", "button");
        pkey(tg, "fd-hist-toggle");
        tg.addEventListener("click", function () { S.fund.histOpen = !S.fund.histOpen; patchOrRender(true); });
        head.appendChild(tg);
        body.appendChild(head);
        if (S.fund.histOpen && pts && pts.length) body.appendChild(buildNavTable(pts));
        // 相关基金（同管理人或同类目，≤8；缺席不渲染）
        var rel = Array.isArray(data.related) ? data.related : [];
        if (rel.length) {
          body.appendChild(el("h3", null, t("sub_related")));
          var grid = el("div", "fact-grid");
          rel.slice(0, 8).forEach(function (r) {
            var b = el("button", "outline");
            b.setAttribute("type", "button");
            pkey(b, "frelated:" + r.instrumentId);
            b.appendChild(el("div", null, nameOf(r.name, S.locale)));
            b.appendChild(el("div", "tiny muted mono", r.symbol || ""));
            b.addEventListener("click", function () { openFundDetail(r.instrumentId); });
            grid.appendChild(b);
          });
          body.appendChild(grid);
        }
        return body;
      }
      // 历史表（行＝观察日序列原样；缺净值的观察日照实「—」）
      function buildNavTable(pts) {
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("curveDate"), t("fundNavUnit"), t("fundNavAcc")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        pts.forEach(function (p) {
          var row = el("tr");
          row.appendChild(el("td", null, (p && (p.date || p.navDate)) || "—"));
          row.appendChild(el("td", "num", finite(p && p.unitNav) ? fmtNum(p.unitNav, 4) : "—"));
          row.appendChild(el("td", "num", finite(p && p.accumulatedNav) ? fmtNum(p.accumulatedNav, 4) : "—"));
          tbl.appendChild(row);
        });
        return tbl;
      }
      /* ---------- 净值走势（V4，LF-039 视图面）：fundDetail.history 观察日序列 → Canvas 线图 ----------
         date→x、unitNav→y；缺口＝相邻观察日间隔异常处断线（不插值、不补点），图例如实计「缺口 N 处」；
         缺日期/缺单位净值的观察日不画（货基无单位净值 → 不出假线）。画布走 drawWhenLaidOut＋登记重绘闭包
         （[V4-RESIZE-REFIT]：同一布局档内盒子/像素比变了由 refitCanvases 按闭包重画）。 */
      var NAV_RANGES_VIEW = ["3m", "1y", "3y"];   // 视图提供的窗（挂载 FUND_NAV_RANGES 子集，缺省 3m）
      function switchNavRange(r) {
        if (NAV_RANGES_VIEW.indexOf(r) < 0 || S.fund.navRange === r) return;
        S.fund.navRange = r;
        S.snaps.fundDetail = null;   // 换窗＝新意图：旧 range 的帧撤下（R05，queryKey 含 range）
        patchOrRender(true);
        void fetchSection("fundDetail", sectionParams("fundDetail"));
      }
      function navPointsOf(hist) {
        var pts = hist && Array.isArray(hist.points) ? hist.points : [];
        var out = [];
        for (var i = 0; i < pts.length; i++) {
          var p = pts[i];
          var ts = p && typeof p.date === "string" ? Date.parse(p.date + "T00:00:00Z") : NaN;
          if (!finite(p && p.unitNav) || !finite(ts)) continue;   // 缺日期/缺净值：不画、不插值
          out.push({ t: ts, v: p.unitNav, date: p.date });
        }
        out.sort(function (a, b) { return a.t - b.t; });   // 图的时间轴恒向右（挂载本就升序；稳排不插值）
        return out;
      }
      // 常规间隔＝相邻观察日正间隔的中位数；> 3× 常规间隔（或倒序）即一处缺口（48 分片 splitSegments 的日期域同款；
      // 交易日历的周末≈1/3 天不越线，长假与披露缺口才断）
      function navSplitSegments(pts) {
        var d = [];
        for (var i = 1; i < pts.length; i++) { var dt = pts[i].t - pts[i - 1].t; if (dt > 0) d.push(dt); }
        d.sort(function (a, b) { return a - b; });
        var med = d.length ? d[d.length >> 1] : 0;
        var maxGap = med > 0 ? med * 3 : Infinity;
        var segs = [], cur = [];
        for (var j = 0; j < pts.length; j++) {
          if (cur.length) {
            var dt2 = pts[j].t - pts[j - 1].t;
            if (!(dt2 > 0) || dt2 > maxGap) { segs.push(cur); cur = []; }
          }
          cur.push(j);
        }
        if (cur.length) segs.push(cur);
        return segs;
      }
      function navRangeLabel(r) { var k = "fdRange" + String(r).toUpperCase(); return t(k) !== k ? t(k) : String(r); }
      // 时间范围切换条（3m/1y/3y → range 入参；queryKey 含 range，迟到回包不串帧）。详情加载态也在场：换窗不必等回包
      function buildNavRangeBar() {
        var head = el("div", "flex wrap");
        head.setAttribute("data-nav-rangebar", "");
        head.appendChild(el("h3", null, t("fdChart")));
        var rng = el("span", "flex view-ctl");
        rng.setAttribute("role", "group");
        rng.setAttribute("aria-label", t("fdChart"));
        NAV_RANGES_VIEW.forEach(function (r) {
          var b = el("button", "small" + (S.fund.navRange === r ? " sel" : ""), navRangeLabel(r));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "navrange:" + r);
          b.setAttribute("aria-pressed", S.fund.navRange === r ? "true" : "false");
          b.addEventListener("click", function () { switchNavRange(r); });
          rng.appendChild(b);
        });
        head.appendChild(rng);
        return head;
      }
      function buildNavChart(hist) {
        var box = el("div");
        var pts = navPointsOf(hist);
        if (pts.length < 2) {
          box.appendChild(el("div", "empty", hist && hist.error ? errText(hist.error) : t("fdHistEmpty")));
          return box;
        }
        var segs = navSplitSegments(pts);
        var gaps = segs.length - 1;
        var fromTo = tf("fdChartFromTo", pts[0].date, pts[pts.length - 1].date);
        var cv = el("canvas", "navchart");
        cv.setAttribute("data-nav-canvas", "");
        cv.setAttribute("role", "img");
        cv.setAttribute("aria-label", t("fdChart") + " " + fromTo + (gaps > 0 ? " · " + tf("fdChartGap", gaps) : ""));
        box.appendChild(cv);
        // 图例：起止日期＋缺口如实（有缺口才写，不冒充连续）
        var legend = el("div", "tiny muted flex wrap");
        legend.setAttribute("data-nav-legend", "");
        legend.appendChild(el("span", "mono", fromTo));
        if (gaps > 0) legend.appendChild(el("span", null, tf("fdChartGap", gaps)));
        box.appendChild(legend);
        drawWhenLaidOut(cv, function () { drawNavChart(cv, pts); });
        return box;
      }
      function drawNavChart(cv, pts) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx || pts.length < 2) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 52, padT = 8, padB = 18;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; });
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.08;
        lo -= pad; hi += pad;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * (i / (pts.length - 1)); }
        // y 轴数值标尺：4 档网格＋右侧数值（主图同款）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        for (var g = 0; g <= 4; g++) {
          var gy = padT + plotH * g / 4;
          var gv = hi - (hi - lo) * g / 4;
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, gy);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, gy);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) { ctx.textAlign = "left"; ctx.fillText(fmtNum(gv, 4), padL + plotW + 6, gy + F.fs / 2 - 2); }
        }
        // 主线：缺口处断线另起一段、不插假点（PRODUCT §B「缺口明确」）
        var col = pts[pts.length - 1].v >= pts[0].v ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
        ctx.strokeStyle = col;
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.6;
        var segs = navSplitSegments(pts);
        if (ctx.beginPath) {
          ctx.beginPath();
          segs.forEach(function (seg) {
            seg.forEach(function (i, k) {
              if (k === 0) { if (ctx.moveTo) ctx.moveTo(X(i), Y(pts[i].v)); }
              else if (ctx.lineTo) ctx.lineTo(X(i), Y(pts[i].v));
            });
          });
          if (ctx.stroke) ctx.stroke();
        }
        // x 轴：起止日期标签
        if (ctx.fillText) {
          ctx.fillStyle = cssVar("--mkt-muted") || "";
          ctx.textAlign = "left";
          ctx.fillText(pts[0].date, padL, h - 4);
          ctx.textAlign = "right";
          ctx.fillText(pts[pts.length - 1].date, padL + plotW, h - 4);
        }
      }
      // 披露持仓：报告期快照 + 覆盖率，标注非实时（契约增补 §2 fund.holdings）
      function buildFundHoldings(data) {
        var body = el("div");
        var hold = isPlainObj(data.holdings) ? data.holdings : null;
        var rows = hold && Array.isArray(hold.rows) ? hold.rows : null;
        if (!rows || !rows.length) {
          body.appendChild(el("div", "empty", t("fdHoldEmpty")));
          return body;
        }
        body.appendChild(el("div", "tiny muted", t("fdHoldNote")));
        var line = el("div", "small muted flex wrap");
        if (hold.asOf) line.appendChild(el("span", null, t("fdAsOf") + " " + hold.asOf));
        if (finite(hold.coverage)) line.appendChild(el("span", null, t("fdCoverage") + " " + fmtPct(hold.coverage)));
        body.appendChild(line);
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("fdP_name"), t("fdP_code"), t("fdP_weight")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r) {
          var row = el("tr");
          row.appendChild(el("td", null, (r && (nameOf(r.name, S.locale) || r.name)) || "—"));
          row.appendChild(el("td", "mono", String((r && (r.symbol || r.code)) || "—")));
          var w = r ? r.weight : null;
          row.appendChild(el("td", "num", finite(w) ? fmtPct(w) : (w == null ? "—" : String(w))));
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }
      // 档案：字段键按分节返回渲染（S6 逐型冻结前不猜键名）——认识的键走词条，缺词条的键名原样显示
      function buildFundProfile(data) {
        var body = el("div");
        var prof = isPlainObj(data.profile) ? data.profile : null;
        var grid = el("div", "fact-grid");
        if (prof) {
          Object.keys(prof).forEach(function (k) {
            var v = prof[k];
            if (v === null || v === undefined || v === "") return;
            var lbl = "fdP_" + k;
            var cell = el("div");
            cell.appendChild(el("span", "small muted", t(lbl) !== lbl ? t(lbl) : k));
            var val = isPlainObj(v) ? nameOf(v, S.locale) : (finite(v) ? fmtNum(v, 2) : String(v));
            cell.appendChild(el("strong", "num", val || "—"));
            grid.appendChild(cell);
          });
        }
        if (!grid.children.length) {
          body.appendChild(el("div", "empty", t("fdProfEmpty")));
          return body;
        }
        body.appendChild(grid);
        return body;
      }

