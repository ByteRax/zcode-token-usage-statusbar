      /* ---------- 状态（唯一可变仓库；视图内存，禁止 storage 持久化） ---------- */
      var S = {
        booted: false, locale: null, ctxLocale: null,   // 宿主上下文给过的页面语言：给过之后以它为准（见 applyLocale）
        page: "market",                       // market|watch|calendar|news|alerts|settings|diagnostics
        market: { category: "all", sort: "default", mode: "list" },
        watch: { group: "all", sort: "manual", manage: false, selected: {}, mode: "list" },
        // zoom/pan/sample：图表可视窗口与取样游标（见 chartWindow）；换资产/周期即复位
        detail: { instrumentId: null, period: "intraday", indicator: "ma", sub: "overview", zoom: 1, pan: 0, sample: null, sampleKey: false, compare: null },
        snaps: {},                            // 规范分节名 → 最近一帧信封（按归约接受）
        seq: 0, applied: {}, appliedN: 0,     // queryKey → 已接受的最大 seq（最近使用在末尾；条数封顶 APPLIED_MAX）
        maxConfigRev: -1, maxGen: -1,         // configRevision / generation 水位（R05）
        cache: [],                            // LRU：[{key, bytes}] + cacheData；只缓存 ok:true
        cacheData: {}, cacheBytes: 0,
        colorMode: "cn", module: null, engine: null, sourceNames: {},
        layout: "mid", intersecting: true, visible: false, lastVisAt: 0, peerLastPull: 0,
        railClock: null, mergeTimer: null, lastMergeAt: 0, railTimer: null,
        sparksSig: "", sparksGot: {}, pendingDetail: null,   // 快切时登记最新意图（R01）；sparksGot：本会话已取到的迷你趋势 / 失败节流
        snapParams: {},                     // 分节 → 已接受那一帧的入参（R05：判断帧是否还对应当前意图）
        ui: { toastTimer: null, menu: null, dialog: null, providerBusy: {}, noteSeq: 0, opener: null },   // opener：打开浮层的控件（关闭时焦点还给它）
        cal: { country: "all", minImp: 0, q: "", day: null, fromMs: null, toMs: null, pulledFor: null, atTimeFor: null },
        news: { tab: "all", source: "all", items: [], pend: [], streams: [], cursors: {}, hasMore: {}, bookmarks: [],
          read: {}, resetNote: null, searchKw: "", searchSeq: 0, searchRes: null, searchCursor: null,
          searchHasMore: false, searchErr: null, offlineHits: null, searching: false, searchPaging: false },
        curveOpen: false, probeUntil: {}, renderDeferred: false,
        listTop: 0,                            // 列表滚动位置的记忆（窄栏滚的是整个 .shell，见 grabUI）
        credDraft: {}, confirmReset: false, confirmCacheKeepGood: false,
        importDraft: { json: "", token: null, summary: null },
        settingsRef: null
      };

      /* ---------- 内存 LRU（≤128KB，只缓存 ok:true；模块关闭清空且不再读 —— R04） ---------- */
      function localKey(section, params) {
        var keys = Object.keys(params || {}).sort();
        var parts = keys.map(function (k) { return k + "=" + String(params[k]); });
        return section + "|" + parts.join("&");
      }
      function cachePut(key, snap) {
        try {
          var bytes = JSON.stringify(snap.data || null).length;
          if (bytes > CACHE_MAX_BYTES) return;
          cacheDel(key);
          S.cache.push({ key: key, bytes: bytes });
          S.cacheData[key] = snap;
          S.cacheBytes += bytes;
          while (S.cacheBytes > CACHE_MAX_BYTES && S.cache.length > 1) {
            var old = S.cache.shift();
            S.cacheBytes -= old.bytes;
            delete S.cacheData[old.key];
          }
        } catch (e) { /* 序列化失败不缓存 */ }
      }
      function cacheDel(key) {
        for (var i = 0; i < S.cache.length; i++) {
          if (S.cache[i].key === key) { S.cacheBytes -= S.cache[i].bytes; S.cache.splice(i, 1); break; }
        }
        delete S.cacheData[key];
      }
      function cacheClear() { S.cache = []; S.cacheData = {}; S.cacheBytes = 0; }

      /* ---------- 快照归约（契约 §7.1：queryKey + seq + configRevision + generation，R05） ---------- */
      // 返回 true = 该帧被接受并落到 S.snaps[section]
      function reduceSnap(section, params, seq, snap) {
        if (!snap || typeof snap !== "object") return false;
        var meta = snap.meta || {};
        if (meta.configRevision !== undefined && finite(meta.configRevision) && meta.configRevision < S.maxConfigRev) return false;
        if (meta.generation !== undefined && finite(meta.generation) && meta.generation < S.maxGen) return false;
        if (finite(meta.configRevision)) S.maxConfigRev = Math.max(S.maxConfigRev, meta.configRevision);
        if (finite(meta.generation)) S.maxGen = Math.max(S.maxGen, meta.generation);
        var key = String(meta.queryKey || (section + "|" + JSON.stringify(params || {})));
        var last = S.applied[key];
        if (last !== undefined && seq <= last) return false; // 同 key 只接受更大的 seq
        if (!intentIsCurrent(section, params)) return false; // R05：切换类目 / 排序 / 分组 / 窗口之前发出的旧回包，不盖在新选择下面
        delete S.applied[key];   // 重新插到末尾＝最近使用（封顶时从最久没用的删起）
        S.applied[key] = seq;
        if (last === undefined && ++S.appliedN > APPLIED_MAX) {   // 新键才涨条数；超限一批删到 APPLIED_MAX − 32，免得每帧都删
          for (var oldKey in S.applied) { delete S.applied[oldKey]; if (--S.appliedN <= APPLIED_MAX - 32) break; }
        }
        // R01：detail 回包与当前意图（资产/周期）不符＝快切后的旧回包，整帧丢弃不落仓库
        if (section === "detail" && !detailIsCurrent(snap)) return false;
        if (section === "detail" && snap.data && snap.data.period) S.detail.period = snap.data.period; // 跟随挂载归一
        S.snaps[section] = snap;
        S.snapParams[section] = params || {};
        if (meta.locale && !S.ctxLocale) applyLocale(meta.locale);   // 上下文给过语言之后以它为准；没给过才按帧的
        if (meta.module) S.module = meta.module;
        if (meta.engine) S.engine = meta.engine;
        if (meta.sourceNames) S.sourceNames = meta.sourceNames;
        if (section === "settings" && snap.data && snap.data.config) {
          var cm = snap.data.config.market_color_mode;
          if (cm === "cn" || cm === "intl" || cm === "neutral") {   // neutral（LF-103）：中性色档同走回执驱动
            S.colorMode = cm;
            document.documentElement.dataset.colormode = cm;
          }
        }
        if (meta.module && meta.module.enabled === false) {
          // 模块关闭即清空且不再读（R04）；业务分节的陈旧帧一并作废，重开后只能靠新帧渲染
          cacheClear();
            ["market", "watch", "detail", "rail", "sparks", "calendar", "news", "alerts", "funds", "fundDetail", "dataCenter", "portfolio", "sectors", "sectorDetail"].forEach(function (k) {
            delete S.snaps[k];
          });
        } else if (snap.ok && snap.data) cachePut(localKey(section, params), snap);
        return true;
      }
      // R01：detail 回包与当前意图不一致（快切后的旧回包）→ 不渲染。
      // 回包周期 ≠ 意图周期时：意图周期已不可用（挂载归一，如宏观 intraday→obs）才接受；
      // 意图周期仍可用而回包是别的周期 = 同资产旧请求的迟到回包 → 丢弃。
      function detailIsCurrent(snap) {
        var d = snap && snap.data;
        if (!d || !d.instrument) return false;
        if (d.instrument.instrumentId !== S.detail.instrumentId) return false;
        if (String(d.period) === String(S.detail.period)) return true;
        var ps = Array.isArray(d.periods) ? d.periods : [];
        for (var i = 0; i < ps.length; i++) {
          if (String(ps[i].id) === String(S.detail.period)) return ps[i].available === false;
        }
        return false;
      }
      // R05：market / watch / calendar / detail 的回包只认「入参与当前意图一致」的。同一 key 的 seq 只管同一查询内部的先后；
      // 换了类目 / 排序 / 分组 / 窗口是另一个 key，旧请求的迟到回包若照收，就会在新选择下面渲染旧行。
      // detail 的入参带指标与对比：换了指标／对比，旧意图的迟到回包同样不落在新意图下面（R01 只看资产与周期，管不到这一维）。
      function intentIsCurrent(section, params) {
        if (section !== "market" && section !== "watch" && section !== "calendar" && section !== "detail" &&
            section !== "funds" && section !== "fundDetail" && section !== "dataCenter" && section !== "portfolio" &&
            section !== "sectors" && section !== "sectorDetail") return true;
        return localKey(section, params) === localKey(section, sectionParams(section));
      }
      // 意图变更时撤下旧意图的帧：回包到达前列表显示加载态，不拿旧类目 / 旧窗口的行充数
      function dropStaleIntent(section) {
        if (S.snaps[section] && !intentIsCurrent(section, S.snapParams[section])) delete S.snaps[section];
      }

      /* ---------- 桥 ---------- */
      function callTool(name, input) {
        return window.zcode.callTool(name, input);
      }
      async function fetchSection(section, params) {
        var p = params || {};
        // 回访秒开：本分节当前没有帧、而内存缓存里有同查询的 ok 帧（模块开启）→ 先绘缓存再走网络。
        // R04 的另一半：模块一旦关闭缓存已清空，这里读不到任何东西。
        if (S.module === null || S.module.enabled !== false) {
          if (S.snaps[section] == null) {
            var hit = S.cacheData[localKey(section, p)];
            if (hit) {
              var hitSeq = ++S.seq;
              if (reduceSnap(section, p, hitSeq, hit)) afterData(section);
            }
          }
        }
        var seq = ++S.seq;
        var snap;
        try {
          snap = parseRes(await callTool("market_snapshot", { section: section, params: p }));
        } catch (e) {
          // 桥调用本身失败：按错误帧入仓库（页面显示原因），不显示成「没有匹配资产」或永远的「加载中」
          snap = { ok: false, data: null, error: { code: "bridge" }, meta: {} };
        }
        var accepted = reduceSnap(section, p, seq, snap);
        if (accepted) afterData(section);
        return accepted;
      }
      // 预警页有日历类规则而日历快照还没拉：规则行的主体是事件标题（契约 §3.8），没进过日历页也要拉一次
      function alertsNeedsCalendar() {
        var a = S.snaps.alerts;
        return !S.snaps.calendar && !!(a && a.data && Array.isArray(a.data.rules) &&
          a.data.rules.some(function (r) { return r.type === "calendar_before"; }));
      }
      function afterData(section) {
        if (section === "sparks") { drawSparks(); return; }
        if (section === "calendar" && typeof S.ui.alertRefresh === "function") S.ui.alertRefresh();   // 事件预警弹层开着：弹层不在内容区、不随重渲，就地补填事件选项
        if (section === "alerts" && alertsNeedsCalendar()) void fetchSection("calendar", sectionParams("calendar"));
        if (section === "rail") { S.railClock = railClockData(); scheduleRailRefetch(); }
        if (section === "news") mergeNewsSnap();
        patchOrRender();
        if ((section === "market" || section === "watch") && S.visible) {
          maybeFetchSparks();
          sendVisibility(); // 可见行集合变了：续约上报让挂载对齐采集需求（契约 §6）
        }
      }
      // 可见分节（按页）
      function visibleSections() {
        if (S.curveOpen) return ["macro"];   // 曲线视图只依赖 macro 分节
        switch (S.page) {
          case "market": return listSections("market");
          case "watch": return listSections("watch");
          case "calendar": return ["calendar"];
          case "news": return ["news"];
          case "alerts": return ["alerts"];
          case "funds": return S.fund.id ? ["funds", "fundDetail"] : ["funds"];   // 详情视图开着：fundDetail 分节随行（契约增补 §3）
          case "sectors": return S.board.id ? ["sectors", "sectorDetail"] : ["sectors"];   // 板块页（V4）：下钻开着 sectorDetail 随行
          case "portfolio": return ["portfolio"];   // 资产页（契约增补 §3）：分节无入参，全量组合列表随帧
          case "dataCenter": return ["dataCenter"];
          case "settings": return ["settings", "alerts"];   // 设置页的预警静默/冷却读 alerts 分节
          case "diagnostics": return ["diagnostics"];
          default: return ["market"];
        }
      }
      function listSections(kind) {
        var arr = [kind];
        if (S.detail.instrumentId) arr.push("detail");
        if (S.layout === "wide") arr.push("rail");
        return arr;
      }
      function sectionParams(section) {
        if (section === "market") {
          return { category: S.market.category, sort: S.market.sort, limit: 50 };
        }
        if (section === "watch") {
          return { group: S.watch.group, sort: S.watch.sort, limit: 50 };
        }
        if (section === "detail") {
          var p = { instrumentId: S.detail.instrumentId, period: S.detail.period };
          var ind = activeIndicator();
          if (ind) p.indicators = [ind];
          if (S.detail.compare) p.compare = S.detail.compare;
          return p;
        }
        if (section === "funds") {
          // 入参白名单（契约增补 §3）：group/keyword/sort/offset/limit≤100
          var fp = { group: S.funds.group, sort: S.funds.sort, offset: S.funds.offset, limit: S.funds.limit };
          if (S.funds.keyword) fp.keyword = S.funds.keyword;
          return fp;
        }
        if (section === "fundDetail") {
          // queryKey 含 tab 与 range（契约增补 §3：queryKey 新维度 list/tab/…；V4 净值走势的窗切换）
          return { instrumentId: S.fund.id, tab: S.fund.tab, range: S.fund.navRange || "3m" };
        }
        if (section === "sectors") {
          // 入参白名单（契约增补 §3）：type 写死 industry（唯一在册源）、sort 枚举、limit≤100（引擎交全量）
          return { type: "industry", sort: S.board.sort, offset: 0, limit: 100 };
        }
        if (section === "sectorDetail") {
          // instrumentId 必填（sector:SINA:*）；成分分页上游无 total，下一页看 hasMore
          return { instrumentId: S.board.id, offset: S.board.offset, limit: S.board.limit };
        }
        if (section === "dataCenter") {
          // 入参白名单（契约增补 §3）：list 必填、date 缺省最近交易日、limit≤50
          var dp = { list: S.dc.list, offset: S.dc.offset, limit: S.dc.limit };
          if (S.dc.date) dp.date = S.dc.date;
          return dp;
        }
        if (section === "calendar") {
          // 视图翻窗后带显式窗口；缺省窗口由挂载按本地今天起 7 天取（契约 §1 入参表）
          return finite(S.cal.fromMs) && finite(S.cal.toMs) ? { fromMs: S.cal.fromMs, toMs: S.cal.toMs } : {};
        }
        if (section === "macro") return { scope: "curve" };
        return {};
      }
      function refreshVisible() {
        visibleSections().forEach(function (sec) { void fetchSection(sec, sectionParams(sec)); });
      }
      // onResourceUpdated：合并重拉（≥1s 节流）
      function scheduleMergedRefresh() {
        var now = Date.now();
        var wait = Math.max(0, MERGE_MS - (now - S.lastMergeAt));
        if (S.mergeTimer) return;
        S.mergeTimer = setTimeout(function () {
          S.mergeTimer = null;
          S.lastMergeAt = Date.now();
          refreshVisible();
        }, wait);
      }

