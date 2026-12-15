'use strict';
/* 账号管家的团队套餐（GLM Coding Plan team）支持：teamSelectionOf 选择读取、团队只读签发链
 * （getCustomerInfo → zcode-team-api-key → 项目 PAT）、monitor ?type=2 + 团队头、
 * team_unavailable 不冻结、重置卡 TEAM 列表，以及胶囊 ahWindowLabel 对团队 5 小时窗（无 number）的标签。
 * 夹具风格照抄 tests/account-hub.test.cjs 的 fixture(t) 与 tests/quota-team-plan.test.cjs 的
 * SETTING/teamKeyEntry/OK_BODY；UI 部分按 tests/overlay-account-hub.test.cjs 的最小假 DOM 加载方式。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

/* ---------- 团队夹具（与 tests/quota-team-plan.test.cjs 同形） ---------- */
const TEAM_KEY_ID = "9f3c6a1e5b7d4c2a8e0f1a2b3c4d5e6f";
// 团队 monitor 响应形状：CREDIT_LIMIT unit=3（5 小时窗）无 number；unit=6 周窗；TIME_LIMIT unit=5 MCP 月度工具窗
const TEAM_BODY = JSON.stringify({ success: true, data: { level: "max", limits: [
  { type: "CREDIT_LIMIT", unit: 3, percentage: 18, nextResetTime: 1793176110955 },
  { type: "CREDIT_LIMIT", unit: 6, percentage: 40, nextResetTime: 1793276110955 },
  { type: "TIME_LIMIT", unit: 5, percentage: 1.3, nextResetTime: 1795776110955 },
] } });
const PERSONAL_BODY = JSON.stringify({ code: 0, data: { level: "Pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 41 }] } });
const teamKeyEntry = () => ({ apiKey: TEAM_KEY_ID, createTime: "2026-11-20 10:00:00", isHidden: false, keyType: 2, lastUseTime: null,
  name: "zcode-team-api-key", publicKey: "", secretKey: "", tokenType: "", usageScene: 1, useApiKeyUserId: "u-1", useUserName: "团队管理员" });
const teamSel = (org, proj) => ({ providerFamilyConnectionSelections: { bigmodel: { kind: "team-coding-plan", organizationId: org, projectId: proj } } });
// 团队重置卡列表（未过期可用卡 + 不可用卡；服务端 UTC+8 字符串），契约见 tests/quota-team-plan.test.cjs「targetType=TEAM」用例
const FIVE_AT = Date.parse("2028-01-05T09:00:00+08:00");
const WEEK_AT = Date.parse("2028-01-10T09:00:00+08:00");
const resetListBody = () => JSON.stringify({ code: 0, success: true, data: {
  fiveHourResets: [{ available: true, expireTime: "2028-01-05 09:00:00" }, { available: false, expireTime: "2028-01-04 06:00:00" }],
  weekResets: [{ available: true, expireTime: "2028-01-10 09:00:00" }],
} });

function identity(provider, userId, fields = {}) {
  return JSON.stringify({ "oauth:active_provider": provider,
    [`oauth:${provider}:user_info`]: JSON.stringify({ user_id: userId }),
    ...(provider !== "bigmodel" ? { zcodejwttoken: "fixture-session" } : {}), ...fields });
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zusage-account-team-test-"));
  const home = path.join(root, "desktop");
  const moved = path.join(root, "moved");
  const hostSettings = path.join(home, ".zcode", "v2", "setting.json");
  // 与 account-hub.test.cjs 同款：数据目录放假 HOME 下，execFile 换替身（不冷启真实 PowerShell）
  const env = { ZCODE_DESKTOP_HOME_DIR: home, ZCODE_DATA_BASE_DIR: path.join(root, "ignored"), ZUSAGE_ACCOUNTS_DIR: path.join(home, "zusage-accounts") };
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  for (const dir of [path.dirname(hostSettings), path.join(moved, ".zcode", "v2")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(hostSettings, JSON.stringify({ dataBaseDir: moved, providerFamilyDomain: "bigmodel", other: 123 }));
  fs.writeFileSync(path.join(path.dirname(hostSettings), "credentials.json"), "{}");
  const modules = ["../account-core.cjs", "../account-quota.cjs"];
  for (const m of modules) delete require.cache[require.resolve(m)];
  const aclSpy = t.mock.method(require("child_process"), "execFile", (_program, _args, _options, done) => { done(); });
  t.after(() => {
    aclSpy.mock.restore();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const m of modules) delete require.cache[require.resolve(m)];
    fs.rmSync(root, { recursive: true, force: true });
  });
  const [core, quota] = modules.map((m) => require(m));
  // 团队选择写在宿主 setting.json（SETTING_FILE 恒在 HOME/.zcode/v2，dataBaseDir 必须保留否则凭据路径漂移）
  const writeSetting = (extra) => fs.writeFileSync(hostSettings, JSON.stringify(Object.assign({ dataBaseDir: moved, other: 123 }, extra)));
  const bigmodelChannel = () => core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  return { core, quota, hostSettings, moved, writeSetting, bigmodelChannel };
}

/* 团队链路 fetch 桩：按 URL 分发应答并记录全部请求（url/method/headers）。可注入各步自定义应答：
 * info/keys/mint 直接给业务信封对象；monitor 给 ?type=2 的应答（函数 = 按 authorization 变应答，
 * 数字 = 该状态码的 HTTP 拒绝）；resetList 给团队重置列表；subscription 给个人订阅列表应答。
 * 未匹配的 URL 直接抛错，保证用例只见到自己点名的请求。 */
function mockTeamChain(t, { info, keys, mint, monitor, resetList, subscription } = {}) {
  const calls = [];
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = String(url), headers = opts.headers;
    calls.push({ url: u, method: opts.method, headers });
    if (u.endsWith("/api/biz/customer/getCustomerInfo")) {
      const body = info || { code: 0, data: { organizations: [{ organizationId: "org-1", organizationName: "团队机构", projects: [{ projectId: "proj-1", projectName: "团队项目" }] }] } };
      return res(200, JSON.stringify(body));
    }
    if (u.endsWith("/access_tokens")) {
      const body = mint || { code: 0, data: { accessToken: "pat.team.token", tokenType: "Bearer", expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600 } };
      return res(200, JSON.stringify(body));
    }
    if (u.includes("/api_keys") && opts.method === "GET") {
      const body = keys !== undefined ? keys : { code: 0, data: [teamKeyEntry()] };
      return res(200, JSON.stringify(body));
    }
    if (u.endsWith("/usage/quota/limit?type=2")) {
      const body = typeof monitor === "function" ? monitor(headers.authorization) : monitor;
      return body === 401 ? { ok: false, status: 401, text: async () => "" } : res(200, body === undefined ? TEAM_BODY : body);
    }
    if (u.endsWith("/usage/quota/limit")) return res(200, PERSONAL_BODY);   // 个人口径（对照用例）
    if (u.includes("customer-package-reset/list?targetType=TEAM")) return res(200, resetList === undefined ? resetListBody() : resetList);
    if (u.includes("/api/biz/subscription/list")) return res(200, JSON.stringify(subscription || { code: 0, data: [] }));
    throw new Error("fixture: 意外请求 " + u);
  });
  return calls;
}
const stepOf = (calls, urlPart) => calls.filter((c) => c.url.includes(urlPart));

/* ---------- 1. 无团队选择：行为与个人完全一致 ---------- */

test("without a team selection the chain stays strictly personal (no ?type=2, no team headers, zcode-api-key)", async (t) => {
  const { core, quota } = fixture(t);
  const credentials = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials });
  assert.equal(overview.level, "Pro");
  const monitor = stepOf(calls, "/usage/quota/limit");
  assert.equal(monitor.length, 1);
  // 个人 monitor：URL 不带 ?type=2、不带任何团队头、鉴权为签发的个人 PAT
  assert.ok(monitor[0].url.endsWith("https://bigmodel.cn/api/monitor/usage/quota/limit"));
  assert.equal(monitor[0].url.includes("?type=2"), false);
  assert.equal(monitor[0].headers["Bigmodel-Organization"], undefined);
  assert.equal(monitor[0].headers["Bigmodel-Project"], undefined);
  assert.equal(monitor[0].headers.authorization, "pat.personal");
  // 列 key 用个人条目名 zcode-api-key，且列表请求不带团队头
  const keys = stepOf(calls, "/api_keys").filter((c) => c.method === "GET");
  assert.equal(keys.length, 1);
  assert.equal(keys[0].headers["Bigmodel-Organization"], undefined);
  // 个人链的附加数据照旧：订阅列表仍会请求
  assert.equal(stepOf(calls, "/api/biz/subscription/list").length, 1);
});

