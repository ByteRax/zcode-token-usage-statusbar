/* tests/market-e2e-offline.test.cjs —— MC-E2E-1..7：离线全栈成功/降级路径。
 * 真实分片按 build_market.py 产物顺序（core→transport→providers→services）装配（见
 * helpers/market-e2e-assembly.cjs），假 loopback transport 按 URL 分发合成 wire 原文驱动
 * 真实解析器，打通「Provider 原始字段 → 真实解析 → 真实服务/路由/批处理 → 真实 facade 出口」。
 * 全程零真实网络：transport 全注入 + node:https/dns/net/tls 绊线（netViolations 逐例断言为空）。
 * 另含 MC-E2E-M1/M2 两个抽样变异：对内存里的拼接源打回旧实现，证明主线断言会红（不触碰 src/**）。 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const e2e = require("./helpers/market-e2e-assembly.cjs");

const XAU = "commodity:spot:XAUUSD";
const JPY = "fx:USD:JPY";
const DJI = "index:US:DJI";
const CNH = "fx:USD:CNH";
const T0 = e2e.T0;

/* 零网络守卫：绊线零触线 + 假 transport 零漏网 URL。 */
function assertClean(tag, net) {
  assert.equal(e2e.netViolations.length, 0, tag + " 零真实网络（node:https/dns/net/tls 绊线零触线）");
  assert.deepEqual(net.state.unmatched, [], tag + " 全部 URL 由假 transport 分发");
}

/* 常规三资产 wire（字段值自拟合成；字段序=契约分册 §4）。 */
function primeQuoteWire(net, xauPrice) {
  net.wire.sinaHq["hf_XAU"] = e2e.sinaHfRow({ price: xauPrice != null ? xauPrice : "2036.50", prev: "2028.40", open: "2031.10", high: "2041.00", low: "2030.20", ts: T0 });
  net.wire.sinaHq["fx_susdjpy"] = e2e.sinaFxRow({ price: "154.85", prev: "154.20", high: "155.10", low: "154.05", name: "美元日元", ts: T0 });
  net.wire.tencentQt["usDJI"] = e2e.tencentQtRow({
    name: "道琼斯", code: ".DJI", price: "44296.50", prev: "44250.12", open: "44300.00", volume: "12345",
    time30: "2026-12-04 10:00:00", change: "46.38", pct: "0.10", high: "44320.00", low: "44180.00",
  });
  net.wire.tencentQt["hf_XAU"] = e2e.tencentHfRow({ price: "2036.90", pct: "0.42", prev: "2028.40", open: "2031.10", high: "2041.00", low: "2030.20", ts: T0 });
}

