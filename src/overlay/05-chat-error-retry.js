  /* ---------- v628 聊天报错自动重试 ----------
   * 会话因供应商速率限制（宿主 chat-error-banner 且 data-error-code="1302"）报错时，在横幅
   * 「展开详情」左侧注入自动重试倒计时 chip（点击=立即重试，v653 改——原「点击取消」语义被
   * 用户当成点了就重发，实报「点了没反应」）；到点把触发报错的原消息重新发送，报错不消失就按
   * 所选间隔循环。默认关（localStorage zusage3.errRetry 仅显式 "1" 开），关闭零足迹：不挂
   * 观察器、不挂定时器、不动 DOM。宿主源码实证：官方重试按钮 onRetry 只在配置读取失败类错误
   * 时传入，限流类错误没有重试入口——本功能补的就是这个空缺。
   * 原文读回（specs §2）：宿主自己的重试也是从会话 store 的 rows.window 取最后一条
   * userInput(realUser) 行按 epilogueStart 截断；本分片走 v521 增强上下文同款只读纪律——scope
   * 取 pane 节点上渲染桥写入的 data-zusage-* 属性，diagnostics 按 topic+registry key 唯一匹配，
   * 至多一次 getState()、finally 幂等 off()；远端会话、引导行、带附件/引用的行、文本取不到
   * 一律 fail-closed 不发送。
   * 发送链 = v625 两阶段（05-quota-auto-resume.js zuQarSend 同款）：官方 E2E 输入桥 setText →
   * MutationObserver 等宿主 React 提交移除发送键 disabled（微任务送达，不受隐藏窗口节流）→
   * 点击前复核会话身份与草稿 → click；deadline 3s 超时清回空草稿（仅当仍是本次写入）。
   * 与限额恢复自动续跑互斥：同 sid 的 zuQarEntries sending 窗口内顺延（typeof 守卫，跨分片
   * 只读）；反向由续跑自己的草稿非空门吸收。
   * 防循环（specs §5）：每会话每小时（滑动窗）最多自动重发 10 次（localStorage 持久，跨热重载
   * 成立）；多窗口发送前 localStorage 认领互斥（限额续跑 v627 同式）；放弃本轮（预算耗尽等）记入
   * 取消表的横幅本体在场时不再武装（换新横幅/消失后解除）。chip 点击不再取消（v653）：点击走
   * zuCerFire 全套门控立即重发；停止自动重试走宿主「关闭错误提示」（横幅消失条目即清理）或 ⚙ 开关。
   * 本分片顶层零副作用（与 05-quota-auto-resume 同纪律）：由 spawnInstance 末尾幂等启动；周期
   * 工作一律 setTimeout 自续约（结算即清句柄并 unref），不新增任何 interval 类定时器
   * （statusRotator 具名切片区段对周期定时器形状有全源计数契约）；换代（stale）后旧链下一拍
   * 自停并断开观察器、移除全部 chip。无 body 级浮层、无样式表，不涉 no-drag 登记。
   * inject-main 与主进程零改动。 */
  var ZU_CER_BANNER_SEL = '[data-testid="chat-error-banner"][data-error-code="1302"]';
  var ZU_CER_INPUT_SEL = '[data-testid="v4-composer-input"]';
  var ZU_CER_STOP_SEL = '[data-testid="v4-stop"]';
  var ZU_CER_SEND_SEL = '[data-testid="v4-composer-send"]';
  var ZU_CER_DETAILS_SEL = '[data-testid="chat-error-details-button"]';
  var ZU_CER_BTN_SEL = 'button[data-slot="button"]';
  var ZU_CER_TICK_MS = 1000;          // chip 逐秒刷新与到点检查（隐藏窗口被节流到约 1 分钟粒度属预期）
  var ZU_CER_DEBOUNCE_MS = 400;       // 横幅出现/消失的观察去抖
  var ZU_CER_SCAN_EVERY = 10;         // 观察器漏拍（如 data-error-code 原地改写触发不到 childList）的 tick 对账周期
  var ZU_CER_BLOCK_DEFER_MS = 60000;  // 门控不过（草稿非空/桥未就绪/生成中/发送超时）的顺延间隔
  var ZU_CER_SEND_WAIT_MS = 3000;     // 写入原文后等宿主启用发送键的上限（v625 同款）
  var ZU_CER_MAX_FIRES = 10;          // 每会话滑动窗内的自动重发上限
  var ZU_CER_BUDGET_WIN = 3600000;    // 滑动窗宽（1 小时）
  var ZU_CER_CLAIM_MS = 10000;        // 多窗口发送认领有效期
  var ZU_CER_LS_PREF = "zusage3.errRetry";
  var ZU_CER_LS_MINS = "zusage3.errRetryMin";
  var ZU_CER_LS_BUDGET = "zusage3.errRetryBudget";
  var ZU_CER_LS_CLAIM = "zusage3.errRetryClaim";
  var ZU_CER_MINS = [1, 3, 5, 10, 15, 30];
  var zuCerT = 0, zuCerDeb = 0, zuCerObs = null, zuCerCount = 0;
  var zuCerBannerCount = 0;           // 上次扫描见到的 1302 横幅数：为 0 且无条目＝完全空闲，观察器记录才允许预过滤
  var zuCerWho = String(Math.random());   // 本页面标识：发送认领据此区分窗口
  var zuCerEntries = [];              // {sid, region, banner, chip, fireAt, text, sending, abort}
  var zuCerCancelled = [];            // {sid, banner}：放弃本轮（预算耗尽等）记表的横幅本体在场期间不再武装

  function zuCerFail() {
    FATAL.cerErr = (FATAL.cerErr || 0) + 1;   // 计数与最近异常串分离（cerErrLast），消费方按数字判读
  }
  function zuCerEnabled() {
    try {
      return typeof localStorage === "object" && localStorage && localStorage.getItem(ZU_CER_LS_PREF) === "1";
    } catch (e) { return false; }
  }
  function zuCerMins() {
    try {
      var v = parseInt(localStorage.getItem(ZU_CER_LS_MINS), 10);
      return ZU_CER_MINS.indexOf(v) >= 0 ? v : 1;
    } catch (e) { return 1; }
  }
  /* ⚙ 行入口：写偏好并即时武装/停火。 */
  function zuCerSetPref(on) {
    try { localStorage.setItem(ZU_CER_LS_PREF, on ? "1" : "0"); } catch (e) { }
    if (on) zuCerBoot(); else zuCerStop();
  }
  function zuCerSetMins(v) {
    var n = parseInt(v, 10);
    if (ZU_CER_MINS.indexOf(n) < 0) n = 1;
    try { localStorage.setItem(ZU_CER_LS_MINS, String(n)); } catch (e) { }
  }
  /* 横幅 → 会话区：向上爬（≤8 层）找第一个包含 composer 输入框的祖先（v603 同式）。 */
  function zuCerRegionOf(banner) {
    try {
      var lvl = banner.parentElement;
      for (var i = 0; lvl && i < 8; i++, lvl = lvl.parentElement) {
        if (typeof lvl.querySelector !== "function") break;
        if (lvl.querySelector(ZU_CER_INPUT_SEL)) return lvl;
      }
    } catch (e) { zuCerFail(); }
    return null;
  }
  function zuCerSidOf(region) {
    try {
      var pane = region.closest ? region.closest("[data-session-id]") : null;
      var sid = pane ? pane.getAttribute("data-session-id") : "";
      return sid ? String(sid) : "";
    } catch (e) { return ""; }
  }
  function zuCerValidSid(sid) { return /^[A-Za-z0-9_-]+$/.test(sid); }
  /* 武装期身份门（specs §1）：pane 在场、sid 合法、工作区路径在位、非远端会话——取不回原文的
   * 形态干脆不武装，不出一个注定到点自弃的倒计时。发送前的门控仍会全部复核（fail-closed 双道）。 */
  function zuCerArmable(region) {
    var pane = null;
    try { pane = region.closest ? region.closest("[data-session-id]") : null; } catch (e) { return false; }
    if (!pane) return false;
    var sid = "";
    try { sid = String(pane.getAttribute("data-session-id") || ""); } catch (e2) { return false; }
    if (!sid || !zuCerValidSid(sid)) return false;
    var wp = "", remote = "";
    try {
      wp = String(pane.getAttribute("data-zusage-workspace-path") || "").trim();
      remote = String(pane.getAttribute("data-zusage-remote-session-id") || "").trim();
    } catch (e3) { return false; }
    if (!wp) return false;
    if (remote && remote !== "__base__") return false;   // 远端会话不支持
    return true;
  }
  /* 会话区里就绪的输入桥（节点 + __zcodeLexicalInputE2E + data-e2e-lexical-bridge="ready"）。 */
  function zuCerBridgeOf(region) {
    if (!region || !region.isConnected) return null;
    var input = null, api = null;
    try { input = region.querySelector(ZU_CER_INPUT_SEL); } catch (e) { return null; }
    try { api = input ? input.__zcodeLexicalInputE2E : null; } catch (e) { }
    var ready = false;
    try { ready = !!(input && api && input.getAttribute("data-e2e-lexical-bridge") === "ready"); } catch (e) { }
    return ready ? api : null;
  }
  /* 几何可见：display:none 残留节点不算在生成（v603 同式；读不到按可见处理，方向安全）。 */
  function zuCerShown(el) {
    try {
      var r = el.getBoundingClientRect();
      return !!(r && r.width > 0 && r.height > 0);
    } catch (e) { return true; }
  }
  /* 原文读回（specs §2）：最后一条真实用户行的文本；任何一环不满足返回 ""，绝不猜测、绝不取
   * 更早的行顶替。 */
  function zuCerFetchText(sid, pane) {
    try {
      if (typeof window === "undefined" || !window ||
          typeof window.__zusageGetExistingConversationStore !== "function" ||
          typeof window.__zusageConversationDiagnostics !== "function") return "";
      var wp = "", ident = "", remote = "";
      if (pane && typeof pane.getAttribute === "function") {
        wp = String(pane.getAttribute("data-zusage-workspace-path") || "").trim();
        ident = String(pane.getAttribute("data-zusage-workspace-identity") || "").trim();
        remote = String(pane.getAttribute("data-zusage-remote-session-id") || "").trim();
      }
      if (!wp) return "";                                  // 身份链不全：fail-closed
      if (remote && remote !== "__base__") return "";      // 远端会话不支持
      var expectedKey = "__base__ " + (ident || wp), matches = 0, sessions, i;
      sessions = window.__zusageConversationDiagnostics();
      sessions = sessions && Array.isArray(sessions.sessions) ? sessions.sessions : [];
      for (i = 0; i < sessions.length; i++) {
        if (sessions[i] && sessions[i].topic === "conversation/" + sid && sessions[i].key === expectedKey) matches++;
      }
      if (matches !== 1) return "";                        // 0 个与 ≥2 个同归歧义（v521 同款）
      var req = { sessionId: sid, workspacePath: wp };
      if (ident) req.workspaceIdentity = ident;
      var store = window.__zusageGetExistingConversationStore(req);
      if (!store) return "";
      try {
        var st = store.getState();
        var snap = st && st.snapshot;
        if (!st || !snap || snap.sessionId !== sid) return "";
        var rows = snap.rows && Array.isArray(snap.rows.window) ? snap.rows.window : [];
        for (i = rows.length - 1; i >= 0; i--) {           // 宿主 findLast 同式：只认最后一条
          var r = rows[i];
          if (!r || r.kind !== "userInput" || r.origin !== "realUser") continue;
          if (r.guided) return "";                         // 表单应答等引导行不自动重发
          if (typeof r.text !== "string") return "";
          if ((Array.isArray(r.attachments) && r.attachments.length) ||
              (Array.isArray(r.conversationQuotes) && r.conversationQuotes.length)) return "";   // 丢附件的重发是降级重试，不做
          var t = r.epilogueStart === undefined ? r.text : r.text.slice(0, r.epilogueStart);
          return String(t).replace(/\s+/g, "") ? t : "";
        }
        return "";
      } finally { try { if (typeof store.off === "function") store.off(); } catch (e2) { } }
    } catch (e) { zuCerFail(); return ""; }
  }
  /* 滑动窗预算（specs §5）：返回该 sid 窗口内的发火时刻（读时剪枝）；记录时整表剪枝落盘。 */
  function zuCerBudgetOf(sid, now) {
    var out = [];
    try {
      var raw = localStorage.getItem(ZU_CER_LS_BUDGET);
      var all = raw ? JSON.parse(raw) : null;
      var arr = all && typeof all === "object" && !Array.isArray(all) && Array.isArray(all[sid]) ? all[sid] : [];
      for (var i = 0; i < arr.length; i++) {
        var t = typeof arr[i] === "number" && isFinite(arr[i]) ? arr[i] : 0;
        if (t && now - t < ZU_CER_BUDGET_WIN) out.push(t);
      }
    } catch (e) { zuCerFail(); }
    return out;
  }
  function zuCerBudgetOk(sid, now) { return zuCerBudgetOf(sid, now).length < ZU_CER_MAX_FIRES; }
  function zuCerBudgetRecord(sid, now) {
    try {
      var raw = localStorage.getItem(ZU_CER_LS_BUDGET);
      var all = raw ? JSON.parse(raw) : null;
      if (!all || typeof all !== "object" || Array.isArray(all)) all = {};
      var arr = Array.isArray(all[sid]) ? all[sid] : [];
      arr.push(now);
      var keep = {}, sid2;
      var pruned = [];
      for (var i = 0; i < arr.length; i++) if (typeof arr[i] === "number" && now - arr[i] < ZU_CER_BUDGET_WIN) pruned.push(arr[i]);
      if (pruned.length) keep[sid] = pruned;   // 当前会话留痕；其它会话只剪枝、无痕即删键，防存储无限膨胀
      for (sid2 in all) {
        if (!Object.prototype.hasOwnProperty.call(all, sid2) || sid2 === sid || !Array.isArray(all[sid2])) continue;
        var keep2 = [];
        for (var j = 0; j < all[sid2].length; j++) if (typeof all[sid2][j] === "number" && now - all[sid2][j] < ZU_CER_BUDGET_WIN) keep2.push(all[sid2][j]);
        if (keep2.length) keep[sid2] = keep2;
      }
      localStorage.setItem(ZU_CER_LS_BUDGET, JSON.stringify(keep));
    } catch (e) { zuCerFail(); }
  }
  /* 多窗口发送认领（限额续跑 v627 同式）：CLAIM_MS 内他窗认领过同一会话则本窗让位。 */
  function zuCerClaim(sid, now) {
    try {
      var raw = localStorage.getItem(ZU_CER_LS_CLAIM);
      var c = raw ? JSON.parse(raw) : null;
      if (c && c.sid === sid && c.who !== zuCerWho && now - c.at < ZU_CER_CLAIM_MS) return false;
      localStorage.setItem(ZU_CER_LS_CLAIM, JSON.stringify({ sid: sid, at: now, who: zuCerWho }));
    } catch (e) { zuCerFail(); }
    return true;
  }
  function zuCerChipLabel(en, now) {
    if (!en.chip) return;
    var left = Math.max(0, en.fireAt - now);
    var mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);
    try { en.chip.textContent = L("重试", "Retry") + " " + mm + ":" + (ss < 10 ? "0" : "") + ss; } catch (e) { zuCerFail(); }
  }
  function zuCerChipAnchor(banner) {
    var anchor = null;
    try { anchor = banner.querySelector(ZU_CER_DETAILS_SEL); } catch (e) { }
    if (!anchor) { try { anchor = banner.querySelector(ZU_CER_BTN_SEL); } catch (e2) { } }
    return anchor;
  }
  /* 倒计时 chip：复刻宿主 secondary sm 视格（v132 先例——复用宿主同页 Tailwind utility，不引入
   * 新颜色字面量）；计时数字 tabular-nums 防抖宽。点击=立即重试（v653）：走 zuCerFire 全套门控
   * （预算/草稿/生成中/认领），发送在途忽略。 */
  function zuCerMakeChip(en) {
    if (typeof document === "undefined" || !document || typeof document.createElement !== "function") return null;
    var chip = null;
    try { chip = document.createElement("button"); } catch (e) { zuCerFail(); return null; }
    try {
      chip.type = "button";
      chip.className = "zu-errrt group/button inline-flex items-center justify-center rounded-md h-6 gap-1 px-2 select-none whitespace-nowrap border border-transparent bg-secondary text-foreground hover:bg-secondary/80 text-ui-base shrink-0";
      chip.setAttribute("data-zusage-err-retry", "1");
      chip.setAttribute("aria-label", L("自动重试倒计时；点击立即重试", "Auto-retry countdown; click to retry now"));
      chip.style.cssText = "font-variant-numeric:tabular-nums;flex:0 0 auto;cursor:pointer;";
      if (typeof chip.addEventListener === "function") {
        chip.addEventListener("click", function (ev) {
          try { if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation(); } catch (eC) { }
          if (stale() || !zuCerEnabled()) { zuCerStop(); return; }   // 换代/已关闭：与 tick 同款停火，残余 chip 不再触发发送
          if (en.sending) return;   // 发送在途：check 链自会收尾，不重复触发
          var now = Date.now();
          try { zuCerFire(en, now); } catch (eF) {   // 与 tick 同款兜底：门控异常顺延 60s 不丢条目
            zuCerFail();
            en.fireAt = now + ZU_CER_BLOCK_DEFER_MS;
          }
          if (zuCerEntries.indexOf(en) >= 0) zuCerChipLabel(en, Date.now());
        });
      }
    } catch (eS) { zuCerFail(); }
    en.chip = chip;
    return chip;
  }
  /* chip 原位保活：父节点不在横幅内或不紧跟锚点（React 重渲染挤位）即重插。 */
  function zuCerEnsureChip(en) {
    var banner = en.banner;
    if (!banner || !banner.isConnected) return;
    if (!en.chip && !zuCerMakeChip(en)) return;
    var ok = false;
    try { ok = !!(en.chip.isConnected && en.chip.parentElement === banner); } catch (e) { }
    if (ok) {
      var anchor0 = zuCerChipAnchor(banner);
      if (anchor0 && anchor0.parentElement === banner) {   // 锚点不在横幅直接层时已挂载即在位：逐拍移动会自激 body 观察器
        try { ok = en.chip.nextElementSibling === anchor0; } catch (e2) { ok = false; }
      }
    }
    if (ok) return;
    try {
      var anchor = zuCerChipAnchor(banner);
      if (anchor && anchor.parentElement === banner) banner.insertBefore(en.chip, anchor);
      else banner.appendChild(en.chip);
    } catch (e3) { zuCerFail(); }
  }
  function zuCerRemoveChip(en) {
    if (!en.chip) return;
    try { if (en.chip.parentNode) en.chip.parentNode.removeChild(en.chip); } catch (e) { zuCerFail(); }
    en.chip = null;
  }
  function zuCerDrop(en) {   // 从列表移除条目并中止在途发送等待；chip 去留由调用方决定
    var i = zuCerEntries.indexOf(en);
    if (i >= 0) zuCerEntries.splice(i, 1);
    if (en.sending && typeof en.abort === "function") { try { en.abort(); } catch (e) { zuCerFail(); } }
    en.sending = false; en.abort = null;
  }
  function zuCerCancel(en, memo) {   // 放弃本轮（预算耗尽等/清理）：条目 + chip。memo=true 时横幅本体记入取消表防同张横幅立即再武装；
    zuCerDrop(en);                   // memo=false（扫描 miss 的清理路径）不记表——瞬时 DOM 缺失（属性改写/身份暂缺）恢复后仍可再武装
    if (memo !== false && en.banner && en.banner.isConnected) {
      zuCerCancelled.push({ sid: en.sid, banner: en.banner });
      if (zuCerCancelled.length > 8) zuCerCancelled.splice(0, zuCerCancelled.length - 8);
    }
    zuCerRemoveChip(en);
  }
  function zuCerMayArm(sid, banner) {
    for (var i = zuCerCancelled.length - 1; i >= 0; i--) {
      var c = zuCerCancelled[i];
      if (!c.banner || !c.banner.isConnected) { zuCerCancelled.splice(i, 1); continue; }   // 横幅消失即解除
      if (c.sid === sid && c.banner === banner) return false;
    }
    return true;
  }
  function zuCerSameDraft(cur, text) {
    return String(cur || "").replace(/\s+/g, "") === String(text || "").replace(/\s+/g, "");
  }
  /* 两阶段发送（v625 同款，specs §4）。结算后断观察器、清定时器；除「已点击」外一律把草稿
   * 清回空（仅当仍是本次写入——justWrote：宿主 Lexical 写入延迟生效，紧跟写入的同步收尾里
   * 读到旧值不是用户改动），不留残迹、不误发。发成记预算并把下一轮排在发送时刻 + 间隔
   * （「每隔 N 分钟」语义）；没发成顺延 60s，条目保留。 */
  function zuCerSend(en, region, api) {
    var text = en.text, fin = false, obs = null, timer = 0, justWrote = false;
    function end(st) {   // st："fired"=已点击；""=未发成
      if (fin) return;
      fin = true;
      if (obs) { try { obs.disconnect(); } catch (e) { } }
      if (timer) { try { clearTimeout(timer); } catch (e2) { } }
      obs = null; timer = 0;
      en.sending = false; en.abort = null;
      if (st === "fired") {
        var now = Date.now();
        zuCerBudgetRecord(en.sid, now);
        en.fireAt = now + zuCerMins() * 60000;
        zuCerChipLabel(en, now);
        return;
      }
      var cur = "";
      try { cur = api.getText(); } catch (e3) { zuCerFail(); }
      if (zuCerSameDraft(cur, text) || (justWrote && !String(cur || "").replace(/\s+/g, ""))) { try { api.setText(""); } catch (e4) { zuCerFail(); } }
      en.fireAt = Date.now() + ZU_CER_BLOCK_DEFER_MS;
    }
    function check() {
      if (fin) return;
      var send = null;
      try { send = region.isConnected ? region.querySelector(ZU_CER_SEND_SEL) : null; } catch (e) { zuCerFail(); }
      if (stale() || !zuCerEnabled()) { end(""); return; }   // 换代/已关闭：本代不发
      if (!send) { end(""); return; }                        // 发送键被 v4-stop 顶替（用户手动发送）或会话区销毁
      if (send.disabled) return;                             // 宿主尚未启用：继续等
      var cur = "";
      try { cur = api.getText(); } catch (e2) { end(""); return; }
      var pane = null;
      try { pane = region.closest ? region.closest("[data-session-id]") : null; } catch (eP) { }
      if (!region.isConnected || !pane || pane.getAttribute("data-session-id") !== en.sid || !zuCerSameDraft(cur, text)) { end(""); return; }   // 点击前复核
      try { send.click(); end("fired"); } catch (e5) {
        FATAL.cerErr = (FATAL.cerErr || 0) + 1;
        FATAL.cerErrLast = String((e5 && e5.stack) || e5);
        end("");
      }
    }
    en.sending = true;
    en.abort = function () { end(""); };
    justWrote = true;
    try { api.setText(text); } catch (eW) {
      justWrote = false;
      FATAL.cerErr = (FATAL.cerErr || 0) + 1;
      FATAL.cerErrLast = String((eW && eW.stack) || eW);
      en.sending = false; en.abort = null;
      en.fireAt = Date.now() + ZU_CER_BLOCK_DEFER_MS;
      return;
    }
    check();   // 宿主已同步翻为可用时立即发送（真机上 React 异步提交，通常仍见 disabled）
    justWrote = false;
    if (fin) return;
    try {
      obs = new MutationObserver(check);
      obs.observe(region, { attributes: true, attributeFilter: ["disabled"], childList: true, subtree: true });
    } catch (eO) { obs = null; zuCerFail(); }
    timer = setTimeout(function () { timer = 0; end(""); }, ZU_CER_SEND_WAIT_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
  }
  /* 到点处理（specs §4）：门控全过后两阶段发送。软门控不过顺延 60s（条目保留、chip 继续倒
   * 计时）；认领失败/预算耗尽/原文取不回/会话已换则放弃本轮（条目 + chip 移除；认领失败不记
   * 取消表、其余记表——同张横幅在场期间不再武装，换新横幅后按预算重新武装）。 */
  function zuCerFire(en, now) {
    try {
      if (typeof zuQarEntries !== "undefined" && zuQarEntries && zuQarEntries.length) {   // 限额续跑在途：不同拍写同一输入框
        for (var k = 0; k < zuQarEntries.length; k++) {
          var q = zuQarEntries[k];
          if (q && q.sid === en.sid && q.sending) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }
        }
      }
    } catch (eG) { }
    if (!zuCerBudgetOk(en.sid, now)) { zuCerCancel(en); return; }
    var region = en.region && en.region.isConnected ? en.region : null;
    var banner = en.banner && en.banner.isConnected ? en.banner : null;
    if (!region || !banner) { zuCerCancel(en); return; }
    var pane = null;
    try { pane = region.closest ? region.closest("[data-session-id]") : null; } catch (e) { }
    if (!pane || pane.getAttribute("data-session-id") !== en.sid) { zuCerCancel(en); return; }
    var api = zuCerBridgeOf(region);
    if (!api) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }
    var stop = null;
    try { stop = region.querySelector(ZU_CER_STOP_SEL); } catch (e2) { }
    if (stop && stop.isConnected && zuCerShown(stop)) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }   // 生成中：不打断
    var send = null;
    try { send = region.querySelector(ZU_CER_SEND_SEL); } catch (e3) { }
    if (!send) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }
    var draft = "";
    try { draft = String(api.getText() || ""); } catch (e4) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }
    if (draft.replace(/\s+/g, "")) { en.fireAt = now + ZU_CER_BLOCK_DEFER_MS; return; }   // 草稿非空：绝不覆盖
    if (!en.text) en.text = zuCerFetchText(en.sid, pane);
    if (!en.text) { zuCerCancel(en); return; }
    if (!zuCerClaim(en.sid, now)) { zuCerCancel(en, false); return; }   // 认领放最后：门控顺延的窗口不占认领、不挡他窗当轮；他窗在办不记取消表（他窗失败时本窗下次扫描可接手）
    zuCerSend(en, region, api);
    /* SnowFX 4.1 · F10：自动重试真的发出去了——给雪景一个 retry 事件（只是本模块自己的状态，不读文本、不新增宿主 DOM 观测）。 */
    try { if (typeof zuThemeSession !== "undefined" && zuThemeSession && typeof zuThemeSession.themeEvent === "function") zuThemeSession.themeEvent("retry"); } catch (eT) { }
  }
  /* 扫描：横幅在场且 region+sid 可解析的会话武装（去重、改横幅刷新引用、chip 原位保活）；
   * 取消表里的横幅（预算耗尽等放弃路径）不武装；横幅不再匹配选择器的条目清理（错误换了/
   * 横幅没了/会话切走）。 */
  function zuCerScan() {
    if (!zuCerEnabled()) return;   // 关闭态自守卫：观察器缺席时本函数也不会被调度，直调亦零足迹
    var now = Date.now(), seen = [], i, j;
    var banners = null;
    try { banners = document.querySelectorAll(ZU_CER_BANNER_SEL); } catch (e) { }
    var list = banners ? banners : [];
    if (banners) zuCerBannerCount = list.length;
    for (i = 0; i < list.length; i++) {
      var region = zuCerRegionOf(list[i]);
      if (!region) continue;
      var sid = zuCerSidOf(region);
      if (!sid || !zuCerValidSid(sid)) continue;   // fail-closed：无法核对会话身份不武装
      if (!zuCerArmable(region)) continue;         // pane 缺席/远端/无工作区身份：不出注定落空的倒计时
      seen.push(sid);
      var hit = null;
      for (j = 0; j < zuCerEntries.length; j++) if (zuCerEntries[j].sid === sid) { hit = zuCerEntries[j]; break; }
      if (hit) {   // 同会话条目存续：横幅可能被 React 换新节点——刷新引用，倒计时锚定发送节奏不变
        hit.region = region; hit.banner = list[i];
        zuCerEnsureChip(hit);
        zuCerChipLabel(hit, now);
        continue;
      }
      if (!zuCerBudgetOk(sid, now)) continue;   // 预算耗尽：静默不武装
      if (!zuCerMayArm(sid, list[i])) continue;   // 取消表里的横幅本体还在场（放弃路径）
      var en = { sid: sid, region: region, banner: list[i], chip: null, fireAt: now + zuCerMins() * 60000, text: "", sending: false, abort: null };
      zuCerEntries.push(en);
      zuCerEnsureChip(en);
      zuCerChipLabel(en, now);
    }
    for (i = zuCerEntries.length - 1; i >= 0; i--) {
      if (seen.indexOf(zuCerEntries[i].sid) < 0) zuCerCancel(zuCerEntries[i], false);   // miss 清理不毒化取消表
    }
    zuCerArm();   // 武装了新条目：把 tick 链点起来（空表时是熄火无操作）
  }
  /* 到期处理：tick 对账 + 逐条倒计时/到点。发送进行中的条目由 zuCerSend 的 check 链异步收尾。 */
  function zuCerTick() {
    zuCerT = 0;
    if (stale() || !zuCerEnabled()) { zuCerStop(); return; }
    var now = Date.now();
    zuCerCount = (zuCerCount + 1) % ZU_CER_SCAN_EVERY;
    if (zuCerCount === 0) { try { zuCerScan(); } catch (eS) { zuCerFail(); } }   // 观察器漏拍的对账
    for (var i = zuCerEntries.length - 1; i >= 0; i--) {
      var en = zuCerEntries[i];
      if (en.sending) continue;
      if (!en.banner || !en.banner.isConnected) { zuCerCancel(en); continue; }
      zuCerEnsureChip(en);
      if (now >= en.fireAt) {
        try { zuCerFire(en, now); } catch (eF) {
          zuCerFail();
          en.fireAt = now + ZU_CER_BLOCK_DEFER_MS;
        }
      }
      if (zuCerEntries.indexOf(en) >= 0) zuCerChipLabel(en, now);
    }
    zuCerArm();
  }
  function zuCerArm() {
    if (zuCerEntries.length === 0) return;   // 无条目不空转：链自然熄火，扫描再武装
    if (zuCerT || typeof setTimeout !== "function") return;
    zuCerT = setTimeout(zuCerTick, ZU_CER_TICK_MS);
    if (zuCerT && typeof zuCerT.unref === "function") zuCerT.unref();
  }
  /* 观察器记录预过滤：只在完全空闲（无条目、上次扫描没见到 1302 横幅）时丢弃可以证明无关的记录——此时
     zuCerScan 本就什么都不做（「每 10 拍强制重扫」的 tick 链只在有条目时才点着）。横幅在场或有条目时任何
     记录都相关（条目清理靠「横幅不再匹配选择器」）。相关＝增删的节点是或含报错横幅（任意错误码：之后原地
     改成 1302 时属性记录会再到）、横幅本体上的 data-error-code 属性记录、记录目标在横幅内；形状不全或空的
     记录按相关处理（沿原路径对账）。 */
  function zuCerNodeIsBanner(n) {
    return !!n && n.nodeType === 1 && typeof n.getAttribute === "function" && n.getAttribute("data-testid") === "chat-error-banner";
  }
  function zuCerNodeHasBanner(n) {
    return zuCerNodeIsBanner(n) || (!!n && n.nodeType === 1 && !!n.querySelector('[data-testid="chat-error-banner"]'));
  }
  function zuCerBatchRelevant(records) {
    var i, r, k, nodes;
    if (zuCerEntries.length || zuCerBannerCount || !records.length) return true;
    try {
      for (i = 0; i < records.length; i++) {
        r = records[i];
        if (r.type === "attributes") { if (zuCerNodeIsBanner(r.target)) return true; continue; }
        if (r.target && r.target.closest && r.target.closest('[data-testid="chat-error-banner"]')) return true;
        nodes = r.addedNodes;
        if (!nodes || !r.removedNodes) return true;
        for (k = 0; k < nodes.length; k++) if (zuCerNodeHasBanner(nodes[k])) return true;
        nodes = r.removedNodes;
        for (k = 0; k < nodes.length; k++) if (zuCerNodeHasBanner(nodes[k])) return true;
      }
    } catch (e) { return true; }
    return false;
  }
  function zuCerScanDebounced(records) {
    if (records && !zuCerBatchRelevant(records)) return;
    if (zuCerDeb || typeof setTimeout !== "function") return;
    zuCerDeb = setTimeout(function () {
      zuCerDeb = 0;
      if (stale() || !zuCerEnabled()) return;
      try { zuCerScan(); } catch (e) { zuCerFail(); }
    }, ZU_CER_DEBOUNCE_MS);
    if (zuCerDeb && typeof zuCerDeb.unref === "function") zuCerDeb.unref();
  }
  function zuCerStop() {
    if (zuCerT) { try { clearTimeout(zuCerT); } catch (e) { } }
    if (zuCerDeb) { try { clearTimeout(zuCerDeb); } catch (e2) { } }
    zuCerT = 0; zuCerDeb = 0;
    if (zuCerObs) { try { zuCerObs.disconnect(); } catch (e3) { } }
    zuCerObs = null;
    for (var i = zuCerEntries.length - 1; i >= 0; i--) {   // 在途发送等待立即中止（清回空草稿）；全部 chip 移除
      var en = zuCerEntries[i];
      if (en.sending && typeof en.abort === "function") { try { en.abort(); } catch (e4) { zuCerFail(); } }
      zuCerRemoveChip(en);
    }
    zuCerEntries = [];
    zuCerCancelled = [];
  }
  /* 启动（spawnInstance 末尾调用，幂等）：关→零足迹直接退；开→挂观察器、首扫、武装。 */
  function zuCerBoot() {
    if (typeof mobileMode !== "undefined" && mobileMode) return;
    if (!zuCerEnabled()) return;
    if (zuCerObs) { try { zuCerScan(); } catch (e) { zuCerFail(); } return; }
    if (typeof MutationObserver !== "function") return;
    try {
      /* childList 管横幅挂/卸；data-error-code 属性管宿主原地改写错误码（换错误即停止倒计时） */
      zuCerObs = new MutationObserver(zuCerScanDebounced);
      zuCerObs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-error-code"] });
    } catch (e2) { zuCerObs = null; zuCerFail(); return; }
    try { zuCerScan(); } catch (e3) { zuCerFail(); }
    zuCerArm();
  }
