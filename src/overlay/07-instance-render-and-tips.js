    /* ---------- 渲染 ---------- */
    function fmt(n, count) {
      if (typeof mobileMode !== "undefined" && mobileMode && (typeof n !== "number" || !isFinite(n))) return "—";
      n = n || 0;
      if (state.forceKmb && !count) {
        // 按原始 token 数四舍五入，避免缩放后的浮点半数偏差。
        if (n >= 1e9) return (Math.round(n / 1e7) / 100).toFixed(2) + "B";
        if (n >= 1e6) return (Math.round(n / 1e4) / 100).toFixed(2) + "M";
        if (n >= 1e3) return (Math.round(n / 100) / 10).toFixed(1) + "K";
        return String(n);
      }
      if (cnUnits()) {
        if (n >= 1e8) return cnUnit(n / 1e8) + "亿";
        if (n >= 1e4) return cnUnit(n / 1e4) + "万";
        return String(n);
      }
      if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
      if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
      if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
      return String(n);
    }
    function countFmt(n) { return fmt(n, true); }
    function cnUnit(x) { return zuNumTrim2(x); }   // 至多两位小数并去尾零：58.25万、142万、1亿（数字与单位不留空格：等宽字体下空格占满一格；实现委托 00-ui-c 分片 zuNumTrim2，切片测试须预拼该分片）
    function sec(ms) { return ms ? (ms / 1000).toFixed(1) + "s" : "–"; }
    /* v300：长时长换算（会话累计「会话总耗时」专用）——跨会话总生成时长可达小时级，
     * 裸秒数（12301.2s）既难读又会撑爆 1/3 列宽；<1min 显秒、<1h 显分钟、其余显小时 */
    function secLong(ms) {
      if (!ms) return "–";
      var s2 = ms / 1000;
      if (s2 < 60) return s2.toFixed(1) + "s";
      if (s2 < 3600) return (s2 / 60).toFixed(1) + "m";
      return (s2 / 3600).toFixed(1) + "h";
    }


    /* 超限判定：最近一次"上下文超限被拒"晚于最近成功请求 = 仍处于超限状态（该请求
     * status=error，不进任何 completed 统计，只能这样单独检测）。html() 与气泡共用。 */
    function excActive(s) {
      return !!(s && s.ctx_exc > 0 && s.ctx_exc >= (s.last_at || 0));
    }

    function cachePct(cache, input) {
      // 无原生 title：原生提示向下弹且与自绘 tooltip 双显闪烁（v33 移除），定义见各项 tooltip 明细
      return input > 0 ? '<span class="dim">' + Math.round(cache / input * 100) + "%</span>" : "";
    }

    /* 档位表（v131 用户规格 2026-10-27）：额度/上下文各五档，按已用百分比判定（含下限不含
     * 上限），从高到低首个命中即档；类名与下方 CSS 手写规则同源（TPS_BANDS 同款纪律）。
     * 额度五档=emerald/sky/amber/orange/rose，上下文五档=slate/indigo/violet/orange/red；
     * 额度 ≥100% 满档（zu-qb-exc）保留 v127 呼吸闪烁特效（用户规格）。 */
    var CTX_BANDS = [
      { min: 90, cls: "crit" },
      { min: 80, cls: "high" },
      { min: 50, cls: "mid" },
      { min: 30, cls: "norm" },
      { min: 0, cls: "calm" },
    ];
    var QUOTA_BANDS = [
      { min: 100, cls: "zu-qb-exc" },
      { min: 90, cls: "zu-qb-crit" },
      { min: 80, cls: "zu-qb-high" },
      { min: 50, cls: "zu-qb-mid" },
      { min: 30, cls: "zu-qb-norm" },
      { min: 0, cls: "zu-qb-calm" },
    ];
    function bandOf(bands, pct) {
      for (var i = 0; i < bands.length; i++) if (pct >= bands[i].min) return bands[i].cls;
      return bands[bands.length - 1].cls;
    }
    /* 上下文分档口径（v93 起唯一消费方是原生按钮增强；原状态条上下文格已删）。
     * cw 优先级：手动覆盖 > 原生按钮 aria-label 读到的总量（nativeCtxVal）> 会话 context_window。
     * 压缩激活（exc）是过程态优先档；v92 百万窗口提前预警（40/60）随统一百分比规格废止。 */
    function ctxBandOf(sess) {
      var cw = parseInt(state.ctxOv, 10) || nativeCtxVal || (sess && sess.context_window) || 0;
      var pct = cw ? (sess && sess.ctx || 0) / cw * 100 : 0;
      var exc = excActive(sess);
      return { cw: cw, pct: pct, cls: exc ? "exc" : bandOf(CTX_BANDS, pct), exc: exc };
    }

    /* 显示顺序：本轮 → 会话 → 工具 → 今日 → 子代理；token 后带缓存命中率。
     * v31：条面只放主数值；悬停改自绘 tooltip（向上弹），随渲染以 tips[]
     * 按 .it 顺序挂到元素 __tip，全部为字符串单页（{tabs:[...]} 多 tab 机制 v49 起
     * 无条目使用已删除：子代理改点击面板，tooltip 不再承载 tab 切换）。
     * 缓存写入/思考/重试/错误均 >0 才显示，0 时不产生噪音。 */
    function fmtTime(ms) {
      var d = ms ? new Date(ms) : null;
      return d ? (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" +
        (d.getMinutes() < 10 ? "0" : "") + d.getMinutes() + ":" +
        (d.getSeconds() < 10 ? "0" : "") + d.getSeconds() : "?";
    }
    function fmtStart(ms) {   // 「最后活动」等非时间范围时间戳：完整日期 YYYY-MM-DD HH:MM（v210 起时间范围行全部改用 fmtStartS）
      if (!ms) return "?";
      var d = new Date(ms);
      function two(v) { return (v < 10 ? "0" : "") + v; }
      return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) +
        " " + two(d.getHours()) + ":" + two(d.getMinutes());
    }
    function fmtStartS(ms) {   // 时间范围行精确到秒：v166 会话累计/项目累计先行，v210 用户规格扩展到本轮/今日合计与速率 tooltip 最近一段（全部时间范围行统一到秒）
      if (!ms) return "?";
      /* 空值 "?" 与无效日期的 NaN 串呈现原样（差异 9）：Invalid Date 的逐位 getter 恒为 NaN，
       * 迁移前输出恒为字面量 "NaN-NaN-NaN NaN:NaN:NaN"，这里显式落同一串。 */
      return zuStampValid(ms) || "NaN-NaN-NaN NaN:NaN:NaN";
    }
    /* v222：速度卡「时间范围」行取值——主数字为会话均/桥态时取会话累计口径
     * （started→last_at，与会话累计 tooltip 同源同款）；「最近一段」回退态取段范围
     * （startedAt→endedAt）。起点缺失视为无有效范围（半程范围无意义），整行不渲染。 */
    function speedSpan(started, ended) {
      return started ? { start: fmtStartS(started), end: ended ? fmtStartS(ended) : "" } : null;
    }
    function ioc(inp, out, cache, rea, cw) {   // 悬停明细行：输入/输出/缓存命中/缓存写入/思考
      return L("输入 ", "Input ") + fmt(inp) + L(" / 输出 ", " / Output ") + fmt(out) + L(" / 缓存命中 ", " / Cache read ") + fmt(cache) +
        (cw > 0 ? L(" / 缓存写入 ", " / Cache write ") + fmt(cw) : "") +
        (rea > 0 ? L(" / 思考 ", " / Thinking ") + fmt(rea) : "");
    }
    /* 结构化 tooltip（v67.1）：\x01 前缀标记 HTML 内容（drawTip 分流），行/脚注排版与
     * 回复末尾统计行 tooltip 同款；动态值一律过 ttEsc（innerHTML 安全，如工具名/错误文案） */
    function ttEsc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    /* ---------- 速度格稳定占位：展示模型 ----------
     * 状态判定仍只在 02 分片 zuBarSpeedView；这里把它的结构化字段翻成格面的「标签 / 数值 / 单位」，
     * 禁止解析 text 文案反推状态。全称 text 继续供 tooltip、aria-label 与「···」菜单使用。纯函数放在
     * 实例级渲染助手区：html() 的 VM 切片夹具统一按「ttEsc 到 stubFor」区间取助手，放模块级会让
     * 53 例布局回归同时 ReferenceError（zuSpeedFace is not defined）。
     * 工具短名表：完整动词表在 03 分片 ZU_TOOL_VERBS，tooltip 仍用完整态。 */
    var ZU_SPEED_TOOL_LABELS = {
      Read: ["读取", "Read"], Write: ["写入", "Write"], Edit: ["编辑", "Edit"], ApplyPatch: ["编辑", "Edit"],
      Bash: ["执行", "Run"], Grep: ["搜索", "Find"], Glob: ["搜索", "Find"], WebSearch: ["搜索", "Find"],
      web_search: ["搜索", "Find"], WebFetch: ["网页", "Fetch"],
      TodoWrite: ["待办", "Todo"], TodoRead: ["待办", "Todo"], Skill: ["技能", "Skill"],
      ReadSessionContext: ["上下文", "Ctx"], Agent: ["代理", "Agent"], Task: ["代理", "Agent"],
      SendMessage: ["消息", "Send"], TaskOutput: ["输出", "Out"], TaskStop: ["停止", "Stop"],
      CreateWorkflow: ["流程", "Flow"],
    };
    function zuSpPad(n) { return n < 10 ? "0" + n : String(n); }
    /* 格面紧凑时间（时间格式表）：不足 1 秒一位小数（0.5s，向下截断不进位），其后整数秒两位补零
     * （03s），分:秒，时:分:秒，跨天 天+时。刷新节奏由展示协调器的计时节流（ZU_SPEED_DISP_MS.time）
     * 决定——同一状态里耗时文本每 time 毫秒才换一次，格式本身不决定刷新频率。只影响格面；
     * tooltip 与统计行的既有时间文案不变。非法值返回空串（格面不显示数值）。 */
    function zuSpTime(ms) {
      if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "";
      var s = Math.floor(ms / 1000);
      if (s < 1) return (((ms / 100) | 0) / 10).toFixed(1) + "s";
      if (s < 60) return zuSpPad(s) + "s";
      if (s < 3600) return Math.floor(s / 60) + ":" + zuSpPad(s % 60);
      if (s < 86400) return Math.floor(s / 3600) + ":" + zuSpPad(Math.floor(s / 60) % 60) + ":" + zuSpPad(s % 60);
      return Math.floor(s / 86400) + L("天", "d ") + (Math.floor(s / 3600) % 24) + L("时", "h");
    }
    /* 格面数值：万以上缩写（仅展示层，不参与分档；k/M/B/T 逐级，进位不跨档：999999→1.0M）；
     * 估算态恒一位小数，完成态沿用既有「整数不带小数」格式。非有限/负值返回空串
     * （调用方既有策略已拒绝，绝不伪造 0）。tooltip 读真实视图，保留原始精确数值。 */
    function zuSpNum(v, est) {
      if (typeof v !== "number" || !isFinite(v) || v < 0) return "";
      if (v < 10000) return (est || v % 1) ? v.toFixed(1) : String(v);
      var units = ["k", "M", "B", "T"], i = 0, x = v / 1000;
      while (i < units.length - 1 && x >= 999.95) { x /= 1000; i++; }   // 候选缩写值进位到 1000.x 就升一级单位
      return (x >= 1000 ? String(Math.round(x)) : x.toFixed(1)) + units[i];
    }
    /* 展示模型：{label, value, unit}。view = zuBarSpeedView 的返回值，或 DB 回退伪视图
     * {kind:"avg"|"real", db:true, speedValue}。kind avg 的面数字取 latest（最后一轮真实
     * 速度，v298），不取 speedValue（那是会话均，只在 tooltip）；DB 回退无标签（v452，
     * 与完成态同面；例外 v476：精简 chip 的会话均兜底面传 avgFace，带「均」标签）。无值可显返回 null。 */
    /* v463 无计时面（用户实报截图「执行」右侧空一大块，指示「优化为 正在执行」）：宿主从 tool_input_start 起就把工具行
     * 算进行中，但 inputStreaming 行不写 startedAt——工具真正开跑前数值位是空的，固定宽里两字状态词只占 28px。
     * 已登记的短状态词换成四字说法填上这块（实机量过：四字 56px 从 11px 界面字号起在默认条与药丸各档都放得下，最紧的是
     * 药丸宽裕档 11px——标签可用 44.6px，v477 起空数值位不占位，为 49.6px；英文动名词自然宽须 ≤ 约 55px@14px
     * （macOS 系统字体的标定；zh-CN Windows 上 system-ui 是微软雅黑 UI，英文动名词更宽，余量见规格），取在该档也放得下
     * 的短动名词，Think/Todo/Agent 的动名词放不下、英文不换）；一出计时换回短状态词 + 数字（四字说法带数字放不下）。只改格面：aria-label / 菜单全称仍是 text；
     * 技能名、MCP 服务名、未登记工具的原始名不换。行 = [短 zh, 短 en, 无计时 zh, 无计时 en]。 */
    var ZU_SPEED_NAKED = (function () {
      var rows = [
        ["思考", "Think", "正在思考", "Think"], ["读取", "Read", "正在读取", "Reading"], ["写入", "Write", "正在写入", "Writing"],
        ["编辑", "Edit", "正在编辑", "Editing"], ["执行", "Run", "正在执行", "Running"], ["搜索", "Find", "正在搜索", "Finding"],
        ["网页", "Fetch", "正在打开", "Loading"], ["待办", "Todo", "更新待办", "Todo"], ["技能", "Skill", "正在调用", "Calling"],
        ["上下文", "Ctx", "正在读取", "Loading"], ["代理", "Agent", "正在派发", "Agent"], ["消息", "Send", "正在发送", "Sending"],
        ["输出", "Out", "正在查看", "Polling"], ["停止", "Stop", "正在停止", "Halting"], ["流程", "Flow", "正在启动", "Starting"],
        ["查阅", "Scan", "正在查阅", "Reading"], ["终端", "Shell", "正在执行", "Running"], ["代码", "Code", "正在运行", "Running"],
        ["电脑", "Cua", "正在操作", "Clicking"],
        ["待批", "Wait", "等待审批", "Waiting"], ["提问", "Ask", "等待回答", "Asking"],   /* v919 等待态（Await 带计时在默认药丸档放不下，内置浏览器量宽实证） */
      ];
      var m = {};
      for (var i = 0; i < rows.length; i++) { m[rows[i][0]] = rows[i]; m[rows[i][1]] = rows[i]; }
      return function (lab) { var r = m[lab]; return r ? L(r[2], r[3]) : lab; };
    })();
    /* v683 子代理并行数：zuBarSpeedView 的 activeCount（子代理速率桥 count）守卫读取，
     * 非子代理视图/缺字段/非有限值一律 0（不足 2 也不显示）。格面数量与精简 chip 的 ×N 共用这一出口。 */
    function zuSpeedSubCnt(view) {
      return view && view.kind === "subagent" && typeof view.activeCount === "number" && isFinite(view.activeCount) && view.activeCount >= 2 ? view.activeCount : 0;
    }
    /* v713 运行状态图标类型（展示层纯函数，只读 kind/phase/toolName 结构化字段，不解析文案）：
     * subagent=Agent 机器人（并行 ≥2 用错位叠层）；tool 相位里 toolName=Agent（子代理暂无有效速度时
     * 08 synthesizeBackgroundStats 走 kind=tool 的合成态）也用单机器人；toolgroup=层叠、skill=代码、
     * thinking=动效脑、普通工具=扳手；估算/完成态与未知 kind 沿用 v77 相位映射（thinking→脑、
     * tool→扳手、其余→闪电）。只改展示层派生，zuBarSpeedView 与状态机零改动。
     * 层叠/代码路径与 02 分片 tooltip 左卡 icoPaths 同源（本分片自包含，不跨分片引用）。 */
    function zuSpeedIconKind(view) {
      if (!view) return "bolt";
      var k = view.kind;
      if (k === "subagent") return zuSpeedSubCnt(view) >= 2 ? "bots" : "bot";
      if (k === "toolgroup") return "layers";
      if (k === "skill") return "code";
      if (k === "tool") return String(view.toolName || "") === "Agent" ? "bot" : "wrench";
      if (k === "thinking") return "think";
      /* v919：等待审批=锁、等待回答=问号、出错=警示（只读 kind 结构化字段，与 02 分片左卡 icoPaths 同源） */
      if (k === "approval") return "lock";
      if (k === "question") return "help";
      if (k === "error") return "alert";
      var ph = view.phase;
      return ph === "thinking" ? "think" : ph === "tool" ? "wrench" : "bolt";
    }
    /* v683 相位签名 → v713 图标类型进签名：08 原地更新同签名只重写面（图标不动），图标类型或
     * 并行个数变化（普通工具↔单子代理、单子代理↔多子代理、个数 2→3/3→2、Agent↔Skill↔工具组）
     * 必须让签名失配、走既有「整格重写」链换图标。07 render 与 08 updateLive 同用本函数，
     * 两处签名口径必须一致。 */
    function zuSpeedPhaseSig(view) {
      if (!view) return "";   // 空视图：空签名（与既有 livePhaseCur 初值口径一致；DB 回退口另走 iconKind）
      var icon = zuSpeedIconKind(view);
      var cnt = zuSpeedSubCnt(view);
      return cnt ? icon + "#" + cnt : icon;
    }
    function zuSpeedFace(view, autoWidth) {
      if (!view) return null;
      var k = view.kind, lab = "", val = "", unit = "", glue = false, unitGlue = false, cntFace = false;
      if (k === "subagent") {
        /* v713（用户规格「运行状态图标语义化、数量与速度分离」）：条面/药丸去掉「子」/「子·」前缀——
         * 单子代理=机器人图标 + 数值 + 单位；并行 ≥2 的数量改走正常基线排列（标签槽出低强调
         * xN 计数，不再是图标角标/悬浮上标），与速度不粘连。单位按 v485 口径放得下就带：无数量面腾出了
         * 旧标签位（≤6 字符带，无头 Chrome 按真函数+宿主 CSS 量宽：1286.5+t/s 三 item 63.0px ≤
         * .zu-live 73.4px 余 10.4px，与完成态「250.0 t/s」同形同源）；带数量面按「计数标签+数值 ≤7 字符」
         * 预算带单位（v746：默认条非窄档格宽 6.6em→7.6em。真机实测 zu-tight 档 12px、页面真实字体：原格内可用
         * 64.2px，「x2+间距+五字符数值+间距+t/s−贴紧」=71.7px；标签槽是唯一可收缩项，放不下先丢的是 xN 计数，
         * 所以预算按两者合计字符数判，x12+五字符=8 字符起让位。窄档与药丸不出数量面的单位，见 06 分片）。
         * 数值为空的兜底（生产端已保证新鲜有效，非有限值才会到这里）保留
         * 「子」标识、不显数量、不伪造 0。精简 chip（autoWidth、无图标）保留「子」语义标识：
         * 单子=「子·」/「子」贴紧（沿用 v461 长度制）、多子改基线「子×N」（v683 上标退役）。 */
        val = zuSpNum(view.speedValue, true);   // v452：格面不带 ≈（估算靠流光与全称区分）
        var subCnt = zuSpeedSubCnt(view);
        if (autoWidth) {
          if (subCnt) lab = L("子", "A") + "×" + subCnt;
          else { lab = val.length < 6 ? L("子·", "Ag·") : L("子", "A"); glue = true; }   // 标签与数值贴紧：zuSpeedFaceHtml 给标签加 zu-sp-glue
          if (val) { unit = "t/s"; unitGlue = true; }   // chip 按内容定宽：恒带单位
        } else if (val) {
          if (subCnt) { lab = "x" + subCnt; cntFace = true; if (lab.length + val.length <= 7) { unit = "t/s"; unitGlue = true; } }
          else if (val.length <= 6) { unit = "t/s"; unitGlue = true; }
        } else {
          lab = L("子", "A");
        }
      } else if (k === "estimate") {
        /* v454：生成中也不带「生成」标签（用户指示），与完成态同面；流光动画区分生成中，aria/tooltip 全称不变 */
        lab = ""; val = zuSpNum(view.speedValue, true); unit = "t/s";
      } else if (k === "avg" || k === "real") {
        /* 精度逐字沿用 text：real 恒一位小数（250.0），avg 与 DB 回退整数不带小数（250） */
        val = zuSpNum(view.latest != null ? view.latest : view.speedValue, k === "real" && !view.db);
        if (!val) return null;
        unit = "t/s";
        /* v452：DB 回退不再带「历史」标签（用户指示），与完成态同面；不冒充实时的区分在
         * 全称（aria/data-zu-full 写「最近一段」）与无流光，tooltip 仍按回退卡展示。 */
        /* v476（用户裁定）：精简 chip 的会话均兜底面——有会话均而没有最近一段速度时不再留空（chip 无图标，留空即空壳）。
         * 只有 11 分片传 avgFace：标签「均」与最后一轮真实速度区分，面对象带 avg，标签挂 zu-sp-avg 类，
         * 06 分片紧张档对它不去标签（窄窗下会话均也不冒充最后一轮速度）。 */
        if (view.avgFace) lab = L("均", "Avg");
      } else if (k === "thinking") {
        lab = L("思考", "Think"); val = zuSpTime(view.elapsedMs);
      } else if (k === "approval") {
        /* v919 等待态：标签 + 已等待时长（工具行没写起点时只剩标签，走下方四字说法） */
        lab = L("待批", "Wait"); val = zuSpTime(view.elapsedMs);
      } else if (k === "question") {
        lab = L("提问", "Ask"); val = zuSpTime(view.elapsedMs);
      } else if (k === "error") {
        lab = L("出错", "Error");   /* v919：失败轮的静态告警面，无计时 */
      } else if (k === "toolgroup") {
        lab = view.groupKind === "terminal" ? L("终端", "Shell") : L("查阅", "Scan");
        val = zuSpTime(view.elapsedMs);
      } else if (k === "skill") {
        lab = view.nameText || L("技能", "Skill"); val = zuSpTime(view.elapsedMs);
      } else {
        var tn = String(view.toolName || ""), pair = ZU_SPEED_TOOL_LABELS[tn];
        if (pair) lab = L(pair[0], pair[1]);
        else if (tn.indexOf("mcp__computer-use__") === 0) lab = L("电脑", "Cua");
        else if (tn.indexOf("mcp__") === 0) lab = tn.slice(5).split("__")[0] || L("工具", "Tool");
        else if (tn.indexOf("js") === 0) lab = L("代码", "Code");
        else lab = tn || L("执行", "Run");
        val = zuSpTime(view.elapsedMs);
      }
      if (!val && lab) lab = ZU_SPEED_NAKED(lab);   // v463：无计时面换成四字说法
      /* v464 长计时面（用户实报截图「思... 1:22:02」）：计时满 1 小时起写法变长（1:22:02、N天N时，
       * 实测 45.7~52.8px@14px），固定宽 6.6em 里两字状态词放不下、被省略成「思...」——这时不出
       * 文字标签，只留图标 + 时间（图标已表达状态；aria-label / 菜单全称 / tooltip 不变）。
       * 精简 chip（autoWidth）不在此列：它按内容定宽，中等档本来就是按「Think 23:59:59」标定的，状态词放得下 */
      else if (!autoWidth && unit === "" && typeof view.elapsedMs === "number" && view.elapsedMs >= 3600000) lab = "";
      var face = { label: lab, value: val, unit: unit, glue: glue };
      if (cntFace) face.cnt = true;   // v713：条面并行数量走标签槽（低强调 xN 计数，非角标/上标）
      if (unitGlue) face.unitGlue = true;   // v485：只有带单位的子代理面带 unitGlue（其余面的对象形状不变）
      if (view.avgFace) face.avg = true;   // v476：只有会话均兜底面带 avg（其余面的对象形状不变）
      return face;
    }
    /* 速度格稳定占位：格面=标签 + 数值 + 单位三个 span，文案由上方展示模型 zuSpeedFace 从结构化
     * 字段翻出（不解析 text）；数字与单位仍是零空格两 item、
     * 间距由 gap 提供（v326 机制延续）。声明必须在实例一级：07 render、08 updateLive 原地更新、
     * 11 compact chip 三处消费——放在 html(d) 分支块内是 Annex B 块级函数声明，live 分支执行时
     * 绑定未初始化（TypeError），跨分片 08 直接 ReferenceError（实测 44 测试红）。 */
    function zuSpeedFaceHtml(view, autoWidth) {
      var f = zuSpeedFace(view, autoWidth);
      if (!f) return "";
      /* v461：精简 chip 单子代理面（glue）的标签与数值贴紧——zu-sp-glue 用负外边距抵消 .zu-live 的
       * gap（06 分片）；v485：子代理面的单位贴紧（zu-sp-unit-glue），v711 起抵消后留 3px；
       * v713：条面并行数量走标签槽（zu-sp-cnt，低强调 xN 计数） */
      var glue = !!f.glue;
      return '<span class="zu-sp-label' + (f.cnt ? " zu-sp-cnt dim" : "") + (glue ? " zu-sp-glue" : "") + (f.avg ? " zu-sp-avg" : "") + '">' + ttEsc(f.label) +
        '</span><span class="zu-sp-val">' + ttEsc(f.value) + '</span>' +
        (f.unit ? '<span class="zu-sp-unit dim' + (f.unitGlue ? " zu-sp-unit-glue" : "") + '">' + ttEsc(f.unit) + '</span>' : "");
    }
    /* 速度格图标（v713 运行状态语义化，类型由 zuSpeedIconKind 从结构化字段派生）：
     * 思考=动效脑、普通工具=扳手、Agent=单机器人（含子代理暂无有效速度的 kind=tool/toolName=Agent
     * 合成态）、并行 ≥2 子代理=错位叠层双机器人、工具组=层叠、Skill=代码、其余相位=闪电。
     * 07 整条渲染与 08 原地换图标共用同一出口。机器人=24 盒线性头形（圆角头+天线+双目点，lucide
     * bot 同族）；叠层两只 0.78 缩比错位（后右上、前左下），组内 stroke-width 2.44 补偿缩放
     * 保持 1.9 视觉线宽不变；层叠/代码路径与 02 分片 tooltip 左卡 icoPaths 同源（本分片自包含，
     * 不跨分片引用）。数量在全称（aria-label/data-zu-full 的 ×N）里已有，图标不带数字。 */
    function zuSpeedIconHtml(view) {
      var BOT = '<rect width="16" height="12" x="4" y="8" rx="2"/><path d="M12 8V4H8"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>';
      var kind = zuSpeedIconKind(view);
      return kind === "think" ? zuIcoThinking()
        : kind === "wrench" ? ico('<path d="M14.5 2.5a6 6 0 0 0-5.6 8.1L3.3 16.2a3.2 3.2 0 0 0 4.5 4.5l5.6-5.6a6 6 0 0 0 8.1-5.6l-4.1 3-3.8-3.8 3-4.1a6 6 0 0 0-2.1-2.1z"/>')
        : kind === "bot" ? ico(BOT)
        : kind === "bots" ? ico('<g transform="translate(6.8,-1.6) scale(0.78)" stroke-width="2.44"><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M12 8V4H8"/><path d="M15 13v2"/><path d="M9 13v2"/></g><g transform="translate(-0.4,6.8) scale(0.78)" stroke-width="2.44">' + BOT + "</g>")
        : kind === "layers" ? ico('<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>')
        : kind === "code" ? ico('<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>')
        /* v919：等待审批=锁、等待回答=问号、出错=警示（与 02 分片左卡 icoPaths 同源） */
        : kind === "lock" ? ico('<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>')
        : kind === "help" ? ico('<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>')
        : kind === "alert" ? ico('<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>')
        : ico('<path d="M13.5 2 3.5 13.5H11L10 22l10.5-12H13l.5-8z"/>');
    }
    /* 速度格全称：aria-label 供读屏（格面精简/省略时仍得全文），data-zu-full 供「···」菜单显示完整状态词。
     * 两处来源不同：aria-label 取展示视图（与格面同节奏，高频速度更新不触发重复播报）；
     * data-zu-full 取真实视图 live（缺省回退 full）——菜单值保持最新。zuSpeedCellAttrs 供 07
     * 整条渲染拼开标签，zuSpeedCellSync 供 08 原地更新（值未变不写）。 */
    function zuSpeedAria(full) {
      var name = L("生成速度", "Generation speed"), text = String(full || "");
      return text ? name + " " + text : name;
    }
    function zuSpeedCellAttrs(full, live) {
      return 'aria-label="' + escAttr(zuSpeedAria(full)) + '" data-zu-full="' + escAttr(String(live || full || "")) + '"';
    }
    function zuSpeedCellSync(cell, full, live) {
      if (!cell) return;
      var text = String(live || full || "");
      if (cell.dataset && cell.dataset.zuFull !== text) cell.dataset.zuFull = text;
      var aria = zuSpeedAria(String(full || ""));
      /* v757：条件同时对真实属性——条面内容变化不再换节点（08 render 走树同步），格上的 __zuSpAria 可能还是
       * 上一拍的值而 aria-label 已被同步成渲染时的值；只比缓存会在「展示态 A→B→A」时漏写，属性停在 B。 */
      if (cell.setAttribute && (cell.__zuSpAria !== aria || (cell.getAttribute && cell.getAttribute("aria-label") !== aria))) {
        cell.setAttribute("aria-label", aria);
        cell.__zuSpAria = aria;
      }
    }
    function ttH(t) { return '<div class="rt-h">' + ttEsc(t) + "</div>"; }
    var RT_ATOM_RE = /(?:[¥$]\d[\d,.]*|\b\d[\d,.]*(?:\s*(?:tok\/s|t\/s|tokens?|requests?|calls?|s|ms|次|轮|万|亿|%))(?=$|[\s，；。·（）()]))/g;
    function ttAtomHtml(escaped) { return escaped.replace(RT_ATOM_RE, '<span class="rt-atom">$&</span>'); }
    function ttRow(k, v) {
      return '<div class="rt-row"><b>' + ttEsc(k) + '</b><span>' + ttAtomHtml(ttEsc(v)) + "</span></div>";
    }
    /* v164：吸底行（时间范围）——长明细滚动时固定在滚动视口底缘，内容不足时无异状 */
    function ttRowPin(k, v) {
      return '<div class="rt-row rt-pin"><b>' + ttEsc(k) + '</b><span>' + ttAtomHtml(ttEsc(v)) + "</span></div>";
    }
    function ttNote(v) { return '<div class="rt-note">' + ttEsc(v) + "</div>"; }
    /* v670：statHeadFiller 退役（「按用量排序」行删除，排序态由排行头下拉+方向按钮承载） */
    /* ---------- v535 统计卡密度 ----------
     * 只改「拼哪些行/格与明细切片数」：compact 隐藏规模行/耗时行/范围说明行/输入输出副行
     * （statKpi sub）与构成条、占比条（调用点内联门控），明细切片 3；standard=现状；
     * detail=standard 全部 + 明细切片 8 + 输入副行增显缓存写入 + 规模行下「趋势 · 分布」
     * 直跳链接（turn scope 不支持不渲染）。样式/组类/阶梯/断点零改动、零新 CSS 类。
     * 位置在早段 helpers 区——切片夹具
     * （fmt→档位表、fmtTime→v202、ttEsc→stubFor 各族区间）随段装载，引用不断链。 */
    function zuDensity() {
      return (state && (state.density === "compact" || state.density === "detail")) ? state.density : "standard";
    }
    function zuDetailSlice(base) {
      var d = zuDensity();
      return d === "compact" ? 3 : d === "detail" ? 8 : base;
    }
    /* v638：statCacheWriteSub / statTrendLinks 随四行 KPI 卡退役——缓存写入迁扩展区
     * 用量组（statExtGroups）、趋势/分布直跳迁分析壳趋势入口与扩展区「百分位与分布」 */
    /* ---------- v535 四卡「详情」入口----------
     * 点击时一次性派生 scope（api.getScope()=readPaneScope，不订阅不 acquire）→
     * window.__zusageUsageDetail.open(kind, scope, triggerEl)；主 tip 以弹层同款
     * cause="sub-pop" 收起。远端 pane 恒渲染、置 aria-disabled，打开后由弹框显
     * remote_scope（fail-closed 不偷查本地）；mobileMode 不渲染入口。 */
    /* 桥读取统一入口：getScope 抛异常或返回非对象一律按「读不到」处理（走下面的远端仲裁，fail-closed），
     * 不让桥的异常打断四张统计卡的悬停卡渲染 */
    function statDetailScopeNow() {
      try {
        var raw = (typeof api !== "undefined" && api && typeof api.getScope === "function") ? api.getScope() : null;
        return raw && typeof raw === "object" ? raw : null;
      } catch (e) { return null; }
    }
    function statDetailRemoteNow() {
      var raw = statDetailScopeNow();
      if (!raw || typeof raw.sid !== "string" || !raw.sid) return statDetailRemoteEvidence();   // 身份读不到：按统计链同款仲裁，不默认当本地
      if (raw.remoteSessionId && String(raw.remoteSessionId).trim()) return true;
      if (raw.identity && typeof REMOTE_IDENTITY_RE !== "undefined" && REMOTE_IDENTITY_RE.test(raw.identity)) return true;
      return statDetailRemoteBound();   // 本地形态：泵若仍把本 pane 绑定在远端（刚从远端切回本地的窗口期），同统计链「绑定与身份不一致即拒」口径
    }
    function statDetailRemoteBound() {   // 泵对本地 / 无身份 pane 恒写空串绑定（显式隔离）：空串 = 本地，非空才是远端绑定
      try {
        var d2 = (typeof state !== "undefined" && state && state.data) ? state.data : null;
        var b2 = d2 && d2.scope_bindings;
        // 与统计链同款写法：只认自有键（pid 撞上 __proto__ / constructor 这类原型键名时不走原型链），且值非空才算远端绑定
        return !!(b2 && typeof b2 === "object" && typeof pid !== "undefined" && pid && Object.prototype.hasOwnProperty.call(b2, pid) && b2[pid]);
      } catch (e) { return true; }
    }
    /* 身份读不到时的远端仲裁（center 规格 §1.2「带工作区身份但不可判定 → 同远端」；与 00 分片 sessionFor 的
     * 无桥回退、02 分片 zuKey 同门控）：只有本窗明确没有任何远端证据（快照 remote_evidence === false）、当前会话行
     * 未标远端、泵没有把本 pane 绑定到远端，才按本地放行；否则 fail-closed 当远端——不然无桥远端窗格的
     * 今日 / 项目 / 全部项目入口会偷查本地库（这三类 scope 的 sessionId 为空，主进程的远端拒绝对它们不生效）。 */
    function statDetailRemoteEvidence() {
      var d = (typeof state !== "undefined" && state && state.data) ? state.data : null;
      if (!d || d.remote_evidence !== false) return true;
      var cur = d.session;                                   // 快照当前会话行（sess 只是 html(d) 里的局部变量，这里读不到）
      if (cur && cur.remote === true) return true;
      return statDetailRemoteBound();
    }
    function statDetailBtn(kind) {
      if (typeof mobileMode !== "undefined" && mobileMode) return "";
      var remote = statDetailRemoteNow();
      return '<button type="button" class="zu-detail-btn" data-zu-detail="' + kind + '" tabindex="0" aria-label="' + escAttr(L("统计详情", "Usage details")) + '"' +
        ' title="' + escAttr(L("统计详情", "Usage details")) + '"' + (remote ? ' aria-disabled="true"' : "") + '>' +
        (typeof zuIcon === "function" ? zuIcon("detail", 14) : "") + '</button>';
    }
    /* 帧内锚数据（turnEndedMs 只在快照帧里）：随四卡分支写入，点击时并入 scope */
    var statDetailData = {};
    /* ---------- v711 Usage Inspector 3.1----------
     * 分析区视图偏好（zusage3.statAna，按卡类存 view/metric/split/mode——只存卡类与
     * 展示选择，绝不存项目/会话/模型/桶等身份）。
     * 密度解耦（3.1）：compact/standard/detail 仅控制排版间距与默认可见行数，
     * 绝不门控分析能力或隐藏缓存命中率/构成条。
     * 偏好迁移与 effective fallback 分离：旧偏好 detail/rank/modelrank 幂等归一为 models；
     * 图表暂不可用时仅在运行时回退默认本地视图，不抹除用户已保存的 trend 偏好。 */
    /* v715 紧凑化：图表只留 6 个快捷指标——「更多指标」下拉与 7 个扩展指标入口退役；
     * 旧偏好里存下的扩展指标名过不了白名单，statChartMount/加载路径按默认回退 Token。 */
    var STAT_ANA_METRICS = ["tokens", "cost", "calls", "speed", "ttft", "traffic"];
    var STAT_ANA_SPLITS = ["model", "modelAt", "provider", "agent", "source", "agentUa"];
    var STAT_ANA_MODES = ["bars", "line"];
    function statAnaNormalizeView(anaKind, raw) {
      if (raw === "trend") return "trend";
      if (anaKind === "all_projects") {
        if (raw === "models" || raw === "modelrank" || raw === "detail" || raw === "rank") return "models";
        return "projects";
      }
      if (raw === "models" || raw === "detail" || raw === "rank" || raw === "modelrank") return "models";
      return "models";
    }
    function statAnaSanitizePref(anaKind, obj) {
      var out = {};
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
      if (typeof obj.view === "string") out.view = statAnaNormalizeView(anaKind, obj.view);
      if (typeof obj.metric === "string" && STAT_ANA_METRICS.indexOf(obj.metric) >= 0) out.metric = obj.metric;
      if (typeof obj.split === "string" && STAT_ANA_SPLITS.indexOf(obj.split) >= 0) out.split = obj.split;
      if (typeof obj.mode === "string" && STAT_ANA_MODES.indexOf(obj.mode) >= 0) out.mode = obj.mode;
      return out;
    }
    var statAnaPrefs = (function () {
      try {
        var raw = JSON.parse(localStorage.getItem("zusage3.statAna") || "{}");
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        var clean = {};
        ["turn", "session", "today", "project", "all_projects"].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(raw, k)) clean[k] = statAnaSanitizePref(k, raw[k]);
        });
        return clean;
      } catch (e) { return {}; }
    })();
    function statAnaKind(kind) { return (kind === "project" && projTipScope === "all") ? "all_projects" : kind; }
    function statAnaSavedView(kind) {
      var k = statAnaKind(kind);
      var p = statAnaPrefs[k];
      return (p && typeof p.view === "string") ? statAnaNormalizeView(k, p.view) : (k === "all_projects" ? "projects" : "models");
    }
    function statAnaView(kind) {
      var k = statAnaKind(kind);
      var saved = statAnaSavedView(kind);
      var chartable = typeof statChartAvailable === "function" && statChartAvailable();
      /* 本地视图（models / projects）与图表能力彻底解耦；仅 trend 受 chartable 门控，
       * 不可用时只做运行时 effective fallback，不覆盖已保存的 trend 偏好。 */
      if (saved === "trend" && !chartable) return k === "all_projects" ? "projects" : "models";
      return saved;
    }
    function statAnaPrefSave(kind, patch) {
      var key = statAnaKind(kind);
      var p = statAnaPrefs[key] ? Object.assign({}, statAnaPrefs[key]) : {};
      if (patch && patch.view !== undefined) p.view = statAnaNormalizeView(key, patch.view);
      if (patch && typeof patch.metric === "string" && STAT_ANA_METRICS.indexOf(patch.metric) >= 0) p.metric = patch.metric;
      if (patch && typeof patch.split === "string" && STAT_ANA_SPLITS.indexOf(patch.split) >= 0) p.split = patch.split;
      if (patch && typeof patch.mode === "string" && STAT_ANA_MODES.indexOf(patch.mode) >= 0) p.mode = patch.mode;
      statAnaPrefs[key] = p;
      try { localStorage.setItem("zusage3.statAna", JSON.stringify(statAnaPrefs)); } catch (e) { }
    }
    function statDetailOpen(kind, triggerEl, view, chartFilter, chartScope) {
      var scope = {};
      var raw = statDetailScopeNow();
      if (raw && typeof raw.sid === "string" && raw.sid) {
        scope.sessionId = raw.sid;
        if (raw.remoteSessionId && String(raw.remoteSessionId).trim()) scope.remoteSessionId = raw.remoteSessionId;
        if (raw.identity) scope.identity = raw.identity;   // 只供弹框侧远端兜底判定，不进查询 scope
      }
      var remote = statDetailRemoteNow();
      if (kind === "project" && projTipScope === "all") kind = "all_projects";
      if (kind === "project") {
        /* pj 快照无 directory/projectId 字段（_project_usage 出口仅 name）——项目身份锚
         * 取桥 scope 的 workspacePath；不一致时弹框按 scope_mismatch/空态承载 */
        if (raw && raw.workspacePath) scope.directory = raw.workspacePath;
        if (chartScope && chartScope.kind === "project") {
          scope.directory = chartScope.directory;
          scope.projectId = chartScope.projectId;
          scope.chartProjectExact = true;
        }
      }
      var dd = statDetailData[kind] || {};
      if (dd.sessionId) scope.sessionId = dd.sessionId;
      if (dd.turnEndedMs > 0) scope.turnEndedMs = Math.floor(dd.turnEndedMs);
      scope.remote = remote;
      var ud = (typeof window !== "undefined") ? window.__zusageUsageDetail : null;
      if (ud && typeof ud.open === "function") {
        /* 第 4 参：view = 直跳视图（trend / percentiles，由弹框白名单收窄）；paneRoot = 当前 pane 的 SessionPane 根
         * （入口按钮在挂 body 的 tooltip 里，弹框沿父链找不到 pane 根，切会话失效观察器就挂不上） */
        ud.open(kind, scope, triggerEl, { view: view, chartFilter: chartFilter, paneRoot: (typeof subRowPaneRoot === "function" ? subRowPaneRoot() : null) });
      }
      if (typeof hideTip === "function") hideTip(true, "sub-pop");
    }
    var lastDetailId = "";
    function statDetailActivate(e) {
      var el = e.target && e.target.closest && e.target.closest("[data-zu-detail]");
      if (!el) return false;
      if (e.type === "pointerdown" && e.button) return true;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      var kind = el.getAttribute("data-zu-detail") || "";
      var view = el.getAttribute("data-zu-detailview") || "";
      var id = kind + "#" + view;
      if (e.type === "pointerdown") {
        statDetailOpen(kind, el, view);
        lastDetailId = id;
        return true;
      }
      if (lastDetailId === id) { lastDetailId = ""; return true; }
      statDetailOpen(kind, el, view);
      return true;
    }
    function statDetailKeydown(e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var el = e.target && e.target.closest && e.target.closest("[data-zu-detail]");
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      statDetailOpen(el.getAttribute("data-zu-detail") || "", el, el.getAttribute("data-zu-detailview") || "");
    }
    /* 图表每次只绑定当前浮层和 scope；旧主进程不暴露 usageChart 能力时不查询。 */
    var statChartState = null, statChartGeneration = 0, statChartFlight = null;
    function statChartUnavailableReason() {
      if (typeof mobileMode !== "undefined" && mobileMode) {
        return { code: "mobile", text: L("移动端远控暂不支持趋势", "Trends unavailable on mobile remote") };
      }
      if (statDetailRemoteNow()) {
        return { code: "remote", text: L("远程会话暂不支持趋势", "Trends unavailable for remote sessions") };
      }
      if (!(typeof window !== "undefined" && window.__zusagePluginState && window.__zusagePluginState.usageChart === true)) {
        return { code: "old_bridge", text: L("趋势暂不可用（主桥未声明图表能力）", "Trends unavailable (bridge lacks chart capability)") };
      }
      return null;
    }
    function statChartAvailable() {
      return statChartUnavailableReason() === null;
    }
    /* v638：statChartShell 退役——分析壳 statAnalysisShell 只在 rank/trend 视图渲染
     * chart 分片（T22：首次打开概览零图表查询），加载/不可用态由其体承载。 */
    function statChartClose() {
      statChartGeneration++;
      if (statChartState && statChartState.refreshTimer && typeof clearTimeout === "function") clearTimeout(statChartState.refreshTimer);
      if (statChartState && statChartState.focusTimer && typeof clearTimeout === "function") clearTimeout(statChartState.focusTimer);
      /* 删除回调不能取消 Python；在途槽保留到回包或超时，防止切范围后重叠查询。 */
      statChartState = null;
    }
    function statChartStampUA(kind, row) {
      /* v321/F03：turn/session 卡显示 combined（含子代理），指纹若只打基座六字段，
       * 子代理变化对趋势全盲——把 combined 修订并入指纹（today/project/all 基座
       * 本已含子，不需要）。 */
      var base = statChartStamp(row);
      var au = state.data && state.data.agentUsage;
      var blk = au && au.v === 1 && (kind === "turn" ? au.turn : kind === "session" ? au.session : null);
      if (!blk || !blk.combined) return base;   // v321/F12：未知版本不并入指纹
      var c = blk.combined;
      return base + "|" + (c.requests || 0) + "|" + (c.total || 0) + "|" + (blk.status || "");
    }
    function statChartStamp(row) {
      row = row || {};
      /* v642.2（review F-R2-06）：纳入快照价表修订戳（pricingRev）——价表 12h 同步后
       * 已打开图表的指纹变化触发限频重取；旧帧缺键按空串（退化为旧行为） */
      return [row.requests, row.total, row.last_at, row.ended, row.turn_id,
        (state.data && state.data.pricingRev) || ""].join("|");
    }
    function statChartFingerprint(kind) {
      var data = statDetailData[kind] || {}, date = kind === "today" ? new Date().toDateString() : "";
      return JSON.stringify([data.chartStamp || "", date]);
    }
    function statChartScopeDay(kind) { return kind === "today" ? new Date().toDateString() : ""; }
    function statChartScope(kind) {
      var raw = statDetailScopeNow(), scope = { kind: kind };
      if (kind === "project" && projTipScope === "all") scope.kind = "all_projects";
      if (scope.kind === "turn" || scope.kind === "session") {
        var anchor = statDetailData[scope.kind] || {};
        if (anchor.sessionId && raw && raw.sid && anchor.sessionId !== raw.sid) return null;
        scope.sessionId = anchor.sessionId || (raw && raw.sid) || "";
        if (!scope.sessionId) return null;
        if (scope.kind === "turn") {
          if (typeof anchor.turnId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(anchor.turnId)) return null;
          scope.chartTurnId = anchor.turnId;
        }
      } else if (scope.kind === "project") {
        var project = statDetailData.project || {};
        if (!raw || !raw.sid || raw.sid !== project.sessionId ||
            typeof project.projectId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(project.projectId) ||
            typeof project.directory !== "string" || !project.directory.trim()) return null;
        scope.directory = project.directory;
        scope.projectId = project.projectId;
      }
      return scope;
    }
    function statChartScopeMatches(record) {
      return JSON.stringify(statChartScope(record.kind)) === record.key &&
        statChartScopeDay(record.scope.kind) === record.scopeDay;
    }
    function statChartNeedsReset() {
      if (!statChartState || typeof tip === "undefined" || !tip || tip.style.display !== "block") return false;
      var host = tip.querySelector(".zu-chart-section");
      return !!host && (statDetailRemoteNow() || !statChartAvailable() ||
        !statChartScopeMatches(statChartState) ||
        (!!host.__zuChartCost && !state.cost));
    }
    function statChartHasFocus(host) {
      return !!(host && typeof host.contains === "function" && typeof document !== "undefined" &&
        document.activeElement && host.contains(document.activeElement));
    }
    function statChartHasSelection(host) {
      try {
        var selection = typeof window !== "undefined" && window.getSelection && window.getSelection();
        if (!host || !selection || selection.isCollapsed) return false;
        if ((selection.anchorNode && host.contains(selection.anchorNode)) || (selection.focusNode && host.contains(selection.focusNode))) return true;
        return !!(selection.rangeCount && selection.getRangeAt(0).intersectsNode(host));
      } catch (e) { return false; }
    }
    function statChartInteracting(host) { return statChartHasFocus(host) || statChartHasSelection(host); }
    function statChartRender(force) {
      if (!statChartState || typeof tip === "undefined" || !tip || tip.style.display !== "block") return;
      var host = tip.querySelector(".zu-chart-section");
      if (!host || host.getAttribute("data-zu-chart-kind") !== statChartState.kind) return;
      if (!force && statChartInteracting(host)) { statChartState.needsRender = true; return; }
      var record = statChartState;
      record.needsRender = false;
      record.rebuilding = true;
      try {
      if (!statChartState.data) {
        /* v716 统一加载/终态（六态推导见 zuChartVisualState）：loading 复用已有骨架
         * DOM（重复 render 不重建节点、不重启动画）；error 走统一终态标记，重试沿用
         * data-zu-chart-refresh 委托与限频；empty 为防御态。终态清 Loading 专属
         * min-height（v663 shell 预留）与 aria-busy，骨架标记同步退役。 */
        var vs = zuChartVisualState(statChartState);
        if (vs === "loading" && host.__zuChartSkeleton && host.querySelector(".zu-chart-loading")) {
          host.__zuChartRendered = true;
          host.__zuChartCost = !!state.cost;   /* 同步费用开关（审查 R-INFO-5：陈旧值会重触发 force render） */
          return;
        }
        host.innerHTML = vs === "loading" ? zuChartLoadingMarkup(L, statChartSkeletonRanks(statChartState.kind)) :
          vs === "error" ? zuChartErrorMarkup(L, statChartState.error, true) : zuChartEmptyMarkup(L);
        host.__zuChartSkeleton = vs === "loading";
        host.__zuChartRendered = true;
        host.__zuChartCost = !!state.cost;
        if (vs === "loading") host.setAttribute("aria-busy", "true");
        else host.removeAttribute("aria-busy");
        if (host.style && host.style.minHeight) host.style.minHeight = "";
        return;
      }
      var frame = statChartState.data, opts = statChartState.options;
      opts.cost = !!state.cost && !!(frame.meta && frame.meta.costAvailable === true) &&
        typeof zuChartCostsUsable === "function" && zuChartCostsUsable(frame.items);
      opts.agentAvailable = !!(frame.meta && frame.meta.agentAvailable);
      opts.trafficAvailable = !!(frame.meta && frame.meta.trafficAvailable);
      /* v642：来源拆分可用性按行字段探测（旧主桥/旧 Python 帧无 sourceKey → 不可用） */
      opts.sourceAvailable = Array.isArray(frame.items) && frame.items.length > 0 && frame.items[0].sourceKey !== undefined;
      /* 3.2（Issue #862）：代理归属拆分仅在统一范围回包（meta.ua=true）且分组带 ua 字段时可选 */
      opts.agentUaAvailable = !!(frame.meta && frame.meta.ua === true) &&
        Array.isArray(frame.items) && frame.items.length > 0 && frame.items[0].ua !== undefined;
      opts.bucket = frame.meta && frame.meta.bucket;
      var firstMs = frame.coverage && frame.coverage.firstMs;
      opts.rankDrillable = typeof firstMs === "number" && isFinite(firstMs) && firstMs >= 1 &&
        zuChartValidMs(Math.floor(firstMs)) && zuChartValidMs(frame.meta && frame.meta.windowEndMs) &&
        Math.floor(firstMs) < frame.meta.windowEndMs;
      if (!opts.cost && opts.metric === "cost") opts.metric = "tokens";
      if (!opts.agentAvailable && opts.split === "agent") opts.split = "model";
      if (!opts.sourceAvailable && opts.split === "source") opts.split = "model";
      if (!opts.agentUaAvailable && opts.split === "agentUa") opts.split = "model";   /* 3.2：统一口径回包缺席=legacy，归属拆分诚实回退 */
      opts.formatAxis = function (v, metric) {
        if (metric === "cost") return fmtMoney(v);
        if (metric === "speed") return v.toFixed(1);
        if (metric === "ttft") return sec(v);
        return metric === "calls" ? countFmt(v) : fmt(v);
      };
      var notice = frame.status === "partial" ? '<div class="zu-chart-empty">' + ttEsc(L("部分数据不完整，图表仅供参考", "Some data is incomplete")) + '</div>' : '';
      if (state.cost && !opts.cost) notice += '<div class="zu-chart-empty">' + ttEsc(frame.meta && frame.meta.costReason === "cost_mismatch" ?
        L("图表费用无法与统计口径对账", "Chart costs could not be reconciled") : L("图表费用数据不完整", "Chart cost data is incomplete")) + '</div>';
      /* v716 State F 刷新失败：旧图保留，顶部标注失败并明确仍为上次结果（具体原因进
       * title）；State C 正常重取（stale 无 error）沿用既有「数据已更新，正在刷新图表」。 */
      if (statChartState.error) notice += '<div class="zu-chart-empty" title="' + escAttr(statChartState.error) + '">' +
        ttEsc(L("更新失败，仍显示上次结果", "Update failed; showing the last result")) + '</div>';
      else if (statChartState.stale) notice += '<div class="zu-chart-empty">' + ttEsc(L("数据已更新，正在刷新图表", "Data changed; refreshing chart")) + '</div>';
      /* v715 紧凑辅助行：左侧「取数 M/D HH:MM · 范围 M/D HH:MM — M/D HH:MM」（同年省年份），
       * 右侧「部分费用为估价」（cost_fuzzy 提示从独立告警行并入）+ 刷新；
       * 数据不完整/无法对账/刷新中等异常提示仍独立成行。
       * v716 State C 无感刷新：在途时辅助行右侧追加「正在更新数据」轻提示（不重建图表）。 */
      var estimate = opts.cost && Array.isArray(frame.warnings) && frame.warnings.indexOf("cost_fuzzy") >= 0 ?
        L("部分费用为估价", "Some costs are estimates") : "";
      var live = statChartState.requestId || statChartState.waiting || statChartState.dirty ?
        '<span class="zu-chart-live" role="status">' + (typeof zuIcon === "function" ? zuIcon("loaderCircle", 12) : "") +
        ttEsc(L("正在更新数据", "Updating data")) + '</span>' : "";
      var timing = typeof frame.asOfMs === "number" && isFinite(frame.asOfMs) ? L("取数 ", "As of ") + zuChartTimeLabel(frame.asOfMs, "hour", false) : "";
      var rangeStart = frame.meta && frame.meta.windowStartMs > 0 ? frame.meta.windowStartMs : frame.coverage && frame.coverage.firstMs;
      if (frame.meta && rangeStart > 0 && frame.meta.windowEndMs > rangeStart) {
        var crossYear = new Date(rangeStart).getFullYear() !== new Date(frame.meta.windowEndMs).getFullYear();
        timing += (timing ? " · " : "") + L("范围 ", "Range ") + zuChartTimeLabel(rangeStart, "hour", crossYear) + " — " + zuChartTimeLabel(frame.meta.windowEndMs, "hour", crossYear);
      }
      var toolbar = '<div class="zu-chart-freshness"><span class="zu-chart-fresh-info">' + ttEsc(timing) + '</span>' +
        (estimate ? '<span class="zu-chart-estimate">' + ttEsc(estimate) + '</span>' : '') + live +
        '<button type="button" class="zu-chart-refresh" data-zu-chart-refresh' + (statChartState.requestId ? ' disabled' : '') + '>' + ttEsc(L("刷新", "Refresh")) + '</button></div>';
      statChartState.grouped = zuChartGroup(frame.items, opts.split, opts.metric);
      /* v674.1（审查 B1/M1 修复）：排行选中是唯一事实源——每次渲染读活的 statRankPick，
       * 按显示名解析组键后同步 picked.groupKey（图表组键是 parts JSON）；解析不到不动
       * picked（不伪造选中）。行取消/图表清除回写 statRankPick 后，这里自然跟进，
       * 陈旧快照复活问题不复存在（rankPickName 快照已退役）。 */
      /* v674.2（复审 M-1）：数据落地侧行→图播种——明细视图点行后图表首开（记录 picked
       * 为空）时，活选中按名解析命中才写入；行取消/Esc/unpick 都先清 statRankPick，
       * 读活值不会复活 B1 的陈旧快照问题 */
      var srcF = statRankSrcOfKind(statChartState.kind);
      var gF = statRankResolveGroup(srcF);
      if (gF && !(statChartState.picked && statChartState.picked.groupKey != null)) {
        statChartState.picked = statChartState.picked || {};
        statChartState.picked.groupKey = gF.key;
        if (!statChartState.options.highlight) statChartState.options.highlight = gF.key;
      }
      statRankChartFollow();
      /* v674.1（审查 m1 修复）：opts.picked 自 v641 引入以来从未接线——chips 行、排行按钮
       * aria-pressed、下钻门控在生产恒空。此处每帧同步，选中态首次真正可见。 */
      opts.picked = statChartState.picked || null;
      host.innerHTML = notice + toolbar + zuChartMarkup(frame.items, opts, L, opts.formatAxis);
      host.__zuChartRendered = true;
      host.__zuChartCost = !!state.cost;
      /* v716 Ready：清 Loading 专属 min-height 与 aria-busy，骨架标记退役 */
      host.__zuChartSkeleton = false;
      host.removeAttribute("aria-busy");
      if (host.style && host.style.minHeight) host.style.minHeight = "";
      var canvas = host.querySelector("canvas.zu-chart-svg");
      if (canvas && typeof zuChartPaint === "function") zuChartPaint(canvas, frame.items, opts, statChartState.grouped);
      if (typeof positionTip === "function" && typeof tipFor !== "undefined" && tipFor) positionTip(tipFor, true);
      } finally { record.rebuilding = false; }
    }
    function statChartQueuePending() {
      var record = statChartState;
      if (!record || record.rebuilding || !tip || tip.style.display !== "block") return;
      var host = tip.querySelector(".zu-chart-section");
      if (!host || (!record.pendingData && !record.needsRender && !statChartNeedsReset()) || record.focusTimer) return;
      var generation = statChartGeneration;
      /* focusout 在浏览器完成焦点迁移前派发；下一任务才替换旧节点，避免打断目标控件获得焦点。 */
      record.focusTimer = setTimeout(function () {
        record.focusTimer = 0;
        if (statChartState !== record || statChartGeneration !== generation || record.rebuilding ||
            !tip || tip.style.display !== "block" || (typeof tip.isConnected === "boolean" && !tip.isConnected) ||
            tip.querySelector(".zu-chart-section") !== host) return;
        if (statChartNeedsReset()) {
          statChartMount();
          if (statChartState !== record || tip.querySelector(".zu-chart-section") !== host || statChartNeedsReset()) return;
        }
        if (record.dirty || record.requestStamp !== statChartFingerprint(record.scope.kind)) {
          record.pendingData = null;
          statChartSchedule(record, false);
          return;
        }
        if (statChartInteracting(host)) return;
        var pending = record.pendingData;
        if (pending) {
          record.data = pending; record.pendingData = null; record.stale = false;
        }
        if (record.needsRender || pending) statChartRender(true);
      }, 0);
    }
    function statChartApplyPending(e) {
      var host = tip && tip.querySelector(".zu-chart-section");
      if (!host || !e.target || !host.contains(e.target) || (e.relatedTarget && host.contains(e.relatedTarget))) return;
      statChartQueuePending();
    }
    function statChartSelectionChanged() {
      if (!statChartState || !tip || tip.style.display !== "block") return;
      var host = tip.querySelector(".zu-chart-section");
      if (!host || (statChartInteracting(host) && !statChartNeedsReset())) return;
      statChartQueuePending();
    }
    /* v716 骨架排行条数：同范围快照可靠模型数有限适配（钳 2..3，无快照=3），
     * 不因模型数量多生成大量骨架节点。 */
    function statChartSkeletonRanks(kind) {
      var anchor = statDetailData[kind] || {};
      var n = Array.isArray(anchor.models) ? anchor.models.length : 0;
      return Math.max(2, Math.min(3, n || 3));
    }
    /* v716 State C 无感刷新轻提示：已有数据重查时只更新辅助行右侧状态节点
     * （.zu-chart-live，role=status），不重建图表 DOM、不打断焦点/选区/悬停。
     * host 非成功态（骨架/终态）时不动——骨架自带加载文案，终态由 render 全量接管。
     * 请求在途时顺带禁用刷新按钮（与 render 构造口径一致），释放时恢复。 */
    function statChartLiveBadge(record) {
      if (!record || typeof tip === "undefined" || !tip || tip.style.display !== "block") return;
      var host = tip.querySelector(".zu-chart-section");
      if (!host || !host.__zuChartRendered || host.__zuChartSkeleton) return;
      var row = host.querySelector(".zu-chart-freshness");
      if (!row) return;
      var live = row.querySelector(".zu-chart-live");
      var btn = row.querySelector(".zu-chart-refresh");
      /* 与 zuChartVisualState 的在途口径一致（含 dirty=限频等待重查，审查 R-INFO-1）；
       * 移除分支当前生产调用点不可达（两处调用时必在途），保留作防御与测试对称锚。 */
      var text = record.requestId || record.waiting || record.dirty ? L("正在更新数据", "Updating data") : "";
      if (!text) {
        if (live && live.parentNode) live.parentNode.removeChild(live);
        if (btn) btn.disabled = false;
        return;
      }
      if (!live) {
        live = document.createElement("span");
        live.className = "zu-chart-live";
        live.setAttribute("role", "status");
        row.insertBefore(live, btn || null);
      }
      live.innerHTML = (typeof zuIcon === "function" ? zuIcon("loaderCircle", 12) : "") + ttEsc(text);
      if (btn) btn.disabled = true;
    }
    /* v716 mount 早退（远端/无能力/范围不可用）：统一终态标记（非查询失败，无重试）；
     * 同步清 shell v663 预留的 Loading min-height，终态框不留大片空白（审查 R-MINOR-1）。 */
    function statChartMountUnavailable(host, text) {
      host.innerHTML = zuChartErrorMarkup(L, text, false);
      host.removeAttribute("aria-busy");
      host.__zuChartSkeleton = false;
      if (host.style && host.style.minHeight) host.style.minHeight = "";
    }
    function statChartMount() {
      /* v922.1：drawTip 每次重建后 display:block 即无条件调本函数（08 无需改动）——在此对账
       * 拆分浮层：预置定位 / 切范围或数据不再可拆则清状态回焦；非统计卡无浮层时立即返回 */
      if (typeof statPopReconcile === "function") statPopReconcile();
      if (typeof tip === "undefined" || !tip || tip.style.display !== "block") return;
      var host = tip.querySelector(".zu-chart-section");
      if (!host) { statChartClose(); return; }
      if (statDetailRemoteNow()) {
        statChartClose();
        statChartMountUnavailable(host, L("远程会话暂不支持图表", "Charts are unavailable for remote sessions"));
        return;
      }
      if (!statChartAvailable()) { statChartClose(); statChartMountUnavailable(host, L("图表暂不可用", "Chart unavailable")); return; }
      var kind = host.getAttribute("data-zu-chart-kind"), scope = statChartScope(kind);
      if (!scope || typeof pluginRequest !== "function") { statChartClose(); statChartMountUnavailable(host, L("图表范围不可用", "Chart scope unavailable")); return; }
      var key = JSON.stringify(scope);
      var scopeDay = statChartScopeDay(scope.kind);
      if (statChartState && statChartState.key === key && statChartState.scopeDay === scopeDay) {
        if (statChartState.requestStamp !== statChartFingerprint(scope.kind) || statChartState.dirty || statChartState.suppressedRefresh) statChartSchedule(statChartState, false);
        if (!host.__zuChartRendered && statChartState.pendingData && !statChartState.dirty) {
          statChartState.data = statChartState.pendingData; statChartState.pendingData = null; statChartState.stale = false;
        }
        if (!host.__zuChartRendered || host.__zuChartCost !== !!state.cost) statChartRender(true);
        return;
      }
      statChartClose();
      var savedOpt = (typeof statAnaPrefs !== "undefined" && typeof statAnaKind === "function") ? (statAnaPrefs[statAnaKind(kind)] || {}) : {};
      var initMetric = (savedOpt.metric && typeof STAT_ANA_METRICS !== "undefined" && STAT_ANA_METRICS.indexOf(savedOpt.metric) >= 0) ? savedOpt.metric : "tokens";
      if (initMetric === "cost" && !state.cost) initMetric = "tokens";
      var initSplit = (savedOpt.split && typeof STAT_ANA_SPLITS !== "undefined" && STAT_ANA_SPLITS.indexOf(savedOpt.split) >= 0) ? savedOpt.split : "model";
      var initMode = (savedOpt.mode && typeof STAT_ANA_MODES !== "undefined" && STAT_ANA_MODES.indexOf(savedOpt.mode) >= 0) ? savedOpt.mode : "bars";
      var record = { key: key, kind: kind, scope: scope, scopeDay: scopeDay, data: null, grouped: null,
        error: "", requestId: "", refreshTimer: 0, focusTimer: 0, sequence: 0, requestStamp: null, waiting: false,
        lastStarted: 0, stale: false, dirty: false, pendingData: null, needsRender: false, rebuilding: false,
        pointerRankId: "", focusKey: "", highlightOwner: "",
        options: { metric: initMetric, split: initSplit, mode: initMode } };
      /* v674.1：排行选中不再随记录携带快照——statChartRender 每帧读活 statRankPick */
      statChartState = record;
      /* v716：裸文本 Loading 换统一结构化骨架（与 shell/render 同一标记），
       * aria-busy 标记加载中；render 复用骨架不重建（动画不重启）。 */
      host.innerHTML = zuChartLoadingMarkup(L, statChartSkeletonRanks(kind));
      host.setAttribute("aria-busy", "true");
      host.__zuChartSkeleton = true;
      host.__zuChartRendered = false;
      statChartStart(record);
    }
    function statChartTipHoverHold() {
      /* v737：指针正悬停在浮层上（真实 DOM :hover；测试桩无 matches 时不成立=旧行为） */
      return !!(tip && tip.style.display === "block" && typeof tip.matches === "function" && tip.matches(":hover"));
    }
    function statChartSchedule(record, force, manual) {
      if (statChartState !== record) return;
      /* v737（用户实拍：停留浮层时趋势分析一直自动刷新太耗性能）：指针悬停在浮层
       * 上期间，指纹变化不再自动重查——首开（statChartMount→statChartStart）、手动
       * 「刷新」（manual=true）与重开浮层照常取新数；悬停时图表保持取数时刻的数据。 */
      if (!manual && statChartTipHoverHold()) {
        /* v321/F03：悬停中指纹变化→记账不重查（不设 dirty/stale 免「正在更新」假态），
         * 离悬后 mount/schedule 凭 suppressedRefresh 恢复补查 */
        if (record.requestStamp !== statChartFingerprint(record.scope.kind)) record.suppressedRefresh = true;
        return;
      }
      var changed = record.requestStamp !== statChartFingerprint(record.scope.kind);
      if (!changed && !force && !record.dirty && !record.suppressedRefresh) return;
      record.suppressedRefresh = false;
      var wasDirty = record.dirty;
      if (changed) {
        record.stale = !!record.data;
        record.error = "";
        record.pendingData = null;
        record.dirty = true;
      }
      if (record.requestId || record.waiting) { if (!wasDirty) statChartRender(); return; }
      if (force) record.dirty = true;
      if (record.refreshTimer && !manual) return;
      if (manual && record.refreshTimer) { clearTimeout(record.refreshTimer); record.refreshTimer = 0; }   // v738：手动刷新不被旧计时器吞掉
      record.manualRefresh = !!manual;
      var delay = Math.max(0, 5000 - (Date.now() - record.lastStarted));
      if (delay && typeof setTimeout === "function") {
        record.refreshTimer = setTimeout(function () {
          record.refreshTimer = 0;
          var manualFire = record.manualRefresh;
          record.manualRefresh = false;
          if (statChartState !== record || !tip || tip.style.display !== "block" ||
              (typeof tip.isConnected === "boolean" && !tip.isConnected)) return;
          if (!manualFire && statChartTipHoverHold()) {
            // v737/v738：悬停期自动补查不发射；清脏态以免「正在更新」假状态；
            // suppressedRefresh 记账——同指纹的强制补查离悬后也能恢复（复审 R2-UI-MAJOR）
            record.dirty = false; record.stale = false; record.suppressedRefresh = true; statChartRender(); return;
          }
          if (statDetailRemoteNow() || !statChartScopeMatches(record)) { statChartMount(); return; }
          statChartStart(record);
        }, delay);
        if (record.refreshTimer && typeof record.refreshTimer.unref === "function") record.refreshTimer.unref();
      } else statChartStart(record);
      statChartRender();
    }
    function statChartRelease(flight) {
      if (statChartFlight !== flight) return false;
      if (flight.timer && typeof clearTimeout === "function") clearTimeout(flight.timer);
      flight.record.requestId = "";
      statChartFlight = null;
      return true;
    }
    function statChartWake() {
      var record = statChartState;
      if (!record || !record.waiting || statChartFlight) return;
      if (!tip || tip.style.display !== "block" || (typeof tip.isConnected === "boolean" && !tip.isConnected)) { statChartClose(); return; }
      if (statDetailRemoteNow() || !statChartScopeMatches(record)) { statChartMount(); return; }
      record.waiting = false;
      statChartStart(record);
    }
    function statChartStart(record) {
      if (statChartState !== record || record.requestId) return;
      if (statChartFlight) { record.waiting = true; statChartLiveBadge(record); return; }
      var gen = statChartGeneration, seq = ++record.sequence, scope = record.scope;
      record.requestStamp = statChartFingerprint(scope.kind);
      record.dirty = false;
      record.lastStarted = Date.now();
      record.error = "";
      var expected = "local:" + scope.kind + ":" + (scope.sessionId || scope.directory || "");
      var flight = { record: record, requestId: "", timer: 0 };
      statChartFlight = flight;
      try {
        var chartReq = { view: "chart", scope: scope, filters: {}, limit: 50, cursor: null };
        if (scope.kind === "session" || scope.kind === "turn") chartReq.ua = true;   // v738：统一范围标记此前漏带，趋势与「代理归属」在生产不可达（UI 审查 BLOCKER）
        flight.requestId = pluginRequest("usage-detail-chart", chartReq, function (result) {
          if (!statChartRelease(flight)) return;
          if (gen !== statChartGeneration || statChartState !== record || seq !== record.sequence) { statChartWake(); return; }
          if ((typeof stale === "function" && stale()) || !tip || tip.style.display !== "block" ||
              (typeof tip.isConnected === "boolean" && !tip.isConnected)) { statChartClose(); statChartWake(); return; }
          if (statDetailRemoteNow() || !statChartScopeMatches(record)) { statChartMount(); statChartWake(); return; }
          if (record.dirty || record.requestStamp !== statChartFingerprint(scope.kind)) { statChartSchedule(record, true); return; }
          var endMs = result && result.meta && result.meta.windowEndMs;
          if (result && result.view === "chart" && result.scopeKey === expected && result.meta && (result.meta.chartTimeUnavailable === true ||
              (typeof endMs === "number" && !zuChartValidMs(endMs)))) {
            record.data = null; record.pendingData = null;
            record.error = L("图表时间超出支持范围", "Chart time is outside the supported range");
            statChartRender(true); statChartWake(); return;
          }
          if (!result || result.ok !== true || result.view !== "chart" || result.scopeKey !== expected || !Array.isArray(result.items) || !result.meta) {
            /* v642.2（review F-R2-09）：busy=被详情查询挤杀，与真不可用区分并给重试指引 */
            record.error = result && result.reason === "sample_capped" ? L("数据超过上限，无法完整展示图表", "Too much data to display the complete chart") :
              (result && result.reason === "busy" ? L("已让位给详情查询，可点击刷新重试", "Yielded to detail queries; refresh to retry") :
                L("图表暂不可用", "Chart unavailable"));
          } else {
            var host = tip.querySelector(".zu-chart-section");
            if (statChartInteracting(host)) record.pendingData = result;
            else { record.data = result; record.pendingData = null; record.stale = false; }
          }
          statChartRender();
          statChartWake();
        });
        record.requestId = flight.requestId;
        if (!flight.requestId) { statChartRelease(flight); record.error = L("图表暂不可用", "Chart unavailable"); statChartRender(); statChartWake(); }
        else {
          statChartLiveBadge(record);   /* v716 State C：辅助行轻提示（骨架态自身 no-op） */
          if (typeof setTimeout === "function") {
            flight.timer = setTimeout(function () {
              if (statChartFlight !== flight) return;
              if (typeof forgetPluginRequest === "function") forgetPluginRequest(flight.requestId);
              statChartRelease(flight);
              if (gen !== statChartGeneration || statChartState !== record || seq !== record.sequence) { statChartWake(); return; }
              record.sequence++;
              record.error = L("图表查询超时", "Chart request timed out");
              if (record.dirty || record.requestStamp !== statChartFingerprint(scope.kind)) statChartSchedule(record, true);
              else statChartRender();
              statChartWake();
            }, 25000);
            if (flight.timer && typeof flight.timer.unref === "function") flight.timer.unref();
          }
        }
      } catch (e) { statChartRelease(flight); record.error = L("图表暂不可用", "Chart unavailable"); statChartRender(); statChartWake(); }
    }
    /* v641 选中态下钻：桶区间 + 组身份（真实 parts，白名单字段）组合筛选；不可表达拒绝
     * （v715：底部「查看该时段请求」按钮与下拉退役，桶下钻统一走点击选中→chips「查看请求」，
     * zuChartBucketDrillable/窗口钳制校验原样保留在本函数。） */
    function statChartDrillPicked(trigger) {
      var st = statChartState;
      if (!st || !st.data || !st.picked) return;
      var picked = st.picked, frame = st.data, opts = st.options, meta = frame.meta;
      var filter = {};
      var grouped = st.grouped || zuChartGroup(frame.items, opts.split, opts.metric);
      if (picked.bucketStartMs != null) {
        /* 选中桶的区间在命中时固化（spec §5：点击选中时段），下钻按真实半开区间+窗口钳制 */
        var bin = { startMs: picked.bucketStartMs, endMs: picked.bucketEndMs };
        if (!zuChartBucketDrillable(bin) || !meta || !zuChartValidMs(meta.windowEndMs)) return;
        filter.fromMs = Math.max(bin.startMs, meta.windowStartMs || 1);
        filter.toMs = Math.min(bin.endMs, meta.windowEndMs);
        if (!zuChartValidMs(filter.fromMs) || !zuChartValidMs(filter.toMs) || filter.toMs <= filter.fromMs) return;
      } else {
        if (opts.rankDrillable === false) return;
        var firstMs = frame.coverage && frame.coverage.firstMs;
        if (typeof firstMs !== "number" || !isFinite(firstMs) || firstMs < 1) return;
        filter.fromMs = Math.floor(firstMs);
        filter.toMs = meta && meta.windowEndMs;
        if (!zuChartValidMs(filter.fromMs) || !zuChartValidMs(filter.toMs) || filter.fromMs >= filter.toMs) return;
      }
      if (picked.groupKey != null) {
        var parts = null;
        if (grouped) {
          var g2 = grouped.groups.filter(function (g3) { return g3.key === picked.groupKey; })[0];
          parts = g2 && g2.parts;
        }
        if (!parts || !zuChartPartsFilterable(parts)) return;
        if (opts.split === "agentUa") return;   /* 3.2：归属不是请求筛选键，不下钻（桶下钻不受影响） */
        if (opts.split === "model" || opts.split === "modelAt") filter.model = parts[0];
        if (opts.split === "provider") filter.provider = parts[0];
        if (opts.split === "modelAt") filter.provider = parts[1];
        if (opts.split === "agent") filter.agent = parts[0];
        if (opts.split === "source") filter.source = parts[0];
      }
      if (st.scope.kind === "turn") filter.turnId = meta && meta.turnId;
      statDetailOpen(st.kind, trigger, "requests", filter, st.scope);
    }
    /* Escape 分层（02 §4）：子浮层 → 选中态 → 固定/主浮层。清选中返回 true 表示已消费。 */
    function statChartEscSelect() {
      var st = statChartState;
      if (!st || !st.picked || (st.picked.bucketStartMs == null && st.picked.groupKey == null)) return false;
      var hadGroup = st.picked.groupKey;
      st.picked = null;
      if (hadGroup && st.options.highlight === hadGroup) st.options.highlight = "";
      /* v670：Esc 清图表选中同步清排行行选中（不残留旧范围/旧选中） */
      if (hadGroup) {
        var srcE = statRankSrcOfKind(st.kind);
        delete statRankPick[srcE];
        statRankRowsPaint(srcE);   // v674.1：行态刷新统一走 RowsPaint
      }
      statChartRender();
      return true;
    }
    var lastChartButton = null, lastChartDownAt = 0;
    function statChartActivate(e) {
      if (!statChartState || !e.target || !e.target.closest) return;
      var refresh = e.target.closest("button[data-zu-chart-refresh]");
      if (refresh && !refresh.disabled) {
        if (e.type === "pointerdown" && e.button) return;
        e.preventDefault(); e.stopPropagation();
        if (e.type === "pointerdown") { lastChartButton = refresh; lastChartDownAt = Date.now(); }
        else if (lastChartButton === refresh && Date.now() - lastChartDownAt < 1000) { lastChartButton = null; return; }
        statChartState.error = "";
        statChartSchedule(statChartState, true, true);
        return;
      }
      if (!statChartState.data) return;
      var canvas = e.target.closest("canvas.zu-chart-svg");
      if (canvas && e.type === "pointerdown" && !e.button && canvas.getBoundingClientRect) {
        var rect = canvas.getBoundingClientRect();
        if (rect.width > 0) {
          /* v640：绘制走 CSS 逻辑像素（DPR backing store + setTransform），命中同坐标系 */
          var point = e.clientX - rect.left;
          var hit = zuChartHitTest(statChartState.data.items, statChartState.options, rect.width, point, null, canvas.__zuChartGeometry);
          if (hit) {
            /* v641（D04）：点击先选桶，重复点击取消；显式「查看请求」才下钻 */
            e.preventDefault(); e.stopPropagation();
            var pickedC = statChartState.picked = statChartState.picked || {};
            if (pickedC.bucketStartMs === hit.startMs && pickedC.bucketEndMs === hit.endMs) {
              delete pickedC.bucketStartMs; delete pickedC.bucketEndMs;
            } else {
              /* 选中=命中桶的真实半开区间（命中测试产自同批真实分桶），下钻按此区间校验 */
              pickedC.bucketStartMs = hit.startMs; pickedC.bucketEndMs = hit.endMs;
            }
            statChartRender();   // 非强制：焦点/选区在图表内时挂 needsRender，离开后应用
          }
        }
        return;
      }
      /* v641 选中 chips：清除/下钻（v711 修复 pointerdown 仅记槽未提交却被 click 吞掉的真缺陷） */
      var unpickBtn = e.target.closest("[data-zu-chart-unpick]");
      if (unpickBtn && statChartState && statChartState.data) {
        if (e.type === "pointerdown" && e.button) return;
        e.preventDefault(); e.stopPropagation();
        if (e.type === "pointerdown") { lastChartButton = unpickBtn; lastChartDownAt = Date.now(); }
        else if (lastChartButton === unpickBtn && Date.now() - lastChartDownAt < 1000) { lastChartButton = null; return; }
        else lastChartButton = null;
        var pk = statChartState.picked;
        if (pk) {
          var what = unpickBtn.getAttribute("data-zu-chart-unpick");
          if (what === "bucket") delete pk.bucketStartMs;
          else if (what === "group") delete pk.groupKey;
          else { delete pk.bucketStartMs; delete pk.groupKey; }
          if (statChartState.options.highlight && pk.groupKey === undefined && statChartState.options.highlight === statChartState.pickedGroupCleared) { }
        }
        statRankChartFollow();   // v674.1（M2）：图表清除同步清行选中
        statChartRender();
        return;
      }
      var drillBtn = e.target.closest("button[data-zu-chart-drill]");
      if (drillBtn && statChartState && statChartState.data) {
        if (e.type === "pointerdown" && e.button) return;
        e.preventDefault(); e.stopPropagation();
        if (e.type === "pointerdown") { lastChartButton = drillBtn; lastChartDownAt = Date.now(); }
        else if (lastChartButton === drillBtn && Date.now() - lastChartDownAt < 1000) { lastChartButton = null; return; }
        else lastChartButton = null;
        if (!drillBtn.disabled) statChartDrillPicked(drillBtn);
        return;
      }
      var button = e.target.closest("button[data-zu-chart-metric],button[data-zu-chart-split],button[data-zu-chart-mode],button[data-zu-chart-pick]");
      if (!button || button.disabled) return;
      if (e.type === "pointerdown" && e.button) return;
      e.preventDefault(); e.stopPropagation();
      var identity = button.getAttribute("data-zu-chart-metric") || button.getAttribute("data-zu-chart-split") ||
        button.getAttribute("data-zu-chart-mode") || button.getAttribute("data-zu-chart-pick");
      if (e.type === "pointerdown") { lastChartButton = button; lastChartDownAt = Date.now(); }
      else if (lastChartButton === button && Date.now() - lastChartDownAt < 1000) { lastChartButton = null; return; }
      var focused = typeof document !== "undefined" && document.activeElement === button;
      var opts = statChartState.options, value;
      if ((value = button.getAttribute("data-zu-chart-metric")) && ["tokens", "cost", "calls", "speed", "ttft", "traffic"].indexOf(value) >= 0) {
        opts.metric = value;
        if (typeof statAnaPrefSave === "function") statAnaPrefSave(statChartState.kind, { metric: value });
      }
      else if ((value = button.getAttribute("data-zu-chart-split")) && ["model", "modelAt", "provider", "agent", "source"].indexOf(value) >= 0) {
        opts.split = value; opts.highlight = ""; statChartState.pointerRankId = ""; statChartState.focusKey = ""; statChartState.highlightOwner = "";
        if (statChartState.picked) delete statChartState.picked.groupKey;   // 组身份属于旧拆分维度
        if (typeof statAnaPrefSave === "function") statAnaPrefSave(statChartState.kind, { split: value });
        statRankChartFollow();   // v674.1（M2）：拆分维度切换同步清行选中
      }
      else if ((value = button.getAttribute("data-zu-chart-mode")) && ["bars", "line"].indexOf(value) >= 0) {
        opts.mode = value;
        if (typeof statAnaPrefSave === "function") statAnaPrefSave(statChartState.kind, { mode: value });
      }
      else if ((value = button.getAttribute("data-zu-chart-pick"))) {
        /* v641（D04）：点击排行先选组（重复点击取消），chips「查看请求」才下钻 */
        var parts; try { parts = JSON.parse(value); } catch (err) { return; }
        if (!zuChartPartsFilterable(parts)) return;
        var pickedG2 = statChartState.picked = statChartState.picked || {};
        if (pickedG2.groupKey === value) { delete pickedG2.groupKey; if (opts.highlight === value) opts.highlight = ""; }
        else pickedG2.groupKey = value;
        /* v674.1：图表选中变化回写事实源并刷行（与 unpick/split 共用 statRankChartFollow） */
        statRankChartFollow();
        statChartRender();
        if (focused && tip.querySelectorAll) {
          var ranks2 = tip.querySelectorAll('button[data-zu-chart-pick]');
          for (var r2 = 0; r2 < ranks2.length; r2++) {
            if (ranks2[r2].getAttribute("data-zu-chart-pick") === value) { if (ranks2[r2].focus) ranks2[r2].focus(); break; }
          }
        }
        return;
      } else return;
      statChartRender(true);
      if (focused && tip.querySelectorAll) {
        var choices = tip.querySelectorAll("button[data-zu-chart-metric],button[data-zu-chart-split],button[data-zu-chart-mode]");
        for (var i = 0; i < choices.length; i++) {
          if ((choices[i].getAttribute("data-zu-chart-metric") || choices[i].getAttribute("data-zu-chart-split") || choices[i].getAttribute("data-zu-chart-mode")) === identity) {
            if (choices[i].focus) choices[i].focus();
            break;
          }
        }
      }
    }
    /* v715：statChartBucketInfo（「更多指标」/时段下拉共用的 change 委托）随两个下拉
     * 一起退役——时段数值现在只经 Hover 提示与点击选中查看。 */
    /* v717 悬停气泡指针处理：同桶内容缓存（grouped 引用 + 桶身份 + 显示状态）——
     * 同桶移动零 innerHTML、零聚合（grouped 是 render 缓存引用）、零气泡内容测量，仅
     * 坐标变化时写 left/top（指针跟随每帧至多一次布局读取+写，rAF 合帧量级可接受）；
     * 跨桶「写内容 → 一次读宽高 → 纯函数定位 → 一次写位置」，无读写交替。命中失效
     * （未命中/离开 canvas/进排行工具栏）立即隐藏。render 重建节点后缓存随 __zuHover
     * 挂载点自然失效（数据/指标/拆分/费用/范围变化全走 render）。 */
    function statChartBubbleHide(bubble) {
      if (bubble && !bubble.hidden) bubble.hidden = true;
    }
    function statChartPointer(e) {
      if (!statChartState || !statChartState.data || !e.target || !e.target.closest) return;
      if (!state.cost && statChartState.options.cost) { statChartRender(true); return; }
      var host = tip.querySelector(".zu-chart-section");
      var wrap = host && host.querySelector(".zu-chart-plot-wrap");
      var bubble = host && host.querySelector(".zu-chart-tooltip");
      if (!wrap || !bubble) return;
      var canvas = e.target.closest("canvas.zu-chart-svg");
      if (e.type === "pointerout" || !canvas) { statChartBubbleHide(bubble); return; }
      var rect = canvas.getBoundingClientRect && canvas.getBoundingClientRect();
      if (!rect || !(rect.width > 0)) { statChartBubbleHide(bubble); return; }
      var opts = statChartState.options;
      var bin = zuChartHitTest(statChartState.data.items, opts, rect.width, e.clientX - rect.left,
        statChartState.grouped, canvas.__zuChartGeometry);
      if (!bin) { statChartBubbleHide(bubble); return; }
      var grouped = statChartState.grouped, prev = bubble.__zuHover;
      var same = !!prev && prev.grouped === grouped && prev.startMs === bin.startMs &&
        prev.metric === opts.metric && prev.split === opts.split &&
        prev.highlight === (opts.highlight || "") && prev.cost === !!opts.cost;
      if (!same) {
        bubble.innerHTML = zuChartTooltip(grouped, bin, opts, L, opts.formatAxis);
        prev = bubble.__zuHover = { grouped: grouped, startMs: bin.startMs, metric: opts.metric, split: opts.split,
          highlight: opts.highlight || "", cost: !!opts.cost, w: 0, h: 0, placement: "" };
      }
      var wrapRect = wrap.getBoundingClientRect();
      if (!wrapRect || !(wrapRect.width > 0) || !(wrapRect.height > 0)) { statChartBubbleHide(bubble); return; }
      if (!prev.w) {
        /* 审查 M1：hidden（display:none）态 offsetWidth/Height 恒 0——先显再量，
         * 否则按 200×40 猜测尺寸定位，首悬停必错位且可能扩滚动区 */
        if (bubble.hidden) bubble.hidden = false;
        prev.w = bubble.offsetWidth || 200; prev.h = bubble.offsetHeight || 40;
      }
      var place = zuChartTooltipPlacement({ pointerX: e.clientX - wrapRect.left, pointerY: e.clientY - wrapRect.top,
        bubbleWidth: prev.w, bubbleHeight: prev.h, boundsWidth: wrapRect.width, boundsHeight: wrapRect.height,
        gap: 12, prefer: prev.placement });
      if (bubble.__zuLeft !== place.left || bubble.__zuTop !== place.top) {
        bubble.style.left = place.left + "px";
        bubble.style.top = place.top + "px";
        bubble.__zuLeft = place.left;
        bubble.__zuTop = place.top;
      }
      if (bubble.hidden) bubble.hidden = false;   /* 同桶重进（缓存有效）也恢复显示 */
      prev.placement = place.placement;
    }
    function statChartThemeChanged() {
      if (!statChartState || !statChartState.data || !tip || tip.style.display !== "block") return;
      if (!state.cost && statChartState.options.cost) { statChartRender(true); return; }
      var canvas = tip.querySelector("canvas.zu-chart-svg");
      if (canvas) zuChartPaint(canvas, statChartState.data.items, statChartState.options);
      /* 审查 m1：主题/宿主字号档变化不重建气泡，缓存 w/h 会陈旧——隐藏并失效缓存，
       * 下次进入同桶按新主题字号重测（内容色走 Token 自动跟随，无需重建 HTML） */
      var bubble = tip.querySelector(".zu-chart-tooltip");
      if (bubble) { statChartBubbleHide(bubble); bubble.__zuHover = null; }
    }
    function statChartHighlight(e) {
      if (!statChartState || !statChartState.data || !e.target || !e.target.closest) return;
      if (!state.cost && statChartState.options.cost) { statChartRender(true); return; }
      var rank = e.target.closest("[data-zu-chart-pick]");
      if (!rank) return;
      if (e.relatedTarget && rank.contains(e.relatedTarget)) return;
      var identity = rank.getAttribute("data-zu-chart-pick");
      if (e.type === "pointerover") { statChartState.pointerRankId = identity; statChartState.highlightOwner = "hover"; }
      else if (e.type === "focusin") { statChartState.focusKey = identity; statChartState.highlightOwner = "focus"; }
      else if (e.type === "pointerout" && statChartState.pointerRankId === identity) {
        statChartState.pointerRankId = "";
        if (statChartState.highlightOwner === "hover") statChartState.highlightOwner = statChartState.focusKey ? "focus" : "";
      } else if (e.type === "focusout" && statChartState.focusKey === identity) {
        statChartState.focusKey = "";
        if (statChartState.highlightOwner === "focus") statChartState.highlightOwner = statChartState.pointerRankId ? "hover" : "";
      }
      var pickedG = statChartState.picked && statChartState.focusKey === "" ? statChartState.picked.groupKey : null;
      var key = statChartState.highlightOwner === "hover" ? statChartState.pointerRankId :
        (statChartState.focusKey || pickedG || "");
      if (statChartState.options.highlight === key) return;
      statChartState.options.highlight = key;
      statChartThemeChanged();
      var bubble = tip.querySelector(".zu-chart-tooltip");
      if (bubble) bubble.hidden = true;
    }
    /* ---------- v638 Inspector 交互----------
     * 分析视图切换=存偏好（只存卡类×视图，无身份）→ 整条重渲染 + 按 data-zu-key 重找格
     * + force 重绘（项目卡走 projTipRebuildNow 既有轻路径）；chart 分片只在 rank/trend
     * 视图进 DOM，首次打开概览零图表查询（T22）。委托挂 tip 根；焦点在切换后归还同视图按钮。
     * v709（2026-12-07「统计卡 Inspector 七批」线归位，编 v709）：动作在 pointerdown 执行、
     * click 只吞「同身份 <1s」重放（v659 真机点击死修复，原线描述见下）＋切换前量取分析体
     * 高度供 loading 占位沿用（v663）。「更多统计」按钮已随扩展区重构移除，more 分支不复存在。
     * v659 原文：v642.4 只搬来 statChartActivate 的「同位 <1s 重放吞噬」却没搬模板本体——
     * 动作在 pointerdown 执行。真实鼠标序列 pointerdown（记槽即返回）→ click（同位 <1s 被
     * 当重放吞掉）永远到不了动作，tab 真机全死；合成 el.click() 无 pointerdown 前置反而能通，
     * 历来 CDP 合成验收因此测不出。槽位比 identity 字符串而非节点引用（视图切换整条重建
     * tip、按钮节点换新）；键盘/测试合成的 __zuSyntheticClick 豁免吞噬。回归锁
     * tests/overlay-inspector-activate.test.cjs。
     * v663 原文：切换视图前记录当前分析体高度——loading 占位以此作 min-height，
     * 来回切 tab 时卡高不塌陷（数据到位后内容自然接管）。清零语义=无前视图不设 min。 */
    var lastInspectorId = "", lastInspectorDownAt = 0;
    var statAnaPrevBodyH = 0;
    function statInspectorActivate(e) {
      /* v711：范围说明弹层（.zu-scope-btn）并入本委托，零新增监听；命中即消费 */
      if (statScopeActivate(e)) return true;
      /* 3.2：拆分弹层内「查看子代理面板」——v659 同款模板：动作在 pointerdown 执行，
       * click 只吞「同身份 <1s」重放（审查 R2-MAJOR-1：真实鼠标 click 前必有自家
       * pointerdown，只记账不执行=死按钮）。键盘 Enter/Space 走原生 click（无
       * pointerdown 前置）直通执行分支。 */
      /* v922：拆分浮层关闭按钮——pointerdown 提交关层并回焦触发按钮，click 只吞同
       * 身份 <1s 重放（uaSubBtn 同款模板）；键盘 Enter/Space 只派发 click（无 pointerdown
       * 前置），落到执行分支同样关层（对已关浮层幂等）。Esc/外点链照旧由 statScopeEsc 兜底。 */
      var uaCloseBtn = e.target && e.target.closest && e.target.closest("[data-zu-ua-close]");
      if (uaCloseBtn) {
        if (e.type === "pointerdown" && e.button) return true;
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
        var uaCloseRun = function () {
          var closePop = uaCloseBtn.closest ? uaCloseBtn.closest("[data-zu-ua-pop]") : null;
          var closeKind = closePop ? (closePop.getAttribute("data-zu-ua-pop") || "") : "";
          var closeBack = null;
          /* closeKind 取自本渲染器写入的 data-zu-ua-pop（ua:＋固定枚举）；第三方若往 tip 子树
           * 写了带引号的同名属性，querySelector 会抛 SyntaxError——兜住，不中断本次委托 */
          if (closeKind && tip.querySelector) {
            try { closeBack = tip.querySelector('[data-zu-ua-toggle="' + closeKind + '"]'); } catch (_) { closeBack = null; }
          }
          if (closePop) closePop.hidden = true;
          if (closeBack) {
            if (closeBack.setAttribute) closeBack.setAttribute("aria-expanded", "false");
            if (closeBack.focus) closeBack.focus();
          }
          statScopeOpenKind = "";
          if (typeof statPopOpenIdentity !== "undefined") statPopOpenIdentity = "";
        };
        if (e.type === "pointerdown") {
          uaCloseRun();
          lastInspectorId = "ua-close";
          lastInspectorDownAt = Date.now();
          return true;
        }
        if (!e.__zuSyntheticClick && lastInspectorId === "ua-close" && Date.now() - lastInspectorDownAt < 1000) {
          lastInspectorId = "";
          return true;
        }
        lastInspectorId = "";
        uaCloseRun();
        return true;
      }
      var uaSubBtn = e.target && e.target.closest && e.target.closest("[data-zu-ua-subopen]");
      if (uaSubBtn) {
        if (e.type === "pointerdown" && e.button) return true;
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
        if (e.type === "pointerdown") {
          statUaSubOpenActivate();
          lastInspectorId = "ua-subopen";
          lastInspectorDownAt = Date.now();
          return true;
        }
        if (!e.__zuSyntheticClick && lastInspectorId === "ua-subopen" && Date.now() - lastInspectorDownAt < 1000) {
          lastInspectorId = "";
          return true;
        }
        lastInspectorId = "";
        return statUaSubOpenActivate();
      }
      var el = e.target && e.target.closest && e.target.closest("[data-zu-ana-view]");
      if (!el) return false;
      if (e.type === "pointerdown" && e.button) return true;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      var identity = "view:" + el.getAttribute("data-zu-ana-view");
      /* v659（真机点击死修复，2026-12-07 用户实报；v709 归位，模板描述见函数头注）：
       * 动作在 pointerdown 执行，click 只吞「同身份 <1s」重放；槽位比 identity 字符串；
       * 键盘/测试合成的 __zuSyntheticClick 豁免吞噬。 */
      if (e.type === "pointerdown") { lastInspectorId = identity; lastInspectorDownAt = Date.now(); }
      else if (!e.__zuSyntheticClick && lastInspectorId === identity && Date.now() - lastInspectorDownAt < 1000) {
        lastInspectorId = "";
        return true;
      } else lastInspectorId = "";
      var focused = typeof document !== "undefined" && document.activeElement === el;
      var view = el.getAttribute("data-zu-ana-view");
      var cardKind = (function () {
        var ana = el.closest("[data-zu-ana-kind]");
        if (!ana) return "";
        var k = ana.getAttribute("data-zu-ana-kind") || "";
        if (k === "all_projects") return "all_projects";
        if (ana.closest(".zu-stat-tip--turn")) return "turn";
        if (ana.closest(".zu-stat-tip--session")) return "session";
        if (ana.closest(".zu-stat-tip--today")) return "today";
        return "project";
      })();
      if (!cardKind) return true;
      /* v711：分析区收敛为 models/trend（全部项目 projects/models/trend），旧 detail/rank/modelrank 视图名不再渲染 */
      var valid = cardKind === "all_projects" ? ["projects", "models", "trend"] : ["models", "trend"];
      if (valid.indexOf(view) < 0) return true;
      if (view === "trend" && !(typeof statChartAvailable === "function" && statChartAvailable())) return true;
      statAnaPrefSave(cardKind === "all_projects" ? "project" : cardKind, { view: view });
      var prevBody = tip && tip.querySelector ? tip.querySelector(".zu-ana-detail,.zu-chart-section") : null;
      statAnaPrevBodyH = prevBody && prevBody.getBoundingClientRect ? prevBody.getBoundingClientRect().height : 0;
      if (cardKind === "project" || cardKind === "all_projects") {
        /* 项目卡/全部项目切视图统一走项目卡轻重编（底边固定通道） */
        projTipRebuildNow();
      } else {
        var prevKey = tipFor && tipFor.getAttribute ? tipFor.getAttribute("data-zu-key") : "";
        render(state.data || { session: {}, last_turn: {}, today: {}, context_window: 0 });
        var els2 = main.querySelectorAll(".it");
        var nu2 = null;
        for (var i2 = 0; i2 < els2.length; i2++) {
          if (els2[i2].getAttribute && els2[i2].getAttribute("data-zu-key") === prevKey) { nu2 = els2[i2]; break; }
        }
        if (nu2 && nu2.__tip) {
          tipFor = nu2;
          nu2.__idx = Array.prototype.indexOf.call(els2, nu2); nu2.__n = els2.length;
          if (nu2.setAttribute) nu2.setAttribute("aria-describedby", tip.id);
          drawTip(nu2, true, true);
        } else hideTip(true, "ana-view-render");
      }
      if (focused && tip.querySelectorAll) {
        var tabs2 = tip.querySelectorAll('button[data-zu-ana-view="' + view + '"]');
        for (var j2 = 0; j2 < tabs2.length; j2++) { if (tabs2[j2].focus) { tabs2[j2].focus(); break; } }
      }
      return true;
    }
    function statInspectorKeydown(e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (statScopeKeydown(e)) return;
      var el = e.target && e.target.closest && e.target.closest("[data-zu-ana-view]");
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      statInspectorActivate({ type: "click", button: 0, __zuSyntheticClick: true, target: el, stopPropagation: function () { }, preventDefault: function () { } });
    }
    /* v711 范围说明可访问弹层（独立于放大镜详情入口，原地切换不重建整卡、零查询；
     * Escape 经 statScopeEsc 先收子弹层不关闭整张统计卡）。 */
    var statScopeOpenKind = "", lastScopeToggleId = "";
    /* v922.1：已预置定位的拆分浮层节点（drawTip 尾预置；toggle 打开命中则不再量测，
     * 避免在输入处理器内强制布局——toggle 相位 0.2→2.5ms 回归的根因） */
    var statPopPlaced = null;
    /* v922：弹层身份串（statUaIdentityOf）——statScopeCommit 打开时从触发按钮
     * data-zu-ident 记录；各弹层构建 open 门=kind 相同且身份相同（或未知身份），
     * 标题相同不构成复用。消费端全部 typeof 守卫（VM 切片缺成员兼容）。 */
    var statPopOpenIdentity = "";
    /* 3.2（Issue #862）：主子拆分弹层（data-zu-ua-toggle，值带 ua: 命名空间）并入
     * 同一套提交/Esc/焦点机制——零新增监听、Esc 先收子弹层不关整卡、键盘可达。
     * 兼容纪律：极小 DOM 桩与旧 Chromium 都按逐属性双查询（不用逗号选择器列表）。 */
    function statScopeQSA(name) {
      var a = tip.querySelectorAll("[data-zu-scope-" + name + "]");
      var b = tip.querySelectorAll("[data-zu-ua-" + name + "]");
      var out = [];
      for (var i = 0; i < a.length; i++) out.push(a[i]);
      for (var j = 0; j < b.length; j++) out.push(b[j]);
      return out;
    }
    function statScopeCommit(btn, restoreFocus) {
      if (!btn || typeof tip === "undefined" || !tip) return false;
      var kind = btn.getAttribute("data-zu-scope-toggle") || btn.getAttribute("data-zu-ua-toggle") || "";
      if (!kind) return false;
      var pop = tip.querySelector ? (tip.querySelector('[data-zu-scope-pop="' + kind + '"]') || tip.querySelector('[data-zu-ua-pop="' + kind + '"]')) : null;
      if (!pop) return false;
      var willOpen = !!pop.hidden;
      var allPops = statScopeQSA("pop");
      var i;
      for (i = 0; i < allPops.length; i++) allPops[i].hidden = true;
      var allBtns = statScopeQSA("toggle");
      for (var j = 0; j < allBtns.length; j++) {
        if (allBtns[j].setAttribute) allBtns[j].setAttribute("aria-expanded", "false");
      }
      if (willOpen) {
        pop.hidden = false;
        if (btn.setAttribute) btn.setAttribute("aria-expanded", "true");
        statScopeOpenKind = kind;
        if (typeof statPopOpenIdentity !== "undefined") statPopOpenIdentity = btn.getAttribute("data-zu-ident") || "";
        /* v922.1：定位已在 drawTip 尾预置（statPopPlaced 命中即零量测，输入处理器内不做
         * 强制布局）；仅未预置（极小 DOM 桩/首帧前打开）才同步补量 */
        if (kind.indexOf("ua:") === 0 && !(typeof statPopPlaced !== "undefined" && statPopPlaced === pop)) statUaPopPlace();
      } else {
        statScopeOpenKind = "";
        if (typeof statPopOpenIdentity !== "undefined") statPopOpenIdentity = "";
      }
      if (restoreFocus && btn.focus) btn.focus();
      return true;
    }
    function statScopeToggleOf(e) {
      var t = e.target;
      if (!t || !t.closest) return null;
      return t.closest("[data-zu-scope-toggle]") || t.closest("[data-zu-ua-toggle]") || null;
    }
    function statScopeActivate(e) {
      var btn = statScopeToggleOf(e);
      if (!btn) return false;
      if (e.type === "pointerdown" && e.button) return true;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      var id = btn.getAttribute("data-zu-scope-toggle") || btn.getAttribute("data-zu-ua-toggle") || "";
      if (e.type === "pointerdown") {
        statScopeCommit(btn, false);
        lastScopeToggleId = id;
        return true;
      }
      if (lastScopeToggleId === id) {
        lastScopeToggleId = "";
        return true;
      }
      lastScopeToggleId = "";
      statScopeCommit(btn, false);
      return true;
    }
    function statScopeKeydown(e) {
      if (e.key !== "Enter" && e.key !== " ") return false;
      var btn = statScopeToggleOf(e);
      if (!btn) return false;
      e.preventDefault();
      e.stopPropagation();
      lastScopeToggleId = "";
      statScopeCommit(btn, true);
      return true;
    }
    function statScopeEsc(noFocus) {
      if (typeof tip === "undefined" || !tip || !tip.querySelectorAll) { statScopeOpenKind = ""; return false; }
      var pops = statScopeQSA("pop");
      var closed = "";
      var i;
      for (i = 0; i < pops.length; i++) {
        if (!pops[i].hidden) {
          closed = pops[i].getAttribute("data-zu-scope-pop") || pops[i].getAttribute("data-zu-ua-pop") || "1";
          pops[i].hidden = true;
        }
      }
      var btns = statScopeQSA("toggle");
      var backBtn = null;
      for (var j = 0; j < btns.length; j++) {
        if (btns[j].setAttribute) btns[j].setAttribute("aria-expanded", "false");
        if (!backBtn && (!closed || (btns[j].getAttribute("data-zu-scope-toggle") || btns[j].getAttribute("data-zu-ua-toggle")) === closed)) backBtn = btns[j];
      }
      statScopeOpenKind = "";
      if (!closed) return false;
      if (!noFocus && backBtn && backBtn.focus) backBtn.focus();
      return true;
    }
    /* ---------- v670 模型排行交互（排序指标/方向、行选中、展开收起）----------
     * 委托挂 tip 根，与其它 Inspector 委托同生同灭。行选中与图表分析同源：
     * 写 statRankPick[src]，statChartRender 数据落地播种进 picked.groupKey/highlight，
     * 图表排行按钮的选中变化经 statChartActivate 回写本表（联动一致）。 */
    var lastRankMoreBtn = null, lastRankMoreId = "";   // v674.1：按下已提交标记不限时（对齐 statSortActivate A10-F2）
    function statRankSrcOfKind(kind) {
      if (kind === "project") return projTipModelsSrc;
      return kind === "session" ? "sess" : kind;
    }
    /* 按显示名解析图表组（keyName 同源）；解析不到返回 null（不伪造选中） */
    function statRankResolveGroup(src) {
      var name = statRankPick[src];
      if (!name || !statChartState || !statChartState.grouped) return null;
      if (statRankSrcOfKind(statChartState.kind) !== src) return null;
      return statChartState.grouped.groups.filter(function (g) {
        return g.parts.map(function (pp) { return pp || L("未知", "Unknown"); }).join(" · ") === name;
      })[0] || null;
    }
    function statRankRowsPaint(src) {
      var rows = (tip.querySelectorAll ? tip.querySelectorAll('[data-zu-rank-src="' + src + '"]') : []);
      for (var i = 0; i < rows.length; i++) {
        var nm = rows[i].getAttribute("data-zu-rank-pick") || "";
        var on = !!statRankPick[src] && nm === statRankPick[src];
        if (rows[i].classList) rows[i].classList[on ? "add" : "remove"]("on");
        if (rows[i].setAttribute) rows[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
    }
    /* 行→图：把活选中解析成组键写进 picked（键空间=parts JSON，M1 修复）；解析不到不动 picked */
    function statRankChartSync(src) {
      if (!statChartState || !statChartState.data) return;
      if (statRankSrcOfKind(statChartState.kind) !== src) return;
      var g = statRankResolveGroup(src);
      if (g) {
        statChartState.picked = statChartState.picked || {};
        statChartState.picked.groupKey = g.key;
        statChartState.options.highlight = g.key;
      } else if (!statRankPick[src] && statChartState.picked) {
        delete statChartState.picked.groupKey;
        if (statChartState.options.highlight) statChartState.options.highlight = "";
      }
      statChartRender();
    }
    /* 图→行：picked 组键解析回显示名写 statRankPick 并重刷行态（unpick/split 切换共用，M2 修复） */
    function statRankChartFollow() {
      var src = statChartState ? statRankSrcOfKind(statChartState.kind) : "";
      if (!src) return;
      var name = "";
      if (statChartState.picked && statChartState.picked.groupKey != null && statChartState.grouped) {
        var g = statChartState.grouped.groups.filter(function (g5) { return g5.key === statChartState.picked.groupKey; })[0];
        if (g) name = g.parts.map(function (pp) { return pp || L("未知", "Unknown"); }).join(" · ");
      }
      if (name) { if (statRankPick[src] !== name) { statRankPick[src] = name; statRankRowsPaint(src); } }
      else if (statRankPick[src]) { delete statRankPick[src]; statRankRowsPaint(src); }
    }
    function statRankDoDir(btn) {
      var src = btn.getAttribute("data-zu-mr-dir") || "";
      statSortSt[src] = { k: statRankMetricOf(src), dir: statRankDirOf(src) === "asc" ? "desc" : "asc" };
      statRankApply(src);
      btn.textContent = statRankDirOf(src) === "asc" ? "↑" : "↓";
      btn.setAttribute("aria-label", statRankDirOf(src) === "asc" ? L("切为降序", "Sort descending") : L("切为升序", "Sort ascending"));
    }
    function statRankDoPick(row) {
      var src = row.getAttribute("data-zu-rank-src") || "";
      var name = row.getAttribute("data-zu-rank-pick") || "";
      var next = (statRankPick[src] === name) ? null : name;   // 再次点击同一模型=取消选中
      if (next) statRankPick[src] = next; else delete statRankPick[src];
      var rows = (tip.querySelectorAll ? tip.querySelectorAll('[data-zu-rank-src="' + src + '"]') : []);
      for (var i = 0; i < rows.length; i++) {
        var nm = rows[i].getAttribute("data-zu-rank-pick") || "";
        var on = !!next && nm === next;
        if (rows[i].classList) rows[i].classList[on ? "add" : "remove"]("on");
        if (rows[i].setAttribute) rows[i].setAttribute("aria-pressed", on ? "true" : "false");
      }
      statRankChartSync(src);
    }
    function statRankDoMore(btn) {
      var src = btn.getAttribute("data-zu-mr-more") || "";
      statRankExpand[src] = !statRankExpand[src];
      statRankApply(src);
      btn.setAttribute("aria-expanded", statRankExpand[src] ? "true" : "false");
      btn.innerHTML = statRankMoreLabel(src);
      /* 展开/收起高度变化：项目卡走既有底边固定 GrowUp，三卡走既有定位钳制 */
      if (typeof tipFor !== "undefined" && tipFor) {
        if (src === projTipModelsSrc && typeof projTipPositionGrowUp === "function")
          projTipPositionGrowUp(tipFor, (typeof projTipPrevBottom === "function" ? projTipPrevBottom() : 0));
        else if (typeof positionTip === "function") positionTip(tipFor, true);
      }
    }
    function statRankActivate(e) {
      var dirBtn = e.target && e.target.closest && e.target.closest("[data-zu-mr-dir]");
      if (dirBtn) {
        if (e.type === "change") return false;
        if (e.type === "pointerdown" && e.button) return true;
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
        /* v674.1（m1）：对齐 statSortActivate 模板——按下已提交标记不限时，任何新 pointerdown 重置 */
        var idD = dirBtn.getAttribute("data-zu-mr-dir") || "";
        if (e.type === "pointerdown") { statRankDoDir(dirBtn); lastRankMoreBtn = dirBtn; lastRankMoreId = idD; }
        else if (lastRankMoreBtn === dirBtn && lastRankMoreId === idD) { lastRankMoreBtn = null; lastRankMoreId = ""; }
        else { lastRankMoreBtn = null; lastRankMoreId = ""; statRankDoDir(dirBtn); }
        return true;
      }
      var pickRow = e.target && e.target.closest && e.target.closest("[data-zu-rank-pick]");
      if (pickRow) {
        /* m4：行内费用问号图标是悬停语义，点击不翻转行选中 */
        if (e.target.closest(".zu-mr-l2 .tip-fxq")) return false;
        if (e.type === "pointerdown" && e.button) return true;
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
        var idP = (pickRow.getAttribute("data-zu-rank-src") || "") + "#" + (pickRow.getAttribute("data-zu-rank-pick") || "");
        if (e.type === "pointerdown") { statRankDoPick(pickRow); lastRankMoreBtn = pickRow; lastRankMoreId = idP; }
        else if (lastRankMoreBtn === pickRow && lastRankMoreId === idP) { lastRankMoreBtn = null; lastRankMoreId = ""; }
        else { lastRankMoreBtn = null; lastRankMoreId = ""; statRankDoPick(pickRow); }
        return true;
      }
      var moreBtn = e.target && e.target.closest && e.target.closest("[data-zu-mr-more]");
      if (moreBtn) {
        if (e.type === "pointerdown" && e.button) return true;
        e.stopPropagation();
        if (e.preventDefault) e.preventDefault();
        var idM = moreBtn.getAttribute("data-zu-mr-more") || "";
        if (e.type === "pointerdown") { statRankDoMore(moreBtn); lastRankMoreBtn = moreBtn; lastRankMoreId = idM; }
        else if (lastRankMoreBtn === moreBtn && lastRankMoreId === idM) { lastRankMoreBtn = null; lastRankMoreId = ""; }
        else { lastRankMoreBtn = null; lastRankMoreId = ""; statRankDoMore(moreBtn); }
        return true;
      }
      if (e.type === "change") {
        var sel = e.target && e.target.closest && e.target.closest("[data-zu-mr-metric]");
        if (!sel) return false;
        e.stopPropagation();
        var srcS = sel.getAttribute("data-zu-mr-metric") || "";
        statSortSt[srcS] = { k: sel.value || "total", dir: "desc" };   // 切指标默认降序（费用关时 cost 态自动失效回 Token）
        statRankApply(srcS);
        var dirS = tip.querySelector('[data-zu-mr-dir="' + srcS + '"]');
        if (dirS && dirS.textContent !== "↓") { dirS.textContent = "↓"; dirS.setAttribute("aria-label", L("切为升序", "Sort ascending")); }
        return true;
      }
      return false;
    }
    function statRankKeydown(e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var row = e.target && e.target.closest && e.target.closest("[data-zu-rank-pick]");
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      statRankActivate({ type: "click", button: 0, target: row, stopPropagation: function () { }, preventDefault: function () { } });
    }
    /* ---------- v202 预估费用（USD 快照原值 × 快照 fx 汇率）----------
     * 汇率由 zusage.py 侧 12h 同步（models.dev 牌价 + er-api 汇率），快照只带 USD 原值
     * 与 fx 视图；这里才取整到分。无有效汇率诚实降级 $ 原值，不编造汇率。 */
    function fxRate() {
      var fx = state.data && state.data.fx;
      return (fx && typeof fx.rate === "number" && isFinite(fx.rate) && fx.rate > 0) ? fx.rate : 0;
    }
    function fmtMoney(usd) {
      /* 无空值守卫原样保留（差异 6）：调用方 costTipRow/costSuffix 先验 number+isFinite，
       * 直喂 null/字符串仍走 zuMoney 算式、TypeError 面不变；<¥0.01/<$0.01 门在 zuMoney。 */
      return zuMoney(usd, fxRate(), { dp: 2, guard: "none" });
    }
    /* 费用行：开关关/字段缺失（旧快照、远端旧版）都不渲染，不显假 0。
     * 手拼不走 ttRow——值区要嵌问号 icon（ttEsc 会转义标签）；v202.1 icon 悬停
     * 弹预估费用说明小气泡（fxTip，监听挂 tip 本体 mouseover/out 委托）。 */
    function costTipRow(x) {
      if (!(state.cost && typeof x === "number" && isFinite(x))) return "";
      /* icon 并入同一 rt-atom（inline-block+nowrap）：atom 后跟独立 svg 会被断行
       * 到下一行（实测），整块 nowrap 保「¥X.XX ?」恒同行 */
      return '<div class="rt-row"><b>' + ttEsc(L("预估费用", "Est. cost")) + '</b><span>' +
        '<span class="rt-atom">' + ttEsc(fmtMoney(x)) + FXQ_ICON + "</span></span></div>";
    }
    /* 紧简摘要行的费用尾注（tpsChipTipHTML 四格摘要共用） */
    function costSuffix(x) {
      return (state.cost && typeof x === "number" && isFinite(x)) ? L(" · ", " · ") + fmtMoney(x) : "";
    }
    /* ---------- v214 项目累计统计卡（buildProjectTipHTML）----------
     * 层级：标题与范围 → 三项核心指标 → 用量明细 → 运行规模 → 模型明细表 → 时间范围。
     * 费用完整复用既有链路（pj.cost_usd / m1.cost_usd / fmtMoney，0 是有效金额，缺失显 "—"）。
     * 展开态保存在实例（projTipKey），归属键=sid+":"+起始时刻，项目变化自动重置；
     * v670：模型排行的展开/选中态在 statRankExpand/statRankPick（按数据源分键）；数据刷新仍走 tipSig 全量签名。 */
    var projTipKey = "";
    /* v331 双范围 Tab：projTipScope="cur"|"all"（归属键变化时重置回 cur）；projTipProjExpanded
     * 是项目明细独立展开态（与模型明细 projTipExpanded 互不联动）；projTipPj=Tab 同步
     * 重编的数据源快照（下一帧 render 以新数据覆盖）。specs/all-projects-usage.md */
    var projTipScope = "cur", projTipProjExpanded = false, projTipPj = null;
    /* ---------- v534 明细表交互排序与占比----------
     * 排序态按「实例闭包 × 数据源 × 范围键」隔离：statSortSt 以数据源 id（turn/sess/today、
     * pj:<cur|all>:models、pj:all:proj）分键，statSortOwner=焦点会话+会话起点（pjKey 一类
     * 归属键），html() 开头归属键变化即整体复位；多窗口=多实例闭包天然隔离。
     * statSortCache 按「数组引用 + 排序键」缓存排序结果（快照数组只读：slice 副本上排序，
     * 同帧重复渲染命中缓存不重排，新帧换了数组引用才重排）；statSortCtx 存本轮/会话/今日
     * 表的构建期数据引用（列表+卡总量），点击时原地重建表节点（thead+tbody innerHTML）。 */
    var statSortOwner = "", statSortSt = {}, statSortCache = {}, statSortCtx = {};
    /* v670 模型排行（Magpie 风格）：行选中态与展开态按数据源分键；归属键变化随
     * statSortSt 一并整体复位（范围切换清理旧选中，后台刷新同 owner 保留）。 */
    var statRankPick = {}, statRankExpand = {};
    /* 项目卡「当前模型明细」表的数据源 id（buildProjectTipHTML 每帧按 Tab 写入，
     * projTipApplyModels 局部更新与排序点击共用），展开态 projTipList 与之配套。 */
    var projTipModelsSrc = "pj:cur:models";
    function statModelName(m1) { return String((m1 && m1.model) || ""); }
    function statProjName(p1) { return String((p1 && p1.directory) || "") + "\n" + String((p1 && p1.name) || ""); }
    /* 生效排序态：null=默认（Token 降序，现状）；费用关时费用排序失效回默认（列已收） */
    function statSortState(src) {
      var st = statSortSt[src];
      if (st && st.k === "cost" && !state.cost) return null;
      return st || null;
    }
    function statSortNum(v) { return (typeof v === "number" && isFinite(v)) ? v : null; }
    /* 排序值取原始精度直接比较；avg_tps 有限正数才可排、cost 0 有效；缺失升降序都置末；
     * 同值按名称（模型名 / 项目 directory+name）做稳定次键。 */
    function statSortCmp(a, b, k, dir, nameOf) {
      var va, vb;
      if (k === "avg_tps") {
        va = statSortNum(a && a.avg_tps); vb = statSortNum(b && b.avg_tps);
        if (va !== null && va <= 0) va = null;
        if (vb !== null && vb <= 0) vb = null;
      } else if (k === "requests") {
        va = statSortNum(a && a.requests); vb = statSortNum(b && b.requests);
      } else if (k === "cost") {
        va = statSortNum(a && a.cost_usd); vb = statSortNum(b && b.cost_usd);
      } else {
        va = statSortNum(a && a.total); vb = statSortNum(b && b.total);
      }
      var na = nameOf(a), nb = nameOf(b);
      if (va == null || vb == null) {
        if (va == null && vb == null) return na < nb ? -1 : na > nb ? 1 : 0;
        return va == null ? 1 : -1;
      }
      if (va !== vb) return dir === "asc" ? va - vb : vb - va;
      return na < nb ? -1 : na > nb ? 1 : 0;
    }
    function statSorted(src, arr, nameOf) {
      var st = statSortState(src);
      var key = st ? st.k : "total", dir = st ? st.dir : "desc";
      var c = statSortCache[src];
      if (c && c.arr === arr && c.k === key && c.dir === dir) return c.out;
      var out = arr.slice().sort(function (a, b) { return statSortCmp(a, b, key, dir, nameOf); });
      statSortCache[src] = { arr: arr, k: key, dir: dir, out: out };
      return out;
    }
    /* 可排序表头 th：默认（无显式态）=Token 降序，箭头文案与 v533 前逐字节一致 */
    function statSortTh(src, cls, k, label) {
      var st = statSortState(src) || { k: "total", dir: "desc" };
      var on = st.k === k;
      return '<th class="' + cls + '" data-zu-sort="' + k + '" data-zu-sortsrc="' + src + '" tabindex="0" aria-sort="' +
        (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' + ttEsc(label + (on ? (st.dir === "asc" ? " ↑" : " ↓") : "")) + '</th>';
    }
    /* 排序点击的落点：按数据源原地重建表节点（thead+tbody）。三卡用构建期引用
     * （statSortCtx），项目卡两表用当前帧数据（与 projTipApply* 局部更新同语义）；
     * 排序不改变行数，高度不变，无需 grow-up；键盘激活后焦点归还同列新 th。 */
    function statSortApply(src, focusKey) {
      if (typeof tip === "undefined" || !tip) return;
      /* v670：三卡与项目模型明细已改排行列表（无表头 th），排序经 statRankApply 原地重建行；
       * 仅项目明细表（pj:all:proj）保留 th 排序路径。 */
      if (src === "turn" || src === "sess" || src === "today" || src === "pj:cur:models" || src === "pj:all:models") {
        statRankApply(src);
        return;
      }
      var th0 = tip.querySelector('th[data-zu-sortsrc="' + src + '"]');
      var tbl = th0 && th0.closest ? th0.closest("table") : null;
      if (!tbl) return;
      var thead = "", rowsHtml = "";
      if (src === "pj:all:proj") {
        var ap2 = allProjectsData();
        if (!ap2 || !ap2.projects || !ap2.projects.length) return;
        var fullP = statSorted(src, ap2.projects, statProjName);
        thead = pjProjHead(src);
        rowsHtml = pjProjRowsHTML(projTipProjExpanded ? fullP : fullP.slice(0, zuDetailSlice(5)), src, ap2.total);
      }
      if (!thead) return;
      /* v534-r2 F1：保留表体定位属性——projTipApplyModels / projTipApplyProjects 以
       * [data-zu-pj-rows] / [data-zu-pj-projects] 找表体做展开/收起局部更新，重建时
       * 丢属性会让排序后的「查看全部/收起」只翻按钮不动行（脱钩到下一整帧才自愈） */
      var tbAttr = "";
      var oldTb = tbl.querySelector ? tbl.querySelector("tbody") : null;
      if (oldTb && oldTb.getAttribute) {
        if (oldTb.getAttribute("data-zu-pj-rows") != null) tbAttr = " data-zu-pj-rows";
        else if (oldTb.getAttribute("data-zu-pj-projects") != null) tbAttr = " data-zu-pj-projects";
      }
      tbl.innerHTML = "<thead>" + thead + "</thead><tbody" + tbAttr + ">" + rowsHtml + "</tbody>";
      if (typeof fitModelNames === "function") { try { fitModelNames(tbl); } catch (e) { } }
      if (focusKey) {
        var nth = tbl.querySelector('th[data-zu-sort="' + focusKey + '"]');
        if (nth && nth.focus) nth.focus();
      }
    }
    /* 表头激活：首次降序 → 再升序 → 第三次回默认（null=Token 降序）。pointerdown 先行
     * 同步生效（pj-tab 模板，防生成中整卡重建吞 click），其后同列 click 一次性吞掉：
     * v534-r2 A10-F2 以「本次按下已提交」的 id 标记配对、不设时限——3s 时间窗会让长按
     * （按住超 3s 释放）落到窗外的 click 二次翻转（实测 desc→asc）；标记被该 click 消费
     * 即清，无 click 的按压（拖出松开/pointercancel）残留标记无害——同列的任何鼠标点击
     * 都先有同列 pointerdown 重置标记，键盘 Enter/Space 走 keydown 不经过此标记。 */
    var lastSortId = "";
    function statSortCommit(th) {
      var src = th.getAttribute("data-zu-sortsrc") || "";
      var k = th.getAttribute("data-zu-sort") || "";
      if (!src || !k) return;
      var cur = statSortSt[src];
      statSortSt[src] = (!cur || cur.k !== k) ? { k: k, dir: "desc" } : (cur.dir === "desc" ? { k: k, dir: "asc" } : null);
      var hadFocus = false;
      try { hadFocus = typeof document !== "undefined" && document.activeElement === th; } catch (e) { }
      statSortApply(src, hadFocus ? k : "");
    }
    function statSortActivate(e) {
      var th = e.target && e.target.closest && e.target.closest("[data-zu-sort]");
      if (!th) return false;
      /* v534-r2 F2：右/中键不翻转也不拦默认（上下文菜单、中键行为照旧）——
       * preventDefault 只对主键生效 */
      if (e.type === "pointerdown" && e.button) return true;
      e.stopPropagation();
      if (e.preventDefault) e.preventDefault();
      var id = (th.getAttribute("data-zu-sortsrc") || "") + "#" + (th.getAttribute("data-zu-sort") || "");
      if (e.type === "pointerdown") {
        statSortCommit(th);
        lastSortId = id;   /* 本次按下已提交：其后同列 click 一次性吞掉（A10-F2：不限时） */
        return true;
      }
      if (lastSortId === id) {   /* click：消费已提交按下的标记（长按/快速释放都只吞这一次） */
        lastSortId = "";
        return true;
      }
      statSortCommit(th);
      return true;
    }
    /* 键盘：th tabindex=0，Enter/Space 与点击等价（th 无原生 click 派发，走 keydown 委托） */
    function statSortKeydown(e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var th = e.target && e.target.closest && e.target.closest("[data-zu-sort]");
      if (!th) return;
      e.preventDefault();
      e.stopPropagation();
      statSortCommit(th);
    }
    /* 构成条（v711 3.1）：三档密度均可见（不再因 compact 隐藏）；
     * 输入缓存条走统一 statCacheEval，连续 raw ratio*100% 宽度 + 同档语义色（真实 0% 在轨宽 0%）；
     * 输出思考条保持原有有效性门控（>0 且 ≤output）与连续比例。 */
    function statCompBar(num, den, cls) {
      if (cls === "cache") {
        var ev = statCacheEval(den, num);
        if (ev.state !== "valid") return "";
        var w = +(ev.ratio * 100).toFixed(4);
        return '<div class="zu-comp-bar zu-comp-cache" aria-hidden="true"><span class="zu-comp-fill ' + ev.cls + '" style="width:' + w + '%"></span></div>';
      }
      if (typeof den !== "number" || !isFinite(den) || !(den > 0) || typeof num !== "number" || !isFinite(num) || num <= 0 || num > den) return "";
      var tw = +(num / den * 100).toFixed(4);
      if (tw <= 0) return "";
      return '<div class="zu-comp-bar zu-comp-' + cls + '" aria-hidden="true"><span class="zu-comp-fill" style="width:' + tw + '%"></span></div>';
    }
    function statTokCell(val, total, label) {
      var share = "";
      if (total > 0 && typeof val === "number" && isFinite(val) && val > 0 && val <= total) {
        var pct = Math.round(val / total * 100);
        if (pct > 0) share = L("占总量 " + pct + "%", pct + "% of total");
      }
      return '<td class="zu-c-tok" data-l="' + label + '"' + (share ? ' title="' + escAttr(share) + '"' : "") + '>' +
        '<span class="zu-tok-value">' + ttEsc(fmt(val || 0)) +
        (share ? '<span class="zu-tok-share">' + ttEsc(share) + '</span>' : "") + '</span></td>';
    }
    /* v670：statModelRowStart 退役——旧模型表的行级占比条由排行行的 .zu-mr-bar 承载 */
    /* v638：statScaleNote 退役——范围说明并入元信息行（zu-ins-scope 次级段） */
    function escAttr(s) { return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    /* v412 模型行首列副行（速度·费用）：节点常驻 HTML，full/compact 由 CSS 隐藏、
     * narrow/tiny（速度/费用列收起时）显示——列收缩是展示调整，数据不丢。
     * 段值缺省各自省略，全缺省不产节点；title 带全文兜底。 */
    function mdSubHtml(speedTxt, costUsd) {
      var raw = [];
      if (speedTxt && speedTxt !== "—") raw.push(speedTxt);
      if (state.cost && typeof costUsd === "number" && isFinite(costUsd)) raw.push(fmtMoney(costUsd));
      if (!raw.length) return "";
      /* 正文用 ttEsc 串、title 用未转义原值一次 escAttr——fmtMoney 可产 "<¥0.01"，
       * 对已转义串再 escAttr 会双重转义（&amp;lt;），title 悬停显示错文本 */
      return '<div class="zu-md-sub" title="' + escAttr(raw.join(" · ")) + '">' + raw.map(ttEsc).join(" · ") + '</div>';
    }
    /* v670：pjRowsHTML/pjRowsFor 退役——项目卡模型明细改共用 statModelRank 排行列表；
     * 项目明细表（pjProjRowsHTML/pjProjRowsFor）不受影响 */
    /* ---------- v331 全部项目模式----------
     * 数据源=桌面快照顶层 all_projects（zusage._all_projects_usage）。旧主进程/旧
     * Python/远端帧缺字段返回 null，调用方显式降级「暂不可用」，不借当前项目数据冒充。 */
    function allProjectsData() {
      var ap = state.data && state.data.all_projects;
      return (ap && typeof ap === "object" && Array.isArray(ap.projects)) ? ap : null;
    }
    /* v534：src/total 两参同 pjRowsHTML（占比条分母=全部项目 totals 的 total） */
    function pjProjRowsHTML(list, src, cardTotal) {
      var showCost = !!state.cost;
      var lb = { tok: escAttr(L("Token 用量", "Tokens")), req: escAttr(L("请求次数", "Requests")), cost: escAttr(L("费用", "Cost")) };
      /* 同名项目只在当前显示列表中取最短可区分的父目录后缀；不改快照或项目身份。
       * 每行最多三个候选，先计数再查找，避免展开大列表时逐行两两比较。 */
      var groups = Object.create(null), suffixes = {};
      list.forEach(function (p1, index) {
        if (p1.unattributed) return;
        var name = p1.name || p1.directory || L("未知项目", "Unknown");
        (groups[name] || (groups[name] = [])).push({ index: index, directory: p1.directory });
      });
      Object.keys(groups).forEach(function (name) {
        var group = groups[name];
        if (group.length < 2) return;
        var counts = [Object.create(null), Object.create(null), Object.create(null)];
        group.forEach(function (entry) {
          var parts = String(entry.directory || "").split(/[\\/]+/).filter(Boolean);
          entry.candidates = [1, 2, 3].map(function (n) {
            return parts.slice(Math.max(0, parts.length - 1 - n), -1).join("/");
          });
          entry.candidates.forEach(function (suffix, n) {
            if (suffix) counts[n][suffix] = (counts[n][suffix] || 0) + 1;
          });
        });
        group.forEach(function (entry) {
          for (var n = 0; n < entry.candidates.length; n++) {
            var suffix = entry.candidates[n];
            if (suffix && counts[n][suffix] === 1) { suffixes[entry.index] = suffix; break; }
          }
        });
      });
      return list.map(function (p1, index) {
        var name = p1.unattributed ? L("未归属项目", "Unattributed")
          : (p1.name || p1.directory || L("未知项目", "Unknown"));
        /* v445：首列带费用副行——narrow/tiny 会把费用列整列收起（statResponsiveCore 的隐藏规则
         * 按卡根后代写，项目表一并命中），此前项目行没有副行，费用随列一起消失（模型行 v412 起就有） */
        return '<tr>' +
          '<td class="zu-c-name zu-pj-mname" title="' + escAttr(p1.directory || name) + '">' + ttEsc(name) +
            (suffixes[index] ? '<span class="zu-pj-path"> · ' + ttEsc(suffixes[index]) + '</span>' : "") + mdSubHtml("", p1.cost_usd) + '</td>' +
          statTokCell(p1.total, cardTotal, lb.tok) +
          '<td class="zu-c-req" data-l="' + lb.req + '">' + ttEsc(countFmt(p1.requests || 0)) + '</td>' +
          (showCost ? '<td class="zu-c-cost" data-l="' + lb.cost + '">' + (typeof p1.cost_usd === "number" && isFinite(p1.cost_usd) ? ttEsc(fmtMoney(p1.cost_usd)) : "—") + '</td>' : "") +
          '</tr>';
      }).join("");
    }
    function pjProjRowsFor(ap, expanded, src) {
      /* v534：改走 statSorted（副本排序、按「数组引用+排序键」缓存，快照原数组不动）；
       * 上游 _all_projects_usage 仍按 total 降序给行，默认态与旧副本排序逐行一致 */
      var list = statSorted(src || "pj:all:proj", ap.projects || [], statProjName);
      return expanded ? list : list.slice(0, zuDetailSlice(5));   // v535：compact 3 / detail 8
    }
    /* v670：pjModelsHead 退役——模型排行表头由 statModelRank 的 zu-mr-head 承载 */
    function pjProjHead(src) {
      return '<tr><th class="zu-c-name">' + ttEsc(L("项目明细", "Projects")) + '</th>' +
        statSortTh(src, "zu-c-tok", "total", L("Token 用量", "Tokens")) +
        statSortTh(src, "zu-c-req", "requests", L("请求次数", "Requests")) +
        (state.cost ? statSortTh(src, "zu-c-cost", "cost", L("预估费用", "Est. cost")) : "") + '</tr>';
    }
    function buildProjectTipHTML(pj, ownerKey) {
      projTipKey = ownerKey;
      projTipPj = pj;   // v331：Tab 同步重编的数据源快照（下一帧 render 以新数据覆盖）
      var isAll = projTipScope === "all";
      var all = isAll ? allProjectsData() : null;
      /* v331 头部：标题 + 右侧双范围 Tab（替代 v303「全部请求 · 含子代理」胶囊）。
       * 两模式都渲染 Tab（全部项目下可切回）；当前项目名仅当前项目模式显示。 */
      var head = '<div class="zu-pj-head"><div class="zu-pj-title' + (!isAll && pj.name ? " zu-tt-name" : "") + '">' + ttEsc(L("项目累计", "Project total")) +
        (!isAll && pj.name ? '<span class="zu-pj-pname" title="' + escAttr(pj.name) + '">' + ttEsc(pj.name) + '</span>' : "") + '</div>' +
        '<div class="zu-pj-tabs" role="tablist" aria-label="' + escAttr(L("统计范围", "Stats scope")) + '">' +
        '<button type="button" class="zu-pj-tab' + (isAll ? "" : " on") + '" data-scope="cur" role="tab" aria-selected="' + (isAll ? "false" : "true") + '">' + ttEsc(L("当前项目", "Current")) + '</button>' +
        '<button type="button" class="zu-pj-tab' + (isAll ? " on" : "") + '" data-scope="all" role="tab" aria-selected="' + (isAll ? "true" : "false") + '">' + ttEsc(L("全部项目", "All projects")) + '</button>' +
        statDetailBtn("project") +
        '</div></div>';
      if (isAll && !all) {   // v331：缺 all_projects 字段（旧主进程/旧 Python 帧）显式不可用，不冒充
        return statCompactStyle("project") +
          '<div class="zu-project-tip zu-stat-tip zu-stat-tip--project" data-zu-w="' + statTipWidth("project") + '" data-key="' + escAttr(ownerKey) + '">' + head +
          '<div class="zu-stat-note">' + ttEsc(L("全部项目统计暂不可用", "All-projects stats unavailable")) + '</div></div>';
      }
      var v = all || pj;   // cur=pj；all=全部项目聚合（字段名与 project 行同构，KPI/明细/时间共用）
      /* 3.2（Issue #862 扩展）：scope 统一视图——两 Tab 总量本已含子（分区守恒），
       * 变的是「主 + 子」标注、构成区与拆分弹层；均值/项目桶列表保持基座语义。 */
      var pjUa = statUaView(isAll ? "all_projects" : "project", v, null);
      var vUA = pjUa.v;
      var pjUaKind = isAll ? "all_projects" : "project";
      /* v922 方案 B：三列摘要模型（六态）；三态替换紧凑头部，其余照旧 */
      var pjM = statUaModel(pjUaKind, pjUa, v, null, { cost: !!state.cost, mobile: (typeof mobileMode !== "undefined" && !!mobileMode) });
      var pjUaMain = pjM.state === "split" || pjM.state === "confirmed" || pjM.state === "incomplete";
      var pjTotalLabel = L("Token 总用量", "Total tokens");
      /* v534：模型明细按排序态出全量副本（statSortCache 按「数组引用+排序键」缓存）；
       * 当前 Tab 的数据源 id 供排序点击原地重建与展开态局部更新共用 */
      var srcModels = "pj:" + (isAll ? "all" : "cur") + ":models";
      projTipModelsSrc = srcModels;
      statSortCtx[srcModels] = { list: (vUA.models || []), total: vUA.total, modelsTotal: vUA.models_total };
      var fullList = statSorted(srcModels, vUA.models || [], statModelName);
      var hasModels = fullList.length > 0;
      var showCost = !!state.cost;   // ⚙ 开关关：核心键值估价项与表头费用列不渲染
      /* v711 Inspector 3.1：全部项目=项目排行/模型排行/趋势分析（两本地视图解耦图表能力，
       * 删除旧明细|排行重复子 Tab）；当前项目=模型排行/趋势分析。 */
      var anaView = statAnaView("project");
      var plist = (v.projects || []);
      var projMoreBtn = (plist.length > zuDetailSlice(5)
        ? '<button type="button" class="zu-pj-more" data-kind="proj" data-key="' + escAttr(ownerKey) + '" aria-expanded="' + (projTipProjExpanded ? "true" : "false") + '">' +
          (projTipProjExpanded ? ttEsc(L("收起", "Show less")) : ttEsc(L("展开已加载 " + plist.length + " 项", "Expand loaded " + plist.length)) + ' ▾') + '</button>'
        : "");
      var projBlock = !all ? "" :
        '<div class="zu-pj-models">' +
        (v.projects_truncated && plist.length ? '<div class="zu-pj-mhead"><div class="zu-pj-morder zu-pj-mnote">' + ttEsc(L("已加载前 " + plist.length + " 项（共 " + (typeof v.projects_total === "number" && isFinite(v.projects_total) ? v.projects_total : "?") + " 项）", "showing first " + plist.length + " of " + (typeof v.projects_total === "number" && isFinite(v.projects_total) ? v.projects_total : "?") + " loaded")) + '</div></div>' : "") +
        (plist.length
          ? '<table class="zu-pj-table"><thead>' + pjProjHead("pj:all:proj") + '</thead>' +
            '<tbody data-zu-pj-projects>' + pjProjRowsHTML(pjProjRowsFor(v, projTipProjExpanded, "pj:all:proj"), "pj:all:proj", vUA.total) + '</tbody></table>' +
            projMoreBtn
          : '<div class="zu-stat-note">' + ttEsc(L("暂无项目数据", "No project data")) + '</div>') +
        '</div>';
      var modelsDetailHtml = (hasModels
        ? statModelRank(vUA.models, srcModels, vUA.total, vUA.models_total, projTipScope !== "all")
        : '<div class="zu-stat-note">' + ttEsc(L("暂无模型明细", "No model details")) + '</div>');
      var anaDetailHtml = (all && anaView === "projects") ? projBlock : modelsDetailHtml;
      var actScope = isAll ? "all_projects" : "project";
      var act = statActivityBuild(actScope, vUA, {
        startMs: vUA.started,
        endMs: (typeof vUA.ended === "number" && vUA.ended) ? vUA.ended : v.last_at,
        skipRequests: pjUaMain
      });
      var pTotal = (typeof v.projects_total === "number" && isFinite(v.projects_total)) ? v.projects_total : (!v.projects_truncated ? plist.length : null);
      var mTotal = (typeof v.models_total === "number" && isFinite(v.models_total)) ? v.models_total : (!v.models_truncated ? fullList.length : null);
      var anaCountTxt = (all && anaView === "projects")
        ? (pTotal !== null ? countFmt(pTotal) + L(" 个项目桶", " project buckets") : "")
        : (mTotal !== null && mTotal > 0 ? countFmt(mTotal) + L(" 个模型", " models") : "");
      var anaHeadRight = anaCountTxt ? '<span class="zu-ana-count">' + ttEsc(anaCountTxt) + '</span>' : "";
      /* v303 根类并入统计卡家族；v711 携带 data-zu-density 承载三档排版间距；目标四卡移除底部 .zu-stat-time */
      return statCompactStyle("project") +
        '<div class="zu-project-tip zu-stat-tip zu-stat-tip--project" data-zu-w="' + statTipWidth("project") + '" data-zu-density="' + zuDensity() + '" data-key="' + escAttr(ownerKey) + '">' +
        head +
        (pjUaMain ? statUaSummaryHtml(actScope, pjM, vUA) : statInspectorCore(
          '<div class="zu-ins-tval">' + ttEsc(fmt(vUA.total || 0)) + '</div><div class="zu-ins-tlabel">' + ttEsc(pjTotalLabel) + '</div>',
          insKvItem('<span class="zu-kpi-label">' + ttEsc(L("输入", "Input")) + '</span>', ttEsc(fmt(vUA.input || 0)), "", statCompBar(vUA.cache_read, vUA.input, "cache")) +
          insKvItem(ttEsc(L("输出", "Output")), ttEsc(fmt(vUA.output || 0)), "", statCompBar(vUA.reasoning, vUA.output, "think")) +
          insKvItem('<span title="' + escAttr(L("平均输出速度", "Avg output rate")) + '">' + ttEsc(L("均速", "Rate")) + '</span>',
            (typeof vUA.avg_tps === "number" && isFinite(vUA.avg_tps) && vUA.avg_tps > 0)
              ? '<b class="' + tpsBand(vUA.avg_tps).cls + '">' + ttEsc(vUA.avg_tps.toFixed(1)) + '</b> <small>t/s</small>' : "—") +
          (showCost
            ? insKvItem('<span title="' + escAttr(L("预估费用", "Estimated cost")) + '">' + ttEsc(L("估价", "Est.")) + '</span>' + fxqIcon(vUA.models, all ? L("全部项目", "all projects") : L("当前项目", "this project")),
              (typeof vUA.cost_usd === "number" && isFinite(vUA.cost_usd)) ? ttEsc(fmtMoney(vUA.cost_usd)) : "—")
            : ""))) +
        statUaNoteHtml(pjM) +
        statInspectorMeta(actScope, act.itemsHtml, act.interval) +
        statExtGroups("project", vUA, {
          represented: act.represented,
          toolsHtml: insToolsRow(L("工具调用", "Tool calls"), vUA.tool_calls)
        }) +
        statAnalysisShell("project", anaView, anaDetailHtml, anaHeadRight) +
        '</div>';
    }
    /* v331 用户规格：项目卡高度调整自下而上——底边固定不向下移动、顶边升降。
     * prevBottom=内容变更前采集的底边（projTipPrevBottom），变更后按新高度反推 top；
     * 卡自身 max-height=calc(100vh-24px) 视口钳制保证反推 top ≥ 8 恒在视口内。
     * 无基线（首次弹出，top 未落盘或未显示）回退 positionTip 原锚定逻辑。 */
    function projTipPositionGrowUp(el, prevBottom) {
      if (typeof positionTip === "function") positionTip(el, true);
      if (!(prevBottom > 0) || typeof tip === "undefined" || !tip) return;
      var top = Math.max(8, prevBottom - tip.getBoundingClientRect().height);
      tip.style.top = Math.round(top) + "px";
    }
    function projTipPrevBottom() {
      if (typeof tip === "undefined" || !tip || !tip.style || !tip.style.top ||
          tip.style.display !== "block") return 0;
      var top = parseFloat(tip.style.top);
      if (!isFinite(top)) return 0;
      var h = tip.getBoundingClientRect().height;
      return h > 0 ? top + h : 0;
    }
    /* 展开/收起的局部更新：只替换模型行与按钮态，不重建整卡（滚动/焦点/选择不受扰）。
     * 内容串纳入 expanded 态，数据刷新整卡重建时保持展开；归属键不匹配则忽略。 */
    /* v670：projTipApplyModels 退役——模型排行展开/收起由 statRankDoMore 统一承接
     * （项目卡 GrowUp 定位分支保留在其中），不再有独立模型区局部更新函数 */
    /* v331：项目明细展开/收起的局部更新（同 projTipApplyModels 不重建整卡）；
     * 展开态 projTipProjExpanded 独立，数据源=当前帧 all_projects（缺帧静默忽略，
     * 返回 false 交调用方保持原状态）。展开按钮计数用 projects_total（截断前真实数）。 */
    function projTipApplyProjects(btn, targetExpanded) {
      var root = btn.closest && btn.closest(".zu-project-tip");
      var ap = allProjectsData();
      if (!root || !ap || btn.getAttribute("data-key") !== projTipKey) return false;
      if (typeof targetExpanded === "boolean") projTipProjExpanded = targetExpanded;
      var prevBottom = projTipPrevBottom();
      var total = ap.projects_total || ap.projects.length;
      var rows = root.querySelector("[data-zu-pj-projects]");
      if (rows) rows.innerHTML = pjProjRowsHTML(pjProjRowsFor(ap, projTipProjExpanded, "pj:all:proj"), "pj:all:proj", ap.total);
      btn.setAttribute("aria-expanded", projTipProjExpanded ? "true" : "false");
      btn.innerHTML = projTipProjExpanded
        ? ttEsc(L("收起", "Show less"))
        : ttEsc(L("展开已加载 " + (ap.projects || []).length + " 项", "Expand loaded " + (ap.projects || []).length)) + " ▾";   // v638 D03：只展开已载入部分，不冒充全量
      if (tipFor) projTipPositionGrowUp(tipFor, prevBottom);
      return true;
    }
    /* v412 统计卡理想宽度（specs/stat-tooltip-responsive.md §1 / stat-inspector-3.md §4）：
     * v638 起按分析面状态取值——概览（明细/项目/模型）用概览理想宽；rank/trend/
     * modelrank 视图用趋势宽档。不再「有图表能力一律 900」。tools 卡不在响应式范围。 */
    var STAT_TIP_W = { turn: 540, session: 600, today: 600, project: 760, tools: 450 };
    var STAT_TIP_W_TREND = { turn: 680, session: 820, today: 820, project: 900 };   /* v714：会话累计对齐今日合计宽（用户实拍两卡宽差 60px 反馈） */
    /* v661 宽度与视图解耦（2026-12-07 用户实报：三视图切换窗体宽度来回跳、位置随之重定位）：
     * 有图表能力的桌面环境四卡恒用趋势宽档——它是宽档的存在理由（图表控件最多），
     * 明细/排行跟着变宽表格更舒展；宽度恒定后 data-zu-w 不随视图变，positionTip 不再
     * 因切换重定位，宽度与位置双稳。mobile/无图表能力（含远端）恒明细视图不存在切换，
     * 仍用概览档；tools 不入响应式。高度不锁：明细/排行与趋势的高度差=图表内容本身
     * （与「更多统计」展开同类的内容驱动变化）；若验收仍要求三视图同高再议 min-height。 */
    function statTipWidth(kind) {
      if (kind === "tools") return STAT_TIP_W.tools;
      if (typeof mobileMode !== "undefined" && mobileMode) return STAT_TIP_W[kind] || 450;
      if (typeof statChartAvailable === "function" && statChartAvailable()) return STAT_TIP_W_TREND[kind] || STAT_TIP_W[kind] || 450;
      return STAT_TIP_W[kind] || 450;
    }
    /* v412 四卡共享响应式核心：模式规则（data-zu-mode 由 08 positionTip 按卡根实测宽
     * 写入，full/compact/narrow/tiny，零新增监听）、模型明细三模式（full/compact 五列、
     * narrow 隐速度/费用列显行内副行、tiny 卡片化）、页脚换行、项目名换行。作用域恒
     * :is 锚定四卡，tools/速度卡绝不波及。@media(max-width:375px) 兜底「打开中窗口
     * 骤缩、模式属性陈旧」：卡宽=min(理想宽,vw-16)，vw<376 ⟺ 卡宽<360，视口断点与
     * 卡宽断点一一对应。 */
    function statResponsiveCore() {
      var C = ':is(.zu-stat-tip--turn,.zu-stat-tip--session,.zu-stat-tip--today,.zu-stat-tip--project)';
      var M = function (m) { return C + '[data-zu-mode="' + m + '"]'; };
      var N = M("narrow"), T = M("tiny");
      /* v412.1 级联纪律（review 修复）：tiny 与 @media 兜底是同一套布局的两条触发路径
       * （tiny=模式属性；@media=属性陈旧时的视口安全档），规则集必须同构，且每条都要以
       * 特异性+文档序压过本 <style> 串后半的变体规则（首列 100/150px 帽 (0,4,1)/(0,3,1)、
       * 变体 td padding (0,3,1)、变体三列 KPI (0,2,0)）——首列帽解除与列隐藏统一走
       * 「.zu-turn-models/.zu-pj-table 前缀 + td.zu-c-* 加类 + tbody 中缀」高特异性形态，
       * 列隐藏恒排在 td 变形规则之后（同特异性时后写胜）。 */
      /* v670：tiny 卡片化只剩项目明细表（模型明细改排行列表自带响应式；tools 卡不在
       * 响应式范围），statTd/statHide 形参随模型表退役 */
      function tinySet(S, pjTd, pjTd1, pjHide) {
        return '' +
          S + ' .zu-turn-kpis.zu-turn-kpis{grid-template-columns:repeat(2,1fr)!important}' +
          S + ' .zu-krow-total .zu-stat-kpi:first-child{grid-column:1/-1!important}' +
          S + ' .zu-krow-total .zu-stat-kpi:nth-child(2){border-left:0!important;padding-left:0!important}' +
          S + ' .zu-turn-kpis .zu-stat-kpi:nth-child(2n+1){border-left:0!important;padding-left:0!important}' +
          S + ' .zu-turn-kpis--trio .zu-stat-kpi:nth-child(3){grid-column:1/-1!important}' +
          S + ' .zu-stat-time span{flex:0 0 100%!important;white-space:normal!important}' +
          S + ' .zu-md-sub{display:block!important}' +
          S + ' table.zu-pj-table{display:block!important;width:100%!important}' +
          S + ' table.zu-pj-table thead{display:none!important}' +
          S + ' table.zu-pj-table tbody{display:block!important}' +
          S + ' table.zu-pj-table tbody tr{display:block!important;padding:6px 0!important;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.08))!important}' +
          S + ' table.zu-pj-table tbody tr:first-child{border-top:0!important;padding-top:0!important}' +
          pjTd + '{display:flex!important;justify-content:space-between!important;align-items:baseline!important;gap:10px!important;border-top:0!important;height:auto!important;padding:2px 0!important;max-width:none!important}' +
          pjTd1 + '{display:block!important;max-width:none!important}' +
          pjHide + '{display:none!important}' +
          S + ' td[data-l]::before{content:attr(data-l);flex:none!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;font-weight:400!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important}' +
          '.zusage-tip-root.zu-light ' + S + ' table.zu-pj-table tbody tr{border-top-color:rgba(0,0,0,.08)!important}';
      }
      return '' +
        /* 模型明细行内副行（速度·费用）：构建时常驻 HTML，full/compact 隐藏、narrow 起显示 */
        C + ' .zu-md-sub{display:none;font-size:calc(var(--ui-font-size,14px) - 3px)!important;font-weight:400!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;margin-top:1px!important;line-height:1.4!important}' +
        /* narrow：行一改「总用量整行 + 输入/输出双列」；页脚区间整行换行 */
        N + ' .zu-krow-total{grid-template-columns:repeat(2,1fr)!important}' +
        N + ' .zu-krow-total .zu-stat-kpi:first-child{grid-column:1/-1!important}' +
        N + ' .zu-krow-total .zu-stat-kpi:nth-child(2){border-left:0!important;padding-left:0!important}' +
        N + ' .zu-stat-time span{flex:0 0 100%!important}' +
        /* narrow：项目明细表费用列隐藏改首列副行承载（模型明细已改排行，自带辅助行）；
         * 首列帽放宽到 170px 给副行留宽（压过变体帽，特异性高一档）；
         * v670：排行辅助行窄档自然换行 */
        N + ' table.zu-pj-table td.zu-c-cost{display:none!important}' +
        N + ' .zu-md-sub{display:block!important}' +
        N + ' .zu-pj-table td:first-child,' + N + ' .zu-pj-table th:first-child{max-width:170px!important}' +
        /* narrow：项目名换行到标题第二行独占整行，Tab 保持第一行右侧 */
        N + ' .zu-pj-title,.zu-stat-tip--project[data-zu-mode="tiny"] .zu-pj-title{flex-wrap:wrap!important}' +
        N + ' .zu-pj-pname,.zu-stat-tip--project[data-zu-mode="tiny"] .zu-pj-pname{flex:0 0 100%!important}' +
        /* tiny：KPI 两列（总用量整行）、模型/项目表卡片化（thead 收起、行成卡、
         * 值行「字段名…值」两端对齐、名称行整行含副行）、速度/费用列隐藏改副行承载 */
        tinySet(T,
          T + ' table.zu-pj-table tbody td',
          T + ' table.zu-pj-table tbody td:first-child',
          T + ' table.zu-pj-table tbody td.zu-c-cost') +
        /* @media 兜底（模式属性陈旧时的安全档）：与 tiny 段同构的规则集、不带模式属性
         * 限定（属性可能停留在旧档）；特异性按变体规则逐一核对（KPI 双类、tbody 中缀） */
        '@media (max-width:375px){' +
        C + ' .zu-mr-l2{flex-wrap:wrap;row-gap:1px}' +   /* v674.1（m3）：排行辅助行换行的视口兜底镜像（与 narrow/tiny 属性选择器同构） */
        tinySet(C,
          C + ' .zu-pj-table.zu-pj-table tbody td',
          C + ' .zu-pj-table.zu-pj-table tbody td:first-child',
          C + ' .zu-pj-table.zu-pj-table tbody td.zu-c-cost') +
        '}';
    }
    /* v215 统计卡公共片段（六卡共用）：head/KPI/明细/规模/表格/时间。数据全部真实字段。 */
    function statHead(title, scope, name, icoHtml, entryHtml, scopeInfo) {
      /* v711 第 6 参 scopeInfo（{ kind, text }）：所属范围说明迁入可访问范围按钮与轻弹层，
       * 独立于右侧放大镜详情按钮（entryHtml）；<=5 参调用（含 tools 卡）逐字节不变。 */
      if (scopeInfo && scopeInfo.kind && scope) {
        var popText = scopeInfo.text || scope;
        /* v922：范围说明弹层与拆分浮层共用身份门——kind 相同且 data-zu-ident 相同
         * （或打开时未记录身份）才复用 open 态；不匹配视为关闭并清空两状态串。 */
        var scopeIdent = scopeInfo.ident || "";
        var open = statScopeOpenKind === scopeInfo.kind &&
          (typeof statPopOpenIdentity === "undefined" || statPopOpenIdentity === "" || statPopOpenIdentity === scopeIdent);
        if (statScopeOpenKind === scopeInfo.kind && !open) statPopIdentityReset();
        var popId = "zu-scope-pop-" + scopeInfo.kind;
        return '<div class="zu-stat-head"><div class="zu-stat-title' + (name ? " zu-tt-name" : "") + '">' + (icoHtml || "") + ttEsc(title) +
          (name || "") + '</div>' +
          '<div class="zu-stat-scope-wrap">' +
          '<button type="button" class="zu-scope-btn" data-zu-scope-toggle="' + escAttr(scopeInfo.kind) + '" data-zu-ident="' + escAttr(scopeIdent) + '" aria-expanded="' + (open ? "true" : "false") + '" aria-controls="' + escAttr(popId) + '" title="' + escAttr(popText) + '">' + ttEsc(scope) + '</button>' +
          (entryHtml || "") + '</div>' +
          '<div class="zu-scope-pop" id="' + escAttr(popId) + '" data-zu-scope-pop="' + escAttr(scopeInfo.kind) + '" role="status" aria-live="polite"' + (open ? "" : " hidden") + '>' + ttEsc(popText) + '</div></div>';
      }
      return '<div class="zu-stat-head"><div class="zu-stat-title' + (name ? " zu-tt-name" : "") + '">' + (icoHtml || "") + ttEsc(title) +
        (name || "") + '</div>' +
        ((scope || entryHtml) ? '<div class="zu-stat-scope">' + (scope ? ttEsc(scope) : "") + (entryHtml || "") + '</div>' : "") + '</div>';
    }
    /* 统计卡语义分组与视觉层级。
     * 仅四卡注入：挂在 statCompactStyle 的 tools 三元里，工具卡样式串逐字节不变。
     * 只写视觉属性（字号/底色/边框/内距/悬停底）；narrow/tiny 布局规则在
     * statResponsiveCore 内以更高特异性获胜，不受影响。规则选择器一律锚定卡变体
     * 或 zu-turn-/zu-krow- 自有类，不写裸 .zu-stat-*（三卡逐规则卫生断言）。
     * 总量突出，输入输出次之；规模、耗时与效率的标签和值优先同排，空间不足可换行。
     * 四卡共用范围、数字与交互均不变，tools 变体不注入这些规则。 */
    function statGroupCore(variant) {
      var V = '.zu-stat-tip--' + variant;
      var VL1 = '.zusage-tip-root.zu-light:has(' + V + ') ' + V;
      var VL2 = '.zusage-tip-root:has(' + V + '.zu-light) ' + V;
      var cb = (typeof ZU_TOKENS !== "undefined" && ZU_TOKENS && ZU_TOKENS.cache) || null;
      var cHighD = cb ? ('var(--zu-cache-high-d,' + cb.high.dark + ')') : 'var(--zu-cache-high-d,#40d19a)';
      var cGoodD = cb ? ('var(--zu-cache-good-d,' + cb.good.dark + ')') : 'var(--zu-cache-good-d,#d9ce76)';
      var cLowD = cb ? ('var(--zu-cache-low-d,' + cb.low.dark + ')') : 'var(--zu-cache-low-d,#f1b35c)';
      var cVlowD = cb ? ('var(--zu-cache-vlow-d,' + cb.vlow.dark + ')') : 'var(--zu-cache-vlow-d,#ed8b81)';
      var cHighL = cb ? ('var(--zu-cache-high-l,' + cb.high.light + ')') : 'var(--zu-cache-high-l,#166534)';
      var cGoodL = cb ? ('var(--zu-cache-good-l,' + cb.good.light + ')') : 'var(--zu-cache-good-l,#806000)';
      var cLowL = cb ? ('var(--zu-cache-low-l,' + cb.low.light + ')') : 'var(--zu-cache-low-l,#985209)';
      var cVlowL = cb ? ('var(--zu-cache-vlow-l,' + cb.vlow.light + ')') : 'var(--zu-cache-vlow-l,#a62b25)';
      /* Issue #862 主/子归属双色（同 cache 族挂载形态：深默认 + 浅覆盖） */
      var agc = (typeof ZU_TOKENS !== "undefined" && ZU_TOKENS && ZU_TOKENS.agent) || null;
      var cMainD = agc && agc.main ? ('var(--zu-ua-main-d,' + agc.main.dark + ')') : 'var(--zu-ua-main-d,#93a5ba)';
      var cChildD = agc && agc.child ? ('var(--zu-ua-child-d,' + agc.child.dark + ')') : 'var(--zu-ua-child-d,#a99bf0)';
      var cMainL = agc && agc.main ? ('var(--zu-ua-main-l,' + agc.main.light + ')') : 'var(--zu-ua-main-l,#71869e)';
      var cChildL = agc && agc.child ? ('var(--zu-ua-child-l,' + agc.child.light + ')') : 'var(--zu-ua-child-l,#7864c4)';
      var rankColors = [
        'var(--zu-ui-c-chart-3,var(--color-usage-chart-3,#7b5ce5))',
        'var(--zu-ui-c-chart-2,var(--color-usage-chart-2,#46bf72))',
        'var(--zu-ui-c-chart-1,var(--color-usage-chart-1,#4099ff))',
        'var(--zu-ui-c-chart-4,var(--color-usage-chart-4,#ff5c5c))',
        'var(--zu-ui-c-chart-5,var(--color-usage-chart-5,#ff8a30))',
        'var(--zu-ui-c-chart-6,var(--color-usage-chart-6,#42c8c8))'
      ];
      return '' +
        /* v715 紧凑基准：局部变量集中声明（控制 12px/辅助与轴 11px/Tab 高 24px，
         * 随宿主字号阶梯缩放）；容器外边距 12→6px 0、内边距 10→8px；Y 轴最小宽
         * 34px 在 zuChartGeometry。 */
        V + '{--zu-chart-font-control:calc(var(--ui-font-size,14px) - 2px);--zu-chart-font-aux:calc(var(--ui-font-size,14px) - 3px);--zu-chart-font-axis:calc(var(--ui-font-size,14px) - 3px);--zu-chart-tab-h:24px;container-type:inline-size}' +
        V + ' .zu-chart-section{margin:6px 0;padding:8px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));border-radius:10px;min-width:0}' +
        V + ' .zu-chart-freshness{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;font-size:var(--zu-chart-font-aux,calc(var(--ui-font-size,14px) - 3px));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}' +
        V + ' .zu-chart-fresh-info{flex:1 1 auto;min-width:0}' +
        V + ' .zu-chart-refresh{flex:none;font:inherit;color:inherit;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)));border:0;border-radius:5px;padding:4px 7px;cursor:pointer}' +
        /* v664：控件行不混行——换行只发生在组与组之间（组内 nowrap 不断行）；v715 单行
         * 三组：A 指标 + B 拆分靠左、spring 吃剩余空间、C 类型靠右，装不下按组换行 */
        V + ' .zu-chart-controls{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-bottom:10px}' +
        V + ' .zu-chart-spring{flex:1 1 12px;min-width:12px}' +
        V + ' .zu-chart-choices{display:inline-flex;flex-wrap:nowrap;flex:none;gap:1px;padding:1px;border-radius:8px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-chart-choices button{appearance:none;border:0;border-radius:6px;background:transparent;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font:inherit;font-size:var(--zu-chart-font-control,calc(var(--ui-font-size,14px) - 2px));padding:3px 6px;cursor:pointer;white-space:nowrap}' +
        V + ' .zu-chart-choices button[aria-pressed="true"]{background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));box-shadow:0 1px 3px var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)))}' +
        V + ' .zu-chart-choices button:disabled{opacity:.5;cursor:not-allowed}' +
        V + ' .zu-chart-choices button[data-zu-chart-mode]{display:inline-flex;align-items:center;justify-content:center}' +
        V + ' .zu-chart-section button:focus-visible{outline:2px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}' +
        V + ' .zu-chart-body{display:grid;grid-template-columns:minmax(0,3fr) minmax(150px,2fr);gap:14px;align-items:start}' +
        V + ' .zu-chart-plot{position:relative;min-width:0;overflow-x:auto}' +
        /* v715（P1）：画布此前无 font-size 规则——轴文本错误继承根字号；现钉在轴档，
         * 字族仍走继承的宿主字体栈（zuChartFont 读 computed fontFamily）。 */
        V + ' .zu-chart-svg{display:block;width:100%;min-width:280px;height:236px;font-size:var(--zu-chart-font-axis,calc(var(--ui-font-size,14px) - 3px))}' +
        /* ---------- v717 悬停气泡：脱离文档流 + 智能定位 ----------
         * 根因：v715 删时段操作区时把 .zu-chart-tooltip 的定位规则整行顶替掉，气泡掉回
         * 文档流、hover 撑高容器（布局抖动）。恢复 absolute 并升级：定位层挂
         * .zu-chart-plot-wrap（与 plot 的 overflow-x 滚动层分离，不再被裁切），
         * left/top 由 zuChartTooltipPlacement 纯函数钳制在可视边界内（不扩展滚动范围）；
         * 去 max-height/overflow 裁切（合计不再被裁）；pointer-events:none 不抢事件；
         * [hidden] 立即隐藏零动画。尺寸规格（14px 基准）：宽 ≤280、padding 10、
         * 圆角 8、日期 -1、指标标签 -3、明细 -2、合计基准加粗带分隔线、行距 4、列距 12。 */
        V + ' .zu-chart-plot-wrap{position:relative;min-width:0}' +
        V + ' .zu-chart-tooltip{position:absolute;top:0;left:0;z-index:6;box-sizing:border-box;width:max-content;max-width:min(280px,100%);padding:10px;border-radius:8px;background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b));color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));font-size:var(--zu-chart-font-control,calc(var(--ui-font-size,14px) - 2px));box-shadow:0 1px 4px var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.2)));pointer-events:none}' +
        V + ' .zu-chart-tooltip[hidden]{display:none}' +
        V + ' .zu-chart-tooltip-title{display:flex;justify-content:space-between;align-items:baseline;gap:12px;white-space:nowrap;margin-bottom:5px;font-size:calc(var(--ui-font-size,14px) - 1px)}' +
        V + ' .zu-chart-tooltip-title span{font-size:var(--zu-chart-font-aux,calc(var(--ui-font-size,14px) - 3px));font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}' +
        V + ' .zu-chart-tooltip .zu-chart-swatch{width:7px;height:7px}' +
        V + ' .zu-chart-tooltip-row + .zu-chart-tooltip-row{margin-top:4px}' +
        V + ' .zu-chart-tooltip-total{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)));margin-top:6px!important;padding-top:5px;font-size:var(--ui-font-size,14px)}' +
        V + ' .zu-chart-tooltip-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;white-space:nowrap}' +
        V + ' .zu-chart-tooltip-row span{overflow:hidden;text-overflow:ellipsis}' +
        V + ' .zu-chart-tooltip-row i{margin-right:5px}' +
        V + ' .zu-chart-other{background:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#adadad))}' +
        V + ' .zu-chart-ranks{min-width:0;max-height:236px;overflow-y:auto}' +
        V + ' .zu-chart-rank{display:block;width:100%;padding:6px 2px 14px;border:0;background:transparent;text-align:left;color:inherit;font:inherit;cursor:pointer}' +
        V + ' .zu-chart-rank:disabled{cursor:default}' +
        V + ' .zu-chart-rank:hover:not(:disabled){background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-chart-rank-head{display:flex;align-items:baseline;gap:6px;min-width:0}' +
        V + ' .zu-chart-rank-head b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}' +
        V + ' .zu-chart-rank-head strong{font-variant-numeric:tabular-nums;white-space:nowrap}' +
        V + ' .zu-chart-swatch{display:inline-block;flex:none;width:8px;height:8px;border-radius:2px}' +
        V + ' .zu-chart-track{display:block;height:4px;margin:5px 0;border-radius:2px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.2)))}' +
        V + ' .zu-chart-track i{display:block;height:100%;border-radius:inherit}' +
        V + ' .zu-chart-meta,' + V + ' .zu-chart-empty{font-size:var(--zu-chart-font-control,calc(var(--ui-font-size,14px) - 2px));color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}' +
        /* ---------- v716 Skeleton 加载体验 ----------
         * 结构化骨架：布局复用成功态盒模型（freshness/controls/body/plot/ranks），
         * 呼吸动画只挂三个区块容器（实例数 3，块本身静止），150ms 延迟内为静态骨架；
         * 按全局规则（站长 2026-12-18 裁定）不设减少动效降级。颜色全走已登记语义 Token
         * （surface-hover/border/tag-text/accent），无新增色字面量；字号走 v715 局部变量。 */
        V + ' .zu-chart-loading{position:relative;min-width:0}' +
        V + ' .zu-chart-loading .zu-chart-freshness,' + V + ' .zu-chart-loading .zu-chart-controls,' + V + ' .zu-chart-loading .zu-chart-body{animation:zu-chart-skl-pulse 1.65s ease-in-out 150ms infinite}' +
        V + ' .zu-chart-loading .zu-chart-controls{gap:5px}' +
        V + ' .zu-chart-loading .zu-chart-choices{gap:4px;padding:3px 5px}' +
        V + ' .zu-chart-skl{display:inline-block;height:10px;border-radius:4px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-chart-loading .zu-chart-choices .zu-chart-skl{height:13px}' +
        V + ' .zu-chart-loading .zu-chart-fresh-info .zu-chart-skl{height:8px}' +
        V + ' .zu-chart-skl-line{position:relative;display:block;height:0;border-top:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))}' +
        V + ' .zu-chart-skl-line::before{content:"";position:absolute;left:0;top:-6px;width:14px;height:4px;border-radius:2px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-chart-skl-plot{position:relative;display:flex;flex-direction:column;justify-content:space-between;height:236px;padding:4px 0 0}' +
        V + ' .zu-chart-skl-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:var(--zu-chart-font-aux,calc(var(--ui-font-size,14px) - 3px))}' +
        V + ' .zu-chart-skl-axis{display:flex;justify-content:space-between;padding:6px 20px 8px 20px}' +
        V + ' .zu-chart-skl-axis .zu-chart-skl{height:6px}' +
        V + ' .zu-chart-skl-rank{display:block;padding:6px 2px 7px}' +
        V + ' .zu-chart-skl-rank .zu-chart-skl{height:9px}' +
        V + ' .zu-chart-skl-rank .zu-chart-track{height:4px;margin:5px 0}' +
        V + ' .zu-chart-skl-rank .zu-chart-track i{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-chart-live{display:inline-flex;align-items:center;gap:4px;flex:none;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}' +
        V + ' .zu-chart-live .zu-ico{color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff));animation:zu-chart-skl-spin 0.9s linear infinite}' +
        V + ' .zu-chart-skl-status{position:absolute;top:0;right:0;font-size:var(--zu-chart-font-aux,calc(var(--ui-font-size,14px) - 3px))}' +
        V + ' .zu-chart-terminal{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:180px;padding:24px 8px;text-align:center;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));font-size:var(--zu-chart-font-aux,calc(var(--ui-font-size,14px) - 3px))}' +
        V + ' .zu-chart-terminal b{font-size:var(--zu-chart-font-control,calc(var(--ui-font-size,14px) - 2px));font-weight:600;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}' +
        V + ' .zu-chart-terminal .zu-chart-refresh{margin-top:6px;display:inline-flex;align-items:center;gap:4px}' +
        '@keyframes zu-chart-skl-pulse{0%,100%{opacity:.55}50%{opacity:1}}' +
        '@keyframes zu-chart-skl-spin{to{transform:rotate(360deg)}}' +
        [rankColors[2], rankColors[1], rankColors[0], rankColors[3], rankColors[4], rankColors[5]].map(function (c, i) { return V + ' .zu-chart-color-' + i + '{background:' + c + '}'; }).join('') +
        V + '[data-zu-mode="narrow"] .zu-chart-body,' + V + '[data-zu-mode="tiny"] .zu-chart-body{grid-template-columns:minmax(0,1fr)}' +
        /* 次级与效率行去底色；浅色双形态压过共享浅底规则。 */
        V + ' .zu-turn-kpis.zu-krow-scale,' + V + ' .zu-turn-kpis.zu-krow-timing,' + V + ' .zu-turn-kpis.zu-krow-efficiency{background:none!important;border-top:0!important;padding:2px 10px!important}' +
        '.zusage-tip-root.zu-light:has(' + V + ') ' + V + ' .zu-turn-kpis.zu-krow-scale,' +
        '.zusage-tip-root.zu-light:has(' + V + ') ' + V + ' .zu-turn-kpis.zu-krow-timing,' +
        '.zusage-tip-root.zu-light:has(' + V + ') ' + V + ' .zu-turn-kpis.zu-krow-efficiency,' +
        '.zusage-tip-root:has(' + V + '.zu-light) ' + V + ' .zu-turn-kpis.zu-krow-scale,' +
        '.zusage-tip-root:has(' + V + '.zu-light) ' + V + ' .zu-turn-kpis.zu-krow-timing,' +
        '.zusage-tip-root:has(' + V + '.zu-light) ' + V + ' .zu-turn-kpis.zu-krow-efficiency{background:none!important}' +
        /* 装饰图标和竖线不再重复；实际交互图标（费用问号、详情）不在此选择器内。 */
        V + ' .zu-turn-kpis .zu-stat-k .zu-kpi-ico{display:none!important}' +
        V + ' .zu-turn-kpis.zu-turn-kpis{column-gap:8px!important}' +
        '@media (min-width:376px){' + V + ':not([data-zu-mode="tiny"]):not([data-zu-mode="narrow"]) .zu-turn-kpis.zu-krow-efficiency{grid-template-columns:repeat(3,minmax(0,1fr))!important}}' +
        V + ' .zu-turn-kpis.zu-turn-kpis .zu-stat-kpi + .zu-stat-kpi{border-left:0!important;padding-left:0!important}' +
        V + ' :is(.zu-krow-scale,.zu-krow-timing,.zu-krow-efficiency) .zu-stat-kpi{display:flex!important;align-items:baseline!important;flex-wrap:wrap!important;column-gap:6px!important;row-gap:0!important}' +
        V + ' :is(.zu-krow-scale,.zu-krow-timing,.zu-krow-efficiency) .zu-stat-kpi .zu-stat-k{min-width:0!important;margin-bottom:0!important}' +
        V + ' :is(.zu-krow-scale,.zu-krow-timing,.zu-krow-efficiency) .zu-stat-kpi .zu-stat-v{min-width:0!important;margin-top:0!important;font-weight:600!important}' +
        /* 核心区：首格（总量）与 2/3 格（输入/输出）各自成组阶梯 */
        V + ' .zu-krow-total .zu-stat-kpi:first-child .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 9px)!important}' +
        V + ' .zu-krow-total .zu-stat-kpi:first-child .zu-stat-v.zu-turn-l1{font-size:calc(var(--ui-font-size,14px) + 5px)!important}' +
        V + ' .zu-krow-total .zu-stat-kpi:first-child .zu-stat-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) + 3px)!important}' +
        V + ' .zu-krow-total .zu-stat-kpi:nth-child(n+2) .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 3px)!important}' +
        V + ' .zu-krow-total .zu-stat-kpi:nth-child(n+2) .zu-stat-v.zu-turn-l1{font-size:calc(var(--ui-font-size,14px) + 2px)!important}' +
        V + ' .zu-krow-total .zu-stat-kpi:nth-child(n+2) .zu-stat-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) + 1px)!important}' +
        /* 次级数值接近正文大小；效率略高，但不盖过总量。 */
        V + ' .zu-turn-kpis.zu-krow-scale .zu-stat-v{font-size:var(--ui-font-size,14px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-scale .zu-stat-v.zu-turn-l1{font-size:var(--ui-font-size,14px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-scale .zu-stat-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) - 1px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-timing .zu-stat-v{font-size:var(--ui-font-size,14px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-timing .zu-stat-v.zu-turn-l1{font-size:var(--ui-font-size,14px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-timing .zu-stat-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) - 1px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-efficiency .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 2px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-efficiency .zu-stat-v.zu-turn-l1{font-size:calc(var(--ui-font-size,14px) + 1px)!important}' +
        V + ' .zu-turn-kpis.zu-krow-efficiency .zu-stat-v.zu-turn-l2{font-size:var(--ui-font-size,14px)!important}' +
        /* 标签 -2；副行 -3；页脚 -3（直接命中子元素，压过容器的 -4 档继承） */
        V + ' .zu-turn-kpis .zu-stat-kpi .zu-stat-k{font-size:calc(var(--ui-font-size,14px) - 2px)!important}' +
        V + ' .zu-stat-kpi .zu-stat-dsub{font-size:calc(var(--ui-font-size,14px) - 3px)!important}' +
        V + ' .zu-stat-time b,' + V + ' .zu-stat-time span{font-size:calc(var(--ui-font-size,14px) - 3px)!important}' +
        /* 命中率浅色兜底（旧类位保留兼容，新四档由下方 .zu-cache-* 承载） */
        VL1 + ' .zu-turn-kpis .zu-stat-k .hit,' +
        VL1 + ' .zu-turn-kpis .zu-stat-dsub .hit,' +
        VL2 + ' .zu-turn-kpis .zu-stat-k .hit,' +
        VL2 + ' .zu-turn-kpis .zu-stat-dsub .hit{color:' + cHighL + '!important;font-weight:600!important}' +
        /* 明细表：表头 -2（字重 500/标签色/对齐/等宽由 06 基础表规则已提供） */
        V + ' .zu-stat-table th,' + V + ' table.zu-pj-table th{font-size:calc(var(--ui-font-size,14px) - 2px)!important}' +
        /* 正文行：去 32px 帽、纵向 3px 内距（tiny 档既有规则特异性更高，不受扰） */
        V + ' .zu-stat-table tbody td,' + V + ' table.zu-pj-table tbody td{height:auto!important;padding-top:3px!important;padding-bottom:3px!important;border-top:0!important}' +
        /* 行悬停：语义悬停底（tools 卡同名规则不受影响） */
        V + ' .zu-stat-table tbody tr:hover,' + V + ' table.zu-pj-table tbody tr:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))!important}' +
        /* full 档项目明细表首列表宽百分比（35%，理想宽下约 255px）；compact/narrow/tiny
         * 档由变体帽与窄档规则接管（模式属性互斥，特异性各高一档）。
         * v670：模型明细改排行列表，旧模型表 32% 首列帽退役 */
        V + '[data-zu-mode="full"] table.zu-pj-table th:first-child,' + V + '[data-zu-mode="full"] table.zu-pj-table td:first-child{max-width:35%!important}' +
        /* 范围说明与工具注记为次级文本；构成条保留真实比例并减弱视觉权重。 */
        V + ' .zu-scale-note{font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;padding:0 2px!important}' +
        V + '[data-zu-mode="narrow"] .zu-scale-note,' + V + '[data-zu-mode="tiny"] .zu-scale-note{margin-top:-3px!important;padding:0!important;line-height:1.1!important}' +
        V + ' .zu-scope-note{margin:0 0 2px!important;padding:0 2px!important;line-height:1.4!important}' +
        V + ' .zu-detail-btn{background:none!important;border:0!important;padding:0!important;margin-left:5px!important;cursor:pointer!important;color:inherit!important;font:inherit!important;display:inline-flex!important;align-items:center!important;flex:none!important}' +
        V + ' .zu-detail-btn:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        V + ' .zu-detail-btn svg{display:block!important}' +
        /* v550：胶囊同时装文字与「详情」图标时按文字行盒垂直居中。原先行内按钮按文字基线对齐，图标中心比文字高 2.5px
         * （真机截图 + 无头探针实测，改后相差 <1px）。只注入四卡：骨架里的 .zu-stat-scope 字号行是全变体共用，不动 */
        V + ' .zu-stat-scope{display:inline-flex!important;align-items:center!important}' +
        V + ' .zu-scale-note [role="button"]{cursor:pointer!important}' +
        V + ' .zu-scale-note [role="button"]:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        V + ' .zu-stat-head{position:relative!important}' +
        V + ' .zu-stat-scope-wrap{display:inline-flex!important;align-items:center!important;gap:4px!important;flex:0 0 auto!important}' +
        V + ' .zu-scope-btn{appearance:none!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;background:transparent!important;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;border-radius:999px!important;padding:2px 9px!important;cursor:pointer!important;white-space:nowrap!important}' +
        V + ' .zu-scope-btn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))!important;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))!important}' +
        V + ' .zu-scope-btn:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        V + ' .zu-scope-pop{box-sizing:border-box!important;position:absolute!important;right:0!important;top:calc(100% + 4px)!important;max-width:100%!important;width:max-content!important;padding:7px 10px!important;border-radius:7px!important;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))!important;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:1.45!important;z-index:4!important;box-shadow:0 6px 14px var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.2)))!important;overflow-wrap:anywhere!important}' +
        V + ' .zu-comp-bar{height:3px!important;border-radius:3px!important;margin-top:3px!important;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;overflow:hidden!important}' +
        V + ' .zu-comp-fill{display:block!important;height:100%!important;border-radius:inherit!important}' +
        V + ' .zu-comp-bar.zu-comp-think .zu-comp-fill{background:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
        /* v711 四档缓存语义色（深/浅双挂载形态，对比度全宿主主题 ≥4.5:1，不复用速度十档） */
        V + ' .zu-cache-high{color:' + cHighD + '!important}' +
        V + ' .zu-cache-good{color:' + cGoodD + '!important}' +
        V + ' .zu-cache-low{color:' + cLowD + '!important}' +
        V + ' .zu-cache-vlow{color:' + cVlowD + '!important}' +
        V + ' .zu-cache-muted{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
        V + ' .zu-comp-fill.zu-cache-high{background:' + cHighD + '!important}' +
        V + ' .zu-comp-fill.zu-cache-good{background:' + cGoodD + '!important}' +
        V + ' .zu-comp-fill.zu-cache-low{background:' + cLowD + '!important}' +
        V + ' .zu-comp-fill.zu-cache-vlow{background:' + cVlowD + '!important}' +
        VL1 + ' .zu-cache-high,' + VL2 + ' .zu-cache-high{color:' + cHighL + '!important}' +
        VL1 + ' .zu-cache-good,' + VL2 + ' .zu-cache-good{color:' + cGoodL + '!important}' +
        VL1 + ' .zu-cache-low,' + VL2 + ' .zu-cache-low{color:' + cLowL + '!important}' +
        VL1 + ' .zu-cache-vlow,' + VL2 + ' .zu-cache-vlow{color:' + cVlowL + '!important}' +
        VL1 + ' .zu-comp-fill.zu-cache-high,' + VL2 + ' .zu-comp-fill.zu-cache-high{background:' + cHighL + '!important}' +
        VL1 + ' .zu-comp-fill.zu-cache-good,' + VL2 + ' .zu-comp-fill.zu-cache-good{background:' + cGoodL + '!important}' +
        VL1 + ' .zu-comp-fill.zu-cache-low,' + VL2 + ' .zu-comp-fill.zu-cache-low{background:' + cLowL + '!important}' +
        VL1 + ' .zu-comp-fill.zu-cache-vlow,' + VL2 + ' .zu-comp-fill.zu-cache-vlow{background:' + cVlowL + '!important}' +
        /* ---------- v922 方案 B（RaxBox-Tooltip-B-R2）：四卡主子三列摘要 + 紧凑明细
         * 浮层（supersede v711–v321 构成区：3px 轨+图例退役，改三列无边框摘要、
         * 4px 轨、四列 18px 行高表格、5px 双构成轨）。归属色只表达主/子分区（不与
         * 模型色/速度档/缓存档混用）；绝对定位浮层不挤高主卡（外框差 ≤1px）。 */
        V + ' .zu-ua-sum{min-width:0!important}' +
        V + ' .zu-ua-cols{display:grid!important;grid-template-columns:34% 33% 33%!important;align-items:start!important;padding:2px 10px 0!important;min-width:0!important}' +
        V + ' .zu-ua-col{min-width:0!important;display:flex!important;flex-direction:column!important;gap:2px!important}' +
        V + ' .zu-ua-k{display:flex!important;align-items:center!important;gap:6px!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:16px!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important;min-width:0!important;overflow:hidden!important}' +
        V + ' .zu-ua-pct{flex:none!important;font-weight:400!important;font-variant-numeric:tabular-nums!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
        V + ' .zu-ua-v{max-width:100%!important;font-size:calc(var(--ui-font-size,14px) + 8px)!important;line-height:1.18!important;font-weight:600!important;font-variant-numeric:tabular-nums!important;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}' +
        V + ' .zu-ua-col--total .zu-ua-v{font-weight:700!important}' +
        V + ' .zu-ua-v.zu-turn-l1{font-size:calc(var(--ui-font-size,14px) + 5px)!important}' +
        V + ' .zu-ua-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) + 3px)!important}' +
        V + ' .zu-ua-fee{display:flex!important;align-items:center!important;gap:4px!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:16px!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important;min-width:0!important;overflow:hidden!important}' +
        V + ' .zu-ua-fee b{font-weight:600!important;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important;font-variant-numeric:tabular-nums!important}' +
        V + ' .zu-ua-fee .tip-fxq{flex:none!important;align-self:center!important}' +
        V + ' .zu-ua-fee-warn{flex:none!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c))!important}' +
        V + ' .zu-ua-split{position:relative!important;display:flex!important;flex-direction:row!important;align-items:center!important;gap:8px!important;padding:8px 10px 2px!important;min-width:0!important}' +
        V + ' .zu-ua-track{display:flex!important;flex:1 1 auto!important;min-width:0!important;height:4px!important;border-radius:2px!important;overflow:hidden!important;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important}' +
        V + ' .zu-ua-seg{display:block!important;height:100%!important;min-width:0!important}' +
        V + ' .zu-ua-seg-main{background:' + cMainD + '!important}' +
        V + ' .zu-ua-seg-child{background:' + cChildD + '!important}' +
        VL1 + ' .zu-ua-seg-main,' + VL2 + ' .zu-ua-seg-main{background:' + cMainL + '!important}' +
        VL1 + ' .zu-ua-seg-child,' + VL2 + ' .zu-ua-seg-child{background:' + cChildL + '!important}' +
        V + ' .zu-ua-dot{width:8px!important;height:8px!important;border-radius:50%!important;display:inline-block!important;flex:none!important}' +
        V + ' .zu-ua-dot-main{background:' + cMainD + '!important}' +
        V + ' .zu-ua-dot-child{background:' + cChildD + '!important}' +
        VL1 + ' .zu-ua-dot-main,' + VL2 + ' .zu-ua-dot-main{background:' + cMainL + '!important}' +
        VL1 + ' .zu-ua-dot-child,' + VL2 + ' .zu-ua-dot-child{background:' + cChildL + '!important}' +
        /* 3.2 图表「代理归属」拆分专属色（HTML 图例/排行 swatch；画布走 uaSeriesColor） */
        V + ' .zu-ua-color-main{background:' + cMainD + '!important}' +
        V + ' .zu-ua-color-child{background:' + cChildD + '!important}' +
        V + ' .zu-ua-mixed{background:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
        VL1 + ' .zu-ua-color-main,' + VL2 + ' .zu-ua-color-main{background:' + cMainL + '!important}' +
        VL1 + ' .zu-ua-color-child,' + VL2 + ' .zu-ua-color-child{background:' + cChildL + '!important}' +
        V + ' .zu-ua-more{appearance:none!important;background:none!important;border:0!important;padding:2px 0!important;margin:0!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:' + cChildD + '!important;cursor:pointer!important;white-space:nowrap!important;flex:none!important}' +
        VL1 + ' .zu-ua-more,' + VL2 + ' .zu-ua-more{color:' + cChildL + '!important}' +
        V + ' .zu-ua-more::after{content:"›"!important;margin-left:2px!important}' +
        V + ' .zu-ua-more[aria-expanded="true"]::after{content:"˄"!important}' +
        V + ' .zu-ua-more:hover{text-decoration:underline!important}' +
        V + ' .zu-ua-more:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:2px!important;border-radius:3px!important}' +
        V + ' .zu-ua-pop{box-sizing:border-box!important;position:absolute!important;right:0!important;top:calc(100% + 4px)!important;width:min(400px,100%)!important;display:flex!important;flex-direction:column!important;min-height:0!important;padding:9px 12px!important;border-radius:8px!important;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))!important;color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:1.45!important;z-index:5!important;box-shadow:var(--zu-ui-sh-popover,0 10px 28px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3))!important}' +
        /* v922.1：关闭态浮层保持布局（display 不变、仅 visibility 隐藏）——打开时不再从
         * display:none 重建布局，定位可在 drawTip 尾预置；hidden 属性语义与无障碍表现不变 */
        V + ' .zu-ua-pop[hidden]{display:flex!important;visibility:hidden!important;pointer-events:none!important}' +
        V + ' .zu-ua-pop-h{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:8px!important;flex:none!important}' +
        V + ' .zu-ua-pop-t{flex:0 1 auto!important;min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;font-weight:600!important;font-size:calc(var(--ui-font-size,14px) - 1px)!important;margin:0!important}' +
        V + ' .zu-ua-pop-x{appearance:none!important;background:none!important;border:0!important;flex:none!important;min-width:24px!important;min-height:24px!important;padding:0!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) + 2px)!important;line-height:1!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;cursor:pointer!important}' +
        V + ' .zu-ua-pop-x:hover{color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa))!important}' +
        V + ' .zu-ua-pop-x:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important;border-radius:3px!important}' +
        V + ' .zu-ua-pop-body{overflow-y:auto!important;min-height:0!important}' +
        V + ' .zu-ua-pop-tb{border-collapse:collapse!important;width:100%!important;font-variant-numeric:tabular-nums!important}' +
        V + ' .zu-ua-pop-tb th{height:20px!important;padding:1px 6px!important;text-align:right!important;border:0!important;border-bottom:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:16px!important;font-weight:500!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important}' +
        V + ' .zu-ua-pop-tb td{padding:1px 6px!important;text-align:right!important;border:0!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;line-height:16px!important;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important;white-space:nowrap!important}' +
        V + ' .zu-ua-pop-tb .zu-ua-pl{text-align:left!important;padding-left:0!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;font-weight:400!important}' +
        V + ' .zu-ua-pop-tb .zu-ua-ph .zu-ua-dot{margin-right:4px!important;vertical-align:-1px!important}' +
        V + ' .zu-ua-pop-tb .zu-ua-pv{font-weight:600!important}' +
        V + ' .zu-ua-pop-tb .zu-ua-pt{font-weight:700!important}' +
        V + ' .zu-ua-pop-tb .zu-ua-psep td{height:4px!important;padding:0 6px!important;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;opacity:.7!important}' +
        V + ' .zu-ua-bars{margin-top:4px!important;min-width:0!important}' +
        V + ' .zu-ua-bar-row{display:flex!important;align-items:center!important;gap:8px!important;height:16px!important;margin-top:2px!important;min-width:0!important}' +
        V + ' .zu-ua-bar-l{flex:none!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;font-weight:400!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important}' +
        V + ' .zu-ua-pct-l,' + V + ' .zu-ua-pct-r{flex:none!important;min-width:48px!important;font-weight:400!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;font-variant-numeric:tabular-nums!important}' +
        V + ' .zu-ua-pct-l{text-align:right!important}' +
        V + ' .zu-ua-pct-r{text-align:left!important}' +
        V + ' .zu-ua-bar-t{position:relative!important;display:flex!important;flex:1 1 auto!important;min-width:0!important;height:5px!important;border-radius:2.5px!important;overflow:hidden!important;background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important}' +
        V + ' .zu-ua-io{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;column-gap:8px!important;padding:4px 10px 0!important;min-width:0!important}' +
        V + ' .zu-ua-pop-act{margin-top:7px!important;text-align:right!important;flex:none!important}' +
        V + ' .zu-ua-subopen{appearance:none!important;background:none!important;border:0!important;padding:2px 0!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:' + cChildD + '!important;cursor:pointer!important}' +
        VL1 + ' .zu-ua-subopen,' + VL2 + ' .zu-ua-subopen{color:' + cChildL + '!important}' +
        V + ' .zu-ua-subopen:hover{text-decoration:underline!important}' +
        V + ' .zu-ua-subopen:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:2px!important;border-radius:3px!important}' +
        /* 窄宽（容器查询，479 折/480 不折）：合计占首行整行、主子两列、KPI 2×2、
         * 浮层两端重复百分比隐藏（表格已承载占比）；与 data-zu-mode 四档正交 */
        '@container (max-width:479.98px){' +
          V + ' .zu-ua-cols{grid-template-columns:repeat(2,minmax(0,1fr))!important}' +
          V + ' .zu-ua-col--total{grid-column:1/-1!important}' +
          V + ' .zu-ua-k{white-space:normal!important;flex-wrap:wrap!important}' +
          V + ' .zu-ua-io{grid-template-columns:repeat(2,minmax(0,1fr))!important;row-gap:2px!important}' +
          V + ' .zu-ua-pct-l,' + V + ' .zu-ua-pct-r{display:none!important}' +
        '}' +
        V + ' .zu-ua-note{margin:4px 0 2px!important;padding:4px 8px!important;border-radius:5px!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;line-height:1.45!important;color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c))!important;background:var(--zu-ua-note-bg-d,rgba(211,168,76,.10))!important;overflow-wrap:anywhere!important}' +
        VL1 + ' .zu-ua-note,' + VL2 + ' .zu-ua-note{background:var(--zu-ua-note-bg-l,rgba(168,105,24,.10))!important}' +
        /* 中性注记（nosplit）：标签文字色、无底色；浅色双形态压过共享浅底规则 */
        V + ' .zu-ua-note.zu-ua-note-neutral,' +
        VL1 + ' .zu-ua-note.zu-ua-note-neutral,' + VL2 + ' .zu-ua-note.zu-ua-note-neutral{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;background:none!important}' +
        /* 双零无比例：轨道不渲染，按钮靠右（flex 行内 margin-left:auto 吃掉余量） */
        V + ' .zu-ua-split.zu-ua-trackless .zu-ua-more{margin-left:auto!important}' +
        V + ' .zu-ua-ioitem{min-width:0!important}' +
        V + ' .zu-c-tok .zu-tok-value{display:inline-flex!important;align-items:baseline!important;justify-content:flex-end!important;flex-wrap:wrap!important;column-gap:4px!important;min-width:0!important;max-width:100%!important}' +
        V + ' .zu-c-tok .zu-tok-share{font-size:calc(var(--ui-font-size,14px) - 3px)!important;font-weight:400!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important}' +
        V + ' .zu-pj-table .zu-pj-path{font-size:calc(var(--ui-font-size,14px) - 3px)!important;font-weight:400!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
        /* ---------- v670 模型排行（Magpie 风格）----------
         * 无表头/无边框/无嵌套卡片：标题行（模型排行 · N | 排序下拉+方向）+ 三层行
         * （名称与主指标 / 3px 身份色占比条 / 辅助统计）。颜色复用 .zu-chart-color-N
         * 身份色（上方已有定义）；不新增色字面量；字号走 --ui-font-size 阶梯。 */
        V + ' .zu-mr-head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0 0 2px;min-width:0}' +
        V + ' .zu-mr-title{font-size:var(--ui-font-size,14px);font-weight:600;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}' +
        V + ' .zu-mr-count{font-weight:400;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))}' +
        V + ' .zu-mr-tools{margin-left:auto;display:inline-flex;align-items:center;gap:4px;flex:0 1 auto;min-width:0;max-width:100%}' +
        V + ' .zu-mr-sort{appearance:none;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:inherit;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)));border:0;border-radius:5px;padding:2px 6px;cursor:pointer;min-width:0;max-width:min(130px,100%)}' +
        V + ' .zu-mr-dir{appearance:none;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1;color:inherit;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)));border:0;border-radius:5px;padding:3px 7px;cursor:pointer}' +
        V + ' .zu-mr-sort:focus-visible,' + V + ' .zu-mr-dir:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:1px}' +
        V + ' .zu-mr-row{padding:6px 2px 7px;border-radius:6px;min-width:0}' +
        V + ' .zu-mr-row[data-zu-rank-pick]{cursor:pointer}' +
        V + ' .zu-mr-row:hover,' + V + ' .zu-mr-row:focus-visible{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))}' +
        V + ' .zu-mr-row.on{background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))}' +
        V + ' .zu-mr-row:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff));outline-offset:-1px}' +
        V + ' .zu-mr-l1{display:flex;align-items:center;column-gap:6px;min-width:0}' +
        V + ' .zu-mr-dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block}' +
        V + ' .zu-mr-name{font-size:var(--ui-font-size,14px);font-weight:500;min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
        V + ' .zu-mr-val{margin-left:auto;flex:none;font-size:calc(var(--ui-font-size,14px) + 1px);font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}' +
        V + ' .zu-mr-bar{height:3px;border-radius:999px;margin:4px 2px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)));overflow:hidden}' +
        V + ' .zu-mr-fill{display:block;height:100%;border-radius:999px}' +
        V + ' .zu-mr-l2{display:flex;align-items:baseline;column-gap:8px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6));min-width:0}' +
        V + ' .zu-mr-l2 .zu-mr-r{margin-left:auto;text-align:right;white-space:nowrap;display:inline-flex;align-items:baseline;column-gap:4px}' +
        V + ' .zu-mr-l2 .tip-fxq{align-self:center}' +
        V + ' .zu-mr-more{display:block;margin:6px auto 0;background:none;border:0;color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff));font:inherit;font-size:var(--ui-font-size,14px);cursor:pointer;padding:4px 12px;border-radius:8px}' +
        V + ' .zu-mr-more:hover{text-decoration:underline}' +
        /* 窄档：辅助统计自然换行，数值/单位/金额完整优先 */
        V + '[data-zu-mode="narrow"] .zu-mr-l2,' + V + '[data-zu-mode="tiny"] .zu-mr-l2{flex-wrap:wrap;row-gap:1px}' +

        /* 可排序表头：指针态与键盘焦点态（无 z-index、无裸色字面量）；tiny 档表头隐藏
         * → 排序入口不可达是已知取舍，描边规则不波及 */
        V + ' [data-zu-sort]{cursor:pointer!important}' +
        V + ' [data-zu-sort]:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:-1px!important}' +
        /* ---------- v638 Inspector 3.0----------
         * 核心摘要/元信息/扩展区/分析壳。全部经语义 Token（回退位字面量），字号
         * calc(var(--ui-font-size,14px)±N)；只命中四卡变体作用域，tools/速度卡零波及。 */
        V + ' .zu-ins-core{display:grid!important;grid-template-columns:auto minmax(0,1fr)!important;column-gap:14px!important;align-items:center!important;padding:3px 10px 3px!important}' +
        V + ' .zu-ins-total{min-width:0!important}' +
        V + ' .zu-ins-tval{font-size:calc(var(--ui-font-size,14px) + 9px)!important;font-weight:700!important;line-height:1.12!important;font-variant-numeric:tabular-nums!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;max-width:220px!important}' +
        V + ' .zu-ins-tlabel{display:block!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;margin-top:0!important;white-space:nowrap!important}' +
        V + ' .zu-ins-kv{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;column-gap:14px!important;row-gap:2px!important;min-width:0!important}' +
        V + ' .zu-ins-kvitem{min-width:0!important}' +
        V + ' .zu-ins-kvrow{display:flex!important;align-items:baseline!important;justify-content:space-between!important;column-gap:8px!important;min-width:0!important}' +
        V + ' .zu-ins-k{flex:none!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important}' +
        V + ' .zu-ins-k .tip-fxq{align-self:center!important;margin-left:3px!important}' +
        V + ' .zu-ins-v{min-width:0!important;font-size:calc(var(--ui-font-size,14px) + 2px)!important;font-weight:600!important;font-variant-numeric:tabular-nums!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}' +
        V + ' .zu-ins-v small{font-size:calc(var(--ui-font-size,14px) - 2px)!important;font-weight:400!important}' +
        V + ' .zu-ins-v b{font-weight:700!important}' +
        V + ' .zu-ins-v.zu-turn-l1{font-size:var(--ui-font-size,14px)!important}' +
        V + ' .zu-ins-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) - 1px)!important}' +
        V + ' .zu-ins-kvsub{font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;margin-top:1px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}' +
        /* 元信息行（v711 3.1）：左侧原子活动摘要 + 右侧完整时间范围，无竖线无标签，宽够同行、窄屏自然换行 */
        V + ' .zu-ins-meta{display:flex!important;flex-wrap:wrap!important;align-items:baseline!important;gap:3px 10px!important;padding:2px 10px 2px!important;font-size:calc(var(--ui-font-size,14px) - 4px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;min-width:0!important}' +
        V + ' .zu-ins-activity{display:flex!important;flex-wrap:wrap!important;align-items:baseline!important;row-gap:2px!important;flex:0 1 auto!important;min-width:0!important;max-width:100%!important}' +
        V + ' .zu-ins-mp{white-space:normal!important;overflow-wrap:anywhere!important}' +
        V + ' .zu-ins-act-retry{color:' + cLowD + '!important}' +
        V + ' .zu-ins-act-error{color:' + cVlowD + '!important}' +
        V + ' .zu-ins-act-run{color:var(--zu-ui-c-success,var(--color-success,#46bf72))!important}' +
        VL1 + ' .zu-ins-act-retry,' + VL2 + ' .zu-ins-act-retry{color:' + cLowL + '!important}' +
        VL1 + ' .zu-ins-act-error,' + VL2 + ' .zu-ins-act-error{color:' + cVlowL + '!important}' +
        V + ' .zu-ins-range-time{margin-inline-start:auto!important;flex:0 0 auto!important;max-width:100%!important;text-align:right!important;font-variant-numeric:tabular-nums!important;white-space:normal!important;overflow-wrap:anywhere!important;user-select:text!important}' +
        V + ' .zu-ins-te{display:inline-block!important;max-width:100%!important;white-space:normal!important}' +
        /* 扩展区（v661.4 常驻 / v711 第 1 瓦片缓存命中率 +4px 700、第 2 瓦片缓存读取） */
        V + ' .zu-ins-ext{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;padding:7px 10px 3px!important;display:block!important}' +
        V + ' .zu-ext-grid{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;column-gap:14px!important;row-gap:10px!important;min-width:0!important}' +
        V + ' .zu-ext-tile{min-width:0!important}' +
        V + ' .zu-ext-hit:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:2px!important;border-radius:4px!important}' +
        V + ' .zu-ext-tl{font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}' +
        V + ' .zu-ext-tv{font-size:calc(var(--ui-font-size,14px) + 1px)!important;font-weight:600!important;font-variant-numeric:tabular-nums!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important;margin-top:1px!important}' +
        V + ' .zu-ext-hit .zu-ext-tv{font-size:calc(var(--ui-font-size,14px) + 4px)!important;font-weight:700!important}' +
        V + ' .zu-ext-see .zu-ext-tv{font-size:calc(var(--ui-font-size,14px) - 2px)!important;font-weight:400!important}' +
        V + ' .zu-ext-see .zu-ext-see-v{color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;cursor:pointer!important}' +
        V + ' .zu-ext-see .zu-ext-see-v[aria-disabled="true"]{color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;cursor:default!important}' +
        V + ' .zu-ext-see .zu-ext-see-v:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        /* 分析壳：区头 + 分段 + 视图体。v676 无边框；v711 右侧计数与静态趋势不可用说明 */
        V + ' .zu-ana{border:0!important;border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.25)))!important;border-radius:0!important;margin:5px 0 0!important;padding:6px 10px 4px!important;min-width:0!important}' +
        V + ' .zu-ana-head{display:flex!important;align-items:center!important;flex-wrap:wrap!important;gap:4px 8px!important;margin-bottom:5px!important;min-width:0!important}' +
        V + ' .zu-ana-tabs{display:inline-flex!important;flex-wrap:wrap!important;gap:2px!important;padding:2px!important;border-radius:8px!important;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))!important;margin-right:auto!important}' +
        V + ' .zu-ana-single-title{font-size:calc(var(--ui-font-size,14px) - 1px)!important;font-weight:600!important;margin-right:auto!important}' +
        V + ' .zu-ana-count,' + V + ' .zu-ana-unavail{font-size:calc(var(--ui-font-size,14px) - 2px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;margin-left:auto!important}' +
        V + ' .zu-ana-tab{appearance:none!important;border:0!important;border-radius:6px!important;background:transparent!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;display:inline-flex!important;align-items:center!important;min-height:var(--zu-chart-tab-h,24px)!important;box-sizing:border-box!important;padding:1px 9px!important;cursor:pointer!important;white-space:nowrap!important}' +
        V + ' .zu-ana-tab.on{background:var(--zu-ui-c-surface-alt,var(--color-popover,#2b2b2b))!important;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important;box-shadow:0 1px 3px var(--zu-ui-c-border,var(--color-border,rgba(0,0,0,.1)))!important}' +
        V + ' .zu-ana-tab:disabled{opacity:.5!important;cursor:not-allowed!important}' +
        V + ' .zu-ana-tab:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        /* 今日卡趋势入口强调（02 规格矩阵：今日=趋势入口强调） */
        V + ' .zu-ana--today .zu-ana-tab[data-zu-ana-view="trend"]{color:var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important}' +
        V + ' .zu-ana--today .zu-ana-tab[data-zu-ana-view="trend"].on{color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important}' +
        /* 密度排版微调（v711：三档密度仅改变间距与默认切片数，不隐藏任何指标或分析能力） */
        V + '[data-zu-density="compact"] .zu-ins-ext{padding:5px 10px 2px!important}' +
        V + '[data-zu-density="compact"] .zu-ext-grid{row-gap:6px!important}' +
        V + '[data-zu-density="compact"] .zu-ana{padding:4px 10px 2px!important;margin-top:3px!important}' +
        V + '[data-zu-density="detail"] .zu-ins-ext{padding:9px 10px 5px!important}' +
        V + '[data-zu-density="detail"] .zu-ext-grid{row-gap:12px!important}' +
        V + '[data-zu-density="detail"] .zu-ana{padding:8px 10px 6px!important;margin-top:6px!important}' +
        V + ' .zu-ana-detail{min-width:0!important}' +
        V + ' .zu-ana .zu-pj-mhead{margin:0 0 2px!important}' +
        V + ' .zu-pj-mnote{cursor:pointer!important}' +
        V + ' .zu-pj-mnote:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        /* v641 选中 chips 行（D04）：选中时段/分组 + 显式查看请求 */
        V + ' .zu-chart-sel{display:flex!important;flex-wrap:wrap!important;align-items:center!important;gap:6px!important;margin:2px 0 8px!important;min-width:0!important}' +
        V + ' .zu-chart-sel-chip{display:inline-flex!important;align-items:center!important;gap:4px!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))!important;border-radius:6px!important;padding:3px 4px 3px 8px!important;min-width:0!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}' +
        V + ' .zu-chart-sel-chip button{appearance:none!important;border:0!important;background:transparent!important;color:inherit!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 1px)!important;cursor:pointer!important;padding:0 3px!important}' +
        V + ' .zu-chart-sel-chip button:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        V + ' .zu-chart-sel > button{appearance:none!important;border:0!important;border-radius:6px!important;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))!important;color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))!important;font:inherit!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important;padding:3px 9px!important;cursor:pointer!important;white-space:nowrap!important}' +
        V + ' .zu-chart-sel > button[data-zu-chart-drill]{background:var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;color:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))!important;font-weight:600!important}' +
        V + ' .zu-chart-sel > button:disabled{opacity:.5!important;cursor:not-allowed!important}' +
        V + ' .zu-chart-sel > button:focus-visible{outline:1px solid var(--zu-ui-c-accent,var(--color-brand,#a3cfff))!important;outline-offset:1px!important}' +
        V + ' .zu-chart-rank[aria-pressed="true"]{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(128,128,128,.12)))!important}' +
        /* 窄档响应式：核心摘要纵排，键值保持两列 */
        V + '[data-zu-mode="narrow"] .zu-ins-core,' + V + '[data-zu-mode="tiny"] .zu-ins-core{grid-template-columns:minmax(0,1fr)!important;row-gap:4px!important}' +
        V + '[data-zu-mode="narrow"] .zu-ins-tval,' + V + '[data-zu-mode="tiny"] .zu-ins-tval{max-width:none!important}' +
        V + '[data-zu-mode="tiny"] .zu-ins-kv{column-gap:10px!important}' +
        V + '[data-zu-mode="tiny"] .zu-ins-range-time{flex-basis:100%!important}' +
        /* v661.4 瓦片栅格窄档降 2 列（4 列在窄卡会截断数值） */
        V + '[data-zu-mode="narrow"] .zu-ext-grid,' + V + '[data-zu-mode="tiny"] .zu-ext-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}' +
        '@media (max-width:375px){' + V + ' .zu-ins-core{grid-template-columns:minmax(0,1fr)!important;row-gap:4px!important}' + V + ' .zu-ins-range-time{flex-basis:100%!important}' + V + ' .zu-ext-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important}}';
    }
    /* v300：本轮/会话累计共用紧凑布局作用域 CSS——同一份规则按卡变体替换 :has 作用域类；
     * 渲染串内联（速度卡同款先例），随内容存在、签名幂等重建不叠加 */
    function statCompactStyle(variant) {
      /* v412 宽度按 STAT_TIP_W 取每卡理想宽；.tbody 滚动条从隐藏改可见细条——隐藏滚动
       * 条的内滚区在低高度窗口等于「内容被裁切且无法访问」。
       * tools 卡不在响应式范围：无 zu-c-*、zu-md-sub、zu-krow-total 消费，不注入共享核心。 */
      var w = statTipWidth(variant);
      return '<style>' + (variant === "tools" ? "" : statResponsiveCore() + statGroupCore(variant)) +

          '.zusage-tip-root:has(.zu-stat-tip--' + variant + '){width:min(' + w + 'px,calc(100vw - 16px))!important;max-width:min(' + w + 'px,calc(100vw - 16px))!important;max-height:calc(100vh - 24px)!important;box-sizing:border-box!important;overflow:hidden!important}' +
          /* v303.1 五卡 padding 统一：内容边距只吃根 .tip 的 10px 13px（与速度卡一致），
           * .tbody 不再叠第二层（此前 9px 12px 叠加成 19/25 双层，与速度卡不一致） */
          /* v664：.tbody 内滚帽=calc(100vh - 36px)——v331 项目卡特例推广到全部统计卡变体
           * （12-07 用户规格「不超过窗口高度不出滚动条」）：压过 06 基础规则的 60vh 帽，
           * 上限=根帽 100vh-24 扣根纵向可达 chrome（上边框1+上内距10+下边框1 → 36px；
           * 下内距10 在 overflow 裁切窗 padding box 内不占预算），内容不超窗完整展示
           * （无内滚）、页脚可达；超窗仍由根 max-height 封顶转表体内滚 */
          '.zusage-tip-root:has(.zu-stat-tip--' + variant + ') .tbody{box-sizing:border-box!important;max-height:calc(100vh - 36px)!important;overflow-y:auto!important;scrollbar-gutter:auto!important;scrollbar-width:thin!important;padding:0!important}' +
      '.zusage-tip-root:has(.zu-stat-tip--' + variant + ') .tbody::-webkit-scrollbar{width:8px!important;height:8px!important}' +
      '.zusage-tip-root:has(.zu-stat-tip--' + variant + ') .tbody::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.45)))!important;border-radius:4px!important}' +
          '' + '.zu-stat-tip--' + variant + '{box-sizing:border-box!important;display:flex!important;flex-direction:column!important;gap:3px!important;min-height:0!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-head{margin:0!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-title{font-size:calc(var(--ui-font-size,14px) + 3px)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-scope{font-size:calc(var(--ui-font-size,14px) - 3px)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis{display:grid!important;grid-template-columns:repeat(3,1fr)!important;background:rgba(255,255,255,.06)!important;border-radius:8px!important;padding:4px 10px!important;box-sizing:border-box!important}' +
          /* 浅色主题：深色叠加（--color-popover 在宿主恰好等于 tip 本底，不能用变量） */
          '.zusage-tip-root.zu-light:has(.zu-stat-tip--' + variant + ') .zu-turn-kpis,.zusage-tip-root:has(.zu-stat-tip--' + variant + '.zu-light) .zu-turn-kpis{background:rgba(0,0,0,.045)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis .zu-stat-kpi + .zu-stat-kpi{border-left:1px solid var(--color-popover-border,rgba(255,255,255,.12))!important;padding-left:10px!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-kpi .zu-stat-k{display:flex!important;align-items:baseline!important;flex-wrap:wrap!important;gap:0 6px!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;font-weight:400!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important;margin-bottom:2px!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-k .zu-kpi-label{white-space:nowrap!important;flex:none!important}' +
      '' + '.zu-stat-tip--' + variant + ' .zu-stat-k .hit{font-size:calc(var(--ui-font-size,14px) - 3px)!important;font-weight:600!important;color:#4ade80!important;white-space:nowrap!important}' +
      '' + '.zu-stat-tip--' + variant + ' .zu-stat-k .tip-fxq{align-self:center!important;vertical-align:initial!important;margin-left:4px!important}' +
      
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-kpi .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 6px)!important;line-height:1.08!important;font-variant-numeric:tabular-nums!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}' +
          /* v533：四卡耗时行字号已由下方分组样式函数（zu-krow-timing 组规则，特异性更高）接管；本行保留
           * 是为 tools 变体样式串与 v530 逐字节不变（tools 卡无 --mid/.zu-stat-v 元素，对其是空操作） */
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis--mid .zu-stat-v{font-size:calc(var(--ui-font-size,14px) + 5px)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-v.zu-turn-l1{font-size:calc(var(--ui-font-size,14px) + 3px)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-v.zu-turn-l2{font-size:calc(var(--ui-font-size,14px) + 1px)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis--duo{grid-template-columns:repeat(2,1fr)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis--duo .zu-stat-kpi:only-child{grid-column:1/-1!important}' +
          /* v338 用户规格：全部项目模式第四行三格（项目数量|速度|费用） */
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-kpis--trio{grid-template-columns:repeat(3,1fr)!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-dsub{font-size:calc(var(--ui-font-size,14px) - 4px)!important;margin-top:1px!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-pj-mhead{margin:0!important}' +
          /* v670：.zu-pj-mtitle 规则退役（模型明细标题行不再产出） */
          '' + '.zu-stat-tip--' + variant + ' .zu-pj-morder{display:block!important;font-size:calc(var(--ui-font-size,14px) - 3px)!important;color:var(--zu-ui-c-tooltip-tag-text,var(--color-tooltip-tag-foreground,#a6a6a6))!important}' +
          '.zu-turn-sep{font-style:normal!important;opacity:.6!important;margin:0 3px!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models .zu-stat-table{margin:0!important}' +
          /* v670：旧模型表首列 100px 帽随模型表退役（.zu-turn-models 滚动规则保留给 tools 卡工具表） */
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models th{padding:1px 3px!important;white-space:nowrap!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models td{padding:2px 3px!important;white-space:nowrap!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models{flex:1 1 auto!important;min-height:0!important;overflow:auto!important;scrollbar-width:thin!important}' +
          /* scrollbar-width 需 Chromium 121+：旧宿主回退 ::-webkit-scrollbar 窄条，避免 Windows
           * 经典亮灰立体滚动条（约 17px）挤占表格；新 Chromium 设 scrollbar-width 后忽略
           * webkit 伪元素，双写无冲突 */
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models::-webkit-scrollbar{width:8px!important;height:8px!important}' +
          '' + '.zu-stat-tip--' + variant + ' .zu-turn-models::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(128,128,128,.45)))!important;border-radius:4px!important}' +
          (variant === "tools"
            ? '' + '.zu-stat-tip--' + variant + ' .zu-stat-time{margin-top:auto!important;padding-top:5px!important;border-top:1px solid var(--color-popover-border,rgba(255,255,255,.12))!important;font-size:calc(var(--ui-font-size,14px) - 4px)!important}' +
              '' + '.zu-stat-tip--' + variant + ' .zu-stat-time span{font-variant-numeric:tabular-nums!important}'
            : "") +
          /* v301.1 图标规则三卡共享：flex baseline 标签行内图标 align-self:center
           * （SVG 基线=底缘，随 baseline 会沉到行下缘），文字/徽标基线关系不变 */
          '' + '.zu-stat-tip--' + variant + ' .zu-stat-k .zu-kpi-ico{flex:none!important;width:16px!important;height:16px!important;opacity:.85!important;align-self:center!important;vertical-align:initial!important}' +
          (variant === "today"
            ? /* v301 今日卡专属：缓存命中率副行柔和绿（输入格 dsub）；行内单格
               * （耗时字段缺失/费用关）占满整行不留空卡 */
              '.zu-stat-tip--today .zu-stat-dsub .hit{color:#4ade80!important;font-weight:600!important}' +
              '.zu-stat-tip--today .zu-turn-kpis .zu-stat-kpi:only-child{grid-column:1/-1!important}'
            : "") +
          (variant === "tools"
            ? /* v304 工具卡专属：表格定宽四列（名 43/次 18/耗时 25/错 14），长名省略
               * （title 全文），sticky 表头（区内滚表头恒可见），行 hover 轻提亮 */
              '.zusage-tip-root:has(.zu-stat-tip--tools) .zu-stat-title{display:flex!important;align-items:center!important;gap:8px!important}' +
              '.zu-stat-tip--tools .zu-stat-title .zu-kpi-ico{opacity:.9!important}' +
              '.zu-stat-tip--tools .zu-stat-table{table-layout:fixed!important;width:100%!important}' +
              '.zu-stat-tip--tools .zu-stat-table th:first-child,.zu-stat-tip--tools .zu-stat-table td:first-child{width:43%!important}' +
              '.zu-stat-tip--tools .zu-stat-table td.zu-pj-mname{overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important;max-width:none!important}' +
              '.zu-stat-tip--tools .zu-stat-table thead th{position:sticky!important;top:0!important;background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#171717))!important;z-index:1!important}' +
              '.zu-stat-tip--tools .zu-stat-table tbody tr:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)))!important}' +
              '.zusage-tip-root.zu-light:has(.zu-stat-tip--tools) .zu-stat-table thead th{background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#f7f7f7))!important}'
            : "") +
          (variant === "project"
            ? /* v303 项目卡专属：旧分区 margin 交给 flex gap；模型表为 840px 宽卡设计，
               * v303-v386 曾压 450px 内距（v412 起理想宽 760，收紧值留作窄档兜底）；
               * 名称列上限同步收窄；展开按钮压缩 */
              '.zu-stat-tip--project .zu-pj-head{margin-bottom:0!important}' +
              '.zu-stat-tip--project .zu-pj-table th{padding:1px 3px 4px!important;white-space:nowrap!important}' +
              '.zu-stat-tip--project .zu-pj-table td{padding:3px!important;height:auto!important}' +
              '.zu-stat-tip--project .zu-pj-table td:first-child{max-width:150px!important}' +
              '.zu-stat-tip--project .zu-pj-more{margin:6px auto 0!important;padding:2px 10px!important;font-size:calc(var(--ui-font-size,14px) - 2px)!important}' +
              /* v373：项目名与大字标题垂直居中——v290–v304 遗留 baseline!important 把项目名中心
               * 拖低 ~1.7px（CDP 量测，同 v372 会话名根因），用户规格统一要求标题+名称居中；
               * ellipsis/shrink 链不变，仅改对齐方式 */
              '.zu-stat-tip--project .zu-pj-title{display:flex!important;align-items:center!important;white-space:nowrap!important;min-width:0!important}' +
              /* v331 项目卡的 36px 表体帽自 v664 起由上方五变体共享规则承载，此处不再单列 */
              '.zu-stat-tip--project .zu-pj-pname{overflow:hidden!important;text-overflow:ellipsis!important;flex:0 1 auto!important;min-width:0!important}'
            : "") +
          '</style>';
    }
    /* v303 提升到模块级：项目卡 buildProjectTipHTML（html() 外）也按长度取值分桶 */
    function turnVBkt(txt) {
      var n = (txt || "").length;
      return n > 14 ? " zu-turn-l2" : n > 10 ? " zu-turn-l1" : "";
    }
    function statKpi(k, vHtml, extraCls, sub, bar) {
      /* v299：第四参 sub=KPI 辅助行 HTML（含思考挂到输出格下，不占第四列）；
       * v299.1：extraCls 改挂 .zu-stat-v（长度分桶缩字锚在值元素上，此前挂外层
       * div 导致分桶 CSS 永不命中）；既有其它调用点均 ≤2 参，行为不变。
       * v412：值节点补 title 完整值兜底（缩字/降列后仍可能省略号截断，任何模式
       * 悬停可达完整值；标签剥除+实体还原后再 escAttr，避免双重转义）。
       * v534：第五参 bar=构成条 HTML（statCompBar 产出，§4；门控不成立为空串）。 */
      if (zuDensity() === "compact") sub = "";   // v535：紧凑档隐藏输入/输出副行
      var plain = String(vHtml == null ? "" : vHtml).replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
      return '<div class="zu-stat-kpi"><div class="zu-stat-k">' + k + '</div><div class="zu-stat-v' + (extraCls ? " " + extraCls : "") + '"' +
        (plain ? ' title="' + escAttr(plain) + '"' : "") + '>' + vHtml + '</div>' +
        (sub ? '<div class="zu-stat-dsub">' + sub + '</div>' : "") + (bar || "") + '</div>';
    }
    function statDetail(k, dv, sub) {
      return '<div class="zu-pj-detail"><div class="zu-pj-k">' + ttEsc(k) + '</div><div class="zu-stat-dv">' + ttEsc(dv) + '</div>' +
        (sub ? '<div class="zu-stat-dsub">' + sub + '</div>' : '<div class="zu-stat-dsub"></div>') + '</div>';
    }
    function statTime(started, ended) {
      return '<div class="zu-pj-time"><b>' + ttEsc(L("时间范围", "Time span")) + '</b><span>' +
        (started ? fmtStartS(started) : "—") + " — " + (ended ? fmtStartS(ended) : "—") + '</span></div>';
    }
    /* v375 模型明细「平均速度」单元格值：快照逐模型 avg_tps（Σ有效输出÷Σ有效窗口，与
     * 同卡 KPI 同口径），toFixed(1) + t/s；非 number/非有限/≤0 显 —（不显假 0、不冒用范围级
     * avg_tps）。返回纯文本（ttEsc 由调用方套）；v660 起调用方按 tpsBand 十档包 span
     * 取色（与速度 chip 同一档位表），本函数仍只出文本。 */
    function modelTpsText(m1) {
      var v = m1 && m1.avg_tps;
      return (typeof v === "number" && isFinite(v) && v > 0) ? v.toFixed(1) + " t/s" : "—";
    }
    function statTable(headers, rowsHtml) {
      return '<table class="zu-stat-table"><thead><tr>' + headers.map(function (h) { return '<th>' + ttEsc(h) + '</th>'; }).join("") + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>';
    }
    /* ---------- v711 Usage Inspector 3.1 统一缓存命中率 / 时间区间 / 活动摘要 ---------- */
    var CACHE_BAND_META = {
      high: { cls: "zu-cache-high", min: 0.9 },
      good: { cls: "zu-cache-good", min: 0.7 },
      low: { cls: "zu-cache-low", min: 0.4 },
      "very-low": { cls: "zu-cache-vlow", min: 0 }
    };
    function statCacheBandOf(ratio) {
      if (ratio >= 0.9) return "high";
      if (ratio >= 0.7) return "good";
      if (ratio >= 0.4) return "low";
      return "very-low";
    }
    /* 统一缓存命中率纯函数（contracts/contract.json & 03_DATA_AND_STATE.md §1）：
     * 仅接受有限非负数字且 input>0, read<=input；拒绝字符串/NaN/Infinity/负数；
     * 0 有效，null/undefined 未知，input=0 且 read=0 不适用，input=0 且 read>0 非法；
     * 四档按 raw ratio 比较，展示精度不跨档、不把正值舍成 0%、不把非满值舍成 100%。 */
    function statCacheEval(input, read) {
      if (input == null || read == null) {
        return { state: "unknown", ratio: null, display: "—", band: null, cls: "zu-cache-muted", reason: "missing" };
      }
      if (typeof input !== "number" || typeof read !== "number" || !isFinite(input) || !isFinite(read) ||
          input < 0 || read < 0 || read > input) {
        return { state: "invalid", ratio: null, display: "—", band: null, cls: "zu-cache-muted", reason: "invalid" };
      }
      if (input === 0) {
        return { state: "not_applicable", ratio: null, display: "—", band: null, cls: "zu-cache-muted", reason: "zero_input" };
      }
      var ratio = read / input;
      var band = statCacheBandOf(ratio);
      var pct = ratio * 100;
      var rounded = Math.round(pct);
      var display;
      if ((ratio > 0 && rounded === 0) || (ratio < 1 && rounded === 100) ||
          statCacheBandOf(rounded / 100) !== band) {
        /* v712（用户裁决「展示实际」）：正值不显 0、非满值不显 100、进位不跨档——
         * 一律改用两位小数实际值（向下截断：d2 ∈ [档下界, pct]，永不跨档）；
         * pct<0.005 的极端极小值向上取整到 0.01%（仍 very-low 不跨）。
         * hover title 恒有精确比率与两个原始数值。 */
        var p2 = Math.round(pct * 1e10) / 1e10;   // 浮点归一：3999/10000*100 在 IEEE754 里是 39.9899…，先恢复数学真值
        var scaled = Math.round(p2 * 10000);      // 4 位十进制整数（整数路径截断，floor 浮点往返本身有损：69.99→69.98 实测）
        var d2 = Math.floor(scaled / 100) / 100;
        display = (d2 > 0 ? d2 : Math.ceil(scaled / 100) / 100).toFixed(2) + "%";
      }
      else display = rounded + "%";
      return { state: "valid", ratio: ratio, display: display, band: band, cls: CACHE_BAND_META[band].cls, reason: null };
    }
    /* 统计时间区间纯函数（03_DATA_AND_STATE.md §3）：
     * 复用既有 zuStampValid（本地 24h 秒精度 YYYY-MM-DD HH:mm:ss），绝不用 Date.now() 补填；
     * 逆序或非法时间戳显不可用并记诊断，单缺显对应端 + 无障碍缺失说明，双缺显 —。 */
    function statIntervalOf(startMs, endMs, scopeKind) {
      var hasS = startMs !== undefined && startMs !== null && startMs !== 0 && startMs !== "";
      var hasE = endMs !== undefined && endMs !== null && endMs !== 0 && endMs !== "";
      var validNum = function (v) { return typeof v === "number" && isFinite(v) && v > 0; };
      var sStr = hasS ? (validNum(startMs) ? zuStampValid(startMs) : null) : "";
      var eStr = hasE ? (validNum(endMs) ? zuStampValid(endMs) : null) : "";
      if ((hasS && !sStr) || (hasE && !eStr)) {
        try { if (typeof FATAL !== "undefined" && FATAL) FATAL.statTimeInvalid = (scopeKind || "stat") + ":invalid"; } catch (_) { }
        return { state: "invalid", reason: "invalid_endpoint", html: "—", ariaLabel: L("统计时间不可用（非法时间戳）", "Time range unavailable (invalid timestamp)") };
      }
      if (sStr && eStr && endMs < startMs) {
        try { if (typeof FATAL !== "undefined" && FATAL) FATAL.statTimeInvalid = (scopeKind || "stat") + ":reversed"; } catch (_) { }
        return { state: "invalid", reason: "reversed", html: "—", ariaLabel: L("统计时间不可用（起止时间逆序）", "Time range unavailable (reversed range)") };
      }
      if (sStr && eStr) {
        return {
          state: "valid", reason: null, start: sStr, end: eStr,
          html: '<span class="zu-ins-te">' + ttEsc(sStr) + '</span> — <span class="zu-ins-te">' + ttEsc(eStr) + '</span>',
          ariaLabel: L("统计时间范围：" + sStr + " 至 " + eStr, "Stats time range: " + sStr + " to " + eStr)
        };
      }
      if (sStr) {
        return {
          state: "partial", reason: "missing_end", start: sStr, end: null,
          html: '<span class="zu-ins-te">' + ttEsc(sStr) + '</span> — —',
          ariaLabel: L("统计时间范围：" + sStr + " 起，结束时间缺失", "Stats time range: from " + sStr + ", end time missing")
        };
      }
      if (eStr) {
        return {
          state: "partial", reason: "missing_start", start: null, end: eStr,
          html: '— — <span class="zu-ins-te">' + ttEsc(eStr) + '</span>',
          ariaLabel: L("统计时间范围：开始时间缺失，至 " + eStr, "Stats time range: start time missing, to " + eStr)
        };
      }
      return { state: "missing", reason: "missing_both", html: "—", ariaLabel: L("统计时间范围不可用", "Stats time range unavailable") };
    }
    /* 活动摘要构建器（02_UI_SPEC §2/§4 & 03_DATA_AND_STATE §2）：
     * 产出 { itemsHtml, represented, interval }；仅进入 represented 的字段在 statExtGroups 中去重。 */
    function statActivityBuild(kind, x, opts) {
      x = x || {};
      opts = opts || {};
      var items = [];
      var rep = {};
      var isNonNeg = function (v) { return typeof v === "number" && isFinite(v) && v >= 0; };
      var isPos = function (v) { return typeof v === "number" && isFinite(v) && v > 0; };
      var pushItem = function (text, cls, title) {
        items.push('<span class="zu-ins-mp' + (cls ? " " + cls : "") + '"' + (title ? ' title="' + escAttr(title) + '"' : "") + '>' + ttEsc(text) + '</span>');
      };
      /* v922：三列摘要的 KPI 行已含请求，活动摘要不再重复（opts.skipRequests） */
      if (!opts.skipRequests && isNonNeg(x.requests)) pushItem(countFmt(x.requests) + L(" 次请求", " requests"));
      if (kind === "session" && isNonNeg(x.turns)) pushItem(countFmt(x.turns) + L(" 轮对话", " turns"));
      else if ((kind === "today" || kind === "project" || kind === "all_projects") && isNonNeg(x.turns)) pushItem(countFmt(x.turns) + L(" 轮请求", " turns"));
      if (kind === "today" && isNonNeg(x.sessions)) pushItem(countFmt(x.sessions) + L(" 个活跃会话", " active sessions"));
      else if ((kind === "project" || kind === "all_projects") && isNonNeg(x.sessions)) pushItem(countFmt(x.sessions) + L(" 个会话", " sessions"));
      if (kind === "all_projects") {
        var pCount = isNonNeg(x.projects_total) ? x.projects_total : (!x.projects_truncated && Array.isArray(x.projects) ? x.projects.length : null);
        if (pCount !== null) pushItem(countFmt(pCount) + L(" 个项目桶", " project buckets"));
      }
      var mCount = isNonNeg(x.models_total) ? x.models_total : (!x.models_truncated && Array.isArray(x.models) && x.models.length > 0 ? x.models.length : null);
      if (mCount !== null && mCount > 0) pushItem(countFmt(mCount) + L(" 个模型", " models"));
      if (isPos(x.provider_count)) {
        var provTitle = x.provider_unknown ? L("另有未归属供应商的记录", "Additional records have an unknown provider") : "";
        pushItem(countFmt(x.provider_count) + L(" 个供应商", " providers") + (x.provider_unknown ? L("（含未知）", " (+unknown)") : ""), "", provTitle);
      } else if (x.provider_unknown === true) {
        pushItem(L("供应商未知", "Unknown provider"));
      }
      if (kind === "turn") {
        if (x.tools_source === "turn_usage" && isNonNeg(x.tool_calls)) {
          pushItem(countFmt(x.tool_calls) + L(" 次工具", " tool calls") + (opts.uaMainOnly ? L("（仅主）", " (main)") : ""));
          rep.tool_calls = true;
        }
      } else if (isPos(x.tool_calls)) {
        pushItem(countFmt(x.tool_calls) + L(" 次工具", " tool calls") + (opts.uaMainOnly ? L("（仅主）", " (main)") : ""));
        rep.tool_calls = true;
      }
      var retryTrusted = kind !== "turn" || x.tools_source === "turn_usage";
      if (retryTrusted && isPos(x.retries)) {
        pushItem(countFmt(x.retries) + L(" 次重试", " retries") + (opts.uaMainOnly ? L("（仅主）", " (main)") : ""), "zu-ins-act-retry");
        rep.retries = true;
      }
      var errVal = kind === "turn" ? (x.tools_source === "turn_usage" ? x.tool_errors : null)
        : (kind === "session" && x.tools && typeof x.tools === "object" ? x.tools.errors : x.tool_errors);
      if (isPos(errVal)) {
        pushItem(countFmt(errVal) + L(" 次工具错误", " tool errors") + (opts.uaMainOnly ? L("（仅主）", " (main)") : ""), "zu-ins-act-error");
        rep.tool_errors = true;
      }
      /* 3.2：combined 口径用归属块 childrenCount（本轮=该轮已确认子会话数）；
       * legacy 回退既有 sub.list 长度（会话卡）。 */
      var uaCnt = (typeof x.uaChildren === "number" && isFinite(x.uaChildren) && x.uaChildren > 0) ? x.uaChildren
        : (kind === "session" && x.sub && Array.isArray(x.sub.list) && x.sub.list.length > 0 ? x.sub.list.length : null);
      if (uaCnt !== null) {
        pushItem(countFmt(uaCnt) + L(" 个子代理", " subagents"));
        rep.subagents = true;
      }
      /* 3.2：可信桥接的实时运行数（仅会话卡装配时传入；本轮卡不显示，避免误称
       * 历史轮次仍在执行）。 */
      if (isPos(opts.runCount)) {
        pushItem(L("当前 " + countFmt(opts.runCount) + " 个运行中", countFmt(opts.runCount) + " running now"), "zu-ins-act-run");
      }
      return {
        itemsHtml: insMetaJoin(items),
        represented: rep,
        interval: statIntervalOf(opts.startMs, opts.endMs, kind)
      };
    }
    /* ---------- v638 Inspector 3.0 / v711 3.1 渲染助手---------- */
    function insKvItem(k, vHtml, sub, bar) {
      var plain = String(vHtml == null ? "" : vHtml).replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
      /* v638.1：长度分桶沿用 turnVBkt——键值长值缩字
       * （+2→基准→−1）替代整值省略，完整值 title 兜底不变 */
      return '<div class="zu-ins-kvitem"><div class="zu-ins-kvrow"><span class="zu-ins-k">' + k + '</span>' +
        '<span class="zu-ins-v' + turnVBkt(plain) + '"' + (plain ? ' title="' + escAttr(plain) + '"' : "") + '>' + vHtml + '</span></div>' +
        (sub ? '<div class="zu-ins-kvsub">' + sub + '</div>' : "") + (bar || "") + '</div>';
    }
    function statInspectorCore(totalKvHtml, kvItemsHtml) {
      return '<div class="zu-ins-core"><div class="zu-ins-total">' + totalKvHtml + '</div>' +
        '<div class="zu-ins-kv">' + kvItemsHtml + '</div></div>';
    }
    /* ---------- Issue #862 主+子代理统一用量（Usage Inspector 3.2）----------
     * 范围裁决器（不是用户选项）：快照带 agentUsage 块时本轮/会话卡一律消费
     * combined 分区；缺块（旧宿主/轻量行）回退旧主统计，且仅在能证明存在未计入
     * 子代理用量（sub.total>0）时标「仅主」，不把旧桥当无子。 */
    function statUaBlockOf(kind, d) {
      var au = d && d.agentUsage;
      /* v321/F12：协议版本门——未知/缺失版本一律 legacy 降级（fail-closed），
       * 不拿未知形状冒充现行统计 */
      if (!au || au.v !== 1) return null;
      var blk = kind === "turn" ? (au.turn || null) : au.session;
      return blk || null;
    }
    function statUaAdapter(p, b, status, childrenCount) {
      /* v321/F12：标量门（有限非负数才采纳，否则回退基座/0）——负数/NaN/字符串
       * 不进 KPI（畸形块 fail-closed 到 legacy 观感，不崩溃不误导） */
      function uaNum(x, fb) {
        return (typeof x === "number" && isFinite(x) && x >= 0) ? x
          : ((typeof fb === "number" && isFinite(fb) && fb >= 0) ? fb : 0);
      }
      var v = {
        total: uaNum(p.total, b.total), input: uaNum(p.input, b.input),
        output: uaNum(p.output, b.output),
        reasoning: uaNum(p.reasoning, b.reasoning),
        cache_read: uaNum(p.cache_read, b.cache_read),
        cache_write: uaNum(p.cache_write, b.cache_write),
        requests: uaNum(p.requests, b.requests), turns: uaNum(p.turns, b.turns),
        avg_tps: (typeof p.avg_tps === "number" && isFinite(p.avg_tps) && p.avg_tps >= 0)
          ? p.avg_tps : ((typeof b.avg_tps === "number" && isFinite(b.avg_tps) && b.avg_tps >= 0)
          ? b.avg_tps : 0),
        avg_duration_ms: uaNum(p.avg_duration_ms, b.avg_duration_ms),
        avg_ttft_ms: uaNum(p.avg_ttft_ms, b.avg_ttft_ms),
        duration_ms: uaNum(p.duration_ms, b.duration_ms),
        models: (p.models && p.models.length ? p.models : (b.models || [])),
        models_total: (p.models && p.models.length ? p.models.length : b.models_total),
        provider_count: p.provider_count, provider_unknown: p.provider_unknown,
        started: p.started, ended: p.ended,
        /* 工具/重试/错误：分区带合计字段（v734 起主+子同源合并）优先用分区值；
         * 旧 Python 分区无此字段 → 回退基座主侧值并保留「（仅主）」标注（uaToolsCombined=false） */
        uaToolsCombined: typeof p.tool_calls === "number",
        tool_calls: (typeof p.tool_calls === "number" ? p.tool_calls : b.tool_calls),
        retries: (typeof p.retries === "number" ? p.retries : b.retries),
        tool_errors: (typeof p.tool_errors === "number" ? p.tool_errors : b.tool_errors),
        tools_source: b.tools_source,
        uaChildren: childrenCount || 0,
        uaStatus: status
      };
      /* 费用只取分区值：combined 缺价（任一侧未定价）时缺键 → KPI 按既有门控隐藏，
       * 绝不回落主代理费用冒充全量（fail-closed）。 */
      if (p && typeof p.cost_usd === "number" && isFinite(p.cost_usd)) v.cost_usd = p.cost_usd;
      return v;
    }
    function statUaView(kind, base, d) {
      /* 3.2 扩展：today/project/all_projects 为「scope 类」——分区块挂在基座自身
       * （agentUsage.scope），且总量本已含子（分区守恒，数字不变）：均值/轮数/
       * 会话数等非可加语义保持基座（v301 今日均值主轮过滤等），可加标量来自分区。 */
      var scopeKind = kind === "today" || kind === "project" || kind === "all_projects";
      var blk = scopeKind
        ? (base && base.agentUsage && base.agentUsage.scope || null)
        : statUaBlockOf(kind, d);
      if (!blk) {
        var legacySub = scopeKind ? false
          : (d && d.sub && typeof d.sub.total === "number" && isFinite(d.sub.total) && d.sub.total > 0);
        return { v: base, legacy: true, tag: legacySub ? "main" : "",
          note: legacySub ? { type: "unavailable", reason: "legacy" } : null, blk: null };
      }
      var st = (blk.status === "complete" || blk.status === "partial" ||
                blk.status === "unavailable" || blk.status === "error")
        ? blk.status : "unavailable";   // v321/F12：未知枚举按不可用降级
      var cnt = scopeKind ? (blk.childrenSessions || 0) : (blk.childrenCount || 0);
      if (st === "unavailable" || st === "error") {
        return { v: statUaAdapter(blk.main || base, base, st, 0), legacy: false,
          tag: "main", note: { type: "unavailable", reason: blk.reason || "" }, blk: blk };
      }
      var v = statUaAdapter(blk.combined || blk.main || base, base, st, cnt);   // || base：畸形帧加固（审查 R2 观察项）
      if (scopeKind) {
        /* 均值/轮数/会话数/项目桶列表保持基座既有语义（今日均值的 v301 主轮过滤、
         * 项目卡项目桶列表等不属主+子拆分面）；工具数今日/项目本已含子（同源）。 */
        if (typeof base.avg_tps === "number") v.avg_tps = base.avg_tps;
        if (typeof base.avg_duration_ms === "number") v.avg_duration_ms = base.avg_duration_ms;
        if (typeof base.avg_ttft_ms === "number") v.avg_ttft_ms = base.avg_ttft_ms;
        if (typeof base.duration_ms === "number") v.duration_ms = base.duration_ms;
        if (typeof base.turns === "number") v.turns = base.turns;
        if (typeof base.sessions === "number") v.sessions = base.sessions;
        if (typeof base.tool_calls === "number") v.tool_calls = base.tool_calls;
        if (typeof base.last_at === "number") v.last_at = base.last_at;
        if (base.projects) v.projects = base.projects;
        if (base.projects_total != null) v.projects_total = base.projects_total;
        if (base.projects_truncated != null) v.projects_truncated = base.projects_truncated;
        if (base.name) v.name = base.name;
        if (typeof base.models_total === "number" && !(v.models && v.models.length)) v.models_total = base.models_total;
      }
      if (st === "partial") {
        return { v: v, legacy: false, tag: "partial",
          note: { type: "partial", reason: blk.reason || "", unconfirmed: blk.unconfirmed || null }, blk: blk };
      }
      return { v: v, legacy: false, tag: cnt > 0 ? "incl" : "", note: null, blk: blk };
    }
    /* ---------- v922 方案 B（RaxBox-Tooltip-B-R2）：四卡主子三列摘要与紧凑明细 ----------
     * 纯展示模型 statUaModel（只读标量，不遍历 children/models/sub.list、不改输入、
     * 不碰 DOM）+ 渲染器 statUaSummaryHtml/statUaDetailHtml/statUaNoteHtml + 身份
     * statUaIdentityOf + 定位 statUaPopPlace/statPopReconcile。六态判定与占比补数
     * 规则见 specs/stat-inspector-3.md §12（v711–v321 的 statUaPctText/
     * statUaTrackWidths/statUaPopRows/statUaSplitHtml 在本版退役：2% 保底与独立
     * 舍入由真实比例+补数取代，旧 split 门 c.total>0 的「缺失/负数/真零混折」由
     * 六态取代）。 */
    function statUaIdentityOf(kind, base, d) {
      if (kind === "turn" || kind === "session") {
        var sid = (base && base.sid != null) ? String(base.sid)
          : (d && d.session && d.session.sid != null ? String(d.session.sid) : "");
        if (kind === "turn") {
          var au = d && d.agentUsage;
          /* J F-5：anchor 缺失（防御路径，正常协议恒在）时以本轮基座 lt 的 turn_id/ended 兜底，
           * 避免身份退化为 sid-only 导致切轮后旧浮层残留 */
          var an = (au && au.turn && au.turn.anchor) ||
            ((base && (base.turn_id != null || base.ended != null)) ? { turnId: base.turn_id, ended: base.ended } : null);
          var anchor = an ? (String(an.turnId == null ? "" : an.turnId) + ":" + String(an.ended == null ? "" : an.ended)) : "";
          return "turn|sid=" + sid + "|anchor=" + anchor;
        }
        return "session|sid=" + sid;
      }
      if (kind === "today") {
        /* 与 statChartScopeDay 同源：渲染端本地时钟的「今天」（不用 today.started，
         * 跨午夜长任务窗口起点可能是昨天） */
        var now = new Date();
        var mo = String(now.getMonth() + 1), da = String(now.getDate());
        return "today|day=" + now.getFullYear() + "-" + (mo.length < 2 ? "0" + mo : mo) + "-" + (da.length < 2 ? "0" + da : da);
      }
      if (kind === "project") {
        var pid = base ? ((base.project_id != null && base.project_id !== "") ? String(base.project_id)
          : (base.directory != null ? String(base.directory) : "")) : "";
        var tab = (typeof projTipScope !== "undefined" && projTipScope === "all") ? "all" : "cur";
        return "project|pid=" + pid + "|tab=" + tab;
      }
      return "all|src=all_projects";   /* 数据源常量；cur/all 切换由 project 键区分 */
    }
    /* v922：清空弹层三状态串（statScopeOpenKind/statPopOpenIdentity/lastScopeToggleId）。
     * 消费方＝渲染身份门（statHead／statUaSummaryHtml：kind 同而身份不匹配）与 drawTip 重建
     * 对账 statPopReconcile（kind 级兜底／浮层消失）；换目标、切 Tab（project 身份串含 tab=）
     * 都经身份不匹配走到这里，不在各激活函数里单独调用。typeof 守卫兼容切片沙箱。 */
    function statPopIdentityReset() {
      statScopeOpenKind = "";
      if (typeof statPopOpenIdentity !== "undefined") statPopOpenIdentity = "";
      lastScopeToggleId = "";
    }
    /* 六态展示模型。M 字段冻结于接口冻结 §1；M.subListLen 为补充字段（仅 session
     * 装配时由调用方填 d.sub.list.length 或 null，供底部跳转文案判定，O(1) 标量读）。 */
    function statUaModel(kind, view, base, d, opts) {
      opts = opts || {};
      var scopeKind = kind === "today" || kind === "project" || kind === "all_projects";
      var isNum = function (x) { return typeof x === "number" && isFinite(x); };
      var raw = function (x) { return isNum(x) ? x : null; };
      var slot = function (p, c, a, k) { return { m: p ? raw(p[k]) : null, c: c ? raw(c[k]) : null, a: a ? raw(a[k]) : null }; };
      var pctText = function (mp, cp) {
        /* 一位小数主值 + 子侧补数（避免双侧独立舍入差 0.1pp）；极小非零 <0.1% */
        if (mp === 0) return ["0%", "100%"];
        if (mp >= 100) return ["100%", "0%"];
        if (mp < 0.05) return ["<0.1%", ">99.9%"];
        if (cp < 0.05) return [">99.9%", "<0.1%"];
        return [mp.toFixed(1) + "%", (100 - parseFloat(mp.toFixed(1))).toFixed(1) + "%"];
      };
      var labels = {
        total: kind === "turn" ? L("本轮合计", "Turn total")
          : kind === "session" ? L("合计消耗", "Total usage")
          : kind === "today" ? L("今日合计", "Today total")
          : kind === "project" ? L("项目合计", "Project total")
          : L("全部项目合计", "All projects total"),
        main: L("主会话", "Main sessions"),
        child: L("子会话", "Subsessions")
      };
      var M = {
        state: "fallback", kind: kind,
        blk: null, m: null, c: null, a: null,
        rows: { total: null, requests: null, input: null, output: null, cache_read: null, cost_usd: null },
        token: { main: null, child: null, total: null, mainPct: null, childPct: null, mainPctText: "", childPctText: "", hasRatio: false },
        fee: { on: !!opts.cost, main: null, child: null, total: null, valid: false, hasRatio: false, mainPct: null, childPct: null, mainPctText: "", childPctText: "" },
        childCount: null, hasDetail: false,
        detailTitle: kind === "turn" ? L("本轮消耗明细", "Turn usage breakdown")
          : kind === "session" ? L("会话消耗明细", "Session usage breakdown")
          : kind === "today" ? L("今日消耗明细", "Today usage breakdown")
          : kind === "project" ? L("当前项目消耗明细", "Current project usage breakdown")
          : L("全部项目消耗明细", "All projects usage breakdown"),
        labels: labels, note: null,
        identity: statUaIdentityOf(kind, base, d),
        costOn: !!opts.cost, mobile: !!opts.mobile, subListLen: null
      };
      var partialNote = function (blk2) {
        return (blk2 && blk2.reason === "evidence")
          ? { type: "partial", text: L("部分子代理请求归属未确认 · 已确认部分已计入", "Some subagent requests are unattributed · confirmed usage is included") }
          : { type: "partial", text: L("部分归属 · 仅计入已确认子代理用量", "Partial attribution · confirmed subagent usage only") +
              (blk2 && blk2.unconfirmed && isNum(blk2.unconfirmed.total) && blk2.unconfirmed.total > 0
                ? L("；另有 " + fmt(blk2.unconfirmed.total) + " tokens 归属待确认", "; " + fmt(blk2.unconfirmed.total) + " tokens pending attribution") : "") };
      };
      /* 0. 移动精简：原基础统计 */
      if (M.mobile) return M;
      var blk = (view && !view.legacy && view.blk) ? view.blk : null;
      /* 消费端版本门（v321/F12 延伸）：scope 路径 statUaView 不经 statUaBlockOf 的
       * v 门，这里对包装 v≠1 一律按缺块降级（fail-closed，不拿未知形状冒充现行统计） */
      if (blk) {
        var auWrap = scopeKind ? (base && base.agentUsage) : (d && d.agentUsage);
        if (auWrap && auWrap.v !== 1) blk = null;
      }
      /* 1. 无块/未知版本 → fallback（会话有旧 sub 证据→legacy「仅主」注记；范围类中性） */
      if (!blk) {
        if (!scopeKind && view && view.note && view.note.type === "unavailable" && view.note.reason === "legacy")
          M.note = { type: "legacy", text: L("当前仅主代理口径，子代理用量未计入（旧版数据）", "Main-agent-only scope; subagent usage not included (legacy snapshot)") };
        else if (scopeKind)
          M.note = { type: "nosplit", text: L("主子拆分不可用", "Main/sub split unavailable") };
        return M;
      }
      M.blk = blk;
      var st = blk.status;
      var m = blk.main || null, c = blk.children || null, a = blk.combined || null;
      M.m = m; M.c = c; M.a = a;
      M.childCount = raw(scopeKind ? blk.childrenSessions : blk.childrenCount);
      /* 2. unavailable/error（含未知枚举）→ fallback 原因保留 */
      if (st !== "complete" && st !== "partial") {
        M.note = { type: "unavailable", text: L("子代理归属数据不可用 · 当前数值仅含主代理，不能视为完整合计", "Subagent attribution unavailable · main agent only, not a complete total") };
        return M;
      }
      var conserve = function () {
        /* 四态："ok" | "missing"（缺槽/非有限→fallback）| "negative"（负值→warning）
         * | "mismatch"（整数严格 m+c!==a→warning）。缺失与不守恒严格分路（冻结 §1.1.4）。 */
        var keys = ["total", "requests", "input", "output"], i;
        for (i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (!isNum(m[k]) || !isNum(c[k]) || !isNum(a[k])) return "missing";
        }
        for (i = 0; i < keys.length; i++) {
          var k2 = keys[i];
          if (m[k2] < 0 || c[k2] < 0 || a[k2] < 0) return "negative";
        }
        for (i = 0; i < keys.length; i++) {
          var k3 = keys[i];
          if (m[k3] + c[k3] !== a[k3]) return "mismatch";
        }
        return "ok";
      };
      /* 3. partial：三分区齐且可核对 → confirmed；只有 main → incomplete；其余 fallback */
      if (st === "partial") {
        if (m && c && a) {
          var cv = conserve();
          if (cv === "ok") {
            M.state = "confirmed";
            M.rows = { total: slot(m, c, a, "total"), requests: slot(m, c, a, "requests"), input: slot(m, c, a, "input"), output: slot(m, c, a, "output"), cache_read: slot(m, c, a, "cache_read"), cost_usd: slot(m, c, a, "cost_usd") };
            /* partial 原因先落，再叠坏价注记：uaFillTokenFee 对已有注记是追加，顺序反了会被整体覆盖 */
            M.note = partialNote(blk);
            uaFillTokenFee(M, pctText);
            M.hasDetail = true;
            M.labels.total = L("已确认合计", "Confirmed total");
            M.labels.child = L("子会话（已确认）", "Subsessions (confirmed)");
            return M;
          }
          if (cv === "mismatch" || cv === "negative") {
            /* 三分区齐全但不守恒/负值：同 DESIGN 行 6——不展示误导性拆分，标「统计待核对」并保留 partial 原因 */
            M.state = "warning";
            var pn = partialNote(blk);
            M.note = { type: "conflict", text: pn.text + "；" + L("统计待核对：主子分区与合计不一致，拆分展示暂停", "Needs review: main/sub partitions do not reconcile with the combined total; split view paused") };
            return M;
          }
          M.state = "fallback";
          M.note = partialNote(blk);
          return M;
        }
        if (m && !c && !a) {
          M.state = "incomplete";
          M.hasDetail = false;
          M.labels.main = L("主会话（仅主）", "Main sessions (main only)");
          M.note = partialNote(blk);
          return M;
        }
        M.state = "fallback";
        M.note = partialNote(blk);
        return M;
      }
      /* 4. complete：缺失/非法 → fallback；负数或不守恒 → warning；scope 合计冲突 →
       * warning；c 双零 → compact；否则 split。 */
      if (!(m && c && a)) {
        M.note = { type: "nosplit", text: L("主子拆分不可用", "Main/sub split unavailable") };
        return M;
      }
      var cv2 = conserve();
      if (cv2 === "missing") {
        M.note = { type: "nosplit", text: L("主子拆分不可用", "Main/sub split unavailable") };
        return M;
      }
      if (cv2 === "mismatch") {
        M.state = "warning";
        M.note = { type: "conflict", text: L("统计待核对：主子分区与合计不一致，拆分展示暂停", "Needs review: main/sub partitions do not reconcile with the combined total; split view paused") };
        return M;
      }
      if (cv2 === "negative") {
        M.state = "warning";
        M.note = { type: "conflict", text: L("统计待核对：分区出现负值，拆分展示暂停", "Needs review: negative partition value; split view paused") };
        return M;
      }
      if (scopeKind && isNum(base.total) && base.total !== a.total) {
        M.state = "warning";
        M.note = { type: "conflict", text: L("统计待核对：拆分合计与统计口径不一致，拆分展示暂停", "Needs review: split combined total disagrees with the card total; split view paused") };
        return M;
      }
      if (c.total === 0 && c.requests === 0) {
        /* compact（明确无子）：三分区已守恒可核对，rows 照常给原始值（采集器读合计） */
        M.state = "compact";
        M.rows = { total: slot(m, c, a, "total"), requests: slot(m, c, a, "requests"), input: slot(m, c, a, "input"), output: slot(m, c, a, "output"), cache_read: slot(m, c, a, "cache_read"), cost_usd: slot(m, c, a, "cost_usd") };
        return M;
      }
      M.state = "split";
      M.rows = { total: slot(m, c, a, "total"), requests: slot(m, c, a, "requests"), input: slot(m, c, a, "input"), output: slot(m, c, a, "output"), cache_read: slot(m, c, a, "cache_read"), cost_usd: slot(m, c, a, "cost_usd") };
      uaFillTokenFee(M, pctText);
      M.hasDetail = true;
      return M;
    }
    /* v922 内部：token/fee 分区填充（split/confirmed 共用）。占比文案主实算+子补数；
     * 费用 8 位精度对账，任一侧缺价/不等 → 合计 —（两侧照显）；badPrice 加低强调注记。 */
    function uaFillTokenFee(M, pctText) {
      var isNum = function (x) { return typeof x === "number" && isFinite(x); };
      var m = M.m, c = M.c, a = M.a;
      M.token.main = m.total; M.token.child = c.total; M.token.total = a.total;
      if (a.total > 0 && m.total >= 0 && c.total >= 0) {
        var mp = m.total / a.total * 100;
        var pair = pctText(mp, 100 - mp);
        M.token.mainPct = mp; M.token.childPct = 100 - mp;
        M.token.mainPctText = pair[0]; M.token.childPctText = pair[1];
        M.token.hasRatio = true;
      }
      var mv = isNum(m.cost_usd) ? m.cost_usd : null;
      var cvv = isNum(c.cost_usd) ? c.cost_usd : null;
      var av = isNum(a.cost_usd) ? a.cost_usd : null;
      M.fee.main = mv; M.fee.child = cvv; M.fee.total = null;
      var valid = mv !== null && cvv !== null && av !== null && mv >= 0 && cvv >= 0 && av >= 0 &&
        Math.round((mv + cvv) * 1e8) === Math.round(av * 1e8);
      if (valid) M.fee.total = av;
      M.fee.valid = valid;
      /* 两侧有价、合计不等（badPrice）：合计 —，标志与文案独立于 M.note（不覆盖
       * partial 等既有注记；两注记并存时追加） */
      M.fee.conflict = false; M.fee.conflictText = "";
      if (mv !== null && cvv !== null && av !== null && !valid) {
        M.fee.conflict = true;
        /* J F-4：归因分流——负值（非求和不符）与两侧之和≠合计分别给文案 */
        M.fee.conflictText = (mv < 0 || cvv < 0 || av < 0)
          ? L("预估费用待核对：分区费用出现负值", "Cost needs review: negative partition cost")
          : L("预估费用待核对：合计与两侧之和不一致", "Cost needs review: total does not match the sum of both sides");
        M.note = M.note ? { type: M.note.type, text: M.note.text + "；" + M.fee.conflictText }
          : { type: "badprice", text: M.fee.conflictText };
      }
      if (M.fee.on && valid && av > 0 && (M.state === "split" || M.state === "confirmed")) {
        var fp = mv / av * 100;
        var pair2 = pctText(fp, 100 - fp);
        M.fee.mainPct = fp; M.fee.childPct = 100 - fp;
        M.fee.mainPctText = pair2[0]; M.fee.childPctText = pair2[1];
        M.fee.hasRatio = true;
      }
    }
    /* v922 三列摘要（split/confirmed/incomplete；其余状态返回 ""，由装配处回退
     * statInspectorCore 紧凑头部）。DOM 钩子冻结于接口冻结 §2.2。 */
    function statUaSummaryHtml(kind, M, v) {
      if (!M || (M.state !== "split" && M.state !== "confirmed" && M.state !== "incomplete")) return "";
      var v2 = v || {};
      var uaKind = "ua:" + kind;
      var ident = M.identity || "";
      /* 身份门：kind 相同但记录身份不匹配（换目标未清状态）→ 视为关闭并清空 */
      if (typeof statScopeOpenKind !== "undefined" && statScopeOpenKind === uaKind &&
          typeof statPopOpenIdentity !== "undefined" && statPopOpenIdentity !== "" && statPopOpenIdentity !== ident) {
        statPopIdentityReset();
      }
      var open = statScopeOpenKind === uaKind;
      var numTxt = function (x) { return (typeof x === "number" && isFinite(x)) ? fmt(x) : "—"; };
      var bigV = function (x) {
        var known = typeof x === "number" && isFinite(x);
        var txt = known ? fmt(x) : "—";
        /* title 给原始全值（冻结 §2.2：缩写可读、title 原值） */
        return '<div class="zu-ua-v' + (known ? turnVBkt(txt) : "") + '"' +
          (known ? ' data-v="' + x + '" title="' + escAttr(String(x)) + '"' : "") + '>' + ttEsc(txt) + '</div>';
      };
      var kLine = function (label, dotCls, pctText2) {
        return '<div class="zu-ua-k">' + (dotCls ? '<i class="zu-ua-dot ' + dotCls + '"></i>' : "") + ttEsc(label) +
          (pctText2 ? ' <span class="zu-ua-pct">' + ttEsc(pctText2) + '</span>' : "") + '</div>';
      };
      var feeLine = function (val, extra) {
        if (!M.fee.on) return "";
        return '<div class="zu-ua-fee">' + ttEsc(L("估价", "Est.")) + ' <b>' + ttEsc(val) + '</b>' + (extra || "") + '</div>';
      };
      var moneyTxt = function (x) { return (typeof x === "number" && isFinite(x) && x >= 0) ? fmtMoney(x) : "—"; };
      var incomplete = M.state === "incomplete";
      var scopeFxq = kind === "turn" ? L("本轮", "this turn") : kind === "session" ? L("本会话", "this session")
        : kind === "today" ? L("今日", "today") : kind === "project" ? L("当前项目", "this project") : L("全部项目", "all projects");
      var badPrice = !!M.fee.conflict;
      /* 估价帮助问号只挂合计列（接口冻结 §2.2：fee 行内 fxqIcon(models, 范围)） */
      var totalFee = feeLine(moneyTxt(M.fee.total),
        (badPrice ? '<span class="zu-ua-fee-warn" title="' + escAttr(M.fee.conflictText || "") + '">' + ttEsc(L("待核对", "review")) + '</span>' : "") +
        (M.fee.on ? fxqIcon(v2.models, scopeFxq) : ""));
      var cols =
        '<div class="zu-ua-col zu-ua-col--total" data-zu-ua-col="total">' +
          kLine(M.labels.total, "", "") + bigV(M.a ? M.a.total : null) + totalFee + '</div>' +
        '<div class="zu-ua-col zu-ua-col--main" data-zu-ua-col="main">' +
          kLine(M.labels.main, "zu-ua-dot-main", M.token.hasRatio ? M.token.mainPctText : "") +
          bigV(M.m ? M.m.total : null) + feeLine(moneyTxt(M.fee.main), "") + '</div>' +
        '<div class="zu-ua-col zu-ua-col--child" data-zu-ua-col="child">' +
          kLine(M.labels.child, "zu-ua-dot-child", M.token.hasRatio ? M.token.childPctText : "") +
          bigV(M.c ? M.c.total : null) + feeLine(moneyTxt(M.fee.child), "") + '</div>';
      var splitRow = "";
      if (!incomplete) {
        /* 双零（hasRatio=false）不画比例：不渲染轨道元素，按钮靠右（zu-ua-trackless） */
        var hasRatio = M.token.hasRatio;
        var mp3 = (hasRatio ? M.token.mainPct : 0), cp3 = (hasRatio ? M.token.childPct : 0);
        var aria = L("主会话 " + (hasRatio ? M.token.mainPctText : "—") + " · 子会话 " + (hasRatio ? M.token.childPctText : "—") + "（合计 " + numTxt(M.a ? M.a.total : null) + " tokens）",
          "Main sessions " + (hasRatio ? M.token.mainPctText : "—") + " · subsessions " + (hasRatio ? M.token.childPctText : "—") + " (total " + numTxt(M.a ? M.a.total : null) + " tokens)");
        splitRow = '<div class="zu-ua-split' + (hasRatio ? "" : " zu-ua-trackless") + '">' +
          (hasRatio ? '<div class="zu-ua-track" role="img" aria-label="' + escAttr(aria) + '" data-zu-ua-bar="token"' +
          ' data-main-pct="' + mp3.toFixed(3) + '" data-child-pct="' + cp3.toFixed(3) + '">' +
          (mp3 > 0 ? '<span class="zu-ua-seg zu-ua-seg-main" style="width:' + mp3.toFixed(3) + '%"></span>' : "") +
          (cp3 > 0 ? '<span class="zu-ua-seg zu-ua-seg-child" style="width:' + cp3.toFixed(3) + '%"></span>' : "") +
          '</div>' : "") +
          '<button type="button" class="zu-ua-more" data-zu-ua-toggle="' + escAttr(uaKind) + '" data-zu-ident="' + escAttr(ident) + '"' +
          ' aria-expanded="' + (open ? "true" : "false") + '" aria-controls="zu-ua-pop-' + escAttr(kind) + '" aria-haspopup="dialog">' +
          ttEsc(L("拆分明细", "Usage breakdown")) + '</button>' +
          '<div class="zu-ua-pop" id="zu-ua-pop-' + escAttr(kind) + '" data-zu-ua-pop="' + escAttr(uaKind) + '"' +
          ' role="dialog" aria-label="' + escAttr(M.detailTitle) + '"' + (open ? "" : " hidden") + '>' + statUaDetailHtml(kind, M) + '</div>' +
          '</div>';
      }
      var tps = (typeof v2.tps === "number" && isFinite(v2.tps)) ? v2.tps : v2.avg_tps;
      /* 四格各包 .zu-ua-ioitem（冻结 §2.2）：复用 insKvItem 的缓存/思考构成条与 title */
      var ioItem = function (inner) { return '<div class="zu-ua-ioitem">' + inner + '</div>'; };
      var io =
        '<div class="zu-ua-io">' +
        ioItem(insKvItem('<span class="zu-kpi-label">' + ttEsc(L("输入", "Input")) + '</span>', ttEsc(fmt(v2.input || 0)), "", statCompBar(v2.cache_read, v2.input, "cache"))) +
        ioItem(insKvItem(ttEsc(L("输出", "Output")), ttEsc(fmt(v2.output || 0)), "", statCompBar(v2.reasoning, v2.output, "think"))) +
        ioItem(insKvItem('<span title="' + escAttr(L("平均输出速度", "Avg output rate")) + '">' + ttEsc(L("均速", "Rate")) + '</span>',
          (typeof tps === "number" && isFinite(tps) && tps > 0)
            ? '<b class="' + tpsBand(tps).cls + '">' + ttEsc(tps.toFixed(1)) + '</b> <small>t/s</small>' : "—")) +
        ioItem(insKvItem(ttEsc(L("请求", "Requests")), ttEsc(countFmt(v2.requests || 0)))) +
        '</div>';
      return '<div class="zu-ua-sum" data-zu-ua-state="' + M.state + '" data-zu-ident="' + escAttr(ident) + '">' +
        '<div class="zu-ua-cols">' + cols + '</div>' + splitRow + io + '</div>';
    }
    /* v922 浮层内部：标题行/四列表格/底部双轨/底部跳转（由 SummaryHtml 调用）。
     * 行序冻结：Token 用量、Token 占比、输入、输出、缓存读取、‖、预估费用、费用
     * 占比、请求次数；费用两行与费用轨随 M.fee 门控。 */
    function statUaDetailHtml(kind, M) {
      var isNum = function (x) { return typeof x === "number" && isFinite(x); };
      var fmtT = function (x) { return isNum(x) ? fmt(x) : "—"; };
      var fmtN = function (x) { return isNum(x) ? countFmt(x) : "—"; };
      var moneyTxt = function (x) { return (isNum(x) && x >= 0) ? fmtMoney(x) : "—"; };
      var r = M.rows || {};
      var cell = function (raw2, fmtFn, total) {
        var known = isNum(raw2);
        var text = known ? fmtFn(raw2) : "—";
        return '<td class="zu-ua-pv' + (total ? " zu-ua-pt" : "") + '"' +
          (known ? ' data-v="' + raw2 + '" title="' + escAttr(String(raw2)) + '"' : "") + '>' + ttEsc(text) + '</td>';
      };
      var row = function (key, label, mv, cv, av, fmtFn) {
        return '<tr data-zu-ua-row="' + key + '"><td class="zu-ua-pl">' + ttEsc(label) + '</td>' +
          cell(mv, fmtFn, false) + cell(cv, fmtFn, false) + cell(av, fmtFn, true) + '</tr>';
      };
      var pctCell = function (text) { return '<td class="zu-ua-pv">' + (text ? ttEsc(text) : "—") + '</td>'; };
      var slotOf = function (k, side) { return (r[k] && r[k][side] != null) ? r[k][side] : null; };
      var rows = "";
      rows += row("total", L("Token 用量", "Token usage"), slotOf("total", "m"), slotOf("total", "c"), slotOf("total", "a"), fmtT);
      rows += '<tr data-zu-ua-row="pct"><td class="zu-ua-pl">' + ttEsc(L("Token 占比", "Token share")) + '</td>' +
        pctCell(M.token.hasRatio ? M.token.mainPctText : "") + pctCell(M.token.hasRatio ? M.token.childPctText : "") +
        '<td class="zu-ua-pv zu-ua-pt">' + (M.token.hasRatio ? "100%" : "—") + '</td></tr>';
      rows += row("input", L("输入", "Input"), slotOf("input", "m"), slotOf("input", "c"), slotOf("input", "a"), fmtT);
      rows += row("output", L("输出", "Output"), slotOf("output", "m"), slotOf("output", "c"), slotOf("output", "a"), fmtT);
      rows += row("cache_read", L("缓存读取", "Cache read"), slotOf("cache_read", "m"), slotOf("cache_read", "c"), slotOf("cache_read", "a"), fmtT);
      rows += '<tr class="zu-ua-psep" aria-hidden="true"><td colspan="4"></td></tr>';
      if (M.fee.on) {
        rows += row("cost", L("预估费用", "Estimated cost"), (M.fee.main !== null && M.fee.main >= 0) ? M.fee.main : null, (M.fee.child !== null && M.fee.child >= 0) ? M.fee.child : null, (M.fee.total !== null && M.fee.total >= 0) ? M.fee.total : null, moneyTxt);
        if (M.fee.hasRatio)
          rows += '<tr data-zu-ua-row="cost_pct"><td class="zu-ua-pl">' + ttEsc(L("费用占比", "Cost share")) + '</td>' +
            pctCell(M.fee.mainPctText) + pctCell(M.fee.childPctText) + '<td class="zu-ua-pv zu-ua-pt">100%</td></tr>';
      }
      rows += row("requests", L("请求次数", "Requests"), slotOf("requests", "m"), slotOf("requests", "c"), slotOf("requests", "a"), fmtN);
      var barRow = function (label, barKey, mainPct, childPct, mainText, childText, extraAttr) {
        return '<div class="zu-ua-bar-row"' + (extraAttr || "") + '><span class="zu-ua-bar-l">' + ttEsc(label) + '</span>' +
          '<b class="zu-ua-pct-l">' + ttEsc(mainText) + '</b>' +
          '<span class="zu-ua-bar-t" data-zu-ua-bar="' + barKey + '" data-main-pct="' + mainPct.toFixed(3) + '" data-child-pct="' + childPct.toFixed(3) + '">' +
          (mainPct > 0 ? '<i class="zu-ua-seg zu-ua-seg-main" style="width:' + mainPct.toFixed(3) + '%"></i>' : "") +
          (childPct > 0 ? '<i class="zu-ua-seg zu-ua-seg-child" style="width:' + childPct.toFixed(3) + '%"></i>' : "") +
          '</span><b class="zu-ua-pct-r">' + ttEsc(childText) + '</b></div>';
      };
      var bars = "";
      if (M.token.hasRatio)
        bars += barRow(L("Token 构成", "Token mix"), "pop-token", M.token.mainPct, M.token.childPct, M.token.mainPctText, M.token.childPctText, "");
      if (M.fee.on && M.fee.hasRatio)
        bars += barRow(L("费用构成", "Cost mix"), "fee", M.fee.mainPct, M.fee.childPct, M.fee.mainPctText, M.fee.childPctText, ' data-zu-ua-barrow="fee"');
      var subBtn = "";
      if (kind === "session" && !M.mobile) {
        /* 底部跳转：sub.list 长度与 childrenCount 一致才写数（不把截断/运行中列表
         * 冒充完整计数），否则沿用既有「查看子代理面板」入口文案 */
        var subTxt = (typeof M.subListLen === "number" && M.childCount !== null && M.subListLen === M.childCount)
          ? L("查看 " + M.subListLen + " 个子会话", "View " + M.subListLen + " subsessions")
          : L("查看子代理面板", "Open subagents panel");
        subBtn = '<div class="zu-ua-pop-act"><button type="button" class="zu-ua-subopen" data-zu-ua-subopen="1">' + ttEsc(subTxt) + ' ›</button></div>';
      }
      return '<div class="zu-ua-pop-h"><div class="zu-ua-pop-t">' + ttEsc(M.detailTitle) + '</div>' +
        '<button type="button" class="zu-ua-pop-x" data-zu-ua-close="1" aria-label="' + escAttr(L("关闭", "Close")) + '">×</button></div>' +
        '<div class="zu-ua-pop-body"><table class="zu-ua-pop-tb"><thead><tr><th class="zu-ua-pl">' + ttEsc(L("指标", "Metric")) + '</th>' +
        '<th class="zu-ua-ph"><i class="zu-ua-dot zu-ua-dot-main"></i>' + ttEsc(L("主会话", "Main sessions")) + '</th>' +
        '<th class="zu-ua-ph"><i class="zu-ua-dot zu-ua-dot-child"></i>' + ttEsc(L("子会话", "Subsessions")) + '</th>' +
        '<th class="zu-ua-ph">' + ttEsc(L("合计", "Total")) + '</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        (bars ? '<div class="zu-ua-bars">' + bars + '</div>' : "") + subBtn + '</div>';
    }
    /* v922 注记：签名由 (view) 改为 (M)——M.note 在模型内已备好全文案。 */
    function statUaNoteHtml(M) {
      if (!M || !M.note || !M.note.text) return "";
      /* nosplit（范围聚合缺块的「主子拆分不可用」）为中性说明，不用警示配色 */
      var neutral = M.note.type === "nosplit";
      return '<div class="zu-ua-note' + (neutral ? " zu-ua-note-neutral" : "") + '">' + ttEsc(M.note.text) + '</div>';
    }
    /* v922 浮层定位（同步执行，禁 rAF/定时器/监听）：目标=浮层完全落在 .tbody 可见
     * 盒内。先复位再量测；向下→向上→取较大侧并 max-height 内滚（标题/关闭恒可达）。 */
    function statUaPopPlace() {
      if (typeof tip === "undefined" || !tip || !tip.querySelector) return;
      /* v922.1：关闭态浮层保持布局（[hidden]→visibility 隐藏，见 CSS），无论开关都可量测，
       * 故 drawTip 尾可预置定位、toggle 打开零量测 */
      var pop = null;
      try { pop = tip.querySelector("[data-zu-ua-pop]"); } catch (_) { return; }
      if (!pop) return;
      var split = pop.parentNode;
      var btn = null;
      if (split && split.children) {
        for (var i = 0; i < split.children.length; i++) {
          var el = split.children[i];
          if (el.getAttribute && el.getAttribute("data-zu-ua-toggle")) { btn = el; break; }
        }
      }
      pop.style.maxHeight = "";
      pop.style.top = "calc(100% + 4px)";
      var popH = pop.offsetHeight;
      var tbody = tip.querySelector(".tbody") || tip;
      var tRect = tbody.getBoundingClientRect();
      var bRect = (btn || pop).getBoundingClientRect();
      var sRect = (split || pop).getBoundingClientRect();
      var below = tRect.bottom - (bRect.bottom + 4) - 4;
      var above = (bRect.top - 4) - tRect.top - 4;
      var topPx;
      if (popH <= below) {
        topPx = bRect.bottom - sRect.top + 4;
      } else if (popH <= above) {
        topPx = bRect.top - sRect.top - 4 - popH;
      } else {
        var side = Math.max(below, above);
        pop.style.maxHeight = Math.max(side, 0) + "px";
        var clamped = Math.min(popH, Math.max(side, 0));
        topPx = above > below ? (bRect.top - sRect.top - 4 - clamped) : (bRect.bottom - sRect.top + 4);
      }
      pop.style.top = Math.round(topPx) + "px";
      if (typeof statPopPlaced !== "undefined") statPopPlaced = pop;
    }
    /* v922 drawTip 重建后对账（08 display:block 后守卫调用）：拆分浮层在则**预置定位**
     * （无论当前是否展开——此刻卡体刚重建、布局即将被 positionTip 刷新，量测成本并入
     * 首开/刷新相位；toggle 打开时命中 statPopPlaced 即零量测）；打开中的浮层若随新内容
     * 消失（数据不再可拆）→ 清状态并回焦有效控件。 */
    function statPopReconcile() {
      if (typeof tip === "undefined" || !tip || !tip.querySelector) return;
      var openUa = !!statScopeOpenKind && String(statScopeOpenKind).indexOf("ua:") === 0;
      var pop = null;
      try { pop = tip.querySelector("[data-zu-ua-pop]"); } catch (_) { }
      if (pop) {
        /* 切范围（cur↔all）或切卡后重建：开启态指向的旧 kind 已不存在于本卡 → 不复用（身份门之外的 kind 级兜底） */
        var popKind = pop.getAttribute && pop.getAttribute("data-zu-ua-pop") || "";
        if (openUa && popKind !== statScopeOpenKind) { statPopIdentityReset(); openUa = false; }
        statUaPopPlace();
        return;
      }
      /* J F-3：浮层随新内容消失时释放预置引用（不滞留游离节点） */
      if (typeof statPopPlaced !== "undefined") statPopPlaced = null;
      if (!openUa) return;
      statPopIdentityReset();
      var back = tip.querySelector(".zu-scope-btn") || (typeof tipFor !== "undefined" && tipFor) || null;
      if (back && back.focus) { try { back.focus(); } catch (_) { } }
    }
    /* 拆分弹层内「查看子代理面板」：经状态条既有 .zu-sub 入口触发（同一次用户
     * 激活只提交一次；面板已 pinned 时不重复点击）。 */
    function statUaSubOpenActivate() {
      try {
        if (typeof subPopMode !== "undefined" && subPopMode === "pinned") return true;
        var el = (typeof main !== "undefined" && main && main.querySelector) ? main.querySelector(".it.zu-sub") : null;
        if (el && el.click) el.click();
      } catch (_) { }
      return true;
    }
    /* 元信息段收集器：段数组过滤空段后以分隔符连接，消灭段尾悬挂分隔符（v638 review） */
    function insMetaJoin(parts) {
      return parts.filter(Boolean).join('<i class="zu-turn-sep">·</i>');
    }
    function statInspectorMeta(kind, partsHtml, interval, statusHtml) {
      var timeHtml = interval
        ? '<time class="zu-ins-range-time" aria-label="' + escAttr(interval.ariaLabel) + '"' +
          (interval.state === "valid" ? ' title="' + escAttr(interval.start + " — " + interval.end) + '"' : "") +
          '>' + interval.html + '</time>'
        : "";
      return '<div class="zu-ins-meta"><div class="zu-ins-activity">' + (partsHtml || "") + (statusHtml || "") + '</div>' + timeHtml + '</div>';
    }
    /* v661.4 扩展区常驻瓦片栅格（标签上 -2、数值下 +1 600 等宽；v711 第 1 瓦片缓存命中率 +4px 700、第 2 瓦片缓存读取） */
    function insExtRow(kHtml, vHtml, title) {
      var tip = title || String(kHtml).replace(/<[^>]*>/g, "");
      return '<div class="zu-ext-tile"' + (tip ? ' title="' + escAttr(tip) + '"' : "") + '><div class="zu-ext-tl">' + kHtml + '</div>' +
        '<div class="zu-ext-tv">' + vHtml + '</div></div>';
    }
    function insDetailRow(kind, label, view) {
      if (typeof mobileMode !== "undefined" && mobileMode) return "";
      var dis = statDetailRemoteNow() ? ' aria-disabled="true"' : "";
      return '<div class="zu-ext-tile zu-ext-see"><div class="zu-ext-tl">' + ttEsc(label) + '</div>' +
        '<div class="zu-ext-tv"><span class="zu-ext-see-v" role="button" tabindex="0" data-zu-detail="' + kind + '"' + (view ? ' data-zu-detailview="' + view + '"' : "") + dis + '>' +
        ttEsc(L("在详情查看", "See details")) + '</span></div></div>';
    }
    function insToolsRow(label, v) {
      if (!(typeof v === "number" && isFinite(v) && v > 0)) return "";
      return insExtRow(ttEsc(label), ttEsc(countFmt(v)));
    }
    /* 扩展区瓦片集（v711 3.1）：第 1 项固定缓存命中率（统一 statCacheEval 四档色），第 2 项固定缓存读取
     * （独立原始值）；工具/重试/错误仅在已由活动摘要呈现（represented）时去重，未迁入则原样保留。 */
    function statExtGroups(kind, x, extras) {
      extras = extras || {};
      var rep = extras.represented || {};
      var tiles = [];
      var ce = statCacheEval(x.input, x.cache_read);
      var exactPct = ce.state === "valid" ? (ce.ratio * 100).toFixed(4).replace(/\.?0+$/, "") + "%" : "";
      var hitTip = ce.state === "valid"
        ? L("缓存命中率 " + exactPct + "（缓存读取 " + String(x.cache_read) + " / 输入 " + String(x.input) + "；低于预期不必然表示故障）",
            "Cache hit rate " + exactPct + " (Cache read " + String(x.cache_read) + " / Input " + String(x.input) + "; lower hit rate is not necessarily a fault)")
        : ce.state === "not_applicable"
          ? L("缓存命中率：输入为 0，不适用", "Cache hit rate: not applicable (input is 0)")
          : ce.state === "unknown"
            ? L("缓存命中率：数据缺失（未知）", "Cache hit rate: unknown (missing data)")
            : L("缓存命中率：原始数值无效", "Cache hit rate: invalid values");
      tiles.push('<div class="zu-ext-tile zu-ext-hit" tabindex="0" title="' + escAttr(hitTip) + '" aria-label="' + escAttr(hitTip) + '">' +
        '<div class="zu-ext-tl">' + ttEsc(L("缓存命中率", "Cache hit rate")) + '</div>' +
        '<div class="zu-ext-tv ' + ce.cls + '" data-zu-cache-state="' + ce.state + '"' + (ce.band ? ' data-zu-cache-band="' + ce.band + '"' : "") + '>' + ttEsc(ce.display) + '</div></div>');
      var crOk = typeof x.cache_read === "number" && isFinite(x.cache_read) && x.cache_read >= 0;
      tiles.push(insExtRow(ttEsc(L("缓存读取", "Cache read")), crOk ? ttEsc(fmt(x.cache_read)) : "—"));
      if (x.cache_write > 0) tiles.push(insExtRow(ttEsc(L("缓存写入", "Cache write")), ttEsc(fmt(x.cache_write))));
      if (x.reasoning > 0) {
        tiles.push(insExtRow(ttEsc(L("已上报思考", "Reported reasoning")), ttEsc(fmt(x.reasoning))));
        if (typeof x.output === "number" && isFinite(x.output) && x.output >= x.reasoning)
          tiles.push(insExtRow(ttEsc(L("非思考输出（按上报）", "Non-reasoning output (as reported)")), ttEsc(fmt(x.output - x.reasoning))));
      }
      if (x.requests > 0 && typeof x.total === "number" && isFinite(x.total))
        tiles.push(insExtRow(ttEsc(L("平均 Token/次", "Avg tokens/req")), ttEsc(fmt(Math.round(x.total / x.requests)))));
      if (x.avg_duration_ms > 0) tiles.push(insExtRow(ttEsc(L("平均耗时", "Avg time")), ttEsc(sec(x.avg_duration_ms))));
      if (x.avg_ttft_ms > 0) tiles.push(insExtRow(ttEsc(L("平均首字延迟", "Avg TTFT")), ttEsc(sec(x.avg_ttft_ms))));
      if (x.duration_ms > 0) tiles.push(insExtRow(ttEsc(L("累计请求耗时", "Total req. time")), ttEsc(secLong(x.duration_ms)),
        L("各请求耗时之和，并行请求不等于实际经过时间", "Sum of per-request durations; parallel requests do not equal wall-clock time")));
      if (state.cost && x.requests > 0 && typeof x.cost_usd === "number" && isFinite(x.cost_usd))
        tiles.push(insExtRow(ttEsc(L("平均费用/次", "Avg cost/req")), ttEsc(fmtMoney(x.cost_usd / x.requests))));
      if (kind !== "turn") tiles.push(insDetailRow(kind, L("百分位与分布", "Percentiles & distribution"), "percentiles"));
      if (state.cost && kind !== "turn") tiles.push(insDetailRow(kind, L("计价覆盖", "Pricing coverage"), "cost"));
      if (extras.toolsHtml && !rep.tool_calls) tiles.push(extras.toolsHtml);
      if (!rep.retries && x.retries > 0 && (kind !== "turn" || x.tools_source === "turn_usage"))
        tiles.push(insExtRow(ttEsc(L("重试", "Retries") + (extras.uaMainOnly ? L("（仅主）", " (main)") : "")), ttEsc(countFmt(x.retries))));
      if (!rep.tool_errors && x.tool_errors > 0 && (kind !== "turn" || x.tools_source === "turn_usage"))
        tiles.push(insExtRow(ttEsc(L("错误", "Errors") + (extras.uaMainOnly ? L("（仅主）", " (main)") : "")), ttEsc(countFmt(x.tool_errors))));
      if (extras.codeHtml) tiles.push(extras.codeHtml);
      if (!tiles.join("")) return "";
      return '<div class="zu-ins-ext"><div class="zu-ext-grid">' + tiles.join("") + '</div></div>';
    }
    /* 分析壳（v711 3.1）：普通四卡收敛为「模型排行 | 趋势分析」，全部项目为「项目排行 | 模型排行 | 趋势分析」；
     * 本地视图与图表能力彻底解耦、三档密度可见性一致；趋势不可用时显示静态真实原因而非假 Tab。 */
    function statAnalysisShell(kind, view, detailHtml, headRightHtml, entries) {
      var k = statAnaKind(kind);
      var unavail = typeof statChartUnavailableReason === "function" ? statChartUnavailableReason() : null;
      var chartable = !unavail;
      var baseTabs = entries || (k === "all_projects"
        ? [["projects", L("项目排行", "Project ranking")], ["models", L("模型排行", "Model ranking")]]
        : [["models", L("模型排行", "Model ranking")]]);
      var tabs = baseTabs.slice();
      if (chartable) tabs.push(["trend", L("趋势分析", "Trend analysis")]);
      var isChartView = chartable && view === "trend";
      var btns = tabs.map(function (tb) {
        var on = tb[0] === view;
        return '<button type="button" class="zu-ana-tab' + (on ? " on" : "") + '" data-zu-ana-view="' + tb[0] + '"' +
          ' role="tab" aria-selected="' + (on ? "true" : "false") + '">' + ttEsc(tb[1]) + '</button>';
      }).join("");
      /* 体与 tab 同门控（chartable）：远端/移动端/无能力即使误传 trend 视图也回明细块 */
      /* v663：loading 占位沿用切换前分析体高度（56–720px 钳制），tab 来回切换高度平滑；
       * v711：分析区收敛后 isChartView 只剩 trend（原 rankpane 分支随「明细|排行」子 Tab 退役）。
       * v716：裸文本 Loading 换统一结构化骨架（与 mount/render 同一标记），aria-busy
       * 标记加载中；v663 高度预留只在骨架阶段生效，成功/终态由 render 清除。 */
      var loadMin = statAnaPrevBodyH > 40 ? ' style="min-height:' + Math.max(56, Math.min(Math.round(statAnaPrevBodyH), 720)) + 'px"' : "";
      var body = isChartView ? '<div class="zu-chart-section zu-ana--trendpane"' + loadMin + ' data-zu-chart-kind="' + escAttr(kind) + '" aria-live="polite" aria-busy="true">' +
        zuChartLoadingMarkup(L, statChartSkeletonRanks(kind)) + '</div>' :
        '<div class="zu-ana-detail">' + detailHtml + '</div>';
      var showTabs = tabs.length > 1;
      var unavailHtml = !chartable
        ? '<span class="zu-ana-unavail" data-zu-trend-unavail="' + escAttr(unavail.code) + '" title="' + escAttr(unavail.text) + '">' + ttEsc(unavail.text) + '</span>'
        : "";
      var headRight = !chartable ? unavailHtml : (isChartView ? "" : (headRightHtml || ""));
      var leftPart = showTabs
        ? '<span class="zu-ana-tabs" role="tablist" aria-label="' + escAttr(L("分析视图", "Analysis view")) + '">' + btns + '</span>'
        : '<span class="zu-ana-single-title">' + ttEsc(tabs[0][1]) + '</span>';
      var head = '<div class="zu-ana-head">' + leftPart + headRight + '</div>';
      return '<div class="zu-ana' + (kind === "today" ? " zu-ana--today" : "") + '" data-zu-ana-kind="' + escAttr(k) + '">' +
        head + body + '</div>';
    }
    /* v202 本轮/今日 tooltip 的模型明细块（与会话/项目 rt-models 同构：token·次数·费用·?） */
    function modelsBlock(models) {
      return (models && models.length)
        ? '<div class="rt-models">' + models.map(function (m1) {
            return '<div class="rt-row"><b class="zu-model-fit" title="' + escAttr(m1.model || L("未知模型", "unknown")) + '">' + ttEsc(m1.model || L("未知模型", "unknown")) + '</b><span>' +
              ttEsc(fmt(m1.total) + L(" token · ", " token · ") + countFmt(m1.requests || 0) + L("次", " req") +
                L(" · ", " · ") + modelTpsText(m1) +
                (state.cost && typeof m1.cost_usd === "number" ? L(" · ", " · ") + fmtMoney(m1.cost_usd) : "")) +
              /* v534：改走 fxqIcon 单模型语境（同款 providers 随 data-rates 捎带，气泡不少行） */
              (state.cost && typeof m1.cost_usd === "number" ? fxqIcon([m1]) : "") + "</span></div>";
          }).join("") + "</div>"
        : "";
    }
    /* v253 本轮/今日合计 tooltip 的「模型明细」表格（v288 起会话累计卡并入本实现；样式同项目累计统计卡：
     * zu-pj-mhead 标题 + 四列 zu-stat-table；数据同源 _scope_models_cost 已降序，
     * 此处对副本防御性重排不改快照原数组；费用列随 state.cost 门控、缺失显 "—"；
     * 空明细/旧快照缺字段整块不渲染。精简摘要的 rt-models 行式（modelsBlock）保留。 */
    /* v534：表头/行拆出（statModelsHead/statModelsRows），排序点击原地重建与 html()
     * 渲染共用同一产出；排序改走 statSorted（副本、按「数组引用+排序键」缓存）；
     * Token 数值旁及 title 带占比（分母=本卡 total，不是已显示模型之和）。tools 卡仍走
     * statTable，不受影响。 */
    /* ---------- v670 模型排行（Magpie 风格，四卡共用）----------
     * 三层行结构：名称+主指标 / 微型占比条 / 辅助统计。取色走图表身份色（zuChartColor，
     * 同一模型与柱状/折线图同色）；占比条分母=完整模型集合按指标的原始数值合计
     * （avg_tps 不可加，用有效最大值相对比较），排序/折叠/展开不改变分母；
     * 排序复用 statSortSt/statSorted（原始精度、缺失置末、名称稳定次键）。
     * 行点击选中与图表分析联动（statChartState.picked.groupKey/highlight 同源）。 */
    function statRankMetricOf(src) {
      var st = statSortState(src);
      return (st && st.k) || "total";
    }
    function statRankDirOf(src) {
      var st = statSortState(src);
      return (st && st.dir) || "desc";
    }
    /* 完整模型集合的占比分母：可加指标（total/requests/cost）取原始数值合计，
     * avg_tps 取有效值（有限正数）最大值；无有效数据返回 null（不画条不出占比）。 */
    function statRankDen(models, k) {
      var sum = 0, max = 0, any = false;
      for (var i = 0; i < models.length; i++) {
        var m1 = models[i] || {};
        if (k === "avg_tps") {
          var v = m1.avg_tps;
          if (typeof v === "number" && isFinite(v) && v > 0) { max = Math.max(max, v); any = true; }
          continue;
        }
        var u = k === "requests" ? m1.requests : (k === "cost" ? m1.cost_usd : m1.total);
        if (typeof u === "number" && isFinite(u) && u >= 0) { sum += u; any = true; }
      }
      if (!any) return null;
      return k === "avg_tps" ? (max > 0 ? max : null) : sum;
    }
    function statRankShareText(val, den) {
      if (den == null || !(den > 0) || typeof val !== "number" || !isFinite(val) || val < 0) return "";
      if (val === 0) return "";   /* v727（v670 守卫修复）：0 值模型不出占比——v723b 的「<1%」只给极小非零，零值显示 <1% 是误导 */
      var pct = Math.round(val / den * 100);
      return pct > 0 ? pct + "%" : "<1%";   /* v723b（用户实报）：不足 1% 明示 <1%，不再静默消失 */
    }
    function statRankPrimary(m1, k) {
      if (k === "requests") return { text: countFmt(m1.requests || 0), raw: String(m1.requests || 0) };
      if (k === "avg_tps") {
        var t = modelTpsText(m1);
        return { text: t, raw: (t === "—") ? "" : String(m1.avg_tps) };
      }
      if (k === "cost") {
        var ok = typeof m1.cost_usd === "number" && isFinite(m1.cost_usd);
        return { text: ok ? fmtMoney(m1.cost_usd) : "—", raw: ok ? String(m1.cost_usd) : "" };
      }
      return { text: fmt(m1.total || 0), raw: String(m1.total || 0) };
    }
    /* 单行三层结构；on=选中；interactive=多模型才可点选（单模型选中无意义） */
    function statRankRow(src, m1, den, interactive) {
      var k = statRankMetricOf(src);
      var name = m1.model || L("未知模型", "unknown");
      var colorCls = "zu-chart-color-" + (typeof zuChartColor === "function" ? zuChartColor("model", JSON.stringify([name])) : 0);   /* v674.1（m3）：与图表 colorKey=JSON([modelKey]) 同构输入 */
      var on = statRankPick[src] === name;
      var prim = statRankPrimary(m1, k);
      var primTitle = prim.raw ? escAttr(prim.raw) : "";
      /* 占比条与右侧占比：可加指标按占分母比例；avg_tps 不出占比（相对条已由分母=max 承载） */
      var val = k === "requests" ? m1.requests : (k === "cost" ? m1.cost_usd : (k === "avg_tps" ? m1.avg_tps : m1.total));   /* v674.2：avg_tps 条宽用速度值（复审 m-4 断言抓到的真缺陷：曾用 total 算条宽恒满格） */
      var additive = k !== "avg_tps";
      var barW = 0, share = additive ? statRankShareText(val, den) : "";
      if (den != null && den > 0 && typeof val === "number" && isFinite(val) && val > 0) barW = Math.max(1, Math.min(100, Math.round(val / den * 100)));   /* v723b（用户实报）：round 到 0 曾让 fill 无 width 样式默认撑满=满格假象，正份额至少 1% */
      var l2r = "";
      if (share) l2r += '<span>' + ttEsc(share) + '</span>';
      if (state.cost && typeof m1.cost_usd === "number" && isFinite(m1.cost_usd)) {
        l2r += (l2r ? '<i class="zu-turn-sep">·</i>' : "") + '<span>' + ttEsc(fmtMoney(m1.cost_usd)) + '</span>' + fxqIcon([m1]);
      }
      return '<div class="zu-mr-row' + (on ? " on" : "") + '"' +
        (interactive ? ' role="button" tabindex="0" aria-pressed="' + (on ? "true" : "false") + '" data-zu-rank-pick="' + escAttr(name) + '"' : "") +
        ' data-zu-rank-src="' + escAttr(src) + '">' +
        '<div class="zu-mr-l1"><i class="zu-mr-dot ' + colorCls + '"></i>' +
        '<span class="zu-mr-name zu-model-fit" title="' + escAttr(name) + '">' + ttEsc(name) + '</span>' +
        '<span class="zu-mr-val"' + (primTitle ? ' title="' + primTitle + '"' : "") + '>' + ttEsc(prim.text) + '</span></div>' +
        '<div class="zu-mr-bar" aria-hidden="true">' + (barW > 0 ? '<i class="zu-mr-fill ' + colorCls + '" style="width:' + barW + '%"></i>' : "") + '</div>' +   /* v727：零值不出占比条（v670 守卫），fill 只在有宽度时渲染 */
        /* v719b（用户实报）：模型排行辅助行的 t/s 数值改「均速」同款档位色——v660 注释
         * 说好的「调用方按 tpsBand 十档包 span」一直没做，此处对齐均速 KPI 形态
         * （<b class="档位类">数值</b> t/s）；无效值退 modelTpsText 的「—」纯文本。 */
        '<div class="zu-mr-l2"><span class="zu-mr-l">' + ttEsc(countFmt(m1.requests || 0) + L(" 次请求", " requests") + L(" · ", " · ")) +
        (typeof m1.avg_tps === "number" && isFinite(m1.avg_tps) && m1.avg_tps > 0 && typeof tpsBand === "function" && tpsBand(m1.avg_tps)
          ? '<b class="' + tpsBand(m1.avg_tps).cls + '">' + ttEsc(m1.avg_tps.toFixed(1)) + '</b>' + ttEsc(L(" t/s", " t/s"))
          : ttEsc(modelTpsText(m1))) + '</span>' +
        (l2r ? '<span class="zu-mr-r">' + l2r + '</span>' : "") + '</div>' +
        '</div>';
    }
    function statRankRows(src, models) {
      var fullList = statSorted(src, models, statModelName);
      var k = statRankMetricOf(src);
      var den = statRankDen(fullList, k);
      var interactive = fullList.length > 1;
      var shown = statRankExpand[src] ? fullList : fullList.slice(0, zuDetailSlice(6));
      return shown.map(function (m1) { return statRankRow(src, m1, den, interactive); }).join("");
    }
    function statRankMoreLabel(src) {
      var c = statSortCtx[src] || {};
      var n = (c.list || []).length;
      var expanded = !!statRankExpand[src];
      if (expanded) return ttEsc(L("收起模型排行", "Collapse model ranking")) + " ⌃";
      /* 上游截断且带真实总数时区分已加载与全部，不把不完整数据称作全部 */
      if (typeof c.modelsTotal === "number" && c.modelsTotal > n)
        return ttEsc(L("展开已加载 " + n + " 个模型", "Expand loaded " + n + " models")) + " ⌄";
      return ttEsc(L("查看全部 " + n + " 个模型", "View all " + n + " models")) + " ⌄";
    }
    function statModelRank(models, src, cardTotal, modelsTotal, noTitle) {
      if (!models || !models.length) return "";
      statSortCtx[src] = { list: models, total: cardTotal, modelsTotal: modelsTotal };
      var fullList = statSorted(src, models, statModelName);
      var multi = fullList.length > 1;
      /* v321/8.2：单页签视图壳层已有「模型排行」标题——体层不再重复（all_projects
       * 多 Tab 无壳单标题，体层标题保留） */
      if (noTitle) multi = false;
      var k = statRankMetricOf(src), dir = statRankDirOf(src);
      var opt = function (v, label) {
        return '<option value="' + v + '"' + (k === v ? ' selected' : '') + '>' + ttEsc(label) + '</option>';
      };
      /* v711（02_UI_SPEC §3）：单模型不渲染空排序工具栏（计数已由 .zu-ana-head 右侧承载） */
      var head = multi
        ? '<div class="zu-mr-head"><span class="zu-mr-title">' + ttEsc(L("模型排行", "Model ranking")) + '</span>' +
          '<span class="zu-mr-tools">' +
          '<select class="zu-mr-sort" data-zu-mr-metric="' + escAttr(src) + '" aria-label="' + escAttr(L("排序指标", "Rank metric")) + '">' +
          opt("total", L("Token 用量", "Tokens")) + opt("requests", L("请求次数", "Requests")) +
          opt("avg_tps", L("平均速度", "Avg speed")) +
          (state.cost ? opt("cost", L("预估费用", "Est. cost")) : "") +
          '</select>' +
          '<button type="button" class="zu-mr-dir" data-zu-mr-dir="' + escAttr(src) + '" aria-label="' +
          escAttr(dir === "asc" ? L("切为降序", "Sort descending") : L("切为升序", "Sort ascending")) + '">' + (dir === "asc" ? "↑" : "↓") + '</button></span></div>'
        : "";
      var sliceN = zuDetailSlice(6);
      var more = (fullList.length > sliceN)
        ? '<button type="button" class="zu-mr-more" data-zu-mr-more="' + escAttr(src) + '" aria-expanded="' + (statRankExpand[src] ? "true" : "false") + '">' + statRankMoreLabel(src) + '</button>'
        : "";
      return '<div class="zu-mrank">' + head +
        '<div class="zu-mr-body" data-zu-mr-rows="' + escAttr(src) + '">' + statRankRows(src, models) + '</div>' +
        more + '</div>';
    }
    /* 排序指标/方向变化：原地重建排行行（排序态在 statSortSt，行集合与展开态不变） */
    function statRankApply(src) {
      if (typeof tip === "undefined" || !tip || !tip.querySelector) return;
      var c = statSortCtx[src];
      if (!c || !c.list || !c.list.length) return;
      var body = tip.querySelector('[data-zu-mr-rows="' + src + '"]');
      if (!body) return;
      body.innerHTML = statRankRows(src, c.list);
      if (typeof fitModelNames === "function") { try { fitModelNames(body); } catch (e) { } }
    }
    /* v248：KPI 费用 ? 图标随卡携带模型上下文——data-model/data-rates=按用量最多模型、
     * data-mcount=模型数、data-mscope=计价范围名词（气泡多模型时显示「计价范围」行）。
     * 不再借快照根部 last（全局最近会话的模型，悬浮会话≠它时张冠李戴）；
     * 无模型明细（轻量行/旧快照/远端旧行）退回裸图标=气泡不显模型行。 */
    function fxqIcon(models, scopeText) {
      var ms = (models && models.length) ? models : null;
      if (!ms) return FXQ_ICON;
      var top = ms.slice().sort(function (a, b) { return (b.total || 0) - (a.total || 0); })[0] || {};
      /* v534：同名模型多供应商时，providers 数量
       * 随牌价副本进气泡（zusage 把 providers 放在模型行、tier 放在 rates；data-rates 是
       * 气泡上下文的既有传输通道，这里浅拷贝捎带，不改快照结构）。 */
      var ratesOut = top.rates;
      if (top.rates && top.providers > 1) {
        ratesOut = {};
        for (var rk in top.rates) ratesOut[rk] = top.rates[rk];
        ratesOut.providers = top.providers;
      }
      return FXQ_ICON.replace('class="tip-fxq"', 'class="tip-fxq" data-model="' + escAttr(top.model || "") + '"' +
        (ratesOut ? ' data-rates="' + escAttr(JSON.stringify(ratesOut)) + '"' : "") +
        ' data-mcount="' + ms.length + '"' +
        (scopeText ? ' data-mscope="' + escAttr(scopeText) + '"' : ""));
    }
    /* v301 三张统计卡共用 KPI 图标：统一外框（16px / stroke 1.8 / currentColor /
     * aria-hidden）+ 路径表复用，避免多处维护相同 SVG 串。语义=层叠总量/输入下箭头/
     * 输出上箭头/时钟耗时/闪电延迟/循环重试/表盘速度/硬币费用 + v301.1 补齐本轮/
     * 会话卡：沙漏总耗时/气泡轮对话。色随文字（标签灰），不做高饱和装饰，不参与焦点。 */
    var KPI_ICON_PATHS = {
      total: '<path d="m12 3-9 5 9 5 9-5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/>',
      input: '<path d="M12 3v13"/><path d="m7 11 5 5 5-5"/><path d="M4 21h16"/>',
      output: '<path d="M12 21V8"/><path d="m7 13 5-5 5 5"/><path d="M4 3h16"/>',
      duration: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      latency: '<path d="M13 2 4 13h7l-1 9 10-12h-7V2Z"/>',
      retry: '<path d="M20 11a8 8 0 1 0-2.3 5.6"/><path d="M20 4v7h-7"/>',
      speed: '<path d="M4.9 19a9 9 0 1 1 14.2 0"/><path d="m12 14 4-5"/><circle cx="12" cy="14" r="1"/>',
      cost: '<ellipse cx="12" cy="5" rx="7" ry="3"/><path d="M5 5v6c0 1.7 3.1 3 7 3s7-1.3 7-3V5"/><path d="M5 11v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
      elapsed: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
      turns: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
      requests: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
      models: '<path d="M4 4h6v6H4z"/><path d="M14 4h6v6h-6z"/><path d="M4 14h6v6H4z"/><path d="M14 14h6v6h-6z"/>',
      tools: '<path d="M14.5 2.5a6 6 0 0 0-5.6 8.1L3.3 16.2a3.2 3.2 0 0 0 4.5 4.5l5.6-5.6a6 6 0 0 0 8.1-5.6l-4.1 3-3.8-3.8 3-4.1a6 6 0 0 0-2.1-2.1z"/>',
      sessions: '<path d="M7.5 3h12a2 2 0 0 1 2 2v10M4.5 7h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5.5 2V9a2 2 0 0 1 2-2z"/>',
      projects: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l2 2h7.3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>'
    };
    function kpiIco(name, size) {
      var s = size || 16;
      return '<svg class="zu-kpi-ico" viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        (KPI_ICON_PATHS[name] || "") + '</svg>';
    }
    /* ---------- RaxBox Performance 2.0 · HUD V4 实例装配 ----------
     * HUD 是速度格 tooltip 的内容：07 的两条产出路径（html() 整条渲染的数据库回退分支、updateLive 每拍的
     * buildLiveTip）在 HUD 模式下改产出 HUD 串（"\x01" 前缀的结构化 HTML），经典卡的构造原样保留——
     * 经典模式与 HUD 里的「经典速度卡」入口都走它。hudSt 是本实例的 HUD 运行态（05-perf-hud-core），
     * 实例一级声明、随实例销毁；对 05 分片的调用一律 typeof 守卫（VM 切片沙箱可只装 07/08）。
     * 输入只取实例闭包里已有的真实视图（桥的真实视图、tracker 状态、本窗格会话行、子代理槽位），不做新观测。 */
    var hudSt = (typeof zuHudState === "function") ? zuHudState() : null;
    function zuHudWant() {
      return !!hudSt && typeof zuHudOn === "function" && zuHudOn();   /* V4.4：HUD 是唯一正式视图（§23），经典卡切换已退役 */
    }
    function zuHudInput(speedView, live) {
      var sess = (lastView && lastView.session) || {}, lt = (lastView && lastView.last_turn) || {}, h = bridge.handle;
      var input = { now: Date.now(), speedView: speedView || null, stats: liveStatsCur || null, live: !!live,
        sess: sess, lt: lt, sid: String(sess.sid || pickedSid || ""),
        subSlots: subRate.slots, subList: (lastSub && lastSub.list) || [],
        c2t: h ? h.charsPerToken : 0, turnKey: bridge.turnId || "",
        remote: !!sess.remote,
        stale: !!(sess.remote && (sess.remote_stale || sess.remote_error || sess.remote_missing)),
        sameTurn: !!(bridge.turnId && lt && lt.turn_id && lt.turn_id === bridge.turnId),
        /* 请求级明细只在 HUD 真开着（或即将打开）时才去问主进程：关着时不发请求 */
        enrichWant: hudPrewarmNow ||
          !!(typeof tip !== "undefined" && tip && tip.style && tip.style.display === "block" && typeof tipSig !== "undefined" &&
          String(tipSig).indexOf("zu-perf-hud") > 0) ||
          !!(typeof tpsTip !== "undefined" && tpsTip && tpsTip.style.display === "block" && typeof tpsTip.__zuTipSig === "string" &&
            tpsTip.__zuTipSig.indexOf("zu-perf-hud") > 0),
        fmt: { time: zuSpTime, num: zuSpNum, tok: fmt, count: countFmt },
        /* V4.4 §22：洞察入口直达扩展 performance 视图（复用现有 open-ext-view 路由）；
         * 能力门与 trace 面板「在扩展中打开」同款（nativeContext），不可用就不出图标 */
        centerAvail: typeof zuFeatureEnabled !== "function" || zuFeatureEnabled("nativeContext") };
      return input;
    }
    /* V4.5 验收反馈（12-18 用户：最近档「读取中」较长）：常驻 Python 闲置 3 分钟自退，冷启动查询要
     * 1.5～2.5 秒——第一次悬停不该等它。会话就绪后预热一次 perf-recent（每会话一次，单飞；缓存在实例侧
     * 跨开关浮层存活，过期后本就「先画旧数据再后台刷新」）。后台/最小化窗口不预热。 */
    var hudPrewarmSid = "", hudPrewarmNow = false, hudPrewarmTimer = null;
    /* 汇总档（今天／7 天／30 天）预热：会话就绪 40 秒后、面板关着、明细已就绪时，把三个档的汇总各查一次
     * （30 天扫描实测 ~0.9 秒）。放 40 秒后＝用户此刻多半还没开面板；不满足条件就顺延重试（每次 60 秒、至多
     * 4 次）——正在用面板时切档自会查询，不丢这一轮预热。每会话一轮。 */
    var ZU_HUD_OV_PREWARM_RANGES = ["today", "7d", "30d"];
    var hudPrewarmOvTimer = null, hudPrewarmOvDone = false, hudPrewarmOvTries = 0;
    function zuHudHudPanelOpen() {   /* 主浮层或精简 chip 的浮层正显示性能 HUD（chip 浮层同用 tpsTip，要看内容认） */
      var t2 = typeof tpsTip !== "undefined" ? tpsTip : null;
      return !!(tip && tip.style && tip.style.display === "block") ||
        !!(t2 && t2.style && t2.style.display === "block" && t2.querySelector && t2.querySelector(".zu-perf-hud"));
    }
    function hudPrewarmOvDefer() {   /* 有界顺延：至多 4 次（约 4 分钟）后放弃；看不见／明细未就绪／面板开着都再等一拍，不静默丢弃 */
      hudPrewarmOvTries++;
      if (hudPrewarmOvTries > 4) { hudPrewarmOvDone = true; return; }
      if (!hudPrewarmOvTimer) hudPrewarmOvTimer = setTimeout(function () { hudPrewarmOvTimer = null; zuHudPrewarmOverview(); }, 60000);
    }
    function zuHudPrewarmOverview() {
      if (hudPrewarmOvDone) return;
      if (typeof document === "undefined" || !document.visibilityState || document.visibilityState !== "visible" ||
          !(hudSt && hudSt.model && hudSt.model.enrich === "ready") || zuHudHudPanelOpen()) { hudPrewarmOvDefer(); return; }
      hudPrewarmOvDone = true;
      for (var i = 0; i < ZU_HUD_OV_PREWARM_RANGES.length; i++) {
        try { if (typeof zuHudOverviewEnsure === "function") zuHudOverviewEnsure(hudSt, { range: ZU_HUD_OV_PREWARM_RANGES[i], sid: hudSt.shownSid || "" }, Date.now()); } catch (eOv) { }
      }
    }
    function zuHudPrewarmTick() {
      if (typeof document === "undefined" || !document.visibilityState || document.visibilityState !== "visible") return;
      var sid = String((hudSt && hudSt.shownSid) || (lastView && lastView.session && lastView.session.sid) || pickedSid || "");
      if (!sid || sid === "draft" || hudPrewarmSid === sid) return;
      if (hudSt && hudSt.model && hudSt.model.sid === sid && hudSt.model.enrich && hudSt.model.enrich !== "none") { hudPrewarmSid = sid; return; }   // 本会话已有数据／在途／已降级：等打开装配（关面板不重建模型，旧会话状态不替新会话记账）
      if (hudPrewarmTimer) return;
      hudPrewarmTimer = setTimeout(function () {
        hudPrewarmTimer = null;
        if (hudPrewarmSid === sid) return;
        if (typeof document === "undefined" || !document.visibilityState || document.visibilityState !== "visible") return;   // 排程后转后台：不记账，可见后再由 tick 重排
        if (zuHudHudPanelOpen()) { hudPrewarmSid = sid; return; }   // 开着（主浮层或 chip）：打开装配在发
        hudPrewarmSid = sid; hudPrewarmNow = true;
        hudPrewarmOvDone = false; hudPrewarmOvTries = 0;   // 汇总预热预算按会话记账（复审 12-18：实例级不复位会锁死长命实例的后续会话）
        try {
          if (typeof zuHudBuild === "function") zuHudBuild(null, false);
          if (!hudPrewarmOvDone && !hudPrewarmOvTimer) hudPrewarmOvTimer = setTimeout(function () { hudPrewarmOvTimer = null; zuHudPrewarmOverview(); }, 40000);
        } catch (ePw) { } finally { hudPrewarmNow = false; }
      }, 1200);
    }
    function zuHudBuild(speedView, live, pinned) {
      if (!hudSt || typeof zuHudModel !== "function" || typeof zuHudHtml !== "function") return null;
      var input = zuHudInput(speedView, live);
      if (typeof zuHudSessionSwitched === "function") zuHudSessionSwitched(input.sid);   // 窗格换了会话：固定着的 HUD 收起；之后照常为新会话装配
      if (typeof zuHudPrepare === "function") zuHudPrepare(hudSt, input);
      input.pinned = arguments.length > 2 ? !!pinned : !!tip.__zuHudPinned;
      hudSt.model = zuHudModel(input);
      /* V4.1：悬停联动会改内容高度，联动后立刻重定位（底边仍钉在速度格上方），不等下一拍。精简 chip 的浮层
       * （11）装模型后把它换成贴 chip 的那个——谁的浮层在显示，就以谁为准 */
      hudSt.reposition = function () { if (typeof tipFor !== "undefined" && tipFor && typeof positionTip === "function") positionTip(tipFor, false); };
      return zuHudHtml(hudSt.model);
    }
    function buildLiveTip(speedView) {
      /* HUD 模式下速度格的 tooltip 内容是性能 HUD；HUD 判不了（返回 null）或正在显示「经典速度卡」时落回经典 */
      if (typeof zuHudWant === "function" && zuHudWant()) {
        var hudLive = zuHudBuild(speedView, true);
        if (hudLive) return "\x01" + hudLive;
      }
      return buildLiveTipLegacy(speedView);
    }
    function zuHudDbTip(legacyTip) {
      /* 数据库回退分支（未亲历完成的会话）：HUD 模式换成 HUD，经典串留作「经典速度卡」入口的内容 */
      if (typeof zuHudWant !== "function" || !zuHudWant()) return legacyTip;
      var hudDb = zuHudBuild(null, false);
      if (!hudDb) return legacyTip;
      return "\x01" + hudDb;
    }
    /* v97：live chip（生成速度）的 tooltip 内容——子代理速率是渲染端实时状态（不在泵
     * 快照里），html() 整条渲染与 updateLive 原地改字两条路径都要能生成，抽出共用。
     * 运行中的每个子代理一行（…sid4 · 估 X t/s），并行 ≥2 个时先给合计行；v846 起不
     * 限工具态，主会话生成/思考期有新鲜槽位同样列出（issue 1009）。 */
    function buildLiveTipLegacy(speedView) {   /* 重落线（#863 merge）：名字让给 HUD 包装器，经典实现改 Legacy */

      /* v215 速度统计卡 live 态：scope=生成中估算；主读数=状态词/估算值（speedView.cls
       * 档位色）；sub=最近一轮真实值。保留子代理槽位明细与两侧口径说明（各自真实口径）。
       * v232：快照带 speed_segs 时右列改画「最近 17 段」柱状图（最近一段由最新柱承载，
       * sub 右格只在无图表的旧快照回退布局保留），柱级悬停/焦点经 speedTipRebuild 重建。 */
      var isTool = speedView && speedView.phase === "tool";
      var isThink = speedView && speedView.phase === "thinking";
      var mainText = speedView ? speedView.text : "—";
      var mainCls = speedView && speedView.cls ? speedView.cls : "";
      var noUnit = isTool || isThink || !speedView || typeof speedView.rate !== "number";
      var segs = speedSegsOf(lastView && lastView.session);
      var hasChart = !!(segs && segs.length);
      var segSess = (lastView && lastView.session && lastView.session.sid) || "";
      if (speedTipSess !== segSess) {   // 会话切换：v240 起回未悬停；v254 筛选态一并复位，不串上一 pane 的选择
        speedTipSess = segSess; speedChartHover = -1;
        if (typeof speedSel !== "undefined" && speedSel) {
          speedSel.range = "recent"; speedSel.period = "recent"; speedSel.dim = "time"; speedSel.focus = "";
          /* v384 V3：模型筛选/弹出层/展开态随会话切换一并复位，不串上一 pane */
          if (typeof spd3FilterAuto === "function") speedSel.filt = spd3FilterAuto();
          speedSel.pop = { open: false, query: "" };
          speedSel.mon = null; speedSel.mpop = { open: false, y: 0 };   /* v479：所选月与月历弹层随会话切换复位 */
        }
      }
      /* v218 修复：zuBarSpeedView 从不返回 latest 字段，右格恒缺（用户实测「缺少最近
       * 一段的生成速度」）。改取泵快照最近一段真实值（last.tps，与 fallback 完成态
       * 右格同口径、同文案「最近一段」）。v232：有图表时该读数由最新柱承载。 */
      var subLabel = "", subVal = "";
      var dbTps3 = (lastView && lastView.last && typeof lastView.last.tps === "number" &&
        isFinite(lastView.last.tps) && lastView.last.tps > 0) ? lastView.last.tps : 0;
      if (dbTps3 && !hasChart) {
        subLabel = L("最近一段", "Latest segment");
        subVal = (dbTps3 % 1 ? dbTps3.toFixed(1) : String(dbTps3));
      }
      /* v222：时间范围行取会话累计口径（lastView.session，与会话累计 tooltip 同源）；
       * 会话起点缺失（远端轻量行/旧快照）整行不渲染。 */
      var liveSpan = speedSpan(lastView && lastView.session ? lastView.session.started : 0,
                               lastView && lastView.session ? lastView.session.last_at : 0);
      var basisText = [];
      if (speedView && speedView.phase) {
        basisText.push(L("按文本增量算出的字符/s，除以「每 token 字符数」估算 tok/s；该比例取自本会话最近一次完成的真实轮次，随每轮刷新（首轮无样本时用粗略默认值）",
          "estimated from the text-delta chars/s divided by a chars-per-token ratio; the ratio is calibrated from this session's most recently completed turn and refines each turn (a rough default is used before the first sample)"));
        basisText.push(L("子智能体运行期间按各自会话文本增量同款估算，主 chip 显示合计；运行中的请求未入本地库，思考文本不外显时无速率、只显示状态词",
          "while sub-agents run, each is estimated the same way from its own session text deltas and the bar chip shows their sum; in-flight requests are not in the local DB yet, and when thinking text is not exposed there is no rate, only the status word"));
      } else {
        basisText.push(speedView && speedView.kind === "avg"
          ? L("Σ输出（含思考）÷ 生成耗时", "Σoutput (thinking incl.) ÷ generation time")
          : L("本轮完成 · 真实值：输出 tokens（含思考）÷ 模型生成时长；本轮缺口径时回退数据库最近一段值",
          "Turn completed · actual: output tokens (thinking incl.) ÷ model generation time; falls back to the latest DB segment when this turn's basis is missing"));
      }
      if (hasChart) {
        basisText.push(L("最近 10 轮：每轮（一次提问的全部模型请求）按 Σ有效输出 ÷ Σ生成耗时加权的真实速度，按完成顺序从旧到新展示；工具等待不计，不含子代理。",
          "Last 10 turns: weighted real speed of each completed turn (all its model requests, Σrated output ÷ Σgeneration time), oldest → newest; tool waits excluded, sub-agents excluded."));
      }
      function extraHtml() {
        /* v846（issue 1009）：明细不再锁工具态——主会话生成/思考期同样列出（后台子
         * 代理在主会话跑正文时也看得见各自速度与合计）；仍只由槽位新鲜度驱动（3 秒
         * 内，含时钟回拨下界，与 08 分片 subRateRecompute 同口径），无槽位时不出行。 */
        var out = "";
        var sids = [], now = Date.now();
        for (var sid in subRate.slots) sids.push(sid);
        sids.sort();
        var fresh = 0;
        for (var i = 0; i < sids.length; i++) {
          var sl = subRate.slots[sids[i]];
          if (sl.rate != null && now - sl.at >= 0 && now - sl.at <= 3000) fresh++;
        }
        if (sids.length) {
          if (fresh > 1) out += '<div class="zu-stat-note">' + escHtml(L("合计 估 ", "Sum est ") + subRate.sum.rate.toFixed(1) + L(" t/s（", " t/s (") + fresh + L(" 个）", " running)")) + '</div>';
          for (var j = 0; j < sids.length; j++) {
            var s2 = subRate.slots[sids[j]];
            var tail = String(sids[j]).slice(-4);
            out += '<div class="zu-stat-note">' + escHtml(L("子代理 …" + tail + " ", "agent …" + tail + " ") +
              (s2.rate != null && now - s2.at <= 3000 ? L("估 ", "est ") + s2.rate.toFixed(1) + L(" t/s", " t/s") : L("估算中…", "estimating…"))) + '</div>';
          }
        }
        return out;
      }
      var foot = [L("数据来自 renderer 会话状态（只读桥），实时更新，不经过本地数据库轮询；生成中的数值为字符增量估算", "Data comes from the renderer session state via the read-only bridge, updating live, independent of local database polling; running values are estimated from text deltas")];
      /* v235：结构化状态直传（zuBarSpeedView 的 kind/statusText/…），思考态注入脑图标；
       * scope 标签按真实状态映射，不再一律写「生成中估算」——完成态标会话平均/本轮
       * 真实速度，工具/组/Skill/子代理/思考各归其位。 */
      var liveScopeMap = {
        tool: L("工具执行中", "Tool running"),
        toolgroup: L("工具组执行中", "Tool group running"),
        skill: L("Skill 执行中", "Skill running"),
        subagent: L("子代理运行中", "Sub-agents running"),
        thinking: L("思考中", "Thinking"),
        approval: L("等待审批", "Awaiting approval"),   /* v919 等待态与出错态 */
        question: L("等待回答", "Awaiting answer"),
        error: L("本轮出错", "Turn failed"),
        estimate: L("生成中（估算）", "Generating (est.)"),
        avg: L("会话平均", "Session average"),
        real: L("本轮实际速度", "Actual speed this turn")
      };
      var liveScope = speedView && speedView.kind && liveScopeMap[speedView.kind]
        ? liveScopeMap[speedView.kind]
        : (speedView && speedView.phase ? L("生成中估算", "Running estimate") : L("本轮完成 · 真实值", "Turn completed · actual"));
      var liveStatus = null;
      if (speedView && speedView.kind) {
        liveStatus = speedView;
        if (speedView.kind === "thinking") liveStatus.iconHTML = zuIcoThinking();
      }
      var opts = {
        scope: liveScope,
        status: liveStatus,
        main: mainText,
        mainCls: mainCls,
        noUnit: noUnit,
        subLabel: subLabel,
        sub: subVal,
        bandTag: speedView && speedView.band ? tpsBandText(speedView.band) : "",
        curCls: speedView && speedView.band ? speedView.cls : "",
        basisTitle: L("统计口径", "Basis"),
        basisText: basisText,
        timeStart: liveSpan ? liveSpan.start : "",
        timeEnd: liveSpan ? liveSpan.end : "",
        foot: foot,
        segs: segs,
        segsHover: speedChartHover,
        /* v250：悬停信息卡轮明细的格式化回调（bandHelpers 切片不可达本闭包）；费用行
         * 随 state.cost 门控（关时不传 fmtMoney → 明细行不带预估费用） */
        fmtTok: fmt,
        fmtCnt: countFmt,
        fmtMoney: state.cost ? fmtMoney : null
      };
      /* v232：柱级悬停/焦点改悬停段下标后经此闭包整卡重建（串里已带 cur/信息卡状态，
       * 与 updateLive 每写回 __tip 的链路同源；下一 tick 的 buildLiveTip 会覆盖闭包）。 */
      var v2selL = (typeof speedSel !== "undefined" && speedSel) ? speedSel
        : { range: "recent", period: "recent", dim: "time" };
      /* v268：帧缺轮表（serve 重启窗口）时以粘性兜底，杜绝 V2↔旧版闪回 */
      var v2h = (state.data && state.data.speed_history) ||
        (typeof lastSpeedHistory !== "undefined" && lastSpeedHistory) || null;
      /* v384：speed_days（全历史日桶）同源粘性帧；缺帧（旧 Python/serve 重启窗口）
       * 由 core 降级为轮表窗口并提示，不冒充全历史。 */
      var v2sd = (state.data && state.data.speed_days) ||
        (typeof lastSpeedDays !== "undefined" && lastSpeedDays) || null;
      var v2sess = (lastView && lastView.session) || {};
      /* V4.4 §23：经典速度卡（V3 整卡）退役——live 态的卡回退直接走 V2 速度统计卡
       * （speedCardHTML：HUD 不可用时的降级底座，§23.2 保留的公共展示载体）。 */
      speedTipRebuild = function () {
        opts.segsHover = speedChartHover;
        return '\x01' + speedCardHTML(opts) + extraHtml() + '</div>';
      };
      try { FATAL.spdTip = { t: Date.now(), src: "fb-live", pane: pid,
        turns: v2h && v2h.turns ? v2h.turns.length : -1,
        range: v2selL && v2selL.range, period: v2selL && v2selL.period,
        sid: String((v2sess && v2sess.sid) || "").slice(-8) }; } catch (_) { }
      return speedTipRebuild(speedChartHover, v2selL);
      function escHtml(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    }
    if (typeof zuRcMarked === "function") buildLiveTip = zuRcMarked("tip", buildLiveTip);   // v500：资源中心任务插桩（墙钟耗时，非 CPU；观测关闭时原样返回）
    /* 行内 SVG 线性图标（v54）：stroke 走 currentColor，颜色由 .ico 控制统一换色 */
    function ico(paths) {
      return '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + "</svg>";
    }
    /* ---------- v356 系统状态：格式解析 / 原地刷新（面串与 Tooltip 构建在 00 分片模块级，
     * 条面格通用链与精简 chip 的 body 级浮层共用同一产出；本闭包只做格式解析与 DOM 写入）。 */
    function sysFormatResolve() {
      var f = state.sysmonCfg.format;
      if (f === "full" || f === "compact" || f === "minimal") return f;
      /* auto：随窄宽档位（zu-tight→紧凑、zu-narrow→极简），档位切换由窄宽状态机钩子驱动重绘；
       * pill 无窄宽状态机恒 compact。显式档不自动改写用户偏好，空间不足走既有折叠链。 */
      if (state.theme === "pill") return "compact";
      if (bar.classList.contains("zu-narrow")) return "minimal";
      if (bar.classList.contains("zu-tight")) return "compact";
      return "full";
    }
    /* 原地刷新（__zusageSysmon 帧 / 窄宽档位切换共用）：只写变化的格面与 __tip，
     * 不整条 render；tooltip 开在本格时经 drawTip 签名幂等重建并保留磁盘表滚动位。 */
    function sysmonInstanceFrame() {
      var scope = typeof api !== "undefined" && api && typeof api.getScope === "function" ? api.getScope() : null;
      var projectPath = scope && scope.sid && !scope.identity ? scope.workspacePath || "" : "";
      return typeof sysmonProjectFrame === "function" ? sysmonProjectFrame(state.sysmonCfg, sysFrame, projectPath) : sysFrame;
    }
    function sysmonApplyFace() {
      var cells = main.querySelectorAll('.it[data-zu-key="sysmon"]');
      var scopedFrame = sysmonInstanceFrame();
      var face = sysmonFaceHtml(state.sysmonCfg, scopedFrame, sysFormatResolve());
      var tipStr = "\x01" + sysmonTipHtml(state.sysmonCfg, scopedFrame);
      for (var i = 0; i < cells.length; i++) {
        var el = cells[i];
        /* v728：面里有图标（源串自闭合、序列化不等），原比较恒真，等于每拍 innerHTML 整格重建；且数值每拍都变，
         * 光修对比也省不掉。改走 zuHtmlSync 原地同步：值走文字节点、预警色走 class，节点不换——插入节点会让
         * 宿主主区域整棵子树重算样式（见 01 分片）。切片沙箱无 01 分片时退回直接比较。 */
        if (typeof zuHtmlSync === "function") zuHtmlSync(el, face);
        else if (el.innerHTML !== face) el.innerHTML = face;
        if (el.__tip !== tipStr) el.__tip = tipStr;
      }
      if (typeof syncSysmonChip === "function") { try { syncSysmonChip(); } catch (e) { } }
      try {
        var prev = panel.querySelector(".zu-syscfg-prev");
        if (prev) {
          var cfgL = (state.sysmonCfg && state.sysmonCfg.thresholds) ? state.sysmonCfg : normalizeSysmonCfg(null);
          var pvHtml = sysmonPreviewHtml(cfgL, scopedFrame);   // v362：预览跟随显示格式，空状态/采集中注记同 buildPanel
          if (typeof zuHtmlSync === "function") zuHtmlSync(prev, pvHtml);   // v728：同格面，原地同步
          else if (prev.innerHTML !== pvHtml) prev.innerHTML = pvHtml;
        }
      } catch (e) { }
      if (tipFor && tipFor.dataset && tipFor.dataset.zuKey === "sysmon" && tip.style.display === "block") {
        var tbl = tip.querySelector(".zu-sys-vols"), st = tbl ? tbl.scrollTop : 0;
        drawTip(tipFor, true);
        var tbl2 = tip.querySelector(".zu-sys-vols");
        if (tbl2 && st) tbl2.scrollTop = st;
      }
    }
    function html(d) {
      var isMobile = typeof mobileMode !== "undefined" && mobileMode;
      var mobile = isMobile ? d.mobile : null;
      var sess = d.session || {}, lt = d.last_turn || {}, today = d.today || {}, last = d.last || {};
      var chartProject = sess.project || {};
      statDetailData.turn = { sessionId: sess.sid || "", turnEndedMs: lt.ended || 0, turnId: lt.turn_id || "", chartStamp: statChartStampUA("turn", lt) };
      statDetailData.session = { sessionId: sess.sid || "", chartStamp: statChartStampUA("session", sess) };
      statDetailData.today = { chartStamp: statChartStamp(today) };
      statDetailData.project = { sessionId: sess.sid || "", projectId: chartProject.project_id || "", directory: chartProject.directory || "", chartStamp: statChartStamp(chartProject) };
      statDetailData.all_projects = { chartStamp: statChartStamp(state.data && state.data.all_projects) };
      var tls = d.tools || { total: 0, errors: 0, list: [] };
      /* v534：排序态归属键——焦点会话+会话起点
       * 变化即整体复位（多实例闭包天然隔离窗口）；构建期数据引用随帧刷新 */
      var statOwner = (pickedSid || "") + ":" + (sess.started || 0);
      if (statOwner !== statSortOwner) {
        statSortOwner = statOwner; statSortSt = {}; statSortCache = {}; statSortCtx = {};
        statRankPick = {}; statRankExpand = {};   // v670：选中与展开随范围切换清理，不残留旧范围数据
      }
      /* v534-r2 F3：费用关→开不残留费用排序态——关闭期间把涉及费用列的排序态复位为
       * 默认（删除 cost 键），重开费用后首击按「首次激活 = 降序」处理，不会直接变升序。
       * statSortState 的 cost 守卫保留作渲染间隙的事件期防线（点击先于下一帧渲染时） */
      if (!state.cost) {
        for (var sk in statSortSt) if (statSortSt[sk] && statSortSt[sk].k === "cost") delete statSortSt[sk];
      }
      var items = [], tips = [], barItemKey = "system";
      function it(inner, tipContent, cls, attrs) {
        var interactive = cls === "zu-sub";
        var key = barItemKey;
        items.push('<' + (interactive
          ? 'button type="button" aria-label="' + L("子代理", "Sub-agents") + '"'
          : 'span tabindex="0"') +
          ' class="it' + (cls ? " " + cls : "") + '" data-zu-key="' + key + '"' + (attrs ? " " + attrs : "") + '>' + inner + (interactive ? "</button>" : "</span>"));
        tips.push({key: key, content: tipContent || null, index: tips.length});
      }
      function hasNumber(obj, key) { return !!obj && typeof obj[key] === "number" && isFinite(obj[key]); }
      function hasStats(obj, keys) {
        return !isMobile || !!obj && keys.every(function (k) { return hasNumber(obj, k); }) &&
          (!obj.models || obj.models.every(function (m) { return hasNumber(m, "total") && hasNumber(m, "requests"); }));
      }
      if (isMobile && (!mobile || mobile.state !== "ready")) {
        liveKindCur = "none"; livePhaseCur = ""; liveIconCur = "";
        var message = mobile && mobile.state === "upgrade" ? L("请更新桌面插件", "Please update the desktop plugin")
          : mobile && mobile.state === "unavailable" ? L("当前目标数据暂不可用", "Target data unavailable")
          : L("等待当前会话数据…", "Waiting for this session…");
        it('<span class="dim">' + ttEsc(message) + '</span>');
        return { s: items.join(""), tips: tips };
      }
      /* v615（issue #670）：远端部署/配置指引——远端徽标「未同步」态与「不在本地库」徽标
       * 共用同一段文案，保证两个入口给用户的下一步一致。 */
      function remoteSetupHint() {
        return L("若这是 SSH/WSL 远程会话：客户端连过的远端工作区会自动被发现并查询（零配置）；没查到时核对远端已部署 zusage.py（WSL 需发行版内有 python3），或在 config.json 配置 remote 段（README「远程会话」；ssh 也可写成 argv 数组，docker exec / wsl --exec / kubectl exec 等通道都能借道）",
            "If this is a remote SSH/WSL session: remote workspaces the client connected to are discovered and queried automatically (zero config); if it's still missing, make sure zusage.py is deployed on the remote machine (WSL needs python3 inside the distro), or add the remote section to config.json (see README; ssh may also be an argv array, so docker exec / wsl --exec / kubectl exec all work)");
      }
      /* 统计查询失败原因的可读化（v878）：读库忙锁不出 SQLite 原话。常驻 Python 的新版已对忙锁
       * 短退避重试、仍忙才回可读文案；这里再兜一层——旧版常驻进程、一次性查询路径仍可能回
       * "database is locked" 原话。只认忙锁族的完整报文（与 usage_stats.is_busy_error 同口径，
       * 不用裸子串：路径或对象名里带 locked / busy 的其它报错照原文显示，它们是排障线索）。 */
      function statsErrorReason(message) {
        var raw = String(message || "no response");
        return /\b(?:database|table|schema)\s+(?:is\s+)?(?:locked|busy)\b|\bSQLITE_(?:BUSY|LOCKED)\b/i.test(raw)
          ? L("用量库正忙（宿主正在写入）", "The usage database is busy (the host is writing)") : raw;
      }
      if (d.remote) {   // v9：SSH 远程会话（数据取自远端机），置顶徽标标明数据源
        /* v615（issue #670）：查询从未成功（missing 且非 stale）时徽标升为「远端未同步」，
         * tooltip 首行通告「下面的 0 不是真实用量」——与 stats_error 徽标同一通告标准，
         * 不再只靠悬停后的小字 ⚠ 行区分「查询未成功的 0」与真实 0。stale 显示的是最后
         * 成功数据、remote_empty 是远端真 0，两者保持「远端」原样。 */
        var remoteUnsynced = !!d.remote_missing && !d.remote_stale;
        it(ico('<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>') +
          '<span class="dim">' + (remoteUnsynced ? L("远端未同步", "remote not synced") : L("远端", "remote")) + "</span>",
          (remoteUnsynced
            ? L("远端查询未成功，下面的 0 不是真实用量。", "The remote query has not succeeded; the zeros below are not real usage.") + "\n" +
              L("数据源：SSH 远程服务器 ", "Data source: remote server over SSH ") + (d.remote_host || "?") + "\n"
            : L("数据源：SSH 远程服务器 ", "Data source: remote server over SSH ") + (d.remote_host || "?") + "\n" +
              L("会话数据实时取自远端机的 ZCode 数据库，「今日合计」亦为远端值", "Session data is fetched live from the remote machine's ZCode database; today's total is the remote value")) +
          (d.remote_error ? "\n⚠ " + L("最近一次远端查询失败：", "Last remote query failed: ") + d.remote_error : "") +
          (d.remote_stale ? "\n" + L("当前显示最后成功快照，正在重试", "Showing last successful snapshot; retrying") : "") +
          (!remoteUnsynced && d.remote_empty ? "\n⚠ " + L("远端库里这个会话还没有已完成的请求（各项为 0）——确认远端 zusage.py 读到的库与远端 ZCode 实际写入的库是同一个",
                                        "The remote database has no completed requests for this session (all items are 0) — check that the remote zusage.py reads the same database the remote ZCode actually writes") : "") +
          (remoteUnsynced && !d.remote_enabled ? "\n" + remoteSetupHint() : ""));
      }
      if (d.not_local) {   // v62（issue #14）：本地库没有这个会话 —— 全 0 不是插件坏了，是数据不在这儿
        it(ico('<circle cx="12" cy="12" r="9"/><path d="M12 16h.01"/><path d="M12 8h.01"/>') +
          '<span class="dim">' + L("不在本地库", "not in local db") + "</span>",
          L("这个会话不在本地用量库里（宿主数据目录迁移 dataBaseDir 后由插件自动跟随；仍显示 0 请重装/更新插件），所以各项显示 0 —— 不是插件坏了。",
            "This session is not in the local usage database (the plugin follows the host dataBaseDir migration automatically; if items still read 0, reinstall/update the plugin) — the plugin is not broken.") + "\n" +
          (d.remote_enabled
            ? L("已配置 remote 段，但远端查询没有返回它：", "A remote section is configured, but the remote query did not return it: ")
              + (d.remote_error ? L("查询失败 ", "query failed: ") + d.remote_error
                 : L("远端库里也没有这个会话（核对远端 zusage.py 读的库/用户与远端 ZCode 实际写入的是否一致）",
                     "the remote database does not have it either (verify the database/user the remote zusage.py reads matches what the remote ZCode writes)"))
            : remoteSetupHint()));
      }
      /* 统计查询失败徽标：主进程查询失败时帧带 stats_error
       * （数据部分是上一次成功快照，没有则是空壳）。格面上的 0 不是真实用量——与「不在本地库」
       * 同款，置顶徽标解释原因、格面数值不动；成功帧不带该字段，徽标自然消失。tooltip 是纯文本
       * （无 \x01 前缀，经 textContent 写入），原因原文不进 HTML。 */
      if (!isMobile && d.stats_error && typeof d.stats_error === "object") {
        /* 图标 body 取公共图标注册表的 warning；
           svg 外壳沿用本分片的 ico()，与相邻「远端」「不在本地库」徽标同款（线宽、尺寸 hook 一致）。
           切片沙箱里没有 00-ui-a 注册表时回退到既有 info 图标。 */
        it(ico(typeof ZU_ICONS !== "undefined" && ZU_ICONS && ZU_ICONS.warning ? ZU_ICONS.warning
                : '<circle cx="12" cy="12" r="9"/><path d="M12 16h.01"/><path d="M12 8h.01"/>') +
          '<span class="dim">' + L("用量查询失败", "usage query failed") + "</span>",
          L("用量统计查询失败：下面的 0 不是真实用量。", "The usage query failed; the zeros below are not real usage.") + "\n" +
          L("原因：", "Reason: ") + statsErrorReason(d.stats_error.message) + "\n" +
          L("会自动重试，恢复后数字自动更新。一直不恢复时，在对话里运行 /zusage-doctor 体检。",
            "Retrying automatically; numbers refresh once it recovers. If it persists, run /zusage-doctor in the chat."));
      }
      /* v73：生成速度——桥命中（本 pane 会话有 renderer 投影）时用它的估算/真实 tok/s，
       * 否则退回原 DB 最近一段值（与 state.rateLine 开关无关：桥不可用或开关关闭时
       * liveStatsCur 恒为空，自动走 db 分支，不影响这个本就独立于逐问速率行的指标）。
       * zuBarSpeedView 对"刚绑定/重绑时捞到的历史存量已完成轮次"返回 null——这种情况
       * 和"桥完全没命中"一视同仁，同样回退 DB/不渲染，不冒充"这个会话速度不可用"。
       * 二者互斥：绝不同时渲染两枚「速度」chip。 */
      barItemKey = "speed";
      var dbTps = last.tps || 0;
      var sessAvg = (sess && typeof sess.avg_tps === "number" && isFinite(sess.avg_tps) && sess.avg_tps > 0) ? sess.avg_tps : 0;
      var speedRaw = liveStatsCur ? zuBarSpeedView(liveStatsCur, bridge.handle && bridge.handle.charsPerToken, subRate.sum, sessAvg) : null;
      /* 格面用展示视图（展示协调器防抖/节流后的快照）；tooltip 仍读真实视图 speedRaw */
      var speedView = typeof zuSpDispPick === "function" ? zuSpDispPick(speedRaw, Date.now()) : speedRaw;
      if (speedView) {
        liveKindCur = "live";
        livePhaseCur = zuSpeedPhaseSig(speedView);   // v713：图标类型+个数的签名（与 08 updateLive 同口径）
        liveIconCur = zuSpeedIconKind(speedView);
        it(zuSpeedIconHtml(speedView) +
          '<span class="zu-live ' + speedView.cls + (speedView.word ? " zu-shimmer" : "") + (speedView.kind === "estimate" ? " zu-est" : "") + '">' + zuSpeedFaceHtml(speedView) + "</span>",
          buildLiveTip(speedRaw), "zu-speed", zuSpeedCellAttrs(speedView.text, speedRaw && speedRaw.text));
      } else if ((sessAvg || dbTps) && isFinite(sessAvg || dbTps) && (sessAvg || dbTps) > 0) {
        /* v127：负数/±Infinity 是异常数据，按无数据处理（整枚 chip 不渲染，与
         * NaN/0 一致），绝不判成低速；正有限值按 TPS_BANDS 分档，档位行动态显示。
         * 有会话平均时主数字 = 会话平均（与桥完成态同口径），最近一段退到 tooltip。 */
        liveKindCur = "fallback";
        livePhaseCur = "";
        liveIconCur = "bolt";
        /* v298（用户拍板）：chip 条面=最后一轮真实速度（chipTps）；tooltip V1 回退卡
         * 仍按会话均优先（mainTps 原语义不变）——两处取值分离。最近一段无有效值
         * 时面留空且不渲染 t/s 单位（状态条格面有图标承载，留空不是空壳；精简 chip 没有
         * 图标，v476 起同一状态改显「均 X」），绝不把无效样本渲染成 0 t/s（review 修复，§5 口径） */
        var chipTps = dbTps;
        var mainTps = sessAvg || dbTps;
        var tband = tpsBand(mainTps);
        var speedTm = sessAvg ? speedSpan(sess.started, sess.last_at) : speedSpan(last.startedAt, last.endedAt);   // v222 时间范围行
        /* v232：最近 17 段柱状图（快照 speed_segs，Python 侧 avg_tps 同款口径）。
         * 会话切换重置悬停段；有图表时「最近一段」右格由最新柱承载。 */
        var fbSegs = speedSegsOf(sess);
        var fbHasChart = !!(fbSegs && fbSegs.length);
        var fbSess = sess.sid || "";
        if (speedTipSess !== fbSess) {
          speedTipSess = fbSess; speedChartHover = -1;
          if (typeof speedSel !== "undefined" && speedSel) {
          speedSel.range = "recent"; speedSel.period = "recent"; speedSel.dim = "time"; speedSel.focus = "";
          /* v384 V3：同上——筛选/弹出层/展开态随会话切换复位 */
          if (typeof spd3FilterAuto === "function") speedSel.filt = spd3FilterAuto();
          speedSel.pop = { open: false, query: "" };
          speedSel.mon = null; speedSel.mpop = { open: false, y: 0 };   /* v479：所选月与月历弹层随会话切换复位 */
        }
        }
        var fbBasis = sessAvg
          ? [L("Σ输出（含思考）÷ 生成耗时", "Σoutput (thinking incl.) ÷ generation time")]
          : [L("输出 tokens（含思考）÷ 生成耗时", "output tokens (thinking incl.) ÷ generation time")];
        if (fbHasChart) {
          fbBasis.push(L("最近 10 轮：每轮（一次提问的全部模型请求）按 Σ有效输出 ÷ Σ生成耗时加权的真实速度，按完成顺序从旧到新展示；工具等待不计，不含子代理。",
            "Last 10 turns: weighted real speed of each completed turn (all its model requests, Σrated output ÷ Σgeneration time), oldest → newest; tool waits excluded, sub-agents excluded."));
        }
        var fbFoot = [L("每段完成后刷新：回复末尾为整问加权均值，数值不同属正常。", "Refreshes as each segment completes: the reply-end line is the whole-turn weighted average and legitimately differs.")];
        var fbOpts = {
          scope: sessAvg ? L("会话平均", "Session average") : L("最近一段", "Latest segment"),
          status: { kind: sessAvg ? "avg" : "real",
            statusText: L("生成完成", "Generation complete"),
            speedValue: mainTps, speedIsEstimated: false,
            speedSource: sessAvg ? "avg" : "real", band: tband,
            noteText: sessAvg ? L("会话加权平均", "Weighted average")
              : L("最近一段 · 实际值", "Latest segment · actual") },
          main: (mainTps % 1 ? mainTps.toFixed(1) : String(mainTps)),
          mainCls: tband.cls,
          subLabel: (!fbHasChart && sessAvg && dbTps > 0) ? L("最近一段", "Latest segment") : "",
          sub: (!fbHasChart && sessAvg && dbTps > 0) ? (dbTps % 1 ? dbTps.toFixed(1) : String(dbTps)) : "",
          bandTag: tpsBandText(tband),
          curCls: tband.cls,
          basisTitle: L("统计口径", "Basis"),
          basisText: fbBasis,
          foot: fbFoot,
          timeStart: speedTm ? speedTm.start : "",
          timeEnd: speedTm ? speedTm.end : "",
          segs: fbSegs,
          segsHover: speedChartHover,
          fmtTok: fmt,
          fmtCnt: countFmt,
          fmtMoney: state.cost ? fmtMoney : null   // v250：悬停卡轮明细格式化回调（费用随 state.cost 门控）
        };
        /* v254：有统一轮表时整卡改走 V2（筛选/16 柱/五字段 hover），旧快照回退原布局。
         * 用纯函数桥 spdRebuildOr（切片夹具内也可达）；speedSel 在 VM 夹具里不存在时
         * 按默认筛选，不影响旧契约断言。 */
        var v2sel = (typeof speedSel !== "undefined" && speedSel) ? speedSel
          : { range: "recent", period: "recent", dim: "time" };
        var v2fn = null;   /* V4.4 §23：V3 整卡退役，整条渲染直接走下面的 V2 回退卡 */
        /* v261：整条渲染专记 spdRender（updateLive 每 tick 的 v2-live 会覆盖 spdTip，
         * 用户 hover 瞬间的整条渲染记录必须独立存活）；带 pane/会话标识与分支原因。 */
        var spdSID8 = String(sess.sid || "").slice(-8);
        if (v2fn) {
          try { FATAL.spdRender = { t: Date.now(), src: "v2-html", pane: pid, sid: spdSID8,
            turns: d.speed_history && d.speed_history.turns ? d.speed_history.turns.length : -1,
            range: v2sel.range, period: v2sel.period, dim: v2sel.dim }; } catch (_) { }
          speedTipRebuild = v2fn;
        } else {
          try { FATAL.spdRender = { t: Date.now(), src: "fb-html", pane: pid, sid: spdSID8,
            turns: d.speed_history && d.speed_history.turns ? d.speed_history.turns.length : -1,
            hasH: !!d.speed_history, range: v2sel.range, period: v2sel.period }; } catch (_) { }
          try { FATAL.spdTip = { t: Date.now(), src: "fb-html", pane: pid,
            turns: d.speed_history && d.speed_history.turns ? d.speed_history.turns.length : -1,
            range: v2sel.range, period: v2sel.period, sid: String(sess.sid || "").slice(-8) }; } catch (_) { }
          speedTipRebuild = function () {
            fbOpts.segsHover = speedChartHover;
            return "\x01" + speedCardHTML(fbOpts);
          };
        }
        /* v298（用户拍板）：chip 主数字=最后一轮真实速度（最近一段，不再取会话均、
         * 不带「均」前缀）；tooltip 左卡仍为会话加权平均（"平均速度"语义不变） */
        var chipBand = tpsBand(chipTps);
        /* 最后一轮无效：面空（含单位），仅留图标作悬停锚；空面仍带 aria-label 保可访问名（review 修复）。
         * 面走展示模型（无标签，与完成态同面；speed-chip-stable-slot.md（git 历史））；数值格式与 v298 一致 */
        var fbText = chipTps > 0 ? (chipTps % 1 ? chipTps.toFixed(1) : String(chipTps)) + L(" t/s", " t/s") : "";
        it(zuSpeedIconHtml(null) +
          '<span class="zu-live ' + (chipBand ? chipBand.cls : "dim") + '">' +
          zuSpeedFaceHtml({ kind: "real", db: true, speedValue: chipTps > 0 ? chipTps : null }) + '</span>',
          zuHudDbTip(speedTipRebuild(speedChartHover, v2sel)), "zu-speed", zuSpeedCellAttrs(chipTps > 0 ? L("最近一段 ", "Latest segment ") + fbText : ""));
      } else {
        liveKindCur = "none";
        livePhaseCur = "";
        liveIconCur = "";
      }
      /* v299 本轮卡辅助：模型标题行右侧串（原 scale 行内容迁此）；
       * v534（§2/§3）：工具调用升为规模行第三格，注记只保留重试/错误（>0 才显示）；
       * 值长度分档（>10 字符降 1 档、>14 降 2 档）——固定 500px 列宽下的防溢出缩字 */
      /* v711 Usage Inspector 3.1：所属范围迁入可访问范围说明弹层（.zu-scope-btn/.zu-scope-pop），
       * 独立于放大镜详情入口；活动摘要左侧 + 完整统计时间右侧，移除底部 .zu-stat-time。 */
      var turnScopeParts = [
        (typeof sess.turns === "number" ? L("所属会话累计 " + countFmt(sess.turns) + " 轮", "Session total: " + countFmt(sess.turns) + " turns") : ""),
        (sess.project && typeof sess.project.sessions === "number" ? L("所属项目 " + countFmt(sess.project.sessions) + " 个会话", "Project total: " + countFmt(sess.project.sessions) + " sessions") : "")
      ].filter(Boolean);
      var turnSourceNote = lt.tools_source === "fallback"
        ? L("当前为轮次部分聚合（fallback），工具与重试计数暂不可用", "Partial turn aggregation (fallback); tool and retry counts unavailable")
        : (!lt.tools_source ? L("工具统计来源未知（旧快照帧）", "Tool stats source unknown (legacy snapshot)") : "");
      if (turnSourceNote) turnScopeParts.push(turnSourceNote);
      var turnScopeBadge = lt.tools_source === "fallback"
        ? L("轮次统计（部分数据）", "Turn stats (partial)")
        : L("最近完成轮次", "Last completed turn");
      barItemKey = "turn";
      if (state.show.turn && hasStats(lt, ["total", "input", "output", "cache_read", "requests"]) && (!isMobile || hasNumber(sess, "turns"))) {
        /* 3.2（Issue #862）：范围裁决器选统一视图；轮锚点（turn_id/ended）与图表
         * 身份仍取主轮原值（lt），合并数字与拆分来自 agentUsage.turn。 */
        var turnUa = statUaView("turn", lt, d);
        var tv = turnUa.v;
        /* v922 方案 B：三列摘要模型（六态）；三态替换紧凑头部，活动摘要去重请求项 */
        var turnM = statUaModel("turn", turnUa, lt, d, { cost: !!state.cost, mobile: (typeof mobileMode !== "undefined" && !!mobileMode) });
        var turnUaMain = turnM.state === "split" || turnM.state === "confirmed" || turnM.state === "incomplete";
        var turnUaMainOnly = !turnUa.legacy && tv.uaChildren > 0 && !tv.uaToolsCombined;
        var turnTotalLabel = turnUa.legacy
          ? (turnUa.tag === "main" ? L("Token 用量（仅主，未完整统计）", "Token usage (main only, incomplete)") : L("Token 总用量", "Total tokens"))
          : (tv.uaChildren > 0
            ? (turnUa.tag === "partial" ? L("Token 总用量（已确认）", "Total tokens (confirmed)") : L("Token 总用量", "Total tokens"))
            : (turnUa.tag === "main" ? L("Token 用量（仅主，未完整统计）", "Token usage (main only, incomplete)") : L("Token 总用量", "Total tokens")));
        var turnTps = (typeof tv.tps === "number" && isFinite(tv.tps)) ? tv.tps : tv.avg_tps;
        var turnAct = statActivityBuild("turn", tv, { startMs: tv.started, endMs: tv.ended, uaMainOnly: turnUaMainOnly, skipRequests: turnUaMain });
        var turnMCnt = (typeof tv.models_total === "number" && isFinite(tv.models_total)) ? tv.models_total : (Array.isArray(tv.models) ? tv.models.length : 0);
        var turnHeadRight = turnMCnt > 0 ? '<span class="zu-ana-count">' + ttEsc(countFmt(turnMCnt) + L(" 个模型", " models")) + '</span>' : "";
        it(ico('<path d="M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6.5 4V5.5a2 2 0 0 1 1.5-2z"/><path d="M7.5 8.5h9m-9 4h6"/>') +
          '<span class="v">' + fmt(tv.total) + "</span>" +
          (state.theme === "pill" ? "" :
            '<span class="dim zu-secondary">' + countFmt(tv.requests || 0) + L("次", " req") + "</span>"),
          "\x01" +
          statCompactStyle("turn") +
          '<div class="zu-stat-tip zu-stat-tip--turn" data-zu-w="' + statTipWidth("turn") + '" data-zu-density="' + zuDensity() + '">' +
          statHead(L("本轮", "Latest turn"), turnScopeBadge, "", "", statDetailBtn("turn"),
            { kind: "turn", text: turnScopeParts.length ? turnScopeParts.join(" · ") : turnScopeBadge, ident: turnM.identity }) +
          (function () { statDetailData.turn = { sessionId: sess.sid || "", turnEndedMs: lt.ended || 0, turnId: lt.turn_id || "", chartStamp: statChartStampUA("turn", lt) }; return ""; })() +
          (turnUaMain ? statUaSummaryHtml("turn", turnM, tv) : statInspectorCore(
            '<div class="zu-ins-tval">' + ttEsc(fmt(tv.total || 0)) + '</div><div class="zu-ins-tlabel">' + ttEsc(turnTotalLabel) + '</div>',
            insKvItem('<span class="zu-kpi-label">' + ttEsc(L("输入", "Input")) + '</span>', ttEsc(fmt(tv.input || 0)), "", statCompBar(tv.cache_read, tv.input, "cache")) +
            insKvItem(ttEsc(L("输出", "Output")), ttEsc(fmt(tv.output || 0)), "", statCompBar(tv.reasoning, tv.output, "think")) +
            insKvItem('<span title="' + escAttr(L("平均输出速度", "Avg output rate")) + '">' + ttEsc(L("均速", "Rate")) + '</span>',
              (typeof turnTps === "number" && isFinite(turnTps) && turnTps > 0)
                ? '<b class="' + tpsBand(turnTps).cls + '">' + ttEsc(turnTps.toFixed(1)) + '</b> <small>t/s</small>' : "—") +
            ((state.cost && typeof tv.cost_usd === "number" && isFinite(tv.cost_usd))
              ? insKvItem('<span title="' + escAttr(L("预估费用", "Estimated cost")) + '">' + ttEsc(L("估价", "Est.")) + '</span>' + fxqIcon(tv.models, L("本轮", "this turn")), ttEsc(fmtMoney(tv.cost_usd)))
              : ""))) +
          statUaNoteHtml(turnM) +
          statInspectorMeta("turn", turnAct.itemsHtml, turnAct.interval) +
          statExtGroups("turn", tv, {
            represented: turnAct.represented,
            uaMainOnly: turnUaMainOnly,
            toolsHtml: insToolsRow(L("工具调用", "Tool calls") + (turnUaMainOnly ? L("（仅主）", " (main)") : ""),
              (tv.tools_source === "turn_usage" && typeof tv.tool_calls === "number" && isFinite(tv.tool_calls)) ? tv.tool_calls : NaN)
          }) +
          statAnalysisShell("turn", statAnaView("turn"), ((tv.models && tv.models.length)
            ? statModelRank(tv.models, "turn", tv.total, true)
            : '<div class="zu-stat-note">' + ttEsc(L("暂无模型明细", "No model details")) + '</div>'), turnHeadRight) +
          '</div>');
      }
      barItemKey = "win";
      var sessScopeText = (sess.project && typeof sess.project.sessions === "number")
        ? L("所属项目 " + countFmt(sess.project.sessions) + " 个会话", "Project total: " + countFmt(sess.project.sessions) + " sessions")
        : L("当前会话累计统计", "Current session cumulative stats");
      if (state.show.win && hasStats(sess, ["total", "input", "output", "cache_read", "turns", "requests"])) {
        /* 3.2（Issue #862）：会话卡消费 agentUsage.session.combined；运行数只在此卡
         * 显示（当前会话语义准确），本轮卡不显示。 */
        var sessUa = statUaView("session", sess, d);
        var sv = sessUa.v;
        /* v922 方案 B：三列摘要模型；subListLen 供浮层底部跳转文案（O(1) 标量读） */
        var sessM = statUaModel("session", sessUa, sess, d, { cost: !!state.cost, mobile: (typeof mobileMode !== "undefined" && !!mobileMode) });
        sessM.subListLen = (sess.sub && Array.isArray(sess.sub.list)) ? sess.sub.list.length : null;
        var sessUaMain = sessM.state === "split" || sessM.state === "confirmed" || sessM.state === "incomplete";
        var sessUaMainOnly = !sessUa.legacy && sv.uaChildren > 0 && !sv.uaToolsCombined;
        var sessRunCount = (function () {
          var n = 0;
          if (sess.sub && Array.isArray(sess.sub.list)) {
            for (var ri = 0; ri < sess.sub.list.length; ri++) {
              if (sess.sub.list[ri] && sess.sub.list[ri].active) n++;
            }
          }
          return n;
        })();
        var sessTotalLabel = sessUa.legacy
          ? (sessUa.tag === "main" ? L("Token 用量（仅主，未完整统计）", "Token usage (main only, incomplete)") : L("Token 总用量", "Total tokens"))
          : (sv.uaChildren > 0
            ? (sessUa.tag === "partial" ? L("Token 总用量（已确认）", "Total tokens (confirmed)") : L("Token 总用量", "Total tokens"))
            : (sessUa.tag === "main" ? L("Token 用量（仅主，未完整统计）", "Token usage (main only, incomplete)") : L("Token 总用量", "Total tokens")));
        var sessAct = statActivityBuild("session", sv, {
          startMs: sv.started, endMs: (typeof sv.ended === "number" && sv.ended) ? sv.ended : sv.last_at,
          uaMainOnly: sessUaMainOnly, runCount: sessRunCount, skipRequests: sessUaMain
        });
        var sessMCnt = (typeof sv.models_total === "number" && isFinite(sv.models_total)) ? sv.models_total : (Array.isArray(sv.models) ? sv.models.length : 0);
        var sessHeadRight = sessMCnt > 0 ? '<span class="zu-ana-count">' + ttEsc(countFmt(sessMCnt) + L(" 个模型", " models")) + '</span>' : "";
        it(ico('<path d="M7.5 3h12a2 2 0 0 1 2 2v10M4.5 7h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5.5 2V9a2 2 0 0 1 2-2z"/>') +
          '<span class="v">' + fmt(sv.total) + "</span>" +
          (state.theme === "pill" ? "" :
            '<span class="dim zu-secondary">' + countFmt(sv.turns || 0) + L("轮 ", " turns · ") + countFmt(sv.requests || 0) + L("次", " req") + "</span>"),
          "\x01" + statCompactStyle("session") +
          '<div class="zu-stat-tip zu-stat-tip--session" data-zu-w="' + statTipWidth("session") + '" data-zu-density="' + zuDensity() + '">' +
          statHead(L("会话累计", "Session total"), L("当前会话", "Current session"),
            ((sess.title || "").trim() ? (function () {
              var full = String(sess.title).replace(/\s+/g, " ").trim();
              return '<span class="zu-st-name" title="' + escAttr(full) + '">' + ttEsc(full) + '</span>';
            })() : ""), "", statDetailBtn("session"), { kind: "session", text: sessScopeText, ident: sessM.identity }) +
          (function () { statDetailData.session = { sessionId: sess.sid || "", chartStamp: statChartStampUA("session", sess) }; return ""; })() +
          (sessUaMain ? statUaSummaryHtml("session", sessM, sv) : statInspectorCore(
            '<div class="zu-ins-tval">' + ttEsc(fmt(sv.total || 0)) + '</div><div class="zu-ins-tlabel">' + ttEsc(sessTotalLabel) + '</div>',
            insKvItem('<span class="zu-kpi-label">' + ttEsc(L("输入", "Input")) + '</span>', ttEsc(fmt(sv.input || 0)), "", statCompBar(sv.cache_read, sv.input, "cache")) +
            insKvItem(ttEsc(L("输出", "Output")), ttEsc(fmt(sv.output || 0)), "", statCompBar(sv.reasoning, sv.output, "think")) +
            insKvItem('<span title="' + escAttr(L("平均输出速度", "Avg output rate")) + '">' + ttEsc(L("均速", "Rate")) + '</span>',
              (typeof sv.avg_tps === "number" && isFinite(sv.avg_tps) && sv.avg_tps > 0)
                ? '<b class="' + tpsBand(sv.avg_tps).cls + '">' + ttEsc(sv.avg_tps.toFixed(1)) + '</b> <small>t/s</small>' : "—") +
            ((state.cost && typeof sv.cost_usd === "number" && isFinite(sv.cost_usd))
              ? insKvItem('<span title="' + escAttr(L("预估费用", "Estimated cost")) + '">' + ttEsc(L("估价", "Est.")) + '</span>' + fxqIcon(sv.models, L("本会话", "this session")), ttEsc(fmtMoney(sv.cost_usd)))
              : ""))) +
          statUaNoteHtml(sessM) +
          statInspectorMeta("session", sessAct.itemsHtml, sessAct.interval) +
          statExtGroups("session", sv, {
            represented: sessAct.represented,
            uaMainOnly: sessUaMainOnly,
            toolsHtml: insToolsRow(L("工具调用", "Tool calls") + (sessUaMainOnly ? L("（仅主）", " (main)") : ""), sv.tool_calls),
            codeHtml: (d.code && (d.code.add || d.code.del)
              ? insExtRow(ttEsc(L("代码变更", "Code changes")), ttEsc("+" + (d.code.add || 0) + " / -" + (d.code.del || 0) +
                (d.code.files ? L("（" + d.code.files + " 文件）", " (" + d.code.files + " files)") : "")),
                "+" + (d.code.add || 0) + " / -" + (d.code.del || 0))
              : "")
          }) +
          statAnalysisShell("session", statAnaView("session"), ((sv.models && sv.models.length)
            ? statModelRank(sv.models, "sess", sv.total, true)
            : '<div class="zu-stat-note">' + ttEsc(L("暂无模型明细", "No model details")) + '</div>'), sessHeadRight) +
          '</div>');      }
      barItemKey = "today";
      if (state.show.today && hasStats(today, ["total", "input", "output", "cache_read", "requests"])) {   // v213 移到会话累计之后
        /* 3.2（Issue #862 扩展）：今日卡 scope 统一视图——总量数字与既有聚合守恒
         * （本就含子，spec §11.3-ext），变的是「主 + 子」标注、构成区与拆分弹层。 */
        var todayUa = statUaView("today", today, d);
        var tv = todayUa.v;
        /* v922 方案 B：三列摘要模型（六态） */
        var todayM = statUaModel("today", todayUa, today, d, { cost: !!state.cost, mobile: (typeof mobileMode !== "undefined" && !!mobileMode) });
        var todayUaMain = todayM.state === "split" || todayM.state === "confirmed" || todayM.state === "incomplete";
        var todayTotalLabel = L("Token 总用量", "Total tokens");
        var todayAct = statActivityBuild("today", tv, {
          startMs: tv.started,
          endMs: (typeof tv.ended === "number" && tv.ended) ? tv.ended : tv.last_at,
          skipRequests: todayUaMain
        });
        var todayMCnt = (typeof tv.models_total === "number" && isFinite(tv.models_total)) ? tv.models_total : (Array.isArray(tv.models) ? tv.models.length : 0);
        var todayHeadRight = todayMCnt > 0 ? '<span class="zu-ana-count">' + ttEsc(countFmt(todayMCnt) + L(" 个模型", " models")) + '</span>' : "";
        it(ico('<rect x="3" y="4.5" width="18" height="17" rx="2.5"/><path d="M7.5 2.5v4m9-4v4M3 10h18m-13.5 4h2m5 0h2m-9 4h2m5 0h2"/>') +
          '<span class="v">' + fmt(tv.total) + "</span>" +
          (state.theme === "pill" ? "" :
            ((tv.turns != null
              ? '<span class="dim zu-secondary">' + countFmt(tv.turns) + L("轮 ", " turns · ") + countFmt(tv.requests || 0) + L("次", " req") + "</span>"
              : '<span class="dim zu-secondary">' + countFmt(tv.requests || 0) + L("次", " req") + "</span>"))),
          "\x01" +
          statCompactStyle("today") +
          '<div class="zu-stat-tip zu-stat-tip--today" data-zu-w="' + statTipWidth("today") + '" data-zu-density="' + zuDensity() + '">' +
          statHead(L("今日合计", "Today"), L("今天所有会话", "All sessions today"), "", "", statDetailBtn("today"),
            { kind: "today", text: L("本地今日自然日内全部已完成请求合计", "All completed requests across sessions today (local day)"), ident: todayM.identity }) +
          (function () { statDetailData.today = { chartStamp: statChartStamp(today) }; return ""; })() +
          (todayUaMain ? statUaSummaryHtml("today", todayM, tv) : statInspectorCore(
            '<div class="zu-ins-tval">' + ttEsc(fmt(tv.total || 0)) + '</div><div class="zu-ins-tlabel">' + ttEsc(todayTotalLabel) + '</div>',
            insKvItem('<span class="zu-kpi-label">' + ttEsc(L("输入", "Input")) + '</span>', ttEsc(fmt(tv.input || 0)), "", statCompBar(tv.cache_read, tv.input, "cache")) +
            insKvItem(ttEsc(L("输出", "Output")), ttEsc(fmt(tv.output || 0)), "", statCompBar(tv.reasoning, tv.output, "think")) +
            insKvItem('<span title="' + escAttr(L("平均输出速度", "Avg output rate")) + '">' + ttEsc(L("均速", "Rate")) + '</span>',
              (typeof tv.avg_tps === "number" && isFinite(tv.avg_tps) && tv.avg_tps > 0)
                ? '<b class="' + tpsBand(tv.avg_tps).cls + '">' + ttEsc(tv.avg_tps.toFixed(1)) + '</b> <small>t/s</small>' : "—") +
            ((state.cost && typeof tv.cost_usd === "number" && isFinite(tv.cost_usd))
              ? insKvItem('<span title="' + escAttr(L("预估费用", "Estimated cost")) + '">' + ttEsc(L("估价", "Est.")) + '</span>' + fxqIcon(tv.models, L("今日", "today")), ttEsc(fmtMoney(tv.cost_usd)))
              : ""))) +
          statUaNoteHtml(todayM) +
          statInspectorMeta("today", todayAct.itemsHtml, todayAct.interval) +
          statExtGroups("today", tv, {
            represented: todayAct.represented,
            toolsHtml: insToolsRow(L("工具调用", "Tool calls"), tv.tool_calls)
          }) +
          statAnalysisShell("today", statAnaView("today"), ((tv.models && tv.models.length)
            ? statModelRank(tv.models, "today", tv.total, true)
            : '<div class="zu-stat-note">' + ttEsc(L("暂无模型明细", "No model details")) + '</div>'), todayHeadRight) +
          '</div>');      }
      barItemKey = "proj";
      if (state.show.proj && sess.project && hasStats(sess.project, ["total", "input", "output", "cache_read", "sessions", "turns", "requests", "tool_calls", "retries"])) {   // v159 项目累计：本项目全部会话（含子代理），远端/不在本地库无此字段不渲染
        var pj = sess.project;
        statDetailData.project = { sessionId: sess.sid || "", projectId: pj.project_id || "", directory: pj.directory || "", chartStamp: statChartStamp(pj) };
        var pjKey = (pickedSid || "") + ":" + (pj.started || 0);   // v214 项目卡归属键：项目变化（started 变）自动重置展开态
        /* v331：归属键变化同时重置范围 Tab 与项目明细展开态（新项目回到默认当前项目视角） */
        if (pjKey !== projTipKey) {
          projTipKey = pjKey; projTipScope = "cur"; projTipProjExpanded = false;
          /* v674.1（M3）：项目切换清排行选中/展开（pj:* 键），同名模型不跨项目残留 */
          for (var pk3 in statRankPick) if (pk3.indexOf("pj:") === 0) delete statRankPick[pk3];
          for (var px3 in statRankExpand) if (px3.indexOf("pj:") === 0) delete statRankExpand[px3];
        }
        it(ico('<path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l2 2h7.3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>') +
          '<span class="v">' + fmt(pj.total) + "</span>" +
          (state.theme === "pill" ? "" :
            '<span class="dim zu-secondary">' + countFmt(pj.sessions || 0) + L("会话 ", " sessions · ") + countFmt(pj.requests || 0) + L("次", " req") + "</span>"),
"\x01" + buildProjectTipHTML(pj, pjKey), "zu-pj-item");
      }
      barItemKey = "tools";
      if (state.show.tools && hasStats(d.tools, ["total", "errors"]) && (!isMobile || !tls.list || tls.list.every(function (t) {
        return hasNumber(t, "count") && hasNumber(t, "duration_ms") && hasNumber(t, "errors");
      }))) {
        /* v304 工具调用紧凑化（用户 /goal，同四卡家族形态，450 宽×高度自适应）：
         * 标题前置扳手 SVG（statHead 第 4 参）；双 KPI 走 zu-turn-kpis--duo；
         * 四列表格 table-layout:fixed + 长名省略（title 全文）+ sticky 表头；
         * 累计耗时 secLong 换算（title 保留完整秒数）；表体进独立滚动区，
         * 多工具区内滚不撑高主卡；错误 >0 柔和红、0 弱化灰（err/dim0 既有语义）。 */
        var hasTools = tls.list && tls.list.length;
        it(ico('<path d="M14.5 2.5a6 6 0 0 0-5.6 8.1L3.3 16.2a3.2 3.2 0 0 0 4.5 4.5l5.6-5.6a6 6 0 0 0 8.1-5.6l-4.1 3-3.8-3.8 3-4.1a6 6 0 0 0-2.1-2.1z"/>') +
          '<span class="v">' + countFmt(tls.total || 0) + "</span>" +
          (tls.errors ? '<span class="eb">' +
            ico('<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>') +
            tls.errors + "</span>" : ""),
          "\x01" +
          statCompactStyle("tools") +
          '<div class="zu-stat-tip zu-stat-tip--tools" data-zu-w="' + STAT_TIP_W.tools + '">' +
          statHead(L("工具调用", "Tool calls"), "", "", kpiIco("tools")) +
          '<div class="zu-turn-kpis zu-turn-kpis--duo">' +
            statKpi(kpiIco("requests") + L("调用总数", "Total calls"), ttEsc(countFmt(tls.total || 0)) + ' <small>' + ttEsc(L("次", "calls")) + '</small>', turnVBkt(countFmt(tls.total || 0))) +
            statKpi(kpiIco("retry") + L("错误", "Errors"), ttEsc(countFmt(tls.errors || 0)) + ' <small>' + ttEsc(L("次", "times")) + '</small>', (tls.errors ? "err" : "")) +
          '</div>' +
          (hasTools
            ? '<div class="zu-turn-models">' +
              statTable([L("工具", "Tool"), L("调用次数", "Calls"), L("累计耗时", "Total time"), L("错误", "Errors")],
                (tls.list || []).map(function (t1) {
                  var errCell = t1.errors ? '<td class="err">' + ttEsc(countFmt(t1.errors)) + '</td>' : '<td class="dim0">0</td>';
                  var durTxt = !t1.duration_ms ? '0.0s' : (t1.duration_ms < 50 ? '&lt;0.1s' : ttEsc(secLong(t1.duration_ms)));
                  var durCls = (!t1.duration_ms || t1.duration_ms < 50) ? ' class="dim0"' : '';
                  var durTitle = (!t1.duration_ms || t1.duration_ms < 50) ? '' : ' title="' + escAttr(sec(t1.duration_ms)) + '"';
                  return '<tr><td class="zu-pj-mname" title="' + escAttr(t1.name) + '">' + ttEsc(t1.name) + '</td>' +
                    '<td>' + ttEsc(countFmt(t1.count || 0)) + '</td>' +
                    '<td' + durCls + durTitle + '>' + durTxt + '</td>' + errCell + '</tr>';
                }).join("")) + '</div>'
            : '<div class="zu-stat-note">' + ttEsc(L("无工具调用记录", "No tool calls recorded")) + '</div>') +
          '</div>');      }
      barItemKey = "sub";
      if (state.show.sub && hasStats(d.sub, ["total", "input", "output", "cache_read", "requests"])) {
        /* v93：随「上下文容量」格移除改为始终展示（零值也显示，口径与其他格统一）。
         * v217：悬停/点击都开统一浮层（.zu-sub-pop），__tip 置空不再走通用 tooltip
         * ——旧五段卡与「查看子代理明细」CTA 移除，明细能力由统一浮层右侧承接。 */
        var sb = d.sub || { requests: 0, total: 0, input: 0, output: 0, cache_read: 0, active: false };
        it(ico('<circle cx="5" cy="5" r="3"/><circle cx="19" cy="8" r="3"/><circle cx="5" cy="19" r="3"/><path d="M5 8v8m0-4h9a5 5 0 0 0 5-1"/>') +
          '<span class="v">' + fmt(sb.total) + "</span>" +
(sb.active ? '<span class="ok dot">●</span>' : ""),
          null, "zu-sub");
      }

      /* v356 系统状态格（issue #338）：仅本地 scope 渲染——远端/不在本地库的 pane 不借本机
       * 指标冒充（proj 格同款字段缺失排除思路，这里显式双条件）。面串与原地刷新
       * （sysmonApplyFace）共用 sysmonFaceHtml 同一产出；监控全关时整格不渲染。 */
      barItemKey = "sysmon";
      if (state.show.sysmon && !d.remote && !d.not_local) {
        var scopedSysFrame = sysmonInstanceFrame();
        var sysFace = sysmonFaceHtml(state.sysmonCfg, scopedSysFrame, sysFormatResolve());
        if (sysFace) it(sysFace, "\x01" + sysmonTipHtml(state.sysmonCfg, scopedSysFrame));
      }

      /* issue 982 状态栏额度格：排序卡「套餐额度」开关开且额度开启时渲染（独立于「显示位置」，可与之并存；
       * 精简主题条隐藏，额度组回工具栏 chip，见 11 分片）。
       * 整组只占一个格——随状态条的默认 / 药丸 / 并入原生行布局走，排序与折叠同其它格（键 quota，00 分片
       * ZU_BAR_KEYS）。格不挂状态条的统计卡 tooltip（第二参为空），交互（悬停 / 点击 / 键盘命中精确来源）
       * 由 11 分片 quotaBarSync 在条面写入后绑定；面串与工具栏多来源 chip 同一套子项规则。 */
      barItemKey = "quota";
      if (state.quotaEnabled && state.quotaBarOn && state.theme !== "compact" && typeof quotaBarFaceHtml === "function") {
        var quotaFace = quotaBarFaceHtml();
        if (quotaFace) it(quotaFace.html, null, "zu-qbar", 'role="group" aria-label="' + escAttr(quotaFace.aria) + '"');
      }

      /* 一格一组，按稳定 key 排序后提示内容继续与 .it 下标严格对应。 */
      var ordered = zuBarSortItems(tips.map(function (entry, i) {
        return {key: entry.key, index: i, html: items[i], tip: entry.content};
      }), state.barOrder);
      return {
        s: ordered.map(function (row) { return row.html; }).join('<span class="sep"></span>') ||
          '<span class="dim">' + (isMobile && !cellsAllOff()
            ? L("当前目标暂无统计数据", "No statistics for this target")
            : L("全部显示项已关闭", "All display items are off")) + '</span>',
        tips: ordered.map(function (row) { return row.tip; })
      };
    }

    /* 当前会话识别（v34 起 mine 优先，此处为兜底启发式）：ZCode 在 localStorage 的
     * "zcode-v4-last-session:v1:<工作区路径>" 键里保存每个工作区当前打开的会话 id。
     * 键随会话切换由应用更新（新开空会话时应用还会删键）；但 localStorage 全窗口共享、
     * 键对"自动新建的会话"更新滞后，多窗口下根本分不清哪个键属于本窗口 ——
     * 所以 v34 起正常路径是泵按窗口注入的 mine（渲染端经 IPC 上报的焦点会话），
     * 只有泵无该窗口信息时（辅助窗口/旧泵）才落到这里：取所有键值与 payload.recent
     * 的 sid 求交集；多候选取最近活跃（数值 last_at 比较，勿用 HH:MM:SS 字符串，跨午夜会排错）。
     * v32：键值即使不在 recent 池里也作为 want 返回（挂 window.__zusageWantSid），
     * 泵把它传给 zusage.py 强制纳入快照——刚开的新会话/超出 6+6 池的会话也能显示自己的数据。
     * 注意：会话标题不在可扫描的 DOM 文本节点里（顶栏标题扫描方案实测永远失败，勿回退）。 */
    var pickedSid = "", wsPrev = null, lastHtml = "";
    /* v503（specs/perf-lag-reduction.md 规则 32）：额度选择观察器的精确预过滤。观察范围不变，但回调只对
     * 「可能改变 readQuotaSelection() 读数」的变更读选择——此前 pane 子树（含流式输出的聊天区）任何节点
     * 插入都同步扫一遍整棵会话子树再比两次 JSON.stringify，流式期每拍一次全子树扫描。预过滤与读数的输入
     * 一一对应：属性只认 pane 自身与标记节点；增删只认「元素是标记本体或其子树含标记」；有元素增删而未命中时，
     * 再确认输入框仍连在文档且仍归属本 pane（被搬走或卸载时 pane 要换或清空）。空记录列表无从判定，按相关
     * 处理（测试夹具的手动触发走这里）。命中后仍同步对账：MutationObserver 本就按任务合批，再加 rAF /
     * 定时器只会改变既有同步时序，并新增要随 dispose 清理的句柄。 */
    var quotaMarkerSel = '[data-testid="v4-model-config"]', quotaMarkerTid = "v4-model-config";
    function quotaPaneOf(el) {
      for (var parent = el; parent && parent !== document.body; parent = parent.parentElement) {
        var tid = parent.getAttribute && parent.getAttribute("data-testid");
        if (tid && tid.indexOf("v4-session-pane-") === 0) return parent;
      }
      return null;
    }
    function quotaObsRelevant(muts, pane) {
      if (!muts.length) return true;
      var el = wantedEl || composer, touched = false, i, j, nodes, n, tid;
      for (i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === "attributes") {
          if (m.target === pane) return true;
          tid = m.target.getAttribute && m.target.getAttribute("data-testid");
          if (tid === quotaMarkerTid) return true;
          continue;
        }
        nodes = m.addedNodes;
        for (j = 0; j < nodes.length; j++) {
          n = nodes[j];
          if (n.nodeType !== 1) continue;
          if (n.getAttribute("data-testid") === quotaMarkerTid || n.querySelector(quotaMarkerSel)) return true;
          touched = true;
        }
        nodes = m.removedNodes;
        for (j = 0; j < nodes.length; j++) {
          n = nodes[j];
          if (n.nodeType !== 1) continue;
          if (n.getAttribute("data-testid") === quotaMarkerTid || n.querySelector(quotaMarkerSel)) return true;
          touched = true;
        }
      }
      /* 元素增删而未涉及标记：只有输入框不再连在文档、或最近的 pane 祖先换了，读数才可能变 */
      return touched && !(el && el.isConnected && quotaPaneOf(el) === pane);
    }
    function watchQuotaSelection(pane) {
      if (pane === quotaPaneRoot) return;
      if (quotaSelectionObserver) quotaSelectionObserver.disconnect();
      quotaSelectionObserver = null;
      quotaPaneRoot = pane;
      if (!pane) return;
      quotaSelectionObserver = new MutationObserver(function (muts) {
        if (inactive()) return;
        if (!quotaObsRelevant(muts, pane)) return;
        if (readQuotaSelection() && state.data) render(state.data);
      });
      quotaSelectionObserver.observe(pane, { subtree: true, childList: true, attributes: true,
        attributeFilter: ["data-provider", "data-model", "data-session-id"] });
    }
    function readQuotaSelection() {
      var el = wantedEl || composer, pane = null, selection = null;
      var sid = instSid || pickedSid || "";
      if (el && el.isConnected) pane = quotaPaneOf(el);
      watchQuotaSelection(pane);
      if (pane) {
        selection = { sid: sid, providerId: "", modelId: "" };
        var paneSid = pane.getAttribute("data-session-id");
        var paneId = pane.getAttribute("data-testid").slice("v4-session-pane-".length);
        if (paneSid === sid && (pid === "auto" || paneId === pid)) {
          var nodes = pane.querySelectorAll(quotaMarkerSel);
          var own = [];
          for (var i = 0; i < nodes.length; i++) {
            var owner = nodes[i].parentElement;
            while (owner && owner !== pane) {
              var ot = owner.getAttribute && owner.getAttribute("data-testid");
              if (ot && ot.indexOf("v4-session-pane-") === 0) break;
              owner = owner.parentElement;
            }
            if (owner === pane) own.push(nodes[i]);
          }
          if (own.length) quotaMarkerSeen = true;
          if (!own.length && !quotaMarkerSeen) selection = null;
          if (own.length === 1) {
            var provider = own[0].getAttribute("data-provider");
            var model = own[0].getAttribute("data-model");
            if (typeof provider === "string" && provider.length <= 160 &&
                typeof model === "string" && model.length <= 160 && !/[\x00-\x1f\x7f]/.test(provider + model)) {
              selection.providerId = provider.trim();
              selection.modelId = model.trim();
            }
          }
        }
      } else if (quotaSelection) {
        selection = { sid: sid, providerId: "", modelId: "" };
      }
      /* v503：三字段比较取代两次 JSON.stringify——quotaSelection 只在本函数赋值，三个字段恒为字符串 */
      var prev = quotaSelection;
      if (!!selection === !!prev && (!selection || (selection.sid === prev.sid &&
          selection.providerId === prev.providerId && selection.modelId === prev.modelId))) return false;
      quotaSelection = selection;
      if (instances.length) reportQuotaSelections();
      return true;
    }
    function effectiveQuotaProvider() {
      return quotaSelection ? quotaSelection.providerId : (quotaProvider || quotaFallback);
    }
    function pickCurrent(d) {
      var recent = d.recent || [];
      if (!recent.length) return null;
      var bySid = {}, kv = {};
      for (var i = 0; i < recent.length; i++) bySid[recent[i].sid] = recent[i];
      try {
        Object.keys(localStorage).forEach(function (k) {
          if (/^zcode-v4-last-session:/.test(k)) {
            var v = localStorage.getItem(k);
            if (v && /^[A-Za-z0-9_-]+$/.test(v)) kv[k] = v;
          }
        });
      } catch (e) { return null; }
      if (!Object.keys(kv).length) return null;
      var hit = {}, firstKeyVal = "";
      for (var k in kv) {
        if (bySid[kv[k]]) hit[k] = kv[k];
        if (!firstKeyVal) firstKeyVal = kv[k];
      }
      var switched = null;
      if (wsPrev) {
        for (var k2 in kv) {
          if (wsPrev[k2] && wsPrev[k2] !== kv[k2]) switched = kv[k2];   // 该工作区刚切换了会话
        }
      }
      wsPrev = kv;
      /* want = 当前真正打开的会话（切换优先，否则任一键值），交由泵强制补拉 */
      var want = switched || firstKeyVal;
      if (switched && bySid[switched]) return { sess: bySid[switched], want: want };
      var cands = [];
      for (var k3 in hit) cands.push(bySid[hit[k3]]);
      if (cands.length === 1) return { sess: cands[0], want: want };
      if (!cands.length) return { sess: null, want: want };
      var best = cands[0];   // 多候选：取最近活跃的
      for (var n = 1; n < cands.length; n++) {
        if ((cands[n].last_at || 0) > (best.last_at || 0)) best = cands[n];
      }
      return { sess: best, want: want };
    }

    /* 子代理查看视图识别：子代理会话的任务提示词会作为聊天气泡文本出现在消息流里，
     * 用 recent 中 is_sub 候选的标题前缀（前 30 字）在 DOM 文本里匹配。
     * （主会话的标题不在 DOM 文本里，但子代理视图的气泡是普通文本，可匹配。） */
    /* 零值会话 stub：当前会话在共享池里还没有数据行（新会话没发过消息/还没拉到）时，
     * 显示"当前会话的 0 值"。绝不回退到池里别的会话 —— 显示错会话的数字正是 v34 修的 bug。 */
    function stubFor(sid) {
      return { sid: String(sid || ""), title: "", active: false, turns: 0, requests: 0,
        input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0, total: 0,
        tool_calls: 0, retries: 0, ctx: 0, updated: "", last_at: 0, ctx_exc: 0, started: 0,
        last_turn: {requests: 0, retries: 0, tool_calls: 0, tool_errors: 0, input: 0, output: 0,
          reasoning: 0, cache_read: 0, cache_write: 0, total: 0, duration_ms: 0, ttft_ms: 0, started: 0, ended: 0},
        last: {duration_ms: 0, ttft_ms: 0, model: "", tps: 0, startedAt: 0, endedAt: 0},
        code: {add: null, del: null, files: null},
        tools: {total: 0, errors: 0, list: []},
        sub: {requests: 0, total: 0, input: 0, output: 0, cache_read: 0, reasoning: 0,
          cache_write: 0, active: false, list: []},
        context_window: 0, context_auto: false };
    }

    /* v534 明细表排序交互监听：委托挂本实例 tip 根，
     * 与 06 分片的 pj-tab/speedTab 委托同生同灭——随实例 spawn 创建、dispose 随 tip.remove()
     * 一并回收（非表头逐节点监听，innerHTML 重建不挂不摘）；pointerdown 先行 + click 同列
     * 幂等吞掉沿用 pj-tab 模板（06 tip pointerdown 开头已有 mouseInBar/lastTipDownAt 保活，
     * 本监听其后执行只补 preventDefault 防宿主失焦与拖选）。 */
    tip.addEventListener("pointerdown", statSortActivate);
    tip.addEventListener("click", statSortActivate);
    tip.addEventListener("keydown", statSortKeydown);
    /* v535「详情」入口委托：同 tip 根、同生同灭（spawn 创建 / dispose 随 tip.remove 回收） */
    tip.addEventListener("pointerdown", statDetailActivate);
    tip.addEventListener("click", statDetailActivate);
    tip.addEventListener("keydown", statDetailKeydown);
    /* v638 Inspector（分析视图切换；v711 修复 E03 点击链并将范围说明轻弹层并入同组委托、零新增监听）：同 tip 根、同生同灭 */
    tip.addEventListener("pointerdown", statInspectorActivate);
    tip.addEventListener("click", statInspectorActivate);
    tip.addEventListener("keydown", statInspectorKeydown);
    /* v670 模型排行交互委托：同 tip 根、同生同灭（change 承接排序指标下拉） */
    tip.addEventListener("pointerdown", statRankActivate);
    tip.addEventListener("click", statRankActivate);
    tip.addEventListener("keydown", statRankKeydown);
    tip.addEventListener("change", statRankActivate);
    tip.addEventListener("pointerdown", statChartActivate);
    tip.addEventListener("click", statChartActivate);
    tip.addEventListener("pointermove", statChartPointer);
    tip.addEventListener("pointerout", statChartPointer);
    tip.addEventListener("focusout", statChartApplyPending);
    listenGlobal(document, "selectionchange", statChartSelectionChanged);
    tip.addEventListener("pointerover", statChartHighlight);
    tip.addEventListener("pointerout", statChartHighlight);
    tip.addEventListener("focusin", statChartHighlight);
    tip.addEventListener("focusout", statChartHighlight);

