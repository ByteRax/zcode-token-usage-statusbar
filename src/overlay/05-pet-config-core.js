/* ---------------------------------------------------------------------------
 * 05-pet-config-core.js（G）——行为配置渲染端纯核心（smart-pet-config.md（git 历史） §7，冻结接口
 * §4/§5）。ZU_PET_CFG_DEFAULTS 是主进程 behavior-config.json（src/pet/08-behavior-config.cjs）
 * 冻结默认值的镜像；意图合并解决 petLibCfgPending 单槽「最后一个覆盖此前」丢字段问题
 * （REVIEW R07）：不同路径保留、同路径最新值胜出，C 的 zuPetBhv.setCfg 据此排队。
 * 顶层零副作用：只 var/function/const 数据，不碰 DOM/window/定时器；跨分片引用只在调用时解析。
 * ------------------------------------------------------------------------- */

var ZU_PET_CFG_DEFAULTS = {
  schemaVersion: 1, revision: 0,
  primaryPetKey: null,
  work: { enabled: true, bubble: true, showTaskDetails: false },
  balance: { enabled: true, sourceMode: "follow", fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notification: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
  whisper: { mode: "normal", customMin: 8, autoAI: false, dailyMax: 20, aiDream: false },
  weather: { mode: "manual", city: null, lookupConsent: false, ipConsent: false, chatContextConsent: false },
  physics: { preset: "bouncy", enabled: true, slingshot: true, collide: true, freeThrow: false, freeGravity: false },
  sleep: { dreamEnabled: true, dreamMin: 15, dreamMax: 30, poseSet: "random" },
  chat: { mode: "follow", providerId: null, modelId: null, historyRounds: 6, outputLimit: 512 },
  pets: {},
};

function zuPetCfgDangerKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

/* 深克隆：sidecar 是纯 JSON，JSON 往返即可；null/undefined 原样返回。 */
function zuPetCfgClone(doc) {
  if (doc === null || doc === undefined) return doc;
  return JSON.parse(JSON.stringify(doc));
}

/* 点路径读：逐段 own-property（查表一律 own，继承键名不算命中），危险段/缺失 → undefined。 */
function zuPetCfgPathGet(doc, path) {
  if (!doc || typeof doc !== "object" || typeof path !== "string" || !path.length) return undefined;
  const seg = path.split(".");
  let cur = doc;
  for (let i = 0; i < seg.length; i++) {
    const s = seg[i];
    if (zuPetCfgDangerKey(s)) return undefined;
    if (cur === null || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, s)) return undefined;
    cur = cur[s];
  }
  return cur;
}

/* 意图合并（扁平点路径）：先 prev 后 next，同路径 next 覆盖（最新值胜出）、不同路径并存；
 * 危险键与非字符串键防御式丢弃（不抛错，合并照常）。返回新对象，不改入参。 */
function zuPetCfgIntentMerge(prev, next) {
  const out = {};
  const add = function (src) {
    if (!src || typeof src !== "object") return;
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof k !== "string" || !k.length || zuPetCfgDangerKey(k)) continue;
      out[k] = src[k];
    }
  };
  add(prev);
  add(next);
  return out;
}

/* 意图清理：剔除 key === prefix 或 key 以 prefix+"." 开头的条目（移除宠物/重载清理）。纯函数。 */
function zuPetCfgIntentDropPath(intent, prefix) {
  const out = {};
  if (!intent || typeof intent !== "object") return out;
  const keys = Object.keys(intent);
  const p = typeof prefix === "string" ? prefix : "";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (p.length && (k === p || k.indexOf(p + ".") === 0)) continue;
    out[k] = intent[k];
  }
  return out;
}

/* 与主进程 petBhvPetKeyValid 同款冻结正则（接口 §1；native:* 与库键 isPetKey 是两套）。 */
function zuPetCfgPetKeyValid(key) {
  return typeof key === "string" && /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/.test(key);
}

