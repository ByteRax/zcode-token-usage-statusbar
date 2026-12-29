    /* ---------- 收藏与历史（T065；specs/community.md §6「按账号保存本地收藏、已读、最近访问和清除入口」）----------
       工具栏「收藏与历史」入口（52-chrome 建 #zc-fav-btn，点击汇到本模块 zcFavToggle——与 55-participation
       同一 IIFE 作用域、声明提升可用）展开一块面板（#zc-favorites，插在双轨动态之前）：收藏列表、
       最近访问列表（带已读标记与已读计数）、清除入口。数据全部经 community_local 工具（契约 §6.2 增补，
       扩展侧按 auth.cacheKey() 分文件本地存储）——纯本地读写，零网络零 gh，零周期轮询。
       手动操作驱动（休眠语义）：挂载零调用、浏览旅程零调用——只有用户第一次显式手势（打开面板或点
       详情星标）才读取本地表（armed）；此后详情打开才补记 touch／markRead（最近访问与已读）。
       收藏星标（59-detail 渲染 #zc-detail-fav，插在 T070 展开阅读按钮之后）：渲染时按本模块内存表
       回填 aria-pressed（未读取过本地表＝未收藏形态，不产生任何调用）；本模块在每次表变更后原地同步
       按钮属性（on(fn) 订阅者另有 54-list 的收藏角标重画）。
       清除入口两个动作分开：「清除历史」（clearHistory：清最近访问与已读，收藏保留）与「清空全部」
       （clearAll：收藏也清）——都要二次确认，确认文案说明后果（草稿在另一文件族、不受影响）。
       身份切换：每次回包带 identityKey，与上次不同即视为换号——面板按新身份的表整块重画（扩展侧按
       身份分文件，旧账号数据天然不可见）；星标随新表同步。
       离线可查看：community_local 是本地文件读写，取数工具全失败时面板照常渲染；点收藏行走既有选中链
       （详情模块自己的降级路径），面板不报错。
       纯度：无定时器、无存储接口、动态文本一律 textContent；unmount 摘面板／样式／订阅并复位
       （armed 复位＝重挂回到休眠，不残留上一会话数据）。文案在本任务集中于 20-i18n（fav.*／chrome.fav*／
       list.fav），经全局 zcT 取词。 */
    var ZC_FAV = {
      open: false, armed: false, loaded: false, busy: false,
      favorites: [], read: {}, recent: [], identityKey: null,
      confirm: null,            /* null | "history" | "all"：面板内二次确认态 */
      errorNote: "",
      epoch: 0, lastSeen: null,
      section: null, unsub: null, unsubState: null, styleEl: null, listeners: [], subs: []
    };
    function zcFavT(key, vars) {
      return zcT("fav." + key, vars);
    }
    function zcFavTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_FAV.listeners.push({ node: node, type: type, fn: fn });
    }
    function zcFavOn(fn) {
      if (typeof fn !== "function") return function () {};
      ZC_FAV.subs.push(fn);
      return function () {
        var at = ZC_FAV.subs.indexOf(fn);
        if (at >= 0) ZC_FAV.subs.splice(at, 1);
      };
    }
    function zcFavNotify() {
      ZC_FAV.subs.slice().forEach(function (fn) {
        try { fn(); } catch (e) { /* 订阅者异常不打断本模块 */ }
      });
    }
    function zcFavIssueValid(n) {
      return typeof n === "number" && isFinite(n) && n > 0 && n % 1 === 0;
    }
    function zcFavHas(issue) {
      return ZC_FAV.loaded === true && ZC_FAV.favorites.indexOf(issue) >= 0;
    }
    /* 回包三表落账（扩展侧快照形状：favorites/read/recent＋identityKey）。 */
    function zcFavApply(data) {
      var switched = ZC_FAV.identityKey !== null && typeof data.identityKey === "string" && data.identityKey !== ZC_FAV.identityKey;
      ZC_FAV.identityKey = typeof data.identityKey === "string" ? data.identityKey : ZC_FAV.identityKey;
      ZC_FAV.favorites = Array.isArray(data.favorites) ? data.favorites.filter(zcFavIssueValid) : [];
      ZC_FAV.read = data.read && typeof data.read === "object" && !Array.isArray(data.read) ? data.read : {};
      ZC_FAV.recent = Array.isArray(data.recent) ? data.recent.filter(function (row) {
        return row && zcFavIssueValid(row.issue);
      }) : [];
      ZC_FAV.loaded = true;
      ZC_FAV.armed = true;
      ZC_FAV.errorNote = "";
      return switched;
    }
    function zcFavReadCount() {
      return Object.keys(ZC_FAV.read).length;
    }
    /* 星标按钮原地同步（59-detail 重渲染时按内存表自回填，这里是表变更后的补同步）。
     * 文案走 textContent 整体赋值（不与建节时的 text 捷径混用，避免残留文本）。 */
    function zcFavSyncStar() {
      var btn = document.getElementById("zc-detail-fav");
      if (!btn) return;
      var issue = ZC_STATE.currentIssue || null;
      var pressed = issue !== null && zcFavHas(issue);
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
      btn.setAttribute("title", zcT(pressed ? "fav.detail.remove.title" : "fav.detail.add.title"));
      btn.textContent = zcT(pressed ? "fav.detail.remove" : "fav.detail.add");
    }
    function zcFavFail(code) {
      ZC_FAV.errorNote = String(code || "unknown");
      zcFavRender();
    }
    /* ---------- 工具调用（全部 epoch 守卫：迟到回包按代次丢弃）---------- */
    function zcFavGet(after) {
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: "get" });
      } catch (e) {
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        if (epoch !== ZC_FAV.epoch) return;   /* 迟到回包：丢弃 */
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          if (typeof after === "function") after();
          else zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    function zcFavToggle(issue) {
      if (!zcFavIssueValid(issue)) return;
      if (!ZC_FAV.loaded) { zcFavGet(function () { zcFavToggle(issue); }); return; }   /* 首次手势：先读后写（两笔本地调用） */
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      var action = zcFavHas(issue) ? "unfavorite" : "favorite";
      var input = { action: action, issue: issue };
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", input);
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    function zcFavRemove(issue) {
      if (!zcFavIssueValid(issue) || ZC_FAV.busy) return;
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: "unfavorite", issue: issue });
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        zcFavFail("network");
      });
    }
    /* 清除（kind = "history" | "all"）：二次确认后的执行点，confirmed 由这里补上。 */
    function zcFavClear(kind) {
      if (ZC_FAV.busy) return;
      var epoch = ZC_FAV.epoch + 1;
      ZC_FAV.epoch = epoch;
      ZC_FAV.busy = true;
      var pending;
      try {
        pending = ZC.api.call("community_local", { action: kind === "all" ? "clearAll" : "clearHistory", confirmed: true });
      } catch (e) {
        ZC_FAV.busy = false;
        zcFavFail("unsupported");
        return;
      }
      pending.then(function (res) {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        ZC_FAV.confirm = null;
        if (res && res.ok && res.data) {
          zcFavApply(res.data);
          zcFavSyncStar();
          zcFavNotify();
          zcFavRender();
          return;
        }
        zcFavFail(res && typeof res.code === "string" ? res.code : "unknown");
      }, function () {
        ZC_FAV.busy = false;
        if (epoch !== ZC_FAV.epoch) return;
        ZC_FAV.confirm = null;
        zcFavFail("network");
      });
    }
    /* ---------- 详情打开的补记（armed 后才发生：touch 最近访问＋markRead 已读）---------- */
    function zcFavPoke(issue) {
      var epoch = ZC_FAV.epoch;
      ["touch", "markRead"].forEach(function (action) {
        var pending;
        try {
          pending = ZC.api.call("community_local", { action: action, issue: issue });
        } catch (e) { return; }
        pending.then(function (res) {
          if (epoch !== ZC_FAV.epoch) return;   /* 卸载／后续手势后迟到：丢弃 */
          if (res && res.ok && res.data) {
            zcFavApply(res.data);
            zcFavNotify();
          }
        }, function () { /* 本地补记失败静默：不打扰浏览 */ });
      });
    }
    function zcFavOnState() {
      var issue = ZC_STATE.currentIssue || null;
      if (issue !== ZC_FAV.lastSeen) {
        ZC_FAV.lastSeen = issue;
        if (issue !== null && ZC_FAV.armed && ZC_FAV.loaded && zcFavIssueValid(issue)) zcFavPoke(issue);
      }
      zcFavSyncStar();
    }
    /* ---------- 面板渲染 ---------- */
    function zcFavTimeText(ts) {
      if (typeof ts !== "number" || !isFinite(ts) || ts <= 0) return "";
      try { return new Date(ts).toISOString().slice(0, 10); } catch (e) { return ""; }
    }
    function zcFavOpenRow(issue, chips) {
      var row = zcEl("button", {
        class: "zc-fav-row", type: "button", "aria-label": zcFavT("row.open", { n: issue })
      });
      row.appendChild(zcEl("span", { class: "zc-fav-num", text: "#" + issue }));
      (chips || []).forEach(function (chip) { row.appendChild(chip); });
      zcFavTrack(row, "click", function () {
        if (typeof ZC.select === "function") ZC.select(issue);   /* 既有选中链；离线时详情走自己的降级 */
      });
      return row;
    }
    function zcFavReadChip(issue) {
      var read = Object.prototype.hasOwnProperty.call(ZC_FAV.read, String(issue));
      return zcEl("span", { class: "zc-fav-chip" + (read ? " zc-fav-chip-read" : ""), text: zcFavT(read ? "read.mark" : "unread.mark") });
    }
    function zcFavList(titleKey, rows) {
      var box = zcEl("div", { class: "zc-fav-section" });
      box.appendChild(zcEl("span", { class: "zc-fav-sectiontitle", text: zcFavT(titleKey, { count: rows.length }) }));
      if (rows.length === 0) {
        box.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(titleKey === "favorites.title" ? "empty.favorites" : "empty.recent") }));
        return box;
      }
      var list = zcEl("div", { class: "zc-fav-list" });
      rows.forEach(function (row) { list.appendChild(row); });
      box.appendChild(list);
      return box;
    }
    function zcFavConfirmBlock(kind) {
      var all = kind === "all";
      var box = zcEl("div", { class: "zc-fav-confirm", role: "alertdialog", "aria-label": zcFavT(all ? "clear.all.confirm.title" : "clear.history.confirm.title") });
      box.appendChild(zcEl("span", { class: "zc-fav-sectiontitle", text: zcFavT(all ? "clear.all.confirm.title" : "clear.history.confirm.title") }));
      box.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(all ? "clear.all.confirm.scope" : "clear.history.confirm.scope") }));
      var rowEl = zcEl("div", { class: "zc-fav-confirm-row" });
      var yes = zcEl("button", {
        id: all ? "zc-fav-confirm-all" : "zc-fav-confirm-history",
        class: all ? "zc-btn zc-btn-danger" : "zc-btn zc-btn-primary", type: "button"
      }, [document.createTextNode(zcFavT("clear.confirm.yes"))]);
      if (ZC_FAV.busy) yes.disabled = true;
      zcFavTrack(yes, "click", function () { zcFavClear(all ? "all" : "history"); });
      rowEl.appendChild(yes);
      var no = zcEl("button", { id: all ? "zc-fav-cancel-all" : "zc-fav-cancel-history", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.confirm.no"))]);
      zcFavTrack(no, "click", function () { ZC_FAV.confirm = null; zcFavRender(); });
      rowEl.appendChild(no);
      box.appendChild(rowEl);
      return box;
    }
    function zcFavRender() {
      var section = ZC_FAV.section;
      if (!section) return;
      zcClear(section);
      var head = zcEl("div", { class: "zc-fav-head" });
      head.appendChild(zcEl("span", { class: "zc-fav-title", text: zcFavT("panel.title") }));
      var refresh = zcEl("button", { id: "zc-fav-refresh", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcFavT("panel.refresh"), title: zcFavT("panel.refresh") });
      refresh.appendChild(zcIcon("refresh", "zc-icon", "↻"));
      refresh.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcFavT("panel.refresh") }));
      zcFavTrack(refresh, "click", function () { zcFavGet(); });
      head.appendChild(refresh);
      var close = zcEl("button", { id: "zc-fav-close", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-btn", type: "button", "aria-label": zcFavT("panel.close"), title: zcFavT("panel.close") });
      close.appendChild(zcIcon("close", "zc-icon", "×"));
      close.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcFavT("panel.close") }));
      zcFavTrack(close, "click", zcFavClose);
      head.appendChild(close);
      section.appendChild(head);
      if (!ZC_FAV.loaded) {
        section.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT(ZC_FAV.errorNote === "" ? "loading" : "error.load") }));
        return;
      }
      /* 收藏列表：行内移除按钮与行按钮平级（不嵌套 button） */
      var favRows = [];
      ZC_FAV.favorites.forEach(function (issue) {
        var item = zcEl("div", { class: "zc-fav-item" });
        var starChip = zcEl("span", { class: "zc-fav-chip zc-fav-chip-star" });
        starChip.appendChild(zcIcon("star", "zc-icon", "★"));
        item.appendChild(zcFavOpenRow(issue, [starChip]));
        var drop = zcEl("button", {
          class: "zc-fav-drop", type: "button", "aria-label": zcFavT("row.remove", { n: issue })
        }, [document.createTextNode(zcFavT("row.remove"))]);
        zcFavTrack(drop, "click", function () { zcFavRemove(issue); });
        item.appendChild(drop);
        favRows.push(item);
      });
      section.appendChild(zcFavList("favorites.title", favRows));
      /* 最近访问：已读／未读标记 */
      var recentRows = ZC_FAV.recent.map(function (row) {
        var chips = [zcFavReadChip(row.issue)];
        var time = zcFavTimeText(row.ts);
        if (time !== "") chips.push(zcEl("span", { class: "zc-fav-chip", text: time }));
        return zcFavOpenRow(row.issue, chips);
      });
      section.appendChild(zcFavList("recent.title", recentRows));
      section.appendChild(zcEl("p", { class: "zc-fav-note", text: zcFavT("read.summary", { count: zcFavReadCount() }) }));
      if (ZC_FAV.errorNote !== "") {
        section.appendChild(zcEl("p", { class: "zc-fav-note zc-fav-note-error", text: zcFavT("error.act") }));
      }
      /* 清除入口：两动作分开，各自二次确认 */
      var clears = zcEl("div", { class: "zc-fav-clears" });
      var clearHistory = zcEl("button", { id: "zc-fav-clear-history", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.history"))]);
      zcFavTrack(clearHistory, "click", function () { ZC_FAV.confirm = "history"; zcFavRender(); });
      clears.appendChild(clearHistory);
      var clearAll = zcEl("button", { id: "zc-fav-clear-all", class: "zc-btn", type: "button" },
        [document.createTextNode(zcFavT("clear.all"))]);
      zcFavTrack(clearAll, "click", function () { ZC_FAV.confirm = "all"; zcFavRender(); });
      clears.appendChild(clearAll);
      section.appendChild(clears);
      if (ZC_FAV.confirm === "history") section.appendChild(zcFavConfirmBlock("history"));
      if (ZC_FAV.confirm === "all") section.appendChild(zcFavConfirmBlock("all"));
    }
    /* ---------- 开合与生命周期 ---------- */
    function zcFavButton() {
      return document.getElementById("zc-fav-btn");
    }
    function zcFavSyncButton() {
      var btn = zcFavButton();
      if (btn) btn.setAttribute("aria-expanded", ZC_FAV.open ? "true" : "false");
    }
    function zcFavOpenPanel() {
      if (ZC_FAV.open) return;
      var anchor = document.getElementById("zc-ticker");
      var host = anchor && anchor.parentNode ? anchor.parentNode : document.getElementById("zc-app");
      if (!host) return;
      var section = zcEl("section", { id: "zc-favorites", class: "zc-fav", "aria-label": zcFavT("panel.title") });
      if (anchor) host.insertBefore(section, anchor); else host.appendChild(section);
      ZC_FAV.section = section;
      ZC_FAV.open = true;
      ZC_FAV.confirm = null;
      zcFavSyncButton();
      zcFavRender();
      zcFavGet();   /* 打开即读一次本地表（此后手动刷新驱动，零轮询） */
    }
    function zcFavClose() {
      if (!ZC_FAV.open && !ZC_FAV.section) return;
      ZC_FAV.epoch += 1;   /* 在途结果全部作废 */
      if (ZC_FAV.section && ZC_FAV.section.parentNode) ZC_FAV.section.parentNode.removeChild(ZC_FAV.section);
      ZC_FAV.section = null;
      ZC_FAV.open = false;
      ZC_FAV.confirm = null;
      ZC_FAV.errorNote = "";
      ZC_FAV.busy = false;
      zcFavSyncButton();
    }
    function zcFavTogglePanel() {
      if (ZC_FAV.open) zcFavClose();
      else zcFavOpenPanel();
    }
    function zcFavMountStyle() {
      if (ZC_FAV.styleEl || !ZC_FAV_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-fav-style";
      el.textContent = ZC_FAV_CSS;
      document.head.appendChild(el);
      ZC_FAV.styleEl = el;
    }
    function zcFavInit() {
      /* 文案在本任务集中于 20-i18n（fav.*），无需本地表；接口面：toggle 供 52-chrome 与 59-detail
       * 星标汇入；has 供 59-detail 渲染回填与 54-list 角标；on 供 54-list 订阅重画；state() 只读快照。 */
      ZC.favorites = {
        toggle: zcFavToggle,
        open: zcFavOpenPanel,
        close: zcFavClose,
        refresh: function () { if (ZC_FAV.open) zcFavGet(); },
        has: zcFavHas,
        on: zcFavOn,
        state: function () {
          return {
            open: ZC_FAV.open, armed: ZC_FAV.armed, loaded: ZC_FAV.loaded, busy: ZC_FAV.busy,
            favorites: ZC_FAV.favorites.length, recent: ZC_FAV.recent.length, read: zcFavReadCount(),
            identityKey: ZC_FAV.identityKey, confirm: ZC_FAV.confirm, errorNote: ZC_FAV.errorNote, epoch: ZC_FAV.epoch
          };
        }
      };
    }
    function zcFavMount() {
      zcFavMountStyle();
      ZC_FAV.unsubState = zcOnState(zcFavOnState);
    }
    function zcFavUnmount() {
      var f = ZC_FAV;
      f.epoch += 1;   /* 在途结果全部作废 */
      if (f.unsubState) { f.unsubState(); f.unsubState = null; }
      f.subs = [];   /* 本模块卸载即断开全部订阅（54-list 的重画回调不再被触发） */
      f.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      f.listeners = [];
      if (f.section && f.section.parentNode) f.section.parentNode.removeChild(f.section);
      f.section = null;
      f.open = false;
      f.armed = false;   /* 重挂回到休眠：不残留上一会话的内存表与手势状态 */
      f.loaded = false;
      f.busy = false;
      f.favorites = [];
      f.read = {};
      f.recent = [];
      f.identityKey = null;
      f.confirm = null;
      f.errorNote = "";
      f.lastSeen = null;
      if (f.styleEl && f.styleEl.parentNode) f.styleEl.parentNode.removeChild(f.styleEl);
      f.styleEl = null;
      zcFavSyncButton();
    }
    ZC.register("favorites", { init: zcFavInit, mount: zcFavMount, unmount: zcFavUnmount });
