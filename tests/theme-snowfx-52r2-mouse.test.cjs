"use strict";
/* SnowFX 5.2 R2 · 第三十一节：鼠标扫雪的分级交互（31-mouse-snow）。
 * 覆盖：恒速直线在不同回报率（125Hz／1000Hz）下速度一致（误差 <15%）；跳变过滤（一拍折算 >24000px/s 的瞬移
 * （用例里是 8ms 内 800px）、dt<4ms 不采纳）；档位滞回（阈值附近来回不抖）；分级强度单调、极快封顶；>120ms 无采样后不残留外力
 * （速度按空窗位移重算）；采样与效果都返回复用对象（热路径零分配）。
 * 装载照 tests/theme-snowfx-52-plow-wave.test.cjs：fragmentSource＋new Function。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

const MOUSE = ["31-mouse-snow"];
function load(exported) {
  const globals = { ZU_TOKENS: pack.PACK_TOKENS };
  const keys = Object.keys(globals);
  return new Function(...keys, '"use strict";\n' + MOUSE.map((n) => pack.fragmentSource(n)).join("\n") +
    "\nreturn {" + exported.join(",") + "};")(...keys.map((k) => globals[k]));
}
const mk = (exported) => { const d = load(exported || ["raxSnowPointerCreate", "raxSnowPointerSample", "raxSnowPointerEffect"]); return d; };

/* 恒速直线手势：从 t=0 起，以 dt=1000/hz ms 一拍沿 x 匀速推进 speed px/s，返回最后一拍的结果。 */
function walk(d, speed, hz, seconds, dirY) {
  const st = d.raxSnowPointerCreate();
  const dtMs = 1000 / hz;
  let t = 0, x = 0, y = 0, out = null;
  const n = Math.round(seconds * 1000 / dtMs);
  for (let i = 0; i < n; i++) {
    t += dtMs;
    x += speed * dtMs / 1000;
    if (dirY) y += speed * dtMs / 1000; else void 0;
    out = d.raxSnowPointerSample(st, t, x, y);
  }
  return { st, out, t, x, y };
}

test("回报率无关：同一恒速手势在 125Hz 与 1000Hz 下得到接近的速度（误差 <15%）且收敛到真值", () => {
  const d = mk();
  for (const speed of [400, 1200, 2600]) {
    const a = walk(d, speed, 125, 0.5).out;
    const b = walk(d, speed, 1000, 0.5).out;
    const err = Math.abs(a.speed - b.speed) / Math.max(a.speed, b.speed, 1e-9);
    assert.ok(err < 0.15, speed + "px/s：125Hz=" + a.speed.toFixed(1) + " 1000Hz=" + b.speed.toFixed(1) + " 误差 " + (err * 100).toFixed(1) + "%");
    assert.ok(Math.abs(a.speed - speed) < speed * 0.12, "收敛到真实速度：" + a.speed.toFixed(1) + " ≈ " + speed);
    assert.ok(a.vx > 0 && Math.abs(a.vy) < 1e-9, "vx/vy 分量保留方向");
  }
});

test("跳变过滤：一拍折算 >24000px/s 的瞬移不采纳（速度不尖峰、下一拍照常）；dt<4ms 的连发不当作速度", () => {
  const d = mk();
  const st = d.raxSnowPointerCreate();
  let t = 0, x = 0;
  const step = (dt, dx) => { t += dt; x += dx; return d.raxSnowPointerSample(st, t, x, 0); };
  for (let i = 0; i < 30; i++) step(8, 800 * 0.008);   /* 800px/s 恒速 240ms */
  const base = d.raxSnowPointerSample(st, t, x, 0).speed;
  const spike = step(8, 800);   /* 一拍瞬移 800px */
  assert.ok(spike.speed < base * 1.5, "瞬移不采纳：速度不尖峰（" + spike.speed.toFixed(1) + " < " + (base * 1.5).toFixed(1) + "）");
  let after = null;
  for (let i = 0; i < 20; i++) after = step(8, 800 * 0.008);
  assert.ok(Math.abs(after.speed - base) < base * 0.1, "瞬移后照常恢复：" + after.speed.toFixed(1) + " ≈ " + base.toFixed(1));
  /* dt<4ms：1ms 连发 3 拍不更新速度（与上一次采纳值一致），第 4 拍凑满 4ms 才采纳。
   * 注意 sample 返回复用对象——先存标量再比较，别名会让「之前」的读数跟着变。 */
  const st2 = d.raxSnowPointerCreate();
  let t2 = 0, x2 = 0;
  d.raxSnowPointerSample(st2, 0, 0, 0);
  t2 += 50; x2 += 40 * 50 / 1000;   /* 先用一拍 50ms 落基准（40px/s 慢速） */
  const slow = d.raxSnowPointerSample(st2, t2, x2, 0).speed;
  const burst1 = d.raxSnowPointerSample(st2, t2 + 1, x2 + 5, 0);   /* 1ms 后跳 5px（≈5000px/s） */
  assert.equal(burst1.speed, slow, "dt<4ms 不采纳：速度维持原值");
  const burst2 = d.raxSnowPointerSample(st2, t2 + 2, x2 + 10, 0);
  assert.equal(burst2.speed, slow, "仍不采纳");
  const ok4 = d.raxSnowPointerSample(st2, t2 + 4, x2 + 20, 0);   /* 4ms 内 20px → 5000px/s 真实采纳 */
  assert.ok(ok4.speed > slow, "凑满 ≥4ms 的位移才采纳：" + ok4.speed.toFixed(1) + " > " + slow.toFixed(1));
});

