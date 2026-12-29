"use strict";
/* 社区讨论 · GitHub 数据缓存（T036；specs/community.md §6「GitHub 缓存按仓库＋账号隔离，LRU／ETag／
 * schema／过期／原子更新」、§7「缓存按 token 指纹隔离，账号切换不串数据」、§8「限流与断网保留缓存」，
 * 原子写先例为 community-preferences.cjs / specs/community-bridge-contract.md §5.1）。
 * 命名空间 = 仓库常量（经 community-github.cjs 的 CONSTANTS 取，本文件不写仓库地址字面量）+ 身份键
 * （community-auth 的 cacheKey()："guest" / "user:<login>"）。身份键在磁盘快照
 * <dataPath>/community/cache.json 的 ns 对象下各占一个顶层桶，读取只看当前身份桶——账号切换不串数据。
 * 条目形状 { ns, key, etag, data, fetchedAt, ttlMs }（fetchedAt 为 epoch 毫秒；lastError 仅在刷新失败后
 * 临时携带）。刷新失败（rate_limited／network 等一切 ok:false）不改写已有数据，只在条目上记
 * lastError/retryAt——限流与断网保留缓存、不清零；resetAt（ISO）直接作 retryAt 供限流倒计时。
 * LRU：类别上限 list 20 / topic 30 / comments 每帖 200（键形 comments:<n>:<page>），总量 maxEntries
 * 缺省 300；命中即刷新使用时间。过期不删除：fresh:false 仍返回数据作离线回退。
 * 磁盘快照 { v, ns } 原子替换（wx 独占临时文件 + rename，0600）；同一 tick 多次写合并为一次落盘
 * （微任务排空 + 显式 flush()，不用 setInterval）；单文件字节上限缺省 10MB，超出按最旧逐出直到达标。
 * 损坏恢复：文件缺失／坏 JSON／v 不符／结构不符一律按空缓存处理（不抛），下一次写入即覆盖；
 * 单条目形状不符仅丢弃该条。
 * 顶层零副作用零定时器；fs／now 可注入供测试（临时目录真写读 + 假时钟），本模块零网络。
 * T037：get()／stats() 命中结果补 retryAt（条目 lastError.retryAt 原样透出）与 retryText
 * （zh/en 两套：限流「限流，将在 HH:MM 恢复」式倒计时（经 community-github 的 formatReset）；
 * 断网类（retryAt 为 null）「网络不可用，稍后重试」）——限流与断网保留缓存并显示恢复时间。
 * T038：set/apply 的 meta 接受可选 generation 守卫（令牌或 {isCurrent()}）——过期代次不落盘、
 * 不改条目、不刷新 304 新鲜窗，结构化拒绝为 {ok:false,error:"cancelled"}；离线退避的本地拒绝
 * （local:true 且 gateState:"offline"）入桶记 error:"offline"，retryText 显示网络文案而非限流；
 * retryText 的 opts 增加 tzOffsetMinutes 透传 formatReset 的钟面偏移（缺省 UTC 不变）；
 * scope() 视图增加 dispose()——关闭实例会话：清本视图登记、写通道（set/apply/invalidate）
 * 拒为 cancelled，读（get/etagOf）保留作离线回退，磁盘与内存数据原样不动。
 * T068：refresh(id, key, send, meta)——前台同步的条件刷新链（etagOf → send(etag) → apply）：
 * 退避窗口（条目 lastError.retryAt 未到）内零请求跳过；304 续新鲜窗计 unchanged 不覆盖数据；
 * 200 覆盖；失败记 lastError/retryAt；cancelled／generation 过期零 send。scope() 同绑。
 * T069（2026-12-29 写后失效）：invalidatePrefix(id, prefix)——按键前缀定向失效（本身份桶内
 * key 以 prefix 开头的条目全清）；invalidate(id, kind) 旧接口不动。scope() 同绑，disposed 后拒为
 * cancelled。 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const ghLib = require("./community-github.cjs");
const ghConstants = ghLib.CONSTANTS;
const ghFormatReset = ghLib.formatReset;

/* 命名空间的仓库段：只由 CONSTANTS 拼出（值形如 "<owner>/<name>"），本文件不出现仓库地址字面量。 */
const NS_REPO = ghConstants.repoOwner + "/" + ghConstants.repoName;

const SCHEMA_VERSION = 1;
/* 条目缺省新鲜窗。刷新模型为「手动刷新 + 首开缓存后同步」（specs/community.md §10），
 * 到期只是 fresh:false（仍可离线回退），不删除数据。 */
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;   /* 规格 §8 文本上限 10MB，同作单快照文件上限 */
const DEFAULT_MAX_ENTRIES = 300;
/* 类别上限（specs/community.md §8：摘要 2000 / 详情 30 / 每帖评论缓存 200 的缓存档位取整）；
 * comments 按「每帖」计数（同桶内同帖号的评论页共用一个 200 上限）。 */
