/* src/overlay/05-account-hub-capsule.js —— 顶栏账号胶囊 + 轻面板（账号管家，外层 IIFE 级全局单例）。
 *
 * 主进程广播账号列表，详情和凭据操作按发起请求回包。
 * 胶囊与设置页共用展示函数及 window 上的账号状态。
 * 热重载只交接状态帧，本代拥有界面和监听。 */
var zuAhDispose = null, zuAhSettingsEntrypoints = [];
(function () {
  if (typeof mobileMode !== "undefined" && mobileMode) return;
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
    if (typeof frame.at === "number" && typeof ahStore.frameAt === "number" && frame.at < ahStore.frameAt) return;   // 乱序到达的旧帧不回写
    ahStore.frame = frame;
    if (typeof frame.at === "number") ahStore.frameAt = frame.at;
    for (var i = 0; i < ahStore.subs.length; i++) { try { ahStore.subs[i](frame); } catch (e) { } }
    if (frame.enabled !== true || frame.storageError) {
      // 关闭 / 读不到存储：停对账拍与全部短定时器，摘掉胶囊、面板与样式——回到零节点（规格 §1）
      if (ahLoopTimer !== null) clearInterval(ahLoopTimer);
      if (mountTimer !== null) ahClearDelay(mountTimer);
      ahLoopTimer = mountTimer = null;
      ahTimers.forEach(ahClearDelay);
      pnl.detailLoading = false; pnl.detailSeq++; pnl.detail = null; pnl.keyBusy = false; pnl.keySeq++;
      if (el && el.key) el.key.innerHTML = "";
      if (el && el.detail) el.detail.innerHTML = "";
      ahSetMounted(false);
      ahReleaseDom();
    } else { ahEnsureDom(); ensureAhLoop(); scheduleMount(); }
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
  /* 双语：外层单例沿用启动层的界面语言（同 L / state.lang）；英文用 K/M/B，中文用万/亿 */
  function ahLangEn() { try { return typeof state !== "undefined" && !!state && state.lang === "en"; } catch (e) { return false; } }
  function ahNum(n) { if (n == null) return "-"; return Number(n).toLocaleString(ahLangEn() ? "en-US" : "zh-CN", { maximumFractionDigits: 0 }); }
  function ahTok(n) {
    if (n == null) return "-";
    n = Number(n);
    if (ahLangEn()) return n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e4 ? (n / 1e3).toFixed(1) + "k" : ahNum(n);
    if (n >= 1e8) return (n / 1e8).toFixed(2) + L(" 亿", "00M");
    if (n >= 1e4) return (n / 1e4).toFixed(1) + L(" 万", "0k");
    return ahNum(n);
  }
  function ahDate(s) { if (!s) return "-"; s = String(s); return s.length >= 10 ? s.slice(0, 10) : s; }
  function ahPctCls(p) { return p >= 90 ? "r" : p >= 70 ? "y" : "g"; }
  /* 重置时间：M/D HH:MM（X天Y小时后） */
  function ahResetText(ts) {
    if (!ts) return "";
    var ms = ahMs(ts), d = new Date(ms), left = ms - Date.now();
    if (left <= 0) return L("即将重置", "Resets soon");
    var h = Math.floor(left / 3600000), m = Math.floor(left % 3600000 / 60000), day = Math.floor(h / 24); h = h % 24;
    var cd = day > 0 ? (day + L("天", "d ") + h + L("小时后", "h from now")) : (h > 0 ? (h + L("小时", "h ") + m + L("分后", "min from now")) : (m + L("分后", "min from now")));
    return (d.getMonth() + 1) + "/" + d.getDate() + " " + ahPad(d.getHours()) + ":" + ahPad(d.getMinutes()) + L("（", " (") + cd + L("）", ")");
  }
  /* 倒计时：官方 codingPlan.quotaReset.countdown 同款粒度（天+小时 / 小时+分 / 分） */
  function ahCountdown(ms) {
    if (ms <= 0) return L("已过期", "Expired");
    var day = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000);
    return L("还 ", "") + (day > 0 ? (h > 0 ? day + L(" 天 ", " days ") + h + L(" 小时", " h") : day + L(" 天", " days")) : (h > 0 ? h + L(" 小时 ", " h ") + m + L(" 分", " min") : m + L(" 分钟", " min")));
  }

  /* ---------- 列表渲染辅助（账号管家同款口径；设置页分区经 window.__zuAhHelpers 复用） ---------- */
  function ahWindowLabel(l) {
    if (l.unit === 3 && l.number === 5) return "5H";
    if (l.unit === 6) return L("周", "Wk");
    // 团队 5 小时窗在 tests/quota-team-plan 夹具里是 CREDIT_LIMIT unit=3 无 number（线上实测带 number=5，走上面分支）：
    // 缺 number 时同样按 5H 标，不留成通用的「额度」
    if (l.unit === 3 && l.number == null) return "5H";
    if (l.unit === 3 && l.number) return l.number + "H";
    return null;
  }
  function ahLimitLabel(l) {
    if (l.type === "TIME_LIMIT") return L("工具", "Tools");
    if (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") return ahWindowLabel(l) || L("额度", "Quota");
    if (l.type === "MCP_USAGE_LIMIT") return "MCP";
    if (l.type === "BALANCE") return String(l.name || L("额", "Quota")).slice(0, 4);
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
    var short = (sub && sub.isTrial) ? L("体验卡", "Trial") : ahLevelText(q);
    return short ? (short + (ver ? " " + ver : "")) : (ver || "");
  }
  function ahPlanTitle(a) {
    var q = a && a.quota;
    var sub = q && q.subscription;
    var ver = (sub && sub.version) || (q && q.startPlan && q.startPlan.planVersion) || null;
    return L("套餐", "Plan") + (sub && sub.productName ? L("：", ": ") + sub.productName : "") + (ver ? L(" · 代际 ", " · generation ") + ver : "");
  }
  /* 重置卡张数：英文区分单复数（「周卡 1 张」不能渲染成 weekly card 1 cards） */
  function ahCards(n) { return n === 1 ? L("1 张", "1 card") : n + L(" 张", " cards"); }
  function ahIsCur(a, cur) { return !!(cur && a.accountKey && a.accountKey === cur.accountKey); }
  function ahAccName(a) { return a ? (a.label || a.name || a.email || (L("账号 ", "Account ") + (a.shortId || a.id || ""))) : ""; }
  /* 🔑 查询凭据状态：黄=手填长效 key、绿=自动令牌有效、红=不可用、灰=未获取（账号管家同款语义）；按钮，点开凭据页 */
  function ahKeyBadge(a, extraCls) {
    var t = a.autoToken, cls, tip;
    if (a.hasApiKey) { cls = "y"; tip = L("已设置手填 apiKey（点击管理）", "Manual apiKey set (click to manage)"); }
    else if (t && t.valid) { cls = "g"; tip = L("自动凭据有效至 ", "Automatic credential valid until ") + ahClock(t.expiresAt) + L("（点击管理）", " (click to manage)"); }
    else if (t && t.lastError) { cls = "r"; tip = L("自动凭据不可用，点击处理", "Automatic credential unavailable — click to fix"); }
    else { cls = "dim"; tip = L("尚未获取查询凭据，点击自动获取", "No query credential yet — click to get one automatically"); }
    return '<button type="button" class="zu-ah-key zu-ah-' + cls + (extraCls ? " " + extraCls : "") + '" data-id="' + ahEsc(a.id) + '" title="' + ahEsc(tip) + '">🔑</button>';
  }
  /* 徽标行：登录通道 + 重置卡 N（绿）/ Start Plan 免费额度逐模型（5.4 3M / Flash 0M） */
  function ahMetaBadges(a) {
    var h = a.channelLabel
      ? '<span class="zu-ah-badge' + (a.family === "zai" ? " zai" : "") + L("\" title=\"登录通道 ", "\" title=\"Sign-in channel ") + ahEsc(a.channelLabel) + '">' + ahEsc(a.channelLabel) + "</span>"
      : "";
    var q = a.quota;
    var rc = q && q.resetCards;
    if (rc) {
      var n = (rc.fiveHour || []).length + (rc.week || []).length;
      if (n) h += '<span class="zu-ah-badge rc" title="' + ahEsc(L("可用重置卡：", "Reset cards available: ") + ((rc.week || []).length ? L("周卡 ", "weekly card ") + ahCards((rc.week || []).length) : "") + (((rc.week || []).length && (rc.fiveHour || []).length) ? " · " : "") + ((rc.fiveHour || []).length ? L("5H 卡 ", "5H card ") + ahCards((rc.fiveHour || []).length) : "") + L("（详情页看过期时间）", " (see expiry times on the details page)")) + L("\">重置卡 ", "\">Reset cards ") + n + "</span>";
    }
    var sp = q && q.startPlan;
    if (sp && sp.status === "active" && sp.buckets && sp.buckets.length) {
      var shortModel = function (m) {
        var s = String(m || "");
        if (/flash/i.test(s)) return "Flash";
        var mm = s.match(/(\d+\.\d+)/); return mm ? mm[1] : (s.replace(/^glm-/i, "").slice(0, 10) || L("额度", "Quota"));
      };
      if (sp.buckets.length <= 3) {
        h += sp.buckets.map(function (b) {
          var label = shortModel((b.models && b.models[0]) || b.showName);
          var dayText = b.expiresAt ? ahMD(b.expiresAt).split(" ")[0] : "";
          return '<span class="zu-ah-badge sp" title="' + ahEsc(L("Start Plan（免费额度）", "Start Plan (free quota)") + ((b.models || []).join("/") || b.showName || "") + L(" 今日剩余 ", " remaining today ") + ahNum(b.remaining) + " / " + ahNum(b.total) + L(" tokens，", " tokens, ") + dayText + L(" 重置", " resets")) + '">' + ahEsc(label) + " " + ahEsc((Math.round((b.remaining || 0) / 1e5) / 10) + "M") + "</span>";
        }).join("");
      } else {
        h += '<span class="zu-ah-badge sp" title="' + ahEsc(L("Start Plan（免费额度）今日剩余 ", "Start Plan (free quota) remaining today ") + ahNum(sp.remainingUnits) + L(" tokens，覆盖模型：", " tokens, models: ") + (sp.models || []).join(L("、", ", "))) + L("\">免费 ", "\">Free ") + ahEsc((Math.round((sp.remainingUnits || 0) / 1e5) / 10) + "M") + "</span>";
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
    if (wk) rows.push({ name: L("周", "Wk"), l: wk });
    if (mcp) rows.push({ name: "MCP", l: mcp });
    if (!rows.length) {
      var msg = qq ? (qq.error ? L("额度查询失败：", "Quota query failed: ") + String(qq.error).slice(0, 48) : L("暂无额度数据", "No quota data")) : L("点「↻ 刷额度」查询", "Click ↻ Refresh quota to query");
      return '<div class="zu-ah-lbempty">' + ahEsc(msg) + "</div>";
    }
    var html = rows.map(function (r) {
      var l = r.l, p = Math.max(0, Math.min(100, Math.round(l.percentage))), cls = ahPctCls(p);
      return '<div class="zu-ah-lb2"><span class="zu-ah-lbname ' + cls + '">' + r.name + "</span>" +
        '<span class="zu-ah-lbtrack"><i class="' + cls + '" style="width:' + p + '%;"></i></span>' +
        '<span class="zu-ah-lbpct ' + cls + '">' + p + "%</span>" +
        '<span class="zu-ah-lbrst">' + (l.nextResetTime ? ahEsc(ahResetText(l.nextResetTime)) : "") + "</span></div>";
    }).join("");
    // 上次刷新失败但同一凭据来源的成功摘要还在：照常画旧值，底下标一行陈旧（规格 §6）
    if (qq.stale && qq.error) html += '<div class="zu-ah-lbempty zu-ah-stale">' + L("数据陈旧 · ", "Stale · ") + ahEsc(String(qq.error).slice(0, 48)) + "</div>";
    return html;
  }

  /* ---------- 详情渲染（移植 zcode-account-hub statusbar/detail-render.js：结构、文案、度量 1:1；颜色/字号改 token 类） ---------- */
  /* 窗口归属由 unit/number 决定，与额度类型无关：TOKENS_LIMIT（付费套餐）/ CREDIT_LIMIT（体验卡，按积分计）同一套编码 */
  function dLabel(l) {
    if (l.type === "MCP_USAGE_LIMIT") return L("MCP 额度", "MCP quota");
    if (l.type === "TIME_LIMIT") return L("工具额度", "Tool quota");
    if (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") {
      if (l.unit === 3 && l.number === 5) return L("5 小时额度", "5-hour quota");
      if (l.unit === 6) return L("每周额度", "Weekly quota");
      if (l.unit === 3) return l.number + L(" 小时额度", "-hour quota");
      return L("额度", "Quota");
    }
    return l.type || L("额度", "Quota");
  }
  function dVia(v) { return v === "manual" ? L("手填 apiKey", "Manual apiKey") : v === "project-token" ? L("自动签发（官方链路）", "Issued automatically (official flow)") : v === "config-key" ? L("快照自带 key", "Snapshot key") : L("自动", "Automatic"); }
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
      if (!list.length) return '<div class="zu-ah-rc-row"><span class="zu-ah-rc-type">' + name + L("</span><span class=\"zu-ah-rc-exp\">无可用</span><span class=\"zu-ah-rc-left\"></span></div>", "</span><span class=\"zu-ah-rc-exp\">none available</span><span class=\"zu-ah-rc-left\"></span></div>");
      return list.map(function (t) {
        var left = ahMs(t) - now, soon = left <= 3 * 86400000;
        return '<div class="zu-ah-rc-row"><span class="zu-ah-rc-type">' + name + "</span>" +
          '<span class="zu-ah-rc-exp' + (soon ? " soon" : "") + '">' + ahMD(t) + L(" 过期</span>", " expires</span>") +
          '<span class="zu-ah-rc-left' + (soon ? " soon" : "") + '">' + ahCountdown(left) + "</span></div>";
      }).join("");
    };
    var h = L("<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">重置卡<span class=\"r\">", "<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">Reset cards<span class=\"r\">") + (total ? L("可用 ", "Available ") + ahCards(total) : L("暂无可用", "None available")) + "</span></div>";
    h += row(L("5H 卡重置", "5H reset card"), five) + row(L("周卡重置", "Weekly card reset"), week);
    var used = [];
    if (rc.lastWeek) used.push(L("周卡 ", "weekly card ") + ahMD(rc.lastWeek));
    if (rc.lastFiveHour) used.push(L("5H 卡 ", "5H card ") + ahMD(rc.lastFiveHour));
    if (used.length) h += L("<div class=\"zu-ah-derr\" style=\"margin-top:4px\">上次使用：", "<div class=\"zu-ah-derr\" style=\"margin-top:4px\">Last used: ") + ahEsc(used.join(" · ")) + "</div>";
    return h + "</div>";
  }
  /* 体验套餐（Start Plan = 免费额度）：生效中 → 套餐名 / 版本 / 有效期 / 逐模型桶；未开通/已过期 → 一行结论 */
  function dStartPlan(d) {
    var sp = d.startPlan;
    if (!sp) return "";
    var periodName = function (p) { var known = { daily: L("日", "Day"), weekly: L("周", "Wk"), monthly: L("月", "Month") }; return Object.prototype.hasOwnProperty.call(known, p) ? known[p] : String(p || ""); };
    if (sp.status === "active" && sp.plan) {
      var left = Math.ceil((ahMs(sp.plan.endsAt) - Date.now()) / 86400000);
      var h = L("<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">Start Plan · 免费额度<span class=\"r zu-ah-green\">生效中</span></div>", "<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">Start Plan · free quota<span class=\"r zu-ah-green\">active</span></div>");
      h += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-13">' + ahEsc(sp.plan.name || "Start Plan") + "</span>"
        + (sp.planVersion ? '<span class="zu-ah-dbadge ver">' + ahEsc(sp.planVersion) + "</span>" : "")
        + '<span class="zu-ah-dbadge' + (left <= 1 ? " warn" : "") + L("\">剩 ", "\">left: ") + Math.max(0, left) + L(" 天</span></div>", " days</span></div>");
      h += L("<div class=\"zu-ah-dkv\" style=\"margin-top:4px\"><span class=\"k\">有效期</span><span class=\"v\">", "<div class=\"zu-ah-dkv\" style=\"margin-top:4px\"><span class=\"k\">Valid</span><span class=\"v\">") + ahMD(sp.plan.startsAt) + " ~ " + ahMD(sp.plan.endsAt) + "</span>" +
        L("<span class=\"k\">今日合计</span><span class=\"v\">已用 <b>", "<span class=\"k\">Today</span><span class=\"v\">Used <b>") + ahTok(sp.usedUnits) + "</b> / " + ahTok(sp.totalUnits) + " tokens</span></div>";
      (sp.buckets || []).forEach(function (b) {
        var p = b.usedPct != null ? Math.round(b.usedPct) : 0, cls = ahPctCls(p);
        h += '<div class="zu-ah-dmix" style="margin-top:6px"><div class="zu-ah-dmi"><span class="zu-ah-dmn">' + ahEsc((b.models || []).join(" / ") || b.showName || L("额度", "Quota")) + "</span>" +
          '<span class="zu-ah-dmt"><i style="width:' + p + '%;"></i></span>' +
          '<span class="zu-ah-dmp ' + cls + '">' + p + "%</span></div>" +
          L("<div class=\"zu-ah-dsub\" style=\"margin:-3px 0 2px 98px\">今日余额 ", "<div class=\"zu-ah-dsub\" style=\"margin:-3px 0 2px 98px\">Remaining today ") + ahTok(b.remaining) + " / " + ahTok(b.total) + " tokens" + (b.expiresAt ? " · " + ahMD(b.expiresAt) + L(" 重置", " resets") : "") + "</div></div>";
      });
      // 与主套餐订阅（上方「账号与订阅」卡）是两套独立套餐、额度分开计算
      if (d.subscription && d.subscription.length) h += L("<div class=\"zu-ah-derr\" style=\"margin-top:4px\">与上方 Coding 套餐（5H/周/MCP 额度）相互独立，这里的免费 tokens 每日发放、单独计算。</div>", "<div class=\"zu-ah-derr\" style=\"margin-top:4px\">Independent from the Coding plan above (5H/weekly/MCP quota): the free tokens here are granted daily and counted separately.</div>");
      return h + "</div>";
    }
    var h2 = L("<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">体验套餐 · 免费额度<span class=\"r\">", "<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">Trial plan · free quota<span class=\"r\">") + (sp.status === "expired" ? L("已过期", "Expired") : L("未开通", "Not activated")) + "</span></div>";
    if (sp.status === "expired") {
      var ex = (sp.plans || []).filter(function (p) { return p.status === "expired"; })[0];
      h2 += L("<div class=\"zu-ah-derr\">体验期已于 ", "<div class=\"zu-ah-derr\">Trial period ended on ") + ahMD(ex ? ex.endsAt : null) + L(" 结束</div>", "</div>");
    } else if (sp.claimable && sp.claimable.plans && sp.claimable.plans.length) {
      var c = sp.claimable.plans[0];
      h2 += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-13">' + ahEsc(c.name || "Start Plan") + L("</span><span class=\"zu-ah-dbadge\">可领取（在 ZCode 设置 → 模型管理 里领取）</span></div>", "</span><span class=\"zu-ah-dbadge\">claimable (claim it in ZCode settings → Model management)</span></div>");
      if (c.entitlements && c.entitlements.length) h2 += '<div class="zu-ah-derr" style="margin-top:2px">' + c.entitlements.map(function (e) { return ahEsc(e.showName) + " " + ahTok(e.grantUnits) + " tokens/" + ahEsc(periodName(e.period)); }).join(" + ") + "</div>";
    } else {
      h2 += L("<div class=\"zu-ah-derr\">当前账号没有可用的体验套餐</div>", "<div class=\"zu-ah-derr\">This account has no trial plan available</div>");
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
    return L("<div class=\"zu-ah-derr\">平台高峰速度（", "<div class=\"zu-ah-derr\">Peak decode speed (") + ahEsc(last.date) + L("）：Max/Pro ", "): Max/Pro ") + Math.round(last.proMaxDecodeSpeed) + " · Lite " + Math.round(last.liteDecodeSpeed) + L(" tok/s · 成功率 ", " tok/s · success rate ") + r1(last.proMaxSuccessRate) + " / " + r1(last.liteSuccessRate) + "</div>";
  }
  function dChannelCard(d) {
    var ch = d.channel;
    if (!ch) return "";
    var h = L("<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">登录通道</div>", "<div class=\"zu-ah-dcard\"><div class=\"zu-ah-dct\">Sign-in channel</div>");
    h += '<div class="zu-ah-dplan"><span class="zu-ah-dpn zu-ah-fs-14">' + ahEsc(ch.label) + "</span>" +
      '<span class="zu-ah-dbadge ver">' + ahEsc(ch.provider) + "</span>" +
      '<span class="zu-ah-dbadge">' + (ch.family === "zai" ? L("Z.ai 套餐", "Z.ai plan") : L("BigModel 套餐", "BigModel plan")) + "</span></div>";
    h += '<div class="zu-ah-dkv" style="margin-top:6px">' +
      L("<span class=\"k\">额度端点</span><span class=\"v\">", "<span class=\"k\">Quota endpoint</span><span class=\"v\">") + ahEsc(String(ch.host).replace(/^https?:\/\//, "")) + "</span>";
    var c = d.credential;
    if (c && c.via) h += L("<span class=\"k\">查询凭据</span><span class=\"v\">", "<span class=\"k\">Query credential</span><span class=\"v\">") + ahEsc(dVia(c.via)) + (c.expiresAt ? " · " + ahClock(c.expiresAt) + L(" 到期", " (expires)") : "") + "</span>";
    if (c && c.error) h += L("<span class=\"k\">查询凭据</span><span class=\"v r\">不可用</span>", "<span class=\"k\">Query credential</span><span class=\"v r\">unavailable</span>");
    h += "</div>";
    if (c && c.error) h += '<div class="zu-ah-derr" style="margin-top:4px">' + ahEsc(c.error) + "</div>";
    return h + "</div>";
  }
  function ahDetailRender(d) {
    if (!d) return L("<div class=\"zu-ahp-empty\">暂无详情数据</div>", "<div class=\"zu-ahp-empty\">No details yet</div>");
    var h = dChannelCard(d);
    // ---- 账号资料 + 订阅 ----
    var c = d.customer, sub = (d.subscription || [])[0];
    var money = d.family === "zai" ? "$" : "¥";
    var body = "";
    if (c) {
      body += '<div class="zu-ah-dplan"><span class="zu-ah-dpn">' + ahEsc(c.nickName || c.customerName || L("账号", "Account")) + "</span>" + (c.email ? '<span class="zu-ah-fs-11 zu-ah-dim">' + ahEsc(c.email) + "</span>" : "") + "</div>";
      if (c.phone) body += L("<div class=\"zu-ah-derr\" style=\"margin-top:2px\">手机 ", "<div class=\"zu-ah-derr\" style=\"margin-top:2px\">Phone ") + ahEsc(c.phone) + (c.customerNumber ? L(" · 客户号 ", " · customer no. ") + ahEsc(String(c.customerNumber)) : "") + "</div>";
    }
    if (sub) {
      var dl = sub.daysLeft;
      // 体验卡：名字含「体验」或 level=lite 或免费且不续费 → 标识 + 到期提醒（体验卡通常只有几天，剩余天数更关键）
      var isTrial = /体验|trial/i.test(sub.productName || "") || (d.quota && d.quota.level === "lite" && !sub.autoRenew && sub.initialPrice === 0);
      var badge = dl != null && dl <= 3 ? L("<span class=\"zu-ah-dbadge danger\">剩 ", "<span class=\"zu-ah-dbadge danger\">left ") + dl + L(" 天</span>", " days</span>") : dl != null && dl <= 7 ? L("<span class=\"zu-ah-dbadge warn\">剩 ", "<span class=\"zu-ah-dbadge warn\">left ") + dl + L(" 天</span>", " days</span>") : (dl != null ? L("<span class=\"zu-ah-dbadge\">剩 ", "<span class=\"zu-ah-dbadge\">left ") + dl + L(" 天</span>", " days</span>") : "");
      var trialBadge = isTrial ? L("<span class=\"zu-ah-dbadge warn\">体验卡</span>", "<span class=\"zu-ah-dbadge warn\">Trial</span>") : "";
      // 套餐代际徽标（官方 subscription.version：GLM Coding Max → V2；体验卡无版本，Start Plan 另行标注）
      var verBadge = sub.version ? '<span class="zu-ah-dbadge ver">' + ahEsc(sub.version) + "</span>" : "";
      var renewBadge = sub.autoRenew ? L("<span class=\"zu-ah-dbadge renew\">自动续费</span>", "<span class=\"zu-ah-dbadge renew\">Auto-renew</span>") : L("<span class=\"zu-ah-dbadge gray\">到期即止</span>", "<span class=\"zu-ah-dbadge gray\">No auto-renew</span>");
      body += '<div class="zu-ah-dplan" style="margin-top:6px"><span style="font-weight:600">' + ahEsc(sub.productName) + "</span>" + verBadge + trialBadge + badge + renewBadge + "</div>";
      // 套餐权益（官方「当前说明口径」）：如「14倍 Lite 用量额度 + Pro 全部权益」
      var eq = dEquityOf(d);
      if (eq && eq.equity && eq.equity.length) {
        body += L("<div class=\"zu-ah-derr\" style=\"margin-top:2px\">套餐权益：", "<div class=\"zu-ah-derr\" style=\"margin-top:2px\">Plan benefits: ") + ahEsc(eq.equity.join(L("；", "; "))) + (eq.monthlyPrice != null ? L(" · 官方价 ", " · list price ") + money + ahNum(eq.monthlyPrice) + L("/月", "/mo") : "") + "</div>";
      }
      body += L("<div class=\"zu-ah-dkv\"><span class=\"k\">有效期</span><span class=\"v\">", "<div class=\"zu-ah-dkv\"><span class=\"k\">Valid</span><span class=\"v\">") + ahEsc(ahDate(sub.validStart)) + " ~ " + ahEsc(ahDate(sub.validEnd)) + "</span>";
      if (sub.nextRenewTime) body += '<span class="k">' + (sub.autoRenew ? L("下次续费", "Next renewal") : L("到期", "Expiry")) + '</span><span class="v">' + ahEsc(sub.nextRenewTime) + "</span>";
      if (sub.billingCycle) body += L("<span class=\"k\">计费周期</span><span class=\"v\">", "<span class=\"k\">Billing cycle</span><span class=\"v\">") + ahEsc(({ weekly: L("每周", "Weekly"), monthly: L("每月", "Monthly"), annually: L("每年", "Yearly"), yearly: L("每年", "Yearly") })[sub.billingCycle] || sub.billingCycle) + "</span>";
      // 订阅接口的价格单位是元（不要 /100：那会把元当成分，年付 Max 会显示成 ¥56.28）。actualPrice=本次实付（可能是促销价），
      // initialPrice=列表价，renewPrice=续费价；各占一行，缺项或非数值不显示
      var priceOf = (v) => (typeof v === "number" && isFinite(v)) ? v : null;
      var payPrice = priceOf(sub.actualPrice) != null ? priceOf(sub.actualPrice) : priceOf(sub.initialPrice);
      if (payPrice != null) body += L("<span class=\"k\">购买价</span><span class=\"v\">", "<span class=\"k\">Purchase price</span><span class=\"v\">") + money + payPrice.toFixed(2) + "</span>";
      if (priceOf(sub.renewPrice) != null) body += L("<span class=\"k\">续费价</span><span class=\"v\">", "<span class=\"k\">Renewal price</span><span class=\"v\">") + money + priceOf(sub.renewPrice).toFixed(2) + "</span>";
      body += "</div>";
    }
    h += dCard(L("账号与订阅", "Account & subscription"), c && c.userType ? ahEsc(c.userType) : "", body);

    // ---- 体验套餐（免费额度）----
    h += dStartPlan(d);

    // ---- 额度详情 ----
    var limits = (d.quota && d.quota.limits) || [];
    body = "";
    if (!limits.length) body += L("<div class=\"zu-ah-derr\">未返回额度数据</div>", "<div class=\"zu-ah-derr\">No quota data returned</div>");
    limits.forEach(function (l) {
      if (l.percentage == null) return;
      var p = Math.max(0, Math.min(100, Math.round(l.percentage))), cls = ahPctCls(p);
      var detail = "";
      if (l.type === "TIME_LIMIT" && l.usage != null) detail = L("已用 ", "Used ") + ahNum(l.currentValue) + " / " + ahNum(l.usage) + L("，剩余 <b>", ", remaining <b>") + ahNum(l.remaining) + "</b>";
      else if (l.type === "CREDIT_LIMIT") detail = L("已用积分 ", "Credits used ") + ahNum(l.currentValue) + " / " + ahNum(l.usage) + L("，剩余 <b>", ", remaining <b>") + ahNum(l.remaining) + "</b>";
      else if (l.remaining != null) detail = L("剩余 <b>", "Remaining <b>") + ahNum(l.remaining) + "</b>";
      else detail = L("已用比例", "Used ratio");
      body += '<div class="zu-ah-dmix"><div class="zu-ah-dmi"><span class="zu-ah-dmn">' + ahEsc(dLabel(l)) + "</span>" +
        '<span class="zu-ah-dmt"><i style="width:' + p + '%;"></i></span>' +
        '<span class="zu-ah-dmp ' + cls + '">' + p + "%</span></div>" +
        '<div class="zu-ah-dsub" style="margin:-3px 0 4px 98px">' + detail + (l.nextResetTime ? L(" · 重置 ", " · resets ") + ahEsc(ahResetText(l.nextResetTime)) : "") + "</div>";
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
      body += L("<div class=\"zu-ah-dmix\" style=\"margin-top:4px\"><div class=\"zu-ah-dmi\"><span class=\"zu-ah-dmn\">ZCode MCP 今日</span>", "<div class=\"zu-ah-dmix\" style=\"margin-top:4px\"><div class=\"zu-ah-dmi\"><span class=\"zu-ah-dmn\">ZCode MCP today</span>") +
        '<span class="zu-ah-dmt"><i style="width:' + mp + '%;"></i></span>' +
        '<span class="zu-ah-dmp ' + mcls + '">' + mp + "%</span></div>" +
        L("<div class=\"zu-ah-dsub\" style=\"margin:-3px 0 4px 98px\">已用 ", "<div class=\"zu-ah-dsub\" style=\"margin:-3px 0 4px 98px\">Used ") + ahNum(mcp.used) + " / " + ahNum(mcp.limit) + L("，剩余 <b>", ", remaining <b>") + ahNum(mcp.remaining) + "</b>" + (mcp.nextResetAt ? L(" · 重置 ", " · resets ") + ahEsc(ahResetText(mcp.nextResetAt)) : "") + "</div></div>";
    }
    h += dCard(L("额度详情", "Quota details"), d.quota && d.quota.level ? L("套餐等级 ", "Plan tier ") + ahEsc(String(d.quota.level).toUpperCase()) : "", body);

    // ---- 重置卡（逐张）----
    h += dResetCards(d);

    // ---- 近 7 日用量 ----
    var mu = d.modelUsage;
    if (mu) {
      body = '<div class="zu-ah-drow2"><div class="zu-ah-dstat"><div class="sl">Tokens</div><div class="sv">' + ahTok(mu.totalTokens) + "</div></div>" +
        L("<div class=\"zu-ah-dstat\"><div class=\"sl\">调用次数</div><div class=\"sv\">", "<div class=\"zu-ah-dstat\"><div class=\"sl\">Calls</div><div class=\"sv\">") + ahNum(mu.totalCalls) + "</div></div>" +
        L("<div class=\"zu-ah-dstat\"><div class=\"sl\">均次消耗</div><div class=\"sv\">", "<div class=\"zu-ah-dstat\"><div class=\"sl\">Avg per call</div><div class=\"sv\">") + (mu.avgTokensPerCall ? ahTok(mu.avgTokensPerCall) : "-") + "</div></div></div>";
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
      h += dCard(L("近 7 日用量", "Usage, last 7 days"), mu.activeDays ? L("活跃 ", "Active ") + mu.activeDays + L(" 天", " days") : "", body);
    }

    // ---- 工具用量 ----
    var tu = d.toolUsage;
    if (tu) {
      h += dCard(L("近 7 日 MCP 工具", "MCP tools, last 7 days"), L("共 ", "") + ahNum(tu.total) + L(" 次", " calls"),
        L("<div class=\"zu-ah-dtools\"><span class=\"zu-ah-dtl\">联网搜索 <b>", "<div class=\"zu-ah-dtools\"><span class=\"zu-ah-dtl\">web search <b>") + ahNum(tu.search) + L("</b></span><span class=\"zu-ah-dtl\">网页阅读 <b>", "</b></span><span class=\"zu-ah-dtl\">web read <b>") + ahNum(tu.webRead) + '</b></span><span class="zu-ah-dtl">zread <b>' + ahNum(tu.zread) + "</b></span></div>");
    }

    h += dPerfLine(d);
    if (d.errors && d.errors.length) h += L("<div class=\"zu-ah-derr\">部分数据源不可用：", "<div class=\"zu-ah-derr\">Some data sources are unavailable: ") + ahEsc(d.errors.join(L("；", "; "))) + "</div>";
    h += L("<div class=\"zu-ah-derr\" style=\"text-align:center;margin-top:2px\">更新于 ", "<div class=\"zu-ah-derr\" style=\"text-align:center;margin-top:2px\">Updated ") + ahEsc(new Date(d.fetchedAt || Date.now()).toLocaleTimeString(ahLangEn() ? "en-US" : "zh-CN")) + "</div>";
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
    "#zu-ah-chip{-webkit-app-region:no-drag;margin-left:8px;margin-right:4px;flex:0 0 auto;align-self:center;display:flex;align-items:center;",
    "  box-sizing:border-box;height:28px;padding:2px 8px;gap:6px;border-radius:8px;cursor:pointer;user-select:none;",
    "  border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.3)));background:" + C.bg + ";",
    "  font-family:var(--font-sans,system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif);color:" + C.text + ";",
    "  font-size:calc(var(--ui-font-size,14px) - 3px);line-height:1.2;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;",
    "  transition:background .15s;}",
    "@media (max-width:860px){#zu-ah-chip .zu-ah-bars{display:none!important}}",
    "@media (max-width:720px){#zu-ah-chip{padding:2px 6px;gap:4px;margin-left:4px;max-width:96px}#zu-ah-chip .zu-ah-tier{display:none!important}#zu-ah-chip .zu-ah-name{max-width:54px}}",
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
    "#zu-ah-panel{position:fixed;z-index:var(--zu-ui-z-dropdown,2147483000);width:min(380px,calc(100vw - 16px));display:none;flex-direction:column;-webkit-app-region:no-drag;",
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
    "#zu-ah-panel .fbtn.zu-ah-confirm{background:" + C.red + ";border-color:" + C.red + ";color:" + C.onPrimary + ";}",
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
    ".zu-ah-acc button.zu-ah-confirm{background:" + C.red + ";color:" + C.onPrimary + ";}",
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

  /* ---------- DOM：首个启用帧到达才创建（规格 §1：默认关闭零节点），关闭即摘除 ---------- */
  var ahStyle = null, chip = null, panelEl = null, el = null;
  function ahEnsureDom() {
    if (chip) return;
    ahStyle = document.createElement("style");
    ahStyle.setAttribute("data-zu-ah", "style");
    ahStyle.textContent = ahCss;
    var ahStyleParent = document.head || document.documentElement || document.body || null;
    if (ahStyleParent && typeof ahStyleParent.appendChild === "function") ahStyleParent.appendChild(ahStyle);   // 沙箱缺件时不注入（真实浏览器必有）

    chip = document.createElement("button");
    chip.type = "button";
    chip.id = "zu-ah-chip";
    chip.className = "zu-ah-root";   // 设计 Token 根（ZU_UI_ROOTS）
    chip.setAttribute("aria-controls", "zu-ah-panel");
    chip.setAttribute("aria-expanded", "false");
    chip.title = L("账号管家（zusage）· 点击展开", "Account hub (zusage) · click to expand");
    chip.style.display = "none";   // 首帧到达前不显示
    chip.innerHTML = '<span class="zu-ah-dot"></span><span class="zu-ah-name">…</span>' +
      '<span class="zu-ah-tier"></span><span class="zu-ah-bars"></span>' +
      '<span class="zu-ah-chev" style="color:' + C.subtle + ';font-size:calc(var(--ui-font-size,14px) - 4px);">▲</span>';
    if (document.body) document.body.appendChild(chip);

    /* 面板骨架常驻：head（标题 / 返回 / 刷新详情）+ body（列表 / 详情 / 凭据 三视图）+ msg + foot */
    panelEl = document.createElement("div");
    panelEl.id = "zu-ah-panel";
    panelEl.className = "zu-ah-root";
    panelEl.setAttribute("role", "dialog");
    panelEl.tabIndex = -1;
    panelEl.setAttribute("aria-label", L("账号管家", "Account hub"));
    panelEl.innerHTML = L("<div class=\"zu-ahp-head\"><span class=\"zu-ahp-title\">账号管家</span><span class=\"zu-ahp-sub\"></span>", "<div class=\"zu-ahp-head\"><span class=\"zu-ahp-title\">Account hub</span><span class=\"zu-ahp-sub\"></span>") +
      L("<button type=\"button\" class=\"zu-ahp-back zu-ah-hide\">← 返回</button><button type=\"button\" class=\"zu-ahp-drefresh zu-ah-hide\" title=\"重新拉取详情\">↻</button></div>", "<button type=\"button\" class=\"zu-ahp-back zu-ah-hide\">← Back</button><button type=\"button\" class=\"zu-ahp-drefresh zu-ah-hide\" title=\"Fetch details again\">↻</button></div>") +
      '<div class="zu-ahp-body">' +
      '<div class="zu-ahp-view zu-ahp-vlist"></div>' +
      '<div class="zu-ahp-view zu-ahp-vdetail"></div>' +
      '<div class="zu-ahp-view zu-ahp-vkey"></div>' +
      "</div>" +
      '<div class="zu-ahp-msg" role="status" aria-live="polite"></div>' +
      L("<div class=\"zu-ahp-foot\"><button type=\"button\" class=\"fbtn primary zu-ahp-refresh\">↻ 刷额度</button>", "<div class=\"zu-ahp-foot\"><button type=\"button\" class=\"fbtn primary zu-ahp-refresh\">↻ Refresh quota</button>") +
      L("<button type=\"button\" class=\"fbtn zu-ahp-rollback\" title=\"回滚到上一次切换前的登录态（会重启 ZCode）\">回滚</button><span class=\"sp\"></span>", "<button type=\"button\" class=\"fbtn zu-ahp-rollback\" title=\"Roll back to the sign-in from before the last switch (restarts ZCode)\">Roll back</button><span class=\"sp\"></span>") +
      L("<button type=\"button\" class=\"fbtn zu-ahp-settings\">在设置中管理</button><button type=\"button\" class=\"fbtn zu-ahp-close\">收起</button></div>", "<button type=\"button\" class=\"fbtn zu-ahp-settings\">Manage in settings</button><button type=\"button\" class=\"fbtn zu-ahp-close\">Collapse</button></div>");
    if (document.body) document.body.appendChild(panelEl);
    el = {
      head: panelEl.querySelector(".zu-ahp-head"), title: panelEl.querySelector(".zu-ahp-title"), sub: panelEl.querySelector(".zu-ahp-sub"),
      back: panelEl.querySelector(".zu-ahp-back"), drefresh: panelEl.querySelector(".zu-ahp-drefresh"),
      body: panelEl.querySelector(".zu-ahp-body"), list: panelEl.querySelector(".zu-ahp-vlist"), detail: panelEl.querySelector(".zu-ahp-vdetail"),
      key: panelEl.querySelector(".zu-ahp-vkey"), msg: panelEl.querySelector(".zu-ahp-msg"),
      refresh: panelEl.querySelector(".zu-ahp-refresh"), rollback: panelEl.querySelector(".zu-ahp-rollback"),
    };

    ahWireEvents();
  }
  function ahReleaseDom() {
    releaseGlobalListeners();
    [ahStyle, chip, panelEl].forEach(function (node) { if (node && node.parentNode) node.parentNode.removeChild(node); });
    ahStyle = chip = panelEl = el = null;
    ahMounted = false;
  }
  /* 事件接线随 DOM 走：胶囊与面板节点是后建的，监听只能在建好之后挂 */
  function ahWireEvents() {
    chip.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      togglePanel(undefined, true);
    });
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
        notice(L("正在刷新各账号额度（联网）…", "Refreshing quota for all accounts (online)…"));
        ahDelay(function () { btn.disabled = false; }, 3000);
        ahRequest("account-hub-refresh", { force: true, retry: true }, function () { btn.disabled = false; });
        return;
      }
      if (cls.contains("zu-ahp-rollback")) {
        if (Date.now() - pnl.rollConfirmAt >= 3000) {   // 行内二次确认：回滚会重启 ZCode
          pnl.rollConfirmAt = Date.now();
          btn.textContent = L("确认回滚?", "Confirm rollback?"); btn.classList.add("zu-ah-confirm");
          ahDelay(function () {
            if (Date.now() - pnl.rollConfirmAt < 3000 || pnl.view !== "list") return;
            btn.textContent = L("回滚", "Roll back"); btn.classList.remove("zu-ah-confirm");
          }, 3100);
          return;
        }
        pnl.rollConfirmAt = 0;
        notice(L("正在回滚到上次切换前的登录态… ZCode 将自动关闭并重启。", "Rolling back to the sign-in from before the last switch… ZCode will quit and restart automatically."));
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
          ahFocusUse(id);   // 重绘换掉了按钮：焦点落回去，Escape 才认得出焦点在面板里
          ahDelay(function () {
            var had = ahUseFocused(id);
            if (pnl.view === "list" && panelEl.classList.contains("open")) { renderList(); if (had) ahFocusUse(id); }
          }, 3100);
          return;
        }
        pnl.confirmId = "";
        var a = accountById(id);
        notice(L("切换到「", "Switching to “") + ahAccName(a || { id: id }) + L("」… ZCode 将自动关闭并重启。", "”… ZCode will quit and restart automatically."));
        renderList();
        requestSwitch("account-hub-use", { id: id });
        return;
      }
      if (cls.contains("zu-ah-keyauto")) { keyOp("account-hub-keyauto", {}, L("正在按官方方式签发查询凭据…", "Issuing a query credential the official way…")); return; }
      if (cls.contains("zu-ah-keycreate")) {
        if (Date.now() - pnl.createConfirmAt >= 3000) {   // 行内二次确认：对账号的写操作（POST api_keys）
          pnl.createConfirmAt = Date.now();
          renderKey();
          var cb = el && el.key && el.key.querySelector(".zu-ah-keycreate");
          if (cb && typeof cb.focus === "function") cb.focus({ preventScroll: true });
          else if (panelEl && typeof panelEl.focus === "function") panelEl.focus({ preventScroll: true });
          ahDelay(function () { if (pnl.view === "key" && Date.now() - pnl.createConfirmAt >= 3000) renderKey(); }, 3100);
          return;
        }
        pnl.createConfirmAt = 0;
        keyOp("account-hub-keycreate", {}, L("正在创建 zcode-api-key…", "Creating zcode-api-key…"));
        return;
      }
      if (cls.contains("zu-ah-keysave")) { keySave(); return; }
      if (cls.contains("zu-ah-keyclear")) { keyOp("account-hub-apikey", { clear: true }, L("正在清除…", "Clearing…")); return; }
    });
    /* 凭据页回车 = 保存并验证（忽略中文 IME 组合态） */
    panelEl.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && e.target && e.target.classList && e.target.classList.contains("zu-ahp-keyinput")) {
        e.preventDefault();
        keySave();
      }
    });
  }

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
  function ahUseButton(id) {
    var buttons = el.list.querySelectorAll(".zu-ahp-use");
    for (var i = 0; i < buttons.length; i++) if (buttons[i].getAttribute("data-id") === id) return buttons[i];
    return null;
  }
  function ahFocusUse(id) { var b = ahUseButton(id); if (b) b.focus({ preventScroll: true }); }
  function ahUseFocused(id) { return document.activeElement === ahUseButton(id); }

  /* 渲染 helper 注册到 window：设置页分区（实例闭包）的账号卡列表复用同一实现（单一事实源） */
  window.__zuAhHelpers = { esc: ahEsc, accName: ahAccName, planText: ahPlanText, planTitle: ahPlanTitle, keyBadge: ahKeyBadge, metaBadges: ahMetaBadges, listBars: ahListBarsHtml };
  window.__zuAhDetail = { render: ahDetailRender, listBars: ahListBarsHtml };

  function renderChip() {
    var f = frame();
    if (!f || f.enabled === false) return;
    var cur = f.current, q = f.currentQuota;
    /* 显示偏好（⚙「胶囊显示方案」，frame.settings.capsule；旧主进程无此字段时全开=原行为） */
    var cap = f.settings && f.settings.capsule;
    var showDot = !cap || cap.dot !== false;
    var showName = !cap || cap.name !== false;
    var showTier = !cap || cap.tier !== false;
    var maxBars = cap && typeof cap.bars === "number" ? Math.max(0, Math.min(3, Math.floor(cap.bars))) : 3;
    chip.querySelector(".zu-ah-dot").style.display = showDot ? "" : "none";
    chip.querySelector(".zu-ah-name").style.display = showName ? "" : "none";
    chip.querySelector(".zu-ah-tier").style.display = showTier ? "" : "none";
    if (showName) chip.querySelector(".zu-ah-name").textContent = cur ? (cur.label || cur.name || cur.email || L("账号", "Account")) : L("未登录", "Not signed in");
    if (showTier) chip.querySelector(".zu-ah-tier").textContent = ahLevelText(q);
    chip.querySelector(".zu-ah-dot").className = "zu-ah-dot " + ahQuotaColor(q);
    var bars = chip.querySelector(".zu-ah-bars");
    var limits = ((q && q.limits) || []).filter(function (l) { return l.percentage != null; }).slice(0, maxBars);
    bars.innerHTML = limits.map(function (l) {
      var pct = Math.max(0, Math.min(100, Math.round(l.percentage)));
      var cls = ahBarCls(pct);
      return '<span class="zu-ah-bar ' + cls + '"><span class="zu-ah-bt"><span class="zu-ah-lbl">' + ahEsc(ahLimitLabel(l)) + '</span><span class="zu-ah-pct">' + pct + '%</span></span>' +
        '<span class="zu-ah-track"><span class="zu-ah-fill" style="width:' + pct + '%;"></span></span></span>';
    }).join("");
    bars.style.display = limits.length ? "" : "none";
    chip.style.display = "";
    chip.title = L("账号管家（zusage）", "Account hub (zusage)") + (cur && cur.channelLabel ? " · " + cur.channelLabel : "") + L(" · 点击展开快切", " · click to quick-switch");
  }

  function ahRequest(action, extra, done) {
    return window.__zuAhRequest(action, extra, done);
  }
  function requestSwitch(action, extra) {
    ahRequest(action, extra, function (res) {
      notice(res && res.ok ? L("等待 ZCode 确认退出…", "Waiting for ZCode to confirm quitting…") : (res && res.error) || L("账号切换失败", "Account switch failed"));
    });
  }

  /* ---------- 列表 ---------- */
  function accountCardHtml(a, f) {
    var cur = ahIsCur(a, f.current);
    var plan = ahPlanText(a);
    var useConfirm = pnl.confirmId === a.id && Date.now() - pnl.confirmAt < 3000;
    var btn = cur
      ? L("<button type=\"button\" class=\"info\" disabled>当前</button>", "<button type=\"button\" class=\"info\" disabled>Current</button>")
      : '<button type="button" class="zu-ahp-use' + (useConfirm ? " zu-ah-confirm" : "") + '" data-id="' + ahEsc(a.id) + '">' + (useConfirm ? L("确认切换?", "Confirm switch?") : L("切换", "Switch")) + "</button>";
    return '<div class="zu-ah-acc' + (cur ? " cur" : "") + '">' +
      '<div class="zu-ah-atop"><span class="zu-ah-tag">' + (cur ? "●" : "") + "</span>" +
      '<span class="zu-ah-aname" title="' + ahEsc(ahAccName(a)) + '">' + ahEsc(ahAccName(a)) + "</span>" +
      (plan ? '<span class="zu-ah-aver" title="' + ahEsc(ahPlanTitle(a)) + '">' + ahEsc(plan) + "</span>" : "") +
      '<span class="zu-ah-sp"></span>' + ahKeyBadge(a, "zu-ahp-key-btn") +
      '<button type="button" class="info zu-ahp-detail-btn" data-id="' + ahEsc(a.id) + L("\">详情</button>", "\">Details</button>") + btn + "</div>" +
      '<div class="zu-ah-ameta">' + ahMetaBadges(a) + "</div>" +
      '<div class="zu-ah-abars">' + ahListBarsHtml(a.quota) + "</div></div>";
  }
  function renderList() {
    if (!el) return;   // 节点已随关闭摘除
    var f = frame();
    if (!f || f.enabled === false) { el.list.innerHTML = L("<div class=\"zu-ahp-empty\">账号管家已关闭<br>在状态条设置「数据与统计 → 账号管家」里开启</div>", "<div class=\"zu-ahp-empty\">Account hub is off<br>Turn it on under status bar settings → Data & statistics → Account hub</div>"); return; }
    var accounts = f.accounts || [];
    el.rollback.classList.toggle("zu-ah-hide", !f.hasLast);
    if (!accounts.length) {
      el.list.innerHTML = L("<div class=\"zu-ahp-empty\">还没有已保存的账号。<br>点下方「在设置中管理」→「＋ 添加账号」保存第一个。</div>", "<div class=\"zu-ahp-empty\">No saved accounts yet.<br>Use Manage in settings → + Add account to save the first one.</div>");
      return;
    }
    el.list.innerHTML = accounts.map(function (a) { return accountCardHtml(a, f); }).join("");
  }

  /* ---------- 详情 ---------- */
  function renderDetail() {
    if (!el) return;   // 节点已随关闭摘除
    if (pnl.detailError && !pnl.detail) {
      el.detail.innerHTML = '<div class="zu-ahp-empty">' + ahEsc(pnl.detailError) + L("<br><button type=\"button\" class=\"fbtn zu-ahp-dretry\" style=\"margin-top:8px\">重试</button></div>", "<br><button type=\"button\" class=\"fbtn zu-ahp-dretry\" style=\"margin-top:8px\">Retry</button></div>");
    } else if (!pnl.detail) {
      el.detail.innerHTML = L("<div class=\"zu-ahp-empty\">正在拉取详情…</div>", "<div class=\"zu-ahp-empty\">Fetching details…</div>");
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
      pnl.detailError = (res && res.error) || L("详情拉取失败", "Failed to fetch details");
    } else {
      pnl.notice = L("详情更新失败：", "Failed to update details: ") + ((res && res.error) || L("未知错误", "unknown error")); pnl.noticeAt = Date.now();   // 手上有旧详情就继续展示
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
    if (panelEl && typeof panelEl.focus === "function") panelEl.focus({ preventScroll: true });
    requestDetail(id, false);
  }

  /* ---------- 查询凭据（🔑）---------- */
  function keyStateHtml(a) {
    var t = a.autoToken;
    if (a.hasApiKey) return L("<b class=\"zu-ah-yellow\">手填 apiKey</b>（长期有效，优先使用）", "<b class=\"zu-ah-yellow\">Manual apiKey</b> (long-lived, used first)");
    if (a.needsKeyVerification) return L("请重新输入并验证已有 apiKey 的归属", "Re-enter the existing apiKey to verify its ownership");
    if (t && t.valid) return L("<b class=\"zu-ah-green\">自动凭据有效</b>，", "<b class=\"zu-ah-green\">Automatic credential valid</b>, ") + ahClock(t.expiresAt) + L(" 到期后自动续签（需该账号登录态仍有效）", "; renews automatically on expiry (needs a still-valid sign-in for this account)");
    if (t && t.lastError === "login_expired") return L("<b class=\"zu-ah-red\">登录凭据已过期</b>：该账号切到后台后登录 token 失效，自动凭据无法续签。切到该账号即可恢复，或补充长效 apiKey", "<b class=\"zu-ah-red\">Sign-in expired</b>: this account's sign-in token became invalid after it moved to the background, so the automatic credential cannot be renewed. Switch to the account to restore it, or add a long-lived apiKey");
    if (t && t.lastError === "key_missing") return L("<b class=\"zu-ah-red\">没有 zcode-api-key</b>：此账号从未在本机用过 ZCode，可点下方按钮按官方方式创建", "<b class=\"zu-ah-red\">No zcode-api-key</b>: this account has never used ZCode on this machine. Use the button below to create one the official way");
    if (t && t.lastError) return L("<b class=\"zu-ah-red\">自动凭据不可用</b>（", "<b class=\"zu-ah-red\">Automatic credential unavailable</b> (") + ahEsc(t.lastError) + L("）", ")");
    return L("尚未获取自动凭据：点「自动获取」按官方方式签发", "No automatic credential yet: click Get automatically to issue one the official way");
  }
  function renderKey() {
    if (!el) return;   // 节点已随关闭摘除
    var a = accountById(pnl.keyId);
    if (!a) { el.key.innerHTML = L("<div class=\"zu-ahp-empty\">账号不存在（可能已被删除）</div>", "<div class=\"zu-ahp-empty\">Account not found (it may have been deleted)</div>"); return; }
    var t = a.autoToken;
    var busy = pnl.keyBusy ? " disabled" : "";
    var confirmCreate = pnl.createConfirmAt && Date.now() - pnl.createConfirmAt < 3000;
    el.key.innerHTML =
      L("<div class=\"zu-ahp-step\">「<b>", "<div class=\"zu-ahp-step\">“<b>") + ahEsc(ahAccName(a)) + L("</b>」的查询凭据", "</b>” query credentials") + (a.channelLabel ? L(" <span class=\"zu-ah-dim\">· 登录通道 ", " <span class=\"zu-ah-dim\">· sign-in channel ") + ahEsc(a.channelLabel) + "</span>" : "") + "</div>" +
      '<div class="zu-ahp-step zu-ahp-keystate">' + keyStateHtml(a) + "</div>" +
      '<div class="zu-ahp-row" style="margin-bottom:4px"><button type="button" class="fbtn zu-ah-keyauto"' + busy + L(">↻ 自动获取（官方方式）</button>", ">↻ Get automatically (official flow)</button>") +
      (t && t.lastError === "key_missing"
        ? '<button type="button" class="fbtn zu-ah-keycreate' + (confirmCreate ? " zu-ah-confirm" : "") + '"' + busy + L(" title=\"在该账号下创建一把名为 zcode-api-key 的 Coding Plan key（与 ZCode 官方客户端首次使用时自动创建的完全相同）\">", " title=\"Create a Coding Plan key named zcode-api-key under this account (identical to the one the official ZCode client creates automatically on first use)\">") + (confirmCreate ? L("确认创建？", "Confirm create?") : L("创建 zcode-api-key", "Create zcode-api-key")) + "</button>"
        : "") +
      "</div>" +
      L("<div class=\"zu-ahp-step dim\">自动凭据只活几小时（官方短时令牌），账号切到后台后可能过期。想长期稳定可补充它自己的 <b>Coding Plan apiKey</b>（bigmodel.cn / z.ai 控制台复制，形如 <code>xxxxxxxx.xxxxxxxxxxxxxxxx</code>）。验证通过后在本机保存，用于向对应供应商查询。</div>", "<div class=\"zu-ahp-step dim\">Automatic credentials live only a few hours (official short-lived token) and may expire once the account moves to the background. For a stable long-term option, add the account's own <b>Coding Plan apiKey</b> (copy it from the bigmodel.cn / z.ai console; shaped like <code>xxxxxxxx.xxxxxxxxxxxxxxxx</code>). It is saved on this machine after verification and used to query the matching provider.</div>") +
      '<input class="zu-ahp-keyinput" type="password" placeholder="' + (a.hasApiKey ? L("已设置手填 key（输入新 key 可替换）", "Manual key set (type a new key to replace)") : L("粘贴 apiKey（可选）", "Paste apiKey (optional)")) + '" autocomplete="off">' +
      '<div class="zu-ahp-row"><button type="button" class="fbtn primary zu-ah-keysave"' + busy + L(">保存并验证</button>", ">Save & verify</button>") +
      (a.hasApiKey ? '<button type="button" class="fbtn zu-ah-keyclear"' + busy + L(">清除</button>", ">Clear</button>") : "") + "</div>";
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
      pnl.notice = res.message || L("完成", "Done"); pnl.noticeAt = Date.now();
      pnl.keyId = "";
      showView("list");
    } else {
      pnl.notice = (res && (res.error || res.message)) || L("操作失败", "Operation failed"); pnl.noticeAt = Date.now();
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
    if (!v) { pnl.notice = L("请先粘贴 apiKey", "Paste the apiKey first"); pnl.noticeAt = Date.now(); renderMsg(); if (input) input.focus(); return; }
    if (input) input.value = "";
    keyOp("account-hub-apikey", { key: v }, L("正在保存并验证…", "Saving and verifying…"));
  }
  /* ---------- head / msg / 视图切换 ---------- */
  function renderHead() {
    if (!el) return;   // 节点已随关闭摘除
    var f = frame(), v = pnl.view;
    var a = v === "detail" ? accountById(pnl.detailId) : v === "key" ? accountById(pnl.keyId) : null;
    var name = v === "detail" ? (a ? ahAccName(a) : pnl.detailId) : v === "key" ? (a ? ahAccName(a) : pnl.keyId) : "";
    el.title.textContent = v === "list" ? L("账号管家", "Account hub") : v === "detail" ? name + L(" · 详情", " · details") : name + L(" · 查询凭据", " · query credentials");
    var cur = f && f.current;
    el.sub.textContent = v === "list" ? (cur ? L("当前: ", "Current: ") + (cur.label || cur.name || cur.email || L("账号", "Account")) + (cur.channelLabel ? " · " + cur.channelLabel : "") : L("未识别当前账号", "Current account not recognized")) : "";
    el.sub.classList.toggle("zu-ah-hide", v !== "list");
    el.back.classList.toggle("zu-ah-hide", v === "list");
    el.drefresh.classList.toggle("zu-ah-hide", v !== "detail");
    el.drefresh.textContent = pnl.detailLoading ? "…" : "↻";
    el.drefresh.disabled = pnl.detailLoading;
  }
  function renderMsg() {
    if (!el) return;   // 节点已随关闭摘除
    var f = frame(), text = "";
    if (pnl.notice && Date.now() - pnl.noticeAt < 8000) text = pnl.notice;
    else if (pnl.view === "key" && pnl.keyMsg) text = pnl.keyMsg;
    else if (pnl.view === "list") text = (f && f.message) || (f && f.refreshing ? L("正在刷新各账号额度（联网）…", "Refreshing quota for all accounts (online)…") : "") || "";
    el.msg.textContent = text;
  }
  function notice(text) {
    pnl.notice = text; pnl.noticeAt = Date.now();
    if (pnl.noticeTimer) ahClearDelay(pnl.noticeTimer);
    pnl.noticeTimer = ahDelay(function () { pnl.noticeTimer = null; if (panelEl && panelEl.classList.contains("open")) renderMsg(); }, 8100);   // 到点自行重绘，别让过期提示挂着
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
      if (chip && chip.parentNode) chip.parentNode.removeChild(chip);
      if (panelEl && panelEl.classList.contains("open")) togglePanel(false);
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
    if (!chip) return;   // 还没有启用帧：零节点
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
    if (!panelEl || !panelEl.classList.contains("open")) return;
    var cr = typeof chip.getBoundingClientRect === "function" ? chip.getBoundingClientRect() : null;
    if (!cr) return;
    var w = Math.min(380, window.innerWidth - 16);   // 窄视口不溢出右缘（与 CSS min(380px, calc(100vw - 16px)) 同款）
    var left = Math.max(8, Math.min(cr.right - w, window.innerWidth - w - 8));
    var vh = window.innerHeight, gap = 6, margin = 8;
    var belowTop = cr.bottom + gap;
    var belowAvail = vh - belowTop - margin;
    var top = Math.max(margin, belowTop);
    var maxH = Math.max(120, Math.min(720, vh - top - margin));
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
  function ensureAhLoop() {   // 600ms 对账只在启用后起（React 清节点兜回）；走可见性门控，窗口隐藏时不查 DOM
    if (ahLoopTimer) return;
    ahLoopTimer = createVisibleInterval(ahMount, 600);
  }

  function togglePanel(force, restoreFocus) {
    if (!panelEl) return;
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
    if (panelEl && panelEl.classList.contains("open")) {
      var f = frame();
      if (f && f.message && pnl.notice) pnl.notice = "";   // 帧带了结果文案（如「额度刷新完成」）：立即顶掉「正在刷新…」这类过时提示
      if (pnl.view === "list") renderList();
      renderHead(); renderMsg();
    }
  });
  zuAhDispose = function () {
    if (ahLoopTimer !== null) clearInterval(ahLoopTimer);
    ahLoopTimer = null;
    ahTimers.forEach(ahClearDelay);
    ahReleaseDom();
    ahStore.subs.length = 0;
    pnl.detailLoading = false; pnl.detailSeq++; pnl.keyBusy = false; pnl.keySeq++;
    delete window.__zuAhSubscribe;
    delete window.__zuAhFrame;
    delete window.__zuAhHelpers;
    delete window.__zuAhDetail;
    delete window.__zuAhOpenSettings;
  };
  if (previousFrame) window.__zuAhFrame(previousFrame);
  /* 首帧由主进程在浮层注入后推送（injectOverlay → ahPushFrame）：胶囊不发启动请求，默认关闭零请求（规格 §1）。 */
})();
