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
    for (;;) {
      if (pos >= text.length) fail();
      const c = text[pos];
      if (c === '"') { pos++; return out; }
      if (c === "\\") {
        pos++;
        if (pos >= text.length) fail();
        const e = text[pos];
        if (e === '"' || e === "\\" || e === "/") { out += e; pos++; continue; }
        if (e === "b") { out += "\b"; pos++; continue; }
        if (e === "f") { out += "\f"; pos++; continue; }
        if (e === "n") { out += "\n"; pos++; continue; }
        if (e === "r") { out += "\r"; pos++; continue; }
        if (e === "t") { out += "\t"; pos++; continue; }
        if (e === "u") {
          const hex = text.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 5;
          continue;
        }
        fail();
      }
      if (text.charCodeAt(pos) < 0x20) fail();
      out += c;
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
 * 显式 allowLegacyV2 时规范化（返回带 legacyV2Normalized:true，服务层转 warnings）。 */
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
  const id = obj.id != null ? obj.id : obj.pet_id;
  const displayName = obj.displayName != null ? obj.displayName : obj.display_name != null ? obj.display_name : id;
  if (!safePetId(id)) throw petErr("manifest_bad_field", "id");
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
/* 01-zip.cjs（D）——本地导入 ZIP 读取：零依赖，只信 central directory，只取白名单两文件。
 * 合同 §8：拒绝 zip64、加密位、条目 >128、多余条目（非目录条目集合必须恰为 manifest+图集）、
 * 重复名、大小写折叠冲突、危险路径、symlink/设备、CRC 不符、local/central 不一致、
 * 解压超限（单条 16MiB、总量 32MiB、压缩比 >100×）、data descriptor 与 central 不一致。
 * 布局裁决（P1）：根目录两文件布局与「单一顶层目录 + 两文件」都接受；目录条目只允许那一个
 * 共同前缀；__MACOSX/、多余文件、多个顶层目录一律拒绝。依赖 00-parse 的 petErr。 */
const petZlib = require("zlib");

const PET_ZIP_LIMITS = {
  maxZipBytes: 16 * 1024 * 1024,
  maxEntries: 128,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 100,
  maxManifestBytes: 256 * 1024,
  maxDirName: 64,
};

let PET_ZIP_CRC_TABLE = null;

function petZipBuildCrcTable() {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
}

function petZipCrc32(buf) {
  if (!PET_ZIP_CRC_TABLE) PET_ZIP_CRC_TABLE = petZipBuildCrcTable();
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = PET_ZIP_CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function petZipU16(b, o) { return b[o] | (b[o + 1] << 8); }
function petZipU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function petZipBad(detail) { return petErr("bad_zip", detail); }

/* 安全的 detail：条目名只留可打印 ASCII，截断 */
function petZipSafeName(name) {
  const s = String(name || "").replace(/[^\x20-\x7e]/g, "?");
  return s.slice(0, 60);
}

function petZipFindEocd(buf) {
  const len = buf.length;
  const start = Math.max(0, len - 22 - 65535);
  for (let pos = len - 22; pos >= start; pos--) {
    if (petZipU32(buf, pos) !== 0x06054b50) continue;
    if (petZipU16(buf, pos + 20) !== len - pos - 22) continue;   // 注释长度必须正好补齐到文件尾
    const total = petZipU16(buf, pos + 10);
    const cdSize = petZipU32(buf, pos + 12);
    const cdOffset = petZipU32(buf, pos + 16);
    /* zip64 哨兵：只有紧跟 zip64 end locator 才认可（petZipCentralEntries 里正式拒绝） */
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      if (pos >= 20 && petZipU32(buf, pos - 20) === 0x07064b50) return { zip64: true, pos, total, cdSize, cdOffset, disk: 0 };
      continue;
    }
    /* CD 自洽：central directory 必须紧邻 EOCD——文件中段巧合的 0x06054b50 + commentLen
     * 凑巧相等也不足以冒充 EOCD（对抗截尾/伪造） */
    if (cdOffset + cdSize !== pos) continue;
    return {
      disk: petZipU16(buf, pos + 4),
      total,
      cdSize,
      cdOffset,
      pos,
    };
  }
  return null;
}

/* 解析 central directory 全部条目；违规 throw petErr("bad_zip")。 */
function petZipCentralEntries(buf, eocd) {
  if (eocd.zip64) throw petZipBad("zip64");
  if (eocd.disk !== 0) throw petZipBad("multi-disk");
  /* zip64：EOCD 前的 zip64 end locator，或任何 0xFFFFFFFF 哨兵字段 */
  if (eocd.pos >= 20 && petZipU32(buf, eocd.pos - 20) === 0x07064b50) throw petZipBad("zip64");
  if (eocd.total === 0xFFFF || eocd.cdSize === 0xFFFFFFFF || eocd.cdOffset === 0xFFFFFFFF) throw petZipBad("zip64");
  if (eocd.cdOffset + eocd.cdSize > buf.length) throw petZipBad("cd out of range");
  const entries = [];
  let pos = eocd.cdOffset;
  for (let i = 0; i < eocd.total; i++) {
    if (pos + 46 > buf.length) throw petZipBad("cd truncated");
    if (petZipU32(buf, pos) !== 0x02014b50) throw petZipBad("cd signature");
    const e = {
      flags: petZipU16(buf, pos + 8),
      method: petZipU16(buf, pos + 10),
      crc: petZipU32(buf, pos + 16),
      csize: petZipU32(buf, pos + 20),
      usize: petZipU32(buf, pos + 24),
      nameLen: petZipU16(buf, pos + 28),
      extraLen: petZipU16(buf, pos + 30),
      commentLen: petZipU16(buf, pos + 32),
      extAttr: petZipU32(buf, pos + 38),
      offset: petZipU32(buf, pos + 42),
    };
    if (pos + 46 + e.nameLen + e.extraLen + e.commentLen > buf.length) throw petZipBad("cd entry truncated");
    e.name = buf.toString("latin1", pos + 46, pos + 46 + e.nameLen);
    entries.push(e);
    pos += 46 + e.nameLen + e.extraLen + e.commentLen;
  }
  if (entries.length !== eocd.total) throw petZipBad("cd count mismatch");
  return entries;
}

/* 逐条通用校验：加密 / 方法 / 条目类型（symlink、设备）/ 尺寸上限 / 重复与大小写折叠。 */
function petZipValidateEntries(entries) {
  const fold = new Map();
  let total = 0;
  for (const e of entries) {
    if (e.flags & 1) throw petZipBad("encrypted: " + petZipSafeName(e.name));
    if (e.method !== 0 && e.method !== 8) throw petZipBad("method: " + petZipSafeName(e.name));
    /* 条目类型白名单：外部属性高 16 位只许 0（DOS / 未标）或普通文件 0x8000；符号链接、字符/块设备、FIFO、
     * socket 一律拒绝（此前是黑名单，漏了 FIFO 与 socket——第一轮审查 J-R1-MAIN-14） */
    const fmt = (e.extAttr >>> 16) & 0xF000;
    if (fmt !== 0 && fmt !== 0x8000) throw petZipBad("entry type: " + petZipSafeName(e.name));
    const isDir = e.name.endsWith("/");
    if (!isDir && (e.extAttr & 0x10)) throw petZipBad("dos dir flag: " + petZipSafeName(e.name));
    if (!isDir) {
      if (e.usize > PET_ZIP_LIMITS.maxFileBytes) throw petZipBad("entry too large: " + petZipSafeName(e.name));
      total += e.usize;
      if (total > PET_ZIP_LIMITS.maxTotalBytes) throw petZipBad("total too large");
      /* 压缩比炸弹：声明级检查（解压级由 maxOutputLength 与 CRC 兜底） */
      if (e.method === 8 && e.usize > PET_ZIP_LIMITS.maxRatio * Math.max(e.csize, 1)) {
        throw petZipBad("ratio: " + petZipSafeName(e.name));
      }
    } else if (e.method !== 0 || e.usize !== 0) {
      throw petZipBad("dir entry: " + petZipSafeName(e.name));
    }
    const foldKey = e.name.normalize("NFC").toLowerCase();
    if (fold.has(foldKey)) throw petZipBad("duplicate: " + petZipSafeName(e.name));
    fold.set(foldKey, e.name);
  }
}

/* 布局裁决：根布局（pet.json + spritesheet.webp|png）或单一顶层目录布局。
 * 返回 { manifestName, atlasName, atlasExt, dirPrefix(null=根) }；违规 throw。 */
function petZipPickLayout(entries) {
  const files = entries.filter((e) => !e.name.endsWith("/"));
  const dirs = entries.filter((e) => e.name.endsWith("/"));
  for (const d of dirs) {
    if (d.name === "__MACOSX/" || d.name.toUpperCase() === "__MACOSX/") throw petZipBad("__MACOSX");
  }
  const roots = new Set(files.map((f) => (f.name.includes("/") ? f.name.slice(0, f.name.indexOf("/") + 1) : "")));
  if (roots.size > 1) throw petZipBad("multiple top-level dirs");
  const prefix = roots.size === 1 ? roots.values().next().value : "";
  const want = new Set([prefix + "pet.json", prefix + "spritesheet.webp"]);
  const wantAlt = new Set([prefix + "pet.json", prefix + "spritesheet.png"]);
  const names = files.map((f) => f.name);
  const match = (set) => names.length === set.size && names.every((n) => set.has(n));
  if (!match(want) && !match(wantAlt)) throw petZipBad("layout: " + petZipSafeName(names.join(",")));
  const atlasName = prefix + (match(want) ? "spritesheet.webp" : "spritesheet.png");
  /* 目录条目只允许那一个共同前缀（根布局时一个都不许有） */
  for (const d of dirs) {
    if (d.name !== prefix) throw petZipBad("extra dir entry: " + petZipSafeName(d.name));
  }
  if (prefix) {
    const dirName = prefix.slice(0, -1);
    if (!dirName || dirName.length > PET_ZIP_LIMITS.maxDirName || dirName.includes("/")) throw petZipBad("bad top dir");
    if (dirName === "." || dirName === ".." || /[\\:\x00-\x1f]/.test(dirName)) throw petZipBad("bad top dir");
    if (!/^[\x21-\x7e]+$/.test(dirName)) throw petZipBad("bad top dir");
  }
  return {
    manifestName: prefix + "pet.json",
    atlasName,
    atlasExt: match(want) ? "webp" : "png",
    dirPrefix: prefix || null,
  };
}

/* 提取单个条目：local header 与 central 对账，解压限长，CRC 校验，descriptor 对账。 */
function petZipExtractEntry(buf, e) {
  if (e.offset >= buf.length) throw petZipBad("local offset out of range");
  if (petZipU32(buf, e.offset) !== 0x04034b50) throw petZipBad("local signature");
  const nameLen = petZipU16(buf, e.offset + 26);
  const extraLen = petZipU16(buf, e.offset + 28);
  const localFlags = petZipU16(buf, e.offset + 6);
  const localMethod = petZipU16(buf, e.offset + 8);
  const localName = buf.toString("latin1", e.offset + 30, e.offset + 30 + nameLen);
  if (localName !== e.name) throw petZipBad("name mismatch: " + petZipSafeName(e.name));
  if (localMethod !== e.method) throw petZipBad("method mismatch: " + petZipSafeName(e.name));
  const localCsize = petZipU32(buf, e.offset + 18);
  const localUsize = petZipU32(buf, e.offset + 22);
  const localCrc = petZipU32(buf, e.offset + 14);
  const hasDescriptor = (localFlags & 8) !== 0;
  const descriptorPlaceholders = hasDescriptor && localCsize === 0 && localUsize === 0 && localCrc === 0;
  if (!descriptorPlaceholders && (localCsize !== e.csize || localUsize !== e.usize || (!hasDescriptor && localCrc !== e.crc))) {
    throw petZipBad("local/central mismatch: " + petZipSafeName(e.name));
  }
  const dataStart = e.offset + 30 + nameLen + extraLen;
  if (dataStart + e.csize > buf.length) throw petZipBad("data out of range: " + petZipSafeName(e.name));
  const data = buf.subarray(dataStart, dataStart + e.csize);
  let out;
  if (e.method === 0) {
    if (data.length !== e.usize) throw petZipBad("store size: " + petZipSafeName(e.name));
    out = Buffer.from(data);   // 拷贝一份，避免持有整包引用
  } else {
    try {
      out = petZlib.inflateRawSync(data, { maxOutputLength: e.usize });
    } catch (err) {
      throw petZipBad("inflate: " + petZipSafeName(e.name));
    }
    if (!Buffer.isBuffer(out) || out.length !== e.usize) throw petZipBad("inflate size: " + petZipSafeName(e.name));
  }
  if (petZipCrc32(out) !== e.crc) throw petZipBad("crc: " + petZipSafeName(e.name));
  if (hasDescriptor) {
    const dStart = dataStart + e.csize;
    if (dStart + 16 > buf.length) throw petZipBad("descriptor out of range");
    let dOff = dStart;
    if (petZipU32(buf, dOff) === 0x08074b50) dOff += 4;
    if (petZipU32(buf, dOff) !== e.crc || petZipU32(buf, dOff + 4) !== e.csize || petZipU32(buf, dOff + 8) !== e.usize) {
      throw petZipBad("descriptor mismatch: " + petZipSafeName(e.name));
    }
  }
  return out;
}

/* 入口：buf = ZIP 全部字节 → { manifestText, manifestName, atlas, atlasName, atlasExt }。
 * 任何违规 throw petErr("bad_zip", detail)。 */
function petZipRead(buf) {
  if (!Buffer.isBuffer(buf)) throw petZipBad("not a buffer");
  if (buf.length < 22) throw petZipBad("too small");
  if (buf.length > PET_ZIP_LIMITS.maxZipBytes) throw petZipBad("zip too large");
  const eocd = petZipFindEocd(buf);
  if (!eocd) throw petZipBad("no eocd");
  const entries = petZipCentralEntries(buf, eocd);
  if (entries.length > PET_ZIP_LIMITS.maxEntries) throw petZipBad("too many entries");
  petZipValidateEntries(entries);
  const layout = petZipPickLayout(entries);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const manifestEntry = byName.get(layout.manifestName);
  const atlasEntry = byName.get(layout.atlasName);
  if (manifestEntry.usize > PET_ZIP_LIMITS.maxManifestBytes) throw petZipBad("manifest too large");
  const atlasBuf = petZipExtractEntry(buf, atlasEntry);
  const manifestBuf = petZipExtractEntry(buf, manifestEntry);
  return {
    manifestText: manifestBuf.toString("utf8"),
    manifestName: layout.manifestName,
    atlas: atlasBuf,
    atlasName: layout.atlasName,
    atlasExt: layout.atlasExt,
  };
}
/* 02-image.cjs（D）——图集头部解析与真实解码二次确认。零依赖（nativeImage 经参数注入）。
 * 合同 §8：WebP（RIFF/WEBP、VP8/VP8L/VP8X，VP8X 动画位拒绝）、PNG（IHDR，acTL/APNG 拒绝）；
 * 只认 1536×1872（V1）/ 1536×2288（V2）；魔数 ↔ 扩展名必须一致；PNG 由 Electron
 * nativeImage.createFromBuffer 二次确认尺寸（替身注入，普通 Node 测试可跑）；WebP 不在 nativeImage 的
 * 支持范围（只有 PNG/JPEG，v554 真机验收：对画廊图集直接抛错），真实解码走 petImageVerifyReal 交给
 * 请求方可信渲染进程的 Chromium 解码器。依赖 00-parse 的 petErr。 */

const PET_IMAGE_LIMITS = {
  maxBytes: 16 * 1024 * 1024,
  width: 1536,
  heights: [1872, 2288],
};

function petImageBad(detail) { return petErr("bad_image", detail); }

function petImageU16le(b, o) { return b[o] | (b[o + 1] << 8); }
function petImageU24le(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function petImageU32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

function petImageFourcc(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

/* WebP（RFC 9649）：RIFF 容器遍历。尺寸取自 VP8X 画布（canvas-1，24 位）、VP8 关键帧（14 位原值，
 * RFC 6386 §9.1 不减一）或 VP8L（14 位 minus-one）。动画一律拒绝：VP8X 的 Animation 位是 0x02——
 * 0x10 是 Alpha 位（第一轮审查 J-R1-MAIN-02：此前把透明位当动画位，合法透明静态图集被误拒、动态图
 * 反被放行；测试里手工伪造的缓冲区与实现犯了镜像错误），且见到 VP8X 后继续遍历，任何 ANIM / ANMF
 * chunk 都拒绝。保留位（0xC0 / 0x01）非零同样拒绝。 */
function petImageWebpHeader(buf) {
  if (buf.length < 21) throw petImageBad("webp too small");   // RIFF 头 12 + chunk 头 8 + 最短 payload
  if (petImageFourcc(buf, 0) !== "RIFF" || petImageFourcc(buf, 8) !== "WEBP") throw petImageBad("webp magic");
  if (petImageU32leRiff(buf, 4) !== buf.length - 8) throw petImageBad("riff size mismatch");
  let pos = 12, dims = null, sawImage = false;
  while (pos + 8 <= buf.length) {
    const fourcc = petImageFourcc(buf, pos);
    const size = petImageU32leRiff(buf, pos + 4);
    if (pos + 8 + size > buf.length) throw petImageBad("riff chunk out of range");
    const p = pos + 8;   // payload 起点
    if (fourcc === "ANIM" || fourcc === "ANMF") throw petErr("animated_image", "webp " + fourcc + " chunk");
    if (fourcc === "VP8X") {
      if (dims) throw petImageBad("duplicate image header chunk");
      if (size < 10) throw petImageBad("vp8x too small");
      const flags = buf[p];
      if (flags & 0x02) throw petErr("animated_image", "vp8x animation flag");
      if (flags & 0xC1) throw petImageBad("vp8x reserved flags");
      dims = { width: petImageU24le(buf, p + 4) + 1, height: petImageU24le(buf, p + 7) + 1 };
    } else if (fourcc === "VP8 " || fourcc === "VP8L") {
      if (sawImage) throw petImageBad("multiple image chunks");
      sawImage = true;
      let d;
      if (fourcc === "VP8 ") {
        if (size < 10 || (buf[p] & 1) !== 0) throw petImageBad("vp8 not keyframe");
        if (buf[p + 3] !== 0x9d || buf[p + 4] !== 0x01 || buf[p + 5] !== 0x2a) throw petImageBad("vp8 sync");
        d = { width: petImageU16le(buf, p + 6) & 0x3FFF, height: petImageU16le(buf, p + 8) & 0x3FFF };
      } else {
        if (size < 5 || buf[p] !== 0x2f) throw petImageBad("vp8l signature");
        const b0 = petImageU16le(buf, p + 1);
        const b1 = petImageU16le(buf, p + 3);
        d = { width: (b0 & 0x3FFF) + 1, height: ((b1 & 0x0FFF) << 2 | (b0 >>> 14)) + 1 };
      }
      if (!dims) dims = d;   // 简单格式：图像块自带尺寸；扩展格式以 VP8X 画布为准
    }
    pos += 8 + size + (size & 1);   // RIFF 奇数长度补齐字节
  }
  if (!dims || !sawImage) throw petImageBad("no vp chunk");
  return dims;
}

function petImageU32leRiff(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

/* PNG：签名 + IHDR 尺寸 + acTL（APNG）拒绝。 */
function petImagePngHeader(buf) {
  if (buf.length < 33) throw petImageBad("png too small");
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) { if (buf[i] !== sig[i]) throw petImageBad("png magic"); }
  if (petImageFourcc(buf, 12) !== "IHDR") throw petImageBad("first chunk not IHDR");
  const width = petImageU32be(buf, 16);
  const height = petImageU32be(buf, 20);
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = petImageU32be(buf, pos);
    const type = petImageFourcc(buf, pos + 4);
    if (pos + 12 + len > buf.length) throw petImageBad("png chunk out of range");
    if (type === "acTL") throw petErr("animated_image", "png apng actl");
    if (type === "IEND") break;
    pos += 12 + len;
  }
  return { width, height };
}

/* 头部解析入口：buf + 声明扩展名（"webp"|"png"）→ { format, mime, width, height }。
 * 魔数与扩展名不符、尺寸不在两种合法值内、动画图一律拒绝。 */
function petImageParseHeader(buf, ext) {
  if (!Buffer.isBuffer(buf)) throw petImageBad("not a buffer");
  if (buf.length > PET_IMAGE_LIMITS.maxBytes) throw petImageBad("too large");
  const isWebp = buf.length >= 12 && petImageFourcc(buf, 0) === "RIFF" && petImageFourcc(buf, 8) === "WEBP";
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isWebp && !isPng) throw petImageBad("magic");
  const extNorm = ext === "webp" || ext === "png" ? ext : "";
  if (!extNorm) throw petImageBad("extension");
  if (isWebp && extNorm !== "webp") throw petImageBad("extension mismatch");
  if (isPng && extNorm !== "png") throw petImageBad("extension mismatch");
  const dims = isWebp ? petImageWebpHeader(buf) : petImagePngHeader(buf);
  if (dims.width !== PET_IMAGE_LIMITS.width || PET_IMAGE_LIMITS.heights.indexOf(dims.height) < 0) {
    throw petImageBad("dims " + dims.width + "x" + dims.height);
  }
  return { format: extNorm, mime: extNorm === "webp" ? "image/webp" : "image/png", width: dims.width, height: dims.height };
}

/* 校验入口：头部解析 + 声明尺寸（provider 记录/manifest）对账 + Electron nativeImage 解码确认。
 * dims = {width, height}（可 null：仅做白名单校验）；nativeImage = { createFromBuffer } 或 null。 */
function petImageVerify(buf, ext, dims, nativeImage) {
  const head = petImageParseHeader(buf, ext);
  if (dims && (head.width !== dims.width || head.height !== dims.height)) {
    throw petImageBad("declared dims " + dims.width + "x" + dims.height);
  }
  if (nativeImage && typeof nativeImage.createFromBuffer === "function") {
    let img;
    try { img = nativeImage.createFromBuffer(buf); } catch (e) { throw petImageBad("decode"); }
    if (!img || img.isEmpty()) throw petImageBad("decode");
    const size = img.getSize();
    if (!size || size.width !== head.width || size.height !== head.height) throw petImageBad("decoder dims mismatch");
  }
  return head;
}

/* 服务层用的真实解码入口（返回 Promise<head>）。WebP：头部与声明尺寸先在本进程过，再交
 * decodeInRenderer(buf, "image/webp") → Promise<{width,height}>（Chromium 解码器）对账宽高；
 * 解码器缺席（测试替身 / 无 executeJavaScript 的调用方）时退回 nativeImage——替身能解，真实
 * Electron 会判 bad_image "decode"（fail-closed，不静默放行）。PNG 与其它情况沿用同步的
 * petImageVerify。第 4 参可以是旧形状的 nativeImage，也可以是 {nativeImage, decodeInRenderer}。 */
function petImageVerifyReal(buf, ext, dims, opts) {
  const o = opts && typeof opts === "object" && typeof opts.createFromBuffer !== "function" ? opts : { nativeImage: opts || null };
  const decode = typeof o.decodeInRenderer === "function" ? o.decodeInRenderer : null;
  if (ext !== "webp" || !decode) {
    return Promise.resolve().then(function () { return petImageVerify(buf, ext, dims, o.nativeImage); });
  }
  let head;
  try { head = petImageVerify(buf, ext, dims, null); } catch (e) { return Promise.reject(e); }
  return Promise.resolve().then(function () { return decode(buf, "image/webp"); }).then(function (r) {
    if (!r || r.width !== head.width || r.height !== head.height) throw petImageBad("decoder dims mismatch");
    return head;
  }, function () { throw petImageBad("decode"); });
}
/* 03-fetch.cjs（D）——受限下载传输。合同 §8：Node https.get + 自定义 lookup（解析全部地址 →
 * 逐个过 isPublicIp → 只回合规地址给连接，防 DNS 重绑定），TLS 校验默认开，手动重定向 ≤3 跳
 * 且每跳重验主机/路径/解析；总时限 20s、空闲 30s；流式累计超限即断；请求头只许固定 UA 与
 * petdex 资产的常量 Referer；不走系统代理（fail-closed；本机 TUN 的 fake-ip 段 198.18.0.0/15
 * 单独放行，见 petIsFakeIpV4）。路由白名单由服务层（06）构造传入，
 * 本分片只做校验。零依赖 Node 内置；transport / lookupImpl 可注入打桩（测试零联网）。
 * 依赖 00-parse 的 petErr。 */
const petHttps = require("https");
const petDns = require("dns");
const petNet = require("net");

const PET_FETCH_LIMITS = {
  totalMs: 20000,
  idleMs: 30000,
  maxHops: 3,
  urlMax: 512,
  manifestBytes: 256 * 1024,
  scriptBytes: 2 * 1024 * 1024,
  atlasBytes: 16 * 1024 * 1024,
  zipBytes: 20 * 1024 * 1024,   // codex-pet-share：单 ZIP 含 manifest+atlas（store 压缩=两者之和+开销）
};
const PET_FETCH_UA = "zcode-token-usage-statusbar-pet-library";
const PETDEX_REFERER = "https://petdex.dev/";
/* transport 拒绝里允许原样上抛的既有 petErr code（其余非 petErr 归 network / cancelled） */
const PET_FETCH_ERR_CODES = {};
["network", "timeout", "http_error", "too_large", "redirect_rejected", "cancelled", "unsupported_host",
  "unsafe_url"].forEach(function (c) { PET_FETCH_ERR_CODES[c] = true; });

function petFetchLimitBytes(kind) {
  if (kind === "manifest") return PET_FETCH_LIMITS.manifestBytes;
  if (kind === "script") return PET_FETCH_LIMITS.scriptBytes;
  if (kind === "atlas") return PET_FETCH_LIMITS.atlasBytes;
  if (kind === "zip") return PET_FETCH_LIMITS.zipBytes;
  return 0;
}

/* ---------- IP 分类 ---------- */

function petIpParseV4(str) {
  if (typeof str !== "string") return null;
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/* 返回 8 组 16 位字或 null（非法/带 scope）。支持 :: 缩写与尾部嵌入 IPv4。 */
function petIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = petIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + (((v4[0] << 8) | v4[1]).toString(16)) + ":" + (((v4[2] << 8) | v4[3]).toString(16));
  }
  const dc = s.indexOf("::");
  let head, tailParts;
  if (dc >= 0) {
    if (s.indexOf("::", dc + 2) >= 0) return null;
    const l = s.slice(0, dc);
    const r = s.slice(dc + 2);
    head = l ? l.split(":") : [];
    tailParts = r ? r.split(":") : [];
  } else {
    head = s.split(":");
    tailParts = [];
  }
  const fill = 8 - head.length - tailParts.length;
  if (fill < 0) return null;
  if (dc < 0 && fill !== 0) return null;
  const words = [];
  for (let i = 0; i < head.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(head[i])) return null;
    words.push(parseInt(head[i], 16));
  }
  for (let i = 0; i < fill; i++) words.push(0);
  for (let i = 0; i < tailParts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(tailParts[i])) return null;
    words.push(parseInt(tailParts[i], 16));
  }
  return words.length === 8 ? words : null;
}

function petIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + 192.0.2/24 TEST-NET
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；一切保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。 */
function petIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = petIpParseV4(ip);
  if (v4) return petIpV4Public(v4);
  const w = petIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [ (w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255 ];
  /* IPv6：白名单 2000::/3（全球单播）再排除 IANA 特殊用途段；IPv4 嵌入形只认两种前缀逐字相等的形态
   * （v4-mapped ::ffff:0:0/96、NAT64 64:ff9b::/96），且只认尾 32 位为公网。此前是黑名单式，漏放行一批非公网段
   * （第一轮审查 J-R1-MAIN-08）；第二轮 J-R2-MAIN-01 又指出前 6 个字必须逐字校验：只看第 6 字 = 0xFFFF 会把
   * fe80::ffff:x / fc00::ffff:x / ff02::ffff:x 这类尾 32 位像公网 IPv4 的链路本地、ULA、组播全部放行，
   * RFC 2765 SIIT ::ffff:0:0:0/96 也不是公网地址。 */
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||   // ::ffff:0:0/96
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);                     // 64:ff9b::/96
  if (v4Embedded) return petIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;                                   // 只认 2000::/3
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;                      // 2001::/23 IETF 保留（Teredo / benchmarking / ORCHID）
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;                            // 2001:db8::/32 文档
  if (w[0] === 0x2002) return false;                                              // 2002::/16 6to4（内嵌 IPv4 不可信）
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;                      // 3fff::/20 文档
  return true;
}

/* ---------- URL 路由校验 ---------- */

/* route = { hosts: [hostname...], pathRe: RegExp }；isRedirect=true 时违规统一 redirect_rejected。 */
/* 原始字符串预检（绝对 URL 与重定向 Location 共用）：new URL() 会把 /a/../b 归一成 /b、把 :443 抹掉、
 * 把 %2e 当成 .，归一化之后再查就全查不出来（第一轮审查 J-R1-MAIN-09；第二轮 J-R2-MAIN-04 指出重定向的
 * Location 同样必须先查原始串）。返回 detail，干净则返回 null。与 00-parse.petParseHttpsUrl 同口径。 */
function petRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit port";   // 绝对与协议相对（//）形态都查显式端口（J-R2F-02）
  return null;
}

function petAssertAllowedUrl(raw, route, isRedirect) {
  const code = isRedirect ? "redirect_rejected" : "unsafe_url";
  const bad = (detail) => petErr(code, detail);
  if (typeof raw !== "string" || !raw) throw bad("empty");
  if (raw.length > PET_FETCH_LIMITS.urlMax) throw bad("too long");
  const problem = petRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("parse"); }
  if (u.protocol !== "https:") throw bad("protocol");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (petNet.isIP(host)) throw bad("ip literal");
  const allowed = route && Array.isArray(route.hosts) && route.hosts.indexOf(host) >= 0;
  if (!allowed) throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "host " + host.slice(0, 60));
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot segment");
  }
  if (route.pathRe && !route.pathRe.test(u.pathname)) {
    throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "path");
  }
  return u;
}

/* ---------- DNS 守卫：解析结果与连接地址绑定 ---------- */

/* fake-ip 兼容（v554 隔离实例真机验收发现）：Clash / Mihomo / sing-box 等本机 TUN 代理的 fake-ip 模式下，
 * 系统解析器把**一切**域名都解析到 198.18.0.0/15（RFC 2544 基准测试段，公网不可路由），连接由本机
 * TUN 设备按域名截走。严格按 isPublicIp 判，会让这类网络环境下画廊安装必然失败（EPETDNS）。
 * 这里只对这一个段放行：它不是任何内网编址，普通网络下连过去也没有服务可达；端到端安全性仍由
 * TLS 主机名校验保证（握手不过就不会发出任何请求）。其余私网 / 回环 / 链路本地 / 组播 / 其它
 * 保留段照旧拒绝；解析结果里混进任何其它非公网地址也整条拒绝。isPublicIp 本身保持严格。 */
function petIsFakeIpV4(addr) {
  const v4 = petIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

function petMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || petDns.lookup;
  return function petGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EPETDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!petIsPublicIp(addr) && !petIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked " + String(addr || "?").slice(0, 40));
          e.code = "EPETDNS";
          cb(e);
          return;
        }
      }
      /* 按调用方要的形状回：Node ≥20 的 autoSelectFamily 默认开，net 连接时带 all:true 来要整个数组
       * （只回单个地址会得到 ERR_INVALID_IP_ADDRESS，v554 真机验收发现）；旧的二元形状照旧支持。 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EPETDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

/* ---------- 默认单跳传输（Node https） ---------- */

