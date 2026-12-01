'use strict';
/* 账号管家核心（多账号快照 / 身份指纹 / 登录通道）——usage-statusbar 内置账号管理的数据面。
 *
 * 来源与许可：从 jyhua/zcode-account-hub（MIT，前身 smartlizi/zcode-account-switcher，MIT）
 * 的 scripts/lib/{paths,fingerprint,manager,zcodeCrypto,channels 部分} 移植改造，见 THIRD_PARTY_NOTICES.md。
 * 主要改造：
 *   - 引擎跑在宿主主进程内（不再是独立 CLI），切换走 app.relaunch + before-quit 落盘（见 inject-main.cjs），
 *     因此不移植 switcher 的进程查杀/拉起（tasklist/taskkill 等平台专属实现一并去掉）。
 *   - 凭据解密复用 quota-client.cjs 的宿主解密器（@napi-rs/keyring 读宿主系统凭据库，
 *     Windows CredMan / macOS Keychain / Linux Secret Service 三平台同一实现），
 *     不再移植 zcodeCrypto 的 Windows-only keychain 读取。
 *   - 自动签发的短时查询令牌缓存改为 0600 明文 JSON（quota-secrets.json 同款取舍：
 *     短时令牌约 3.7h 过期、文件权限保护；enc:v2:os 加密写需要密钥写权限，收益不抵复杂度）。
 *   - 数据目录独立：~/.zcode/zusage-accounts/（env ZUSAGE_ACCOUNTS_DIR 可覆盖），
 *     与 zcode-account-hub 插件（~/.zcode/account-switcher/）互不读写。
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { makeHostDecryptor, deriveCipherKey } = require("./quota-client.cjs");

const HOME = os.homedir();
/* 登录态文件（两份合起来 = 一份完整账号快照；三平台同构，都在 ~/.zcode/v2/） */
const ZCODE_V2_DIR = path.join(HOME, ".zcode", "v2");
const CREDENTIALS_FILE = path.join(ZCODE_V2_DIR, "credentials.json");
const CONFIG_FILE = path.join(ZCODE_V2_DIR, "config.json");

/* 插件数据目录：快照 / 缓存 / 切换记录。不放插件运行目录 —— 那里随插件更新被整体替换 */
const DATA_DIR = process.env.ZUSAGE_ACCOUNTS_DIR || path.join(HOME, ".zcode", "zusage-accounts");
const STORE_DIR = path.join(DATA_DIR, "accounts");
const BACKUP_DIR = path.join(DATA_DIR, ".last");
const LAST_SWITCH_FILE = path.join(DATA_DIR, "last-switch.json");
const TOKEN_CACHE_FILE = path.join(DATA_DIR, "token-cache.json");
const QUOTA_CACHE_FILE = path.join(DATA_DIR, "quota-cache.json");

/* ---------------- 凭据解密（复用宿主解密器，三平台） ----------------
 * 宿主 credentials.json 的字段是 enc:v1 / enc:v2:{os|env} 密文。v2:os 的 32 字节密钥
 * 存宿主系统凭据库（account = sha256(宿主 credentials.json 绝对路径).hex）——快照是宿主
 * 文件的字节拷贝，密文 keyId 同样按宿主路径寻址，因此解密器必须绑定宿主真实路径，
 * 而不是快照路径。makeHostDecryptor 的 keychain 读取异步，解密点全同步：
 * 引擎初始化时 ensureKey() 预热一次，未热/换钥时 decrypt 返回 null（调用方按解不开处理）。 */
const ahDec = makeHostDecryptor({ credsPath: CREDENTIALS_FILE, credsDir: path.dirname(CREDENTIALS_FILE) });
const LEGACY_KEY = deriveCipherKey(process.env);

function ensureV2KeyWarm() {
  try { void ahDec.ensureKey(); } catch (e) { /* 同步段不抛 */ }
}

