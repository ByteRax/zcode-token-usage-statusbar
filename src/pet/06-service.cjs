/* 06-service.cjs（D）——宠物素材库服务编排：协议动作、计划 token、并发闸、取消、
 * 进度与分块推送。合同 §3/§7/§8。零 Electron require：nativeImage/dialog/BrowserWindow
 * 经 deps 注入；wc 只用 wc.id；推送与回执一律经 deps.push / deps.deliver / deps.broadcast。
 * 依赖：00-parse（PET_ERR/petErr/parsePetInput/parsePetInputAs/parsePetdexScript/parsePetJson/
 * validatePetManifest/atlasVersion/petKeyOf/isPetKey/safePetId）、01-zip（petZipRead）、
 * 02-image（petImageVerify）、03-fetch（petFetchBounded/petFetchLimitBytes/PET_FETCH_LIMITS）、
 * 04-store（createPetStore）、05-config（createPetConfig）。 */

const petCrypto = require("crypto");
const petFs = require("fs");
const petPath = require("path");
const petOs = require("os");

const PET_PROTOCOL = 1;
const PET_LIB_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // v557 起 maxVisible 16（原 8）
const PET_LIB_PLAN_TTL_MS = 10 * 60 * 1000;
const PET_LIB_PROGRESS_MIN_MS = 200;
const PET_LIB_CHUNK_BYTES = 262144;
const PET_LIB_MAX_TASKS = 2;
const PET_LIB_TASKS_PER_WC = 1;
const PET_LIB_TOKENS_PER_WC = 4;     /* 计划令牌每窗/全局上限：令牌可携带本地导入缓冲（≤16MiB），不能无限囤积 */
const PET_LIB_TOKENS_MAX = 16;
const PET_LIB_PROVIDERS = ["awesome-codex-pet", "petdex", "codex-pet-share"];
/* PC4 V2 共享单例（P7 换挂）：pc4ChatService 由 10-companion-coordinator 按 typeof 探测委托
 * chat-*（13 分片工厂在装配期经 deps 适配注入，见 createPetLibraryDefault）；pc4StoreShared 是
 * 协调器与通知服务 V2 配置视图共用的唯一 store 实例（装配期创建，零 I/O；读在 peek/get）。 */
var pc4ChatService = null;
var pc4StoreShared = null;
/* G 扩展动作键表（P7 换挂后的最终键集 = 素材库 PET_LIB_REQ_KEYS + 通知 + anim 清单；V1 bhv 键
 * 已随 10-behavior-service 删除，env/weather/chat 走 pc4-* 直路由不在本表）。惰性合并：11/14
 * 分片声明各自的 PET_*_REQ_KEYS（const，拼接序在本分片之后），只有调用期 typeof 探测才安全。 */
let PET_EXT_REQ_KEYS = null;
function petExtReqKeys() {
  if (PET_EXT_REQ_KEYS === null) {
    PET_EXT_REQ_KEYS = Object.assign({},
      typeof PET_NOTIFY_REQ_KEYS !== "undefined" ? PET_NOTIFY_REQ_KEYS : {},
      typeof PET_ANIM_REQ_KEYS !== "undefined" ? PET_ANIM_REQ_KEYS : {});
  }
  return PET_EXT_REQ_KEYS;
}
function petExtHasAction(action) {
  return typeof action === "string" && Object.prototype.hasOwnProperty.call(petExtReqKeys(), action);
}
const PET_LIB_ACP_API_HOST = "api.github.com";
const PET_LIB_SHA_RE = /^[0-9a-f]{64}$/;

/* 主进程分发键集严格白名单（多余键 = invalid；action/requestId 是泵传输层字段） */
const PET_LIB_REQ_KEYS = {
  "pet-lib-list": ["action", "requestId"],
  "pet-config-get": ["action", "requestId"],
  "pet-config-set": ["action", "requestId", "expectedRevision", "patch"],
  "pet-lib-resolve": ["action", "requestId", "text", "provider"],
  "pet-lib-import-local": ["action", "requestId"],
  "pet-lib-install": ["action", "requestId", "token", "replaceApproved"],
  "pet-lib-cancel": ["action", "requestId", "taskId"],
  "pet-lib-remove": ["action", "requestId", "key", "expectedRevision"],
  "pet-lib-get-asset": ["action", "requestId", "key", "sha256"],
};

/* 错误码 → 失败信封 stage（合同 §4 分组） */
const PET_LIB_STAGE_BY_CODE = {};
["empty", "too_long", "multiline", "control_char", "second_command", "unsupported_input", "bad_id",
  "unsupported_flag", "duplicate_flag", "bad_raw_base", "mixed_refs", "unsafe_url", "unsupported_host",
  "unsupported_provider", "ambiguous_pair", "script_too_large"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "parse"; });
["network", "timeout", "http_error", "too_large", "redirect_rejected"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "fetch"; });
["bad_json", "duplicate_json_key", "proto_key", "manifest_not_object", "manifest_conflict", "manifest_bad_field",
  "unknown_manifest_key", "unsafe_sheet_path", "bad_sprite_version", "manifest_atlas_mismatch", "bad_atlas",
  "id_mismatch", "hash_mismatch", "size_mismatch", "bad_image", "animated_image", "bad_zip"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "verify"; });
["exists", "conflict", "limit", "not_found", "corrupt", "unsupported_schema", "io_error"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "store"; });

/* acp 的固定路由（合同 §8；URL 只在这里与服务层构造，渲染端永不见） */
function petLibAcpRawRoute(ref) {
  return { hosts: ["raw.githubusercontent.com"], pathRe: new RegExp("^/legeling/awesome-codex-pet/" + (ref === "main" ? "main" : String(ref)) + "/(?:install-manifest\\.json|pets/[a-z0-9][a-z0-9-]{0,127}/(?:pet\\.json|spritesheet\\.webp))$") };
}
const PET_LIB_ACP_API_ROUTE = { hosts: [PET_LIB_ACP_API_HOST], pathRe: /^\/repos\/legeling\/awesome-codex-pet\/commits\/main$/ };
const PET_LIB_ACP_API_COMMIT_URL = "https://" + PET_LIB_ACP_API_HOST + "/repos/legeling/awesome-codex-pet/commits/main";
const PET_LIB_PETDEX_SCRIPT_ROUTE = { hosts: ["petdex.dev"], pathRe: /^\/install\/[a-z0-9][a-z0-9-]{0,127}$/ };
const PET_LIB_SHARE_API_ROUTE = { hosts: ["codex-pets.net"], pathRe: /^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/share-data$/ };
const PET_LIB_SHARE_DL_ROUTE = { hosts: ["codex-pets.net"], pathRe: /^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/download$/ };
const PET_LIB_SHARE_API_BASE = "https://codex-pets.net";   // 固定常量（PROVIDERS["codex-pet-share"].apiBase 同源）
const PET_LIB_PETDEX_ASSET_ROUTE = { hosts: ["assets.petdex.dev"], pathRe: /^\// };

function petLibNewToken() { return petCrypto.randomBytes(18).toString("base64url"); }
function petLibNewTaskId() { return "t-" + petCrypto.randomBytes(9).toString("base64url"); }

/* detail 安全化：字符串清洗截 120；exists 的对象 detail 原样透传给 UI（渲染端转义展示），
 * 但进回执前经 JSON 序列化截断防超大对象。 */
function petLibSafeDetail(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
  if (typeof v === "object") {
    try { return JSON.stringify(v).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120); } catch (e) { return "[object]"; }
  }
  return String(v).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
}

function petLibEnvelope(e, fallbackStage) {
  /* 查表一律 own-property：普通对象查表会把 constructor / toString 这类继承键名当成「已知」（J-R1-MAIN-10） */
  const has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  const code = e && typeof e.code === "string" && has(PET_ERR, e.code) ? e.code : "io_error";
  const env = { ok: false, error: code };
  const stage = (has(PET_LIB_STAGE_BY_CODE, code) && PET_LIB_STAGE_BY_CODE[code]) || fallbackStage;
  if (stage) env.stage = stage;
  if (e && e.httpStatus) env.httpStatus = e.httpStatus;
  const d = petLibSafeDetail(e && e.detail);
  if (d !== undefined) env.detail = d;
  return env;
}

function petLibBasename(name) {
  const i = String(name || "").lastIndexOf("/");
  return i >= 0 ? String(name).slice(i + 1) : String(name || "");
}

/* ---------- 在线记录校验 ---------- */

/* codexpet index 记录（合同 §8）：记录自有属性逐项对账。 */
function petLibValidateAcpIndexRecord(obj, id) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object", "index");
  if (obj.schemaVersion !== 1) throw petErr("unsupported_schema", "index schemaVersion");
  if (!obj.pets || typeof obj.pets !== "object" || Array.isArray(obj.pets)) throw petErr("manifest_bad_field", "pets");
  const rec = obj.pets[id];
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) throw petErr("not_found", "index " + id);
  const need = ["petJsonSha256", "petJsonBytes", "spritesheetSha256", "spritesheetBytes", "spriteVersionNumber", "spritesheetWidth", "spritesheetHeight"];
  for (let i = 0; i < need.length; i++) {
    if (rec[need[i]] === undefined) throw petErr("manifest_bad_field", need[i]);
  }
  if (!PET_LIB_SHA_RE.test(rec.petJsonSha256) || !PET_LIB_SHA_RE.test(rec.spritesheetSha256)) throw petErr("manifest_bad_field", "sha256");
  if (!Number.isSafeInteger(rec.petJsonBytes) || rec.petJsonBytes <= 0 || rec.petJsonBytes > PET_FETCH_LIMITS.manifestBytes) throw petErr("manifest_bad_field", "petJsonBytes");
  if (!Number.isSafeInteger(rec.spritesheetBytes) || rec.spritesheetBytes <= 0 || rec.spritesheetBytes > PET_FETCH_LIMITS.atlasBytes) throw petErr("manifest_bad_field", "spritesheetBytes");
  if (rec.spriteVersionNumber !== 1 && rec.spriteVersionNumber !== 2) throw petErr("bad_sprite_version");
  return rec;
}

