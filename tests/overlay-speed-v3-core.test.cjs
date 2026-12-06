'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { readOverlayPart, sliceOverlay } = require('./helpers/overlay-extract.cjs');

// v384 速度 Tooltip V3 统计核心：04-speed-v3-core.js 全文进 VM，纯函数行为级验证。
// 依赖的存活符号切片取自 overlay.js（V3 集成前的旧构建产物；这些函数按
// speed-tooltip-v3.md（git 历史） §0 在 V3 集成后保留：TPS_BANDS/tpsBand/tpsBandText +
// spd* 基础助手。切片边界对齐 overlay-speed-v2.test.cjs 的手写锚点纪律）。
const core = readOverlayPart('04-speed-v3-core.js');
const bands = sliceOverlay('  var TPS_BANDS = [', '  /* tooltip 颜色对照图例');
const spdHelpers = sliceOverlay('  var SPD_RANGES = [', '  var SPD_PORTAL = "";');
const spdCompact = sliceOverlay('  function spdCompactRange(a, b) {', '  var SPD_PORTAL = "";');

// 冻结时钟：spd3Analyze 的 today/week/month 窗与 month 日历都读 Date.now()，夹具必须
// 钉死同一时刻，否则 08:00/月末/跨年会间歇性变红（真实 Date 是假绿灯）。
const FIXED_NOW = new Date(2026, 10, 5, 14, 0, 0).getTime();   // 2026-11-05 14:00 本地时
function makeCtx(fixed = FIXED_NOW, lang = 'zh') {
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  const ctx = vm.createContext({
    L: (zh, en) => (lang === 'en' ? en : zh),
    Date: FakeDate, Math, JSON, isFinite, parseInt, parseFloat, Object, Array, String, Number,
  });
  vm.runInContext(bands + '\n' + spdHelpers + '\n' + spdCompact + '\n' + core, ctx);
  return ctx;
}

const HOUR = 3600000, DAY = 86400000;
const KEYS = { a: 'prov_a\x1fglm-a', b: 'prov_b\x1fclaude-b' };
// VM 沙箱内的对象/数组与宿主原型不同，deepEqual（按原型严格比较）会假失败——
// 跨沙箱比较一律先 JSON 往返成宿主对象。
const host = x => JSON.parse(JSON.stringify(x));

// 主夹具：3 会话 / 2 项目 / 跨日跨月；轮字段 s,t(绝对),b,out,ms,i,o,n,msl,c,cf。
// msl 全四元组（模型级窗口齐全）；opts.mkeys=false 时去掉帧级身份表（按名称识别）。
function fixture(opts = {}) {
  const d = (day, h) => new Date(2026, 10, day, h).getTime();
  const t0 = d(5, 9);
  const yester = d(4, 15);
  const lastMonth = new Date(2026, 9, 5, 10).getTime();
  const raw = [
    [0, lastMonth, lastMonth - 60000, 1000, 10000, 8000, 1000, 1, [[0, 1000, 10000, 1]], 0.1, 1],
    [1, yester, yester - 60000, 3000, 10000, 20000, 3000, 2, [[0, 3000, 10000, 2]], 0.3, 1],
    [0, t0, t0 - 60000, 100, 1000, 500, 100, 1, [[0, 100, 1000, 1]], 0.01, 1],            // 100 t/s
    [0, t0 + HOUR, t0 + HOUR - 60000, 900, 3000, 6000, 900, 2,
      [[0, 600, 2000, 1], [1, 300, 1000, 1]], 0.09, 1],                                    // 混合轮 300 t/s
    [1, t0 + 2 * HOUR, t0 + 2 * HOUR - 60000, 400, 8000, 4000, 400, 1, [[1, 400, 8000, 1]], null, 0], // 50 t/s 费用缺失
    [2, t0 + 3 * HOUR, t0 + 3 * HOUR - 60000, 500, 5000, 3000, 500, 1, [[0, 500, 5000, 1]], 0.05, 1],
  ];
  raw.sort((x, y) => x[1] - y[1]);
  let prev = 0;
  const turns = raw.map(r => {
    const o = { s: r[0], t: r[1] - prev, b: r[2], out: r[3], ms: r[4], i: r[5], o: r[6], n: r[7], msl: r[8] };
    prev = r[1];
    if (r[9] !== null) o.c = r[9];
    if (r[10]) o.cf = 1;
    return o;
  });
  const h = { sid: 'sess_main', source: 'local', truncated: false,
    sids: ['sess_main', 'sess_proj2', 'sess_other'],
    snames: ['本会话', '同项目另一会话', '别的项目'],
    pids: [['proj_a', '项目A'], ['proj_a', '项目A'], ['proj_b', '项目B']],
    mnames: ['GLM-A', 'Claude-B'], turns };
  if (opts.mkeys !== false) h.mkeys = [KEYS.a, KEYS.b];
  return h;
}

// 旧代夹具：msl 二元组（无模型级窗口）→ msAvail=false 降级模式
function fixtureLegacy(models = 2) {
  const t0 = new Date(2026, 10, 5, 9).getTime();
  const raw = [
    [0, t0, t0 - 60000, 100, 1000, 500, 100, 1, [[0, 100]], 0.01, 1],
    [0, t0 + HOUR, t0 + HOUR - 60000, 400, 8000, 4000, 400, 1, models > 1 ? [[1, 400]] : [[0, 400]], 0.04, 1],
  ];
  let prev = 0;
  const turns = raw.map(r => {
    const o = { s: r[0], t: r[1] - prev, b: r[2], out: r[3], ms: r[4], i: r[5], o: r[6], n: r[7], msl: r[8] };
    prev = r[1];
    o.c = r[9]; o.cf = 1;
    return o;
  });
  const h = { sid: 'sess_main', source: 'local', truncated: false, sids: ['sess_main'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A', 'Claude-B'], turns, mkeys: [KEYS.a, KEYS.b] };
  return h;
}

function daysFixture(truncated = 0) {
  const start = new Date(2026, 7, 1).getTime();   // 2026-08-01 本地零点
  const days = [];
  for (let i = 0; i < 10; i++) days.push([0, 0, 0, 0, 0, 0]);      // 空日
  days[2] = [1000, 10000, 3, 2, 0, [[0, 600, 7000, 2, 1], [1, 400, 3000, 1, 1]]];
  days[9] = [500, 5000, 1, 1, 1, [[0, 500, 5000, 1, 1]]];          // capFlag=1
  return { v: 1, source: 'local', start, days,
    mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b], truncated };
}

function analyze(ctx, h, sd, sel) {
  ctx.__h = h === undefined ? null : h;
  ctx.__sd = sd === undefined ? null : sd;
  ctx.__s = sel || {};
  return vm.runInContext('spd3Analyze(__h, __sd, __s)', ctx);
}

// ---------- ① 轮表解包 ----------
test('spd3Unpack: 四元组/二元组兼容、mkeys 有无两种身份、畸形丢弃、行 msAvail 标记', () => {
  const ctx = makeCtx();
  ctx.__h = fixture();
  const u = vm.runInContext('spd3Unpack(__h)', ctx);
  assert.equal(u.turns.length, 6);
  const mixed = u.turns[3];
  assert.equal(mixed.models.length, 2);
  assert.deepEqual(host(mixed.models[0]),
    { key: KEYS.a, name: 'GLM-A', pid: 'prov_a', mid: 'glm-a', o: 600, ms: 2000, n: 1, tn: 0, tt: null });   // v457：无 tk 的多模型轮 tt 未知
  assert.equal(host(mixed.models[1]).tt, null);
  assert.equal(mixed.msAvail, true, '四元组帧行级 msAvail=true');
  // 帧级 mkeys 缺席：key = "n\x1f"+name，pid 空、mid=名称（spec §1.3 名称退化）
  ctx.__hn = fixture({ mkeys: false });
  const un = vm.runInContext('spd3Unpack(__hn)', ctx);
  assert.equal(un.turns[0].models[0].key, 'n\x1fGLM-A');
  assert.equal(un.turns[0].models[0].pid, '');
  assert.equal(un.turns[0].models[0].mid, 'GLM-A');
  assert.equal(un.turns[0].msAvail, true, '四元组即使无 mkeys 也有模型级窗口');
  // 二元组（旧帧）：条目 ms=0/n=0，行 msAvail=false；行级 ms 保持整轮窗口
  ctx.__hl = fixtureLegacy();
  const ul = vm.runInContext('spd3Unpack(__hl)', ctx);
  assert.equal(ul.turns.length, 2);
  assert.deepEqual(host(ul.turns[0].models[0]),
    { key: KEYS.a, name: 'GLM-A', pid: 'prov_a', mid: 'glm-a', o: 100, ms: 0, n: 0, tn: 0, tt: 600 });   // v457：无 tk 的单模型轮 tt=轮级 i+o
  assert.equal(ul.turns[0].ms, 1000, '行级窗口不受 msl 代际影响');
  assert.equal(ul.turns[0].msAvail, false);
  // 畸形：t 缺失/非法 → 整帧 fail-closed（minor3：t 是 delta 累加基准，跳行续跑会让
  // 后续所有轮时间整体位移，宁可整体降级 V1 也不出错位统计）
  ctx.__hbT = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A'], mkeys: ['pa\x1fa'],
    turns: [
      { s: 0, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
      { s: 0, t: 'x', b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
      { s: 0, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
    ] };
  assert.equal(vm.runInContext('spd3Unpack(__hbT)', ctx), null,
    '任一轮 t 非法 → 整帧 null（fail-closed，不跳行续跑）');
  ctx.__hbMiss = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A'], mkeys: ['pa\x1fa'],
    turns: [{ s: 0, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] }] };
  assert.equal(vm.runInContext('spd3Unpack(__hbMiss)', ctx), null, 't 缺失同整帧拒绝');
  // 其余核心字段（out<=0 / ms=0 / s 越界）非法仍整轮丢弃；模型条目非法只跳条目不弃轮
  const t0 = new Date(2026, 10, 5, 9).getTime();
  ctx.__hb = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A'], mkeys: ['pa\x1fa'],
    turns: [
      { s: 0, t: t0, b: 1, out: 0, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
      { s: 0, t: 60000, b: 1, out: 100, ms: 0, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
      { s: 9, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
      { s: 0, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[9, 100, 1000, 1]] },  // mnames[9] 缺
      { s: 0, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] },
    ] };
  const ub = vm.runInContext('spd3Unpack(__hb)', ctx);
  assert.equal(ub.turns.length, 2, 'out/ms/s 非法的轮整轮丢弃（t 在场的帧不整帧拒绝）');
  assert.equal(ub.turns[0].models.length, 0, '非法模型条目只跳条目');
  assert.equal(ub.turns[0].msAvail, false);
  assert.equal(ub.turns[1].models.length, 1);
  // 帧结构非法 → null（调用方回退 V1）
  assert.equal(vm.runInContext('spd3Unpack(null)', ctx), null);
  assert.equal(vm.runInContext('spd3Unpack({turns: []})', ctx), null);
  assert.equal(vm.runInContext('spd3Unpack({turns: [], sids: null, snames: []})', ctx), null);
});

test('spd3Unpack 按帧引用缓存：同引用复用、轮数变化失效、新引用重算但结果逐字段一致', () => {
  const ctx = makeCtx();
  ctx.__h = fixture();
  const a = vm.runInContext('spd3Unpack(__h)', ctx);
  assert.equal(vm.runInContext('spd3Unpack(__h)', ctx), a, '同一引用返回同一结果对象');
  ctx.__h2 = JSON.parse(JSON.stringify(fixture()));
  const b = vm.runInContext('spd3Unpack(__h2)', ctx);
  assert.notEqual(b, a);
  assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)));
  ctx.__h.turns.push({ s: 0, t: 60000, b: 1, out: 100, ms: 1000, i: 1, o: 1, n: 1, msl: [[0, 100, 1000, 1]] });
  const c = vm.runInContext('spd3Unpack(__h)', ctx);
  assert.equal(c.turns.length, a.turns.length + 1, '原地追加一轮后轮数守卫使缓存失效');
});

// ---------- ② speed_days 解包 ----------
test('spd3UnpackDays: 空日跳过、索引→本地日界换算、非法 v/结构整帧拒绝、同引用缓存', () => {
  const ctx = makeCtx();
  ctx.__sd = daysFixture();
  const res = vm.runInContext('spd3UnpackDays(__sd)', ctx);
  assert.equal(res.rows.length, 2, '空日不产行');
  const d2 = res.rows[0];
  assert.equal(d2.t0, new Date(2026, 7, 3).getTime());
  assert.equal(d2.t1, new Date(2026, 7, 4).getTime());
  assert.equal(d2.t, d2.t1 - 1, '日行 t=当日最后一毫秒（与轮表行同形）');
  assert.equal(d2.b, d2.t0);
  assert.equal(d2.out, 1000);
  assert.equal(d2.ms, 10000);
  assert.equal(d2.n, 3);
  assert.equal(d2.turns, 2);
  assert.equal(d2.capped, false);
  assert.equal(d2.sid, '');
  assert.equal(d2.pid, '');
  assert.equal(d2.models[0].key, KEYS.a);
  assert.equal(d2.models[1].tn, 1, '日行模型分量携带 tn');
  const d9 = res.rows[1];
  assert.equal(d9.t0, new Date(2026, 7, 10).getTime());
  assert.equal(d9.capped, true, 'capFlag 透传');
  // 非法帧：v≠1 / days 非数组 / start 缺失
  ctx.__bad1 = Object.assign({}, daysFixture(), { v: 2 });
  assert.equal(vm.runInContext('spd3UnpackDays(__bad1)', ctx), null);
  ctx.__bad2 = Object.assign({}, daysFixture(), { days: 'x' });
  assert.equal(vm.runInContext('spd3UnpackDays(__bad2)', ctx), null);
  ctx.__bad3 = { v: 1, days: [] };
  assert.equal(vm.runInContext('spd3UnpackDays(__bad3)', ctx), null);
  // 同引用缓存
  assert.equal(vm.runInContext('spd3UnpackDays(__sd)', ctx), res);
});

