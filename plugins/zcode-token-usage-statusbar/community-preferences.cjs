"use strict";
// 社区偏好服务（specs/community-bridge-contract.md §5、specs/community.md §2 要求 #1/#7/#12、§6）：
// sidebarVisible 只有字面量 true 才显示；缺字段、损坏 JSON、非布尔类型一律按默认隐藏。
// T071（2026-12-29 参考对齐）：顶层增 leftCollapsed（左列收起，boolean 缺省 false；CAS 写可选键，
// 缺省＝保持原值）；ticker 增 draft（弹幕草稿，字符串 ≤240，缺省空串）。
// 纯函数＋工厂＋preferences.json 原子替换写（临时文件 wx 独占＋rename，§5.1/§2.3）；无定时器、零副作用。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// 偏好默认值：新装、损坏、非法输入的唯一安全态（隐藏）。守卫钉死此字面量写法，不得改写形式。
const DEFAULTS = Object.freeze({ sidebarVisible: false, revision: 0 });

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRevision(value) {
  return Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

// 这些键一律不得进入结果，防原型链污染（JSON.parse 会把 __proto__ 变成自有键）。
function isDangerousKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

// T055 弹幕控制偏好（折叠／全局暂停／速度）与侧栏偏好同文件、落在顶层 ticker 键：normalize() 把它归入
// extra 原样带回，CAS 写 resolveWrite 也把 extra 带进 next，所以两边互不覆盖。速度只认四档字面量。
// T071（2026-12-29 参考对齐）：ticker 增 draft（弹幕草稿，字符串 ≤240 字符，缺省空串；超长或非串读侧归 ""）。
const TICKER_SPEEDS = Object.freeze([0.5, 1, 1.5, 2]);
const TICKER_DRAFT_MAX = 240;
// T045 响应式布局偏好：列表／详情分隔条宽度（像素，240..720，缺省 320）；顶层 ui 键，与同文件其它键互不覆盖。
const UI_SPLIT_MIN = 240;
const UI_SPLIT_MAX = 720;
const UI_SPLIT_DEFAULT = 320;
function validSplitWidth(value) { return Number.isSafeInteger(value) && value >= UI_SPLIT_MIN && value <= UI_SPLIT_MAX; }
function normalizeUi(raw) {
  const r = isPlainObject(raw) ? raw : {};
  return { splitWidth: validSplitWidth(r.splitWidth) ? r.splitWidth : UI_SPLIT_DEFAULT };
}
function validUiPatch(patch) {
  if (!isPlainObject(patch)) return false;
  const keys = Object.keys(patch);
  if (keys.length === 0) return false;
  return keys.every((key) => key === "splitWidth" ? validSplitWidth(patch[key]) : false);
}
// T056 快捷弹幕绑定的综合讨论帖号：缺省 null＝未配置（禁止猜测，specs/community.md §8）；顶层 quickIssue 键，
// 与同文件其它键互不覆盖（同样经 extra 原样带回）。只接受正整数帖号。
function normalizeQuickIssue(raw) {
  return Number.isSafeInteger(raw) && raw >= 1 && raw <= 2147483647 ? raw : null;
}
function normalizeTicker(raw) {
  if (!isPlainObject(raw)) return { folded: false, paused: false, speed: 1, draft: "" };
  return {
    folded: raw.folded === true,
    paused: raw.paused === true,
    speed: TICKER_SPEEDS.indexOf(raw.speed) >= 0 ? raw.speed : 1,
    draft: typeof raw.draft === "string" && raw.draft.length <= TICKER_DRAFT_MAX ? raw.draft : "",
  };
}
function validTickerPatch(patch) {
  if (!isPlainObject(patch)) return false;
  const keys = Object.keys(patch);
  if (keys.length === 0) return false;
  return keys.every((key) => (key === "folded" || key === "paused") ? typeof patch[key] === "boolean"
    : key === "speed" ? TICKER_SPEEDS.indexOf(patch[key]) >= 0
    : key === "draft" ? typeof patch[key] === "string" && patch[key].length <= TICKER_DRAFT_MAX : false);
}

// 每次返回新对象，调用方改动不会污染冻结的 DEFAULTS。T071：补 leftCollapsed（缺省 false）。
function defaultsSnapshot() {
  return { sidebarVisible: DEFAULTS.sidebarVisible, revision: DEFAULTS.revision, leftCollapsed: false };
}

// 把任意 JSON 解析结果归一成 {sidebarVisible:boolean, revision:非负整数, leftCollapsed:boolean[, extra]}：
// 非普通对象、sidebarVisible 非 boolean、revision 非非负安全整数 → 默认副本（隐藏，revision 归零）。
// 显式 false 是合法关闭态：隐藏但保留 revision（§5.2「恢复默认」也递增 revision，靠单调性淘汰旧帧）。
// T071（2026-12-29 参考对齐）：leftCollapsed（左列收起）缺省 false、非布尔按键归 false；
// 未知字段读时忽略、经 extra 原样带回供写回兼容；Object.keys 只枚举自有键，无原型链污染。
function normalize(raw) {
  if (!isPlainObject(raw)) return defaultsSnapshot();
  if (raw.sidebarVisible !== true && raw.sidebarVisible !== false) return defaultsSnapshot();
  if (!isRevision(raw.revision)) return defaultsSnapshot();
  const result = { sidebarVisible: raw.sidebarVisible, revision: raw.revision, leftCollapsed: raw.leftCollapsed === true };
  const extra = {};
  let extraCount = 0;
  for (const key of Object.keys(raw)) {
    if (key === "sidebarVisible" || key === "revision" || key === "leftCollapsed" || isDangerousKey(key)) continue;
    extra[key] = raw[key];
    extraCount += 1;
  }
  if (extraCount > 0) result.extra = extra;
  return result;
}

// 字符串 → 归一结果；非 JSON、损坏文本一律默认（隐藏），绝不抛出。
function parsePrefsText(text) {
  try {
    return normalize(JSON.parse(text));
  } catch (error) {
    return defaultsSnapshot();
  }
}

// CAS 写决策（§5.2，纯函数不落盘）：请求必须是严格对象且含 expectedRevision／sidebarVisible／
// confirmed 三必需键，T071 起可选第四键 leftCollapsed（boolean；缺省＝保持原值，无原值按 false），
// confirmed 必须 === true；current.revision 与 expectedRevision 不一致回 conflict
// 并携带当前值，一致回递增后的 next（current.extra 原样带入）。
function resolveWrite(current, request) {
  if (!isPlainObject(request)) return { ok: false, error: "invalid_input" };
  const keys = Object.keys(request);
  if (keys.length !== 3 && keys.length !== 4) return { ok: false, error: "invalid_input" };
  if (!keys.includes("expectedRevision") || !keys.includes("sidebarVisible") || !keys.includes("confirmed")) {
    return { ok: false, error: "invalid_input" };
  }
  if (keys.length === 4 && !keys.includes("leftCollapsed")) return { ok: false, error: "invalid_input" };
  if (request.confirmed !== true) return { ok: false, error: "invalid_input" };
  if (typeof request.sidebarVisible !== "boolean") return { ok: false, error: "invalid_input" };
  if (request.leftCollapsed !== undefined && typeof request.leftCollapsed !== "boolean") {
    return { ok: false, error: "invalid_input" };
  }
  if (!isRevision(request.expectedRevision)) return { ok: false, error: "invalid_input" };
  if (!isPlainObject(current) || !isRevision(current.revision)) return { ok: false, error: "invalid_input" };
  if (current.revision !== request.expectedRevision) {
    return {
      ok: false,
      error: "conflict",
      current: { sidebarVisible: current.sidebarVisible, revision: current.revision, leftCollapsed: current.leftCollapsed === true },
    };
  }
  const next = {
    sidebarVisible: request.sidebarVisible,
    revision: current.revision + 1,
    leftCollapsed: typeof request.leftCollapsed === "boolean" ? request.leftCollapsed : current.leftCollapsed === true,
  };
  if (Object.prototype.hasOwnProperty.call(current, "extra")) next.extra = current.extra;
  return { ok: true, next };
}

// 归一结果 → JSON 文本（write 落盘与 T025 复用）：sidebarVisible、revision、leftCollapsed 在前，
// extra 其余键按字母序展开在顶层（未知字段兼容保留）。只做一层浅拷贝，危险键直接丢弃、绝不深合并——
// extra 深层值经 JSON.stringify 原样落盘，任何情况下不做递归合并（防原型污染，A09 复核提醒）。
function serializePrefs(preferences) {
  const source = isPlainObject(preferences) ? preferences : {};
  const payload = {
    sidebarVisible: source.sidebarVisible === true,
    revision: isRevision(source.revision) ? source.revision : 0,
    leftCollapsed: source.leftCollapsed === true,
  };
  if (isPlainObject(source.extra)) {
    for (const key of Object.keys(source.extra).sort()) {
      if (key === "sidebarVisible" || key === "revision" || key === "leftCollapsed" || isDangerousKey(key)) continue;
      payload[key] = source.extra[key];
    }
  }
  return JSON.stringify(payload);
}

// 工厂：read() 按 §5.1 读语义（文件缺失／读取异常／解析失败／内容非法 → 默认副本，绝不抛出）；
// write() 按 §5.2 CAS：先以最新 read() 为 current 决策，非 ok 原样返回且不落盘；ok 才递归建目录、
// 写同目录临时文件（wx 独占＋随机后缀，权限 0o600）→ renameSync 原子替换；任一步失败删临时文件、
// 旧文件保持原样，回 write_failed。无进程内缓存，写后 read() 即见新值。fs 可注入供测试；路径固定
// <dataPath>/community/preferences.json，唯一写入者为本扩展（specs/community.md §6）。
function createPreferences(options) {
  if (!isPlainObject(options)) throw new Error("options 必须是对象");
  if (typeof options.dataPath !== "string" || !options.dataPath.trim()) throw new Error("dataPath 必须是非空字符串");
  const implFs = options.fs !== undefined ? options.fs : fs;
  const prefsPath = path.join(options.dataPath, "community", "preferences.json");
  const readPrefs = () => {
    try {
      return parsePrefsText(implFs.readFileSync(prefsPath, "utf8"));
    } catch (error) {
      return defaultsSnapshot();
    }
  };
  return {
    path: prefsPath,
    read: readPrefs,
    write(request) {
      const decision = resolveWrite(readPrefs(), request);
      if (!decision.ok) return decision;
      const directory = path.join(options.dataPath, "community");
      let tmpPath = null;
      try {
        implFs.mkdirSync(directory, { recursive: true });
        tmpPath = path.join(directory, ".preferences-" + crypto.randomBytes(6).toString("hex") + ".tmp");
        implFs.writeFileSync(tmpPath, serializePrefs(decision.next), { encoding: "utf8", mode: 0o600, flag: "wx" });
        implFs.renameSync(tmpPath, prefsPath);
        tmpPath = null;
        return {
          ok: true,
          revision: decision.next.revision,
          sidebarVisible: decision.next.sidebarVisible,
          leftCollapsed: decision.next.leftCollapsed === true,
        };
      } catch (error) {
        if (tmpPath !== null) {
          try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { }
        }
        return { ok: false, error: "write_failed" };
      }
    },
    /* T045：布局偏好读取——坏形状按键归缺省（320）。 */
    readUi() {
      const current = readPrefs();
      return normalizeUi(isPlainObject(current.extra) ? current.extra.ui : null);
    },
    /* T045：布局偏好更新——严格补丁（非空、键与范围合法），合并后与其它偏好同文件原子替换写；不动其它键。 */
    updateUi(patch) {
      if (!validUiPatch(patch)) return { ok: false, error: "invalid_input" };
      const current = readPrefs();
      const extra = Object.assign({}, isPlainObject(current.extra) ? current.extra : {});
      const merged = Object.assign({}, normalizeUi(extra.ui), patch);
      extra.ui = merged;
      const next = { sidebarVisible: current.sidebarVisible, revision: current.revision, extra };
      const directory = path.join(options.dataPath, "community");
      let tmpPath = null;
      try {
        implFs.mkdirSync(directory, { recursive: true });
        tmpPath = path.join(directory, ".preferences-" + crypto.randomBytes(6).toString("hex") + ".tmp");
        implFs.writeFileSync(tmpPath, serializePrefs(next), { encoding: "utf8", mode: 0o600, flag: "wx" });
        implFs.renameSync(tmpPath, prefsPath);
        tmpPath = null;
        return { ok: true, ui: merged };
      } catch (error) {
        if (tmpPath !== null) {
          try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { }
        }
        return { ok: false, error: "write_failed" };
      }
    },
    /* T056：综合讨论帖号读取——未配置／坏形状一律 null。 */
    readQuickIssue() {
      const current = readPrefs();
      return normalizeQuickIssue(isPlainObject(current.extra) ? current.extra.quickIssue : null);
    },
    /* T056：综合讨论帖号绑定／清除（null＝清除）：只接受正整数或 null；与其它偏好同文件原子替换写，不动其它键。 */
    setQuickIssue(issue) {
      if (issue !== null && normalizeQuickIssue(issue) === null) return { ok: false, error: "invalid_input" };
      const current = readPrefs();
      const extra = Object.assign({}, isPlainObject(current.extra) ? current.extra : {});
      if (issue === null) delete extra.quickIssue; else extra.quickIssue = issue;
      const next = { sidebarVisible: current.sidebarVisible, revision: current.revision, extra };
      const directory = path.join(options.dataPath, "community");
      let tmpPath = null;
      try {
        implFs.mkdirSync(directory, { recursive: true });
        tmpPath = path.join(directory, ".preferences-" + crypto.randomBytes(6).toString("hex") + ".tmp");
        implFs.writeFileSync(tmpPath, serializePrefs(next), { encoding: "utf8", mode: 0o600, flag: "wx" });
        implFs.renameSync(tmpPath, prefsPath);
        tmpPath = null;
        return { ok: true, quickIssue: issue };
      } catch (error) {
        if (tmpPath !== null) {
          try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { }
        }
        return { ok: false, error: "write_failed" };
      }
    },
    /* T055：弹幕控制偏好读取——缺省 {folded:false, paused:false, speed:1, draft:""}，坏形状按键归缺省。 */
    readTicker() {
      const current = readPrefs();
      return normalizeTicker(isPlainObject(current.extra) ? current.extra.ticker : null);
    },
    /* T055：弹幕控制偏好更新——严格补丁（非空、键与类型／档位合法），合并后与侧栏偏好同一文件原子替换写
     * （临时文件 wx 独占＋rename，同 write()）；不动 sidebarVisible／revision；写失败旧文件保持原样。 */
    updateTicker(patch) {
      if (!validTickerPatch(patch)) return { ok: false, error: "invalid_input" };
      const current = readPrefs();
      const extra = Object.assign({}, isPlainObject(current.extra) ? current.extra : {});
      const merged = Object.assign({}, normalizeTicker(extra.ticker), patch);
      extra.ticker = merged;
      const next = { sidebarVisible: current.sidebarVisible, revision: current.revision, extra };
      const directory = path.join(options.dataPath, "community");
      let tmpPath = null;
      try {
        implFs.mkdirSync(directory, { recursive: true });
        tmpPath = path.join(directory, ".preferences-" + crypto.randomBytes(6).toString("hex") + ".tmp");
        implFs.writeFileSync(tmpPath, serializePrefs(next), { encoding: "utf8", mode: 0o600, flag: "wx" });
        implFs.renameSync(tmpPath, prefsPath);
        tmpPath = null;
        return { ok: true, ticker: merged };
      } catch (error) {
        if (tmpPath !== null) {
          try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { }
        }
        return { ok: false, error: "write_failed" };
      }
    },
  };
}

module.exports = { DEFAULTS, normalize, parsePrefsText, resolveWrite, serializePrefs, createPreferences };
