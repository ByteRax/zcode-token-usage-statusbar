"use strict";
/* 社区讨论 · 扩展挂载模块（specs/community.md §4；跨进程契约见 specs/community-bridge-contract.md）。
 * 职责：视图 community 的注册（views.register("community") 全插件只此一处）、实例打开／关闭登记、
 * 页面就绪登记（community_ready）、偏好投影读取与 CAS 写（community_preferences／community_settings；
 * preferences.json 的唯一写入者是 community-preferences.cjs，本模块只经它读写）、
 * 视图工具层（契约 §6／§6.1／§6.2）：读链（列表／详情／评论／动态／分段计数）、认证、写入（话题／评论／
 * Reaction）、草稿与状态。数据与校验全部落在各服务模块（community-github／community-auth／
 * community-write／community-cache），本模块只做入参严格化、限流闸、缓存回退、在途共享、
 * 代次丢弃与结果整形。
 * 打开请求（community-req-*，契约 §2）的消费与应答（契约 §3.2）：订阅入口既有的运行目录事件流
 * （不新建 fs.watch／周期定时器），按文件名前缀与形状／有效期校验后调用入口注入的 openView
 * （`views.open("community","app")` 字面写在 extension-main.cjs），无论成功失败都写回
 * community-ack-<requestId>.json 并删除请求文件；已就绪的活实例把 ready 位折进应答（契约 §4.3）。
 * 惰性：GitHub 客户端、缓存、认证、写入服务都在首次对应工具调用时才创建——视图未打开、页面未取数前
 * 不加载任何网络模块。读请求鉴权优先级＝OAuth 记录 token > gh 令牌（auth.readToken()，gh auth token
 * 字面量子进程取令牌，只在内存缓存）> 匿名（游客）；令牌只进请求头，不落盘、不进任何回包、日志与
 * ext-status（internal() 只透错误码／错误名，safeLog 的条目由各服务模块给出且只含码与公开 login）。
 * 读链自动鉴权（对齐参考项目 resolveLoungeReadAuth）：读工具入口（readThrough／participation／
 * comment_verify）先 await auth.autoConnect() 再取身份键——本机 gh 已登录时首笔读即带令牌、缓存
 * 落 user:<login> 桶，无需用户先点「连接 GitHub」；探测失败回匿名不抛，显式断开后本进程不再自动
 * 接入。写路径不变：发布仍须显式确认（confirmed 闸不动），community_status 恒零 gh。
 * 读链通道（契约 §6.2）：按身份隔离的缓存（过期即回、不删）→ 同键在途共享（进程级请求池）→
 * 每个视图实例一份读会话（切帖／切筛选换代丢弃迟到结果；实例关闭注销在途引用）→ 失败保留缓存并带回
 * 分类后的恢复提示。断网与限流的区分只看 kind（T037／T038 口径：离线退避期的本地拒绝 error 恒为
 * rate_limited），页面不得按 error 区分。
 * 失败边界：与行情／会话资源中心挂载模块同款——任何异常吞在本模块内（「模块禁用 + 原因」），
 * activate()/deactivate() 绝不向外抛；deactivate 同步、幂等。
 * 工具纪律：处理器任何路径都不抛（宿主把 throw 包成 isError 文本，页面识别不了，一律回结构化结果）；
 * 输入按严格对象校验，不接受任意路径、URL、命令；仓库是各服务模块内的常量，不是工具参数；
 * 工具只在视图实例内有效，不暴露给 Agent。 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createPreferences } = require("./community-preferences.cjs");

const VIEW_ID = "community";
const VIEW_ENTRY = "./extension-view-community.js";
/* 状态资源（契约 §1 通道③：扩展→页面只走 view.notify＋subscribeResource）。读取只回布尔、计数与时间戳，
 * 不含用户数据、路径或凭证。 */
const STATE_URI = "ui://zcode-token-usage-statusbar/community/state";
/* 打开请求文件族（契约 §2.1）：community-req-<seq 12 位>-<requestId 32 位十六进制>.json，与单槽 ext-open-request.json 零交集。 */
const OPEN_REQ_FILE_RE = /^community-req-(\d{12})-([0-9a-f]{32})\.json$/;
const OPEN_REQ_TTL_MS = 15000;          // 与主进程 COMMUNITY_REQ_TTL_MS 同值，各自声明不改全局常量
const OPEN_ERROR_CODES = ["not-declared", "invalid-input", "disposed", "host-unavailable", "internal"];   // 宿主错误码原样回传（契约 §3.5）
const HANDLED_MAX = 128;                // 最近处理过的 requestId 内存表上限（防同一文件被轮询拍重放）
const OPEN_SCAN_EXTRA_MAX = 2;          // FIX-013：单飞批结束后补扫轮数上限（在途触发的有界合并，持续写入不忙等）

/* ---------- 工具层常量（契约 §6／§6.2）---------- */
const ISSUE_MAX = 2147483647;           // 帖号上限：31 位有符号正整数（与 community-write 同值）
const PAGE_MAX = 500;                   // 分页页号上限
const PER_PAGES = [25, 50, 100];        // 每页条数白名单（community-github 同表）
const LIST_KEYS = ["state", "sort", "page", "perPage", "refresh"];
const LIST_STATES = ["all", "open", "closed"];
const LIST_SORTS = ["updated", "created", "comments"];
const DETAIL_KEYS = ["issue", "withComments", "commentsPage", "includeReview", "refresh"];
const COMMENT_KEYS = ["issue", "page", "perPage", "includeReview", "refresh"];
const ACTIVITY_KEYS = ["limit", "refresh"];
const ACTIVITY_MAX = 100;               // 活动池上限（specs/community.md §8）
const SEARCH_KEYS = ["q", "state", "page", "perPage", "refresh"];
const SEARCH_PAGE_MAX = 10;             // 全仓搜索页号上限（搜索接口只回前 1000 条）
const PARTICIPATION_KEYS = ["kind", "page", "perPage", "refresh"];
const PARTICIPATION_KINDS = ["created", "commented", "mentioned"];   // 与 gh.CONSTANTS.participationKinds 同表
const TOPIC_CATEGORIES = ["feedback", "feature", "bug", "discussion"];   // T070：话题分类（与 community-write 枚举同表）
const SEARCH_Q_MAX = 256;               // 搜索词长度上限（去空白后）
const SEARCH_CONTROL = /[\u0000-\u001f\u007f]/;
const LOGIN_KEYS = ["action", "confirmed"];
const LOGIN_ACTIONS = ["check", "connect", "disconnect"];
const OAUTH_KEYS = ["action", "confirmed"];
const OAUTH_ACTIONS = ["start", "poll", "cancel", "disconnect", "status"];   // T061 设备码授权动作
const DRAFT_KEYS_GET = ["key"];
const DRAFT_KEYS_SET = ["key", "title", "body"];
const PR_LOOKUP_MAX = 30;               // 列表按需补 PR 详情上限（specs/community.md §8「详情 30」）
const READ_PASSTHROUGH = ["response_too_large", "redirect_rejected"];   // 客户端类失败里原样透出的码
const OFFLINE_TEXT = { zh: "网络不可用，稍后重试", en: "network unavailable, try again later" };
/* ---------- B-A 全仓索引（community_index；契约 §2.1，2026-12-29）----------
 * 页面侧（48-filters）改为消费「全仓索引」：一次取全 issues（≤25 页 ×100）＋pulls（≤15 页 ×100，
 * 只取 PR 元数据），驻留内存并持久化进 community-cache（键 index:snapshot，重启后首屏秒开），
 * 之后由页面每 30 秒增量同步。条目形状与 community_list 完全一致（同一套 decorate／mergePullMeta）。
 * 每页每车道各存 ETag，所有刷新走条件请求（304 不计服务端限额）；增量 sync 的 since 取索引内最大
 * updated_at 向前推 30 秒（无变更时 URL 逐字稳定 → ETag 命中 304 → 零额度消耗）；触顶（issues
 * 同步 5 页取满）或游标丢失 → 整库重建回 reloaded:true；写后 invalidateAfterWrite 标脏，下一次
 * 非 force load 先增量同步。零定时器：取数只由工具调用驱动（节拍在页面侧）。 */
const INDEX_ACTIONS = ["load", "sync"];
const INDEX_PAGE_SIZE = 200;            // 回包分片大小（契约 §2.1：每页 ≤200 条）
const INDEX_PAGE_MAX = 200;             // 回包页号上限
const INDEX_PER_PAGE = 100;             // 两车道取数每页条数（GitHub 上限）
const INDEX_BUILD_ISSUES_MAX_PAGES = 25;
const INDEX_BUILD_PULLS_MAX_PAGES = 15;
const INDEX_SYNC_ISSUES_MAX_PAGES = 5;
const INDEX_SINCE_BACKOFF_MS = 30 * 1000;   // since 锚相对索引内最大 updated_at 的前推量
const INDEX_CACHE_KEY = "index:snapshot";   // community-cache 独立键前缀（跨重启快照）
const INDEX_SNAPSHOT_VERSION = 1;
const INDEX_PERSIST_MIN_INTERVAL_MS = 5 * 60 * 1000;   // 无变更的 sync 至多这么久落盘一次（只为续快照新鲜窗）
/* 提交 PR（community_pr）：入参严格键（§2.2）。 */
const PR_INPUT_KEYS = ["head", "base", "title", "body", "checklistConfirmed", "confirmed"];