/* ---------- 2. 有团队选择：完整团队链 + 团队 monitor 口径 + 重置卡 TEAM 列表 ---------- */

test("with a team selection the chain is info → team keys → PAT → monitor?type=2, and reset cards use the TEAM list", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const credentials = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  const calls = mockTeamChain(t);
  const overview = await quota.quotaForSource({ credentials });
  // 签发链顺序：getCustomerInfo → api_keys → access_tokens（重置卡列表同在 /api/biz/ 下，另断言）
  assert.deepEqual(stepOf(calls, "/api/biz/").filter((c) => !c.url.includes("customer-package-reset"))
    .map((c) => [c.method, c.url.split("/api/biz/")[1].split("?")[0]]), [
    ["GET", "customer/getCustomerInfo"],
    ["GET", "v1/organization/org-1/projects/proj-1/api_keys"],
    ["POST", `v1/organization/org-1/projects/proj-1/api_keys/${TEAM_KEY_ID}/access_tokens`],
  ]);
  // api_keys 请求带两个团队头；bigmodel 家族用裸业务 token
  const keys = stepOf(calls, "/api_keys").filter((c) => c.method === "GET")[0];
  assert.equal(keys.headers.authorization, "fixture-login");
  assert.equal(keys.headers["Bigmodel-Organization"], "org-1");
  assert.equal(keys.headers["Bigmodel-Project"], "proj-1");
  // PAT 换发用 Bearer 业务 token
  assert.equal(stepOf(calls, "/access_tokens")[0].headers.authorization, "Bearer fixture-login");
  // 团队 monitor：URL 以 ?type=2 结尾、带团队头、authorization=签发的 PAT（裸头）
  const monitor = stepOf(calls, "/usage/quota/limit?type=2");
  assert.equal(monitor.length, 1);
  assert.ok(monitor[0].url.startsWith("https://bigmodel.cn/api/monitor/usage/quota/limit?type=2"));
  assert.equal(monitor[0].headers.authorization, "pat.team.token");
  assert.equal(monitor[0].headers["Bigmodel-Organization"], "org-1");
  assert.equal(monitor[0].headers["Bigmodel-Project"], "proj-1");
  assert.equal(monitor[0].headers["set-language"], "zh");
  // 归一化：level=max；unit 3/6/5 三条；primary 取 percentage 最高者（周窗 40）
  assert.equal(overview.level, "max");
  assert.deepEqual(overview.limits.map((l) => l.unit), [3, 6, 5]);
  assert.deepEqual([overview.primary.unit, overview.primary.percentage], [6, 40]);
  // 重置卡走 TEAM 列表：PAT + 团队头；只留未过期可用卡的过期时间（与个人 resetCards 形状对齐）
  const reset = stepOf(calls, "customer-package-reset/list?targetType=TEAM");
  assert.equal(reset.length, 1);
  assert.equal(reset[0].headers.authorization, "pat.team.token");
  assert.equal(reset[0].headers["Bigmodel-Organization"], "org-1");
  assert.deepEqual(overview.resetCards.fiveHour, [FIVE_AT]);   // unavailable 卡被剔除
  assert.deepEqual(overview.resetCards.week, [WEEK_AT]);
  // 团队账号跳过无契约依据的个人附加项：不查个人 reset/status、MCP 今日、订阅列表
  assert.equal(stepOf(calls, "/reset/status").length, 0);
  assert.equal(stepOf(calls, "/mcp/usage").length, 0);
  assert.equal(stepOf(calls, "/api/biz/subscription/list").length, 0);
});