function petHttpsTransport(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal 无 removeEventListener */ }
      }
    };
    try {
      const u = new URL(urlStr);
      req = petHttps.get(u, { headers: reqOpts.headers, lookup: reqOpts.lookup, agent: false }, (res) => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanupSignal();
        resolve({
          statusCode: res.statusCode,
          headers: res.headers || {},
          stream: res,
          abort: () => { try { res.destroy(); } catch (e) { /* 已毁 */ } },
        });
      });
    } catch (e) { reject(e); return; }
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(e);
    });
    req.setTimeout(reqOpts.idleMs || PET_FETCH_LIMITS.idleMs, () => {
      req.destroy(petErr("timeout", "idle socket"));
    });
    if (reqOpts.signal) {
      onAbort = () => { try { req.destroy(petErr("cancelled")); } catch (e) { /* 已毁 */ } };
      if (reqOpts.signal.aborted) onAbort();
      else reqOpts.signal.addEventListener("abort", onAbort);
    }
  });
}

/* 读响应体：流式累计上限、空闲喂狗、signal 检查。 */
function petReadBody(res, limitBytes, onProgress, bumpIdle, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
    const declared = Number.isSafeInteger(declaredRaw) && declaredRaw > 0 ? declaredRaw : null;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(petErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(petErr("too_large", "stream")); return; }
      chunks.push(c);
      if (typeof onProgress === "function") { try { onProgress(received, declared); } catch (e) { /* 进度回调自吞 */ } }
      bumpIdle();
    });
    stream.on("end", () => {
      if (done) return;
      if (declared && received !== declared) finish(petErr("network", "incomplete"));
      else finish(null, Buffer.concat(chunks));
    });
    stream.on("aborted", () => finish(petErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(petErr("network", "closed before end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EPETDNS" ? petErr("network", "dns policy") : petErr("network", e && e.code ? e.code : "read"));
    });
  });
}

/* 有界下载：fetchBounded(url, {route, limitBytes, signal?, onProgress?, transport?, lookupImpl?,
 * maxHops?, totalMs?, idleMs?, referer?}) → Promise<{bytes, finalUrl, hops}>。
 * 每跳 assertAllowedUrl + transport 内每跳 guardedLookup；301/302/303/307/308 手动跟随 ≤maxHops。 */
function petFetchBounded(urlStr, opts) {
  opts = opts || {};
  const transport = opts.transport || petHttpsTransport;
  const maxHops = opts.maxHops != null ? opts.maxHops : PET_FETCH_LIMITS.maxHops;
  const totalMs = opts.totalMs != null ? opts.totalMs : PET_FETCH_LIMITS.totalMs;
  const idleMs = opts.idleMs != null ? opts.idleMs : PET_FETCH_LIMITS.idleMs;
  let totalTimer = null;
  let idleTimer = null;
  let abortCurrent = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
      reject(err);
    };
    totalTimer = setTimeout(() => fail(petErr("timeout", "total")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(petErr("timeout", "idle")), idleMs);
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    (async () => {
      try {
        let current = String(urlStr || "");
        const hops = [];
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw petErr("cancelled");
          const u = petAssertAllowedUrl(current, opts.route, hop > 0);
          hops.push(u.href);
          if (hop > maxHops) throw petErr("redirect_rejected", "too many redirects");
          bumpIdle();
          const headers = { "User-Agent": PET_FETCH_UA };
          if (opts.referer) headers["Referer"] = opts.referer;
          let res;
          try {
            res = await transport(u.href, {
              headers,
              lookup: petMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal,
              idleMs,
            });
          } catch (e) {
            /* transport 拒绝：petErr 原样上抛；cancelled（signal/destroy 语义）优先；其余归 network */
            if (e && typeof e.code === "string" && Object.prototype.hasOwnProperty.call(PET_FETCH_ERR_CODES, e.code)) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted)) throw petErr("cancelled");
            throw petErr("network", e && e.code ? String(e.code).slice(0, 40) : "transport");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && res.headers.location;
            if (!loc) throw petErr("http_error", "redirect without location");
            if (hop === maxHops) throw petErr("redirect_rejected", "too many redirects");
            const locRaw = String(loc);
            const locProblem = petRawUrlProblem(locRaw);   // 先查原始 Location，再做 URL 归一化（J-R2-MAIN-04）
            if (locProblem) throw petErr("redirect_rejected", locProblem);
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw petErr("redirect_rejected", "bad location"); }
            continue;
          }
          if (status !== 200) {
            const e = petErr("http_error", "status " + status);
            e.httpStatus = status;
            throw e;
          }
          const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > opts.limitBytes) {
            throw petErr("too_large", "content-length");
          }
          bumpIdle();
          const bytes = await petReadBody(res, opts.limitBytes, opts.onProgress, bumpIdle, opts.signal);
          settled = true;
          if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          abortCurrent = null;
          resolve({ bytes, finalUrl: hops[hops.length - 1], hops });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 长期库存储（specs/pet-library.md「存储层」，实现合同 §6，E）
 *
 * 库根 ~/.zcode/zusage-pets/（env ZUSAGE_PETS_DIR 覆盖，ZCODE_DESKTOP_HOME_DIR 定 home）：
 * 不写运行目录（install.py --remove 会 rmtree）、不写插件缓存、不写 asar。
 * 布局：index.json（权威索引，同目录 tmp + rename 原子替换）、config.json（05-config 所有）、
 * packages/<key>/gen-<n>/（不可变代际目录，gen 号取该键既有最大号 +1）、
 * tmp/stage-<pid>-<rand>/.owner（写入暂存 + 归属标记）、index.json.lock（跨进程锁）。
 *
 * 写序：校验完整 stage → rename 进 packages/<key>/gen-<n>（目标号唯一，绝不覆盖）
 * → 原子替换 index.json → 返回 → GC 旧代际（index 无引用且超龄才删）。
 * 并发：进程内 Promise 队列串行 + O_EXCL 锁文件（pid 存活主判据、30s 锁龄兜底，
 * rename 接管后必须核对内容，照 zupicoApply；锁内重读最新 index 再判定）。
 * Windows：rename 替换已存在文件是原子的（MOVEFILE_REPLACE_EXISTING），但目标被杀软/
 * 索引器瞬时占用会 EPERM/EBUSY —— 有界重试（照 runtime_lock._replace 语义）。
 * 崩溃恢复 recover() 幂等：只清自己 tmp/ 命名空间下带本进程风格 .owner 标记且超龄的
 * stage、超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏 = corrupt
 * fail-closed 保留原字节（不 GC）。GC/清理绝不碰库根之外的目录，也绝不删不认识的文件。
 * 顶层只声明（const/function），零副作用；错误一律 throw petErr(code, detail?)（00-parse）。
 * ------------------------------------------------------------------------- */

const petStoreFs = require("fs");
const petStorePath = require("path");
const petStoreOs = require("os");
const petStoreCrypto = require("crypto");

const PET_STORE_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // §5 冻结（v557 起上限 16，原 8）
const PET_STORE_GC_AGE_MS = 30 * 60 * 1000;      // stage/tmp 残留/gen 的超龄线：不确定则保留
const PET_STORE_LOCK_STALE_MS = 30000;           // 锁龄兜底接管（活写者的锁靠 pid 判据保护）
const PET_STORE_LOCK_TRIES = 40;                 // 有界等待 ≈4s，仍拿不到按 busy
const PET_STORE_LOCK_TICK_MS = 100;
const PET_STORE_REPLACE_RETRIES = 10;            // Windows rename 目标被占用的有界重试
const PET_STORE_STAGE_PREFIX = "stage-";         // 只清本命名空间：tmp/ 下以它开头
const PET_STORE_OWNER_NS = "pet-store";          // .owner 标记内容归属

/* 库根定位：env ZUSAGE_PETS_DIR 显式覆盖（测试隔离入口），支持 "~/x" 相对 home 展开；
 * 否则 <home>/.zcode/zusage-pets，home 取 ZCODE_DESKTOP_HOME_DIR || os.homedir()
 * （与账号管家 account-core.cjs:24 同款，测试可用 env 指到隔离目录）。 */
function petStoreDefaultRoot(env) {
  const e = env || process.env;
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petStoreOs.homedir();
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petStorePath.join(home, override.slice(2));
    return petStorePath.resolve(override);
  }
  return petStorePath.join(home, ".zcode", "zusage-pets");
}

function petStoreSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* 无 Atomics 就自旋让出无效，重试退化为立即 */ }
}

function petStoreSha256(buf) {
  return petStoreCrypto.createHash("sha256").update(buf).digest("hex");
}

/* 入参字节归一：Buffer 原样；ArrayBuffer/TypedArray 转 Buffer；其余 invalid。 */
function petStoreToBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(new Uint8Array(bytes));
  throw petErr("invalid", "bytes");
}

/* Windows 私有目录 ACL（照 account-core.cjs:153-171：只在目录根设一次可继承「仅当前用户」
 * FullControl ACE；$ErrorActionPreference=Stop，5s 超时，stdio ignore，失败抛出由调用方
 * 记日志不阻塞——权限收紧失败不该让素材库不可用）。child_process 是 Node 内置模块，
 * 函数内惰性 require（普通 Node 测试在非 win32 平台不会走到）。 */
function petStoreRestrictWindowsAccess(dir, log) {
  let cp;
  try { cp = require("child_process"); } catch (e) { return; }
  const program = petStorePath.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = New-Object System.Security.AccessControl.DirectorySecurity",
    "$acl.SetAccessRuleProtection($true,$false)",
    "$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    "$acl.AddAccessRule($rule)",
    "Set-Acl -LiteralPath $env:ZUSAGE_PETS_ACL_PATH -AclObject $acl",
  ].join("\n");
  try {
    cp.execFileSync(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      env: Object.assign({}, process.env, { ZUSAGE_PETS_ACL_PATH: dir }),
      windowsHide: true, timeout: 5000, stdio: "ignore",
    });
  } catch (e) { if (log) log("pet store: Windows ACL 设置失败（继续，权限维持默认）:", e && e.message); }
}

/* 建库根：mkdir 0700；win32 设 ACL；非 win32 权限不符再 chmod（不逐文件收紧，
 * 文件继承目录权限）。返回目录是否真实新建（首次用）。 */
function petStoreEnsureRoot(fsMod, root, log) {
  const existed = fsMod.existsSync(root);
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform === "win32") {
    if (!existed) petStoreRestrictWindowsAccess(root, log);
  } else if ((stat.mode & 0o777) !== 0o700) {
    fsMod.chmodSync(root, 0o700);
  }
}

/* O_EXCL 锁：pid 存活是主判据（kill(pid,0) ESRCH=死主；EPERM=活着但不同会话也算活），
 * 锁龄 30s 只兜进程清单不可得的场景；接管用 rename 原子覆盖死主锁，接管后核对内容
 * 是自己的 marker 才进临界区（两个竞争接管者先后 rename，后写者覆盖前者的标记）。
 * 有界等待 ≈4s，拿不到 throw busy。index.json.lock 与 config.json.lock 各护各的文件；
 * 既有锁序只有 index→config 一向（prune 在 index 锁内拿 config 锁），config 侧绝不
 * 反向拿 index 锁，无死锁。 */
function petStoreAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_STORE_LOCK_TRIES; i++) {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return lockPath;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw petErr("io_error", (e && e.message) || "lock");
      /* 先量锁龄，再单独解析内容：空 / 截断 / 非法 JSON 的锁是崩溃留下的（写在 openSync(wx) 与 writeFileSync
       * 之间），没有 pid 可查，只能按锁龄判——刚建的空锁（毫秒级）是在途持有者，超过阈值才接管。此前解析失败
       * 就跳过判定，锁会永久死锁（第一轮审查 J-R1-MAIN-05）。 */
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { /* 锁刚被释放：下一轮重试 */ }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { /* 空 / 截断 */ }
        if (!parsed) {
          stale = age > PET_STORE_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_STORE_LOCK_STALE_MS;
        }
      }
      if (stale) {
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) { /* 覆盖失败再走普通重试 */ }
      }
    }
    petStoreSleepSync(PET_STORE_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet store lock");
}

/* 只释放内容核对是自己 marker 的锁；崩溃残留留给下次接管（照 zupicoApply finally）。 */
function petStoreReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 同目录 tmp + rename 原子替换；Windows 上目标被瞬时占用（杀软/索引器/读者句柄）会
 * EPERM/EBUSY —— 有界重试（照 runtime_lock.py 的 os.replace 重试语义）。 */
function petStoreReplaceFile(fsMod, from, to) {
  let last = null;
  for (let i = 0; i < PET_STORE_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petStoreSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* 读 index.json：缺文件 = 全新空库（ok/revision 0）；解析/形状坏 = corrupt；
 * schemaVersion 非 1 = unsupported-schema。fail-closed：绝不按空库覆盖坏文件。 */
function petStoreReadIndex(fsMod, root) {
  const file = petStorePath.join(root, "index.json");
  let text;
  try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return { state: "ok", fresh: true, revision: 0, packages: [] };
    throw petErr("io_error", (e && e.message) || "read index");
  }
  let st;
  try { st = JSON.parse(text); } catch (e) { return { state: "corrupt" }; }
  if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt" };
  if (st.schemaVersion !== 1) return { state: "unsupported-schema" };
  if (!Array.isArray(st.packages) || typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) {
    return { state: "corrupt" };
  }
  for (let i = 0; i < st.packages.length; i++) {
    const p = st.packages[i];
    if (!p || typeof p !== "object" || !isPetKey(p.key) || typeof p.rev !== "number" || typeof p.gen !== "number" ||
        !p.manifest || typeof p.manifest.sha256 !== "string" || typeof p.manifest.bytes !== "number" ||
        !p.atlas || typeof p.atlas.sha256 !== "string" || typeof p.atlas.bytes !== "number") {
      return { state: "corrupt" };
    }
  }
  return { state: "ok", revision: st.revision, packages: st.packages };
}

/* index 条目 → §5 冻结的 pkg 形状（剥掉内部 gen 字段，回执/列表不泄内部布局）。 */
function petStorePublicPkg(p) {
  return {
    key: p.key, provider: p.provider, id: p.id, displayName: p.displayName,
    author: p.author == null ? null : p.author, license: p.license == null ? null : p.license,
    format: p.format, width: p.width, height: p.height, createdAt: p.createdAt, rev: p.rev,
    sourceUrl: p.sourceUrl == null ? null : p.sourceUrl,
    manifest: { name: p.manifest.name, sha256: p.manifest.sha256, bytes: p.manifest.bytes },
    atlas: { name: p.atlas.name, mime: p.atlas.mime, sha256: p.atlas.sha256, bytes: p.atlas.bytes },
  };
}

function petStoreTotalBytes(packages) {
  let sum = 0;
  for (let i = 0; i < packages.length; i++) sum += (packages[i].manifest.bytes || 0) + (packages[i].atlas.bytes || 0);
  return sum;
}

/* 写 index：tmp 与目标同目录（同卷，杜绝 EXDEV）+ rename 有界重试。写失败时 tmp
 * 自清；旧 index 仍指旧有效代际 —— 读者永远只见完整新旧之一。 */
function petStoreWriteIndexAtomic(fsMod, root, revision, packages) {
  const file = petStorePath.join(root, "index.json");
  const body = JSON.stringify({ schemaVersion: 1, revision: revision, packages: packages }, null, 2) + "\n";
  const tmp = file + ".tmp." + process.pid + "." + Date.now();
  fsMod.writeFileSync(tmp, body, "utf8");
  petStoreReplaceFile(fsMod, tmp, file);
}

/* packages/<key>/ 下既有 gen-<n> 最大号 +1（崩溃孤儿代际占过的号不复用）。 */
function petStoreNextGen(fsMod, pkgDir) {
  let max = 0;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return 1; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
  }
  return max + 1;
}

