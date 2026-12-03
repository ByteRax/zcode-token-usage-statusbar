/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 聊天浮窗门面 zuPetChat（specs/smart-pet-env-chat.md §5.4，F）
 * 文档级单例（body 级根；ZU_UI_ROOTS / no-drag 联合规则 / 启动自清三处登记由主 Agent 在
 * 00-ui-a / 06 / 00-boot 完成，见 roles/F-integration.md）。默认不读主会话；无工具/图片/
 * 语音/附件；文本一律 textContent；长消息默认钳高、点击展开；关闭恢复焦点并取消在途；
 * 手机远控（mobileMode）不创建。样式按代际归属（每 document 每代一份，仿 05-task-
 * background-running）；颜色只走语义 Token 包装、字号只走 --text-ui-* / --zu-ui-fs-*、
 * 层级走 --zu-ui-z-modal。无 scroll/resize 监听、无周期定时器。
 * ------------------------------------------------------------------------- */

var zuPetChat = (function () {
  var ZU_PET_CHAT_STYLE = [
    ".zu-pet3-chat{position:fixed;display:flex;flex-direction:column;width:340px;max-width:calc(100vw - 16px);height:440px;max-height:calc(100vh - 24px);",
    "background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));",
    "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--radius-md,0.375rem);",
    "box-shadow:var(--zu-ui-sh-popover,0 8px 28px #00000059);z-index:var(--zu-ui-z-modal,2147483647);",
    "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI',sans-serif);font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px));overflow:hidden}",
    ".zu-pet3-chat *{-webkit-app-region:no-drag}",
    ".zu-pet3-chat-head{display:flex;align-items:center;gap:var(--zu-ui-sp-3,8px);padding:var(--zu-ui-sp-3,8px) var(--zu-ui-sp-4,10px);border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));flex:0 0 auto}",
    ".zu-pet3-chat-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px));font-weight:600}",
    ".zu-pet3-chat-model{flex:0 0 auto;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));font-size:var(--text-ui-2xs,calc(var(--ui-font-size,14px) - 5px))}",
    ".zu-pet3-chat-x{flex:0 0 auto;min-width:24px;min-height:24px;border:none;background:transparent;color:inherit;cursor:pointer;border-radius:var(--radius-sm,0.25rem)}",
    ".zu-pet3-chat-hist{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:var(--zu-ui-sp-3,8px);display:flex;flex-direction:column;gap:var(--zu-ui-sp-2,6px)}",
    ".zu-pet3-chat-msg{max-width:88%;padding:var(--zu-ui-sp-2,6px) var(--zu-ui-sp-3,8px);border-radius:var(--radius-md,0.375rem);white-space:pre-wrap;word-break:break-word;background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}",
    ".zu-pet3-chat-msg.me{align-self:flex-end;background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}",
    ".zu-pet3-chat-msg.clamp{max-height:5.5em;overflow:hidden;cursor:zoom-in}",
    ".zu-pet3-chat-src{align-self:center;color:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#d4d4d44d));font-size:var(--text-ui-2xs,calc(var(--ui-font-size,14px) - 5px))}",
    ".zu-pet3-chat-input{flex:0 0 auto;display:flex;gap:var(--zu-ui-sp-2,6px);padding:var(--zu-ui-sp-3,8px);border-top:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}",
    ".zu-pet3-chat-input textarea{flex:1 1 auto;min-width:0;min-height:44px;max-height:96px;resize:none;border-radius:var(--radius-sm,0.25rem);",
    "background:var(--zu-ui-c-input,var(--color-input,#2b2b2b));color:inherit;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,#ffffff1a));",
    "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI',sans-serif);font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px));padding:var(--zu-ui-sp-2,6px)}",
    ".zu-pet3-chat-foot{flex:0 0 auto;display:flex;align-items:center;gap:var(--zu-ui-sp-2,6px);padding:0 var(--zu-ui-sp-3,8px) var(--zu-ui-sp-2,6px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));font-size:var(--text-ui-2xs,calc(var(--ui-font-size,14px) - 5px))}",
    ".zu-pet3-chat-foot select{max-width:110px;background:var(--zu-ui-c-input,var(--color-input,#2b2b2b));color:inherit;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--radius-sm,0.25rem)}",
    ".zu-pet3-chat-btn{flex:0 0 auto;border:none;cursor:pointer;border-radius:var(--radius-sm,0.25rem);padding:var(--zu-ui-sp-2,6px) var(--zu-ui-sp-3,8px);",
    "background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));color:inherit}",
    ".zu-pet3-chat-btn.primary{background:var(--zu-ui-c-primary,var(--color-primary,#fff));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#000))}",
    ".zu-pet3-chat-btn.ghost{background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499))}",
    ".zu-pet3-chat-btn:disabled{opacity:0.5;cursor:default}"
  ].join("");

  var st = {
    root: null, styleEl: null, petKey: null, sending: false, disposed: false,
    lastFocus: null, unsubCfg: null, cfg: null, els: null, history: [],
    modelMode: "follow", sessModelFn: null, lastBudget: null, optimistic: null,
  };

  function client() {
    return typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.request === "function" ? zuPetClient : null;
  }
  function bhv() {
    return typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.caps === "function" ? zuPetBhv : null;
  }
  function t(zh, en) {
    try { if (typeof L === "function") return L(zh, en); } catch (e) { }
    return zh;
  }
  function lang() { return t("zh", "en") === "en" ? "en" : "zh"; }

  function supported() {
    var b = bhv();
    if (!b) return { supported: false, reason: "restart-required" };
    var caps = null;
    try { caps = b.caps(); } catch (e) { caps = null; }
    return zuPetChatSupportedOf(caps);
  }

  function sessModel() {
    try { return typeof st.sessModelFn === "function" ? st.sessModelFn() : null; } catch (e) { return null; }
  }

  function ensureStyle() {
    var doc = document;
    var s = doc.querySelector("style.zu-pet3-chat-style");
    var genAttr = typeof MY_GEN !== "undefined" ? String(MY_GEN) : "0";
    if (s && s.getAttribute("data-zusage-pet3chat-gen") !== genAttr) { try { s.remove(); } catch (e) { } s = null; }
    if (!s) {
      s = doc.createElement("style");
      s.className = "zu-pet3-chat-style";
      s.setAttribute("data-zusage-pet3chat-gen", genAttr);
      s.textContent = ZU_PET_CHAT_STYLE;
      (doc.head || doc.documentElement).appendChild(s);
    }
    st.styleEl = s;
  }

  function elOf(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function petLabel(petKey) {
    return String(petKey || "").replace(/^native:/, "").toUpperCase();
  }

  function modelLine() {
    if (st.modelMode === "local") return t("本地", "Local");
    var m = zuPetChatPickModel(st.modelMode, st.cfg && st.cfg.chat ? st.cfg.chat : null, sessModel());
    if (!m) return t("模型不可用", "Model unavailable");
    return String(m.modelId || "").slice(0, 60);
  }

  function setStatus(text) {
    if (st.els && st.els.status) st.els.status.textContent = text;
  }

  function updateButtons() {
    if (!st.els) return;
    var sup = supported().supported && !!client();
    st.els.sendBtn.disabled = st.sending || !sup;
    st.els.stopBtn.disabled = !st.sending;
    st.els.input.disabled = !sup;
    st.els.sendBtn.textContent = st.sending ? t("回答中…", "…") : t("发送", "Send");
  }

  function updateBudget() {
    if (!st.els || !st.els.budget) return;
    var b = st.lastBudget;
    st.els.budget.textContent = b && st.modelMode !== "local" ? t("今日 AI ", "AI today ") + (b.used != null ? b.used : "?") + "/" + (b.max != null ? b.max : "?") : "";
  }

  function appendMsg(role, text, at, source) {
    if (!st.els || !st.els.hist) return null;
    var b = elOf("div", "zu-pet3-chat-msg" + (role === "user" ? " me" : ""));
    b.textContent = String(text == null ? "" : text);
    if (String(text || "").length > 160 || String(text || "").indexOf("\n") >= 0) b.classList.add("clamp");
    b.addEventListener("click", function () { b.classList.toggle("clamp"); });
    st.els.hist.appendChild(b);
    if (source === "local") {
      var tag = elOf("div", "zu-pet3-chat-src", t("本地台词", "local"));
      st.els.hist.appendChild(tag);
    }
    try { st.els.hist.scrollTop = st.els.hist.scrollHeight; } catch (e) { }
    return b;
  }

  function renderHistory(msgs) {
    if (!st.els || !st.els.hist) return;
    var h = st.els.hist;
    while (h.firstChild) h.removeChild(h.firstChild);
    var list = Array.isArray(msgs) ? msgs : [];
    if (!list.length) {
      h.appendChild(elOf("div", "zu-pet3-chat-src", t("还没有聊天记录。", "No chat history yet.")));
      return;
    }
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      appendMsg(m.role === "user" ? "user" : "assistant", m.text, m.at, m.source);
    }
  }

  function popOptimistic() {
    if (st.optimistic && st.optimistic.parentNode) { try { st.optimistic.parentNode.removeChild(st.optimistic); } catch (e) { } }
    st.optimistic = null;
  }

  function doSend(petKey, text, done) {
    var v = zuPetChatValidateText(text);
    if (!v.ok) { setStatus(zuPetChatErrorText("invalid", lang()).text); return done && done({ ok: false, error: "invalid" }); }
    var sup = supported();
    if (!sup.supported || !client()) {
      setStatus(t("需完全重启后可用。", "Needs a full restart to be available."));
      return done && done({ ok: false, error: "unavailable" });
    }
    if (st.sending) return done && done({ ok: false, error: "busy" });
    var model = zuPetChatPickModel(st.modelMode, st.cfg && st.cfg.chat ? st.cfg.chat : null, sessModel());
    if (!model) { setStatus(zuPetChatErrorText("model_unavailable", lang()).text); return done && done({ ok: false, error: "model_unavailable" }); }
    st.sending = true;
    st.optimistic = appendMsg("user", text);
    setStatus(t("正在回答…", "Thinking…"));
    updateButtons();
    client().request("pet-lib-chat-send", { petKey: petKey, text: text, model: model }, function (res) {
      st.sending = false;
      updateButtons();
      if (res && res.ok === true) {
        /* 成功：乐观用户泡就地保留（即本轮 user 消息）；失败/取消才回滚 */
        st.optimistic = null;
        st.lastBudget = res.budget && typeof res.budget === "object" ? res.budget : st.lastBudget;
        appendMsg("assistant", res.reply && res.reply.text, res.reply && res.reply.at, res.reply && res.reply.source);
        setStatus(res.reply && res.reply.source === "local" ? t("本地回复。", "Local reply.") : t("已回复。", "Replied."));
        updateBudget();
        done && done(res);
      } else {
        var err = res && typeof res.error === "string" ? res.error : "unavailable";
        if (err !== "invalid") popOptimistic();
        setStatus(zuPetChatErrorText(err, lang()).text);
        done && done(res || { ok: false, error: err });
      }
    }, 70000);
  }

  function loadHistory(petKey, done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    c.request("pet-lib-chat-history", { petKey: petKey }, function (res) {
      if (res && res.ok === true) {
        st.history = Array.isArray(res.messages) ? res.messages : [];
        st.lastBudget = res.budget && typeof res.budget === "object" ? res.budget : st.lastBudget;
        renderHistory(st.history);
        updateBudget();
      }
      done && done(res || { ok: false, error: "unavailable" });
    }, 15000);
  }

  /* ---------- DOM ---------- */

  function buildDom(petKey) {
    var root = elOf("div", "zu-pet3-chat");
    try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (e) { }
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", t("和宠物聊天", "Chat with pet"));
    var head = elOf("div", "zu-pet3-chat-head");
    var title = elOf("div", "zu-pet3-chat-title", t("和我聊天 · ", "Chat · ") + petLabel(petKey));
    var modelEl = elOf("div", "zu-pet3-chat-model");
    var closeBtn = elOf("button", "zu-pet3-chat-x", "✕");
    closeBtn.setAttribute("aria-label", t("关闭", "Close"));
    head.appendChild(title);
    head.appendChild(modelEl);
    head.appendChild(closeBtn);
    var hist = elOf("div", "zu-pet3-chat-hist");
    var inputRow = elOf("div", "zu-pet3-chat-input");
    var input = document.createElement("textarea");
    input.placeholder = t("说点什么…（Enter 发送，Shift+Enter 换行）", "Say something… (Enter to send, Shift+Enter for newline)");
    input.setAttribute("aria-label", t("聊天输入", "Chat input"));
    var sendBtn = elOf("button", "zu-pet3-chat-btn primary", t("发送", "Send"));
    var stopBtn = elOf("button", "zu-pet3-chat-btn", t("停止", "Stop"));
    inputRow.appendChild(input);
    inputRow.appendChild(sendBtn);
    inputRow.appendChild(stopBtn);
    var foot = elOf("div", "zu-pet3-chat-foot");
    var roundsSel = document.createElement("select");
    roundsSel.setAttribute("aria-label", t("历史轮数", "History rounds"));
    var opts = zuPetChatRoundsOptions();
    var cur = st.cfg && st.cfg.chat && typeof st.cfg.chat.historyRounds === "number" ? st.cfg.chat.historyRounds : 6;
    for (var i = 0; i < opts.length; i++) {
      var o = document.createElement("option");
      o.value = String(opts[i]);
      o.textContent = t("历史 ", "History ") + opts[i];
      if (opts[i] === cur) o.selected = true;
      roundsSel.appendChild(o);
    }
    var modelSel = document.createElement("select");
    modelSel.setAttribute("aria-label", t("模型来源", "Model source"));
    var modes = [["follow", t("跟随会话", "Follow session")], ["local", t("本地", "Local")]];
    var fixedOk = st.cfg && st.cfg.chat && st.cfg.chat.providerId && st.cfg.chat.modelId;
    if (fixedOk) modes.push(["fixed", t("独立模型", "Fixed model")]);
    for (var j = 0; j < modes.length; j++) {
      var om = document.createElement("option");
      om.value = modes[j][0];
      om.textContent = modes[j][1];
      if (st.modelMode === modes[j][0]) om.selected = true;
      modelSel.appendChild(om);
    }
    var budget = elOf("div", "zu-pet3-chat-src");
    var status = elOf("div", "zu-pet3-chat-src");
    var clearBtn = elOf("button", "zu-pet3-chat-btn ghost", t("清理历史", "Clear"));
    foot.appendChild(roundsSel);
    foot.appendChild(modelSel);
    foot.appendChild(budget);
    foot.appendChild(status);
    foot.appendChild(clearBtn);
    root.appendChild(head);
    root.appendChild(hist);
    root.appendChild(inputRow);
    root.appendChild(foot);
    st.els = { root: root, modelEl: modelEl, hist: hist, input: input, sendBtn: sendBtn, stopBtn: stopBtn, roundsSel: roundsSel, modelSel: modelSel, budget: budget, status: status };
    modelEl.textContent = modelLine();
    updateButtons();
    updateBudget();
    if (!supported().supported || !client()) {
      setStatus(t("需完全重启后可用。", "Needs a full restart to be available."));
    }

    closeBtn.addEventListener("click", function () { close(); });
    sendBtn.addEventListener("click", function () {
      var txt = String(input.value || "");
      if (!txt.trim()) return;
      input.value = "";
      doSend(st.petKey || petKey, txt, null);
    });
    stopBtn.addEventListener("click", function () { cancel(); });
    input.addEventListener("keydown", function (ev) {
      if (ev && ev.key === "Enter" && !ev.shiftKey) {
        try { ev.preventDefault(); } catch (e) { }
        var txt = String(input.value || "");
        if (!txt.trim() || st.sending) return;
        input.value = "";
        doSend(st.petKey || petKey, txt, null);
      }
    });
    roundsSel.addEventListener("change", function () {
      var v = parseInt(roundsSel.value, 10);
      if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function") {
        zuPetBhv.setCfg({ "chat.historyRounds": v }, null);
      }
    });
    modelSel.addEventListener("change", function () {
      st.modelMode = modelSel.value === "local" ? "local" : modelSel.value === "fixed" ? "fixed" : "follow";
      modelEl.textContent = modelLine();
      if (st.modelMode === "fixed" && typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function") {
        zuPetBhv.setCfg({ "chat.mode": "fixed" }, null);
      } else if (st.modelMode === "follow" && typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function") {
        zuPetBhv.setCfg({ "chat.mode": "follow" }, null);
      }
    });
    clearBtn.addEventListener("click", function () { remove(st.petKey || petKey); });
    root.addEventListener("keydown", function (ev) {
      if (ev && ev.key === "Escape") { try { ev.stopPropagation(); } catch (e) { } close(); }
    });
    return root;
  }

  function position(root, anchorRect) {
    var vw = 1024, vh = 768;
    try { vw = window.innerWidth || vw; vh = window.innerHeight || vh; } catch (e) { }
    var w = root.offsetWidth || 340, h = root.offsetHeight || 440;
    var left = vw - w - 12, top = 12;
    if (anchorRect && typeof anchorRect === "object") {
      left = typeof anchorRect.right === "number" ? anchorRect.right + 8 : left;
      top = typeof anchorRect.top === "number" ? anchorRect.top : top;
      if (left + w > vw - 8) left = Math.max(8, (typeof anchorRect.left === "number" ? anchorRect.left : vw) - w - 8);
    }
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    root.style.left = Math.round(left) + "px";
    root.style.top = Math.round(top) + "px";
  }

  /* ---------- 门面（interfaces §5 冻结形状） ---------- */

  function open(petKey, anchorRect) {
    if (st.disposed) return null;
    try { if (typeof mobileMode !== "undefined" && mobileMode) return null; } catch (e) { }
    if (!client()) return null;
    if (st.root) close();
    var b = bhv();
    if (b && typeof b.cfg === "function") {
      try { st.cfg = b.cfg(); } catch (e) { st.cfg = null; }
    }
    if (b && typeof b.onCfg === "function") {
      st.unsubCfg = b.onCfg(function (doc) { st.cfg = doc && typeof doc === "object" ? doc : st.cfg; if (st.els) st.els.modelEl.textContent = modelLine(); });
    }
    if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function" && st.cfg && st.cfg.chat && st.cfg.chat.mode) {
      st.modelMode = st.cfg.chat.mode === "fixed" ? "fixed" : "follow";
    }
    ensureStyle();
    st.petKey = petKey;
    try { st.lastFocus = document.activeElement; } catch (e) { st.lastFocus = null; }
    st.root = buildDom(petKey);
    document.body.appendChild(st.root);
    position(st.root, anchorRect);
    renderHistory([]);
    loadHistory(petKey);
    try { st.els.input.focus(); } catch (e) { }
    return st.root;
  }

  function close() {
    cancel();
    if (st.unsubCfg) { try { st.unsubCfg(); } catch (e) { } st.unsubCfg = null; }
    if (st.root && st.root.parentNode) { try { st.root.parentNode.removeChild(st.root); } catch (e) { } }
    st.root = null;
    st.els = null;
    st.sending = false;
    st.optimistic = null;
    if (st.lastFocus && typeof st.lastFocus.focus === "function") { try { st.lastFocus.focus(); } catch (e) { } }
    st.lastFocus = null;
  }

  function cancel() {
    var c = client();
    st.sending = false;
    if (st.els) updateButtons();
    if (!c) return;
    if (st.root) setStatus(t("已请求停止。", "Stop requested."));
    c.request("pet-lib-chat-cancel", {}, function () { }, 15000);
  }

  function send(petKey, text, done) { return doSend(petKey, text, done); }
  function history(petKey, done) { return loadHistory(petKey, done); }

  function remove(petKey, done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    var doIt = function () {
      c.request("pet-lib-chat-delete", { petKey: petKey, mode: "all" }, function (res) {
        if (res && res.ok === true) {
          st.history = [];
          renderHistory([]);
          setStatus(t("历史已清理。", "History cleared."));
        } else {
          setStatus(zuPetChatErrorText(res && res.error ? res.error : "io_error", lang()).text);
        }
        done && done(res || { ok: false, error: "io_error" });
      }, 15000);
    };
    if (typeof zuConfirm === "function") {
      try {
        zuConfirm(t("清理聊天历史", "Clear chat history"),
          t("将清空与该宠物的全部聊天记录，不可恢复。", "This clears all chat history with this pet. It cannot be undone."),
          t("清理", "Clear"), doIt);
        return;
      } catch (e) { }
    }
    doIt();
  }

  function isOpen() { return !!st.root; }

  function dispose() {
    st.disposed = true;
    close();
    if (st.styleEl && st.styleEl.parentNode) { try { st.styleEl.parentNode.removeChild(st.styleEl); } catch (e) { } }
    st.styleEl = null;
    st.sessModelFn = null;
    st.cfg = null;
    st.history = [];
  }

  return {
    status: function () { return { open: isOpen(), sending: st.sending, petKey: st.petKey, supported: supported(), modelMode: st.modelMode }; },
    open: open,
    close: close,
    send: send,
    cancel: cancel,
    history: history,
    remove: remove,
    isOpen: isOpen,
    setSessionModel: function (fn) { st.sessModelFn = typeof fn === "function" ? fn : null; },
    dispose: dispose,
  };
})();