/** 解密单字段：密文解不开（未热/密钥缺失）返回 null，不抛出 */
function safeDecrypt(value) {
  if (typeof value !== "string") return value == null ? null : String(value);
  if (value.indexOf("enc:") !== 0) return value;
  try {
    if (value.indexOf("enc:v2:") === 0) return ahDec.decrypt(value, LEGACY_KEY);
    return decryptV1Value(value);
  } catch (e) { return null; }
}

function decryptV1Value(value) {
  const parts = value.slice("enc:v1:".length).split(".");
  if (parts.length !== 3) return null;
  let iv, tag, ct;
  try {
    iv = Buffer.from(parts[0], "base64url");
    tag = Buffer.from(parts[1], "base64url");
    ct = Buffer.from(parts[2], "base64url");
  } catch (e) { return null; }
  if (iv.length !== 12 || tag.length !== 16) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", LEGACY_KEY, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch (e) { return null; }
}

function decryptJson(value) {
  const plain = safeDecrypt(value);
  if (typeof plain !== "string" || !plain) return null;
  try { return JSON.parse(plain); } catch (e) { return null; }
}

function parseJsonText(text) {
  try { return text ? JSON.parse(text) : null; } catch (e) { return null; }
}

function readJsonFile(filePath) {
  try { return parseJsonText(fs.readFileSync(filePath, "utf8")); } catch (e) { return null; }
}

/* ---------------- 登录通道注册表（官方源码口径，与 account-hub 同源） ---------------- */

