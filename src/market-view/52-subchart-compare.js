      // 取样十字线：悬停与键盘共用一个游标（S.detail.sample＝序列里的绝对下标，数据刷新后仍在窗口内就原位恢复）。
      // 鼠标按绘图区（扣掉左右留白）换算下标；画布聚焦后 ← → 移动游标，Shift+← → 平移，+/- 缩放，0/Home 重置，Esc 收起游标。
      // 返回 { show }：画布重建后由调用方恢复游标。聚合周/月K 的悬停标注带「N 日」，不足整周的桶一眼可辨。
      function bindCrosshair(box, cv, xhair, xlabel, chart, precision) {
        var candles = Array.isArray(chart.bars) && chart.bars.length;
        var all = candles ? validBars(chart.bars) : validPoints(chart.points);
        if (!all.length) return null;
        var PAD_L = 4, PAD_R = 58;
        var win = chartWindow(all.length);
        var shown = all.slice(win.start, win.end);
        function hide() { xhair.style.display = "none"; xlabel.style.display = "none"; }
        function show() {
          var s = S.detail.sample;
          if (s == null || s < win.start || s >= win.end) { hide(); return; }
          var width = cv.clientWidth || 640;
          var pct = 100 * (PAD_L + (width - PAD_L - PAD_R) * ((s - win.start + 0.5) / shown.length)) / width;
          xhair.style.left = pct + "%";
          xhair.style.display = "block";
          xlabel.style.left = pct + "%";
          xlabel.style.display = "block";
          clear(xlabel);
          var p = all[s];
          var text = candles
            ? fmtDate(p.timestamp) + " O " + fmtNum(p.open, precision) + " H " + fmtNum(p.high, precision) + " L " + fmtNum(p.low, precision) + " C " + fmtNum(p.close, precision) +
              (p.partial === true ? " · " + t("partialBar") : "") +
              (finite(p.barCount) && p.barCount > 1 ? " · " + tf("barDays", p.barCount) : "")
            : fmtTime(p.timestamp) + "  " + fmtNum(p.price, precision);
          xlabel.appendChild(el("span", null, text));
        }
        box.addEventListener("mousemove", function (ev) {
          var rect = null;
          try { rect = box.getBoundingClientRect(); } catch (e) { return; }
          if (!rect || !rect.width) return;
          var frac = (ev.clientX - rect.left - PAD_L) / (rect.width - PAD_L - PAD_R);
          if (!finite(frac)) return;
          frac = Math.max(0, Math.min(1, frac));
          S.detail.sample = win.start + Math.min(shown.length - 1, Math.floor(frac * shown.length));
          S.detail.sampleKey = false;
          show();
        });
        box.addEventListener("mouseleave", function () {
          if (!S.detail.sampleKey) { S.detail.sample = null; hide(); }   // 键盘放下的游标不被路过的鼠标带走
        });
        bindChartKeys(cv, all.length, show, hide);
        cv.addEventListener("blur", function () {
          if (S.detail.sampleKey) { S.detail.sample = null; hide(); }   // 焦点离开画布，键盘游标收起
        });
        return { show: show };
      }
      // 画布键盘：← → 取样（有游标时）、Shift+← → 平移、+/- 缩放、0/Home 重置、Esc 收起。主图与对比图共用。
      function bindChartKeys(cv, allCount, show, hide) {
        cv.addEventListener("keydown", function (ev) {
          var k = ev && ev.key;
          var handled = true;
          var win = chartWindow(allCount);
          var step = Math.max(1, Math.floor(win.len / 4));
          if (k === "ArrowLeft" || k === "ArrowRight") {
            var dir = k === "ArrowLeft" ? -1 : 1;
            if (ev.shiftKey) panBy(-dir * step, allCount);
            else if (!show) handled = false;   // 对比图没有取样游标：不按 Shift 的方向键交还浏览器
            else {
              // 游标不在窗口内（刚聚焦、或平移后落在窗外）：从窗口边缘起步；之后每按一次移一根
              var s = S.detail.sample;
              if (s == null || s < win.start || s >= win.end) S.detail.sample = dir < 0 ? win.end - 1 : win.start;
              else S.detail.sample = Math.max(win.start, Math.min(win.end - 1, s + dir));
              S.detail.sampleKey = true;
              show();
            }
          } else if (k === "+" || k === "=") zoomStep(1, allCount);
          else if (k === "-" || k === "_") zoomStep(-1, allCount);
          else if (k === "0" || k === "Home") resetView();
          else if (k === "Escape") { if (show) { S.detail.sample = null; hide(); } else handled = false; }
          else handled = false;
          if (handled && ev.preventDefault) ev.preventDefault();
        });
      }

      /* ---------- 指标副图（MACD/RSI/KDJ：各自独立纵轴，不与主图共用刻度 —— B1） ---------- */
      function subLegendText(kind, ind) {
        function last(arr) {
          if (!Array.isArray(arr)) return null;
          for (var i = arr.length - 1; i >= 0; i--) if (finite(arr[i])) return arr[i];
          return null;
        }
        if (kind === "macd") {
          return "DIF " + fmtNum(last(ind.dif), 3) + " · DEA " + fmtNum(last(ind.dea), 3) + " · HIST " + fmtNum(last(ind.hist), 3);
        }
        if (kind === "rsi") {
          var v = last(ind);
          return v == null ? "—" : fmtNum(v, 1);
        }
        return "K " + fmtNum(last(ind.k), 2) + " · D " + fmtNum(last(ind.d), 2) + " · J " + fmtNum(last(ind.j), 2);
      }
      function drawSubChart(cv, kind, ind, precision) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 8, padB = 14;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var cols = [];
        var lo = Infinity, hi = -Infinity;
        function scan(v) { if (finite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        if (kind === "macd") cols = [[ind.dif, "line"], [ind.dea, "line"], [ind.hist, "bar"]];
        else if (kind === "rsi") cols = [[ind, "line"]];
        else cols = [[ind.k, "line"], [ind.d, "line"], [ind.j, "line"]];
        var nAll = 0;
        cols.forEach(function (c) { if (Array.isArray(c[0])) nAll = Math.max(nAll, c[0].length); });
        if (!nAll) return;
        var win = chartWindow(nAll);
        cols = cols.map(function (c) { return [sliceWin(c[0], win), c[1]]; });   // 与主图同一窗口，上下逐根对齐
        var n = win.len;
        if (kind === "rsi") { lo = 0; hi = 100; }
        else cols.forEach(function (c) { c[0].forEach(scan); });   // 纵轴按可见窗口定标（放大到一段时不再被窗外极值压扁）
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (kind === "macd") {   // 零轴对称，柱与线共用同一独立纵轴
          var m = Math.max(Math.abs(lo), Math.abs(hi));
          lo = -m || -1; hi = m || 1;
        }
        if (hi === lo) { hi += 1; lo -= 1; }
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * ((i + 0.5) / n); }
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        // 独立纵轴刻度（MACD 含零轴；RSI 固定 0/50/100；KDJ 取数据范围）
        var ticks = kind === "rsi" ? [0, 50, 100] : kind === "macd" ? [hi, 0, lo] : [hi, (hi + lo) / 2, lo];
        ticks.forEach(function (tv) {
          var ty = Y(tv);
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, ty);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, ty);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(tv, precision), padL + plotW + 6, ty + F.fs / 2 - 2);
          }
        });
        var gold = cssVar("--mkt-gold"), accent = cssVar("--mkt-accent"), muted = cssVar("--mkt-muted");
        var lineColors = [gold || "", accent || "", muted || ""];
        cols.forEach(function (c, ci) {
          var arr = c[0];
          if (!Array.isArray(arr)) return;
          if (c[1] === "bar") {
            arr.forEach(function (v, i) {
              if (!finite(v)) return;
              ctx.fillStyle = v >= 0 ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
              var x = X(i), y0 = Y(0), y1 = Y(v);
              if (ctx.fillRect) ctx.fillRect(x - Math.max(1, plotW / n * 0.3), Math.min(y0, y1), Math.max(2, plotW / n * 0.6), Math.max(1, Math.abs(y1 - y0)));
            });
          } else {
            ctx.strokeStyle = lineColors[ci % lineColors.length] || "";
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.2;
            if (ctx.beginPath) {
              ctx.beginPath();
              var opened = false;
              arr.forEach(function (v, i) {
                if (!finite(v)) { opened = false; return; }   // warm-up 的 null 断线，不插假点
                var x = X(i), y = Y(v);
                if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.stroke) ctx.stroke();
            }
          }
        });
      }
      /* ---------- 对比归一化（B3）：baseTimestamp 归一到 100，双线同轴 ---------- */
      function drawCompareChart(cv, cmp, inst) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var pts = (cmp.points || []).filter(function (p) { return p && finite(p.a) && finite(p.b) && finite(p.timestamp); });
        if (!pts.length) return;
        var cwin = chartWindow(pts.length);   // 对比图与主图同一缩放比例（两条线始终同一窗口）
        pts = pts.slice(cwin.start, cwin.end);
        if (pts.length < 2) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 10, padB = 24;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) {
          if (p.a < lo) lo = p.a; if (p.a > hi) hi = p.a;
          if (p.b < lo) lo = p.b; if (p.b > hi) hi = p.b;
        });
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.06;
        lo -= pad; hi += pad;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * ((i + 0.5) / pts.length); }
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
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(gv, 1), padL + plotW + 6, gy + F.fs / 2 - 2);
          }
        }
        // 100 基准虚线
        if (100 >= lo && 100 <= hi) {
          ctx.strokeStyle = cssVar("--mkt-muted") || "";
          if (ctx.setLineDash) ctx.setLineDash([4, 3]);
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, Y(100));
            if (ctx.lineTo) ctx.lineTo(padL + plotW, Y(100));
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        function drawLine(key, color, dashed) {
          ctx.strokeStyle = color;
          if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.6;
          if (ctx.setLineDash) ctx.setLineDash(dashed ? [5, 4] : []);
          if (ctx.beginPath) {
            ctx.beginPath();
            pts.forEach(function (p, i) {
              var x = X(i), y = Y(p[key]);
              if (i === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
              else if (ctx.lineTo) ctx.lineTo(x, y);
            });
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        drawLine("a", cssVar("--mkt-accent") || "", false);   // 当前资产：实线
        drawLine("b", cssVar("--mkt-gold") || "", true);      // 对比资产：虚线（对比色）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          for (var k2 = 0; k2 < 5; k2++) {
            var idx = Math.round((pts.length - 1) * k2 / 4);
            var tx = X(idx);
            tx = Math.max(padL + 14, Math.min(padL + plotW - 14, tx));
            ctx.fillText(fmtTime(pts[idx].timestamp), tx, h - 8);
          }
        }
      }
      // 对比资产选择（quotable:false 的行禁用并说明 —— B3）
      function openComparePicker(inst) {
        var pool = [];
        var seen = {};
        [["market"], ["watch"]].forEach(function (k) {
          var snap = S.snaps[k[0]];
          var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
          items.forEach(function (r) {
            if (!seen[r.instrumentId] && r.instrumentId !== inst.instrumentId && r.kind !== "macro") {
              seen[r.instrumentId] = true;
              pool.push(r);
            }
          });
        });
        (Array.isArray(inst.relatedHint) ? inst.relatedHint : []).forEach(function (r) {
          if (!seen[r.instrumentId]) { seen[r.instrumentId] = true; pool.push(r); }
        });
        var body = el("div");
        var listEl = el("div", "results");
        if (!pool.length) body.appendChild(el("div", "empty", t("noRelated")));
        pool.slice(0, 24).forEach(function (r) {
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-asset-select", r.instrumentId);
          pkey(main, "cmp-pick:" + r.instrumentId);
          main.style.textAlign = "left";
          main.appendChild(el("span", null, rowLabel(r)));
          main.appendChild(el("span", "small muted mono", " " + (r.symbol || r.instrumentId)));
          var pick = function () {
            S.detail.compare = r.instrumentId;
            closeOverlays();
            S.snaps.detail = null;   // 新 compare＝新 queryKey，旧回包按 R01 丢弃
            render();
            void fetchSection("detail", sectionParams("detail"));
          };
          if (r.quotable === false) disableWithReason(main, t("cmpNotQuotable"), "cmp:" + r.instrumentId);
          else main.addEventListener("click", pick);
          line.appendChild(main);
          body.appendChild(line);
        });
        openDialog(t("cmpTitle"), body);
      }

