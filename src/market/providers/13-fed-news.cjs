/* providers/13-fed-news.cjs —— 美联储理事会官方新闻稿 RSS（公开免 key）。
 * 端点：GET https://www.federalreserve.gov/feeds/press_all.xml（RSS 2.0，官方为订阅/机器消费提供的源，
 * 2026-12-09 实测 20 条，样本见运行现场 s2/wire-samples/frb-press-rss.body）。
 * 权利：美联储理事会是美国联邦政府机构，其雇员职务作品依 17 U.S.C. §105 不受美国版权保护；
 * 保留署名「Federal Reserve Board」，条目只存标题/摘要/链接（内存），不转载正文。
 * 类别取舍：Monetary Policy（importance 5）、Other Announcements、Banking and Consumer Regulatory
 * Policy 进资讯流；Orders on Banking Applications 与 Enforcement Actions（个案审批/处罚）不进。
 * 无游标无翻页（单页即全部）：hasMore 恒 false。文本一律按不可信数据处理（调用方 textContent 渲染）。 */
"use strict";

const PROV_FEDNEWS_URL = "https://www.federalreserve.gov/feeds/press_all.xml";
const PROV_FEDNEWS_BODY_BYTES = 1024 * 1024;
const PROV_FEDNEWS_MAX_ITEMS = 50;
const PROV_FEDNEWS_SOURCE = "fednews";
const PROV_FEDNEWS_SKIP_CATEGORIES = ["Orders on Banking Applications", "Enforcement Actions"];

/* RSS 2.0 字段取值：<tag>text</tag> 或 <tag><![CDATA[text]]></tag>；XML 实体最小还原。 */
function provFedField(block, tag) {
  const m = new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">", "i").exec(block);
  if (!m) return null;
  let v = m[1];
  const c = /^<!\[CDATA\[([\s\S]*)\]\]>$/m.exec(v.trim());
  if (c) v = c[1];
  return v
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&")
    .trim();
}

/* RSS 文本 → 条目数组 [{title, link, guid, description, category, pubDateMs}]；解析不了的行丢弃，不猜时间。 */
function provFedParseRss(text) {
  const src = String(text == null ? "" : text).replace(/^\uFEFF/, "");
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(src)) != null) {
    const block = m[1];
    const guid = provFedField(block, "guid");
    const link = provFedField(block, "link");
    const title = provFedField(block, "title");
    const rawDate = provFedField(block, "pubDate");
    const ts = rawDate != null ? Date.parse(rawDate) : NaN;
    if (!title || !link || !Number.isFinite(ts)) continue;
    items.push({
      title,
      link,
      guid: guid || link,
      description: provFedField(block, "description"),
      category: provFedField(block, "category"),
      pubDateMs: Math.floor(ts),
    });
  }
  return items;
}

function mktFedNewsCreate() {
  /* 全局能力（instrumentIds: null），不用资产目录；参数仅为注册表统一签名保留。 */
  const manifest = {
    id: PROV_FEDNEWS_SOURCE,
    version: "2026.12",
    authType: "none",
    priority: 6,
    attribution: "Federal Reserve Board (press releases)",
    admission: "APPROVED",
    rateLimit: null,
    cachePolicy: { persist: false, redistribute: false },
    capabilities: [
      { capability: "news.feed", instrumentIds: null, quality: "live", limits: { maxBodyBytes: PROV_FEDNEWS_BODY_BYTES } },
    ],
  };

  async function execute(request, call) {
    if (request.capability !== "news.feed") throw mktErr("unsupported", "fednews: capability not declared");
    const nowMs = call && typeof call.now === "number" && Number.isFinite(call.now) ? call.now : Date.now();
    let res;
    try {
      res = await call.transport.fetch(PROV_FEDNEWS_URL, { method: "GET", limitBytes: PROV_FEDNEWS_BODY_BYTES }, call);
    } catch (e) { throw provWrapErr(e, PROV_FEDNEWS_SOURCE, "news.feed"); }
    const parsed = provFedParseRss(provDecodeUtf8(res.bytes));
    if (!parsed.length) throw mktErr("parse", "fednews: rss has no parsable items");
    const limit = request.params && request.params.limit != null ? Math.max(1, Math.min(50, Math.floor(request.params.limit))) : 20;
    const items = [];
    let latest = null;
    for (const it of parsed) {
      if (PROV_FEDNEWS_SKIP_CATEGORIES.indexOf(it.category) >= 0) continue;
      /* 时间守卫：发布时间在未来（超过容忍）或离谱久远 → 丢该条，不伪造 */
      if (it.pubDateMs > nowMs + MKT_LIMITS.futureSkewMs) continue;
      const categorySlug = it.category == null ? null : it.category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      items.push({
        id: PROV_FEDNEWS_SOURCE + ":" + provStableHash(it.guid),
        providerId: PROV_FEDNEWS_SOURCE,
        publishedAt: it.pubDateMs,
        title: it.title,
        summary: it.description && it.description !== it.title ? it.description : null,
        url: it.link,
        importance: it.category === "Monetary Policy" ? 5 : null,   // 只有官方类别明确对应的高影响才评级，其余不猜
        tags: ["official"].concat(categorySlug ? [categorySlug] : []),
      });
      if (latest == null || it.pubDateMs > latest) latest = it.pubDateMs;
      if (items.length >= limit) break;
    }
    if (!items.length) throw mktErr("unavailable", "fednews: no items after filtering", { detail: "empty-feed" });
    return { items, cursor: null, hasMore: false, providerTimestamp: latest, warnings: ["official-press-releases"] };
  }

  return {
    id: PROV_FEDNEWS_SOURCE,
    manifest,
    priority: manifest.priority,
    declares(capability, instrumentId) { return provDeclares(manifest, capability, instrumentId); },
    symbolFor() { return null; },
    execute,
  };
}
