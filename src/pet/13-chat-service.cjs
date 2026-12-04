/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 聊天服务（specs/smart-pet-env-chat.md §3，F）
 *
 * 主进程受限服务：独立历史（<root>/chat/<safePetKey>.json，原子写 0600，每宠 ≤200 轮/2MiB、
 * 全局 ≤20MiB）、每日 AI 预算（<root>/chat-budget.json，当地日期原子预留、发起即计入含
 * 超时/取消）、模型请求经 ctx.deps.chatComplete（src/puller/03 新增；缺 → caps
 * supported:false + reason:"restart-required"）、超时 60s、并发全局 ≤2、每 pet/窗 1、
 * 失败不自动重试、无隐式 fallback（模型不可用明确报 model_unavailable）、回复净化为纯文本
 * （硬危险形态 unsafe_reply 拒绝）、迟到回执不落历史不回执。本地台词为独立来源（原创
 * zh/en，source:"local"），只在用户显式选「本地」（哨兵 providerId:"local"）或 AI 不可用时
 * 使用。统计隔离：直连 HTTPS，不经宿主 agent，不写宿主库。锁/原子替换复用 05-config 的
 * petCfgAcquireLock/petCfgReplaceFile（同一拼接作用域）。顶层只声明，零副作用。
 * 参考移植：dsh-pet chat.ts 的历史打点/动作剥离思路（MIT, Copyright (c) 2026 PC2005-cloud,
 * pin bea9f734），实现为独立编写代码；其非原子写盘、无预算/并发上限/净化边界等未移植。
 * ------------------------------------------------------------------------- */

const petChatFs = require("fs");
const petChatPath = require("path");

const PET_CHAT_PROTOCOL = 1;
const PET_CHAT_TEXT_MAX = 4000;
const PET_CHAT_PERSONA_MAX = 2000;
const PET_CHAT_CONTEXT_MAX_CHARS = 24000;
const PET_CHAT_ROUNDS_STORE_MAX = 200;
const PET_CHAT_FILE_MAX_BYTES = 2 * 1024 * 1024;
const PET_CHAT_GLOBAL_MAX_BYTES = 20 * 1024 * 1024;
const PET_CHAT_ROUNDS_DEFAULT = 6;
const PET_CHAT_OUTPUT_MIN = 64;
const PET_CHAT_OUTPUT_MAX = 1024;
const PET_CHAT_OUTPUT_DEFAULT = 512;
const PET_CHAT_TIMEOUT_MS = 60000;
const PET_CHAT_TASKS_MAX = 2;
const PET_CHAT_HISTORY_MSG_MAX = 400;   // 200 轮 × 2
const PET_CHAT_LOCAL_LINES = [
  { zh: "我一直在这儿，有什么想聊的吗？", en: "I'm right here — anything you'd like to chat about?" },
  { zh: "今天也要慢慢来，不着急。", en: "Take it slow today, no rush." },
  { zh: "累了就歇一会儿，我陪着你。", en: "Rest a bit if you're tired; I'll keep you company." },
  { zh: "嗯嗯，我在听，继续说吧。", en: "Mm-hm, I'm listening, go on." },
  { zh: "喝水了吗？记得照顾好自己。", en: "Had some water? Remember to take care of yourself." },
  { zh: "小事别憋着，说出来会轻松一点。", en: "Don't bottle up small things; saying them helps." },
  { zh: "深呼吸一下，我们一起再看看。", en: "Take a deep breath, let's look again together." },
  { zh: "陪你盯屏幕是我的本职工作。", en: "Watching the screen with you is my job." },
];

const PET_CHAT_REQ_KEYS = {
  "pet-lib-chat-history": ["action", "requestId", "petKey"],
  "pet-lib-chat-send": ["action", "requestId", "petKey", "text", "model"],
  "pet-lib-chat-cancel": ["action", "requestId"],
  "pet-lib-chat-delete": ["action", "requestId", "petKey", "mode"],
  "pet-lib-chat-models": ["action", "requestId"],   // v593：只读，可用模型白名单透出（设置页「聊天模型」下拉）
};
const PET_CHAT_ACTIONS = ["pet-lib-chat-history", "pet-lib-chat-send", "pet-lib-chat-cancel", "pet-lib-chat-delete", "pet-lib-chat-models"];

/* interfaces.md §1 冻结键正则（含 native: 原生键；00-parse 的 isPetKey 只认库包键，是另一套） */
const PET_CHAT_KEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;

