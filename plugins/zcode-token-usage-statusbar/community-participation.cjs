"use strict";
/* 社区讨论 · 我的参与服务（T064；specs/community.md §7「登录后分开本人创建、评论和提及」§8
 * 「固定仓库…分页上限」、specs/community-bridge-contract.md §6.2 读链语义）。
 * 职责只有两件（取数在 community-github 的 client.searchParticipation，读链在工具层的 readThrough）：
 * ① 连接态闸门 session()：登录名来自本机 gh 登录态（community-auth 同源，60s 新鲜窗内 verify 复用、
 *    账号切换经对账降级 guest）。未连接 → {ok:false,error:"not_connected"}，零 gh、零 HTTP——绝不回退
 *    成匿名请求；探测本身失败（gh 抖动／未装）而已连接会话仍按会话身份放行（探测成功且发现账号切换
 *    时 auth 已把会话降为 guest，这里随之拒绝，缓存按 cacheKey 隔离因此不串数据）。
 * ② 读链 spec()：给工具层 readThrough 的规格——缓存键 mine:<kind>:<page>:<perPage>（翻页不同键）、
 *    车道 lane:"participation"（独立，与 list/topic/search/activity 互不误伤）、焦点 focus:"mine:<kind>"
 *    （切分页签才换代丢弃迟到结果，翻页不换代）；run 回调把 kind 与服务端登录名交给客户端，login 不落
 *    任何返回负载（身份数据不进缓存 JSON）；refresh 语义与缓存三态由工具层统一处理。
 * 输入纪律：本模块只接受调用方（工具层）预先严格化的参数，这里仍做同口径复检——kind 枚举、login
 * 字符集白名单、page/perPage 档位，非法一律 {ok:false,error:"invalid_input"} 且零请求、绝不抛。
 * 顶层零副作用零定时器零网络；auth/client 依赖注入，测试全部用假件。 */

const PARTICIPATION_KINDS = Object.freeze(["created", "commented", "mentioned"]);
const PARTICIPATION_LOGIN_RE = /^[A-Za-z0-9-]{1,39}$/;   /* 与 community-auth 的 LOGIN_PATTERN 同规 */
const PARTICIPATION_PAGE_MAX = 10;                       /* 搜索接口只回前 1000 条（契约 §6.2 同上限） */
const PARTICIPATION_PER_PAGES = Object.freeze([25, 50, 100]);
const PARTICIPATION_DEFAULT_PER_PAGE = 50;

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/* options = { auth, client }：auth 为 createCommunityAuth 产物（verify/status），
 * client 为 createGithubClient 产物（searchParticipation）。依赖缺失是装配错误，工厂直接抛 TypeError
 * （编程错误）；运行链上的失败一律结构化返回、绝不外抛。 */
function createCommunityParticipation(options) {
  const opts = isPlainObject(options) ? options : {};
  const auth = opts.auth;
  const client = opts.client;
  if (!auth || typeof auth.status !== "function" || typeof auth.verify !== "function") {
    throw new TypeError("community-participation: auth 必须是 createCommunityAuth 产物");
  }
  if (!client || typeof client.searchParticipation !== "function") {
    throw new TypeError("community-participation: client 必须是带 searchParticipation 的 createGithubClient 产物");
  }

  /* 连接态闸门：会话态与身份快照同步读取（进程内单线程，取值后同栈使用），已连接才 verify——
   * 未连接／未登录零 gh 零 HTTP；verify 探测发现账号切换时 auth 已把会话降 guest，随之拒绝。 */
  function session() {
    const before = auth.status();
    if (!before || before.state !== "connected" || !isPlainObject(before.identity) ||
      typeof before.identity.login !== "string") {
      return Promise.resolve({ ok: false, error: "not_connected" });
    }
    return auth.verify().then(() => {
      const after = auth.status();
      if (after && after.state === "connected" && isPlainObject(after.identity) &&
        typeof after.identity.login === "string" &&
        PARTICIPATION_LOGIN_RE.test(after.identity.login)) {
        return { ok: true, login: after.identity.login };
      }
      return { ok: false, error: "not_connected" };
    }, () => ({ ok: false, error: "not_connected" }));
  }

  /* 复检（与工具层同口径，防旁路调用）：非法输入 {ok:false,error:"invalid_input"}，零请求。 */
  function validate(input) {
    if (!isPlainObject(input)) return null;
    for (const key of Object.keys(input)) {
      if (key !== "kind" && key !== "login" && key !== "page" && key !== "perPage" &&
        key !== "refresh" && key !== "session") {
        return null;
      }
    }
    if (typeof input.kind !== "string" || PARTICIPATION_KINDS.indexOf(input.kind) < 0) return null;
    if (typeof input.login !== "string" || !PARTICIPATION_LOGIN_RE.test(input.login)) return null;
    if (input.page !== undefined && (typeof input.page !== "number" || !Number.isSafeInteger(input.page) ||
      input.page < 1 || input.page > PARTICIPATION_PAGE_MAX)) return null;
    if (input.perPage !== undefined && (typeof input.perPage !== "number" ||
      PARTICIPATION_PER_PAGES.indexOf(input.perPage) < 0)) return null;
    if (input.refresh !== undefined && typeof input.refresh !== "boolean") return null;
    return input;
  }

  /* 读链规格（工具层 readThrough 的 spec 形状）：decorate（rateLimit 透出）由工具层补——
   * 那是它的闭包函数，本模块不复制该逻辑。payload 只带公共话题数据与分页元数据：login/kind
   * 身份不回显（kind 回显在客户端结果里，缓存负载里去掉），登录名等身份数据不落缓存 JSON。 */
  function spec(input) {
    const checked = validate(input);
    if (!checked) return { ok: false, error: "invalid_input" };
    const kind = checked.kind;
    const page = checked.page !== undefined ? checked.page : 1;
    const perPage = checked.perPage !== undefined ? checked.perPage : PARTICIPATION_DEFAULT_PER_PAGE;
    const login = checked.login;
    return {
      ok: true,
      spec: {
        key: "mine:" + kind + ":" + page + ":" + perPage,
        lane: "participation",
        focus: "mine:" + kind,
        session: isPlainObject(checked.session) ? checked.session : null,
        refresh: checked.refresh === true,
        run: () => client.searchParticipation({ kind: kind, login: login, state: "all", page: page, perPage: perPage }),
        payload: (r) => ({
          kind: kind,
          page: r.page,
          perPage: r.perPage,
          items: r.items,
          totalCount: typeof r.totalCount === "number" ? r.totalCount : null,
          incompleteResults: r.incompleteResults === true,
          hasNext: r.hasNext === true,
          totalPages: typeof r.totalPages === "number" ? r.totalPages : null,
        }),
      },
    };
  }

  return Object.freeze({
    kinds: PARTICIPATION_KINDS,
    pageMax: PARTICIPATION_PAGE_MAX,
    perPages: PARTICIPATION_PER_PAGES,
    defaultPerPage: PARTICIPATION_DEFAULT_PER_PAGE,
    session: session,
    spec: spec,
  });
}

module.exports = { createCommunityParticipation };
