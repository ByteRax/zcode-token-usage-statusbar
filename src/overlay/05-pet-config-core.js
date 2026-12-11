/* ---------------------------------------------------------------------------
 * 05-pet-config-core.js（G·PC4）——V2 陪伴配置渲染端纯核心（PC4 Beta 重构，CONTRACT_LOCK §2；
 * D5 陪伴区）。contracts/config.defaults.json 与 contracts/profile-patches.json 逐字镜像；
 * 主进程权威校验在 src/pet/08-companion-config.cjs（PC4_SCHEMA_VERSION=2、全层
 * additionalProperties:false、revision CAS、environment.weather.city 由天气服务独占写、不在
 * patch 白名单）。本分片只负责渲染端：意图合并草稿（V1 petLibCfgPending 单槽「最后一个覆盖
 * 此前」丢字段问题的同款解法）、CAS 提交管道（冲突自动按权威文档重试一次、校验失败剔除非法
 * 键并回填权威值、协议不匹配透传 restartRequired）、四预设补丁与「按字段精确推导选中态」
 * （不存 profile ID）。所有 UI 写入都必须走 pc4CfgSubmit，UI 不自己拼装写路径。
 * 顶层零副作用：只 var/function；跨分片引用调用时解析 + typeof 守卫（VM 切片沙箱缺兄弟分片不报错）。
 * ------------------------------------------------------------------------- */

/* 冻结默认（contracts/config.defaults.json 逐字镜像；schemaVersion=2）。 */
var PC4_CFG_DEFAULTS = {
  schemaVersion: 2,
  revision: 0,
  companion: { idleMode: "normal", customMin: 8, workMode: "chatty", memeMode: "enabled" },
  privacy: { localTaskText: false },
  care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
  quietHours: { enabled: true, start: "23:00", end: "06:00" },
  sleep: { autoDoze: true, dreamMode: "normal", defaultPose: "random" },
  appearance: { placement: "composer", scalePercent: 100, freePositions: {} },
  environment: {
    dayNight: true,   /* v729 恢复十一款昼夜摆件：默认开（恢复语义；旧版关过的用户在新开关关一次即写入本配置） */
    weather: { enabled: false, city: null, consent: false, refreshMode: "manual", effectScope: "off", chatContextConsent: false },   /* v764 enabled=天气总开关，默认关（12-11 用户明令；与引擎 08 默认逐字镜像；存量文档缺席按关读，引擎读路径补显式 false） */
  },
  interaction: {
    hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: "bouncy",
    slingshot: true, collide: true, freeThrow: false, freeGravity: false,
  },
  chat: { mode: "follow", providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
  roster: { primaryPetKey: null, enabledKeys: ["native:g"] },
  pets: {},
  balance: { enabled: true, sourceMode: "follow", fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
  notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
};

/* 四预设补丁（contracts/profile-patches.json 逐字镜像）：只写行为字段——绝不写天气/文本/AI/
 * 通知权限、城市、阵容、人设、DND、睡姿、物理。 */
var PC4_CFG_PROFILES = {
  daily: {
    "companion.workMode": "chatty",
    "companion.idleMode": "normal",
    "companion.memeMode": "enabled",
    "care.enabled": true,
    "care.sedentary": true,
    "care.stalled": true,
    "care.returnGreeting": true,
    "care.lateNight": false,
    "sleep.dreamMode": "normal",
  },
  focus: {
    "companion.workMode": "quiet",
    "companion.idleMode": "off",
    "companion.memeMode": "manual",
    "care.enabled": true,
    "care.sedentary": true,
    "care.stalled": true,
    "care.returnGreeting": true,
    "care.lateNight": false,
    "sleep.dreamMode": "off",
  },
  fun: {
    "companion.workMode": "chatty",
    "companion.idleMode": "lively",
    "companion.memeMode": "enabled",
    "care.enabled": true,
    "care.sedentary": true,
    "care.stalled": true,
    "care.returnGreeting": true,
    "care.lateNight": false,
    "sleep.dreamMode": "normal",
  },
  silent: {
    "companion.workMode": "animation",
    "companion.idleMode": "off",
    "companion.memeMode": "manual",
    "care.enabled": false,
    "care.sedentary": false,
    "care.stalled": false,
    "care.returnGreeting": false,
    "care.lateNight": false,
    "sleep.dreamMode": "off",
  },
};
var PC4_CFG_PROFILE_ORDER = ["daily", "focus", "fun", "silent"];

/* V2 冻结身份键正则（主进程 08-companion-config 同款）与 HH:MM。 */
var PC4_CFG_PET_KEY_RE = /^(native:(g|c|k|d|w|m[012]?)|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
var PC4_CFG_HM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
function pc4CfgPetKeyValid(key) {
  return typeof key === "string" && PC4_CFG_PET_KEY_RE.test(key);
}
function pc4CfgHmValid(s) {
  return typeof s === "string" && PC4_CFG_HM_RE.test(s);
}

function pc4CfgDangerKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

/* 深克隆：配置是纯 JSON，JSON 往返即可；null/undefined 原样返回。 */
function pc4CfgClone(doc) {
  if (doc === null || doc === undefined) return doc;
  return JSON.parse(JSON.stringify(doc));
}

/* 点路径读：逐段 own-property（查表一律 own，继承键名不算命中），危险段/缺失 → undefined。
 * pets 特例：身份键本身可含点（V2 冻结正则），pets.<key>.<field> 的朴素逐段下行会劈开键名——
 * 逐段失败时按主进程同款正则回配键名再取一次（pc4ResolvePath 的渲染端镜像）。 */
function pc4CfgPathGet(doc, path) {
  if (!doc || typeof doc !== "object" || typeof path !== "string" || !path.length) return undefined;
  const seg = path.split(".");
  let cur = doc;
  let ok = true;
  for (let i = 0; i < seg.length; i++) {
    const s = seg[i];
    if (pc4CfgDangerKey(s)) return undefined;
    if (cur === null || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, s)) { ok = false; break; }
    cur = cur[s];
  }
  if (ok) return cur;
  if (seg[0] === "pets" && seg.length >= 3) {
    const m = /^pets\.(.+)\.(personaPreset|personaText|sleepPose)$/.exec(path);
    if (m && doc.pets && typeof doc.pets === "object" && Object.prototype.hasOwnProperty.call(doc.pets, m[1])) {
      const entry = doc.pets[m[1]];
      if (entry && typeof entry === "object" && Object.prototype.hasOwnProperty.call(entry, m[2])) return entry[m[2]];
    }
  }
  return undefined;
}

/* 意图合并（扁平点路径）：先 prev 后 next，同路径 next 覆盖（最新值胜出）、不同路径并存；
 * 危险键与非字符串键防御式丢弃（不抛错，合并照常）。返回新对象，不改入参。 */
function pc4CfgIntentMerge(prev, next) {
  const out = {};
  const add = function (src) {
    if (!src || typeof src !== "object") return;
    const keys = Object.keys(src);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof k !== "string" || !k.length || pc4CfgDangerKey(k)) continue;
      out[k] = src[k];
    }
  };
  add(prev);
  add(next);
  return out;
}

