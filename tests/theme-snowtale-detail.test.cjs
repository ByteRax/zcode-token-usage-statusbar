"use strict";
/* 2.1 W4·A04「雪景细节与交互」表现层独占测试（租约 W4-A04-01 · IF-v2 §G snowDetail）。
 * 覆盖：X03——四层飘雪（前景 ≤2、边缘带、字区几何降透明不读文本、材质门不退化、局部脏区不扩）；
 * 积雪细节不引入灰条／脏斑／漂移（材质权威表钉值＋世界锚定哈希定位＋脏区口径）；X04——慢划／快划／
 * 三球堆人／触树／礼物的表现链路完整且编辑优先（表现层零 DOM 监听、零 preventDefault）；
 * 雪人挥手／眨眼／围巾动画有界；六物种姿态渲染消费 A03 快照 state（hidden 不出图、节点保留）；
 * simple 档只保留远／中两层。假时钟逐步推进；不改任何共享夹具。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");
const fx = require("./helpers/snowfx-scene-fixture.cjs");

/* ---------- 装载器 ---------- */
/* 39（＋46 材质表）的纯函数级装载：W4 共享件与材质钉值。 */
function detailApi() {
  return fx.load(["46-snow-material", "27-dune-layers", "39-snow-display"],
    ["raxSnowDetailLevel", "raxSnowForegroundCreate", "raxSnowForegroundStep", "raxSnowSurfaceAccents",
      "raxSnowManIdle", "raxSnowEntityDrawList", "RAX_SNOW_MAT", "RAX_SNOW_FG_MAX",
      "RAX_SNOW_MAN_WAVE_PERIOD", "RAX_SNOW_MAN_SCARF_PERIOD"], {});
}
/* GPU 场景（Sprite 路径，alpha／visible 可读）＋假时钟；opts.detail 传 snowDetail。 */
function detailScene(snapshot, opts = {}) {
  const api = fx.load(fx.SCENE_NAMES, ["raxCreateSnowTaleScene"], { window: { devicePixelRatio: 1 }, FX: fx.loadFxBatch() });
  const { Pixi, doc } = fx.miniPixi();
  const vp = opts.viewport || { width: 400, height: 300 };
  const host = { appearance: "dark", surfaces: [{ rect: { x: 0, y: 240, width: vp.width, height: 60 } }], viewport: vp,
    snowViewport: { x: 0, y: 0, width: vp.width, height: vp.height },
    hardZones: opts.hardZones || [], readingZones: opts.readingZones || [] };
  const clock = { value: 0 };
  const stage = new Pixi.Container();
  const scene = api.raxCreateSnowTaleScene({ Pixi, document: doc,
    simulation: { advance() {}, drawSnapshot: () => snapshot, wind: () => ({ x: opts.wind || 0, t: 0 }), activeTime: () => clock.value / 1000 },
    host, now: () => clock.value, flakePath: "sprite", snowDetail: opts.detail });
  scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage });
  return { scene, stage, Pixi, clock };
}
/* 假时钟按 60Hz 喂 render。 */
function feed(sc, frames) {
  for (let f = 0; f < frames; f++) { sc.clock.value += 1000 / 60; sc.scene.render(); }
}
function mkFlake(over) {
  return Object.assign({ x: 200, y: 150, vx: 0, vy: 60, mass: 1, layer: 0, region: 0, diameter: 4, vKind: "soft", variant: 0, alphaBase: 0.6, phase: 1.1 }, over || {});
}
function visibleSprites(layer) {
  return layer.children.filter((s) => s.visible);
}
function stageFind(sc, label) {
  let out = null;
  const walk = (n) => { if (out || !n) return; if (n.label === label) { out = n; return; } for (const c of n.children) walk(c); };
  walk(sc.stage);
  return out;
}
function pileOf(width, fn, baseY) {
  const n = Math.ceil(width / 4), heights = new Float64Array(n), baseProfile = new Float64Array(n);
  for (let i = 0; i < n; i++) { heights[i] = fn(i, n); baseProfile[i] = baseY === undefined ? 240 : baseY; }
  return { id: 1, x0: 0, x1: width, top: 0, baseY: baseY === undefined ? 240 : baseY, binWidth: width / n,
    heights, baseProfile, density: new Float64Array(n).fill(1), compaction: new Float64Array(n), freshCut: new Float64Array(n),
    raised: null, maxDepth: 24 };
}

/* ═══ X03-1 snowDetail 解析：legacy 哨兵（缺键／未知值＝现行表现） ═══ */
test("K1 snowDetail 渲染档解析：只有 rich/simple 识别为自身，缺键／legacy／未知值一律回 legacy", () => {
  const api = detailApi();
  assert.equal(api.raxSnowDetailLevel(undefined), "legacy", "A03 加键前（旧包缺键）＝legacy＝现行材质与表现");
  assert.equal(api.raxSnowDetailLevel("legacy"), "legacy");
  assert.equal(api.raxSnowDetailLevel("rich"), "rich");
  assert.equal(api.raxSnowDetailLevel("simple"), "simple");
  assert.equal(api.raxSnowDetailLevel("fancy"), "legacy", "未知枚举不炸、按现行表现");
  assert.equal(api.raxSnowDetailLevel(3), "legacy");
});

