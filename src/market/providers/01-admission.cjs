/* providers/01-admission.cjs —— 准入登记表（契约分册 §6）与登记门。
 * 原则：代码 MIT 不等于数据权利。状态只允许 APPROVED | BLOCKED，只由受审登记表写入；
 * 配置（market_providers）没有准入字段，用户不能覆盖（总纲 D08）。
 * mktBuildRegistry({config, admission, credentialGet})：只有 admission === "APPROVED"、配置
 * providers[id].enabled === true、且 needsCredential 的源已带凭据（credentialGet(id) 真值）才登记；
 * 传输层白名单再拦一道（host 白名单）。
 * 现状（2026-12-07）：新浪 / 腾讯 / 东财 APPROVED——维护者决定，没有供应方书面许可（契约分册 §6.0）；
 * 金十 APPROVED（needsCredential）——用户自备 Token 的官方客户端模式，未设 Token 时登记门挡住，
 * 扩展状态文件也按生效准入降回 BLOCKED。2026-12-07 起已准入源默认开启（维护者决定）：
 * 全新安装开总开关即三源在册；金十仍需设 Token 后显式开启（计费源不静默启用）。 */
"use strict";

const MARKET_PROVIDER_ADMISSION = [
  {
    id: "sina", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#sina_hq", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#sina_quote_intraday", date: "2026-12-04" },
      { kind: "terms-missing", note: "无官方接口条款；强制 Referer 证明存在主动反爬", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走新浪 25/25 个品种成功；日 K 上证 10 根、中证500 5 根", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：新浪官方授权，或改走智研平台授权 API 并留存证据"],
  },
  {
    id: "tencent", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#tencent_qt", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#tencent_minute_mkline", date: "2026-12-04" },
      { kind: "terms-missing", note: "网页自用接口，社区整理字段表，无行情接口开放授权", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：只走腾讯 25/25 个品种成功；日 K 上证 / 恒生科技 / 道琼斯 / 标普成功", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：腾讯官方书面许可，或改用合规行情产品并留存授权证据；补齐量单位与字段表的官方出处"],
  },
  {
    id: "eastmoney", admission: "APPROVED", approvedAt: "2026-12-05", updatedAt: "2026-12-05",
    evidence: [
      { kind: "smoke", ref: "TECH-VERIFICATION.json#eastmoney_fastnews", date: "2026-12-03" },
      { kind: "smoke", ref: "LIVE-SMOKE.json#eastmoney_paging", date: "2026-12-04" },
      { kind: "terms-missing", note: "存在一般条款但均未授权程序化调用内部接口；快讯文本版权归东财", date: "2026-12-04" },
      { kind: "smoke", ref: "PR #682 真实数据验证：快讯 pageSize 5 / 20 / 50 各如数返回", date: "2026-12-05" },
      { kind: "maintainer-decision", note: "维护者决定准入：没有供应方书面许可，用的是对方网页自用的非公开接口；风险由项目与维护者承担。用户显式启用该源后才会发请求", date: "2026-12-05" },
    ],
    conditions: [],
    maintainerNeeds: ["准入后仍待补：东财官方授权或改走 Choice 接口并留存证据"],
  },
  {
    id: "jin10", admission: "APPROVED", approvedAt: "2026-12-07", updatedAt: "2026-12-07", needsCredential: true,
    evidence: [
      { kind: "terms-missing", note: "mcp.jin10.com/app 条款正文未取得；上游对数据权利有明确主张，客户端模式是官方预期用法", date: "2026-12-04" },
      { kind: "smoke-missing", note: "无合法 Token，未做真实 smoke；协议按规范与参考实现离线验证", date: "2026-12-04" },
      { kind: "maintainer-decision", note: "维护者决定准入：金十 MCP 是官方客户端模式，没有供应方书面许可，凭用户自备 Token 按其开通协议运行，每个用户只动自己账号的额度；登记门按 needsCredential 挡住未设 Token 的源（不登记、零请求），扩展状态文件同步按生效准入降回 BLOCKED。条款归档与真实 smoke 仍是待补项", date: "2026-12-07" },
    ],
    conditions: ["凭用户自备 Token 按其开通协议；不再分发；署名「金十数据」；缓存条款未取得按最严执行"],
    maintainerNeeds: [
      "准入后仍待补：归档 mcp.jin10.com/app 用户协议/条款正文（含允许用途、缓存、地域）",
      "用合法账号实测 tools/list、各工具 schema、延迟与字段",
      "记录真实额度数值与 reset 规则",
      "以上补齐后写入本登记表 evidence（admission 已是 APPROVED，2026-12-07 维护者决定）",
    ],
  },
];