const KIND_LIMITS = Object.freeze({ list: 20, topic: 30, comments: 200 });
const KINDS = Object.freeze(["list", "topic", "comments"]);
const MAX_IDENTITY_LENGTH = 128;              /* cacheKey() 形如 "user:<login>"，GitHub login 最长 39 字符 */
const MAX_KEY_LENGTH = 256;
const META_KEYS = Object.freeze({ etag: true, ttlMs: true, generation: true });
const LIST_PREFIX = "list:";
const TOPIC_PREFIX = "topic:";
const COMMENTS_PREFIX = "comments:";

/* JSON.parse 会把 "__proto__" 变成自有键、obj[key]= 写法会改写原型：这类键一律拒绝（防快照注入）。 */
function isDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/* T037：语言归一——只认 "en"，其余（缺省/非法）一律回中文，读路径永不抛。 */
function readLang(opts) {
  return isPlainObject(opts) && opts.lang === "en" ? "en" : "zh";
}

/* T038：时区偏移归一——opts.tzOffsetMinutes 为有限数时取整使用（UTC+8 传 -480），否则 0（UTC）。 */
function readTzOffsetMinutes(opts) {
  if (isPlainObject(opts) && typeof opts.tzOffsetMinutes === "number" && Number.isFinite(opts.tzOffsetMinutes)) {
    return Math.round(opts.tzOffsetMinutes);
  }
  return 0;
}

/* T038：generation 守卫形状（与 community-github 的令牌／{isCurrent()} 同规）。 */
function validGeneration(value) {
  return isPlainObject(value) && typeof value.isCurrent === "function";
}

/* T038：meta.generation 形状非法（存在但不为守卫形状）→ invalid_input。 */
function metaGenerationInvalid(meta) {
  return meta !== undefined && meta.generation !== undefined && !validGeneration(meta.generation);
}

/* T038：meta.generation 已过期（isCurrent() !== true，抛错按过期收口）→ 写入/收口一律拒绝，
 * 不落盘、不改条目。 */
function metaGenerationExpired(meta) {
  if (meta === undefined || meta.generation === undefined) return false;
  try {
    return meta.generation.isCurrent() !== true;
  } catch (error) {
    return true;
  }
}

/* T037：条目 lastError → 用户可读恢复提示（纯函数）。
 * retryAt 可解析（ISO，来自限流 resetAt）→「限流，将在 HH:MM 恢复」式倒计时（formatReset 组装）；
 * retryAt 为 null（断网/服务端类失败）→「网络不可用，稍后重试」；无 lastError → null。
 * T038（A10 观察①）：离线退避的本地拒绝入桶记 error:"offline"（带 retryAt）——显示网络文案
 * 「网络不可用，将在 HH:MM 恢复」而非误报限流；tzOffsetMinutes 透传 formatReset 钟面偏移。 */
function retryTextOf(lastError, nowMs, lang, tzOffsetMinutes) {
  if (!isPlainObject(lastError)) return null;
  if (typeof lastError.retryAt === "string") {
    const resetMs = Date.parse(lastError.retryAt);
    if (!Number.isNaN(resetMs)) {
      const expr = ghFormatReset(resetMs, nowMs, lang, tzOffsetMinutes);
      if (lastError.error === "offline") {
        return lang === "en" ? "network unavailable, retry " + expr : "网络不可用，" + expr;
      }
      return lang === "en" ? "rate limited, retry " + expr : "限流，" + expr;
    }
  }
  return lang === "en" ? "network unavailable, try again later" : "网络不可用，稍后重试";
}

/* 身份键／缓存键共用形状校验：非空串、无控制字符、长度上限、非危险对象键；合法返回原串否则 null。 */
function validateName(value, maxLength) {
  if (typeof value !== "string" || value === "" || value.length > maxLength) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (isDangerousKey(value)) return null;
  return value;
}

/* 缓存键 → 类别：list:<state>:<sort>:<page> / topic:<n> / comments:<n>:<page>；
 * 其它前缀合法可存（无类别上限，仅计入总量），但 invalidate(kind) 只认三个类别。 */
function kindOfKey(key) {
  if (key.indexOf(LIST_PREFIX) === 0) return "list";
  if (key.indexOf(TOPIC_PREFIX) === 0) return "topic";
  if (key.indexOf(COMMENTS_PREFIX) === 0) return "comments";
  return null;
}

function commentsTopicId(key) {
  return key.slice(COMMENTS_PREFIX.length).split(":")[0];
}

