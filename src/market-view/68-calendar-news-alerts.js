      /* ---------- 一级页：日历（契约 §3.6；国家/重要性/关键词筛选全部视图本地做，不触发网络） ---------- */
      function countryLabel(id) {
        var key = "country_" + String(id || "").toUpperCase();
        return t(key) !== key ? t(key) : String(id || "");
      }
      function localDayKey(ts) {
        var d = new Date(ts);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      }
      function eventTimeInTz(e) {
        if (!finite(e.scheduledAt)) return { time: "—", tz: "" };
        var tz = typeof e.timezone === "string" && e.timezone ? e.timezone : null;
        try {
          if (tz) {
            var time = new Intl.DateTimeFormat(isZh(S.locale) ? "zh-CN" : "en-US",
              { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(e.scheduledAt));
            var tzLabel = tz;
            if (typeof Intl.DateTimeFormat.prototype.formatToParts === "function") {
              var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(e.scheduledAt));
              var zp = parts.filter(function (x) { return x.type === "timeZoneName"; })[0];
              if (zp && zp.value) tzLabel = zp.value;
            }
            return { time: time, tz: tzLabel };
          }
        } catch (err) { /* 未知时区：回退页面本地时间显示 */ }
        return { time: fmtTime(e.scheduledAt), tz: "" };
      }
      function eventTitle(e) {
        return nameOf({ zh: e.title, en: e.titleEn }, S.locale) || e.title || "";
      }
      function calendarEventRow(e) {
        var r = el("div", "event");
        r.setAttribute("data-event-id", e.id || "");
        var tm = eventTimeInTz(e);
        var timeCell = el("span", "num muted", tm.time);
        if (tm.tz) timeCell.title = tm.tz + (e.timezone ? " · " + e.timezone : "");
        r.appendChild(timeCell);
        var mid = el("div");
        var tline = el("div", "flex wrap");
        tline.appendChild(el("b", null, (e.country ? countryLabel(e.country) + " · " : "") + eventTitle(e)));
        tline.appendChild(el("span", "warn tiny", "★".repeat(Math.max(1, Math.min(5, e.importance || 1)))));
        mid.appendChild(tline);
        var metaBits = [t("st_" + (e.status || "scheduled") ) !== "st_" + (e.status || "scheduled") ? t("st_" + (e.status || "scheduled")) : (e.status || "")];
        if (e.timeVerified === false) metaBits.push(t("timeTentative"));
        if (e.tentative === true) metaBits.push(t("tentative"));
        // affect 缺失不推利多利空：没有 affect 字段就没有倾向文案（契约 §3.6）
        if (e.affect) metaBits.push(String(e.affect));
        mid.appendChild(el("span", "small muted", metaBits.filter(Boolean).join(" · ")));
        r.appendChild(mid);
        var data = el("div", "event-data");
        [[t("actual"), e.actual], [t("forecast"), e.forecast], [t("previous"), e.previous]].forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "tiny muted", pair[0]));
          cell.appendChild(el("div", "num", pair[1] == null ? "—" : String(pair[1])));   // 缺失「—」，绝不显示 0
          data.appendChild(cell);
        });
        r.appendChild(data);
        var bellWrap = el("span", "event-bell");
        // 行内图标以事件 id 作焦点键：按动作名作键的话，重渲后焦点会落到第一条事件的按钮上
        var bm = iconBtn("bookmark", e.bookmarked ? t("calBookmarked") : t("bookmark"), "event-bookmark", "event-bookmark:" + String(e.id || ""));
        if (e.bookmarked) bm.classList.add("sel");
        bm.addEventListener("click", function () {
          void doAction({ action: "calendar.bookmark", eventId: e.id, on: !e.bookmarked })
            .then(function (res) { if (res && res.ok) showToast(e.bookmarked ? t("bookmarkOffed") : t("calBookmarked")); });
        });
        bellWrap.appendChild(bm);
        var bell = iconBtn("bell", t("calRemind"), "event-bell", "event-bell:" + String(e.id || ""));
        bell.addEventListener("click", function () { openAlertDialog(null, e); });
        bellWrap.appendChild(bell);
        r.appendChild(bellWrap);
        return r;
      }
      function localDayStart(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
      function calDateLabel(ts) {
        try {
          return new Date(ts).toLocaleDateString(isZh(S.locale) ? "zh-CN" : "en-US", { month: "short", day: "numeric", weekday: "short" });
        } catch (e) { return localDayKey(ts); }
      }
      // 组头文案：今天／明天给专门标注，其余给「日期 周几」
      function calDayHeadLabel(ts) {
        var diff = Math.round((localDayStart(ts) - calTodayStart()) / DAY_MS);
        var base = calDateLabel(ts);
        return diff === 0 ? t("calDayToday") + " · " + base : diff === 1 ? t("calDayTomorrow") + " · " + base : base;
      }
      function calTodayKey() { return localDayKey(Date.now()); }
      function calTomorrowKey() { return localDayKey(calTodayStart() + DAY_MS); }   // 从今天零点推：跨夏令时也不跳日
      // 本地筛选：当天（含今日／明日快捷档）→ 地区 → 重要性 → 关键词；结果按时间先后，缺时刻的排最后单独成组
      function calFilterEvents(events) {
        var q = String(S.cal.q || "").trim().toLowerCase();
        return events.filter(function (e) {
          if (!e) return false;
          if (S.cal.day && (finite(e.scheduledAt) ? localDayKey(e.scheduledAt) : "") !== S.cal.day) return false;
          if (S.cal.country !== "all" && e.country !== S.cal.country) return false;
          if (S.cal.minImp > 0 && !(finite(e.importance) && e.importance >= S.cal.minImp)) return false;
          if (q) {
            var hay = (String(e.title || "") + " " + String(e.titleEn || "") + " " + countryLabel(e.country)).toLowerCase();
            if (hay.indexOf(q) < 0) return false;
          }
          return true;
        }).sort(function (a, b) {
          return (finite(a.scheduledAt) ? a.scheduledAt : Infinity) - (finite(b.scheduledAt) ? b.scheduledAt : Infinity);
        });
      }
      function calEventDay(e) { return finite(e.scheduledAt) ? localDayKey(e.scheduledAt) : ""; }
      // 事件列表（按本地日期分组）。只重建列表区：关键词输入时页面其余部分（含输入框本身）原样不动
      function fillCalList(box, events) {
        clear(box);
        var shown = calFilterEvents(events);
        if (!shown.length) {
          box.appendChild(el("div", "empty", events.length ? t("calNoMatch") : t("calEmpty")));
          return;
        }
        var lastDay = null;
        shown.forEach(function (e) {
          var dk = calEventDay(e);
          if (dk !== lastDay) {
            lastDay = dk;
            var h = el("div", "cal-day-head");
            h.setAttribute("data-cal-dayhead", dk);
            var n = shown.filter(function (x) { return calEventDay(x) === dk; }).length;
            h.appendChild(el("b", null, dk ? calDayHeadLabel(e.scheduledAt) : t("calTimeUnknown")));
            h.appendChild(el("span", "tiny muted", tn("calEventOne", "calEventsN", n)));
            box.appendChild(h);
          }
          box.appendChild(calendarEventRow(e));
        });
      }
      function renderCalendar(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("calTitle")));
        // 翻窗：跨度 ≤62 天（契约 §1 入参表）；缺省窗口由挂载按本地今天起 7 天取
        var win = (S.snaps.calendar && S.snaps.calendar.data && S.snaps.calendar.data.window) || null;
        var span = win && finite(win.toMs) && finite(win.fromMs) ? win.toMs - win.fromMs : 7 * DAY_MS;
        var prevB = el("button", "outline", t("calPrev"));
        prevB.setAttribute("type", "button");
        pkey(prevB, "cal-prev");
        prevB.addEventListener("click", function () {
          var base = win && finite(win.fromMs) ? win.fromMs : calTodayStart();
          shiftCalendarWindow(base - span, base - span + span);
        });
        head.appendChild(prevB);
        var nextB = el("button", "outline", t("calNextW"));
        nextB.setAttribute("type", "button");
        pkey(nextB, "cal-next");
        nextB.addEventListener("click", function () {
          var base = win && finite(win.fromMs) ? win.fromMs : calTodayStart();
          shiftCalendarWindow(base + span, base + span + span);
        });
        head.appendChild(nextB);
        var todayB = el("button", "outline", t("calToday"));
        todayB.setAttribute("type", "button");
        pkey(todayB, "cal-window-today");
        todayB.addEventListener("click", function () {
          S.cal.fromMs = null; S.cal.toMs = null; S.cal.day = null;
          S.cal.pulledFor = null; S.cal.atTimeFor = null;
          dropStaleIntent("calendar");   // 窗口变了：旧窗口的帧撤下（R05）
          render();
          void fetchSection("calendar", sectionParams("calendar"));
          sendVisibility();
        });
        head.appendChild(todayB);
        page.appendChild(head);
        var snap = S.snaps.calendar;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        var days = Array.isArray(d.days) ? d.days : [];
        var events = Array.isArray(d.events) ? d.events : [];
        // 顶部日期条：每天事件数与重要事件数，点选跳到当天（本地过滤）；今天那一格描边
        if (days.length) {
          var week = el("div", "week");
          var todayK = calTodayKey();
          days.forEach(function (day) {
            var b = el("button", S.cal.day === day.date ? "sel" : "");
            b.setAttribute("type", "button");
            b.setAttribute("data-cal-day", day.date);
            pkey(b, "cal-day:" + day.date);
            b.setAttribute("aria-label", day.date + " · " + tf(day.count === 1 ? "calCountOne" : "calCount", day.count, day.important));
            if (day.date === todayK) b.classList.add("today");
            var wd = "";
            try { wd = new Date(day.date + "T00:00:00").toLocaleDateString(isZh(S.locale) ? "zh-CN" : "en-US", { weekday: "short" }); }
            catch (e0) { wd = day.date; }
            b.appendChild(el("span", "tiny muted", wd));
            b.appendChild(el("b", "num", String(day.date).slice(8, 10)));
            b.appendChild(el("span", day.important > 0 ? "tiny warn" : "tiny muted", day.count > 0 ? String(day.count) : "·"));
            b.addEventListener("click", function () {
              S.cal.day = S.cal.day === day.date ? null : day.date;
              render();
            });
            week.appendChild(b);
          });
          page.appendChild(week);
        }
        // 临近事件倒计时：页面本地钟（setInterval 1 秒、页面隐藏即停），不等于网络刷新
        var next = d.nextEvent;
        if (next) {
          var line = el("div", "cal-top");
          line.appendChild(el("span", "small muted", t("calNext")));
          line.appendChild(el("b", null, eventTitle(next)));
          line.appendChild(el("span", "tiny muted", t("calLocal")));
          line.appendChild(el("div", "grow"));
          if (finite(next.scheduledAt)) {
            var cd = el("span", "num warn");
            cd.setAttribute("data-countdown", "");
            cd.textContent = fmtCountdown(next.scheduledAt - Date.now());
            line.appendChild(cd);
            S._countdownUntil = next.scheduledAt;
          }
          page.appendChild(line);
        } else S._countdownUntil = null;
        // 快捷档：全部日期 / 今日 / 明日（按本地日历日；周历条上对应的格子同时高亮）
        var presets = el("div", "cal-presets");
        presets.setAttribute("role", "group");
        presets.setAttribute("aria-label", t("calDayPreset"));
        var todayCk = calTodayKey(), tomorrowCk = calTomorrowKey();
        [[null, "calAllDaysTab", "all"], [todayCk, "calTodayTab", "today"], [tomorrowCk, "calTomorrowTab", "tomorrow"]].forEach(function (p) {
          var on = p[0] === null ? !S.cal.day : S.cal.day === p[0];
          var b = el("button", on ? "sel" : "", t(p[1]));
          b.setAttribute("type", "button");
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.setAttribute("data-cal-preset", p[2]);
          pkey(b, "cal-preset:" + p[2]);
          b.addEventListener("click", function () { S.cal.day = p[0]; render(); });
          presets.appendChild(b);
        });
        page.appendChild(presets);
        // 筛选行：地区（由 countries 派生）＋重要性＋关键词——全部本地，不发任何请求
        var filterRow = el("div", "topline");
        filterRow.style.padding = "10px 0";
        var countries = Array.isArray(d.countries) ? d.countries : [];
        var allB = el("button", S.cal.country === "all" ? "sel" : "", t("calCountryAll"));
        allB.setAttribute("type", "button");
        pkey(allB, "cal-country:all");
        allB.addEventListener("click", function () { S.cal.country = "all"; render(); });
        filterRow.appendChild(allB);
        countries.forEach(function (c) {
          var b = el("button", S.cal.country === c.id ? "sel" : "", countryLabel(c.id) + " " + (finite(c.count) ? c.count : ""));
          b.setAttribute("type", "button");
          b.setAttribute("data-cal-country", c.id);
          pkey(b, "cal-country:" + c.id);
          b.addEventListener("click", function () { S.cal.country = c.id; render(); });
          filterRow.appendChild(b);
        });
        filterRow.appendChild(el("div", "grow"));
        var impSel = el("select");
        impSel.setAttribute("aria-label", t("importance"));
        pkey(impSel, "cal-imp");
        [[0, "calImpAll"], [3, "calImpN"], [4, "calImpN"], [5, "calImpN"]].forEach(function (pair) {
          var o = el("option", null, pair[0] === 0 ? t("calImpAll") : tf(pair[1], pair[0]));
          o.value = String(pair[0]);
          if (S.cal.minImp === pair[0]) o.selected = true;
          impSel.appendChild(o);
        });
        impSel.addEventListener("change", function () { S.cal.minImp = Number(impSel.value) || 0; render(); });
        filterRow.appendChild(impSel);
        var listBox = el("div");
        listBox.setAttribute("data-cal-list", "");
        var qIn = el("input");
        qIn.setAttribute("type", "text");
        qIn.setAttribute("placeholder", t("calSearchPh"));
        qIn.setAttribute("aria-label", t("calSearchPh"));
        qIn.setAttribute("data-pkey", "cal-q");
        qIn.value = S.cal.q || "";
        // 关键词只重列事件列表，绝不整页重渲：换掉输入框会打断输入法、丢光标（R10）。
        // 组合中（拼音字母还在候选）不筛，组合结束那一拍按最终文本筛。
        var composing = false;
        qIn.addEventListener("compositionstart", function () { composing = true; });
        qIn.addEventListener("compositionend", function () { composing = false; S.cal.q = qIn.value; fillCalList(listBox, events); });
        qIn.addEventListener("input", function () {
          if (composing) return;
          S.cal.q = qIn.value;
          fillCalList(listBox, events);
        });
        filterRow.appendChild(qIn);
        page.appendChild(filterRow);
        fillCalList(listBox, events);
        page.appendChild(listBox);
        // 覆盖范围如实：仅内置央行日程时明确标注，不暗示覆盖全部经济数据（契约 §3.6）
        if (d.coverage && d.coverage.note === "builtin-central-bank-schedule") {
          page.appendChild(el("div", "footer-note", t("calCoverage")));
        }
        content.appendChild(page);
      }
      function calTodayStart() {
        var d = new Date();
        d.setHours(0, 0, 0, 0);
        return d.getTime();
      }
      function shiftCalendarWindow(fromMs, toMs) {
        var MAX_SPAN = 62 * DAY_MS;
        if (!(toMs - fromMs > 0) || toMs - fromMs > MAX_SPAN) return;   // 跨度 ≤62 天
        S.cal.fromMs = fromMs;
        S.cal.toMs = toMs;
        S.cal.day = null;
        S.cal.pulledFor = null;
        S.cal.atTimeFor = null;
        dropStaleIntent("calendar");   // 窗口变了：旧窗口的帧撤下（R05）
        render();
        void fetchSection("calendar", sectionParams("calendar"));
        sendVisibility();   // 窗口进了采集需求（契约 §6）
      }
      /* ---------- 一级页：资讯（契约 §3.7；R06 合并 / R07 检索） ---------- */
      // 链接只走 safeUrl 且经 openExternal（契约 §7.6）；safeUrl 为 null 只出文本
      function newsLinkBtn(safeUrl) {
        var link = el("button", "small muted", t("safeLink") + " ›");
        link.setAttribute("type", "button");
        link.setAttribute("data-tool", "news-link");
        (function (url) {
          link.addEventListener("click", function () {
            if (window.zcode && typeof window.zcode.openExternal === "function") window.zcode.openExternal({ href: url });
          });
        })(safeUrl);
        return link;
      }
      function newsDedupe(items) {
        var out = [];
        var seen = {};
        (items || []).forEach(function (n) {
          if (!n || !n.id || seen[n.id]) return;
          seen[n.id] = true;
          out.push(n);
        });
        return out.sort(function (a, b) { return (b.publishedAt || 0) - (a.publishedAt || 0); });
      }
      function newsAtTop() {
        if (S.page !== "news") return true;   // 不在资讯页＝不在阅读，直接合并
        var pg = $("mktContent").querySelector(".page");
        return !pg || pg.scrollTop <= 4;
      }
      // R06：首屏刷新按流 cursor 与 queryKey 合并、按 id 去重；非顶部进「待查看」；reset:true 才清该流
      function mergeNewsSnap() {
        var snap = S.snaps.news;
        if (!snap || !snap.data) return;
        var d = snap.data;
        var streams = Array.isArray(d.streams) ? d.streams : [];
        // 只有续页／重试的回包（这一帧自己的入参带 cursors）才按「部分」合并——不看共享的 loadingMore：
        // 首屏刷新若恰好赶在续页在途时到达，仍是首屏帧，新条目该进顶部或「待查看」，不该被当成续页接到末尾
        var partial = !!(S.snapParams.news && S.snapParams.news.cursors);
        // 流状态按源合并：带 cursors 的续页／重试请求只回列出的源，回包里没有的源（含失败行与重试入口）必须原样保留
        S.news.streams = mergeNewsStreams(S.news.streams, streams, partial);
        S.news.bookmarks = Array.isArray(d.bookmarks) ? d.bookmarks : [];   // 收藏清单（范围＝全部收藏，契约 §3.7）
        var resetProviders = [];
        streams.forEach(function (st) {
          if (st && st.reset === true) resetProviders.push(st.providerId);
        });
        if (resetProviders.length) {
          S.news.items = S.news.items.filter(function (n) { return resetProviders.indexOf(n.providerId) < 0; });
          S.news.resetNote = resetProviders.map(function (pid) { return sourceName(pid); }).join("、");
        }
        var incoming = Array.isArray(d.items) ? d.items : [];
        if (partial) {
          // 续页：只并入返回的条目（带 cursors 的请求只续列出的源）
          S.news.items = newsDedupe(S.news.items.concat(incoming));
        } else if (newsAtTop() || !S.news.items.length) {
          S.news.items = newsDedupe(incoming.concat(S.news.items));
          S.news.pend = [];
        } else {
          var fresh = incoming.filter(function (n) { return n && !S.news.items.some(function (o) { return o.id === n.id; }); });
          if (fresh.length) S.news.pend = newsDedupe(S.news.pend.concat(fresh));
        }
        streams.forEach(function (st) {
          if (!st) return;
          if (st.cursor != null) S.news.cursors[st.providerId] = st.cursor; else delete S.news.cursors[st.providerId];
          S.news.hasMore[st.providerId] = st.hasMore === true;
        });
      }
      // 首屏回包整表替换；续页／重试回包只替换它列出的源（顺序沿用旧表，新源排最后）
      function mergeNewsStreams(prev, incoming, partial) {
        if (!partial) return incoming;
        var old = prev || [];
        var out = old.map(function (st0) {
          var nu = incoming.filter(function (st) { return st && st0 && st.providerId === st0.providerId; })[0];
          return nu || st0;
        });
        return out.concat(incoming.filter(function (st) {
          return st && !old.some(function (st0) { return st0 && st0.providerId === st.providerId; });
        }));
      }
      function insertNewsPending() {
        S.news.items = newsDedupe(S.news.pend.concat(S.news.items));
        S.news.pend = [];
        render();
      }
      // 加载更多（only 省略）／单流重试（only＝源 id）：单飞——在途期间重复点击不再发；按钮转「加载中…」
      function loadMoreNews(only) {
        if (S.news.loadingMore) return;
        var cursors = {};
        if (only) {
          var st0 = (S.news.streams || []).filter(function (x) { return x && x.providerId === only; })[0];
          cursors[only] = st0 && typeof st0.cursor === "string" && st0.cursor ? st0.cursor : "";   // 空 cursor＝重取该源首屏
        } else {
          Object.keys(S.news.cursors).forEach(function (k) { cursors[k] = S.news.cursors[k]; });
        }
        S.news.loadingMore = true;
        render();
        void fetchSection("news", { cursors: cursors, limit: 20 }).then(function () { S.news.loadingMore = false; render(); });
      }
      // 链接行（收藏清单里不在各流的条目：正文未加载、不持久化）：标题位给链接主机名，不编造标题
      function bookmarkLinkLabel(n) {
        var u = String(n.safeUrl || n.url || "");
        if (!u) return t("newsBookmarkNoUrl");
        try { return new URL(u).host || u; } catch (e) { return u; }
      }
      // listId 区分同一条资讯出现的位置（时间轴／检索结果／离线查找）：焦点键带位置，同一页两处出现也不重键
      function newsItemRow(n, listId) {
        var art = el("article", "news-item");
        art.setAttribute("data-news-id", n.id || "");
        var read = S.news.read[n.id] === true;
        var dot = el("span", "timeline" + (read ? "" : " new"));
        dot.setAttribute("title", read ? "" : tn("newsNewOne", "newsNewN", 1));
        art.appendChild(dot);
        var left = el("div", "grow");
        left.appendChild(el("div", "small muted",
          fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "") +
          (n.official ? " · " + t("newsOfficial") : "")));
        left.appendChild(el("h3", null, n.title || (n.linkOnly ? bookmarkLinkLabel(n) : "")));
        if (finite(n.importance) && n.importance > 0) {   // 重要性评级照源的 1–5 星显示；源没给就没有，不猜
          var starsN = Math.max(1, Math.min(5, Math.round(n.importance)));
          var stars = el("span", "warn tiny news-imp", "★".repeat(starsN));
          stars.title = tn("calImpOne", "calImpN", starsN);
          left.appendChild(stars);
        }
        if (n.summary) left.appendChild(el("p", "small", n.summary));
        (Array.isArray(n.tags) ? n.tags : []).slice(0, 4).forEach(function (tag) {
          left.appendChild(el("span", "badge", String(tag)));
          left.appendChild(document.createTextNode(" "));
        });
        if (n.safeUrl) left.appendChild(newsLinkBtn(n.safeUrl));
        else if (n.url) left.appendChild(el("span", "tiny muted", t("deadLink")));
        art.appendChild(left);
        var bm = iconBtn("bookmark", n.bookmarked ? t("bookmarkOff") : t("bookmark"), "bookmark", "news-bookmark:" + (listId || "tl") + ":" + String(n.id || ""));
        if (n.bookmarked) bm.classList.add("sel");
        bm.addEventListener("click", function (ev) {
          ev.stopPropagation();
          void doAction({ action: "news.bookmark", id: n.id, providerId: n.providerId, url: n.url || undefined, on: !n.bookmarked })
            .then(function (res) { if (res && res.ok) showToast(n.bookmarked ? t("bookmarkOffed") : t("bookmarked")); });
        });
        art.appendChild(bm);
        art.addEventListener("click", function () {
          if (!S.news.read[n.id]) { S.news.read[n.id] = true; dot.classList.remove("new"); }   // 阅读状态保留在内存（R06）
        });
        return art;
      }
      // R07：资讯检索。回车才发；切换关键词丢弃旧回包（seq 守卫）；unavailable 说明原因＋离线查找带明确范围
      function newsSearchRun(kw) {
        var word = String(kw == null ? "" : kw).trim();
        S.news.searchKw = word;
        S.news.offlineHits = null;
        S.news.searchRes = null; S.news.searchErr = null; S.news.searchCursor = null; S.news.searchHasMore = false;
        S.news.searchPaging = false;
        if (!word || word.length < 1 || word.length > 32) { S.news.searching = false; render(); return; }   // 上限 32＝引擎 news.search 契约
        var seq = ++S.news.searchSeq;
        S.news.searching = true;   // 在途状态可见：发出即显示，回包或出错才撤
        render();
        callTool("market_snapshot", { section: "news", params: { search: { keyword: word } } }).then(function (raw) {
          if (seq !== S.news.searchSeq) return;   // 切换关键词：旧回包丢弃（取消语义）
          S.news.searching = false;
          var res = parseRes(raw);
          if (!res || res.ok === false || !res.data) {
            S.news.searchErr = res && res.error ? errText(res.error) : t("ns_generic");
            render();
            return;
          }
          var s = res.data.search || {};
          if (s.status === "ok") {
            S.news.searchRes = s;
            S.news.searchCursor = typeof s.cursor === "string" ? s.cursor : null;
            S.news.searchHasMore = s.hasMore === true;
          } else {
            S.news.searchErr = s.reason ? (t("ns_" + s.reason) !== "ns_" + s.reason ? t("ns_" + s.reason) : s.reason) : t("ns_generic");
          }
          render();
        }).catch(function () {
          if (seq !== S.news.searchSeq) return;
          S.news.searching = false;
          S.news.searchErr = t("ns_generic");
          render();
        });
      }
      // 检索结果的游标翻页：单飞（在途期间重复点击不再发）；失败时已有结果不动、按钮恢复可点
      function newsSearchMore() {
        if (!S.news.searchCursor || S.news.searchPaging) return;
        var word = S.news.searchKw;
        var cursor = S.news.searchCursor;
        var seq = ++S.news.searchSeq;
        S.news.searchPaging = true;
        render();
        callTool("market_snapshot", { section: "news", params: { search: { keyword: word, cursor: cursor } } }).then(function (raw) {
          if (seq !== S.news.searchSeq) return;
          S.news.searchPaging = false;
          var res = parseRes(raw);
          var s = res && res.ok && res.data ? res.data.search : null;
          if (s && s.status === "ok" && Array.isArray(s.items)) {
            S.news.searchRes = Object.assign({}, s, { items: (S.news.searchRes ? S.news.searchRes.items : []).concat(s.items) });
            S.news.searchCursor = typeof s.cursor === "string" ? s.cursor : null;
            S.news.searchHasMore = s.hasMore === true;
          }
          render();
        }).catch(function () {
          if (seq !== S.news.searchSeq) return;
          S.news.searchPaging = false;
          render();
        });
      }
      function newsOfflineFind() {
        // 以输入框里现在的词为准（没按回车也能查）；输入框不在时退回上次检索词。不改 searchKw：
        // 在途的在线检索回包按它落标题，这里动了会把旧词的结果标成新词
        var box = $("mktContent").querySelector('[data-pkey="news-search"]');
        var word = String((box && box.value ? box.value : S.news.searchKw) || "").trim().toLowerCase();
        if (!word) { showToast(t("newsOfflineNeedKw")); return; }   // 空词：给出提示，不做无声的死按钮
        S.news.offlineHits = S.news.items.filter(function (n) {
          return (String(n.title || "") + " " + String(n.summary || "")).toLowerCase().indexOf(word) >= 0;
        });
        render();
      }
      function renderNews(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var avail = (S.news.streams || []).filter(function (s) { return s && s.error == null; }).length;
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("newsTitle")));
        head.appendChild(el("span", "small muted", tn("newsSourceOne", "newsStreamsN", avail || "—")));
        page.appendChild(head);
        var snap = S.snaps.news;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        // 页签：全部 / 关注 / 重要（重要性 ≥ 3 星）/ 收藏 ＋ 来源筛选（sources[]）
        var tabs = el("div", "flex wrap");
        var anyRated = S.news.items.some(function (n) { return n && finite(n.importance); });
        [["all", "newsAll"], ["rel", "newsRel"], ["imp", "newsImp"], ["fav", "newsFav"]].forEach(function (pair) {
          var b = el("button", S.news.tab === pair[0] ? "sel" : "", t(pair[1]));
          b.setAttribute("type", "button");
          b.setAttribute("data-news-tab", pair[0]);
          pkey(b, "news-tab:" + pair[0]);
          // 没有任何评级时不给「重要」入口（点了只会是空白）：禁用并写明原因；正停在该页签上时保留，方便切走
          if (pair[0] === "imp" && !anyRated && S.news.tab !== "imp") disableWithReason(b, t("newsImpNA"), "news-tab-imp");
          b.addEventListener("click", function () { if (b.disabled) return; S.news.tab = pair[0]; render(); });
          tabs.appendChild(b);
        });
        tabs.appendChild(el("div", "grow"));
        var srcSel = el("select");
        srcSel.setAttribute("aria-label", tn("newsSourceOne", "newsStreamsN", avail || "—"));   // 与可见表头同口径（@1 占位符要替换，S8 第二轮）
        pkey(srcSel, "news-source");
        var allOpt = el("option", null, t("calCountryAll"));
        allOpt.value = "all";
        srcSel.appendChild(allOpt);
        (Array.isArray(snap.data.sources) ? snap.data.sources : []).forEach(function (s) {
          var o = el("option", null, sourceName(s.providerId) + (s.available === false ? " · " + (s.reason ? gateText(s.reason) : "") : ""));
          o.value = s.providerId;
          if (S.news.source === s.providerId) o.selected = true;
          if (s.available === false) o.disabled = true;   // 不可用源不可选，原因写在文案里
          srcSel.appendChild(o);
        });
        srcSel.addEventListener("change", function () { S.news.source = srcSel.value; render(); });
        tabs.appendChild(srcSel);
        page.appendChild(tabs);
        // R07 检索行：回车才发；离线查找按钮（明确标注范围）
        var searchRow = el("div", "flex wrap");
        var sIn = el("input");
        sIn.setAttribute("type", "text");
        sIn.setAttribute("maxlength", "32");   // 与引擎 news.search 契约上限一致（挂载对超长回 invalid-input，不静默截断）
        sIn.setAttribute("placeholder", t("newsSearchPh"));
        sIn.setAttribute("aria-label", t("newsSearch"));
        sIn.setAttribute("data-pkey", "news-search");
        sIn.value = S.news.searchKw || "";
        sIn.style.maxWidth = "280px";
        sIn.addEventListener("keydown", function (ev) {
          // 回车才发（契约 D）；输入法用回车确认候选时不算（那一下是在组词，不是在提交）
          if (ev && ev.key === "Enter" && !ev.isComposing) newsSearchRun(sIn.value);
        });
        sIn.addEventListener("input", function () {
          if (String(sIn.value).trim() === String(S.news.searchKw || "")) return;
          // 切词即作废旧结果与在途回包（取消语义）。只就地清空结果区，不整页重渲——换掉输入框会打断输入法
          var had = !!(S.news.searchRes || S.news.searchErr || S.news.searching);
          S.news.searchSeq += 1;
          S.news.searchRes = null; S.news.searchErr = null; S.news.searchCursor = null; S.news.searchHasMore = false;
          S.news.searching = false; S.news.searchPaging = false;
          if (!had) return;
          var pg = sIn.closest ? sIn.closest(".page") : null;
          var area = pg ? pg.querySelector("[data-news-results]") : null;
          if (area) { clear(area); area.appendChild(el("div", "tiny muted", t("newsKwChanged"))); }
        });
        searchRow.appendChild(sIn);
        var goBtn = el("button", "outline", t("newsSearch"));
        goBtn.setAttribute("type", "button");
        pkey(goBtn, "news-search-go");
        goBtn.addEventListener("click", function () { newsSearchRun(sIn.value); });
        searchRow.appendChild(goBtn);
        var offBtn = el("button", "small muted", tf("newsSearchOffline", S.news.items.length));   // tf 带替换：占位符 @1 换成真实条数（S8 第二轮）
        offBtn.setAttribute("type", "button");
        offBtn.setAttribute("data-tool", "news-offline");
        pkey(offBtn, "news-offline");
        offBtn.addEventListener("click", newsOfflineFind);
        searchRow.appendChild(offBtn);
        page.appendChild(searchRow);
        // R06：非顶部时的新消息条（点击才插入）
        if (S.news.pend.length) {
          var pendBtn = el("button", "outline", tn("newsNewOne", "newsNewN", S.news.pend.length));
          pendBtn.setAttribute("type", "button");
          pendBtn.setAttribute("data-tool", "news-pending");
          pkey(pendBtn, "news-pending");
          pendBtn.style.margin = "8px 0";
          pendBtn.addEventListener("click", insertNewsPending);
          page.appendChild(pendBtn);
        }
        if (S.news.resetNote) {
          var note = el("div", "small warn", tf("newsResetNote", S.news.resetNote));
          page.appendChild(note);
          S.news.resetNote = null;
        }
        // 一条流失败不影响其它流：该流位置显示自己的 error.code 与重试（契约 §3.7 / D）
        (S.news.streams || []).forEach(function (st) {
          if (!st || !st.error) return;
          var errLine = el("div", "form-row");
          errLine.setAttribute("data-news-stream", st.providerId || "");
          errLine.appendChild(el("span", "grow warn", sourceName(st.providerId) + " · " + errText(st.error)));
          var retry = el("button", "outline", t("newsRetry"));
          retry.setAttribute("type", "button");
          retry.setAttribute("data-tool", "news-retry");
          pkey(retry, "news-retry:" + String(st.providerId || ""));
          if (S.news.loadingMore) { retry.disabled = true; retry.textContent = t("newsLoadingMore"); }   // 在途期间不重发
          else retry.addEventListener("click", function () { loadMoreNews(st.providerId); });   // 空 cursor＝重取该源首屏
          errLine.appendChild(retry);
          page.appendChild(errLine);
        });
        // 检索结果区（在途：状态行；ok：游标翻页；unavailable：原因＋离线范围）。独立容器：切词时只就地清空这一块
        var resArea = el("div");
        resArea.setAttribute("data-news-results", "");
        resArea.setAttribute("role", "status");
        resArea.setAttribute("aria-live", "polite");
        page.appendChild(resArea);
        if (S.news.searching) resArea.appendChild(el("div", "small muted", t("newsSearching")));
        if (S.news.searchErr) {
          var errBox = el("div", "small warn");
          errBox.textContent = S.news.searchErr;
          resArea.appendChild(errBox);
        }
        if (S.news.searchRes) {
          resArea.appendChild(el("h3", null, t("newsSearch") + " · " + S.news.searchKw));
          if (!S.news.searchRes.items.length) resArea.appendChild(el("div", "empty", t("searchEmpty")));
          S.news.searchRes.items.slice(0, 30).forEach(function (n) { resArea.appendChild(newsItemRow(n, "sr")); });
          if (S.news.searchHasMore) {
            var smore = el("button", "outline", S.news.searchPaging ? t("newsLoadingMore") : t("newsLoadMore"));
            smore.setAttribute("type", "button");
            pkey(smore, "news-search-more");
            smore.addEventListener("click", newsSearchMore);
            if (S.news.searchPaging) smore.disabled = true;   // 在途期间不重发
            resArea.appendChild(smore);
          }
        }
        if (S.news.offlineHits) {
          resArea.appendChild(el("div", "tiny muted", t("newsOfflineHit")));
          if (!S.news.offlineHits.length) resArea.appendChild(el("div", "empty", t("searchEmpty")));
          S.news.offlineHits.slice(0, 30).forEach(function (n) { resArea.appendChild(newsItemRow(n, "off")); });
        }
        // 主时间轴（按页签与来源本地过滤）。收藏页签范围＝全部收藏（契约 §3.7）：已加载的条目出整行；
        // 不在各流里的书签（滚出加载窗口 / 该流已重载）按链接行出，只可打开 safeUrl
        var items = S.news.items;
        if (S.news.tab === "rel") items = items.filter(function (n) { return n.relevant === true; });
        else if (S.news.tab === "imp") items = items.filter(function (n) { return finite(n.importance) && n.importance >= NEWS_IMPORTANT_MIN; });
        else if (S.news.tab === "fav") {
          items = items.filter(function (n) { return n.bookmarked === true; });
          var loadedIds = {};
          items.forEach(function (n) { if (n && n.id) loadedIds[n.id] = true; });
          S.news.bookmarks.forEach(function (b) {
            if (!b || !b.id || loadedIds[b.id]) return;
            items.push({ id: b.id, providerId: b.providerId, url: b.url || null, safeUrl: b.safeUrl || null, publishedAt: b.at, bookmarked: true, linkOnly: true });
          });
        }
        if (S.news.source !== "all") items = items.filter(function (n) { return n.providerId === S.news.source; });
        if (S.news.tab === "fav" && items.length) page.appendChild(el("div", "tiny muted", tf(items.length === 1 ? "newsBookmarksScopeOne" : "newsBookmarksScope", items.length)));
        if (!items.length && !S.news.searchRes && !S.news.offlineHits) page.appendChild(el("div", "empty", S.news.tab === "imp" ? t("newsImpEmpty") : t("newsEmpty")));
        items.slice(0, 60).forEach(function (n) { page.appendChild(newsItemRow(n, "tl")); });
        // 加载更多：带 cursors 只续列出的源（契约 §3.7）
        var canMore = Object.keys(S.news.cursors).some(function (k) { return S.news.hasMore[k]; });
        if (canMore) {
          var moreWrap = el("div", "flex");
          moreWrap.style.marginTop = "12px";
          moreWrap.appendChild(el("div", "grow"));
          var more = el("button", "outline", t("newsLoadMore"));
          more.setAttribute("type", "button");
          more.setAttribute("data-tool", "news-more");
          pkey(more, "news-more");
          if (S.news.loadingMore) { more.disabled = true; more.textContent = t("newsLoadingMore"); }   // 在途期间不重发
          else more.addEventListener("click", function () { loadMoreNews(); });
          moreWrap.appendChild(more);
          moreWrap.appendChild(el("div", "grow"));
          page.appendChild(moreWrap);
        }
        content.appendChild(page);
      }
      /* ---------- 一级页：预警（契约 §3.8；R18 通道未开放不投递） ---------- */
      function alertTargetText(rule) {
        if (rule.instrumentId) {
          var row = rowById(rule.instrumentId);
          return row ? rowLabel(row) : rule.instrumentId;
        }
        if (rule.eventId) {
          var cs = S.snaps.calendar;
          var evs = cs && cs.data && Array.isArray(cs.data.events) ? cs.data.events : [];
          var hit = evs.filter(function (e) { return e.id === rule.eventId; })[0];
          return (hit ? eventTitle(hit) : rule.eventId);
        }
        if (rule.exchange) return String(rule.exchange);
        return "—";
      }
      function alertTypeText(type) {   // 规则类型 → 人话（契约 §3.8 的 7 个类型；词典没收录的码照原样显示）
        var k = "at_" + type;
        return t(k) !== k ? t(k) : String(type);
      }
      function alertRuleDesc(rule) {
        var bits = [alertTypeText(rule.type)];
        bits.push(alertTargetText(rule));
        // 日历类、时钟类的阈值是提前分钟数：带单位写，不和价格阈值混成一个光秃秃的数
        if (finite(rule.threshold)) bits.push(rule.type === "calendar_before" || rule.type === "trading_clock"
          ? tf("alertLead", Math.round(rule.threshold))
          : fmtNum(rule.threshold, rule.threshold % 1 ? 2 : 0));
        if (rule.direction && t("dir_" + rule.direction) !== "dir_" + rule.direction) bits.push(t("dir_" + rule.direction));
        if (finite(rule.cooldownMs)) bits.push(tf("alertCdMin", Math.round(rule.cooldownMs / 60000)));
        if (rule.oneShot) bits.push(t("alertOnce"));
        if (rule.state && t("as_" + rule.state) !== "as_" + rule.state) bits.push(t("as_" + rule.state));
        else if (rule.state) bits.push(rule.state);
        return bits.filter(Boolean).join(" · ");
      }
      function renderAlerts(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("alertsTitle")));
        var create = el("button", "primary", "＋ " + t("alertNew"));
        create.setAttribute("type", "button");
        create.setAttribute("data-tool", "alert-new");
        pkey(create, "alert-new");
        create.addEventListener("click", function () {
          var rows = (S.snaps.watch && S.snaps.watch.data && S.snaps.watch.data.items) || [];
          openAlertDialog(rows.length ? rows[0].instrumentId : (S.detail.instrumentId || null));
        });
        head.appendChild(create);
        page.appendChild(head);
        var snap = S.snaps.alerts;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        var settings = d.settings || {};
        var channel = d.channel || {};
        // 通道未开放（芯片关/hidden）：禁用「启用预警」并按 reason 说明——无真实通道不开放（R18）
        if (channel.available === false) {
          var chanNote = el("div", "banner");
          chanNote.textContent = t("alertChanOff") + " · " +
            (channel.reason === "chip-disabled" ? t("chipEnable") + " ✕" : channel.reason === "chip-hidden" ? t("chip_hidden") : (channel.reason || ""));
          page.appendChild(chanNote);
        }
        // 设置块（总开关 / 静默时段（可跨午夜）/ 默认冷却 / 宠物通知未接通）
        page.appendChild(el("h3", null, t("alertSettings")));
        var master = makeSwitch(!!settings.enabled, t("setAlertOn"), function () {
          void doAction({ action: "alert.settings", enabled: !settings.enabled });
        }, "alert-master");
        if (channel.available === false) {
          disableWithReason(master, t("alertChanOff"), "alerts-master");
        }
        {   // 同上：预警总开关已开时，旁边不再显示「预警默认关闭」
          var aOff1 = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings;
          page.appendChild(setRow(t("setAlertOn"), aOff1 && aOff1.enabled ? "" : t("alertOffNote"), master));
        }
        var qs = el("input");
        qs.setAttribute("type", "text");
        qs.setAttribute("aria-label", t("quietStart"));
        qs.setAttribute("data-pkey", "alert-quiet-start");
        qs.value = settings.quietStart || "23:00";
        qs.style.width = "84px";
        qs.addEventListener("change", function () {
          if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(qs.value.trim())) void doAction({ action: "alert.settings", quietStart: qs.value.trim() });
          else showToast(t("err_invalid_input"));
        });
        page.appendChild(setRow(t("quietStart"), t("quietCross"), qs));
        var qe = el("input");
        qe.setAttribute("type", "text");
        qe.setAttribute("aria-label", t("quietEnd"));
        qe.setAttribute("data-pkey", "alert-quiet-end");
        qe.value = settings.quietEnd || "06:00";
        qe.style.width = "84px";
        qe.addEventListener("change", function () {
          if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(qe.value.trim())) void doAction({ action: "alert.settings", quietEnd: qe.value.trim() });
          else showToast(t("err_invalid_input"));
        });
        page.appendChild(setRow(t("quietEnd"), null, qe));
        var cdIn = el("input");
        cdIn.setAttribute("type", "number");
        cdIn.setAttribute("aria-label", t("setCooldown"));
        cdIn.setAttribute("data-pkey", "alert-cooldown");
        cdIn.style.width = "80px";
        cdIn.value = String(finite(settings.defaultCooldownMin) ? settings.defaultCooldownMin : 15);
        cdIn.addEventListener("change", function () {
          var v = Math.max(1, Math.min(1440, Math.round(Number(cdIn.value) || 15)));
          void doAction({ action: "alert.settings", defaultCooldownMin: v });
        });
        page.appendChild(setRow(t("setCooldown"), null, cdIn));
        // 宠物通知：通道未接通（挂载对「打开」回 unsupported）——只给禁用的开关＋原因，不留点了没反应的假开关
        var pet = makeSwitch(false, t("petNotify"), null, "alert-pet");
        disableWithReason(pet, t("petNotWired"), "alert-pet");
        page.appendChild(setRow(t("petNotify"), null, pet));
        var petRow = el("div", "small warn");
        petRow.textContent = t("petNotWired");   // 如实标注，不暗示会通知
        page.appendChild(petRow);
        // 规则列表
        page.appendChild(el("h3", null, tf("alertEnabledN", (d.rules || []).filter(function (r) { return r.enabled; }).length, (d.rules || []).length) +
          " · " + tn("alertRuleOne", "alertRulesN", (d.rules || []).length)));
        if (!(d.rules || []).length) page.appendChild(el("div", "empty", t("alertEmpty")));
        (d.rules || []).forEach(function (rule) {
          var r = el("div", "form-row");
          r.setAttribute("data-rule-id", rule.id || "");
          var left = el("div", "grow");
          left.appendChild(el("div", null, rule.title || alertTypeText(rule.type)));   // 没填标题：按类型说，不露类型码
          left.appendChild(el("div", "small muted", alertRuleDesc(rule)));
          r.appendChild(left);
          r.appendChild(makeSwitch(!!rule.enabled, t("alertOn"), function () {
            void doAction({ action: "alert.toggle", ruleId: rule.id, enabled: !rule.enabled });
          }, "alert-toggle:" + String(rule.id || "")));
          var del = iconBtn("close", t("alertDelete"), "alert-delete", "alert-delete:" + String(rule.id || ""));
          del.addEventListener("click", function () {
            void doAction({ action: "alert.delete", ruleId: rule.id });
          });
          r.appendChild(del);
          page.appendChild(r);
        });
        // 触发历史：时间、规则、状态与抑制原因
        page.appendChild(el("h3", null, t("alertHistory")));
        var hist = d.history || [];
        if (!hist.length) page.appendChild(el("div", "empty", t("historyEmpty")));
        hist.slice(-20).reverse().forEach(function (hh) {
          var r = el("div", "form-row");
          r.appendChild(el("span", "grow", hh.title || hh.ruleId || ""));
          r.appendChild(el("span", "small muted",
            fmtTime(hh.at) + " · " + (t("hist_" + hh.status) !== "hist_" + hh.status ? t("hist_" + hh.status) : hh.status) +
            (hh.suppressedReason ? " · " + (t("hist_reason_" + hh.suppressedReason) !== "hist_reason_" + hh.suppressedReason ? t("hist_reason_" + hh.suppressedReason) : String(hh.suppressedReason)) : "")));
          page.appendChild(r);
        });
        content.appendChild(page);
      }

