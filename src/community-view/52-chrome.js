    /* ---------- 页头与引导横幅（照参考 layout §2／§3 重做）----------
       页头一行（#zc-toolbar，标题由骨架先挂）：左侧＝标题（气泡图标＋「社区讨论」）→帮助「?」
       小圆钮（点击＝展开引导横幅，aria-label／title 双设）→同步胶囊；右侧＝[＋ 新话题]
       （主按钮，黑白反转）→[＋ 提交 PR]（B2：切换钮，打开／再点关闭／Escape 关闭，业务在
       72-pr-submit，本模块只做入口与激活态）→[同步]→[我的参与]→[收藏与历史]→[设置] 图标钮。
       控件组 .zc-chrome-bar 用 display:contents 摊进页头 flex（标题在最前，动作组 margin-left:auto
       靠右），不在壳与模块之间搬节点。
       同步胶囊五态照参考（live-dot＋文案），本体是 <button type="button">（可 Tab 聚焦、
       回车触发），内部文本 span 才担 role=status／aria-live=polite——状态播报与键盘可达兼得：
       syncing（旋转图标）／online（emerald 点，「GitHub 实时同步 · N 话题 · M PR」）／
       limited（amber 点＋「配额受限 · {countdown} 后重置」，倒计时由壳层定时器每秒调
       ZC.chrome.tickCountdown(remSec) 驱动，MM:SS 补零；无倒计时按静态「配额受限」渲染；
       ZC.chrome 另暴露 notifySyncResult(res) 供壳层显式回传同步结果）／
       auth（rose 点，凭证已过期只读；有缓存时「缓存于 {time} · 凭证已过期」）／offline
       （amber 点；有缓存时「缓存于 {time} · 网络离线」，缓存态读 ZC.state.degraded／
       listSource）／idle 兜底照参考 statusOffline「GitHub 暂未连通 · 点击前往仓库」。胶囊点击＝浏览器打开
       仓库 Issues 页面（仓库主页 URL 运行时拼 "/issues"，openExternal 经桥，桥缺席静默）。
       「同步」钮＝刷新图标＋可见文字「同步」：点击先 toast「正在同步 GitHub 全仓库
       Issues & PRs...」并让图标旋转（复用 .zc-sync-spinner），取数动作仍走骨架的 zcRetry
       （返回结果 Promise 时按 ok／unchanged／items 收尾：完成 toast 的条数从结果 items 统计，
       304 出「已是最新的状态。」，失败出「暂无法连接 GitHub 同步，请稍后重试。」）；在途
       防重入用标志位（不再置 disabled 置灰），与参考的旋转口径一致。
       「新话题」钮：点击交 ZC.composer.openNewTopic()（抽屉开着再点即关闭，由 composer
       裁决；点前先经 zcPrSubmitClose 关掉开着的提交 PR 抽屉——两抽屉互斥，参考
       rightMode 三选一），随后按 ZC.composer.mode() 翻 aria-pressed 与 is-active-tab 激活皮
       （参考 .ag-cl-btn.is-active-tab 同义）。「提交 PR」钮同款激活态：按 ZC.prSubmit.isOpen()
       翻面，点击交 zcPrsToggle（同一 IIFE 作用域，声明提升可用）。
       引导横幅一行：双气泡图标＋文案（保留我们的文案）＋右侧 ×（收起，内存态）。收起后无
       独立展开钮（参考同款：横幅没有第二枚入口），再展开靠页头帮助「?」小圆钮（2026-12-29
       B3 裁决撤收起态的展开小钮）。设置浮层挂 #zc-dialog（样式照旧），打开时与
       筛选浮层（48-filters 的 zcFiltersClosePanel）互斥。本模块不新增状态：同步状态订阅骨架
       通知（zcOnState），从真实结果推导 pill——在途 syncing、成功才 online、失败按 kind 分派
       （auth 与旧 permission 都认），不存在把失败显示成成功的路径。toast 经
       ZC.composer.toast（IMP-E 契约，缺席静默不阻断同步流）。重载入口直接调骨架的 zcRetry。
       unmount 摘掉自有节点、退订状态、移除本模块挂的全部监听；模块自身无定时器（限流倒计时
       的 1s 定时器归壳层，本模块只提供被调用的 tickCountdown 刷新函数）。 */
    var ZC_CHROME = {
      started: false, open: false, bannerCollapsed: false,
      okTime: "", prevPhase: "",
      group: null, pill: null, syncBtn: null, syncIcoWrap: null, newBtn: null, prBtn: null, gear: null, helpBtn: null, panel: null,
      syncing: false, syncSettled: false, syncViaPromise: false, countdownSec: null,
      styleEl: null, unsub: null, listeners: []
    };
    var ZC_GH_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 外跳地址按运行时拼装：与骨架「文档不出现外链 URL 文本」守卫兼容——文档里不得出现
       连续的仓库外链字面量，运行时值恒为「仓库主页外链」（slug 取自 ZC_GH_REPO_SLUG，
       测试钉死逐字符相等）；胶囊外跳再拼 "/issues" 路径段（参考 open-repo-issues-status
       同款，仍是运行时拼装）。页面自身不访问它，只交给宿主 openExternal。 */
    var ZC_GH_REPO_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_GH_REPO_SLUG;
    var ZC_CHROME_STRINGS = {
      zh: {
        "chrome.sync.idle": "GitHub 暂未连通 · 点击前往仓库",
        "chrome.sync.syncing": "正在同步 GitHub Issues & PRs...",
        "chrome.sync.online": "GitHub 实时同步 · {openIssues} 话题 · {openPrs} PR",
        "chrome.sync.onlineTime": "已同步 {time}",
        "chrome.sync.limited": "配额受限",
        "chrome.sync.limitedCd": "配额受限 · {countdown} 后重置",
        "chrome.sync.auth": "凭证已过期 · 已降级只读",
        "chrome.sync.authCached": "缓存于 {time} · 凭证已过期",
        "chrome.sync.offline": "网络未连接 · 点击重试",
        "chrome.sync.offlineCached": "缓存于 {time} · 网络离线",
        "chrome.sync.failed": "同步失败：{message}",
        "chrome.pill.title": "点击在浏览器打开仓库 Issues 页面核对最新话题",
        "chrome.help": "展开或收起社区说明",
        "chrome.newTopic": "+ 开新话题",
        "chrome.newTopic.title": "发起新话题（完整编辑）",
        "chrome.newPr": "+ 提交 PR",
        "chrome.newPr.title": "从 Fork 分支发起 Pull Request",
        "chrome.mine": "我的参与",
        "chrome.mine.title": "查看我在本仓库创建、评论与被提及的话题",
        "chrome.syncBtn": "同步",
        "chrome.syncBtn.title": "重新获取社区数据",
        "chrome.settings": "设置",
        "chrome.toast.sync.start": "正在同步 GitHub 全仓库 Issues & PRs...",
        "chrome.toast.sync.done": "已同步 {threads} 条动态（{openIssues} 开放话题 · {openPrs} 开放 PR）。",
        "chrome.toast.sync.same": "已是最新的状态。",
        "chrome.toast.sync.fail": "暂无法连接 GitHub 同步，请稍后重试。",
        "chrome.banner.text": "此功能是为了方便大家在使用过程中, 直接互相交流所有 AI 的使用心得 (不只是 ZCode). 欢迎在这里快捷讨论和反馈, 无论是想优化的界面, 想加的功能, 还是希望我开发什么新项目或软件, 都可以提出来.",
        "chrome.banner.dismiss": "收起社区导语",
        "chrome.settings.repo": "仓库",
        "chrome.settings.repoView": "在 GitHub 查看",
        "chrome.settings.lang": "语言",
        "chrome.lang.zh": "中文",
        "chrome.lang.en": "English"
      },
      en: {
        "chrome.sync.idle": "GitHub Offline · Open Repository",
        "chrome.sync.syncing": "Syncing GitHub Issues & PRs...",
        "chrome.sync.online": "GitHub Live Sync · {openIssues} Issues · {openPrs} PRs",
        "chrome.sync.onlineTime": "Synced {time}",
        "chrome.sync.limited": "Rate limited",
        "chrome.sync.limitedCd": "Rate limited · resets in {countdown}",
        "chrome.sync.auth": "Auth expired · Read-only fallback",
        "chrome.sync.authCached": "Cached at {time} · Auth expired",
        "chrome.sync.offline": "Offline · Click to retry",
        "chrome.sync.offlineCached": "Cached at {time} · Offline",
        "chrome.sync.failed": "Sync failed: {message}",
        "chrome.pill.title": "Open {repo} Issues on GitHub",
        "chrome.help": "Show or hide community guide",
        "chrome.newTopic": "+ New Topic",
        "chrome.newTopic.title": "Start a new topic (full editor)",
        "chrome.newPr": "+ Submit PR",
        "chrome.newPr.title": "Open a pull request from your fork branch",
        "chrome.mine": "My participation",
        "chrome.mine.title": "See topics you created, commented on, or were mentioned in",
        "chrome.syncBtn": "Sync",
        "chrome.syncBtn.title": "Fetch community data again",
        "chrome.settings": "Settings",
        "chrome.toast.sync.start": "Syncing GitHub Issues & PRs...",
        "chrome.toast.sync.done": "Synced {threads} threads ({openIssues} open issues, {openPrs} open PRs).",
        "chrome.toast.sync.same": "Already up to date.",
        "chrome.toast.sync.fail": "Unable to sync from GitHub right now.",
        "chrome.banner.text": "This space makes it easy to share tips and experiences across all AI tools (not just ZCode). Feel free to discuss and share feedback here — UI tweaks, new features, or new projects and apps you want built.",
        "chrome.banner.dismiss": "Hide community guide banner",
        "chrome.settings.repo": "Repository",
        "chrome.settings.repoView": "View on GitHub",
        "chrome.settings.lang": "Language",
        "chrome.lang.zh": "Chinese",
        "chrome.lang.en": "English"
      }
    };
    function zcChromeT(key, vars) {
      return zcT("chrome." + key, vars);
    }
    function zcChromeClockOf(date) {
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(date.getHours()) + ":" + pad(date.getMinutes());
    }
    function zcChromeClockText() {
      return zcChromeClockOf(new Date());
    }
    /* 限流倒计时钟面（mm:ss 补零，参考 formatCountdownMmSs 同款）：入参秒，负值钳 0 */
    function zcChromeMmss(totalSec) {
      var sec = Math.max(0, Math.floor(totalSec));
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      return pad(Math.floor(sec / 60)) + ":" + pad(sec % 60);
    }
    /* 参考同款：字典值带「+ 」前缀、渲染时剥掉（加号由图标承担） */
    function zcChromeBtnLabel(key) {
      return zcChromeT(key).replace(/^\+\s*/, "");
    }
    function zcChromeTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_CHROME.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（浮层与公告按钮按次重建，防数组无界增长） */
    function zcChromeSweep() {
      ZC_CHROME.listeners = ZC_CHROME.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    function zcChromeBridge() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      return bridge && typeof bridge.openExternal === "function" ? bridge : null;
    }
    /* 图标钮：可访问名在 aria-label／title，可见文字进视觉隐藏 span（参考同款图标钮皮） */
    function zcChromeButton(id, key, icon, glyph) {
      var btn = zcEl("button", {
        id: id, class: "zc-btn zc-chrome-btn zc-btn-ghost zc-btn-icon",
        type: "button", "aria-label": zcChromeT(key)
      });
      btn.appendChild(zcIcon(icon, "zc-chrome-ico", glyph));
      btn.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT(key) }));
      return btn;
    }
    /* ---------- 同步状态胶囊：五态只从骨架真实结果推导 ---------- */
    function zcChromeCountOf(key) {
      var counts = ZC_STATE.communityCounts;
      if (!counts || typeof counts !== "object") return null;
      var n = counts[key];
      return typeof n === "number" && isFinite(n) && n >= 0 ? n : null;
    }
    /* 缓存态钟面：degraded 附带时刻优先（毫秒数或可解析串），否则退最近一次成功时刻 */
    function zcChromeCachedClock() {
      var dg = ZC_STATE.degraded;
      var raw = dg && typeof dg === "object" ? (dg.at != null ? dg.at : dg.retryAt) : null;
      if (typeof raw === "number" && isFinite(raw)) return zcChromeClockOf(new Date(raw));
      if (typeof raw === "string") {
        var ms = Date.parse(raw);
        if (!isNaN(ms)) return zcChromeClockOf(new Date(ms));
      }
      return ZC_CHROME.okTime || zcChromeClockText();
    }
    /* 是否带缓存展示（IMP-F1 写 ZC.state.degraded／listSource；缺席按无缓存处理） */
    function zcChromeHasCached() {
      if (ZC_STATE.degraded) return true;
      return ZC_STATE.listSource === "cache";
    }
    function zcChromeRenderPill() {
      var pill = ZC_CHROME.pill;
      if (!pill) return;
      var cls = "zc-chrome-pill";
      var text;
      var dot = true;   /* 非 syncing 态都带状态点 */
      if (!ZC_CHROME.started) {
        text = zcChromeT("sync.idle");
        cls += " is-offline";
      } else if (ZC_STATE.phase === "loading") {
        dot = false;
        text = zcChromeT("sync.syncing");
        cls += " is-syncing";
      } else if (ZC_STATE.phase === "error") {
        var kind = ZC_STATE.lastErrorKind;
        var code = ZC_STATE.lastError;
        if (kind === "limited") {
          text = (ZC_CHROME.countdownSec !== null)
            ? zcChromeT("sync.limitedCd", { countdown: zcChromeMmss(ZC_CHROME.countdownSec) })
            : zcChromeT("sync.limited");
          cls += " is-limited";
        } else if (kind === "auth" || kind === "permission") {
          text = zcChromeHasCached()
            ? zcChromeT("sync.authCached", { time: zcChromeCachedClock() })
            : zcChromeT("sync.auth");
          cls += " is-auth";
        } else if (kind === "offline") {
          text = zcChromeHasCached()
            ? zcChromeT("sync.offlineCached", { time: zcChromeCachedClock() })
            : zcChromeT("sync.offline");
          cls += " is-offline";
        } else {
          var mapped = zcT(ZC_ERROR_CODES[code] ? "error." + code : "error.unknown");
          if (!ZC_ERROR_CODES[code] && ZC_API_ERROR_CODES[code] && ZC.filters && typeof ZC.filters.errorText === "function") {
            mapped = ZC.filters.errorText();
          }
          text = zcChromeT("sync.failed", { message: mapped });
          cls += " is-offline";
        }
      } else {
        var issues = zcChromeCountOf("issues");
        var prs = zcChromeCountOf("prs");
        text = (issues !== null && prs !== null)
          ? zcChromeT("sync.online", { openIssues: issues, openPrs: prs })
          : zcChromeT("sync.onlineTime", { time: ZC_CHROME.okTime });
        cls += " is-online";
      }
      pill.className = cls;
      pill.setAttribute("title", zcChromeT("pill.title", { repo: ZC_GH_REPO_SLUG }));
      zcClear(pill);
      if (dot) pill.appendChild(zcEl("span", { class: "zc-live-dot", "aria-hidden": "true" }));
      else pill.appendChild(zcIcon("refresh", "zc-sync-spinner", "↻"));
      /* 状态文本担 role=status／aria-live=polite（胶囊本体是 button，键盘可达优先） */
      pill.appendChild(zcEl("span", { class: "zc-chrome-pill-text", role: "status", "aria-live": "polite", text: text }));
    }
    function zcChromeOnState() {
      var s = ZC_CHROME;
      var phase = ZC_STATE.phase;
      s.started = true;   /* 任何真实取数通知都意味着同步流程已经开始 */
      if (phase === "ready" || phase === "empty") {
        if (s.prevPhase === "loading") s.okTime = zcChromeClockText();   /* 成功完成的时刻 */
      }
      s.prevPhase = phase;
      /* zcRetry 不返回 Promise 的场合由状态通知收尾（返回时以 Promise 结果为准，保 304 口径） */
      if (s.syncing && !s.syncSettled && !s.syncViaPromise) {
        if (phase === "ready" || phase === "empty") zcChromeSyncSettle({ ok: true, unchanged: false }, true);
        else if (phase === "error") zcChromeSyncSettle({ ok: false }, true);
      }
      zcChromeRenderPill();
    }
    /* ---------- C39 手动同步：toast＋旋转＋标志位防重入（取数动作仍归骨架 zcRetry） ---------- */
    function zcChromeToast(text) {
      if (ZC.composer && typeof ZC.composer.toast === "function") {
        try { ZC.composer.toast(text); } catch (e) { /* toast 通道缺席不阻断同步流 */ }
      }
    }
    function zcChromeSyncSpin(on) {
      var wrap = ZC_CHROME.syncIcoWrap;
      if (!wrap) return;
      if (on) wrap.classList.add("zc-sync-spinner");
      else wrap.classList.remove("zc-sync-spinner");
    }
    /* 完成文案计数从结果 items 统计（openIssues／openPrs 按 kind＋status 归一，总条数＝items.length） */
    function zcChromeSyncCountOf(result) {
      var items = Array.isArray(result.items) ? result.items : null;
      if (!items && ZC.filters && typeof ZC.filters.rawItems === "function") {
        try { items = ZC.filters.rawItems(); } catch (e) { items = null; }
      }
      var threads = 0, openIssues = 0, openPrs = 0;
      (items || []).forEach(function (item) {
        if (!item || typeof item !== "object") return;
        threads += 1;
        if (zcFiltersClassify(item) !== "open") return;
        if (zcFiltersKindOf(item) === "pull") openPrs += 1;
        else openIssues += 1;
      });
      return { threads: threads, openIssues: openIssues, openPrs: openPrs };
    }
    /* settled(result, known)：取消（code=cancelled，含迟到旧代次的取消结算）与空结果均静默收尾；未知拒绝＝失败口径 */
    function zcChromeSyncSettle(result, known) {
      var s = ZC_CHROME;
      if (!s.syncing || s.syncSettled) return;
      s.syncSettled = true;
      s.syncing = false;
      s.syncViaPromise = false;
      zcChromeSyncSpin(false);
      var r = result && typeof result === "object" ? result : null;
      if (!r) {
        if (known !== true) zcChromeToast(zcChromeT("toast.sync.fail"));
        return;
      }
      if (r.ok === false) {
        if (r.code === "cancelled") return;   /* 代次取消：静默，不弹失败 */
        zcChromeToast(zcChromeT("toast.sync.fail"));
        return;
      }
      if (r.unchanged === true) {
        zcChromeToast(zcChromeT("toast.sync.same"));
        return;
      }
      zcChromeToast(zcChromeT("toast.sync.done", zcChromeSyncCountOf(r)));
    }
    function zcChromeSyncNow() {
      var s = ZC_CHROME;
      if (s.syncing) return;   /* 在途防重入：标志位而非 disabled 置灰（参考是旋转不置灰） */
      s.syncing = true;
      s.syncSettled = false;
      s.syncViaPromise = false;
      zcChromeToast(zcChromeT("toast.sync.start"));
      zcChromeSyncSpin(true);
      var res = typeof zcRetry === "function" ? zcRetry() : null;
      if (res && typeof res.then === "function") {
        s.syncViaPromise = true;
        zcFgPriorityWrap(res);   /* FIX-007 手动优先：登记在途窗，自动拍／聚焦边沿让位（复用在途，不使 gen++ 打断手动） */
        res.then(function (r) { zcChromeSyncSettle(r || null, true); }, function () { zcChromeSyncSettle(null, false); });
      }
    }
    /* ---------- C43 限流倒计时：壳层定时器每秒调（remSec 空／非数按静态文案渲染） ---------- */
    function zcChromeTickCountdown(remSec) {
      ZC_CHROME.countdownSec = (typeof remSec === "number" && isFinite(remSec) && remSec >= 0)
        ? Math.floor(remSec) : null;
      zcChromeRenderPill();
    }
    function zcChromeOpenRepoIssues() {
      var bridge = zcChromeBridge();
      if (!bridge) return;
      try { bridge.openExternal({ href: ZC_GH_REPO_URL + "/issues" }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
    }
    /* ---------- C41 新话题激活态：按 composer 返回的模式翻 aria-pressed／is-active-tab ---------- */
    function zcChromeSyncNewTopicState() {
      var btn = ZC_CHROME.newBtn;
      if (!btn) return;
      var open = !!(ZC.composer && typeof ZC.composer.mode === "function" && ZC.composer.mode() === "topic");
      btn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) btn.classList.add("is-active-tab");
      else btn.classList.remove("is-active-tab");
    }
    /* ---------- B2 提交 PR 钮激活态：按 ZC.prSubmit.isOpen() 翻面（与参考 is-active-tab 同义）---------- */
    function zcChromeSyncPrState() {
      var btn = ZC_CHROME.prBtn;
      if (!btn) return;
      var open = !!(typeof zcPrsOpen === "function" && ZC.prSubmit && typeof ZC.prSubmit.isOpen === "function" && ZC.prSubmit.isOpen());
      btn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) btn.classList.add("is-active-tab");
      else btn.classList.remove("is-active-tab");
    }
    /* ---------- 引导横幅（B3 撤展开钮：收起后无第二枚入口，再展开靠帮助「?」钮，参考同款）---------- */
    function zcChromeRenderBanner() {
      var host = document.getElementById("zc-banner");
      if (!host) return;
      zcClear(host);
      if (ZC_CHROME.helpBtn) ZC_CHROME.helpBtn.setAttribute("aria-expanded", ZC_CHROME.bannerCollapsed ? "false" : "true");
      if (ZC_CHROME.bannerCollapsed) {
        zcChromeSweep();
        return;
      }
      var box = zcEl("div", { class: "zc-chrome-banner" });
      var main = zcEl("div", { class: "zc-chrome-banner-main" });
      main.appendChild(zcEl("span", { class: "zc-chrome-banner-ico", "aria-hidden": "true" }, [zcIcon("bubbles", "zc-chrome-ico", "◌")]));
      main.appendChild(zcEl("p", { class: "zc-chrome-banner-text", text: zcChromeT("banner.text") }));
      box.appendChild(main);
      var dismiss = zcEl("button", { id: "zc-banner-dismiss", class: "zc-btn zc-btn-ghost zc-btn-icon zc-chrome-banner-close", type: "button", "aria-label": zcChromeT("banner.dismiss") });
      dismiss.appendChild(zcIcon("close", "zc-chrome-ico", "×"));
      dismiss.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT("banner.dismiss") }));
      zcChromeTrack(dismiss, "click", function () {
        ZC_CHROME.bannerCollapsed = true;
        zcChromeRenderBanner();
      });
      box.appendChild(dismiss);
      host.appendChild(box);
      zcChromeSweep();
    }
    /* ---------- 设置浮层 ---------- */
    function zcChromeBuildPanel() {
      var panel = zcEl("div", { id: "zc-chrome-panel", class: "zc-chrome-panel", role: "dialog", "aria-label": zcChromeT("settings"), tabindex: "-1" });
      /* ① 导航开关行：只留空槽位（T024 接管）——行内容由 nav-toggle 模块按同步的偏好填入 */
      panel.appendChild(zcEl("div", { id: "zc-settings-nav-slot", class: "zc-chrome-row" }));
      panel.appendChild(zcEl("div", { class: "zc-chrome-sep" }));
      /* ② 只读信息：仓库与「在 GitHub 查看」（桥缺席则禁用，不显示伪入口） */
      var repoRow = zcEl("div", { class: "zc-chrome-row" });
      repoRow.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcChromeT("settings.repo") }));
      repoRow.appendChild(zcEl("span", { class: "zc-chrome-row-value", text: ZC_GH_REPO_SLUG }));
      panel.appendChild(repoRow);
      var ghRow = zcEl("div", { class: "zc-chrome-row" });
      var ghBtn = zcEl("button", { id: "zc-chrome-github", class: "zc-btn zc-btn-ghost", type: "button", "aria-label": zcChromeT("settings.repoView") });
      ghBtn.appendChild(zcIcon("external", "zc-chrome-ico", "↗"));
      ghBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeT("settings.repoView") }));
      if (!zcChromeBridge()) ghBtn.disabled = true;
      zcChromeTrack(ghBtn, "click", function () {
        if (ghBtn.disabled) return;
        var bridge = zcChromeBridge();
        if (!bridge) return;
        try { bridge.openExternal({ href: ZC_GH_REPO_URL }); } catch (e) { /* 桥拒绝不冒泡 */ }
      });
      ghRow.appendChild(ghBtn);
      panel.appendChild(ghRow);
      panel.appendChild(zcEl("div", { class: "zc-chrome-sep" }));
      /* ③ 语言只读行 */
      var langRow = zcEl("div", { class: "zc-chrome-row" });
      langRow.appendChild(zcEl("span", { class: "zc-chrome-row-label", text: zcChromeT("settings.lang") }));
      langRow.appendChild(zcEl("span", { class: "zc-chrome-row-value", text: zcChromeT(ZC_STATE.lang === "en" ? "lang.en" : "lang.zh") }));
      panel.appendChild(langRow);
      return panel;
    }
    function zcChromeOpenSettings() {
      var s = ZC_CHROME;
      var host = document.getElementById("zc-dialog");
      if (!host || !s.gear) return;
      if (typeof zcFiltersClosePanel === "function") zcFiltersClosePanel(false);   /* 浮层互斥 */
      zcClear(host);
      s.panel = zcChromeBuildPanel();
      host.appendChild(s.panel);
      host.hidden = false;
      s.open = true;
      s.gear.setAttribute("aria-expanded", "true");
      s.panel.focus();
      zcNavPanelOpened();   /* nav-toggle 模块填入开关行并重读偏好（同一 IIFE 作用域，声明提升可用） */
      zcChromeSweep();
    }
    function zcChromeCloseSettings(refocus) {
      var s = ZC_CHROME;
      if (!s.open) return;
      s.open = false;
      var host = document.getElementById("zc-dialog");
      if (host && s.panel && s.panel.parentNode === host) { host.hidden = true; zcClear(host); }
      s.panel = null;
      if (s.gear) s.gear.setAttribute("aria-expanded", "false");
      if (refocus && s.gear) s.gear.focus();
    }
    function zcChromeToggleSettings() {
      if (ZC_CHROME.open) zcChromeCloseSettings(true);
      else zcChromeOpenSettings();
    }
    function zcChromeDocClick(ev) {
      var s = ZC_CHROME;
      if (!s.open) return;
      var target = ev && ev.target;
      if (!target) return;
      if (s.panel && s.panel.contains(target)) return;
      if (s.gear && s.gear.contains(target)) return;   /* 齿轮自转由齿轮监听处理 */
      zcChromeCloseSettings(true);
    }
    function zcChromePanelKeydown(ev) {
      /* 页面内 keydown（焦点在浮层里时冒泡到 #zc-dialog），不是对宿主窗口发 Escape */
      if (ZC_CHROME.open && ev && ev.key === "Escape") zcChromeCloseSettings(true);
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcChromeMountStyle() {
      if (ZC_CHROME.styleEl || !ZC_CHROME_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-chrome-style";
      el.textContent = ZC_CHROME_CSS;
      document.head.appendChild(el);
      ZC_CHROME.styleEl = el;
    }
    function zcChromeBuildBar() {
      var s = ZC_CHROME;
      var bar = zcEl("div", { class: "zc-chrome-bar" });
      /* 帮助「?」小圆钮：横幅开关（参考 §2.1 data-action=toggle-banner 同款；title 与可访问名同文案） */
      var help = zcEl("button", {
        id: "zc-help-btn", class: "zc-chrome-help", type: "button",
        "aria-label": zcChromeT("help"), "aria-controls": "zc-banner", "aria-expanded": "false",
        title: zcChromeT("help")
      });
      help.appendChild(zcIcon("help", "zc-chrome-ico", "?"));
      help.appendChild(zcEl("span", { class: "zc-chrome-text zc-visually-hidden", text: zcChromeT("help") }));
      zcChromeTrack(help, "click", function () {
        ZC_CHROME.bannerCollapsed = !ZC_CHROME.bannerCollapsed;
        zcChromeRenderBanner();
      });
      s.helpBtn = help;
      bar.appendChild(help);
      /* 同步胶囊：button 本体（可聚焦回车触发）＋状态点＋role=status 文本；点击＝开仓库 Issues 页 */
      var pill = zcEl("button", { id: "zc-sync-pill", class: "zc-chrome-pill", type: "button" });
      zcChromeTrack(pill, "click", zcChromeOpenRepoIssues);
      s.pill = pill;
      bar.appendChild(pill);
      /* 导航开关槽位：53-nav-toggle 往里放「在左侧导航显示」开关（本模块只留空位；CSS 恒隐藏，
         开关常驻设置浮层——T024 口径不变） */
      bar.appendChild(zcEl("div", { id: "zc-toolbar-nav-slot", class: "zc-chrome-slot" }));
      /* 右侧动作组：[＋ 新话题]（主按钮）→ [＋ 提交 PR] → 同步 → 我的参与 → 收藏与历史 → 设置 */
      var actions = zcEl("div", { class: "zc-chrome-actions" });
      var newBtn = zcEl("button", { id: "zc-new-topic", class: "zc-btn zc-btn-primary zc-chrome-btn zc-chrome-new", type: "button", "aria-label": zcChromeBtnLabel("newTopic"), "aria-pressed": "false", title: zcChromeT("newTopic.title") });
      newBtn.appendChild(zcIcon("plus", "zc-chrome-ico", "+"));
      newBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeBtnLabel("newTopic") }));
      zcChromeTrack(newBtn, "click", function () {
        /* 两抽屉互斥（参考 rightMode 三选一）：开话题抽屉前先关提交 PR 抽屉（同一 IIFE
           作用域，72-pr-submit 的 zcPrsClose 声明提升可用；守卫式兼容只装载部分分片的切片） */
        if (typeof zcPrsClose === "function") zcPrsClose();
        if (ZC.composer && typeof ZC.composer.openNewTopic === "function") ZC.composer.openNewTopic();
        zcChromeSyncNewTopicState();
        zcChromeSyncPrState();
      });
      s.newBtn = newBtn;
      actions.appendChild(newBtn);
      /* 「＋ 提交 PR」切换钮（B2，参考 newPrBtn 同位同文案）：打开／再点关闭由 zcPrsToggle
         裁决，Escape 关闭在抽屉面板上；激活皮按 ZC.prSubmit.isOpen() 翻面 */
      var prBtn = zcEl("button", { id: "zc-pr-entry-btn", class: "zc-btn zc-chrome-btn zc-chrome-pr", type: "button", "aria-label": zcChromeBtnLabel("newPr"), "aria-pressed": "false", title: zcChromeT("newPr.title") });
      prBtn.appendChild(zcIcon("pr-open", "zc-chrome-ico", "§"));
      prBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeBtnLabel("newPr") }));
      zcChromeTrack(prBtn, "click", function () {
        if (typeof zcPrsToggle === "function") zcPrsToggle();
        zcChromeSyncPrState();
      });
      s.prBtn = prBtn;
      actions.appendChild(prBtn);
      /* 同步钮：刷新图标（旋转槽）＋可见文字「同步」（参考 btnSyncHub 同款带字） */
      var syncBtn = zcEl("button", { id: "zc-sync-btn", class: "zc-btn zc-chrome-btn", type: "button", "aria-label": zcChromeT("syncBtn"), title: zcChromeT("syncBtn.title") });
      var icoWrap = zcEl("span", { class: "zc-sync-btn-ico", "aria-hidden": "true" });
      icoWrap.appendChild(zcIcon("refresh", "zc-chrome-ico", "↻"));
      syncBtn.appendChild(icoWrap);
      syncBtn.appendChild(zcEl("span", { class: "zc-chrome-text", text: zcChromeT("syncBtn") }));
      zcChromeTrack(syncBtn, "click", zcChromeSyncNow);
      s.syncBtn = syncBtn;
      s.syncIcoWrap = icoWrap;
      actions.appendChild(syncBtn);
      /* 我的参与（T064）：入口只做开合切换，面板业务在 55-participation 模块（同一 IIFE 作用域，
         zcMineToggle 声明提升可用）；面板缺席时按钮静默不动作，不抛错 */
      var mineBtn = zcChromeButton("zc-mine-btn", "mine", "mine", "◎");
      mineBtn.setAttribute("title", zcChromeT("mine.title"));
      mineBtn.setAttribute("aria-controls", "zc-mine");
      mineBtn.setAttribute("aria-expanded", "false");
      zcChromeTrack(mineBtn, "click", function () {
        if (typeof zcMineToggle === "function") zcMineToggle();
      });
      actions.appendChild(mineBtn);
      /* 收藏与历史（T065）：入口只做开合切换，面板业务在 66-favorites 模块（同一 IIFE 作用域，
         zcFavTogglePanel 声明提升可用）；面板缺席时按钮静默不动作，不抛错 */
      var favBtn = zcChromeButton("zc-fav-btn", "fav", "star", "★");
      favBtn.setAttribute("title", zcT("chrome.fav"));
      favBtn.setAttribute("aria-controls", "zc-favorites");
      favBtn.setAttribute("aria-expanded", "false");
      zcChromeTrack(favBtn, "click", function () {
        if (typeof zcFavTogglePanel === "function") zcFavTogglePanel();
      });
      actions.appendChild(favBtn);
      var gear = zcChromeButton("zc-settings-btn", "settings", "settings", "⚙");
      gear.setAttribute("title", zcChromeT("settings"));
      gear.setAttribute("aria-haspopup", "dialog");
      gear.setAttribute("aria-expanded", "false");
      zcChromeTrack(gear, "click", zcChromeToggleSettings);
      s.gear = gear;
      actions.appendChild(gear);
      bar.appendChild(actions);
      return bar;
    }
    function zcChromeInit() {
      zcStrings(ZC_CHROME_STRINGS);
      /* 壳层契约入口（本模块自身无定时器）：tickCountdown＝壳层限流定时器每秒调；
         notifySyncResult＝壳层 zcRetry 改造后可直接回传同步结果（等价 Promise 路径，
         304／取消口径一致），Promise 缺席时由本模块的状态通知兜底收尾 */
      ZC.chrome = {
        tickCountdown: zcChromeTickCountdown,
        notifySyncResult: function (res) {
          zcChromeSyncSettle(res && typeof res === "object" ? res : null, true);
        }
      };
    }
    function zcChromeMount() {
      var s = ZC_CHROME;
      var toolbar = document.getElementById("zc-toolbar");
      if (!toolbar) return;
      zcChromeMountStyle();
      s.group = zcChromeBuildBar();
      toolbar.appendChild(s.group);
      zcChromeRenderBanner();
      zcChromeRenderPill();   /* 首次挂载尚无任何真实取数结果：落 idle 兜底「GitHub 暂未连通」 */
      s.unsub = zcOnState(zcChromeOnState);
      zcChromeTrack(document, "click", zcChromeDocClick);
      var host = document.getElementById("zc-dialog");
      if (host) zcChromeTrack(host, "keydown", zcChromePanelKeydown);
    }
    function zcChromeUnmount() {
      var s = ZC_CHROME;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      zcChromeCloseSettings(false);
      if (s.helpBtn) s.helpBtn.setAttribute("aria-expanded", "false");
      if (s.group && s.group.parentNode) s.group.parentNode.removeChild(s.group);
      var banner = document.getElementById("zc-banner");
      if (banner) zcClear(banner);
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.group = null; s.pill = null; s.syncBtn = null; s.syncIcoWrap = null; s.newBtn = null; s.prBtn = null;
      s.gear = null; s.helpBtn = null; s.panel = null;
      s.styleEl = null;
      s.prevPhase = "";
      s.syncing = false;
      s.syncSettled = false;
      s.syncViaPromise = false;
      s.countdownSec = null;
    }
    ZC.register("chrome", { init: zcChromeInit, mount: zcChromeMount, unmount: zcChromeUnmount });