const CHANNELS = {
  bigmodel: { id: "bigmodel", family: "bigmodel", label: "BigModel", host: "https://bigmodel.cn" },
  zai_cn: { id: "zai_cn", family: "bigmodel", label: "Z.ai 国内", host: "https://bigmodel.cn" },
  zai: { id: "zai", family: "zai", label: "Z.ai 国际", host: "https://api.z.ai" },
};
const FAMILY_HOST = { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" };

function channelOf(providerId) { return CHANNELS[providerId] || null; }
function channelLabel(providerId) {
  const ch = CHANNELS[providerId];
  if (ch) return ch.label;
  return providerId ? String(providerId) : "未知通道";
}
/** 登录类型 → 套餐家族（官方 renderer Ei()：zai_cn 归 bigmodel） */
function familyOfLoginProvider(providerId) {
  if (providerId === "zai") return "zai";
  if (providerId === "bigmodel" || providerId === "zai_cn") return "bigmodel";
  return null;
}

/**
 * 从 credentials.json（已 JSON.parse）解析通道上下文（不解网络、纯本地）。
 * 返回 { known, provider, label, family, host, userId, userInfo, familyToken, familyTokenVia,
 *        familyMaterial, accountIdentity, linked, zcodeJwt }，字段语义见 account-hub channels.readChannel。
 */
function readChannel(credentials) {
  const cred = credentials || {};
  const dec = (k) => safeDecrypt(cred[k]) || "";
  const provider = dec("oauth:active_provider");
  const ch = channelOf(provider);
  const base = {
    known: !!ch, provider, label: channelLabel(provider), family: ch ? ch.family : null, host: ch ? ch.host : null,
    userId: null, userInfo: null, familyToken: "", familyTokenVia: "", familyMaterial: false, accountIdentity: null, linked: false,
    zcodeJwt: dec("zcodejwttoken"),
  };
  if (!ch) return base;
  // user_info 键因通道而异：bigmodel=id/username/displayName；zai、zai_cn=user_id/name/email
  const userInfo = decryptJson(cred[`oauth:${provider}:user_info`]);
  const uidRaw = userInfo && (userInfo.user_id || userInfo.id) != null ? (userInfo.user_id || userInfo.id) : null;
  const userId = uidRaw != null ? String(uidRaw) : null;
  const ownToken = dec(`oauth:${provider}:access_token`);
  // linked_bigmodel 只在 userId 与当前账号一致时才认（官方 tokenSetFromSnapshot）
  const linkedRaw = decryptJson(cred["oauth:linked_bigmodel"]);
  const linked = !!(linkedRaw && typeof linkedRaw.userId === "string" && linkedRaw.userId === userId && linkedRaw.accessToken);
  // 官方 materialFromSnapshot(family)：zai 家族仅 active==='zai' 有材料；bigmodel 家族 active==='bigmodel'
  // 用自己的 access_token，zai/zai_cn 用 linked_bigmodel.accessToken
  let familyToken = "", via = "", identity = null;
  if (ch.family === "zai") { familyToken = ownToken; via = "oauth:zai:access_token"; identity = userId; }
  else if (provider === "bigmodel") { familyToken = ownToken; via = "oauth:bigmodel:access_token"; identity = userId; }
  else { familyToken = linked ? linkedRaw.accessToken : ""; via = "oauth:linked_bigmodel.accessToken"; identity = linked ? String(linkedRaw.customerId || userId) : null; }
  if (ch.family === "bigmodel" && linked) identity = String(linkedRaw.customerId || identity || userId);
  return Object.assign(base, { userId, userInfo, familyToken, familyTokenVia: via, familyMaterial: !!familyToken, accountIdentity: identity, linked });
}

/** 从一份 credentials.json 原文判断它属于哪个套餐家族（切换时同步 setting.json 用） */
function familyOfCredentialsText(credentialsText) {
  const ch = readChannel(parseJsonText(credentialsText));
  return ch.known ? ch.family : null;
}

/** 当前登录态的通道上下文（读宿主 credentials.json） */
function currentChannel() {
  return readChannel(readJsonFile(CREDENTIALS_FILE));
}

/* ---------------- 短时查询令牌缓存（明文 0600，不含长效凭据） ---------------- */

const TOKEN_SAFETY_MS = 5 * 60 * 1000;          // 剩余不足 5 分钟视为过期
const TOKEN_CACHE_MODE = 0o600;

function ensureDataDir() {
  try { if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { }
}

function readTokenCache() {
  return readJsonFile(TOKEN_CACHE_FILE) || {};
}

function writeTokenCache(cache) {
  try {
    ensureDataDir();
    const tmp = TOKEN_CACHE_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), "utf8");
    try { fs.chmodSync(tmp, TOKEN_CACHE_MODE); } catch (e) { /* Windows 权限位近似生效 */ }
    fs.renameSync(tmp, TOKEN_CACHE_FILE);
  } catch (e) { }
}

/** 缓存摘要（不含令牌本体），供账号列表展示「自动凭据」状态 */
function tokenSummary(accountKey) {
  const e = readTokenCache()[accountKey];
  if (!e) return null;
  const valid = !!(e.token && e.expiresAt && e.expiresAt - Date.now() > TOKEN_SAFETY_MS);
  return { valid, expiresAt: e.expiresAt || null, mintedAt: e.mintedAt || null, lastError: e.lastError || null, lastTriedAt: e.lastTriedAt || null };
}

function cachedToken(accountKey) {
  const e = readTokenCache()[accountKey];
  if (!e || !e.token || !e.expiresAt) return null;
  if (e.expiresAt - Date.now() <= TOKEN_SAFETY_MS) return null;
  return { token: e.token, expiresAt: e.expiresAt };
}

function rememberToken(accountKey, channel, minted) {
  const cache = readTokenCache();
  cache[accountKey] = {
    provider: channel.provider,
    keyId: minted.keyId,
    organizationId: minted.organizationId,
    projectId: minted.projectId,
    token: minted.accessToken,   // 明文短时令牌（约 3.7h 过期）；文件 0600，取舍见文件头注释
    expiresAt: minted.expiresAt,
    mintedAt: Date.now(),
    lastError: null,
    lastTriedAt: null,
  };
  writeTokenCache(cache);
}

