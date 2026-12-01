'use strict';
/* 账号管家核心（多账号快照 / 身份指纹 / 登录通道）——usage-statusbar 内置账号管理的数据面。
 *
 * 来源与许可：从 jyhua/zcode-account-hub（MIT，前身 smartlizi/zcode-account-switcher，MIT）
 * 的 scripts/lib/{paths,fingerprint,manager,zcodeCrypto,channels 部分} 移植改造，见 THIRD_PARTY_NOTICES.md。
 * 主要改造：
 *   - 引擎跑在宿主主进程内（不再是独立 CLI），切换走 最终 quit 事件落盘并安排 relaunch（见 inject-main.cjs），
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
const { execFileSync } = require("child_process");
const { makeHostDecryptor, deriveCipherKey, resolveQuotaPaths } = require("./quota-client.cjs");

const HOME = process.env.ZCODE_DESKTOP_HOME_DIR || os.homedir();
const SETTING_FILE = path.join(HOME, ".zcode", "v2", "setting.json");
function hostPaths(settings) {
  const base = typeof settings?.dataBaseDir === "string" ? settings.dataBaseDir.trim() : "";
  return resolveQuotaPaths({ defaultHome: HOME, dataBaseDir: path.isAbsolute(base) ? base : undefined });
}
const { credsPath: CREDENTIALS_FILE, credsDir: ZCODE_V2_DIR } = hostPaths(readJsonFile(SETTING_FILE));
const CONFIG_FILE = path.join(ZCODE_V2_DIR, "config.json");

/* 插件数据目录：快照 / 缓存 / 切换记录。不放插件运行目录 —— 那里随插件更新被整体替换 */
const DEFAULT_DATA_DIR = path.resolve(HOME, ".zcode", "zusage-accounts");
const DATA_DIR = path.resolve(process.env.ZUSAGE_ACCOUNTS_DIR || DEFAULT_DATA_DIR);
const STORE_DIR = path.join(DATA_DIR, "accounts");
const BACKUP_DIR = path.join(DATA_DIR, ".last");
const BACKUP_FILE = path.join(BACKUP_DIR, "snapshot.json");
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
  return ahDec.ensureKey();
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
  try { return text ? JSON.parse(text.replace(/^\uFEFF/, "")) : null; } catch (e) { return null; }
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

function channelOf(providerId) { return Object.hasOwn(CHANNELS, providerId) ? CHANNELS[providerId] : null; }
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
  const ownToken = dec(`oauth:${provider}:access_token`);
  const payload = decodeJwt(ownToken);
  const uid = [userInfo?.user_id, userInfo?.id, payload?.user_id, payload?.sub].find((value) =>
    (typeof value === "string" && value.trim() && value.trim().toLowerCase() !== "unknown") || Number.isSafeInteger(value));
  const userId = uid == null ? null : String(uid).trim();
  // linked_bigmodel 只在 userId 与当前账号一致时才认（官方 tokenSetFromSnapshot）
  const linkedRaw = decryptJson(cred["oauth:linked_bigmodel"]);
  const linked = !!(ch.family === "bigmodel" && linkedRaw?.userId === userId && userId &&
    typeof linkedRaw.customerId === "string" && linkedRaw.customerId.trim() &&
    typeof linkedRaw.accessToken === "string" && linkedRaw.accessToken.trim());
  const direct = provider === "zai" || provider === "bigmodel";
  const familyToken = linked ? linkedRaw.accessToken : direct ? ownToken : "";
  const via = linked ? "oauth:linked_bigmodel.accessToken" : direct ? `oauth:${provider}:access_token` : "";
  const identity = linked ? linkedRaw.customerId.trim() : direct ? userId : null;
  return Object.assign(base, { userId, userInfo, familyToken, familyTokenVia: via, familyMaterial: !!familyToken, accountIdentity: identity, linked });
}

/** 当前登录态的通道上下文（读宿主 credentials.json） */
function currentChannel() {
  return readChannel(readJsonFile(CREDENTIALS_FILE));
}