/* 意图清理：剔除 key === prefix 或 key 以 prefix+"." 开头的条目。纯函数。 */
function pc4CfgIntentDropPath(intent, prefix) {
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

/* ---------- 四预设 ---------- */

/* 预设补丁（深拷贝；未知 id → null）。 */
function pc4CfgProfilePatch(id) {
  if (!id || !Object.prototype.hasOwnProperty.call(PC4_CFG_PROFILES, id)) return null;
  return pc4CfgClone(PC4_CFG_PROFILES[id]);
}

/* 选中态推导（D5：按精确字段推导，不存 profile ID）：预设补丁的每个字段都与 doc 现值相等
 * （对象值 JSON 比较才算相等）→ 该预设；全都不匹配 → "custom"。 */
function pc4CfgProfileMatch(doc) {
  for (var i = 0; i < PC4_CFG_PROFILE_ORDER.length; i++) {
    var id = PC4_CFG_PROFILE_ORDER[i];
    var patch = PC4_CFG_PROFILES[id];
    var keys = Object.keys(patch);
    var hit = true;
    for (var j = 0; j < keys.length; j++) {
      var want = patch[keys[j]];
      var got = pc4CfgPathGet(doc, keys[j]);
      if (got === undefined || JSON.stringify(got) !== JSON.stringify(want)) { hit = false; break; }
    }
    if (hit) return id;
  }
  return "custom";
}

/* ---------- 控件元数据（bounds/enum 镜像 schema；UI 据此渲染，不承载校验裁决） ---------- */

var PC4_CFG_FIELDS = {
  "companion.idleMode": { kind: "enum", enum: ["off", "normal", "lively", "custom"], zh: "闲聊", en: "Idle chat" },
  "companion.customMin": { kind: "int", min: 2, max: 120, zh: "自定义间隔（分钟）", en: "Custom interval (min)" },
  "companion.workMode": { kind: "enum", enum: ["chatty", "quiet", "status", "animation", "off"], zh: "工作模式", en: "Work mode" },
  "companion.memeMode": { kind: "enum", enum: ["enabled", "manual", "off"], zh: "梗模式", en: "Meme mode" },
  "privacy.localTaskText": { kind: "bool", zh: "任务文本本地分类授权", en: "Local task text consent" },
  "care.enabled": { kind: "bool", zh: "关怀总开关", en: "Care master switch" },
  "care.sedentary": { kind: "bool", zh: "久坐提醒", en: "Sedentary nudge" },
  "care.stalled": { kind: "bool", zh: "卡住安抚", en: "Stalled nudge" },
  "care.returnGreeting": { kind: "bool", zh: "回归问候", en: "Return greeting" },
  "care.lateNight": { kind: "bool", zh: "深夜例外", en: "Late-night exception" },
  "quietHours.enabled": { kind: "bool", zh: "免打扰", en: "Do not disturb" },
  "quietHours.start": { kind: "hm", zh: "开始", en: "Start" },
  "quietHours.end": { kind: "hm", zh: "结束", en: "End" },
  "sleep.autoDoze": { kind: "bool", zh: "自动打盹", en: "Auto doze" },
  "sleep.dreamMode": { kind: "enum", enum: ["off", "normal", "low"], zh: "梦话", en: "Dream talk" },
  "sleep.defaultPose": { kind: "enum", enum: ["random", "crouch", "prone"], zh: "默认睡姿", en: "Default sleep pose" },
  "appearance.placement": { kind: "enum", enum: ["composer", "free"], zh: "停放位置", en: "Placement" },
  "appearance.scalePercent": { kind: "int", min: 50, max: 150, zh: "尺寸（%）", en: "Scale (%)" },
  "environment.dayNight": { kind: "bool", zh: "昼夜像素摆件", en: "Day/night prop" },
  "environment.weather.consent": { kind: "bool", zh: "天气查询授权", en: "Weather consent" },
  "environment.weather.refreshMode": { kind: "enum", enum: ["manual", "auto"], zh: "刷新方式", en: "Refresh" },
  "environment.weather.effectScope": { kind: "enum", enum: ["off", "local", "window"], zh: "效果范围", en: "Effect scope" },
  "environment.weather.chatContextConsent": { kind: "bool", zh: "聊天附带天气", en: "Weather in chat context" },
  "environment.weather.enabled": { kind: "bool", zh: "天气效果", en: "Weather effects" },   /* v764 天气总开关 */
  "interaction.hoverFeedback": { kind: "bool", zh: "悬停打招呼", en: "Hover greeting" },
  "interaction.lookAround": { kind: "bool", zh: "环视", en: "Look around" },
  "interaction.lookRadius": { kind: "int", min: 100, max: 500, zh: "环视半径（px）", en: "Look radius (px)" },
  "interaction.physicsPreset": { kind: "enum", enum: ["off", "steady", "bouncy", "playful"], zh: "物理预设", en: "Physics preset" },
  "interaction.slingshot": { kind: "bool", zh: "弹弓甩出", en: "Slingshot" },
  "interaction.collide": { kind: "bool", zh: "伙伴间碰撞", en: "Collisions" },
  "interaction.freeThrow": { kind: "bool", zh: "自由停放甩抛", en: "Free-mode throw" },
  "interaction.freeGravity": { kind: "bool", zh: "自由停放重力", en: "Free-mode gravity" },
  "chat.mode": { kind: "enum", enum: ["local", "follow", "fixed"], zh: "聊天模型来源", en: "Chat model source" },
  "chat.providerId": { kind: "text", zh: "固定供应商", en: "Fixed provider" },
  "chat.modelId": { kind: "text", zh: "固定模型", en: "Fixed model" },
  "chat.historyRounds": { kind: "int", min: 0, max: 20, zh: "携带历史轮数", en: "History rounds" },
  "chat.outputLimit": { kind: "int", min: 64, max: 1024, zh: "输出限长（token）", en: "Output limit (tokens)" },
  "chat.dailyLimit": { kind: "int", min: 0, max: 500, zh: "AI 每日预算（次）", en: "AI daily budget" },
  "roster.primaryPetKey": { kind: "petkey", zh: "主伙伴", en: "Primary pet" },
  "balance.enabled": { kind: "bool", zh: "额度提醒", en: "Balance alerts" },
  "balance.sourceMode": { kind: "enum", enum: ["follow", "fixed"], zh: "额度来源", en: "Quota source" },
  "balance.fixedSourceKey": { kind: "text", zh: "固定来源键", en: "Fixed source key" },
  "balance.lowThreshold": { kind: "int", min: 1, max: 95, zh: "低余额阈值（%）", en: "Low threshold (%)" },
  "balance.cooldownMin": { kind: "int", min: 5, max: 240, zh: "提醒冷却（分钟）", en: "Cooldown (min)" },
  "notifications.enabled": { kind: "bool", zh: "系统通知", en: "System notifications" },
  "notifications.whenFocused": { kind: "bool", zh: "聚焦时也通知", en: "Notify when focused" },
  "notifications.completion": { kind: "bool", zh: "完成", en: "Completion" },
  "notifications.goal": { kind: "bool", zh: "Goal 状态", en: "Goal" },
  "notifications.waiting": { kind: "bool", zh: "等待确认", en: "Waiting" },
  "notifications.error": { kind: "bool", zh: "出错", en: "Error" },
  "notifications.exhausted": { kind: "bool", zh: "额度耗尽", en: "Quota exhausted" },
  "pets.*.personaPreset": { kind: "enum", enum: ["default", "worker", "tech", "gentle", "playful", "calm"], zh: "人格预设", en: "Persona preset" },
  "pets.*.personaText": { kind: "text", max: 2000, zh: "自由 AI 人设", en: "Free-form persona" },
  "pets.*.sleepPose": { kind: "enum", enum: ["inherit", "crouch", "prone"], zh: "睡姿", en: "Sleep pose" },
};
function pc4CfgFieldSpec(path) {
  if (typeof path !== "string" || !path.length) return null;
  if (Object.prototype.hasOwnProperty.call(PC4_CFG_FIELDS, path)) return PC4_CFG_FIELDS[path];
  /* pets.<key>.<field> 通配条目（身份键里的 - . _ 不影响三段结构） */
  var m = /^pets\.[^.]+\.(personaPreset|personaText|sleepPose)$/.exec(path);
  if (m) return PC4_CFG_FIELDS["pets.*." + m[1]];
  return null;
}

/* ---------- 草稿（权威文档 + 意图层） ---------- */

function pc4CfgDraftCreate(doc) {
  var d = pc4CfgClone(doc == null ? PC4_CFG_DEFAULTS : doc);
  return { doc: d, revision: d && typeof d.revision === "number" ? d.revision : 0, intent: {} };
}

/* 采纳权威文档（get 回执 / push / 冲突回执）：doc 与 revision 换新，意图保留——
 * 草稿 dirty 时 push 只更新非编辑字段（用户编辑中的路径继续按意图生效）。 */
function pc4CfgDraftAdopt(draft, doc) {
  if (!draft || !doc || typeof doc !== "object") return draft;
  draft.doc = pc4CfgClone(doc);
  draft.revision = typeof doc.revision === "number" ? doc.revision : draft.revision;
  return draft;
}

function pc4CfgDraftApply(draft, path, value) {
  if (!draft || typeof path !== "string" || !path.length) return false;
  const segs = path.split(".");
  for (let i = 0; i < segs.length; i++) {
    if (pc4CfgDangerKey(segs[i])) return false;   /* 危险段（__proto__/constructor/prototype）逐段拒 */
  }
  const one = {};
  one[path] = value === undefined ? null : value;
  draft.intent = pc4CfgIntentMerge(draft.intent, one);
  return true;
}

/* 草稿生效值：意图有该路径用意图，否则读权威文档。 */
function pc4CfgDraftValue(draft, path) {
  if (!draft) return undefined;
  if (draft.intent && Object.prototype.hasOwnProperty.call(draft.intent, path)) return draft.intent[path];
  return pc4CfgPathGet(draft.doc, path);
}

/* 与权威文档逐条 JSON 比较（数组/对象深等）；意图值等于现值就不进 patch。 */
function pc4CfgDraftPatch(draft) {
  var out = {};
  if (!draft || !draft.intent) return out;
  var keys = Object.keys(draft.intent);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (pc4CfgDangerKey(k)) continue;
    var want = draft.intent[k];
    var got = pc4CfgPathGet(draft.doc, k);
    if (JSON.stringify(got) === JSON.stringify(want)) continue;
    out[k] = want;
  }
  return out;
}