function rememberFailure(accountKey, channel, code) {
  const cache = readTokenCache();
  const prev = cache[accountKey] || {};
  cache[accountKey] = Object.assign({}, prev, { provider: channel.provider, lastError: code, lastTriedAt: Date.now() });
  writeTokenCache(cache);
}

/** 长效 key「<32hex>.<16位>」的前 32 位就是 keyId；只有 keyId 对得上才说明这把 key 属于该账号 */
function ownsConfigKey(accountKey, key) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/.test(key)) return false;
  const known = readTokenCache()[accountKey];
  return !!(known && known.keyId && known.keyId === key.slice(0, 32));
}

/** config.json 里 enabled 优先的 provider apiKey（解密 enc:v1/v2）；没有则 null */
function pickConfigKey(config) {
  const providers = config && config.provider && typeof config.provider === "object" ? config.provider : {};
  const entries = Object.entries(providers).sort((a, b) => ((b[1] && b[1].enabled) ? 1 : 0) - ((a[1] && a[1].enabled) ? 1 : 0));
  for (const [, p] of entries) {
    const raw = p && p.options && p.options.apiKey;
    if (typeof raw !== "string" || raw.length < 20) continue;
    const plain = safeDecrypt(raw);
    if (plain && /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/.test(plain)) return plain;
  }
  return null;
}

/* ---------------- 账号指纹（身份判定唯一真相 = credentials 当前通道 user_info） ---------------- */

/** 解析 JWT payload（不验签，仅解码） */
function decodeJwt(jwt) {
  if (!jwt || typeof jwt !== "string") return null;
  const parts = jwt.split(".");
  if (parts.length < 2) return null;
  try {
    let p = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (p.length % 4) p += "=";
    return JSON.parse(Buffer.from(p, "base64").toString("utf8"));
  } catch (e) { return null; }
}

function simpleHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function readCredentialProfile(credentialsOverride) {
  const rawCred = credentialsOverride || readJsonFile(CREDENTIALS_FILE);
  if (!rawCred) return null;
  let activeProvider = safeDecrypt(rawCred["oauth:active_provider"]) || "zai";
  if (typeof activeProvider !== "string") activeProvider = "zai";
  const userInfo = rawCred[`oauth:${activeProvider}:user_info`] ? decryptJson(rawCred[`oauth:${activeProvider}:user_info`]) : null;
  const accessToken = rawCred[`oauth:${activeProvider}:access_token`];
  let accessPayload = null;
  try { accessPayload = decodeJwt(safeDecrypt(accessToken) || accessToken); } catch (e) { }
  // user_info 键因通道而异：bigmodel=id/username/displayName；zai、zai_cn=user_id/name/email。
  // id 字段名必须两种都认，否则换通道后 credentialUserId 为 undefined → 身份识别失败
  return {
    activeProvider,
    channelLabel: channelLabel(activeProvider),
    family: familyOfLoginProvider(activeProvider),
    email: userInfo && userInfo.email,
    name: userInfo && (userInfo.displayName || userInfo.name || userInfo.username),
    avatar: userInfo && (userInfo.avatar || userInfo.avatarUrl),
    credentialUserId: userInfo && (userInfo.user_id || userInfo.id),
    customerId: accessPayload && accessPayload.customer_id,
    accessUserId: accessPayload && (accessPayload.user_id || accessPayload.sub),
    userKey: accessPayload && accessPayload.user_key,
  };
}

/**
 * 从指定登录态（默认宿主当前登录态）提取账号指纹。
 * @param {{credentialsText?:string, configText?:string}} [source] 传入快照原文时按快照判（capture 前校验用）
 * @returns {{userId, shortId, emailShortId, provider, channelLabel, family, label, email, name, avatar, customerId, userKey, source} | null}
 */
