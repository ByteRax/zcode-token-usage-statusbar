    /* ---------- 搜索（T041；W2 照参考筛选条重做输入框；B1 起本地车道搜全仓索引）----------
       一个搜索框、两种结果、明确区分：
       - 本地（首键即时生效，后续键 80ms 尾沿合并；IME 合成中不打断、合成结束统一应用）：对
         全仓索引（ZC.filters.searchBase()，不再只搜已加载页）按编号（#123／123）、作者
         （author:<login> 整串或 @login 子串）、标签（label:<name>）或纯文本做客户端匹配——
         纯文本命中面照参考拼成一行小写 haystack「#帖号 标题 @作者 标签串」后包含（PR 的
         head 字段我方条目缺省不带，忽略），不打工具，写进筛选模型并标「本地结果」。
       - 全仓（经工具）：只在回车或「在全仓搜索」按钮立即发（消耗搜索配额，不随打字自动发）；走
         ZC.api.search → community_search → 扩展侧 searchIssues（搜索词原样透传，编码在扩展侧
         encodeURIComponent 完成）。限限定符语法（author:／label:）原样交给 GitHub 搜索。
       固定仓库条件双保险：页面用与扩展侧同一正则 /(^|\s)repo:/i 本地预检，含 repo: 的搜索词
       不发请求、显示「搜索词不能包含 repo: 限定符（已固定为本仓库）」；扩展侧工具层兜底同样
       invalid_input（搜索接口对多个 repo: 取并集会越过固定仓库，绝不放行）。
       取消与乱序：每次搜索换代（本模块自带 search 车道代次，契约 §6.2 第 6 条），迟到旧回包
       丢弃；cancelled 静默；慢请求期间状态行显示「正在全仓搜索…」；切分类／切排序会把
       模式切回列表（48-filters 显式退出），此刻到达的搜索回包按「模式已离开」静默丢弃。
       结果交给筛选模型（T042 照常渲染）：本地/全仓命中经 ZC.filters.beginSearch／applyLocal／
       applyRepo 写入条目与统计（meta.totalCount 承载全仓总数），进入搜索前快照原列表，清空
       搜索框即恢复列表且不丢原筛选状态（category/sort/label/page 原样）。
       FIX-009 起：扩展侧搜索默认 all（不再硬拼 is:issue），回包为话题与 PR 混合——条目级
       分类照旧由扩展侧装饰的 kind/status 经 54-list 渲染；状态行额外给话题／PR 计数
       （zcSearchKindOf 与 48-filters 的 zcFiltersKindOf 同口径，本地车道基集共用）。
       生命周期：模块无数据定时器，只有防抖一个 setTimeout（unmount 清零）；监听全部挂在自己
       的节点上，随节点摘除释放；样式常量在 15-css-search（声明恰一处），挂载时建 style 元素
       textContent 写入（消费恰两处：查重＋赋值）。 */
    var ZC_SEARCH = {
      gen: 0, timer: null, trailing: false, pending: false, query: "", composing: false,
      repoBlocked: false, lastKind: "", lastHits: 0, lastTotal: 0,
      lastCount: -1, lastIncomplete: false, lastIssues: 0, lastPrs: 0,
      bar: null, input: null, status: null, repoBtn: null, clearBtn: null,
      styleEl: null, unsub: null, listeners: []
    };
    var ZC_SEARCH_DEBOUNCE_MS = 80;   /* W2 照参考：输入即本地过滤，80ms 防抖合并；全仓只在回车/按钮 */
    var ZC_SEARCH_MAX_PAGE = 10;
    var ZC_SEARCH_KINDS = { offline: true, limited: true, permission: true, server: true, client: true, not_found: true, bad_json: true, auth: true };
    var ZC_SEARCH_STRINGS = {
      zh: {
        "search.bar.label": "搜索",
        "search.label": "搜索话题与 PR",
        "search.placeholder": "搜索 #编号、标题、标签或 @作者...",
        "search.clear": "清空",
        "search.repo": "在全仓搜索",
        "search.repo.title": "在固定仓库内全仓搜索（消耗搜索配额，约每分钟 10 次）",
        "search.status.local": "本地结果：命中 {hits}/{total} 条（全仓索引）",
        "search.status.repo": "全仓结果 {count} 条（话题 {issues} · PR {prs}）",
        "search.status.searching": "正在全仓搜索…",
        "search.hint.repo": "搜索词不能包含 repo: 限定符（已固定为本仓库）",
        "search.status.incomplete": "结果可能不完整"
      },
      en: {
        "search.bar.label": "Search",
        "search.label": "Search Issues and PRs",
        "search.placeholder": "Search #number, title, label or @author...",
        "search.clear": "Clear",
        "search.repo": "Search whole repo",
        "search.repo.title": "Search within the fixed repository (consumes search quota, about 10 per minute)",
        "search.status.local": "Local results: {hits}/{total} match (whole index)",
        "search.status.repo": "Whole-repo results: {count} (issues {issues} · PRs {prs})",
        "search.status.searching": "Searching whole repo…",
        "search.hint.repo": "Query cannot contain the repo: qualifier (fixed to this repository)",
        "search.status.incomplete": "Results may be incomplete"
      }
    };
    function zcSearchT(key, vars) {
      return zcT("search." + key, vars);
    }
    /* 与扩展侧 SEARCH_REPO_QUALIFIER_RE 同口径（§6.2：含 repo: 限定符一律拒绝、零请求——
       搜索接口对多个 repo: 取并集会越过固定仓库）。正则字面量不能做顶层初始化（骨架守卫的
       初始化白名单只放行字面量），收敛进判定函数；冒号写作 \u003a——字面量里「…:/」会被
       骨架剥注释器的正则启发式（冒号在触发集）当成正则起点，吞掉后续块注释。 */
    function zcSearchHasRepoQualifier(text) {
      return /(^|\s)repo\u003a/i.test(text);
    }
    function zcSearchTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_SEARCH.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（状态行按内容重建，防数组无界增长） */
    function zcSearchSweep() {
      ZC_SEARCH.listeners = ZC_SEARCH.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 本地限定符解析（整个搜索词取一种语义）：#123／123 → 编号；author:<login> → 作者（整串）；
     * @login → 作者（子串，照参考纯文本命中面里的 @作者 段）；label:<name> → 标签；其余按
     * haystack 子串（见 zcSearchHaystackOf）。全部大小写不敏感；空白只用于 trim，不做多词拆分。 */
    function zcSearchParse(raw) {
      var q = typeof raw === "string" ? raw.trim() : "";
      if (q === "") return { kind: "none", q: "" };
      var num = q.match(/^(?:#(\d+)|(\d+))$/);
      if (num) return { kind: "number", number: parseInt(num[1] || num[2], 10), q: q };
      var author = q.match(/^author:(\S+)$/i);
      if (author) return { kind: "author", value: author[1].toLowerCase(), exact: true, q: q };
      var mention = q.match(/^@(\S+)$/);
      if (mention) return { kind: "author", value: mention[1].toLowerCase(), exact: false, q: q };
      var label = q.match(/^label:(.+)$/i);
      if (label) return { kind: "label", value: label[1].trim().toLowerCase(), q: q };
      return { kind: "text", value: q.toLowerCase(), q: q };
    }
    function zcSearchLoginOf(item) {
      if (!item || typeof item !== "object") return "";
      if (typeof item.user === "string") return item.user;
      if (item.user && typeof item.user === "object" && typeof item.user.login === "string") return item.user.login;
      return "";
    }
    /* 纯文本命中面（照参考 buildThreadSearchText）：#帖号 标题 @作者 标签串 逐字段小写拼接后
       包含匹配；标签串以空格相连。PR 的 head 字段我方条目缺省不带，忽略（拼接面不含它）。
       （B1 起基集＝全仓索引，注释口径同步。） */
    function zcSearchHaystackOf(item) {
      if (!item || typeof item !== "object") return "";
      var num = item.number === null || item.number === undefined ? "" : String(item.number);
      var title = typeof item.title === "string" ? item.title : "";
      var labels = Array.isArray(item.labels) ? item.labels : [];
      var labelStr = "";
      for (var i = 0; i < labels.length; i += 1) {
        if (typeof labels[i] === "string" && labels[i]) labelStr += (labelStr ? " " : "") + labels[i];
      }
      return ("#" + num + " " + title + " @" + zcSearchLoginOf(item) + " " + labelStr).toLowerCase();
    }
    /* 本地匹配：对全仓索引（searchBase 基集）做客户端过滤，绝无工具调用 */
    function zcSearchLocalMatch(parsed) {
      var items = ZC.filters.searchBase();
      var hits = [];
      items.forEach(function (item) {
        if (!item || typeof item !== "object") return;
        if (parsed.kind === "number") {
          if (item.number === parsed.number) hits.push(item);
          return;
        }
        if (parsed.kind === "author") {
          var login = zcSearchLoginOf(item).toLowerCase();
          var hit = parsed.exact === true ? login === parsed.value : login.indexOf(parsed.value) >= 0;
          if (hit) hits.push(item);
          return;
        }
        if (parsed.kind === "label") {
          var labels = Array.isArray(item.labels) ? item.labels : [];
          var labeled = false;
          labels.forEach(function (name) {
            if (typeof name === "string" && name.toLowerCase() === parsed.value) labeled = true;
          });
          if (labeled) hits.push(item);
          return;
        }
        if (zcSearchHaystackOf(item).indexOf(parsed.value) >= 0) hits.push(item);
      });
      return { hits: hits, total: items.length };
    }
    function zcSearchTimerClear() {
      if (ZC_SEARCH.timer !== null) {
        clearTimeout(ZC_SEARCH.timer);
        ZC_SEARCH.timer = null;
      }
    }
    /* 本地命中落模型（即时反馈）：先 beginSearch 快照原列表，再整组替换条目与统计 */
    function zcSearchApplyLocal(parsed) {
      ZC.filters.beginSearch("local");
      var local = zcSearchLocalMatch(parsed);
      ZC.filters.applyLocal(local.hits, local.total);
      ZC_SEARCH.lastHits = local.hits.length;
      ZC_SEARCH.lastTotal = local.total;
      ZC_SEARCH.lastCount = -1;
      ZC_SEARCH.lastIncomplete = false;
      ZC_SEARCH.lastIssues = 0;
      ZC_SEARCH.lastPrs = 0;
      return local;
    }
    /* 条目分类（FIX-009：全仓搜索默认 all，混合回包含话题与 PR）：与 48-filters 的
       zcFiltersKindOf 同口径的防御式推导——kind 字段可采信则直接用，缺失时按 pull_request
       对象判 PR；非对象条目按话题收口。本地车道基集（全仓索引）与全仓回包共用。 */
    function zcSearchKindOf(item) {
      if (!item || typeof item !== "object") return "issue";
      if (item.kind === "issue" || item.kind === "pull") return item.kind;
      return item.pull_request && typeof item.pull_request === "object" ? "pull" : "issue";
    }
    /* 全仓搜索（立即）：换代发新请求；迟到旧回包与「模式已离开搜索」的回包都静默丢弃 */
    function zcSearchRunRepo(q, page) {
      ZC_SEARCH.gen += 1;
      var gen = ZC_SEARCH.gen;
      ZC_SEARCH.pending = true;
      ZC_SEARCH.lastKind = "";
      ZC.filters.beginSearch("repo");
      zcSearchRenderStatus();
      var pageNum = typeof page === "number" && page >= 1 && page <= ZC_SEARCH_MAX_PAGE && page % 1 === 0 ? page : 1;
      var pending;
      try {
        pending = ZC.api.search(q, { page: pageNum });
      } catch (e) {
        /* FIX-010：同步异常同样先比代次再改状态——旧代不得碰新代在途的 pending／状态行 */
        if (gen !== ZC_SEARCH.gen) return;
        ZC_SEARCH.pending = false;
        ZC_SEARCH.lastKind = e && typeof e.code === "string" ? (ZC_SEARCH_KINDS[e.code] ? e.code : "client") : "client";
        zcSearchRenderStatus();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_SEARCH.gen) return;                    /* 迟到的旧代次回包：丢弃（FIX-010：先比代次，不碰新代在途的 pending／状态） */
        ZC_SEARCH.pending = false;
        if (ZC.filters.mode() !== "repo") return;             /* 已退出搜索（清空/切分类）：静默 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          var items = Array.isArray(data.items) ? data.items : [];
          var issues = 0;
          var prs = 0;
          items.forEach(function (item) {
            if (zcSearchKindOf(item) === "pull") prs += 1;
            else issues += 1;
          });
          ZC_SEARCH.lastKind = "";
          ZC_SEARCH.lastCount = typeof data.totalCount === "number" ? data.totalCount : items.length;
          ZC_SEARCH.lastIncomplete = data.incompleteResults === true;
          ZC_SEARCH.lastIssues = issues;
          ZC_SEARCH.lastPrs = prs;
          ZC.filters.applyRepo({
            items: items,
            page: data.page,
            perPage: data.perPage,
            hasNext: data.hasNext === true,
            totalPages: data.totalPages === null || data.totalPages === undefined ? null : data.totalPages,
            totalCount: typeof data.totalCount === "number" ? data.totalCount : null
          });
          zcSetState({ phase: items.length === 0 ? "empty" : "ready", lastError: "", lastErrorKind: "" });
        } else {
          var code = res && typeof res.code === "string" ? res.code : "unknown";
          if (code === "cancelled") { zcSearchRenderStatus(); return; }   /* 切词换代取消：静默忽略 */
          var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
          ZC_SEARCH.lastKind = ZC_SEARCH_KINDS[kind] ? kind : "client";
        }
        zcSearchRenderStatus();
      }, function () {
        /* FIX-010：拒绝结算同样先比代次——旧代拒绝不得取消新代在途 loading、不得写 offline 错误 */
        if (gen !== ZC_SEARCH.gen) return;
        ZC_SEARCH.pending = false;
        if (ZC.filters.mode() !== "repo") return;
        ZC_SEARCH.lastKind = "offline";
        zcSearchRenderStatus();
      });
    }
    /* 清空钮仅有输入时显示（[hidden] 切换，不改 DOM 结构） */
    function zcSearchSyncClear() {
      var s = ZC_SEARCH;
      if (!s.clearBtn) return;
      var has = s.input !== null && String(s.input.value || "") !== "";
      if (has) s.clearBtn.removeAttribute("hidden");
      else s.clearBtn.setAttribute("hidden", "");
    }
    /* 80ms 合并窗口：trailing=false 的空窗口只做「首键之后的合并窗」，到期不重复应用；
       trailing=true 的尾沿窗口到期应用输入框最新值（后续键全部并入，不逐键应用）。
       合成中到期直接丢弃（compositionend 统一应用）。 */
    function zcSearchScheduleWindow(trailing) {
      zcSearchTimerClear();
      ZC_SEARCH.trailing = trailing === true;
      ZC_SEARCH.timer = setTimeout(function () {
        var flush = ZC_SEARCH.trailing === true;
        ZC_SEARCH.timer = null;
        ZC_SEARCH.trailing = false;
        if (ZC_SEARCH.composing || !flush) return;
        zcSearchApplyLocal(zcSearchParse(ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : ""));
        zcSearchRenderStatus();
      }, ZC_SEARCH_DEBOUNCE_MS);
    }
    /* 输入即本地过滤（照参考首键即时：无在途窗口的首键立即应用、再排一个空窗口合并紧随的
       后续键；后续键 80ms 尾沿合并）。全仓搜索只在回车／按钮（消耗搜索配额，不随打字自动发）。 */
    function zcSearchOnInput() {
      var q = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "") : "";
      ZC_SEARCH.query = q;
      zcSearchSyncClear();
      if (ZC_SEARCH.composing) { zcSearchTimerClear(); return; }   /* 合成中：取消在途窗口，等 compositionend 统一应用 */
      var trimmed = q.trim();
      if (trimmed === "") {
        zcSearchTimerClear();
        ZC_SEARCH.trailing = false;
        ZC_SEARCH.gen += 1;                    /* 在途全仓回包作废 */
        ZC_SEARCH.pending = false;
        ZC_SEARCH.repoBlocked = false;
        ZC_SEARCH.lastKind = "";
        ZC_SEARCH.lastHits = 0;
        ZC_SEARCH.lastTotal = 0;
        ZC_SEARCH.lastCount = -1;
        ZC_SEARCH.lastIncomplete = false;
        ZC_SEARCH.lastIssues = 0;
        ZC_SEARCH.lastPrs = 0;
        ZC.filters.exitSearch();               /* 恢复原列表与筛选状态（不发请求） */
        zcSearchRenderStatus();
        return;
      }
      if (ZC_SEARCH.timer !== null) { zcSearchScheduleWindow(true); return; }   /* 后续键：尾沿合并 */
      zcSearchApplyLocal(zcSearchParse(trimmed));   /* 首键（无在途窗口）：立即生效 */
      zcSearchRenderStatus();
      zcSearchScheduleWindow(false);
    }
    function zcSearchOnCompositionStart() {
      ZC_SEARCH.composing = true;
    }
    function zcSearchOnCompositionEnd() {
      ZC_SEARCH.composing = false;
      zcSearchTimerClear();
      var trimmed = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : "";
      if (trimmed === "") return;
      zcSearchApplyLocal(zcSearchParse(trimmed));
      zcSearchRenderStatus();
    }
    /* 回车／「在全仓搜索」：立即发全仓（本地命中先行画上，作为即时反馈） */
    function zcSearchSubmit() {
      var trimmed = ZC_SEARCH.input ? String(ZC_SEARCH.input.value || "").trim() : "";
      if (trimmed === "") return;
      zcSearchTimerClear();
      ZC_SEARCH.trailing = false;
      if (zcSearchHasRepoQualifier(trimmed)) {
        ZC_SEARCH.query = trimmed;
        ZC_SEARCH.repoBlocked = true;
        zcSearchApplyLocal(zcSearchParse(trimmed));
        zcSearchRenderStatus();
        return;
      }
      ZC_SEARCH.repoBlocked = false;
      ZC_SEARCH.query = trimmed;
      zcSearchApplyLocal(zcSearchParse(trimmed));
      zcSearchRunRepo(trimmed, 1);
    }
    /* 清空（按钮或清空输入框）：作废在途、退出搜索、恢复快照列表，不发任何请求；
       清空后输入框回焦（照参考 clear 后 searchInput.focus()，节点已摘时静默）。 */
    function zcSearchReset() {
      zcSearchTimerClear();
      ZC_SEARCH.gen += 1;
      ZC_SEARCH.query = "";
      ZC_SEARCH.pending = false;
      ZC_SEARCH.repoBlocked = false;
      ZC_SEARCH.lastKind = "";
      ZC_SEARCH.lastHits = 0;
      ZC_SEARCH.lastTotal = 0;
      ZC_SEARCH.lastCount = -1;
      ZC_SEARCH.lastIncomplete = false;
      ZC_SEARCH.lastIssues = 0;
      ZC_SEARCH.lastPrs = 0;
      ZC_SEARCH.trailing = false;
      if (ZC_SEARCH.input) ZC_SEARCH.input.value = "";
      ZC.filters.exitSearch();
      zcSearchSyncClear();
      zcSearchRenderStatus();
      if (ZC_SEARCH.input) { try { ZC_SEARCH.input.focus(); } catch (e) { /* 节点已摘：静默 */ } }
    }
    /* 状态行只更新文本，不重建输入框（打字与输入法合成不因重绘打断） */
    function zcSearchRenderStatus() {
      var status = ZC_SEARCH.status;
      if (!status) return;
      zcClear(status);
      if (ZC_SEARCH.pending) {
        status.appendChild(document.createTextNode(zcSearchT("status.searching")));
        return;
      }
      if (ZC_SEARCH.repoBlocked) {
        status.appendChild(zcEl("span", { class: "zc-search-flag", text: zcSearchT("hint.repo") }));
        return;
      }
      if (ZC_SEARCH.lastKind) {
        status.appendChild(zcEl("span", {
          class: "zc-search-flag",
          text: zcT(ZC_SEARCH_KINDS[ZC_SEARCH.lastKind] ? "filters.kind." + ZC_SEARCH.lastKind : "filters.kind.client")
        }));
        return;
      }
      var mode = ZC.filters.mode();
      if (mode === "repo" && ZC_SEARCH.lastCount >= 0) {
        /* FIX-009：混合回包在状态行给话题／PR 分类计数（列表卡片本身的类型图标由
           54-list 的 zcListToneMeta 按 kind/status 渲染，此处不重复）。 */
        status.appendChild(document.createTextNode(zcSearchT("status.repo", {
          count: ZC_SEARCH.lastCount, issues: ZC_SEARCH.lastIssues, prs: ZC_SEARCH.lastPrs
        })));
        if (ZC_SEARCH.lastIncomplete) {
          status.appendChild(zcEl("span", { class: "zc-search-note", text: zcSearchT("status.incomplete") }));
        }
        return;
      }
      if (mode === "local" && ZC_SEARCH.lastTotal > 0) {
        status.appendChild(document.createTextNode(zcSearchT("status.local", { hits: ZC_SEARCH.lastHits, total: ZC_SEARCH.lastTotal })));
      }
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcSearchMountStyle() {
      if (ZC_SEARCH.styleEl || !ZC_SEARCH_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-search-style";
      el.textContent = ZC_SEARCH_CSS;
      document.head.appendChild(el);
      ZC_SEARCH.styleEl = el;
    }
    function zcSearchMount() {
      var host = document.getElementById("zc-filters");
      if (!host) return;
      zcSearchMountStyle();
      if (ZC_SEARCH.bar && ZC_SEARCH.bar.parentNode) ZC_SEARCH.bar.parentNode.removeChild(ZC_SEARCH.bar);
      var bar = zcEl("div", { id: "zc-search-bar", class: "zc-search", role: "search", "aria-label": zcSearchT("bar.label") });
      var row = zcEl("div", { class: "zc-search-row" });
      /* 框内图标与框内清空：包裹节点只做视觉定位（icon 绝对定位在输入框左缘、清空钮在右缘），
         可访问名与事件行为不变 */
      var field = zcEl("div", { class: "zc-search-field" });
      field.appendChild(zcIcon("search", "zc-search-ico", ""));
      var input = zcEl("input", {
        id: "zc-search-input", class: "zc-search-input", type: "text",
        "aria-label": zcSearchT("label"), placeholder: zcSearchT("placeholder")
      });
      zcSearchTrack(input, "input", zcSearchOnInput);
      zcSearchTrack(input, "keydown", function (ev) {
        if (!ev || ev.key !== "Enter") return;
        /* IME 合成确认键不触发提交（isComposing 与 keyCode 229 双保险，与 60-composer 同款） */
        if (ev.isComposing === true || ev.keyCode === 229) return;
        zcSearchSubmit();
      });
      zcSearchTrack(input, "compositionstart", zcSearchOnCompositionStart);
      zcSearchTrack(input, "compositionend", zcSearchOnCompositionEnd);
      ZC_SEARCH.input = input;
      field.appendChild(input);
      var clear = zcEl("button", {
        id: "zc-search-clear", class: "zc-btn zc-btn-ghost zc-search-clear", type: "button",
        "aria-label": zcSearchT("clear"), title: zcSearchT("clear"), hidden: true
      });
      clear.appendChild(zcIcon("close", "zc-search-clear-ico", ""));
      clear.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcSearchT("clear") }));
      zcSearchTrack(clear, "click", zcSearchReset);
      ZC_SEARCH.clearBtn = clear;
      field.appendChild(clear);
      zcSearchSyncClear();
      row.appendChild(field);
      var repoBtn = zcEl("button", {
        id: "zc-search-repo", class: "zc-btn zc-btn-ghost zc-search-btn", type: "button",
        text: zcSearchT("repo"), title: zcSearchT("repo.title")
      });
      zcSearchTrack(repoBtn, "click", zcSearchSubmit);
      ZC_SEARCH.repoBtn = repoBtn;
      row.appendChild(repoBtn);
      bar.appendChild(row);
      var status = zcEl("p", { id: "zc-search-status", class: "zc-search-status" });
      bar.appendChild(status);
      ZC_SEARCH.status = status;
      ZC_SEARCH.bar = bar;
      host.appendChild(bar);   /* 挂在筛选条之后，不清理宿主槽位（48-filters 的条目同在） */
      zcSearchRenderStatus();
      ZC_SEARCH.unsub = zcOnState(zcSearchRenderStatus);   /* 语言切换等状态通知时重取词条 */
      zcSearchSweep();
    }
    function zcSearchUnmount() {
      var s = ZC_SEARCH;
      s.gen += 1;                              /* 在途回包全部作废 */
      zcSearchTimerClear();
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      ZC.filters.exitSearch();                 /* 恢复原列表，模型不留搜索残留 */
      if (s.bar && s.bar.parentNode) s.bar.parentNode.removeChild(s.bar);
      s.bar = null;
      s.input = null;
      s.status = null;
      s.repoBtn = null;
      s.clearBtn = null;
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
      s.pending = false;
      s.repoBlocked = false;
      s.trailing = false;
      s.lastKind = "";
      s.lastHits = 0;
      s.lastTotal = 0;
      s.lastCount = -1;
      s.lastIncomplete = false;
      s.lastIssues = 0;
      s.lastPrs = 0;
      s.query = "";
      s.composing = false;
    }
    function zcSearchInit() {
      zcStrings(ZC_SEARCH_STRINGS);
      /* 接口面（T042 消费）：state()/mode() 只读快照；run(q,page) 立即全仓（程序化）；
       * setPage(n) 供筛选条分页在搜索模式下改全仓页码；exit()＝清空恢复列表。 */
      ZC.search = {
        state: function () {
          return {
            query: ZC_SEARCH.query, pending: ZC_SEARCH.pending,
            repoBlocked: ZC_SEARCH.repoBlocked === true, gen: ZC_SEARCH.gen
          };
        },
        mode: function () { return ZC.filters.mode(); },
        run: function (q, page) {
          var text = typeof q === "string" ? q.trim() : "";
          if (text === "" || zcSearchHasRepoQualifier(text)) return { ok: false, error: "invalid_input" };
          if (typeof ZC_SEARCH.input === "object" && ZC_SEARCH.input !== null) {
            ZC_SEARCH.input.value = text;
          }
          ZC_SEARCH.query = text;
          ZC_SEARCH.repoBlocked = false;
          zcSearchSyncClear();
          zcSearchApplyLocal(zcSearchParse(text));
          zcSearchRunRepo(text, page);
          return { ok: true };
        },
        setPage: function (n) {
          if (typeof n !== "number" || !(n >= 1) || n > ZC_SEARCH_MAX_PAGE || n % 1 !== 0) return;
          var text = typeof ZC_SEARCH.query === "string" ? ZC_SEARCH.query.trim() : "";
          if (text === "" || zcSearchHasRepoQualifier(text)) return;
          var meta = ZC.filters.meta();
          var current = meta && typeof meta.page === "number" ? meta.page : 1;
          if (n === current) return;
          zcSearchRunRepo(text, n);
        },
        exit: zcSearchReset
      };
    }
    ZC.register("search", { init: zcSearchInit, mount: zcSearchMount, unmount: zcSearchUnmount });
