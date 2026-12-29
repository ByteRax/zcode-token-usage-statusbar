"use strict";
/* T065 本地收藏与已读／最近访问（specs/community.md §6「按账号保存本地收藏、已读、最近访问和清除入口」、
 * §7 草稿按身份隔离、§9 资源全部支持释放；工具层纪律 specs/community-bridge-contract.md §6.2）。
 * 存储位置：<dataPath>/community/local/<身份键安全编码>.json，按身份（auth.cacheKey()：
 * "guest"／"user:<login>"）分文件——身份切换自然隔离，A 账号的数据 B 读不到。
 * 文件名编码（与 community-write 草稿目录同一惯例）：identityKey 原样过白名单
 * /^(guest|user:[A-Za-z0-9-]{1,39})$/ 后，冒号编码为下划线（"user:alice" → "user_alice.json"），
 * 文件名不含冒号与路径分隔符（Windows NTFS 的冒号是数据流分隔符），编码结果再过收紧白名单。
 * 内容形状（version 固定 1）：{ version, favorites:[<issue>…新收藏在前], read:{<issue>:<ts>},
 * recent:[{issue, ts}…最新在前], unreadRemind:<bool> }——只有帖号、时间戳与一枚本地布尔偏好，
 * 绝不含凭据、登录名原文或任何帖子正文。unreadRemind（T066「未读提醒」开关）按账号存：
 * 未读本身按 read 表（按账号）计算，开关跟随同账号；缺文件／旧文件无此键一律 false（缺省关）。
 * 上限有界：favorites ≤200、read ≤500（超限按 ts 丢最旧）、recent ≤50（去重置顶）。
 * 纪律：
 *   - 0600 原子替换写（同目录 wx 独占临时文件＋rename，写失败删临时文件、旧文件保持原样）；
 *   - 坏文件／缺文件／形状非法 → 默认空表，绝不抛出；
 *   - clearHistory 只清最近访问与已读、保留收藏；clearAll 清全部本地数据——草稿在
 *     community/drafts/（community-write.cjs 的草稿目录），与 local/ 是两个互不相干的文件族，
 *     本模块从未触碰草稿路径，「清除历史不丢草稿」由构造保证；
 *   - 纯本地读写：零网络、零 gh、零子进程、零定时器，顶层加载零副作用；
 *   - 日志只有错误码、身份键（公开信息）与帖号，绝无其它用户数据。
 * fs／now 可注入（测试用内存 fs 桩与假时钟）。 */

const fs = require("fs");
const path = require("path");

const VERSION = 1;
const ISSUE_MAX = 2147483647;                     // 帖号上限：31 位有符号正整数（与 community-write 同值）
const IDENTITY_RE = /^(guest|user:[A-Za-z0-9-]{1,39})$/;   // 身份键白名单（与草稿同源）
const FILE_RE = /^(guest|user_[A-Za-z0-9-]{1,39})$/;       // 编码后文件名白名单（无冒号无路径分隔符）
const FAVORITES_MAX = 200;
const READ_MAX = 500;
const RECENT_MAX = 50;
const TMP_TRIES = 3;

/* 这些键一律不得进入结果，防原型链污染（JSON.parse 会把 __proto__ 变成自有键）。 */
function isDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validIssue(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= ISSUE_MAX;
}

/* 默认空表（每次新对象，调用方改动不会串档）。unreadRemind 缺省关（T066）。 */
function emptyTables() {
  return { favorites: [], read: {}, recent: [], unreadRemind: false };
}

/* 任意 JSON 解析结果 → 归一表：形状逐项防御，非法条目丢弃、超限截断，绝不抛出。
 * unreadRemind 只认字面量 true，其余（缺键、字符串 "true"、数字 1）一律 false。 */