function extractFingerprint(source) {
  const credText = source && source.credentialsText;
  const profile = credText ? readCredentialProfile(parseJsonText(credText)) : readCredentialProfile();

  // 0.【权威来源】credentials.json 里当前登录通道的 user_info / access_token——「现在登录了谁」的唯一真相。
  //    config.json 的 provider apiKey 是全局配置（第一个账号登录后写入就一直留着，换号不变），
  //    曾把它排第一优先级导致换了账号仍识别成第一个账号。
  if (profile) {
    let uid = profile.credentialUserId || profile.accessUserId || null;
    if (uid) {
      uid = String(uid);
      const shortId = uid.slice(0, 8);
      const email = profile.email;
      const emailShortId = email ? ("em-" + simpleHash(email.toLowerCase()).slice(0, 10)) : shortId;
      return {
        userId: uid, shortId, emailShortId,
        provider: profile.activeProvider,
        channelLabel: profile.channelLabel, family: profile.family,
        label: (profile.email || profile.name) || ("账号-" + shortId),
        email, name: profile.name, avatar: profile.avatar,
        customerId: profile.customerId, userKey: profile.userKey,
        source: "credentials." + profile.activeProvider + ".user_info",
      };
    }
  }

  // 1. 次选：config.json 里带明文 JWT apiKey 的 provider（仅当 credentials 没有身份时）
  try {
    const rawCfg = parseJsonText(source && source.configText) || readJsonFile(CONFIG_FILE);
    const providers = rawCfg.provider || {};
    const candidates = [];
    for (const [id, p] of Object.entries(providers)) {
      const apiKey = p && p.options && p.options.apiKey;
      if (!apiKey || typeof apiKey !== "string") continue;
      if (apiKey.indexOf("enc:") === 0 || apiKey.split(".").length < 3) continue;   // 加密或非 JWT 跳过
      candidates.push({ id, provider: p, apiKey });
    }
    candidates.sort((a, b) => (b.provider.enabled ? 1 : 0) - (a.provider.enabled ? 1 : 0));
    for (const c of candidates) {
      const payload = decodeJwt(c.apiKey);
      if (payload && (payload.user_id || payload.sub)) {
        const uid = String(payload.user_id || payload.sub);
        const shortId = uid.slice(0, 8);
        const email = profile && profile.email;
        const emailShortId = email ? ("em-" + simpleHash(email.toLowerCase()).slice(0, 10)) : shortId;
        return {
          userId: uid, shortId, emailShortId,
          provider: c.id, channelLabel: profile && profile.channelLabel, family: profile && profile.family,
          label: (profile && (profile.email || profile.name)) || ("账号-" + shortId),
          email, name: profile && profile.name, avatar: profile && profile.avatar,
          customerId: profile && profile.customerId, userKey: profile && profile.userKey,
          source: profile && profile.email ? "config.jwt+credentials.user_info" : "config.jwt",
        };
      }
    }
  } catch (e) { }

  // 2. 兜底：config 里解不出 JWT 时，用 active_provider 加密串弱哈希（仅去重用）
  try {
    const rawCred = credText ? parseJsonText(credText) : readJsonFile(CREDENTIALS_FILE);
    const ap = (rawCred && rawCred["oauth:active_provider"]) || "";
    const hash = simpleHash(ap);
    const shortId = hash.slice(0, 8);
    const email = profile && profile.email;
    const emailShortId = email ? ("em-" + simpleHash(email.toLowerCase()).slice(0, 10)) : shortId;
    return {
      userId: (profile && (profile.credentialUserId || profile.accessUserId)) || ("enc-" + hash),
      shortId, emailShortId,
      provider: (profile && profile.activeProvider) || "(encrypted)",
      channelLabel: profile && profile.channelLabel, family: profile && profile.family,
      label: (profile && (profile.email || profile.name)) || ("账号-" + shortId),
      email: profile && profile.email, name: profile && profile.name, avatar: profile && profile.avatar,
      customerId: profile && profile.customerId, userKey: profile && profile.userKey,
      source: profile && profile.email ? "credentials.user_info" : "credentials.fallback",
    };
  } catch (e) { }
  return null;
}

