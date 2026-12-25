/* ---------------------------------------------------------------------------
 * 05-pet-ui-companion.js（PC4 四区·陪伴）——陪伴区面板（D5 陪伴行 + 交互细节）。
 * 内容：四预设卡（profile-patches.json 字段逐字，点击=一次原子 patch；选中态按当前字段精确
 * 推导，匹配不上显示「自定义」）、当前效果摘要、工作五档单选择器、闲聊 off/normal/lively/
 * custom（custom 显示 2..120 分钟滑杆，窗口 n..n+3）、梗模式（manual 说明不自动读取宿主
 * 文本）、任务文本授权（只本地分类/不上传/撤权立即失效）、四关怀（总开关关时细项 disabled
 * 保留值；深夜例外每夜至多一次）、睡眠/梦话（梦话 off 仍可选默认睡姿）、免打扰（起止相同
 * 提示无效且暂不提交）、额度提醒与系统通知细项。
 * 全部写入走 hub（05-pet-center-ui 提供）→ 05-pet-config-core 的 CAS 管道；本分片不自己拼
 * 装写路径、不直接碰客户端接缝。本分片零内联颜色与零样式注入——样式类复用 06 分片的
 * .zu-pet3-* 与 .zu-settings-card 既有规则（宿主颜色一律语义 Token 包装，由 hub 注入层负责）。
 * 顶层零副作用：只 var/function。
 * ------------------------------------------------------------------------- */

