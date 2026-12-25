/* ZCode Pet v2 宠物素材库 · 解析分片（specs/pet-library.md；冻结合同 §2/§4/§5/§9）。
 *
 * 职责：安装命令 / 详情页链接 / 裸 slug 的纯解析、petdex 安装脚本的惰性资源对提取、
 * 严格 JSON 解析与 pet.json manifest 校验。零依赖、零副作用、零网络、零磁盘：
 * 本分片产生的 plan 永不含 URL——在线资源 URL 只由 03-fetch（D）按 PROVIDERS 固定
 * 模板或 parsePetdexScript 的输出发起，且都要再过主机白名单。
 *
 * 转写来源：开发包 prototype/pet-core.cjs（参考实现）+ 2026-12-02 画廊实抓证据
 * （install-command.mjs、install-pet.sh 官方用法行、petdex 安装脚本的公开形态）。证据文本只有 MIT 部分
 * 存入 tests/fixtures/pet-gallery/；画廊 manifest、petdex 脚本与 openai/skills 合同文档原文不入库。
 * 与参考实现的差异按合同 §9 落实，函数注释逐条标注。
 *
 * 错误：一律 throw petErr(code[, detail])，code ∈ PET_ERR（全链唯一错误码表，合同 §4）。
 * 调用方捕获后装进 {ok:false, error, stage, detail} 回执信封；message 仅作日志。
 * 导出接线归 06-service（合同 §2）：本分片不写 module.exports。 */
'use strict';

/* 全链唯一错误码（合同 §4，按 stage 分组注释）。键=值（恒等映射），消费方
 * petErr(PET_ERR.xxx)。新增错误码须先改冻结合同，不得就地加。 */
const PET_ERR = Object.freeze({
  /* parse */
  empty: "empty",
  too_long: "too_long",
  multiline: "multiline",
  control_char: "control_char",
  second_command: "second_command",
  unsupported_input: "unsupported_input",
  bad_id: "bad_id",
  unsupported_flag: "unsupported_flag",
  duplicate_flag: "duplicate_flag",
  bad_raw_base: "bad_raw_base",
  mixed_refs: "mixed_refs",
  unsafe_url: "unsafe_url",
  unsupported_host: "unsupported_host",
  unsupported_provider: "unsupported_provider",
  ambiguous_pair: "ambiguous_pair",
  script_too_large: "script_too_large",
  /* fetch */
  network: "network",
  timeout: "timeout",
  http_error: "http_error",
  too_large: "too_large",
  redirect_rejected: "redirect_rejected",
  /* verify */
  bad_json: "bad_json",
  duplicate_json_key: "duplicate_json_key",
  proto_key: "proto_key",
  manifest_not_object: "manifest_not_object",
  manifest_conflict: "manifest_conflict",
  manifest_bad_field: "manifest_bad_field",
  unknown_manifest_key: "unknown_manifest_key",
  unsafe_sheet_path: "unsafe_sheet_path",
  bad_sprite_version: "bad_sprite_version",
  manifest_atlas_mismatch: "manifest_atlas_mismatch",
  bad_atlas: "bad_atlas",
  id_mismatch: "id_mismatch",
  hash_mismatch: "hash_mismatch",
  size_mismatch: "size_mismatch",
  bad_image: "bad_image",
  animated_image: "animated_image",
  bad_zip: "bad_zip",
  /* store */
  exists: "exists",
  conflict: "conflict",
  limit: "limit",
  not_found: "not_found",
  corrupt: "corrupt",
  unsupported_schema: "unsupported_schema",
  io_error: "io_error",
  /* 任务 / 请求 */
  busy: "busy",
  cancelled: "cancelled",
  invalid: "invalid",
  token_expired: "token_expired",
  token_invalid: "token_invalid",
  unsupported: "unsupported",
});

/* 固定 provider 路由模板与主机白名单（合同 §8/§9）。这里只有常量与语法信息，
 * 不是可发请求的端点对象；03-fetch 按模板自行拼 URL 并逐跳重验。 */