// ---------- ③ 筛选状态机 ----------
test('spd3Filter: auto 首点=只看该模型、toggle 增删、空集=显式空态、all 复位、签名稳定', () => {
  const ctx = makeCtx();
  const r = vm.runInContext(`(() => {
    const f = spd3FilterAuto();
    const out = { init: JSON.stringify(f), sameRef: true };
    spd3FilterToggle(f, 'k1');
    out.first = JSON.stringify(f);
    spd3FilterToggle(f, 'k2');
    out.second = JSON.stringify(f);
    spd3FilterToggle(f, 'k2');
    out.removed = JSON.stringify(f);
    spd3FilterToggle(f, 'k1');
    out.empty = JSON.stringify(f);
    out.emptyIsEmpty = spd3FilterIsEmpty(f);
    out.emptySig = spd3FilterSig(f);
    out.onlyRet = spd3FilterOnly(f, ['b', 'a', 'b']) === f;
    out.only = JSON.stringify(f);
    spd3FilterAll(f);
    out.all = JSON.stringify(f);
    out.allIsEmpty = spd3FilterIsEmpty(f);
    out.autoSig = spd3FilterSig(spd3FilterAuto());
    spd3FilterOnly(f, ['k2', 'k1']);
    out.sig1 = spd3FilterSig(f);
    spd3FilterAll(f);
    spd3FilterOnly(f, ['k1', 'k2']);
    out.sig2 = spd3FilterSig(f);
    spd3FilterToggle(null, 'x');
    out.nullSafe = true;
    return out;
  })()`, ctx);
  assert.deepEqual(JSON.parse(r.init), { mode: 'auto', keys: null });
  assert.deepEqual(JSON.parse(r.first), { mode: 'sel', keys: ['k1'] }, 'auto 首次点击=只看该模型');
  assert.deepEqual(JSON.parse(r.second), { mode: 'sel', keys: ['k1', 'k2'] });
  assert.deepEqual(JSON.parse(r.removed), { mode: 'sel', keys: ['k1'] });
  assert.deepEqual(JSON.parse(r.empty), { mode: 'sel', keys: [] }, '清空到 0 个保持 sel 空数组=显式空态');
  assert.equal(r.emptyIsEmpty, true);
  assert.equal(r.emptySig, 'sel:', '显式空态与 auto 签名不同');
  assert.equal(r.onlyRet, true, '原地改属性返回同引用');
  assert.deepEqual(JSON.parse(r.only), { mode: 'sel', keys: ['b', 'a'] }, 'only 去重');
  assert.deepEqual(JSON.parse(r.all), { mode: 'auto', keys: null }, 'all=恢复 auto');
  assert.equal(r.allIsEmpty, false);
  assert.equal(r.autoSig, 'auto');
  assert.equal(r.sig1, r.sig2, '签名与 toggle 顺序无关（排序稳定）');
  assert.ok(r.nullSafe);
});

// ---------- ④ 聚合器 ----------
test('spd3Aggregate/spd3PerModel: Σout/Σms 加权、按 key 累计模型分量、绝不算术平均', () => {
  const ctx = makeCtx();
  const r = vm.runInContext(`(() => {
    const rows = [
      { t: 1000, b: 0, out: 100, ms: 1000, i: 1, o: 2, n: 1, models: [
        { key: 'a', name: 'A', pid: '', mid: 'A', o: 60, ms: 400, n: 1 },
        { key: 'b', name: 'B', pid: '', mid: 'B', o: 40, ms: 600, n: 1 }] },
      { t: 2000, b: 1500, out: 300, ms: 3000, i: 1, o: 2, n: 2, models: [
        { key: 'b', name: 'B', pid: '', mid: 'B', o: 300, ms: 3000, n: 2 }] }
    ];
    return { agg: spd3Aggregate(rows, true), pm: spd3PerModel(rows), empty: spd3Aggregate([]) };
  })()`, ctx);
  assert.equal(r.empty, null);
  assert.equal(r.agg.v, 400 / 4, '整体=Σ400/Σ4s=100 t/s');
  assert.equal(r.agg.turns, 2);
  assert.deepEqual(host(r.agg.modelNames), ['B', 'A'], 'withNames 全量名单按 Σ输出降序');
  assert.equal(r.agg.models.length, 2, '模型分量不截断（悬停合成明细需完整组成）');
  assert.ok(Math.abs(r.agg.models[0].tps - 340 / 3.6) < 1e-9, 'B: 340out/3.6s');
  assert.ok(Math.abs(r.agg.models[1].tps - 150) < 1e-9, 'A: 60out/0.4s');
  assert.equal(r.agg.models[0].key, 'b');
  assert.equal(r.pm[0].name, 'B', 'perModel 按 out 降序');
  assert.ok(Math.abs(r.pm[0].tps - 340 / 3.6) < 1e-9);
  assert.ok(Math.abs(r.pm[1].tps - 150) < 1e-9);
  assert.equal(r.pm[0].n, 3);
  assert.equal(r.pm[0].tn, 2, '轮表行每含该模型一轮计 1');
});

// ---------- ⑤ 黄金用例（PRD 16.4）----------
test('黄金用例: A=100t/1s、B=100t/10s → A 100 t/s、B 10 t/s、综合 200/11≈18.18 ≠ (100+10)/2', () => {
  const ctx = makeCtx();
  const t0 = new Date(2026, 10, 5, 9).getTime();
  const build = turns => ({ sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['ModelA', 'ModelB'], mkeys: ['pa\x1fa', 'pb\x1fb'], turns });
  // 形态一：两轮各单模型
  const h1 = build([
    { s: 0, t: t0, b: t0 - 60000, out: 100, ms: 1000, i: 80, o: 100, n: 1, msl: [[0, 100, 1000, 1]], c: 0.01, cf: 1 },
    { s: 0, t: HOUR, b: t0 + HOUR - 60000, out: 100, ms: 10000, i: 80, o: 100, n: 1, msl: [[1, 100, 10000, 1]], c: 0.01, cf: 1 },
  ]);
  const an1 = analyze(ctx, h1, null, { range: 'session', period: 'all', sid: 's' });
  assert.ok(Math.abs(an1.overall.v - 200 / 11) < 1e-9, '综合=200t/11s');
  assert.ok(Math.abs(an1.overall.v - 55) > 1, '绝不等于算术平均 (100+10)/2=55');
  const pm1 = {};
  for (const e of an1.perModel) pm1[e.key] = e;
  assert.ok(Math.abs(pm1['pa\x1fa'].tps - 100) < 1e-9, 'A=100 t/s');
  assert.ok(Math.abs(pm1['pb\x1fb'].tps - 10) < 1e-9, 'B=10 t/s');
  assert.equal(pm1['pa\x1fa'].share, 0.5);
  assert.equal(pm1['pb\x1fb'].share, 0.5, 'share=请求数占比');
  const om1 = {};
  for (const e of an1.overall.models) om1[e.key] = e;
  assert.ok(Math.abs(om1['pa\x1fa'].tps - 100) < 1e-9, 'overall.models 同口径带每模型 tps');
  assert.ok(Math.abs(om1['pb\x1fb'].tps - 10) < 1e-9);
  // 形态二：同一混合轮（行窗口=Σ模型窗口=11s），结果必须一致
  const h2 = build([
    { s: 0, t: t0, b: t0 - 60000, out: 200, ms: 11000, i: 160, o: 200, n: 2,
      msl: [[0, 100, 1000, 1], [1, 100, 10000, 1]], c: 0.02, cf: 1 },
  ]);
  const an2 = analyze(ctx, h2, null, { range: 'session', period: 'recent', sid: 's' });
  assert.ok(Math.abs(an2.overall.v - 200 / 11) < 1e-9, '混合轮综合同为 200/11');
  const pm2 = {};
  for (const e of an2.perModel) pm2[e.key] = e;
  assert.ok(Math.abs(pm2['pa\x1fa'].tps - 100) < 1e-9);
  assert.ok(Math.abs(pm2['pb\x1fb'].tps - 10) < 1e-9);
  assert.equal(an2.items[0].models.length, 2, '混合轮在 items 上可判');
});

// ---------- ⑥ 20 组合 + 范围隔离 + 远端降级 + 空池 ----------
test('20 组合无崩溃、无 0 t/s 假值；范围隔离；远端 all 降级+通知；h/sd 双缺回 null', () => {
  const ctx = makeCtx();
  const h = fixture();
  for (const range of ['recent', 'session', 'project', 'all']) {
    for (const period of ['recent', 'today', 'week', 'month', 'all']) {
      const an = analyze(ctx, h, null, { range, period, sid: 'sess_main' });
      assert.ok(an, range + '×' + period);
      assert.ok(Array.isArray(an.items));
      for (const it of an.items) {
        if (it.empty) assert.equal(it.v, null, '空桶不携带速度');
        else assert.ok(it.v > 0 && isFinite(it.v), '无 0/假 t/s: ' + range + '×' + period);
      }
      if (an.overall) assert.ok(an.overall.v > 0);
      assert.equal(typeof an.title, 'string');
      assert.ok(an.title.length > 0);
    }
  }
  // 范围隔离：同帧不同 sid / 不同范围结果不同（session 3 / project 5 / all 6 轮）
  const s = analyze(ctx, h, null, { range: 'session', period: 'all', sid: 'sess_main' });
  const p = analyze(ctx, h, null, { range: 'project', period: 'all', sid: 'sess_main' });
  const a = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 'sess_main' });
  const so = analyze(ctx, h, null, { range: 'session', period: 'all', sid: 'sess_other' });
  assert.equal(s.overall.turns, 3);
  assert.equal(p.overall.turns, 5);
  assert.equal(a.overall.turns, 6);
  assert.equal(so.overall.turns, 1, '同帧不同 sid 结果不同');
  // 远端 all：fail-closed 降级本会话 + 通知
  const rm = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 'sess_main', remote: true });
  assert.equal(rm.range, 'session');
  assert.match(rm.notice, /远端/);
  assert.equal(rm.overall.turns, 3, '不把本地库冒充远端历史');
  // 空轮表：items 空数组而非 null 崩溃
  const empty = { sid: 'sess_main', source: 'local', truncated: false,
    sids: ['sess_main'], snames: ['S'], pids: [['p', 'P']], mnames: ['GLM-A'],
    mkeys: ['pa\x1fa'], turns: [] };
  const an2 = analyze(ctx, empty, null, { range: 'all', period: 'week', sid: 'sess_main' });
  assert.ok(an2);
  assert.equal(an2.items.length, 0);
  assert.equal(an2.overall, null);
  assert.equal(an2.peak, null);
  // h 与 sd 都缺 → null（调用方回退 V1）；h 畸形且无 sd → 同样 null
  assert.equal(analyze(ctx, null, null, { range: 'all', period: 'all', sid: '' }), null);
  assert.equal(analyze(ctx, { turns: [] }, null, { range: 'all', period: 'all', sid: '' }), null);
  // today 空小时桶：保留空位不显 0（00:00..14:00 = 15 桶）
  const td = analyze(ctx, h, null, { range: 'all', period: 'today', sid: 'sess_main' });
  assert.equal(td.unit, 'hour');
  assert.equal(td.items.length, 15);
  assert.ok(td.items.some(x => x.empty), '无数据小时=空桶');
  assert.ok(td.items.every(x => x.empty || x.v > 0));
});

// ---------- ⑦ recent N 轮窗口固定 ----------
test('recent 窗口固定: 先取最近 18 轮再筛分量，span 不缩出原窗口、不向更早补轮', () => {
  const ctx = makeCtx();
  const t0 = new Date(2026, 10, 5, 9).getTime();
  const turns = [];
  let prev = 0;
  for (let i = 0; i < 20; i++) {
    const abs = t0 + i * 60000;
    turns.push({ s: 0, t: abs - prev, b: abs - 30000, out: 100, ms: 1000, i: 80, o: 100, n: 1,
      msl: i % 2 ? [[1, 100, 1000, 1]] : [[0, 100, 1000, 1]], c: 0.01, cf: 1 });
    prev = abs;
  }
  const h = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['A', 'B'], mkeys: ['k\x1fa', 'k\x1fb'], turns };
  const base = analyze(ctx, h, null, { range: 'recent', period: 'recent', sid: 's' });
  assert.equal(base.items.length, 18, '20 轮取最近 18（SPD_BARS_MAX）');
  const an = analyze(ctx, h, null, { range: 'recent', period: 'recent', sid: 's',
    filt: { mode: 'sel', keys: ['k\x1fa'] } });
  assert.equal(an.items.length, 9, '窗口内只剩 A 的 9 轮');
  assert.ok(an.items.every(it => it.models.length === 1 && it.models[0].key === 'k\x1fa'),
    '每根柱只剩选中分量');
  assert.ok(an.spanA >= base.spanA && an.spanB <= base.spanB, '筛选后 span 仍在原 18 轮窗口内');
  assert.ok(an.spanB < base.spanB, '最新轮是 B 独占 → spanB 收缩（不向更早补轮）');
  // 20 组合下 recent+month 交叉：时间窗先行、18 轮上限在后（沿用 V2 顺序）
  const an2 = analyze(ctx, h, null, { range: 'all', period: 'recent', sid: 's',
    filt: { mode: 'sel', keys: ['k\x1fb'] } });
  assert.equal(an2.items.length, 9);
});