function petLibValidatePetdexManifest(obj, id, dims) {
  const out = validatePetManifest(obj, dims || undefined, { allowLegacyV2: false });
  if (out.id !== id) throw petErr("id_mismatch");
  return out;
}

/* 默认 head-sha 解析：GET commits/main → {sha:40hex}。测试可经 deps.resolveHeadSha 打桩。 */
function petLibResolveHeadShaDefault(fetchBounded, signal, log) {
  return fetchBounded(PET_LIB_ACP_API_COMMIT_URL, {
    route: PET_LIB_ACP_API_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
  }).then(function (res) {
    const obj = parsePetJson(res.bytes.toString("utf8"));
    const sha = obj && obj.sha;
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) throw petErr("manifest_bad_field", "head sha");
    return sha;
  });
}

/* ---------- 服务实例 ---------- */

function createPetLibrary(deps) {
  const store = deps.store;
  const config = deps.config;
  const fetchBounded = deps.fetchBounded || petFetchBounded;
  const push = deps.push || function () { return Promise.resolve(false); };
  const deliver = deps.deliver || function () { return Promise.resolve(false); };
  const broadcast = deps.broadcast || null;   // 可选：库/配置变更广播；缺省退化为只推发起窗
  const log = deps.log || function () { };
  const now = deps.now || Date.now;
  const caps = deps.caps || PET_LIB_CAPS;
  // v558 种子只在默认装配显式开启时执行；直接构造内层工厂的测试与替代装配不种子
  const nativeImage = deps.nativeImage || null;
  const dialog = deps.dialog || null;
  const BrowserWindow = deps.BrowserWindow || null;
  const resolveHeadSha = deps.resolveHeadSha || petLibResolveHeadShaDefault;
  const makeDecoder = deps.makeDecoder || petLibMakeRendererDecoder;   // WebP 真实解码：请求方可信渲染进程（见 petLibRendererDecode）
  const extHandle = deps.extHandle || null;   // G 扩展分发器（createPetLibraryDefault 装配；直接构造内层工厂不接扩展，零行为变化）
  const extDispose = deps.extDispose || null;
  const extCancelByWc = deps.extCancelByWc || null;   // G 扩展分发器的窗口级收口（F：中止该窗在途聊天）

  const tokens = new Map();   // token → entry（绑定 wcId + 计划 + TTL；单次消费）
  const tasks = new Map();    // taskId → task
  const resolves = new Map(); // 序号 → { wcId, controller }：在途 resolve，cancelByWc / disposeAll 同步中止
  let resolveSeq = 0;

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function deliverOk(wc, requestId, result) {
    return Promise.resolve().then(function () { return deliver(wc, requestId, result); }).catch(function () { });
  }

  function pushMsg(wc, msg) {
    return Promise.resolve().then(function () { return push(wc, msg); }).catch(function () { return false; });
  }

  /* H 受信动画扩展（smart-pet-animations.md（git 历史）；roles/H-integration.md §1.3）：装配送块 io——petAnimExtRoutePre
   * 复用与 handleGetAsset 逐字节同款的回执 + chunk/chunk-end 协议送内置扩展图集。分片缺席（子集夹具）时
   * typeof 守卫跳过；14 分片自带 io 不全 → 置空的降级（RoutePre 恒 false，落回原 get-asset 流程）。 */
  if (typeof petAnimExtSetIo === "function") {
    try { petAnimExtSetIo({ deliverOk: deliverOk, pushMsg: pushMsg, protocol: PET_PROTOCOL, chunkBytes: PET_LIB_CHUNK_BYTES }); } catch (e) { }
  }

  /* 有 broadcast（inject-main 装配：petPush 扇出到全部可信主窗口）→ 广播；否则只推发起窗口，
   * 发起窗口至少自己一致（status().broadcast 仍为 false，不谎报跨窗能力）。 */
  function broadcastMsg(msg, wc) {
    if (broadcast) return Promise.resolve().then(function () { return broadcast(msg); }).catch(function () { });
    return wc ? pushMsg(wc, msg) : Promise.resolve();
  }

  function libView() { return store.view(); }

  /* 广播帧严格按合同 §3 形状（state 只在 list/config-get 回执里增补，广播不带） */
  function viewFrame(st) {
    return { protocol: PET_PROTOCOL, kind: "view", revision: st.revision, packages: st.packages, totalBytes: st.totalBytes, caps: caps };
  }

  function cfgFrame(st) {
    return { protocol: PET_PROTOCOL, kind: "config", revision: st.revision, config: st.config };
  }

  /* ---------- token ---------- */

  function peekToken(token, wcId) {
    const t = tokens.get(token);
    if (!t) return { error: "token_invalid" };
    if (t.expiresAt <= now()) { tokens.delete(token); return { error: "token_expired" }; }
    if (t.wcId !== wcId) return { error: "token_invalid" };
    return { entry: t };
  }

  function consumeToken(token) { tokens.delete(token); }

  function sweepTokens() {
    const t0 = now();
    tokens.forEach(function (t, tok) { if (t.expiresAt <= t0) tokens.delete(tok); });
  }

  function evictOldestToken(wcId) {   // wcId 为 null = 全局
    let oldest = null;
    tokens.forEach(function (t, tok) {
      if (wcId !== null && t.wcId !== wcId) return;
      if (!oldest || t.expiresAt < oldest.t.expiresAt) oldest = { tok: tok, t: t };
    });
    if (oldest) tokens.delete(oldest.tok);
  }

  function issueToken(wcId, entry) {
    sweepTokens();
    let mine = 0;
    tokens.forEach(function (t) { if (t.wcId === wcId) mine++; });
    while (mine >= PET_LIB_TOKENS_PER_WC) { evictOldestToken(wcId); mine--; }   // 同窗旧计划让位（旧令牌再用 = token_invalid → 重新 resolve）
    while (tokens.size >= PET_LIB_TOKENS_MAX) evictOldestToken(null);
    const token = petLibNewToken();
    entry.wcId = wcId;
    entry.expiresAt = now() + PET_LIB_PLAN_TTL_MS;
    tokens.set(token, entry);
    return token;
  }

  /* 同键同内容 = 幂等（合同 §6）：计划携带的哈希/字节（acp index 记录或本地缓冲）与既有包逐项一致。
   * petdex 无校验和记录 → null（不能判定，按 exists 走确认）。 */
  function sameContentAs(existing, entry) {
    if (!existing || !existing.manifest || !existing.atlas) return false;
    let m = entry.manifestRecord ? { sha256: entry.manifestRecord.sha256, bytes: entry.manifestRecord.bytes } : null;
    let a = entry.atlasRecord ? { sha256: entry.atlasRecord.sha256, bytes: entry.atlasRecord.bytes } : null;
    if (entry.buffers) {
      const mb = Buffer.from(entry.buffers.manifestText, "utf8");
      m = { sha256: petCrypto.createHash("sha256").update(mb).digest("hex"), bytes: mb.length };
      a = { sha256: petCrypto.createHash("sha256").update(entry.buffers.atlasBuf).digest("hex"), bytes: entry.buffers.atlasBuf.length };
    }
    if (!m || !a) return false;
    return existing.manifest.sha256 === m.sha256 && existing.manifest.bytes === m.bytes &&
      existing.atlas.sha256 === a.sha256 && existing.atlas.bytes === a.bytes;
  }

  /* ---------- 计划构造 ---------- */

  function planFrame(entry, token) {
    const st = store.view();
    let existing = null;
    let row = null;
    if (entry.key) {
      for (let i = 0; i < st.packages.length; i++) {
        if (st.packages[i].key === entry.key) {
          row = st.packages[i];
          existing = { key: row.key, displayName: row.displayName, format: row.format };
          entry.existingRev = row.rev;
          break;
        }
      }
      if (!row) entry.existingRev = 0;   // resolve 时不存在 = 0：install 时若已被别的窗口装上（ABA）一律 conflict
    }
    const same = row ? sameContentAs(row, entry) : false;
    return {
      token: token, provider: entry.provider || null, id: entry.id || null,
      displayName: entry.displayName || null, author: entry.author || null, license: entry.license || null,
      format: entry.format || null, source: entry.source || null,
      bytes: entry.bytes || null, existing: existing,
      replaceRequested: !!existing && !same, sameContent: same, requiresProviderConfirmation: !!entry.needsConfirm,
      warnings: entry.warnings || [],
    };
  }

  /* ---------- resolve（在线 provider） ---------- */

  function resolveOnline(entry, signal, wc) {
    if (entry.provider === "awesome-codex-pet") return resolveAcp(entry, signal, wc);
    if (entry.provider === "codex-pet-share") return resolveShare(entry, signal);
    return resolvePetdex(entry, signal, wc);
  }

  function resolveAcp(entry, signal, wc) {
    let shaPromise;
    if (entry.ref === "main") {
      shaPromise = Promise.resolve().then(function () { return resolveHeadSha(fetchBounded, signal, log); });
    } else {
      shaPromise = Promise.resolve(entry.ref);   // 40hex 已由 parse 钉死
    }
    return shaPromise.then(function (sha) {
      entry.ref = sha;
      const url = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + sha + "/install-manifest.json";
      return fetchBounded(url, { route: petLibAcpRawRoute(sha), limitBytes: petFetchLimitBytes("manifest"), signal: signal });
    }).then(function (res) {
      const index = parsePetJson(res.bytes.toString("utf8"));
      const rec = petLibValidateAcpIndexRecord(index, entry.id);
      entry.manifestRecord = { sha256: rec.petJsonSha256, bytes: rec.petJsonBytes };
      entry.atlasRecord = { sha256: rec.spritesheetSha256, bytes: rec.spritesheetBytes, width: rec.spritesheetWidth, height: rec.spritesheetHeight };
      entry.format = rec.spriteVersionNumber;
      entry.bytes = { manifest: rec.petJsonBytes, atlas: rec.spritesheetBytes };
      entry.displayName = null;
      entry.author = entry.id.indexOf("--") > 0 ? entry.id.slice(entry.id.indexOf("--") + 2) : null;
      entry.license = null;
      entry.warnings = [];
      return entry;
    });
  }

  function resolvePetdex(entry, signal, wc) {
    const scriptUrl = "https://petdex.dev/install/" + entry.id;
    return fetchBounded(scriptUrl, {
      route: PET_LIB_PETDEX_SCRIPT_ROUTE, limitBytes: petFetchLimitBytes("script"), signal: signal,
    }).then(function (res) {
      const pair = parsePetdexScript(res.bytes.toString("utf8"));
      entry.manifestUrl = pair.manifestUrl;
      entry.atlasUrl = pair.imageUrl;
      const m = pair.manifestUrl.match(/\/([a-z0-9][a-z0-9-]*)\.json$/);
      return fetchBounded(pair.manifestUrl, {
        route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
        referer: PROVIDERS.petdex.assetReferer,
      }).then(function (mres) {
        const obj = parsePetJson(mres.bytes.toString("utf8"));
        const out = petLibValidatePetdexManifest(obj, entry.id, null);
        entry.manifestRecord = null;
        entry.atlasRecord = null;
        entry.format = out.spriteVersionNumber;
        entry.displayName = out.displayName;
        entry.author = null;
        entry.license = null;
        entry.manifestBytes = mres.bytes.length;
        entry.bytes = { manifest: mres.bytes.length, atlas: null };
        entry.warnings = ["no_upstream_checksum"];
        return entry;
      });
    });
  }

  /* codex-pets.net（npm codex-pets 0.3.0 实证）：share-data → {pet:{id, downloadUrl?, displayName, ...}}；
   * pet.id 必须与请求 slug 严格一致；downloadUrl 只认同站绝对 https URL 或 / 开头相对路径，
   * 缺省回 /api/pets/<id>/download。无上游校验和 → warnings=["no_upstream_checksum"]（petdex 同款）。 */
  function resolveShare(entry, signal) {
    const shareUrl = PET_LIB_SHARE_API_BASE + "/api/pets/" + entry.id + "/share-data";
    return fetchBounded(shareUrl, {
      route: PET_LIB_SHARE_API_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
    }).then(function (res) {
      const obj = parsePetJson(res.bytes.toString("utf8"));
      const pet = obj && typeof obj === "object" && !Array.isArray(obj) ? obj.pet : null;
      if (!pet || typeof pet !== "object" || typeof pet.id !== "string" || pet.id !== entry.id) throw petErr("bad_json", "pet.id");
      let dl = typeof pet.downloadUrl === "string" && pet.downloadUrl ? pet.downloadUrl : "/api/pets/" + entry.id + "/download";
      if (/^https:\/\/codex-pets\.net\//i.test(dl)) {
        let du;
        try { du = new URL(dl); } catch (e) { throw petErr("bad_json", "downloadUrl"); }
        dl = du.pathname + (du.search || "");
      } else if (dl.charCodeAt(0) !== 47) {
        throw petErr("bad_json", "downloadUrl");
      }
      if (!/^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/download$/.test(dl.split("?")[0])) throw petErr("bad_json", "downloadUrl");
      entry.manifestUrl = PET_LIB_SHARE_API_BASE + dl;
      entry.format = typeof pet.spriteVersionNumber === "number" ? pet.spriteVersionNumber : null;
      entry.displayName = typeof pet.displayName === "string" ? pet.displayName : null;
      entry.author = typeof pet.ownerName === "string" ? pet.ownerName : null;
      entry.license = null;
      entry.manifestBytes = 0;
      entry.bytes = { manifest: null, atlas: null };
      entry.warnings = ["no_upstream_checksum"];
      return entry;
    });
  }

  /* ---------- install 资产获取 ---------- */

  function makeProgressReporter(task, wc) {
    let lastAt = 0;
    return function report(phase, received, total, force) {
      task.phase = phase;
      const t = now();
      if (!force && t - lastAt < PET_LIB_PROGRESS_MIN_MS) return Promise.resolve();
      lastAt = t;
      return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "progress", taskId: task.taskId, phase: phase, received: received, total: total });
    };
  }

  function fetchWithProgress(url, routeOpts, task, wc, baseReceived, totalKnown) {
    let last = 0;
    return fetchBounded(url, {
      route: routeOpts.route, limitBytes: routeOpts.limitBytes, signal: task.controller.signal,
      referer: routeOpts.referer,
      onProgress: function (received, declared) {
        /* 只有总量已知（acp：index 记录的两文件字节数）才允许按声明长度锁定 total；
         * petdex 无字节数记录（totalExpected=null）→ total 保持 null（合同 §3：总量未知时 total:null），
         * 绝不把首文件的 Content-Length 当总量（多文件会超 100%） */
        if (task.totalKnown == null && declared && task.totalExpected > 0) {
          task.declaredSeen = (task.declaredSeen || 0) + declared;
          if (task.declaredSeen >= task.totalExpected) task.totalKnown = task.declaredSeen;
        }
        last = baseReceived + received;
        task.report("download", last, task.totalKnown != null ? task.totalKnown : (totalKnown || null));
      },
    }).then(function (res) {
      task.baseReceived = baseReceived + res.bytes.length;
      return res;
    });
  }

  function acquireOnlineAssets(entry, task, wc) {
    if (entry.provider === "codex-pet-share") {
      /* 单 ZIP 双件：pet.json + spritesheet.webp（petZipRead 复用本地导入的安全解包与成对校验） */
      task.totalKnown = null;
      task.totalExpected = null;
      task.baseReceived = 0;
      return fetchWithProgress(entry.manifestUrl, {
        route: PET_LIB_SHARE_DL_ROUTE, limitBytes: petFetchLimitBytes("zip"),
      }, task, wc, 0, null).then(function (zres) {
        entry.manifestBytes = zres.bytes.length;
        const zip = petZipRead(zres.bytes);
        if (zip.atlasName !== "spritesheet.webp") throw petErr("bad_zip", zip.atlasName);
        /* 上游 pet.json 带画廊自有字段（实测 kind/description，2026-12-03）：渠道边界按合同七键
         * 归一化后再进校验链——validator 的未知键拒绝语义不放宽，上游新增字段在此被剥除 */
        const manifestBuf = Buffer.from(JSON.stringify(petNormalizeManifestKeys(parsePetJson(zip.manifestText))), "utf8");
        return { manifestBuf: manifestBuf, atlasBuf: zip.atlas, atlasExt: "webp", atlasName: "spritesheet.webp" };
      });
    }
    if (entry.provider === "awesome-codex-pet") {
      const base = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + entry.ref + "/pets/" + entry.id + "/";
      task.totalExpected = entry.bytes.manifest + entry.bytes.atlas;
      task.totalKnown = task.totalExpected;
      task.baseReceived = 0;
      return fetchWithProgress(base + "pet.json", { route: petLibAcpRawRoute(entry.ref), limitBytes: petFetchLimitBytes("manifest") }, task, wc, 0, task.totalExpected)
        .then(function (m) {
          return fetchWithProgress(base + "spritesheet.webp", { route: petLibAcpRawRoute(entry.ref), limitBytes: petFetchLimitBytes("atlas") }, task, wc, m.bytes.length, task.totalExpected)
            .then(function (a) { return { manifestBuf: m.bytes, atlasBuf: a.bytes, atlasExt: "webp", atlasName: "spritesheet.webp" }; });
        });
    }
    /* petdex：manifestUrl/atlasUrl 由 resolve 时 parsePetdexScript 抽出（内存，不进 plan） */
    task.totalKnown = null;
    task.totalExpected = null;   // 两文件字节数均无记录：进度只报 received，total 恒 null
    task.baseReceived = 0;
    return fetchWithProgress(entry.manifestUrl, {
      route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("manifest"), referer: PROVIDERS.petdex.assetReferer,
    }, task, wc, 0, null).then(function (m) {
      entry.manifestBytes = m.bytes.length;
      return fetchWithProgress(entry.atlasUrl, {
        route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("atlas"), referer: PROVIDERS.petdex.assetReferer,
      }, task, wc, m.bytes.length, null).then(function (a) {
        const name = petLibBasename(entry.atlasUrl.split("?")[0]);
        return { manifestBuf: m.bytes, atlasBuf: a.bytes, atlasExt: name.slice(-5) === ".webp" ? "webp" : "png", atlasName: name };
      });
    });
  }

  /* 发起窗口的渲染端解码器；窗口拿不到 executeJavaScript（测试替身 / 已销毁）→ null → 退回 nativeImage */
  function decoderFor(wc) {
    try { if (!wc || typeof wc.executeJavaScript !== "function" || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return null; } catch (e) { return null; }
    return makeDecoder(wc);
  }

  /* 校验链（合同 §8）：JSON → 图集头/解码 → manifest 对账 → id → 声明尺寸/哈希/字节。 */
  function verifyAssets(entry, assets, wc) {
    const manifestObj = parsePetJson(assets.manifestBuf.toString("utf8"));
    return petImageVerifyReal(assets.atlasBuf, assets.atlasExt, null, { nativeImage: nativeImage, decodeInRenderer: decoderFor(wc) }).then(function (head) {
    return verifyAssetsWithHead(entry, assets, manifestObj, head);
    });
  }
  function verifyAssetsWithHead(entry, assets, manifestObj, head) {
    /* acp 渠道边界归一化（codex-pet-share 同款，见 acquireOnlineAssets）：上游画廊生成器 2026-12 起
     * 给 pet.json 加画廊自有字段（真机 happynailong--aquaxyy 实测 "kind":"object"，不剥除时校验报
     * unknown_manifest_key(kind)）。按合同七键只剥解析对象——index 对账哈希与入库仍用 assets.manifestBuf
     * 原始字节（index 记录的 petJsonSha256 是含新增字段原文的哈希），validator 未知键拒绝语义不放宽。 */
    if (entry.provider === "awesome-codex-pet") manifestObj = petNormalizeManifestKeys(manifestObj);
    const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: entry.provider === "local", allowIdNormalize: entry.provider === "local" });
    if (mout.legacyV2Normalized && entry.warnings.indexOf("legacy_v2_normalized") < 0) entry.warnings.push("legacy_v2_normalized");
    if (mout.idNormalized && entry.warnings.indexOf("id_normalized") < 0) entry.warnings.push("id_normalized");
    /* spritesheetPath 与实际图集文件名（基名）的一致性：
     * - acp / 本地 ZIP：声明名 == 实际文件名；
     * - petdex：资产文件名是 sprite.webp（V1）/ sprite-v2.webp（V2），清单声明的是安装后的逻辑名
     *   spritesheet.webp——官方安装脚本就是 `curl … sprite-v2.webp -o "$PET_DIR/spritesheet.webp"`
     *   （https://petdex.dev/install/boba，2026-12-02 实抓）。所以按版本配对核对下载文件名，入库用声明的逻辑名。
     *   v554 真机验收：此前按「声明名 == 下载名」判，petdex 两种形态 100% 被误杀。 */
    const sheetName = petLibBasename(assets.atlasName);
    const declaredSheet = petLibBasename(mout.spritesheetPath);
    if (!declaredSheet.endsWith("." + head.format)) {
      throw petErr("manifest_atlas_mismatch", declaredSheet + " vs " + head.format);
    }
    if (entry.provider === "petdex") {
      const petdexFile = mout.spriteVersionNumber === 2 ? "sprite-v2.webp" : "sprite.webp";
      if (sheetName !== petdexFile) throw petErr("manifest_atlas_mismatch", petdexFile + " vs " + sheetName);
      assets.atlasName = declaredSheet;   // 入库用清单声明的逻辑名
    } else if (declaredSheet !== sheetName) {
      throw petErr("manifest_atlas_mismatch", declaredSheet + " vs " + sheetName);
    }
    if (mout.id !== entry.id) throw petErr("id_mismatch");
    /* 上游对账：仅 awesome-codex-pet 有记录（petdex 无校验和；local 无外部记录） */
    if (entry.manifestRecord) {
      const mSha = petCrypto.createHash("sha256").update(assets.manifestBuf).digest("hex");
      const aSha = petCrypto.createHash("sha256").update(assets.atlasBuf).digest("hex");
      if (mSha !== entry.manifestRecord.sha256) throw petErr("hash_mismatch", "manifest");
      if (aSha !== entry.atlasRecord.sha256) throw petErr("hash_mismatch", "atlas");
      if (assets.manifestBuf.length !== entry.manifestRecord.bytes) throw petErr("size_mismatch", "manifest");
      if (assets.atlasBuf.length !== entry.atlasRecord.bytes) throw petErr("size_mismatch", "atlas");
    }
    if (entry.atlasRecord && (head.width !== entry.atlasRecord.width || head.height !== entry.atlasRecord.height)) {
      throw petErr("manifest_atlas_mismatch", "record dims");
    }
    return { manifestObj: manifestObj, head: head, manifestOut: mout };
  }

  function persistPackage(entry, assets, verified, replaceApproved, signal) {
    return store.install({
      key: entry.key,
      provider: entry.provider === "local" ? "local" : entry.provider,
      id: entry.id,
      displayName: verified.manifestOut.displayName,
      author: entry.author || null,
      license: entry.license || null,
      sourceUrl: null,
      format: verified.manifestOut.spriteVersionNumber,
      width: verified.head.width,
      height: verified.head.height,
      manifest: { name: "pet.json", bytes: assets.manifestBuf, sha256: entry.manifestRecord ? entry.manifestRecord.sha256 : undefined },
      atlas: { name: petLibBasename(assets.atlasName), mime: verified.head.mime, bytes: assets.atlasBuf, sha256: entry.atlasRecord ? entry.atlasRecord.sha256 : undefined },
      replaceApproved: !!replaceApproved,
      expectedRev: replaceApproved ? (entry.existingRev != null ? entry.existingRev : null) : null,
      signal: signal,
    });
  }

  /* ---------- 动作实现 ---------- */

  function handleList(req, wc) {
    const st = store.view();
    return deliverOk(wc, req.requestId, {
      ok: true, protocol: PET_PROTOCOL, revision: st.revision, packages: st.packages,
      totalBytes: st.totalBytes, caps: caps, state: st.state,
    });
  }

  function handleConfigGet(req, wc) {
    const st = config.get();
    return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: st.revision, config: st.config, state: st.state });
  }

  function handleConfigSet(req, wc) {
    if (!Number.isInteger(req.expectedRevision) || req.expectedRevision < 0) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (!req.patch || typeof req.patch !== "object" || Array.isArray(req.patch)) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    return config.set(req.expectedRevision, req.patch).then(function (out) {
      broadcastMsg(cfgFrame({ revision: out.revision, config: out.config, state: "ok" }), wc);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: out.revision, config: out.config });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    });
  }

  function handleResolve(req, wc) {
    const wcId = wcIdOf(wc);
    let plan;
    try {
      if (typeof req.text !== "string" || !req.text.length) throw petErr("empty");
      if (req.provider != null && PET_LIB_PROVIDERS.indexOf(req.provider) < 0) throw petErr("unsupported_provider", String(req.provider).slice(0, 40));
      plan = req.provider ? parsePetInputAs(req.provider, req.text) : parsePetInput(req.text);
    } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "parse"));
    }
    const entry = {
      provider: plan.provider, id: plan.id, ref: plan.ref || null, kind: plan.kind || null,
      needsConfirm: !!plan.requiresProviderConfirmation,
      source: plan.provider || null, warnings: [],
    };
    if (entry.needsConfirm) {
      entry.key = null;
      const token = issueToken(wcId, entry);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
    }
    if (!plan.provider || !plan.id) {
      return deliverOk(wc, req.requestId, petLibEnvelope(petErr("unsupported_input"), "parse"));
    }
    try { entry.key = petKeyOf(entry.provider, entry.id); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "parse"));
    }
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    const rid = ++resolveSeq;
    const taskCtx = { wcId: wcId, controller: new AbortController() };
    resolves.set(rid, taskCtx);
    return resolveOnline(entry, taskCtx.controller.signal, wc).then(function () {
      if (taskCtx.controller.signal.aborted) throw petErr("cancelled");   // 窗口已销毁/导航/热换：不再签发令牌
      const token = issueToken(wcId, entry);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "fetch"));
    }).then(function () { resolves.delete(rid); });
  }

  function handleImportLocal(req, wc) {
    const wcId = wcIdOf(wc);
    if (!dialog || !BrowserWindow || typeof dialog.showOpenDialog !== "function" || typeof BrowserWindow.fromWebContents !== "function") {
      return deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
    const owner = BrowserWindow.fromWebContents(wc);
    if (!owner) return deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    /* 与 resolve 同款在途登记与并发限流（J-R2-MAIN-05 / J-R2F-04）：选文件 / 渲染端解码期间占 1 槽位；
     * 本窗销毁、主帧导航或模块热换 → cancelByWc / disposeAll 中止，之后不再为已死的窗口签发令牌（令牌可钉住 ≤16MiB 缓冲直到 TTL） */
    const rid = ++resolveSeq;
    const ctx = { wcId: wcId, controller: new AbortController() };
    resolves.set(rid, ctx);
    const aborted = function () { return ctx.controller.signal.aborted; };
    const finish = function (res) {
      resolves.delete(rid);
      return deliverOk(wc, req.requestId, res);
    };
    const run = Promise.resolve().then(function () {
      return dialog.showOpenDialog(owner, {
        title: "import pet",
        filters: [{ name: "Pet package", extensions: ["zip"] }],
        properties: ["openFile"],
      });
    }).then(function (picked) {
      if (aborted()) return finish(petLibEnvelope(petErr("cancelled"), "fetch"));   // 选文件期间被取消：直接回执，不进内层校验链
      const file = picked && !picked.canceled && Array.isArray(picked.filePaths) && picked.filePaths.length === 1 ? picked.filePaths[0] : null;
      if (!file) return finish({ ok: true, protocol: PET_PROTOCOL, cancelled: true });
      return petReadZipBounded(file).then(function (buf) {
        if (aborted()) throw petErr("cancelled");
        const zip = petZipRead(buf);   // bad_zip / 超限
        const manifestObj = parsePetJson(zip.manifestText);
        return petImageVerifyReal(zip.atlas, zip.atlasExt, null, { nativeImage: nativeImage, decodeInRenderer: decoderFor(wc) }).then(function (head) {
          if (aborted()) throw petErr("cancelled");
        const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: true, allowIdNormalize: true });
        const warnings = [];
        if (mout.legacyV2Normalized) warnings.push("legacy_v2_normalized");
        if (mout.idNormalized) warnings.push("id_normalized");
        const entry = {
          provider: "local", id: mout.id, key: petKeyOf("local", mout.id), ref: null, kind: "local",
          source: "local", warnings: warnings,
          displayName: mout.displayName, author: null, license: null, format: mout.spriteVersionNumber,
          bytes: { manifest: Buffer.byteLength(zip.manifestText, "utf8"), atlas: zip.atlas.length },
          buffers: { manifestText: zip.manifestText, atlasBuf: zip.atlas, atlasExt: zip.atlasExt, atlasName: zip.atlasName },
        };
        const token = issueToken(wcId, entry);
        return finish({ ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
        });
      }).catch(function (e) {
        return finish(petLibEnvelope(e, "verify"));
      });
    }).catch(function (e) {
      return finish(petLibEnvelope(petErr("io_error", "dialog"), "store"));
    });
    return run.then(function (r) { resolves.delete(rid); return r; }, function (e) { resolves.delete(rid); throw e; });
  }

  /* 本地 ZIP 读取（J-R2-MAIN-06 / J-R2F-05）：先 stat 给出可读的拒绝原因（目录 / FIFO / 设备 / 超限都不读进内存），
   * 再非阻塞 open 拿句柄后按句柄 fstat 并循环有界读至 EOF 或超 max（扛 FUSE/SMB 短读与 stat 后文件增长，
   * 累计超过 max 立即拒为 bad_zip）。FIFO 以非阻塞方式打开，免得没有写端时 open 永久挂起。 */
  async function petReadZipBounded(file) {
    const max = PET_ZIP_LIMITS.maxZipBytes;
    const chunkCap = 256 * 1024;
    try {
      const st = await petFs.promises.stat(file);
      if (!st.isFile()) throw petErr("bad_zip", "not a regular file");
      if (st.size > max) throw petErr("bad_zip", "zip too large");
      const flags = petFs.constants.O_RDONLY | (petFs.constants.O_NONBLOCK || 0);
      const fh = await petFs.promises.open(file, flags);
      try {
        const st2 = await fh.stat();
        if (!st2.isFile()) throw petErr("bad_zip", "not a regular file");
        if (st2.size > max) throw petErr("bad_zip", "zip too large");
        let cur = Buffer.allocUnsafe(Math.max(0, Math.min(st2.size, max)) + 1);
        let curOff = 0;
        let total = 0;
        let chunks = null;
        while (true) {
          if (curOff === cur.length) {
            if (!chunks) chunks = [];
            chunks.push(cur);
            const want = Math.min(chunkCap, max + 1 - total);
            cur = Buffer.allocUnsafe(want);
            curOff = 0;
          }
          const r = await fh.read(cur, curOff, cur.length - curOff, total);
          if (!r || !(r.bytesRead > 0)) break;
          curOff += r.bytesRead;
          total += r.bytesRead;
          if (total > max) throw petErr("bad_zip", "zip too large");
        }
        if (!chunks) return cur.subarray(0, curOff);
        if (curOff > 0) chunks.push(cur.subarray(0, curOff));
        return Buffer.concat(chunks, total);
      } finally {
        await fh.close();
      }
    } catch (e) {
      if (e && typeof e.code === "string" && Object.prototype.hasOwnProperty.call(PET_ERR, e.code)) throw e;   // petErr 原样
      throw petErr("io_error", "read zip");
    }
  }

  function checkConcurrency(wcId) {
    if (tasks.size + resolves.size >= PET_LIB_MAX_TASKS) throw petErr("busy", "global");
    let perWc = 0;
    tasks.forEach(function (t) { if (t.wcId === wcId) perWc++; });
    resolves.forEach(function (r) { if (r.wcId === wcId) perWc++; });
    if (perWc >= PET_LIB_TASKS_PER_WC) throw petErr("busy", "sender");
  }

  function handleInstall(req, wc) {
    const wcId = wcIdOf(wc);
    const peek = peekToken(req.token, wcId);
    if (peek.error) return deliverOk(wc, req.requestId, { ok: false, error: peek.error });
    const entry = peek.entry;
    if (entry.needsConfirm) return deliverOk(wc, req.requestId, { ok: false, error: "invalid", detail: "provider confirmation required" });
    /* 替换判定（合同 §3/§6）：
     * - 同键同内容（哈希+字节与既有包一致）→ 幂等成功，不下载不写盘；
     * - 既有包 rev 与 resolve 时记下的不同（含 resolve 时不存在、现在已被别的窗口装上）→ conflict；
     * - 既有包在且未带 replaceApproved → exists（token 保留，确认后重发）。 */
    const st = store.view();
    let existingRev = null;
    let existingRow = null;
    if (entry.key) {
      for (let i = 0; i < st.packages.length; i++) {
        if (st.packages[i].key === entry.key) { existingRev = st.packages[i].rev; existingRow = st.packages[i]; break; }
      }
    }
    const replaceApproved = req.replaceApproved === true;
    if (existingRow && sameContentAs(existingRow, entry)) {
      consumeToken(req.token);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: st.revision, package: existingRow, taskId: null });
    }
    if ((existingRev == null ? 0 : existingRev) !== entry.existingRev) {   // 不存在按 0 比：resolve 后被装上/被删都算变过
      return deliverOk(wc, req.requestId, petLibEnvelope(petErr("conflict", "package changed since resolve"), "store"));
    }
    if (existingRev != null && !replaceApproved) {
      const e = petErr("exists");
      e.detail = { key: entry.key, displayName: entry.displayName || entry.id, format: entry.format };
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    }
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    consumeToken(req.token);
    const task = {
      taskId: petLibNewTaskId(), wcId: wcId, phase: "download",
      controller: new AbortController(), entry: entry, startedAt: now(),
    };
    tasks.set(task.taskId, task);
    task.report = makeProgressReporter(task, wc);
    const run = Promise.resolve().then(function () {
      let assets;
      if (entry.buffers) {
        assets = { manifestBuf: Buffer.from(entry.buffers.manifestText, "utf8"), atlasBuf: entry.buffers.atlasBuf, atlasExt: entry.buffers.atlasExt, atlasName: entry.buffers.atlasName };
      } else {
        assets = null;
      }
      let got = assets;
      const p = got ? Promise.resolve(got) : acquireOnlineAssets(entry, task, wc);
      return p.then(function (res) {
        got = res;
        task.report("verify", got.manifestBuf.length + got.atlasBuf.length, got.manifestBuf.length + got.atlasBuf.length, true).catch(function () { });
        return verifyAssets(entry, got, wc);
      }).then(function (verified) {
        task.report("save", got.manifestBuf.length + got.atlasBuf.length, got.manifestBuf.length + got.atlasBuf.length, true).catch(function () { });
        return persistPackage(entry, got, verified, replaceApproved, task.controller.signal).then(function (out) {
          tasks.delete(task.taskId);
          broadcastMsg(viewFrame(store.view()), wc);
          return deliverOk(wc, req.requestId, {
            ok: true, protocol: PET_PROTOCOL, revision: out.revision, package: out.package, taskId: task.taskId,
          });
        });
      });
    }).catch(function (e) {
      tasks.delete(task.taskId);
      const env = petLibEnvelope(e, "fetch");
      if (env.error === "cancelled") { env.stage = env.stage || "fetch"; }
      log("pet install failed:", env.error, env.detail || "");
      return deliverOk(wc, req.requestId, env);
    });
    return run;
  }

  function handleCancel(req, wc) {
    const wcId = wcIdOf(wc);
    const task = tasks.get(req.taskId);
    if (!task || task.wcId !== wcId) return deliverOk(wc, req.requestId, { ok: true, cancelled: false });
    task.controller.abort();
    return deliverOk(wc, req.requestId, { ok: true, cancelled: true });
  }

  /* ---------- v558 内置素材包（specs/pet-library.md「内置素材包」） ----------
   * 随插件分发的素材包在服务创建时幂等落库，默认不启用（用户经「我的宠物」一键启用）。
   * 校验按内容指纹钉死（manifest/atlas 的 sha256 与字节数常量，随发布审计）；不做渲染端真实
   * 解码——内置字节随发布链走、开发期已过全链验收，指纹对上即视为通过。用户主动移除后记入
   * builtin-state.json 的 removedKeys，不再重播；同键存在（无论内容）一律不覆盖。素材字节内嵌于 07-builtin-asset.cjs。 */
  const PET_BUILTIN = {
    zipSha256: "0f2aaf9bbf696ccadc789af03dd6e076c2d52330aa1dae663789ccca4e5dbac9",   // 内嵌 zip 字节的 SHA-256（07-builtin-asset 解码后必须一致）
    id: "glm-girl",
    manifestSha256: "f3a37ca8a3683b7066da41d3d9352bf46e5bfcf55e566bd2211ae055d657e3a9",
    manifestBytes: 234,
    atlasSha256: "4af10adf01d2532ce6db37270793a07f50fbfa0a20eceb81b45d0250c1632771",
    atlasBytes: 18894,
    width: 1536, height: 2288,
  };
  function petBuiltinStateFile() {
    // 优先 deps.root（与 store/config 同源，测试注入）；缺省与 04-store petStoreDefaultRoot 同款解析，两处需同步
    if (deps.root && typeof deps.root === "string") return petPath.join(petPath.resolve(deps.root), "builtin-state.json");   // resolve 与 store 建库对称
    const e = process.env || {};
    const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
    const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
      ? e.ZCODE_DESKTOP_HOME_DIR : petOs.homedir();
    const root = override
      ? (override === "~" || override.indexOf("~/") === 0 ? petPath.join(home, override.slice(2)) : petPath.resolve(override))
      : petPath.join(home, ".zcode", "zusage-pets");
    return petPath.join(root, "builtin-state.json");
  }
  function petBuiltinState() {
    try {
      const j = JSON.parse(petFs.readFileSync(petBuiltinStateFile(), "utf8"));
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch (e) { return {}; }
  }
  function petBuiltinMarkRemoved(key) {
    const st = petBuiltinState();
    const removed = Array.isArray(st.removedKeys) ? st.removedKeys.slice() : [];
    if (removed.indexOf(key) < 0) removed.push(key);
    st.removedKeys = removed;
    try {
      const f = petBuiltinStateFile();
      const tmp = f + ".tmp." + process.pid + "." + Date.now();
      petFs.mkdirSync(petPath.dirname(f), { recursive: true });
      petFs.writeFileSync(tmp, JSON.stringify(st, null, 2) + "\n", "utf8");
      petStoreSyncFile(petFs, tmp);   // rename 前 fsync：掉电窗口防半截 state（尽力而为）
      let done = false, last = null;   // Windows 上目标被瞬时占用：与 04-store 的有界重试同款
      for (let i = 0; i < 10 && !done; i++) {
        try { petFs.renameSync(tmp, f); done = true; }
        catch (eR) { last = eR; petStoreSleepSync(50 + i * 25); }
      }
      if (!done) { try { petFs.unlinkSync(tmp); } catch (eU) { } throw last || new Error("rename failed"); }
    } catch (e) { log("pet builtin state write failed:", (e && e.message) || e); }
  }
  function seedBuiltinPackage() {
    try {
      const key = petKeyOf("local", PET_BUILTIN.id);
      if ((petBuiltinState().removedKeys || []).indexOf(key) >= 0) return;
      const view = store.view();
      for (let i = 0; i < view.packages.length; i++) {
        if (view.packages[i].key === key) return;   // 已在库：同内容（含用户自己导入）不重装，异内容更不覆盖
      }
      const buf = Buffer.from(PET_BUILTIN_ZIP_B64, "base64");   // v558：内嵌字节（07-builtin-asset），不落临时文件
      if (petCrypto.createHash("sha256").update(buf).digest("hex") !== PET_BUILTIN.zipSha256) throw petErr("hash_mismatch", "builtin zip");
      const zip = petZipRead(buf);
      const mBuf = Buffer.from(zip.manifestText, "utf8");
      if (petCrypto.createHash("sha256").update(mBuf).digest("hex") !== PET_BUILTIN.manifestSha256 ||
          mBuf.length !== PET_BUILTIN.manifestBytes) throw petErr("hash_mismatch", "builtin manifest");
      if (petCrypto.createHash("sha256").update(zip.atlas).digest("hex") !== PET_BUILTIN.atlasSha256 ||
          zip.atlas.length !== PET_BUILTIN.atlasBytes) throw petErr("hash_mismatch", "builtin atlas");
      const manifestObj = parsePetJson(zip.manifestText);
      const mout = validatePetManifest(manifestObj, { width: PET_BUILTIN.width, height: PET_BUILTIN.height }, { allowLegacyV2: true });
      const entry = {
        provider: "local", id: mout.id, key: petKeyOf("local", mout.id), ref: null, kind: "local", source: "builtin",
        warnings: [], displayName: mout.displayName, author: null, license: null, format: mout.spriteVersionNumber,
        existingRev: null,
        manifestRecord: { sha256: PET_BUILTIN.manifestSha256, bytes: PET_BUILTIN.manifestBytes },
        atlasRecord: { sha256: PET_BUILTIN.atlasSha256, bytes: PET_BUILTIN.atlasBytes },
        buffers: { manifestText: zip.manifestText, atlasBuf: zip.atlas, atlasExt: zip.atlasExt, atlasName: zip.atlasName },
      };
      const assets = { manifestBuf: mBuf, atlasBuf: zip.atlas, atlasName: zip.atlasName };
      const verified = {
        manifestObj: manifestObj,
        head: { width: PET_BUILTIN.width, height: PET_BUILTIN.height, mime: zip.atlasExt === "png" ? "image/png" : "image/webp", format: mout.spriteVersionNumber },
        manifestOut: mout,
      };
      persistPackage(entry, assets, verified, false, null).then(function (out) {
        log("pet builtin seeded:", key, "revision", out && out.revision);
        broadcastMsg(viewFrame(store.view()), null);
      }).catch(function (e) { log("pet builtin seed install failed:", (e && e.message) || e); });
    } catch (e) {
      if (!e || e.code !== "ENOENT") log("pet builtin seed failed:", (e && e.message) || e);   // 素材文件缺席是正常态（如同步未达），静默跳过
    }
  }

  function handleRemove(req, wc) {
    if (!isPetKey(req.key) || !Number.isInteger(req.expectedRevision) || req.expectedRevision < 0) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    return store.remove(req.key, req.expectedRevision).then(function (out) {
      if (req.key === petKeyOf("local", PET_BUILTIN.id)) petBuiltinMarkRemoved(req.key);   // v558：用户移除内置宠不再重播
      broadcastMsg(viewFrame(store.view()), wc);
      const cfg = config.get();
      broadcastMsg(cfgFrame(cfg), wc);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: out.revision });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    });
  }

  function handleGetAsset(req, wc) {
    if (!isPetKey(req.key) || typeof req.sha256 !== "string" || !PET_LIB_SHA_RE.test(req.sha256)) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    let asset;
    try { asset = store.readAsset(req.key); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    }
    if (!asset) return deliverOk(wc, req.requestId, { ok: false, error: "not_found", stage: "store" });
    if (asset.sha256 !== req.sha256) return deliverOk(wc, req.requestId, { ok: false, error: "hash_mismatch", stage: "verify" });
    const chunks = Math.ceil(asset.bytes.length / PET_LIB_CHUNK_BYTES);
    return deliverOk(wc, req.requestId, {
      ok: true, protocol: PET_PROTOCOL, key: req.key, kind: "atlas", mime: asset.mime,
      sha256: asset.sha256, bytes: asset.bytes.length, chunkBytes: PET_LIB_CHUNK_BYTES, chunks: chunks,
    }).then(function () {
      let seq = 0;
      function next() {
        if (seq >= chunks) {
          return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "chunk-end", key: req.key, sha256: asset.sha256, bytes: asset.bytes.length });
        }
        const off = seq * PET_LIB_CHUNK_BYTES;
        const b64 = asset.bytes.slice(off, off + PET_LIB_CHUNK_BYTES).toString("base64");
        const cur = seq;
        seq++;
        return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "chunk", key: req.key, sha256: asset.sha256, seq: cur, total: chunks, b64: b64 }).then(function (ok) {
          if (ok === false) return false;   // 窗口已毁/导航：停止推送（渲染端超时兜底）
          return next();
        });
      }
      return next();
    }).catch(function () { });
  }

  /* ---------- 分发 ---------- */

  function handle(req, wc) {
    if (!req || typeof req !== "object" || !wc || typeof wc.id === "undefined") return;
    if (!store || !config) {
      if (typeof req.requestId === "string" && req.requestId.length <= 120) {
        deliverOk(wc, req.requestId, { ok: false, kind: "unavailable", error: "restart required" });
      }
      return;
    }
    if (typeof req.requestId !== "string" || !req.requestId || req.requestId.length > 120) return;   // 无法回执，静默丢弃
    const action = typeof req.action === "string" ? req.action : "";
    if (action.indexOf("pet-lib-") !== 0 && action.indexOf("pet-config-") !== 0) {
      deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
      return;
    }
    if (extHandle && petExtHasAction(action)) {
      return extHandle(action, req, wc);   // G 扩展动作（notify/anim-list）：键集校验在分发器内；V1 bhv/env/chat 已随 V1 分片删除（X14，env/chat 走 pc4-* 直路由）
    }
    const allowed = Object.prototype.hasOwnProperty.call(PET_LIB_REQ_KEYS, action) ? PET_LIB_REQ_KEYS[action] : null;
    if (!allowed) {
      deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
      return;
    }
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { deliverOk(wc, req.requestId, { ok: false, error: "invalid" }); return; }
    }
    /* H 扩展图集送块管线（主 Agent addendum #2）：仅 pet-lib-get-asset 精确命中内置扩展哈希时
     * 由 14-anim-ext 复用既有送块管线并返回 true；键集校验已在上方完成，多余键不会被这里绕过。 */
    if (typeof petAnimExtRoutePre === "function" && petAnimExtRoutePre(action, req, wc)) return;
    switch (action) {
      case "pet-lib-list": return handleList(req, wc);
      case "pet-config-get": return handleConfigGet(req, wc);
      case "pet-config-set": return handleConfigSet(req, wc);
      case "pet-lib-resolve": return handleResolve(req, wc);
      case "pet-lib-import-local": return handleImportLocal(req, wc);
      case "pet-lib-install": return handleInstall(req, wc);
      case "pet-lib-cancel": return handleCancel(req, wc);
      case "pet-lib-remove": return handleRemove(req, wc);
      case "pet-lib-get-asset": return handleGetAsset(req, wc);
      default:
        deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
  }

  function cancelByWc(wcId) {
    if (extCancelByWc) { try { extCancelByWc(wcId); } catch (e) { } }   // 扩展子服务（notify 在途无窗任务；pc4 聊天由装配方 cancelByWc 包装承接）
    const doomedRes = [];
    resolves.forEach(function (r, id) { if (r.wcId === wcId) doomedRes.push(id); });
    doomedRes.forEach(function (id) {
      const r = resolves.get(id);
      resolves.delete(id);
      try { r.controller.abort(); } catch (e) { }
    });
    const doomed = [];
    tasks.forEach(function (t, id) { if (t.wcId === wcId) doomed.push(id); });
    doomed.forEach(function (id) {
      const t = tasks.get(id);
      tasks.delete(id);
      try { t.controller.abort(); } catch (e) { }
    });
    const deadTokens = [];
    tokens.forEach(function (t, tok) { if (t.wcId === wcId) deadTokens.push(tok); });
    deadTokens.forEach(function (tok) { tokens.delete(tok); });
  }

  function disposeAll() {
    resolves.forEach(function (r) { try { r.controller.abort(); } catch (e) { } });
    resolves.clear();
    tasks.forEach(function (t) { try { t.controller.abort(); } catch (e) { } });
    tasks.clear();
    tokens.clear();
    if (extDispose) {
      try { extDispose(); } catch (e) { log("pet ext dispose failed:", e && e.message); }   // G 扩展子服务（notify）统一回收
    }
    if (typeof petAnimExtDisposeAll === "function") { try { petAnimExtDisposeAll(); } catch (e) { } }   // H 动画扩展（本期无在途资源，保契约）
  }

  function status() {
    const taskRows = [];
    tasks.forEach(function (t) { taskRows.push({ taskId: t.taskId, wcId: t.wcId, phase: t.phase }); });
    return { protocol: PET_PROTOCOL, tasks: taskRows, tokens: tokens.size, broadcast: !!broadcast };
  }

  if (deps.seedBuiltin === true) seedBuiltinPackage();   // v558：内置素材包幂等落库（默认不启用；仅默认装配传入 seedBuiltin 时执行）

  return {
    handle: handle,
    cancelByWc: cancelByWc,
    disposeAll: disposeAll,
    view: function () {
      const st = store.view();
      return { revision: st.revision, packages: st.packages, totalBytes: st.totalBytes, caps: caps, state: st.state };
    },
    status: status,
  };
}