const PROVIDERS = Object.freeze({
  hosts: Object.freeze(["raw.githubusercontent.com", "petdex.dev", "assets.petdex.dev", "codexpet.top", "codex-pets.net"]),
  "awesome-codex-pet": Object.freeze({
    keyPrefix: "acp",
    rawHost: "raw.githubusercontent.com",
    rawPathPrefix: "/legeling/awesome-codex-pet/",
    refRule: /^(?:main|[0-9a-f]{40})$/,   // 合同 §9：只认 main 或完整 40 位 SHA（上游生成器允许任意 ref，有意收紧）
    indexTemplate: "/legeling/awesome-codex-pet/<ref>/install-manifest.json",
    manifestTemplate: "/legeling/awesome-codex-pet/<ref>/pets/<id>/pet.json",
    atlasTemplate: "/legeling/awesome-codex-pet/<ref>/pets/<id>/spritesheet.webp",
  }),
  "petdex": Object.freeze({
    keyPrefix: "petdex",
    scriptTemplate: "https://petdex.dev/install/<id>",
    assetHost: "assets.petdex.dev",
    assetReferer: "https://petdex.dev/",   // 真实安装脚本带 -e referer（2026-12-02 boba 脚本）；固定常量，非用户输入
    /* 两种实证形态并存（boba=curated/-v2、mochi=pets/<slug>-<hash>/经典名），后缀必须成对 */
    pairForms: Object.freeze([
      Object.freeze(["petjson.json", "sprite.webp"]),
      Object.freeze(["petjson-v2.json", "sprite-v2.webp"]),
    ]),
  }),
  /* codex-pets.net（npm codex-pets 0.3.0 源码实证，2026-12-03）：share-data 查 id/元数据，
   * downloadUrl 缺省 /api/pets/<id>/download，ZIP 内恰 pet.json + spritesheet.webp（V1/V2 同尺寸判定）。 */
  "codex-pet-share": Object.freeze({
    keyPrefix: "cxp",
    apiBase: "https://codex-pets.net",
    shareTemplate: "https://codex-pets.net/api/pets/<id>/share-data",
    downloadTemplate: "https://codex-pets.net/api/pets/<id>/download",
  }),
});

/* 统一错误工厂：{code, detail?, message}。字符串 detail 去控制字符并截 120
 * （合同 §3：detail 是 ≤120 字符安全串，信封直接透传，所以必须在工厂里消毒，
 * 不能只消毒 message）；非字符串（如 exists 的 {key,...}）原样透传，由服务层序列化。 */
function petErr(code, detail) {
  const safe = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) : detail;
  const e = new Error(code + (typeof detail === "string" && safe ? ": " + safe : code));
  e.code = code;
  if (detail !== undefined) e.detail = safe;
  return e;
}

/* 内部键（合同 §5）：provider→前缀映射 + NFKC/小写折叠。键只作目录名与索引主键，
 * 永不由不可信路径拼出；不合键语法的输入一律 bad_id。 */
function isPetKey(s) {
  return typeof s === "string" && /^(?:acp|petdex|local|cxp)-[a-z0-9][a-z0-9_-]{0,118}$/.test(s);
}
function petKeyOf(provider, id) {
  const prefix = provider === "awesome-codex-pet" ? "acp" : provider === "petdex" ? "petdex" : provider === "codex-pet-share" ? "cxp" : provider === "local" ? "local" : null;
  if (!prefix) throw petErr("bad_id", "provider");
  const key = prefix + "-" + (typeof id === "string" ? id.normalize("NFKC").toLowerCase() : "");
  if (!isPetKey(key)) throw petErr("bad_id");
  return key;
}

/* id 安全校验：[a-z0-9-]、≤128、不以 - 结尾、NFKC 恒等（拒全角/同形字非规范形式）、
 * Windows 保留名拒绝（整体或 slug 首段；合同 fixture 要求 con--x 也拒，比 Windows
 * 实际语义更严，有意 fail-closed）。不含 codex 双段结构校验——那是各 provider 语法层的事。 */
function safePetId(id) {
  if (typeof id !== "string" || id.length < 1 || id.length > 128) return false;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id.charCodeAt(id.length - 1) === 45) return false;
  if (id.normalize("NFKC") !== id) return false;
  const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  if (reserved.test(id)) return false;
  const dd = id.indexOf("--");
  if (dd > 0 && reserved.test(id.slice(0, dd))) return false;
  return true;
}