/* ---------------- 快照读 / 写 / 备份 / 恢复（纯 fs，三平台） ---------------- */

function atomicWrite(filePath, content) {
  const tmp = filePath + ".tmp";
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);   // 同盘 rename 原子
}

function readSnapshot() {
  return {
    credentials: fs.readFileSync(CREDENTIALS_FILE, "utf8"),
    config: fs.readFileSync(CONFIG_FILE, "utf8"),
  };
}

function readSnapshotStrict() {
  const missing = [CREDENTIALS_FILE, CONFIG_FILE].filter((p) => { try { fs.accessSync(p); return false; } catch (e) { return true; } });
  if (missing.length) throw new Error("登录态文件缺失: " + missing.join(", ") + "（请先在 ZCode 登录）");
  return readSnapshot();
}

function writeSnapshot(snap) {
  atomicWrite(CREDENTIALS_FILE, snap.credentials);
  atomicWrite(CONFIG_FILE, snap.config);
}

/** 把当前登录态备份到 .last（回滚用） */
function backupCurrent() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const cur = readSnapshot();
  fs.writeFileSync(path.join(BACKUP_DIR, "credentials.json"), cur.credentials, "utf8");
  fs.writeFileSync(path.join(BACKUP_DIR, "config.json"), cur.config, "utf8");
}

function restoreLast() {
  atomicWrite(CREDENTIALS_FILE, fs.readFileSync(path.join(BACKUP_DIR, "credentials.json"), "utf8"));
  atomicWrite(CONFIG_FILE, fs.readFileSync(path.join(BACKUP_DIR, "config.json"), "utf8"));
}

function hasLastBackup() {
  try {
    return fs.existsSync(path.join(BACKUP_DIR, "credentials.json")) && fs.existsSync(path.join(BACKUP_DIR, "config.json"));
  } catch (e) { return false; }
}

/** 记录一次切换结果（面板/设置页据此显示上次切换） */
function writeLastSwitch(record) {
  try {
    ensureDataDir();
    fs.writeFileSync(LAST_SWITCH_FILE, JSON.stringify(Object.assign({ at: Date.now() }, record), null, 2), "utf8");
  } catch (e) { }
}

function readLastSwitch() {
  return readJsonFile(LAST_SWITCH_FILE);
}

/* 切到非 bigmodel 家族账号时同步宿主 setting.json 的 providerFamilyDomain（纯 JSON 改写，
 * 官方写设置是「读盘+合并+原子替换」，不会被 App 后续写冲掉；纯 fs，可在 before-quit 里同步调用） */
function patchProviderFamilySetting(family) {
  if (!FAMILY_HOST[family]) return false;
  const settingFile = path.join(path.dirname(CREDENTIALS_FILE), "setting.json");
  let raw;
  try { raw = fs.readFileSync(settingFile, "utf8"); } catch (e) { return false; }
  let settings;
  try { settings = JSON.parse(raw); } catch (e) { return false; }
  if (!settings || typeof settings !== "object") return false;
  if (settings.providerFamilyDomain === family) return false;
  settings.providerFamilyDomain = family;
  settings.providerFamilyDomainUpdatedAt = Date.now();
  settings.providerFamilyDomainMigrated = true;
  try {
    const tmp = settingFile + ".zusage.tmp";
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf8");
    fs.renameSync(tmp, settingFile);
    return true;
  } catch (e) { return false; }
}

/* ---------------- 快照管理（list / capture / load / remove / rename / apikey） ---------------- */

function metaPath(id) { return path.join(STORE_DIR, id + ".meta.json"); }
function snapPath(id) { return path.join(STORE_DIR, id + ".snap.json"); }

function ensureStore() {
  if (!fs.existsSync(STORE_DIR)) fs.mkdirSync(STORE_DIR, { recursive: true });
}

