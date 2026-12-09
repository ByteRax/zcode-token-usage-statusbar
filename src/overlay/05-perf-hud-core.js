  /* ---------- RaxBox Performance 2.0 · HUD V4 核心投影（specs/raxbox-performance.md §7–§8）----------
   * 纯逻辑：状态机、采样环、报错横幅跟踪、展示模型。不碰 DOM、不起定时器、不发请求——输入由实例侧
   * （07/08）从既有真实视图装好，这里只做「证据 → 状态 → 模型」的确定性投影，VM 切片可直测。
   * 口径铁律（与经典格面并存，不暗改它）：
   *  · 无证据不造状态——「思考中」只在宿主有推理行时成立，没有字符流一律记「等待」；
   *    「重试」只认本轮内真实出现过、随后轮继续运行的报错横幅，不凭 retry_count 造倒计时；
   *  · 数值缺失显示「—」，不补 0，不拿历史轮的均值冒充最近一次请求；
   *  · 完成态主值 = 所选请求（默认最近一次有效请求，请求级），模型、时间、首字延迟／生成耗时／有效输出、
   *    同模型基准、耗时构成与它出自同一条请求；会话均速只作辅值；Chip 完成态（该轮真实速度或数据库最近一段）
   *    原样不动。
   *  V4.1（Interactive Request Timeline）：趋势池与基准池解耦——趋势池是当前会话最近 N 次有效请求（跨模型），
   *  基准池按所选请求自己的完成时刻往回看（不让之后的样本参与）；指针在绘图区移动即预览、点击即锁定。 */
  var ZU_HUD_LS_MODE = "zusage3.hudMode";
  var ZU_HUD_LS_LIVE = "zusage3.hudLive";
  var ZU_HUD_RING_MS = 120000;        // 采样环窗口：120 秒
  var ZU_HUD_RING_STEP_MS = 500;      // 采样最小间隔：2Hz
  var ZU_HUD_RING_MAX = 240;          // 每活跃分支点数上限（120s × 2Hz）
  var ZU_HUD_CHART_MS = 30000;        // HUD 上画出的采样窗口：30 秒
  var ZU_HUD_CHART_MIN_MS = 10000;    // 刚开始采样时横轴的最短跨度（免得前几个点挤在最右一小段里）
  var ZU_HUD_ENRICH_TTL_MS = 10000;   // 请求级明细的缓存有效期
  /* 请求级明细的在途上限。必须比主进程请求通道最慢的正常路径长：窗口可见但没有焦点时通道 5 秒才
   * 排空一次（主进程规则 28；悬停并不会让窗口获得焦点），排空后还要拉起 Python；浮层刚热重载后的
   * 第一次也要 5 到 14 秒。原值 5 秒会抢在回包之前判超时，先谎报「暂不可用」、几秒后回包到了又
   * 自愈（真实宿主实测）。15 秒仍留得住「通道死了」的兜底：超时后照常退避 30 秒，迟到的回包照常收。 */
  var ZU_HUD_ENRICH_TIMEOUT_MS = 15000;
  var ZU_HUD_BANNER_FAST_MS = 500;    // 报错横幅在场时的复询间隔（要抓到它消失＝轮已续跑）
  var ZU_HUD_BANNER_SLOW_MS = 2000;   // 平时（上次未见横幅）的复询间隔
  var ZU_HUD_SUB_FRESH_MS = 3000;     // 子代理槽位速率的新鲜度（与精简 chip 同口径）
  /* V4.1 请求趋势：绘图区左右／上下内留白（百分比），首尾与最高最低的点不贴边（左右各 3%，折线铺到
   * 纵轴刻度右侧、与设计图一致；刻度列宽在视图层的 CSS 里）；图例最多列出的模型数，其余折成「+N」
   * （窄屏上限由 CSS 媒体查询切换，这里给两套数字）。 */
  var ZU_HUD_NOTE_HOLD_MS = 8000;   // 「锁定的请求滑出窗口」提示的停留时长
  var ZU_HUD_XPAD = 3, ZU_HUD_YPAD = 12;
  var ZU_HUD_LEGEND_MAX = 4, ZU_HUD_LEGEND_NARROW = 2;
  /* 执行阶段固定语义色（文本／符号双编码，色只作第二通道）：完成与生成绿、等待与重试琥珀、思考蓝、工具紫、
   * 子代理蓝、取消／陈旧／空灰、错误红。速度数值本身沿用十档色（band 类），不走这张表；
   * 其余主值（时长、个数）按这张表着色（原型各状态的主值色）。 */
  var ZU_HUD_PHASE_COLOR = { idle: "success", generate: "success", wait: "warning", think: "info", tool: "purple",
    toolgroup: "purple", skill: "purple", agent: "info", retry: "warning", fail: "danger", cancel: "faint",
    stale: "faint", empty: "faint" };
  var ZU_HUD_HERO_COLOR_STATES = { wait: 1, think: 1, tool: 1, toolgroup: 1, skill: 1, agent: 1, retry: 1 };
  var ZU_HUD_STATE_LABEL = {
    idle: ["最近完成", "Done"], generate: ["生成中", "Generating"], wait: ["等待响应", "Waiting"],
    think: ["思考中", "Thinking"], tool: ["工具执行中", "Tool running"], toolgroup: ["工具组执行中", "Tool group running"],
    skill: ["技能执行中", "Skill running"], agent: ["子代理并行执行", "Sub-agents running"], retry: ["请求重试", "Retrying"],
    fail: ["请求失败", "Failed"], cancel: ["已取消", "Cancelled"], stale: ["数据已陈旧", "Stale"], empty: ["暂无性能数据", "No data"]
  };
  var ZU_HUD_ERROR_LABEL = { rate_limited: ["限流", "rate limited"], unknown: ["未知类别", "unknown class"] };
  var ZU_HUD_TOOL_CLASS_LABEL = { terminal: ["终端", "terminal"], file: ["文件", "file"], search: ["搜索", "search"],
    skill: ["技能", "skill"], other: ["工具", "tool"] };
  /* 工具类别白名单（与性能域 CLI 的映射同构；查自有键，原型链键名不放行）。HUD 只显示类别，不显示工具名。 */
  var ZU_HUD_TOOLS_TERMINAL = { Bash: 1, bash: 1, shell: 1, Shell: 1, PowerShell: 1, powershell: 1, cmd: 1, Terminal: 1,
    execute_command: 1, run_terminal_cmd: 1 };
  var ZU_HUD_TOOLS_FILE = { Read: 1, read: 1, Edit: 1, edit: 1, Write: 1, write: 1, MultiEdit: 1, NotebookEdit: 1, Create: 1,
    Delete: 1, Move: 1, apply_patch: 1, str_replace_editor: 1, view: 1, create_file: 1 };
  var ZU_HUD_TOOLS_SEARCH = { Grep: 1, grep: 1, Glob: 1, glob: 1, LS: 1, ListDir: 1, list_dir: 1, WebSearch: 1, WebFetch: 1,
    ToolSearch: 1, search_files: 1, find_file: 1, file_search: 1, web_search: 1 };
  var ZU_HUD_TOOLS_SKILL = { Skill: 1, skill: 1, load_skill: 1 };

  /* 三态读取（纯函数）：缺键／损坏／其它值一律经典（缺字段用默认、非法算损坏、显式选择才生效）。
   * 写入只经 zuHudSetMode／zuHudSetLive（JSON.stringify 的 "v4"／false），读取按同一字面量逐字比。 */
  function zuHudReadMode(raw) { return raw === '"v4"' ? "v4" : "classic"; }
  /* 实时采样默认开；只有字面量 false 才是关。 */
  function zuHudReadLive(raw) { return raw !== "false"; }
  /* 偏好缓存：首次使用时读一次 localStorage（热重载后新一代重读），写入时同步更新——不往 00 的
   * state 初值里加字段，VM 切片沙箱缺 05 分片时 00 的开机路径不受影响。 */
  var ZU_HUD_PREF = { at: 0, mode: "classic", live: true };
  function zuHudPrefs() {
    if (!ZU_HUD_PREF.at) {
      ZU_HUD_PREF.at = 1;
      try {
        if (typeof localStorage !== "undefined" && localStorage) {
          ZU_HUD_PREF.mode = zuHudReadMode(localStorage.getItem(ZU_HUD_LS_MODE));
          ZU_HUD_PREF.live = zuHudReadLive(localStorage.getItem(ZU_HUD_LS_LIVE));
        }
      } catch (e) { }
    }
    return ZU_HUD_PREF;
  }
  function zuHudOn() { return zuHudPrefs().mode === "v4"; }
  function zuHudLiveOn() { return zuHudPrefs().live; }
  function zuHudSetMode(mode) {
    ZU_HUD_PREF.mode = mode === "v4" ? "v4" : "classic";
    ZU_HUD_PREF.at = 1;
    try { if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(ZU_HUD_LS_MODE, JSON.stringify(ZU_HUD_PREF.mode)); } catch (e) { }
    return ZU_HUD_PREF.mode;
  }
  function zuHudSetLive(on) {
    ZU_HUD_PREF.live = !!on;
    ZU_HUD_PREF.at = 1;
    try { if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(ZU_HUD_LS_LIVE, JSON.stringify(ZU_HUD_PREF.live)); } catch (e) { }
    return ZU_HUD_PREF.live;
  }
  /* 每个浮层实例一份的 HUD 运行态（实例一级声明，随实例销毁；不落盘）。 */
  function zuHudState() {
    return { ring: { t: [], v: [] }, errTurn: "", errCount: 0, errOn: false, errCode: "", errCls: "",
      banner: null, bannerAt: 0, state: "", since: 0, turnKey: "",
      enrich: "none", enrichReason: "", enrichAt: 0, enrichSid: "", enrichReqAt: 0, enrichData: null,
      enrichNextAt: 0, enrichPending: false,
      classicHold: false, shownSid: "", model: null,
      /* V4.1：selId＝正在查看的请求 id（悬停或锁定），lockId＝点击锁定的请求，hoverIdx＝指针命中序号（-1 不在绘图区），
       * segMode＝耗时构成的范围（turn 所属轮次｜request 请求自身），input＝最近一次装配好的输入（就地重算用） */
      selId: "", lockId: "", selLock: false, hoverIdx: -1, segMode: "turn", evicted: false, evictedAt: 0, input: null };
  }
  /* 宿主报错码 → 白名单类别：1302 是宿主源码实锤的限流码（05-chat-error-retry 同源）；其余一律「未知类别」，不猜。 */
  function zuHudErrorClass(code) {
    return String(code == null ? "" : code) === "1302" ? "rate_limited" : "unknown";
  }
  /* 报错横幅跟踪：横幅「出现 → 消失而轮仍在跑」是实时链路里唯一的重试证据。换轮即清零。 */
  function zuHudErrorTrack(hud, banner, turnKey) {
    if (!hud) return;
    if ((turnKey || "") !== hud.errTurn) {
      hud.errTurn = turnKey || ""; hud.errCount = 0; hud.errOn = false; hud.errCode = ""; hud.errCls = "";
    }
    hud.banner = banner || null;
    if (banner) {
      if (!hud.errOn) { hud.errOn = true; hud.errCount++; }
      hud.errCode = String(banner.code == null ? "" : banner.code);
      hud.errCls = banner.cls || zuHudErrorClass(banner.code);
    } else if (hud.errOn) {
      hud.errOn = false;
    }
  }
  /* 采样环：只在有有限非负估值时记点；点间隔不小于 STEP（2Hz），窗口外的点丢弃，总量有界。 */
  function zuHudRingPush(hud, now, value) {
    var r = hud && hud.ring;
    if (!r || typeof value !== "number" || !isFinite(value) || value < 0) return false;
    var n = r.t.length;
    if (n && now - r.t[n - 1] < ZU_HUD_RING_STEP_MS) return false;
    var lo = now - ZU_HUD_RING_MS;
    while (r.t.length && (r.t[0] < lo || r.t.length >= ZU_HUD_RING_MAX)) { r.t.shift(); r.v.shift(); }
    r.t.push(now); r.v.push(value);
    return true;
  }
  function zuHudRingClear(hud) {
    if (hud && hud.ring) { hud.ring.t.length = 0; hud.ring.v.length = 0; }
  }
  /* 取最近 windowMs 内的采样，横坐标归一成 0..1，纵轴给原始值域（映射由画图方决定）。 */
  function zuHudRingSeries(hud, now, windowMs) {
    var r = hud && hud.ring, win = windowMs > 0 ? windowMs : ZU_HUD_CHART_MS, lo = now - win, pts = [], i;
    if (!r) return { n: 0, pts: [], min: 0, max: 0, span: win };
    for (i = 0; i < r.t.length; i++) if (r.t[i] >= lo) break;   // i = 窗口内最早的点（采样按时间有序，从前向后找）
    var span = i < r.t.length ? Math.min(win, Math.max(ZU_HUD_CHART_MIN_MS, now - r.t[i])) : win;   // 刚开始采时按已采跨度铺满（不短于 10 秒）
    lo = now - span;
    for (i = 0; i < r.t.length; i++) {
      if (r.t[i] < lo) continue;
      pts.push({ x: span ? (r.t[i] - lo) / span : 0, y: r.v[i] });
    }
    return { n: pts.length, pts: pts, min: zuHudMin(pts), max: zuHudMax(pts), span: span };
  }
  function zuHudIsNum(v) { return typeof v === "number" && isFinite(v); }
  function zuHudPos(v) { return zuHudIsNum(v) && v > 0 ? v : 0; }
  function zuHudMin(pts) { var m = Infinity; for (var i = 0; i < pts.length; i++) if (pts[i].y < m) m = pts[i].y; return pts.length ? m : 0; }
  function zuHudMax(pts) { var m = -Infinity; for (var i = 0; i < pts.length; i++) if (pts[i].y > m) m = pts[i].y; return pts.length ? m : 0; }
  function zuHudMedian(values) {
    var a = [], i;
    for (i = 0; i < values.length; i++) if (zuHudIsNum(values[i])) a.push(values[i]);
    a.sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function zuHudPct(cur, base) {
    if (!zuHudPos(cur) || !zuHudPos(base)) return null;
    return (cur - base) / base * 100;
  }
  function zuHudToolClassOf(name) {
    var n = String(name == null ? "" : name), own = Object.prototype.hasOwnProperty;
    if (own.call(ZU_HUD_TOOLS_SKILL, n)) return "skill";
    if (own.call(ZU_HUD_TOOLS_TERMINAL, n)) return "terminal";
    if (own.call(ZU_HUD_TOOLS_FILE, n)) return "file";
    if (own.call(ZU_HUD_TOOLS_SEARCH, n)) return "search";
    return "other";
  }
  /* 状态机：按证据的强弱排序，先判最确定的。返回 ZU_HUD_STATE_LABEL 里的一个键。 */
  function zuHudDecide(input) {
    var sv = input.speedView || null, st = input.stats || null;
    if (input.stale) return "stale";
    if (input.banner) return "fail";
    var live = !!(input.live && st && !st.complete);
    if (!live && !input.hasData) return "empty";
    if (live) {
      if (input.errCount > 0) return "retry";                       // 本轮见过报错、现在又在跑
      if ((sv && sv.kind === "subagent") || (input.runningSubagents | 0) > 0) return "agent";
      if (sv && (sv.kind === "tool" || sv.kind === "toolgroup" || sv.kind === "skill")) return sv.kind;
      /* 思考只认宿主的推理行：实例侧已判定时用它的结论，否则看 tracker 的行种类集合里有没有 reasoning */
      var reasoning = typeof input.hasReasoning === "boolean" ? input.hasReasoning
        : !!(st.phase === "thinking" && Array.isArray(st.kinds) && st.kinds.indexOf("reasoning") >= 0);
      if (st.phase === "thinking" && reasoning) return "think";
      if (sv && sv.kind === "estimate") return "generate";
      return "wait";                                                 // 轮在跑，但尚无可见输出
    }
    if (st && st.complete && st.state === "completedInterrupted") return "cancel";
    if (st && st.complete && st.state === "failed") return "fail";
    return "idle";
  }
  /* 子代理活动行：速率新鲜度与精简 chip 同口径（3 秒内的槽位估值才算「生成中」），名称沿用子代理行
   * tooltip 的同一来源；取不到名称时只给会话 id 尾号。 */
  function zuHudSubRows(input, maxRows) {
    var stats = input.stats || {}, sids = Array.isArray(stats.runningSubagents) ? stats.runningSubagents : [];
    var slots = input.subSlots || {}, list = input.subList || [], now = input.now, rows = [], i, j;
    for (i = 0; i < sids.length && rows.length < maxRows; i++) {
      var sid = sids[i], sl = slots[sid] || null;
      var fresh = !!(sl && zuHudPos(sl.rate) && now - sl.at >= 0 && now - sl.at <= ZU_HUD_SUB_FRESH_MS);
      var label = "";
      for (j = 0; j < list.length && !label; j++) {
        if (list[j] && list[j].sid === sid) label = String(list[j].task || list[j].title || "").trim();
      }
      if (!label) label = L("子代理 …", "agent …") + String(sid).slice(-4);
      if (label.length > 24) label = label.slice(0, 24) + "…";
      rows.push({ label: label, status: fresh ? L("生成中", "Generating") : L("等待响应", "Waiting"),
        value: fresh ? L("估 ", "est ") + sl.rate.toFixed(1) + L(" t/s", " t/s") : "—", color: fresh ? "success" : "warning" });
    }
    return rows;
  }
  function zuHudClock(ms) {
    if (!zuHudPos(ms)) return "";
    var dt = new Date(ms);
    return (dt.getHours() < 10 ? "0" : "") + dt.getHours() + ":" + (dt.getMinutes() < 10 ? "0" : "") + dt.getMinutes();
  }
  function zuHudSec(ms) { return zuHudPos(ms) ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s" : null; }
  function zuHudTpsText(v) { return zuHudPos(v) ? v.toFixed(1) + L(" t/s", " t/s") : null; }
  /* 最近一轮耗时构成：六桶里只画有值的桶；性能域给的是互斥分桶（之和＝墙钟）。 */
  /* 最近一轮耗时构成：性能域的互斥分桶归成五段（生成／等待／工具／重叠／其他与未知），之和＝墙钟。 */
  function zuHudSegments(comp, time) {
    var ms = function (k) { return comp ? zuHudPos(comp[k]) : 0; };
    var def = [["generation", "generation", "success"], ["waiting", "waiting", "warning"], ["tool", "tool", "purple"],
      ["overlap", "overlap", "info"], ["rest", "other+unknown", "faint"]];
    var out = [], i;
    for (i = 0; i < def.length; i++) {
      var v = def[i][1] === "other+unknown" ? ms("other") + ms("unknown") : ms(def[i][1]);
      if (v > 0) out.push({ key: def[i][0], ms: v, color: def[i][2], label: zuHudSegLabel(def[i][0]), text: time(v) || "" });
    }
    return out;
  }
  function zuHudSegLabel(key) {
    var l = { generation: ["生成", "generation"], waiting: ["等待", "waiting"], tool: ["工具", "tool"], overlap: ["重叠", "overlap"], rest: ["其他与未知", "other/unknown"] };
    return L.apply(null, l[key] || l.rest);
  }

  /* ---------- V4.1 请求趋势（纯函数）---------- */
  /* 趋势数据池：当前会话最近 N 次有效主请求，跨模型。来源是性能域信封的 requests；旧信封（旧主进程或旧查询层）
   * 没有这一项时退回同组 trend——那时只有最近一条能配顶层 baseline（它是「到现在」的，套到更早的请求上
   * 会让之后的样本参与比较，所以不给）。耗时构成池按轮 id 建映射，顶层 turn 是它的一部分。 */
  function zuHudPool(en) {
    var d = en && en.state === "ready" && en.data ? en.data : null;
    var items = [], turns = {}, src = "none", i;
    function baseOf(b) {   // 两种信封形状：按请求的 {tps_p50,…} 与顶层的 {tps:{p50,n}}
      if (!b || typeof b !== "object") return null;
      var tps = zuHudIsNum(b.tps_p50) ? b.tps_p50 : (b.tps && zuHudIsNum(b.tps.p50) ? b.tps.p50 : null);
      return { n: b.n | 0, tps_p50: tps };
    }
    function item(r, provider, model, base) {
      if (!r || !zuHudIsNum(r.tps) || r.tps < 0) return;
      items.push({ id: String(r.id == null ? "" : r.id), at: zuHudPos(r.at) || null, turnId: r.turn_id == null ? "" : String(r.turn_id),
        provider: provider == null ? "" : String(provider), model: model == null ? "" : String(model), windowFrom: r.window_from || "",
        tps: r.tps, ttftMs: zuHudIsNum(r.ttft_ms) && r.ttft_ms > 0 ? r.ttft_ms : null,
        genMs: zuHudPos(r.gen_ms) || null, outputTokens: zuHudIsNum(r.output_tokens) ? r.output_tokens : null,
        e2eMs: zuHudPos(r.e2e_ms) || null, firstTokenAt: zuHudPos(r.first_token_at) || null, baseline: baseOf(base) });
    }
    if (d && d.requests && Array.isArray(d.requests.items)) {
      src = "requests";
      for (i = 0; i < d.requests.items.length; i++) { var it = d.requests.items[i]; item(it, it && it.provider_id, it && it.model_id, it && it.baseline); }
    } else if (d && d.trend && Array.isArray(d.trend.samples)) {
      src = "trend";
      var g = d.trend.group || {};
      for (i = 0; i < d.trend.samples.length; i++) item(d.trend.samples[i], g.provider_id, g.model_id, i === d.trend.samples.length - 1 ? d.baseline : null);
    }
    if (d && Array.isArray(d.turns)) for (i = 0; i < d.turns.length; i++) if (d.turns[i] && d.turns[i].turn_id != null) turns[String(d.turns[i].turn_id)] = d.turns[i];
    if (d && d.turn && d.turn.turn_id != null && !turns[String(d.turn.turn_id)]) turns[String(d.turn.turn_id)] = d.turn;
    return { items: items, turns: turns, src: src, truncated: !!(d && d.requests && d.requests.truncated) };
  }
  function zuHudFindIdx(items, id) {
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return i;
    return -1;
  }
  /* 模型身份键与 V3 同一规则（provider\x1fmodel；provider 缺失是空段，与经典速度卡的 mkeys 同键同色），颜色直接
   * 复用 V3 的固定调色板：同身份恒同色，A → B → A 时 A 回到原色。切片的 VM 沙箱里没有 04 分片时颜色为空串（不猜色）。 */
  function zuHudModelKey(it) { return (it.provider || "") + "\x1f" + (it.model || ""); }
  function zuHudModelColor(key) { return typeof spd3Color === "function" ? spd3Color(key) : ""; }
  /* 模型简称：与另一个可见模型共享的前缀够长（≥2 段，或 ≥6 个字符）才去掉，剩下的太短或与别的简称撞名就保留全名。
   * GLM-5.3-FlashX／GLM-5.3-Flash → FlashX／Flash；GLM-5.4 只与前两者共享「GLM」，保留全名。 */
  function zuHudShortNames(names) {
    var toks = [], out = [], i, j, k, best, cand, prefixLen;
    for (i = 0; i < names.length; i++) toks.push(String(names[i]).split("-"));
    for (i = 0; i < names.length; i++) {
      best = 0;
      for (j = 0; j < names.length; j++) {
        if (j === i) continue;
        for (k = 0; k < toks[i].length && k < toks[j].length && toks[i][k] === toks[j][k]; k++) { }
        if (k > best && k < toks[i].length) best = k;
      }
      cand = best ? toks[i].slice(best).join("-") : "";
      prefixLen = best ? toks[i].slice(0, best).join("-").length : 0;
      out.push(best && (best >= 2 || prefixLen >= 6) && cand.length >= 3 ? cand : String(names[i]));
    }
    for (i = 0; i < out.length; i++) for (j = 0; j < out.length; j++)   // 撞名的简称退回全名
      if (i !== j && out[i] === out[j] && out[i] !== String(names[i])) out[i] = String(names[i]);
    return out;
  }
  /* 图例：窗口内出现过的模型，按首次出现（旧 → 新）的顺序；不出现的不列。列几个由视图层按宽度裁。
   * 颜色取 V3 的固定映射；V3 是 10 色哈希，两个模型可能撞色（图例与数据点就分不清了）——撞色时按身份键排序，
   * 后者顺延到同一调色板里下一个没用过的颜色。先按谁的顺序只看身份键，所以同一组可见模型的配色是确定的，
   * 不随它们在窗口里谁先出现而变；调色板全用光就维持原色。 */
  function zuHudLegend(items) {
    var seen = {}, list = [], i, key;
    for (i = 0; i < items.length; i++) {
      key = zuHudModelKey(items[i]);
      if (seen[key]) continue;
      seen[key] = 1;
      list.push({ key: key, name: items[i].model || L("模型未知", "unknown model"), provider: items[i].provider });
    }
    var shorts = zuHudShortNames(list.map(function (l) { return l.name; }));
    var order = list.map(function (l, k) { return k; }).sort(function (x, y) { return list[x].key < list[y].key ? -1 : list[x].key > list[y].key ? 1 : 0; });
    var used = {}, pal = typeof SPD3_PALETTE !== "undefined" && SPD3_PALETTE && SPD3_PALETTE.length ? SPD3_PALETTE : null;
    for (i = 0; i < order.length; i++) {
      var l = list[order[i]], col = zuHudModelColor(l.key), k, cand;
      if (col && used[col] && pal) {
        for (k = 1; k < pal.length; k++) {
          cand = pal[(pal.indexOf(col) + k) % pal.length];
          if (!used[cand]) { col = cand; break; }
        }
      }
      if (col) used[col] = 1;
      l.color = col;
    }
    for (i = 0; i < list.length; i++) list[i].short = shorts[i];
    return list;
  }
  /* 有效输出：千位分隔的完整数字（3,269）；十万以上交给统一格式器压缩（23.5K／万），免得撑破三列。 */
  function zuHudTokText(v, tok) {
    if (!zuHudIsNum(v) || v < 0) return tok ? tok(v) : "—";
    if (v < 100000 && Math.floor(v) === v) return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return tok ? tok(v) : String(v);
  }
  /* 纵轴：按实际数据的最低、最高值各自向外取整（70.5 → 70，205 → 210），留白靠绘图区的内边距；
   * 全部相同或太靠近时上下各让一档，线画在中间。 */
  function zuHudStep(v) { var a = Math.abs(v) || 1; return Math.pow(10, Math.floor(Math.log(a) / Math.LN10 + 1e-9) - 1); }   // +1e-9 扶正浮点误差：1e6 的 log10 会算成 5.999…
  function zuHudBounds(lo, hi) {
    if (!(hi >= lo)) { lo = 0; hi = 1; }
    var a = Math.floor(lo / zuHudStep(lo) + 1e-9) * zuHudStep(lo), b = Math.ceil(hi / zuHudStep(hi) - 1e-9) * zuHudStep(hi);
    if (lo === hi || !(b > a)) { var st = zuHudStep(hi); a = lo - st; b = hi + st; }   // 全部同速（或挤在同一格里）：上下各让一档，线落在正中（100.04 这种不在整档上的值靠取整并不对称）
    if (lo >= 0 && a < 0) { a = 0; if (!(b > 0)) b = zuHudStep(hi); }   // 数据非负时下界不落到负数（全为 0 时上面会让出 −0.1）
    return { lo: a, hi: b };
  }
  /* 请求钟点：当天只给时分，跨日补月日，跨年补年；完整时间由视图层放进 title 与无障碍描述。 */
  function zuHudStamp(ms, now) {
    if (!zuHudPos(ms)) return "";
    var d = new Date(ms), t = new Date(zuHudPos(now) ? now : ms), pad = function (n) { return (n < 10 ? "0" : "") + n; };
    var hm = pad(d.getHours()) + ":" + pad(d.getMinutes());
    if (d.getFullYear() !== t.getFullYear()) return d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate() + " " + hm;
    if (zuHudDayStart(d) !== zuHudDayStart(t)) return (d.getMonth() + 1) + "/" + d.getDate() + " " + hm;
    return hm;
  }
  function zuHudDayStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
  /* 请求自身的耗时构成（互斥三段，之和＝端到端）：首字等待、有效生成窗口、其余可确认的时间。窗口口径是
   * start（思考前置）的请求，等待落在生成窗口之内，不另计；首字时刻拿不到就不出「等待」段，余量记「其他与未知」。 */
  function zuHudRequestSegments(it, time) {
    if (!it) return null;
    var e2e = it.e2eMs, gen = it.genMs, segs = [], wait = null;
    if (it.windowFrom !== "start") {
      if (it.ttftMs) wait = it.ttftMs;
      else if (it.firstTokenAt && e2e && it.at) wait = it.firstTokenAt - (it.at - e2e);
      if (!(wait > 0)) wait = null;
    }
    if (wait) segs.push({ key: "waiting", ms: wait, color: "warning", label: L("等待", "waiting"), text: time(wait) || "" });
    if (gen) segs.push({ key: "generation", ms: gen, color: "success", label: L("生成", "generation"), text: time(gen) || "" });
    var known = (wait || 0) + (gen || 0);
    if (e2e > known) segs.push({ key: "other", ms: e2e - known, color: "faint",
      label: L(wait != null ? "其他" : "其他与未知", wait != null ? "other" : "other/unknown"), text: time(e2e - known) || "" });
    /* 窗口口径是 start（思考前置）的请求，等待落在生成窗口之内、不另计——这不叫「不完整」；缺起止时刻、
     * 或首字口径的请求拿不到首字时刻（余量只能记「其他与未知」）才算 */
    var partial = !(e2e && gen) || (it.windowFrom !== "start" && wait == null) || (e2e && known > e2e);   // 后项：等待＋生成超过端到端（数据自相矛盾）
    if (!segs.length) return null;
    return { segments: segs, wall: time(e2e) || "—", partial: partial,
      note: L("这条请求缺首字或起止时刻，耗时构成不完整", "This request lacks a first-token or start/end timestamp; the time breakdown is incomplete") };
  }
  /* 请求级时长（首字延迟、生成耗时、请求自身耗时构成的各段与总和）：一分钟以内保留一位小数（6.4s、46.4s），
   * 一分钟以上交给统一格式器（1:08）。同一条请求的几个数字用同一个格式，不打架。 */
  function zuHudDur(ms, time) { return zuHudPos(ms) ? (ms < 60000 ? (ms / 1000).toFixed(1) + "s" : (time(ms) || "")) : null; }

  /* 展示模型：输入 = 实例侧装好的真实视图，输出 = 纯数据（HTML 构造与就地刷新都只读它）。
   * enrich.state ∈ none｜loading｜ready｜unavailable｜error｜unsupported；只有 ready 时 data 可用。 */
  function zuHudModel(input) {
    var langEn = !!(typeof state !== "undefined" && state && state.lang === "en");
    var fmt = input.fmt || {}, now = input.now;
    var time = typeof fmt.time === "function" ? fmt.time : zuHudBlank;
    var num = typeof fmt.num === "function" ? fmt.num : zuHudBlank;
    var tok = typeof fmt.tok === "function" ? fmt.tok : zuHudBlank;
    var count = typeof fmt.count === "function" ? fmt.count : zuHudStr;
    var en = input.enrich || null, ready = !!(en && en.state === "ready" && en.data);
    var d = ready ? en.data : null;
    var latest = d && d.latest_request || null, tools = d && d.tools || null;
    var base = d && d.baseline || null;   // 等待态的首字延迟基准（同组、到现在）
    var pool = zuHudPool(en), items = pool.items;
    /* 「锁定滑出窗口」的提示保持一段时间：淘汰那一拍之后面板仍然讲得通为什么回到了最新请求 */
    var evicted = !!input.evicted || (zuHudPos(input.evictedAt) && now - input.evictedAt < ZU_HUD_NOTE_HOLD_MS);
    var sess = input.sess || {}, lastRate = sess.last || null, lt = input.lt || {};
    var sv = input.speedView || null, st = input.stats || null;
    /* 所选请求（V4.1）：悬停或锁定的那条；没有选择、或它已不在窗口里，就是最新的一条有效请求 */
    var selIdx = input.selId ? zuHudFindIdx(items, String(input.selId)) : -1;
    if (selIdx < 0 && items.length) selIdx = items.length - 1;
    var heroReq = selIdx >= 0 ? items[selIdx] : null;   // 主值与三项指标、基准、耗时构成同源
    var viewing = !!(heroReq && input.selId && heroReq.id === String(input.selId));   // 正在查看所选请求
    var heroTps = heroReq ? zuHudPos(heroReq.tps) : 0;
    var running = !!(input.live && st && !st.complete);
    /* 轮起点只认 tracker 的 startedAt／observedMs；两者都没有时 turnElapsed = -1，时长一律走「—」，不冒充 0.0s */
    var turnStart = running ? (zuHudPos(st.startedAt) || (zuHudPos(st.observedMs) ? now - st.observedMs : 0)) : 0;
    var turnElapsed = turnStart ? Math.max(0, now - turnStart) : -1;
    var since = zuHudPos(input.since) ? Math.max(0, now - input.since) : -1;   /* 状态起点未知：同上，时长一律「—」 */
    var frameTps = lastRate ? zuHudPos(lastRate.tps) : 0;
    var frameModel = lastRate && lastRate.model ? String(lastRate.model) : "";
    var heroModel = heroReq ? heroReq.model : frameModel;
    var bestTps = heroTps || frameTps;
    var runningSubs = input.runningSubagents | 0;
    var key = zuHudDecide(input);
    var live = key !== "idle" && key !== "cancel" && key !== "empty" && key !== "stale";
    /* 查看历史（悬停或锁定了某条请求）：面板换成完成态的同一套布局；状态标签换成「历史请求／已锁定请求」，
     * data-zu-hud-state 仍是真实状态（生成中就是生成中），另给 data-zu-hud-view 区分。悬停最新那条不算历史。 */
    /* 面板讲的就是「所选请求」：锁定的请求上悬停别的请求时显示的是预览的那条（标签「历史请求」），指针移出才回到
     * 「已锁定请求」。所以「锁定」只认所选请求本身就是锁定的那一条。 */
    var locked = !!(viewing && input.selLock && heroReq.id === String(input.lockId || input.selId));
    var histLabel = locked ? L("已锁定请求", "Locked request")
      : (viewing && selIdx < items.length - 1 ? L("历史请求", "History") : "");
    var layout = viewing ? "idle" : key, heroKey = viewing ? "idle" : key;
    var m = { state: key, view: viewing ? "history" : "state", color: histLabel ? "info" : (ZU_HUD_PHASE_COLOR[key] || ""),
      label: histLabel || L.apply(null, ZU_HUD_STATE_LABEL[key] || ZU_HUD_STATE_LABEL.idle),
      title: key === "generate" && !viewing ? L("实时性能", "Live performance") : L("生成性能", "Generation performance"),   /* 与原型一致：只有生成中叫「实时性能」 */
      hero: "—", unit: "", bandCls: "", heroColor: "", cap: "", capTone: "", capCls: "", cap2: "", sideV: "", sideL: "", sideTone: "", line2: "", time: "", timeFull: "",
      scope: "", evicted: evicted, pinned: !!input.pinned, center: !!input.centerAvail,   // 「性能洞察 ›」入口：设置中心在实例闭包里，由实例侧（07）告知在不在
      enrich: en ? en.state : "none", enrichReason: en && en.reason || "", metrics: [],
      chart: { mode: "none", n: 0, pts: [], min: 0, max: 0, cap: "", color: "success" }, body: { kind: "notice", tone: "", text: "" }, note: "" };
    function metric(label, value) { m.metrics.push({ label: label, value: value == null ? "—" : String(value) }); }
    /* 速度类主值（band 类）只走十档色；时长、个数类主值按状态色（原型各状态主值色）；「—」不着色 */
    function setHero(value, unit, bandCls) {
      m.hero = value; m.unit = unit || ""; m.bandCls = bandCls || "";
      m.heroColor = value !== "—" && ZU_HUD_HERO_COLOR_STATES[heroKey] ? (ZU_HUD_PHASE_COLOR[heroKey] || "") : "";   /* 带状态色的状态都不带档位类 */
    }
    function side(value, label) { m.sideV = value || "—"; m.sideL = label; }
    function activities(limit) {
      var mainEst = sv && sv.kind === "subagent" && zuHudPos(sv.speedValue);   /* 子代理在跑时主代理若也在出字：合计里含主代理自己的估算 */
      var rows = [{ label: L("主代理", "Main agent"), status: mainEst ? L("生成中", "Generating") : m.label, color: mainEst ? "success" : "info",
        value: mainEst ? L("估 ", "est ") + mainEst.toFixed(1) + L(" t/s", " t/s") : (time(turnElapsed) || "—") }]
        .concat(zuHudSubRows(input, limit));
      m.body = { kind: "activities", lead: L("当前活动", "Activity"), rows: rows.slice(0, limit),
        more: Math.max(0, runningSubs + 1 - Math.min(rows.length, limit)), note: L("最多显示 ", "Up to ") + limit + L(" 项", " items") };
    }
    function trendChart() {
      if (!en || en.state === "none" || en.state === "loading") { m.chart = { mode: "none", n: 0, pts: [], min: 0, max: 0, color: "success", cap: L("读取请求级趋势…", "Loading request trend…") }; return; }
      if (!ready) { m.chart = { mode: "none", n: 0, pts: [], min: 0, max: 0, color: "success", cap: L("趋势需要性能域的请求级数据", "Trend needs request-level data") }; return; }
      if (!items.length) { m.chart = { mode: "none", n: 0, pts: [], min: 0, max: 0, color: "success", cap: L("暂无生成速度记录", "No generation speed recorded yet") }; return; }
      var pts = [], lo = Infinity, hi = -Infinity, i, u;   // 点等距铺开（按请求顺序），单点落在最右（它就是「最近」）
      for (i = 0; i < items.length; i++) {
        u = items.length > 1 ? i / (items.length - 1) : 1;
        pts.push({ x: u, y: items[i].tps, key: zuHudModelKey(items[i]) });
        if (items[i].tps < lo) lo = items[i].tps;
        if (items[i].tps > hi) hi = items[i].tps;
      }
      var b = zuHudBounds(lo, hi);
      /* 1 个点也画（真实的单点，不造第二个），不再因「同组可比请求不足」藏掉整条趋势 */
      m.chart = { mode: "trend", n: items.length, pts: pts, items: items, lo: b.lo, hi: b.hi, min: lo, max: hi, color: "success", cap: "",
        xStart: zuHudStamp(items[0].at, now), selIdx: selIdx, hovering: input.hoverIdx === selIdx, locked: locked,
        legend: zuHudLegend(items), truncated: pool.truncated, src: pool.src };
    }
    function liveChart() {
      if (!zuHudLiveOn()) { m.chart = { mode: "none", n: 0, pts: [], min: 0, max: 0, color: "success", cap: L("实时采样已关闭", "Live sampling is off") }; return; }
      var s = input.ring || { n: 0, pts: [], min: 0, max: 0 };
      if (s.n < 2) { m.chart = { mode: "none", n: s.n, pts: [], min: 0, max: 0, color: "success", cap: L("采样中…", "Sampling…") }; return; }
      m.chart = { mode: "live", n: s.n, pts: s.pts, min: s.min, max: s.max, color: "success", cap: L("过去 30 秒 · 实时估算（按采样）", "Last 30s · live estimate (per sample)") };
    }
    function unavailableText() {
      var r = m.enrichReason;
      if (m.enrich === "none" || m.enrich === "loading") return L("正在读取请求级明细…", "Loading request-level details…");
      if (r === "restart_required" || r === "unknown_action") return L("请求级明细要等主进程载入性能域（完全退出并重启 ZCode 后可用）", "Request-level details need the performance domain in the main process (fully restart ZCode)");
      if (r === "remote_scope") return L("远端会话不提供请求级明细", "Request-level details are unavailable for remote sessions");
      if (r === "unsupported") return L("当前宿主不提供请求级计时", "This host does not provide request-level timing");
      return L("请求级明细暂不可用", "Request-level details are unavailable right now");
    }

    if (layout === "empty") {
      m.line2 = L("当前会话还没有可用的计时数据", "No timing data for this session yet");
      m.cap = L("缺失值不当作 0", "Missing values are never shown as 0");
      m.cap2 = sess.remote ? L("远端会话按宿主能力降级", "Remote sessions degrade by host capability") : L("历史能力按宿主降级", "History depends on host capability");
      metric(L("生成速度", "Speed"), null); metric(L("首字延迟", "TTFT"), null); metric(L("有效输出", "Output"), null);
      m.body = { kind: "notice", tone: "", text: L("完成首次请求后出现。", "Appears after the first request completes.") };
      return m;
    }
    if (layout === "stale") {
      var staleClock = zuHudClock(lastRate && lastRate.endedAt);
      m.line2 = sess.remote_error ? L("远端连接报错", "Remote error") : L("远端连接暂不可用", "Remote unavailable");
      m.cap = staleClock ? L("最后一次有效快照 ", "last valid snapshot ") + staleClock : L("远端数据暂不可用", "remote data unavailable");
      m.cap2 = L("不会用旧值冒充实时", "Old values are never presented as live");
      metric(L("最后实测", "Last measured"), zuHudTpsText(bestTps)); metric(L("刷新状态", "Refresh"), L("陈旧", "stale")); metric(L("覆盖", "Coverage"), L("部分", "partial"));
      m.time = staleClock;
      m.body = { kind: "notice", tone: "", text: (staleClock ? L("最后一次有效快照 ", "last valid snapshot ") + staleClock + "。" : "") +
        L("请求级明细在远端范围不可用；连接恢复后自动回到实时。", " Request-level details are unavailable for remote scopes; the live view resumes when the connection recovers.") };
      return m;
    }
    if (layout === "fail" || layout === "retry") {   // 只认 layout：查看历史时重试态不劫持面板（同 fail／generate）
      var errLabel = L.apply(null, ZU_HUD_ERROR_LABEL[input.errCls] || ZU_HUD_ERROR_LABEL.unknown), errCode = input.errCode || "";
      m.line2 = L("最近错误 · ", "last error · ") + errLabel + (errCode ? " (" + errCode + ")" : "");
      if (key === "retry") {
        m.cap = L("本轮已从报错恢复，继续运行", "turn resumed after the error");
        m.cap2 = L("退避时间未知", "backoff unknown");
        setHero(String(input.errCount | 0), L("次重试", "retries"));
        side(time(turnElapsed), L("本轮已运行", "turn running"));
        metric(L("已等待", "Waited"), time(since) || "—");
      } else {
        m.cap = L("宿主报错横幅在场", "host error banner present");
        m.cap2 = L("不推断服务端原因", "server cause not inferred");
        setHero("—", "", "");
        side(zuHudTpsText(bestTps) || "—", L("最后有效读数", "last valid reading"));
        var failRetries = latest && latest.status === "error" && zuHudIsNum(latest.retry_count) ? latest.retry_count : null;
        metric(L("重试次数", "Retries"), failRetries);
      }
      metric(L("本轮请求", "Requests"), zuHudIsNum(lt.requests) ? count(lt.requests) : null);
      metric(L("最近成功", "Last ok"), heroReq ? zuHudClock(heroReq.at) : (frameTps && lastRate.endedAt ? zuHudClock(lastRate.endedAt) : null));
      m.time = time(turnElapsed) || "";
      activities(4);
      return m;
    }
    if (layout === "cancel") {
      m.line2 = L("当前轮由用户取消", "Turn cancelled by the user");
      m.cap = L("取消不计服务端失败", "cancellations are not provider failures");
      m.cap2 = L("已完成的请求留在历史里", "completed requests remain in history");
      metric(L("最近实测", "Last measured"), zuHudTpsText(bestTps));
      metric(L("轮耗时", "Turn time"), time(st && st.durationMs) || "—");
      metric(L("结果", "Result"), L("取消", "cancelled"));
      m.time = zuHudClock(st && st.endedAt);
      m.body = { kind: "notice", tone: "", text: L("取消是独立终态：不进失败率，也不伪造速度。", "Cancelled is its own terminal state: not a failure, and no speed is invented.") };
      return m;
    }
    if (layout === "agent") {
      /* 活动数来自 tracker 的 runningSubagents（本轮）；「有记录的子代理数」取会话子代理明细的条数（sess.sub.list，
       * 一条一个已有完成行的子代理任务）——sess.sub.total 是 token 合计，不能当个数用。两者可能重叠
       * （运行中的子代理此前已完成过别的轮），所以分开展示，不相减凑「已完成」。 */
      var activeSubs = Math.max(runningSubs, 1), recorded = (input.subList && input.subList.length) | 0;
      setHero(String(activeSubs), L("活动代理", "active agents"));
      side(time(turnElapsed), L("本轮耗时", "turn time"));
      m.line2 = L("主代理与子代理可能同时运行", "main and sub-agents may run concurrently");
      m.cap = L("活动数不是任务完成百分比", "Activity count is not task progress");
      metric(L("运行中", "Active"), count(activeSubs)); metric(L("本轮耗时", "Turn time"), time(turnElapsed) || "—");
      metric(L("有记录的子代理", "Recorded agents"), count(recorded));
      activities(4);   /* 主加子至多 4 项（规格 §8、原型 hud-agent：最多显示 4 项） */
      return m;
    }
    if (layout === "tool" || layout === "toolgroup" || layout === "skill") {
      var clsKey = key === "skill" ? "skill" : key === "toolgroup" ? (sv.groupKind === "terminal" ? "terminal" : "search") : zuHudToolClassOf(sv.toolName);
      var clsLabel = L.apply(null, ZU_HUD_TOOL_CLASS_LABEL[clsKey] || ZU_HUD_TOOL_CLASS_LABEL.other);
      var kindLabel = key === "toolgroup" ? L("工具组", "tool group") : key === "skill" ? L("技能", "skill") : L("工具", "tool");
      var hist = tools && tools[clsKey] ? zuHudPos(tools[clsKey].p50_ms) : 0, el = zuHudPos(sv.elapsedMs), longRun = el > 120000;
      setHero(el ? time(el) || "—" : "—", "", "");   /* 工具刚起跑、宿主还没写 startedAt（无计时面）：经过时间留「—」 */
      m.line2 = (kindLabel === clsLabel ? clsLabel : kindLabel + " · " + clsLabel) + L(" · 仅显示脱敏类别", " · class only");   /* 技能的类别名就是「技能」，不重复 */
      m.cap = longRun ? L("本次工具运行较长", "long tool run") : L("工具在跑不代表卡死", "a running tool is not a hang");
      m.cap2 = hist ? L("同类历史中位 ", "class median ") + time(hist) + (el > hist * 3 ? L(" · 本次偏长", " · longer than usual") : "")
        : (ready ? "" : unavailableText());
      metric(L("本轮工具", "Tools this turn"), zuHudIsNum(lt.tool_calls) ? count(lt.tool_calls) : null);
      metric(L("活动工具", "Active"), "1");
      metric(L("历史中位", "Median"), hist ? time(hist) : null);
      m.body = { kind: "notice", tone: "warning", text: L("工具在跑不等于卡死；等它结束或由你手动停止。", "A running tool is not a hang; wait for it or stop it yourself.") };
      return m;
    }
    if (layout === "think") {
      setHero(time(since) || "—", "", "");
      m.line2 = L("宿主已提供推理行", "host reports reasoning");
      m.cap = L("未收到可见输出", "no visible output yet");
      side(zuHudTpsText(bestTps) || "—", L("最近实测", "last measured"));
      metric(L("思考经过", "Thinking for"), time(since) || "—"); metric(L("首可见字", "First visible"), "—");
      metric(L("最近实测", "Last measured"), zuHudTpsText(bestTps));
      m.body = { kind: "notice", tone: "", text: L("思考态只来自宿主的推理行；没有推理行时记为等待。", "The thinking state comes only from host reasoning rows; otherwise it is reported as waiting.") };
      return m;
    }
    if (layout === "generate") {
      var est = sv ? zuHudPos(sv.speedValue) : 0, band = est ? tpsBand(est) : null;
      setHero(est ? num(est, true) : "—", est ? L("估算 t/s", "est t/s") : "", sv && sv.cls || "");
      m.cap = L("实时字符估算 · 非最终实测", "live character estimate · not final");
      var reqN = input.sameTurn && zuHudIsNum(lt.requests) ? lt.requests + 1 : 0;
      m.line2 = (heroModel || L("模型未知", "unknown model")) + (reqN ? L(" · 本轮第 ", " · request #") + reqN + L(" 次请求", " this turn") : L(" · 本轮进行中", " · turn in progress"));
      if (turnElapsed >= 0) side(time(turnElapsed), L("本轮已运行", "turn running"));
      var c2t = zuHudPos(input.c2t), chars = st ? zuHudPos(st.totalCharacters) : 0;
      metric(L("本次已输出", "Output so far"), chars && c2t ? "≈" + tok(Math.round(chars / c2t)) : null);
      metric(L("本轮请求", "Requests"), reqN || (zuHudIsNum(lt.requests) ? count(lt.requests) : null));
      metric(L("活跃子代理", "Sub-agents"), count(runningSubs));
      liveChart();
      activities(4);
      if (!band) m.note = L("估算值无效，不判速度档", "estimate is invalid; no speed band");
      return m;
    }
    if (layout === "wait") {
      setHero(time(since) || "—", "", "");
      side(zuHudTpsText(bestTps) || "—", L("上次结果", "last result"));
      m.line2 = (heroModel || L("模型未知", "unknown model")) + L(" · 尚无首字", " · no first token yet");
      var ttP50 = base && base.ttft_ms ? zuHudPos(base.ttft_ms.p50) : 0, ttP90 = base && base.ttft_ms ? zuHudPos(base.ttft_ms.p90) : 0;
      if (ttP90 && since > ttP90) {
        m.note = L("已超过同组首字延迟 P90（", "exceeds the same-group TTFT P90 (") + zuHudSec(ttP90) + "）";
        m.cap = L("超过历史 TTFT P90（", "above the historical TTFT P90 (") + zuHudSec(ttP90) + "）"; m.capTone = "warning";
      } else {
        m.cap = L("等待原因无法确定", "the cause of waiting is unknown");
      }
      metric(L("本次等待", "Waited"), time(since) || "—");
      metric(L("历史中位", "TTFT median"), ttP50 ? zuHudSec(ttP50) : null);
      metric(L("历史 P90", "TTFT P90"), ttP90 ? zuHudSec(ttP90) : null);
      m.body = { kind: "notice", tone: "warning", text: m.note ? m.note + L("。无法确定具体等待原因。", ". The cause cannot be determined.") : L("等待原因无法确定；不把等待等同于思考。", "The cause of waiting is unknown; waiting is not treated as thinking.") };
      m.note = "";   // 这句已经在 cap 与正文里各说一次，不再进顶部的提示行
      return m;
    }
    /* 最近完成（idle）——查看历史时也走这一套：所有数字同取所选请求，会话均速不随选择变化 */
    var heroBand = heroTps ? tpsBand(heroTps) : (frameTps ? tpsBand(frameTps) : null);
    setHero(bestTps ? bestTps.toFixed(1) : "—", bestTps ? L(" t/s", " t/s") : "", heroBand ? heroBand.cls : "");
    m.cap = heroBand ? tpsBandText(heroBand) : (ready ? (latest && !items.length ? L("最近一次请求没有有效生成窗口", "latest request has no valid generation window")
      : L("暂无有效请求", "no valid request yet")) : unavailableText());
    if (heroBand) m.capCls = heroBand.cls;   // 档位文字与主值同一个速度色（设计图）
    /* 同模型基准（按所选请求自己的时刻往回看）：够门槛才谈相对中位——与中位差 5% 以上给箭头和百分比，5% 以内算持平；
     * 不够门槛就如实说，不拿别的模型顶替，也不把「持平」说成「样本不足」 */
    var bP50 = heroReq && heroReq.baseline ? zuHudPos(heroReq.baseline.tps_p50) : 0, pct = bP50 && heroTps ? zuHudPct(heroTps, bP50) : null;
    if (pct != null && Math.abs(pct) >= 0.05) side((pct > 0 ? "↑" : "↓") + Math.abs(pct).toFixed(1) + "%", L("较同模型中位速度", "vs same-model median"));
    else if (pct != null) { side(L("持平", "on par"), L("较同模型中位速度", "vs same-model median")); m.sideTone = "dim"; }
    else if (heroTps) { side(L("基准建立中", "Building baseline"), L("同模型样本不足", "too few same-model samples")); m.sideTone = "dim"; }   // 主值本身有效才谈基准
    m.cap2 = zuHudPos(sess.avg_tps) ? L("会话均速 ", "session avg ") + sess.avg_tps.toFixed(1) + L(" t/s", " t/s") : "";
    m.line2 = heroModel || L("模型未知", "unknown model");
    m.time = heroReq ? (zuHudStamp(heroReq.at, now) ? zuHudStamp(heroReq.at, now) + L(" · ", " · ") : "") + L("请求 ", "request ") + (selIdx + 1) + "/" + items.length : "";
    m.timeFull = heroReq && heroReq.at ? new Date(heroReq.at).toLocaleString() : "";
    trendChart();
    metric(L("首字延迟", "TTFT"), heroReq ? (heroReq.ttftMs ? zuHudDur(heroReq.ttftMs, time) : "—") : null);
    metric(L("生成耗时", "Generation"), heroReq && heroReq.genMs ? zuHudDur(heroReq.genMs, time) : null);
    metric(L("有效输出", "Output"), heroReq && heroReq.outputTokens != null ? zuHudTokText(heroReq.outputTokens, tok) : null);
    /* 耗时构成：范围由人选（默认所属轮次），内容跟着所选请求走；同一轮的请求看到同一份整轮构成 */
    m.scope = input.segMode === "request" ? "request" : "turn";
    var blk = null;
    if (heroReq && heroReq.turnId) blk = pool.turns[heroReq.turnId] || null;
    else if (heroReq && !heroReq.turnId && selIdx === items.length - 1 && pool.src === "trend" && d && d.turn) blk = d.turn;   // 旧信封：样本不带轮 id，最近一条配信封里的最近一轮
    if (m.scope === "turn") {
      /* 两种范围的时长同一个格式（zuHudDur：一分钟内一位小数，以上走统一格式器），与上面三项指标不打架 */
      var dur = function (ms) { return zuHudDur(ms, time) || ""; };
      if (blk && blk.composition) m.body = { kind: "segment", wallText: dur(blk.wall_ms) || "—", segments: zuHudSegments(blk.composition, dur), partial: !!(blk.coverage && blk.coverage.partial) };
      else m.body = { kind: "notice", tone: "", text: !ready ? unavailableText() : (!heroReq ? (latest ? L("最近一次请求没有有效生成窗口", "latest request has no valid generation window")
        : L("还没有有效的请求，暂无耗时构成", "No valid request yet; no time breakdown")) : (!heroReq.turnId ? L("这条请求没有所属轮次的记录", "This request has no turn record")
        : L("所属轮次还没有耗时构成（轮未结束或宿主没有记录）", "No time breakdown for this request's turn yet (turn still running or not recorded)"))) };
    } else {
      var rq = zuHudRequestSegments(heroReq, function (ms) { return zuHudDur(ms, time); });
      if (rq) m.body = { kind: "segment", wallText: rq.wall, segments: rq.segments, partial: rq.partial, note: rq.note };
      else m.body = { kind: "notice", tone: "", text: ready ? L("这条请求没有可用的计时", "No usable timing for this request") : unavailableText() };
    }
    if (evicted) m.note = L("已锁定的请求超出趋势窗口，已回到最近请求", "the locked request left the trend window; back to the latest");
    else if (ready && latest && heroReq && latest.id !== heroReq.id && !viewing) m.note = L("最近一次请求没有有效速度，显示的是上一次有效请求", "the latest request has no valid speed; showing the previous valid one");
    if (ready && latest && !heroReq) m.note = L("最近一次请求没有有效生成窗口", "latest request has no valid generation window");
    if (!evicted && ready && latest && zuHudIsNum(latest.retry_count) && latest.retry_count > 0 && (!heroReq || latest.id === heroReq.id)) m.note = L("最近一次请求经历 ", "latest request went through ") + latest.retry_count + L(" 次重试", " retries");
    return m;
  }
  function zuHudBlank() { return ""; }
  function zuHudStr(v) { return v == null ? "—" : String(v); }
