"use strict";
/* T062 社区「图片传输」扩展侧服务（specs/community.md §8/§9、community-bridge-contract.md §6.2）。
 * 两件东西：
 *   1) 存储目标存储（createUploadTargetStore）：<dataPath>/community/upload-target.json，0600 原子写。
 *      「用户授权的公开存储目标」＝用户自己拥有、明示授权用于社区图片的公开仓库目录
 *      {kind:"github-repo", owner, repo, path, branch}——设置必须 confirmed:true 并回显公开地址
 *      （https://github.com/<owner>/<repo>）让用户确认公开范围。缺省无目标 → 上传禁用（no_target）。
 *      GitHub REST 没有公开的匿名附件端点，本项目也绝不替用户建仓：本模块没有任何建仓调用
 *      （静态守卫钉住建仓端点字样不出现），目标只指向已存在的仓库。
 *   2) 上传链（createUploader）：gh api -X PUT repos/<owner>/<repo>/contents/<path>（gh 自持登录态；
 *      T061 起 OAuth 记录在位时改走 Bearer 执行器的 https 直连，token 只在扩展侧内存进
 *      Authorization 头，落盘归 community-oauth 的 0600 专用文件；与 community-write 同一
 *      进程通道与写入纪律）：
 *      - 单进程通道：解析出的 gh 可执行路径（auth.resolveGh()，缺席时字面量 "gh"）＋字面量参数数组，
 *        绝不进 shell；请求体（message/content/branch）
 *        只经 mkdtemp 随机目录里的 0600 临时 JSON 文件（--input），用后整目录删除；
 *        content 是 base64——五 MB 图约 6.8MB 文本，绝不能进命令行参数（argv 上限）。
 *      - 文件名由本插件生成：zc-<UTC 时间戳>-<sha256 前 12 位>.<白名单扩展名>；类型白名单
 *        png/jpeg/gif/webp（MIME 白名单＋魔数嗅探双校验；svg 一律拒绝）；解码后 1B..5MB。
 *      - 在途闸：同一时刻至多一笔上传（同一张图不并发两次）；confirmed:true；
 *        超时 kill／maxBuffer／退出 0 但回执不可读 → unknown_outcome（PUT 可能已被受理，不盲重试，
 *        页面重传会生成新文件名不会覆盖）。
 *      - 回执 content.download_url／html_url 只认 https:// 且主机属 GitHub
 *        （raw.githubusercontent.com／github.com）且路径以 /<owner>/<repo>/ 开头，否则按失败处理
 *        （bad_link，不插入）；html_url 只作参考字段，插入正文用 download_url。
 *      - 日志只有错误码与字节数：owner/repo/path/base64/临时路径/凭证形态字符串一律不进日志。
 * 顶层零副作用零定时器零子进程：child_process 在工厂内惰性 require，模块加载只定义常量与函数。 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const TARGET_VERSION = 1;
const UPLOAD_TIMEOUT_MS = 30 * 1000;        // 单笔上传超时（execFile 自带 kill；比读链的 15s 宽：含 5MB 上行）
const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;   // 解码后大小上限
const OWNER_RE = /^[A-Za-z0-9-]{1,39}$/;                       // GitHub 用户／组织名白名单
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;                     // 仓库名白名单（. ／ .. 另行拒绝）
const PATH_SEGMENT_RE = /^[A-Za-z0-9._ -]{1,120}$/;            // path 段白名单（目录名可含空格；. ／ .. 另行拒绝）
const BRANCH_SEGMENT_RE = /^[A-Za-z0-9._-]{1,120}$/;           // branch 段白名单（git ref 不容空白）
const SEGMENTS_MAX = 16;                                       // branch 与 path 的段数上限
/* 类型白名单见 familyOf：png/jpeg/gif/webp 四族。svg 有意不在表内：image/svg+xml 与 .svg
 * 一律 unsupported_type（社区内容安全口径，specs/community.md §9）。 */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const TMP_PREFIX = "zusage-community-upload-";
