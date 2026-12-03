/* ZCode Pet v2 · 受信动画扩展分片（specs/smart-pet-animations.md §2/§8；Pet 3.0 · H）。
 *
 * 职责：pet-animations.json（schemaVersion 1）的严格校验、哈希钉死加载、
 * `pet-lib-anim-list` 分发回执（extensions + caps）与 `pet-lib-get-asset` 扩展图集前置路由
 * （petAnimExtRoutePre，复用 06 的 chunk/chunk-end 协议，经 petAnimExtSetIo 注入 io）。
 * 扩展素材字节内嵌于 15-anim-ext-asset.cjs（07 同款构建期常量，typeof 守卫引用）；不开放第三方
 * 扩展 ZIP，标准 V1/V2 合同不放宽。与包指纹绑定（requirePackage.sha256）：同键换包后旧扩展一律拒绝。
 *
 * 边界：零依赖零网络零磁盘（不读包库、不解码图集——图集逐帧 QA 由 scripts/pet_atlas_qa.py --ext
 * 离线复核）；顶层只声明 const/function（interfaces §0.3），module.exports 仍只在 06-service 末尾；
 * G 的扩展分发器在 PET_LIB_REQ_KEYS 查表前先查 PET_ANIM_REQ_KEYS 并转 petAnimExtHandle，
 * handle() 的 get-asset 分支前先试 petAnimExtRoutePre。无 15 分片（分片子集测试）时优雅降级为
 * 「无扩展」：caps 如实报 supported:false + reason:"no-licensed-assets"。 */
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
/* 受信内置扩展素材：字节内嵌于 15-anim-ext-asset.cjs（07 同款形态，构建期常量，绝不接受运行期传入）。
 * 本分片经 typeof 守卫引用（分片子集加载时优雅降级为「无扩展」）；字节完整性由加载时
 * SHA-256 钉死（sidecar + 图集双层），与内置整包指纹绑定（同键换包不套用旧扩展）。 */

let PET_ANIM_EXT_SIDECAR_MEMO = null;   // sidecar 校验结果 memo（字节恒定，永不替换引用语义）
let PET_ANIM_EXT_ASSET_MEMO = null;      // 图集字节 memo {petKey,sha256,bytes,mime}
let PET_ANIM_EXT_IO = null;              // 分发 io（deliverOk/pushMsg/protocol/chunkBytes），由工厂装配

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
 * 无失败分支：内置扩展恒只读，坏条目跳过计数，不把错误细节外泄给渲染端。 */
function petAnimExtEmbeddedRaw() {
  if (typeof PET_ANIM_EXT_SIDECAR_JSON !== "string" || !PET_ANIM_EXT_SIDECAR_JSON.length) return null;
  return {
    json: PET_ANIM_EXT_SIDECAR_JSON,
    b64: typeof PET_ANIM_EXT_ASSET_B64 === "string" ? PET_ANIM_EXT_ASSET_B64 : null,
    atlasSha256: typeof PET_ANIM_EXT_ASSET_SHA256 === "string" ? PET_ANIM_EXT_ASSET_SHA256 : null,
    sidecarSha256: typeof PET_ANIM_EXT_SIDECAR_SHA256 === "string" ? PET_ANIM_EXT_SIDECAR_SHA256 : null,
    packageSha256: typeof PET_ANIM_EXT_PACKAGE_SHA256 === "string" ? PET_ANIM_EXT_PACKAGE_SHA256 : null,
    petKey: typeof PET_ANIM_EXT_PETKEY === "string" ? PET_ANIM_EXT_PETKEY : null
  };
}

function petAnimExtSidecar() {
  if (PET_ANIM_EXT_SIDECAR_MEMO) return PET_ANIM_EXT_SIDECAR_MEMO;
  const raw = petAnimExtEmbeddedRaw();
  if (!raw || !raw.petKey) {
    PET_ANIM_EXT_SIDECAR_MEMO = { ok: false, error: "absent" };
    return PET_ANIM_EXT_SIDECAR_MEMO;
  }
  PET_ANIM_EXT_SIDECAR_MEMO = petAnimExtLoad(raw.json, {
    petKey: raw.petKey,
    packageSha256: raw.packageSha256,
    sidecarSha256: raw.sidecarSha256
  });
  return PET_ANIM_EXT_SIDECAR_MEMO;
}