test("[MC-E2E-1] 混合三资产 quote.batch：新浪 2 + 腾讯 1 覆盖格局，恰好 2 次出网、按输入原序逐项信封", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  primeQuoteWire(eng.net);
  /* 真实登记门证据：三个真实适配器经测试 admission 表 + 显式启用进入 registry。 */
  const h = eng.svc.health();
  assert.deepEqual(h.providers.map((p) => p.id).sort(), ["eastmoney", "sina", "tencent"], "[MC-E2E-1] registry 为真实适配器");
  for (const p of h.providers) assert.equal(p.enabled, true, "[MC-E2E-1] " + p.id + " 已启用");

  const r = await eng.svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, JPY, DJI] }, requestId: "e2e1" });

  assert.equal(r.error, null, "[MC-E2E-1] 批量成功无错误");
  /* 新浪报价无量（volume=null）→ 批次按设计落 partial、逐项仍 ok（missing 记到字段级）。 */
  assert.equal(r.quality.status, "partial", "[MC-E2E-1] 批次状态 partial（新浪无量字段）");
  assert.deepEqual(r.quality.missingFields, [XAU + ".volume", JPY + ".open", JPY + ".volume"], "[MC-E2E-1] missing 精确到字段（fx_s 无今开）");
  assert.equal(r.data.length, 3, "[MC-E2E-1] 三项齐全");
  assert.deepEqual(r.data.map((x) => x.instrumentId), [XAU, JPY, DJI], "[MC-E2E-1] 输出按输入原序");
  /* 恰好 2 次出网：新浪一批（两符号）+ 腾讯一批（DJI 是腾讯独有覆盖）。 */
  const urls = eng.net.state.calls.map((c) => c.url);
  assert.equal(urls.length, 2, "[MC-E2E-1] 恰好 2 次 transport 调用");
  const sinaUrl = urls.find((u) => u.indexOf("hq.sinajs.cn") >= 0);
  const txUrl = urls.find((u) => u.indexOf("qt.gtimg.cn") >= 0);
  assert.ok(sinaUrl && sinaUrl.indexOf("hf_XAU") >= 0 && sinaUrl.indexOf("fx_susdjpy") >= 0, "[MC-E2E-1] 新浪一批覆盖两符号");
  assert.ok(txUrl && txUrl.indexOf("usDJI") >= 0, "[MC-E2E-1] 腾讯一批覆盖 DJI");
  /* 逐项 quote = 真实解析产物：断言的价格数字全部来自上面的合成 wire 字段。 */
  const x = r.data[0], j = r.data[1], d = r.data[2];
  assert.equal(x.quote.price, 2036.5, "[MC-E2E-1] XAU 价格来自新浪 [0]");
  assert.equal(x.quote.previousClose, 2028.4, "[MC-E2E-1] XAU 昨收来自 [7]");
  assert.equal(x.quote.change, 8.1, "[MC-E2E-1] XAU 涨跌自算 2036.50-2028.40");
  assert.equal(x.quote.open, 2031.1, "[MC-E2E-1] XAU 今开来自 [8]");
  assert.equal(x.quote.currency, "USD", "[MC-E2E-1] currency 取自资产目录");
  assert.deepEqual(x.source, { providerId: "sina", fallbackFrom: [] }, "[MC-E2E-1] XAU source=sina");
  assert.equal(x.quality.status, "ok", "[MC-E2E-1] XAU 逐项状态 ok");
  assert.equal(x.quality.freshness, "live", "[MC-E2E-1] XAU freshness live（合成时间=当前）");
  assert.deepEqual(x.quality.missingFields, ["volume"], "[MC-E2E-1] 新浪无量 → 逐项 missingFields 记字段名");
  assert.equal(j.quote.price, 154.85, "[MC-E2E-1] JPY 价格来自 fx_s [8]");
  assert.equal(j.quote.open, null, "[MC-E2E-1] fx_s 无今开保持 null");
  assert.equal(j.quote.changePercent, 0.42, "[MC-E2E-1] JPY 涨跌幅自算");
  assert.deepEqual(j.source, { providerId: "sina", fallbackFrom: [] }, "[MC-E2E-1] JPY source=sina");
  assert.equal(d.quote.price, 44296.5, "[MC-E2E-1] DJI 价格来自腾讯 [3]");
  assert.equal(d.quote.change, 46.38, "[MC-E2E-1] DJI 涨跌来自上游 [31]");
  assert.equal(d.quote.volume, 12345, "[MC-E2E-1] DJI 量来自 [6]");
  assert.deepEqual(d.source, { providerId: "tencent", fallbackFrom: [] }, "[MC-E2E-1] DJI source=tencent");
  assert.equal(d.timing.providerTimestamp, null, "[MC-E2E-1] 美股时间按口径不猜 → null");
  assert.equal(d.quality.freshness, "unknown", "[MC-E2E-1] 无数据时间 → unknown");
  assert.equal(x.timing.fetchedAt, T0, "[MC-E2E-1] 逐项 timing.fetchedAt");
  assert.equal(x.timing.tradingDate, "2026-12-04", "[MC-E2E-1] tradingDate 按市场时区");
  assert.equal(r.quality.freshness, "unknown", "[MC-E2E-1] 批次汇总=逐项最差（DJI unknown）");
  assertClean("[MC-E2E-1]", eng.net);
});