/* ---------------- 短时查询令牌缓存（明文 0600，不含长效凭据） ---------------- */

const TOKEN_SAFETY_MS = 5 * 60 * 1000;          // 剩余不足 5 分钟视为过期
let privateReady = false;
const windowsAclSet = new Set();

// Node 的 mode 在 Windows 上不限制其他用户。先锁定 ACL 再写文件内容。
function restrictWindowsAccess(file, directory) {
  const program = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const acl = directory ? "DirectorySecurity" : "FileSecurity";
  const inherit = directory ? "ContainerInherit,ObjectInherit" : "None";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    `$acl = New-Object System.Security.AccessControl.${acl}`,
    "$acl.SetAccessRuleProtection($true,$false)",
    `$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','${inherit}','None','Allow')`,
    "$acl.AddAccessRule($rule)",
    "Set-Acl -LiteralPath $env:ZUSAGE_ACCESS_CONTROL_PATH -AclObject $acl",
  ].join("\n");
  try {
    execFileSync(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, ZUSAGE_ACCESS_CONTROL_PATH: file },
      windowsHide: true, timeout: 5000, stdio: "ignore",
    });
  } catch (e) { throw new Error("无法保护账号数据的 Windows 文件权限"); }
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory()) throw new Error("账号数据目录无效");
  if (process.platform === "win32") {
    if (!windowsAclSet.has(dir)) { restrictWindowsAccess(dir, true); windowsAclSet.add(dir); }
  } else if ((stat.mode & 0o777) !== 0o700) {
    fs.chmodSync(dir, 0o700);
  }
}

function protectExistingFile(file, migrateWindows = false) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (e) { if (e.code === "ENOENT") return; throw e; }
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("账号数据文件无效");
  if (process.platform === "win32") {
    if (migrateWindows) restrictWindowsAccess(file, false);
  } else if ((stat.mode & 0o777) !== 0o600) {
    fs.chmodSync(file, 0o600);
  }
}

