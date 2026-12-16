      /* ---------- 资产页（portfolio 一级页；契约 LK-07/08/09/10） ----------
         组合列表（名称/币种/持仓数/totals）＋组合详情（持仓表/流水表/已实现合计）＋
         两段式交易录入（preview → 确认摘要 → confirm，token 单槽 5 分钟，失败保留输入）＋
         组合管理（新建/重命名/删除＋.bak 提示＋确认词）＋导入导出（预览摘要 → 确认；
         隐私门：privacy-locked 先人话确认再带 confirm 重发）＋隐私遮蔽（privacy:on 金额全占位）。
         数据事实全部来自挂载：portfolio 分节（聚合，M2 形状）与 ledger.* 动作回执；视图不重算账本。
         持仓表按「实到字段渲染」：契约 §3「valuation 逐标的独立块」的行（qty/cost/avgCost/marketValue/
         unrealized/coverage/missing）到场才出表，partial 行给「部分可估值」人话与缺失原因。 */
      S.pf = {
        id: null,                 // 选中组合（详情视图；null＝列表）
        txs: null, txErr: null,   // 流水表（ledger.export json 的 transactions）与取表错误
        form: null,               // 交易表单草稿（预览/确认失败都保留）
        tx: null,                 // 待确认摘要 {token, summary, expectedRevision}
        imp: null,                // 导入草稿 {text, token, summary}
        rmConfirm: false, expAsk: false,
        txBusy: false, impBusy: false, expBusy: false, busyPrivacy: false,
      };
      var PF_TX_TYPES = ["OPENING", "BUY", "SELL", "SUBSCRIBE", "REDEEM", "DIVIDEND_CASH", "DIVIDEND_REINVEST", "SPLIT", "FEE", "ADJUST"];
      function pfList() {
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        return d && Array.isArray(d.portfolios) ? d.portfolios : null;
      }
      function pfById(id) {
        var list = pfList();
        if (list) for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
      }
      // 隐私真相：portfolio 分节自带的 privacy.on（本域权威）；分节缺席时退回全局设置（37-funds-page 同源）
      function pfPrivacy() {
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        if (d && isPlainObj(d.privacy)) return d.privacy.on === true;
        return privacyOn();
      }
      // 十进制串显示：千分位只进整数段、小数段原样——不过 Number，精度不丢（LK-10 定点纪律）
      function pfAmt(s) {
        var str = String(s == null ? "" : s);
        if (!/^-?\d+(\.\d+)?$/.test(str)) return str || "—";
        var neg = str.charAt(0) === "-";
        var body = neg ? str.slice(1) : str;
        var dot = body.indexOf(".");
        var ip = (dot < 0 ? body : body.slice(0, dot)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return (neg ? "-" : "") + ip + (dot < 0 ? "" : body.slice(dot));
      }
      // 金额串的方向色（正负号与颜色同步，照 --mkt-rise/fall 的 up/down 类）
      function pfDir(s) {
        var str = String(s == null ? "" : s);
        if (!/^-?\d+(\.\d+)?$/.test(str)) return "";
        if (!/[1-9]/.test(str.replace(/[.0]/g, ""))) return "";   // 全零无色
        return str.charAt(0) === "-" ? " down" : " up";
      }
      function pfAmountNode(v, masked, cls) {
        if (masked) return el("span", (cls || "tiny") + " num muted", t("fundMasked"));
        return el("span", (cls || "tiny") + " num" + pfDir(v), v == null ? "—" : pfAmt(v));
      }
      function pfTxLabel(type) {
        var key = "pfTx_" + String(type || "");
        return t(key) !== key ? t(key) : String(type || "—");
      }
      // 对话框内的控件按 pkey 现查（不缓存节点：弹层一关就是悬空引用，说明锚点会清不掉）
      function pfDlg(key) {
        var o = $("mktOverlay");
        return o ? o.querySelector('[data-pkey="' + key + '"]') : null;
      }
      function outlineBtn(label, key, run) {
        var b = el("button", "outline", label);
        b.setAttribute("type", "button");
        pkey(b, key);
        b.addEventListener("click", run);
        return b;
      }
      function pfField(labelText, input) {
        var row = el("label", "flex");
        row.appendChild(el("span", "small muted", labelText));
        row.appendChild(input);
        return row;
      }
      function pfToday() {
        var d = new Date();
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      }
      function pfRefetch() {
        dropStaleIntent("portfolio");
        render();
        void fetchSection("portfolio", sectionParams("portfolio"));
        sendVisibility();
      }
      function openPortfolio(id) {
        if (!id || S.pf.id === id) { patchOrRender(true); return; }
        S.pf.id = id;
        S.pf.txs = null; S.pf.txErr = null; S.pf.rmConfirm = false;
        render();
        fetchPfTxs();
        sendVisibility();
      }
      function closePortfolio() {
        S.pf.id = null;
        S.pf.txs = null; S.pf.txErr = null;
        render();
        sendVisibility();
      }
      // 流水数据源＝ledger.export json（挂载把单组合切片过归一器后的 payload；视图只排序显示，不重算）。
      // privacy:on 不取——导出门不会放行无 confirm 的明文，如实显示遮蔽说明（不绕门）。
      function fetchPfTxs() {
        S.pf.txs = null;
        S.pf.txErr = null;
        if (!S.pf.id || pfPrivacy()) { render(); return; }
        var pid = S.pf.id;
        void callTool("market_action", { action: "ledger.export", portfolioId: pid, format: "json" }).then(function (raw) {
          if (S.pf.id !== pid) return;   // 快切后的旧回包不落（R01 同口径）
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            S.pf.txErr = res && res.error ? errText(res.error) : errText({ code: "bridge" });
            render(); return;
          }
          try {
            var doc = JSON.parse(res.data.payload);
            S.pf.txs = Array.isArray(doc.transactions) ? doc.transactions : [];
          } catch (e) { S.pf.txErr = errText({ code: "parse" }); }
          render();
        }).catch(function () {
          if (S.pf.id === pid) { S.pf.txErr = errText({ code: "bridge" }); render(); }
        });
      }

      /* ---------- 列表 ---------- */
      function renderPortfolio(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.pf.id) { page.appendChild(buildPortfolioDetail()); content.appendChild(page); return; }
        renderPortfolioList(page);
        content.appendChild(page);
      }
      function renderPortfolioList(page) {
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("pfTitle")));
        // 隐私开关（portfolio.privacy.set；写动作单飞；账本文件不动）
        var on = pfPrivacy();
        var pv = el("button", "outline" + (on ? " sel" : ""), on ? t("pfPrivacyToggleOn") : t("pfPrivacyToggleOff"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-privacy");
        if (on) pv.title = t("pfPrivacyNote");
        pv.addEventListener("click", function () {
          if (S.pf.busyPrivacy) return;
          S.pf.busyPrivacy = true;
          var next = !pfPrivacy();
          void doAction({ action: "portfolio.privacy.set", on: next }).then(function (res) {
            S.pf.busyPrivacy = false;
            if (res && res.ok) {   // 遮蔽态变了：流水缓存作废，详情开着就按新态重取
              S.pf.txs = null;
              if (S.pf.id) fetchPfTxs();
            }
          });
        });
        head.appendChild(pv);
        head.appendChild(outlineBtn(t("pfNew"), "pf-new", openPortfolioCreate));
        page.appendChild(head);
        var snap = S.snaps.portfolio;
        if (!snap) { page.appendChild(el("div", "empty", t("loading"))); return; }
        if (snap.ok === false && !snap.data) { page.appendChild(el("div", "empty", fundSectionErr(snap.error))); return; }
        var d = snap.data || {};
        if (d.corrupt === true) { page.appendChild(el("div", "empty", t("pfCorrupt"))); return; }   // 只读隔离：如实说明＋恢复引导
        var list = Array.isArray(d.portfolios) ? d.portfolios : [];
        if (!list.length) { page.appendChild(el("div", "empty", t("pfEmpty"))); return; }   // 空账本是数据不是错误
        var rows = el("div", "rows");
        rows.setAttribute("data-pf-rows", "");
        rows.setAttribute("aria-label", t("pfTitle"));
        list.forEach(function (p) { rows.appendChild(buildPortfolioRow(p)); });
        page.appendChild(rows);
      }
      function buildPortfolioRow(p) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-portfolio-id", p.id);
        b.setAttribute("data-pkey", "pf-row:" + p.id);
        var name = el("span");
        name.appendChild(el("div", "asset-name", p.name || p.id));
        name.appendChild(el("div", "symbol", (p.currency || "") + " · " + t("pfWac")));
        var c = isPlainObj(p.counts) ? p.counts : {};
        name.appendChild(el("div", "tiny muted", tf("pfCounts",
          finite(c.openPositions) ? c.openPositions : 0, finite(c.transactions) ? c.transactions : 0, finite(c.pending) ? c.pending : 0)));
        b.appendChild(name);
        var tt = isPlainObj(p.totals) ? p.totals : {};
        var masked = tt.masked === true;
        var box = el("span", "right");
        var l1 = el("div", "flex");
        l1.appendChild(el("span", "tiny muted", t("pfCost")));
        l1.appendChild(pfAmountNode(tt.cost, masked));
        box.appendChild(l1);
        var l2 = el("div", "flex");
        l2.appendChild(el("span", "tiny muted", t("pfRealizedTotal")));
        l2.appendChild(pfAmountNode(tt.realized, masked));
        box.appendChild(l2);
        if (tt.coverage === "partial") box.appendChild(el("div", "tiny muted", t("pfCov_partial")));   // 覆盖率非金额，遮蔽时也如实保留
        b.appendChild(box);
        b.addEventListener("click", function () { openPortfolio(p.id); });
        return b;
      }

      /* ---------- 详情（持仓表 / 流水表 / 已实现合计） ---------- */
      function buildPortfolioDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-pfdetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var p = pfById(S.pf.id);
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "pf-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closePortfolio);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", p ? (p.name || p.id) : S.pf.id));
        if (p) top.appendChild(el("span", "muted small", (p.currency || "") + " · " + t("pfWac")));
        top.appendChild(el("div", "grow"));
        if (p) {
          top.appendChild(outlineBtn(t("pfNewTx"), "pf-new-tx", openTxDialog));
          top.appendChild(outlineBtn(t("pfRename"), "pf-rename", function () { openPortfolioRename(p); }));
          top.appendChild(outlineBtn(t("pfRemove"), "pf-remove", function () { openPortfolioRemove(p); }));
          top.appendChild(outlineBtn(t("pfImport"), "pf-import", function () { openPfImport(p); }));
          top.appendChild(outlineBtn(t("pfExport"), "pf-export", function () { openPfExport(p); }));
        }
        wrap.appendChild(top);
        if (!p) {
          wrap.appendChild(el("div", "empty", S.snaps.portfolio ? t("errd_invalid-input_portfolioId") : t("loading")));
          return wrap;
        }
        var masked = pfPrivacy();
        var c = isPlainObj(p.counts) ? p.counts : {};
        wrap.appendChild(el("div", "small muted", tf("pfCounts",
          finite(c.openPositions) ? c.openPositions : 0, finite(c.transactions) ? c.transactions : 0, finite(c.pending) ? c.pending : 0)));
        var tt = isPlainObj(p.totals) ? p.totals : {};
        var m = tt.masked === true || masked;
        var tot = el("div", "flex wrap");
        [["pfCost", tt.cost], ["pfMv", tt.marketValue], ["pfUnreal", tt.unrealized], ["pfRealizedTotal", tt.realized]].forEach(function (pair) {
          var cell = el("span", "flex");
          cell.appendChild(el("span", "tiny muted", t(pair[0])));
          cell.appendChild(pfAmountNode(pair[1], m, "small"));
          tot.appendChild(cell);
        });
        wrap.appendChild(tot);
        if (tt.coverage === "partial") wrap.appendChild(el("div", "tiny muted", t("pfCov_partial")));
        wrap.appendChild(buildPfPositions(p, m));
        wrap.appendChild(buildPfTxs(p, m));
        return wrap;
      }
      // 持仓表：行字段按契约 §3「valuation 逐标的独立块」（引擎估值输出命名）。
      // 挂载本期只投聚合 → positions 整块缺席就不出表（不出假表、不视图侧重算 WAC）；
      // 出场后 partial 行给「部分可估值」＋缺失原因（missing: price/fx → 人话）。
      function buildPfPositions(p, masked) {
        var body = el("div");
        body.appendChild(el("h3", null, t("pfHoldTitle")));
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        var all = d && Array.isArray(d.positions) ? d.positions : null;
        if (!all) { body.appendChild(el("div", "empty", t("pfPosLater"))); return body; }
        var rows = all.filter(function (r) { return r && r.portfolioId === p.id; });
        if (!rows.length) { body.appendChild(el("div", "empty", t("pfPosEmpty"))); return body; }
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("pfColAsset"), t("pfColQty"), t("pfColAvg"), t("pfColMv"), t("pfColUnreal"), t("pfColCov")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r) {
          var row = el("tr");
          row.setAttribute("data-pf-pos", r.instrumentId || "");
          var m = masked || r.masked === true;
          row.appendChild(el("td", "mono", String(r.instrumentId || "—")));
          var q = el("td", "num");
          q.appendChild(pfAmountNode(r.qty, m, ""));
          row.appendChild(q);
          var ac = el("td", "num");
          ac.appendChild(pfAmountNode(r.avgCost, m, ""));
          row.appendChild(ac);
          var mv = el("td", "num");
          mv.appendChild(pfAmountNode(r.marketValue, m, ""));
          row.appendChild(mv);
          var un = el("td", "num");
          un.appendChild(pfAmountNode(r.unrealized, m, ""));
          row.appendChild(un);
          var cov = el("td");
          if (r.coverage === "partial") {
            cov.appendChild(el("span", "warn", t("pfCov_partial")));
            var why = (Array.isArray(r.missing) ? r.missing : []).map(function (k) {
              var key = "pfMiss_" + String(k);
              return t(key) !== key ? t(key) : String(k);
            }).join(isZh(S.locale) ? "、" : ", ");
            if (why) cov.appendChild(el("div", "tiny muted", why));
          } else {
            cov.appendChild(el("span", null, t("pfCov_full")));
          }
          row.appendChild(cov);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }
      // 流水表：时间倒序（createdAt，同刻按 tradeDate）、类型人话、PENDING 徽标（待确认不计份额）
      function buildPfTxs(p, masked) {
        var body = el("div");
        body.appendChild(el("h3", null, t("pfTxsTitle")));
        if (masked) { body.appendChild(el("div", "empty", t("pfTxsMasked"))); return body; }
        if (S.pf.txErr) { body.appendChild(el("div", "empty", S.pf.txErr)); return body; }
        if (!S.pf.txs) { body.appendChild(el("div", "empty", t("loading"))); return body; }
        if (!S.pf.txs.length) { body.appendChild(el("div", "empty", t("pfTxsEmpty"))); return body; }
        var rows = S.pf.txs.slice().sort(function (a, b) {
          var ka = String(a.createdAt || "") + "|" + String(a.tradeDate || "");
          var kb = String(b.createdAt || "") + "|" + String(b.tradeDate || "");
          return ka < kb ? 1 : ka > kb ? -1 : 0;
        });
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("pfFDate"), t("pfFType"), t("pfColAsset"), t("pfColQty"), t("pfFGross"), t("pfFFee"), t("alertState")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (x) {
          var row = el("tr");
          row.setAttribute("data-pf-tx", x.id || "");
          row.appendChild(el("td", "mono", String(x.tradeDate || x.createdAt || "—")));
          row.appendChild(el("td", null, pfTxLabel(x.type)));
          row.appendChild(el("td", "mono", String(x.instrumentId || "—")));
          row.appendChild(el("td", "num", x.quantityDecimal == null ? "—" : pfAmt(x.quantityDecimal)));
          row.appendChild(el("td", "num", x.grossDecimal == null ? "—" : pfAmt(x.grossDecimal)));
          row.appendChild(el("td", "num", x.feeDecimal == null ? "—" : pfAmt(x.feeDecimal)));
          var st = el("td");
          if (x.status === "PENDING") st.appendChild(el("span", "badge badge-err", t("pfTx_PENDING")));
          else st.appendChild(el("span", "muted", x.status ? pfTxLabel(x.status) : ""));
          row.appendChild(st);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }

      /* ---------- 组合管理（新建 / 重命名 / 删除） ---------- */
      function openPortfolioCreate() {
        var body = el("div");
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.setAttribute("placeholder", t("pfNamePh"));
        nameIn.setAttribute("aria-label", t("pfNamePh"));
        pkey(nameIn, "pf-dlg-name");
        body.appendChild(pfField(t("pfNamePh"), nameIn));
        var curIn = el("input");
        curIn.setAttribute("type", "text");
        curIn.value = "CNY";
        curIn.setAttribute("aria-label", t("pfBaseCur"));
        pkey(curIn, "pf-dlg-cur");
        body.appendChild(pfField(t("pfBaseCur"), curIn));
        var go = el("button", null, t("groupCreate"));
        go.setAttribute("type", "button");
        pkey(go, "pf-dlg-create");
        go.addEventListener("click", function () {
          if (S.pf.busyCreate) return;   // 写动作单飞：在途不再发
          S.pf.busyCreate = true;
          var input = { action: "portfolio.create", name: String(nameIn.value || "").trim() };
          var cur = String(curIn.value || "").trim().toUpperCase();
          if (cur) input.baseCurrency = cur;
          void doAction(input).then(function (res) {
            S.pf.busyCreate = false;
            if (res && res.ok) { closeOverlays(); showToast(t("pfCreated")); }
          });
        });
        body.appendChild(go);
        openDialog(t("pfCreateTitle"), body);
      }
      function openPortfolioRename(p) {
        var body = el("div");
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.value = p.name || "";
        nameIn.setAttribute("aria-label", t("pfNamePh"));
        pkey(nameIn, "pf-rn-name");
        body.appendChild(pfField(t("pfNamePh"), nameIn));
        var go = el("button", null, t("groupCreate"));
        go.setAttribute("type", "button");
        pkey(go, "pf-rn-save");
        go.addEventListener("click", function () {
          if (S.pf.busyRename) return;
          S.pf.busyRename = true;
          void doAction({ action: "portfolio.rename", portfolioId: p.id, name: String(nameIn.value || "").trim() }).then(function (res) {
            S.pf.busyRename = false;
            if (res && res.ok) { closeOverlays(); showToast(t("groupRenamed")); }
          });
        });
        body.appendChild(go);
        openDialog(t("pfRename"), body);
      }
      // 删除：确认词勾选才可执行；.bak 提示在场（挂载删除前落单份覆盖式备份）
      function openPortfolioRemove(p) {
        S.pf.rmConfirm = false;
        var body = el("div");
        body.appendChild(el("p", "small", tf("pfRemoveAsk", p.name || p.id)));
        body.appendChild(el("p", "tiny muted", t("pfRemoveBak")));
        var chk = el("input");
        chk.setAttribute("type", "checkbox");
        chk.setAttribute("aria-label", t("pfConfirmRemove"));
        pkey(chk, "pf-rm-confirm");
        body.appendChild(chk);
        body.appendChild(el("label", "small muted", t("pfConfirmRemove")));
        var go = el("button", "outline", t("confirmDelete"));
        go.setAttribute("type", "button");
        pkey(go, "pf-rm-go");
        disableWithReason(go, t("resetNeed"), "pf-rm");
        chk.addEventListener("change", function () {
          S.pf.rmConfirm = !!chk.checked;
          if (S.pf.rmConfirm) enableNoReason(go);
          else disableWithReason(go, t("resetNeed"), "pf-rm");
        });
        go.addEventListener("click", function () {
          if (!S.pf.rmConfirm || S.pf.busyRemove) return;
          S.pf.busyRemove = true;
          void doAction({ action: "portfolio.remove", portfolioId: p.id, confirm: true }).then(function (res) {
            S.pf.busyRemove = false;
            if (res && res.ok) {
              closeOverlays();
              showToast(t("groupDeleted"));
              if (S.pf.id === p.id) closePortfolio();   // 详情开着：回列表（组合已不存在）
            }
          });
        });
        body.appendChild(go);
        openDialog(tf("pfRemoveAsk", p.name || p.id), body);
      }

      /* ---------- 两段式交易录入（preview → 确认摘要 → confirm） ---------- */
      function txForm() {
        if (!S.pf.form) {
          S.pf.form = { type: "BUY", instrumentId: "", quantityDecimal: "", unitPriceDecimal: "", grossDecimal: "", feeDecimal: "", currency: "CNY", tradeDate: pfToday() };
        }
        return S.pf.form;
      }
      function openTxDialog() {
        var f = txForm();
        S.pf.tx = null;   // 每次打开重新预览（token 单槽：旧 token 可能已被占用或过期）
        var body = el("div");
        var sel = el("select");
        sel.setAttribute("aria-label", t("pfFType"));
        pkey(sel, "pf-form-type");
        PF_TX_TYPES.forEach(function (k) {
          var o = el("option", null, t("pfTx_" + k));
          o.value = k;
          if (f.type === k) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener("change", function () { f.type = sel.value; });
        body.appendChild(pfField(t("pfFType"), sel));
        function txt(key, label, ph) {
          var inA = el("input");
          inA.setAttribute("type", "text");
          if (ph) inA.setAttribute("placeholder", ph);
          inA.setAttribute("aria-label", label);
          inA.value = f[key] == null ? "" : String(f[key]);
          pkey(inA, "pf-form-" + key);
          inA.addEventListener("input", function () { f[key] = inA.value; });
          body.appendChild(pfField(label, inA));
          return inA;
        }
        txt("instrumentId", t("pfFInst"), t("pfFInstPh"));
        txt("quantityDecimal", t("pfFQty"));
        txt("unitPriceDecimal", t("pfFPrice"));
        txt("grossDecimal", t("pfFGross"));
        txt("feeDecimal", t("pfFFee"));
        txt("currency", t("pfFCur"));
        var dIn = el("input");
        dIn.setAttribute("type", "date");
        dIn.setAttribute("aria-label", t("pfFDate"));
        dIn.value = f.tradeDate || "";
        pkey(dIn, "pf-form-tradeDate");
        dIn.addEventListener("input", function () { f.tradeDate = dIn.value; });
        body.appendChild(pfField(t("pfFDate"), dIn));
        var sumBox = el("div", "small");
        sumBox.setAttribute("data-pf-txsum", "");
        body.appendChild(sumBox);
        var pv = el("button", "outline", t("pfPreview"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-tx-preview");
        pv.addEventListener("click", previewTx);
        var go = el("button", null, t("pfConfirmTx"));
        go.setAttribute("type", "button");
        pkey(go, "pf-tx-confirm");
        disableWithReason(go, t("pfNeedPreview"), "pf-tx-confirm");
        go.addEventListener("click", confirmTx);
        var acts = el("div", "flex");
        acts.appendChild(pv);
        acts.appendChild(go);
        body.appendChild(acts);
        openDialog(t("pfTxTitle"), body);
        renderTxSummary();
        updateTxButtons();
      }
      function updateTxButtons() {
        var pv = pfDlg("pf-tx-preview");
        var go = pfDlg("pf-tx-confirm");
        if (!pv || !go) return;   // 弹层已关：不碰悬空节点
        if (S.pf.txBusy) {
          disableWithReason(pv, t("pfSaving"), "pf-tx-preview");
          disableWithReason(go, t("pfSaving"), "pf-tx-confirm");
        } else {
          enableNoReason(pv);
          if (S.pf.tx) enableNoReason(go);
          else disableWithReason(go, t("pfNeedPreview"), "pf-tx-confirm");
        }
      }
      // 摘要块：份额/成本/已实现影响（privacy:on 时挂载回 masked → 全占位）＋ warnings 原文
      function renderTxSummary() {
        var box = $("mktOverlay").querySelector("[data-pf-txsum]");
        if (!box) return;
        clear(box);
        var tx = S.pf.tx;
        if (!tx) {
          box.appendChild(el("div", "tiny muted", t("pfNeedPreview")));
          return;
        }
        var s = isPlainObj(tx.summary) ? tx.summary : {};
        box.appendChild(el("div", "small", tf("pfSumHead", pfTxLabel(s.type), s.instrumentId || "—")));
        var imp = isPlainObj(s.impact) ? s.impact : {};
        var grid = el("div", "fact-grid");
        [["pfImpactQty", imp.quantity], ["pfImpactCost", imp.cost], ["pfImpactRealized", imp.realized], ["pfImpactCash", imp.cash]].forEach(function (pair) {
          if (pair[1] === undefined) return;   // 挂载没给的槽不造
          var cell = el("div");
          cell.appendChild(el("span", "small muted", t(pair[0])));
          cell.appendChild(pfAmountNode(pair[1], imp.masked === true, "small"));
          grid.appendChild(cell);
        });
        box.appendChild(grid);
        (Array.isArray(s.warnings) ? s.warnings : []).forEach(function (w) {
          box.appendChild(el("div", "tiny warn", String(w)));
        });
      }
      function txPayloadFromForm() {
        var f = S.pf.form || {};
        var tx = { type: f.type, currency: String(f.currency || "").trim(), tradeDate: String(f.tradeDate || "").trim() };
        ["instrumentId", "quantityDecimal", "unitPriceDecimal", "grossDecimal", "feeDecimal"].forEach(function (k) {
          var v = String(f[k] == null ? "" : f[k]).trim();
          if (v !== "") tx[k] = v;   // 空槽不带（必填性由挂载校验，回执人话上屏）
        });
        return tx;
      }
      function previewTx() {
        if (S.pf.txBusy || !S.pf.id) return;
        S.pf.txBusy = true;
        updateTxButtons();
        var pid = S.pf.id;
        void callTool("market_action", { action: "ledger.transaction.preview", portfolioId: pid, tx: txPayloadFromForm() }).then(function (raw) {
          S.pf.txBusy = false;
          if (S.pf.id !== pid) return;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            S.pf.tx = null;   // 失败：摘要撤下、表单草稿保留
            showToast(res && res.error ? errText(res.error) : errText({ code: "bridge" }));
            renderTxSummary();
            updateTxButtons();
            return;
          }
          var p = pfById(pid);
          S.pf.tx = { token: res.data.token, summary: res.data.summary, expectedRevision: p ? p.revision : null };
          renderTxSummary();
          updateTxButtons();
        }).catch(function () {
          S.pf.txBusy = false;
          if (S.pf.id === pid) { S.pf.tx = null; showToast(errText({ code: "bridge" })); renderTxSummary(); updateTxButtons(); }
        });
      }
      function confirmTx() {
        if (S.pf.txBusy || !S.pf.tx || !S.pf.id) return;
        S.pf.txBusy = true;
        updateTxButtons();
        var pid = S.pf.id;
        var sent = S.pf.tx;
        void callTool("market_action", { action: "ledger.transaction.confirm", token: sent.token, expectedRevision: sent.expectedRevision }).then(function (raw) {
          S.pf.txBusy = false;
          if (S.pf.id !== pid || S.pf.tx !== sent) { updateTxButtons(); return; }
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err.code === "invalid-input" && err.detail === "token-expired") {
              S.pf.tx = null;   // 5 分钟 TTL：重新预览
              showToast(t("importTokenExpired"));
            } else if (err.code === "conflict") {
              // 冲突：token 已放回可重试；重读分节拿新 revision，再点确认即携新 revision 重发
              showToast(errText(err));
              void fetchSection("portfolio", sectionParams("portfolio")).then(function () {
                var p2 = pfById(pid);
                if (S.pf.tx === sent && p2) sent.expectedRevision = p2.revision;
              });
            } else {
              showToast(errText(err));   // insufficient-position 等照词典人话；表单与摘要保留可改可重预览
            }
            renderTxSummary();
            updateTxButtons();
            return;
          }
          S.pf.tx = null;
          S.pf.form = null;
          closeOverlays();
          showToast(t("pfTxSaved"));
          void fetchSection("portfolio", sectionParams("portfolio"));
          fetchPfTxs();
        }).catch(function () {
          S.pf.txBusy = false;
          showToast(errText({ code: "bridge" }));
          updateTxButtons();
        });
      }

      /* ---------- 导入（粘贴 JSON → 预览摘要 → 确认） ---------- */
      function openPfImport(p) {
        S.pf.imp = { text: "", token: null, summary: null };
        var body = el("div");
        var ta = el("textarea");
        ta.setAttribute("aria-label", t("pfImpTitle"));
        ta.setAttribute("placeholder", t("importPh"));
        pkey(ta, "pf-imp-text");
        body.appendChild(ta);
        var sumBox = el("div", "small");
        sumBox.setAttribute("data-pf-impsum", "");
        body.appendChild(sumBox);
        var pv = el("button", "outline", t("importPreview"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-imp-preview");
        pv.addEventListener("click", function () { importPreview(p, ta); });
        var go = el("button", null, t("importConfirm"));
        go.setAttribute("type", "button");
        pkey(go, "pf-imp-confirm");
        disableWithReason(go, t("importNeedPreview"), "pf-imp-confirm");
        go.addEventListener("click", function () { importConfirm(p); });
        var acts = el("div", "flex");
        acts.appendChild(pv);
        acts.appendChild(go);
        body.appendChild(acts);
        openDialog(t("pfImpTitle"), body);
      }
      function updateImpButtons() {
        var pv = pfDlg("pf-imp-preview");
        var go = pfDlg("pf-imp-confirm");
        if (!pv || !go) return;
        if (S.pf.impBusy) {
          disableWithReason(pv, t("pfSaving"), "pf-imp-preview");
          disableWithReason(go, t("pfSaving"), "pf-imp-confirm");
          return;
        }
        enableNoReason(pv);
        var s = S.pf.imp && S.pf.imp.summary;
        if (s && s.valid === true) enableNoReason(go);
        else disableWithReason(go, s && s.valid === false ? t("pfImpRejected") : t("importNeedPreview"), "pf-imp-confirm");
      }
      function renderImpSummary() {
        var box = $("mktOverlay").querySelector("[data-pf-impsum]");
        if (!box) return;
        clear(box);
        var s = S.pf.imp && S.pf.imp.summary;
        if (!s) return;
        var c = isPlainObj(s.counts) ? s.counts : {};
        var line = tf("pfImpSummary", finite(c.accepted) ? c.accepted : 0, finite(c.rejected) ? c.rejected : 0, finite(c.duplicates) ? c.duplicates : 0);
        if (finite(s.sanitized) && s.sanitized > 0) line += " · " + tf("pfImpSanitized", s.sanitized);
        box.appendChild(el("div", null, line));
        (Array.isArray(s.rejected) ? s.rejected : []).slice(0, 5).forEach(function (r) {
          box.appendChild(el("div", "tiny warn", "#" + (finite(r.index) ? r.index : "?") + " " + (r.id ? String(r.id) : "") + " " + String(r.reason || "")));
        });
      }
      function importPreview(p, ta) {
        if (S.pf.impBusy) return;
        var text = String(ta.value || "");
        if (!text.trim()) { showToast(t("importBad")); return; }
        S.pf.impBusy = true;
        updateImpButtons();
        void callTool("market_action", { action: "ledger.import.preview", portfolioId: p.id, json: text }).then(function (raw) {
          S.pf.impBusy = false;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            showToast(res && res.error ? errText(res.error) : errText({ code: "bridge" }));   // 文本保留，改完重预览
            updateImpButtons();
            return;
          }
          S.pf.imp = { text: text, token: res.data.token, summary: res.data.summary };
          renderImpSummary();
          updateImpButtons();
        }).catch(function () {
          S.pf.impBusy = false;
          showToast(errText({ code: "bridge" }));
          updateImpButtons();
        });
      }
      function importConfirm(p) {
        if (S.pf.impBusy || !S.pf.imp || !S.pf.imp.token) return;
        S.pf.impBusy = true;
        updateImpButtons();
        var sent = S.pf.imp;
        void callTool("market_action", { action: "ledger.import.confirm", token: sent.token, expectedRevision: p.revision }).then(function (raw) {
          S.pf.impBusy = false;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err.code === "invalid-input" && err.detail === "token-expired") {
              S.pf.imp.token = null;   // 重新预览
              showToast(t("importTokenExpired"));
            } else {
              showToast(errText(err));   // conflict：token 已放回，重预览携新 revision
            }
            updateImpButtons();
            return;
          }
          S.pf.imp = { text: "", token: null, summary: null };
          closeOverlays();
          showToast(tf("pfImpDoneN", finite(res.data.imported) ? res.data.imported : 0));
          void fetchSection("portfolio", sectionParams("portfolio"));
          if (S.pf.id === p.id) fetchPfTxs();
        }).catch(function () {
          S.pf.impBusy = false;
          showToast(errText({ code: "bridge" }));
          updateImpButtons();
        });
      }

      /* ---------- 导出（json/csv → downloadFile；privacy 门：先人话确认再带 confirm） ---------- */
      function openPfExport(p) {
        S.pf.expAsk = false;
        var body = el("div");
        var fmtSel = el("select");
        fmtSel.setAttribute("aria-label", t("pfExpTitle"));
        pkey(fmtSel, "pf-exp-format");
        [["json", "JSON"], ["csv", "CSV"]].forEach(function (pair) {
          var o = el("option", null, pair[1]);
          o.value = pair[0];
          if (pair[0] === "json") o.selected = true;
          fmtSel.appendChild(o);
        });
        body.appendChild(pfField(t("pfExpTitle"), fmtSel));
        var askBox = el("div");
        askBox.setAttribute("data-pf-expask", "");
        body.appendChild(askBox);
        var go = el("button", null, t("pfExport"));
        go.setAttribute("type", "button");
        pkey(go, "pf-exp-go");
        go.addEventListener("click", function () { doPfExport(p, fmtSel.value, false); });
        body.appendChild(go);
        openDialog(t("pfExpTitle"), body);
      }
      function renderPfExportAsk(p, format) {
        var box = $("mktOverlay").querySelector("[data-pf-expask]");
        if (!box) return;
        clear(box);
        if (!S.pf.expAsk) return;
        box.appendChild(el("p", "small warn", t("pfPrivacyExportAsk")));
        var go = el("button", "outline", t("pfExpConfirm"));
        go.setAttribute("type", "button");
        pkey(go, "pf-exp-confirm");
        go.addEventListener("click", function () { doPfExport(p, format, true); });   // 带 confirm 二次确认（挂载记审计计数）
        box.appendChild(go);
      }
      function doPfExport(p, format, confirmed) {
        if (S.pf.expBusy || (format !== "json" && format !== "csv")) return;
        var go = pfDlg("pf-exp-go");
        S.pf.expBusy = true;
        if (go) disableWithReason(go, t("pfSaving"), "pf-exp-go");
        var input = { action: "ledger.export", portfolioId: p.id, format: format };
        if (confirmed) input.confirm = true;
        void callTool("market_action", input).then(function (raw) {
          S.pf.expBusy = false;
          var go2 = pfDlg("pf-exp-go");
          if (go2) enableNoReason(go2);
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err && err.code === "privacy-locked") {
              S.pf.expAsk = true;   // 隐私门：人话确认块替换进对话框，不 toast 轰炸
              renderPfExportAsk(p, format);
              return;
            }
            showToast(errText(err));
            return;
          }
          S.pf.expAsk = false;
          renderPfExportAsk(p, format);
          var box = $("mktOverlay").querySelector("[data-pf-expask]");
          if (box) {
            var ta = el("textarea");
            ta.setAttribute("aria-label", t("pfExpTitle"));
            ta.value = res.data.payload;
            pkey(ta, "pf-exp-payload");
            box.appendChild(ta);
            if (window.zcode && typeof window.zcode.downloadFile === "function") {
              window.zcode.downloadFile({ name: "raxbox-market-portfolio-" + p.id + "." + format,
                content: res.data.payload, mediaType: format === "json" ? "application/json" : "text/csv" });
            }
          }
          showToast(t("exportDone"));
        }).catch(function () {
          S.pf.expBusy = false;
          var go3 = pfDlg("pf-exp-go");
          if (go3) enableNoReason(go3);
          showToast(errText({ code: "bridge" }));
        });
      }