/* ---------- 3. 团队选择指向不存在的 org/project：团队专用 code，不冻结 ---------- */

test("a team selection pointing at a missing org/project fails as team_unavailable and is retried immediately", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-x", "proj-x"));   // 资料里只有 org-1/proj-1
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const planKey = core.planKeyOf(channel);
  const calls = mockTeamChain(t);
  const first = await quota.resolveQueryCredential({ channel });
  // 团队专用 code（不是 key_missing / no_project），文案不含「从未在本机用过 ZCode」
  assert.equal(first.ok, false);
  assert.equal(first.reason, "team_unavailable");
  assert.ok(first.error.includes("团队套餐"));
  assert.equal(first.error.includes("从未在本机用过 ZCode"), false);
  // 不写入永久退避：token cache 没有 lastError，立即重试会真实再发请求
  assert.equal(core.readTokenCache()[planKey]?.lastError, undefined);
  const before = stepOf(calls, "/api/biz/").length;
  const second = await quota.resolveQueryCredential({ channel });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "team_unavailable");
  assert.ok(stepOf(calls, "/api/biz/").length > before, "team_unavailable 不冻结：重试再次发出请求");
});

/* ---------- 4. 团队项目没有 zcode-team-api-key：团队专用 code，不回退个人 key ---------- */

test("a team project without zcode-team-api-key fails as team_unavailable and never mints with the personal key", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const planKey = core.planKeyOf(channel);
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "b".repeat(32), name: "zcode-api-key", keyType: 1 }] } });
  const out = await quota.resolveQueryCredential({ channel });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "team_unavailable");
  // 文案是「尚未就绪/请先切换」口径（describeReason 的团队文案），不是「从未用过 ZCode」
  assert.ok(out.error.includes("团队套餐尚未就绪"));
  assert.equal(out.error.includes("从未在本机用过 ZCode"), false);
  // 链止步于列表：没有换发、没有 monitor，更没有拿个人 key 去签个人 PAT
  assert.equal(stepOf(calls, "/access_tokens").length, 0);
  assert.equal(stepOf(calls, "/usage/quota/limit").length, 0);
  assert.equal(core.readTokenCache()[planKey]?.lastError, undefined);
  const before = stepOf(calls, "/api_keys").length;
  await quota.resolveQueryCredential({ channel });
  assert.ok(stepOf(calls, "/api_keys").length > before, "无团队密钥同样不冻结：重试再次列 key");
});

/* ---------- 5. legacy 选择键（modelProviderFamilySelectedKeys，各段 URL 编码）等价识别 ---------- */