/* 默认路由优先级（契约分册 §5）：轻量免费源优先，金十备用；东财快讯兜底。 */
const PROV_DEFAULT_PRIORITY = { sina: 1, tencent: 2, jin10: 9, eastmoney: 10 };

/* 登记门：admission 表 × 配置（× 凭据）→ { instruments, providers, routes }。
 * admission 参数允许测试注入等效形状的表；没传才用受审登记表。
 * credentialGet(profile) 可选：needsCredential 的源（金十）没有可用凭据就不登记——不进路由链，
 * 查询直接落到其它源，而不是每笔查询先在金十上空转一轮失败。 */
function mktBuildRegistry(opts) {
  const o = opts == null ? {} : opts;
  // 传了但不是非空数组（空数组、null、字符串）→ 一个都不登记：畸形入参不得静默换成生产登记表（fail-closed）
  const table = o.admission === undefined ? MARKET_PROVIDER_ADMISSION : (Array.isArray(o.admission) ? o.admission : []);
  const config = o.config == null ? {} : o.config;
  const providersCfg = config.providers == null ? {} : config.providers;
  const routesCfg = config.routes == null ? {} : config.routes;
  const credentialGet = typeof o.credentialGet === "function" ? o.credentialGet : null;
  const factories = {
    sina: mktSinaCreate,
    tencent: mktTencentCreate,
    eastmoney: mktEastmoneyCreate,
    jin10: mktJin10SourceCreate,
  };
  const providers = [];
  for (const rec of table) {
    if (!rec || typeof rec.id !== "string") continue;
    if (rec.admission !== "APPROVED") continue;               // 准入门（双层 fail-closed 的第一层）
    const cfg = mktIsOwn(providersCfg, rec.id);
    if (!cfg || cfg.enabled !== true) continue;               // 配置里显式启用才登记
    if (rec.needsCredential === true && (!(credentialGet && credentialGet(rec.id)))) continue;   // 需凭据的源无凭据不登记（金十：用户自备 Token）
    const factory = mktIsOwn(factories, rec.id);
    if (typeof factory !== "function") continue;
    let adapter = null;
    try { adapter = factory(MKT_INSTRUMENTS); } catch (e) { adapter = null; }
    if (!adapter || adapter.id !== rec.id) continue;
    providers.push(adapter);
  }
  providers.sort((a, b) => {
    const pa = a.manifest && a.manifest.priority != null ? a.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, a.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, a.id));
    const pb = b.manifest && b.manifest.priority != null ? b.manifest.priority : (mktIsOwn(PROV_DEFAULT_PRIORITY, b.id) == null ? 50 : mktIsOwn(PROV_DEFAULT_PRIORITY, b.id));
    return pa - pb;
  });
  /* 路由：按能力列已登记源；config.routes 只能重排已登记且声明该能力的源（fail-closed 过滤）。 */
  const routes = Object.create(null);
  for (const cap of MKT_CAPABILITIES_STAGE_A) {
    const declaring = [];
    for (const p of providers) {
      if (provDeclares(p.manifest, cap, null) || provCapabilityHasAny(p.manifest, cap)) declaring.push(p.id);
    }
    if (!declaring.length) continue;
    const ordered = [];
    const override = mktIsOwn(routesCfg, cap);
    if (Array.isArray(override)) {
      for (const pid of override) {
        if (declaring.indexOf(pid) >= 0 && ordered.indexOf(pid) < 0) ordered.push(pid);
      }
    }
    for (const pid of declaring) {
      if (ordered.indexOf(pid) < 0) ordered.push(pid);
    }
    routes[cap] = ordered;
  }
  return { instruments: MKT_INSTRUMENTS, providers, routes };
}

/* 该 provider 是否为某能力声明了至少一个 instrument。 */
function provCapabilityHasAny(manifest, capability) {
  const caps = manifest && Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  for (const c of caps) {
    if (c && c.capability === capability && Array.isArray(c.instrumentIds) && c.instrumentIds.length) return true;
  }
  return false;
}