function petChatValidKey(s) { return typeof s === "string" && PET_CHAT_KEY_RE.test(s); }

function petChatSafeKey(petKey) {
  const safe = String(petKey).replace(/[^a-z0-9._-]/g, "_");
  if (!/^[a-z0-9._][a-z0-9._-]{0,119}$/.test(safe)) throw petErr("invalid", "petKey");
  return safe;
}

function petChatCodePoints(s) { return Array.from(s).length; }

const PET_CHAT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/* 回复净化：剔除 Markdown 围栏/链接/图片/HTML 标签/动作图标记/裸 URL/强调标记后按纯文本保存。
 * 与渲染端 05-pet-chat-core.js 的 zuPetChatSanitizeReply 同规则（文档为单一规则源，两侧各自
 * 实现并各自测试）。硬危险形态（<script / javascript: / 控制字符）由 petChatReplyDanger 判定。 */
function petChatSanitizeReply(text) {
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

function petChatReplyDanger(text) {
  const t = String(text || "");
  if (/<script/i.test(t) || /javascript:/i.test(t)) return true;
  if (PET_CHAT_CONTROL_RE.test(t)) return true;
  return false;
}

/* 本地台词：确定性挑选（文本哈希），按用户文本是否含 CJK 选 zh/en。原创文案。 */
function petChatLocalLine(text) {
  const s = String(text || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const line = PET_CHAT_LOCAL_LINES[h % PET_CHAT_LOCAL_LINES.length];
  return /[\u4e00-\u9fff]/.test(s) ? line.zh : line.en;
}

function petChatLocalDate(ms) {
  const d = new Date(ms);
  const p = function (n) { return n < 10 ? "0" + n : String(n); };
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function petChatFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

/* chatComplete 结果 kind → 协议 error 枚举（specs §3.2）。 */
function petChatErrorFromKind(kind) {
  if (kind === "timeout") return "timeout";
  if (kind === "cancelled") return "cancelled";
  if (kind === "network") return "network";
  if (kind === "auth" || kind === "plan_auth" || kind === "team_auth") return "unauthorized";
  return "unavailable";
}

/* ---------- 服务实例 ---------- */

function petChatCreate(ctx) {
  const c = ctx || {};
  const cfgOf = typeof c.cfg === "function" ? c.cfg : function () { return null; };
  const root = c.root ? petChatPath.resolve(c.root) : null;
  const now = typeof c.now === "function" ? c.now : Date.now;
  const log = c.log || function () { };
  const deps = c.deps && typeof c.deps === "object" ? c.deps : {};
  const chatCompleteFn = typeof deps.chatComplete === "function" ? deps.chatComplete : null;
  const chatModelsFn = typeof deps.chatModels === "function" ? deps.chatModels : null;
  const envSnapshotFn = typeof c.envSnapshot === "function" ? c.envSnapshot : null;
  let seq = 0;

  const sends = new Map();   // id → { requestId, wcId, petKey, controller, timer }

  function chatDir() {
    const r = root || petCfgDefaultRoot(process.env);
    return petChatPath.join(r, "chat");
  }

  function chatCfg() {
    const d = cfgOf();
    const ch = d && typeof d === "object" && d.chat && typeof d.chat === "object" && !Array.isArray(d.chat) ? d.chat : {};
    const wh = d && typeof d === "object" && d.whisper && typeof d.whisper === "object" && !Array.isArray(d.whisper) ? d.whisper : {};
    const pets = d && typeof d === "object" && d.pets && typeof d.pets === "object" && !Array.isArray(d.pets) ? d.pets : {};
    return {
      mode: ch.mode === "fixed" ? "fixed" : "follow",
      providerId: typeof ch.providerId === "string" && ch.providerId ? ch.providerId : null,
      modelId: typeof ch.modelId === "string" && ch.modelId ? ch.modelId : null,
      historyRounds: typeof ch.historyRounds === "number" && Number.isInteger(ch.historyRounds) && ch.historyRounds >= 0 && ch.historyRounds <= 20 ? ch.historyRounds : PET_CHAT_ROUNDS_DEFAULT,
      outputLimit: typeof ch.outputLimit === "number" && Number.isInteger(ch.outputLimit) && ch.outputLimit >= PET_CHAT_OUTPUT_MIN && ch.outputLimit <= PET_CHAT_OUTPUT_MAX ? ch.outputLimit : PET_CHAT_OUTPUT_DEFAULT,
      autoAI: wh.autoAI === true,
      dailyMax: typeof wh.dailyMax === "number" && Number.isInteger(wh.dailyMax) && wh.dailyMax >= 0 && wh.dailyMax <= 500 ? wh.dailyMax : 20,
      pets: pets,
    };
  }

  function personaOf(cfgC, petKey) {
    let persona = null;
    try {
      const p = cfgC.pets ? cfgC.pets[petKey] : null;
      if (p && typeof p === "object" && typeof p.persona === "string" && p.persona) persona = p.persona;
    } catch (e) { persona = null; }
    if (!persona) return "";
    const noCtrl = persona.replace(PET_CHAT_CONTROL_RE, "");
    const cps = Array.from(noCtrl);
    return cps.length > PET_CHAT_PERSONA_MAX ? cps.slice(0, PET_CHAT_PERSONA_MAX).join("") : noCtrl;
  }

  /* ---------- 存储 ---------- */

  function histFile(petKey) {
    return petChatPath.join(chatDir(), petChatSafeKey(petKey) + ".json");
  }

  function readHistDoc(file) {
    /* 读前限界：写侧恒按 PET_CHAT_FILE_MAX_BYTES 截断，磁盘上更大的文件只可能是异常遗留——
     * 不整读进内存，按损坏处理（备份留证、从空开始） */
    let st;
    try { st = petChatFs.statSync(file); } catch (e0) {
      if (e0 && e0.code === "ENOENT") return null;
      throw petChatFail("io_error", "chat read");
    }
    if (!st.isFile()) throw petChatFail("io_error", "chat read");
    if (st.size > PET_CHAT_FILE_MAX_BYTES) {
      try { petChatFs.renameSync(file, file + ".corrupt-" + now()); } catch (e1) { }
      log("pet chat history oversized; backed up, starting fresh");
      return null;
    }
    let text;
    try { text = petChatFs.readFileSync(file, "utf8"); } catch (e) {
      if (e && e.code === "ENOENT") return null;
      throw petChatFail("io_error", "chat read");
    }
    let doc = null;
    try { doc = JSON.parse(text); } catch (e) { doc = null; }
    const okShape = doc && typeof doc === "object" && !Array.isArray(doc) && doc.schemaVersion === 1 && Array.isArray(doc.messages);
    if (!okShape) {
      /* 损坏：安全备份留证，从空开始（不静默覆盖原字节；specs §3.1） */
      try { petChatFs.renameSync(file, file + ".corrupt-" + now()); } catch (e2) { }
      log("pet chat history corrupt; backed up, starting fresh");
      return null;
    }
    const msgs = [];
    for (let i = 0; i < doc.messages.length && msgs.length < PET_CHAT_HISTORY_MSG_MAX; i++) {
      const m = doc.messages[i];
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      if ((m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string" || !m.text) continue;
      msgs.push({ role: m.role, text: m.text, at: typeof m.at === "number" ? m.at : 0, source: m.source === "local" ? "local" : m.source === "model" ? "model" : undefined, usage: validUsage(m.usage), model: typeof m.model === "string" ? m.model : undefined });
    }
    return { schemaVersion: 1, petKey: typeof doc.petKey === "string" ? doc.petKey : "", messages: msgs, rounds: countRounds(msgs), updatedAt: typeof doc.updatedAt === "number" ? doc.updatedAt : 0 };
  }

  function validUsage(u) {
    if (!u || typeof u !== "object" || Array.isArray(u)) return undefined;
    const ok = function (n) { return typeof n === "number" && Number.isFinite(n) && n >= 0; };
    if (!ok(u.inputTokens) && !ok(u.outputTokens) && !ok(u.totalTokens)) return undefined;
    return { inputTokens: ok(u.inputTokens) ? u.inputTokens : null, outputTokens: ok(u.outputTokens) ? u.outputTokens : null, totalTokens: ok(u.totalTokens) ? u.totalTokens : null };
  }

  function countRounds(msgs) {
    let r = 0;
    for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "user") r++;
    return r;
  }

  function writeHistDoc(dir, file, doc) {
    petChatFs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = file + ".tmp." + process.pid + "." + now();
    petChatFs.writeFileSync(tmp, JSON.stringify(doc), { encoding: "utf8", mode: 0o600 });
    petCfgReplaceFile(petChatFs, tmp, file);
    try {
      const st = petChatFs.statSync(file);
      if (process.platform !== "win32" && (st.mode & 0o777) !== 0o600) petChatFs.chmodSync(file, 0o600);
    } catch (e) { }
  }

  /* 写盘前截轮：轮数 ≤200、字节 ≤2MiB（从最旧整轮丢弃）。 */
  function trimDoc(doc) {
    const msgs = doc.messages.slice();
    while (countRounds(msgs) > PET_CHAT_ROUNDS_STORE_MAX) {
      const idx = msgs.findIndex(function (m) { return m.role === "user"; });
      if (idx < 0) break;
      msgs.splice(idx, msgs[idx + 1] && msgs[idx + 1].role === "assistant" ? 2 : 1);
    }
    while (Buffer.byteLength(JSON.stringify(Object.assign({}, doc, { messages: msgs })), "utf8") > PET_CHAT_FILE_MAX_BYTES) {
      const idx = msgs.findIndex(function (m) { return m.role === "user"; });
      if (idx < 0) break;
      msgs.splice(idx, msgs[idx + 1] && msgs[idx + 1].role === "assistant" ? 2 : 1);
    }
    doc.messages = msgs;
    doc.rounds = countRounds(msgs);
    return doc;
  }

  /* 全局 ≤20MiB：写完当前文件后，从最旧的非当前文件开始成对裁轮直至放下（容量淘汰，
   * specs §3.1 写明；绝不触碰当前文件与其余更新文件）。 */
  function enforceGlobalCap(dir, currentFile) {
    let names;
    try { names = petChatFs.readdirSync(dir); } catch (e) { return; }
    const files = [];
    let total = 0;
    for (let i = 0; i < names.length; i++) {
      const n = names[i];
      if (!/^[a-z0-9._][a-z0-9._-]{0,119}\.json$/.test(n) || n === "chat-budget.json" || n.indexOf(".corrupt-") >= 0) continue;
      const full = petChatPath.join(dir, n);
      if (full === currentFile) continue;
      try { const st = petChatFs.statSync(full); if (st.isFile()) { total += st.size; files.push({ name: n, full: full, mtime: st.mtimeMs }); } } catch (e) { }
    }
    try { total += petChatFs.statSync(currentFile).size; } catch (e) { }
    if (total <= PET_CHAT_GLOBAL_MAX_BYTES) return;
    files.sort(function (a, b) { return a.mtime - b.mtime; });
    for (let f = 0; f < files.length && total > PET_CHAT_GLOBAL_MAX_BYTES; f++) {
      for (let pass = 0; pass < 4 && total > PET_CHAT_GLOBAL_MAX_BYTES; pass++) {
        let doc;
        try { doc = readHistDoc(files[f].full); } catch (e) { break; }
        if (!doc || !doc.messages.length) {
          try { petChatFs.unlinkSync(files[f].full); total -= files[f].size || 0; } catch (e2) { }
          break;
        }
        const before = Buffer.byteLength(JSON.stringify(doc), "utf8");
        const msgs = doc.messages;
        const drop = Math.max(2, Math.floor(msgs.length / 2) + (msgs.length % 2));
        msgs.splice(0, drop);
        doc.rounds = countRounds(msgs);
        doc.updatedAt = now();
        if (!msgs.length) {
          try { petChatFs.unlinkSync(files[f].full); total -= before; } catch (e2) { }
          break;
        }
        writeHistDoc(dir, files[f].full, doc);
        let after = 0;
        try { after = petChatFs.statSync(files[f].full).size; } catch (e3) { after = before; }
        total += after - before;
      }
    }
  }

  function appendRound(petKey, userText, assistantMsg) {
    const file = histFile(petKey);
    const dir = petChatPath.dirname(file);
    petChatFs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: "pet-chat" });
    const lockPath = petCfgAcquireLock(petChatFs, file + ".lock", marker);
    try {
      const doc = readHistDoc(file) || { schemaVersion: 1, petKey: petKey, messages: [], rounds: 0, updatedAt: 0 };
      doc.messages.push({ role: "user", text: userText, at: now() });
      doc.messages.push(assistantMsg);
      trimDoc(doc);
      doc.updatedAt = now();
      writeHistDoc(dir, file, doc);
      enforceGlobalCap(dir, file);
      return doc;
    } finally {
      petCfgReleaseLock(petChatFs, lockPath, marker);
    }
  }

  function deleteHistory(petKey) {
    const file = histFile(petKey);
    try { petChatFs.unlinkSync(file); } catch (e) {
      if (e && e.code !== "ENOENT") throw petChatFail("io_error", "chat delete");
    }
  }

  /* ---------- 预算（chat-budget.json，当地日期，原子预留） ---------- */

  function budgetFile() { return petChatPath.join(chatDir(), "chat-budget.json"); }

  function budgetReserve(dailyMax) {
    const file = budgetFile();
    const dir = petChatPath.dirname(file);
    petChatFs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: "pet-chat-budget" });
    const lockPath = petCfgAcquireLock(petChatFs, file + ".lock", marker);
    try {
      const today = petChatLocalDate(now());
      let doc = null;
      try {
        const j = JSON.parse(petChatFs.readFileSync(file, "utf8"));
        if (j && typeof j === "object" && !Array.isArray(j) && j.schemaVersion === 1 && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) doc = j;
      } catch (e) { doc = null; }
      if (!doc) doc = { schemaVersion: 1, date: today, used: 0 };
      if (doc.date !== today) { doc.date = today; doc.used = 0; }
      doc.max = dailyMax;
      if (doc.used >= dailyMax) {
        const e = petChatFail("budget_exhausted", { date: doc.date, used: doc.used });
        e.budget = { date: doc.date, used: doc.used, max: dailyMax };
        throw e;
      }
      doc.used++;
      const tmp = file + ".tmp." + process.pid + "." + now();
      petChatFs.writeFileSync(tmp, JSON.stringify(doc), { encoding: "utf8", mode: 0o600 });
      petCfgReplaceFile(petChatFs, tmp, file);
      return { date: doc.date, used: doc.used, max: doc.max };
    } finally {
      petCfgReleaseLock(petChatFs, lockPath, marker);
    }
  }

  function budgetPeek(dailyMax) {
    const today = petChatLocalDate(now());
    let used = 0;
    try {
      const j = JSON.parse(petChatFs.readFileSync(budgetFile(), "utf8"));
      if (j && typeof j === "object" && !Array.isArray(j) && j.date === today && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) used = j.used;
    } catch (e) { used = 0; }
    return { date: today, used: used, max: dailyMax };
  }

  /* ---------- 模型解析与装配 ---------- */

  function resolveModel(reqModel, cfgC) {
    if (!chatModelsFn) throw petChatFail("model_unavailable");
    if (cfgC.mode === "fixed") {
      if (!cfgC.providerId || !cfgC.modelId) throw petChatFail("model_unavailable");
      if (!modelListed(cfgC.providerId, cfgC.modelId)) throw petChatFail("model_unavailable");
      return { providerId: cfgC.providerId, modelId: cfgC.modelId };
    }
    if (!reqModel || typeof reqModel !== "object" || Array.isArray(reqModel)) throw petChatFail("model_unavailable");
    if (reqModel.providerId === "local") return { local: true };
    if (typeof reqModel.providerId !== "string" || !reqModel.providerId || typeof reqModel.modelId !== "string" || !reqModel.modelId) throw petChatFail("model_unavailable");
    if (!modelListed(reqModel.providerId, reqModel.modelId)) throw petChatFail("model_unavailable");
    return { providerId: reqModel.providerId, modelId: reqModel.modelId };
  }

  function modelListed(providerId, modelId) {
    let list = null;
    try { list = chatModelsFn(); } catch (e) { list = null; }
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m && m.providerId === providerId && m.modelId === modelId) return true;
    }
    return false;
  }

  const PET_CHAT_SYS_BOUNDARY = "你是用户的桌面宠物伙伴，只能进行文字聊天；你没有工具，不能执行操作，不能读取主会话、文件或网络内容，不知道的事实就说不知道。" +
    "You are the user's desktop pet companion: text chat only, no tools, no access to the main session, files, or network; say you don't know when you don't know a fact.";

  function weatherLine(snap) {
    if (!snap || typeof snap !== "object") return "";
    const zh = [];
    const en = [];
    if (snap.approxCity) { zh.push("外面" + snap.approxCity); en.push("outside " + snap.approxCity); }
    if (typeof snap.temperatureC === "number") { zh.push("气温" + Math.round(snap.temperatureC) + "°C"); en.push(snap.temperatureC + "°C"); }
    if (typeof snap.apparentC === "number") { zh.push("体感" + Math.round(snap.apparentC) + "°C"); en.push("feels like " + snap.apparentC + "°C"); }
    if (typeof snap.humidityPercent === "number") { zh.push("湿度" + Math.round(snap.humidityPercent) + "%"); en.push("humidity " + Math.round(snap.humidityPercent) + "%"); }
    if (typeof snap.windKph === "number") { zh.push("风速" + Math.round(snap.windKph) + "km/h"); en.push("wind " + Math.round(snap.windKph) + " km/h"); }
    if (!zh.length) return "";
    return "【当下】" + zh.join("，") + "（粗估，可能不准；只是背景，不必主动提及）。 [Now: " + en.join(", ") + " — rough estimate, background only.]";
  }

  function assembleMessages(persona, historyMsgs, rounds, userText, envSnap) {
    const sysParts = [];
    if (persona) sysParts.push(persona);
    sysParts.push(PET_CHAT_SYS_BOUNDARY);
    const wl = weatherLine(envSnap);
    if (wl) sysParts.push(wl);
    const systemText = sysParts.join("\n");
    const pairs = Math.max(0, Math.min(rounds, PET_CHAT_ROUNDS_STORE_MAX));
    /* 历史严格按存储顺序成对取尾（user→assistant），0 轮 = 不带历史。 */
    const startIdx = Math.max(0, historyMsgs.length - pairs * 2);
    const tail = [];
    for (let i = startIdx; i < historyMsgs.length; i++) {
      const m = historyMsgs[i];
      if (m && (m.role === "user" || m.role === "assistant")) tail.push({ role: m.role, content: m.text });
    }
    let total = systemText.length + userText.length;
    for (let i = 0; i < tail.length; i++) total += tail[i].content.length;
    while (total > PET_CHAT_CONTEXT_MAX_CHARS && tail.length >= 2) {
      total -= tail[0].content.length + tail[1].content.length;
      tail.splice(0, 2);
    }
    const messages = [{ role: "system", content: systemText }];
    for (let i = 0; i < tail.length; i++) messages.push(tail[i]);
    messages.push({ role: "user", content: userText });
    return messages;
  }

  /* ---------- 在途管理 ---------- */

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function clearTimer(task) {
    if (task.timer) { clearTimeout(task.timer); task.timer = null; }
  }

  function abortSends(filterWcId) {
    sends.forEach(function (t) {
      if (filterWcId === undefined || filterWcId === null || t.wcId === filterWcId) {
        try { t.controller.abort(); } catch (e) { }
      }
    });
  }

  /* ---------- 动作 ---------- */

  function failReply(reply, e) {
    const err = { ok: false, error: e && typeof e.code === "string" ? e.code : "unavailable" };
    if (e && e.retryAfterSec != null) err.retryAfterSec = e.retryAfterSec;
    if (e && e.budget) err.budget = e.budget;
    return Promise.resolve(reply(err)).catch(function () { });
  }

  function handleChatHistory(req, wc, reply) {
    if (!petChatValidKey(req.petKey)) return failReply(reply, petChatFail("invalid"));
    const cfgC = chatCfg();
    let doc = null, bytes = 0;
    const file = histFile(req.petKey);
    try {
      petChatFs.mkdirSync(petChatPath.dirname(file), { recursive: true, mode: 0o700 });
      const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: "pet-chat" });
      const lockPath = petCfgAcquireLock(petChatFs, file + ".lock", marker);
      try { doc = readHistDoc(file); } finally { petCfgReleaseLock(petChatFs, lockPath, marker); }
      try { bytes = petChatFs.statSync(file).size; } catch (e) { bytes = 0; }
    } catch (e) {
      return failReply(reply, e);
    }
    return Promise.resolve(reply({
      ok: true, protocol: PET_CHAT_PROTOCOL,
      messages: doc ? doc.messages : [],
      rounds: doc ? doc.rounds : 0,
      bytes: bytes,
      budget: budgetPeek(cfgC.dailyMax),
    })).catch(function () { });
  }

  function sendLocalReply(petKey, text, cfgC, req, wc, reply) {
    const line = petChatLocalLine(text);
    const at = now();
    let doc;
    try { doc = appendRound(petKey, text, { role: "assistant", text: line, at: at, source: "local" }); } catch (e) {
      return failReply(reply, e);
    }
    return Promise.resolve(reply({
      ok: true, protocol: PET_CHAT_PROTOCOL,
      reply: { text: line, at: at, source: "local", usage: null, model: null },
      budget: budgetPeek(cfgC.dailyMax),
      history: { rounds: doc.rounds },
    })).catch(function () { });
  }

  function handleChatSend(req, wc, reply) {
    const cfgC = chatCfg();
    if (!chatCompleteFn) return failReply(reply, petChatFail("unavailable", { reason: "restart-required" }));
    if (!petChatValidKey(req.petKey)) return failReply(reply, petChatFail("invalid"));
    const text = typeof req.text === "string" ? req.text : "";
    const cps = petChatCodePoints(text);
    if (cps < 1 || cps > PET_CHAT_TEXT_MAX) return failReply(reply, petChatFail("invalid"));
    if (PET_CHAT_CONTROL_RE.test(text)) return failReply(reply, petChatFail("invalid"));
    let localOnly = false;
    if (req.model != null) {
      const m = req.model;
      if (!m || typeof m !== "object" || Array.isArray(m)) return failReply(reply, petChatFail("invalid"));
      if (m.providerId === "local") localOnly = true;
      else if (typeof m.providerId !== "string" || !m.providerId || m.providerId.length > 120 || typeof m.modelId !== "string" || !m.modelId || m.modelId.length > 200) {
        return failReply(reply, petChatFail("invalid"));
      }
    }
    const wcId = wcIdOf(wc);
    let perPair = 0;
    sends.forEach(function (t) { if (t.petKey === req.petKey && t.wcId === wcId) perPair++; });
    if (perPair >= 1) return failReply(reply, petChatFail("busy", { detail: "sender" }));
    if (sends.size >= PET_CHAT_TASKS_MAX) return failReply(reply, petChatFail("busy", { detail: "global" }));

    if (localOnly) return sendLocalReply(req.petKey, text, cfgC, req, wc, reply);

    /* 无隐式 fallback：模型先解析（失败不烧预算），再原子预留预算，再发起请求。 */
    let resolved;
    try { resolved = resolveModel(req.model, cfgC); } catch (e) { return failReply(reply, e); }
    let budget;
    try { budget = budgetReserve(cfgC.dailyMax); } catch (e) { return failReply(reply, e); }

    let historyMsgs = [];
    try { historyMsgs = (readHistDoc(histFile(req.petKey)) || { messages: [] }).messages; } catch (e) { historyMsgs = []; }
    let envSnap = null;
    try { envSnap = envSnapshotFn ? envSnapshotFn() : null; } catch (e) { envSnap = null; }
    const persona = personaOf(cfgC, req.petKey);
    const messages = assembleMessages(persona, historyMsgs, cfgC.historyRounds, text, envSnap);

    const id = "s" + (++seq);
    const task = { requestId: req.requestId, wcId: wcId, petKey: req.petKey, controller: new AbortController(), timer: null };
    sends.set(id, task);
    task.timer = setTimeout(function () { try { task.controller.abort(); } catch (e) { } }, PET_CHAT_TIMEOUT_MS);
    if (task.timer && typeof task.timer.unref === "function") task.timer.unref();

    return Promise.resolve().then(function () {
      return chatCompleteFn(resolved.providerId, resolved.modelId, messages, { maxTokens: cfgC.outputLimit, signal: task.controller.signal });
    }).then(function (res) {
      clearTimer(task);
      const aborted = task.controller.signal.aborted;
      sends.delete(id);
      if (aborted) return failReply(reply, petChatFail("cancelled"));
      if (!res || res.ok !== true) {
        const kind = res && typeof res.kind === "string" ? res.kind : "unavailable";
        return failReply(reply, petChatFail(petChatErrorFromKind(kind)));
      }
      const raw = typeof res.text === "string" ? res.text : "";
      if (petChatReplyDanger(raw)) return failReply(reply, petChatFail("unsafe_reply"));
      const clean = petChatSanitizeReply(raw).trim();
      if (!clean) return failReply(reply, petChatFail("unavailable", { detail: "empty reply" }));
      const at = now();
      const usage = validUsage(res.usage) || null;
      const model = typeof res.serverModel === "string" && res.serverModel ? res.serverModel : (typeof res.model === "string" ? res.model : null);
      let doc;
      try { doc = appendRound(req.petKey, text, { role: "assistant", text: clean, at: at, source: "model", usage: usage || undefined, model: model || undefined }); } catch (e) {
        return failReply(reply, e);
      }
      return Promise.resolve(reply({
        ok: true, protocol: PET_CHAT_PROTOCOL,
        reply: { text: clean, at: at, source: "model", usage: usage, model: model },
        budget: budget,
        history: { rounds: doc.rounds },
      })).catch(function () { });
    }, function (e) {
      clearTimer(task);
      sends.delete(id);
      if (task.controller.signal.aborted) return failReply(reply, petChatFail("cancelled"));
      return failReply(reply, petChatFail("network"));
    });
  }

  /* pet-lib-chat-cancel：requestId 语义按 interfaces §2（可选；既作传输回执 id 又作目标选择
   * ——匹配不到在途请求时退化为取消本窗全部在途，渲染端 request() 每次新 requestId，
   * 故实际生效语义 = 取消本窗全部）。 */
  function handleChatCancel(req, wc, reply) {
    const wcId = wcIdOf(wc);
    /* 窗口身份缺席不退化成「取消全部窗口在途」：按非法请求拒绝（真实桥恒带 wc.id） */
    if (wcId === null || wcId === "") return failReply(reply, petChatFail("invalid"));
    let cancelled = false;
    sends.forEach(function (t) {
      if (wcId === null || t.wcId === wcId) { try { t.controller.abort(); cancelled = true; } catch (e) { } }
    });
    return Promise.resolve(reply({ ok: true, cancelled: cancelled })).catch(function () { });
  }

  function handleChatDelete(req, wc, reply) {
    if (!petChatValidKey(req.petKey)) return failReply(reply, petChatFail("invalid"));
    if (req.mode !== "all") return failReply(reply, petChatFail("invalid"));
    try { deleteHistory(req.petKey); } catch (e) { return failReply(reply, e); }
    return Promise.resolve(reply({ ok: true, protocol: PET_CHAT_PROTOCOL })).catch(function () { });
  }

  /* v593：可用模型白名单透出（只读、同步、零联网）——设置页「聊天模型」下拉的选项来源。每一条都必然过 modelListed
   * （同一张表），所以下拉里选得到的就是聊天用得了的。只回三个字段：不带 Key / Base URL / 端点；形状不合法的条目丢弃。 */
  function handleChatModels(req, wc, reply) {
    if (!chatModelsFn) return failReply(reply, petChatFail("model_unavailable"));
    let list = null;
    try { list = chatModelsFn(); } catch (e) { list = null; }
    const models = [];
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || typeof m.providerId !== "string" || !m.providerId || typeof m.modelId !== "string" || !m.modelId) continue;
        models.push({ providerId: m.providerId, modelId: m.modelId, providerName: typeof m.providerName === "string" ? m.providerName : "" });
      }
    }
    return Promise.resolve(reply({ ok: true, protocol: PET_CHAT_PROTOCOL, models: models })).catch(function () { });
  }

  function handle(action, req, wc, reply) {
    if (action === "pet-lib-chat-history") return handleChatHistory(req, wc, reply);
    if (action === "pet-lib-chat-send") return handleChatSend(req, wc, reply);
    if (action === "pet-lib-chat-cancel") return handleChatCancel(req, wc, reply);
    if (action === "pet-lib-chat-delete") return handleChatDelete(req, wc, reply);
    if (action === "pet-lib-chat-models") return handleChatModels(req, wc, reply);
    return Promise.resolve(reply({ ok: false, kind: "unsupported", error: "unsupported" })).catch(function () { });
  }

  function dispose() {
    abortSends(undefined);
    sends.forEach(function (t) { clearTimer(t); });
    sends.clear();
  }

  /* 自动 AI 碎碎念预留口（C 的运行时经 G 调用）：autoAI 未开启 → consent_required。 */
  function reserveAuto() {
    const cfgC = chatCfg();
    if (!cfgC.autoAI) throw petChatFail("consent_required");
    return budgetReserve(cfgC.dailyMax);
  }

  return {
    handle: handle,
    dispose: dispose,
    caps: function () {
      if (!chatCompleteFn) return { supported: false, reason: "restart-required" };
      return { supported: true };
    },
    cancelByWc: function (wcId) { abortSends(wcId); },
    sync: function () { abortSends(undefined); },
    reserveAuto: reserveAuto,
  };
}

const PET_CHAT_INTERNALS = {
  REQ_KEYS: PET_CHAT_REQ_KEYS,
  ACTIONS: PET_CHAT_ACTIONS,
  KEY_RE: PET_CHAT_KEY_RE,
  TEXT_MAX: PET_CHAT_TEXT_MAX,
  sanitizeReply: petChatSanitizeReply,
  replyDanger: petChatReplyDanger,
  localLine: petChatLocalLine,
  LOCAL_LINES: PET_CHAT_LOCAL_LINES,
};
