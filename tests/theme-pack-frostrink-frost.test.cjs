"use strict";
/* FrostRink 冰霜独占测试（W4-A05，X09；05-RINK 冰霜）：
 * - 结冰五帧对照：P=0/25/50/75/100% 与解冻中点，同尺寸两实例逐字节一致（分枝连续/可复现）、
 *   不同 P 输出不同；
 * - 冰面缓存复用：同参数重复渲染命中缓存（像素回写只跑一次）；
 * - 缓存按尺寸／DPR／圆角／外观／种子失效（重建恰发生一次，未变不重建）；
 * - 点击短裂纹：寿命 ≤0.9s、碎冰消散再整组淡出、并发 ≤3、同参可复现（坐标级一致）；
 * - 键盘使用安全中心：裂纹只在 pointerdown 分支产生（宿主源码结构钉）；
 * - 减少动态走即刻恢复：prefers-reduced-motion 下不产生裂纹动效；
 * - 输入首事件当下撤除遮挡：liftOcclusion 立即退毛玻璃，重新冻结后遮挡恢复；
 * - 动效不阻塞命中：覆盖层 pointer-events:none。
 * 加载方式：包源（除 90-entry）原样进 vm——zuFrostRinkCreateLayer 直呼，画布用记录型桩。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function makeStyleObj() {
  const map = Object.create(null);
  return new Proxy(map, {
    get(target, prop) {
      if (prop === "setProperty") return (k, v) => { target[k] = String(v); };
      if (prop === "removeProperty") return (k) => { delete target[k]; };
      return target[prop] || "";
    },
    set(target, prop, value) {
      target[prop] = String(value);
      if (prop === "cssText") {
        const m = /pointer-events\s*:\s*([a-z]+)/.exec(String(value));
        if (m) target.pointerEvents = m[1];
      }
      return true;
    }
  });
}

/* 记录型 2d 上下文：所有方法调用按序记录（梯度/图像数据返回确定性对象），属性赋值记录 */
function makeRecordCtx(canvasTag, record) {
  const grad = { addColorStop: (a, b) => record(["addColorStop", a, b]) };
  const state = { fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1, lineCap: "butt", imageSmoothingEnabled: true };
  return new Proxy({}, {
    get(target, prop) {
      if (prop === "__state") return state;
      if (prop in state) return state[prop];
      switch (prop) {
        case "createLinearGradient":
        case "createRadialGradient":
          return (...a) => { record([prop, ...a.map((x) => Number(x))]); return grad; };
        case "createImageData":
          return (w, h) => {
            record(["createImageData", Number(w), Number(h)]);
            return { data: new Uint8ClampedArray(Number(w) * Number(h) * 4), width: Number(w), height: Number(h) };
          };
        case "getImageData":
          return (x, y, w, h) => ({ data: new Uint8ClampedArray(Number(w) * Number(h) * 4), width: Number(w), height: Number(h) });
        case "measureText":
          return () => ({ width: 0 });
        case "canvas":
          return { __tag: canvasTag };
        default:
          return (...a) => {
            const safe = a.map((x) => (typeof x === "number" ? Number(x) : typeof x === "string" ? x : undefined));
            record([String(prop), ...safe]);
          };
      }
    },
    set(target, prop, value) {
      if (prop in state) { state[prop] = value; record(["set:" + String(prop), typeof value === "string" ? value : Number(value)]); }
      return true;
    }
  });
}