test("[MC-E2E-2] 批内单项失败回退：新浪对 XAU 无数据行 → 仅 XAU 走腾讯，其余项不受影响", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  primeQuoteWire(eng.net);
  eng.net.wire.sinaHq["hf_XAU"] = e2e.sinaHfRow({ price: "", prev: "2028.40", open: "2031.10", high: "2041.00", low: "2030.20", ts: T0 });   // 停牌/无数据形态：真实解析器按 parse 丢行

  const r = await eng.svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, JPY, DJI] }, requestId: "e2e2" });

  assert.equal(r.error, null, "[MC-E2E-2] 整批不因单项失败失败");
  assert.deepEqual(r.data.map((x) => x.instrumentId), [XAU, JPY, DJI], "[MC-E2E-2] 输出按输入原序");
  assert.equal(r.data[0].quote.price, 2036.9, "[MC-E2E-2] XAU 改走腾讯（价格来自腾讯 wire [0]）");
  /* 契约分册 §5 逐项语义：回退成功的项同样「尝试过且失败过新浪」，逐项 fallbackFrom 记录它。 */
  assert.deepEqual(r.data[0].source, { providerId: "tencent", fallbackFrom: ["sina"] }, "[MC-E2E-2] XAU 回退成功项带逐项 fallbackFrom");
  assert.deepEqual(r.source.fallbackFrom, ["sina"], "[MC-E2E-2] 批次顶层 fallbackFrom 记录被跳过的新浪");
  assert.equal(r.data[0].error, null, "[MC-E2E-2] XAU 回退后成功无错误");
  assert.equal(r.data[1].quote.price, 154.85, "[MC-E2E-2] JPY 不受影响仍来自新浪");
  assert.deepEqual(r.data[1].source, { providerId: "sina", fallbackFrom: [] }, "[MC-E2E-2] JPY source 不含 fallback");
  assert.equal(r.data[2].quote.price, 44296.5, "[MC-E2E-2] DJI 不受影响仍来自腾讯");
  assert.deepEqual(r.data[2].source, { providerId: "tencent", fallbackFrom: [] }, "[MC-E2E-2] DJI source 不含 fallback");
  const urls = eng.net.state.calls.map((c) => c.url);
  assert.equal(urls.length, 3, "[MC-E2E-2] 3 次出网：新浪批 + 腾讯 DJI + 腾讯回退 XAU");
  assert.equal(urls.filter((u) => u.indexOf("qt.gtimg.cn/q=hf_XAU") >= 0).length, 1, "[MC-E2E-2] 回退批只带失败项 hf_XAU");
  assert.equal(r.quality.status, "partial", "[MC-E2E-2] 三项全有值，partial 仅因新浪无量字段");
  assertClean("[MC-E2E-2]", eng.net);
});

