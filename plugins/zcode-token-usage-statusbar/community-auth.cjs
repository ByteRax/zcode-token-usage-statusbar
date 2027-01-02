"use strict";
// T046 社区 gh 身份：用户在社区页主动「连接」后，扩展侧以固定参数调用 gh CLI 取登录身份。
// 红线（community.md §7/§9、community-bridge-contract.md §6）：
//   - 凭证受控面（本轮按参考项目口径修订）：OAuth 链的 token 只存放在 community-oauth 实例内
//     （内存权威＋0600 专用文件），本模块只经 oauth.status() 读「不含 token」的身份快照；gh 链的
//     登录态仍由 gh 自己持有并使用，本模块只在「读请求鉴权」场景经字面量 gh auth token 取令牌——
//     令牌只在内存缓存、从不落盘、从不打印、从不进任何返回值（readToken 的调用方只把它放进请求头），
//     且 OAuth 记录在场时一律不出 gh 令牌（读鉴权优先级＝OAuth 记录 > gh 令牌 > 匿名）。日志只有
//     错误码与公开的 login。
//   - 子进程以解析出的 gh 可执行路径（createGhResolver，见下）加字面量参数数组 execFile 启动，
//     选项只含 timeout／maxBuffer／windowsHide／encoding，绝不交给 shell、绝不拼接命令字符串；
//     解析不到时仍以字面量 gh 启动（ENOENT → 既有 gh_not_installed，Dock 启动宿主 PATH 缺
//     /opt/homebrew/bin 的真机问题由此收敛为「找到常见安装位置」）。
//   - 惰性：创建实例零 gh 调用；只有 connect、autoConnect（读请求自动接入）或页面显式询问状态
//     （check/verify）才拉起 gh；OAuth 已连接时（注入 oauth 依赖，T061）check/verify/connect
//     全部跳过 gh 探测，status()/cacheKey() 直接给出 connected 与 user:<login>；未注入或未连接时
//     gh 链逐字节不变。
//   - 自动接入（autoConnect，读鉴权对齐参考项目 resolveLoungeReadAuth）：gh 已登录时读请求不等
//     用户点连接——读工具入口先 await autoConnect()，成功即与手动 connect 等价（state connected、
//     身份入会话、缓存键 user:<login>）；探测走既有新鲜窗（60 秒内复用，失败不重试风暴），
//     在途去重（并发首读共享一次探测）；disconnect 置 autoOff＝本进程内不再自动接入（显式连接
//     成功解除，不落盘）；OAuth 记录在场时零 gh 直接接入（读令牌仍归 OAuth 链）。
//   - disconnect 只清理本插件会话（state/identity/探测缓存），不触碰用户的全局 gh 登录；
//     同时经 oauth.clear() 清本插件的 OAuth 记录（公开客户端无法代用户撤销服务端授权，
//     页面文案引导 GitHub Settings → Applications）。
//   - 检查结果新鲜度 60 秒（now() 注入）：窗口内 verify() 复用上次结果，不重复拉起 gh；
//     OAuth 连接态绕过新鲜窗（内存快照零成本且永不陈旧）。
//   - FIX-015 账号隔离：会话纪元（sessionEpoch）在显式连接成功／断开／账号切换时递增；
//     在途的 gh auth token 回包与 autoConnect 探测回包按发起时纪元对账，纪元已变即丢弃——
//     A 会话的迟到响应不写进 B 会话（令牌不串缓存、会话身份不被陈旧探测翻回）。
// T047 按 A09 复核建议加固三处（evidence/T046-4d398040e735/A09.md §四.3/4、§八.2）：
//   ① login 白名单 ^[A-Za-z0-9-]{1,39}$（GitHub 服务端字符集）：不合即 bad_json，防日志注入；
//   ② avatar_url 主机白名单（github.com / avatars.githubusercontent.com 的 https 形态），白名单外
//      （含 http、任意其它 https 主机、非字符串）一律置 null，不再整体验 bad_json；
//   ③ 非零退出时 stderr 只做网络特征区分（断网不再误报成未登录），原文仍绝不进返回值与日志。

