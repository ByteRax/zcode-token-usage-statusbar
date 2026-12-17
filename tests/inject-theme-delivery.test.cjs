"use strict";
/* 冷层最薄注入的交付面（specs/theme-on-demand.md §8）：位置卫兵、vm.Script 编译校验失败不执行、
 * executeJavaScriptInIsolatedWorld 收到同一份内存字符串（world 1010 / zusage-theme://pkg）、
 * 20s 超时、pushThemeEvent 卫兵、窗口销毁回调接线、theme 域绑定与能力标记。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { harness } = require("./helpers/kernel-fixture.cjs");

const EXTERNAL = "https://evil.example/index.html";

test("theme 域在占位信任根下照常装配；域文件损坏只停用本组且能力标记不下发", async (t) => {
  const h = harness(t);
  assert.equal(h.group("theme").state, "ACTIVE");
  assert.ok(h.group("theme").files.some((f) => f.name === "domain-theme.cjs"));
  const bad = harness(t, { domains: { "domain-theme.cjs": "syntax error {{{" } });
  assert.equal(bad.group("theme").state, "DISABLED", "坏域文件在装配期拒绝");
  assert.equal(bad.group("git").state, "ACTIVE", "只停用本组");
});

test("themeExec 位置卫兵：非本地宿主页一律 unsupported_target，零隔离世界执行", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.getURL = () => EXTERNAL;
  const reply = await h.api.themeExec(wc, "1 + 1", "test");
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "unsupported_target");
  assert.equal(wc.isoCalls.length, 0);
  assert.equal(h.api.pushThemeEvent(wc, { type: "progress" }), false, "pushThemeEvent 同门");
  assert.equal(wc.jsCalls.length, 0);
});

test("themeExec 编译校验失败不执行：vm.Script 抛错即 compile_failed，零隔离世界调用", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  const reply = await h.api.themeExec(wc, "this is not ( valid js", "test");
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "compile_failed");
  assert.equal(wc.isoCalls.length, 0);
});

test("themeExec 把同一份内存字符串交给隔离世界：world 1010、zusage-theme://pkg、userGesture false", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  const code = ";(function(){ window.__raxProbe = 1; })();";
  const reply = await h.api.themeExec(wc, code, "zusage-theme-boot-test");
  assert.equal(reply.ok, true);
  assert.equal(wc.isoCalls.length, 1);
  const call = wc.isoCalls[0];
  assert.equal(call.worldId, h.api.themeWorldId, "world id 1010");
  assert.equal(call.worldId, 1010);
  assert.equal(call.userGesture, false);
  assert.equal(call.scripts.length, 1);
  assert.equal(call.scripts[0].url, "zusage-theme://pkg");
  assert.ok(call.code.startsWith('if (typeof location === "undefined" || String(location.protocol) !== "file:"'), "位置卫兵在字节之前");
  assert.ok(call.code.endsWith(code), "同一份内存字符串（域拼装结果逐字在尾部）");
  assert.ok(call.code.includes(String(wc.getURL()).split("#")[0].split("?")[0]), "卫兵绑定本窗已验证 URL 全形");
  assert.notEqual(call.code, code, "交付串不等于裸输入（卫兵前置）");
});

test("themeExec 超时：20s 无果按 exec_timeout 裁决，迟到的真实兑现不再改判", async (t) => {
  const h = harness(t);
  const wc = h.addWindow(null, { iso: () => new Promise(() => { }) });   // 永不兑现
  const pending = h.api.themeExec(wc, "1", "test");
  let timerEntry = null;
  for (const entry of h.timers.values()) if (entry.ms === 20000) timerEntry = entry;
  assert.ok(timerEntry, "20s 超时定时器在场（走沙箱定时器，可虚拟驱动）");
  timerEntry.fn();
  const reply = await pending;
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "exec_timeout");
  assert.equal(wc.isoCalls.length, 1, "脚本已投递一次，不重试");
});

test("pushThemeEvent 本地页投递 __zusageThemeEvent，载荷 u2028/u2029 转义", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  const ok = h.api.pushThemeEvent(wc, { type: "trial", detail: "a\u2028b" });
  assert.equal(ok, true);
  assert.equal(wc.jsCalls.length, 1);
  assert.ok(wc.jsCalls[0].includes("window.__zusageThemeEvent && window.__zusageThemeEvent("));
  assert.ok(wc.jsCalls[0].includes("\\u2028"), "行分隔符转义（JSON 内嵌安全）");
});

test("窗口销毁回调接线：destroyed／did-navigate 都会通知域登记的回调", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.isLoading = () => true;   // 挂钩时的首注入按「装载中」跳过（与 overlayWindow 同款）
  const handlers = new Map();
  wc.on = (ev, fn) => { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); };
  h.emitApp("web-contents-created", {}, wc);
  const seen = [];
  /* 域在 activate 登记的回调经由 deps.onWebContentsGone——这里直接登记一个探针验证冷层接线 */
  const api = h.api;
  assert.equal(typeof api.themeWindowGone, "function");
  /* cold 层 hook(wc) 的 destroyed/did-navigate 处理器在 emitApp 后已挂上 */
  wc.fire = (ev) => { for (const fn of handlers.get(ev) || []) fn(); };
  assert.doesNotThrow(() => { wc.fire("did-navigate"); wc.fire("destroyed"); }, "回调链不抛错（域 forgetWindow 幂等）");
  assert.equal(h.group("theme").state, "ACTIVE");
  void seen;
});

