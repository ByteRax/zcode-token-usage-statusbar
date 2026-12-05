/* ---------------------------------------------------------------------------
 * PC4 Beta · 聊天浮窗门面 zuPetChat（specs/03-dialogue-topic-meme.md §5，X01/X07 收敛重写）
 * 文档级单例（body 级根；ZU_UI_ROOTS / no-drag 联合规则 / 启动自清三处登记由主 Agent 在
 * 00-ui-a / 06 / 00-boot 完成）。默认不读主会话；无工具/图片/语音/附件；文本一律 textContent；
 * 长消息默认钳高、点击展开；关闭恢复焦点并取消在途；手机远控（mobileMode）不创建。
 * 单入口（specs §5）：发送 = 用户显式点击 / Enter，无任何自动聊天行为；模型三态选择器
 * （跟随 / 固定 / 本地）在陪伴区 UI，本浮窗只读 cfg.chat.mode 展示当前来源。
 * 本地聊天永远可用（本地模式不要求聊天能力 caps，T091——主进程本地路径零模型零预算；
 * 桥缺席时浮窗内兜底走唯一语料的渲染端选句，仍然零模型）；AI 聊天显式发送且过白名单。
 * 消息带本地 / AI 徽标与角色名时间；错误 / 取消回执如实展示、不改模型选择。
 * v595（用户选定）：标题栏可拖、右下角可调大小——位置与大小只在本次运行记住（模块状态，
 * 渲染端热重载产生的新模块从默认开始）；「⋯」菜单收历史轮数 / 清理历史；
 * 发送 / 停止合成一个按钮；输入框高度随内容自适应。
 * 样式按代际归属（每 document 每代一份，仿 05-task-background-running）；颜色只走语义 Token
 * 包装、字号只走 --text-ui-*、层级走 --zu-ui-z-modal。无 scroll/resize 监听、无周期定时器；
 * 拖动只用 Pointer Events + 指针捕获，监听器都挂在浮窗自己的节点上。
 * ------------------------------------------------------------------------- */

