/* ---------------------------------------------------------------------------
 * 08-companion-config.cjs（PC4 V2）——陪伴配置 V2 纯逻辑（PC4 Beta 重构，CONTRACT_LOCK §2）：
 * contracts/config.schema.json + config.defaults.json 逐字采纳。PC4_SCHEMA_VERSION=2、
 * pc4Defaults()（冻结默认一字不差）、pc4PetKeyValid（V2 冻结正则）、pc4ValidateDoc（全层
 * additionalProperties:false 严格校验 + 跨字段：chat/balance fixed 模式身份、DND 起止不同、
 * pets≤512 / freePositions≤16 / enabledKeys≤16）、PC4_PATCH_PATHS（叶子路径白名单；
 * environment.weather.city 由天气服务独占写，不进 patch 白名单）、pc4NormalizePatch
 * （扁平 {"a.b.c": v} 与 ≤3 层嵌套归一到规范扁平路径；pets 裸路径 null 删整项、对象视为
 * 嵌套容器归一到叶子；未知路径/危险段/重复目标/pets 父子混写/值域违规一律拒）、
 * pc4ApplyPatch（纯函数，假定已归一）、pc4SanitizeForRenderer（天气城市坐标只留主进程，渲染端
 * view 永不见 latitude/longitude）。
 * 与 V1 的 08-behavior-config 共存期（P7 才删）符号互不冲突：本分片一律 pc4* / PC4_* 前缀，
 * 仅复用保留分片 00-parse 的 petErr（非 V1 符号）。顶层只声明，零副作用。
 * ------------------------------------------------------------------------- */

const PC4_SCHEMA_VERSION = 2;

