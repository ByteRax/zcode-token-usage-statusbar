    /* ---------- 分类筛选（B1 全仓索引模型；原 T040/W2 磁性分段照留）----------
       模型：页面持「全仓索引」——取数入口 zcFiltersLoad／ZC.filters.reload 经
       ZC.api.index({action:"load", page:1[, force:true]}) 取首页，回包 pageCount > 1 时并发
       （同时在途 ≤2）取第 2..pageCount 页拼成全量数组存 ZC_FILTERS.all（索引序＝updated 降序）。
       状态（开放/已关闭/全部）、类型（话题/PR）、分类、标签、机器人、搜索、排序全部本地做：
       分类（all/issues/prs/open/closed 五选一；closed＝closed 或 merged 两类合一）与 label 是
       客户端过滤，sort（updated/created/comments）本地排序，语义对齐服务端
       sort=<键>&direction=desc（值降序、同值保持索引序稳定）。切分类／切排序不再发请求。
       计数来自索引回包的 counts（写进 ZC.state.communityCounts，54-list 面板头与分段徽标照旧
       消费），不再调 community_counts。ZC.filters.sync()（B2 自动同步入口）：action:"sync" 的
       增量回包按 number 就地更新／插入后按索引序重排，有变更才重画；reloaded:true 转一次
       reload({refresh:true})（不弹提示）；索引为空（从未成功载入）时等同 reload()。
       服务端分页控件（上一页/下一页/「第 N 页 · 每页 … 条」统计行）撤掉：统计改「共 N 条」，
       setPage 保留为兼容空操作（历史调用方零改动）；索引回包 truncated:true 时面板出现
       「索引不完整（仅收录前 N 条）」小字提示，深搜索交给 49-search 的全仓车道。
       排序三钮／标签下拉／本地过滤条／统计收进「筛选」浮层（挂 #zc-dialog，互斥收起）；
       [‖ 暂停双轨] 与弹幕控制条联动同一暂停状态。可见条目一律再过一遍 match（category＋label）
       ＋本地过滤层，互斥性由 classify 保证：每条目恰落 open|closed|merged 之一，不可判定
       （unknown）三者都不落，只在全部/话题/PR 出现。
       取数：本模块持有唯一取数入口 zcFiltersLoad（90-boot 的 zcRetry 转发到这里）——沿用骨架
       ZC_STATE.generation 代次法，reload 自增代次发新请求，迟到旧回包按代次丢弃不落地；
       cancelled 码（代次过期或实例关闭）静默忽略，不翻错误态。读链错误词汇在 40-api 的
       ZC_API_ERROR_CODES 独立成表；文案按回包 kind（offline/limited/permission/server/
       not_found/bad_json/client）映射，不按 error 码逐个区分。reload(opts) 接受可选
       {refresh:true}（前台同步／手动同步的共享强制刷新，索引走 force 逐页条件请求）并返回
       结果 Promise，结算形状保持现状（{ok,code,kind,unchanged,degraded,source,retryAtMs}；
       迟到代次按取消结算 {ok:false,code:"cancelled"}，不写态不渲染——FIX-006：Promise 必然
       有限结算，消费方靠既有 cancelled 守卫静默）——90-boot 的首屏
       「缓存后静默刷新」（res.ok===true && res.source==="cache"）、52-chrome 与 68-fg-sync 的
       结算消费都靠它。每次 reload 恰一次 community_index load page 1 调用（多页时再加
       第 2..pageCount 页，不带 force）。
       契约（§7）：结算（成功／错误／网络失败）写 ZC.state.degraded（降级负载原样或 null）与
       ZC.state.listSource（回包来源 cache/network 或 null），代次过期与 cancelled 不写（取代它
       的新一代取数自有结算）；result.degraded 语义为「降级负载或 null」。
       样式：骨架守卫钉死全文档恰好一个 style 段，筛选 CSS 在 13-css-filters.js（紧随
       12-css-chrome 之后）作为文本常量携带，本模块挂载时建 style 元素写入（textContent
       赋值；重复挂载先查重防重），模式与 12-css-chrome.js＋52-chrome.js 等价。
       接口（留给搜索 / 列表卡片，init 时挂到 ZC.filters）：state() 取当前筛选快照、
       params() 取与实际请求一致的 community_index 输入（恒为首页 load）、classify(item)/
       kindOf(item) 归一、match(item) 当前筛选下是否可见、items() 可见条目、rawItems() 当前
       排序下的全量条目、meta() 索引元数据（truncated/totalCount 等）、labels() 全仓索引的
       标签清单、onChange(fn) 订阅筛选与取数通知（返回退订函数）、setCategory/setSort/setLabel/
       setPage/reload/sync 驱动、errorText(code) 按 kind 的错误文案、isFiltered() 过滤是否生效、
       degraded() 最近结算的降级负载。
       unmount 摘自有节点、退订状态、移除样式与全部监听；模块自身无周期定时器、无存储接口。
       本地过滤（T069）：筛选之外叠加一层「只作用于本地展示」的过滤——作者（登录名整串
       忽略大小写）、关键词（标题／随附正文包含）、Bot（沿用 bot 口径隐藏）与一键重置。
       本地层叠在 zcFiltersVisible 里（客户端过滤之后再过一遍），绝不发请求、不改 params；
       匹配全部字面比较不构造正则；输入去抖 250ms（一次性定时器 unmount 清）。
       state() 口径保持筛选模型不变，本地层经 local() 只读快照暴露。 */
    var ZC_FILTERS = {
      category: "all", sort: "updated", label: "", page: 1,
      mode: "list", saved: null,   /* 搜索模式：local（本地命中）| repo（全仓命中）；saved 是进入搜索前的列表快照 */
      all: [], loaded: false,      /* 全仓索引（索引序）；loaded＝是否成功载入过（sync 判据） */
      truncated: false, total: null,
      items: [], labels: [], meta: null, subs: [],
      bar: null, segEl: null, thumb: null, toggleBtn: null, pauseBtn: null,
      panel: null, panelOpen: false, panelDyn: null,
      styleEl: null, unsub: null, unsubPause: null, listeners: []
    };
    /* ---------- 本地过滤（T069）----------
       三类条件：作者（登录名整串匹配、忽略大小写）、关键词（标题／随附正文字段包含匹配、
       忽略大小写）、Bot（隐藏机器人：[bot] 后缀或已知基名精确匹配，56-activity 的 isBot
       暴露为唯一判定源）。只作用于本地展示。
       输入清洗：去首尾空白、剔除 C0 控制字符与 DEL、截到长度上限；之后一律字面比较
       （indexOf／全等），绝不以用户输入构造正则。
       交互：文本输入去抖 250ms（一次性定时器，unmount 清）；Bot 开关与重置即时生效；
       重置一键清空三类并恢复列表与滚动（滚动与已挂窗口由 54-list 按进入过滤前的快照恢复）。
       状态口径：本地过滤值保留到视图关闭（与草稿无关）——unmount 只摘节点／监听／定时器，
       不清模型，同文档重挂按原值回填输入框；计数行「本地筛选 N/M」N＝当前最终可见条目，
       M＝全仓索引条目数。 */
    var ZC_LOCAL = {
      author: "", keyword: "", hideBots: false, timer: null,
      bar: null, badgeEl: null, authorInput: null, keywordInput: null, botsBtn: null, resetBtn: null, countEl: null,
      styleEl: null, listeners: []
    };
    var ZC_LOCAL_AUTHOR_MAX = 80;
    var ZC_LOCAL_KEYWORD_MAX = 120;
    var ZC_LOCAL_DEBOUNCE_MS = 250;
    var ZC_FILTERS_PER_PAGE = 50;   /* 仅作 meta.perPage 的兜底缺省（索引回包带真实 pageSize） */
    /* 五分段（照参考 channel-bar）：all 不过滤；issues＝kind issue；prs＝kind pull；
       open＝state open；closed＝state closed 或 merged（「关闭」「合并」合并为一类）。 */
    var ZC_FILTERS_CATEGORIES = ["all", "issues", "prs", "open", "closed"];
    var ZC_FILTERS_SORTS = ["updated", "created", "comments"];
    /* 分段图标（25-util 的 ZC_ICON_PATHS；glyph 是测试桩在无 createElementNS 环境的回退字形） */
    var ZC_FILTERS_CAT_ICONS = { all: ["layers", "≡"], issues: ["issue-open", "◎"], prs: ["pr-open", "⎇"], open: ["dot-ring", "∘"], closed: ["issue-closed", "⊘"] };
    /* 读链错误 kind 集合（契约：offline|limited|permission|server|client|not_found|bad_json|auth；
       auth＝凭证过期（auth_expired 码归此 kind），消费方按 kind 出专属视图） */
    var ZC_FILTERS_KINDS = { offline: true, limited: true, permission: true, server: true, client: true, not_found: true, bad_json: true, auth: true };
    var ZC_FILTERS_STRINGS = {
      zh: {
        "filters.bar.label": "筛选与排序",
        "filters.seg.aria": "社区讨论频道筛选",
        "filters.category.label": "分类",
        "filters.category.all": "全部",
        "filters.category.issues": "话题 Issues",
        "filters.category.prs": "代码 PRs",
        "filters.category.open": "开放中",
        "filters.category.closed": "已解决/已合并",
        "filters.sort.label": "排序",
        "filters.sort.updated": "按更新",
        "filters.sort.created": "按新建",
        "filters.sort.comments": "按评论",
        "filters.label.label": "标签",
        "filters.label.all": "全部标签",
        "filters.label.hits": "标签「{label}」命中 {hits}/{count} 条（客户端过滤）",
        "filters.stats.total": "共 {count} 条",
        "filters.stats.truncatedIndex": "索引不完整（仅收录前 {count} 条）",
        "filters.local.bar.label": "本地过滤",
        "filters.local.badge": "本地",
        "filters.local.badge.title": "本地过滤只作用于本地展示，不改变索引数据",
        "filters.local.author": "作者",
        "filters.local.author.placeholder": "作者登录名（完整匹配，忽略大小写）",
        "filters.local.keyword": "关键词",
        "filters.local.keyword.placeholder": "标题关键词（包含匹配）",
        "filters.local.bots": "隐藏机器人",
        "filters.local.reset": "重置本地过滤",
        "filters.local.count": "本地筛选 {n}/{m}",
        "filters.toggle": "筛选",
        "filters.toggle.title": "排序、标签、本地过滤与统计（不占主条）",
        "filters.panel.label": "筛选与排序",
        "filters.panel.close": "关闭",
        "filters.pause": "暂停双轨",
        "filters.resume": "恢复滚动",
        "filters.kind.offline": "网络异常，请检查连接后重试",
        "filters.kind.limited": "请求受限，请稍后重试",
        "filters.kind.permission": "没有访问权限",
        "filters.kind.server": "服务暂时不可用，请稍后重试",
        "filters.kind.not_found": "内容不存在或已被删除",
        "filters.kind.bad_json": "响应无法解析，请重试",
        "filters.kind.auth": "GitHub 登录凭证已过期",
        "filters.kind.client": "请求无效，请重试"
      },
      en: {
        "filters.bar.label": "Filter and sort",
        "filters.seg.aria": "Community channel filter",
        "filters.category.label": "Category",
        "filters.category.all": "All",
        "filters.category.issues": "Issues",
        "filters.category.prs": "Pull Requests",
        "filters.category.open": "Open",
        "filters.category.closed": "Closed / Merged",
        "filters.sort.label": "Sort",
        "filters.sort.updated": "Updated",
        "filters.sort.created": "Newest",
        "filters.sort.comments": "Comments",
        "filters.label.label": "Label",
        "filters.label.all": "All labels",
        "filters.label.hits": "Label \"{label}\": {hits}/{count} match (client-side filter)",
        "filters.stats.total": "{count} items",
        "filters.stats.truncatedIndex": "Index incomplete (first {count} items only)",
        "filters.local.bar.label": "Local filter",
        "filters.local.badge": "Local",
        "filters.local.badge.title": "Local filtering only affects the display; the index data is not changed",
        "filters.local.author": "Author",
        "filters.local.author.placeholder": "Author login (exact match, case-insensitive)",
        "filters.local.keyword": "Keyword",
        "filters.local.keyword.placeholder": "Title keyword (substring match)",
        "filters.local.bots": "Hide bots",
        "filters.local.reset": "Reset local filters",
        "filters.local.count": "Local filter {n}/{m}",
        "filters.toggle": "Filter",
        "filters.toggle.title": "Sort, labels, local filters and stats (kept off the main bar)",
        "filters.panel.label": "Filter and sort",
        "filters.panel.close": "Close",
        "filters.pause": "Pause Ticker",
        "filters.resume": "Resume Ticker",
        "filters.kind.offline": "Network error, check your connection and try again",
        "filters.kind.limited": "Rate limited, try again shortly",
        "filters.kind.permission": "No permission to access this",
        "filters.kind.server": "Service unavailable, try again later",
        "filters.kind.not_found": "Not found or removed",
        "filters.kind.bad_json": "Response could not be parsed, try again",
        "filters.kind.auth": "GitHub login expired",
        "filters.kind.client": "Invalid request, try again"
      }
    };
    function zcFiltersT(key, vars) {
      return zcT("filters." + key, vars);
    }
    /* ---------- 归一：kind 与状态类（分类互斥的唯一定义点）----------
       扩展侧已归一 status/kind 时直接采信；缺失或为 unknown 时按原始字段防御式推导：
       pull_request.merged_at 非空串 → merged；state open → open；closed 且有 pull_request 时
       merged_at 明确 null → closed、字段缺失 → unknown；closed 的 issue 没有 merged_at 概念，
       即 closed。返回 open|closed|merged|null，null ＝ 不可判定（unknown，三者都不落）。 */
    function zcFiltersKindOf(item) {
      if (!item || typeof item !== "object") return "issue";
      if (item.kind === "issue" || item.kind === "pull") return item.kind;
      return item.pull_request && typeof item.pull_request === "object" ? "pull" : "issue";
    }
    function zcFiltersClassify(item) {
      if (!item || typeof item !== "object") return null;
      if (item.status === "open" || item.status === "closed" || item.status === "merged") return item.status;
      if (item.status === "unknown") return null;
      var pr = item.pull_request && typeof item.pull_request === "object" ? item.pull_request : null;
      if (pr && typeof pr.merged_at === "string" && pr.merged_at) return "merged";
      if (item.state === "open") return "open";
      if (item.state === "closed") {
        if (!pr) return "closed";
        if (pr.merged_at === null) return "closed";
        return null;
      }
      return null;
    }
    /* 当前 category＋label 下条目是否可见：issues/prs 按 kind，open/closed 按 classify 收窄
       （closed 类＝closed 或 merged 两类合一）；全部不筛；label 是客户端过滤 */
    function zcFiltersMatchItem(item) {
      var f = ZC_FILTERS;
      if (f.category === "issues" || f.category === "prs") {
        if (zcFiltersKindOf(item) !== (f.category === "issues" ? "issue" : "pull")) return false;
      } else if (f.category === "open" || f.category === "closed") {
        var cls = zcFiltersClassify(item);
        if (f.category === "open" ? cls !== "open" : (cls !== "closed" && cls !== "merged")) return false;
      }
      if (f.label) {
        var labels = item && typeof item === "object" && Array.isArray(item.labels) ? item.labels : [];
        var hit = false;
        labels.forEach(function (name) {
          if (name === f.label) hit = true;
        });
        if (!hit) return false;
      }
      return true;
    }
    /* 可见条目：客户端过滤（category＋label）之后再叠加本地过滤层（T069）——
       两层都只作用于本地展示，绝不发请求；叠加口径＝先筛选后本地。 */
    function zcFiltersVisible() {
      return ZC_FILTERS.items.filter(function (item) {
        return zcFiltersMatchItem(item) && zcLocalMatchItem(item);
      });
    }
    /* ---------- 本地排序（语义对齐服务端 sort=<键>&direction=desc）----------
       updated/created 按 ISO 串降序（字典序＝时间序）、comments 按数值降序；同值保持索引序
       （decorate-sort-undecorate 自带稳定，不依赖宿主 sort 的稳定性）。缺失字段按最小值兜底。 */
    function zcFiltersSortKeyOf(item, sort) {
      if (!item || typeof item !== "object") return sort === "comments" ? 0 : "";
      if (sort === "comments") {
        var n = item.comments;
        return typeof n === "number" && isFinite(n) ? n : 0;
      }
      var field = sort === "created" ? item.created_at : item.updated_at;
      return typeof field === "string" ? field : "";
    }
    function zcFiltersSortBy(items, sort) {
      var safe = Array.isArray(items) ? items : [];
      /* decorate-sort-undecorate：经输入数组的 map/slice 产出（数组 realm 跟随输入，
         测试桩跨 realm 比较才成立）；同值以原索引决胜（自带稳定，不依赖宿主 sort 稳定性） */
      var decorated = safe.map(function (item, index) {
        return [zcFiltersSortKeyOf(item, sort), index, item];
      });
      decorated.sort(function (a, b) {
        if (a[0] > b[0]) return -1;
        if (a[0] < b[0]) return 1;
        return a[1] - b[1];
      });
      return decorated.map(function (entry) { return entry[2]; });
    }
    /* ---------- 本地过滤（T069）：清洗、匹配、动作（全部字面比较，不构造正则）---------- */
    function zcLocalTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_LOCAL.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 输入清洗：剔除 C0／C1 控制字符与 DEL、截到上限、去首尾空白——之后只作字面比较。
       控制字符（含 NUL／换行／制表）不参与匹配，正则元字符按普通文本对待。 */
    function zcLocalClean(raw, cap) {
      var text = typeof raw === "string" ? raw : "";
      var out = "";
      var i = 0;
      for (i = 0; i < text.length && out.length < cap; i += 1) {
        var code = text.charCodeAt(i);
        if (code < 32 || code === 127 || (code >= 128 && code <= 159)) continue;
        out += text.charAt(i);
      }
      var start = 0;
      var end = out.length;
      while (start < end && out.charCodeAt(start) === 32) start += 1;
      while (end > start && out.charCodeAt(end - 1) === 32) end -= 1;
      return out.slice(start, end);
    }
    function zcLocalLoginOf(item) {
      if (!item || typeof item !== "object") return "";
      if (typeof item.user === "string") return item.user;
      if (item.user && typeof item.user === "object" && typeof item.user.login === "string") return item.user.login;
      return "";
    }
    function zcLocalBotOf(item) {
      if (ZC.activity && typeof ZC.activity.isBot === "function") {
        return ZC.activity.isBot(zcLocalLoginOf(item)) === true;
      }
      var login = zcLocalLoginOf(item).toLowerCase();   /* 兜底：activity 缺席时只认 [bot] 后缀 */
      return login.length >= 5 && login.slice(-5) === "[bot]";
    }
    function zcLocalAuthorHit(item) {
      if (ZC_LOCAL.author === "") return true;
      return zcLocalLoginOf(item).toLowerCase() === ZC_LOCAL.author;
    }
    function zcLocalKeywordHit(item) {
      if (ZC_LOCAL.keyword === "") return true;
      var title = item && typeof item === "object" && typeof item.title === "string" ? item.title : "";
      if (title.toLowerCase().indexOf(ZC_LOCAL.keyword) >= 0) return true;
      var body = item && typeof item === "object" && typeof item.body === "string" ? item.body : "";
      return body.toLowerCase().indexOf(ZC_LOCAL.keyword) >= 0;
    }
    function zcLocalBotHit(item) {
      if (!ZC_LOCAL.hideBots) return true;
      return !zcLocalBotOf(item);
    }
    function zcLocalMatchItem(item) {
      return zcLocalAuthorHit(item) && zcLocalKeywordHit(item) && zcLocalBotHit(item);
    }
    function zcLocalActive() {
      return ZC_LOCAL.author !== "" || ZC_LOCAL.keyword !== "" || ZC_LOCAL.hideBots === true;
    }
    function zcLocalTimerClear() {
      if (ZC_LOCAL.timer !== null) {
        clearTimeout(ZC_LOCAL.timer);
        ZC_LOCAL.timer = null;
      }
    }
    /* 应用（去抖到期后调用）：从输入框取清洗值（清洗后再统一小写——匹配侧一律小写比较，
       忽略大小写），变了才重算可见集并通知（不发任何请求） */
    function zcLocalApply() {
      var author = ZC_LOCAL.authorInput ? zcLocalClean(ZC_LOCAL.authorInput.value, ZC_LOCAL_AUTHOR_MAX).toLowerCase() : "";
      var keyword = ZC_LOCAL.keywordInput ? zcLocalClean(ZC_LOCAL.keywordInput.value, ZC_LOCAL_KEYWORD_MAX).toLowerCase() : "";
      if (author === ZC_LOCAL.author && keyword === ZC_LOCAL.keyword) return;
      ZC_LOCAL.author = author;
      ZC_LOCAL.keyword = keyword;
      zcFiltersRender();   /* 统计行与本地计数随可见集刷新；本地条只同步文本，不重建输入 */
      zcFiltersNotify();
    }
    function zcLocalOnInput() {
      zcLocalTimerClear();
      ZC_LOCAL.timer = setTimeout(function () {
        ZC_LOCAL.timer = null;
        zcLocalApply();
      }, ZC_LOCAL_DEBOUNCE_MS);
    }
    function zcLocalSetBots(on) {
      var next = on === true;
      if (next === ZC_LOCAL.hideBots) return;
      ZC_LOCAL.hideBots = next;
      zcFiltersRender();
      zcFiltersNotify();
    }
    /* 一键重置：清空三类并恢复原列表；滚动与已挂窗口由 54-list 按快照恢复（zcFiltersNotify） */
    function zcLocalReset() {
      zcLocalTimerClear();
      ZC_LOCAL.author = "";
      ZC_LOCAL.keyword = "";
      ZC_LOCAL.hideBots = false;
      if (ZC_LOCAL.authorInput) ZC_LOCAL.authorInput.value = "";
      if (ZC_LOCAL.keywordInput) ZC_LOCAL.keywordInput.value = "";
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcLocalBuildBar() {
      var bar = zcEl("div", { id: "zc-local-bar", class: "zc-local", role: "group", "aria-label": zcFiltersT("local.bar.label") });
      ZC_LOCAL.badgeEl = zcEl("span", { class: "zc-local-badge", text: zcFiltersT("local.badge") });
      bar.appendChild(ZC_LOCAL.badgeEl);
      var author = zcEl("input", {
        id: "zc-local-author", class: "zc-local-input", type: "text",
        "aria-label": zcFiltersT("local.author"), placeholder: zcFiltersT("local.author.placeholder")
      });
      author.value = ZC_LOCAL.author;
      zcLocalTrack(author, "input", zcLocalOnInput);
      ZC_LOCAL.authorInput = author;
      bar.appendChild(zcEl("label", { class: "zc-local-label", for: "zc-local-author", text: zcFiltersT("local.author") }));
      bar.appendChild(author);
      var keyword = zcEl("input", {
        id: "zc-local-keyword", class: "zc-local-input", type: "text",
        "aria-label": zcFiltersT("local.keyword"), placeholder: zcFiltersT("local.keyword.placeholder")
      });
      keyword.value = ZC_LOCAL.keyword;
      zcLocalTrack(keyword, "input", zcLocalOnInput);
      ZC_LOCAL.keywordInput = keyword;
      bar.appendChild(zcEl("label", { class: "zc-local-label", for: "zc-local-keyword", text: zcFiltersT("local.keyword") }));
      bar.appendChild(keyword);
      ZC_LOCAL.botsBtn = zcEl("button", {
        id: "zc-local-bots", class: "zc-local-btn", type: "button",
        text: zcFiltersT("local.bots"), "aria-pressed": ZC_LOCAL.hideBots ? "true" : "false"
      });
      zcLocalTrack(ZC_LOCAL.botsBtn, "click", function () { zcLocalSetBots(!ZC_LOCAL.hideBots); });
      bar.appendChild(ZC_LOCAL.botsBtn);
      ZC_LOCAL.resetBtn = zcEl("button", {
        id: "zc-local-reset", class: "zc-local-btn", type: "button", text: zcFiltersT("local.reset")
      });
      zcLocalTrack(ZC_LOCAL.resetBtn, "click", zcLocalReset);
      bar.appendChild(ZC_LOCAL.resetBtn);
      ZC_LOCAL.countEl = zcEl("p", { id: "zc-local-count", class: "zc-local-count" });
      bar.appendChild(ZC_LOCAL.countEl);
      return bar;
    }
    /* 本地条文案与计数同步：只更新文本与按下态，不重建输入框（打字与输入法合成不因重绘打断）；
       由 zcFiltersRender 在语言或筛选状态变化时调用。 */
    function zcLocalSync() {
      var l = ZC_LOCAL;
      if (!l.bar) return;
      if (l.badgeEl) {
        l.badgeEl.setAttribute("title", zcFiltersT("local.badge.title"));
        l.badgeEl.textContent = zcFiltersT("local.badge");
      }
      if (l.authorInput) {
        l.authorInput.setAttribute("aria-label", zcFiltersT("local.author"));
        l.authorInput.setAttribute("placeholder", zcFiltersT("local.author.placeholder"));
      }
      if (l.keywordInput) {
        l.keywordInput.setAttribute("aria-label", zcFiltersT("local.keyword"));
        l.keywordInput.setAttribute("placeholder", zcFiltersT("local.keyword.placeholder"));
      }
      if (l.botsBtn) {
        l.botsBtn.textContent = zcFiltersT("local.bots");
        l.botsBtn.setAttribute("aria-pressed", l.hideBots ? "true" : "false");
      }
      if (l.resetBtn) l.resetBtn.textContent = zcFiltersT("local.reset");
      if (l.countEl) {
        zcClear(l.countEl);
        if (zcLocalActive()) {
          l.countEl.appendChild(document.createTextNode(
            zcFiltersT("local.count", { n: zcFiltersVisible().length, m: ZC_FILTERS.items.length })
          ));
        }
      }
    }
    function zcLocalMountStyle() {
      if (ZC_LOCAL.styleEl || !ZC_LOCAL_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-local-style";
      el.textContent = ZC_LOCAL_CSS;
      document.head.appendChild(el);
      ZC_LOCAL.styleEl = el;
    }
    function zcLocalMount(host) {
      if (!host) return;
      zcLocalMountStyle();
      if (ZC_LOCAL.bar && ZC_LOCAL.bar.parentNode) ZC_LOCAL.bar.parentNode.removeChild(ZC_LOCAL.bar);
      ZC_LOCAL.bar = zcLocalBuildBar();
      host.appendChild(ZC_LOCAL.bar);   /* W2 复刻：本地条收进「筛选」浮层（打开浮层时挂进面板） */
    }
    /* 卸载：清防抖定时器、摘监听、摘条与样式；模型值（author/keyword/hideBots）保留到视图关闭 */
    function zcLocalTeardown() {
      zcLocalTimerClear();
      ZC_LOCAL.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      ZC_LOCAL.listeners = [];
      if (ZC_LOCAL.bar && ZC_LOCAL.bar.parentNode) ZC_LOCAL.bar.parentNode.removeChild(ZC_LOCAL.bar);
      ZC_LOCAL.bar = null;
      ZC_LOCAL.badgeEl = null;
      ZC_LOCAL.authorInput = null;
      ZC_LOCAL.keywordInput = null;
      ZC_LOCAL.botsBtn = null;
      ZC_LOCAL.resetBtn = null;
      ZC_LOCAL.countEl = null;
      if (ZC_LOCAL.styleEl && ZC_LOCAL.styleEl.parentNode) ZC_LOCAL.styleEl.parentNode.removeChild(ZC_LOCAL.styleEl);
      ZC_LOCAL.styleEl = null;
    }
    function zcFiltersCollectLabels(items) {
      var seen = {};
      var safe = Array.isArray(items) ? items : [];
      var out = safe.slice(0, 0);   /* 空 but 同 realm：labels() 的拷贝与比较不做跨 realm */
      safe.forEach(function (item) {
        var labels = item && typeof item === "object" && Array.isArray(item.labels) ? item.labels : [];
        labels.forEach(function (name) {
          if (typeof name !== "string" || !name || seen[name]) return;
          seen[name] = true;
          out.push(name);
        });
      });
      out.sort();
      return out;
    }
    /* ---------- 与实际请求一致的输入：索引模型下恒为首页 load（快照拷贝）----------
       force 只在 reload({refresh:true}) 时由取数入口追加；筛选／排序全在本地，没有查询键。 */
    function zcFiltersIntOf(value) {
      return typeof value === "number" && value >= 0 && value % 1 === 0 ? value : null;
    }
    function zcFiltersParams() {
      return { action: "load", page: 1 };
    }
    /* 索引元数据：page 恒 1（没有服务端分页）；truncated＝索引不完整；totalCount＝服务端总数 */
    function zcFiltersIndexMeta(data, count) {
      var pageSize = zcFiltersIntOf(data.pageSize);
      return {
        page: 1,
        perPage: pageSize !== null && pageSize > 0 ? pageSize : ZC_FILTERS_PER_PAGE,
        totalPages: 1,
        hasNext: false,
        stoppedEarly: false,
        truncated: data.truncated === true,
        count: count,
        totalCount: zcFiltersIntOf(data.total)
      };
    }
    /* ---------- 错误文案按 kind：同一 kind 的不同 error 码共用同一句（不按 error 区分断网与限流）---------- */
    function zcFiltersErrorText() {
      var kind = ZC_STATE.lastErrorKind;
      if (!ZC_FILTERS_KINDS[kind]) kind = "client";
      return zcFiltersT("kind." + kind);
    }
    /* ---------- 订阅：筛选变化与取数完成都通知（列表卡片据此刷新）---------- */
    function zcFiltersOnChange(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_FILTERS.subs.push(fn);
      return function () {
        var at = ZC_FILTERS.subs.indexOf(fn);
        if (at >= 0) ZC_FILTERS.subs.splice(at, 1);
      };
    }
    function zcFiltersNotify() {
      ZC_FILTERS.subs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 单个订阅者异常不阻断其余通知 */ }
      });
    }
    /* ---------- 搜索模式（49-search 调用）----------
       进入搜索先快照当前列表（items/meta/labels 原引用保存），本地/全仓命中整组替换条目与
       统计；退出（清空搜索框或 unmount）按快照恢复，不丢原筛选状态（category/sort/label/page
       全程未动）、不发请求。列表取数（load）会把模式切回 list——此刻在途的搜索回包由
       49-search 按「模式已离开」丢弃。 */
    function zcFiltersBeginSearch(kind) {
      if (kind !== "local" && kind !== "repo") return;
      if (ZC_FILTERS.mode === "list") {
        ZC_FILTERS.saved = { items: ZC_FILTERS.items, meta: ZC_FILTERS.meta, labels: ZC_FILTERS.labels };
      }
      ZC_FILTERS.mode = kind;
    }
    function zcFiltersApplyLocal(matches, total) {
      ZC_FILTERS.mode = "local";
      ZC_FILTERS.items = Array.isArray(matches) ? matches : [];
      ZC_FILTERS.meta = {
        page: 1, perPage: ZC_FILTERS_PER_PAGE, totalPages: null, hasNext: false,
        stoppedEarly: false, truncated: false,
        count: ZC_FILTERS.items.length,
        totalCount: typeof total === "number" ? total : null   /* 本地口径：覆盖的全仓索引条目数 */
      };
      ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.items);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersApplyRepo(payload) {
      var data = payload && typeof payload === "object" ? payload : {};
      var page = zcFiltersIntOf(data.page);
      var perPage = zcFiltersIntOf(data.perPage);
      var total = zcFiltersIntOf(data.totalPages);
      ZC_FILTERS.mode = "repo";
      ZC_FILTERS.items = Array.isArray(data.items) ? data.items : [];
      ZC_FILTERS.meta = {
        page: page !== null && page > 0 ? page : 1,
        perPage: perPage !== null && perPage > 0 ? perPage : ZC_FILTERS_PER_PAGE,
        totalPages: total,
        hasNext: data.hasNext === true,
        stoppedEarly: false,
        truncated: false,
        count: ZC_FILTERS.items.length,
        totalCount: zcFiltersIntOf(data.totalCount)
      };
      ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.items);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersExitSearch() {
      if (ZC_FILTERS.mode === "list") return;
      var saved = ZC_FILTERS.saved;
      ZC_FILTERS.mode = "list";
      ZC_FILTERS.saved = null;
      if (saved) {
        ZC_FILTERS.items = saved.items;
        ZC_FILTERS.meta = saved.meta;
        ZC_FILTERS.labels = saved.labels;
      }
      zcFiltersRender();
      zcFiltersNotify();
    }
    /* 本地匹配的基集：全仓索引（不再只搜已加载页——索引模型下本地车道覆盖全量条目，
       词改窄仍可放宽；进入搜索前的快照只承担退出恢复） */
    function zcFiltersSearchBaseItems() {
      return ZC_FILTERS.all.slice();
    }
    /* 过滤是否生效（空态分流消费）：分类不在「全部」、挂了标签、本地过滤激活或处于搜索模式，
       任一为真。 */
    function zcFiltersIsFiltered() {
      return ZC_FILTERS.category !== "all" || ZC_FILTERS.label !== "" || zcLocalActive() || ZC_FILTERS.mode !== "list";
    }
    /* 最近一次列表结算的降级负载（或 null）：50-shell 韧性条消费（缓存于 {time} 与恢复动作） */
    function zcFiltersDegraded() {
      return ZC_STATE.degraded || null;
    }
    /* 取数回包里携带的恢复时刻（限流／断网 retryAt，ISO）→ epoch 毫秒；缺失或不可解析为 null。
       供前台同步把退避窗口折算到自己的时钟刻度。 */
    function zcFiltersRetryMs(payload) {
      var raw = payload && typeof payload === "object" ? payload.retryAt : null;
      if (typeof raw !== "string") return null;
      var ms = Date.parse(raw);
      return isNaN(ms) ? null : ms;
    }
    function zcFiltersRetryIso(payload) {
      return payload && typeof payload === "object" && typeof payload.retryAt === "string" ? payload.retryAt : null;
    }
    /* ---------- 余页并发抓取（≤2 在途）：按页序拼进首页条目之后 ----------
       第 2..pageCount 页不带 force；任一页失败（含 cancelled／网络拒绝）即整体失败，结算时
       已收到的页不落地；代次过期停发余页并把整体按取消结算（FIX-006：外层 Promise 收敛为
       {ok:false,code:"cancelled"}，不落数据不写态，不留下永不结算的外层）。 */
    function zcFiltersFetchRest(firstData, pageCount, gen) {
      var firstItems = Array.isArray(firstData.items) ? firstData.items : [];
      if (pageCount <= 1) return Promise.resolve({ ok: true, all: firstItems.slice() });
      return new Promise(function (resolve) {
        var pages = {};
        var received = 0;
        var target = pageCount - 1;
        var stopped = false;
        var next = 2;
        var inFlight = 0;
        var finish = function (ok, res, all) {
          if (stopped) return;
          stopped = true;
          resolve(ok ? { ok: true, all: all } : { ok: false, res: res });
        };
        var launch = function () {
          while (!stopped && inFlight < 2 && next <= pageCount) {
            (function (page) {
              inFlight += 1;
              var pending;
              try {
                pending = zcApi.index({ action: "load", page: page });
              } catch (e) {
                inFlight -= 1;
                finish(false, null);
                return;
              }
              pending.then(function (res) {
                inFlight -= 1;
                if (gen !== ZC_STATE.generation) { finish(false, { code: "cancelled" }); return; }   /* 代次过期：停发余页＋按取消结算外层 */
                if (!res || res.ok !== true) { finish(false, res); return; }
                var data = res.data && typeof res.data === "object" ? res.data : {};
                pages[page] = Array.isArray(data.items) ? data.items : [];
                received += 1;
                if (received >= target) {
                  var all = firstItems.slice();
                  for (var p = 2; p <= pageCount; p += 1) {
                    var chunk = pages[p];
                    for (var i = 0; chunk && i < chunk.length; i += 1) all.push(chunk[i]);
                  }
                  finish(true, null, all);
                  return;
                }
                launch();
              }, function () {
                inFlight -= 1;
                if (gen !== ZC_STATE.generation) { finish(false, { code: "cancelled" }); return; }   /* 代次过期：同取消口径结算 */
                finish(false, null);
              });
            })(next);
            next += 1;
          }
        };
        launch();
      });
    }
    /* ---------- 取消结算（FIX-006 统一契约）----------
       换代（ZC_STATE.generation 变了）／卸载／早退路径下，每个在途 Promise 都有限结算一次：
       取消按统一形状 { ok:false, code:"cancelled", … } resolve（与 40-api abortAll 的 cancelled
       码同形，probes.cjs sync 模式的 x?.code==='cancelled' 判定兼容）。取消不写 ZC.state、
       不通知订阅者（旧代不渲染、不提示网络失败，取代它的新一代取数自有结算）；消费方既有
       cancelled 守卫静默续链（52-chrome zcChromeSyncSettle、68-fg-sync zcFgSettle、90-boot arm）。
       resolve 天然幂等：多重守卫即便都触发也只结算一次。
       zcFiltersSync 的两处换代守卫（FIX-008）把该形状按字段内联写出、不走本 helper：公开入口
       必须自包含——probes.cjs sync 把 zcFiltersSync 单体截取进隔离沙箱运行，helper 不随行，
       入口内调用它即 ReferenceError 崩探针（exit 1）。其余 6 处守卫照常共用本 helper。 */
    function zcFiltersCancelled(forSync) {
      var out = { ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null };
      if (forSync === true) { out.changed = 0; out.reloaded = false; out.retryAt = null; }
      return out;
    }
    /* ---------- 结算：成功落数据（all／items／meta／labels／counts）与失败翻错误态 ---------- */
    function zcFiltersSettleFailure(res, resolve) {
      if (res === null || res === undefined) {
        zcSetState({ phase: "error", lastError: "network", lastErrorKind: "offline", lastErrorRetryAt: null, degraded: null, listSource: null });
        resolve({ ok: false, code: "network", kind: "offline", unchanged: false, degraded: null, source: null, retryAtMs: null });
        return;
      }
      var code = typeof res.code === "string" ? res.code : "unknown";
      if (code === "cancelled") {
        /* 代次取消：静默忽略（不写结算态：取代它的新一代取数自有结算） */
        resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null });
        return;
      }
      var kind = res.data && typeof res.data.kind === "string" ? res.data.kind : "";
      /* 恢复时刻一并入态（毫秒或 null）：限流错误视图算「HH:MM 后恢复」用，成功／重取时清空 */
      var retryMs = zcFiltersRetryMs(res.data);
      zcSetState({ phase: "error", lastError: code, lastErrorKind: ZC_FILTERS_KINDS[kind] ? kind : "", lastErrorRetryAt: retryMs, degraded: null, listSource: null });
      resolve({ ok: false, code: code, kind: ZC_FILTERS_KINDS[kind] ? kind : "", unchanged: false, degraded: null, source: null, retryAtMs: retryMs });
    }
    function zcFiltersFeedTicker(data, all) {
      var feed = data;
      if (data.items !== all) {
        /* 多页拼接：浅拷贝回包把 items 换成全量再喂弹幕活动池（降级回包在 helper 内跳过） */
        feed = {};
        for (var key in data) {
          if (Object.prototype.hasOwnProperty.call(data, key)) feed[key] = data[key];
        }
        feed.items = all;
      }
      zcTickerFeedIn("list", feed);
    }
    function zcFiltersSettleLoad(data, all, resolve) {
      var degradedPayload = data.degraded === undefined || data.degraded === null ? null : data.degraded;
      var listSource = typeof data.source === "string" ? data.source : null;
      var listMeta = zcFiltersIndexMeta(data, all.length);
      var sorted = zcFiltersSortBy(all, ZC_FILTERS.sort);
      if (ZC_FILTERS.mode === "list") {
        ZC_FILTERS.items = sorted;
        ZC_FILTERS.meta = listMeta;
        ZC_FILTERS.labels = zcFiltersCollectLabels(all);
      } else if (ZC_FILTERS.saved) {
        /* 取数发生在搜索进行中（列表在途迟到）：快照静默换成新列表，搜索现场不动 */
        ZC_FILTERS.saved = { items: sorted, meta: listMeta, labels: zcFiltersCollectLabels(all) };
      }
      ZC_FILTERS.all = all;
      ZC_FILTERS.loaded = true;
      ZC_FILTERS.truncated = data.truncated === true;
      ZC_FILTERS.total = zcFiltersIntOf(data.total);
      var counts = zcFiltersCountsValid(data.counts) ? data.counts : null;
      if (counts !== null) zcSetState({ communityCounts: counts });   /* 分段徽标与面板头同源消费 */
      zcSetState({
        phase: all.length === 0 ? "empty" : "ready",
        lastError: "", lastErrorKind: "", lastErrorRetryAt: null,
        degraded: degradedPayload, listSource: listSource
      });
      zcFiltersFeedTicker(data, all);
      resolve({
        ok: true, code: "", kind: "",
        unchanged: data.unchanged === true,   /* force 且全部 304：数据未被覆盖 */
        degraded: degradedPayload,
        source: listSource,
        retryAtMs: zcFiltersRetryMs(data.degraded)
      });
    }
    /* ---------- 唯一取数入口：代次法丢弃迟到回包，cancelled 静默 ----------
       opts 可选 { refresh: true }——手动同步／前台同步的共享刷新走索引 force（扩展侧逐页
       条件请求 If-None-Match）。返回值：结果 Promise（既有调用方零改动——忽略即可），收口为
       { ok, code, kind, unchanged, degraded, source, retryAtMs }；迟到的旧代次回包按取消结算
       （FIX-006：resolve {ok:false,code:"cancelled"}，不写态不渲染——调用方按既有 cancelled
       守卫静默）。状态与通知次序与旧服务端分页版本一致。
       每次取数恰一次 community_index load page 1 调用；回包 pageCount > 1 时补取第 2..N 页
       （在途 ≤2、不带 force）拼成全量。 */
    function zcFiltersLoad(opts) {
      var refresh = !!(opts && typeof opts === "object" && opts.refresh === true);
      ZC_STATE.generation += 1;
      var gen = ZC_STATE.generation;
      ZC_FILTERS.meta = null;   /* 在途不显示上一轮统计，避免旧口径误导 */
      ZC_FILTERS.mode = "list"; /* 列表取数即退出搜索模式；在途搜索回包由 49-search 按模式丢弃 */
      ZC_FILTERS.saved = null;
      zcSetState({ phase: "loading", lastError: "", lastErrorKind: "", lastErrorRetryAt: null });
      var pending;
      try {
        pending = refresh
          ? zcApi.index({ action: "load", page: 1, force: true })
          : zcApi.index({ action: "load", page: 1 });
      } catch (e) {
        var throwCode = e && typeof e.code === "string" ? e.code : "unknown";
        zcSetState({ phase: "error", lastError: throwCode, lastErrorKind: "", lastErrorRetryAt: null, degraded: null, listSource: null });
        zcFiltersNotify();
        return Promise.resolve({ ok: false, code: throwCode, kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null });
      }
      return new Promise(function (resolve) {
        pending.then(function (res) {
          if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次回包：按取消结算（不写态不渲染） */
          if (res && res.ok) {
            var data = res.data && typeof res.data === "object" ? res.data : {};
            var pageCount = zcFiltersIntOf(data.pageCount);
            if (pageCount === null || pageCount < 1) pageCount = 1;
            zcFiltersFetchRest(data, pageCount, gen).then(function (part) {
              if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次回包：按取消结算（reloaded 内层同此收敛，外层不连带挂起） */
              if (part.ok) {
                zcFiltersSettleLoad(data, part.all, resolve);
              } else {
                zcFiltersSettleFailure(part.res, resolve);
              }
              zcFiltersNotify();
            });
          } else {
            zcFiltersSettleFailure(res, resolve);
            zcFiltersNotify();
          }
        }, function () {
          if (gen !== ZC_STATE.generation) { resolve(zcFiltersCancelled(false)); return; }   /* 迟到的旧代次拒绝：同取消口径结算 */
          zcFiltersSettleFailure(null, resolve);
          zcFiltersNotify();
        });
      });
    }
    /* ---------- 增量并入（sync）：按 number 更新／插入后按索引序重排 ---------- */
    function zcFiltersMergeSync(changed, removed) {
      var all = ZC_FILTERS.all.slice();   /* 拷贝上并入（数组 realm 跟随原 all），不动调用方持有的引用 */
      var at = {};
      for (var i = 0; i < all.length; i += 1) {
        var it = all[i];
        if (it && typeof it === "object" && typeof it.number === "number") at[it.number] = i;
      }
      var applied = 0;
      changed.forEach(function (item) {
        var n = item && typeof item === "object" && typeof item.number === "number" ? item.number : null;
        if (n === null) return;
        if (at[n] === undefined) {
          at[n] = all.length;
          all.push(item);
        } else {
          all[at[n]] = item;
        }
        applied += 1;
      });
      if (removed.length > 0) {
        var drop = {};
        removed.forEach(function (n) {
          if (typeof n === "number") drop[n] = true;
        });
        all = all.filter(function (item) {
          var num = item && typeof item.number === "number" ? item.number : null;
          if (num !== null && drop[num] === true) { applied += 1; return false; }
          return true;
        });
      }
      /* 并入后按索引序重排（updated 降序稳定）；视图排序在调用处按当前 sort 另做 */
      ZC_FILTERS.all = zcFiltersSortBy(all, "updated");
      return applied;
    }
    /* ---------- 增量同步入口（B2 自动同步消费）：结算形状同 reload＋changed/reloaded ----------
       索引为空（从未成功载入）时等同 reload()；reloaded:true（触顶重建／游标丢失）内部转
       一次 reload({refresh:true})（不弹同步提示）；无变更零重画（不通知订阅者）。
       失败静默：自动同步不翻全局错误态，retryAt（ISO）与 retryAtMs 透传给前台同步退避。 */
    /* 自动同步触发的整取（索引为空的首取／reloaded 整库重建）走静默载入：置壳的 silentLoad 标记，
       loading 相位不画骨架（错误卡／已展示列表原地保留，自动重试不闪屏），回包结算即摘标记——与
       90-boot 首屏静默补发同一机制；壳分片缺席（切片沙箱）时直接透传。 */
    function zcFiltersSyncSilent(run) {
      if (typeof ZC_SHELL === "undefined" || !ZC_SHELL) return run();
      ZC_SHELL.silentLoad = true;
      var done = function () { ZC_SHELL.silentLoad = false; };
      var pendingOut = run();
      if (pendingOut && typeof pendingOut.then === "function") pendingOut.then(done, done);
      else ZC_SHELL.silentLoad = false;
      return pendingOut;
    }
    function zcFiltersSync() {
      if (!ZC_FILTERS.loaded) return zcFiltersSyncSilent(function () { return zcFiltersLoad(); });
      ZC_STATE.generation += 1;
      var gen = ZC_STATE.generation;
      var pending;
      try {
        pending = zcApi.index({ action: "sync" });
      } catch (e) {
        var throwCode = e && typeof e.code === "string" ? e.code : "unknown";
        return Promise.resolve({ ok: false, code: throwCode, kind: "", unchanged: false, changed: 0, reloaded: false, degraded: null, source: null, retryAtMs: null, retryAt: null });
      }
      return new Promise(function (resolve) {
        pending.then(function (res) {
          if (gen !== ZC_STATE.generation) { resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null, changed: 0, reloaded: false, retryAt: null }); return; }   /* 迟到的旧代次回包：按取消结算（不写态不渲染，不计账；链由消费方照续）。形状内联＝zcFiltersCancelled(true) 逐字段一致：公开入口自包含（探针单体截取本函数，见取消结算段注） */
          if (!res || res.ok !== true) {
            var code = res && typeof res.code === "string" ? res.code : "network";
            var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
            resolve({
              ok: false, code: code,
              kind: code === "network" && !kind ? "offline" : (ZC_FILTERS_KINDS[kind] ? kind : ""),
              unchanged: false, changed: 0, reloaded: false,
              degraded: null, source: null,
              retryAtMs: res ? zcFiltersRetryMs(res.data) : null,
              retryAt: res ? zcFiltersRetryIso(res.data) : null
            });
            return;
          }
          var data = res.data && typeof res.data === "object" ? res.data : {};
          if (data.reloaded === true) {
            /* 触顶／游标丢失：服务端已整库重建——内部转强制重拉，结算沿用 reload 形状＋reloaded */
            zcFiltersSyncSilent(function () { return zcFiltersLoad({ refresh: true }); }).then(function (out) {
              resolve({
                ok: !!(out && out.ok === true),
                code: out ? out.code : "unknown",
                kind: out ? out.kind : "",
                unchanged: !!(out && out.unchanged === true),
                changed: 0, reloaded: true,
                degraded: out ? out.degraded : null,
                source: out ? out.source : null,
                retryAtMs: out ? out.retryAtMs : null,
                retryAt: null
              });
            });
            return;
          }
          var changed = Array.isArray(data.changed) ? data.changed : [];
          var removed = Array.isArray(data.removed) ? data.removed : [];
          var degradedPayload = data.degraded === undefined || data.degraded === null ? null : data.degraded;
          if (changed.length === 0 && removed.length === 0) {
            /* 无变更：零重画（不动 items／meta／labels／计数，不通知订阅者） */
            resolve({
              ok: true, code: "", kind: "",
              unchanged: data.unchanged === true, changed: 0, reloaded: false,
              degraded: degradedPayload,
              source: typeof data.source === "string" ? data.source : null,
              retryAtMs: null, retryAt: null
            });
            return;
          }
          var applied = zcFiltersMergeSync(changed, removed);
          var counts = zcFiltersCountsValid(data.counts) ? data.counts : null;
          if (counts !== null) zcSetState({ communityCounts: counts });
          ZC_FILTERS.truncated = data.truncated === true;
          ZC_FILTERS.total = zcFiltersIntOf(data.total);
          var listMeta = zcFiltersIndexMeta(data, ZC_FILTERS.all.length);
          if (ZC_FILTERS.mode === "list") {
            ZC_FILTERS.items = zcFiltersSortBy(ZC_FILTERS.all, ZC_FILTERS.sort);
            ZC_FILTERS.meta = listMeta;
            ZC_FILTERS.labels = zcFiltersCollectLabels(ZC_FILTERS.all);
          } else if (ZC_FILTERS.saved) {
            ZC_FILTERS.saved = { items: zcFiltersSortBy(ZC_FILTERS.all, ZC_FILTERS.sort), meta: listMeta, labels: zcFiltersCollectLabels(ZC_FILTERS.all) };
          }
          zcFiltersRender();
          zcFiltersNotify();
          resolve({
            ok: true, code: "", kind: "",
            unchanged: false, changed: applied, reloaded: false,
            degraded: degradedPayload,
            source: typeof data.source === "string" ? data.source : null,
            retryAtMs: null, retryAt: null
          });
        }, function () {
          if (gen !== ZC_STATE.generation) { resolve({ ok: false, code: "cancelled", kind: "", unchanged: false, degraded: null, source: null, retryAtMs: null, changed: 0, reloaded: false, retryAt: null }); return; }   /* 迟到的旧代次拒绝：同取消口径结算（形状内联＝zcFiltersCancelled(true)：公开入口自包含） */
          resolve({ ok: false, code: "network", kind: "offline", unchanged: false, changed: 0, reloaded: false, degraded: null, source: null, retryAtMs: null, retryAt: null });
        });
      });
    }
    /* ---------- 筛选动作：全部本地做（不发请求）；标签为纯客户端过滤 ----------
       切分类／切排序沿用旧页语义「会把模式切回列表」（旧版经取数间接达成；索引模型下
       显式退出搜索并按快照恢复原列表，再施加新筛选）。 */
    function zcFiltersSetCategory(name) {
      if (ZC_FILTERS_CATEGORIES.indexOf(name) < 0 || name === ZC_FILTERS.category) return;
      if (ZC_FILTERS.mode !== "list") zcFiltersExitSearch();
      ZC_FILTERS.category = name;
      ZC_FILTERS.page = 1;
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetSort(name) {
      if (ZC_FILTERS_SORTS.indexOf(name) < 0 || name === ZC_FILTERS.sort) return;
      if (ZC_FILTERS.mode !== "list") zcFiltersExitSearch();
      ZC_FILTERS.sort = name;
      ZC_FILTERS.page = 1;
      if (ZC_FILTERS.mode === "list") ZC_FILTERS.items = zcFiltersSortBy(ZC_FILTERS.all, name);
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetLabel(name) {
      var next = typeof name === "string" ? name : "";
      if (ZC_FILTERS.labels.indexOf(next) < 0 && next !== "") return;
      if (next === ZC_FILTERS.label) return;
      ZC_FILTERS.label = next;
      zcFiltersRender();
      zcFiltersNotify();
    }
    function zcFiltersSetPage() {
      /* 兼容空操作：索引模型没有服务端分页（翻页控件已撤，历史调用方零改动不抛错） */
    }
    /* ---------- 渲染：控件行＋统计行；语言或状态变化整行重建，文案实时取词 ---------- */
    function zcFiltersTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_FILTERS.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（整行重建后旧节点自然失联，防数组无界增长） */
    function zcFiltersSweep() {
      ZC_FILTERS.listeners = ZC_FILTERS.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    function zcFiltersBuildLabelSelect() {
      var select = zcEl("select", {
        id: "zc-filters-label", class: "zc-filters-select", "aria-label": zcFiltersT("label.label")
      });
      select.appendChild(zcEl("option", { value: "", text: zcFiltersT("label.all") }));
      ZC_FILTERS.labels.forEach(function (name) {
        select.appendChild(zcEl("option", { value: name, text: name }));
      });
      select.value = ZC_FILTERS.label;
      zcFiltersTrack(select, "change", function () {
        zcFiltersSetLabel(select.value);
      });
      return select;
    }
    /* ---------- 分段计数：来自索引回包的 counts（写进 ZC.state.communityCounts）---------- */
    function zcFiltersCountsValid(counts) {
      if (!counts || typeof counts !== "object") return false;
      var keys = ZC_FILTERS_CATEGORIES;
      for (var i = 0; i < keys.length; i += 1) {
        var n = counts[keys[i]];
        if (typeof n !== "number" || !isFinite(n) || n < 0) return false;
      }
      return true;
    }
    function zcFiltersCountOf(name) {
      var counts = ZC_STATE.communityCounts;
      if (!counts || typeof counts !== "object") return null;
      var n = counts[name];
      return typeof n === "number" && isFinite(n) && n >= 0 ? n : null;
    }
    /* ---------- 磁性分段（role=tablist＋滑块 thumb，悬停跟随照参考 bindMagneticSegment）---------- */
    function zcFiltersBuildSeg() {
      var f = ZC_FILTERS;
      var seg = zcEl("div", { class: "zc-filters-seg", role: "tablist", "aria-label": zcFiltersT("seg.aria") });
      var thumb = zcEl("span", { class: "zc-filters-thumb", "aria-hidden": "true" });
      seg.appendChild(thumb);
      f.thumb = thumb;
      f.segEl = seg;
      ZC_FILTERS_CATEGORIES.forEach(function (name) {
        var icon = ZC_FILTERS_CAT_ICONS[name] || ["layers", "≡"];
        var active = f.category === name;
        var btn = zcEl("button", {
          id: "zc-filters-cat-" + name, class: "zc-filters-tab" + (active ? " is-active" : ""), type: "button", role: "tab",
          "aria-selected": active ? "true" : "false",
          "aria-pressed": active ? "true" : "false",
          "data-cat": name
        });
        btn.appendChild(zcIcon(icon[0], "zc-filters-ico", icon[1]));
        btn.appendChild(zcEl("span", { class: "zc-filters-tab-label", text: zcFiltersT("category." + name) }));
        var n = zcFiltersCountOf(name);
        if (n !== null) btn.appendChild(zcEl("span", { class: "zc-filters-count", text: String(n) }));
        zcFiltersTrack(btn, "click", function () {
          /* 二次点击已选 tab 切回「全部」（参考同款行为） */
          zcFiltersSetCategory(f.category === name ? "all" : name);
        });
        seg.appendChild(btn);
      });
      /* 磁性悬停跟随：容器 pointerover／pointerleave（监听登记进 listeners，随卸载与整行
         重建的 sweep 释放）；悬停钮时 thumb 移到该钮并标 is-magnetic，离开回落激活项。 */
      zcFiltersTrack(seg, "pointerover", zcFiltersSegOver);
      zcFiltersTrack(seg, "pointerleave", function () { zcFiltersSyncThumb(); });
      return seg;
    }
    function zcFiltersSegOver(ev) {
      var f = ZC_FILTERS;
      var target = ev && ev.target;
      var btn = target && typeof target.closest === "function" ? target.closest(".zc-filters-tab") : null;
      if (!btn || !f.segEl || !f.segEl.contains(btn)) return;
      zcFiltersThumbTo(btn, true);
    }
    /* thumb 平移：target 缺省取激活钮；magnetic＝悬停跟随（描边提亮）。
       读 offsetLeft/offsetWidth（测试桩无布局值时保持隐藏，只走 is-magnetic 类切换）。 */
    function zcFiltersThumbTo(target, magnetic) {
      var f = ZC_FILTERS;
      if (!f.thumb || !f.segEl) return;
      var btn = target || f.segEl.querySelector('.zc-filters-tab[aria-selected="true"]');
      if (f.thumb.classList && typeof f.thumb.classList.toggle === "function") {
        f.thumb.classList.toggle("is-magnetic", magnetic === true);
      }
      var left = btn && typeof btn.offsetLeft === "number" ? btn.offsetLeft : NaN;
      var width = btn && typeof btn.offsetWidth === "number" ? btn.offsetWidth : NaN;
      if (!isFinite(left) || !isFinite(width) || width <= 0) {
        f.thumb.style.opacity = "0";
        return;
      }
      f.thumb.style.opacity = "1";
      f.thumb.style.width = width + "px";
      f.thumb.style.transform = "translateX(" + left + "px)";
    }
    function zcFiltersSyncThumb() {
      zcFiltersThumbTo(null, false);
    }
    /* ---------- 「暂停双轨」（与控制条同一暂停状态，58 模块的 setPaused 持久化） ---------- */
    function zcFiltersPausedNow() {
      return !!(ZC.ticker && typeof ZC.ticker.stats === "function" && ZC.ticker.stats().paused === true);
    }
    function zcFiltersSyncPause() {
      var btn = ZC_FILTERS.pauseBtn;
      if (!btn) return;
      var paused = zcFiltersPausedNow();
      btn.setAttribute("aria-pressed", paused ? "true" : "false");
      var text = paused ? zcFiltersT("resume") : zcFiltersT("pause");
      var label = btn.querySelector(".zc-filters-pause-text");
      if (label) label.textContent = text;
      /* 图标随态互换（照参考 pauseIconWrap：暂停后出播放形）；insertBefore＋removeChild 换节点
         不重建按钮（等价 replaceChild，测试桩的 SNode 无 replaceChild 方法） */
      var ico = btn.querySelector(".zc-filters-ico");
      if (ico && ico.parentNode) {
        ico.parentNode.insertBefore(zcIcon(paused ? "play" : "pause", "zc-filters-ico", paused ? "▶" : "‖"), ico);
        ico.parentNode.removeChild(ico);
      }
      btn.setAttribute("aria-label", text);
      btn.setAttribute("title", text);
    }
    function zcFiltersTogglePause() {
      if (!ZC.tickerControls || typeof ZC.tickerControls.setPaused !== "function") {
        if (ZC.ticker && typeof ZC.ticker.setPaused === "function") ZC.ticker.setPaused(!zcFiltersPausedNow());
        zcFiltersSyncPause();
        return;
      }
      ZC.tickerControls.setPaused(!zcFiltersPausedNow());
      zcFiltersSyncPause();
    }
    /* ---------- 「筛选」浮层（挂 #zc-dialog；与设置浮层／确认浮层互斥收起） ---------- */
    function zcFiltersBuildPanelDyn() {
      var f = ZC_FILTERS;
      var dyn = zcEl("div", { id: "zc-filters-panel-dyn", class: "zc-filters-panel-dyn" });
      /* 排序三钮（本地排序：切换不发请求） */
      var sortRow = zcEl("div", { class: "zc-filters-panel-row", role: "group", "aria-label": zcFiltersT("sort.label") });
      sortRow.appendChild(zcEl("span", { class: "zc-filters-panel-label", text: zcFiltersT("sort.label") }));
      ZC_FILTERS_SORTS.forEach(function (name) {
        var btn = zcEl("button", {
          id: "zc-filters-sort-" + name, class: "zc-filters-btn", type: "button",
          text: zcFiltersT("sort." + name), "aria-pressed": f.sort === name ? "true" : "false"
        });
        zcFiltersTrack(btn, "click", function () { zcFiltersSetSort(name); });
        sortRow.appendChild(btn);
      });
      dyn.appendChild(sortRow);
      /* 标签下拉 */
      if (f.labels.length > 0) {
        var labelRow = zcEl("div", { class: "zc-filters-panel-row" });
        labelRow.appendChild(zcEl("span", { class: "zc-filters-panel-label", text: zcFiltersT("label.label") }));
        labelRow.appendChild(zcFiltersBuildLabelSelect());
        dyn.appendChild(labelRow);
      }
      dyn.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      /* 统计行：「共 N 条」；索引截断时加「索引不完整」小字提示（深搜索交给全仓车道） */
      var statsRow = zcEl("div", { class: "zc-filters-panel-row" });
      var stats = zcEl("p", { id: "zc-filters-stats", class: "zc-filters-stats" });
      stats.appendChild(document.createTextNode(zcFiltersT("stats.total", { count: f.all.length })));
      stats.setAttribute("title", stats.textContent);
      statsRow.appendChild(stats);
      if (f.truncated) {
        statsRow.appendChild(zcEl("span", { class: "zc-filters-flag", text: zcFiltersT("stats.truncatedIndex", { count: f.all.length }) }));
      }
      dyn.appendChild(statsRow);
      /* 标签命中说明（挂了标签才在场） */
      if (f.label) {
        var noteRow = zcEl("div", { class: "zc-filters-panel-row" });
        noteRow.appendChild(zcEl("p", {
          id: "zc-filters-note", class: "zc-filters-note",
          text: zcFiltersT("label.hits", { label: f.label, hits: zcFiltersVisible().length, count: f.all.length })
        }));
        dyn.appendChild(noteRow);
      }
      return dyn;
    }
    function zcFiltersRenderPanelDyn() {
      var f = ZC_FILTERS;
      if (!f.panel || !f.panel.isConnected) return;
      var next = zcFiltersBuildPanelDyn();
      /* 动态区是面板末位节点：换内容＝摘旧追加新（面板头与本地条不动，打字不因重绘打断） */
      if (f.panelDyn && f.panelDyn.parentNode === f.panel) f.panel.removeChild(f.panelDyn);
      f.panel.appendChild(next);
      f.panelDyn = next;
    }
    function zcFiltersOpenPanel() {
      var f = ZC_FILTERS;
      var host = document.getElementById("zc-dialog");
      if (!host || !f.toggleBtn) return;
      if (ZC_CHROME.open && typeof zcChromeCloseSettings === "function") zcChromeCloseSettings(false);   /* 浮层互斥 */
      if (ZC_QUICK.dialogState && typeof zcQtCloseDialogHost === "function") zcQtCloseDialogHost();
      zcClear(host);
      var panel = zcEl("div", { id: "zc-filters-panel", class: "zc-filters-panel", role: "dialog", "aria-label": zcFiltersT("panel.label"), tabindex: "-1" });
      var head = zcEl("div", { class: "zc-filters-panel-head" });
      head.appendChild(zcEl("span", { class: "zc-filters-panel-title" }, [
        zcIcon("sliders", "zc-filters-ico", "≡"),
        document.createTextNode(zcFiltersT("panel.label"))
      ]));
      var close = zcEl("button", { id: "zc-filters-panel-close", class: "zc-btn zc-btn-ghost zc-btn-icon", type: "button", "aria-label": zcFiltersT("panel.close") });
      close.appendChild(zcIcon("close", "zc-filters-ico", "×"));
      close.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcFiltersT("panel.close") }));
      zcFiltersTrack(close, "click", function () { zcFiltersClosePanel(true); });
      head.appendChild(close);
      panel.appendChild(head);
      panel.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      zcLocalMount(panel);   /* 本地过滤条收进浮层（T069 的 id 与闸门逻辑不变） */
      panel.appendChild(zcEl("div", { class: "zc-filters-sep" }));
      f.panel = panel;
      f.panelOpen = true;
      f.panelDyn = zcFiltersBuildPanelDyn();
      panel.appendChild(f.panelDyn);
      host.appendChild(panel);
      host.hidden = false;
      if (f.toggleBtn) f.toggleBtn.setAttribute("aria-expanded", "true");
      panel.focus();
      zcFiltersSweep();
      zcLocalSync();
    }
    function zcFiltersClosePanel(refocus) {
      var f = ZC_FILTERS;
      if (!f.panelOpen) return;
      f.panelOpen = false;
      var host = document.getElementById("zc-dialog");
      /* 残态自愈：面板已被他方清掉（设置浮层打开只清宿主）时只清自己的状态，不动宿主 */
      if (host && f.panel && f.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      f.panel = null;
      f.panelDyn = null;
      if (f.toggleBtn) f.toggleBtn.setAttribute("aria-expanded", "false");
      if (refocus && f.toggleBtn) f.toggleBtn.focus();
    }
    function zcFiltersTogglePanel() {
      if (ZC_FILTERS.panelOpen) zcFiltersClosePanel(true);
      else zcFiltersOpenPanel();
    }
    function zcFiltersDocClick(ev) {
      var f = ZC_FILTERS;
      if (!f.panelOpen) return;
      var target = ev && ev.target;
      if (!target) return;
      /* 点击目标已脱离文档（本帧内被动态区重建摘除，冒泡途中 target 失联）：按内部点击处理，
         不当外点收浮层（外部真实点击的 target 恒在场） */
      if (!target.isConnected) return;
      if (f.panel && f.panel.contains(target)) return;
      if (f.toggleBtn && f.toggleBtn.contains(target)) return;
      zcFiltersClosePanel(true);
    }
    function zcFiltersPanelKeydown(ev) {
      if (ZC_FILTERS.panelOpen && ev && ev.key === "Escape") zcFiltersClosePanel(true);
    }
    /* ---------- 渲染：主条＝磁性五段＋右侧工具簇；浮层打开时刷新其动态区 ---------- */
    function zcFiltersBuildTools() {
      var f = ZC_FILTERS;
      var tools = zcEl("div", { class: "zc-filters-tools" });
      var toggle = zcEl("button", {
        id: "zc-filters-toggle", class: "zc-btn zc-btn-ghost zc-btn-icon zc-filters-toggle", type: "button",
        "aria-label": zcFiltersT("toggle"), "aria-haspopup": "dialog", "aria-expanded": "false",
        title: zcFiltersT("toggle.title")
      });
      toggle.appendChild(zcIcon("sliders", "zc-filters-ico", "≡"));
      toggle.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcFiltersT("toggle") }));
      zcFiltersTrack(toggle, "click", zcFiltersTogglePanel);
      f.toggleBtn = toggle;
      tools.appendChild(toggle);
      var pause = zcEl("button", {
        id: "zc-filters-pause", class: "zc-btn zc-btn-ghost zc-filters-pause", type: "button", "aria-pressed": "false"
      });
      pause.appendChild(zcIcon("pause", "zc-filters-ico", "‖"));
      pause.appendChild(zcEl("span", { class: "zc-filters-pause-text", text: zcFiltersT("pause") }));
      zcFiltersTrack(pause, "click", zcFiltersTogglePause);
      f.pauseBtn = pause;
      tools.appendChild(pause);
      return tools;
    }
    function zcFiltersRender() {
      var f = ZC_FILTERS;
      if (!f.bar) return;
      zcClear(f.bar);
      var scroll = zcEl("div", { class: "zc-filters-scroll" });
      scroll.appendChild(zcFiltersBuildSeg());
      f.bar.appendChild(scroll);
      f.bar.appendChild(zcFiltersBuildTools());
      zcFiltersSyncThumb();
      zcFiltersSyncPause();
      if (f.panelOpen && f.panel && f.panel.isConnected) zcFiltersRenderPanelDyn();
      zcFiltersSweep();
      zcLocalSync();   /* T069：本地条计数与文案随状态刷新（不重建输入） */
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcFiltersMountStyle() {
      if (ZC_FILTERS.styleEl || !ZC_FILTERS_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-filters-style";
      el.textContent = ZC_FILTERS_CSS;
      document.head.appendChild(el);
      ZC_FILTERS.styleEl = el;
    }
    function zcFiltersMount() {
      var host = document.getElementById("zc-filters");
      if (!host) return;
      zcFiltersMountStyle();
      /* 只替换自己的条，不清理宿主槽位——搜索条（49-search）同挂 #zc-filters 的右簇 */
      if (ZC_FILTERS.bar && ZC_FILTERS.bar.parentNode) ZC_FILTERS.bar.parentNode.removeChild(ZC_FILTERS.bar);
      ZC_FILTERS.bar = zcEl("div", { id: "zc-filters-bar", class: "zc-filters", role: "group", "aria-label": zcFiltersT("bar.label") });
      host.appendChild(ZC_FILTERS.bar);
      /* 重挂＝新会话：浮层不自动重开 */
      ZC_FILTERS.panelOpen = false;
      ZC_FILTERS.panel = null;
      ZC_FILTERS.panelDyn = null;
      ZC_FILTERS.unsub = zcOnState(zcFiltersRender);
      if (ZC.ticker && typeof ZC.ticker.onPause === "function") {
        ZC_FILTERS.unsubPause = ZC.ticker.onPause(zcFiltersSyncPause);
      }
      zcFiltersTrack(document, "click", zcFiltersDocClick);
      var dlg = document.getElementById("zc-dialog");
      if (dlg) zcFiltersTrack(dlg, "keydown", zcFiltersPanelKeydown);
      zcFiltersRender();
    }
    function zcFiltersUnmount() {
      var f = ZC_FILTERS;
      if (f.unsub) { f.unsub(); f.unsub = null; }
      if (f.unsubPause) { f.unsubPause(); f.unsubPause = null; }
      f.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      f.listeners = [];
      var host = document.getElementById("zc-dialog");
      if (host && f.panel && f.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      if (f.bar && f.bar.parentNode) f.bar.parentNode.removeChild(f.bar);
      f.bar = null; f.segEl = null; f.thumb = null; f.toggleBtn = null; f.pauseBtn = null;
      f.panel = null; f.panelDyn = null; f.panelOpen = false;
      if (f.styleEl && f.styleEl.parentNode) f.styleEl.parentNode.removeChild(f.styleEl);
      f.styleEl = null;
      zcLocalTeardown();   /* T069：本地条同批释放（定时器／监听／节点／样式；模型值保留到视图关闭） */
    }
    function zcFiltersInit() {
      zcStrings(ZC_FILTERS_STRINGS);
      /* 接口面（搜索 / 列表卡片消费）：只读快照＋驱动函数，不暴露内部可变引用 */
      ZC.filters = {
        state: function () {
          return { category: ZC_FILTERS.category, sort: ZC_FILTERS.sort, label: ZC_FILTERS.label, page: ZC_FILTERS.page, mode: ZC_FILTERS.mode };
        },
        mode: function () { return ZC_FILTERS.mode; },
        params: zcFiltersParams,
        classify: zcFiltersClassify,
        kindOf: zcFiltersKindOf,
        match: zcFiltersMatchItem,
        items: function () { return zcFiltersVisible(); },
        rawItems: function () { return ZC_FILTERS.items.slice(); },
        meta: function () {
          var m = ZC_FILTERS.meta;
          if (!m) return null;
          return {
            page: m.page, perPage: m.perPage, totalPages: m.totalPages, hasNext: m.hasNext,
            stoppedEarly: m.stoppedEarly, truncated: m.truncated, count: m.count,
            totalCount: m.totalCount === undefined ? null : m.totalCount
          };
        },
        labels: function () { return ZC_FILTERS.labels.slice(); },
        onChange: zcFiltersOnChange,
        setCategory: zcFiltersSetCategory,
        setSort: zcFiltersSetSort,
        setLabel: zcFiltersSetLabel,
        setPage: zcFiltersSetPage,
        reload: zcFiltersLoad,
        sync: zcFiltersSync,
        errorText: zcFiltersErrorText,
        /* 空态分流（50-shell 消费）：isFiltered＝筛选／搜索／本地层任一生效；degraded＝最近
           一次列表结算的降级负载或 null（与 ZC.state.degraded 同源）。 */
        isFiltered: zcFiltersIsFiltered,
        degraded: zcFiltersDegraded,
        /* 搜索模式（49-search 调用）：beginSearch 快照列表，applyLocal/applyRepo 整组
           替换条目与统计，exitSearch 按快照恢复；列表渲染照常读 items()/meta()。 */
        beginSearch: zcFiltersBeginSearch,
        applyLocal: zcFiltersApplyLocal,
        applyRepo: zcFiltersApplyRepo,
        exitSearch: zcFiltersExitSearch,
        searchBase: zcFiltersSearchBaseItems,
        /* 本地过滤（T069）：local() 只读快照（54-list 的滚动保持据此判定进出）；resetLocal
           程序化重置。state() 保持筛选模型口径不变，本地层不混入。 */
        local: function () {
          return { author: ZC_LOCAL.author, keyword: ZC_LOCAL.keyword, hideBots: ZC_LOCAL.hideBots === true, active: zcLocalActive() };
        },
        resetLocal: zcLocalReset
      };
    }
    ZC.register("filters", { init: zcFiltersInit, mount: zcFiltersMount, unmount: zcFiltersUnmount });
