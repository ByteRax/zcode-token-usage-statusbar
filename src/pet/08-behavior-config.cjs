/* ---------------------------------------------------------------------------
 * 08-behavior-config.cjs（G）——行为配置 sidecar 纯逻辑（smart-pet-config.md（git 历史） §1/§2，
 * 冻结接口 §4）：默认值（冻结值一字不差）、允许路径表 PET_BHV_PATHS（扁平点路径→类型/枚举/范围）、
 * petBhvValidateDoc（严格存量校验）、petBhvNormalizePatch（点路径逐键校验，pets.<key>:null 删整项）、
 * petBhvApplyPatch（纯函数，返回新 doc）、petBhvPetKeyValid（接口 §1 冻结正则，含 native:*，
 * 与库键 isPetKey 是两套）、petBhvCaps（能力表，缺依赖一律 supported:false + restart-required）。
 * 与 05-config 的 config.json 是两个事务域：不同文件、不同锁、不同键白名单，绝不互写。
 * 顶层只声明（const/function），零副作用；错误一律 throw petErr(code, detail?)（00-parse）。
 * ------------------------------------------------------------------------- */

function petBhvDefaults() {
  return {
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
}

/* 宠物身份键（接口 §1 冻结正则，主进程与渲染端同款）：原生六宠 + mini 三只 + 库包键。 */
const PET_BHV_KEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;

function petBhvPetKeyValid(key) {
  return typeof key === "string" && PET_BHV_KEY_RE.test(key);
}

function petBhvDangerKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

/* 字符串形状：码点长度（s.length 是码点数上界，超出才展开精算）、无控制字符、
 * 拒 URL/路径形态（://、前导 / \、盘符、../ ..\）——人格/城市/来源键是数据边界，不是路径。 */
function petBhvStrOk(s, max, allowEmpty) {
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

const PET_BHV_T_BOOL = { type: "bool" };
function petBhvTInt(min, max) { return { type: "int", min: min, max: max }; }
function petBhvTEnum(list) { return { type: "enum", list: list }; }
function petBhvTStrNull(max) { return { type: "string_or_null", max: max }; }
const PET_BHV_T_PERSONA = { type: "persona" };
const PET_BHV_T_SLEEPSET = petBhvTEnum(["default", "crouch", "prone"]);

/* 允许路径表：固定路径精确命中；pets.<petKey>.persona|.sleepSetId 动态；
 * pets.<petKey> 裸路径只接受 null（删整项）。冻结接口 §4 键集，不含 schemaVersion/revision。 */
const PET_BHV_PATHS = {
  "primaryPetKey": { type: "petkey_or_null" },
  "work.enabled": PET_BHV_T_BOOL, "work.bubble": PET_BHV_T_BOOL, "work.showTaskDetails": PET_BHV_T_BOOL,
  "balance.enabled": PET_BHV_T_BOOL, "balance.sourceMode": petBhvTEnum(["follow", "fixed"]),
  "balance.fixedSourceKey": petBhvTStrNull(120),
  "balance.lowThreshold": petBhvTInt(1, 95), "balance.cooldownMin": petBhvTInt(5, 240),
  "notification.enabled": PET_BHV_T_BOOL, "notification.whenFocused": PET_BHV_T_BOOL,
  "notification.completion": PET_BHV_T_BOOL, "notification.goal": PET_BHV_T_BOOL,
  "notification.waiting": PET_BHV_T_BOOL, "notification.error": PET_BHV_T_BOOL, "notification.exhausted": PET_BHV_T_BOOL,
  "whisper.mode": petBhvTEnum(["quiet", "normal", "lively", "custom"]), "whisper.customMin": petBhvTInt(2, 120),
  "whisper.autoAI": PET_BHV_T_BOOL, "whisper.dailyMax": petBhvTInt(0, 500), "whisper.aiDream": PET_BHV_T_BOOL,
  "weather.mode": petBhvTEnum(["manual", "ip"]), "weather.city": petBhvTStrNull(80),
  "weather.lookupConsent": PET_BHV_T_BOOL, "weather.ipConsent": PET_BHV_T_BOOL, "weather.chatContextConsent": PET_BHV_T_BOOL,
  "physics.preset": petBhvTEnum(["steady", "bouncy", "playful"]),
  "physics.enabled": PET_BHV_T_BOOL, "physics.slingshot": PET_BHV_T_BOOL, "physics.collide": PET_BHV_T_BOOL,
  "physics.freeThrow": PET_BHV_T_BOOL, "physics.freeGravity": PET_BHV_T_BOOL,
  "sleep.dreamEnabled": PET_BHV_T_BOOL, "sleep.dreamMin": petBhvTInt(5, 120), "sleep.dreamMax": petBhvTInt(10, 180),
  "sleep.poseSet": petBhvTEnum(["random", "crouch", "prone"]),
  "chat.mode": petBhvTEnum(["follow", "fixed"]), "chat.providerId": petBhvTStrNull(120),
  "chat.modelId": petBhvTStrNull(200), "chat.historyRounds": petBhvTInt(0, 20), "chat.outputLimit": petBhvTInt(64, 1024),
};
const PET_BHV_PETS_FIELDS = { persona: PET_BHV_T_PERSONA, sleepSetId: PET_BHV_T_SLEEPSET };

/* 单值按类型校验（枚举严格、布尔严格、整数 Number.isInteger、string_or_null 拒空串）。 */
function petBhvCheckValue(spec, v) {
  if (!spec) return false;
  if (spec.type === "bool") return typeof v === "boolean";
  if (spec.type === "int") return typeof v === "number" && Number.isInteger(v) && v >= spec.min && v <= spec.max;
  if (spec.type === "enum") return typeof v === "string" && spec.list.indexOf(v) >= 0;
  if (spec.type === "string_or_null") return v === null || petBhvStrOk(v, spec.max, true);
  if (spec.type === "petkey_or_null") return v === null || petBhvPetKeyValid(v);
  if (spec.type === "persona") return petBhvStrOk(v, 2000, true);
  return false;
}

/* patch 键 → 路由：固定表 / pets.<key>.field（贪婪匹配支持含点库键）/ pets.<key>（删除）。 */
function petBhvResolvePath(key) {
  if (typeof key !== "string" || !key.length) return null;
  if (Object.prototype.hasOwnProperty.call(PET_BHV_PATHS, key)) return { path: key, spec: PET_BHV_PATHS[key], petKey: null, del: false };
  let m = key.match(/^pets\.(.+)\.(persona|sleepSetId)$/);
  if (m) {
    const pk = m[1];
    if (!petBhvPetKeyValid(pk) || petBhvDangerKey(pk)) return null;
    return { path: key, spec: PET_BHV_PETS_FIELDS[m[2]], petKey: pk, del: false };
  }
  m = key.match(/^pets\.(.+)$/);
  if (m) {
    const pk = m[1];
    if (!petBhvPetKeyValid(pk) || petBhvDangerKey(pk)) return null;
    return { path: key, spec: null, petKey: pk, del: true };
  }
  return null;
}

/* patch 归一：返回 {ok:true, ops:[…]} 或 {ok:false, invalidKeys:[…]}。只校验，不碰磁盘。 */
function petBhvNormalizePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, invalidKeys: ["patch"] };
  const keys = Object.keys(patch);
  const ops = [];
  const invalid = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const seg = k.split(".");
    let dangerous = false;
    for (let j = 0; j < seg.length; j++) {
      if (petBhvDangerKey(seg[j])) { dangerous = true; break; }
    }
    const r = dangerous ? null : petBhvResolvePath(k);
    const v = patch[k];
    if (!r || (r.del ? v !== null : !petBhvCheckValue(r.spec, v))) { invalid.push(k); continue; }
    ops.push({ path: k, petKey: r.petKey, del: r.del, value: v });
  }
  if (invalid.length) return { ok: false, invalidKeys: invalid };
  return { ok: true, ops: ops };
}

