    /* ---------- 未读提醒（T066；specs/community-bridge-contract.md §5.3 投影、specs/community.md §9 零足迹、§10 事件点重算）----------
       视图侧未读状态消费与「未读提醒」开关的圆点渲染。口径与扩展侧一致：未读＝本地已知的列表
       缓存条目里，read 表没有、或 read 时间早于条目 updatedAt 的帖（specs/community.md §8 数据
       本地化）——计算在扩展侧完成（它握有列表缓存与本地已读表），本模块只消费状态资源投影里
       的两个布尔（community.unreadRemind＝开关同步值、community.unread＝确有未读）。
       数据通道＝既有状态资源推送（扩展→页面只走 view.notify＋subscribeResource，契约 §1 通道③；
       与 51-deep-link 同一 URI、同一订阅纪律）：mount 订阅＋读一次初值，onResourceUpdated 触发
       重读。零 callTool 取数、零周期定时器、零观察器、零 DOM 事件监听——浏览旅程零额外调用，
       开关开／关两种状态下请求计数逐帧相等（未读不发起任何网络，扩展侧只重算本地数据）。
       圆点挂在 53-nav-toggle 建的「未读提醒」开关节点内（zc-unread-switch／zc-chrome-unread-switch）：
       提醒开＋确有未读才显示；已读清除（既有 markRead 语义，扩展侧经本地表重算后推送）后消失；
       开关关闭（投影省略两键）立即移除；可访问名带「有未读动态」（title／aria-label，与浮层侧同口径）。
       休眠与零足迹：mount 零 callTool、零节点；提醒关（缺省）时投影不带键→本模块恒不显示圆点、
       样式从不注入；首次圆点出现才注入 19-css-unread 样式，unmount 随样式元素摘除。
       退订对齐真实宿主桥（51-deep-link 同款）：subscribeResource 返回 Promise 无退订返回值，
       退订走 unsubscribeResource(uri)；onResourceUpdated(fn) 返回退订函数；桥缺席零订阅零报错。 */
    var ZC_UNREAD_URI = "ui://zcode-token-usage-statusbar/community/state";
    var ZC_UNREAD = { remind: false, has: false, alive: false, sub: null, offNotify: null, styleEl: null };
    var ZC_UNREAD_STRINGS = {
      zh: { "unread.badge": "（有未读动态）" },
      en: { "unread.badge": " (unread)" }
    };
    function zcUnreadT(key) {
      return zcT("unread." + key);
    }
    /* 严格解析资源读回包（51-deep-link 同款容错形状）：投影 JSON 串、structuredContent、
     * MCP contents[0].text；只读 community 普通对象里的两个布尔键，其余一律不采纳。 */
    function zcUnreadParse(raw) {
      var data = raw;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch (e) { return null; }
      }
      if (data && typeof data === "object" && !Array.isArray(data) &&
          data.structuredContent && typeof data.structuredContent === "object") data = data.structuredContent;
      if (data && typeof data === "object" && !Array.isArray(data) &&
          Array.isArray(data.contents) && data.contents[0] && typeof data.contents[0].text === "string") {
        try { data = JSON.parse(data.contents[0].text); } catch (e) { return null; }
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      var c = data.community;
      if (!c || typeof c !== "object" || Array.isArray(c)) return null;
      return { remind: c.unreadRemind === true, has: c.unread === true };
    }
    function zcUnreadStyleEnsure() {
      if (ZC_UNREAD.styleEl || typeof ZC_UNREAD_CSS !== "string") return;
      var el = document.createElement("style");
      el.id = "zc-unread-style";
      el.textContent = ZC_UNREAD_CSS;
      document.head.appendChild(el);
      ZC_UNREAD.styleEl = el;
    }
    function zcUnreadStyleRemove() {
      if (ZC_UNREAD.styleEl && ZC_UNREAD.styleEl.parentNode) ZC_UNREAD.styleEl.parentNode.removeChild(ZC_UNREAD.styleEl);
      ZC_UNREAD.styleEl = null;
    }
    /* 圆点同步（幂等：状态不变零写）。sw＝「未读提醒」开关节点；show＝提醒开＋确有未读。
     * 子节点扫描走 .children（元素序，桩与真实 DOM 同形），不用 nodeType／nextSibling 遍历。 */
    function zcUnreadDotSync(sw, show) {
      if (!sw || !sw.isConnected) return;
      var dot = null;
      var kids = sw.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].getAttribute && kids[i].getAttribute("data-zc-unread-dot") === "1") { dot = kids[i]; break; }
      }
      if (show && !dot) {
        zcUnreadStyleEnsure();
        dot = zcEl("span", { class: "zc-unread-dot", "data-zc-unread-dot": "1", "aria-hidden": "true" });
        sw.appendChild(dot);
      } else if (!show && dot && dot.parentNode) {
        dot.parentNode.removeChild(dot);
        dot = null;
      }
      var label = (typeof zcNavUnreadLabel === "function" ? zcNavUnreadLabel() : "未读提醒") + (show ? zcUnreadT("badge") : "");
      if (sw.getAttribute("aria-label") !== label) {
        sw.setAttribute("aria-label", label);
        sw.setAttribute("title", label);
      }
    }
    function zcUnreadShow() {
      return ZC_UNREAD.remind === true && ZC_UNREAD.has === true;
    }
    /* 两处开关一起刷：节点不在（浮层未开／模块卸载）自然跳过 */
    function zcUnreadRender() {
      var show = zcUnreadShow();
      var ids = ["zc-unread-switch", "zc-chrome-unread-switch"];
      for (var i = 0; i < ids.length; i++) zcUnreadDotSync(document.getElementById(ids[i]), show);
    }
    /* 落账（两个布尔按「字段在场才采纳」合并——53 的乐观 ingest 只带 unreadRemind，不得清掉 has）。 */
    function zcUnreadIngest(data) {
      var remind = ZC_UNREAD.remind;
      var has = ZC_UNREAD.has;
      if (data && typeof data === "object") {
        if (typeof data.remind === "boolean") remind = data.remind;
        if (typeof data.has === "boolean") has = data.has;
      }
      if (remind !== ZC_UNREAD.remind || has !== ZC_UNREAD.has) {
        ZC_UNREAD.remind = remind;
        ZC_UNREAD.has = has;
        zcUnreadRender();
        return true;
      }
      return false;
    }
    /* 重读一次投影并落账（读失败＝旧扩展无该键或桥缺席：维持现值，不重试不报错） */
    function zcUnreadPull() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.readResource !== "function") return;
      var pending;
      try { pending = Promise.resolve(bridge.readResource(ZC_UNREAD_URI)); } catch (e) { return; }
      pending.then(function (res) {
        if (!ZC_UNREAD.alive) return;   /* 卸载后的迟到回包不触发渲染 */
        zcUnreadIngest(zcUnreadParse(res));
      }, function () { /* 读失败按无信息处理 */ });
    }
    function zcUnreadOnNotify(uri) {
      if (uri && uri !== ZC_UNREAD_URI) return;
      zcUnreadPull();
    }
    function zcUnreadMount() {
      ZC_UNREAD.alive = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.onResourceUpdated !== "function") return;   /* 桥缺席／旧宿主：零订阅零报错 */
      if (typeof bridge.subscribeResource === "function") {
        try { ZC_UNREAD.sub = bridge.subscribeResource(ZC_UNREAD_URI) || null; } catch (e) { ZC_UNREAD.sub = null; }
      }
      try { ZC_UNREAD.offNotify = bridge.onResourceUpdated(zcUnreadOnNotify) || null; } catch (e) { ZC_UNREAD.offNotify = null; }
      zcUnreadPull();   /* 初值读一次：未读状态可能先于页面加载就绪 */
    }
    function zcUnreadUnmount() {
      ZC_UNREAD.alive = false;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (bridge && typeof bridge.unsubscribeResource === "function") {
        try { bridge.unsubscribeResource(ZC_UNREAD_URI); } catch (e) { /* 退订失败不阻断卸载 */ }
      }
      if (typeof ZC_UNREAD.sub === "function") { try { ZC_UNREAD.sub(); } catch (e) { /* 旧桥返回退订函数时照旧调用 */ } }
      ZC_UNREAD.sub = null;
      if (typeof ZC_UNREAD.offNotify === "function") { try { ZC_UNREAD.offNotify(); } catch (e) { /* 同上 */ } }
      ZC_UNREAD.offNotify = null;
      zcUnreadStyleRemove();
      ZC_UNREAD.remind = false;
      ZC_UNREAD.has = false;
    }
    function zcUnreadInit() {
      zcStrings(ZC_UNREAD_STRINGS);
      /* 接口面：ingest 供 53-nav-toggle 的开关写入回包与乐观更新汇入；refresh（＝pull）供测试
       * 与后续分片手动触发；state() 只读快照。本模块只在资源通知与挂载初读时取投影。 */
      ZC.unread = {
        ingest: function (data) { return zcUnreadIngest(data); },
        refresh: zcUnreadPull,
        render: zcUnreadRender,
        state: function () {
          return { remind: ZC_UNREAD.remind, has: ZC_UNREAD.has, show: zcUnreadShow(), styled: ZC_UNREAD.styleEl !== null, alive: ZC_UNREAD.alive, subscribed: ZC_UNREAD.offNotify !== null };
        }
      };
    }
    ZC.register("unread", { init: zcUnreadInit, mount: zcUnreadMount, unmount: zcUnreadUnmount });
