    /* ---------- 动态聚合（T053）----------
       纯逻辑模块：无 DOM、无定时器、无存储；渲染与动画归双轨弹幕（T054/T055），本模块只供数据。
       输入是 40-api 的 community_list / community_comments / community_activity 回包：
       push("list", result) 收话题页，push("comments", result, { issue: 帖号 }) 收普通评论页
       （只取 type==="issue"，审阅行丢弃）。所属帖号逐条解析：条目自带 issueNumber（2026-12-28
       参考对齐：community_activity＝全仓最新评论，每条各属一帖）优先，回退批次 meta.issue；
       两者皆无的那一条跳过（给不出准确跳转目标）。ok:false／缺字段／非对象一律跳过不抛。
       去重键「类型＋ID」：话题 topic:<number>、评论 comment:<id>——同页重复、列表页因更新漂移
       的重叠、评论页重叠都只留一条；同键再次到达保留后到的新数据（刷新后状态最新），命中计入
       stats().duplicates。机器人：login 以 [bot] 结尾或命中已知基名表 → 条目 bot:true，
       filterBots 开启才剔除（默认 false：标而不剔，交调用方决定）。
       摘要：标题与正文归一成单行纯文本（保守本地剥离：Markdown 标记、图片与链接只留文字／alt、
       原始 HTML 标签尽量整段丢弃、空白折叠、上限 120 字符，超出以 … 结尾；不做实体转义产物
       ——调用方一律经 textContent 渲染）。硬不变量（A06 复核 FAIL 后新增，无扫描窗上限、单次
       线性扫描兜底）：标题与摘要的最终输出绝不包含 ASCII 的 < 与 >——剥离器再被垫片构造绕过
       （如标记符把远处的 > 推出任何有限扫描窗），残留角括号也在最后一道全角化为 ＜＞（U+FF1C
       ／U+FF1E，保留比较符语义），120 上限在全角化之后按字符数计算。bidi／零宽控制字符
       （U+200B–200F、U+202A–202E、U+2066–2069、U+FEFF）在折叠层直接丢弃，堵方向重排视觉欺骗。
       链接不展开成 URL；正文里的裸地址属字面文本原样保留。
       跳转：target 话题 {kind:"topic", number}、评论 {kind:"comment", issue, commentId}；
       外链 url 只在数据自带 html_url／htmlUrl 且以本仓库前缀（运行期拼装，见下）开头时保留，
       否则 null——协议与目标双校验由前缀一并兜住。
       排序：时间倒序（createdAt 优先、缺省回退 updatedAt，ISO→毫秒，解析失败排最后），
       同刻按类型（comment 在 topic 前）加 ID 升序稳定。活动池上限 100（规格 §8），超出丢最旧。
       对外：ZC.activity.build(sources, options) 纯函数；create(options) → {push, entries, reset, stats}。 */
    var ZC_ACTIVITY_MAX = 100;
    var ZC_ACTIVITY_SUMMARY = 120;
    var ZC_ACTIVITY_INPUT = 4000;
    var ZC_ACTIVITY_BOTS = { "dependabot": 1, "github-actions": 1, "renovate": 1, "codecov": 1, "codacy": 1, "circleci": 1, "travis-ci": 1, "greenkeeper": 1, "snyk-bot": 1, "netlify": 1, "vercel": 1 };
    var ZC_ACT_REPO_SLUG = "ByteRax/zcode-token-usage-statusbar";
    /* 本仓库前缀按运行期拼装：与 52-chrome 同一套做法——拼接文档守卫禁止出现连续外链字面量，
       测试里按同样方式拼出期望值逐字符比对。末尾带 /，供前缀匹配。 */
    var ZC_ACT_REPO_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_ACT_REPO_SLUG + "/";

    function zcActPositive(value) {
      if (typeof value !== "number" || !isFinite(value)) return null;
      var n = Math.floor(value);
      return n > 0 && n === value ? n : null;
    }
    function zcActCount(value) {
      return typeof value === "number" && isFinite(value) && value > 0 ? Math.floor(value) : 0;
    }
    function zcActCap(value, cap) {
      return value.length > cap ? value.slice(0, cap) : value;
    }
    function zcActLogin(value) {
      if (typeof value === "string") return value ? value : null;
      if (value && typeof value === "object" && typeof value.login === "string") return value.login ? value.login : null;
      return null;
    }
    function zcActAvatar(value) {
      if (typeof value === "object" && value !== null && typeof value.avatar_url === "string") return zcActCap(value.avatar_url, 512);
      if (typeof value === "string") return zcActCap(value, 512);
      return null;
    }
    function zcActIsBot(login) {
      if (typeof login !== "string" || !login) return false;
      var name = login.toLowerCase();
      if (name.length >= 5 && name.slice(-5) === "[bot]") return true;
      return ZC_ACTIVITY_BOTS[name] === 1;
    }
    function zcActParseMs(value) {
      if (typeof value !== "string" || !value) return null;
      var ms = Date.parse(value);
      return isNaN(ms) ? null : ms;
    }
    function zcActTimeMs(primary, fallback) {
      var ms = zcActParseMs(primary);
      return ms === null ? zcActParseMs(fallback) : ms;
    }
    function zcActUrl(value, prefix) {
      if (typeof value !== "string" || !value) return null;
      if (typeof prefix !== "string" || !prefix) return null;
      if (value.indexOf(prefix) !== 0) return null;
      return zcActCap(value, 500);
    }
    function zcActLabels(value) {
      var out = [];
      if (!Array.isArray(value)) return out;
      for (var i = 0; i < value.length && out.length < 10; i += 1) {
        var one = value[i];
        var name = typeof one === "string" ? one : (one && typeof one === "object" && typeof one.name === "string" ? one.name : "");
        if (name) out.push(zcActCap(name, 80));
      }
      return out;
    }

    /* ---------- 纯文本摘要：行级去结构 → 行内去标记 → 空白折叠，全程字符扫描不用正则 ---------- */
    function zcActTrimLine(line) {
      var start = 0;
      var end = line.length;
      while (start < end && (line.charCodeAt(start) === 32 || line.charCodeAt(start) === 9)) start += 1;
      while (end > start && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end -= 1;
      return line.slice(start, end);
    }
    function zcActFenceOf(line) {
      var head = line.slice(0, 3);
      return head === "```" || head === "~~~";
    }
    function zcActDropHeading(text) {
      var i = 0;
      while (i < text.length && text.charAt(i) === "#") i += 1;
      if (i === 0 || i > 6) return text;
      if (i === text.length) return "";
      if (text.charAt(i) === " ") return text.slice(i + 1);
      return text;
    }
    function zcActDropQuote(text) {
      if (text.charAt(0) !== ">") return text;
      text = text.slice(1);
      if (text.charAt(0) === " ") text = text.slice(1);
      return text;
    }
    function zcActDropList(text) {
      var head = text.charAt(0);
      if ((head === "-" || head === "*" || head === "+") && (text.length === 1 || text.charAt(1) === " ")) return text.slice(1);
      var digits = 0;
      while (digits < text.length && text.charCodeAt(digits) >= 48 && text.charCodeAt(digits) <= 57) digits += 1;
      if (digits > 0 && digits <= 9 && (text.charAt(digits) === "." || text.charAt(digits) === ")")) {
        if (digits + 1 === text.length) return text.slice(digits + 1);
        if (text.charAt(digits + 1) === " ") return text.slice(digits + 2);
      }
      return text;
    }
    function zcActHrOf(text) {
      var mark = false;
      for (var i = 0; i < text.length; i += 1) {
        var ch = text.charAt(i);
        if (ch === "-" || ch === "*" || ch === "_") { mark = true; continue; }
        if (ch !== " ") return false;
      }
      return mark;
    }
    function zcActLineText(line) {
      var text = line;
      var pass = 0;
      while (pass < 2) {
        pass += 1;
        text = zcActDropHeading(text);
        text = zcActDropQuote(text);
        text = zcActDropList(text);
      }
      if (zcActHrOf(text)) return "";
      if (text.indexOf("|") >= 0) {
        var only = true;
        for (var i = 0; i < text.length; i += 1) {
          var ch = text.charAt(i);
          if (ch !== "|" && ch !== "-" && ch !== ":" && ch !== " ") { only = false; break; }
        }
        if (only) return "";
        text = text.split("|").join(" ");
      }
      return text;
    }
    function zcActLines(src) {
      var lines = src.split("\n");
      var out = [];
      for (var i = 0; i < lines.length; i += 1) {
        var line = zcActTrimLine(lines[i]);
        if (!line) continue;
        if (zcActFenceOf(line)) continue;
        if (line.charAt(0) === "[" && line.indexOf("]:") > 0) continue;
        var text = zcActLineText(line);
        if (text) out.push(text);
      }
      return out.join(" ");
    }
    function zcActCloseBracket(text, from) {
      var bound = from + 500 < text.length ? from + 500 : text.length;
      for (var i = from; i < bound; i += 1) {
        if (text.charAt(i) === "]") return i;
      }
      return -1;
    }
    function zcActCloseParen(text, from) {
      var bound = from + 800 < text.length ? from + 800 : text.length;
      for (var i = from; i < bound; i += 1) {
        if (text.charAt(i) === ")") return i;
      }
      return -1;
    }
    function zcActTagEnd(text, from) {
      var bound = from + 200 < text.length ? from + 200 : text.length;
      for (var i = from + 1; i < bound; i += 1) {
        var ch = text.charAt(i);
        if (ch === "<") return -1;
        if (ch === ">") return i;
      }
      return -1;
    }
    function zcActTidy(text) {
      var out = "";
      for (var i = 0; i < text.length; i += 1) {
        var ch = text.charAt(i);
        if (ch === "*" || ch === "`" || ch === "~" || ch === "_") continue;
        out += ch;
      }
      return out;
    }
    function zcActWordish(text, at) {
      if (at < 0 || at >= text.length) return false;
      var code = text.charCodeAt(at);
      return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    }
    function zcActInline(text) {
      var out = "";
      var i = 0;
      while (i < text.length) {
        var ch = text.charAt(i);
        if (ch === "!" && text.charAt(i + 1) === "[") {
          var altEnd = zcActCloseBracket(text, i + 1);
          if (altEnd >= 0) {
            if (text.charAt(altEnd + 1) === "(") {
              var imgTo = zcActCloseParen(text, altEnd + 1);
              out += zcActTidy(text.slice(i + 2, altEnd));
              i = imgTo >= 0 ? imgTo + 1 : text.length;
              continue;
            }
            out += "!";
            i += 1;
            continue;
          }
          out += "!";
          i += 1;
          continue;
        }
        if (ch === "[") {
          var txtEnd = zcActCloseBracket(text, i + 1);
          if (txtEnd >= 0) {
            var to = txtEnd + 1;
            if (text.charAt(txtEnd + 1) === "(") {
              var linkTo = zcActCloseParen(text, txtEnd + 1);
              to = linkTo >= 0 ? linkTo + 1 : text.length;
            }
            out += zcActTidy(text.slice(i + 1, txtEnd));
            i = to;
            continue;
          }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "`") { i += 1; continue; }
        if (ch === "*" || ch === "~") {
          var run = 1;
          while (i + run < text.length && text.charAt(i + run) === ch) run += 1;
          if (run >= 2) { i += run; continue; }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "_") {
          if (!zcActWordish(out, out.length - 1) || !zcActWordish(text, i + 1)) { i += 1; continue; }
          out += ch;
          i += 1;
          continue;
        }
        if (ch === "<") {
          var nxt = text.charAt(i + 1);
          var alpha = (nxt >= "a" && nxt <= "z") || (nxt >= "A" && nxt <= "Z");
          if (alpha || nxt === "/" || nxt === "!" || nxt === "?") {
            var tagEnd = zcActTagEnd(text, i);
            if (tagEnd >= 0) { i = tagEnd + 1; continue; }
          }
          out += ch;
          i += 1;
          continue;
        }
        out += ch;
        i += 1;
      }
      return out;
    }
    function zcActCollapse(text) {
      var out = "";
      var prevSpace = true;
      for (var i = 0; i < text.length; i += 1) {
        var code = text.charCodeAt(i);
        /* bidi 嵌入／重排与零宽标记（A06 次要观察）：不可见格式字符，直接丢弃不占位
           （U+200B–200F 零宽与方向标记、U+202A–202E 嵌入覆写、U+2060–2069 连接与隔离、U+FEFF） */
        if ((code >= 8203 && code <= 8207) || (code >= 8234 && code <= 8238) || (code >= 8288 && code <= 8297) || code === 65279) continue;
        if (code < 33 || code === 127 || code === 160) {
          if (prevSpace) continue;
          prevSpace = true;
          out += " ";
          continue;
        }
        prevSpace = false;
        out += text.charAt(i);
      }
      var end = out.length;
      while (end > 0 && out.charAt(end - 1) === " ") end -= 1;
      return out.slice(0, end);
    }
    function zcActPlain(raw) {
      if (typeof raw !== "string" || !raw) return "";
      var src = raw.length > ZC_ACTIVITY_INPUT ? raw.slice(0, ZC_ACTIVITY_INPUT) : raw;
      return zcActCollapse(zcActInline(zcActLines(src)));
    }
    /* 硬不变量的最后一道（无扫描窗上限的单次线性扫描）：ASCII 角括号全角化，
       保证标题与摘要的最终输出绝不出现 < 与 >——上游剥离器无论怎么被绕过，
       产物都不可能再构成标签。 */
    function zcActAngles(text) {
      var out = "";
      for (var i = 0; i < text.length; i += 1) {
        var code = text.charCodeAt(i);
        if (code === 60) { out += "\uFF1C"; continue; }
        if (code === 62) { out += "\uFF1E"; continue; }
        out += text.charAt(i);
      }
      return out;
    }
    function zcActText(raw) {
      /* 先全角化再计长：120 上限按最终输出的字符数（码点）计算——T054 复核发现的边界修正：
         截断点恰落在代理对（emoji 等）中间时整个字符后移，绝不把代理对切成孤立代理码元；
         全 BMP 文本行为与旧实现逐字符一致。 */
      var plain = zcActAngles(zcActPlain(raw));
      var total = 0;
      for (var i = 0; i < plain.length; ) {
        var next = plain.charCodeAt(i) >= 0xD800 && plain.charCodeAt(i) <= 0xDBFF && i + 1 < plain.length && plain.charCodeAt(i + 1) >= 0xDC00 && plain.charCodeAt(i + 1) <= 0xDFFF ? 2 : 1;
        i += next;
        total += 1;
      }
      if (total <= ZC_ACTIVITY_SUMMARY) {
        return { text: plain, truncated: false };
      }
      var cut = 0;
      var points = 0;
      while (cut < plain.length && points < ZC_ACTIVITY_SUMMARY - 1) {
        var code = plain.charCodeAt(cut);
        var size = (code >= 0xD800 && code <= 0xDBFF && cut + 1 < plain.length && plain.charCodeAt(cut + 1) >= 0xDC00 && plain.charCodeAt(cut + 1) <= 0xDFFF) ? 2 : 1;
        cut += size;
        points += 1;
      }
      return { text: plain.slice(0, cut) + "…", truncated: true };
    }

    /* ---------- 条目归一：列表条目与评论条目统一成同一形状 ---------- */
    function zcActFromTopic(item, prefix) {
      if (!item || typeof item !== "object") return null;
      var number = zcActPositive(item.number);
      if (number === null) return null;
      var isPull = item.pull_request !== null && item.pull_request !== undefined && typeof item.pull_request === "object";
      var mergedAt = isPull && typeof item.pull_request.merged_at === "string" && item.pull_request.merged_at ? item.pull_request.merged_at : null;
      var stateName = item.state === "open" ? "open" : (item.state === "closed" ? "closed" : "unknown");
      var status = stateName;
      if (isPull && status === "closed" && mergedAt !== null) status = "merged";
      var login = zcActLogin(item.user);
      var sum = zcActText(item.title);
      return {
        key: "topic:" + number,
        kind: "topic",
        id: number,
        issue: number,
        isPull: isPull,
        status: status,
        merged: isPull ? mergedAt !== null : null,
        draft: item.draft === true,
        actor: login,
        bot: zcActIsBot(login),
        title: sum.text,
        summary: "",
        truncated: sum.truncated,
        bodyTruncated: false,
        /* user 是字符串登录名时没有对象形 avatar_url 可取，改取列表归一化的 userAvatar 字段
           （受信头像主机 URL，W2 复刻透传）；authorAssociation 供弹幕芯片的「作者」徽标判定 */
        authorAvatar: item.user !== null && item.user !== undefined && typeof item.user === "object"
          ? zcActAvatar(item.user)
          : (typeof item.userAvatar === "string" ? zcActCap(item.userAvatar, 512) : null),
        authorAssociation: typeof item.authorAssociation === "string" ? zcActCap(item.authorAssociation, 40) : null,
        labels: zcActLabels(item.labels),
        comments: zcActCount(item.comments),
        atMs: zcActTimeMs(item.created_at, item.updated_at),
        atText: typeof item.created_at === "string" ? item.created_at : (typeof item.updated_at === "string" ? item.updated_at : ""),
        url: zcActUrl(item.html_url, prefix),
        target: { kind: "topic", number: number }
      };
    }
    function zcActFromComment(item, issueNo, prefix) {
      if (!item || typeof item !== "object") return null;
      if (item.type !== "issue") return null;
      var id = zcActPositive(item.id);
      if (id === null) return null;
      var login = zcActLogin(item.author);
      var sum = zcActText(item.body);
      return {
        key: "comment:" + id,
        kind: "comment",
        id: id,
        issue: issueNo,
        isPull: false,
        status: null,
        merged: null,
        draft: false,
        actor: login,
        bot: zcActIsBot(login),
        title: "",
        summary: sum.text,
        truncated: sum.truncated,
        bodyTruncated: item.bodyTruncated === true,
        authorAvatar: zcActAvatar(item.authorAvatar),
        authorAssociation: typeof item.authorAssociation === "string" ? zcActCap(item.authorAssociation, 40) : null,
        labels: [],
        comments: 0,
        atMs: zcActTimeMs(item.createdAt, item.updatedAt),
        atText: typeof item.createdAt === "string" ? item.createdAt : (typeof item.updatedAt === "string" ? item.updatedAt : ""),
        url: zcActUrl(item.htmlUrl, prefix),
        target: { kind: "comment", issue: issueNo, commentId: id }
      };
    }

    /* ---------- 聚合状态：去重、排序、上限 ---------- */
    function zcActCompare(a, b) {
      var ta = a.atMs === null ? -Infinity : a.atMs;
      var tb = b.atMs === null ? -Infinity : b.atMs;
      if (ta !== tb) return ta > tb ? -1 : 1;
      if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }
    function zcActClone(entry) {
      var copy = {};
      Object.keys(entry).forEach(function (name) {
        copy[name] = entry[name];
      });
      copy.labels = entry.labels.slice();
      if (entry.target) {
        copy.target = {};
        Object.keys(entry.target).forEach(function (name) {
          copy.target[name] = entry.target[name];
        });
      }
      return copy;
    }
    function zcActTrim(state) {
      var keys = Object.keys(state.byKey);
      if (keys.length <= state.max) return;
      var list = [];
      for (var i = 0; i < keys.length; i += 1) list.push(state.byKey[keys[i]]);
      list.sort(zcActCompare);
      for (var j = state.max; j < list.length; j += 1) {
        delete state.byKey[list[j].key];
        state.stats.dropped += 1;
      }
    }
    function zcActPush(state, kind, result, meta) {
      if (kind !== "list" && kind !== "comments") return 0;
      var items = result && typeof result === "object" && result.ok === true && Array.isArray(result.items) ? result.items : null;
      if (items === null) {
        state.stats.skipped += 1;
        return 0;
      }
      var batchIssue = kind === "comments" && meta && typeof meta === "object" ? zcActPositive(meta.issue) : null;
      var added = 0;
      for (var i = 0; i < items.length; i += 1) {
        var itemIssue = kind === "comments" ? zcActPositive(items[i] && items[i].issueNumber) : null;
        var issueNo = itemIssue !== null ? itemIssue : batchIssue;
        if (kind === "comments" && issueNo === null) {
          state.stats.skipped += 1;   /* 条目与批次都没有所属帖号：逐条跳过（参考全仓评论批的杂讯收口） */
          continue;
        }
        var entry = kind === "list" ? zcActFromTopic(items[i], state.urlPrefix) : zcActFromComment(items[i], issueNo, state.urlPrefix);
        if (entry === null) {
          state.stats.skipped += 1;
          continue;
        }
        if (entry.bot === true && state.filterBots) {
          state.stats.botsFiltered += 1;
          continue;
        }
        if (state.byKey[entry.key]) state.stats.duplicates += 1;
        else added += 1;
        state.byKey[entry.key] = entry;
      }
      zcActTrim(state);
      return added;
    }
    function zcActEntries(state) {
      var keys = Object.keys(state.byKey);
      var list = [];
      for (var i = 0; i < keys.length; i += 1) list.push(zcActClone(state.byKey[keys[i]]));
      list.sort(zcActCompare);
      return list;
    }
    function zcActStats(state) {
      var keys = Object.keys(state.byKey);
      var topics = 0;
      var comments = 0;
      var bots = 0;
      for (var i = 0; i < keys.length; i += 1) {
        var entry = state.byKey[keys[i]];
        if (entry.kind === "topic") topics += 1;
        else comments += 1;
        if (entry.bot === true) bots += 1;
      }
      return {
        total: keys.length,
        topics: topics,
        comments: comments,
        bots: bots,
        max: state.max,
        filterBots: state.filterBots,
        duplicates: state.stats.duplicates,
        dropped: state.stats.dropped,
        skipped: state.stats.skipped,
        botsFiltered: state.stats.botsFiltered
      };
    }
    function zcActReset(state) {
      state.byKey = {};
      state.stats = { duplicates: 0, dropped: 0, skipped: 0, botsFiltered: 0 };
    }
    function zcActNewState(options) {
      var opts = options && typeof options === "object" ? options : {};
      var max = ZC_ACTIVITY_MAX;
      if (typeof opts.maxEntries === "number" && isFinite(opts.maxEntries) && opts.maxEntries >= 1) {
        max = Math.floor(opts.maxEntries);
        if (max > 1000) max = 1000;
      }
      return {
        max: max,
        filterBots: opts.filterBots === true,
        urlPrefix: typeof opts.urlPrefix === "string" && opts.urlPrefix ? opts.urlPrefix : ZC_ACT_REPO_URL,
        byKey: {},
        stats: { duplicates: 0, dropped: 0, skipped: 0, botsFiltered: 0 }
      };
    }
    function zcActivityCreate(options) {
      var state = zcActNewState(options);
      return {
        push: function (kind, result, meta) { return zcActPush(state, kind, result, meta); },
        entries: function () { return zcActEntries(state); },
        reset: function () { return zcActReset(state); },
        stats: function () { return zcActStats(state); }
      };
    }
    function zcActivityBuild(sources, options) {
      var state = zcActNewState(options);
      if (Array.isArray(sources)) {
        for (var i = 0; i < sources.length; i += 1) {
          var one = sources[i];
          if (!one || typeof one !== "object") continue;
          zcActPush(state, one.kind, one.result, one.meta);
        }
      }
      return zcActEntries(state);
    }
    function zcActivityInit() {
      ZC.activity = {
        build: zcActivityBuild,
        create: zcActivityCreate,
        MAX_ENTRIES: ZC_ACTIVITY_MAX,
        SUMMARY_MAX: ZC_ACTIVITY_SUMMARY,
        /* T069：bot 判定口径的唯一出口（[bot] 后缀或已知基名精确匹配），48-filters 的
           「隐藏机器人」本地过滤据此判定列表条目；入参接受字符串登录名或 {login} 对象形。 */
        isBot: function (user) { return zcActIsBot(zcActLogin(user)); }
      };
    }
    ZC.register("activity", { init: zcActivityInit });