const FRESH_MS = 60 * 1000;                 // 检查结果新鲜度窗口
const DEFAULT_TIMEOUT_MS = 10 * 1000;       // 单次 gh 调用超时（execFile 自带 kill）
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
const IDENTITY_ARGS = ["api", "user"];      // 固定参数：gh api user（只读、无副作用）
const TOKEN_ARGS = ["auth", "token"];       // 固定参数：gh auth token（只读；令牌只在内存）
const LOGIN_PATTERN = /^[A-Za-z0-9-]{1,39}$/;              // GitHub login 服务端字符集（加固①）
const TOKEN_PATTERN = /^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/;   // 令牌形状白名单
const AVATAR_PREFIXES = ["https://github.com/", "https://avatars.githubusercontent.com/"];   // 加固②
const NETWORK_NEEDLES = ["dial tcp", "connection refused", "no such host", "eof"];           // 加固③
const GH_RESOLVE_MISS_MS = 60 * 1000;       // gh 解析「未找到」的负缓存窗口（now 注入；成功结果不设窗）
const GH_ENV_OVERRIDE = "ZUSAGE_COMMUNITY_GH_PATH";   // 用户显式指定的 gh 路径（须是存在的普通文件）

// ---------- gh 可执行文件解析器（Dock 启动宿主 PATH 缺 homebrew 的真机问题；写链／上传链复用）----------
// 顺序＝环境变量 ZUSAGE_COMMUNITY_GH_PATH（须是存在的普通文件，否则忽略）→ PATH 逐目录
// （Windows 找 gh.exe、分隔符为「;」，其余找 gh；只认 stat 意义上的普通文件，符号链接指向普通
// 文件也算——homebrew 的 /usr/local/bin 多为符号链接）→ 常见安装位置：macOS /opt/homebrew/bin/gh、
// /usr/local/bin/gh；Linux /usr/bin/gh、/snap/bin/gh、~/.local/bin/gh；Windows
// %ProgramFiles%\GitHub CLI\gh.exe、%LOCALAPPDATA%\Programs\GitHub CLI\gh.exe。
// 解析成功的绝对路径缓存在内存（进程生命周期内稳定，不重复扫盘）；找不到时缓存「未找到」60 秒
// （可注入 now），窗口内直接回 null 不扫盘。fs／env／platform 可注入（测试）；解析绝不抛。
// 注意：本模块静态守卫禁环境变量直取字样（community-oauth 的 id 覆盖是唯一例外），
// 缺省环境一律经 globalThis.process 间接取。
function createGhResolver(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const proc = typeof globalThis === "object" && globalThis.process ? globalThis.process : null;
  const fsp = opts.fs && typeof opts.fs.statSync === "function" ? opts.fs : require("node:fs");
  const env = opts.env && typeof opts.env === "object" ? opts.env : (proc && proc.env && typeof proc.env === "object" ? proc.env : {});
  const platform = typeof opts.platform === "string" && opts.platform !== "" ? opts.platform : (proc && typeof proc.platform === "string" ? proc.platform : "linux");
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const isWin = platform === "win32";
  const pathMod = require("node:path")[isWin ? "win32" : "posix"];
  const sep = isWin ? ";" : ":";
  const binName = isWin ? "gh.exe" : "gh";

  let cachedPath = null;      // 解析成功：绝对路径（不再扫盘）
  let missAt = -Infinity;     // 「未找到」负缓存的时间戳（now 口径）

  function isRegularFile(candidate) {
    try { return fsp.statSync(candidate).isFile() === true; } catch (e) { return false; }
  }

  function candidates() {
    const out = [];
    const custom = typeof env[GH_ENV_OVERRIDE] === "string" ? env[GH_ENV_OVERRIDE].trim() : "";
    if (custom !== "") out.push(custom);   // 非普通文件时在下面按同一规则落选＝忽略
    const rawPath = typeof env.PATH === "string" && env.PATH !== "" ? env.PATH : (typeof env.Path === "string" ? env.Path : "");
    for (const dir of rawPath.split(sep)) {
      const clean = dir.trim().replace(/^"|"$/g, "");
      if (clean !== "") out.push(pathMod.join(clean, binName));
    }
    if (isWin) {
      if (typeof env.ProgramFiles === "string" && env.ProgramFiles !== "") out.push(pathMod.join(env.ProgramFiles, "GitHub CLI", "gh.exe"));
      if (typeof env.LOCALAPPDATA === "string" && env.LOCALAPPDATA !== "") out.push(pathMod.join(env.LOCALAPPDATA, "Programs", "GitHub CLI", "gh.exe"));
    } else if (platform === "darwin") {
      out.push("/opt/homebrew/bin/gh", "/usr/local/bin/gh");
    } else {
      out.push("/usr/bin/gh", "/snap/bin/gh");
      if (typeof env.HOME === "string" && env.HOME !== "") out.push(pathMod.join(env.HOME, ".local", "bin", "gh"));
    }
    return out;
  }

  function resolveGh() {
    if (cachedPath !== null) return cachedPath;
    const at = now();
    if (at - missAt < GH_RESOLVE_MISS_MS) return null;   // 负缓存窗口内：不重复扫盘
    try {
      for (const candidate of candidates()) {
        if (isRegularFile(candidate)) {
          cachedPath = candidate;
          return cachedPath;
        }
      }
    } catch (e) { /* 解析绝不抛：任何异常按「未找到」收口 */ }
    missAt = at;
    return null;
  }

  return resolveGh;
}

