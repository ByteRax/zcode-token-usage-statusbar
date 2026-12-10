/* tests/extension-view-market-perf.test.cjs
 *
 * 市场行情中心 V4 视图的性能基线——工作包 specs/ENGINE.md「性能指标（候选）」里视图这一半，在隔离 Chrome 里量
 * （零联网、无 GPU，数字是这台机器的这个环境下的；跨机器只看量级与趋势）：
 *   [V4-MKT-PERF-BOOT]   冷启动到首批资产行上帧（缓存首绘的代理：桩立即回帧），20 次冷启动的中位／P95／最大
 *   [V4-MKT-PERF-LOCAL]  本地切页／切类目／切周期／切指标／开关曲线：动作到下一帧的墙钟时间与主线程实际忙碌时间；
 *                        连续数据推送不换行节点（已挂载内容高频更新不换节点）、行的位置与高度不变
 *   [V4-MKT-PERF-SOAK]   连续推送的主线程成本、堆增长、DOM 与画布不涨、空闲时主线程几乎不忙、行情关闭后零取数零忙碌
 * 候选预算（P95 ≤100ms、内存增量 ≤30MB、无 >50ms 长帧、无无界 DOM）缺省只量只报：ZUSAGE_MARKET_PERF_STRICT=1 才判。
 * 没有 chromium 时整文件跳过；ZUSAGE_MARKET_EVIDENCE_DIR=<目录> 时另存 perf-*.json。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./helpers/market-browser-session.cjs");
const page = require("./helpers/market-view-page.cjs");
const session = S.registerCleanup(test);
const STRICT = process.env.ZUSAGE_MARKET_PERF_STRICT === "1";
const N = (x) => Math.round(x * 10) / 10;
const pct = (arr, p) => arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))];
const stats = (arr) => ({ n: arr.length, median: N(pct(arr, 0.5)), p95: N(pct(arr, 0.95)), max: N(arr.slice().sort((a, b) => a - b)[arr.length - 1]) });
const fmt = (s) => "中位 " + s.median + "、P95 " + s.p95 + "、最大 " + s.max + "（" + s.n + " 次）";

async function perfMetrics(b) {   // Performance.getMetrics → {name: value}（时长类单位：秒）
  const out = await b.call("Performance.getMetrics");
  const m = {};
  for (const x of out.metrics) m[x.name] = x.value;
  return m;
}
const busyMs = (a, b) => (b.TaskDuration - a.TaskDuration) * 1000;   // 主线程忙碌时间（毫秒）
async function heapUsed(b) { await b.call("HeapProfiler.collectGarbage"); return (await b.call("Runtime.getHeapUsage")).usedSize; }
/* 动作到下一帧的墙钟时间：点击后数据帧在微任务里落地、下一帧画出 */
const toFrame = (b, action) => S.ev(b, "(function () { var t0 = performance.now(); " + action + "; return new Promise(function (r) { requestAnimationFrame(function () { r(performance.now() - t0); }); }); })()");
const clickSel = (sel) => "(function () { var e = document.querySelector(" + S.q(sel) + "); if (!e) throw new Error('missing " + sel.replace(/"/g, "") + "'); e.scrollIntoView({ block: 'nearest' }); e.click(); })()";
/* 画布后备存储占的字节数与 DOM 节点数（看有没有无界增长） */
const footprint = (b) => S.ev(b, '(function () { var bytes = 0, n = 0; Array.prototype.forEach.call(document.querySelectorAll("canvas"), function (c) { if (c.getBoundingClientRect().width > 0) { n++; bytes += c.width * c.height * 4; } });' +
  ' return { canvases: n, canvasBytes: bytes, domNodes: document.querySelectorAll("body *").length, rows: document.querySelectorAll("#mktContent .rows .asset-row").length }; })()');

async function openPerf(s, cfg) {
  const c = Object.assign({ width: 960, height: 900, dpr: 2, theme: "dark", locale: "zh-CN", font: 14 }, cfg || {});
  await s.openView(c);
  await s.b.call("Performance.enable");
  await s.b.call("HeapProfiler.enable");
  return c;
}

test("[V4-MKT-PERF-BOOT] cold boot to the first asset-row frame (proxy for the cached first paint: the stub answers at once): median / P95 / max over 20 cold boots, each boot error-free", { skip: S.skipReason, timeout: 180000 }, async (t) => {
  const s = await session();
  const cell = { width: 960, height: 900, font: 14, theme: "dark", locale: "zh-CN", page: "market", dpr: 2 };
  const boots = [], canvases = [];
  for (let i = 0; i < 20; i++) {
    await s.metrics(cell.width, cell.height, cell.dpr);
    await s.load(page.buildPage(Object.assign({ agent: true }, cell)), "__cellRun");
    const rep = await s.b.evaluate("window.__cellRun(" + JSON.stringify(cell) + ")");
    assert.equal(rep.log.errors.length, 0, "冷启动零报错：" + rep.log.errors.join(" | "));
    assert.equal(rep.measure.rows.n, 22, "前提：首批资产行在");
    boots.push(rep.log.boot.toRowsFrame);
    canvases.push(rep.log.boot.toCanvas);
  }
  const st = stats(boots);
  t.diagnostic("冷启动到首批资产行上帧 毫秒：" + fmt(st) + "；到首张画布 中位 " + N(pct(canvases, 0.5)) + "、P95 " + N(pct(canvases, 0.95)));
  if (STRICT) assert.ok(st.p95 <= 100, "缓存首绘 P95 ≤100ms（候选预算）：" + st.p95);
  S.writeEvidence("perf-boot.json", { schema: "raxbox.market.view-perf/1", browser: "isolated Chromium, no GPU", cell, toRowsFrameMs: boots, toCanvasMs: canvases, summary: st, strict: STRICT });
});

test("[V4-MKT-PERF-LOCAL] local switching without network: category chip, period, indicator, page switch and the yield-curve view each land on the next frame; pushes keep the mounted row nodes and their geometry", { skip: S.skipReason, timeout: 180000 }, async (t) => {
  const s = await session();
  const b = s.b;
  await openPerf(s);
  // 每个动作都要能连着重复：成对量（去／回），各量 12 次
  const gold = '#mktContent [data-pkey="row:commodity:spot:XAUUSD"]';
  const pairs = [
    [["类目 外汇", clickSel('[data-pkey="chip:market:fx"]'), 5], ["类目 全部", clickSel('[data-pkey="chip:market:all"]'), 22]],
    [["周期 日K", clickSel('[data-pkey="period:1d"]'), 22], ["周期 分时", clickSel('[data-pkey="period:intraday"]'), 22]],
    [["指标 BOLL", clickSel('[data-pkey="ind:boll"]'), 22], ["指标 无", clickSel('[data-pkey="ind:none"]'), 22]],
    [["页 自选", clickSel('#mktNav [data-page="watch"]'), 8], ["页 市场", clickSel('#mktNav [data-page="market"]'), 22]],
    [["页 日历", clickSel('#mktNav [data-page="calendar"]'), 0], ["页 市场", clickSel('#mktNav [data-page="market"]'), 22]],
    [["收益率曲线", clickSel('#mktContent [data-tool="curve"]'), 0], ["曲线返回", clickSel('[data-pkey="curve-back"]'), 3]],
  ];
  await S.ev(b, clickSel(gold));   // 前置：选中一行（周期／指标按钮挂在详情上）
  await S.settle(b);
  const report = [];
  for (const pair of pairs) {
    if (pair[0][0] === "收益率曲线") { await S.ev(b, clickSel('[data-pkey="chip:market:macro"]')); await S.settle(b); }   // 曲线入口只在宏观类目下
    const samples = pair.map(() => ({ wall: [], busy: [] }));
    for (let i = 0; i < 12; i++) {
      for (let k = 0; k < 2; k++) {
        const [name, action, rows] = pair[k];
        await S.settle(b);
        const m0 = await perfMetrics(b);
        const ms = await toFrame(b, action);
        await S.settle(b);
        samples[k].busy.push(busyMs(m0, await perfMetrics(b)));
        samples[k].wall.push(ms);
        assert.equal(await S.rowCount(b), rows, name + "：行数符合预期（动作真的落地了）");
      }
    }
    pair.forEach(([name], k) => report.push({ action: name, toFrameMs: stats(samples[k].wall), busyMs: stats(samples[k].busy) }));
  }
  await S.ev(b, clickSel('[data-pkey="chip:market:all"]'));   // 回到全部类目
  await S.settle(b);
  const worstWall = Math.max(...report.map((r) => r.toFrameMs.p95)), worstBusy = Math.max(...report.map((r) => r.busyMs.p95));
  t.diagnostic("本地切换 动作→下一帧 毫秒 P95（各项）：" + report.map((r) => r.action + " " + r.toFrameMs.p95).join("、") + "；主线程忙碌 P95 最差 " + N(worstBusy));
  // 连续推送：已挂载的行节点不被换掉，行的位置与高度不变
  await S.settle(b);
  await S.ev(b, 'Array.prototype.forEach.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (e, i) { e.__mktProbe = i; })');
  const geo0 = JSON.stringify(await S.ev(b, "window.__mkt.rowsGeo()"));
  const fp0 = await footprint(b);
  const pushWall = [];
  for (let i = 0; i < 8; i++) {
    const t0 = Date.now();
    await S.notifySettle(b);
    pushWall.push(Date.now() - t0);
    const kept = await S.ev(b, 'Array.prototype.map.call(document.querySelectorAll("#mktContent .rows .asset-row"), function (e) { return e.__mktProbe; }).filter(function (x) { return x === undefined; }).length');
    assert.equal(kept, 0, "第 " + (i + 1) + " 次推送后行节点全部还是原来那批（没有无键的替换）");
    assert.equal(JSON.stringify(await S.ev(b, "window.__mkt.rowsGeo()")), geo0, "第 " + (i + 1) + " 次推送后每行的位置与高度不变");
  }
  const fp1 = await footprint(b);
  assert.equal(fp1.canvases, fp0.canvases, "推送不增减画布");
  assert.ok(Math.abs(fp1.domNodes - fp0.domNodes) <= 2, "推送不堆 DOM：" + fp0.domNodes + " → " + fp1.domNodes);
  const lt = await S.ev(b, "window.__mkt.log.longTasks.length");
  const errs = await S.ev(b, "window.__mkt.log.errors.length");
  assert.equal(errs, 0, "零报错");
  t.diagnostic("推送→重拉→重渲 墙钟 毫秒：" + fmt(stats(pushWall)) + "（含合并节流）；长任务（>50ms）" + lt + " 个；DOM " + fp0.domNodes + "、画布 " + fp1.canvases + " 张 " + Math.round(fp1.canvasBytes / 1024) + "KB");
  if (STRICT) {
    assert.ok(worstWall <= 100, "本地切页 P95 ≤100ms（候选预算）：最差 " + worstWall);
    assert.equal(lt, 0, "没有 >50ms 的长帧");
  }
  S.writeEvidence("perf-local.json", { schema: "raxbox.market.view-perf/1", actions: report, pushToSettleMs: pushWall, longTasks: lt, footprint: { before: fp0, after: fp1 }, strict: STRICT });
});

test("[V4-MKT-PERF-SOAK] 30 consecutive pushes: main-thread cost per push, heap growth after GC, DOM and canvas stay flat; idle main thread stays quiet; with the module closed there is no fetch and no busy work", { skip: S.skipReason, timeout: 240000 }, async (t) => {
  const s = await session();
  const b = s.b;
  await openPerf(s);
  await S.settle(b);
  const heap0 = await heapUsed(b);
  const fp0 = await footprint(b);
  const busy = [];
  for (let i = 0; i < 30; i++) {
    const m0 = await perfMetrics(b);
    await S.notifySettle(b);
    busy.push(busyMs(m0, await perfMetrics(b)));
  }
  const fp1 = await footprint(b);
  const heap1 = await heapUsed(b);
  const growMb = (heap1 - heap0) / 1048576;
  t.diagnostic("推送 主线程忙碌 毫秒：" + fmt(stats(busy)) + "；GC 后堆 " + Math.round(heap0 / 1048576) + "MB → " + Math.round(heap1 / 1048576) + "MB（增量 " + N(growMb) + "MB）；" +
    "DOM " + fp0.domNodes + " → " + fp1.domNodes + "、画布 " + fp0.canvases + " → " + fp1.canvases + " 张、" + Math.round(fp1.canvasBytes / 1024) + "KB；长任务 " + (await S.ev(b, "window.__mkt.log.longTasks.length")) + " 个");
  assert.equal(await S.ev(b, "window.__mkt.log.errors.length"), 0, "零报错");
  assert.equal(fp1.canvases, fp0.canvases, "30 次推送后画布数不变");
  // 空闲 2 秒：主线程几乎不忙（没有轮询／自续定时器在空转）
  const idle0 = await perfMetrics(b);
  await S.ev(b, "new Promise(function (r) { setTimeout(r, 2000); })");
  const idleBusy = busyMs(idle0, await perfMetrics(b));
  const calls0 = await S.ev(b, "window.__mkt.log.calls.length");
  t.diagnostic("空闲 2 秒主线程忙碌 毫秒：" + N(idleBusy));
  // 行情关闭：整屏关闭说明之后 1.5 秒内零取数、主线程不忙
  await openPerf(s, { mode: "off" });
  await S.settle(b);
  const n0 = await S.ev(b, "window.__mkt.log.calls.length");
  const off0 = await perfMetrics(b);
  await S.ev(b, "new Promise(function (r) { setTimeout(r, 1500); })");
  const offBusy = busyMs(off0, await perfMetrics(b));
  const extra = (await S.ev(b, "window.__mkt.log.calls.length")) - n0;
  t.diagnostic("行情关闭后 1.5 秒：取数 " + extra + " 次、主线程忙碌 毫秒：" + N(offBusy));
  assert.equal(extra, 0, "关闭后零取数");
  if (STRICT) {
    assert.ok(growMb <= 30, "30 次推送后 GC 堆增量 ≤30MB（候选预算）：" + N(growMb));
    assert.ok(fp1.domNodes <= fp0.domNodes + 2, "DOM 不随推送增长：" + fp0.domNodes + " → " + fp1.domNodes);
    assert.equal(await S.ev(b, "window.__mkt.log.longTasks.length"), 0, "没有 >50ms 的长帧");
    assert.ok(idleBusy <= 50, "空闲 2 秒主线程忙碌 ≤50ms：" + N(idleBusy));
    assert.ok(offBusy <= 10, "关闭后 1.5 秒主线程忙碌 ≤10ms：" + N(offBusy));
  }
  S.writeEvidence("perf-soak.json", { schema: "raxbox.market.view-perf/1", pushBusyMs: busy, heapBytes: { before: heap0, after: heap1, growthMb: N(growMb) },
    footprint: { before: fp0, after: fp1 }, idleBusyMs2s: N(idleBusy), offBusyMs1500: N(offBusy), offFetches: extra, strict: STRICT });
});