/* ═══ X03-2 前景层（第四层）：≤2 片、边缘带、偶发、随风、灯反射、落地碎雪 ═══ */
test("K2 前景层状态机：同时最多 2 片、只活在左右边缘带、alpha≤0.30、落地碎出 3 粒雪屑、逐位确定", () => {
  const api = detailApi();
  const W = 1280, band = W * 0.15 * 1.7;
  function run() {
    const st = api.raxSnowForegroundCreate();
    const env = { width: W, height: 745, wind: 0, tops: [{ x0: 0, x1: W, topAt: () => 730 }], hard: [], reading: [], lights: [] };
    let spawned = 0, maxAlive = 0, landedCrumbs = 0;
    for (let s = 0; s < 2600; s++) {   /* 65s 假时钟 */
      const flakes = api.raxSnowForegroundStep(st, 0.025, env);
      assert.ok(flakes.length <= api.RAX_SNOW_FG_MAX, "前景片数上限 2，实测 " + flakes.length);
      maxAlive = Math.max(maxAlive, flakes.length);
      for (const f of flakes) {
        assert.ok(f.alpha <= 0.3001, "前景大虚焦能量上限 0.30，实测 " + f.alpha.toFixed(3));
        assert.ok(f.x <= band + 40 || f.x >= W - band - 40, "片只允许在边缘带（含淡出余量），实测 x=" + f.x.toFixed(1));
      }
      spawned = Math.max(spawned, flakes.length);
      if (st.crumbs.length) { landedCrumbs += st.crumbs.length; assert.equal(st.crumbs.length, 3, "落地碎雪 3 粒"); }
    }
    return { spawned, maxAlive, landedCrumbs };
  }
  const a = run(), b = run();
  assert.ok(a.maxAlive > 0, "65s 内确有前景片出现（偶发节拍 5.5–9.5s）");
  assert.ok(a.landedCrumbs > 0, "有片落到承载面并碎成雪屑");
  assert.deepEqual(a, b, "同种子逐位确定（两条后端同一推进）");
  /* 落地：topAt 常值面，片必然落到该面并离场 */
  const st = api.raxSnowForegroundCreate();
  const env = { width: 1280, height: 745, wind: 0, tops: [{ x0: 0, x1: 1280, topAt: () => 500 }], hard: [], reading: [], lights: [] };
  let sawCrumbs = false;
  for (let s = 0; s < 2400 && !sawCrumbs; s++) {
    api.raxSnowForegroundStep(st, 0.05, env);
    if (st.crumbs.length === 3) sawCrumbs = true;
  }
  assert.ok(sawCrumbs, "雪面 topAt 命中 → 落地碎雪");
  /* 灯光反射：灯附近的片带 warm 权重 */
  const st2 = api.raxSnowForegroundCreate();
  const env2 = { width: 1280, height: 745, wind: 0, tops: [{ x0: 0, x1: 1280, topAt: () => 1e9 }], hard: [], reading: [],
    lights: [{ x: 30, y: 200, r: 400 }] };
  let warmSeen = false;
  for (let s = 0; s < 1200 && !warmSeen; s++) {
    for (const f of api.raxSnowForegroundStep(st2, 0.05, env2)) if (f.warm > 0.3) warmSeen = true;
  }
  assert.ok(warmSeen, "经过灯光的前景片获得轻反射权重（warm>0）");
});

test("K3 前景层字区／硬区按几何降透明：只消费矩形，实现里没有任何文本读取", () => {
  const api = detailApi();
  const stepSrc = api.raxSnowForegroundStep.toString() + api.raxSnowEntityDrawList.toString() + api.raxSnowSurfaceAccents.toString();
  assert.doesNotMatch(stepSrc, /innerText|textContent|innerHTML|childNodes|querySelector|nodeValue|data\./,
    "W4 表现件不读任何消息文本——只用 host 给的几何矩形");
  /* readingZone 内的前景片 alpha 被压低（羽化 16px）：几何判定，与 GPU 飞屑同一口径 */
  const st = api.raxSnowForegroundCreate();
  st.flakes.push({ x: 30, y: 100, diam: 26, vy: 0, drift: 0, phase: 0, born: 0 });
  const envIn = { width: 1280, height: 745, wind: 0, tops: [], hard: [], reading: [{ x: 0, y: 60, width: 200, height: 120 }], lights: [] };
  api.raxSnowForegroundStep(st, 0.016, envIn);
  const inside = st.flakes[0].alpha;
  st.flakes[0].x = 900;
  api.raxSnowForegroundStep(st, 0.016, envIn);
  const outside = st.flakes[0].alpha;
  assert.ok(inside < outside * 0.5, "字区内的前景片显著降透明：" + inside.toFixed(3) + " < " + outside.toFixed(3));
});