function normalizeTables(raw) {
  const out = emptyTables();
  out.unreadRemind = raw !== null && typeof raw === "object" && !Array.isArray(raw) && raw.unreadRemind === true;
  if (!isPlainObject(raw)) return out;
  if (Array.isArray(raw.favorites)) {
    for (const item of raw.favorites) {
      if (!validIssue(item) || out.favorites.indexOf(item) >= 0) continue;
      out.favorites.push(item);
      if (out.favorites.length >= FAVORITES_MAX) break;
    }
  }
  if (isPlainObject(raw.read)) {
    for (const key of Object.keys(raw.read)) {
      if (isDangerousKey(key) || !/^[1-9][0-9]{0,9}$/.test(key)) continue;
      const issue = Number(key);
      if (!validIssue(issue)) continue;
      const ts = raw.read[key];
      if (!Number.isSafeInteger(ts) || ts < 0) continue;
      out.read[key] = ts;
    }
    capRead(out.read);
  }
  if (Array.isArray(raw.recent)) {
    for (const item of raw.recent) {
      if (!isPlainObject(item)) continue;
      if (!validIssue(item.issue) || !Number.isSafeInteger(item.ts) || item.ts < 0) continue;
      if (out.recent.some((row) => row.issue === item.issue)) continue;   // 去重（首现＝最新）
      out.recent.push({ issue: item.issue, ts: item.ts });
      if (out.recent.length >= RECENT_MAX) break;
    }
  }
  return out;
}

/* read 表按 ts 丢最旧，收口到 READ_MAX。 */
function capRead(read) {
  const keys = Object.keys(read);
  if (keys.length <= READ_MAX) return;
  keys.sort((a, b) => (read[a] - read[b]) || (Number(a) - Number(b)));
  for (let i = 0; i < keys.length - READ_MAX; i += 1) delete read[keys[i]];
}

/* 归一表 → JSON 文本（read 键按帖号数值序，落盘形态确定）。 */
function serializeTables(tables) {
  const read = {};
  for (const key of Object.keys(tables.read).sort((a, b) => Number(a) - Number(b))) {
    read[key] = tables.read[key];
  }
  return JSON.stringify({ version: VERSION, favorites: tables.favorites, read, recent: tables.recent, unreadRemind: tables.unreadRemind === true });
}