/* id 显式归一化（仅本地导入）：NFKC → 小写 → 非 [a-z0-9]+ 连跑折叠为 - → 掐头尾 - → 截 128。
 * 归一结果仍须过 safePetId 全量校验（含 Windows 保留名与 NFKC 恒等），归一不出合法 id 返回 null。 */
function petNormalizePetId(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "");
  if (s.length > 128) s = s.slice(0, 128);
  s = s.replace(/-+$/, "");
  if (!s || !safePetId(s)) return null;
  return s;
}

/* 图集版本只由尺寸判定（合同 §5）：V1=1536×1872（9 行）、V2=1536×2288（11 行）。
 * 其余一律 bad_atlas，绝不静默猜测。 */
function atlasVersion(w, h) {
  if (w === 1536 && h === 1872) return 1;
  if (w === 1536 && h === 2288) return 2;
  throw petErr("bad_atlas");
}

/* ---------- 严格 JSON（合同 §9：拒重复键 / 原型污染键 / NaN·Infinity） ---------- */
/* 手写递归下降解析器：JSON.parse 的 reviver 看不到已被折叠的重复键，1e999 会静默
 * 变 Infinity，只能文法级拒绝。深度帽 64 防 hostile 嵌套爆栈。 */
function parsePetJson(text) {
  if (typeof text !== "string" || !text.length) throw petErr("bad_json");
  let pos = 0;
  const fail = () => { throw petErr("bad_json"); };
  function ws() {
    while (pos < text.length) {
      const c = text.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos++;
      else break;
    }
  }
  function value(depth) {
    if (depth > 64) throw petErr("bad_json", "depth");
    ws();
    if (pos >= text.length) fail();
    const c = text[pos];
    if (c === "{") return objValue(depth);
    if (c === "[") return arrValue(depth);
    if (c === '"') return strValue();
    if (c === "t" && text.startsWith("true", pos)) { pos += 4; return true; }
    if (c === "f" && text.startsWith("false", pos)) { pos += 5; return false; }
    if (c === "n" && text.startsWith("null", pos)) { pos += 4; return null; }
    if (c === "-" || (c >= "0" && c <= "9")) return numValue();
    fail();
  }
  function objValue(depth) {
    pos++;   // '{'
    const out = {};
    const seen = new Set();
    ws();
    if (pos < text.length && text[pos] === "}") { pos++; return out; }
    for (;;) {
      ws();
      if (pos >= text.length || text[pos] !== '"') fail();
      const key = strValue();
      if (seen.has(key)) throw petErr("duplicate_json_key", key);
      seen.add(key);
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw petErr("proto_key", key);
      ws();
      if (pos >= text.length || text[pos] !== ":") fail();
      pos++;
      out[key] = value(depth + 1);
      ws();
      if (pos >= text.length) fail();
      if (text[pos] === ",") { pos++; continue; }
      if (text[pos] === "}") { pos++; return out; }
      fail();
    }
  }
  function arrValue(depth) {
    pos++;   // '['
    const out = [];
    ws();
    if (pos < text.length && text[pos] === "]") { pos++; return out; }
    for (;;) {
      out.push(value(depth + 1));
      ws();
      if (pos >= text.length) fail();
      if (text[pos] === ",") { pos++; continue; }
      if (text[pos] === "]") { pos++; return out; }
      fail();
    }
  }
  function strValue() {
    pos++;   // opening quote
    let out = "";
    let segStart = pos;
    for (;;) {
      if (pos >= text.length) fail();
      const ch = text.charCodeAt(pos);
      if (ch === 0x22) { // "
        if (pos > segStart) out += text.slice(segStart, pos);
        pos++;
        return out;
      }
      if (ch === 0x5c) { // \
        if (pos > segStart) out += text.slice(segStart, pos);
        pos++;
        if (pos >= text.length) fail();
        const e = text[pos];
        if (e === '"' || e === "\\" || e === "/") { out += e; pos++; segStart = pos; continue; }
        if (e === "b") { out += "\b"; pos++; segStart = pos; continue; }
        if (e === "f") { out += "\f"; pos++; segStart = pos; continue; }
        if (e === "n") { out += "\n"; pos++; segStart = pos; continue; }
        if (e === "r") { out += "\r"; pos++; segStart = pos; continue; }
        if (e === "t") { out += "\t"; pos++; segStart = pos; continue; }
        if (e === "u") {
          const hex = text.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 5;
          segStart = pos;
          continue;
        }
        fail();
      }
      if (ch < 0x20) fail();
      pos++;
    }
  }
  const numRe = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;   // sticky，避免大文本反复 slice
  function numValue() {
    numRe.lastIndex = pos;
    const m = numRe.exec(text);
    if (!m || !m[0]) fail();
    const n = Number(m[0]);
    if (!Number.isFinite(n)) throw petErr("bad_json", "non-finite number");   // 1e999 → Infinity，文法合法但值非法
    pos += m[0].length;
    return n;
  }
  const out = value(0);
  ws();
  if (pos !== text.length) fail();   // 顶层值后不得有余文（含 BOM——\uFEFF 不是空白）
  return out;
}