// ---------- ⑧ 混合轮识别 ----------
test('混合轮识别: models.length>1 的轮在 recent items 上可判，单模型轮可判', () => {
  const ctx = makeCtx();
  const an = analyze(ctx, fixture(), null, { range: 'session', period: 'recent', sid: 'sess_main' });
  const mixed = an.items.filter(it => it.models && it.models.length > 1);
  assert.equal(mixed.length, 1, 'fixture 恰一轮 [A,B] 混合');
  assert.deepEqual(host(mixed[0].models.map(m => m.key)), [KEYS.a, KEYS.b]);
  assert.ok(mixed[0].models.every(m => m.ms > 0), '混合轮分量携带各自窗口（悬停给真实组成）');
  assert.ok(an.items.some(it => it.models && it.models.length === 1), '单模型轮 models.length===1');
});

// ---------- ⑨ 降级模式 ----------
test('降级模式: 全二元组帧 msAvail=false+通知；单模型不提示；整轮速度照常；fms=0 models 清空', () => {
  const ctx = makeCtx();
  const an = analyze(ctx, fixtureLegacy(), null, { range: 'session', period: 'all', sid: 'sess_main' });
  assert.equal(an.msAvail, false);
  assert.match(an.notice, /模型级生成耗时/);
  assert.ok(an.overall.v > 0, '整轮速度仍按行窗口正常出（图/柱仍画整轮值）');
  assert.ok(an.perModel.every(e => e.tps === null), '无窗口分量的模型 tps=null，绝不冒充');
  // 单模型二元组帧：msAvail=false 但原始池模型数=1（无第二个模型可比），不加降级通知
  const an1 = analyze(ctx, fixtureLegacy(1), null, { range: 'session', period: 'all', sid: 'sess_main' });
  assert.equal(an1.msAvail, false);
  assert.doesNotMatch(an1.notice, /模型级生成耗时/, '单模型无需比较速度不提示');
  // 降级帧内筛选：行级单模型整行选中（fm===models）原行直通，msAvail 判据不变
  const anF = analyze(ctx, fixtureLegacy(), null, { range: 'session', period: 'recent', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(anF.items.length, 1);
  assert.ok(anF.items[0].v > 0 && isFinite(anF.items[0].v));
  assert.deepEqual(host(anF.items[0].models.map(m => m.key)), [KEYS.b], '单模型行整行选中原样保留');
  // 降级通知判据=未筛选原始池模型数>1（M1/S8）：筛选到单模型不再抑制披露
  const anNotice = analyze(ctx, fixtureLegacy(), null, { range: 'session', period: 'recent', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.match(anNotice.notice, /模型级生成耗时/, '原始池有第二个模型可比，筛选后仍披露降级');
  // 降级帧混合轮部分选中：fm<全部分量且 fms=0 → 整行 out/ms 保留入聚合（画整轮值），
  // models 清空（身份不入 perModel/悬停组成，绝不拿「分量输出 ÷ 整轮窗口」冒充模型速度）
  const t0m = new Date(2026, 10, 5, 9).getTime();
  ctx.__hm = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b],
    turns: [{ s: 0, t: t0m, b: t0m - 60000, out: 500, ms: 4000, i: 1, o: 1, n: 2,
      msl: [[0, 100], [1, 400]] }] };
  const anM = analyze(ctx, ctx.__hm, null, { range: 'session', period: 'recent', sid: 's',
    filt: { mode: 'sel', keys: [KEYS.a] } });
  assert.equal(anM.items.length, 1);
  assert.equal(anM.items[0].out, 500, '整行 out 保留（降级模式画整轮值）');
  assert.equal(anM.items[0].ms, 4000);
  assert.deepEqual(host(anM.items[0].models), [], 'fms=0 → models 置空数组（柱走中性色）');
  assert.equal(anM.pool[0].msAvail, false, '行级 msAvail 同步翻 false');
  assert.equal(anM.perModel.length, 0, '清空身份不入 perModel（左卡不冒充单模型态）');
  assert.equal(anM.msAvail, false);
  assert.match(anM.notice, /模型级生成耗时/, '原始池模型数=2 > 1 → 降级披露在场');
  assert.ok(Math.abs(anM.overall.v - 125) < 1e-9, '速度=整轮 500t/4s，不是 100t/4s 的假模型速度');
});

// ---------- ⑩ month daysGrid ----------
test('month daysGrid 覆盖当月全部日: 11 月 30 天、闰年 2 月 29 天、未来日 agg=null', () => {
  const ctx = makeCtx();
  const an = analyze(ctx, fixture(), null, { range: 'all', period: 'month', sid: 'sess_main' });
  assert.ok(an.daysGrid, 'month 组合输出 daysGrid');
  assert.equal(an.daysGrid.length, 30, '11 月 30 天');
  assert.equal(an.daysGrid[0].t0, new Date(2026, 10, 1).getTime());
  assert.equal(an.daysGrid[0].t1, new Date(2026, 10, 2).getTime());
  assert.equal(an.daysGrid[29].t0, new Date(2026, 10, 30).getTime());
  assert.ok(an.daysGrid[3].agg, '11-04 有数据 → agg 非空');
  assert.ok(an.daysGrid[4].agg, '今天（11-05）有数据 → agg 非空');
  assert.equal(an.daysGrid[5].agg, null, '未来日无聚合');
  assert.equal(an.daysGrid[29].agg, null);
  // 闰年：另起沙箱冻结 2024-02-15
  const ctx2 = makeCtx(new Date(2024, 1, 15, 10).getTime());
  const tab = new Date(2024, 1, 10, 9).getTime();
  const h = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A'], mkeys: ['pa\x1fa'],
    turns: [{ s: 0, t: tab, b: tab - 60000, out: 100, ms: 1000, i: 80, o: 100, n: 1, msl: [[0, 100, 1000, 1]] }] };
  const an2 = analyze(ctx2, h, null, { range: 'all', period: 'month', sid: 's' });
  assert.equal(an2.daysGrid.length, 29, '2024 闰年 2 月 29 天');
  assert.equal(an2.daysGrid[9].t0, new Date(2024, 1, 10).getTime());
  assert.ok(an2.daysGrid[9].agg && an2.daysGrid[9].agg.v > 0);
  assert.equal(an2.daysGrid[28].agg, null, '2-29 相对冻结时刻是未来日');
  // 非 month 组合不产 daysGrid
  const wk = analyze(ctx, fixture(), null, { range: 'all', period: 'week', sid: 'sess_main' });
  assert.equal(wk.daysGrid, undefined);
});

// ---------- ⑪ all+sd 合并池 ----------
test('all+sd 合并池: speed_days 全历史 + 晚于覆盖末日的轮表行，按 t 分界无重叠无遗漏', () => {
  const ctx = makeCtx();
  const start = new Date(2026, 5, 1).getTime();   // 2026-06-01 本地零点，覆盖 06-01..06-10
  const days = [];
  for (let i = 0; i < 10; i++) days.push([100, 1000, 1, 1, 0, [[0, 100, 1000, 1, 1]]]);
  const sd = { v: 1, source: 'local', start, days,
    mnames: ['GLM-A'], mkeys: ['pa\x1fa'], truncated: 1 };
  // h：1 轮落在覆盖期内（必须丢弃）+ 1 轮恰在分界（>= 并入）+ 1 轮更晚（并入）
  const inCover = new Date(2026, 5, 3, 8).getTime();
  const atBoundary = start + 10 * DAY;
  const after = new Date(2026, 5, 15, 9).getTime();
  const h = { sid: 'sess_main', source: 'local', truncated: false, sids: ['sess_main'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A'], mkeys: ['pa\x1fa'],
    turns: [
      { s: 0, t: inCover, b: inCover - 60000, out: 999, ms: 9990, i: 1, o: 1, n: 1, msl: [[0, 999, 9990, 1]] },
      { s: 0, t: atBoundary - inCover, b: atBoundary - 60000, out: 200, ms: 2000, i: 1, o: 1, n: 1, msl: [[0, 200, 2000, 1]] },
      { s: 0, t: after - atBoundary, b: after - 60000, out: 300, ms: 3000, i: 1, o: 1, n: 1, msl: [[0, 300, 3000, 1]] },
    ] };
  const an = analyze(ctx, h, sd, { range: 'all', period: 'all', sid: 'sess_main' });
  assert.equal(an.pool.length, 12, '10 日行 + 2 轮行（覆盖期内轮丢弃）');
  assert.equal(an.overall.turns, 12, '日行 turns=1/天 + 轮行');
  assert.equal(an.overall.out, 10 * 100 + 200 + 300, '无重叠无遗漏：999 的覆盖期内轮未混入');
  assert.match(an.notice, /已截断 · 仅显示最近 10 天/, 'sd 截断提示带实际覆盖天数');
  assert.equal(an.items.length, 12, '日桶：06-01..06-10 + 06-11 + 06-15');
  assert.ok(an.items.every(it => !it.empty || it.v === null));
  assert.ok(an.items.filter(it => !it.empty && it.a < atBoundary).every(it => it.out === 100),
    '覆盖期桶只含日行值');
  // sd-only（h 缺）：纯日行池
  const anSd = analyze(ctx, null, sd, { range: 'all', period: 'all', sid: '' });
  assert.equal(anSd.pool.length, 10);
  assert.equal(anSd.overall.out, 1000);
  // 非 all×all 组合不吃 sd（会话范围回到轮表行）
  const anSess = analyze(ctx, h, sd, { range: 'session', period: 'all', sid: 'sess_main' });
  assert.equal(anSess.pool.length, 3, '会话范围=轮表 3 轮，日行无 sid 天然剔除');
});

// ---------- ⑫ 筛选 × 分析集成 ----------
test('筛选 × 分析: selMissing/无数据通知、显式空态、share 恒 1、部分筛选重算分量', () => {
  const ctx = makeCtx();
  const h = fixture();
  // 只看 B：sess_main 里 B 只出现在混合轮（300t/1s），单模型轮全是 A → 被整行剔除
  const an = analyze(ctx, h, null, { range: 'session', period: 'all', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.ok(Math.abs(an.overall.v - 300) < 1e-9, 'B 分量 Σ300t/Σ1s=300 t/s（有窗口分量按 spec §4 重算）');
  assert.equal(an.overall.turns, 1, '纯 A 轮整行剔除');
  const pm = {};
  for (const e of an.perModel) pm[e.key] = e;
  assert.equal(Object.keys(pm).length, 1);
  assert.ok(Math.abs(pm[KEYS.b].tps - 300) < 1e-9);
  assert.equal(pm[KEYS.b].out, 300);
  assert.equal(pm[KEYS.b].ms, 1000);
  assert.equal(pm[KEYS.b].share, 1, '筛选后占比仍恰好 1');
  // sel 中含池外模型 → selMissing + 通知
  const anMiss = analyze(ctx, h, null, { range: 'session', period: 'week', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b, 'ghost\x1fmodel'] } });
  assert.deepEqual(host(anMiss.selMissing), ['ghost\x1fmodel']);
  assert.match(anMiss.notice, /2 个模型中 1 个在当前范围无数据/);
  // 显式空态：sel 空 keys → 池清空、不崩、无 selMissing
  const anEmpty = analyze(ctx, h, null, { range: 'session', period: 'all', sid: 'sess_main',
    filt: { mode: 'sel', keys: [] } });
  assert.equal(anEmpty.items.length, 0);
  assert.equal(anEmpty.overall, null);
  assert.deepEqual(host(anEmpty.selMissing), []);
  // auto（默认）不过滤
  const anAuto = analyze(ctx, h, null, { range: 'session', period: 'all', sid: 'sess_main',
    filt: { mode: 'auto', keys: null } });
  assert.equal(anAuto.overall.turns, 3);
});

// ---------- ⑬ 颜色与身份键 ----------
test('spd3Color/spd3ModelKey: FNV-1a 稳定取色、恒落 10 色调色板、模型 key 兜底', () => {
  const ctx = makeCtx();
  const r = vm.runInContext(`(() => {
    const c1 = spd3Color('prov_a\\x1fglm-a');
    const stable = [...Array(50)].every((_, i) => spd3Color('k' + i) === spd3Color('k' + i));
    const inPal = [...Array(300)].every((_, i) => SPD3_PALETTE.includes(spd3Color('x' + i)));
    const unihit = new Set([...Array(300)].map((_, i) => spd3Color('x' + i))).size;
    return { len: SPD3_PALETTE.length, c1, stable, inPal, unihit,
      mk1: spd3ModelKey({ key: 'a\\x1fb', name: 'n' }),
      mk2: spd3ModelKey({ name: 'only-name' }),
      mk3: spd3ModelKey(null),
      mk4: spd3ModelKey({}) };
  })()`, ctx);
  assert.equal(r.len, 10);
  assert.ok(r.stable, '同 key 恒同色');
  assert.ok(r.inPal, '取值恒在调色板内');
  assert.ok(r.unihit >= 6 && r.unihit <= 10, '300 个 key 至少命中 6 色（不塌缩到单色）');
  assert.equal(r.mk1, 'a\x1fb');
  assert.equal(r.mk2, 'n\x1fonly-name');
  assert.equal(r.mk3, 'n\x1f');
  assert.equal(r.mk4, 'n\x1f');
});

// ---------- ⑭ memo（spd3AnalyzeCached） ----------
test('spd3AnalyzeCached: 同帧同签名复用同对象、sel 原地变化/新 sd 帧即重算、与纯函数逐字段一致', () => {
  const ctx = makeCtx();
  ctx.__h = fixture();
  ctx.__sd = null;
  ctx.__s1 = { range: 'session', period: 'all', sid: 'sess_main' };
  const r1 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s1)', ctx);
  const r2 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s1)', ctx);
  assert.equal(r1, r2, '同帧+同 sel 签名返回同一结果对象');
  // sel 原地改属性（V2 惯例）→ 签名变 → 重算
  vm.runInContext('__s1.range = "all"', ctx);
  const r3 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s1)', ctx);
  assert.notEqual(r3, r1);
  assert.equal(r3.range, 'all');
  // 缓存不改变语义：与纯函数结果逐字段一致
  const pure = vm.runInContext('spd3Analyze(__h, __sd, __s1)', ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(r3)), JSON.parse(JSON.stringify(pure)));
  // filt 原地 toggle → 签名变
  ctx.__s2 = { range: 'session', period: 'all', sid: 'sess_main', filt: { mode: 'auto', keys: null } };
  const c1 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s2)', ctx);
  vm.runInContext('spd3FilterToggle(__s2.filt, ' + JSON.stringify(KEYS.b) + ')', ctx);
  const c2 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s2)', ctx);
  assert.notEqual(c2, c1, 'filt 原地变化即重算');
  // v502 内容归一（spd3SdCanon）：sd 换新帧但内容未变 → 归一到同一引用，memo 命中
  // 同一结果对象（等效按内容缓存，规则 27 链每帧 JSON.parse 的重复帧不再逐帧重算）。
  // 内容变化（日桶推进/换库/切数据源）→ 归一失效 → 立即重算。
  ctx.__s3 = { range: 'all', period: 'all', sid: '' };
  ctx.__sdA = daysFixture();
  ctx.__sdB = daysFixture();
  const d1 = vm.runInContext('spd3AnalyzeCached(__h, __sdA, __s3)', ctx);
  const d2 = vm.runInContext('spd3AnalyzeCached(__h, __sdB, __s3)', ctx);
  assert.equal(d2, d1, '同内容新 sd 帧归一命中（内容等价即同一 memo 键）');
  ctx.__sdC = daysFixture();
  vm.runInContext('__sdC.days[2][0] = 1200', ctx);   // 日桶内容变化
  const d3 = vm.runInContext('spd3AnalyzeCached(__h, __sdC, __s3)', ctx);
  assert.notEqual(d3, d1, '内容变化立即重算（失效语义与对象身份一致）');
  // 与纯函数逐字段一致：归一命中结果 === 用原对象纯算的结果
  ctx.__d2 = d2;
  const pureSd = vm.runInContext('JSON.stringify(spd3Analyze(__h, __sdB, __s3)) === JSON.stringify(__d2)', ctx);
  assert.ok(pureSd, '归一命中结果与纯函数逐字段一致');
  // 归一后仍受多槽 memo 约束：同帧对象 + 互异签名各占一槽、互不挤掉（S10/B1）
  const e1 = vm.runInContext('spd3AnalyzeCached(__h, __sdA, { range: "all", period: "month", sid: "", mon: { y: 2026, m: 9 } })', ctx);
  const e2 = vm.runInContext('spd3AnalyzeCached(__h, __sdA, { range: "all", period: "all", sid: "" })', ctx);
  assert.notEqual(e1, e2, '同帧不同签名各占一槽');
  assert.equal(vm.runInContext('spd3AnalyzeCached(__h, __sdB, { range: "all", period: "all", sid: "" })', ctx), e2,
    'sdB 归一到 sdA 引用后，同签名命中同槽');
  // 深比较完整性：mnames/mkeys/truncated/start 任一变化都失效（键集计数防新增字段漏比）
  const fields = [['mnames', ['GLM-A', 'Claude-C']], ['mkeys', ['k1', 'k2']], ['truncated', 1]];
  for (const [f, val] of fields) {
    ctx.__sdX = daysFixture();
    ctx.__sdX[f] = val;
    const dx = vm.runInContext('spd3AnalyzeCached(__h, __sdX, __s3)', ctx);
    assert.notEqual(dx, d1, `字段 ${f} 变化即失效`);
  }
  ctx.__sdX = daysFixture();
  ctx.__sdX.start += 86400000;   // 首日平移一天：日行 t0 全变
  const dstart = vm.runInContext('spd3AnalyzeCached(__h, __sdX, __s3)', ctx);
  assert.notEqual(dstart, d1, '字段 start 变化即失效');
  // 槽容量 ≤8（SPD3_MEMO_CAP）：第 9 个签名整清后只剩当前——同帧 8 个互异签名全部
  // 命中，第 9 个写入后首个签名丢失、重算出新对象（结果仍逐字段一致）。
  // 用全新帧对象：memo 按帧引用分桶，避免与本用例前段的槽位混桶。
  ctx.__h2 = fixture();
  const sigs = [];
  for (let i = 0; i < 8; i++) {
    vm.runInContext('__sf = { range: "all", period: "all", sid: "", focus: "f' + i + '" }', ctx);
    sigs.push(vm.runInContext('spd3AnalyzeCached(__h2, null, __sf)', ctx));
  }
  assert.equal(new Set(sigs).size, 8, '8 个互异签名各占一槽（对象互异）');
  for (let i = 0; i < 8; i++) {
    vm.runInContext('__sf = { range: "all", period: "all", sid: "", focus: "f' + i + '" }', ctx);
    assert.equal(vm.runInContext('spd3AnalyzeCached(__h2, null, __sf)', ctx), sigs[i],
      '槽位 ' + i + ' 在容量内持续命中');
  }
  vm.runInContext('__sf = { range: "all", period: "all", sid: "", focus: "f9" }', ctx);
  const ninth = vm.runInContext('spd3AnalyzeCached(__h2, null, __sf)', ctx);
  vm.runInContext('__sf = { range: "all", period: "all", sid: "", focus: "f0" }', ctx);
  const afterClear = vm.runInContext('spd3AnalyzeCached(__h2, null, __sf)', ctx);
  assert.notEqual(afterClear, sigs[0], '超限整清：第 9 个签名写入后首个槽位丢失重算');
  assert.equal(JSON.stringify(afterClear), JSON.stringify(sigs[0]), '整清重算结果逐字段一致');
  vm.runInContext('__sf = { range: "all", period: "all", sid: "", focus: "f9" }', ctx);
  assert.equal(vm.runInContext('spd3AnalyzeCached(__h2, null, __sf)', ctx), ninth,
    '整清后仅当前签名（f9）在槽');
});