/* 递归删除（目录或文件）；逐项重试一次以扛 Windows 瞬时占用；失败上抛由调用方决定。 */
function petStoreRmPath(fsMod, target) {
  try {
    fsMod.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    petStoreSleepSync(50);
    fsMod.rmSync(target, { recursive: true, force: true });
  }
}

/* GC 单个键目录下无引用的 gen：只认 gen-<n> 命名；referenced = 该键当前 index 引用号集合。
 * index 非 ok 时不动任何 gen（没有引用真值，不确定则保留）。 */
function petStoreGcPackage(fsMod, pkgDir, referenced, cut) {
  /* cut = now() - GC 宽限（注入时钟算出）：此前这里写死 Date.now()，测试推进假时钟后孤儿代际不回收（J-R1-MAIN-15）；
   * 第二轮 J-R2-MAIN-02：installOnce 漏传 cut 时 undefined 比较恒 false → 刚被替换的旧代际被秒删。不确定则保留。 */
  if (!referenced || !Number.isFinite(cut)) return;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (!m) continue;   // 不认识的条目绝不碰
    if (referenced.has(parseInt(m[1], 10))) continue;
    const full = petStorePath.join(pkgDir, names[i]);
    try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
    try { petStoreRmPath(fsMod, full); } catch (e) { }
  }
}

/* §5：移除包时同步从 config.json 的 enabledCustomIds 剔除该键（最小改动：只替换该数组
 * 并 bump revision，其余字段原样保留；config 损坏/不可读 = 跳过不修——05-config 会
 * fail-closed，这里绝不重建）。写前拿 config.json.lock（与 05-config 同一把锁）并在锁内
 * 重读，防与 pet-config-set 互相覆盖；锁序恒 index→config 一向，无死锁。 */
function petStorePruneEnabledIds(fsMod, root, key) {
  const file = petStorePath.join(root, "config.json");
  let st;
  try { st = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }
  if (!st || typeof st !== "object" || !Array.isArray(st.enabledCustomIds)) return;
  const next = st.enabledCustomIds.filter((k) => k !== key);
  if (next.length === st.enabledCustomIds.length) return;
  const marker = JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  const lockPath = petStoreAcquireLock(fsMod, file + ".lock", marker);
  try {
    let fresh;
    try { fresh = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }   // 锁内重读，锁外读可能已错位
    if (!fresh || typeof fresh !== "object" || !Array.isArray(fresh.enabledCustomIds)) return;
    fresh.enabledCustomIds = fresh.enabledCustomIds.filter((k2) => k2 !== key);
    fresh.revision = (typeof fresh.revision === "number" ? fresh.revision : 0) + 1;
    const body = JSON.stringify(fresh, null, 2) + "\n";
    const tmp = file + ".tmp." + process.pid + "." + Date.now();
    fsMod.writeFileSync(tmp, body, "utf8");
    petStoreReplaceFile(fsMod, tmp, file);
  } finally {
    petStoreReleaseLock(fsMod, lockPath, marker);
  }
}

/* 长期库门面（合同 §6 冻结签名）。root 缺省取 petStoreDefaultRoot()；fs/now/log 可注入
 * （测试替身）。view/readAsset 是无锁读者（index 原子替换保证只见完整新旧之一）；
 * install/remove/recover 经进程内队列 + 跨进程锁串行。 */
function createPetStore(opts) {
  const o = opts || {};
  const fsMod = o.fs || petStoreFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petStorePath.resolve(o.root) : petStoreDefaultRoot(process.env);
  petStoreEnsureRoot(fsMod, root, log);
  let queue = Promise.resolve();

  function enqueue(job) {
    const run = queue.then(job, job);
    queue = run.then(function () { }, function () { });
    return run;
  }

  function lockMarker() {
    return JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  }

  function view() {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") return { state: st.state, revision: -1, packages: [], totalBytes: 0 };
    return {
      state: "ok", revision: st.revision,
      packages: st.packages.map(petStorePublicPkg),
      totalBytes: petStoreTotalBytes(st.packages),
    };
  }

  /* 安装/替换（合同 §6 input 形状）。语义：
   * - 同键同 manifest+atlas 哈希 → 幂等返回现有包（replaced:false，不写盘）；
   * - 同键不同哈希且未 replaceApproved → throw exists（detail 带 key/displayName/format）；
   * - replaceApproved 且 expectedRev 给定但既有包 rev 已变 → throw conflict（防 ABA）；
   * - 包数/总量超 caps → throw limit；
   * - signal 中止 → throw cancelled 且不留临时目录；
   * - 成功 → revision 单调 +1，旧代际留给超龄 GC。 */
  function installOnce(input) {
    if (!input || typeof input !== "object") throw petErr("invalid", "input");
    if (!isPetKey(input.key)) throw petErr("invalid", "key");
    if (input.signal && input.signal.aborted) throw petErr("cancelled");
    const mBytes = petStoreToBuffer(input.manifest && input.manifest.bytes);
    const aBytes = petStoreToBuffer(input.atlas && input.atlas.bytes);
    if (!mBytes.length || !aBytes.length) throw petErr("invalid", "empty bytes");
    const mSha = petStoreSha256(mBytes);
    const aSha = petStoreSha256(aBytes);
    if (input.manifest.sha256 && input.manifest.sha256 !== mSha) throw petErr("hash_mismatch", "manifest");
    if (input.atlas.sha256 && input.atlas.sha256 !== aSha) throw petErr("hash_mismatch", "atlas");
    if (typeof input.manifest.name !== "string" || !input.manifest.name ||
        input.manifest.name.indexOf("/") >= 0 || input.manifest.name.indexOf("\\") >= 0 ||
        input.manifest.name.indexOf("..") >= 0) throw petErr("invalid", "manifest name");
    if (typeof input.atlas.name !== "string" || !input.atlas.name ||
        input.atlas.name.indexOf("/") >= 0 || input.atlas.name.indexOf("\\") >= 0 ||
        input.atlas.name.indexOf("..") >= 0) throw petErr("invalid", "atlas name");

    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    let stageDir = null;
    try {
      const st = petStoreReadIndex(fsMod, root);   // 锁内重读：不信任锁外状态
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");

      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === input.key) { idx = i; break; }
      if (idx >= 0) {
        const ex = st.packages[idx];
        if (ex.manifest.sha256 === mSha && ex.atlas.sha256 === aSha &&
            ex.manifest.bytes === mBytes.length && ex.atlas.bytes === aBytes.length) {
          return { ok: true, revision: st.revision, package: petStorePublicPkg(ex), replaced: false };
        }
        if (!input.replaceApproved) {
          const err = petErr("exists");
          err.detail = { key: input.key, displayName: ex.displayName, format: ex.format };
          throw err;
        }
        if (input.expectedRev != null && input.expectedRev !== ex.rev) throw petErr("conflict", "package rev changed");
      } else if (input.expectedRev != null && input.expectedRev > 0) {
        /* 调用方带着「替换既有包 rev=N（N>0）」的预期来，包却不在了（异步下载期间被别的窗口删除）：不得静默复活（J-R2-MAIN-03）；
         * expectedRev === 0 表示 resolve 时包本就不存在，带 replaceApproved:true 的新包正常安装（J-R2F-01）。 */
        throw petErr("conflict", "package removed since resolve");
      }

      const isNew = idx < 0;
      if (st.packages.length + (isNew ? 1 : 0) > PET_STORE_CAPS.maxPackages) throw petErr("limit", "maxPackages");
      const replacedBytes = isNew ? 0 : st.packages[idx].manifest.bytes + st.packages[idx].atlas.bytes;
      if (petStoreTotalBytes(st.packages) - replacedBytes + mBytes.length + aBytes.length > PET_STORE_CAPS.maxTotalBytes) {
        throw petErr("limit", "maxTotalBytes");
      }

      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      const rev = st.revision + 1;
      const stageRel = PET_STORE_STAGE_PREFIX + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      stageDir = petStorePath.join(root, "tmp", stageRel);
      fsMod.mkdirSync(stageDir, { recursive: true });
      fsMod.writeFileSync(petStorePath.join(stageDir, ".owner"),
        JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS }), "utf8");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.manifest.name), mBytes);
      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.atlas.name), aBytes);
      // 完整性复核：字节在内存里刚哈希过，这里校验落盘尺寸一致（防截断写）。
      if (fsMod.statSync(petStorePath.join(stageDir, input.manifest.name)).size !== mBytes.length ||
          fsMod.statSync(petStorePath.join(stageDir, input.atlas.name)).size !== aBytes.length) {
        throw petErr("io_error", "stage size mismatch");
      }
      if (input.signal && input.signal.aborted) throw petErr("cancelled");

      const pkgDir = petStorePath.join(root, "packages", input.key);
      fsMod.mkdirSync(pkgDir, { recursive: true });
      const genNum = petStoreNextGen(fsMod, pkgDir);
      fsMod.renameSync(stageDir, petStorePath.join(pkgDir, "gen-" + genNum));
      stageDir = null;   // 已发布；此后失败只留 index 无引用的 gen，交给 GC
      const entry = {
        key: input.key,
        provider: typeof input.provider === "string" ? input.provider : "local",
        id: typeof input.id === "string" ? input.id : input.key,
        displayName: typeof input.displayName === "string" ? input.displayName : input.key,
        author: input.author == null ? null : input.author,
        license: input.license == null ? null : input.license,
        format: input.format === 2 ? 2 : 1,
        width: input.width, height: input.height,
        createdAt: now(), rev: rev, sourceUrl: input.sourceUrl == null ? null : input.sourceUrl,
        gen: genNum,
        manifest: { name: input.manifest.name, sha256: mSha, bytes: mBytes.length },
        atlas: { name: input.atlas.name, mime: input.atlas.mime || "application/octet-stream", sha256: aSha, bytes: aBytes.length },
      };
      const packages = st.packages.slice();
      if (idx >= 0) packages[idx] = entry; else packages.push(entry);
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);
      petStoreGcPackage(fsMod, pkgDir, new Set([genNum]), now() - PET_STORE_GC_AGE_MS);   // 旧代际留给宽限期内的无锁读者
      return { ok: true, revision: rev, package: petStorePublicPkg(entry), replaced: idx >= 0 };
    } finally {
      if (stageDir) { try { petStoreRmPath(fsMod, stageDir); } catch (e) { } }   // cancelled/io_error 不留临时目录
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function install(input) {
    return enqueue(function () { return installOnce(input); });
  }

  /* 移除：unpublish（index 先去掉条目）→ 删目标包目录（失败留待 GC）→
   * 从 config enabledCustomIds 剔除（§5）。expectedRev 是库 revision（st.revision，
   * 与 view 帧/回执里的 revision 一致；包自身的 rev 只用于 install/replace 的 ABA 判定），
   * 不符 throw conflict；键不存在 throw not_found。只删这一个键的目录。 */
  function removeOnce(key, expectedRev) {
    if (!isPetKey(key)) throw petErr("invalid", "key");
    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    try {
      const st = petStoreReadIndex(fsMod, root);
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");
      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { idx = i; break; }
      if (idx < 0) throw petErr("not_found", key);
      if (st.revision !== expectedRev) throw petErr("conflict", "revision");
      const packages = st.packages.slice();
      packages.splice(idx, 1);
      const rev = st.revision + 1;
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);   // 先 unpublish
      try { petStoreRmPath(fsMod, petStorePath.join(root, "packages", key)); } catch (e) { log("pet store: remove dir failed:", e && e.message); }
      try { petStorePruneEnabledIds(fsMod, root, key); } catch (e) { log("pet store: prune enabledCustomIds failed:", e && e.message); }
      return { ok: true, revision: rev };
    } finally {
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function remove(key, expectedRev) {
    return enqueue(function () { return removeOnce(key, expectedRev); });
  }

  /* 读图集字节：包在库但 gen 文件读不到（被外部清掉）→ null；index 非 ok → fail-closed。 */
  function readAsset(key) {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") throw petErr(st.state === "corrupt" ? "corrupt" : "unsupported_schema", "index.json");
    let entry = null;
    for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { entry = st.packages[i]; break; }
    if (!entry) return null;
    let bytes;
    try {
      bytes = fsMod.readFileSync(petStorePath.join(root, "packages", key, "gen-" + entry.gen, entry.atlas.name));
    } catch (e) { return null; }
    return { bytes: bytes, mime: entry.atlas.mime, sha256: entry.atlas.sha256, name: entry.atlas.name };
  }

  /* 启动恢复（幂等，可重复调）：清超龄的 stage（必须带本命名空间 .owner 标记）、
   * 超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏只清 tmp 不动 gen。
   * 全程在锁内，且绝不碰 tmp/packages 之外或不符合命名的东西。 */
  function recover() {
    return enqueue(function () {
      const marker = lockMarker();
      const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
      try {
        const st = petStoreReadIndex(fsMod, root);
        const cut = now() - PET_STORE_GC_AGE_MS;
        const tmpDir = petStorePath.join(root, "tmp");
        let names = null;
        try { names = fsMod.readdirSync(tmpDir); } catch (e) { }
        if (names) {
          for (let i = 0; i < names.length; i++) {
            if (names[i].indexOf(PET_STORE_STAGE_PREFIX) !== 0) continue;
            const full = petStorePath.join(tmpDir, names[i]);
            let okOwner = false, old = false;
            try {
              const stat = fsMod.statSync(full);
              old = stat.mtimeMs <= cut;
              const owner = JSON.parse(fsMod.readFileSync(petStorePath.join(full, ".owner"), "utf8"));
              okOwner = owner && owner.ns === PET_STORE_OWNER_NS;
            } catch (e) { }
            if (old && okOwner) { try { petStoreRmPath(fsMod, full); } catch (e2) { } }
          }
        }
        // root 下的 index tmp 残留（只认自己的前缀，超龄才删）
        let rootNames = null;
        try { rootNames = fsMod.readdirSync(root); } catch (e) { }
        if (rootNames) {
          for (let i = 0; i < rootNames.length; i++) {
            if (rootNames[i].indexOf("index.json.tmp.") !== 0) continue;
            const full = petStorePath.join(root, rootNames[i]);
            try { if (fsMod.statSync(full).mtimeMs <= cut) petStoreRmPath(fsMod, full); } catch (e) { }
          }
        }
        if (st.state === "ok") {
          const ref = new Map();   // key -> Set(gen)
          for (let i = 0; i < st.packages.length; i++) {
            const p = st.packages[i];
            if (!ref.has(p.key)) ref.set(p.key, new Set());
            ref.get(p.key).add(p.gen);
          }
          const pkgRoot = petStorePath.join(root, "packages");
          let keys = null;
          try { keys = fsMod.readdirSync(pkgRoot); } catch (e) { }
          if (keys) {
            for (let i = 0; i < keys.length; i++) {
              const refSet = ref.get(keys[i]) || new Set();
              petStoreGcPackage(fsMod, petStorePath.join(pkgRoot, keys[i]), refSet, cut);
            }
            // index 已无此键 → 整键目录内 gen 全部无引用，逐个走超龄判定
            for (let i = 0; i < keys.length; i++) {
              if (ref.has(keys[i])) continue;
              const dir = petStorePath.join(pkgRoot, keys[i]);
              let gens = null;
              try { gens = fsMod.readdirSync(dir); } catch (e) { }
              if (!gens) continue;
              for (let j = 0; j < gens.length; j++) {
                if (!/^gen-(\d+)$/.test(gens[j])) continue;
                const full = petStorePath.join(dir, gens[j]);
                try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
                try { petStoreRmPath(fsMod, full); } catch (e2) { }
              }
              try {
                if (fsMod.readdirSync(dir).length === 0 && fsMod.statSync(dir).mtimeMs <= cut) petStoreRmPath(fsMod, dir);
              } catch (e) { }
            }
          }
        }
      } finally {
        petStoreReleaseLock(fsMod, lockPath, marker);
      }
    });
  }

  function dispose() {
    /* 释放引用：在途 job 由队列自然排干（同步 job 无法中断）；重启后由新实例 recover 接管。 */
    queue = Promise.resolve();
  }

  return { view: view, install: install, remove: remove, readAsset: readAsset, recover: recover, dispose: dispose };
}
/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 宠物配置（specs/pet-library.md「配置」，实现合同 §5/§6，E）
 *
 * config.json（库根）= 跨窗口共享的活跃配置，主进程权威 + revision CAS：
 *   {schemaVersion:1, revision, enabledCustomIds:[], placement, lookEnabled, hoverEnabled,
 *    radius, scalePercent, freePositions}
 * patch 只许 §5 白名单键（不含 schemaVersion/revision，多余键 invalid）；值域校验全在这里。
 * 缺文件 = 默认值，首次读取即写入（幂等，默认保持——老用户/新用户默认行为不变）；
 * 文件损坏 = corrupt fail-closed 保留原字节，绝不默默重建。
 * 并发：config.json.lock（O_EXCL，pid 存活 + 30s 龄兜底接管，照 zupicoApply）；
 * 04-store 的 prune 在 index 锁内拿同一把 config 锁（锁序恒 index→config，无死锁）。
 * 本分片自足：不调用 04-store 的内部函数（跨分片只走合同 §6 冻结的 createPetStore /
 * createPetConfig），因此锁/原子替换在这里有小段同型实现。顶层只声明，零副作用。
 * ------------------------------------------------------------------------- */

const petCfgFs = require("fs");
const petCfgPath = require("path");
const petCfgOs = require("os");

const PET_CFG_LOCK_STALE_MS = 30000;
const PET_CFG_LOCK_TRIES = 40;
const PET_CFG_LOCK_TICK_MS = 100;
const PET_CFG_REPLACE_RETRIES = 10;
const PET_CFG_NS = "pet-config";

/* §5 冻结默认（与合同 JSON 一字不差）。 */
function petConfigDefaults() {
  return {
    schemaVersion: 1, revision: 0,
    enabledCustomIds: [],
    placement: "composer",
    lookEnabled: true, hoverEnabled: true,
    radius: 220, scalePercent: 100,
    freePositions: {},
  };
}

const PET_CFG_PATCH_KEYS = {
  enabledCustomIds: true, placement: true, lookEnabled: true, hoverEnabled: true,
  radius: true, scalePercent: true, freePositions: true,
};

/* patch 校验与归一：返回只含合法键的子集对象；违规 throw invalid（detail=键名）。
 * - enabledCustomIds：数组 ≤16（v557 起原 8）、元素全是合法键（isPetKey）、不重复；
 * - placement ∈ {"composer","free"}；
 * - lookEnabled/hoverEnabled 严格布尔；
 * - radius 整数 100–500；scalePercent 整数 50–150；
 * - freePositions：≤32 项，键=合法键，值恰为 {nx,ny} 且各是 [0,1] 有限数。 */
function petConfigValidatePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw petErr("invalid", "patch");
  const out = {};
  const keys = Object.keys(patch);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!Object.prototype.hasOwnProperty.call(PET_CFG_PATCH_KEYS, k)) throw petErr("invalid", k);   // 含 schemaVersion/revision 与继承键名一并拒绝
    const v = patch[k];
    if (k === "enabledCustomIds") {
      if (!Array.isArray(v) || v.length > 16) throw petErr("invalid", k);   // v557 起上限 16（原 8）
      const seen = new Set();
      for (let j = 0; j < v.length; j++) {
        const id = v[j];
        if (typeof id !== "string" || !isPetKey(id)) throw petErr("invalid", k);
        if (seen.has(id)) throw petErr("invalid", k + ":duplicate");
        seen.add(id);
      }
      out[k] = v.slice();
    } else if (k === "placement") {
      if (v !== "composer" && v !== "free") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "lookEnabled" || k === "hoverEnabled") {
      if (typeof v !== "boolean") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "radius") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 100 || v > 500) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "scalePercent") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 50 || v > 150) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "freePositions") {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw petErr("invalid", k);
      const fks = Object.keys(v);
      if (fks.length > 32) throw petErr("invalid", k + ":too-many");
      const fp = {};
      for (let j = 0; j < fks.length; j++) {
        const fk = fks[j];
        if (!isPetKey(fk)) throw petErr("invalid", k + ":key");
        const pos = v[fk];
        if (!pos || typeof pos !== "object" || Array.isArray(pos)) throw petErr("invalid", k + ":value");
        const pk = Object.keys(pos);
        if (pk.length !== 2 || pk.indexOf("nx") < 0 || pk.indexOf("ny") < 0) throw petErr("invalid", k + ":value");
        const nx = pos.nx, ny = pos.ny;
        if (typeof nx !== "number" || !isFinite(nx) || nx < 0 || nx > 1) throw petErr("invalid", k + ":nx");
        if (typeof ny !== "number" || !isFinite(ny) || ny < 0 || ny > 1) throw petErr("invalid", k + ":ny");
        fp[fk] = { nx: nx, ny: ny };
      }
      out[k] = fp;
    }
  }
  return out;
}

