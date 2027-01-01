"use strict";
/* T047 社区「新话题」创建写入服务＋T048 社区「回复评论」与先查再重试＋T051 社区「Reaction」增删查
 * （specs/community.md §7/§8/§9、specs/community-bridge-contract.md §6）。
 * 唯一进程通道是 gh api：以解析出的 gh 可执行路径（auth.resolveGh()，缺席时字面量 "gh"）
 * ＋字面量参数数组启动子进程。
 * 红线：
 *   - 固定仓库 ByteRax/zcode-token-usage-statusbar：仓库与端点是模块内字面量常量，不是调用方参数；
 *     评论链的目标帖号与用户手势（confirmed）绑定——issue 是经校验的整数，只出现在 URL 路径段
 *     （args 里唯一的动态部分），请求体只含 { body }，页面无法借请求体改写目标。
 *   - 本模块进程不持久化任何凭证：gh 链登录态由 gh 自持；T061 OAuth 链的 token 只在扩展侧内存
 *     里经 Bearer 执行器放进 Authorization 头（token 的落盘归 community-oauth 的 0600 专用文件），
 *     本模块不读取、不存储、不打印任何凭证形态字符串。
 *   - title/body 只经临时 JSON 文件传给 gh（--input），绝不进命令行参数（防同机进程列表泄漏用户内容）；
 *     临时目录用 fs.mkdtempSync(前缀) 随机名创建（install-release.md §2 教训：不做 Path.resolve 式拼接），
 *     文件 0600，成功/失败都在 finally 语义里整目录删除。
 *   - 子进程一律字面量命令＋字面量参数数组启动，选项只含 timeout/maxBuffer/windowsHide/encoding，
 *     绝不交给 shell、绝不拼接字符串命令。
 *   - 写入不自动重试（bridge 契约 §6）；任何失败都把草稿原样带回，页面据此恢复。
 *   - 超时＝unknown_outcome：execFile 的 timeout 到点 kill 子进程（回调 killed=true），此刻 POST 可能已被
 *     GitHub 受理也可能没有——结果未知，页面必须「先查再重试」（verifyCommentPosted，T048 提供只读核对链）。
 *     退出码 0 但 stdout 非 JSON（或关键字段缺失/非法）同理按 unknown_outcome：gh 已退出 0 说明请求大概率
 *     已被受理，只是回执不可读，若按确定性失败返回会诱导页面直接重发而重复发言，故宁可当未知结果。
 *   - T048 对评论链把 maxBuffer（原 output_too_large）也并入 unknown_outcome，比话题链更严：
 *     响应体超限意味着请求多半已被服务端受理、只是回执被截断丢弃，结果同样不可判定
 *     （T047 A09 复核第五节 4 与遗留 2 的文档级风险，评论链按更严口径直接落地）。
 *   - 同一时刻只允许一笔写入在途，话题、评论、Reaction（T051 增删）与本人评论管理（T072 编辑／
 *     删除）共用同一闸（不论类型）：在途期间再调一律 busy（零 gh 调用），成功/失败后解除。
 *     status() 的 inFlightType 指明在途类型（topic/comment/reaction/comment_edit/comment_delete）。
 *   - T051 Reaction 的 content 是 GitHub 的八种枚举（+1/-1/laugh/hooray/confused/heart/rocket/eyes），
 *     白名单外的输入一律 invalid_input；content 不是用户自由文本，作为 -f content=<枚举> 进命令行
 *     参数是安全的，请求体不经临时文件。评论／回应的全局 id（commentId/reactionId）已超 32 位
 *     （GitHub 全局递增），只要求正整数（Number.isSafeInteger）；帖号仍守 ISSUE_MAX。
 * 顶层零副作用零定时器：child_process 在工厂内惰性 require，模块加载只定义常量与函数。
 * T051 的 addReaction/removeReaction/listReactions 加在工厂返回对象上（module.exports 面见文件尾）。
 * T072 本人评论管理（readComment/editComment/deleteComment）同加在工厂返回对象上：编辑＝同一在途窗内
 * 先 GET 前置核对（快照不一致 → conflict，零 PATCH、不覆盖别人的改动）再 PATCH；删除 DELETE，404 按
 * 幂等成功收口；两链超时 kill／maxBuffer／退出 0 回执不可读都按 unknown_outcome（写可能已发生，先查再重试）；
 * 服务端权限优先：403（forbidden）与 404（not_found）一律按失败返回，绝不按成功收尾。
 * T052 卫生：matchPostedComment／createDraftStore 与 status().inFlightType 恢复为普通可枚举属性
 * （T047／T048 期间为不碰对方冻结断言曾以不可枚举落地；本任务同时持有三个测试文件，形状类断言
 * 已同步改为三键导出面与 {inFlight, inFlightType} 快照，其余校验顺序／错误码／gh 参数不变）。 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO_ISSUES_ARG = "repos/ByteRax/zcode-token-usage-statusbar/issues";   // gh api 的固定端点参数
const ISSUE_URL_PREFIX = "https://github.com/ByteRax/zcode-token-usage-statusbar/issues/";
/* R2-A（2027-01-01）只读解析双名：仓库改名 ByteRax/RaxBox 后，读回核对（verifyTopicPosted）拿到的
 * issues 列表里 html_url 反映新名——只读白名单同时精确接受两个名字（owner 逐字符 ByteRax、
 * name 逐字符二选一、大小写敏感，与 community-github.cjs 的 hasRepoWebPrefix 同口径）。
 * 写端点（REPO_ISSUES_ARG 及其派生）与响应回执核对（parseCreated* 系列的 ISSUE_URL_PREFIX）
 * 保持单一旧名常量不变；B 阶段由主控统一翻转并删除本双名兼容。 */
const ISSUE_URL_PREFIX_ALT = "https://github.com/ByteRax/RaxBox/issues/";
const TMP_PREFIX = "zusage-community-";
const DEFAULT_TIMEOUT_MS = 15 * 1000;       // 单笔读写超时（execFile 自带 kill；读链 community-github 同为 15s）
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
const TITLE_MAX = 256;                      // 草稿存储的标题上限（发布口径见 TOPIC_TITLE_*，2026-12-29 参考对齐）
const BODY_MAX = 65536;
const COMMENT_BODY_MAX = 8000;              // bridge 契约 §6：community_comment 正文 1..8000 字符（弹幕同口径，不动）
/* T070（2026-12-29 参考对齐 meter-community-submit L84–87）：新话题发布口径——
 * 标题 3..200、仅标题路径（正文为空）2..200；正文为空或 3..15000；评论链 1..8000 不变。 */
const TOPIC_TITLE_MIN = 3;
const TOPIC_TITLE_MINIMAL_MIN = 2;
const TOPIC_TITLE_MAX = 200;
const TOPIC_BODY_MIN = 3;
const TOPIC_BODY_MAX = 15000;
/* T070：话题分类（严格枚举，缺省 feedback）；发布时给标题加参考同款前缀（formatIssueTitle）。 */
const TOPIC_CATEGORIES = Object.freeze(["feedback", "feature", "bug", "discussion"]);
const ISSUE_CATEGORY_PREFIX = Object.freeze({
  feedback: "[Feedback]",
  feature: "[Feature]",
  bug: "[Bug]",
  discussion: "[Discussion]",
});
const ISSUE_MAX = 2147483647;               // 帖号上限：31 位有符号正整数（API 路径段）
const SINCE_WINDOW_MS = 24 * 60 * 60 * 1000;   // 先查再重试：since 只允许回看 24 小时
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;   // 标题禁控制字符（含换行，防日志/进程列表注入）
/* gh 非零退出的 stderr 只做错误码映射（community.md §9：错误内容脱敏），原文绝不透出。
 * 话题链顺序：认证 → 限流 → 网络 → 兜底 write_failed（T047 口径，保持不变）。 */
const STDERR_NOT_LOGGED_IN = ["requires authentication", "not logged in"];
const STDERR_RATE_LIMITED = ["rate limit", "abuse"];
const STDERR_NETWORK = ["dial tcp", "connection refused", "eof", "no such host"];
/* 锁帖特征（T048 评论链追加）：gh 对 HTTP 423 的常见文案是「Issue is locked」或「(HTTP 423)」。
 * 用词边界正则而非裸子串「locked」：避免「blocked」这类恰含 locked 字样的无关错误误报成锁帖。 */
const STDERR_LOCKED = /\blocked\b|http 423/;
/* 404 特征（T051 撤销 Reaction）：gh 对 HTTP 404 的常见文案是「Not Found (HTTP 404)」；
 * 撤销一个已不存在的 reaction 是幂等成功（removed:false），不是失败。 */
const STDERR_NOT_FOUND = /http 404|\bnot found\b/;
/* 403 特征（T072 评论管理链）：gh 对 HTTP 403 的常见文案是「Forbidden (HTTP 403)」或
 * 「Resource not accessible」。GitHub 超限同样回 403，但 STDERR_RATE_LIMITED 在先不会误判；
 * 「blocked」（仓库拉黑）按 T048 冻结口径仍走 write_failed，不并入本特征。 */
const STDERR_FORBIDDEN = /http 403|\bforbidden\b|not accessible/;
/* T061 Bearer 执行器的网络失败带 OS 类字符串错误码（execFile 从不产生这些码——gh 链只有
 * ENOENT／ERR_CHILD_PROCESS_*／数字退出码）：分类器据此归 network，gh 链行为不变。 */
const NETWORK_STRING_CODES = new Set([
  "ECONNRESET", "ENOTFOUND", "ECONNREFUSED", "EAI_AGAIN", "ETIMEDOUT",
  "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE",
]);
function isNetworkCode(code) {
  return typeof code === "string" && NETWORK_STRING_CODES.has(code);
}
/* GitHub 对 issue／comment 的八种 reaction content（T051 白名单，其它一律 invalid_input）。 */
const REACTION_CONTENTS = ["+1", "-1", "laugh", "hooray", "confused", "heart", "rocket", "eyes"];
/* 撤销 Reaction 的 DELETE 端点在本仓库根下（不在 /issues 子树）：由常量切片派生，
 * 源码里本仓库路径字面量仍只有常量那一处。 */
const REPO_ARG = REPO_ISSUES_ARG.slice(0, REPO_ISSUES_ARG.length - "/issues".length);
/* 评论管理链（T072 编辑／删除／单条核对）的目标端点：由常量切片派生（issues/<n>/comments 去掉
 * 帖号段），源码里本仓库路径字面量仍只有 REPO_ISSUES_ARG 那一处（静态守卫钉死）。 */