// ---------- ⑭b 内容归一（spd3SdCanon，v502 WP6） ----------
test('spd3SdCanon: 同内容新对象归一到同一引用、内容/键集变化换代、非对象原样透传', () => {
  const ctx = makeCtx();
  ctx.__a = daysFixture();
  ctx.__b = daysFixture();   // 同内容新对象（每帧 JSON.parse 的形态）
  assert.equal(vm.runInContext('spd3SdCanon(__a)', ctx), ctx.__a, '首见对象原样登记');
  assert.equal(vm.runInContext('spd3SdCanon(__b)', ctx), ctx.__a, '同内容新对象归一到首见引用');
  assert.equal(vm.runInContext('spd3SdCanon(__a)', ctx), ctx.__a, '同引用快速路径恒定');
  // 内容变化：日桶值 / 嵌套 msl / 键集增删 都换代
  ctx.__c = daysFixture();
  vm.runInContext('__c.days[2][5][2] = 3001', ctx);   // 嵌套 msl 分量（ms）
  assert.notEqual(vm.runInContext('spd3SdCanon(__c)', ctx), ctx.__a, '嵌套数组分量变化即换代');
  ctx.__d = daysFixture();
  vm.runInContext('__d.tkx = [1, 2]', ctx);           // 多出的键
  assert.notEqual(vm.runInContext('spd3SdCanon(__d)', ctx), ctx.__a, '键集不对称即换代');
  ctx.__e = daysFixture();
  vm.runInContext('delete __e.mkeys', ctx);           // 缺少的键
  assert.notEqual(vm.runInContext('spd3SdCanon(__e)', ctx), ctx.__a, '键缺失即换代');
  // 非对象输入原样透传（analyze 的 sd=null 路径不受影响）
  assert.equal(vm.runInContext('spd3SdCanon(null)', ctx), null);
  // 与 analyze 缓存的交互：归一换代后旧签名仍可由旧引用命中（多槽不互踢）
  ctx.__s = { range: 'all', period: 'all', sid: '' };
  ctx.__h = fixture();
  ctx.__fa = daysFixture();
  ctx.__fb = daysFixture();
  const r1 = vm.runInContext('spd3AnalyzeCached(__h, __fa, __s)', ctx);
  const r2 = vm.runInContext('spd3AnalyzeCached(__h, __fb, __s)', ctx);
  assert.equal(r2, r1, '连续两个同内容新帧：第二帧命中第一帧结果');
});