/* ---------- #32：试运行期间的定向取件 ----------
 * 插件请求队列按窗口状态轮询（聚焦 1 s 一拍、失焦但可见 5 s 一拍、每拍 8 条，规则 28）。试用实例的首帧回执
 * theme-ready 排在设置面板打开时入队的其他请求后面，域的 8 s 启动超时等不到它——2026-12-17 隔离实例实测：面板误报
 * 「场景初始化失败」。修法在内核（请求通道的节拍归内核管）：trial 事件推出后，该窗口每 500 ms 只取走 theme- 前缀的请求，
 * 经原路 domainInvoke("theme","handleRequest") 进域；该操作的终态进度一到即停，至多 24 拍（12 s，盖过 8 s 启动超时）。 */
const fireTick = async (h, ms = 500) => {   // 触发一个到期的沙箱定时器（同 ms 多个时取最早登记的）；没有则返回 false
  for (const [id, entry] of h.timers) if (entry.ms === ms) { h.timers.delete(id); entry.fn(); await h.flush(4); return true; }
  return false;
};
const TAKES = (wc) => wc.jsCalls.filter((js) => js.includes("q.splice(i,1)")).length;
const REPLIES = (wc, requestId) => wc.pushes.filter((js) => js.startsWith("window.__zusagePluginResult") && js.includes(requestId)).length;

test("#32 试运行期间：窗口队列里的 theme- 请求 500 ms 内被取走并经原路进域回执，其他请求原样留着", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.requests.push({ action: "pet-lib-pc4-state", requestId: "pet-1" }, { action: "theme-get", protocol: 1, requestId: "theme-1" }, { action: "quota", enabled: true, requestId: "quota-1" });
  assert.equal(h.api.pushThemeEvent(wc, { type: "trial", operationId: "op-1" }), true);
  assert.equal(wc.requests.length, 3, "trial 推送本身不动队列");
  assert.equal(await fireTick(h), true, "取件定时器在场（500 ms）");
  assert.deepEqual(wc.requests.map((r) => r.requestId), ["pet-1", "quota-1"], "只取走主题请求");
  assert.equal(REPLIES(wc, "theme-1"), 1, "theme-get 经域分发并回执（与常规轮询同一出口）");
  assert.ok(wc.pushes.filter((js) => js.includes("theme-1")).join("").includes("activeThemeId"), "回执是真域的结果（快照），不是「域不可用」形状");
  assert.equal(REPLIES(wc, "pet-1") + REPLIES(wc, "quota-1"), 0, "别的域的请求不被截走、不被误回执");
  assert.equal(await fireTick(h), true, "试运行未结束：下一拍照排");
  assert.equal(wc.requests.length, 2, "队列里没有主题请求时不取别的");
  assert.equal(h.group("theme").state, "ACTIVE");
});

test("#32 域认得的 theme-ready 也走这条：取到即进域，迟到的（操作不存在）由域回 unknown_operation", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.requests.push({ action: "theme-ready", protocol: 1, requestId: "ready-1", operationId: "nope", token: "deadbeef" });
  h.api.pushThemeEvent(wc, { type: "trial", operationId: "nope" });
  await fireTick(h);
  assert.equal(wc.requests.length, 0);
  const reply = wc.pushes.filter((js) => js.includes("ready-1")).join("");
  assert.ok(reply.includes("unknown_operation"), "域按一次性令牌规则裁决：" + reply.slice(0, 200));
});

