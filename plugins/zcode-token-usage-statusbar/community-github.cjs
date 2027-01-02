"use strict";
/* 社区讨论 · GitHub 只读客户端（T031 基座 + T032 Issue 分页 + T033 PR 状态 + T034 评论分页 + T035 话题详情
 * + T037 限流与错误 + T038 去重与取消；specs/community.md §7/§8/§9，specs/community-bridge-contract.md §6）。
 * T037：createRateGate 读/写分开令牌桶（读 30 次/分钟突发 10、写 10 次/分钟），403/429 按服务端
 * 重试窗口进入 limited 态（x-ratelimit-reset → retry-after（秒或 HTTP 日期）→ 缺省 60 秒），
 * network/5xx 指数退避（1s、2s、4s…上限 60s，只记 retryAt，零定时器），成功清零；
 * classifyFailure 区分 offline/limited/permission/server/client/not_found/bad_json 七类
 * （附 keepCache/retryable/文案键）；formatReset 把恢复时刻格式化为 zh/en 文案（可选时区偏移）。
 * T038：createRequestPool 同键共享在途请求（后来者挂同一 Promise，settle 清键、失败不缓存）；
 * createGeneration 代次令牌（切帖 next()，迟到的旧代结果被丢弃为 {ok:false,error:"cancelled"}，
 * 客户端读方法 request/listIssues/listComments/getTopic 接受可选 generation 守卫）；createReadScope
 * 实例读会话（track/subscribe/dispose——关闭实例注销引用并取消无订阅在途请求，有订阅者不取消）。
 * 本地拒绝结果补 gateState（limited/budget/offline/backoff），离线退避的本地拒绝由 classifyFailure
 * 与缓存文案层按 gateState 映射为 offline（error 字段保持 rate_limited 的 T037 冻结口径）。
 * 限流是「下一次允许请求的时刻」供调用方判断，本模块绝不自起定时器轮询（specs/community.md §10）；
 * 读写分开限流：本客户端全部为读路径（写走 community-write.cjs），只消耗 "read" 预算。
 * rateGate 为可选注入（opts.rateGate），不注入时限流旁路、行为与 T031–T035 完全一致。
 * 固定仓库与固定 API 源：仓库不是参数，调用方只能给端点白名单成员、正整数帖号和白名单查询键；
 * 任何字段都不接受 URL、路径片段、空白或控制字符，命中一律 invalid_input 且不发请求。
 * 结构：createGithubClient(options) 组合「输入校验 + 路径构造 + 策略（重定向/大小/状态码/限流头）」，
 * options.transport 注入传输（缺省 createDefaultTransport 走 Node 原生 https）；
 * 测试与上层服务（T032–T038）一律注入假 transport，杜绝真实网络。
 * 重定向策略两层同规：缺省 transport 内部逐跳校验目标必须仍是固定 API 源（最多 4 跳），
 * 客户端对 transport 返回的 3xx 再按同一策略收口——单跳 transport 也能安全使用，跨源一律
 * redirect_rejected 且不再发请求，凭据因此绝不会发往任何其它主机。
 * 凭据：token 只经 tokenGetter() 惰性读取、只进请求头，不进日志、错误对象或返回值；
 * tokenGetter 可回字符串或 Promise（每笔请求前 await 取值，取不到＝匿名）；带令牌的请求收
 * 401 时经 opts.onTokenRejected 钩子通知一次（调用方清掉缓存的 gh 令牌），后续请求回匿名。
 * 顶层零副作用零定时器：网络模块在首次创建缺省 transport 时才加载。 */

const API_ORIGIN = "https://api.github.com";
const REPO_OWNER = "ByteRax";
const REPO_NAME = "zcode-token-usage-statusbar";
/* R2 改名工程 A 阶段（2027-01-01）：仓库将由 ByteRax/zcode-token-usage-statusbar 原地改名
 * ByteRax/RaxBox（owner 与仓库 ID 不变）。改名后 GitHub API 响应里的网页／API URL 与
 * base.repo.full_name 反映当前名（新名），而本模块读端点仍用旧名常量（写端点同理，由
 * community-write.cjs 固定）——只读解析（响应归一的 URL 与仓库全名白名单）同时精确接受两个
 * 名字：owner 逐字符等于 ByteRax、name 逐字符二选一、大小写敏感（与既有 indexOf 前缀比对一致）。
 * 「写方向」的链接拼装（REPO_WEB_PREFIX／topicLinks／pullEntryLinks 等）不改，仍用当前旧名常量；
 * B 阶段由主控统一翻转 REPO_NAME 并删除本双名兼容（翻转清单见 A06 报告）。 */
const REPO_NAME_ALT = "RaxBox";
const REPO_WEB_PREFIX_ALT = "https://github.com/" + REPO_OWNER + "/" + REPO_NAME_ALT + "/";
const REPO_SLUG_MAIN = REPO_OWNER + "/" + REPO_NAME;
const REPO_SLUG_ALT = REPO_OWNER + "/" + REPO_NAME_ALT;
/* 仓库全名必须恰为双名之一（严格相等，大小写敏感；相似 owner／其他大小写一律 false）。 */
function repoSlugMatches(fullName) {
  return fullName === REPO_SLUG_MAIN || fullName === REPO_SLUG_ALT;
}
/* URL 是否以双名网页前缀之一开头（响应归一白名单用；链接拼装仍只用 REPO_WEB_PREFIX 主名）。 */
function hasRepoWebPrefix(url) {
  return typeof url === "string" &&
    (url.indexOf(REPO_WEB_PREFIX) === 0 || url.indexOf(REPO_WEB_PREFIX_ALT) === 0);
}
const API_VERSION = "2022-11-28";
const USER_AGENT = "zcode-token-usage-statusbar-community";
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;   /* 规格 §8：文本上限 10MB，超出即截断中止 */
const MAX_REDIRECTS = 4;

const ENDPOINTS = Object.freeze(["issues", "issue", "comments", "pulls", "pull"]);
/* 需要帖号的端点；issues/pulls 是列表端点，带 number 一律拒绝（严格对象无多余键）。
 * T034 追加 issueComments/pullComments 两个评论端点名（既有五个端点与路径原样不动）；
 * T071 追加 pullReviews（PR 评审列表端点，路径 /pulls/<n>/reviews，只读）。 */
const ENDPOINTS_WITH_NUMBER = Object.freeze(["issue", "pull", "comments", "issueComments", "pullComments", "pullReviews"]);
/* 查询键白名单与序列化顺序（路径逐字符确定）。 */
const QUERY_ORDER = Object.freeze(["state", "sort", "direction", "page", "per_page", "since"]);
const STATE_VALUES = Object.freeze(["all", "open", "closed"]);
const SORT_VALUES = Object.freeze(["updated", "created", "comments"]);
const DIRECTION_VALUES = Object.freeze(["asc", "desc"]);
const PER_PAGE_VALUES = Object.freeze([25, 50, 100]);
const SINCE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const REDIRECT_STATUSES = Object.freeze([301, 302, 303, 307, 308]);
const REPO_BASE = "/repos/" + REPO_OWNER + "/" + REPO_NAME;
/* request() 输入对象的键白名单（严格对象无多余键）；T038 追加可选 generation（代次守卫）。 */
const INPUT_KEYS = Object.freeze({ endpoint: true, number: true, query: true, etag: true, generation: true });
/* B-A（2026-12-29）：追加可选 since（全仓索引增量同步的条件参数；格式与拒绝口径由 request 的
 * SINCE_RE 白名单统一把关，非法零请求）。 */
const LIST_ISSUE_KEYS = Object.freeze({ state: true, sort: true, direction: true, page: true, perPage: true, since: true, generation: true, etag: true });
/* B-A：全仓索引 pulls 车道输入键白名单（严格对象无多余键）。 */
const LIST_PULL_KEYS = Object.freeze({ page: true, perPage: true, generation: true, etag: true });
/* T034 评论分页输入键白名单（严格对象无多余键）；kind 无缺省，由调用方按 T033 的 kind 给 "issue"|"pull"。 */
const LIST_COMMENT_KEYS = Object.freeze({ issue: true, page: true, perPage: true, includeReview: true, kind: true, generation: true });
const LOCATE_COMMENT_KEYS = Object.freeze({ issue: true, commentId: true, kind: true, maxPages: true });
const LAST_ANCHOR_KEYS = Object.freeze({ issue: true, kind: true, maxPages: true });
const COMMENT_KINDS = Object.freeze(["issue", "pull"]);
/* T035 话题详情输入键白名单（严格对象无多余键）；commentsPage 透传给 listComments 的 page。 */
const TOPIC_KEYS = Object.freeze({ issue: true, withComments: true, commentsPage: true, includeReview: true, generation: true });
/* transport 拒绝时允许透传给调用方的错误码；其余一律归 network。 */
const TRANSPORT_ERROR_CODES = Object.freeze({ timeout: true, response_too_large: true, redirect_rejected: true });

/* T032 Issue 分页常量（specs/community-bridge-contract.md §6、specs/community.md §8）。 */
const DEFAULT_PER_PAGE = 50;             /* listIssues 缺省每页条数（契约 perPage ∈ {25,50,100}） */
const MAX_PAGE = 500;                    /* 契约：community_list 的 page 为 positiveInt≤500 */
const MAX_SUMMARY_ITEMS = 2000;          /* 规格 §8：摘要累计上限 2000，超出丢弃并标 truncated */
const MAX_TITLE_LENGTH = 1024;           /* 摘要标题长度上限（UTF-16 码元） */
const LINK_RELS = Object.freeze(["next", "last", "prev", "first"]);

/* T033 PR 状态常量（specs/community.md §8「详情 30」：enrichPullStates 单批按需查详情上限）。 */
const MAX_PULL_LOOKUPS = 30;

/* T034 评论分页常量（specs/community.md §8「评论分页…每帖评论缓存 200」）。
 * 评论端点名追加进请求白名单：T031 的 ENDPOINTS（经 CONSTANTS.endpoints 暴露）保持五项原样，
 * 完整请求白名单 = endpoints + commentEndpoints 共 7 项、两两不同。 */
const MAX_COMMENT_ITEMS = 200;           /* 规格 §8：每帖评论缓存 200，超出丢弃并标 truncated */
const MAX_COMMENT_BODY_LENGTH = 20000;   /* 评论正文截断上限（UTF-16 码元），超出标 bodyTruncated */
const MAX_LOCATE_PAGES = 10;             /* locateComment / lastCommentAnchor 缺省扫描页上限 */
const COMMENT_ENDPOINTS = Object.freeze(["issueComments", "pullComments"]);
/* 评论端点名 → 路径前缀段：issueComments → /issues/<n>/comments，pullComments → /pulls/<n>/comments。 */
const COMMENT_ENDPOINT_PATHS = Object.freeze({ issueComments: "issues", pullComments: "pulls" });

/* T071 PR 入口端点与输入（specs/community.md §7「PR 入口」）：pullReviews 是第三个端点族
 * （既有五个端点与 commentEndpoints 原样不动，冻结断言不破）；getPullEntry 输入严格键
 * {issue, generation?}，每次调用至多两笔请求（GET /pulls/<n>＋GET /pulls/<n>/reviews?per_page=100）。 */
const PULL_ENTRY_ENDPOINTS = Object.freeze(["pullReviews"]);
const PULL_REVIEW_PAGE = 100;            /* 评审摘要单页固定 per_page=100（PR 入口每次打开一页） */
const PULL_ENTRY_KEYS = Object.freeze({ issue: true, generation: true });

/* T035 话题详情常量（specs/community.md §8「详情 30、文本 10MB」与详情归一上限）。
 * 标题截断复用 T032 的 MAX_TITLE_LENGTH（摘要与详情同规 1024）。 */
const MAX_TOPIC_BODY_LENGTH = 65536;     /* 话题正文截断上限（UTF-16 码元），超出截断并标 bodyTruncated，原文长度存 bodyLength */
const MAX_TOPIC_LABELS = 20;             /* 标签个数上限，超出截断 */
const MAX_LABEL_LENGTH = 64;             /* 单个标签长度上限（UTF-16 码元），超出截断 */

/* T037 限流与退避常量（specs/community-bridge-contract.md §6：读 30 次/分钟突发 10、写 10 次/分钟；
 * specs/community.md §8：按服务端重试窗口处理 403/429、指数退避；上报文案键见 FAILURE_TEXTS）。 */
const RATE_READ_PER_MINUTE = 30;         /* 读预算：每分钟 30 次 */
const RATE_WRITE_PER_MINUTE = 10;        /* 写预算：每分钟 10 次（本客户端不消耗，供 gate 直接使用） */
/* 读桶容量（突发 10）。参考项目读链没有本地自限流（直连 GitHub＋ETag，只在服务端 403/429 才亮限流）；
 * 我们保留桶是为游客共享出口 IP 的匿名额度（60 次/小时）兜底，但突发 5 连打开一个 PR 的扇出
 * （详情＋issue 评论＋review 评论＋表情＋PR 入口 ≤6 笔）都装不下，会自己把读打成「请求受限」
 * （2026-12-28 用户裁决对齐参考：突发 10，本地拒绝只许兜底、不许挡住正常浏览）。 */
const RATE_BURST = 10;                   /* 读桶容量（突发 10）；写桶容量即写预算全量 */
const RATE_MINUTE_MS = 60000;            /* 预算窗口：1 分钟（令牌按 60000/perMinute 间隔滴灌） */
const BACKOFF_BASE_MS = 1000;            /* 退避基数 1s：1s、2s、4s… */
const BACKOFF_MAX_MS = 60000;            /* 退避上限 60s */
const LIMITED_DEFAULT_MS = 60000;        /* 403/429 无任何重试头时的缺省等待 60s */

/* ---------------------------------------------------------------- T041 搜索端点常量 */

/* 搜索预算独立成桶（specs/community-bridge-contract.md §6.2「搜索客户端契约」）：/search/issues
 * 匿名配额约 10 次/分钟——容量＝配额全量 10（无突发），滴灌 6000ms/个。RATE_CONSTANTS 被冻结
 * 测试 deepEqual（读/写口径一字不改），搜索速率单独成表 SEARCH_RATE 暴露；读/写桶的既有
 * 行为与断言一字不变。 */
const SEARCH_PER_MINUTE = 10;
const SEARCH_RATE = Object.freeze({
  perMinute: SEARCH_PER_MINUTE,
  capacity: SEARCH_PER_MINUTE,
  intervalMs: RATE_MINUTE_MS / SEARCH_PER_MINUTE,   /* 6000ms/个 */
});
/* FIX-009：搜索类型车道 kind∈all|issue|pr（严格枚举，缺省 all＝话题与 PR 都搜，不附加任何
 * 类型限定符——修复此前默认硬拼 is:issue 导致全仓搜索永远搜不到 PR）。 */
const SEARCH_KEYS = Object.freeze({ q: true, state: true, page: true, perPage: true, kind: true, generation: true });
const SEARCH_KIND_VALUES = Object.freeze(["all", "issue", "pr"]);
const SEARCH_PATH = "/search/issues";
const SEARCH_MAX_PAGE = 10;              /* 契约 §6.2：搜索 page 为 positiveInt≤10 */
const SEARCH_MAX_QUERY_LENGTH = 256;     /* 契约 §6.2：q 去空白后 1..256 */
const SEARCH_REPO_QUALIFIER = "repo:" + REPO_OWNER + "/" + REPO_NAME;
/* 覆盖仓库尝试的唯一定义点：搜索接口对多个 repo: 限定符取并集，会越过固定仓库——含该限定符
 *（行首或空白后，不区分大小写）的输入一律 invalid_input 零请求。页面侧用同一正则做本地预检。 */
const SEARCH_REPO_QUALIFIER_RE = /(^|\s)repo:/i;

/* ---------------------------------------------------------------- T064 我的参与常量 */

/* 「我的参与」三类（specs/community.md §7 卡面 T064；community_participation 工具）：
 * created→author:、commented→commenter:、mentioned→mentions:。q 只由固定仓库限定符＋
 * 服务端身份（gh 登录名）拼装，调用方给不了任何自由文本——login 也按不可信输入做字符集校验
 * （与 community-auth 的 LOGIN_PATTERN 同规：GitHub 服务端字符集），不合格一律 invalid_input 零请求。 */
const PARTICIPATION_KINDS = Object.freeze(["created", "commented", "mentioned"]);
const PARTICIPATION_QUALIFIERS = Object.freeze({ created: "author:", commented: "commenter:", mentioned: "mentions:" });
const PARTICIPATION_KEYS = Object.freeze({ kind: true, login: true, state: true, page: true, perPage: true, generation: true });
const PARTICIPATION_LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;

/* ---------------------------------------------------------------- 分段计数常量（SPEC2 §5） */

/* 分段计数（community_counts）：4 笔 /search/issues（q 只由常量拼装：repo:<固定仓库>
 * type:<issue|pr> [is:open]，page=1&per_page=1）读响应体的 total_count 当总数。
 * 2026-12-28 真机定案（改法原因）：原先读仓库 issues／pulls 列表端点的 Link: rel="last" 页码——
 * GitHub 的 issues 列表端点在结果集大时只给 rel="next"（游标 after=…）、不给 last，「末页页码＝
 * 总数」回落成回包长度 1（真机筛选条显示「全部 1／话题 0」）；搜索端点的 total_count 四段准确。
 * 路径只由下面四条常量拼装（逐字白名单），走 search 预算桶（镜像 /search/issues 的独立限额，
 * 与全仓搜索、我的参与共用）；公开 request() 白名单不放宽。搜索索引有秒级延迟：刚建的帖子
 * 可能几秒后才计入，刷新一次即准。 */
