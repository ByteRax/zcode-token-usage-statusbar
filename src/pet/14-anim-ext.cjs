/* ZCode Pet v2 · 受信动画扩展分片（specs/smart-pet-animations.md §2；Pet 3.0 · H）。
 *
 * 职责：pet-animations.json（schemaVersion 1）的严格校验、哈希钉死加载、
 * `pet-lib-anim-list` 分发回执（extensions + caps）。只接受项目自带、哈希钉死的内置 sidecar
 * 常量表（PET_ANIM_BUILTIN_SIDECARS）；不开放第三方扩展 ZIP，标准 V1/V2 合同不放宽。
 * 与包指纹绑定（requirePackage.sha256）：同键换包后旧扩展一律拒绝。
 *
 * 边界：零依赖零网络零磁盘（不读包库、不解码图集——图集逐帧 QA 由 scripts/pet_atlas_qa.py --ext
 * 离线复核）；顶层只声明 const/function（interfaces §0.3），module.exports 仍只在 06-service 末尾；
 * G 的扩展分发器在 PET_LIB_REQ_KEYS 查表前先查 PET_ANIM_REQ_KEYS 并转 petAnimExtHandle。
 * 本期没有可分发的智谱娘扩展素材（衍生授权无可核实证据）：内置表为空，caps 如实报
 * supported:false + reason:"no-licensed-assets"，机制照常可测。 */
'use strict';

const PET_ANIM_EXT_SCHEMA_VERSION = 1;
const PET_ANIM_EXT_PETKEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
const PET_ANIM_EXT_ACTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const PET_ANIM_EXT_ASSET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|webp)$/;
const PET_ANIM_EXT_HEX64_RE = /^[0-9a-f]{64}$/;
const PET_ANIM_EXT_STD_ROWS = ["idle", "running", "running-left", "running-right", "waving", "jumping", "failed", "waiting", "review"];
const PET_ANIM_EXT_EVENT_KEYS = ["thinking", "typing", "building", "compacting", "subagent", "result", "waiting", "success", "error"];
const PET_ANIM_EXT_MAX_ACTIONS = 64;
const PET_ANIM_EXT_MAX_FRAMES_PER_ACTION = 32;
const PET_ANIM_EXT_MAX_TOTAL_FRAMES = 512;
const PET_ANIM_EXT_MIN_FRAME_MS = 40;
const PET_ANIM_EXT_MAX_FRAME_MS = 2000;
const PET_ANIM_EXT_MAX_DECODE_BYTES = 32 * 1024 * 1024;
const PET_ANIM_EXT_MAX_JSON_BYTES = 64 * 1024;
/* 本期无受信内置扩展素材；后续补素材时按 { petKey, raw(UTF-8 文本), sidecarSha256, packageSha256 }
 * 登记，恒为构建期常量、绝不接受运行期传入。 */
const PET_ANIM_BUILTIN_SIDECARS = [];

/* 主进程分发挂钩（G 分发器消费）：键集与动作名，形状同 06-service 的 PET_LIB_REQ_KEYS。 */
const PET_ANIM_REQ_KEYS = {
  "pet-lib-anim-list": ["action", "requestId"]
};
const PET_ANIM_ACTIONS = ["pet-lib-anim-list"];

function petAnimExtFail(error, detail) {
  return { ok: false, error: error, detail: detail === undefined ? undefined : String(detail).slice(0, 120) };
}

function petAnimExtIsBadInt(v, lo, hi) {
  return typeof v !== "number" || !isFinite(v) || Math.floor(v) !== v || v < lo || v > hi;
}

/* 纯校验器：obj 是已解析对象，manifest = { petKey, packageSha256, sidecarSha256? }。
 * 返回 { ok:true, ext } 或 { ok:false, error, detail? }；fail-closed，绝不部分采用。 */
