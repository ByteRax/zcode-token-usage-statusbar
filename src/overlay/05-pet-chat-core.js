/* ---------------------------------------------------------------------------
 * PC4 Beta · 聊天纯逻辑（specs/03-dialogue-topic-meme.md §5，X01/X07 收敛重写）
 * 顶层零副作用，零 DOM / 零定时器 / 零 Date.now / 零 Math.random（抽样种子由入参给定或由
 * 文本哈希派生，确定性）。本地选句走唯一语料 ZU_PC4_CORPUS（05-pet-corpus-data.js 生成片，
 * 与主进程 16-corpus-data.cjs 同源同格式）；选择逻辑为渲染端轻实现，与主进程各自维护、
 * 注释互指——禁止再内嵌第二份词库（V1 的 ZU_PET_CHAT_LOCAL_LINES 已删除）。
 * 无任何自动 AI 导出与自动聊天入口：AI 请求只由用户显式发送构造（本片的纯函数层），
 * 错误 / 取消回执不改模型选择。净化规则与主进程 pc4ChatSanitizeReply 同源
 * （本文件为渲染端实现，两侧各自测试输出一致）。本片在字典序上先于语料数据片加载，
 * ZU_PC4_CORPUS 只在函数体内按需（调用期）访问并以 typeof 守卫缺席。
 * ------------------------------------------------------------------------- */

function zuPetChatCodePoints(s) { return Array.from(s).length; }

var ZU_PET_CHAT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/* 用户文本校验：1–4000 码点、无控制字符。返回 {ok, error?}。 */
function zuPetChatValidateText(text) {
  if (typeof text !== "string") return { ok: false, error: "invalid" };
  var cps = zuPetChatCodePoints(text);
  if (cps < 1 || cps > 4000) return { ok: false, error: "invalid" };
  if (ZU_PET_CHAT_CONTROL_RE.test(text)) return { ok: false, error: "invalid" };
  return { ok: true };
}

/* 模型来源选择（specs §5，无隐式 fallback；三态选择器 UI 在陪伴区 UI，本片只做解析）：
 * - mode "local"（用户显式选「本地」）→ {providerId:"local"}（哨兵，主进程认，零模型零预算）；
 * - mode "fixed" → cfg.chat.providerId/modelId；未配置 → null（明确不可用）；
 * - mode "follow" → sessModel（渲染端从当前会话快照取）；没有 → null；
 * 返回 {providerId, modelId} | {providerId:"local"} | null。 */
function zuPetChatPickModel(mode, cfg, sessModel) {
  var c = cfg && typeof cfg === "object" && !Array.isArray(cfg) ? cfg : {};
  if (mode === "local") return { providerId: "local" };
  if (mode === "fixed") {
    if (typeof c.providerId === "string" && c.providerId && typeof c.modelId === "string" && c.modelId) {
      return { providerId: c.providerId, modelId: c.modelId };
    }
    return null;
  }
  var sm = sessModel && typeof sessModel === "object" && !Array.isArray(sessModel) ? sessModel : null;
  if (sm && typeof sm.providerId === "string" && sm.providerId && typeof sm.modelId === "string" && sm.modelId) {
    return { providerId: sm.providerId, modelId: sm.modelId };
  }
  return null;
}

/* ---------- 本地选句（唯一语料 ZU_PC4_CORPUS；与主进程 13-chat-service.cjs 的轻实现同源：
 * 同一张意图关键词表、同一套放宽链，两端各自实现并各自测试）---------- */

/* 意图关键词表（轻量启发，顺序即优先级）：night / greeting / cheer 命中显式意图词，
 * question 兜底问句形态，都未命中回 ""（不过滤子型，全 chat 池选）。 */
var ZU_PET_CHAT_INTENT_RE = [
  ["night", /晚安|该睡了|去睡了|睡觉了|困了|好困|打瞌睡|夜深了|深夜|good ?night|bedtime|go to bed|sleepy/i],
  ["greeting", /你好|您好|哈喽|哈罗|嗨[呀啊，,。！!]|在吗|在么|早上好|中午好|下午好|晚上好|(^|[^\w])(hi|hello|hey|yo|good ?(morning|afternoon|evening))([^\w]|$)/i],
  ["cheer", /加油|辛苦了|干得好|做得好|真棒|好厉害|坚持住|别灰心|好样的|你可以的|重新来过|good ?job|well done|keep going|hang in there|you got this|cheer up/i],
  ["question", /[?？]|是什么|为什么|怎么办|怎么样|怎么看|怎么办呀|能不能|会不会|是不是|^(what|how|why|when|where|who|which|can|could|do|does|did|is|are|should)\b/i]
];

