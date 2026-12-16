      /* ---------- 全局快速定位（LF-094/095）＋ 本波新增词条（LF-101/103/104） ----------
         零网络：候选只来自「已加载」的快照（自选全组 → 基金 → 内置目录），不发任何
         market_snapshot / market_action，不写 storage。候选行＝组名＋名称/代码＋现价涨跌
         （行上没有报价/净值就只显示名称与组）；主键跳详情（watch/market 行）或基金详情
         （fund 行），行内按钮＝预警（可报价的行才有）与「设为芯片」（watch.setChip 快捷动作）。
         键盘：↑↓ 选候选、Enter 跳转、Esc 关闭（全局 Esc→closeOverlays 已有）、关闭后焦点经
         data-pkey 回到工具栏入口；弹层宽度 min(480px,100%)，窄档天然全宽。
         芯片模板清洗（LF-101）：≤120 字，占位符白名单 {name} {code} {symbol} {price} {change}
         {changePercent}，白名单外的 {…} 片段保存时删除——视图设置页据此显示「将删除」预览。
         本段 mergeDict 只并入新键，不改 15-i18n 的任何既有词条（同 34-* 分片口径）。 */
      mergeDict(L.zh, {
        locateTitle: "快速定位", locatePh: "定位名称、代码或分组",
        locateHint: "本地检索已加载的自选、基金与目录 · 不联网",
        locateEmpty: "暂无已加载的候选：进入自选、基金或市场页后再试",
        locateMore: "还有 @1 项未列出",
        locateChipBtn: "芯片",
        colorNeutral: "中性（不着色）",
        chip_multi: "多芯片（容量 3）",
        setChipTemplate: "芯片模板",
        setChipTemplateD: "占位符白名单：{name} {code} {symbol} {price} {change} {changePercent}；最长 120 字",
        chipTplDrop: "将删除：@1",
        setPnlSummary: "芯片持仓盈亏摘要",
        pnlPrivacyLock: "隐私模式开启时不显示金额",
      });
      mergeDict(L.en, {
        locateTitle: "Quick locate", locatePh: "Locate by name, symbol or group",
        locateHint: "Search loaded watchlist, funds and catalog locally · no network",
        locateEmpty: "No loaded candidates yet: open Watchlist, Funds or Markets first",
        locateMore: "@1 more not listed",
        locateChipBtn: "Chip",
        colorNeutral: "Neutral (no coloring)",
        chip_multi: "Multi (up to 3)",
        setChipTemplate: "Chip template",
        setChipTemplateD: "Placeholder whitelist: {name} {code} {symbol} {price} {change} {changePercent}; 120 chars max",
        chipTplDrop: "Will drop: @1",
        setPnlSummary: "Chip portfolio P/L summary",
        pnlPrivacyLock: "Amounts are hidden while privacy mode is on",
      });
      var LOCATE_MAX = 30;   // 候选上限：定位是导航辅助不是全量列表，超限如实说还有多少没列出
      var CHIP_TPL_FIELDS = ["name", "code", "symbol", "price", "change", "changePercent"];
      var CHIP_TPL_MAX = 120;
      // 模板清洗：白名单外的 {…} 片段整段删除（与挂载归一同口径），再钳到 120 字
      function chipTplSanitize(s) {
        return String(s == null ? "" : s).replace(/\{[^{}]*\}/g, function (frag) {
          return CHIP_TPL_FIELDS.indexOf(frag.slice(1, -1)) >= 0 ? frag : "";
        }).slice(0, CHIP_TPL_MAX);
      }
      // 模板里会被删除的片段列表（设置页输入预览用）
      function chipTplDropped(s) {
        var clean = chipTplSanitize(s), out = [];
        String(s == null ? "" : s).replace(/\{[^{}]*\}/g, function (frag) {
          if (clean.indexOf(frag) < 0) out.push(frag);
          return frag;
        });
        return out;
      }
      // 候选池：自选（全组，带组名）→ 基金（自定义目录）→ 内置目录（市场页已加载行）；按 instrumentId 去重，
      // 先到先得（同 id 既在自选又在目录时保留自选行——它带组信息）
      function locateCandidates() {
        var out = [], seen = {};
        function push(row, src) {
          if (!row || typeof row.instrumentId !== "string" || !row.instrumentId || seen[row.instrumentId]) return;
          seen[row.instrumentId] = true;
          out.push({ row: row, src: src });
        }
        var wSnap = S.snaps.watch;
        if (wSnap && wSnap.data && Array.isArray(wSnap.data.items)) {
          var gDefs = watchGroups();
          wSnap.data.items.forEach(function (r) {
            var labels = [];
            (Array.isArray(r.groups) ? r.groups : []).forEach(function (gid) {
              for (var i = 0; i < gDefs.length; i++) {
                if (gDefs[i].id === gid) { labels.push(gDefs[i].name != null ? nameOf(gDefs[i].name, S.locale) : gid); return; }
              }
            });
            push(r, labels.length ? labels.join("·") : t("groupAll"));
          });
        }
        var fSnap = S.snaps.funds;
        if (fSnap && fSnap.data && Array.isArray(fSnap.data.items)) {
          fSnap.data.items.forEach(function (r) { push(r, t("nav_funds")); });
        }
        var mSnap = S.snaps.market;
        if (mSnap && mSnap.data && Array.isArray(mSnap.data.items)) {
          mSnap.data.items.forEach(function (r) { push(r, t("searchLocal")); });
        }
        return out;
      }
      function locateFilter(cands, kw) {
        var k = String(kw || "").trim().toLowerCase();
        if (!k) return cands;
        return cands.filter(function (c) {
          var r = c.row;
          var hay = [nameOf(r.name, S.locale), r.name && r.name.zh, r.name && r.name.en,
            r.symbol || "", r.instrumentId || "", c.src || ""].join(" ").toLowerCase();
          return hay.indexOf(k) >= 0;
        });
      }
      // 候选的定位种类：fund 行（含已自选的场外基金）跳基金详情，其余跳工作区详情
      function locateKind(row) { return row && (row.kind === "fund" || row.group === "fund") ? "fund" : "asset"; }
      function locateJump(c) {
        closeOverlays();
        if (locateKind(c.row) === "fund") {
          if (S.page !== "funds") gotoPage("funds");
          openFundDetail(c.row.instrumentId);
        } else {
          if (S.page !== "market" && S.page !== "watch") gotoPage("watch");
          selectInstrument(c.row.instrumentId);
        }
      }
      function openLocate() {
        var body = el("div");
        var input = el("input");
        input.setAttribute("type", "text");
        input.setAttribute("placeholder", t("locatePh"));
        input.setAttribute("aria-label", t("locateTitle"));
        input.setAttribute("data-pkey", "locate-input");
        input.style.width = "100%";
        input.style.margin = "12px 0 4px";
        body.appendChild(input);
        body.appendChild(el("div", "tiny muted", t("locateHint")));
        var results = el("div", "results");
        results.setAttribute("data-scrollkey", "__results");
        body.appendChild(results);
        openDialog(t("locateTitle"), body);
        var all = locateCandidates();
        var view = { items: [], sel: 0 };
        function applySel() {
          var mains = results.querySelectorAll("[data-locate-main]");
          for (var i = 0; i < mains.length; i++) {
            mains[i].classList.toggle("sel", i === view.sel);
            if (i === view.sel && mains[i].scrollIntoView) mains[i].scrollIntoView({ block: "nearest" });
          }
        }
        function draw() {
          clear(results);
          if (!all.length) {
            results.appendChild(el("div", "empty", t("locateEmpty")));
            return;
          }
          var filtered = locateFilter(all, input.value);
          view.items = filtered.slice(0, LOCATE_MAX);
          if (!view.items.length) {
            results.appendChild(el("div", "empty", t("searchEmpty")));
            return;
          }
          view.sel = 0;
          view.items.forEach(function (c, i) { results.appendChild(locateRowNode(c, i)); });
          if (filtered.length > view.items.length) {
            results.appendChild(el("div", "tiny muted", tf("locateMore", filtered.length - view.items.length)));
          }
          applySel();
        }
        // 候选行：主键（组名＋名称/代码＋现价涨跌）＋ 预警按钮（可报价才有，纯场外基金不放假入口）＋ 设为芯片
        function locateRowNode(c, i) {
          var r = c.row;
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-locate-main", String(i));
          main.setAttribute("data-asset-select", r.instrumentId);   // R01：定位结果行与列表行同一命名基线
          pkey(main, "locate-row:" + r.instrumentId);
          main.style.textAlign = "left";
          var nameBox = el("span");
          nameBox.appendChild(el("div", null, rowLabel(r)));
          nameBox.appendChild(el("div", "tiny muted", (c.src ? c.src + " · " : "") + (r.symbol || r.instrumentId)));
          main.appendChild(nameBox);
          var q = r.quote;
          if (q && finite(q.price)) {
            var qb = el("span", "right");
            qb.appendChild(el("div", "quote num", fmtNum(q.price, r.precision)));
            qb.appendChild(el("div", "move num" + dirOf(q.changePercent), fmtPct(q.changePercent)));
            main.appendChild(qb);
          } else if (isPlainObj(r.fund) && finite(r.fund.unitNav)) {
            var fb = el("span", "right");
            fb.appendChild(el("div", "quote num", fmtNum(r.fund.unitNav, 4)));
            fb.appendChild(el("div", "tiny muted", tf("fundNavAt", r.fund.navDate || "—")));
            main.appendChild(fb);
          }   // 无报价/净值：只显示名称与组（不冒充数据）
          main.addEventListener("click", function () { locateJump(c); });
          line.appendChild(main);
          if (r.quotable !== false) {
            var bell = iconBtn("bell", t("createAlert"), "alert", "locate-bell:" + r.instrumentId);
            bell.addEventListener("click", function () { closeOverlays(); openAlertDialog(r.instrumentId); });
            line.appendChild(bell);
          }
          var chip = el("button", "outline", t("locateChipBtn"));
          chip.setAttribute("type", "button");
          chip.title = t("setChip");
          pkey(chip, "locate-chip:" + r.instrumentId);
          chip.addEventListener("click", function () {
            closeOverlays();
            void doAction({ action: "watch.setChip", instrumentId: r.instrumentId }).then(function (res) {
              if (res && res.ok) showToast(t("chipSet"));
            });
          });
          line.appendChild(chip);
          return line;
        }
        input.addEventListener("input", draw);
        input.addEventListener("keydown", function (ev) {
          if (ev && (ev.isComposing || ev.keyCode === 229)) return;   // 组合中的按键归输入法
          var k = ev && ev.key;
          if (k === "ArrowDown" || k === "ArrowUp") {
            if (!view.items.length) return;
            view.sel = Math.max(0, Math.min(view.items.length - 1, view.sel + (k === "ArrowDown" ? 1 : -1)));
            if (ev.preventDefault) ev.preventDefault();
            applySel();
          } else if (k === "Enter") {
            if (ev.preventDefault) ev.preventDefault();
            if (view.items[view.sel]) locateJump(view.items[view.sel]);
          }
        });
        draw();
        input.focus();
      }