const REPO_COMMENTS_ARG = REPO_ISSUES_ARG + "/comments";
/* PR 创建链（B-A，2026-12-29 参考对齐 meter-community-submit submitCommunityPr／validatePrHeadSpec／
 * validatePrBaseSpec）：端点与网页前缀同样由常量切片派生（仓库路径与属主字面量维持常量各一处）。 */
const REPO_PULLS_ARG = REPO_ARG + "/pulls";
const PR_URL_PREFIX = ISSUE_URL_PREFIX.slice(0, ISSUE_URL_PREFIX.length - "/issues/".length) + "/pull/";
/* 发布口径（参考 TITLE_MAX_LEN／BODY_MIN_LEN／BODY_MAX_LEN 与本模块话题链同值）；检查单追加后
 * 的放宽上限 20000 同参考。 */
const PR_TITLE_MIN = 3;
const PR_TITLE_MAX = 200;
const PR_HEAD_MAX = 160;
const PR_BASE_MAX = 80;
const PR_BODY_MIN = TOPIC_BODY_MIN;            // 3
const PR_BODY_MAX = TOPIC_BODY_MAX;            // 15000
const PR_BODY_WITH_CHECKLIST_MAX = 20000;
/* head／base 的保守白名单与逐条结构规则照参考逐字实现（SAFE_PR_HEAD_RE／SAFE_PR_BASE_RE）。 */
const SAFE_PR_HEAD_RE = /^[A-Za-z0-9_.-]+:[A-Za-z0-9_./-]+$/;
const SAFE_PR_BASE_RE = /^[A-Za-z0-9_.-][A-Za-z0-9_./-]*$/;
const PR_HEAD_FORBIDDEN_RE = /[\s\r\n\0`$|;&<>'"\\]/;
/* 检查单：正文已有清单项（勾选框形态）则原样；否则追加三条缺省清单（参考 PR_DEFAULT_CHECKLIST_LINES 原文）。 */
const PR_CHECKLIST_ITEM_RE = /^\s*-\s*\[[ xX]\]\s+\S/m;
const PR_DEFAULT_CHECKLIST_LINES = Object.freeze([
  "Read `AGENTS.md` and `CONTRIBUTING.md`, confirming changes match repository conventions",
  "Added or updated automated tests in `tests/*.test.js` and verified locally",
  "Verified i18n, theme contrast, build output, and clean checks where applicable",
]);
/* 422 特征（gh CLI 打「… (HTTP 422)」、OAuth Bearer 执行器打「gh: HTTP 422: …」，/http 422/i 兼顾
 * 两种形态）与 GitHub「A pull request already exists」原文：命中后做一次只读核对（GET /pulls?head=
 * <head>&state=open）判定 exists，不依赖 stderr 是否携带完整错误数组。 */
const PR_HTTP_422_RE = /http 422/i;
const PR_EXISTS_RE = /pull request already exists/i;

/* 子进程的 error（含 stderr）→ 结构化错误码；stderr 只在本函数内被消费，原文丢弃。
 * 话题链（T047 口径不变）：maxBuffer → output_too_large。 */
function classifyExit(error, stderr) {
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "output_too_large";
  }
  if (error.killed === true) return "unknown_outcome";   // 到点被 kill：写入可能已发生，结果未知
  if (typeof error.code === "number") {
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
    if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
    if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "write_failed";
  }
  if (isNetworkCode(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
  /* 其它 spawn 阶段失败（EACCES 等，code 为字符串）：进程未启动、写入必未发生，按确定性失败处理。 */
  return "write_failed";
}

/* 评论链（T048 口径，在话题链基础上追加锁帖；maxBuffer 并入 unknown_outcome，理由见文件头）。 */
function classifyCommentExit(error, stderr) {
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "unknown_outcome";   // 回执被丢弃但 POST 多半已受理：结果未知，先查再重试
  }
  if (error.killed === true) return "unknown_outcome";   // 到点被 kill：写入可能已发生，结果未知
  if (typeof error.code === "number") {
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
    if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
    if (STDERR_LOCKED.test(s)) return "locked";
    if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "write_failed";
  }
  if (isNetworkCode(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
  return "write_failed";
}

/* 只读链（T048 先查再重试）：读操作无副作用、可安全重试，到点被 kill 按 timeout 返回（确定性可重试），
 * 不与写入的 unknown_outcome 混用。 */
function classifyReadExit(error, stderr) {
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "output_too_large";
  }
  if (error.killed === true) return "timeout";
  if (typeof error.code === "number") {
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
    if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
    if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "read_failed";
  }
  if (isNetworkCode(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
  return "read_failed";
}

/* 评论管理链（T072 编辑／删除）错误映射：评论链口径之上追加 403→forbidden 与 404→not_found
 * （限流仍最优先——GitHub 超限也回 403）；超时 kill 与 maxBuffer 与评论链同按 unknown_outcome
 * （PATCH/DELETE 可能已生效，先查再重试），绝不映射成确定性失败诱导重复提交。 */
function classifyManageExit(error, stderr) {
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "unknown_outcome";
  }
  if (error.killed === true) return "unknown_outcome";
  if (typeof error.code === "number") {
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
    if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
    if (STDERR_FORBIDDEN.test(s)) return "forbidden";
    if (STDERR_NOT_FOUND.test(s)) return "not_found";
    if (STDERR_LOCKED.test(s)) return "locked";
    if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "write_failed";
  }
  if (isNetworkCode(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
  return "write_failed";
}

/* PR 创建链（B-A）错误映射：话题链口径（classifyExit）之上追加 422 识别——gh 对 HTTP 422 打
 * 「… (HTTP 422)」、OAuth Bearer 执行器打「gh: HTTP 422: …」，两形态都归 validation_422 哨兵，
 * 由调用方再发一笔只读核对判定「PR 已存在」与否（gh stderr 不保证携带完整错误数组）。 */
function classifyPrExit(error, stderr) {
  if (error.code === "ENOENT") return "gh_not_installed";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || /maxbuffer/i.test(String(error.message || ""))) {
    return "output_too_large";
  }
  if (error.killed === true) return "unknown_outcome";   // 到点被 kill：写入可能已发生，结果未知
  if (typeof error.code === "number") {
    const s = String(stderr == null ? "" : stderr).toLowerCase();
    if (STDERR_NOT_LOGGED_IN.some((needle) => s.indexOf(needle) >= 0)) return "not_logged_in";
    if (STDERR_RATE_LIMITED.some((needle) => s.indexOf(needle) >= 0)) return "rate_limited";
    if (PR_HTTP_422_RE.test(s) || PR_EXISTS_RE.test(s)) return "validation_422";
    if (STDERR_NETWORK.some((needle) => s.indexOf(needle) >= 0)) return "network";
    return "write_failed";
  }
  if (isNetworkCode(error.code)) return "network";   // T061 Bearer 执行器的网络失败（gh 不产生这类码）
  return "write_failed";
}

/* A3/C06 敏感串后端第二道（2026-12-29 参考对齐 meter-community-submit L94 的 SENSITIVE_LEAK_RE，
 * 语义逐字相同）：任意盘符路径、Windows／Unix 系统目录、任意邮箱、GitHub／OpenAI 令牌、
 * Bearer 凭据、JWT（eyJ…）。前端 58 分片已有一道（前端同款参考 RE），这里是服务端兜底：
 * createTopic／createComment／editComment 的标题与正文都查，命中回错误码 sensitive。 */
const SENSITIVE_LEAK_RE = /(?:[A-Za-z]:\\|(?:^|[^A-Za-z0-9_:/])[A-Za-z]:\/(?:Users|home|Windows|AppData|ProgramData)\b|\/(?:Users|home|var|etc|mnt|Volumes)\/|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{8,})/i;
function hasSensitiveLeakText(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (text && SENSITIVE_LEAK_RE.test(text)) return true;
  }
  return false;
}

/* T070 分类前缀（参考 formatIssueTitle，meter-community-submit L482–499）：
 * 标题去空白后按 minLen..200 校验（minLen 由调用方按「仅标题路径＝2、否则 3」给出）；
 * 已带「[…]」开头（1..24 字符标签）则不重复加前缀；否则拼「<前缀> <标题>」；合并结果截 200。
 * category 不在四枚举内时按缺省 feedback（工具层已先严格校验，这里再兜一道）。 */
function formatIssueTitle(rawTitle, category, minLen) {
  /* 归一与参考同款（METER L483）：换行／NUL 折成空格再去首尾空白（写入链上游 CONTROL_CHARS
   * 已拒绝控制字符标题，这里只影响纯函数直调的兜底形态）。 */
  const normalized = typeof rawTitle === "string" ? rawTitle.replace(/[\r\n\0]+/g, " ").trim() : "";
  const floor = Number.isInteger(minLen) && minLen >= 1 ? minLen : TOPIC_TITLE_MIN;
  if (normalized.length < floor || normalized.length > TOPIC_TITLE_MAX) {
    return { ok: false, category: "feedback", title: "" };
  }
  const catKey = TOPIC_CATEGORIES.indexOf(category) >= 0 ? category : "feedback";
  const prefix = ISSUE_CATEGORY_PREFIX[catKey];
  if (/^\[[^\]\r\n]{1,24}\]\s*/.test(normalized)) {
    return { ok: true, category: catKey, title: normalized.slice(0, TOPIC_TITLE_MAX) };
  }
  return { ok: true, category: catKey, title: (prefix + " " + normalized).slice(0, TOPIC_TITLE_MAX) };
}

/* ---------- B-A 提交 PR：校验纯函数（2026-12-29 参考对齐 meter-community-submit，逐字同语义）---------- */

/* PR 标题归一：[\r\n\0] 折成空格后去首尾空白，长度 3..200（无分类前缀——与话题链的差异点）。 */
function formatPrTitle(rawTitle) {
  const normalized = typeof rawTitle === "string" ? rawTitle.replace(/[\r\n\0]+/g, " ").trim() : "";
  if (normalized.length < PR_TITLE_MIN || normalized.length > PR_TITLE_MAX) {
    return { ok: false, title: "" };
  }
  return { ok: true, title: normalized };
}

/* head 必须是「<owner>:<branch>」：≤160、不以 - 开头、不含 ..、不含空白与 ` $ | ; & < > " \、
 * 匹配 SAFE_PR_HEAD_RE（冒号两侧非空）；owner 不以 - 开头／结尾，branch 不以 - 或 / 开头、
 * 不以 / 结尾、不含 //。任一不满足 → {ok:false}。 */
function validatePrHeadSpec(rawHead) {
  const head = typeof rawHead === "string" ? rawHead.trim() : "";
  if (head === "" || head.length > PR_HEAD_MAX) return { ok: false, head: "" };
  if (head.charAt(0) === "-" || head.indexOf("..") >= 0 || PR_HEAD_FORBIDDEN_RE.test(head)) {
    return { ok: false, head: "" };
  }
  if (!SAFE_PR_HEAD_RE.test(head)) return { ok: false, head: "" };
  const colonIdx = head.indexOf(":");
  const owner = head.slice(0, colonIdx);
  const branch = head.slice(colonIdx + 1);
  if (owner === "" || branch === "" ||
    owner.charAt(0) === "-" || owner.charAt(owner.length - 1) === "-" ||
    branch.charAt(0) === "-" || branch.charAt(0) === "/" ||
    branch.charAt(branch.length - 1) === "/" || branch.indexOf("//") >= 0) {
    return { ok: false, head: "" };
  }
  return { ok: true, head: head, owner: owner, branch: branch };
}

/* base：空（undefined/null/空串/纯空白）＝缺省 main；≤80、不以 - 或 / 开头、不以 / 结尾、
 * 不含 .. 与 //、匹配 SAFE_PR_BASE_RE。 */
function validatePrBaseSpec(rawBase) {
  const trimmed = rawBase === undefined || rawBase === null || (typeof rawBase === "string" && rawBase.trim() === "")
    ? "main"
    : (typeof rawBase === "string" ? rawBase.trim() : "");
  if (trimmed === "" || trimmed.length > PR_BASE_MAX) return { ok: false, base: "" };
  if (trimmed.charAt(0) === "-" || trimmed.charAt(0) === "/" ||
    trimmed.charAt(trimmed.length - 1) === "/" ||
    trimmed.indexOf("..") >= 0 || trimmed.indexOf("//") >= 0) {
    return { ok: false, base: "" };
  }
  if (!SAFE_PR_BASE_RE.test(trimmed)) return { ok: false, base: "" };
  return { ok: true, base: trimmed };
}

/* 检查单：正文已有清单项（PR_CHECKLIST_ITEM_RE）则原样返回；否则追加「## Checklist」块——
 * checklistConfirmed !== false 勾 [x]，否则 [ ]（参考 ensurePrChecklistInBody 同语义）。 */
function ensurePrChecklistInBody(body, checklistConfirmed) {
  const cleanBody = typeof body === "string" ? body.trim() : "";
  if (PR_CHECKLIST_ITEM_RE.test(cleanBody)) return cleanBody;
  const mark = checklistConfirmed === false ? " " : "x";
  const lines = [];
  for (const line of PR_DEFAULT_CHECKLIST_LINES) lines.push("- [" + mark + "] " + line);
  return cleanBody + "\n\n## Checklist\n\n" + lines.join("\n");
}

/* 退出码 0 的 stdout → 创建结果；回执不可读（坏 JSON/非对象/number 非正整数）一律 unknown_outcome，
 * 理由见文件头：gh 退出 0 说明请求大概率已被受理，绝不能当确定性失败诱导页面重发。
 * R2-A（响应变名核对）：html_url 存在但仓库段不是本仓固定前缀（如仓库改名后写请求经重定向
 * 成功、回执带新名）时，回执与期望端点不一致——按「待确认」（unknown_outcome：写可能已发生，
 * 先查再重试，绝不自动重发）收口，绝不按成功放行、也绝不吞掉差异静默置 null；html_url 缺失或
 * 非串维持原口径（number 已可读，跳转链接置 null）。 */
function parseCreated(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "unknown_outcome" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "unknown_outcome" };
  if (!Number.isSafeInteger(data.number) || data.number <= 0) return { ok: false, error: "unknown_outcome" };
  if (typeof data.html_url === "string" && data.html_url !== "" && data.html_url.indexOf(ISSUE_URL_PREFIX) !== 0) {
    return { ok: false, error: "unknown_outcome" };
  }
  /* html_url 只认本仓库 issues 路径前缀，白名单外（含缺省）置 null，不让不可信回执决定跳转目标。 */
  let htmlUrl = null;
  if (typeof data.html_url === "string" && data.html_url.indexOf(ISSUE_URL_PREFIX) === 0) htmlUrl = data.html_url;
  return { ok: true, number: data.number, htmlUrl: htmlUrl };
}

/* PR 创建回执（B-A）：number 可读且 html_url 恰为常量拼装的本仓库 /pull/<n> 时原样给出，否则
 * htmlUrl 置 null（不可信回执不定跳转）；number 不可读一律 unknown_outcome（gh 退出 0 说明
 * POST 大概率已被受理，绝不能当确定性失败诱导页面重发）。
 * R2-A：html_url 存在但不恰为本仓 /pull/<n>（含改名后的新名回执）→ 待确认，同 parseCreated。 */
function parseCreatedPr(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "unknown_outcome" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "unknown_outcome" };
  if (!Number.isSafeInteger(data.number) || data.number <= 0) return { ok: false, error: "unknown_outcome" };
  if (typeof data.html_url === "string" && data.html_url !== "" && data.html_url !== PR_URL_PREFIX + data.number) {
    return { ok: false, error: "unknown_outcome" };
  }
  let htmlUrl = null;
  if (typeof data.html_url === "string" && data.html_url === PR_URL_PREFIX + data.number) htmlUrl = data.html_url;
  return { ok: true, number: data.number, htmlUrl: htmlUrl };
}