// ---------- DST 回归（B）：主进程改 TZ 不可靠，用 TZ 子进程验日历日界三件事 ----------
// ①spd3UnpackDays 每日 t0 恒本地日历零点（跨 2026-11-01 美东回退日 25h，固定 864e5
//   步长会把日桶键推离日历零点 ±1h 累计）；②sd+轮表合并接缝=覆盖末日次日**日历零点**
//   （覆盖末日内 23:30 晚轮不双重计数——固定步长接缝在跨 DST 帧会漂进覆盖末日）；
//   ③周窗口 weekStart 日历化（today-6 个本地日，回退周内固定毫秒差会多切 1h）。
test('DST 回归（America/New_York 子进程）: sd 日行 t0 日历零点、接缝 23:30 轮不双计、week 窗日历化', t => {
  const childSrc = [
    "'use strict';",
    'const fs = require("fs"), path = require("path"), vm = require("vm");',
    'const ROOT = ' + JSON.stringify(path.join(__dirname, '..')) + ';',
    'const overlay = fs.readFileSync(path.join(ROOT, "overlay.js"), "utf8");',
    'const core = fs.readFileSync(path.join(ROOT, "src", "overlay", "04-speed-v3-core.js"), "utf8");',
    'const bands = overlay.slice(overlay.indexOf("  var TPS_BANDS = ["), overlay.indexOf("  /* tooltip 颜色对照图例"));',
    'const helpers = overlay.slice(overlay.indexOf("  var SPD_RANGES = ["), overlay.indexOf("  var SPD_PORTAL = \\"\\";"));',
    // 冻结时钟：2026-11-05 14:00 本地时（美东，DST 回退 11-01 之后）
    'const FIXED = new Date(2026, 10, 5, 14, 0, 0).getTime();',
    'const RealDate = Date;',
    'class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [FIXED])); } static now() { return FIXED; } }',
    'const ctx = vm.createContext({ L: (zh) => zh, Date: FakeDate, Math, JSON, isFinite, parseInt, parseFloat, Object, Array, String, Number });',
    'vm.runInContext(bands + "\\n" + helpers + "\\n" + core, ctx);',
    'const out = { tz: process.env.TZ };',
    // DST 前提自检：2026-11-01 美东回退日 = 25h；平台无 TZdb 则 hasDST=false 由父进程 skip
    'out.dayLenNov1 = new Date(2026, 10, 2).getTime() - new Date(2026, 10, 1).getTime();',
    'out.hasDST = out.dayLenNov1 === 25 * 3600000;',
    'if (out.hasDST) {',
    '  // ① sd 日行：start=10-30 起连续 7 天（跨回退日 11-01），t0 必须逐一等于本地日历零点',
    '  const start = new Date(2026, 9, 30).getTime();',
    '  const days = []; for (let i = 0; i < 7; i++) days.push([100, 1000, 1, 1, 0, []]);',
    '  ctx.__sd = { v: 1, source: "local", start, days, mnames: ["M"], mkeys: ["k\\u001fm"], truncated: 0 };',
    '  const u = vm.runInContext("spd3UnpackDays(__sd)", ctx);',
    '  out.dayT0s = u.rows.map(r => r.t0);',
    '  out.expectT0s = []; for (let i = 0; i < 7; i++) out.expectT0s.push(new Date(2026, 9, 30 + i).getTime());',
    '  out.dayTDeltas = []; for (let i = 0; i < 6; i++) out.dayTDeltas.push(u.rows[i + 1].t0 - u.rows[i].t0);',
    '  // ② 合并接缝：sd 覆盖 10-30..11-04（end=11-05 日历零点）；11-04 23:30 轮在覆盖内',
    '  //    （其值已计入日行，再并入即双重计数）；11-05 09:00 轮 >= end 正常并入',
    '  const tIn = new Date(2026, 10, 4, 23, 30).getTime();',
    '  const tAfter = new Date(2026, 10, 5, 9).getTime();',
    '  ctx.__h2 = { sid: "s2", source: "local", truncated: false, sids: ["s2"], snames: ["S2"],',
    '    pids: [["p", "P"]], mnames: ["M"], mkeys: ["k\\u001fm"],',
    '    turns: [ { s: 0, t: tIn, b: tIn - 60000, out: 100, ms: 1000, i: 1, o: 100, n: 1, msl: [[0, 100, 1000, 1]] },',
    '             { s: 0, t: tAfter - tIn, b: tAfter - 60000, out: 100, ms: 1000, i: 1, o: 100, n: 1, msl: [[0, 100, 1000, 1]] } ] };',
    '  const days2 = []; for (let i = 0; i < 6; i++) days2.push([100, 1000, 1, 1, 0, []]);',
    '  ctx.__sd2 = { v: 1, source: "local", start, days: days2, mnames: ["M"], mkeys: ["k\\u001fm"], truncated: 0 };',
    '  const an = vm.runInContext("spd3Analyze(__h2, __sd2, {range:\\"all\\", period:\\"all\\", sid:\\"\\"})", ctx);',
    '  out.mergePool = an.pool.length;',
    '  out.mergeTurns = an.overall ? an.overall.turns : -1;',
    '  out.mergeOut = an.overall ? an.overall.out : -1;',
    '  out.mergeEnd = vm.runInContext("spd3UnpackDays(__sd2).end", ctx);',
    '  out.expectEnd = new Date(2026, 10, 5).getTime();',
    '  // ③ week 窗日历化：weekStart=今天-6 个本地日（10-30 日历零点）——10-30 00:30 的轮',
    '  //    必须入窗（固定毫秒差在回退周会把它切掉），10-29 23:30 的轮必须出窗',
    '  const calOct30 = new Date(2026, 9, 30).getTime();',
    '  const tA = calOct30 + 30 * 60000, tB = calOct30 - 30 * 60000;',
    '  ctx.__h3 = { sid: "s3", source: "local", truncated: false, sids: ["s3"], snames: ["S3"],',
    '    pids: [["p", "P"]], mnames: ["M"], mkeys: ["k\\u001fm"],',
    '    turns: [ { s: 0, t: tB, b: tB - 60000, out: 100, ms: 1000, i: 1, o: 100, n: 1, msl: [[0, 100, 1000, 1]] },',
    '             { s: 0, t: tA - tB, b: tA - 60000, out: 200, ms: 2000, i: 1, o: 200, n: 1, msl: [[0, 200, 2000, 1]] } ] };',
    '  const wk = vm.runInContext("spd3Analyze(__h3, null, {range:\\"all\\", period:\\"week\\", sid:\\"\\"})", ctx);',
    '  out.wkItems = wk.items.length;',
    '  out.wkLabel = wk.items.length ? wk.items[0].label : null;',
    '  out.wkKey = wk.items.length ? wk.items[0].a : null;',
    '  out.expectWkKey = calOct30;',
    '  out.wkPool = wk.pool.length;',
    '}',
    'console.log(JSON.stringify(out));',
  ].join('\n');
  const res = spawnSync(process.execPath, ['-e', childSrc], { encoding: 'utf8',
    env: { ...process.env, TZ: 'America/New_York' }, timeout: 30000 });
  if (res.error || res.status !== 0) {
    if (res.error && res.error.code === 'ETIMEDOUT') t.skip('TZ 子进程超时（平台调度异常）');
    else assert.fail('TZ 子进程失败: ' + (res.stderr || res.error));
    return;
  }
  const out = JSON.parse(res.stdout.trim().split('\n').pop());
  if (!out.hasDST) {
    t.skip('平台缺 America/New_York 时区库或 2026-11-01 非 25h 日（无 DST 可验）');
    return;
  }
  // ① 日行 t0 = 本地日历零点（回退日 11-01 步长 25h，固定 864e5 会从 11-02 起漂 -1h 累计）
  assert.deepEqual(out.dayT0s, out.expectT0s, 'sd 每日 t0 恒本地日历零点');
  assert.equal(out.dayTDeltas.filter(d => d === 25 * 3600000).length, 1, '回退日步长 25h（日历推进证据）');
  assert.equal(out.dayTDeltas.filter(d => d === 24 * 3600000).length, 5, '其余日步长 24h');
  // ② 接缝 = 覆盖末日次日日历零点；覆盖末日内 23:30 轮不双计（池=6 日行+1 轮行）
  assert.equal(out.mergeEnd, out.expectEnd, 'end=覆盖末日次日日历零点（非固定 864e5 漂移值）');
  assert.equal(out.mergePool, 7, '23:30 覆盖内晚轮不并入（6 日行 + 11-05 轮）');
  assert.equal(out.mergeTurns, 7, 'turns 无双重计数');
  assert.equal(out.mergeOut, 700, 'out 无双重计数（6×100 日行 + 100 轮行）');
  // ③ week 窗含 10-30 00:30 轮、不含 10-29 23:30 轮（weekStart 日历化）
  assert.equal(out.wkItems, 1, 'week 池只含 10-30 的轮（回退周固定毫秒差会把它切掉）');
  assert.equal(out.wkLabel, '10/30');
  assert.equal(out.wkKey, out.expectWkKey, '日桶键=10-30 日历零点');
  assert.equal(out.wkPool, 1);
});

// ---------- 打平形态（C）：zusage 生产端 speed_days msl 已改打平五元组序列 ----------
// 嵌套（旧）与打平（新，[mIdx,out,ms,n,tn] × N 连续排列，Array.isArray(msl[0])===false）
// 必须解出逐字段一致的模型分量。当前 spd3UnpackDaysRaw 只按嵌套条目迭代（打平元素被
// spd3ModelOf 按数字入参整条拒绝 → models 静默丢失），src 已补逐元素嗅探（数组=嵌套
// 步长 1 / 数字=打平步长 5，残缺尾丢弃），skip 解除转实（v384 收口）。
test('speed_days msl 双形态: 打平五元组与嵌套条目解包逐字段一致（含 wire 端 perModel）', () => {
  const ctx = makeCtx();
  const start = new Date(2026, 10, 4).getTime();
  const base = { v: 1, source: 'local', start, truncated: 0,
    mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b] };
  const flatSd = Object.assign({}, base, { days: [
    [1000, 10000, 3, 2, 0, [0, 600, 7000, 2, 1, 1, 400, 3000, 1, 1]],
    [500, 5000, 1, 1, 0, [0, 500, 5000, 1, 1]] ] });
  const nestedSd = Object.assign({}, base, { days: [
    [1000, 10000, 3, 2, 0, [[0, 600, 7000, 2, 1], [1, 400, 3000, 1, 1]]],
    [500, 5000, 1, 1, 0, [[0, 500, 5000, 1, 1]]] ] });
  ctx.__flat = flatSd;
  ctx.__nest = nestedSd;
  const uf = vm.runInContext('spd3UnpackDays(__flat)', ctx);
  const un = vm.runInContext('spd3UnpackDays(__nest)', ctx);
  assert.deepEqual(host(uf.rows[0].models), host(un.rows[0].models),
    '打平五元组与嵌套条目解出同模型分量（key/out/ms/n/tn 逐字段一致）');
  assert.equal(uf.rows[0].msAvail, true);
  // wire 端：两形态 all 热力 perModel/dots 同产物
  const anF = vm.runInContext('spd3Analyze(null, __flat, {range:"all", period:"all", sid:""})', ctx);
  const anN = vm.runInContext('spd3Analyze(null, __nest, {range:"all", period:"all", sid:""})', ctx);
  assert.deepEqual(host(anF.perModel), host(anN.perModel), '打平形态 perModel 与嵌套一致');
  /* daysGrid 仅 month 期产出（spec §4）：双形态各跑一次 month 对比日格模型数 */
  const anFM = vm.runInContext('spd3Analyze(null, __flat, {range:"all", period:"month", sid:""})', ctx);
  const anNM = vm.runInContext('spd3Analyze(null, __nest, {range:"all", period:"month", sid:""})', ctx);
  assert.deepEqual(host(anFM.daysGrid.map(d => d.agg && d.agg.modelCount)),
    host(anNM.daysGrid.map(d => d.agg && d.agg.modelCount)), '打平形态 daysGrid 模型数与嵌套一致');
});

// ---------- ⑮ 性能基线（spec §8：6000 轮任意 20 组合重算 ≤8ms 为目标量级） ----------
test('6000 轮 20 组合重算性能基线（打印实测，宽上界防 CI 抖动）', (t) => {
  const ctx = makeCtx();
  const N = 6000;
  const t0 = new Date(2026, 10, 5, 9).getTime() - N * 60000;
  let prev = 0;
  const turns = [];
  for (let i = 0; i < N; i++) {
    const abs = t0 + i * 60000;
    turns.push({ s: i % 3, t: abs - prev, b: abs - 30000, out: 300, ms: 1000 + (i % 5) * 500,
      i: 800, o: 300, n: 1, msl: [[i % 3, 300, 1000 + (i % 5) * 500, 1]] });
    prev = abs;
  }
  ctx.__big = { sid: 's0', source: 'local', truncated: true,
    sids: ['s0', 's1', 's2'], snames: ['a', 'b', 'c'],
    pids: [['p0', 'P0'], ['p0', 'P0'], ['p1', 'P1']],
    mnames: ['m0', 'm1', 'm2'], mkeys: ['x\x1fm0', 'x\x1fm1', 'x\x1fm2'], turns };
  /* CI 共享 runner（macos-15-intel 2 核实测 251ms）抖动远大于开发机：CI 档只拦 4 倍级回退，
   * 开发机保持 200ms 严档（悬停重编预算的真正回归由本机这段兜住）。 */
  const bound = process.env.CI ? 800 : 200;
  let worst = 0, worstCombo = '', total = 0;
  for (const range of ['recent', 'session', 'project', 'all']) {
    for (const period of ['recent', 'today', 'week', 'month', 'all']) {
      ctx.__bs = { range, period, sid: 's0' };
      vm.runInContext('spd3Analyze(__big, null, __bs)', ctx);   // 预热（JIT + 解包缓存）
      /* 与 test_usage_detail 页延迟门同族（cfb99c13）：单拍测量在 CI 载荷 / 同机并行任务下只有
       * 向上偏置，每组合至多两拍取较小者——真劣化（悬停重编预算的数倍）两拍都超照样红，
       * 单拍抖动（本机受压围猎 loadavg 47-87 时 222ms/200ms 实证）由第二拍消化。 */
      let ms = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        const t1 = process.hrtime.bigint();
        vm.runInContext('spd3Analyze(__big, null, __bs)', ctx);
        const one = Number(process.hrtime.bigint() - t1) / 1e6;
        ms = attempt === 0 ? one : Math.min(ms, one);
        if (ms < bound) break;
      }
      total += ms;
      if (ms > worst) { worst = ms; worstCombo = range + '×' + period; }
    }
  }
  console.log('    [perf] 6000 轮 20 组合 avg=' + (total / 20).toFixed(2) +
    'ms worst=' + worst.toFixed(2) + 'ms (' + worstCombo + ')');
  if (worst >= bound && !process.env.CI) {
    const [load1] = os.loadavg(), cores = os.cpus().length;
    if (load1 > 2.0 * cores) {
      /* 饱和可辨识性边界（test_usage_detail 同款）：开发机 200ms 严档在饱和环境下无法区分
       * 「真劣化」与「健康代码跑在饱和机器上」——显式声明跳过而非放宽；CI 档（800ms，4 倍
       * 余量）不受此影响、保持全额有效。 */
      t.skip('机器饱和（1 分钟 loadavg ' + load1.toFixed(0) + ' > 2×' + cores + ' 核）：开发机 ' +
        bound + 'ms 严档在饱和环境下不可测，跳过本次计时断言；CI 档保持有效');
      return;
    }
  }
  assert.ok(worst < bound, '最重组合也须远低于一次悬停重编预算（上界 ' + bound + 'ms），实测 ' + worst.toFixed(2) + 'ms');
});

