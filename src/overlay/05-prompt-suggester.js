  /* ---------- 建议下一条提示词（v2：事件驱动 · 宿主感知 · 可取消 · 授权门） ----------
   * 触发源是宿主会话投影 store 的状态边沿（running → completedSuccess），与速度统计解耦：
   *   - 速度统计开启时，由 08 分片的 store 订阅回调把本次已读的 state 交给 zuSuggestObserve
   *     （零额外 getState、零额外整窗深拷贝）；
   *   - 速度统计关闭时，由本模块自绑 store 订阅（每条通知一次整窗深拷贝，仅功能开启时存在）。
   * 关闭态零样式、零监听、零定时器、零订阅、零网络。
   * 请求生命周期以 pluginRequest 返回的真实 transportRequestId 为准（公共层会覆写调用方
   * 自造的 requestId）；渲染端设总 deadline，任何异常路径都释放 inflight。
   * 顶层零副作用：只声明变量与函数，由 12 分片 spawnInstance 末尾幂等调用 zuSuggestBoot() 启动。 */
  var ZU_SUGGEST_STYLE_CLS = "zu-suggest-style";
  var ZU_SUGGEST_OVERLAY_CLS = "zu-ghost-overlay";
  var ZU_SUGGEST_ACTIVE_ATTR = "data-zu-ghost-active";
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
    if (!zuSuggestTurnRecords || !key) return { attempt: 1, deadlineAt: 0, collectFails: 0, done: false };
    var rec = zuSuggestTurnRecords.get(key);
    if (!rec) {
      rec = { attempt: 1, deadlineAt: 0, collectFails: 0, done: false };
      zuSuggestTurnRecords.set(key, rec);
      while (zuSuggestTurnRecords.size > ZU_SUGGEST_TURN_REC_MAX) {
        var oldest = zuSuggestTurnRecords.keys().next().value;
        if (oldest === undefined) break;
        /* m3：在途条目引用的记录不淘汰（否则结算写落在孤儿对象上，预算被重置） */
        if (zuSuggestInflight && zuSuggestInflight.key === oldest) break;
        zuSuggestTurnRecords.delete(oldest);
      }
    }
    return rec;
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
      var root = pane && pane.inst ? zuSuggestComposerOf(pane.inst) : null;
      if (!root || typeof root.closest !== "function") return false;
      var paneRoot = root.closest("[data-session-pane-root]") || root.closest("[data-session-id]");
      if (!paneRoot || typeof paneRoot.querySelector !== "function") return false;
      return !!paneRoot.querySelector('[data-testid="slash-command-menu"],[data-testid="model-selector-panel"],[data-testid="interaction-takeover-card"]');
    } catch (e) { return false; }
  }

  /* IME 组合态按 pane 归属判定：别的输入框（设置页搜索框、别的 pane）的组合同样会触发
   * compositionstart，但不该阻塞本 pane；组合目标被摘除导致收不到 compositionend 时，
   * 超过 5s 视为已结束，避免标志永久卡死。 */
  var zuSuggestComposing = false, zuSuggestComposingTarget = null, zuSuggestComposingAt = 0;
  function zuSuggestComposingOf(pane) {
    if (!zuSuggestComposing) return false;
    if (Date.now() - zuSuggestComposingAt > 5000) { zuSuggestComposing = false; zuSuggestComposingTarget = null; return false; }
    if (!pane || !zuSuggestComposingTarget) return zuSuggestComposing;
    var ed = pane.active ? pane.active.ed : zuSuggestEditorOf(zuSuggestComposerOf(pane.inst));
    if (!ed) return false;
    return zuSuggestComposingTarget === ed || (ed.contains && ed.contains(zuSuggestComposingTarget));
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
               doneKey: "", attempt: 1, collectFails: 0, turnDeadlineAt: 0,
               timer: 0, retryTimer: 0, store: null, off: null, storeSid: "", storeCheckAt: 0, active: null };
      zuSuggestPanes.set(id, pane);
    } else {
      pane.inst = inst;
    }
    return pane;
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
    if (zuSuggestBlockingOpen(pane)) { zuSuggestSetDiag("interaction_blocked"); return false; }
    var paneRoot2 = null;
    try { paneRoot2 = ed.closest("[data-session-pane-root]") || ed.closest("[data-session-id]"); } catch (eA) { paneRoot2 = null; }
    if (paneRoot2 && typeof paneRoot2.getAttribute === "function" && paneRoot2.getAttribute("aria-hidden") === "true") { zuSuggestSetDiag("interaction_blocked"); return false; }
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
    btn.addEventListener("pointerdown", function (ev) { ev.preventDefault(); });
    btn.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      zuSuggestAccept(pane);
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
    if (!zuSuggestIsEmpty(ed)) return false;
    if (zuSuggestSidOf(pane.inst) !== act.sid) return false;
    if (!zuSuggestPaneRootMatches(pane, act.sid)) return false;   /* DOM 真值复核（pickedSid 会滞后） */
    var cached = zuSuggestCacheGet(act.key);
    if (!cached || cached.state !== "ready" || cached.dismissed || cached.accepted) return false;
    if (cached.identity && cached.identity.sessionId && cached.identity.sessionId !== zuSuggestSidOf(pane.inst)) return false;
    return true;
  }

  function zuSuggestAccept(pane) {
    if (!pane) {
      if (!zuSuggestPanes) return false;
      zuSuggestPanes.forEach(function (p) { if (!pane && p.active) pane = p; });
      if (!pane) return false;
    }
    if (!zuSuggestCanAccept(pane)) return false;
    var act = pane.active, ed = act.ed, text = act.suggestion, key = act.key;
    var api = ed.__zcodeLexicalInputE2E;
    var wrote = false;
    try { api.setText(text); wrote = true; } catch (e) { wrote = false; }
    if (!wrote) { zuSuggestSetDiag("accept_failed"); return false; }   /* 浮层保留，用户可重试 */
    /* 写入已发出：立刻撤浮层（草稿即将非空，浮层不得压住正文）并标记本轮已处理，
     * 避免用户删稿后同一条建议从缓存复活。 */
    zuSuggestRemoveOverlay(pane);
    pane.doneKey = key;
    try { if (typeof ed.focus === "function") ed.focus(); } catch (e) { }
    /* 写后校验必须异步：宿主 replaceEditorText 走 editor.update（非 discrete），
     * 提交落在 microtask，同步 getText 读到的是写入前的旧状态——同步回读会恒判失败。
     * 校验只影响诊断与缓存标记，不影响已写入的草稿。 */
    var norm = function (s) { return String(s || "").replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, "$1").replace(/\s+/g, " ").trim(); };
    var verify = function () {
      var back = "";
      try { back = String(api.getText() || ""); } catch (e) { back = ""; }
      var cached = zuSuggestCacheGet(key);
      if (cached) { cached.accepted = true; zuSuggestCachePut(key, cached); }   /* 无论校验结果都标记已处理，不再复活 */
      zuSuggestTurnRecordOf(key).done = true;   /* M1：采纳即终态（异步回调里记录可能换代，重取） */
      zuSuggestSetDiag(norm(back) === norm(text) ? "suggestion_accepted" : "accept_failed");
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

  function zuSuggestDismiss(pane, markDismissed) {
    if (!pane) return;
    var key = pane.active ? pane.active.key : (pane.pendingKey || "");
    if (markDismissed && key) {
      var cached = zuSuggestCacheGet(key);
      if (cached) { cached.dismissed = true; zuSuggestCachePut(key, cached); }
      pane.doneKey = key;
      zuSuggestTurnRecordOf(key).done = true;
    }
    zuSuggestAbortPane(pane, "suggestion_dismissed");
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
      pane.identity = null;
      zuSuggestAbortPane(pane, "configuration_changed");
      return;
    }
    pane.prev = next;
    if (!snap || !sid || next.sessionId !== sid) { pane.identity = null; zuSuggestAbortPane(pane, "session_changed"); return; }
    /* 会话身份变了（pane 内切会话）必须立刻作废：否则在途的旧会话回执会把建议渲染进新会话输入框 */
    if (prev && prev.sessionId && next.sessionId && prev.sessionId !== next.sessionId) { pane.identity = null; zuSuggestAbortPane(pane, "session_changed"); return; }
    if (prev && prev.logEpoch && next.logEpoch && prev.logEpoch !== next.logEpoch) { pane.identity = null; zuSuggestAbortPane(pane, "configuration_changed"); return; }
    if (next.phase === "running" || next.phase === "prewarming") { zuSuggestAbortPane(pane, "turn_started"); return; }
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
    pane.recheckAt = 0;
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
    if (!pane || !pane.identity) return;
    var nowT = Date.now();
    if (pane.restoreAt && nowT - pane.restoreAt < 500) return;
    pane.restoreAt = nowT;
    if (pane.active) {
      var ov = pane.active.ov;
      if (!(ov && typeof ov.isConnected === "boolean" && !ov.isConnected)) return;   /* 浮层仍在位：无需恢复 */
      zuSuggestRemoveOverlay(pane);                                                  /* 被宿主重渲染摘掉：清状态后恢复 */
    }
    if (pane.prev && (pane.prev.phase === "running" || pane.prev.phase === "prewarming")) return;
    /* 身份必须仍属于当前会话与日志代际：换会话/换代后绝不把旧会话的建议渲染进新输入框 */
    if (pane.identity.sessionId !== zuSuggestSidOf(pane.inst)) return;
    if (pane.prev && pane.prev.logEpoch && pane.identity.logEpoch !== pane.prev.logEpoch) return;
    /* 目标轮必须仍是窗口最新一轮：它若已被更新/中断的轮次取代，旧建议不得恢复显示 */
    if (pane.lastSnap && zuSuggestTargetTurnKey(pane.lastSnap) !== pane.identity.productTurnId) return;
    var key = zuSuggestIdentityKey(pane.identity);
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
      if (entry.rec) entry.rec.done = true;
      if (pane) pane.doneKey = entry.key;
      zuSuggestSetDiag(code, elapsed);
      zuSuggestFlushDeferred();
      return;
    }
    var suggestion = res.kind === "no_suggestion" ? "" : (typeof res.suggestion === "string" ? res.suggestion.trim() : "");
    if (!suggestion) {
      zuSuggestCachePut(entry.key, { state: "no_suggestion", suggestion: "", createdAt: Date.now(), dismissed: false, accepted: false, reason: "no_suggestion", identity: entry.identity });
      if (entry.rec) entry.rec.done = true;
      if (pane) pane.doneKey = entry.key;
      zuSuggestSetDiag("no_suggestion", elapsed);
      zuSuggestFlushDeferred();
      return;
    }
    zuSuggestCachePut(entry.key, { state: "ready", suggestion: suggestion, createdAt: Date.now(), dismissed: false, accepted: false, reason: "suggestion_generated", identity: entry.identity });
    if (entry.rec) entry.rec.done = true;   /* M1：ready 也是终态——LRU 淘汰内容后同键不得重发付费请求 */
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
      (zuSuggestInflight && zuSuggestInflight.pane === pane);
    if (!composer && !busy) {
      zuSuggestUnbindStore(pane);
      zuSuggestPanes.delete(pane.id);
      return;
    }
    zuSuggestEnsureBinding(pane);
    /* 宿主程序化写草稿（历史回填、@ 插入、编辑重发预填）不发 input 事件：
     * 每 500ms 复核一次浮层是否仍压在非空草稿上，避免幽灵文本盖住正文。 */
    var now = Date.now();
    if (pane.active && (!pane.verifyAt || now - pane.verifyAt > 500)) {
      pane.verifyAt = now;
      if (zuSuggestComposingOf(pane) || !zuSuggestIsEmpty(pane.active.ed)) zuSuggestRemoveOverlay(pane);
      else if (!zuSuggestPaneRootMatches(pane, pane.active.sid)) zuSuggestRemoveOverlay(pane);   /* pane 根的 data-session-id 才是 DOM 真值 */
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

  function zuSuggestBindEvents() {
    if (zuSuggestListeners.length || typeof document === "undefined") return;
    var add = function (target, type, fn, cap) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, fn, !!cap);
      zuSuggestListeners.push([target, type, fn, !!cap]);
    };
    var onKeyDown = function (ev) {
      if (stale() || !zuSuggestIsEnabled()) return;
      var pane = zuSuggestPaneForTarget(ev && ev.target);
      if (!pane) return;
      if (zuSuggestBlockingOpen(pane)) { zuSuggestRemoveOverlay(pane); return; }
      var plain = !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey;
      if (ev.key === "Enter" && plain) {
        /* 发送键：宿主发送后没有 input 事件可触发清理，此刻就让位（不拦不吞） */
        zuSuggestRemoveOverlay(pane);
        return;
      }
      if (ev.key === "Tab" && plain) {
        /* 只在确实可写入时才拦截；桥缺席/草稿非空/已失效/宿主已处理/IME 组合中一律让位宿主 */
        if (ev.defaultPrevented || ev.isComposing === true) return;
        if (!zuSuggestCanAccept(pane)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        zuSuggestAccept(pane);
        return;
      }
      if (ev.key === "Escape") {
        /* 宿主把 Escape 当「停止运行 / 取消审批」：只有确认宿主处于完成空闲态才吞键，
         * 运行中、审批中、菜单操作中、相位未知（未订阅到投影）一律让位宿主。 */
        if (!pane.prev || pane.prev.phase !== "completedSuccess") return;
        if (zuSuggestBlockingOpen(pane)) return;
        ev.preventDefault();
        ev.stopPropagation();
        zuSuggestDismiss(pane, true);
      }
    };
    var onInput = function (ev, all) {
      if (stale() || !zuSuggestIsEnabled() || !zuSuggestPanes) return;
      /* 只处理事件目标所属的 pane：别的分栏/设置页输入框的按键不该触发本 pane 的重评与采集。
       * 组合结束后（all=true）没有可靠目标，才对所有 pane 走一遍（重评本身有 400ms 节流）。 */
      var target = ev && ev.target;
      zuSuggestPanes.forEach(function (pane) {
        var ed = pane.active ? pane.active.ed : zuSuggestEditorOf(zuSuggestComposerOf(pane.inst));
        var mine = !!all || (!!target && !!ed && (target === ed || (ed.contains && ed.contains(target))));
        if (!mine) return;
        if (pane.active && (zuSuggestComposingOf(pane) || !zuSuggestIsEmpty(pane.active.ed))) zuSuggestRemoveOverlay(pane);
        zuSuggestRecheck(pane);   // 草稿清空后重评本轮资格（不重复请求：已有终态/在途时直接返回）
      });
    };
    var onCompStart = function (ev) {
      zuSuggestComposing = true;
      zuSuggestComposingTarget = (ev && ev.target) || null;
      zuSuggestComposingAt = Date.now();
      if (zuSuggestPanes) zuSuggestPanes.forEach(function (pane) { if (zuSuggestComposingOf(pane)) zuSuggestRemoveOverlay(pane); });
    };
    var onCompEnd = function () { zuSuggestComposing = false; zuSuggestComposingTarget = null; onInput(null, true); };
    add(document, "keydown", onKeyDown, true);
    add(document, "input", onInput, true);
    add(document, "compositionstart", onCompStart, true);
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
        zuSuggestUnbindStore(pane);
        zuSuggestRemoveOverlay(pane);
      });
      zuSuggestPanes.clear();
    }
    if (zuSuggestCache) zuSuggestCache.clear();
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
    if (zuSuggestTurnRecords) zuSuggestTurnRecords.clear();
    if (zuSuggestPanes) zuSuggestPanes.forEach(function (pane) {
      pane.pendingKey = "";
      pane.identity = null;
      pane.prev = null;   /* 配置代际切换：旧基线不参与后续完成边沿判定 */
      if (pane.timer) { try { clearTimeout(pane.timer); } catch (e) { } pane.timer = 0; }
      if (pane.retryTimer) { try { clearTimeout(pane.retryTimer); } catch (e) { } pane.retryTimer = 0; }
      if (pane.recheckTimer) { try { clearTimeout(pane.recheckTimer); } catch (e) { } pane.recheckTimer = 0; }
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
