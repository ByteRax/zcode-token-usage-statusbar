  /* ---------- RaxBox Performance 2.0 · HUD V4 核心投影（specs/raxbox-performance.md §7–§8）----------
   * 纯逻辑：状态机、采样环、报错横幅跟踪、展示模型。不碰 DOM、不起定时器、不发请求——输入由实例侧
   * （07/08）从既有真实视图装好，这里只做「证据 → 状态 → 模型」的确定性投影，VM 切片可直测。
   * 口径铁律（与经典格面并存，不暗改它）：
   *  · 无证据不造状态——「思考中」只在宿主有推理行时成立，没有字符流一律记「等待」；
   *    「重试」只认本轮内真实出现过、随后轮继续运行的报错横幅，不凭 retry_count 造倒计时；
   *  · 数值缺失显示「—」，不补 0，不拿历史轮的均值冒充最近一次请求；
   *  · 完成态主值 = 所选请求（默认最近一次有效请求，请求级），模型、时间、出字前等待／生成耗时／有效输出、
   *    同模型基准、耗时构成与它出自同一条请求；会话均速只作辅值；Chip 完成态（该轮真实速度或数据库最近一段）
   *    原样不动。
   *  V4.1（Interactive Request Timeline）：趋势池与基准池解耦——趋势池是当前会话最近 N 次有效请求（跨模型），
   *  基准池按所选请求自己的完成时刻往回看（不让之后的样本参与）；指针在绘图区移动即预览、点击即锁定。 */
  var ZU_HUD_ENRICH_TTL_MS = 10000;   // 请求级明细的缓存有效期
  /* 请求级明细的在途上限。必须比主进程请求通道最慢的正常路径长：窗口可见但没有焦点时通道 5 秒才
   * 排空一次（主进程规则 28；悬停并不会让窗口获得焦点），排空后还要拉起 Python；浮层刚热重载后的
   * 第一次也要 5 到 14 秒。原值 5 秒会抢在回包之前判超时，先谎报「暂不可用」、几秒后回包到了又
   * 自愈（真实宿主实测）。15 秒仍留得住「通道死了」的兜底：超时后照常退避 30 秒，迟到的回包照常收。 */
  var ZU_HUD_ENRICH_TIMEOUT_MS = 15000;
  /* overview（今天/7天/30天）的在途上限：必须比性能域看门狗（20s）长，否则会抢在域自己回
   * timeout 之前判超时、重复发请求。只兜「回包真的丢了」（回调被 32 条上限挤掉/窗口走了）。 */
  var ZU_HUD_OV_TIMEOUT_MS = 25000;
  var ZU_HUD_BANNER_FAST_MS = 500;    // 报错横幅在场时的复询间隔（要抓到它消失＝轮已续跑）
  var ZU_HUD_BANNER_SLOW_MS = 2000;   // 平时（上次未见横幅）的复询间隔
  var ZU_HUD_SUB_FRESH_MS = 3000;     // 子代理槽位速率的新鲜度（与精简 chip 同口径）
  var ZU_HUD_NOTE_HOLD_MS = 8000;   // 「锁定的轮次滑出窗口」提示的停留时长
  /* V4.4 Turn Lens Compact 主图：绘图区左右／上下内留白（百分比），首尾与最高最低的点不贴边；
   * 主图每点一轮（最近 ≤20 个已完成轮，内核轮块直出），时间尺度四档（最近/今天/7天/30天）；
   * 图例最多列出的模型数，其余折成「+N」（窄屏上限由 CSS 媒体查询切换，这里给两套数字）。 */
  var ZU_HUD_XPAD = 3, ZU_HUD_YPAD = 12;
  var ZU_HUD_LEGEND_MAX = 4, ZU_HUD_LEGEND_NARROW = 3;   // 窄屏配额 2→3（V4.1 用户反馈：身份色要对得上号，三模型全列）
  var ZU_HUD_RANGES = ["recent", "today", "7d", "30d"];
  var ZU_HUD_RANGE_LABEL = { recent: ["最近", "Recent"], today: ["今天", "Today"], "7d": ["7天", "7d"], "30d": ["30天", "30d"] };
  var ZU_HUD_SLOW_FRAC = 0.8;         // 轮内偏慢门（V4.4 §17.3）：请求速度 < 本轮加权 × 0.8 记橙环，仅可比样本
  var ZU_HUD_BAR_FRAC = 0.18;         // 内嵌微柱最大高＝绘图区高的 18%（§13 建议 15%–20%）
  var ZU_HUD_BAR_OPACITY = "0.27";    // 微柱默认不透明度（§13）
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

  /* V4.4 起性能 HUD 是速度格悬停的唯一正式视图（经典速度卡退役，§23）：不再读偏好，
   * zusage3.hudMode／zusage3.hudLive 旧键残留无害（不读不写＝迁移幂等）。 */
  function zuHudOn() { return true; }
  /* 每个浮层实例一份的 HUD 运行态（实例一级声明，随实例销毁；不落盘）。 */
  function zuHudState() {
    return { errTurn: "", errCount: 0, errOn: false, errCode: "", errCls: "",
      banner: null, bannerAt: 0, state: "", since: 0, turnKey: "",
      enrich: "none", enrichReason: "", enrichAt: 0, enrichSid: "", enrichReqAt: 0, enrichData: null,
      enrichNextAt: 0, enrichPending: false,
      shownSid: "", model: null,
      /* V4.1/V4.4：selId＝正在查看的轮次或请求 id（悬停或锁定），lockId＝点击锁定的对象，
       * hoverIdx＝指针命中序号（-1 不在绘图区），range＝时间尺度（recent/today/7d/30d），
       * drillId＝正在逐次下钻的轮 id（空＝主趋势），input＝最近一次装配好的输入（就地重算用） */
      selId: "", lockId: "", selLock: false, hoverIdx: -1, range: "recent", drillId: "",
      focusModel: "",   // 图例聚焦（§16.4）：悬停/键盘聚焦模型 chips 时高亮含该模型的轮，纯视觉不改统计
      /* V4.5 双栏（specs/raxbox-performance.md §8 V4.5）：filterKey＝持久筛选（只看一个模型，点排行行／图例 chip 切换）；
       * rankSort＝排行排序（speed／share）；query＝搜索词；compareOn／compareIds＝比较模式与集合（2–3 个身份键）；
       * chartKind＝手动选的图种（空＝按档位默认）；gran＝最近档粒度（turn／request）；rankOpen＝窄屏排行覆盖页开着；
       * note＝左栏底部的一次性提示（最多 3 个、选择已丢失…），noteAt 是它的时刻 */
      filterKey: "", rankSort: "speed", query: "", compareOn: false, compareIds: [], chartKind: "", gran: "turn",
      rankOpen: false, rankNote: "", rankNoteAt: 0,
      evicted: false, evictedAt: 0, input: null };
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
  /* V4.4 主图几何纯函数（VM 切片可直测）---------- */
  /* Fritsch–Carlson 单调三次保形插值（§11.1）：严格过点、段间不过冲（贝塞尔控制点纵坐标
   * 夹在两端点之间）、平坦序列保持平坦。输入按 x 升序且互异（调用方过滤非有限值与重复 x）；
   * 返回每段的贝塞尔控制点（绝对坐标）数组：{cx1,cy1,cx2,cy2,x,y}——画图方把它拼成 C 指令。
   * 实现是 FC 的 Hermite 变体：相邻割线异号处切线置零；内点切线取相邻割线均值后按 FC 规则
   * 逐段限幅（幅值 ≤ 该点两侧割线的 3 倍）；端点用割线并限幅。两点与单点由调用方自理
   * （直线/只画点），n<2 返回 null。 */
  function zuHudMonotone(pts) {
    var n = pts.length, i;
    if (n < 3) return null;
    var dx = [], dl = [], m = [];
    for (i = 0; i < n - 1; i++) {
      dx.push(pts[i + 1].x - pts[i].x);
      dl.push(pts[i + 1].y - pts[i].y);
      m.push(dl[i] / dx[i]);
    }
    var t = [m[0]];
    for (i = 1; i < n - 1; i++) {
      if (m[i - 1] * m[i] <= 0) t.push(0);                 // 极值点：切线水平（保形关键）
      else {
        var v = (m[i - 1] + m[i]) / 2;
        var lim = 3 * Math.min(Math.abs(m[i - 1]), Math.abs(m[i]));   // FC 逐段限幅：骤降后平台不再过冲
        if (Math.abs(v) > lim) v = (v > 0 ? lim : -lim);
        t.push(v);
      }
    }
    t.push(m[n - 2]);
    var lim0 = 3 * Math.abs(m[0]);
    if (Math.abs(t[0]) > lim0) t[0] = (t[0] > 0 ? lim0 : -lim0);
    var limN = 3 * Math.abs(m[n - 2]);
    if (Math.abs(t[n - 1]) > limN) t[n - 1] = (t[n - 1] > 0 ? limN : -limN);
    var segs = [];
    for (i = 0; i < n - 1; i++) {
      var h = dx[i] / 3;
      segs.push({ cx1: pts[i].x + h, cy1: pts[i].y + t[i] * h,
        cx2: pts[i + 1].x - h, cy2: pts[i + 1].y - t[i + 1] * h,
        x: pts[i + 1].x, y: pts[i + 1].y });
    }
    return segs;
  }
  /* ---------- 自适应数值标签（Adaptive Data Labels）：主图与 Hover Lens 迷你图共用 ----------
   * 纯几何，不碰 DOM：输入已经投影到绘图区局部 CSS 像素的点，输出每个可标注点的标签框。标签只读
   * 点自己的真实速度（pts.y：轮＝加权 tps、桶＝加权 tps、下钻＝该请求 tps、迷你图＝该请求 tps），
   * 不取窗口均速、不插值、不补零；无有效速度的点不产生标签（合法的 0 值照常标注，与未知值保持区别）。 */
  /* 标签文本：一位小数、不带单位（单位只在轴/标题出现一次）。非有限值与负值不是合法速度 → 空串。 */
  function zuHudLabelText(v) { return zuHudIsNum(v) && v >= 0 ? v.toFixed(1) : ""; }
  /* 标签优先级（确定性）：选中 > 最新有效 > 全局最高 > 全局最低 > 首个有效 > 局部波峰波谷 > 其余；
   * 同级由布局按序号升序处理。返回与输入等长的数组，无有效速度的点给 0。 */
  function zuHudLabelPriority(pts) {
    var n = pts.length, out = [], i, j, v, lo = Infinity, hi = -Infinity, first = -1, last = -1;
    for (i = 0; i < n; i++) {
      out.push(0);
      v = pts[i].value;
      if (!zuHudIsNum(v) || v < 0) continue;
      if (first < 0) first = i;
      last = i;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    for (i = 0; i < n; i++) {
      v = pts[i].value;
      if (!zuHudIsNum(v) || v < 0) continue;
      out[i] = 40;
      if (i === first) out[i] = 70;
      /* 局部极值：与左右最近的「有效」邻居比较，两侧方向相反即波峰/波谷（空档邻居不参与） */
      var pv = null, nx = null;
      for (j = i - 1; j >= 0; j--) if (zuHudIsNum(pts[j].value) && pts[j].value >= 0) { pv = pts[j].value; break; }
      for (j = i + 1; j < n; j++) if (zuHudIsNum(pts[j].value) && pts[j].value >= 0) { nx = pts[j].value; break; }
      if (pv != null && nx != null && (v - pv) * (nx - v) < 0) out[i] = 60;
      if (v === hi) out[i] = 80;
      if (v === lo) out[i] = 79;
      if (i === last) out[i] = 90;
      if (pts[i].selected) out[i] = 100;
    }
    return out;
  }
  /* 标签布局：points=[{ id, x, y, value, radius, priority, selected }]（局部 px，radius＝该点圆点
   * 实际占位半径，含最新点放大与选中环）、
   * bounds={ left, top, right, bottom }（标签框必须完整落在其内）、
   * options={ measure(text)→px 宽, fontPx, gap, pad, maxShift, obstacles:[{left,top,right,bottom}] }。
   * 候选顺序＝正上方 → 正下方 → 左上方 → 右上方 → 小幅横移（越界时再贴边夹取并换 text-anchor）；
   * 全部放不下就 hidden（不移动数据点、不截断数字、不缩字号）。
   * options.stack＝额外叠几排（柱状图用）：上面都放不下时，按绘图区顶边对齐的横带再往上叠（每带一字高加间距）——
   * 绘图区变窄后一格容不下一枚标签，同排要让位，叠排才放得下；照旧与已落位的标签、数据点、障碍逐一查碰，越界或相碰就隐藏。
   * 返回按输入序号升序的 [{ id, index, text, visible, anchor, x, y, w, h, left, top, right, bottom, place }]：
   * x＝锚点横坐标（anchor 决定 start/middle/end 对齐），y＝文本框顶边；无有效速度的点不进结果。 */
  function zuHudLayoutDataLabels(points, bounds, options) {
    var o = options || {}, measure = typeof o.measure === "function" ? o.measure : null,   // 被调用的局部名留在 var 首行：结构锁按首行收局部名
      fontPx = o.fontPx > 0 ? o.fontPx : 10, gap = o.gap >= 0 ? o.gap : 4,
      pad = o.pad >= 0 ? o.pad : 2, obstacles = o.obstacles || [], items = [], dots = [], out = [], i, j, k;
    if (!bounds || !(bounds.right > bounds.left) || !(bounds.bottom > bounds.top)) return out;
    for (i = 0; i < points.length; i++) {
      var p = points[i], text = zuHudLabelText(p.value);
      if (!text) continue;
      var w = measure ? measure(text) : 0;
      if (!(w > 0)) w = text.length * fontPx * 0.6;   // 无量宽能力时的保守估算（与 X 轴标签同口径）
      var r = p.radius > 0 ? p.radius : 0;
      dots.push({ left: p.x - r, top: p.y - r, right: p.x + r, bottom: p.y + r });
      items.push({ idx: i, id: p.id, text: text, w: w, h: fontPx, x: p.x, y: p.y, r: r,
        pr: typeof p.priority === "number" ? p.priority : 40 });
    }
    items.sort(function (a, b) { return b.pr - a.pr || a.idx - b.idx; });   // 确定性：优先级降序、同级按序号升序
    function hit(a, b, m) { return a.left < b.right + m && a.right > b.left - m && a.top < b.bottom + m && a.bottom > b.top - m; }
    function fits(rc) {
      if (rc.left < bounds.left - 0.01 || rc.right > bounds.right + 0.01 || rc.top < bounds.top - 0.01 || rc.bottom > bounds.bottom + 0.01) return false;
      for (var q = 0; q < out.length; q++) if (out[q].visible && hit(rc, out[q], pad)) return false;
      for (q = 0; q < dots.length; q++) if (hit(rc, dots[q], 0)) return false;
      for (q = 0; q < obstacles.length; q++) if (hit(rc, obstacles[q], 0)) return false;
      return true;
    }
    for (k = 0; k < items.length; k++) {
      var it = items[k], D = it.r + gap, d = D * 0.7, cands = [], found = null;
      /* 某一行高处的候选：先居中；越界时在有限幅度内横移，仍越界就贴边并换锚点（首尾不裁剪）。正上方／正下方／叠排共用 */
      var ms = o.maxShift > 0 ? o.maxShift : Math.min(Math.round(it.w * 0.5), 16);
      function addRow(top, name) {
        var l = it.x - it.w / 2, rr = it.x + it.w / 2, ovL = bounds.left - l, ovR = rr - bounds.right;
        cands.push({ left: l, top: top, right: rr, bottom: top + it.h, anchor: "middle", x: it.x, place: name });
        if (ovL > 0 && ovL <= ms) cands.push({ left: bounds.left, top: top, right: bounds.left + it.w, bottom: top + it.h, anchor: "middle", x: it.x + ovL, place: name + "-shift" });
        if (ovR > 0 && ovR <= ms) cands.push({ left: bounds.right - it.w, top: top, right: bounds.right, bottom: top + it.h, anchor: "middle", x: it.x - ovR, place: name + "-shift" });
        if (ovL > 0) cands.push({ left: bounds.left, top: top, right: bounds.left + it.w, bottom: top + it.h, anchor: "start", x: bounds.left, place: name + "-edge" });
        if (ovR > 0) cands.push({ left: bounds.right - it.w, top: top, right: bounds.right, bottom: top + it.h, anchor: "end", x: bounds.right, place: name + "-edge" });
      }
      addRow(it.y - D - it.h, "above");   // 正上方
      addRow(it.y + D, "below");          // 正下方
      cands.push({ left: it.x - d - it.w, top: it.y - d - it.h, right: it.x - d, bottom: it.y - d, anchor: "end", x: it.x - d, place: "upleft" });
      cands.push({ left: it.x + d, top: it.y - d - it.h, right: it.x + d + it.w, bottom: it.y - d, anchor: "start", x: it.x + d, place: "upright" });
      /* 叠排（stack＝额外叠几排）：按绘图区顶边对齐成整条横带（每带一字高加间距），不按各自的柱顶算——各柱高矮不一时，
       * 各自「再抬高一行」会互相交错而撞车。调用方保证顶部留白放得下这么多带（zuHudSync 按同一公式留） */
      for (var tier = 2, bands = 1 + (o.stack > 0 ? o.stack : 0); tier <= bands; tier++) addRow(bounds.top + (bands - tier) * (it.h + pad + 1), "above-" + tier);
      for (j = 0; j < cands.length; j++) if (fits(cands[j])) { found = cands[j]; break; }
      var used = found || cands[0];
      out.push({ id: it.id, index: it.idx, text: it.text, visible: !!found, anchor: used.anchor, x: used.x, y: used.top,
        w: it.w, h: it.h, left: used.left, top: used.top, right: used.right, bottom: used.bottom, place: found ? found.place : "" });
    }
    out.sort(function (a, b) { return a.index - b.index; });   // 回到输入顺序：调用方按下标取标签
    return out;
  }
  /* 时间尺度的时间界（§10，本地时区）：today＝今天 00:00 起 24 个小时槽；7d/30d＝含今天在
   * 内的最近 N 个自然日。返回 { t0, count, stepMs, dayMs }。 */
  function zuHudRangeAxis(range, now) {
    var tz = -new Date().getTimezoneOffset() * 60000;
    var day0 = (now + tz) - ((now + tz) % 86400000) - tz;   // 本地今天 00:00（epoch ms）
    if (range === "today") return { t0: day0, count: 24, stepMs: 3600000, tz: tz };
    var count = range === "30d" ? 30 : 7;
    return { t0: day0 - (count - 1) * 86400000, count: count, stepMs: 86400000, tz: tz };
  }
  function zuHudIsNum(v) { return typeof v === "number" && isFinite(v); }
  function zuHudPos(v) { return zuHudIsNum(v) && v > 0 ? v : 0; }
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
      /* v919：工具等用户确认（approval）或 AskUserQuestion 等回答（question）——速度格里已是独立的等待面，
         HUD 归到「等待」而不是落到「工具执行中」之外的兜底：是在等人，不是在出活 */
      if (sv && (sv.kind === "approval" || sv.kind === "question")) return "wait";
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
  function zuHudClock(ms) {
    if (!zuHudPos(ms)) return "";
    var dt = new Date(ms);
    return (dt.getHours() < 10 ? "0" : "") + dt.getHours() + ":" + (dt.getMinutes() < 10 ? "0" : "") + dt.getMinutes();
  }
  /* Lens 专用秒级时刻（§F12）：HH:mm:ss；跨日补「M/D 」前缀。只用于 Lens，不改其它模块
   * 的分钟级格式语义。未知时间如实 —（不伪造）。 */
  function zuHudPreciseClock(ms) {
    if (!zuHudPos(ms)) return "—";
    var dt = new Date(ms), now = new Date();
    var t = zuHudClock(ms) + ":" + (dt.getSeconds() < 10 ? "0" : "") + dt.getSeconds();
    if (dt.getFullYear() !== now.getFullYear() || dt.getMonth() !== now.getMonth() || dt.getDate() !== now.getDate())
      t = (dt.getMonth() + 1) + "/" + dt.getDate() + " " + t;
    return t;
  }
  function zuHudSec(ms) { return zuHudPos(ms) ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + "s" : null; }
  /* 完整时刻（用户口径）：yyyy-MM-dd HH:mm:ss 精确到秒；未知时间如实 —（不伪造）。 */
  function zuHudFullStamp(ms) {
    if (!zuHudPos(ms)) return "—";
    var dt = new Date(ms), p2 = function (x) { return (x < 10 ? "0" : "") + x; };
    return dt.getFullYear() + "-" + p2(dt.getMonth() + 1) + "-" + p2(dt.getDate()) + " " + zuHudClock(ms) + ":" + p2(dt.getSeconds());
  }
  /* 日期钟点（面板时间行用）：yyyy-MM-dd HH:mm（到分；轴标签仍走 zuHudStamp 短格式，避免 20 点挤爆）。 */
  function zuHudDayStamp(ms) {
    if (!zuHudPos(ms)) return "";
    var dt = new Date(ms), p2 = function (x) { return (x < 10 ? "0" : "") + x; };
    return dt.getFullYear() + "-" + p2(dt.getMonth() + 1) + "-" + p2(dt.getDate()) + " " + zuHudClock(ms);
  }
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
  /* ---------- V4.4 轮次投影（主图每点一轮，§7/§8）---------- */
  /* 信封 turns（内核轮块，最近 ≤20 个已完成轮，旧 → 新）→ 轮对象。数值缺失显式 null；
   * preview 是轮内逐次有界预览（≤6，内核确定性摘要），下钻小轮直接可画、大轮如实标记截断。 */
  function zuHudTurnList(en) {
    var d = en && en.state === "ready" && en.data ? en.data : null;
    var list = [], i;
    var turnsRaw = d && Array.isArray(d.turns) ? d.turns : (d && d.turn ? [d.turn] : []);
    if (turnsRaw.length) {
      for (i = 0; i < turnsRaw.length; i++) {
        var t = turnsRaw[i];
        if (!t || t.turn_id == null) continue;
        list.push({
          id: String(t.turn_id), at: zuHudPos(t.completed_at) || null,
          tps: zuHudIsNum(t.weighted_tps) && t.weighted_tps >= 0 ? t.weighted_tps : null,
          min: zuHudIsNum(t.min_tps) ? t.min_tps : null,
          max: zuHudIsNum(t.max_tps) ? t.max_tps : null,
          reqs: t.requests | 0, reqEligible: t.req_eligible | 0,
          subReqs: t.sub_requests | 0, subTruncated: !!t.sub_truncated,
          spdOut: zuHudPos(t.speed_output_tokens), spdGen: zuHudPos(t.speed_gen_ms),
          totalOut: zuHudIsNum(t.total_output_tokens) ? t.total_output_tokens : null,
          ttftP50: zuHudIsNum(t.ttft_p50) ? t.ttft_p50 : null,
          wallMs: zuHudPos(t.wall_ms) || null,
          models: Array.isArray(t.models) ? t.models : [],
          /* V4.5：该轮按模型的分子分母（信封 model_stats；旧信封没有就是空映射——筛选后这一轮是空档） */
          modelStats: zuHudStatsMap(t.model_stats),
          composition: t.composition || null,
          partial: !!(t.coverage && t.coverage.partial),
          reqsTruncated: !!t.reqs_truncated,
          preview: Array.isArray(t.preview) ? t.preview : [],
          previewTruncated: !!t.preview_truncated,
          status: t.status || ""
        });
      }
    }
    return list;
  }
  /* 轮内请求的图点（下钻用）：preview 条目 → {x 等距, y tps, key 模型身份, t 完成时刻, req 引用}。
   * 无有效速度的请求照常占位（y=null，画「—」点），x 按 completed_at 升序等距铺开。 */
  function zuHudDrillPoints(turn, full) {
    /* G04：下钻优先用 perf-requests（turn 作用域）读到的全量逐次列表；没读到（加载中/
     * 失败/旧内核）退回轮块自带预览——两份条目字段同源（id/at·completed_at/status/
     * provider/model/tps），全量条目的完成时刻走 completed_at 兜底。 */
    var rows = Array.isArray(full) && full.length ? full : turn.preview;
    var pts = [], i, n = rows.length;
    for (i = 0; i < n; i++) {
      var p = rows[i];
      pts.push({ x: n > 1 ? i / (n - 1) : 1, y: zuHudIsNum(p.tps) && p.tps >= 0 ? p.tps : null,
        key: (p.provider_id == null ? "" : String(p.provider_id)) + "\x1f" + (p.model_id == null ? "" : String(p.model_id)),
        t: zuHudPos(p.at) || zuHudPos(p.completed_at) || null, req: p,
        reqs: 1, eligible: p.tps != null ? 1 : 0, out: zuHudIsNum(p.output_tokens) ? p.output_tokens : 0, gen: zuHudPos(p.gen_ms) });   // V4.5：统计行用这条请求自己的分子分母
    }
    return pts;
  }
  /* 时间桶序列（§10）：range=today 用小时桶（今天 00:00 起 24 槽），7d/30d 用日桶（含今天
   * 的最近 N 天）。缺桶/空桶占位 y=null（绘制端跨空档直连，不补零不截线），有请求无有效速度的桶保留柱。 */
  function zuHudBucketSeries(buckets, range, now) {
    var axis = zuHudRangeAxis(range, now);
    var src = buckets && (range === "today" ? buckets.hours : buckets.days);
    var byFrom = {}, i;
    if (Array.isArray(src)) for (i = 0; i < src.length; i++) {
      var b = src[i];
      if (b && zuHudIsNum(b.from_ms)) byFrom[b.from_ms] = b;
    }
    var pts = [];
    var slotCount = axis.count;
    if (range === "today") slotCount = Math.max(1, Math.min(24, Math.floor((now + axis.tz - axis.t0) / 3600000) + 1));   // 只画已开始的小时（未来空桶不画）
    for (i = 0; i < slotCount; i++) {
      var from = axis.t0 + i * axis.stepMs;
      var s = byFrom[from];
      pts.push({ x: slotCount > 1 ? i / (slotCount - 1) : 1, t: from,
        y: s && zuHudIsNum(s.weighted_tps) && s.weighted_tps >= 0 ? s.weighted_tps : null,
        reqs: s ? (s.requests | 0) : 0,
        eligible: s ? (s.eligible | 0) : 0,
        out: s ? zuHudPos(s.output_tokens) : 0,
        gen: s ? zuHudPos(s.gen_ms) : 0,
        ongoing: !!(s && s.ongoing) || (range === "today" && from + axis.stepMs > now) });
    }
    return pts;
  }
  /* 窗口均速（§9.4）：当前显示范围的有效请求加权速度＝Σ有效输出÷Σ有效生成窗（轮用
   * speed_*、桶用 output_tokens/gen_ms），绝不对均速再平均。样本为 0 时 null。 */
  function zuHudWindowAvg(entries) {
    var out = 0, gen = 0, i;
    for (i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e) continue;
      out += zuHudPos(e.out != null ? e.out : e.spdOut);
      gen += zuHudPos(e.gen != null ? e.gen : e.spdGen);
    }
    return gen > 0 ? { tps: Math.round(out * 1000 / gen * 10) / 10, n: entries.length } : null;
  }
  /* 混合模型分段环（§14）：按已观测请求数占比；≤4 段＋「其他」汇总；防除零与负数。
   * 颜色走图例的撞色顺延结果（调用方传 key→color 映射），未知身份给空色由渲染端落灰。 */
  function zuHudRingSegs(models, colorOf) {
    var total = 0, i;
    for (i = 0; i < models.length; i++) total += models[i] && models[i].n > 0 ? models[i].n : 0;
    if (total <= 0 || models.length < 2) return null;   // 单模型/无计数不画环
    var sorted = models.slice().sort(function (a, b) { return (b.n | 0) - (a.n | 0); });
    var segs = [], acc = 0;
    for (i = 0; i < sorted.length && segs.length < 4; i++) {
      var n = sorted[i].n | 0;
      if (n <= 0) continue;
      var key = (sorted[i].provider_id == null ? "" : String(sorted[i].provider_id)) + "\x1f" +
        (sorted[i].model_id == null ? "" : String(sorted[i].model_id));
      segs.push({ key: key, frac: n / total, n: n, color: colorOf ? colorOf(key) : "" });
      acc += n;
    }
    if (acc < total) segs.push({ key: "", frac: (total - acc) / total, n: total - acc, color: "" });
    return segs;
  }
  /* 模型身份键与 V3 同一规则（provider\x1fmodel；provider 缺失是空段，与经典速度卡的 mkeys 同键同色），颜色直接
   * 复用 V3 的固定调色板：同身份恒同色，A → B → A 时 A 回到原色。切片的 VM 沙箱里没有 04 分片时颜色为空串（不猜色）。 */
  function zuHudModelKey(it) { return (it.provider || "") + "\x1f" + (it.model || ""); }
  function zuHudModelColor(key) { return typeof spd3Color === "function" ? spd3Color(key) : ""; }
  /* 图例：窗口内出现过的模型，按首次出现（旧 → 新）的顺序；不出现的不列。列几个由视图层按宽度裁。
   * chips 一律显示完整模型名（截短简称已退役：截短名如 Flash 看不出实际模型）。
   * 颜色取 V3 的固定映射；V3 是 10 色哈希，两个模型可能撞色（图例与数据点就分不清了）——撞色时按身份键排序，
   * 后者顺延到同一调色板里下一个没用过的颜色。先按谁的顺序只看身份键，所以同一组可见模型的配色是确定的，
   * 不随它们在窗口里谁先出现而变；调色板全用光就维持原色。 */
  function zuHudLegend(pairs) {
    var seen = {}, list = [], i, key;
    for (i = 0; i < pairs.length; i++) {
      var provider = pairs[i] && pairs[i].provider != null ? String(pairs[i].provider) : "";
      var model = pairs[i] && pairs[i].model != null ? String(pairs[i].model) : "";
      key = provider + "\x1f" + model;
      if (seen[key]) continue;
      seen[key] = 1;
      list.push({ key: key, name: model || L("模型未知", "unknown model"), provider: provider });
    }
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
  function zuHudDayShort(ms) { var d = new Date(ms); return (d.getMonth() + 1) + "/" + d.getDate(); }   /* 日桶的时间跨度首尾都写日期（今天的桶不再只剩「00:00」） */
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
  /* 请求级时长（出字前等待、生成耗时、请求自身耗时构成的各段与总和）：一分钟以内保留一位小数（6.4s、46.4s），
   * 一分钟以上交给统一格式器（1:08）。同一条请求的几个数字用同一个格式，不打架。 */
  function zuHudDur(ms, time) { return zuHudPos(ms) ? (ms < 60000 ? (ms / 1000).toFixed(1) + "s" : (time(ms) || "")) : null; }

  /* ---------- V4.5 双栏：排行、统计行、比较、模型强调、粒度门、范围指纹（纯函数，VM 可直测）----------
   * 数据只来自与当前图同一个信封的范围级 model_stats（最近档＝轮池入选轮的合计、聚合档＝扫描窗内的合计），
   * 不在渲染端拼别的信封；均速一律 Σ输出×1000÷Σ生成毫秒的未舍入值，显示时才留一位小数。 */
  var ZU_HUD_COMPARE_MAX = 3;        // 比较集合上限（2–3 个身份）
  var ZU_HUD_DENSE_BARS_MAX = 16;    // 今天档：有请求的桶不超过这个数就用柱状图（按密度选图），否则折线
  var ZU_HUD_RANK_NOTE_MS = 4000;    // 左栏底部一次性提示的停留时长
  function zuHudKeyOf(p, m) { return (p == null ? "" : String(p)) + "\x1f" + (m == null ? "" : String(m)); }
  /* 模型均速的未舍入值：Σ输出×1000÷Σ生成毫秒；分母为 0 或缺失是 null（显示「—」，不补 0）。 */
  function zuHudModelTps(e) {
    if (!e) return null;
    var g = zuHudPos(e.gen_ms);
    return g > 0 ? zuHudPos(e.output_tokens) * 1000 / g : null;
  }
  /* 信封 model_stats 数组 → 身份键到条目的映射（条目原样，数字字段兜成有限数）。 */
  function zuHudStatsMap(list) {
    var out = {}, i, e;
    if (!Array.isArray(list)) return out;
    for (i = 0; i < list.length; i++) {
      e = list[i];
      if (!e) continue;
      out[zuHudKeyOf(e.provider_id, e.model_id)] = { requests: e.requests | 0, eligible: e.eligible | 0,
        output_tokens: zuHudPos(e.output_tokens), gen_ms: zuHudPos(e.gen_ms) };
    }
    return out;
  }
  /* 旧信封兜底：没有 model_stats 时用 models[].n（桶还带 models_other_n）造只有请求数的条目——均速列只能显「—」，
   * 占比照出（请求数是真实的）。 */
  function zuHudStatsFromModels(models, otherN) {
    var out = {}, i, m;
    for (i = 0; i < (Array.isArray(models) ? models.length : 0); i++) {
      m = models[i];
      if (!m) continue;
      var k = m.model_id === "other" && m.provider_id == null ? "\x1fother" : zuHudKeyOf(m.provider_id, m.model_id);
      out[k] = out[k] || { provider_id: m.provider_id, model_id: m.model_id, requests: 0, eligible: 0, output_tokens: 0, gen_ms: 0 };
      out[k].requests += m.n | 0;
    }
    if (zuHudPos(otherN)) {
      out["\x1fother"] = out["\x1fother"] || { provider_id: null, model_id: "other", requests: 0, eligible: 0, output_tokens: 0, gen_ms: 0 };
      out["\x1fother"].requests += otherN | 0;
    }
    var list = [], ks = Object.keys(out);
    for (i = 0; i < ks.length; i++) list.push(out[ks[i]]);
    return list;
  }
  /* 排行：行＝{key, provider, model, other, name, requests, eligible, out, gen, tps, share}。tps 未舍入、无速度为 null；
   * share＝请求数÷未过滤范围的总观察请求×100（筛选与搜索都不改分母）。排序＝均速降序（无速度者置底）→ 请求数降序
   * → 身份键升序，占比排序同理；搜索＝模型名与供应商上的大小写不敏感子串。 */
  function zuHudRank(entries, opts) {
    var o = opts || {}, q = String(o.query || "").trim().toLowerCase(), by = o.sort === "share" ? "share" : "speed";
    var rows = [], total = 0, i, e;
    for (i = 0; i < (Array.isArray(entries) ? entries.length : 0); i++) {
      e = entries[i];
      if (!e) continue;
      var req = e.requests | 0, provider = e.provider_id == null ? "" : String(e.provider_id), model = e.model_id == null ? "" : String(e.model_id);
      total += req;
      var other = model === "other" && provider === "";
      rows.push({ key: zuHudKeyOf(e.provider_id, e.model_id), provider: provider, model: model, other: other,
        name: other ? L("其他", "other") : (model || L("模型未知", "unknown model")), requests: req, eligible: e.eligible | 0,
        out: zuHudPos(e.output_tokens), gen: zuHudPos(e.gen_ms), tps: zuHudModelTps(e), share: null });
    }
    for (i = 0; i < rows.length; i++) rows[i].share = total > 0 ? rows[i].requests / total * 100 : null;
    var names = {};
    for (i = 0; i < rows.length; i++) names[rows[i].name] = (names[rows[i].name] | 0) + 1;
    for (i = 0; i < rows.length; i++) rows[i].dup = (names[rows[i].name] | 0) > 1 && !!rows[i].provider;
    var shown = [];
    for (i = 0; i < rows.length; i++) {
      if (!q || rows[i].name.toLowerCase().indexOf(q) >= 0 || rows[i].provider.toLowerCase().indexOf(q) >= 0) shown.push(rows[i]);
    }
    var metric = function (r) { return by === "share" ? (r.share == null ? -1 : r.share) : (r.tps == null ? -1 : r.tps); };
    shown.sort(function (a, b) { var d = metric(b) - metric(a); if (d) return d; d = b.requests - a.requests; return d || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0); });
    return { rows: shown, total: total, count: rows.length, query: q, sort: by };
  }
  /* 统计行（最近完成／历史查看／聚合档）：主值＝窗口均速（Σ分子÷Σ分母，未舍入），辅助格＝最新、最高、最低、请求数、
   * 模型数——全部取当前图显示的点（筛选后就是该模型的）。一个有效样本都没有时各项为 null。 */
  function zuHudStatsRow(pts, modelCount) {
    var out = 0, gen = 0, reqs = 0, latest = null, hi = null, lo = null, i, p, seen = false;
    for (i = 0; i < pts.length; i++) {
      p = pts[i];
      if (!p || p.cov === "uncovered") continue;
      reqs += p.reqs | 0;
      if (p.y == null || !isFinite(p.y)) continue;
      var po = p.out != null ? p.out : p.spdOut, pg = p.gen != null ? p.gen : p.spdGen;   // 分子分母都是有限数才累计（缺一项就无法加权，不按 0 计）
      if (zuHudIsNum(po) && zuHudIsNum(pg)) { out += po; gen += pg; }
      latest = p.y;
      if (!seen || p.y > hi) hi = p.y;
      if (!seen || p.y < lo) lo = p.y;
      seen = true;
    }
    return { avg: gen > 0 ? out * 1000 / gen : null, latest: latest, hi: seen ? hi : null, lo: seen ? lo : null, reqs: reqs, models: modelCount | 0 };
  }
  /* 模型强调：默认只给「最近使用」与「请求最多」两个身份色；两者相同（或一方缺席）只算一个。返回键集合。 */
  function zuHudEmphasis(entries, lastKey) {
    var set = {}, top = null, topN = -1, i, e, n;
    for (i = 0; i < (Array.isArray(entries) ? entries.length : 0); i++) {
      e = entries[i];
      if (!e) continue;
      n = e.requests | 0;
      if (n > topN) { topN = n; top = zuHudKeyOf(e.provider_id, e.model_id); }
    }
    if (lastKey) set[lastKey] = 1;
    if (top) set[top] = 1;
    return set;
  }
  /* 比较集合：点一个身份——已在集合里就移除（至少留一个时才移），不在就加入；已满给出提示、不动集合。 */
  function zuHudCompareToggle(ids, key) {
    var out = ids.slice(), i = out.indexOf(key), note = "";
    if (!key) return { ids: out, note: note };
    if (i >= 0) { if (out.length > 1) out.splice(i, 1); else note = "last"; }
    else if (out.length < ZU_HUD_COMPARE_MAX) out.push(key);
    else note = "full";
    return { ids: out, note: note };
  }
  function zuHudKeySet(keys) { var s = {}, i; for (i = 0; i < keys.length; i++) s[keys[i]] = 1; return s; }
  /* 右栏图例行列哪些模型（预览口径）：比较模式＝比较集合里在图上出现过的；筛选态＝所选的那个；聚合档（桶）无筛选时
   * 整行是一句不可点的「全部模型 · 加权均速」；否则＝强调集合（最近使用＋请求最多）里在图上出现过的。其余折成「其他 N 个」。
   * 行里最多 3 枚 chips，放得下完整模型名；全部模型仍在左栏排行里。 */
  function zuHudLegendRow(legend, emph, opts) {
    var o = opts || {}, items = [], i, l, n = Array.isArray(legend) ? legend.length : 0;
    var cmpOn = !!(o.compareOn && Array.isArray(o.compareIds));
    var pick = cmpOn ? zuHudKeySet(o.compareIds) : (o.filterKey ? zuHudKeySet([o.filterKey]) : (emph || {}));
    var all = !cmpOn && !o.filterKey && !!o.buckets, names = {};
    for (i = 0; i < n; i++) if (legend[i]) names[legend[i].name] = (names[legend[i].name] | 0) + 1;
    for (i = 0; i < n; i++) {
      l = legend[i];
      /* 同名不同供应商（两家都有 Model-01）：chip 带「供应商 /」前缀才分得清 */
      if (l && !all && pick[l.key]) items.push({ key: l.key, name: l.name, provider: l.provider, color: l.color, dup: (names[l.name] | 0) > 1 && !!l.provider });
    }
    return { items: items, rest: n - items.length, all: all, filtered: !!o.filterKey, compare: cmpOn };
  }
  /* 「最近使用」的身份键：信封 last_model 优先；旧信封退回最新轮逐次预览里最后一条主请求，再退回 latest_request。 */
  function zuHudLastKeyOf(d, turns) {
    if (!d) return "";
    var i, j, pv;
    if (d.last_model) return zuHudKeyOf(d.last_model.provider_id, d.last_model.model_id);
    for (i = turns.length - 1; i >= 0; i--) {
      pv = turns[i].preview || [];
      for (j = pv.length - 1; j >= 0; j--) if (pv[j] && !pv[j].sub) return zuHudKeyOf(pv[j].provider_id, pv[j].model_id);
    }
    return d.latest_request ? zuHudKeyOf(d.latest_request.provider_id, d.latest_request.model_id) : "";
  }
  /* 请求粒度门：轮池里每一轮的逐次明细都完整（预览未截断、请求与子请求都没被读取预算截断）才画得出「每点一请求」。 */
  function zuHudRequestGranular(turns) {
    var i, t;
    if (!turns || !turns.length) return { ok: false, reason: "none" };
    for (i = 0; i < turns.length; i++) {
      t = turns[i];
      if (t.reqsTruncated || t.subTruncated || t.previewTruncated) return { ok: false, reason: "truncated" };
    }
    return { ok: true, reason: "" };
  }
  /* 最近档请求粒度的图点：轮池各轮的逐次明细按时间合流（旧 → 新），每点一请求；无速度的请求照常占位。 */
  function zuHudRequestPoints(turns) {
    var rows = [], pts = [], i, j, t;
    for (i = 0; i < turns.length; i++) {
      t = turns[i];
      for (j = 0; j < t.preview.length; j++) rows.push({ p: t.preview[j], turn: t });
    }
    for (i = 0; i < rows.length; i++) {
      var p = rows[i].p, rq = p;
      pts.push({ x: rows.length > 1 ? i / (rows.length - 1) : 1, y: zuHudIsNum(p.tps) && p.tps >= 0 ? p.tps : null, t: zuHudPos(p.at) || zuHudPos(p.completed_at) || null,
        key: (p.provider_id == null ? "" : String(p.provider_id)) + "\x1f" + (p.model_id == null ? "" : String(p.model_id)),
        reqs: 1, eligible: p.tps != null ? 1 : 0, out: zuHudIsNum(p.output_tokens) ? p.output_tokens : 0, gen: zuHudPos(p.gen_ms),
        spdOut: zuHudIsNum(p.output_tokens) ? p.output_tokens : 0, spdGen: zuHudPos(p.gen_ms), segs: null, req: rq, turn: rows[i].turn });
    }
    return pts;
  }
  /* 范围指纹：排行、图、统计行共用的身份串——档位、会话代次、会话、实际作用域、粒度、筛选、快照截止、
   * 轮池成员 id 集、数据修订任一项变了就不是同一份统计（切档／切会话／回包换代时三者同一拍换）。 */
  function zuHudFingerprint(range, extra) {
    var e = extra || {};
    return [range, e.gen | 0, e.sid || "", e.scope || "", e.gran || "", e.filter || "", e.asOf | 0, e.turns || "", e.rev || ""].join("|");
  }

  /* 展示模型（V4.4 Turn Lens Compact）：输入 = 实例侧装好的真实视图，输出 = 纯数据（HTML
   * 构造与就地刷新都只读它）。四区信息架构（§04）：顶部摘要、趋势图、图例、本轮耗时——
   * 常驻三列指标、请求/所属轮次切换与活动列表全部退役；主图每点一轮（时间尺度四档），
   * 所有状态共用同一根节点同一骨架（§06），进行中状态不替换主图只改顶部语义。 */
  function zuHudModel(input) {
    var langEn = !!(typeof state !== "undefined" && state && state.lang === "en");
    var fmt = input.fmt || {}, now = input.now;
    var time = typeof fmt.time === "function" ? fmt.time : zuHudBlank;
    var num = typeof fmt.num === "function" ? fmt.num : zuHudBlank;
    var tok = typeof fmt.tok === "function" ? fmt.tok : zuHudBlank;
    var count = typeof fmt.count === "function" ? fmt.count : zuHudStr;
    var en = input.enrich || null, ready = !!(en && en.state === "ready" && en.data);
    var d = ready ? en.data : null;
    var base = d && d.baseline || null;   // 顶层同可比组基线（最近完成轮的相对参考，事后口径）
    var pool = zuHudPool(en), items = pool.items;
    var turns = zuHudTurnList(en);
    /* F08：底部耗时的数据源是「独立完成轮数据」，不是图表——图表（fillChart）在聚合
     * 加载/失败/空档会提前返回，绝不能让底部跟着消失或误报「还没有已完成的轮次」。 */
    var lastCompleted = turns.length ? turns[turns.length - 1] : null;
    var evicted = !!input.evicted || (zuHudPos(input.evictedAt) && now - input.evictedAt < ZU_HUD_NOTE_HOLD_MS);
    var sess = input.sess || {}, lastRate = sess.last || null, lt = input.lt || {};
    var sv = input.speedView || null, st = input.stats || null;
    var running = !!(input.live && st && !st.complete);
    var turnStart = running ? (zuHudPos(st.startedAt) || (zuHudPos(st.observedMs) ? now - st.observedMs : 0)) : 0;
    var turnElapsed = turnStart ? Math.max(0, now - turnStart) : -1;
    var since = zuHudPos(input.since) ? Math.max(0, now - input.since) : -1;
    var frameTps = lastRate ? zuHudPos(lastRate.tps) : 0;
    var runningSubs = input.runningSubagents | 0;
    var range = ZU_HUD_RANGES.indexOf(input.range) >= 0 ? input.range : "recent";
    var drillId = input.drillId || "";
    /* V4.5 双栏运行态（只读）：持久筛选、比较集合、手动图种、最近档粒度。比较不足两个时只引导、图照常。 */
    var filterKey = input.filterKey || "";
    var cmpIds = Array.isArray(input.compareIds) ? input.compareIds.filter(function (k) { return !!k; }) : [];
    var cmpOn = !!input.compareOn && cmpIds.length >= 2 && !drillId;
    var byReq = function (mode) { return mode === "drill" || mode === "requests"; };   // 每点一请求的两种图
    var key = zuHudDecide(input);
    var live = key !== "idle" && key !== "cancel" && key !== "empty" && key !== "stale";
    /* 选择（§20）：selId 在主图＝轮 id、在下钻＝请求 id；锁定优先、悬停次之、最后最新。
     * 历史查看换「历史轮次/已锁定」标签；范围或轮池变化导致的失效由实例侧（淘汰/换会话）清。 */
    var locked = !!(input.selLock && input.selId && input.selId === String(input.lockId || ""));
    var viewing = !!(input.selId && (drillId ? true : turns.length));
    var histLabel = locked ? L("已锁定", "Locked") : (viewing ? L("历史轮次", "History") : "");
    var layout = viewing ? "idle" : key, heroKey = viewing ? "idle" : key;
    var m = { state: key, view: viewing ? "history" : "state", color: histLabel ? "info" : (ZU_HUD_PHASE_COLOR[key] || ""),
      label: histLabel || L.apply(null, ZU_HUD_STATE_LABEL[key] || ZU_HUD_STATE_LABEL.idle),
      title: L("生成性能", "Generation performance"),
      hero: "—", unit: "", bandCls: "", heroColor: "", cap: "", capTone: "", capCls: "", cap2: "", sideV: "", sideL: "", sideTone: "", line2: "", time: "", timeFull: "",
      modelsLine: [], range: range, drill: !!drillId,
      scope: "",   /* 聚合作用域标签（如「全部项目 · 按日聚合」），渲染在标题行标题右侧；空＝隐藏 */
      evicted: evicted, pinned: !!input.pinned, center: !!input.centerAvail,
      enrich: en ? en.state : "none", enrichReason: en && en.reason || "",
      /* V4.5：stats＝统计行（最近完成／历史查看／聚合档才有；进行中状态为 null、沿用主值＋辅值）、rank＝左栏排行、
       * compare／filterKey／query／rankSort 回显运行态（无障碍属性用）、ct＝右栏标题、fp＝范围指纹 */
      stats: null, statsLabels: [], rank: null, filterKey: filterKey, query: String(input.query || ""), rankSort: input.rankSort === "share" ? "share" : "speed",
      compare: { on: cmpOn, pending: !!input.compareOn && !cmpOn && !drillId, ids: cmpIds, note: String(input.rankNote || "") },
      rankOpen: !!input.rankOpen, ct: "", fp: "", bodySub: "",
      chart: { mode: "none", n: 0, pts: [], min: 0, max: 0, lo: 0, hi: 0, avg: null, xLabels: [], selIdx: -1, hovering: false, locked: false, legend: [], color: "success", cap: "", drillTurn: null,
        kind: "trend", emph: {}, compare: null, gran: "turn", granOk: false, granReason: "", rangeText: "" },
      body: { kind: "notice", tone: "", text: "" }, note: "" };
    function setHero(value, unitText, bandCls) {
      m.hero = value; m.unit = unitText || ""; m.bandCls = bandCls || "";
      m.heroColor = value !== "—" && ZU_HUD_HERO_COLOR_STATES[heroKey] ? (ZU_HUD_PHASE_COLOR[heroKey] || "") : "";
    }
    function side(value, label) { m.sideV = value || "—"; m.sideL = label; }
    /* 主图（所有状态共用）：先按时间尺度取点，再按选择标出 selIdx。纵轴只按显示点计算
     * （§12.2 轮内极值不进主图轴）；窗口均速、微柱归一、比例环、逐点标签都在这里算好。 */
    function fillChart() {
      var c = m.chart;
      /* G01 资源独立化：Recent（enrich 轮次池）与聚合（overview 桶）是两份独立资源——
       * en 门只管 recent 档；聚合范围的图表只被 overview 自身状态门控（下方 else 分支），
       * 不再被 Recent 未就绪拖成骨架。 */
      if (range === "recent") {
        if (!en || en.state === "none" || en.state === "loading") {
          c.cap = L("读取性能趋势…", "Loading performance trend…");
          c.skeleton = true;   // §10.5：读取中同样占固定高度，数据到达不跳版（先显示、再刷新）
          return;
        }
        if (!ready) { c.cap = L("趋势需要性能域的数据", "Trend needs the performance domain"); return; }
      }
      var legendKeys = [], seenKey = {}, colorOf = function (k) { return typeof zuHudModelColor === "function" ? zuHudModelColor(k) : ""; };
      function legendPush(provider, model) {
        var k = (provider == null ? "" : String(provider)) + "\x1f" + (model == null ? "" : String(model));
        if (!seenKey[k]) { seenKey[k] = 1; legendKeys.push({ provider: provider, model: model }); }
      }
      var pts = [], i;
      var legendColorOf = null;   // 环分段色与点色同源（图例撞色顺延后的结果，§14/HUD 审计 R1-P2）
      if (range === "recent") {
        if (!turns.length) { c.cap = L("暂无已完成的轮次", "No completed turns yet"); return; }
        /* V4.5：排行的数据源＝与轮池同一个信封的范围级 model_stats；旧信封用 models[].n 兜底（只有请求数） */
        c.rankEntries = Array.isArray(d.model_stats) ? d.model_stats
          : zuHudStatsFromModels([].concat.apply([], turns.map(function (t) { return t.models; })));
        c.rankLegacy = !Array.isArray(d.model_stats);
        c.statsTruncated = !!d.model_stats_truncated;
        c.lastKey = zuHudLastKeyOf(d, turns);
        var drillTurn = null;
        var granGate = drillId ? { ok: false, reason: "" } : zuHudRequestGranular(turns);   // V4.5 请求粒度门
        c.granOk = granGate.ok; c.granReason = granGate.reason;
        var reqGran = input.gran === "request" && granGate.ok;
        c.gran = reqGran ? "request" : "turn";
        if (drillId) {
          for (i = 0; i < turns.length; i++) if (turns[i].id === drillId) drillTurn = turns[i];
          if (!drillTurn) drillId = "";   // 下钻的轮已滑出窗口：本拍退回主图（实例侧随后清 drillId）
        }
        if (drillId) {
          var dFull = input.drillFull && input.drillFull.turnId === drillId ? input.drillFull : null;
          pts = zuHudDrillPoints(drillTurn, dFull && dFull.items);
          for (i = 0; i < pts.length; i++) legendPush(pts[i].req.provider_id, pts[i].req.model_id);
          c.drillFull = dFull ? { state: dFull.state, done: !!dFull.done, capped: !!dFull.capped, n: dFull.items ? dFull.items.length : 0 } : null;
        } else if (reqGran) {   // V4.5 请求粒度：轮池每轮的逐次明细都完整才画「每点一请求」
          pts = zuHudRequestPoints(turns);
          for (i = 0; i < pts.length; i++) legendPush(pts[i].req.provider_id, pts[i].req.model_id);
        } else {
          for (i = 0; i < turns.length; i++) {
            var t = turns[i];
            pts.push({ x: turns.length > 1 ? i / (turns.length - 1) : 1, y: t.tps, t: t.at,
              reqs: t.reqs, eligible: t.reqEligible, spdOut: t.spdOut, spdGen: t.spdGen,
              segs: null, key: null, turn: t });
            if (t.models.length === 1) {
              var mo = t.models[0];
              pts[i].key = (mo.provider_id == null ? "" : String(mo.provider_id)) + "\x1f" + (mo.model_id == null ? "" : String(mo.model_id));
              legendPush(mo.provider_id, mo.model_id);
            } else {
              for (var j = 0; j < t.models.length; j++) legendPush(t.models[j].provider_id, t.models[j].model_id);
            }
          }
        }
        // 下钻「本轮均速」恒用整轮真值（spdOut/spdGen）；截断时 preview 只作摘要，不拿摘要均速冒充全轮
        c.avg = drillTurn ? zuHudWindowAvg([{ out: drillTurn.spdOut, gen: drillTurn.spdGen }]) : zuHudWindowAvg(turns);
        if (reqGran) c.avg = zuHudWindowAvg(pts);
      } else {
        /* WP04：桶数据＝overview 查询（今天＝当前项目、7天/30天＝全部项目，作用域降级如实标注）；
         * loading→固定尺寸骨架（§10.5 不折叠图表区）；error 有旧数据继续用（SWR）。 */
        var ovw = input.overview;
        if (ovw && ovw.data) {
          var arr = ovw.data.buckets;
          /* V4.5：排行的数据源＝与桶同一次扫描的范围级 model_stats；旧信封用各桶 models＋models_other_n 兜底 */
          c.rankLegacy = !Array.isArray(ovw.data.model_stats);
          c.rankEntries = Array.isArray(ovw.data.model_stats) ? ovw.data.model_stats : zuHudStatsFromModels(
            [].concat.apply([], arr.map(function (b) { return b && Array.isArray(b.models) ? b.models : []; })),
            arr.reduce(function (s, b) { return s + (b ? zuHudPos(b.models_other_n) : 0); }, 0));
          c.statsTruncated = !!ovw.data.model_stats_truncated;
          c.lastKey = ovw.data.last_model ? zuHudKeyOf(ovw.data.last_model.provider_id, ovw.data.last_model.model_id) : "";
          /* F01：桶级覆盖状态由内核输出（complete/partial/uncovered），渲染端只消费不推断。
           * 未读取的桶：不画速度点、不画伪造的零请求微柱、不插值连接——图上留真实空档。 */
          var anyUncovered = false;
          for (i = 0; i < arr.length; i++) if (arr[i] && arr[i].cov === "uncovered") anyUncovered = true;
          for (i = 0; i < arr.length; i++) {
            var bk = arr[i];
            if (bk.cov === "uncovered") {
              pts.push({ x: arr.length > 1 ? i / (arr.length - 1) : 1, t: bk.from_ms,
                y: null, reqs: 0, eligible: 0, out: 0, gen: 0, ongoing: false, cov: "uncovered" });
              continue;
            }
            /* V4.5 验收反馈（12-18 用户：聚合档柱子怎么都是灰色）：桶柱/点按「该桶请求最多的模型」的身份色着色，
             * 不再整片中性灰；并列取身份键序小者（确定性）。key 同时喂给点色、柱色与聚焦变暗的匹配。 */
            var domKey = null, domN = -1, dm;
            var bms = Array.isArray(bk.models) ? bk.models : [];
            for (var di = 0; di < bms.length; di++) {
              dm = bms[di];
              if (!dm || !(dm.n > 0) || dm.n < domN) continue;
              var dk = zuHudKeyOf(dm.provider_id, dm.model_id);
              if (dm.n === domN && (domKey == null || dk >= domKey)) continue;   // 并列：键序小者胜（相等维持先见）
              domN = dm.n; domKey = dk;
            }
            pts.push({ x: arr.length > 1 ? i / (arr.length - 1) : 1, t: bk.from_ms,
              y: zuHudIsNum(bk.weighted_tps) && bk.weighted_tps >= 0 ? bk.weighted_tps : null,
              reqs: bk.requests | 0, eligible: bk.eligible | 0,
              out: zuHudPos(bk.output_tokens), gen: zuHudPos(bk.gen_ms),
              ongoing: !!bk.ongoing, cov: bk.cov === "partial" ? "partial" : "complete", key: domKey,
              /* 气泡用（2026-12-11）：这一时段的模型行与桶内细分速度序列（日桶→小时点、小时桶→5 分钟点）；
               * 旧信封没有这两个字段就是空数组，气泡照旧不出这两块 */
              models: Array.isArray(bk.models) ? bk.models : [], modelsOther: bk.models_other_n | 0,
              modelStats: zuHudStatsMap(bk.model_stats),
              samples: Array.isArray(bk.samples) ? bk.samples.filter(function (s) { return s && zuHudIsNum(s.weighted_tps) && s.weighted_tps >= 0 && zuHudIsNum(s.from_ms); }) : [] });
          }
          var anyOv = false;
          for (i = 0; i < pts.length; i++) if (pts[i].reqs > 0) anyOv = true;
          if (!anyOv) {
            /* 全部桶都没读到行：先分清「扫描范围外」与「真的没有请求」，不说谎 */
            c.cap = anyUncovered ? L("部分时段尚未统计，稍后自动重试", "part of the range is not covered yet")
              : range === "today" ? L("今天还没有请求", "No requests today")
              : L("这个范围内还没有请求", "No requests in this range");
            return;
          }
          c.scopeEffect = ovw.data.scope_effective || null;
          /* 部分统计（§5.5）：触顶截断时把「样本均速/已统计请求」与完整窗口区分开，
           * 不把扫描到的部分速度冒充全窗口均速。 */
          c.partialCov = !!(ovw.coverage && ovw.coverage.truncated);
          c.avg = zuHudWindowAvg(pts);
        } else if (ovw && ovw.state === "error") {
          c.cap = L("时间轴加载失败，稍后自动重试", "timeline failed; retrying"); return;
        } else {
          c.skeleton = true; c.cap = ""; return;
        }
        /* 桶模式图例（2026-12-17 用户反馈）：聚合档第二行也列模型——各桶模型明细并集、
         * 先到先列（上限 4 与轮模式同）。桶点仍是统一绿点（环分段不进桶图），图例只标
         * 「这个窗口里出现过哪些模型」，色与 Hover Lens 的模型点同源。旧信封无 models 即空。 */
        for (i = 0; i < pts.length; i++) {
          var bm = pts[i].models || [];
          for (var bj = 0; bj < bm.length; bj++) {
            if (bm[bj]) legendPush(bm[bj].provider_id, bm[bj].model_id);
          }
        }
      }
      /* V4.5 图种：比较优先，其次手动选的（柱状／趋势），否则按档位默认——最近档柱状、今天档按密度（有请求的桶
       * ≤16 用柱）、7 天／30 天折线。筛选只看一个模型：每格取它在该格的分子分母，没有就是空档（不插值、不补零）。 */
      var dense = 0;
      for (i = 0; i < pts.length; i++) if (pts[i].reqs > 0) dense++;
      c.kind = cmpOn ? "compare" : (input.chartKind === "bars" || input.chartKind === "trend" ? input.chartKind
        : (range === "recent" || (range === "today" && dense <= ZU_HUD_DENSE_BARS_MAX) ? "bars" : "trend"));
      var mode0 = drillId && range === "recent" ? "drill" : (reqGran ? "requests" : (range === "recent" ? "turns" : "buckets"));
      if (filterKey && !cmpOn) {
        for (i = 0; i < pts.length; i++) {
          var pe = pts[i], fe = null, ms = pe.turn ? pe.turn.modelStats : pe.modelStats;
          if (pe.cov === "uncovered") continue;
          if (byReq(mode0)) {   // 每点一请求的图：点本来就是这条请求自己的数据，只隐藏别的模型的请求点
            if (pe.key !== filterKey) { pe.y = null; pe.reqs = 0; pe.eligible = 0; pe.out = 0; pe.gen = 0; pe.spdOut = 0; pe.spdGen = 0; pe.segs = null; }
            continue;
          }
          fe = ms ? ms[filterKey] : null;
          if (fe) {
            pe.y = zuHudModelTps(fe); pe.reqs = fe.requests | 0; pe.eligible = fe.eligible | 0;
            pe.out = zuHudPos(fe.output_tokens); pe.gen = zuHudPos(fe.gen_ms); pe.spdOut = pe.out; pe.spdGen = pe.gen;
            pe.segs = null; pe.key = filterKey;
          } else { pe.y = null; pe.reqs = 0; pe.eligible = 0; pe.out = 0; pe.gen = 0; pe.spdOut = 0; pe.spdGen = 0; pe.segs = null; }
        }
        c.avg = zuHudWindowAvg(pts);   // 窗口均速虚线跟着筛选走（与统计行同一份分子分母）
      }
      var lo = Infinity, hi = -Infinity, maxReqs = 0;
      for (i = 0; i < pts.length; i++) {
        var y = pts[i].y;
        if (zuHudIsNum(y)) { if (y < lo) lo = y; if (y > hi) hi = y; }
        if (pts[i].reqs > maxReqs) maxReqs = pts[i].reqs;
        if (pts[i].segs === undefined || pts[i].segs === null) {
          if (pts[i].turn && !filterKey && !cmpOn) pts[i].segs = zuHudRingSegs(pts[i].turn.models, colorOf);
        }
      }
      var clo = Infinity, chi = -Infinity;
      if (cmpOn) {   // 比较：每个模型一条序列，按同一格（轮／桶）对齐；没有样本的格是 null（只画实点、不跨空档连线）
        c.compare = cmpIds.map(function (k) {
          return { key: k, pts: pts.map(function (pe) {
            /* 请求粒度：每格就是一条请求，序列取它自己的速度与归属（轮级合计会在同轮每格重复并串到别的模型） */
            if (mode0 === "requests") {
              var own = pe.cov !== "uncovered" && pe.key === k;
              return { x: pe.x, t: pe.t, y: own ? pe.y : null, reqs: own ? (pe.reqs | 0) : 0 };
            }
            var e = pe.cov === "uncovered" ? null : ((pe.turn ? pe.turn.modelStats : pe.modelStats) || {})[k];
            return { x: pe.x, t: pe.t, y: e ? zuHudModelTps(e) : null, reqs: e ? e.requests | 0 : 0 };
          }) };
        });
        for (i = 0; i < c.compare.length; i++) for (var q2 = 0; q2 < c.compare[i].pts.length; q2++) {
          var cy = c.compare[i].pts[q2].y;
          if (zuHudIsNum(cy)) { if (cy < clo) clo = cy; if (cy > chi) chi = cy; }
        }
        lo = clo; hi = chi;
      }
      if (!(hi >= lo)) { lo = 0; hi = 1; }   // 一个有效点都没有：轴留给单点兜底
      var b = c.kind === "bars" && !cmpOn ? zuHudBounds(0, hi) : zuHudBounds(lo, hi);   // 柱状图从 0 起、按真实峰值封顶（2000+ 不裁）
      var nValid = 0;
      for (i = 0; i < pts.length; i++) if (zuHudIsNum(pts[i].y)) nValid++;
      c.mode = mode0;
      c.n = pts.length; c.pts = pts; c.min = lo; c.max = hi; c.lo = b.lo; c.hi = b.hi;
      c.nValid = nValid;
      c.maxReqs = maxReqs;
      c.barsOff = byReq(c.mode) || c.kind === "bars";   // 下钻／请求粒度／柱状图隐藏微柱（§13.3），不改变绘图区几何
      for (i = 0; i < pts.length; i++) c.pts[i].bar = maxReqs > 0 && c.pts[i].reqs > 0 ? c.pts[i].reqs / maxReqs : null;
      c.turns = turns; c.range = range;
      c.drillTurn = c.mode === "drill" ? drillTurn : null;
      /* 选中序号：主图按轮 id、下钻／请求粒度按请求 id；找不到=-1（面板回落最新） */
      var selIdx = -1;
      if (input.selId) {
        for (i = 0; i < pts.length; i++) {
          var pid = byReq(c.mode) ? (pts[i].req && String(pts[i].req.id)) : (pts[i].turn && pts[i].turn.id);
          if (pid === String(input.selId)) { selIdx = i; break; }
        }
      }
      if (selIdx < 0 && pts.length) selIdx = pts.length - 1;
      if (c.mode === "buckets" && input.hoverIdx >= 0 && input.hoverIdx < pts.length) {
        selIdx = input.hoverIdx;   // 桶模式无持久选择：悬停即所指（否则任何非末桶 hover 全盲）
        input.selId = "";
      }
      c.selIdx = selIdx;
      c.locked = locked; c.hovering = input.hoverIdx === c.selIdx;
      c.xLabels = [];
      if (c.mode === "buckets") {
        for (i = 0; i < pts.length; i++) {
          var dt = new Date(pts[i].t), pad = function (x) { return (x < 10 ? "0" : "") + x; };
          c.xLabels.push({ x: pts[i].x, text: range === "today" ? pad(dt.getHours()) + ":00"
            : (dt.getMonth() + 1) + "/" + dt.getDate() });
        }
      } else if (c.mode === "turns") {
        for (i = 0; i < turns.length; i++) c.xLabels.push({ x: pts[i].x, text: zuHudStamp(turns[i].at, now) });
      } else if (c.mode === "drill" && drillTurn) {
        for (i = 0; i < pts.length; i++) c.xLabels.push({ x: pts[i].x, text: pts[i].t ? zuHudClock(pts[i].t) : "" });
      } else if (c.mode === "requests") {
        for (i = 0; i < pts.length; i++) c.xLabels.push({ x: pts[i].x, text: pts[i].t ? zuHudStamp(pts[i].t, now) : "" });
      }
      /* 图例：轮/下钻列窗口内出现过的模型（撞色顺延）；桶模式列各桶模型明细并集（2026-12-17 用户反馈）；
       * V4.5 比较模式只列集合里的模型。 */
      c.legend = cmpOn ? zuHudLegend(cmpIds.map(function (k) { var q3 = k.split("\x1f"); return { provider: q3[0], model: q3[1] }; })) : zuHudLegend(legendKeys);
      /* V4.5 同一份身份色：撞色顺延只在「范围级 model_stats 的全部身份」上做一次，图例（下钻／筛选／比较都只是子集）、
       * 点、柱、左栏排行共用这张表——各子集各自顺延时，同一个模型在左栏和图上会是两种颜色（12-17 实测下钻图）。 */
      var palOf = {};
      zuHudLegend((c.rankEntries || []).map(function (e) { return { provider: (e || {}).provider_id, model: (e || {}).model_id }; })).forEach(function (l) { palOf[l.key] = l.color; });
      for (i = 0; i < c.legend.length; i++) if (palOf[c.legend[i].key]) c.legend[i].color = palOf[c.legend[i].key];
      /* V4.5 模型强调：比较＝集合里的；筛选＝所选的；否则＝最近使用＋请求最多（其余画中性灰，悬停恢复身份色） */
      /* V4.5：聚合桶（无筛选）不给强调集合——每根柱按自己请求最多的模型亮身份色（12-18 用户反馈）；
       * emph=null 时 litOf 全亮，聚焦（focusModel）变暗照常工作。 */
      c.emph = cmpOn ? zuHudKeySet(cmpIds) : (filterKey ? zuHudKeySet([filterKey])
        : (c.mode === "buckets" ? null : zuHudEmphasis(c.rankEntries, c.lastKey)));
      c.truncated = pool.truncated;
      c.src = pool.src;
      legendColorOf = {};
      for (i = 0; i < c.legend.length; i++) legendColorOf[c.legend[i].key] = c.legend[i].color;
      for (i = 0; i < pts.length; i++) {   // 环分段色回填：与图例同一份顺延结果（先建图例再取色）
        if (pts[i].segs) for (var q = 0; q < pts[i].segs.length; q++) {
          var sg2 = pts[i].segs[q];
          if (sg2.key) sg2.color = legendColorOf[sg2.key] || sg2.color;
        }
      }
      c.focusModel = "";
      if (input.focusModel && c.legend.some(function (l) { return l.key === input.focusModel; })) {
        c.focusModel = input.focusModel;
        for (i = 0; i < pts.length; i++) {
          var ptD = pts[i], has = false;
          if (byReq(c.mode)) has = ptD.key === input.focusModel;
          else if (ptD.models) {   // 桶模式：该时段模型明细里有就算命中（§16.4 目前无入口，行为补全备用）
            if (ptD.key === input.focusModel) has = true;
            else for (var fb = 0; fb < ptD.models.length; fb++) {
              if ((ptD.models[fb].provider_id == null ? "" : String(ptD.models[fb].provider_id)) + "\x1f" +
                  (ptD.models[fb].model_id == null ? "" : String(ptD.models[fb].model_id)) === input.focusModel) { has = true; break; }
            }
          }
          else if (ptD.turn) {
            if (ptD.key === input.focusModel) has = true;
            else for (var fm = 0; fm < ptD.turn.models.length; fm++) {
              if ((ptD.turn.models[fm].provider_id == null ? "" : String(ptD.turn.models[fm].provider_id)) + "\x1f" +
                  (ptD.turn.models[fm].model_id == null ? "" : String(ptD.turn.models[fm].model_id)) === input.focusModel) { has = true; break; }
            }
          }
          pts[i].dim = !has && i !== selIdx;
        }
      }
    }
    fillChart();
    /* V4.5 左栏排行、统计行与范围指纹：排行只从与当前图同一个信封的范围级 model_stats 取（fillChart 里挂到
     * chart.rankEntries）；三个展示面同一拍算出。数据没到位（读取中／失败）时 rank.loaded 为假，左栏出固定高度占位。 */
    var rgE = m.chart.rankEntries || null, rgHas = !!rgE, rgCount = rgE ? rgE.length : 0, ri;
    var rgColorOf = {};
    zuHudLegend((rgE || []).map(function (e) { return { provider: (e || {}).provider_id, model: (e || {}).model_id }; })).forEach(function (l) { rgColorOf[l.key] = l.color; });
    m.rank = zuHudRank(rgE || [], { query: input.query, sort: input.rankSort });
    m.rank.loaded = rgHas; m.rank.single = rgCount === 1; m.rank.truncated = !!m.chart.statsTruncated; m.rank.legacy = !!m.chart.rankLegacy;   // 旧信封：名单来自 models[].n（≤8＋other），不能拿它判「筛选丢失」
    m.rank.lastKey = m.chart.lastKey || ""; m.rank.lastRank = -1; m.rank.lastListed = false; m.rank.lastName = ""; m.rank.lastColor = "";
    for (ri = 0; ri < (rgE || []).length; ri++) {
      var le = rgE[ri];
      if (le && zuHudKeyOf(le.provider_id, le.model_id) === m.rank.lastKey) {
        m.rank.lastName = le.model_id === "other" && le.provider_id == null ? L("其他", "other") : (String(le.model_id || "") || L("模型未知", "unknown model"));
        m.rank.lastColor = rgColorOf[m.rank.lastKey] || "";
      }
    }
    for (ri = 0; ri < m.rank.rows.length; ri++) {
      m.rank.rows[ri].color = rgColorOf[m.rank.rows[ri].key] || "";
      m.rank.rows[ri].selected = m.rank.rows[ri].key === filterKey;
      m.rank.rows[ri].inCompare = cmpIds.indexOf(m.rank.rows[ri].key) >= 0;
      m.rank.rows[ri].isLast = m.rank.rows[ri].key === m.rank.lastKey;
      if (m.rank.rows[ri].isLast) { m.rank.lastRank = ri; m.rank.lastListed = true; }
    }
    /* 筛选的模型不在本范围（切档后丢失）：实例侧据此清筛选并提示；数据没到位时不判丢失 */
    m.filterLost = !!(filterKey && rgHas && !m.chart.rankLegacy && !rgE.some(function (e) { return e && zuHudKeyOf(e.provider_id, e.model_id) === filterKey; }));   // 旧信封名单可能被折并，不判丢失
    /* 左栏占位文案的数据来源状态：读取中写「读取中…」；域不可用／出错写与图注同一句话，不冒充还在读 */
    var rgState = range === "recent" ? (en ? en.state : "none") : (input.overview ? input.overview.state : (en ? en.state : "none"));
    m.rank.fail = !rgHas && rgState !== "" && rgState !== "none" && rgState !== "loading" && rgState !== "ready";
    /* 统计行的辅助格按当前图的有效粒度标注（轮／请求／小时／日） */
    var gUnit = m.chart.mode === "buckets" ? (range === "today" ? ["小时", "hour"] : ["日", "day"])
      : (m.chart.mode === "turns" ? ["轮", "turn"] : ["请求", "request"]);
    m.statsLabels = [["最新" + gUnit[0], "latest " + gUnit[1]], ["最高" + gUnit[0], "top " + gUnit[1]], ["最低" + gUnit[0], "low " + gUnit[1]],
      ["请求数", "requests"], ["模型数", "models"]];
    if (m.chart.mode !== "none" && !(m.chart.skeleton)) {
      /* 模型数＝当前图上出现的模型：下钻／请求粒度取图例（图上出现过的），其余取范围级名单；筛选态恒为 1 */
      m.stats = zuHudStatsRow(m.chart.compare ? [].concat.apply([], m.chart.compare.map(function (s) { return s.pts.map(function (p) { return { y: p.y, reqs: p.reqs, out: 0, gen: 0, spdOut: 0, spdGen: 0 }; }); })) : m.chart.pts,
        filterKey ? 1 : m.chart.compare ? m.chart.compare.length : (byReq(m.chart.mode) ? m.chart.legend.length : rgCount));
      /* 比较模式的主值＝集合内各模型合计的加权（Σ分子÷Σ分母），不是各模型均速的平均 */
      if (m.chart.compare) {
        var cOut = 0, cGen = 0;
        var reqModeC = m.chart.mode === "requests";   // 请求粒度先判（请求点也带 turn，但 Σ÷Σ 要按请求自身累计，不取轮级合计——M1）
        for (ri = 0; ri < m.chart.compare.length; ri++) for (var rj = 0; rj < m.chart.pts.length; rj++) {
          var peC = m.chart.pts[rj], cE = null;
          if (peC.cov !== "uncovered") {   // B1（审查 12-18）：uncovered 桶两键皆无，无防护直接崩
            /* 请求粒度先判（请求点也带 turn，但 Σ÷Σ 要按请求自身累计，不取轮级合计——M1） */
            if (reqModeC) { if (peC.key === m.chart.compare[ri].key) cE = { output_tokens: peC.out, gen_ms: peC.gen }; }
            else if (peC.turn) cE = peC.turn.modelStats[m.chart.compare[ri].key];
            else if (peC.modelStats) cE = peC.modelStats[m.chart.compare[ri].key];
          }
          if (cE && cE.gen_ms > 0) { cOut += cE.output_tokens; cGen += cE.gen_ms; }
        }
        m.stats.avg = cGen > 0 ? cOut * 1000 / cGen : null;
      }
      /* 下钻：主值恒用整轮真值（spdOut／spdGen），截断时逐次预览只是摘要、不拿摘要均速冒充全轮 */
      if (m.chart.mode === "drill" && m.chart.drillTurn) {
        var dT = m.chart.drillTurn;
        m.stats.avg = dT.spdGen > 0 ? dT.spdOut * 1000 / dT.spdGen : null;
      }
    }
    /* 右栏标题与时间跨度：最近档写「最近 N 轮」（请求粒度／下钻写次数），聚合档写档位与粒度 */
    var dtC = m.chart.drillTurn;
    m.ct = cmpOn ? L("模型速度对比", "Model comparison")
      : m.chart.mode === "drill" && dtC ? L("本轮 · ", "turn · ") + ((dtC.reqsTruncated || dtC.subTruncated) ? "≥ " : "") + (dtC.reqs | 0) +
          (dtC.subReqs ? "+" + (dtC.subReqs | 0) : "") + L(" 次请求", " requests")
      : m.chart.mode === "requests" ? L("最近 ", "last ") + m.chart.n + L(" 次请求", " requests")
      : m.chart.mode === "turns" ? L("最近 ", "last ") + turns.length + L(" 轮", " turns")
      : range === "today" ? L("今天 · 小时均速", "today · hourly") : range === "7d" ? L("7 天 · 日均速度", "7d · daily") : L("30 天 · 日均速度", "30d · daily");
    var spanA = "", spanB = "";
    for (ri = 0; ri < m.chart.pts.length; ri++) {
      var sp = m.chart.pts[ri];
      if (!sp.t || sp.cov === "uncovered" || !(sp.reqs > 0) ) continue;
      var spl = m.chart.mode === "buckets" ? (range === "today" ? zuHudClock(sp.t) : zuHudDayShort(sp.t)) : zuHudStamp(sp.t, now);
      if (!spanA) spanA = spl;
      spanB = spl;
    }
    m.chart.rangeText = spanA ? spanA + " – " + spanB : "";
    m.sid = input.sid || "";
    m.fp = zuHudFingerprint(range, { gen: input.gen, sid: input.sid, scope: m.chart.scopeEffect || "", gran: m.chart.mode,
      filter: filterKey, asOf: range === "recent" ? (input.enrich && (input.enrich.asOfMs || input.enrich.as_of_ms) || 0) : (input.overview ? input.overview.asOfMs : 0),
      turns: turns.map(function (t2) { return t2.id; }).join(","), rev: range !== "recent" && input.overview && input.overview.data ? input.overview.data.revision : "" });
    /* V4.5 右栏图例行只列强调的几枚（其余折「其他 N 个」）：集合与着色用的 chart.emph 同一份；聚合档在下面提前返回，故单独成函数 */
    var setLegendRow = function () {
      m.legendRow = m.chart.mode === "none" ? null : zuHudLegendRow(m.chart.legend, m.chart.emph,
        { compareOn: cmpOn, compareIds: cmpIds, filterKey: filterKey, buckets: m.chart.mode === "buckets" });
    };
    if (range !== "recent") {
      /* WP04/§6.6＋G02：聚合范围顶部主值恒＝聚合口径——加载/失败/空档（mode none）不再
       * 落回「最近完成轮」语义：主值空缺、最近实测退到右侧；作用域行只在读到数据时标注。 */
      var chB = m.chart;
      var partialCov = !!chB.partialCov;   /* F01：部分统计时主值口径改叫「样本均速」，作用域标签加「· 部分统计」 */
      /* V4.5：筛选态主值＝该模型在窗口内的加权均速 */
      var unitAgg = cmpOn ? L("比较均速 t/s", "compare avg t/s") : filterKey ? L("模型均速 t/s", "model avg t/s") : (partialCov ? L("样本均速 t/s", "sample avg t/s") : L("窗口均速 t/s", "window avg t/s"));   // 比较模式主值＝集合内 Σ÷Σ，口径同步写明
      if (chB.avg) {
        setHero(chB.avg.tps.toFixed(1), unitAgg,
          tpsBand(chB.avg.tps) ? tpsBand(chB.avg.tps).cls : "");
        /* V4.5：请求数由统计行的「请求数」辅助格唯一承载（验收反馈：主值旁再挂一份「范围内请求」
         * 是同一句话讲两遍，还不带千分位）；部分统计由作用域标签「· 部分统计」与「样本均速」标注。 */
        var bandB = tpsBand(chB.avg.tps);
        if (bandB) { m.cap = tpsBandText(bandB); m.capCls = bandB.cls; }
      } else {
        setHero("—", chB.n ? unitAgg : "", "");
        var hlB = heroLastTurn();
        side(hlB ? hlB.v : "—", L("最近实测", "last measured"));
      }
      if (m.stats && m.stats.avg != null) {   // 统计行在场时主值取它（未舍入的窗口均速），与左栏排行同一份分子分母
        m.hero = m.stats.avg.toFixed(1);
        var bandS = tpsBand(m.stats.avg);
        m.bandCls = bandS ? bandS.cls : "";
        if (bandS) { m.cap = tpsBandText(bandS); m.capCls = bandS.cls; }
      }
      if (chB.scopeEffect) {
        var scopeLabel = chB.scopeEffect === "project" ? L("当前项目", "current project")
          : chB.scopeEffect === "all" ? L("全部项目", "all projects") : L("当前会话", "current session");
        /* 聚合作用域标签走 m.scope（标题行标题右侧），不再占 line2（meta 行留给模型/错误等态语义） */
        m.scope = scopeLabel + (range === "today" ? L(" · 小时聚合", " · hourly") : L(" · 按日聚合", " · daily")) +
          (partialCov ? L(" · 部分统计", " · partial") : "");
      }
      /* 聚合档第二行（2026-12-17 用户反馈）：模型图例＋截至时间，与「最近」档同一行位。
       * 时间＝窗口内最后一笔请求的开始时刻（coverage.to_ms），信封没带就退查询时刻 asOfMs。 */
      if (chB.legend && chB.legend.length) m.modelsLine = chB.legend;
      var covTo = input.overview && input.overview.coverage && zuHudIsNum(input.overview.coverage.to_ms)
        ? input.overview.coverage.to_ms : (input.overview && input.overview.asOfMs);
      /* V4.5 验收反馈（12-18 用户）：截至时间放到柱状图右下角（右栏脚最右），不再占主值区；会话均速整行删除 */
      if (zuHudIsNum(covTo)) {
        m.asOf = zuHudFullStamp(covTo);
        m.asOfFull = new Date(covTo).toLocaleString();
      }
      m.cap2 = "";
      fillBody();
      setLegendRow();
      return m;
    }
    /* 耗时构成（WP01 稳定快照）：底部永远讲「已完成轮次」——生成/等待/思考/工具等运行态
     * 不再覆盖（运行态灰色统计条与进行中提示已按验收反馈删除）。选择优先级与顶部/Lens
     * 同一个 selId：下钻→所属轮；最近→所选轮（默认最新完成）；聚合范围→当前会话最近
     * 完成轮（§10.2 时段累计不盖本轮耗时）。桶模式下 selIdx 是桶序号，禁止拿来索引轮数组。 */
    function fillBody() {
      /* F08：选择优先级不变（下钻→所属轮；轮次图→所选点所属轮），但兜底直接取独立的
       * 最近完成轮——不再依赖 fillChart 是否成功走到给 chart.turns 赋值的那一步。 */
      var selTurn = null;
      if (m.chart.mode === "drill" && m.chart.drillTurn) selTurn = m.chart.drillTurn;
      else if ((m.chart.mode === "turns" || m.chart.mode === "requests") && m.chart.selIdx >= 0 && m.chart.pts[m.chart.selIdx] && m.chart.pts[m.chart.selIdx].turn) selTurn = m.chart.pts[m.chart.selIdx].turn;
      else selTurn = lastCompleted;
      m.bodyTitle = m.chart.mode === "drill" ? L("所属轮次", "Turn")
        : (m.chart.mode === "requests" ? L("请求所属轮次", "Turn of request")
        : (viewing ? L("历史轮次", "History turn") : L("最近轮次", "Latest turn")));   // V4.5 验收反馈：去掉「耗时」
      if (selTurn && selTurn.composition) {
        m.body = { kind: "segment", wallText: zuHudDur(selTurn.wallMs, time) || "—",
          segments: zuHudSegments(selTurn.composition, function (ms) { return zuHudDur(ms, time) || ""; }),
          partial: selTurn.partial };
        return;
      }
      /* 无已完成轮（或读取中/旧信封）：固定空轨道，总耗时 —，不造灰色统计段（§6.5）。
       * 「还没有已完成的轮次」只在数据就绪且确实一个完成轮都没有时才说；读取中/轮没有
       * 构成数据时保持诚实留白，不把「没数据」说成「没有轮」。 */
      m.body = { kind: "segment", wallText: "—", segments: [], partial: false,
        empty: (m.chart.skeleton || (!ready && en && en.state === "loading")) ? L("读取中…", "loading")
          : (!ready ? "" : (!lastCompleted ? L("还没有已完成的轮次", "no completed turn yet") : "")) };
    }
    if (layout === "empty") {
      m.line2 = L("当前会话还没有可用的计时数据", "No timing data for this session yet");
      m.cap = L("缺失值不当作 0", "Missing values are never shown as 0");
      m.cap2 = sess.remote ? L("远端会话按宿主能力降级", "Remote sessions degrade by host capability") : L("历史能力按宿主降级", "History depends on host capability");
      m.body = { kind: "notice", tone: "", text: L("完成首次请求后出现。", "Appears after the first request completes.") };
      m.chart.mode = "none";
      return m;
    }
    if (layout === "stale") {
      var staleClock = zuHudClock(lastRate && lastRate.endedAt);
      m.line2 = sess.remote_error ? L("远端连接报错", "Remote error") : L("远端连接暂不可用", "Remote unavailable");
      m.cap = staleClock ? L("最后一次有效快照 ", "last valid snapshot ") + staleClock : L("远端数据暂不可用", "remote data unavailable");
      m.cap2 = L("不会用旧值冒充实时", "Old values are never presented as live");
      m.time = staleClock;
      m.body = { kind: "notice", tone: "", text: (staleClock ? L("最后一次有效快照 ", "last valid snapshot ") + staleClock + "。" : "") +
        L("请求级明细在远端范围不可用；连接恢复后自动回到实时。", " Request-level details are unavailable for remote scopes; the live view resumes when the connection recovers.") };
      m.chart.mode = "none";
      return m;
    }
    if (layout === "fail" || layout === "retry") {
      var errLabel = L.apply(null, ZU_HUD_ERROR_LABEL[input.errCls] || ZU_HUD_ERROR_LABEL.unknown), errCode = input.errCode || "";
      m.line2 = L("最近错误 · ", "last error · ") + errLabel + (errCode ? " (" + errCode + ")" : "");
      /* 顶部主值恒＝最近完成轮实测（§6.6 语义一致）；重试次数/运行时长退到次级 */
      var hlF = heroLastTurn();
      setHero(hlF ? hlF.v : "—", hlF ? hlF.unit : "", hlF && hlF.band ? hlF.band.cls : "");
      if (key === "retry") {
        m.cap = L("本轮已从报错恢复，继续运行", "turn resumed after the error");
        m.cap2 = L("退避时间未知", "backoff unknown");
        side(String(input.errCount | 0) + L(" 次重试", " retries"), L("本轮已运行 ", "turn running ") + (time(turnElapsed) || "—"));
      } else {
        m.cap = L("宿主报错横幅在场", "host error banner present");
        m.cap2 = L("不推断服务端原因", "server cause not inferred");
        side(time(turnElapsed), L("本轮已运行", "turn running"));
      }
      fillBody();
      m.note = running ? L("主图保持最近轮次趋势", "the trend keeps recent turns") : "";
      return m;
    }
    if (layout === "cancel") {
      m.line2 = L("当前轮由用户取消", "Turn cancelled by the user");
      m.cap = L("取消不计服务端失败", "cancellations are not provider failures");
      m.cap2 = L("已完成的请求留在历史里", "completed requests remain in history");
      m.time = zuHudFullStamp(st && st.endedAt);
      m.body = { kind: "notice", tone: "", text: L("取消是独立终态：不进失败率，也不伪造速度。", "Cancelled is its own terminal state: not a failure, and no speed is invented.") };
      m.chart.mode = m.chart.pts.length ? m.chart.mode : "none";
      return m;
    }
    if (layout === "agent") {
      var activeSubs = Math.max(runningSubs, 1);
      var hlA = heroLastTurn();
      setHero(hlA ? hlA.v : "—", hlA ? hlA.unit : "", hlA && hlA.band ? hlA.band.cls : "");
      side(String(activeSubs) + L(" 个活动代理", " active agents"), L("本轮已运行 ", "turn running ") + (time(turnElapsed) || "—"));
      m.line2 = frameModelOf() || L("主代理与子代理可能同时运行", "main and sub-agents may run concurrently");   /* 2026-12-14 用户定：并行执行态也显示实际模型名（取不到再落回提示） */
      m.cap = L("活动数不是任务完成百分比", "Activity count is not task progress");
      fillBody();
      return m;
    }
    if (layout === "tool" || layout === "toolgroup" || layout === "skill") {
      var clsKey = key === "skill" ? "skill" : key === "toolgroup" ? (sv.groupKind === "terminal" ? "terminal" : "search") : zuHudToolClassOf(sv.toolName);
      var clsLabel = L.apply(null, ZU_HUD_TOOL_CLASS_LABEL[clsKey] || ZU_HUD_TOOL_CLASS_LABEL.other);
      var kindLabel = key === "toolgroup" ? L("工具组", "tool group") : key === "skill" ? L("技能", "skill") : L("工具", "tool");
      var hist = d && d.tools && d.tools[clsKey] ? zuHudPos(d.tools[clsKey].p50_ms) : 0, el = zuHudPos(sv.elapsedMs), longRun = el > 120000;
      var hlT = heroLastTurn();
      setHero(hlT ? hlT.v : "—", hlT ? hlT.unit : "", hlT && hlT.band ? hlT.band.cls : "");
      side(time(el) || "—", (kindLabel === clsLabel ? clsLabel : kindLabel) + L("已运行 ", " running "));
      m.line2 = (kindLabel === clsLabel ? clsLabel : kindLabel + " · " + clsLabel) + L(" · 仅显示脱敏类别", " · class only");
      m.cap = longRun ? L("本次工具运行较长", "long tool run") : L("工具在跑不代表卡死", "a running tool is not a hang");
      m.cap2 = hist ? L("同类历史中位 ", "class median ") + time(hist) + (el > hist * 3 ? L(" · 本次偏长", " · longer than usual") : "") : "";
      fillBody();
      return m;
    }
    if (layout === "think") {
      var hlK = heroLastTurn();
      setHero(hlK ? hlK.v : "—", hlK ? hlK.unit : "", hlK && hlK.band ? hlK.band.cls : "");
      /* V4.5 验收反馈（用户在界面上选中这两行）：「宿主已提供推理行」是开发腔——按「说人话」改写 */
      m.line2 = L("模型正在思考，还没有可见输出", "the model is thinking; no visible output yet");
      m.cap = L("思考内容不显示，正文还没开始", "reasoning is not shown; the answer has not started");
      side(time(since) || "—", L("思考经过", "thinking for"));
      fillBody();
      return m;
    }
    if (layout === "generate") {
      var est = sv ? zuHudPos(sv.speedValue) : 0, band = est ? tpsBand(est) : null;
      setHero(est ? num(est, true) : "—", est ? L("估算 t/s", "est t/s") : "", sv && sv.cls || "");
      m.cap = L("实时字符估算 · 非最终实测", "live character estimate · not final");
      var reqN = input.sameTurn && zuHudIsNum(lt.requests) ? lt.requests + 1 : 0;
      m.line2 = (frameModelOf() || L("模型未知", "unknown model")) + (reqN ? L(" · 本轮第 ", " · request #") + reqN + L(" 次请求", " this turn") : L(" · 本轮进行中", " · turn in progress"));
      if (turnElapsed >= 0) side(time(turnElapsed), L("本轮已运行", "turn running"));
      fillBody();
      if (!band) m.note = L("估算值无效，不判速度档", "estimate is invalid; no speed band");
      return m;
    }
    if (layout === "wait") {
      var hlW = heroLastTurn();
      setHero(hlW ? hlW.v : "—", hlW ? hlW.unit : "", hlW && hlW.band ? hlW.band.cls : "");
      side(time(since) || "—", L("已等待", "waited"));
      m.line2 = (frameModelOf() || L("模型未知", "unknown model")) + L(" · 尚无首字", " · no first token yet");
      var ttP50 = base && base.ttft_ms ? zuHudPos(base.ttft_ms.p50) : 0, ttP90 = base && base.ttft_ms ? zuHudPos(base.ttft_ms.p90) : 0;
      if (ttP90 && since > ttP90) {
        m.cap = L("超过历史 TTFT P90（", "above the historical TTFT P90 (") + zuHudSec(ttP90) + "）"; m.capTone = "warning";
      } else {
        m.cap = L("等待原因无法确定", "the cause of waiting is unknown");
      }
      m.cap2 = "";
      fillBody();
      return m;
    }
    /* 最近完成（idle）——查看历史（悬停/锁定轮或请求）也走这一套。V4.5：主值恒＝窗口均速（截断轮在池里时叫样本均速），
     * 悬停只动气泡与底部耗时、不改主值／统计／排序；所选轮或请求自己的速度与请求数放在耗时区标题旁（bodySub）。 */
    fillBody();
    var chart = m.chart, selPt = chart.selIdx >= 0 ? chart.pts[chart.selIdx] : null;
    var selTurn = chart.mode === "drill" ? chart.drillTurn : (selPt && selPt.turn ? selPt.turn : null);
    var selReq = byReq(chart.mode) && selPt ? selPt.req : null;
    var sampleRecent = false;
    for (var sr2 = 0; sr2 < turns.length; sr2++) if (turns[sr2].reqsTruncated || turns[sr2].subTruncated) sampleRecent = true;
    if (m.stats && m.stats.avg != null) {
      setHero(m.stats.avg.toFixed(1), chart.mode === "drill" ? L("本轮均速 t/s", "turn avg t/s") : cmpOn ? L("比较均速 t/s", "compare avg t/s") : filterKey ? L("模型均速 t/s", "model avg t/s")
        : (sampleRecent ? L("样本均速 t/s", "sample avg t/s") : L("窗口均速 t/s", "window avg t/s")), tpsBand(m.stats.avg) ? tpsBand(m.stats.avg).cls : "");
      var bandR = tpsBand(m.stats.avg);
      if (bandR) { m.cap = tpsBandText(bandR); m.capCls = bandR.cls; }
      m.cap2 = "";   // V4.5 验收反馈（12-18 用户）：会话均速四个档都不再显示
    } else {
      setHero("—", chart.mode === "none" || chart.skeleton ? "" : (cmpOn ? L("比较均速 t/s", "compare avg t/s") : filterKey ? L("模型均速 t/s", "model avg t/s")
        : (sampleRecent ? L("样本均速 t/s", "sample avg t/s") : L("窗口均速 t/s", "window avg t/s"))), "");
    }
    if (selReq) {
      m.bodySub = (selReq.model_id || L("模型未知", "unknown model")) + L(" · 单次请求 ", " · request ") + (chart.selIdx + 1) + "/" + chart.n +
        " · " + (zuHudIsNum(selReq.tps) && selReq.tps >= 0 ? selReq.tps.toFixed(1) + L(" t/s", " t/s") : "—");
      m.timeFull = (selReq.at || selReq.completed_at) ? new Date(selReq.at || selReq.completed_at).toLocaleString() : "";
      m.modelsLine = chart.legend;   // 下钻同理：列该轮请求点出现过的全部模型
    } else if (selTurn) {
      /* 所述轮的模型身份（单模型＝模型名，混合＝个数）与请求数放耗时区标题旁；G03：截断轮的加权只覆盖预算内样本——
       * 请求数加「≥」不冒充全量 */
      var selModels = selTurn.models.length > 1 ? selTurn.models.length + L(" 个模型", " model(s)")
        : (selTurn.models[0] ? (selTurn.models[0].model_id || L("模型未知", "unknown model")) : L("模型未知", "unknown model"));
      m.bodySub = selModels +
        L(" · 本轮 ", " · turn ") + ((selTurn.reqsTruncated || selTurn.subTruncated) ? "≥ " : "") + (selTurn.reqs | 0) +
        (selTurn.subReqs ? "+" + (selTurn.subReqs | 0) : "") + L(" 次请求", " request(s)") +
        (filterKey ? "" : " · " + (selTurn.tps != null ? selTurn.tps.toFixed(1) + L(" t/s", " t/s") : "—"));
      m.timeFull = selTurn.at ? new Date(selTurn.at).toLocaleString() : "";
    }
    /* 模型行＝图上出现过的全部模型（与圆点同一份配色表；2026-12-11 用户要求：各轮模型不同时，圆点代表谁要看得出） */
    m.modelsLine = chart.legend;
    setLegendRow();
    if (chart.mode === "drill" && chart.drillTurn && chart.drillTurn.previewTruncated && !m.note) {
      var dF = chart.drillFull;
      if (dF && dF.state === "ready" && dF.done)
        m.note = dF.capped ? L("已读取前 2000 次请求（封顶）", "first 2000 requests loaded (capped)")
          : L("全量 ", "all ") + dF.n + L(" 次请求已读取", " requests loaded");
      else if (dF && (dF.state === "loading" || (dF.state === "ready" && !dF.done)))
        m.note = L("正在读取全部逐次请求…（当前先显示预览）", "loading the full request list… (preview shown for now)");
      else
        m.note = L("预览最近 ", "previewing the most recent ") + chart.drillTurn.preview.length + L(" 次请求（完整记录按需读取）", " requests of this turn (bounded preview)");
    }
    if (evicted) m.note = L("已锁定的轮次超出趋势窗口，已回到最近轮次", "the locked turn left the trend window; back to the latest");
    else if (ready && !selTurn && !selReq && turns.length) m.note = "";
    if (ready && latestNoteOf()) m.note = latestNoteOf();
    /* F09 新鲜度提示（§10.5）：SWR 保留旧数据时如实说「这是什么时候的快照」——
     * 不冒充实时，也不新增常驻行（复用现有 note 位，优先级高于普通提示）。 */
    if (ready && en && en.reason === "refresh_failed")
      m.note = L("后台刷新失败，当前是 ", "refresh failed; showing the ") +
        (zuHudClock(en.at) || L("此前", "previous")) + L(" 的最近快照", " snapshot");
    return m;

    /* 最近完成轮的轮均实测（WP01 §6.6）：无完成轮时回退统计帧最近请求速度并如实标注；
     * G03：该轮被读取预算截断时单位标注「样本」——加权只覆盖前 1000 次请求，不冒充全轮。 */
    function heroLastTurn() {
      var lt = turns.length ? turns[turns.length - 1] : null;
      var t = lt ? zuHudPos(lt.tps) : 0;
      if (t) return { v: t.toFixed(1), unit: lt.reqsTruncated ? L("轮均 t/s（样本）", " avg t/s (sample)") : L("轮均 t/s", " avg t/s"), band: tpsBand(t), recent: false };
      if (frameTps) return { v: frameTps.toFixed(1), unit: L(" t/s（最近请求）", " t/s (latest request)"), band: tpsBand(frameTps), recent: true };
      return null;
    }
    function frameModelOf() { return lastRate && lastRate.model ? String(lastRate.model) : (items.length ? items[items.length - 1].model : ""); }
    function latestNoteOf() {
      var latest = d && d.latest_request || null;
      if (!latest) return "";
      if (zuHudIsNum(latest.retry_count) && latest.retry_count > 0) return L("最近一次请求经历 ", "latest request went through ") + latest.retry_count + L(" 次重试", " retries");
      return "";
    }
  }
  function zuHudBlank() { return ""; }
  function zuHudStr(v) { return v == null ? "—" : String(v); }