var zuPetChat = (function () {
  var ZU_PET_CHAT_STYLE = [
    ".zu-pet3-chat{position:fixed;display:flex;flex-direction:column;width:340px;height:440px;max-width:calc(100vw - 16px);max-height:calc(100vh - 24px);",
    "background:var(--zu-ui-c-surface,var(--color-card,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#f5f5f5));",
    "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--radius-md,0.375rem);",
    "box-shadow:var(--zu-ui-sh-popover,0 8px 28px #00000059);z-index:var(--zu-ui-z-modal,2147483647);",
    "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI',sans-serif);font-size:var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px));overflow:hidden}",
    ".zu-pet3-chat *{-webkit-app-region:no-drag}",
    ".zu-pet3-chat-head{display:flex;align-items:center;gap:var(--zu-ui-sp-3,8px);padding:var(--zu-ui-sp-3,8px) var(--zu-ui-sp-4,10px);border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));flex:0 0 auto;",
    "cursor:grab;user-select:none;touch-action:none}",
    ".zu-pet3-chat-head.zu-pet3-chat-dragging{cursor:grabbing}",
    ".zu-pet3-chat-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px));font-weight:600}",
    ".zu-pet3-chat-model{flex:0 0 auto;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px))}",
    ".zu-pet3-chat-x{flex:0 0 auto;min-width:24px;min-height:24px;border:none;background:transparent;color:inherit;cursor:pointer;border-radius:var(--radius-sm,0.25rem)}",
    ".zu-pet3-chat-hist{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:var(--zu-ui-sp-3,8px);display:flex;flex-direction:column;gap:var(--zu-ui-sp-3,8px)}",
    ".zu-pet3-chat-msg{position:relative;max-width:88%;padding:var(--zu-ui-sp-2,6px) var(--zu-ui-sp-3,8px);border-radius:var(--radius-md,0.375rem);white-space:pre-wrap;word-break:break-word;background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}",
    ".zu-pet3-chat-msg.me{align-self:flex-end;background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}",
    ".zu-pet3-chat-msg.clamp{padding-bottom:calc(var(--zu-ui-sp-3,8px) + 1.4em);overflow:hidden;cursor:zoom-in}",
    "/* 按整行截断（带省略号）：按高度钳会露出被切的半行 */",
    ".zu-pet3-chat-msg.clamp .zu-pet3-chat-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden}",
    ".zu-pet3-chat-src,.zu-pet3-chat-meta,.zu-pet3-chat-expand{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px))}",
    ".zu-pet3-chat-src{align-self:center}",
    ".zu-pet3-chat-meta{margin-bottom:2px}",
    ".zu-pet3-chat-expand{display:block;margin-top:2px;cursor:zoom-in}",
    "/* 折叠时提示贴在气泡右下角（排在正文末尾会被折叠高度切掉）；底色跟气泡走，盖住被切的半行 */",
    ".zu-pet3-chat-msg.clamp .zu-pet3-chat-expand{position:absolute;right:var(--zu-ui-sp-3,8px);bottom:var(--zu-ui-sp-2,6px);margin:0;padding:0 var(--zu-ui-sp-2,6px);background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))}",
    ".zu-pet3-chat-msg.me.clamp .zu-pet3-chat-expand{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}",
    ".zu-pet3-chat-input{flex:0 0 auto;display:flex;align-items:flex-end;gap:var(--zu-ui-sp-2,6px);padding:var(--zu-ui-sp-3,8px);border-top:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}",
    ".zu-pet3-chat-input textarea{flex:1 1 auto;min-width:0;min-height:38px;max-height:140px;resize:none;box-sizing:border-box;overflow-y:auto;border-radius:var(--radius-sm,0.25rem);",
    "background:var(--zu-ui-c-input,var(--color-input,#2b2b2b));color:inherit;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,#ffffff1a));",
    "font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI',sans-serif);font-size:var(--text-ui-base,calc(var(--ui-font-size,14px) + 0px));padding:var(--zu-ui-sp-2,6px) var(--zu-ui-sp-3,8px)}",
    ".zu-pet3-chat-foot{flex:0 0 auto;display:flex;align-items:center;gap:var(--zu-ui-sp-2,6px);padding:0 var(--zu-ui-sp-4,10px) var(--zu-ui-sp-2,6px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499));font-size:var(--text-ui-sm,calc(var(--ui-font-size,14px) - 2px))}",
    ".zu-pet3-chat-status{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".zu-pet3-chat-menu{position:absolute;top:44px;right:8px;display:flex;flex-direction:column;gap:var(--zu-ui-sp-3,8px);padding:var(--zu-ui-sp-3,8px);",
    "background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--radius-md,0.375rem)}",
    ".zu-pet3-chat-menu[hidden]{display:none}",
    ".zu-pet3-chat-menu label{display:flex;align-items:center;justify-content:space-between;gap:var(--zu-ui-sp-3,8px)}",
    ".zu-pet3-chat-menu select{max-width:150px;background:var(--zu-ui-c-input,var(--color-input,#2b2b2b));color:inherit;border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-radius:var(--radius-sm,0.25rem)}",
    ".zu-pet3-chat-btn{flex:0 0 auto;border:none;cursor:pointer;border-radius:var(--radius-sm,0.25rem);padding:var(--zu-ui-sp-2,6px) var(--zu-ui-sp-3,8px);",
    "background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636));color:inherit}",
    ".zu-pet3-chat-btn.primary{background:var(--zu-ui-c-primary,var(--color-primary,#fff));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#000))}",
    ".zu-pet3-chat-btn.ghost{background:transparent;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#d4d4d499))}",
    ".zu-pet3-chat-btn:disabled{opacity:0.5;cursor:default}",
    ".zu-pet3-chat-rs{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;touch-action:none}",
    ".zu-pet3-chat-rs::after{content:\"\";position:absolute;right:4px;bottom:4px;width:7px;height:7px;border-right:2px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));border-bottom:2px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a))}"
  ].join("");

  var st = {
    root: null, styleEl: null, petKey: null, sending: false, disposed: false,
    lastFocus: null, unsubCfg: null, cfg: null, els: null, history: [],
    sessModelFn: null, lastBudget: null, optimistic: null, localShown: null,
    pos: null, size: null, menuOpen: false, menuOutside: null,   // v595：位置 / 大小只在本次运行记住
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

  /* cfg.chat 段（V2 形状：mode/providerId/modelId/historyRounds/outputLimit/dailyLimit；
   * 缺席字段由 zuPetChatBuildSendReq / pickModel 内的默认值兜底）。 */
  function cfgChat() {
    return st.cfg && typeof st.cfg === "object" && st.cfg.chat && typeof st.cfg.chat === "object" && !Array.isArray(st.cfg.chat) ? st.cfg.chat : {};
  }

  /* 模型三态（选择器 UI 在陪伴区；这里只解析配置）：local / fixed / follow（缺省 follow）。 */
  function modelMode() {
    var m = cfgChat().mode;
    return m === "local" || m === "fixed" ? m : "follow";
  }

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

  /* 宠物人格（V2 pets.<key>.personaText/personaPreset；兼容 V1 pets.<key>.persona 字段名）：
   * personaText 只进 AI system，personaPreset 只用于本地语料过滤。 */
  function personaOf(petKey) {
    var p = st.cfg && st.cfg.pets && typeof st.cfg.pets === "object" ? st.cfg.pets[petKey] : null;
    if (!p || typeof p !== "object") return {};
    return {
      persona: typeof p.personaText === "string" ? p.personaText : (typeof p.persona === "string" ? p.persona : ""),
      personaPreset: typeof p.personaPreset === "string" ? p.personaPreset : "",
    };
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

  function inside(node, ancestor) {
    for (var n = node; n; n = n.parentNode) if (n === ancestor) return true;
    return false;
  }

  /* 宠物显示名：原生宠物问舞台的名字表（跟界面语言）；第三方宠物与取不到名字时回「伙伴」 */
  function petName(petKey) {
    var kind = zuPetChatKindOfPetKey(petKey);
    if (kind && typeof zuMascotDisplayName === "function") {
      try { var n = zuMascotDisplayName(kind); if (n) return String(n); } catch (e) { }
    }
    return t("伙伴", "buddy");
  }

  function modelLine() {
    var mode = modelMode();
    if (mode === "local") return t("本地", "Local");
    var m = zuPetChatPickModel(mode, cfgChat(), sessModel());
    if (!m) return t("模型不可用", "Model unavailable");
    return String(m.modelId || "").slice(0, 60);
  }

  function setStatus(text) {
    if (st.els && st.els.status) st.els.status.textContent = text;
  }

  function hasText() {
    return !!(st.els && String(st.els.input.value || "").trim());
  }

  /* 一个动作按钮：回答中是「停止」，否则是「发送」。本地模式不要求聊天能力 caps（T091：
   * 本地聊天永远可用）；AI 模式能力缺失才禁用。 */
  function updateButtons() {
    if (!st.els) return;
    var aiBlocked = modelMode() !== "local" && (!supported().supported || !client());
    st.els.sendBtn.disabled = st.sending ? false : (aiBlocked || !hasText());
    st.els.sendBtn.textContent = st.sending ? t("停止", "Stop") : t("发送", "Send");
    st.els.input.disabled = aiBlocked;
  }

  function updateBudget() {
    if (!st.els || !st.els.budget) return;
    var b = st.lastBudget;
    st.els.budget.textContent = b && modelMode() !== "local" ? t("今日 AI ", "AI today ") + (b.used != null ? b.used : "?") + "/" + (b.limit != null ? b.limit : (b.max != null ? b.max : "?")) : "";
  }

  /* 输入框高度随内容自适应（约 1–6 行，上限与 CSS max-height 一致） */
  function autoGrow() {
    var i = st.els && st.els.input;
    if (!i) return;
    var sh = typeof i.scrollHeight === "number" ? i.scrollHeight : 0;
    i.style.height = sh > 0 ? Math.min(sh, 140) + "px" : "";
  }

  /* source：null（普通 AI 历史）| "local"（本地徽标）| "model"（AI 徽标，带模型名）。 */
  function appendMsg(role, text, at, source, model) {
    if (!st.els || !st.els.hist) return null;
    var me = role === "user";
    var b = elOf("div", "zu-pet3-chat-msg" + (me ? " me" : ""));
    var when = zuPetChatTimeLabel(at);
    b.appendChild(elOf("div", "zu-pet3-chat-meta", (me ? t("我", "You") : petName(st.petKey)) + (when ? " · " + when : "")));
    var txt = String(text == null ? "" : text);
    b.appendChild(elOf("div", "zu-pet3-chat-text", txt));
    var hint = null;
    if (txt.length > 160 || txt.indexOf("\n") >= 0) {
      b.classList.add("clamp");
      hint = elOf("div", "zu-pet3-chat-expand", t("展开 ▾", "Show more ▾"));
      b.appendChild(hint);
    }
    if (hint) b.addEventListener("click", function () {   // 只有长消息可折叠：短气泡点了不该凭空多出折叠底垫
      var on = !b.classList.contains("clamp");
      if (on) b.classList.add("clamp"); else b.classList.remove("clamp");
      hint.textContent = on ? t("展开 ▾", "Show more ▾") : t("收起 ▴", "Show less ▴");
    });
    st.els.hist.appendChild(b);
    if (source === "local") {
      st.els.hist.appendChild(elOf("div", "zu-pet3-chat-src", t("本地台词", "local")));
    } else if (source === "model") {
      st.els.hist.appendChild(elOf("div", "zu-pet3-chat-src", t("AI", "AI") + (model ? " · " + String(model).slice(0, 40) : "")));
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
      appendMsg(m.role === "user" ? "user" : "assistant", m.text, m.at, m.source === "local" ? "local" : (m.source === "model" || !m.source) && m.role !== "user" ? "model" : undefined, m.model);
    }
  }

  function popOptimistic() {
    if (st.optimistic && st.optimistic.parentNode) { try { st.optimistic.parentNode.removeChild(st.optimistic); } catch (e) { } }
    st.optimistic = null;
  }

  /* 渲染端本地兜底（桥缺席且本地模式）：唯一语料选句，零模型零预算，徽标同主链本地路径。 */
  function sendLocalFallback(petKey, text, done) {
    var persona = personaOf(petKey);
    var shown = st.localShown && st.localShown.petKey === petKey ? st.localShown.ids : [];
    var hit = zuPetChatLocalPick({ text: text, lang: lang(), persona: persona.personaPreset, excludeIds: shown.slice(-5), seedText: petKey + "\u241f" + text });
    if (!hit) {
      setStatus(zuPetChatErrorText("unavailable", lang()).text);
      popOptimistic();
      return done && done({ ok: false, error: "unavailable" });
    }
    shown.push(hit.id);
    if (shown.length > 64) shown.splice(0, shown.length - 64);
    st.localShown = { petKey: petKey, ids: shown };
    appendMsg("user", text);   // 兜底路径不经主链乐观泡：这里补用户泡（本地回复同样「只由显式发送产生」）
    appendMsg("assistant", hit.text, null, "local");
    setStatus(t("本地回复（离线）。", "Local reply (offline)."));
    updateButtons();
    return done && done({ ok: true, kind: "local", line: hit });
  }

  /* 单入口发送（specs §5）：只由用户显式点击 / Enter 调用；错误 / 取消回执不改模型选择。 */
  function doSend(petKey, text, done) {
    var v = zuPetChatValidateText(text);
    if (!v.ok) { setStatus(zuPetChatErrorText("invalid", lang()).text); return done && done({ ok: false, error: "invalid" }); }
    var mode = modelMode();
    var cc = cfgChat();
    var persona = personaOf(petKey);
    var built = zuPetChatBuildSendReq({
      petKey: petKey, text: text, mode: mode, cfg: cc, sessModel: sessModel(),
      outputLimit: cc.outputLimit, historyRounds: cc.historyRounds, dailyLimit: cc.dailyLimit,
      persona: persona.persona, personaPreset: persona.personaPreset,
    });
    if (!built.ok) {
      setStatus(zuPetChatErrorText(built.error, lang()).text);
      return done && done({ ok: false, error: built.error });
    }
    /* 本地聊天永远可用：本地模式不要求聊天能力 caps；桥也缺席时走渲染端兜底（仍然零模型）。 */
    if (mode !== "local") {
      var sup = supported();
      if (!sup.supported || !client()) {
        setStatus(t("需完全重启后可用。", "Needs a full restart to be available."));
        return done && done({ ok: false, error: "unavailable" });
      }
    } else if (!client()) {
      return sendLocalFallback(petKey, text, done);
    }
    if (st.sending) return done && done({ ok: false, error: "busy" });
    st.sending = true;
    st.optimistic = appendMsg("user", text);
    setStatus(t("正在回答…", "Thinking…"));
    updateButtons();
    client().request("pet-lib-pc4-chat-send", built.payload, function (res) {
      st.sending = false;
      updateButtons();
      if (res && res.ok === true) {
        /* 成功：乐观用户泡就地保留（即本轮 user 消息）；失败/取消才回滚。
         * 回执不改模型选择（modelMode 只读 cfg）。 */
        st.optimistic = null;
        if (res.kind === "local" && res.line) {
          appendMsg("assistant", res.line.text, null, "local");
          setStatus(t("本地回复。", "Local reply."));
        } else {
          st.lastBudget = res.budget && typeof res.budget === "object" ? res.budget : st.lastBudget;
          appendMsg("assistant", res.reply && res.reply.text, null, "model", res.reply && res.reply.model);
          setStatus(t("已回复。", "Replied."));
          updateBudget();
        }
        done && done(res);
      } else {
        var err = res && typeof res.error === "string" ? res.error : "unavailable";
        if (err !== "invalid") popOptimistic();
        st.lastBudget = res && res.budget && typeof res.budget === "object" ? res.budget : st.lastBudget;
        setStatus(zuPetChatErrorText(err, lang()).text);
        updateBudget();
        done && done(res || { ok: false, error: err });
      }
    }, 70000);
  }

  function loadHistory(petKey, done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    c.request("pet-lib-pc4-chat-history", { petKey: petKey }, function (res) {
      if (res && res.ok === true) {
        st.history = Array.isArray(res.messages) ? res.messages : [];
        st.lastBudget = res.budget && typeof res.budget === "object" ? res.budget : st.lastBudget;
        renderHistory(st.history);
        updateBudget();
      }
      done && done(res || { ok: false, error: "unavailable" });
    }, 15000);
  }

  /* ---------- 几何（v595）---------- */

  function viewport() {
    var vw = ZU_PET_CHAT_DEF_W, vh = ZU_PET_CHAT_DEF_H;
    try { vw = window.innerWidth || 1024; vh = window.innerHeight || 768; } catch (e) { vw = 1024; vh = 768; }
    return { vw: vw, vh: vh };
  }

  /* 当前尺寸：本次运行调过大小就用记住的，否则量 DOM（量不到按默认） */
  function measure() {
    var r = st.root;
    if (st.size) return { w: st.size.w, h: st.size.h };
    return { w: (r && r.offsetWidth) || ZU_PET_CHAT_DEF_W, h: (r && r.offsetHeight) || ZU_PET_CHAT_DEF_H };
  }

  function applySize() {
    if (!st.root || !st.size) return;
    st.root.style.width = Math.round(st.size.w) + "px";
    st.root.style.height = Math.round(st.size.h) + "px";
  }

  function applyPos() {
    if (!st.root || !st.pos) return;
    st.root.style.left = Math.round(st.pos.left) + "px";
    st.root.style.top = Math.round(st.pos.top) + "px";
  }

  /* 放置：本次运行拖过就沿用记住的位置，否则按伙伴位置（放不下换到左侧）或右上角；最后都钳进视口 */
  function place(anchorRect) {
    var vp = viewport(), sz = measure();
    if (!st.pos) {
      var left = vp.vw - sz.w - 12, top = 12;
      if (anchorRect && typeof anchorRect === "object") {
        left = typeof anchorRect.right === "number" ? anchorRect.right + 8 : left;
        top = typeof anchorRect.top === "number" ? anchorRect.top : top;
        if (left + sz.w > vp.vw - 8) left = Math.max(8, (typeof anchorRect.left === "number" ? anchorRect.left : vp.vw) - sz.w - 8);
      }
      st.pos = { left: left, top: top };
    }
    st.pos = zuPetChatFitPos(st.pos.left, st.pos.top, sz.w, sz.h, vp.vw, vp.vh);
    applyPos();
  }

  /* 宿主窗口大小变了（最大化 → 半屏、拖边框）：把记住的大小与位置按新视口收回，否则贴边的浮窗会整个跑到屏幕外、
   * 标题栏也拖不到（隔离实例实测）。监听只在浮窗开着时存在。 */
  function onResize() {
    if (!st.root) return;
    var vp = viewport();
    if (st.size) st.size = zuPetChatFitSize(st.size.w, st.size.h, vp.vw, vp.vh);
    applySize();
    place();
  }
  function watchResize(on) {
    try {
      if (on) window.addEventListener("resize", onResize);
      else window.removeEventListener("resize", onResize);
    } catch (e) { }
  }

  /* 指针拖动：按下时捕获指针，移动 / 抬起只挂在把手自己身上，抬起即摘（不碰 document / window） */
  function dragify(handle, start, move) {
    handle.addEventListener("pointerdown", function (ev) {
      if (!ev || ev.button !== 0 || ev.isPrimary === false) return;
      var tgt = ev.target;
      if (tgt && tgt !== handle && typeof tgt.closest === "function" && tgt.closest("button,select,input,textarea,a")) return;
      var s = start(ev);
      if (s === false) return;
      try { ev.preventDefault(); } catch (e) { }
      try { handle.setPointerCapture(ev.pointerId); } catch (e) { }
      handle.classList.add("zu-pet3-chat-dragging");
      var x0 = ev.clientX, y0 = ev.clientY;
      var onMove = function (e2) { move(s, e2.clientX - x0, e2.clientY - y0); };
      var onUp = function (e2) {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        handle.classList.remove("zu-pet3-chat-dragging");
        try { handle.releasePointerCapture(e2.pointerId); } catch (e) { }
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  }

  /* ---------- 「⋯」菜单 ---------- */

  function closeMenu() {
    if (!st.els || !st.menuOpen) return;
    st.menuOpen = false;
    st.els.menu.hidden = true;
    if (st.menuOutside) { try { document.removeEventListener("pointerdown", st.menuOutside, true); } catch (e) { } st.menuOutside = null; }
  }

  function openMenu() {
    if (!st.els || st.menuOpen) return;
    st.menuOpen = true;
    st.els.menu.hidden = false;
    /* 点菜单外任何位置都收起（含浮窗内）；这个 document 监听只在菜单开着时存在 */
    st.menuOutside = function (ev) {
      var tgt = ev && ev.target;
      if (tgt && (inside(tgt, st.els.menu) || inside(tgt, st.els.moreBtn))) return;   // 「⋯」自己由 click 切换
      closeMenu();
    };
    try { document.addEventListener("pointerdown", st.menuOutside, true); } catch (e) { }
  }

  function toggleMenu() {
    if (st.menuOpen) closeMenu(); else openMenu();
  }

  /* ---------- DOM ---------- */

  function buildDom(petKey) {
    var root = elOf("div", "zu-pet3-chat");
    try { root.style.setProperty("-webkit-app-region", "no-drag"); } catch (e) { }
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", t("和宠物聊天", "Chat with pet"));
    var head = elOf("div", "zu-pet3-chat-head");
    var title = elOf("div", "zu-pet3-chat-title", lang() === "en" ? "Chat with " + petName(petKey) : "和 " + petName(petKey) + " 聊天");
    var modelEl = elOf("div", "zu-pet3-chat-model");
    var moreBtn = elOf("button", "zu-pet3-chat-x", "⋯");
    moreBtn.setAttribute("aria-label", t("更多选项", "More options"));
    moreBtn.setAttribute("aria-haspopup", "true");
    var closeBtn = elOf("button", "zu-pet3-chat-x", "✕");
    closeBtn.setAttribute("aria-label", t("关闭", "Close"));
    head.appendChild(title);
    head.appendChild(modelEl);
    head.appendChild(moreBtn);
    head.appendChild(closeBtn);
    var hist = elOf("div", "zu-pet3-chat-hist");
    var inputRow = elOf("div", "zu-pet3-chat-input");
    var input = document.createElement("textarea");
    input.rows = 1;
    input.placeholder = t("说点什么…", "Say something…");
    input.setAttribute("aria-label", t("聊天输入", "Chat input"));
    var sendBtn = elOf("button", "zu-pet3-chat-btn primary", t("发送", "Send"));
    inputRow.appendChild(input);
    inputRow.appendChild(sendBtn);
    var foot = elOf("div", "zu-pet3-chat-foot");
    var status = elOf("div", "zu-pet3-chat-status", t("Enter 发送 · Shift+Enter 换行", "Enter to send · Shift+Enter for newline"));
    var budget = elOf("div", "zu-pet3-chat-src");
    foot.appendChild(status);
    foot.appendChild(budget);
    /* 「⋯」菜单：历史轮数 / 清理历史（模型三态选择器在陪伴区 UI，见 specs §5 单入口） */
    var menu = elOf("div", "zu-pet3-chat-menu");
    menu.hidden = true;
    var rowRounds = elOf("label");
    rowRounds.appendChild(elOf("span", "", t("历史轮数", "History")));
    var roundsSel = document.createElement("select");
    roundsSel.setAttribute("aria-label", t("历史轮数", "History rounds"));
    var opts = zuPetChatRoundsOptions();
    var curRounds = cfgChat().historyRounds;
    var cur = typeof curRounds === "number" ? curRounds : 6;
    for (var i = 0; i < opts.length; i++) {
      var o = document.createElement("option");
      o.value = String(opts[i]);
      o.textContent = String(opts[i]);
      if (opts[i] === cur) o.selected = true;
      roundsSel.appendChild(o);
    }
    rowRounds.appendChild(roundsSel);
    var clearBtn = elOf("button", "zu-pet3-chat-btn ghost", t("清理历史…", "Clear history…"));
    menu.appendChild(rowRounds);
    menu.appendChild(clearBtn);
    var rsHandle = elOf("div", "zu-pet3-chat-rs");
    root.appendChild(head);
    root.appendChild(hist);
    root.appendChild(inputRow);
    root.appendChild(foot);
    root.appendChild(menu);
    root.appendChild(rsHandle);
    st.els = { root: root, modelEl: modelEl, hist: hist, input: input, sendBtn: sendBtn, roundsSel: roundsSel, budget: budget, status: status,
      head: head, moreBtn: moreBtn, menu: menu, rsHandle: rsHandle };
    modelEl.textContent = modelLine();
    updateButtons();
    updateBudget();
    if (modelMode() !== "local" && (!supported().supported || !client())) {
      setStatus(t("需完全重启后可用。", "Needs a full restart to be available."));
    }

    closeBtn.addEventListener("click", function () { close(); });
    moreBtn.addEventListener("click", function () { toggleMenu(); });
    sendBtn.addEventListener("click", function () {
      if (st.sending) { cancel(); return; }
      var txt = String(input.value || "");
      if (!txt.trim()) return;
      input.value = "";
      autoGrow();
      updateButtons();
      doSend(st.petKey || petKey, txt, null);
    });
    input.addEventListener("input", function () { autoGrow(); updateButtons(); });
    input.addEventListener("keydown", function (ev) {
      if (ev && ev.key === "Enter" && !ev.shiftKey) {
        try { ev.preventDefault(); } catch (e) { }
        var txt = String(input.value || "");
        if (!txt.trim() || st.sending) return;
        input.value = "";
        autoGrow();
        doSend(st.petKey || petKey, txt, null);
      }
    });
    roundsSel.addEventListener("change", function () {
      var v = parseInt(roundsSel.value, 10);
      if (typeof zuPetBhv !== "undefined" && zuPetBhv && typeof zuPetBhv.setCfg === "function") {
        zuPetBhv.setCfg({ "chat.historyRounds": v }, null);
      }
    });
    clearBtn.addEventListener("click", function () { closeMenu(); remove(st.petKey || petKey); });
    root.addEventListener("keydown", function (ev) {
      if (ev && ev.key === "Escape") {
        try { ev.stopPropagation(); } catch (e) { }
        if (st.menuOpen) closeMenu(); else close();   // Esc 先收菜单，菜单没开才关窗
      }
    });
    /* 拖标题栏移动；拖右下角把手改大小（改完位置重新钳制） */
    dragify(head, function () {
      if (!st.root || !st.pos) return false;
      return { left: st.pos.left, top: st.pos.top };
    }, function (s, dx, dy) {
      var vp = viewport(), sz = measure();
      st.pos = zuPetChatFitPos(s.left + dx, s.top + dy, sz.w, sz.h, vp.vw, vp.vh);
      applyPos();
    });
    dragify(rsHandle, function () { return measure(); }, function (s, dx, dy) {
      var vp = viewport();
      st.size = zuPetChatFitSize(s.w + dx, s.h + dy, vp.vw, vp.vh);
      applySize();
      place();
    });
    return root;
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
    ensureStyle();
    st.petKey = petKey;
    try { st.lastFocus = document.activeElement; } catch (e) { st.lastFocus = null; }
    st.root = buildDom(petKey);
    document.body.appendChild(st.root);
    watchResize(true);
    var vp = viewport();
    if (st.size) st.size = zuPetChatFitSize(st.size.w, st.size.h, vp.vw, vp.vh);   // 视口变小后先把记住的大小收回来
    applySize();
    place(anchorRect);
    renderHistory([]);
    loadHistory(petKey);
    try { st.els.input.focus(); } catch (e) { }
    return st.root;
  }

  function close() {
    watchResize(false);
    cancel();
    closeMenu();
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
    c.request("pet-lib-pc4-chat-cancel", {}, function () { }, 15000);
  }

  function send(petKey, text, done) { return doSend(petKey, text, done); }
  function history(petKey, done) { return loadHistory(petKey, done); }

  function remove(petKey, done) {
    var c = client();
    if (!c) return done && done({ ok: false, error: "unavailable" });
    var doIt = function () {
      c.request("pet-lib-pc4-chat-delete", { petKey: petKey }, function (res) {
        if (res && res.ok === true) {
          st.history = [];
          st.localShown = null;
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
    st.localShown = null;
  }

  return {
    status: function () { return { open: isOpen(), sending: st.sending, petKey: st.petKey, supported: supported(), modelMode: modelMode() }; },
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