var zuPetCompanion = (function () {
  var st = { root: null, hub: null, busy: false, hint: "" };

  function t(zh, en) {
    try { if (typeof L === "function") return L(zh, en); } catch (e) { }
    return zh;
  }
  function escHtml(v) {
    return typeof petLibEsc === "function" ? petLibEsc(v, { gt: true }) : String(v == null ? "" : v);
  }

  /* ---------- 文案表 ---------- */
  var LBL = {
    workMode: { chatty: ["话多", "Chatty"], quiet: ["安静", "Quiet"], status: ["仅状态", "Status only"], animation: ["仅动画", "Animation only"], off: ["关闭", "Off"] },
    idleMode: { off: ["关闭", "Off"], normal: ["普通（5–8 分钟）", "Normal (5–8 min)"], lively: ["活泼（3–7 分钟）", "Lively (3–7 min)"], custom: ["自定义", "Custom"] },
    memeMode: { enabled: ["自动", "Auto"], manual: ["仅手动", "Manual only"], off: ["关闭", "Off"] },
    dreamMode: { off: ["关闭", "Off"], normal: ["普通", "Normal"], low: ["低频", "Low"] },
    pose: { random: ["随机", "Random"], crouch: ["蹲睡", "Crouch"], prone: ["趴睡", "Prone"] },
    source: { follow: ["跟随主显源", "Follow primary"], fixed: ["固定来源", "Fixed source"] },
  };
  function lbl(group, v) {
    var g = LBL[group];
    var e = g && Object.prototype.hasOwnProperty.call(g, v) ? g[v] : null;
    return e ? t(e[0], e[1]) : String(v == null ? "" : v);
  }

  var PRESETS = [
    { id: "daily", zh: "日常", en: "Daily", note: ["话多闲聊 · 梗自动 · 关怀开 · 会做梦", "Chatty · memes on · care on · dreams on"] },
    { id: "focus", zh: "专注", en: "Focus", note: ["安静工作 · 不闲聊 · 梗手动 · 不做梦", "Quiet work · no idle chat · manual memes · no dreams"] },
    { id: "fun", zh: "欢乐", en: "Fun", note: ["活泼闲聊 · 梗自动 · 关怀开 · 会做梦", "Lively chat · memes on · care on · dreams on"] },
    { id: "silent", zh: "静默", en: "Silent", note: ["只有动画 · 不闲聊 · 关怀关 · 不做梦", "Animation only · no chat · care off · no dreams"] },
  ];

  /* ---------- HTML（静态骨架；文案随语言重建——hub 重建时重新生成） ---------- */
  function selHtml(cls, path, group, title) {
    var h = '<select class="' + cls + '" data-cfg="' + escHtml(path) + '" aria-label="' + escHtml(title) + '">';
    var keys = Object.keys(LBL[group] || {});
    for (var i = 0; i < keys.length; i++) h += '<option value="' + escHtml(keys[i]) + '">' + escHtml(lbl(group, keys[i])) + '</option>';
    return h + '</select>';
  }
  function rowChk(path, title, note, extraCls) {
    return '<label class="zu-pet3-row ' + (extraCls || "") + '"><input type="checkbox" class="zu-pet3-chk" data-cfg="' + escHtml(path) +
      '" aria-label="' + escHtml(title) + '"><span>' + escHtml(title) + (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span></label>";
  }
  function rowSel(path, group, title, note) {
    return '<label class="zu-pet3-row"><span>' + escHtml(title) + (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span>" +
      selHtml("zu-pet3-sel", path, group, title) + "</label>";
  }
  function rowRange(path, title, note, min, max) {
    return '<label class="zu-pet3-row"><input type="range" class="zu-pet3-range" data-cfg="' + escHtml(path) + '" min="' + min + '" max="' + max +
      '" step="1" aria-label="' + escHtml(title) + '"><span class="zu-pet3-t"><b class="zu-pet3-val"></b>' + escHtml(title) +
      (note ? "<em>" + escHtml(note) + "</em>" : "") + "</span></label>";
  }
  function hmSelect(path) {
    var h = '<select class="zu-pet3-sel" data-cfg="' + escHtml(path) + '" aria-label="' + escHtml(t("免打扰时间", "Do-not-disturb time")) + '">';
    for (var h24 = 0; h24 < 24; h24++) {
      for (var m60 = 0; m60 < 60; m60 += 15) {
        var v = (h24 < 10 ? "0" + h24 : "" + h24) + ":" + (m60 === 0 ? "00" : "" + m60);
        h += '<option value="' + v + '">' + v + "</option>";
      }
    }
    return h + "</select>";
  }

  function markupHtml() {
    /* 预设卡（边框 + ✓ 图标 + 文字三重表示选择态；aria-pressed 由 sync 按字段推导） */
    var presets = '<div class="zu-pc3-presets" role="group" aria-label="' + escHtml(t("陪伴预设", "Companion presets")) + '">';
    for (var i = 0; i < PRESETS.length; i++) {
      var p = PRESETS[i];
      presets += '<button type="button" class="zu-pc3-preset" data-preset="' + p.id + '" aria-pressed="false">' +
        '<span class="zu-pc3-pmark" aria-hidden="true">✓</span><span class="zu-pc3-pname">' + escHtml(t(p.zh, p.en)) + "</span>" +
        '<span class="zu-pc3-pnote">' + escHtml(t(p.note[0], p.note[1])) + "</span></button>";
    }
    presets += '</div><div class="zu-pc3-sub" role="status"><span class="zu-pc3-summary"></span><span class="zu-pc3-custom" hidden>' +
      escHtml(t("自定义（未完全匹配任何预设）", "Custom (does not fully match a preset)")) + "</span>" +
      '<span class="zu-pet3-hint zu-pc3-hint" role="status"></span></div>';
    var h = '<div class="zu-pc3">' ;
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("陪伴预设", "Companion presets")) + "</strong></div>" +
      presets + '<div class="zu-pc3-busy" role="status" hidden>' + escHtml(t("保存中…", "Saving…")) + "</div></div>";
    /* 工作与闲聊 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("工作与闲聊", "Work & idle chat")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowSel("companion.workMode", "workMode", t("工作模式", "Work mode"),
        t("状态标签与装饰附句分开：仅状态/仅动画/关闭不显示工作气泡，但任务进度仍被感知。", "Status labels and flavor lines are separate: status/animation/off show no work bubbles, tasks are still sensed.")) +
      rowSel("companion.idleMode", "idleMode", t("闲聊", "Idle chat")) +
      rowRange("companion.customMin", t("自定义间隔（分钟）", "Custom interval (min)"), t("实际窗口为 n 到 n+3 分钟。", "Actual window is n to n+3 minutes."), 2, 120) +
      '<div class="zu-pc3-custnote zu-pet3-hint" hidden>' + escHtml(t("选「自定义」后按下方分钟数生效。", "Applies once you pick Custom with the minutes below.")) + "</div>" +
      rowSel("companion.memeMode", "memeMode", t("梗模式", "Meme mode"),
        t("「仅手动」不自动读取宿主文本，只响应你在聊天里显式触发的梗。", "Manual never reads host text on its own; memes trigger only when you explicitly say them.")) +
      rowChk("privacy.localTaskText", t("任务文本本地分类授权", "Local task-text consent"),
        t("只在本地对任务状态做关键词分类（工作气泡/梗匹配/关怀），不读取思考与回复正文，不上传任何文本；撤销后立即失效。", "Classifies task status locally (work bubbles / meme match / care). Never reads reasoning or reply bodies, uploads nothing; takes effect immediately on revoke.")) +
      "</div></div>";
    /* 四关怀 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("关怀", "Care")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("care.enabled", t("关怀总开关", "Care master"), t("关闭后四类关怀都不再主动出现（下方细项保留原值）。", "When off, none of the four care items appear (values below are kept).")) +
      '<div class="zu-pc3-care-sub">' +
      rowChk("care.sedentary", t("久坐提醒", "Sedentary"), "", "zu-pc3-dep") +
      rowChk("care.stalled", t("卡住安抚", "Stalled"), "", "zu-pc3-dep") +
      rowChk("care.returnGreeting", t("回归问候", "Return greeting"), t("离开一段时间回来时的问候只在这里开关。", "The welcome-back greeting is toggled only here."), "zu-pc3-dep") +
      rowChk("care.lateNight", t("深夜例外", "Late-night"), t("免打扰深夜时段也允许，每夜至多一次。", "Allowed inside night hours; at most once per night."), "zu-pc3-dep") +
      "</div></div></div>";
    /* 睡眠与梦话 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("睡眠与梦话", "Sleep & dreams")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("sleep.autoDoze", t("自动打盹", "Auto doze"), t("任务空闲且两分钟无活动时入睡。", "Dozes off after 2 idle minutes with no active task.")) +
      rowSel("sleep.dreamMode", "dreamMode", t("梦话", "Dream talk")) +
      rowSel("sleep.defaultPose", "pose", t("默认睡姿", "Default sleep pose"),
        t("与梦话独立：梦话关闭时睡姿仍然生效。", "Independent of dream talk: applies even when dream talk is off.")) +
      "</div></div>";
    /* 免打扰 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("免打扰", "Do not disturb")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("quietHours.enabled", t("免打扰", "Do not disturb"), t("时段内静默（深夜关怀例外另见上方）。", "Quiet during the window (see the late-night care exception above).")) +
      '<div class="zu-pet3-row zu-pc3-dndrow"><span>' + escHtml(t("起止", "Window")) + "</span>" +
      /* v760：两个时间下拉原被一个无样式的 span（zu-pc3-dndpair）包着，被 06 的通用 span 规则压成 grid
         （各占一行、拉到半行宽）且套不上 .zu-pet3-row>select 的外观；去掉包装回到行的直接子位（样式见 hub 注入层）。 */
      hmSelect("quietHours.start") + '<span class="zu-pc3-dndsep" aria-hidden="true">–</span>' + hmSelect("quietHours.end") + "</div>" +
      '<div class="zu-pc3-dndnote zu-pet3-hint" hidden>' + escHtml(t("起止相同不构成有效时段，请调整后再保存。", "Start and end can't be equal; adjust before saving.")) + "</div>" +
      "</div></div>";
    /* 额度与系统通知 */
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("额度提醒", "Balance alerts")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("balance.enabled", t("余额变化提醒", "Balance change alerts"), t("额度跨档时由伙伴提醒（不改额度来源）。", "Pets alert on quota tier changes (source unchanged).")) +
      rowSel("balance.sourceMode", "source", t("额度来源", "Quota source")) +
      '<label class="zu-pet3-row zu-pc3-fixrow"><span>' + escHtml(t("固定来源键", "Fixed source key")) + "</span>" +
      '<input type="text" class="zu-pet3-text" data-cfg="balance.fixedSourceKey" spellcheck="false" aria-label="' + escHtml(t("固定来源键", "Fixed source key")) + '"></label>' +
      rowRange("balance.lowThreshold", t("低余额阈值", "Low-balance threshold"), t("低于该百分比（1–95）按低余额处理。", "Percent (1–95) treated as low balance."), 1, 95) +
      rowRange("balance.cooldownMin", t("提醒冷却（分钟）", "Cooldown (min)"), "", 5, 240) +
      "</div></div>";
    h += '<div class="zu-settings-card zu-pet3-scard"><div class="zu-pet3-sec"><strong>' + escHtml(t("系统通知", "System notifications")) + "</strong></div><div class=\"zu-pet3-rows\">" +
      rowChk("notifications.enabled", t("系统通知", "System notifications"), t("任务完成/等待/异常时发系统通知，默认关。", "OS notifications for tasks; off by default.")) +
      '<div class="zu-pc3-notify-sub">' +
      rowChk("notifications.whenFocused", t("聚焦时也通知", "Notify when focused"), "", "zu-pc3-dep") +
      rowChk("notifications.completion", t("完成", "Completion"), "", "zu-pc3-dep") +
      rowChk("notifications.goal", t("Goal 状态", "Goal"), "", "zu-pc3-dep") +
      rowChk("notifications.waiting", t("等待确认", "Waiting"), "", "zu-pc3-dep") +
      rowChk("notifications.error", t("出错", "Error"), "", "zu-pc3-dep") +
      rowChk("notifications.exhausted", t("额度耗尽", "Quota exhausted"), "", "zu-pc3-dep") +
      "</div></div></div>";
    h += "</div>";
    return h;
  }

  /* ---------- 生效视图（doc + 意图）与派生 ---------- */
  function effDoc(hub) {
    var doc = hub && typeof hub.doc === "function" ? hub.doc() : null;
    var base = typeof pc4CfgClone === "function" ? pc4CfgClone(doc || PC4_CFG_DEFAULTS) : {};
    var draft = hub && typeof hub.draft === "function" ? hub.draft() : null;
    var intent = draft && draft.intent ? draft.intent : {};
    var keys = Object.keys(intent);
    for (var i = 0; i < keys.length; i++) {
      var segs = keys[i].split(".");
      var cur = base;
      for (var s = 0; s < segs.length - 1; s++) {
        if (!cur || typeof cur !== "object") break;
        if (!Object.prototype.hasOwnProperty.call(cur, segs[s]) || typeof cur[segs[s]] !== "object" || cur[segs[s]] === null) cur[segs[s]] = {};
        cur = cur[segs[s]];
      }
      if (cur && typeof cur === "object") cur[segs[segs.length - 1]] = intent[keys[i]];
    }
    return base;
  }
  function val(hub, path) {
    if (hub && typeof hub.value === "function") return hub.value(path);
    return undefined;
  }

  /* ---------- 控件回填与可用性 ---------- */
  function eachCtl(root, fn) {
    var all = root.querySelectorAll("[data-cfg]");
    for (var i = 0; i < all.length; i++) fn(all[i], all[i].getAttribute("data-cfg"));
  }
  /* 子控件依赖父开关：父关 → disabled，值保留（V1 同款语义）。 */
  var DEPS = {
    "care.sedentary": "care.enabled", "care.stalled": "care.enabled",
    "care.returnGreeting": "care.enabled", "care.lateNight": "care.enabled",
    "balance.sourceMode": "balance.enabled", "balance.fixedSourceKey": "balance.enabled",
    "balance.lowThreshold": "balance.enabled", "balance.cooldownMin": "balance.enabled",
    "notifications.whenFocused": "notifications.enabled", "notifications.completion": "notifications.enabled",
    "notifications.goal": "notifications.enabled", "notifications.waiting": "notifications.enabled",
    "notifications.error": "notifications.enabled", "notifications.exhausted": "notifications.enabled",
    "quietHours.start": "quietHours.enabled", "quietHours.end": "quietHours.enabled",
  };
  function setHint(root, cls, text) {
    var el = root.querySelector("." + cls);
    if (!el) return;
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  }

  function sync(root, hub) {
    if (!root) return;
    st.root = root;
    if (hub) st.hub = hub;
    hub = st.hub;
    var ready = !!(hub && typeof hub.ready === "function" && hub.ready());
    var summary = root.querySelector(".zu-pc3-summary");
    var customBadge = root.querySelector(".zu-pc3-custom");
    var eff = ready ? effDoc(hub) : null;
    var match = ready && typeof pc4CfgProfileMatch === "function" ? pc4CfgProfileMatch(eff) : "custom";
    var presets = root.querySelectorAll(".zu-pc3-preset");
    for (var p = 0; p < presets.length; p++) {
      var on = ready && presets[p].getAttribute("data-preset") === match;
      presets[p].setAttribute("aria-pressed", on ? "true" : "false");
      presets[p].classList.toggle("zu-pc3-on", on);
      presets[p].disabled = !ready || st.busy;
    }
    if (customBadge) customBadge.hidden = !(ready && match === "custom");
    if (summary) {
      summary.textContent = !ready ? t("等待陪伴配置加载…", "Waiting for the companion config…") :
        t("工作 ", "Work ") + lbl("workMode", eff.companion && eff.companion.workMode) +
        t(" · 闲聊 ", " · idle ") + lbl("idleMode", eff.companion && eff.companion.idleMode) +
        t(" · 梗 ", " · memes ") + lbl("memeMode", eff.companion && eff.companion.memeMode) +
        t(" · 梦话 ", " · dreams ") + lbl("dreamMode", eff.sleep && eff.sleep.dreamMode);
    }
    eachCtl(root, function (el, path) {
      var dep = DEPS[path];
      var depOff = false;
      if (dep) {
        var dv = val(hub, dep);
        depOff = ready && dv === false;
      }
      el.disabled = !ready || depOff || st.busy;   // 忙态期间禁用所有配置控件，避免「界面已翻、实际未提交」竞态
      if (!ready) return;
      var v = val(hub, path);
      var spec = typeof pc4CfgFieldSpec === "function" ? pc4CfgFieldSpec(path) : null;
      if (el.tagName === "INPUT" && el.type === "checkbox") {
        el.checked = v === true;
      } else if (el.tagName === "SELECT") {
        if (v != null && el.value !== String(v)) el.value = String(v);
      } else if (el.tagName === "INPUT" && el.type === "range") {
        var n = typeof v === "number" && isFinite(v) ? v : (spec && spec.min) || 0;
        if (el.value !== String(n)) el.value = String(n);
        petCompRangeVal(el);
      } else if (el.tagName === "INPUT") {
        el.value = v == null ? "" : String(v);
      }
      /* 闲聊 custom 的滑杆行只在 custom 档显示 */
      if (path === "companion.customMin") {
        var row = el.closest ? (el.closest(".zu-pet3-row") || el.parentNode) : el.parentNode;
        if (row) row.hidden = eff.companion && eff.companion.idleMode !== "custom";
      }
      if (path === "balance.fixedSourceKey") {
        var row2 = el.closest ? (el.closest(".zu-pet3-row") || el.parentNode) : el.parentNode;
        if (row2) row2.hidden = eff.balance && eff.balance.sourceMode !== "fixed";
      }
    });
    /* 免打扰起止相同：提示无效，change 处理里也会按住不提交 */
    var dndBad = ready && val(hub, "quietHours.start") === val(hub, "quietHours.end");
    setHint(root, "zu-pc3-dndnote", dndBad ? t("起止相同不构成有效时段，请调整后再保存。", "Start and end can't be equal; adjust before saving.") : "");
    /* 闲聊 custom 说明 */
    setHint(root, "zu-pc3-custnote", ready && eff.companion && eff.companion.idleMode !== "custom"
      ? t("选「自定义」后按下方分钟数生效。", "Applies once you pick Custom with the minutes below.") : "");
    petCompSyncBusy(root);
  }

  function petCompRangeVal(el) {
    if (!el || !el.parentNode || typeof el.parentNode.querySelector !== "function") return;
    var v = el.parentNode.querySelector(".zu-pet3-val");
    if (v) v.textContent = String(el.value);
  }

  function petCompSyncBusy(root) {
    var rootEl = root || st.root;
    if (!rootEl) return;
    var busy = rootEl.querySelector(".zu-pc3-busy");
    if (busy) busy.hidden = !st.busy;
    var ctls = rootEl.querySelectorAll("[data-cfg]");
    for (var ci = 0; ci < ctls.length; ci++) {
      var ce = ctls[ci];
      if (st.busy) ce.disabled = true;
      else if (st.hub && st.hub.ready && st.hub.ready()) {
        var cPath = ce.getAttribute && ce.getAttribute("data-cfg");
        var dep2 = cPath ? DEPS[cPath] : null;
        ce.disabled = !!(dep2 && val(st.hub, dep2) === false);
      }
    }
    var presets = rootEl.querySelectorAll(".zu-pc3-preset");
    for (var i = 0; i < presets.length; i++) presets[i].disabled = st.busy || !(st.hub && st.hub.ready && st.hub.ready());
  }

  /* ---------- 提交（一律经 hub → config-core CAS 管道） ---------- */
  function submit(root) {
    var hub = st.hub;
    if (!hub || st.busy) return;
    st.busy = true;
    petCompSyncBusy(root);
    hub.submit(function (out) {
      st.busy = false;
      var msg = "";
      if (out && out.ok !== true) {
        if (out.error === "revision_conflict") msg = t("配置刚被其他窗口修改，已回填最新值，请重试。", "The config changed in another window; latest values restored — please retry.");
        else if (out.error === "invalid") msg = t("有字段未通过校验，已还原为可用值。", "Some fields failed validation and were restored.");
        else if (out.restartRequired) msg = t("主进程协议不一致，完全重启 ZCode 后可用。", "Main-process protocol mismatch; fully restart ZCode.");
        else msg = t("保存失败，已回显当前生效值。", "Save failed; current effective values restored.");
      }
      sync(root);
      setHint(root, "zu-pc3-hint", msg);
    });
  }

  /* ---------- 接线（每次 hub 重建后一次；委托在 pane 根上，随 pane 移除） ---------- */
  function wire(root, hub) {
    if (!root || root.getAttribute("data-zu-pc3-wired") === "1") return;
    root.setAttribute("data-zu-pc3-wired", "1");
    if (hub) st.hub = hub;
    root.addEventListener("click", function (ev) {
      var target = ev && ev.target;
      var btn = null;
      var n = target;
      while (n && n !== root) { if (n.classList && n.classList.contains("zu-pc3-preset")) { btn = n; break; } n = n.parentNode || (n._parent || null); }
      if (!btn || st.busy) return;
      var hub2 = st.hub;
      if (!hub2 || !hub2.ready || !hub2.ready()) return;
      var patch = typeof pc4CfgProfilePatch === "function" ? pc4CfgProfilePatch(btn.getAttribute("data-preset")) : null;
      if (!patch) return;
      var keys = Object.keys(patch);
      for (var i = 0; i < keys.length; i++) hub2.apply(keys[i], patch[keys[i]]);
      submit(root);   /* 一次原子 patch；不触发多句（引擎按单次 config.changed 处理） */
    });
    root.addEventListener("change", function (ev) {
      var el = ev && ev.target;
      if (!el || !el.getAttribute) return;
      var path = el.getAttribute("data-cfg");
      if (!path) return;
      var hub2 = st.hub;
      if (!hub2 || !hub2.ready || !hub2.ready()) return;
      var value;
      if (el.tagName === "INPUT" && el.type === "checkbox") value = el.checked === true;
      else if (el.tagName === "SELECT") value = String(el.value == null ? "" : el.value);
      else if (el.tagName === "INPUT" && el.type === "range") {
        value = parseInt(el.value, 10);
        if (!isFinite(value)) return;
      } else value = String(el.value == null ? "" : el.value);
      hub2.apply(path, value);
      /* 免打扰起止相同：保住意图但不提交（主进程会整包拒绝起止相同的文档） */
      if (path.indexOf("quietHours.") === 0 && hub2.value("quietHours.start") === hub2.value("quietHours.end")) {
        sync(root);
        return;
      }
      submit(root);
    });
    root.addEventListener("input", function (ev) {
      var el = ev && ev.target;
      if (el && el.classList && el.classList.contains("zu-pet3-range")) petCompRangeVal(el);
    });
  }

  function dispose() {
    st.root = null;
    st.hub = null;
    st.busy = false;
    st.hint = "";
  }

  return {
    markup: markupHtml,   
    wire: wire,
    sync: sync,
    dispose: dispose,
  };
})();