function pc4CfgDraftDirty(draft) {
  return draft && draft.intent ? Object.keys(pc4CfgDraftPatch(draft)).length : 0;
}

function pc4CfgDraftDropKeys(draft, keys) {
  if (!draft || !draft.intent || !Array.isArray(keys)) return;
  var cur = draft.intent;
  for (var i = 0; i < keys.length; i++) {
    if (typeof keys[i] !== "string" || !keys[i].length) continue;
    cur = pc4CfgIntentDropPath(cur, keys[i]);   /* 整项 + 子路径一起剔（pets.<key> 拒了就全剔） */
  }
  draft.intent = cur;
}

/* ---------- CAS 提交管道 ---------- */

/* 默认 API（冻结接缝，05-pet-client 的包装器）：缺席 → null（UI 显「需更新主进程」）。 */
function pc4CfgDefaultApi() {
  if (typeof zuPetClient === "undefined" || !zuPetClient) return null;
  if (typeof zuPetClient.pc4Patch !== "function" || typeof zuPetClient.pc4Get !== "function") return null;
  return { get: zuPetClient.pc4Get, patch: zuPetClient.pc4Patch };
}

/* 拉权威文档：api.get(done) → 成功 {ok:true,doc} 采纳；其余透传（调用方决定提示）。 */
function pc4CfgFetch(api, done) {
  var a = api || pc4CfgDefaultApi();
  if (!a || typeof a.get !== "function") { done({ ok: false, error: "unavailable", restartRequired: false }); return; }
  a.get(function (res) {
    done(res && typeof res === "object" ? res : { ok: false, error: "unavailable" });
  });
}

