    /* ---------- T073 更新日志关联 · 深链定位（specs/community-bridge-contract.md §2/§8、specs/community.md §5）----------
     * 打开请求携带 issue 定位时，扩展在 views.open 成功后把初始目标并入状态资源投影并 view.notify 唤醒
     * （扩展→页面只走 view.notify＋subscribeResource，契约 §1 通道③）。本模块：mount 时订阅状态资源并读一次
     * 初值（保留投影兜底「通知先于页面就绪」的竞态），之后 onResourceUpdated 触发重读；目标按 requestId 幂等
     * 消费——同一目标只定位一次，重复通知与迟到重读不重复切帖；无目标（deepLink 为 null）、旧扩展（投影无
     * deepLink 键）、桥缺席、读失败一律零动作零报错，页面照常打开。
     * 定位复用既有详情打开链：ZC.select(issue)（54 分片）→ 状态通知 → 59-detail 打开；折叠态再经
     * ZC.layout.cardActivated() 翻到详情窗格（与 54 分片列表点击同款接线，非折叠模式该钩子是 no-op）。
     * 消费在回包微任务里发生，此时 boot 的统一 mount 已完成（详情模块已就绪），无初始化时序依赖。
     * 纯度：零定时器、零轮询、零 DOM 事件监听；仅资源订阅与一次性重读；unmount 尽力退订（真实宿主桥
     * 的 subscribeResource 返回 Promise 而非退订函数，退订走 unsubscribeResource(uri)，桥缺席则静默；
     * 即便残留也由实例 dispose 时宿主的 unsubscribeAll 兜底回收）并停止消费（迟到回包按 alive 守卫丢弃）。
     * 落位注：分片号取 51（<60）而非卡面 95——页面架构钉死「启动调用后只剩 IIFE 收尾」「顶层只有声明与
     * 命名空间定义」（tests/community-view-skeleton.test.cjs）与卸载序「shell 最先、composer 次之、layout
     * 最后」（tests/community-security-regression.test.cjs）：>60 的新分片既进不了 boot 的登记迭代（90 分片
     * 尾的启动锚点逐字节不可动），也会把 composer 从逆序卸载第二位挤走。51 号位在 composer 之前登记，
     * 既有模块相对次序与全部静态门禁不动；本模块 mount 只订阅资源，无挂载次序依赖。 */
    var ZC_DL_URI = "ui://zcode-token-usage-statusbar/community/state";
    var ZC_DL = { last: "", alive: false, sub: null, offNotify: null };
    /* 严格解析资源读回包：兼容宿主可能的三种形状——投影 JSON 串、structuredContent、MCP contents[0].text；
     * 只认 {v:1, issue:1..2147483647 整数, requestId:32 位十六进制}，形状不符一律 null（与扩展侧 validIssue
     * 同域；上限 31 位有符号正整数）。 */
    function zcDeepLinkParse(raw) {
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
      if (data.v !== 1) return null;
      if (!Number.isSafeInteger(data.issue) || data.issue < 1 || data.issue > 2147483647) return null;
      if (typeof data.requestId !== "string" || !/^[0-9a-f]{32}$/.test(data.requestId)) return null;
      return { issue: data.issue, requestId: data.requestId };
    }
    /* 消费一个目标：requestId 与上次相同则幂等跳过；否则定位一次。返回实际定位的帖号（0＝未定位）。
     * 定位先经 ZC.list.revealTo（54 分片）登记「目标卡滚入视口」（P2-9：列表在数据到达后的那次
     * ready 渲染里把窗口扩到覆盖目标并 scrollIntoView），再走既有选中链——顺序不能反：reveal 在
     * 选中触发的重渲染之前登记，才能被同一帧消费。列表模块缺席（分片被裁）时静默跳过。 */
    function zcDeepLinkApply(target) {
      if (!target || typeof target !== "object") return 0;
      if (typeof target.requestId !== "string" || !/^[0-9a-f]{32}$/.test(target.requestId)) return 0;   /* 防御：只消费经 parse 形状的目标 */
      if (target.requestId === ZC_DL.last) return 0;   /* 重复通知／重读同目标：不二次切帖 */
      ZC_DL.last = target.requestId;
      if (ZC.list && typeof ZC.list.revealTo === "function") {
        try { ZC.list.revealTo(target.issue); } catch (e) { /* 列表滚入视口异常不阻断定位 */ }
      }
      if (typeof ZC.select === "function") {
        try { ZC.select(target.issue); } catch (e) { /* 详情打开链异常不外溢 */ }
      }
      if (ZC.layout && typeof ZC.layout.cardActivated === "function") {
        try { ZC.layout.cardActivated(); } catch (e) { /* 折叠窗格钩子异常不外溢 */ }
      }
      return target.issue;
    }
    /* 重读一次投影并消费深链目标（读失败＝旧扩展无该键或桥缺席：零动作零报错） */
    function zcDeepLinkPull() {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.readResource !== "function") return;
      var pending;
      try { pending = Promise.resolve(bridge.readResource(ZC_DL_URI)); } catch (e) { return; }
      pending.then(function (res) {
        if (!ZC_DL.alive) return;   /* 卸载后的迟到回包不触发切帖 */
        zcDeepLinkApply(zcDeepLinkParse(res));
      }, function () { /* 读失败按无目标处理，不重试不报错 */ });
    }
    function zcDeepLinkOnNotify(uri) {
      if (uri && uri !== ZC_DL_URI) return;
      zcDeepLinkPull();
    }
    function zcDeepLinkMount() {
      ZC_DL.alive = true;
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.onResourceUpdated !== "function") return;   /* 桥缺席／旧宿主：零订阅零报错 */
      if (typeof bridge.subscribeResource === "function") {
        try { ZC_DL.sub = bridge.subscribeResource(ZC_DL_URI) || null; } catch (e) { ZC_DL.sub = null; }
      }
      try { ZC_DL.offNotify = bridge.onResourceUpdated(zcDeepLinkOnNotify) || null; } catch (e) { ZC_DL.offNotify = null; }
      zcDeepLinkPull();   /* 初值读一次：请求可能先于页面加载落进保留投影 */
    }
    function zcDeepLinkUnmount() {
      ZC_DL.alive = false;
      /* 真实宿主桥语义：subscribeResource 返回 Promise<void>（无退订返回值），退订另调
       * unsubscribeResource(uri)。存在才调、异常吞掉，unmount 尽力退订；残留订阅由实例 dispose
       * 时宿主的 unsubscribeAll 兜底（pluginUiResourceSubscriptions），泄漏有界、无功能影响。 */
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (bridge && typeof bridge.unsubscribeResource === "function") {
        try { bridge.unsubscribeResource(ZC_DL_URI); } catch (e) { /* 退订失败不阻断卸载 */ }
      }
      if (typeof ZC_DL.sub === "function") { try { ZC_DL.sub(); } catch (e) { /* 旧桥返回退订函数时照旧调用 */ } }
      ZC_DL.sub = null;
      if (typeof ZC_DL.offNotify === "function") { try { ZC_DL.offNotify(); } catch (e) { /* 同上 */ } }
      ZC_DL.offNotify = null;
      ZC_DL.last = "";   /* 重挂后允许重新消费（新实例从当前保留投影重新判定） */
    }
    function zcDeepLinkInit() {
      /* 接口面：ZC.deepLink.state() 只读快照；apply/parse 是测试与后续消费的直调入口（与 ZC.detail.locate 同款）。 */
      ZC.deepLink = {
        state: function () {
          return { last: ZC_DL.last, alive: ZC_DL.alive, subscribed: ZC_DL.sub !== null, watching: ZC_DL.offNotify !== null };
        },
        apply: zcDeepLinkApply,
        parse: zcDeepLinkParse
      };
    }
    ZC.register("deep-link", { init: zcDeepLinkInit, mount: zcDeepLinkMount, unmount: zcDeepLinkUnmount });