/* options = { dataPath, fs?, now?, log? }；dataPath 必带，其余可注入。 */
function createCommunityLocal(options) {
  if (!isPlainObject(options)) throw new TypeError("community-local: options 必须是对象");
  if (typeof options.dataPath !== "string" || options.dataPath === "") throw new TypeError("community-local: dataPath 必须是非空字符串");
  if (options.fs !== undefined && (!isPlainObject(options.fs))) throw new TypeError("community-local: fs 必须是对象");
  if (options.now !== undefined && typeof options.now !== "function") throw new TypeError("community-local: now 必须是函数");
  if (options.log !== undefined && typeof options.log !== "function") throw new TypeError("community-local: log 必须是函数");
  const fsp = isPlainObject(options.fs) ? options.fs : fs;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const log = typeof options.log === "function" ? options.log : function () {};
  const baseDir = path.join(options.dataPath, "community", "local");

  function logLine(message) {
    try { log("community-local " + message); } catch (e) { /* 注入的日志不能打断调用链 */ }
  }

  /* 身份键 → 存储文件路径（编码只在本模块内做常量变换，结果再过收紧白名单，越界宁炸不写错文件）。 */
  function fileFor(identityKey) {
    if (typeof identityKey !== "string" || !IDENTITY_RE.test(identityKey)) return null;
    const name = identityKey === "guest" ? "guest" : "user_" + identityKey.slice("user:".length);
    if (!FILE_RE.test(name)) throw new Error("community-local: 身份文件名编码越界");
    return path.join(baseDir, name + ".json");
  }

  /* 读取：缺文件／读失败／坏 JSON／形状非法 → 默认空表，绝不抛出。 */
  function readTables(file) {
    try {
      return normalizeTables(JSON.parse(fsp.readFileSync(file, "utf8")));
    } catch (e) {
      return emptyTables();
    }
  }

  /* 0600＋wx 独占＋rename 的原子写；临时名只含白名单身份、时钟与尝试序号，无任何用户数据。 */
  function writeAtomic(file, text) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    let lastError = null;
    for (let attempt = 0; attempt < TMP_TRIES; attempt += 1) {
      const tmp = path.join(dir, "." + base + "." + String(now()) + "." + String(attempt) + ".tmp");
      try {
        fsp.mkdirSync(dir, { recursive: true });
        fsp.writeFileSync(tmp, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
        fsp.renameSync(tmp, file);
        return;
      } catch (e) {
        lastError = e;
        try { fsp.unlinkSync(tmp); } catch (e2) { /* 清理失败不改变结果 */ }
        if (!e || e.code !== "EEXIST") break;   // 只有撞名值得换名重试；其它失败直接报
      }
    }
    throw lastError;
  }

  function ok(tables) {
    return { ok: true, favorites: tables.favorites.slice(), read: Object.assign({}, tables.read), recent: tables.recent.map((row) => ({ issue: row.issue, ts: row.ts })), unreadRemind: tables.unreadRemind === true };
  }
  function badInput() {
    logLine("invalid_input");
    return { ok: false, error: "invalid_input" };
  }
  /* 通用变更：读 → 改 → 归一收口 → 原子写；任何落盘失败回 write_failed 且旧文件保持原样。 */
  function mutate(identityKey, apply) {
    const file = fileFor(identityKey);
    if (file === null) return badInput();
    let tables;
    let next = null;
    try {
      tables = readTables(file);
      apply(tables, now());
      next = normalizeTables({ version: VERSION, favorites: tables.favorites, read: tables.read, recent: tables.recent, unreadRemind: tables.unreadRemind === true });
      writeAtomic(file, serializeTables(next));
    } catch (e) {
      logLine("write_failed " + identityKey);
      return { ok: false, error: "write_failed" };
    }
    logLine("ok " + identityKey);
    return ok(next);
  }

  return {
    /* 纯读：三表快照（缺文件＝空表）。 */
    get(identityKey) {
      const file = fileFor(identityKey);
      if (file === null) return badInput();
      return ok(readTables(file));
    },
    favorite(identityKey, issue) {
      if (!validIssue(issue)) return badInput();
      return mutate(identityKey, (tables, ts) => {
        const at = tables.favorites.indexOf(issue);
        if (at > 0) tables.favorites.splice(at, 1);   // 重复收藏置顶
        if (at !== 0) tables.favorites.unshift(issue);
      });
    },
    unfavorite(identityKey, issue) {
      if (!validIssue(issue)) return badInput();
      return mutate(identityKey, (tables) => {
        const at = tables.favorites.indexOf(issue);
        if (at >= 0) tables.favorites.splice(at, 1);
      });
    },
    markRead(identityKey, issue) {
      if (!validIssue(issue)) return badInput();
      return mutate(identityKey, (tables, ts) => {
        tables.read[String(issue)] = ts;
        capRead(tables.read);
      });
    },
    touch(identityKey, issue) {
      if (!validIssue(issue)) return badInput();
      return mutate(identityKey, (tables, ts) => {
        const at = tables.recent.findIndex((row) => row.issue === issue);
        if (at >= 0) tables.recent.splice(at, 1);
        tables.recent.unshift({ issue, ts });   // 去重置顶
        if (tables.recent.length > RECENT_MAX) tables.recent.length = RECENT_MAX;
      });
    },
    /* 清除历史：只清最近访问与已读，收藏保留。 */
    clearHistory(identityKey) {
      return mutate(identityKey, (tables) => {
        tables.recent = [];
        tables.read = {};
      });
    },
    /* 「未读提醒」开关（T066，按账号）：只接受字面量布尔；本地布尔偏好，无需 confirmed。 */
    setUnreadRemind(identityKey, enabled) {
      if (typeof enabled !== "boolean") return badInput();
      return mutate(identityKey, (tables) => {
        tables.unreadRemind = enabled;
      });
    },
    /* 清空全部本地数据（favorites/read/recent）。草稿在另一文件族，本模块从未触碰。 */
    clearAll(identityKey) {
      return mutate(identityKey, (tables) => {
        tables.favorites = [];
        tables.recent = [];
        tables.read = {};
      });
    },
    /* 测试与诊断：存储文件路径（非法身份回 null）。 */
    fileOf(identityKey) {
      return fileFor(identityKey);
    },
  };
}

module.exports = { createCommunityLocal, normalizeTables, serializeTables, VERSION, FAVORITES_MAX, READ_MAX, RECENT_MAX };