/* 应用 patch（假定已经 petBhvNormalizePatch 校验；未校验的非法键抛 invalid）。
 * 纯函数：深拷贝入参后改写，返回新 doc；revision/schemaVersion 不在这里碰（归存储层）。 */
function petBhvApplyPatch(doc, patch) {
  const norm = petBhvNormalizePatch(patch);
  if (!norm.ok) throw petErr("invalid", norm.invalidKeys.join(","));
  const out = JSON.parse(JSON.stringify(doc === undefined ? null : doc));
  if (!out || typeof out !== "object" || Array.isArray(out)) throw petErr("invalid", "doc");
  if (!out.pets || typeof out.pets !== "object" || Array.isArray(out.pets)) out.pets = {};
  for (let i = 0; i < norm.ops.length; i++) {
    const op = norm.ops[i];
    if (op.del) {
      delete out.pets[op.petKey];
    } else if (op.petKey !== null) {
      let entry = out.pets[op.petKey];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) { entry = { persona: "", sleepSetId: "default" }; out.pets[op.petKey] = entry; }
      if (op.path.slice(-8) === ".persona") entry.persona = op.value;
      else entry.sleepSetId = op.value;
    } else if (op.path === "primaryPetKey") {
      out.primaryPetKey = op.value;
    } else {
      const dot = op.path.indexOf(".");
      out[op.path.slice(0, dot)][op.path.slice(dot + 1)] = op.value;
    }
  }
  return out;
}

/* 分区键集与值全检（键恰为 spec 子键、无危险键、值过 petBhvCheckValue）。 */
function petBhvSectionOk(sec, spec) {
  if (!sec || typeof sec !== "object" || Array.isArray(sec)) return false;
  const keys = Object.keys(sec);
  if (keys.length !== Object.keys(spec).length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (petBhvDangerKey(k) || !Object.prototype.hasOwnProperty.call(spec, k)) return false;
    if (!petBhvCheckValue(spec[k], sec[k])) return false;
  }
  return true;
}

/* 严格存量校验（fail-closed，不做前向兼容的宽容读）：顶层键集恰为 12 键、
 * 分区键集恰为其子键、pets ≤64 键且键全过冻结正则、跨字段 dreamMax > dreamMin。 */