/* 存量 config 的读侧校验（宽容未知键做前向兼容，已知键逐个验型）。 */
function petConfigCheckStored(st) {
  if (!st || typeof st !== "object" || Array.isArray(st)) return false;
  if (typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) return false;
  if (!Array.isArray(st.enabledCustomIds) || st.enabledCustomIds.length > 16) return false;
  for (let i = 0; i < st.enabledCustomIds.length; i++) if (!isPetKey(st.enabledCustomIds[i])) return false;
  if (st.placement !== "composer" && st.placement !== "free") return false;
  if (typeof st.lookEnabled !== "boolean" || typeof st.hoverEnabled !== "boolean") return false;
  if (typeof st.radius !== "number" || !Number.isInteger(st.radius) || st.radius < 100 || st.radius > 500) return false;
  if (typeof st.scalePercent !== "number" || !Number.isInteger(st.scalePercent) || st.scalePercent < 50 || st.scalePercent > 150) return false;
  if (!st.freePositions || typeof st.freePositions !== "object" || Array.isArray(st.freePositions)) return false;
  const fks = Object.keys(st.freePositions);
  if (fks.length > 32) return false;
  for (let i = 0; i < fks.length; i++) {
    if (!isPetKey(fks[i])) return false;
    const pos = st.freePositions[fks[i]];
    if (!pos || typeof pos !== "object") return false;
    if (typeof pos.nx !== "number" || !isFinite(pos.nx) || pos.nx < 0 || pos.nx > 1) return false;
    if (typeof pos.ny !== "number" || !isFinite(pos.ny) || pos.ny < 0 || pos.ny > 1) return false;
  }
  return true;
}

function petCfgSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { }
}

/* 同目录 tmp + rename 原子替换；Windows EPERM/EBUSY 有界重试（照 runtime_lock 语义）。 */
function petCfgReplaceFile(fsMod, from, to) {
  let last = null;
  for (let i = 0; i < PET_CFG_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petCfgSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* O_EXCL 锁（照 zupicoApply：pid 存活主判据 + 30s 龄兜底 + 接管后内容核对）。 */
function petCfgAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_CFG_LOCK_TRIES; i++) {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return lockPath;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw petErr("io_error", (e && e.message) || "lock");
      /* 先量锁龄，再单独解析内容：空 / 截断 / 非法 JSON 的锁是崩溃留下的（写在 openSync(wx) 与 writeFileSync
       * 之间），没有 pid 可查，只能按锁龄判——刚建的空锁（毫秒级）是在途持有者，超过阈值才接管。此前解析失败
       * 就跳过判定，锁会永久死锁（第一轮审查 J-R1-MAIN-05）。 */
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { /* 锁刚被释放：下一轮重试 */ }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { /* 空 / 截断 */ }
        if (!parsed) {
          stale = age > PET_CFG_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_CFG_LOCK_STALE_MS;
        }
      }
      if (stale) {
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) { }
      }
    }
    petCfgSleepSync(PET_CFG_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet config lock");
}

function petCfgReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 建库根（仅 mkdir 0700 / 非 win32 chmod；win32 的目录根 ACL 由 04-store 统一设一次，
 * 服务层 createPetLibraryDefault 总是同时装配 store+config，不重复起 PowerShell）。 */
function petCfgEnsureRoot(fsMod, root) {
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform !== "win32" && (stat.mode & 0o777) !== 0o700) fsMod.chmodSync(root, 0o700);
}

/* 库根定位：与 04-store.petStoreDefaultRoot 同款（env ZUSAGE_PETS_DIR 覆盖 + ~ 展开；
 * ZCODE_DESKTOP_HOME_DIR 定 home）。本分片自足复制，独立加载（无 04-store）也能定位。 */
function petCfgDefaultRoot(env) {
  const e = env || process.env;
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petCfgOs.homedir();
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petCfgPath.join(home, override.slice(2));
    return petCfgPath.resolve(override);
  }
  return petCfgPath.join(home, ".zcode", "zusage-pets");
}