test("the legacy modelProviderFamilySelectedKeys form selects the same team chain with decoded org/project", async (t) => {
  const { quota, writeSetting } = fixture(t);
  // legacy 值形 = "team-plan:builtin:{fam}-coding-plan:{display}:{org}:{project}"（quota-client 同款拆 3 段，
  // 首段 display 忽略，org/project 两段 URL 编码，可含保留字符与非 ASCII）
  writeSetting({ modelProviderFamilySelectedKeys: { bigmodel: "team-plan:builtin:bigmodel-coding-plan:my-team:" +
    encodeURIComponent("团队 机构") + ":" + encodeURIComponent("项目/1") } });
  const credentials = JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" }));
  // 资料里的 org/project 与解码后的 legacy 值一致，让链路走通
  const calls = mockTeamChain(t, { info: { code: 0, data: { organizations: [{ organizationId: "团队 机构", projects: [{ projectId: "项目/1" }] }] } } });
  const overview = await quota.quotaForSource({ credentials });
  const monitor = stepOf(calls, "/usage/quota/limit?type=2");
  assert.equal(monitor.length, 1);
  assert.equal(monitor[0].headers.authorization, "pat.team.token");
  // legacy 键里的编码段被正确解码成团队头
  assert.equal(monitor[0].headers["Bigmodel-Organization"], "团队 机构");
  assert.equal(monitor[0].headers["Bigmodel-Project"], "项目/1");
  assert.equal(overview.level, "max");
});

/* ---------- 6. 团队缓存 PAT 被 monitor 拒：作废并强制重签一次（与个人 monitorWithRenewal 同语义） ---------- */

test("a rejected cached team PAT is invalidated and re-issued exactly once", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const planKey = core.planKeyOf(channel);
  // 缓存里放一把同 org/project 的团队 PAT（rememberToken 落 organizationId/projectId/team 标记）
  core.rememberToken(planKey, channel, { keyId: TEAM_KEY_ID, accessToken: "stale-team-pat", expiresAt: Date.now() + 3600000, organizationId: "org-1", projectId: "proj-1", team: true });
  const calls = mockTeamChain(t, { monitor: (auth) => (auth === "stale-team-pat" ? 401 : undefined) });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.level, "max");
  assert.equal(overview.via, "project-token");
  // 旧 PAT 打了一次（401）→ 重签一次 → 新 PAT 再打一次成功
  const monitor = stepOf(calls, "/usage/quota/limit?type=2");
  assert.equal(monitor.length, 2);
  assert.equal(stepOf(calls, "/access_tokens").length, 1);
  assert.deepEqual(monitor.map((c) => c.headers.authorization), ["stale-team-pat", "pat.team.token"]);
  assert.equal(core.cachedToken(planKey).token, "pat.team.token");
});

test("a cached PAT minted for a different org/project is not reused after switching the team selection", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const planKey = core.planKeyOf(channel);
  // 缓存令牌属于别的 org/project（宿主切换过团队选择）：不得拿去查新选择
  core.rememberToken(planKey, channel, { keyId: TEAM_KEY_ID, accessToken: "other-team-pat", expiresAt: Date.now() + 3600000, organizationId: "org-old", projectId: "proj-old", team: true });
  const calls = mockTeamChain(t);
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.level, "max");
  assert.equal(stepOf(calls, "/access_tokens").length, 1, "org/project 不匹配的缓存令牌直接重签");
  assert.equal(core.cachedToken(planKey).token, "pat.team.token");
});

/* ---------- 7. normalizeMonitorQuota 对团队形状（unit=3 无 number）产出 number:null ---------- */

test("the team monitor shape (CREDIT_LIMIT unit=3 without number) normalizes without throwing", async (t) => {
  const { quota } = fixture(t);
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => TEAM_BODY }));
  const overview = await quota.fetchMonitorQuota("https://bigmodel.cn", "pat", { org: "org-1", project: "proj-1" });
  assert.equal(overview.level, "max");
  const fiveHour = overview.limits.find((l) => l.unit === 3);
  // 团队 5 小时窗没有 number 字段：归一化成 null 而不是 undefined/抛错
  assert.equal(fiveHour.number, null);
  assert.deepEqual(overview.limits.filter((l) => l.type === "CREDIT_LIMIT").map((l) => l.unit), [3, 6]);
  assert.deepEqual(overview.limits.filter((l) => l.type === "TIME_LIMIT").map((l) => l.unit), [5]);
  assert.equal(overview.primary.percentage, 40);
});

/* ---------- 7b. 线上实测形状（2026-12-15 团队账号抓取）：code 200、5 小时窗带 number=5、无 TIME_LIMIT ----------
 * 与 tests/quota-team-plan.test.cjs 的夹具（unit=3 无 number）不同，线上 ?type=2 的 5 小时窗带 number=5。
 * 两种形状都要能归一化；带 number 时窗口标签走个人同款的 5H 分支。 */

const LIVE_TEAM_BODY = JSON.stringify({ code: 200, msg: "操作成功", success: true, data: { level: "pro", limits: [
  { type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 15000, currentValue: 2314, remaining: 12685, percentage: 15, nextResetTime: 1797317457993 },
  { type: "CREDIT_LIMIT", unit: 6, number: 1, usage: 66000, currentValue: 12638, remaining: 53362, percentage: 19, nextResetTime: 1797403857993 },
] } });