function copyIdentity(x) {
  return x ? { login: x.login, id: x.id, avatarUrl: x.avatarUrl } : null;
}

// execFile 回调参数 → 结构化错误码；stderr 只用于网络特征区分（加固③），原文只在本函数内被丢弃，绝不透出。
function classify(error, stderr) {
  if (!error) return null;
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "output_too_large";
  }
  if (error.killed === true) return "timeout";                 // execFile 超时 kill：killed=true
  if (typeof error.code === "number") {
    // 加固③（保守区分）：非零退出先看 stderr 是否网络特征，断网不再误报成未登录；默认仍按未登录。
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (NETWORK_NEEDLES.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "not_logged_in";
  }
  return "spawn_failed";                                       // 其它 spawn 错误，只记码不记原文
}

// gh api user 的输出 → 身份三元组；login/id 不合形状整体验 bad_json（宁可拒绝，不放宽）。
function parseIdentity(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "bad_json" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "bad_json" };
  if (typeof data.login !== "string" || !LOGIN_PATTERN.test(data.login)) return { ok: false, error: "bad_json" };   // 加固①
  if (!Number.isInteger(data.id) || data.id <= 0) return { ok: false, error: "bad_json" };
  let avatarUrl = null;
  if (typeof data.avatar_url === "string" && data.avatar_url !== "") {
    const url = data.avatar_url;
    // 加固②：主机白名单（github.com / avatars.githubusercontent.com 的 https 形态），
    // 白名单外一律置 null（身份仍成立），不再像旧版那样整体验 bad_json。
    avatarUrl = AVATAR_PREFIXES.some((prefix) => url.indexOf(prefix) === 0) ? url : null;
  }
  return { ok: true, identity: { login: data.login, id: data.id, avatarUrl } };
}

