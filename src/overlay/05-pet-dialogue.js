  // ---------- PC4 Beta 语料选择与质量门 · 台词选择器 / 语料校验（D3 §1；契约锁 §4） ----------
  // 职责（A03 逻辑部分）：pick 加权抽样选择器、validateCorpus 语料质量门、corpusQuotaReport 配额报表。
  // 本片不依赖 05-pet-corpus-data.js 数据片（语料经参数注入），也不依赖 05-pet-semantics.js；
  // 注册表 id（主题 / 梗 / 人格 / 天气类）在此按 contracts/semantic-registry.json v2 常量镜像，
  // 供数据片构建脚本离线复用校验器。顶层零副作用：整片只有一个 var 声明（IIFE 产出导出对象）。
  // 纯函数约束：无 DOM / 定时器 / Date.now / Math.random——随机经 opts.rng 注入，缺 rng 一律
  // fail-closed 返回 null（宁可不说，D3 §1）。pick 不使用固定 lineSalt（契约锁 §4 X04 废除），
  // 近期展示由调用方每次传入 query.excludeRecent；同一次 pick 不修改任何入参（无副作用）。
  // 选择链（D3 §1）：场景（category/subtype）/ 语言 / 主题 / 人格过滤 → 排除最近 recentMax
  // 个实际展示 ID → 小类别不足时按 category 内兼容通用池扩大（同 category 且 topics 含
  // "general" 或同 topic，放宽 subtype 与主题精确匹配，语言 / 人格仍硬过滤）→ 仍不足则放宽
  // 历史（忽略 excludeRecent，不破坏场景过滤）→ rng 加权抽样（weight 1..5，权重=weight）。
  var ZU_PC4_DIALOGUE = (function () {
    var ZH_MAX = 60;      // 台词极限 60 汉字（D3 §1 红线；推荐 8–24 属软约束，本门不查）
    var EN_MAX = 160;     // 台词极限 160 字符
    var RECENT_MAX_DEFAULT = 20;   // 避免最近 20 个实际展示 ID（契约锁 §1 recentDialogueIds）
    var WARN_MAX = 500;   // 近重复告警条数上限（超出仍计数 counts.nearDupPairs，不刷爆返回值）

    // 10 主类与配额基线（registry corpusMinima 逐字采纳）
    var CATEGORIES = ["work", "topic", "daily", "meme", "care", "weather", "dream", "greeting", "manual", "chat"];
    var CATEGORY_MINIMA = { work: 120, topic: 90, daily: 90, meme: 65, care: 45, weather: 45, dream: 40, greeting: 35, manual: 35, chat: 35 };

    // 固定 subtype 集与子配额（work 各 ≥10；topic 12 主题各 ≥5；meme 13 各 ≥5；
    // care 4 类各 ≥8；weather 7 类各 ≥5；daily/dream/greeting/manual/chat 不设固定词表）
    var WORK_SUBTYPES = ["thinking", "typing", "tool", "subagent", "compacting", "success", "error"];
    var TOPIC_IDS = ["code", "debug", "test", "review", "deploy", "git", "design", "research", "data", "write", "planning", "general"];
    var MEME_IDS = ["kyun", "omg", "doge", "sike", "worship", "peace", "doubt", "wakuwaku", "smilepain", "ojisan", "deploy", "meeting", "review"];
    var CARE_SUBTYPES = ["sedentary", "stalled", "return", "latenight"];   // 语料/构建器全小写（R2-S1 对齐）
    var WEATHER_SUBTYPES = ["thunder", "snow", "rain", "frost", "fog", "heat", "wind"];
    var PERSONAS = ["default", "worker", "tech", "gentle", "playful", "calm"];

    function eachMin(list, min) {
      var out = {};
      for (var i = 0; i < list.length; i++) out[list[i]] = min;
      return out;
    }
    // category → { subtype: 最小配额 }；只登记有固定词表的五类
    var SUBTYPE_MINIMA = {
      work: eachMin(WORK_SUBTYPES, 10),
      topic: eachMin(TOPIC_IDS, 5),
      meme: eachMin(MEME_IDS, 5),
      care: eachMin(CARE_SUBTYPES, 8),
      weather: eachMin(WEATHER_SUBTYPES, 5)
    };

    // ---------- 基础纯函数 ----------
    function isArray(v) { return Object.prototype.toString.call(v) === "[object Array]"; }
    function isObj(v) { return !!v && typeof v === "object" && !isArray(v); }

    // NFKC + casefold + 去空白标点（只保留字母数字与 CJK/假名/谚文区间）→ 精确重复判定键
    function dedupFold(s) {
      var out = String(s == null ? "" : s);
      if (typeof out.normalize === "function") out = out.normalize("NFKC");
      out = out.toLowerCase();
      return out.replace(/[^0-9a-z\u3040-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g, "");
    }

    function clampWeight(w) {
      if (typeof w === "number" && isFinite(w)) {
        w = Math.floor(w);
        if (w >= 1 && w <= 5) return w;
      }
      return 1;   // 非法权重按 1 参与（质量门另行报错），不让坏数据垄断抽样
    }

    // 加权抽样：权重=weight（1..5）；rng()∈[0,1) 由调用方注入；返回 {entry, poolSize}。
    function weightedPick(pool, rng) {
      var total = 0, ws = [], i;
      for (i = 0; i < pool.length; i++) {
        ws.push(clampWeight(pool[i].weight));
        total += ws[i];
      }
      var r = rng();
      if (typeof r !== "number" || !isFinite(r) || r < 0) r = 0;
      if (r > 1) r = 1;
      var acc = 0;
      for (i = 0; i < pool.length; i++) {
        acc += ws[i];
        if (r * total < acc) return { entry: pool[i], poolSize: pool.length };
      }
      return { entry: pool[pool.length - 1], poolSize: pool.length };   // rng()===1 的数值边界
    }

    // ---------- pick：台词选择器 ----------
    // query = { category, subtype?, persona, lang("zh"|"en"), topic?, scene?, excludeRecent:[ids] }
    // opts  = { rng, recentMax(默认 20), relax(缺省 true：允许通用池扩大与放宽历史) }
    // 返回 { entry, poolSize }（poolSize=实际抽样的候选池大小）或 null（无合适语料宁可不说）。
    // scene 为自由备注字段，不参与过滤（场景由 category/subtype 承载）；本函数无副作用。
    function pick(entries, query, opts) {
      var o = opts || {};
      var rng = o.rng;
      if (!isArray(entries) || !isObj(query) || typeof rng !== "function") return null;
      var lang = query.lang === "en" ? "en" : (query.lang === "zh" ? "zh" : "");
      var category = typeof query.category === "string" ? query.category : "";
      var persona = typeof query.persona === "string" ? query.persona : "";
      if (!lang || !category || !persona) return null;   // 场景 / 语言 / 人格是硬条件，缺省不说
      var subtype = typeof query.subtype === "string" && query.subtype ? query.subtype : "";
      var topic = typeof query.topic === "string" && query.topic ? query.topic : "";
      var recentMax = typeof o.recentMax === "number" && isFinite(o.recentMax) && o.recentMax >= 0
        ? Math.floor(o.recentMax) : RECENT_MAX_DEFAULT;
      var relax = o.relax !== false;

      // 只看最近 recentMax 个展示 ID（调用方按「实际 ack 才记历史」维护 excludeRecent）
      var exclude = null;
      if (isArray(query.excludeRecent) && query.excludeRecent.length) {
        exclude = {};
        var list = query.excludeRecent;
        var start = list.length > recentMax ? list.length - recentMax : 0;
        for (var r = start; r < list.length; r++) {
          var rid = list[r];
          if (typeof rid === "string" && rid) exclude[rid] = 1;
        }
      }

      function usable(e) {
        return isObj(e) && typeof e.id === "string" && !!e.id &&
          e.category === category &&
          typeof e[lang] === "string" && e[lang].length > 0 &&
          isArray(e.personas) && e.personas.indexOf(persona) >= 0;
      }
      function hasTopic(e, t) { return isArray(e.topics) && e.topics.indexOf(t) >= 0; }
      function topicStrict(e) { return !topic || hasTopic(e, topic); }
      // 兼容通用池：同 category 且 topics 含 "general" 或同 topic（语言 / 人格仍硬过滤）
      /* S3：宽池极性护栏——error 场景放宽后不得抽到 success 台词（反之亦然），防「失败庆祝」。 */
      function polarityClash(e) {
        if (subtype !== "error" && subtype !== "success") return false;
        return typeof e.subtype === "string" && e.subtype !== subtype && (e.subtype === "error" || e.subtype === "success");
      }
      function topicWide(e) { return !topic || hasTopic(e, topic) || hasTopic(e, "general"); }
      function wideOk(e) { return topicWide(e) && !polarityClash(e); }

      var strict = [], wide = [];
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (!usable(e)) continue;
        if (topicStrict(e) && (!subtype || e.subtype === subtype)) strict.push(e);
        if (wideOk(e)) wide.push(e);
      }

      function minusRecent(pool) {
        if (!exclude) return pool;
        var out = [];
        for (var m = 0; m < pool.length; m++) {
          if (!exclude[pool[m].id]) out.push(pool[m]);
        }
        return out;
      }

      if (relax) {
        var p = minusRecent(strict);
        if (p.length) return weightedPick(p, rng);
        p = minusRecent(wide);                       // 小类别不足 → category 内兼容通用池
        if (p.length) return weightedPick(p, rng);
        if (strict.length) return weightedPick(strict, rng);   // 放宽历史（不破坏场景过滤）
        if (wide.length) return weightedPick(wide, rng);
        return null;                                 // 全空：宁可不说
      }
      var q = minusRecent(strict);
      if (q.length) return weightedPick(q, rng);
      return null;                                   // relax=false：只用严格池，空即不说
    }

    // ---------- 计数核（validateCorpus 与 corpusQuotaReport 共用） ----------
    // 只统计对象条目；category 非法的不进 byCategory/matrix（质量门另行报错）。
    function countEntries(data) {
      var out = { total: 0, byCategory: {}, matrix: {} };
      var entries = data && isArray(data.entries) ? data.entries : null;
      if (!entries) return out;
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (!isObj(e)) continue;
        out.total++;
        var cat = e.category;
        if (typeof cat !== "string" || CATEGORIES.indexOf(cat) < 0) continue;
        out.byCategory[cat] = (out.byCategory[cat] || 0) + 1;
        var sub = typeof e.subtype === "string" && e.subtype ? e.subtype : "";
        if (!sub) continue;
        if (!out.matrix[cat]) out.matrix[cat] = {};
        out.matrix[cat][sub] = (out.matrix[cat][sub] || 0) + 1;
      }
      return out;
    }

    // zh 3-gram / en 词 4-gram 集合（近重复检测；返回 null 表示不足长、跳过该语言）。
    // en 的 4-gram 按词计算：保留空格的轻折叠（NFKC+lowercase+去标点）后切词，与精确重复键分开。
    function gramSet(tokens, n) {
      var out = {};
      for (var i = 0; i + n <= tokens.length; i++) {
        var key = tokens.slice(i, i + n).join(" ");
        out[key] = 1;
      }
      return out;
    }
    function zhGramSet(foldedKey) {
      return foldedKey.length >= 3 ? gramSet(foldedKey.split(""), 3) : null;
    }
    function enWords(s) {
      var t = String(s == null ? "" : s);
      if (typeof t.normalize === "function") t = t.normalize("NFKC");
      t = t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").replace(/^ | $/g, "");
      return t ? t.split(" ") : [];
    }
    function enGramSet(rawEn) {
      var words = enWords(rawEn);
      if (words.length < 4) return null;
      return gramSet(words, 4);
    }
    function jaccard(a, b) {
      var small = a, big = b, inter = 0;
      if (Object.keys(b).length < Object.keys(a).length) { small = b; big = a; }
      for (var k in small) {
        if (Object.prototype.hasOwnProperty.call(small, k) && Object.prototype.hasOwnProperty.call(big, k)) inter++;
      }
      var ua = 0, ub = 0;
      for (var ka in a) { if (Object.prototype.hasOwnProperty.call(a, ka)) ua++; }
      for (var kb in b) { if (Object.prototype.hasOwnProperty.call(b, kb)) ub++; }
      return (ua + ub - inter) > 0 ? inter / (ua + ub - inter) : 0;
    }

    // ---------- validateCorpus：语料质量门 ----------
    // data = { entries:[...] }（字段与 dialogue.seed.json 同形）。返回
    // { ok, errors[], warnings[], counts{ total, byCategory, matrix, nearDupPairs } }。
    // 硬错误：id 重复 / 字段缺失非法 / 长度红线 / 精确重复 / 主类与子类配额不足；
    // 警告（不算失败）：zh 3-gram 或 en 词 4-gram Jaccard > 0.6 的近重复对（人工复核线索）。
    function validateCorpus(data) {
      var errors = [], warnings = [];
      var counts = countEntries(data);
      counts.nearDupPairs = 0;
      var entries = data && isArray(data.entries) ? data.entries : null;
      if (!entries) {
        errors.push("entries: not an array");
        return { ok: false, errors: errors, warnings: warnings, counts: counts };
      }
      var seenId = {}, seenZh = {}, seenEn = {};
      var zhKeys = [], enKeys = [], zhGrams = [], enGrams = [], ids = [];
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var at = "entries[" + i + "]";
        if (!isObj(e)) {
          errors.push(at + ": entry is not an object");
          ids.push(""); zhKeys.push(""); enKeys.push(""); zhGrams.push(null); enGrams.push(null);
          continue;
        }
        // id 全局唯一
        var id = typeof e.id === "string" ? e.id : "";
        ids.push(id);
        if (!id) errors.push(at + ": id missing or not a string");
        else if (seenId[id]) errors.push(at + ": duplicate id " + id);
        else seenId[id] = 1;
        // category / subtype
        var cat = e.category;
        if (typeof cat !== "string" || CATEGORIES.indexOf(cat) < 0) {
          errors.push(at + ": unknown category " + JSON.stringify(cat));
        }
        var fixed = cat && Object.prototype.hasOwnProperty.call(SUBTYPE_MINIMA, cat) ? SUBTYPE_MINIMA[cat] : null;
        var sub = typeof e.subtype === "string" ? e.subtype : "";
        if (!sub) errors.push(at + ": subtype missing or not a string");
        else if (fixed && !fixed[sub]) errors.push(at + ": unknown subtype " + JSON.stringify(sub) + " for " + cat);
        // zh / en 与长度红线
        var zh = typeof e.zh === "string" ? e.zh : "";
        var en = typeof e.en === "string" ? e.en : "";
        if (!zh) errors.push(at + ": zh missing or not a string");
        else if (zh.length > ZH_MAX) errors.push(at + ": zh too long (" + zh.length + " > " + ZH_MAX + ")");
        if (!en) errors.push(at + ": en missing or not a string");
        else if (en.length > EN_MAX) errors.push(at + ": en too long (" + en.length + " > " + EN_MAX + ")");
        // topics（12 主题 id，含 general）/ personas（6 人格）
        if (!isArray(e.topics) || !e.topics.length) {
          errors.push(at + ": topics missing or empty");
        } else {
          for (var t = 0; t < e.topics.length; t++) {
            if (TOPIC_IDS.indexOf(e.topics[t]) < 0) errors.push(at + ": unknown topic " + JSON.stringify(e.topics[t]));
          }
        }
        if (!isArray(e.personas) || !e.personas.length) {
          errors.push(at + ": personas missing or empty");
        } else {
          for (var p = 0; p < e.personas.length; p++) {
            if (PERSONAS.indexOf(e.personas[p]) < 0) errors.push(at + ": unknown persona " + JSON.stringify(e.personas[p]));
          }
        }
        // tone / weight
        if (typeof e.tone !== "string" || !e.tone) errors.push(at + ": tone missing or not a string");
        var w = e.weight;
        if (typeof w !== "number" || !isFinite(w) || Math.floor(w) !== w || w < 1 || w > 5) {
          errors.push(at + ": weight must be an integer 1..5");
        }
        // 精确重复键（zh / en 各自全库无重复）
        var zk = zh ? dedupFold(zh) : "";
        var ek = en ? dedupFold(en) : "";
        zhKeys.push(zk); enKeys.push(ek);
        if (zk && seenZh[zk]) errors.push(at + ": duplicate zh text (same as " + seenZh[zk] + ")");
        else if (zk) seenZh[zk] = id || at;
        if (ek && seenEn[ek]) errors.push(at + ": duplicate en text (same as " + seenEn[ek] + ")");
        else if (ek) seenEn[ek] = id || at;
        zhGrams.push(zk ? zhGramSet(zk) : null);
        enGrams.push(ek ? enGramSet(en) : null);
      }
      // 近重复（warning，不算失败；精确同键的对已作为 duplicate 报错，跳过）
      var n = entries.length;
      for (var a = 0; a < n; a++) {
        for (var b = a + 1; b < n; b++) {
          if (zhGrams[a] && zhGrams[b] && zhKeys[a] !== zhKeys[b]) {
            var jz = jaccard(zhGrams[a], zhGrams[b]);
            if (jz > 0.6) {
              counts.nearDupPairs++;
              if (warnings.length < WARN_MAX) {
                warnings.push("near-dup zh: " + (ids[a] || a) + " ~ " + (ids[b] || b) + " (jaccard=" + jz.toFixed(2) + ")");
              }
            }
          }
          if (enGrams[a] && enGrams[b] && enKeys[a] !== enKeys[b]) {
            var je = jaccard(enGrams[a], enGrams[b]);
            if (je > 0.6) {
              counts.nearDupPairs++;
              if (warnings.length < WARN_MAX) {
                warnings.push("near-dup en: " + (ids[a] || a) + " ~ " + (ids[b] || b) + " (jaccard=" + je.toFixed(2) + ")");
              }
            }
          }
        }
      }
      // 主类配额
      for (var c = 0; c < CATEGORIES.length; c++) {
        var name = CATEGORIES[c];
        var have = counts.byCategory[name] || 0;
        if (have < CATEGORY_MINIMA[name]) {
          errors.push("quota category " + name + ": " + have + " < " + CATEGORY_MINIMA[name]);
        }
      }
      // 子类配额（work/topic/meme/care/weather 固定词表）
      for (var catName in SUBTYPE_MINIMA) {
        if (!Object.prototype.hasOwnProperty.call(SUBTYPE_MINIMA, catName)) continue;
        var minima = SUBTYPE_MINIMA[catName];
        for (var subName in minima) {
          if (!Object.prototype.hasOwnProperty.call(minima, subName)) continue;
          var got = (counts.matrix[catName] && counts.matrix[catName][subName]) || 0;
          if (got < minima[subName]) {
            errors.push("quota " + catName + "." + subName + ": " + got + " < " + minima[subName]);
          }
        }
      }
      return { ok: errors.length === 0, errors: errors, warnings: warnings, counts: counts };
    }

    // ---------- corpusQuotaReport：配额明细报表（category × subtype 矩阵） ----------
    // 宽容计数：非数组 entries / 非对象条目直接跳过，不报错。返回 { total, byCategory, matrix }。
    // total 只计对象条目（含非法 category 的对象；垃圾槽位不入总数）。
    function corpusQuotaReport(data) {
      var counts = countEntries(data);
      return { total: counts.total, byCategory: counts.byCategory, matrix: counts.matrix };
    }

    return {
      pick: pick,
      validateCorpus: validateCorpus,
      corpusQuotaReport: corpusQuotaReport
    };
  })();