/** 账号的登录通道：新快照 meta.provider 就是登录类型；旧格式按快照登录态重判 */
function channelOfAccount(meta, snap) {
  let provider = meta.provider || null;
  let userId = meta.userId || null;
  if (!channelOf(provider) && snap && snap.credentials) {
    const ch = readChannel(parseJsonText(snap.credentials));
    if (ch.known) {
      provider = ch.provider;
      if (!userId && ch.userId) userId = ch.userId;
    }
  }
  return { provider, label: channelOf(provider) ? channelLabel(provider) : null, userId };
}

/** 列出所有已保存账号（apiKey 绝不出本函数——只暴露 hasApiKey 布尔） */
function listAccounts() {
  ensureStore();
  let files = [];
  try { files = fs.readdirSync(STORE_DIR).filter((f) => f.endsWith(".meta.json")); } catch (e) { return []; }
  const result = [];
  for (const f of files) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(STORE_DIR, f), "utf8"));
      let snap = null;
      let complete = false;
      try {
        snap = loadSnapshot(meta.id);
        complete = !!(snap && snap.credentials && snap.config);
      } catch (e) { }
      const ch = channelOfAccount(meta, snap);
      // 旧快照的 meta.provider 不是登录类型 → 回写更正，之后不必再解密重判
      if (ch.provider !== meta.provider && channelOf(ch.provider)) {
        try {
          meta.provider = ch.provider;
          if (ch.userId && !meta.userId) meta.userId = ch.userId;
          fs.writeFileSync(metaPath(meta.id), JSON.stringify(meta, null, 2), "utf8");
        } catch (e) { }
      }
      const apiKey = meta.apiKey;
      const safe = Object.assign({}, meta);
      delete safe.apiKey;
      result.push(Object.assign(safe, {
        provider: ch.provider,
        channelLabel: ch.label,
        autoToken: ch.userId ? tokenSummary(ch.userId) : null,
        hasApiKey: !!apiKey,
        complete,
      }));
    } catch (e) { }
  }
  result.sort((a, b) => (a.capturedAt || 0) - (b.capturedAt || 0));
  return result;
}

/**
 * 把当前登录态捕获为快照。账号唯一键 = userId（JWT user_id）前 8 位；
 * 跨 id 去重：已有快照的 userId 相同即同一账号（历史 emailShortId 快照仍兼容）。
 */
function captureSnapshot(opts = {}) {
  const label = opts.label, note = opts.note || "", overwrite = opts.overwrite === true;
  ensureStore();
  const fp = extractFingerprint();
  if (!fp) throw new Error("无法从当前登录态提取账号指纹（请先在 ZCode 里登录任意账号）");
  const id = fp.shortId;
  const dup = listAccounts().find((a) => a.userId && fp.userId && a.userId === fp.userId && a.id !== id);
  if (dup && !overwrite) {
    return { id: dup.id, meta: dup, created: false, skipped: true, message: "当前登录的就是「" + dup.label + "」（userId 相同），未重复保存" };
  }
  let oldMeta = null;
  if (fs.existsSync(metaPath(id))) {
    if (!overwrite) {
      oldMeta = readJsonFile(metaPath(id));
      return { id, meta: oldMeta, created: false, skipped: true, message: "该账号已存在（" + ((oldMeta && oldMeta.label) || id) + "）" };
    }
    oldMeta = readJsonFile(metaPath(id));
  }
  if (dup && overwrite) { try { removeSnapshot(dup.id); } catch (e) { } }

  const snap = readSnapshotStrict();
  const snapPayload = { credentials: snap.credentials, config: snap.config };
  fs.writeFileSync(snapPath(id), JSON.stringify(snapPayload), "utf8");

  let provider = fp.provider, channelLabelV = fp.channelLabel || null, familyV = fp.family || null;
  if (!channelOf(provider)) {
    const ch = readChannel(parseJsonText(snap.credentials));
    if (ch.known) { provider = ch.provider; channelLabelV = ch.label; familyV = ch.family; }
  }
  const meta = {
    id,
    shortId: fp.shortId,
    emailShortId: fp.emailShortId || fp.shortId,
    userId: fp.userId,
    provider,
    channelLabel: channelLabelV,
    family: familyV,
    label: label || fp.label,
    email: fp.email,
    name: fp.name,
    source: fp.source,
    note,
    capturedAt: Date.now(),
  };
  // 覆盖同一账号时保留已保存的 apiKey（重登录刷新令牌不该把手填 key 清掉）
  if (oldMeta && oldMeta.apiKey) meta.apiKey = oldMeta.apiKey;
  fs.writeFileSync(metaPath(id), JSON.stringify(meta, null, 2), "utf8");
  return { id, meta, created: true };
}