test("the live team monitor shape (unit=3 with number=5, no TIME_LIMIT) normalizes and keeps the 5H label", async (t) => {
  const { quota } = fixture(t);
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, text: async () => LIVE_TEAM_BODY }));
  const overview = await quota.fetchMonitorQuota("https://bigmodel.cn", "pat", { org: "org-1", project: "proj-1" });
  assert.equal(overview.level, "pro");
  assert.equal(overview.planLabel, "GLM Coding Pro");
  assert.deepEqual(overview.limits.map((l) => [l.type, l.unit, l.number, l.percentage]), [["CREDIT_LIMIT", 3, 5, 15], ["CREDIT_LIMIT", 6, 1, 19]]);
  // 主进度取已用最高的窗口（周窗 19）
  assert.deepEqual([overview.primary.unit, overview.primary.percentage], [6, 19]);
  assert.equal(overview.isEmpty, false);
  // 线上形状带 number：胶囊按个人同款分支出 5H / 周
  assert.deepEqual(chipWindowLabels(overview), ["5H", "周"]);
});

/* ---------- 8. UI：胶囊窗口标签对团队 unit=3（无 number）显示 5H ---------- */

const SRC = fs.readFileSync(path.join(__dirname, "..", "src", "overlay", "05-account-hub-capsule.js"), "utf8");
const VOID = new Set(["br", "input", "img", "hr", "meta", "link"]);

/* —— 以下最小假 DOM 与 boot 夹具照抄 tests/overlay-account-hub.test.cjs 的现有加载方式 —— */
let activeDocument = null;
function matchCompound(el, compound) {
  const m = compound.match(/^[A-Za-z][\w-]*|\*|^/)[0];
  if (m && m !== "*" && el.tagName !== m.toUpperCase()) return false;
  const rest = compound.slice(m.length);
  const classes = rest.match(/\.[\w-]+/g) || [];
  const ids = rest.match(/#[\w-]+/g) || [];
  const attrs = rest.match(/\[[^\]]+\]/g) || [];
  if (ids.length && ids.some((id) => el.id !== id.slice(1))) return false;
  const own = el.className.split(/\s+/).filter(Boolean);
  if (classes.some((c) => !own.includes(c.slice(1)))) return false;
  return attrs.every((a) => {
    const am = a.slice(1, -1).match(/^([\w-]+)(?:="([^"]*)")?$/);
    if (!am) return false;
    if (!(am[1] in el.attrs)) return false;
    return am[2] === undefined || el.attrs[am[1]] === am[2];
  });
}
function matches(el, selector) {
  return selector.split(",").some((sel) => {
    const parts = sel.trim().split(/\s+/);
    if (!matchCompound(el, parts[parts.length - 1])) return false;
    let node = el.parentNode;
    for (let k = parts.length - 2; k >= 0; k--) {
      while (node && !matchCompound(node, parts[k])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  });
}
function parseInto(parent, html) {
  const stack = [parent];
  const re = /<([A-Za-z][\w-]*)([^>]*)>|<\/([A-Za-z][\w-]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[4]) { stack[stack.length - 1]._text += m[4]; continue; }
    if (m[3]) {
      const idx = stack.map((el) => el.tagName).lastIndexOf(m[3].toUpperCase());
      if (idx > 0) stack.length = idx;
      continue;
    }
    const el = new Element(m[1]);
    const attrRe = /([A-Za-z-:]+)(?:="([^"]*)"|'([^']*)')?/g;
    let a;
    while ((a = attrRe.exec(m[2]))) el.attrs[a[1]] = a[2] !== undefined ? a[2] : (a[3] !== undefined ? a[3] : "");
    if ("class" in el.attrs) el.className = el.attrs.class;
    const top = stack[stack.length - 1];
    el.parentNode = top;
    top.children.push(el);
    if (!VOID.has(el.tagName.toLowerCase()) && !/\/\s*$/.test(m[2])) stack.push(el);
  }
}
class ClassList {
  constructor(el) { this.el = el; }
  values() { return this.el.className.split(/\s+/).filter(Boolean); }
  add(...names) { this.el.className = [...new Set(this.values().concat(names))].join(" "); }
  remove(...names) { const drop = new Set(names); this.el.className = this.values().filter((n) => !drop.has(n)).join(" "); }
  toggle(name, force) { const on = force === undefined ? !this.contains(name) : !!force; if (on) this.add(name); else this.remove(name); return on; }
  contains(name) { return this.values().includes(name); }
}
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.id = ""; this.className = ""; this.attrs = {}; this.style = {};
    this.children = []; this.parentNode = null; this.classList = new ClassList(this);
    this._text = ""; this._html = ""; this.disabled = false; this.listeners = {};
  }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get isConnected() { for (let n = this; n; n = n.parentNode) if (n.isRoot) return true; return false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  get title() { return this.attrs.title || ""; }
  set title(v) { this.attrs.title = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(html) { this._html = String(html); this.children = []; this._text = ""; parseInto(this, this._html); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; this._html = ""; }
  appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.push(child); return child; }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentNode = null; return child; }
  insertBefore(node, ref) { if (node.parentNode) node.parentNode.removeChild(node); const i = node.parentNode, refIdx = ref ? this.children.indexOf(ref) : -1; void i; if (refIdx >= 0) this.children.splice(refIdx, 0, node); else this.children.push(node); node.parentNode = this; return node; }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return false; return false; }
  closest(selector) { for (let n = this; n; n = n.parentNode) if (n.matches && n.matches(selector)) return n; return null; }
  matches(selector) { return matches(this, selector); }
  querySelectorAll(selector) { const out = []; const walk = (el) => { el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); }); }; walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  focus() { if (activeDocument) activeDocument.activeElement = this; }
  getBoundingClientRect() { return { top: 0, bottom: 28, left: 0, right: 200, width: 200, height: 28 }; }
}
function makeDoc() {
  const doc = {
    hidden: false, activeElement: null, listeners: {},
    head: Object.assign(new Element("head"), { isRoot: true }),
    body: Object.assign(new Element("body"), { isRoot: true }),
    createElement: (tag) => new Element(tag),
    addEventListener(type, fn) { (doc.listeners[type] = doc.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { const l = doc.listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); },
    querySelector: () => null,
    querySelectorAll: () => [],
    listenerCount: () => Object.values(doc.listeners).reduce((n, l) => n + l.length, 0),
  };
  activeDocument = doc;
  return doc;
}
function boot({ lang = "zh", document = null } = {}) {
  const timers = new Map();
  const intervals = [];
  let seq = 0;
  const win = { innerWidth: 1200, innerHeight: 900, __zusageMobileMode: false };
  const ctx = vm.createContext({
    window: win, document, console, queueMicrotask,
    mobileMode: false,
    state: { lang },
    L: (zh, en) => (lang === "en" ? en : zh),
    createVisibleInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++seq; },
    setInterval: (fn, ms) => { intervals.push({ fn, ms, raw: true }); return ++seq; },
    clearInterval: (id) => { void id; },
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, ms }); return seq; },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(SRC, ctx);
  const fire = (ms) => { const hit = [...timers].find(([, t2]) => t2.ms === ms); if (hit) { timers.delete(hit[0]); hit[1].fn(); } return !!hit; };
  return { ctx, win, timers, intervals, fire, frame: (f) => win.__zuAhFrame(f) };
}
const ENABLED = (at = 1) => ({ enabled: true, at, settings: { refreshMinutes: 3 }, refreshing: false, switching: false, lastRefreshAt: 0, message: "", dataDir: "D:/accounts",
  current: { accountKey: "cur", label: "cur@example.com", channelLabel: "BigModel", family: "bigmodel" }, currentQuota: null,
  accounts: [
    { id: "cur", accountKey: "cur", label: "cur", channelLabel: "BigModel", family: "bigmodel", quota: null, hasApiKey: false },
  ],
  hasLast: false, lastSwitch: null });

