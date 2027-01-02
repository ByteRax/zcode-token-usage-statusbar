"use strict";
// tests/community-fix/FIX-010.test.cjs —— 搜索 loading 竞态（FIX-010）回归。
// 缺陷：49-search.js zcSearchRunRepo 的回包处理（成功／拒绝／同步异常三条结算路径）先写
// ZC_SEARCH.pending 再比较代次——A/B 旧代回包迟到时会把 C（最新代）的 loading 提前取消，
// 拒绝路径还会把旧代的 offline 错误渲染进 C 的状态行。
// 预期：四种结算（同步异常、拒绝、成功、取消）都先比较 generation 再改 pending／状态文字／
// 错误／列表；旧成功与旧失败在 A/B/C 回包顺序全排列（6 种）下都不得提前取消 C 的 loading、
// 不得把 A/B 的结果或错误写进 C 的列表与状态文字；清空后迟到响应零副作用（不渲染、不清
// 清空后新搜索的 loading、不弹错误）；切分类在途时旧回包不污染；IME 合成期间不发请求、
// 不打断在途代次（既有口径，此处锁定）。
// 夹具照 tests/community-view-search.test.cjs：community-view-harness 内存拼接 src 分片
// （非构建产物）＋假桥＋假时钟；回包时序全部用 hangTool deferred 控制，禁固定 sleep。
const test = require("node:test");
const assert = require("node:assert/strict");

const H = require(path_of_harness());
function path_of_harness() {
  const path = require("node:path");
  return path.join(__dirname, "..", "helpers", "community-view-harness.cjs");
}

/* ---------- fixture：列表三条（与既有 search 测试同款），搜索回包按帖号区分代次 ---------- */
const ITEM_7 = { number: 7, title: "feat: 搜索框", state: "open", user: "alice", labels: ["gui"], comments: 0, kind: "issue", status: "open", merged: null, pull_request: null };
const ITEM_42 = { number: 42, title: "fix crash on search", state: "open", user: "bob", labels: ["bug"], comments: 1, kind: "issue", status: "open", merged: null, pull_request: null };
const ITEM_5 = { number: 5, title: "docs readme", state: "closed", user: "alice", labels: [], comments: 0, kind: "issue", status: "closed", merged: null, pull_request: null };
const LIST_OK = { ok: true, page: 1, perPage: 50, hasNext: false, totalPages: 1, stoppedEarly: false, truncated: false, deduped: 0, items: [ITEM_7, ITEM_42, ITEM_5] };

const BASE_ITEM = { state: "open", user: "carol", labels: [], comments: 0, kind: "issue", status: "open", merged: null, pull_request: null };
const hit = (n) => Object.assign({}, BASE_ITEM, { number: n, title: "hit " + n });
const REPO_OK = (n) => ({ ok: true, q: "", page: 1, perPage: 50, hasNext: false, totalPages: 1, totalCount: 1, incompleteResults: false, items: [hit(n)] });
const FORBIDDEN = { ok: false, error: "forbidden", kind: "permission" };   // → 状态行「没有访问权限」
const CANCELLED = { ok: false, error: "cancelled" };                       // → 搜索侧取消语义：静默

/* 挂起工具工厂：每次 community_search 产生一个新 deferred，按调用序即 A/B/C */
const hangFactory = () => {
  const hangs = [];
  const tool = () => { const h = H.hangTool(); hangs.push(h); return h; };
  tool.hangs = hangs;
  return tool;
};
const bootSearch = (tool) => H.boot({ community_list: LIST_OK, community_ready: { ok: true }, community_search: tool });

const type = (view, text) => {
  const input = view.el("zc-search-input");
  input.value = text;
  input.fire("input", {});
  return input;
};
const submit = (view, text) => { type(view, text); view.click("#zc-search-repo"); };
const statusText = (view) => view.el("zc-search-status").textContent;
const rawNumbers = (view) => view.zc.filters.rawItems().map((i) => i.number);