/* 设置页控件元数据（B 的设置页消费；pets 动态键用 pets.*.field 通配条目）。不承载行为。 */
var ZU_PET_CFG_UI = {
  "primaryPetKey": { kind: "pet", section: "general", zh: "主伙伴偏好", en: "Primary pet" },
  "work.enabled": { kind: "toggle", section: "work", zh: "工作状态联动", en: "Work status" },
  "work.bubble": { kind: "toggle", section: "work", zh: "工作气泡", en: "Work bubble" },
  "work.showTaskDetails": { kind: "toggle", section: "work", zh: "显示任务明细", en: "Task details" },
  "balance.enabled": { kind: "toggle", section: "balance", zh: "余额联动", en: "Balance link" },
  "balance.sourceMode": { kind: "enum", section: "balance", zh: "额度来源", en: "Quota source", enum: ["follow", "fixed"] },
  "balance.fixedSourceKey": { kind: "text", section: "balance", zh: "固定来源键", en: "Fixed source key" },
  "balance.lowThreshold": { kind: "int", section: "balance", zh: "低余额阈值（%）", en: "Low threshold (%)", min: 1, max: 95 },
  "balance.cooldownMin": { kind: "int", section: "balance", zh: "提醒冷却（分钟）", en: "Cooldown (min)", min: 5, max: 240 },
  "notification.enabled": { kind: "toggle", section: "notification", zh: "系统通知", en: "Notifications" },
  "notification.whenFocused": { kind: "toggle", section: "notification", zh: "聚焦时也通知", en: "Notify when focused" },
  "notification.completion": { kind: "toggle", section: "notification", zh: "完成通知", en: "Completion" },
  "notification.goal": { kind: "toggle", section: "notification", zh: "Goal 通知", en: "Goal" },
  "notification.waiting": { kind: "toggle", section: "notification", zh: "等待输入通知", en: "Waiting" },
  "notification.error": { kind: "toggle", section: "notification", zh: "失败通知", en: "Error" },
  "notification.exhausted": { kind: "toggle", section: "notification", zh: "额度耗尽通知", en: "Exhausted" },
  "whisper.mode": { kind: "enum", section: "whisper", zh: "碎碎念频率", en: "Whisper mode", enum: ["quiet", "normal", "lively", "custom"] },
  "whisper.customMin": { kind: "int", section: "whisper", zh: "自定义间隔（分钟）", en: "Custom interval (min)", min: 2, max: 120 },
  "whisper.autoAI": { kind: "toggle", section: "whisper", zh: "AI 自动碎碎念", en: "AI whispers" },
  "whisper.dailyMax": { kind: "int", section: "whisper", zh: "AI 每日上限", en: "AI daily max", min: 0, max: 500 },
  "whisper.aiDream": { kind: "toggle", section: "whisper", zh: "AI 梦话", en: "AI dream talk" },
  "weather.mode": { kind: "enum", section: "weather", zh: "天气定位方式", en: "Weather mode", enum: ["manual", "ip"] },
  "weather.city": { kind: "text", section: "weather", zh: "城市", en: "City" },
  "weather.lookupConsent": { kind: "toggle", section: "weather", zh: "城市查询授权", en: "Geocoding consent" },
  "weather.ipConsent": { kind: "toggle", section: "weather", zh: "IP 定位授权", en: "IP lookup consent" },
  "weather.chatContextConsent": { kind: "toggle", section: "weather", zh: "聊天上下文授权", en: "Chat context consent" },
  "physics.preset": { kind: "enum", section: "physics", zh: "物理预设", en: "Physics preset", enum: ["steady", "bouncy", "playful"] },
  "physics.enabled": { kind: "toggle", section: "physics", zh: "物理动效", en: "Physics" },
  "physics.slingshot": { kind: "toggle", section: "physics", zh: "弹弓", en: "Slingshot" },
  "physics.collide": { kind: "toggle", section: "physics", zh: "碰撞", en: "Collisions" },
  "physics.freeThrow": { kind: "toggle", section: "physics", zh: "自由放置甩抛", en: "Free-place throw" },
  "physics.freeGravity": { kind: "toggle", section: "physics", zh: "自由放置重力", en: "Free-place gravity" },
  "sleep.dreamEnabled": { kind: "toggle", section: "sleep", zh: "梦话", en: "Dream talk" },
  "sleep.dreamMin": { kind: "int", section: "sleep", zh: "梦话最短间隔（分钟）", en: "Dream min (min)", min: 5, max: 120 },
  "sleep.dreamMax": { kind: "int", section: "sleep", zh: "梦话最长间隔（分钟）", en: "Dream max (min)", min: 10, max: 180 },
  "sleep.poseSet": { kind: "enum", section: "sleep", zh: "睡姿", en: "Sleep pose", enum: ["random", "crouch", "prone"] },
  "chat.mode": { kind: "enum", section: "chat", zh: "聊天模型来源", en: "Chat model", enum: ["follow", "fixed"] },
  "chat.providerId": { kind: "text", section: "chat", zh: "固定供应商", en: "Fixed provider" },
  "chat.modelId": { kind: "text", section: "chat", zh: "固定模型", en: "Fixed model" },
  "chat.historyRounds": { kind: "int", section: "chat", zh: "历史轮数", en: "History rounds", min: 0, max: 20 },
  "chat.outputLimit": { kind: "int", section: "chat", zh: "输出上限（token）", en: "Output limit", min: 64, max: 1024 },
  "pets.*.persona": { kind: "text", section: "pets", zh: "人设", en: "Persona" },
  "pets.*.sleepSetId": { kind: "enum", section: "pets", zh: "睡姿包", en: "Sleep set", enum: ["default", "crouch", "prone"] },
};