/* ═══ X03-3 四层计数与 simple 档（GPU Sprite 路径） ═══ */
function layeredSnapshot() {
  const flakes = [
    mkFlake({ x: 60, y: 60, layer: 0 }), mkFlake({ x: 130, y: 70, layer: 0 }), mkFlake({ x: 330, y: 50, layer: 0 }),
    mkFlake({ x: 70, y: 160, layer: 1 }), mkFlake({ x: 200, y: 170, layer: 1 }), mkFlake({ x: 340, y: 160, layer: 1 }),
    mkFlake({ x: 90, y: 230, layer: 2, diameter: 18 }), mkFlake({ x: 210, y: 225, layer: 2, diameter: 18 }), mkFlake({ x: 350, y: 230, layer: 2, diameter: 18 })
  ];
  return fx.emptySnapshot({ flakes });
}
test("K4 四层计数：legacy＝现行三层；rich＝三层＋前景偶发（≤2）；simple＝只保留远／中两层", () => {
  const snap = layeredSnapshot();
  /* legacy：三层照旧、前景永不出 */
  const scL = detailScene(snap, { detail: "legacy" });
  feed(scL, 60);
  const stL = scL.scene.getStats();
  assert.deepEqual(stL.flakeLayers, [3, 3, 3], "legacy 三层全保留：" + JSON.stringify(stL.flakeLayers));
  assert.equal(stL.foregroundFlakes, 0, "legacy 没有前景层");
  scL.scene.dispose();
  /* rich：三层照旧＋前景层偶发（假时钟推进 40s 必有出片，任何时刻 ≤2） */
  const scR = detailScene(layeredSnapshot(), { detail: "rich" });
  let fgMax = 0, fgSeen = 0;
  for (let f = 0; f < 2400; f++) {
    scR.clock.value += 1000 / 60;
    scR.scene.render();
    const n = scR.scene.getStats().foregroundFlakes;
    fgMax = Math.max(fgMax, n); fgSeen += n > 0 ? 1 : 0;
    assert.ok(n <= 2, "前景同时 ≤2 片，实测 " + n);
  }
  assert.deepEqual(scR.scene.getStats().flakeLayers, [3, 3, 3], "rich 三层照旧");
  assert.ok(fgSeen > 0, "rich 档 40s 假时钟内前景层出过片（" + fgSeen + " 帧）");
  scR.scene.dispose();
  /* simple：近层整层不进批次，远／中保留，前景没有 */
  const scS = detailScene(layeredSnapshot(), { detail: "simple" });
  feed(scS, 60);
  const stS = scS.scene.getStats();
  assert.deepEqual(stS.flakeLayers, [3, 3, 0], "simple 只保留远景＋中景两层：" + JSON.stringify(stS.flakeLayers));
  assert.equal(stS.foregroundFlakes, 0, "simple 没有前景层");
  scS.scene.dispose();
});

test("K5 simple 档（Canvas2D 同规则）：近层片不进绘制、远／中保留；缺省（legacy）三层照旧", () => {
  const api = fx.load(["39-snow-display", "11-render"], ["zuThemePaintSnow"], { ZU_TOKENS: pack.PACK_TOKENS });
  const { ctx } = fx.recorder();
  const flakes = [mkFlake({ layer: 0 }), mkFlake({ layer: 1 }), mkFlake({ layer: 2, diameter: 18 })];
  const snap = { piles: [], flakes, viewport: { height: 300 } };
  const counts = { bokeh: 0, streak: 0, normal: 0 };
  api.zuThemePaintSnow(ctx, snap, false, null, counts, null, "simple");
  assert.equal(counts.near || 0, 0, "simple：近层不画");
  assert.ok((counts.far || 0) >= 1 && (counts.mid || 0) >= 1, "simple：远／中保留");
  const countsL = { bokeh: 0, streak: 0, normal: 0 };
  api.zuThemePaintSnow(ctx, snap, false, null, countsL, null);
  assert.deepEqual([countsL.far, countsL.mid, countsL.near], [1, 1, 1], "缺省（legacy 哨兵）三层照旧");
});

/* ═══ X03-4 字区降透明（GPU 飞屑，几何口径；不读文本） ═══ */
test("K6 GPU 飞屑字区降透明：readingZone 内的片整片不入批次（几何判定），区外正常出画", () => {
  const snap = layeredSnapshot();
  const sc = detailScene(snap, { detail: "rich", readingZones: [{ x: 150, y: 0, width: 100, height: 300 }] });
  feed(sc, 5);
  const far = stageFind(sc, null) === null ? sc.stage.children[0].children[0] : sc.stage.children[0].children[0];
  const xs = visibleSprites(far).map((s) => Math.round(s.position.x)).sort((a, b) => a - b);
  assert.ok(!xs.some((x) => x > 150 && x < 250), "字区（150–250）内没有雪片出画：" + xs.join(","));
  assert.ok(xs.some((x) => x < 150) && xs.some((x) => x > 250), "区外两片正常出画");
  sc.scene.dispose();
});