function petAnimExtValidate(obj, manifest) {
  if (!manifest || typeof manifest !== "object") return petAnimExtFail("anim_bad_json", "manifest");
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return petAnimExtFail("anim_bad_json", "not-object");
  for (const key of Object.keys(obj)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    if (["schemaVersion", "petKey", "requirePackage", "atlas", "actions", "animations"].indexOf(key) < 0) {
      return petAnimExtFail("anim_unknown_key", key);
    }
  }
  if (obj.schemaVersion !== PET_ANIM_EXT_SCHEMA_VERSION) return petAnimExtFail("anim_schema_version", obj.schemaVersion);
  if (typeof obj.petKey !== "string" || !PET_ANIM_EXT_PETKEY_RE.test(obj.petKey)) return petAnimExtFail("anim_bad_pet_key", obj.petKey);
  if (manifest.petKey !== undefined && obj.petKey !== manifest.petKey) return petAnimExtFail("anim_package_mismatch", obj.petKey);
  const req = obj.requirePackage;
  if (!req || typeof req !== "object" || Array.isArray(req)) return petAnimExtFail("anim_unknown_key", "requirePackage");
  for (const key of Object.keys(req)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
  }
  if (Object.keys(req).length !== 1 || !PET_ANIM_EXT_HEX64_RE.test(String(req.sha256))) {
    return petAnimExtFail("anim_unknown_key", "requirePackage.sha256");
  }
  if (manifest.packageSha256 !== undefined && req.sha256 !== manifest.packageSha256) {
    return petAnimExtFail("anim_package_mismatch", "requirePackage.sha256");
  }
  const atlas = obj.atlas;
  if (!atlas || typeof atlas !== "object" || Array.isArray(atlas)) return petAnimExtFail("anim_bad_atlas");
  for (const key of Object.keys(atlas)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
  }
  const atlasKeys = ["path", "sha256", "width", "height", "cellWidth", "cellHeight", "cols", "rows"];
  if (Object.keys(atlas).length !== atlasKeys.length) return petAnimExtFail("anim_unknown_key", "atlas");
  for (const key of atlasKeys) {
    if (!(key in atlas)) return petAnimExtFail("anim_unknown_key", "atlas." + key);
  }
  if (typeof atlas.path !== "string" || !PET_ANIM_EXT_ASSET_RE.test(atlas.path)) {
    return petAnimExtFail("anim_bad_asset_path", atlas.path);
  }
  if (!PET_ANIM_EXT_HEX64_RE.test(String(atlas.sha256))) return petAnimExtFail("anim_bad_atlas", "sha256");
  for (const key of ["width", "height", "cellWidth", "cellHeight", "cols", "rows"]) {
    if (petAnimExtIsBadInt(atlas[key], 1, 100000)) return petAnimExtFail("anim_bad_atlas", key);
  }
  if (atlas.cols * atlas.cellWidth !== atlas.width || atlas.rows * atlas.cellHeight !== atlas.height) {
    return petAnimExtFail("anim_bad_atlas", "geometry");
  }
  if (atlas.width * atlas.height * 4 > PET_ANIM_EXT_MAX_DECODE_BYTES) {
    return petAnimExtFail("anim_budget_exceeded", atlas.width * atlas.height * 4);
  }
  const actions = obj.actions;
  if (!actions || typeof actions !== "object" || Array.isArray(actions)) return petAnimExtFail("anim_bad_actions");
  const actionIds = Object.keys(actions);
  if (!actionIds.length || actionIds.length > PET_ANIM_EXT_MAX_ACTIONS) return petAnimExtFail("anim_bad_actions", actionIds.length);
  for (const key of actionIds) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    if (!PET_ANIM_EXT_ACTION_ID_RE.test(key)) return petAnimExtFail("anim_bad_actions", key);
    if (PET_ANIM_EXT_STD_ROWS.indexOf(key) >= 0) return petAnimExtFail("anim_bad_actions", "standard-row:" + key);
  }
  let totalFrames = 0;
  for (const id of actionIds) {
    const body = actions[id];
    if (!body || typeof body !== "object" || Array.isArray(body)) return petAnimExtFail("anim_bad_actions", id);
    for (const key of Object.keys(body)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    }
    if (Object.keys(body).length !== 1 || !(body.frames instanceof Array) || !body.frames.length) {
      return petAnimExtFail("anim_bad_actions", id);
    }
    if (body.frames.length > PET_ANIM_EXT_MAX_FRAMES_PER_ACTION) {
      return petAnimExtFail("anim_too_many_frames", id + ":" + body.frames.length);
    }
    totalFrames += body.frames.length;
    if (totalFrames > PET_ANIM_EXT_MAX_TOTAL_FRAMES) return petAnimExtFail("anim_budget_exceeded", totalFrames);
    for (const fr of body.frames) {
      if (!(fr instanceof Array) || fr.length !== 3) return petAnimExtFail("anim_bad_actions", id + ":frame");
      if (petAnimExtIsBadInt(fr[0], 0, atlas.rows - 1) || petAnimExtIsBadInt(fr[1], 0, atlas.cols - 1)) {
        return petAnimExtFail("anim_cell_out_of_range", id + ":[[" + fr[0] + "," + fr[1] + "]]");
      }
      if (petAnimExtIsBadInt(fr[2], PET_ANIM_EXT_MIN_FRAME_MS, PET_ANIM_EXT_MAX_FRAME_MS)) {
        return petAnimExtFail("anim_frame_ms", id + ":" + fr[2]);
      }
    }
  }
  const anims = obj.animations;
  if (!anims || typeof anims !== "object" || Array.isArray(anims)) return petAnimExtFail("anim_unknown_key", "animations");
  const animKeys = Object.keys(anims);
  for (const key of animKeys) {
    if (["sleep", "balance", "events", "click", "impact", "whisper", "weather"].indexOf(key) < 0) {
      return petAnimExtFail("anim_unknown_key", "animations." + key);
    }
  }
  const checkRef = (id, where) => {
    if (typeof id !== "string" || !(id in actions)) return petAnimExtFail("anim_unknown_action", where + ":" + id);
    return null;
  };
  const balance = anims.balance;
  if (!(balance instanceof Array) || balance.length !== 6 || balance.some((id) => checkRef(id, "balance"))) {
    return petAnimExtFail("anim_bad_balance");
  }
  const events = anims.events;
  if (!events || typeof events !== "object" || Array.isArray(events)) return petAnimExtFail("anim_bad_events");
  const eventKeys = Object.keys(events);
  if (eventKeys.length !== PET_ANIM_EXT_EVENT_KEYS.length) return petAnimExtFail("anim_bad_events");
  for (const key of eventKeys) {
    if (PET_ANIM_EXT_EVENT_KEYS.indexOf(key) < 0) return petAnimExtFail("anim_bad_events", key);
    const bad = checkRef(events[key], "events." + key);
    if (bad) return bad;
  }
  const sleep = anims.sleep;
  const sleepSets = [];
  if (!(sleep instanceof Array) || sleep.length < 1 || sleep.length > 4) return petAnimExtFail("anim_bad_sleep");
  for (const set of sleep) {
    if (!set || typeof set !== "object" || Array.isArray(set)) return petAnimExtFail("anim_bad_sleep");
    for (const key of Object.keys(set)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    }
    if (Object.keys(set).length !== 4 || !PET_ANIM_EXT_ACTION_ID_RE.test(String(set.id))) {
      return petAnimExtFail("anim_bad_sleep", set.id);
    }
    const loop = set.loop;
    if (!(loop instanceof Array) || !loop.length || loop.length > 8) return petAnimExtFail("anim_bad_sleep", set.id + ":loop");
    const start = set.start === undefined ? [] : set.start;
    const end = set.end === undefined ? [] : set.end;
    if (!(start instanceof Array) || !(end instanceof Array) || start.length > 8 || end.length > 8) {
      return petAnimExtFail("anim_bad_sleep", set.id);
    }
    for (const ref of loop.concat(start, end)) {
      const bad = checkRef(ref, "sleep." + set.id);
      if (bad) return bad;
    }
    sleepSets.push(set.id);
  }
  for (const pool of ["click", "impact", "whisper", "weather"]) {
    const pv = anims[pool];
    if (pv === undefined) continue;
    if (!(pv instanceof Array) || pv.length < 1 || pv.length > 8) return petAnimExtFail("anim_bad_pool", pool);
    for (const ref of pv) {
      const bad = checkRef(ref, pool);
      if (bad) return bad;
    }
  }
  return {
    ok: true,
    ext: {
      petKey: obj.petKey,
      schemaVersion: PET_ANIM_EXT_SCHEMA_VERSION,
      actionsList: actionIds.slice().sort(),
      sleepSets: sleepSets,
      atlas: atlas,
      actions: actions,
      animations: anims
    }
  };
}