/* 挂出胶囊并读取额度条的窗口标签（ahMount → renderChip → ahLimitLabel/ahWindowLabel） */
function chipWindowLabels(quota) {
  const doc = makeDoc();
  // 标题栏组：ahMount 找到 header[data-testid=workspace-header] 的最后一个组才挂胶囊
  const group = new Element("div");
  group.appendChild(new Element("button"));
  const row = new Element("div");
  row.appendChild(group);
  const header = new Element("header");
  header.attrs["data-testid"] = "workspace-header";
  header.appendChild(row);
  header.isRoot = true;
  doc.querySelector = () => header;
  const h = boot({ document: doc, lang: "zh" });
  h.frame(Object.assign(ENABLED(1), { currentQuota: quota }));
  h.fire(0);   // 挂载定时器（ahDelay 0ms）
  const chip = group.querySelector("#zu-ah-chip");
  assert.ok(chip, "胶囊已挂进标题栏组");
  return chip.querySelectorAll(".zu-ah-lbl").map((e) => e.textContent);
}

test("the capsule labels the team 5-hour window (unit=3 without number) as 5H and keeps personal shapes", () => {
  // 团队形状：unit=3 无 number → 5H；unit=6 → 周；TIME_LIMIT → 工具
  assert.deepEqual(chipWindowLabels({ level: "max", limits: [
    { type: "CREDIT_LIMIT", unit: 3, percentage: 18 },
    { type: "CREDIT_LIMIT", unit: 6, percentage: 40 },
    { type: "TIME_LIMIT", unit: 5, percentage: 1.3 },
  ] }), ["5H", "周", "工具"]);
  // 个人形状不受影响：unit=3+number=5 → 5H；unit=3+number=1 → 1H
  assert.deepEqual(chipWindowLabels({ level: "Pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 41 }] }), ["5H"]);
  assert.deepEqual(chipWindowLabels({ level: "Pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 1, percentage: 41 }] }), ["1H"]);
});

/* ---------- 9. 团队 → 个人：缓存的团队 PAT 不得复用（个人口径会一直错到令牌过期） ---------- */

test("a cached team PAT is not reused after switching back to personal", async (t) => {
  const { core, quota, writeSetting, bigmodelChannel } = fixture(t);
  const channel = bigmodelChannel();
  const planKey = core.planKeyOf(channel);
  core.rememberToken(planKey, channel, { keyId: TEAM_KEY_ID, accessToken: "team-pat", expiresAt: Date.now() + 3600000, organizationId: "org-1", projectId: "proj-1", team: true });
  // 宿主已切回个人套餐：setting.json 里没有团队选择
  writeSetting({});
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.level, "Pro");
  const monitor = stepOf(calls, "/usage/quota/limit");
  assert.equal(monitor.length, 1);
  assert.equal(monitor[0].url.includes("?type=2"), false);
  assert.equal(monitor[0].headers.authorization, "pat.personal", "个人口径不得复用团队 PAT");
  assert.equal(stepOf(calls, "/access_tokens").length, 1, "按个人链重签");
  assert.equal(core.readTokenCache()[planKey].team, false);
});

/* ---------- 10. 手填 apiKey + 宿主团队选择：保持个人口径，绝不拿个人 key 打团队端点 ---------- */

test("a manual apiKey with a host team selection stays personal and never hits the TEAM reset endpoint", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const calls = mockTeamChain(t);
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })), apiKey: "manual-key" });
  assert.equal(overview.via, "manual");
  assert.equal(stepOf(calls, "customer-package-reset/list?targetType=TEAM").length, 0, "个人 key 不得打团队端点");
  assert.equal(stepOf(calls, "/api_keys").length, 0, "手填 key 不走签发链");
  const monitor = stepOf(calls, "/usage/quota/limit");
  assert.equal(monitor.length, 1);
  assert.equal(monitor[0].url.includes("?type=2"), false);
  assert.equal(monitor[0].headers.authorization, "manual-key");
});

