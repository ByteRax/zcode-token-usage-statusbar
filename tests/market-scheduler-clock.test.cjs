"use strict";
/* tests/market-scheduler-clock.test.cjs —— LK-11/C7 开市感知调度（M3）：轮换类能力族（fund.estimate / sector.list /
 * sector.flow / market.breadth / instrument.flow）在目标市场全部闭市时冻结 due 采集；订阅保留、
 * marketClosedRecheckMs 复查节拍兜底，开市自动恢复。全部离线：mktCreateScheduler 注入假钟（opts.marketClock），
 * 不触真时钟、不发请求。披露类（fund.nav.latest / disclosure.list）不在族内，闭市照常。
 * 回归哨：quote 族不受冻结影响（闭市照采）；demandCount / nextDueAt 语义不变（MC-EXT-59 / lifecycle 依赖）。 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadMarket } = require("./helpers/market-slices.cjs");

const m = loadMarket({
  layers: ["core", "transport", "providers", "services"],
  expose: ["mktCreateScheduler", "MKT_TTL", "MKT_ROTATION_CAPABILITIES"],
});

const T0 = Date.UTC(2026, 11, 16, 8, 0, 0);   // 2026-12-16（周三，工作日）
const XAU = "commodity:spot:XAUUSD";          // 目录 exchange=OTC
const SSE_IDX = "index:SSE:000001";           // 目录 exchange=SSE
const FUND = "fund:CN:000001";                // 账本外 id：目录无 → fail-open

function demandOf(subscriberId, capabilities, ids) {
  return { subscriberId, generation: 1, visibility: "visible", capabilities, ids, priority: 0, expiresAt: null };
}
const capsOf = (due) => due.map((d) => d.capability + "|" + (d.instrumentId == null ? "" : d.instrumentId)).sort();

test("[MC-SCH-CLOCK-1] 假钟闭市 → 轮换类零 due（订阅保留、复查节拍推进）；披露类闭市照常；quote 族不受影响", () => {
  let clock = T0;
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    marketClock: () => ({ status: "closed", sessionLabel: "overnight" }),
    collectDue(due) { dueLog.push(due.slice()); },
  });
  const demands = new Map();
  demands.set("rot", demandOf("rot", ["sector.list", "market.breadth"], []));      // 无 id 的 A 股轮换能力（目标市场固定 SSE）
  demands.set("disc", demandOf("disc", ["fund.nav.latest", "disclosure.list"], [FUND]));   // 披露类：不在族内
  demands.set("q", demandOf("q", ["quote.latest"], [XAU]));                        // quote 族：不在族内
  sched.setDemands(demands);
  sched.tick();
  assert.equal(dueLog.length, 1);
  assert.deepEqual(capsOf(dueLog[0]), ["disclosure.list|" + FUND, "fund.nav.latest|" + FUND, "quote.latest|" + XAU].sort(),
    "闭市冻结只挡轮换类；披露类与 quote 族照常首拍采集");
  assert.equal(sched.demandCount(), 3, "订阅保留：冻结不注销不回收");
  assert.ok(sched.nextDueAt() !== null, "复查节拍撑住定时器（不挂空、不 busy loop；minAt 由披露/报价键与冻结键共同给）");
  clock += m.MKT_TTL.marketClosedRecheckMs - 1000;
  sched.tick();
  const rotSeen = () => dueLog.flat().filter((d) => m.MKT_ROTATION_CAPABILITIES.indexOf(d.capability) >= 0);
  assert.equal(rotSeen().length, 0, "复查点未到：轮换类仍零 due（冻结键不重复排程）");
  clock += 2000;
  sched.tick();
  assert.equal(rotSeen().length, 0, "复查拍仍闭市：轮换类继续冻结");
  sched.dispose();
});

test("[MC-SCH-CLOCK-2] 开市自动恢复：同一订阅不重订，假钟翻 open → 复查拍立即出 due", () => {
  let clock = T0;
  let status = "closed";
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    marketClock: () => ({ status }),
    collectDue(due) { dueLog.push(due.slice()); },
  });
  const demands = new Map();
  demands.set("rot", demandOf("rot", ["sector.list"], []));
  sched.setDemands(demands);
  sched.tick();
  assert.equal(dueLog.length, 0, "闭市冻结");
  clock += m.MKT_TTL.marketClosedRecheckMs;
  status = "open";
  sched.tick();
  assert.equal(dueLog.length, 1, "复查拍开市：立即恢复采集（订阅从未注销）");
  assert.equal(sched.demandCount(), 1);
  assert.deepEqual(capsOf(dueLog[0]), ["sector.list|"]);
  clock += 1000;
  sched.tick();
  assert.equal(dueLog.length, 2, "开市后回到正常周期节拍");
  sched.dispose();
});

test("[MC-SCH-CLOCK-3] 逐资产轮换类按目录 exchange 判定：SSE 资产冻结、OTC 资产照采；目录外 id fail-open", () => {
  let clock = T0;
  const clockByExchange = { SSE: "closed", OTC: "open" };
  const dueLog = [];
  const sched = m.mktCreateScheduler({
    now: () => clock,
    intervalFor: () => 1000,
    marketClock: (ex) => ({ status: clockByExchange[ex] || "unknown" }),
    collectDue(due) { dueLog.push(due.slice()); },
  });
  const demands = new Map();
  demands.set("flow", demandOf("flow", ["sector.flow"], [SSE_IDX, XAU]));       // 逐资产：SSE 冻 / OTC 照采
  demands.set("th", demandOf("th", ["instrument.flow"], ["sector:THS:885338"])); // 目录外（未登记自定义）：exchange 未知 → fail-open
  sched.setDemands(demands);
  sched.tick();
  assert.equal(dueLog.length, 1);
  assert.deepEqual(capsOf(dueLog[0]), ["instrument.flow|sector:THS:885338", "sector.flow|" + XAU].sort(),
    "逐 key 独立判定：SSE 资产冻结，OTC 资产与目录外 id 照常");
  assert.equal(sched.demandCount(), 2);
  sched.dispose();
});

test("[MC-SCH-CLOCK-4] 时钟 unknown / 缺失 → 不冻结（fail-open 只对轮换类，且有复查节拍兜底）", () => {
  let clock = T0;
  const dueLog = [];
  for (const mode of ["unknown", "null", "throw", "absent"]) {
    dueLog.length = 0;
    const opts = {
      now: () => clock,
      intervalFor: () => 1000,
      collectDue(due) { dueLog.push(due.slice()); },
    };
    if (mode === "unknown") opts.marketClock = () => ({ status: "unknown", sessionLabel: "unknown" });
    else if (mode === "null") opts.marketClock = () => null;
    else if (mode === "throw") opts.marketClock = () => { throw new Error("clock broken"); };
    /* mode==="absent"：不传 marketClock —— 桩装载（loadMarket 拼 core+services）里 core/06 在场，
     * 缺省会走真时钟；此处断言它不抛且能出 due（真时钟对 SSE 工作日 16:00 UTC 的判定虽不可控，
     * 但 market.breadth/quote 族语义不受影响——只锁「钩子缺失不炸」）。 */
    const sched = m.mktCreateScheduler(opts);
    const demands = new Map();
    demands.set("rot", demandOf("rot", ["market.breadth"], []));
    sched.setDemands(demands);
    sched.tick();
    if (mode === "absent") {
      assert.ok(dueLog.length <= 1, "钩子缺失：不抛、由真时钟裁决");
    } else {
      assert.equal(dueLog.length, 1, mode + " → 不冻结，首拍照常出 due");
      assert.deepEqual(capsOf(dueLog[0]), ["market.breadth|"]);
    }
    assert.equal(sched.demandCount(), 1);
    sched.dispose();
  }
});
