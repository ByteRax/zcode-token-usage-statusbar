  /* ---------- 建议下一条提示词（v2：事件驱动 · 宿主感知 · 可取消 · 授权门） ----------
   * 触发源是宿主会话投影 store 的状态边沿（running → completedSuccess），与速度统计解耦：
   *   - 速度统计开启时，由 08 分片的 store 订阅回调把本次已读的 state 交给 zuSuggestObserve
   *     （零额外 getState、零额外整窗深拷贝）；
   *   - 速度统计关闭时，由本模块自绑 store 订阅（每条通知一次整窗深拷贝，仅功能开启时存在）。
   * 关闭态零样式、零监听、零定时器、零订阅、零网络。
   * 请求生命周期以 pluginRequest 返回的真实 transportRequestId 为准（公共层会覆写调用方
   * 自造的 requestId）；渲染端设总 deadline，任何异常路径都释放 inflight。
   * 交互四操作（UX 2.2）：HIDE 暂时隐藏（IME 组合 / 宿主菜单 / 临时阻塞 / 编辑器重建）、
   * DISMISS 主动忽略（Esc / 用户真实输入 / 粘贴 / 附件 / 拖入）、ACCEPT 明确采纳（Tab / 点标签 /
   * 右方向键）、INVALIDATE 生命周期失效（新轮 / 换代 / 配置 / 授权 / 关闭 / 销毁）。
   * 轮次级共享记录承载终态：已忽略 / 已采纳 / 已失效不因浮层销毁、内容缓存淘汰或 pane 切换而丢失，
   * 迟到回执遇终态直接丢弃。
   * 顶层零副作用：只声明变量与函数，由 12 分片 spawnInstance 末尾幂等调用 zuSuggestBoot() 启动。 */
  var ZU_SUGGEST_STYLE_CLS = "zu-suggest-style";
  var ZU_SUGGEST_OVERLAY_CLS = "zu-ghost-overlay";
  var ZU_SUGGEST_ACTIVE_ATTR = "data-zu-ghost-active";
  /* pane 内抢占输入框的宿主浮层（只认真实标记；新增只追加，不删既有项）。
   * 12-11 真机核查：本宿主版本里 slash / mention / 命令补全是同一个组件 prompt-suggestion-panel，
   * 模型面板是 composer-model-panel，审批/提问卡是 data-elicitation-dialog-card，
   * 权限对话框是 data-permission-dialog-scroll；旧三项在本版本已不存在，保留只为兼容旧宿主。 */
  /* pane 根内的旧版宿主浮层标记（本宿主版本已不存在，保留只为兼容旧宿主）。 */
  var ZU_SUGGEST_PANE_MENUS = '[data-testid="slash-command-menu"],[data-testid="model-selector-panel"],[data-testid="interaction-takeover-card"]';
  /* 12-11 真机复核（app.asar + CDP）：slash / mention / 命令补全面板是 createPortal 挂出去的，
   * 模型面板是 Radix Popover（同样 portal），都不在 composer / pane 根内；它们用 Lexical priority 4
   * 接管 KEY_TAB / KEY_ENTER / KEY_ESCAPE / 上下键并 preventDefault + stopPropagation——而我们的
   * keydown 在 document 捕获阶段，**早于**这些处理器。只做 pane 内查询等于没有任何菜单退让，
   * Tab / Esc / 右方向键会抢宿主菜单。故这三项一律全文档查 + 可见性复核（别的分栏开着菜单时
   * 本 pane 也让位：保守，但绝不能抢宿主）。 */
  var ZU_SUGGEST_DOC_MENUS = '[data-testid="prompt-suggestion-panel"],[data-testid="composer-model-panel"],' +
    '[data-elicitation-dialog-card],[data-permission-dialog-scroll]';
  /* 附件 / 引用等非文本草稿：只在 composer 根内读，绝不遍历整个会话 DOM。
   * 宿主只在真有附件时才渲染这些标记（12-11 真机核查：composer 根上没有任何附件状态属性）。 */
  var ZU_SUGGEST_ATTACH_SEL = '[data-composer-attachment-kind],[data-composer-file-attachments-row],[data-composer-context-attachments-row]';
  /* 「附件数量增加＝用户构建了草稿」只认逐项标记：行容器出现不重复计数，宿主轮次完成后自动挂上的
   * context chip 也不会被误判成用户动作而把整轮建议静默忽略。 */
  var ZU_SUGGEST_ATTACH_ITEM_SEL = '[data-composer-attachment-kind]';
  /* 手势归属：12-11 真机实证——本宿主键入只发 keydown + beforeinput（宿主取消 beforeinput 后走
   * Lexical update 落字），**不发 input**；粘贴只有 paste 事件。所以「用户真的改了草稿」不能押在
   * input 事件上，改为「手势（beforeinput / paste / drop / cut / compositionend）+ 手势前后草稿基线
   * 确实变了」。宿主程序化写草稿（历史回填 / @ 插入 / 编辑重发预填）不发这些事件，因此仍只 HIDE。 */
  var ZU_SUGGEST_GESTURE_MS = 1200;        /* 归属窗口：窗口内草稿变了才算用户输入，否则手势作废 */
  var ZU_SUGGEST_GESTURE_CHECK_MS = 150;   /* 手势后首次裁决延时：等宿主 Lexical 异步落字 / rAF 延帧 */
  /* 右方向键采纳：仅在「幽灵层可见 + 草稿为空 + 无文本选区 + 无修饰键 + 非组合 + 无宿主菜单」时启用。
   * 空草稿里没有可供原生导航移动的对象；一旦证明与宿主冲突，把本开关置 false 即整条退回原生行为。 */
  var ZU_SUGGEST_ARROW_ACCEPT = true;
  var ZU_SUGGEST_TTL_MS = 15 * 60 * 1000;
  var ZU_SUGGEST_SETTLE_MS = 350;          /* 完成稳定窗：吸收 React 合批与连续完成事件 */
  var ZU_SUGGEST_DEADLINE_MS = 45000;      /* 渲染端总 deadline：覆盖凭据解析/路由/重试/解析 */
  var ZU_SUGGEST_RETRY_MS = 1200;
  var ZU_SUGGEST_MAX_ATTEMPTS = 2;         /* 初始 1 次 + 瞬时错误最多 1 次有界重试 */
  var ZU_SUGGEST_CACHE_MAX = 24;
  var ZU_SUGGEST_TURNS = 3;
  var ZU_SUGGEST_MAX_CHARS = 7200;
  var ZU_SUGGEST_STYLE =
    "[" + ZU_SUGGEST_ACTIVE_ATTR + '="1"]{position:relative!important}' +
    /* 宿主占位符是 contenteditable 的兄弟节点（<div aria-hidden> 包一层 absolute 层），不是 <p>，
     * 也不是 data-lexical-placeholder——必须按 aria-hidden 直接子节点隐藏，否则幽灵文本与占位符叠字。 */
    "[" + ZU_SUGGEST_ACTIVE_ATTR + '="1"]>[aria-hidden="true"],[' + ZU_SUGGEST_ACTIVE_ATTR + '="1"]>p,[' + ZU_SUGGEST_ACTIVE_ATTR + '="1"]>[data-lexical-placeholder]{opacity:0!important;visibility:hidden!important}' +
    "." + ZU_SUGGEST_OVERLAY_CLS + "{position:absolute;left:0;top:0;z-index:2;pointer-events:none;user-select:none;" +
    "font-size:var(--zu-ui-fs-base,calc(var(--ui-font-size,14px) + 0px));line-height:inherit;white-space:pre-wrap;word-break:break-word;max-height:92px;overflow:hidden}" +
    ".zu-ghost-text{color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#d4d4d44d))}" +
    ".zu-ghost-tab-btn{pointer-events:auto;display:inline-flex;align-items:center;margin-left:8px;padding:0;border:none;background:transparent;cursor:pointer;vertical-align:1px;outline:none}" +
    ".zu-ghost-kbd{display:inline-flex;align-items:center;padding:1px 6px;border-radius:var(--zu-ui-r-sm,var(--radius-sm,0.25rem));" +
    "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));" +
    "font-family:inherit;font-size:var(--zu-ui-fs-xs,calc(var(--ui-font-size,14px) - 4px));font-weight:500;line-height:1.45;" +
    "color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));transition:color 120ms ease,border-color 120ms ease}" +
    ".zu-ghost-tab-btn:hover .zu-ghost-kbd{color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));border-color:var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))}";

  var zuSuggestStyleEl = null;
  var zuSuggestListeners = [];
  var zuSuggestPanes = typeof Map === "function" ? new Map() : null;   /* paneId → pane 状态（分栏隔离） */
  var zuSuggestCache = typeof Map === "function" ? new Map() : null;   /* 身份键 → 轮结果（有界 LRU） */
  var zuSuggestInflight = null;                                        /* 窗口级单例在途（上限 1） */
  var zuSuggestDeferred = [];                                          /* 因在途占用而延后的 pane */
  var zuSuggestReqSeq = 0;
  var zuSuggestDiag = { code: "suggest_disabled", at: 0, elapsedMs: 0 };
  /* SUG21-P1-06：轮次级共享请求状态（attempt/deadline/终态跨 pane 共享，pane 只管展示与订阅）。
   * 键 = 身份键；值不含正文，容量有界（FIFO 128），终态在合理生命周期内防止 LRU 淘汰后同轮重发。 */
  var zuSuggestTurnRecords = typeof Map === "function" ? new Map() : null;
  var ZU_SUGGEST_TURN_REC_MAX = 128;

  function zuSuggestTurnRecordOf(key) {
    if (!zuSuggestTurnRecords || !key) return { attempt: 1, deadlineAt: 0, collectFails: 0, done: false, state: "" };
    var rec = zuSuggestTurnRecords.get(key);
    if (!rec) {
      rec = { attempt: 1, deadlineAt: 0, collectFails: 0, done: false, state: "" };
      zuSuggestTurnRecords.set(key, rec);
      while (zuSuggestTurnRecords.size > ZU_SUGGEST_TURN_REC_MAX) {
        /* m3：在途条目引用的记录不淘汰（否则结算写落在孤儿对象上，预算被重置）；
         * 但不能因此整段停止淘汰——跳过在途键继续找下一个，否则 Map 会越过上限无界增长。 */
        var victim = "";
        zuSuggestTurnRecords.forEach(function (r, k) {
          if (victim) return;
          if (zuSuggestInflight && zuSuggestInflight.key === k) return;
          victim = k;
        });
        if (!victim) break;
        zuSuggestTurnRecords.delete(victim);
      }
    }
    return rec;
  }

  /* 轮次终态（UX 2.2）：状态挂在共享记录上，跨 pane、跨浮层销毁、跨内容缓存淘汰都还在。
   * settled 集合里的状态一律禁止渲染、禁止采纳、丢弃迟到回执——「已忽略」因此不会因为
   * 用户删空草稿或浮层被宿主摘掉而复活。parked 只挡新请求（切走会话），不挡缓存恢复。 */
  function zuSuggestTurnStateOf(key) {
    if (!zuSuggestTurnRecords || !key) return "";
    var rec = zuSuggestTurnRecords.get(key);
    return rec && typeof rec.state === "string" ? rec.state : "";
  }

  function zuSuggestTurnSettled(key) {
    var s = zuSuggestTurnStateOf(key);
    return s === "dismissed" || s === "accepting" || s === "accepted" ||
      s === "accept_failed" || s === "invalidated";
  }

  function zuSuggestMarkTurn(key, state) {
    if (!key) return;
    var rec = zuSuggestTurnRecordOf(key);
    rec.state = state;
    rec.done = true;
  }

  function zuSuggestIsEnabled() {
    if (typeof mobileMode !== "undefined" && mobileMode) return false;
    return !!(typeof state === "object" && state && state.suggestEnabled === true);
  }

  /* 诊断有界：同一原因码 1s 内不重复写（心跳路径可能高频调用） */
  function zuSuggestSetDiag(code, elapsedMs) {
    if (!code) return;
    var now = Date.now();
    if (zuSuggestDiag.code === code && now - zuSuggestDiag.at < 1000) return;
    zuSuggestDiag = { code: code, at: now, elapsedMs: typeof elapsedMs === "number" && isFinite(elapsedMs) ? elapsedMs : 0 };
  }

  function zuSuggestDiagnostics() {
    return Object.freeze({
      code: zuSuggestDiag.code,
      at: zuSuggestDiag.at,
      elapsedMs: zuSuggestDiag.elapsedMs,
      inflight: !!zuSuggestInflight,
      panes: zuSuggestPanes ? zuSuggestPanes.size : 0,
      cached: zuSuggestCache ? zuSuggestCache.size : 0
    });
  }

  function zuSuggestEnsureStyle() {
    if (typeof document === "undefined") return;
    var st = document.querySelector("style." + ZU_SUGGEST_STYLE_CLS);
    if (st && st.getAttribute("data-zusage-suggest-gen") !== String(MY_GEN)) {
      try { st.remove(); } catch (e) { }
      st = null;
    }
    if (!st) {
      st = document.createElement("style");
      st.className = ZU_SUGGEST_STYLE_CLS;
      st.setAttribute("data-zusage-suggest-gen", String(MY_GEN));
      st.textContent = ZU_SUGGEST_STYLE;
      (document.head || document.documentElement).appendChild(st);
    }
    zuSuggestStyleEl = st;
  }

  function zuSuggestRemoveStyle() {
    try {
      if (zuSuggestStyleEl && zuSuggestStyleEl.parentNode) zuSuggestStyleEl.parentNode.removeChild(zuSuggestStyleEl);
    } catch (e) { }
    zuSuggestStyleEl = null;
    if (typeof document !== "undefined") {
      try {
        document.querySelectorAll("style." + ZU_SUGGEST_STYLE_CLS).forEach(function (el) {
          if (el.getAttribute("data-zusage-suggest-gen") === String(MY_GEN)) el.remove();
        });
      } catch (e) { }
    }
  }

  /* 宿主阻塞门：可见的全局模态（对话框 / 插件面板）一律挡；pane 内的斜杠菜单、模型面板、接管卡
   * 只挡本 pane——别的分栏的浮层不该被本 pane 的菜单挡掉。
   * role="dialog" 必须可见才算占用：自家 zu-sub-pop 子弹层关而不卸（display:none 仍挂
   * role="dialog"），裸存在性检查会把它误当宿主模态，建议被永久否决（12-11 真机实锤）。 */
  function zuSuggestBlockingOpen(pane) {
    if (typeof document === "undefined") return false;
    try {
      if (document.querySelector('.zusage-panel.open')) return true;
      var dialogs = document.querySelectorAll('[role="dialog"]');
      for (var di = 0; di < dialogs.length; di++) {
        var dg = dialogs[di];
        if (dg.getClientRects && dg.getClientRects().length > 0) return true;
      }
      /* 补全面板 / 模型面板 / 审批卡 / 权限框：portal 挂在 pane 根之外，必须全文档查。
       * 可见性读不到（无 getClientRects 的环境）一律按「在场」处理：宁可让位宿主，绝不抢菜单。 */
      var cards = document.querySelectorAll(ZU_SUGGEST_DOC_MENUS);
      for (var ci = 0; ci < cards.length; ci++) {
        var card = cards[ci];
        if (!card) continue;
        if (typeof card.getClientRects !== "function") return true;
        try { if (card.getClientRects().length > 0) return true; } catch (eC) { return true; }
      }
      var root = pane && pane.inst ? zuSuggestComposerOf(pane.inst) : null;
      if (!root || typeof root.closest !== "function") return false;
      var paneRoot = root.closest("[data-session-pane-root]") || root.closest("[data-session-id]");
      if (!paneRoot || typeof paneRoot.querySelector !== "function") return false;
      return !!paneRoot.querySelector(ZU_SUGGEST_PANE_MENUS);
    } catch (e) { return false; }
  }

  /* IME 组合态按 pane 归属判定：别的输入框（设置页搜索框、别的 pane）的组合同样会触发
   * compositionstart，但不该阻塞本 pane。
   * 组合结束只认三件事：compositionend、组合目标节点被摘除（宿主重建编辑器 / 目标切换）、
   * 新的 compositionstart 顶替。**不设任何固定时长**——组合 5 秒、30 秒都不能误判成已结束
   * 而把幽灵文本恢复出来（UX 2.2 第十节）。 */
  var zuSuggestComposing = false, zuSuggestComposingTarget = null;
  function zuSuggestComposingAlive() {
    if (!zuSuggestComposing) return false;
    var t = zuSuggestComposingTarget;
    if (t && typeof t.isConnected === "boolean" && !t.isConnected) {
      zuSuggestComposing = false;
      zuSuggestComposingTarget = null;
      return false;
    }
    return true;
  }

  function zuSuggestComposingOf(pane) {
    var ed = pane ? (zuSuggestEditorOf(zuSuggestComposerOf(pane.inst)) || (pane.active ? pane.active.ed : null)) : null;
    if (ed) {
      var host = zuSuggestHostComposingState(ed);
      if (host === true) return true;   /* 宿主自报组合中：漏听 compositionstart 也不误渲染 */
      if (host === false) {
        /* 宿主自报未组合 ⇒ 我们的全局标志已过期（漏听 compositionend / 目标未被摘除）。
         * 去掉固定时长后这是唯一的兜底解除路径，不清就会让该 pane 永久卡在 ime_composing。 */
        zuSuggestComposing = false;
        zuSuggestComposingTarget = null;
        return false;
      }
    }
    if (!zuSuggestComposingAlive()) return false;
    if (!pane || !zuSuggestComposingTarget) return zuSuggestComposing;
    if (!ed) return false;
    return zuSuggestComposingTarget === ed || (ed.contains && ed.contains(zuSuggestComposingTarget));
  }

  /* 宿主编辑器自报组合态（私有 API）：true / false / null＝不可知（桥缺席或抛错时按不可知处理，
   * 此时才退回我们自己的 composition 事件标志）。 */
  function zuSuggestHostComposingState(ed) {
    try {
      var lex = ed && ed.__lexicalEditor;
      if (!lex || typeof lex.isComposing !== "function") return null;
      return lex.isComposing() === true;
    } catch (e) { return null; }
  }

  function zuSuggestEditorOf(composer) {
    if (!composer || typeof composer.querySelector !== "function") return null;
    if (composer.getAttribute && composer.getAttribute("data-testid") === "v4-composer-input") return composer;
    try { return composer.querySelector('[data-testid="v4-composer-input"]') || composer.querySelector('[contenteditable="true"]'); } catch (e) { return null; }
  }

  function zuSuggestIsEmpty(ed) {
    if (!ed) return false;
    try {
      var api = ed.__zcodeLexicalInputE2E;
      if (api && typeof api.getText === "function") return !String(api.getText() || "").trim();
    } catch (e) { }
    return !String(ed.textContent || "").replace(/[\u200b\ufeff\s]/g, "");
  }

  /* 严格空：连空白字符都没有。采纳与右方向键用它——只打了空格的草稿也是用户已有内容，
   * 不得被建议整段覆盖（UX 2.2 第八节：证明不了安全就退回原生行为）。 */
  function zuSuggestIsStrictlyEmpty(ed) {
    if (!ed) return false;
    try {
      var api = ed.__zcodeLexicalInputE2E;
      if (api && typeof api.getText === "function") return String(api.getText() || "") === "";
    } catch (e) { }
    return String(ed.textContent || "").replace(/[\u200b\ufeff]/g, "") === "";
  }

  /* 草稿正文原文（手势基线用）：读不到返回 null＝不可知，不可知时绝不做归属裁决。 */
  function zuSuggestDraftTextOf(ed) {
    if (!ed) return null;
    try {
      var api = ed.__zcodeLexicalInputE2E;
      if (api && typeof api.getText === "function") return String(api.getText() || "");
    } catch (e) { return null; }
    try { return String(ed.textContent || ""); } catch (e2) { return null; }
  }

  /* 附件逐项计数（用于「数量增加＝用户构建了草稿」的基线比较）：读不到返回 -1＝不可知。 */
  function zuSuggestAttachmentCount(pane) {
    var composer = pane && pane.inst ? zuSuggestComposerOf(pane.inst) : null;
    if (!composer || typeof composer.querySelectorAll !== "function") return -1;
    try {
      var nodes = composer.querySelectorAll(ZU_SUGGEST_ATTACH_ITEM_SEL);
      return nodes && typeof nodes.length === "number" ? nodes.length : -1;
    } catch (e) { return -1; }
  }

  /* 是否已有非文本草稿（附件 / 引用）：存在性判定，渲染与采纳门用；不可知一律按「无附件」处理。 */
  function zuSuggestHasNonTextDraft(pane) {
    var composer = pane && pane.inst ? zuSuggestComposerOf(pane.inst) : null;
    if (!composer || typeof composer.querySelector !== "function") return false;
    try { return !!composer.querySelector(ZU_SUGGEST_ATTACH_SEL); } catch (e) { return false; }
  }

  /* 本 pane 是否已有真实草稿内容（正文或附件 / 引用）。
   * 编辑器暂不可见 / 重建中时返回 false：证明不了草稿变化，就绝不据此把本轮判成已忽略。 */
  function zuSuggestDraftDirty(pane) {
    if (!pane) return false;
    var composer = zuSuggestComposerOf(pane.inst);
    var ed = zuSuggestEditorOf(composer) || (pane.active ? pane.active.ed : null);
    if (!ed) return false;
    return !zuSuggestIsEmpty(ed) || zuSuggestHasNonTextDraft(pane);
  }

  /* 本 pane 当前可被忽略的轮次键（去重）：浮层在办 > 挂起中 > 最近一次渲染/发起的轮 > pane 身份 > 快照身份。
   * 12-11 真机实证：HIDE 之后 pane.active 已是空，只看 active / pendingKey 会拿不到键，
   * 于是「用户输入」只 HIDE 不 DISMISS，清空草稿后旧建议复活。 */
  function zuSuggestDismissableKeys(pane) {
    var keys = [];
    if (!pane) return keys;
    var push = function (k) { if (k && keys.indexOf(k) < 0) keys.push(k); };
    if (pane.active && pane.active.key) push(pane.active.key);
    if (pane.pendingKey) push(pane.pendingKey);
    if (pane.lastKey) push(pane.lastKey);
    var sid = zuSuggestSidOf(pane.inst);
    if (pane.identity && pane.identity.sessionId === sid) push(zuSuggestIdentityKey(pane.identity));
    var snapId = zuSuggestIdentityFromSnap(pane);
    if (snapId && snapId.sessionId === sid) push(zuSuggestIdentityKey(snapId));
    return keys;
  }

  /* 本轮 DISMISS：键解析不出来时只 HIDE（证明不了是哪一轮，就绝不误杀）。 */
  function zuSuggestDismissPaneKeys(pane, reason) {
    var keys = zuSuggestDismissableKeys(pane);
    if (!keys.length) { zuSuggestHide(pane, "draft_not_empty"); return false; }
    for (var i = 0; i < keys.length; i++) zuSuggestDismissTurn(keys[i], reason || "suggestion_dismissed");
    return true;
  }

  /* 真实草稿变化后的统一裁决：有内容 → 本轮 DISMISS（取消在途、清延后、同步其它 pane、禁止复活）；
   * 仍为空 → 返回 false，交给调用方重评。宿主程序化写草稿（历史回填 / @ 插入 / 编辑重发预填）
   * 不派发 beforeinput / paste / drop，因此不会被误判成用户主动输入。 */
  function zuSuggestSettleDraft(pane, reason) {
    if (!pane || !zuSuggestDraftDirty(pane)) return false;
    return zuSuggestDismissPaneKeys(pane, reason || "suggestion_dismissed");
  }

  /* ---------- 手势归属（12-11 真机：键入/粘贴都不发 input） ---------- */
  function zuSuggestEditorOfPane(pane) {
    if (!pane) return null;
    return zuSuggestEditorOf(zuSuggestComposerOf(pane.inst)) || (pane.active ? pane.active.ed : null);
  }

  function zuSuggestMarkGesture(pane, kind, baseline) {
    if (!pane) return false;
    var draft = typeof baseline === "string" ? baseline : zuSuggestDraftTextOf(zuSuggestEditorOfPane(pane));
    if (draft === null) return false;   /* 读不到基线：不做归属（宁可少一次忽略，也不误杀整轮） */
    pane.gesture = { at: Date.now(), draft: draft, kind: kind || "input", checked: false };
    if (pane.gestureTimer) { try { clearTimeout(pane.gestureTimer); } catch (e) { } pane.gestureTimer = 0; }
    if (typeof setTimeout === "function") {
      pane.gestureTimer = setTimeout(function () { pane.gestureTimer = 0; zuSuggestResolveGesture(pane); }, ZU_SUGGEST_GESTURE_CHECK_MS);
      if (pane.gestureTimer && typeof pane.gestureTimer.unref === "function") pane.gestureTimer.unref();
    }
    return true;
  }

  /* 手势裁决：草稿确实变了 → 本轮 DISMISS；没变（空草稿上按退格、宿主取消了粘贴、取消组合）→ 不忽略。
   * 组合进行中不裁决（组合提交与取消都要等 compositionend 才能分清）。
   * 首次核验无变化即放行恢复（不为了极小概率的延帧把幽灵文本压住一整窗）；窗口内仍继续复核，
   * 延帧落下的正文照样判为本轮用户输入。 */
  function zuSuggestResolveGesture(pane) {
    var g = pane && pane.gesture;
    if (!g) return false;
    if (stale() || !zuSuggestIsEnabled()) { pane.gesture = null; return false; }
    if (zuSuggestComposingOf(pane)) return false;
    var ed = zuSuggestEditorOfPane(pane);
    if (!ed) {
      /* 编辑器暂时解析不到（宿主重渲染把 composer 摘了）：不裁决也不丢，等窗口内编辑器回来再比；
       * 窗口到期仍读不到才作废。此刻就丢掉，「刚输入就赶上重渲染」的那次输入会漏判成未忽略。 */
      if (Date.now() - g.at >= ZU_SUGGEST_GESTURE_MS) pane.gesture = null;
      return false;
    }
    var draft = zuSuggestDraftTextOf(ed);
    if (draft === null) { pane.gesture = null; return false; }
    if (draft !== g.draft) {
      pane.gesture = null;
      return zuSuggestDismissPaneKeys(pane, "suggestion_dismissed");
    }
    g.checked = true;
    if (Date.now() - g.at >= ZU_SUGGEST_GESTURE_MS) pane.gesture = null;   /* 窗口内没变：手势作废 */
    return false;
  }

  /* 模型身份只从本 pane 内解析：先 pane 根，再该 pane 内的 composer，最后该 composer 的
   * v4-model-config 锚点。禁止 document 全局查询，禁止用全局最近活跃会话兜底——
   * 跨 pane 拼 provider/model 会把建议发到别的会话的供应商上。 */
  function zuSuggestReadModel(composer) {
    if (!composer || typeof composer.closest !== "function") return null;
    var root = null;
    try {
      root = composer.closest("[data-session-pane-root]") || composer.closest("[data-session-id]");
    } catch (e) { root = null; }
    if (!root || typeof root.querySelectorAll !== "function") return null;
    var list = [];
    try { list = root.querySelectorAll('[data-testid="v4-model-config"]') || []; } catch (e) { list = []; }
    /* pane 根内出现多个模型锚点（嵌套子 pane 等）时归属不可证明：宁可判不可用，
     * 也不猜一个可能属于别的会话的 provider/model。 */
    if (list.length !== 1) return null;
    var cfgEl = list[0];
    if (!cfgEl || typeof cfgEl.getAttribute !== "function") return null;
    var providerId = cfgEl.getAttribute("data-provider") || "";
    var modelId = cfgEl.getAttribute("data-model") || "";
    if (!providerId || !modelId) return null;
    return { providerId: providerId, modelId: modelId };
  }

  /* pickedSid 由泵帧驱动、会滞后；pane 根上的 data-session-id 是 DOM 真值。
   * 采纳与渲染前用它复核，避免「泵帧未到 → 旧会话建议被写进新会话草稿」。 */
  function zuSuggestPaneRootMatches(pane, sid) {
    if (!pane || !sid) return false;
    var composer = zuSuggestComposerOf(pane.inst);
    if (!composer || typeof composer.closest !== "function") return false;
    var root = null;
    try { root = composer.closest("[data-session-id]"); } catch (e) { root = null; }
    if (!root || typeof root.getAttribute !== "function") return false;
    return root.getAttribute("data-session-id") === sid;
  }

  function zuSuggestContextRevision() {
    try {
      var u = typeof state === "object" && state ? state.pluginUpdate : null;
      var v = u && u.enhanceContext;
      return v && typeof v.revision === "string" && v.revision ? v.revision : "";
    } catch (e) { return ""; }
  }

  function zuSuggestAutoConsentNow() {
    try {
      var u = typeof state === "object" && state ? state.pluginUpdate : null;
      return !!(u && u.suggestContext && u.suggestContext.autoConsent === true);
    } catch (e) { return false; }
  }

  /* 授权与预算视图：策略未启用时连 IPC 都不发（默认安装就是这种状态）。
   * SUG21-P1-01：轮数/字符预算取 min(建议默认, 主进程已确认策略)——用户只允许 1 轮/4000 字符
   * 时不得外发更多；策略值来自已确认广播，不读未保存草稿。 */
  function zuSuggestContextView() {
    try {
      var u = typeof state === "object" && state ? state.pluginUpdate : null;
      var v = u && u.enhanceContext;
      var rev = v && typeof v.revision === "string" && v.revision ? v.revision : "";
      var enabled = !!(v && v.enabled === true);
      var turns = ZU_SUGGEST_TURNS, maxChars = ZU_SUGGEST_MAX_CHARS;
      /* 策略枚举与主进程 ENHANCE_CONTEXT_TURNS 同源（1/3/5/10）；本分片不跨片引用核心常量 */
      if (enabled && v && [1, 3, 5, 10].indexOf(v.turns) >= 0) turns = Math.min(ZU_SUGGEST_TURNS, v.turns);
      if (enabled && v && typeof v.maxChars === "number" && v.maxChars > 0) maxChars = Math.min(ZU_SUGGEST_MAX_CHARS, v.maxChars);
      return { revision: rev, enabled: enabled, turns: turns, maxChars: maxChars };
    } catch (e) { return { revision: "", enabled: false, turns: ZU_SUGGEST_TURNS, maxChars: ZU_SUGGEST_MAX_CHARS }; }
  }

  function zuSuggestSidOf(inst) {
    try { return (inst && inst.getSid && String(inst.getSid() || "")) || ""; } catch (e) { return ""; }
  }

  function zuSuggestScopeOf(inst) {
    try { return (inst && inst.getScope && inst.getScope()) || null; } catch (e) { return null; }
  }

  function zuSuggestComposerOf(inst) {
    try { return (inst && inst.getComposer && inst.getComposer()) || null; } catch (e) { return null; }
  }

  function zuSuggestPaneOf(inst) {
    if (!zuSuggestPanes || !inst) return null;
    var id = "";
    try { id = inst.getPaneId ? String(inst.getPaneId() || "") : ""; } catch (e) { id = ""; }
    if (!id) id = "sid:" + zuSuggestSidOf(inst);
    if (!id || id === "sid:") return null;
    var pane = zuSuggestPanes.get(id);
    if (!pane) {
      pane = { id: id, inst: inst, prev: null, lastSnap: null, sharedAt: 0, identity: null, pendingKey: "",
               doneKey: "", lastKey: "", attempt: 1, collectFails: 0, turnDeadlineAt: 0,
               timer: 0, retryTimer: 0, recheckTimer: 0, gestureTimer: 0, store: null, off: null, storeSid: "", storeCheckAt: 0,
               active: null, attachSeen: undefined,
               gesture: null, compBaseline: null, snapIdSig: "", snapId: null };
      zuSuggestPanes.set(id, pane);
    } else {
      pane.inst = inst;
    }
    return pane;
  }

  /* 当前轮身份：优先 pane 挂着的在办身份；会话切走再切回时 pane.identity 已被清空，
   * 按最近一次快照重建——只在空闲完成态重建，且只用于「从缓存恢复」，绝不为历史轮发新请求
   * （UX 2.2 第十二节：切回会话不重新调用模型）。 */
  function zuSuggestIdentityFromSnap(pane) {
    if (!pane) return null;
    var snap = pane.lastSnap;
    var sid = zuSuggestSidOf(pane.inst);
    if (!snap || !sid || snap.sessionId !== sid) return null;
    if (!snap.control || snap.control.phase !== "completedSuccess") return null;
    var scope = zuSuggestScopeOf(pane.inst);
    if (!scope || scope.remoteSessionId !== "") return null;
    /* 同一快照只做一次整窗分组：输入事件会高频走到这里，按 seq/会话/代际/窗口长度签名缓存
     * （seq 不可知时不缓存——宁可多算一次，也不拿陈旧身份做裁决）。 */
    var rows = snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window : [];
    var sig = typeof snap.seq === "number" ? [snap.seq, sid, snap.logEpoch || "", rows.length].join("|") : "";
    if (sig && pane.snapIdSig === sig) return pane.snapId || null;
    var target = zuSuggestTargetTurnKey(snap);
    var identity = target ? {
      workspaceKey: (scope.identity || scope.workspacePath) || "",
      remoteSessionId: scope.remoteSessionId || "",
      sessionId: sid,
      logEpoch: typeof snap.logEpoch === "string" ? snap.logEpoch : "",
      productTurnId: target
    } : null;
    if (sig) { pane.snapIdSig = sig; pane.snapId = identity; }
    return identity;
  }

  /* 事件目标 → pane：先全量精确匹配输入框（内层 pane 的输入框绝不能算给外层 composer），再退到 composer 根包含。 */
  function zuSuggestPaneForNode(target) {
    if (!zuSuggestPanes || !target) return null;
    var found = null;
    zuSuggestPanes.forEach(function (pane) {
      if (found) return;
      var ed = zuSuggestEditorOfPane(pane);
      if (ed && (target === ed || (ed.contains && ed.contains(target)))) found = pane;
    });
    if (found) return found;
    zuSuggestPanes.forEach(function (pane) {
      if (found) return;
      var composer = zuSuggestComposerOf(pane.inst);
      if (composer && (target === composer || (composer.contains && composer.contains(target)))) found = pane;
    });
    return found;
  }

  /* 严格按输入框归属：input / beforeinput / composition 只认 Lexical 输入框内的目标。
   * composer 根内还有模型面板搜索框、隐藏 file input 等其它可输入节点——把它们的输入算到本 pane
   * 会误判成「用户主动输入」而永久忽略本轮建议（UX 2.2 第五节）。 */
  function zuSuggestPaneForEditor(target) {
    if (!zuSuggestPanes || !target) return null;
    var found = null;
    zuSuggestPanes.forEach(function (pane) {
      if (found) return;
      var ed = zuSuggestEditorOfPane(pane);
      if (ed && (target === ed || (ed.contains && ed.contains(target)))) found = pane;
    });
    return found;
  }

  /* ---------- 身份与缓存 ---------- */
  function zuSuggestIdentityKey(identity) {
    if (!identity) return "";
    return JSON.stringify([identity.workspaceKey || "", identity.remoteSessionId || "", identity.sessionId || "",
      identity.logEpoch || "", identity.productTurnId || ""]);
  }

  function zuSuggestCacheGet(key) {
    if (!zuSuggestCache || !key) return null;
    var entry = zuSuggestCache.get(key);
    if (!entry) return null;
    zuSuggestCache.delete(key);
    zuSuggestCache.set(key, entry);   /* 触碰即刷新 LRU 次序 */
    return entry;
  }

  function zuSuggestCachePut(key, entry) {
    if (!zuSuggestCache || !key) return;
    zuSuggestCache.delete(key);
    zuSuggestCache.set(key, entry);
    while (zuSuggestCache.size > ZU_SUGGEST_CACHE_MAX) {
      var oldest = zuSuggestCache.keys().next().value;
      if (oldest === undefined) break;
      zuSuggestCache.delete(oldest);
    }
  }

  /* ---------- 浮层（按 pane 清理） ---------- */
  function zuSuggestRemoveOverlay(pane) {
    var act = pane && pane.active;
    if (!act) return;
    if (act.ttl) { try { clearTimeout(act.ttl); } catch (e) { } }
    try { if (act.ov && act.ov.parentNode) act.ov.parentNode.removeChild(act.ov); } catch (e) { }
    try { if (act.host && typeof act.host.removeAttribute === "function") act.host.removeAttribute(ZU_SUGGEST_ACTIVE_ATTR); } catch (e) { }
    pane.active = null;
  }

  function zuSuggestTryRender(pane, key, suggestion, remainMs) {
    if (!pane || stale() || !zuSuggestIsEnabled() || !suggestion) return false;
    var inst = pane.inst;
    var ed = zuSuggestEditorOf(zuSuggestComposerOf(inst));
    if (!ed || !ed.parentElement) { zuSuggestSetDiag("editor_not_ready"); return false; }
    /* SUG21-P1-04：只读/禁用/宿主隐藏（aria-hidden）的编辑器不得展示建议 */
    if (typeof ed.isContentEditable === "boolean" && !ed.isContentEditable) { zuSuggestSetDiag("editor_not_ready"); return false; }
    if (ed.getAttribute && ed.getAttribute("contenteditable") === "false") { zuSuggestSetDiag("editor_not_ready"); return false; }
    if (zuSuggestComposingOf(pane)) { zuSuggestSetDiag("ime_composing"); return false; }
    if (!zuSuggestIsEmpty(ed)) { zuSuggestSetDiag("draft_not_empty"); return false; }
    if (zuSuggestHasNonTextDraft(pane)) { zuSuggestSetDiag("draft_not_empty"); return false; }   /* 附件/引用在位：不压幽灵文本 */
    if (zuSuggestBlockingOpen(pane)) { zuSuggestSetDiag("interaction_blocked"); return false; }
    var paneRoot2 = null;
    try { paneRoot2 = ed.closest("[data-session-pane-root]") || ed.closest("[data-session-id]"); } catch (eA) { paneRoot2 = null; }
    if (paneRoot2 && typeof paneRoot2.getAttribute === "function" && paneRoot2.getAttribute("aria-hidden") === "true") { zuSuggestSetDiag("interaction_blocked"); return false; }
    /* 本轮已忽略 / 已采纳 / 已失效：任何路径都不得再渲染（终态挂在共享记录上，不怕浮层被摘） */
    if (zuSuggestTurnSettled(key)) return false;
    var cached = zuSuggestCacheGet(key);
    if (!cached || cached.state !== "ready" || cached.dismissed || cached.accepted) return false;
    /* 缓存条目的会话身份必须仍是当前会话：在途的旧会话回执绝不能渲染进新会话输入框 */
    if (cached.identity && cached.identity.sessionId && cached.identity.sessionId !== zuSuggestSidOf(inst)) return false;
    if (cached.identity && cached.identity.sessionId && !zuSuggestPaneRootMatches(pane, cached.identity.sessionId)) return false;
    if (!(remainMs > 0)) { zuSuggestSetDiag("suggestion_expired"); return false; }
    zuSuggestRemoveOverlay(pane);
    zuSuggestEnsureStyle();
    var host = ed.parentElement;
    var ov = document.createElement("div");
    ov.className = ZU_SUGGEST_OVERLAY_CLS;
    ov.setAttribute("data-zusage-suggest-gen", String(MY_GEN));
    ov.setAttribute("data-zusage-suggest-pane", String(pane.id));
    var txt = document.createElement("span");
    txt.className = "zu-ghost-text";
    txt.setAttribute("aria-hidden", "true");
    txt.textContent = suggestion;
    ov.appendChild(txt);
    var btn = document.createElement("button");
    btn.type = "button";
    btn.tabIndex = -1;
    btn.className = "zu-ghost-tab-btn";
    btn.setAttribute("aria-label", L("使用建议的提示词", "Use suggested prompt"));
    /* 悬停才出现的原生 tooltip：不占输入框默认视觉空间（UX 2.2 第四节） */
    btn.title = L("Tab 采纳 · Esc 忽略", "Tab to accept · Esc to dismiss");
    btn.addEventListener("pointerdown", function (ev) { ev.preventDefault(); });
    btn.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      /* 渲染期捕获的 pane 可能已被宿主重建换成新记录：认不出就什么都不做，绝不写进孤儿输入框 */
      var live = (zuSuggestPanes && zuSuggestPanes.get(pane.id) === pane) ? pane : null;
      if (live) zuSuggestAccept(live);
    });
    var kbd = document.createElement("kbd");
    kbd.className = "zu-ghost-kbd";
    kbd.textContent = "\u21e5 Tab";
    btn.appendChild(kbd);
    ov.appendChild(btn);
    /* 浮层是编辑器的兄弟节点：按编辑器在父容器内的偏移与其自身的字号/行高/内边距对齐，
     * 否则幽灵文本会比采纳后的真实文本偏右偏下、换行位置也不一致。 */
    try {
      var cs = (typeof window === "object" && window && typeof window.getComputedStyle === "function") ? window.getComputedStyle(ed) : null;
      if (cs) {
        ov.style.fontSize = cs.fontSize;
        ov.style.lineHeight = cs.lineHeight;
        ov.style.fontFamily = cs.fontFamily;
        ov.style.paddingLeft = cs.paddingLeft;
        ov.style.paddingTop = cs.paddingTop;
      }
      if (typeof ed.offsetLeft === "number") { ov.style.left = ed.offsetLeft + "px"; ov.style.top = ed.offsetTop + "px"; }
    } catch (e) { }
    host.appendChild(ov);
    host.setAttribute(ZU_SUGGEST_ACTIVE_ATTR, "1");
    pane.active = { key: key, sid: zuSuggestSidOf(inst), ed: ed, host: host, ov: ov, suggestion: suggestion, ttl: 0 };
    pane.lastKey = key;   /* HIDE 之后仍要能定位本轮：手势裁决与附件增量都靠它 */
    pane.attachSeen = zuSuggestAttachmentCount(pane);   /* 展示时刻的附件基线：此后增加＝用户构建了草稿 */
    if (typeof setTimeout === "function") {
      pane.active.ttl = setTimeout(function () {
        if (pane.active && pane.active.key === key) zuSuggestRemoveOverlay(pane);
      }, Math.min(2147483600, remainMs + 60));
      if (pane.active.ttl && typeof pane.active.ttl.unref === "function") pane.active.ttl.unref();
    }
    return true;
  }

  /* ---------- 采纳 ---------- */
  function zuSuggestCanAccept(pane) {
    var act = pane.active;
    if (!act || !act.ed || !act.suggestion) return false;
    /* 浮层已被宿主重渲染摘掉：不算有效建议，Tab 必须让位宿主 */
    if (act.ov && typeof act.ov.isConnected === "boolean" && !act.ov.isConnected) { zuSuggestRemoveOverlay(pane); return false; }
    if (stale() || !zuSuggestIsEnabled()) return false;
    var ed = act.ed;
    if (typeof ed.isConnected === "boolean" && !ed.isConnected) return false;
    if (typeof ed.isContentEditable === "boolean" && !ed.isContentEditable) return false;
    if (ed.getAttribute && ed.getAttribute("contenteditable") === "false") return false;
    var api = ed.__zcodeLexicalInputE2E;
    if (!api || typeof api.setText !== "function" || typeof api.getText !== "function") return false;
    if (zuSuggestComposingOf(pane) || zuSuggestBlockingOpen(pane)) return false;
    if (!zuSuggestIsStrictlyEmpty(ed)) return false;   /* 只打空格的草稿也是用户内容：不得被建议覆盖 */
    if (zuSuggestHasNonTextDraft(pane)) return false;   /* 附件 / 引用等非文本草稿在位：Tab 让位宿主 */
    if (zuSuggestSidOf(pane.inst) !== act.sid) return false;
    if (!zuSuggestPaneRootMatches(pane, act.sid)) return false;   /* DOM 真值复核（pickedSid 会滞后） */
    if (zuSuggestTurnSettled(act.key)) return false;              /* 已忽略 / 已采纳 / 已失效 */
    /* 配置与用途授权必须仍然有效，且不得跨策略代际采纳旧建议 */
    var ctxNow = zuSuggestContextView();
    if (!ctxNow.revision || ctxNow.enabled !== true || !zuSuggestAutoConsentNow()) return false;
    var cached = zuSuggestCacheGet(act.key);
    if (!cached || cached.state !== "ready" || cached.dismissed || cached.accepted) return false;
    if (cached.contextRevision && cached.contextRevision !== ctxNow.revision) return false;
    if (cached.identity && cached.identity.sessionId && cached.identity.sessionId !== zuSuggestSidOf(pane.inst)) return false;
    return true;
  }

  /* ACCEPT：先写入、成功才让调用方吞键（UX 2.2 第七节）。
   * 同步抛错 → 返回 false，宿主原生 Tab / 方向键行为保持不变，浮层留在原地可重试；
   * 写入已发出 → 进入 accepting（撤浮层、同轮其它 pane 同步撤、本轮不再接受新请求），
   * 终态要等写后回读：一致＝accepted，不一致＝accept_failed（记录真实失败，绝不假装已采纳）。 */
  function zuSuggestAccept(pane) {
    if (!pane) {
      if (!zuSuggestPanes) return false;
      zuSuggestPanes.forEach(function (p) { if (!pane && p.active) pane = p; });
      if (!pane) return false;
    }
    if (!zuSuggestCanAccept(pane)) return false;
    var act = pane.active, ed = act.ed, text = act.suggestion, key = act.key;
    var api = ed.__zcodeLexicalInputE2E;
    try { api.setText(text); } catch (e) { zuSuggestSetDiag("accept_failed"); return false; }
    zuSuggestMarkTurn(key, "accepting");
    /* 撤浮层（草稿即将非空，浮层不得压住正文）+ 同轮其它 pane 同步撤 + 清本轮挂起与延后 */
    zuSuggestReleaseTurn(key, "suggestion_accepted");
    pane.doneKey = key;
    try { if (typeof ed.focus === "function") ed.focus(); } catch (e) { }
    /* 写后校验必须异步：宿主 replaceEditorText 走 editor.update（非 discrete），
     * 提交落在 microtask，同步 getText 读到的是写入前的旧状态——同步回读会恒判失败。 */
    var norm = function (s) { return String(s || "").replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, "$1").replace(/\s+/g, " ").trim(); };
    var verify = function () {
      /* 已销毁 / 已关闭：不再写任何状态（记录与缓存都已清零） */
      if (stale() || !zuSuggestIsEnabled()) return;
      /* 复验必须用「此刻」的桥与编辑器，不用采纳时捕获的旧句柄：宿主可能已重建编辑器，
       * 旧句柄回读成功不代表写进了当前草稿。编辑器已断开或桥已缺席一律记 accept_failed，
       * 绝不假装已采纳；桥对象被宿主换过但当前草稿确实有这段正文，仍按真实结果记 accepted。 */
      var edNow = act.ed;
      var apiNow = edNow && edNow.__zcodeLexicalInputE2E;
      var gone = !edNow || (typeof edNow.isConnected === "boolean" && !edNow.isConnected) ||
        !apiNow || typeof apiNow.getText !== "function";
      var back = "";
      if (!gone) { try { back = String(apiNow.getText() || ""); } catch (e) { back = ""; gone = true; } }
      var ok = !gone && norm(back) === norm(text);
      var rec = zuSuggestTurnRecordOf(key);
      if (rec.state === "accepting") rec.state = ok ? "accepted" : "accept_failed";
      if (ok) {
        var cached = zuSuggestCacheGet(key);
        if (cached) { cached.accepted = true; zuSuggestCachePut(key, cached); }
      }
      zuSuggestSetDiag(ok ? "suggestion_accepted" : "accept_failed");
    };
    if (typeof setTimeout === "function") { try { setTimeout(verify, 0); } catch (e) { verify(); } } else verify();
    return true;
  }

  /* ---------- 取消与在途 ---------- */
  function zuSuggestCancelInflight(reason) {
    var entry = zuSuggestInflight;
    if (!entry || entry.settled) { zuSuggestInflight = null; return; }
    entry.settled = true;
    if (entry.deadline) { try { clearTimeout(entry.deadline); } catch (e) { } entry.deadline = 0; }
    if (entry.transportId && typeof pluginRequest === "function") {
      try { pluginRequest("prompt-suggest-cancel", { requestId: entry.transportId }); } catch (e) { }
    }
    if (entry.transportId && typeof forgetPluginRequest === "function") {
      try { forgetPluginRequest(entry.transportId); } catch (e) { }
    }
    if (zuSuggestInflight === entry) zuSuggestInflight = null;
    zuSuggestSetDiag(reason || "request_cancelled");
  }

  function zuSuggestUnbindStore(pane) {
    if (!pane) return;
    if (pane.off) { try { pane.off(); } catch (e) { } pane.off = null; }
    if (pane.store) { try { if (typeof pane.store.off === "function") pane.store.off(); } catch (e) { } pane.store = null; }
  }

  function zuSuggestAbortPane(pane, reason) {
    if (!pane) return;
    if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
    if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
    if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
    if (pane.gestureTimer) { try { clearTimeout(pane.gestureTimer); } catch (e) { } pane.gestureTimer = 0; }
    pane.gesture = null;
    pane.pendingKey = "";
    /* 本轮作废时同步清掉延后条目：否则旧轮会在下一轮开跑后经 flush 复活，为已被取代的轮次发真请求 */
    for (var di = zuSuggestDeferred.length - 1; di >= 0; di--) {
      if (zuSuggestDeferred[di].pane === pane) zuSuggestDeferred.splice(di, 1);
    }
    if (zuSuggestInflight && zuSuggestInflight.pane === pane) zuSuggestCancelInflight(reason || "request_cancelled");
    zuSuggestRemoveOverlay(pane);
    /* 冲刷延后队列可能触发一次整窗深拷贝与入队：不能压在宿主 store 通知分发里，挪到下一个宏任务 */
    if (zuSuggestDeferred.length && typeof setTimeout === "function") { try { setTimeout(zuSuggestFlushDeferred, 0); } catch (e) { zuSuggestFlushDeferred(); } }
    else zuSuggestFlushDeferred();
  }

  /* ---------- 四类操作：HIDE / DISMISS / ACCEPT / INVALIDATE ---------- */
  /* HIDE：只撤浮层，不动缓存、不动轮次终态、不动在途与延后。阻塞解除后由 restore 重新评估
   * 展示资格，绝不因此重新调用模型。 */
  function zuSuggestHide(pane, reason) {
    if (!pane || !pane.active) return;
    zuSuggestRemoveOverlay(pane);
    if (reason) zuSuggestSetDiag(reason);
  }

  /* 按轮次键释放活动资源：在途请求、延后条目、各 pane 的定时器与挂起键、各 pane 的浮层。
   * 同轮多个 pane 一起清——共享终态必须同步到每个分栏（UX 2.2 第十二节）。 */
  function zuSuggestReleaseTurn(key, reason) {
    if (!key) return;
    if (zuSuggestInflight && zuSuggestInflight.key === key) zuSuggestCancelInflight(reason || "request_cancelled");
    for (var di = zuSuggestDeferred.length - 1; di >= 0; di--) {
      if (zuSuggestDeferred[di].key === key) zuSuggestDeferred.splice(di, 1);
    }
    if (!zuSuggestPanes) return;
    zuSuggestPanes.forEach(function (pane) {
      var mine = (pane.active && pane.active.key === key) || pane.pendingKey === key;
      if (!mine) return;
      if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
      if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
      if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
      pane.pendingKey = "";
      pane.doneKey = key;
      zuSuggestRemoveOverlay(pane);
    });
  }

  /* DISMISS：主动忽略本轮（Esc / 用户真实输入 / 粘贴 / 附件 / 拖入）。
   * 轮次级终态 + 清本轮全部活动资源 + 同步撤同轮其它 pane；迟到回执遇终态直接丢弃。 */
  function zuSuggestDismissTurn(key, reason) {
    if (!key) return;
    if (zuSuggestTurnSettled(key)) return;   /* 已采纳 / 已忽略 / 已失效：不得改写终态 */
    zuSuggestMarkTurn(key, "dismissed");
    var cached = zuSuggestCacheGet(key);
    if (cached) { cached.dismissed = true; zuSuggestCachePut(key, cached); }
    zuSuggestReleaseTurn(key, reason || "suggestion_dismissed");
    zuSuggestSetDiag(reason || "suggestion_dismissed");
  }

  /* INVALIDATE：生命周期失效（新轮开始 / 被取代 / 换代 / 配置 / 授权 / 关闭 / 销毁）——
   * 旧建议与活动资源一起清，迟到回执不得重新激活。 */
  function zuSuggestInvalidateTurn(key, reason) {
    if (!key) return;
    if (!zuSuggestTurnSettled(key)) zuSuggestMarkTurn(key, "invalidated");   /* 已结算的终态不得被改写 */
    if (zuSuggestCache && typeof zuSuggestCache.delete === "function") {
      try { zuSuggestCache.delete(key); } catch (e) { }
    }
    zuSuggestReleaseTurn(key, reason || "configuration_changed");
    if (reason) zuSuggestSetDiag(reason);
  }

  /* 会话切走：只清本 pane 浮层与在途，**不**标记为用户主动忽略（UX 2.2 第十二节）。
   * 本轮若还没有终态则记 parked：切回后不得为历史轮补发模型请求，但仍可从缓存恢复显示。
   * 只有 pane 根的 data-session-id（DOM 真值）也换了才算真的切走——store / 泵帧的瞬时错位
   * 不得把本轮打成终态，否则一次滞后就让整轮再也发不出建议（12-11 真机实证 pickedSid 会滞后）。 */
  function zuSuggestParkPane(pane, reason) {
    if (!pane) return;
    var key = pane.active ? pane.active.key : (pane.pendingKey || "");
    var sidNow = zuSuggestSidOf(pane.inst);
    var reallySwitched = !!sidNow && !zuSuggestPaneRootMatches(pane, sidNow);
    if (key && reallySwitched) {
      var rec = zuSuggestTurnRecordOf(key);
      if (!rec.state) { rec.state = "parked"; rec.done = true; }
    }
    pane.identity = null;
    pane.lastKey = "";
    pane.attachSeen = undefined;
    pane.gesture = null;
    pane.compBaseline = null;
    zuSuggestAbortPane(pane, reason || "session_changed");
  }

  /* pane 级失效：本轮（旧建议 + 活动资源）整体作废，迟到回执不得重新激活 */
  function zuSuggestInvalidatePane(pane, reason) {
    if (!pane) return;
    var key = pane.active ? pane.active.key : (pane.pendingKey || "");
    if (key) zuSuggestInvalidateTurn(key, reason);
    pane.identity = null;
    pane.lastKey = "";
    pane.attachSeen = undefined;
    pane.gesture = null;
    pane.compBaseline = null;
    zuSuggestAbortPane(pane, reason);
  }

  /* 新一轮开跑：旧建议与活动资源立刻作废（F06），但轮次记录保持原样——
   * 仍是挂起态（尚无终态）时，同键在新的完成边沿后可以重新请求（重跑/回滚的同一轮仍能出建议）；
   * 已有终态（ready / failed / no_suggestion / dismissed / accepted）则继续被 done 挡住，不重复付费请求。 */
  function zuSuggestSupersedePane(pane, reason) {
    if (!pane) return;
    var key = pane.active ? pane.active.key : (pane.pendingKey || "");
    if (key) {
      if (zuSuggestCache && typeof zuSuggestCache.delete === "function") {
        try { zuSuggestCache.delete(key); } catch (e) { }
      }
      zuSuggestReleaseTurn(key, reason || "turn_started");
    }
    pane.identity = null;
    pane.lastKey = "";
    pane.attachSeen = undefined;
    pane.gesture = null;
    pane.compBaseline = null;
    zuSuggestAbortPane(pane, reason || "turn_started");
  }

  /* ---------- 生命周期适配 ---------- */
  function zuSuggestTargetTurnKey(snap) {
    try {
      if (typeof zuEcGroupTurns !== "function") return "";
      var rows = snap && snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window : [];
      var groups = zuEcGroupTurns(rows);
      if (!groups.length) return "";
      return String(groups[groups.length - 1].key || "");
    } catch (e) { return ""; }
  }

  function zuSuggestHostBlock(snap) {
    try {
      var ctl = (snap && snap.control) || {};
      var works = Array.isArray(ctl.activeWorks) ? ctl.activeWorks : [];
      for (var i = 0; i < works.length; i++) {
        var kind = works[i] && works[i].kind;
        /* 主会话仍有后台子代理不算阻塞；但 Goal 续跑/校验、压缩、转向与主轮在途都会抢占输入框 */
        if (kind === "goalVerifier" || kind === "goalContinuation" || kind === "compact" ||
            kind === "turnSteer" || kind === "primaryTurn") return "goal_continuing";
      }
      var queue = snap && snap.queue;
      if (queue && Array.isArray(queue.items) && queue.items.length && queue.autoDrain !== false) return "queue_pending";
      var goal = snap && snap.goal;
      /* 宿主 goal.status ∈ active|paused|verifying|verified|notSatisfied|failed：
       * 只有 active/verifying 表示 Goal 还会自动继续；paused 与三个终态不阻塞。 */
      if (goal && typeof goal.status === "string" && /^(active|verifying)$/.test(goal.status)) return "goal_continuing";
    } catch (e) { return "projection_not_ready"; }
    return "";
  }

  function zuSuggestObserve(inst, st, fromShared) {
    if (stale() || !zuSuggestIsEnabled() || !inst || !st) return;
    var pane = zuSuggestPaneOf(inst);
    if (!pane) return;
    var sid = zuSuggestSidOf(inst);
    var snap = st.snapshot || null;
    if (fromShared) pane.sharedAt = Date.now();
    pane.lastSnap = snap;
    var next = {
      status: typeof st.status === "string" ? st.status : "",
      sessionId: snap && typeof snap.sessionId === "string" ? snap.sessionId : "",
      logEpoch: snap && typeof snap.logEpoch === "string" ? snap.logEpoch : "",
      phase: snap && snap.control && typeof snap.control.phase === "string" ? snap.control.phase : "",
      projectionReady: snap ? st.projectionReady !== false : undefined,
      seq: snap && typeof snap.seq === "number" ? snap.seq : null
    };
    var prev = pane.prev;
    /* seq 回退 = 投影被重置/回滚：只更新基线并作废在途，绝不与旧基线拼完成边沿 */
    if (prev && prev.seq != null && next.seq != null && next.seq < prev.seq) {
      pane.prev = next;
      zuSuggestInvalidatePane(pane, "configuration_changed");
      return;
    }
    pane.prev = next;
    if (!snap || !sid || next.sessionId !== sid) { zuSuggestParkPane(pane, "session_changed"); return; }
    /* 会话身份变了（pane 内切会话）必须立刻作废：否则在途的旧会话回执会把建议渲染进新会话输入框 */
    if (prev && prev.sessionId && next.sessionId && prev.sessionId !== next.sessionId) { zuSuggestParkPane(pane, "session_changed"); return; }
    if (prev && prev.logEpoch && next.logEpoch && prev.logEpoch !== next.logEpoch) { zuSuggestInvalidatePane(pane, "configuration_changed"); return; }
    if (next.phase === "running" || next.phase === "prewarming") { zuSuggestSupersedePane(pane, "turn_started"); return; }
    /* 完成边沿判定与宿主 SessionPane 同款：live→live、同会话、同日志代际、running→completedSuccess。
     * 首次挂载（prev 为空）、重连、换代只更新基线，不冒充新完成。 */
    var completed = !!prev && prev.status === "live" && next.status === "live" &&
      prev.sessionId === sid && next.sessionId === sid &&
      prev.logEpoch === next.logEpoch &&
      prev.phase === "running" && next.phase === "completedSuccess";
    if (!completed) return;
    zuSuggestOnCompleted(pane, snap, next);
  }

  function zuSuggestOnCompleted(pane, snap, next) {
    var inst = pane.inst;
    var scope = zuSuggestScopeOf(inst);
    var sid = next.sessionId;
    if (sid === "draft" || sid.indexOf("sess_subagent_") === 0) { zuSuggestSetDiag("turn_identity_mismatch"); return; }
    if (scope && scope.remoteSessionId !== "") { zuSuggestSetDiag("scope_unknown"); return; }   /* 远端会话：永久不支持 */
    var target = zuSuggestTargetTurnKey(snap);
    if (!target) { zuSuggestSetDiag("turn_identity_mismatch"); return; }
    var identity = {
      workspaceKey: (scope && (scope.identity || scope.workspacePath)) || "",
      remoteSessionId: (scope && scope.remoteSessionId) || "",
      sessionId: sid,
      logEpoch: next.logEpoch,
      productTurnId: target
    };
    var key = zuSuggestIdentityKey(identity);
    if (zuSuggestTurnSettled(key)) return;   /* 本轮已忽略 / 已采纳 / 已失效：重复边沿不得复活 */
    var cached = zuSuggestCacheGet(key);
    if (cached) {
      /* 本轮已有终态（建议/无建议/失败/已忽略/已采纳）：不重复请求；建议仍有效则原地恢复显示 */
      if (cached.state === "ready" && cached.suggestion && !cached.dismissed && !cached.accepted) {
        zuSuggestTryRender(pane, key, cached.suggestion, ZU_SUGGEST_TTL_MS - (Date.now() - cached.createdAt));
      }
      return;
    }
    if (pane.pendingKey === key) return;   /* 同一轮重复通知不重排定时器 */
    if (zuSuggestTurnRecordOf(key).done) return;   /* 本轮已终态（内容缓存可能被 LRU 淘汰）：不重发 */
    pane.pendingKey = key;
    pane.identity = identity;
    pane.lastKey = key;
    pane.recheckAt = 0;
    pane.attachSeen = zuSuggestAttachmentCount(pane);   /* 本轮起点基线：此后附件增加＝用户构建了草稿 */
    /* 宿主态阻塞（Goal/队列/主轮在途）与 scope 暂缺都留给 zuSuggestRun 重评：
     * 完成边沿那一帧可能仍残留上一拍的 activeWorks，判定为永久放弃会丢整轮建议。 */
    if (typeof setTimeout !== "function") { zuSuggestRun(pane, key, 1); return; }
    if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
    pane.timer = setTimeout(function () {
      pane.timer = 0;
      zuSuggestRun(pane, key, 1);
    }, ZU_SUGGEST_SETTLE_MS);
    if (pane.timer && typeof pane.timer.unref === "function") pane.timer.unref();
  }

  /* ---------- 资格门与请求 ---------- */
  function zuSuggestRun(pane, key, attempt) {
    if (!pane || stale() || !zuSuggestIsEnabled()) return;
    var inst = pane.inst;
    var sid = zuSuggestSidOf(inst);
    var scope = zuSuggestScopeOf(inst);
    var composer = zuSuggestComposerOf(inst);
    var ed = zuSuggestEditorOf(composer);
    if (!sid || sid === "draft" || sid.indexOf("sess_subagent_") === 0 || !scope || scope.remoteSessionId !== "") { zuSuggestSetDiag("scope_unknown"); return; }
    if (!ed) { zuSuggestSetDiag("editor_not_ready"); return; }
    if (zuSuggestComposingOf(pane)) { zuSuggestSetDiag("ime_composing"); return; }
    if (!zuSuggestIsEmpty(ed)) { zuSuggestSetDiag("draft_not_empty"); return; }
    if (zuSuggestHasNonTextDraft(pane)) { zuSuggestSetDiag("draft_not_empty"); return; }   /* 附件/引用在位：发出去也渲染不了，不白付费 */
    if (zuSuggestBlockingOpen(pane)) { zuSuggestSetDiag("interaction_blocked"); return; }
    if (typeof zuDocHidden === "function" && zuDocHidden()) { zuSuggestSetDiag("projection_not_ready"); return; }
    var identity = pane.identity;
    if (!identity || zuSuggestIdentityKey(identity) !== key) return;
    if (pane.pendingKey !== key) return;   /* 本轮已被作废（abort/新轮）：旧轮请求不得经 flush 复活 */
    if (zuSuggestCacheGet(key)) return;   /* 已有终态：不重复请求 */
    /* SUG21-P1-06：轮次级共享状态——attempt/deadline/终态跨 pane 共享，pane 不再各自持有预算 */
    var rec = zuSuggestTurnRecordOf(key);
    if (rec.done) return;
    /* SUG21-P1-03：非 live / 投影未就绪不得发起请求（未知状态不默认可用） */
    if (pane.prev && pane.prev.status && pane.prev.status !== "live") { zuSuggestSetDiag("projection_not_ready"); return; }
    if (pane.prev && pane.prev.projectionReady === false) { zuSuggestSetDiag("projection_not_ready"); return; }
    /* 宿主态阻塞（Goal 续跑 / 队列待消费 / 主轮在途）按最近一次快照重评：
     * 完成边沿那一帧可能仍残留上一拍的 activeWorks，解除后必须能补上，而不是本轮永久丢失。 */
    var hostBlocked = zuSuggestHostBlock(pane.lastSnap);
    if (hostBlocked) { zuSuggestSetDiag(hostBlocked); return; }
    /* 在途单例占用：先延后，绝不能先采集（采集 = 一次整窗深拷贝，延后 pane 每拍重采会放大） */
    if (zuSuggestInflight && !zuSuggestInflight.settled) { zuSuggestDefer(pane, key, attempt); return; }
    var model = zuSuggestReadModel(composer);
    if (!model) { zuSuggestSetDiag("provider_unavailable"); return; }
    var ctx = zuSuggestContextView();
    if (!ctx.revision) { zuSuggestSetDiag("configuration_changed"); return; }
    if (ctx.enabled !== true) { zuSuggestSetDiag("context_policy_disabled"); return; }   /* 策略未开：零 IPC */
    if (!zuSuggestAutoConsentNow()) { zuSuggestSetDiag("context_consent_required"); return; }   /* 用途未授权：零采集零 IPC */
    if (typeof zuEcCollect !== "function") { zuSuggestSetDiag("bridge_missing"); return; }
    var collected = null;
    try {
      collected = zuEcCollect(scope, sid, {
        requestedTurns: ctx.turns,          /* SUG21-P1-01：min(建议默认, 策略) */
        maxChars: ctx.maxChars,
        targetTurnKey: identity.productTurnId,
        keepTail: true
      });
    } catch (e) { collected = null; }
    var msgs = collected && Array.isArray(collected.messages) ? collected.messages : [];
    var keys = collected && Array.isArray(collected.turnKeys) ? collected.turnKeys : [];
    var proof = collected && collected.proof ? collected.proof : null;
    var identityOk = keys.length > 0 && String(keys[keys.length - 1]) === identity.productTurnId &&
      (!proof || !proof.logEpoch || !identity.logEpoch || proof.logEpoch === identity.logEpoch);
    if (msgs.length < 2 || msgs[msgs.length - 1].role !== "assistant" || !identityOk) {
      /* 采集已发生（一次有界读取）。长轮 header 可能还在窗口外、宿主异步补拉中：
       * 允许最多 2 次间隔重试，之后才放弃本轮——每次重试仍是一次有界读取。 */
      var reason = !identityOk ? "turn_identity_mismatch"
        : (collected && (collected.reason === "budget" || collected.state === "budget_exhausted")) ? "context_budget_exceeded"
        : "context_empty";
      rec.collectFails = (rec.collectFails || 0) + 1;
      if (rec.collectFails <= 2 && reason === "turn_identity_mismatch") {
        if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } }
        pane.retryTimer = setTimeout(function () { pane.retryTimer = 0; zuSuggestRun(pane, key, attempt); }, 2000);
        if (pane.retryTimer && typeof pane.retryTimer.unref === "function") pane.retryTimer.unref();
        zuSuggestSetDiag(reason);
        return;
      }
      pane.pendingKey = "";
      zuSuggestSetDiag(reason);
      return;
    }
    zuSuggestIssue(pane, key, rec, model, msgs, attempt);
  }

  /* 宿主重渲染（composer/输入框重建）会把幽灵层一起摘掉：结果仍在缓存里且本轮未开始新任务时，
   * 原地恢复显示——不重新调用模型，也不新建节点之外的东西。 */
  function zuSuggestRestore(pane) {
    if (!pane) return;
    var nowT = Date.now();
    if (pane.restoreAt && nowT - pane.restoreAt < 500) return;
    pane.restoreAt = nowT;
    /* 手势尚未首次核验前不恢复：组合提交延帧 / 粘贴落字期间把幽灵文本放出来会压在正文上（UX 2.2 D07） */
    if (pane.gesture && !pane.gesture.checked) return;
    if (pane.active) {
      var ov = pane.active.ov;
      if (!(ov && typeof ov.isConnected === "boolean" && !ov.isConnected)) return;   /* 浮层仍在位：无需恢复 */
      zuSuggestRemoveOverlay(pane);                                                  /* 被宿主重渲染摘掉：清状态后恢复 */
    }
    if (pane.prev && (pane.prev.phase === "running" || pane.prev.phase === "prewarming")) return;
    var sid = zuSuggestSidOf(pane.inst);
    /* 身份必须仍属于当前会话与日志代际：换会话/换代后绝不把旧会话的建议渲染进新输入框。
     * pane.identity 被清空（会话切走再切回）时按快照重建——只读缓存，绝不补发模型请求。 */
    var identity = pane.identity;
    if (!identity || identity.sessionId !== sid) identity = zuSuggestIdentityFromSnap(pane);
    if (!identity || identity.sessionId !== sid) return;
    if (pane.prev && pane.prev.logEpoch && identity.logEpoch && identity.logEpoch !== pane.prev.logEpoch) return;
    /* 目标轮必须仍是窗口最新一轮：它若已被更新/中断的轮次取代，旧建议不得恢复显示 */
    if (pane.lastSnap && zuSuggestTargetTurnKey(pane.lastSnap) !== identity.productTurnId) return;
    var key = zuSuggestIdentityKey(identity);
    if (zuSuggestTurnSettled(key)) return;   /* 已忽略 / 已采纳 / 已失效：任何恢复路径都不得复活 */
    var cached = zuSuggestCacheGet(key);
    if (!cached || cached.state !== "ready" || !cached.suggestion || cached.dismissed || cached.accepted) return;
    zuSuggestTryRender(pane, key, cached.suggestion, ZU_SUGGEST_TTL_MS - (Date.now() - cached.createdAt));
  }

  /* 阻塞解除后的重评：便宜门（会话/输入框/草稿/IME/宿主交互/可见性/模型锚点/授权视图）全过才会
   * 采集一次上下文，因此心跳与输入事件都可以安全调用；已有终态、在途或定时器时直接返回。 */
  function zuSuggestRecheck(pane) {
    if (!pane || stale() || !zuSuggestIsEnabled()) return;
    var key = pane.pendingKey;
    if (!key || pane.timer || pane.retryTimer) return;
    if (zuSuggestTurnRecordOf(key).done) return;
    if (zuSuggestInflight && zuSuggestInflight.pane === pane) return;
    if (pane.recheckTimer) return;
    /* 已被延后（窗口级单例在途）的 pane 不得每拍重跑门链与采集——那是每拍一次整窗深拷贝 */
    for (var i = 0; i < zuSuggestDeferred.length; i++) if (zuSuggestDeferred[i].pane === pane) return;
    /* 节流排在触碰缓存之前：pendingKey 挂起期间不该每拍刷新 LRU 次序 */
    var now = Date.now();
    if (pane.recheckAt && now - pane.recheckAt < 400) return;
    pane.recheckAt = now;
    var rec = zuSuggestTurnRecordOf(key);
    if (rec.done) return;
    if (zuSuggestCacheGet(key)) return;
    /* 重活（整窗深拷贝 + 入队）不得压在宿主 store 通知分发里：挪到下一个宏任务 */
    if (typeof setTimeout === "function") {
      pane.recheckTimer = setTimeout(function () { pane.recheckTimer = 0; zuSuggestRun(pane, key, rec.attempt || 1); }, 0);
      if (pane.recheckTimer && typeof pane.recheckTimer.unref === "function") pane.recheckTimer.unref();
    } else zuSuggestRun(pane, key, zuSuggestTurnRecordOf(key).attempt || 1);
  }

  function zuSuggestDefer(pane, key, attempt) {
    for (var i = 0; i < zuSuggestDeferred.length; i++) {
      if (zuSuggestDeferred[i].pane === pane) { zuSuggestDeferred[i].key = key; zuSuggestDeferred[i].attempt = attempt; return; }
    }
    zuSuggestDeferred.push({ pane: pane, key: key, attempt: attempt });
  }

  function zuSuggestFlushDeferred() {
    if (!zuSuggestDeferred.length) return;
    var list = zuSuggestDeferred.slice();
    zuSuggestDeferred = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item.pane || !zuSuggestPanes || zuSuggestPanes.get(item.pane.id) !== item.pane) continue;
      zuSuggestRun(item.pane, item.key, item.attempt);
    }
  }

  function zuSuggestIssue(pane, key, rec, model, msgs, attempt) {
    if (typeof pluginRequest !== "function") { zuSuggestSetDiag("ipc_rejected"); return; }
    /* SUG21-P1-06：整轮总 deadline 与 attempt 挂在轮次记录上（跨 pane 共享，重试腿共用截止时刻）；
     * attempt 在实际发起前登记（单调递增），异常路径不得把已发起的请求恢复成未尝试。 */
    var now = Date.now();
    if (!rec.deadlineAt) rec.deadlineAt = now + ZU_SUGGEST_DEADLINE_MS;
    var budget = rec.deadlineAt - now;
    if (budget < 1000) { zuSuggestSetDiag("ipc_timeout"); pane.pendingKey = ""; rec.done = true; return; }
    rec.attempt = attempt;
    var entry = {
      pane: pane, key: key, rec: rec, identity: pane.identity, gen: ++zuSuggestReqSeq, transportId: "",
      settled: false, deadline: 0, startedAt: now, attempt: attempt
    };
    zuSuggestInflight = entry;
    var payload = {
      requestId: "sg_" + entry.gen + "_" + Date.now().toString(36),
      providerId: model.providerId,
      modelId: model.modelId,
      turns: msgs.map(function (m) { return { role: m.role, content: m.content }; }),
      lang: (typeof state === "object" && state && state.lang === "en") ? "en" : "zh-CN",
      contextRevision: zuSuggestContextRevision()
    };
    var transportId = "";
    try {
      transportId = pluginRequest("prompt-suggest", payload, function (res) { zuSuggestFinish(entry, res || { ok: false, kind: "network" }, true); }) || "";
    } catch (e) { transportId = ""; }
    if (entry.settled) return;   /* 同步回执已结算 */
    if (!transportId) { zuSuggestFinish(entry, { ok: false, kind: "ipc_rejected" }); return; }
    entry.transportId = transportId;
    if (typeof setTimeout === "function") {
      entry.deadline = setTimeout(function () { zuSuggestFinish(entry, { ok: false, kind: "ipc_timeout" }); }, budget);
      if (entry.deadline && typeof entry.deadline.unref === "function") entry.deadline.unref();
    }
  }

  function zuSuggestTransient(kind) {
    return kind === "network" || kind === "timeout" || kind === "server";
  }

  function zuSuggestReasonOf(kind) {
    switch (kind) {
      case "context_consent": case "context_consent_required": return "context_consent_required";
      case "context_policy_disabled": return "context_policy_disabled";
      case "context_unauthorized": return "context_unauthorized";
      case "context_changed": return "configuration_changed";
      case "context_unsupported": return "host_unsupported";
      case "context_invalid": return "configuration_changed";   // 授权链意外异常：按可重试的配置态提示，不冒充轮身份问题
      case "provider": case "auth": case "plan_auth": case "team_auth": return "provider_unavailable";
      case "unsupported": return "provider_unsupported";
      case "risk_target": return "provider_unsupported";
      case "unavailable": return "bridge_missing";
      case "disabled": return "suggest_disabled";
      case "balance": return "model_balance_insufficient";
      case "timeout": return "model_timeout";
      case "ipc_timeout": return "ipc_timeout";
      case "ipc_rejected": return "ipc_rejected";
      case "invalid_input": case "invalid_model": return "provider_unavailable";
      case "parse": case "empty": case "invalid_response": return "model_invalid_response";
      case "rate_limited": case "rate": return "model_rate_limited";
      case "cancelled": return "request_cancelled";
      case "downgraded": return "model_downgraded";
      default: return "network_error";
    }
  }

  function zuSuggestFinish(entry, res, fromReceipt) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    if (entry.deadline) { try { clearTimeout(entry.deadline); } catch (e) { } entry.deadline = 0; }
    if (entry.transportId && typeof forgetPluginRequest === "function") {
      try { forgetPluginRequest(entry.transportId); } catch (e) { }
    }
    /* 非回执结算（超时/入队失败）必须中止主进程侧仍在跑的网络请求 */
    if (!fromReceipt && entry.transportId && typeof pluginRequest === "function") {
      try { pluginRequest("prompt-suggest-cancel", { requestId: entry.transportId }); } catch (e) { }
    }
    if (zuSuggestInflight === entry) zuSuggestInflight = null;
    var elapsed = Date.now() - entry.startedAt;
    var pane = entry.pane;
    /* 迟到回执：本轮已被忽略 / 采纳 / 失效 → 直接丢弃，不写缓存、不渲染（UX 2.2 B09） */
    if (zuSuggestTurnSettled(entry.key)) {
      zuSuggestSetDiag("request_cancelled", elapsed);
      zuSuggestFlushDeferred();
      return;
    }
    if (!res || res.ok !== true) {
      var kind = (res && typeof res.kind === "string" && res.kind) || "network";
      var rec2 = pane ? zuSuggestTurnRecordOf(entry.key) : null;
      var canRetry = zuSuggestTransient(kind) && entry.attempt < ZU_SUGGEST_MAX_ATTEMPTS && !stale() && zuSuggestIsEnabled() &&
        pane && pane.pendingKey === entry.key && rec2 && !rec2.done &&
        (!rec2.deadlineAt || Date.now() + ZU_SUGGEST_RETRY_MS < rec2.deadlineAt);
      if (canRetry) {
        if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } }
        pane.retryTimer = setTimeout(function () {
          pane.retryTimer = 0;
          zuSuggestRun(pane, entry.key, entry.attempt + 1);
        }, ZU_SUGGEST_RETRY_MS);
        if (pane.retryTimer && typeof pane.retryTimer.unref === "function") pane.retryTimer.unref();
        zuSuggestFlushDeferred();   /* 在途已释放：其它延后 pane 可以继续 */
        return;
      }
      var code = zuSuggestReasonOf(kind);
      zuSuggestCachePut(entry.key, { state: "failed", suggestion: "", createdAt: Date.now(), dismissed: false, accepted: false, reason: code, identity: entry.identity });
      zuSuggestMarkTurn(entry.key, "failed");
      if (pane) pane.doneKey = entry.key;
      zuSuggestSetDiag(code, elapsed);
      zuSuggestFlushDeferred();
      return;
    }
    var suggestion = res.kind === "no_suggestion" ? "" : (typeof res.suggestion === "string" ? res.suggestion.trim() : "");
    if (!suggestion) {
      zuSuggestCachePut(entry.key, { state: "no_suggestion", suggestion: "", createdAt: Date.now(), dismissed: false, accepted: false, reason: "no_suggestion", identity: entry.identity });
      zuSuggestMarkTurn(entry.key, "no_suggestion");
      if (pane) pane.doneKey = entry.key;
      zuSuggestSetDiag("no_suggestion", elapsed);
      zuSuggestFlushDeferred();
      return;
    }
    zuSuggestCachePut(entry.key, { state: "ready", suggestion: suggestion, createdAt: Date.now(), dismissed: false, accepted: false, reason: "suggestion_generated", identity: entry.identity, contextRevision: zuSuggestContextRevision() });
    zuSuggestMarkTurn(entry.key, "ready");   /* M1：ready 也是终态——LRU 淘汰内容后同键不得重发付费请求 */
    if (pane) pane.doneKey = entry.key;
    var stillMine = !!pane && !!pane.identity && zuSuggestIdentityKey(pane.identity) === entry.key &&
      pane.identity.sessionId === zuSuggestSidOf(pane.inst);
    var rendered = stillMine && !stale() && zuSuggestIsEnabled() &&
      zuSuggestTryRender(pane, entry.key, suggestion, ZU_SUGGEST_TTL_MS);
    /* SUG21 诊断：generated（模型已产出）与 rendered（确实挂上输入框）分开报，不虚报 */
    if (rendered) zuSuggestSetDiag("suggestion_rendered", elapsed);
    else zuSuggestSetDiag("suggestion_blocked", elapsed);
    zuSuggestFlushDeferred();
  }

  /* ---------- 独立订阅（速度统计关闭时） ---------- */
  function zuSuggestEnsureBinding(pane) {
    if (!pane || !pane.inst) return;
    var inst = pane.inst;
    var sid = zuSuggestSidOf(inst);
    /* 只有速度统计关闭（或 turn-stats 缺席）时才自绑：08 分片在 rateLine 开启时负责喂 observe。
     * 08 绑不上的 pane（side chat scope 校验失败、registry 精确匹配不到）本模块同样绑不上，
     * 且它们的 scope 也过不了本模块的资格门——自绑只会多一条订阅与定时器，不产生建议。 */
    var shared = typeof state === "object" && state && state.rateLine === true &&
      typeof TURN_STATS !== "undefined" && !!TURN_STATS;
    if (shared) { zuSuggestUnbindStore(pane); return; }
    if (!sid || sid === "draft" || typeof zuTryBindStore !== "function") return;
    /* 绑定失败按 2s 节流：diag 全表枚举跟着 10Hz 心跳空转是已知浪费（08 同款节流） */
    if (pane.bindRetryAt && Date.now() - pane.bindRetryAt < 2000) return;
    if (pane.store) {
      if (pane.storeSid !== sid) { zuSuggestUnbindStore(pane); }   /* pane 内切会话：旧订阅只会推旧会话快照 */
      else if (Date.now() - (pane.storeCheckAt || 0) > 5000) {
        /* 桥包装器在 registry entry 失效时会自停（getState 恒 null、订阅永不再触发）：
         * 每 5s 探活一次（一次整窗深拷贝），死了就重绑。 */
        pane.storeCheckAt = Date.now();
        var probe = null;
        try { probe = pane.store.getState(); } catch (e) { probe = null; }
        if (probe !== null) return;
        zuSuggestUnbindStore(pane);
      } else return;
    }
    var scope = zuSuggestScopeOf(inst);
    var store = null;
    try {
      /* 优先带本 pane 已验证的 scope（同 sid 跨 workspace 时不绑到别人的 store），失败再退回无 scope */
      /* 只有「本地且 identity 为空」的 pane 才带 want：zuTryBindStore 的预筛按 workspacePath 拼键，
       * identity 非空时与注册表键（identity||workspacePath）口径不一致，会恒绑不上（08 的 side-chat
       * 路径同样要求 identity === "" 才传 want）。其余情况退回无 scope：可能绑到同 sid 别的 workspace，
       * 但采集侧 zuEcCollect 按精确键复验归属（owner_ambiguous），不会外发错数据。 */
      if (scope && scope.remoteSessionId === "" && !scope.identity) {
        store = zuTryBindStore(sid, { identity: scope.identity, workspacePath: scope.workspacePath, remoteSessionId: scope.remoteSessionId });
      } else store = zuTryBindStore(sid);
    } catch (e) { store = null; }
    if (!store || typeof store.subscribe !== "function" || typeof store.getState !== "function") { pane.bindRetryAt = Date.now(); return; }
    var off = null;
    try {
      off = store.subscribe(function () {
        var st = null;
        try { st = store.getState(); } catch (e) { st = null; }
        if (st) zuSuggestObserve(inst, st, false);
      });
    } catch (e) { off = null; }
    if (typeof off !== "function") { try { if (typeof store.off === "function") store.off(); } catch (e) { } pane.bindRetryAt = Date.now(); return; }
    pane.store = store;
    pane.off = off;
    pane.storeSid = sid;
    pane.storeCheckAt = Date.now();
    var st0 = null;
    try { st0 = store.getState(); } catch (e) { st0 = null; }
    if (st0) zuSuggestObserve(inst, st0, false);   /* 只建立基线，不触发 */
  }

  /* 实例销毁时必须显式摘除：dispose 后再没有心跳来清理，残留的自绑订阅会每条宿主通知
   * 做一次整窗深拷贝，浮层与定时器也会悬着。 */
  function zuSuggestDetachPane(inst) {
    if (!zuSuggestPanes || !inst) return;
    var id = "";
    try { id = inst.getPaneId ? String(inst.getPaneId() || "") : ""; } catch (e) { id = ""; }
    if (!id) id = "sid:" + zuSuggestSidOf(inst);
    var pane = zuSuggestPanes.get(id);
    if (!pane) return;
    if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
    if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
    if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
    if (pane.gestureTimer) { try { clearTimeout(pane.gestureTimer); } catch (e) { } pane.gestureTimer = 0; }
    pane.gesture = null;
    pane.compBaseline = null;
    if (zuSuggestInflight && zuSuggestInflight.pane === pane) zuSuggestCancelInflight("request_cancelled");
    zuSuggestUnbindStore(pane);
    zuSuggestRemoveOverlay(pane);
    zuSuggestPanes.delete(id);
    zuSuggestFlushDeferred();
  }

  /* 心跳路径的轻量入口：维护绑定、恢复被重渲染摘掉的浮层、按节流重评；不参与触发判定 */
  function zuSuggestTick(inst) {
    if (stale() || !zuSuggestIsEnabled() || !inst) return;
    var pane = zuSuggestPaneOf(inst);
    if (!pane) return;
    var composer = zuSuggestComposerOf(inst);
    var busy = !!pane.active || !!pane.timer || !!pane.retryTimer || !!pane.recheckTimer ||
      !!pane.gesture || (zuSuggestInflight && zuSuggestInflight.pane === pane);
    if (!composer && !busy) {
      zuSuggestUnbindStore(pane);
      zuSuggestPanes.delete(pane.id);
      return;
    }
    zuSuggestEnsureBinding(pane);
    /* 宿主程序化写草稿（历史回填、@ 插入、编辑重发预填）不发 input 事件：
     * 每 500ms 复核一次浮层是否仍压在非空草稿上，避免幽灵文本盖住正文。 */
    var now = Date.now();
    /* 手势裁决（键入 / 粘贴 / 拖入 / 组合提交）：草稿确实变了才算用户输入 → 本轮 DISMISS。
     * 首次核验只由 150ms 定时器做：更早的心跳既不裁决也不恢复（zuSuggestRestore 的手势门），
     * 「组合刚结束、正文延帧未落地」时浮层不会闪一下；窗口内 composer 短暂缺席时手势不丢（见 busy）。 */
    if (pane.gesture && now - pane.gesture.at >= ZU_SUGGEST_GESTURE_CHECK_MS) zuSuggestResolveGesture(pane);
    if (!pane.verifyAt || now - pane.verifyAt > 500) {
      pane.verifyAt = now;
      if (pane.active) {
        if (zuSuggestComposingOf(pane)) zuSuggestHide(pane, "ime_composing");
        else if (zuSuggestDraftDirty(pane)) zuSuggestHide(pane, "draft_not_empty");
        else if (!zuSuggestPaneRootMatches(pane, pane.active.sid)) zuSuggestHide(pane, "session_changed");   /* pane 根的 data-session-id 才是 DOM 真值 */
        else if (zuSuggestBlockingOpen(pane)) zuSuggestHide(pane, "interaction_blocked");   /* 宿主菜单/模态暂时占用：HIDE，解除后由 restore 恢复 */
      }
    }
    /* 附件 / 引用数量增加＝用户真实构建了草稿 → 本轮 DISMISS（只打开选择器、取消选择不算）。
     * 读的是 composer 根内的有界查询，与浮层复核同频（500ms），不新增高频轮询。 */
    if (!pane.attachAt || now - pane.attachAt > 500) {
      pane.attachAt = now;
      var att = zuSuggestAttachmentCount(pane);
      if (att >= 0) {
        if (typeof pane.attachSeen !== "number" || pane.attachSeen < 0 || att < pane.attachSeen) pane.attachSeen = att;
        else if (att > pane.attachSeen) {
          pane.attachSeen = att;
          zuSuggestDismissPaneKeys(pane, "suggestion_dismissed");
        }
      }
    }
    zuSuggestRestore(pane);
    zuSuggestRecheck(pane);
  }

  /* ---------- 事件 ---------- */
  function zuSuggestPaneForTarget(target) {
    if (!zuSuggestPanes || !target) return null;
    var found = null;
    zuSuggestPanes.forEach(function (pane) {
      if (found || !pane.active) return;
      var ed = pane.active.ed;
      if (ed && (target === ed || (ed.contains && ed.contains(target)))) found = pane;
    });
    return found;
  }

  /* 右方向键采纳的安全条件（UX 2.2 第八节）：草稿为空（没有可移动的原生导航对象）、
   * 无文本选区（选区调整必须让位宿主）、光标确实在本输入框内、无附件。证明不了就退回原生行为。 */
  function zuSuggestArrowSafe(pane) {
    var act = pane && pane.active;
    if (!act || !act.ed) return false;
    if (!zuSuggestIsStrictlyEmpty(act.ed)) return false;   /* 空白草稿里也有可移动的原生导航对象 */
    if (zuSuggestHasNonTextDraft(pane)) return false;
    try {
      var sel = (typeof window === "object" && window && typeof window.getSelection === "function") ? window.getSelection() : null;
      if (sel) {
        if (sel.isCollapsed === false) return false;   /* 有选区：方向键是选区调整 */
        var node = sel.anchorNode;
        if (node && !(node === act.ed || (act.ed.contains && act.ed.contains(node)))) return false;
      }
    } catch (e) { return false; }
    return true;
  }

  function zuSuggestBindEvents() {
    if (zuSuggestListeners.length || typeof document === "undefined") return;
    var add = function (target, type, fn, cap) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, fn, !!cap);
      zuSuggestListeners.push([target, type, fn, !!cap]);
    };
    /* 真实草稿变化后的统一裁决在模块级 zuSuggestSettleDraft：草稿非空或出现附件 → 本轮 DISMISS；
     * 仍为空 → 交给重评。程序化写草稿不发 beforeinput / paste / drop，不会被误判成用户主动输入。 */
    var onKeyDown = function (ev) {
      if (stale() || !zuSuggestIsEnabled()) return;
      var pane = zuSuggestPaneForTarget(ev && ev.target);
      if (!pane) return;
      var plain = !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey;
      /* 组合中：Tab / Esc / 方向键全部让位输入法候选（UX 2.2 第十节） */
      if (ev.isComposing === true || zuSuggestComposingOf(pane)) return;
      if (zuSuggestBlockingOpen(pane)) { zuSuggestHide(pane, "interaction_blocked"); return; }
      if (ev.key === "Enter" && plain) {
        /* 发送键：宿主发送后没有 input 事件可触发清理，此刻就让位（不拦不吞，也不自动采纳） */
        zuSuggestHide(pane, "");
        return;
      }
      if ((ev.key === "Tab" || (ZU_SUGGEST_ARROW_ACCEPT && ev.key === "ArrowRight")) && plain) {
        if (ev.defaultPrevented) return;   /* 宿主已处理：让位 */
        /* 焦点必须就在输入框本身：落在输入框里的可聚焦节点（引用卡等装饰节点）上时，
         * 此刻的 Tab / 方向键是焦点导航与控件操作，既不采纳也不吞键。 */
        if (!pane.active || ev.target !== pane.active.ed) return;
        if (ev.key === "ArrowRight" && !zuSuggestArrowSafe(pane)) return;
        /* 先写入、成功才吞键：写不进去（桥缺席 / 草稿非空 / 抛错）时宿主原生行为保持不变 */
        if (!zuSuggestAccept(pane)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        return;
      }
      if (ev.key === "Escape") {
        /* 只撤自己的浮层，**绝不吞键**：宿主把 Escape 当「停止运行 / 取消审批 / 关菜单 / 取消组合」，
         * 我们一旦 preventDefault 就会让宿主的「停止生成」失效（宿主 onKeyDown 带 defaultPrevented 守卫）。
         * 不吞键 = 宿主原生语义一律不受影响（UX 2.2 第九节）；本轮建议照常进入已忽略态。 */
        if (ev.defaultPrevented) return;
        if (!pane.prev || pane.prev.phase !== "completedSuccess") return;
        if (zuSuggestBlockingOpen(pane)) return;
        var key = pane.active ? pane.active.key : "";
        if (!key) return;
        zuSuggestDismissTurn(key, "suggestion_dismissed");
        return;
      }
      /* 撤销 / 重做由宿主 Lexical 命令处理（不发 beforeinput）：记手势，草稿真变了才忽略 */
      if ((ev.key === "z" || ev.key === "y") && (ev.ctrlKey || ev.metaKey) && !ev.altKey) {
        zuSuggestHide(pane, "");
        zuSuggestMarkGesture(pane, "history");
      }
    };
    /* beforeinput：用户即将改草稿——立刻 HIDE（绝不 preventDefault），并记手势基线；
     * 是否永久忽略由「手势前后草稿是否真的变了」裁决（12-11 真机：本宿主键入只发 beforeinput）。 */
    var onBeforeInput = function (ev) {
      if (stale() || !zuSuggestIsEnabled()) return;
      var pane = zuSuggestPaneForEditor(ev && ev.target);
      if (!pane) return;
      var it = (ev && typeof ev.inputType === "string") ? ev.inputType : "";
      if ((ev && ev.isComposing === true) || zuSuggestComposingOf(pane) || /Composition/.test(it)) {
        zuSuggestHide(pane, "");   /* 组合相关：只隐藏，裁决交给 compositionend 的手势 */
        return;
      }
      /* 空草稿上的删除不改变任何内容：既不隐藏也不记手势（避免幽灵文本闪一下） */
      if (/^delete/.test(it) && zuSuggestIsStrictlyEmpty(zuSuggestEditorOfPane(pane))) return;
      zuSuggestHide(pane, "");
      zuSuggestMarkGesture(pane, it || "beforeinput");
    };
    var onInput = function (ev) {
      if (stale() || !zuSuggestIsEnabled() || !zuSuggestPanes) return;
      var pane = zuSuggestPaneForEditor(ev && ev.target);
      if (!pane) return;   /* 别的分栏 / 设置页 / composer 内其它输入框的输入不该影响本 pane */
      if (zuSuggestComposingOf(pane)) { zuSuggestHide(pane, "ime_composing"); return; }   /* 组合中只隐藏 */
      /* 会发 input 的宿主：直接按真实草稿裁决（手势基线到此为止） */
      pane.gesture = null;
      if (zuSuggestSettleDraft(pane, "suggestion_dismissed")) return;
      zuSuggestRecheck(pane);   /* 草稿仍为空：重评本轮资格（已有终态 / 在途时直接返回，不重复请求） */
    };
    /* 粘贴 / 拖入 / 剪切：12-11 真机实证宿主 Lexical 拦截后只发 paste（不发 beforeinput 也不发 input），
     * 所以这里必须自己记手势基线；被宿主取消或未落字的手势不会导致忽略。 */
    var onPasteOrDrop = function (ev) {
      if (stale() || !zuSuggestIsEnabled()) return;
      var pane = zuSuggestPaneForNode(ev && ev.target);
      if (!pane) return;
      zuSuggestHide(pane, "");
      zuSuggestMarkGesture(pane, (ev && ev.type) || "paste");
    };
    var onCompStart = function (ev) {
      var target = (ev && ev.target) || null;
      var owner = zuSuggestPaneForEditor(target);
      /* 先裁决这个 pane 上还没做过首次核验的手势（150ms 内）：用户刚键入（宿主不发 input）就接着开组合时，
       * 那次键入不能被下面的组合基线吞掉——否则取消组合后正文与基线相同，真实输入就漏判成未忽略。
       * 已核验过且无变化的手势不在此列：它之后的草稿变化多半是宿主程序化写入，不能算到那次输入头上。 */
      if (owner && owner.gesture && !owner.gesture.checked) {
        zuSuggestComposing = false;   /* 裁决不看组合态：此刻要判的是组合开始之前那次输入 */
        zuSuggestResolveGesture(owner);
      }
      zuSuggestComposing = true;
      zuSuggestComposingTarget = target;
      if (owner) {
        /* 组合开始前的草稿＝裁决基线（提交后正文与它不同；取消后与它相同）。
         * 预裁决若被宿主桥自报的组合态拦下（组合顶替组合、没有上一个 compositionend），
         * 手势仍未核验：沿用它的基线，让那次输入在这次组合结束时仍能被判出来。 */
        var pending = owner.gesture && !owner.gesture.checked ? owner.gesture : null;
        owner.compBaseline = pending && typeof pending.draft === "string" ? pending.draft
          : zuSuggestDraftTextOf(zuSuggestEditorOfPane(owner));
        owner.gesture = null;   /* 组合期间的 beforeinput 不得另立基线 */
        /* 此刻宿主桥可能还没进入组合态（我们的捕获监听早于 Lexical 自己的处理器），
         * 所以这里按事件本身隐藏，不看 zuSuggestComposingOf。 */
        zuSuggestHide(owner, "ime_composing");
      }
    };
    var onCompUpdate = function (ev) {
      /* 组合仍在进行：只跟随目标节点（输入法可能换目标），不设任何超时——组合多久都不算结束 */
      if (!zuSuggestComposing) return;
      if (ev && ev.target) zuSuggestComposingTarget = ev.target;
    };
    var onCompEnd = function (ev) {
      var target = (ev && ev.target) || zuSuggestComposingTarget;
      zuSuggestComposing = false;
      zuSuggestComposingTarget = null;
      var pane = zuSuggestPaneForEditor(target);
      if (!pane) return;
      var base = typeof pane.compBaseline === "string" ? pane.compBaseline : null;
      pane.compBaseline = null;
      /* 正文已随 compositionend 落地（Chromium 分支）：与组合开始前的草稿不同即为本轮提交，立即忽略；
       * 取消组合时草稿与基线一致，不忽略。 */
      if (base !== null && zuSuggestDraftTextOf(zuSuggestEditorOfPane(pane)) !== base) {
        pane.gesture = null;
        zuSuggestDismissPaneKeys(pane, "suggestion_dismissed");
        return;
      }
      /* 宿主在 compositionend 之后还会延一帧才发布正文（WebKit 分支，且不发 input）：
       * 记手势（基线＝组合开始前），由 150ms 定时器与 tick 裁决；裁决落定前 restore 不恢复（不闪烁）。 */
      if (!zuSuggestMarkGesture(pane, "composition", base === null ? undefined : base)) return;
    };
    add(document, "keydown", onKeyDown, true);
    add(document, "beforeinput", onBeforeInput, true);
    add(document, "input", onInput, true);
    add(document, "paste", onPasteOrDrop, true);
    add(document, "drop", onPasteOrDrop, true);
    add(document, "cut", onPasteOrDrop, true);
    add(document, "compositionstart", onCompStart, true);
    add(document, "compositionupdate", onCompUpdate, true);
    add(document, "compositionend", onCompEnd, true);
  }

  function zuSuggestUnbindEvents() {
    for (var i = 0; i < zuSuggestListeners.length; i++) {
      var rec = zuSuggestListeners[i];
      try { rec[0].removeEventListener(rec[1], rec[2], rec[3]); } catch (e) { }
    }
    zuSuggestListeners = [];
  }

  /* ---------- 启停 ---------- */
  function zuSuggestBoot() {
    if (!zuSuggestIsEnabled() || typeof document === "undefined") return;
    try { zuSuggestEnsureStyle(); } catch (e) { }
    zuSuggestBindEvents();
    /* 只读诊断钩子（宿主验收与排查用）：只暴露快照读取，不写任何状态 */
    try { if (typeof window === "object" && window) window.__zuSuggestDiagnostics = zuSuggestDiagnostics; } catch (e) { }
  }

  /* 资源释放不得被功能门拦截：关闭态也要取消在途、清缓存、撤浮层 */
  function zuSuggestDispose() {
    zuSuggestCancelInflight("request_cancelled");
    zuSuggestDeferred = [];
    if (zuSuggestPanes) {
      zuSuggestPanes.forEach(function (pane) {
        if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
        if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
        if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
        if (pane.gestureTimer) { try { clearTimeout(pane.gestureTimer); } catch (e) { } pane.gestureTimer = 0; }
        pane.gesture = null;
        pane.compBaseline = null;
        zuSuggestUnbindStore(pane);
        zuSuggestRemoveOverlay(pane);
      });
      zuSuggestPanes.clear();
    }
    if (zuSuggestCache) zuSuggestCache.clear();
    if (zuSuggestTurnRecords) zuSuggestTurnRecords.clear();   /* 关闭功能＝全部相关资源清零（UX 2.2 第六节） */
    zuSuggestConfigSig = "";   /* 关闭后再开：下次配置到达按「首次建立基线」处理，不误判成换代 */
    zuSuggestUnbindEvents();
    zuSuggestRemoveStyle();
    zuSuggestComposing = false;
    zuSuggestComposingTarget = null;
    try { if (typeof window === "object" && window && window.__zuSuggestDiagnostics) delete window.__zuSuggestDiagnostics; } catch (e) { }
    zuSuggestSetDiag("suggest_disabled");
  }

  function zuSuggestSyncEnabled() {
    if (zuSuggestIsEnabled()) zuSuggestBoot();
    else zuSuggestDispose();
  }

  /* SUG21-P1-02：配置/授权变化（上下文策略 revision、用途授权）→ 作废在途请求、
   * 清建议缓存与轮次终态、撤全部浮层；迟到回执因 entry 已取消/记录已清而不落。
   * 同窗口多 pane 共享本模块状态，天然一起失效；不做逐 pane 轮询。
   * 由 01 分片在插件状态到达时调用（模块内比对签名，未变化即零开销）。 */
  var zuSuggestConfigSig = "";
  function zuSuggestOnConfigChanged() {
    var ctx = zuSuggestContextView();
    var sig = ctx.revision + "|" + (ctx.enabled ? "1" : "0") + "|" + (zuSuggestAutoConsentNow() ? "1" : "0");
    if (sig === zuSuggestConfigSig) return;
    var first = zuSuggestConfigSig === "";
    zuSuggestConfigSig = sig;
    if (first) return;   /* 首次只是建立基线，不存在需要作废的旧状态 */
    zuSuggestCancelInflight("configuration_changed");
    zuSuggestDeferred = [];
    if (zuSuggestCache) zuSuggestCache.clear();
    if (zuSuggestTurnRecords) {
      /* 只清未决状态：用户已决定的终态（已忽略 / 采纳中 / 已采纳 / 采纳失败 / 已失效）不得被配置换代
       * 复活——否则同一条已忽略的建议会在换代后重新付费请求并重新显示。未决状态（ready / failed /
       * no_suggestion / parked / 空）随缓存一起作废，换代后允许按新上下文重新请求。 */
      var keep = { dismissed: 1, accepting: 1, accepted: 1, accept_failed: 1, invalidated: 1 };
      var dropKeys = [];
      zuSuggestTurnRecords.forEach(function (rec, k) { if (!rec || !keep[rec.state]) dropKeys.push(k); });
      for (var di = 0; di < dropKeys.length; di++) zuSuggestTurnRecords.delete(dropKeys[di]);
    }
    if (zuSuggestPanes) zuSuggestPanes.forEach(function (pane) {
      pane.pendingKey = "";
      pane.identity = null;
      pane.lastKey = "";
      pane.gesture = null;
      pane.compBaseline = null;
      pane.prev = null;   /* 配置代际切换：旧基线不参与后续完成边沿判定 */
      if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
      if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
      if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
      if (pane.gestureTimer) { try { clearTimeout(pane.gestureTimer); } catch (e) { } pane.gestureTimer = 0; }
      zuSuggestRemoveOverlay(pane);
    });
    zuSuggestSetDiag("configuration_changed");
  }

  /* ---------- 设置页：本地链路自检与真实供应商测试 ---------- */
  function zuSuggestSelfCheck(inst) {
    var out = { ok: false, code: "host_unsupported", detail: "" };
    try {
      if (!zuSuggestIsEnabled()) { out.code = "suggest_disabled"; return Object.freeze(out); }
      var scope = zuSuggestScopeOf(inst);
      var composer = zuSuggestComposerOf(inst);
      var ed = zuSuggestEditorOf(composer);
      if (!scope) { out.code = "scope_unknown"; return Object.freeze(out); }
      if (!ed) { out.code = "editor_not_ready"; return Object.freeze(out); }
      if (typeof zuEcBridgePresent === "function" && !zuEcBridgePresent()) { out.code = "bridge_missing"; return Object.freeze(out); }
      if (!zuSuggestReadModel(composer)) { out.code = "provider_unavailable"; return Object.freeze(out); }
      var ctxView = zuSuggestContextView();
      if (!ctxView.revision) { out.code = "configuration_changed"; return Object.freeze(out); }
      if (ctxView.enabled !== true) { out.code = "context_policy_disabled"; return Object.freeze(out); }
      out.ok = true;
      out.code = "ready";
      return Object.freeze(out);
    } catch (e) {
      out.code = "bridge_missing";
      return Object.freeze(out);
    }
  }

  /* 真实供应商测试：固定非敏感合成对话；仍受主进程授权链约束（未授权零网络）。
   * 与自动建议同款纪律：单次结算、总 deadline、超时取消主进程在途请求并释放回调表槽位。 */
  function zuSuggestTestRequest(inst, done) {
    var settled = false, deadline = 0, transportId = "";
    var finish = function (res) {
      if (settled) return;
      settled = true;
      if (deadline) { try { clearTimeout(deadline); } catch (e) { } deadline = 0; }
      if (transportId && typeof forgetPluginRequest === "function") { try { forgetPluginRequest(transportId); } catch (e) { } }
      if (typeof done === "function") { try { done(res); } catch (e) { } }
    };
    if (typeof pluginRequest !== "function") { finish({ ok: false, kind: "ipc_rejected" }); return ""; }
    var composer = zuSuggestComposerOf(inst);
    var model = zuSuggestReadModel(composer);
    if (!model) { finish({ ok: false, kind: "provider" }); return ""; }
    var ctxView = zuSuggestContextView();
    if (!ctxView.revision) { finish({ ok: false, kind: "context_changed" }); return ""; }
    if (ctxView.enabled !== true) { finish({ ok: false, kind: "context_policy_disabled" }); return ""; }
    var startedAt = Date.now();
    var id = "";
    try {
      id = pluginRequest("prompt-suggest", {
        requestId: "sgtest_" + (++zuSuggestReqSeq) + "_" + Date.now().toString(36),
        providerId: model.providerId,
        modelId: model.modelId,
        turns: [
          { role: "user", content: "修复当前功能中的 Bug。" },
          { role: "assistant", content: "Bug 已修复，是否继续运行测试验证？" }
        ],
        lang: (typeof state === "object" && state && state.lang === "en") ? "en" : "zh-CN",
        contextRevision: ctxView.revision,
        test: true
      }, function (res) {
        var out = res && typeof res === "object" ? res : { ok: false, kind: "network" };
        if (out.ok === true && typeof out.suggestion === "string") out = Object.assign({}, out, { elapsedMs: Date.now() - startedAt });
        finish(out);
      }) || "";
    } catch (e) { id = ""; }
    if (!id) { finish({ ok: false, kind: "ipc_rejected" }); return ""; }
    transportId = id;
    if (typeof setTimeout === "function") {
      deadline = setTimeout(function () {
        if (settled) return;
        try { pluginRequest("prompt-suggest-cancel", { requestId: transportId }); } catch (e) { }
        finish({ ok: false, kind: "ipc_timeout" });
      }, ZU_SUGGEST_DEADLINE_MS);
      if (deadline && typeof deadline.unref === "function") deadline.unref();
    }
    return id;
  }