/* ---------- 11. 快照账号按快照记录的团队选择查询，不借用宿主当前账号的选择 ---------- */

test("a saved account recorded as personal is not dragged into the host's team chain", async (t) => {
  const { quota, writeSetting } = fixture(t);
  // 宿主当前登录的是团队账号；被查的快照记录为未切团队
  writeSetting(teamSel("org-1", "proj-1"));
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })), teamSelection: null });
  assert.equal(overview.level, "Pro");
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 0);
  assert.equal(stepOf(calls, "/api_keys").filter((c) => c.headers["Bigmodel-Organization"]).length, 0, "不得带团队头去列 key");
});

test("a saved account recorded as team uses the team chain even when the host is on a personal plan", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting({});   // 宿主当前是个人套餐
  const calls = mockTeamChain(t);
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })),
    teamSelection: { family: "bigmodel", kind: "team-coding-plan", organizationId: "org-1", projectId: "proj-1" } });
  assert.equal(overview.level, "max");
  const monitor = stepOf(calls, "/usage/quota/limit?type=2");
  assert.equal(monitor.length, 1);
  assert.equal(monitor[0].headers["Bigmodel-Organization"], "org-1");
  assert.equal(stepOf(calls, "customer-package-reset/list?targetType=TEAM").length, 1);
});

test("a saved account's legacy team record is decoded the same way as the host key", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting({});
  const calls = mockTeamChain(t, { info: { code: 0, data: { organizations: [{ organizationId: "团队 机构", projects: [{ projectId: "项目/1" }] }] } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })),
    teamSelection: { family: "bigmodel", legacy: "team-plan:builtin:bigmodel-coding-plan:my-team:" + encodeURIComponent("团队 机构") + ":" + encodeURIComponent("项目/1") } });
  assert.equal(overview.level, "max");
  const monitor = stepOf(calls, "/usage/quota/limit?type=2");
  assert.equal(monitor[0].headers["Bigmodel-Organization"], "团队 机构");
  assert.equal(monitor[0].headers["Bigmodel-Project"], "项目/1");
});

test("a snapshot team record for another family is treated as personal", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting({});
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })),
    teamSelection: { family: "zai", kind: "team-coding-plan", organizationId: "org-1", projectId: "proj-1" } });
  assert.equal(overview.level, "Pro");
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 0);
});

/* ---------- 12. 选择形状的边界：非团队 kind、legacy 段数不对，都不算团队 ---------- */

test("a selection whose kind is not team-coding-plan is not a team selection", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting({ providerFamilyConnectionSelections: { bigmodel: { kind: "personal-coding-plan", organizationId: "org-1", projectId: "proj-1" } } });
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.level, "Pro");
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 0);
});

test("a malformed legacy selection with the wrong segment count is not a team selection", async (t) => {
  const { quota, writeSetting } = fixture(t);
  // 只有 display + org 两段（缺 project）：宿主与 quota-client 都按形状不符处理
  writeSetting({ modelProviderFamilySelectedKeys: { bigmodel: "team-plan:builtin:bigmodel-coding-plan:my-team:" + encodeURIComponent("org-1") } });
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.level, "Pro");
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 0);
});