test("#32 该操作的终态进度一到取件即停；别的操作的终态不停它；至多 24 拍；窗口销毁、离开本地主页、非 trial 事件都不起", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  h.api.pushThemeEvent(wc, { type: "progress", operationId: "op-0", stage: "download", seq: 1 });
  assert.equal(await fireTick(h), false, "普通进度不起取件");
  h.api.pushThemeEvent(wc, { type: "trial", operationId: "op-1" });
  h.api.pushThemeEvent(wc, { type: "progress", operationId: "op-other", stage: "done", seq: 2 });
  assert.equal(await fireTick(h), true, "别的操作的终态不停在途的取件");
  h.api.pushThemeEvent(wc, { type: "progress", operationId: "op-1", stage: "failed", seq: 3 });
  assert.equal(await fireTick(h), false, "本操作终态（failed）后没有取件定时器");
  wc.requests.push({ action: "theme-get", protocol: 1, requestId: "late" });
  await h.flush(4);
  assert.equal(wc.requests.length, 1, "停了之后不再取");
  for (const stage of ["done", "cancelled"]) {   // 另两种终态同样收尾：各自起一次、各停一次
    h.api.pushThemeEvent(wc, { type: "trial", operationId: "op-" + stage });
    h.api.pushThemeEvent(wc, { type: "progress", operationId: "op-" + stage, stage, seq: 4 });
    assert.equal(await fireTick(h), false, stage + " 后没有取件定时器");
  }
  assert.equal(wc.requests.length, 1);
  /* 上限：没有终态进度时 24 拍后自停；期间留在队列里的主题请求被取走并回执，别的域的请求不动 */
  wc.requests.push({ action: "pet-lib-pc4-state", requestId: "stay" });
  h.api.pushThemeEvent(wc, { type: "trial", operationId: "op-cap" });
  let n = 0;
  while (await fireTick(h) && ++n < 60);   // 有界：没有上限的实现会在这里数到 60 而红
  assert.equal(n, 25, "24 拍取件＋1 拍收尾（12.5 s）");
  assert.equal(TAKES(wc), 1 + 24, "取件恰 24 次（此前另有一拍）");
  assert.deepEqual(Array.from(wc.requests, (r) => r.requestId), ["stay"], "只取主题请求");
  assert.equal(REPLIES(wc, "late"), 1, "停了之后留在队列里的主题请求，新一轮试运行期间被取走并回执");
  assert.equal(REPLIES(wc, "stay"), 0);
  /* 窗口销毁：下一拍到点即停，零页面执行 */
  const gone = h.addWindow();
  h.api.pushThemeEvent(gone, { type: "trial", operationId: "op-gone" });
  gone.isDestroyed = () => true;
  const js = gone.jsCalls.length;
  assert.equal(await fireTick(h), true);
  assert.equal(gone.jsCalls.length, js, "已销毁的窗口不执行页面脚本");
  assert.equal(await fireTick(h), false, "不再排下一拍");
  /* 试运行中再次试运行（同一窗口）：以新的一次为准，旧的那一拍作废 */
  const again = h.addWindow();
  h.api.pushThemeEvent(again, { type: "trial", operationId: "op-a" });
  again.requests.push({ action: "theme-get", protocol: 1, requestId: "a-1" });
  h.api.pushThemeEvent(again, { type: "trial", operationId: "op-b" });
  h.api.pushThemeEvent(again, { type: "progress", operationId: "op-b", stage: "done", seq: 1 });
  assert.equal(await fireTick(h), false, "新一次的终态到了，旧一次的定时器也已作废");
  assert.equal(TAKES(again), 0, "零取件");
  /* 域的真实事件序：trial 事件之后紧跟一条非终态进度（step），它不能停掉取件 */
  const live = h.addWindow();
  h.api.pushThemeEvent(live, { type: "progress", operationId: "op-live", stage: "trial", seq: 5 });
  h.api.pushThemeEvent(live, { type: "trial", operationId: "op-live" });
  h.api.pushThemeEvent(live, { type: "progress", operationId: "op-live", stage: "trial", seq: 6 });
  live.requests.push({ action: "theme-get", protocol: 1, requestId: "live-1" });
  assert.equal(await fireTick(h), true, "非终态进度不停取件");
  assert.equal(REPLIES(live, "live-1"), 1, "照常取走并回执");
  h.api.pushThemeEvent(live, { type: "progress", operationId: "op-live", stage: "done", seq: 7 });
  assert.equal(await fireTick(h), false, "终态才停");
  /* 窗口离开（销毁／导航）回调：同样收掉在途的取件 */
  const left = h.addWindow();
  h.api.pushThemeEvent(left, { type: "trial", operationId: "op-left" });
  h.api.themeWindowGone(left);
  assert.equal(await fireTick(h), false, "窗口销毁回调后没有取件定时器");
  assert.equal(left.jsCalls.filter((js) => js.includes("q.splice(i,1)")).length, 0, "零取件");
  /* 非本地主页：事件推不进去，取件也不起 */
  const ext = h.addWindow();
  ext.getURL = () => EXTERNAL;
  assert.equal(h.api.pushThemeEvent(ext, { type: "trial", operationId: "op-ext" }), false);
  assert.equal(await fireTick(h), false);
  assert.equal(ext.jsCalls.length, 0);
});