function zuPetChatIntentOf(text) {
  var s = String(text == null ? "" : text);
  for (var i = 0; i < ZU_PET_CHAT_INTENT_RE.length; i++) {
    if (ZU_PET_CHAT_INTENT_RE[i][1].test(s)) return ZU_PET_CHAT_INTENT_RE[i][0];
  }
  return "";
}

/* FNV-1a 32 位字符串种子 + mulberry32（与 ZU_PC4_CORE 同款算法的本地轻实现；纯确定性，
 * 无 Math.random——抽样种子由 seedText 派生）。 */
function zuPetChatHash32(str) {
  var h = 0x811c9dc5;
  var s = String(str == null ? "" : str);
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function zuPetChatMulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function zuPetChatClampWeight(w) {
  if (typeof w === "number" && isFinite(w)) {
    w = Math.floor(w);
    if (w >= 1 && w <= 5) return w;
  }
  return 1;
}

function zuPetChatWeightedPick(pool, rng) {
  var ws = [], total = 0, i, acc = 0;
  for (i = 0; i < pool.length; i++) { ws.push(zuPetChatClampWeight(pool[i].weight)); total += ws[i]; }
  var r = rng();
  if (typeof r !== "number" || !isFinite(r) || r < 0) r = 0;
  if (r > 1) r = 1;
  for (i = 0; i < pool.length; i++) {
    acc += ws[i];
    if (r * total < acc) return pool[i];
  }
  return pool[pool.length - 1];
}

function zuPetChatIsArray(v) { return Object.prototype.toString.call(v) === "[object Array]"; }

/* 从条目池选 1 条 chat 台词（q = {lang, persona, subtype, excludeIds, seedText}）。放宽链
 * （场景不放，逐级放宽人格 / 子型）：subtype+persona → 仅 subtype → 仅 persona → 仅语言；
 * 每级先避开 excludeIds（最近已展示），该级为空再连历史一起放宽。返回 {id, text, lang, subtype}
 * 或 null（无合适语料宁可不说）。纯函数，不修改任何入参。 */

function zuPetChatPickFrom(entries, q) {
  if (!zuPetChatIsArray(entries) || !entries.length) return null;
  var lang = q.lang === "en" ? "en" : "zh";
  var subtype = typeof q.subtype === "string" && q.subtype ? q.subtype : "";
  var persona = typeof q.persona === "string" && q.persona ? q.persona : "";
  var exclude = {};
  if (zuPetChatIsArray(q.excludeIds)) {
    for (var x = 0; x < q.excludeIds.length; x++) {
      var rid = q.excludeIds[x];
      if (typeof rid === "string" && rid) exclude[rid] = 1;
    }
  }
  var tiers = [
    function (e) { return (!subtype || e.subtype === subtype) && (!persona || e.personas.indexOf(persona) >= 0); },
    function (e) { return !subtype || e.subtype === subtype; },
    function (e) { return !persona || e.personas.indexOf(persona) >= 0; },
    function () { return true; }
  ];
  for (var t = 0; t < tiers.length; t++) {
    var fresh = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || typeof e !== "object" || e.category !== "chat" || typeof e[lang] !== "string" || !e[lang]) continue;
      if (!zuPetChatIsArray(e.personas)) continue;
      if (!tiers[t](e) || exclude[e.id]) continue;
      fresh.push(e);
    }
    if (fresh.length) {
      var rng = zuPetChatMulberry32(zuPetChatHash32("zu-pc4-chat-local\u241f" + (q.seedText || "") + "\u241f" + t));
      var hit = zuPetChatWeightedPick(fresh, rng);
      return { id: hit.id, text: hit[lang], lang: lang, subtype: typeof hit.subtype === "string" ? hit.subtype : "" };
    }
  }
  return null;
}

/* 本地选句入口（浮窗离线兜底用；主链本地路径在主进程选句）：语料来自 ZU_PC4_CORPUS 唯一源，
 * 语料片缺席 / 无 chat 条目 → null（宁可不说）。q = {text, lang, persona, excludeIds}。 */