function petAnimList() {
  const extensions = [];
  let skipped = 0;
  const sc = petAnimExtSidecar();
  if (sc && sc.ok) {
    const atlas = sc.ext.atlas;
    const framesMap = { };
    const actions = sc.ext.actions;
    for (const id of sc.ext.actionsList) {
      if (actions[id] && actions[id].frames) framesMap[id] = actions[id].frames;
    }
    extensions.push({
      petKey: sc.ext.petKey,
      schemaVersion: sc.ext.schemaVersion,
      actions: sc.ext.actionsList,
      actionFrames: framesMap,
      sleepSets: sc.ext.sleepSets,
      /* animations 映射（specs/smart-pet-animations.md §8.2：events 九相位 / balance 六档 / sleep 两套 /
       * click·impact·whisper·weather 池）随列表下发——渲染端 resolve 据此把语义动作翻译成专属动作 id。
       * 不下发则 23 个专属动作只有睡姿段可达（语义 id 永远对不上 actions 表，集成期实证）。 */
      animations: sc.ext.animations,
      atlas: {
        path: atlas.path, sha256: atlas.sha256, width: atlas.width, height: atlas.height,
        cellWidth: atlas.cellWidth, cellHeight: atlas.cellHeight, cols: atlas.cols, rows: atlas.rows
      }
    });
  } else if (sc && sc.error && sc.error !== "absent") {
    skipped++;
  }
  const supported = extensions.length > 0;
  const caps = supported
    ? { supported: true }
    : { supported: false, reason: "no-licensed-assets" };
  return { ok: true, protocol: 1, extensions: extensions, caps: caps, skipped: skipped };
}

/* 内置扩展图集字节（pet-lib-get-asset 路由用）：sha 双层核对，解码失败/哈希不符一律 null。 */
function petAnimExtAsset() {
  if (PET_ANIM_EXT_ASSET_MEMO) return PET_ANIM_EXT_ASSET_MEMO;
  const sc = petAnimExtSidecar();
  if (!sc || !sc.ok) return null;
  const raw = petAnimExtEmbeddedRaw();
  if (!raw || !raw.b64) return null;
  let bytes = null;
  try {
    bytes = Buffer.from(raw.b64, "base64");
  } catch (e) {
    return null;
  }
  let sha = "";
  try {
    sha = require("crypto").createHash("sha256").update(bytes).digest("hex");
  } catch (e) {
    return null;
  }
  if (sha !== sc.ext.atlas.sha256 || (raw.atlasSha256 && raw.atlasSha256 !== sha)) return null;
  PET_ANIM_EXT_ASSET_MEMO = {
    petKey: sc.ext.petKey,
    sha256: sha,
    bytes: bytes,
    mime: /\.png$/i.test(String(sc.ext.atlas.path)) ? "image/png" : "image/webp"
  };
  return PET_ANIM_EXT_ASSET_MEMO;
}

/* 装配分发 io（G/主 Agent 在 createPetLibrary 内调用；deliverOk/pushMsg 在 06 工厂闭包内，
 * 扩展分片拿不到引用，只能经此注入）。传 null/缺 push 即视为未装配。 */
function petAnimExtSetIo(io) {
  PET_ANIM_EXT_IO = io && typeof io.pushMsg === "function" && typeof io.deliverOk === "function" ? io : null;
}

/* pet-lib-get-asset 前置路由：req.key/req.sha256 精确命中内置扩展图集时复用 06 的分块送块协议
 * （回执 {ok,protocol,kind:"atlas",mime,sha256,bytes,chunkBytes,chunks} + chunk/chunk-end 帧），
 * 返回 true 表示已处理；其它情况返回 false 让原 handleGetAsset 继续。任何错误静默降级。 */
function petAnimExtRoutePre(action, req, wc) {
  if (action !== "pet-lib-get-asset" || !PET_ANIM_EXT_IO) return false;
  if (!req || typeof req.key !== "string" || typeof req.sha256 !== "string") return false;
  const asset = petAnimExtAsset();
  if (!asset || req.key !== asset.petKey || req.sha256 !== asset.sha256) return false;
  const io = PET_ANIM_EXT_IO;
  const chunkBytes = typeof io.chunkBytes === "number" && io.chunkBytes > 0 ? io.chunkBytes : 262144;
  const chunks = Math.ceil(asset.bytes.length / chunkBytes);
  io.deliverOk(wc, req.requestId, {
    ok: true, protocol: io.protocol, key: asset.petKey, kind: "atlas", mime: asset.mime,
    sha256: asset.sha256, bytes: asset.bytes.length, chunkBytes: chunkBytes, chunks: chunks
  }).then(function () {
    let seq = 0;
    function next() {
      if (seq >= chunks) {
        return io.pushMsg(wc, { protocol: io.protocol, kind: "chunk-end", key: asset.petKey, sha256: asset.sha256, bytes: asset.bytes.length });
      }
      const off = seq * chunkBytes;
      const b64 = asset.bytes.slice(off, off + chunkBytes).toString("base64");
      const cur = seq;
      seq++;
      return io.pushMsg(wc, { protocol: io.protocol, kind: "chunk", key: asset.petKey, sha256: asset.sha256, seq: cur, total: chunks, b64: b64 }).then(function (ok) {
        if (ok === false) return false;
        return next();
      });
    }
    return next();
  }).catch(function () { });
  return true;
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
