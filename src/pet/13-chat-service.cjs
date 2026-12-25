/* ---------------------------------------------------------------------------
 * PC4 Beta · 聊天服务（03-dialogue-topic-meme（PC4 Beta 工作包文档，未入库） §5，CONTRACT_LOCK §5，X01/X07 重写）
 *
 * 只有显式用户发送才进本服务；任何自动行为（行为核心 / 梦话 / 碎碎念）都没有 chatComplete
 * 可达路径——V1 的 reserveAuto() 与 whisper.autoAI 配置读取已整体删除，本文件不再提供任何
 * 自动预留口。两条路径：
 *   本地聊天（mode==="local" 或 model.providerId==="local" 哨兵）：零模型调用、零预算、
 *     零写盘——从唯一语料 PC4_CORPUS_DATA（16-corpus-data.cjs 生成，禁止第二份词库）取
 *     category==="chat" 条目，按意图子型（轻量关键词表 → greeting/question/cheer/night，
 *     由 subtype 承载）+ req.lang + persona 过滤、避开本轮已展示（内存环，池尽重开）、
 *     固定种子加权抽 1 条；回复 {ok, kind:"local", line:{id,text,lang,subtype}}。
 *   AI 聊天：仅 req 显式 mode!=="local" 且 providerId/modelId 过白名单
 *     （deps.puller.chatModelCandidates，即 chatModelCandidates 名单）才发起；先解析模型
 *     （失败不烧预算），再原子预留每日预算（0–500，默认 20；发起请求即计一次，取消/失败
 *     不退回，记账如实返回 {budget:{used,limit}}），再经 deps.puller.chatComplete 发请求；
 *     输出限长 req.outputLimit（64–1024）；回复净化为纯文本（硬危险形态 unsafe_reply 拒绝）；
 *     模型不可用显示真实原因（model_unavailable / unavailable），绝不隐式换模型或隐式
 *     fallback 到本地——用户可手动切本地。
 * 历史：按 petKey 隔离、只存 {role,text}（无时间/来源/usage 元数据）、内存上限 20 轮、
 *   显式 delete。用户文本只在本服务内存中存在，不落日志、不进诊断、不写盘；V1 历史文件
 *   （<root>/chat/<safePetKey>.json）若已有，只读播种一次、保持既有 0600 与路径、绝不扩大，
 *   显式 delete 时按同一路径移除。预算文件（chat-budget.json）不含用户文本，原子预留复用
 *   05-config 的 petCfgAcquireLock/petCfgReplaceFile（同一拼接作用域）。
 * 取消/迟到回包：AbortController + 代际（sends 表移除即失效）；chat-cancel / cancelByWc /
 *   sync / dispose 一律移除在途任务并 abort，迟到的 chatComplete 回包只按 cancelled 结束，
 *   不落历史、不改预算。零定时器（超时由 puller chatComplete 的逐腿超时兜底）；顶层只声明，
 *   零副作用；加载期零 I/O。
 * 接口：pc4CreateChatService(deps) 工厂，deps 注入 {now, log, puller, root, fs, corpus}；
 *   实例 pc4ChatService.handle(action, req, wc) → Promise<result>，action ∈
 *   "chat-history"|"chat-send"|"chat-cancel"|"chat-delete"|"chat-models"（不带 pc4- 前缀，
 *   10-companion-coordinator 以 typeof 探测本分片后委托）。测试可经 deps.corpus 注入语料桩，
 *   缺省回共享作用域 PC4_CORPUS_DATA。
 * ------------------------------------------------------------------------- */

const petChatFs = require("fs");
const petChatPath = require("path");

const PC4_CHAT_PROTOCOL = 2;
const PC4_CHAT_TEXT_MAX = 4000;
const PC4_CHAT_PERSONA_MAX = 2000;
const PC4_CHAT_CONTEXT_MAX_CHARS = 24000;
const PC4_CHAT_ROUNDS_STORE_MAX = 20;      // 内存历史上限（轮）；historyRounds 设置同为 0–20
const PC4_CHAT_ROUNDS_DEFAULT = 6;
const PC4_CHAT_OUTPUT_MIN = 64;
const PC4_CHAT_OUTPUT_MAX = 1024;
const PC4_CHAT_OUTPUT_DEFAULT = 512;
const PC4_CHAT_DAILY_MAX = 500;
const PC4_CHAT_DAILY_DEFAULT = 20;
const PC4_CHAT_LEGACY_FILE_MAX_BYTES = 2 * 1024 * 1024;   // V1 历史文件只读播种的尺寸上限
const PC4_CHAT_TASKS_MAX = 2;              // 全局在途 ≤2；每 pet/窗 ≤1