function countsSearchPath(qualifier) {
  return SEARCH_PATH + "?q=" + encodeURIComponent(SEARCH_REPO_QUALIFIER + " " + qualifier) + "&page=1&per_page=1";
}
const COUNTS_LEG_PATHS = Object.freeze({
  issuesAll: countsSearchPath("type:issue"),
  issuesOpen: countsSearchPath("type:issue is:open"),
  prsAll: countsSearchPath("type:pr"),
  prsOpen: countsSearchPath("type:pr is:open"),
});
const COUNTS_LEG_ORDER = Object.freeze(["issuesAll", "issuesOpen", "prsAll", "prsOpen"]);
const COUNTS_KEYS = Object.freeze({ generation: true });

/* 冻结常量：供调用方与测试对表（不内联魔法数）。 */
const RATE_CONSTANTS = Object.freeze({
  readPerMinute: RATE_READ_PER_MINUTE,
  writePerMinute: RATE_WRITE_PER_MINUTE,
  burst: RATE_BURST,
  minuteMs: RATE_MINUTE_MS,
  backoffBaseMs: BACKOFF_BASE_MS,
  backoffMaxMs: BACKOFF_MAX_MS,
  limitedDefaultMs: LIMITED_DEFAULT_MS,
});

/* 七类失败的用户文案键（classifyFailure 的 textKey 只给键，串在此处，zh/en 两套）。 */
const FAILURE_TEXTS = Object.freeze({
  offline: Object.freeze({ zh: "网络不可用，稍后重试", en: "network unavailable, try again later" }),
  limited: Object.freeze({ zh: "已限流，请稍后再试", en: "rate limited, try again later" }),
  permission: Object.freeze({ zh: "无访问权限，请检查登录状态", en: "no access permission, check your login" }),
  server: Object.freeze({ zh: "服务端错误，稍后重试", en: "server error, try again later" }),
  client: Object.freeze({ zh: "请求未通过校验", en: "request rejected" }),
  not_found: Object.freeze({ zh: "内容不存在或已删除", en: "not found" }),
  bad_json: Object.freeze({ zh: "响应格式错误", en: "malformed response" }),
});

const CONSTANTS = Object.freeze({
  apiOrigin: API_ORIGIN,
  repoOwner: REPO_OWNER,
  repoName: REPO_NAME,
  repoBase: REPO_BASE,
  apiVersion: API_VERSION,
  userAgent: USER_AGENT,
  defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
  maxBodyBytes: MAX_BODY_BYTES,
  maxRedirects: MAX_REDIRECTS,
  endpoints: ENDPOINTS,
  perPageValues: PER_PAGE_VALUES,
  defaultPerPage: DEFAULT_PER_PAGE,
  maxPage: MAX_PAGE,
  maxSummaryItems: MAX_SUMMARY_ITEMS,
  maxTitleLength: MAX_TITLE_LENGTH,
  maxPullLookups: MAX_PULL_LOOKUPS,
  maxCommentItems: MAX_COMMENT_ITEMS,
  maxCommentBodyLength: MAX_COMMENT_BODY_LENGTH,
  maxLocatePages: MAX_LOCATE_PAGES,
  commentEndpoints: COMMENT_ENDPOINTS,
  maxTopicBodyLength: MAX_TOPIC_BODY_LENGTH,
  maxTopicLabels: MAX_TOPIC_LABELS,
  maxLabelLength: MAX_LABEL_LENGTH,
  participationKinds: PARTICIPATION_KINDS,
});