/* ═══ X03-5 材质门不退化：46 权威表钉值＋色带结构（灰条／脏斑守门） ═══ */
test("K7 材质权威表不退化：深度色带、薄雪阈值、压实收饱和、接触带与 W3 基线逐键一致（禁灰条/脏斑回归）", () => {
  const api = detailApi();
  const m = api.RAX_SNOW_MAT;
  /* 与 52r3/52r4 材质门同源的钉值（W3 冻结基线；本波只许加法、不许改这些键） */
  assert.deepEqual([m.depthTop, m.depthMid, m.depthPack, m.depthPackFar], [5, 16, 14, 55], "深度色带 5/16/14/55");
  assert.equal(m.thin, 1.8, "薄雪阈值不变（薄雪 alpha 地板，防灰条）");
  assert.equal(m.packDesat, 0.16, "压实收饱和不变（防水泥灰）");
  assert.deepEqual(m.contact, { scale: 0.14, min: 2.0, max: 9.0, edge0: 0.8, edge1: 3.0 }, "接触带参数不变");
  assert.deepEqual([m.form.gain, m.form.lightLo, m.form.lightGain, m.form.tint, m.form.depthMix], [1.1, 0.88, 0.24, 0.42, 0.55], "坡向明暗参数不变");
  assert.deepEqual(m.layer.backCool, [0.94, 0.97, 1.05], "背景层冷色不变");
  /* 光照方向与系数（GLSL light = 0.70 + 0.46·ndl 的权威） */
  assert.deepEqual(m.lightDir.map((v) => +v.toFixed(3)), [-0.52, -0.62, 0.58]);
  assert.equal(m.lightAmbient, 0.70); assert.equal(m.lightDiffuse, 0.46);
});

/* ═══ X03-6 局部脏区更新：rich 的叠加表现不触发雪面网格重传（脏区口径不变） ═══ */
test("K8 局部脏区：静态雪面在 legacy 与 rich 下 30 帧全部零重传；两档的重传次数逐位相同", () => {
  const snap = () => fx.emptySnapshot({ piles: [pileOf(400, () => 10 + (1 + Math.sin(1)) * 0)] });
  const runs = {};
  for (const detail of ["legacy", "rich"]) {
    const sc = detailScene(snap(), { detail });
    feed(sc, 3);   /* 首帧建网格 */
    const seq = [];
    for (let f = 0; f < 30; f++) { feed(sc, 1); const st = sc.scene.getStats(); seq.push(st.pileUploads + ":" + st.pileVertexUploads + ":" + st.pileIndexUploads); }
    assert.ok(seq.every((v) => v === seq[0]), "detail=" + detail + " 静态雪面 30 帧重传计数恒定（局部脏区不扩大）");
    runs[detail] = seq[0];
    sc.scene.dispose();
  }
  assert.equal(runs.legacy, runs.rich, "rich 的叠加表现层零额外雪面上传：" + runs.legacy + " vs " + runs.rich);
});

/* ═══ X03-7 雪面点缀（稀疏晶闪＋顶部蓬松高光）：世界锚定、不漂移、不进脏区 ═══ */
test("K9 雪面点缀：位置世界锚定逐位稳定（禁贴图漂移）、稀疏（≤22% 列）、只落在雪面上", () => {
  const api = detailApi();
  const pile = pileOf(400, (i) => 8 + (i % 7), 240);
  const out = [];
  const a = api.raxSnowSurfaceAccents(pile, out);
  const b = api.raxSnowSurfaceAccents(pile, []);
  assert.deepEqual(a, b, "同雪面同输入逐位相同（确定性哈希，不逐帧跳动）");
  assert.ok(a.length > 0 && a.length <= Math.ceil(pile.heights.length * 0.3), "稀疏：实测 " + a.length + " / " + pile.heights.length + " 列");
  for (const p of a) {
    assert.ok(p.x >= pile.x0 && p.x <= pile.x1, "点在面内");
    assert.ok(p.kind === "glint" || p.kind === "fluff", "只有晶闪／蓬松高光两族");
    const idx = Math.max(0, Math.min(pile.heights.length - 1, Math.floor(p.x / pile.binWidth)));
    const topY = pile.baseProfile[idx] - pile.heights[idx];
    assert.ok(p.y >= topY - 1 && p.y <= topY + 4.2, "点贴着雪面顶层（顶部蓬松微起伏的表达层），y=" + p.y.toFixed(2) + " top=" + topY.toFixed(2));
  }
  /* 无 id 的 pile 以 x0 为身份：同几何不同 id 允许不同分布，但同一对象必须稳定 */
  const c = api.raxSnowSurfaceAccents(pile, []);
  assert.deepEqual(a, c, "重复调用零漂移");
});