const PC4_CHAT_ACTIONS = ["chat-history", "chat-send", "chat-cancel", "chat-delete", "chat-models"];

/* V2 冻结宠物身份键（08-companion-config 的 pc4PetKeyValid 同款；拼接缺 08 分片时用本地同款正则） */
const PC4_CHAT_KEY_RE = /^(native:(g|c|k|d|w|m[012]?)|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;

function pc4ChatKeyValid(s) {
  if (typeof s !== "string") return false;
  if (typeof pc4PetKeyValid === "function") { try { return pc4PetKeyValid(s) === true; } catch (e) { } }
  return PC4_CHAT_KEY_RE.test(s);
}

function pc4ChatSafeKey(petKey) {
  const safe = String(petKey).replace(/[^a-z0-9._-]/g, "_");
  if (!/^[a-z0-9._][a-z0-9._-]{0,119}$/.test(safe)) throw pc4ChatFail("invalid", "petKey");
  return safe;
}

function pc4ChatCodePoints(s) { return Array.from(s).length; }

const PC4_CHAT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function pc4ChatFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

function pc4ChatClampInt(v, lo, hi, dflt) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.floor(v) !== v) return dflt;
  return v < lo ? lo : v > hi ? hi : v;
}

function pc4ChatLocalDate(ms) {
  const d = new Date(ms);
  const p = function (n) { return n < 10 ? "0" + n : String(n); };
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/* ---------- 回复净化（渲染端 05-pet-chat-core.js 的 zuPetChatSanitizeReply 同规则：
 * 文档为单一规则源，两侧各自实现并各自测试输出一致）---------- */

function pc4ChatSanitizeReply(text) {
  let t = String(text || "");
  t = t.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  t = t.replace(/```[^\n]*\n?/g, "");
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[(?:动作|图|action|image)[:：][^\]]*\]/gi, "");
  t = t.replace(/<[^>\n]{1,200}>/g, "");
  t = t.replace(/https?:\/\/\S+/g, "");
  t = t.replace(/^#{1,6}\s+/gm, "");
  t = t.replace(/^[\t ]*[-*•]\s+/gm, "");
  t = t.replace(/\*\*([^*\n]+)\*\*/g, "$1");
  t = t.replace(/`([^`\n]+)`/g, "$1");
  return t;
}

function pc4ChatReplyDanger(text) {
  const t = String(text || "");
  if (/<script/i.test(t) || /javascript:/i.test(t)) return true;
  if (PC4_CHAT_CONTROL_RE.test(t)) return true;
  return false;
}

/* ---------- 本地选句（唯一语料 PC4_CORPUS_DATA；选择逻辑为轻量自实现——渲染端
 * 05-pet-chat-core.js 对 ZU_PC4_CORPUS 另有同源轻实现，两端数据同源）---------- */

/* 意图关键词表（轻量启发，顺序即优先级）：night / greeting / cheer 命中显式意图词，
 * question 兜底问句形态，都未命中回 ""（不过滤子型，全 chat 池选）。 */
const PC4_CHAT_INTENT_RE = [
  ["night", /晚安|该睡了|去睡了|睡觉了|困了|好困|打瞌睡|夜深了|深夜|good ?night|bedtime|go to bed|sleepy/i],
  ["greeting", /你好|您好|哈喽|哈罗|嗨[呀啊，,。！!]|在吗|在么|早上好|中午好|下午好|晚上好|(^|[^\w])(hi|hello|hey|yo|good ?(morning|afternoon|evening))([^\w]|$)/i],
  ["cheer", /加油|辛苦了|干得好|做得好|真棒|好厉害|坚持住|别灰心|好样的|你可以的|重新来过|good ?job|well done|keep going|hang in there|you got this|cheer up/i],
  ["question", /[?？]|是什么|为什么|怎么办|怎么样|怎么看|怎么办呀|能不能|会不会|是不是|^(what|how|why|when|where|who|which|can|could|do|does|did|is|are|should)\b/i],
];

function pc4ChatIntentOf(text) {
  const s = String(text || "");
  for (let i = 0; i < PC4_CHAT_INTENT_RE.length; i++) {
    if (PC4_CHAT_INTENT_RE[i][1].test(s)) return PC4_CHAT_INTENT_RE[i][0];
  }
  return "";
}

/* FNV-1a 32 位字符串种子 + mulberry32（与渲染端 ZU_PC4_CORE 的 hashSeed/mulberry32 同款算法，
 * 本地轻实现以避免对后置分片的加载期依赖；只用于固定种子抽样，无 Math.random）。 */
function pc4ChatHash32(str) {
  let h = 0x811c9dc5;
  const s = String(str == null ? "" : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pc4ChatMulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pc4ChatClampWeight(w) {
  if (typeof w === "number" && Number.isFinite(w)) {
    w = Math.floor(w);
    if (w >= 1 && w <= 5) return w;
  }
  return 1;
}

function pc4ChatWeightedPick(pool, rng) {
  const ws = [];
  let total = 0;
  for (let i = 0; i < pool.length; i++) { ws.push(pc4ChatClampWeight(pool[i].weight)); total += ws[i]; }
  let r = rng();
  if (typeof r !== "number" || !Number.isFinite(r) || r < 0) r = 0;
  if (r > 1) r = 1;
  let acc = 0;
  for (let i = 0; i < pool.length; i++) {
    acc += ws[i];
    if (r * total < acc) return pool[i];
  }
  return pool[pool.length - 1];
}

/* 从 chat 条目池选 1 条（q = {lang, persona, subtype, excludeIds}）。放宽链（场景不放，逐级放宽
 * 人格 / 子型）：subtype+persona → 仅 subtype → 仅 persona → 仅语言；每级先避开 excludeIds，
 * 全部为空回 null（调用方决定是否重开展示环）。纯函数，无副作用。 */
function pc4ChatPickFrom(entries, q) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const lang = q.lang === "en" ? "en" : "zh";
  const subtype = typeof q.subtype === "string" && q.subtype ? q.subtype : "";
  const persona = typeof q.persona === "string" && q.persona ? q.persona : "";
  const exclude = {};
  if (q.excludeIds) {
    const list = q.excludeIds;
    for (let i = 0; i < list.length; i++) if (typeof list[i] === "string" && list[i]) exclude[list[i]] = 1;
  }
  const tiers = [
    function (e) { return (!subtype || e.subtype === subtype) && (!persona || e.personas.indexOf(persona) >= 0); },
    function (e) { return !subtype || e.subtype === subtype; },
    function (e) { return !persona || e.personas.indexOf(persona) >= 0; },
    function () { return true; },
  ];
  for (let t = 0; t < tiers.length; t++) {
    const fresh = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || e.category !== "chat" || typeof e[lang] !== "string" || !e[lang] || !Array.isArray(e.personas)) continue;
      if (!tiers[t](e) || exclude[e.id]) continue;
      fresh.push(e);
    }
    if (fresh.length) {
      const rng = pc4ChatMulberry32(pc4ChatHash32("pc4-chat-local\u241f" + (q.seedText || "") + "\u241f" + t));
      return pc4ChatWeightedPick(fresh, rng);
    }
  }
  return null;
}

/* ---------- chatComplete 结果 kind → 协议 error 枚举 ---------- */

function pc4ChatErrorFromKind(kind) {
  if (kind === "timeout") return "timeout";
  if (kind === "cancelled") return "cancelled";
  if (kind === "network") return "network";
  if (kind === "auth" || kind === "plan_auth" || kind === "team_auth") return "unauthorized";
  return "unavailable";
}

/* ---------- 服务实例 ---------- */

function pc4CreateChatService(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const now = typeof d.now === "function" ? d.now : Date.now;
  const log = typeof d.log === "function" ? d.log : function () { };
  const fsMod = typeof d.fs === "object" && d.fs !== null ? d.fs : petChatFs;
  const root = d.root ? petChatPath.resolve(d.root) : null;
  const puller = d.puller && typeof d.puller === "object" ? d.puller : null;
  /* puller 通道按调用期解析（model-puller 热换 / 测试替换 puller 对象成员后立即生效）。 */
  function chatCompleteFn() {
    return puller && typeof puller.chatComplete === "function" ? puller.chatComplete : null;
  }
  function chatModelsList() {
    if (!puller) return undefined;
    /* 白名单函数名：model-puller 模块导出为 chatModelCandidates（V1 ctx 适配器名 chatModels 兼容）。 */
    const fn = typeof puller.chatModelCandidates === "function" ? puller.chatModelCandidates
      : typeof puller.chatModels === "function" ? puller.chatModels : null;
    if (!fn) return undefined;
    try { const list = fn(); return Array.isArray(list) ? list : []; } catch (e) { return []; }
  }
  /* 唯一语料：deps.corpus 桩优先（测试），缺省用共享作用域 PC4_CORPUS_DATA（16 分片，加载在后，
   * 调用时已就绪）；两者都缺席 → 空池（本地路径 fail-closed 报 unavailable，宁可不说）。 */
  const corpusData = d.corpus && Array.isArray(d.corpus.entries) ? d.corpus
    : (typeof PC4_CORPUS_DATA !== "undefined" && PC4_CORPUS_DATA && Array.isArray(PC4_CORPUS_DATA.entries) ? PC4_CORPUS_DATA : { entries: [] });

  let seq = 0;
  const sends = new Map();        // id → { wcId, petKey, controller }
  const hists = new Map();        // petKey → [{role,text}]（内存历史，只存 role/text，≤20 轮）
  const histSeeded = new Set();   // 已做过 V1 历史文件只读播种的 petKey
  const shownLocal = new Map();   // petKey → Set(已展示本地台词 id，本轮去重；池尽重开)

  function chatDir() {
    const r = root || petCfgDefaultRoot(process.env);
    return petChatPath.join(r, "chat");
  }

  /* ---------- 内存历史（V1 文件只读播种；此后绝不写盘） ---------- */

  function legacyHistFile(petKey) {
    return petChatPath.join(chatDir(), pc4ChatSafeKey(petKey) + ".json");
  }

  /* V1 历史文件只读播种：同路径、不改字节、不建目录；损坏 / 超限 / 非法形状一律按空处理。 */
  function seedFromLegacy(petKey) {
    histSeeded.add(petKey);
    const file = legacyHistFile(petKey);
    let st = null;
    try { st = fsMod.statSync(file); } catch (e) { return; }
    if (!st || !st.isFile() || st.size > PC4_CHAT_LEGACY_FILE_MAX_BYTES) return;
    let text = "";
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) { return; }
    let doc = null;
    try { doc = JSON.parse(text); } catch (e2) { return; }
    if (!doc || typeof doc !== "object" || Array.isArray(doc) || !Array.isArray(doc.messages)) return;
    const msgs = [];
    for (let i = 0; i < doc.messages.length; i++) {
      const m = doc.messages[i];
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      if ((m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string" || !m.text) continue;
      msgs.push({ role: m.role, text: m.text });
    }
    /* 只取最近 20 轮（40 条），从最旧整轮丢弃。 */
    while (msgs.length > PC4_CHAT_ROUNDS_STORE_MAX * 2) msgs.shift();
    if (msgs.length) hists.set(petKey, msgs);
  }

  function histOf(petKey) {
    if (!histSeeded.has(petKey)) seedFromLegacy(petKey);
    let msgs = hists.get(petKey);
    if (!msgs) { msgs = []; hists.set(petKey, msgs); }
    return msgs;
  }

  function appendPair(petKey, userText, assistantText) {
    const msgs = histOf(petKey);
    msgs.push({ role: "user", text: userText });
    msgs.push({ role: "assistant", text: assistantText });
    while (msgs.length > PC4_CHAT_ROUNDS_STORE_MAX * 2) msgs.splice(0, 2);
  }

  /* ---------- 预算（chat-budget.json，当地日期，原子预留；文件不含用户文本） ---------- */

  function budgetFile() { return petChatPath.join(chatDir(), "chat-budget.json"); }

  function budgetReserve(dailyLimit) {
    const file = budgetFile();
    const dir = petChatPath.dirname(file);
    fsMod.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: "pc4-chat-budget" });
    const lockPath = petCfgAcquireLock(fsMod, file + ".lock", marker);
    try {
      const today = pc4ChatLocalDate(now());
      let doc = null;
      try {
        const j = JSON.parse(fsMod.readFileSync(file, "utf8"));
        if (j && typeof j === "object" && !Array.isArray(j) && j.schemaVersion === 1 && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) doc = j;
      } catch (e) { doc = null; }
      if (!doc) doc = { schemaVersion: 1, date: today, used: 0 };
      if (doc.date !== today) { doc.date = today; doc.used = 0; }
      doc.max = dailyLimit;
      if (doc.used >= dailyLimit) {
        const e = pc4ChatFail("budget_exhausted", { budget: { used: doc.used, limit: dailyLimit } });
        throw e;
      }
      doc.used++;
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(doc), { encoding: "utf8", mode: 0o600 });
      petCfgReplaceFile(fsMod, tmp, file);
      return { used: doc.used, limit: dailyLimit };
    } finally {
      petCfgReleaseLock(fsMod, lockPath, marker);
    }
  }

  function budgetPeek(dailyLimit) {
    const today = pc4ChatLocalDate(now());
    let used = 0;
    try {
      const j = JSON.parse(fsMod.readFileSync(budgetFile(), "utf8"));
      if (j && typeof j === "object" && !Array.isArray(j) && j.date === today && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) used = j.used;
    } catch (e) { used = 0; }
    return { used: used, limit: dailyLimit };
  }

  /* ---------- 模型白名单（chatModelCandidates 即白名单；不隐式换模型） ---------- */

  function modelListed(providerId, modelId) {
    const list = chatModelsList();
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m && m.providerId === providerId && m.modelId === modelId) return true;
    }
    return false;
  }

  const PC4_CHAT_SYS_BOUNDARY = "你是用户的桌面宠物伙伴，只能进行文字聊天；你没有工具，不能执行操作，不能读取主会话、文件或网络内容，不知道的事实就说不知道。" +
    "You are the user's desktop pet companion: text chat only, no tools, no access to the main session, files, or network; say you don't know when you don't know a fact.";

  /* AI 请求装配：system（自由人设 + 边界声明）+ 最近 historyRounds 轮 {role,text} + 本次输入。
   * 总字符超限时从最旧整轮裁起；0 轮 = 不带历史。天气等环境上下文不在本链（需独立授权的
   * 新鲜城市级天气，见 specs §5；未接线前不传，宁缺勿滥）。 */
  function assembleMessages(persona, historyMsgs, rounds, userText) {
    const sysParts = [];
    if (persona) sysParts.push(persona);
    sysParts.push(PC4_CHAT_SYS_BOUNDARY);
    const systemText = sysParts.join("\n");
    const pairs = pc4ChatClampInt(rounds, 0, PC4_CHAT_ROUNDS_STORE_MAX, PC4_CHAT_ROUNDS_DEFAULT);
    const startIdx = Math.max(0, historyMsgs.length - pairs * 2);
    const tail = [];
    for (let i = startIdx; i < historyMsgs.length; i++) {
      const m = historyMsgs[i];
      if (m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string") tail.push({ role: m.role, content: m.text });
    }
    let total = systemText.length + userText.length;
    for (let i = 0; i < tail.length; i++) total += tail[i].content.length;
    while (total > PC4_CHAT_CONTEXT_MAX_CHARS && tail.length >= 2) {
      total -= tail[0].content.length + tail[1].content.length;
      tail.splice(0, 2);
    }
    const messages = [{ role: "system", content: systemText }];
    for (let i = 0; i < tail.length; i++) messages.push(tail[i]);
    messages.push({ role: "user", content: userText });
    return messages;
  }

  /* ---------- 在途管理（AbortController + 代际；移除即失效 → 迟到回包丢弃） ---------- */

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function dropTask(id) {
    const t = sends.get(id);
    if (!t) return false;
    sends.delete(id);
    try { t.controller.abort(); } catch (e) { }
    return true;
  }

  function abortSends(filterWcId) {
    let n = 0;
    sends.forEach(function (t, id) {
      if (filterWcId === undefined || filterWcId === null || t.wcId === filterWcId) {
        if (dropTask(id)) n++;
      }
    });
    return n;
  }

  /* ---------- 动作 ---------- */

  function okResult(extra) {
    return Object.assign({ ok: true, protocol: PC4_CHAT_PROTOCOL }, extra || {});
  }

  function errResult(error, extra) {
    return Object.assign({ ok: false, error: error }, extra || {});
  }

  function handleChatHistory(req) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    const msgs = histOf(req.petKey);
    let rounds = 0;
    for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "user") rounds++;
    return Promise.resolve(okResult({ petKey: req.petKey, messages: msgs.slice(), rounds: rounds }));
  }

  /* 本地聊天：零模型、零预算、零写盘。语料池尽（整轮都展示过）先重开展示环再选。
   * persona 过滤用人格预设 id（req.personaPreset，对应语料 personas 数组）；自由人设
   * （personaText）只进 AI 请求的 system，与本路径无关。 */
  function sendLocal(req) {
    const entries = Array.isArray(corpusData.entries) ? corpusData.entries : [];
    const text = typeof req.text === "string" ? req.text : "";
    const lang = req.lang === "en" ? "en" : req.lang === "zh" ? "zh" : (/[\u4e00-\u9fff]/.test(text) ? "zh" : "en");
    const persona = typeof req.personaPreset === "string" ? req.personaPreset : "";
    let shown = shownLocal.get(req.petKey);
    if (!shown) { shown = new Set(); shownLocal.set(req.petKey, shown); }
    const q = { lang: lang, persona: persona, subtype: pc4ChatIntentOf(text), excludeIds: Array.from(shown), seedText: req.petKey + "\u241f" + text };
    let hit = pc4ChatPickFrom(entries, q);
    if (!hit && shown.size) {
      /* 展示环已覆盖本轮池：重开一轮（「避开最近 5 条已展示」由新环的空集起点自然满足）。 */
      shown.clear();
      hit = pc4ChatPickFrom(entries, Object.assign({}, q, { excludeIds: [] }));
    }
    if (!hit) return Promise.resolve(errResult("unavailable", { detail: "no local line" }));
    shown.add(hit.id);
    /* 展示环以整轮去重实现：环大小自然 ≤ chat 池大小，「避开最近 5 条已展示」是其真子集，
     * 且同轮内选句不重复直到池尽（池尽重开）。 */
    const line = { id: hit.id, text: lang === "en" ? hit.en : hit.zh, lang: lang, subtype: typeof hit.subtype === "string" ? hit.subtype : "" };
    return Promise.resolve(okResult({ kind: "local", line: line }));
  }

  function handleChatSend(req, wc) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    const text = typeof req.text === "string" ? req.text : "";
    const cps = pc4ChatCodePoints(text);
    if (cps < 1 || cps > PC4_CHAT_TEXT_MAX) return Promise.resolve(errResult("invalid"));
    if (PC4_CHAT_CONTROL_RE.test(text)) return Promise.resolve(errResult("invalid"));

    const wantsLocal = req.mode === "local" || (!!req.model && typeof req.model === "object" && !Array.isArray(req.model) && req.model.providerId === "local");
    if (wantsLocal) return sendLocal(req);

    /* AI 路径：无 chatComplete（缺 model-puller）→ 明确不可用（本地不受影响，见上方早退）。 */
    if (!chatCompleteFn()) return Promise.resolve(errResult("unavailable", { reason: "restart-required" }));

    const wcId = wcIdOf(wc);
    let perPair = 0;
    sends.forEach(function (t) { if (t.petKey === req.petKey && t.wcId === wcId) perPair++; });
    if (perPair >= 1) return Promise.resolve(errResult("busy", { detail: "sender" }));
    if (sends.size >= PC4_CHAT_TASKS_MAX) return Promise.resolve(errResult("busy", { detail: "global" }));

    /* 无隐式 fallback：模型先解析（失败不烧预算），再原子预留预算，再发起请求。 */
    const m = req.model;
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.providerId !== "string" || !m.providerId || m.providerId.length > 120 || typeof m.modelId !== "string" || !m.modelId || m.modelId.length > 200) {
      return Promise.resolve(errResult("invalid"));
    }
    if (!modelListed(m.providerId, m.modelId)) return Promise.resolve(errResult("model_unavailable"));

    const dailyLimit = pc4ChatClampInt(req.dailyLimit, 0, PC4_CHAT_DAILY_MAX, PC4_CHAT_DAILY_DEFAULT);
    let budget;
    try { budget = budgetReserve(dailyLimit); } catch (e) {
      const err = errResult(e && e.code === "budget_exhausted" ? "budget_exhausted" : "io_error");
      if (e && e.budget) err.budget = e.budget;
      return Promise.resolve(err);
    }

    /* 自由人设（personaText）：全局剥控制字符、钳 2000 码点，只进 AI system。 */
    const personaRaw = typeof req.persona === "string" ? req.persona.replace(new RegExp(PC4_CHAT_CONTROL_RE.source, "g"), "") : "";
    const persona = personaRaw ? (pc4ChatCodePoints(personaRaw) > PC4_CHAT_PERSONA_MAX ? Array.from(personaRaw).slice(0, PC4_CHAT_PERSONA_MAX).join("") : personaRaw) : "";
    const rounds = pc4ChatClampInt(req.historyRounds, 0, PC4_CHAT_ROUNDS_STORE_MAX, PC4_CHAT_ROUNDS_DEFAULT);
    const outputLimit = pc4ChatClampInt(req.outputLimit, PC4_CHAT_OUTPUT_MIN, PC4_CHAT_OUTPUT_MAX, PC4_CHAT_OUTPUT_DEFAULT);
    const messages = assembleMessages(persona, histOf(req.petKey), rounds, text);

    const id = "s" + (++seq);
    const task = { wcId: wcId, petKey: req.petKey, controller: new AbortController() };
    sends.set(id, task);

    return Promise.resolve().then(function () {
      return chatCompleteFn()(m.providerId, m.modelId, messages, { maxTokens: outputLimit, signal: task.controller.signal });
    }).then(function (res) {
      /* 迟到回包丢弃：任务已被 cancel / cancelByWc / sync / dispose 移除（代际失效）→
        * 只按 cancelled 结束；不落历史、不写盘、预算不退（发起即计一次）。 */
      if (sends.get(id) !== task || task.controller.signal.aborted) {
        dropTask(id);
        return errResult("cancelled", { budget: budget });
      }
      sends.delete(id);
      if (!res || res.ok !== true) {
        const kind = res && typeof res.kind === "string" ? res.kind : "unavailable";
        return errResult(pc4ChatErrorFromKind(kind), { budget: budget });
      }
      const raw = typeof res.text === "string" ? res.text : "";
      if (pc4ChatReplyDanger(raw)) return errResult("unsafe_reply", { budget: budget });
      const clean = pc4ChatSanitizeReply(raw).trim();
      if (!clean) return errResult("unavailable", { detail: "empty reply", budget: budget });
      const usage = validUsageOf(res.usage);
      const model = typeof res.serverModel === "string" && res.serverModel ? res.serverModel : (typeof res.model === "string" ? res.model : null);
      appendPair(req.petKey, text, clean);
      const msgs = histOf(req.petKey);
      let rounds2 = 0;
      for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "user") rounds2++;
      return okResult({
        kind: "model",
        reply: { text: clean, source: "model", usage: usage, model: model },
        budget: budget,
        rounds: rounds2,
      });
    }, function (e) {
      const wasAborted = task.controller.signal.aborted;
      sends.delete(id);
      if (wasAborted) return errResult("cancelled", { budget: budget });
      const kind = e && typeof e.kind === "string" ? e.kind : "";
      log("pc4 chat complete failed:", kind || "unknown");   // 只记分类码：用户文本与上游响应体不进日志
      return errResult(kind ? pc4ChatErrorFromKind(kind) : "network", { budget: budget });
    });
  }

  function validUsageOf(u) {
    if (!u || typeof u !== "object" || Array.isArray(u)) return null;
    const ok = function (n) { return typeof n === "number" && Number.isFinite(n) && n >= 0; };
    if (!ok(u.inputTokens) && !ok(u.outputTokens) && !ok(u.totalTokens)) return null;
    return { inputTokens: ok(u.inputTokens) ? u.inputTokens : null, outputTokens: ok(u.outputTokens) ? u.outputTokens : null, totalTokens: ok(u.totalTokens) ? u.totalTokens : null };
  }

  function handleChatCancel(req, wc) {
    const wcId = wcIdOf(wc);
    /* 窗口身份缺席不退化成「取消全部窗口在途」：按非法请求拒绝（真实桥恒带 wc.id）。 */
    if (wcId === null || wcId === "") return Promise.resolve(errResult("invalid"));
    const n = abortSends(wcId);
    return Promise.resolve(okResult({ cancelled: n }));
  }

  function handleChatDelete(req) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    /* I-P2b：显式删除连带取消该宠全部在途 send（迟到回包按 cancelled 结束、不落历史）。 */
    sends.forEach(function (t, id) {
      if (t && t.petKey === req.petKey) dropTask(id);
    });
    hists.delete(req.petKey);
    histSeeded.delete(req.petKey);
    shownLocal.delete(req.petKey);
    /* 显式删除连带清掉 V1 遗留历史文件（同路径；ENOENT 视为已删）。绝不创建或改写其它文件。 */
    try { fsMod.unlinkSync(legacyHistFile(req.petKey)); } catch (e) {
      if (e && e.code !== "ENOENT") return Promise.resolve(errResult("io_error"));
    }
    return Promise.resolve(okResult({ petKey: req.petKey }));
  }

  function handleChatModels() {
    const list = chatModelsList();
    if (!Array.isArray(list)) return Promise.resolve(errResult("unavailable"));
    const models = [];
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || typeof m.providerId !== "string" || !m.providerId || typeof m.modelId !== "string" || !m.modelId) continue;
        models.push({ providerId: m.providerId, modelId: m.modelId, providerName: typeof m.providerName === "string" ? m.providerName : "" });
      }
    }
    return Promise.resolve(okResult({ models: models }));
  }

  /* I-P2a：每 action 键集白名单（fail-closed）。action/requestId/protocol 是传输键，生产链泵
   * 会烙进 req 整包转发（R7 probe7 实证），handle() 入口统一剥除（见下），键表只收载荷键，
   * 未知载荷键仍 invalid。 */
  const PC4_CHAT_REQ_KEYS = {
    "chat-history": ["petKey"],
    "chat-send": ["petKey", "text", "mode", "model", "outputLimit", "historyRounds", "dailyLimit", "persona", "personaPreset", "lang"],
    "chat-cancel": ["wcId"],
    "chat-delete": ["petKey"],
    "chat-models": [],
  };
  function handle(action, req, wc) {
    /* I-P2a：入口先浅拷贝剥传输键（action/requestId/protocol）再走键表——原 req 不动，
     * 回执路由归调用方闭包（协调器 delegateSvc 持原始 req，本服务从不回显 requestId）。 */
    const raw = req && typeof req === "object" && !Array.isArray(req) ? req : {};
    const r = Object.assign({}, raw);
    delete r.action;
    delete r.requestId;
    delete r.protocol;
    const allowed = Object.prototype.hasOwnProperty.call(PC4_CHAT_REQ_KEYS, action) ? PC4_CHAT_REQ_KEYS[action] : null;
    if (!allowed) return Promise.resolve({ ok: false, kind: "unsupported", error: "unsupported" });
    const keys = Object.keys(r);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return Promise.resolve(errResult("invalid"));
    }
    if (action === "chat-history") return handleChatHistory(r);
    if (action === "chat-send") return handleChatSend(r, wc);
    if (action === "chat-cancel") return handleChatCancel(r, wc);
    if (action === "chat-delete") return handleChatDelete(r);
    if (action === "chat-models") return handleChatModels(r);
    return Promise.resolve({ ok: false, kind: "unsupported", error: "unsupported" });
  }

  return {
    handle: handle,
    dispose: function () { abortSends(undefined); sends.clear(); },
    caps: function () {
      if (!chatCompleteFn()) return { supported: false, reason: "restart-required" };
      return { supported: true };
    },
    cancelByWc: function (wcId) { abortSends(wcId); },
    sync: function () { abortSends(undefined); },
  };
}