test("[MC-E2E-3] 分时成功与缓存键：points=60 → 真实解析 ≥2 点；points=480 真的再出网一次", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  eng.net.wire.sinaMinLine["XAU"] = e2e.sinaMinLineRows(100, T0);   // 100 点逐分钟升序，价格 100.00..100.99

  const r1 = await eng.svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h", points: 60 }, requestId: "e2e3a" });
  assert.equal(r1.error, null, "[MC-E2E-3] 分时成功");
  assert.equal(r1.data.points.length, 60, "[MC-E2E-3] 按 points 截取 60 点");
  assert.ok(r1.data.points.length >= 2, "[MC-E2E-3] ≥2 点");
  assert.equal(r1.data.points[0].price, 100.4, "[MC-E2E-3] 首点价格来自合成行（第 41 根）");
  assert.equal(r1.data.points[59].price, 100.99, "[MC-E2E-3] 末点价格 100.99");
  assert.equal(r1.timing.providerTimestamp, T0, "[MC-E2E-3] 数据时间=末点（信封 timing 层）");
  assert.equal(r1.data.range, "1h", "[MC-E2E-3] range 回带");
  for (const p of r1.data.points) {
    assert.deepEqual(Object.keys(p).sort(), ["price", "timestamp", "volume"], "[MC-E2E-3] 出口点是 IntradayPoint");
    assert.equal(Number.isFinite(p.price), true, "[MC-E2E-3] 出口不含非有限 price 点");
  }
  assert.equal(eng.net.state.calls.length, 1, "[MC-E2E-3] 首次查询 1 次出网");

  const r2 = await eng.svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h", points: 480 }, requestId: "e2e3b" });
  assert.equal(eng.net.state.calls.length, 2, "[MC-E2E-3] 缓存键区分 points：480 请求真的再出网一次（ADR D23）");
  assert.equal(r2.data.points.length, 100, "[MC-E2E-3] 480 请求返回全量 100 点，而非 60 点缓存");
  assert.equal(r2.data.points[0].price, 100, "[MC-E2E-3] 全量首点 100.00");
  assert.ok(eng.net.state.calls[1].url.indexOf("getGlobalFuturesMinLine") >= 0, "[MC-E2E-3] 第二次出网仍是新浪分时端点");
  assertClean("[MC-E2E-3]", eng.net);
});

test("[MC-E2E-4] 全候选失败降级：last-good 保留（data/fetchedAt 不变、stale+last-good 警告）；恢复后回 live", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine({ now: T0 });
  t.after(() => eng.dispose());
  primeQuoteWire(eng.net);

  const r1 = await eng.svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "e2e4a" });
  assert.equal(r1.error, null, "[MC-E2E-4] 首次成功");
  assert.equal(r1.data.price, 2036.5, "[MC-E2E-4] 首次价格");

  eng.clock.now = T0 + 60000;   // 前推 1 分钟：fetchedAt 不变才有判别力
  eng.net.wire.sinaHq["hf_XAU"] = { httpStatus: 500 };
  eng.net.wire.tencentQt["hf_XAU"] = { httpStatus: 500 };
  const r2 = await eng.svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "e2e4b" }, { bypassTtl: true });
  assert.deepEqual(r2.data, r1.data, "[MC-E2E-4] last-good data 逐字段保留");
  assert.equal(r2.timing.fetchedAt, T0, "[MC-E2E-4] fetchedAt 保留原始抓取时刻，不冒充新抓");
  assert.equal(r2.quality.freshness, "stale", "[MC-E2E-4] 降级结果标 stale");
  assert.ok(r2.quality.warnings.indexOf("last-good") >= 0, "[MC-E2E-4] 携带 last-good 警告");
  assert.equal(r2.quality.status, "partial", "[MC-E2E-4] 降级状态 partial");
  assert.equal(r2.error.code, "http", "[MC-E2E-4] error 保留真实失败码");
  assert.deepEqual(r2.source.fallbackFrom, ["sina", "tencent"], "[MC-E2E-4] fallbackFrom 记录全部候选");
  assert.equal(eng.net.state.calls.length, 3, "[MC-E2E-4] 降级轮真的出网（新浪+腾讯各一跳）");

  eng.net.wire.sinaHq["hf_XAU"] = e2e.sinaHfRow({ price: "2040.10", prev: "2028.40", open: "2031.10", high: "2041.00", low: "2030.20", ts: T0 });
  const r3 = await eng.svc.query({ capability: "quote.latest", instrumentId: XAU, params: {}, requestId: "e2e4c" }, { bypassTtl: true });
  assert.equal(r3.error, null, "[MC-E2E-4] 断网恢复后成功");
  assert.equal(r3.data.price, 2040.1, "[MC-E2E-4] 恢复后拿到新价");
  assert.equal(r3.quality.freshness, "live", "[MC-E2E-4] 自动回 live");
  assert.equal(eng.net.state.calls.length, 4, "[MC-E2E-4] 恢复轮再出网一次");
  assertClean("[MC-E2E-4]", eng.net);
});