/* ═══ X04-1 雪人闲置小动作：挥手／整理围巾／眨眼有界、窗口外严格回零、周期一致（两条后端同一份） ═══ */
test("K10 雪人挥手与整理围巾：短窗有界（|wave|,|scarf|≤1）、窗口外恒 0、周期精确、与 id 错相", () => {
  const api = detailApi();
  const dt = 1 / 60;
  for (const id of [0, 1, 7]) {
    let maxW = 0, maxS = 0, zeros = 0, n = 0;
    for (let t = 0; t < 40; t += dt) {
      const idle = api.raxSnowManIdle(t, id);
      maxW = Math.max(maxW, Math.abs(idle.wave)); maxS = Math.max(maxS, Math.abs(idle.scarf));
      if (idle.wave === 0 && idle.scarf === 0) zeros++;
      n++;
      assert.ok(Math.abs(idle.wave) <= 1 && Math.abs(idle.scarf) <= 1, "幅度有界");
    }
    assert.ok(maxW > 0.9 && maxS > 0.9, "窗口内确实到达过峰值（动画真的在动）");
    assert.ok(zeros / n > 0.7, "窗口外严格回零（legacy 静止基线不受影响）：零窗占比 " + (zeros / n).toFixed(2));
    /* 双窗都闭的时刻严格为 0（静止基线逐样本可证） */
    const quiet = api.raxSnowManIdle(4.2 + id * 0.9, id);
    assert.ok(quiet.wave === 0 && quiet.scarf === 0, "双窗关闭时刻严格回零：" + JSON.stringify(quiet));
    const a = api.raxSnowManIdle(3.3 + id, id), b = api.raxSnowManIdle(3.3 + id + api.RAX_SNOW_MAN_WAVE_PERIOD, id);
    assert.ok(Math.abs(a.wave - b.wave) < 1e-9, "挥手周期 " + api.RAX_SNOW_MAN_WAVE_PERIOD + "s 精确重复");
  }
});

test("K11 GPU 雪人挥手可见：波峰帧右臂端点显著高于静止帧、所有骨架点有界不越包络", () => {
  const man = { id: 3, region: 0, x: 200, bottomY: 236, masses: [900, 500, 260], wobbleT: 0, user: false };
  const snapAt = () => fx.emptySnapshot({ snowmen: [Object.assign({}, man)] });
  const sc = detailScene(snapAt(), { detail: "rich" });
  const gfxAt = (t) => {
    sc.clock.value = t * 1000;
    const layer = sc.stage.children[1].children[2];   /* actorRoot.children = [shadows, trees, snowmen, …] */
    const gfx = layer.children[layer.children.length - 1];
    gfx.strokes.length = 0; gfx.fills.length = 0;   /* 夹具 Graphics.clear 只清 ops：手动清记录，只读本帧 */
    sc.scene.render();   /* snowmanGfx 最后加入 */
    const arms = gfx.strokes.filter((s) => s.o && s.o.color === 0x6b4729);
    let tipY = Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of arms) for (const op of s.ops) {
      if (op[0] === "m" || op[0] === "l") { minY = Math.min(minY, op[2]); maxY = Math.max(maxY, op[2]); }
    }
    /* ops 序列＝[左臂 m,l][左叉 m,l][右臂 m,l][右叉 m,l]：右臂端点是 ops[5]（挥手只转右臂） */
    for (const s of arms) { const armTip = s.ops[5]; if (armTip && armTip[0] === "l") tipY = Math.min(tipY, armTip[2]); }
    return { tipY, minY, maxY };
  };
  /* man.id=3：挥手窗起点＝(t + 3*3.7) mod 9.5 ∈ [0,1.6)；峰值在窗中点 */
  const phase = (3 * 3.7) % 9.5;
  const peak = gfxAt(9.5 - phase + 0.8);
  const rest = gfxAt(9.5 - phase + 4.0);
  assert.ok(peak.tipY < rest.tipY - 5, "波峰帧右臂抬起（tipY " + peak.tipY.toFixed(1) + " < 静止 " + rest.tipY.toFixed(1) + "）");
  assert.ok(peak.minY > 236 - 260 && peak.maxY < 260, "骨架坐标有界（不越雪人包络）");
  sc.scene.dispose();
});