function zuPetChatLocalPick(q) {
  var data = typeof ZU_PC4_CORPUS !== "undefined" ? ZU_PC4_CORPUS : null;
  var entries = data && zuPetChatIsArray(data.entries) && data.entries.length ? data.entries : null;
  if (!entries) return null;
  var o = q && typeof q === "object" ? q : {};
  var text = String(o.text == null ? "" : o.text);
  var lang = o.lang === "en" ? "en" : o.lang === "zh" ? "zh" : (/[\u4e00-\u9fff]/.test(text) ? "zh" : "en");
  return zuPetChatPickFrom(entries, {
    lang: lang,
    persona: typeof o.persona === "string" ? o.persona : "",
    subtype: zuPetChatIntentOf(text),
    excludeIds: zuPetChatIsArray(o.excludeIds) ? o.excludeIds : [],
    seedText: String(o.seedText == null ? text : o.seedText)
  });
}

/* ---------- AI 请求构造（纯函数层：历史裁剪在主进程，这里只做边界与装配）---------- */

/* 整数钳制：非整数 / 越界回默认或边界。 */
function zuPetChatClampInt(v, lo, hi, dflt) {
  if (typeof v !== "number" || !isFinite(v) || Math.floor(v) !== v) return dflt;
  return v < lo ? lo : v > hi ? hi : v;
}

/* 装配 pet-lib-pc4-chat-send 载荷（用户显式发送才调用；无隐式 fallback——model 解析不出
 * 返回 {ok:false,error:"model_unavailable"}，由调用方如实展示，不改选本地）。 */
function zuPetChatBuildSendReq(input) {
  var o = input && typeof input === "object" ? input : {};
  var v = zuPetChatValidateText(o.text);
  if (!v.ok) return { ok: false, error: "invalid" };
  if (typeof o.petKey !== "string" || !o.petKey) return { ok: false, error: "invalid" };
  var model = zuPetChatPickModel(o.mode, o.cfg, o.sessModel);
  if (!model) return { ok: false, error: "model_unavailable" };
  var payload = {
    petKey: o.petKey,
    text: o.text,
    mode: o.mode === "local" ? "local" : model.providerId === "local" ? "local" : o.mode === "fixed" ? "fixed" : "follow",
    model: model,
    outputLimit: zuPetChatClampInt(o.outputLimit, 64, 1024, 512),
    historyRounds: zuPetChatClampInt(o.historyRounds, 0, 20, 6),
    dailyLimit: zuPetChatClampInt(o.dailyLimit, 0, 500, 20)
  };
  /* personaText（自由人设）只进 AI system；personaPreset（人格预设 id）只用于本地语料 personas
   * 过滤——两条字段互不混用（主进程同款约定）。 */
  if (typeof o.persona === "string" && o.persona) payload.persona = o.persona;
  if (typeof o.personaPreset === "string" && o.personaPreset) payload.personaPreset = o.personaPreset;
  return { ok: true, payload: payload };
}