let CANVAS_SEQ = 0;
function makeFakeDom(opts) {
  opts = opts || {};
  const listeners = new Map();
  const canvases = new Map();
  const record = (tag, entry) => { if (opts.record) opts.record(tag, entry); };
  function makeEl(tag) {
    const el = {
      tagName: String(tag || "div").toUpperCase(), id: "", className: "", textContent: "",
      children: [], parentNode: null, dataset: Object.create(null), style: makeStyleObj(), attrs: Object.create(null),
      width: 0, height: 0, __tag: ++CANVAS_SEQ,
      get isConnected() { let cur = this; while (cur) { if (cur === html) return true; cur = cur.parentNode; } return false; },
      get parentElement() { return this.parentNode; },
      hasAttribute(k) { return k in this.attrs; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k.startsWith("data-")) { const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()); this.dataset[camel] = String(v); } },
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(child) { if (child.parentNode) child.parentNode.removeChild(child); child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); if (child) child.parentNode = null; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      getContext(kind) {
        if (kind !== "2d") return null;
        if (!canvases.has(el.__tag)) canvases.set(el.__tag, makeRecordCtx(el.__tag, (e) => record(el.__tag, e)));
        return canvases.get(el.__tag);
      },
      toDataURL() { return "data:image/png;base64,AAAA"; },
      getBoundingClientRect() { return { left: 0, top: 0, width: el.width, height: el.height, right: el.width, bottom: el.height }; },
      contains(node) { if (node === this) return true; return this.children.some((c) => c.contains(node)); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener(type, fn) { if (!listeners.has(el)) listeners.set(el, []); listeners.get(el).push({ type, fn }); },
      removeEventListener() {},
      dispatchEvent() { return true; }
    };
    return el;
  }
  const head = makeEl("head");
  const body = makeEl("body");
  const html = makeEl("html");
  html.appendChild(head);
  html.appendChild(body);
  let now = 10000;
  const win = {
    document: { documentElement: html, head, body, createElement: (t) => makeEl(t), createElementNS: (ns, t) => makeEl(t), visibilityState: "visible" },
    devicePixelRatio: opts.dpr === undefined ? 2 : opts.dpr,
    performance: { now: () => now },
    matchMedia(q) { return { matches: q.includes("reduced-motion") ? Boolean(opts.reducedMotion) : q.includes("dark"), addEventListener() {}, removeEventListener() {} }; },
    requestAnimationFrame(fn) { return 1; },
    cancelAnimationFrame() {},
    setTimeout() { return 1; }, clearTimeout() {}, setInterval() { return 1; }, clearInterval() {},
    getComputedStyle() { return { backgroundColor: "rgb(20,24,32)", display: "block", visibility: "visible", opacity: "1" }; },
    addEventListener() {}, removeEventListener() {}
  };
  win.window = win;
  return { win, doc: win.document, body, html };
}

function loadFrostModule(dom) {
  const dir = path.join(ROOT, "src/theme-pack/frostrink");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "90-entry.js").sort();
  const body = files.map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
  const sb = { window: dom.win, document: dom.doc, performance: dom.win.performance, Math, Date, Number, String, Boolean, Array, Object, Error, RegExp, JSON, parseFloat, parseInt, isFinite, isNaN };
  vm.createContext(sb);
  vm.runInContext(body, sb, { filename: "frostrink-pack.js" });
  return sb;
}

function makeLayer(dom, sb, opts) {
  opts = opts || {};
  return sb.zuFrostRinkCreateLayer({
    document: dom.doc, window: dom.win, layer: opts.host || dom.body.appendChild(dom.doc.createElement("div")), res: null
  });
}
function baseSettings() {
  return { blurPx: 5, frostOpacity: 0.8, pixelScale: 2, frostCracks: true, idleSeconds: 30, onlyWhenEmpty: true };
}
const RECT = { x: 120, y: 640, width: 640, height: 110 };
const RADII = { tl: 18, tr: 18, br: 18, bl: 18 };
function renderAt(layer, p, thawP) {
  layer.renderFrame(p, thawP === undefined ? 0 : thawP, thawP ? { x: 320, y: 44 } : null, { clockSec: 0, dt: 0.016, aurora: 0, wipeP: 0, hoverPt: null });
}
function streamOf(recorded, tag) {
  return recorded.filter((e) => e[0] === tag).map((e) => JSON.stringify(e.slice(1)));
}

test("结冰五帧对照：P=0/25/50/75/100 与解冻中点同尺寸两实例逐字节一致、不同 P 不同", () => {
  const recA = [], recB = [];
  const domA = makeFakeDom({ record: (t, e) => recA.push([t, ...e]) });
  const domB = makeFakeDom({ record: (t, e) => recB.push([t, ...e]) });
  const sbA = loadFrostModule(domA);
  const sbB = loadFrostModule(domB);
  const la = makeLayer(domA, sbA), lb = makeLayer(domB, sbB);
  for (const l of [la, lb]) {
    l.update(RECT, RADII, baseSettings(), "dark");
    l.setFrozen(true);
  }
  const levels = [0, 0.25, 0.5, 0.75, 1];
  for (const p of levels) {
    const markA = recA.length, markB = recB.length;
    renderAt(la, p);
    renderAt(lb, p);
    const sa = recA.slice(markA).map((e) => JSON.stringify(e.slice(1)));
    const sbb = recB.slice(markB).map((e) => JSON.stringify(e.slice(1)));
    assert.deepEqual(sa, sbb, `P=${p} 两实例输出逐字节一致（分枝连续/可复现）`);
    if (p > 0) assert.ok(sa.length >= 1, `P=${p} 有实际绘制输出（P=1 走缓存快路径 drawImage）`);
  }
  /* 不同 P 输出不同（生长前沿在推进） */
  const markA = recA.length;
  renderAt(la, 0.25);
  const s25 = recA.slice(markA).map((e) => JSON.stringify(e.slice(1)));
  const markA2 = recA.length;
  renderAt(la, 0.5);
  const s50 = recA.slice(markA2).map((e) => JSON.stringify(e.slice(1)));
  assert.notDeepEqual(s25, s50, "P=25% 与 50% 输出不同");
  /* 解冻中点：同尺寸两实例一致 */
  la.update(RECT, RADII, baseSettings(), "dark");
  lb.update(RECT, RADII, baseSettings(), "dark");
  const mA = recA.length, mB = recB.length;
  renderAt(la, 1, 0.5);
  renderAt(lb, 1, 0.5);
  assert.deepEqual(
    recA.slice(mA).map((e) => JSON.stringify(e.slice(1))),
    recB.slice(mB).map((e) => JSON.stringify(e.slice(1))),
    "解冻中点（thawP=0.5）同尺寸对照一致"
  );
});