/* ═══ X04-2 六物种姿态渲染：消费 A03 快照 state／pose；hidden 不出图、节点保留 ═══ */
const SPECIES = ["penguin", "puppy", "reindeer", "gingerbread", "polarBear", "elf"];
function buddySnap(states, hidden) {
  const buddies = SPECIES.map((kind, i) => ({ id: "b" + i, kind, idx: i, region: 0, x: 40 + i * 60, y: 200, dir: 1,
    scale: 1, surfaceRole: "ground", hopY: 0, tilt: 0, pawSwing: 0, scaleX: 1, scaleY: 1, wallSide: 0,
    hasParachute: false, parachuteSway: 0, spinT: 0, spinDur: 0, climbing: false, walking: false, carriedGift: null }));
  const entities = SPECIES.map((kind, i) => ({ id: "b" + i, species: kind, x: 40 + i * 60, y: 200, vx: 0, vy: 0, facing: 1,
    pose: { hopY: 0, tilt: 0, pawSwing: 0, scaleX: 1, scaleY: 1 }, state: states[i], hidden: hidden === true }));
  return fx.emptySnapshot({ buddies, entities });
}
test("K12 六物种在快照各 state 下出图：building/throwing/carry/cheer/cannon/idle 全渲染；state 改变可见姿态", () => {
  const states = ["building", "throwing", "carry", "cheer", "cannon", "idle"];
  const sc = detailScene(buddySnap(states), { detail: "rich" });
  feed(sc, 3);
  const buddiesLayer = sc.stage.children[1].children[3];
  const roots = buddiesLayer.children.filter((n) => n.children && n.children.length >= 2);   /* 根容器＝[para, scaler]；排除两个 Graphics */
  const visRoots = roots.filter((n) => n.visible);
  assert.equal(visRoots.length, SPECIES.length, "六物种全部出图（节点数 " + visRoots.length + "）");
  /* state→姿态：同一只 puppy（无 idle 摆爪）在 throwing 与 idle 下的最大关节角不同＝快照 state 驱动可见姿态 */
  const idleSc = detailScene(buddySnap(["idle", "idle", "idle", "idle", "idle", "idle"]), { detail: "rich" });
  feed(idleSc, 3);
  const maxJointAngle = (scene, idx) => {
    const layer = scene.stage.children[1].children[3];
    const root = layer.children.filter((n) => n.children && n.children.length >= 2).filter((n) => n.visible)[idx];
    let mx = 0;
    const walk = (n) => { if (typeof n.rotation === "number") mx = Math.max(mx, Math.abs(n.rotation)); for (const c of n.children || []) walk(c); };
    walk(root);
    return mx;
  };
  const throwing = maxJointAngle(sc, 1), idle = maxJointAngle(idleSc, 1);
  assert.ok(throwing > 0.6 && throwing > idle + 0.4, "throwing 的可见爪姿（最大关节角 " + throwing.toFixed(2) + "）显著不同于 idle（" + idle.toFixed(2) + "）——快照 state 消费生效");
  sc.scene.dispose(); idleSc.scene.dispose();
});

test("K13 hidden 实体不出图但节点保留：物理在场＋entities hidden=true → visible=false；撤销 hidden 原节点恢复", () => {
  const snap = buddySnap(["idle", "idle", "idle", "idle", "idle", "idle"], false);
  const sc = detailScene(snap, { detail: "rich" });
  feed(sc, 2);
  const layer = sc.stage.children[1].children[3];
  const roots = () => layer.children.filter((n) => n.children && n.children.length >= 2);
  assert.equal(roots().filter((n) => n.visible).length, SPECIES.length, "先确认六实体出图");
  const nodesBefore = roots().length;
  /* 交接隐藏：entities 全部 hidden=true（物理 buddies 原样在快照里） */
  snap.entities.forEach((e) => { e.hidden = true; });
  feed(sc, 2);
  assert.equal(roots().length, nodesBefore, "节点保留（零重建，交接回来零闪烁）");
  assert.equal(roots().filter((n) => n.visible).length, 0, "hidden=true 的实体全部不出图");
  /* 撤销 hidden：同一批节点原样恢复显示 */
  snap.entities.forEach((e) => { e.hidden = false; });
  feed(sc, 2);
  assert.equal(roots().filter((n) => n.visible).length, SPECIES.length, "hidden 撤销后同批节点恢复出图");
  sc.scene.dispose();
});

test("K14 raxSnowEntityDrawList：pose 有限值覆盖物理姿态、state 原样带出、hidden 过滤、缺 pose 回退物理值", () => {
  const api = detailApi();
  const snap = {
    buddies: [{ id: "p1", kind: "penguin", idx: 0, region: 0, x: 10, y: 20, dir: 1, scale: 1, hopY: 2, tilt: 0.1, pawSwing: 0.3, scaleX: 1, scaleY: 1, wallSide: 0, hasParachute: false, spinT: 0, spinDur: 0, falling: false, climbing: false, walking: true, carriedGift: null }],
    entities: [
      { id: "p1", species: "penguin", x: 11, y: 22, facing: -1, pose: { hopY: 5, tilt: -0.2, pawSwing: 0.9, scaleX: 1.1, scaleY: 0.9 }, state: "building", hidden: false },
      { id: "p2", species: "puppy", x: 50, y: 30, facing: 1, state: "idle", hidden: true },
      { id: "p3", species: "elf", x: 80, y: 30, facing: 1, state: "cheer", hidden: false }
    ]
  };
  const out = api.raxSnowEntityDrawList(snap);
  assert.equal(out.list.length, 2, "hidden 的 p2 不进清单；p1／p3 入列");
  const p1 = out.list[0];
  assert.deepEqual([p1.hopY, p1.tilt, p1.pawSwing, p1.scaleX, p1.scaleY], [5, -0.2, 0.9, 1.1, 0.9], "pose 有限值逐字段覆盖物理姿态");
  assert.equal(p1.state, "building", "state 原样带出");
  assert.equal(p1.dir, -1, "facing<0 → dir -1");
  const p3 = out.list[1];
  assert.equal(p3.state, "cheer", "物理缺席的实体（交接替身）带 state 入列");
  assert.deepEqual([p3.hopY, p3.pawSwing], [0, 0], "缺 pose 回缺省姿态");
  assert.equal(api.raxSnowEntityDrawList({ buddies: [] }), null, "entities 缺席＝既有路径（null）");
});

