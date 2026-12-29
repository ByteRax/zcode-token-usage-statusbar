    /* ---------- 可见性状态机（T067）----------
       信号面（T004 §4 宿主源码＋T067 隔离实例真机实测）：宿主对扩展视图不发任何可见性信号——
       hostContext 无可见性字段（buildPluginUiHostContext），页面承载层的 onVisibility 在
       extensionViewPage 里是 noop（extensionViewPage.ts:112-114），扩展侧状态资源只回偏好布尔
       与计数（extension-community.cjs stateProjection）。页面唯一可得的是自身标准信号。本模块把
       它们收敛为一个三态状态机（visible／hidden／closed）供业务模块订阅：

       · visible／hidden ← document.visibilityState（visibilitychange）：真机已证——标签停放
         （宿主把 webview 容器挪进停放层 display:none+inert，pluginUiPagePlane.layout）与窗口
         最小化（BrowserWindow 隐藏传导进 guest）都会触发 hidden，恢复（切回标签／还原窗口）
         触发 visible；hidden 期 rAF 停摆（真机帧计数止住，恢复后测得 16s／77s 的帧间隙）。
       · closed ← pagehide：文档销毁前的最后信号；closed 即摘除全部监听（释放），仅保留
         pageshow 一条作 bfcache 回迁的复活通道（回迁时整套重挂并重判）；进程真销毁时
         监听随文档一起死，不构成残留；重挂语义由 unmount／mount 全复位兜底。
       · focus／blur 只记账不改状态：真机实测切换应用（窗口失焦被遮挡）页面保持 visible、
         rAF 照跑——blur 不是隐藏，不得据此停跑（T067 场景③）。

       口径：隐藏即停是业务侧义务（订阅者收到 hidden 停定时器／动画，恢复续跑不叠加）；本模块
       零定时器零轮询零网络，手动刷新口径不变。mount 先按 document.visibilityState 定初值
       （后台 forceMount 场景初态即 hidden），初值不通知订阅者——订阅者在自己 mount 里按
       ZC.visibility.state() 自行初判（与 57-ticker zcTickerVisible 同式）。
       C47：状态变化同步在 #zc-app 上置／摘 data-zc-page-hidden="true"——hidden 置、visible／
       closed 摘、unmount 摘；CSS 据此停 spinner／live-dot（停表规则在 12-css-chrome／
       10-css-shell，本模块只写属性语义）。#zc-app 尚未建（mount 早于建壳的极端时序）时静默
       跳过，下一次状态变化自然补齐。
       纯度：document 三条监听（visibilitychange／pagehide／pageshow）＋window 两条（focus／blur，
       宿主缺 window.addEventListener 时自动退化为只有 document 三条）；unmount 全部摘除，
       重挂等同新会话（状态／计数／订阅全复位）。 */
    var ZC_VIS = {
      state: "visible", subs: [],
      docListeners: [], winListeners: [],
      counts: { hidden: 0, visible: 0, pagehide: 0, pageshow: 0, focus: 0, blur: 0 },
      lastChangedAt: 0, lastFocusAt: 0, lastBlurAt: 0
    };
    function zcVisNow() {
      var doc = typeof document !== "undefined" ? document : null;
      if (!doc) return "visible";
      if (doc.hidden === true) return "hidden";
      return doc.visibilityState === "visible" ? "visible" : "hidden";
    }
    /* C47：#zc-app 的 data-zc-page-hidden 属性随状态机写／摘（页面隐藏期停 CSS 动画的开关） */
    function zcVisPageHiddenAttr(pageHidden) {
      var doc = typeof document !== "undefined" ? document : null;
      if (!doc || typeof doc.getElementById !== "function") return;
      var app = doc.getElementById("zc-app");
      if (!app) return;
      if (pageHidden === true) app.setAttribute("data-zc-page-hidden", "true");
      else app.removeAttribute("data-zc-page-hidden");
    }
    function zcVisEmit() {
      var state = ZC_VIS.state;
      ZC_VIS.subs.slice().forEach(function (fn) {
        try { fn(state); } catch (e) { /* 单个订阅者异常不阻断其它订阅者 */ }
      });
    }
    function zcVisSet(next) {
      if (ZC_VIS.state === "closed") return;
      if (next !== "visible" && next !== "hidden") return;
      if (ZC_VIS.state === next) return;
      ZC_VIS.state = next;
      ZC_VIS.counts[next] += 1;
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(next === "hidden");   /* C47：hidden 置、visible 摘 */
      zcVisEmit();
    }
    function zcVisClose() {
      if (ZC_VIS.state === "closed") return;
      ZC_VIS.state = "closed";
      ZC_VIS.counts.pagehide += 1;
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(false);   /* C47：closed＝文档将销毁，摘属性不留残留 */
      zcVisEmit();          /* 订阅者先拿到 closed（释放窗口） */
      zcVisDetach();        /* 摘除全部监听 */
      /* pageshow 监听保留：bfcache 回迁（pageshow.persisted）的唯一复活通道；进程真销毁时
         监听随文档一起死，不构成残留。 */
      document.addEventListener("pageshow", zcVisOnPageShow);
      ZC_VIS.docListeners.push(["pageshow", zcVisOnPageShow]);
    }
    function zcVisOnVisChange() { zcVisSet(zcVisNow()); }
    function zcVisOnPageHide() { zcVisClose(); }
    function zcVisOnPageShow() {
      ZC_VIS.counts.pageshow += 1;
      if (ZC_VIS.state !== "closed") return;   /* 常规 load 的 pageshow：状态早已就位 */
      zcVisDetach();                           /* bfcache 回迁：摘掉保留的复活监听，整套重挂 */
      zcVisAttach();
      ZC_VIS.state = zcVisNow();
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(ZC_VIS.state !== "visible");   /* C47：回迁后按新状态重写属性 */
      zcVisEmit();
    }
    function zcVisOnFocus() {
      ZC_VIS.counts.focus += 1;
      ZC_VIS.lastFocusAt = Date.now();
    }
    function zcVisOnBlur() {
      ZC_VIS.counts.blur += 1;
      ZC_VIS.lastBlurAt = Date.now();
    }
    function zcVisAttach() {
      if (ZC_VIS.docListeners.length) return;   /* 幂等：重复 attach 不叠加监听 */
      var docPairs = [
        ["visibilitychange", zcVisOnVisChange],
        ["pagehide", zcVisOnPageHide],
        ["pageshow", zcVisOnPageShow]
      ];
      for (var i = 0; i < docPairs.length; i += 1) {
        document.addEventListener(docPairs[i][0], docPairs[i][1]);
        ZC_VIS.docListeners.push(docPairs[i]);
      }
      if (!ZC_VIS.winListeners.length && typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("focus", zcVisOnFocus);
        ZC_VIS.winListeners.push(["focus", zcVisOnFocus]);
        window.addEventListener("blur", zcVisOnBlur);
        ZC_VIS.winListeners.push(["blur", zcVisOnBlur]);
      }
    }
    function zcVisDetach() {
      ZC_VIS.docListeners.forEach(function (pair) {
        document.removeEventListener(pair[0], pair[1]);
      });
      ZC_VIS.docListeners = [];
      ZC_VIS.winListeners.forEach(function (pair) {
        window.removeEventListener(pair[0], pair[1]);
      });
      ZC_VIS.winListeners = [];
    }
    function zcVisInit() {
      /* 接口面：state()／visible() 只读；subscribe(fn) 返回退订函数（机器通知只在状态变化时发，
       * 初值由订阅者自行读 state()）；stats() 只读快照（测试与调试用），零定时器零网络。 */
      ZC.visibility = {
        state: function () { return ZC_VIS.state; },
        visible: function () { return ZC_VIS.state === "visible"; },
        subscribe: function (fn) {
          if (typeof fn !== "function") return function () {};
          ZC_VIS.subs.push(fn);
          return function () {
            var at = ZC_VIS.subs.indexOf(fn);
            if (at >= 0) ZC_VIS.subs.splice(at, 1);
          };
        },
        stats: function () {
          return {
            state: ZC_VIS.state,
            counts: {
              hidden: ZC_VIS.counts.hidden, visible: ZC_VIS.counts.visible,
              pagehide: ZC_VIS.counts.pagehide, pageshow: ZC_VIS.counts.pageshow,
              focus: ZC_VIS.counts.focus, blur: ZC_VIS.counts.blur
            },
            subs: ZC_VIS.subs.length,
            docListeners: ZC_VIS.docListeners.length, winListeners: ZC_VIS.winListeners.length,
            lastChangedAt: ZC_VIS.lastChangedAt, lastFocusAt: ZC_VIS.lastFocusAt, lastBlurAt: ZC_VIS.lastBlurAt
          };
        }
      };
    }
    function zcVisMount() {
      zcVisAttach();
      /* 初值按当前 document.visibilityState 定（重挂等同新会话；后台挂载初态即 hidden）。
         不发通知：订阅者自行初判，避免 mount 次序耦合；C47 属性按初值落位。 */
      ZC_VIS.state = zcVisNow();
      ZC_VIS.lastChangedAt = Date.now();
      zcVisPageHiddenAttr(ZC_VIS.state !== "visible");
    }
    function zcVisUnmount() {
      zcVisDetach();
      ZC_VIS.subs = [];
      ZC_VIS.state = zcVisNow();
      ZC_VIS.counts = { hidden: 0, visible: 0, pagehide: 0, pageshow: 0, focus: 0, blur: 0 };
      ZC_VIS.lastChangedAt = 0;
      ZC_VIS.lastFocusAt = 0;
      ZC_VIS.lastBlurAt = 0;
      zcVisPageHiddenAttr(false);   /* C47：卸载复位，重挂按新会话重判 */
    }
    /* 登记位＝1（layout 之后、composer 之前）：tests/community-security-regression 的
       「卸载序钉住」按相对次序断言——shell 最先卸载、layout 最后卸载、composer 晚于本模块
       卸载——本模块既不能登记晚于 composer，也不能登记早于 layout（见 45-modules zcRegister
       的 at 参数）。 */
    ZC.register("visibility", { init: zcVisInit, mount: zcVisMount, unmount: zcVisUnmount }, 1);