/* 退出码 0 的 stdout → 评论创建结果；id 不可读（坏 JSON/非对象/非正整数）一律 unknown_outcome，
 * 理由同 parseCreated。html_url 只认本仓库「issues/<目标帖>#issuecomment-」前缀（锚定本次发帖的
 * 目标帖号）；R2-A：html_url 存在但前缀不符（含新名回执/他帖锚点/响应损坏）→ 待确认；缺失或非串
 * 维持原口径（id 已可读，跳转链接置 null）。 */
function parseCreatedComment(stdout, issue) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "unknown_outcome" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "unknown_outcome" };
  if (!Number.isSafeInteger(data.id) || data.id <= 0) return { ok: false, error: "unknown_outcome" };
  const prefix = ISSUE_URL_PREFIX + issue + "#issuecomment-";
  if (typeof data.html_url === "string" && data.html_url !== "" && data.html_url.indexOf(prefix) !== 0) {
    return { ok: false, error: "unknown_outcome" };
  }
  let htmlUrl = null;
  if (typeof data.html_url === "string" && data.html_url.indexOf(prefix) === 0) htmlUrl = data.html_url;
  return { ok: true, id: data.id, htmlUrl: htmlUrl };
}

/* 评论列表 JSON（只读）→ 数组；形状不对返回 null（调用方按 bad_json 收口——读操作无副作用，
 * 坏回执是确定性失败，不涉及「可能已发生」的歧义）。 */
function parseCommentList(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return null; }
  return Array.isArray(data) ? data : null;
}

/* 单条评论回执（T072 编辑前置核对与单条核对）→ 归一快照；id 非正整数或 body 非字符串视为形状
 * 不对（返回 null，调用方按各自链路收口：只读链 bad_json、编辑 PATCH 回执 unknown_outcome）。
 * 已删除作者安全保留为 login null。 */
function parseCommentOne(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (!Number.isSafeInteger(data.id) || data.id <= 0) return null;
  if (typeof data.body !== "string") return null;
  const user = data.user;
  return {
    id: data.id,
    login: user && typeof user === "object" && !Array.isArray(user) && typeof user.login === "string" ? user.login : null,
    body: data.body,
    createdAt: typeof data.created_at === "string" ? data.created_at : null,
    updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
  };
}

/* 退出码 0 的 stdout → Reaction 创建结果（T051）；id 不可读（坏 JSON/非对象/非正整数）一律
 * unknown_outcome，理由同 parseCreated：gh 退出 0 说明 POST 大概率已被受理，不能当确定性失败
 * 诱导页面重发（服务端对同一用户同一 content 幂等，但纪律仍按未知结果处理）。
 * R2-A：html_url 存在但仓库前缀不符（含改名后的新名回执）→ 待确认；缺失/非串置 null（原口径）。
 * html_url 若存在须以本仓库 https 前缀开头，否则置 null（不可信回执不定跳转）。 */
function parseCreatedReaction(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return { ok: false, error: "unknown_outcome" }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "unknown_outcome" };
  if (!Number.isSafeInteger(data.id) || data.id <= 0) return { ok: false, error: "unknown_outcome" };
  if (typeof data.html_url === "string" && data.html_url !== "" && data.html_url.indexOf(ISSUE_URL_PREFIX) !== 0) {
    return { ok: false, error: "unknown_outcome" };
  }
  let htmlUrl = null;
  if (typeof data.html_url === "string" && data.html_url.indexOf(ISSUE_URL_PREFIX) === 0) htmlUrl = data.html_url;
  return { ok: true, id: data.id, htmlUrl: htmlUrl };
}

/* Reaction 清单 JSON（只读）→ 归一数组 [{id, content, login}]；形状不对返回 null（bad_json）。
 * 逐条防御：id 非正整数或 content 不在白名单的条目丢弃；已删除作者（user 缺失/null/login 非字符串）
 * 安全保留为 login null（计数仍要算它）。 */
function parseReactionList(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch (e) { return null; }
  if (!Array.isArray(data)) return null;
  const items = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (!Number.isSafeInteger(item.id) || item.id <= 0) continue;
    if (REACTION_CONTENTS.indexOf(item.content) < 0) continue;
    const user = item.user;
    const login = user && typeof user === "object" && !Array.isArray(user) && typeof user.login === "string" && user.login !== ""
      ? user.login
      : null;
    items.push({ id: item.id, content: item.content, login: login });
  }
  return items;
}

/* 纯函数（导出）：在评论列表里挑「作者为 login 且去首尾空白后正文等于 body」的最新一条。
 * 已删除作者（user 缺失/null/login 非字符串）安全跳过；最新 = 排序键 (created_at, id) 最大，
 * created_at 缺失/非法按 0（最早）。返回 {id, html_url, created_at}（原文提取，未做信任校验）或 null；
 * html_url 的仓库前缀白名单由调用方 verifyCommentPosted 按目标帖号补齐。 */