/* gh 非零退出的 stderr 只做错误码映射（原文绝不透出），口径与 community-write 一致。 */
const STDERR_NOT_LOGGED_IN = ["requires authentication", "not logged in"];
const STDERR_RATE_LIMITED = ["rate limit", "abuse"];
const STDERR_NETWORK = ["dial tcp", "connection refused", "eof", "no such host"];
/* T061 Bearer 执行器的网络失败带 OS 类字符串错误码（execFile 从不产生这些码）：归 network。 */
const NETWORK_STRING_CODES = new Set([
  "ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ETIMEDOUT",
  "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE",
]);
const RAW_HOST = "raw.githubusercontent.com";
const WWW_HOST = "github.com";
/* T072（2026-12-29 参考对齐）：altText 净化上限与兜底（sanitizeUploadedImageAltText，
 * meter-community-submit L5716–5729）。 */
const UPLOAD_ALT_MAX = 80;
const UPLOAD_ALT_FALLBACK = "image";
/* A3/C06 同款敏感串（与 community-write.cjs 的 SENSITIVE_LEAK_RE 语义逐字相同，参考
 * meter-community-submit L94；两模块各自持有常量保持零耦合）：命中即回退兜底 alt。 */
const SENSITIVE_LEAK_RE = /(?:[A-Za-z]:\\|(?:^|[^A-Za-z0-9_:/])[A-Za-z]:\/(?:Users|home|Windows|AppData|ProgramData)\b|\/(?:Users|home|var|etc|mnt|Volumes)\/|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{8,})/i;

/* T072 纯函数：altText 净化——剥 [ ] ( ) < > ` 与换行/制表/NUL（折成空格）、折叠空白、截 80；
 * 入参缺失/非串/净化后为空/命中敏感串 → 回退 "image"。 */