// options = { execFile?, oauth?, log?, now?, timeoutMs?, maxBufferBytes?, fs?, env?, platform? }，
// 全部可注入（测试用假 execFile／假 oauth；fs/env/platform 供 gh 解析器测试替换）。
function createCommunityAuth(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const execFile = typeof opts.execFile === "function" ? opts.execFile : require("node:child_process").execFile;
  const oauth = opts.oauth && typeof opts.oauth.status === "function" && typeof opts.oauth.clear === "function" ? opts.oauth : null;
  const log = typeof opts.log === "function" ? opts.log : function () {};
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBufferBytes = typeof opts.maxBufferBytes === "number" && opts.maxBufferBytes > 0 ? opts.maxBufferBytes : DEFAULT_MAX_BUFFER_BYTES;
  const resolveGh = createGhResolver({ fs: opts.fs, env: opts.env, platform: opts.platform, now });
  /* 解析出的 gh 路径；解析不到仍以字面量 gh 启动（ENOENT → 既有 gh_not_installed）。 */
  function ghBin() {
    const resolved = resolveGh();
    return typeof resolved === "string" && resolved !== "" ? resolved : "gh";
  }

  let state = "unknown";   // unknown | guest | connected：本插件会话态，与 gh 的全局登录无关
  let identity = null;     // 最近一次核对的 gh 身份（公开信息：login/id/avatarUrl）
  let lastCheckedAt = 0;   // 上次完成探测的时间戳（now() 口径）
  let lastOutcome = null;  // 上次探测结果（新鲜度窗口内 verify 复用，不再拉起 gh）
  let ghToken = null;      // gh auth token 的内存缓存：只在本变量，不落盘、不打印、不进快照
  let viaOauth = false;    // 会话身份是否来自 OAuth 记录（readToken 只在 gh 身份会话出令牌）
  let tokenRejected = false; // 服务端 401 拒绝闸：置位后 readToken 恒 null（后续请求回匿名），重连／断开解除
  let autoOff = false;     // 本进程显式断开位：置位后 autoConnect 不再自动接入（显式连接成功解除；不落盘）
  let autoInFlight = null; // autoConnect 在途去重：并发首读共享同一次探测
  /* 会话纪元（FIX-015 账号隔离）：显式连接成功／断开／账号切换时递增。在途的异步结果
   * （gh auth token 回包、autoConnect 探测回包）发起时记下纪元，结算时纪元已变即丢弃——
   * A 会话的迟到响应绝不写进 B 会话（令牌不串缓存、身份不被陈旧探测翻回）。 */
  let sessionEpoch = 0;

  // 日志只含错误码与公开 login（login 是公开信息），不含任何凭证形态字符串与 stderr 原文。
  function logLine(code, login) {
    log("community-auth " + code + (login ? " login=" + login : ""));
  }

  // T061：OAuth 连接态的身份快照（不含 token；login/id/avatar 过同款白名单，宁可回退 gh 链不放宽）。
  function oauthIdentity() {
    if (oauth === null) return null;
    let snap = null;
    try { snap = oauth.status(); } catch (e) { return null; }
    if (!snap || snap.state !== "connected" || !snap.identity) return null;
    const candidate = snap.identity;
    if (typeof candidate.login !== "string" || !LOGIN_PATTERN.test(candidate.login)) return null;
    if (!Number.isInteger(candidate.id) || candidate.id <= 0) return null;
    let avatarUrl = null;
    if (typeof candidate.avatarUrl === "string" && candidate.avatarUrl !== "") {
      avatarUrl = AVATAR_PREFIXES.some((prefix) => candidate.avatarUrl.indexOf(prefix) === 0) ? candidate.avatarUrl : null;
    }
    return { login: candidate.login, id: candidate.id, avatarUrl: avatarUrl };
  }

  function record(result) {
    lastCheckedAt = now();
    lastOutcome = result.ok ? { ok: true, identity: copyIdentity(result.identity) } : { ok: false, error: result.error };
    return result;
  }

  // 真探测：OAuth 已连接时直接给身份（零 gh 调用）；否则拉起 gh api user；
  // 只更新探测缓存，不改会话态与 identity。
  function probeLive() {
    const viaOauth = oauthIdentity();
    if (viaOauth !== null) {
      logLine("identity_ok oauth", viaOauth.login);
      return Promise.resolve(record({ ok: true, identity: viaOauth }));
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => { if (!settled) { settled = true; resolve(record(result)); } };
      try {
        execFile(ghBin(), IDENTITY_ARGS,
          { timeout: timeoutMs, maxBuffer: maxBufferBytes, windowsHide: true, encoding: "utf8" },
          (error, stdout, stderr) => {
            const code = classify(error, stderr);   // stderr 仅参与分类，原文不出现在任何返回值与日志
            if (code) { logLine(code); done({ ok: false, error: code }); return; }
            const parsed = parseIdentity(String(stdout == null ? "" : stdout));
            logLine(parsed.ok ? "identity_ok" : parsed.error, parsed.ok ? parsed.identity.login : undefined);
            done(parsed);
          });
      } catch (e) {
        logLine("spawn_failed");
        done({ ok: false, error: "spawn_failed" });
      }
    });
  }

  // 新鲜度窗口内复用上次探测结果；OAuth 连接态绕过新鲜窗（不陈旧、不拉 gh）；过窗或从未探测才真调 gh。
  async function probeFresh() {
    const viaOauth = oauthIdentity();
    if (viaOauth !== null) return record({ ok: true, identity: viaOauth });
    if (lastOutcome && now() - lastCheckedAt < FRESH_MS) return lastOutcome;
    return probeLive();
  }

  // 核对：探测结果与已存会话身份对账，识别账号切换。
  function reconcile(result) {
    if (!result.ok) return { ok: false, error: result.error };
    const switched = state === "connected" && identity !== null && identity.login !== result.identity.login;
    if (switched) {
      state = "guest";   // 账号切换：先清空已连接会话，调用方据此失效按身份隔离的缓存与草稿
      ghToken = null;    // 旧账号的令牌缓存一并作废（下一账号重新取）
      tokenRejected = false;
      sessionEpoch += 1; // FIX-015：旧会话终结——在途的旧会话异步结果（令牌／探测）结算时据此丢弃
    }
    identity = copyIdentity(result.identity);
    return { ok: true, switched, identity: copyIdentity(result.identity) };
  }

  // 页面显式询问状态：live 探测，不改连接态（guest 保持 guest、connected 保持 connected）。
  async function check() {
    return probeLive();
  }

  // 写路径/会话核对：新鲜度感知的 check + 账号切换对账。
  async function verify() {
    return reconcile(await probeFresh());
  }

  // 探测结果 → 会话接入（connect 与 autoConnect 共用的收口）：对账＋成功置 connected 并记身份来源。
  // 不解除 autoOff——那是显式 connect 的专属语义（自动接入绝不覆盖用户的显式断开意图）。
  function adopt(result) {
    const out = reconcile(result);
    if (out.ok) {
      state = "connected";
      viaOauth = oauthIdentity() !== null;   // 记下本会话身份来源（OAuth 会话不出 gh 令牌）
      tokenRejected = false;                 // 新一次接入：401 拒绝闸解除（重新举权后的令牌值得再试）
    }
    return out;
  }

  // 用户主动连接：confirmed 必须 === true；总是真探测（用户刚完成 gh 登录时缓存不可信），
  // 成功才置 connected 并存身份；切号时经 reconcile 发出 switched 信号；
  // 成功同时解除 autoOff（显式连接是用户对「连接」的最新意图，恢复自动接入资格）并递增
  // 会话纪元（FIX-015：在途的旧 autoConnect 探测／旧令牌回包结算时据此丢弃，不覆盖新会话）。
  async function connect(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (req.confirmed !== true) return { ok: false, error: "invalid_input" };
    const out = adopt(await probeLive());
    if (out.ok) {
      autoOff = false;
      sessionEpoch += 1;
    }
    return out;
  }

  // 读请求自动接入（对齐参考项目 resolveLoungeReadAuth：gh 已登录的读鉴权不依赖「已连接」会话态）：
  // 已 connected／OAuth 记录在场／本进程显式断开（autoOff）→ 立即收口；否则在途去重地跑一次
  // probeFresh＋接入——OAuth 记录在场与新鲜窗内都零 gh，失败保持原态并 resolve（绝不抛）。
  // 新鲜度窗口（FRESH_MS）内复用上次探测结果：gh 未安装／未登录时不重试风暴，读请求照常回匿名。
  // 成功＝与用户手动点连接等价（state connected、identity 入会话、cacheKey user:<login>），
  // 但不动写路径的 confirmed 闸；探测期间被显式断开则放弃本次接入结果（断开优先）。
  function autoConnect() {
    if (state === "connected") return Promise.resolve({ ok: true, switched: false, identity: copyIdentity(identity) });
    if (autoOff) return Promise.resolve({ ok: false, error: "disconnected" });
    if (autoInFlight === null) {
      const myEpoch = sessionEpoch;   // FIX-015：探测期间发生显式连接／换号则结果作废（断开优先于纪元判定）
      const task = probeFresh().then((result) => {
        if (autoOff) return { ok: false, error: "disconnected" };
        if (myEpoch !== sessionEpoch) return { ok: false, error: "superseded" };
        return adopt(result);
      });
      autoInFlight = task;
      const clear = () => { if (autoInFlight === task) autoInFlight = null; };
      task.then(clear, clear);
    }
    return autoInFlight;
  }

  // 断开：只清本插件会话（state/identity/探测缓存），不触碰用户的全局 gh 登录；
  // T061：同时经 oauth.clear() 清本插件的 OAuth 记录（撤销限制见 community-oauth 文件头）；
  // 内存令牌缓存一并清空（disconnect／clearToken 是仅有的两个显式清理点，账号切换在 reconcile）；
  // 置 autoOff＝本进程内读请求不再自动接入（显式连接成功解除；不落任何持久化标志，重启即复位）。
  function disconnect() {
    if (oauth !== null) {
      try { oauth.clear(); } catch (e) { /* 清理失败不改变会话结果 */ }
    }
    state = "guest";
    identity = null;
    lastCheckedAt = 0;
    lastOutcome = null;
    ghToken = null;
    viaOauth = false;
    tokenRejected = false;
    autoOff = true;
    sessionEpoch += 1;   // FIX-015：退出终结当前会话——在途的令牌回包／探测结算时据此丢弃
    return { ok: true };
  }

  // 浅拷贝快照：改返回值不影响内部对象。OAuth 已连接时直接给 connected（零 gh、零 gh 会话依赖）。
  function status() {
    const viaOauth = oauthIdentity();
    if (viaOauth !== null) return { state: "connected", identity: copyIdentity(viaOauth), lastCheckedAt };
    return { state, identity: copyIdentity(identity), lastCheckedAt };
  }

  // T036 缓存隔离键：按身份隔离（不含凭证——凭证留在 gh 进程内或 OAuth 专用文件里）。
  function cacheKey() {
    if (state === "connected" && identity !== null) return "user:" + identity.login;
    const snap = oauthIdentity();
    if (snap !== null) return "user:" + snap.login;
    return "guest";
  }

  // 读请求鉴权（对齐参考项目 resolveLoungeReadAuth）：仅当会话已连接且身份来自 gh（非 OAuth
  // 记录）时，以字面量参数 gh auth token 取令牌；stdout trim 后过形状白名单，只在内存缓存
  // （第二次调用不拉 gh）；任何失败（非零退出／超时／形状不合／OAuth 记录在场／未连接）都返回
  // null——不抛、不改会话态，日志只有错误码，令牌原文不出现在任何日志与返回值之外的地方
  // （返回值本身只进请求头，见 extension-community 的 tokenGetter）。
  async function readToken() {
    if (state !== "connected" || viaOauth) return null;
    if (oauthIdentity() !== null) return null;   // OAuth 记录在场：令牌归 OAuth 链，绝不出 gh 令牌
    if (tokenRejected) return null;              // 服务端已拒绝过本会话令牌：后续请求回匿名
    if (ghToken !== null) return ghToken;        // 内存缓存命中：不再拉起 gh
    const myEpoch = sessionEpoch;                // FIX-015：令牌属于发起时的会话，换号／退出后回包作废
    const token = await new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; resolve(value); } };
      try {
        execFile(ghBin(), TOKEN_ARGS,
          { timeout: timeoutMs, maxBuffer: maxBufferBytes, windowsHide: true, encoding: "utf8" },
          (error, stdout) => {
            if (error) { logLine(classify(error, "")); done(null); return; }
            const raw = String(stdout == null ? "" : stdout).trim();
            if (!TOKEN_PATTERN.test(raw)) { logLine("token_bad_shape"); done(null); return; }
            if (myEpoch !== sessionEpoch) { done(null); return; }   // 迟到回包：不缓存不透出（旧账号令牌绝不进新会话）
            done(raw);
          });
      } catch (e) {
        logLine("spawn_failed");
        done(null);
      }
    });
    if (token === null) return null;
    if (myEpoch !== sessionEpoch) return null;   // await 续体前纪元已变（同一轮内换号／退出）：回调内的对账不够，这里再对一次——同样不缓存不透出
    if (tokenRejected) return null;              // 在途期间同账号令牌已被服务端 401 拒绝（clearToken 置闸）：已拒令牌不写回缓存
    ghToken = token;
    logLine("token_ok");
    return ghToken;
  }

  // 读链 401 的拒绝闸（由 community-github 经 onTokenRejected 钩子调用）：清内存令牌缓存并置位
  // 拒绝闸——置位后 readToken 恒 null，后续请求回匿名（不会每笔请求都重新拉同一个坏令牌）；
  // 重连（connect 成功）／断开／账号切换解除。不抛、不改会话态与身份。
  function clearToken() {
    ghToken = null;
    tokenRejected = true;
  }

  /* resolveGh：gh 可执行文件解析器（本模块探测／读令牌内部用同一实例；导出给写链／上传链经
   * opts.auth.resolveGh() 复用——返回绝对路径或 null，null 由调用方回退字面量 gh）。 */
  return { check, connect, disconnect, verify, autoConnect, status, cacheKey, readToken, clearToken, resolveGh };
}

module.exports = { createCommunityAuth, createGhResolver };