/* ---------- WebP 真实解码（请求方可信渲染进程） ---------- */

/* Electron nativeImage 只解 PNG/JPEG（v554 真机验收：对画廊 WebP 图集直接抛错，两画廊的宠物都装不进去）。
 * 改由发起请求的可信窗口渲染进程用 Chromium 解码器确认：executeJavaScript 里只嵌 base64（字符集先校验）
 * 与固定 MIME，解码用页面自带的 createImageBitmap，位图读完宽高即 close，不留引用。窗口中途销毁 / 导航 /
 * 超时一律 reject → 调用方判 bad_image "decode"（fail-closed）。不新开窗口、不落盘、不走网络。 */
function petLibRendererDecoder(wc, timeoutMs) {
  const ms = timeoutMs || 15000;
  return function (buf, mime) {
    try {
      if (!wc || typeof wc.executeJavaScript !== "function" || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return Promise.reject(new Error("no renderer"));
      if (!Buffer.isBuffer(buf)) return Promise.reject(new Error("bad buffer"));
      const b64 = buf.toString("base64");
      const m = mime === "image/webp" ? "image/webp" : mime === "image/png" ? "image/png" : null;
      if (!m) return Promise.reject(new Error("bad mime"));
      const js = "(function(){var s=atob(" + JSON.stringify(b64) + ");var u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);" +
        "return createImageBitmap(new Blob([u],{type:" + JSON.stringify(m) + "})).then(function(x){var r={width:x.width,height:x.height};if(x.close)x.close();return r;});})()";
      return new Promise(function (resolve, reject) {
        let timer = null;
        if (typeof setTimeout === "function") {
          timer = setTimeout(function () { reject(new Error("decode timeout")); }, ms);
          if (timer && typeof timer.unref === "function") timer.unref();
        }
        Promise.resolve().then(function () { return wc.executeJavaScript(js, false); }).then(function (r) {
          resolve(r);
        }, function (e) { reject(e); }).finally(function () { if (timer && typeof clearTimeout === "function") clearTimeout(timer); });
      });
    } catch (e) { return Promise.reject(e); }
  };
}
function petLibMakeRendererDecoder(wc) { return petLibRendererDecoder(wc, 15000); }

/* ---------- 默认组装（inject-main 用） ---------- */

function createPetLibraryDefault(opts) {
  const o = opts || {};
  const root = o.root || undefined;   // 缺省走 store/config 自身默认（ZUSAGE_PETS_DIR env / 用户目录）
  const electron = o.electron || {};
  const store = createPetStore(root ? { root: root } : undefined);
  const config = createPetConfig(root ? { root: root } : undefined);
  const log = o.log || function () { };
  const push = o.push;
  /* 广播缺省（J-R1-MAIN-03）：库/配置变更帧扇出到全部 webContents，逐个经 push（inject-main 的 petPush
   * 自带可信主窗口门，单窗失败不拖累其余）。装配方既没给 webContents 也没给 broadcast（测试替身）时为 null，
   * 服务层退化为只推发起窗口。扇出逻辑留在本热模块，inject-main 只转发 Electron 能力。 */
  const wcs = electron.webContents || null;
  const broadcast = o.broadcast || (typeof push === "function" && wcs && typeof wcs.getAllWebContents === "function"
    ? function (msg) { return Promise.all(wcs.getAllWebContents().map(function (w) { return push(w, msg); })).then(function () { return true; }); }
    : null);
  try { store.recover().catch(function (e) { log("pet store recover failed:", e && e.message); }); } catch (e) { log("pet store recover failed:", e && e.message); }
  /* PC4 V2 共享 store（装配期即建，零 I/O）：协调器与通知服务的 V2 配置视图共用同一实例。 */
  pc4StoreShared = (typeof pc4CreateStore === "function") ? pc4CreateStore({ root: root, now: o.now, log: log }) : null;
  /* G 扩展上下文（PC4 Beta P7 换挂）：V1 行为分发器（10-behavior-service petBhvExtAssemble）已随
   * V1 分片删除（X14）。保留路径只剩 notify（11 分片惰性装配）与 anim-list（14 分片只读清单）；
   * env/weather/chat 走 pet-lib-pc4-* 前缀直路由协调器（见下方 PC4 接线）。通知配置读 V2 store 的
   * notifications 段（只读视图映射到 11 分片期望的 doc.notification 形状）；运行态睡眠表缺席
   * （V2 睡眠权威在渲染端投影/协调器，缺席不猜睡 = 不抑制，11 分片既有语义）。装配期零 I/O。 */
  const ext = (function () {
    const ctx = {
      root: root,
      push: push,
      deliver: o.deliver,
      broadcast: broadcast || null,
      log: log,
      now: o.now,
      electron: electron,
      deps: o.deps || {},
      services: {},
      disposed: false,
    };
    /* 通知服务的只读配置视图：V2 doc.notifications → 11 分片的 doc.notification（字段名差映射）；
     * store 缺席/损坏抛错按「冻结默认开关 + store:false」降级（11 分片 storeGet 的既有吞错语义）。 */
    ctx.bhvStore = {
      get: function () {
        const st2 = pc4StoreShared && typeof pc4StoreShared.peek === "function" ? pc4StoreShared.peek() : null;
        const doc = st2 && st2.doc && typeof st2.doc === "object" ? st2.doc : null;
        return { doc: { notification: doc && doc.notifications && typeof doc.notifications === "object" ? doc.notifications : null }, sleep: null };
      },
    };
    function deliver2(wc, requestId, result) {
      const d2 = ctx.deliver || function () { return Promise.resolve(false); };
      return Promise.resolve().then(function () { return d2(wc, requestId, result); }).catch(function () { });
    }
    function unsupported(wc, requestId) {
      return deliver2(wc, requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
    function ensureNotify() {
      if (ctx.disposed) return null;
      if (!ctx.services.notify && typeof petNotifyCreate === "function") {
        ctx.services.notify = petNotifyCreate(ctx);
      }
      return ctx.services.notify || null;
    }
    function handle(action, req, wc) {
      try {
        if (ctx.disposed || !req || typeof req !== "object") return unsupported(wc, req && req.requestId);
        const allowed = petExtReqKeys()[action];
        if (!allowed) return unsupported(wc, req.requestId);
        const keys = Object.keys(req);
        for (let i = 0; i < keys.length; i++) {
          if (allowed.indexOf(keys[i]) < 0) return deliver2(wc, req.requestId, { ok: false, error: "invalid" });
        }
        if (action.indexOf("pet-lib-notify-") === 0) {
          const svc = ensureNotify();
          if (!svc || typeof svc.handle !== "function") return unsupported(wc, req.requestId);
          const requestId = req.requestId;
          return svc.handle(action, req, wc, function (result) { return deliver2(wc, requestId, result); });
        }
        if (action === "pet-lib-anim-list") {
          const out = typeof petAnimList === "function" ? petAnimList() : { extensions: [], caps: { supported: false } };
          return deliver2(wc, req.requestId, { ok: true, protocol: 1, extensions: out.extensions || [], caps: out.caps || { supported: false } });
        }
        return unsupported(wc, req.requestId);
      } catch (e) {
        if (typeof ctx.log === "function") ctx.log("pet ext handle failed:", e && e.message);
        return deliver2(wc, req && req.requestId, petLibEnvelope(e));
      }
    }
    return {
      ctx: ctx,
      handle: handle,
      cancelByWc: function () { },   // notify 无按窗在途任务（report 状态按 sid/turn 记账，不需要窗口取消）
      dispose: function () {
        ctx.disposed = true;
        const keys2 = Object.keys(ctx.services);
        for (let i = keys2.length - 1; i >= 0; i--) {
          const svc = ctx.services[keys2[i]];
          try { if (svc && typeof svc.dispose === "function") svc.dispose(); } catch (e) {
            if (typeof ctx.log === "function") ctx.log("pet ext dispose failed:", e && e.message);
          }
        }
        ctx.services = {};
      },
      /* inject-main fireDbEvent → petLibrary.onDbEvent 的转发管道：惰性创建通知服务（缺席 no-op）、
       * dispose 后 no-op、异常吞掉只记日志（事件不得拖垮 watchDb）。 */
      onDbEvent: function () {
        if (ctx.disposed) return;
        let svc = null;
        try { svc = ensureNotify(); } catch (e) {
          if (typeof ctx.log === "function") ctx.log("pet notify lazy create failed:", e && e.message);
          return;
        }
        if (!svc || typeof svc.onDbEvent !== "function") return;
        try { svc.onDbEvent(); } catch (e) {
          if (typeof ctx.log === "function") ctx.log("pet notify onDbEvent failed:", e && e.message);
        }
      },
      /* PC4 goal 终态只读镜像（pet-events 水位吸收表；complete→verified 映射在协调器）。
       * 惰性创建 notify（DB 事件未到过时镜像为空 → 协调器按 unconfirmed fail-closed）。 */
      goalStatusOf: function (sid) {
        if (ctx.disposed) return null;
        let svc = null;
        try { svc = ensureNotify(); } catch (e) { return null; }
        return svc && typeof svc.goalStatusOf === "function" ? svc.goalStatusOf(sid) : null;
      },
    };
  })();
  const lib = Object.assign(createPetLibrary({
    root: root,   // v558：内置种子的 builtin-state.json 与库同目录（deps.root 此前无消费者）
    store: store,
    config: config,
    nativeImage: electron.nativeImage || null,
    dialog: electron.dialog || null,
    BrowserWindow: electron.BrowserWindow || null,
    push: push,
    deliver: o.deliver,
    broadcast: broadcast,
    log: log,
    now: o.now,
    seedBuiltin: o.builtinSeed !== false,   // 测试与替代装配用 builtinSeed:false 显式关闭（specs/pet-library.md「内置素材包」）
    extHandle: ext.handle,
    extDispose: ext.dispose,
    extCancelByWc: ext.cancelByWc,
  }), { onDbEvent: ext.onDbEvent });   // addendum：inject-main fireDbEvent（watchDb 去抖）→ 通知服务转发管道
  /* PC4 V2 协调器接线（P1/A02'）：pet-lib-pc4-* 前缀直路由 10 分片协调器（后置于 06，分发期
   * typeof 惰性探测工厂符号；分片缺席/旧构建 → unavailable fail-closed，restartRequired:false；
   * deps 全注入、10 分片零 Electron require；V1 行为路径零改动）。 */
  let pc4Coord = null;
  const pc4Deliver = o.deliver || function () { return Promise.resolve(false); };
  const pc4Reply = function (wc, requestId, result) { return Promise.resolve().then(function () { return pc4Deliver(wc, requestId, result); }).catch(function () { }); };
  const pc4EnsureCoord = function () {
    if (pc4Coord) return pc4Coord;
    if (typeof pc4CreateCoordinator !== "function" || !pc4StoreShared) return null;
    const d = o.deps || {};
    pc4Coord = pc4CreateCoordinator({
      store: pc4StoreShared, now: o.now, log: log,
      focusWindow: typeof d.windowActivity === "function" ? d.windowActivity : null,
      /* goal 终态复核源（audit-host-signals 口径；complete→verified 映射在协调器）：缺省接
       * 11 分片 notify 的 goalStatusOf 只读镜像（pet-events 水位查询吸收表）——不动冷文件。
       * 镜像为空（DB 事件未到过/notify 未建）→ 协调器按 unconfirmed fail-closed。 */
      notifySource: (typeof d.pc4NotifySource === "function" ? d.pc4NotifySource
        : (ext && typeof ext.goalStatusOf === "function"
          ? function (q) {
            const g = ext.goalStatusOf(q && q.sid);
            return Promise.resolve(g ? { status: g.status } : null);
          }
          : null)),
      petPush: broadcast,
    });
    /* PC4 聊天服务单例挂表（A03 工厂 × P7 接线）：10 协调器按 typeof 探测 pc4ChatService 委托
     * chat-*。puller 通道按调用期解析（deps 函数转发注入主进程的 modelPuller，热换即生效）；
     * 语料缺省回共享作用域 PC4_CORPUS_DATA（16 分片），root 供 V1 历史只读播种与预算文件。 */
    if (pc4ChatService === null && typeof pc4CreateChatService === "function") {
      try {
        pc4ChatService = pc4CreateChatService({
          now: o.now, log: log, root: root,
          puller: {
            chatComplete: typeof d.chatComplete === "function" ? d.chatComplete : null,
            chatModelCandidates: typeof d.chatModels === "function" ? d.chatModels : null,
          },
        });
      } catch (eCh) {
        pc4ChatService = null;
        log("pet pc4 chat service create failed:", eCh && eCh.message);
      }
    }
    /* 天气城市落盘（PC4 Beta D4）：候选坐标只有 env 服务持有，经 store 特权写通道进 V2 doc
     * （渲染端 patch 白名单不含 city，rendererView 永无坐标）。12 分片单例后置，分发期探测。 */
    if (typeof pc4WeatherService !== "undefined" && pc4WeatherService && typeof pc4WeatherService.setPersistCity === "function") {
      const storeRef = pc4StoreShared;
      pc4WeatherService.setPersistCity(function (cityOrNull) {
        if (!storeRef || pc4StoreShared !== storeRef) return Promise.resolve({ ok: false, error: "disposed" });
        return storeRef.setWeatherCity(cityOrNull).then(function (out) {
          if (pc4StoreShared === storeRef && out && out.ok === true && typeof broadcast === "function") {
            try {
              broadcast({
                protocol: PC4_PROTOCOL,
                kind: "pc4-evt",
                event: { type: "config.changed", revision: out.revision, changedPaths: ["environment.weather.city"] },
              });
            } catch (eB) { }
          }
          return out;
        });
      });
    }
    return pc4Coord;
  };
  const pc4RawHandle = lib.handle;
  lib.handle = function (req, wc) {
    const action = req && typeof req.action === "string" ? req.action : "";
    if (action.indexOf("pet-lib-pc4-") !== 0) return pc4RawHandle(req, wc);
    const coord = pc4EnsureCoord();
    if (!coord || typeof coord.pc4Handle !== "function") {
      if (typeof req.requestId === "string" && req.requestId && req.requestId.length <= 120) pc4Reply(wc, req.requestId, { ok: false, error: "unavailable", restartRequired: false });
      return;
    }
    return coord.pc4Handle(action, req, wc, function (result) { return pc4Reply(wc, req.requestId, result); });
  };
  const pc4RawDispose = lib.disposeAll;
  lib.disposeAll = function () {
    if (typeof pc4WeatherService !== "undefined" && pc4WeatherService) {
      if (typeof pc4WeatherService.setPersistCity === "function") { try { pc4WeatherService.setPersistCity(null); } catch (e) { } }
      if (typeof pc4WeatherService.dispose === "function") { try { pc4WeatherService.dispose(); } catch (e) { } }
    }
    if (pc4Coord && typeof pc4Coord.dispose === "function") { try { pc4Coord.dispose(); } catch (e) { } }
    pc4Coord = null;
    if (pc4ChatService && typeof pc4ChatService.dispose === "function") { try { pc4ChatService.dispose(); } catch (e) { } }
    pc4ChatService = null;
    pc4StoreShared = null;
    return pc4RawDispose();
  };
  /* 窗口销毁/主帧导航：pc4 聊天在途按窗取消（V1 extCancelByWc 链的 V2 对应面）。 */
  const pc4RawCancelByWc = lib.cancelByWc;
  lib.cancelByWc = function (wcId) {
    if (pc4ChatService && typeof pc4ChatService.cancelByWc === "function") { try { pc4ChatService.cancelByWc(wcId); } catch (e) { } }
    return pc4RawCancelByWc(wcId);
  };
  return lib;
}

const PET_LIB_INTERNALS = {
  REQ_KEYS: PET_LIB_REQ_KEYS,
  CAPS: PET_LIB_CAPS,
  PLAN_TTL_MS: PET_LIB_PLAN_TTL_MS,
  CHUNK_BYTES: PET_LIB_CHUNK_BYTES,
  PROGRESS_MIN_MS: PET_LIB_PROGRESS_MIN_MS,
  MAX_TASKS: PET_LIB_MAX_TASKS,
  TASKS_PER_WC: PET_LIB_TASKS_PER_WC,
  ACP_API_ROUTE: PET_LIB_ACP_API_ROUTE,
  ACP_API_COMMIT_URL: PET_LIB_ACP_API_COMMIT_URL,
  PETDEX_SCRIPT_ROUTE: PET_LIB_PETDEX_SCRIPT_ROUTE,
  PETDEX_ASSET_ROUTE: PET_LIB_PETDEX_ASSET_ROUTE,
  acpRawRoute: petLibAcpRawRoute,
  safeDetail: petLibSafeDetail,
  envelope: petLibEnvelope,
  basename: petLibBasename,
  validateAcpIndexRecord: petLibValidateAcpIndexRecord,
  isPublicIp: petIsPublicIp,
  assertAllowedUrl: petAssertAllowedUrl,
};

module.exports = { createPetLibrary: createPetLibrary, createPetLibraryDefault: createPetLibraryDefault, PET_PROTOCOL: 1, _internals: PET_LIB_INTERNALS };