/* 草稿 → patch → CAS 提交。回执分类：
 * - {ok:true,doc}：采纳权威文档、清已生效意图 → done({ok:true,doc,noop?})
 * - {ok:false,error:"revision_conflict",doc}：采纳权威文档（意图保留），带新 revision 自动重试
 *   一次；再冲突 → done({ok:false,error:"revision_conflict",doc,retried:true})（UI 提示重试并回填权威值）
 * - {ok:false,error:"invalid",path,invalidKeys?}：从意图剔除非法键（整项+子路径）、采纳随附
 *   权威文档 → done({ok:false,error:"invalid",path,invalidKeys,doc})
 * - 协议不匹配 {ok:false,error:"protocol_mismatch",restartRequired:true}：原样透传，不重试。
 * done 一律带 doc（权威或最新草稿底稿），UI 保存失败时回显权威数据。 */
function pc4CfgSubmit(draft, api, done, _retried) {
  var a = api || pc4CfgDefaultApi();
  if (!a || typeof a.patch !== "function") {
    done({ ok: false, error: "unavailable", restartRequired: false, doc: draft ? draft.doc : null });
    return;
  }
  var patch = pc4CfgDraftPatch(draft);
  var keys = Object.keys(patch);
  if (!keys.length) { done({ ok: true, doc: draft.doc, noop: true }); return; }
  a.patch(draft.revision, patch, function (res) {
    res = res && typeof res === "object" ? res : { ok: false, error: "bad-reply" };
    if (res.ok === true && res.doc && typeof res.doc === "object") {
      pc4CfgDraftAdopt(draft, res.doc);
      done({ ok: true, doc: draft.doc, applied: keys.length });
      return;
    }
    var err = typeof res.error === "string" ? res.error : "unavailable";
    if (err === "revision_conflict") {
      if (res.doc && typeof res.doc === "object") pc4CfgDraftAdopt(draft, res.doc);
      if (!_retried) { pc4CfgSubmit(draft, api, done, true); return; }
      done({ ok: false, error: "revision_conflict", retried: true, doc: draft.doc });
      return;
    }
    if (err === "invalid") {
      var bad = Array.isArray(res.invalidKeys) && res.invalidKeys.length
        ? res.invalidKeys.filter(function (k) { return typeof k === "string" && k.length; })
        : [typeof res.path === "string" && res.path ? res.path : "patch"];
      pc4CfgDraftDropKeys(draft, bad);
      if (res.doc && typeof res.doc === "object") pc4CfgDraftAdopt(draft, res.doc);
      done({ ok: false, error: "invalid", path: bad[0], invalidKeys: bad, doc: draft.doc });
      return;
    }
    done({
      ok: false, error: err,
      restartRequired: res.restartRequired === true,
      doc: res.doc && typeof res.doc === "object" ? res.doc : draft.doc,
    });
  });
}