/* 条目落盘形状校验（读取快照时逐条把关）：ns 必须与「桶身份 + 仓库常量」重算值一致、key 与桶内
 * 键名一致、data 必须有键（任意 JSON 值）、fetchedAt/ttlMs 非负安全整数、etag 串或 null、
 * lastError 缺省或 { error, at, retryAt }。单条不符 → false（丢弃该条，不影响其它条目）。 */
function entryShapeOk(entry, expectedNs, key) {
  if (!isPlainObject(entry)) return false;
  if (entry.ns !== expectedNs || entry.key !== key) return false;
  if (!Object.prototype.hasOwnProperty.call(entry, "data")) return false;
  if (!isNonNegativeSafeInt(entry.fetchedAt) || !isNonNegativeSafeInt(entry.ttlMs)) return false;
  if (entry.etag !== null && typeof entry.etag !== "string") return false;
  if (entry.lastError !== undefined) {
    if (!isPlainObject(entry.lastError)) return false;
    if (typeof entry.lastError.error !== "string" || !isNonNegativeSafeInt(entry.lastError.at)) return false;
    if (entry.lastError.retryAt !== null && typeof entry.lastError.retryAt !== "string") return false;
  }
  return true;
}

/* 工厂。options = { dataPath?, fs?, now?, maxBytes?, maxEntries?, version? }：
 * - dataPath 缺省（undefined）为纯内存模式（零磁盘 IO，供非常驻场景与测试）；
 * - fs / now 注入供测试（临时目录真写读 + 假时钟）；maxBytes / maxEntries / version 覆盖缺省档位。
 * 选项类型错误抛 Error（编程错误，挂载层兜住）；运行链上的失败一律结构化返回、绝不外抛。 */