/* 配置门面（合同 §6 冻结签名）。root 缺省同库根；fs/now 可注入。 */
function createPetConfig(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const now = o.now || Date.now;

  /* 只读解析（不拿锁、不落盘）：缺文件返回 null；损坏/未来 schema = fail-closed 状态。
   * set() 在锁内用它重读——不能调 get()，get() 的首次落盘也要拿同一把锁（同一进程内不可重入）。 */
  function readState() {
    const file = petCfgPath.join(root, "config.json");
    let text;
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
      if (e && e.code !== "ENOENT") throw petErr("io_error", (e && e.message) || "read config");
      return null;
    }
    let st;
    try { st = JSON.parse(text); } catch (e) { return { state: "corrupt", revision: -1, config: null }; }
    if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt", revision: -1, config: null };
    if (st.schemaVersion !== 1) return { state: "unsupported-schema", revision: -1, config: null };
    if (!petConfigCheckStored(st)) return { state: "corrupt", revision: -1, config: null };
    return { state: "ok", revision: st.revision, config: st };
  }

  /* 读：缺文件 = 默认值并落盘（首次读取即写入，幂等）。
   * 首次落盘在 config.json.lock 内做并二次检查：此前无锁地 tmp+rename，会把并发 set() 刚写出的
   * revision:1 整份盖回默认值（第一轮审查 J-R1-MAIN-15）。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const st = readState();
    if (st !== null) return st;
    const file = petCfgPath.join(root, "config.json");
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
    const lockPath = petCfgAcquireLock(fsMod, file + ".lock", marker);
    try {
      const fresh = readState();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const cfg = petConfigDefaults();
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      petCfgReplaceFile(fsMod, tmp, file);
      return { state: "ok", revision: 0, config: cfg };
    } finally { petCfgReleaseLock(fsMod, lockPath, marker); }
  }

  /* CAS 写：锁内重读 → revision 比对 → 合并 patch → revision+1 原子写。
   * 参数校验失败也返回 rejected promise（契约：set 恒返回 Promise）。 */
  function set(expectedRevision, patch) {
    let valid;
    try {
      valid = petConfigValidatePatch(patch);   // 先验参，不碰磁盘
    } catch (e) { return Promise.reject(e); }
    return new Promise(function (resolve, reject) {
      const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
      let lockPath;
      try {
        lockPath = petCfgAcquireLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      } catch (e) { reject(e); return; }
      try {
        let cur = readState();
        if (cur === null) cur = { state: "ok", revision: 0, config: petConfigDefaults() };   // 缺文件：以默认值为基底直接写出 revision 1
        if (cur.state === "corrupt") throw petErr("corrupt", "config.json");
        if (cur.state === "unsupported-schema") throw petErr("unsupported_schema", "config.json");
        const base = cur.config || petConfigDefaults();
        if (base.revision !== expectedRevision) throw petErr("conflict", "revision");
        const merged = Object.assign({}, base, valid);
        merged.schemaVersion = 1;
        merged.revision = base.revision + 1;
        const file = petCfgPath.join(root, "config.json");
        const tmp = file + ".tmp." + process.pid + "." + now();
        fsMod.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
        petCfgReplaceFile(fsMod, tmp, file);
        resolve({ ok: true, revision: merged.revision, config: merged });
      } catch (e) {
        reject(e);
      } finally {
        petCfgReleaseLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      }
    });
  }

  return { get: get, set: set };
}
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
    const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: entry.provider === "local" });
    if (mout.legacyV2Normalized && entry.warnings.indexOf("legacy_v2_normalized") < 0) entry.warnings.push("legacy_v2_normalized");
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
        const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: true });
        const entry = {
          provider: "local", id: mout.id, key: petKeyOf("local", mout.id), ref: null, kind: "local",
          source: "local", warnings: mout.legacyV2Normalized ? ["legacy_v2_normalized"] : [],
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
      petFs.mkdirSync(petPath.dirname(f), { recursive: true });
      petFs.writeFileSync(f + ".tmp", JSON.stringify(st, null, 2) + "\n", "utf8");
      let done = false, last = null;   // Windows 上目标被瞬时占用：与 04-store 的有界重试同款
      for (let i = 0; i < 10 && !done; i++) {
        try { petFs.renameSync(f + ".tmp", f); done = true; }
        catch (eR) { last = eR; petStoreSleepSync(50 + i * 25); }
      }
      if (!done) throw last || new Error("rename failed");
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
    if (extHandle && petBhvExtHasAction(action)) {
      return extHandle(action, req, wc);   // G 扩展动作（bhv/sleep/anim/notify/env/chat）：键集校验在分发器内（接口 §11.2）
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
      try { extDispose(); } catch (e) { log("pet ext dispose failed:", e && e.message); }   // G 扩展子服务（bhv/notify/env/chat）统一回收
    }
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
      if (!/^[A-Za-z0-9+/=]*$/.test(b64)) return Promise.reject(new Error("bad b64"));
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
  /* G 扩展上下文（specs/smart-pet-config.md §5/§6）：bhv/sleep/anim 本分片处理，notify/env/chat
   * 由各自分片的工厂惰性创建；o.deps 是 inject-main 注入的宿主能力（全部可选，旧 loader 缺失
   * → caps supported:false + reason:"restart-required"）。子服务装配期零 I/O。 */
  const ext = petBhvExtAssemble({
    root: root,
    store: null,   // 行为 sidecar 存储由分发器惰性建（与素材库 store 是两个事务域）
    config: config,
    push: push,
    deliver: o.deliver,
    broadcast: broadcast,
    log: log,
    now: o.now,
    electron: electron,
    deps: o.deps,
  });
  return Object.assign(createPetLibrary({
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
  }), { onDbEvent: ext.onDbEvent });   // addendum：inject-main fireDbEvent（watchDb 去抖）→ 通知服务转发管道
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
/* 07-builtin-asset.cjs（v558）——内置素材包字节（specs/pet-library.md「内置素材包」）。
 * 智谱娘 · 小谱 V2 包（pet.json + spritesheet.webp 的 zip）以 base64 原样内嵌：旧版解包器只放行
 * .py/.cjs/.js 顶层文件，.zip 不能进插件包，内嵌是唯一不放宽契约的分发形态。字节完整性由
 * 06-service seedBuiltinPackage 的 SHA-256 钉死（解码后应等于下方源 zip 的 sha256）。
 * 素材来源与公开分发授权：THIRD_PARTY_NOTICES.md「智谱娘 · 小谱」节（维护者 2026-12-03 决定）。 */
const PET_BUILTIN_ZIP_B64 =
  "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";
/* ---------------------------------------------------------------------------
 * 08-behavior-config.cjs（G）——行为配置 sidecar 纯逻辑（specs/smart-pet-config.md §1/§2，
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
  "whisper.autoAI": PET_BHV_T_BOOL, "whisper.dailyMax": petBhvTInt(0, 100), "whisper.aiDream": PET_BHV_T_BOOL,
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
    autoAI: PET_BHV_T_BOOL, dailyMax: petBhvTInt(0, 100), aiDream: PET_BHV_T_BOOL,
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
/* ---------------------------------------------------------------------------
 * 09-behavior-store.cjs（G）——行为配置 sidecar 存储（specs/smart-pet-config.md §3，
 * 冻结接口 §4）：文件 <库根>/behavior-config.json（与 05-config 的 config.json 同根不同文件、
 * 不同锁 behavior-config.json.lock、不同事务域）。锁/原子替换/库根复用 05-config 既有同作用域
 * helper（petCfgAcquireLock/petCfgReleaseLock/petCfgReplaceFile/petCfgEnsureRoot/petCfgDefaultRoot）；
 * JSON 解析复用 00-parse 的 parsePetJson（重复键/原型键/NaN·Infinity 文法级拒绝）。
 * 纪律：缺文件 = 默认值锁内首建（幂等）；损坏/未知 schemaVersion = 显式报错 + 安全备份
 * .corrupt-<时间戳>（同内容只备一次），绝不按默认值覆盖；读侧 0600 自愈；写入恒 0600。
 * set 恒返回 Promise（resolve {ok,…}，不 reject）。dispose 无定时器/监听器，幂等占位。
 * ------------------------------------------------------------------------- */

const PET_BHV_FILE = "behavior-config.json";
const PET_BHV_NS = "pet-behavior";
const PET_BHV_FILE_MAX_BYTES = 262144;

function petBhvStoreCreate(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const filePath = petCfgPath.join(root, PET_BHV_FILE);
  let lastBackupKey = null;   // 同内容的损坏态只备份一次（重复 get 不刷备份文件）
  /* 读缓存（集成裁决）：键 = (mtimeMs, size, ino)。sidecar 只经 set() 的原子替换或外部编辑改变，键不变即内容
   * 不变。通知服务在每次 DB 写入事件都读一次 notification 开关（specs/smart-pet-quota-notify.md 的 onDbEvent），
   * 有此缓存时「通知关闭」= 每事件一次 statSync，不再整读 + 严格校验。缺文件/读失败/损坏不缓存；
   * 注入的假 fs 缺这些数值字段时不缓存（键为空）。 */
  let cacheKey = "", cacheVal = null;
  function statKeyOf(st) {
    const a = st.mtimeMs, b = st.size, c = st.ino;
    if (typeof a !== "number" || !Number.isFinite(a) || typeof b !== "number" || typeof c !== "number") return "";
    return a + ":" + b + ":" + c;
  }

  function fail(code, detail) { throw petErr(code, detail); }

  function storeErr(e) {
    return { ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" };
  }

  /* 损坏内容取证备份：behavior-config.json.corrupt-<时间戳>-<pid>，内容 = 原字节；
   * 备份失败只记日志——绝不因备份失败改报其它错或改写原文件。 */
  function backupCorrupt(text) {
    if (text === lastBackupKey) return;
    lastBackupKey = text;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(filePath + ".corrupt-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet behavior sidecar backup failed:", e && e.message); }
  }

  /* 内部读（不建根、不拿锁）：缺文件 = null；空/半写/截断/重复键/坏形状 = corrupt；
   * schemaVersion 在场但 !== 1 = unsupported_schema（接口 §4：显式报错 + 备份，不降级写）。 */
  function readDoc() {
    let st;
    try { st = fsMod.statSync(filePath); } catch (e) {
      if (e && e.code === "ENOENT") return null;
      fail("io_error", (e && e.message) || "stat behavior sidecar");
    }
    if (!st.isFile()) fail("corrupt", "not a regular file");
    if (st.size > PET_BHV_FILE_MAX_BYTES) fail("corrupt", "sidecar too large");   // 超界不读入内存；原字节本就不动
    const key = statKeyOf(st);
    if (key && key === cacheKey && cacheVal) return cacheVal;
    let text;
    try { text = fsMod.readFileSync(filePath, "utf8"); } catch (e) { fail("io_error", (e && e.message) || "read behavior sidecar"); }
    if (text.length > PET_BHV_FILE_MAX_BYTES) fail("corrupt", "sidecar too large");
    if (process.platform !== "win32" && (st.mode & 0o077)) {
      try { fsMod.chmodSync(filePath, 0o600); } catch (e2) { /* 权限自愈失败不阻塞读 */ }
    }
    let doc;
    try { doc = parsePetJson(text); } catch (e) { backupCorrupt(text); fail("corrupt", "parse"); }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) { backupCorrupt(text); fail("corrupt", "not an object"); }
    if (!Object.prototype.hasOwnProperty.call(doc, "schemaVersion")) { backupCorrupt(text); fail("corrupt", "no schemaVersion"); }
    if (doc.schemaVersion !== 1) { backupCorrupt(text); fail("unsupported_schema", String(doc.schemaVersion)); }
    if (!petBhvValidateDoc(doc)) { backupCorrupt(text); fail("corrupt", "strict validation"); }
    const out = { revision: doc.revision, doc: doc };
    if (key) { cacheKey = key; cacheVal = out; }
    return out;
  }

  /* 同目录 tmp（0600）+ rename 原子替换；读者只见完整新旧之一，断电不留半写目标。 */
  function writeDoc(doc) {
    const body = JSON.stringify(doc, null, 2) + "\n";
    const tmp = filePath + ".tmp." + process.pid + "." + now();
    fsMod.writeFileSync(tmp, body, { encoding: "utf8", mode: 0o600 });
    petCfgReplaceFile(fsMod, tmp, filePath);
  }

  /* 读：缺文件 = 默认值锁内首建（与 05-config 同款防并发覆盖：无锁 tmp+rename 会把并发
   * set() 刚写出的 revision:1 盖回默认值）。损坏/未知 schema 抛 petErr，由服务层映射回执。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const cur = readDoc();
    if (cur !== null) return cur;
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_BHV_NS });
    const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
    try {
      const fresh = readDoc();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const cfg = petBhvDefaults();
      writeDoc(cfg);
      return { revision: 0, doc: cfg };
    } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
  }

  /* CAS 写：验参（不碰磁盘）→ 锁内重读 → revision 比对（conflict 附当前权威）→ 应用 →
   * 跨字段与整文档严格校验 → revision+1 原子写（0600）。schemaVersion!==1 / 损坏：报错不写。 */
  function set(expectedRevision, patch) {
    return new Promise(function (resolve) {
      try {
        if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 0) fail("invalid", "expectedRevision");
        const norm = petBhvNormalizePatch(patch);
        if (!norm.ok) { resolve({ ok: false, error: "invalid", invalidKeys: norm.invalidKeys }); return; }
        petCfgEnsureRoot(fsMod, root);
        const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_BHV_NS });
        const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
        try {
          let cur;
          try { cur = readDoc(); } catch (e) { resolve(storeErr(e)); return; }
          const base = cur !== null ? cur.doc : petBhvDefaults();
          const baseRev = cur !== null ? cur.revision : 0;
          if (baseRev !== expectedRevision) { resolve({ ok: false, error: "conflict", revision: baseRev, doc: base }); return; }
          const merged = petBhvApplyPatch(base, patch);
          merged.schemaVersion = 1;
          merged.revision = baseRev + 1;
          if (!(merged.sleep && typeof merged.sleep === "object" && merged.sleep.dreamMax > merged.sleep.dreamMin)) {
            resolve({ ok: false, error: "invalid", invalidKeys: ["sleep.dreamMax"] }); return;
          }
          if (!petBhvValidateDoc(merged)) { resolve({ ok: false, error: "invalid", invalidKeys: ["doc"] }); return; }
          writeDoc(merged);
          cacheKey = ""; cacheVal = null;   // 刚写过：下次 get 按 新 mtime 重读（不猜新键）
          resolve({ ok: true, revision: merged.revision, doc: merged });
        } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
      } catch (e) { resolve(storeErr(e)); }
    });
  }

  /* 本存储无定时器/无监听器/无句柄：dispose 幂等占位（disposed 语义归服务层）。 */
  function dispose() { }

  /* 只读窥视（集成裁决）：不建根、不建文件、不拿锁——缺文件返回默认值（revision 0）。通知/环境/聊天服务
   * 在每次 DB 写入事件读一次开关（specs/smart-pet-quota-notify.md），不能让「用户从未打开过宠物设置」的
   * 机器凭空长出一个 sidecar；损坏/未知 schema 与 get 同样抛错，由调用方按能力不可用处理。 */
  function peek() {
    const cur = readDoc();
    return cur !== null ? cur : { revision: 0, doc: petBhvDefaults() };
  }

  return { get: get, peek: peek, set: set, dispose: dispose };
}
/* ---------------------------------------------------------------------------
 * 10-behavior-service.cjs（G）——行为服务与扩展分发器（specs/smart-pet-config.md §4–§6，
 * 冻结接口 §2/§3/§11.2 + 主 Agent addendum）：
 * - 行为服务 petBhvServiceCreate(ctx)：pet-lib-bhv-get/-set、pet-lib-sleep-set、pet-lib-anim-list。
 *   睡眠权威表内存态（重启全醒、epoch 防迟到、不持久）；bhv 帧经 ctx.broadcast 广播全部可信窗口，
 *   缺则退化只推发起窗；primarySpeaker 主进程只按「偏好键是否醒着」判定（不做花名册推断，
 *   同舞台稳定顺序兜底归渲染端 zuPetBhv.primarySpeaker）。
 * - 扩展分发器：PET_EXT_REQ_KEYS 惰性合并各角色自声明的键表（E/F/H 分片在本分片之后拼接，
 *   顶层即时 typeof 会踩 const TDZ，必须延到调用期）；petExtHandle/petExtDisposeAll/petExtOnDbEvent
 *   由 06-service 的最小挂钩调用（deps.extHandle/extDispose 绑定 per-instance ctx）。
 * - onDbEvent：inject-main fireDbEvent（watchDb 去抖回调）→ petLibrary.onDbEvent → 通知服务转发；
 *   服务缺席 no-op、dispose 后 no-op。
 * 顶层只声明，零副作用；回执错误一律 petLibEnvelope 风格，不泄内部细节。
 * ------------------------------------------------------------------------- */

const PET_BHV_REQ_KEYS = {
  "pet-lib-bhv-get": ["action", "requestId"],
  "pet-lib-bhv-set": ["action", "requestId", "expectedRevision", "patch"],
  "pet-lib-sleep-set": ["action", "requestId", "petKey", "state", "epoch"],
  "pet-lib-anim-list": ["action", "requestId"],
};

/* 扩展键表惰性合并：E/F/H 分片声明各自的 PET_*_REQ_KEYS（const，且拼接序在本分片之后），
 * 只有在本函数被调用时（请求期，模块求值早已结束）typeof 探测才是安全的。 */
let PET_EXT_REQ_KEYS = null;
function petBhvExtReqKeys() {
  if (PET_EXT_REQ_KEYS === null) {
    PET_EXT_REQ_KEYS = Object.assign({},
      PET_BHV_REQ_KEYS,
      typeof PET_NOTIFY_REQ_KEYS !== "undefined" ? PET_NOTIFY_REQ_KEYS : {},
      typeof PET_ENV_REQ_KEYS !== "undefined" ? PET_ENV_REQ_KEYS : {},
      typeof PET_CHAT_REQ_KEYS !== "undefined" ? PET_CHAT_REQ_KEYS : {},
      typeof PET_ANIM_REQ_KEYS !== "undefined" ? PET_ANIM_REQ_KEYS : {});
  }
  return PET_EXT_REQ_KEYS;
}

function petBhvExtHasAction(action) {
  return typeof action === "string" && Object.prototype.hasOwnProperty.call(petBhvExtReqKeys(), action);
}

function petBhvDeliver(ctx, wc, requestId, result) {
  const d = ctx && ctx.deliver ? ctx.deliver : function () { return Promise.resolve(false); };
  return Promise.resolve().then(function () { return d(wc, requestId, result); }).catch(function () { });
}

function petBhvUnsupported(ctx, wc, requestId) {
  return petBhvDeliver(ctx, wc, requestId, { ok: false, kind: "unsupported", error: "unsupported" });
}

/* 惰性子服务（缓存进 ctx.services；工厂缺席返回 null → 调用方回 unsupported）。 */
function petBhvExtEnsure(ctx, key, create) {
  if (!ctx || ctx.disposed) return null;
  if (!ctx.services[key]) {
    const svc = create();
    if (!svc) return null;
    ctx.services[key] = svc;
  }
  return ctx.services[key];
}

/* 子服务调用约定（集成裁决）：E/F 分片的 handle(action, req, wc, reply) 需要回执函数，reply(result) 单参、
 * 回执一律经本 ctx.deliver 送达发起窗（同一可信窗口门与失败吞没）；它们以 ctx.bhvStore.get() 读行为配置——
 * 惰性 store（首次需要即建）以只读视图暴露给子服务，两边不各存一份缓存。 */
function petBhvExtSubCall(ctx, svc, action, req, wc) {
  if (!ctx.store) ctx.store = petBhvStoreCreate({ root: ctx.root, log: ctx.log, now: ctx.now });
  ctx.bhvStore = petBhvExtStoreView(ctx);
  const requestId = req ? req.requestId : undefined;
  return svc.handle(action, req, wc, function (result) { return petBhvDeliver(ctx, wc, requestId, result); });
}

/* 子服务看到的行为存储是**只读视图**（peek：缺文件回默认值、不凭空建 sidecar）；写只经 bhv-set。 */
function petBhvExtStoreView(ctx) {
  if (!ctx.storeView || ctx.storeViewOf !== ctx.store) {
    const store = ctx.store;
    ctx.storeView = { get: function () { return store.peek(); } };
    ctx.storeViewOf = store;
  }
  return ctx.storeView;
}

/* ---------- 行为服务 ---------- */