// ---------- v387 MINOR-4：进行日/时桶 b 钳 now（hover 不显未来区间） ----------
test('v387 进行桶钳 now: today 最后一小时 item.b=now 而非下一整点；已过桶不受影响', () => {
  const ctx = makeCtx();
  // FakeDate 冻结 2026-11-05 14:00 本地（FIXED_NOW）；today 桶 00..14，末桶下一整点=15:00 > now
  const base = new Date(2026, 10, 5, 9, 30).getTime();
  const h = { sid: 's0', source: 'local', truncated: false,
    sids: ['s0'], snames: ['a'], pids: [['p0', 'P0']],
    mnames: ['m0'], mkeys: ['p\x1fm0'],
    turns: [{ s: 0, t: base, b: base - 20000, out: 300, ms: 1000, i: 100, o: 300, n: 1,
      msl: [[0, 300, 1000, 1]] }] };
  // focus:"full"=完整 00..当前小时轴；默认聚焦形态 realKeys 只含 9 点桶（同样受钳）
  const an = analyze(ctx, h, null, { range: 'session', period: 'today', sid: 's0', focus: 'full' });
  assert.ok(an && an.items.length === 15, 'today 全轴 15 桶（00..14 时）');
  const last = an.items[an.items.length - 1];
  assert.equal(last.b, FIXED_NOW, '进行中小时桶（14 时）b 钳到 now 而非 15:00');
  assert.ok(!/15:00:00/.test(last.full), 'full 区间不含下一整点');
  for (const it of an.items) assert.ok(it.b <= FIXED_NOW, '所有桶 b ≤ now');
  const anF = analyze(ctx, h, null, { range: 'session', period: 'today', sid: 's0' });
  assert.equal(anF.items[anF.items.length - 1].b, new Date(2026, 10, 5, 10).getTime(),
    '聚焦形态末桶（9 时）b=10:00（钳后桶末）');
});

// ---------- v389 §13.4 axisA/axisB：未筛选池时间轴（heat 形态判定消费） ----------
test('v389 §13.4 axisA/axisB: 未筛选池时间轴在场——全池 10 天/筛选后 2 天，axisA/axisB 恒=全池首末日、spanA/spanB 仍=筛选后展示轴；unfiltered 两轴重合', () => {
  const ctx = makeCtx();
  // A 模型 10-27..11-05 每天一轮（全池覆盖 10 天）；B 模型只 11-04/11-05 各一轮（2 天）
  const raw = [];
  for (let i = 0; i < 10; i++) {
    const at = new Date(2026, 9, 27 + i, 10).getTime();
    raw.push([0, at, at - 60000, 200, 2000, 100, 200, 1, [[0, 200, 2000, 1]], 0.01, 1]);
  }
  for (const dd of [4, 5]) {
    const at = new Date(2026, 10, dd, 11).getTime();
    raw.push([0, at, at - 60000, 100, 1000, 50, 100, 1, [[1, 100, 1000, 1]], 0.01, 1]);
  }
  raw.sort((x, y) => x[1] - y[1]);
  let prev = 0;
  const turns = raw.map(r => {
    const o = { s: r[0], t: r[1] - prev, b: r[2], out: r[3], ms: r[4], i: r[5], o: r[6], n: r[7], msl: r[8] };
    prev = r[1];
    o.c = r[9]; o.cf = 1;
    return o;
  });
  const h = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'],
    pids: [['p', 'P']], mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b], turns };
  const firstB = new Date(2026, 9, 27, 9, 59).getTime();   // 全池首轮 b（10-27 09:59）
  const lastT = new Date(2026, 10, 5, 11).getTime();       // 全池末轮 t（11-05 11:00，B）
  // 筛选只看 B：展示轴收缩到 2 天，未筛选时间轴保持全池 10 天跨度
  const anB = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 's',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(anB.pool.length, 2, '筛选后池=2 行（B 的两轮）');
  assert.equal(anB.axisA, firstB, 'axisA=未筛选池首轮 b（10-27，筛选不收缩时间轴）');
  assert.equal(anB.axisB, lastT, 'axisB=未筛选池末轮 t（11-05）');
  assert.equal(anB.spanA, new Date(2026, 10, 4, 10, 59).getTime(), 'spanA=筛选后展示轴首日（11-04）');
  assert.equal(anB.spanB, new Date(2026, 10, 5, 11).getTime(), 'spanB=筛选后展示轴末轮');
  assert.ok(anB.axisA < anB.spanA, 'axisA 严格早于收缩后的 spanA（覆盖判定不随筛选跳变的输入前提）');
  // 无筛选：两轴重合（未筛选池自身）
  const anAll = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 's' });
  assert.equal(anAll.axisA, firstB, '无筛选时 axisA=池首日');
  assert.equal(anAll.axisB, lastT, '无筛选时 axisB=池末日');
  assert.equal(anAll.spanA, anAll.axisA, 'auto 池 spanA 与 axisA 重合');
  // 显式空筛选（清空）：池清空但未筛选时间轴仍在（形态判定仍有稳定输入）
  const anEmpty = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 's',
    filt: { mode: 'sel', keys: [] } });
  assert.equal(anEmpty.axisA, firstB, '空筛选 axisA 仍=全池首日');
  assert.equal(anEmpty.axisB, lastT, '空筛选 axisB 仍=全池末日');
});

// ---------- v457 §25 Token 总消耗（tok / tt）数据层 ----------
// tok=行/桶的 Token 总消耗（输入+输出），未知为 null（渲染端不出 token 行，绝不估数）；
// tt=模型分量在本行内的 token，是「只选部分模型」时仍能精确显示的依据。
function tokFrame(turns) {
  const t0 = new Date(2026, 10, 5, 9).getTime();
  return { sid: 's', source: 'local', truncated: 0, sids: ['s1'], snames: ['S'], pids: [['p', 'P']],
    mnames: ['GLM-A', 'Claude-B', 'Gemini-C'], mkeys: [KEYS.a, KEYS.b, KEYS.c],
    turns: turns.map((r, i) => Object.assign({ s: 0, t: i ? 1000 : t0, b: i ? t0 : t0 - 60000 }, r)) };
}
const SEL = k => ({ range: 'all', period: 'all', sid: '', filt: { mode: 'sel', keys: [k] } });

test('v457 tok/tt 解包（轮表）: tk 与 msl 按原始下标对齐、无 tk 单模型轮取 i+o、多模型轮未知、非法值未知', () => {
  const ctx = makeCtx();
  ctx.__h = tokFrame([
    { out: 900, ms: 3000, i: 7000, o: 900, n: 2, msl: [[0, 600, 2000, 1], [1, 300, 1000, 1]], tk: [5000, 2900] },
    { out: 400, ms: 2000, i: 3000, o: 400, n: 1, msl: [[0, 400, 2000, 1]] },                        // 无 tk 单模型轮
    { out: 700, ms: 7000, i: 4000, o: 700, n: 2, msl: [[0, 500, 5000, 1], [1, 200, 2000, 1]] },     // 无 tk 多模型轮
    { out: 300, ms: 1000, i: 1000, o: 300, n: 2, msl: [[0, 200, 1000, 1], [2, 100, 1000, 1]], tk: ['x', -1] },   // 非法 tk 值（非数字/负数）
    { out: 300, ms: 3000, i: 2000, o: 300, n: 1, msl: [[0, 0, 0, 0], [2, 300, 3000, 1]], tk: [7, 2300] },  // 无效条目占号
    { out: 200, ms: 1000, i: 1000, n: 1, msl: [[0, 200, 1000, 1]] },                                  // 畸形帧：i 有、o 缺席
    { out: 300, ms: 2000, o: 300, n: 1, msl: [[0, 300, 2000, 1]] },                                  // 畸形帧：o 有、i 缺席
    { out: 250, ms: 1500, i: 'x', o: 250, n: 1, msl: [[0, 250, 1500, 1]] },                          // 畸形帧：i 在场但非法
    { out: 260, ms: 1600, i: null, o: 260, n: 1, msl: [[0, 260, 1600, 1]] },                         // 畸形帧：i 为 null（isFinite(null) 为真，不得放行）
    { out: 270, ms: 1700, i: Infinity, o: 270, n: 1, msl: [[0, 270, 1700, 1]] },                     // 畸形帧：i 为 Infinity
  ]);
  const T = vm.runInContext('spd3Unpack(__h)', ctx).turns;
  assert.deepEqual(host(T.map(r => r.tok)), [7900, 3400, 4700, 1300, 2300, null, null, null, null, null],
    '轮表行 tok=i+o（行级合计，与有无 tk 无关）；i/o 残缺或非法未知');
  assert.deepEqual(host(T[0].models.map(m => m.tt)), [5000, 2900], 'tk 与 msl 逐条对齐');
  assert.deepEqual(host(T[1].models.map(m => m.tt)), [3400], '无 tk 的单模型轮：tt=轮级 i+o（生产端契约）');
  assert.deepEqual(host(T[2].models.map(m => m.tt)), [null, null], '无 tk 的多模型轮：各模型 tt 未知');
  assert.deepEqual(host(T[3].models.map(m => m.tt)), [null, null], '非法 tk 值（非数字/负数）→ 未知（绝不当 0，也不回退 i+o）');
  assert.deepEqual(host(T[4].models.map(m => m.tt)), [2300], '无效 msl 条目跳过但占号：tk[1] 归到 Gemini-C，tk[0] 不错位');
  assert.deepEqual(host(T[5].models.map(m => m.tt)), [null], 'i/o 残缺（o 缺席）：不把 i 当合计，也不由它推导单模型 tt');
  assert.deepEqual(host(T[6].models.map(m => m.tt)), [null], 'i/o 残缺（i 缺席）：不把 o 当合计，也不由它推导单模型 tt');
  assert.deepEqual(host(T[7].models.map(m => m.tt)), [null], 'i 在场但非法（数字串）：同缺席，tok 与 tt 都未知');
  assert.deepEqual(host(T[8].models.map(m => m.tt)), [null], 'i 为 null：不得被 isFinite(null) 放行');
  assert.deepEqual(host(T[9].models.map(m => m.tt)), [null], 'i 为 Infinity：不得放行');
  assert.deepEqual(host([[T[5].i, T[5].o], [T[6].i, T[6].o], [T[7].i, T[7].o], [T[8].i, T[8].o], [T[9].i, T[9].o]]),
    [[1000, 0], [0, 300], [0, 250], [0, 260], [0, 270]], '行上的 i/o 字段沿用既有口径（缺席或非法记 0），不受 tok 严格判定影响');
});

test('v457 tok/tt 解包（speed_days）: 合计恒为 tok、tk 只含合计的单模型日取合计、多模型日带段按序号、只含合计的多模型日未知、旧帧未知', () => {
  const ctx = makeCtx();
  ctx.__sd = { v: 1, source: 'local', start: new Date(2026, 7, 1).getTime(),
    mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b],
    days: [
      [1000, 10000, 3, 2, 0, [[0, 600, 7000, 2, 1], [1, 400, 3000, 1, 1]], [9000, 1400, 6000, 4400]],  // 多模型日带每模型段（窗口内）
      [0, 0, 0, 0, 0, 0],                                                                              // 空日
      [500, 5000, 1, 1, 0, [[0, 500, 5000, 1, 1]], [3000, 500]],                                       // 单模型日只含合计
      [700, 7000, 2, 1, 0, [[0, 300, 3000, 1, 1], [1, 400, 4000, 1, 1]], [8000, 700]],                // 多模型日只含合计（窗口外）
      [800, 8000, 1, 1, 0, [[1, 800, 8000, 1, 1]], [5000, 800, 4800]],                                 // 单入列模型日带段（有未入列 token）
      [600, 6000, 1, 1, 0, [[0, 600, 6000, 1, 1]], '3400'],                                             // 畸形帧：tk 不是数组
      [650, 6500, 1, 1, 0, [[0, 650, 6500, 1, 1]], ['x', 800, 500]],                                    // 5 畸形帧：输入合计非法
      [660, 6600, 1, 1, 0, [[0, 660, 6600, 1, 1]], [3000, 'x', 600]],                                   // 6 畸形帧：输出合计非法
      [670, 6700, 1, 1, 0, [[0, 670, 6700, 1, 1]], ['x', 700]],                                         // 7 只含合计且输入非法
      [675, 6750, 1, 1, 0, [[0, 675, 6750, 1, 1]], [3000, 'x']],                                        // 8 只含合计且输出非法
      [680, 6800, 2, 1, 0, [[0, 400, 4000, 1, 1], [1, 280, 2800, 1, 1]], [9000, 1400, 'x', 4400]],    // 9 每模型段首条非法
      [690, 6900, 2, 2, 0, [[0, 0, 0, 0], [1, 690, 6900, 1, 1]], [9000, 1400, 6000, 4400]],           // 10 无效 msl 条目跳过但占号
      [695, 6950, 1, 1, 0, [[0, 695, 6950, 1, 1]], [-5, 800, 600]],                                   // 11 合计段：负数
      [681, 6810, 2, 1, 0, [[0, 400, 4000, 1, 1], [1, 281, 2810, 1, 1]], [9000, 1400, -1, 4400]],    // 12 每模型段：负数
      [682, 6820, 2, 1, 0, [[0, 400, 4000, 1, 1], [1, 282, 2820, 1, 1]], [9000, 1400, '600', 4400]],  // 13 每模型段：数字串
      [683, 6830, 1, 1, 0, [[0, 683, 6830, 1, 1]], ['9000', 1400, 600]],                              // 14 合计段：数字串
      [684, 6840, 1, 1, 0, [[0, 684, 6840, 1, 1]], [Infinity, 1400, 600]],                             // 15 合计段：Infinity
      [900, 9000, 1, 1, 0, [[0, 900, 9000, 1, 1]]],                                                     // 16 旧帧：6 位无 tk
    ] };
  const R = vm.runInContext('spd3UnpackDays(__sd)', ctx).rows;
  assert.equal(R.length, 17, '空日不产行');
  const ZERO = [0, 0], TOT = [9000, 1400];
  assert.deepEqual(host(R.map(r => r.tok)), [10400, 3500, 8700, 5800, null, null, null, null, null, 10400, 10400, null, 10400, 10400, null, null, null],
    '日行 tok=tin+tout；旧帧与畸形帧（输入或输出合计非法：缺席以外的负数、数字串、Infinity 同样算非法）未知；每模型段非法不影响行级合计');
  assert.deepEqual(host(R.map(r => [r.i, r.o])), [TOT, [3000, 500], [8000, 700], [5000, 800], ZERO, ZERO, ZERO, ZERO, ZERO, TOT, TOT, ZERO, TOT, TOT, ZERO, ZERO, ZERO],
    '日行 i/o 由 tk 补齐；旧帧与合计未知的行保持 0');
  assert.deepEqual(host(R.map(r => r.models.map(m => m.tt))), [
    [6000, 4400],   // 带每模型段：按 msl 条目序号对齐
    [3500],         // tk 只含合计 + 恰一个入列模型 → tt=合计
    [null, null],   // 多模型日的 tk 只含合计 → 各模型未知（不按比例摊）
    [4800],         // 单入列模型日带段（有未入列 token）→ 取段，不取合计 5800
    [null],         // tk 不是数组 → 各模型 tt 未知
    [500],          // 输入合计非法：每模型段照常读，但行级 tok 未知
    [600],          // 输出合计非法：同上
    [null],         // 只含合计且输入非法 → 不由合计推导单模型 tt
    [null],         // 只含合计且输出非法 → 同上
    [null, 4400],   // 每模型段首条非法 → 该模型未知，其余照常
    [4400],         // 无效 msl 条目跳过但占号：tk[3] 归到第二条
    [600],          // 合计段负数 → tok 未知；每模型段照常读
    [null, 4400],   // 每模型段负数 → 该模型未知
    [null, 4400],   // 每模型段数字串 → 该模型未知（不隐式转数）
    [600],          // 合计段数字串 → tok 未知；每模型段照常读
    [600],          // 合计段 Infinity → tok 未知；每模型段照常读
    [null],         // 旧帧：无 tk → 未知
  ], '日行各模型 tt');
});

