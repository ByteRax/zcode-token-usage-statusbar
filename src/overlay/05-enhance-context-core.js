  /* ---------- 提示词增强 · 会话上下文纯逻辑（v521「会话上下文」） ----------
   * 职责（issue #553 / 冻结合同 §2 + §11 修订）：把宿主会话快照 rows.window 归一化为可外发的
   * user/assistant 交替消息——轮次分组（productTurnId||turnId，rowId 去重）、白名单正文
   * （只读 userInput(realUser/!guided) 与 assistantText(complete) 两类行）、引用 chip 与
   * ⟦N:…⟧ 占位中性化、控制符剔除、整轮预算（UTF-16 字符 / UTF-8 字节 / token 保守估算）
   * 与最新轮的行边界安全截断（围栏奇偶回退、不拆代理对）。
   * 纯函数分片：不碰 window/document、不读全局、不订阅、零网络；采集与桥判定见
   * 05-enhance-context-collect.js，同值预算常量在 puller 侧 ENHANCE_CONTEXT_*（测试锁定）。
   * 所有顶层名字带 zuEc / ZU_EC_ 前缀：各分片同拼一个 IIFE，禁止与其它分片重名。 */

  var ZU_EC_VERSION = 1;
  var ZU_EC_TURNS = [1, 3, 5, 10];
  var ZU_EC_CHARS = [4000, 8000, 12000, 20000];
  var ZU_EC_MAX_BYTES = 80000;
  var ZU_EC_MAX_MESSAGES = 20;
  var ZU_EC_OUTPUT_RESERVE = 2048;
  var ZU_EC_UNKNOWN_CAPACITY = 8192;
  var ZU_EC_CAPACITY_MAX = 1000000;
  var ZU_EC_MIN_TAIL_CHARS = 200;

  /* 轮头 origin 分类（合同 §1）：内部轮可跳过，用户轮才可能合格；未知 origin 一律停止不猜 */
  var ZU_EC_INTERNAL_ORIGIN = { backgroundResult: 1, goalContinuation: 1, workflowLaunch: 1 };
  var ZU_EC_USER_ORIGIN = { userInput: 1, editRerun: 1 };
  /* 最新轮截断标记：追加在保留文本末尾，连同换行共 7 个 UTF-16 码元 */
  var ZU_EC_TRUNCATE_MARK = "\n…[已截断]";
  /* 保结尾截断标记（建议场景）：前置在保留文本开头，连同换行共 7 个 UTF-16 码元 */
  var ZU_EC_TRUNCATE_TAIL_MARK = "…[已截断]\n";
  var ZU_EC_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
  /* 裸会话引用标记（宿主 buildSessionMentionMarkdown 无标签形态）：会话 id 是内部标识，只留类别词 */
  /* 前缀取任意非 id 字符、后随标点也算结束：`切到#sess_abc,再` / `#sess_x1.` 都要中性化；句末的 `.` 不吞（点只在后跟 id 字符时属于 id） */
  var ZU_EC_BARE_SESSION_RE = /(^|[^A-Za-z0-9_-])#(?:sess|session)_[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g;
  var ZU_EC_FENCE_RE = /^[ \t]*```/gm;

  /* UTF-8 字节数（不抛：非字符串回 0；代理对按 4 字节，孤立代理按替换符上界 3 字节保守计） */
  function zuEcUtf8Length(s) {
    if (typeof s !== "string") return 0;
    var n = 0, i = 0, len = s.length, c, d;
    while (i < len) {
      c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
        d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i += 2; continue; }
      }
      n += c <= 0x7f ? 1 : (c <= 0x7ff ? 2 : 3);
      i += 1;
    }
    return n;
  }

  /* 保守 token 代理（UTF-8 字节上界 ÷2），非精确 tokenizer 读数 */
  function zuEcEstTokens(s) { return Math.ceil(zuEcUtf8Length(s) / 2); }

  /* label 按 \x 反转义（CommonMark 转义同款） */
  function zuEcUnescapeMdLabel(label) { return label.replace(/\\(.)/g, "$1"); }

  /* pos 处的 "[" 是否被反斜杠转义（奇数个前置反斜杠）：转义的括号是正文，不是链接起点 */
  function zuEcBracketEscaped(text, pos) {
    var n = 0;
    while (pos - n - 1 >= 0 && text.charAt(pos - n - 1) === "\\") n++;
    return n % 2 === 1;
  }

  /* 非 http(s) 目标的 markdown 链接 → 只留 label；http(s) 是用户手写正文，原样保留。
   * 手写扫描而非单行正则（宿主 mentionMarkdown 的 LINK_MENTION_MARKDOWN_PATTERN 在目标含 "(" 时
   * 只吃到第一个 ")"，余下的路径会当正文外发）：目标按 CommonMark 允许成对括号与 \x 转义，<...>
   * 形态可含空白；成不了完整链接的 "[" 原样保留，不吞正文。 */
  function zuEcStripLinks(text) {
    var out = "", i = 0, n = text.length, open, j, depth, close, k, dest, ok, d, buf, c;
    while (i < n) {
      open = text.indexOf("[", i);
      if (open < 0) return out + text.slice(i);
      if (zuEcBracketEscaped(text, open)) { out += text.slice(i, open + 1); i = open + 1; continue; }
      /* 1) 找与 open 配对的 "]"（label 内允许 \x 转义与成对的 []） */
      for (j = open + 1, depth = 1, close = -1; j < n; j++) {
        c = text.charAt(j);
        if (c === "\\") { j++; continue; }
        if (c === "[") depth++;
        else if (c === "]" && --depth === 0) { close = j; break; }
      }
      ok = false; dest = "";
      if (close > 0 && text.charAt(close + 1) === "(") {
        if (text.charAt(close + 2) === "<") {
          /* 2a) <目标> 形态：到首个 ">"，其后必须是 ")" */
          k = text.indexOf(">", close + 3);
          if (k > 0 && text.charAt(k + 1) === ")") { dest = text.slice(close + 3, k); k += 2; ok = true; }
        } else {
          /* 2b) 裸目标：成对括号按深度计数，未转义的空白或换行即不成链接 */
          for (k = close + 2, d = 0, buf = ""; k < n; k++) {
            c = text.charAt(k);
            if (c === "\\") { buf += c + (k + 1 < n ? text.charAt(k + 1) : ""); k++; continue; }
            if (c === "(") { d++; buf += c; continue; }
            if (c === ")") { if (d === 0) { dest = buf; k++; ok = true; break; } d--; buf += c; continue; }
            if (c === " " || c === "\n" || c === "\t") break;
            buf += c;
          }
        }
      }
      if (!ok) { out += text.slice(i, open + 1); i = open + 1; continue; }   /* 不是完整链接：这个 "[" 按正文保留 */
      if (/^https?:\/\//i.test(zuEcUnescapeMdLabel(dest))) out += text.slice(i, k);
      else out += text.slice(i, open) + zuEcUnescapeMdLabel(text.slice(open + 1, close));
      i = k;
    }
    return out;
  }

  function zuEcNeutralizeRef(s) {
    return s.replace(/⟦/g, "［").replace(/⟧/g, "］");
  }

  /* 用户正文白名单：epilogueStart 为 0..len 的整数时先截掉引擎附加文本（为 0 即无用户正文），
   * 再剥非 http(s) 引用链接、中性化草稿占位括号、剔除控制符（保留 \n \t） */
  function zuEcSanitizeUserText(text, epilogueStart) {
    if (typeof text !== "string") return "";
    var t = text;
    if (typeof epilogueStart === "number" && isFinite(epilogueStart) && epilogueStart >= 0 &&
        epilogueStart <= t.length && Math.floor(epilogueStart) === epilogueStart) {
      t = t.slice(0, epilogueStart);
    }
    return zuEcNeutralizeRef(zuEcStripLinks(t).replace(ZU_EC_BARE_SESSION_RE, "$1#session")).replace(ZU_EC_CTRL_RE, "");
  }

  /* 助手正文：不做链接剥离（路径属正式答复），其余同用户正文 */
  function zuEcSanitizeAssistantText(text) {
    if (typeof text !== "string") return "";
    return zuEcNeutralizeRef(text).replace(ZU_EC_CTRL_RE, "");
  }

  /* 按 productTurnId||turnId 分组：组按首行 rowId 升序，header=组内 turnHeader 或 null；
   * rowId 去重（同 id 重复行只留首次），不同行的相同文本不受影响 */
  function zuEcGroupTurns(rows) {
    var groups = [], byKey = Object.create(null), seenRow = Object.create(null), i, r, key, g;   /* 无原型键表：轮键为 "__proto__" 等串时不撞 Object.prototype */
    if (!Array.isArray(rows)) return groups;
    for (i = 0; i < rows.length; i++) {
      r = rows[i];
      if (!r || typeof r !== "object") continue;
      if (typeof r.rowId === "number" && isFinite(r.rowId)) {
        if (seenRow[r.rowId]) continue;
        seenRow[r.rowId] = 1;
      }
      key = String(r.productTurnId || r.turnId || "");
      g = byKey[key];
      if (!g) {
        g = { key: key, header: null, rows: [] };
        byKey[key] = g;
        groups.push(g);
      }
      if (!g.header && r.kind === "turnHeader") g.header = r;
      g.rows.push(r);
    }
    groups.sort(function (a, b) {
      var ra = a.rows.length && typeof a.rows[0].rowId === "number" ? a.rows[0].rowId : 0;
      var rb = b.rows.length && typeof b.rows[0].rowId === "number" ? b.rows[0].rowId : 0;
      return ra === rb ? 0 : (ra < rb ? -1 : 1);
    });
    return groups;
  }

  /* 组内白名单正文聚合：用户行（realUser、非 guided、sanitize 后非空）与完成助手行，
   * 各自按 rowId 序（组内追加序）\n\n 连接；两个方向都为空串表示该向无合格正文 */
  function zuEcTurnTexts(g) {
    var u = [], a = [], i, r, t;
    for (i = 0; i < g.rows.length; i++) {
      r = g.rows[i];
      if (r.kind === "userInput" && r.origin === "realUser" && !r.guided) {
        t = zuEcSanitizeUserText(r.text, r.epilogueStart);
        if (t.trim()) u.push(t);
      } else if (r.kind === "assistantText" && r.state === "complete") {
        t = zuEcSanitizeAssistantText(r.text);
        /* SUG21-m1：纯空白正文按空处理——否则成对放行后主进程 trim 丢行破坏奇偶契约 */
        if (t.trim()) a.push(t);
      }
    }
    return { user: u.join("\n\n"), assistant: a.join("\n\n") };
  }

  function zuEcIsInt(n) { return typeof n === "number" && isFinite(n) && Math.floor(n) === n; }

  /* actualTurns=0 的终态（empty / unavailable / budget_exhausted）统一出口 */
  function zuEcEmptyResult(state, requested, reason, scanned) {
    var r = {
      state: state, requestedTurns: requested, actualTurns: 0, truncated: false,
      messages: Object.freeze([]), turnKeys: Object.freeze([]), contextChars: 0, contextBytes: 0, scannedRows: scanned || 0
    };
    if (reason) r.reason = reason;
    return Object.freeze(r);
  }

  /* 行边界截断（合同 §2.6/§2.8）：切点取 ≤ 上限的最后一个完整行尾；切点落在代理对中间回退一位；
   * 截点后 ``` 行数为奇数（前缀停在未闭合围栏内）则回退到前缀最后一个围栏起始行之前。
   * room.chars/bytes/tokens 为助手文本可用额度；返回 null = 无法安全保留有意义内容。 */
  function zuEcCutAssistant(text, room) {
    if (typeof text !== "string" || !text) return null;
    /* 字节/维度按 UTF-8 每码元最多 3 字节、token 估算按 ceil(3×字符/2) 的保守上界折算成字符 */
    var target = Math.min(room.chars, Math.floor(room.bytes / 3), Math.floor(room.tokens * 2 / 3));
    if (!zuEcIsInt(target) || target < 1) return null;
    if (target >= text.length) return text;
    var nl = text.lastIndexOf("\n", target - 1);
    var cut = nl >= 0 ? nl + 1 : 0;
    if (cut > 0 && cut < text.length) {
      var c1 = text.charCodeAt(cut - 1), c2 = text.charCodeAt(cut);
      if (c1 >= 0xd800 && c1 <= 0xdbff && c2 >= 0xdc00 && c2 <= 0xdfff) cut -= 1;
    }
    var restFences = text.slice(cut).match(ZU_EC_FENCE_RE);
    if (restFences && restFences.length % 2 === 1) {
      var head = text.slice(0, cut);
      var re = /^[ \t]*```/gm, m, last = -1;
      while ((m = re.exec(head))) last = m.index;
      if (last >= 0) cut = last > 0 ? head.lastIndexOf("\n", last - 1) + 1 : 0;
    }
    if (cut <= 0) return null;
    return text.slice(0, cut);
  }

  /* 保结尾截断（建议场景专用，opts.keepTail）：最新助手回答的结论与待确认问题在结尾，
   * 头部截断会把它们丢掉。切点取 ≥ 起点的第一个完整行首；切点落在代理对中间前进一位；
   * 保留段内 ``` 围栏数为奇数（起点停在未闭合围栏内）时剥掉保留段的围栏标记行——
   * 建议只需要正文结论，围栏结构不可证明时宁可去掉标记也不留半个围栏。
   * 返回 null = 无法安全保留有意义内容。 */
  function zuEcCutAssistantTail(text, room) {
    if (typeof text !== "string" || !text) return null;
    var mark = ZU_EC_TRUNCATE_TAIL_MARK;
    var target = Math.min(room.chars - mark.length, Math.floor((room.bytes - zuEcUtf8Length(mark)) / 3),
      Math.floor((room.tokens - Math.ceil(zuEcUtf8Length(mark) / 2)) * 2 / 3));
    if (!zuEcIsInt(target) || target < 1) return null;
    if (target >= text.length) return text;
    var start = text.length - target;
    var nl = text.indexOf("\n", start);
    var cut = nl >= 0 && nl < text.length ? nl + 1 : start;
    if (cut > 0 && cut < text.length) {
      var c1 = text.charCodeAt(cut - 1), c2 = text.charCodeAt(cut);
      if (c1 >= 0xd800 && c1 <= 0xdbff && c2 >= 0xdc00 && c2 <= 0xdfff) cut += 1;
    }
    if (cut >= text.length) return text;
    var tail = text.slice(cut);
    var fences = tail.match(ZU_EC_FENCE_RE);
    if (fences && fences.length % 2 === 1) {
      tail = tail.replace(/^[ \t]*```.*$/gm, "").replace(/^\n+/, "");
    }
    if (!tail.trim()) return null;
    return mark + tail;
  }

  /* 主入口：snapshot → 可外发消息（合同 §2；partial 判定按 §11 修订第 2 条）。
   * opts = { sid(必填), requestedTurns, maxChars, capacityTokens, fixedTokens, draftText, draftSession?,
   *          targetTurnKey?(建议严格模式：最新合格轮必须等于该轮键), keepTail?(建议：助手正文保结尾截断) }
   * 两个建议专用项缺省即零行为变化（普通增强语义逐字节不变）。 */
  function zuEcBuild(snap, opts) {
    var o = opts || {};
    var requested = ZU_EC_TURNS.indexOf(o.requestedTurns) >= 0 ? o.requestedTurns : 3;
    if (o.draftSession === true) return zuEcEmptyResult("empty", requested, "draft_session", 0);

    function bad() { return zuEcEmptyResult("unavailable", requested, "bad_snapshot", 0); }
    if (!o.sid || !snap || typeof snap !== "object" || snap.sessionId !== o.sid) return bad();
    var snapRows = snap.rows;
    if (!Array.isArray(snapRows && snapRows.window)) return bad();
    var winRows = snapRows.window;                        /* 不声明局部名 window：浮层 IIFE 里不能遮蔽页面全局 */
    var hasOlder = !!(snapRows.firstRowId && winRows.length && winRows[0].rowId !== snapRows.firstRowId);

    /* 预算上限（合同 §2.5）：capacity 非 8192..1000000 整数按未知 8192 保守；limitTokens 可为负 */
    var capacity = zuEcIsInt(o.capacityTokens) && o.capacityTokens >= ZU_EC_UNKNOWN_CAPACITY &&
      o.capacityTokens <= ZU_EC_CAPACITY_MAX ? o.capacityTokens : ZU_EC_UNKNOWN_CAPACITY;
    var maxCharsOpt = typeof o.maxChars === "number" && isFinite(o.maxChars) && o.maxChars > 0 ? o.maxChars : ZU_EC_CHARS[ZU_EC_CHARS.length - 1];
    var limitChars = Math.min(maxCharsOpt, ZU_EC_CHARS[ZU_EC_CHARS.length - 1]);
    var fixedTokens = typeof o.fixedTokens === "number" && isFinite(o.fixedTokens) && o.fixedTokens > 0 ? o.fixedTokens : 0;
    var draftText = typeof o.draftText === "string" ? o.draftText : "";
    var tokLimit = capacity - ZU_EC_OUTPUT_RESERVE - Math.max(1024, Math.floor(capacity * 0.05)) - fixedTokens - zuEcEstTokens(draftText);
    if (!(tokLimit > 0)) tokLimit = 0;

    /* 从最新组向旧遍历（有界）：只跳过纯内部轮；残轮 / 运行中或失败或被打断的用户轮 /
     * 缺正文的完成轮 / 未知 origin 一律停止，不跨越不可证明的历史缺口 */
    var groups = zuEcGroupTurns(winRows);
    var qualified = [];
    var scanExhausted = true;
    var i, g, h, texts;
    /* 建议严格模式：目标轮必须是窗口内最新的一组，且自身完成、双向有正文。
     * 不满足一律 turn_identity_mismatch——绝不回退用更早的成功轮冒充本轮。 */
    var strictKey = typeof o.targetTurnKey === "string" && o.targetTurnKey ? o.targetTurnKey : "";
    var startIdx = groups.length - 1;
    if (strictKey) {
      var targetIdx = -1;
      for (i = groups.length - 1; i >= 0; i--) {
        /* 内部轮（后台结果 / Goal 续跑 / 工作流启动）与 controlOnly 不是用户轮，不占「最新一轮」名额：
         * 它们紧跟在目标轮之后落进窗口时（后台任务完成通知即如此，12-11 真机实证）不得把目标轮判成
         * 「非最新」。遇到更新的**用户轮**仍立即拒绝——绝不回退用更早的成功轮；目标轮自身是内部轮时
         * 会被 continue 跳过、targetIdx 保持 -1，同样落 mismatch，不会借旧轮冒充本轮。 */
        var gh = groups[i] && groups[i].header;
        if (gh && (ZU_EC_INTERNAL_ORIGIN[gh.origin] || gh.executionKind === "controlOnly")) continue;
        if (groups[i] && groups[i].key === strictKey) { targetIdx = i; break; }
        return zuEcEmptyResult("unavailable", requested, "turn_identity_mismatch", winRows.length);
      }
      if (targetIdx < 0) return zuEcEmptyResult("unavailable", requested, "turn_identity_mismatch", winRows.length);
      h = groups[targetIdx].header;
      if (!h || h.state !== "completedSuccess" || ZU_EC_INTERNAL_ORIGIN[h.origin] ||
          h.executionKind === "controlOnly" || !ZU_EC_USER_ORIGIN[h.origin]) {
        return zuEcEmptyResult("unavailable", requested, "turn_identity_mismatch", winRows.length);
      }
      texts = zuEcTurnTexts(groups[targetIdx]);
      if (!texts.user || !texts.assistant) {
        return zuEcEmptyResult("unavailable", requested, "turn_identity_mismatch", winRows.length);
      }
      qualified.push({ key: groups[targetIdx].key, user: texts.user, assistant: texts.assistant });
      startIdx = targetIdx - 1;
    }
    for (i = startIdx; i >= 0 && qualified.length < requested; i--) {
      g = groups[i];
      h = g.header;
      if (!h) {
        if (i === groups.length - 1) {
          /* 尾部轮无 header：无法证明完成态 → unavailable/tail_unknown */
          return zuEcEmptyResult("unavailable", requested, "tail_unknown", winRows.length);
        }
        if (i > 0) { scanExhausted = false; break; }   /* 窗口中段的未知组：停止向旧遍历，不算耗尽 */
        break;                                        /* 窗口首组是被截断的残轮（轮头在更早的行里）：窗口已耗尽，hasOlderRows 时按合同 §11 判 partial */
      }
      if (ZU_EC_INTERNAL_ORIGIN[h.origin] || h.executionKind === "controlOnly") continue;
      if (!ZU_EC_USER_ORIGIN[h.origin]) { scanExhausted = false; break; }
      /* 尾部尚未纳入任何完成轮之前，最新几轮的 running/失败/被打断/缺正文只是「还不算历史」（用户正在这一轮里
       * 打下一条草稿是常态）：跳过它们，更早的完成轮仍是有效历史；一旦已纳入完成轮，再往旧遇到这种轮就是
       * 不可证明的历史缺口，停止不跨越（A09 整链审查实证：此前把流式尾轮当缺口会让带运行中轮的会话恒 0 历史） */
      if (h.state !== "completedSuccess") {
        if (!qualified.length) continue;
        scanExhausted = false; break;
      }
      texts = zuEcTurnTexts(g);
      if (!texts.user || !texts.assistant) {
        if (!qualified.length) continue;
        scanExhausted = false; break;
      }
      qualified.push({ key: g.key, user: texts.user, assistant: texts.assistant });
    }
    /* partial 仅当遍历耗尽窗口全部组仍未取满 N，且确有更旧行取不到（§11 修订第 2 条） */
    var isPartial = scanExhausted && hasOlder && qualified.length < requested;

    if (!qualified.length) {
      return zuEcEmptyResult("empty", requested, hasOlder ? "window_truncated" : "no_history", winRows.length);
    }

    /* 预算：从最新合格轮起整轮纳入；放不下的更旧轮不再纳入且不向更旧找替代 */
    var cumChars = 0, cumBytes = 0, cumTokens = 0;
    var included = [];
    var truncated = false;
    var exhausted = false;
    for (i = 0; i < qualified.length && included.length < requested; i++) {
      var tUser = qualified[i].user, tAsst = qualified[i].assistant;
      var uc = tUser.length, ub = zuEcUtf8Length(tUser), ut = zuEcEstTokens(tUser);
      var ac = tAsst.length, ab = zuEcUtf8Length(tAsst), at = zuEcEstTokens(tAsst);
      if (cumChars + uc + ac <= limitChars && cumBytes + ub + ab <= ZU_EC_MAX_BYTES && cumTokens + ut + at <= tokLimit) {
        included.push({ key: qualified[i].key, user: tUser, assistant: tAsst });
        cumChars += uc + ac;
        cumBytes += ub + ab;
        cumTokens += ut + at;
        continue;
      }
      if (i === 0) {
        /* 建议场景：用户正文超配额时先按开头截断（用户意图在开头），把预算让给助手结尾，
         * 而不是整轮 budget_exhausted —— 长粘贴/长日志会让建议永久缺席。 */
        if (o.keepTail === true && (uc > Math.floor(limitChars * 0.6) || ut > Math.floor(tokLimit * 0.4))) {
          /* 建议场景：用户正文按开头截断（用户意图在开头），把预算让给助手结尾。
           * 按实测 token 密度二分求最大可保留前缀：CJK 约 1.5 token/字、ASCII 约 0.5，
           * 一刀切会过压 ASCII 正文；只压字符不压 token 则长 CJK 仍会 budget_exhausted。 */
          var userCharCap = Math.floor(limitChars * 0.4);
          var userTokCap = Math.floor(tokLimit * 0.4);
          var lo = Math.min(ZU_EC_MIN_TAIL_CHARS, tUser.length), hi = Math.min(userCharCap, tUser.length), best = 0;
          for (var bs = 0; bs < 14 && lo <= hi; bs++) {
            var mid = (lo + hi) >> 1;
            var cand = tUser.slice(0, mid) + ZU_EC_TRUNCATE_MARK;
            if (zuEcEstTokens(cand) <= userTokCap && cand.length <= Math.floor(limitChars * 0.6)) { best = mid; lo = mid + 1; }
            else hi = mid - 1;
          }
          if (best > 0) {
            if (best < tUser.length) {   /* 不拆代理对 */
              var c1 = tUser.charCodeAt(best - 1);
              if (c1 >= 0xd800 && c1 <= 0xdbff) best -= 1;
            }
            if (best > 0) {
              tUser = tUser.slice(0, best) + ZU_EC_TRUNCATE_MARK;
              uc = tUser.length; ub = zuEcUtf8Length(tUser); ut = zuEcEstTokens(tUser);
            }
          }
        }
        /* 最新合格轮自身超预算：user 有限额且双方 token 余量足够时，保留 user + 行边界截断的助手文本 */
        var roomChars = limitChars - uc;
        var roomTokens = tokLimit - ut;
        if (uc <= Math.floor(limitChars * 0.6) && roomChars >= ZU_EC_MIN_TAIL_CHARS &&
            roomTokens >= ut + ZU_EC_MIN_TAIL_CHARS / 2) {
          var cutRoom = {
            chars: roomChars - ZU_EC_TRUNCATE_MARK.length,
            bytes: ZU_EC_MAX_BYTES - ub - zuEcUtf8Length(ZU_EC_TRUNCATE_MARK),
            tokens: roomTokens - Math.ceil(zuEcUtf8Length(ZU_EC_TRUNCATE_MARK) / 2)
          };
          /* 建议场景优先保结尾（结论与待确认问题在结尾）；保不住再退回头部截断，不因此整体放弃 */
          var tailText = o.keepTail === true ? zuEcCutAssistantTail(tAsst, cutRoom) : null;
          if (tailText != null) {
            included.push({ key: qualified[i].key, user: tUser, assistant: tailText });
            truncated = true;
            break;
          }
          var cutText = zuEcCutAssistant(tAsst, cutRoom);
          if (cutText != null) {
            included.push({ key: qualified[i].key, user: tUser, assistant: cutText + ZU_EC_TRUNCATE_MARK });
            truncated = true;
            break;
          }
        }
        exhausted = true;                   /* 保不住双方有意义内容：按预算不足，0 历史 */
      } else {
        truncated = true;                   /* 因预算少纳入 */
      }
      break;
    }

    if (exhausted || !included.length) {
      return zuEcEmptyResult("budget_exhausted", requested, "budget", winRows.length);
    }

    var messages = [], turnKeys = [], cc = 0, cb = 0;
    for (i = included.length - 1; i >= 0; i--) {
      messages.push(Object.freeze({ role: "user", content: included[i].user }));
      messages.push(Object.freeze({ role: "assistant", content: included[i].assistant }));
      turnKeys.push(included[i].key);
    }
    for (i = 0; i < messages.length; i++) {
      cc += messages[i].content.length;
      cb += zuEcUtf8Length(messages[i].content);
    }
    /* §11 修订第 1 条：partial 恒 window_truncated；used + truncated（预算所致）→ budget */
    var out = {
      state: isPartial ? "partial" : "used",
      requestedTurns: requested,
      actualTurns: included.length,
      truncated: truncated,
      messages: Object.freeze(messages),
      /* 轮身份与 messages 同序（每轮两行消息对应一个键）：调用方可据此证明
       * 「最新合格轮 == 触发轮」，普通增强不读该字段。 */
      turnKeys: Object.freeze(turnKeys),
      contextChars: cc,
      contextBytes: cb,
      scannedRows: winRows.length
    };
    if (strictKey) out.targetTurnKey = strictKey;
    if (isPartial) out.reason = "window_truncated";
    else if (truncated) out.reason = "budget";
    return Object.freeze(out);
  }
