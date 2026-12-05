/* providers/04-eastmoney.cjs —— 东方财富快讯源适配器（契约分册 §4.3）。
 * code !== "1" 即业务错误（带 message）；data.fastNewsList[]：summary/title、showTime
 * （北京时间串）；data.sortEnd 是下一页游标（实测 16 位纯数字），拼 URL 前先限字符集
 * （fail-closed，非法游标零请求）。无关键词搜索接口，不声明 news.search。
 * 「【」开头的重要性是启发式，importance 一律 null（不猜方向）。
 * 单页条数 = 请求的 limit（1..50，缺省 20）：上游按 pageSize 返回（2026-12-05 实测 5 / 20 / 50 条各如数），
 * 游标 sortEnd 即本页末条的 code，所以按 limit 取页后游标天然对齐，服务层不必裁。 */
"use strict";

const PROV_EM_CURSOR_RE = /^[0-9A-Za-z ._,:+-]{1,64}$/;

function mktEastmoneyCreate(instruments) {
  const manifest = {
    id: "eastmoney",
    version: "2026.12",
    authType: "none",
    priority: PROV_DEFAULT_PRIORITY.eastmoney,
    attribution: "东方财富",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { pageSize: 20, pageSizeMax: 50, maxBodyBytes: 512 * 1024 } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "news.feed") throw mktErr("unsupported", "eastmoney: capability not declared");
    /* 游标字符集白名单 fail-closed：真实 sortEnd 是纯数字串，其它字符或超长一律拒绝零请求。 */
    const cur = request.params && request.params.cursor != null ? String(request.params.cursor) : "";
    if (cur !== "" && !PROV_EM_CURSOR_RE.test(cur)) {
      throw mktErr("invalid_data", "eastmoney: bad cursor", { detail: "bad-cursor" });
    }
    const nowMs = call.now != null ? call.now : Date.now();
    const pageSize = request.params && request.params.limit != null ? request.params.limit : 20;   // 参数已由 core 校验为 1..50
    const url = "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=" +
      encodeURIComponent(cur) + "&pageSize=" + String(pageSize) + "&req_trace=" + String(Math.floor(nowMs));
    let body;
    try {
      const res = await call.transport.fetch(url, { method: "GET", limitBytes: 512 * 1024 }, call);
      body = provParseJson(provDecodeUtf8(res.bytes), "东财快讯 JSON 解析失败");
    } catch (e) { throw provWrapErr(e, "eastmoney", "news.feed"); }
    if (!body || body.code !== "1" || !body.data || !Array.isArray(body.data.fastNewsList)) {
      const biz = body && body.message != null ? "：" + mktScrubText(body.message) : "";
      throw mktErr("invalid_data", "eastmoney: business error" + biz);
    }
    const items = [];
    let latest = null;
    for (const x of body.data.fastNewsList) {
      const o = x == null ? {} : x;
      const showTime = String(o.showTime == null ? "" : o.showTime);
      const ts = showTime ? provParseBj(showTime.slice(0, 10), showTime.slice(11, 16)) : null;
      const title = o.title != null ? String(o.title) : (o.summary != null ? String(o.summary) : null);
      const summary = o.summary != null ? String(o.summary) : null;
      const upstreamCode = o.code != null ? String(o.code) : null;
      const id = "eastmoney:" + (upstreamCode != null && upstreamCode !== "" ? upstreamCode : provStableHash(showTime + "|" + title));
      items.push({
        id,
        providerId: "eastmoney",
        publishedAt: ts,
        title,
        summary,
        url: null,                       // 东财接口未给外链；渲染层禁用跳转
        importance: null,                // 「【」启发式不进 importance
        tags: [],
      });
      if (ts != null && (latest == null || ts > latest)) latest = ts;
    }
    const nextCursor = body.data.sortEnd != null ? String(body.data.sortEnd) : null;
    return {
      items,
      cursor: nextCursor,
      hasMore: items.length >= pageSize && nextCursor != null && nextCursor !== "",   // 没取满一页 = 已经到头
      providerTimestamp: latest,
    };
  }

  return {
    id: "eastmoney",
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