function petBhvValidateDoc(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return false;
  if (doc.schemaVersion !== 1) return false;
  if (typeof doc.revision !== "number" || !Number.isInteger(doc.revision) || doc.revision < 0) return false;
  if (!(doc.primaryPetKey === null || petBhvPetKeyValid(doc.primaryPetKey))) return false;
  const top = Object.keys(doc);
  const want = ["schemaVersion", "revision", "primaryPetKey", "work", "balance", "notification",
    "whisper", "weather", "physics", "sleep", "chat", "pets"];
  if (top.length !== want.length) return false;
  for (let i = 0; i < top.length; i++) {
    if (petBhvDangerKey(top[i]) || want.indexOf(top[i]) < 0) return false;
  }
  for (let i = 0; i < want.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(doc, want[i])) return false;
  }
  if (!petBhvSectionOk(doc.work, { enabled: PET_BHV_T_BOOL, bubble: PET_BHV_T_BOOL, showTaskDetails: PET_BHV_T_BOOL })) return false;
  if (!petBhvSectionOk(doc.balance, {
    enabled: PET_BHV_T_BOOL, sourceMode: petBhvTEnum(["follow", "fixed"]), fixedSourceKey: petBhvTStrNull(120),
    lowThreshold: petBhvTInt(1, 95), cooldownMin: petBhvTInt(5, 240),
  })) return false;
  if (!petBhvSectionOk(doc.notification, {
    enabled: PET_BHV_T_BOOL, whenFocused: PET_BHV_T_BOOL, completion: PET_BHV_T_BOOL, goal: PET_BHV_T_BOOL,
    waiting: PET_BHV_T_BOOL, error: PET_BHV_T_BOOL, exhausted: PET_BHV_T_BOOL,
  })) return false;
  if (!petBhvSectionOk(doc.whisper, {
    mode: petBhvTEnum(["quiet", "normal", "lively", "custom"]), customMin: petBhvTInt(2, 120),
    autoAI: PET_BHV_T_BOOL, dailyMax: petBhvTInt(0, 500), aiDream: PET_BHV_T_BOOL,
  })) return false;
  if (!petBhvSectionOk(doc.weather, {
    mode: petBhvTEnum(["manual", "ip"]), city: petBhvTStrNull(80),
    lookupConsent: PET_BHV_T_BOOL, ipConsent: PET_BHV_T_BOOL, chatContextConsent: PET_BHV_T_BOOL,
  })) return false;
  if (!petBhvSectionOk(doc.physics, {
    preset: petBhvTEnum(["steady", "bouncy", "playful"]), enabled: PET_BHV_T_BOOL, slingshot: PET_BHV_T_BOOL,
    collide: PET_BHV_T_BOOL, freeThrow: PET_BHV_T_BOOL, freeGravity: PET_BHV_T_BOOL,
  })) return false;
  if (!petBhvSectionOk(doc.sleep, {
    dreamEnabled: PET_BHV_T_BOOL, dreamMin: petBhvTInt(5, 120), dreamMax: petBhvTInt(10, 180),
    poseSet: petBhvTEnum(["random", "crouch", "prone"]),
  })) return false;
  if (doc.sleep.dreamMax <= doc.sleep.dreamMin) return false;
  if (!petBhvSectionOk(doc.chat, {
    mode: petBhvTEnum(["follow", "fixed"]), providerId: petBhvTStrNull(120), modelId: petBhvTStrNull(200),
    historyRounds: petBhvTInt(0, 20), outputLimit: petBhvTInt(64, 1024),
  })) return false;
  if (!doc.pets || typeof doc.pets !== "object" || Array.isArray(doc.pets)) return false;
  const petKeys = Object.keys(doc.pets);
  if (petKeys.length > 64) return false;
  for (let i = 0; i < petKeys.length; i++) {
    const k = petKeys[i];
    if (petBhvDangerKey(k) || !petBhvPetKeyValid(k)) return false;
    const entry = doc.pets[k];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const ek = Object.keys(entry);
    if (ek.length !== 2) return false;
    for (let j = 0; j < ek.length; j++) {
      const f = ek[j];
      if (petBhvDangerKey(f) || !Object.prototype.hasOwnProperty.call(PET_BHV_PETS_FIELDS, f)) return false;
      if (!petBhvCheckValue(PET_BHV_PETS_FIELDS[f], entry[f])) return false;
    }
  }
  return true;
}

/* 能力表构造（接口 §2）。parts 缺席的依赖一律 supported:false + reason:"restart-required"，
 * UI 据此显示「需完全重启后可用」。env/sleepSync 是本模块自足能力，恒 true。 */
function petBhvCaps(parts) {
  const p = parts || {};
  const caps = {
    protocol: 1,
    notify: { supported: !!p.notifySupported },
    env: { supported: true },
    chat: { supported: !!p.chatSupported },
    chatModels: !!p.chatModels,
    sleepSync: true,
    extensions: !!p.extensions,
    eventSource: p.eventSource === "db-observer" ? "db-observer" : "none",
  };
  if (!caps.notify.supported) caps.notify.reason = "restart-required";
  if (!caps.chat.supported) caps.chat.reason = "restart-required";
  return caps;
}