test('v457 tok 聚合与筛选重算: 未筛选=Σ行 tok；只选部分模型=所选 tt 之和、未知即 null；全选沿用行级合计', () => {
  const ctx = makeCtx();
  ctx.__h = tokFrame([
    { out: 900, ms: 3000, i: 7000, o: 900, n: 2, msl: [[0, 600, 2000, 1], [1, 300, 1000, 1]], tk: [5000, 2900] },
    { out: 400, ms: 2000, i: 3000, o: 400, n: 1, msl: [[0, 400, 2000, 1]] },                        // 仅 A，无 tk
    { out: 600, ms: 6000, i: 2000, o: 600, n: 2, msl: [[0, 300, 3000, 1], [1, 300, 3000, 1]] },     // A+B 无 tk：tt 未知
  ]);
  // spd3Aggregate：全已知求和；掺入未知行即 null
  const rows = vm.runInContext('spd3Unpack(__h)', ctx).turns;
  ctx.__r2 = rows.slice(0, 2); ctx.__r3 = rows; ctx.__r0 = [];
  assert.equal(vm.runInContext('spd3Aggregate(__r2, false).tok', ctx), 11300, 'Σ行 tok');
  assert.equal(vm.runInContext('spd3Aggregate(__r3, false).tok', ctx), 13900,
    '行级 tok 已知的行照常求和（tt 未知不影响未筛选合计）');
  assert.equal(vm.runInContext('spd3Aggregate(__r0, false)', ctx), null, '空桶=null（既有行为）');
  ctx.__old = [{ out: 1, ms: 1000, i: 0, o: 0, n: 1, models: [], tok: null }];
  assert.equal(vm.runInContext('spd3Aggregate(__old, false).tok', ctx), null, '任一行未知 → 整桶 null');

  const anAll = analyze(ctx, ctx.__h, null, { range: 'all', period: 'all', sid: '' });
  assert.equal(host(anAll.overall).tok, 13900, '未筛选 overall.tok');
  assert.equal(host(anAll.items[0]).tok, 13900, 'all 日桶 items[].tok');
  const anMo = analyze(ctx, ctx.__h, null, { range: 'all', period: 'month', sid: '' });
  assert.equal(host(anMo.daysGrid[4].agg).tok, 13900, '本月日历格 daysGrid[].agg.tok');

  const anB = analyze(ctx, ctx.__h, null, SEL(KEYS.b));
  assert.equal(host(anB.overall).tok, null, '只看 B：第 3 轮 B 的 tt 未知 → null（绝不拿 i+o 或占比估）');
  const anA = analyze(ctx, ctx.__h, null, SEL(KEYS.a));
  assert.equal(host(anA.overall).tok, null, '只看 A：第 3 轮是部分选中（A 的 tt 未知）→ null');
  // 去掉未知轮后：只看 B=2900（部分选中重算），只看 A=5000+3400（第 2 轮全选沿用行级合计）
  ctx.__h2 = tokFrame([
    { out: 900, ms: 3000, i: 7000, o: 900, n: 2, msl: [[0, 600, 2000, 1], [1, 300, 1000, 1]], tk: [5000, 2900] },
    { out: 400, ms: 2000, i: 3000, o: 400, n: 1, msl: [[0, 400, 2000, 1]] },
  ]);
  const anB2 = analyze(ctx, ctx.__h2, null, SEL(KEYS.b));
  assert.equal(host(anB2.overall).tok, 2900, '部分选中：tok=所选模型 tt 之和');
  assert.equal(host(anB2.overall).i + host(anB2.overall).o, 7900, 'i/o 仍是整行口径（≠tok → 悬停卡不拆分）');
  assert.equal(host(anB2.items[0]).tok, 2900, 'all 日桶同步重算');
  const anA2 = analyze(ctx, ctx.__h2, null, SEL(KEYS.a));
  assert.equal(host(anA2.overall).tok, 8400, '含全选轮：该轮沿用行级合计 3400');
  // 三模型轮只选其中两个：全已知=所选 tt 之和；任一所选未知即 null，不论未知的是前一个还是后一个
  const KEY_C = 'n\x1fGemini-C';   // tokFrame 的 mkeys[2] 缺席 → Gemini-C 按名称键识别
  const selBC = { range: 'all', period: 'all', sid: '', filt: { mode: 'sel', keys: [KEYS.b, KEY_C] } };
  const three = tk => tokFrame([{ out: 1200, ms: 6000, i: 8000, o: 1200, n: 3,
    msl: [[0, 600, 2000, 1], [1, 300, 1000, 1], [2, 300, 3000, 1]], tk }]);
  ctx.__h3 = three([5000, 2900, 700]);
  assert.equal(host(analyze(ctx, ctx.__h3, null, selBC).overall).tok, 3600, '选 B+C：tok=2900+700（不是只加首个所选模型）');
  assert.equal(host(analyze(ctx, ctx.__h3, null, Object.assign({}, selBC, { filt: { mode: 'sel', keys: [KEYS.a, KEY_C] } })).overall).tok,
    5700, '选 A+C：5000+700');
  ctx.__h4 = three([5000, 'x', 700]);
  assert.equal(host(analyze(ctx, ctx.__h4, null, selBC).overall).tok, null, '选 B+C，前一个（B）tt 未知 → null');
  ctx.__h5 = three([5000, 2900, 'x']);
  assert.equal(host(analyze(ctx, ctx.__h5, null, selBC).overall).tok, null, '选 B+C，后一个（C）tt 未知 → null（未知判定不能只看首个）');
  // 二元组帧（无模型级窗口）：只含 B 的轮是全选 → 沿用行级 i+o
  const legacy = fixtureLegacy(2);
  const anL = analyze(ctx, legacy, null, { range: 'session', period: 'all', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(host(anL.overall).tok, 4400, '二元组帧的全选轮沿用行级 i+o');
  // 二元组多模型轮被部分选中 → 降级分支（models 清空）→ tok=null
  ctx.__mix = tokFrame([{ out: 600, ms: 6000, i: 5000, o: 600, n: 2, msl: [[0, 300], [1, 300]] }]);
  const anMix = analyze(ctx, ctx.__mix, null, { range: 'session', period: 'all', sid: 's1',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(host(anMix.overall).tok, null, '降级分支（无模型级窗口）部分选中 → tok=null');
  assert.equal(host(anMix.overall).v, 100, '降级分支既有速度行为不变（整轮 600t/6s，不按所选模型缩放）');
});

// ---------- ⑯ v479 月份导航（spec §28） ----------
const MO = (y, m) => y * 12 + m;   // 整数「年×12+月」（月 0 基），同 an.mon.lo/hi

test('v479 历史月窗: 右端收在月末——10 月的整体均值/轮数不含 11 月数据；当月右端仍是 now', () => {
  const ctx = makeCtx();
  const h = fixture();   // 10-05（本会话 1000t/10s）+ 11-04 + 11-05×4（100/900/400/500）
  const cur = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main' });
  assert.equal(host(cur.overall).out, 3000 + 100 + 900 + 400 + 500, '当前月=既有行为（11 月 5 轮）');
  assert.equal(cur.spanB, FIXED_NOW, '当前月右端=now（不变）');
  assert.equal(cur.title, '本月 · 日均生成速度');
  const oct = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.equal(oct.pool.length, 1, '10 月池只有 10-05 一轮');
  assert.equal(host(oct.overall).out, 1000, '整体输出不含 11 月（右端不收会是 5900）');
  assert.equal(host(oct.overall).ms, 10000);
  assert.equal(host(oct.overall).v, 100);
  assert.equal(host(oct.perModel).length, 1, '模型分布同样只含 10 月');
  assert.equal(oct.real.length, 1, '有数据日桶只有 1 个');
  const nov1 = new Date(2026, 10, 1).getTime();
  assert.ok(oct.real.every(it => it.a < nov1 && it.b <= nov1), '日桶全部落在 10 月内');
  assert.equal(host(oct.peak).v, 100, '峰/低/最新都只来自 10 月');
  assert.equal(oct.spanA, new Date(2026, 9, 1).getTime(), '展示轴左端=10-01 00:00');
  assert.equal(oct.spanB, nov1 - 1, '展示轴右端=10 月最后一毫秒');
  assert.equal(oct.title, '2026年10月 · 日均生成速度', '历史月标题带年月');
  // 日历格按所选月生成：10 月 31 天、只有 10-05 有聚合
  assert.equal(oct.daysGrid.length, 31);
  assert.equal(oct.daysGrid[0].t0, new Date(2026, 9, 1).getTime());
  assert.equal(oct.daysGrid[30].t1, nov1);
  assert.equal(host(oct.daysGrid[4].agg).v, 100);
  assert.equal(oct.daysGrid[3].agg, null);
  assert.equal(oct.daysGrid[30].agg, null);
});

test('v479 an.mon: 当前月 cur、下界=范围池最早一轮所在月（池空=当前月）、越界钳到最近可看月、非法 mon 回当前月', () => {
  const ctx = makeCtx();
  const h = fixture();
  const cur = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main' });
  assert.deepEqual(host(cur.mon), { y: 2026, m: 10, cur: true, lo: MO(2026, 9), hi: MO(2026, 10) },
    '全部范围：最早一轮 10-05 → lo=10 月');
  const other = analyze(ctx, h, null, { range: 'session', period: 'month', sid: 'sess_other' });
  assert.equal(host(other.mon).lo, MO(2026, 10), '会话范围下界取本会话最早一轮（11-05）');
  const none = analyze(ctx, h, null, { range: 'session', period: 'month', sid: 'sess_missing' });
  assert.deepEqual(host(none.mon), { y: 2026, m: 10, cur: true, lo: MO(2026, 10), hi: MO(2026, 10) }, '池空=当前月');
  const tooOld = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2024, m: 0 } });
  assert.deepEqual(host(tooOld.mon), { y: 2026, m: 9, cur: false, lo: MO(2026, 9), hi: MO(2026, 10) }, '早于下界 → 钳到下界月');
  assert.match(tooOld.title, /2026年10月/, '钳制后的有效月进标题');
  const tooNew = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2027, m: 3 } });
  assert.equal(host(tooNew.mon).cur, true, '晚于当前月 → 钳回当前月');
  for (const bad of [{ y: 'x', m: 1 }, { y: 2026 }, 5]) {
    const a = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main', mon: bad });
    assert.deepEqual(host(a.mon), host(cur.mon), '非法 mon 按当前月');
  }
  // 范围从「全部」切到历史较短的会话：所选月落在会话下界之前 → 钳到会话最早月
  const shrink = analyze(ctx, h, null, { range: 'session', period: 'month', sid: 'sess_other', mon: { y: 2026, m: 9 } });
  assert.deepEqual(host(shrink.mon), { y: 2026, m: 10, cur: true, lo: MO(2026, 10), hi: MO(2026, 10) });
  // 下界不随模型筛选变化（取自筛选前的池）
  const filt = analyze(ctx, h, null, { range: 'all', period: 'month', sid: 'sess_main',
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(host(filt.mon).lo, MO(2026, 9), '筛到 11 月才出现的模型，下界仍是 10 月');
  // 非 month 视图：sel.mon 不影响时间窗（an.mon 只是回显所选月，仅月视图消费）
  const all = analyze(ctx, h, null, { range: 'all', period: 'all', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.equal(all.pool.length, 6, '全部时间窗不受 sel.mon 影响');
  assert.equal(all.title, '全部 · 历史生成速度');
  assert.equal(all.daysGrid, undefined, '非 month 视图不产 daysGrid');
});

test('v479 混合数据源（spec §28.3）: 轮表完整覆盖时只用轮表；覆盖不住时全部×本月改用 speed_days 日行池', () => {
  const ctx = makeCtx();
  // speed_days：08-01 起覆盖到今天（97 天），09-10 与 10-10 各一个日桶
  const start = new Date(2026, 7, 1).getTime();
  const days = [];
  for (let i = 0; i < 97; i++) days.push([0, 0, 0, 0, 0, 0]);
  days[40] = [700, 7000, 2, 1, 0, [[0, 400, 4000, 1, 1], [1, 300, 3000, 1, 1]]];   // 09-10
  days[70] = [800, 8000, 1, 1, 0, [[0, 800, 8000, 1, 1]]];                          // 10-10
  const sd = { v: 1, source: 'local', start, days, mnames: ['GLM-A', 'Claude-B'], mkeys: [KEYS.a, KEYS.b], truncated: 1 };
  // 轮表已截断且最早一轮 11-04：10 月、11 月都覆盖不住
  const hTrunc = fixture();
  hTrunc.truncated = true;
  hTrunc.turns = hTrunc.turns.slice(1);
  hTrunc.turns[0].t = new Date(2026, 10, 4, 15).getTime();   // 首轮 delta 基准重算
  const oct = analyze(ctx, hTrunc, sd, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.equal(oct.pool.length, 1, '10 月走日行池：只有 10-10 一个日桶');
  assert.equal(oct.pool[0].t0, new Date(2026, 9, 10).getTime(), '日行 t0 在场（轮表行没有）');
  assert.equal(host(oct.overall).out, 800);
  assert.equal(host(oct.daysGrid[9].agg).v, 100, '日历格吃到日行数据');
  assert.equal(oct.notice, '', '月视图走日行：不追加 speed_days 截断提示，也不再报轮表截断');
  const sep = analyze(ctx, hTrunc, sd, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 8 } });
  assert.equal(host(sep.overall).out, 700, '更早月份同样可回看（550 天内）');
  assert.equal(host(sep.mon).lo, MO(2026, 8), '全部范围下界=首个有数据的日行所在月（9-10），不是固定 550 天窗口起点 8 月');
  const aug = analyze(ctx, hTrunc, sd, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 7 } });
  assert.equal(host(aug.mon).m, 8, '窗口起点早于首个有数据日：8 月无数据不可达，被钳到 9 月');
  assert.equal(host(aug.overall).out, 700);
  assert.equal(host(sep.mon).cur, false);
  // 轮表未截断（全史在表）：即使有 speed_days 也只用轮表——费用等轮表字段保留
  const novFull = analyze(ctx, fixture(), sd, { range: 'all', period: 'month', sid: 'sess_main' });
  assert.ok(novFull.pool.length === 5 && novFull.pool.every(r => r.t0 === undefined), '未截断 → 当前月仍是纯轮表行');
  assert.ok(novFull.pool.some(r => r.c !== null), '轮表行带费用');
  const octFull = analyze(ctx, fixture(), sd, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.equal(octFull.pool.length, 1, '未截断 → 历史月同样只用轮表（最早一轮 10-05 晚于月首，但全史在表）');
  assert.equal(host(octFull.overall).out, 1000);
  assert.equal(host(octFull.mon).lo, MO(2026, 8), '下界取全部来源中最早的有数据时刻（日行 9-10 早于轮表 10-05）');
  // 已截断但最早一轮早于月首：该月仍由轮表覆盖
  const hTrunc2 = fixture();
  hTrunc2.truncated = true;
  const novCov = analyze(ctx, hTrunc2, sd, { range: 'all', period: 'month', sid: 'sess_main' });
  assert.ok(novCov.pool.length === 5 && novCov.pool.every(r => r.t0 === undefined), '已截断但最早一轮（10-05）早于 11-01 → 11 月仍只用轮表');
  assert.match(novCov.notice, /历史较长，仅统计最近可用轮次/, '轮表截断披露不变');
  // 会话/项目范围：日行无会话身份，恒只用轮表（覆盖不住也不借日行）
  const sess = analyze(ctx, hTrunc2, sd, { range: 'session', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.equal(sess.pool.length, 1, '会话范围 10 月只有轮表里的 10-05 一轮（不借 10-10 日行）');
  assert.equal(host(sess.overall).out, 1000);
  assert.equal(host(sess.mon).lo, MO(2026, 9), '会话下界=本会话最早一轮所在月');
  // 「全部×全部」的合并池与截断提示不变
  const allAll = analyze(ctx, hTrunc, sd, { range: 'all', period: 'all', sid: 'sess_main' });
  assert.match(allAll.notice, /已截断 · 仅显示最近 97 天/, '全部×全部仍报 speed_days 截断');
  // 无 speed_days（精简帧/旧 Python）：全部范围同样只用轮表——轮表够不到的月份不可达
  const noSd = analyze(ctx, hTrunc, null, { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } });
  assert.deepEqual(host(noSd.mon), { y: 2026, m: 10, cur: true, lo: MO(2026, 10), hi: MO(2026, 10) },
    '下界收成轮表最早一轮所在月（11 月），10 月被钳到 11 月');
  assert.equal(noSd.pool.length, 5, '钳到 11 月后是 11 月的轮表池');
});

test('v479 memo: 所选月进 spd3AnalyzeCached 签名（同帧不同月得不同 an）；月份文案 zh/en', () => {
  const ctx = makeCtx();
  const h = fixture();
  ctx.__h = h; ctx.__sd = null;
  ctx.__s1 = { range: 'all', period: 'month', sid: 'sess_main' };
  ctx.__s2 = { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 9 } };
  assert.deepEqual(JSON.parse(vm.runInContext(`JSON.stringify([
    spd3AnalyzeCached(__h, __sd, __s1) === spd3AnalyzeCached(__h, __sd, __s1),
    spd3AnalyzeCached(__h, __sd, __s1) === spd3AnalyzeCached(__h, __sd, __s2),
    spd3AnalyzeCached(__h, __sd, __s2).mon.m, spd3AnalyzeCached(__h, __sd, __s1).mon.m])`, ctx)),
  [true, false, 9, 10], '同签名复用同对象；换月即失配');
  ctx.__s3 = { range: 'all', period: 'month', sid: 'sess_main', mon: { y: 2026, m: 10 } };
  const a1 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s3)', ctx);
  ctx.__s3.mon.m = 9;
  const a2 = vm.runInContext('spd3AnalyzeCached(__h, __sd, __s3)', ctx);
  assert.notEqual(a1, a2, '原地改 sel.mon 即失配（filt 同款纪律）');
  assert.equal(host(a2.mon).m, 9);
  ctx.__v = MO(2026, 9);
  assert.equal(vm.runInContext('spd3MonLabel(__v) + "|" + spd3MonShort(__v)', ctx), '2026年10月|10月');
  const en = makeCtx(FIXED_NOW, 'en');
  en.__v = MO(2026, 9);
  assert.equal(vm.runInContext('spd3MonLabel(__v) + "|" + spd3MonShort(__v)', en), 'Oct 2026|Oct');
});