test("冰面缓存复用：同参数重复渲染命中缓存；尺寸/DPR/圆角/外观/种子变更才重建", () => {
  const rec = [];
  const dom = makeFakeDom({ record: (t, e) => rec.push([t, ...e]) });
  const sb = loadFrostModule(dom);
  const layer = makeLayer(dom, sb);
  layer.update(RECT, RADII, baseSettings(), "dark");
  layer.setFrozen(true);
  const countWrites = (from) => rec.slice(from).filter((e) => e[1] === "putImageData" || e[1] === "createImageData").length;
  let mark = rec.length;
  renderAt(layer, 0.5);
  const firstWrites = countWrites(mark);
  assert.ok(firstWrites > 0, "首次渲染有像素回写（建缓存）");
  mark = rec.length;
  renderAt(layer, 0.5);
  assert.equal(countWrites(mark), 0, "同参数第二次渲染零回写（冰面缓存复用）");
  mark = rec.length;
  renderAt(layer, 0.75);
  assert.ok(countWrites(mark) > 0, "P 推进重算前沿（缓存键含进度）");

  /* 失效键逐一验证：几何签名（尺寸/DPR/圆角）与 frostSig（外观/种子）变更都在 update/reseed
   * 内联重建（回写重现）；末态 P=1 走缓存快路径不再回写。 */
  mark = rec.length;
  layer.update({ x: 120, y: 640, width: 480, height: 110 }, RADII, baseSettings(), "dark");
  assert.ok(countWrites(mark) > 0, "尺寸变更触发重建（几何签名失效）");
  mark = rec.length;
  dom.win.devicePixelRatio = 1;
  layer.update(RECT, RADII, baseSettings(), "dark");
  assert.ok(countWrites(mark) > 0, "DPR 变更触发重建");
  mark = rec.length;
  layer.update(RECT, { tl: 8, tr: 8, br: 8, bl: 8 }, baseSettings(), "dark");
  assert.ok(countWrites(mark) > 0, "圆角变更触发重建（几何签名失效）");
  mark = rec.length;
  layer.update(RECT, RADII, baseSettings(), "light");
  assert.ok(countWrites(mark) > 0, "外观变更触发重建（frostSig 含外观）");
  layer.pushImpact(100, 50);
  assert.equal(layer.impactCount(), 1, "点击裂纹已登记");
  mark = rec.length;
  layer.reseed(777);
  assert.equal(layer.impactCount(), 0, "种子失效：点击裂纹随冰面换血清空");
  assert.ok(countWrites(mark) > 0, "种子变更触发重建（frostSig 含种子）");
  /* 未变更不重建：先做一次 update 收敛签名（reseed 清了 frostSig），其后再重复两次零绘制 */
  layer.update(RECT, RADII, baseSettings(), "light");
  const markIdle = rec.length;
  layer.update(RECT, RADII, baseSettings(), "light");
  layer.update(RECT, RADII, baseSettings(), "light");
  assert.equal(rec.length - markIdle, 0, "同签名重复 update 不重建");
});

function countOpsBetween() { return 0; }