function petBhvServiceCreate(ctx) {
  const store = ctx.store;
  const push = ctx.push || function () { return Promise.resolve(false); };
  const broadcast = ctx.broadcast || null;
  const now = ctx.now || Date.now;
  const deps = ctx.deps || {};
  /* caps 装配期算一次：依赖只来自装配方注入（接口 §2），旧 loader 缺依赖 → restart-required。 */
  const caps = petBhvCaps({
    notifySupported: typeof deps.windowActivity === "function" && !!deps.Notification && typeof deps.notificationPermission === "function",
    chatSupported: typeof deps.chatComplete === "function",
    chatModels: typeof deps.chatModels === "function",
    extensions: typeof petAnimList === "function",
    eventSource: typeof deps.dbFile === "function" ? "db-observer" : "none",
  });
  const sleep = new Map();   // petKey → {state:"awake"|"asleep", epoch, at}；内存权威，重启全醒
  let cached = null;         // 最近一次 store 读/写的 {revision, doc}（sleep-set 不触发磁盘读）

  function sleepFrame() {
    const out = {};
    sleep.forEach(function (v, k) { out[k] = { state: v.state, epoch: v.epoch, at: v.at }; });
    return out;
  }

  /* 主进程口径（addendum 裁决）：偏好键醒着（不在表 = awake）→ 偏好；否则 null。 */
  function primarySpeakerOf(sl) {
    const doc = cached ? cached.doc : null;
    const pref = doc ? doc.primaryPetKey : null;
    if (!petBhvPetKeyValid(pref)) return null;
    const e = sl[pref];
    return !e || e.state === "awake" ? pref : null;
  }

  function sendFrame(wc) {
    const frame = { protocol: 1, kind: "bhv", bhvRevision: cached ? cached.revision : 0, sleep: sleepFrame(), primarySpeaker: primarySpeakerOf(sleepFrame()) };
    if (typeof broadcast === "function") {
      return Promise.resolve().then(function () { return broadcast(frame); }).catch(function () { });
    }
    return wc ? Promise.resolve().then(function () { return push(wc, frame); }).catch(function () { }) : Promise.resolve();
  }

  function ensureDoc() {
    if (!cached) cached = store.get();   // 损坏/未知 schema 抛 petErr → 上层映射
    return cached;
  }
  function ensureDocSoft() {
    try { return ensureDoc(); } catch (e) { return null; }   // sidecar 损坏不阻塞睡眠运行态
  }

  function handleBhvGet(req, wc) {
    let c;
    try { c = ensureDoc(); } catch (e) { return petBhvDeliver(ctx, wc, req.requestId, petLibEnvelope(e)); }
    return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: c.revision, doc: c.doc, caps: caps });
  }

  function handleBhvSet(req, wc) {
    const er = req.expectedRevision;
    if (typeof er !== "number" || !Number.isInteger(er) || er < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    if (!req.patch || typeof req.patch !== "object" || Array.isArray(req.patch)) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    return store.set(er, req.patch).then(function (out) {
      if (!out.ok) return petBhvDeliver(ctx, wc, req.requestId, out);   // conflict(+revision,doc)/invalid(+invalidKeys)/corrupt/…
      cached = { revision: out.revision, doc: out.doc };
      return sendFrame(wc).then(function () {
        return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: out.revision, doc: out.doc });
      });
    }, function (e) {
      return petBhvDeliver(ctx, wc, req.requestId, petLibEnvelope(e));
    });
  }

  function handleSleepSet(req, wc) {
    const pk = req.petKey;
    const state = req.state;
    const epoch = req.epoch;
    if (!petBhvPetKeyValid(pk) || (state !== "awake" && state !== "asleep") ||
        typeof epoch !== "number" || !Number.isInteger(epoch) || epoch < 0) {
      return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    const cur = sleep.get(pk);
    const curEpoch = cur ? cur.epoch : 0;
    if (epoch < curEpoch) {
      ensureDocSoft();   // 尽力刷新 revision 供重基，失败不阻塞
      return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "stale_epoch", revision: cached ? cached.revision : 0, sleep: sleepFrame() });
    }
    sleep.set(pk, { state: state, epoch: epoch, at: now() });   // epoch >= 已存：接受并覆盖（同 epoch 后到者赢，帧收敛各窗）
    ensureDocSoft();
    const sl = sleepFrame();
    const speaker = primarySpeakerOf(sl);
    return sendFrame(wc).then(function () {
      return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, revision: cached ? cached.revision : 0, sleep: sl, primarySpeaker: speaker });
    });
  }

  function handleAnimList(req, wc) {
    const out = typeof petAnimList === "function" ? petAnimList() : { extensions: [], caps: { supported: false } };
    return petBhvDeliver(ctx, wc, req.requestId, { ok: true, protocol: 1, extensions: out.extensions || [], caps: out.caps || { supported: false } });
  }

  function dispatch(action, req, wc) {
    const allowed = Object.prototype.hasOwnProperty.call(PET_BHV_REQ_KEYS, action) ? PET_BHV_REQ_KEYS[action] : null;
    if (!allowed) return petBhvDeliver(ctx, wc, req && req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (action === "pet-lib-bhv-get") return handleBhvGet(req, wc);
    if (action === "pet-lib-bhv-set") return handleBhvSet(req, wc);
    if (action === "pet-lib-sleep-set") return handleSleepSet(req, wc);
    return handleAnimList(req, wc);
  }

  return {
    handle: dispatch,
    dispose: function () { sleep.clear(); },   // 权威表清空 = 重启全醒语义
  };
}

/* ---------- 扩展分发器（06-service 最小挂钩的落点） ---------- */