/* manifest 校验（合同 §5/§9）。dims={width,height} 缺省则跳过尺寸对账；在线来源
 * 声明与实际不一致一律拒绝（manifest_atlas_mismatch），缺版本的历史 V2 仅本地导入
 * 显式 allowLegacyV2 时规范化（返回带 legacyV2Normalized:true，服务层转 warnings）。
 * 违规 id 同样仅本地导入显式 allowIdNormalize 时归一化（先按 id 自身、不行再按
 * displayName，返回带 idNormalized:true），在线渠道不传、行为零变化。 */
/* 合同 §9 冻结七键（含 pet_id/display_name 旧别名）：校验与渠道边界归一化共用同一集合（单一事实源）。
 * codex-pet-share 的上游 pet.json 带画廊自有字段（如 kind），在渠道适配层经 petNormalizeManifestKeys
 * 重建为只含允许键的清单后再进校验链——validator 的未知键拒绝语义保持全 provider 一致，不放宽。 */
const PET_MANIFEST_ALLOWED_KEYS = new Set(["id", "pet_id", "displayName", "display_name", "description", "spritesheetPath", "spriteVersionNumber"]);

function petNormalizeManifestKeys(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object");
  const out = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (PET_MANIFEST_ALLOWED_KEYS.has(keys[i])) out[keys[i]] = obj[keys[i]];
  }
  return out;
}

function validatePetManifest(obj, dims, opts) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object");
  /* 未知顶层键拒绝（detail 带键名）；允许集 = 合同 §9 冻结七键（含 pet_id/display_name 旧别名） */
  /* 用 Set 而不是普通对象：普通对象查表会把 toString / hasOwnProperty / valueOf 这类继承来的键名当成「已知」
   * （第一轮审查 J-R1-MAIN-10） */
  const allowed = PET_MANIFEST_ALLOWED_KEYS;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (!allowed.has(keys[i])) throw petErr("unknown_manifest_key", keys[i]);
  }
  if (obj.id != null && obj.pet_id != null && obj.id !== obj.pet_id) throw petErr("manifest_conflict");
  let id = obj.id != null ? obj.id : obj.pet_id;
  const displayName = obj.displayName != null ? obj.displayName : obj.display_name != null ? obj.display_name : id;
  let idNormalized = false;
  if (!safePetId(id)) {
    /* 仅本地导入（allowIdNormalize）显式归一化：先按 id 自身，归一不出再按 displayName 兜底
     * （displayName 在上行走 id 兜底值时与 id 同源，兜底自然同败）；在线渠道不传、原 throw 保留。 */
    if (!opts || !opts.allowIdNormalize) throw petErr("manifest_bad_field", "id");
    let nid = petNormalizePetId(typeof id === "string" ? id : null);
    if (nid == null) nid = petNormalizePetId(displayName);
    if (nid == null) throw petErr("manifest_bad_field", "id");
    id = nid;
    idNormalized = true;
  }
  /* displayName：≤120、去首尾空格非空、禁控制字符与双向/隐形控制符
   * （C0/C1、U+202A-202E、U+2066-2069、U+200B-200F、U+2060-2064、U+FEFF、行/段分隔符 U+2028/U+2029，合同 §9；
   * C1 与 U+2028/2029 由第一轮审查 J-R1-MAIN-14 补上） */
  const unsafeText = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
  if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 120 || unsafeText.test(displayName)) {
    throw petErr("manifest_bad_field", "displayName");
  }
  let description = "";
  if (obj.description != null) {
    /* description 与 displayName 同等对待：类型、控制/双向/隐形控制符（合同 §9），仅多 500 截断 */
    if (typeof obj.description !== "string" || unsafeText.test(obj.description)) {
      throw petErr("manifest_bad_field", "description");
    }
    description = obj.description.slice(0, 500);
  }
  const sp = obj.spritesheetPath != null ? obj.spritesheetPath : "spritesheet.webp";
  if (sp !== "spritesheet.webp" && sp !== "spritesheet.png" && sp !== "sprite.webp") throw petErr("unsafe_sheet_path");
  let version = obj.spriteVersionNumber;
  if (version !== undefined && version !== 1 && version !== 2) throw petErr("bad_sprite_version");
  let legacyNormalized = false;
  if (dims && dims.width !== undefined && dims.height !== undefined) {
    const actual = atlasVersion(dims.width, dims.height);
    if (version === undefined && actual === 2 && opts && opts.allowLegacyV2) { version = 2; legacyNormalized = true; }
    if ((version === undefined ? 1 : version) !== actual) throw petErr("manifest_atlas_mismatch");
  }
  const out = { id: id, displayName: displayName, description: description, spritesheetPath: sp, spriteVersionNumber: version === undefined ? 1 : version };
  if (legacyNormalized) out.legacyV2Normalized = true;
  if (idNormalized) out.idNormalized = true;
  return out;
}

