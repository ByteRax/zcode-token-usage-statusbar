      /* ---------- 详情区 ---------- */
      function buildDetailPane() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-detailpane", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var d = S.snaps.detail;
        if (!S.detail.instrumentId) {
          // 自选页只有「列表回来了且确实为空」才说自选为空：还没回来 / 取数失败 / 有资产没选中，都不下这个结论
          var wk = S.page === "watch" ? S.snaps.watch : null;
          var trulyEmpty = !!(wk && wk.data && Array.isArray(wk.data.items) && !wk.data.items.length);   // 契约：data 非空即 ok
          wrap.appendChild(el("div", "empty", trulyEmpty ? t("watchEmpty") : t("browseHint")));
          return wrap;
        }
        if (!d || !d.data) {
          // R01：换资产/换周期立即置加载态，不残留旧序列
          wrap.appendChild(el("div", "empty", d && d.error ? errText(d.error) : t("loading")));
          return wrap;
        }
        var data = d.data;
        var inst = data.instrument || {};
        var row = rowById(inst.instrumentId) || {};
        var quote = data.quote !== undefined ? data.quote : row.quote;
        // 来源／时间／质量：分节级优先（契约 §1：单一来源的分节才有），没有就取 data 里的报价块（契约 §3.3）。
        // 挂载不给 detail 填分节级这几个字段——此前只读分节级，生产里来源与时间恒为「—」、价格行从不出市况和过期警示。
        var dqFrame = isPlainObj(d.quality) ? d.quality : null;
        var dq = dqFrame || (isPlainObj(data.quality) ? data.quality : null);
        var dsrc = isPlainObj(d.source) && d.source.providerId ? d.source : data.source;
        var dtm = isPlainObj(d.timing) && finite(d.timing.fetchedAt) ? d.timing : (isPlainObj(data.timing) ? data.timing : null);
        var derr = data.error || d.error;
        // 顶行：返回（窄栏）+ 名称/代码 + 星标/铃铛/展开
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeNarrowDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", nameOf(inst.name, S.locale)));
        top.appendChild(el("span", "muted small mono", inst.symbol || ""));
        top.appendChild(el("div", "grow"));
        var star = iconBtn("star", row.watched || data.watched ? t("removeWatch") : t("addWatch"), "favorite");
        if (row.watched || data.watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          void doAction({ action: (row.watched || data.watched) ? "watch.remove" : "watch.add", instrumentId: inst.instrumentId });
        });
        top.appendChild(star);
        var bell = iconBtn("bell", t("createAlert"), "create-alert");
        bell.addEventListener("click", function () { openAlertDialog(inst.instrumentId); });
        top.appendChild(bell);
        var expand = iconBtn("expand", t("sub_overview"), "expand");
        expand.addEventListener("click", function () {
          if (S.layout === "narrow") { S._narrowDetail = true; patchOrRender(true); }
          else showToast(t("browseHint"));
        });
        top.appendChild(expand);
        wrap.appendChild(top);
        // 价格 + 单位；涨跌幅 + 时间/状态文案（R03：data+error 并存 → 报价 + 过期警示）
        var q = quote || {};
        var priceRow = el("div", "flex wrap");
        var price = el("span", "price num", quote ? fmtNum(q.price, inst.precision) : "—");
        priceRow.appendChild(price);
        priceRow.appendChild(el("span", "muted small", q.quoteUnit || inst.quoteUnit || inst.currency || ""));
        wrap.appendChild(priceRow);
        var chgRow = el("div", "flex wrap");
        chgRow.appendChild(el("span", "num" + dirOf(q.changePercent), quote ? fmtPct(q.changePercent) : "—"));
        var stateNote = el("span", "small muted");
        // 过期判定两级取并集：哪一级说是保底数据就按保底说话（宁可多警示，不把过期报价当实时）
        var staleHere = (dqFrame && dqFrame.freshness === "stale") || (isPlainObj(data.quality) && data.quality.freshness === "stale");
        if (staleHere) {
          stateNote.textContent = t("lastGood") + " · " + fmtTime(dtm && dtm.fetchedAt);
          stateNote.classList.add("warn");
        } else if (derr) {
          stateNote.textContent = errText(derr);
          stateNote.classList.add("warn");
        } else {
          // 状态位照实写成文字：延迟／时效未知要标注；市况未知不能只剩一个光秃秃的时间戳
          var fq = dq || {};
          var notes = [];
          if (fq.freshness === "delayed") notes.push(t("frNote_delayed"));
          else if (fq.freshness === "unknown") notes.push(t("frNote_unknown"));
          notes.push(fq.marketStatus && fq.marketStatus !== "unknown" ? mktStatusText(fq.marketStatus)
            : fq.marketStatus === "unknown" ? t("msUnknownNote") : null);
          notes.push(fmtTime(dtm && dtm.fetchedAt));
          stateNote.textContent = notes.filter(Boolean).join(" · ");
        }
        chgRow.appendChild(stateNote);
        wrap.appendChild(chgRow);
        // 今开/最高/最低/昨收（仅真值，缺失「—」）
        var info = el("div", "quote-info");
        [[t("openHigh"), q.open], [t("high"), q.high], [t("low"), q.low], [t("prevClose"), q.previousClose]].forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "small muted", pair[0]));
          cell.appendChild(el("strong", "num", fmtNum(pair[1], inst.precision)));
          info.appendChild(cell);
        });
        wrap.appendChild(info);
        // 周期条（periods[].available===false 禁用并显示原因）
        var chart = data.chart || {};
        var pbar = el("div", "chart-toolbar");
        var periods = Array.isArray(data.periods) ? data.periods : [];
        periods.forEach(function (p) {
          var b = el("button", null, t("period_" + p.id) !== "period_" + p.id ? t("period_" + p.id) : p.id);
          b.setAttribute("type", "button");
          b.setAttribute("data-period", p.id);
          b.setAttribute("data-pkey", "period:" + p.id);
          if (String(p.id) === String(data.period || S.detail.period)) b.classList.add("sel");
          if (p.available === false) {
            b.disabled = true;
            var why = p.reason ? reasonText(p.reason) : t("reason_generic");
            b.title = why;
            b.setAttribute("aria-label", t("period_" + p.id) + " · " + why);
          } else {
            b.addEventListener("click", function () { switchPeriod(p.id); });
          }
          pbar.appendChild(b);
        });
        pbar.appendChild(el("div", "grow"));
        // 指标条：MA/EMA/BOLL 叠加主图；MACD/RSI 独立副图（各自纵轴）；KDJ 只在 K 线模式出现
        ["ma", "ema", "boll", "macd", "rsi"].forEach(function (key) {
          var b = el("button", null, t("ind_" + key));
          b.setAttribute("type", "button");
          b.setAttribute("data-ind", key);
          b.setAttribute("data-pkey", "ind:" + key);
          if (S.detail.indicator === key) b.classList.add("sel");
          b.addEventListener("click", function () { switchIndicator(key); });
          pbar.appendChild(b);
        });
        if (chart.kind === "candle") {
          var kb = el("button", null, t("ind_kdj"));
          kb.setAttribute("type", "button");
          kb.setAttribute("data-ind", "kdj");
          kb.setAttribute("data-pkey", "ind:kdj");
          if (S.detail.indicator === "kdj") kb.classList.add("sel");
          kb.addEventListener("click", function () { switchIndicator("kdj"); });
          pbar.appendChild(kb);
        }
        var noneB = el("button", null, t("ind_none"));
        noneB.setAttribute("type", "button");
        noneB.setAttribute("data-ind", "none");
        noneB.setAttribute("data-pkey", "ind:none");
        if (S.detail.indicator === "none") noneB.classList.add("sel");
        noneB.addEventListener("click", function () { switchIndicator("none"); });
        pbar.appendChild(noneB);
        // 对比（宏观资产不可比：入口直接不给，避免必然失败的请求）
        if (inst.kind !== "macro") {
          var cmpBtn = el("button", S.detail.compare ? "sel" : "", S.detail.compare ? t("cmpClear") : t("cmpBtn"));
          cmpBtn.setAttribute("type", "button");
          cmpBtn.setAttribute("data-tool", "compare");
          pkey(cmpBtn, "compare");
          cmpBtn.addEventListener("click", function () {
            if (S.detail.compare) { S.detail.compare = null; render(); void fetchSection("detail", sectionParams("detail")); }
            else openComparePicker(inst);
          });
          pbar.appendChild(cmpBtn);
        }
        wrap.appendChild(pbar);
        // 图例 + 缩放
        var legend = el("div", "chart-legend");
        var legendText = chart.kind === "candle" ? t("legendCandle")
          : chart.kind === "macro" ? t("legendMacro")
          : chart.kind === "line" ? t("legendLine") : t("legendNone");
        legend.appendChild(el("span", null, legendText));
        if (chart.notes && chart.notes.indexOf("aggregated-from-daily") >= 0) legend.appendChild(el("span", null, t("legendAgg")));
        if (S.detail.indicator !== "none") {
          var indLabel = el("span", null, t("ind_" + S.detail.indicator));
          if (["ma", "ema", "boll"].indexOf(S.detail.indicator) >= 0) indLabel.style.color = "var(--mkt-gold)";
          legend.appendChild(indLabel);
        }
        var chartStale = !!(chart.error && chart.data && chart.data.stale === true);   // 保底图：序列照画＋过期警示
        if (staleHere || chartStale) {
          var lg = el("span", "warn", t("lastGood"));
          legend.appendChild(lg);
        }
        // 对比：ok → 两个资产名与各自区间涨跌；失败 → 可读原因（不画假线）
        var cmp = data.compare;
        if (S.detail.compare && cmp) {
          if (cmp.ok === true) {
            var chgOf = function (pts, k) {
              var first = null, last = null;
              (pts || []).forEach(function (p) { if (finite(p && p[k])) { if (first === null) first = p[k]; last = p[k]; } });
              return first ? (last / first - 1) * 100 : null;
            };
            var ca = chgOf(cmp.points, "a"), cb = chgOf(cmp.points, "b");
            var cmpName = rowById(cmp.instrumentId);
            legend.appendChild(el("span", "num",
              t("cmpActive") + " · " + rowLabel({ name: inst.name, symbol: inst.symbol, instrumentId: inst.instrumentId }) + " " + fmtPct(ca) +
              " / " + (cmpName ? rowLabel(cmpName) : cmp.instrumentId) + " " + fmtPct(cb)));
          } else {
            legend.appendChild(el("span", "warn", t("cmpActive") + " · " + reasonText(cmp.reason)));
          }
        }
        // 缺口 / 复权 / 历史深度如实标注（PRODUCT §B「历史深度、复权和缺口明确」）：线图的缺口数按绘制同一条判据数
        var chartPts = validPoints(chart.points);
        var chartBars = validBars(chart.bars);
        var candlesHere = Array.isArray(chart.bars) && chart.bars.length > 0;
        if (!candlesHere && chartPts.length > 1) {
          var gapN = splitSegments(chartPts).length - 1;
          if (gapN > 0) legend.appendChild(el("span", "warn", tf("legendGaps", gapN)));
          if (chartPts.length) legend.appendChild(el("span", null, tf("legendDepthPts", chartPts.length)));
        } else if (candlesHere && chartBars.length) {
          legend.appendChild(el("span", null, t("legendAdj") + " " + adjText(chart.adjustment)));
          legend.appendChild(el("span", null, tf(chartBars.length === 1 ? "legendDepthBarsOne" : "legendDepthBars", chartBars.length, fmtDate(chartBars[0].timestamp), fmtDate(chartBars[chartBars.length - 1].timestamp))));
        }
        legend.appendChild(el("div", "grow"));
        if (chartPts.length || chartBars.length) legend.appendChild(buildViewControls(chartPts, chartBars));
        wrap.appendChild(legend);
        // Canvas 主图（R01：换资产/周期时上方已置空态；此处只在有真实序列时绘制）。
        // 保底图：chart.error 非空且 points/bars 仍在 → 照画（chart.data 只是 {stale:true} 标记，R03/B5）
        var box = el("div", "chartbox");
        var chartErr = chart.error;
        var hasSeries = !!chart && ((Array.isArray(chart.points) && chart.points.length) || (Array.isArray(chart.bars) && chart.bars.length));
        var cmpBlock = data.compare || null;
        var cmpOk = !!(S.detail.compare && cmpBlock && cmpBlock.ok === true && Array.isArray(cmpBlock.points) && cmpBlock.points.length);
        if (!hasSeries && chartErr) {
          box.appendChild(el("div", "empty", t("chartErr") + " · " + errText(chartErr)));
        } else if (!hasSeries) {
          box.appendChild(el("div", "empty", t("chartEmpty")));
        } else if (cmpOk) {
          // 对比归一化：baseTimestamp 归一到 100，两条线同一纵轴（当前=实线、对比=虚线）
          var cvc = el("canvas", "chart");
          cvc.setAttribute("role", "img");
          cvc.setAttribute("aria-label", t("cmpActive") + " " + nameOf(inst.name, S.locale));
          cvc.setAttribute("tabindex", "0");
          cvc.setAttribute("data-pkey", "chart");
          bindChartKeys(cvc, (cmpBlock.points || []).length, null, null);   // 对比图：平移 / 缩放 / 重置同一套按键（无取样游标）
          box.appendChild(cvc);
          drawWhenLaidOut(cvc, function () { drawCompareChart(cvc, cmpBlock, inst); });
        } else {
          var cv = el("canvas", "chart");
          cv.setAttribute("role", "img");
          cv.setAttribute("aria-label", nameOf(inst.name, S.locale) + " " + (t("period_" + data.period) || data.period));
          cv.setAttribute("tabindex", "0");
          cv.setAttribute("data-pkey", "chart");   // 缩放/平移重渲后焦点回到画布，键盘可以连续操作
          box.appendChild(cv);
          var xhair = el("div", "mkt-xhair");
          var xlabel = el("div", "mkt-xlabel");
          box.appendChild(xhair);
          box.appendChild(xlabel);
          var xc = bindCrosshair(box, cv, xhair, xlabel, chart, inst.precision);   // 悬停取样 + 键盘取样/平移（画布可聚焦）
          drawWhenLaidOut(cv, function () {
            drawMainChart(cv, chart, { indicator: S.detail.indicator, precision: inst.precision });
            if (xc) xc.show();   // 重建画布后，键盘游标若仍在窗口内则原位恢复
          });
          // 副图：MACD/RSI（任意模式）与 KDJ（仅 K 线）各自独立纵轴，不与主图共用刻度
          var inds = chart.indicators || {};
          var subKey = S.detail.indicator === "macd" && inds.macd ? "macd"
            : S.detail.indicator === "rsi" && Array.isArray(inds.rsi) ? "rsi"
            : S.detail.indicator === "kdj" && chart.kind === "candle" && inds.kdj ? "kdj" : null;
          if (subKey) {
            var subBox = el("div", "chartbox");
            var subCv = el("canvas", "chart-sub");
            subCv.setAttribute("role", "img");
            subCv.setAttribute("aria-label", t("ind_" + subKey));
            subBox.appendChild(subCv);
            var subLegend = el("div", "sub-legend");
            subLegend.appendChild(el("span", "small muted", t("ind_" + subKey)));
            subLegend.appendChild(el("span", "num tiny muted", subLegendText(subKey, inds[subKey])));
            subBox.appendChild(subLegend);
            wrap.appendChild(subBox);
            drawWhenLaidOut(subCv, function () { drawSubChart(subCv, subKey, inds[subKey], inst.precision); });
          }
        }
        wrap.appendChild(box);
        // 来源 · 时间 · 状态行（逐资产真值；保底带 stale 警示 —— R02/R03）
        var srcLine = el("div", "small muted flex wrap src-line");
        var srcName = dsrc && dsrc.providerId ? sourceName(dsrc.providerId) : "—";
        srcLine.appendChild(el("span", null, t("srcTime") + " " + srcName));
        srcLine.appendChild(el("span", "mono", fmtTimeSec(dtm && dtm.fetchedAt)));
        srcLine.appendChild(el("div", "grow"));
        var freshTag = el("span", null,
          (dq ? (t("fr_" + (dq.freshness || "unknown")) !== "fr_" + (dq.freshness || "unknown") ? t("fr_" + (dq.freshness || "unknown")) : (dq.freshness || "")) : ""));
        freshTag.setAttribute("data-src-fresh", "");
        srcLine.appendChild(freshTag);
        wrap.appendChild(srcLine);
        // 子导航 + 概览事实格 / 相关资产
        wrap.appendChild(buildSubNav());
        wrap.appendChild(buildSubBody(data, inst));
        return wrap;
      }
      // 引擎的状态名有三种写法与词典键不同（午休是 break，盘前盘后带 -market）：先归到词典键，没词条的码照原样显示
      // 熔断状态码 → 人话：引擎取值是 closed / open / half-open / frozen-*（带连字符），词典键用下划线；没词条的码照原样显示
      function circuitStateText(state) {
        var s = String(state || "");
        var key = "c_" + s.replace(/-/g, "_");
        return t(key) !== key ? t(key) : s;
      }
      // 门的结论码 → 人话（诊断页数据源行、资讯来源下拉）：与设置页同一批码、同一份词条；没词条的码照原样显示
      function gateText(code) {
        var k = "gate_" + code;
        return t(k) !== k ? t(k) : String(code);
      }
      function mktStatusText(ms) {
        var s = String(ms == null ? "" : ms);
        var key = s === "break" ? "ms_lunch" : s === "pre-market" ? "ms_pre" : s === "post-market" ? "ms_post" : "ms_" + s;
        return t(key) !== key ? t(key) : s;
      }
      function sourceName(pid) {
        return S.sourceNames[pid] || pid;
      }
      function activeIndicator() {
        return ["ma", "ema", "boll", "macd", "rsi", "kdj"].indexOf(S.detail.indicator) >= 0 ? S.detail.indicator : null;
      }
      function selectInstrument(id) {
        if (S.detail.instrumentId === id) {
          if (S.layout === "narrow") { S._narrowDetail = true; patchOrRender(true); }
          return;
        }
        S.detail.instrumentId = id;
        resetView(false);
        S.detail.sub = "overview";
        S.detail.compare = null;   // 换资产：对比意图一并作废（图与资产绑定，R01）
        S._narrowDetail = true;
        S.snaps.detail = null;   // 旧资产快照立即失效（R01）
        clearChartCanvas();      // 立即停绘旧序列（R01）
        render();
        void fetchSection("detail", sectionParams("detail"));
        sendVisibility();
      }
      function closeNarrowDetail() {
        S._narrowDetail = false;
        patchOrRender(true);
      }
      function clearChartCanvas() {
        var cv = $("mktContent").querySelector("canvas.chart");
        if (cv && cv.getContext) {
          var ctx = cv.getContext("2d");
          if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, cv.width || 1, cv.height || 1);
        }
      }
      function switchPeriod(p) {
        if (S.detail.period === p) return;
        S.detail.period = p;
        resetView(false);
        if (p !== "1d" && p !== "1w" && p !== "1M" && S.detail.indicator === "kdj") S.detail.indicator = "ma";   // KDJ 只对 K 线有意义
        S.snaps.detail = null;   // 旧周期快照立即失效（R01）
        clearChartCanvas();
        patchOrRender(true);
        void fetchSection("detail", sectionParams("detail"));
        sendVisibility();
      }
      function switchIndicator(ind) {
        S.detail.indicator = ind;
        patchOrRender(true);
        void fetchSection("detail", sectionParams("detail"));
      }
      function buildSubNav() {
        var nav = el("div", "subnav");
        ["overview", "related", "news", "events"].forEach(function (sub) {
          var b = el("button", null, t("sub_" + sub));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "sub:" + sub);
          if (S.detail.sub === sub) b.classList.add("sub-active");
          b.addEventListener("click", function () { S.detail.sub = sub; patchOrRender(true); });
          nav.appendChild(b);
        });
        return nav;
      }
      function buildSubBody(data, inst) {
        var body = el("div");
        if (S.detail.sub === "related") {
          var grid = el("div", "fact-grid");
          var rel = Array.isArray(data.related) ? data.related : [];
          if (!rel.length) grid.appendChild(el("div", "muted", t("noRelated")));
          rel.slice(0, 8).forEach(function (r) {
            var b = el("button", "outline");
            b.setAttribute("type", "button");
            b.setAttribute("data-asset-select", r.instrumentId);   // R01：相关资产点击可切换
            pkey(b, "related:" + r.instrumentId);
            b.appendChild(el("div", null, nameOf(r.name, S.locale)));
            b.appendChild(el("div", "tiny muted mono", r.symbol || ""));
            b.addEventListener("click", function () { selectInstrument(r.instrumentId); });
            grid.appendChild(b);
          });
          body.appendChild(grid);
          return body;
        }
        if (S.detail.sub === "news") return detailNewsSub(body);
        if (S.detail.sub === "events") return detailEventsSub(body, inst);
        // 概览事实格（观察区间/区间变化/市场状态/数据质量/计价单位/资产类别）
        var stats = data.chart && data.chart.stats ? data.chart.stats : {};
        var q = data.quality || {};
        var facts = el("div", "fact-grid");
        var winLabel = "—";
        if (finite(stats.high) && finite(stats.low)) winLabel = fmtNum(stats.low, inst.precision) + " – " + fmtNum(stats.high, inst.precision);
        var rows = [
          [t("factWindow"), winLabel],
          [t("factChange"), el("span", "num" + dirOf(stats.changePercent), fmtPct(stats.changePercent)).textContent ? fmtPct(stats.changePercent) : "—"],
          [t("factMkt"), mktStatusText(q.marketStatus || "unknown")],
          [t("factQuality"), qualityText(q)],
          [t("factUnit"), data.instrument ? (data.instrument.quoteUnit || data.instrument.currency || "—") : "—"],
          [t("factClass"), kindText(data.instrument)]
        ];
        rows.forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "small muted", pair[0]));
          var strong = el("strong", "num", pair[1]);
          cell.appendChild(strong);
          facts.appendChild(cell);
        });
        body.appendChild(facts);
        // 宏观资产摘录：观察日/前值/变化/频率/修订如实（revisions 恒 not-available，契约 §3.3）
        var macro = data.macro;
        if (macro) {
          body.appendChild(el("h3", null, t("legendMacro")));
          var mf = el("div", "fact-grid");
          [
            [t("macroObs"), macro.observationDate || "—"],
            [t("macroChange"), (macro.change == null || !finite(macro.change)) ? "—" : (macro.change > 0 ? "+" : "") + macro.change],
            [t("previous"), macro.previous == null ? "—" : String(macro.previous)],
            [t("macroFreq"), macro.frequency || "—"],
            [t("macroRev"), t("macroRevNA")],
            [t("factUnit"), macro.unit || data.instrument.quoteUnit || "—"]
          ].forEach(function (pair) {
            var cell = el("div");
            cell.appendChild(el("span", "small muted", pair[0]));
            cell.appendChild(el("strong", "num", pair[1]));
            mf.appendChild(cell);
          });
          body.appendChild(mf);
        }
        if (inst.kind === "macro") {
          var curveBtn = el("button", "outline", t("curveEntry"));
          curveBtn.setAttribute("type", "button");
          curveBtn.setAttribute("data-tool", "curve");
          pkey(curveBtn, "curve");
          curveBtn.addEventListener("click", openCurve);
          body.appendChild(curveBtn);
        }
        return body;
      }
      // 详情子页 · 资讯：rail.news 或 news 分节里 relevant 的条目（取不到就如实空态，契约 B6）
      function detailNewsSub(body) {
        var railSnap = S.snaps.rail;
        var railItems = railSnap && railSnap.data && railSnap.data.news && railSnap.data.news.data &&
          Array.isArray(railSnap.data.news.data.items) ? railSnap.data.news.data.items : [];
        var newsSnap = S.snaps.news;
        var newsItems = newsSnap && newsSnap.data && Array.isArray(newsSnap.data.items) ? newsSnap.data.items : [];
        var items = railItems.length ? railItems : newsItems.filter(function (n) { return n.relevant === true; });
        if (!items.length) {
          body.appendChild(el("div", "empty", t("subNewsEmpty")));
          return body;
        }
        items.slice(0, 6).forEach(function (n) {
          var box = el("div", "rail-item");
          box.appendChild(el("span", "small muted", fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "") +
            (n.official ? " · " + t("newsOfficial") : "")));
          box.appendChild(el("b", null, n.title || ""));
          if (n.summary) box.appendChild(el("div", "small muted", n.summary));
          if (n.safeUrl) box.appendChild(newsLinkBtn(n.safeUrl));
          body.appendChild(box);
        });
        return body;
      }
      // 详情子页 · 事件：calendar 分节里与该资产相关国家的事件（规则可解释：国家 = 资产 region 或交易所）
      function detailEventsSub(body, inst) {
        body.appendChild(el("div", "tiny muted", t("subEventsRule")));
        if (!S.snaps.calendar) {
          void fetchSection("calendar", sectionParams("calendar"));   // 懒拉整窗事件（快照，非筛选请求）
          body.appendChild(el("div", "empty", t("loading")));
          return body;
        }
        var snap = S.snaps.calendar;
        var events = snap.data && Array.isArray(snap.data.events) ? snap.data.events : [];
        var region = String(inst.region || "").toUpperCase();
        var exch = String(inst.exchange || "").toUpperCase();
        var mine = events.filter(function (e) {
          var c = String(e.country || "").toUpperCase();
          return (region && c === region) || (exch && c === exch);
        });
        if (!mine.length) {
          body.appendChild(el("div", "empty", t("subEventsEmpty")));
          return body;
        }
        mine.slice(0, 8).forEach(function (e) {
          body.appendChild(calendarEventRow(e, true));
        });
        return body;
      }
      function qualityText(q) {
        var s = q.status && t("q_" + q.status) !== "q_" + q.status ? t("q_" + q.status) : (q.status || "");
        var f = q.freshness && t("fr_" + q.freshness) !== "fr_" + q.freshness ? t("fr_" + q.freshness) : (q.freshness || "");
        return [s, f].filter(Boolean).join(" · ") || "—";
      }
      function kindText(inst) {
        if (!inst) return "—";
        var g = inst.group || inst.kind || "";
        var map = { index: "指数", equity: "股票", etf: "ETF", sector: "板块", commodity: "商品", futures: "期货", fx: "外汇", crypto: "加密", macro: "宏观" };
        var mapEn = { index: "Index", equity: "Equity", etf: "ETF", sector: "Sector", commodity: "Commodity", futures: "Futures", fx: "FX", crypto: "Crypto", macro: "Macro" };
        return (isZh(S.locale) ? map[g] : mapEn[g]) || g || "—";
      }

