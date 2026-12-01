/* src/overlay/05-account-hub-capsule.js —— 顶栏账号胶囊 + 轻面板（账号管家，外层 IIFE 级全局单例）。
 *
 * 主进程广播账号列表，详情和凭据操作按发起请求回包。
 * 胶囊与设置页共用展示函数及 window 上的账号状态。
 * 热重载只交接状态帧，本代拥有界面和监听。 */
var zuAhDispose = null, zuAhSettingsEntrypoints = [];
(function () {
  if ((typeof mobileMode !== "undefined" && mobileMode) || window.__zuAhCapsuleBooted) return;
  var previousFrame = window.__zuAhStore && window.__zuAhStore.frame;
  var ahTimers = new Set();
  function ahDelay(run, ms) {
    var timer = setTimeout(function () { ahTimers.delete(timer); run(); }, ms);
    ahTimers.add(timer);
    return timer;
  }
  function ahClearDelay(timer) {
    clearTimeout(timer);
    ahTimers.delete(timer);
  }
  window.__zuAhOpenSettings = function () {
    var open = zuAhSettingsEntrypoints[zuAhSettingsEntrypoints.length - 1];
    if (open) open();
  };

  var ahEsc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };

  /* ---------- window 级 store（胶囊 + 设置页分区共享） ---------- */
  var ahStore = { frame: null, subs: [] };
  window.__zuAhFrame = function (frame) {
    if (!frame || typeof frame !== "object") return;
    ahStore.frame = frame;
    for (var i = 0; i < ahStore.subs.length; i++) { try { ahStore.subs[i](frame); } catch (e) { } }
    if (frame.enabled !== true || frame.storageError) {
      if (ahLoopTimer !== null) clearInterval(ahLoopTimer);
      if (mountTimer !== null) ahClearDelay(mountTimer);
      ahLoopTimer = mountTimer = null;
      ahTimers.forEach(ahClearDelay);
      if (pnl) { pnl.detailLoading = false; pnl.detailSeq++; pnl.detail = null; pnl.keyBusy = false; pnl.keySeq++; }
      if (el && el.key) el.key.innerHTML = "";
      if (el && el.detail) el.detail.innerHTML = "";
      ahSetMounted(false);
    } else { ensureAhLoop(); scheduleMount(); }
  };
  window.__zuAhSubscribe = function (fn) {
    if (typeof fn !== "function") return function () { };
    ahStore.subs.push(fn);
    if (ahStore.frame) { try { fn(ahStore.frame); } catch (e) { } }
    return function () { var i = ahStore.subs.indexOf(fn); if (i >= 0) ahStore.subs.splice(i, 1); };
  };
  window.__zuAhStore = ahStore;

  /* ---------- 格式化 ---------- */
  function ahMs(ts) { var n = Number(ts); return Number.isFinite(n) && n > 0 ? (n > 1e12 ? n : n * 1000) : 0; }
  function ahPad(n) { return String(n).padStart(2, "0"); }
  function ahClock(ts) { if (!ts) return "-"; var d = new Date(ahMs(ts)); return ahPad(d.getHours()) + ":" + ahPad(d.getMinutes()); }
  function ahMD(ts) { if (!ts) return "-"; var d = new Date(ahMs(ts)); return (d.getMonth() + 1) + "/" + ahPad(d.getDate()) + " " + ahPad(d.getHours()) + ":" + ahPad(d.getMinutes()); }
  function ahNum(n) { if (n == null) return "-"; return Number(n).toLocaleString("zh-CN", { maximumFractionDigits: 0 }); }
  function ahTok(n) { if (n == null) return "-"; n = Number(n); if (n >= 1e8) return (n / 1e8).toFixed(2) + " 亿"; if (n >= 1e4) return (n / 1e4).toFixed(1) + " 万"; return ahNum(n); }
  function ahDate(s) { if (!s) return "-"; s = String(s); return s.length >= 10 ? s.slice(0, 10) : s; }
  function ahPctCls(p) { return p >= 90 ? "r" : p >= 70 ? "y" : "g"; }
  /* 重置时间：M/D HH:MM（X天Y小时后） */
  function ahResetText(ts) {
    if (!ts) return "";
    var ms = ahMs(ts), d = new Date(ms), left = ms - Date.now();
    if (left <= 0) return "即将重置";
    var h = Math.floor(left / 3600000), m = Math.floor(left % 3600000 / 60000), day = Math.floor(h / 24); h = h % 24;
    var cd = day > 0 ? (day + "天" + h + "小时后") : (h > 0 ? (h + "小时" + m + "分后") : (m + "分后"));
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + ahPad(d.getHours()) + ":" + ahPad(d.getMinutes()) + "（" + cd + "）";
  }
  /* 倒计时：官方 codingPlan.quotaReset.countdown 同款粒度（天+小时 / 小时+分 / 分） */
  function ahCountdown(ms) {
    if (ms <= 0) return "已过期";
    var day = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000);
    return "还 " + (day > 0 ? (h > 0 ? day + " 天 " + h + " 小时" : day + " 天") : (h > 0 ? h + " 小时 " + m + " 分" : m + " 分钟"));
  }

  /* ---------- 列表渲染辅助（账号管家同款口径；设置页分区经 window.__zuAhHelpers 复用） ---------- */
  function ahWindowLabel(l) {
    if (l.unit === 3 && l.number === 5) return "5H";
    if (l.unit === 6) return "周";
    if (l.unit === 3 && l.number) return l.number + "H";
    return null;
  }
  function ahLimitLabel(l) {
    if (l.type === "TIME_LIMIT") return "工具";
    if (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") return ahWindowLabel(l) || "额度";
    if (l.type === "MCP_USAGE_LIMIT") return "MCP";
    if (l.type === "BALANCE") return String(l.name || "额").slice(0, 4);
    return String(l.type || "").slice(0, 4);
  }
  function ahLevelText(q) {
    return q && q.level ? q.level.charAt(0).toUpperCase() + q.level.slice(1).toLowerCase() : "";
  }
  function ahBarCls(pct) { return pct >= 90 ? "r" : pct >= 70 ? "y" : "g"; }
  /* 胶囊状态点：红=已用 ≥90%、黄=≥70%、绿=其余、灰=查询失败/无数据 */
  function ahQuotaColor(q) {
    if (!q || q.error) return "err";
    var p = q && q.primary;
    if (p && p.percentage != null) return p.percentage >= 90 ? "bad" : p.percentage >= 70 ? "warn" : "";
    return "";
  }
  function ahPlanText(a) {
    var q = a && a.quota;
    var sub = q && q.subscription, sp = q && q.startPlan;
    var ver = (sub && sub.version) || (sp && sp.planVersion) || null;
    var short = (sub && sub.isTrial) ? "体验卡" : ahLevelText(q);
    return short ? (short + (ver ? " " + ver : "")) : (ver || "");
  }
  function ahPlanTitle(a) {
    var q = a && a.quota;
    var sub = q && q.subscription;
    var ver = (sub && sub.version) || (q && q.startPlan && q.startPlan.planVersion) || null;
    return "套餐" + (sub && sub.productName ? "：" + sub.productName : "") + (ver ? " · 代际 " + ver : "");
  }
  function ahIsCur(a, cur) { return !!(cur && a.accountKey && a.accountKey === cur.accountKey); }
  function ahAccName(a) { return a ? (a.label || a.name || a.email || ("账号 " + (a.shortId || a.id || ""))) : ""; }
  /* 🔑 查询凭据状态：黄=手填长效 key、绿=自动令牌有效、红=不可用、灰=未获取（账号管家同款语义）；按钮，点开凭据页 */
  function ahKeyBadge(a, extraCls) {
    var t = a.autoToken, cls, tip;
    if (a.hasApiKey) { cls = "y"; tip = "已设置手填 apiKey（点击管理）"; }
    else if (t && t.valid) { cls = "g"; tip = "自动凭据有效至 " + ahClock(t.expiresAt) + "（点击管理）"; }
    else if (t && t.lastError) { cls = "r"; tip = "自动凭据不可用，点击处理"; }
    else { cls = "dim"; tip = "尚未获取查询凭据，点击自动获取"; }
    return '<button type="button" class="zu-ah-key zu-ah-' + cls + (extraCls ? " " + extraCls : "") + '" data-id="' + ahEsc(a.id) + '" title="' + ahEsc(tip) + '">🔑</button>';
  }
  /* 徽标行：登录通道 + 重置卡 N（绿）/ Start Plan 免费额度逐模型（5.4 3M / Flash 0M） */
  function ahMetaBadges(a) {
    var h = a.channelLabel
      ? '<span class="zu-ah-badge' + (a.family === "zai" ? " zai" : "") + '" title="登录通道 ' + ahEsc(a.channelLabel) + '">' + ahEsc(a.channelLabel) + "</span>"
      : "";
    var q = a.quota;
    var rc = q && q.resetCards;
    if (rc) {
      var n = (rc.fiveHour || []).length + (rc.week || []).length;
      if (n) h += '<span class="zu-ah-badge rc" title="' + ahEsc("可用重置卡：" + ((rc.week || []).length ? "周卡 " + (rc.week || []).length + " 张" : "") + (((rc.week || []).length && (rc.fiveHour || []).length) ? " · " : "") + ((rc.fiveHour || []).length ? "5H 卡 " + (rc.fiveHour || []).length + " 张" : "") + "（详情页看过期时间）") + '">重置卡 ' + n + "</span>";
    }
    var sp = q && q.startPlan;
    if (sp && sp.status === "active" && sp.buckets && sp.buckets.length) {
      var shortModel = function (m) {
        var s = String(m || "");
        if (/flash/i.test(s)) return "Flash";
        var mm = s.match(/(\d+\.\d+)/); return mm ? mm[1] : (s.replace(/^glm-/i, "").slice(0, 10) || "额度");
      };
      if (sp.buckets.length <= 3) {
        h += sp.buckets.map(function (b) {
          var label = shortModel((b.models && b.models[0]) || b.showName);
          var dayText = b.expiresAt ? ahMD(b.expiresAt).split(" ")[0] : "";
          return '<span class="zu-ah-badge sp" title="' + ahEsc("Start Plan（免费额度）" + ((b.models || []).join("/") || b.showName || "") + " 今日剩余 " + ahNum(b.remaining) + " / " + ahNum(b.total) + " tokens，" + dayText + " 重置") + '">' + ahEsc(label) + " " + ahEsc((Math.round((b.remaining || 0) / 1e5) / 10) + "M") + "</span>";
        }).join("");
      } else {
        h += '<span class="zu-ah-badge sp" title="' + ahEsc("Start Plan（免费额度）今日剩余 " + ahNum(sp.remainingUnits) + " tokens，覆盖模型：" + (sp.models || []).join("、")) + '">免费 ' + ahEsc((Math.round((sp.remainingUnits || 0) / 1e5) / 10) + "M") + "</span>";
      }
    }
    return h;
  }
  /* 列表行额度条：5H / 周 / MCP（标签 | 进度条 | 百分比 | 重置时间），与详情页额度详情同款 */
  function ahListBarsHtml(qq) {
    var limits = (qq && qq.limits) || [];
    var pick = function (pred) { for (var i = 0; i < limits.length; i++) if (limits[i].percentage != null && pred(limits[i])) return limits[i]; return null; };
    var isWindow = function (l) { return l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT"; };
    var h5 = pick(function (l) { return isWindow(l) && l.unit === 3; });
    var wk = pick(function (l) { return isWindow(l) && l.unit === 6; });
    var mcp = pick(function (l) { return l.type === "MCP_USAGE_LIMIT"; });
    var rows = [];
    if (h5) rows.push({ name: "5H", l: h5 });
    if (wk) rows.push({ name: "周", l: wk });
    if (mcp) rows.push({ name: "MCP", l: mcp });
    if (!rows.length) {
      var msg = qq ? (qq.error ? "额度查询失败：" + String(qq.error).slice(0, 48) : "暂无额度数据") : "点「↻ 刷额度」查询";
      return '<div class="zu-ah-lbempty">' + ahEsc(msg) + "</div>";
    }
    return rows.map(function (r) {
      var l = r.l, p = Math.max(0, Math.min(100, Math.round(l.percentage))), cls = ahPctCls(p);
      return '<div class="zu-ah-lb2"><span class="zu-ah-lbname ' + cls + '">' + r.name + "</span>" +
        '<span class="zu-ah-lbtrack"><i class="' + cls + '" style="width:' + p + '%;"></i></span>' +
        '<span class="zu-ah-lbpct ' + cls + '">' + p + "%</span>" +
        '<span class="zu-ah-lbrst">' + (l.nextResetTime ? ahEsc(ahResetText(l.nextResetTime)) : "") + "</span></div>";
    }).join("");
  }

  /* ---------- 详情渲染（移植 zcode-account-hub statusbar/detail-render.js：结构、文案、度量 1:1；颜色/字号改 token 类） ---------- */
  /* 窗口归属由 unit/number 决定，与额度类型无关：TOKENS_LIMIT（付费套餐）/ CREDIT_LIMIT（体验卡，按积分计）同一套编码 */
  function dLabel(l) {
    if (l.type === "MCP_USAGE_LIMIT") return "MCP 额度";
    if (l.type === "TIME_LIMIT") return "工具额度";
    if (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") {
      if (l.unit === 3 && l.number === 5) return "5 小时额度";
      if (l.unit === 6) return "每周额度";
      if (l.unit === 3) return l.number + " 小时额度";
      return "额度";
    }
    return l.type || "额度";
  }
  function dVia(v) { return v === "manual" ? "手填 apiKey" : v === "project-token" ? "自动签发（官方链路）" : v === "config-key" ? "快照自带 key" : "自动"; }
  /* 套餐权益说明：client/configs 的静态产品按套餐等级（quota.level）匹配，同名产品去重取第一条 */
  function dEquityOf(d) {
    var lv = d.quota && d.quota.level ? String(d.quota.level).toLowerCase() : null;
    var list = d.planEquity || [], seen = {};
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || seen[p.productName]) continue;
      seen[p.productName] = 1;
      if (lv && p.tier === lv) return p;
    }
    return null;
  }
  function dCard(ct, right, body) {
    return '<div class="zu-ah-dcard"><div class="zu-ah-dct">' + ct + (right ? '<span class="r">' + right + "</span>" : "") + "</div>" + body + "</div>";
  }
  /* 重置卡：逐张列出 类型 + 过期时间 + 倒计时（已过滤过期的卡） */
  function dResetCards(d) {
    var rc = d.resetCards;
    if (!rc) return "";
    var now = Date.now();
    var five = rc.fiveHour || [], week = rc.week || [];
    var total = five.length + week.length;
    var row = function (name, list) {
      if (!list.length) return '<div class="zu-ah-rc-row"><span class="zu-ah-rc-type">' + name + '</span><span class="zu-ah-rc-exp">无可用</span><span class="zu-ah-rc-left"></span></div>';
      return list.map(function (t) {
        var left = ahMs(t) - now, soon = left <= 3 * 86400000;
        return '<div class="zu-ah-rc-row"><span class="zu-ah-rc-type">' + name + "</span>" +
          '<span class="zu-ah-rc-exp' + (soon ? " soon" : "") + '">' + ahMD(t) + " 过期</span>" +
          '<span class="zu-ah-rc-left' + (soon ? " soon" : "") + '">' + ahCountdown(left) + "</span></div>";
      }).join("");
    };
    var h = '<div class="zu-ah-dcard"><div class="zu-ah-dct">重置卡<span class="r">' + (total ? "可用 " + total + " 张" : "暂无可用") + "</span></div>";
    h += row("5H 卡重置", five) + row("周卡重置", week);
    var used = [];
    if (rc.lastWeek) used.push("周卡 " + ahMD(rc.lastWeek));
    if (rc.lastFiveHour) used.push("5H 卡 " + ahMD(rc.lastFiveHour));
    if (used.length) h += '<div class="zu-ah-derr" style="margin-top:4px">上次使用：' + ahEsc(used.join(" · ")) + "</div>";
    return h + "</div>";
  }
  /* 体验套餐（Start Plan = 免费额度）：生效中 → 套餐名 / 版本 / 有效期 / 逐模型桶；未开通/已过期 → 一行结论 */
  function dStartPlan(d) {
    var sp = d.startPlan;
    if (!sp) return "";
    var periodName = function (p) { return ({ daily: "日", weekly: "周", monthly: "月" })[p] || p || ""; };
    if (sp.status === "active" && sp.plan) {
      var left = Math.ceil((ahMs(sp.plan.endsAt) - Date.now()) / 86400000);
      var h = '<div class="zu-ah-dcard"><div class="zu-ah-dct">Start Plan · 免费额度<span class="r zu-ah-green">生效中</span></div>';
      h += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-13">' + ahEsc(sp.plan.name || "Start Plan") + "</span>"
        + (sp.planVersion ? '<span class="zu-ah-dbadge ver">' + ahEsc(sp.planVersion) + "</span>" : "")
        + '<span class="zu-ah-dbadge' + (left <= 1 ? " warn" : "") + '">剩 ' + Math.max(0, left) + " 天</span></div>";
      h += '<div class="zu-ah-dkv" style="margin-top:4px"><span class="k">有效期</span><span class="v">' + ahMD(sp.plan.startsAt) + " ~ " + ahMD(sp.plan.endsAt) + "</span>" +
        '<span class="k">今日合计</span><span class="v">已用 <b>' + ahTok(sp.usedUnits) + "</b> / " + ahTok(sp.totalUnits) + " tokens</span></div>";
      (sp.buckets || []).forEach(function (b) {
        var p = b.usedPct != null ? Math.round(b.usedPct) : 0, cls = ahPctCls(p);
        h += '<div class="zu-ah-dmix" style="margin-top:6px"><div class="zu-ah-dmi"><span class="zu-ah-dmn">' + ahEsc((b.models || []).join(" / ") || b.showName || "额度") + "</span>" +
          '<span class="zu-ah-dmt"><i style="width:' + p + '%;"></i></span>' +
          '<span class="zu-ah-dmp ' + cls + '">' + p + "%</span></div>" +
          '<div class="zu-ah-dsub" style="margin:-3px 0 2px 98px">今日余额 ' + ahTok(b.remaining) + " / " + ahTok(b.total) + " tokens" + (b.expiresAt ? " · " + ahMD(b.expiresAt) + " 重置" : "") + "</div></div>";
      });
      // 与主套餐订阅（上方「账号与订阅」卡）是两套独立套餐、额度分开计算
      if (d.subscription && d.subscription.length) h += '<div class="zu-ah-derr" style="margin-top:4px">与上方 Coding 套餐（5H/周/MCP 额度）相互独立，这里的免费 tokens 每日发放、单独计算。</div>';
      return h + "</div>";
    }
    var h2 = '<div class="zu-ah-dcard"><div class="zu-ah-dct">体验套餐 · 免费额度<span class="r">' + (sp.status === "expired" ? "已过期" : "未开通") + "</span></div>";
    if (sp.status === "expired") {
      var ex = (sp.plans || []).filter(function (p) { return p.status === "expired"; })[0];
      h2 += '<div class="zu-ah-derr">体验期已于 ' + ahMD(ex ? ex.endsAt : null) + " 结束</div>";
    } else if (sp.claimable && sp.claimable.plans && sp.claimable.plans.length) {
      var c = sp.claimable.plans[0];
      h2 += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-13">' + ahEsc(c.name || "Start Plan") + '</span><span class="zu-ah-dbadge">可领取（在 ZCode 设置 → 模型管理 里领取）</span></div>';
      if (c.entitlements && c.entitlements.length) h2 += '<div class="zu-ah-derr" style="margin-top:2px">' + c.entitlements.map(function (e) { return ahEsc(e.showName) + " " + ahTok(e.grantUnits) + " tokens/" + periodName(e.period); }).join(" + ") + "</div>";
    } else {
      h2 += '<div class="zu-ah-derr">当前账号没有可用的体验套餐</div>';
    }
    return h2 + "</div>";
  }
  /* 平台高峰 Decode 速度（官方「系统健康度」口径，近 7 日；平台级数据，同家族所有账号一致） */
  function dPerfLine(d) {
    var p = d.performance;
    if (!p || !p.length) return "";
    var last = null;
    for (var i = p.length - 1; i >= 0; i--) { if (p[i] && p[i].proMaxDecodeSpeed != null && p[i].liteDecodeSpeed != null) { last = p[i]; break; } }
    if (!last) return "";
    var r1 = function (v) { return v == null ? "-" : Math.round(v * 1000) / 10 + "%"; };
    return '<div class="zu-ah-derr">平台高峰速度（' + ahEsc(last.date) + "）：Max/Pro " + Math.round(last.proMaxDecodeSpeed) + " · Lite " + Math.round(last.liteDecodeSpeed) + " tok/s · 成功率 " + r1(last.proMaxSuccessRate) + " / " + r1(last.liteSuccessRate) + "</div>";
  }
  function dChannelCard(d) {
    var ch = d.channel;
    if (!ch) return "";
    var h = '<div class="zu-ah-dcard"><div class="zu-ah-dct">登录通道</div>';
    h += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-14">' + ahEsc(ch.label) + "</span>" +
      '<span class="zu-ah-dbadge ver">' + ahEsc(ch.provider) + "</span>" +
      '<span class="zu-ah-dbadge">' + (ch.family === "zai" ? "Z.ai 套餐" : "BigModel 套餐") + "</span></div>";
    h += '<div class="zu-ah-dkv" style="margin-top:6px">' +
      '<span class="k">额度端点</span><span class="v">' + ahEsc(String(ch.host).replace(/^https?:\/\//, "")) + "</span>";
    var c = d.credential;
    if (c && c.via) h += '<span class="k">查询凭据</span><span class="v">' + ahEsc(dVia(c.via)) + (c.expiresAt ? " · " + ahClock(c.expiresAt) + " 到期" : "") + "</span>";
    if (c && c.error) h += '<span class="k">查询凭据</span><span class="v r">不可用</span>';
    h += "</div>";
    if (c && c.error) h += '<div class="zu-ah-derr" style="margin-top:4px">' + ahEsc(c.error) + "</div>";
    return h + "</div>";
  }
  function ahDetailRender(d) {
    if (!d) return '<div class="zu-ahp-empty">暂无详情数据</div>';
    var h = dChannelCard(d);
    // ---- 账号资料 + 订阅 ----
    var c = d.customer, sub = (d.subscription || [])[0];
    var money = d.family === "zai" ? "$" : "¥";
    var body = "";
    if (c) {
      body += '<div class="zu-ah-dplan"><span class="zu-ah-dpn">' + ahEsc(c.nickName || c.customerName || "账号") + "</span>" + (c.email ? '<span class="zu-ah-fs-11 zu-ah-dim">' + ahEsc(c.email) + "</span>" : "") + "</div>";
      if (c.phone) body += '<div class="zu-ah-derr" style="margin-top:2px">手机 ' + ahEsc(c.phone) + (c.customerNumber ? " · 客户号 " + ahEsc(String(c.customerNumber)) : "") + "</div>";
    }
    if (sub) {
      var dl = sub.daysLeft;
      // 体验卡：名字含「体验」或 level=lite 或免费且不续费 → 标识 + 到期提醒（体验卡通常只有几天，剩余天数更关键）
      var isTrial = /体验|trial/i.test(sub.productName || "") || (d.quota && d.quota.level === "lite" && !sub.autoRenew && sub.initialPrice === 0);
      var badge = dl != null && dl <= 3 ? '<span class="zu-ah-dbadge danger">剩 ' + dl + " 天</span>" : dl != null && dl <= 7 ? '<span class="zu-ah-dbadge warn">剩 ' + dl + " 天</span>" : (dl != null ? '<span class="zu-ah-dbadge">剩 ' + dl + " 天</span>" : "");
      var trialBadge = isTrial ? '<span class="zu-ah-dbadge warn">体验卡</span>' : "";
      // 套餐代际徽标（官方 subscription.version：GLM Coding Max → V2；体验卡无版本，Start Plan 另行标注）
      var verBadge = sub.version ? '<span class="zu-ah-dbadge ver">' + ahEsc(sub.version) + "</span>" : "";
      var renewBadge = sub.autoRenew ? '<span class="zu-ah-dbadge renew">自动续费</span>' : '<span class="zu-ah-dbadge gray">到期即止</span>';
      body += '<div class="zu-ah-dplan" style="margin-top:6px"><span style="font-weight:600">' + ahEsc(sub.productName) + "</span>" + verBadge + trialBadge + badge + renewBadge + "</div>";
      // 套餐权益（官方「当前说明口径」）：如「14倍 Lite 用量额度 + Pro 全部权益」
      var eq = dEquityOf(d);
      if (eq && eq.equity && eq.equity.length) {
        body += '<div class="zu-ah-derr" style="margin-top:2px">套餐权益：' + ahEsc(eq.equity.join("；")) + (eq.monthlyPrice != null ? " · 官方价 " + money + ahNum(eq.monthlyPrice) + "/月" : "") + "</div>";
      }
      body += '<div class="zu-ah-dkv"><span class="k">有效期</span><span class="v">' + ahDate(sub.validStart) + " ~ " + ahDate(sub.validEnd) + "</span>";
      if (sub.nextRenewTime) body += '<span class="k">' + (sub.autoRenew ? "下次续费" : "到期") + '</span><span class="v">' + ahEsc(sub.nextRenewTime) + "</span>";
      if (sub.billingCycle) body += '<span class="k">计费周期</span><span class="v">' + ahEsc(({ weekly: "每周", monthly: "每月", annually: "每年", yearly: "每年" })[sub.billingCycle] || sub.billingCycle) + "</span>";
      // 订阅接口价格单位是元：actualPrice=本次实际支付（可能为促销价），initialPrice=列表价，renewPrice=续费价。旧版 /100 是把元当成分，年付 Max 会显示成 ¥56.28（2026-12-01 用户实测）
      const payPrice = sub.actualPrice != null ? sub.actualPrice : sub.initialPrice;
      if (payPrice != null) body += '<span class="k">购买价</span><span class="v">' + money + Number(payPrice).toFixed(2) + (sub.renewPrice != null ? '</span><span class="v">续费 ' + money + Number(sub.renewPrice).toFixed(2) : "") + "</span>";
      body += "</div>";
    }
    h += dCard("账号与订阅", c && c.userType ? ahEsc(c.userType) : "", body);

    // ---- 体验套餐（免费额度）----
    h += dStartPlan(d);

    // ---- 额度详情 ----
    var limits = (d.quota && d.quota.limits) || [];
    body = "";
    if (!limits.length) body += '<div class="zu-ah-derr">未返回额度数据</div>';
    limits.forEach(function (l) {
      if (l.percentage == null) return;
      var p = Math.max(0, Math.min(100, Math.round(l.percentage))), cls = ahPctCls(p);
      var detail = "";
      if (l.type === "TIME_LIMIT" && l.usage != null) detail = "已用 " + ahNum(l.currentValue) + " / " + ahNum(l.usage) + "，剩余 <b>" + ahNum(l.remaining) + "</b>";
      else if (l.type === "CREDIT_LIMIT") detail = "已用积分 " + ahNum(l.currentValue) + " / " + ahNum(l.usage) + "，剩余 <b>" + ahNum(l.remaining) + "</b>";
      else if (l.remaining != null) detail = "剩余 <b>" + ahNum(l.remaining) + "</b>";
      else detail = "已用比例";
      body += '<div class="zu-ah-dmix"><div class="zu-ah-dmi"><span class="zu-ah-dmn">' + dLabel(l) + "</span>" +
        '<span class="zu-ah-dmt"><i style="width:' + p + '%;"></i></span>' +
        '<span class="zu-ah-dmp ' + cls + '">' + p + "%</span></div>" +
        '<div class="zu-ah-dsub" style="margin:-3px 0 4px 98px">' + detail + (l.nextResetTime ? " · 重置 " + ahEsc(ahResetText(l.nextResetTime)) : "") + "</div>";
      if (l.usageDetails && l.usageDetails.length) {
        var top = l.usageDetails.slice().sort(function (a, b) { return b.usage - a.usage; }).slice(0, 4);
        body += '<div class="zu-ah-dtools" style="margin:-2px 0 6px 98px">' + top.map(function (x) { return '<span class="zu-ah-dtl">' + ahEsc(x.modelCode) + " <b>" + ahNum(x.usage) + "</b></span>"; }).join("") + "</div>";
      }
      body += "</div>";
    });
    // ZCode 预置插件 MCP 今日合计额度（每日 0 点重置）
    var mcp = d.mcpUsage;
    if (mcp && mcp.limit > 0) {
      var mp = Math.max(0, Math.min(100, Math.round(100 - (mcp.remaining / mcp.limit) * 100))), mcls = ahPctCls(mp);
      body += '<div class="zu-ah-dmix" style="margin-top:4px"><div class="zu-ah-dmi"><span class="zu-ah-dmn">ZCode MCP 今日</span>' +
        '<span class="zu-ah-dmt"><i style="width:' + mp + '%;"></i></span>' +
        '<span class="zu-ah-dmp ' + mcls + '">' + mp + "%</span></div>" +
        '<div class="zu-ah-dsub" style="margin:-3px 0 4px 98px">已用 ' + ahNum(mcp.used) + " / " + ahNum(mcp.limit) + "，剩余 <b>" + ahNum(mcp.remaining) + "</b>" + (mcp.nextResetAt ? " · 重置 " + ahEsc(ahResetText(mcp.nextResetAt)) : "") + "</div></div>";
    }
    h += dCard("额度详情", d.quota && d.quota.level ? "套餐等级 " + ahEsc(String(d.quota.level).toUpperCase()) : "", body);

    // ---- 重置卡（逐张）----
    h += dResetCards(d);

    // ---- 近 7 日用量 ----
    var mu = d.modelUsage;
    if (mu) {
      body = '<div class="zu-ah-drow2"><div class="zu-ah-dstat"><div class="sl">Tokens</div><div class="sv">' + ahTok(mu.totalTokens) + "</div></div>" +
        '<div class="zu-ah-dstat"><div class="sl">调用次数</div><div class="sv">' + ahNum(mu.totalCalls) + "</div></div>" +
        '<div class="zu-ah-dstat"><div class="sl">均次消耗</div><div class="sv">' + (mu.avgTokensPerCall ? ahTok(mu.avgTokensPerCall) : "-") + "</div></div></div>";
      // 柱状图（按桶求和的序列）
      if (mu.series && mu.series.length) {
        var max = 0; mu.series.forEach(function (x) { if (x.v > max) max = x.v; });
        body += '<div class="zu-ah-dchart">' + mu.series.map(function (x) {
          var hh = max ? Math.max(2, Math.round(x.v / max * 100)) : 2;
          return '<div class="bar" style="height:' + hh + '%"><i>' + ahEsc(x.t) + " · " + ahTok(x.v) + "</i></div>";
        }).join("") + "</div>";
        body += '<div class="zu-ah-dchart-x"><span>' + ahEsc(mu.series[0].t || "") + "</span><span>" + ahEsc(mu.series[mu.series.length - 1].t || "") + "</span></div>";
      }
      if (mu.byModel && mu.byModel.length) {
        var tot = mu.byModel.reduce(function (s, m) { return s + m.tokens; }, 0) || 1;
        body += '<div class="zu-ah-dmix" style="margin-top:8px">' + mu.byModel.map(function (m) {
          var p2 = Math.round(m.tokens / tot * 100);
          return '<div class="zu-ah-dmi"><span class="zu-ah-dmn">' + ahEsc(m.name) + '</span><span class="zu-ah-dmt"><i class="model" style="width:' + p2 + '%;"></i></span><span class="zu-ah-dmp">' + ahTok(m.tokens) + " · " + p2 + "%</span></div>";
        }).join("") + "</div>";
      }
      h += dCard("近 7 日用量", mu.activeDays ? "活跃 " + mu.activeDays + " 天" : "", body);
    }

    // ---- 工具用量 ----
    var tu = d.toolUsage;
    if (tu) {
      h += dCard("近 7 日 MCP 工具", "共 " + ahNum(tu.total) + " 次",
        '<div class="zu-ah-dtools"><span class="zu-ah-dtl">联网搜索 <b>' + ahNum(tu.search) + '</b></span><span class="zu-ah-dtl">网页阅读 <b>' + ahNum(tu.webRead) + '</b></span><span class="zu-ah-dtl">zread <b>' + ahNum(tu.zread) + "</b></span></div>");
    }

    h += dPerfLine(d);
    if (d.errors && d.errors.length) h += '<div class="zu-ah-derr">部分数据源不可用：' + ahEsc(d.errors.join("；")) + "</div>";
    h += '<div class="zu-ah-derr" style="text-align:center;margin-top:2px">更新于 ' + ahEsc(new Date(d.fetchedAt || Date.now()).toLocaleTimeString("zh-CN")) + "</div>";
    return h;
  }

  /* ---------- 样式（一次注入；账号卡/徽标/额度条/展开区与设置页分区共用） ---------- */
  var C = {
    text: "var(--zu-ui-c-text,var(--color-foreground,#e2e2e2))",
    subtle: "var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1))",
    border: "var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)))",
    bg: "var(--zu-ui-c-bg,var(--color-background,#171717))",
    card: "var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))",
    hover: "var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)))",
    green: "var(--zu-ui-c-success,var(--color-success,#40bd83))",
    yellow: "var(--zu-ui-c-warning,var(--color-warning,#e5b94e))",
    red: "var(--zu-ui-c-danger,var(--color-destructive,#ef4444))",
    violet: "var(--zu-ui-c-chart-3,var(--color-usage-chart-3,#7b5ce5))",
    blue: "var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))",
    primary: "var(--zu-ui-c-primary,var(--color-primary,#3b82f6))",
    onPrimary: "var(--zu-ui-c-on-primary,var(--color-primary-foreground,#fff))",
    inputBorder: "var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)))",
    focus: "var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)))",
  };
  function mix(color, pct) { return "color-mix(in srgb," + color + " " + pct + "%,transparent)"; }
  var ahCss = [
    /* 字号工具：跟随宿主 --ui-font-size（默认 14px 时与账号管家原版逐 px 一致） */
    ".zu-ah-fs-9{font-size:calc(var(--ui-font-size,14px) - 5px)}",
    ".zu-ah-fs-10{font-size:calc(var(--ui-font-size,14px) - 4px)}",
    ".zu-ah-fs-11{font-size:calc(var(--ui-font-size,14px) - 3px)}",
    ".zu-ah-fs-12{font-size:calc(var(--ui-font-size,14px) - 2px)}",
    ".zu-ah-fs-13{font-size:calc(var(--ui-font-size,14px) - 1px)}",
    ".zu-ah-fs-14{font-size:calc(var(--ui-font-size,14px) + 0px)}",
    ".zu-ah-fs-15{font-size:calc(var(--ui-font-size,14px) + 1px)}",
    ".zu-ah-fs-16{font-size:calc(var(--ui-font-size,14px) + 2px)}",
    ".zu-ah-hide{display:none !important}",
    /* 状态色（resmon GitHub 系，token 消费形式） */
    ".zu-ah-green{color:" + C.green + "}",
    ".zu-ah-blue{color:" + C.blue + "}",
    ".zu-ah-yellow{color:" + C.yellow + "}",
    ".zu-ah-red{color:" + C.red + "}",
    ".zu-ah-dim{color:" + C.subtle + "}",
    /* 顶栏胶囊 */
    "#zu-ah-chip{-webkit-app-region:no-drag;margin-left:8px;flex:0 0 auto;align-self:center;display:flex;align-items:center;",
    "  box-sizing:border-box;height:28px;padding:2px 8px;gap:6px;border-radius:8px;cursor:pointer;user-select:none;",
    "  border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));background:" + C.bg + ";",
    "  font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif);color:" + C.text + ";",
    "  font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.2;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;",
    "  transition:background .15s;}",
    "#zu-ah-chip:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));}",
    "#zu-ah-chip .zu-ah-dot{width:6px;height:6px;border-radius:50%;background:" + C.green + ";flex:0 0 auto;}",
    "#zu-ah-chip .zu-ah-dot.warn{background:" + C.yellow + "}#zu-ah-chip .zu-ah-dot.bad{background:" + C.red + "}#zu-ah-chip .zu-ah-dot.err{background:" + C.subtle + "}",
    "#zu-ah-chip .zu-ah-name{max-width:80px;overflow:hidden;text-overflow:ellipsis;font-weight:600;}",
    "#zu-ah-chip .zu-ah-tier{color:" + C.violet + ";flex:0 0 auto;}",
    "#zu-ah-chip .zu-ah-bars{display:flex;align-items:center;gap:0;}",
    "#zu-ah-chip .zu-ah-bar{display:flex;flex-direction:column;justify-content:center;gap:1px;min-width:52px;padding:0 7px;border-left:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));}",
    "#zu-ah-chip .zu-ah-bt{display:flex;align-items:baseline;gap:4px;line-height:1.15;}",
    "#zu-ah-chip .zu-ah-lbl{font-size:max(10px,calc(var(--ui-font-size,14px) - 4px));color:" + C.subtle + ";}",
    "#zu-ah-chip .zu-ah-pct{font-weight:600;}",
    "#zu-ah-chip .zu-ah-track{position:relative;flex:0 0 auto;height:2px;border-radius:2px;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));max-width:90px;width:100%;overflow:hidden;}",
    "#zu-ah-chip .zu-ah-fill{position:absolute;left:0;top:0;bottom:0;border-radius:2px;background:currentColor;display:block;}",
    "#zu-ah-chip .g{color:" + C.green + "}#zu-ah-chip .y{color:" + C.yellow + "}#zu-ah-chip .r{color:" + C.red + "}",
    /* 轻面板（显式 no-drag：宿主标题栏 48px 拖拽区按命名命中，浮层不声明会被穿透成窗口拖动） */
    "#zu-ah-panel{position:fixed;z-index:var(--zu-ui-z-dropdown,2147483000);width:380px;display:none;flex-direction:column;-webkit-app-region:no-drag;",
    "  background:" + C.bg + ";border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));border-radius:10px;",
    "  box-shadow:var(--zu-ui-sh-popover,0 10px 28px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3));color:" + C.text + ";",
    "  font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif);",
    "  font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;overflow:hidden;}",
    "#zu-ah-panel.open{display:flex;}",
    "#zu-ah-panel *{box-sizing:border-box;}",
    "#zu-ah-panel .zu-ahp-head{display:flex;align-items:center;gap:6px;padding:11px 14px 8px;font-weight:600;font-size:calc(var(--ui-font-size,14px) - 1px);border-bottom:1px solid " + C.border + ";}",
    "#zu-ah-panel .zu-ahp-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    "#zu-ah-panel .zu-ahp-sub{margin-left:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:" + C.subtle + ";font-weight:400;font-size:calc(var(--ui-font-size,14px) - 3px);}",
    "#zu-ah-panel .zu-ahp-back{margin-left:auto;flex:none;background:none;border:none;color:" + C.subtle + ";cursor:pointer;font-size:calc(var(--ui-font-size,14px) - 3px);padding:2px 6px;border-radius:4px;font-family:inherit;}",
    "#zu-ah-panel .zu-ahp-back:hover{color:" + C.text + ";background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)));}",
    "#zu-ah-panel .zu-ahp-drefresh{flex:none;background:none;border:none;color:" + C.subtle + ";cursor:pointer;font-size:calc(var(--ui-font-size,14px) - 1px);padding:0 2px;border-radius:4px;font-family:inherit;min-width:14px;line-height:1.2;}",
    "#zu-ah-panel .zu-ahp-drefresh:hover:not(:disabled){color:" + C.text + ";}",
    "#zu-ah-panel .zu-ahp-drefresh:disabled{opacity:.6;cursor:default;}",
    "#zu-ah-panel .zu-ahp-body{flex:1;overflow-y:auto;overflow-x:hidden;min-height:0;}",
    "#zu-ah-panel .zu-ahp-body::-webkit-scrollbar{width:6px;}",
    "#zu-ah-panel .zu-ahp-body::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));border-radius:3px;}",
    "#zu-ah-panel .zu-ahp-view{display:none;}",
    "#zu-ah-panel .zu-ahp-view.open{display:block;}",
    "#zu-ah-panel .zu-ahp-vkey{flex-direction:column;padding:6px 14px;}",
    "#zu-ah-panel .zu-ahp-vkey.open{display:flex;}",
    "#zu-ah-panel .zu-ahp-empty{padding:22px 16px;color:" + C.subtle + ";text-align:center;line-height:1.8;}",
    "#zu-ah-panel .zu-ahp-msg{padding:0 14px 6px;color:" + C.yellow + ";font-size:calc(var(--ui-font-size,14px) - 3px);min-height:14px;white-space:pre-line;word-break:break-all;}",
    "#zu-ah-panel .zu-ahp-foot{display:flex;gap:6px;padding:8px 12px 12px;align-items:center;border-top:1px solid " + C.border + ";}",
    "#zu-ah-panel .zu-ahp-foot .sp{flex:1;}",
    "#zu-ah-panel .fbtn{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));background:" + C.card + ";color:" + C.text + ";border-radius:7px;padding:5px 10px;font-size:calc(var(--ui-font-size,14px) - 3px);cursor:pointer;white-space:nowrap;flex:none;font-family:inherit;}",
    "#zu-ah-panel .fbtn:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.1)));}",
    "#zu-ah-panel .fbtn:disabled{opacity:.55;cursor:default;}",
    "#zu-ah-panel .fbtn.primary{background:" + C.primary + ";border-color:" + C.primary + ";color:" + C.onPrimary + ";}",
    "#zu-ah-panel .fbtn.zu-ah-confirm{background:" + C.red + ";border-color:" + C.red + ";color:" + C.text + ";}",
    "#zu-ah-panel .fbtn.primary:hover:not(:disabled){background:" + C.primary + ";border-color:" + C.primary + ";filter:brightness(1.12);}",
    "#zu-ah-panel .fbtn.zu-ah-confirm:hover:not(:disabled){background:" + C.red + ";border-color:" + C.red + ";filter:brightness(1.12);}",
    /* 查询凭据页（账号管家 keyview 同款） */
    "#zu-ah-panel .zu-ahp-step{color:" + C.subtle + ";line-height:1.7;font-size:calc(var(--ui-font-size,14px) - 3px);margin:3px 0;}",
    "#zu-ah-panel .zu-ahp-step b{color:" + C.text + ";}",
    "#zu-ah-panel .zu-ahp-step.dim{opacity:.85;}",
    "#zu-ah-panel code{font-size:calc(var(--ui-font-size,14px) - 4px);background:" + C.card + ";padding:1px 5px;border-radius:4px;font-family:var(--font-mono,ui-monospace,Consolas,monospace);}",
    "#zu-ah-panel .zu-ahp-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}",
    "#zu-ah-panel .zu-ahp-keyinput{margin:10px 0 12px;padding:8px 10px;border-radius:7px;border:1px solid " + C.inputBorder + ";",
    "  background:" + C.card + ";color:" + C.text + ";font-family:var(--font-mono,ui-monospace,Consolas,monospace);",
    "  font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5;outline:none;width:100%;box-sizing:border-box;}",
    "#zu-ah-panel .zu-ahp-keyinput:focus{border-color:" + C.focus + ";}",
    /* 账号卡（原账号管家 acct 同款版式；胶囊面板与设置页分区共用） */
    ".zu-ah-acc{display:flex;flex-direction:column;gap:7px;padding:9px 10px;margin:4px 8px;border-radius:8px;",
    "  background:" + C.card + ";border:1px solid transparent;cursor:default;min-width:0;}",
    ".zu-ah-acc.cur{border-color:" + C.violet + ";background:" + mix(C.violet, 10) + ";}",
    ".zu-ah-acc .zu-ah-atop{display:flex;align-items:center;gap:8px;min-width:0;}",
    ".zu-ah-acc .zu-ah-sp{flex:1;}",
    ".zu-ah-acc .zu-ah-tag{flex:none;font-size:calc(var(--ui-font-size,14px) - 4px);color:" + C.green + ";}",
    ".zu-ah-acc .zu-ah-aname{font-weight:600;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
    ".zu-ah-acc .zu-ah-aver{flex:none;font-size:calc(var(--ui-font-size,14px) - 3px);color:" + C.violet + ";}",
    ".zu-ah-acc .zu-ah-ameta{display:flex;align-items:center;gap:6px;padding-left:16px;margin-top:-4px;flex-wrap:wrap;}",
    ".zu-ah-acc .zu-ah-abars{display:flex;flex-direction:column;gap:3px;padding-left:16px;}",
    ".zu-ah-acc button{flex:none;border:none;border-radius:7px;padding:4px 10px;font-size:calc(var(--ui-font-size,14px) - 3px);cursor:pointer;",
    "  background:" + C.primary + ";color:" + C.onPrimary + ";white-space:nowrap;font-family:inherit;}",
    ".zu-ah-acc button:hover:not(:disabled){filter:brightness(1.12);}",
    ".zu-ah-acc button:disabled{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.2)));color:" + C.subtle + ";cursor:default;filter:none;}",
    ".zu-ah-acc button.info{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.2)));color:" + C.text + ";}",
    ".zu-ah-acc button.info:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.09)));filter:none;}",
    ".zu-ah-acc button.info:disabled{color:" + C.subtle + ";}",
    ".zu-ah-acc button.zu-ah-confirm{background:" + C.red + ";color:" + C.text + ";}",
    /* 🔑 是彩色 emoji，color 管不到字形本身——状态色（黄=手填 key / 绿=自动有效 / 红=不可用 / 灰=未获取）画成一圈描边 */
    ".zu-ah-acc .zu-ah-key{background:transparent;color:" + C.subtle + ";padding:1px 5px;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.25;border:1px solid currentColor;border-radius:6px;}",
    ".zu-ah-acc .zu-ah-key:hover{background:" + C.hover + ";filter:none;}",
    ".zu-ah-acc .zu-ah-key.zu-ah-y{color:" + C.yellow + "}",
    ".zu-ah-acc .zu-ah-key.zu-ah-g{color:" + C.green + "}",
    ".zu-ah-acc .zu-ah-key.zu-ah-r{color:" + C.red + "}",
    /* 徽标（登录通道 / 重置卡 / Start Plan：药丸 + 淡底） */
    ".zu-ah-badge{flex:none;font-size:calc(var(--ui-font-size,14px) - 4px);line-height:1.4;padding:1px 6px;border-radius:999px;white-space:nowrap;",
    "  background:" + mix(C.violet, 14) + ";color:" + C.violet + ";}",
    ".zu-ah-badge.zai,.zu-ah-badge.rc{background:" + mix(C.green, 16) + ";color:" + C.green + ";}",
    ".zu-ah-badge.sp{background:" + mix(C.blue, 18) + ";color:" + C.blue + ";}",
    /* 列表行额度条：标签 | 进度条 | 百分比 | 重置时间 */
    ".zu-ah-lb2{display:grid;grid-template-columns:26px 1fr 38px auto;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.3;}",
    ".zu-ah-lb2 .zu-ah-lbname{color:" + C.subtle + ";}",
    ".zu-ah-lb2 .zu-ah-lbtrack{height:6px;border-radius:3px;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));overflow:hidden;}",
    ".zu-ah-lb2 .zu-ah-lbtrack i{display:block;height:100%;border-radius:3px;}",
    ".zu-ah-lb2 .zu-ah-lbtrack i.g{background:" + C.green + "}.zu-ah-lb2 .zu-ah-lbtrack i.y{background:" + C.yellow + "}.zu-ah-lb2 .zu-ah-lbtrack i.r{background:" + C.red + "}",
    ".zu-ah-lb2 .zu-ah-lbpct{font-weight:600;text-align:right;font-variant-numeric:tabular-nums;}",
    ".zu-ah-lb2 .zu-ah-lbrst{font-size:calc(var(--ui-font-size,14px) - 4px);color:" + C.subtle + ";white-space:nowrap;}",
    ".zu-ah-lbempty{font-size:calc(var(--ui-font-size,14px) - 3px);color:" + C.subtle + ";padding:2px 0;line-height:1.4;word-break:break-all;}",
    /* 详情视图（detail-render.js 同款卡片；类名加 zu-ah-d 前缀避免与宿主/zusage 通用类撞名） */
    ".zu-ah-dwrap{display:flex;flex-direction:column;gap:10px;padding:10px 12px 6px;}",
    ".zu-ah-dcard{background:" + C.card + ";border:1px solid " + C.border + ";border-radius:9px;padding:10px 12px;}",
    ".zu-ah-dcard .zu-ah-dct{display:flex;align-items:center;gap:6px;font-size:calc(var(--ui-font-size,14px) - 3px);font-weight:600;color:" + C.subtle + ";margin-bottom:7px;letter-spacing:.02em;}",
    ".zu-ah-dcard .zu-ah-dct .r{margin-left:auto;font-weight:400;font-size:calc(var(--ui-font-size,14px) - 4px);}",
    ".zu-ah-dplan{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;}",
    ".zu-ah-dplan .zu-ah-dpn{font-size:calc(var(--ui-font-size,14px) + 2px);font-weight:700;color:" + C.text + ";}",
    ".zu-ah-dbadge{font-size:calc(var(--ui-font-size,14px) - 4px);padding:2px 7px;border-radius:999px;background:" + mix(C.green, 15) + ";color:" + C.green + ";font-weight:600;white-space:nowrap;}",
    ".zu-ah-dbadge.warn{background:" + mix(C.yellow, 15) + ";color:" + C.yellow + ";}",
    ".zu-ah-dbadge.danger{background:" + mix(C.red, 15) + ";color:" + C.red + ";}",
    ".zu-ah-dbadge.ver{background:" + mix(C.violet, 16) + ";color:" + C.violet + ";}",
    ".zu-ah-dbadge.renew{background:" + mix(C.blue, 15) + ";color:" + C.blue + ";}",
    ".zu-ah-dbadge.gray{background:" + mix(C.subtle, 18) + ";color:" + C.subtle + ";}",
    ".zu-ah-dkv{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin-top:8px;font-size:calc(var(--ui-font-size,14px) - 3px);}",
    ".zu-ah-dkv .k{color:" + C.subtle + ";}",
    ".zu-ah-dkv .v{color:" + C.text + ";text-align:right;font-variant-numeric:tabular-nums;min-width:0;overflow-wrap:anywhere;}",
    ".zu-ah-dkv .v b{font-weight:600;}",
    ".zu-ah-dkv .v.r{color:" + C.red + ";}",
    ".zu-ah-drow2{display:flex;gap:8px;}",
    ".zu-ah-drow2 > *{flex:1;min-width:0;}",
    ".zu-ah-dstat{background:" + C.card + ";border:1px solid " + C.border + ";border-radius:9px;padding:8px 10px;}",
    ".zu-ah-dstat .sl{font-size:calc(var(--ui-font-size,14px) - 4px);color:" + C.subtle + ";}",
    ".zu-ah-dstat .sv{font-size:calc(var(--ui-font-size,14px) + 1px);font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums;color:" + C.text + ";}",
    ".zu-ah-dchart{display:flex;align-items:flex-end;gap:2px;height:54px;margin-top:4px;}",
    ".zu-ah-dchart .bar{flex:1;min-width:2px;background:linear-gradient(180deg," + C.green + ",color-mix(in srgb," + C.green + " 65%," + C.bg + "));border-radius:2px 2px 0 0;position:relative;min-height:2px;}",
    ".zu-ah-dchart .bar:hover{filter:brightness(1.3);}",
    ".zu-ah-dchart .bar i{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);white-space:nowrap;font-size:calc(var(--ui-font-size,14px) - 5px);color:" + C.text + ";",
    "  background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717));padding:1px 4px;border-radius:3px;opacity:0;pointer-events:none;font-style:normal;z-index:1;}",
    ".zu-ah-dchart .bar:hover i{opacity:1;}",
    ".zu-ah-dchart-x{display:flex;justify-content:space-between;font-size:calc(var(--ui-font-size,14px) - 5px);color:" + C.subtle + ";margin-top:3px;}",
    ".zu-ah-dmix{display:flex;flex-direction:column;gap:5px;margin-top:2px;}",
    ".zu-ah-dmi{display:flex;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 3px);}",
    ".zu-ah-dmi .zu-ah-dmn{flex:0 0 90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:" + C.text + ";}",
    ".zu-ah-dmi .zu-ah-dmt{flex:1;height:6px;border-radius:3px;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));overflow:hidden;}",
    ".zu-ah-dmi .zu-ah-dmt i{display:block;height:100%;border-radius:3px;background:" + C.blue + ";}",
    ".zu-ah-dmi .zu-ah-dmt i.model{background:" + C.violet + ";}",
    ".zu-ah-dmi .zu-ah-dmp{flex:0 0 76px;text-align:right;font-variant-numeric:tabular-nums;color:" + C.subtle + ";font-size:calc(var(--ui-font-size,14px) - 4px);}",
    ".zu-ah-dmi .zu-ah-dmp.g{color:" + C.green + "}.zu-ah-dmi .zu-ah-dmp.y{color:" + C.yellow + "}.zu-ah-dmi .zu-ah-dmp.r{color:" + C.red + "}",
    ".zu-ah-dsub,.zu-ah-derr{font-size:calc(var(--ui-font-size,14px) - 4px);color:" + C.subtle + ";}",
    ".zu-ah-dsub{padding:0 2px;}",
    ".zu-ah-derr{padding:0 2px;}",
    ".zu-ah-dtools{display:flex;gap:6px;flex-wrap:wrap;}",
    ".zu-ah-dtl{display:flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;background:" + C.bg + ";border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));font-size:calc(var(--ui-font-size,14px) - 3px);}",
    ".zu-ah-dtl b{font-weight:600;color:" + C.green + ";}",
    /* 重置卡行：类型 | 过期时间 | 倒计时 */
    ".zu-ah-rc-row{display:grid;grid-template-columns:60px 1fr auto;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.5;padding:2px 0;}",
    ".zu-ah-rc-type{color:" + C.text + ";font-weight:600;}",
    ".zu-ah-rc-exp{color:" + C.subtle + ";font-variant-numeric:tabular-nums;}",
    ".zu-ah-rc-left{font-variant-numeric:tabular-nums;color:" + C.green + ";white-space:nowrap;}",
    ".zu-ah-rc-exp.soon,.zu-ah-rc-left.soon{color:" + C.yellow + ";}",
    /* 展开区（设置分区账号卡 ▼ 内：重命名 / apiKey / 删除） */
    ".zu-ah-ext{margin:2px 0;padding:9px 11px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.1)));border-radius:8px;display:grid;gap:8px;}",
    ".zu-ah-ext label{display:flex;align-items:center;gap:8px;font-size:calc(var(--ui-font-size,14px) - 2px);min-width:0;}",
    ".zu-ah-ext label > span:first-child{flex:0 0 auto;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));}",
    ".zu-ah-ext input{flex:1;min-width:0;min-height:30px;padding:4px 9px;border:1px solid var(--zu-ui-c-input-border,var(--color-input-border,rgba(255,255,255,.16)));border-radius:6px;background:var(--zu-ui-c-bg,var(--color-background,rgba(0,0,0,.2)));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);outline:none;}",
    ".zu-ah-ext input:focus{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#57c7ff)));}",
    ".zu-ah .zu-ah-btn,.zu-ah-acc .zu-ah-btn{border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;padding:4px 10px;color:var(--zu-ui-c-text,var(--color-foreground,#fff));background:transparent;white-space:nowrap;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer;}",
    ".zu-ah .zu-ah-btn:hover:not(:disabled),.zu-ah-acc .zu-ah-btn:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));filter:none;}",
    ".zu-ah .zu-ah-btn:disabled,.zu-ah-acc .zu-ah-btn:disabled{opacity:.5;cursor:default;}",
    ".zu-ah .zu-ah-btn.zu-ah-accent,.zu-ah-acc .zu-ah-btn.zu-ah-accent{border-color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff));}",
    ".zu-ah .zu-ah-btn.zu-ah-danger,.zu-ah-acc .zu-ah-btn.zu-ah-danger{border-color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));color:var(--zu-ui-c-danger,var(--color-destructive,#ef4444));}",
  ].join("");

  var ahStyle = document.createElement("style");
  ahStyle.setAttribute("data-zu-ah", "style");
  ahStyle.textContent = ahCss;
  var ahStyleParent = document.head || document.documentElement || document.body || null;
  if (ahStyleParent && typeof ahStyleParent.appendChild === "function") ahStyleParent.appendChild(ahStyle);   // 沙箱缺件时不注入（真实浏览器必有）

  var chip = document.createElement("button");
  chip.type = "button";
  chip.id = "zu-ah-chip";
  chip.setAttribute("aria-controls", "zu-ah-panel");
  chip.setAttribute("aria-expanded", "false");
  chip.title = "账号管家（zusage）· 点击展开";
  chip.style.display = "none";   // 首帧到达前不显示
  chip.innerHTML = '<span class="zu-ah-dot"></span><span class="zu-ah-name">…</span>' +
    '<span class="zu-ah-tier"></span><span class="zu-ah-bars"></span>' +
    '<span class="zu-ah-chev" style="color:' + C.subtle + ';font-size:calc(var(--ui-font-size,14px) - 4px);">▲</span>';
  if (document.body) document.body.appendChild(chip);

  /* 面板骨架常驻：head（标题 / 返回 / 刷新详情）+ body（列表 / 详情 / 凭据 三视图）+ msg + foot */
  var panelEl = document.createElement("div");
  panelEl.id = "zu-ah-panel";
  panelEl.setAttribute("role", "dialog");
  panelEl.tabIndex = -1;
  panelEl.setAttribute("aria-label", "账号管家");
  panelEl.innerHTML = '<div class="zu-ahp-head"><span class="zu-ahp-title">账号管家</span><span class="zu-ahp-sub"></span>' +
    '<button type="button" class="zu-ahp-back zu-ah-hide">← 返回</button><button type="button" class="zu-ahp-drefresh zu-ah-hide" title="重新拉取详情">↻</button></div>' +
    '<div class="zu-ahp-body">' +
    '<div class="zu-ahp-view zu-ahp-vlist"></div>' +
    '<div class="zu-ahp-view zu-ahp-vdetail"></div>' +
    '<div class="zu-ahp-view zu-ahp-vkey"></div>' +
    "</div>" +
    '<div class="zu-ahp-msg" role="status" aria-live="polite"></div>' +
    '<div class="zu-ahp-foot"><button type="button" class="fbtn primary zu-ahp-refresh">↻ 刷额度</button>' +
    '<button type="button" class="fbtn zu-ahp-rollback" title="回滚到上一次切换前的登录态（会重启 ZCode）">回滚</button><span class="sp"></span>' +
    '<button type="button" class="fbtn zu-ahp-settings">在设置中管理</button><button type="button" class="fbtn zu-ahp-close">收起</button></div>';
  if (document.body) document.body.appendChild(panelEl);
  var el = {
    head: panelEl.querySelector(".zu-ahp-head"), title: panelEl.querySelector(".zu-ahp-title"), sub: panelEl.querySelector(".zu-ahp-sub"),
    back: panelEl.querySelector(".zu-ahp-back"), drefresh: panelEl.querySelector(".zu-ahp-drefresh"),
    body: panelEl.querySelector(".zu-ahp-body"), list: panelEl.querySelector(".zu-ahp-vlist"), detail: panelEl.querySelector(".zu-ahp-vdetail"),
    key: panelEl.querySelector(".zu-ahp-vkey"), msg: panelEl.querySelector(".zu-ahp-msg"),
    refresh: panelEl.querySelector(".zu-ahp-refresh"), rollback: panelEl.querySelector(".zu-ahp-rollback"),
  };

  /* 面板运行态：列表 list ⇄ 详情 detail ⇄ 查询凭据 key（原账号管家同款面板内切换） */
  var pnl = {
    view: "list",
    detailId: "", detail: null, detailLoading: false, detailError: "", detailSeq: 0,
    keyId: "", keySeq: 0, keyBusy: false, keyMsg: "",
    notice: "", noticeAt: 0,               // msg 行的操作结果文案（8 秒）
    confirmId: "", confirmAt: 0,           // 切换二次确认（会重启 ZCode）
    rollConfirmAt: 0, createConfirmAt: 0,  // 回滚 / 创建 zcode-api-key 二次确认
  };
  function frame() { return ahStore.frame; }
  function accountById(id) { var f = frame(); return ((f && f.accounts) || []).filter(function (a) { return a.id === id; })[0] || null; }

  /* 渲染 helper 注册到 window：设置页分区（实例闭包）的账号卡列表复用同一实现（单一事实源） */
  window.__zuAhHelpers = { esc: ahEsc, planText: ahPlanText, planTitle: ahPlanTitle, keyBadge: ahKeyBadge, metaBadges: ahMetaBadges, listBars: ahListBarsHtml };
  window.__zuAhDetail = { render: ahDetailRender, listBars: ahListBarsHtml };

  function renderChip() {
    var f = frame();
    if (!f || f.enabled === false) return;
    var cur = f.current, q = f.currentQuota;
    chip.querySelector(".zu-ah-name").textContent = cur ? (cur.label || cur.name || cur.email || "账号") : "未登录";
    chip.querySelector(".zu-ah-tier").textContent = ahLevelText(q);
    chip.querySelector(".zu-ah-dot").className = "zu-ah-dot " + ahQuotaColor(q);
    var bars = chip.querySelector(".zu-ah-bars");
    var limits = ((q && q.limits) || []).filter(function (l) { return l.percentage != null; }).slice(0, 3);
    bars.innerHTML = limits.map(function (l) {
      var pct = Math.max(0, Math.min(100, Math.round(l.percentage)));
      var cls = ahBarCls(pct);
      return '<span class="zu-ah-bar ' + cls + '"><span class="zu-ah-bt"><span class="zu-ah-lbl">' + ahEsc(ahLimitLabel(l)) + '</span><span class="zu-ah-pct">' + pct + '%</span></span>' +
        '<span class="zu-ah-track"><span class="zu-ah-fill" style="width:' + pct + '%;"></span></span></span>';
    }).join("");
    bars.style.display = limits.length ? "" : "none";
    chip.style.display = "";
    chip.title = "账号管家（zusage）" + (cur && cur.channelLabel ? " · " + cur.channelLabel : "") + " · 点击展开快切";
  }

  function ahRequest(action, extra, done) {
    return window.__zuAhRequest(action, extra, done);
  }
  function requestSwitch(action, extra) {
    ahRequest(action, extra, function (res) {
      notice(res && res.ok ? "等待 ZCode 确认退出…" : (res && res.error) || "账号切换失败");
    });
  }

  /* ---------- 列表 ---------- */
  function accountCardHtml(a, f) {
    var cur = ahIsCur(a, f.current);
    var plan = ahPlanText(a);
    var useConfirm = pnl.confirmId === a.id && Date.now() - pnl.confirmAt < 3000;
    var btn = cur
      ? '<button type="button" class="info" disabled>当前</button>'
      : '<button type="button" class="zu-ahp-use' + (useConfirm ? " zu-ah-confirm" : "") + '" data-id="' + ahEsc(a.id) + '">' + (useConfirm ? "确认切换?" : "切换") + "</button>";
    return '<div class="zu-ah-acc' + (cur ? " cur" : "") + '">' +
      '<div class="zu-ah-atop"><span class="zu-ah-tag">' + (cur ? "●" : "") + "</span>" +
      '<span class="zu-ah-aname" title="' + ahEsc(ahAccName(a)) + '">' + ahEsc(ahAccName(a)) + "</span>" +
      (plan ? '<span class="zu-ah-aver" title="' + ahEsc(ahPlanTitle(a)) + '">' + ahEsc(plan) + "</span>" : "") +
      '<span class="zu-ah-sp"></span>' + ahKeyBadge(a, "zu-ahp-key-btn") +
      '<button type="button" class="info zu-ahp-detail-btn" data-id="' + ahEsc(a.id) + '">详情</button>' + btn + "</div>" +
      '<div class="zu-ah-ameta">' + ahMetaBadges(a) + "</div>" +
      '<div class="zu-ah-abars">' + ahListBarsHtml(a.quota) + "</div></div>";
  }
  function renderList() {
    var f = frame();
    if (!f || f.enabled === false) { el.list.innerHTML = '<div class="zu-ahp-empty">账号管家已关闭<br>在状态条设置「数据与统计 → 账号管家」里开启</div>'; return; }
    var accounts = f.accounts || [];
    el.rollback.classList.toggle("zu-ah-hide", !f.hasLast);
    if (!accounts.length) {
      el.list.innerHTML = '<div class="zu-ahp-empty">还没有已保存的账号。<br>点下方「在设置中管理」→「＋ 添加账号」保存第一个。</div>';
      return;
    }
    el.list.innerHTML = accounts.map(function (a) { return accountCardHtml(a, f); }).join("");
  }

  /* ---------- 详情 ---------- */
  function renderDetail() {
    if (pnl.detailError && !pnl.detail) {
      el.detail.innerHTML = '<div class="zu-ahp-empty">' + ahEsc(pnl.detailError) + '<br><button type="button" class="fbtn zu-ahp-dretry" style="margin-top:8px">重试</button></div>';
    } else if (!pnl.detail) {
      el.detail.innerHTML = '<div class="zu-ahp-empty">正在拉取详情…</div>';
    } else {
      el.detail.innerHTML = '<div class="zu-ah-dwrap">' + ahDetailRender(pnl.detail) + "</div>";
    }
  }
  function onDetailResult(res) {
    if (!pnl.detailLoading) return;
    pnl.detailLoading = false;
    if (res && res.ok && res.detail) {
      pnl.detail = res.detail; pnl.detailError = "";
    } else if (!pnl.detail) {
      pnl.detailError = (res && res.error) || "详情拉取失败";
    } else {
      pnl.notice = "详情更新失败：" + ((res && res.error) || "未知错误"); pnl.noticeAt = Date.now();   // 手上有旧详情就继续展示
    }
    if (pnl.view === "detail" && panelEl.classList.contains("open")) { renderDetail(); renderHead(); renderMsg(); positionPanel(); }
  }
  function requestDetail(id, force) {
    if (!id || pnl.detailId !== id) return;
    pnl.detailLoading = true;
    if (force) pnl.detailError = "";
    renderHead();
    if (!pnl.detail) renderDetail();
    var seq = ++pnl.detailSeq;
    ahRequest("account-hub-detail", { id: id, force: force === true }, function (res) { if (seq === pnl.detailSeq) onDetailResult(res); });
  }
  function openDetail(id) {
    pnl.detailId = id; pnl.detail = null; pnl.detailError = "";
    showView("detail");
    requestDetail(id, false);
  }

  /* ---------- 查询凭据（🔑）---------- */
  function keyStateHtml(a) {
    var t = a.autoToken;
    if (a.hasApiKey) return '<b class="zu-ah-yellow">手填 apiKey</b>（长期有效，优先使用）';
    if (a.needsKeyVerification) return "请重新输入并验证已有 apiKey 的归属";
    if (t && t.valid) return '<b class="zu-ah-green">自动凭据有效</b>，' + ahClock(t.expiresAt) + " 到期后自动续签（需该账号登录态仍有效）";
    if (t && t.lastError === "login_expired") return '<b class="zu-ah-red">登录凭据已过期</b>：该账号切到后台后登录 token 失效，自动凭据无法续签。切到该账号即可恢复，或补充长效 apiKey';
    if (t && t.lastError === "key_missing") return '<b class="zu-ah-red">没有 zcode-api-key</b>：此账号从未在本机用过 ZCode，可点下方按钮按官方方式创建';
    if (t && t.lastError) return '<b class="zu-ah-red">自动凭据不可用</b>（' + ahEsc(t.lastError) + "）";
    return '尚未获取自动凭据：点「自动获取」按官方方式签发';
  }
  function renderKey() {
    var a = accountById(pnl.keyId);
    if (!a) { el.key.innerHTML = '<div class="zu-ahp-empty">账号不存在（可能已被删除）</div>'; return; }
    var t = a.autoToken;
    var busy = pnl.keyBusy ? " disabled" : "";
    var confirmCreate = pnl.createConfirmAt && Date.now() - pnl.createConfirmAt < 3000;
    el.key.innerHTML =
      '<div class="zu-ahp-step">「<b>' + ahEsc(ahAccName(a)) + "</b>」的查询凭据" + (a.channelLabel ? ' <span class="zu-ah-dim">· 登录通道 ' + ahEsc(a.channelLabel) + "</span>" : "") + "</div>" +
      '<div class="zu-ahp-step zu-ahp-keystate">' + keyStateHtml(a) + "</div>" +
      '<div class="zu-ahp-row" style="margin-bottom:4px"><button type="button" class="fbtn zu-ah-keyauto"' + busy + ">↻ 自动获取（官方方式）</button>" +
      (t && t.lastError === "key_missing"
        ? '<button type="button" class="fbtn zu-ah-keycreate' + (confirmCreate ? " zu-ah-confirm" : "") + '"' + busy + ' title="在该账号下创建一把名为 zcode-api-key 的 Coding Plan key（与 ZCode 官方客户端首次使用时自动创建的完全相同）">' + (confirmCreate ? "确认创建？" : "创建 zcode-api-key") + "</button>"
        : "") +
      "</div>" +
      '<div class="zu-ahp-step dim">自动凭据只活几小时（官方短时令牌），账号切到后台后可能过期。想长期稳定可补充它自己的 <b>Coding Plan apiKey</b>（bigmodel.cn / z.ai 控制台复制，形如 <code>xxxxxxxx.xxxxxxxxxxxxxxxx</code>）。验证通过后在本机保存，用于向对应供应商查询。</div>' +
      '<input class="zu-ahp-keyinput" type="password" placeholder="' + (a.hasApiKey ? "已设置手填 key（输入新 key 可替换）" : "粘贴 apiKey（可选）") + '" autocomplete="off">' +
      '<div class="zu-ahp-row"><button type="button" class="fbtn primary zu-ah-keysave"' + busy + ">保存并验证</button>" +
      (a.hasApiKey ? '<button type="button" class="fbtn zu-ah-keyclear"' + busy + ">清除</button>" : "") + "</div>";
  }
  function openKey(id) {
    pnl.keyId = id; pnl.keySeq++; pnl.keyBusy = false; pnl.keyMsg = ""; pnl.createConfirmAt = 0;
    showView("key");
    ahDelay(function () { var i = el.key.querySelector(".zu-ahp-keyinput"); if (i && pnl.view === "key") i.focus(); }, 30);
  }
  function onKeyResult(res) {
    if (!pnl.keyBusy) return;
    pnl.keyBusy = false; pnl.keyMsg = "";
    if (res && res.ok) {
      pnl.notice = res.message || "完成"; pnl.noticeAt = Date.now();
      pnl.keyId = "";
      showView("list");
    } else {
      pnl.notice = (res && (res.error || res.message)) || "操作失败"; pnl.noticeAt = Date.now();
      if (pnl.view === "key") { renderKey(); renderMsg(); }
    }
  }
  function keyOp(action, extra, msg) {
    if (pnl.keyBusy || !pnl.keyId) return;
    pnl.keyBusy = true; pnl.keyMsg = msg; pnl.notice = "";
    renderKey(); renderMsg();
    var id = pnl.keyId, seq = ++pnl.keySeq;
    ahRequest(action, Object.assign({ id: id }, extra || {}), function (res) {
      if (seq === pnl.keySeq && id === pnl.keyId) onKeyResult(res);
    });
  }
  function keySave() {
    if (pnl.keyBusy) return;
    var input = el.key.querySelector(".zu-ahp-keyinput");
    var v = input ? String(input.value || "").trim() : "";
    if (!v) { pnl.notice = "请先粘贴 apiKey"; pnl.noticeAt = Date.now(); renderMsg(); if (input) input.focus(); return; }
    if (input) input.value = "";
    keyOp("account-hub-apikey", { key: v }, "正在保存并验证…");
  }
  /* ---------- head / msg / 视图切换 ---------- */
  function renderHead() {
    var f = frame(), v = pnl.view;
    var a = v === "detail" ? accountById(pnl.detailId) : v === "key" ? accountById(pnl.keyId) : null;
    var name = v === "detail" ? (a ? ahAccName(a) : pnl.detailId) : v === "key" ? (a ? ahAccName(a) : pnl.keyId) : "";
    el.title.textContent = v === "list" ? "账号管家" : v === "detail" ? name + " · 详情" : name + " · 查询凭据";
    var cur = f && f.current;
    el.sub.textContent = v === "list" ? (cur ? "当前: " + (cur.label || cur.name || cur.email || "账号") + (cur.channelLabel ? " · " + cur.channelLabel : "") : "未识别当前账号") : "";
    el.sub.classList.toggle("zu-ah-hide", v !== "list");
    el.back.classList.toggle("zu-ah-hide", v === "list");
    el.drefresh.classList.toggle("zu-ah-hide", v !== "detail");
    el.drefresh.textContent = pnl.detailLoading ? "…" : "↻";
    el.drefresh.disabled = pnl.detailLoading;
  }
  function renderMsg() {
    var f = frame(), text = "";
    if (pnl.notice && Date.now() - pnl.noticeAt < 8000) text = pnl.notice;
    else if (pnl.view === "key" && pnl.keyMsg) text = pnl.keyMsg;
    else if (pnl.view === "list") text = (f && f.message) || (f && f.refreshing ? "正在刷新各账号额度（联网）…" : "") || "";
    el.msg.textContent = text;
  }
  function notice(text) {
    pnl.notice = text; pnl.noticeAt = Date.now();
    if (pnl.noticeTimer) ahClearDelay(pnl.noticeTimer);
    pnl.noticeTimer = ahDelay(function () { pnl.noticeTimer = null; if (panelEl.classList.contains("open")) renderMsg(); }, 8100);   // 到点自行重绘，别让过期提示挂着
    renderMsg();
  }
  function showView(view) {
    pnl.view = view;
    el.list.classList.toggle("open", view === "list");
    el.detail.classList.toggle("open", view === "detail");
    el.key.classList.toggle("open", view === "key");
    el.body.scrollTop = 0;
    renderHead(); renderMsg();
    if (view === "list") renderList(); else if (view === "detail") renderDetail(); else renderKey();
    positionPanel();
  }
  function backToList() { el.key.innerHTML = ""; pnl.keyId = ""; pnl.keySeq++; pnl.keyBusy = false; pnl.detailLoading = false; pnl.detailSeq++; showView("list"); }

  /* ---------- 挂载对账（600ms；排 .zu-rc-root 与 #zas-chip 之后，React 清节点兜回） ---------- */
  var ahMounted = false;
  function ahSetMounted(on) {
    if (!on) {
      if (chip.parentNode) chip.parentNode.removeChild(chip);
      if (panelEl.classList.contains("open")) togglePanel(false);
      ahMounted = false;
    }
  }
  function findHeaderGroup() {
    try {
      var h = document.querySelector('header[data-testid="workspace-header"]');
      if (!h || h.isConnected === false) return null;
      var row = h.firstElementChild;
      if (!row) return null;
      var group = row.lastElementChild;
      if (!group || typeof group.getBoundingClientRect !== "function") return null;
      if (typeof group.querySelector !== "function" || !group.querySelector("button")) return null;
      return group;
    } catch (e) { return null; }
  }
  function ahMount() {
    var f = frame();
    if (!f || f.enabled === false || f.storageError) { ahSetMounted(false); return; }
    var group = findHeaderGroup();
    if (!group) {
      // 无标题栏（欢迎页等）：不挂（zusage 家族行为统一为无头不显示，避免盖住窗口控制）
      ahSetMounted(false);
      return;
    }
    var rc = group.querySelector(".zu-rc-root");
    var zas = group.querySelector("#zas-chip");   // zcode-account-hub 插件胶囊（测试期共存：排它之后）
    var anchor = zas || rc || null;
    var inGroup = chip.parentElement === group;
    var okPos = inGroup && (anchor ? anchor.nextElementSibling === chip : group.firstElementChild === chip);
    if (!okPos) {
      try {
        if (anchor) group.insertBefore(chip, anchor.nextSibling);
        else group.insertBefore(chip, group.firstChild);
      } catch (e) { }
    }
    chip.style.position = ""; chip.style.top = ""; chip.style.left = ""; chip.style.right = ""; chip.style.zIndex = "";
    ahMounted = true;
    renderChip();
    positionPanel();
  }
  /* 面板位置与高度严格按视口剩余空间算（display:none 时 rect 全 0，不能缓存） */
  function positionPanel() {
    if (!panelEl.classList.contains("open")) return;
    var cr = typeof chip.getBoundingClientRect === "function" ? chip.getBoundingClientRect() : null;
    if (!cr) return;
    var w = 380;
    var left = Math.max(8, Math.min(cr.right - w, window.innerWidth - w - 8));
    var vh = window.innerHeight, gap = 6, margin = 8;
    var belowTop = cr.bottom + gap;
    var belowAvail = vh - belowTop - margin;
    var top = Math.max(margin, belowTop);
    var maxH = Math.max(200, Math.min(720, vh - top - margin));
    panelEl.style.left = left + "px";
    panelEl.style.top = top + "px";
    panelEl.style.right = "auto";
    panelEl.style.maxHeight = maxH + "px";
  }
  var mountTimer = null;
  function scheduleMount() {
    if (mountTimer) return;
    mountTimer = ahDelay(function () { mountTimer = null; ahMount(); }, 0);
  }
  var ahLoopTimer = null;
  function ensureAhLoop() {   // 600ms 对账只在启用后起（React 清节点兜回）；未启用零计时器
    if (ahLoopTimer || typeof setInterval !== "function") return;
    ahLoopTimer = setInterval(ahMount, 600);
  }

  function togglePanel(force, restoreFocus) {
    var open = force !== undefined ? force : !panelEl.classList.contains("open");
    if (open && (!frame() || frame().enabled === false)) return;
    panelEl.classList.toggle("open", open);
    chip.setAttribute("aria-expanded", open ? "true" : "false");
    chip.querySelector(".zu-ah-chev").textContent = open ? "▼" : "▲";
    if (open) ensureGlobalListeners(); else releaseGlobalListeners();
    if (open) {
      pnl.notice = "";
      showView("list");
      if (typeof panelEl.focus === "function") panelEl.focus({ preventScroll: true });
    } else {
      el.key.innerHTML = "";
      pnl.keyId = "";
      pnl.keySeq++;
      pnl.keyBusy = false;
      if (restoreFocus && typeof chip.focus === "function") chip.focus({ preventScroll: true });
    }
  }

  chip.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    togglePanel(undefined, true);
  });
  /* 点外面收起：按 composedPath 判定（路径在派发时定格）。按钮处理器会重绘视图内容，被摘掉的节点
   * 再用 contains(target) 判就是 false——详情/返回/切换点完立刻被当成「点在外面」收起，就是这个坑。 */
  function ahClickInsidePanel(ev) {
    var path = typeof ev.composedPath === "function" ? ev.composedPath() : null;
    if (path && path.length) return path.indexOf(panelEl) !== -1 || path.indexOf(chip) !== -1;
    return panelEl.contains(ev.target) || chip.contains(ev.target);
  }
  /* 全局监听（点外关闭 / Esc / 窗口缩放重定位）只在面板开着时挂、关闭即摘——
   * 全量测试对 dispose 后「document/window 监听归零」有断言，胶囊未启用时必须零监听。 */
  var ahDoc = { click: null, key: null, resize: null };
  function ensureGlobalListeners() {
    if (ahDoc.click || typeof document.addEventListener !== "function") return;
    ahDoc.click = function (ev) {
      if (panelEl.classList.contains("open") && !ahClickInsidePanel(ev)) togglePanel(false);
    };
    ahDoc.key = function (ev) {
      if (ev.key !== "Escape" || ev.isComposing || ev.defaultPrevented || !panelEl.classList.contains("open") || !ahClickInsidePanel(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (pnl.view !== "list") { backToList(); panelEl.focus({ preventScroll: true }); }
      else togglePanel(false, true);
    };
    document.addEventListener("click", ahDoc.click);
    document.addEventListener("keydown", ahDoc.key, true);
    if (typeof window.addEventListener === "function") {
      ahDoc.resize = positionPanel;
      window.addEventListener("resize", ahDoc.resize);
    }
  }
  function releaseGlobalListeners() {
    if (!ahDoc.click) return;
    try { document.removeEventListener("click", ahDoc.click); } catch (e) { }
    try { document.removeEventListener("keydown", ahDoc.key, true); } catch (e) { }
    if (ahDoc.resize && typeof window.removeEventListener === "function") { try { window.removeEventListener("resize", ahDoc.resize); } catch (e) { } }
    ahDoc.click = ahDoc.key = ahDoc.resize = null;
  }

  /* 帧到达：开着时刷新（列表视图整体重绘；凭据页不重绘——保住正在输入的 apiKey）；确认态 3s 过期由渲染驱动 */
  window.__zuAhSubscribe(function () {
    if (panelEl.classList.contains("open")) {
      var f = frame();
      if (f && f.message && pnl.notice) pnl.notice = "";   // 帧带了结果文案（如「额度刷新完成」）：立即顶掉「正在刷新…」这类过时提示
      if (pnl.view === "list") renderList();
      renderHead(); renderMsg();
    }
  });
  zuAhDispose = function () {
    if (ahLoopTimer !== null) clearInterval(ahLoopTimer);
    ahTimers.forEach(ahClearDelay);
    releaseGlobalListeners();
    [ahStyle, chip, panelEl].forEach(function (node) { if (node.parentNode) node.parentNode.removeChild(node); });
    ahStore.subs.length = 0;
    pnl.detailLoading = false; pnl.detailSeq++; pnl.keyBusy = false; pnl.keySeq++;
    delete window.__zuAhSubscribe;
    delete window.__zuAhFrame;
    delete window.__zuAhHelpers;
    delete window.__zuAhDetail;
    delete window.__zuAhOpenSettings;
  };
  if (previousFrame) window.__zuAhFrame(previousFrame);
  /* 启动即拉一次状态帧（主进程泵 dom-ready 后取走排队请求；回执就是帧本身）。
   * 不落定时器：全量测试断言未启用时零残留计时器；请求排在 __zusagePluginRequests 里不丢。 */
  try {
    ahRequest("account-hub-state", {}, function (res) {
      var fr = res && (res.frame !== undefined ? res.frame : res);
      if (fr && typeof fr === "object" && fr.enabled !== undefined) window.__zuAhFrame(fr);
    });
  } catch (eAhPull) { }

  /* ---------- 面板内点击（委托；骨架常驻，返回/收起等按钮永不重建） ---------- */
  panelEl.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("button");
    if (!btn || btn.disabled) return;
    var cls = btn.classList;
    if (cls.contains("zu-ahp-close")) { togglePanel(false, true); return; }
    if (cls.contains("zu-ahp-back")) { backToList(); return; }
    if (cls.contains("zu-ahp-drefresh") || cls.contains("zu-ahp-dretry")) { requestDetail(pnl.detailId, true); return; }
    if (cls.contains("zu-ahp-refresh")) {
      btn.disabled = true;
      notice("正在刷新各账号额度（联网）…");
      ahDelay(function () { btn.disabled = false; }, 3000);
      ahRequest("account-hub-refresh", { force: true, retry: true }, function () { btn.disabled = false; });
      return;
    }
    if (cls.contains("zu-ahp-rollback")) {
      if (Date.now() - pnl.rollConfirmAt >= 3000) {   // 行内二次确认：回滚会重启 ZCode
        pnl.rollConfirmAt = Date.now();
        btn.textContent = "确认回滚?"; btn.classList.add("zu-ah-confirm");
        ahDelay(function () {
          if (Date.now() - pnl.rollConfirmAt < 3000 || pnl.view !== "list") return;
          btn.textContent = "回滚"; btn.classList.remove("zu-ah-confirm");
        }, 3100);
        return;
      }
      pnl.rollConfirmAt = 0;
      notice("正在回滚到上次切换前的登录态… ZCode 将自动关闭并重启。");
      requestSwitch("account-hub-rollback", {});
      return;
    }
    if (cls.contains("zu-ahp-settings")) {
      togglePanel(false);
      if (typeof window.__zuAhOpenSettings === "function") window.__zuAhOpenSettings();
      return;
    }
    if (cls.contains("zu-ahp-detail-btn")) { openDetail(btn.getAttribute("data-id")); return; }
    if (cls.contains("zu-ahp-key-btn")) { openKey(btn.getAttribute("data-id")); return; }
    if (cls.contains("zu-ahp-use")) {
      var id = btn.getAttribute("data-id");
      if (pnl.confirmId !== id || Date.now() - pnl.confirmAt >= 3000) {   // 行内二次确认：切换会重启 ZCode
        pnl.confirmId = id; pnl.confirmAt = Date.now();
        renderList();
        ahDelay(function () { if (pnl.view === "list" && panelEl.classList.contains("open")) renderList(); }, 3100);
        return;
      }
      pnl.confirmId = "";
      var a = accountById(id);
      notice("切换到「" + ahAccName(a || { id: id }) + "」… ZCode 将自动关闭并重启。");
      renderList();
      requestSwitch("account-hub-use", { id: id });
      return;
    }
    if (cls.contains("zu-ah-keyauto")) { keyOp("account-hub-keyauto", {}, "正在按官方方式签发查询凭据…"); return; }
    if (cls.contains("zu-ah-keycreate")) {
      if (Date.now() - pnl.createConfirmAt >= 3000) {   // 行内二次确认：对账号的写操作（POST api_keys）
        pnl.createConfirmAt = Date.now();
        renderKey();
        ahDelay(function () { if (pnl.view === "key" && Date.now() - pnl.createConfirmAt >= 3000) renderKey(); }, 3100);
        return;
      }
      pnl.createConfirmAt = 0;
      keyOp("account-hub-keycreate", {}, "正在创建 zcode-api-key…");
      return;
    }
    if (cls.contains("zu-ah-keysave")) { keySave(); return; }
    if (cls.contains("zu-ah-keyclear")) { keyOp("account-hub-apikey", { clear: true }, "正在清除…"); return; }
  });
  /* 凭据页回车 = 保存并验证 */
  panelEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && e.target && e.target.classList && e.target.classList.contains("zu-ahp-keyinput")) {
      e.preventDefault();
      keySave();
    }
  });
})();