test('v479 历史月空态原因: 「所选月份内暂无请求」先于会话/项目通用句；筛选原因仍最优先；当前月文案不变', () => {
  const ctx = makeCtx();
  // 一轮=月份序号（0 基）；会话须有早于所选月的轮，否则下界钳制会让该月不可达
  const mk = months => ({ sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'], pids: [['p', 'P']],
    mnames: ['GLM-A'], mkeys: [KEYS.a],
    turns: months.map((month, i) => ({ s: 0, t: new Date(2026, month, 5, 9).getTime() - (i ? new Date(2026, months[i - 1], 5, 9).getTime() : 0),
      b: 0, out: 100, ms: 1000, i: 80, o: 100, n: 1, msl: [[0, 100, 1000, 1]] })) });
  const oct = analyze(ctx, mk([8, 10]), null, { range: 'session', period: 'month', sid: 's', mon: { y: 2026, m: 9 } });
  assert.equal(host(oct.mon).m, 9, '会话最早一轮在 9 月 → 10 月可达');
  assert.equal(oct.real.length, 0);
  assert.equal(oct.emptyReason, '所选月份内暂无请求', '不是「当前会话暂无已完成请求」（会话有请求，只是不在该月）');
  assert.equal(oct.daysGrid.length, 31, '空月仍产全日格（供日历铺灰格）');
  assert.equal(oct.title, '2026年10月 · 日均生成速度');
  const filt = analyze(ctx, mk([8, 10]), null, { range: 'session', period: 'month', sid: 's', mon: { y: 2026, m: 9 },
    filt: { mode: 'sel', keys: [KEYS.b] } });
  assert.equal(filt.emptyReason, '已选模型在当前范围暂无有效速度记录', '筛选原因优先级不变');
  const curEmpty = analyze(ctx, mk([8]), null, { range: 'session', period: 'month', sid: 's' });
  assert.equal(curEmpty.emptyReason, '当前会话暂无已完成请求', '当前月仍是既有通用句');
  const en = makeCtx(FIXED_NOW, 'en');
  const octEn = analyze(en, mk([8, 10]), null, { range: 'session', period: 'month', sid: 's', mon: { y: 2026, m: 9 } });
  assert.equal(octEn.emptyReason, 'No requests in the selected month');
  assert.equal(octEn.title, 'Oct 2026 · daily generation speed');
});

test('v479 范围最近×历史月: 时间窗先切、再取该月内最近 18 轮', () => {
  const ctx = makeCtx();
  const turns = [];
  let prev = 0, sum = 0;
  for (let i = 0; i < 22; i++) {
    const t = new Date(2026, 9, 1 + i, 9).getTime();
    turns.push({ s: 0, t: t - prev, b: t - 60000, out: 100 + i, ms: 1000, i: 80, o: 100, n: 1, msl: [[0, 100 + i, 1000, 1]] });
    prev = t;
    if (i >= 4) sum += 100 + i;
  }
  const h = { sid: 's', source: 'local', truncated: false, sids: ['s'], snames: ['S'], pids: [['p', 'P']],
    mnames: ['GLM-A'], mkeys: [KEYS.a], turns };
  const an = analyze(ctx, h, null, { range: 'recent', period: 'month', sid: 's', mon: { y: 2026, m: 9 } });
  assert.equal(an.items.length, 18, '该月内最近 18 轮');
  const oct1 = new Date(2026, 9, 1).getTime(), nov1 = new Date(2026, 10, 1).getTime();
  assert.ok(an.items.every(it => it.a >= oct1 && it.a < nov1), '全部落在 10 月');
  assert.equal(host(an.overall).out, sum, '整体=这 18 轮之和（不补更早的轮）');
});

test('v540 capFlag=1(capped) 筛选全选入列 8 模型时不得泄漏第 9 个被截断模型', () => {
  const ctx = makeCtx();
  const start = new Date(2026, 10, 10).getTime();
  const mnames = [];
  const mkeys = [];
  const msl = [];
  for (let i = 0; i < 8; i++) {
    mnames.push('M' + i);
    mkeys.push('p\x1fM' + i);
    msl.push(i, 100, 1000, 1, 1);   // 8 个模型各 100 tok / 1000ms → 合计 800 / 8000 = 100 t/s
  }
  // 日桶总计含未入列的第 9 个慢模型（+50 tok / +5000ms → 整日 850 / 13000 = 65.38 t/s），e[4]=1 标截断
  const days = [[850, 13000, 9, 1, 1, msl, [200, 850, 100, 100, 100, 100, 100, 100, 100, 100]]];
  const sd = { v: 1, source: 'local', start, days, mnames, mkeys, truncated: 0 };
  const h = { sid: 's', source: 'local', truncated: false, sids: [], snames: [], pids: [], mnames: [], mkeys: [], turns: [] };
  const unfilt = analyze(ctx, h, sd, { range: 'all', period: 'all', sid: 's' });
  assert.equal(host(unfilt.overall).out, 850, '未筛选仍保持整日总量');
  assert.equal(host(unfilt.overall).ms, 13000);
  const selAll8 = analyze(ctx, h, sd, { range: 'all', period: 'all', sid: 's', filt: { mode: 'sel', keys: mkeys.slice() } });
  assert.equal(host(selAll8.overall).out, 800, '显式选中全部 8 个入列模型时不得混入第 9 个截断模型输出');
  assert.equal(host(selAll8.overall).ms, 8000, '显式选中全部 8 个入列模型时不得混入第 9 个截断模型耗时');
  assert.equal(Math.round(host(selAll8.overall).v * 10) / 10, 100.0);
});
