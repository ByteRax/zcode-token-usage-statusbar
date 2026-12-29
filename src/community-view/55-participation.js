    /* ---------- 我的参与（T064；specs/community.md §7「登录后分开本人创建、评论和提及」）----------
       工具栏「我的参与」入口（52-chrome 建 #zc-mine-btn，点击汇到本模块 zcMineToggle）展开一块
       面板（#zc-mine，插在筛选区与双轨动态之间）：三个分页签（我创建的／我评论的／提到我的，
       对应工具 kind created/commented/mentioned）＋分页（上一页／下一页）＋手动刷新（无周期轮询）。
       数据全部经 community_participation 工具（契约 §6.2 增补）：扩展侧未登录回 not_connected——
       面板整块显示「登录后可查看」提示与「连接」入口（ZC.composer.connect(null)，与发布链同一条
       gh 优先＋自动设备码流程；composer 缺席的切片沙箱退回 ZC.api.login("connect") 直连），
       零列表请求；连接成功自动重读。切分页签由扩展侧 participation 车道换代（迟到旧签回包 cancelled，这里
       静默忽略），本地另有 epoch 守卫双保险；翻页不换代。
       账号切换：每次取数先读一次 community_status（零 gh）核对 identityKey——变化即清空条目回
       第 1 页重新读取（另一账号的数据绝不残留）；断开连接后下一次取数落 guest 提示。
       列表项是 button，点击 ZC.select(number) 走既有选中链（详情模块按状态取数，折叠态自动翻窗格）。
       纯度：无定时器、无存储接口、动态文本一律 textContent；unmount 摘面板／样式／监听／订阅并
       复位状态（重挂后回到未展开，不残留上一会话数据）。文案走本模块本地表（mine.* 前缀）。 */
    var ZC_MINE = {
      open: false, kind: "created", page: 1,
      phase: "idle",            /* idle | loading | ready | empty | guest | error */
      items: [], hasNext: false, totalPages: null, totalCount: null,
      errorCode: "", errorKind: "", retryText: null,
      identity: null, connecting: false, epoch: 0,
      section: null, unsub: null, styleEl: null, listeners: []
    };
    var ZC_MINE_PER_PAGE = 50;
    var ZC_MINE_TABS = [
      ["created", "tab.created"],
      ["commented", "tab.commented"],
      ["mentioned", "tab.mentioned"]
    ];
    var ZC_MINE_STRINGS = {
      zh: {
        "mine.open": "我的参与",
        "mine.open.title": "查看我在本仓库创建、评论与被提及的话题",
        "mine.close": "关闭",
        "mine.tab.created": "我创建的",
        "mine.tab.commented": "我评论的",
        "mine.tab.mentioned": "提到我的",
        "mine.refresh": "刷新",
        "mine.loading": "正在加载…",
        "mine.empty": "这个分类下暂时没有内容",
        "mine.guest": "登录后可查看你的参与",
        "mine.guest.connect": "连接 GitHub",
        "mine.guest.connecting": "连接中…",
        "mine.prev": "上一页",
        "mine.next": "下一页",
        "mine.page.info": "第 {page} 页",
        "mine.page.infoTotal": "第 {page} / {total} 页",
        "mine.retry": "重试",
        "mine.locate": "打开这个话题的详情",
        "mine.author.tag": "作者",
        "mine.error.offline": "网络不可用，稍后重试",
        "mine.error.limited": "已限流，请稍后再试",
        "mine.error.permission": "无访问权限，请检查登录状态",
        "mine.error.server": "服务端错误，稍后重试",
        "mine.error.client": "请求未通过校验",
        "mine.error.not_found": "内容不存在或已删除",
        "mine.error.bad_json": "响应格式错误",
        "mine.error.unknown": "出了点问题，请重试",
        "mine.error.login": "本机 gh 未登录，可点「连接 GitHub」用浏览器授权",
        "mine.error.gh": "未找到 gh 命令行，可改用浏览器授权登录",
        "mine.error.oauth": "GitHub 授权未完成或已取消。",
        "mine.error.connect": "连接未成功，请稍后重试",
        "mine.kind.issue": "话题",
        "mine.kind.pull": "PR",
        "mine.state.open": "Open",
        "mine.state.closed": "Closed",
        "mine.state.merged": "Merged",
        "mine.state.unknown": "未知",
        "mine.comments": "评论 {count}",
        "mine.time.now": "刚刚",
        "mine.time.min": "{n} 分钟前",
        "mine.time.hour": "{n} 小时前",
        "mine.time.day": "{n} 天前"
      },
      en: {
        "mine.open": "My participation",
        "mine.open.title": "See topics you created, commented on, or were mentioned in",
        "mine.close": "Close",
        "mine.tab.created": "Created by me",
        "mine.tab.commented": "Commented by me",
        "mine.tab.mentioned": "Mentioned me",
        "mine.refresh": "Refresh",
        "mine.loading": "Loading…",
        "mine.empty": "Nothing in this tab yet",
        "mine.guest": "Sign in to see your participation",
        "mine.guest.connect": "Connect GitHub",
        "mine.guest.connecting": "Connecting…",
        "mine.prev": "Previous page",
        "mine.next": "Next page",
        "mine.page.info": "Page {page}",
        "mine.page.infoTotal": "Page {page} / {total}",
        "mine.retry": "Retry",
        "mine.locate": "Open this topic in the list",
        "mine.author.tag": "Author",
        "mine.error.offline": "Network unavailable, try again later",
        "mine.error.limited": "Rate limited, try again later",
        "mine.error.permission": "No access permission, check your login",
        "mine.error.server": "Server error, try again later",
        "mine.error.client": "Request rejected",
        "mine.error.not_found": "Not found or deleted",
        "mine.error.bad_json": "Malformed response",
        "mine.error.unknown": "Something went wrong, try again",
        "mine.error.login": "gh is not signed in on this machine; use the Connect GitHub button to sign in via browser",
        "mine.error.gh": "gh CLI not found; use browser sign-in instead",
        "mine.error.oauth": "GitHub authorization was not completed or was cancelled.",
        "mine.error.connect": "Could not connect; try again later",
        "mine.kind.issue": "Topic",
        "mine.kind.pull": "PR",
        "mine.state.open": "Open",
        "mine.state.closed": "Closed",
        "mine.state.merged": "Merged",
        "mine.state.unknown": "Unknown",
        "mine.comments": "{count} comments",
        "mine.time.now": "Just now",
        "mine.time.min": "{n}m ago",
        "mine.time.hour": "{n}h ago",
        "mine.time.day": "{n}d ago"
      }
    };
    function zcMineT(key, vars) {
      return zcT("mine." + key, vars);
    }
    function zcMineTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_MINE.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 相对时间：<50 秒归「刚刚」、1 小时内按分钟、1 天内按小时、更早一律按天（天数无上限；
       与 54 分片 zcListTimeText 同档位，本地实现不跨模块借函数） */
    function zcMineTimeText(iso) {
      if (typeof iso !== "string" || iso === "") return "";
      var time = Date.parse(iso);
      if (Number.isNaN(time)) return "";
      var diff = Date.now() - time;
      if (diff < 0) diff = 0;
      if (diff < 50000) return zcMineT("time.now");
      if (diff < 3600000) return zcMineT("time.min", { n: Math.max(1, Math.floor(diff / 60000)) });
      if (diff < 86400000) return zcMineT("time.hour", { n: Math.floor(diff / 3600000) });
      return zcMineT("time.day", { n: Math.max(1, Math.floor(diff / 86400000)) });
    }
    function zcMineErrorText() {
      /* 限流优先用读链带回的恢复时刻文案（zh/en 按当前语言取），无回退再走 kind 词条表 */
      if (ZC_MINE.errorKind === "limited" && ZC_MINE.retryText) {
        var row = ZC_MINE.retryText[ZC_STATE.lang === "en" ? "en" : "zh"];
        if (typeof row === "string" && row !== "") return row;
      }
      var mapped = zcMineT("error." + (ZC_MINE.errorKind || ""), {});
      if (ZC_MINE.errorKind && mapped !== "mine.error." + ZC_MINE.errorKind) return mapped;
      return zcMineT("error.unknown");
    }
    /* ---------- 卡片：全 textContent，点击走既有选中链 ---------- */
    function zcMineVerdict(item) {
      var isPull = !!(item && item.pull_request && typeof item.pull_request === "object");
      var state = item && item.state === "open" ? "open" : (item && item.state === "closed" ? "closed" : "unknown");
      if (isPull && state === "closed" && typeof item.pull_request.merged_at === "string" && item.pull_request.merged_at !== "") state = "merged";
      return { kind: isPull ? "pull" : "issue", state: state };
    }
    function zcMineCard(item) {
      var number = item && typeof item.number === "number" && item.number > 0 && item.number % 1 === 0 ? item.number : 0;
      var verdict = zcMineVerdict(item);
      var author = item && typeof item.user === "string" && item.user !== "" ? item.user : "—";
      var rawAuthor = item && typeof item.user === "string" ? item.user : "";
      var tone = verdict.state === "open" || verdict.state === "merged" ? verdict.state : "muted";
      var card = zcEl("button", { id: "zc-mine-card-" + number, class: "zc-mine-card", type: "button", "aria-label": zcMineT("locate") });
      var head = zcEl("span", { class: "zc-mine-card-head" });
      var avatar = ZC.media && typeof ZC.media.avatar === "function"
        ? ZC.media.avatar(item && typeof item.userAvatar === "string" ? item.userAvatar : null, rawAuthor, "") : null;
      if (avatar !== null) head.appendChild(avatar);
      head.appendChild(zcEl("span", { class: "zc-mine-card-num", text: "#" + number }));
      head.appendChild(zcEl("span", {
        class: "zc-badge is-" + tone + " zc-mine-card-badge zc-mine-card-badge-" + (verdict.state === "open" || verdict.state === "merged" ? verdict.state : "unknown"),
        text: zcMineT("kind." + verdict.kind) + " · " + zcMineT("state." + verdict.state)
      }));
      if (item && item.authorAssociation === "OWNER") {
        head.appendChild(zcEl("span", { class: "zc-badge is-owner", text: zcMineT("author.tag") }));
      }
      card.appendChild(head);
      card.appendChild(zcEl("span", { class: "zc-mine-card-title", text: item && typeof item.title === "string" ? item.title : "" }));
      card.appendChild(zcEl("span", { class: "zc-mine-card-meta" }, [
        zcEl("span", { text: author }),
        zcEl("span", { text: zcMineTimeText(item && item.updated_at) }),
        zcEl("span", { text: zcMineT("comments", { count: item && typeof item.comments === "number" ? item.comments : 0 }) })
      ]));
      zcMineTrack(card, "click", function () {
        if (typeof ZC.select === "function" && number > 0) ZC.select(number);
      });
      return card;
    }
    /* ---------- 渲染 ---------- */
    function zcMineTabButton(kind, key) {
      var tab = zcEl("button", {
        id: "zc-mine-tab-" + kind, class: "zc-mine-tab", type: "button",
        "aria-pressed": ZC_MINE.kind === kind ? "true" : "false"
      }, [document.createTextNode(zcMineT(key))]);
      zcMineTrack(tab, "click", function () { zcMineSetTab(kind); });
      return tab;
    }
    function zcMinePagerButton(id, key, disabled, fn) {
      var btn = zcEl("button", {
        id: id, class: "zc-btn zc-btn-ghost zc-btn-icon zc-mine-pager-btn", type: "button",
        "aria-label": zcMineT(key), title: zcMineT(key)
      });
      btn.appendChild(zcIcon(key === "prev" ? "chevron-left" : "chevron-right", "zc-icon", key === "prev" ? "‹" : "›"));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT(key) }));
      if (disabled) btn.disabled = true;
      zcMineTrack(btn, "click", fn);
      return btn;
    }
    function zcMineBody() {
      var box = zcEl("div", { class: "zc-mine-body" });
      if (ZC_MINE.phase === "guest") {
        var guest = zcEl("div", { class: "zc-mine-guest" });
        guest.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("guest") }));
        var connect = zcEl("button", { id: "zc-mine-connect", class: "zc-btn zc-btn-primary", type: "button" },
          [document.createTextNode(ZC_MINE.connecting ? zcMineT("guest.connecting") : zcMineT("guest.connect"))]);
        if (ZC_MINE.connecting) connect.disabled = true;
        zcMineTrack(connect, "click", zcMineConnect);
        guest.appendChild(connect);
        if (ZC_MINE.errorCode !== "" && ZC_MINE.phase === "guest") {
          guest.appendChild(zcEl("p", { class: "zc-mine-note zc-mine-note-error", text: zcMineErrorText() }));
        }
        box.appendChild(guest);
        return box;
      }
      if (ZC_MINE.phase === "loading") {
        box.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("loading") }));
        return box;
      }
      if (ZC_MINE.phase === "error") {
        box.appendChild(zcEl("p", { class: "zc-mine-note zc-mine-note-error", text: zcMineErrorText() }));
        var retry = zcEl("button", { id: "zc-mine-retry", class: "zc-btn", type: "button" }, [document.createTextNode(zcMineT("retry"))]);
        zcMineTrack(retry, "click", function () { zcMineEnsure(false); });
        box.appendChild(retry);
        return box;
      }
      if (ZC_MINE.phase === "empty") {
        box.appendChild(zcEl("p", { class: "zc-mine-note", text: zcMineT("empty") }));
        return box;
      }
      var list = zcEl("div", { class: "zc-mine-list" });
      ZC_MINE.items.forEach(function (item) { list.appendChild(zcMineCard(item)); });
      box.appendChild(list);
      return box;
    }
    function zcMineRender() {
      var section = ZC_MINE.section;
      if (!section) return;
      zcClear(section);
      var head = zcEl("div", { class: "zc-mine-head" });
      head.appendChild(zcEl("span", { class: "zc-mine-title", text: zcMineT("open") }));
      ZC_MINE_TABS.forEach(function (tab) { head.appendChild(zcMineTabButton(tab[0], tab[1])); });
      var refresh = zcEl("button", { id: "zc-mine-refresh", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcMineT("refresh"), title: zcMineT("refresh") });
      refresh.appendChild(zcIcon("refresh", "zc-icon", "↻"));
      refresh.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT("refresh") }));
      zcMineTrack(refresh, "click", function () { zcMineEnsure(true); });
      head.appendChild(refresh);
      var close = zcEl("button", { id: "zc-mine-close", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcMineT("close"), title: zcMineT("close") });
      close.appendChild(zcIcon("close", "zc-icon", "×"));
      close.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcMineT("close") }));
      zcMineTrack(close, "click", zcMineClose);
      head.appendChild(close);
      section.appendChild(head);
      section.appendChild(zcMineBody());
      if (ZC_MINE.phase === "ready" || ZC_MINE.phase === "empty") {
        var pager = zcEl("div", { class: "zc-mine-pager" });
        pager.appendChild(zcMinePagerButton("zc-mine-prev", "prev", ZC_MINE.page <= 1, function () { zcMinePage(-1); }));
        pager.appendChild(zcEl("span", {
          id: "zc-mine-pageinfo", class: "zc-mine-pageinfo",
          text: typeof ZC_MINE.totalPages === "number" && ZC_MINE.totalPages > 0
            ? zcMineT("page.infoTotal", { page: ZC_MINE.page, total: ZC_MINE.totalPages })
            : zcMineT("page.info", { page: ZC_MINE.page })
        }));
        pager.appendChild(zcMinePagerButton("zc-mine-next", "next", ZC_MINE.hasNext !== true, function () { zcMinePage(1); }));
        section.appendChild(pager);
      }
    }
    /* ---------- 取数（community_status 核对身份 → community_participation）---------- */
    function zcMineFail(epoch, code, kind, retryText) {
      if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;
      ZC_MINE.errorCode = String(code || "");
      ZC_MINE.errorKind = String(kind || "");
      ZC_MINE.retryText = retryText && typeof retryText === "object" ? retryText : null;
      ZC_MINE.phase = "error";
      zcMineRender();
    }
    function zcMineLoad(epoch, refresh) {
      var input = { kind: ZC_MINE.kind, page: ZC_MINE.page, perPage: ZC_MINE_PER_PAGE };
      if (refresh) input.refresh = true;
      var pending;
      try { pending = ZC.api.call("community_participation", input); } catch (e) {
        zcMineFail(epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;   /* 迟到／面板已关：静默丢弃 */
        if (res && res.ok && res.data) {
          var data = res.data;
          ZC_MINE.items = Array.isArray(data.items) ? data.items : [];
          ZC_MINE.hasNext = data.hasNext === true;
          ZC_MINE.totalPages = typeof data.totalPages === "number" ? data.totalPages : null;
          ZC_MINE.totalCount = typeof data.totalCount === "number" ? data.totalCount : null;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = ZC_MINE.items.length === 0 ? "empty" : "ready";
          zcMineRender();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "cancelled") return;   /* 切页签换代的迟到结果：静默忽略不提示 */
        if (code === "not_connected") {
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = "guest";
          zcMineRender();
          return;
        }
        var kind = res && res.data && typeof res.data.kind === "string" ? res.data.kind : "";
        zcMineFail(epoch, code, kind, res && res.data ? res.data.retryText : null);
      }, function () {
        zcMineFail(epoch, "network", "offline", null);
      });
    }
    function zcMineEnsure(refresh) {
      var epoch = ZC_MINE.epoch + 1;
      ZC_MINE.epoch = epoch;
      ZC_MINE.phase = "loading";
      ZC_MINE.errorCode = "";
      ZC_MINE.errorKind = "";
      ZC_MINE.retryText = null;
      zcMineRender();
      var pending;
      try { pending = ZC.api.call("community_status", {}); } catch (e) {
        zcMineFail(epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_MINE.epoch || !ZC_MINE.section) return;
        var key = res && res.ok && res.data && typeof res.data.identityKey === "string" ? res.data.identityKey : null;
        var auth = res && res.ok && res.data && typeof res.data.auth === "string" ? res.data.auth : "";
        if (ZC_MINE.identity !== null && key !== ZC_MINE.identity) {   /* 账号切换：清空回第 1 页 */
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
        }
        ZC_MINE.identity = key;
        if (auth !== "" && auth !== "connected") {   /* 未连接：页面本地落 guest 提示，零取数请求 */
          ZC_MINE.items = [];
          ZC_MINE.page = 1;
          ZC_MINE.errorCode = "";
          ZC_MINE.errorKind = "";
          ZC_MINE.retryText = null;
          ZC_MINE.phase = "guest";
          zcMineRender();
          return;
        }
        zcMineLoad(epoch, refresh === true);
      }, function () {
        zcMineFail(epoch, "network", "offline", null);
      });
    }
    /* ---------- 动作 ---------- */
    function zcMineSetTab(kind) {
      if (ZC_MINE.kind === kind) return;
      ZC_MINE.kind = kind;
      ZC_MINE.page = 1;
      zcMineEnsure(false);   /* 扩展侧 participation 车道换代：旧签迟到回包 cancelled，这里静默 */
    }
    function zcMinePage(delta) {
      var next = ZC_MINE.page + (delta === 1 ? 1 : -1);
      if (next < 1) return;
      if (delta === 1 && ZC_MINE.hasNext !== true) return;
      ZC_MINE.page = next;
      zcMineEnsure(false);   /* 翻页不换代（扩展侧焦点只含 kind） */
    }
    /* 连接失败码 → 文案桶（按真实失败原因分流，不再一律「请确认本机 gh 已登录」）：
       gh 缺席（宿主 Dock 启动时 PATH 常缺 homebrew，插件已按常见安装位置解析）→ gh；
       gh 未登录／权限／会话过期 → login（引导浏览器授权）；设备码取消／被拒／过期 → oauth；
       网络类 → offline（现有网络文案）；其余 → connect（通用连接失败）。 */
    function zcMineConnectKind(code) {
      if (code === "gh_not_installed") return "gh";
      if (code === "not_logged_in" || code === "permission" || code === "auth_expired") return "login";
      if (code === "cancelled" || code === "denied" || code === "expired") return "oauth";
      if (code === "network" || code === "timeout") return "offline";
      return "connect";
    }
    /* 游客面板「连接 GitHub」：与发布链共用同一条连接流程（ZC.composer.connect(null)——gh 优先，
       失败自动转浏览器设备码；composer 缺席的切片沙箱退回 ZC.api.login("connect") 直连）。
       成功沿用 zcMineEnsure(false) 重读；失败按真实失败码分流文案（zcMineConnectKind）。 */
    function zcMineConnect() {
      if (ZC_MINE.connecting) return;
      var composerConnect = ZC.composer && typeof ZC.composer.connect === "function" ? ZC.composer.connect : null;
      ZC_MINE.connecting = true;
      zcMineRender();
      var pending;
      try { pending = composerConnect ? composerConnect(null) : ZC.api.login("connect"); } catch (e) {
        ZC_MINE.connecting = false;
        zcMineFail(ZC_MINE.epoch, "unsupported", "client", null);
        return;
      }
      pending.then(function (res) {
        ZC_MINE.connecting = false;
        if (!ZC_MINE.section) return;
        if (res && res.ok) {
          if (res.data && typeof res.data.identityKey === "string") ZC_MINE.identity = res.data.identityKey;
          else if (typeof res.login === "string" && /^[A-Za-z0-9-]{1,39}$/.test(res.login)) ZC_MINE.identity = "user:" + res.login;
          zcMineEnsure(false);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        ZC_MINE.errorCode = code;
        ZC_MINE.errorKind = zcMineConnectKind(code);
        ZC_MINE.retryText = null;
        ZC_MINE.phase = "guest";
        zcMineRender();
      }, function () {
        ZC_MINE.connecting = false;
        if (!ZC_MINE.section) return;
        ZC_MINE.errorCode = "network";
        ZC_MINE.errorKind = "offline";
        ZC_MINE.retryText = null;
        ZC_MINE.phase = "guest";
        zcMineRender();
      });
    }
    /* ---------- 开合与生命周期 ---------- */
    function zcMineButton() {
      return document.getElementById("zc-mine-btn");
    }
    function zcMineSyncButton() {
      var btn = zcMineButton();
      if (btn) btn.setAttribute("aria-expanded", ZC_MINE.open ? "true" : "false");
    }
    function zcMineOpen() {
      if (ZC_MINE.open) return;
      var anchor = document.getElementById("zc-ticker");
      var host = anchor && anchor.parentNode ? anchor.parentNode : document.getElementById("zc-app");
      if (!host) return;
      var section = zcEl("section", { id: "zc-mine", class: "zc-mine", "aria-label": zcMineT("open") });
      if (anchor) host.insertBefore(section, anchor); else host.appendChild(section);
      ZC_MINE.section = section;
      ZC_MINE.open = true;
      zcMineSyncButton();
      zcMineEnsure(false);
    }
    function zcMineClose() {
      if (!ZC_MINE.open && !ZC_MINE.section) return;
      ZC_MINE.epoch += 1;   /* 关面板即在途结果全部作废 */
      if (ZC_MINE.section && ZC_MINE.section.parentNode) ZC_MINE.section.parentNode.removeChild(ZC_MINE.section);
      ZC_MINE.section = null;
      ZC_MINE.open = false;
      ZC_MINE.phase = "idle";
      ZC_MINE.items = [];
      ZC_MINE.page = 1;
      ZC_MINE.hasNext = false;
      ZC_MINE.totalPages = null;
      ZC_MINE.totalCount = null;
      ZC_MINE.errorCode = "";
      ZC_MINE.errorKind = "";
      ZC_MINE.retryText = null;
      ZC_MINE.connecting = false;
      zcMineSyncButton();
    }
    function zcMineToggle() {
      if (ZC_MINE.open) zcMineClose();
      else zcMineOpen();
    }
    function zcMineMountStyle() {
      if (ZC_MINE.styleEl || !ZC_MINE_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-mine-style";
      el.textContent = ZC_MINE_CSS;
      document.head.appendChild(el);
      ZC_MINE.styleEl = el;
    }
    function zcMineInit() {
      zcStrings(ZC_MINE_STRINGS);
      /* 接口面：toggle 供 52-chrome 的工具栏按钮汇入；state() 供测试与诊断只读快照。 */
      ZC.mine = {
        toggle: zcMineToggle,
        open: zcMineOpen,
        close: zcMineClose,
        setTab: zcMineSetTab,
        ensure: function () { if (ZC_MINE.open) zcMineEnsure(false); },
        state: function () {
          return {
            open: ZC_MINE.open, kind: ZC_MINE.kind, page: ZC_MINE.page, phase: ZC_MINE.phase,
            items: ZC_MINE.items.length, hasNext: ZC_MINE.hasNext, totalPages: ZC_MINE.totalPages,
            errorCode: ZC_MINE.errorCode, errorKind: ZC_MINE.errorKind, identity: ZC_MINE.identity,
            connecting: ZC_MINE.connecting, epoch: ZC_MINE.epoch
          };
        }
      };
    }
    function zcMineMount() {
      zcMineMountStyle();
      ZC_MINE.unsub = zcOnState(function () {
        if (ZC_MINE.section) zcMineRender();   /* 语言切换等状态通知：重画文案 */
      });
    }
    function zcMineUnmount() {
      var m = ZC_MINE;
      if (m.unsub) { m.unsub(); m.unsub = null; }
      m.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      m.listeners = [];
      m.epoch += 1;   /* 在途结果全部作废 */
      if (m.section && m.section.parentNode) m.section.parentNode.removeChild(m.section);
      m.section = null;
      m.open = false;
      m.phase = "idle";
      m.items = [];
      m.page = 1;
      m.hasNext = false;
      m.totalPages = null;
      m.totalCount = null;
      m.errorCode = "";
      m.errorKind = "";
      m.retryText = null;
      m.identity = null;
      m.connecting = false;
      if (m.styleEl && m.styleEl.parentNode) m.styleEl.parentNode.removeChild(m.styleEl);
      m.styleEl = null;
      zcMineSyncButton();
    }
    ZC.register("mine", { init: zcMineInit, mount: zcMineMount, unmount: zcMineUnmount });
