    /* ---------- 展开阅读（T070，排在 62-media 之后、90-boot 之前）----------
       能力核对结论（与 17-css-reading 头注、specs/session-assets-host-facts §4／§11 一致）：
       宿主没有给扩展视图提供最大化／全屏／尺寸类 API——ctx.views 只有 register/open；页面
       hostContext 恒 displayMode:"fullscreen" 且 onrequestdisplaymode 恒回 fullscreen（请求
       别的模式是 no-op）；插件 iframe 的 sandbox 属性无 allowfullscreen，Permissions Policy
       的 allow 只可能放行 camera/microphone/geolocation/clipboardWrite，标准
       Element.requestFullscreen 被权限策略拦。故本模块只做「页内展开阅读」：
       进入＝#zc-app 置 data-zc-reading="on"（17-css-reading 的规则收起公告／搜索分类／双轨
       动态／快捷输入／列表栏／分隔条／折叠态返回按钮／工具栏次要按钮，详情占满视图文档），
       并用 T055 的公开接口 ZC.ticker.setFolded(true) 停跑弹幕引擎（不落盘：持久化只在
       58-ticker-controls 自己的折叠按钮路径，本模块绝不写 community_ticker_prefs）；
       退出＝摘属性＋恢复进入前快照（列表滚动位置、弹幕折叠原值），分隔条保存值
       （community_ui_prefs 的 splitWidth）全程只读不写——模块零 community_ui_prefs 调用，
       布局恢复完全靠 CSS 属性开关，T045 的三档模式／折叠窗格／分隔宽度由 layout 模块自管。
       门槛：详情未开（ZC_STATE.currentIssue 为空）不进入；窄屏（<520）不自动进入——本模块
       没有任何自动进入路径，进入只由详情工具栏按钮的显式点击触发；详情关闭（选中清空）时
       自动退出。不覆盖聊天主视图：静态守卫钉住本分片零跨窗口通道（宿主事实 §4：guest 顶层
       的 parent／top 即自身，消息发不到宿主页）、零跨文档节点搬运，全部 DOM 变化都
       在视图文档的 #zc-app 之内（守卫用例见 tests/community-view-reading.test.cjs）。
       生命周期：常驻资源只有 style 元素与一条状态订阅；文档级 keydown（Esc 退出）是进入
       期间的临时监听，退出／卸载即摘；零周期定时器、零存储接口、零 requestAnimationFrame。
       unmount 先静默退出（不还焦，按钮即将随详情卸载）再摘样式与订阅。 */
    var ZC_READING = {
      on: false, savedScroll: 0, tickerFoldedWas: false, foldedByUs: false,
      unsub: null, styleEl: null, docListeners: []
    };
    var ZC_READING_STRINGS = {
      zh: {
        "reading.enter": "展开阅读",
        "reading.enter.title": "在页内展开：收起列表与工具区，详情占满视图（宿主未提供窗口最大化）",
        "reading.exit": "退出展开阅读",
        "reading.exit.title": "退出展开阅读，恢复进入前的布局"
      },
      en: {
        "reading.enter": "Reading mode",
        "reading.enter.title": "Expand within the page: collapse the list and tool areas so the detail fills the view (the host offers no window maximize)",
        "reading.exit": "Exit reading mode",
        "reading.exit.title": "Exit reading mode and restore the previous layout"
      }
    };
    function zcReadingApp() {
      return document.getElementById("zc-app");
    }
    function zcReadingButton() {
      return document.getElementById("zc-reading-open");   /* OP 卡状态行的图标钮（#zc-reading-toggle 已是正文折叠钮） */
    }
    function zcReadingListEl() {
      return document.getElementById("zc-list");
    }
    function zcReadingTickerFolded() {
      return !!(ZC.ticker && typeof ZC.ticker.stats === "function" &&
        ZC.ticker.stats() && ZC.ticker.stats().folded === true);
    }
    function zcReadingSetTickerFolded(value) {
      if (ZC.ticker && typeof ZC.ticker.setFolded === "function") ZC.ticker.setFolded(value === true);
    }
    /* 图标钮（59-detail 渲染）随进入／退出同步 aria-pressed／title／aria-label（图标钮无文字，不写 textContent）；
       按钮缺席（详情已关）静默 */
    function zcReadingSyncButton() {
      var btn = zcReadingButton();
      if (!btn) return;
      var on = ZC_READING.on;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.setAttribute("aria-label", zcT(on ? "reading.exit" : "reading.enter"));
      btn.setAttribute("title", zcT(on ? "reading.exit.title" : "reading.enter.title"));
    }
    /* ---------- 文档级临时监听（进入期间一条 keydown；退出／卸载即摘）---------- */
    function zcReadingDocListen(type, fn) {
      document.addEventListener(type, fn);
      ZC_READING.docListeners.push({ type: type, fn: fn });
    }
    function zcReadingDocUnlisten() {
      ZC_READING.docListeners.forEach(function (entry) {
        document.removeEventListener(entry.type, entry.fn);
      });
      ZC_READING.docListeners = [];
    }
    function zcReadingOnKey(ev) {
      var key = ev && ev.key;
      if (key !== "Escape" && key !== "Esc") return;
      if (typeof ev.preventDefault === "function") ev.preventDefault();
      zcReadingExit(true);
    }
    function zcReadingOnState() {
      if (ZC_READING.on && (ZC_STATE.currentIssue || null) === null) zcReadingExit(false);
    }
    /* ---------- 进入／退出（快照保存在模块内存；重挂即失，页面禁用存储接口）---------- */
    function zcReadingEnter() {
      if (ZC_READING.on) return false;
      if ((ZC_STATE.currentIssue || null) === null) return false;   /* 详情未开：无阅读对象 */
      var app = zcReadingApp();
      if (!app) return false;
      var list = zcReadingListEl();
      ZC_READING.savedScroll = list && typeof list.scrollTop === "number" ? list.scrollTop : 0;
      ZC_READING.tickerFoldedWas = zcReadingTickerFolded();
      ZC_READING.foldedByUs = !ZC_READING.tickerFoldedWas;
      if (ZC_READING.foldedByUs) zcReadingSetTickerFolded(true);   /* 只停跑引擎，不写弹幕偏好 */
      app.setAttribute("data-zc-reading", "on");
      ZC_READING.on = true;
      zcReadingDocListen("keydown", zcReadingOnKey);
      zcReadingSyncButton();
      var btn = zcReadingButton();
      if (btn && typeof btn.focus === "function") btn.focus();
      return true;
    }
    function zcReadingExit(refocus) {
      if (!ZC_READING.on) return false;
      ZC_READING.on = false;
      zcReadingDocUnlisten();
      var app = zcReadingApp();
      if (app) app.removeAttribute("data-zc-reading");
      if (ZC_READING.foldedByUs && ZC_READING.tickerFoldedWas === false) {
        zcReadingSetTickerFolded(false);   /* 只恢复我们折上的那份；进入前已折叠的原样保留 */
      }
      var list = zcReadingListEl();
      if (list) list.scrollTop = ZC_READING.savedScroll;   /* 显示隐藏会清 scrollTop，按快照还原 */
      ZC_READING.savedScroll = 0;
      ZC_READING.tickerFoldedWas = false;
      ZC_READING.foldedByUs = false;
      zcReadingSyncButton();
      if (refocus === true) {
        var btn = zcReadingButton();
        if (btn && typeof btn.focus === "function") btn.focus();
      }
      return true;
    }
    function zcReadingToggle() {
      return ZC_READING.on ? zcReadingExit(true) : zcReadingEnter();
    }
    /* ---------- 挂载与卸载 ---------- */
    function zcReadingMountStyle() {
      if (ZC_READING.styleEl || !ZC_READING_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-reading-style";
      el.textContent = ZC_READING_CSS;
      document.head.appendChild(el);
      ZC_READING.styleEl = el;
    }
    function zcReadingMount() {
      zcReadingMountStyle();
      ZC_READING.unsub = zcOnState(zcReadingOnState);
    }
    function zcReadingUnmount() {
      zcReadingExit(false);   /* 静默退出：不还焦（按钮随详情卸载），快照恢复照常 */
      if (ZC_READING.unsub) { ZC_READING.unsub(); ZC_READING.unsub = null; }
      if (ZC_READING.styleEl && ZC_READING.styleEl.parentNode) {
        ZC_READING.styleEl.parentNode.removeChild(ZC_READING.styleEl);
      }
      ZC_READING.styleEl = null;
    }
    function zcReadingInit() {
      zcStrings(ZC_READING_STRINGS);
      /* 接口面：enter/exit/toggle 是进入退出入口（59-detail 的按钮只经 toggle）；state() 只读
       * 快照（on／进入前快照）。无 widths 类常量——展开阅读不引入新断点，三档布局与窄屏行为
       * 全部沿用 T045 的 ZC.layout 与 10-css-shell 的容器查询。 */
      ZC.reading = {
        enter: zcReadingEnter,
        exit: function () { return zcReadingExit(true); },
        toggle: zcReadingToggle,
        state: function () {
          return {
            on: ZC_READING.on, savedScroll: ZC_READING.savedScroll,
            tickerFoldedWas: ZC_READING.tickerFoldedWas, foldedByUs: ZC_READING.foldedByUs
          };
        }
      };
    }
    ZC.register("reading", { init: zcReadingInit, mount: zcReadingMount, unmount: zcReadingUnmount });
