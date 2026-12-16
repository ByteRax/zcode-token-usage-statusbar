      /* ---------- 主图（Canvas 2D；分时线/蜡烛/宏观序列；DPR cap 2） ---------- */
      // 画布的盒子与像素比（像素比封顶 2）；没排进布局时量不到，回退 640×300
      function canvasBox(cv) {
        return {
          w: cv.clientWidth || 640,
          h: cv.clientHeight || 300,
          dpr: typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? Math.min(devicePixelRatio, 2) : 1,
        };
      }
      function setupCanvas(cv) {
        var box = canvasBox(cv), w = box.w, h = box.h, dpr = box.dpr;
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        var ctx = cv.getContext("2d");
        if (ctx && ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (ctx && ctx.clearRect) ctx.clearRect(0, 0, w, h);
        return { ctx: ctx, w: w, h: h };
      }
      // 画布挂进文档前量不到宽高（clientWidth/Height＝0，回退的 640×300 会被 CSS 拉伸变形，迷你趋势还会各占一张全尺寸位图）。
      // 详情区和行都是先建后挂：没挂好的绘制推到下一帧按真实尺寸做，已挂好的立即画。
      // 每张画布最近一次的绘制闭包（带着当时的数据与设置），尺寸或像素比变了以后照它重画
      var canvasRedraws = new WeakMap();
      function drawWhenLaidOut(cv, draw) {
        canvasRedraws.set(cv, draw);
        if (cv.clientWidth > 0 || cv.clientHeight > 0) { draw(); return; }
        requestAnimationFrame(function () { draw(); });
      }
      // 位图只在落笔那一刻按盒子和像素比定尺寸，之后不会自己变：同一布局档内拖侧栏／拖窗口高度、换屏幕或缩放，
      // 档没换就不重渲，旧位图会被 CSS 拉伸（横向压扁／发虚）。逐张比对位图与当前盒子，对不上的重画；
      // 盒子没变的和没有布局盒的（视图收起，等它重新排出来 ResizeObserver 会再来）都不动。
      function refitCanvases() {
        var all = document.querySelectorAll("canvas");
        for (var i = 0; i < all.length; i++) {
          var cv = all[i];
          if (!cv.clientWidth && !cv.clientHeight) continue;
          var box = canvasBox(cv);
          if (cv.width === Math.round(box.w * box.dpr) && cv.height === Math.round(box.h * box.dpr)) continue;
          var draw = canvasRedraws.get(cv);
          if (draw) draw();
        }
      }
      // 像素比变了（换屏幕、页面缩放）盒子可能不变，ResizeObserver 不报，窗口 resize 也只报给视口变了的那一层；
      // 分辨率媒体查询会报。同一条查询只在「匹配↔不匹配」翻转时报一次，所以每次变了都按新值换一条，
      // 旧的即便还没被回收、再报也不理会（只认当前这条，监听不叠加）。
      var pixelRatioWatch = null;
      function watchPixelRatio() {
        var mq = matchMedia("(resolution: " + devicePixelRatio + "dppx)");
        pixelRatioWatch = mq;
        mq.addEventListener("change", function () {
          if (pixelRatioWatch !== mq) return;
          refitCanvases();
          watchPixelRatio();
        });
      }
      function chartFont() {
        var fs = 10, fam = "sans-serif";
        try {
          var bs = getComputedStyle(document.body);
          fs = parseFloat(bs.fontSize) * 0.82 || 10;
          fam = bs.fontFamily || "sans-serif";
        } catch (e) { /* 沙箱外按 10 绘 */ }
        return { fs: fs, fam: fam };
      }
      function validPoints(points) {
        return (points || []).filter(function (p) {
          return p && finite(p.price) && finite(p.timestamp);
        });
      }
      function validBars(bars) {
        return (bars || []).filter(function (b) {
          return b && finite(b.timestamp) && ["open", "high", "low", "close"].every(function (k) { return finite(b[k]); });
        });
      }
      function drawMainChart(cv, chart, opts) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var candles = Array.isArray(chart.bars) && chart.bars.length;
        var all = candles ? validBars(chart.bars) : validPoints(chart.points);
        if (!all.length) return;
        var win = chartWindow(all.length);   // 主图、叠加指标共用同一窗口
        var pts = candles ? null : all.slice(win.start, win.end);
        var bars = candles ? all.slice(win.start, win.end) : null;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 10, padB = 24;
        // 定标
        var lo = Infinity, hi = -Infinity;
        if (candles) {
          bars.forEach(function (b) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; });
        } else {
          pts.forEach(function (p) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; });
          var pc = finite(chart.prevClose) ? chart.prevClose : null;
          if (pc != null) { if (pc < lo) lo = pc; if (pc > hi) hi = pc; }
        }
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.06;
        lo -= pad; hi += pad;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i, n) { return padL + (plotW) * ((i + 0.5) / n); }
        // 横向网格 + 右侧价签
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (typeof ctx.fillText === "function") ctx.font = F.fs + "px " + F.fam;
        // 末价标签占着右侧价签列：先定它的纵向范围，落在这范围内的刻度文字不画（网格线照画），免得两行字叠在一起
        var priceTagH = F.fs + 4;
        var priceTagTop = !candles && pts.length
          ? Math.max(padT, Math.min(padT + plotH - priceTagH, Y(pts[pts.length - 1].price) - F.fs / 2 - 2)) : null;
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
          var tickBase = gy + F.fs / 2 - 2;   // 刻度文字的基线
          var tickUnderTag = priceTagTop != null && tickBase + 2 > priceTagTop && tickBase - F.fs < priceTagTop + priceTagH;   // 文字盒与末价标签相交
          if (ctx.fillText && !tickUnderTag) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(gv, opts.precision), padL + plotW + 6, tickBase);
          }
        }
        var rise = cssVar("--mkt-rise"), fall = cssVar("--mkt-fall"), gold = cssVar("--mkt-gold");
        if (candles) {
          var bodyW = Math.max(1.5, Math.min(14, plotW / bars.length * 0.62));
          bars.forEach(function (b, i) {
            var col = b.close >= b.open ? (rise || "") : (fall || "");
            ctx.strokeStyle = col;
            ctx.fillStyle = col;
            var x = X(i, bars.length);
            if (ctx.beginPath) {
              ctx.beginPath();
              if (ctx.moveTo) ctx.moveTo(x, Y(b.high));
              if (ctx.lineTo) ctx.lineTo(x, Y(b.low));
              if (ctx.stroke) ctx.stroke();
              var yTop = Math.min(Y(b.open), Y(b.close));
              var hgt = Math.max(1.5, Math.abs(Y(b.open) - Y(b.close)));
              if (ctx.rect) ctx.rect(x - bodyW / 2, yTop, bodyW, hgt);
              if (b.partial === true) {
                // 末根未完成：空心（底色填充＋彩色描边），与实心已收 K 线区分
                var bg = cssVar("--mkt-bg");
                if (bg && ctx.fill) { ctx.fillStyle = bg; if (ctx.fill) ctx.fill(); ctx.fillStyle = col; }
                if (ctx.stroke) ctx.stroke();
              } else if (ctx.fill) ctx.fill();
            }
          });
        } else {
          var col2 = (pts[pts.length - 1].price >= (finite(chart.prevClose) ? chart.prevClose : pts[0].price)) ? (rise || "") : (fall || "");
          // 面积淡填充 + 主线：按连续段绘制，缺口处断线另起一段、不插假点（PRODUCT §B「缺口明确」）
          var segs = splitSegments(pts);
          if (ctx.beginPath) {
            ctx.fillStyle = col2;
            segs.forEach(function (seg) {
              ctx.beginPath();
              seg.forEach(function (i, k) {
                var x = X(i, pts.length), y = Y(pts[i].price);
                if (k === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.lineTo) ctx.lineTo(X(seg[seg.length - 1], pts.length), padT + plotH);
              if (ctx.lineTo) ctx.lineTo(X(seg[0], pts.length), padT + plotH);
              if (ctx.closePath) ctx.closePath();
              if (ctx.globalAlpha !== undefined) ctx.globalAlpha = 0.06;
              if (ctx.fill) ctx.fill();
              if (ctx.globalAlpha !== undefined) ctx.globalAlpha = 1;
            });
          }
          if (ctx.beginPath) {
            ctx.beginPath();
            segs.forEach(function (seg) {
              seg.forEach(function (i, k) {
                var x = X(i, pts.length), y = Y(pts[i].price);
                if (k === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
            });
            ctx.strokeStyle = col2;
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.8;
            if (ctx.stroke) ctx.stroke();
          }
          // 昨收基准虚线
          if (finite(chart.prevClose)) {
            var py = Y(chart.prevClose);
            ctx.strokeStyle = cssVar("--mkt-muted") || "";
            if (ctx.setLineDash) ctx.setLineDash([4, 3]);
            if (ctx.beginPath) {
              ctx.beginPath();
              if (ctx.moveTo) ctx.moveTo(padL, py);
              if (ctx.lineTo) ctx.lineTo(padL + plotW, py);
              if (ctx.stroke) ctx.stroke();
            }
            if (ctx.setLineDash) ctx.setLineDash([]);
          }
        }
        // 指标叠加（MA/EMA/BOLL；序列与点/柱等长、warm-up 为 null —— 跳过不插假点）
        var inds = chart.indicators || {};
        var series = [];
        if (opts.indicator === "ma") {
          ["5", "10", "20", "60"].forEach(function (k) { if (inds.ma && Array.isArray(inds.ma[k])) series.push(inds.ma[k]); });
        } else if (opts.indicator === "ema") {
          ["12", "26"].forEach(function (k) { if (inds.ema && Array.isArray(inds.ema[k])) series.push(inds.ema[k]); });
        } else if (opts.indicator === "boll") {
          ["mid", "upper", "lower"].forEach(function (k) { if (inds.boll && Array.isArray(inds.boll[k])) series.push(inds.boll[k]); });
        }
        if (series.length) {
          var nTotal = candles ? bars.length : pts.length;
          series.forEach(function (arr) {
            ctx.strokeStyle = gold || "";
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.2;
            if (ctx.beginPath) {
              ctx.beginPath();
              var opened = false;
              sliceWin(arr, win).forEach(function (v, i) {   // 叠加线取同一窗口，与主图逐根对齐（放大时不许各画各的）
                if (!finite(v)) { opened = false; return; }
                var x = X(i, nTotal), y = Y(v);
                if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.stroke) ctx.stroke();
            }
          });
        }
        // 末价标签（分时/宏观）
        if (!candles && pts.length) {
          var last = pts[pts.length - 1];
          var ly = Y(last.price);
          var label = fmtNum(last.price, opts.precision);
          ctx.font = F.fs + "px " + F.fam;
          var tw = ctx.measureText ? ctx.measureText(label).width : 40;
          ctx.fillStyle = col2 || (rise || "");
          if (ctx.fillRect) ctx.fillRect(padL + plotW + 2, priceTagTop, Math.max(tw + 8, padR - 6), priceTagH);
          ctx.fillStyle = cssVar("--mkt-on-accent") || "";
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(label, padL + plotW + 6, Math.max(padT + F.fs, Math.min(padT + plotH - 4, ly + F.fs / 2 - 2)));
          }
        }
        // 横轴刻度（5 档）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          var n = candles ? bars.length : pts.length;
          for (var k2 = 0; k2 < 5; k2++) {
            var idx = Math.round((n - 1) * k2 / 4);
            var item = candles ? bars[idx] : pts[idx];
            if (!item) continue;
            var lbl = candles ? mdLabel(item.timestamp) : fmtTime(item.timestamp);
            var tx = X(idx, n);
            tx = Math.max(padL + 14, Math.min(padL + plotW - 14, tx));
            ctx.fillText(lbl, tx, h - 8);
          }
        }
      }
      /* ---------- 图表可视窗口（缩放/平移/重置）与缺口判据 ---------- */
      var ZOOMS = [1, 2, 4, 8];
      // 窗口＝序列末尾 len 个点再向左退 pan 根：zoom ∈ {1,2,4,8}，len 不小于 8。
      // 主图、指标叠加、副图、对比图、十字线取样一律从这里取窗口——任何一处各算各的都会错位。
      function chartWindow(n) {
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var len = Math.max(8, Math.ceil(n / (ZOOMS[zi] || 1)));
        var pan = Math.max(0, Math.min(Math.max(0, n - len), Math.floor(S.detail.pan) || 0));
        var end = n - pan;
        return { start: Math.max(0, end - len), end: end, len: Math.min(len, n) };
      }
      function sliceWin(arr, win) { return Array.isArray(arr) ? arr.slice(win.start, win.end) : []; }
      function resetView(rerender) {
        S.detail.zoom = 1;
        S.detail.pan = 0;
        S.detail.sample = null;
        S.detail.sampleKey = false;
        if (rerender !== false) patchOrRender(true);
      }
      // 放大必须真的让窗口变短、且不短于 8 根；缩小只要还有档位。按钮与键盘走同一判据（n＝序列长度）。
      function zoomStep(dir, n) {
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var zj = Math.max(0, Math.min(ZOOMS.length - 1, zi + dir));
        var cur = Math.max(8, Math.ceil(n / ZOOMS[zi]));
        var next = Math.max(8, Math.ceil(n / ZOOMS[zj]));
        if (zj === zi || (dir > 0 && !(next >= 8 && next < cur))) return;
        S.detail.zoom = ZOOMS[zj];
        S.detail.pan = 0;   // 换缩放从最新一段看起
        patchOrRender(true);
      }
      function panBy(bars, n) {
        var win = chartWindow(n);
        var cur = Math.floor(S.detail.pan) || 0;
        var pan = Math.max(0, Math.min(Math.max(0, n - win.len), cur + bars));
        if (pan === cur) return;
        S.detail.pan = pan;
        patchOrRender(true);
      }
      // 常规间隔＝相邻点正间隔的中位数；相邻两点间隔 > 3× 常规间隔（或时间倒退）即一处缺口。绘制与图例计数共用。
      function medianInterval(pts) {
        var d = [];
        for (var i = 1; i < pts.length; i++) {
          var dt = pts[i].timestamp - pts[i - 1].timestamp;
          if (dt > 0) d.push(dt);
        }
        if (!d.length) return 0;
        d.sort(function (a, b) { return a - b; });
        return d[d.length >> 1];
      }
      // 把点列切成连续段，返回每段的下标数组
      function splitSegments(pts) {
        var segs = [], cur = [];
        var med = medianInterval(pts);
        var maxGap = med > 0 ? med * 3 : Infinity;
        for (var i = 0; i < pts.length; i++) {
          if (cur.length) {
            var dt = pts[i].timestamp - pts[i - 1].timestamp;
            if (!(dt > 0) || dt > maxGap) { segs.push(cur); cur = []; }
          }
          cur.push(i);
        }
        if (cur.length) segs.push(cur);
        return segs;
      }
      function adjText(adj) {
        var k = "adj_" + String(adj == null ? "unknown" : adj);
        return t(k) !== k ? t(k) : t("adj_unknown");
      }
      // 图例右侧的视图控件：缩放／平移／重置。不可用的按钮禁用并带原因（title + 读屏）。
      function buildViewControls(pts, bars) {
        var box = el("span", "flex view-ctl");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", t("zoom"));
        var n = bars.length || pts.length;
        var win = chartWindow(n);
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var nextLen = zi < ZOOMS.length - 1 ? Math.max(8, Math.ceil(n / ZOOMS[zi + 1])) : win.len;
        var mk = function (text, label, key, ok, why, run) {
          var b = el("button", "small", text);
          b.setAttribute("type", "button");
          b.setAttribute("aria-label", label);
          b.setAttribute("data-view", key);
          b.setAttribute("data-pkey", "view-" + key);
          if (ok) b.addEventListener("click", run);
          else disableWithReason(b, why, "view-" + key);
          return b;
        };
        box.appendChild(mk("−", t("zoomOut"), "out", zi > 0, t("zoomMined"), function () { zoomStep(-1, n); }));
        var lab = el("span", "num", S.detail.zoom + "×");
        lab.setAttribute("data-view", "zoom");
        lab.title = tf("zoomN", S.detail.zoom);
        box.appendChild(lab);
        box.appendChild(mk("+", t("zoomIn"), "in", zi < ZOOMS.length - 1 && nextLen >= 8 && nextLen < win.len,
          nextLen < 8 || nextLen >= win.len ? t("zoomFew") : t("zoomMaxed"), function () { zoomStep(1, n); }));
        var step = Math.max(1, Math.floor(win.len / 4));
        box.appendChild(mk("‹", t("panLeft"), "left", n > win.len, t("panNone"), function () { panBy(step, n); }));
        box.appendChild(mk("›", t("panRight"), "right", S.detail.pan > 0, t("panAtEnd"), function () { panBy(-step, n); }));
        box.appendChild(mk(t("resetView"), t("resetView"), "reset", zi > 0 || S.detail.pan > 0 || S.detail.sample != null, t("resetNone"), function () { resetView(); }));
        return box;
      }
      // 迷你趋势（有真实点才落笔；无数据不画）
      function drawSpark(cv, rawPoints) {
        var pts = validPoints(rawPoints);
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx || pts.length < 2) return;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; });
        if (hi === lo) { hi += 1; lo -= 1; }
        var w = setup.w, h = setup.h;
        var col = pts[pts.length - 1].price >= pts[0].price ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
        ctx.strokeStyle = col;
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.4;
        if (ctx.beginPath) {
          ctx.beginPath();
          pts.forEach(function (p, i) {
            var x = w * i / (pts.length - 1);
            var y = 2 + (1 - (p.price - lo) / (hi - lo)) * (h - 4);
            if (i === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
            else if (ctx.lineTo) ctx.lineTo(x, y);
          });
          if (ctx.stroke) ctx.stroke();
        }
      }
      // 迷你趋势批量拉取（可见行、≤16 个；快照已内嵌 spark 的行不请求）
      // 挂载单次只取 8 个、其余回 skipped：取到的（成功或失败）记进 S.sparksGot（与挂载同窗口），「还需要的」集合随即变小、
      // 签名变化 → 紧接着请求下一批。不这么记的话要等下一次列表帧把 row.spark 带回来才会变签名（契约 §3.4：skipped 的下一拍接着请求）。
      var SPARK_TTL_MS = 5 * 60 * 1000;
      function rowSpark(row) {
        if (row.spark) return row.spark;
        var got = S.sparksGot[row.instrumentId];
        return got && got.spark && Date.now() - got.at < SPARK_TTL_MS ? got.spark : null;
      }
      function sparkHeld(row) {   // 取过但失败：节流窗口内不再请求（挂载同样 5 分钟内不重试）
        var got = S.sparksGot[row.instrumentId];
        return !!(got && !got.spark && Date.now() - got.at < SPARK_TTL_MS);
      }
      function maybeFetchSparks() {
        var rows = currentRows() || [];
        var need = [];
        rows.forEach(function (r) { if (!rowSpark(r) && !sparkHeld(r)) need.push(r.instrumentId); });
        need = need.slice(0, SPARK_MAX);
        if (!need.length) { S.sparksSig = ""; return; }
        var sig = need.join(",");
        if (sig === S.sparksSig) return;
        S.sparksSig = sig;
        void fetchSection("sparks", { instrumentIds: need });
      }
      function drawSparks() {
        var snap = S.snaps.sparks;
        var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
        var pane = $("mktContent").querySelector(".rows");
        items.forEach(function (it) {
          if (!it || !it.instrumentId) return;
          if (it.state === "ok" || it.state === "error") S.sparksGot[it.instrumentId] = { at: Date.now(), spark: it.state === "ok" ? it.spark : null };
          if (!pane || !it.spark || it.state !== "ok") return;
          var node = pane.querySelector("[data-instrument-id=\"" + it.instrumentId + "\"]");
          if (!node) return;
          var cv = node.querySelector("canvas.spark");
          // 重新登记：之后按新尺寸重画时用的是这批点，不是行初建时的「没有」
          if (cv) drawWhenLaidOut(cv, function () { drawSpark(cv, it.spark.points); });
        });
        if (pane) maybeFetchSparks();   // 本批没排上的（skipped）紧接着请求下一批
      }