/* ==================================================================
 * A/B/C 三次搜索、回包顺序全排列（6 种）：旧成功（A）与旧失败（B）
 * 都不得提前取消 C 的 loading、不得把结果或错误写进 C 的列表与状态行。
 * A＝成功回包（帖 101）、B＝permission 失败回包、C＝成功回包（帖 103）。
 * ================================================================== */
const TAG_INDEX = { A: 0, B: 1, C: 2 };
async function runPermutation(order) {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  submit(view, "alpha");
  submit(view, "beta");
  submit(view, "gamma");
  await H.flush();
  assert.equal(view.zc.search.state().gen, 3, "三次全仓搜索换代 1/2/3");
  assert.equal(view.zc.search.state().pending, true, "C 在途：loading 亮着");
  assert.ok(statusText(view).indexOf("正在全仓搜索…") >= 0, "C 在途：状态行显示正在全仓搜索");
  let cSettled = false;
  for (const tag of order) {
    const h = tool.hangs[TAG_INDEX[tag]];
    if (tag === "C") {
      h.resolve(REPO_OK(103));
      await H.flush();
      cSettled = true;
      continue;
    }
    h.resolve(tag === "A" ? REPO_OK(101) : FORBIDDEN);
    await H.flush();
    if (!cSettled) {
      assert.equal(view.zc.search.state().pending, true, tag + " 的旧回包不得提前取消 C 的 loading（结算顺序 " + order.join("") + "）");
      assert.equal(view.zc.filters.mode(), "repo", "模式仍在新代搜索");
      view.zc.setLang("zh-CN");   // 真实重绘触发：zcSetState 通知链调 zcSearchRenderStatus
      const text = statusText(view);
      assert.ok(text.indexOf("正在全仓搜索…") >= 0, tag + " 结算后重绘仍显示正在全仓搜索（" + order.join("") + "）");
      assert.ok(text.indexOf("没有访问权限") < 0, tag + " 的旧失败不得把错误写进 C 的状态行");
      const nums = rawNumbers(view);
      assert.ok(nums.indexOf(101) < 0, tag + " 的旧结果（帖 101）不得写进 C 的列表");
      assert.ok(nums.indexOf(102) < 0, "旧列表不得出现帖 102");
    } else {
      assert.deepEqual(rawNumbers(view), [103], tag + " 在 C 之后结算不得覆盖 C 的结果");
      const text = statusText(view);
      assert.ok(text.indexOf("全仓结果 1 条") >= 0, "C 的状态行保持");
      assert.ok(text.indexOf("没有访问权限") < 0, tag + " 的旧失败不得在 C 之后翻错误");
    }
  }
  assert.equal(view.zc.search.state().pending, false, "C 自己结算后 loading 才结束");
  assert.deepEqual(rawNumbers(view), [103], "最终列表是 C 的结果");
  assert.ok(statusText(view).indexOf("全仓结果 1 条") >= 0, "最终状态行是 C 的计数（FIX-009 文案）");
  return view;
}

test("R01 回包顺序 A→B→C：旧成功 A、旧失败 B 都不取消 C 的 loading、不污染列表与状态行", async () => {
  await runPermutation(["A", "B", "C"]);
});
test("R02 回包顺序 A→C→B：A 先取消不了 loading；C 结算后旧失败 B 不得覆盖结果或翻错误", async () => {
  await runPermutation(["A", "C", "B"]);
});
test("R03 回包顺序 B→A→C：旧失败 B、旧成功 A 都不取消 C 的 loading", async () => {
  await runPermutation(["B", "A", "C"]);
});
test("R04 回包顺序 B→C→A：旧失败 B 先到；C 结算后旧成功 A 不得覆盖结果", async () => {
  await runPermutation(["B", "C", "A"]);
});
test("R05 回包顺序 C→A→B：C 先落地，迟到的 A/B 不得覆盖 C 的结果与状态行", async () => {
  await runPermutation(["C", "A", "B"]);
});
test("R06 回包顺序 C→B→A：C 先落地，迟到的旧失败 B/旧成功 A 不得翻错误或覆盖结果", async () => {
  await runPermutation(["C", "B", "A"]);
});