function createCommunityMount(ctx, deps) {
  const d = deps || {};
  const dataPath = ctx && ctx.extension && typeof ctx.extension.dataPath === "string" ? ctx.extension.dataPath : "";
  const extensionVersion = ctx && ctx.extension && typeof ctx.extension.version === "string" ? ctx.extension.version.slice(0, 32) : "";
  const openViews = new Set();          // 已打开、未关闭的 view 实例
  const readyViews = new WeakSet();     // 已报告 community_ready 的实例
  const sessions = new WeakMap();       // view 实例 → 读会话（代次发生器＋实例读会话）
  const cacheScopes = new Map();        // 身份键 → 缓存身份视图（进程级；读请求匿名，数据跨实例共享）
  let prefs = null;
  if (dataPath) {
    try { prefs = createPreferences({ dataPath }); } catch { prefs = null; }
  }
  let registration = null;
  let active = false;
  let lastError = null;
  let unsubRuntime = null;              // 运行目录事件订阅的退订函数
  let scanning = false;                 // 单飞：同一时刻只处理一批打开请求
  let scanDirty = false;                // FIX-013：扫描在途时到达的触发合并进此标记，批末有界补扫（事件不丢）
  let deepLink = null;                  // T073：深链目标保留投影（views.open 成功后设置；null＝无目标）
  const handled = [];                   // 最近处理过的 requestId（有界）

  /* 服务单例：首次用到才 require 与创建（激活、未取数前零网络模块） */
  let auth = null;
  let writer = null;
  let drafts = null;
  let gh = null;
  let client = null;
  let gate = null;
  let pool = null;
  let cache = null;
  let participation = null;
  let local = null;
  let oauth = null;             // T061：community-oauth 单例（凭据 0600 专用文件＋设备流＋Bearer 执行器）
  let oauthSessionId = null;    // T061：单活设备码会话 id（工具层自持，页面不可见）

  function ok(extra) { return Object.assign({ ok: true }, extra || null); }
  function fail(code, extra) { return Object.assign({ ok: false, error: String(code) }, extra || null); }
  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
  function hasOnlyKeys(obj, keys) {
    const own = Object.keys(obj);
    return own.every((k) => keys.indexOf(k) >= 0);
  }
  const now = () => (typeof d.now === "function" ? d.now() : Date.now());
  /* 注入的日志绝不能打断请求链；内容来自各服务模块（它们只记错误码、端点形状与公开 login）。 */
  function safeLog(entry) {
    try {
      const logger = ctx && ctx.log;
      if (!logger || typeof logger.info !== "function") return;
      logger.info(typeof entry === "string" ? entry : JSON.stringify(entry));
    } catch { /* ignore */ }
  }
  /* 兜底错误不透出异常原文（可能含路径）：detail 只留错误码／错误名里的安全字符。 */
  const internal = (e) => fail("internal", { detail: String((e && (e.code || e.name)) || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60) });
  const iso = (ms) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
  /* 时区偏移直接取 getTimezoneOffset() 原值（契约 §6.2：勿取负）。 */
  const tzOffset = () => {
    try { return new Date().getTimezoneOffset(); } catch { return 0; }
  };

  /* ---------- 惰性服务 ---------- */
  function lazyAuth() {
    if (!auth) {
      const opts = { log: safeLog, now };
      if (typeof d.execFile === "function") opts.execFile = d.execFile;
      /* gh 可执行文件解析器（community-auth 的 createGhResolver）的环境与 fs：生产用真实
         environment／fs（PATH 找不到 gh 时回退常见安装位置，如 Dock 启动宿主缺 /opt/homebrew/bin）；
         测试经 d.env／d.fs 注入假件钉死解析结果。 */
      if (d.env && typeof d.env === "object") opts.env = d.env;
      if (d.fs && typeof d.fs === "object" && typeof d.fs.statSync === "function") opts.fs = d.fs;
      if (dataPath) opts.oauth = lazyOAuth();   // T061：OAuth 连接态优先于 gh（community-auth 零 gh 探测）
      auth = require("./community-auth.cjs").createCommunityAuth(opts);
    }
    return auth;
  }
  /* T061 OAuth 设备码授权单例（community-oauth.cjs）：GitHub Device Flow＋0600 专用凭据文件＋
   * Bearer 执行器。测试经 d.oauthTransport 注入假传输；缺 dataPath 不可用（返回 null，工具按
   * unsupported 收口）。 */
  function lazyOAuth() {
    if (!oauth) {
      if (!dataPath) return null;
      const opts = { dataPath: dataPath, log: safeLog, now };
      if (typeof d.oauthTransport === "function") opts.transport = d.oauthTransport;
      oauth = require("./community-oauth.cjs").createCommunityOAuth(opts);
    }
    return oauth;
  }
  /* Bearer 提供者（写链／上传链共用）：有 OAuth 记录返回与 execFile 同回调契约的 https 直连
   * 执行器，否则 null（回落字面量 gh，行为逐字节不变）。每次调用时求值：连接／断开即时生效。 */
  function oauthBearer() {
    if (!oauth) return null;
    const rec = oauth.record();
    return rec && typeof rec.token === "string" ? oauth.bearerExecFactory(rec.token) : null;
  }
  function lazyGh() {
    if (!gh) {
      gh = require("./community-github.cjs");
      gate = gh.createRateGate({ now });
      const opts = { rateGate: gate, log: safeLog, now };
      if (typeof d.transport === "function") opts.transport = d.transport;
      /* T061：有 OAuth 记录时读链带 Authorization: Bearer（读限流升登录档、author:<login>
       * 参与搜索可用）；无记录（游客）回落 auth.readToken()（gh 已连接时取 gh 令牌升 5000/小时，
       * 令牌只在内存）；两者皆无则 null，请求逐字节匿名。令牌绝不进回包与日志。 */
      opts.tokenGetter = async () => {
        const rec = oauth ? oauth.record() : null;
        if (rec && typeof rec.token === "string") return rec.token;   // OAuth 记录优先
        const service = lazyAuth();
        if (typeof service.readToken !== "function") return null;     // 旧注入面：匿名
        try { return await service.readToken(); } catch (e) { return null; }
      };
      /* 读链 401 且带了令牌＝服务端拒绝：清 auth 侧内存令牌缓存，后续请求回匿名。
       * 拒绝的是本次实际带的那一枚（与 tokenGetter 同一优先级）：OAuth 记录在场时被拒的是记录令牌，
       * 不动 gh 侧缓存与拒绝闸——否则仅清掉 OAuth 记录后 gh 链会被压成匿名，须再点一次连接。 */
      opts.onTokenRejected = () => {
        const rec = oauth ? oauth.record() : null;
        if (rec && typeof rec.token === "string") return;
        try { lazyAuth().clearToken(); } catch (e) { /* 清理失败不影响失败收口 */ }
      };
      client = gh.createGithubClient(opts);
      if (d.githubClient && typeof d.githubClient === "object") client = d.githubClient;   // 测试注入：预置客户端
      pool = gh.createRequestPool();   // 进程级：同键在途只发一次请求
    }
    return gh;
  }
  function lazyWriter() {
    if (!writer) {
      const opts = { auth: lazyAuth(), log: safeLog, now };
      opts.bearer = oauthBearer;   // T061：有 OAuth 记录走 Bearer 执行器，否则回落 gh
      if (typeof d.execFile === "function") opts.execFile = d.execFile;
      if (typeof d.tmpDir === "string" && d.tmpDir !== "") opts.tmpDir = d.tmpDir;
      writer = require("./community-write.cjs").createCommunityWriter(opts);
    }
    return writer;
  }
  function lazyDrafts() {
    if (!drafts) {
      if (!dataPath) return null;
      drafts = require("./community-write.cjs").createDraftStore({ dataPath, log: safeLog, now });
    }
    return drafts;
  }
  let uploads = null;
  /* 图片传输服务单例（T062）：community-upload.cjs（目标存储＋上传链）。与 lazyWriter 同款注入纪律：
   * 测试经 d.execFile 换假 gh、d.tmpDir 换临时目录；缺 dataPath 不可用（读写工具各自回 read/write_failed）。 */
  function lazyUploads() {
    if (!uploads) {
      if (!dataPath) return null;
      const opts = { dataPath: dataPath, auth: lazyAuth(), log: safeLog, now };
      opts.bearer = oauthBearer;   // T061：有 OAuth 记录走 Bearer 执行器，否则回落 gh
      if (typeof d.execFile === "function") opts.execFile = d.execFile;
      if (typeof d.tmpDir === "string" && d.tmpDir !== "") opts.tmpDir = d.tmpDir;
      uploads = require("./community-upload.cjs").createUploads(opts);
    }
    return uploads;
  }
  /* 本地收藏存储单例（T065）：community-local.cjs（按 auth.cacheKey() 分文件的收藏／已读／最近访问，
   * <dataPath>/community/local/<身份编码>.json，0600 原子写）。纯本地文件读写：构造上零网络零子进程、
   * 零定时器，没有 execFile／transport 注入点；缺 dataPath 不可用（读写工具各自回 read/write_failed）。 */
  function lazyLocal() {
    if (!local) {
      if (!dataPath) return null;
      local = require("./community-local.cjs").createCommunityLocal({ dataPath: dataPath, log: safeLog, now });
    }
    return local;
  }
  function lazyCache() {
    if (cache === null) {
      cache = dataPath ? require("./community-cache.cjs").createCommunityCache({ dataPath, now }) : false;
    }
    return cache === false ? null : cache;
  }
  /* ---------- T066 未读状态机（specs/community.md §8「数据只来自本地」，卡面「无额外网络」）----------
   * 未读＝本地已知的缺省首屏列表条目里，read 表没有、或 read 时间早于条目 updatedAt 的帖；
   * 计算只读既有 community-local.cjs（unreadRemind 开关 + read 表，按 auth.cacheKey() 分文件）
   * 与缓存身份视图的 list:all:updated:1:50 键（48/54 分片缺省参数的同一键）——全部本地文件，
   * 零 gh、零 transport、零定时器零轮询；重算只在事件点：community_list 成功回包（列表缓存
   * 更新）、community_local 本地变更（markRead／touch／清除／开关切换）、community_login（身份
   * 可能换）、activate（每代一次初算）。惰性纪律（specs/community.md §4「未取数前不加载任何
   * 网络模块」）：本代 community_local／列表工具从未被调用过（local/cache 单例缺席）就恒无未读、
   * 零服务创建零读盘——不破「激活不加载任何 GitHub 模块」钉子；热重载后圆点在页面下一次本地
   * 工具调用或列表回包时自愈。开关关（缺省）时 on=false，投影不带键＝相对基线零足迹。值变化
   * 时经既有 d.onPreferencesChanged 重写 ext-status.json（域侧既有 watcher 推帧），并 view.notify
   * 既有状态资源唤醒订阅页面——零新通道零新监听。 */
  const UNREAD_LIST_KEY = "list:all:updated:1:50";
  let unreadRemindOn = false;
  let unreadHasNew = false;
  function unreadCompute(identity) {
    const service = local;   // 只用本代已创建的服务（community_local 工具首调才建）：激活期零 require，懒加载不变量不破
    if (!service) return { on: false, has: false };
    const snap = service.get(identity);
    if (!snap || snap.ok !== true || snap.unreadRemind !== true) return { on: false, has: false };
    const scope = cache ? cacheScopeFor(identity) : null;   // 缓存缺席＝本地尚无已知动态（未取过列表）：不创建服务，恒无未读
    const hit = scope ? scope.get(UNREAD_LIST_KEY) : null;
    const data = hit && hit.hit === true && isPlainObject(hit.entry) && isPlainObject(hit.entry.data) ? hit.entry.data : null;
    const items = data && Array.isArray(data.items) ? data.items : [];
    for (const item of items) {
      if (!isPlainObject(item) || !Number.isSafeInteger(item.number) || item.number < 1) continue;
      const readTs = Object.prototype.hasOwnProperty.call(snap.read, String(item.number)) ? snap.read[String(item.number)] : null;
      if (readTs === null) return { on: true, has: true };   // 从未读过＝未读
      /* 列表缓存条目的时间键是 updated_at（client.listIssues 的缓存负载形状）；camelCase 别名防御性兼容。 */
      const updated = typeof item.updated_at === "string" ? Date.parse(item.updated_at)
        : typeof item.updatedAt === "string" ? Date.parse(item.updatedAt) : NaN;
      if (Number.isFinite(updated) && updated > readTs) return { on: true, has: true };   // 读过但之后有更新＝未读
    }
    return { on: true, has: false };
  }
  function refreshUnread() {
    try {
      if (!dataPath || !local) return;   // community_local 未用过（本代）：零创建零读，恒无未读（热重载后首个本地工具调用即恢复计算）
      const next = unreadCompute(lazyAuth().cacheKey());
      const changed = next.on !== unreadRemindOn || next.has !== unreadHasNew;
      unreadRemindOn = next.on;
      unreadHasNew = next.has;
      if (!changed || !active) return;   // 无变化不写盘不通知；停用期只记账
      if (typeof d.onPreferencesChanged === "function") { try { d.onPreferencesChanged({}); } catch { /* 投影失败不改变结果 */ } }
      for (const view of openViews) {
        if (view && typeof view.notify === "function") { try { view.notify(STATE_URI); } catch { /* 通知失败不改变结果 */ } }
      }
    } catch { /* 未读重算绝不打断工具链 */ }
  }
  /* 缓存身份视图：按 auth.cacheKey()（"guest"／"user:<login>"）分桶，账号切换不串数据；进程级记忆，停用时统一处置。 */
  function cacheScopeFor(identityKey) {
    const store = lazyCache();
    if (!store || typeof identityKey !== "string" || identityKey === "") return null;
    let scope = cacheScopes.get(identityKey);
    if (!scope) {
      const made = store.scope(identityKey);
      scope = made && made.ok === true ? made : null;
      if (scope) cacheScopes.set(identityKey, scope);
    }
    return scope;
  }

  /* 我的参与服务（T064）：连接态闸门与读链规格在 community-participation.cjs；auth 与 client
   * 复用本模块惰性单例（调用前先 lazyGh() 保证 client 在场）。 */
  function lazyParticipation() {
    if (!participation) {
      participation = require("./community-participation.cjs").createCommunityParticipation({ auth: lazyAuth(), client: client });
    }
    return participation;
  }

  /* ---------- 实例读会话（T038 接线）---------- */
  /* 每个视图实例一份读会话：readScope 登记在途请求（实例关闭时注销并丢弃无订阅请求），代次按「车道」
   * 分（list／topic／activity）：只有该车道的焦点变化（切筛选／切帖）才换代，翻页不换代，互不误伤。 */
  function sessionFor(view) {
    if (!view || typeof view !== "object") return null;
    let session = sessions.get(view);
    if (!session) {
      const lib = lazyGh();
      session = { lib, readScope: lib.createReadScope(), lanes: Object.create(null) };
      sessions.set(view, session);
    }
    return session;
  }
  function disposeSession(view) {
    const session = sessions.get(view);
    if (!session) return;
    sessions.delete(view);
    try { session.readScope.dispose(); } catch { /* ignore */ }
  }
  function laneEntry(session, lane, focus) {
    let entry = session.lanes[lane];
    if (!entry) {
      entry = session.lanes[lane] = { generation: session.lib.createGeneration(), focus: null, token: null, keys: new Set() };
    }
    if (entry.focus !== focus) {
      entry.focus = focus;
      entry.token = focus === null ? null : entry.generation.next();
      for (const key of entry.keys) session.readScope.unsubscribe(key);
      entry.keys.clear();
    }
    return entry;
  }

  /* ---------- 入参严格化 ---------- */
  function strictInput(input, keys) {
    if (!isPlainObject(input) || !hasOnlyKeys(input, keys)) return null;
    return input;
  }
  const optBool = (value, fallback) => (value === undefined ? fallback : typeof value === "boolean" ? value : null);
  const optEnum = (value, allowed, fallback) => (value === undefined ? fallback : allowed.indexOf(value) >= 0 ? value : null);
  const optInt = (value, fallback, min, max) => (value === undefined
    ? fallback
    : Number.isInteger(value) && value >= min && value <= max ? value : null);
  const validIssue = (value) => Number.isInteger(value) && value >= 1 && value <= ISSUE_MAX;

  /* ---------- 读链统一通道 ---------- */
  function resetTexts(resetMs) {
    const offset = tzOffset();
    return { zh: gh.formatReset(resetMs, now(), "zh", offset), en: gh.formatReset(resetMs, now(), "en", offset) };
  }
  /* 恢复提示：限流带恢复时刻（ISO＋中英文案）；断网类固定文案（本地退避带 retryAt）。 */
  function retryInfo(result, verdict, kind) {
    const out = {};
    let resetMs = NaN;
    if (result && typeof result.retryAt === "number" && Number.isFinite(result.retryAt)) resetMs = result.retryAt;
    else if (verdict && typeof verdict.resetAt === "string") resetMs = Date.parse(verdict.resetAt);
    if (kind === "limited" && Number.isFinite(resetMs)) {
      out.retryAt = iso(resetMs);
      out.retryText = resetTexts(resetMs);
    } else if (kind === "offline") {
      if (Number.isFinite(resetMs)) out.retryAt = iso(resetMs);
      out.retryText = { zh: OFFLINE_TEXT.zh, en: OFFLINE_TEXT.en };
    }
    return out;
  }
  /* 客户端结构化失败 → 页面错误负载。文案按 kind（textKey），error 只作页面可识别的码。
   * C02（2026-12-29 参考对齐）：auth_failed 独立成凭证过期类——code `auth_expired`、kind `auth`
   * （页面据此出「凭证已过期」专属视图与重连入口；带过令牌才可能拿到该码，匿名 401 同码但语义
   * 仍是服务端拒绝，页面统一引导重新连接）。 */
  function readFailure(result) {
    const verdict = gh.classifyFailure(result) || { kind: "client", textKey: "client", retryable: false };
    const error = result && typeof result.error === "string" ? result.error : "unknown";
    const kind = error === "auth_failed" ? "auth" : typeof verdict.textKey === "string" ? verdict.textKey : "client";
    let code;
    if (error === "cancelled" || error === "invalid_input") code = error;
    else if (error === "auth_failed") code = "auth_expired";
    else if (kind === "offline") code = error === "timeout" ? "timeout" : "network";
    else if (kind === "limited") code = result.local === true && result.gateState === "budget" ? "busy" : "rate_limited";
    else if (kind === "permission") code = "forbidden";
    else if (kind === "server") code = "server_error";
    else if (kind === "not_found") code = "not_found";
    else if (kind === "bad_json") code = "bad_json";
    else code = READ_PASSTHROUGH.indexOf(error) >= 0 ? error : "unknown";
    return Object.assign({ ok: false, error: code, kind, retryable: verdict.retryable === true }, retryInfo(result, verdict, kind));
  }
  /* 缓存条目上记录的刷新失败 → degraded 负载（保留缓存并显示恢复时间）。 */
  function lastErrorFailure(lastError) {
    const code = lastError && typeof lastError.error === "string" ? lastError.error : "unknown";
    const failure = readFailure({ ok: false, error: code, retryAt: null });
    if (lastError && typeof lastError.retryAt === "string") {
      const resetMs = Date.parse(lastError.retryAt);
      if (Number.isFinite(resetMs) && failure.kind === "limited") {
        failure.retryAt = iso(resetMs);
        failure.retryText = resetTexts(resetMs);
      }
    }
    return Object.assign({ error: code }, failure);
  }
  function cachedResponse(hit, failure) {
    const out = Object.assign({ ok: true, source: "cache", fresh: hit.fresh === true }, hit.entry.data, { fetchedAt: iso(hit.entry.fetchedAt) });
    const degraded = failure || (hit.entry.lastError ? lastErrorFailure(hit.entry.lastError) : null);
    if (degraded) {
      out.degraded = { ok: false, error: degraded.error, kind: degraded.kind, retryable: degraded.retryable === true };
      if (degraded.retryAt) out.degraded.retryAt = degraded.retryAt;
      if (degraded.retryText) out.degraded.retryText = degraded.retryText;
    }
    return out;
  }
  /* 一次读：缓存（按身份隔离）→ 请求池同键共享 → 实例读会话登记＋代次守卫 → 失败回退缓存。
   * spec = { key, lane, focus, session, refresh, run, payload, decorate }。
   * A1（2026-12-29 参考对齐「短 TTL＋ETag 条件请求」模型）：非 refresh 读命中「已过期条目」
   * （fresh!==true）不再直接回缓存，而是与 refresh 同走条件请求链（etagOf→If-None-Match→
   * 304 续新鲜窗／200 覆盖，失败回退缓存并带 degraded）；新鲜命中仍零网络。请求池同键共享、
   * 代次守卫与退避检查对其余语义保持不变。
   * 读请求自动鉴权（对齐参考项目 resolveLoungeReadAuth）：本机 gh 已登录时首笔读即带令牌，不等
   * 用户点连接——必须在取身份键之前 await autoConnect() 落地，否则带令牌取回的数据会写进 guest
   * 缓存桶（tokenGetter 里的时序已晚于 cacheScopeFor）。探测失败（未装／未登录／超时）就地回匿名
   * 不抛；新鲜窗内复用上次探测、并发首读共享同一次探测、显式断开后不再自动接入（community-auth）。 */
  async function readThrough(spec) {
    await lazyAuth().autoConnect();
    const identity = lazyAuth().cacheKey();
    const scope = cacheScopeFor(identity);
    const hit = scope ? scope.get(spec.key) : { hit: false };
    const staleHit = hit.hit && hit.fresh !== true;
    if (hit.hit && !spec.refresh && !staleHit) return cachedResponse(hit, null);
    /* T068 前台同步条件刷新（工具层接线；刷新链本体在 community-cache refresh／community-github
     * listIssues etag）：先查条目退避——上次刷新失败记录的 retryAt 未到 → 零请求直回缓存降级
     * （保留数据并显示恢复时间）；窗口外取条件请求锚（If-None-Match），304 由下方结果分支续
     * 新鲜窗、不覆盖数据。退避窗口内的读（refresh 与过期重验证同规）完全不发请求。 */
    const backoffMs = hit.hit && hit.entry.lastError && typeof hit.entry.lastError.retryAt === "string"
      ? Date.parse(hit.entry.lastError.retryAt) : NaN;
    if (Number.isFinite(backoffMs) && backoffMs > now()) {
      return cachedResponse(hit, lastErrorFailure(hit.entry.lastError));
    }
    const condEtag = hit.hit && scope ? scope.etagOf(spec.key) : null;
    const entry = spec.session ? laneEntry(spec.session, spec.lane, spec.focus) : null;
    if (entry && spec.focus !== null) {
      spec.session.readScope.subscribe(spec.key);
      entry.keys.add(spec.key);
    }
    const shared = pool.run(spec.key, () => spec.run(condEtag));
    const tracked = entry ? spec.session.readScope.track(shared, { key: spec.focus === null ? "" : spec.key }) : shared;
    let result;
    try {
      result = entry && entry.token ? await entry.generation.guard(entry.token, tracked) : await tracked;
    } catch (e) {
      result = { ok: false, error: "network" };
    }
    if (result && result.ok === true) {
      /* T068：304 ＝ 未变更——scope.apply 续新鲜窗、清 lastError、data 与 etag 原样不动；
       * 应答取缓存数据（source:"cache"、fresh:true）并带 unchanged 标记，页面据此计「未变更」。 */
      if (result.notModified === true) {
        const applied = scope
          ? scope.apply(spec.key, result, { generation: entry && entry.token ? entry.token : undefined })
          : { ok: false };
        if (applied.ok) {
          const fresh = scope.get(spec.key);
          if (fresh.hit) {
            const unchangedOut = cachedResponse(fresh, null);
            unchangedOut.unchanged = true;
            if (spec.decorate) spec.decorate(unchangedOut, result);
            return unchangedOut;
          }
        }
        return fail("cancelled");   /* 304 无处可续（缓存被并发清除）：按取消收口，页面静默 */
      }
      const payload = spec.payload(result);
      if (scope) {
        scope.set(spec.key, payload, { etag: typeof result.etag === "string" ? result.etag : null, generation: entry && entry.token ? entry.token : undefined });
      }
      const out = Object.assign({ ok: true, source: "network", fresh: true }, payload, { fetchedAt: new Date(now()).toISOString() });
      if (spec.decorate) spec.decorate(out, result);
      return out;
    }
    if (result && result.error === "cancelled") return fail("cancelled");
    const failure = readFailure(result);
    if (hit.hit) return cachedResponse(hit, failure);
    return failure;
  }

  /* ---------- 列表归一 ---------- */
  /* 条目分类（纯函数，零请求）：kind＝issue｜pull；status＝open｜closed｜merged｜unknown（merged_at 非空 → merged；
   * closed 不等于 merged）。经 enrichPullStates 补过详情的条目带 pull 元数据，以其为准。 */
  function classifyItem(item) {
    const base = gh.normalizeState(item);
    const pull = isPlainObject(item.pull) ? item.pull : null;
    if (!pull) return { kind: base.kind, status: base.state, merged: base.merged, needsPullLookup: base.needsPullLookup };
    const merged = pull.merged === true ? true : pull.merged === false ? false : base.merged;
    let status = base.state;
    if (merged === true) status = "merged";
    else if (merged === false) status = item.state === "open" || item.state === "closed" ? item.state : "unknown";
    return { kind: "pull", status, merged, needsPullLookup: false };
  }
  function decorateItems(items) {
    const out = [];
    const needs = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (!isPlainObject(item)) continue;
      const verdict = classifyItem(item);
      out.push(Object.assign({}, item, { kind: verdict.kind, status: verdict.status, merged: verdict.merged }));
      if (verdict.needsPullLookup && needs.indexOf(item.number) < 0) needs.push(item.number);
    }
    return { items: out, needs };
  }
  async function finalizeList(result) {
    let items = result.items;
    let prLookupsTruncated = false;
    if (decorateItems(items).needs.length > 0) {
      const enriched = await client.enrichPullStates(items, { maxLookups: PR_LOOKUP_MAX });
      if (enriched && enriched.ok) {
        items = enriched.items;
        prLookupsTruncated = enriched.lookupsTruncated === true;
      }
    }
    return Object.assign({}, result, { items: decorateItems(items).items, prLookupsTruncated });
  }
  function listPayload(result) {
    return {
      items: result.items,
      page: result.page,
      perPage: result.perPage,
      hasNext: result.hasNext === true,
      totalPages: typeof result.totalPages === "number" ? result.totalPages : null,
      stoppedEarly: result.stoppedEarly === true,
      deduped: typeof result.deduped === "number" ? result.deduped : 0,
      truncated: result.truncated === true,
      prLookupsTruncated: result.prLookupsTruncated === true,
    };
  }
  /* C02：读成功结果整形——rateLimit 投影之外，401 后匿名重发成功的读带凭证过期标记
   * authExpired:true（与 rateLimit 同级；页面据此出「凭证已过期」视图，数据照常可用）。 */
  const withRateLimit = (out, result) => {
    out.rateLimit = isPlainObject(result.rateLimit) ? result.rateLimit : null;
    if (result && result.authExpired === true) out.authExpired = true;
  };
  async function listRead(session, state, sort, page, perPage, refresh, lane, focus) {
    return readThrough({
      key: "list:" + state + ":" + sort + ":" + page + ":" + perPage,
      lane: lane || "list",
      focus: focus === undefined ? "list:" + state + ":" + sort : focus,
      session,
      refresh,
      run: async (condEtag) => {
        const input = { state, sort, direction: "desc", page, perPage };
        if (condEtag) input.etag = condEtag;   /* T068：条件刷新锚（无锚＝普通全量，行为不变） */
        const result = await client.listIssues(input);
        if (!result.ok || result.notModified) return result;
        return finalizeList(result);
      },
      payload: listPayload,
      decorate: withRateLimit,
    });
  }

  /* ---------- B-A 全仓索引（community_index；契约 §2.1）---------- */
  /* 状态（进程内存，按身份隔离；停用清空）：items 为与 community_list 同形状的装饰条目数组
   * （updated 降序稳定序）；etags.issues／etags.pulls 为「页号 → ETag」表，etags.syncIssues 为
   * 增量同步 issues 页 1（含 since 参数的 URL）的 ETag；pages 为两车道已取页数；shorts 记录
   * 「末页是否短页」（force 刷新的顺延探测判据）；cursor 为增量同步锚（最大 updated_at 前推 30 秒、
   * 截整秒——URL 逐字稳定是 304 命中的前提）；dirty 在写后置位（下一次非 force load 先增量同步）。 */
  const indexStates = new Map();   // identityKey → 索引状态
  function indexUpdatedMs(item) {
    const t = item && typeof item.updated_at === "string" ? Date.parse(item.updated_at) : NaN;
    return Number.isFinite(t) ? t : NaN;
  }
  /* 索引序：updated 降序稳定序（无效时间排末尾，同刻保持原序——与 mergeIssuePages 同口径）。 */
  function indexSort(items) {
    return items.slice().sort((a, b) => {
      const ta = indexUpdatedMs(a);
      const tb = indexUpdatedMs(b);
      return (Number.isNaN(tb) ? -Infinity : tb) - (Number.isNaN(ta) ? -Infinity : ta);
    });
  }
  function indexCounts(items) {
    let issues = 0;
    let prs = 0;
    let open = 0;
    for (const item of items) {
      if (item.kind === "pull") prs += 1;
      else issues += 1;
      if (item.status === "open") open += 1;
    }
    const all = items.length;
    return { all: all, issues: issues, prs: prs, open: open, closed: Math.max(0, all - open) };
  }
  /* 增量同步锚：索引内最大 updated_at 向前推 30 秒、截整秒（SINCE_RE 只认无毫秒 ISO）。
   * 只由条目推导——没有变更时两次 sync 的 URL 逐字相同，ETag 命中 304 零额度消耗。 */
  function indexCursorOf(items) {
    let maxMs = NaN;
    for (const item of items) {
      const t = indexUpdatedMs(item);
      if (!Number.isNaN(t) && (Number.isNaN(maxMs) || t > maxMs)) maxMs = t;
    }
    if (Number.isNaN(maxMs)) return null;
    const sec = Math.max(0, Math.floor((maxMs - INDEX_SINCE_BACKOFF_MS) / 1000));
    return new Date(sec * 1000).toISOString().slice(0, 19) + "Z";
  }
  /* 装饰：community_list 同一套函数——decorateItems 归一 kind/status/merged，mergePullMeta 把
   * pulls 车道元数据按 number 并进条目（pull 形状与 enrichPullStates 产物一致；旧条目携带的
   * pull 元数据作为底表传入，pulls 页未覆盖的 PR 保持既有值）。 */
  function indexDecorate(summaries, pullMetaList) {
    return gh.mergePullMeta(decorateItems(summaries).items, pullMetaList).items;
  }
  function pullMetaOfItem(item) {
    if (!isPlainObject(item) || item.kind !== "pull" || !isPlainObject(item.pull)) return null;
    return {
      number: item.number,
      merged: item.pull.merged,
      draft: item.pull.draft,
      mergedAt: item.pull.mergedAt,
      baseRef: item.pull.baseRef,
      headRef: item.pull.headRef,
    };
  }
  async function indexFetchIssues(page, etag, since) {
    const input = { state: "all", sort: "updated", direction: "desc", page: page, perPage: INDEX_PER_PAGE };
    if (typeof etag === "string" && etag !== "") input.etag = etag;
    if (typeof since === "string" && since !== "") input.since = since;
    return client.listIssues(input);
  }
  async function indexFetchPulls(page, etag) {
    const input = { page: page, perPage: INDEX_PER_PAGE };
    if (typeof etag === "string" && etag !== "") input.etag = etag;
    return client.listPulls(input);
  }
  function indexPersist(identity, state) {
    const scope = cacheScopeFor(identity);
    if (!scope) return;
    try {
      scope.set(INDEX_CACHE_KEY, {
        v: INDEX_SNAPSHOT_VERSION,
        items: state.items,
        etags: state.etags,
        pages: state.pages,
        shorts: state.shorts,
        cursor: state.cursor,
        truncated: state.truncated === true,
        fetchedAt: state.fetchedAt,
      });
    } catch (e) { /* 持久化失败不影响回包（内存态仍可用） */ }
  }
  /* 未读联动：索引取数成功后把前 50 条喂进 community_list 缺省缓存键（UNREAD_LIST_KEY）——
   * 页面改走索引后 community_list 沉默，未读状态机（unreadCompute 读该键）靠这份投影维持。 */
  function indexFeedUnread(identity, state) {
    const scope = cacheScopeFor(identity);
    if (!scope || !Array.isArray(state.items)) return;
    try {
      const items = state.items.slice(0, 50);
      scope.set(UNREAD_LIST_KEY, {
        items: items,
        page: 1,
        perPage: 50,
        hasNext: state.items.length > items.length,
        totalPages: null,
        stoppedEarly: false,
        deduped: 0,
        truncated: false,
        prLookupsTruncated: false,
      });
    } catch (e) { /* 失败不影响回包 */ }
  }
  function indexAdopt(data) {
    if (!isPlainObject(data) || data.v !== INDEX_SNAPSHOT_VERSION || !Array.isArray(data.items)) return null;
    const items = [];
    for (const item of data.items) {
      if (isPlainObject(item) && Number.isSafeInteger(item.number) && item.number >= 1) items.push(item);
    }
    if (items.length === 0) return null;
    const etagPageMap = (src) => {
      const out = {};
      if (isPlainObject(src)) {
        for (const key of Object.keys(src)) {
          if (/^[1-9][0-9]{0,2}$/.test(key) && typeof src[key] === "string" && src[key] !== "") out[key] = src[key];
        }
      }
      return out;
    };
    const pageCap = (raw, cap) => (Number.isSafeInteger(raw) && raw >= 1 && raw <= cap ? raw : 0);
    const pagesSrc = isPlainObject(data.pages) ? data.pages : {};
    const issuesPages = pageCap(pagesSrc.issues, INDEX_BUILD_ISSUES_MAX_PAGES);
    if (issuesPages < 1) return null;
    const etagsSrc = isPlainObject(data.etags) ? data.etags : {};
    const shortsSrc = isPlainObject(data.shorts) ? data.shorts : {};
    return {
      items: indexSort(items),
      etags: {
        issues: etagPageMap(etagsSrc.issues),
        pulls: etagPageMap(etagsSrc.pulls),
        syncIssues: typeof etagsSrc.syncIssues === "string" && etagsSrc.syncIssues !== "" ? etagsSrc.syncIssues : null,
      },
      pages: { issues: issuesPages, pulls: pageCap(pagesSrc.pulls, INDEX_BUILD_PULLS_MAX_PAGES) },
      shorts: { issues: shortsSrc.issues === true, pulls: shortsSrc.pulls === true },
      cursor: typeof data.cursor === "string" && data.cursor !== "" ? data.cursor : null,
      fetchedAt: Number.isSafeInteger(data.fetchedAt) && data.fetchedAt >= 0 ? data.fetchedAt : now(),
      truncated: data.truncated === true,
      dirty: false,
      persistedAt: Number.isSafeInteger(data.fetchedAt) && data.fetchedAt >= 0 ? data.fetchedAt : 0,
    };
  }
  /* 整库重建（冷启／触顶／游标丢失）：issues ≤25 页＋pulls ≤15 页逐页全量（无锚），任一页失败
   * 整体失败（与 counts 同口径：不造部分索引）。 */
  async function indexBuild(identity) {
    const summaries = [];
    const etags = { issues: {}, pulls: {}, syncIssues: null };
    const pages = { issues: 0, pulls: 0 };
    const shorts = { issues: false, pulls: false };
    let truncated = false;
    for (let p = 1; p <= INDEX_BUILD_ISSUES_MAX_PAGES; p += 1) {
      const res = await indexFetchIssues(p, null, null);
      if (!res.ok || res.notModified) return { ok: false, failure: res };
      for (const s of res.items) summaries.push(s);
      if (typeof res.etag === "string" && res.etag !== "") etags.issues[p] = res.etag;
      pages.issues = p;
      if (res.items.length < INDEX_PER_PAGE) { shorts.issues = true; break; }
    }
    if (!shorts.issues) truncated = true;   // 页数触顶＝索引不完整
    const pullMeta = [];
    for (let p = 1; p <= INDEX_BUILD_PULLS_MAX_PAGES; p += 1) {
      const res = await indexFetchPulls(p, null);
      if (!res.ok || res.notModified) return { ok: false, failure: res };
      for (const m of res.items) pullMeta.push(m);
      if (typeof res.etag === "string" && res.etag !== "") etags.pulls[p] = res.etag;
      pages.pulls = p;
      if (res.items.length < INDEX_PER_PAGE) { shorts.pulls = true; break; }
    }
    const items = indexSort(indexDecorate(summaries, pullMeta));
    const state = {
      items: items,
      etags: etags,
      pages: pages,
      shorts: shorts,
      cursor: indexCursorOf(items),
      fetchedAt: now(),
      truncated: truncated,
      dirty: false,
      persistedAt: 0,
    };
    indexStates.set(identity, state);
    indexPersist(identity, state);
    state.persistedAt = state.fetchedAt;
    return { ok: true, state: state, reloaded: false };
  }
  /* force 刷新：既有页逐页条件请求（304 该页保留原数据不重取＝只重取变更页），整页变短即缩容，
   * 已存末页曾取满（shorts=false）时向后续探测新页（无锚）；全部 304 回 unchanged:true。 */
  async function indexForce(identity, state) {
    const etags = { issues: {}, pulls: {}, syncIssues: state.etags.syncIssues };
    let allUnchanged = true;
    let truncated = false;
    const walkLane = async (lane, fetchPage) => {
      const collected = [];
      const cap = lane === "issues" ? INDEX_BUILD_ISSUES_MAX_PAGES : INDEX_BUILD_PULLS_MAX_PAGES;
      let page = 1;
      while (page <= cap) {
        const storedEtag = page <= state.pages[lane] ? state.etags[lane][page] : undefined;
        const res = await fetchPage(page, storedEtag);
        if (!res.ok) return { ok: false, failure: res };
        if (res.notModified) {
          etags[lane][page] = storedEtag;
          if (page < state.pages[lane]) { page += 1; continue; }
          if (state.shorts[lane]) return { ok: true, collected: collected, pages: page, shorts: true };
          page += 1;   /* 已存末页曾取满 → 继续探测下一页（无锚） */
          continue;
        }
        if (Array.isArray(res.items) && res.items.length > 0) allUnchanged = false;
        if (typeof res.etag === "string" && res.etag !== "") etags[lane][page] = res.etag;
        for (const s of res.items) collected.push(s);
        if (res.items.length < INDEX_PER_PAGE) return { ok: true, collected: collected, pages: page, shorts: true };
        page += 1;
      }
      return { ok: true, collected: collected, pages: cap, shorts: false };
    };
    const issuesWalk = await walkLane("issues", (p, etag) => indexFetchIssues(p, etag, null));
    if (!issuesWalk.ok) return { ok: false, failure: issuesWalk.failure };
    const pullsWalk = await walkLane("pulls", (p, etag) => indexFetchPulls(p, etag));
    if (!pullsWalk.ok) return { ok: false, failure: pullsWalk.failure };
    truncated = !issuesWalk.shorts && issuesWalk.pages >= INDEX_BUILD_ISSUES_MAX_PAGES;
    /* 并入：旧条目作底（保留 304 页与未被取回页的数据），新页数据按 number 覆盖后重排。 */
    const map = new Map();
    for (const item of state.items) map.set(item.number, item);
    const metaList = [];
    for (const item of state.items) {
      const m = pullMetaOfItem(item);
      if (m) metaList.push(m);
    }
    for (const m of pullsWalk.collected) metaList.push(m);
    for (const item of indexDecorate(issuesWalk.collected, metaList)) map.set(item.number, item);
    const items = indexSort([...map.values()]);
    const next = {
      items: items,
      etags: etags,
      pages: { issues: issuesWalk.pages, pulls: pullsWalk.pages },
      shorts: { issues: issuesWalk.shorts, pulls: pullsWalk.shorts },
      cursor: indexCursorOf(items),
      fetchedAt: now(),
      truncated: truncated,
      dirty: false,
      persistedAt: 0,
    };
    indexStates.set(identity, next);
    indexPersist(identity, next);
    next.persistedAt = next.fetchedAt;
    return { ok: true, state: next, reloaded: true, unchanged: allUnchanged };
  }
  /* 增量同步：issues 页 1（since 锚＋ETag；≤5 页，页 5 取满＝触顶）＋pulls 页 1（ETag）；
   * 变更按 number 就地更新／插入后重排；触顶或游标丢失 → 整库重建回 reloaded:true。
   * 任一车道失败整体失败（不部分并入，既有快照原样保留）。 */
  async function indexSync(identity, state) {
    const since = typeof state.cursor === "string" && state.cursor !== "" ? state.cursor : null;
    if (since === null) {
      const rebuilt = await indexBuild(identity);
      if (rebuilt.ok) rebuilt.reloaded = true;
      return rebuilt;
    }
    const issuesRes = await indexFetchIssues(1, state.etags.syncIssues, since);
    if (!issuesRes.ok) return { ok: false, failure: issuesRes };
    const issues304 = issuesRes.notModified === true;
    const summaries = [];
    let toppedOut = false;
    if (!issues304) {
      for (const s of issuesRes.items) summaries.push(s);
      if (summaries.length >= INDEX_PER_PAGE) {
        for (let p = 2; p <= INDEX_SYNC_ISSUES_MAX_PAGES; p += 1) {
          const res = await indexFetchIssues(p, null, since);
          if (!res.ok) return { ok: false, failure: res };
          for (const s of res.items) summaries.push(s);
          if (res.items.length < INDEX_PER_PAGE) break;
          if (p === INDEX_SYNC_ISSUES_MAX_PAGES) toppedOut = true;   // 5 页取满 → 整库重建
        }
      }
    }
    const pullsRes = await indexFetchPulls(1, state.etags.pulls[1]);
    if (!pullsRes.ok) return { ok: false, failure: pullsRes };
    const pulls304 = pullsRes.notModified === true;
    if (toppedOut) {
      const rebuilt = await indexBuild(identity);
      if (rebuilt.ok) rebuilt.reloaded = true;
      return rebuilt;
    }
    const map = new Map();
    for (const item of state.items) map.set(item.number, item);
    const metaList = [];
    for (const item of state.items) {
      const m = pullMetaOfItem(item);
      if (m) metaList.push(m);
    }
    const freshMeta = pulls304 ? [] : pullsRes.items.slice();
    for (const m of freshMeta) metaList.push(m);
    const metaMap = new Map();
    for (const m of metaList) metaMap.set(m.number, m);
    const changedIds = new Set();
    if (!issues304) {
      for (const item of indexDecorate(summaries, metaList)) {
        map.set(item.number, item);
        changedIds.add(item.number);
      }
    }
    if (!pulls304) {
      for (const meta of freshMeta) {
        const existing = map.get(meta.number);
        if (!existing || existing.kind !== "pull" || changedIds.has(meta.number)) continue;
        const old = isPlainObject(existing.pull) ? existing.pull : null;
        const samePull = old !== null && old.merged === meta.merged && old.draft === meta.draft &&
          old.mergedAt === meta.mergedAt && old.baseRef === meta.baseRef && old.headRef === meta.headRef;
        if (samePull) continue;
        map.set(meta.number, Object.assign({}, existing, {
          pull: { merged: meta.merged, draft: meta.draft, mergedAt: meta.mergedAt, baseRef: meta.baseRef, headRef: meta.headRef },
        }));
        changedIds.add(meta.number);
      }
    }
    const items = indexSort([...map.values()]);
    const etags = {
      issues: state.etags.issues,
      pulls: Object.assign({}, state.etags.pulls),
      syncIssues: !issues304 && typeof issuesRes.etag === "string" && issuesRes.etag !== "" ? issuesRes.etag : state.etags.syncIssues,
    };
    if (!pulls304 && typeof pullsRes.etag === "string" && pullsRes.etag !== "") etags.pulls[1] = pullsRes.etag;
    const next = {
      items: items,
      etags: etags,
      pages: state.pages,
      shorts: state.shorts,
      cursor: indexCursorOf(items),
      fetchedAt: now(),
      truncated: state.truncated === true,
      dirty: false,
      persistedAt: state.persistedAt,
    };
    /* 落盘节流（2026-12-29 真机观察：页面可见时每 30 秒一次 sync，仓库没动静也会把约 1 MB 的快照
       整份重写）。有变更立即落盘；无变更至多每 INDEX_PERSIST_MIN_INTERVAL_MS 落一次（只为续
       快照的新鲜窗，供下次冷启首屏秒开——过期也只是多走一遍 ETag 条件刷新）。内存态照常前进。 */
    const lastPersistedAt = Number.isSafeInteger(state.persistedAt) && state.persistedAt >= 0 ? state.persistedAt : 0;
    const persisted = changedIds.size > 0 || !(next.fetchedAt - lastPersistedAt < INDEX_PERSIST_MIN_INTERVAL_MS);
    if (persisted) {
      next.persistedAt = next.fetchedAt;
      indexPersist(identity, next);
    }
    indexStates.set(identity, next);
    return {
      ok: true,
      state: next,
      changed: [...changedIds].map((n) => map.get(n)),
      unchanged: issues304 && pulls304,
      reloaded: false,
      persisted: persisted,
    };
  }
  /* 回包装形（契约 §2.1）：load 带分页切片与 counts；身份投影与 community_list 同一处产出
   * （authSnapshot）。reloaded 仅 force 后出现；unchanged 仅 force 且全部 304；degraded 在
   * 「保留快照」路径上携带失败分类。 */
  function indexLoadReply(state, page, opts) {
    const o = opts || {};
    const total = state.items.length;
    const pageCount = Math.max(1, Math.ceil(total / INDEX_PAGE_SIZE));
    const start = (page - 1) * INDEX_PAGE_SIZE;
    const out = {
      ok: true,
      action: "load",
      page: page,
      pageSize: INDEX_PAGE_SIZE,
      pageCount: pageCount,
      total: total,
      items: state.items.slice(start, start + INDEX_PAGE_SIZE),
      counts: indexCounts(state.items),
      fetchedAt: iso(state.fetchedAt),
      cursor: state.cursor,
      truncated: state.truncated === true,
      complete: state.truncated !== true,
      source: o.source === "network" ? "network" : "cache",
      fresh: o.fresh !== false,
    };
    if (o.reloaded === true) out.reloaded = true;
    if (o.unchanged === true) out.unchanged = true;
    if (o.degraded) out.degraded = o.degraded;
    return Object.assign(out, authSnapshot());
  }
  function indexSyncReply(state, outcome) {
    return Object.assign({
      ok: true,
      action: "sync",
      changed: Array.isArray(outcome.changed) ? outcome.changed : [],
      removed: [],
      unchanged: outcome.unchanged === true,
      reloaded: outcome.reloaded === true,
      cursor: state.cursor,
      fetchedAt: iso(state.fetchedAt),
      counts: indexCounts(state.items),
      truncated: state.truncated === true,
      complete: state.truncated !== true,
      source: "network",
    }, authSnapshot());
  }
  /* 工具入口共享的取数流水：ghRead（一笔本地读预算）＋同身份在途共享（并发 load/sync 挂同一流水）。 */
  async function indexRun(identity, flow) {
    return ghRead(() => pool.run("index:" + identity, flow));
  }
  function indexFailureOf(result) {
    const failure = readFailure(result || { ok: false, error: "unknown" });
    const degraded = { ok: false, error: failure.error, kind: failure.kind, retryable: failure.retryable === true };
    if (failure.retryAt) degraded.retryAt = failure.retryAt;
    if (failure.retryText) degraded.retryText = failure.retryText;
    return { failure: failure, degraded: degraded };
  }
  /* 评论端点的类型（issue｜pull）由扩展侧已知的帖子分类给出（缓存里的话题）；未知按 issue——
   * PR 的普通评论与 issue 同端点，includeReview 只在已知为 PR 时生效。 */
  function knownPull(scope, issue) {
    const hit = scope ? scope.get("topic:" + issue) : { hit: false };
    const topic = hit && hit.hit && isPlainObject(hit.entry.data) ? hit.entry.data.topic : null;
    return !!topic && topic.kind === "pull";
  }
  async function commentsRead(session, issue, page, perPage, includeReview, refresh) {
    const scope = cacheScopeFor(lazyAuth().cacheKey());
    const withReview = includeReview === true && knownPull(scope, issue);
    return readThrough({
      key: "comments:" + issue + ":" + page + ":" + perPage + ":" + (withReview ? 1 : 0),
      lane: "topic",
      focus: "topic:" + issue,
      session,
      refresh,
      run: () => client.listComments({ issue, kind: withReview ? "pull" : "issue", page, perPage, includeReview: withReview }),
      payload: (r) => ({
        issue,
        items: r.items,
        page: r.page,
        perPage: r.perPage,
        hasNext: r.hasNext === true,
        totalPages: typeof r.totalPages === "number" ? r.totalPages : null,
        stoppedEarly: r.stoppedEarly === true,
        review: isPlainObject(r.review) ? r.review : null,
      }),
      decorate: withRateLimit,
    });
  }

  /* ---------- 限流闸（读／写分开计数；本地拒绝带下一次允许时刻）---------- */
  function localReject(verdict) {
    if (verdict && verdict.ok === true) return null;
    const reason = verdict && typeof verdict.reason === "string" ? verdict.reason : "budget";
    return fail(reason === "limited" ? "rate_limited" : "busy", { retryAt: iso(verdict ? verdict.retryAt : NaN) });
  }
  function acquire(kind) {
    lazyGh();
    return localReject(gate.tryAcquire(kind));
  }
  async function ghRead(fn) {
    const rejected = acquire("read");
    if (rejected) return rejected;
    return fn();
  }
  /* 写闸：本地写预算 → 服务模块（在途闸、confirmed、连接态、内容校验都在模块内）；服务端限流回喂闸门，成功清零。 */
  async function ghWrite(fn) {
    const rejected = acquire("write");
    if (rejected) return rejected;
    const out = await fn();
    if (out && out.ok === false && out.error === "rate_limited") {
      try { gate.noteLimited({}); } catch { /* ignore */ }
    } else if (out && out.ok === true) {
      try { gate.noteSuccess(); } catch { /* ignore */ }
    }
    return out;
  }
  /* ---------- A2 写后失效（2026-12-29 参考对齐 invalidateLoungeCachesAfterWrite）---------- */
  /* 写工具成功后按当前身份作用域定向失效缓存（community-cache 的按键前缀失效，T069）。语义：
   * 建话题 → list:*＋counts＋我的参与（mine:created:*）；对帖 n 的评论／表情／编辑／删除 →
   * comments:<n>:*＋topic:<n>＋list:*＋我的参与相关键（评论体变化会体现在我评论过的搜索结果）。
   * 只有评论 id（编辑／删除／按评论表情）不知所属帖号：按「全部已缓存 comments:*／topic:*」收口
   * （过量失效只是下一次读多一次回源，无正确性影响）。失败写不失效；缓存缺席静默跳过，
   * 绝不影响写回执。 */
  function invalidateAfterWrite(identity, prefixes) {
    const scope = cacheScopeFor(identity);
    if (!scope) return;
    for (const prefix of prefixes) {
      try { scope.invalidatePrefix(prefix); } catch (e) { /* 失效失败不影响写回执 */ }
    }
    /* B-A：全仓索引标脏——下一次非 force load 先做一次增量同步（sync 本身不受最小间隔限制）。 */
    const indexState = indexStates.get(identity);
    if (indexState) indexState.dirty = true;
  }
  function inFlightSnapshot() {
    const snapshot = lazyWriter().status();   // inFlightType 直读取值（可枚举性不影响）
    return { inFlight: snapshot.inFlight === true, inFlightType: snapshot.inFlightType === undefined ? null : snapshot.inFlightType };
  }
  function authSnapshot() {
    const service = lazyAuth();
    const snapshot = service.status();
    return { auth: snapshot.state, identityKey: service.cacheKey(), identity: snapshot.identity ? Object.assign({}, snapshot.identity) : null };
  }
  const emptyInput = (input) => (input === undefined || input === null || (isPlainObject(input) && Object.keys(input).length === 0));
  const schema = (properties, required) => {
    const out = { type: "object", properties, additionalProperties: false };
    if (required) out.required = required;
    return out;
  };
  const POS = { type: "integer", minimum: 1 };

  const tools = {
    /* 页面就绪登记（契约 §3.3）：只接受 {ready:true}；按调用上下文把 ready 记到该 view 实例上。 */
    community_ready: {
      description: "Report that the community view page finished initializing",
      inputSchema: schema({ ready: { type: "boolean" } }),
      async run(input, call) {
        try {
          if (!isPlainObject(input) || !hasOnlyKeys(input, ["ready"]) || input.ready !== true) return fail("invalid_input");
          const view = call && call.view;
          if (view && typeof view === "object") {
            try { readyViews.add(view); } catch { /* 非 object 视图上下文：只计数不登记 */ }
          }
          const payload = { ready: true, viewId: VIEW_ID };
          /* 就绪回执顺带带回插件版本：新话题的环境签名与「macOS · vX」预览标签用（参考 deps.version 的来路）。
             宿主给了才带（旧宿主／测试夹具没有 ctx.extension.version 时形状不变）；只收字符串、截 32 字符。 */
          if (extensionVersion) payload.version = extensionVersion;
          return ok(payload);
        } catch (e) { return internal(e); }
      },
    },
    /* 偏好投影读取（契约 §5.1/§5.3）：只回布尔与 revision，不传路径、不传用户数据。
     * T071：投影带回 leftCollapsed（左列收起，缺省 false）。 */
    community_preferences: {
      description: "Read the community sidebar preference projection",
      inputSchema: schema({}),
      async run(input) {
        try {
          if (input !== undefined && input !== null && !isPlainObject(input)) return fail("invalid_input");
          if (input && Object.keys(input).length) return fail("invalid_input");
          let current = null;
          if (prefs) {
            try { current = prefs.read(); } catch { current = null; }
          }
          if (!current || typeof current.sidebarVisible !== "boolean" || !Number.isSafeInteger(current.revision)) {
            return ok({ preferences: { sidebarVisible: false, revision: 0, leftCollapsed: false } });
          }
          return ok({ preferences: { sidebarVisible: current.sidebarVisible === true, revision: current.revision, leftCollapsed: current.leftCollapsed === true } });
        } catch (e) { return internal(e); }
      },
    },
    /* 偏好 CAS 写（契约 §5.2）：confirmed 必须 true；成功回新 revision，冲突回 conflict＋current。
     * T071：leftCollapsed 可选（boolean，缺省＝保持原值；无原值按 false）。
     * FIX-003：可选 patch 入参（字段级白名单补丁，{sidebarVisible?, leftCollapsed?} 均 boolean、
     * 非空）——与顶层 sidebarVisible／leftCollapsed 互斥（禁止字段混用），只合并传入字段、
     * 其余字段与未知字段原样保留；形状校验在服务端 community-preferences 的 resolvePatch。
     * 旧整对象调用（不带 patch 键）行为逐字节不变。 */
    community_settings: {
      description: "Write the community sidebar preference with compare-and-set semantics",
      inputSchema: schema({ expectedRevision: { type: "integer", minimum: 0 }, sidebarVisible: { type: "boolean" }, leftCollapsed: { type: "boolean" }, confirmed: { type: "boolean" },
        patch: { type: "object", properties: { sidebarVisible: { type: "boolean" }, leftCollapsed: { type: "boolean" } }, additionalProperties: false } },
        ["expectedRevision", "sidebarVisible", "confirmed"]),
      async run(input) {
        try {
          if (!strictInput(input, ["expectedRevision", "sidebarVisible", "confirmed", "leftCollapsed", "patch"])) return fail("invalid_input");
          if (!prefs) return fail("write_failed");
          let out;
          if (input.patch !== undefined) {
            if (input.sidebarVisible !== undefined || input.leftCollapsed !== undefined) return fail("invalid_input");
            out = prefs.patch({ expectedRevision: input.expectedRevision, confirmed: input.confirmed, patch: input.patch });
          } else {
            out = prefs.write({ expectedRevision: input.expectedRevision, sidebarVisible: input.sidebarVisible, leftCollapsed: input.leftCollapsed, confirmed: input.confirmed });
          }
          if (out.ok && typeof d.onPreferencesChanged === "function") {
            try {
              d.onPreferencesChanged({ sidebarVisible: out.sidebarVisible === true, revision: out.revision, leftCollapsed: out.leftCollapsed === true });
            } catch { /* 投影失败不改变写结果 */ }
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 话题列表（含 PR）。严格键：state／sort／page／perPage／refresh。 */
    community_list: {
      description: "List community topics and pull requests of the fixed repository",
      inputSchema: schema({
        state: { type: "string", enum: LIST_STATES }, sort: { type: "string", enum: LIST_SORTS },
        page: Object.assign({}, POS, { maximum: PAGE_MAX }), perPage: { type: "integer", enum: PER_PAGES }, refresh: { type: "boolean" },
      }),
      async run(input, call) {
        try {
          const req = strictInput(input, LIST_KEYS);
          if (!req) return fail("invalid_input");
          const state = optEnum(req.state, LIST_STATES, "all");
          const sort = optEnum(req.sort, LIST_SORTS, "updated");
          const page = optInt(req.page, 1, 1, PAGE_MAX);
          const perPage = optEnum(req.perPage, PER_PAGES, 50);
          const refresh = optBool(req.refresh, false);
          if (state === null || sort === null || page === null || perPage === null || refresh === null) return fail("invalid_input");
          const out = await listRead(sessionFor(call && call.view), state, sort, page, perPage, refresh);
          if (out && out.ok) refreshUnread();   /* T066：列表缓存更新＝本地已知动态变化，事件点重算（零额外网络） */
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 话题详情：话题正文与元数据（缓存键 topic:<n>）；withComments 时附带一页评论。 */
    community_detail: {
      description: "Read one community topic with its metadata and optional first comments page",
      inputSchema: schema({ issue: POS, withComments: { type: "boolean" }, commentsPage: Object.assign({}, POS, { maximum: PAGE_MAX }), includeReview: { type: "boolean" }, refresh: { type: "boolean" } }, ["issue"]),
      async run(input, call) {
        try {
          const req = strictInput(input, DETAIL_KEYS);
          if (!req || !validIssue(req.issue)) return fail("invalid_input");
          const withComments = optBool(req.withComments, false);
          const commentsPage = optInt(req.commentsPage, 1, 1, PAGE_MAX);
          const includeReview = optBool(req.includeReview, false);
          const refresh = optBool(req.refresh, false);
          if (withComments === null || commentsPage === null || includeReview === null || refresh === null) return fail("invalid_input");
          const session = sessionFor(call && call.view);
          const focus = "topic:" + req.issue;
          const topic = await readThrough({
            key: focus,
            lane: "topic",
            focus,
            session,
            refresh,
            run: () => client.getTopic({ issue: req.issue }),
            payload: (r) => ({ topic: r.topic, links: r.links }),
            decorate: withRateLimit,
          });
          if (!topic.ok) return topic;
          if (withComments) topic.comments = await commentsRead(session, req.issue, commentsPage, 50, includeReview, refresh);
          return topic;
        } catch (e) { return internal(e); }
      },
    },
    /* 评论分页（含 PR 的 review 行评论区分）。 */
    community_comments: {
      description: "Read one page of comments of a community topic",
      inputSchema: schema({ issue: POS, page: Object.assign({}, POS, { maximum: PAGE_MAX }), perPage: { type: "integer", enum: PER_PAGES }, includeReview: { type: "boolean" }, refresh: { type: "boolean" } }, ["issue"]),
      async run(input, call) {
        try {
          const req = strictInput(input, COMMENT_KEYS);
          if (!req || !validIssue(req.issue)) return fail("invalid_input");
          const page = optInt(req.page, 1, 1, PAGE_MAX);
          const perPage = optEnum(req.perPage, PER_PAGES, 50);
          const includeReview = optBool(req.includeReview, false);
          const refresh = optBool(req.refresh, false);
          if (page === null || perPage === null || includeReview === null || refresh === null) return fail("invalid_input");
          return await commentsRead(sessionFor(call && call.view), req.issue, page, perPage, includeReview, refresh);
        } catch (e) { return internal(e); }
      },
    },
    /* 动态（2026-12-28 参考对齐）：全仓最新评论（参考项目 recentComments 同款）——弹幕道播
       「跟帖正文＋所属帖号徽标」。无缓存直读（每页打开恰一次，带身份豁免本地桶）；入参 limit
       与 refresh 保持兼容（refresh 无缓存语义，恒全量）。 */
    community_activity: {
      description: "Read the latest community comments across the repository (danmaku feed source)",
      inputSchema: schema({ limit: Object.assign({}, POS, { maximum: ACTIVITY_MAX }), refresh: { type: "boolean" } }),
      async run(input, call) {
        try {
          const req = strictInput(input, ACTIVITY_KEYS);
          if (!req) return fail("invalid_input");
          const limit = optInt(req.limit, 30, 1, ACTIVITY_MAX);
          const refresh = optBool(req.refresh, false);
          if (limit === null || refresh === null) return fail("invalid_input");
          const perPage = limit <= 25 ? 25 : limit <= 50 ? 50 : 100;
          await lazyAuth().autoConnect();   /* gh 已登录首笔即带令牌（豁免本地读桶）；失败回匿名不抛 */
          lazyGh();
          const result = await client.listRecentComments({ perPage: perPage });
          if (!result.ok) return readFailure(result);
          const out = { ok: true, items: Array.isArray(result.items) ? result.items.slice(0, limit) : [], limit: limit, source: "network" };
          /* C02：401 后匿名重发成功的读带凭证过期标记（与列表／详情工具同口径）。 */
          if (result.authExpired === true) out.authExpired = true;
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 全仓搜索（契约 §6.2）：仓库限定由客户端常量前置，页面只给搜索词；搜索词不得夹带 repo: 限定符
     * （搜索接口对多个 repo: 取并集，会越过固定仓库）。搜索端点由 community-github 的 searchIssues 提供。 */
    community_search: {
      description: "Search community topics and pull requests of the fixed repository",
      inputSchema: schema({ q: { type: "string" }, state: { type: "string", enum: ["open", "closed"] }, page: Object.assign({}, POS, { maximum: SEARCH_PAGE_MAX }), perPage: { type: "integer", enum: PER_PAGES }, refresh: { type: "boolean" } }, ["q"]),
      async run(input, call) {
        try {
          const req = strictInput(input, SEARCH_KEYS);
          if (!req || typeof req.q !== "string") return fail("invalid_input");
          const q = req.q.trim();
          if (q.length < 1 || q.length > SEARCH_Q_MAX || SEARCH_CONTROL.test(q) || /(^|\s)repo:/i.test(q)) return fail("invalid_input");
          const state = optEnum(req.state, ["open", "closed"], "all");
          const page = optInt(req.page, 1, 1, SEARCH_PAGE_MAX);
          const perPage = optEnum(req.perPage, PER_PAGES, 50);
          const refresh = optBool(req.refresh, false);
          if (state === null || page === null || perPage === null || refresh === null) return fail("invalid_input");
          lazyGh();
          if (typeof client.searchIssues !== "function") return fail("unsupported", { detail: "search endpoint unavailable" });
          const digest = crypto.createHash("sha256").update(q + "\n" + state, "utf8").digest("hex").slice(0, 16);
          return await readThrough({
            key: "search:" + page + ":" + perPage + ":" + digest,
            lane: "search",
            focus: "search:" + state + ":" + q,
            session: sessionFor(call && call.view),
            refresh,
            run: async () => {
              const result = await client.searchIssues({ q, state, page, perPage });
              if (!result.ok || result.notModified) return result;
              return Object.assign({}, result, { items: decorateItems(result.items).items, prLookupsTruncated: false });
            },
            payload: (r) => Object.assign(listPayload(r), { q, totalCount: typeof r.totalCount === "number" ? r.totalCount : null, incompleteResults: r.incompleteResults === true }),
            decorate: withRateLimit,
          });
        } catch (e) { return internal(e); }
      },
    },
    /* 我的参与（契约 §6.2 增补，T064）：固定仓库内按 gh 登录身份分三类取「我创建的／我评论的／
     * 提到我的」。查询串只由固定仓库限定符＋服务端登录名拼装（community-participation 服务 +
     * client.searchParticipation），输入只有 kind 与分页档位——没有任何自由文本进 q；未登录
     * not_connected 零请求（页面据此提示登录），绝不回退成匿名请求；读链走统一通道：缓存按身份
     * 隔离（账号切换不串数据）、请求池同键共享、participation 独立车道（切分页签换代丢弃迟到
     * 结果、翻页不换代）、失败保留缓存并按 kind 带恢复提示。 */
    community_participation: {
      description: "List the current identity's participation (created, commented, mentioned) in the fixed repository",
      inputSchema: schema({ kind: { type: "string", enum: PARTICIPATION_KINDS }, page: Object.assign({}, POS, { maximum: SEARCH_PAGE_MAX }), perPage: { type: "integer", enum: PER_PAGES }, refresh: { type: "boolean" } }, ["kind"]),
      async run(input, call) {
        try {
          const req = strictInput(input, PARTICIPATION_KEYS);
          if (!req) return fail("invalid_input");
          const kind = optEnum(req.kind, PARTICIPATION_KINDS, null);
          const page = optInt(req.page, 1, 1, SEARCH_PAGE_MAX);
          const perPage = optEnum(req.perPage, PER_PAGES, 50);
          const refresh = optBool(req.refresh, false);
          if (kind === null || page === null || perPage === null || refresh === null) return fail("invalid_input");
          lazyGh();
          if (typeof client.searchParticipation !== "function") return fail("unsupported", { detail: "search endpoint unavailable" });
          await lazyAuth().autoConnect();   /* 会话闸在 session()：gh 已登录时先自动接入（等价手动连接），未登录仍 not_connected 零请求 */
          const session = await lazyParticipation().session();
          if (!session.ok) return fail(session.error || "not_connected");
          const built = lazyParticipation().spec({ kind: kind, login: session.login, page: page, perPage: perPage, refresh: refresh, session: sessionFor(call && call.view) });
          if (!built.ok) return fail(built.error || "invalid_input");
          built.spec.decorate = withRateLimit;
          return await readThrough(built.spec);
        } catch (e) { return internal(e); }
      },
    },
    /* PR 入口（契约 §6.2 增补，T071）：打开 PR 详情时的块级只读取数——基线/源分支、变更规模
     * （变更文件数＋增删行数＋提交数）与评审摘要（每位评审者取最新一条未 DISMISSED 的评审）。
     * 走既有读链通道：按身份隔离缓存（键 pullentry:<n>）、请求池同键共享、topic 车道（切帖
     * 换代丢弃迟到结果），每次打开至多两笔请求（GET /pulls/<n>＋GET /pulls/<n>/reviews 一页
     * per_page=100），缓存车道已有即复用（重复打开零请求）。链接一律由 community-github 用
     * 常量＋正整数＋白名单 ref 拼装——API 回包里的任何 URL 字段都不透传；「比较页」仅同仓 PR
     * 且两个 ref 通过白名单时给出，跨仓 PR 只给「查看变更」。非法矩阵零请求；失败整块结构化
     * 返回（页面降级文案、不自动重试）；本工具零写端点（无 fork／提交／建 PR 语义）。 */
    community_pull_entry: {
      description: "Read the pull request entry block (branches, change counts, review summary and fixed-target links)",
      inputSchema: schema({ issue: POS }, ["issue"]),
      async run(input, call) {
        try {
          const req = strictInput(input, ["issue"]);
          if (!req || !validIssue(req.issue)) return fail("invalid_input");
          lazyGh();
          if (typeof client.getPullEntry !== "function") return fail("unsupported", { detail: "pull entry endpoint unavailable" });
          return await readThrough({
            key: "pullentry:" + req.issue,
            lane: "topic",
            focus: "topic:" + req.issue,
            session: sessionFor(call && call.view),
            refresh: false,
            run: () => client.getPullEntry({ issue: req.issue }),
            payload: (r) => ({ entry: r.entry, links: r.links }),
            decorate: withRateLimit,
          });
        } catch (e) { return internal(e); }
      },
    },
    /* 分段计数（SPEC2 §5）：筛选条分段徽标的全量口径——4 笔 /search/issues（q 只由常量拼装：
     * repo:<固定仓库> type:issue｜type:issue is:open｜type:pr｜type:pr is:open，各 per_page=1）读
     * 响应体 total_count，派生 all=issues+prs、open=issue open+pr open、closed=all−open（钳 ≥0）；
     * 取数与派生全在 community-github 的 client.getCounts（2026-12-28 真机定案：issues 列表端点的
     * Link 只给 rel="next" 不给 last，旧「末页页码＝总数」落成 1，故改读搜索端点）。走既有读链
     * 通道：缓存键 counts、TTL 取 community-cache 缺省 10 分钟；TTL 内回 source:"cache" 零网络，
     * 过期条目按「本次重取」处理（页面无需 refresh 语义，10 分钟后再调自然换新数）；请求池同键
     * 在途共享；任一笔失败整体回失败负载（readFailure 映射，页面隐藏计数），失败且缓存有数据回
     * degraded 缓存。预算走 search 桶（镜像 /search/issues 的独立限额，不占读突发）。
     * 输入严格空对象（同 community_status 的零参口径）；入口 autoConnect 自动接入（缓存分桶
     * 前落地身份），带令牌走 tokenGetter，回包零令牌。 */
    community_counts: {
      description: "Read segmented topic counts (all, issues, prs, open, closed) of the fixed repository",
      inputSchema: schema({}),
      async run(input, call) {
        try {
          if (!emptyInput(input)) return fail("invalid_input");
          lazyGh();
          if (typeof client.getCounts !== "function") return fail("unsupported", { detail: "counts endpoint unavailable" });
          await lazyAuth().autoConnect();   /* 新鲜判定要按身份读缓存：先落地身份（探测失败回匿名不抛） */
          const scope = cacheScopeFor(lazyAuth().cacheKey());
          const hit = scope ? scope.get("counts") : { hit: false };
          return await readThrough({
            key: "counts",
            lane: "counts",
            focus: null,
            session: sessionFor(call && call.view),
            refresh: hit.hit === true && hit.fresh !== true,   /* TTL 内用缓存；过期即本次重取 */
            run: () => client.getCounts(),
            payload: (r) => ({ counts: r.counts }),
            decorate: withRateLimit,
          });
        } catch (e) { return internal(e); }
      },
    },
    /* 全仓索引（契约 §2.1 增补，B-A 2026-12-29）：load 取分页切片（page 1..200，每页 ≤200 条），
     * sync 增量同步。语义详见「B-A 全仓索引」注释块：冷启／触顶／游标丢失整库重建；force 走逐页
     * 条件请求（304 只重取变更页，全部 304 回 unchanged）；写后标脏的下一次非 force load 先增量
     * 同步；成功后喂未读投影并调 refreshUnread()。community_list／community_counts 原样保留
     * （既有消费者与测试不动）。 */
    community_index: {
      description: "Read or incrementally sync the full-repository community index (issues and pull requests)",
      inputSchema: schema({ action: { type: "string", enum: INDEX_ACTIONS }, page: Object.assign({}, POS, { maximum: INDEX_PAGE_MAX }), force: { type: "boolean" } }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "page", "force"]);
          if (!req || INDEX_ACTIONS.indexOf(req.action) < 0) return fail("invalid_input");
          if (req.action === "sync" && (req.page !== undefined || req.force !== undefined)) return fail("invalid_input");   /* sync 严格零参 */
          const page = optInt(req.page, 1, 1, INDEX_PAGE_MAX);
          const force = optBool(req.force, false);
          if (page === null || force === null) return fail("invalid_input");
          await lazyAuth().autoConnect();   /* 身份先落地（缓存分桶与回包身份投影都按它） */
          const identity = lazyAuth().cacheKey();
          lazyGh();
          let state = indexStates.get(identity) || null;
          let adoptedFresh = null;
          if (!state) {
            const scope = cacheScopeFor(identity);
            const hit = scope ? scope.get(INDEX_CACHE_KEY) : { hit: false };
            if (hit.hit && isPlainObject(hit.entry) && isPlainObject(hit.entry.data)) {
              state = indexAdopt(hit.entry.data);   /* 重启后首屏秒开：先回磁盘快照（页面紧接 force 刷新） */
              if (state) {
                indexStates.set(identity, state);
                adoptedFresh = hit.fresh === true;
              }
            }
          }
          if (req.action === "load") {
            if (state && force !== true && state.dirty !== true) {
              indexFeedUnread(identity, state);   /* 未读投影与索引同源（写后失效由下一次同步自愈） */
              const cached = indexLoadReply(state, page, { source: "cache", fresh: adoptedFresh === null ? true : adoptedFresh });
              refreshUnread();
              return cached;
            }
            const flow = async () => {
              if (!state) return indexBuild(identity);
              if (force === true) return indexForce(identity, state);
              return indexSync(identity, state);   /* 写后标脏：非 force load 先做一次增量同步 */
            };
            const outcome = await indexRun(identity, flow);
            if (!outcome.ok) {
              const wrapped = indexFailureOf(outcome.failure);
              if (!state) return wrapped.failure;   /* 冷启失败：无数据可保，整包失败负载 */
              return indexLoadReply(state, page, { source: "cache", fresh: true, degraded: wrapped.degraded });
            }
            indexFeedUnread(identity, outcome.state);
            refreshUnread();
            return indexLoadReply(outcome.state, page, {
              source: outcome.unchanged === true ? "cache" : "network",
              fresh: true,
              reloaded: force === true || outcome.reloaded === true ? true : undefined,
              unchanged: force === true && outcome.unchanged === true ? true : undefined,
            });
          }
          /* action === "sync"：索引为空（从未成功载入）时按整库重建收口（页面侧契约由 reload 兜）。 */
          const outcome = await indexRun(identity, async () => {
            if (!state) {
              const built = await indexBuild(identity);
              if (built.ok) built.reloaded = true;
              return built;
            }
            return indexSync(identity, state);
          });
          if (!outcome.ok) return indexFailureOf(outcome.failure).failure;
          if (outcome.persisted !== false) indexFeedUnread(identity, outcome.state);   // 无变更的节拍不重写未读投影（与快照落盘同节流）
          refreshUnread();
          return indexSyncReply(outcome.state, outcome);
        } catch (e) { return internal(e); }
      },
    },
    /* gh 身份（T046）：check／connect／disconnect；confirmed 必须 true；回包附带会话态与身份键（草稿隔离用）。
     * C51（2026-12-29 参考对齐 startGithubBrowserAuth）：连接是低频用户动作、无服务端预算闸——
     * connect 不再消耗本地写预算（写预算专供内容发布类写操作）。 */
    community_login: {
      description: "Check, connect or disconnect the community identity through the GitHub CLI",
      inputSchema: schema({ action: { type: "string", enum: LOGIN_ACTIONS }, confirmed: { type: "boolean" } }, ["action", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, LOGIN_KEYS);
          if (!req || req.confirmed !== true || LOGIN_ACTIONS.indexOf(req.action) < 0) return fail("invalid_input");
          const service = lazyAuth();
          let out;
          if (req.action === "check") out = await service.check();
          else if (req.action === "connect") out = await service.connect({ confirmed: true });
          else {
            out = service.disconnect();   // T061：disconnect 已同时经 oauth.clear() 清本插件 OAuth 记录，并清内存 gh 令牌缓存
            oauthSessionId = null;        // 未决设备码会话一并作废
          }
          refreshUnread();   /* T066：身份可能切换（cacheKey 变化），事件点重算未读 */
          /* 回包＝服务结果＋会话快照；探测得到的 identity（check／connect）优先于会话里的旧身份。 */
          return Object.assign({}, authSnapshot(), out);
        } catch (e) { return internal(e); }
      },
    },
    /* OAuth 设备码授权（T061，契约 §6.2）：浏览器路径的发起／轮询／取消／断开与状态快照。
     * 严格键 {action, confirmed?}：start／disconnect 硬闸 confirmed:true；C51 起 start 不再消耗
     * 写预算（与 community_login connect 同口径）。sessionId 由工具层自持（单活会话，页面不可见）；
     * 回包＝服务结果＋authSnapshot 供页面身份并入，绝不携带 token／device_code（模块红线，
     * community-oauth.cjs 文件头）。 */
    community_oauth: {
      description: "Start, poll or cancel the GitHub device-flow sign-in, disconnect, or read its status",
      inputSchema: schema({ action: { type: "string", enum: OAUTH_ACTIONS }, confirmed: { type: "boolean" } }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, OAUTH_KEYS);
          if (!req || OAUTH_ACTIONS.indexOf(req.action) < 0) return fail("invalid_input");
          if ((req.action === "start" || req.action === "disconnect") && req.confirmed !== true) return fail("invalid_input");
          const service = lazyOAuth();
          if (!service) return fail("unsupported");
          let out;
          if (req.action === "start") {
            out = await service.start();
            if (out && out.ok === true && typeof out.sessionId === "string") {
              oauthSessionId = out.sessionId;
              try { gate.noteSuccess(); } catch { /* ignore */ }
            }
          } else if (req.action === "poll") {
            out = oauthSessionId ? await service.poll(oauthSessionId) : { ok: false, error: "no_session" };
            const terminal = out && out.ok === true
              ? out.status === "authorized"
              : (out && ["denied", "expired", "identity_failed", "write_failed"].indexOf(out.error) >= 0);
            if (terminal) oauthSessionId = null;   // 终态收口：pending／busy／网络错／超时保留会话供续轮
          } else if (req.action === "cancel") {
            out = oauthSessionId ? service.cancel(oauthSessionId) : { ok: false, error: "no_session" };
            oauthSessionId = null;
          } else if (req.action === "disconnect") {
            out = service.clear();
            oauthSessionId = null;
          } else {
            const snap = service.status();
            out = { ok: true, oauthState: snap.state, pendingSince: snap.pendingSince };
          }
          const reply = Object.assign({}, authSnapshot(), out);
          delete reply.sessionId;   // 会话 id 只留在工具层，页面按动作语义轮询
          return reply;
        } catch (e) { return internal(e); }
      },
    },
    /* 写入状态（契约 §6.1）：在途闸与连接态快照；零 gh 调用。 */
    community_status: {
      description: "Read the community write gate and identity snapshot",
      inputSchema: schema({}),
      async run(input) {
        try {
          if (!emptyInput(input)) return fail("invalid_input");
          return ok(Object.assign(inFlightSnapshot(), authSnapshot()));
        } catch (e) { return internal(e); }
      },
    },
    /* 新话题（契约 §6.1）：校验与在途闸在 community-write；失败带回 draft。
     * T070：category 可选（feedback｜feature｜bug｜discussion，缺省 feedback——服务端发布时给
     * 标题加 [Feedback] 等前缀，回执带最终 title）。A2：成功后失效 list:*＋counts＋mine:created:*。 */
    community_topic: {
      description: "Create a community topic in the fixed repository",
      inputSchema: schema({ title: { type: "string" }, body: { type: "string" }, category: { type: "string", enum: TOPIC_CATEGORIES }, confirmed: { type: "boolean" } }, ["title", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["title", "body", "confirmed", "category"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().createTopic({ title: req.title, body: req.body, category: req.category, confirmed: true }));
          if (out && out.ok === true && Number.isSafeInteger(out.number)) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["list:", "counts", "mine:created:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 提交 PR（契约 §2.2 增补，B-A 2026-12-29）：校验次序与规则照参考 submitCommunityPr（在途／
     * confirmed／连接态之后：标题 → head → base → 正文 → 敏感串第二道 → 检查单）；写入照
     * community_topic 的写链模式（ghWrite 写预算、请求体只经 0600 临时文件、unknown_outcome 语义、
     * 写后失效＋索引标脏）。成功回执 {ok:true, number, html_url, title}（html_url 仅在恰为常量
     * 拼装的本仓库 /pull/<n> 时给出）；422 经只读核对定性为 reason:"exists"（带 existingNumber／
     * existingUrl，URL 由常量拼装）。 */
    community_pr: {
      description: "Create a pull request in the fixed repository",
      inputSchema: schema({ head: { type: "string" }, base: { type: "string" }, title: { type: "string" }, body: { type: "string" }, checklistConfirmed: { type: "boolean" }, confirmed: { type: "boolean" } }, ["head", "base", "title", "body", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, PR_INPUT_KEYS);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().createPr({
            head: req.head, base: req.base, title: req.title, body: req.body,
            checklistConfirmed: req.checklistConfirmed, confirmed: true,
          }));
          if (out && out.ok === true && Number.isSafeInteger(out.number)) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["list:", "counts", "mine:created:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 发表评论（契约 §6；弹幕同此工具，正文上限 8000 不变）。A2：成功后失效 comments:<n>:*＋
     * topic:<n>＋list:*＋mine:commented:*。 */
    community_comment: {
      description: "Post a comment on a community topic",
      inputSchema: schema({ issue: POS, body: { type: "string" }, confirmed: { type: "boolean" } }, ["issue", "body", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["issue", "body", "confirmed"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().createComment({ issue: req.issue, body: req.body, confirmed: true }));
          if (out && out.ok === true) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["comments:" + req.issue + ":", "topic:" + req.issue, "list:", "mine:commented:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    /* 先查再重试（契约 §6.1）：只读核对，不占写闸、不需要 confirmed。 */
    community_comment_verify: {
      description: "Check whether a comment was already posted before retrying",
      inputSchema: schema({ issue: POS, body: { type: "string" }, since: { type: "string" } }, ["issue", "body", "since"]),
      async run(input) {
        try {
          const req = strictInput(input, ["issue", "body", "since"]);
          if (!req) return fail("invalid_input");
          await lazyAuth().autoConnect();   /* 连接态闸在服务层：gh 已登录时先自动接入（进程重启后会话态归零也能先查再重试） */
          return await ghRead(() => lazyWriter().verifyCommentPosted({ issue: req.issue, body: req.body, since: req.since }));
        } catch (e) { return internal(e); }
      },
    },
    /* 话题链先查再重试（R2-A）：unknown_outcome 后按标题＋时间窗只读核对是否已发出，
     * 不占写闸、不需要 confirmed、绝不自动重发——结果只驱动页面的待确认浮层。 */
    community_topic_verify: {
      description: "Check whether a topic was already posted before retrying",
      inputSchema: schema({ title: { type: "string" }, since: { type: "string" } }, ["title", "since"]),
      async run(input) {
        try {
          const req = strictInput(input, ["title", "since"]);
          if (!req) return fail("invalid_input");
          await lazyAuth().autoConnect();   /* 连接态闸在服务层，与评论链同口径 */
          return await ghRead(() => lazyWriter().verifyTopicPosted({ title: req.title, since: req.since }));
        } catch (e) { return internal(e); }
      },
    },
    /* 本人评论管理（契约 §6.2 增补，T072）：编辑／删除当前登录账号自己的评论与 unknown_outcome 后的
     * 单条核对。与话题／评论／Reaction 共用同一把在途闸（inFlightType="comment_edit"/"comment_delete"，
     * 同一时刻仍只允许一笔写入在途）；校验与并发前置核对都在 community-write。服务端权限优先：
     * 403→forbidden、404→not_found 一律按失败返回，绝不按成功收尾；编辑带打开编辑器时的快照
     * （expectedBody／expectedUpdatedAt 至少其一），提交前先 GET 单条核对，不一致回 conflict 且零
     * PATCH（不覆盖别人的改动）；超时 kill／maxBuffer／退出 0 回执不可读→unknown_outcome，页面经
     * community_comment_lookup 先查再重试，绝不自动重发。 */
    community_comment_edit: {
      description: "Edit the current identity's own comment (conflict-checked before submit)",
      inputSchema: schema({ commentId: POS, body: { type: "string" }, expectedBody: { type: "string" }, expectedUpdatedAt: { type: "string" }, confirmed: { type: "boolean" } }, ["commentId", "body", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["commentId", "body", "expectedBody", "expectedUpdatedAt", "confirmed"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().editComment({ commentId: req.commentId, body: req.body, expectedBody: req.expectedBody, expectedUpdatedAt: req.expectedUpdatedAt, confirmed: true }));
          /* A2：只有评论 id 不知所属帖号 → 按「全部已缓存 comments:*／topic:*」收口；列表与
           * 参考同规一并失效（invalidateLoungeCachesAfterWrite 对编辑也清 index——评论编辑会
           * 推进话题 updated 排序）。 */
          if (out && out.ok === true) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["comments:", "topic:", "list:", "mine:commented:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    community_comment_delete: {
      description: "Delete the current identity's own comment",
      inputSchema: schema({ commentId: POS, confirmed: { type: "boolean" } }, ["commentId", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["commentId", "confirmed"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().deleteComment({ commentId: req.commentId, confirmed: true }));
          /* A2：删除使帖子的评论计数与 updated 排序变化 → 与评论同口径再清 list:*。 */
          if (out && out.ok === true) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["comments:", "topic:", "list:", "mine:commented:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    community_comment_lookup: {
      description: "Look up one comment by id (unknown-outcome check before retrying)",
      inputSchema: schema({ commentId: POS }, ["commentId"]),
      async run(input) {
        try {
          const req = strictInput(input, ["commentId"]);
          if (!req) return fail("invalid_input");
          return await ghRead(() => lazyWriter().readComment({ commentId: req.commentId }));
        } catch (e) { return internal(e); }
      },
    },
    /* 图片存储目标（契约 §6.2 增补，T062）：「用户明示授权的公开存储目标」＝用户自己拥有、愿意公开的
     * GitHub 仓库目录（kind 固定 github-repo）。缺省无目标 → 上传禁用（community_upload 回 no_target
     * 零请求）；绝不自动创建仓库（全链路无任何建仓端点调用）。设置／清除必须 confirmed:true；设置回包
     * 回显 publicUrl（https://github.com/<owner>/<repo>）供页面确认公开范围。落盘
     * <dataPath>/community/upload-target.json（0600 原子写，community-upload.cjs；目标内容不进日志）。 */
    community_upload_target: {
      description: "Read, set or clear the user-authorized public storage target for community images",
      inputSchema: schema({
        action: { type: "string", enum: ["get", "set", "clear"] },
        owner: { type: "string" }, repo: { type: "string" }, path: { type: "string" }, branch: { type: "string" },
        confirmed: { type: "boolean" },
      }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "owner", "repo", "path", "branch", "confirmed"]);
          if (!req) return fail("invalid_input");
          const service = lazyUploads();
          if (!service) return fail(req.action === "get" ? "read_failed" : "write_failed");
          if (req.action === "get") {
            if (req.owner !== undefined || req.repo !== undefined || req.path !== undefined || req.branch !== undefined || req.confirmed !== undefined) return fail("invalid_input");
            return service.target.get();
          }
          if (req.confirmed !== true) return fail("invalid_input");
          if (req.action === "set") {
            return service.target.set({ kind: "github-repo", owner: req.owner, repo: req.repo, path: req.path, branch: req.branch, confirmed: true });
          }
          if (req.action !== "clear") return fail("invalid_input");
          if (req.owner !== undefined || req.repo !== undefined || req.path !== undefined || req.branch !== undefined) return fail("invalid_input");
          return service.target.clear();
        } catch (e) { return internal(e); }
      },
    },
    /* 图片上传（契约 §6.2 增补，T062）：与话题／评论同一写入纪律——confirmed、在途闸（community-upload
     * 内部单飞，busy 拒并发）、unknown_outcome 不盲重试、凭据零接触（gh 自持登录态）、本地写预算（ghWrite）。
     * 远端路径与文件名全部由扩展侧从已授权目标生成（时间戳＋内容哈希＋白名单扩展名），页面无法指定；
     * 类型白名单 png/jpeg/gif/webp＋魔数双校验（svg 一律拒）、≤5MB；回包链接只认 GitHub 主机。 */
    community_upload: {
      description: "Upload one community image to the authorized public storage target",
      inputSchema: schema({ data: { type: "string" }, contentType: { type: "string" }, altText: { type: "string" }, confirmed: { type: "boolean" } }, ["data", "contentType", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["data", "contentType", "confirmed", "altText"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          /* T072：altText 可选——服务端净化（剥 [ ] ( ) < > ` 与换行、≤80、敏感串回退 "image"）
           * 后作 markdown 的 alt；缺省行为不变（用插件生成名）。 */
          return await ghWrite(() => lazyUploads().upload.upload({ data: req.data, contentType: req.contentType, altText: req.altText, confirmed: true }));
        } catch (e) { return internal(e); }
      },
    },
    /* 本地收藏与历史（契约 §6.2 增补，T065）：按 auth.cacheKey() 分文件的本地存储（community-local.cjs，
     * <dataPath>/community/local/<身份编码>.json，0600 原子写，内容只有帖号与时间戳）。纯本地读写：
     * 零网络、零 gh、不消耗限流预算；身份切换自然隔离（guest 也能收藏）。favorite／unfavorite／
     * markRead／touch 是本地可逆操作，不需要 confirmed（且不接受 confirmed 多余键）；clearHistory／
     * clearAll 是破坏性清除，必须 confirmed:true——clearHistory 只清最近访问与已读、保留收藏，
     * clearAll 清全部本地数据；草稿在另一文件族（community/drafts），任何清除都不触碰。
     * 回包恒带三表快照与 identityKey，页面据此一次到位重画并识别换号。 */
    community_local: {
      description: "Read and update the current identity's local favorites, read marks, recent visits and the unread-alerts switch",
      inputSchema: schema({
        action: { type: "string", enum: ["get", "favorite", "unfavorite", "markRead", "touch", "clearHistory", "clearAll", "unreadRemind"] },
        issue: POS, confirmed: { type: "boolean" }, enabled: { type: "boolean" },
      }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "issue", "confirmed", "enabled"]);
          if (!req) return fail("invalid_input");
          const service = lazyLocal();
          if (!service) return fail(req.action === "get" || req.action === "unreadRemind" ? "read_failed" : "write_failed");
          const identity = lazyAuth().cacheKey();
          /* T066：本地布尔开关（无 CAS，上次写胜）；缺省（无 enabled 键）＝读。 */
          if (req.action === "unreadRemind") {
            if (req.issue !== undefined || req.confirmed !== undefined) return fail("invalid_input");
            if (req.enabled === undefined) {
              refreshUnread();
              return Object.assign(service.get(identity), { identityKey: identity, unread: unreadHasNew === true });
            }
            const saved = service.setUnreadRemind(identity, req.enabled);
            refreshUnread();
            if (saved.ok) return Object.assign(saved, { identityKey: identity, unread: unreadHasNew === true });
            return Object.assign(saved, { identityKey: identity });
          }
          if (req.action === "get") {
            if (req.issue !== undefined || req.confirmed !== undefined || req.enabled !== undefined) return fail("invalid_input");
            const snap = service.get(identity);
            refreshUnread();
            return Object.assign(snap, { identityKey: identity, unread: unreadHasNew === true });
          }
          if (req.action === "clearHistory" || req.action === "clearAll") {
            if (req.issue !== undefined || req.confirmed !== true || req.enabled !== undefined) return fail("invalid_input");
            const cleared = req.action === "clearHistory" ? service.clearHistory(identity) : service.clearAll(identity);
            refreshUnread();
            return Object.assign(cleared, { identityKey: identity });
          }
          if (req.confirmed !== undefined || req.enabled !== undefined || !validIssue(req.issue)) return fail("invalid_input");
          let out;
          if (req.action === "favorite") out = service.favorite(identity, req.issue);
          else if (req.action === "unfavorite") out = service.unfavorite(identity, req.issue);
          else if (req.action === "markRead") out = service.markRead(identity, req.issue);
          else if (req.action === "touch") out = service.touch(identity, req.issue);
          else return fail("invalid_input");
          refreshUnread();   /* 已读/最近访问变更可能翻转未读位：事件点重算（内部无变化零写零通知） */
          return Object.assign(out, { identityKey: identity });
        } catch (e) { return internal(e); }
      },
    },
    /* 草稿（契约 §6.2）：身份键只取 auth.cacheKey()（页面不传、无法伪造），页面只带帖键。 */
    community_draft_get: {
      description: "Read a community draft of the current identity",
      inputSchema: schema({ key: { type: "string" } }, ["key"]),
      async run(input) {
        try {
          const req = strictInput(input, DRAFT_KEYS_GET);
          const store = lazyDrafts();
          if (!req || !store) return fail(!req ? "invalid_input" : "read_failed");
          return await store.load(lazyAuth().cacheKey(), req.key);
        } catch (e) { return internal(e); }
      },
    },
    community_draft_set: {
      description: "Save a community draft for the current identity",
      inputSchema: schema({ key: { type: "string" }, title: { type: "string" }, body: { type: "string" } }, ["key", "title", "body"]),
      async run(input) {
        try {
          const req = strictInput(input, DRAFT_KEYS_SET);
          const store = lazyDrafts();
          if (!req || !store) return fail(!req ? "invalid_input" : "write_failed");
          return await store.save(lazyAuth().cacheKey(), req.key, { title: req.title, body: req.body });
        } catch (e) { return internal(e); }
      },
    },
    community_draft_drop: {
      description: "Delete a community draft of the current identity",
      inputSchema: schema({ key: { type: "string" } }, ["key"]),
      async run(input) {
        try {
          const req = strictInput(input, DRAFT_KEYS_GET);
          const store = lazyDrafts();
          if (!req || !store) return fail(!req ? "invalid_input" : "write_failed");
          return await store.remove(lazyAuth().cacheKey(), req.key);
        } catch (e) { return internal(e); }
      },
    },
    /* 快捷弹幕绑定的综合讨论帖（契约 §6.2 增补，T056）：缺省 null＝未配置（禁止猜测）；绑定时经只读核对
     * 「存在、是 issue 不是 PR、未锁定」才落盘（核对走读链通道：缓存优先、消耗读预算）；清除传 null。
     * 落盘只在 preferences.json 顶层 quickIssue 键。 */
    community_quick_issue: {
      description: "Read, verify-and-bind, or clear the pinned community topic used by quick messages",
      inputSchema: schema({ action: { type: "string", enum: ["get", "set"] }, issue: { type: ["integer", "null"], minimum: 1 }, confirmed: { type: "boolean" } }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "issue", "confirmed"]);
          if (!req) return fail("invalid_input");
          if (!prefs) return fail(req.action === "get" ? "read_failed" : "write_failed");
          if (req.action === "get") {
            if (req.issue !== undefined || req.confirmed !== undefined) return fail("invalid_input");
            return ok({ quickIssue: prefs.readQuickIssue() });
          }
          if (req.action !== "set" || req.confirmed !== true) return fail("invalid_input");
          const issue = req.issue;
          if (issue !== null && !validIssue(issue)) return fail("invalid_input");
          if (issue === null) return prefs.setQuickIssue(null);
          lazyGh();
          const topic = await readThrough({
            key: "topic:" + issue, lane: "quick", focus: null, session: null, refresh: false,
            run: () => client.getTopic({ issue }),
            payload: (r) => ({ topic: r.topic, links: r.links }),
            decorate: withRateLimit,
          });
          /* T058（A06 lead 复查项④）：限流／断网类失败整包透传恢复信息——retryAt（ISO）与
           * retryText（zh/en 文案）由读链统一通道（retryInfo）生成，绑定失败的回包与列表/详情
           * 同口径，页面可显示恢复时刻。 */
          if (!topic.ok) {
            const extra = { kind: topic.kind, retryable: topic.retryable === true };
            if (topic.retryAt) extra.retryAt = topic.retryAt;
            if (topic.retryText) extra.retryText = topic.retryText;
            return fail(topic.error, extra);
          }
          if (!isPlainObject(topic.topic) || topic.topic.kind !== "issue") return fail("invalid_input", { detail: "not-an-issue" });
          if (topic.topic.locked === true) return fail("locked");
          const saved = prefs.setQuickIssue(issue);
          return saved.ok ? ok({ quickIssue: issue, topic: { number: issue, title: String(topic.topic.title || "").slice(0, 256), locked: false } }) : saved;
        } catch (e) { return internal(e); }
      },
    },
    /* 弹幕控制偏好（契约 §6.2 增补，T055）：与侧栏偏好同文件不同键；读回缺省形态，写为部分补丁合并。
     * T071（2026-12-29 参考对齐）：ticker 增可选 draft（弹幕草稿，字符串 ≤240 字符，超长或非串
     * invalid_input；读回缺省空串）。纯本地文件读写：不消耗限流预算、不需要 confirmed。 */
    community_ticker_prefs: {
      description: "Read or update the community ticker preferences (fold, global pause, speed, draft)",
      inputSchema: schema({
        action: { type: "string", enum: ["get", "set"] },
        ticker: { type: "object", properties: { folded: { type: "boolean" }, paused: { type: "boolean" }, speed: { type: "number", enum: [0.5, 1, 1.5, 2] }, draft: { type: "string", maxLength: 240 } }, additionalProperties: false },
      }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "ticker"]);
          if (!req) return fail("invalid_input");
          if (!prefs) return fail(req.action === "get" ? "read_failed" : "write_failed");
          if (req.action === "get") {
            if (req.ticker !== undefined) return fail("invalid_input");
            return ok({ ticker: prefs.readTicker() });
          }
          if (req.action !== "set") return fail("invalid_input");
          return prefs.updateTicker(req.ticker);
        } catch (e) { return internal(e); }
      },
    },
    /* 布局偏好（契约 §6.2 增补，T045）：列表／详情分隔条宽度；读回缺省形态，写为部分补丁合并。纯本地文件读写。 */
    community_ui_prefs: {
      description: "Read or update the community layout preferences (list/detail splitter width)",
      inputSchema: schema({
        action: { type: "string", enum: ["get", "set"] },
        ui: { type: "object", properties: { splitWidth: { type: "integer", minimum: 240, maximum: 720 } }, additionalProperties: false },
      }, ["action"]),
      async run(input) {
        try {
          const req = strictInput(input, ["action", "ui"]);
          if (!req) return fail("invalid_input");
          if (!prefs) return fail(req.action === "get" ? "read_failed" : "write_failed");
          if (req.action === "get") {
            if (req.ui !== undefined) return fail("invalid_input");
            return ok({ ui: prefs.readUi() });
          }
          if (req.action !== "set") return fail("invalid_input");
          return prefs.updateUi(req.ui);
        } catch (e) { return internal(e); }
      },
    },
    /* Reaction（契约 §6.2）：与话题／评论共用同一把在途闸；校验在 community-write。 */
    community_reaction_list: {
      description: "List reactions on a community topic or comment",
      inputSchema: schema({ issue: POS, commentId: POS }),
      async run(input) {
        try {
          const req = strictInput(input, ["issue", "commentId"]);
          if (!req) return fail("invalid_input");
          return await ghRead(() => lazyWriter().listReactions({ issue: req.issue, commentId: req.commentId }));
        } catch (e) { return internal(e); }
      },
    },
    community_reaction_add: {
      description: "Add a reaction to a community topic or comment",
      inputSchema: schema({ issue: POS, commentId: POS, content: { type: "string" }, confirmed: { type: "boolean" } }, ["content", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["issue", "commentId", "content", "confirmed"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().addReaction({ issue: req.issue, commentId: req.commentId, content: req.content, confirmed: true }));
          /* A2：已知帖号按 comments:<n>:*＋topic:<n>＋list:* 收口；只有评论 id 不知所属帖号 →
           * 按全部已缓存 comments:*／topic:*（再加 list:*）收口（表情计数可能出现在话题聚合
           * 负载与列表排序里，与参考 invalidateLoungeCachesAfterWrite 同规）。 */
          if (out && out.ok === true) {
            invalidateAfterWrite(lazyAuth().cacheKey(), req.issue !== undefined
              ? ["comments:" + req.issue + ":", "topic:" + req.issue, "list:"]
              : ["comments:", "topic:", "list:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
    community_reaction_drop: {
      description: "Remove a reaction of the current identity",
      inputSchema: schema({ reactionId: POS, confirmed: { type: "boolean" } }, ["reactionId", "confirmed"]),
      async run(input) {
        try {
          const req = strictInput(input, ["reactionId", "confirmed"]);
          if (!req || req.confirmed !== true) return fail("invalid_input");
          const out = await ghWrite(() => lazyWriter().removeReaction({ reactionId: req.reactionId, confirmed: true }));
          /* A2：reactionId 不携带所属帖号 → 按全部已缓存 comments:*／topic:*（再加 list:*）收口。 */
          if (out && out.ok === true) {
            invalidateAfterWrite(lazyAuth().cacheKey(), ["comments:", "topic:", "list:"]);
          }
          return out;
        } catch (e) { return internal(e); }
      },
    },
  };
  /* 契约 §6 原有的 community_reaction（只覆盖 add 语义）保留为 community_reaction_add 的别名：
   * 页面 40-api.js 的 ZC.api.reaction 仍按该名调用；输入形状与 add 相同。 */
  tools.community_reaction = Object.assign({}, tools.community_reaction_add, { description: "Alias of community_reaction_add" });

  /* ---------- 打开请求消费（契约 §2–§4）---------- */
  function remember(id) {
    handled.push(id);
    if (handled.length > HANDLED_MAX) handled.splice(0, handled.length - HANDLED_MAX);
  }
  /* FIX-011（契约 §3.3／§4.1／§4.3）：opened ACK 的 ready 位只折「与本次打开请求对应的实例」的就绪。
   * 归属：open 期间新登记的实例＝本次打开目标（宿主新窗新开必经 onDidOpen，取最新一个）；
   * 无新实例（宿主复用聚焦旧标签）时仅在恰有一个存活实例时归属它——单实例下「最近一次 open 的
   * 实例」（§4.1）无歧义。多实例且无新实例＝无法对应到发起窗口，返回 "unknown"：ACK 记未确认
   * （ready:false），绝不拿任意存活实例代答。返回 true／false／"unknown"。 */
  function openReadyState(before) {
    let target = null;
    for (const v of openViews) { if (!before.has(v)) target = v; }
    if (!target) {
      if (openViews.size !== 1) return "unknown";
      for (const v of openViews) target = v;
    }
    return readyViews.has(target);
  }
  /* 请求形状校验：v===1、requestId 与文件名逐字相等、viewId 恒 community、createdAt／ttlMs 为数且 ttl 不超过上限。 */
  function openRequestValid(body, requestId) {
    return !!body && typeof body === "object" && !Array.isArray(body) && body.v === 1 && body.requestId === requestId
      && body.viewId === "community" && typeof body.createdAt === "number" && Number.isFinite(body.createdAt)
      && typeof body.ttlMs === "number" && body.ttlMs > 0 && body.ttlMs <= OPEN_REQ_TTL_MS + 1000;
  }
  /* 应答原子写（契约 §3.2）：同目录临时文件（wx 独占、0600）→ rename；失败只返回 false，不抛。 */
  function writeOpenAck(requestId, ok, ready, error) {
    const dir = d.runtimeDir;
    if (!dir || !/^[0-9a-f]{32}$/.test(requestId)) return false;
    let tmp = "";
    try {
      fs.mkdirSync(dir, { recursive: true });
      const payload = { v: 1, requestId, ok: !!ok, ready: !!ready, ts: Date.now() };
      if (!ok && error) payload.error = String(error);
      tmp = path.join(dir, ".community-ack.tmp." + process.pid + "." + Date.now() + "." + Math.random().toString(36).slice(2));
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, path.join(dir, "community-ack-" + requestId + ".json"));
      tmp = "";
      return true;
    } catch { return false; } finally {
      if (tmp) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
    }
  }
  /* 扫描并消费：只认请求文件族；不合规或过期的请求不派发、不回执（主进程按 timeout 收尾）并删除文件；
   * 合规请求调用入口注入的 openView，成功／失败都回 ACK（失败带宿主错误码或 open_failed），然后删除请求文件。
   * FIX-013：扫描在途到达的触发不再被单飞丢弃——合并进 scanDirty，本批结束后有界补扫（至多
   * OPEN_SCAN_EXTRA_MAX 轮，补扫期间再来的事件继续合并进同一标记＝持续写入不忙等）；停用后或超出轮数
   * 上限即停，文件留给既有兜底（空闲事件／轮询拍／激活首扫）最终消费或过期。 */
  async function scanOpenRequests() {
    if (scanning || !d.runtimeDir) {
      if (scanning) scanDirty = true;   // FIX-013：在途不丢触发——本批结束后补扫
      return;
    }
    scanning = true;
    try {
      for (let extra = 0; ; extra += 1) {
        scanDirty = false;
        const names = fs.readdirSync(d.runtimeDir).filter((n) => OPEN_REQ_FILE_RE.test(n)).sort();
        for (const name of names) {
          const requestId = OPEN_REQ_FILE_RE.exec(name)[2];
          if (handled.indexOf(requestId) >= 0) continue;
          const file = path.join(d.runtimeDir, name);
          let body = null;
          try { body = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { body = null; }
          const fresh = openRequestValid(body, requestId) && (Date.now() - body.createdAt) <= body.ttlMs;
          remember(requestId);
          try { fs.unlinkSync(file); } catch { /* ignore */ }
          if (!fresh) continue;
          let ok = false;
          let error = "open_failed";
          const beforeOpen = new Set(openViews);   // FIX-011：open 前快照——期间新登记的实例即本次打开目标
          if (!active || typeof d.openView !== "function") {
            error = "disposed";
          } else {
            try {
              await d.openView();          // views.open("community", "app")——字面在 extension-main.cjs
              ok = true;
            } catch (e) {
              const code = e && e.code;
              error = OPEN_ERROR_CODES.indexOf(code) >= 0 ? code : "open_failed";
            }
          }
          /* T073（契约 §2/§8 增补）：打开成功且请求带合法 issue 定位 → 目标并入保留投影并唤醒已订阅的活页面
           * （notify 只发 uri，页面自行重读）；无 issue／非法值一律清空目标——普通打开不得复活上一次的定位。
           * 新页面 mount 时的初值读兜底「notify 先于页面就绪」的竞态。notify 循环吞错（旧实例可能无 notify）。 */
          deepLink = ok && body && validIssue(body.issue) ? { v: 1, issue: body.issue, requestId, ts: Date.now() } : null;
          if (ok) {
            for (const view of openViews) { try { view.notify(STATE_URI); } catch { /* ignore */ } }
          }
          writeOpenAck(requestId, ok, ok && openReadyState(beforeOpen) === true, ok ? undefined : error);
        }
        if (!scanDirty || !active || extra >= OPEN_SCAN_EXTRA_MAX) break;   // FIX-013：补扫有界，不忙等
      }
    } catch { /* ignore */ } finally {
      scanning = false;
    }
  }
  /* 运行目录事件：只认请求文件名与轮询拍的空文件名（漏事件兜底），其它文件一律忽略。 */
  function onRuntimeEvent(filename) {
    if (typeof filename === "string" && filename !== "" && !OPEN_REQ_FILE_RE.test(filename)) return;
    void scanOpenRequests();
  }

  async function activate() {
    try {
      if (active) return;   // 幂等：重复激活不重复注册（宿主对重复注册是静默覆盖，这里干脆不调）
      if (!ctx || !ctx.views || typeof ctx.views.register !== "function") {
        lastError = "views_unsupported";
        return;
      }
      auth = null;   // 新一代：服务单例全部重建（上一代停用时留在内存里的对象不再被新调用使用）
      writer = null;
      drafts = null;
      gh = null;
      client = null;
      gate = null;
      pool = null;
      cache = null;
      participation = null;
      local = null;
      oauth = null;             // T061：新一代单例（上一代停用时留在内存的对象不再被新调用使用）
      oauthSessionId = null;
      indexStates.clear();      // B-A：新一代全仓索引从零重建（上一代内存快照不再可信）
      registration = ctx.views.register(VIEW_ID, {
        entry: VIEW_ENTRY,
        onDidOpen(view) {
          openViews.add(view);
          try {
            if (view && typeof view.onDidClose === "function") {
              view.onDidClose(() => {
                openViews.delete(view);
                disposeSession(view);   // 契约 §4.4：注销该实例的在途引用（无订阅请求到达即丢弃）
              });
            }
          } catch { /* ignore */ }
        },
        resources: {
          [STATE_URI]: {
            mimeType: "application/json",
            read: async () => JSON.stringify(stateProjection()),
          },
        },
        tools,
      });
      active = true;
      lastError = null;
      if (typeof d.onRuntimeDirEvent === "function") {
        try { unsubRuntime = d.onRuntimeDirEvent(onRuntimeEvent); } catch { unsubRuntime = null; }
      }
      void scanOpenRequests();   // 激活即扫一次：扩展不在场期间落下的有效请求不丢
      unreadRemindOn = false;   // 新一代未读位从零重算（单例已重建，旧代内存值不再可信）
      unreadHasNew = false;
      refreshUnread();   // T066：激活初算一次（纯本地读）；与上次投影有差异才写盘通知
    } catch (e) {
      lastError = String((e && e.message) || e || "activate failed").slice(0, 300);
      registration = null;
      active = false;
    }
  }

  /* 偏好投影（契约 §5.3）：扩展→主进程→Overlay 只传布尔与 revision，与 community_preferences 工具同源。
   * 入口把它并进 ext-status.json（T025），主进程域按文件变化推帧。读失败／损坏按隐藏（revision 0）。
   * T066：开关开启期间恒带可选键 unreadRemind:true（页面侧 67-unread 以它为开关同步位）；确有未读
   * 再追加 unread:true。两键都是布尔、无用户数据；开关关（或缺省、旧扩展）两键全省略——帧形状与
   * T066 前逐字节相同（零足迹）。值来自未读状态机的纯内存布尔（事件点重算），本函数零 IO 零服务
   * 创建；ext-status 的既有写点与 STATE_URI 资源 read（stateProjection）都按整对象透传，无键白名单。 */
  function preferencesProjection() {
    let sidebarVisible = false;
    let revision = 0;
    let leftCollapsed = false;
    if (prefs) {
      try {
        const current = prefs.read();
        if (current && typeof current.sidebarVisible === "boolean" && Number.isSafeInteger(current.revision)) {
          sidebarVisible = current.sidebarVisible;
          revision = current.revision;
          leftCollapsed = current.leftCollapsed === true;
        }
      } catch { /* 读失败按隐藏 */ }
    }
    if (unreadRemindOn !== true) return { sidebarVisible, revision, leftCollapsed };
    return unreadHasNew === true
      ? { sidebarVisible, revision, leftCollapsed, unreadRemind: true, unread: true }
      : { sidebarVisible, revision, leftCollapsed, unreadRemind: true };
  }
  /* 投影内容：偏好布尔与 revision（与 community_preferences 工具同源）＋就绪视图数＋T073 深链目标
   * deepLink（null｜{v:1, issue, requestId, ts}——帖号与 requestId 是导航元数据，非用户数据、路径或凭证；
   * 旧页面忽略该键）。 */
  function stateProjection() {
    return { ts: Date.now(), openViews: openViews.size, community: preferencesProjection(), deepLink };
  }

  function deactivate() {
    if (!active && !registration) { openViews.clear(); return; }
    active = false;
    if (typeof unsubRuntime === "function") { try { unsubRuntime(); } catch { /* ignore */ } }
    unsubRuntime = null;
    try { if (registration && typeof registration.dispose === "function") registration.dispose(); } catch { /* ignore */ }
    registration = null;
    deepLink = null;   // T073：停用即弃深链目标（新一代从零开始，不复活上一代定位）
    for (const view of openViews) disposeSession(view);
    openViews.clear();
    for (const scope of cacheScopes.values()) {
      try { scope.dispose(); } catch { /* ignore */ }   // 停用后迟到结果不再落盘；磁盘数据不动
    }
    cacheScopes.clear();
    indexStates.clear();   // B-A：内存索引随代次丢弃（磁盘快照保留供重启后首屏）
    /* 服务单例不在这里清空：停用时仍在途的工具调用会在完成时继续引用它们（提前置空会让迟到结果落进
     * internal）；新一代单例由下一次 activate() 开头重建。 */
  }

  function status() {
    return {
      state: active ? "active" : (lastError ? "disabled" : "inactive"),
      viewId: VIEW_ID,
      openViews: openViews.size,
      lastError,
    };
  }

  return { activate, deactivate, status, viewId: VIEW_ID, tools, preferencesProjection };
}

module.exports = { createCommunityMount, VIEW_ID, VIEW_ENTRY };