test("[MC-E2E-5] 超时熔断：连续 3 次 timeout → OPEN，第 4 次零 transport 调用", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  eng.net.wire.sinaHq["fx_susdcnh"] = { timeout: true };   // CNH 只有新浪覆盖（腾讯 whUSDCNH 实测不返回；金十退役不入册）

  for (let i = 1; i <= 3; i++) {
    const r = await eng.svc.query({ capability: "quote.latest", instrumentId: CNH, params: {}, requestId: "e2e5-" + i });
    assert.equal(r.error.code, "timeout", "[MC-E2E-5] 第 " + i + " 次超时失败如实回传");
    assert.equal(eng.net.state.calls.length, i, "[MC-E2E-5] 第 " + i + " 次都真实出网");
  }
  const r4 = await eng.svc.query({ capability: "quote.latest", instrumentId: CNH, params: {}, requestId: "e2e5-4" });
  assert.equal(eng.net.state.calls.length, 3, "[MC-E2E-5] 熔断 OPEN：第 4 次零 transport 调用");
  assert.equal(r4.error.code, "unavailable", "[MC-E2E-5] 第 4 次按 unavailable 收口");
  assert.deepEqual(r4.source.fallbackFrom, ["sina"], "[MC-E2E-5] fallbackFrom 记录被熔断跳过的源");
  assertClean("[MC-E2E-5]", eng.net);
});

test("[MC-E2E-6] 东财快讯游标翻页：句柄换上游游标、三页推进、失效句柄回首屏 + reset:true", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  eng.net.wire.eastPages[""] = { codes: ["900101", "900102"], sortEnd: "20261204160000", lastMs: T0 - 120000 };
  eng.net.wire.eastPages["20261204160000"] = { codes: ["900103", "900104"], sortEnd: "20261204160100", lastMs: T0 - 60000 };
  eng.net.wire.eastPages["20261204160100"] = { codes: ["900105"], sortEnd: "", lastMs: T0 - 30000 };

  const r1 = await eng.svc.query({ capability: "news.feed", params: { limit: 2 }, requestId: "e2e6a" });
  assert.equal(r1.error, null, "[MC-E2E-6] 首屏成功");
  assert.deepEqual(r1.data.items.map((x) => x.id), ["eastmoney:900101", "eastmoney:900102"], "[MC-E2E-6] 首屏条目为真实解析产物");
  assert.equal(r1.data.items[0].providerId, "eastmoney", "[MC-E2E-6] 条目带 providerId");
  assert.equal(r1.data.hasMore, true, "[MC-E2E-6] 有下一页");
  assert.equal(r1.data.reset, undefined, "[MC-E2E-6] 首屏无 reset");
  assert.equal(r1.data.cursor === null, false, "[MC-E2E-6] 首屏铸造续页句柄");
  assert.equal(/^mkn\.[0-9A-Za-z_-]+$/.test(r1.data.cursor), true, "[MC-E2E-6] 句柄形态（上游 sortEnd 不外泄）");

  const r2 = await eng.svc.query({ capability: "news.feed", params: { limit: 2, cursor: r1.data.cursor }, requestId: "e2e6b" });
  assert.ok(eng.net.state.calls[1].url.indexOf("sortEnd=20261204160000") >= 0, "[MC-E2E-6] 句柄在服务层换入上游真实游标（句柄注册表路径）");
  assert.deepEqual(r2.data.items.map((x) => x.id), ["eastmoney:900103", "eastmoney:900104"], "[MC-E2E-6] 第二页条目");
  assert.equal(r2.data.reset, undefined, "[MC-E2E-6] 绑定源续页无 reset");
  assert.equal(/^mkn\./.test(r2.data.cursor), true, "[MC-E2E-6] 第二页句柄");

  const r3 = await eng.svc.query({ capability: "news.feed", params: { limit: 2, cursor: r2.data.cursor }, requestId: "e2e6c" });
  assert.ok(eng.net.state.calls[2].url.indexOf("sortEnd=20261204160100") >= 0, "[MC-E2E-6] 第三页用第二页游标");
  assert.deepEqual(r3.data.items.map((x) => x.id), ["eastmoney:900105"], "[MC-E2E-6] 第三页条目");
  assert.equal(r3.data.hasMore, false, "[MC-E2E-6] 取不满一页 = 没有更多");
  assert.equal(r3.data.cursor, null, "[MC-E2E-6] 尽头不铸句柄");

  const r4 = await eng.svc.query({ capability: "news.feed", params: { limit: 2, cursor: "mkn.invalid_hhhhhhhhhhhhhhhhhhh" }, requestId: "e2e6d" });
  assert.equal(r4.data.reset, true, "[MC-E2E-6] 失效句柄按首屏重来并标 reset:true");
  assert.deepEqual(r4.data.items.map((x) => x.id), ["eastmoney:900101", "eastmoney:900102"], "[MC-E2E-6] 失效句柄回首屏条目");
  assert.equal(/^mkn\./.test(r4.data.cursor), true, "[MC-E2E-6] 首屏重新铸造句柄");
  assert.deepEqual(eng.net.state.cursorMisses, [], "[MC-E2E-6] 无绑定游标被路由层剥空，未携陌生句柄打上游");
  assertClean("[MC-E2E-6]", eng.net);
});