/* ---------- 拒绝路径：49-search 的第二个回包处理器（api 层不 reject，经补丁直达） ---------- */
test("R07 旧代拒绝：不得取消 C 的 loading、不得把 offline 错误写进状态行；当前代拒绝照常落错误", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  const deferreds = [];
  view.zc.api.search = () => { const h = H.hangTool(); deferreds.push(h); return h; };
  submit(view, "alpha");   // A（gen1）
  submit(view, "gamma");   // C（gen2）仍在途
  assert.equal(view.zc.search.state().gen, 2);
  deferreds[0].reject(new Error("old request rejected"));
  await H.flush();
  assert.equal(view.zc.search.state().pending, true, "旧代拒绝不得取消 C 的 loading");
  assert.ok(statusText(view).indexOf("正在全仓搜索…") >= 0, "状态行仍是正在全仓搜索");
  assert.ok(statusText(view).indexOf("网络异常") < 0, "旧代拒绝不得写 offline 错误文案");
  deferreds[1].reject(new Error("current request rejected"));
  await H.flush();
  assert.equal(view.zc.search.state().pending, false, "当前代拒绝后 loading 结束");
  assert.ok(statusText(view).indexOf("网络异常") >= 0, "当前代拒绝照常落 offline 错误");
  assert.equal(view.phase(), "ready", "搜索失败不动全局四态");
});

/* ---------- 取消语义（搜索侧）：旧代 cancelled 不碰 loading；当前代 cancelled 静默 ---------- */
test("R08 取消：旧代 cancelled 不取消 C 的 loading；当前代 cancelled 静默不翻错误", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  submit(view, "alpha");
  submit(view, "gamma");
  tool.hangs[0].resolve(CANCELLED);
  await H.flush();
  assert.equal(view.zc.search.state().pending, true, "旧代 cancelled 不得取消 C 的 loading");
  assert.ok(statusText(view).indexOf("正在全仓搜索…") >= 0);
  assert.ok(statusText(view).indexOf("请求无效") < 0 && statusText(view).indexOf("网络异常") < 0, "cancelled 不产生错误文案");
  tool.hangs[1].resolve(CANCELLED);
  await H.flush();
  assert.equal(view.zc.search.state().pending, false, "当前代 cancelled 后 loading 结束");
  const text = statusText(view);
  assert.ok(text.indexOf("请求无效") < 0 && text.indexOf("网络异常") < 0 && text.indexOf("没有访问权限") < 0, "当前代 cancelled 静默：不翻错误");
  assert.equal(view.phase(), "ready");
});

/* ---------- 清空路径：迟到响应零副作用（不渲染、不清新搜索的 loading、不弹错误） ---------- */
test("R09 清空后迟到响应零副作用：列表模式不渲染；新搜索在途时不清 loading、不弹错误", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  submit(view, "alpha");   // A（gen1）
  submit(view, "beta");    // B（gen2），随后一并被清空作废
  view.click("#zc-search-clear");
  await H.flush();
  assert.equal(view.zc.filters.mode(), "list", "清空退出搜索");
  assert.equal(view.zc.search.state().pending, false);
  const genAfterClear = view.zc.search.state().gen;
  tool.hangs[0].resolve(REPO_OK(101));   // A 的迟到成功（清空后、新搜索前）
  await H.flush();
  assert.equal(view.zc.search.state().gen, genAfterClear, "迟到回包不换代");
  assert.equal(view.zc.filters.mode(), "list", "迟到成功不把模式拽回 repo");
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [7, 42, 5], "不渲染：列表保持快照");
  assert.ok(statusText(view).indexOf("全仓结果") < 0, "状态行不出现全仓结果");
  assert.ok(statusText(view).indexOf("请求无效") < 0 && statusText(view).indexOf("网络异常") < 0, "不弹错误");
  submit(view, "gamma");   // D（gen3）在途
  const genD = view.zc.search.state().gen;
  assert.equal(view.zc.search.state().pending, true);
  tool.hangs[1].resolve(FORBIDDEN);   // B 的迟到失败
  await H.flush();
  assert.equal(view.zc.search.state().gen, genD, "迟到失败不换代");
  assert.equal(view.zc.search.state().pending, true, "迟到失败不清 D 的 loading");
  assert.ok(statusText(view).indexOf("正在全仓搜索…") >= 0, "loading 文案保持");
  assert.ok(statusText(view).indexOf("没有访问权限") < 0, "迟到失败不弹错误");
  tool.hangs[2].resolve(REPO_OK(103));
  await H.flush();
  assert.deepEqual(rawNumbers(view), [103], "D 的结果正常落地");
  assert.equal(view.zc.search.state().pending, false);
});

