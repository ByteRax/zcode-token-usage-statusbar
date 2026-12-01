  /* ---------- 建议下一条提示词（specs/prompt-suggester.md） ----------
   * 仅当 state.suggestEnabled === true 且非 mobileMode 时激活；关闭态零样式、零监听、零定时器。
   * 复用 05-enhance-context-collect.js 的 zuEcCollect 采集本分栏近期合格对话，经主进程
   * prompt-suggest 通道生成单条简短建议，以幽灵文本 + Tab 按钮覆层展示在输入框内。
   * 顶层零副作用：只声明变量与函数，由 12 分片 spawnInstance 末尾幂等调用 zuSuggestBoot() 启动。 */
  var ZU_SUGGEST_STYLE_CLS = "zu-suggest-style";
  var ZU_SUGGEST_OVERLAY_CLS = "zu-ghost-overlay";
  var ZU_SUGGEST_ACTIVE_ATTR = "data-zu-ghost-active";
  var ZU_SUGGEST_TTL_MS = 15 * 60 * 1000;
  var ZU_SUGGEST_DEBOUNCE_MS = 650;
  var ZU_SUGGEST_STYLE =
    "[" + ZU_SUGGEST_ACTIVE_ATTR + '="1"]{position:relative!important}' +
    "[" + ZU_SUGGEST_ACTIVE_ATTR + '="1"]>p,[' + ZU_SUGGEST_ACTIVE_ATTR + '="1"]>[data-lexical-placeholder]{opacity:0!important;visibility:hidden!important}' +
    "." + ZU_SUGGEST_OVERLAY_CLS + "{position:absolute;left:8px;right:8px;top:6px;z-index:2;pointer-events:none;user-select:none;" +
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
  var zuSuggestSessionMap = typeof Map === "function" ? new Map() : null;
  var zuSuggestInflight = typeof Map === "function" ? new Map() : null;
  var zuSuggestRunningMap = typeof Map === "function" ? new Map() : null;
  var zuSuggestDebounceTimer = 0;
  var zuSuggestTtlTimer = 0;
  var zuSuggestReqSeq = 0;
  var zuSuggestComposing = false;
  var zuSuggestActiveState = null;

  function zuSuggestIsEnabled() {
    if (typeof mobileMode !== "undefined" && mobileMode) return false;
    return !!(typeof state === "object" && state && state.suggestEnabled === true);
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

  function zuSuggestBlockingOpen() {
    if (typeof document === "undefined") return false;
    try {
      return !!document.querySelector('[role="dialog"],.zusage-panel.open,[data-testid="slash-command-menu"],[data-testid="model-selector-panel"],[data-testid="interaction-takeover-card"]');
    } catch (e) { return false; }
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

  function zuSuggestRemoveOverlay() {
    if (zuSuggestTtlTimer) { try { clearTimeout(zuSuggestTtlTimer); } catch (e) { } zuSuggestTtlTimer = 0; }
    zuSuggestActiveState = null;
    if (typeof document === "undefined") return;
    try {
      document.querySelectorAll("." + ZU_SUGGEST_OVERLAY_CLS).forEach(function (el) { el.remove(); });
      document.querySelectorAll("[" + ZU_SUGGEST_ACTIVE_ATTR + "]").forEach(function (el) { el.removeAttribute(ZU_SUGGEST_ACTIVE_ATTR); });
    } catch (e) { }
  }

  function zuSuggestReadModel(composer, snap) {
    var providerId = "", modelId = "";
    try {
      var root = composer && composer.closest ? (composer.closest('[data-testid^="v4-pane-shell-"]') || composer.closest(".chat-composer-input-surface") || document) : document;
      var cfgEl = root && root.querySelector ? root.querySelector('[data-testid="v4-model-config"]') : null;
      if (cfgEl && cfgEl.getAttribute) {
        providerId = cfgEl.getAttribute("data-provider") || "";
        modelId = cfgEl.getAttribute("data-model") || "";
      }
    } catch (e) { }
    if ((!providerId || !modelId) && snap && snap.last) {
      if (!providerId) providerId = snap.last.provider_id || "";
      if (!modelId) modelId = snap.last.model || "";
    }
    return { providerId: providerId, modelId: modelId };
  }

  function zuSuggestTurnSig(messages) {
    if (!messages || !messages.length) return "";
    var last = messages[messages.length - 1];
    return messages.length + ":" + last.role + ":" + last.content.slice(-80);
  }

  function zuSuggestTouchCache(sid, patch) {
    if (!zuSuggestSessionMap || !sid) return;
    var prev = zuSuggestSessionMap.get(sid) || { sid: sid, suggestion: "", turnSig: "", dismissed: false, createdAt: 0 };
    var next = Object.assign({}, prev, patch);
    zuSuggestSessionMap.delete(sid);
    zuSuggestSessionMap.set(sid, next);
    if (zuSuggestSessionMap.size > 24) {
      var firstKey = zuSuggestSessionMap.keys().next().value;
      if (firstKey) zuSuggestSessionMap.delete(firstKey);
    }
  }

  function zuSuggestRender(sid, ed, suggestion, remainMs) {
    if (stale() || !zuSuggestIsEnabled() || !ed || !ed.parentElement) return;
    if (zuSuggestComposing || !zuSuggestIsEmpty(ed) || zuSuggestBlockingOpen()) {
      zuSuggestRemoveOverlay();
      return;
    }
    var host = ed.parentElement;
    zuSuggestRemoveOverlay();
    zuSuggestEnsureStyle();
    var ov = document.createElement("div");
    ov.className = ZU_SUGGEST_OVERLAY_CLS;
    ov.setAttribute("data-zusage-suggest-gen", String(MY_GEN));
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
      zuSuggestAccept();
    });
    var kbd = document.createElement("kbd");
    kbd.className = "zu-ghost-kbd";
    kbd.textContent = "\u21e5 Tab";
    btn.appendChild(kbd);
    ov.appendChild(btn);
    host.appendChild(ov);
    host.setAttribute(ZU_SUGGEST_ACTIVE_ATTR, "1");
    zuSuggestActiveState = { sid: sid, ed: ed, suggestion: suggestion };
    if (remainMs > 0 && typeof setTimeout === "function") {
      zuSuggestTtlTimer = setTimeout(function () {
        zuSuggestTtlTimer = 0;
        if (zuSuggestActiveState && zuSuggestActiveState.sid === sid) zuSuggestRemoveOverlay();
      }, Math.min(2147483600, remainMs + 60));
      if (zuSuggestTtlTimer && typeof zuSuggestTtlTimer.unref === "function") zuSuggestTtlTimer.unref();
    }
  }

  function zuSuggestAccept() {
    var act = zuSuggestActiveState;
    if (!act || !act.ed || !act.suggestion) return false;
    var ed = act.ed, text = act.suggestion;
    zuSuggestRemoveOverlay();
    try {
      var api = ed.__zcodeLexicalInputE2E;
      if (api && typeof api.setText === "function" && ed.getAttribute && ed.getAttribute("data-e2e-lexical-bridge") === "ready") {
        api.setText(text);
        if (typeof ed.focus === "function") ed.focus();
        return true;
      }
    } catch (e) { }
    return false;
  }

  function zuSuggestDismiss(sid, markDismissed) {
    if (sid && zuSuggestInflight && zuSuggestInflight.has(sid)) {
      var rid = zuSuggestInflight.get(sid);
      zuSuggestInflight.delete(sid);
      if (typeof pluginRequest === "function") pluginRequest("prompt-suggest-cancel", { requestId: rid });
    }
    if (sid && markDismissed) zuSuggestTouchCache(sid, { dismissed: true });
    zuSuggestRemoveOverlay();
  }

  function zuSuggestRequestFor(inst, snap) {
    if (stale() || !zuSuggestIsEnabled() || !inst) return;
    var sid = inst.getSid && inst.getSid();
    var scope = inst.getScope && inst.getScope();
    var composer = inst.getComposer && inst.getComposer();
    var ed = zuSuggestEditorOf(composer);
    if (!sid || sid === "draft" || sid.indexOf("sess_subagent_") === 0 || !scope || scope.remoteSessionId !== "" || !ed) return;
    if (zuSuggestComposing || !zuSuggestIsEmpty(ed) || zuSuggestBlockingOpen()) return;
    if (typeof zuEcCollect !== "function") return;
    var collected = zuEcCollect(scope, sid, { requestedTurns: 6, maxChars: 7200 });
    if (!collected || !collected.messages || collected.messages.length < 2) return;
    var msgs = collected.messages;
    if (msgs[msgs.length - 1].role !== "assistant") return;
    var sig = zuSuggestTurnSig(msgs);
    var entry = zuSuggestSessionMap ? zuSuggestSessionMap.get(sid) : null;
    if (entry && entry.turnSig === sig) {
      var remain = ZU_SUGGEST_TTL_MS - (Date.now() - entry.createdAt);
      if (entry.dismissed || remain <= 0) return;
      if (entry.suggestion) {
        zuSuggestRender(sid, ed, entry.suggestion, remain);
        return;
      }
    }
    if (zuSuggestInflight && zuSuggestInflight.has(sid)) return;
    var modelInfo = zuSuggestReadModel(composer, snap);
    var reqId = "sg_" + (++zuSuggestReqSeq) + "_" + Date.now().toString(36);
    if (zuSuggestInflight) zuSuggestInflight.set(sid, reqId);
    if (typeof pluginRequest !== "function") return;
    pluginRequest("prompt-suggest", {
      requestId: reqId,
      providerId: modelInfo.providerId,
      modelId: modelInfo.modelId,
      turns: msgs,
      lang: state.lang === "en" ? "en" : "zh-CN"
    }, function (res) {
      if (stale() || !zuSuggestIsEnabled()) return;
      if (!zuSuggestInflight || zuSuggestInflight.get(sid) !== reqId) return;
      zuSuggestInflight.delete(sid);
      var suggestion = res && res.ok && typeof res.suggestion === "string" ? res.suggestion.trim() : "";
      if (!suggestion) {
        zuSuggestTouchCache(sid, { turnSig: sig, suggestion: "", dismissed: false, createdAt: Date.now() });
        return;
      }
      zuSuggestTouchCache(sid, { turnSig: sig, suggestion: suggestion, dismissed: false, createdAt: Date.now() });
      var curSid = inst.getSid && inst.getSid();
      var curEd = zuSuggestEditorOf(inst.getComposer && inst.getComposer());
      if (curSid === sid && curEd && zuSuggestIsEmpty(curEd) && !zuSuggestComposing && !zuSuggestBlockingOpen()) {
        zuSuggestRender(sid, curEd, suggestion, ZU_SUGGEST_TTL_MS);
      }
    });
  }

  function zuSuggestSchedule(inst, snap) {
    if (zuSuggestDebounceTimer) { try { clearTimeout(zuSuggestDebounceTimer); } catch (e) { } zuSuggestDebounceTimer = 0; }
    if (stale() || !zuSuggestIsEnabled() || zuDocHidden()) return;
    if (typeof setTimeout !== "function") return;
    zuSuggestDebounceTimer = setTimeout(function () {
      zuSuggestDebounceTimer = 0;
      zuSuggestRequestFor(inst, snap);
    }, ZU_SUGGEST_DEBOUNCE_MS);
    if (zuSuggestDebounceTimer && typeof zuSuggestDebounceTimer.unref === "function") zuSuggestDebounceTimer.unref();
  }

  function zuSuggestNotify(inst, snap, isRunning) {
    if (stale() || !zuSuggestIsEnabled() || !inst) return;
    var sid = inst.getSid && inst.getSid();
    if (!sid || sid === "draft" || sid.indexOf("sess_subagent_") === 0) return;
    var wasRunning = !!(zuSuggestRunningMap && zuSuggestRunningMap.get(sid));
    if (zuSuggestRunningMap) zuSuggestRunningMap.set(sid, !!isRunning);
    if (isRunning) {
      zuSuggestDismiss(sid, false);
      return;
    }
    if (wasRunning || !zuSuggestSessionMap || !zuSuggestSessionMap.has(sid)) {
      zuSuggestSchedule(inst, snap);
    }
  }

  function zuSuggestBindEvents() {
    if (zuSuggestListeners.length || typeof document === "undefined") return;
    var add = function (target, type, fn, cap) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, fn, !!cap);
      zuSuggestListeners.push([target, type, fn, !!cap]);
    };
    var onKeyDown = function (ev) {
      if (stale() || !zuSuggestIsEnabled() || !zuSuggestActiveState) return;
      if (zuSuggestBlockingOpen()) { zuSuggestRemoveOverlay(); return; }
      var ed = zuSuggestActiveState.ed;
      var t = ev && ev.target;
      var inEd = ed && (t === ed || (ed.contains && ed.contains(t)));
      if (!inEd) return;
      var actSid = zuSuggestActiveState.sid;
      /* 宿主把会话生成中的 Escape 当作「停止运行」：运行态下整体早退，不拦不吞 */
      if (actSid && zuSuggestRunningMap && zuSuggestRunningMap.get(actSid)) return;
      if (ev.key === "Enter" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        /* 发送键：草稿为空、宿主发送后没有 input 事件可触发清理，运行态通知又晚到——此刻就让位 */
        zuSuggestRemoveOverlay();
        return;
      }
      if (ev.key === "Tab" && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        zuSuggestAccept();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        zuSuggestDismiss(zuSuggestActiveState.sid, true);
      }
    };
    var onInput = function () {
      if (stale() || !zuSuggestIsEnabled()) return;
      if (zuSuggestActiveState && (zuSuggestComposing || !zuSuggestIsEmpty(zuSuggestActiveState.ed))) {
        zuSuggestRemoveOverlay();
      }
    };
    var onCompStart = function () { zuSuggestComposing = true; zuSuggestRemoveOverlay(); };
    var onCompEnd = function () { zuSuggestComposing = false; onInput(); };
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

  function zuSuggestBoot() {
    if (!zuSuggestIsEnabled() || typeof document === "undefined") return;
    try { zuSuggestEnsureStyle(); } catch (e) { }
    zuSuggestBindEvents();
  }

  function zuSuggestDispose() {
    if (zuSuggestDebounceTimer) { try { clearTimeout(zuSuggestDebounceTimer); } catch (e) { } zuSuggestDebounceTimer = 0; }
    zuSuggestUnbindEvents();
    if (zuSuggestInflight && typeof pluginRequest === "function") {
      zuSuggestInflight.forEach(function (rid) { pluginRequest("prompt-suggest-cancel", { requestId: rid }); });
      zuSuggestInflight.clear();
    }
    zuSuggestRemoveOverlay();
    zuSuggestRemoveStyle();
    zuSuggestComposing = false;
  }

  function zuSuggestSyncEnabled() {
    if (zuSuggestIsEnabled()) zuSuggestBoot();
    else zuSuggestDispose();
  }
