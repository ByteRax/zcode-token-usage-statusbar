/* ---------------------------------------------------------------------------
 * ZCode Pet 3.0 · 聊天纯逻辑（specs/smart-pet-env-chat.md §5.3，F）
 * 顶层零副作用。台词为原创 zh/en（无营销/催付费）；净化规则与主进程
 * src/pet/13-chat-service.cjs 同源（specs §3.2 为单一规则源，两侧各自实现并各自测试）。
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

/* 模型来源选择（specs §3.2，无隐式 fallback）：
 * - mode "local"（用户显式选「本地」）→ {providerId:"local"}（哨兵，主进程认）；
 * - mode "follow" → sessModel（渲染端从当前会话快照取）；没有 → null（明确不可用）；
 * - mode "fixed" → cfg.chat.providerId/modelId；未配置 → null；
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

/* 本地台词池（原创 zh/en 对，确定性挑选）。 */
var ZU_PET_CHAT_LOCAL_LINES = [
  { zh: "我一直在这儿，有什么想聊的吗？", en: "I'm right here — anything you'd like to chat about?" },
  { zh: "今天也要慢慢来，不着急。", en: "Take it slow today, no rush." },
  { zh: "累了就歇一会儿，我陪着你。", en: "Rest a bit if you're tired; I'll keep you company." },
  { zh: "嗯嗯，我在听，继续说吧。", en: "Mm-hm, I'm listening, go on." },
  { zh: "喝水了吗？记得照顾好自己。", en: "Had some water? Remember to take care of yourself." },
  { zh: "小事别憋着，说出来会轻松一点。", en: "Don't bottle up small things; saying them helps." },
  { zh: "深呼吸一下，我们一起再看看。", en: "Take a deep breath, let's look again together." },
  { zh: "陪你盯屏幕是我的本职工作。", en: "Watching the screen with you is my job." }
];

function zuPetChatLocalReply(text, lang) {
  var s = String(text || "");
  var h = 0;
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  var line = ZU_PET_CHAT_LOCAL_LINES[h % ZU_PET_CHAT_LOCAL_LINES.length];
  var zh = lang === "en" ? false : lang === "zh" ? true : /[\u4e00-\u9fff]/.test(s);
  return { text: zh ? line.zh : line.en, lang: zh ? "zh" : "en", source: "local" };
}

/* 回复净化：与主进程 petChatSanitizeReply 同规则。 */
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

/* 错误码 → 状态文案（错误重试由用户主动再点发送；en 取英文）。 */
function zuPetChatErrorText(error, lang) {
  var en = lang === "en";
  var M = {
    invalid: [en ? "Message is empty, too long, or has invalid characters." : "消息为空、超长或含无效字符。", "invalid"],
    busy: [en ? "Another reply is on the way — stop it first." : "上一条回复还在路上，请先停止。", "busy"],
    consent_required: [en ? "Auto AI is off." : "自动 AI 未开启。", "consent_required"],
    unauthorized: [en ? "Model credential unavailable." : "模型凭据不可用。", "unauthorized"],
    model_unavailable: [en ? "Model unavailable — no fallback; pick another model or Local." : "模型不可用——不自动换模型；请换一个或选「本地」。", "model_unavailable"],
    budget_exhausted: [en ? "Daily AI budget used up." : "今日 AI 次数已用完。", "budget_exhausted"],
    cancelled: [en ? "Stopped." : "已停止。", "cancelled"],
    timeout: [en ? "Timed out (60s); the attempt still counts toward today's budget." : "已超时（60 秒）；本次仍计入今日次数。", "timeout"],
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

/* 能力缺失守卫：request 桥与 caps 任一不满足 → 不可用。 */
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