/* 加载：严格 JSON（复用 00-parse 的 parsePetJson——重复键/原型键/NaN 文法级拒绝）
 * + sidecar sha256 钉死 + 校验。rawText 是 UTF-8 文本。 */
function petAnimExtLoad(rawText, manifest) {
  if (typeof rawText !== "string" || !rawText.length) return petAnimExtFail("anim_bad_json", "empty");
  if (Buffer.byteLength(rawText, "utf8") > PET_ANIM_EXT_MAX_JSON_BYTES) return petAnimExtFail("anim_bad_json", "too-large");
  let obj;
  try {
    obj = parsePetJson(rawText);
  } catch (e) {
    return petAnimExtFail("anim_bad_json", (e && e.code) || "parse");
  }
  if (manifest && manifest.sidecarSha256 !== undefined) {
    let digest = "";
    try {
      digest = require("crypto").createHash("sha256").update(rawText, "utf8").digest("hex");
    } catch (e) {
      return petAnimExtFail("anim_bad_json", "hash");
    }
    if (digest !== manifest.sidecarSha256) return petAnimExtFail("anim_sidecar_hash", digest);
  }
  return petAnimExtValidate(obj, manifest);
}

/* pet-lib-anim-list 的分发处理（G 挂钩转调）。req 已按 PET_ANIM_REQ_KEYS 白名单键校验。
 * 无失败分支：内置表恒只读，坏条目跳过计数，不把错误细节外泄给渲染端。 */