function matchPostedComment(comments, target) {
  if (!Array.isArray(comments)) return null;
  const opts = target && typeof target === "object" && !Array.isArray(target) ? target : {};
  const login = typeof opts.login === "string" ? opts.login : "";
  const wanted = typeof opts.body === "string" ? opts.body.trim() : "";
  if (login === "" || wanted === "") return null;
  let best = null;
  let bestTime = 0;
  let bestId = -1;
  for (const item of comments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const user = item.user;
    const author = user && typeof user === "object" && !Array.isArray(user) && typeof user.login === "string" ? user.login : null;
    if (author !== login) continue;   // 已删除作者等价于不匹配，安全跳过
    const text = typeof item.body === "string" ? item.body.trim() : "";
    if (text !== wanted) continue;
    const parsed = Date.parse(item.created_at);
    const time = Number.isFinite(parsed) ? parsed : 0;
    const id = Number.isSafeInteger(item.id) ? item.id : 0;
    if (best !== null && (time < bestTime || (time === bestTime && id <= bestId))) continue;
    best = {
      id: Number.isSafeInteger(item.id) ? item.id : null,
      html_url: typeof item.html_url === "string" ? item.html_url : null,
      created_at: typeof item.created_at === "string" ? item.created_at : null,
    };
    bestTime = time;
    bestId = id;
  }
  return best;
}

/* R2-A 话题链「先查再重试」的匹配纯函数（导出，供测试对表）：在 issues 列表里挑「作者为 login 且
 * 标题匹配 wanted」的最新一条（排序键 (created_at, number) 最大，同 matchPostedComment 口径）。
 * 标题两侧同规归一（[\r\n\0] 折空格、trim）；发布链可能给标题加了「[Category] 」分类前缀
 * （formatIssueTitle，与 TOPIC_TITLE 前缀正则同款），故服务端标题剥一个「[…] 」前缀后再比。
 * 已删除作者安全跳过。返回 {number, html_url, created_at, title}（原文提取，未做信任校验）或 null；
 * html_url 的仓库前缀白名单由调用方 verifyTopicPosted 补齐。 */
function normalizeTitleKey(raw) {
  return typeof raw === "string" ? raw.replace(/[\r\n\0]+/g, " ").trim() : "";
}
function matchPostedTopic(issues, target) {
  if (!Array.isArray(issues)) return null;
  const opts = target && typeof target === "object" && !Array.isArray(target) ? target : {};
  const login = typeof opts.login === "string" ? opts.login : "";
  const wanted = normalizeTitleKey(opts.title);
  if (login === "" || wanted === "") return null;
  let best = null;
  let bestTime = 0;
  let bestId = -1;
  for (const item of issues) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const user = item.user;
    const author = user && typeof user === "object" && !Array.isArray(user) && typeof user.login === "string" ? user.login : null;
    if (author !== login) continue;   // 已删除作者等价于不匹配，安全跳过
    const title = normalizeTitleKey(item.title);
    /* 恰等（用户自带前缀或发的是仅标题）或剥一个「[…] 」前缀后恰等（服务端 formatIssueTitle 加的前缀）。 */
    if (title !== wanted && title.replace(/^\[[^\]\r\n]{1,24}\]\s*/, "") !== wanted) continue;
    const parsed = Date.parse(item.created_at);
    const time = Number.isFinite(parsed) ? parsed : 0;
    const id = Number.isSafeInteger(item.number) ? item.number : 0;
    if (best !== null && (time < bestTime || (time === bestTime && id <= bestId))) continue;
    best = {
      number: Number.isSafeInteger(item.number) ? item.number : null,
      html_url: typeof item.html_url === "string" ? item.html_url : null,
      created_at: typeof item.created_at === "string" ? item.created_at : null,
      title: typeof item.title === "string" ? item.title : null,
    };
    bestTime = time;
    bestId = id;
  }
  return best;
}

/* options = { auth, bearer?, execFile?, log?, now?, timeoutMs?, tmpDir? }，全部可注入（测试用假 execFile）。
 * auth 必带 status()（community-auth 的实例）；连接态与身份只读 auth.status() 快照，本模块不拉起 gh。
 * bearer（T061，可选）：每次调用时求值的函数，返回与 execFile 同回调契约的 Bearer 执行器
 * （community-oauth 的 bearerExecFactory 产物）或 null——有 OAuth 记录的请求走 https 直连，
 * 不再拉起 gh；null／未注入时走原 gh 执行器，行为逐字节不变。
 * now 供先查再重试的 since 窗口判定（可注入假时钟）。 */