/* ---------- 13. 团队密钥条目的判定：keyType 必须是 2，路径段保留写法按缺密钥处理 ---------- */

test("a key named zcode-team-api-key with another keyType is not a team key", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  const calls = mockTeamChain(t, { keys: { code: 0, data: [Object.assign(teamKeyEntry(), { keyType: 1 })] } });
  const out = await quota.resolveQueryCredential({ channel });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "team_unavailable");
  assert.equal(stepOf(calls, "/access_tokens").length, 0, "keyType 不符不得换发");
});

test("a team key id of . or .. is treated as a missing team key", async (t) => {
  const { core, quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const channel = core.readChannel(JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })));
  for (const id of [".", ".."]) {
    const calls = mockTeamChain(t, { keys: { code: 0, data: [Object.assign(teamKeyEntry(), { apiKey: id })] } });
    const out = await quota.resolveQueryCredential({ channel });
    assert.equal(out.reason, "team_unavailable", "路径段保留写法 " + id + " 按缺密钥处理");
    assert.equal(stepOf(calls, "/access_tokens").length, 0);
    t.mock.restoreAll();
  }
});

/* ---------- 14. 团队口径的附带数据：无团队 PAT 不打 TEAM 列表；服务端时间戳按 UTC+8 解析 ---------- */

test("the TEAM reset list is never requested without a team PAT", async (t) => {
  const { quota, writeSetting, bigmodelChannel } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const calls = mockTeamChain(t);
  assert.equal(await quota.fetchResetStatus(bigmodelChannel(), undefined), null);
  assert.equal(stepOf(calls, "customer-package-reset/list?targetType=TEAM").length, 0);
});

test("the TEAM reset list's last-reset stamps are parsed as server UTC+8", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  mockTeamChain(t, { resetList: JSON.stringify({ code: 0, success: true, data: {
    fiveHourResets: [{ available: true, expireTime: "2028-01-05 09:00:00" }],
    weekResets: [],
    lastFiveHourResetTime: "2028-01-04 09:00:00",
    lastWeekResetTime: "2028-01-03 09:00:00",
  } }) });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" })) });
  assert.equal(overview.resetCards.lastFiveHour, Date.parse("2028-01-04T09:00:00+08:00"));
  assert.equal(overview.resetCards.lastWeek, Date.parse("2028-01-03T09:00:00+08:00"));
});

/* ---------- 15. 团队账号不打个人 MCP / 订阅端点（无团队口径依据，宁可不发） ---------- */

test("a team account never hits the personal MCP or subscription endpoints", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const calls = mockTeamChain(t);
  // 带 zcodejwttoken：个人 MCP / 订阅端点此时真的发得出去，守卫一旦失效就会被记录到
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login", zcodejwttoken: "fixture-session" })) });
  assert.equal(overview.mcpDaily, null);
  assert.equal(overview.subscription, null);
  assert.equal(stepOf(calls, "/api/v1/mcp/usage").length, 0);
  assert.equal(stepOf(calls, "/api/biz/subscription/list").length, 0);
});

test("the MCP fallback is skipped for a team account whose monitor body is empty", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));
  const calls = mockTeamChain(t, { monitor: JSON.stringify({ success: true, data: { limits: [] } }) });
  const overview = await quota.quotaForSource({ credentials: JSON.parse(identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login", zcodejwttoken: "fixture-session" })) });
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 1);
  assert.equal(stepOf(calls, "/api/v1/mcp/usage").length, 0, "团队账号不落个人 MCP 兜底");
  assert.equal(overview.isEmpty, true);
});

/* ---------- 16. 列表路径：savedQuotaSource 必须把快照的团队选择带进查询 ---------- */

test("savedQuotaSource carries the snapshot's team selection into the query", async (t) => {
  const { quota, writeSetting } = fixture(t);
  writeSetting(teamSel("org-1", "proj-1"));   // 宿主当前登录的是团队账号
  const credentials = identity("bigmodel", "first", { "oauth:bigmodel:access_token": "fixture-login" });
  // 快照记为未切团队：列表刷新必须走个人链，不被宿主的团队选择带走
  const source = quota.savedQuotaSource("snap-1", { credentials, config: null, teamSelection: null }, null);
  assert.equal(Object.hasOwn(source, "teamSelection"), true, "字段必须带出，否则查询会回落到宿主 setting.json");
  assert.equal(source.teamSelection, null);
  const calls = mockTeamChain(t, { keys: { code: 0, data: [{ apiKey: "a".repeat(32), name: "zcode-api-key", keyType: 1 }] },
    mint: { code: 0, data: { accessToken: "pat.personal", expiresIn: 3600 } } });
  const overview = await quota.quotaForSource(source);
  assert.equal(overview.level, "Pro");
  assert.equal(stepOf(calls, "/usage/quota/limit?type=2").length, 0);
});