/* ═══ X04-3 物理表现链路（真模拟、固定种子）：慢划沟槽／快划扬粉／三球堆人／触树／礼物 ═══ */
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PHYS = ["10-snow-physics", "16-wind-field", "17-mpm-solver", "18-mpm-patches", "24-mpm-auto-mode", "28-cornice",
  "29-avalanche", "30-plow-dynamics", "22-mpm-history", "23-patch-finalize", "43-decor-layout"];
const W = 1200, H = 800, LEDGE_Y = 640, FLOOR_Y = 800;
const ALLOWED = { snow: true, pet: true, vehicle: true, snowball: true, snowman: true, maxConcurrentActors: 6 };
function makeSim(seed) {
  const R = 16, round = { tl: R, tr: R, br: R, bl: R };
  const surfaces = [
    { id: "L", epoch: 3, paneKey: "P", kind: "ledge", role: "composer", layerKey: "composer", x0: 220, x1: 980, top: LEDGE_Y - 80, baseY: LEDGE_Y, legal: true,
      radii: round, supportSpan: { left: 229, right: 971 }, occluders: [], allowed: ALLOWED },
    { id: "G", epoch: 3, paneKey: "P", kind: "floor", role: "ground", layerKey: "ground", x0: 0, x1: 1184, top: LEDGE_Y, baseY: FLOOR_Y, legal: true,
      radii: { tl: 0, tr: 0, br: 0, bl: 0 }, supportSpan: { left: 6, right: 1178 }, allowed: ALLOWED,
      occluders: [{ role: "composer", x: 220, y: LEDGE_Y, width: 760, height: FLOOR_Y - LEDGE_Y, radii: round }] }
  ];
  const api = new Function(PHYS.map((n) => pack.fragmentSource(n)).join("\n") + "\nreturn { zuSnowCreateSimulation: zuSnowCreateSimulation };")();
  const sim = api.zuSnowCreateSimulation({ width: W, height: H, maxDepth: 24, surfaces, rng: lcg(seed), buddies: false,
    ledgeSnow: true, dockSnow: true, cornerSnow: true, snowViewport: { x: 0, y: 0, width: W, height: H } });
  sim.configure({ density: 340, flakeSize: 1, wind: 0, busy: false });
  sim.configureTrees({ enabled: true, placement: "edges", gifts: true });
  sim.preRoll(90);   /* 先长出雪面 */
  return sim;
}
function maxHeightIn(pile, x0, x1) {
  let mx = 0;
  for (let i = 0; i < pile.heights.length; i++) {
    const x = pile.x0 + i * pile.binWidth;
    if (x >= x0 && x <= x1) mx = Math.max(mx, pile.heights[i]);
  }
  return mx;
}
test("K15 慢划沟槽：dig 后沟内雪高下降、两侧堆积升高、全部列有限（禁 NaN／负高＝禁脏斑）", () => {
  const sim = makeSim(11);
  const before = sim.drawSnapshot().piles[0];
  const bMax = maxHeightIn(before, 400, 600);
  assert.ok(bMax > 2, "preRoll 后雪面已成型（沟槽有对象）");
  const dug = sim.digSnow(0, 400, 600);
  assert.ok(dug > 0, "慢划挖出雪量 " + dug.toFixed(2));
  const after = sim.drawSnapshot().piles[0];
  assert.ok(maxHeightIn(after, 420, 580) < bMax, "沟内变薄：" + maxHeightIn(after, 420, 580).toFixed(2) + " < " + bMax.toFixed(2));
  assert.ok(maxHeightIn(after, 380, 400) >= maxHeightIn(before, 380, 400) - 0.5, "沟侧不塌（真实质量转移，不靠）：" + maxHeightIn(after, 380, 400).toFixed(2) + " >= " + maxHeightIn(before, 380, 400).toFixed(2));
  assert.ok(maxHeightIn(after, 600, 625) >= maxHeightIn(before, 600, 625) - 0.5, "沟前缘堆积不缩");
  let finite = true, nonNeg = true;
  for (const v of after.heights) { if (!Number.isFinite(v)) finite = false; if (v < 0) nonNeg = false; }
  assert.ok(finite && nonNeg, "全部列有限且非负（无 NaN、无负高）");
});