function petExtHandle(ctx, action, req, wc) {
  try {
    if (!ctx || ctx.disposed || !req || typeof req !== "object") return petBhvUnsupported(ctx, wc, req && req.requestId);
    if (!petBhvExtHasAction(action)) return petBhvUnsupported(ctx, wc, req.requestId);
    const allowed = petBhvExtReqKeys()[action];
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return petBhvDeliver(ctx, wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (action === "pet-lib-bhv-get" || action === "pet-lib-bhv-set" || action === "pet-lib-sleep-set" || action === "pet-lib-anim-list") {
      const svc = petBhvExtEnsure(ctx, "bhv", function () {
        if (!ctx.store) ctx.store = petBhvStoreCreate({ root: ctx.root, log: ctx.log, now: ctx.now });
        return petBhvServiceCreate(ctx);
      });
      return svc ? svc.handle(action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-notify-") === 0) {
      const svc = petBhvExtEnsure(ctx, "notify", function () { return typeof petNotifyCreate === "function" ? petNotifyCreate(ctx) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-env-") === 0) {
      const svc = petBhvExtEnsure(ctx, "env", function () { return typeof petEnvCreate === "function" ? petEnvCreate(ctx) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    if (action.indexOf("pet-lib-chat-") === 0) {
      const svc = petBhvExtEnsure(ctx, "chat", function () { return typeof petChatCreate === "function" ? petChatCreate(ctx) : null; });
      return svc && typeof svc.handle === "function" ? petBhvExtSubCall(ctx, svc, action, req, wc) : petBhvUnsupported(ctx, wc, req.requestId);
    }
    return petBhvUnsupported(ctx, wc, req.requestId);
  } catch (e) {
    if (ctx && typeof ctx.log === "function") ctx.log("pet ext handle failed:", e && e.message);
    return petBhvDeliver(ctx, wc, req && req.requestId, petLibEnvelope(e));
  }
}

function petExtDisposeAll(ctx) {
  if (!ctx || ctx.disposed) return;
  ctx.disposed = true;
  const keys = Object.keys(ctx.services);
  for (let i = keys.length - 1; i >= 0; i--) {
    const svc = ctx.services[keys[i]];
    try {
      if (svc && typeof svc.dispose === "function") svc.dispose();
    } catch (e) {
      if (typeof ctx.log === "function") ctx.log("pet ext dispose failed:", e && e.message);
    }
  }
  ctx.services = {};
}

/* inject-main fireDbEvent → petLibrary.onDbEvent 的转发管道：惰性创建通知服务（E 分片缺席
 * no-op）、dispose 后 no-op、转发与惰性创建的异常都吞掉只记日志（事件不得拖垮 watchDb）。 */
function petExtOnDbEvent(ctx, ev) {
  if (!ctx || ctx.disposed) return;
  let svc = null;
  try {
    svc = petBhvExtEnsure(ctx, "notify", function () { return typeof petNotifyCreate === "function" ? petNotifyCreate(ctx) : null; });
  } catch (e) {
    if (typeof ctx.log === "function") ctx.log("pet notify lazy create failed:", e && e.message);
    return;
  }
  if (!svc || typeof svc.onDbEvent !== "function") return;
  try {
    if (!ctx.store) ctx.store = petBhvStoreCreate({ root: ctx.root, log: ctx.log, now: ctx.now });
    ctx.bhvStore = petBhvExtStoreView(ctx);   // 通知服务据此读 notification 开关：只读视图 + store 的 mtime 读缓存（关闭时每事件仅一次 statSync）
  } catch (e) { }
  try { svc.onDbEvent(ev); } catch (e) {
    if (typeof ctx.log === "function") ctx.log("pet notify onDbEvent failed:", e && e.message);
  }
}

/* createPetLibraryDefault 装配入口：ctx 显式返回（测试可预置 ctx.services 模拟 E 服务）。 */
function petBhvExtAssemble(opts) {
  const o = opts || {};
  const ctx = {
    root: o.root,
    store: o.store || null,          // 行为 sidecar 存储（惰性建，区别于 06 的素材库 store）
    config: o.config || null,        // 旧 config.json 门面（供 E/F 子服务按需消费，本分片不读）
    push: o.push,
    deliver: o.deliver,
    broadcast: o.broadcast || null,
    log: o.log || function () { },
    now: o.now,
    electron: o.electron || null,
    deps: o.deps || {},              // inject-main 注入（windowActivity/Notification/…全部可选）
    services: {},
    disposed: false,
  };
  return {
    ctx: ctx,
    handle: function (action, req, wc) { return petExtHandle(ctx, action, req, wc); },
    dispose: function () { petExtDisposeAll(ctx); },
    onDbEvent: function (ev) { return petExtOnDbEvent(ctx, ev); },
  };
}
/* 11-notify-service.cjs（E）——宠物系统通知服务（Pet 3.0 · 主进程权威，specs/smart-pet-quota-notify.md §4）。
 * 自包含分片：零 require、零 06-service 内部引用；顶层只有 const/function 声明，module.exports
 * 仍只在 06 末尾——G 的扩展分发器经 petNotifyCreate(ctx) 装配，inject-main 只注入 deps
 * （windowActivity/Notification/runPython/zusagePy/dbFile/quotaView/focusTrustedWindow/lang/now，
 * 见 roles/E-integration.md §2）。事件源（interfaces §8③）：
 *   ① DB 观察器：inject-main watchDb 去抖回调 → petLibrary.petNotifyOnDbEvent() → 本分片
 *      onDbEvent()——总开关 off 立即返回（零工作）；聚焦只记 focusHint 时间戳不查询；未聚焦且
 *      距上次查询 ≥2s 才 runPython zusage.py pet-events（只读 turn_usage/session_target）。
 *      不恢复 hidden renderer 请求泵（review R02）；不读聊天正文；不新增高频轮询。
 *   ② 渲染端 report 上报 waiting（只在有可见渲染端时有效）。
 *   ③ 额度耗尽：ctx.deps.quotaView()（quota-client.view() 同步只读，不触发网络）。
 * 去重表 TTL 24h / max 2048（LRU）；键 sessionId:turnId:kind / sessionId:goal:<status>:<time_updated>
 * / quota:<sourceId>:<windowKey>:<epoch>:exhausted。全部宠物睡 / 全下场 → 抑制；文案 zh/en 通用
 * （不含路径/代码/正文/error 详情）；点击只 focusTrustedWindow()（无可信会话导航接口，不跳转）；
 * .show() 成功 ≠ OS 送达（UI 如实区分），失败不重试。服务内零定时器：节流/冷却用时间戳对比，
 * 去重清扫在插入路径机会性执行；dispose 后迟到回执按代数丢弃。R01：活跃 goal 会话的
 * completed 轮一律不发 completion（中间轮）；cancelled 不通知；未知 goal 状态值一律忽略。 */

const PET_NOTIFY_PROTOCOL = 1;
const PET_NOTIFY_DEDUP_MAX = 2048;
const PET_NOTIFY_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const PET_NOTIFY_QUERY_MIN_MS = 2000;
const PET_NOTIFY_QUERY_TIMEOUT_MS = 8000;
const PET_NOTIFY_MAX_WAIT_RESOLVED = 256;
const PET_NOTIFY_GOAL_SIDS_MAX = 4096;

/* 动作白名单（键集精确；action/requestId 是泵传输层字段，由 G 的分发器与本表共同把关） */
const PET_NOTIFY_REQ_KEYS = {
  "pet-lib-notify-status": ["action", "requestId"],
  "pet-lib-notify-test": ["action", "requestId", "category"],
  "pet-lib-notify-report": ["action", "requestId", "sessionId", "turnId", "state"],
};
const PET_NOTIFY_ACTIONS = ["pet-lib-notify-status", "pet-lib-notify-test", "pet-lib-notify-report"];

/* 通用文案（interfaces §8：默认文案通用、不含路径/命令/代码/回复/令牌） */
const PET_NOTIFY_TEXTS = {
  completion: { zh: "回复已完成", en: "Reply completed" },
  goal: { zh: "Goal 已完成", en: "Goal completed" },
  goalFailed: { zh: "任务失败", en: "Task failed" },
  waiting: { zh: "等待你的确认", en: "Waiting for your approval" },
  error: { zh: "这一轮出错了", en: "A turn failed" },
  exhausted: { zh: "套餐额度已用完", en: "Plan quota used up" },
};
const PET_NOTIFY_BODY = { zh: "来自桌面伙伴的后台提醒", en: "From your desktop pet" };
/* sidecar notification 缺省值（interfaces §4 冻结默认；bhvStore 缺席时即用此表并在 caps 标注 store:false） */
const PET_NOTIFY_DEFAULTS = {
  enabled: false, whenFocused: false, completion: false,
  goal: true, waiting: true, error: true, exhausted: true,
};

/* 去重表：TTL 24h / max 2048（LRU 驱逐）。零定时器——过期判定与清扫都在 check 插入路径做。 */
function petNotifyDedupCreate(opts) {
  var o = opts || {};
  var max = typeof o.max === "number" && o.max >= 1 ? Math.floor(o.max) : PET_NOTIFY_DEDUP_MAX;
  var ttlMs = typeof o.ttlMs === "number" && o.ttlMs >= 1 ? o.ttlMs : PET_NOTIFY_DEDUP_TTL_MS;
  var nowFn = typeof o.now === "function" ? o.now : Date.now;
  var map = typeof Map === "function" ? new Map() : null;
  function trim(limit) {
    if (!map) return;
    while (map.size > limit) {
      var oldest = null;
      map.forEach(function (v, k) { if (oldest === null) oldest = k; });
      if (oldest === null) break;
      map.delete(oldest);
    }
  }
  return {
    /* true = 命中（24h 内已发过）；false = 放行并登记。 */
    check: function (key, now) {
      if (!map || typeof key !== "string" || !key) return false;
      var ts = typeof now === "number" && isFinite(now) ? now : nowFn();
      if (map.has(key)) {
        var at = map.get(key);
        if (ts - at < ttlMs) {
          map.delete(key);
          map.set(key, at);   // LRU：命中挪到最新
          return true;
        }
        map.delete(key);      // 过期放行
      }
      map.set(key, ts);
      trim(max);
      return false;
    },
    forget: function (key) {
      if (map && typeof key === "string") map.delete(key);
    },
    size: function () { return map ? map.size : 0; },
  };
}

/* 权益纪元（与渲染端 zuPetQuotaEntitlementEpoch 同款拼接；主进程独立实现，无跨端共享）：
 * subscription.validStart > plan.validStart > windows.plan.resetsAt > plan.validEnd。 */
function petNotifyQuotaEpoch(src) {
  if (!src || typeof src !== "object") return "";
  var sub = src.subscription && typeof src.subscription === "object" ? src.subscription : null;
  var plan = src.plan && typeof src.plan === "object" ? src.plan : null;
  var wins = src.windows && typeof src.windows === "object" ? src.windows : null;
  if (sub && typeof sub.validStart === "number" && isFinite(sub.validStart)) return String(sub.validStart);
  if (plan && typeof plan.validStart === "number" && isFinite(plan.validStart)) return String(plan.validStart);
  if (wins && wins.plan && typeof wins.plan.resetsAt === "number" && isFinite(wins.plan.resetsAt)) return String(wins.plan.resetsAt);
  if (plan && typeof plan.validEnd === "number" && isFinite(plan.validEnd)) return String(plan.validEnd);
  return "";
}

/* 服务实例。ctx = { deps:{windowActivity,Notification,runPython,zusagePy,dbFile,quotaView,
 * focusTrustedWindow,lang,now,enabledPetKeys?}, bhvStore?, push?, log? }（§4.1 契约；
 * bhvStore 缺席 = 冻结默认开关 + 无睡眠信息 + caps.store:false）。 */
function petNotifyCreate(ctx) {
  var deps = (ctx && typeof ctx === "object" && ctx.deps && typeof ctx.deps === "object") ? ctx.deps : {};
  var push = ctx && typeof ctx.push === "function" ? ctx.push : null;
  var log = ctx && typeof ctx.log === "function" ? ctx.log : function () { };
  var st = {
    disposed: false, gen: 0, inFlight: false,
    turnRowid: 0, goalTs: 0,
    focusHintAt: 0,          // 聚焦期发生过 DB 事件的时刻：期间的终态在下次查询按时间丢弃
    lastQueryAt: 0,
    goalStatus: {},          // sid -> {status, timeUpdated}（上次见到的 goal 状态）
    waiting: null,           // renderer 上报的在途 waiting {key, at}
    resolvedKeys: [],        // resolved 记录（有界；防 resolved 后立刻重复 open 的旧帧）
    dedup: petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    }),
    unsupported: "",         // pet-events 报 unsupported（schema 漂移）后停用 DB 观察器
  };

  function nowMs() { try { return typeof deps.now === "function" ? deps.now() : Date.now(); } catch (e) { return 0; } }

  /* ---------- 行为配置（G 的 sidecar store）与睡眠 ---------- */

  function storeGet() {
    try {
      if (typeof ctx.bhvStore !== "undefined" && ctx.bhvStore && typeof ctx.bhvStore.get === "function") {
        var snap = ctx.bhvStore.get();
        if (snap && typeof snap === "object") return snap;
      }
    } catch (e) { }
    return null;
  }

  function notifCfg() {
    var snap = storeGet();
    var doc = snap && snap.doc && typeof snap.doc === "object" ? snap.doc : null;
    var n = doc && doc.notification && typeof doc.notification === "object" ? doc.notification : null;
    var out = {};
    for (var k in PET_NOTIFY_DEFAULTS) {
      if (!Object.prototype.hasOwnProperty.call(PET_NOTIFY_DEFAULTS, k)) continue;
      out[k] = n && typeof n[k] === "boolean" ? n[k] : PET_NOTIFY_DEFAULTS[k];
    }
    return out;
  }

  function sleepMap() {
    var snap = storeGet();
    var s = snap && snap.sleep && typeof snap.sleep === "object" && !Array.isArray(snap.sleep) ? snap.sleep : null;
    return s;
  }

  /* 全部已启用宠物睡 → true；sleep 表空 = 重启默认全醒 → false（缺席不猜睡）。 */
  function allAsleep() {
    var s = sleepMap();
    var any = false;
    for (var k in s) {
      if (!Object.prototype.hasOwnProperty.call(s, k)) continue;
      any = true;
      var e = s[k];
      var state = e && typeof e === "object" ? e.state : null;
      if (state !== "asleep") return false;
    }
    return any;
  }

  /* 全下场（无启用宠物）→ true；deps 未提供 enabledPetKeys 时无法判定 → false（不静音）。 */
  function rosterEmpty() {
    try {
      if (typeof deps.enabledPetKeys === "function") {
        var keys = deps.enabledPetKeys();
        return Array.isArray(keys) && keys.length === 0;
      }
    } catch (e) { }
    return false;
  }

  /* ---------- 能力面 ---------- */

  function notifSupported() {
    try {
      return !!(deps.Notification && typeof deps.Notification.isSupported === "function" && deps.Notification.isSupported());
    } catch (e) { return false; }
  }
  function hasWindowActivity() { return typeof deps.windowActivity === "function"; }
  function supportedFlag() { return notifSupported() && hasWindowActivity(); }
  function permissionOf() { return notifSupported() ? "granted" : "unsupported"; }
  function eventSourceOf() { return hasWindowActivity() && !st.unsupported ? "db-observer" : "none"; }
  function caps() {
    var ok = supportedFlag();
    var c = {
      supported: ok,
      permission: permissionOf(),
      eventSource: eventSourceOf(),
      store: storeGet() !== null,
    };
    if (!ok) c.reason = "restart-required";
    return c;
  }

  /* ---------- 通知出口 ---------- */

  function lang() {
    try { return typeof deps.lang === "function" && deps.lang() === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }

  function broadcast(type, category, reason) {
    if (!push) return;
    var ev = { type: type, category: category };
    if (reason) ev.reason = reason;
    try { push(null, { protocol: PET_NOTIFY_PROTOCOL, kind: "notify", event: ev, at: nowMs() }); } catch (e) { }
  }

  /* 创建并 .show()。返回 true = show() 未抛错（≠ OS 送达）；false = 失败（不重试）。
   * textKey 与 frame category 解耦：goal 失败播 error 类别但用独立标题「任务失败」。 */
  function showNow(textKey) {
    var texts = PET_NOTIFY_TEXTS[textKey] || PET_NOTIFY_TEXTS.completion;
    if (!notifSupported() || typeof deps.Notification !== "function") return false;
    var n = null;
    try {
      n = new deps.Notification({ title: texts[lang()], body: PET_NOTIFY_BODY[lang()] });
    } catch (e) {
      log("pet notify create failed:", e && e.message);
      return false;
    }
    try {
      if (typeof n.on === "function") {
        n.on("click", function () {
          /* 只恢复可信窗口：无可信会话导航接口，不跳转（interfaces §8）。 */
          try { if (typeof deps.focusTrustedWindow === "function") deps.focusTrustedWindow(); } catch (e2) { }
        });
      }
    } catch (e) { }
    try {
      n.show();
      return true;
    } catch (e) {
      log("pet notify show failed:", e && e.message);
      return false;
    }
  }

  /* 统一出口：类别开关 → 睡眠/全下场抑制 → 去重 → show → 广播 notify 帧。 */
  function emit(category, dedupKey, textKey) {
    if (st.disposed || typeof dedupKey !== "string" || !dedupKey) return;
    var cfg = notifCfg();
    var on = category === "goal" ? cfg.goal : category === "waiting" ? cfg.waiting :
      category === "error" ? cfg.error : category === "exhausted" ? cfg.exhausted : cfg.completion;
    if (!cfg.enabled || !on) return;
    var suppress = allAsleep() ? "sleeping" : (rosterEmpty() ? "empty" : "");
    if (suppress) { broadcast("suppressed", category, suppress); return; }
    if (st.dedup.check(dedupKey, nowMs())) { broadcast("suppressed", category, "duplicate"); return; }
    if (showNow(textKey || category)) broadcast("shown", category, "");
    else broadcast("failed", category, "show-failed");
  }

  /* ---------- 额度耗尽（事件源③） ---------- */

  function checkQuotaExhausted(cfg) {
    if (!cfg.exhausted || typeof deps.quotaView !== "function") return;
    var view = null;
    try { view = deps.quotaView(); } catch (e) { return; }
    if (!view || typeof view !== "object" || !view.sources || typeof view.sources !== "object") return;
    for (var sid in view.sources) {
      if (!Object.prototype.hasOwnProperty.call(view.sources, sid)) continue;
      var src = view.sources[sid];
      if (!src || typeof src !== "object") continue;
      var wins = src.windows && typeof src.windows === "object" && !Array.isArray(src.windows) ? src.windows : null;
      if (!wins) continue;
      var epoch = petNotifyQuotaEpoch(src);
      for (var wk in wins) {
        if (!Object.prototype.hasOwnProperty.call(wins, wk)) continue;
        var w = wins[wk];
        var pct = w && typeof w === "object" && typeof w.percent === "number" && isFinite(w.percent) ? w.percent : NaN;
        if (!(pct >= 100)) continue;   // 窗口已用% 到 100（每窗口纪元一次）
        emit("exhausted", "quota:" + sid + ":" + wk + ":" + epoch + ":exhausted");
      }
    }
  }

  /* ---------- DB 观察器（事件源①） ---------- */

  function trimGoalSids() {
    var keys = Object.keys(st.goalStatus);
    if (keys.length <= PET_NOTIFY_GOAL_SIDS_MAX) return;
    for (var i = 0; i < keys.length - PET_NOTIFY_GOAL_SIDS_MAX; i++) delete st.goalStatus[keys[i]];
  }

  function absorb(data, queryAt) {
    var cfg = notifCfg();   // 查询期间配置可能变化：以通知时点的开关为准
    var goals = data && Array.isArray(data.goals) ? data.goals : [];
    var turns = data && Array.isArray(data.turns) ? data.turns : [];
    var activeGoal = {};
    var newGoalTs = st.goalTs;
    for (var g = 0; g < goals.length; g++) {
      var gr = goals[g];
      if (!gr || typeof gr !== "object") continue;
      var sid = typeof gr.session_id === "string" ? gr.session_id : "";
      var status = typeof gr.status === "string" ? gr.status : "";
      var ts = typeof gr.time_updated === "number" && isFinite(gr.time_updated) && gr.time_updated > 0 ? gr.time_updated : 0;
      if (!sid || !status || !ts) continue;
      if (ts > newGoalTs) newGoalTs = ts;
      if (status === "active" || status === "verifying") activeGoal[sid] = true;
      var prev = st.goalStatus[sid];
      var prevStatus = prev ? prev.status : "";
      st.goalStatus[sid] = { status: status, timeUpdated: ts };
      if (prev && prevStatus === status) continue;        // 同状态重放不重发
      if (ts <= st.focusHintAt) continue;                 // 聚焦期发生：只记录不补发
      if (status === "verified") emit("goal", sid + ":goal:verified:" + ts);
      else if (status === "failed") emit("error", sid + ":goal:failed:" + ts, "goalFailed");
      /* 其余状态（active/paused/verifying/notSatisfied/complete/未知值）一律只记录不通知。 */
    }
    st.goalTs = newGoalTs;
    trimGoalSids();
    var newRowid = st.turnRowid;
    for (var i = 0; i < turns.length; i++) {
      var r = turns[i];
      if (!r || typeof r !== "object") continue;
      var rowid = typeof r.rowid === "number" && isFinite(r.rowid) ? r.rowid : 0;
      if (rowid > newRowid) newRowid = rowid;
      var sid2 = typeof r.session_id === "string" ? r.session_id : "";
      var tid = typeof r.turn_id === "string" ? r.turn_id : "";
      var status2 = typeof r.status === "string" ? r.status : "";
      if (!sid2 || !tid) continue;                        // 缺身份不通知（水位照推进，§02 缺 ID 不发）
      if (status2 === "cancelled") continue;              // 取消不通知
      var finishedAt = typeof r.completed_at === "number" && isFinite(r.completed_at) && r.completed_at > 0
        ? r.completed_at
        : (typeof r.started_at === "number" && isFinite(r.started_at) && r.started_at > 0 ? r.started_at : 0);
      if (finishedAt && finishedAt <= st.focusHintAt) continue;   // 聚焦期终态不补发（清醒后不补旧通知）
      if (status2 === "completed") {
        if (activeGoal[sid2]) continue;                   // R01：goal 会话中间轮一律不发 completion
        emit("completion", sid2 + ":" + tid + ":completion");
      } else if (status2 === "error") {
        emit("error", sid2 + ":" + tid + ":error");
      }
    }
    st.turnRowid = newRowid;
    /* waiting 在途：失焦后补弹（聚焦期间 report 的保持在途）。先 check 登记、命中即弃；
     * 未命中 forget 后交 emit 统一出口（emit 内部还会查一次，避免这里双登记吃掉通知）。 */
    if (st.waiting && st.waiting.key) {
      var dup = st.dedup.check(st.waiting.key, nowMs());
      if (!dup) {
        st.dedup.forget(st.waiting.key);
        emit("waiting", st.waiting.key);
      }
      st.waiting = null;
    }
    checkQuotaExhausted(cfg);
  }

  function onDbEvent() {
    if (st.disposed) return null;
    var cfg = notifCfg();
    if (!cfg.enabled) return null;                 // 总开关 off：零工作（默认 off）
    if (!hasWindowActivity()) return null;
    var activity = "";
    try { activity = deps.windowActivity(); } catch (e) { return null; }
    var now = nowMs();
    if (activity === "focused") { st.focusHintAt = now; return null; }   // 聚焦只推进水位（时间化）不查询
    if (st.inFlight) return null;                  // 单飞
    if (st.lastQueryAt && now - st.lastQueryAt < PET_NOTIFY_QUERY_MIN_MS) return null;   // 节流 ≥2s
    if (st.unsupported) return null;               // schema 漂移后停用
    var zusagePy = typeof deps.zusagePy === "string" ? deps.zusagePy : "";
    var dbFile = typeof deps.dbFile === "function" ? deps.dbFile() : "";
    if (!zusagePy || !dbFile || typeof deps.runPython !== "function") { st.unsupported = "deps-missing"; return null; }
    st.inFlight = true;
    st.lastQueryAt = now;
    var gen = ++st.gen;
    var args = [zusagePy, "pet-events", "--db", String(dbFile),
      "--since-turn-rowid", String(st.turnRowid), "--since-target-ts", String(st.goalTs)];
    var p;
    try { p = deps.runPython(args, PET_NOTIFY_QUERY_TIMEOUT_MS); } catch (e) {
      st.inFlight = false;
      log("pet notify spawn failed:", e && e.message);
      return null;
    }
    /* 返回链永不 reject（spawn 失败已在 reject 分支吸收）：调用方 await 本返回值即可与
     * absorb 完成同步，且不会有 unhandled rejection。 */
    var settled = Promise.resolve(p).then(function (out) {
      if (gen !== st.gen || st.disposed) return;   // dispose/换代：迟到回执丢弃
      st.inFlight = false;
      if (typeof out !== "string" || !out) return; // 失败静默保留水位（下次重查）
      var data = null;
      try { data = JSON.parse(out); } catch (e) { return; }
      if (!data || typeof data !== "object") return;
      if (data.unsupported) { st.unsupported = String(data.unsupported); return; }
      absorb(data, now);
    }, function () {
      if (gen !== st.gen || st.disposed) return;
      st.inFlight = false;
    });
    return settled;
  }

  /* ---------- 协议动作 ---------- */

  function handle(action, req, wc, reply) {
    var respond = typeof reply === "function" ? reply : function () { };
    if (!req || typeof req !== "object") { respond({ ok: false, error: "invalid" }); return; }
    var allowed = Object.prototype.hasOwnProperty.call(PET_NOTIFY_REQ_KEYS, action) ? PET_NOTIFY_REQ_KEYS[action] : null;
    if (!allowed) { respond({ ok: false, kind: "unsupported", error: "unsupported" }); return; }
    var keys = Object.keys(req);
    for (var i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { respond({ ok: false, error: "invalid" }); return; }
    }
    if (st.disposed) { respond({ ok: false, error: "unsupported" }); return; }
    if (action === "pet-lib-notify-status") {
      var c = caps();
      var cfg = notifCfg();
      var out = {
        ok: true, protocol: PET_NOTIFY_PROTOCOL,
        supported: c.supported, permission: c.permission,
        source: { turn: cfg.completion, goal: cfg.goal, waiting: cfg.waiting },
        eventSource: c.eventSource, store: c.store,
      };
      if (c.reason) out.reason = c.reason;
      respond(out);
      return;
    }
    if (action === "pet-lib-notify-test") {
      /* 测试通知是用户显式点击：直发、绕过总开关与焦点门、不进去重表、不广播帧。 */
      if (!supportedFlag()) { respond({ ok: false, error: "unsupported" }); return; }
      var cat = req.category;
      if (cat !== "goal" && cat !== "waiting" && cat !== "error" && cat !== "exhausted") {
        respond({ ok: false, error: "invalid" });
        return;
      }
      if (showNow(cat)) respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: true, supported: true });
      else respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: false, supported: true, reason: "show-failed" });
      return;
    }
    /* pet-lib-notify-report */
    var sid = req.sessionId;
    var tid = req.turnId;
    var state = req.state;
    if (typeof sid !== "string" || !sid || typeof tid !== "string" || !tid ||
        (state !== "open" && state !== "resolved")) {
      respond({ ok: false, error: "invalid" });
      return;
    }
    var key = sid + ":" + tid + ":waiting";
    if (state === "open") {
      st.waiting = { key: key, at: nowMs() };
      onDbEvent();   // 失焦即弹；聚焦则保持在途（失焦后的 onDbEvent 补弹）
    } else {
      st.waiting = null;
      st.dedup.forget(key);   // resolved 后允许再次 open
      st.resolvedKeys.push(key);
      if (st.resolvedKeys.length > PET_NOTIFY_MAX_WAIT_RESOLVED) st.resolvedKeys.shift();
    }
    respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL });
  }

  function dispose() {
    st.disposed = true;
    st.gen++;                 // 迟到的 runPython 回执按代数丢弃
    st.inFlight = false;
    st.waiting = null;
    st.goalStatus = {};
    st.resolvedKeys.length = 0;
    st.dedup = petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    });
  }

  return {
    handle: handle,
    onDbEvent: onDbEvent,
    dispose: dispose,
    caps: caps,
  };
}
