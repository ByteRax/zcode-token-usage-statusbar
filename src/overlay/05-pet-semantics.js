  // ---------- PC4 Beta 语义层 · 话题分类 / 梗匹配 / 安全清洗（D3 §3/§4；contracts/semantic-registry.json v2 基线） ----------
  // 职责（A05）：TOPICS 12 主题注册表 + classifyTopic 文本话题分类；MEMES 13 梗注册表 +
  // matchMeme 梗匹配；filterSafeText 共享安全清洗（classify/match 与运行时共用）。
  // 顶层零副作用：整片只有一个 var 声明（IIFE 产出导出对象），内部只做纯计算与表构建。
  // 纯函数约束：无 DOM / 定时器 / Date.now / Math.random；随机与时间由调用方注入，本层不消费。
  // 语义基线（契约锁 §3 逐字采纳）：NFKC + casefold；英文别名 \b 词边界（"doge" 不命中
  // "dogecoin"、"sike" 不命中 "sikes"）；中文按明确短语包含、长词优先；否定 / 引号 /
  // 代码内提及过滤（代码 / URL / 路径 / secret 由 filterSafeText 先行剥离）；同消息至多 1 梗，
  // 多梗并存按「显式触发 > 最长别名 > registry priority（数值大者优先）」取一。
  // deploy / meeting / review 三梗默认仅显式口语触发：别名表只收口语短语，绝不匹配裸英文单词
  // （"deploy the service" 不触发梗），也不把编译 / 审查事件当梗（事件侧由调用方保证）。
  // TOPICS / MEMES 的 id、zh 与别名基线逐字保留 semantic-registry.json；keywords / aliases
  // 在基线上按「功能性常见词（含中英文开发缩写）」适度扩充。话题分类的弱信号（仅 1 个短词）
  // 回落 general；同分按 TOPICS 表序固定 tie-break。
  // 本片不依赖 05-pet-corpus-data.js 数据片（语料经参数注入），可独立加载与测试。
  var ZU_PC4_SEMANTICS = (function () {
    var MAX_TEXT_LEN = 2048;        // 订阅自然语言的最大 Unicode 码点（D3 §3）
    var NEG_WINDOW = 8;             // 否定上下文窗口：匹配点前 8 个字符
    var NEG_MARKERS = ["不", "没", "别", "not ", "never "];

    // ---------- 12 主题注册表（表序即固定 tie-break 序；general 恒为兜底，keywords 恒空） ----------
    var TOPICS = [
      { id: "code", zh: "编程开发", keywords: [
        "编写", "实现", "重构", "编码", "开发", "编程", "脚本", "代码", "函数", "算法", "接口",
        "function", "implement", "refactor", "coding", "script", "code", "api", "sdk", "algorithm"] },
      { id: "debug", zh: "问题排查", keywords: [
        "报错", "修复", "排查", "异常", "崩溃", "错误", "断点", "堆栈",
        "debug", "bug", "exception", "crash", "stack", "trace", "breakpoint", "stacktrace",
        "error", "debugger", "debugging"] },
      { id: "test", zh: "测试验证", keywords: [
        "测试", "验收", "单测", "用例", "断言", "覆盖率", "回归",
        "test", "tests", "testing", "assert", "regression", "e2e", "tdd", "unittest", "pytest"] },
      { id: "review", zh: "代码审查", keywords: [
        "审查", "评审", "检视", "代码审查", "对抗审查", "复审",
        "review", "audit", "code review", "pr review"] },
      { id: "deploy", zh: "部署构建", keywords: [
        "构建", "部署", "上线", "发布", "打包", "发版", "编译",
        "build", "deploy", "release", "pipeline", "bundle", "ci"] },
      { id: "git", zh: "版本管理", keywords: [
        "提交", "合并", "分支", "冲突", "仓库", "回滚", "版本管理",
        "git", "commit", "merge", "rebase", "revert", "branch", "tag", "push", "pull request"] },
      { id: "design", zh: "界面设计", keywords: [
        "界面", "设计", "交互", "样式", "配色", "原型", "视觉", "布局", "像素",
        "ui", "ux", "layout", "css", "figma"] },
      { id: "research", zh: "资料研究", keywords: [
        "调研", "搜索", "检索", "查资料", "调查", "文献", "参考资料", "搜集",
        "research", "search"] },
      { id: "data", zh: "数据分析", keywords: [
        "数据", "统计", "报表", "图表", "指标", "聚合", "数据分析", "数据库",
        "dataset", "query", "analytics", "sql", "chart"] },
      { id: "write", zh: "文档写作", keywords: [
        "文档", "润色", "写作", "撰写", "翻译", "总结", "纪要", "文案", "改稿",
        "document", "readme", "write", "docs", "blog", "changelog"] },
      { id: "planning", zh: "任务规划", keywords: [
        "规划", "计划", "拆分", "排期", "里程碑", "优先级", "待办", "拆解", "安排",
        "plan", "roadmap", "schedule", "milestone", "todo", "backlog"] },
      { id: "general", zh: "通用任务", keywords: [] }
    ];

    // ---------- 13 梗注册表（priority 用 registry 原值，数值越大越优先） ----------
    // deploy/meeting/review 的别名全部是显式口语短语（≥3 字中文短语或含梗词本身的全串），
    // 不存在裸 "deploy"/"meeting"/"review" 词条；也不收易与日常语混撞的裸口语词
    // （裸「起飞」「放大镜」会误伤「飞机马上起飞了」「帮我找个放大镜」，只留「起飞！」/
    // 「放大镜审查」等显式形）。
    var MEMES = [
      { id: "kyun", zh: "心动", aliases: ["kyun", "心动", "啾咪", "aww"], priority: 13 },
      { id: "omg", zh: "震惊", aliases: ["OMG", "天哪", "震惊", "我的天", "oh my god", "妈呀"], priority: 12 },
      { id: "doge", zh: "狗头", aliases: ["doge", "狗头", "神评"], priority: 11 },
      { id: "sike", zh: "反转", aliases: ["sike", "开玩笑啦", "骗你的", "逗你的"], priority: 10 },
      { id: "worship", zh: "膜拜", aliases: ["膜拜", "大佬受我一拜", "worship", "大佬"], priority: 9 },
      { id: "peace", zh: "和平", aliases: ["peace", "比耶", "耶 ✌", "✌", "赢了"], priority: 8 },
      { id: "doubt", zh: "怀疑人生", aliases: ["怀疑人生", "questioning life", "问号脸"], priority: 7 },
      { id: "wakuwaku", zh: "期待", aliases: ["waku waku", "wakuwaku", "哇库哇库", "搓手手"], priority: 6 },
      { id: "smilepain", zh: "苦笑", aliases: ["笑中带泪", "苦笑", "smilepain"], priority: 5 },
      { id: "ojisan", zh: "搞怪", aliases: ["ojisan", "大叔梗", "大叔笑了"], priority: 4 },
      { id: "deploy", zh: "部署梗", aliases: ["部署成功啦", "deploy 梗", "起飞！", "上线啦"], priority: 3 },
      { id: "meeting", zh: "开会梗", aliases: ["开会摸鱼", "会议梗", "meeting meme", "摸鱼开会"], priority: 2 },
      { id: "review", zh: "审查梗", aliases: ["审查一下.jpg", "review meme", "放大镜审查"], priority: 1 }
    ];

    // ---------- 基础纯函数 ----------
    function isArray(v) { return Object.prototype.toString.call(v) === "[object Array]"; }
    function isObj(v) { return !!v && typeof v === "object" && !isArray(v); }

    // 纯 ASCII 词（字母/数字/空格/连字符）→ \b 词边界匹配；其余（含 CJK/全角标点）→ 包含匹配
    function isLatinToken(folded) { return /^[a-z0-9][a-z0-9 -]*$/.test(folded); }

    function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

    function normMaxLen(v) {
      return typeof v === "number" && isFinite(v) && v >= 1 ? Math.floor(v) : MAX_TEXT_LEN;
    }

    // 按 Unicode 码点截断（D3 §3「最多 2048 码点」；先按 UTF-16 长度快路径放行）
    function truncateCp(text, maxLen) {
      if (text.length <= maxLen) return text;
      var cps = Array.from(text);
      if (cps.length <= maxLen) return text;
      return cps.slice(0, maxLen).join("");
    }

    // NFKC + casefold（JS 侧 casefold 近似为 toLowerCase；全角标点/字母随 NFKC 折叠为半角）
    function foldText(s) {
      var out = String(s == null ? "" : s);
      if (typeof out.normalize === "function") out = out.normalize("NFKC");
      return out.toLowerCase();
    }

    // 证据权重：CJK 字符计 2、其余计 1（长词权重高；空格计 1）
    function weightOf(folded) {
      var w = 0;
      for (var i = 0; i < folded.length; i++) w += folded.charCodeAt(i) >= 0x2e80 ? 2 : 1;
      return w;
    }

    // ---------- filterSafeText：共享安全清洗 ----------
    // 依次剥离 fenced code、inline code、URL、路径样 token（含 / 或 \ 的连续段）、
    // secret-like（≥32 位 hex / ≥40 位 base64 样串），并把空白折叠为单空格。
    // 返回 { text, stripped }；代码 / 链接 / 路径 / 密钥样片段里的关键词与梗词由此天然失效。
    function filterSafeText(text) {
      var raw = String(text == null ? "" : text);
      var s = raw
        .replace(/```[\s\S]*?```/g, " ")          // fenced code 块整体剔除
        .replace(/`[^`\n]*`/g, " ")               // inline code 片段剔除
        .replace(/https?:\/\/\S+/gi, " ")         // URL
        .replace(/www\.\S+/gi, " ")               // 裸 www 链接
        .replace(/\S*[/\\]\S*/g, " ")             // 路径样 token
        .replace(/\b[0-9a-f]{32,}\b/gi, " ")      // hex ≥32（secret-like）
        .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, " ") // base64 样长串
        .replace(/\s+/g, " ")
        .replace(/^\s+|\s+$/g, "");
      return { text: s, stripped: s !== raw };
    }

    // ---------- 话题索引（装载期一次性纯构建；正则按词边界预编译） ----------
    var TOPIC_INDEX = TOPICS.map(function (t) {
      var kws = (t.keywords || []).map(function (kw) {
        var f = foldText(kw);
        var latin = isLatinToken(f);
        return { f: f, latin: latin, re: latin ? new RegExp("\\b" + escapeRe(f) + "\\b", "g") : null, w: weightOf(f) };
      });
      return { id: t.id, zh: t.zh, kws: kws };
    });

    // 文本话题分类（D3 §3）：清洗 → 折叠 → 关键词证据（命中关键词数 × 长度）→
    // 固定 tie-break（TOPICS 表序）；同分保持先表序。置信度：≥2 词或权重 ≥5 → strong；
    // 单词权重 ≥3 → medium；仅 1 个短词（权重 <3）→ 弱信号回落 general。
    function classifyTopic(text, opts) {
      var o = opts || {};
      if (typeof text !== "string" || !text.length) return { topicId: "general", confidence: "weak" };
      var cleaned = filterSafeText(truncateCp(text, normMaxLen(o.maxLen))).text;
      var folded = foldText(cleaned);
      if (!folded) return { topicId: "general", confidence: "weak" };
      var bestId = "", bestW = 0, bestN = 0;
      for (var ti = 0; ti < TOPIC_INDEX.length; ti++) {
        var t = TOPIC_INDEX[ti], w = 0, n = 0;
        for (var ki = 0; ki < t.kws.length; ki++) {
          var kw = t.kws[ki], hit = false;
          if (kw.latin) {
            kw.re.lastIndex = 0;
            hit = kw.re.test(folded);
          } else {
            hit = folded.indexOf(kw.f) >= 0;
          }
          if (hit) { w += kw.w; n++; }   // 同一关键词去重计一次（证据=命中的关键词集合）
        }
        if (w > bestW) { bestW = w; bestN = n; bestId = t.id; }   // 严格更大才替换 → 表序 tie-break
      }
      if (bestW === 0) return { topicId: "general", confidence: "weak" };
      if (bestN >= 2 || bestW >= 5) return { topicId: bestId, confidence: "strong" };
      if (bestW >= 3) return { topicId: bestId, confidence: "medium" };
      return { topicId: "general", confidence: "weak" };          // 弱信号：仅 1 个短词
    }

    // ---------- 梗索引（装载期一次性纯构建） ----------
    // explicit：调用式别名（含「梗」/「meme」/「.jpg」标记，即直接点名玩梗的写法）。
    var MEME_INDEX = MEMES.map(function (m) {
      return {
        id: m.id, zh: m.zh, priority: m.priority,
        aliases: (m.aliases || []).map(function (a) {
          var f = foldText(a);
          var latin = isLatinToken(f);
          return {
            raw: a, f: f, latin: latin,
            re: latin ? new RegExp("\\b" + escapeRe(f) + "\\b", "g") : null,
            len: f.length,
            explicit: f.indexOf("梗") >= 0 || f.indexOf("meme") >= 0 || f.indexOf(".jpg") >= 0
          };
        })
      };
    });

    // 引号跨度（折叠文本上计算）：匹配点落在任意引号内 → 视为「引号内提及」弃用
    var QUOTE_RE = /("[^"\n]*")|('[^'\n]*')|(“[^”\n]*”)|(‘[^’\n]*’)|(「[^「」\n]*」)|(『[^『』\n]*』)|(《[^《》\n]*》)/g;

    function quoteRangesOf(folded) {
      var ranges = [], m;
      QUOTE_RE.lastIndex = 0;
      while ((m = QUOTE_RE.exec(folded)) !== null) {
        ranges.push([m.index, m.index + m[0].length]);
        if (m.index === QUOTE_RE.lastIndex) QUOTE_RE.lastIndex++;
      }
      return ranges;
    }

    function inRanges(ranges, pos) {
      for (var i = 0; i < ranges.length; i++) {
        if (pos >= ranges[i][0] && pos < ranges[i][1]) return true;
      }
      return false;
    }

    // 单别名在折叠文本上找第一个「未否定、不在引号内」的命中下标；无则 -1。
    function matchAliasAt(alias, folded, ranges, explicit) {
      var positions = [], m, idx;
      if (alias.latin) {
        alias.re.lastIndex = 0;
        while ((m = alias.re.exec(folded)) !== null) {
          positions.push(m.index);
          if (m.index === alias.re.lastIndex) alias.re.lastIndex++;   // 零宽保护
        }
      } else {
        idx = folded.indexOf(alias.f);
        while (idx >= 0) {
          positions.push(idx);
          idx = folded.indexOf(alias.f, idx + 1);
        }
      }
      for (var i = 0; i < positions.length; i++) {
        var pos = positions[i];
        if (!explicit && inRanges(ranges, pos)) continue;             // 引号内提及弃
        if (!explicit) {                                              // 否定上下文过滤（前 8 字符窗口）
          var from = pos - NEG_WINDOW;
          if (from < 0) from = 0;
          var win = folded.slice(from, pos);
          var negated = false;
          for (var k = 0; k < NEG_MARKERS.length; k++) {
            if (win.indexOf(NEG_MARKERS[k]) >= 0) { negated = true; break; }
          }
          if (negated) continue;
        }
        return pos;
      }
      return -1;
    }

    // 多梗并存取一：显式别名 > 最长别名 > registry priority（数值大者优先）> 表序稳定。
    function candidateBetter(a, b) {
      if (a.explicit !== b.explicit) return a.explicit;
      if (a.len !== b.len) return a.len > b.len;
      return a.priority > b.priority;
    }

    // 梗匹配（D3 §4）：enabled:false 直接关闭（授权宿主文本感知才可自动监听，由调用方把关）；
    // opts.explicit:true 表示调用方声明本次为显式玩梗上下文（实验室 / 显式聊天入口），
    // 此时跳过否定 / 引号过滤（代码清洗仍生效——代码内提及任何模式都不算）。
    // 返回 { memeId, matched, pos }；pos 为「清洗 + NFKC 折叠后」文本中的下标。无匹配 → null。
    function matchMeme(text, opts) {
      var o = opts || {};
      if (o.enabled === false) return null;
      if (typeof text !== "string" || !text.length) return null;
      var explicit = o.explicit === true;
      var folded = foldText(filterSafeText(truncateCp(text, normMaxLen(o.maxLen))).text);
      if (!folded) return null;
      var ranges = explicit ? [] : quoteRangesOf(folded);
      var best = null;
      for (var mi = 0; mi < MEME_INDEX.length; mi++) {
        var meme = MEME_INDEX[mi], mBest = null;
        for (var ai = 0; ai < meme.aliases.length; ai++) {
          var alias = meme.aliases[ai];
          var pos = matchAliasAt(alias, folded, ranges, explicit);
          if (pos < 0) continue;
          if (!mBest || alias.len > mBest.alias.len) mBest = { alias: alias, pos: pos };   // 同梗取最长别名
        }
        if (!mBest) continue;
        var cand = {
          memeId: meme.id, matched: mBest.alias.raw, pos: mBest.pos,
          priority: meme.priority, explicit: mBest.alias.explicit, len: mBest.alias.len
        };
        if (!best || candidateBetter(cand, best)) best = cand;
      }
      return best ? { memeId: best.memeId, matched: best.matched, pos: best.pos } : null;
    }

    return {
      TOPICS: TOPICS,
      MEMES: MEMES,
      classifyTopic: classifyTopic,
      matchMeme: matchMeme,
      filterSafeText: filterSafeText
    };
  })();
