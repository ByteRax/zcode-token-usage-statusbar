      /* ---------- 数据中心页（dataCenter 一级页；契约增补 §3/LK-06） ----------
         本期 lhb（龙虎榜）/dazong（大宗）两卡可用（S1 冒烟 PASS、逐子列表准入）；其余六类
         禁用＋人话原因「该列表数据源未开放」——不隐藏、不放假按钮。日期必填（缺省最近交易日
         由分节快照回读，可改）；无数据 / 失败 / 未开放三态分开；来源行＝数据源署名＋披露日期。 */
      S.dc = { list: "lhb", date: null, dateCleared: false, offset: 0, limit: 20 };
      var DC_LISTS = ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"];
      var DC_OPEN = { lhb: true, dazong: true };   // 准入按子列表独立（契约增补 §2 disclosure.list）
      function dcRefetch(resetOffset) {
        if (resetOffset) S.dc.offset = 0;
        if (S.dc.dateCleared) return;   // 日期必填：清空后未选有效日期不发请求
        dropStaleIntent("dataCenter");
        render();
        void fetchSection("dataCenter", sectionParams("dataCenter"));
        sendVisibility();
      }
      function renderDataCenter(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var snap = S.snaps.dataCenter;
        // 缺省日期：分节快照回读最近交易日（只补缺省，不改用户已选值）
        if (snap && snap.data && typeof snap.data.date === "string" && snap.data.date && !S.dc.date && !S.dc.dateCleared) {
          S.dc.date = snap.data.date;
        }
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("dcTitle")));
        page.appendChild(head);
        // 类型选择：两卡可用、六卡禁用带原因（disableWithReason：title 给鼠标、#mktNotes 锚给读屏）
        var types = el("div", "chips");
        types.setAttribute("data-dc-types", "");
        DC_LISTS.forEach(function (id) {
          var b = el("button", S.dc.list === id ? "sel" : "", t("dcList_" + id));
          b.setAttribute("type", "button");
          b.setAttribute("data-dc-list", id);
          b.setAttribute("data-pkey", "dc-list:" + id);
          if (!DC_OPEN[id]) {
            disableWithReason(b, t("dcListClosed"), "dc-list-off:" + id);
          } else {
            b.addEventListener("click", function () {
              if (S.dc.list === id) return;
              S.dc.list = id;
              S.dc.offset = 0;
              S.dc.date = null;          // 换列表：日期缺省按新列表回读（各列表交易日独立）
              S.dc.dateCleared = false;
              S.snaps.dataCenter = null; // 旧列表的帧立即撤下（R05）
              dcRefetch(true);
            });
          }
          types.appendChild(b);
        });
        page.appendChild(types);
        // 日期行（必填；缺省最近交易日但必须可改）
        var bar = el("div", "topline");
        bar.appendChild(el("label", "small muted", t("dcDate")));
        var dIn = el("input");
        dIn.setAttribute("type", "date");
        dIn.setAttribute("aria-label", t("dcDate"));
        dIn.value = S.dc.date || "";
        pkey(dIn, "dc-date");
        dIn.addEventListener("change", function () {
          var v = String(dIn.value || "").trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
            S.dc.date = null;
            S.dc.dateCleared = true;   // 清空/无效：只提示必填，不发请求
            render();
            return;
          }
          if (v === S.dc.date) return;
          S.dc.date = v;
          S.dc.dateCleared = false;
          dcRefetch(true);
        });
        bar.appendChild(dIn);
        if (S.dc.dateCleared || !S.dc.date) bar.appendChild(el("span", "tiny warn", t("dcDateNeed")));
        page.appendChild(bar);
        // 三态分开：加载 / 失败（错误文案走词典）/ 无数据（这是数据，不是错误）
        if (!snap) {
          page.appendChild(el("div", "empty", t("loading")));
          content.appendChild(page);
          return;
        }
        if (snap.ok === false && !snap.data) {
          page.appendChild(el("div", "empty", fundSectionErr(snap.error)));
          content.appendChild(page);
          return;
        }
        var d = snap.data || {};
        var rows = Array.isArray(d.rows) ? d.rows : [];
        if (!rows.length) {
          page.appendChild(el("div", "empty", t("dcEmpty")));
          appendDcSources(page, d);
          content.appendChild(page);
          return;
        }
        page.appendChild(dcTable(rows));
        appendDcSources(page, d);
        page.appendChild(dcPager(d));
        content.appendChild(page);
      }
      // 表格：列按分节 rows 字段（契约增补 §3；行形状 S6 逐型冻结前按实到字段渲染，不猜键名）
      // 列头：认识的字段走词典，缺词条的字段名原样显示（底契约 §7.19 同一口径）
      function dcColumns(rows) {
        var cols = [];
        var seen = {};
        rows.forEach(function (r) {
          Object.keys(r || {}).forEach(function (k) {
            if (!seen[k]) { seen[k] = true; cols.push(k); }
          });
        });
        return cols;
      }
      function dcColLabel(k) {
        var key = "dcf_" + k;
        return t(key) !== key ? t(key) : k;
      }
      function dcCell(k, v) {
        if (v === null || v === undefined || v === "") return "—";
        if (finite(v)) return /(Rate|Ratio|_RATE|_RATIO)$/.test(k) ? fmtPct(v) : fmtNum(v, 2);   // A6b：camelCase 契约键与上游 UPPER 键都认
        var str = String(v);
        if (k === "date") return str.slice(0, 10);   // A6b：上游给 "YYYY-MM-DD 00:00:00"，只显日期段（整段换行撑高行）
        return str;
      }
      function dcTable(rows) {
        var box = el("div");
        box.setAttribute("data-dc-table", "");
        var cols = dcColumns(rows);
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        cols.forEach(function (k) { tr.appendChild(el("th", null, dcColLabel(k))); });
        tbl.appendChild(tr);
        rows.forEach(function (r, i) {
          var row = el("tr");
          row.setAttribute("data-dc-row", String(i));
          cols.forEach(function (k) {
            row.appendChild(el("td", "num", dcCell(k, r ? r[k] : null)));
          });
          tbl.appendChild(row);
        });
        box.appendChild(tbl);
        return box;
      }
      // 来源行：数据源署名（走 meta.sourceNames 词条，缺了原样）+ 披露日期
      function appendDcSources(page, d) {
        var line = el("div", "small muted flex wrap src-line");
        var srcs = Array.isArray(d.sources) ? d.sources : [];
        if (srcs.length) {
          line.appendChild(el("span", null, t("srcTime") + " " + srcs.map(function (s) { return sourceName(s); }).join(" · ")));
        }
        if (d.date) line.appendChild(el("span", "mono", String(d.date)));
        if (typeof d.coverage === "string" && d.coverage) {
          var covKey = "dcCov_" + d.coverage;
          line.appendChild(el("span", null, t(covKey) !== covKey ? t(covKey) : d.coverage));
        }
        if (line.children.length) page.appendChild(line);
      }
      // 分页：上一页/下一页 + total（契约增补 §3 page{offset,limit,total}；到头禁用并说明）
      function dcPager(d) {
        var pg = isPlainObj(d.page) ? d.page : {};
        var total = finite(pg.total) ? pg.total : 0;
        var off = finite(pg.offset) ? pg.offset : S.dc.offset;
        var lim = finite(pg.limit) ? pg.limit : S.dc.limit;
        var bar = el("div", "topline");
        var prev = el("button", "outline", t("dcPrev"));
        prev.setAttribute("type", "button");
        pkey(prev, "dc-prev");
        if (off > 0) prev.addEventListener("click", function () { S.dc.offset = Math.max(0, off - lim); dcRefetch(false); });
        else disableWithReason(prev, t("dcFirstPage"), "dc-page-first");
        bar.appendChild(prev);
        bar.appendChild(el("span", "small muted num", tf("dcPageInfo", Math.floor(off / lim) + 1, Math.max(1, Math.ceil(total / lim)), total)));
        var next = el("button", "outline", t("dcNext"));
        next.setAttribute("type", "button");
        pkey(next, "dc-next");
        if (off + lim < total) next.addEventListener("click", function () { S.dc.offset = off + lim; dcRefetch(false); });
        else disableWithReason(next, t("dcLastPage"), "dc-page-last");
        bar.appendChild(next);
        return bar;
      }