test("[MC-E2E-7] refresh spec：watchlist 收 instrumentIds 入 params、绕 TTL 真出网", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  primeQuoteWire(eng.net);

  const warm = await eng.svc.query({ capability: "quote.batch", params: { instrumentIds: [XAU, JPY] }, requestId: "e2e7a" });
  assert.equal(warm.error, null, "[MC-E2E-7] 预热成功（TTL 内缓存就位）");
  assert.equal(eng.net.state.calls.length, 1, "[MC-E2E-7] 预热 1 次出网");

  const res = await eng.svc.refresh({ scope: "watchlist", instrumentIds: [XAU, JPY] });
  assert.equal(res.length, 1, "[MC-E2E-7] watchlist → 1 个 quote.batch 任务");
  assert.equal(eng.net.state.calls.length, 2, "[MC-E2E-7] 绕 TTL 真的再出网一次");
  assert.ok(eng.net.state.calls[1].url.indexOf("hf_XAU") >= 0 && eng.net.state.calls[1].url.indexOf("fx_susdjpy") >= 0,
    "[MC-E2E-7] spec.instrumentIds 正确进入 params 并到达 provider");
  assert.equal(res[0].error, null, "[MC-E2E-7] 刷新成功无错误");
  assert.deepEqual(res[0].data.map((x) => x.instrumentId), [XAU, JPY], "[MC-E2E-7] 刷新结果按排序 ids 逐项");
  assert.equal(res[0].data[0].quote.price, 2036.5, "[MC-E2E-7] 刷新取到的是上游新解析值");

  assert.deepEqual(await eng.svc.refresh({ scope: "watchlist", instrumentIds: [] }), [], "[MC-E2E-7] 空 watchlist 零任务");
  assert.equal(eng.net.state.calls.length, 2, "[MC-E2E-7] 空任务零出网");
  // 未知 scope 仍按 invalid_data 拒绝（V4 scope 扩容不改这条；引擎接入时误删过拒绝分支，评审已修）
  const bad = await eng.svc.refresh({ scope: "wat" });
  assert.equal(bad.length, 1, "[MC-E2E-7] 未知 scope 回错误结果");
  assert.equal(bad[0].error.code, "invalid_data", "[MC-E2E-7] 未知 scope 按invalid_data 拒绝");
  assertClean("[MC-E2E-7]", eng.net);
});