function createCommunityCache(options) {
  if (options !== undefined && !isPlainObject(options)) throw new Error("options 必须是对象");
  const opts = options || {};
  for (const key of Object.keys(opts)) {
    if (!(key === "dataPath" || key === "fs" || key === "now" || key === "maxBytes" ||
      key === "maxEntries" || key === "version")) {
      throw new Error("未知 options 键: " + key);
    }
  }
  const dataPath = opts.dataPath !== undefined ? opts.dataPath : null;
  if (dataPath !== null && (typeof dataPath !== "string" || !dataPath.trim())) {
    throw new Error("dataPath 必须是非空字符串");
  }
  const implFs = opts.fs !== undefined ? opts.fs : fs;
  const now = opts.now !== undefined ? opts.now : Date.now;
  if (typeof now !== "function") throw new Error("now 必须是函数");
  const maxBytes = opts.maxBytes !== undefined ? opts.maxBytes : DEFAULT_MAX_BYTES;
  if (!isNonNegativeSafeInt(maxBytes) || maxBytes <= 0) throw new Error("maxBytes 必须是正整数");
  const maxEntries = opts.maxEntries !== undefined ? opts.maxEntries : DEFAULT_MAX_ENTRIES;
  if (!isNonNegativeSafeInt(maxEntries) || maxEntries <= 0) throw new Error("maxEntries 必须是正整数");
  const version = opts.version !== undefined ? opts.version : SCHEMA_VERSION;
  if (!isNonNegativeSafeInt(version)) throw new Error("version 必须是非负整数");
  const cacheDir = dataPath === null ? null : path.join(dataPath, "community");
  const cachePath = dataPath === null ? null : path.join(cacheDir, "cache.json");

  /* 存储：flat = Map<内部组合键, { id, e }>。Map 插入序即 LRU 序（命中 delete+set 刷新到最新，
   * 覆盖写同法）；组合键以 \u0000 分隔、只在内存存在、绝不落盘。e 为可落盘条目对象。 */
  const flat = new Map();
  const composite = (id, key) => id + "\u0000" + key;
  const namespaceOf = (id) => NS_REPO + "@" + id;

  /* 启动读取：任何一步不符（缺失／不可读／坏 JSON／v 不符／ns 非对象）都停在空缓存，
   * 不抛、不修复旧文件——下一次写入自然整体覆盖；桶内坏条目逐条跳过。 */
  if (cachePath !== null) {
    let snap = null;
    try { snap = JSON.parse(implFs.readFileSync(cachePath, "utf8")); } catch (error) { snap = null; }
    if (isPlainObject(snap) && snap.v === version && isPlainObject(snap.ns)) {
      for (const id of Object.keys(snap.ns)) {
        if (isDangerousKey(id)) continue;
        const bucket = snap.ns[id];
        if (!isPlainObject(bucket)) continue;
        const expectedNs = namespaceOf(id);
        for (const key of Object.keys(bucket)) {
          if (isDangerousKey(key) || validateName(key, MAX_KEY_LENGTH) === null) continue;
          const entry = bucket[key];
          if (!entryShapeOk(entry, expectedNs, key)) continue;
          flat.set(composite(id, key), { id: id, e: entry });
        }
      }
    }
  }

  let dirty = false;
  let flushQueued = false;

  /* 快照序列化：ns.<身份键>.<缓存键> = 条目；filterId 只在 stats(identity) 估算分桶字节时用。 */
  function buildPayload(filterId) {
    const ns = {};
    for (const rec of flat.values()) {
      if (filterId !== undefined && rec.id !== filterId) continue;
      let bucket = ns[rec.id];
      if (bucket === undefined) bucket = ns[rec.id] = {};
      bucket[rec.e.key] = rec.e;
    }
    return JSON.stringify({ v: version, ns: ns });
  }

  function tryBuildPayload(filterId) {
    try { return buildPayload(filterId); } catch (error) { return null; }   /* data 不可序列化等 */
  }

  /* 原子写（community-preferences.cjs 同款）：wx 独占临时文件 + rename，0600；任一步失败删临时
   * 文件、旧快照原样保留，回 write_failed 且 dirty 保持（下一次 set/flush 重试）。
   * 字节上限：先序列化，超出按 LRU 从最旧逐出（内存与快照同步收缩）直到达标；
   * 全部逐出仍超限则落空快照（单条超上限的极端情况按「不保留」处理）。 */
  function writeSnapshot() {
    if (cachePath === null) {
      dirty = false;
      return { ok: true, memory: true };
    }
    let payload = tryBuildPayload();
    if (payload === null) return { ok: false, error: "serialize_failed" };
    while (Buffer.byteLength(payload) > maxBytes && flat.size > 0) {
      flat.delete(flat.keys().next().value);
      payload = tryBuildPayload();
      if (payload === null) return { ok: false, error: "serialize_failed" };
    }
    let tmpPath = null;
    try {
      implFs.mkdirSync(cacheDir, { recursive: true });
      tmpPath = path.join(cacheDir, ".cache-" + crypto.randomBytes(6).toString("hex") + ".tmp");
      implFs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
      implFs.renameSync(tmpPath, cachePath);
      tmpPath = null;
      dirty = false;
      return { ok: true, bytes: Buffer.byteLength(payload) };
    } catch (error) {
      if (tmpPath !== null) {
        try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { /* 保留旧快照 */ }
      }
      return { ok: false, error: "write_failed" };
    }
  }

  /* 写合并：同一 tick 内的多次 set/apply 只排一次微任务，落盘发生在微任务边界或显式 flush()。
   * 不用 setInterval（specs/community.md §10 零社区专属定时器）。 */
  function scheduleFlush() {
    dirty = true;
    if (flushQueued) return;
    flushQueued = true;
    Promise.resolve().then(() => {
      flushQueued = false;
      if (dirty) writeSnapshot();
    });
  }

  /* 插入（覆盖写同键 = 先删后插移到最新），随后按序收口两级上限：
   * ① 类别上限（list/topic 按桶内同类别计数；comments 按桶内同帖号计数）——同组内从最旧逐出；
   * ② 总量上限 maxEntries——全局最旧逐出。 */
  function insertEntry(id, key, entry) {
    const compositeKey = composite(id, key);
    flat.delete(compositeKey);
    flat.set(compositeKey, { id: id, e: entry });
    const kind = kindOfKey(key);
    if (kind === "comments") {
      const topicId = commentsTopicId(key);
      evictWithin(id, (rec) => kindOfKey(rec.e.key) === "comments" && commentsTopicId(rec.e.key) === topicId,
        KIND_LIMITS.comments);
    } else if (kind !== null) {
      evictWithin(id, (rec) => kindOfKey(rec.e.key) === kind, KIND_LIMITS[kind]);
    }
    while (flat.size > maxEntries) {
      flat.delete(flat.keys().next().value);
    }
  }

  function evictWithin(id, match, limit) {
    let count = 0;
    for (const rec of flat.values()) {
      if (rec.id === id && match(rec)) count += 1;
    }
    while (count > limit) {
      let victim = null;
      for (const [compositeKey, rec] of flat) {
        if (rec.id === id && match(rec)) { victim = compositeKey; break; }
      }
      if (victim === null) break;
      flat.delete(victim);
      count -= 1;
    }
  }

  function invalid() {
    return { ok: false, error: "invalid_input" };
  }

  /* 条目副本：标量逐键拷贝，data 按约定不可变（GitHub JSON 结果）共享引用；
   * 调用方改动副本字段不会污染缓存内条目。 */
  function cloneEntry(entry) {
    const out = {
      ns: entry.ns,
      key: entry.key,
      etag: entry.etag,
      data: entry.data,
      fetchedAt: entry.fetchedAt,
      ttlMs: entry.ttlMs,
    };
    if (entry.lastError !== undefined) {
      out.lastError = {
        error: entry.lastError.error,
        at: entry.lastError.at,
        retryAt: entry.lastError.retryAt,
      };
    }
    return out;
  }

  /* 读：{ hit:true, fresh, entry, retryAt, retryText } / { hit:false }；身份键或缓存键非法 →
   * { hit:false, error:"invalid_input" }（结构化不抛、零磁盘）。过期不删除：fresh 按
   * now < fetchedAt + ttlMs 判定，过期数据 fresh:false 仍带 data 作离线回退。命中即刷新使用时间（LRU）。
   * T037：hit 结果补 retryAt（lastError.retryAt 原样，无 lastError 为 null）与 retryText
   * （retryTextOf 按 opts.lang 组装，缺省中文）；miss/invalid 形状不含这两键。
   * T038：opts.tzOffsetMinutes 可选透传 formatReset 钟面偏移（缺省 UTC 不变）。 */
  function get(id, key, opts) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return { hit: false, error: "invalid_input" };
    const vkey = validateName(key, MAX_KEY_LENGTH);
    if (vkey === null) return { hit: false, error: "invalid_input" };
    const compositeKey = composite(vid, vkey);
    const rec = flat.get(compositeKey);
    if (rec === undefined) return { hit: false };
    flat.delete(compositeKey);
    flat.set(compositeKey, rec);
    const lang = readLang(opts);
    const lastError = rec.e.lastError !== undefined ? rec.e.lastError : null;
    return {
      hit: true,
      fresh: now() < rec.e.fetchedAt + rec.e.ttlMs,
      entry: cloneEntry(rec.e),
      retryAt: lastError !== null ? lastError.retryAt : null,
      retryText: retryTextOf(lastError, now(), lang, readTzOffsetMinutes(opts)),
    };
  }

  function parseTtlMs(meta) {
    if (meta === undefined) return { ok: true, ttlMs: DEFAULT_TTL_MS };
    if (!isPlainObject(meta)) return null;
    for (const key of Object.keys(meta)) {
      if (!META_KEYS[key]) return null;
    }
    if (meta.ttlMs !== undefined && !isNonNegativeSafeInt(meta.ttlMs)) return null;
    return { ok: true, ttlMs: meta.ttlMs !== undefined ? meta.ttlMs : DEFAULT_TTL_MS };
  }

  /* 显式写（工具层预填缓存等）：set(id, key, data, { etag?, ttlMs?, generation? })。meta 非法 → invalid_input。
   * T038：generation 为可选守卫（令牌或 {isCurrent()}）——形状非法 invalid_input；已过期代次
   * 不落盘，结构化拒绝为 {ok:false,error:"cancelled"}。
   * 只写内存并排微任务落盘；磁盘失败经 flush() 的返回值与 stats 观测，绝不抛。 */
  function set(id, key, data, meta) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return invalid();
    const vkey = validateName(key, MAX_KEY_LENGTH);
    if (vkey === null) return invalid();
    const ttl = parseTtlMs(meta);
    if (ttl === null) return invalid();
    if (metaGenerationInvalid(meta)) return invalid();
    if (metaGenerationExpired(meta)) return { ok: false, error: "cancelled" };
    let etag = null;
    if (meta !== undefined && meta.etag !== undefined && meta.etag !== null) {
      if (typeof meta.etag !== "string") return invalid();
      etag = meta.etag;
    }
    insertEntry(vid, vkey, {
      ns: namespaceOf(vid), key: vkey, etag: etag, data: data, fetchedAt: now(), ttlMs: ttl.ttlMs,
    });
    scheduleFlush();
    return { ok: true };
  }

  /* 刷新结果收口（调用链：etagOf → request({…, etag}) → apply(id, key, result)）：
   * - notModified:true（304）→ 保留 data 与 etag、刷新 fetchedAt、清 lastError；
   *   桶里没有该键则 not_cached（304 无处可续，调用方可回退全量拉取）。
   * - ok:true → data 取自有属性 data（request 形状）或 items（listIssues 形状），etag 取
   *   headers.etag 或顶层 etag 投影，覆盖写入。
   * - ok:false（rate_limited／network／其它一切错误）→ 不改写数据，条目记 lastError 与
   *   retryAt（取 result.resetAt ISO，限流恢复时间），不清零；无既有条目则 not_cached。
   *   T038（A10 观察①）：离线退避的本地拒绝（local:true 且 gateState:"offline"）记
   *   error:"offline"（retryText 层据此显示网络文案）。
   * - 其余形状 → invalid_input。
   * T038：meta.generation 可选守卫——形状非法 invalid_input；已过期代次（A 慢 B 快的迟到
   * 结果）三态全拒为 {ok:false,error:"cancelled"}，不落盘、不改条目、不刷新 304 新鲜窗。 */
  function apply(id, key, result, meta) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return invalid();
    const vkey = validateName(key, MAX_KEY_LENGTH);
    if (vkey === null) return invalid();
    if (!isPlainObject(result)) return invalid();
    if (metaGenerationInvalid(meta)) return invalid();
    if (metaGenerationExpired(meta)) return { ok: false, error: "cancelled" };
    const compositeKey = composite(vid, vkey);
    if (result.notModified === true) {
      const rec = flat.get(compositeKey);
      if (rec === undefined) return { ok: false, error: "not_cached" };
      rec.e.fetchedAt = now();
      delete rec.e.lastError;
      flat.delete(compositeKey);
      flat.set(compositeKey, rec);
      scheduleFlush();
      return { ok: true, notModified: true };
    }
    if (result.ok === true) {
      let data;
      if (Object.prototype.hasOwnProperty.call(result, "data")) data = result.data;
      else if (Object.prototype.hasOwnProperty.call(result, "items")) data = result.items;
      else return invalid();
      const ttl = parseTtlMs(meta);
      if (ttl === null) return invalid();
      let etag = null;
      if (isPlainObject(result.headers) && typeof result.headers.etag === "string") etag = result.headers.etag;
      else if (typeof result.etag === "string") etag = result.etag;
      insertEntry(vid, vkey, {
        ns: namespaceOf(vid), key: vkey, etag: etag, data: data, fetchedAt: now(), ttlMs: ttl.ttlMs,
      });
      scheduleFlush();
      return { ok: true };
    }
    if (result.ok === false) {
      const rec = flat.get(compositeKey);
      if (rec === undefined) return { ok: false, error: "not_cached" };
      rec.e.lastError = {
        error: typeof result.error === "string"
          ? (result.local === true && result.gateState === "offline" ? "offline" : result.error)
          : "unknown",
        at: now(),
        retryAt: typeof result.resetAt === "string" ? result.resetAt : null,
      };
      scheduleFlush();
      return { ok: true, recorded: true, error: rec.e.lastError.error };
    }
    return invalid();
  }

  /* 条件请求锚：返回条目 etag（无条目或无 etag → null，调用方退化为普通全量请求）。 */
  function etagOf(id, key) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return null;
    const vkey = validateName(key, MAX_KEY_LENGTH);
    if (vkey === null) return null;
    const rec = flat.get(composite(vid, vkey));
    return rec !== undefined && typeof rec.e.etag === "string" ? rec.e.etag : null;
  }

  /* T068 条件刷新链（前台同步的共享刷新入口；头部注释「etagOf → request({…, etag}) → apply」
   * 的落地形态）：send(etag) 由调用方闭包（把 etag 交给 GitHub 客户端的 If-None-Match；
   * 无缓存锚时收到 null，调用方退化为全量）。流程：
   * ① 形状与守卫：id/key/meta 校验同 set/apply；meta.generation 已过期 → cancelled 零 send。
   * ② 退避窗口：条目 lastError.retryAt（ISO，apply 失败路径所记）未到（按注入时钟）→ 零 send
   *    跳过，回 { ok:false, error:"rate_limited", local:true, skipped:true, retryAt, resetAt }；
   *    窗口随 200/304 收口自动解除（apply 清 lastError）。
   * ③ send → 304（notModified:true）→ apply 保留 data 与 etag、刷新 fetchedAt、清 lastError
   *    → { ok:true, unchanged:true }（计入「未变更」，数据未被覆盖）。
   * ④ send → ok:true（data 或 items 形状，etag 取 headers.etag 或顶层投影）→ apply 覆盖写入
   *    → { ok:true, changed:true }。
   * ⑤ send → ok:false（限流／断网／其它）→ apply 记 lastError 与 retryAt（数据不动，离线退避
   *    记 error:"offline"）→ { ok:false, error, recorded, retryAt? }；send 抛异常按 network 收口
   *    （send 契约是结构化返回，抛错属编程错误，防御收口不外抛）。
   * ⑥ 其余 send 返回形状 → { ok:false, error:"invalid_input" }（零写入）。
   * scope() 视图同绑 refresh（disposed 后 cancelled 零 send，与写通道同规）。 */
  async function refresh(id, key, send, meta) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return { ok: false, error: "invalid_input" };
    const vkey = validateName(key, MAX_KEY_LENGTH);
    if (vkey === null) return { ok: false, error: "invalid_input" };
    if (typeof send !== "function") return { ok: false, error: "invalid_input" };
    if (metaGenerationInvalid(meta)) return { ok: false, error: "invalid_input" };
    if (metaGenerationExpired(meta)) return { ok: false, error: "cancelled" };
    const rec = flat.get(composite(vid, vkey));
    const lastError = rec !== undefined && rec.e.lastError !== undefined ? rec.e.lastError : null;
    const backoffMs = lastError !== null && typeof lastError.retryAt === "string" ? Date.parse(lastError.retryAt) : NaN;
    if (Number.isFinite(backoffMs) && backoffMs > now()) {
      return {
        ok: false, error: "rate_limited", local: true, skipped: true,
        retryAt: backoffMs, resetAt: new Date(backoffMs).toISOString(),
      };
    }
    const etag = rec !== undefined && typeof rec.e.etag === "string" ? rec.e.etag : null;
    let result;
    try {
      result = await send(etag);
    } catch (error) {
      result = { ok: false, error: "network" };
    }
    if (!isPlainObject(result)) return { ok: false, error: "invalid_input" };
    if (result.notModified === true) {
      const applied = apply(vid, vkey, result, meta);
      return applied.ok === true ? { ok: true, unchanged: true } : { ok: false, error: applied.error };
    }
    if (result.ok === true) {
      const applied = apply(vid, vkey, result, meta);
      return applied.ok === true ? { ok: true, changed: true } : { ok: false, error: applied.error };
    }
    if (result.ok === false) {
      const applied = apply(vid, vkey, result, meta);
      const out = {
        ok: false,
        error: typeof result.error === "string" ? result.error : "unknown",
        recorded: applied.ok === true,
      };
      if (applied.ok === true && typeof result.resetAt === "string") out.retryAt = result.resetAt;
      return out;
    }
    return { ok: false, error: "invalid_input" };
  }

  /* 只清当前身份的桶：kind 缺省清整桶；kind ∈ list/topic/comments 时只清该类别。
   * 其它身份的桶不动。 */
  function invalidate(id, kind) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return invalid();
    if (kind !== undefined && KINDS.indexOf(kind) < 0) return invalid();
    const victims = [];
    for (const [compositeKey, rec] of flat) {
      if (rec.id !== vid) continue;
      if (kind === undefined || kindOfKey(rec.e.key) === kind) victims.push(compositeKey);
    }
    for (const compositeKey of victims) flat.delete(compositeKey);
    if (victims.length > 0) scheduleFlush();
    return { ok: true, removed: victims.length };
  }

  /* T069（2026-12-29 参考对齐 meter-community-submit invalidateLoungeCachesAfterWrite）：按键前缀
   * 定向失效——写后失效用：清「本身份桶内所有以 prefix 开头的缓存键」（key.indexOf(prefix) === 0，
   * 前缀本身也是合法缓存键形状）。前缀恰好是某键全名时等价精确失效；某键名是另一键名的前缀时
   * 会一并失效（如 "topic:7" 命中 "topic:70"）——过量失效只是下一次读多一次回源，无正确性影响。
   * 身份与旧接口 invalidate 完全同规：其它身份的桶不动；prefix 非法 → invalid_input。 */
  function invalidatePrefix(id, prefix) {
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return invalid();
    const vprefix = validateName(prefix, MAX_KEY_LENGTH);
    if (vprefix === null) return invalid();
    const victims = [];
    for (const [compositeKey, rec] of flat) {
      if (rec.id === vid && rec.e.key.indexOf(vprefix) === 0) victims.push(compositeKey);
    }
    for (const compositeKey of victims) flat.delete(compositeKey);
    if (victims.length > 0) scheduleFlush();
    return { ok: true, removed: victims.length };
  }

  /* 清全部身份的桶（「清除历史」类增强用）；下一次落盘为空快照。 */
  function clearAll() {
    flat.clear();
    scheduleFlush();
    return { ok: true };
  }

  function latestErrorOf(rec) {
    if (rec.e.lastError === undefined) return null;
    return {
      identity: rec.id,
      key: rec.e.key,
      error: rec.e.lastError.error,
      at: rec.e.lastError.at,
      retryAt: rec.e.lastError.retryAt,
    };
  }

  /* stats(identity?, opts?)：entries 总条数（给定身份则只数该桶）、bytes 快照序列化字节数（全量或分桶）、
   * byKind 三类别计数、lastError 全场（或桶内）最近一次失败记录；T037 再补 retryAt 与 retryText
   * （取最近一次失败的恢复时刻与 zh/en 文案，无失败为 null——限流时保留缓存并显示恢复时间）。 */
  function stats(id, opts) {
    const lang = readLang(opts);
    if (id === undefined) {
      const byKind = { list: 0, topic: 0, comments: 0 };
      let lastError = null;
      for (const rec of flat.values()) {
        const kind = kindOfKey(rec.e.key);
        if (kind !== null) byKind[kind] += 1;
        const le = latestErrorOf(rec);
        if (le !== null && (lastError === null || le.at >= lastError.at)) lastError = le;
      }
      const payload = tryBuildPayload();
      return {
        entries: flat.size,
        bytes: payload === null ? -1 : Buffer.byteLength(payload),
        byKind: byKind,
        lastError: lastError,
        retryAt: lastError !== null ? lastError.retryAt : null,
        retryText: retryTextOf(lastError, now(), lang, readTzOffsetMinutes(opts)),
      };
    }
    const vid = validateName(id, MAX_IDENTITY_LENGTH);
    if (vid === null) return invalid();
    const byKind = { list: 0, topic: 0, comments: 0 };
    let count = 0;
    let lastError = null;
    for (const rec of flat.values()) {
      if (rec.id !== vid) continue;
      count += 1;
      const kind = kindOfKey(rec.e.key);
      if (kind !== null) byKind[kind] += 1;
      const le = latestErrorOf(rec);
      if (le !== null && (lastError === null || le.at >= lastError.at)) lastError = le;
    }
    const payload = tryBuildPayload(vid);
    return {
      identity: vid,
      entries: count,
      bytes: payload === null ? -1 : Buffer.byteLength(payload),
      byKind: byKind,
      lastError: lastError,
      retryAt: lastError !== null ? lastError.retryAt : null,
      retryText: retryTextOf(lastError, now(), lang, readTzOffsetMinutes(opts)),
    };
  }

  /* 显式落盘（测试与「退出前保存」式调用用）：干净时跳过；失败结构化返回且 dirty 保持可重试。 */
  function flush() {
    if (!dirty) return { ok: true, clean: true };
    return writeSnapshot();
  }

  /* 身份切换视图：绑定身份键后的 get/set/apply/etagOf/invalidate/invalidatePrefix，行为与主接口完全一致，
   * 主进程无需再手工传键（get 透传 opts.lang）。非法身份键结构化返回 { ok:false, error:"invalid_input" }。
   * T038：dispose() 关闭本视图（实例会话收尾用）——缓存视图自身不持网络请求（在途登记在
   * community-github 的 createRequestPool／createReadScope 层），dispose 只清本视图的登记态：
   * 标记处置后本视图的写通道（set/apply/invalidate/invalidatePrefix）拒为 {ok:false,error:"cancelled"}
   * （关闭实例不再写入，过期代次同理被挡在读侧之外），读（get/etagOf）保留作离线回退；
   * 磁盘与内存数据原样不动（不删磁盘数据）；dispose 幂等。 */
  function scope(identityKey) {
    const vid = validateName(identityKey, MAX_IDENTITY_LENGTH);
    if (vid === null) return { ok: false, error: "invalid_input" };
    let disposed = false;
    const cancelled = () => ({ ok: false, error: "cancelled" });
    return Object.freeze({
      ok: true,
      identityKey: vid,
      get: (key, opts) => get(vid, key, opts),
      set: (key, data, meta) => (disposed ? cancelled() : set(vid, key, data, meta)),
      apply: (key, result, meta) => (disposed ? cancelled() : apply(vid, key, result, meta)),
      etagOf: (key) => etagOf(vid, key),
      refresh: (key, send, meta) => (disposed ? cancelled() : refresh(vid, key, send, meta)),
      invalidate: (kind) => (disposed ? cancelled() : invalidate(vid, kind)),
      invalidatePrefix: (prefix) => (disposed ? cancelled() : invalidatePrefix(vid, prefix)),
      dispose: () => {
        disposed = true;
        return { ok: true, disposed: true };
      },
    });
  }

  return Object.freeze({
    cachePath: cachePath,
    get: get,
    set: set,
    apply: apply,
    etagOf: etagOf,
    refresh: refresh,
    invalidate: invalidate,
    invalidatePrefix: invalidatePrefix,
    clearAll: clearAll,
    stats: stats,
    flush: flush,
    scope: scope,
  });
}

/* 冻结常量：缺省档位与形状约束，供调用方与测试对表（不内联魔法数）。 */
const CACHE_CONSTANTS = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  defaultTtlMs: DEFAULT_TTL_MS,
  defaultMaxBytes: DEFAULT_MAX_BYTES,
  defaultMaxEntries: DEFAULT_MAX_ENTRIES,
  kindLimits: KIND_LIMITS,
  kinds: KINDS,
  maxIdentityLength: MAX_IDENTITY_LENGTH,
  maxKeyLength: MAX_KEY_LENGTH,
});

module.exports = { createCommunityCache, CONSTANTS: CACHE_CONSTANTS };