/* V2 冻结宠物身份键（schema propertyNames 同款正则；主进程与渲染端同款） */
const PC4_PET_KEY_RE = /^(native:(g|c|k|d|w|m[012]?)|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
const PC4_HM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function pc4PetKeyValid(key) {
  return typeof key === "string" && PC4_PET_KEY_RE.test(key);
}

function pc4DangerKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

function pc4IsPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/* 冻结默认（contracts/config.defaults.json 逐字采纳）。 */
function pc4Defaults() {
  return {
    schemaVersion: 2,
    revision: 0,
    companion: { idleMode: "normal", customMin: 8, workMode: "chatty", memeMode: "enabled" },
    privacy: { localTaskText: false },
    care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
    quietHours: { enabled: true, start: "23:00", end: "06:00" },
    sleep: { autoDoze: true, dreamMode: "normal", defaultPose: "random" },
    appearance: { placement: "composer", scalePercent: 100, freePositions: {} },
    environment: {
      dayNight: true,   // v729 恢复十一款昼夜摆件：默认开（与渲染端 PC4_CFG_DEFAULTS 逐字镜像）
      weather: { enabled: false, city: null, consent: false, refreshMode: "manual", effectScope: "off", chatContextConsent: false },   // v764 enabled=天气总开关，默认关（12-11 用户明令；与渲染端逐字镜像；存量文档缺席按关读，读路径补显式 false）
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
}

/* ---------- 值规格 ---------- */

const PC4_T_BOOL = { type: "bool" };
function pc4TInt(min, max) { return { type: "int", min: min, max: max }; }
function pc4TEnum(list) { return { type: "enum", list: list }; }
function pc4TStrNull(max) { return { type: "str_or_null", max: max }; }
function pc4TPattern(re) { return { type: "pattern", re: re }; }
const PC4_T_TEXT = { type: "text", max: 2000 };
const PC4_T_PETKEY_OR_NULL = { type: "petkey_or_null" };
const PC4_T_PETKEY_ARRAY = { type: "petkey_array", max: 16 };
const PC4_T_POSITION_OR_NULL = { type: "position_or_null" };
const PC4_T_POSITIONS = { type: "positions", max: 16 };
const PC4_T_WEATHER_CITY = { type: "weather_city" };
const PC4_T_PRESET_ENUM = pc4TEnum(["default", "worker", "tech", "gentle", "playful", "calm"]);
const PC4_T_SLEEP_POSE_ENUM = pc4TEnum(["inherit", "crouch", "prone"]);
const PC4_PETS_FIELDS = { personaPreset: PC4_T_PRESET_ENUM, personaText: PC4_T_TEXT, sleepPose: PC4_T_SLEEP_POSE_ENUM };

/* 边界字符串（providerId/modelId/fixedSourceKey/placeId 等身份/来源键）：无控制字符、码点
 * 长度受限、拒 URL/路径形态（://、前导 / \、盘符、../ ..\）——数据边界，不是路径。 */
function pc4StrOk(s, max, allowEmpty) {
  if (typeof s !== "string") return false;
  if (!allowEmpty && !s.length) return false;
  if (s.length > max && Array.from(s).length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  if (s.indexOf("://") >= 0) return false;
  if (s.charAt(0) === "/" || s.charAt(0) === "\\") return false;
  if (/^[A-Za-z]:[\\/]/.test(s)) return false;
  if (s.indexOf("../") >= 0 || s.indexOf("..\\") >= 0) return false;
  return true;
}

/* 散文文本（personaText）：无控制字符 + 码点长度；不拒 URL 形态（是用户写的 prose）。 */
function pc4TextOk(s, max) {
  if (typeof s !== "string") return false;
  if (s.length > max && Array.from(s).length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

function pc4PositionOk(v) {
  if (!pc4IsPlainObject(v)) return false;
  const ks = Object.keys(v);
  if (ks.length !== 2 || ks.indexOf("x") < 0 || ks.indexOf("y") < 0) return false;
  return typeof v.x === "number" && isFinite(v.x) && v.x >= 0 && v.x <= 1 &&
    typeof v.y === "number" && isFinite(v.y) && v.y >= 0 && v.y <= 1;
}

/* 单值按类型校验（布尔/整数严格、枚举精确、null 联合显式、位置恰 {x,y} 有限数）。 */
function pc4CheckValue(spec, v) {
  if (!spec) return false;
  if (spec.type === "bool") return typeof v === "boolean";
  if (spec.type === "int") return typeof v === "number" && Number.isInteger(v) && v >= spec.min && v <= spec.max;
  if (spec.type === "enum") return typeof v === "string" && spec.list.indexOf(v) >= 0;
  if (spec.type === "pattern") return typeof v === "string" && spec.re.test(v);
  if (spec.type === "str_or_null") return v === null || pc4StrOk(v, spec.max, false);
  if (spec.type === "petkey_or_null") return v === null || (pc4PetKeyValid(v) && !pc4DangerKey(v));
  if (spec.type === "petkey_array") {
    if (!Array.isArray(v) || v.length > spec.max) return false;
    const seen = new Set();
    for (let i = 0; i < v.length; i++) {
      const k = v[i];
      if (!pc4PetKeyValid(k) || pc4DangerKey(k) || seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  }
  if (spec.type === "text") return pc4TextOk(v, spec.max);
  if (spec.type === "position_or_null") return v === null || pc4PositionOk(v);
  if (spec.type === "positions") {
    if (!pc4IsPlainObject(v)) return false;
    const ks = Object.keys(v);
    if (ks.length > spec.max) return false;
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      if (pc4DangerKey(k) || !pc4PetKeyValid(k) || !pc4PositionOk(v[k])) return false;
    }
    return true;
  }
  if (spec.type === "weather_city") {
    if (v === null) return true;
    if (!pc4IsPlainObject(v)) return false;
    const ks = Object.keys(v);
    if (ks.length !== 6) return false;
    const want = ["placeId", "city", "admin1", "countryCode", "latitude", "longitude"];
    for (let i = 0; i < want.length; i++) if (ks.indexOf(want[i]) < 0) return false;
    if (!pc4StrOk(v.placeId, 120, false) || !pc4StrOk(v.city, 80, false) || !pc4StrOk(v.admin1, 100, true)) return false;
    if (typeof v.countryCode !== "string" || !/^[A-Z]{2}$/.test(v.countryCode)) return false;
    if (typeof v.latitude !== "number" || !isFinite(v.latitude) || v.latitude < -90 || v.latitude > 90) return false;
    if (typeof v.longitude !== "number" || !isFinite(v.longitude) || v.longitude < -180 || v.longitude > 180) return false;
    return true;
  }
  return false;
}

/* ---------- 文档校验 ---------- */

const PC4_TOP_KEYS = ["schemaVersion", "revision", "companion", "privacy", "care", "quietHours", "sleep",
  "appearance", "environment", "interaction", "chat", "roster", "pets", "balance", "notifications"];

const PC4_DOC_SECTIONS = {
  companion: {
    idleMode: pc4TEnum(["off", "normal", "lively", "custom"]),
    customMin: pc4TInt(2, 120),
    workMode: pc4TEnum(["chatty", "quiet", "status", "animation", "off"]),
    memeMode: pc4TEnum(["enabled", "manual", "off"]),
  },
  privacy: { localTaskText: PC4_T_BOOL },
  care: { enabled: PC4_T_BOOL, sedentary: PC4_T_BOOL, stalled: PC4_T_BOOL, returnGreeting: PC4_T_BOOL, lateNight: PC4_T_BOOL },
  quietHours: { enabled: PC4_T_BOOL, start: pc4TPattern(PC4_HM_RE), end: pc4TPattern(PC4_HM_RE) },
  sleep: { autoDoze: PC4_T_BOOL, dreamMode: pc4TEnum(["off", "normal", "low"]), defaultPose: pc4TEnum(["random", "crouch", "prone"]) },
  appearance: { placement: pc4TEnum(["composer", "free"]), scalePercent: pc4TInt(50, 150), freePositions: PC4_T_POSITIONS },
  interaction: {
    hoverFeedback: PC4_T_BOOL, lookAround: PC4_T_BOOL, lookRadius: pc4TInt(100, 500),
    physicsPreset: pc4TEnum(["off", "steady", "bouncy", "playful"]),
    slingshot: PC4_T_BOOL, collide: PC4_T_BOOL, freeThrow: PC4_T_BOOL, freeGravity: PC4_T_BOOL,
  },
  chat: {
    mode: pc4TEnum(["local", "follow", "fixed"]), providerId: pc4TStrNull(120), modelId: pc4TStrNull(200),
    historyRounds: pc4TInt(0, 20), outputLimit: pc4TInt(64, 1024), dailyLimit: pc4TInt(0, 500),
  },
  roster: { primaryPetKey: PC4_T_PETKEY_OR_NULL, enabledKeys: PC4_T_PETKEY_ARRAY },
  balance: {
    enabled: PC4_T_BOOL, sourceMode: pc4TEnum(["follow", "fixed"]), fixedSourceKey: pc4TStrNull(120),
    lowThreshold: pc4TInt(1, 95), cooldownMin: pc4TInt(5, 240),
  },
  notifications: {
    enabled: PC4_T_BOOL, whenFocused: PC4_T_BOOL, completion: PC4_T_BOOL, goal: PC4_T_BOOL,
    waiting: PC4_T_BOOL, error: PC4_T_BOOL, exhausted: PC4_T_BOOL,
  },
};

/* 分区键集与值全检（键恰为 spec 子键、无危险键、值全过 pc4CheckValue）。 */
function pc4SectionOk(sec, spec) {
  if (!pc4IsPlainObject(sec)) return false;
  const keys = Object.keys(sec);
  const want = Object.keys(spec);
  if (keys.length !== want.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (pc4DangerKey(k) || !Object.prototype.hasOwnProperty.call(spec, k)) return false;
    if (!pc4CheckValue(spec[k], sec[k])) return false;
  }
  return true;
}

function pc4DocBad(path) {
  return { ok: false, error: "invalid", path: path };
}

/* 严格存量校验（fail-closed，不做前向兼容宽容读）：顶层键集恰为 15 键、每分区键恰为其
 * spec 子键、pets≤512 且键全过 V2 冻结正则、跨字段 fixed 模式身份 / DND 起止不同。 */
function pc4ValidateDoc(doc) {
  if (!pc4IsPlainObject(doc)) return pc4DocBad("doc");
  if (doc.schemaVersion !== PC4_SCHEMA_VERSION) return pc4DocBad("schemaVersion");
  if (typeof doc.revision !== "number" || !Number.isInteger(doc.revision) || doc.revision < 0) return pc4DocBad("revision");
  const top = Object.keys(doc);
  if (top.length !== PC4_TOP_KEYS.length) return pc4DocBad("top");
  for (let i = 0; i < top.length; i++) {
    if (pc4DangerKey(top[i]) || PC4_TOP_KEYS.indexOf(top[i]) < 0) return pc4DocBad(top[i]);
  }
  for (const sec in PC4_DOC_SECTIONS) {
    if (!Object.prototype.hasOwnProperty.call(PC4_DOC_SECTIONS, sec)) continue;
    if (!pc4SectionOk(doc[sec], PC4_DOC_SECTIONS[sec])) return pc4DocBad(sec);
  }
  if (!pc4IsPlainObject(doc.environment)) return pc4DocBad("environment");
  const envKeys = Object.keys(doc.environment);
  if (envKeys.length !== 2 || envKeys.indexOf("dayNight") < 0 || envKeys.indexOf("weather") < 0) return pc4DocBad("environment");
  if (typeof doc.environment.dayNight !== "boolean") return pc4DocBad("environment.dayNight");
  const w = doc.environment.weather;
  if (!pc4IsPlainObject(w)) return pc4DocBad("environment.weather");
  const wKeys = Object.keys(w);
  /* v764 增量键 enabled（天气总开关）：读取可选——存量 5 键文档读取归一补 enabled=false（默认关），
   * 新写 6 键文档必含且必为 boolean；其余键集两侧形态都不得增删（fail-closed 不变）。 */
  const hasWxEnabled = wKeys.indexOf("enabled") >= 0;
  if ((hasWxEnabled ? wKeys.length !== 6 : wKeys.length !== 5) ||
      wKeys.indexOf("city") < 0 || wKeys.indexOf("consent") < 0 ||
      wKeys.indexOf("refreshMode") < 0 || wKeys.indexOf("effectScope") < 0 || wKeys.indexOf("chatContextConsent") < 0) {
    return pc4DocBad("environment.weather");
  }
  if (!pc4CheckValue(PC4_T_WEATHER_CITY, w.city)) return pc4DocBad("environment.weather.city");
  if (typeof w.consent !== "boolean" || typeof w.chatContextConsent !== "boolean") return pc4DocBad("environment.weather");
  if (hasWxEnabled && typeof w.enabled !== "boolean") return pc4DocBad("environment.weather.enabled");
  if (w.refreshMode !== "manual" && w.refreshMode !== "auto") return pc4DocBad("environment.weather.refreshMode");
  if (w.effectScope !== "off" && w.effectScope !== "local" && w.effectScope !== "window") return pc4DocBad("environment.weather.effectScope");
  /* 跨字段：fixed 模式必须给出身份；DND 起止相同无效（schema 语义由主进程补）。 */
  if (doc.chat.mode === "fixed" && (doc.chat.providerId === null || doc.chat.modelId === null)) return pc4DocBad("chat");
  if (doc.balance.sourceMode === "fixed" && doc.balance.fixedSourceKey === null) return pc4DocBad("balance");
  if (doc.quietHours.start === doc.quietHours.end) return pc4DocBad("quietHours");
  if (!pc4IsPlainObject(doc.pets)) return pc4DocBad("pets");
  const petKeys = Object.keys(doc.pets);
  if (petKeys.length > 512) return pc4DocBad("pets");
  for (let i = 0; i < petKeys.length; i++) {
    const k = petKeys[i];
    if (pc4DangerKey(k) || !pc4PetKeyValid(k)) return pc4DocBad("pets");
    if (!pc4SectionOk(doc.pets[k], PC4_PETS_FIELDS)) return pc4DocBad("pets." + k);
  }
  return { ok: true };
}

/* ---------- patch 白名单与归一 ---------- */

const PC4_PATCH_PATHS = {
  "companion.idleMode": pc4TEnum(["off", "normal", "lively", "custom"]),
  "companion.customMin": pc4TInt(2, 120),
  "companion.workMode": pc4TEnum(["chatty", "quiet", "status", "animation", "off"]),
  "companion.memeMode": pc4TEnum(["enabled", "manual", "off"]),
  "privacy.localTaskText": PC4_T_BOOL,
  "care.enabled": PC4_T_BOOL, "care.sedentary": PC4_T_BOOL, "care.stalled": PC4_T_BOOL,
  "care.returnGreeting": PC4_T_BOOL, "care.lateNight": PC4_T_BOOL,
  "quietHours.enabled": PC4_T_BOOL, "quietHours.start": pc4TPattern(PC4_HM_RE), "quietHours.end": pc4TPattern(PC4_HM_RE),
  "sleep.autoDoze": PC4_T_BOOL, "sleep.dreamMode": pc4TEnum(["off", "normal", "low"]), "sleep.defaultPose": pc4TEnum(["random", "crouch", "prone"]),
  "appearance.placement": pc4TEnum(["composer", "free"]), "appearance.scalePercent": pc4TInt(50, 150),
  "environment.dayNight": PC4_T_BOOL,
  "environment.weather.consent": PC4_T_BOOL,
  "environment.weather.refreshMode": pc4TEnum(["manual", "auto"]),
  "environment.weather.effectScope": pc4TEnum(["off", "local", "window"]),
  "environment.weather.chatContextConsent": PC4_T_BOOL,
  "environment.weather.enabled": PC4_T_BOOL,   // v764 天气总开关
  "interaction.hoverFeedback": PC4_T_BOOL, "interaction.lookAround": PC4_T_BOOL,
  "interaction.lookRadius": pc4TInt(100, 500), "interaction.physicsPreset": pc4TEnum(["off", "steady", "bouncy", "playful"]),
  "interaction.slingshot": PC4_T_BOOL, "interaction.collide": PC4_T_BOOL,
  "interaction.freeThrow": PC4_T_BOOL, "interaction.freeGravity": PC4_T_BOOL,
  "chat.mode": pc4TEnum(["local", "follow", "fixed"]),
  "chat.providerId": pc4TStrNull(120), "chat.modelId": pc4TStrNull(200),
  "chat.historyRounds": pc4TInt(0, 20), "chat.outputLimit": pc4TInt(64, 1024), "chat.dailyLimit": pc4TInt(0, 500),
  "roster.primaryPetKey": PC4_T_PETKEY_OR_NULL, "roster.enabledKeys": PC4_T_PETKEY_ARRAY,
  "balance.enabled": PC4_T_BOOL, "balance.sourceMode": pc4TEnum(["follow", "fixed"]),
  "balance.fixedSourceKey": pc4TStrNull(120), "balance.lowThreshold": pc4TInt(1, 95), "balance.cooldownMin": pc4TInt(5, 240),
  "notifications.enabled": PC4_T_BOOL, "notifications.whenFocused": PC4_T_BOOL,
  "notifications.completion": PC4_T_BOOL, "notifications.goal": PC4_T_BOOL, "notifications.waiting": PC4_T_BOOL,
  "notifications.error": PC4_T_BOOL, "notifications.exhausted": PC4_T_BOOL,
};

/* patch 键 → 路由：固定表精确命中；动态段——自由位置 appearance.freePositions.<petKey>（值
 * {x,y} 或 null 删）、pets.<petKey>.<field>（三叶子）、pets.<petKey> 裸路径（null 删整项）。 */
function pc4ResolvePath(key) {
  if (typeof key !== "string" || !key.length) return null;
  if (Object.prototype.hasOwnProperty.call(PC4_PATCH_PATHS, key)) {
    return { path: key, spec: PC4_PATCH_PATHS[key], zone: null, petKey: null, del: false };
  }
  let m = key.match(/^appearance\.freePositions\.(.+)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: PC4_T_POSITION_OR_NULL, zone: "positions", petKey: pk, del: false };
  }
  m = key.match(/^pets\.(.+)\.(personaPreset|personaText|sleepPose)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: PC4_PETS_FIELDS[m[2]], zone: "pets", petKey: pk, field: m[2], del: false };
  }
  m = key.match(/^pets\.(.+)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: null, zone: "pets", petKey: pk, del: true };
  }
  return null;
}

/* patch 归一：入参可为扁平 {"a.b.c": v}，也接受 ≤3 层嵌套容器（位置条目 {x,y} 视为叶子），
 * 统一归一到规范扁平路径；同一目标出现两次（嵌套与扁平混写撞路径）拒绝。返回
 * {ok:true, patch}（规范扁平对象）或 {ok:false, error:"invalid", path, invalidKeys}。 */
function pc4NormalizePatch(patch) {
  if (!pc4IsPlainObject(patch)) return { ok: false, error: "invalid", path: "patch", invalidKeys: ["patch"] };
  const flat = {};
  const seen = new Map();
  const invalid = [];
  function bad(path, reason) {
    invalid.push(path);
    if (reason && invalid.reason !== reason) invalid.reason = reason;
  }
  function leaf(path, res, v) {
    if (seen.has(path)) { bad(path, "duplicate"); return; }
    seen.set(path, true);
    flat[path] = v;
  }
  function walk(obj, prefix, depth) {
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const seg = keys[i];
      const path = prefix ? prefix + "." + seg : seg;
      const segs = path.split(".");
      let danger = false;
      for (let j = 0; j < segs.length; j++) {
        if (pc4DangerKey(segs[j])) { danger = true; break; }
      }
      if (danger) { bad(path); continue; }
      const v = obj[seg];
      const res = pc4ResolvePath(path);
      if (res && res.del) {
        if (v === null) { leaf(path, res, v); continue; }
        /* pets 裸路径给对象 = 嵌套容器，继续下行到叶子（与 environment 三层嵌套同规）。 */
        if (pc4IsPlainObject(v) && depth < 3) { walk(v, path, depth + 1); continue; }
        bad(path); continue;
      }
      if (res) {
        if (!pc4CheckValue(res.spec, v)) { bad(path); continue; }
        leaf(path, res, v);
        continue;
      }
      if (pc4IsPlainObject(v) && depth < 3) { walk(v, path, depth + 1); continue; }
      bad(path);
    }
  }
  walk(patch, "", 0);
  if (invalid.length) {
    return { ok: false, error: "invalid", path: invalid[0], invalidKeys: invalid, reason: invalid.reason || undefined };
  }
  /* K1：pets 父子互斥——裸删（pets.<key>:null）与同键叶子写混写时净结果取决于 apply 的键序，
   * 一律拒绝（同一目标一次 patch 只许一个意图）。裸删/叶子写按 pc4ResolvePath 同款解析归类：
   * 宠物键自身可含「.」（PC4_PET_KEY_RE 允许 petdex-a.b 形态），按「键里有没有第二个点」的
   * 字符串启发式会把点号键的裸删误判成叶子写而漏判冲突。到 flat 为止的裸删值恒为 null
   * （非 null 对象已在 walk 下行到叶子，非对象标量已判 bad）。 */
  const delPets = {};
  const delPaths = {};
  const leafPets = [];
  const fk = Object.keys(flat);
  for (let i = 0; i < fk.length; i++) {
    const r = pc4ResolvePath(fk[i]);
    if (!r || r.zone !== "pets") continue;
    if (r.del) { delPets[r.petKey] = true; delPaths[r.petKey] = fk[i]; }
    else leafPets.push({ petKey: r.petKey, path: fk[i] });
  }
  for (let j = 0; j < leafPets.length; j++) {
    if (delPets[leafPets[j].petKey]) {
      return { ok: false, error: "invalid", path: leafPets[j].path, invalidKeys: [delPaths[leafPets[j].petKey], leafPets[j].path], reason: "conflicting-pets-path" };
    }
  }
  const keys = Object.keys(flat);
  if (!keys.length) return { ok: false, error: "invalid", path: "patch", invalidKeys: ["patch"] };
  return { ok: true, patch: flat };
}

/* 应用已归一的扁平 patch（假定已过 pc4NormalizePatch；未归一的非法键抛 invalid）。
 * 纯函数：深拷贝入参后改写，返回新 doc；revision/schemaVersion 归存储层。
 * pets 叶子补默认条目 {personaPreset:"default", personaText:"", sleepPose:"inherit"}（V1 同款）。 */
function pc4ApplyPatch(doc, patch) {
  if (!pc4IsPlainObject(patch)) throw petErr("invalid", "patch");
  const out = JSON.parse(JSON.stringify(doc === undefined ? null : doc));
  if (!pc4IsPlainObject(out)) throw petErr("invalid", "doc");
  const keys = Object.keys(patch);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const r = pc4ResolvePath(key);
    if (!r) throw petErr("invalid", key);
    const v = patch[key];
    if (r.zone === "pets") {
      if (!pc4IsPlainObject(out.pets)) out.pets = {};
      if (r.del) {
        if (v !== null) throw petErr("invalid", key);
        delete out.pets[r.petKey];
      } else {
        let entry = out.pets[r.petKey];
        if (!pc4IsPlainObject(entry)) { entry = { personaPreset: "default", personaText: "", sleepPose: "inherit" }; out.pets[r.petKey] = entry; }
        entry[r.field] = v;
      }
    } else if (r.zone === "positions") {
      if (!pc4IsPlainObject(out.appearance)) out.appearance = {};
      if (!pc4IsPlainObject(out.appearance.freePositions)) out.appearance.freePositions = {};
      if (v === null) delete out.appearance.freePositions[r.petKey];
      else out.appearance.freePositions[r.petKey] = { x: v.x, y: v.y };
    } else {
      /* 按段逐层下行（environment.weather.* 是三层路径，不能只回退一层取分区）。 */
      const segs = key.split(".");
      let sec = out;
      for (let s = 0; s < segs.length - 1; s++) {
        sec = sec ? sec[segs[s]] : undefined;
        if (!pc4IsPlainObject(sec)) throw petErr("invalid", key);
      }
      sec[segs[segs.length - 1]] = v;
    }
  }
  return out;
}

/* 渲染端视图：深拷贝 + 天气城市坐标置除（坐标只存主进程，CONTRACT_LOCK §2 实现裁决）。 */
function pc4SanitizeForRenderer(doc) {
  const out = JSON.parse(JSON.stringify(doc === undefined ? null : doc));
  if (pc4IsPlainObject(out) && pc4IsPlainObject(out.environment) &&
      pc4IsPlainObject(out.environment.weather) && pc4IsPlainObject(out.environment.weather.city)) {
    delete out.environment.weather.city.latitude;
    delete out.environment.weather.city.longitude;
  }
  return out;
}

/* V2 能力表（pc4-get 回执用）：依赖缺席一律显式 false，不静默假真。 */
function pc4Caps(parts) {
  const p = parts || {};
  return {
    protocol: 2,
    schemaVersion: PC4_SCHEMA_VERSION,
    focusTracked: !!p.focusTracked,
    grants: !!p.focusTracked,
    sleepSync: true,
    eventIngest: true,
  };
}