function tagError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/* 白名单键必须查自有属性，防原型链键（如 constructor）冒充合法字段。 */
function owns(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isPositiveInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/* Node 头对象取第一个字符串值；数组或缺失都归 null。 */
function headerValue(headers, key) {
  const raw = headers ? headers[key] : undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : null;
}

function headerSeconds(headers, key) {
  const raw = headerValue(headers, key);
  return raw !== null && /^\d+$/.test(raw) ? parseInt(raw, 10) : null;
}

/* 输入拒绝（specs/community.md §8「不接受任意 URL／路径／命令」）：
 * 空串、空白、控制字符、任何形式的 URL、路径片段（..、//、\）都算脏。 */
function hasForbiddenText(value) {
  return typeof value !== "string" || value === "" || /\s/.test(value) || /[\u0000-\u001f\u007f]/.test(value) ||
    value.indexOf("http://") >= 0 || value.indexOf("https://") >= 0 || value.indexOf("//") >= 0 ||
    value.indexOf("..") >= 0 || value.indexOf("\\") >= 0;
}

/* 403 只有带服务端限流头才算限流，否则是权限问题（forbidden），两者必须区分（specs/community.md §8）。
 * C01（2026-12-29 参考对齐 meter-github-http.js）：GitHub 二级限流／反滥用常是 403 且不带任何
 * 限流头、只给正文 message（"secondary rate limit" 等）——这类响应按正文特征也归限流。 */
function looksRateLimited(headers) {
  return headerValue(headers, "x-ratelimit-remaining") === "0" ||
    headerValue(headers, "x-ratelimit-reset") !== null || headerValue(headers, "retry-after") !== null;
}

/* C01：403 正文的限流特征（正则语义照抄参考 COMMUNITY_RATE_LIMIT_PATTERN，meter-community-submit L31）。
 * 响应体只在本函数内解析消费，仅回命中与否——正文原文绝不进日志与回包。 */
const RATE_LIMIT_MESSAGE_RE = /(?:secondary\s+)?rate\s*limit|abuse\s*detection|api\s*rate\s*limit/i;
function bodyMessageHitRateLimit(body) {
  if (!Buffer.isBuffer(body)) return false;
  let data = null;
  try { data = JSON.parse(body.toString("utf8")); } catch (e) { return false; }
  return isPlainObject(data) && typeof data.message === "string" && RATE_LIMIT_MESSAGE_RE.test(data.message);
}

/* resetAt：优先 retry-after（相对秒，按注入时钟换算），其次 x-ratelimit-reset（绝对epoch秒）。 */
function computeResetAt(headers, nowMs) {
  const retryAfter = headerSeconds(headers, "retry-after");
  if (retryAfter !== null) return new Date(nowMs + retryAfter * 1000).toISOString();
  const reset = headerSeconds(headers, "x-ratelimit-reset");
  if (reset !== null) return new Date(reset * 1000).toISOString();
  return null;
}

/* 只有固定 API 源（https、该主机、默认端口、无内嵌凭据）可访问；origin 比较同时钉死协议与端口。 */
function isAllowedApiUrl(parsed) {
  return parsed.origin === API_ORIGIN && !parsed.username && !parsed.password;
}

/* 3xx 处置：最多跟 MAX_REDIRECTS 跳，目标必须解析回固定 API 源，否则 redirect_rejected。
 * 返回 { path }（同源下一跳，相对 API 源）或 { error }。 */
function planRedirect(location, hops) {
  if (hops >= MAX_REDIRECTS) return { error: "redirect_rejected" };
  if (typeof location !== "string" || location === "") return { error: "redirect_rejected" };
  let target;
  try { target = new URL(location, API_ORIGIN); } catch (e) { return { error: "redirect_rejected" }; }
  if (!isAllowedApiUrl(target)) return { error: "redirect_rejected" };
  return { path: target.pathname + target.search };
}

/* 回传给上层的响应头只取安全子集：ETag、Link、限流四元组；不透传其余原始头。 */
function publicHeaders(headers) {
  const out = { etag: headerValue(headers, "etag"), link: headerValue(headers, "link"), rateLimit: null };
  const limit = headerSeconds(headers, "x-ratelimit-limit");
  const remaining = headerSeconds(headers, "x-ratelimit-remaining");
  const reset = headerSeconds(headers, "x-ratelimit-reset");
  const used = headerSeconds(headers, "x-ratelimit-used");
  if (limit !== null || remaining !== null || reset !== null || used !== null) {
    out.rateLimit = Object.freeze({ limit: limit, remaining: remaining, reset: reset, used: used });
  }
  return out;
}

/* ---------------------------------------------------------------- T032 Issue 分页纯函数 */

/* Link 头解析（specs/community.md §8「处理 Link 头」）：
 * `<url>; rel="next", <url>; rel="last"` 逐段提取，URL 原样保留；
 * rel 支持带引号/单引号/裸值，且一个段可声明多个 rel（空格分隔，如 rel="next last"）；
 * 非 next/last/prev/first 的 rel 忽略；畸形输入（非串、空、无 <>、无 rel、空 URL）一律返回 {} 不抛。 */
function parseLinkHeader(link) {
  const out = {};
  if (typeof link !== "string" || link === "") return out;
  const segmentRe = /<([^<>]*)>([^,]*)/g;
  let match;
  while ((match = segmentRe.exec(link)) !== null) {
    const url = match[1].trim();
    if (url === "") continue;
    const relMatch = match[2].match(/(?:^|[\s;])rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/);
    if (!relMatch) continue;
    const relRaw = relMatch[1] !== undefined ? relMatch[1] : relMatch[2] !== undefined ? relMatch[2] : relMatch[3];
    if (typeof relRaw !== "string" || relRaw === "") continue;
    for (const rel of relRaw.split(/\s+/)) {
      if (LINK_RELS.indexOf(rel) >= 0 && out[rel] === undefined) out[rel] = url;
    }
  }
  return out;
}

/* 从 Link 段 URL 提取 page= 查询参数（GitHub 分页 URL 的总页数在 last 段）；
 * 无该参数或非数字 → null（调用方以 totalPages:null 表达「未完整总数」）。 */
function pageFromLinkUrl(url) {
  if (typeof url !== "string") return null;
  const match = url.match(/[?&]page=(\d+)/);
  if (!match) return null;
  const page = parseInt(match[1], 10);
  return isPositiveInt(page) && page <= MAX_PAGE ? page : null;
}

/* 分段计数的响应体 → 总数：/search/issues 的 total_count（非负安全整数）。响应不是对象、
 * total_count 缺失或非法、或 incomplete_results 为真（GitHub 明示结果不完整，总数不可靠）
 * → null，调用方按 bad_json 整体失败、不造部分计数。 */
function countsTotalFromBody(data) {
  if (!isPlainObject(data)) return null;
  if (data.incomplete_results === true) return null;
  const total = data.total_count;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

/* 列表摘要归一：只保留页面需要的字段，不透传 body（列表不带正文，正文归 T035 详情取）。
 * number 非正整数或 title 非串视为「删除记录／非法类型」返回 null（跳过）；标题截到 1024 字符。
 * SPEC2 §5：补 userAvatar（user.avatar_url 走头像白名单，非法归 null）、authorAssociation
 * （六枚举外归 "NONE"）、labelColors（对象标签且 color 过 /^[0-9a-f]{6}$/i，零额外请求）。 */
function normalizeIssueSummary(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isPositiveInt(raw.number)) return null;
  if (typeof raw.title !== "string") return null;
  const asStringOrNull = (value) => (typeof value === "string" ? value : null);
  const userRaw = isPlainObject(raw.user) ? raw.user : null;
  const labels = Array.isArray(raw.labels)
    ? raw.labels
      .map((label) => (isPlainObject(label) && typeof label.name === "string" ? label.name : null))
      .filter((name) => name !== null)
    : [];
  const pullRequest = isPlainObject(raw.pull_request)
    ? {
      merged_at: asStringOrNull(raw.pull_request.merged_at),
      url: asStringOrNull(raw.pull_request.url),
    }
    : null;
  return {
    number: raw.number,
    title: raw.title.length > MAX_TITLE_LENGTH ? raw.title.slice(0, MAX_TITLE_LENGTH) : raw.title,
    state: asStringOrNull(raw.state),
    user: userRaw !== null && typeof userRaw.login === "string" ? userRaw.login : null,
    userAvatar: userRaw !== null ? normalizeAvatarUrl(userRaw.avatar_url) : null,
    labels: labels,
    labelColors: normalizeLabelColors(raw.labels),
    comments: typeof raw.comments === "number" && Number.isFinite(raw.comments) ? raw.comments : 0,
    created_at: asStringOrNull(raw.created_at),
    updated_at: asStringOrNull(raw.updated_at),
    closed_at: asStringOrNull(raw.closed_at),
    draft: raw.draft === true,
    pull_request: pullRequest,
    authorAssociation: normalizeAuthorAssociation(raw.author_association),
  };
}

function summaryUpdatedAtMs(item) {
  if (!isPlainObject(item) || typeof item.updated_at !== "string") return NaN;
  const time = Date.parse(item.updated_at);
  return Number.isNaN(time) ? NaN : time;
}

/* 搜索记录的仓库 slug（FIX-009 去重键前半；模块级纯函数）：只解析记录自带 repository_url
 * （形如 https://api.github.com/repos/<owner>/<name>，GitHub 搜索条目恒带）path 的末两段，
 * 任何缺失／非串／形状不符一律回空串——不发起任何请求、不猜仓库。 */
function searchRepoSlugOf(raw) {
  if (!isPlainObject(raw) || typeof raw.repository_url !== "string") return "";
  const matched = raw.repository_url.match(/\/repos\/([^/\\?#]+)\/([^/\\?#]+)\/?$/);
  return matched !== null ? matched[1] + "/" + matched[2] : "";
}

/* 页间合并（specs/community.md §8「处理页间重复」）：按 number 去重，后页同号记录覆盖前页
 * 但更新时间取较新者（打平时后页胜；后页缺有效 updated_at 时不覆盖前页的好时间——以最新快照为准）；
 * 结果按 updated_at 降序（无效时间排末尾，同刻保持首见次序）；累计超过 2000 条丢弃并标 truncated。
 * prev/next 非数组按空页处理；条目缺 number 或类型非法跳过。 */
function mergeIssuePages(prev, next) {
  const prevItems = Array.isArray(prev) ? prev : [];
  const nextItems = Array.isArray(next) ? next : [];
  const byNumber = new Map();
  let deduped = 0;
  for (const item of prevItems) {
    if (!isPlainObject(item) || !isPositiveInt(item.number) || byNumber.has(item.number)) continue;
    byNumber.set(item.number, item);
  }
  for (const item of nextItems) {
    if (!isPlainObject(item) || !isPositiveInt(item.number)) continue;
    if (!byNumber.has(item.number)) { byNumber.set(item.number, item); continue; }
    deduped += 1;
    const prevTime = summaryUpdatedAtMs(byNumber.get(item.number));
    const nextTime = summaryUpdatedAtMs(item);
    if (!Number.isNaN(nextTime) && (Number.isNaN(prevTime) || nextTime >= prevTime)) {
      byNumber.set(item.number, item);
    }
  }
  const merged = [...byNumber.values()].sort((a, b) => {
    const ta = summaryUpdatedAtMs(a);
    const tb = summaryUpdatedAtMs(b);
    return (Number.isNaN(tb) ? -Infinity : tb) - (Number.isNaN(ta) ? -Infinity : ta);
  });
  const truncated = merged.length > MAX_SUMMARY_ITEMS;
  return { items: truncated ? merged.slice(0, MAX_SUMMARY_ITEMS) : merged, deduped, truncated };
}

/* 上层便捷投影：{remaining, limit, resetAt(ISO)}；publicHeaders 无限流头时为 null。 */
function projectRateLimit(rateLimit) {
  if (!isPlainObject(rateLimit)) return null;
  return {
    remaining: typeof rateLimit.remaining === "number" ? rateLimit.remaining : null,
    limit: typeof rateLimit.limit === "number" ? rateLimit.limit : null,
    resetAt: typeof rateLimit.reset === "number" && Number.isFinite(rateLimit.reset)
      ? new Date(rateLimit.reset * 1000).toISOString()
      : null,
  };
}

/* ---------------------------------------------------------------- T033 PR 状态纯函数 */

/* PR 状态归一核心（specs/community.md §8「closed ≠ merged，缺 merged_at 时按需查详情」）。
 * 输入：state（原始串）、draft（boolean 化前的原始值）、mergedAtRaw（pull_request.merged_at 或详情顶层 merged_at）、
 * mergedAtPresent（该字段是否真实存在——列表接口常态缺失，缺失即无法判定 merged 与否）、
 * mergedBool（详情接口的 merged 布尔；列表记录没有，传 null 表示不可用）。
 * 规则（优先级从上到下）：merged_at 非空串 → merged；state open → open；state closed 且 merged_at
 * 明确为 null（字段存在）→ closed（closed 不等于 merged）；closed 且 merged_at 字段缺失 → unknown
 * 且 needsPullLookup（交 resolvePull 查详情）；其余（非法 state）→ unknown。 */
function classifyPull(state, draft, mergedAtRaw, mergedAtPresent, mergedBool) {
  const mergedAt = typeof mergedAtRaw === "string" && mergedAtRaw !== "" ? mergedAtRaw : null;
  if (mergedAt !== null || mergedBool === true) {
    return { state: "merged", merged: true, draft, mergedAt, needsPullLookup: false };
  }
  if (mergedBool === false && state === "open") {
    return { state: "open", merged: false, draft, mergedAt: null, needsPullLookup: false };
  }
  if (mergedBool === false && state === "closed") {
    return { state: "closed", merged: false, draft, mergedAt: null, needsPullLookup: false };
  }
  if (state === "open") {
    return { state: "open", merged: false, draft, mergedAt: null, needsPullLookup: false };
  }
  if (state === "closed") {
    if (mergedAtPresent && mergedAtRaw === null) {
      return { state: "closed", merged: false, draft, mergedAt: null, needsPullLookup: false };
    }
    return { state: "unknown", merged: null, draft, mergedAt: null, needsPullLookup: !mergedAtPresent };
  }
  return { state: "unknown", merged: null, draft, mergedAt, needsPullLookup: false };
}

/* Issue 记录 → PR 判定与归一状态（模块级纯函数，导出）。输入原始列表记录或归一摘要均可：
 * 带 pull_request 对象即 PR（kind:"pull"），否则 kind:"issue"；Issue 的 state 为 open/closed 原样，
 * 其它归 unknown；merged/draft/mergedAt 是 PR 专属字段，Issue 一律 null。
 * 返回 { kind, state:"open"|"closed"|"merged"|"unknown", merged:boolean|null, draft:boolean|null,
 * mergedAt:string|null, needsPullLookup:boolean }，非法输入（非对象）不抛、按 unknown Issue 收口。 */
function normalizeState(raw) {
  if (!isPlainObject(raw)) {
    return { kind: "issue", state: "unknown", merged: null, draft: null, mergedAt: null, needsPullLookup: false };
  }
  if (!isPlainObject(raw.pull_request)) {
    const state = raw.state === "open" || raw.state === "closed" ? raw.state : "unknown";
    return { kind: "issue", state, merged: null, draft: null, mergedAt: null, needsPullLookup: false };
  }
  const pull = raw.pull_request;
  const draft = raw.draft === true;
  /* merged_at 优先读 pull_request 内层（列表形态）；详情形态顶层也认（列表记录不会带顶层该字段）。 */
  const fromInner = owns(pull, "merged_at");
  const fromTop = owns(raw, "merged_at");
  const verdict = classifyPull(raw.state, draft, fromInner ? pull.merged_at : (fromTop ? raw.merged_at : undefined), fromInner || fromTop, null);
  return Object.assign({ kind: "pull" }, verdict);
}

/* PR 详情记录（GET /pulls/<n> 的 data，merged/merged_at/state/draft 在顶层）→ 同一归一形状；
 * 详情恒带 merged 布尔与 merged_at 字段，因此 closed 恒可判定（绝不 needsPullLookup）。 */
function normalizePullDetail(raw) {
  const draft = isPlainObject(raw) && raw.draft === true;
  const baseRef = isPlainObject(raw) && isPlainObject(raw.base) && typeof raw.base.ref === "string" ? raw.base.ref : null;
  const headRef = isPlainObject(raw) && isPlainObject(raw.head) && typeof raw.head.ref === "string" ? raw.head.ref : null;
  const state = isPlainObject(raw) ? raw.state : undefined;
  const mergedAtRaw = isPlainObject(raw) && owns(raw, "merged_at") ? raw.merged_at : undefined;
  const mergedBool = isPlainObject(raw) && typeof raw.merged === "boolean" ? raw.merged : null;
  const verdict = classifyPull(state, draft, mergedAtRaw, isPlainObject(raw) && owns(raw, "merged_at"), mergedBool);
  return Object.assign({ kind: "pull", baseRef, headRef }, verdict);
}

/* 把 resolvePull 查到的 PR 元数据按 number 合并进摘要列表（模块级纯函数，导出）。
 * pulls：resolvePull 成功结果（或同形状 {number,...}）数组，按 number 建 Map、同号取后见，脏条目忽略；
 * items 条目非对象／缺正整数号 → 跳过注入、原样保留在原位置并计 skipped（不丢条目）；
 * 普通帖注入 {kind:"issue", pull:null}；PR 有详情按详情覆盖、无详情按列表数据归一（查不到保持 unknown）。
 * 输出为浅拷贝新条目（不改入参）：{...item, kind, pull}，pull 为 null 或
 * { merged:boolean|null, draft:boolean|null, mergedAt:string|null, baseRef:string|null, headRef:string|null }。
 * 返回 { items, applied, skipped }；items 非数组按空列表收口、不抛。 */
function mergePullMeta(items, pulls) {
  const source = Array.isArray(items) ? items : [];
  const details = new Map();
  if (Array.isArray(pulls)) {
    for (const entry of pulls) {
      if (!isPlainObject(entry) || !isPositiveInt(entry.number)) continue;
      details.set(entry.number, entry);
    }
  }
  const out = [];
  let applied = 0;
  let skipped = 0;
  for (const item of source) {
    if (!isPlainObject(item) || !isPositiveInt(item.number)) { skipped += 1; out.push(item); continue; }
    const base = normalizeState(item);
    if (base.kind === "issue") {
      out.push(Object.assign({}, item, { kind: "issue", pull: null }));
      continue;
    }
    const detail = details.get(item.number);
    if (isPlainObject(detail)) {
      /* 详情条目是 resolvePull 成功结果（已归一形状），按字段类型守卫直读，坏字段归 null。 */
      out.push(Object.assign({}, item, {
        kind: "pull",
        pull: {
          merged: detail.merged === true ? true : detail.merged === false ? false : null,
          draft: detail.draft === true,
          mergedAt: typeof detail.mergedAt === "string" ? detail.mergedAt : null,
          baseRef: typeof detail.baseRef === "string" ? detail.baseRef : null,
          headRef: typeof detail.headRef === "string" ? detail.headRef : null,
        },
      }));
      applied += 1;
    } else {
      out.push(Object.assign({}, item, {
        kind: "pull",
        pull: { merged: base.merged, draft: base.draft, mergedAt: base.mergedAt, baseRef: null, headRef: null },
      }));
    }
  }
  return { items: out, applied, skipped };
}

/* B-A（2026-12-29）PR 列表元数据归一（模块级纯函数，导出）。raw 为 GET /pulls 列表端点的原始记录：
 * /pulls 记录本身没有 pull_request 包装字段（那是 issues 列表里的标记），直接取顶层 draft／merged／
 * merged_at 与 head.ref／base.ref。只取元数据（与 enrichPullStates 的 pull 形状同款五字段），不透传
 * body 与任何 URL；缺正整数号或非对象返回 null（调用方整条跳过）。 */
function normalizePullMetaSummary(raw) {
  if (!isPlainObject(raw) || !isPositiveInt(raw.number)) return null;
  return {
    number: raw.number,
    draft: raw.draft === true,
    merged: typeof raw.merged === "boolean" ? raw.merged : null,
    mergedAt: typeof raw.merged_at === "string" ? raw.merged_at : null,
    baseRef: isPlainObject(raw.base) && typeof raw.base.ref === "string" ? raw.base.ref : null,
    headRef: isPlainObject(raw.head) && typeof raw.head.ref === "string" ? raw.head.ref : null,
  };
}

/* ---------------------------------------------------------------- T034 评论分页纯函数 */

/* 头像白名单（specs/community.md §8 外链双重校验的同类收口）：只接受
 * https://avatars.githubusercontent.com/… 或 github.com 用户头像路径（/<login>.png，可带查询串），
 * 其余（相对路径、其它主机、空串、带空白或控制字符）一律 null。 */
const AVATAR_CDN_PREFIX = "https://avatars.githubusercontent.com/";
const AVATAR_GITHUB_RE = /^https:\/\/github\.com\/[^\s/]+\.png(?:\?\S*)?$/;

function normalizeAvatarUrl(value) {
  if (typeof value !== "string" || value === "" || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  if (value.indexOf(AVATAR_CDN_PREFIX) === 0 && value.length > AVATAR_CDN_PREFIX.length) return value;
  return AVATAR_GITHUB_RE.test(value) ? value : null;
}

/* 「作者」关联（SPEC2 §5 数据缺口 2；author_association 徽标）：GitHub 只回这六枚举，原样透出；
 * 其它值（含 null／缺失／非串）一律归 "NONE"。 */
const AUTHOR_ASSOCIATIONS = Object.freeze(["OWNER", "MEMBER", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE"]);

function normalizeAuthorAssociation(value) {
  return typeof value === "string" && AUTHOR_ASSOCIATIONS.indexOf(value) >= 0 ? value : "NONE";
}

/* 标签色表（SPEC2 §5 数据缺口 1；labelColors: { <name>: "<6 位 hex，无 #>" }）：只收对象形态标签且
 * color 匹配 /^[0-9a-f]{6}$/i；字符串标签、缺 color、坏 color 一律不进表；同名后见覆盖；
 * 原型危险键（__proto__ 等）跳过（labelColors 以普通对象字面量返回，测试按 deepEqual 对表）。 */
const LABEL_COLOR_RE = /^[0-9a-f]{6}$/i;

function isDangerousLabelKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function normalizeLabelColors(labels) {
  const out = {};
  if (!Array.isArray(labels)) return out;
  for (const label of labels) {
    if (!isPlainObject(label) || typeof label.name !== "string" || label.name === "" || isDangerousLabelKey(label.name)) continue;
    if (typeof label.color !== "string" || !LABEL_COLOR_RE.test(label.color)) continue;
    out[label.name] = label.color;
  }
  return out;
}

/* 单条评论归一（模块级纯函数，导出）。raw 为 GitHub 评论原始记录，issue 与 review 行评论同一形状收口：
 * type 由原始形态推断——带 pull_request_review_id 或非空 path 即 review 行评论（review 字段给映射），
 * 否则普通帖评论；已删除作者 user 为 null/缺失 → author/authorAvatar 双 null，绝不抛。
 * 缺正整数 id 或非对象 → null（调用方整条跳过）。body 非串按空串收口；超 20000 字符截断并标 bodyTruncated。
 * htmlUrl 只接受本仓库双名网页前缀（旧名或改名后的新名，见文件头 R2-A 说明）开头，否则 null。 */
const COMMENT_HTML_URL_PREFIX = "https://github.com/" + REPO_OWNER + "/" + REPO_NAME + "/";

function normalizeComment(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isPositiveInt(raw.id)) return null;
  const asStringOrNull = (value) => (typeof value === "string" ? value : null);
  const user = isPlainObject(raw.user) ? raw.user : null;
  const reviewId = isPositiveInt(raw.pull_request_review_id) ? raw.pull_request_review_id : null;
  const path = typeof raw.path === "string" && raw.path !== "" ? raw.path : null;
  const isReview = reviewId !== null || path !== null;
  let body = "";
  let bodyTruncated = false;
  if (typeof raw.body === "string") {
    if (raw.body.length > MAX_COMMENT_BODY_LENGTH) {
      body = raw.body.slice(0, MAX_COMMENT_BODY_LENGTH);
      bodyTruncated = true;
    } else {
      body = raw.body;
    }
  }
  return {
    id: raw.id,
    type: isReview ? "review" : "issue",
    author: user !== null && typeof user.login === "string" ? user.login : null,
    authorAvatar: user !== null ? normalizeAvatarUrl(user.avatar_url) : null,
    authorAssociation: normalizeAuthorAssociation(raw.author_association),
    body: body,
    bodyTruncated: bodyTruncated,
    createdAt: asStringOrNull(raw.created_at),
    updatedAt: asStringOrNull(raw.updated_at),
    htmlUrl: hasRepoWebPrefix(raw.html_url) ? raw.html_url : null,
    review: isReview
      ? {
        reviewId: reviewId,
        path: path,
        line: typeof raw.line === "number" && Number.isFinite(raw.line) ? raw.line : null,
        originalLine: typeof raw.original_line === "number" && Number.isFinite(raw.original_line) ? raw.original_line : null,
        inReplyToId: isPositiveInt(raw.in_reply_to_id) ? raw.in_reply_to_id : null,
      }
      : null,
  };
}

function commentCreatedAtMs(item) {
  if (!isPlainObject(item) || typeof item.createdAt !== "string") return NaN;
  const time = Date.parse(item.createdAt);
  return Number.isNaN(time) ? NaN : time;
}

/* 评论页间合并（specs/community.md §8「跨页重复…安全处理，末条可定位；每帖评论缓存 200」）：
 * 按 id 去重——后页同 id 一律覆盖（评论可能被编辑，以后页快照为准）并计 deduped；
 * 结果按 createdAt 升序稳定排序（无效/缺失时间排末尾，同刻保持首见序）；
 * 累计超过 200 条丢弃并标 truncated:true。prev/next 非数组按空页处理；条目缺 id/类型非法跳过——不抛。
 * 手动分页调用方链式 acc = mergeCommentPages(acc.items, 下一页.items)，deduped 为单次调用计数（可累加）。 */
function mergeCommentPages(prev, next) {
  const prevItems = Array.isArray(prev) ? prev : [];
  const nextItems = Array.isArray(next) ? next : [];
  const byId = new Map();
  let deduped = 0;
  for (const item of prevItems) {
    if (!isPlainObject(item) || !isPositiveInt(item.id) || byId.has(item.id)) continue;
    byId.set(item.id, item);
  }
  for (const item of nextItems) {
    if (!isPlainObject(item) || !isPositiveInt(item.id)) continue;
    if (byId.has(item.id)) {
      deduped += 1;
    }
    byId.set(item.id, item);   /* 后页同 id 覆盖（内容可能被编辑） */
  }
  const merged = [...byId.values()].sort((a, b) => {
    const ta = commentCreatedAtMs(a);
    const tb = commentCreatedAtMs(b);
    return (Number.isNaN(ta) ? Infinity : ta) - (Number.isNaN(tb) ? Infinity : tb);
  });
  const truncated = merged.length > MAX_COMMENT_ITEMS;
  return { items: truncated ? merged.slice(0, MAX_COMMENT_ITEMS) : merged, deduped: deduped, truncated: truncated };
}

/* ---------------------------------------------------------------- T035 话题详情纯函数 */

/* 本仓库网页前缀：外链与链接安全判定的唯一基准，只由常量拼出（值同 T034 的 COMMENT_HTML_URL_PREFIX）。 */
const REPO_WEB_PREFIX = "https://github.com/" + REPO_OWNER + "/" + REPO_NAME + "/";
const MAX_URL_LENGTH = 2048;             /* isRepoUrl 接受的 URL 长度上限 */

/* 话题外链（specs/community.md §8「外链一律指向本仓库…协议与目标双重校验」）：
 * 只由常量与正整数拼出，不接受调用方任何字符串；number 非正整数返回 null（结构化收口，不抛）。 */
function topicLinks(number) {
  if (!isPositiveInt(number)) return null;
  const original = REPO_WEB_PREFIX + "issues/" + number;
  return { original: original, commentsAnchor: original + "#comments" };
}

/* 本仓库 URL 安全判定（供后续原帖跳转链接白名单用，specs/community.md §8/§9「协议与目标双重校验」）：
 * 只接受 https://github.com/ByteRax/zcode-token-usage-statusbar/ 开头的 URL——前缀钉死协议（https）、
 * 主机（github.com）与仓库段，因此 userinfo（https://user@github.com/…）与他仓地址天然不匹配；
 * 另显式拒绝反斜杠（防 \evil 之类解析歧义）、空白与控制字符，长度上限 2048。其余一律 false，不抛。
 * F1（A10 复核 T035 发现，T036 修复）：拒绝点段路径穿越——原始点段（/../、/./、结尾 /..、/.）
 * 与百分号编码点（%2e 单双编码、任意大小写）一律 false；再经 WHATWG 解析复查折叠后的 pathname
 * 仍在本仓库路径内（解析器会把 ./ /../ /%2e 变体折叠成上级段，落点出仓即拒，双保险）。 */
function isRepoUrl(url) {
  if (typeof url !== "string" || url === "" || url.length > MAX_URL_LENGTH) return false;
  if (!hasRepoWebPrefix(url)) return false;   /* R2-A：双名前缀（旧名或新名），其余仓库段一律 false */
  if (url.indexOf("\\") >= 0) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
  const folded = url.toLowerCase();
  /* 前缀串本身不含点段，故对整串检查等价于对路径检查：任意原始「..」（含 /../、结尾 /..、
   * ..%2f 编码斜杠变体）与单点段（/./、结尾 /.）、百分号编码点（%2e 单双编码、任意大小写）
   * 一律 false——本白名单只面向仓内内容页链接，误伤面仅限含连续点的罕见路径（fail-closed）。 */
  if (folded.indexOf("..") >= 0) return false;
  if (folded.indexOf("/./") >= 0 || folded.slice(-2) === "/.") return false;
  if (folded.indexOf("%2e") >= 0 || folded.indexOf("%252e") >= 0) return false;
  try {
    const parsed = new URL(url);
    /* R2-A：WHATWG 复查同样认双名——折叠后 pathname 必须仍落在本仓库（旧名或新名）路径内。 */
    if (parsed.pathname.indexOf("/" + REPO_OWNER + "/" + REPO_NAME + "/") !== 0 &&
      parsed.pathname.indexOf("/" + REPO_OWNER + "/" + REPO_NAME_ALT + "/") !== 0) return false;
  } catch (error) {
    return false;
  }
  return true;
}

/* ---------------------------------------------------------------- T071 PR 入口纯函数 */

/* 比较页 ref 白名单（T071）：GitHub ref 的保守子集 [A-Za-z0-9._/-]，1..255 字符；
 * 另拒 ".."（路径穿越——比较页 URL 把 ref 原样放进路径）与以 "-"／"." 开头（CLI 选项歧义／
 * 隐藏目录段）。其余一律 false，不抛。 */
const COMPARE_REF_RE = /^[A-Za-z0-9._/-]{1,255}$/;

function compareRefOk(ref) {
  if (typeof ref !== "string" || !COMPARE_REF_RE.test(ref)) return false;
  if (ref.indexOf("..") >= 0) return false;
  return ref.charAt(0) !== "-" && ref.charAt(0) !== ".";
}

/* PR 入口元数据抽取（T071，模块级纯函数，导出）。raw 为 GET /pulls/<n> 的 data，verdict 为
 * normalizePullDetail 的归一结果（可缺省）。只取白名单数值（changed_files／additions／deletions／
 * commits）与两侧仓库全名（base.repo.full_name／head.repo.full_name）——API 回包里的任何 URL
 * 字段（html_url／diff_url／patch_url 等）一概不进结果（链接由 pullEntryLinks 用常量拼装）。
 * sameRepo＝两侧仓库全名都严格等于固定仓库；脏字段按 null 收口，不抛。 */
function pullEntryMeta(raw, verdict) {
  const src = isPlainObject(raw) ? raw : {};
  const num = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);
  const fullName = (side) => (isPlainObject(src[side]) && isPlainObject(src[side].repo) &&
    typeof src[side].repo.full_name === "string" ? src[side].repo.full_name : null);
  const baseRepo = fullName("base");
  const headRepo = fullName("head");
  /* R2-A：sameRepo 判定认双名（改名后响应里的 base.repo.full_name／head.repo.full_name 反映新名）；
   * 相似 owner 或其他大小写一律 false（跨仓降级：只给「查看变更」）。 */
  return {
    state: verdict && typeof verdict.state === "string" ? verdict.state : "unknown",
    merged: verdict && typeof verdict.merged === "boolean" ? verdict.merged : null,
    draft: verdict ? verdict.draft === true : false,
    baseRef: verdict && typeof verdict.baseRef === "string" ? verdict.baseRef : null,
    headRef: verdict && typeof verdict.headRef === "string" ? verdict.headRef : null,
    baseRepo: baseRepo,
    headRepo: headRepo,
    sameRepo: repoSlugMatches(baseRepo) && repoSlugMatches(headRepo),
    changedFiles: num(src.changed_files),
    additions: num(src.additions),
    deletions: num(src.deletions),
    commits: num(src.commits),
  };
}

/* PR 入口链接（T071，模块级纯函数，导出）：只由常量＋正整数＋通过白名单的 ref 拼装——
 * 「查看变更」恒为 …/pull/<n>/files（constant + 正整数）；「比较页」仅当 sameRepo 且 base/head
 * ref 都通过 compareRefOk 白名单时给出 …/compare/<base>...<head>，否则 null（跨仓 PR 或脏 ref
 * 只给「查看变更」）。绝不消费 API 回包里的任何 URL 字段。number 非正整数或 entry 非对象返回
 * null（结构化收口，不抛）。 */
function pullEntryLinks(number, entry) {
  if (!isPositiveInt(number) || !isPlainObject(entry)) return null;
  const files = REPO_WEB_PREFIX + "pull/" + number + "/files";
  const compare = entry.sameRepo === true && compareRefOk(entry.baseRef) && compareRefOk(entry.headRef)
    ? REPO_WEB_PREFIX + "compare/" + entry.baseRef + "..." + entry.headRef
    : null;
  return { files: files, compare: compare };
}

/* PR 评审摘要（T071，模块级纯函数，导出）。reviews 为 GET /pulls/<n>/reviews 的 data 数组
 * （数组序即提交序）。每位评审者（user.login）取最新一条未 DISMISSED 的评审——DISMISSED
 * 记录跳过不消费、后见同人的未 dismissed 评审覆盖前见；只统计 APPROVED／CHANGES_REQUESTED／
 * COMMENTED 三态（PENDING 仅作者自见，不计）。返回 { approved, changesRequested, commented }
 * 三个非负计数；非法输入按全零收口，不抛。 */
function summarizePullReviews(raw) {
  const items = Array.isArray(raw) ? raw : [];
  const latest = new Map();
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const user = isPlainObject(item.user) && typeof item.user.login === "string" && item.user.login !== ""
      ? item.user.login
      : null;
    if (user === null) continue;
    const state = typeof item.state === "string" ? item.state : "";
    if (state !== "APPROVED" && state !== "CHANGES_REQUESTED" && state !== "COMMENTED") continue;
    latest.set(user, state);
  }
  const out = { approved: 0, changesRequested: 0, commented: 0 };
  for (const state of latest.values()) {
    if (state === "APPROVED") out.approved += 1;
    else if (state === "CHANGES_REQUESTED") out.changesRequested += 1;
    else out.commented += 1;
  }
  return out;
}

/* 话题详情归一（模块级纯函数，导出）。raw 为 GET /issues/<n> 的 data，pull 为 client.resolvePull 的
 * 成功结果（或同形状 {merged,mergedAt,baseRef,headRef}，可缺省）：
 * - 缺 number／非对象 → null（调用方按 bad_json 收口）；title 非串按空串收口（不整条丢弃）。
 * - state/kind 复用 normalizeState（open/closed/merged/unknown，closed ≠ merged）；
 *   draft = raw.draft === true（布尔恒有键）。
 * - labels：对象取 name、纯字符串原样，各截 64 字符、最多 20 个。
 * - body：非串按空串；超 65536 截断并标 bodyTruncated，原文长度另存 bodyLength。
 * - pull：kind 为 issue 或 pull 详情参数不可用（缺失／resolvePull 失败降级 null）→ null；
 *   kind 为 pull 且参数可用时取类型守卫字段（merged 只认布尔，其余只认串；坏字段归 null，
 *   baseRef/headRef 查不到即为 null——状态是否可判定仍由 state 按 normalizeState 口径表达）。
 * - author：user.login 串或 null（已删除作者 user:null → null）；authorAvatar 走头像白名单。
 * - SPEC2 §5：authorAssociation（author_association 六枚举外归 "NONE"）与 labelColors
 *   （对象标签且 color 过 /^[0-9a-f]{6}$/i；纯字符串标签无色不进表）随详情归一补齐，零额外请求。 */
function normalizeTopic(raw, pull) {
  if (!isPlainObject(raw) || !isPositiveInt(raw.number)) return null;
  const verdict = normalizeState(raw);
  const asStringOrNull = (value) => (typeof value === "string" ? value : null);
  let body = "";
  let bodyTruncated = false;
  let bodyLength = 0;
  if (typeof raw.body === "string") {
    bodyLength = raw.body.length;
    if (raw.body.length > MAX_TOPIC_BODY_LENGTH) {
      body = raw.body.slice(0, MAX_TOPIC_BODY_LENGTH);
      bodyTruncated = true;
    } else {
      body = raw.body;
    }
  }
  const labels = [];
  if (Array.isArray(raw.labels)) {
    for (const label of raw.labels) {
      if (labels.length >= MAX_TOPIC_LABELS) break;
      const name = isPlainObject(label) && typeof label.name === "string" ? label.name
        : typeof label === "string" ? label
          : null;
      if (name === null || name === "") continue;
      labels.push(name.length > MAX_LABEL_LENGTH ? name.slice(0, MAX_LABEL_LENGTH) : name);
    }
  }
  let pullMeta = null;
  if (verdict.kind === "pull" && isPlainObject(pull)) {
    pullMeta = {
      merged: pull.merged === true ? true : pull.merged === false ? false : null,
      mergedAt: typeof pull.mergedAt === "string" ? pull.mergedAt : null,
      baseRef: typeof pull.baseRef === "string" ? pull.baseRef : null,
      headRef: typeof pull.headRef === "string" ? pull.headRef : null,
    };
  }
  const user = isPlainObject(raw.user) ? raw.user : null;
  return {
    number: raw.number,
    title: typeof raw.title === "string"
      ? (raw.title.length > MAX_TITLE_LENGTH ? raw.title.slice(0, MAX_TITLE_LENGTH) : raw.title)
      : "",
    state: verdict.state,
    kind: verdict.kind,
    draft: raw.draft === true,
    author: user !== null && typeof user.login === "string" ? user.login : null,
    authorAvatar: user !== null ? normalizeAvatarUrl(user.avatar_url) : null,
    authorAssociation: normalizeAuthorAssociation(raw.author_association),
    labels: labels,
    labelColors: normalizeLabelColors(raw.labels),
    body: body,
    bodyTruncated: bodyTruncated,
    bodyLength: bodyLength,
    createdAt: asStringOrNull(raw.created_at),
    updatedAt: asStringOrNull(raw.updated_at),
    closedAt: asStringOrNull(raw.closed_at),
    commentsCount: typeof raw.comments === "number" && Number.isFinite(raw.comments) && raw.comments >= 0
      ? Math.floor(raw.comments)
      : 0,
    locked: raw.locked === true,
    pull: pullMeta,
  };
}

/* ---------------------------------------------------------------- T037 限流与错误分类 */

/* 恢复时间格式化（模块级纯函数，导出）：resetMs/nowMs 为 epoch 毫秒，lang "zh"|"en"（其它归 zh）。
 * 剩余 <1 分钟显示「N 秒后恢复」；<10 分钟显示「将在 HH:MM 恢复」（钟面缺省 UTC，测试与断言确定性；
 * T038 增加可选 tzOffsetMinutes 时区偏移——采用 JS getTimezoneOffset() 语义（UTC−本地分钟数），
 * UTC+8 传 -480（页面层直接传 new Date().getTimezoneOffset()，钟面＝UTC−偏移），非法偏移回 UTC）；
 * ≥10 分钟显示「约 N 分钟后恢复」；已到期显示「现在」。
 * 剩余时间与档位恒由 epoch 差值算出，时区只影响 HH:MM 钟面，跨午夜不出现负数。
 * 非法输入（非有限数）结构化收口为「稍后」，不抛。 */
function formatReset(resetMs, nowMs, lang, tzOffsetMinutes) {
  const en = lang === "en";
  if (typeof resetMs !== "number" || !Number.isFinite(resetMs) ||
    typeof nowMs !== "number" || !Number.isFinite(nowMs)) return en ? "later" : "稍后";
  const remainMs = resetMs - nowMs;
  if (remainMs <= 0) return en ? "now" : "现在";
  const seconds = Math.ceil(remainMs / 1000);
  if (seconds < 60) return en ? "in " + seconds + "s" : seconds + " 秒后恢复";
  const offset = typeof tzOffsetMinutes === "number" && Number.isFinite(tzOffsetMinutes)
    ? Math.round(tzOffsetMinutes)
    : 0;
  if (remainMs < 10 * RATE_MINUTE_MS) {
    const at = new Date(resetMs - offset * 60000);   /* UTC−偏移：-480（UTC+8）→ 钟面 +8h */
    const pad2 = (n) => (n < 10 ? "0" + n : String(n));
    const hm = pad2(at.getUTCHours()) + ":" + pad2(at.getUTCMinutes());
    return en ? "at " + hm : "将在 " + hm + " 恢复";
  }
  const minutes = Math.round(remainMs / RATE_MINUTE_MS);
  return en ? "in ~" + minutes + " min" : "约 " + minutes + " 分钟后恢复";
}

/* 限流闸门（T037；specs/community-bridge-contract.md §6「读写分开限流」、specs/community.md §8
 * 「按服务端重试窗口处理 403/429…假时钟验证退避」）。读/写两套独立令牌桶：桶容量 read=burst(10)、
 * write=writePerMinute(10)，令牌按 minuteMs/perMinute 间隔滴灌（读 2s/个、写 6s/个），整数节拍可精确断言。
 * tryAcquire(kind) → { ok:true } 或 { ok:false, retryAt(epoch ms), reason:"limited"|"backoff"|"budget" }——
 * 只表达「下一次允许请求的时刻」，页面层据此显示稍后再试，绝不定时器、绝不自旋（specs/community.md §10）。
 * noteLimited({ headers?, status?, resetAt? })：服务端 403/429 重试窗口，resetAt 取值优先级
 * x-ratelimit-reset（epoch 秒→毫秒）→ retry-after（相对秒或 HTTP 日期）→ resetAt ISO → 缺省 60s；
 * limited 期间 tryAcquire 一律拒绝且给同一个 retryAt（二次 noteLimited 取更晚者）。
 * noteFailure("network"|"server")：连续失败指数退避 1s、2s、4s…上限 60s（network→offline、5xx→server，
 * 只记 retryAt）；noteSuccess()：一次成功即清零（退避、限流态一并解除）。
 * status() → { state:"ok"|"limited"|"offline"|"backoff", retryAt|null,
 * remaining:{read,write}, consecutiveFailures }。
 * T041 追加第三个桶 search（/search/issues 匿名约 10 次/分钟）：容量＝配额全量（无突发）、
 * 滴灌 6000ms/个，经 searchPerMinute 选项可调；tryAcquire 新认 "search"，status() 的既有键
 * 与读/写桶行为一字不变，search 桶余量经新方法 searchRemaining() 暴露（不改既有形状）。
 * 选项类型错误抛 TypeError（编程错误）；运行链判定全部结构化返回、绝不外抛。 */
function createRateGate(options) {
  const opts = isPlainObject(options) ? options : {};
  for (const key of Object.keys(opts)) {
    if (key !== "now" && key !== "readPerMinute" && key !== "writePerMinute" && key !== "burst" && key !== "searchPerMinute") {
      throw new TypeError("community-github: 未知 rateGate 选项: " + key);
    }
  }
  const now = opts.now !== undefined ? opts.now : function () { return Date.now(); };
  if (typeof now !== "function") throw new TypeError("community-github: now 必须是函数");
  const positiveNumber = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  const readPerMinute = opts.readPerMinute !== undefined ? opts.readPerMinute : RATE_READ_PER_MINUTE;
  const writePerMinute = opts.writePerMinute !== undefined ? opts.writePerMinute : RATE_WRITE_PER_MINUTE;
  const burst = opts.burst !== undefined ? opts.burst : RATE_BURST;
  const searchPerMinute = opts.searchPerMinute !== undefined ? opts.searchPerMinute : SEARCH_PER_MINUTE;
  if (!positiveNumber(readPerMinute) || !positiveNumber(writePerMinute) || !positiveNumber(burst) || !positiveNumber(searchPerMinute)) {
    throw new TypeError("community-github: readPerMinute/writePerMinute/burst/searchPerMinute 必须是正数");
  }
  const kinds = Object.freeze(["read", "write", "search"]);
  const interval = { read: RATE_MINUTE_MS / readPerMinute, write: RATE_MINUTE_MS / writePerMinute, search: RATE_MINUTE_MS / searchPerMinute };
  const capacity = { read: burst, write: writePerMinute, search: searchPerMinute };
  const start = now();
  const tokens = { read: burst, write: writePerMinute, search: searchPerMinute };
  const lastTick = { read: start, write: start, search: start };
  let limitedUntil = 0;
  let backoffUntil = 0;
  let consecutiveFailures = 0;
  let lastFailureKind = null;

  /* 滴灌补币：只补整数个节拍（lastTick 停在最后一次补币点，保证 retryAt 计算整数精确）。 */
  function refill(kind, t) {
    const steps = Math.floor((t - lastTick[kind]) / interval[kind]);
    if (steps > 0) {
      tokens[kind] = Math.min(capacity[kind], tokens[kind] + steps);
      lastTick[kind] += steps * interval[kind];
    }
  }

  /* opts.exempt === true：带身份（gh/OAuth 令牌）的请求——不扣本地币，但服务端 limited 窗口与
   * 断网/5xx 退避照常生效（2026-12-28 对齐参考项目：读链无本地自限流，桶只管游客匿名流量）。 */
  function tryAcquire(kind, opts) {
    if (kinds.indexOf(kind) < 0) throw new TypeError("community-github: tryAcquire 只认 read|write|search");
    const exempt = isPlainObject(opts) && opts.exempt === true;
    const t = now();
    refill("read", t);
    refill("write", t);
    refill("search", t);
    if (t < limitedUntil) return { ok: false, retryAt: limitedUntil, reason: "limited" };
    if (t < backoffUntil) return { ok: false, retryAt: backoffUntil, reason: "backoff" };
    if (exempt) return { ok: true };
    if (tokens[kind] >= 1) {
      tokens[kind] -= 1;
      return { ok: true };
    }
    return { ok: false, retryAt: lastTick[kind] + interval[kind], reason: "budget" };
  }

  function noteLimited(info) {
    const src = isPlainObject(info) ? info : {};
    const t = now();
    let reset = null;
    const xReset = headerSeconds(src.headers, "x-ratelimit-reset");
    if (xReset !== null) {
      reset = xReset * 1000;
    } else {
      const retryAfter = headerValue(src.headers, "retry-after");
      if (retryAfter !== null) {
        const trimmed = retryAfter.trim();
        if (/^\d+$/.test(trimmed)) reset = t + parseInt(trimmed, 10) * 1000;
        else {
          const parsed = Date.parse(trimmed);
          if (!Number.isNaN(parsed)) reset = parsed;
        }
      }
    }
    if (reset === null && typeof src.resetAt === "string") {
      const parsed = Date.parse(src.resetAt);
      if (!Number.isNaN(parsed)) reset = parsed;
    }
    if (reset === null) reset = t + LIMITED_DEFAULT_MS;
    if (reset > limitedUntil) limitedUntil = reset;   /* limited 期间 retryAt 恒等于 limitedUntil */
    return { retryAt: limitedUntil };
  }

  function noteFailure(kind) {
    if (kind !== "network" && kind !== "server") throw new TypeError("community-github: noteFailure 只认 network|server");
    consecutiveFailures += 1;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, consecutiveFailures - 1));
    lastFailureKind = kind;
    backoffUntil = Math.max(backoffUntil, now() + delay);
    return { retryAt: backoffUntil, consecutiveFailures: consecutiveFailures };
  }

  function noteSuccess() {
    consecutiveFailures = 0;
    backoffUntil = 0;
    limitedUntil = 0;
    lastFailureKind = null;
    return { ok: true };
  }

  function status() {
    const t = now();
    refill("read", t);
    refill("write", t);
    refill("search", t);
    let state = "ok";
    let retryAt = null;
    if (t < limitedUntil) {
      state = "limited";
      retryAt = limitedUntil;
    } else if (t < backoffUntil) {
      state = lastFailureKind === "server" ? "backoff" : "offline";
      retryAt = backoffUntil;
    }
    return {
      state: state,
      retryAt: retryAt,
      remaining: { read: Math.floor(tokens.read), write: Math.floor(tokens.write) },
      consecutiveFailures: consecutiveFailures,
    };
  }

  /* T041：search 桶余量（既有 status() 形状不动，另开新方法暴露）。 */
  function searchRemaining() {
    refill("search", now());
    return Math.floor(tokens.search);
  }

  return Object.freeze({ tryAcquire, noteLimited, noteFailure, noteSuccess, status, searchRemaining });
}

/* 失败分类（模块级纯函数，导出；specs/community.md §8「区分断网与权限」）：
 * 输入客户端结构化结果（request/listIssues/… 的 ok:false 形状），返回
 * { kind, keepCache, retryable, textKey, gateState, resetAt?, remaining? }；成功结果或非对象 → null（非失败）。
 * offline＝transport 抛错/超时/连接类（保留缓存、可重试）；limited＝rate_limited（附 resetAt 与
 * headers.rateLimit.remaining）；permission＝forbidden/auth_failed（保留缓存、不自动重试）；
 * server＝http_error 且 status≥500（可重试）；client＝http_error 4xx 及 response_too_large/
 * redirect_rejected/invalid_input 等（不自动重试）；not_found／bad_json 独立成类。
 * keepCache 全类为 true——任何失败都不清既有缓存（specs/community.md §8「保留缓存并显示恢复时间」）。
 * T038（A10 观察①）：返回补 gateState（本地拒绝结果自带的闸门态原样透出，其余按类名给）；
 * 离线退避的本地拒绝（local:true 且 gateState:"offline"）虽因闸门口径记 error:"rate_limited"
 * （T037 冻结口径，既有用例钉住），但分类映射为 offline——文案走「网络不可用」而非「限流」，
 * retryable/keepCache 与 offline 一致。 */
function classifyFailure(result) {
  if (!isPlainObject(result) || result.ok === true || result.notModified === true) return null;
  const error = typeof result.error === "string" ? result.error : "unknown";
  const status = typeof result.status === "number" ? result.status : null;
  const rateLimit = isPlainObject(result.headers) && isPlainObject(result.headers.rateLimit) ? result.headers.rateLimit : null;
  const resultGateState = typeof result.gateState === "string" ? result.gateState : null;
  const verdict = (kind, retryable, gateState) => ({
    kind: kind,
    keepCache: true,
    retryable: retryable,
    textKey: kind,
    gateState: gateState !== undefined ? gateState : resultGateState,
  });
  if (error === "rate_limited") {
    if (result.local === true && resultGateState === "offline") {
      return verdict("offline", true, "offline");
    }
    return Object.assign(verdict("limited", true, resultGateState !== null ? resultGateState : "limited"), {
      resetAt: typeof result.resetAt === "string" ? result.resetAt : null,
      remaining: rateLimit !== null && typeof rateLimit.remaining === "number" ? rateLimit.remaining : null,
    });
  }
  if (error === "network" || error === "timeout") return verdict("offline", true, "offline");
  if (error === "forbidden" || error === "auth_failed") return verdict("permission", false);
  if (error === "http_error") {
    return status !== null && status >= 500 ? verdict("server", true) : verdict("client", false);
  }
  if (error === "not_found") return verdict("not_found", false);
  if (error === "bad_json") return verdict("bad_json", true);
  return verdict("client", false);   /* response_too_large / redirect_rejected / invalid_input / unknown */
}

/* ---------------------------------------------------------------- T038 去重与取消 */

/* 「已取消」结构化结果：本模块一切取消／代次丢弃语义统一收口为该形状，绝不外抛。 */
function cancelledResult() {
  return { ok: false, error: "cancelled" };
}

/* generation 守卫的合法形状：createGeneration().next() 产出的令牌（自带 isCurrent()），
 * 或任意 { isCurrent(): boolean } 对象——客户端读方法的 input.generation 与缓存的
 * meta.generation 都按此校验，其它形状一律 invalid_input。 */
function isGenerationSpec(value) {
  return isPlainObject(value) && typeof value.isCurrent === "function";
}

/* 守卫是否已过期；isCurrent 抛错按过期收口（fail-closed，不外抛）。非守卫形状恒 false（未启用守卫）。 */
function generationExpired(spec) {
  if (!isGenerationSpec(spec)) return false;
  try {
    return spec.isCurrent() !== true;
  } catch (error) {
    return true;
  }
}

/* 代次发生器（specs/community.md §8「切帖用 generation 丢弃过期结果」；T036 §11 的调用侧配合）：
 * next() 返回新令牌（冻结对象，自带 isCurrent()——令牌可自证是否仍属当前代）；
 * isCurrent(token) 判令牌是否仍属当前代（兼容任意带 isCurrent 的守卫对象；非法输入 false）；
 * guard(token, promise) → promise settle 时 token 已过期则结果被丢弃为
 * {ok:false,error:"cancelled"}（结构化，不抛、不透传过期 rejection），否则透传成功值／失败。
 * 缓存键不含 generation：过期丢弃完全在调用侧（本原语＋cache.apply 的 meta.generation）。
 * 纯内存零定时器；切帖时调用 next()，旧代次的迟到结果即被丢弃。 */
function createGeneration() {
  let current = 0;
  function next() {
    current += 1;
    const id = current;
    return Object.freeze({ id: id, isCurrent: function () { return id === current; } });
  }
  function isCurrent(token) {
    if (!isGenerationSpec(token)) return false;
    try {
      return token.isCurrent() === true;
    } catch (error) {
      return false;
    }
  }
  function guard(token, promise) {
    const base = promise !== null && promise !== undefined && typeof promise.then === "function"
      ? promise
      : Promise.resolve(promise);
    return base.then(
      (value) => (isCurrent(token) ? value : cancelledResult()),
      (error) => {
        if (isCurrent(token)) throw error;
        return cancelledResult();
      }
    );
  }
  return Object.freeze({ next, isCurrent, guard });
}

/* 同键在途共享（specs/community.md §8「同键共享在途请求」；纯内存，零定时器）：
 * run(key, fn)——同 key 在途时后来者直接挂到同一个 Promise（fn/transport 只执行一次），
 * 全部拿到同一结果（引用相等）；settle（成功或失败）后即在途表清键：失败结果不缓存，
 * 下一次 run 重新发起；无泄漏（表只存 Promise 句柄，settle 即删）。
 * key 非非空串或 fn 非函数 → rejected Promise（code:"invalid_input"），绝不同步抛。
 * size()／has(key) 供测试与诊断（在途表应随 settle 归零）。 */
function createRequestPool() {
  const inflight = new Map();
  function run(key, fn) {
    if (typeof key !== "string" || key === "" || typeof fn !== "function") {
      return Promise.reject(tagError("invalid_input", "community-github: pool.run 需要非空字符串 key 与函数 fn"));
    }
    const existing = inflight.get(key);
    if (existing !== undefined) return existing;
    const shared = Promise.resolve().then(fn);
    inflight.set(key, shared);
    const release = () => { if (inflight.get(key) === shared) inflight.delete(key); };
    shared.then(release, release);
    return shared;
  }
  function has(key) { return inflight.has(key); }
  function size() { return inflight.size; }
  return Object.freeze({ run, has, size });
}

/* 实例读会话（specs/community.md §8「关闭实例注销引用并取消无订阅请求」、契约 §4.4；
 * 导出名 createReadScope 以区别于 community-cache 的 scope()）。把一次「实例会话」里的
 * 在途请求与订阅登记到一起：
 * - track(promise, options?)：登记一个在途请求，返回包装 Promise。options.key 关联订阅键、
 *   options.abort 透传 transport 级取消钩子（可省）。取消语义（写明的选择）：T031 的 transport
 *   契约没有取消钩子，本模块在 track 层标记 cancelled——被取消的包装 Promise 在底层 settle 时
 *   统一返回 {ok:false,error:"cancelled"}，结果到达即被丢弃并移出在途表；若调用方提供了
 *   abort（如自建可中止 transport）则 dispose 时一并调用。非 thenable（含 undefined）原样
 *   收口为 resolved Promise，不抛。
 * - subscribe(key)／unsubscribe(key)：登记/注销本实例当前订阅（正在浏览）的键。
 * - dispose()：对所有「无订阅」（无 key 或 key 不在订阅表）的在途请求标记取消（有 abort 则调用），
 *   清空引用表并注销全部订阅；有订阅者的请求不被取消（其包装 Promise 继续透传真实结果）。
 *   dispose 后 track 一律透传、不再登记（会话对象一次性，新实例应建新 scope）。
 * - status() → { disposed, inFlight, subscribers }；dispose 后 inFlight/subscribers 归零。
 * 取消靠标记与到达时丢弃，零定时器零自旋（specs/community.md §10）。 */
function createReadScope() {
  const inFlight = new Map();
  const subscribers = new Set();
  let disposed = false;
  let seq = 0;
  function subscribe(key) {
    if (typeof key !== "string" || key === "") return { ok: false, error: "invalid_input" };
    if (disposed) return { ok: false, error: "cancelled" };
    subscribers.add(key);
    return { ok: true };
  }
  function unsubscribe(key) {
    subscribers.delete(key);
    return { ok: true };
  }
  function track(promise, options) {
    if (disposed) return Promise.resolve(promise);   /* dispose 后新请求不受影响：透传、不登记 */
    const opts = isPlainObject(options) ? options : {};
    const key = typeof opts.key === "string" && opts.key !== "" ? opts.key : null;
    const abort = typeof opts.abort === "function" ? opts.abort : null;
    if (promise === null || promise === undefined ||
      (typeof promise !== "object" && typeof promise !== "function") ||
      typeof promise.then !== "function") {
      return Promise.resolve(promise);
    }
    seq += 1;
    const id = seq;
    const entry = { key: key, abort: abort, cancelled: false };
    inFlight.set(id, entry);
    const release = () => { inFlight.delete(id); };
    return promise.then(
      (value) => {
        release();
        return entry.cancelled ? cancelledResult() : value;
      },
      (error) => {
        release();
        if (entry.cancelled) return cancelledResult();
        throw error;
      }
    );
  }
  function dispose() {
    disposed = true;
    let cancelled = 0;
    let aborted = 0;
    for (const [id, entry] of inFlight) {
      if (entry.key === null || !subscribers.has(entry.key)) {
        entry.cancelled = true;
        cancelled += 1;
        if (entry.abort !== null) {
          try { entry.abort(); } catch (error) { /* 取消钩子失败不阻断清理 */ }
          aborted += 1;
        }
      }
      inFlight.delete(id);
    }
    subscribers.clear();
    return { ok: true, cancelled: cancelled, aborted: aborted };
  }
  function status() {
    return { disposed: disposed, inFlight: inFlight.size, subscribers: subscribers.size };
  }
  return Object.freeze({ track, subscribe, unsubscribe, dispose, status });
}

/* ---------------------------------------------------------------- 缺省传输 */

/* createDefaultTransport(deps)：真实传输。deps.https 仅供测试注入假模块，生产用 Node 原生 https。
 * 职责：单请求多跳——超时（销毁请求）、按上限截断中止、重定向逐跳白名单校验（最多 4 跳）；
 * 失败以带 code 的 Error 拒绝：timeout / response_too_large / redirect_rejected / network。 */
function createDefaultTransport(deps) {
  const httpsLib = (deps && deps.https) || require("node:https");
  return function transport(req) {
    return new Promise((resolve, reject) => {
      const path = req && typeof req.path === "string" ? req.path : "";
      const headers = req && isPlainObject(req.headers) ? req.headers : {};
      let settled = false;
      let activeRequest = null;
      let activeResponse = null;
      let hops = 0;
      const failWith = (code, message) => {
        if (settled) return;
        settled = true;
        try { if (activeResponse) activeResponse.destroy(); } catch (e) { /* 已销毁 */ }
        try { if (activeRequest) activeRequest.destroy(); } catch (e) { /* 已销毁 */ }
        reject(tagError(code, message));
      };
      const succeed = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const visit = (target) => {
        let parsed;
        try { parsed = new URL(target); } catch (e) { return failWith("network", "community-github: 请求地址无效"); }
        if (!isAllowedApiUrl(parsed)) return failWith("redirect_rejected", "community-github: 目标不在固定 API 源内，拒绝请求");
        let request;
        try { request = httpsLib.request(parsed, { method: "GET", headers: headers }); }
        catch (e) { return failWith("network", "community-github: 传输创建失败"); }
        activeRequest = request;
        request.setTimeout(DEFAULT_TIMEOUT_MS, () => failWith("timeout", "community-github: 请求超时"));
        request.on("error", () => failWith("network", "community-github: 网络请求失败"));
        request.on("response", (response) => {
          if (settled) { try { response.destroy(); } catch (e) { /* 已销毁 */ } return; }
          activeResponse = response;
          response.on("error", () => failWith("network", "community-github: 响应流失败"));
          response.on("aborted", () => failWith("network", "community-github: 响应中断"));
          const status = response.statusCode;
          if (REDIRECT_STATUSES.indexOf(status) >= 0) {
            const location = headerValue(response.headers, "location");
            response.resume();
            if (hops >= MAX_REDIRECTS || location === null) return failWith("redirect_rejected", "community-github: 重定向无效或超限");
            let next;
            try { next = new URL(location, parsed); } catch (e) { return failWith("redirect_rejected", "community-github: 重定向地址无效"); }
            if (!isAllowedApiUrl(next)) return failWith("redirect_rejected", "community-github: 重定向跨源，拒绝跟随");
            hops += 1;
            return visit(next.href);   /* 每一跳重新走白名单校验；凭据只随同源跳转发 */
          }
          const declared = headerSeconds(response.headers, "content-length");
          if (declared !== null && declared > MAX_BODY_BYTES) return failWith("response_too_large", "community-github: 响应超过大小上限");
          const chunks = [];
          let length = 0;
          response.on("data", (chunk) => {
            length += chunk.length;
            if (length > MAX_BODY_BYTES) return failWith("response_too_large", "community-github: 响应超过大小上限");
            chunks.push(chunk);
          });
          response.on("end", () => {
            if (!response.complete) return failWith("network", "community-github: 响应不完整");
            succeed({ status: status, headers: response.headers, body: Buffer.concat(chunks) });
          });
        });
        request.end();
      };
      visit(API_ORIGIN + path);
    });
  };
}

/* ---------------------------------------------------------------- 客户端 */

/* 客户端端点名 → GitHub REST 路径段；单帖端点对外叫 issue/pull，路径段用 API 的复数形状。 */
const PATH_SEGMENTS = Object.freeze({ issue: "issues", pull: "pulls", comments: "comments" });

function buildPath(endpoint, number, query) {
  let p;
  const commentPrefix = owns(COMMENT_ENDPOINT_PATHS, endpoint) ? COMMENT_ENDPOINT_PATHS[endpoint] : null;
  if (number !== undefined) {
    if (endpoint === "pullReviews") {
      p = REPO_BASE + "/pulls/" + number + "/reviews";   /* T071：PR 评审列表（number 必带，路径逐字符确定） */
    } else if (commentPrefix !== null) {
      p = REPO_BASE + "/" + commentPrefix + "/" + number + "/comments";   /* T034：普通/评审评论两端点 */
    } else if (endpoint === "comments") {
      p = REPO_BASE + "/issues/" + number + "/comments";   /* 帖子评论挂在 issues 段下 */
    } else {
      p = REPO_BASE + "/" + PATH_SEGMENTS[endpoint] + "/" + number;
    }
  } else {
    p = REPO_BASE + "/" + (PATH_SEGMENTS[endpoint] || endpoint);
  }
  const parts = [];
  for (const key of QUERY_ORDER) {
    if (!query || query[key] === undefined) continue;
    parts.push(key + "=" + encodeURIComponent(String(query[key])));
  }
  return parts.length ? p + "?" + parts.join("&") : p;
}

function createGithubClient(options) {
  const opts = isPlainObject(options) ? options : {};
  if (opts.transport !== undefined && typeof opts.transport !== "function") throw new TypeError("community-github: transport 必须是函数");
  if (opts.now !== undefined && typeof opts.now !== "function") throw new TypeError("community-github: now 必须是函数");
  if (opts.tokenGetter !== undefined && typeof opts.tokenGetter !== "function") throw new TypeError("community-github: tokenGetter 必须是函数");
  if (opts.onTokenRejected !== undefined && typeof opts.onTokenRejected !== "function") throw new TypeError("community-github: onTokenRejected 必须是函数");
  if (opts.log !== undefined && typeof opts.log !== "function") throw new TypeError("community-github: log 必须是函数");
  if (opts.rateGate !== undefined) {
    const gate = opts.rateGate;
    const gateOk = isPlainObject(gate) && typeof gate.tryAcquire === "function" &&
      typeof gate.noteLimited === "function" && typeof gate.noteFailure === "function" &&
      typeof gate.noteSuccess === "function";
    if (!gateOk) throw new TypeError("community-github: rateGate 必须是 createRateGate 产物");
  }
  const transport = opts.transport || createDefaultTransport();
  const now = opts.now || function () { return Date.now(); };
  const tokenGetter = typeof opts.tokenGetter === "function" ? opts.tokenGetter : null;
  const onTokenRejected = typeof opts.onTokenRejected === "function" ? opts.onTokenRejected : null;
  const log = typeof opts.log === "function" ? opts.log : function () { };
  const rateGate = isPlainObject(opts.rateGate) ? opts.rateGate : null;   /* T037：可选，缺省旁路 */

  /* 注入的日志与令牌读取绝不能打断请求链，更不能把异常泄给调用方。 */
  const safeLog = (entry) => { try { log(entry); } catch (e) { } };
  const buildHeaders = (etag, token) => {
    const headers = {
      "Accept": "application/vnd.github+json",
      "User-Agent": USER_AGENT,
      "X-GitHub-Api-Version": API_VERSION,
    };
    if (token !== null) headers["Authorization"] = "Bearer " + token;
    if (etag !== null) headers["If-None-Match"] = etag;
    return headers;
  };
  const noteFail = (endpoint, path, code, status) => {
    const entry = { event: "github_request_failed", endpoint: endpoint, path: path, error: code };
    if (typeof status === "number") entry.status = status;
    safeLog(entry);   /* 只记端点、路径形状、错误码与状态码；头、正文、令牌一律不进日志 */
  };
  const fail = (code, status) => {
    const out = { ok: false, error: code };
    if (typeof status === "number") out.status = status;
    return out;
  };

  /* 底层请求原语（内部实现）：调用方只给端点白名单成员、正整数帖号、白名单查询键、可选 ETag；
   * URL 与路径一律由本模块拼出，任何失败都返回结构化结果、绝不外抛。
   * T041 内部通道（第二参，绝不随公开 request() 暴露）：搜索端点由 searchIssues 自行完成
   * 严格校验并预构建 /search/issues 路径，预算改走 search 桶；SPEC2 §5 分段计数同法——
   * getCounts 预构建 COUNTS_LEG_PATHS 四条常量 /search/issues 路径（逐字白名单），预算同走 search 桶。
   * 重定向白名单、大小上限、状态码映射、限流头处理全部复用下面的既有管线，不复制任何策略
   * 逻辑；公开白名单不放宽，request({endpoint:"searchIssues"}) 仍按 invalid_input 拒绝（零请求）。 */
  const requestInner = async function requestInner(input, internalOpts) {
    let endpoint = null;
    let path = "";
    /* internal 快路径（显式 path＋预算桶）：search（T041 冻结面，行为逐字节不变）之外，
       2026-12-28 参考对齐放行「read 桶＋全仓 issues/comments 路径」（弹幕池数据源）。
       两条前缀都锚死常量，外部输入进不来。 */
    const internal = isPlainObject(internalOpts) &&
      typeof internalOpts.path === "string" &&
      (internalOpts.budget === "search" || internalOpts.budget === "read") &&
      (internalOpts.path.indexOf(SEARCH_PATH + "?") === 0 ||
        internalOpts.path.indexOf(REPO_BASE + "/issues/comments?") === 0)
      ? internalOpts
      : null;
    const budgetKind = internal !== null ? (internalOpts.budget === "search" ? "search" : "read") : "read";
    try {
      if (!isPlainObject(input)) return fail("invalid_input");
      for (const key of Object.keys(input)) {
        if (!owns(INPUT_KEYS, key)) return fail("invalid_input");
      }
      let etag = null;
      if (internal !== null) {
        endpoint = internalOpts.budget === "search" ? "searchIssues" : "recentComments";
        path = internal.path;
      } else {
        endpoint = input.endpoint;
        if (typeof endpoint !== "string") return fail("invalid_input");
        if (ENDPOINTS.indexOf(endpoint) < 0 && COMMENT_ENDPOINTS.indexOf(endpoint) < 0 &&
          PULL_ENTRY_ENDPOINTS.indexOf(endpoint) < 0) return fail("invalid_input");
        const number = input.number;
        if (ENDPOINTS_WITH_NUMBER.indexOf(endpoint) >= 0) {
          if (!isPositiveInt(number)) return fail("invalid_input");
        } else if (number !== undefined) {
          return fail("invalid_input");
        }
        const query = input.query === undefined ? null : input.query;
        if (query !== null && !isPlainObject(query)) return fail("invalid_input");
        if (query !== null) {
          for (const key of Object.keys(query)) {
            if (!QUERY_ORDER.includes(key)) return fail("invalid_input");
            const value = query[key];
            if (key === "state") { if (STATE_VALUES.indexOf(value) < 0) return fail("invalid_input"); }
            else if (key === "sort") { if (SORT_VALUES.indexOf(value) < 0) return fail("invalid_input"); }
            else if (key === "direction") { if (DIRECTION_VALUES.indexOf(value) < 0) return fail("invalid_input"); }
            else if (key === "page") { if (!isPositiveInt(value)) return fail("invalid_input"); }
            else if (key === "per_page") { if (typeof value !== "number" || PER_PAGE_VALUES.indexOf(value) < 0) return fail("invalid_input"); }
            else if (hasForbiddenText(value) || !SINCE_RE.test(value) || !Number.isFinite(Date.parse(value))) return fail("invalid_input");
          }
        }
        if (input.etag !== undefined) {
          if (hasForbiddenText(input.etag)) return fail("invalid_input");
          etag = input.etag;
        }
        path = buildPath(endpoint, number, query);
      }
      /* 令牌：getter 同步回值时保持既有的同步发车（请求链不插微任务，缺省 transport 的既有
       * 行为逐字节不变）；回 Promise（gh 令牌经 auth.readToken 异步取）才在发车前等它。
       * 非串／空串／抛错／Promise 拒绝都按游客（null，不加 Authorization）。
       * 先取令牌再过闸：带身份与否决定扣不扣本地桶（见下），异步令牌在发车链里先解出再过闸。 */
      let tokenPending = null;
      let requestToken = null;
      if (tokenGetter) {
        try {
          const like = tokenGetter();
          if (like !== null && typeof like === "object" && typeof like.then === "function") tokenPending = like;
          else requestToken = typeof like === "string" && like !== "" ? like : null;
        } catch (e) { requestToken = null; }
      }
      /* T037 读写分开限流（2026-12-28 二次对齐参考项目）：桶只对游客匿名流量扣币——带 gh/OAuth
       * 令牌的读走服务端自己的额度（5000/小时），不再被本地桶打成「请求受限」；服务端 403/429 的
       * limited 窗口与断网/5xx 退避对所有请求（含带身份）照常生效（exempt 只免扣币不免窗口）。
       * 被拒零请求返回，携带恢复时刻（retryAt 为 epoch 毫秒供页面倒计时，resetAt 为同刻 ISO 供
       * cache.apply 记 lastError.retryAt）。 */
      const acquireGate = function (authed) {
        if (!rateGate) return null;
        const verdict = rateGate.tryAcquire(budgetKind, { exempt: authed === true });
        if (isPlainObject(verdict) && verdict.ok === true) return null;
        const retryAt = isPlainObject(verdict) && typeof verdict.retryAt === "number" &&
          Number.isFinite(verdict.retryAt) ? verdict.retryAt : now() + LIMITED_DEFAULT_MS;
        safeLog({ event: "github_request_deferred", endpoint: endpoint, path: path, retryAt: retryAt });
        const out = fail("rate_limited");
        out.local = true;
        out.retryAt = retryAt;
        out.resetAt = new Date(retryAt).toISOString();
        /* T038（A10 观察①）：gateState 标明本地拒绝时的闸门态——limited（服务端重试窗口）、
         * budget（读预算耗尽）、offline（断网退避）、backoff（5xx 退避）。error 字段保持
         * rate_limited 的 T037 冻结口径；offline 映射由 classifyFailure 与缓存文案层按
         * gateState 完成，页面拿到的分类与文案因此不再把断网误报成限流。 */
        const reason = typeof verdict.reason === "string" ? verdict.reason : "budget";
        if (reason === "backoff") {
          const gateNow = rateGate.status();
          out.gateState = gateNow.state === "offline" || gateNow.state === "backoff" ? gateNow.state : "backoff";
        } else if (reason === "limited") {
          out.gateState = "limited";
        } else {
          out.gateState = "budget";
        }
        return out;
      };
      /* 同步令牌（含游客）在此过闸；异步令牌（gh auth token）在发车链里解出令牌后再过闸——
       * 否则同一次请求会在此与链里各扣一次币。 */
      if (tokenPending === null) {
        const gateRefusal = acquireGate(requestToken !== null);
        if (gateRefusal !== null) return gateRefusal;
      }
      const runChain = async function runChain(chainToken) {
      const token = typeof chainToken === "string" && chainToken !== "" ? chainToken : null;   /* 游客模式：null，不加 Authorization */
      let hops = 0;
      /* 单次尝试：以给定身份（或匿名）走完整个重定向链。带令牌 401 时返回 authRejected 哨兵，
       * 是否当次匿名重发由外层决定（C02），attempt 自身不递归。 */
      const attempt = async function (attemptToken) {
      const headers = buildHeaders(etag, attemptToken);
      for (;;) {
        let res;
        try {
          res = await transport({ method: "GET", path: path, headers: headers });
        } catch (e) {
          const code = e && typeof e.code === "string" && owns(TRANSPORT_ERROR_CODES, e.code) ? e.code : "network";
          if (rateGate && (code === "network" || code === "timeout")) rateGate.noteFailure("network");
          noteFail(endpoint, path, code, undefined);
          return fail(code);
        }
        if (res === null || typeof res !== "object" || typeof res.status !== "number" || !Buffer.isBuffer(res.body)) {
          if (rateGate) rateGate.noteFailure("network");   /* transport 违反契约按网络失败收口 */
          noteFail(endpoint, path, "network", undefined);
          return fail("network");
        }
        if (res.aborted === true || res.body.length > MAX_BODY_BYTES) {
          noteFail(endpoint, path, "response_too_large", res.status);
          return fail("response_too_large", res.status);
        }
        if (REDIRECT_STATUSES.indexOf(res.status) >= 0) {
          const plan = planRedirect(headerValue(res.headers, "location"), hops);
          if (plan.error) {
            noteFail(endpoint, path, plan.error, res.status);
            return fail(plan.error, res.status);
          }
          path = plan.path;
          hops += 1;
          continue;   /* 同源跟随；每一跳重走结果校验 */
        }
        const status = res.status;
        if (status === 304) {
          if (rateGate) rateGate.noteSuccess();   /* 服务端可达即视为成功，退避清零 */
          return { ok: true, notModified: true, status: 304, headers: publicHeaders(res.headers) };
        }
        if (status === 401) {
          /* 本次带了令牌却 401：令牌已被服务端拒绝——钩子通知调用方清缓存（后续请求回匿名），
           * 恰调一次且绝不透出令牌本身；随后由外层当次以匿名重发恰一次（C02，对齐参考
           * authExpiredDegraded：数据照常返回，结果带 authExpired:true 供页面出专属视图）。
           * 匿名 401 与既有行为一致（只记 auth_failed）。 */
          if (attemptToken !== null && onTokenRejected !== null) {
            try { onTokenRejected(); } catch (e) { /* 钩子异常不影响失败收口 */ }
          }
          if (attemptToken !== null) return { authRejected: true };
          noteFail(endpoint, path, "auth_failed", status);
          return fail("auth_failed", status);
        }
        if (status === 403 || status === 429) {
          /* C01：无限流头的 403 若正文 message 命中二级限流／反滥用特征，也按限流处理
           * （缺省恢复窗 LIMITED_DEFAULT_MS，与 gate 的本地缺省窗同值），不再落 forbidden。 */
          const messageLimited = status === 403 && bodyMessageHitRateLimit(res.body);
          if (looksRateLimited(res.headers) || status === 429 || messageLimited) {
            let resetAt = computeResetAt(res.headers, now());
            if (resetAt === null && messageLimited) resetAt = new Date(now() + LIMITED_DEFAULT_MS).toISOString();
            if (rateGate) rateGate.noteLimited({ headers: res.headers, status: status });   /* T037：服务端重试窗口喂给 gate */
            noteFail(endpoint, path, "rate_limited", status);
            const out = fail("rate_limited", status);
            if (resetAt !== null) out.resetAt = resetAt;
            out.headers = publicHeaders(res.headers);
            return out;
          }
          noteFail(endpoint, path, "forbidden", status);
          return fail("forbidden", status);   /* T037：无限流头的 403 是权限问题，不进 limited */
        }
        if (status === 404) { noteFail(endpoint, path, "not_found", status); return fail("not_found", status); }
        if (status < 200 || status > 299) {
          if (rateGate && status >= 500) rateGate.noteFailure("server");   /* T037：5xx 指数退避 */
          noteFail(endpoint, path, "http_error", status);
          return fail("http_error", status);
        }
        let data;
        try { data = JSON.parse(res.body.toString("utf8")); }
        catch (e) { noteFail(endpoint, path, "bad_json", status); return fail("bad_json", status); }
        if (rateGate) rateGate.noteSuccess();
        return { ok: true, status: status, data: data, headers: publicHeaders(res.headers) };
      }
      };
      const first = await attempt(token);
      if (first !== null && typeof first === "object" && first.authRejected === true) {
        /* C02：当次匿名重发恰一次；成功结果带 authExpired:true（与 rateLimit 同级透传到工具回包），
         * 匿名仍 401／其它失败照常收口（auth_failed 由 readFailure 映射为 auth_expired/auth）。 */
        const second = await attempt(null);
        if (second !== null && typeof second === "object" && second.ok === true) second.authExpired = true;
        return second;
      }
      return first;
      };
      const chainPromise = tokenPending !== null
        ? tokenPending.then(function (v) {
            const tok = typeof v === "string" && v !== "" ? v : null;
            const refused = acquireGate(tok !== null);
            return refused !== null ? refused : runChain(tok);
          }, function () {
            const refused = acquireGate(false);
            return refused !== null ? refused : runChain(null);
          })
        : runChain(requestToken);
      /* 兜底不变：请求链上的任何异常都收口为结构化结果（同步与 Promise 令牌两条路径同规）。 */
      return chainPromise.then(undefined, function (e) {
        noteFail(endpoint, path || String(endpoint), "network", undefined);
        return fail("network");
      });
    } catch (e) {
      noteFail(endpoint, path || String(endpoint), "network", undefined);
      return fail("network");   /* 兜底：请求链上的任何异常都收口为结构化结果 */
    }
  };
  /* ---------- 全仓最新评论（2026-12-28 参考对齐，弹幕池数据源）----------
     GET /repos/{o}/{r}/issues/comments?sort=created&direction=desc&per_page=N——参考项目
     recentComments 同款：弹幕道播「全仓库最新跟帖正文＋所属帖号徽标」，不只留言板帖。
     每条经 normalizeComment 归一，并从 issue_url（API 形）提取所属帖号 issueNumber；
     非本仓库 issue_url 或解析不出 → issueNumber:null（activity 侧按无跳转目标逐条跳过）。 */
  const ISSUE_API_URL_PREFIX = "https:" + "//" + "api." + "github.com/repos/" + REPO_OWNER + "/" + REPO_NAME + "/issues/";
  /* R2-A：改名后响应里的 issue_url 反映新名——只读提取所属帖号时双名都认（其余仓库段一律 null）。 */
  const ISSUE_API_URL_PREFIX_ALT = "https://api.github.com/repos/" + REPO_OWNER + "/" + REPO_NAME_ALT + "/issues/";
  function issueNumberFromIssueUrl(raw) {
    if (typeof raw !== "string") return null;
    const from = (prefix) => {
      if (raw.indexOf(prefix) !== 0) return null;
      const m = /^([1-9][0-9]{0,14})$/.exec(raw.slice(prefix.length));
      return m ? Number(m[1]) : null;
    };
    const main = from(ISSUE_API_URL_PREFIX);
    return main !== null ? main : from(ISSUE_API_URL_PREFIX_ALT);
  }
  async function listRecentComments(input) {
    if (input !== undefined && !isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input || {})) {
      if (key !== "perPage") return fail("invalid_input");
    }
    const perPage = input && input.perPage !== undefined ? input.perPage : 30;
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100) return fail("invalid_input");
    const path = REPO_BASE + "/issues/comments?sort=created&direction=desc&per_page=" + perPage;
    const result = await requestInner({}, { budget: "read", path: path });
    if (!result.ok) return result;
    const raw = Array.isArray(result.data) ? result.data : null;
    if (raw === null) return fail("bad_json", result.status);
    const items = [];
    for (const row of raw) {
      const item = normalizeComment(row);
      if (item === null) continue;
      item.issueNumber = issueNumberFromIssueUrl(isPlainObject(row) ? row.issue_url : undefined);
      items.push(item);
    }
    /* C02：本端点是唯一重建结果形状的读端点——401 匿名重发成功的 authExpired 标记在此透传，
     * 弹幕池活动读与列表／详情工具同口径（挂工具回包顶层）。 */
    const out = { ok: true, status: result.status, items: items };
    if (result.authExpired === true) out.authExpired = true;
    return out;
  }

  /* 对外请求原语（T038）：input.generation 可选（令牌或 {isCurrent()}，其它形状 invalid_input）。
   * 发请求前已过期 → cancelled 且零请求、不耗预算；完成时已过期（A 慢 B 快）→ 结果丢弃为
   * cancelled（预算不退还——按「发出请求」计，T037 §9 口径；缓存写入由调用方的 apply 守卫）。 */
  const request = async function request(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await requestInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* Issue 列表分页（T032；specs/community.md §8「Issues 列表含 PR、按更新时间降序、state=all、
   * 处理 Link 头与页间重复」，specs/community-bridge-contract.md §6 community_list）：
   * 输入规范化缺省 state=all / sort=updated / direction=desc / page=1 / perPage=50；
   * page 为正整数 ≤500（契约上限），其余枚举与 perPage 白名单仍由 request() 校验（非法零请求）。
   * 单页结果：items 为归一摘要（删除记录跳过），hasNext/totalPages 由 Link 头推算
   * （有 next 但本页归一后为空 → hasNext=false 且 stoppedEarly，防无限翻页）；
   * totalPages 缺失为 null（「未完整总数」，UI 可显示页数未知）。
 * 跨页累积用模块级 mergeIssuePages(prev, next)（去重、降序、2000 上限）。
 * T038：input.generation 可选守卫（形状非法 invalid_input；发出前已过期零请求，完成时过期
 * 整包丢弃为 cancelled——切帖后旧列表不覆盖新列表）。
 * T068：input.etag 可选（条件请求锚，前台同步的共享刷新用）——非空串校验后透传 request()，
 * 以 If-None-Match 发条件请求；304 由 request 收口为 {ok:true,notModified:true} 原样透传
 * （不造空 items），数据覆盖与新鲜窗续期由调用方的缓存 apply 完成。 */
  const listIssuesInner = async function listIssues(input) {
    if (input !== undefined && !isPlainObject(input)) return fail("invalid_input");
    const opts = input || {};
    for (const key of Object.keys(opts)) {
      if (!owns(LIST_ISSUE_KEYS, key)) return fail("invalid_input");
    }
    if (opts.page !== undefined && (!isPositiveInt(opts.page) || opts.page > MAX_PAGE)) return fail("invalid_input");
    const query = {
      state: opts.state !== undefined ? opts.state : "all",
      sort: opts.sort !== undefined ? opts.sort : "updated",
      direction: opts.direction !== undefined ? opts.direction : "desc",
      page: opts.page !== undefined ? opts.page : 1,
      per_page: opts.perPage !== undefined ? opts.perPage : DEFAULT_PER_PAGE,
    };
    if (opts.since !== undefined) query.since = opts.since;   /* B-A：增量同步锚（SINCE_RE 在 request 校验） */
    /* etag:null（etagOf 无锚的缺省值）按缺席处理；其余非法形状仍由 request 校验为 invalid_input。 */
    const result = await request({ endpoint: "issues", query: query, etag: opts.etag === null ? undefined : opts.etag });
    if (!result.ok || result.notModified) return result;   /* 304 与失败原样透传，不造空 items */
    if (!Array.isArray(result.data)) return fail("bad_json", result.status);   /* 整页非数组 */
    const items = [];
    for (const raw of result.data) {
      const summary = normalizeIssueSummary(raw);
      if (summary !== null) items.push(summary);
    }
    const links = parseLinkHeader(result.headers.link);
    const lastPage = links.last !== undefined ? pageFromLinkUrl(links.last) : null;
    const hasLinkNext = links.next !== undefined;
    return {
      ok: true,
      status: result.status,
      items: items,
      page: query.page,
      perPage: query.per_page,
      hasNext: hasLinkNext && items.length > 0,
      totalPages: lastPage,
      stoppedEarly: hasLinkNext && items.length === 0,
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
      headers: result.headers,
    };
  };
  const listIssues = async function listIssues(input) {
    const gen = input !== undefined && isPlainObject(input) ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await listIssuesInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* B-A（2026-12-29）全仓索引 pulls 车道（community_index 专用；specs/community-bridge-contract.md §6.2）：
   * GET /repos/<o>/<r>/pulls?state=all&sort=updated&direction=desc&page=<p>&per_page=<100>——端点 "pulls"
   * 已在 T031 白名单内，路径与查询串仍由 buildPath 逐字拼出。条目经 normalizePullMetaSummary 归一为
   * 纯元数据（{number, draft, merged, mergedAt, baseRef, headRef}），调用方交 mergePullMeta 按 number
   * 并进 issues 车道条目（形状同 enrichPullStates 的 pull 产物），不再有逐条 PR 详情补查。
   * 输入严格键 {page?, perPage?, etag?, generation?}（perPage ∈ {25,50,100}，page ≤500）；304 原样
   * 透传（notModified:true，不造空 items）；分页投影与 listIssues 同口径（Link 头推算 hasNext/totalPages）。
   * generation 守卫与 listIssues 同款。 */
  const listPullsInner = async function listPulls(input) {
    if (input !== undefined && !isPlainObject(input)) return fail("invalid_input");
    const opts = input || {};
    for (const key of Object.keys(opts)) {
      if (!owns(LIST_PULL_KEYS, key)) return fail("invalid_input");
    }
    if (opts.page !== undefined && (!isPositiveInt(opts.page) || opts.page > MAX_PAGE)) return fail("invalid_input");
    const query = {
      state: "all",
      sort: "updated",
      direction: "desc",
      page: opts.page !== undefined ? opts.page : 1,
      per_page: opts.perPage !== undefined ? opts.perPage : DEFAULT_PER_PAGE,
    };
    const result = await request({ endpoint: "pulls", query: query, etag: opts.etag === null ? undefined : opts.etag });
    if (!result.ok || result.notModified) return result;
    if (!Array.isArray(result.data)) return fail("bad_json", result.status);
    const items = [];
    for (const raw of result.data) {
      const meta = normalizePullMetaSummary(raw);
      if (meta !== null) items.push(meta);
    }
    const links = parseLinkHeader(result.headers.link);
    const lastPage = links.last !== undefined ? pageFromLinkUrl(links.last) : null;
    const hasLinkNext = links.next !== undefined;
    return {
      ok: true,
      status: result.status,
      items: items,
      page: query.page,
      perPage: query.per_page,
      hasNext: hasLinkNext && items.length > 0,
      totalPages: lastPage,
      stoppedEarly: hasLinkNext && items.length === 0,
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
    };
  };
  const listPulls = async function listPulls(input) {
    const gen = input !== undefined && isPlainObject(input) ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await listPullsInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* PR 详情按需查询（T033；specs/community.md §8「缺 merged_at 时按需查详情」）：
   * 走 T031 的 request({endpoint:"pull", number})（路径 /repos/<owner>/<repo>/pulls/<n>，无新端点）；
   * 成功归一为 { ok:true, status, number, kind:"pull", state:"merged"|"closed"|"open"|"unknown",
   * merged, draft, mergedAt, baseRef, headRef }；404 → { ok:false, error:"not_pull" }（该编号不是 PR）；
   * invalid_input／限流／网络等其它失败原样透传 request 的结构化错误。 */
  const resolvePull = async function resolvePull(number) {
    const result = await request({ endpoint: "pull", number: number });
    if (!result.ok) {
      if (result.error === "not_found") return { ok: false, error: "not_pull" };
      return result;
    }
    return Object.assign({ ok: true, status: result.status, number: number }, normalizePullDetail(result.data));
  };

  /* PR 入口一次聚合（T071；specs/community.md §7「PR 入口」）：
   * ① request({endpoint:"pull", number}) 取 PR 详情（每次打开至多两笔请求的第一笔）；
   * ② request({endpoint:"pullReviews", number, query:{per_page:100}}) 取评审一页（第二笔）——
   *    任一腿失败原样透传结构化错误（整块降级由页面文案收口，绝不自动重试）。
   * 成功 { ok:true, status, number, entry, links, etag, rateLimit, fetchedAt }：entry 为
   * pullEntryMeta 抽取的白名单字段＋summarizePullReviews 评审摘要；links 为 pullEntryLinks
   * 常量拼装结果（「查看变更」恒在，「比较页」仅同仓且 ref 过白名单）——API 回包里的任何
   * URL 字段都不进入结果。输入严格键 {issue, generation?}；generation 守卫与 getTopic 同款。 */
  const getPullEntryInner = async function getPullEntry(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(PULL_ENTRY_KEYS, key)) return fail("invalid_input");
    }
    if (!isPositiveInt(input.issue)) return fail("invalid_input");
    const result = await request({ endpoint: "pull", number: input.issue });
    if (!result.ok || result.notModified) return result;
    if (!isPlainObject(result.data)) return fail("bad_json", result.status);
    const verdict = normalizePullDetail(result.data);
    const entry = pullEntryMeta(result.data, verdict);
    const reviewResult = await request({ endpoint: "pullReviews", number: input.issue, query: { per_page: PULL_REVIEW_PAGE } });
    if (!reviewResult.ok || reviewResult.notModified) return reviewResult;
    if (!Array.isArray(reviewResult.data)) return fail("bad_json", reviewResult.status);
    entry.reviews = summarizePullReviews(reviewResult.data);
    return {
      ok: true,
      status: result.status,
      number: input.issue,
      entry: entry,
      links: pullEntryLinks(input.issue, entry),
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
    };
  };
  const getPullEntry = async function getPullEntry(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await getPullEntryInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* 分段计数（SPEC2 §5；community_counts 工具的客户端方法）：
   * 4 笔 GET /search/issues（q＝repo:<固定仓库> type:issue｜type:issue is:open｜type:pr｜
   * type:pr is:open，各 page=1&per_page=1）按 COUNTS_LEG_ORDER 串行走 requestInner 的 search
   * 内部通道（search 预算桶、令牌链、重定向白名单、大小上限、状态码映射全部复用既有管线）。
   * 总数＝响应体 total_count（incomplete_results 为真视为不可靠，改法原因见 COUNTS_LEG_PATHS
   * 注释）。派生 all=issues+prs、open=issues open+prs open、closed=all−open（负数钳 0）。
   * 任一笔失败整体回该笔的结构化失败（不半截、不造部分计数）。成功
   * { ok:true, status, counts:{all,issues,prs,open,closed}, rateLimit, fetchedAt }（rateLimit 取
   * 末笔的安全头子集投影）。输入严格键 {generation?}；generation 守卫与 getTopic 同款
   * （形状非法 invalid_input；发出前已过期零请求，完成时过期整包丢弃为 cancelled）。 */
  const getCountsInner = async function getCounts(input) {
    if (input !== undefined && !isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input || {})) {
      if (!owns(COUNTS_KEYS, key)) return fail("invalid_input");
    }
    let status = 0;
    let rateLimit = null;
    let fetchedAt = null;
    const totals = {};
    for (const name of COUNTS_LEG_ORDER) {
      const result = await requestInner({}, { budget: "search", path: COUNTS_LEG_PATHS[name] });
      if (!result.ok || result.notModified) return result;
      const total = countsTotalFromBody(result.data);
      if (total === null) return fail("bad_json", result.status);
      totals[name] = total;
      status = result.status;
      rateLimit = projectRateLimit(result.headers.rateLimit);
      fetchedAt = new Date(now()).toISOString();
    }
    const all = totals.issuesAll + totals.prsAll;
    const open = totals.issuesOpen + totals.prsOpen;
    return {
      ok: true,
      status: status,
      counts: {
        all: all,
        issues: totals.issuesAll,
        prs: totals.prsAll,
        open: open,
        closed: Math.max(0, all - open),
      },
      rateLimit: rateLimit,
      fetchedAt: fetchedAt,
    };
  };
  const getCounts = async function getCounts(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await getCountsInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* 批量按需补全 PR 状态（T033；详情上限 30，specs/community.md §8）：
   * 对 items 里 needsPullLookup 的条目（closed 且 merged_at 字段缺失）逐个 resolvePull（串行），
   * 成功结果交 mergePullMeta 按编号合并；任一失败只影响该条（保持 unknown），不影响其它；
   * 待查号去重，请求次数超 maxLookups（缺省 30，正整数）即停并标 lookupsTruncated。
   * 返回 { ok:true, items, lookedUp(成功补全条数), lookupsTruncated }；
   * items 非数组、maxLookups 非正整数或选项键白名单外 → invalid_input，零请求不抛。 */
  const enrichPullStates = async function enrichPullStates(items, options) {
    if (!Array.isArray(items)) return fail("invalid_input");
    const opts = isPlainObject(options) ? options : {};
    for (const key of Object.keys(opts)) {
      if (key !== "maxLookups") return fail("invalid_input");
    }
    const maxLookups = opts.maxLookups !== undefined ? opts.maxLookups : MAX_PULL_LOOKUPS;
    if (!isPositiveInt(maxLookups)) return fail("invalid_input");
    const pending = [];
    for (const item of items) {
      if (!isPlainObject(item) || !isPositiveInt(item.number)) continue;
      if (normalizeState(item).needsPullLookup && pending.indexOf(item.number) < 0) pending.push(item.number);
    }
    const lookupsTruncated = pending.length > maxLookups;
    const details = [];
    let lookedUp = 0;
    let attempts = 0;
    for (const number of pending) {
      if (attempts >= maxLookups) break;
      attempts += 1;
      const detail = await resolvePull(number);
      if (detail.ok) { details.push(detail); lookedUp += 1; }
    }
    const merged = mergePullMeta(items, details);
    return { ok: true, items: merged.items, lookedUp: lookedUp, lookupsTruncated: lookupsTruncated };
  };

  /* 评论分页（T034；specs/community.md §8「评论分页含 review 行评论的区分」）：
   * kind 必填（"issue"|"pull"，由调用方按 T033 的 kind 给出，无缺省）；
   * includeReview===true 且 kind==="pull" 时普通评论走 issueComments、review 行评论另走 pullComments
   * （两路各自分页，同一页号与每页数）；kind==="issue" 时 includeReview 忽略、不产生第二路请求。
   * 单页成功返回：items 为归一评论（缺 id/非对象整条跳过），hasNext/totalPages/stoppedEarly 语义与 T032 一致；
   * deduped/truncated 是本页经 mergeCommentPages([], items) 的单页结果（跨页累积由调用方链式合并）；
   * 顶层 status/etag/rateLimit/fetchedAt 取普通评论路响应；review 只给 { items, page, hasNext }。
   * 任一路失败（含 review 路）原样透传 request 的结构化错误，绝不抛。
   * T038：input.generation 可选守卫（同 listIssues——整页结果在完成时过期即整体丢弃）。 */
  const listCommentsInner = async function listComments(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(LIST_COMMENT_KEYS, key)) return fail("invalid_input");
    }
    if (!isPositiveInt(input.issue)) return fail("invalid_input");
    if (input.page !== undefined && (!isPositiveInt(input.page) || input.page > MAX_PAGE)) return fail("invalid_input");
    if (input.perPage !== undefined && (typeof input.perPage !== "number" || PER_PAGE_VALUES.indexOf(input.perPage) < 0)) return fail("invalid_input");
    if (input.includeReview !== undefined && typeof input.includeReview !== "boolean") return fail("invalid_input");
    if (typeof input.kind !== "string" || COMMENT_KINDS.indexOf(input.kind) < 0) return fail("invalid_input");
    const page = input.page !== undefined ? input.page : 1;
    const perPage = input.perPage !== undefined ? input.perPage : DEFAULT_PER_PAGE;
    const query = { page: page, per_page: perPage };
    const result = await request({ endpoint: "issueComments", number: input.issue, query: query });
    if (!result.ok || result.notModified) return result;
    if (!Array.isArray(result.data)) return fail("bad_json", result.status);
    const items = [];
    for (const raw of result.data) {
      const comment = normalizeComment(raw);
      if (comment !== null) items.push(comment);
    }
    const merged = mergeCommentPages([], items);
    const links = parseLinkHeader(result.headers.link);
    const lastPage = links.last !== undefined ? pageFromLinkUrl(links.last) : null;
    const hasLinkNext = links.next !== undefined;
    const out = {
      ok: true,
      status: result.status,
      items: merged.items,
      page: page,
      perPage: perPage,
      hasNext: hasLinkNext && merged.items.length > 0,
      totalPages: lastPage,
      stoppedEarly: hasLinkNext && merged.items.length === 0,
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
      review: null,
      deduped: merged.deduped,
      truncated: merged.truncated,
    };
    if (input.kind === "pull" && input.includeReview === true) {
      const reviewResult = await request({ endpoint: "pullComments", number: input.issue, query: query });
      if (!reviewResult.ok || reviewResult.notModified) return reviewResult;
      if (!Array.isArray(reviewResult.data)) return fail("bad_json", reviewResult.status);
      const reviewItems = [];
      for (const raw of reviewResult.data) {
        const comment = normalizeComment(raw);
        if (comment !== null) reviewItems.push(comment);
      }
      const reviewLinks = parseLinkHeader(reviewResult.headers.link);
      out.review = {
        items: reviewItems,
        page: page,
        hasNext: reviewLinks.next !== undefined && reviewItems.length > 0,
      };
    }
    return out;
  };
  const listComments = async function listComments(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await listCommentsInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* 末条定位（T034「末条可定位」）：在 maxPages（缺省 10，正整数且 ≤500）页内逐页扫普通评论流
   * （单流单请求/页），找到含 commentId 的页即返回 { ok:true, page, index, total }
   * （index 为该页归一 items 中的下标，total=已发请求数=命中页号）；
   * 流提前走完（hasNext=false 仍未命中）→ { ok:false, error:"not_found" }；
   * 扫满 maxPages 仍未找到 → { ok:false, error:"not_found", scannedPages:maxPages }；
   * 非法输入（issue/commentId 非正整数、kind 非法、maxPages 越界）→ invalid_input 且零请求；
   * 翻页途中任一请求失败（限流/网络等）原样透传。review 行评论流不在此定位（T035 详情层按需展开后本地查找）。 */
  const locateComment = async function locateComment(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(LOCATE_COMMENT_KEYS, key)) return fail("invalid_input");
    }
    if (!isPositiveInt(input.issue)) return fail("invalid_input");
    if (!isPositiveInt(input.commentId)) return fail("invalid_input");
    if (typeof input.kind !== "string" || COMMENT_KINDS.indexOf(input.kind) < 0) return fail("invalid_input");
    const maxPages = input.maxPages !== undefined ? input.maxPages : MAX_LOCATE_PAGES;
    if (!isPositiveInt(maxPages) || maxPages > MAX_PAGE) return fail("invalid_input");
    for (let page = 1; page <= maxPages; page += 1) {
      const result = await listComments({ issue: input.issue, page: page, kind: input.kind });
      if (!result.ok) return result;
      for (let index = 0; index < result.items.length; index += 1) {
        if (result.items[index].id === input.commentId) {
          return { ok: true, page: page, index: index, total: page };
        }
      }
      if (!result.hasNext) return { ok: false, error: "not_found" };
    }
    return { ok: false, error: "not_found", scannedPages: maxPages };
  };

  /* 末条锚点（T034「末条可定位」的取末条入口）：先取第 1 页——空即零评论 { ok:true, comment:null }；
   * 第 1 页无下一页直接用其末条；有下一页时优先按 Link 的 last 直达末页（共 2 次请求）；
   * Link 不可用（无 last 或 last 页被清空）退化为逐页向前走到末页（受 maxPages 限制），
   * 每步只认最后一个非空页的末条（服务端对越界页回空数组且无 Link）。
   * maxPages 用尽仍有下一页 → { ok:false, error:"not_found", scannedPages }；失败原样透传。 */
  const lastCommentAnchor = async function lastCommentAnchor(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(LAST_ANCHOR_KEYS, key)) return fail("invalid_input");
    }
    if (!isPositiveInt(input.issue)) return fail("invalid_input");
    if (typeof input.kind !== "string" || COMMENT_KINDS.indexOf(input.kind) < 0) return fail("invalid_input");
    const maxPages = input.maxPages !== undefined ? input.maxPages : MAX_LOCATE_PAGES;
    if (!isPositiveInt(maxPages) || maxPages > MAX_PAGE) return fail("invalid_input");
    const anchorOf = (result) => ({
      ok: true,
      comment: result.items[result.items.length - 1],
      page: result.page,
      index: result.items.length - 1,
    });
    const first = await listComments({ issue: input.issue, page: 1, kind: input.kind });
    if (!first.ok) return first;
    if (first.items.length === 0) return { ok: true, comment: null };
    if (!first.hasNext) return anchorOf(first);
    let requests = 1;
    if (first.totalPages !== null && first.totalPages > 1) {
      const last = await listComments({ issue: input.issue, page: first.totalPages, kind: input.kind });
      requests += 1;
      if (!last.ok) return last;
      if (last.items.length > 0) return anchorOf(last);
      /* Link 指向的末页已被清空（评论被删）：从末页前一轮往回找最后一个非空页（总请求受 maxPages 限制）。 */
      for (let page = first.totalPages - 1; page >= 2 && requests < maxPages; page -= 1) {
        const back = await listComments({ issue: input.issue, page: page, kind: input.kind });
        requests += 1;
        if (!back.ok) return back;
        if (back.items.length > 0) return anchorOf(back);
      }
      return { ok: false, error: "not_found", scannedPages: requests };
    }
    let best = first;
    let more = first.hasNext;   /* 以最后取到页的 hasNext 为准（best 可能停在更早的非空页） */
    for (let page = 2; page <= maxPages && more; page += 1) {
      const next = await listComments({ issue: input.issue, page: page, kind: input.kind });
      requests += 1;
      if (!next.ok) return next;
      if (next.items.length > 0) best = next;
      more = next.hasNext;
    }
    if (more) return { ok: false, error: "not_found", scannedPages: requests };
    return anchorOf(best);
  };

  /* 话题详情一次聚合（T035；specs/community.md §8「详情 30、文本 10MB」与外链限本仓库）：
   * ① request({endpoint:"issue", number}) 取正文与元数据（404 → not_found、坏 JSON → bad_json、
   *    归一失败同样按 bad_json 收口，全结构化不抛）；
   * ② 记录带 pull_request 标记（normalizeState 判 kind:"pull"）时 resolvePull 补 PR 元数据，
   *    任何失败（含 404/限流/网络）不致命，pull 降级 null；
   * ③ withComments===true 时按 T034 listComments 取一页评论（kind 随话题判定、commentsPage 透传为
   *    page、includeReview 仅 PR 生效）；评论路失败同样不致命，comments 降级 null（详情主体照常返回，
   *    UI 可另用 listComments 单独重试评论）。
   * 输入键白名单 {issue, withComments, commentsPage, includeReview}；issue 非正整数等非法输入
   * → invalid_input 且零请求。成功返回 { ok:true, status, topic, links, etag, fetchedAt, comments? }：
   * topic 为 normalizeTopic 归一结果；links 为 topicLinks（original + #comments，恒指向本仓库）；
   * comments 键仅在与请求评论时存在（成功为 listComments 的完整结果，失败为 null）。
   * T038：input.generation 可选守卫——聚合完成时已过期则整包（topic/links/comments）丢弃为
   * cancelled，防止切帖后旧详情覆盖新详情。 */
  const getTopicInner = async function getTopic(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(TOPIC_KEYS, key)) return fail("invalid_input");
    }
    if (!isPositiveInt(input.issue)) return fail("invalid_input");
    if (input.withComments !== undefined && typeof input.withComments !== "boolean") return fail("invalid_input");
    if (input.commentsPage !== undefined && (!isPositiveInt(input.commentsPage) || input.commentsPage > MAX_PAGE)) return fail("invalid_input");
    if (input.includeReview !== undefined && typeof input.includeReview !== "boolean") return fail("invalid_input");
    const result = await request({ endpoint: "issue", number: input.issue });
    if (!result.ok || result.notModified) return result;
    const verdict = normalizeState(result.data);
    let pull = null;
    if (verdict.kind === "pull") {
      const detail = await resolvePull(input.issue);
      pull = detail.ok ? detail : null;
    }
    const topic = normalizeTopic(result.data, pull);
    if (topic === null) return fail("bad_json", result.status);
    const out = {
      ok: true,
      status: result.status,
      topic: topic,
      links: topicLinks(input.issue),
      etag: result.headers.etag,
      fetchedAt: new Date(now()).toISOString(),
    };
    if (input.withComments === true) {
      const commentsResult = await listComments({
        issue: input.issue,
        kind: verdict.kind,
        page: input.commentsPage,
        includeReview: input.includeReview,
      });
      out.comments = commentsResult.ok && !commentsResult.notModified ? commentsResult : null;
    }
    return out;
  };
  const getTopic = async function getTopic(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await getTopicInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* 全仓搜索（T041；specs/community-bridge-contract.md §6.2「搜索客户端契约」；FIX-009 起
   * 覆盖 PR）：
   * GET /search/issues，查询串由常量前置仓库限定（repo:<固定仓库> [is:issue|is:pr] [state:<s>]），
   * 搜索词只作为一个项追加、经 encodeURIComponent 整体编码（引号/括号/+/＃/@/反斜杠/emoji/CJK
   * 均安全），不改写仓库限定——含 repo: 限定符（SEARCH_REPO_QUALIFIER_RE，与页面同一正则）的
   * 输入一律 invalid_input 零请求、不耗预算；搜索接口走独立 search 预算桶（约 10 次/分钟），
   * 复用 requestInner 既有管线（重定向白名单、大小上限、状态码映射、限流头），公开 request()
   * 白名单不放宽。输入严格键 {q, kind?, state?, page?, perPage?, generation?}：q 去空白后
   * 1..256、无控制字符；kind ∈ all|issue|pr，缺省 all——all 不附加类型限定符（话题与 PR 都
   * 搜，FIX-009 前 默认硬拼 is:issue 致全仓搜索永远搜不到 PR）、issue 追加 is:issue、pr 追加
   * is:pr；固定仓库限定符永远前置，任何 kind 都不改变搜索范围（服务端权限面不扩大）。
   * state ∈ all|open|closed（open/closed 追加 state: 限定符，all 不加）；page 1..10、
   * perPage ∈ {25,50,100} 缺省 50。类型冲突规则（写死、有测）：q 里用户自带的 is:issue／is:pr
   * 等类型限定符原样透传、不剥不改（剥改＝悄悄改用户意图）；kind 限定符追加在用户词之后，
   * 与用户限定符冲突（如 kind:"pr" 而 q 带 is:issue，或 q 同时带 is:issue is:pr）时由 GitHub
   * 的 AND 语义得到空结果集，按普通空结果如实呈现（ok:true、items 空），不当错误更不静默
   * 改写输入。响应 {total_count, incomplete_results, items}
   * 的 items 经 normalizeIssueSummary 归一（删除记录跳过），并按「仓库 slug＋帖号」去重——
   * 同页重复记录保留首见（服务端序＝相关序）、丢弃数计入 deduped；slug 取 raw.repository_url
   * 的 path 末两段（缺失或非法按空串，等价仅按帖号去重）。PR 状态归一沿用既有纯函数
   * normalizeState/classifyPull（merged_at 非空→merged；closed 且 merged_at 明确 null→closed；
   * 字段缺失→unknown 不猜，extension 层 enrich；draft 照原样携带）。成功
   * {ok:true, status, items, q, kind, page, perPage, totalCount:number|null, incompleteResults:boolean,
   *  hasNext, totalPages:number|null, deduped:number, etag, rateLimit, fetchedAt}：hasNext 优先 Link 头的 next
   * （本页归一后为空则 false），无 Link 时按 totalCount 兜底（page*perPage < totalCount）；
   * totalPages 优先 Link 的 last，否则按 totalCount 上取整（无 totalCount 为 null）。
   * 失败与读链同款结构化错误（422 全限定符 → http_error/client；坏 JSON → bad_json；
   * 本地预算拒绝 {ok:false, error:"rate_limited", local:true, gateState:"budget", retryAt, resetAt}）。
   * input.generation 守卫与 listIssues 同款（形状非法 invalid_input；发出前已过期零请求，
   * 完成时过期整包丢弃为 cancelled）。 */
  const searchIssuesInner = async function searchIssues(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(SEARCH_KEYS, key)) return fail("invalid_input");
    }
    if (typeof input.q !== "string") return fail("invalid_input");
    const q = input.q.trim();
    if (q === "" || q.length > SEARCH_MAX_QUERY_LENGTH) return fail("invalid_input");
    if (/[\u0000-\u001f\u007f]/.test(q)) return fail("invalid_input");
    if (SEARCH_REPO_QUALIFIER_RE.test(q)) return fail("invalid_input");   /* 覆盖 repo 尝试：零请求 */
    if (input.kind !== undefined && SEARCH_KIND_VALUES.indexOf(input.kind) < 0) return fail("invalid_input");
    if (input.state !== undefined && STATE_VALUES.indexOf(input.state) < 0) return fail("invalid_input");
    if (input.page !== undefined && (!isPositiveInt(input.page) || input.page > SEARCH_MAX_PAGE)) return fail("invalid_input");
    if (input.perPage !== undefined && (typeof input.perPage !== "number" || PER_PAGE_VALUES.indexOf(input.perPage) < 0)) return fail("invalid_input");
    const kind = input.kind !== undefined ? input.kind : "all";
    const state = input.state !== undefined ? input.state : "all";
    const page = input.page !== undefined ? input.page : 1;
    const perPage = input.perPage !== undefined ? input.perPage : DEFAULT_PER_PAGE;
    let qualifier = SEARCH_REPO_QUALIFIER;
    if (kind === "issue" || kind === "pr") qualifier += " is:" + kind;   /* all 不附加——话题与 PR 都搜 */
    if (state === "open" || state === "closed") qualifier += " state:" + state;
    const path = SEARCH_PATH + "?q=" + encodeURIComponent(qualifier + " " + q) +
      "&page=" + page + "&per_page=" + perPage;
    const result = await requestInner({ endpoint: "searchIssues" }, { budget: "search", path: path });
    if (!result.ok || result.notModified) return result;
    if (!isPlainObject(result.data) || !Array.isArray(result.data.items)) return fail("bad_json", result.status);
    /* 按「仓库 slug＋帖号」去重：首见保留（服务端序＝相关序），后见重复丢弃计入 deduped。
     * slug 只从记录自带 repository_url 的 path 末两段取（纯解析、零请求）；缺失按空串，
     * 固定仓库搜索下等价仅按帖号去重，不同仓同号不会被误并。 */
    const seen = new Map();
    const items = [];
    let deduped = 0;
    for (const raw of result.data.items) {
      const summary = normalizeIssueSummary(raw);
      if (summary === null) continue;
      const slug = searchRepoSlugOf(raw);
      const dedupKey = slug + "#" + summary.number;
      if (seen.has(dedupKey)) { deduped += 1; continue; }
      seen.set(dedupKey, true);
      items.push(summary);
    }
    const rawTotal = result.data.total_count;
    const totalCount = typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : null;
    const incompleteResults = result.data.incomplete_results === true;
    const links = parseLinkHeader(result.headers.link);
    const hasLinkNext = links.next !== undefined;
    const lastFromLink = links.last !== undefined ? pageFromLinkUrl(links.last) : null;
    const hasNext = hasLinkNext ? items.length > 0 : (totalCount !== null && page * perPage < totalCount);
    const totalPages = lastFromLink !== null ? lastFromLink
      : (totalCount !== null && totalCount > 0 ? Math.ceil(totalCount / perPage) : null);
    return {
      ok: true,
      status: result.status,
      items: items,
      q: q,
      kind: kind,
      page: page,
      perPage: perPage,
      totalCount: totalCount,
      incompleteResults: incompleteResults,
      hasNext: hasNext,
      totalPages: totalPages,
      deduped: deduped,
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
    };
  };
  const searchIssues = async function searchIssues(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await searchIssuesInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  /* 我的参与取数（T064；specs/community.md §7 卡面；community_participation 工具的客户端方法）：
   * GET /search/issues，q 只由常量拼装——「repo:<固定仓库> <qualifier><login>」（可选 state:<s>），
   * kind∈created|commented|mentioned → author:|commenter:|mentions:；不带 is:issue（参与含本人
   * 创建／评论／提及的 PR，与 community_search 的全仓话题搜索口径不同）。login 由调用方（扩展侧
   * community-participation，取自 gh 登录态）给出，这里仍按服务端字符集白名单校验——任何自由文本
   * 都进不了 q。输入严格键 {kind, login, state?, page?, perPage?, generation?}；page 1..10、
   * perPage ∈ {25,50,100} 缺省 50；走 search 预算桶，复用 requestInner 既有管线（重定向白名单、
   * 大小上限、状态码映射、限流头），公开 request() 白名单不放宽。响应 shaping 与 searchIssues
   * 同口径（items 归一、totalCount/incompleteResults/hasNext/totalPages 的 Link 优先与兜底），
   * 另回显 kind（服务端已校验的枚举，非身份数据）。generation 守卫与 searchIssues 同款。 */
  const searchParticipationInner = async function searchParticipation(input) {
    if (!isPlainObject(input)) return fail("invalid_input");
    for (const key of Object.keys(input)) {
      if (!owns(PARTICIPATION_KEYS, key)) return fail("invalid_input");
    }
    if (typeof input.kind !== "string" || PARTICIPATION_KINDS.indexOf(input.kind) < 0) return fail("invalid_input");
    if (typeof input.login !== "string" || !PARTICIPATION_LOGIN_RE.test(input.login)) return fail("invalid_input");
    if (input.state !== undefined && STATE_VALUES.indexOf(input.state) < 0) return fail("invalid_input");
    if (input.page !== undefined && (!isPositiveInt(input.page) || input.page > SEARCH_MAX_PAGE)) return fail("invalid_input");
    if (input.perPage !== undefined && (typeof input.perPage !== "number" || PER_PAGE_VALUES.indexOf(input.perPage) < 0)) return fail("invalid_input");
    const state = input.state !== undefined ? input.state : "all";
    const page = input.page !== undefined ? input.page : 1;
    const perPage = input.perPage !== undefined ? input.perPage : DEFAULT_PER_PAGE;
    let qualifier = SEARCH_REPO_QUALIFIER + " " + PARTICIPATION_QUALIFIERS[input.kind] + input.login;
    if (state === "open" || state === "closed") qualifier += " state:" + state;
    const path = SEARCH_PATH + "?q=" + encodeURIComponent(qualifier) +
      "&page=" + page + "&per_page=" + perPage;
    const result = await requestInner({ endpoint: "searchIssues" }, { budget: "search", path: path });
    if (!result.ok || result.notModified) return result;
    if (!isPlainObject(result.data) || !Array.isArray(result.data.items)) return fail("bad_json", result.status);
    const items = [];
    for (const raw of result.data.items) {
      const summary = normalizeIssueSummary(raw);
      if (summary !== null) items.push(summary);
    }
    const rawTotal = result.data.total_count;
    const totalCount = typeof rawTotal === "number" && Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : null;
    const incompleteResults = result.data.incomplete_results === true;
    const links = parseLinkHeader(result.headers.link);
    const hasLinkNext = links.next !== undefined;
    const lastFromLink = links.last !== undefined ? pageFromLinkUrl(links.last) : null;
    const hasNext = hasLinkNext ? items.length > 0 : (totalCount !== null && page * perPage < totalCount);
    const totalPages = lastFromLink !== null ? lastFromLink
      : (totalCount !== null && totalCount > 0 ? Math.ceil(totalCount / perPage) : null);
    return {
      ok: true,
      status: result.status,
      items: items,
      kind: input.kind,
      page: page,
      perPage: perPage,
      totalCount: totalCount,
      incompleteResults: incompleteResults,
      hasNext: hasNext,
      totalPages: totalPages,
      etag: result.headers.etag,
      rateLimit: projectRateLimit(result.headers.rateLimit),
      fetchedAt: new Date(now()).toISOString(),
    };
  };
  const searchParticipation = async function searchParticipation(input) {
    const gen = isPlainObject(input) && input.generation !== undefined ? input.generation : undefined;
    if (gen !== undefined && !isGenerationSpec(gen)) return fail("invalid_input");
    if (generationExpired(gen)) return cancelledResult();
    const result = await searchParticipationInner(input);
    return generationExpired(gen) ? cancelledResult() : result;
  };

  return Object.freeze({
    request: request,
    listIssues: listIssues,
    listPulls: listPulls,
    resolvePull: resolvePull,
    getPullEntry: getPullEntry,
    getCounts: getCounts,
    enrichPullStates: enrichPullStates,
    listComments: listComments,
    locateComment: locateComment,
    lastCommentAnchor: lastCommentAnchor,
    listRecentComments: listRecentComments,
    getTopic: getTopic,
    searchIssues: searchIssues,
    searchParticipation: searchParticipation,
  });
}

/* 惰性单例：模块加载绝不建客户端、零请求；首次调用本函数才创建（options 只认首次）。 */
let sharedClient = null;
function getGithubClient(options) {
  if (!sharedClient) sharedClient = createGithubClient(options);
  return sharedClient;
}

module.exports = {
  createGithubClient,
  getGithubClient,
  createDefaultTransport,
  parseLinkHeader,
  mergeIssuePages,
  normalizeState,
  mergePullMeta,
  normalizePullMetaSummary,
  normalizeComment,
  mergeCommentPages,
  normalizeTopic,
  normalizeAuthorAssociation,
  normalizeLabelColors,
  countsTotalFromBody,
  topicLinks,
  isRepoUrl,
  hasRepoWebPrefix,
  repoSlugMatches,
  pullEntryMeta,
  pullEntryLinks,
  summarizePullReviews,
  compareRefOk,
  createRateGate,
  classifyFailure,
  formatReset,
  createRequestPool,
  createGeneration,
  createReadScope,
  CONSTANTS,
  RATE_CONSTANTS,
  SEARCH_RATE,
  FAILURE_TEXTS,
};