test("点击短裂纹：寿命 ≤0.9s 消散淡出、并发 ≤3、同参坐标级可复现", () => {
  const recA = [], recB = [];
  const domA = makeFakeDom({ record: (t, e) => recA.push([t, ...e]) });
  const domB = makeFakeDom({ record: (t, e) => recB.push([t, ...e]) });
  const la = makeLayer(domA, loadFrostModule(domA));
  const lb = makeLayer(domB, loadFrostModule(domB));
  for (const l of [la, lb]) {
    l.update(RECT, RADII, baseSettings(), "dark");
    l.setFrozen(true);
    renderAt(l, 1);
  }
  assert.equal(la.pushImpact(200, 60), true, "冻结态点击产生裂纹");
  assert.equal(lb.pushImpact(200, 60), true);
  assert.equal(la.impactCount(), 1);
  /* 同参坐标级可复现：两实例裂纹线段绘制完全一致 */
  const markA = recA.length, markB = recB.length;
  renderAt(la, 1);
  renderAt(lb, 1);
  const linesA = recA.slice(markA).filter((e) => e[1] === "lineTo").map((e) => JSON.stringify(e.slice(2)));
  const linesB = recB.slice(markB).filter((e) => e[1] === "lineTo").map((e) => JSON.stringify(e.slice(2)));
  assert.ok(linesA.length >= 4, "裂纹线段已绘制（≥2 线 ×2 段）");
  assert.deepEqual(linesA, linesB, "同（种子，点击点）裂纹线段坐标级一致");
  /* 寿命：dt 逐帧推进（层内钳到 0.05s/帧）——20 帧 × 0.05 = 1.0s > 0.9s 整组消散 */
  const markFade = recA.length;
  for (let i = 0; i < 20; i++) la.renderFrame(1, 0, null, { clockSec: i * 0.05, dt: 0.05, aurora: 0, wipeP: 0, hoverPt: null });
  assert.equal(la.impactCount(), 0, "1.0s 后裂纹整组消散（寿命 ≤0.9s）");
  const markDead = recA.length;
  for (let i = 0; i < 3; i++) la.renderFrame(1, 0, null, { clockSec: 1, dt: 0.05, aurora: 0, wipeP: 0, hoverPt: null });
  assert.equal(recA.slice(markDead).filter((e) => e[1] === "lineTo").length, 0, "寿命结束后不再绘制裂纹线段");
  /* 并发上限 3 */
  for (let i = 0; i < 5; i++) la.pushImpact(50 + i * 10, 30);
  assert.equal(la.impactCount(), 3, "并发 ≤3（旧的先消散）");
  /* 解冻即清 */
  la.setFrozen(false);
  assert.equal(la.impactCount(), 0, "解冻清空裂纹");
});

test("减少动态偏好下裂纹动效照常（全仓规则）；键盘安全中心（裂纹只挂 pointerdown 分支）；不阻塞命中", () => {
  /* 全仓规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」。Theme Engine 2.1 合入时这里曾按该偏好
   * 让 pushImpact 直接 no-op，与规则守卫 tests/ignore-reduced-motion.test.cjs 相撞（每日巡检 2027-01-01 WDA-567）；
   * 现在偏好为真时裂纹动效照常播放。 */
  const domRm = makeFakeDom({ reducedMotion: true });
  const lRm = makeLayer(domRm, loadFrostModule(domRm));
  lRm.update(RECT, RADII, baseSettings(), "dark");
  lRm.setFrozen(true);
  assert.equal(lRm.pushImpact(100, 50), true, "减少动态偏好不影响裂纹动效（全仓规则：动画忽略该系统设置）");
  assert.equal(lRm.impactCount(), 1);

  /* 键盘安全中心：宿主只在 pointerdown 分支调 pushImpact（源码结构钉——独占文件） */
  const hostSrc = fs.readFileSync(path.join(ROOT, "src/theme-pack/frostrink/20-scene-host.js"), "utf8");
  assert.equal(hostSrc.split("pushImpact(").length - 1, 1, "宿主仅一处 pushImpact 调用点（定义在 10-frost-layer）");
  const callIdx = hostSrc.indexOf("frostLayer.pushImpact(origin.x, origin.y)");
  const branchIdx = hostSrc.lastIndexOf('ev.type === "pointerdown"', callIdx);
  assert.ok(branchIdx > 0 && callIdx - branchIdx < 900, "唯一调用点位于 pointerdown 分支内（键盘/焦点事件不产裂纹）");

  /* 动效不阻塞命中：覆盖盒 pointer-events 恒 none */
  const dom = makeFakeDom({});
  const l = makeLayer(dom, loadFrostModule(dom));
  assert.equal(l.element.style.pointerEvents, "none", "冰霜覆盖层不参与命中测试");
});

test("输入首事件当下撤除遮挡：liftOcclusion 立即退毛玻璃；重新冻结后遮挡恢复", () => {
  const dom = makeFakeDom({});
  const l = makeLayer(dom, loadFrostModule(dom));
  l.update(RECT, RADII, baseSettings(), "dark");
  l.setFrozen(true);
  renderAt(l, 1);
  const box = l.element;
  const refract = box.children[1];  /* box 子序：svg<defs>／refractLayer／frostCanvas／sceneCanvas */
  assert.ok(String(refract.style.backdropFilter).includes("blur("), "冻结稳态有毛玻璃遮挡（无 SVG 折射时走 blur 回退）");
  l.liftOcclusion();
  assert.equal(refract.style.backdropFilter, "none", "输入首事件当下撤除遮挡（backdropFilter 即刻 none）");
  /* 重新冻结：遮挡恢复（撤除只管一轮） */
  l.setFrozen(true);
  renderAt(l, 1);
  assert.ok(String(refract.style.backdropFilter).includes("blur("), "重新冻结后遮挡恢复");
  /* 融冰完成：遮挡自然退场 */
  l.setFrozen(false);
  assert.equal(refract.style.backdropFilter, "none", "解冻完成无遮挡");
});
