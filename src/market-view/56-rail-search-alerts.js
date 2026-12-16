      /* ---------- 右栏「市场脉搏」 ---------- */
      function block(x) { return x && x.data ? x.data : null; }
      // 右栏各块独立降级（契约 §3.5）：块失败且没有保底数据 → 显示原因；只有过期数据 → 标「缓存」
      function railBlockNote(box, blk, hasData) {
        if (!blk || typeof blk !== "object") return;
        if (blk.error && !hasData) box.appendChild(el("div", "small warn", errText(blk.error)));
        else if (blk.quality && blk.quality.freshness === "stale") box.appendChild(el("div", "tiny muted", t("railStale")));
      }
      // 交易所状态翻转时刻重拉右栏（契约 §3.5：clocks.data.nextChangeMs「视图据此重拉」）；太远的交给常规刷新
      var RAIL_MAX_WAIT_MS = 6 * 3600 * 1000;
      function scheduleRailRefetch() {
        if (S.railTimer) { clearTimeout(S.railTimer); S.railTimer = null; }
        var d = S.snaps.rail && S.snaps.rail.data;
        var cd = d && d.clocks && d.clocks.data;
        if (!cd || !finite(cd.now) || !finite(cd.nextChangeMs)) return;
        var wait = cd.now + cd.nextChangeMs - Date.now();
        if (wait > RAIL_MAX_WAIT_MS) return;
        S.railTimer = setTimeout(function () {
          S.railTimer = null;
          if (S.layout === "wide" && S.visible) void fetchSection("rail", {});
        }, Math.max(1000, wait + 1500));
      }
      function railClockData() {
        var snap = S.snaps.rail;
        var clocks = snap && snap.data && snap.data.clocks && snap.data.clocks.data ? snap.data.clocks.data : null;
        return clocks && clocks.global ? clocks : null;
      }
      function fillRail(rail) {
        clear(rail);
        var snap = S.snaps.rail;
        if (!snap || !snap.data) {
          rail.appendChild(el("div", "section-title", t("railTitle")));
          rail.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          return;
        }
        rail.appendChild(el("div", "section-title", t("railTitle")));
        // 全球交易时钟（状态如实；未验证标注）
        var clocks = block(snap.data.clocks) || {};
        var g = clocks.global || {};
        var cbox = el("div", "rail-item");
        var chead = el("div", "flex small muted");
        chead.appendChild(el("span", null, t("railClocks")));
        chead.appendChild(el("div", "grow"));
        cbox.appendChild(chead);
        ["SSE", "HKEX", "LSE", "US"].forEach(function (k) {
          var c = g[k];
          if (!c) return;
          var line = el("div", "flex");
          line.style.marginTop = "8px";
          line.appendChild(el("span", null, t("city_" + k) !== "city_" + k ? t("city_" + k) : k));
          line.appendChild(el("div", "grow"));
          var st = el("span", "small muted", mktStatusText(c.status || "unknown") + " · " + (c.localTime || "—"));
          if (c.verified === false) st.textContent += " · " + t("railUnverified");
          line.appendChild(st);
          cbox.appendChild(line);
        });
        railBlockNote(cbox, snap.data.clocks, Object.keys(g).length > 0);
        rail.appendChild(cbox);
        // 下一重要事件 + 倒计时（本地钟）+ 铃铛
        var evBlock = block(snap.data.event);
        var ebox = el("div", "rail-item");
        if (evBlock && evBlock.event) {
          var e = evBlock.event;
          ebox.appendChild(el("div", "small muted", t("railNext") + " · " + fmtTime(e.scheduledAt)));
          ebox.appendChild(el("b", null, e.title || ""));
          var cd = el("div", "rail-number num");
          cd.setAttribute("data-countdown", "");
          cd.textContent = fmtCountdown(evBlock.inMs);
          ebox.appendChild(cd);
          var star5 = el("div", "flex");
          var stars = el("span", "warn small", "★★★★★".slice(0, Math.max(1, e.importance || 1)));
          star5.appendChild(stars);
          star5.appendChild(el("div", "grow"));
          var bell = iconBtn("bell", t("createAlert"), "event-alert");
          bell.addEventListener("click", function () { openAlertDialog(null, e); });
          star5.appendChild(bell);
          ebox.appendChild(star5);
          S._countdownUntil = finite(e.scheduledAt) ? e.scheduledAt : null;
        } else {
          ebox.appendChild(el("div", "small muted", t("railNoEvent")));
          S._countdownUntil = null;
        }
        railBlockNote(ebox, snap.data.event, !!(evBlock && evBlock.event));
        rail.appendChild(ebox);
        // 关注资讯 3 条 + 查看全部
        var newsBlock = block(snap.data.news);
        var items = newsBlock && Array.isArray(newsBlock.items) ? newsBlock.items : [];
        rail.appendChild(el("div", "section-title", t("railNews")));
        items.slice(0, 3).forEach(function (n) {
          var box = el("div", "rail-item");
          box.appendChild(el("span", "small muted", fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "")));
          box.appendChild(el("b", null, n.title || ""));
          rail.appendChild(box);
        });
        railBlockNote(rail, snap.data.news, items.length > 0);
        var all = el("button", "small muted");
        all.setAttribute("type", "button");
        all.textContent = t("railAllNews") + " ›";
        pkey(all, "rail-news");
        all.addEventListener("click", function () { gotoPage("news"); });
        rail.appendChild(all);
      }
      // 页面本地钟（1 秒 tick；页面隐藏即停）。倒计时≠网络刷新；临近事件 ≤30 分钟提前重拉一次（R11），
      // 时点到了再补拉一次（否则「下一事件」停在已经过去的 event 上，要等挂载下一次推送才前移）
      setInterval(function () {
        if (!S.visible) return;
        if (S._countdownUntil) {
          var cd = $("mktContent").querySelector("[data-countdown]");
          if (cd) cd.textContent = fmtCountdown(S._countdownUntil - Date.now());
        }
        calPrePullTick();
        if (S.page === "diagnostics") updateProbeLabels();
      }, 1000);
      function calPrePullTick() {
        if (S.page !== "calendar") return;
        var snap = S.snaps.calendar;
        var next = snap && snap.data ? snap.data.nextEvent : null;
        if (!next || !finite(next.scheduledAt) || !next.id) return;
        var inMs = next.scheduledAt - Date.now();
        var input = { action: "refresh", scope: "calendar" };   // R11：动态 TTL 的视图侧入口
        if (finite(S.cal.fromMs) && finite(S.cal.toMs)) { input.fromMs = S.cal.fromMs; input.toMs = S.cal.toMs; }
        if (inMs <= 0) {
          if (S.cal.atTimeFor === next.id) return;   // 时点已到：每个事件只补拉一次，之后交给挂载的动态 TTL
          S.cal.atTimeFor = next.id;
          void callTool("market_action", input).catch(function () {});
          return;
        }
        if (inMs > CAL_PULL_MS) return;
        if (S.cal.pulledFor === next.id) return;   // 每个临近事件只触发一次提前重拉
        S.cal.pulledFor = next.id;
        void callTool("market_action", input).catch(function () {});
      }
      // 探测冷却是按源的（挂载同样按源计）：探了一个源，别的已准入源的按钮照常可点
      function probeRemainSec(providerId) { return Math.ceil(Math.max(0, (S.probeUntil[providerId] || 0) - Date.now()) / 1000); }
      function updateProbeLabels() {
        var nodes = $("mktContent").querySelectorAll("[data-probe-btn]");
        for (var i = 0; i < nodes.length; i++) {
          var b = nodes[i];
          var rem = probeRemainSec(String(b.getAttribute("data-pkey") || "").slice(6));   // 键＝probe:<源 id>
          if (rem > 0) {
            b.textContent = tf("probeCool", rem);
            b.disabled = true;
          } else if (b.getAttribute("data-probe-cd") === "1") {
            b.textContent = t("probeBtn");
            b.disabled = false;
            b.removeAttribute("data-probe-cd");
          }
        }
      }

      /* ---------- 搜索弹层（本地目录分页 + 在线开关；candidateId 为 null 禁用并说明 —— R07/R21/H） ---------- */
      function openSearch() {
        var body = el("div");
        var input = el("input");
        input.setAttribute("type", "text");
        input.setAttribute("placeholder", t("searchPh"));
        input.setAttribute("aria-label", t("searchTitle"));
        input.setAttribute("data-pkey", "search-input");
        input.style.width = "100%";
        input.style.margin = "12px 0";
        body.appendChild(input);
        var optRow = el("div", "flex small muted");
        var onlineTgl = el("input");
        onlineTgl.setAttribute("type", "checkbox");
        onlineTgl.checked = true;   // 在线搜索开关（缺省开；关掉则只查本地目录）
        onlineTgl.setAttribute("aria-label", t("searchOnlineTgl"));
        onlineTgl.setAttribute("data-pkey", "search-online");
        optRow.appendChild(onlineTgl);
        optRow.appendChild(el("label", null, t("searchOnlineTgl")));
        body.appendChild(optRow);
        var results = el("div", "results");
        results.setAttribute("data-scrollkey", "__results");
        body.appendChild(results);
        openDialog(t("searchTitle"), body);
        var timer = null;
        var lastKw = "";
        var offset = 0;
        function searchInput() {
          return { action: "search.instruments", keyword: String(lastKw).slice(0, 64), limit: 20, offset: offset, online: onlineTgl.checked === true };
        }
        var tail = { loading: null, more: null };   // 结果列表尾部的临时节点：加载占位、上一枚「更多结果」按钮
        function dropTail() {
          ["loading", "more"].forEach(function (k) {
            if (tail[k] && tail[k].parentNode === results) results.removeChild(tail[k]);
            tail[k] = null;
          });
        }
        // append＝「更多结果」：上一段的行留着，只撤掉加载占位与上一枚「更多结果」按钮，新段接在后面
        function runSearch(append) {
          dropTail();
          if (!append) clear(results);
          results.appendChild(tail.loading = el("div", "empty", t("loading")));
          callTool("market_action", searchInput()).then(function (raw) {
            var res = parseRes(raw);
            dropTail();
            if (!res || res.ok === false) {
              results.appendChild(el("div", "empty", res && res.error ? errText(res.error) : t("searchEmpty")));
              return;
            }
            var d = res.data || {};
            var local = Array.isArray(d.items) ? d.items : [];
            /* 在线段只在首段渲染：引擎的在线检索不分页，「更多结果」带回的是同一批候选，追加段不重复画。
             * online 块由挂载归一（onlineBlock）：status=ok 才有 items；skipped（没关键词）/ unavailable（模块关）不提示。 */
            var onl = !append && d.online && isPlainObj(d.online) ? d.online : null;
            var online = onl && onl.status === "ok" && Array.isArray(onl.items) ? onl.items : null;
            if (local.length && (!append || !results.children.length)) results.appendChild(el("div", "small muted", t("searchLocal")));   // 小标题只在段首写：追加段不重复
            local.forEach(function (row) { results.appendChild(searchRow(row, row.instrumentId, true)); });
            if (online !== null) {
              if (online.length) {
                results.appendChild(el("div", "small muted", t("searchOnline")));
                online.forEach(function (row) { results.appendChild(searchRow(row, row.candidateId || null, false)); });
              }   // online 空数组：如实只显示本地段，不伪造在线结果
            } else if (onlineTgl.checked && !append && (!onl || onl.reason === "no-online-source")) {
              results.appendChild(el("div", "small muted", t("searchOnlineNA")));   // 没有可用的在线源：如实说明
            }
            if (local.length >= 20) {
              var more = el("button", "outline", t("searchMore"));
              more.setAttribute("type", "button");
              pkey(more, "search-more");
              more.addEventListener("click", function () { offset += 20; runSearch(true); });
              results.appendChild(tail.more = more);
            }
            if (!local.length && !(online && online.length)) results.appendChild(el("div", "empty", t("searchEmpty")));
            if (append && results.firstChild) results.scrollTop = results.scrollHeight;
          }).catch(function () {   // 桥被拒（扩展重载 / 宿主桥断 / 回执丢失）：撤掉加载占位、如实报通信失败，不停在「加载中…」
            dropTail();
            results.appendChild(el("div", "empty", errText({ code: "bridge" })));
          });
        }
        function searchRow(row, addId, isLocal) {
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-asset-select", isLocal ? row.instrumentId : (addId || ""));   // R01：检索结果行
          pkey(main, "search-row:" + (row.instrumentId || addId || row.id || ""));
          main.style.textAlign = "left";
          main.appendChild(el("span", null, nameOf(row.name, S.locale) || row.symbol || row.id || ""));
          main.appendChild(el("span", "small muted mono", " " + (row.symbol || row.id || "")));
          main.addEventListener("click", function () {
            if (row.instrumentId) selectInstrument(row.instrumentId);
            closeOverlays();
          });
          line.appendChild(main);
          if (isLocal) {
            var add = iconBtn("plus", t("addWatch"), "add", "search-add:" + addId);
            add.addEventListener("click", function () {
              void doAction({ action: "watch.add", instrumentId: addId });
            });
            line.appendChild(add);
          } else if (addId) {
            // 在线候选：candidateId 非 null → 添加为自定义资产（成功后可加入自选）
            var ca = iconBtn("plus", t("customAdd"), "add", "search-add:" + addId);
            ca.addEventListener("click", function () {
              void doAction({ action: "instrument.custom.add", id: addId, name: nameOf(row.name, S.locale) || row.symbol || addId, providerSymbols: row.providerSymbols || {} })
                .then(function (res) {
                  if (res && res.ok) { showToast(t("customAdded")); runSearch(false); }
                });
            });
            line.appendChild(ca);
          } else {
            var no = iconBtn("plus", t("cmpNotQuotable"), "add", "search-add:none");
            no.disabled = true;
            no.title = t("cmpNotQuotable");   // candidateId 为 null：禁用并说明（R07）
            line.appendChild(no);
          }
          return line;
        }
        input.addEventListener("input", function () {
          if (timer) clearTimeout(timer);
          timer = setTimeout(function () { lastKw = input.value; offset = 0; runSearch(false); }, 300);
        });
        input.addEventListener("keydown", function (ev) {
          // 回车立即检索（契约 §7：Enter 确认）；输入法组合中的回车是上屏，不检索
          if (ev && ev.key === "Enter" && !ev.isComposing) {
            if (timer) clearTimeout(timer);
            lastKw = input.value; offset = 0; runSearch(false);
          }
        });
        onlineTgl.addEventListener("change", function () { lastKw = input.value; offset = 0; runSearch(false); });
        lastKw = "";
        offset = 0;
        runSearch(false);
        input.focus();
      }

      /* ---------- 预警创建弹层：7 种类型的必填项全覆盖，缺哪项禁用提交并说明（契约 §4 / E） ---------- */
      function alertPoolAssets() {
        var pool = [];
        var seen = {};
        ["market", "watch"].forEach(function (sec) {
          var snap = S.snaps[sec];
          var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
          items.forEach(function (r) {
            if (!seen[r.instrumentId]) { seen[r.instrumentId] = true; pool.push(r); }
          });
        });
        return pool;
      }
      function alertPoolEvents() {
        var cs = S.snaps.calendar;
        return cs && cs.data && Array.isArray(cs.data.events) ? cs.data.events : [];
      }
      function openAlertDialog(instrumentId, event) {
        var body = el("div");
        if (!S.snaps.calendar) void fetchSection("calendar", sectionParams("calendar"));   // 事件清单懒拉（快照）
        var snap = S.snaps.alerts;
        var types = snap && snap.data && Array.isArray(snap.data.types) && snap.data.types.length
          ? snap.data.types
          : ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"];
        var dCooldown = snap && snap.data && snap.data.settings && finite(snap.data.settings.defaultCooldownMin) ? snap.data.settings.defaultCooldownMin : 15;
        function row(labelText, ctl) { return setRow(labelText, null, ctl); }
        // 类型
        var type = el("select");
        type.setAttribute("aria-label", t("alertType"));
        pkey(type, "alert-type");
        types.forEach(function (tp) {
          var o = el("option", null, alertTypeText(tp));
          o.value = tp;
          type.appendChild(o);
        });
        body.appendChild(row(t("alertType"), type));
        // 对象：资产 / 事件 / 交易所（按类型切换可见性）
        var assetSel = el("select");
        assetSel.setAttribute("aria-label", t("alertTarget"));
        pkey(assetSel, "alert-target");
        var assets = alertPoolAssets();
        if (instrumentId && !assets.some(function (r) { return r.instrumentId === instrumentId; })) {
          var cur = rowById(instrumentId);
          if (cur) assets.unshift(cur);
        }
        assets.forEach(function (r) {
          var o = el("option", null, rowLabel(r) + " · " + (r.symbol || r.instrumentId));
          o.value = r.instrumentId;
          if (instrumentId === r.instrumentId) o.selected = true;
          assetSel.appendChild(o);
        });
        body.appendChild(row(t("alertTarget") + " · " + t("addAsset"), assetSel));
        var eventSel = el("select");
        eventSel.setAttribute("aria-label", t("alertEvent"));
        pkey(eventSel, "alert-event");
        // 事件选项按当前日历快照填。清单没到时只放一枚占位项，并且显式 value=""——真实 DOM 里没设值的 option
        // 取值等于它的文字，占位项会被必填门当成「选了一个事件」，提交出事件名为「加载中…」的死规则。
        function fillEventOptions() {
          var keep = String(eventSel.value || (event && event.id) || "");
          clear(eventSel);
          var evs = alertPoolEvents();
          if (event && !evs.some(function (e) { return e.id === event.id; })) {   // 从事件铃铛进来的那一个：不在当前窗口也先列上
            var opt0 = el("option", null, countryLabel(event.country) + " · " + eventTitle(event));
            opt0.value = event.id;
            eventSel.appendChild(opt0);
          }
          evs.forEach(function (e) {
            var o = el("option", null, countryLabel(e.country) + " · " + eventTitle(e) + " · " + fmtTime(e.scheduledAt));
            o.value = e.id;
            eventSel.appendChild(o);
          });
          if (eventSel.children.length) {
            var picked = null;
            for (var i = 0; i < eventSel.children.length; i++) if (eventSel.children[i].value === keep) picked = keep;
            eventSel.value = picked || eventSel.children[0].value;   // 保住用户已选的那一个；选的没了就落到第一项
          } else {
            var ph = el("option", null, S.snaps.calendar ? t("alertNoEvents") : t("loading"));
            ph.value = "";
            eventSel.appendChild(ph);
          }
        }
        fillEventOptions();
        S.ui.alertRefresh = function () { fillEventOptions(); sync(); };   // 日历帧到达后补填（见 afterData）；弹层关闭时清掉
        body.appendChild(row(t("alertEvent"), eventSel));
        var exchIn = el("input");
        exchIn.setAttribute("type", "text");
        exchIn.setAttribute("aria-label", t("alertExchange"));
        pkey(exchIn, "alert-exchange");
        exchIn.setAttribute("maxlength", "12");
        exchIn.style.width = "120px";
        body.appendChild(row(t("alertExchange"), exchIn));
        // 阈值 / 方向 / 提前分钟
        var threshold = el("input");
        threshold.setAttribute("type", "number");
        threshold.setAttribute("aria-label", t("alertThreshold"));
        pkey(threshold, "alert-threshold");
        threshold.style.width = "120px";
        var row0 = (instrumentId ? rowById(instrumentId) : null) || (assets.length ? assets[0] : null);   // 预选资产的现价做价格类阈值的缺省
        var priceDefault = row0 && row0.quote && finite(row0.quote.price) ? String(row0.quote.price) : "";
        threshold.value = priceDefault;
        var lastType = type.value;
        body.appendChild(row(t("alertThreshold"), threshold));
        var dir = el("select");
        dir.setAttribute("aria-label", t("alertDirection"));
        pkey(dir, "alert-dir");
        [["up", "dir_up"], ["down", "dir_down"], ["before-close", "dir_before-close"], ["before-open", "dir_before-open"]].forEach(function (pair) {
          var o = el("option", null, t(pair[1]));
          o.value = pair[0];
          dir.appendChild(o);
        });
        body.appendChild(row(t("alertDirection"), dir));
        var minutes = el("input");
        minutes.setAttribute("type", "number");
        minutes.setAttribute("aria-label", t("alertMinutes"));
        pkey(minutes, "alert-minutes");
        minutes.value = "15";
        minutes.style.width = "90px";
        body.appendChild(row(t("alertMinutes"), minutes));
        // 可选项
        var cd = el("input");
        cd.setAttribute("type", "number");
        cd.setAttribute("aria-label", t("alertCooldownMin"));
        pkey(cd, "alert-form-cooldown");   // 预警页也有冷却输入：弹层在页面之上，两处同页并存，键要分开
        // 留空＝不落 cooldownMin 键、跟随当前默认冷却（契约 §4 alert.create；写了键的规则不再跟随默认）
        cd.setAttribute("placeholder", tf("alertCooldownPh", dCooldown));
        cd.style.width = "90px";
        body.appendChild(row(t("alertCooldownMin"), cd));
        var winIn = el("input");
        winIn.setAttribute("type", "number");
        winIn.setAttribute("aria-label", t("alertWindowSamples"));
        pkey(winIn, "alert-window");
        winIn.value = "20";
        winIn.style.width = "90px";
        body.appendChild(row(t("alertWindowSamples"), winIn));
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.setAttribute("maxlength", "80");
        nameIn.setAttribute("placeholder", t("alertNamePh"));
        nameIn.setAttribute("aria-label", t("alertNamePh"));
        nameIn.setAttribute("data-pkey", "alert-name");
        body.appendChild(row(t("alertNamePh"), nameIn));
        var optRow = el("div", "flex wrap");
        var oneShot = el("input");
        oneShot.setAttribute("type", "checkbox");
        oneShot.setAttribute("aria-label", t("alertOneShot"));
        pkey(oneShot, "alert-oneshot");
        optRow.appendChild(oneShot);
        optRow.appendChild(el("label", "small", t("alertOneShot")));
        var reqOpen = el("input");
        reqOpen.setAttribute("type", "checkbox");
        reqOpen.setAttribute("aria-label", t("alertRequireOpen"));
        pkey(reqOpen, "alert-require-open");
        optRow.appendChild(reqOpen);
        optRow.appendChild(el("label", "small", t("alertRequireOpen")));
        body.appendChild(optRow);
        var hint = el("div", "small muted");
        var actions = el("div", "form-row");
        {   // 「预警默认关闭」只在预警确实没开时显示（开着时还写这句与开关自相矛盾）
          var aOff0 = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings;
          if (!(aOff0 && aOff0.enabled)) actions.appendChild(el("span", "small muted", t("alertOffNote")));
        }
        actions.appendChild(el("div", "grow"));
        var ok = el("button", "primary", t("alertCreate"));
        ok.setAttribute("type", "button");
        pkey(ok, "alert-submit");
        actions.appendChild(ok);
        body.appendChild(hint);
        body.appendChild(actions);
        // 按类型切换字段可见性：必填项缺哪项就禁用提交并说明
        function needDir(tp) { return tp === "pct_change" || tp === "period_high_low" || tp === "trading_clock"; }
        function needMinutes(tp) { return tp === "calendar_before" || tp === "trading_clock"; }
        function dirOptions(tp) {
          if (tp === "trading_clock") return [["before-close", "dir_before-close"], ["before-open", "dir_before-open"]];
          return [["up", "dir_up"], ["down", "dir_down"]];
        }
        function sync() {
          var tp = type.value;
          // 阈值缺省随类型走：价格类预填现价；百分比／波动类不预填（拿现价当百分比会配出永远不触发的规则）
          var priceLike = tp.indexOf("price_") === 0 || tp === "period_high_low";
          if (tp !== lastType) {
            threshold.value = priceLike ? priceDefault : "";
            threshold.setAttribute("placeholder", priceLike ? "" : "%");
            lastType = tp;
          }
          assetSel.parentNode.classList.toggle("hidden", !(tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low"));
          eventSel.parentNode.classList.toggle("hidden", tp !== "calendar_before");
          exchIn.parentNode.classList.toggle("hidden", tp !== "trading_clock");
          threshold.parentNode.classList.toggle("hidden", needMinutes(tp));
          dir.parentNode.classList.toggle("hidden", !needDir(tp));
          minutes.parentNode.classList.toggle("hidden", !needMinutes(tp));
          if (needDir(tp)) {
            clear(dir);   // 方向选项随类型重建：pct/period 用 up|down，trading_clock 只用 before-close|before-open
            dirOptions(tp).forEach(function (pair) {
              var o = el("option", null, t(pair[1]));
              o.value = pair[0];
              dir.appendChild(o);
            });
            if (dir.children.length) dir.value = dir.children[0].value;   // 重建后选中首项
          }
          var miss = missing();
          hint.textContent = miss.join("；");
          ok.disabled = busy || miss.length > 0;
          ok.title = miss.length ? miss[0] : "";
        }
        function missing() {
          var tp = type.value;
          var out = [];
          if (tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low") {
            if (!assetSel.value) out.push(t("alertNeedAsset"));
            var v = Number(threshold.value);
            if (!(isFinite(v) && String(threshold.value).trim() !== "")) out.push(t("alertNeedThreshold"));
          }
          if (tp === "calendar_before") {
            // 选中的必须是日历里真有的事件（或从铃铛进来的那一个）：清单没到 / 窗口内没有 / 没选，各说各的
            var evs = alertPoolEvents();
            var pickedEvent = String(eventSel.value || "");
            if (!pickedEvent) out.push(!S.snaps.calendar ? t("alertEventsLoading") : evs.length ? t("alertNeedEvent") : t("alertNoEvents"));
            else if (!(event && event.id === pickedEvent) && !evs.some(function (e) { return e.id === pickedEvent; })) out.push(t("alertNeedEvent"));
            var m = Number(minutes.value);
            if (!(Number.isInteger(m) && m >= 1 && m <= 1440)) out.push(t("alertNeedMinutes"));
          }
          if (tp === "trading_clock") {
            if (!/^[A-Za-z0-9]{1,12}$/.test(exchIn.value.trim())) out.push(t("alertNeedExchange"));
            var m2 = Number(minutes.value);
            if (!(Number.isInteger(m2) && m2 >= 1 && m2 <= 1440)) out.push(t("alertNeedMinutes"));
          }
          if (needDir(tp) && !dir.value) out.push(t("alertNeedDir"));
          if (String(cd.value).trim() !== "" && !(Number.isInteger(Number(cd.value)) && Number(cd.value) >= 0 && Number(cd.value) <= 1440)) out.push(t("alertNeedCooldown"));
          return out;
        }
        type.addEventListener("change", sync);
        [assetSel, eventSel, threshold, dir, minutes, exchIn, cd].forEach(function (c) { c.addEventListener("change", sync); });
        var busy = false;   // 提交在途：建规则不幂等，双击不得建出两条
        ok.addEventListener("click", function () {
          if (busy || missing().length) return;
          busy = true;
          ok.disabled = true;
          var tp = type.value;
          var input = { action: "alert.create", type: tp, threshold: Number(threshold.value) };
          if (tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low") {
            input.instrumentId = assetSel.value;
          }
          if (tp === "calendar_before") {
            input.eventId = eventSel.value;
            input.threshold = Math.max(1, Math.min(1440, Math.round(Number(minutes.value) || 15)));   // 提前量（分钟，默认 15）
          }
          if (tp === "trading_clock") {
            input.exchange = exchIn.value.trim().toUpperCase();
            input.direction = dir.value;
            input.threshold = Math.max(1, Math.min(1440, Math.round(Number(minutes.value) || 15)));
          }
          if (needDir(tp) && tp !== "trading_clock") input.direction = dir.value;
          var cdRaw = String(cd.value).trim();
          if (cdRaw !== "") input.cooldownMin = Number(cdRaw);   // 只有用户填了才落键：没填＝跟随当前默认冷却，改默认对它即时生效
          var winV = Math.round(Number(winIn.value));
          if (isFinite(winV) && winV >= 3 && winV <= 240) input.windowSamples = winV;
          if (oneShot.checked) input.oneShot = true;
          if (reqOpen.checked) input.requireMarketOpen = true;
          var nm = (nameIn.value || "").trim();
          if (nm) input.title = nm.slice(0, 80);
          void doAction(input).then(function (res) {
            busy = false;
            if (res && res.ok) { closeOverlays(); showToast(t("alertCreated")); gotoPage("alerts"); }
            else { ok.disabled = missing().length > 0; showToast(t("alertCreateFail")); }   // 失败：表单原值保留（弹层未关），按钮恢复
          });
        });
        if (event && types.indexOf("calendar_before") >= 0) type.value = "calendar_before";   // 从事件铃铛进来：类型落在事件预警上
        sync();
        openDialog(t("alertTitle"), body);
      }

