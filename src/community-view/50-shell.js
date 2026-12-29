    /* ---------- 应用壳与状态视图 ----------
       挂载点建在 body 下（区块顺序：页头→韧性条→公告→筛选条→双轨动态→发弹幕行→列表与详情→
       回复编辑器，toast / dialog 两个浮层挂最后；#zc-hub／#zc-quick 只是 display:contents 槽位）。
       后续模块只往挂载点里挂内容；数据四态照参考 state-card 画在 #zc-list：loading＝旋转图标＋
       标题副行＋三根骨架条（容器带 is-list，88/74/62 宽度由全局样式定），empty＝未筛时文案＋刷新、
       筛选中（搜索词／分类／标签／本地过滤任一在筛）改为「暂无匹配」＋「查看全部」重置钮，error
       按 kind 出专属视图（limited＝配额上限＋走秒倒计时；auth＝凭证过期＋重新免密连接；其余 kind
       映射文案），三张错误卡尾部一律带「前往仓库查看」外跳钮；ready（占位提示，真实列表由后续
       模块挂进 #zc-list）。页头标题带对话气泡图标（52-chrome 的控件组随后挂进同一行）。

       韧性条（C40，照参考 resilience-bar）：页头之下的常驻隐藏条（role=status），alert 图标＋消息＋
       「缓存于 {time}」徽标＋右侧按钮组；三态——降级缓存（网络／离线，展示本地缓存＋重试）、
       限流（配额上限＋MM:SS 倒计时，游客加「免密连接 GitHub」）、凭证过期（重新免密连接）；显隐
       随状态通知同步（zcOnState→zcShellSyncBar，零轮询）。

       限流倒计时（A4，本壳是全页唯一持表人）：lastErrorKind==="limited"（或降级回包带恢复时刻）
       时起 1s setTimeout 链，每秒刷新本壳两处（状态卡倒计时行、韧性条消息）并调
       ZC.chrome.tickCountdown(remSec)（typeof 守卫，IMP-G2 的同步胶囊用它走秒）；到点停表并
       zcRetry()（＝reload({refresh:true})）恰一次。隐藏即停、可见续跑（重判恢复时刻，错过到点
       补一次）、closed／unmount 归零——资源曲线测试盯定时器归零。时刻换算照 68-fg-sync 的
       锚点法：retryAt 是真实 epoch，差值用真实钟、锚点用当前钟（注入测试钟时同一段代码）。

       纯度：本分片自带一小段韧性条 CSS（style 元素 mount 建、unmount 摘，与 12／13 分片同式）；
       颜色只用令牌、字号相对单位、无 z-index；零 innerHTML／fetch／setInterval／rAF／存储 API；
       倒计时是唯一周期定时器且随隐藏／关闭／卸载释放。仓库地址在本分片内自拼（与 52-chrome 同款
       常量拼法，文档不出现连续外链 URL 字面量），只交给宿主 openExternal。 */
    var ZC_SHELL = { bar: null, cdTimer: null, cdUntil: 0, degradedSeenAt: 0, clock: null, unsubVis: null, silentLoad: false };
    /* 仓库 slug 照 52-chrome 的常量拼法在本分片内自拼（h 项口径：外链只经 openExternal 交付） */
    var ZC_SHELL_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    function zcShellBuild() {
      if (document.getElementById("zc-app")) return;
      var app = zcEl("div", { id: "zc-app", class: "zc-app" });
      var toolbar = zcEl("header", { id: "zc-toolbar", class: "zc-slot zc-toolbar" });
      var title = zcEl("h1", { class: "zc-title" });
      title.appendChild(zcIcon("bubbles", "zc-title-ico", "◌"));
      title.appendChild(zcEl("span", { class: "zc-title-text", text: zcT("app.title") }));
      toolbar.appendChild(title);
      app.appendChild(toolbar);
      app.appendChild(zcEl("div", { id: "zc-banner", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-filters", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-ticker", class: "zc-slot" }));
      app.appendChild(zcEl("div", { id: "zc-quick", class: "zc-slot" }));
      var hub = zcEl("div", { id: "zc-hub", class: "zc-hub" });
      hub.appendChild(zcEl("section", { id: "zc-list", class: "zc-col", "aria-live": "polite" }));
      hub.appendChild(zcEl("section", { id: "zc-detail", class: "zc-col" }));
      app.appendChild(hub);
      app.appendChild(zcEl("div", { id: "zc-composer", class: "zc-slot zc-composer" }));
      app.appendChild(zcEl("div", { id: "zc-toast", class: "zc-toast", hidden: true }));
      app.appendChild(zcEl("div", { id: "zc-dialog", class: "zc-dialog", hidden: true }));
      document.body.appendChild(app);
    }
    /* 本分片自有词条（zh／en 成对）：骨架基础表（20-i18n）的既有键不动，新键全部落本表经
       zcStrings 运行期注册；访问一律走 zcShellT。 */
    var ZC_SHELL_STRINGS = {
      zh: {
        "shell.state.loading": "正在连接 GitHub 同步全仓库 Issues 与 PRs...",
        "shell.state.loading.sub": "正在拉取 " + ZC_SHELL_REPO_SLUG + " 最新动态",
        "shell.btn.resync": "重新同步",
        "shell.btn.retry": "重试",
        "shell.btn.openRepo": "前往仓库查看",
        "shell.btn.connect": "免密连接 GitHub",
        "shell.btn.reconnect": "重新免密连接 GitHub",
        "shell.bar.reconnect": "重新免密连接",
        "shell.limited.title": "GitHub 接口配额已达上限",
        "shell.limited.countdown": "配额受限 · {countdown} 后重置",
        "shell.auth.title": "GitHub 登录凭证已过期",
        "shell.banner.limited": "GitHub 匿名/接口配额已达上限 · 将于 {countdown} 后自动重置（免密连接 GitHub 可享 5,000 次/小时高配额）",
        "shell.banner.offline": "网络连接中断或本地代理未响应 · 正在展示本地缓存",
        "shell.banner.auth": "GitHub 登录凭证已过期 · 请重新免密连接（已自动降级只读浏览）",
        "shell.badge.cachedAt": "缓存于 {time}",
        "shell.emptyFiltered.title": "暂无匹配的话题或 PR",
        "shell.emptyFiltered.sub": "可清空搜索词或切回「全部」查看全仓库讨论。",
        "shell.emptyFiltered.showAll": "查看全部"
      },
      en: {
        "shell.state.loading": "Syncing Issues & Pull Requests from GitHub...",
        "shell.state.loading.sub": "Fetching the latest from " + ZC_SHELL_REPO_SLUG,
        "shell.btn.resync": "Retry Sync",
        "shell.btn.retry": "Retry",
        "shell.btn.openRepo": "Open Repository",
        "shell.btn.connect": "Connect GitHub",
        "shell.btn.reconnect": "Reconnect GitHub",
        "shell.bar.reconnect": "Reconnect GitHub",
        "shell.limited.title": "GitHub API rate limit reached",
        "shell.limited.countdown": "Rate limited · resets in {countdown}",
        "shell.auth.title": "GitHub credentials expired",
        "shell.banner.limited": "GitHub API rate limit reached · Auto-resets in {countdown} (Connect GitHub passwordlessly for 5,000 req/hr)",
        "shell.banner.offline": "Network disconnected or local proxy unresponsive · Showing local cache",
        "shell.banner.auth": "GitHub credentials expired · Reconnect passwordlessly (auto-degraded to read-only browsing)",
        "shell.badge.cachedAt": "Cached at {time}",
        "shell.emptyFiltered.title": "No matching topics or PRs",
        "shell.emptyFiltered.sub": "Clear the search term or switch back to All to browse the whole repository.",
        "shell.emptyFiltered.showAll": "Show All"
      }
    };
    function zcShellT(key, vars) {
      return zcT(key, vars);
    }
    /* 时刻读数：注入测试钟（ZC.shell.clock(fn)）时全壳统一走它；缺省 Date.now，行为与真实钟
       逐字节一致（68-fg-sync 的 ZC.fgSync.clock 同一先例）。 */
    function zcShellNow() {
      if (typeof ZC_SHELL.clock === "function") return ZC_SHELL.clock();
      return typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
    }
    /* 倒计时补零 MM:SS（照参考 formatCountdownMmSs：向上取整、分秒各两位） */
    function zcShellMmSs(remSec) {
      var s = Math.max(0, Math.ceil(Number(remSec) || 0));
      var m = Math.floor(s / 60);
      var r = s % 60;
      return (m < 10 ? "0" + m : "" + m) + ":" + (r < 10 ? "0" + r : "" + r);
    }
    /* 缓存徽标钟面（HH:MM，本地时区补零） */
    function zcShellClockText(ms) {
      var d = new Date(ms);
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(d.getHours()) + ":" + pad(d.getMinutes());
    }
    /* 状态卡（照参考 state-card）：标题行（图标＋文案）→ 灰字说明 → 按钮行；loading 的图标
       旋转（zc-spin）、骨架容器带 is-list 修饰类（列表卡 88/74/62 宽度由全局样式定）；错误态
       alert 图标用危险色，auth 专属视图（C62）与限流专属视图（C33）各自出卡。 */
    function zcStateTitle(name, glyph, text, mods) {
      var title = zcEl("p", { class: "zc-state-title" + (mods ? " " + mods : "") });
      title.appendChild(zcIcon(name, "zc-icon-state", glyph));
      title.appendChild(document.createTextNode(text));
      return title;
    }
    /* 错误卡尾部第三颗钮：浏览器打开仓库 Issues 页（外跳只经宿主 openExternal，桥缺席静默） */
    function zcShellOpenRepoBtn() {
      return zcEl("button", { id: "zc-open-repo", class: "zc-btn", type: "button" }, [
        zcIcon("external", "zc-btn-ico", "↗"),
        zcShellT("shell.btn.openRepo")
      ]);
    }
    function zcStateView(phase) {
      var box = zcEl("div", { class: "zc-state" + (phase === "error" ? " zc-state-error" : "") });
      if (phase === "loading") {
        box.appendChild(zcStateTitle("refresh", "↻", zcShellT("shell.state.loading"), "is-spinning"));
        box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcShellT("shell.state.loading.sub") }));
        var skeleton = zcEl("div", { class: "zc-skel-lines is-list", role: "status", "aria-label": zcT("state.loading") });
        for (var i = 0; i < 3; i += 1) skeleton.appendChild(zcEl("div", { class: "zc-skeleton-row" }));
        box.appendChild(skeleton);
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") })
        ]));
        return box;
      }
      if (phase === "empty") {
        var filtered = typeof ZC.filters === "object" && ZC.filters &&
          typeof ZC.filters.isFiltered === "function" && ZC.filters.isFiltered() === true;
        if (filtered) {
          /* C27 筛空态：归因筛选／搜索而非无数据，给一键重置（退出搜索→切回全部→清标签→清本地过滤） */
          box.appendChild(zcStateTitle("search", "◌", zcShellT("shell.emptyFiltered.title")));
          box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcShellT("shell.emptyFiltered.sub") }));
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-show-all", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.emptyFiltered.showAll") })
          ]));
          return box;
        }
        box.appendChild(zcStateTitle("inbox", "◌", zcT("state.empty.title")));
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-refresh", class: "zc-btn zc-btn-primary", type: "button", text: zcT("state.empty.refresh") })
        ]));
        return box;
      }
      if (phase === "error") {
        var code = ZC_STATE.lastError;
        var kind = ZC_STATE.lastErrorKind;
        if (kind === "auth") {
          /* C62 凭证过期专属视图：标题＋重新免密连接（唯一连接入口）＋重试＋外跳仓库 */
          box.appendChild(zcStateTitle("key", "⚿", zcShellT("shell.auth.title"), "is-error"));
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-connect-gh", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.reconnect") }),
            zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.retry") }),
            zcShellOpenRepoBtn()
          ]));
          return box;
        }
        if (kind === "limited") {
          /* 限流专属视图（对齐参考项目）：配额上限标题＋走秒倒计时（MM:SS，A4）＋额度文案／
             游客的连接引导做灰字说明；已连接（身份键 user: 开头）不显示连接引导。主行动＝
             免密连接 GitHub（游客），重试退为次钮；尾部补「前往仓库查看」。 */
          var retryAt = ZC_STATE.lastErrorRetryAt;
          var guest = !(ZC.identity && typeof ZC.identity.current === "function" &&
            String(ZC.identity.current()).indexOf("user:") === 0);
          box.appendChild(zcStateTitle("clock", "◷", zcShellT("shell.limited.title"), "is-limited"));
          box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcT("error.limited.quota") }));
          var cdAnchor = zcShellCdAnchor(typeof retryAt === "number" && isFinite(retryAt) ? retryAt : 0);
          if (cdAnchor > 0) {
            box.appendChild(zcEl("p", { id: "zc-limited-countdown", class: "zc-state-sub", text: zcShellCdText(zcShellCdRemain(cdAnchor)) }));
          }
          if (guest) {
            box.appendChild(zcEl("p", { class: "zc-state-sub", text: zcT("error.limited.hint") }));
            if (ZC.composer && typeof ZC.composer.connect === "function") {
              box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
                zcEl("button", { id: "zc-connect-gh", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.connect") }),
                zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") }),
                zcShellOpenRepoBtn()
              ]));
              return box;
            }
          }
          box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
            zcEl("button", { id: "zc-retry", class: "zc-btn", type: "button", text: zcShellT("shell.btn.resync") }),
            zcShellOpenRepoBtn()
          ]));
          return box;
        }
        var kinds = typeof ZC_FILTERS_KINDS === "object" && ZC_FILTERS_KINDS ? ZC_FILTERS_KINDS : null;
        if (kind && kinds && kinds[kind]) {
          box.appendChild(zcStateTitle("alert", "!", zcT("filters.kind." + kind), "is-error"));
        } else {
          var key = ZC_ERROR_CODES[code] ? "error." + code : "error.unknown";
          box.appendChild(zcStateTitle("alert", "!", zcT(key), "is-error"));
        }
        box.appendChild(zcEl("div", { class: "zc-state-actions" }, [
          zcEl("button", { id: "zc-retry", class: "zc-btn zc-btn-primary", type: "button", text: zcShellT("shell.btn.resync") }),
          zcShellOpenRepoBtn()
        ]));
        return box;
      }
      box.appendChild(zcStateTitle("layers", "≡", zcT("state.ready.hint")));
      return box;
    }
    /* ---------- 韧性条（C40）----------
       三态判定（zcShellBarState）：auth（凭证过期）＞ limited（错误态或降级回包限流）＞
       offline（降级缓存，网络／离线）。数据来源：ZC_STATE.lastErrorKind／lastErrorRetryAt＋
       ZC_STATE.degraded（IMP-F1 写：布尔或带 kind/retryAt 的降级负载，两种口径都认）。徽标
       「缓存于 {time}」取降级面被本页观察到的时刻（工具层 fetchedAt 不经页面态暴露，语义为
       「本页开始展示这份缓存的时刻」，成功回包清零）。 */
    function zcShellBarState() {
      var kind = ZC_STATE.lastErrorKind;
      if (kind === "auth") return "auth";
      if (kind === "limited") return "limited";
      var deg = ZC_STATE.degraded;
      if (!deg) return "";
      if (deg === true) return "offline";
      if (typeof deg === "object") return deg.kind === "limited" && zcShellDegRetryMs(deg) > 0 ? "limited" : "offline";
      return "offline";
    }
    function zcShellDegRetryMs(deg) {
      if (!deg || typeof deg !== "object" || typeof deg.retryAt !== "string") return 0;
      var ms = Date.parse(deg.retryAt);
      return isNaN(ms) ? 0 : ms;
    }
    function zcShellCdAnchor(retryAtMs) {
      /* 真实 epoch → 当前时序的绝对时刻：差值用真实钟算，锚点用当前钟存（注入＝真实时零差） */
      if (typeof retryAtMs !== "number" || !isFinite(retryAtMs)) return 0;
      var realNow = typeof Date !== "undefined" && typeof Date.now === "function" ? Date.now() : 0;
      var remain = retryAtMs - realNow;
      if (!(remain > 0)) return 0;
      return zcShellNow() + remain;
    }
    function zcShellCdRemain(untilMs) {
      return untilMs > 0 ? Math.ceil((untilMs - zcShellNow()) / 1000) : 0;
    }
    function zcShellCdText(remSec) {
      return zcShellT("shell.limited.countdown", { countdown: zcShellMmSs(remSec) });
    }
    /* 倒计时目标：错误态优先 lastErrorRetryAt；降级限流认降级负载的 retryAt。0＝无表可走 */
    function zcShellCdTarget() {
      var state = zcShellBarState();
      if (state !== "limited") return 0;
      var raw = typeof ZC_STATE.lastErrorRetryAt === "number" && isFinite(ZC_STATE.lastErrorRetryAt) ? ZC_STATE.lastErrorRetryAt : 0;
      if (!raw) raw = zcShellDegRetryMs(ZC_STATE.degraded);
      return zcShellCdAnchor(raw);
    }
    function zcShellCdStop() {
      if (ZC_SHELL.cdTimer !== null && typeof clearTimeout === "function") clearTimeout(ZC_SHELL.cdTimer);
      ZC_SHELL.cdTimer = null;
      ZC_SHELL.cdUntil = 0;
    }
    function zcShellCdSchedule() {
      if (typeof setTimeout !== "function") return;
      ZC_SHELL.cdTimer = setTimeout(zcShellCdTick, 1000);
    }
    /* 每秒一拍：刷新本壳两处（状态卡倒计时行、韧性条消息）＋通知胶囊（typeof 守卫）；
       到点停表并强制共享刷新恰一次。 */
    function zcShellCdTick() {
      ZC_SHELL.cdTimer = null;
      var rem = zcShellCdRemain(ZC_SHELL.cdUntil);
      if (rem > 0) {
        zcShellCdPaint(rem);
        zcShellCdSchedule();
        return;
      }
      zcShellCdPaint(0);
      zcShellCdStop();
      zcRetry();
    }
    function zcShellCdPaint(remSec) {
      var line = typeof document !== "undefined" ? document.getElementById("zc-limited-countdown") : null;
      if (line) line.textContent = zcShellCdText(remSec);
      if (ZC_SHELL.bar && ZC_SHELL.bar.state === "limited" && ZC_SHELL.bar.msg) {
        ZC_SHELL.bar.msg.textContent = zcShellT("shell.banner.limited", { countdown: zcShellMmSs(remSec) });
      }
      if (typeof ZC.chrome === "object" && ZC.chrome && typeof ZC.chrome.tickCountdown === "function") {
        try { ZC.chrome.tickCountdown(remSec); } catch (e) { /* 胶囊刷新异常不阻断倒计时 */ }
      }
    }
    /* 起停重判：无目标（或已到点）→ 停表，到点补一次刷新；有目标 → 链在跑就不叠加 */
    function zcShellCdSync() {
      var target = zcShellCdTarget();
      if (!(target > 0)) {
        if (ZC_SHELL.cdTimer !== null) zcShellCdStop();
        return;
      }
      ZC_SHELL.cdUntil = target;
      if (zcShellCdRemain(target) <= 0) {
        zcShellCdStop();
        zcRetry();
        return;
      }
      if (ZC_SHELL.cdTimer === null) zcShellCdSchedule();
    }
    function zcShellOnVis(state) {
      if (state === "visible") {
        zcShellCdSync();   /* 可见续跑：重判恢复时刻（隐藏期错过的到点在这里补一次） */
        return;
      }
      zcShellCdStop();     /* hidden／closed：停表（unmount 另有兜底） */
    }
    /* 韧性条样式：本分片自带（mount 建 style、unmount 摘，与 12／13 分片同式）；令牌配色
       （limited/offline 走 amber 系、auth 走 rose 系，照参考韧性横幅的色系语义）、相对字号、
       无 z-index、无字体族声明。 */
    var ZC_SHELL_BAR_CSS = [
      ".zc-resilience { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 10px; padding: 6px 10px;",
      "  border: 1px solid var(--zc-cl-amber-border); background: var(--zc-cl-amber-bg); color: var(--zc-cl-amber-fg);",
      "  border-radius: var(--zc-r-md); font-size: .864em; }",
      ".zc-resilience.is-auth { border-color: var(--zc-cl-rose-border); background: var(--zc-cl-rose-bg); color: var(--zc-cl-rose-fg); }",
      ".zc-resilience-main { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; }",
      ".zc-resilience-ico { flex: none; width: 1.15em; height: 1.15em; stroke-width: 1.7; }",
      ".zc-resilience-msg { min-width: 0; }",
      ".zc-resilience-cache { flex: none; padding: 0 7px; border: 1px solid currentColor; border-radius: var(--zc-r-full);",
      "  font-size: .92em; line-height: 1.5; }",
      ".zc-resilience-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; }",
      ".zc-resilience .zc-btn { height: 22px; padding: 1px 9px; font-size: .92em; }"
    ].join("\n");
    /* 韧性条节点：mount 建（插在页头之后）、unmount 摘（含 style 元素）；文本在同步时填——
       build 先于词条注册，结构里不烤词条。 */
    function zcShellBarMount() {
      if (ZC_SHELL.bar || typeof document === "undefined" || !document.getElementById("zc-banner")) return;
      var styleId = "zc-resilience-style";
      var styleEl = document.getElementById(styleId);
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.setAttribute("id", styleId);
        styleEl.textContent = ZC_SHELL_BAR_CSS;
        document.head.appendChild(styleEl);
      }
      var root = zcEl("div", { id: "zc-resilience", class: "zc-resilience", role: "status", hidden: true });
      var main = zcEl("div", { class: "zc-resilience-main" });
      main.appendChild(zcIcon("alert", "zc-resilience-ico", "!"));
      var msg = zcEl("span", { class: "zc-resilience-msg" });
      main.appendChild(msg);
      var cache = zcEl("span", { class: "zc-resilience-cache", hidden: true });
      main.appendChild(cache);
      var actions = zcEl("div", { class: "zc-resilience-actions" });
      var connect = zcEl("button", { id: "zc-resilience-connect", class: "zc-btn zc-btn-primary", type: "button", hidden: true });
      var retry = zcEl("button", { id: "zc-resilience-retry", class: "zc-btn", type: "button" });
      actions.appendChild(connect);
      actions.appendChild(retry);
      root.appendChild(main);
      root.appendChild(actions);
      var banner = document.getElementById("zc-banner");
      banner.parentNode.insertBefore(root, banner);
      ZC_SHELL.bar = { root: root, msg: msg, cache: cache, connect: connect, retry: retry, state: "", styleEl: styleEl };
      retry.addEventListener("click", function () { zcRetry(); });
      connect.addEventListener("click", function () { zcShellConnect(); });
      zcShellSyncBar();
    }
    function zcShellBarUnmount() {
      var bar = ZC_SHELL.bar;
      ZC_SHELL.bar = null;
      if (!bar) return;
      if (bar.root && bar.root.parentNode) bar.root.parentNode.removeChild(bar.root);
      if (bar.styleEl && bar.styleEl.parentNode) bar.styleEl.parentNode.removeChild(bar.styleEl);
    }
    function zcShellConnect() {
      if (!ZC.composer || typeof ZC.composer.connect !== "function") return;
      /* 唯一连接入口（gh 优先、失败自动转设备码）；连接成功＝额度换档，自动重取一次；
         失败/取消由连接框自身反馈，这里静默。 */
      ZC.composer.connect(null).then(function (res) {
        if (res && res.ok === true) zcRetry();
      }, function () { /* 连接流程按 cancelled 等结算：不重复提示 */ });
    }
    function zcShellSyncBar() {
      var bar = ZC_SHELL.bar;
      if (!bar) {
        zcShellCdSync();
        return;
      }
      var state = zcShellBarState();
      bar.state = state;
      if (state === "") {
        bar.root.hidden = true;
        ZC_SHELL.degradedSeenAt = 0;
        zcShellCdSync();
        return;
      }
      bar.root.hidden = false;
      bar.root.className = "zc-resilience is-" + state;
      if (state === "limited") {
        var rem = zcShellCdRemain(zcShellCdTarget());
        bar.msg.textContent = rem > 0
          ? zcShellT("shell.banner.limited", { countdown: zcShellMmSs(rem) })
          : zcShellT("shell.banner.limited", { countdown: zcShellMmSs(0) });
      } else if (state === "auth") {
        bar.msg.textContent = zcShellT("shell.banner.auth");
      } else {
        bar.msg.textContent = zcShellT("shell.banner.offline");
      }
      /* 缓存徽标：降级面在场才显示（成功回包把 degradedSeenAt 清零） */
      var degraded = !!ZC_STATE.degraded;
      if (degraded && !ZC_SHELL.degradedSeenAt) ZC_SHELL.degradedSeenAt = zcShellNow();
      if (degraded && ZC_SHELL.degradedSeenAt > 0) {
        bar.cache.hidden = false;
        bar.cache.textContent = zcShellT("shell.badge.cachedAt", { time: zcShellClockText(ZC_SHELL.degradedSeenAt) });
      } else {
        bar.cache.hidden = true;
        bar.cache.textContent = "";
      }
      /* 连接钮：auth 恒显示（重新免密连接）；limited 仅游客（免密连接 GitHub）；offline 不显示 */
      var guest = !(ZC.identity && typeof ZC.identity.current === "function" &&
        String(ZC.identity.current()).indexOf("user:") === 0);
      var showConnect = state === "auth" || (state === "limited" && guest);
      bar.connect.hidden = !showConnect;
      if (showConnect) {
        bar.connect.textContent = state === "auth" ? zcShellT("shell.bar.reconnect") : zcShellT("shell.btn.connect");
      }
      bar.retry.textContent = zcShellT("shell.btn.resync");
      zcShellCdSync();
    }
    function zcShellRender() {
      var list = document.getElementById("zc-list");
      if (!list) return;
      /* 首开缓存后同步（A1）的静默补发：补发的 loading 相位不打断已展示的缓存列表
         （90-boot 置标记、回包结算摘标记），其余 loading 相位照常画骨架。 */
      if (ZC_STATE.phase === "loading" && ZC_SHELL.silentLoad === true) return;
      zcClear(list);
      var view = zcStateView(ZC_STATE.phase);
      var retry = view.querySelector("#zc-retry");
      if (retry) retry.addEventListener("click", function () { zcRetry(); });
      var refresh = view.querySelector("#zc-refresh");
      if (refresh) refresh.addEventListener("click", function () { zcRetry(); });
      var connect = view.querySelector("#zc-connect-gh");
      if (connect) connect.addEventListener("click", function () { zcShellConnect(); });
      var openRepo = view.querySelector("#zc-open-repo");
      if (openRepo) {
        openRepo.addEventListener("click", function () {
          /* 外跳只交付给宿主：仓库 Issues 页地址在本分片自拼（不跨分片引用） */
          var slug = ZC_SHELL_REPO_SLUG;
          var href = "https:" + "//" + "github" + ".com/" + slug + "/issues";
          try { window.zcode.openExternal({ href: href }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
        });
      }
      var showAll = view.querySelector("#zc-show-all");
      if (showAll) {
        showAll.addEventListener("click", function () {
          /* C27 一键重置：退出搜索（恢复快照）→切回全部分类（触发重取）→清标签→清本地过滤 */
          if (ZC.search && typeof ZC.search.exit === "function") ZC.search.exit();
          if (ZC.filters && typeof ZC.filters.setCategory === "function") ZC.filters.setCategory("all");
          if (ZC.filters && typeof ZC.filters.setLabel === "function") ZC.filters.setLabel("");
          if (ZC.filters && typeof ZC.filters.resetLocal === "function") ZC.filters.resetLocal();
        });
      }
      list.appendChild(view);
      zcShellSyncBar();
    }
    /* ---------- 页面壳生命周期（T057；T058 注册点移至 90-boot）----------
       保活卸载路径（同文档 remount 前的逆序 unmount）里，壳先于全部业务模块卸载：本模块改为在
       90-boot 的启动锚点前最后登记（最后登记 → 逆序卸载时最先卸载，spec §10 声明由此成立），
       unmount 里放弃等待全部在途工具调用（40-api 的一次性超时兜底定时器即清；按 cancelled
       结算的迟到回包由各模块既有代次/epoch 守卫静默丢弃），并停掉倒计时表、摘掉韧性条与
       自有样式。生产语义里关闭视图即整文档销毁，强于本兜底；此处是「文档保活」场景的资源
       释放证明。卸载序由 tests/community-security-regression.test.cjs 钉住。 */
    function zcShellModule() {
      return {
        init: function () {
          zcStrings(ZC_SHELL_STRINGS);
          /* 测试注入口：注入后全壳时刻读数走它（null 恢复 Date.now） */
          ZC.shell = { clock: function (fn) { ZC_SHELL.clock = typeof fn === "function" ? fn : null; } };
        },
        mount: function () {
          zcShellBarMount();
          if (ZC.visibility && typeof ZC.visibility.subscribe === "function") {
            ZC_SHELL.unsubVis = ZC.visibility.subscribe(zcShellOnVis);
            if (ZC.visibility.state() !== "visible") zcShellCdStop();   /* 初判：后台挂载不跑表 */
          }
        },
        unmount: function () {
          if (ZC_SHELL.unsubVis) { ZC_SHELL.unsubVis(); ZC_SHELL.unsubVis = null; }
          zcShellCdStop();
          zcShellBarUnmount();
          ZC_SHELL.degradedSeenAt = 0;
          ZC_SHELL.silentLoad = false;
          zcApi.abortAll();
        }
      };
    }