/* ---------- petdex 安装脚本（惰性文本）的资源对提取 ---------- */
/* 只从文本抽 assets.petdex.dev 的 URL 并逐个过白名单校验；脚本里其它 URL
 * （如真实 boba 脚本头部的 petdex.dev 详情链接）是惰性文本，忽略不拒。
 * 资源对必须：manifest 与 image 各恰一个、后缀成对（-v2 同有同无）、同目录、查询串一致。
 * 未观测的后缀（-v1/-v3/…）不进白名单 → 找不到配对 → ambiguous_pair，fail-closed。 */
function parsePetdexScript(text) {
  if (typeof text !== "string" || text.length > 2 * 1024 * 1024) throw petErr("script_too_large");
  const raws = [];
  const re = /https:\/\/assets\.petdex\.dev\/[^\s"'<>\\]+/g;
  let m;
  while ((m = re.exec(text))) {
    if (raws.indexOf(m[0]) < 0) raws.push(m[0]);
  }
  const manifests = [];
  const images = [];
  for (let i = 0; i < raws.length; i++) {
    const u = petParseHttpsUrl(raws[i], [PROVIDERS.petdex.assetHost]);
    const last = u.pathname.slice(u.pathname.lastIndexOf("/") + 1);
    if (last === "petjson.json" || last === "petjson-v2.json") manifests.push(u);
    else if (last === "sprite.webp" || last === "sprite-v2.webp") images.push(u);
  }
  if (manifests.length !== 1 || images.length !== 1) throw petErr("ambiguous_pair");
  const man = manifests[0];
  const img = images[0];
  const manV2 = man.pathname.endsWith("petjson-v2.json");
  const imgV2 = img.pathname.endsWith("sprite-v2.webp");
  if (manV2 !== imgV2) throw petErr("ambiguous_pair");
  const dir = (u) => u.pathname.slice(0, u.pathname.lastIndexOf("/"));
  if (dir(man) !== dir(img) || man.search !== img.search) throw petErr("ambiguous_pair");
  return { provider: "petdex", kind: "pair", manifestUrl: man.href, imageUrl: img.href };
}

/* ---------- 安装命令 / 链接解析 ---------- */
/* plan 形状（合同 §3/§9 + C P0 §5）：{provider, kind, id, ref?, replaceRequested,
 * requiresProviderConfirmation}，provider/kind 在「裸简单 slug 待确认」时为 null。
 * 裸 slug 的 provider 归属：pet--author 双段语法唯一指向 awesome-codex-pet（参考
 * 实现 pet-core.test.cjs:2 同语义），直接给 acp plan；纯简单 slug 才 provider 歧义，
 * 返回 requiresProviderConfirmation:true，由渲染端带 provider 走 parsePetInputAs 重发。 */
function petParsePrevalidate(text) {
  if (typeof text !== "string") throw petErr("unsupported_input");
  /* 上限 4096：字符数与 UTF-8 字节双重帽（合同 §9；usage-detail 先例：多字节文本字符数可能达标而字节超限） */
  if (text.length > 4096 || Buffer.byteLength(text, "utf8") > 4096) throw petErr("too_long");
  if (/[\r\n]/.test(text)) throw petErr("multiline");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw petErr("control_char");
  const s = text.trim();
  if (!s) throw petErr("empty");
  return s;
}
function petParseHttpsUrl(raw, hosts) {
  if (typeof raw !== "string" || raw.length > 2048 || !raw.startsWith("https://")) throw petErr("unsafe_url");
  if (/[\u0000-\u0020\u007f\\]/.test(raw)) throw petErr("unsafe_url");
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) throw petErr("unsafe_url");   // 编码点段/编码反斜杠/编码 NUL/编码 %
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(raw.slice(8))) throw petErr("unsafe_url");   // 明文 . / .. 段（跳过 "https://"）
  if (raw.slice(8).split(/[/?#]/, 1)[0].indexOf(":") >= 0) throw petErr("unsafe_url");   // 显式端口（含 :443）：new URL() 归一化后看不出来（J-R1-MAIN-09）
  let u;
  try { u = new URL(raw); } catch (e) { throw petErr("unsafe_url"); }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) throw petErr("unsafe_url");
  if (hosts.indexOf(u.hostname) < 0) throw petErr("unsupported_host", u.hostname);
  return u;
}
/* --raw-base 与历史 shell 的 raw URL 都必须钉在 legeling/awesome-codex-pet 的
 * main 或 40 位 SHA 上（合同 §9）；主机不对 → unsupported_host，路径/ref 不对 → bad_raw_base。 */
function petParseSourceRef(raw) {
  const u = petParseHttpsUrl(raw, ["raw.githubusercontent.com"]);
  const m = u.pathname.match(/^\/legeling\/awesome-codex-pet\/(main|[0-9a-f]{40})$/);
  if (!m || u.search) throw petErr("bad_raw_base");
  return m[1];
}
function petParseAcpPlan(id, ref, replaceRequested) {
  return { provider: "awesome-codex-pet", kind: "pair", id: id, ref: ref || "main", replaceRequested: !!replaceRequested, requiresProviderConfirmation: false };
}
function petParsePetdexPlan(id) {
  return { provider: "petdex", kind: "petdex-script", id: id, replaceRequested: false, requiresProviderConfirmation: false };
}
function petParseSharePlan(id) {
  return { provider: "codex-pet-share", kind: "share-zip", id: id, replaceRequested: false, requiresProviderConfirmation: false };
}
function parsePetInput(text) {
  const s = petParsePrevalidate(text);
  /* 1) codex npm（@legeling/codex-pet[@semver] / cpet / codex-pet，官方生成器 install-command.mjs 形态）。
   *    整体锚定匹配：分号/反引号/命令替换/重定向根本进不了任何已知形态。flag 仅
   *    --force（覆盖提示，真正覆盖仍由 token+replaceApproved 决定）、--no-stats（惰性，
   *    我们永不发统计）、--raw-base <固定 trusted repo 的 main|40hex URL>。 */
  let m = s.match(/^(?:(?:npx(?: --yes| -y)? @legeling\/codex-pet(?:@[0-9]+\.[0-9]+\.[0-9]+)?|cpet|codex-pet) install )?([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)((?: +[^ \t]+)*)$/);
  if (m) {
    let ref = "main";
    let replaceRequested = false;
    /* flag 严格逐 token 校验：未知 → unsupported_flag、重复 → duplicate_flag、
     * --raw-base 缺值 → bad_raw_base；这样错误码比「整体不匹配」精确。 */
    const flags = m[2].trim().split(/ +/).filter(Boolean);
    const seen = new Set();
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (/[;&|`<>()$]/.test(f)) throw petErr("second_command", f);   // 重定向/管道/命令替换借 flag 位混入
      if (seen.has(f)) throw petErr("duplicate_flag", f);
      seen.add(f);
      if (f === "--raw-base") {
        i++;
        if (i >= flags.length) throw petErr("bad_raw_base", "missing value");
        ref = petParseSourceRef(flags[i]);
      } else if (f === "--force") {
        replaceRequested = true;   // 仅 UI 提示；真正覆盖由 token + replaceApproved 决定
      } else if (f !== "--no-stats") {   // 惰性：我们永不发画廊安装统计
        throw petErr("unsupported_flag", f);
      }
    }
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParseAcpPlan(m[1], ref, replaceRequested);
  }
  /* 2) petdex CLI（petdex-docs.html 实证：petdex install <名> / npx [-y] [--yes] petdex[@semver] install <名>） */
  m = s.match(/^(?:npx(?: --yes| -y)? petdex(?:@latest|@[0-9]+\.[0-9]+\.[0-9]+)? install |petdex install )([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParsePetdexPlan(m[1]);
  }
  /* 2.5) codex-pets CLI（npm codex-pets 0.3.0 源码实证：npx [-y] [--yes] codex-pets[@latest|@semver] add <slug>；
   *    上游 slug 语法 ^[a-z0-9]+(-[a-z0-9]+)*$，safePetId 恒等收紧） */
  m = s.match(/^(?:npx(?: --yes| -y)? codex-pets(?:@latest|@[0-9]+\.[0-9]+\.[0-9]+)? add |codex-pets add )([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParseSharePlan(m[1]);
  }
  /* 3) petdex curl 一键脚本（文档实证：curl -sSf https://petdex.dev/install/<名> | sh；bash 同型） */
  m = s.match(/^curl (?:-sSf|-fsSL) (https:\/\/petdex\.dev\/(?:zh\/)?install\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)) \| (?:sh|bash)$/);
  if (m) {
    if (!safePetId(m[2])) throw petErr("bad_id");
    return petParsePetdexPlan(m[2]);
  }
  /* 4) 历史 shell（install-pet.sh 官方用法行的惰性语法；--proto/--tlsv1.2、--force、
   *    --no-stats、--raw-base 全部按数据接受，绝不执行——上游脚本 install-pet.sh:112-157
   *    真实支持这些 flag）。URL 内 ref 与 --raw-base 指向不同 revision → mixed_refs。 */
  m = s.match(/^curl -fsSL(?: --proto '=https' --tlsv1\.2)? (https:\/\/raw\.githubusercontent\.com\/legeling\/awesome-codex-pet\/(main|[0-9a-f]{40})\/scripts\/install-pet\.sh) \| bash -s --(?: --raw-base ([^ \t]+))?((?: --(?:force|no-stats))*) ([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    let ref = m[2];
    if (m[3] !== undefined) {
      ref = petParseSourceRef(m[3]);
      if (ref !== m[2]) throw petErr("mixed_refs");
    }
    let replaceRequested = false;
    const shellFlags = m[4].trim().split(/ +/).filter(Boolean);
    const shellSeen = new Set();
    for (let i = 0; i < shellFlags.length; i++) {
      const f = shellFlags[i];
      if (shellSeen.has(f)) throw petErr("duplicate_flag", f);
      shellSeen.add(f);
      if (f === "--force") replaceRequested = true;
      else if (f !== "--no-stats") throw petErr("unsupported_flag", f);
    }
    if (!safePetId(m[5])) throw petErr("bad_id");
    return petParseAcpPlan(m[5], ref, replaceRequested);
  }
  /* 5) 裸 slug：双段 → provider 语法唯一，直接 acp；简单式 → provider 歧义，待确认 */
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) {
    if (!safePetId(s)) throw petErr("bad_id");
    return petParseAcpPlan(s, "main", false);
  }
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) {
    if (!safePetId(s)) throw petErr("bad_id");
    return { provider: null, kind: null, id: s, replaceRequested: false, requiresProviderConfirmation: true };
  }
  /* 6) URL 形态。先识别历史画廊 codex-pets.net（不在主机白名单内、永不联网，
   *    识别即 unsupported_provider）；http:// 交给 petParseHttpsUrl 按协议违规回
   *    unsafe_url。codexpet.top 详情页只认 https://codexpet.top/pets/<slug--author>
   *    （合同 §9：A 实测 /zh/pets/… 404，www 不收）；petdex 详情/安装链接可带 zh/。 */
  if (/^https?:\/\//.test(s)) {
    if (/^https?:\/\/(?:www\.)?codex-pets\.net\//i.test(s)) throw petErr("unsupported_provider", "codex-pets.net");
    const u = petParseHttpsUrl(s, PROVIDERS.hosts);
    if (u.hostname === "petdex.dev") {
      m = u.pathname.match(/^\/(?:zh\/)?(?:pets|install)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
      if (m && !u.search) {
        if (!safePetId(m[1])) throw petErr("bad_id");
        return petParsePetdexPlan(m[1]);
      }
    } else if (u.hostname === "codexpet.top") {
      m = u.pathname.match(/^\/pets\/([a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
      if (m && !u.search) {
        if (!safePetId(m[1])) throw petErr("bad_id");
        return petParseAcpPlan(m[1], "main", false);
      }
    } else if (u.hostname === "codex-pets.net" || u.hostname === "www.codex-pets.net") {
      throw petErr("unsupported_provider", u.hostname);
    }
    throw petErr("unsupported_input");
  }
  /* 6.5) curl … <url> | sh|bash 形态（不含其它 shell 元字符）：在兜底前先对 URL 做
   *      https 协议与主机白名单校验——非 https（含协议相对 //host）抛 unsafe_url，
   *      主机不在允许列表抛 unsupported_host，避免落入第 7 步因含 '|' 误报 second_command。
   *      主机合法但参数/形状没命中步骤 2~4（如非官方的 -sSL）→ 同样只有一条命令，
   *      报 unsupported_input（「暂不支持这种写法」），不落回第 7 步误报 second_command。 */
  m = s.match(/^curl\s+([^;&|`<>()$]+?)\s*\|\s*(?:sh|bash)(?:\s+-s\s+--[^;&|`<>()$]*)?$/);
  if (m) {
    const parts = m[1].trim().split(/\s+/);
    let galleryUrl = false;
    for (let i = 0; i < parts.length; i++) {
      let tok = parts[i];
      if (tok.length >= 2 && ((tok[0] === "'" && tok[tok.length - 1] === "'") || (tok[0] === '"' && tok[tok.length - 1] === '"'))) {
        tok = tok.slice(1, -1);
      }
      if (/^(?:[a-z][a-z0-9+.-]*:\/\/|\/\/)/i.test(tok)) {
        petParseHttpsUrl(tok, PROVIDERS.hosts);   // 非法 URL 在这里抛 unsafe_url / unsupported_host
        galleryUrl = true;
      }
    }
    if (galleryUrl) throw petErr("unsupported_input", "curl shape");
  }
  /* 7) 兜底分流：标识符形状（大小写错/下划线/超长/保留名等）→ bad_id；
   *    shell 元字符 → second_command；其余 → unsupported_input。 */
  if (/^[a-z0-9_-]+$/i.test(s)) throw petErr("bad_id");
  if (/[;&|`<>()$]/.test(s)) throw petErr("second_command");
  throw petErr("unsupported_input");
}

/* 裸 slug 二次确认专用（合同 §3：渲染端带 provider 重发）：只接受规范简单 slug；
 * provider 枚举外 → unsupported_provider，非简单 slug → bad_id。acp 侧不要求双段
 * —— slug 结构由画廊 index 查找兜底，这里只锁定语法与身份。 */
function parsePetInputAs(provider, text) {
  if (provider !== "awesome-codex-pet" && provider !== "petdex" && provider !== "codex-pet-share") {
    throw petErr("unsupported_provider", typeof provider === "string" ? provider : "");
  }
  const s = petParsePrevalidate(text);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) || !safePetId(s)) throw petErr("bad_id");
  if (provider === "awesome-codex-pet") return petParseAcpPlan(s, "main", false);
  if (provider === "codex-pet-share") return petParseSharePlan(s);
  return petParsePetdexPlan(s);
}