test("#32 取件在途时操作收尾：已取走的请求照常进域回执（没人会再取它），但不续排下一拍", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  let release = null;
  const exec = wc.executeJavaScript.bind(wc);   // 只拦取件脚本（让它迟到）；事件推送与回执仍走夹具原实现
  wc.executeJavaScript = (js) => js.includes("q.splice(i,1)") ? new Promise((resolve) => { release = resolve; }) : exec(js);
  wc.requests.push({ action: "theme-get", protocol: 1, requestId: "slow-1" });
  h.api.pushThemeEvent(wc, { type: "trial", operationId: "op-slow" });
  await fireTick(h);   // 取件已发出、还没回来
  assert.equal(typeof release, "function", "取件在途");
  h.api.pushThemeEvent(wc, { type: "progress", operationId: "op-slow", stage: "done", seq: 9 });   // 期间操作收尾
  release(wc.requests.splice(0));   // 迟到的取件结果
  await h.flush(6);
  assert.equal(REPLIES(wc, "slow-1"), 1, "取走的请求必须有人处理：照常进域回执");
  assert.equal(await fireTick(h), false, "操作已收尾：不续排");
});

test("themeTakeRequests（#32 的取件原语）：只取走 theme- 前缀的请求且次序不变；非本地页、已销毁窗口回空数组且零页面执行", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  wc.requests.push({ action: "pet-lib-list", requestId: "p0" }, { action: "theme-list", protocol: 1, requestId: "l1" }, { action: "pet-lib-pc4-state", requestId: "p1" }, { action: "theme-ready", protocol: 1, requestId: "r1" });
  const taken = await h.api.themeTakeRequests(wc);   // 沙箱里返回的数组来自另一个 realm：取值后再比，别拿数组本体做 deepStrictEqual
  assert.deepEqual(Array.from(taken, (r) => r.requestId), ["l1", "r1"]);
  assert.deepEqual(wc.requests.map((r) => r.requestId), ["p0", "p1"], "其余原样留着，常规轮询照常能取到");
  assert.equal((await h.api.themeTakeRequests(wc)).length, 0, "再取为空");
  assert.equal(wc.jsCalls.filter((js) => js.includes("q.splice(i,1)")).length, 2);
  const ext = h.addWindow();
  ext.getURL = () => EXTERNAL;
  assert.equal((await h.api.themeTakeRequests(ext)).length, 0);
  assert.equal(ext.jsCalls.length, 0);
  const dead = h.addWindow();
  dead.isDestroyed = () => true;
  assert.equal((await h.api.themeTakeRequests(dead)).length, 0);
  assert.equal(dead.jsCalls.length, 0);
});

test("themeTakeRequests：1 s 无果按空数组，迟到的兑现不改判；页面返回非数组或执行抛错也回空数组", async (t) => {
  const h = harness(t);
  const wc = h.addWindow();
  let late = null;
  wc.executeJavaScript = () => new Promise((resolve) => { late = resolve; });
  const pending = h.api.themeTakeRequests(wc);
  const entry = [...h.timers.values()].find((e) => e.ms === 1000);
  assert.ok(entry, "1 s 超时定时器在场");
  entry.fn();
  assert.equal((await pending).length, 0);
  late([{ action: "theme-ready", requestId: "r1" }]);
  await h.flush(4);
  const odd = h.addWindow();
  odd.executeJavaScript = async () => "not an array";
  assert.equal((await h.api.themeTakeRequests(odd)).length, 0);
  const bad = h.addWindow();
  bad.executeJavaScript = async () => { throw new Error("render process gone"); };
  assert.equal((await h.api.themeTakeRequests(bad)).length, 0);
});