function createCommunityWriter(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const auth = opts.auth;
  if (!auth || typeof auth.status !== "function") throw new TypeError("community-write: auth 必须提供且带 status()");
  if (opts.bearer !== undefined && typeof opts.bearer !== "function") throw new TypeError("community-write: bearer 必须是函数");
  if (opts.execFile !== undefined && typeof opts.execFile !== "function") throw new TypeError("community-write: execFile 必须是函数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-write: log 必须是函数");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-write: now 必须是函数");
  if (opts.timeoutMs !== undefined && (typeof opts.timeoutMs !== "number" || !(opts.timeoutMs > 0))) throw new TypeError("community-write: timeoutMs 必须是正数");
  if (opts.tmpDir !== undefined && (typeof opts.tmpDir !== "string" || opts.tmpDir === "")) throw new TypeError("community-write: tmpDir 必须是非空字符串");
  const execFile = typeof opts.execFile === "function" ? opts.execFile : require("node:child_process").execFile;
  /* gh 可执行文件解析（community-auth 的 resolveGh，绝对路径或 null；缺席的旧注入面回字面量 gh）。
   * 解析器契约自身不抛，这里再兜一层：注入面异常也绝不打断写入链。 */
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
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES;
  const tmpBase = typeof opts.tmpDir === "string" && opts.tmpDir !== "" ? opts.tmpDir : os.tmpdir();

  let inFlightType = null;   // 在途防重复：null | "topic" | "comment" | "pr"（B-A）| "reaction" 等（共用同一闸）

  /* 日志只有错误码与编号；title/body、stderr 原文与 issue 的草稿内容绝不进日志。 */
  function logLine(message) {
    try { log("community-write " + message); } catch (e) { /* 注入的日志不能打断请求链 */ }
  }

  function failure(code, draft) {
    logLine(code);
    /* draft 仅在调用方带入时带回（话题/评论失败带回草稿；Reaction 无草稿可恢复，失败形状不含 draft 键）。 */
    return draft === undefined ? { ok: false, error: code } : { ok: false, error: code, draft: draft };
  }

  /* 模块内唯一的子进程执行点（静态守卫钉死恰一处）：字面量命令 gh ＋调用方拼好的参数数组
   * （动态段只有经校验的整数 issue 与临时文件路径），选项只含 timeout/maxBuffer/windowsHide/encoding。
   * T061：有 OAuth 记录时 bearerProvider 返回 Bearer 执行器（同回调契约的 https 直连，零子进程），
   * 否则回落到字面量 gh 的 execFile——两条路径共用同一组参数数组与同一套分类/解析（handle）。
   * payload 非 null：先 mkdtemp 随机目录写 0600 请求体文件、路径追加到 args 尾部（--input 的值），
   * 无论成败都在 finally 语义里整目录删除（Bearer 执行器在回调前读走文件内容）；payload 为 null：
   * 只读请求，无临时文件。响应内容一律交 handle 分类/解析（stderr 原文只在 handle 内消费后丢弃）；
   * 进程启动前同步抛出（进程必未启动）按 syncFail 收口为确定性失败。 */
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
          { timeout: timeoutMs, maxBuffer: maxBufferBytes, windowsHide: true, encoding: "utf8" },
          (error, stdout, stderr) => {
            finish(handle(error, stdout, stderr));
          });
      } catch (e) {
        finish(syncFail());
      }
    });
  }

  /* 在途闸的收尾：成功/失败（含兜底 rejection，ghExec 全路径不 reject）都清闸后原样返回结果。 */
  function settleGate(pending, draft) {
    return pending.then(
      (result) => { inFlightType = null; return result; },
      (e) => { inFlightType = null; return failure("write_failed", draft); }
    );
  }

  /* 创建话题（T047；T070 口径对齐参考）。校验顺序：在途 → confirmed → 连接态 → 敏感串（A3/C06，
   * confirmed/连接之后、长度校验之前，标题与正文都查，命中回 sensitive）→ category 枚举 →
   * title 控制字符 → body 类型 → 长度（标题 3..200、仅标题路径即正文为空时 2..200；正文为空或
   * 3..15000、无 NUL）。发布时经 formatIssueTitle 给标题加分类前缀（已带「[…]」不重复、截 200），
   * 请求体与成功回执都带最终标题（回执另带 category）。在途防重复优先于一切。
   * body 可缺省（按空串），出现但非字符串即 invalid_input；draft 恒为字符串形态。 */
  function createTopic(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const title = typeof req.title === "string" ? req.title : "";
    const bodyGiven = req.body;
    const body = typeof bodyGiven === "string" ? bodyGiven : "";
    const draft = { title: title, body: body };
    if (inFlightType !== null) return Promise.resolve(failure("busy", draft));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input", draft));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected", draft));
    if (hasSensitiveLeakText(title, bodyGiven)) return Promise.resolve(failure("sensitive", draft));
    if (req.category !== undefined && TOPIC_CATEGORIES.indexOf(req.category) < 0) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    if (bodyGiven !== undefined && typeof bodyGiven !== "string") {
      return Promise.resolve(failure("invalid_input", draft));
    }
    const trimmedTitle = title.trim();
    if (CONTROL_CHARS.test(trimmedTitle)) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    const trimmedBody = body.trim();
    const titleFloor = trimmedBody.length === 0 ? TOPIC_TITLE_MINIMAL_MIN : TOPIC_TITLE_MIN;
    if (trimmedTitle.length < titleFloor || trimmedTitle.length > TOPIC_TITLE_MAX) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    if (trimmedBody.length !== 0 && (trimmedBody.length < TOPIC_BODY_MIN || trimmedBody.length > TOPIC_BODY_MAX)) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    if (body.indexOf("\u0000") >= 0) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    const titleCheck = formatIssueTitle(trimmedTitle, req.category, titleFloor);
    if (!titleCheck.ok) return Promise.resolve(failure("invalid_input", draft));
    inFlightType = "topic";
    return settleGate(ghExec(
      ["api", REPO_ISSUES_ARG, "-X", "POST", "--input"],
      { name: "issue.json", data: { title: titleCheck.title, body: body } },
      () => failure("write_failed", draft),
      (error, stdout, stderr) => {
        if (error) return failure(classifyExit(error, stderr), draft);
        const parsed = parseCreated(String(stdout == null ? "" : stdout));
        if (parsed.ok) {
          logLine("ok number=" + parsed.number);
          return { ok: true, number: parsed.number, html_url: parsed.htmlUrl, title: titleCheck.title, category: titleCheck.category };
        }
        return failure(parsed.error, draft);
      }), draft);
  }

  /* 发表评论（T048）。校验顺序：在途 → confirmed → 连接态 → issue → 敏感串（A3/C06：连接/
   * confirmed 之后、长度校验之前；弹幕链同此闸）→ body 长度。
   * 目标编号与用户手势绑定：请求体只含 { body }，issue（经校验的 1..2147483647 整数）只出现在
   * URL 路径段，是 args 里唯一的动态内容；正文只经 0600 临时文件（提交形态为去首尾空白后的正文）。
   * draft 恒含 { issue, body }：body 非字符串归一空串（页面可直接回填编辑器），失败路径不做 trim
   * 原样带回；issue 原样带回（校验失败时页面能看到原始输入）。 */
  function createComment(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const rawBody = typeof req.body === "string" ? req.body : "";
    const draft = { issue: req.issue, body: rawBody };
    if (inFlightType !== null) return Promise.resolve(failure("busy", draft));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input", draft));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected", draft));
    if (!Number.isInteger(req.issue) || req.issue < 1 || req.issue > ISSUE_MAX) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    if (hasSensitiveLeakText(rawBody)) return Promise.resolve(failure("sensitive", draft));
    const trimmedBody = rawBody.trim();
    if (trimmedBody.length < 1 || trimmedBody.length > COMMENT_BODY_MAX || trimmedBody.indexOf("\u0000") >= 0) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    inFlightType = "comment";
    return settleGate(ghExec(
      ["api", REPO_ISSUES_ARG + "/" + req.issue + "/comments", "-X", "POST", "--input"],
      { name: "comment.json", data: { body: trimmedBody } },
      () => failure("write_failed", draft),
      (error, stdout, stderr) => {
        if (error) return failure(classifyCommentExit(error, stderr), draft);
        const parsed = parseCreatedComment(String(stdout == null ? "" : stdout), req.issue);
        if (parsed.ok) {
          logLine("ok number=" + req.issue);
          return { ok: true, id: parsed.id, number: req.issue, html_url: parsed.htmlUrl, body: trimmedBody };
        }
        return failure(parsed.error, draft);
      }), draft);
  }

  /* ---------- 提交 PR（B-A，2026-12-29 参考对齐 submitCommunityPr）----------
   * 校验顺序：在途 → confirmed → 连接态 → 标题（[\r\n\0] 折空格、trim、3..200）→ head → base →
   * 正文（trim 后 3..15000、无 NUL）→ 敏感串（第二道，标题/head/base/正文都查）→ 检查单（正文已有
   * 清单项原样；否则追加 ## Checklist 三条，checklistConfirmed !== false 勾 [x] 否则 [ ]，追加后
   * 长度上限放宽 20000）。请求体 {title, head, base, body} 只经 0600 临时文件（--input），
   * 标题与正文绝不进命令行参数；与话题／评论／Reaction 共用同一把在途闸（inFlightType="pr"）。
   * 422（PR 已存在等校验失败）不直接定性：再发一笔只读核对（GET /pulls?head=<head>&state=open），
   * 命中同 head 开放 PR → {ok:false, error:"write_failed", reason:"exists", existingNumber,
   * existingUrl}（URL 由常量＋正整数拼装，绝不取 API 回包字段）；未命中或核对失败 → write_failed。
   * 超时 kill／退出 0 回执不可读 → unknown_outcome（写可能已发生，页面先刷新确认，绝不自动重发）。
   * 成功 {ok:true, number, html_url|null, title}（html_url 仅在恰为常量拼装的 …/pull/<n> 时给出）。 */
  function createPr(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const title = typeof req.title === "string" ? req.title : "";
    const body = typeof req.body === "string" ? req.body : "";
    if (inFlightType !== null) return Promise.resolve(failure("busy"));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input"));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected"));
    const titleCheck = formatPrTitle(title);
    if (!titleCheck.ok) return Promise.resolve(failure("invalid_input"));
    const headCheck = validatePrHeadSpec(req.head);
    if (!headCheck.ok) return Promise.resolve(failure("invalid_input"));
    const baseCheck = validatePrBaseSpec(req.base);
    if (!baseCheck.ok) return Promise.resolve(failure("invalid_input"));
    const trimmedBody = body.trim();
    if (trimmedBody.length < PR_BODY_MIN || trimmedBody.length > PR_BODY_MAX || body.indexOf("\u0000") >= 0) {
      return Promise.resolve(failure("invalid_input"));
    }
    if (hasSensitiveLeakText(titleCheck.title, headCheck.head, baseCheck.base, trimmedBody)) {
      return Promise.resolve(failure("sensitive"));
    }
    const finalBody = ensurePrChecklistInBody(trimmedBody, req.checklistConfirmed !== false);
    if (finalBody.length > PR_BODY_WITH_CHECKLIST_MAX) return Promise.resolve(failure("invalid_input"));
    inFlightType = "pr";
    const pending = ghExec(
      ["api", REPO_PULLS_ARG, "-X", "POST", "--input"],
      { name: "pr.json", data: { title: titleCheck.title, head: headCheck.head, base: baseCheck.base, body: finalBody } },
      () => failure("write_failed"),
      (error, stdout, stderr) => {
        if (error) {
          const code = classifyPrExit(error, stderr);
          return code === "validation_422" ? null : failure(code);   // null → 只读核对 exists
        }
        const parsed = parseCreatedPr(String(stdout == null ? "" : stdout));
        if (parsed.ok) {
          logLine("ok number=" + parsed.number);
          return { ok: true, number: parsed.number, html_url: parsed.htmlUrl, title: titleCheck.title };
        }
        return failure(parsed.error);
      })
      .then((verdict) => {
        if (verdict !== null) return verdict;
        return ghExec(
          ["api", REPO_PULLS_ARG + "?head=" + encodeURIComponent(headCheck.head) + "&state=open&per_page=1"],
          null,
          () => failure("write_failed"),
          (error, stdout, stderr) => {
            if (error) return failure(classifyReadExit(error, stderr));
            const list = parseCommentList(String(stdout == null ? "" : stdout));   // JSON → 数组|null（复用只读解析）
            const hit = list !== null && list.length > 0 && list[0] && typeof list[0] === "object" &&
              !Array.isArray(list[0]) && Number.isSafeInteger(list[0].number) && list[0].number > 0
              ? list[0]
              : null;
            if (hit !== null) {
              logLine("exists number=" + hit.number);
              return { ok: false, error: "write_failed", reason: "exists", existingNumber: hit.number, existingUrl: PR_URL_PREFIX + hit.number };
            }
            return failure("write_failed");
          });
      });
    return settleGate(pending, undefined);
  }

  /* ---------- 本人评论管理（T072）：单条核对 / 编辑 / 删除 ----------
   * 与话题／评论／Reaction 共用同一把在途闸（inFlightType="comment_edit"/"comment_delete"，
   * 同一时刻仍只允许一笔写入在途）。服务端权限优先：页面误判身份时 403/404 一律按失败返回，
   * 绝不按成功收尾。编辑的并发冲突由提交前的一次只读前置核对拦下（快照不一致 → conflict，
   * 不发 PATCH、不覆盖他人改动）；正文仍只经 0600 临时文件、绝不进 argv。 */

  /* 目标评论的当前服务端快照（只读）。404 → {ok:true, exists:false}（评论已不在——供 unknown_outcome
   * 后「先查再重试」判定成败）；其余失败结构化（读可安全重试，无 unknown_outcome）。 */
  function readComment(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (!Number.isSafeInteger(req.commentId) || req.commentId < 1) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    return ghExec(["api", REPO_COMMENTS_ARG + "/" + req.commentId], null,
      () => { logLine("read_failed"); return { ok: false, error: "read_failed" }; },
      (error, stdout, stderr) => {
        if (error) {
          const s = String(stderr == null ? "" : stderr).toLowerCase();
          if (typeof error.code === "number" && STDERR_NOT_FOUND.test(s)) {
            logLine("lookup comment=" + req.commentId + " gone");
            return { ok: true, exists: false };
          }
          const code = classifyReadExit(error, stderr);
          logLine(code);
          return { ok: false, error: code };
        }
        const comment = parseCommentOne(String(stdout == null ? "" : stdout));
        if (comment === null) {
          logLine("bad_json");
          return { ok: false, error: "bad_json" };
        }
        logLine("lookup comment=" + comment.id);
        return { ok: true, exists: true, comment: comment };
      });
  }

  /* 编辑本人评论（T072）。校验顺序（与评论链同款骨架）：在途 → confirmed → 连接态 → 敏感串
   * （A3/C06：连接/confirmed 之后、长度校验之前）→ commentId → body → 前置核对快照
   * （expectedBody／expectedUpdatedAt 至少其一，否则 invalid_input——绝不跳过并发核对直接覆盖）。
   * 提交前先 GET 一次当前评论：读失败按确定性失败返回（不覆盖）；404 → not_found；
   * 与快照不一致 → conflict（零 PATCH）。核对通过才 PATCH；成功回执必须就是被编辑的那条
   * （id 逐字相等）且带可读 updated_at，否则按 unknown_outcome（gh 退出 0 说明 PATCH 大概率已生效）。
   * draft 恒为 {commentId, body}（失败原样带回，页面据此恢复编辑器）。 */
  function editComment(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const rawBody = typeof req.body === "string" ? req.body : "";
    const draft = { commentId: req.commentId, body: rawBody };
    if (inFlightType !== null) return Promise.resolve(failure("busy", draft));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input", draft));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected", draft));
    if (hasSensitiveLeakText(rawBody)) return Promise.resolve(failure("sensitive", draft));
    if (!Number.isSafeInteger(req.commentId) || req.commentId < 1) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    const trimmedBody = rawBody.trim();
    if (trimmedBody.length < 1 || trimmedBody.length > COMMENT_BODY_MAX || trimmedBody.indexOf("\u0000") >= 0) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    const expectedBody = typeof req.expectedBody === "string" ? req.expectedBody.trim() : null;
    const expectedUpdatedAt = typeof req.expectedUpdatedAt === "string" ? req.expectedUpdatedAt : null;
    if (expectedBody === null && expectedUpdatedAt === null) {
      return Promise.resolve(failure("invalid_input", draft));
    }
    inFlightType = "comment_edit";
    /* 前置核对（同一在途窗内的只读 GET）→ verdict 非 null 即已收口，null 继续发 PATCH。 */
    const pending = ghExec(["api", REPO_COMMENTS_ARG + "/" + req.commentId], null,
      () => failure("write_failed", draft),
      (error, stdout, stderr) => {
        if (error) {
          const s = String(stderr == null ? "" : stderr).toLowerCase();
          if (typeof error.code === "number" && STDERR_NOT_FOUND.test(s)) return failure("not_found", draft);
          return failure(classifyReadExit(error, stderr), draft);
        }
        const current = parseCommentOne(String(stdout == null ? "" : stdout));
        if (current === null) return failure("bad_json", draft);
        if (expectedBody !== null && current.body.trim() !== expectedBody) return failure("conflict", draft);
        if (expectedUpdatedAt !== null && current.updatedAt !== expectedUpdatedAt) return failure("conflict", draft);
        return null;
      })
      .then((verdict) => {
        if (verdict !== null) return verdict;
        return ghExec(
          ["api", REPO_COMMENTS_ARG + "/" + req.commentId, "-X", "PATCH", "--input"],
          { name: "comment-edit.json", data: { body: trimmedBody } },
          () => failure("write_failed", draft),
          (error, stdout, stderr) => {
            if (error) return failure(classifyManageExit(error, stderr), draft);
            let data;
            try { data = JSON.parse(String(stdout == null ? "" : stdout)); } catch (e) { data = null; }
            if (!data || typeof data !== "object" || Array.isArray(data)
              || data.id !== req.commentId
              || typeof data.updated_at !== "string" || data.updated_at === "") {
              return failure("unknown_outcome", draft);
            }
            logLine("ok comment=" + req.commentId);
            return { ok: true, id: data.id, commentId: req.commentId, body: trimmedBody, updatedAt: data.updated_at };
          });
      });
    return settleGate(pending, draft);
  }

  /* 删除本人评论（T072）。DELETE 无请求体；gh 对 204 回空 stdout → {ok:true, removed:true}；
   * 404（评论已不在）按幂等收口为 {ok:true, removed:false, error:"not_found"}（与撤销 Reaction 同款：
   * 已不存在即已删除，不算失败）。其余映射走 classifyManageExit（超时 kill／maxBuffer →
   * unknown_outcome，删除可能已发生，页面必须先查再重试，绝不盲重发 DELETE）。 */
  function deleteComment(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (inFlightType !== null) return Promise.resolve(failure("busy"));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input"));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected"));
    if (!Number.isSafeInteger(req.commentId) || req.commentId < 1) {
      return Promise.resolve(failure("invalid_input"));
    }
    inFlightType = "comment_delete";
    return settleGate(ghExec(
      ["api", REPO_COMMENTS_ARG + "/" + req.commentId, "-X", "DELETE"],
      null,
      () => failure("write_failed"),
      (error, stdout, stderr) => {
        if (error) {
          const s = String(stderr == null ? "" : stderr).toLowerCase();
          if (typeof error.code === "number" && STDERR_NOT_FOUND.test(s)) {
            logLine("delete comment=" + req.commentId + " not_found");
            return { ok: true, removed: false, error: "not_found" };
          }
          return failure(classifyManageExit(error, stderr));
        }
        logLine("delete comment=" + req.commentId);
        return { ok: true, removed: true };
      }), undefined);
  }

  /* 先查再重试（T048，只读）：在目标帖的评论里按「当前已连接身份的 login ＋去首尾空白正文相等」
   * 核对草稿是否已发出。只读请求不占写入闸；读取失败一律结构化错误，页面据此只允许「稍后再查」，
   * 绝不能在未知结果下直接重发。
   * 校验顺序：连接态（含身份存在，匹配需要 login）→ issue → body → since。
   * since：必须为 Date 可解析的时间串，且落在 [now-24h, now] 窗口内（now 可注入）；
   * 查询串统一规格化为 toISOString()（URL 安全），由本模块拼进 GET 路径——args 里的动态段
   * 仍然只有经校验的整数 issue 与规格化时间戳。 */
  function verifyCommentPosted(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const snap = auth.status();
    if (snap.state !== "connected" || !snap.identity) {
      return Promise.resolve({ ok: false, error: "not_connected" });
    }
    if (!Number.isInteger(req.issue) || req.issue < 1 || req.issue > ISSUE_MAX) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const wanted = typeof req.body === "string" ? req.body.trim() : "";
    if (wanted.length < 1 || wanted.length > COMMENT_BODY_MAX || wanted.indexOf("\u0000") >= 0) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const nowMs = now();
    const sinceMs = typeof req.since === "string" ? Date.parse(req.since) : NaN;
    if (!Number.isFinite(sinceMs) || sinceMs > nowMs || sinceMs < nowMs - SINCE_WINDOW_MS) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const login = snap.identity.login;
    const args = ["api", REPO_ISSUES_ARG + "/" + req.issue + "/comments?since=" + new Date(sinceMs).toISOString() + "&per_page=100"];
    return ghExec(args, null,
      () => { logLine("read_failed"); return { ok: false, error: "read_failed" }; },
      (error, stdout, stderr) => {
        if (error) {
          const code = classifyReadExit(error, stderr);
          logLine(code);
          return { ok: false, error: code };
        }
        const list = parseCommentList(String(stdout == null ? "" : stdout));
        if (list === null) {
          logLine("bad_json");
          return { ok: false, error: "bad_json" };
        }
        const hit = matchPostedComment(list, { login: login, body: wanted });
        if (hit === null) {
          logLine("verify_ok issue=" + req.issue + " posted=false");
          return { ok: true, posted: false, scanned: list.length };
        }
        /* html_url 二次白名单：必须指向本仓库目标帖的评论锚点，否则置 null（不可信回执不定跳转）。 */
        let htmlUrl = null;
        const prefix = ISSUE_URL_PREFIX + req.issue + "#issuecomment-";
        if (typeof hit.html_url === "string" && hit.html_url.indexOf(prefix) === 0) htmlUrl = hit.html_url;
        logLine("verify_ok issue=" + req.issue + " posted=true");
        return { ok: true, posted: true, comment: { id: hit.id, html_url: htmlUrl, created_at: hit.created_at } };
      });
  }

  /* 话题链「先查再重试」（R2-A，只读）：unknown_outcome（写入超时 kill／回执不可读／响应变名核对
   * 不一致）后，按「当前已连接身份的 login＋标题（含分类前缀剥离）」在最近 issues 里核对草稿话题
   * 是否已发出。读操作无副作用、可安全重试，绝不自动重发话题——结果只驱动页面的「待确认」浮层
   * （posted → 确认成功；posted:false → 用户自行决定是否重新发布；读取失败 → 稍后再查）。
   * 校验顺序：连接态（含身份存在，匹配需要 login）→ title → since。
   * since：必须为 Date 可解析的时间串，且落在 [now-24h, now] 窗口内（now 可注入）；查询串统一规格化
   * 为 toISOString()（URL 安全），由本模块拼进 GET 路径——args 里的动态段仍然只有规格化时间戳
   * （列表端点按 since 过滤 updated_at，新建话题的 updated==created 必落窗内）。 */
  function verifyTopicPosted(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const snap = auth.status();
    if (snap.state !== "connected" || !snap.identity) {
      return Promise.resolve({ ok: false, error: "not_connected" });
    }
    const wanted = normalizeTitleKey(req.title);
    if (wanted.length < 1 || wanted.length > TOPIC_TITLE_MAX || wanted.indexOf("\u0000") >= 0) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const nowMs = now();
    const sinceMs = typeof req.since === "string" ? Date.parse(req.since) : NaN;
    if (!Number.isFinite(sinceMs) || sinceMs > nowMs || sinceMs < nowMs - SINCE_WINDOW_MS) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const login = snap.identity.login;
    const args = ["api", REPO_ISSUES_ARG + "?state=all&sort=created&direction=desc&per_page=100&since=" + new Date(sinceMs).toISOString()];
    return ghExec(args, null,
      () => { logLine("read_failed"); return { ok: false, error: "read_failed" }; },
      (error, stdout, stderr) => {
        if (error) {
          const code = classifyReadExit(error, stderr);
          logLine(code);
          return { ok: false, error: code };
        }
        const list = parseCommentList(String(stdout == null ? "" : stdout));
        if (list === null) {
          logLine("bad_json");
          return { ok: false, error: "bad_json" };
        }
        const hit = matchPostedTopic(list, { login: login, title: wanted });
        if (hit === null) {
          logLine("verify_topic_ok posted=false");
          return { ok: true, posted: false, scanned: list.length };
        }
        /* html_url 二次白名单（R2-A 双名）：必须指向本仓库 issues 路径前缀（旧名或改名后的新名，
         * 改名后读回列表的 html_url 反映新名），否则置 null（不可信回执不定跳转）。 */
        let htmlUrl = null;
        if (typeof hit.html_url === "string" &&
          (hit.html_url.indexOf(ISSUE_URL_PREFIX) === 0 || hit.html_url.indexOf(ISSUE_URL_PREFIX_ALT) === 0)) {
          htmlUrl = hit.html_url;
        }
        logLine("verify_topic_ok posted=true number=" + hit.number);
        return { ok: true, posted: true, topic: { number: hit.number, html_url: htmlUrl, created_at: hit.created_at, title: hit.title } };
      });
  }

  /* 添加 Reaction（T051）。校验顺序（任务卡钉死）：在途 → confirmed → 连接态 → 目标（issue／commentId
   * 恰有其一且为正整数，两者都给或都不给一律 invalid_input）→ content 白名单。content 是八种枚举
   * 之一（非用户自由文本），经 -f content=<枚举> 进命令行参数是安全的；请求体不经临时文件。
   * 与话题／评论共用同一把在途闸（inFlightType="reaction"）；失败映射沿用话题链（classifyExit，
   * 超时 kill 与退出 0 但回执不可读都按 unknown_outcome——回应可能已建立，页面须先刷新确认，
   * 不自动重试）。Reaction 无草稿可恢复，失败形状不含 draft 键。 */
  function addReaction(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (inFlightType !== null) return Promise.resolve(failure("busy"));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input"));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected"));
    const issueGiven = req.issue !== undefined;
    const commentGiven = req.commentId !== undefined;
    if (issueGiven === commentGiven) return Promise.resolve(failure("invalid_input"));
    if (issueGiven && (!Number.isSafeInteger(req.issue) || req.issue < 1 || req.issue > ISSUE_MAX)) {
      return Promise.resolve(failure("invalid_input"));
    }
    if (commentGiven && (!Number.isSafeInteger(req.commentId) || req.commentId < 1)) {
      return Promise.resolve(failure("invalid_input"));
    }
    if (REACTION_CONTENTS.indexOf(req.content) < 0) return Promise.resolve(failure("invalid_input"));
    const target = issueGiven
      ? REPO_ISSUES_ARG + "/" + req.issue + "/reactions"
      : REPO_ISSUES_ARG + "/comments/" + req.commentId + "/reactions";
    inFlightType = "reaction";
    return settleGate(ghExec(
      ["api", target, "-X", "POST", "-f", "content=" + req.content],
      null,
      () => failure("write_failed"),
      (error, stdout, stderr) => {
        if (error) return failure(classifyExit(error, stderr));
        const parsed = parseCreatedReaction(String(stdout == null ? "" : stdout));
        if (parsed.ok) {
          logLine("ok reaction=" + parsed.id);
          return { ok: true, reaction: { id: parsed.id, content: req.content, html_url: parsed.htmlUrl } };
        }
        return failure(parsed.error);
      }), undefined);
  }

  /* 撤销 Reaction（T051）。DELETE 无请求体；gh 对 204 回空 stdout → {ok:true, removed:true}；
   * 404（gh 文案带 Not Found／HTTP 404）按幂等收口为 {ok:true, removed:false, error:"not_found"}——
   * 已不存在即已撤销，不算失败（重复撤销/未知结果后的补撤销都安全）。其余映射同 addReaction
   * （classifyExit：超时 kill → unknown_outcome，删除可能已发生）。共用同一把在途闸。 */
  function removeReaction(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (inFlightType !== null) return Promise.resolve(failure("busy"));
    if (req.confirmed !== true) return Promise.resolve(failure("invalid_input"));
    if (auth.status().state !== "connected") return Promise.resolve(failure("not_connected"));
    if (!Number.isSafeInteger(req.reactionId) || req.reactionId < 1) {
      return Promise.resolve(failure("invalid_input"));
    }
    inFlightType = "reaction";
    return settleGate(ghExec(
      ["api", REPO_ARG + "/reactions/" + req.reactionId, "-X", "DELETE"],
      null,
      () => failure("write_failed"),
      (error, stdout, stderr) => {
        if (error) {
          const s = String(stderr == null ? "" : stderr).toLowerCase();
          if (typeof error.code === "number" && STDERR_NOT_FOUND.test(s)) {
            logLine("remove reaction=" + req.reactionId + " not_found");
            return { ok: true, removed: false, error: "not_found" };
          }
          return failure(classifyExit(error, stderr));
        }
        logLine("remove reaction=" + req.reactionId);
        return { ok: true, removed: true };
      }), undefined);
  }

  /* Reaction 清单（T051，只读）：不占写入闸、不需要 confirmed（页面用它初始化计数与「我是否已点」；
   * mine 的判定由页面按 community_status 给的当前 login 比对 items[].login，本模块不裁剪「我的」）。
   * 归一为 [{id, content, login}]（白名单外 content／非正整数 id 的条目丢弃、已删除作者 login null）。
   * 读链失败映射沿用 classifyReadExit（读可安全重试：超时按 timeout、无 unknown_outcome；坏回执 bad_json）。 */
  function listReactions(input) {
    const req = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const issueGiven = req.issue !== undefined;
    const commentGiven = req.commentId !== undefined;
    if (issueGiven === commentGiven) return Promise.resolve({ ok: false, error: "invalid_input" });
    if (issueGiven && (!Number.isSafeInteger(req.issue) || req.issue < 1 || req.issue > ISSUE_MAX)) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    if (commentGiven && (!Number.isSafeInteger(req.commentId) || req.commentId < 1)) {
      return Promise.resolve({ ok: false, error: "invalid_input" });
    }
    const target = issueGiven
      ? REPO_ISSUES_ARG + "/" + req.issue + "/reactions?per_page=100"
      : REPO_ISSUES_ARG + "/comments/" + req.commentId + "/reactions?per_page=100";
    return ghExec(["api", target], null,
      () => { logLine("read_failed"); return { ok: false, error: "read_failed" }; },
      (error, stdout, stderr) => {
        if (error) {
          const code = classifyReadExit(error, stderr);
          logLine(code);
          return { ok: false, error: code };
        }
        const items = parseReactionList(String(stdout == null ? "" : stdout));
        if (items === null) {
          logLine("bad_json");
          return { ok: false, error: "bad_json" };
        }
        logLine("list reactions n=" + items.length);
        return { ok: true, items: items };
      });
  }

  /* 浅快照：改返回值不影响内部。inFlightType 是普通可枚举字段（T052 卫生恢复，
   * 深比较／展开拷贝均安全）。 */
  function status() {
    return { inFlight: inFlightType !== null, inFlightType: inFlightType };
  }

  return { createTopic, createComment, createPr, verifyCommentPosted, verifyTopicPosted, readComment, editComment, deleteComment, addReaction, removeReaction, listReactions, status };
}