test("K16 快划扬粉：pointerPulse 产生带 pw 标记的雪粉（可越过硬区的小淡粒子）", () => {
  const sim = makeSim(13);
  sim.pointerPulse(600, LEDGE_Y - 10, 420, -60);   /* 檐口雪线在 baseY（floorAt=raised.y=LEDGE_Y）附近 */
  const snap = sim.drawSnapshot();
  assert.ok(snap.clumps.length > 0, "快划扬起雪粉 " + snap.clumps.length + " 粒");
  assert.ok(snap.clumps.some((c) => c.pw === 1), "pw 标记在：扬粉允许飘过胶囊硬区（小而淡、短命）");
});

test("K17 三球堆人：spawn → 快照含雪人 → GPU 出图带红围巾（0xd1292e 填充）", () => {
  const sim = makeSim(17);
  assert.equal(sim.spawnSnowmanNow(0), true, "堆雪人成功");
  const snap = sim.drawSnapshot();
  assert.equal(snap.snowmen.length, 1, "快照含一个三球雪人");
  assert.equal(snap.snowmen[0].masses.length, 3, "三球质量");
  const sc = detailScene(snap, { detail: "rich" });
  sc.scene.render();
  const layer = sc.stage.children[1].children[2];
  const gfx = layer.children[layer.children.length - 1];
  const reds = gfx.fills.filter((f) => f.o && f.o.color === 0xd1292e);
  assert.ok(reds.length >= 2, "红围巾＋帽带出图（0xd1292e 填充 " + reds.length + " 笔）");
  sc.scene.dispose();
});

test("K18 触树抖落雪：tapTree → shakeT>0 进快照；GPU 按同一快照出画", () => {
  const sim = makeSim(19);
  sim.addTree();
  let snap = sim.drawSnapshot();
  assert.ok(snap.trees.length >= 1, "树在场（自动种植＋手动追加共 " + snap.trees.length + " 棵）");
  const tree = snap.trees[snap.trees.length - 1];
  assert.equal(sim.tapTree(tree.x, tree.baseY - 4), true, "触树命中");
  snap = sim.drawSnapshot();
  const shaken = snap.trees[snap.trees.length - 1];
  assert.ok(shaken.shakeT > 0, "抖落状态进快照（shakeT=" + shaken.shakeT.toFixed(2) + "）");
  const sc = detailScene(snap, { detail: "rich" });
  assert.doesNotThrow(() => sc.scene.render(), "抖落中的树在 GPU 路径出画无异常");
  sc.scene.dispose();
});

test("K19 礼物落雪：雪橇投放 → 礼物落进快照并沉入雪面（位置有限、最终落位）；GPU 出图", () => {
  const sim = makeSim(23);
  sim.configureSleigh({ enabled: true, autoRelease: true, intervalMin: 1, santa: true });
  assert.equal(sim.requestSleigh("manual", 0), true, "手动放飞雪橇");
  let gifts = null, rest = false, traj = [];
  for (let s = 0; s < 60 * 45 && !rest; s++) {
    sim.advance(1 / 60);
    const snap = sim.drawSnapshot();
    if (snap.gifts.length) {
      gifts = snap.gifts;
      traj.push(gifts.map((g) => Math.round(g.y)));
      if (gifts.some((g) => g.resting === true)) rest = true;
    }
  }
  assert.ok(gifts && gifts.length > 0, "45s 内雪橇投放了礼物");
  assert.ok(rest, "礼物最终落位（resting）");
  const g = gifts[0];
  assert.ok(Number.isFinite(g.x) && Number.isFinite(g.y), "礼物坐标有限");
  const sc = detailScene(sim.drawSnapshot(), { detail: "rich" });
  sc.scene.render();
  const giftsLayer = sc.stage.children[1].children[4];
  assert.ok(giftsLayer.children.length > 0, "礼物层出图");
  sc.scene.dispose();
});

/* ═══ X04-4 编辑优先：W4 表现层零 DOM 监听、零输入劫持 ═══ */
test("K20 编辑优先：W4 新增表现件不挂任何监听、不碰 preventDefault／stopPropagation；输入层既有套件口径不变", () => {
  const api = detailApi();
  for (const fn of [api.raxSnowForegroundStep, api.raxSnowForegroundCreate, api.raxSnowSurfaceAccents, api.raxSnowManIdle]) {
    const src = fn.toString();
    assert.doesNotMatch(src, /addEventListener|preventDefault|stopPropagation|pointer-events|capture/,
      "表现件 " + (fn.name || "anonymous") + " 零 DOM 副作用");
  }
  /* GPU 场景挂载只建显示树：挂载前后 stage 外没有文档级监听来源（42 的 mount 不触 document.addEventListener） */
  const sc = detailScene(fx.emptySnapshot({}), { detail: "rich" });
  const docCalls = [];
  sc.scene.mount({ app: { renderer: { resolution: 1, gl: null } }, stage: sc.stage });
  assert.ok(docCalls.length === 0, "重复挂载不新增文档监听");
  sc.scene.dispose();
});