test("档位阈值：慢 0／中 1／快 2／极快 3", () => {
  const d = mk();
  assert.equal(walk(d, 150, 125, 0.5).out.tier, 0, "150px/s → tier 0");
  assert.equal(walk(d, 500, 125, 0.5).out.tier, 1, "500px/s → tier 1");
  assert.equal(walk(d, 1500, 125, 0.5).out.tier, 2, "1500px/s → tier 2");
  assert.equal(walk(d, 3000, 125, 0.5).out.tier, 3, "3000px/s → tier 3");
});

test("档位滞回：阈值附近来回不逐拍翻档（升 900／降 630 双阈值）", () => {
  const d = mk();
  const st = d.raxSnowPointerCreate();
  let t = 0, x = 0;
  const step = (speed) => { t += 16; x += speed * 0.016; return d.raxSnowPointerSample(st, t, x, 0).tier; };
  for (let i = 0; i < 30; i++) step(1000);   /* 先稳到 tier 2 */
  const seq = [];
  for (let i = 0; i < 40; i++) seq.push(step(i % 2 ? 700 : 1100));   /* 瞬时速度横跨 900，均值 ≈900 */
  const flips = seq.filter((v, i) => i && v !== seq[i - 1]).length;
  assert.ok(flips === 0, "滞回：40 拍阈值附近 0 次翻档（实测 " + flips + "）");
  /* 降到 630 以下才降档：820 恒速不降 */
  const seq2 = [];
  for (let i = 0; i < 30; i++) seq2.push(step(820));
  assert.ok(seq2.every((v) => v === 2), "820px/s（>630 降档线）不降档");
  /* 降到 500 恒速：低通滑落穿过 630 后降档一次，之后不抖 */
  const seq3 = [];
  for (let i = 0; i < 60; i++) seq3.push(step(500));
  const flips3 = seq3.filter((v, i) => i && v !== seq3[i - 1]).length;
  assert.ok(flips3 <= 1 && seq3[seq3.length - 1] === 1, "降档一次且稳定：" + flips3 + " 次翻转，末档 " + seq3[seq3.length - 1]);
});

test("分级强度：随速度单调不减、跨档不回退、全部在 [0,1]", () => {
  const d = mk();
  const keys = ["trench", "ridge", "avalanche", "cornice", "powder", "trace"];
  let prev = null;
  const speeds = [50, 300, 700, 1200, 1800, 2300, 2800, 3200];
  for (const s of speeds) {
    const tier = s < 250 ? 0 : s < 900 ? 1 : s < 2200 ? 2 : 3;
    const o = d.raxSnowPointerEffect(tier, s);
    assert.equal(o.tier, tier, "tier 透传");
    for (const k of keys) {
      assert.ok(typeof o[k] === "number" && o[k] >= 0 && o[k] <= 1, k + " 在 [0,1]：" + o[k]);
      if (prev) assert.ok(o[k] >= prev[k] - 1e-9, k + " 单调不减（" + s + "px/s）：" + o[k].toFixed(3) + " ≥ " + prev[k].toFixed(3));
    }
    prev = o;
  }
  assert.ok(prev.trench > 0 && prev.ridge > 0 && prev.avalanche > 0 && prev.cornice > 0, "极快档各通道都激活");
  const slow = d.raxSnowPointerEffect(0, 100);
  assert.ok(slow.trench === 0 && slow.ridge === 0 && slow.avalanche === 0 && slow.cornice === 0, "慢速只有粉雪与痕迹");
  assert.ok(slow.trace > 0 && slow.powder > 0, "慢速有 trace/powder");
});

test("极快封顶：speed 超过 3200 后强度不再增长", () => {
  const d = mk();
  const keys = ["trench", "ridge", "avalanche", "cornice", "powder", "trace"];
  const a = d.raxSnowPointerEffect(3, 3200), b = d.raxSnowPointerEffect(3, 9000);
  for (const k of keys) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, k + " 封顶：" + a[k].toFixed(3) + "==" + b[k].toFixed(3));
});

test("离开后不残留：>120ms 无采样后不沿用旧速度（按空窗位移折算）、档位归 0；采样与效果返回复用对象（热路径零分配）", () => {
  const d = mk();
  const w = walk(d, 1500, 125, 0.4);
  assert.ok(w.out.speed > 1000, "先有速度：" + w.out.speed.toFixed(1));
  const gap = d.raxSnowPointerSample(w.st, w.t + 200, w.x + 5, 0);
  /* SnowFX 5.2 R2（整合修订）：空窗后不沿用空窗前的速度——按空窗的位移／时间重算（5px／200ms＝25px/s，微风），
   * 与既有的 F12 契约一致（停顿后轻挪一下照出一拍弱风，tests/theme-snowfx-41-input-audio「宿主控件上的移动也出风」）。 */
  assert.ok(gap.speed < 50 && gap.speed > 20, "200ms 空窗后不残留空窗前的速度，按空窗位移折算：" + gap.speed);
  assert.equal(gap.tier, 0, "档位同步归 0");
  assert.equal(d.raxSnowPointerSample(w.st, w.t + 216, w.x + 10, 0), gap, "sample 返回同一复用对象");
  assert.equal(d.raxSnowPointerSample(w.st, w.t + 232, w.x + 15, 0), gap, "复用对象稳定");
  const e1 = d.raxSnowPointerEffect(2, 1200), e2 = d.raxSnowPointerEffect(0, 50);
  assert.equal(e1, e2, "effect 返回同一复用对象");
  const fields = ["tier", "trench", "ridge", "avalanche", "cornice", "powder", "trace"];
  for (const f of fields) assert.ok(f in e1, "效果字段齐备：" + f);
});
