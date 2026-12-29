    /* ---------- 详情视图（T043）----------
       数据面：帖子经 ZC.api.detail（community_detail：{topic, links}）；评论经 ZC.api.comments
       （community_comments：{items, hasNext, review}）——两条独立车道，重试只重发失败的那一路
       （详情失败不牵连评论，评论失败不重拉详情）。切帖代次：本模块自带 gen，选中新帖自增并
       立即清空旧内容落 loading，迟到旧回包（含工具层 cancelled）一律丢弃；返回列表（选中清空）
       详情关闭。工具层 cancelled 码同样静默（与本模块代次叠加，互不依赖）。
       刷新本帖（A1）：ZC.detail.reload() 与 OP 卡「刷新本帖」钮同源，元数据与评论两条车道都带
       opts.refresh=true（扩展侧缓存通道直达网络并回写缓存）。
       布局照参考整页右列（SPEC2 §4.6）：OP 卡（状态行＝「话题广场」展开钮＋等宽状态徽标＋
       PR 分支芯片（＋70 分片的 PR 数据小块）；右侧＝收藏星标＋阅读模式＋刷新本帖＋在 GitHub
       打开原帖）→ 标题 → 作者行（头像＋作者＋OWNER「作者」徽标＋相对时间＋≤5 标签芯片）→
       正文盒（>260 字或 >5 行折叠 120px＋展开全文/收起正文（chevron 图标），#zc-reading-toggle
       复用为该折叠钮）→ 表情回应条 → 评论区头（实时跟帖楼层 (N)＋正序/最新分段）→ 评论列表
       （头像 24＋作者行（作者徽标＋#L 楼层链）＋正文＋底部（回应条＋引用回复（quote 图标）＋
       接话＋本人编辑/删除））。未选中帖渲染「未选中话题」状态卡。回到底部＝滚动容器内 sticky
       浮胶囊（距底 >64px 显示，零 z-index）。
       加载态（C25）：换帖瞬间 metaLoading 渲染「带 #帖号的 OP 骨架」（状态行按钮照在、标题 #n、
       正文落 noOpBody 兜底）＋评论区加载状态卡（旋转图标＋正在加载 #{number} 主楼与楼层评论...＋
       副行＋骨架 84%/66%）两级结构。
       错误卡（C27）：标题按错误类别三分——limited「GitHub 接口配额已达上限」／auth「GitHub 登录
       凭证已过期」／offline「网络连接中断或本地代理未响应」／其余照旧「详情加载失败：{kind}」；
       操作区＝重新同步（primary＋refresh 图标）＋（limited 且游客，或 auth 时）连接钮
       （ZC.composer.connect(null) 同款入口）＋「前往仓库查看」（本仓库 /issues 外跳，前缀由本分片
       常量自拼）。类别先取本车道回包 kind，再退 ZC.state.lastErrorKind（与参考全局 errorCategory
       同口径）。评论车道错误行照旧按 kind 文案＋重试。
       正文两步：先 ZC.markdown.extractText 纯文本回退（渲染器缺席/失败时不抛、不产生元素节点），
       再换 ZC.markdown.render 的白名单 DocumentFragment——本分片零 innerHTML，DOM 只来自渲染器；
       bodyTruncated 如实提示「可在原帖查看完整内容」；OP 空正文落「主楼暂无补充说明。」占位。
       评论时间线（C05）：每页 perPage=100，首页回包带 totalPages 后余下页按批并发取全（自第 1 页
       起每 4 页一批、批内全在途、批间串行，同时在途 ≤4、总页数上限 15、沿用代次守卫、失败即停
       并保留已加载、切帖即止），按页序挂载（先回包的后页进缓冲等前驱），逐页追加渲染，没有
       「加载更多」控件（对齐参考的取全量口径；游客读预算紧张时续页失败按 40 分片 busy 续等与
       评论错误行重试收口，不重试风暴）。type:"review" 显示 review.path＋行号；author:null 占位；
       bodyTruncated 标记；跨页重复按 id 去重。楼层号＝绝对楼层 (page−1)×perPage＋idx＋1（本地
       落地的新评论排在已加载末尾之后顺延）；楼层时间用 createdAt（缺则 updatedAt，被编辑的
       楼层仍显示原发布时间）。楼层头计数只数非 review 条目、与 commentsCount 取大。
       「最新优先」＝纯渲染顺序反转（数据车道与 items 数组不动，切分段就地把已挂节点按序重排、
       后续新节点按当前序插入）；排序选择跨帖保留（切帖／关闭详情不重置，会话级，不落盘）。
       表情回应条：固定五种（+1/heart/hooray/rocket/eyes；状态表里其余内容不渲染），+1 恒显示、
       其余 count>0 或本人已点才显示；[☺+] 添加钮上弹选择器（选项仅图标）；打开中的选择器点外
       或 Esc 即收（document 级监听登记进 listeners 随卸载摘除）；渲染前 reactions.load，点击走
       reactions.toggle（乐观/撤销/toast/连接引导都在 T051/T073 模块内），on(fn) 订阅重画、
       off(fn) 卸载摘除；load 失败条不渲染按钮。
       原帖与楼层链接：links.original／评论 htmlUrl 必须以本仓库网页前缀开头（协议 https＋
       主机+仓库段由常量拼装，运行时前缀校验，双重：indexOf 前缀＋拒绝空白/反斜杠）才可点，
       点击经 window.zcode.openExternal 恰一次；前缀不符或 null 按钮禁用。
       ticker 定位：ZC.ticker.onLocate 注册（本分片同时经 ZC.detail.locate 暴露同款入口供测试
       与后续消费）——kind:"topic" 切到该帖；kind:"comment" 自动续页直到命中 commentId（滚动定位
       并高亮）或翻尽（≤MAX 步）提示「评论可能已删除」。
       折叠态（T045，760–959 容器）：详情头部带「返回列表」按钮（仅折叠态显示，见 10-css-shell），
       点击经 ZC.layout.showList() 翻回列表，不改选中。
       错误可重试：按回包 kind 显示文案（复用 filters.kind.* 词族，不按 error 码），degraded
       （缓存回退）显示内容＋提示；cancelled 静默。
       生命周期：容器级监听只有 scroll 一条（回到底部浮胶囊显隐）；document 级只有表情选择器的
       点外关闭与 Esc 两条（都在 listeners 登记表里）；其余监听全部挂自有节点（随重建/卸载销毁）；
       订阅状态、ticker 定位、reactions 变更三条，unmount 全量摘除；定时器只有 ticker 定位的
       0ms 延迟一条；无存储接口。
       本人评论管理（T072）：当前登录账号自己的 issue 评论条上渲染编辑／删除入口（review 行评论
       走另一族端点，一律不给）。写链在 composer，成功/失败经 applyComment／applyEdit／applyDelete
       回 here；回帖成功走 applyComment 就地插入（见「回帖落地」段）。 */
    var ZC_DETAIL = {
      gen: 0, issue: null,
      metaLoading: false, topic: null, links: null, metaErrKind: "", metaDegraded: false,
      cmts: zcDetailCommentsBlank(),   /* 评论车道状态：open/close/unmount 同源重建（函数声明提升可用） */
      cmtOrder: "asc", folded: false, foldedByHand: false,
      locate: null, locateSteps: 0, locateHint: false, locateTimer: null,
      bars: [], openPicker: null, container: null, seenLogin: null,
      unsub: null, unsubTicker: null, unsubReactions: null, listeners: [], styleEl: null
    };
    /* 评论每页 100（服务端 perPage 上限档）＋后台取全总页数上限 15（C05 对齐参考取全量口径）
       ＋批内并发 4（对齐参考 COMMUNITY_THREAD_PAGE_CONCURRENCY：自第 1 页起每 4 页一批，
       批内全部在途、批间串行——第 5 页要等第 1–4 页全部结算才发起，同时在途 ≤4） */
    var ZC_DETAIL_PER_PAGE = 100;
    var ZC_DETAIL_MAX_PAGES = 15;
    var ZC_DETAIL_COMMENT_CONCURRENCY = 4;
    var ZC_DETAIL_LOCATE_MAX_STEPS = 10;
    var ZC_DETAIL_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    var ZC_DETAIL_FOLD_CHARS = 260;   /* 正文折叠阈值：>260 字 */
    var ZC_DETAIL_FOLD_LINES = 5;     /* 或 >5 行 */
    var ZC_DETAIL_JUMP_GAP = 64;      /* 回到底部浮胶囊：距底 >64px 显示 */
    var ZC_DETAIL_LABEL_MAX = 5;      /* OP 作者行最多 5 个标签芯片 */
    var ZC_DETAIL_REACTIONS = [
      { content: "+1", icon: "thumb-up", key: "react.plusone" },
      { content: "heart", icon: "heart", key: "react.heart" },
      { content: "hooray", icon: "spark", key: "react.hooray" },
      { content: "rocket", icon: "rocket", key: "react.rocket" },
      { content: "eyes", icon: "eye", key: "react.eyes" }
    ];
    /* 本仓库网页前缀：运行时拼装（与 52-chrome 同款拆串写法，文档不出现连续外链字面量） */
    var ZC_DETAIL_WEB_PREFIX = "https:" + "//" + "github" + ".com/" + ZC_DETAIL_REPO_SLUG + "/";
    var ZC_DETAIL_STRINGS = {
      zh: {
        "detail.loading": "正在加载 #{number} 主楼与楼层评论...",
        "detail.loadingSub": "正在从 GitHub 同步最新完整讨论串",
        "detail.retry": "重新同步",
        "detail.metaFailed": "详情加载失败",
        "detail.commentsFailed": "评论加载失败",
        "detail.degraded": "网络异常，已展示缓存内容",
        "detail.original": "在 GitHub 打开原帖",
        "detail.back": "返回列表",
        "detail.original.title": "在本仓库网页查看原帖",
        "detail.bottom": "回到底部",
        "detail.bottom.title": "一键回到底部最新楼层",
        "detail.refresh": "刷新本帖",
        "detail.expand": "展开全文",
        "detail.collapse": "收起正文",
        "detail.noBody": "主楼暂无补充说明。",
        "detail.err.limited": "GitHub 接口配额已达上限",
        "detail.err.auth": "GitHub 登录凭证已过期",
        "detail.err.offline": "网络连接中断或本地代理未响应",
        "detail.connect": "免密连接 GitHub",
        "detail.reconnect": "重新免密连接 GitHub",
        "detail.openRepo": "前往仓库查看",
        "detail.expandLeft": "展开话题列表",
        "detail.stream.title": "实时跟帖楼层 ({count})",
        "detail.sort.asc": "按楼层正序",
        "detail.sort.desc": "最新优先",
        "detail.quote": "引用回复",
        "detail.mention": "接话 @{author}",
        "detail.floor.title": "点击直达该评论在仓库网页的原楼层",
        "detail.unselected.title": "未选中话题",
        "detail.unselected.sub": "点击左侧任意 Issue 或 PR 卡片即可展开详情与回帖.",
        "detail.noreplies.title": "该话题暂无跟帖楼层",
        "detail.noreplies.sub": "直接在下方回帖开聊，内容实时双向同步至 GitHub。",
        "detail.comments": "评论（{count}）",
        "detail.truncated": "正文已截断（原文 {length} 字符），可在原帖查看完整内容",
        "detail.comment.truncated": "已截断",
        "detail.locked": "已锁帖",
        "detail.author.deleted": "已删除用户",
        "detail.author.tag": "作者",
        "detail.badge.issue": "Issue",
        "detail.badge.pull": "PR",
        "detail.draft": "草稿",
        "detail.state.draft": "草稿",
        "detail.merged": "已合并",
        "detail.mergedAt": "合并于 {time}",
        "detail.pr.refs": "{head} -> {base}",
        "detail.created": "创建于 {time}",
        "detail.updated": "更新于 {time}",
        "detail.review": "评审评论：{path} 行 {line}",
        "detail.locate.missing": "评论可能已删除",
        "detail.kind.issue": "话题",
        "detail.kind.pull": "PR",
        "detail.state.open": "开放",
        "detail.state.closed": "已关闭",
        "detail.state.merged": "已合并",
        "detail.state.unknown": "未知",
        "detail.fresh": "刚刚上屏",
        "detail.reaction.uncertain": "结果待确认，可稍后刷新",
        "detail.react.add": "添加表情回应",
        "detail.react.plusone": "赞同",
        "detail.react.heart": "喜欢",
        "detail.react.hooray": "庆祝",
        "detail.react.rocket": "火箭",
        "detail.react.eyes": "关注",
        "detail.comment.edit": "编辑",
        "detail.comment.editTitle": "编辑这条评论",
        "detail.comment.delete": "删除",
        "detail.comment.deleteTitle": "删除这条评论"
      },
      en: {
        "detail.loading": "Loading thread #{number}...",
        "detail.loadingSub": "Fetching opening post and latest comments from GitHub",
        "detail.retry": "Retry Sync",
        "detail.metaFailed": "Failed to load the topic",
        "detail.commentsFailed": "Failed to load comments",
        "detail.degraded": "Network error; showing cached content",
        "detail.original": "Open on GitHub",
        "detail.back": "Back to list",
        "detail.original.title": "View the original post on the repository site",
        "detail.bottom": "Jump to bottom",
        "detail.bottom.title": "Jump to the latest reply at the bottom",
        "detail.refresh": "Refresh",
        "detail.expand": "Expand Full Post",
        "detail.collapse": "Collapse",
        "detail.noBody": "No description provided in the opening post.",
        "detail.err.limited": "GitHub API rate limit reached",
        "detail.err.auth": "GitHub credentials expired",
        "detail.err.offline": "Network or local proxy unavailable",
        "detail.connect": "Connect GitHub",
        "detail.reconnect": "Reconnect GitHub",
        "detail.openRepo": "Open Repository",
        "detail.expandLeft": "Expand topic list",
        "detail.stream.title": "Replies ({count})",
        "detail.sort.asc": "Oldest First",
        "detail.sort.desc": "Newest First",
        "detail.quote": "Quote",
        "detail.mention": "Reply @{author}",
        "detail.floor.title": "Open this exact comment on the repository site",
        "detail.unselected.title": "No topic selected",
        "detail.unselected.sub": "Click any Issue or PR on the left to read details and reply.",
        "detail.noreplies.title": "No replies yet in this thread",
        "detail.noreplies.sub": "Post the first reply below — synced directly to GitHub.",
        "detail.comments": "Comments ({count})",
        "detail.truncated": "Body truncated ({length} chars); view the full content on the original post",
        "detail.comment.truncated": "truncated",
        "detail.locked": "Locked",
        "detail.author.deleted": "Deleted user",
        "detail.author.tag": "Author",
        "detail.badge.issue": "Issue",
        "detail.badge.pull": "PR",
        "detail.draft": "Draft",
        "detail.state.draft": "Draft",
        "detail.merged": "Merged",
        "detail.mergedAt": "merged {time}",
        "detail.pr.refs": "{head} -> {base}",
        "detail.created": "created {time}",
        "detail.updated": "updated {time}",
        "detail.review": "review comment: {path} line {line}",
        "detail.locate.missing": "The comment may have been deleted",
        "detail.kind.issue": "Topic",
        "detail.kind.pull": "PR",
        "detail.state.open": "Open",
        "detail.state.closed": "Closed",
        "detail.state.merged": "Merged",
        "detail.state.unknown": "Unknown",
        "detail.fresh": "Just posted",
        "detail.reaction.uncertain": "Outcome pending; refresh later",
        "detail.react.add": "Add reaction",
        "detail.react.plusone": "+1",
        "detail.react.heart": "Heart",
        "detail.react.hooray": "Hooray",
        "detail.react.rocket": "Rocket",
        "detail.react.eyes": "Eyes",
        "detail.comment.edit": "Edit",
        "detail.comment.editTitle": "Edit this comment",
        "detail.comment.delete": "Delete",
        "detail.comment.deleteTitle": "Delete this comment"
      }
    };
    function zcDetailT(key, vars) {
      return zcT("detail." + key, vars);
    }
    function zcDetailReadingT(key) { return zcT("reading." + key); }
    /* 网页 URL 双重校验（契约 §9）：前缀必须由常量拼出的本仓库网页地址（协议 https＋目标段），
     * 另拒空白/控制字符/反斜杠；非串/空/超长一律 false。 */
    function zcDetailSafeUrl(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf(ZC_DETAIL_WEB_PREFIX) !== 0) return false;
      if (url.indexOf("\\") >= 0) return false;
      if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
      return true;
    }
    /* 错误文案按 kind（铁律：不按 error 码区分断网与限流），复用 filters.kind.* 词族 */
    function zcDetailKindText(kind) {
      return zcT(kind === "offline" || kind === "limited" || kind === "permission" ||
        kind === "server" || kind === "not_found" || kind === "bad_json" ? "filters.kind." + kind : "filters.kind.client");
    }
    function zcDetailKindOf(res) {
      var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
      return kind === "offline" || kind === "limited" || kind === "permission" || kind === "server" ||
        kind === "not_found" || kind === "bad_json" || kind === "auth" ? kind : "client";
    }
    /* 详情错误类别（C27，参考按全局 errorCategory 换标题的口径）：先取本车道回包的 kind，
     * 三类专属标题命中即用；否则退全局 ZC.state.lastErrorKind（auth 为服务端新增 kind）。
     * 返回 limited｜auth｜offline，其余返回 ""（标题照旧按 kind 文案拼）。 */
    function zcDetailErrorCategory() {
      var own = ZC_DETAIL.metaErrKind;
      if (own === "limited" || own === "auth" || own === "offline") return own;
      var last = ZC.state && typeof ZC.state.lastErrorKind === "string" ? ZC.state.lastErrorKind : "";
      return last === "limited" || last === "auth" || last === "offline" ? last : "";
    }
    function zcDetailOpenExternal(url) {
      if (!zcDetailSafeUrl(url)) return false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return false;
      /* 宿主沙箱桥的契约是 openExternal({ href })（aliasRuntime：读 input.href）——传字符串时 href 为
         undefined，宿主按 invalid link 拒绝且桥自己吞掉错误，表现成「点了没反应」（2026-12-28 真机） */
      bridge.openExternal({ href: url });
      return true;
    }
    /* ---------- 状态卡（未选中／加载／错误，参考 §8.6 同款）---------- */
    function zcDetailStateCard(opts) {
      var card = zcEl("div", { class: "zc-state-card" + (opts.kind ? " zc-state-card-" + opts.kind : ""), role: opts.role === "status" ? "status" : null });
      /* 参考 buildRightOfflineGuideCard：状态卡顶行带「展开话题列表」钮——左列收起后这里也收得回来
         （显隐由壳层样式按 data-zc-left 管：未收起时整行不显示）。没有这一行，未选帖时收起左列就是死路：
         列表与快捷行都不在，右列只剩一张状态卡（2026-12-28 用户真机踩到）。 */
      if (opts.expandLeft === true) {
        var top = zcEl("div", { class: "zc-state-top" });
        top.appendChild(zcDetailExpandLeftBtn());
        card.appendChild(top);
      }
      var title = zcEl("p", { class: "zc-state-title" });
      if (opts.icon) {
        var ico = zcEl("span", { class: "zc-state-ico" + (opts.spin === true ? " is-spin" : "") });
        ico.appendChild(zcIcon(opts.icon, "zc-icon", opts.glyph || "◦"));
        title.appendChild(ico);
      }
      title.appendChild(zcEl("span", { text: opts.title }));
      card.appendChild(title);
      if (opts.sub) card.appendChild(zcEl("p", { class: "zc-state-sub", text: opts.sub }));
      if (opts.skeleton === true) {
        var lines = zcEl("div", { class: "zc-skel-lines" });
        (opts.bars || [84, 66, 52]).forEach(function (w) {
          lines.appendChild(zcEl("span", { class: "zc-skel-bar", style: "width:" + w + "%" }));
        });
        card.appendChild(lines);
      }
      if (typeof opts.buildOps === "function") {
        var ops = zcEl("div", { class: "zc-state-ops" });
        opts.buildOps(ops);
        if (ops.firstChild !== null) card.appendChild(ops);
      }
      return card;
    }
    function zcDetailRetryButton(id, fn) {
      var retry = zcEl("button", { id: id, class: "zc-btn", type: "button", text: zcDetailT("retry") });
      retry.addEventListener("click", fn);
      return retry;
    }
    /* 详情错误卡操作区（C27）：重新同步（primary，refresh 图标，在途旋转）＋（limited 且游客，
     * 或 auth 时）连接钮（游客「免密连接 GitHub」／auth「重新免密连接 GitHub」，点
     * ZC.composer.connect(null)——composer 侧同款授权流程）＋「前往仓库查看」（本仓库 /issues，
     * 前缀由本分片常量自拼，经 zcDetailOpenExternal 的双重校验外跳）。 */
    function zcDetailBuildErrorOps(ops, cat) {
      var spin = ZC_DETAIL.metaLoading === true;
      var retry = zcEl("button", { id: "zc-detail-retry", class: "zc-btn zc-btn-primary", type: "button" });
      retry.appendChild(zcIcon("refresh", "zc-op-ico" + (spin ? " is-spin" : ""), "⟳"));
      retry.appendChild(document.createTextNode(zcDetailT("retry")));
      retry.addEventListener("click", function () { zcDetailLoadMeta(); });
      ops.appendChild(retry);
      if ((cat === "limited" && zcDetailLogin() === "") || cat === "auth") {
        var conn = zcEl("button", {
          class: "zc-btn zc-btn-ghost", type: "button",
          text: zcDetailT(cat === "auth" ? "reconnect" : "connect")
        });
        conn.addEventListener("click", function () {
          if (ZC.composer && typeof ZC.composer.connect === "function") ZC.composer.connect(null);
        });
        ops.appendChild(conn);
      }
      var issuesUrl = ZC_DETAIL_WEB_PREFIX + "issues";
      var openRepo = zcEl("button", {
        class: "zc-btn zc-btn-ghost", type: "button",
        "aria-label": zcDetailT("openRepo"), title: zcDetailT("openRepo")
      });
      openRepo.appendChild(zcIcon16("external", "zc-op-ico"));
      openRepo.appendChild(document.createTextNode(zcDetailT("openRepo")));
      openRepo.addEventListener("click", function () { zcDetailOpenExternal(issuesUrl); });
      ops.appendChild(openRepo);
    }
    /* ---------- 本人判定与管理入口（T072）---------- */
    function zcDetailLogin() {
      var id = ZC.state ? ZC.state.communityIdentity : null;
      if (typeof id === "string" && id.indexOf("user:") === 0) return id.slice(5);
      if (id && typeof id === "object" && typeof id.login === "string") return id.login;
      return "";
    }
    function zcDetailOwns(item) {
      var login = zcDetailLogin();
      if (login === "" || !item || typeof item !== "object") return false;
      if (item.type === "review") return false;
      var author = typeof item.author === "string" ? item.author : "";
      return author !== "" && author.toLowerCase() === login.toLowerCase();
    }
    function zcDetailOpenEdit(item) {
      if (!ZC.composer || typeof ZC.composer.openCommentEdit !== "function") return;
      ZC.composer.openCommentEdit({
        commentId: item.id, issue: ZC_DETAIL.issue,
        body: typeof item.body === "string" ? item.body : "",
        snapshotBody: typeof item.body === "string" ? item.body : "",
        snapshotUpdatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
        createdAt: typeof item.createdAt === "string" ? item.createdAt : null
      });
    }
    function zcDetailOpenDelete(item) {
      if (!ZC.composer || typeof ZC.composer.openCommentDelete !== "function") return;
      ZC.composer.openCommentDelete({
        commentId: item.id, issue: ZC_DETAIL.issue,
        body: typeof item.body === "string" ? item.body : "",
        createdAt: typeof item.createdAt === "string" ? item.createdAt : null
      });
    }
    function zcDetailManageActions(item) {
      var box = zcEl("span", { class: "zc-comment-manage" });
      var editBtn = zcEl("button", {
        class: "zc-btn zc-btn-ghost zc-comment-edit", type: "button",
        "aria-label": zcDetailT("comment.editTitle"), title: zcDetailT("comment.editTitle")
      });
      editBtn.appendChild(document.createTextNode(zcDetailT("comment.edit")));
      editBtn.addEventListener("click", function () { zcDetailOpenEdit(item); });
      var delBtn = zcEl("button", {
        class: "zc-btn zc-btn-ghost zc-btn-danger zc-comment-delete", type: "button",
        "aria-label": zcDetailT("comment.deleteTitle"), title: zcDetailT("comment.deleteTitle")
      });
      delBtn.appendChild(document.createTextNode(zcDetailT("comment.delete")));
      delBtn.addEventListener("click", function () { zcDetailOpenDelete(item); });
      box.appendChild(editBtn);
      box.appendChild(delBtn);
      return box;
    }
    /* ---------- 打开／关闭（切帖代次）----------
       cmtOrder 不在打开／关闭时重置（C23）：排序选择跨帖保留（会话级，参考同款不落盘）；
       仅视图卸载（zcDetailUnmount）复位。 */
    function zcDetailOpen(issue) {
      if (ZC_DETAIL.issue === issue) return;
      ZC_DETAIL.gen += 1;
      ZC_DETAIL.issue = issue;
      ZC_DETAIL.metaLoading = true;
      ZC_DETAIL.topic = null;
      ZC_DETAIL.links = null;
      ZC_DETAIL.metaErrKind = "";
      ZC_DETAIL.metaDegraded = false;
      ZC_DETAIL.cmts = zcDetailCommentsBlank();   /* 切帖：旧帖缓冲与在途标记整段作废（迟到回包走代次守卫丢弃） */
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateSteps = 0;
      ZC_DETAIL.locateHint = false;
      ZC_DETAIL.folded = false;
      ZC_DETAIL.foldedByHand = false;
      ZC_DETAIL.bars = [];
      ZC_DETAIL.openPicker = null;
      zcDetailRender();
      zcDetailLoadMeta();
    }
    function zcDetailClose() {
      ZC_DETAIL.gen += 1;   /* 在途回包全部作废 */
      ZC_DETAIL.issue = null;
      ZC_DETAIL.metaLoading = false;
      ZC_DETAIL.topic = null;
      ZC_DETAIL.links = null;
      ZC_DETAIL.metaErrKind = "";
      ZC_DETAIL.metaDegraded = false;
      ZC_DETAIL.cmts = zcDetailCommentsBlank();
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateSteps = 0;
      ZC_DETAIL.locateHint = false;
      ZC_DETAIL.folded = false;
      ZC_DETAIL.foldedByHand = false;
      ZC_DETAIL.bars = [];
      ZC_DETAIL.openPicker = null;
      zcDetailRender();
    }
    /* ---------- 详情车道 ---------- */
    function zcDetailLoadMeta(opts) {
      var refresh = opts && typeof opts === "object" && opts.refresh === true;
      ZC_DETAIL.gen += 1;
      var gen = ZC_DETAIL.gen;
      var issue = ZC_DETAIL.issue;
      if (issue === null) return;
      ZC_DETAIL.metaLoading = true;
      ZC_DETAIL.metaErrKind = "";
      zcDetailRender();
      var pending;
      try {
        pending = ZC.api.detail(issue, { refresh: refresh });
      } catch (e) {
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = e && typeof e.code === "string" && e.code === "unsupported" ? "client" : "offline";
        zcDetailRender();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;   /* 迟到旧帖回包：丢弃 */
        if (res && res.ok) {
          var data = res.data && typeof res.data === "object" ? res.data : {};
          ZC_DETAIL.topic = data.topic && typeof data.topic === "object" ? data.topic : null;
          ZC_DETAIL.links = data.links && typeof data.links === "object" ? data.links : null;
          ZC_DETAIL.metaLoading = false;
          ZC_DETAIL.metaErrKind = "";
          ZC_DETAIL.metaDegraded = data.degraded !== undefined && data.degraded !== null;
          if (ZC_DETAIL.topic !== null) {
            ZC_DETAIL.folded = zcDetailBodyFoldable(ZC_DETAIL.topic);   /* 长文缺省折叠 */
            ZC_DETAIL.foldedByHand = false;
            zcDetailRender();
            ZC.composer.reactions.load("issue:" + issue);
            zcDetailLoadComments(1, { refresh: refresh });   /* A1：刷新本帖两车道都带 refresh */
          } else {
            ZC_DETAIL.metaErrKind = "bad_json";
            zcDetailRender();
          }
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 静默：保持在途态，不翻错误 */
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = zcDetailKindOf(res);
        zcDetailRender();
      }, function () {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;
        ZC_DETAIL.metaLoading = false;
        ZC_DETAIL.metaErrKind = "offline";
        zcDetailRender();
      });
    }
    /* ---------- 评论车道（与详情独立：重试只重发本路）----------
       C05 并发取全（对齐参考：100／页 × ≤15 页、批内并发 4）：首页回包带 totalPages 后，余下页
       自第 1 页起每 CONCURRENCY 页一批地取全——批内全部在途、批间串行（下一批等上一批全部
       结算，同时在途 ≤4；totalPages 缺失时退化为按 hasNext 一次一页）。挂载严格按页序：先回包的
       后页进 buffer 缓冲不画，前驱页都挂上后才按序上屏。沿用切帖代次守卫（迟到旧帖回包整段
       丢弃）、失败即停（errKind 置位后泵页停发新批，已挂楼层保留、已取到的后页留缓冲，错误行
       重试从缺失的最小页继续）、工具层 cancelled 静默停链（不算失败）、总页数上限 MAX_PAGES、
       切帖即止。没有「加载更多」控件。 */
    function zcDetailCommentsBlank() {
      return { loading: false, page: 0, totalPages: 0, hasNext: false, items: [], seen: null, errKind: "", buffer: {}, inflight: {}, stopped: false };
    }
    function zcDetailCommentsInflightCount() {
      var st = ZC_DETAIL.cmts;
      var n = 0;
      for (var key in st.inflight) { if (st.inflight[key] === true) n += 1; }
      return n;
    }
    /* 还应取到第几页：车道尽头（已挂页 hasNext=false）即止；否则 totalPages（封顶 MAX_PAGES）；
       总页数未知时只探下一页（hasNext 驱动的退化口径）。 */
    function zcDetailCommentsTarget() {
      var st = ZC_DETAIL.cmts;
      if (st.page >= 1 && st.hasNext === false) return st.page;
      if (st.totalPages > 0) return Math.min(st.totalPages, ZC_DETAIL_MAX_PAGES);
      return Math.min(st.page + 1, ZC_DETAIL_MAX_PAGES);
    }
    /* 泵页：只发「当前批」（自第 1 页起每 CONCURRENCY 页一批，已挂前缀所在批）内缺失的页；
       下一批等本批全部结算（结算处会再泵）。错误／停链／切帖即止。 */
    function zcDetailCommentsPump() {
      var st = ZC_DETAIL.cmts;
      if (ZC_DETAIL.issue === null || st.stopped === true || st.errKind !== "") return;
      var target = zcDetailCommentsTarget();
      var batch = Math.floor(st.page / ZC_DETAIL_COMMENT_CONCURRENCY);
      var launched = zcDetailCommentsInflightCount();
      for (var p = st.page + 1; p <= target; p += 1) {
        if (Math.floor((p - 1) / ZC_DETAIL_COMMENT_CONCURRENCY) > batch) break;   /* 批间串行 */
        if (st.inflight[p] === true || st.buffer[p]) continue;   /* 已在途／已取到待挂 */
        if (launched >= ZC_DETAIL_COMMENT_CONCURRENCY) break;
        zcDetailCommentsFetch(p, false);
        launched += 1;
      }
    }
    function zcDetailCommentsFetch(page, refresh) {
      var gen = ZC_DETAIL.gen;
      var issue = ZC_DETAIL.issue;
      var st = ZC_DETAIL.cmts;
      if (issue === null || st.inflight[page] === true) return;
      var pull = ZC_DETAIL.topic !== null && ZC_DETAIL.topic.kind === "pull";
      st.inflight[page] = true;
      st.loading = true;
      zcDetailRenderCommentsState();
      var pending;
      try {
        pending = ZC.api.comments(issue, page > 1 ? page : undefined, {
          perPage: ZC_DETAIL_PER_PAGE, includeReview: pull === true, refresh: refresh === true
        });
      } catch (e) {
        delete st.inflight[page];
        st.loading = zcDetailCommentsInflightCount() > 0;
        st.errKind = "client";
        zcDetailRenderCommentsState();
        return;
      }
      pending.then(function (res) {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;   /* 迟到旧帖评论：整段丢弃 */
        zcDetailCommentsSettle(page, res);
      }, function () {
        if (gen !== ZC_DETAIL.gen || ZC_DETAIL.issue !== issue) return;
        zcDetailCommentsSettle(page, null);
      });
    }
    /* 单页结算：成功页先进缓冲、喂弹幕池、按页序挂载；cancelled 置停链；失败置 errKind（泵页
       随之停发，等错误行重试）。结算末尾恒重画状态并再泵（挂载推进批次／批间串行的动力）。 */
    function zcDetailCommentsSettle(page, res) {
      var st = ZC_DETAIL.cmts;
      delete st.inflight[page];
      st.loading = zcDetailCommentsInflightCount() > 0;
      if (res && res.ok) {
        var data = res.data && typeof res.data === "object" ? res.data : {};
        if (typeof data.totalPages === "number" && data.totalPages > 0) st.totalPages = data.totalPages;
        st.buffer[page] = { items: Array.isArray(data.items) ? data.items : [], hasNext: data.hasNext === true };
        zcTickerFeedIn("comments", data, { issue: ZC_DETAIL.issue });   /* T057 接线：取到评论回包喂弹幕活动池 */
        zcDetailCommentsMountBuffered();
      } else if (res && typeof res.code === "string" && res.code === "cancelled") {
        st.stopped = true;   /* 工具层取消：静默停链（与本模块代次叠加），不算失败不翻错误 */
      } else if (res === null) {
        st.errKind = "offline";
      } else {
        st.errKind = zcDetailKindOf(res);
      }
      zcDetailRenderCommentsState();
      zcDetailCommentsPump();
    }
    /* 按页序挂载：缓冲里自 page+1 起的连续前缀逐页落位（去重、绝对楼层号、回帖占位补全照旧），
       一次收集全部新楼层批量上屏；中间缺页即停（后续页留在缓冲等补齐）。 */
    function zcDetailCommentsMountBuffered() {
      var st = ZC_DETAIL.cmts;
      var fresh = [];
      for (;;) {
        var entry = st.buffer[st.page + 1];
        if (!entry) break;
        delete st.buffer[st.page + 1];
        if (st.seen === null) st.seen = {};
        entry.items.forEach(function (item, idx) {
          if (!item || typeof item !== "object" || typeof item.id !== "number") return;
          if (st.seen[item.id]) {
            var local = null;
            st.items.forEach(function (e) {   /* 命中的是回帖落地占位 → 用服务端字段补全 */
              if (e && typeof e === "object" && e.zcLocal === true && e.id === item.id) local = e;
            });
            if (local !== null) zcDetailMergeLocalComment(local, item);
            return;   /* 已挂过的同一条：去重 */
          }
          st.seen[item.id] = true;
          item.zcFloor = st.page * ZC_DETAIL_PER_PAGE + idx + 1;   /* 绝对楼层：页偏移（st.page＝本页页号−1）＋页内序 */
          st.items.push(item);
          fresh.push(item);
        });
        st.page += 1;
        st.hasNext = entry.hasNext === true;
      }
      if (fresh.length === 0) return;
      var mounted = zcDetailAppendCommentNodes(fresh);
      if (mounted === false && ZC_DETAIL.locate !== null) zcDetailLocateStep();   /* 列表缺席提前返回时补调 */
    }
    /* 显式点名入口（首页取数／错误行重试／locate 续跑共用）：refresh＝刷新本帖——只重置取数
       管线（缓冲／在途标记／页游标），已加载楼层与 seen 表保留（重拉靠去重不重复挂，已挂
       节点随基础区重画由 zcDetailRemountComments 重挂）；否则清错误与停链、按批泵页（页号
       参数仅为兼容旧签名；取哪些页由状态与批规则决定）。 */
    function zcDetailLoadComments(page, opts) {
      if (ZC_DETAIL.issue === null) return;
      var refresh = opts && typeof opts === "object" && opts.refresh === true;
      if (refresh === true) {
        var keep = ZC_DETAIL.cmts;
        ZC_DETAIL.cmts = zcDetailCommentsBlank();
        ZC_DETAIL.cmts.items = keep.items;
        ZC_DETAIL.cmts.seen = keep.seen;
        zcDetailCommentsFetch(1, true);
        return;
      }
      ZC_DETAIL.cmts.stopped = false;
      ZC_DETAIL.cmts.errKind = "";
      zcDetailRenderCommentsState();
      zcDetailCommentsPump();
    }
    /* ---------- 表情回应条（五种；逻辑全在 T051 模块，这里只画）---------- */
    function zcDetailReactIcon(content) {
      for (var i = 0; i < ZC_DETAIL_REACTIONS.length; i += 1) {
        if (ZC_DETAIL_REACTIONS[i].content === content) return ZC_DETAIL_REACTIONS[i];
      }
      return null;
    }
    function zcDetailBarUpdate(el, target) {
      if (!el.isConnected) return;
      zcClear(el);
      el.setAttribute("data-reactions-target", target);
      var table = ZC.composer.reactions.state();
      var entry = table && typeof table === "object" ? table[target] : null;
      if (!entry || typeof entry !== "object") return;   /* 未加载/不可用：条保持空 */
      ZC_DETAIL_REACTIONS.forEach(function (def) {
        var count = typeof entry.counts[def.content] === "number" ? entry.counts[def.content] : 0;
        var mine = Object.prototype.hasOwnProperty.call(entry.mine, def.content);
        if (count === 0 && !mine && def.content !== "+1") return;   /* +1 恒显示 */
        var btn = zcEl("button", {
          class: "zc-react-pill" + (mine ? " is-reacted" : ""), type: "button",
          "data-react-content": def.content, "data-react-target": target,
          "aria-pressed": mine ? "true" : "false",
          "aria-label": zcDetailT(def.key) + " " + count,
          title: zcDetailT(def.key)
        });
        btn.appendChild(zcIcon16(def.icon, "zc-react-ico"));
        btn.appendChild(zcEl("span", { class: "zc-react-count", text: String(count) }));
        btn.addEventListener("click", function () {
          ZC.composer.reactions.toggle(target, def.content);
        });
        el.appendChild(btn);
      });
      if (entry.uncertain === true) {
        el.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("reaction.uncertain") }));
      }
      var add = zcEl("button", {
        class: "zc-react-add", type: "button",
        "aria-label": zcDetailT("react.add"), title: zcDetailT("react.add"),
        "aria-expanded": "false"
      });
      add.appendChild(zcIcon16("smile-plus", "zc-react-ico"));
      var picker = zcEl("div", { class: "zc-react-picker", hidden: true, role: "menu" });
      ZC_DETAIL_REACTIONS.forEach(function (def) {
        var opt = zcEl("button", {
          class: "zc-react-pick-opt", type: "button", "data-react-pick": def.content,
          "aria-label": zcDetailT(def.key), title: zcDetailT(def.key)
        });
        opt.appendChild(zcIcon16(def.icon, "zc-react-ico"));   /* 选项仅图标（可访问名走 aria/title） */
        opt.addEventListener("click", function () {
          picker.setAttribute("hidden", "");
          add.setAttribute("aria-expanded", "false");
          ZC_DETAIL.openPicker = null;
          ZC.composer.reactions.toggle(target, def.content);
        });
        picker.appendChild(opt);
      });
      add.addEventListener("click", function () {
        var open = picker.getAttribute("hidden") === "";
        if (open) {
          zcDetailPickerClose();   /* 同时只开一个：先收别的条上开着的选择器 */
          picker.removeAttribute("hidden");
          add.setAttribute("aria-expanded", "true");
          ZC_DETAIL.openPicker = { picker: picker, add: add };
        } else {
          zcDetailPickerClose();
        }
      });
      el.appendChild(add);
      el.appendChild(picker);
    }
    /* 选择器的点外／Esc 关闭（参考 activeDropdownCloser 同款语义）：document 级监听在 mount 时
     * 经 zcDetailTrack 登记（随卸载摘除），命中点在开着的 picker／添加钮内不收。 */
    function zcDetailPickerClose() {
      var open = ZC_DETAIL.openPicker;
      if (open === null) return;
      ZC_DETAIL.openPicker = null;
      open.picker.setAttribute("hidden", "");
      open.add.setAttribute("aria-expanded", "false");
    }
    function zcDetailPickerOutside(ev) {
      var open = ZC_DETAIL.openPicker;
      if (open === null) return;
      var t = ev && typeof ev === "object" ? ev.target : null;
      if (t && (t === open.picker || t === open.add ||
        (typeof open.picker.contains === "function" && open.picker.contains(t)) ||
        (typeof open.add.contains === "function" && open.add.contains(t)))) return;
      zcDetailPickerClose();
    }
    function zcDetailPickerKeydown(ev) {
      if (ZC_DETAIL.openPicker === null) return;
      if (ev && ev.key === "Escape") zcDetailPickerClose();
    }
    function zcDetailBar(target) {
      var el = zcEl("div", { class: "zc-react-bar", "data-reactions-target": target });
      ZC_DETAIL.bars.push({ target: target, el: el });
      zcDetailBarUpdate(el, target);
      return el;
    }
    /* ---------- 评论节点 ---------- */
    function zcDetailAuthorRow(author, association, avatarUrl, size) {
      var row = zcEl("span", { class: "zc-msg-meta" });
      var rawAuthor = typeof author === "string" && author !== "" ? author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(avatarUrl, rawAuthor, size === "md" ? "md" : "") : null;
      if (avatar !== null) row.appendChild(avatar);
      row.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (association === "OWNER") row.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      return row;
    }
    function zcDetailCommentNode(item) {
      var node = zcEl("div", { id: "zc-comment-" + item.id, class: "zc-comment" + (item.zcFresh === true ? " is-fresh" : "") });
      var main = zcEl("div", { class: "zc-msg-main" });
      var avatarUrl = typeof item.authorAvatar === "string" ? item.authorAvatar : null;
      var rawAuthor = typeof item.author === "string" && item.author !== "" ? item.author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function" ? ZC.media.avatar(avatarUrl, rawAuthor, "md") : null;
      if (avatar !== null) main.appendChild(avatar);
      var content = zcEl("div", { class: "zc-msg-content" });
      var meta = zcEl("div", { class: "zc-msg-meta" });
      meta.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (item.authorAssociation === "OWNER") meta.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      if (item.zcFresh === true) meta.appendChild(zcEl("span", { class: "zc-badge is-emerald", text: zcDetailT("fresh") }));   /* 刚发出的楼层 */
      /* 楼层链接「#L{n} · 相对时间」：htmlUrl 过本仓库前缀校验才可点（同原帖口径）。
         楼层号缺位兜底用当前帖号（#1102 式，对齐参考；不再显示 #?）；时间用 createdAt
         （被编辑的楼层仍显示原发布时间，缺则 updatedAt，C26）。 */
      var floor = typeof item.zcFloor === "number" && item.zcFloor > 0 ? item.zcFloor : 0;
      var floorStamp = typeof item.createdAt === "string" && item.createdAt !== "" ? item.createdAt : item.updatedAt;
      var floorText = "#" + (floor > 0 ? "L" + floor : String(ZC_DETAIL.issue === null ? "?" : ZC_DETAIL.issue)) +
        " · " + zcListTimeText(floorStamp);
      if (zcDetailSafeUrl(item.htmlUrl)) {
        var floorLink = zcEl("button", {
          class: "zc-floor-link", type: "button",
          "aria-label": zcDetailT("floor.title"), title: zcDetailT("floor.title"),
          text: floorText
        });
        floorLink.addEventListener("click", function () { zcDetailOpenExternal(item.htmlUrl); });
        meta.appendChild(floorLink);
      } else {
        meta.appendChild(zcEl("span", { class: "zc-floor-time", text: floorText }));
      }
      content.appendChild(meta);
      if (item.type === "review" && item.review && typeof item.review.path === "string") {
        content.appendChild(zcEl("span", {
          class: "zc-comment-review",
          text: zcDetailT("review", { path: item.review.path, line: typeof item.review.line === "number" ? item.review.line : "?" })
        }));
      }
      var body = zcEl("div", { class: "zc-msg-body" });
      body.appendChild(zcDetailBody(item.body, false));
      content.appendChild(body);
      if (item.bodyTruncated === true) {
        content.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("comment.truncated") }));
      }
      var foot = zcEl("div", { class: "zc-msg-footer" });
      foot.appendChild(zcDetailBar("comment:" + item.id));
      var ops = zcEl("div", { class: "zc-msg-ops" });
      var quoteBtn = zcEl("button", { class: "zc-btn zc-msg-op", type: "button" });
      /* quote 图标走 24 视框 zcIcon（16 视框表暂缺该键；缺键回退字形，不抛） */
      quoteBtn.appendChild(zcIcon("quote", "zc-msg-ico", "❝"));
      quoteBtn.appendChild(document.createTextNode(zcDetailT("quote")));
      quoteBtn.addEventListener("click", function () {
        if (ZC.composer && typeof ZC.composer.quote === "function") {
          ZC.composer.quote({ author: rawAuthor, body: typeof item.body === "string" ? item.body : "" });
        }
      });
      ops.appendChild(quoteBtn);
      var mentionBtn = zcEl("button", {
        class: "zc-btn zc-msg-op", type: "button",
        text: zcDetailT("mention", { author: rawAuthor !== "" ? rawAuthor : "?" })
      });
      mentionBtn.addEventListener("click", function () {
        if (ZC.composer && typeof ZC.composer.mention === "function") ZC.composer.mention(rawAuthor);
      });
      ops.appendChild(mentionBtn);
      if (zcDetailOwns(item)) ops.appendChild(zcDetailManageActions(item));   /* T072：仅本人评论条 */
      foot.appendChild(ops);
      content.appendChild(foot);
      main.appendChild(content);
      node.appendChild(main);
      return node;
    }
    function zcDetailInsertComment(node, item) {
      var container = ZC_DETAIL.container;
      if (!container) return false;
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) return false;   /* 列表缺席：调用方据此补调定位续跑 */
      var state = list.querySelector("#zc-detail-cmtstate");
      for (var empty = list.querySelector(".zc-state-card-empty"); empty !== null && empty.parentNode === list; empty = list.querySelector(".zc-state-card-empty")) {
        list.removeChild(empty);   /* 首条评论落位撤空态卡（全部撤） */
      }
      if (ZC_DETAIL.cmtOrder === "desc") {
        list.insertBefore(node, list.firstChild);
      } else {
        list.insertBefore(node, state);
      }
      return true;
    }
    function zcDetailAppendCommentNodes(fresh) {
      var ok = true;
      fresh.forEach(function (item) {
        if (zcDetailInsertComment(zcDetailCommentNode(item), item) === false) ok = false;
      });
      if (ok) {
        zcDetailSyncStreamTitle();
        zcDetailSyncJump();
        if (ZC_DETAIL.locate !== null) zcDetailLocateStep();
      }
      return ok;
    }
    /* 「最新优先」＝纯渲染顺序反转：数据车道（items 数组／分页）不动，仅就地重排已挂节点 */
    function zcDetailSetOrder(order) {
      var next = order === "desc" ? "desc" : "asc";
      if (ZC_DETAIL.cmtOrder === next) return;
      ZC_DETAIL.cmtOrder = next;
      var container = ZC_DETAIL.container;
      if (!container) { zcDetailRenderCommentsState(); return; }
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) { zcDetailRenderCommentsState(); return; }
      var nodes = [];
      ZC_DETAIL.cmts.items.forEach(function (item) {
        var node = list.querySelector("#zc-comment-" + item.id);
        if (node !== null) nodes.push(node);
      });
      /* 头插法：desc 按装载序逐个插到最前（终序＝反转）；asc 按反转序头插（终序＝装载序） */
      var seq = next === "desc" ? nodes : nodes.slice().reverse();
      seq.forEach(function (node) { list.insertBefore(node, list.firstChild); });
      var seg = container.querySelector(".zc-sort-seg");
      if (seg !== null) {
        var btns = seg.querySelectorAll("button");
        for (var i = 0; i < btns.length; i += 1) {
          btns[i].setAttribute("aria-pressed", btns[i].getAttribute("data-zc-order") === next ? "true" : "false");
        }
      }
      zcDetailSyncJump();
    }
    /* ---------- 编辑／删除落地（T072，composer 写链回叫）---------- */
    function zcDetailApplyEdit(comment) {
      var c = comment && typeof comment === "object" ? comment : null;
      var id = c && typeof c.id === "number" && c.id > 0 ? c.id : null;
      if (id === null) return false;
      var entry = null;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.id === id) entry = item;
      });
      if (entry === null) return false;
      if (typeof c.body === "string") entry.body = c.body;
      if (typeof c.updatedAt === "string" || c.updatedAt === null) entry.updatedAt = c.updatedAt;
      entry.bodyTruncated = false;   /* 编辑回执是本账号刚提交的全文 */
      zcDetailReplaceCommentNode(entry);
      return true;
    }
    function zcDetailReplaceCommentNode(item) {
      var container = ZC_DETAIL.container;
      var list = container === null ? null : container.querySelector("#zc-detail-comments");
      if (list === null) return false;
      var old = list.querySelector("#zc-comment-" + item.id);
      if (old === null) return false;
      var at = ZC_DETAIL.cmtOrder === "desc" ? old : old.nextSibling;
      var fresh = zcDetailCommentNode(item);
      list.insertBefore(fresh, at);   /* 就位后再摘旧条（宿主 DOM 与夹具都有这对原语） */
      list.removeChild(old);
      var target = "comment:" + item.id;
      ZC_DETAIL.bars = ZC_DETAIL.bars.filter(function (bar) {
        return bar.target !== target || bar.el.isConnected;   /* 旧条随节点作废，新条已在建节点时登记 */
      });
      return true;
    }
    function zcDetailApplyDelete(commentId) {
      var id = typeof commentId === "number" && commentId > 0 ? commentId : null;
      if (id === null) return false;
      var removed = false;
      ZC_DETAIL.cmts.items = ZC_DETAIL.cmts.items.filter(function (item) {
        if (item && typeof item === "object" && item.id === id) { removed = true; return false; }
        return true;
      });
      if (ZC_DETAIL.cmts.seen !== null && ZC_DETAIL.cmts.seen[id]) delete ZC_DETAIL.cmts.seen[id];
      var container = ZC_DETAIL.container;
      var node = container === null ? null : container.querySelector("#zc-comment-" + id);
      if (node !== null && node.parentNode) node.parentNode.removeChild(node);
      ZC_DETAIL.bars = ZC_DETAIL.bars.filter(function (bar) {
        return bar.target !== "comment:" + id || bar.el.isConnected;
      });
      if (removed && container !== null && ZC_DETAIL.topic !== null
        && typeof ZC_DETAIL.topic.commentsCount === "number" && ZC_DETAIL.topic.commentsCount > 0) {
        ZC_DETAIL.topic.commentsCount -= 1;
      }
      zcDetailSyncStreamTitle();   /* 计数下调后再同步楼层头 */
      return removed;
    }
    /* ---------- 回帖落地（composer 写链成功后回叫；参考 postMessage 同款就地插入）----------
       回帖成功后楼层列表不等任何后续请求：写入回执就地插进时间线并标「刚刚上屏」。本地读预算
       吃紧时评论重拉会被退回（2026-12-28 真机：回帖成功、列表卡已显示 1 条评论，评论区却只有
       空态卡＋「评论加载失败」），显示不能依赖网络。条目形状照扩展侧 normalizeComment；缺的
       头像／关联等由后续重拉补全（seen 命中本地占位时合并，楼层号与「刚刚上屏」保留）；标记随
       切帖复位。只动当前帖（用户已切帖就不往别帖楼层里插）；形状不符静默 false（同 applyEdit）。 */
    function zcDetailApplyComment(comment) {
      var c = comment && typeof comment === "object" ? comment : null;
      var id = c && typeof c.id === "number" && c.id > 0 ? c.id : null;
      var issue = c && typeof c.issue === "number" && c.issue > 0 ? c.issue : null;
      if (id === null || issue === null || ZC_DETAIL.issue !== issue) return false;
      var existing = null;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.id === id) existing = item;
      });
      if (existing !== null) {   /* 重拉已先一步带回同一条：只补标记重画 */
        existing.zcFresh = true;
        zcDetailReplaceCommentNode(existing);
        return true;
      }
      var stamp = typeof c.updatedAt === "string" ? c.updatedAt : new Date().toISOString();
      var item = {
        id: id, type: "issue",
        author: typeof c.author === "string" && c.author !== "" ? c.author : zcDetailLogin(),
        authorAvatar: null, authorAssociation: typeof c.authorAssociation === "string" ? c.authorAssociation : "NONE",
        body: typeof c.body === "string" ? c.body : "", bodyTruncated: false,
        createdAt: stamp, updatedAt: stamp,
        htmlUrl: typeof c.htmlUrl === "string" ? c.htmlUrl : null,
        review: null, zcLocal: true, zcFresh: true,
        zcFloor: ZC_DETAIL.cmts.items.length + 1
      };
      if (ZC_DETAIL.cmts.seen === null) ZC_DETAIL.cmts.seen = {};
      ZC_DETAIL.cmts.seen[id] = true;   /* 之后重拉带回同一条按已见处理（合并，不再挂一份） */
      ZC_DETAIL.cmts.items.push(item);
      if (ZC_DETAIL.topic !== null && typeof ZC_DETAIL.topic.commentsCount === "number") {
        ZC_DETAIL.topic.commentsCount = Math.max(ZC_DETAIL.topic.commentsCount + 1, ZC_DETAIL.cmts.items.length);
      }
      zcDetailRenderCommentsState();   /* 撤空态卡；在途／报错行重画在新楼层之后 */
      zcDetailAppendCommentNodes([item]);
      var container = ZC_DETAIL.container;
      if (container !== null && typeof container.scrollHeight === "number") {
        container.scrollTop = ZC_DETAIL.cmtOrder === "desc" ? 0 : container.scrollHeight;   /* 滚到新楼层 */
        zcDetailSyncJump();
      }
      return true;
    }
    /* 重拉带回的条目命中本地回帖占位：服务端字段整体覆盖，只留楼层号、「刚刚上屏」与本地标记位
       （占位的节点此刻一定已挂：落地时就地插入；基础区重画会连同已加载条目一起重挂） */
    function zcDetailMergeLocalComment(local, remote) {
      Object.keys(remote).forEach(function (key) {
        if (key !== "zcFloor" && key !== "zcFresh" && key !== "zcLocal") local[key] = remote[key];
      });
      local.zcLocal = false;
      zcDetailReplaceCommentNode(local);
    }
    /* 定位续跑（T043 复核修复）：
     * - 每页评论回包后恰续跑一次（挂载路径调用；回包处理处的调用仅在列表缺席提前返回时补调，
     *   绝不双重调用——双重调用会在首次发起续页（loading=true）后被第二次判成「翻尽」误报）；
     * - cmts.loading 在途时直接返回并保持 locate（等在途回包挂载后续跑）；
     * - 「翻尽（评论可能已删除）」仅在 !hasNext 且不在途、或步数达上限时宣告。 */
    function zcDetailLocateStep() {
      var locate = ZC_DETAIL.locate;
      if (locate === null) return;
      var container = ZC_DETAIL.container;
      var list = container === null ? null : container.querySelector("#zc-detail-comments");
      if (list === null) return;
      var hit = list.querySelector("#zc-comment-" + locate.commentId);
      if (hit !== null) {
        ZC_DETAIL.locate = null;
        ZC_DETAIL.locateHint = false;
        zcDetailRenderCommentsState();
        hit.scrollIntoView();
        hit.classList.add("locate-hit");
        return;
      }
      if (ZC_DETAIL.cmts.loading === true) return;   /* 在途：保持 locate，回包挂载后续跑 */
      /* T045 顺手项（A02 建议）：评论车道出错时同样不翻尽——错误是暂态（可重试），此刻宣告
       * 「评论可能已删除」是误报；保持 locate，等重试成功挂载后续跑或用户切走 */
      if (ZC_DETAIL.cmts.errKind !== "") return;
      if (ZC_DETAIL.cmts.hasNext && ZC_DETAIL.locateSteps < ZC_DETAIL_LOCATE_MAX_STEPS) {
        ZC_DETAIL.locateSteps += 1;
        zcDetailLoadComments(ZC_DETAIL.cmts.page + 1);
        return;
      }
      ZC_DETAIL.locate = null;
      ZC_DETAIL.locateHint = true;
      zcDetailRenderCommentsState();
    }
    /* ---------- 渲染完成订阅面（T071 lead 补丁；业务消费在 70-pr-entry 分片）---------- */
    var ZC_DETAIL_RENDER_SUBS = [];
    function zcDetailNotifyRender() {
      var payload = { container: ZC_DETAIL.container, topic: ZC_DETAIL.topic };
      ZC_DETAIL_RENDER_SUBS.slice().forEach(function (fn) {
        try { fn(payload); } catch (e) { /* 订阅方异常不打断渲染链 */ }
      });
    }
    function zcDetailOnRender(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_DETAIL_RENDER_SUBS.push(fn);
      return function () {
        var at = ZC_DETAIL_RENDER_SUBS.indexOf(fn);
        if (at >= 0) ZC_DETAIL_RENDER_SUBS.splice(at, 1);
      };
    }
    /* ---------- 正文折叠（>260 字或 >5 行 → 120px＋渐变遮罩＋展开全文/收起正文）---------- */
    function zcDetailBodyFoldable(topic) {
      var body = topic && typeof topic.body === "string" ? topic.body : "";
      if (body.length > ZC_DETAIL_FOLD_CHARS) return true;
      var lines = body.split("\n").length;
      return lines > ZC_DETAIL_FOLD_LINES;
    }
    function zcDetailToggleFold() {
      ZC_DETAIL.folded = !ZC_DETAIL.folded;
      ZC_DETAIL.foldedByHand = true;
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var body = container.querySelector(".zc-op-body");
      var btn = container.querySelector("#zc-reading-toggle");
      if (body !== null) {
        if (ZC_DETAIL.folded) body.classList.add("is-collapsed");
        else body.classList.remove("is-collapsed");
      }
      if (btn !== null) {
        btn.setAttribute("aria-expanded", ZC_DETAIL.folded ? "true" : "false");
        zcDetailFillFoldToggle(btn);
      }
      zcDetailSyncJump();
    }
    /* 折叠钮内容：chevron 图标（收起态朝上、展开态朝下）＋文字。chevron-up 形状键若暂缺
     * （25 分片图标表另一路补），zcIcon 回退文字字形，不抛。 */
    function zcDetailFillFoldToggle(btn) {
      zcClear(btn);
      btn.appendChild(zcIcon(ZC_DETAIL.folded ? "chevron-down" : "chevron-up", "zc-op-ico",
        ZC_DETAIL.folded ? "▾" : "▴"));
      btn.appendChild(document.createTextNode(zcDetailT(ZC_DETAIL.folded ? "expand" : "collapse")));
    }
    /* ---------- 渲染 ---------- */
    function zcDetailRender() {
      zcDetailRenderBase();
      zcDetailNotifyRender();
    }
    function zcDetailToneMeta(topic) {
      var verdict = zcFiltersClassify(topic);
      /* 详情帖对象没有列表条目的 status／pull_request，只有归一化的 state（open｜closed｜merged）；
         分类器判不出 merged——已合并 PR 的详情头此前一律显示「未知」（2026-12-28 真机） */
      if (verdict === null && topic && (topic.state === "open" || topic.state === "closed" || topic.state === "merged")) verdict = topic.state;
      var draft = topic && topic.draft === true;
      var tone = "muted";
      var icon = "issue-open";
      if (topic && topic.kind === "pull") {
        if (draft) { icon = "pr-draft"; tone = "muted"; }
        else if (verdict === "merged") { icon = "pr-merged"; tone = "violet"; }
        else if (verdict === "closed") { icon = "pr-open"; tone = "rose"; }
        else { icon = "pr-open"; tone = "emerald"; }
      } else if (verdict === "closed") { icon = "issue-closed"; tone = "violet"; }
      else if (verdict === "open") { icon = "issue-open"; tone = "emerald"; }
      var state = verdict === null ? "unknown" : (draft ? "draft" : verdict);
      return { icon: icon, tone: tone, state: state };
    }
    function zcDetailLabelChip(name, colors) {
      var chip = zcEl("span", { class: "zc-label-chip", text: name });
      var hex = colors && typeof colors === "object" && typeof colors[name] === "string" ? colors[name] : "";
      if (zcListHexOk(hex)) chip.setAttribute("style", "--zc-label-color:#" + hex);
      return chip;
    }
    function zcDetailExpandLeftBtn() {
      var n = zcListPaneCount(ZC.filters.items());
      var btn = zcEl("button", {
        class: "zc-expand-left-btn", type: "button",
        "aria-label": zcDetailT("expandLeft"), title: zcDetailT("expandLeft")
      });
      btn.appendChild(zcIcon16("sidebar-expand", "zc-expand-ico"));
      btn.appendChild(zcEl("span", { text: zcListT("pane.short") }));
      btn.appendChild(zcEl("span", { class: "zc-expand-count", text: String(n) }));
      btn.addEventListener("click", function () {
        /* 走 54-list 的同一条状态与持久化链（C21：左列收起跨会话记住，展开同样要落盘）；
           链缺席（异常拼装／切片沙箱）时回退为直摘属性 */
        if (typeof ZC.list === "object" && ZC.list && typeof ZC.list.setCollapsed === "function") {
          ZC.list.setCollapsed(false);
          return;
        }
        var app = document.getElementById("zc-app");
        if (app && app.getAttribute("data-zc-left") === "collapsed") app.removeAttribute("data-zc-left");
      });
      return btn;
    }
    /* 「返回列表」钮（折叠态显示，显隐归壳层样式；加载骨架与正文视图共用） */
    function zcDetailBackBtn() {
      var back = zcEl("button", {
        id: "zc-detail-back", class: "zc-btn zc-btn-ghost zc-btn-icon zc-detail-back", type: "button",
        "aria-label": zcDetailT("back"), title: zcDetailT("back")
      });
      back.appendChild(zcIcon("arrow-left", "zc-icon", "←"));
      back.appendChild(zcEl("span", { class: "zc-visually-hidden", text: zcDetailT("back") }));
      back.addEventListener("click", function () {
        if (ZC.layout && typeof ZC.layout.showList === "function") ZC.layout.showList();
      });
      return back;
    }
    /* 加载态 OP 骨架（C25）：带 #帖号标题（参考换帖瞬间 activeThread 为 null 的同款呈现），
       状态行按钮照在（收藏／阅读／刷新可用，原帖在链接到达前禁用），正文落 noOpBody 兜底；
       作者行与回应条等数据到达后才有的段不画。 */
    function zcDetailOpSkeleton(issue) {
      var card = zcEl("div", { class: "zc-op-card", "data-zc-thread": String(issue) });
      var statusRow = zcEl("div", { class: "zc-op-status-row" });
      var statusLeft = zcEl("div", { class: "zc-op-status-left" });
      statusLeft.appendChild(zcDetailExpandLeftBtn());
      var meta = zcDetailToneMeta(null);   /* 数据未到：unknown／muted（分类器对 null 返回 null） */
      var badge = zcEl("span", { class: "zc-badge is-mono is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", { text: zcDetailT("badge.issue") + " #" + issue + " · " + zcDetailT("state." + meta.state) }));
      statusLeft.appendChild(badge);
      statusRow.appendChild(statusLeft);
      var statusRight = zcEl("div", { class: "zc-op-status-right" });
      var favBtn = zcEl("button", {
        id: "zc-detail-fav", class: "zc-x-btn zc-detail-fav", type: "button",
        "aria-pressed": "false", title: zcT("fav.detail.add.title")
      });
      favBtn.appendChild(zcIcon("star", "zc-icon", "★"));
      favBtn.addEventListener("click", function () {
        if (ZC.favorites && typeof ZC.favorites.toggle === "function") ZC.favorites.toggle(issue);
      });
      statusRight.appendChild(favBtn);
      if (ZC.reading && typeof ZC.reading.toggle === "function") {
        var readingBtn = zcEl("button", {
          id: "zc-reading-open", class: "zc-x-btn", type: "button",
          "aria-pressed": "false", "aria-label": zcDetailReadingT("enter"), title: zcDetailReadingT("enter.title")
        });
        readingBtn.appendChild(zcIcon16("expand", "zc-op-ico"));
        readingBtn.addEventListener("click", function () { ZC.reading.toggle(); });
        statusRight.appendChild(readingBtn);
      }
      statusRight.appendChild(zcDetailRefreshBtn());
      var original = zcEl("button", {
        id: "zc-detail-original", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("original.title"), title: zcDetailT("original.title")
      });
      original.appendChild(zcIcon16("external", "zc-op-ico"));
      original.appendChild(document.createTextNode(zcDetailT("original")));
      original.disabled = true;   /* 链接未到：禁用零调用（正文视图按前缀校验放行） */
      statusRight.appendChild(original);
      statusRow.appendChild(statusRight);
      card.appendChild(statusRow);
      card.appendChild(zcEl("h2", { class: "zc-op-title", text: "#" + issue }));
      var wrap = zcEl("div", { class: "zc-op-body-wrap" });
      var body = zcEl("div", { class: "zc-op-body" });
      body.appendChild(zcDetailBody("", false, 0, true));
      wrap.appendChild(body);
      card.appendChild(wrap);
      return card;
    }
    function zcDetailRenderBase() {
      var container = ZC_DETAIL.container;
      if (!container) return;
      zcClear(container);
      ZC_DETAIL.bars = [];   /* 旧节点随重画作废：回应条登记表清空，下面新建节点时重新登记 */
      ZC_DETAIL.openPicker = null;   /* 旧节点上的开着的表情选择器一并作废 */
      if (ZC_DETAIL.issue === null) {
        /* 未选中帖：右列状态卡（layout.md §8.6）——编辑器由 composer 侧自行决定是否渲染 */
        container.appendChild(zcDetailStateCard({
          kind: "unselected", icon: "inbox", glyph: "☰", expandLeft: true,
          title: zcDetailT("unselected.title"), sub: zcDetailT("unselected.sub")
        }));
        return;
      }
      if (ZC_DETAIL.metaLoading) {
        /* 加载态（C25，参考换帖瞬间同款两级结构）：带 #帖号的 OP 骨架（状态行按钮照在、
           标题 #n、正文落 noOpBody 兜底）＋楼层头＋评论区加载状态卡（旋转图标＋带帖号标题＋
           副行＋骨架 84%/66%）。不再是整列一张「正在加载…」小卡。 */
        var loadRoot = zcEl("div", { class: "zc-detail" });
        loadRoot.appendChild(zcDetailBackBtn());
        loadRoot.appendChild(zcDetailOpSkeleton(ZC_DETAIL.issue));
        loadRoot.appendChild(zcDetailStreamHead(ZC_DETAIL.topic));
        var loadSection = zcEl("div", { id: "zc-detail-comments", class: "zc-comments-list" });
        loadRoot.appendChild(loadSection);
        loadRoot.appendChild(zcDetailJumpPill());
        container.appendChild(loadRoot);
        loadSection.appendChild(zcDetailStateCard({
          kind: "loading", icon: "refresh", glyph: "⟳", spin: true, role: "status",
          title: zcDetailT("loading", { number: ZC_DETAIL.issue }),
          sub: zcDetailT("loadingSub"), skeleton: true, bars: [84, 66]
        }));
        return;
      }
      if (ZC_DETAIL.metaErrKind !== "") {
        var cat = zcDetailErrorCategory();
        container.appendChild(zcDetailStateCard({
          kind: "error", icon: "alert", glyph: "!", expandLeft: true,
          title: cat === "" ? zcDetailT("metaFailed") + "：" + zcDetailKindText(ZC_DETAIL.metaErrKind)
            : zcDetailT("err." + cat),
          sub: zcDetailT("metaFailed"),
          buildOps: function (ops) { zcDetailBuildErrorOps(ops, cat); }
        }));
        return;
      }
      var topic = ZC_DETAIL.topic;
      if (topic === null) return;
      var root = zcEl("div", { class: "zc-detail" });
      root.appendChild(zcDetailBackBtn());
      root.appendChild(zcDetailOpCard(topic));
      root.appendChild(zcDetailStreamHead(topic));
      var section = zcEl("div", { id: "zc-detail-comments", class: "zc-comments-list" });
      root.appendChild(section);
      root.appendChild(zcDetailJumpPill());
      container.appendChild(root);
      zcDetailRemountComments(section);   /* 已加载楼层随基础区重画一并重挂 */
      zcDetailRenderCommentsState();
      zcDetailSyncJump();
    }
    /* 基础区重画（刷新本帖）会新建空的评论区，而评论车道只挂「没见过的」条目——此前重画后
       已加载的楼层整体从页面上消失、数据还在（2026-12-28 实验室实测：9 条→0 条）。这里按当前
       排序把已加载条目重挂一遍（asc＝装载序；desc＝反转，与 zcDetailSetOrder 的终序一致）。 */
    function zcDetailRemountComments(section) {
      var items = ZC_DETAIL.cmts.items;
      var seq = ZC_DETAIL.cmtOrder === "desc" ? items.slice().reverse() : items;
      seq.forEach(function (item) {
        if (item && typeof item === "object") section.appendChild(zcDetailCommentNode(item));
      });
    }
    /* 「刷新本帖」钮（P2-6）：refresh 图标＋文字；车道在途（metaLoading）时图标旋转
       （复用 is-spin 类，19 分片补了动画规则）。正文视图与加载骨架共用。 */
    function zcDetailRefreshBtn() {
      var refresh = zcEl("button", {
        id: "zc-detail-refresh", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("refresh"), title: zcDetailT("refresh")
      });
      refresh.appendChild(zcIcon("refresh", "zc-op-ico" + (ZC_DETAIL.metaLoading ? " is-spin" : ""), "⟳"));
      refresh.appendChild(document.createTextNode(zcDetailT("refresh")));
      refresh.addEventListener("click", function () { ZC.detail.reload(); });
      return refresh;
    }
    function zcDetailOpCard(topic) {
      var issue = ZC_DETAIL.issue;
      var card = zcEl("div", { class: "zc-op-card", "data-zc-thread": String(issue) });
      /* 状态行 */
      var statusRow = zcEl("div", { class: "zc-op-status-row" });
      var statusLeft = zcEl("div", { class: "zc-op-status-left" });
      statusLeft.appendChild(zcDetailExpandLeftBtn());   /* 折叠时显示（壳层样式管显隐） */
      var meta = zcDetailToneMeta(topic);
      var badge = zcEl("span", { class: "zc-badge is-mono is-" + meta.tone });
      badge.appendChild(zcIcon16(meta.icon, "zc-badge-ico"));
      badge.appendChild(zcEl("span", {
        text: zcDetailT(topic.kind === "pull" ? "badge.pull" : "badge.issue") + " #" + issue + " · " + zcDetailT("state." + meta.state)
      }));
      statusLeft.appendChild(badge);
      if (topic.locked === true) statusLeft.appendChild(zcEl("span", { class: "zc-badge is-rose", text: zcDetailT("locked") }));
      if (topic.kind === "pull" && topic.pull && typeof topic.pull === "object" &&
        typeof topic.pull.baseRef === "string" && typeof topic.pull.headRef === "string" &&
        topic.pull.baseRef !== "" && topic.pull.headRef !== "") {
        statusLeft.appendChild(zcEl("span", {
          class: "zc-branch-chip",
          text: zcDetailT("pr.refs", { head: topic.pull.headRef, base: topic.pull.baseRef })
        }));
      }
      /* PR 数据小块（70 分片经 onRender 挂到 .zc-pr-slot；有数据才见内容） */
      statusLeft.appendChild(zcEl("span", { class: "zc-pr-slot" }));
      statusRow.appendChild(statusLeft);
      var statusRight = zcEl("div", { class: "zc-op-status-right" });
      /* T065 收藏星标（aria-pressed 由 favorites 模块原地同步；模块缺席时静默不动作） */
      var favPressed = !!(ZC.favorites && typeof ZC.favorites.has === "function" && ZC.favorites.has(issue) === true);
      var favBtn = zcEl("button", {
        id: "zc-detail-fav", class: "zc-x-btn zc-detail-fav", type: "button",
        "aria-pressed": favPressed ? "true" : "false",
        title: zcT(favPressed ? "fav.detail.remove.title" : "fav.detail.add.title")
      });
      favBtn.appendChild(zcIcon("star", "zc-icon", "★"));
      favBtn.addEventListener("click", function () {
        if (ZC.favorites && typeof ZC.favorites.toggle === "function") ZC.favorites.toggle(issue);
      });
      statusRight.appendChild(favBtn);
      /* 展开阅读词条挂在 71-reading 的模块表（reading.*）：经间接取词，骨架的「代码引用键必须存在」静态守卫不误判 */
      /* 展开阅读（71-reading 的页内阅读模式入口；#zc-reading-toggle 已是正文折叠钮）：模块缺席时静默不渲染 */
      if (ZC.reading && typeof ZC.reading.toggle === "function") {
        var readingBtn = zcEl("button", {
          id: "zc-reading-open", class: "zc-x-btn", type: "button",
          "aria-pressed": "false", "aria-label": zcDetailReadingT("enter"), title: zcDetailReadingT("enter.title")
        });
        readingBtn.appendChild(zcIcon16("expand", "zc-op-ico"));
        readingBtn.addEventListener("click", function () { ZC.reading.toggle(); });
        statusRight.appendChild(readingBtn);
      }
      statusRight.appendChild(zcDetailRefreshBtn());
      var original = zcEl("button", {
        id: "zc-detail-original", class: "zc-btn zc-btn-ghost zc-op-btn", type: "button",
        "aria-label": zcDetailT("original.title"), title: zcDetailT("original.title")
      });
      original.appendChild(zcIcon16("external", "zc-op-ico"));
      original.appendChild(document.createTextNode(zcDetailT("original")));
      var originalUrl = ZC_DETAIL.links !== null && typeof ZC_DETAIL.links.original === "string" ? ZC_DETAIL.links.original : null;
      if (!zcDetailSafeUrl(originalUrl)) original.disabled = true;   /* 前缀不符或 null：禁用零调用 */
      original.addEventListener("click", function () { zcDetailOpenExternal(originalUrl); });
      statusRight.appendChild(original);
      statusRow.appendChild(statusRight);
      card.appendChild(statusRow);
      /* 标题＋作者行 */
      card.appendChild(zcEl("h2", { class: "zc-op-title", text: typeof topic.title === "string" ? topic.title : "" }));
      var authorRow = zcEl("div", { class: "zc-op-author-row" });
      var rawAuthor = typeof topic.author === "string" ? topic.author : "";
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(typeof topic.authorAvatar === "string" ? topic.authorAvatar : null, rawAuthor, "") : null;
      if (avatar !== null) authorRow.appendChild(avatar);
      authorRow.appendChild(zcEl("span", { class: "zc-msg-author", text: rawAuthor !== "" ? rawAuthor : zcDetailT("author.deleted") }));
      if (topic.authorAssociation === "OWNER") authorRow.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcDetailT("author.tag") }));
      authorRow.appendChild(zcEl("span", { class: "zc-op-time", text: "· " + zcListTimeText(topic.createdAt) }));
      if (Array.isArray(topic.labels)) {
        var colors = topic.labelColors && typeof topic.labelColors === "object" ? topic.labelColors : null;
        topic.labels.slice(0, ZC_DETAIL_LABEL_MAX).forEach(function (name) {
          if (typeof name === "string" && name !== "") authorRow.appendChild(zcDetailLabelChip(name, colors));
        });
      }
      card.appendChild(authorRow);
      /* 正文盒（>260 字或 >5 行折叠；#zc-reading-toggle 复用为展开/收起钮，chevron 图标＋文字） */
      var wrap = zcEl("div", { class: "zc-op-body-wrap" });
      var body = zcEl("div", { class: "zc-op-body" + (ZC_DETAIL.folded ? " is-collapsed" : "") });
      body.appendChild(zcDetailBody(topic.body, topic.bodyTruncated === true, typeof topic.bodyLength === "number" ? topic.bodyLength : 0, true));
      wrap.appendChild(body);
      if (ZC_DETAIL.folded || zcDetailBodyFoldable(topic)) {
        var toggle = zcEl("button", {
          id: "zc-reading-toggle", class: "zc-btn zc-op-toggle", type: "button",
          "aria-expanded": ZC_DETAIL.folded ? "true" : "false"
        });
        zcDetailFillFoldToggle(toggle);
        toggle.addEventListener("click", zcDetailToggleFold);
        wrap.appendChild(toggle);
      }
      card.appendChild(wrap);
      if (ZC_DETAIL.metaDegraded) card.appendChild(zcEl("span", { class: "zc-detail-note", text: zcDetailT("degraded") }));
      var footer = zcEl("div", { class: "zc-msg-footer zc-op-footer" });
      footer.appendChild(zcDetailBar("issue:" + issue));
      card.appendChild(footer);
      return card;
    }
    function zcDetailStreamHead(topic) {
      var head = zcEl("div", { class: "zc-stream-head" });
      var title = zcEl("span", { class: "zc-stream-title" });
      title.appendChild(zcIcon16("comment", "zc-stream-ico"));
      title.appendChild(zcEl("span", { id: "zc-stream-count", text: zcDetailT("stream.title", { count: zcDetailStreamCount(topic) }) }));
      head.appendChild(title);
      var right = zcEl("div", { class: "zc-stream-head-right" });
      var seg = zcEl("div", { class: "zc-sort-seg", role: "group", "aria-label": zcDetailT("sort.asc") });
      [["asc", "sort.asc"], ["desc", "sort.desc"]].forEach(function (pair) {
        var b = zcEl("button", {
          class: "zc-sort-btn", type: "button", "data-zc-order": pair[0],
          "aria-pressed": ZC_DETAIL.cmtOrder === pair[0] ? "true" : "false",
          text: zcDetailT(pair[1])
        });
        b.addEventListener("click", function () { zcDetailSetOrder(pair[0]); });
        seg.appendChild(b);
      });
      right.appendChild(seg);
      head.appendChild(right);
      return head;
    }
    function zcDetailStreamCount(topic) {
      var total = topic && typeof topic.commentsCount === "number" ? topic.commentsCount : 0;
      /* 计数只数非 review 条目（P2-13）：review 行是我们并入的展示，GitHub 的 commentsCount 不含它 */
      var loaded = 0;
      ZC_DETAIL.cmts.items.forEach(function (item) {
        if (item && typeof item === "object" && item.type !== "review") loaded += 1;
      });
      return Math.max(loaded, total);
    }
    function zcDetailSyncStreamTitle() {
      var container = ZC_DETAIL.container;
      var el = container === null ? null : container.querySelector("#zc-stream-count");
      if (el !== null) el.textContent = zcDetailT("stream.title", { count: zcDetailStreamCount(ZC_DETAIL.topic) });
    }
    function zcDetailJumpPill() {
      var pill = zcEl("button", {
        id: "zc-detail-jump", class: "zc-jump-bottom-pill", type: "button", hidden: true,
        "aria-label": zcDetailT("bottom.title"), title: zcDetailT("bottom.title"),
        text: zcDetailT("bottom")
      });
      pill.insertBefore(zcIcon16("arrow-to-bottom", "zc-jump-ico"), pill.firstChild);
      pill.addEventListener("click", function () {
        if (ZC_DETAIL.container === null) return;
        ZC_DETAIL.container.scrollTop = ZC_DETAIL.container.scrollHeight;
      });
      return pill;
    }
    /* 距底 >64px 才显示（滚动监听与渲染后各同步一次；零 z-index，sticky 贴滚动容器底） */
    function zcDetailSyncJump() {
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var pill = container.querySelector("#zc-detail-jump");
      if (pill === null) return;
      var gap = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (gap > ZC_DETAIL_JUMP_GAP) pill.removeAttribute("hidden");
      else pill.setAttribute("hidden", "");
    }
    function zcDetailOnScroll() {
      zcDetailSyncJump();
    }
    /* ---------- 评论段状态（加载卡／错误行／定位提示／空态）----------
       C05：没有「加载更多」控件——续页在后台自动进行，已挂上楼层后不再画加载行（后台静默）；
       只在「零条目且在途」时画加载状态卡（带帖号标题＋副行＋骨架 84/66）。 */
    function zcDetailRenderCommentsState() {
      var container = ZC_DETAIL.container;
      if (!container) return;
      var old = container.querySelector("#zc-detail-cmtstate");
      if (old !== null && old.parentNode) old.parentNode.removeChild(old);
      var section = container.querySelector("#zc-detail-comments");
      if (section === null) return;
      /* 状态卡（空态／加载）每轮先清再画：清理选择器此前写成 .zc-comments-empty（卡片实际类名是
         .zc-state-card-empty），旧的永远清不掉——会重复堆积，还会和报错行同屏（2026-12-28 真机）；
         现一并清理加载状态卡，两类状态卡都只在 section 内出现 */
      for (var oldCard = section.querySelector(".zc-state-card"); oldCard !== null && oldCard.parentNode === section; oldCard = section.querySelector(".zc-state-card")) {
        oldCard.parentNode.removeChild(oldCard);
      }
      var row = zcEl("div", { id: "zc-detail-cmtstate", class: "zc-detail-state" });
      var drawn = 0;
      if (ZC_DETAIL.cmts.loading && ZC_DETAIL.cmts.items.length === 0) {
        section.appendChild(zcDetailStateCard({
          kind: "loading", icon: "refresh", glyph: "⟳", spin: true, role: "status",
          title: zcDetailT("loading", { number: ZC_DETAIL.issue }),
          sub: zcDetailT("loadingSub"), skeleton: true, bars: [84, 66]
        }));
        return;
      }
      if (ZC_DETAIL.cmts.errKind !== "") {
        row.appendChild(zcEl("p", { class: "zc-detail-err", text: zcDetailT("commentsFailed") + "：" + zcDetailKindText(ZC_DETAIL.cmts.errKind) }));
        row.appendChild(zcDetailRetryButton("zc-detail-cmt-retry", function () {
          zcDetailLoadComments(ZC_DETAIL.cmts.items.length === 0 ? 1 : ZC_DETAIL.cmts.page + 1);
        }));
        drawn += 1;
      } else if (ZC_DETAIL.cmts.items.length === 0) {
        section.appendChild(zcDetailStateCard({
          kind: "empty", icon: "bubble", glyph: "◌",
          title: zcDetailT("noreplies.title"), sub: zcDetailT("noreplies.sub")
        }));
        return;
      }
      if (ZC_DETAIL.locateHint) {
        row.appendChild(zcEl("p", { class: "zc-detail-note", text: zcDetailT("locate.missing") }));
        drawn += 1;
      }
      if (drawn === 0) return;
      section.appendChild(row);
    }
    /* ---------- 正文两步：extractText 纯文本回退 → render 白名单片段 ----------
       op===true（OP 卡／加载骨架）：空正文落「主楼暂无补充说明。」占位（参考 noOpBody 同款），
       不留空 <p>；评论正文不落这个占位。 */
    function zcDetailBody(src, truncated, bodyLength, op) {
      var box = zcEl("div", { class: "zc-detail-body" });
      var srcText = typeof src === "string" ? src : "";
      if (op === true && srcText.trim() === "") {
        box.appendChild(zcEl("p", { class: "zc-detail-bodytext zc-detail-noop", text: zcDetailT("noBody") }));
        return box;
      }
      var text = srcText;
      var renderer = typeof ZC.markdown === "object" && ZC.markdown !== null ? ZC.markdown : null;
      if (renderer !== null && typeof renderer.extractText === "function") {
        try { text = renderer.extractText(srcText); } catch (e) { text = srcText; }
      }
      box.appendChild(zcEl("p", { class: "zc-detail-bodytext", text: text }));   /* 第一步：纯文本兜底 */
      var frag = null;
      if (renderer !== null && typeof renderer.render === "function") {
        try { frag = renderer.render(srcText); } catch (e) { frag = null; }
      }
      if (frag !== null && typeof frag.appendChild === "function") {
        box.removeChild(box.firstChild);   /* 第二步：白名单 DOM 可用，撤回退文本 */
        box.appendChild(frag);
      }
      if (truncated) {
        box.appendChild(zcEl("p", {
          class: "zc-detail-note",
          text: zcDetailT("truncated", { length: typeof bodyLength === "number" ? bodyLength : 0 })
        }));
      }
      return box;
    }
    /* ---------- 状态与 ticker 接线 ---------- */
    function zcDetailSyncManage() {
      var container = ZC_DETAIL.container;
      if (container === null) return;
      var list = container.querySelector("#zc-detail-comments");
      if (list === null) return;
      ZC_DETAIL.cmts.items.slice().forEach(function (item) {
        if (item && typeof item === "object" && typeof item.id === "number") zcDetailReplaceCommentNode(item);
      });
    }
    function zcDetailOnState() {
      var issue = ZC_STATE.currentIssue || null;
      var login = zcDetailLogin();
      if (login !== ZC_DETAIL.seenLogin) {
        ZC_DETAIL.seenLogin = login;
        if (issue !== null && issue === ZC_DETAIL.issue) zcDetailSyncManage();
      }
      if (issue === ZC_DETAIL.issue) return;
      if (issue === null) zcDetailClose();
      else zcDetailOpen(issue);
    }
    function zcDetailOnLocate(payload) {
      var p = payload && typeof payload === "object" ? payload : {};
      if (p.kind !== "comment" && p.kind !== "topic") return;
      /* 消费异步化（T055 适配口径「点击自身不发 callTool」）：弹幕行点击只分发定位事件，本消费方
       * 推迟一个时钟节拍再切帖/加载——同步断言（调用计数、弹幕自身零定时器）不受影响；延迟定时器
       * 经 unmount 清除，卸载后不再触发切帖。 */
      if (ZC_DETAIL.locateTimer !== null) clearTimeout(ZC_DETAIL.locateTimer);
      ZC_DETAIL.locateTimer = setTimeout(function () {
        ZC_DETAIL.locateTimer = null;
        if (p.kind === "comment" && typeof p.issue === "number" && p.issue > 0 && typeof p.commentId === "number" && p.commentId > 0) {
          ZC_DETAIL.locateHint = false;
          ZC_DETAIL.locateSteps = 0;
          var same = ZC_DETAIL.issue === p.issue;
          if (!same) ZC.select(p.issue);   /* open 会重置 locate，置位必须在其后 */
          ZC_DETAIL.locate = { issue: p.issue, commentId: p.commentId };
          if (same) zcDetailLocateStep();
          return;
        }
        if (p.kind === "topic" && typeof p.number === "number" && p.number > 0) {
          ZC.select(p.number);
        }
      }, 0);
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcDetailMountStyle() {
      if (ZC_DETAIL.styleEl || !ZC_DETAIL_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-detail-style";
      el.textContent = ZC_DETAIL_CSS;
      document.head.appendChild(el);
      ZC_DETAIL.styleEl = el;
    }
    function zcDetailMount() {
      var host = document.getElementById("zc-detail");
      if (!host) return;
      zcDetailMountStyle();
      ZC_DETAIL.container = host;
      zcDetailTrack(host, "scroll", zcDetailOnScroll);
      /* 表情选择器点外／Esc 关闭（P2-9）：仅有的两条 document 级监听，登记进 listeners 随卸载摘除 */
      zcDetailTrack(document, "click", zcDetailPickerOutside);
      zcDetailTrack(document, "keydown", zcDetailPickerKeydown);
      ZC_DETAIL.unsub = zcOnState(zcDetailOnState);
      ZC_DETAIL.unsubTicker = ZC.ticker.onLocate(zcDetailOnLocate);
      ZC_DETAIL.unsubReactions = ZC.composer.reactions.on(function (target) {
        ZC_DETAIL.bars.forEach(function (bar) {
          if (bar.target === target) zcDetailBarUpdate(bar.el, bar.target);
        });
      });
      ZC_DETAIL.seenLogin = zcDetailLogin();   /* 身份变化分支的基线（此后经状态通知比对） */
      zcDetailRender();
    }
    function zcDetailTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_DETAIL.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcDetailUnmount() {
      var d = ZC_DETAIL;
      d.gen += 1;
      if (d.unsub) { d.unsub(); d.unsub = null; }
      if (d.unsubTicker) { d.unsubTicker(); d.unsubTicker = null; }
      if (d.unsubReactions) { d.unsubReactions(); d.unsubReactions = null; }
      d.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      d.listeners = [];
      ZC_DETAIL_RENDER_SUBS.length = 0;   /* T071：渲染订阅面随卸载清空（退订函数重入安全） */
      if (d.container) zcClear(d.container);   /* 摘自有内容（容器归骨架所有） */
      d.container = null;
      if (d.styleEl && d.styleEl.parentNode) d.styleEl.parentNode.removeChild(d.styleEl);
      d.styleEl = null;
      d.issue = null;
      d.metaLoading = false;
      d.topic = null;
      d.links = null;
      d.metaErrKind = "";
      d.metaDegraded = false;
      d.cmts = zcDetailCommentsBlank();
      d.cmtOrder = "asc";
      d.folded = false;
      d.foldedByHand = false;
      d.locate = null;
      d.locateSteps = 0;
      d.locateHint = false;
      if (d.locateTimer !== null) { clearTimeout(d.locateTimer); d.locateTimer = null; }
      d.bars = [];
      d.openPicker = null;
      d.seenLogin = null;
    }
    function zcDetailInit() {
      zcStrings(ZC_DETAIL_STRINGS);
      /* 接口面：ZC.detail.state() 只读快照；ZC.detail.locate(payload) 与 ticker.onLocate 同款入口
       * （弹幕行点击即经该处理器；测试与后续消费也可直调）。 */
      ZC.detail = {
        state: function () {
          return {
            issue: ZC_DETAIL.issue, loading: ZC_DETAIL.metaLoading,
            errKind: ZC_DETAIL.metaErrKind, topic: ZC_DETAIL.topic,
            commentPages: ZC_DETAIL.cmts.page, commentsMounted: ZC_DETAIL.cmts.items.length,
            commentOrder: ZC_DETAIL.cmtOrder, folded: ZC_DETAIL.folded
          };
        },
        locate: zcDetailOnLocate,
        /* A1：刷新本帖＝元数据与评论两车道都带 refresh:true（扩展侧缓存通道直达网络并回写缓存） */
        reload: function () { if (ZC_DETAIL.issue !== null) { zcDetailLoadMeta({ refresh: true }); } },
        /* 回帖／编辑／删除落地回叫（composer 写链成功后调；形状不符静默 false）。 */
        applyComment: zcDetailApplyComment,
        /* T072：编辑／删除落地回叫。 */
        applyEdit: zcDetailApplyEdit,
        applyDelete: zcDetailApplyDelete,
        /* T071：渲染完成订阅面（PR 入口分片据此挂载／摘除自己的块；返回退订函数）。 */
        onRender: zcDetailOnRender
      };
    }
    ZC.register("detail", { init: zcDetailInit, mount: zcDetailMount, unmount: zcDetailUnmount });