/* ---------- 切分类在途：旧回包不污染列表与状态 ---------- */
test("R10 切分类在途：旧分类回包不污染列表、不拽回搜索模式、零新请求", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  view.zc.filters.setCategory("open");
  await H.flush();
  submit(view, "alpha");   // A 在途，mode repo
  assert.equal(view.zc.filters.mode(), "repo");
  view.zc.filters.setCategory("closed");   // 退出搜索，模式回列表
  await H.flush();
  assert.equal(view.zc.filters.mode(), "list");
  tool.hangs[0].resolve(REPO_OK(101));
  await H.flush();
  assert.equal(view.zc.filters.mode(), "list", "旧回包不把模式拽回 repo");
  assert.deepEqual(view.plain(view.zc.filters.items().map((i) => i.number)), [5], "列表保持关闭类筛选结果");
  assert.ok(statusText(view).indexOf("全仓结果") < 0, "不渲染全仓状态");
  assert.ok(statusText(view).indexOf("没有访问权限") < 0, "不弹错误");
  assert.equal(view.zc.search.state().pending, false, "模式已离开：loading 复位不悬挂");
  assert.equal(H.callsOf(view, "community_search").length, 1, "零新请求");
});

/* ---------- IME：合成期间不发请求、不打断在途代次与 loading（既有口径锁定） ---------- */
test("R11 IME：合成期间零新请求、不动在途搜索的代次与 loading；合成结束也只在回车才发全仓", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  submit(view, "alpha");   // A 在途
  const gen = view.zc.search.state().gen;
  const input = view.el("zc-search-input");
  input.fire("compositionstart", {});
  input.value = "beta";
  input.fire("input", {});
  view.advance(200);   // 防抖窗到期（合成中丢弃）
  await H.flush();
  assert.equal(H.callsOf(view, "community_search").length, 1, "合成期间零新请求");
  assert.equal(view.zc.search.state().gen, gen, "合成不打断在途代次");
  assert.equal(view.zc.search.state().pending, true, "在途 loading 不被打断");
  input.fire("keydown", { key: "Enter", isComposing: true });
  input.fire("keydown", { key: "Enter", keyCode: 229 });
  assert.equal(H.callsOf(view, "community_search").length, 1, "合成确认键不提交全仓");
  input.fire("compositionend", {});
  await H.flush();
  assert.equal(H.callsOf(view, "community_search").length, 1, "合成结束统一应用本地车道，不发全仓");
  input.fire("keydown", { key: "Enter" });
  assert.equal(H.callsOf(view, "community_search").length, 2, "普通回车才发全仓");
  assert.equal(view.zc.search.state().gen, gen + 1, "新提交换代");
});

/* ---------- 同步异常：桥缺席时 zcApiCall 直接 throw（catch 路径同样先比代次） ---------- */
test("R12 同步异常：pending 复位、client 错误文案在场、零工具调用、不动全局四态", async () => {
  const tool = hangFactory();
  const view = await bootSearch(tool);
  const bridge = view.window.zcode;
  try {
    delete view.window.zcode;
    submit(view, "alpha");
  } finally {
    view.window.zcode = bridge;
  }
  await H.flush();
  assert.equal(H.callsOf(view, "community_search").length, 0, "同步异常零工具调用");
  assert.equal(view.zc.search.state().pending, false, "异常结算后 loading 复位");
  assert.ok(statusText(view).indexOf("请求无效") >= 0, "client 错误文案在场");
  assert.equal(view.phase(), "ready", "不动全局四态");
});