function sanitizeImageAltText(rawAlt) {
  const fromAlt = typeof rawAlt === "string" ? rawAlt.trim() : "";
  if (!fromAlt || SENSITIVE_LEAK_RE.test(fromAlt)) return UPLOAD_ALT_FALLBACK;
  const cleaned = fromAlt
    .replace(/[\r\n\t\0[\]()<>`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, UPLOAD_ALT_MAX);
  return cleaned || UPLOAD_ALT_FALLBACK;
}

/* ---------- 纯函数（测试与上传链共用）---------- */

/* 魔数嗅探（页面声明之外的第二道类型闸）：png/jpeg/gif/webp 之一或 null（不认识＝拒绝）。 */
function sniffImageType(bytes) {
  if (!bytes || bytes.length < 12) {
    if (bytes && bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
    if (bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
    if (bytes && bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "gif";
    return null;
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  return null;
}

/* MIME → 嗅探族（声明与魔数必须同族）：image/jpeg 的族名是 jpeg，其余同名。 */
function familyOf(contentType) {
  if (contentType === "image/png") return "png";
  if (contentType === "image/jpeg") return "jpeg";
  if (contentType === "image/gif") return "gif";
  if (contentType === "image/webp") return "webp";
  return null;
}

/* 目标形状校验（纯函数）：合法返回归一目标，非法返回 null。owner/repo/branch/path 全部过白名单，
 * 段级拒绝 "." 与 ".."、空段、绝对路径——目标只落白名单形态，防路径注入与越出仓库目录。 */
function normalizeTarget(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.kind !== "github-repo") return null;
  const owner = typeof input.owner === "string" ? input.owner : "";
  const repo = typeof input.repo === "string" ? input.repo : "";
  const branch = typeof input.branch === "string" ? input.branch.trim() : "";
  const dir = typeof input.path === "string" ? input.path.trim() : "";
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === "." || repo === "..") return null;
  const branchSegs = branch.split("/");
  if (branchSegs.length < 1 || branchSegs.length > SEGMENTS_MAX) return null;
  for (const seg of branchSegs) {
    if (!BRANCH_SEGMENT_RE.test(seg) || seg === "." || seg === "..") return null;
  }
  const dirSegs = dir.split("/");
  if (dirSegs.length < 1 || dirSegs.length > SEGMENTS_MAX) return null;
  for (const seg of dirSegs) {
    if (!PATH_SEGMENT_RE.test(seg) || seg === "." || seg === "..") return null;
  }
  return { kind: "github-repo", owner: owner, repo: repo, path: dir, branch: branch };
}

/* 插件生成的上传文件名：UTC 时间戳＋内容哈希前 12 位＋白名单扩展名（纯函数，now 可注入）。 */
function buildUploadName(bytes, family, nowMs) {
  const ext = family === "jpeg" ? "jpg" : family;
  if (ext !== "png" && ext !== "jpg" && ext !== "gif" && ext !== "webp") return null;
  const d = new Date(typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : 0);
  const pad = (n) => (n < 10 ? "0" + String(n) : String(n));
  const stamp = d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate())
    + "T" + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + "Z";
  const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return "zc-" + stamp + "-" + hash + "." + ext;
}

/* 目标的公开地址回显（纯函数）：设置／读取时带回，页面展示「将公开到 …」。 */
function publicUrlOf(target) {
  if (!target) return null;
  return "https://" + WWW_HOST + "/" + target.owner + "/" + target.repo;
}

/* ---------- 存储目标存储 ---------- */

/* options = { dataPath, fs?, now?, log? }。文件 0600、wx 临时文件＋rename 原子替换；
 * 读侧零信任：缺文件／坏 JSON／形状不对一律按「无目标」（上传禁用），不抛。 */
function createUploadTargetStore(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  if (typeof opts.dataPath !== "string" || opts.dataPath === "") throw new TypeError("community-upload: dataPath 必须是非空字符串");
  if (opts.fs !== undefined && (!opts.fs || typeof opts.fs !== "object")) throw new TypeError("community-upload: fs 必须是对象");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-upload: now 必须是函数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-upload: log 必须是函数");
  const implFs = opts.fs && typeof opts.fs === "object" ? opts.fs : fs;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const targetPath = path.join(opts.dataPath, "community", "upload-target.json");

  function logLine(message) {
    try { log("community-upload-target " + message); } catch (e) { /* 注入的日志不能打断调用链 */ }
  }

  /* 读：{ok:true, target:null|{kind,owner,repo,path,branch}, publicUrl, enabled}。
   * 目标内容不进日志（specs：存储目标不写入普通日志），只记读失败码。 */
  function get() {
    let raw;
    try { raw = implFs.readFileSync(targetPath, "utf8"); } catch (e) {
      return { ok: true, target: null, publicUrl: null, enabled: false };
    }
    let data;
    try { data = JSON.parse(raw); } catch (e) {
      logLine("bad_json");
      return { ok: true, target: null, publicUrl: null, enabled: false };
    }
    const target = normalizeTarget(data && typeof data === "object" ? data.target : null);
    if (!target) {
      logLine("bad_shape");
      return { ok: true, target: null, publicUrl: null, enabled: false };
    }
    return { ok: true, target: target, publicUrl: publicUrlOf(target), enabled: true };
  }

  /* 写：confirmed 门在工具层已把一道，这里再查一道（模块自身的硬闸）；合法才落盘。
   * 临时名只含常量与时钟，无任何用户文本；写失败保留旧文件并回 write_failed。 */
  function set(input) {
    const target = normalizeTarget(input && typeof input === "object" ? input : null);
    if (!input || input.confirmed !== true || !target) {
      logLine("invalid_input");
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const record = { v: TARGET_VERSION, target: target, confirmedAt: now() };
    const directory = path.dirname(targetPath);
    let tmpPath = null;
    try {
      implFs.mkdirSync(directory, { recursive: true });
      tmpPath = path.join(directory, ".upload-target-" + String(now()) + "-" + crypto.randomBytes(6).toString("hex") + ".tmp");
      implFs.writeFileSync(tmpPath, JSON.stringify(record), { encoding: "utf8", mode: 0o600, flag: "wx" });
      implFs.renameSync(tmpPath, targetPath);
      tmpPath = null;
    } catch (e) {
      if (tmpPath !== null) {
        try { implFs.unlinkSync(tmpPath); } catch (cleanupError) { /* 清理失败不改变结果 */ }
      }
      logLine("write_failed");
      return Promise.resolve({ ok: false, error: "write_failed" });
    }
    logLine("set");
    return Promise.resolve({ ok: true, target: target, publicUrl: publicUrlOf(target), enabled: true });
  }

  /* 清除：无文件也算成功（cleared:false）；失败回 write_failed。 */
  function clear() {
    try {
      implFs.unlinkSync(targetPath);
    } catch (e) {
      if (e && e.code === "ENOENT") return Promise.resolve({ ok: true, cleared: false });
      logLine("write_failed");
      return Promise.resolve({ ok: false, error: "write_failed" });
    }
    logLine("clear");
    return Promise.resolve({ ok: true, cleared: true });
  }

  return { get: get, set: set, clear: clear };
}

/* ---------- 上传链 ---------- */

/* options = { store, auth, bearer?, execFile?, log?, now?, timeoutMs?, tmpDir?, maxBytes? }。
 * store 是 createUploadTargetStore 的实例；auth 必带 status()（community-auth 实例）。
 * bearer（T061，可选）：每次调用时求值的函数，返回与 execFile 同回调契约的 Bearer 执行器
 * （community-oauth 的 bearerExecFactory 产物）或 null——有 OAuth 记录的请求走 https 直连，
 * 不再拉起 gh；null／未注入时走原 gh 执行器，行为逐字节不变。
 * 校验顺序（钉死）：在途 → confirmed → 目标(no_target) → 连接态 → 类型白名单 → base64 形状
 * → 大小(too_large) → 魔数嗅探(unsupported_type)。任何失败都零请求（除真实 gh 调用本身）。 */
function createUploader(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const store = opts.store;
  if (!store || typeof store.get !== "function") throw new TypeError("community-upload: store 必须提供且带 get()");
  const auth = opts.auth;
  if (!auth || typeof auth.status !== "function") throw new TypeError("community-upload: auth 必须提供且带 status()");
  if (opts.bearer !== undefined && typeof opts.bearer !== "function") throw new TypeError("community-upload: bearer 必须是函数");
  if (opts.execFile !== undefined && typeof opts.execFile !== "function") throw new TypeError("community-upload: execFile 必须是函数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-upload: log 必须是函数");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-upload: now 必须是函数");
  if (opts.timeoutMs !== undefined && (typeof opts.timeoutMs !== "number" || !(opts.timeoutMs > 0))) throw new TypeError("community-upload: timeoutMs 必须是正数");
  if (opts.tmpDir !== undefined && (typeof opts.tmpDir !== "string" || opts.tmpDir === "")) throw new TypeError("community-upload: tmpDir 必须是非空字符串");
  const execFile = typeof opts.execFile === "function" ? opts.execFile : require("node:child_process").execFile;
  /* gh 可执行文件解析（community-auth 的 resolveGh，绝对路径或 null；缺席的旧注入面回字面量 gh）。
   * 解析器契约自身不抛，这里再兜一层：注入面异常也绝不打断上传链。 */
  const ghPathOf = typeof auth.resolveGh === "function" ? auth.resolveGh : null;
  function ghBin() {
    if (ghPathOf === null) return "gh";
    try {
      const resolved = ghPathOf();
      return typeof resolved === "string" && resolved !== "" ? resolved : "gh";
    } catch (e) { return "gh"; }
  }
  const bearerProvider = typeof opts.bearer === "function" ? opts.bearer : null;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : UPLOAD_TIMEOUT_MS;
  const maxBytes = typeof opts.maxBytes === "number" && opts.maxBytes > 0 ? opts.maxBytes : UPLOAD_MAX_BYTES;
  const tmpBase = typeof opts.tmpDir === "string" && opts.tmpDir !== "" ? opts.tmpDir : os.tmpdir();

  let inFlight = false;   // 在途闸：同一时刻至多一笔上传（同一张图不并发两次）

  /* 日志只有错误码与字节数；目标内容、文件名、base64、stderr 原文绝不进日志。 */
  function logLine(message) {
    try { log("community-upload " + message); } catch (e) { /* 注入的日志不能打断请求链 */ }
  }

  function failure(code) {
    logLine(code);
    return { ok: false, error: code };
  }

  /* 模块内唯一的子进程执行点（静态守卫钉死恰一处）：字面量 gh ＋调用方拼好的参数数组（动态段
   * 只有来自已授权目标的 owner/repo/path 与插件生成的文件名），请求体只经 0600 临时文件，
   * 无论成败都在 finally 语义里整目录删除（Bearer 执行器在回调前读走文件内容）；进程启动前
   * 同步抛出按 syncFail 收口。
   * T061：有 OAuth 记录时 bearerProvider 返回 Bearer 执行器（同回调契约的 https 直连，零子进程），
   * 否则回落到字面量 gh 的 execFile——两条路径共用同一组参数数组与同一套分类/解析（handle）。 */
  function ghExec(args, payload, syncFail, handle) {
    return new Promise((resolve) => {
      let dir = null;
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (dir !== null) {
          try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 清理失败不改变结果 */ }
          dir = null;
        }
        resolve(result);
      };
      try {
        let run = null;
        if (bearerProvider !== null) {
          try { run = bearerProvider(); } catch (e) { run = null; }   // 提供者异常回落 gh 链
        }
        if (typeof run !== "function") {
          // gh 路径的适配器：execFile 首参用解析出的 gh 路径（静态守卫钉死恰一处 ghBin 调用点）
          run = function ghLauncher(ghCmd, launchArgs, launchOpts, launchCb) { execFile(ghBin(), launchArgs, launchOpts, launchCb); };
        }
        let fullArgs = args;
        if (payload !== null) {
          dir = fs.mkdtempSync(path.join(tmpBase, TMP_PREFIX));
          const file = path.join(dir, payload.name);
          fs.writeFileSync(file, JSON.stringify(payload.data), { mode: 0o600 });
          fullArgs = args.concat(file);
        }
        run("gh", fullArgs,
          { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, encoding: "utf8" },
          (error, stdout, stderr) => {
            finish(handle(error, stdout, stderr));
          });
      } catch (e) {
        finish(syncFail());
      }
    });
  }

  /* 错误分类（上传是写入：超时 kill 与 maxBuffer 都按 unknown_outcome——PUT 可能已被受理）。
   * maxBuffer 在这里不可能因上传体触发（大内容在 stdin 临时文件，不在 stdout），只可能因回执异常大，
   * 回执不可读同理按未知结果处理。 */
  function classifyExit(error, stderr) {
    if (error.code === "ENOENT") return "gh_not_installed";
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
      return "unknown_outcome";
    }
    if (error.killed === true) return "unknown_outcome";
    if (typeof error.code === "number") {
      const s = String(stderr == null ? "" : stderr).toLowerCase();
      if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
      if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
      if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
      return "write_failed";
    }
    if (NETWORK_STRING_CODES.has(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
    return "write_failed";
  }

  /* https + 主机白名单 + 「/<owner>/<repo>/」＋风格前缀（raw 直链带 branch；web 页带 blob/branch）
   * 才接受；其余一律 null。 */
  function trustedUrl(value, target, host, style) {
    if (typeof value !== "string" || value.indexOf("https://") !== 0) return null;
    const rest = value.slice("https://".length);
    const at = rest.indexOf("/");
    if (at <= 0) return null;
    if (rest.slice(0, at) !== host) return null;
    const tail = rest.slice(at + 1);
    const prefix = target.owner + "/" + target.repo + "/" + style;
    if (tail.indexOf(prefix) !== 0) return null;
    return value;
  }

  /* 退出码 0 的 stdout → 上传结果；回执不可读（坏 JSON／content 非对象／download_url 不可信）
   * ——退出 0 说明 PUT 大概率已被受理，只是回执不可信：一律 unknown_outcome，页面不得盲重试。
   * download_url 可信但 html_url 不可信时按成功收口（htmlUrl 置 null，插入正文只用 download_url）。 */
  function parseUploaded(stdout, target) {
    let data;
    try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "unknown_outcome" }; }
    if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "unknown_outcome" };
    const content = data.content;
    if (!content || typeof content !== "object" || Array.isArray(content)) return { ok: false, error: "unknown_outcome" };
    const downloadUrl = trustedUrl(content.download_url, target, RAW_HOST, target.branch + "/");
    if (!downloadUrl) return { ok: false, error: "unknown_outcome" };
    const htmlUrl = trustedUrl(content.html_url, target, WWW_HOST, "blob/" + target.branch + "/");
    return { ok: true, url: downloadUrl, htmlUrl: htmlUrl === null ? null : htmlUrl };
  }

  function upload(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (inFlight) return Promise.resolve(failure("busy"));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input"));
    /* T072：altText 可选（字符串；缺省＝维持旧行为，markdown 用插件生成名做 alt）。
     * 提供时必为字符串（非串 invalid_input），经 sanitizeImageAltText 净化（剥特殊字符、
     * ≤80、敏感串回退 "image"）。 */
    if (req.altText !== undefined && typeof req.altText !== "string") return Promise.resolve(failure("invalid_input"));
    const snap = store.get();
    if (!snap.enabled || !snap.target) return Promise.resolve(failure("no_target"));
    const target = snap.target;
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected"));
    const family = familyOf(req.contentType);
    if (family === null) return Promise.resolve(failure("unsupported_type"));
    if (typeof req.data !== "string" || req.data === "" || req.data.length % 4 !== 0 || !BASE64_RE.test(req.data)) {
      return Promise.resolve(failure("invalid_data"));
    }
    const bytes = Buffer.from(req.data, "base64");
    if (bytes.length < 1) return Promise.resolve(failure("invalid_data"));
    if (bytes.length > maxBytes) return Promise.resolve(failure("too_large"));
    if (sniffImageType(bytes) !== family) return Promise.resolve(failure("unsupported_type"));
    const name = buildUploadName(bytes, family, now());
    if (name === null) return Promise.resolve(failure("unsupported_type"));
    const remotePath = target.path + "/" + name;
    inFlight = true;
    return ghExec(
      ["api", "-X", "PUT", "repos/" + target.owner + "/" + target.repo + "/contents/" + remotePath,
        "-H", "Content-Type: application/json", "--input"],
      { name: "upload.json", data: { message: "zcode community upload: " + name, content: req.data, branch: target.branch } },
      () => { inFlight = false; return failure("write_failed"); },
      (error, stdout, stderr) => {
        inFlight = false;
        if (error) return failure(classifyExit(error, stderr));
        const parsed = parseUploaded(String(stdout == null ? "" : stdout), target);
        if (!parsed.ok) return failure(parsed.error);
        logLine("ok bytes=" + bytes.length);
        /* T072：alt 取净化后的 altText；未提供时维持旧行为（插件生成名）。 */
        const alt = req.altText !== undefined ? sanitizeImageAltText(req.altText) : name;
        return {
          ok: true, url: parsed.url, html_url: parsed.htmlUrl, path: remotePath, name: name,
          bytes: bytes.length, alt: alt, markdown: "![" + alt + "](" + parsed.url + ")",
        };
      });
  }

  /* 浅快照：目标按需读盘（本地文件读，不是网络请求）；enabled 只反映目标在位。 */
  function status() {
    const snap = store.get();
    return {
      inFlight: inFlight,
      enabled: snap.enabled === true,
      target: snap.target ? { kind: snap.target.kind, owner: snap.target.owner, repo: snap.target.repo, path: snap.target.path, branch: snap.target.branch } : null,
      publicUrl: snap.publicUrl,
    };
  }

  return { upload, status };
}

/* 组合工厂（extension-community 的 lazyUploads 用）：目标存储＋上传链一体。 */
function createUploads(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const store = createUploadTargetStore(opts);
  const uploader = createUploader(Object.assign({}, opts, { store: store }));
  return { target: store, upload: uploader };
}

/* 导出面（测试钉住恰为这六件）：两个工厂＋组合工厂＋嗅探／MIME 白名单纯函数（svg 拒绝的第一道闸
 * 就是 imageFamilyOf 只认 png/jpeg/gif/webp，静态放开 svg 的变异在这里直接变红）＋T072 的
 * altText 净化纯函数。 */
module.exports = { createUploadTargetStore, createUploader, createUploads, sniffImageType, imageFamilyOf: familyOf, sanitizeImageAltText };
