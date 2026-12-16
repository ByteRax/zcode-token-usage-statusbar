      /* ---------- 宏观收益率曲线（契约 §3.9；入口＝市场页「宏观」芯片下与宏观详情） ---------- */
      function openCurve() {
        S.curveOpen = true;
        patchOrRender(true);
        void fetchSection("macro", sectionParams("macro"));
        sendVisibility();
      }
      function renderCurve(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        var back = el("button", "outline", "‹ " + t("nav_market"));
        back.setAttribute("type", "button");
        back.setAttribute("data-tool", "curve-back");
        pkey(back, "curve-back");
        back.addEventListener("click", function () { S.curveOpen = false; patchOrRender(true); });
        head.appendChild(back);
        head.appendChild(el("h2", "grow", t("curveTitle")));
        var refreshB = el("button", "outline", t("refresh"));
        refreshB.setAttribute("type", "button");
        refreshB.setAttribute("data-tool", "curve-refresh");
        pkey(refreshB, "curve-refresh");
        refreshB.addEventListener("click", function () {
          void callTool("market_action", { action: "refresh", scope: "macro" }).catch(function () {});   // 手动刷新走 refresh {scope:"macro"}
          void fetchSection("macro", sectionParams("macro"));
        });
        head.appendChild(refreshB);
        page.appendChild(head);
        var snap = S.snaps.macro;
        var curve = snap && snap.data ? snap.data.curve : null;
        var cdata = curve && curve.data ? curve.data : null;
        if (!cdata) {
          page.appendChild(el("div", "empty", curve && curve.error ? errText(curve.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        if (curve.error) {
          var eb = el("div", "banner");
          eb.textContent = errText(curve.error);
          page.appendChild(eb);
        }
        // 元信息：观察日 / 单位 / previousDate / sameDate:false 逐日说明
        var meta = el("div", "small muted flex wrap");
        meta.appendChild(el("span", null, t("curveObs") + " " + (cdata.observationDate || "—") + " · " + (cdata.unit || "%")));
        if (cdata.previousDate) meta.appendChild(el("span", null, tf("curvePrevLine", cdata.previousDate)));
        if (cdata.sameDate === false) meta.appendChild(el("span", "warn", t("curveSameDateNo")));
        page.appendChild(meta);
        var pts = Array.isArray(cdata.points) ? cdata.points : [];
        var prev = Array.isArray(cdata.previousPoints) ? cdata.previousPoints : null;
        if (!pts.length) {
          page.appendChild(el("div", "empty", t("curveEmpty")));
        } else {
          var box = el("div", "chartbox");
          var cv = el("canvas", "chart");
          cv.setAttribute("role", "img");
          cv.setAttribute("aria-label", t("curveTitle"));
          cv.setAttribute("tabindex", "0");
          box.appendChild(cv);
          var xh = el("div", "mkt-xhair");
          var xl = el("div", "mkt-xlabel");
          box.appendChild(xh);
          box.appendChild(xl);
          bindCurveHover(box, cv, xh, xl, cdata);
          page.appendChild(box);
          drawWhenLaidOut(cv, function () { drawCurveChart(cv, cdata); });
          // 数据点表：缺值如实「—」，缺值期限断开不插值
          var table = el("table", "curve-points");
          var headRow = el("tr");
          [t("curveTenor"), t("curveValue") + " (" + (cdata.unit || "%") + ")", t("curveDate")].concat(prev ? [t("macroChange")] : []).forEach(function (h) {
            headRow.appendChild(el("th", null, h));
          });
          table.appendChild(headRow);
          pts.forEach(function (p, i) {
            var tr = el("tr");
            tr.setAttribute("data-curve-tenor", p.tenor || "");
            tr.appendChild(el("td", null, p.tenor || "—"));
            tr.appendChild(el("td", "num", p.value == null ? "—" : String(p.value)));
            tr.appendChild(el("td", "num muted", p.date || "—"));
            if (prev) {
              var pv = prev[i] && finite(prev[i].value) ? prev[i].value : null;
              var d0 = finite(p.value) && pv != null ? +(p.value - pv).toFixed(3) : null;
              tr.appendChild(el("td", "num" + dirOf(d0), d0 == null ? "—" : (d0 > 0 ? "+" : "") + d0.toFixed(3)));
            }
            table.appendChild(tr);
          });
          page.appendChild(table);
        }
        content.appendChild(page);
      }
      function drawCurveChart(cv, cdata) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var pts = (cdata.points || []).filter(function (p) { return p && p.tenor; });
        if (!pts.length) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 10, padR = 58, padT = 12, padB = 26;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (finite(p.value)) { if (p.value < lo) lo = p.value; if (p.value > hi) hi = p.value; } });
        (Array.isArray(cdata.previousPoints) ? cdata.previousPoints : []).forEach(function (p) {
          if (finite(p && p.value)) { if (p.value < lo) lo = p.value; if (p.value > hi) hi = p.value; }
        });
        if (!isFinite(lo)) return;
        if (hi === lo) { hi += 0.5; lo -= 0.5; }
        var pad = (hi - lo) * 0.1;
        lo -= pad; hi += pad;
        function X(i) { return padL + plotW * ((i + 0.5) / pts.length); }
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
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
            ctx.fillText(fmtNum(gv, 2), padL + plotW + 6, gy + F.fs / 2 - 2);
          }
        }
        // 上一期对照线（虚线；previousPoints 非 null 才画）
        if (Array.isArray(cdata.previousPoints)) {
          ctx.strokeStyle = cssVar("--mkt-gold") || "";
          if (ctx.setLineDash) ctx.setLineDash([4, 3]);
          if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.1;
          if (ctx.beginPath) {
            ctx.beginPath();
            var opened = false;
            cdata.previousPoints.forEach(function (p, i) {
              if (!finite(p.value)) { opened = false; return; }
              var x = X(i), y = Y(p.value);
              if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
              else if (ctx.lineTo) ctx.lineTo(x, y);
            });
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        // 当期折线：缺值的期限断开，不插假点
        ctx.strokeStyle = cssVar("--mkt-accent") || "";
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.8;
        if (ctx.setLineDash) ctx.setLineDash([]);
        if (ctx.beginPath) {
          ctx.beginPath();
          var opened2 = false;
          pts.forEach(function (p, i) {
            if (!finite(p.value)) { opened2 = false; return; }
            var x = X(i), y = Y(p.value);
            if (!opened2) { if (ctx.moveTo) ctx.moveTo(x, y); opened2 = true; }
            else if (ctx.lineTo) ctx.lineTo(x, y);
          });
          if (ctx.stroke) ctx.stroke();
        }
        pts.forEach(function (p, i) {
          if (!finite(p.value)) return;
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.arc) ctx.arc(X(i), Y(p.value), 3, 0, Math.PI * 2);
            ctx.fillStyle = cssVar("--mkt-accent") || "";
            if (ctx.fill) ctx.fill();
          }
        });
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          pts.forEach(function (p, i) { ctx.fillText(p.tenor, X(i), h - 8); });
        }
      }
      function bindCurveHover(box, cv, xhair, xlabel, cdata) {
        var pts = (cdata.points || []).filter(function (p) { return p && p.tenor; });
        if (!pts.length) return;
        box.addEventListener("mousemove", function (ev) {
          var rect = null;
          try { rect = box.getBoundingClientRect(); } catch (e) { return; }
          if (!rect || !rect.width) return;
          var frac = (ev.clientX - rect.left) / rect.width;
          var i = Math.max(0, Math.min(pts.length - 1, Math.round(frac * pts.length - 0.5)));
          var p = pts[i];
          xhair.style.left = (100 * (i + 0.5) / pts.length) + "%";
          xhair.style.display = "block";
          xlabel.style.left = (100 * (i + 0.5) / pts.length) + "%";
          xlabel.style.display = "block";
          clear(xlabel);
          xlabel.appendChild(el("span", null, p.tenor + (finite(p.value) ? "  " + p.value + (cdata.unit || "") : " —") + (p.date ? " · " + p.date : "")));
        });
        box.addEventListener("mouseleave", function () {
          xhair.style.display = "none";
          xlabel.style.display = "none";
        });
      }