/* ---------- T050 草稿存储（createDraftStore）----------
 * 草稿是用户未公开内容（specs/community.md §6/§9）：只落 <dataPath>/community/drafts/<identityKey>/<key>.json，
 * 文件 0600；写入用 wx 临时文件＋rename 原子替换。identityKey／key 都是白名单正则，其它一律
 * invalid_input（防路径注入），用户文本（title/body）绝不进路径、绝不进日志（日志只有身份键、
 * 键名与错误码；身份键是公开信息）。身份隔离是硬边界：每个操作只触碰自己身份目录，load 永不
 * 回退别的身份；坏文件／目录缺失按「无草稿」处理不抛。删除只有两条路：显式 remove/clear 与
 * 「去空白后都为空」的空草稿保存（等价删除）；没有自动过期清理（删除可控，community.md §6）。
 * 容量：每身份最多 maxDrafts（缺省 20）份、总字节 maxBytes（缺省 1MB），超出按 savedAt 丢最旧，
 * 刚保存的这份永不逐出。identityKey 取自 auth.cacheKey()（"guest"／"user:<login>"），key 取自
 * 页面帖键（"new"／"issue:<正整数>"）。T052 卫生：身份目录名不直接用 identityKey——冒号在
 * Windows NTFS 是数据流分隔符，"user:<login>" 建不出目录；目录名一律编码为 "guest"／
 * "user_<login>"（编码只在本模块内做常量变换，编码结果再过收紧后的白名单）。auth.cacheKey()
 * 的值与缓存命名空间（cache.json 的 JSON 键）不受影响；功能从未部署过，无旧目录需迁移。
 * 顶层零副作用零定时器零子进程；全部方法返回 Promise、
 * 不抛异常（IO 失败结构化 write_failed／read_failed）。 */