/* 回复净化：与主进程 pc4ChatSanitizeReply 同规则。 */
function zuPetChatSanitizeReply(text) {
  var t = String(text || "");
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

/* 硬危险形态（净化不吸收，直接拒绝）：<script / javascript: / 控制字符。 */
function zuPetChatReplyDanger(text) {
  var t = String(text || "");
  if (/<script/i.test(t) || /javascript:/i.test(t)) return true;
  if (ZU_PET_CHAT_CONTROL_RE.test(t)) return true;
  return false;
}

/* 错误码 → 状态文案（错误重试由用户主动再点发送；en 取英文）。无 consent_required——
 * V2 没有自动 AI，也就没有同意门。 */
function zuPetChatErrorText(error, lang) {
  var en = lang === "en";
  var M = {
    invalid: [en ? "Message is empty, too long, or has invalid characters." : "消息为空、超长或含无效字符。", "invalid"],
    busy: [en ? "Another reply is on the way — stop it first." : "上一条回复还在路上，请先停止。", "busy"],
    unauthorized: [en ? "Model credential unavailable." : "模型凭据不可用。", "unauthorized"],
    model_unavailable: [en ? "Model unavailable — no fallback; pick another model or Local." : "模型不可用——不自动换模型；请换一个或选「本地」。", "model_unavailable"],
    budget_exhausted: [en ? "Daily AI budget used up." : "今日 AI 次数已用完。", "budget_exhausted"],
    cancelled: [en ? "Stopped." : "已停止。", "cancelled"],
    timeout: [en ? "Timed out; the attempt still counts toward today's budget." : "已超时；本次仍计入今日次数。", "timeout"],
    network: [en ? "Network failed — retry by sending again." : "网络失败，重新点击发送即可重试。", "network"],
    unsafe_reply: [en ? "Reply contained unsafe content and was rejected." : "回复包含不安全内容，已拒绝。", "unsafe_reply"],
    unavailable: [en ? "Service unavailable (may need a full restart)." : "服务暂不可用（可能需完全重启后可用）。", "unavailable"],
    io_error: [en ? "History file error." : "历史文件读写失败。", "io_error"]
  };
  var hit = M[error] || M.unavailable;
  return { text: hit[0], code: hit[1] };
}

/* 历史轮数可选项（0–20 内的离散档）。 */
function zuPetChatRoundsOptions() { return [0, 2, 6, 10, 20]; }

/* 能力缺失守卫：request 桥与 caps 任一不满足 → 不可用。只门控 AI 路径；本地路径不受此限
 * （本地聊天永远可用，T091）。 */
function zuPetChatSupportedOf(caps) {
  var c = caps && typeof caps === "object" && !Array.isArray(caps) ? caps : null;
  if (!c) return { supported: false, reason: "probe" };
  var chat = c.chat && typeof c.chat === "object" && !Array.isArray(c.chat) ? c.chat : null;
  if (!chat || chat.supported !== true) return { supported: false, reason: (chat && chat.reason) || "restart-required" };
  return { supported: true };
}

/* ---------- 浮窗几何与宠物名（v595，specs §5.4）---------- */
var ZU_PET_CHAT_MIN_W = 280, ZU_PET_CHAT_MIN_H = 220, ZU_PET_CHAT_DEF_W = 340, ZU_PET_CHAT_DEF_H = 440;
/* 与 05-pixel-mascot.js 的 ZU_MASCOT_PETKEY_NATIVE 同一张表的反向（物种 → 身份键）；测试锁定两边一致 */
var ZU_PET_CHAT_NATIVE_KIND = { g: "glm", c: "clawd", k: "cat", d: "dragon", w: "whale", m0: "cowboy", m1: "shades", m2: "wizard", m: "minicrab" };

function zuPetChatClamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* 大小钳制：不低于最小尺寸、不超视口（与浮窗 CSS 的 max-width:calc(100vw - 16px) / max-height:calc(100vh - 24px) 同口径；
   视口比最小尺寸还小时以视口为准）。 */
function zuPetChatFitSize(w, h, vw, vh) {
  var mw = Math.min(ZU_PET_CHAT_MIN_W, vw), mh = Math.min(ZU_PET_CHAT_MIN_H, vh);
  return { w: zuPetChatClamp(w, mw, Math.max(mw, vw - 16)), h: zuPetChatClamp(h, mh, Math.max(mh, vh - 24)) };
}

/* 位置钳制：整窗留在视口内（窗比视口大时贴左 / 贴顶）。 */
function zuPetChatFitPos(left, top, w, h, vw, vh) {
  return { left: zuPetChatClamp(left, 0, Math.max(0, vw - w)), top: zuPetChatClamp(top, 0, Math.max(0, vh - h)) };
}

/* 身份键 → 原生物物种名（native:g → glm）；第三方宠物与未知键 → null。 */
function zuPetChatKindOfPetKey(petKey) {
  var m = /^native:([a-z0-9]+)$/.exec(String(petKey || ""));
  return m && Object.prototype.hasOwnProperty.call(ZU_PET_CHAT_NATIVE_KIND, m[1]) ? ZU_PET_CHAT_NATIVE_KIND[m[1]] : null;
}

/* 消息时间标签 HH:MM（本地时区）；at 是毫秒数或可解析字符串，取不到回空串。 */
function zuPetChatTimeLabel(at) {
  var n = typeof at === "number" ? at : (typeof at === "string" && at ? Date.parse(at) : NaN);
  if (!(typeof n === "number" && isFinite(n) && n > 0)) return "";
  var d = new Date(n);
  return (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
}