test("[MC-E2E-8] 批量输出保输入序（D20）：非字母序输入 [DJI, XAU, JPY] 逐项交付顺序===输入顺序，分组与出网次数不受顺序影响", { timeout: 10000 }, async (t) => {
  const eng = e2e.createEngine();
  t.after(() => eng.dispose());
  primeQuoteWire(eng.net);

  const r = await eng.svc.query({ capability: "quote.batch", params: { instrumentIds: [DJI, XAU, JPY] }, requestId: "e2e8" });

  assert.equal(r.error, null, "[MC-E2E-8] 批量成功无错误");
  assert.deepEqual(r.data.map((x) => x.instrumentId), [DJI, XAU, JPY],
    "[MC-E2E-8] 非字母序输入按输入序交付（旧实现规一化去重后 sort，交付 [XAU, JPY, DJI]）");
  assert.equal(r.data[0].source.providerId, "tencent", "[MC-E2E-8] DJI 来自腾讯");
  assert.equal(r.data[1].source.providerId, "sina", "[MC-E2E-8] XAU 来自新浪");
  assert.equal(r.data[2].source.providerId, "sina", "[MC-E2E-8] JPY 来自新浪");
  assert.equal(eng.net.state.calls.length, 2, "[MC-E2E-8] 仍恰好 2 次出网（分组不因输入序改变）");
  assertClean("[MC-E2E-8]", eng.net);
});

/* ---------- 抽样变异（内存副本打回旧实现，证明主线断言会红；不触碰 src/**） ---------- */

const M1_FIND = 'const points = q.params && q.params.points != null ? q.params.points : "";';
const M1_OLD = 'const points = "";';   // ADR D23 旧缺陷：分时缓存键漏 points

test("[MC-E2E-M1] 变异抽样：缓存键漏 points 的旧实现下，MC-E2E-3 的「480 再出网」断言红", { timeout: 10000 }, async (t) => {
  const eng = e2e.createMutatedEngine(M1_FIND, M1_OLD);
  t.after(() => eng.dispose());
  eng.net.wire.sinaMinLine["XAU"] = e2e.sinaMinLineRows(100, T0);
  await eng.svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h", points: 60 }, requestId: "m1a" });
  const r2 = await eng.svc.query({ capability: "chart.intraday", instrumentId: XAU, params: { range: "1h", points: 480 }, requestId: "m1b" });
  assert.equal(eng.net.state.calls.length, 1, "[MC-E2E-M1] 旧实现：480 请求命中 60 点缓存（缺陷在场）");
  assert.equal(r2.data.points.length, 60, "[MC-E2E-M1] 旧实现：480 序列被当 60 点返回且出口无裁剪");
  assert.equal(e2e.netViolations.length, 0, "[MC-E2E-M1] 零真实网络");
});

const M2_FIND = "if (!stale) breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });";
const M2_OLD = "if (!stale && err.code !== \"timeout\") breaker.recordFailure(bkey, err.code, { retryAfterMs: err.retryAfterMs });";   // ADR D21 旧缺陷：timeout 不计熔断

test("[MC-E2E-M2] 变异抽样：timeout 不计熔断的旧实现下，MC-E2E-5 的「第 4 次零调用」断言红", { timeout: 10000 }, async (t) => {
  const eng = e2e.createMutatedEngine(M2_FIND, M2_OLD);
  t.after(() => eng.dispose());
  eng.net.wire.sinaHq["fx_susdcnh"] = { timeout: true };
  for (let i = 1; i <= 4; i++) {
    const r = await eng.svc.query({ capability: "quote.latest", instrumentId: CNH, params: {}, requestId: "m2-" + i });
    assert.equal(r.error.code, "timeout", "[MC-E2E-M2] 旧实现：第 " + i + " 次仍真出网超时（熔断从不 OPEN）");
  }
  assert.equal(eng.net.state.calls.length, 4, "[MC-E2E-M2] 旧实现：第 4 次照样出网（缺陷在场）");
  assert.equal(e2e.netViolations.length, 0, "[MC-E2E-M2] 零真实网络");
});