function ensureDataDir() {
  if (privateReady) { ensurePrivateDir(DATA_DIR); return; }
  const cacheFile = /^(?:last-switch|token-cache|quota-cache)\.json(?:\.tmp|\.zusage-[0-9a-f-]+\.tmp)?$/;
  try {
    if (fs.lstatSync(DATA_DIR).isSymbolicLink()) throw new Error("账号数据目录不能是链接");
    if (DATA_DIR !== DEFAULT_DATA_DIR && fs.readdirSync(DATA_DIR).some((name) => name !== "accounts" && name !== ".last" && !cacheFile.test(name))) {
      throw new Error("请为账号管家使用独立的数据目录");
    }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  ensurePrivateDir(DATA_DIR);
  for (const entry of fs.readdirSync(DATA_DIR)) {
    const file = path.join(DATA_DIR, entry);
    if (entry === "accounts" || entry === ".last") {
      ensurePrivateDir(file);
      const known = entry === "accounts" ? /\.(?:meta|snap)\.json(?:\.zusage-[0-9a-f-]+\.tmp)?$/ : /^(?:snapshot|credentials|config)\.json(?:\.zusage-[0-9a-f-]+\.tmp)?$/;
      for (const child of fs.readdirSync(file)) if (known.test(child)) protectExistingFile(path.join(file, child), true);
    } else if (cacheFile.test(entry)) {
      protectExistingFile(file, true);
    }
  }
  privateReady = true;
}

function readTokenCache() {
  return readJsonFile(TOKEN_CACHE_FILE) || {};
}

function writeTokenCache(cache) {
  ensureDataDir();
  atomicWrite(TOKEN_CACHE_FILE, JSON.stringify(cache, null, 2));
}

/** 缓存摘要（不含令牌本体），供账号列表展示「自动凭据」状态 */
function tokenSummary(accountKey) {
  if (!accountKey) return null;
  const e = readTokenCache()[accountKey];
  if (!e) return null;
  const valid = !!(e.token && e.expiresAt && e.expiresAt - Date.now() > TOKEN_SAFETY_MS);
  return { valid, expiresAt: e.expiresAt || null, mintedAt: e.mintedAt || null, lastError: e.lastError || null, lastTriedAt: e.lastTriedAt || null };
}

function cachedToken(accountKey) {
  if (!accountKey) return null;
  const e = readTokenCache()[accountKey];
  if (!e || !e.token || !e.expiresAt) return null;
  if (e.expiresAt - Date.now() <= TOKEN_SAFETY_MS) return null;
  return { token: e.token, expiresAt: e.expiresAt };
}

function rememberToken(accountKey, channel, minted) {
  if (!accountKey) return;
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

function forgetToken(accountKey, rejectedToken) {
  if (!accountKey) return;
  const cache = readTokenCache();
  const entry = cache[accountKey];
  if (entry?.token !== rejectedToken) return;
  delete entry.token;
  delete entry.expiresAt;
  writeTokenCache(cache);
}

function rememberFailure(accountKey, channel, code) {
  if (!accountKey) return;
  const cache = readTokenCache();
  const prev = cache[accountKey] || {};
  cache[accountKey] = Object.assign({}, prev, { provider: channel.provider, lastError: code, lastTriedAt: Date.now() });
  writeTokenCache(cache);
}

/** 长效 key「<32hex>.<16位>」的前 32 位就是 keyId；只有 keyId 对得上才说明这把 key 属于该账号 */
function ownsConfigKey(accountKey, key) {
  if (!accountKey || !isApiKey(key)) return false;
  const known = readTokenCache()[accountKey];
  return !!(known && known.keyId && known.keyId === key.slice(0, 32));
}

/** config.json 里 enabled 优先的 provider apiKey（解密 enc:v1/v2）；没有则 null */
function isApiKey(value) { return typeof value === "string" && /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/.test(value); }

function pickConfigKey(config, accountKey) {
  const providers = config && config.provider && typeof config.provider === "object" ? config.provider : {};
  const entries = Object.entries(providers).sort((a, b) => ((b[1] && b[1].enabled) ? 1 : 0) - ((a[1] && a[1].enabled) ? 1 : 0));
  for (const [, p] of entries) {
    const raw = p && p.options && p.options.apiKey;
    if (typeof raw !== "string" || raw.length < 20) continue;
    const plain = safeDecrypt(raw);
    if (ownsConfigKey(accountKey, plain)) return plain;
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

function accountKeyOf(channel) {
  if (!channel?.known || !channel.userId) return null;
  return "ah2-" + crypto.createHash("sha256").update(JSON.stringify([channel.provider, channel.userId])).digest("hex");
}

function planKeyOf(channel) {
  const account = accountKeyOf(channel);
  if (!account || !channel.accountIdentity) return null;
  return "plan1-" + crypto.createHash("sha256").update(JSON.stringify([account, channel.family, channel.linked, channel.accountIdentity])).digest("hex");
}

function extractFingerprint(source) {
  const raw = source ? parseJsonText(source.credentialsText) : readJsonFile(CREDENTIALS_FILE);
  const ch = readChannel(raw);
  const accountKey = accountKeyOf(ch);
  if (!accountKey) return null;
  const user = ch.userInfo || {};
  const email = typeof user.email === "string" ? user.email : null;
  const name = user.displayName || user.name || user.username || null;
  const shortId = accountKey.slice(4, 12);
  return { accountKey, planKey: planKeyOf(ch), shortId, userId: ch.userId, provider: ch.provider, family: ch.family,
    channelLabel: ch.label, email, name, label: name || email || ("账号-" + shortId) };   // 昵称优先：phone 登录的 email 是 xxx@phone.local，不当显示名
}

/* ---------------- 快照读 / 写 / 备份 / 恢复 ---------------- */

function atomicWrite(file, content) {
  const tmp = file + ".zusage-" + crypto.randomUUID() + ".tmp";
  let created = false;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    created = true;
    try {
      if (process.platform === "win32" && (file === CREDENTIALS_FILE || file === SETTING_FILE)) restrictWindowsAccess(tmp, false);
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    created = false;
  } finally {
    if (created) try { fs.unlinkSync(tmp); } catch (e) { }
  }
}

function readOptional(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

// 宿主 OAuthCredentialRepo 的会话组；同一文件里的远端工作区等凭据不属于账号切换。
function isLoginCredential(key) {
  return key === "zcodejwttoken" || /^oauth:(?:active_provider|session_revision|linked_bigmodel|login_attribution|(?:bigmodel|zai|zai_cn):(?:access_token|refresh_token|user_info))$/.test(key);
}

function selectCredentials(credentials, selectLogin) {
  return Object.fromEntries(Object.entries(credentials).filter(([key]) => isLoginCredential(key) === selectLogin));
}

function readSnapshot() {
  const raw = readOptional(CREDENTIALS_FILE);
  const credentials = raw === null ? {} : parseJsonText(raw);
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) throw new Error("宿主凭据文件格式无效");
  return { credentials: JSON.stringify(selectCredentials(credentials, true)), config: readJsonFile(CONFIG_FILE) };
}

function readLastBackup() {
  if (fs.existsSync(BACKUP_FILE)) return JSON.parse(fs.readFileSync(BACKUP_FILE, "utf8"));
  const credentials = readOptional(path.join(BACKUP_DIR, "credentials.json"));
  return credentials === null ? null : { credentials };
}

function hasLastBackup() {
  try { return !!extractFingerprint({ credentialsText: readLastBackup()?.credentials }); } catch (e) { return false; }
}

function validateSwitchTarget(target, now = Date.now()) {
  const credentials = parseJsonText(target?.credentials);
  const channel = readChannel(credentials);
  const profile = extractFingerprint({ credentialsText: target?.credentials });
  if (!profile || !channel.userInfo) throw new Error("无法恢复目标账号，请重新登录后更新快照");
  if (channel.provider !== "bigmodel" && !channel.zcodeJwt.trim()) throw new Error("目标账号缺少登录凭据，请重新登录后更新快照");
  const tokens = [channel.zcodeJwt];
  if (channel.provider !== "zai_cn") tokens.push(safeDecrypt(credentials[`oauth:${channel.provider}:access_token`]));
  if (tokens.some((token) => {
    const expiresAt = decodeJwt(token)?.exp;
    return typeof expiresAt === "number" && Number.isFinite(expiresAt) && expiresAt * 1000 <= now;
  })) throw new Error("目标账号的登录凭据已过期，请重新登录后更新快照");
  return profile;
}

function hostSettingsForSwitch() {
  const raw = readOptional(SETTING_FILE);
  const settings = raw === null ? {} : parseJsonText(raw);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("宿主设置格式无效");
  if (hostPaths(settings).credsPath !== CREDENTIALS_FILE) throw new Error("宿主数据目录已更改，请先完成迁移重启");
  return { raw, settings };
}

/** 在已确认退出时替换账号。全局 config.json 保持原样。 */
function switchSnapshot(target, restart) {
  const { raw: rawSetting, settings } = hostSettingsForSwitch();
  const current = readOptional(CREDENTIALS_FILE);
  const currentCredentials = current === null ? {} : parseJsonText(current);
  if (!currentCredentials || typeof currentCredentials !== "object" || Array.isArray(currentCredentials)) {
    throw new Error("宿主凭据文件格式无效");
  }
  const targetProfile = validateSwitchTarget(target);
  ensureDataDir();
  ensurePrivateDir(BACKUP_DIR);

  const family = targetProfile.family;
  const updateFamily = settings.providerFamilyDomain !== family;
  const previousBackup = readOptional(BACKUP_FILE);
  const beforeLogin = JSON.stringify(selectCredentials(currentCredentials, true));
  const targetLogin = selectCredentials(parseJsonText(target.credentials), true);
  const nextCredentials = JSON.stringify({ ...selectCredentials(currentCredentials, false), ...targetLogin }, null, 2);
  const changes = [
    [BACKUP_FILE, previousBackup, JSON.stringify({ credentials: beforeLogin })],
    [CREDENTIALS_FILE, current, nextCredentials],
  ];
  if (updateFamily) {
    settings.providerFamilyDomain = family;
    settings.providerFamilyDomainUpdatedAt = Date.now();
    settings.providerFamilyDomainMigrated = true;
    changes.push([SETTING_FILE, rawSetting, JSON.stringify(settings, null, 2)]);
  }
  const applied = [];
  try {
    for (const change of changes) {
      if (readOptional(change[0]) !== change[1]) throw new Error("宿主或账号数据已变更");
      atomicWrite(change[0], change[2]);
      applied.push(change);
    }
    // 无需改套餐家族时也要核对设置，避免迁移在切换期间发生。
    if (!updateFamily && readOptional(SETTING_FILE) !== rawSetting) throw new Error("宿主设置已变更");
    if (restart && restart() === false) throw new Error("无法安排重启");
  } catch (e) {
    let recoveryFailed = false;
    for (const [file, original, written] of applied.reverse()) {
      if (file === BACKUP_FILE && recoveryFailed) continue;
      try {
        if (readOptional(file) !== written) { recoveryFailed = true; continue; }
        if (original === null) fs.unlinkSync(file);
        else atomicWrite(file, original);
      } catch (restoreError) { recoveryFailed = true; }
    }
    throw new Error(recoveryFailed ? "切换失败，自动恢复未完成" : "切换失败，原登录态已保留", { cause: e });
  }
}

function writeLastSwitch(record) {
  try {
    ensureDataDir();
    atomicWrite(LAST_SWITCH_FILE, JSON.stringify(Object.assign({ at: Date.now() }, record), null, 2));
  } catch (e) { }
}

function readLastSwitch() {
  return readJsonFile(LAST_SWITCH_FILE);
}

/* ---------------- 快照管理（list / capture / load / remove / rename / apikey） ---------------- */

function checkedId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error("账号 ID 无效");
  return id;
}
function metaPath(id) { return path.join(STORE_DIR, checkedId(id) + ".meta.json"); }
function snapPath(id) { return path.join(STORE_DIR, checkedId(id) + ".snap.json"); }

function ensureStore() {
  ensureDataDir();
  ensurePrivateDir(STORE_DIR);
}

function listAccounts() {
  ensureStore();
  const result = [];
  const ids = new Set(fs.readdirSync(STORE_DIR).map((file) => /^(.*)\.(?:meta|snap)\.json$/.exec(file)?.[1]).filter(Boolean));
  for (const id of ids) {
    let meta = null, fp = null;
    try {
      checkedId(id);
      try { meta = accountMeta(id); } catch (e) { }
      try { fp = extractFingerprint({ credentialsText: loadSnapshot(id).credentials }); } catch (e) { }
      result.push({
        id, accountKey: fp?.accountKey || null, shortId: fp?.shortId || meta?.shortId,
        provider: fp?.provider || null, family: fp?.family || null,
        channelLabel: fp?.channelLabel || null,
        // 展示名：手改 label > 昵称 > label；旧快照 label 若是当年按 email 存的（含 @）且昵称在，用昵称
        label: (function () { const raw = meta?.label || fp?.label || id; const nick = fp?.name || meta?.name; return (nick && /[^s@]+@[^s@]+.[^s@]+/.test(raw)) ? nick : raw; })(),
        email: fp?.email || meta?.email,
        name: fp?.name || meta?.name, note: meta?.note, capturedAt: meta?.capturedAt,
        autoToken: tokenSummary(fp?.planKey), hasApiKey: !!meta?.apiKey, complete: !!(meta && fp),
      });
    } catch (e) { }
  }
  return result.sort((a, b) => (a.capturedAt || 0) - (b.capturedAt || 0));
}

function captureSnapshot({ label } = {}) {
  const snap = readSnapshot();
  const fp = extractFingerprint({ credentialsText: snap.credentials });
  if (!fp) throw new Error("无法确认当前账号身份，请重新登录或稍后再试");
  const existing = listAccounts().find((a) => a.accountKey === fp.accountKey || (a.id === fp.accountKey && !a.accountKey));
  const id = existing?.id || fp.accountKey;
  let oldMeta = null;
  if (existing) {
    try { oldMeta = accountMeta(id); }
    catch (e) { if (fs.existsSync(metaPath(id))) throw e; }
  }
  const configKey = pickConfigKey(snap.config, fp.planKey);
  // 旧版查询 Key 仅保留已确认属于本账号的一条，避免复制全局自定义供应商的凭据。
  const config = configKey ? JSON.stringify({ provider: { account: { options: { apiKey: configKey } } } }) : null;
  if (!oldMeta) {
    if (!existing && (fs.existsSync(metaPath(id)) || fs.existsSync(snapPath(id)))) throw new Error("已有同名快照无法读取，请先检查账号列表");
    const meta = { id, shortId: fp.shortId, label: label || fp.label, capturedAt: Date.now() };
    atomicWrite(metaPath(id), JSON.stringify(meta, null, 2));
  }
  try {
    atomicWrite(snapPath(id), JSON.stringify({ credentials: snap.credentials, config }));
  } catch (e) {
    if (!oldMeta) try { fs.unlinkSync(metaPath(id)); } catch (cleanupError) { }
    throw e;
  }
  return { id, label: oldMeta?.label || label || fp.label, updated: !!existing };
}

function loadSnapshot(id) {
  const p = snapPath(id);
  protectExistingFile(p);
  if (!fs.existsSync(p)) throw new Error("找不到账号快照: " + id);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function accountMeta(id) {
  protectExistingFile(metaPath(id));
  if (!fs.existsSync(metaPath(id))) throw new Error("找不到账号: " + id);
  return JSON.parse(fs.readFileSync(metaPath(id), "utf8"));
}

/** 设置/清除账号的手填长效 apiKey（存在 meta；格式校验 32hex.16位） */
function setApiKey(id, apiKey, accountKey) {
  const m = accountMeta(id);
  const v = String(apiKey || "").trim();
  if (v) {
    if (!accountKey || !isApiKey(v)) throw new Error("apiKey 格式不对（应为 32位hex.16位字母数字，在 bigmodel.cn 控制台复制）");
    m.apiKey = v;
    m.apiKeyAccount = accountKey;
  } else {
    delete m.apiKey;
    delete m.apiKeyAccount;
  }
  atomicWrite(metaPath(id), JSON.stringify(m, null, 2));
  return m;
}

function getApiKey(id, accountKey) {
  try {
    const meta = accountMeta(id);
    return accountKey && meta.apiKeyAccount === accountKey ? meta.apiKey || null : null;
  } catch (e) { return null; }
}

function removeSnapshot(id) {
  let removed = 0;
  for (const f of [snapPath(id), metaPath(id)]) {
    try { fs.unlinkSync(f); removed++; }
    catch (e) { if (e.code !== "ENOENT") throw new Error("无法删除账号快照，请重试", { cause: e }); }
  }
  return removed > 0;
}

function renameAccount(id, label, note) {
  const m = accountMeta(id);
  if (label) m.label = label;
  if (note !== undefined) m.note = note;
  atomicWrite(metaPath(id), JSON.stringify(m, null, 2));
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
  readChannel, currentChannel,
  // 令牌缓存
  tokenSummary, cachedToken, forgetToken, rememberToken, rememberFailure, ownsConfigKey, pickConfigKey,
  readTokenCache, writeTokenCache, TOKEN_SAFETY_MS,
  // 指纹
  decodeJwt, extractFingerprint, accountKeyOf, planKeyOf, isApiKey,
  // 快照与登录态
  readSnapshot, readLastBackup, switchSnapshot, hasLastBackup, hostSettingsForSwitch, validateSwitchTarget,
  atomicWrite, ensureDataDir, writeLastSwitch, readLastSwitch,
  // 快照管理
  listAccounts, captureSnapshot, loadSnapshot, accountMeta, setApiKey, getApiKey,
  removeSnapshot, renameAccount, currentAccount, metaPath, snapPath,
};