const DRAFT_IDENTITY_RE = /^(guest|user:[A-Za-z0-9-]{1,39})$/;
const DRAFT_DIR_RE = /^(guest|user_[A-Za-z0-9-]{1,39})$/;   // 目录名白名单（无冒号无路径分隔符）
const DRAFT_KEY_RE = /^(new|issue:[1-9][0-9]{0,9})$/;
/* T059 卫生：草稿文件名同样不含冒号——帖键 "issue:<n>" 落盘时编码为 "issue_<n>.json"（API 键不变，
 * 编码只在本模块内做常量变换，文件名再过收紧白名单；功能从未部署过，无旧文件需迁移）。 */
const DRAFT_FILE_RE = /^(new|issue_[1-9][0-9]{0,9})$/;
function draftFileName(key) { return String(key).replace(":", "_") + ".json"; }
function draftKeyOfFileName(name) {
  if (typeof name !== "string" || name.length <= 5 || name.slice(-5) !== ".json") return null;
  const stem = name.slice(0, -5);
  return DRAFT_FILE_RE.test(stem) ? stem.replace("_", ":") : null;
}
const DRAFT_MAX_DEFAULT = 20;
const DRAFT_BYTES_DEFAULT = 1024 * 1024;
const DRAFT_TITLE_MAX = TITLE_MAX;   // 与写入服务同规格：去空白 ≤256、无控制字符（空标题合法＝纯正文草稿）
const DRAFT_BODY_MAX = BODY_MAX;     // ≤65536 且无 NUL
const DRAFT_TMP_TRIES = 3;