function loadSnapshot(id) {
  const p = snapPath(id);
  if (!fs.existsSync(p)) throw new Error("找不到账号快照: " + id);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function accountMeta(id) {
  if (!fs.existsSync(metaPath(id))) throw new Error("找不到账号: " + id);
  return JSON.parse(fs.readFileSync(metaPath(id), "utf8"));
}

/** 设置/清除账号的手填长效 apiKey（存在 meta；格式校验 32hex.16位） */
function setApiKey(id, apiKey) {
  const m = accountMeta(id);
  const v = String(apiKey || "").trim();
  if (v) {
    if (!/^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/.test(v)) throw new Error("apiKey 格式不对（应为 32位hex.16位字母数字，在 bigmodel.cn 控制台复制）");
    m.apiKey = v;
  } else {
    delete m.apiKey;
  }
  fs.writeFileSync(metaPath(id), JSON.stringify(m, null, 2), "utf8");
  return m;
}

function getApiKey(id) {
  try { return accountMeta(id).apiKey || null; } catch (e) { return null; }
}

function removeSnapshot(id) {
  let removed = 0;
  for (const f of [metaPath(id), snapPath(id)]) {
    try { fs.unlinkSync(f); removed++; } catch (e) { }
  }
  return removed > 0;
}

function renameAccount(id, label, note) {
  const m = accountMeta(id);
  if (label) m.label = label;
  if (note !== undefined) m.note = note;
  fs.writeFileSync(metaPath(id), JSON.stringify(m, null, 2), "utf8");
  return m;
}

/** 当前登录态指纹 */
function currentAccount() {
  return extractFingerprint();
}

module.exports = {
  // 路径
  HOME, ZCODE_V2_DIR, CREDENTIALS_FILE, CONFIG_FILE,
  DATA_DIR, STORE_DIR, BACKUP_DIR, LAST_SWITCH_FILE, TOKEN_CACHE_FILE, QUOTA_CACHE_FILE,
  // 解析与解密
  parseJsonText, readJsonFile, ahDec, ensureV2KeyWarm, safeDecrypt, decryptJson,
  // 通道
  CHANNELS, FAMILY_HOST, channelOf, channelLabel, familyOfLoginProvider,
  readChannel, currentChannel, familyOfCredentialsText,
  // 令牌缓存
  tokenSummary, cachedToken, rememberToken, rememberFailure, ownsConfigKey, pickConfigKey,
  readTokenCache, writeTokenCache, TOKEN_SAFETY_MS,
  // 指纹
  decodeJwt, readCredentialProfile, extractFingerprint,
  // 快照与登录态
  readSnapshot, readSnapshotStrict, writeSnapshot, backupCurrent, restoreLast, hasLastBackup,
  atomicWrite, writeLastSwitch, readLastSwitch, patchProviderFamilySetting,
  // 快照管理
  listAccounts, captureSnapshot, loadSnapshot, accountMeta, setApiKey, getApiKey,
  removeSnapshot, renameAccount, currentAccount, metaPath, snapPath,
};
