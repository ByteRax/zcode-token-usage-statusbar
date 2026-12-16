      /* ---------- 头部 / 导航 ---------- */
      // LK-12：旧 5 页不动 + 新页增 funds/sectors/portfolio/dataCenter；行情族（市场/自选/基金/板块/资产/数据中心）
      // 在前（sectors 插 funds 后，V4）——资讯族（日历/资讯/预警）成组在后——预警保持末位（导航键盘 End/左绕的既有语义不变）
      var PAGES = ["market", "watch", "funds", "sectors", "portfolio", "dataCenter", "calendar", "news", "alerts"];
      function renderHeader() {
        clear($("mktBrand"));
        $("mktBrand").appendChild(svgIcon("brand"));
        var title = $("mktTitle");
        clear(title);
        title.appendChild(document.createTextNode(t("title")));
        var tb = $("mktToolbar");
        clear(tb);
        tb.appendChild(iconBtn("search", t("search"), "search"));
        // 快速定位（LF-094/095，38-locate 分片）：独立入口；工具栏委托（76 分片）没有 locate 分支，
        // 走按钮自带监听——按钮每次 render 重建，监听随之重建，不叠加
        var locBtn = iconBtn("locate", t("locateTitle"), "locate", "locate");
        locBtn.addEventListener("click", openLocate);
        tb.appendChild(locBtn);
        tb.appendChild(iconBtn("refresh", t("refresh"), "refresh"));
        tb.appendChild(iconBtn("theme", t("theme"), "colormode"));
        tb.appendChild(iconBtn("settings", t("settings"), "settings"));
      }
      function renderNav() {
        var nav = $("mktNav");
        clear(nav);
        PAGES.forEach(function (p) {
          var b = el("button", null, t("nav_" + p));
          b.setAttribute("type", "button");
          b.setAttribute("data-page", p);
          b.setAttribute("data-pkey", "nav:" + p);
          if (S.page === p) { b.classList.add("nav-active"); b.setAttribute("aria-current", "page"); }
          else b.setAttribute("aria-current", "false");
          b.addEventListener("click", function () { gotoPage(p); });
          b.addEventListener("keydown", function (ev) { navKey(ev, p); });
          nav.appendChild(b);
        });
      }
      // 导航键盘：nav 是导航地标，保持原生 Tab 序（每个页面都 Tab 得到，不用 roving tabindex 把其余项藏出 Tab 序）；
      // 左右方向键／Home／End 是页间快捷移动，焦点随新页面走。
      function navKey(ev, cur) {
        var k = ev && ev.key;
        var i = PAGES.indexOf(cur);
        var j = k === "ArrowRight" ? (i + 1) % PAGES.length
          : k === "ArrowLeft" ? (i - 1 + PAGES.length) % PAGES.length
          : k === "Home" ? 0 : k === "End" ? PAGES.length - 1 : -1;
        if (j < 0) return;
        if (ev.preventDefault) ev.preventDefault();
        gotoPage(PAGES[j]);
        var nb = $("mktNav").querySelector('[data-page="' + PAGES[j] + '"]');
        if (nb && nb.focus) nb.focus();
      }
      function gotoPage(p) {
        if (PAGES.indexOf(p) < 0) return;
        S.page = p;
        S.curveOpen = false;
        if (p !== "market" && p !== "watch") S.detail.sub = "overview";
        closeOverlays();
        renderNav();
        render();
        refreshVisible();
        sendVisibility();
      }

      /* ---------- 状态条 / 横幅 ---------- */
      function breadthOf() {
        var snap = S.snaps[S.page === "watch" ? "watch" : "market"];
        var b = snap && snap.data && snap.data.breadth;
        return b && finite(b.total) && b.total > 0 ? b : null;
      }
      // 分节的有效质量位：挂载只给日历分节填分节级 quality（多源分节留 null），行情列表的质量在每一行上。
      // 这里把行上的位汇总成分节级结论，状态条与横幅据此说话——否则生产里状态条恒为「状态未知」。
      //   全部行都是保底数据 → stale＋last-good（离线保留）；一部分是 → partial；其余按多数给 live／delayed。
      //   没有一行带报价或质量位 → null（如实落到「状态未知」），不替数据下结论。
      function frameQualityOf(snap) {
        if (!snap) return null;
        if (snap.quality) return snap.quality;
        var rows = snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (!rows) return null;
        var quoted = rows.filter(function (r) { return r && r.quote; });
        if (!quoted.length) return null;
        var stale = 0, live = 0, delayed = 0;
        quoted.forEach(function (r) {
          var fr = r.quality && r.quality.freshness;
          if (fr === "stale") stale += 1;
          else if (fr === "live") live += 1;
          else if (fr === "delayed") delayed += 1;
        });
        if (stale && !live && !delayed) return { freshness: "stale", warnings: ["last-good"] };
        if (stale) return { status: "partial" };
        if (!live && !delayed) return null;
        return { freshness: delayed > live ? "delayed" : "live" };
      }
      // 保底数据的取回时刻：分节级 timing 优先，没有就取行上最晚的一个
      function keptAtOf(snap) {
        if (!snap || !snap.data || !Array.isArray(snap.data.items)) return null;
        var at = null;
        snap.data.items.forEach(function (r) {
          var a = r && r.timing && finite(r.timing.fetchedAt) ? r.timing.fetchedAt : null;
          if (a != null && (at == null || a > at)) at = a;
        });
        return at;
      }
      // 一个分节快照能下的结论：整体失败的错误、或行上质量位的汇总；下不了就 null
      function sectionStatus(snap) {
        if (snap && snap.error && snap.ok === false) {
          var code = snap.error.code;
          if (code === "network" || code === "timeout" || code === "http") return { warn: true, text: t("st_net") };
          if (code === "disabled") return { off: true, text: t("st_off") };
          if (code === "unsupported" || code === "unavailable") return { warn: true, text: t("st_nosrc") };
          if (code === "no_owner" || code === "load_failed") {
            var verdict = code === "no_owner" ? verdictText(snap.error.detail) : "";   // 环境结论优先（main 957 移植；load_failed 不下结论）
            return { warn: true, text: verdict || t("st_noOwner") };
          }
          return { warn: true, text: errText(snap.error) };
        }
        var q = frameQualityOf(snap);
        if (q) {
          if (q.freshness === "stale") return { warn: true, text: t("st_kept") };
          if (q.freshness === "delayed") return { text: t("st_delayed") };
          if (q.marketStatus === "closed" || q.marketStatus === "holiday") return { text: t("st_closed") };
          if (q.freshness === "live") return { text: t("st_live") };
          if (q.status === "partial") return { text: t("st_partial") };
        }
        // 整页没有一行有报价、行上又写着「不可用」的原因：如实说无可用数据源（设计稿这一格），不说「状态未知」
        var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (items && items.length && !items.some(function (r) { return r && r.quote; }) &&
            items.some(function (r) { return r && (r.error || (r.quality && r.quality.status === "unavailable")); })) {
          return { warn: true, text: t("st_nosrc") };
        }
        return null;
      }
      function statusInfo() {
        if (S.module && S.module.enabled === false) return { off: true, text: t("st_off") };
        if (S.engine && S.engine.role === "none") {
          var verdict = verdictText(S.engine.reason);   // 环境结论：说结论，不说「引擎未就绪」（它不会就绪）（main 957 移植）
          return { warn: true, text: verdict || t("st_noOwner") };
        }
        var own = sectionStatus(S.page === "settings" || S.page === "diagnostics" ? null : S.snaps[S.page === "watch" ? "watch" : S.page]);
        if (own) return own;
        // 本页下不了结论（资讯／预警／设置／诊断没有报价行，或本页快照还没回来）：状态条说的是行情数据整体的状态——
        // 右侧样本条取的就是它，设计稿里这一格在各页是同一个全局状态；不因为本页没有报价行就说「状态未知」
        return sectionStatus(S.snaps.market) || { text: t("st_unknown") };
      }
      function updateStatusbar() {
        var box = $("mktStatus");
        var info = statusInfo();
        clear(box);
        var bar = el("div", "statusbar");
        var dotWrap = el("span");
        var dot = el("span", "dot" + (info.off || info.warn ? " off" : ""));
        dotWrap.appendChild(dot);
        dotWrap.appendChild(document.createTextNode(info.text));
        bar.appendChild(dotWrap);
        var b = breadthOf();
        if (b) {
          bar.appendChild(el("span", null, tn("sampleOne", "sampleN", b.total)));
          var up = el("span", "up", "↑ " + (b.up || 0));
          var down = el("span", "down", "↓ " + (b.down || 0));
          bar.appendChild(up);
          bar.appendChild(down);
          var bd = el("div", "breadth");
          bd.setAttribute("role", "img");
          bd.setAttribute("aria-label", tn("sampleOne", "sampleN", b.total) + " ↑" + (b.up || 0) + " ↓" + (b.down || 0));
          var upSpan = el("span");
          upSpan.style.width = Math.round(100 * (b.up || 0) / b.total) + "%";
          upSpan.style.background = "var(--mkt-rise)";
          var downSpan = el("span");
          downSpan.style.width = Math.round(100 * (b.down || 0) / b.total) + "%";
          downSpan.style.background = "var(--mkt-fall)";
          bd.appendChild(upSpan);
          bd.appendChild(downSpan);
          bar.appendChild(bd);
        }
        box.appendChild(bar);
      }
      function updateBanner() {
        var box = $("mktBanner");
        clear(box);
        var snap = S.snaps[S.page === "watch" ? "watch" : S.page];
        var text = null;
        if (S.module && S.module.enabled === false) text = null;
        else if (snap) {
          var hasData = !!snap.data;
          var fq = frameQualityOf(snap);
          var staleWarn = fq && fq.freshness === "stale" && fq.warnings && fq.warnings.indexOf("last-good") >= 0;
          var keptAt = snap.timing && finite(snap.timing.fetchedAt) ? snap.timing.fetchedAt : keptAtOf(snap);
          if (hasData && snap.error && (snap.error.code === "network" || snap.error.code === "timeout")) {
            text = tf("banOffline", fmtTime(keptAt));
          } else if (staleWarn) {
            text = tf("banOffline", fmtTime(keptAt));
          } else if (fallbackInUse(snap)) {
            text = t("banFallback");
          } else if (!hasData && snap.error && (snap.error.code === "unsupported" || snap.error.code === "unavailable")) {
            text = t("banNoSrc");
          }
        }
        if (text) {
          var bn = el("div", "banner", text);
          bn.setAttribute("role", "alert");
          box.appendChild(bn);
        }
      }
      function fallbackInUse(snap) {
        if (snap && snap.source && Array.isArray(snap.source.fallbackFrom) && snap.source.fallbackFrom.length) return true;
        var d = snap && snap.data;
        if (d && Array.isArray(d.items)) {
          for (var i = 0; i < d.items.length; i++) {
            var src = d.items[i] && d.items[i].source;
            if (src && Array.isArray(src.fallbackFrom) && src.fallbackFrom.length) return true;
          }
        }
        return false;
      }