function createDraftStore(options) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  if (typeof opts.dataPath !== "string" || opts.dataPath === "") throw new TypeError("community-write: dataPath 必须是非空字符串");
  if (opts.fs !== undefined && (!opts.fs || typeof opts.fs !== "object")) throw new TypeError("community-write: fs 必须是对象");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-write: now 必须是函数");
  if (opts.maxDrafts !== undefined && (!Number.isSafeInteger(opts.maxDrafts) || opts.maxDrafts < 1)) throw new TypeError("community-write: maxDrafts 必须是正整数");
  if (opts.maxBytes !== undefined && (!Number.isSafeInteger(opts.maxBytes) || opts.maxBytes < 1)) throw new TypeError("community-write: maxBytes 必须是正整数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-write: log 必须是函数");
  const fsp = opts.fs && typeof opts.fs === "object" ? opts.fs : fs;
  const now = typeof opts.now === "function" ? opts.now : Date.now;
  const maxDrafts = Number.isSafeInteger(opts.maxDrafts) ? opts.maxDrafts : DRAFT_MAX_DEFAULT;
  const maxBytes = Number.isSafeInteger(opts.maxBytes) ? opts.maxBytes : DRAFT_BYTES_DEFAULT;
  const log = typeof opts.log === "function" ? opts.log : function () {};

  function logLine(message) {
    try { log("community-draft " + message); } catch (e) { /* 注入的日志不能打断调用链 */ }
  }

  /* 身份键 → 目录名（T052 卫生）：guest 原样；user:<login> 编码为 user_<login>。调用方已先过
   * DRAFT_IDENTITY_RE，编码结果必落白名单；此处再断言一次，防线被绕过时宁炸不写错目录。 */
  function draftDirName(identityKey) {
    const name = identityKey === "guest" ? "guest" : "user_" + identityKey.slice("user:".length);
    if (!DRAFT_DIR_RE.test(name)) throw new Error("community-write: 身份目录名编码越界");
    return name;
  }
  function draftDir(identityKey) { return path.join(opts.dataPath, "community", "drafts", draftDirName(identityKey)); }
  function draftFile(identityKey, key) { return path.join(draftDir(identityKey), draftFileName(key)); }
  function validPair(identityKey, key) { return DRAFT_IDENTITY_RE.test(identityKey) && DRAFT_KEY_RE.test(key); }

  /* 目录里现存的合法草稿键：只认 <白名单key>.json；临时文件与外来文件一律不数不碰。
   * 目录不存在抛 ENOENT，由调用方按空清单收口。 */
  function existingKeys(identityKey) {
    return fsp.readdirSync(draftDir(identityKey))
      .map(draftKeyOfFileName)
      .filter((key) => key !== null && DRAFT_KEY_RE.test(key));
  }

  /* 读单份草稿：缺失／坏 JSON／形状不对 → null（不抛）。身份目录由路径决定，永不回退别的身份。 */
  function readDraft(identityKey, key) {
    let raw;
    try { raw = fsp.readFileSync(draftFile(identityKey, key), "utf8"); } catch (e) { return null; }
    let data;
    try { data = JSON.parse(raw); } catch (e) { return null; }
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (typeof data.title !== "string" || typeof data.body !== "string") return null;
    if (typeof data.savedAt !== "number" || !Number.isFinite(data.savedAt)) return null;
    return { title: data.title, body: data.body, savedAt: data.savedAt };
  }

  /* 0600＋wx 独占创建＋rename 的原子写；临时名只含白名单 key、时钟与尝试序号，无任何用户文本。 */
  function writeAtomic(file, text) {
    const dir = path.dirname(file);
    const base = path.basename(file);
    let lastError = null;
    for (let attempt = 0; attempt < DRAFT_TMP_TRIES; attempt += 1) {
      const tmp = path.join(dir, "." + base + "." + String(now()) + "." + String(attempt) + ".tmp");
      try {
        fsp.writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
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

  /* 容量收口：只在本身份目录内逐出，按 savedAt 从最旧开始；刚保存的这份（keepKey）永不逐出，
   * 也绝不清空到 0 份——只剩它时允许暂时超限（单份草稿远小于缺省字节上限）。 */
  function evictOverflow(identityKey, keepKey) {
    let entries = existingKeys(identityKey).map((key) => {
      const draft = readDraft(identityKey, key);
      let size = 0;
      try { size = fsp.statSync(draftFile(identityKey, key)).size; } catch (e) { size = 0; }
      return { key: key, savedAt: draft ? draft.savedAt : 0, size: size };
    });
    let total = entries.reduce((sum, item) => sum + item.size, 0);
    for (;;) {
      if (entries.length <= maxDrafts && total <= maxBytes) break;
      entries.sort((a, b) => (a.savedAt - b.savedAt) || (a.key < b.key ? -1 : 1));
      const victim = entries.length > 1 && entries[0].key === keepKey ? entries[1] : entries[0];
      if (!victim || victim.key === keepKey) break;
      try { fsp.unlinkSync(draftFile(identityKey, victim.key)); } catch (e) { break; }
      total -= victim.size;
      entries = entries.filter((item) => item.key !== victim.key);
      logLine("evict " + identityKey + " " + victim.key);
    }
  }

  function failInput() {
    logLine("invalid_input");
    return Promise.resolve({ ok: false, error: "invalid_input" });
  }

  /* 保存：校验同写入服务；标题保留原文不去空白（页面恢复要原样回显）；正文原样。
   * 「去空白后都为空」等价删除，回 {ok:true, removed}；其余成功回 {ok:true, savedAt}。 */
  function save(identityKey, key, draft) {
    const req = draft && typeof draft === "object" && !Array.isArray(draft) ? draft : {};
    if (!validPair(identityKey, key) || typeof req.title !== "string" || typeof req.body !== "string") return failInput();
    const title = req.title;
    const body = req.body;
    const trimmedTitle = title.trim();
    if (trimmedTitle.length > DRAFT_TITLE_MAX || CONTROL_CHARS.test(trimmedTitle)) return failInput();
    if (body.length > DRAFT_BODY_MAX || body.indexOf("\u0000") >= 0) return failInput();
    if (trimmedTitle === "" && body.trim() === "") {
      return remove(identityKey, key).then((removed) => ({ ok: true, removed: removed.removed === true }));
    }
    const record = { v: 1, key: key, title: title, body: body, savedAt: now() };
    try {
      fsp.mkdirSync(draftDir(identityKey), { recursive: true });
      writeAtomic(draftFile(identityKey, key), JSON.stringify(record));
    } catch (e) {
      logLine("write_failed");
      return Promise.resolve({ ok: false, error: "write_failed" });
    }
    logLine("save " + identityKey + " " + key);
    try { evictOverflow(identityKey, key); } catch (e) { /* 逐出失败不影响已完成的保存 */ }
    return Promise.resolve({ ok: true, savedAt: record.savedAt });
  }

  /* 读取：{ok:true, draft:null|{title,body,savedAt}}；非法身份/键 → invalid_input。 */
  function load(identityKey, key) {
    if (!validPair(identityKey, key)) return failInput();
    return Promise.resolve({ ok: true, draft: readDraft(identityKey, key) });
  }

  /* 清单：本身份目录下的合法键，按 savedAt 从旧到新（同时刻按键名，注入同时钟下仍确定）。 */
  function list(identityKey) {
    if (!DRAFT_IDENTITY_RE.test(identityKey)) return failInput();
    let keys;
    try {
      keys = existingKeys(identityKey);
    } catch (e) {
      if (e && e.code === "ENOENT") keys = [];
      else { logLine("read_failed"); return Promise.resolve({ ok: false, error: "read_failed" }); }
    }
    const tagged = keys.map((key) => {
      const draft = readDraft(identityKey, key);
      return { key: key, savedAt: draft ? draft.savedAt : 0 };
    });
    tagged.sort((a, b) => (a.savedAt - b.savedAt) || (a.key < b.key ? -1 : 1));
    return Promise.resolve({ ok: true, keys: tagged.map((item) => item.key) });
  }

  /* 删除可控：只有显式 remove（或空草稿保存）才删；没有自动过期清理。没删到（本来没有）回 removed:false。 */
  function remove(identityKey, key) {
    if (!validPair(identityKey, key)) return failInput();
    try {
      fsp.unlinkSync(draftFile(identityKey, key));
    } catch (e) {
      if (e && e.code === "ENOENT") return Promise.resolve({ ok: true, removed: false });
      logLine("write_failed");
      return Promise.resolve({ ok: false, error: "write_failed" });
    }
    logLine("remove " + identityKey + " " + key);
    return Promise.resolve({ ok: true, removed: true });
  }

  /* 清空本身份全部草稿（只碰白名单键的 .json），回删除份数。 */
  function clear(identityKey) {
    if (!DRAFT_IDENTITY_RE.test(identityKey)) return failInput();
    let keys;
    try {
      keys = existingKeys(identityKey);
    } catch (e) {
      if (e && e.code === "ENOENT") keys = [];
      else { logLine("read_failed"); return Promise.resolve({ ok: false, error: "read_failed" }); }
    }
    let removed = 0;
    for (const key of keys) {
      try { fsp.unlinkSync(draftFile(identityKey, key)); removed += 1; } catch (e) { /* 单个失败继续 */ }
    }
    if (removed > 0) logLine("clear " + identityKey + " n=" + String(removed));
    return Promise.resolve({ ok: true, removed: removed });
  }

  return { save: save, load: load, list: list, remove: remove, clear: clear };
}

/* 导出面（T052 卫生恢复为普通可枚举属性）：Object.keys(module.exports) 恰为
 * ["CONSTANTS", "createCommunityWriter", "createDraftStore", "ensurePrChecklistInBody", "formatIssueTitle",
 *  "formatPrTitle", "hasSensitiveLeakText", "matchPostedComment", "validatePrBaseSpec", "validatePrHeadSpec"]；
 * 草稿工具的注册与接线归主控（community-bridge-contract.md §6.1 增补面，T020 落地）。
 * T070/A3（2026-12-29）：hasSensitiveLeakText／formatIssueTitle 导出供测试与工具层对表；
 * B-A（2026-12-29）：PR 校验纯函数四件（formatPrTitle／validatePrHeadSpec／validatePrBaseSpec／
 * ensurePrChecklistInBody）导出供测试与工具层对表；
 * CONSTANTS 冻结导出发布口径与分类枚举（不内联魔法数）。 */
const WRITE_CONSTANTS = Object.freeze({
  topicTitleMin: TOPIC_TITLE_MIN,
  topicTitleMinimalMin: TOPIC_TITLE_MINIMAL_MIN,
  topicTitleMax: TOPIC_TITLE_MAX,
  topicBodyMin: TOPIC_BODY_MIN,
  topicBodyMax: TOPIC_BODY_MAX,
  commentBodyMax: COMMENT_BODY_MAX,
  categories: TOPIC_CATEGORIES,
  prTitleMin: PR_TITLE_MIN,
  prTitleMax: PR_TITLE_MAX,
  prHeadMax: PR_HEAD_MAX,
  prBaseMax: PR_BASE_MAX,
  prBodyMin: PR_BODY_MIN,
  prBodyMax: PR_BODY_MAX,
  prBodyWithChecklistMax: PR_BODY_WITH_CHECKLIST_MAX,
  checklistLines: PR_DEFAULT_CHECKLIST_LINES,
});
module.exports = {
  createCommunityWriter,
  matchPostedComment,
  matchPostedTopic,
  createDraftStore,
  hasSensitiveLeakText,
  formatIssueTitle,
  formatPrTitle,
  validatePrHeadSpec,
  validatePrBaseSpec,
  ensurePrChecklistInBody,
  CONSTANTS: WRITE_CONSTANTS,
};