function petAnimList() {
  const extensions = [];
  let skipped = 0;
  for (const entry of PET_ANIM_BUILTIN_SIDECARS) {
    const r = petAnimExtLoad(entry.raw, {
      petKey: entry.petKey,
      packageSha256: entry.packageSha256,
      sidecarSha256: entry.sidecarSha256
    });
    if (!r.ok) { skipped++; continue; }
    extensions.push({
      petKey: r.ext.petKey,
      schemaVersion: r.ext.schemaVersion,
      actions: r.ext.actionsList,
      sleepSets: r.ext.sleepSets
    });
  }
  const supported = extensions.length > 0;
  const caps = supported
    ? { supported: true }
    : { supported: false, reason: "no-licensed-assets" };
  return { ok: true, protocol: 1, extensions: extensions, caps: caps, skipped: skipped };
}

function petAnimExtHandle(req) {
  const action = req && typeof req.action === "string" ? req.action : "";
  const allowed = Object.prototype.hasOwnProperty.call(PET_ANIM_REQ_KEYS, action) ? PET_ANIM_REQ_KEYS[action] : null;
  if (!allowed) return { ok: false, kind: "unsupported", error: "unsupported" };
  const keys = Object.keys(req || {});
  for (let i = 0; i < keys.length; i++) {
    if (allowed.indexOf(keys[i]) < 0) return { ok: false, error: "invalid" };
  }
  return petAnimList();
}

/* 生命周期收口（G 的 disposeAll 追加调用）。本期零定时器零监听，恒等空操作占位，
 * 未来扩展引入在途资源时在此释放，不改变调用契约。 */
function petAnimExtDisposeAll() {
}
