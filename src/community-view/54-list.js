    /* ---------- 话题列表（T042；消费 T040/T041 的筛选模型）----------
       数据面：只读 ZC.filters.items()/meta()/state()——列表／本地搜索／全仓搜索三种模式的
       条目都经它给出（列表模式＝全仓索引经本地排序与筛选后的条目）；phase 四态仍由骨架
       （50-shell）画，本模块只在 phase==="ready" 时把面板头与卡片挂进 #zc-list（骨架先清槽，
       本模块订阅在骨架之后，时序恒后置）。
       布局对齐参考整页（SPEC2 §4.5）：面板头（标题＋计数徽标＋收起钮）与快捷建话题行宿主
       同在吸顶组 .zc-list-sticky 里（#zc-list 的第二子元素，首子元素是读屏提示），组整体 sticky
       顶在列表滚动区上——单独给行加 sticky 会随宿主一起滚走（2026-12-29 真机量测）；快捷建话题行的宿主 #zc-quick-topic（本模块建，
       60 分片往里渲染建话题行；弹幕输入行不在左列，仍留通栏槽 #zc-quick）挂在面板头之后、
       卡片之前，与面板头同为 sticky，列表滚动时保持可见（参考 CL L13083–13137 同款）。折叠＝#zc-app 置 data-zc-left="collapsed"（C21 持久化：挂载经
       community_preferences 读一次初始化；切换后去抖 300ms 经 community_settings
       按 CAS 写回——expectedRevision 与 sidebarVisible 都取共享偏好 Store（30-state 的
       ZC_PREFS，FIX-002：与导航开关同一账本，杜绝旧快照整对象回写覆盖导航字段）、
       leftCollapsed＝新值；成功与冲突 current 走同一 reducer 全字段校准，失败静默、内存折叠态照常生效；≤880 单列时折叠规则由壳层样式决定是否
       生效；展开钮在详情 OP 卡，由 59 分片渲染、本属性摘除）。
       卡片（参考 .ag-cl-thread-card 同款结构）：首行＝类型图标（tone 着色）＋#n（等宽）＋
       状态徽标（tone 底）＋置顶徽标（仅绑定帖）＋收藏角标＋右侧相对时间；标题两行截断；
       元信息行＝头像 18＋作者（≤110px 省略）＋≤3 个标签芯片（颜色经内联 --zc-label-color
       变量取运行期 labelColors，CSS 端 color-mix 上底与描边）＋评论数胶囊。卡片保留
       #zc-card-<n> id、aria-current 与 aria-pressed 双标记；点击＝选中（zc-card 类名保留
       作窗口化/测试钩子）。
       置顶：绑定帖号取 ZC.quick.state().issue（58 分片维护的 community_quick_issue 绑定，
       typeof 守卫；拿不到＝无置顶）；渲染前对条目副本做稳定排序（置顶优先，其余保持原
       相对顺序），绝不改写 filters 数据；仅列表模式生效（搜索结果不置顶）。
       面板头计数：列表模式按 ZC.state.communityCounts（全仓索引回包的 counts，
       {all,issues,prs,open,closed}，48-filters 结算时写入）取当前分类值，缓存缺席退回已加载数；
       搜索／本地模式一律用当前结果数（参考：徽标恒等于筛选＋搜索后的已加载数，搜索时实时
       变为匹配数）。
       全部经 zcEl 的 textContent 写入（社区内容不可信，绝不拼 HTML）；卡片不做外链，点击＝选中，
       再点已选卡＝取消选中回未选中引导卡（参考同款二次点击收起）；本会话新发／新回帖经
       ZC.list.markFresh(number) 登记为 fresh，卡片加 is-fresh 翡翠描边（会话内集合，unmount 清空）。
       窗口化：首屏最多挂 WINDOW(80) 张卡，滚动到距底 NEAR(240px) 内或显式按钮／showMore() 按
       BATCH(80) 增量补挂——2000 条摘要不全量挂 DOM；「加载更多」宽按钮带已显示/总数计数
       （参考同款文案），与滚动自动追加并存。
       选中与滚动的状态机（render 时按视图键 diff 一次决策）：同键保持滚动/选中/窗口；进搜索
       快照、退出恢复；本地过滤进出快照恢复——逻辑与上一版完全一致（键 = mode|category|sort|label）。
       键盘可达：卡片是 button（Enter/Space 原生点击，另有 keydown 兜底），选中项标
       aria-current="true"；重渲染后焦点还给目标卡片。
       生命周期：监听只有 #zc-list 上的 scroll 与 focusout 两个；订阅状态与筛选模型两条通知；
       unmount 全量释放（退订、摘监听、摘自有节点、摘样式、清引用、复位折叠属性、清 fresh 集合、
       摘掉 #zc-quick-topic 宿主）；定时器只有 C21 的偏好写两处（去抖在 writeTimer 槽、请求超时
       兜底在 reqTimer 槽——FIX-012 两套生命周期，unmount 都清零）；无存储接口。 */
    var ZC_LIST = {
      rendered: 0, scroll: 0, lastKey: null, lastMode: "list",
      savedScroll: 0, savedSelected: null, savedRendered: 0,
      localSavedScroll: 0, localSavedRendered: 0, localWas: false,   /* T069：本地过滤进出时的视图快照 */
      lastFocused: null,
      pendingFocus: null, cardEls: [],
      fresh: [],               /* C18：本会话 fresh 帖号集合（建题／回帖落地时登记，unmount 清空） */
      pendingReveal: null,     /* P2-9：深链／外部定位的滚入视口目标（下一次 ready 渲染消费） */
      quickTopicEl: null,      /* C22：快捷建话题行宿主 #zc-quick-topic 的强引（骨架清槽会把它摘出文档，重插靠它） */
      prefsEpoch: 0, writeTimer: null,
      /* FIX-012：reqTimer 是请求超时兜底 timer 槽（与 writeTimer 去抖槽分离，互不误清）；
       * prefsIntentValue 记最近一次用户调度的折叠意图值（超时重发承它，不复活旧写载荷）。 */
      reqTimer: null, prefsIntentValue: undefined,
      container: null, unsub: null, unsubFilters: null, unsubFav: null, unsubPrefs: null, listeners: [], styleEl: null
    };
    var ZC_LIST_WINDOW = 80;      /* 首屏窗口：最多 80 张卡（参考 LEFT_LIST_PAGE_SIZE 同量级） */
    var ZC_LIST_BATCH = 80;       /* 滚动增量：每次补挂 80 张 */
    var ZC_LIST_NEAR = 240;       /* 距底部 240px 内即补挂 */
    var ZC_LIST_PREFS_DEBOUNCE_MS = 300;   /* C21：折叠切换后偏好写回的去抖窗 */
    var ZC_LIST_LABEL_MAX = 3;    /* 卡片最多直显 3 个标签，超出省略（参考无 +N 计数芯片） */
    var ZC_LIST_STRINGS = {
      zh: {
        "list.ready.hint": "列表已就绪",
        "list.empty.title": "暂无匹配的话题或 PR",
        "list.empty.sub": "可清空搜索词或切回「全部」查看全仓库讨论。",
        "list.empty.all": "查看全部",
        "list.author.deleted": "已删除用户",
        "list.pane.title": "话题频道与 PR 广场",
        "list.pane.short": "话题广场",
        "list.pane.count": "{count} 条",
        "list.pane.collapse": "收起话题列表",
        "list.pinned": "置顶",
        "list.state.draft": "Draft",
        "list.state.open": "Open",
        "list.state.closed": "Closed",
        "list.state.merged": "Merged",
        "list.state.unknown": "未知",
        "list.time.now": "刚刚",
        "list.time.min": "{n} 分钟前",
        "list.time.hour": "{n} 小时前",
        "list.time.day": "{n} 天前",
        "list.label.more": "+{n}",
        "list.truncated": "索引不完整（仅收录前 {count} 条）",
        "list.more": "加载更多 (已显示 {shown} / {total} 条)"
      },
      en: {
        "list.ready.hint": "List is ready",
        "list.empty.title": "No matching topics or PRs",
        "list.empty.sub": "Clear the search term or switch back to \"All\" to browse the whole repository.",
        "list.empty.all": "View all",
        "list.author.deleted": "Deleted user",
        "list.pane.title": "Repo Channels (Issues & PRs)",
        "list.pane.short": "Topics",
        "list.pane.count": "{count} threads",
        "list.pane.collapse": "Collapse topic list",
        "list.pinned": "Pinned",
        "list.state.draft": "Draft",
        "list.state.open": "Open",
        "list.state.closed": "Closed",
        "list.state.merged": "Merged",
        "list.state.unknown": "Unknown",
        "list.time.now": "Just now",
        "list.time.min": "{n}m ago",
        "list.time.hour": "{n}h ago",
        "list.time.day": "{n}d ago",
        "list.label.more": "+{n}",
        "list.truncated": "Index incomplete (first {count} items only)",
        "list.more": "Load more ({shown} / {total})"
      }
    };
    function zcListT(key, vars) {
      return zcT("list." + key, vars);
    }
    function zcListTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_LIST.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 更新时间：<50 秒归「刚刚」，1 小时内按分钟、1 天内按小时、更早一律按天（天数无上限，
       相对时间词条中英两套；与参考 formatRelativeTime 同档位） */
    function zcListTimeText(iso) {
      if (typeof iso !== "string" || iso === "") return "";
      var time = Date.parse(iso);
      if (Number.isNaN(time)) return "";
      var diff = Date.now() - time;
      if (diff < 0) diff = 0;
      if (diff < 50000) return zcListT("time.now");
      if (diff < 3600000) return zcListT("time.min", { n: Math.max(1, Math.floor(diff / 60000)) });
      if (diff < 86400000) return zcListT("time.hour", { n: Math.floor(diff / 3600000) });
      return zcListT("time.day", { n: Math.floor(diff / 86400000) });
    }
    /* ---------- C18 fresh 集合：本会话新发／新回帖的卡片描边（参考 isFresh 同语义）---------- */
    function zcListMarkFresh(number) {
      if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;
      if (ZC_LIST.fresh.indexOf(number) >= 0) return;
      ZC_LIST.fresh.push(number);
      if (ZC_LIST.container) zcListRender();   /* 已挂卡补类名走重画（窗口化下成本可控） */
    }
    /* ---------- 16 视框图标（参考页同款 16×16 线条形，只供本套分片使用）----------
       与 25-util 的 zcIcon（24 视框、路径自绘）并列的第二张形状表：形状照参考页逐字照录，
       x 为填充形（fill=currentColor 无描边），pr-draft 的两段虚线段单独标 dasharray。
       createElementNS 缺席或形状缺失时退回文字字形（可访问名由调用方 aria-label/title 承担，
       图标节点一律 aria-hidden）。 */
    var ZC_ICON16_PATHS = {
      layers: "M8 2.2 13.8 5.4 8 8.6 2.2 5.4 8 2.2z|M2.2 8.4 8 11.6l5.8-3.2|M2.2 11.2 8 14.4l5.8-3.2",
      pin: "M6 2.6h4l-.6 3.8 2 2v1.2H4.6V8.4l2-2L6 2.6z|M8 9.6v4.1",
      expand: "M6.2 2.6H2.6v3.6|M9.8 2.6h3.6v3.6|M13.4 9.8v3.6H9.8|M2.6 9.8v3.6h3.6",
      comment: "M2.6 3.8A1.6 1.6 0 0 1 4.2 2.2h7.6a1.6 1.6 0 0 1 1.6 1.6v5.4a1.6 1.6 0 0 1-1.6 1.6H6.8l-2.7 2.2v-2.2h-.1a1.4 1.4 0 0 1-1.4-1.4V3.8z",
      "issue-open": "M8 2.1a5.9 5.9 0 1 0 0 11.8 5.9 5.9 0 0 0 0-11.8z|M8 7.5a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1z",
      "issue-closed": "M8 2.1a5.9 5.9 0 1 0 0 11.8 5.9 5.9 0 0 0 0-11.8z|M5.4 8.2 7.3 10.1 10.8 6.3",
      "pr-open": "M4.4 5.2v5.6|M9.2 4.2h1a1.3 1.3 0 0 1 1.3 1.3v5.3|M10.4 2.8 9 4.2l1.4 1.4|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "pr-draft": "M4.4 5.2v5.6|M11.5 6.4v1.1|M11.5 9.1v1.7|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "pr-merged": "M4.4 5.2v5.6|M4.4 5.2c0 2.7 2.1 4.2 5.7 4.2|M4.4 2.5a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M4.4 10.8a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z|M11.5 8.1a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7z",
      "sidebar-collapse": "M2.3 3.2A1.2 1.2 0 0 1 3.5 2h9a1.2 1.2 0 0 1 1.2 1.2v9.6a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2V3.2z|M6.2 2v12|M11.1 8H8.2|M9.7 6.3 8 8l1.7 1.7",
      "sidebar-expand": "M2.3 3.2A1.2 1.2 0 0 1 3.5 2h9a1.2 1.2 0 0 1 1.2 1.2v9.6a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2V3.2z|M6.2 2v12|M8.2 8h2.9|M9.6 6.3 11.3 8l-1.7 1.7",
      "thumb-up": "M5.5 7.2V13H3.1a.9.9 0 0 1-.9-.9V8.1a.9.9 0 0 1 .9-.9h2.4z|M5.5 7.2 7.8 2.9a1.2 1.2 0 0 1 2.2.7l-.4 2.8h2.8a1.3 1.3 0 0 1 1.3 1.6l-.8 3.9a1.4 1.4 0 0 1-1.4 1.1H5.5",
      heart: "M8 13.4 3.2 8.7a3.2 3.2 0 0 1 4.6-4.5L8 4.4l.2-.2a3.2 3.2 0 0 1 4.6 4.5L8 13.4z",
      spark: "M8 1.8 9.5 6.5 14.2 8 9.5 9.5 8 14.2 6.5 9.5 1.8 8 6.5 6.5 8 1.8z",
      rocket: "M9.8 2.2c2.2-.2 3.6.2 3.9.5.3.3.7 1.7.5 3.9-.3 2.1-1.8 4.2-3.9 5.5l-2.6-2.6c1.3-2.1 3.4-3.6 5.5-3.9|M7.7 9.5 4.4 6.2c1.2-1.9 3.3-3.5 5.4-4|M5.8 10.6 3 13l.8-2.9|M4.7 6.8 2.6 7.4l1.5 1.5|M9.2 11.3l-.6 2.1-1.5-1.5",
      eye: "M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8z|M8 6.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8z",
      "smile-plus": "M8 2.2a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.6z|M5.8 9.2c.6.9 1.4 1.3 2.2 1.3s1.6-.4 2.2-1.3|M6.1 6.6h.01|M9.9 6.6h.01",
      "arrow-to-bottom": "M8 2.5v8.2|M4.6 7.5 8 10.9l3.4-3.4|M3.5 13.2h9",
      refresh: "M13.5 8a5.5 5.5 0 1 1-1.3-3.6|M13.5 2.5v2.7h-2.7",
      external: "M9.4 2.5h4.1v4.1|M13.4 2.6 7.8 8.2|M11.5 8.6v3.4a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V6a1.5 1.5 0 0 1 1.5-1.5h3.4",
      x: "M12.6 1.5h2.2l-4.8 5.5 5.6 7.5h-4.4L7.7 10l-3.9 4.5H1.6l5.1-5.9L1.3 1.5h4.5l3.1 4.1 3.7-4.1zm-.8 11.7h1.2L5.1 2.7H3.8l8 10.5z"
    };
    function zcIcon16(name, cls, glyph) {
      var classText = "zc-ico" + (cls ? " " + cls : "");
      var has = Object.prototype.hasOwnProperty.call(ZC_ICON16_PATHS, name);
      var d = has ? ZC_ICON16_PATHS[name] : "";
      if (!d || typeof document === "undefined" || typeof document.createElementNS !== "function") {
        return zcEl("span", { class: classText + " zc-icon-glyph", "aria-hidden": "true", text: glyph === undefined || glyph === null ? "" : String(glyph) });
      }
      var svg = document.createElementNS(ZC_SVG_NS, "svg");
      svg.setAttribute("class", classText);
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "1em");
      svg.setAttribute("height", "1em");
      if (name === "x") {
        svg.setAttribute("fill", "currentColor");
      } else {
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.45");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
      }
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      var shapes = d.split("|");
      for (var i = 0; i < shapes.length; i += 1) {
        var p = document.createElementNS(ZC_SVG_NS, "path");
        p.setAttribute("d", shapes[i]);
        if (name === "pr-draft" && (shapes[i].indexOf("M11.5 6.4") === 0 || shapes[i].indexOf("M11.5 9.1") === 0)) {
          p.setAttribute("stroke-dasharray", "1.8 1.6");
        }
        svg.appendChild(p);
      }
      return svg;
    }
    /* ---------- 面板头：标题＋计数徽标＋收起左列（折叠属性跨工作流契约在 #zc-app 上）---------- */
    function zcListPaneCount(items) {
      /* 搜索／本地模式：徽标＝当前结果数（参考口径：筛选＋搜索后的已加载数实时变化） */
      if (ZC.filters.mode() !== "list") return items.length;
      var counts = ZC.state && typeof ZC.state === "object" ? ZC.state.communityCounts : null;
      if (counts && typeof counts === "object") {
        var category = ZC.filters.state().category;
        var key = category === "issue" ? "issues" : category === "pull" ? "prs" : category === "merged" ? "closed" : category;
        if (typeof counts[key] === "number" && counts[key] >= 0) return counts[key];
      }
      return items.length;
    }
    function zcListPinnedNumber() {
      if (ZC.quick && typeof ZC.quick.state === "function") {
        try {
          var s = ZC.quick.state();
          if (s && typeof s.issue === "number" && s.issue > 0) return s.issue;
        } catch (e) { /* 绑定状态缺席：无置顶 */ }
      }
      return null;
    }
    function zcListApplyCollapsed(collapsed) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (collapsed) app.setAttribute("data-zc-left", "collapsed");
      else if (app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
    }
    /* ---------- C21 折叠持久化：community_preferences 读一次＋community_settings CAS 写回 ----------
       读：挂载时一次，回包进共享偏好 Store（30-state 的 zcPrefsApply，FIX-002：与导航开关
       同一账本），本模块经 Store 订阅按 leftCollapsed 刷新折叠属性；形状不符／读失败静默
       保持展开缺省。写：切换后去抖 300ms，直调 callTool（照 53-nav-toggle 的 zcNavWrite
       写法：zcApiUnwrap 解包保留 error／current、ZC_API_TIMEOUT_MS 超时兜底、代次守卫丢
       迟到回包）。FIX-004 起载荷走契约 §5.2 的 patch 形态 {expectedRevision, confirmed,
       patch:{leftCollapsed}}——只写自己的字段，收起状态独立持久化，不再搭 sidebarVisible
       的整对象回写；没读过投影（revision 未知）不猜 CAS 基准，只保持内存态。去抖调度即
       声明在途意图（30-state 的 ZC_PREFS_INTENT，风险③：他方回包不回正在途乐观折叠），
       写发出时换代次；冲突 current 全字段校准后按最新快照重放仍有效的折叠意图恰一次
       （同字段新意图优先——代次被接管就丢弃旧意图；校准后已是目标值即同步；重放再冲突
       不再重放），其它失败静默——内存折叠态照常，不重试。
       FIX-012 超时幂等：每笔写带独立 settled 标志＋意图代次，本笔一旦结算（回包／失败／
       超时三出口唯一）迟到的旧响应整包丢弃——不按旧代次写态、不再清账。超时是「结果未
       知」：先出清自己的意图，再重读权威快照（community_preferences 进共享 Store 校准），
       重读确认「用户最新意图未落位」才重发（载荷承 ZC_LIST.prefsIntentValue 的最新意图值
       而非旧写载荷，replayed 闸至多一次）；读不动就不写——禁止未经确认反复写。超时兜底
       timer 挂 reqTimer 槽（与 writeTimer 去抖槽两套生命周期，互不误清），结算路径经
       .finally 清理并 unref。 */
    function zcListOnPrefs() {
      zcListApplyCollapsed(ZC_PREFS.leftCollapsed === true);   /* Store 订阅者：只刷折叠属性，不重画列表 */
    }
    function zcListPrefsLoad() {
      var epoch = ZC_LIST.prefsEpoch;
      var pending;
      try { pending = ZC.api.preferences(); } catch (e) { return; }   /* 桥缺席：保持缺省，不阻塞界面 */
      pending.then(function (res) {
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：迟到读回包丢弃 */
        var shape = zcPrefsShape(res && res.ok ? res.data : null);
        if (shape) zcPrefsApply(shape);   /* 折叠属性经订阅刷新；重挂同值时挂载处已先回放过 */
      }, function () { /* 读失败静默：内存态照常 */ });
    }
    function zcListPrefsWrite(collapsed, replayed) {
      var snap = zcPrefsSnapshot();
      if (snap.revision === null) return;   /* 没读过投影：不猜 CAS 基准（patch 形态无需他字段） */
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") return;
      var epoch = ZC_LIST.prefsEpoch;
      var gen = zcPrefsIntentSet("leftCollapsed", collapsed === true);   /* FIX-004：声明在途意图（apply 闸＋重放归属判定） */
      var timer = null;      /* FIX-012：本笔请求的超时兜底，登记 reqTimer 槽（去抖 timer 在 writeTimer 槽，互不误清） */
      var settled = false;   /* FIX-012：本笔独立 settled——结算唯一出口，超时后迟到的旧响应整包丢弃 */
      var release = function () {
        if (ZC_LIST.reqTimer === timer) ZC_LIST.reqTimer = null;
        if (timer !== null) { clearTimeout(timer); timer = null; }
      };
      /* FIX-012 超时＝结果未知：静默清账（意图出清）后先重读权威快照校准 Store；重读确认
         「用户最新意图未落位」才重发（承最新意图值，至多一次）。读不动就不写——禁止未经
         确认反复写。 */
      var onTimeout = function () {
        if (settled) return;
        settled = true;
        release();
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：迟到超时整体丢弃 */
        zcPrefsIntentClear("leftCollapsed", gen);   /* 结果未知：先出清自己的意图，权威读才校准得动折叠 */
        var reading;
        try { reading = ZC.api.preferences(); } catch (e) { return; }   /* 桥缺席等：结果仍未知，保持现状不写 */
        reading.then(function (res) {
          if (epoch !== ZC_LIST.prefsEpoch) return;
          var shape = zcPrefsShape(res && res.ok ? res.data : null);
          if (!shape) return;   /* 读失败：结果仍未知，不写 */
          zcPrefsApply(shape);   /* 权威校准共享 Store（折叠属性经订阅刷新） */
          var latest = ZC_LIST.prefsIntentValue;   /* 重发承用户最新意图，不复活旧写载荷（旧值可能与最新意图相悖） */
          var after = zcPrefsSnapshot();
          if (!replayed && typeof latest === "boolean" && zcPrefsIntentOf("leftCollapsed") === null &&
              after.leftCollapsed !== latest) {
            zcListPrefsWrite(latest, true);
          }
        }, function () { /* 重读失败静默：结果仍未知，不写 */ });
      };
      timer = setTimeout(onTimeout, ZC_API_TIMEOUT_MS);
      ZC_LIST.reqTimer = timer;
      if (timer && typeof timer.unref === "function") timer.unref();
      var pending;
      try {
        pending = Promise.resolve(bridge.callTool("community_settings", {
          expectedRevision: snap.revision,
          confirmed: true,
          patch: { leftCollapsed: collapsed === true }
        }));
      } catch (e) { release(); zcPrefsIntentClear("leftCollapsed", gen); return; }
      pending.then(function (res) {
        if (epoch !== ZC_LIST.prefsEpoch) return;   /* 卸载／重挂：unmount 已清意图，迟到写回包整体丢弃 */
        if (settled) return;   /* FIX-012：超时已结算（结果未知），迟到的旧响应不写态不清账 */
        settled = true;
        zcPrefsIntentClear("leftCollapsed", gen);   /* 本笔结算：先清意图，自己的回包（含冲突 current）才校准折叠 */
        var data = zcApiUnwrap(res);
        if (!data || typeof data !== "object" || data.ok === false) {
          var current = data && data.current ? zcPrefsShape(data.current) : null;
          if (current) zcPrefsApply(current);   /* 冲突：current 全字段校准共享 Store（含折叠） */
          /* FIX-004：重放仍有效的折叠意图恰一次——本笔发出后已有更新意图（槽位被接管）→
             旧意图丢弃（新写自带新值）；校准后已是目标值 → 已同步；重放本身再冲突 →
             不再重放。其余失败静默，不重试（口径不变）。 */
          if (current && !replayed) {
            var live = zcPrefsIntentOf("leftCollapsed");
            var after = zcPrefsSnapshot();
            if (live === null && after.leftCollapsed !== (collapsed === true)) {
              zcListPrefsWrite(collapsed === true, true);
            }
          }
          return;
        }
        var shape = zcPrefsShape(data);
        if (shape) zcPrefsApply(shape);   /* 成功回包同一 reducer：revision 单调，乱序旧回包被拒 */
      }, function () {
        if (epoch !== ZC_LIST.prefsEpoch) return;
        if (settled) return;
        settled = true;
        zcPrefsIntentClear("leftCollapsed", gen);   /* 网络层失败：静默，意图出清（内存折叠态照常） */
      }).finally(release).catch(function () { /* 结算路径自吞异常，release 后不产生未处理拒绝 */ });
    }
    function zcListSchedulePrefsWrite(collapsed) {
      zcPrefsIntentSet("leftCollapsed", collapsed === true);   /* FIX-004：调度即声明在途意图（去抖窗内他方回包不回正乐观折叠） */
      ZC_LIST.prefsIntentValue = collapsed === true;   /* FIX-012：记最新用户意图（超时重发承它） */
      /* 只清去抖 timer（writeTimer 槽）——在途写的请求超时兜底在 reqTimer 槽，各归各的生命
       * 周期（FIX-012：旧实现同槽复用，去抖新调度会误杀在途写的超时兜底） */
      if (ZC_LIST.writeTimer !== null) { clearTimeout(ZC_LIST.writeTimer); ZC_LIST.writeTimer = null; }
      ZC_LIST.writeTimer = setTimeout(function () {
        ZC_LIST.writeTimer = null;
        zcListPrefsWrite(collapsed === true);
      }, ZC_LIST_PREFS_DEBOUNCE_MS);
    }
    function zcListToggleCollapsed() {
      var app = document.getElementById("zc-app");
      if (!app) return;
      var collapsed = app.getAttribute("data-zc-left") !== "collapsed";
      zcListApplyCollapsed(collapsed);
      zcPrefsPatch({ leftCollapsed: collapsed });   /* 乐观进 Store（不动 revision，回包再校准） */
      zcListSchedulePrefsWrite(collapsed);
    }
    /* C22：快捷建话题行的宿主 #zc-quick-topic（参考 quickTopicForm 挂在左列 hubLeft、面板头之下：
       CL L13083–13137）。本模块只建与安放宿主、不改内容——60 分片往里渲染建话题行（它优先找
       #zc-quick-topic，缺席回退 #zc-quick）；弹幕输入行仍留在通栏槽 #zc-quick（参考的 b-send-bar）。
       安放点＝面板头之后、卡片之前（调用点在 ready 渲染里，此时容器刚清槽、面板头刚挂，appendChild
       即落在头与卡片之间）。宿主元素只建一次并强引：骨架在 loading／empty／error 态清槽会把它摘出
       文档，回到 ready 时同一个元素重新挂回——60 渲染在建话题行里的节点与监听随之保留，不必重渲染。
       unmount 摘掉宿主（骨架的顶层挂载点结构不变）。 */
    function zcListPlaceQuickTopic(group) {
      var host = group || ZC_LIST.container;
      if (!host) return;
      var el = ZC_LIST.quickTopicEl;
      if (!el) {
        if (typeof document === "undefined") return;
        var existing = document.getElementById("zc-quick-topic");
        if (existing) {
          el = existing;   /* 文档里已有（重挂载等场景）：沿用，避免出现两个宿主 */
        } else {
          el = zcEl("div", { id: "zc-quick-topic" });
        }
        ZC_LIST.quickTopicEl = el;
      }
      if (el.parentNode === host) return;   /* 已在头与卡片之间：不重复搬 */
      host.appendChild(el);
      /* 宿主刚建、或刚被骨架清槽摘出后重新挂回：此前编辑器只能把建话题行落到回退槽 #zc-quick，
         这里通知它重渲染进宿主（60 分片暴露 ZC.composer.renderQuick；缺席则不动） */
      try {
        if (typeof ZC.composer === "object" && ZC.composer && typeof ZC.composer.renderQuick === "function") ZC.composer.renderQuick();
      } catch (e) { /* 订阅方异常不阻断列表渲染 */ }
    }
    function zcListDropQuickTopic() {
      var el = ZC_LIST.quickTopicEl;
      ZC_LIST.quickTopicEl = null;
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    /* P2-9：深链／外部定位的目标卡滚入视口（参考 revealAndFocusCreatedThread：先回顶再
       nearest 定位；scrollIntoView 桩／宿主缺席时守卫跳过，选中的高亮仍在）。实际滚动放进
       微任务：一次取数常触发状态＋筛选两连渲染，卡片会被重建两次，同步滚动的节点到下一帧
       就被换掉；微任务里按当时的容器重查目标卡，滚的恒是最终 DOM 的那张。 */
    function zcListRevealSelected() {
      var target = ZC_LIST.pendingReveal;
      if (target === null || !ZC_LIST.container) return;
      ZC_LIST.pendingReveal = null;
      Promise.resolve().then(function () {
        var host = ZC_LIST.container;
        if (!host) return;   /* 卸载后迟到：零动作 */
        var card = host.querySelector("#zc-card-" + target);
        if (card === null) return;
        host.scrollTop = 0;
        ZC_LIST.scroll = 0;   /* 记账同步归零：后续重渲染不把旧滚动位再恢复回来 */
        if (typeof card.scrollIntoView === "function") {
          try { card.scrollIntoView({ block: "nearest" }); } catch (e) { /* 定位失败不打扰 */ }
        }
      });
    }
    function zcListPaneHead(items) {
      var head = zcEl("div", { class: "zc-pane-head" });
      var title = zcEl("span", { class: "zc-pane-title" });
      title.appendChild(zcIcon16("layers", "zc-pane-ico"));
      title.appendChild(zcEl("span", { text: zcListT("pane.title") }));
      head.appendChild(title);
      var right = zcEl("div", { class: "zc-pane-head-right" });
      right.appendChild(zcEl("span", { class: "zc-badge is-blue", text: zcListT("pane.count", { count: zcListPaneCount(items) }) }));
      var collapse = zcEl("button", {
        id: "zc-pane-collapse", class: "zc-collapse-left-btn", type: "button",
        "aria-label": zcListT("pane.collapse"), title: zcListT("pane.collapse")
      });
      collapse.appendChild(zcIcon16("sidebar-collapse", "zc-pane-ico"));
      collapse.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcListT("pane.collapse") }));
      collapse.addEventListener("click", zcListToggleCollapsed);
      right.appendChild(collapse);
      head.appendChild(right);
      return head;
    }
    /* ---------- 卡片构建 ---------- */
    /* 类型图标与 tone：issue open＝emerald、issue closed／pr merged＝violet、pr closed＝rose、
       pr draft＝muted（虚线图标）、pr open＝emerald；unknown 恒 muted。 */
    function zcListToneMeta(item) {
      var kind = zcFiltersKindOf(item);
      var verdict = zcFiltersClassify(item);
      var draft = item && item.draft === true;
      var tone = "muted";
      var icon = "issue-open";
      if (kind === "pull") {
        if (draft) { icon = "pr-draft"; tone = "muted"; }
        else if (verdict === "merged") { icon = "pr-merged"; tone = "violet"; }
        else if (verdict === "closed") { icon = "pr-open"; tone = "rose"; }
        else { icon = "pr-open"; tone = "emerald"; }
      } else if (verdict === "closed") { icon = "issue-closed"; tone = "violet"; }
      else if (verdict === "open") { icon = "issue-open"; tone = "emerald"; }
      var state = verdict === null ? "unknown" : (draft ? "draft" : verdict);
      return { icon: icon, tone: tone, state: state };
    }
    function zcListHexOk(hex) {
      if (typeof hex !== "string" || hex.length !== 6) return false;
      for (var i = 0; i < 6; i += 1) {
        var c = hex.charAt(i);
        var ok = (c >= "0" && c <= "9") || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");
        if (!ok) return false;
      }
      return true;
    }
    function zcListChip(name, colors) {
      var chip = zcEl("span", { class: "zc-label-chip", text: name });
      var hex = colors && typeof colors === "object" && typeof colors[name] === "string" ? colors[name] : "";
      if (zcListHexOk(hex)) chip.setAttribute("style", "--zc-label-color:#" + hex);
      return chip;
    }
    function zcListAvatar(author, url) {
      var make = ZC.media && typeof ZC.media.avatar === "function" ? ZC.media.avatar : null;
      if (make === null) return null;
      return make(url, author, "");
    }
    function zcListSelect(number) {
      var n = typeof number === "number" && number > 0 && number % 1 === 0 ? number : null;
      if ((ZC_STATE.currentIssue || null) === n) {
        /* C19 再点已选卡＝取消选中（参考缺省开的二次点击收起）：详情回未选中引导卡；
         * 折叠态（760–959 容器）仍把布局窗格翻回详情，窄屏「返回列表」语义不变。 */
        ZC_LIST.pendingFocus = null;
        ZC_LIST.lastFocused = null;
        zcSetState({ currentIssue: null });
        if (ZC.layout && typeof ZC.layout.cardActivated === "function") ZC.layout.cardActivated();
        return;
      }
      ZC_LIST.pendingFocus = n;
      zcSetState({ currentIssue: n });
    }
    function zcListCard(item) {
      var number = item && typeof item.number === "number" ? item.number : 0;
      var meta = zcListToneMeta(item);
      var author = item && typeof item.user === "string" && item.user !== "" ? item.user : zcListT("author.deleted");
      var rawAuthor = item && typeof item.user === "string" ? item.user : "";
      var labels = item && Array.isArray(item.labels) ? item.labels.filter(function (n) { return typeof n === "string" && n !== ""; }) : [];
      var shown = labels.slice(0, ZC_LIST_LABEL_MAX);
      var colors = item && item.labelColors && typeof item.labelColors === "object" ? item.labelColors : null;
      var card = zcEl("button", {
        id: "zc-card-" + number, class: "zc-card zc-thread-card" +
          (ZC_LIST.fresh.indexOf(number) >= 0 ? " is-fresh" : ""),   /* C18：本会话新发／新回帖描边 */
        type: "button",
        "aria-current": (ZC_STATE.currentIssue || null) === number ? "true" : "false",
        "aria-pressed": (ZC_STATE.currentIssue || null) === number ? "true" : "false"
      });
      var top = zcEl("span", { class: "zc-thread-top" });
      var idRow = zcEl("span", { class: "zc-thread-id-row" });
      var icon = zcIcon16(meta.icon, "zc-tone-" + meta.tone);
      idRow.appendChild(icon);
      idRow.appendChild(zcEl("span", { class: "zc-thread-num", text: "#" + number }));
      var badge = zcEl("span", { class: "zc-badge is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", { text: zcListT("state." + meta.state) }));
      idRow.appendChild(badge);
      if (zcListPinnedNumber() === number && number > 0) {
        var pin = zcEl("span", { class: "zc-badge is-blue zc-card-pin" });
        pin.appendChild(zcIcon16("pin", "zc-badge-ico"));
        pin.appendChild(zcEl("span", { text: zcListT("pinned") }));
        idRow.appendChild(pin);
      }
      /* T065 收藏角标（纯展示不交互——点击仍是整卡选中）：本会话读取过本地收藏表且该帖在表内
       * 才画；表变更由 favorites.on 订阅触发重画。 */
      if (ZC.favorites && typeof ZC.favorites.has === "function" && ZC.favorites.has(number) === true) {
        var favMark = zcEl("span", { class: "zc-card-fav", title: zcT("list.fav") });
        favMark.appendChild(zcIcon("star", "zc-card-fav-ico", "★"));
        idRow.appendChild(favMark);
      }
      top.appendChild(idRow);
      top.appendChild(zcEl("span", { class: "zc-thread-time", text: zcListTimeText(item && item.updated_at) }));
      card.appendChild(top);
      card.appendChild(zcEl("span", { class: "zc-thread-title", text: item && typeof item.title === "string" ? item.title : "" }));
      var metaRow = zcEl("span", { class: "zc-thread-meta" });
      var metaLeft = zcEl("span", { class: "zc-thread-meta-left" });
      var avatar = zcListAvatar(rawAuthor, item && typeof item.userAvatar === "string" ? item.userAvatar : null);
      if (avatar !== null) metaLeft.appendChild(avatar);
      metaLeft.appendChild(zcEl("span", { class: "zc-thread-author", text: author }));
      shown.forEach(function (name) { metaLeft.appendChild(zcListChip(name, colors)); });
      metaRow.appendChild(metaLeft);
      var comments = zcEl("span", { class: "zc-comment-count" });
      comments.appendChild(zcIcon16("comment", "zc-badge-ico"));
      comments.appendChild(zcEl("span", { text: String(item && typeof item.comments === "number" ? item.comments : 0) }));
      metaRow.appendChild(comments);
      card.appendChild(metaRow);
      var pick = function () { zcListSelect(number); };
      card.addEventListener("click", pick);
      card.addEventListener("keydown", function (ev) {
        if (ev && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          pick();
        }
      });
      /* 卡片上的监听随卡片重建自然销毁（不进 listeners 台账，台账只记容器级监听） */
      return card;
    }
    /* ---------- 置顶排序（渲染前副本稳定排序，不改 filters 数据；仅列表模式）---------- */
    function zcListOrdered(items, mode) {
      var pinned = zcListPinnedNumber();
      if (pinned === null || mode !== "list") return items;
      var at = -1;
      for (var i = 0; i < items.length; i += 1) {
        if (items[i] && items[i].number === pinned) { at = i; break; }
      }
      if (at <= 0) return items;
      var out = items.slice();
      out.splice(at, 1);
      out.unshift(items[at]);
      return out;
    }
    /* ---------- 窗口化 ---------- */
    function zcListShowMore() {
      var items = ZC.filters.items();
      if (ZC_LIST.rendered >= items.length) return;
      var container = ZC_LIST.container;
      if (!container) return;
      var from = ZC_LIST.rendered;
      var to = Math.min(items.length, from + ZC_LIST_BATCH);
      var tail = container.querySelector("#zc-list-tail");
      var ordered = zcListOrdered(items, ZC.filters.state().mode);
      for (var i = from; i < to; i += 1) {
        var card = zcListCard(ordered[i]);
        ZC_LIST.cardEls.push({ number: ordered[i] && ordered[i].number, el: card });
        container.insertBefore(card, tail);
      }
      ZC_LIST.rendered = to;
      zcListRenderTail();
      if (ZC_LIST.pendingFocus !== null || ZC_LIST.lastFocused !== null) zcListRestoreFocus();
    }
    function zcListRestoreFocus() {
      if (!ZC_LIST.container) return;
      var target = ZC_LIST.pendingFocus !== null ? ZC_LIST.pendingFocus : ZC_LIST.lastFocused;
      ZC_LIST.pendingFocus = null;
      ZC_LIST.lastFocused = null;
      if (target === null) return;
      var card = ZC_LIST.container.querySelector("#zc-card-" + target);
      if (card !== null) card.focus();
    }
    /* 卡片因重建失焦（relatedTarget 为空＝非用户主动移动）时记下编号，重建后还焦 */
    function zcListOnFocusOut(ev) {
      if (ev && ev.relatedTarget) return;
      var node = ev && ev.target;
      if (!node || !node.classList || typeof node.classList.contains !== "function") return;
      if (!node.classList.contains("zc-card")) return;
      var id = String(node.id || "");
      if (id.indexOf("zc-card-") === 0) ZC_LIST.lastFocused = parseInt(id.slice(8), 10);
    }
    /* ---------- P2-8 本地搜索无匹配：参考同构空态卡（图标＋标题＋副文＋「查看全部」一键重置），
       重置链＝退出搜索→回全部分类→清标签→清本地过滤；接口缺席逐级守卫跳过。 ---------- */
    function zcListShowAll() {
      var steps = [
        [ZC.search, "exit"],
        [ZC.filters, "setCategory", "all"],
        [ZC.filters, "setLabel", ""],
        [ZC.filters, "resetLocal"]
      ];
      steps.forEach(function (step) {
        var host = step[0];
        if (!host || typeof host[step[1]] !== "function") return;
        try { host[step[1]](step[2]); } catch (e) { /* 单步失败不阻断后续复位 */ }
      });
    }
    function zcListEmptyCard() {
      var empty = zcEl("div", { class: "zc-list-empty", "data-state": "empty" });
      var title = zcEl("p", { class: "zc-list-empty-title" });
      title.appendChild(zcIcon("search", "zc-list-empty-ico", "⌕"));
      title.appendChild(document.createTextNode(zcListT("empty.title")));
      empty.appendChild(title);
      empty.appendChild(zcEl("p", { class: "zc-list-empty-sub", text: zcListT("empty.sub") }));
      var all = zcEl("button", {
        id: "zc-list-show-all", class: "zc-btn", type: "button", text: zcListT("empty.all")
      });
      all.addEventListener("click", zcListShowAll);
      empty.appendChild(all);
      return empty;
    }
    /* ---------- 尾部：加载更多宽按钮＋如实提示（索引截断／本地无匹配）---------- */
    function zcListRenderTail() {
      var container = ZC_LIST.container;
      if (!container) return;
      var old = container.querySelector("#zc-list-tail");
      if (old !== null) old.parentNode.removeChild(old);
      var f = ZC.filters.state();
      var meta = ZC.filters.meta();
      var items = ZC.filters.items();
      var tail = zcEl("div", { id: "zc-list-tail", class: "zc-list-tail" });
      var noteCount = 0;
      if (f.mode === "local" && items.length === 0) {
        tail.appendChild(zcListEmptyCard());
        noteCount += 1;
      }
      if (meta !== null && meta.truncated === true) {
        tail.appendChild(zcEl("span", { class: "zc-list-flag", text: zcListT("truncated", { count: meta.count }) }));
        noteCount += 1;
      }
      if (items.length > ZC_LIST.rendered) {
        var more = zcEl("button", {
          id: "zc-list-more", class: "zc-load-more-btn zc-btn", type: "button",
          text: zcListT("more", { shown: ZC_LIST.rendered, total: items.length })
        });
        more.addEventListener("click", zcListShowMore);
        tail.appendChild(more);
        if (noteCount > 0) tail.appendChild(document.createTextNode(" "));
        noteCount += 1;
      }
      if (noteCount === 0) return;   /* 无可说之事不挂尾部节点 */
      container.appendChild(tail);
    }
    /* ---------- 渲染：视图键 diff 一次决策滚动、选中与窗口（见头部状态机）---------- */
    function zcListRender() {
      var container = ZC_LIST.container;
      if (!container) return;
      if (ZC_STATE.phase !== "ready") return;   /* loading/empty/error 四态由骨架画（宿主不安放，见 zcListPlaceQuickTopic） */
      var f = ZC.filters.state();
      var key = JSON.stringify([f.mode, f.category, f.sort, f.label]);
      var prev = ZC_LIST.lastKey;
      var prevMode = ZC_LIST.lastMode;
      var restoreScroll = 0;
      var restoreSelection = ZC_STATE.currentIssue || null;
      var keepWindow = false;
      /* 本地过滤（T069）进出判定：进入时快照当前滚动与窗口，离开时按快照恢复 */
      var localNow = ZC.filters.local && typeof ZC.filters.local === "function"
        ? ZC.filters.local().active === true
        : false;
      if (localNow && !ZC_LIST.localWas) {
        ZC_LIST.localSavedScroll = ZC_LIST.scroll;
        ZC_LIST.localSavedRendered = ZC_LIST.rendered;
      }
      var localRestore = !localNow && ZC_LIST.localWas;
      ZC_LIST.localWas = localNow;
      if (prev === null) {
        /* 首帧：不恢复任何东西 */
      } else if (key === prev) {
        if (localRestore) {
          restoreScroll = ZC_LIST.localSavedScroll;   /* 重置本地过滤：按进入前快照恢复滚动 */
          ZC_LIST.rendered = Math.max(ZC_LIST_WINDOW, ZC_LIST.localSavedRendered);
          ZC_LIST.localSavedScroll = 0;
          ZC_LIST.localSavedRendered = 0;
        } else {
          restoreScroll = ZC_LIST.scroll;   /* 同键：翻页／刷新同页／局部更新保持滚动、选中与窗口 */
        }
        keepWindow = true;
      } else if (prevMode !== "list" && f.mode === "list") {
        restoreScroll = ZC_LIST.savedScroll;          /* 退出搜索：按快照恢复原列表视图（含窗口） */
        restoreSelection = ZC_LIST.savedSelected;
        ZC_LIST.rendered = Math.max(ZC_LIST_WINDOW, ZC_LIST.savedRendered);
        ZC_LIST.savedScroll = 0;
        ZC_LIST.savedSelected = null;
        ZC_LIST.savedRendered = 0;
        keepWindow = true;
      } else if (prevMode === "list" && f.mode !== "list") {
        ZC_LIST.savedScroll = ZC_LIST.scroll;         /* 进入搜索：快照原列表视图（含窗口） */
        ZC_LIST.savedSelected = ZC_STATE.currentIssue || null;
        ZC_LIST.savedRendered = ZC_LIST.rendered;
        restoreSelection = null;
      } else {
        restoreSelection = null;                       /* 筛选变化／新全仓结果：回顶部清选中并回缩窗口 */
      }
      ZC_LIST.lastKey = key;
      ZC_LIST.lastMode = f.mode;
      ZC_LIST.scroll = restoreScroll;
      var items = zcListOrdered(ZC.filters.items(), f.mode);
      if (keepWindow) {
        ZC_LIST.rendered = Math.min(items.length, Math.max(ZC_LIST_WINDOW, ZC_LIST.rendered));
      } else {
        ZC_LIST.rendered = Math.min(items.length, ZC_LIST_WINDOW);
      }
      /* 防御：选中项不在已挂区间时把窗口至少扩到覆盖它（正常路径经窗口继承已覆盖） */
      if (restoreSelection !== null) {
        for (var s = 0; s < items.length; s += 1) {
          if (items[s] && items[s].number === restoreSelection) {
            if (s >= ZC_LIST.rendered) ZC_LIST.rendered = Math.min(items.length, s + 1);
            break;
          }
        }
      }
      zcClear(container);
      container.appendChild(zcEl("p", {
        class: "zc-visually-hidden", role: "status", text: zcListT("ready.hint")
      }));
      /* 吸顶组：面板头＋快捷建话题行宿主同在一个 sticky 容器里（参考把这两样放在列表滚动区之外）——
         sticky 只能在自己的父盒内粘，单独给行加 sticky 时它会随宿主一起滚走（2026-12-29 真机量测） */
      var sticky = zcEl("div", { class: "zc-list-sticky" });
      sticky.appendChild(zcListPaneHead(ZC.filters.items()));
      container.appendChild(sticky);
      zcListPlaceQuickTopic(sticky);   /* C22：快捷建话题行宿主紧跟面板头、卡片之前（清槽后重插同一元素） */
      ZC_LIST.cardEls = [];
      for (var i = 0; i < ZC_LIST.rendered; i += 1) {
        var card = zcListCard(items[i]);
        ZC_LIST.cardEls.push({ number: items[i] && items[i].number, el: card });
        container.appendChild(card);
      }
      zcListRenderTail();
      container.scrollTop = restoreScroll;
      if ((ZC_STATE.currentIssue || null) !== restoreSelection) {
        zcSetState({ currentIssue: restoreSelection });   /* 嵌套一帧 render：同键走保持分支收敛 */
        return;
      }
      zcListRevealSelected();   /* P2-9：深链／外部定位目标卡滚入视口（消费一次） */
      if (ZC_LIST.pendingFocus !== null || ZC_LIST.lastFocused !== null) zcListRestoreFocus();
    }
    function zcListOnScroll() {
      var container = ZC_LIST.container;
      if (!container) return;
      ZC_LIST.scroll = container.scrollTop;
      if (container.scrollTop + container.clientHeight >= container.scrollHeight - ZC_LIST_NEAR) {
        zcListShowMore();
      }
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcListMountStyle() {
      if (ZC_LIST.styleEl || !ZC_LIST_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-list-style";
      el.textContent = ZC_LIST_CSS;
      document.head.appendChild(el);
      ZC_LIST.styleEl = el;
    }
    function zcListMount() {
      var host = document.getElementById("zc-list");
      if (!host) return;
      zcListMountStyle();
      ZC_LIST.container = host;
      ZC_LIST.prefsEpoch += 1;   /* C21：新挂载即新代次（旧代在途偏好回包作废） */
      ZC_LIST.unsubPrefs = zcPrefsSubscribe(zcListOnPrefs);   /* FIX-002：Store 折叠位变更即刷属性 */
      zcListOnPrefs();   /* 重挂载先用 Store 现值回放折叠（读回包随后校准） */
      zcListPrefsLoad();
      zcListTrack(host, "scroll", zcListOnScroll);
      zcListTrack(host, "focusout", zcListOnFocusOut);
      ZC_LIST.unsub = zcOnState(zcListRender);
      ZC_LIST.unsubFilters = ZC.filters.onChange(zcListRender);
      /* T065：favorites 模块的本地表变更（加载／收藏增删）时重画，收藏角标即时起落；
       * 模块缺席（分片被裁）或接口不全时静默跳过。 */
      if (ZC.favorites && typeof ZC.favorites.on === "function") {
        ZC_LIST.unsubFav = ZC.favorites.on(zcListRender);
      }
      zcListRender();
    }
    function zcListUnmount() {
      var l = ZC_LIST;
      if (l.unsub) { l.unsub(); l.unsub = null; }
      if (l.unsubFilters) { l.unsubFilters(); l.unsubFilters = null; }
      if (l.unsubFav) { l.unsubFav(); l.unsubFav = null; }   /* T065：favorites 表变更订阅随卸载摘除 */
      if (l.unsubPrefs) { l.unsubPrefs(); l.unsubPrefs = null; }   /* FIX-002：偏好 Store 订阅随卸载摘除（迟到通知不达） */
      zcPrefsIntentClear("leftCollapsed");   /* FIX-004：在途折叠写意图随卸载清槽（迟到的失败结算不再归此视图） */
      l.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      l.listeners = [];
      l.prefsEpoch += 1;   /* C21：卸载换代，迟到的偏好读／写回包全部作废 */
      if (l.writeTimer !== null) { clearTimeout(l.writeTimer); l.writeTimer = null; }
      if (l.reqTimer !== null) { clearTimeout(l.reqTimer); l.reqTimer = null; }   /* FIX-012：请求超时兜底 timer 槽随卸载清零 */
      if (l.container) zcClear(l.container);   /* 摘自有卡片与提示（容器归骨架所有，不摘容器） */
      l.container = null;
      zcListDropQuickTopic();   /* C22：摘掉快捷建话题行宿主（骨架结构语义不变） */
      if (l.styleEl && l.styleEl.parentNode) l.styleEl.parentNode.removeChild(l.styleEl);
      l.styleEl = null;
      var app = typeof document !== "undefined" ? document.getElementById("zc-app") : null;
      if (app && app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
      l.rendered = 0;
      l.scroll = 0;
      l.lastKey = null;
      l.lastMode = "list";
      l.savedScroll = 0;
      l.savedSelected = null;
      l.savedRendered = 0;
      l.localSavedScroll = 0;
      l.localSavedRendered = 0;
      l.localWas = false;
      l.lastFocused = null;
      l.pendingFocus = null;
      l.pendingReveal = null;
      l.fresh = [];   /* C18：fresh 是会话内集合，卸载即清（重挂后不残留描边） */
      l.cardEls = [];
    }
    function zcListInit() {
      zcStrings(ZC_LIST_STRINGS);
      /* 接口面（T043 详情消费）：ZC.select(number) 设选中并经状态通知（ZC_STATE.currentIssue）；
       * ZC.list 暴露窗口化参数与已渲染计数、滚动状态供诊断与测试。 */
      ZC.select = function (number) {
        if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;   /* 非法编号不改变选中 */
        if (ZC_STATE.currentIssue === number) return;
        ZC_LIST.pendingFocus = number;
        zcSetState({ currentIssue: number });
      };
      ZC.list = {
        showMore: zcListShowMore,
        renderedCount: function () { return ZC_LIST.rendered; },
        windowSize: ZC_LIST_WINDOW,
        batchSize: ZC_LIST_BATCH,
        pinnedNumber: zcListPinnedNumber,
        paneCount: function () { return zcListPaneCount(ZC.filters.items()); },
        markFresh: zcListMarkFresh,   /* C18 契约面：编辑器建题／回帖落地时登记本会话 fresh 帖号 */
        revealTo: function (number) {   /* P2-9 契约面：深链／外部定位请求目标卡滚入视口 */
          if (typeof number !== "number" || !(number > 0) || number % 1 !== 0) return;
          ZC_LIST.pendingReveal = number;
        },
        setCollapsed: function (collapsed) {   /* C21：显式设折叠并走同一持久化链（59 展开钮入口） */
          zcListApplyCollapsed(collapsed === true);
          zcPrefsPatch({ leftCollapsed: collapsed === true });   /* 乐观进 Store：写失败静默时订阅回放不按旧值折回 */
          zcListSchedulePrefsWrite(collapsed === true);
        },
        scrollState: function () {
          return {
            scroll: ZC_LIST.scroll, savedScroll: ZC_LIST.savedScroll,
            savedSelected: ZC_LIST.savedSelected, lastKey: ZC_LIST.lastKey
          };
        }
      };
    }
    ZC.register("list", { init: zcListInit, mount: zcListMount, unmount: zcListUnmount });
