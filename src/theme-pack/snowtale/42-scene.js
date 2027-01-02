/* Complete PixiJS v8 WebGL2 GPU SnowTale scene.
 * Renders all 5 SnowTale feature groups on GPU using cached 2x Retina textures,
 * pooled sprites, dirty-checked Graphics, and a surface clip mask matching ZCode. */
/* 目标刷新周期（ms）：60Hz；缺省不随观测帧率漂移。 */
var RAX_SNOW_TARGET_BUDGET_MS = 1000 / 60;
/* SnowFX 4.1 · F1：雪flake 图集各形态的变体数（48 变体共享同一张 TextureSource）。
 * 物理侧的形态比例（55/35/10）由 vKind 决定；渲染侧按 vKind 取对应变体，variant 取模、
 * 再用出生相位把用量摊满全部变体（相位出生即定、逐帧不变，同一片雪永远同一枚变体）。
 * 例外：bokeh／streak 的子帧按深度／速度选档（39 的 tier 函数），档位即变体。 */
var RAX_FLAKE_KIND_VARIANTS = { soft: 16, floc: 16, crys: 8, bokeh: 4, streak: 4 };
/* SnowFX 5.0（goal 6.2）：近层视觉直径放大 ×1.15——让约 2% 的片自然滑过 14px 虚焦起点进入连续 bokeh
 * 带。只放大渲染口径：物理 diameter 与质量序列保持 1.3.2（固定种子账本回归逐位不变）。 */
var RAX_FLAKE_NEAR_VIS_BOOST = 1.15;
/* SnowFX 4.1 · F2：拖影/虚焦的共享阈值（与 39 的映射函数同一套判据，字面值两处对账——
 * 本文件可能在不含 39 的夹具里单独装载）。虚焦连续带：直径 ≥14px 起过渡、22px 完全虚焦
 * （旧版 ≥22 一刀切，已改 smoothstep）。 */
var RAX_FLAKE_STREAK_SPEED = 170;      /* px/s，低于此不拖影（＝39 RAX_SNOW_STREAK_SPEED） */
var RAX_FLAKE_BOKEH_DIAM = 22;         /* CSS px，完全虚焦（＝39 RAX_SNOW_BOKEH_FULL） */
var RAX_FLAKE_BOKEH_START = 14;        /* CSS px，虚焦过渡起点（＝39 RAX_SNOW_BOKEH_START） */
/* SnowFX 4.1 · 统一光照：additive 光源池上限（Sprite 池，不新增 Shader pass）。 */
var RAX_SNOW_LIGHT_POOL_MAX = 12;
/* SnowFX 4.1 · F5：模拟的共享风场与模拟钟（没有这两个接口的旧模拟夹具回退到 0／本地时钟）。 */
function raxSnowSimWind(simulation) { return simulation && typeof simulation.wind === "function" ? simulation.wind() : null; }
function raxSnowSimClock(simulation, fallback) { return simulation && typeof simulation.activeTime === "function" ? simulation.activeTime() : fallback; }
function raxCreateSnowTaleScene(opts) {
  var Pixi = opts.Pixi, doc = opts.document, simulation = opts.simulation;
  var host = opts.host, assets = null, root = null, actorRoot = null, disposed = false;
  var wakes = opts.wakes || null, wakesBackends = opts.wakesBackends || null;   /* IF-R2.0 §4a：GPU 后端实计出口（桥注入；分片夹具缺席＝零开销） */
  var appearance = (host && host.appearance) || "dark";
  var layers = null, animTime = 0, lastPileSigs = [];
  var renderDpr = 1, snowRenderer = null;
  /* FX 在挂载和跨屏时先按通用预算定尺寸。仅大雪景收紧至约 450 万像素，保留小窗原生精度。 */
  function limitSnowPixels(width, height) {
    if (!snowRenderer || typeof snowRenderer.resize !== "function" || !(width > 0 && height > 0)) return;
    var limit = Math.sqrt(4500000 / (width * height));
    if (renderDpr <= limit) return;
    snowRenderer.resize(width, height, limit);
    renderDpr = snowRenderer.app.renderer.resolution;
  }
  /* 自适应质量阶梯（SnowFX v2 · CP3，44-snow-ladder）：策略取既有 runtime.quality——adaptive 阶梯生效、
   * balanced 固定在「飞屑关」。帧间隔与场景耗时由本场景自测（now＝单调毫秒），每帧喂一次状态机；
   * 档位变化→飞屑／近雪交给模拟（setRenderTier），材质交给雪面网格（setSimple）。 */
  var ladder = null, lastFrameAt = null, debugOn = false, throttled = false;
  /* 雪花绘制路径（SnowFX v2 · B2）：instanced＝FX 的实例化四边形批（经 45-snow-flake-batch 适配，默认——真机 A/B：
   * 1920×1080 密度 845 重载下 CPU 提交 p95 2.5→2.0 ms，帧间隔不变，见 specs/snowtale-scene-v2.md §9）；
   * sprite＝既有 Sprite 池（Pixi 批处理）。当前上下文用不了实例化时回退 Sprite 池并记下原因（flakePathFallback），
   * 调试开关 __raxSnowFlakePath 可现场切换。 */
  var flakePath = opts.flakePath === "sprite" ? "sprite" : "instanced", flakeBatch = null, flakeInst = null, flakeAtlasSource = null, glLive = null;
  /* W4·A04（IF-v2 §G）：snowDetail 渲染档——legacy＝现行表现（缺键/未知值同），rich＝本波细节全开，
   * simple＝只留远／中两层＋基础材质。A03 在 01-config 加键；本侧只消费，解析集中在 39。 */
  var detailLevel = typeof raxSnowDetailLevel === "function" ? raxSnowDetailLevel(opts.snowDetail) : "legacy";
  var detailRich = detailLevel === "rich", detailSimple = detailLevel === "simple";
  /* W4·A04：前景层（第四层）状态机与雪面点缀的复用缓冲（每场景一份，零逐帧分配）。 */
  var fgState = null, fgAccents = [], fgTopBuf = [];
  function fgTopList(snapshot) {
    fgTopBuf.length = 0;
    var piles = snapshot && snapshot.piles;
    if (piles) for (var i = 0; i < piles.length; i++) {
      var pl = piles[i];
      if (pl && Number.isFinite(pl.x0) && Number.isFinite(pl.x1) && pl.heights && pl.heights.length) {
        fgTopBuf.push({ x0: pl.x0, x1: pl.x1, topAt: pileTopAt(pl) });
      }
    }
    return fgTopBuf;
  }
  /* 逐列高度 → 雪面 y（与 27／39 的 baseProfile−heights 同一口径；越界夹到端点列）。 */
  function pileTopAt(pl) {
    return function (x) {
      var n = pl.heights.length, t = (x - pl.x0) / (pl.binWidth || 4), i = Math.max(0, Math.min(n - 1, Math.floor(t)));
      return (pl.baseProfile && Number.isFinite(pl.baseProfile[i]) ? pl.baseProfile[i] : pl.baseY) - pl.heights[i];
    };
  }
  var flakeMetaCache = Object.create(null);   /* 按 kind→variant 缓存图集子帧元数据：热循环里不拼键字符串 */
  var glCounters = { drawCalls: 0, instancedCalls: 0, bufferDataBytes: 0, bufferSubDataBytes: 0 }, glFrame = null;
  function ensureFlakeBatch() {
    if (flakePath !== "instanced") return null;
    if (flakeBatch) return flakeBatch;
    if (typeof raxSnowFlakeBatch !== "function" || !flakeAtlasSource || !layers) return null;
    var made = raxSnowFlakeBatch(typeof FX === "undefined" ? null : FX, Pixi, { far: layers.snowFar, near: layers.snowNear }, flakeAtlasSource, glLive);
    if (!made.batch) {
      /* 用不了：回到 Sprite 池（不在每帧重试编译），原因进诊断。 */
      stats.flakePathFallback = made.why || "unavailable";
      flakePath = "sprite"; stats.flakePath = "sprite";
      return null;
    }
    stats.flakePathFallback = null;
    var st = made.batch.stride;
    flakeInst = { far: new Float64Array(2048 * st), near: new Float64Array(1024 * st), farN: 0, nearN: 0 };
    flakeBatch = made.batch;
    return flakeBatch;
  }
  /* 子帧 UV＝frame / 图集 source 的逻辑尺寸（与 Pixi Texture.updateUvs 同式；按 pixelWidth 归一化会把
   * 子帧缩到左上四分之一，真机对拍抓到）。instanced 路径只消费这个数组——不建子帧 Texture；
   * 结果缓存在 meta 上（同一 variant 只算一次）。 */
  function metaUv(meta) {
    if (meta.uv !== undefined) return meta.uv;
    var fr = meta.frame || (meta.frame = { x: meta.x || 0, y: meta.y || 0, w: meta.w || 0, h: meta.h || 0 });
    var pw = flakeAtlasSource ? (flakeAtlasSource.width || flakeAtlasSource.pixelWidth || 0) : 0;
    var ph = flakeAtlasSource ? (flakeAtlasSource.height || flakeAtlasSource.pixelHeight || 0) : 0;
    meta.uv = fr && fr.w > 0 && fr.h > 0 && pw > 0 && ph > 0 ? [fr.x / pw, fr.y / ph, fr.w / pw, fr.h / ph] : null;
    return meta.uv;
  }
  /* 调试模式才装的 GL 计数器（只数、不改任何状态）：draw call、实例化 draw、bufferData／bufferSubData 字节。 */
  function instrumentGl(gl) {
    if (!gl || gl.__snowfxInstrumented) return;
    var self = glCounters;
    function wrap(name, fn) {
      var orig = gl[name];
      if (typeof orig !== "function") return;
      try { Object.defineProperty(gl, name, { configurable: true, writable: true, enumerable: false, value: function () { fn(arguments); return orig.apply(gl, arguments); } }); } catch (e) { }
    }
    wrap("drawElements", function () { self.drawCalls++; });
    wrap("drawArrays", function () { self.drawCalls++; });
    wrap("drawElementsInstanced", function () { self.drawCalls++; self.instancedCalls++; });
    wrap("drawArraysInstanced", function () { self.drawCalls++; self.instancedCalls++; });
    wrap("bufferData", function (a) { self.bufferDataBytes += typeof a[1] === "number" ? a[1] : (a[1] && a[1].byteLength) || 0; });
    wrap("bufferSubData", function (a) { var src = a[2]; self.bufferSubDataBytes += (typeof a[4] === "number" && src && src.BYTES_PER_ELEMENT ? a[4] * src.BYTES_PER_ELEMENT : (src && src.byteLength) || 0); });
    try { Object.defineProperty(gl, "__snowfxInstrumented", { value: true, enumerable: false, configurable: true }); } catch (e) { }
  }
  var nowMs = typeof opts.now === "function" ? opts.now : function () { return Date.now(); };
  function applyTier(level) {
    var meshChanged = false;
    if (simulation && typeof simulation.setRenderTier === "function") { try { simulation.setRenderTier(level); } catch (e) { } }
    /* W4·A04：simple 档钉在基础材质（雪面网格的最简画法），与阶梯档位取高者。 */
    if (pileMesh && typeof pileMesh.setSimple === "function") { try { meshChanged = pileMesh.setSimple(level >= 3 || detailSimple); } catch (e) { } }
    if (meshChanged) { lastPileSigs = []; stats.pileMode = pileMesh.stats().mode; }   /* 换绘制路径：下一帧全量重画 */
    /* SnowFX 5.2 R2：多层雪丘与二维雪浪按同一档位降级（降级次序见各分片；分片不在时零开销）。 */
    if (duneLayers && typeof duneLayers.setSimple === "function") duneLayers.setSimple(detailSimple ? 3 : level);
    if (waveMesh && typeof waveMesh.setQuality === "function") waveMesh.setQuality(level);
  }
  /* Reusable GPU sprite pools (zero per-frame allocations) */
  var pools = { softFlakes: [], crystalFlakes: [], glints: [], clumps: [], sparkles: [], bursts: [], gifts: [], prizes: [], balls: [], parachutes: [], shadows: [], auroraBands: [], lights: [], fgFlakes: [],
    /* F15-a：新装饰——路灯与篝火底座共用 decor 池（同为静态立件贴图），冰棱针与烟各一池。 */
    decor: [], icicles: [], smoke: [], ambDots: [] };
  var contactBuf = [];   /* 接触阴影落点（raxSnowContactList 复用数组） */
  var treeNodes = Object.create(null), buddyNodes = Object.create(null);
  /* F15-a：冰棱的整条贴图与三枚单针子帧（挂载时从 icicle.edge 的 TextureSource 裁出，零逐帧生成）。 */
  var icicleStripTex = null, icicleNeedleTex = [], visitorDrawn = 0, lastDecorSig = null;
  var pileMesh = null, snowmanLayer = null, snowmanGfx = null, cannonGfx = null, ladderGfx = null, meteorGfx = null, sleighGfx = null, mpmGfx = null, ambientFxGfx = null;
  var plowBox = null, plowSprite = null, plowWaveGfx = null, plowWheels = [], plowBeacon = null;
  /* SnowFX 5.2 R2：多层雪丘（27-dune-layers）、局部二维密度雪浪（25／26）与表面效果层（车辙／雪崩／雪檐）。
   * 对应分片不在（只装部分分片的旧夹具）时保持 null，层级、绘制与计数同 R2 之前。 */
  var duneLayers = null, waveMesh = null, duneBack = null, duneFront = null, surfaceFx = null, rutGfx = null, avalancheGfx = null, corniceGfx = null;
  var mpmDrawn = false;   /* 本帧 MPM 雪浪是否真画出了东西（一维轮廓或二维密度场任一） */
  /* SnowFX 5.2 R2（P1-01）：渲染回报分两个阶段。syncMpm 只是把几何命令记进 Graphics／Mesh；渲染器是否真的在本帧
   * 渲染了这个图层，由 Pixi 的 onRender 回调给出（挂在 fx 层上：渲染组每渲染一次回调一次，回调里没有可见性判断，
   * 所以这里自己再看一眼图层可见）。回调到了才把 submitted 置真、做几何级判定（48-render-report）并发给补丁；
   * 图层没被渲染（挂起、隐藏、零几何）就不回报——「命令已记录」与「渲染器已提交」是两个数，都不等于「像素已显示」。
   * 回调按「先清后设」武装：图层刚挂进舞台时还没有渲染组（Pixi 8.23 的 onRender 设早了不登记），下一帧重来。 */
  var mpmReport = null, mpmPending = null;
  var mpmWaveOpts = { appearance: "", light: false, dpr: 1, clock: 0 };   /* SnowFX 5.2 R2（性能）：syncMpm 每帧给 26 的选项，逐帧复用 */
  function mpmReportFor(patch) {
    if (typeof raxSnowRenderReportCreate !== "function") return null;
    if (!mpmReport) mpmReport = raxSnowRenderReportCreate();
    return raxSnowRenderReportBegin(mpmReport, patch, "pixi");
  }
  /* 后端可知的裁剪范围：雪浪画在铲车所在的承载面上（42 不挂遮罩、逐次绘制钳到自己的面），面的范围就是它。
   * SnowFX 5.2 R2（性能）：补丁激活期每帧都调，改用复用缓冲——消费方（Finish）当帧同步读字段，不持有引用。 */
  var mpmClipBuf = { x0: 0, y0: 0, x1: 0, y1: 0 };
  function mpmClipFor(snapshot) {
    var pr = snapshot && snapshot.plow && snapshot.piles ? snapshot.piles[snapshot.plow.region] : null;
    if (!(pr && Number.isFinite(pr.x0) && Number.isFinite(pr.x1))) return null;
    mpmClipBuf.x0 = pr.x0; mpmClipBuf.y0 = pr.top; mpmClipBuf.x1 = pr.x1; mpmClipBuf.y1 = pr.baseY;
    return mpmClipBuf;
  }
  function mpmSubmit(patch, report, clip) {
    /* SnowFX 5.2 R2（P1-01）：report 为空＝这一帧没画出几何，不该有任何等待中的回报——上一帧还没等到渲染回调的
     * 回报在此作废（此前 report 为空时原样返回，旧 pending 会活到下一次图层渲染，把已清掉的旧几何当成当帧提交）。
     * SnowFX 5.2 R2（性能）：pending 对象复用（补丁激活期每帧重建一个小对象是纯 GC 抖动）。 */
    if (!report || !layers || !layers.fx) { mpmPending = null; return; }
    if (!mpmPending) mpmPending = {};
    mpmPending.patch = patch; mpmPending.report = report; mpmPending.clip = clip || null;
    layers.fx.onRender = null;
    layers.fx.onRender = onFxLayerRendered;
  }
  function onFxLayerRendered() {
    layers.fx.onRender = null;
    var pending = mpmPending;
    mpmPending = null;
    if (!pending || disposed) return;
    if (layers.fx.visible === false || layers.fx.renderable === false || layers.fx.worldAlpha <= 0) return;
    pending.report.submitted = true;
    raxSnowRenderReportFinish(pending.report, pending.clip);
    if (typeof pending.patch.onRendered === "function") pending.patch.onRendered(pending.patch, pending.report);
  }
  /* SnowFX 5.0 铲雪车视觉状态：平滑朝向（禁瞬间 flipX）、按真实行驶距离累积的轮转角、本帧时长。 */
  var plowFace = { dir: NaN, region: -1 }, plowSpinAccum = 0, renderFrameDt = 1 / 60, plowTracks = [], wasPlowScraping = false;
  /* SnowFX 5.2 R2（性能）：程序化雪浪的绘图适配器只建一份——闭包里的 activeWaveGfx 每帧按铲车路线指到
   * 当下的 Graphics（前景车用 plowWaveGfx、地面车用 groundPlowWaveGfx）。fill／stroke 的样式对象仍是每次
   * 一个字面量：Pixi 会把它存进图元状态直到 reset，复用会被下一笔改写，不能省。 */
  var activeWaveGfx = null;
  var plowWaveAdapter = {
    begin: function () { if (activeWaveGfx && activeWaveGfx.beginPath) activeWaveGfx.beginPath(); },
    mv: function (u, h) { activeWaveGfx.moveTo(-u, -h); }, l: function (u, h) { activeWaveGfx.lineTo(-u, -h); },
    q: function (cu, ch, u, h) { activeWaveGfx.quadraticCurveTo(-cu, -ch, -u, -h); },
    close: function () { activeWaveGfx.closePath(); },
    fill: function (k, alpha) { activeWaveGfx.fill({ color: RAX_SNOW_PLOW_WAVE_LOOK[k], alpha: alpha }); },
    stroke: function (k, alpha, width) { activeWaveGfx.stroke({ color: RAX_SNOW_PLOW_WAVE_LOOK[k], alpha: alpha, width: width, cap: "round", join: "round" }); },
    dot: function (u, h, r, k, alpha) { activeWaveGfx.circle(-u, -h, r); activeWaveGfx.fill({ color: RAX_SNOW_PLOW_WAVE_LOOK[k], alpha: alpha }); }
  };
  /* SnowFX 5.2 R2（性能）：铲车贴图按样式缓存（样式是设置校验过的小闭集）——旧写法每帧拼一次 "plow."+style
   * 字符串再查两次 assets。assets 随挂载重建，mount／dispose 各清一次，不留旧实例的纹理引用。 */
  var plowTexByKey = {};
  function plowTextureFor(style) {
    var key = style || "classic";
    if (!plowTexByKey[key]) plowTexByKey[key] = assets.get("plow." + key) || assets.get("plow.classic");
    return plowTexByKey[key];
  }
  var groundPlowBox = null, groundPlowSprite = null, groundPlowWaveGfx = null, groundPlowWheels = [];
  var fogSprite = null;   /* F13：单张预烘焙雾条 Sprite，每帧只改 alpha／位置（无纹理上传） */
  var lightBuf = [];      /* 统一光照：本帧的光源请求，flushLights 按优先级取前 12 */
  var flakeTrack = {};    /* F2：雪花实际速度的相邻帧位移估计（raxSnowFlakeMotion 的复用状态） */
  var lastRenderAt = null, frameDt = 1 / 60;
  var gridAcc = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  function snowWind() { return raxSnowSimWind(simulation); }
  function snowClock() { return raxSnowSimClock(simulation, animTime); }
  var stats = { visibleFlakes: 0, crystalCount: 0, flocCount: 0, softCount: 0, bokehCount: 0, streakCount: 0, totalFlakes: 0, frames: 0,
    pileMode: "none", pileUploads: 0, pileVertices: 0, pileTriangles: 0, pileIndexUploads: 0, pileVertexUploads: 0, pileUploadBytes: 0, pileGlsl: null,
    qualityTier: 0, qualityReason: null, backend: "none", flakePath: flakePath, flakePathFallback: null, flakeInstances: 0, grid: gridAcc,
    lights: 0, fog: 0, decor: { lamps: 0, icicles: 0, campfire: 0, visitors: 0 },
    farCount: 0, midCount: 0, nearCount: 0, foregroundFlakes: 0, snowDetail: detailLevel };

  var ORNAMENTS = [
    [-12, 20, 0xff3b30], [6, 23, 0xffd63d], [16, 17, 0xff9e33],
    [-8, 37, 0xffd63d], [9, 41, 0xff3b30], [0, 56, 0xffeba8]
  ];
  var HANG_SLOTS = [[-14, 20], [13, 23], [0, 28], [-11, 36], [11, 40], [-6, 48], [7, 52], [-3, 58], [4, 63]];

  function getSprite(pool, parent, tex, anchorX, anchorY, blend) {
    if (!parent) throw new Error("snow-scene: sprite pool parent missing for texture " + (tex && tex.label));
    var sp = pool._used < pool.length ? pool[pool._used] : null;
    if (!sp) {
      sp = new Pixi.Sprite(tex);
      parent.addChild(sp);
      pool.push(sp);
    } else if (sp.texture !== tex) {
      sp.texture = tex;
    }
    sp.anchor.set(anchorX === undefined ? 0.5 : anchorX, anchorY === undefined ? 0.5 : anchorY);
    sp.blendMode = blend || "normal";
    sp.tint = 0xffffff;
    sp.alpha = 1;
    sp.rotation = 0;
    sp.scale.set(1, 1);
    pool._used++;
    sp.visible = true;
    return sp;
  }
  function beginPools() {
    Object.keys(pools).forEach(function (k) { pools[k]._used = 0; });
  }
  function emitAmbDot(x, y, rx, ry, color, alpha, blend) {
    if (!assets || !layers || !layers.fx || !(alpha > 0.01)) return;
    var tex = assets.get(blend === "add" ? "bulb.glow" : "fx.dot");
    if (!tex) return;
    var sp = getSprite(pools.ambDots, layers.fx, tex, 0.5, 0.5, blend || "normal");
    sp.position.set(x, y); sp.width = rx * 2.2; sp.height = ry * 2.2;
    sp.tint = color; sp.alpha = alpha;
  }
  function hideUnusedPools() {
    Object.keys(pools).forEach(function (k) {
      var arr = pools[k];
      for (var i = arr._used; i < arr.length; i++) arr[i].visible = false;
    });
  }
  /* Per-surface content signature (height sum / max / first-moment + geometry): a surface whose
   * signature did not change is neither rebuilt nor uploaded (SnowFX v2 · R02「静态雪面无重复上传」).
   * SnowFX 4.1 · F3：密度／压实进签名——只有它们变化（或高度／几何变化）才触发顶点重传。
   * SnowFX 4.1 · 每帧 CPU：数值先行——先算整数指纹数组与上帧比对，只有变化才拼签名字符串
   * （稳定雪面每帧的字符串拼接与 GC 是纯浪费）；采样窗口与旧串同参，语义不变。 */
  var pileSigPrev = [];
  function pileSamples(nums, arr, stride, mult, refLen) {
    if (!arr || (refLen !== undefined && arr.length !== refLen)) { nums.push(-1); return; }
    nums.push(arr.length);
    var step = Math.max(1, Math.floor(arr.length / stride));
    for (var i = 0; i < arr.length; i += step) nums.push(Math.round(arr[i] * mult));
  }
  function pileSig(pl, look, pi) {
    var h = pl.heights, sum = 0, mx = 0, weighted = 0, i;
    for (i = 0; i < h.length; i++) { var v = h[i]; sum += v; weighted += v * (i + 1); if (v > mx) mx = v; }
    var r = pl.raised;
    var nums = [Math.round(pl.x0), Math.round(pl.x1), Math.round(pl.baseY),
      r ? Math.round(r.left) : -1, r ? Math.round(r.right) : -1, r ? Math.round(r.y) : -1,
      Math.round(sum * 100), Math.round(mx * 100), Math.round(weighted * 10)];
    pileSamples(nums, pl.baseProfile, 16, 10);
    pileSamples(nums, pl.density, 8, 100, h.length);
    pileSamples(nums, pl.compaction, 8, 100, h.length);
    pileSamples(nums, pl.freshCut, 8, 100, h.length);   /* SnowFX 5.2 R2：新鲜断面变了他要重传顶点（材质的切面通道） */
    var prev = pileSigPrev[pi];
    if (prev && prev.look === look && prev.nums.length === nums.length) {
      var same = true;
      for (var k = 0; k < nums.length; k++) { if (prev.nums[k] !== nums[k]) { same = false; break; } }
      if (same) return prev.sig;
    }
    var rs = r ? (Math.round(r.left) + "," + Math.round(r.right) + "," + Math.round(r.y)) : "-";
    var bp = "";
    if (pl.baseProfile) { for (var bpi = 0; bpi < pl.baseProfile.length; bpi += Math.max(1, Math.floor(pl.baseProfile.length / 16))) bp += Math.round(pl.baseProfile[bpi] * 10) + ","; }
    var ds = "", cmp = "-";
    if (pl.density && pl.density.length === h.length) { for (var di = 0; di < pl.density.length; di += Math.max(1, Math.floor(pl.density.length / 8))) ds += Math.round(pl.density[di] * 100) + ","; }
    if (pl.compaction && pl.compaction.length === h.length) { cmp = ""; for (var ci = 0; ci < pl.compaction.length; ci += Math.max(1, Math.floor(pl.compaction.length / 8))) cmp += Math.round(pl.compaction[ci] * 100) + ","; }
    var sig = look + Math.round(pl.x0) + "," + Math.round(pl.x1) + "," + Math.round(pl.baseY) + "," + rs + "," + bp + ":" + sum.toFixed(2) + ":" + mx.toFixed(2) + ":" + weighted.toFixed(1) + "|" + ds + "|" + cmp;
    pileSigPrev[pi] = { look: look, nums: nums, sig: sig };
    return sig;
  }
  function syncPiles(snapshot) {
    if (snapshot && snapshot.appearance) appearance = snapshot.appearance;
    if (!pileMesh) return;
    var look = appearance + "@" + renderDpr + "|", dirty = [], any = false, p;
    for (p = 0; p < snapshot.piles.length; p++) {
      var sig = pileSig(snapshot.piles[p], look, p);
      if (sig !== lastPileSigs[p]) { dirty.push(true); any = true; lastPileSigs[p] = sig; } else dirty.push(false);
    }
    lastPileSigs.length = snapshot.piles.length;
    if (pileSigPrev.length > snapshot.piles.length) pileSigPrev.length = snapshot.piles.length;
    if (!any) return;
    pileMesh.update(snapshot.piles, appearance, renderDpr, 0, dirty);   /* 厚度上限由每个雪面自带的 maxDepth 决定 */
    var ms = pileMesh.stats();
    stats.pileMode = ms.mode; stats.pileUploads = ms.uploads; stats.pileVertices = ms.vertices; stats.pileTriangles = ms.triangles;
    stats.pileIndexUploads = ms.indexUploads; stats.pileVertexUploads = ms.vertexUploads; stats.pileUploadBytes = ms.uploadBytes; stats.pileGlsl = ms.glsl;
    /* SnowFX 5.2 R2：背景／前景丘层与主体同一份内容签名（dirty）——主体没变的面两层都不重建、不上传。 */
    if (duneLayers && typeof duneLayers.update === "function") duneLayers.update(snapshot.piles, appearance, renderDpr, dirty);
  }
  /* SnowFX 5.2 R2：渲染列表项 → 纯数据（数值／字符串／布尔原样，嵌套数组递归，类型化数组转普通数组；函数不带出）。 */
  function r2Plain(item) {
    var out = {}, k, v;
    if (!item || typeof item !== "object") return item;
    for (k in item) {
      v = item[k];
      if (typeof v === "number" || typeof v === "string" || typeof v === "boolean" || v === null) out[k] = v;
      else if (Array.isArray(v)) out[k] = v.map(r2Plain);
      else if (ArrayBuffer.isView(v)) out[k] = Array.prototype.slice.call(v, 0, Math.min(v.length, 64));
    }
    return out;
  }
  /* SnowFX 5.2 R2 · 表面效果层：车辙（30）→ 雪崩（29）→ 雪檐（28）。三个 Graphics 常驻在雪面网格之上的
   * surfaceFx 容器里（材质档降级画法找的是雪堆层里的 Graphics，不混进去）；各自的分片不在时整段跳过。
   * 没画过的那一帧不 clear——空 Graphics 的 clear 虽不上传，但也没必要每帧走一遍。 */
  var surfaceFxOpts = { appearance: "", light: false, dpr: 1, clock: 0 };   /* SnowFX 5.2 R2（性能）：逐帧复用 */
  function syncSurfaceFx(snapshot) {
    if (!surfaceFx) return;
    /* SnowFX 5.2 R2（性能）：opts 每帧都要传给 30／29／28 的画法（它们只读字段、不持有引用），逐帧复用。 */
    var opts = surfaceFxOpts;
    opts.appearance = appearance; opts.light = appearance === "light"; opts.dpr = renderDpr; opts.clock = animTime;
    /* 「画过没有」记在 fxDrawn 上（不用 mpmGfx 的 didDraw——那个名字被夹具当成 MPM 图元的探针，别撞名）。 */
    if (rutGfx) {
      var rutDrawn = typeof raxSnowRutsDraw === "function" && snapshot.ruts && snapshot.ruts.length ? raxSnowRutsDraw(rutGfx, snapshot.ruts, opts) === true : false;
      if (!rutDrawn && rutGfx.fxDrawn) { rutGfx.clear(); rutGfx.fxDrawn = false; } else rutGfx.fxDrawn = rutDrawn;
    }
    if (avalancheGfx) {
      var avDrawn = typeof raxSnowAvalancheDraw === "function" && snapshot.avalanches && snapshot.avalanches.length ? raxSnowAvalancheDraw(avalancheGfx, snapshot.avalanches, opts) === true : false;
      if (!avDrawn && avalancheGfx.fxDrawn) { avalancheGfx.clear(); avalancheGfx.fxDrawn = false; } else avalancheGfx.fxDrawn = avDrawn;
    }
    if (corniceGfx) {
      var coDrawn = typeof raxSnowCorniceDraw === "function" && snapshot.cornices && snapshot.cornices.length ? raxSnowCorniceDraw(corniceGfx, snapshot.cornices, opts) === true : false;
      if (!coDrawn && corniceGfx.fxDrawn) { corniceGfx.clear(); corniceGfx.fxDrawn = false; } else corniceGfx.fxDrawn = coDrawn;
    }
  }
  function syncFlakes(snapshot) {
    var vw = (snapshot.viewport && snapshot.viewport.width) || (host.viewport && host.viewport.width) || 1280;
    var vh = (snapshot.viewport && snapshot.viewport.height) || (host.viewport && host.viewport.height) || 745;
    /* SnowTale textures already carry the warm-white core + warm-gold halo, so the sprite tint is
     * neutral white (light theme keeps a cooler tint for readability on a pale background).
     * SnowFX 5.2 R3：深色主题的远／中景 tint 从蓝灰（0xcadbf2／0xeef4ff）提到近白（0xf3f7ff／0xf9fcff）——远层 tint × 纹理
     * 外圈蓝灰 halo × 低 alpha 三重相乘，在暗底上读作「灰色碎屑／灰棉絮」；距离感交给尺寸、alpha 与景深，不再靠灰色调。
     * 浅色主题不动（白底上的雪花要靠冷灰才看得见）。 */
    var tintFar = appearance === "light" ? 0x8aa3be : 0xf3f7ff;
    var tintMid = appearance === "light" ? 0x7692b2 : 0xf9fcff;
    var tintNear = appearance === "light" ? 0x6785a8 : 0xffffff;
    var lightAlphaMul = appearance === "light" ? 1.18 : 1.0;
    var visibleFlakes = 0, crystalCount = 0, flocCount = 0, softCount = 0, bokehCount = 0, streakCount = 0;
    /* Snowplow headlight cone (if active & not diving off a ledge) illuminates snowflakes ahead of the cab. */
    var beamPlow = snapshot.plow && snapshot.plow.vm !== "exiting" && host.surfaces[snapshot.plow.region] ? snapshot.plow : null;
    var beamDir = beamPlow ? (beamPlow.dir === -1 ? -1 : 1) : 0;
    var beamSz = beamPlow && Number.isFinite(beamPlow.scale) && beamPlow.scale > 0 ? beamPlow.scale : 1;
    var beamX = beamPlow ? beamPlow.x + beamDir * 24 * beamSz : 0;
    var beamY = beamPlow && host.surfaces[beamPlow.region] ? (host.surfaces[beamPlow.region].rect.y + host.surfaces[beamPlow.region].rect.height - 13 * beamSz) : 0;
    if (beamPlow && snapshot.piles && snapshot.piles[beamPlow.region]) {
      var bp = zuSnowPlowPose(beamPlow, snapshot.piles[beamPlow.region], host.surfaces[beamPlow.region].rect);
      if (Number.isFinite(bp.floor)) beamY = bp.floor - 13 * beamSz;
    }
    var warmLamps = stats.qualityTier < 2 && snapshot.lamps ? snapshot.lamps : null;
    var warmFire = stats.qualityTier < 2 && snapshot.campfire && snapshot.campfire.lit ? snapshot.campfire : null;
    var warmFlakeBudget = 18;
    var surfs = host.surfaces || [];
    var sv = host.snowViewport || null;
    var hardZones = host.hardZones || [];
    var readingZones = host.readingZones || [];
    /* W2·A04（02-S2「削减不可见飞屑」）：被完全遮挡承载面上的飞屑不进绘制批次——39 的区域削减判定，
     * 每帧一次；没有任何全遮挡面时主循环零额外开销。物理计数保留（stats.totalFlakes 仍是快照全长），
     * 遮挡撤掉下一帧自动回批。 */
    var occlFlags = typeof raxSnowSurfaceOcclusion === "function" ? raxSnowSurfaceOcclusion(surfs) : null;
    var anyOccluded = false;
    if (occlFlags) for (var oc = 0; oc < occlFlags.length; oc++) if (occlFlags[oc]) { anyOccluded = true; break; }
    function insideOccludedSurface(x, y) {
      if (!anyOccluded) return false;
      for (var r = 0; r < surfs.length; r++) {
        if (!occlFlags[r]) continue;
        var s = surfs[r], q = s.rect;
        if (x < q.x || x > q.x + q.width) continue;
        if (s.raised && x >= s.raised.left && x <= s.raised.right) {
          var rTop = Math.min(q.y, s.raised.y - 48);
          if (y >= rTop && y <= s.raised.y) return true;
          continue;
        }
        if (y >= q.y && y <= q.y + q.height) return true;
      }
      return false;
    }
    function smoothstep(e0, e1, x) {
      if (e1 <= e0) return x >= e1 ? 1 : 0;
      var t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    }
    function signedDist(fx, fy, ext, q) {
      var dx = Math.max(q.x - (fx + ext), (fx - ext) - (q.x + q.width));
      var dy = Math.max(q.y - (fy + ext), (fy - ext) - (q.y + q.height));
      return dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy);
    }
    function insideAnySurface(x, y) {
      for (var r = 0; r < surfs.length; r++) {
        var s = surfs[r], q = s.rect;
        if (x < q.x || x > q.x + q.width) continue;
        if (s.raised && x >= s.raised.left && x <= s.raised.right) {
          var rTop = Math.min(q.y, s.raised.y - 48);
          if (y >= rTop && y <= s.raised.y) return true;
          continue;
        }
        if (y >= q.y && y <= q.y + q.height) return true;
      }
      return false;
    }
    for (var gi = 0; gi < 9; gi++) gridAcc[gi] = 0;
    var dpr = Math.max(1, Math.min(2, renderDpr || 1));
    var instanced = flakePath === "instanced" && !!ensureFlakeBatch();
    if (instanced) { flakeInst.farN = 0; flakeInst.nearN = 0; }
    /* F2：实际速度（相邻帧位移估计，39 的共享函数）——先于一切裁剪更新，保持下标对齐。 */
    var motion = raxSnowFlakeMotion(flakeTrack, snapshot.flakes, frameDt);
    var farCount = 0, midCount = 0, nearCount = 0;
    for (var i = 0; i < snapshot.flakes.length; i++) {
      var f = snapshot.flakes[i];
      /* W4·A04：simple 档只保留远景＋中景两层——近层片不进批次（物理与计数口径不动）。 */
      if (detailSimple && f.layer === 2) continue;
      var vx2 = motion[i * 2] || 0, vy2 = motion[i * 2 + 1] || 0;
      var speed2 = Math.sqrt(vx2 * vx2 + vy2 * vy2);
      if (sv) {
        if (f.x < sv.x || f.x > sv.x + sv.width || f.y < sv.y || f.y > sv.y + sv.height) continue;
        if (insideOccludedSurface(f.x, f.y)) continue;
      } else {
        if (!insideAnySurface(f.x, f.y)) continue;
        if (insideOccludedSurface(f.x, f.y)) continue;
      }
      var diam = Number.isFinite(f.diameter) && f.diameter > 0 ? f.diameter : (f.layer === 0 ? 1.2 : f.layer === 1 ? 2.6 : 4.8);
      if (f.layer === 2) diam = Math.min(26, diam * RAX_FLAKE_NEAR_VIS_BOOST);   /* 渲染口径极近景（见常量注释） */
      var renderedPx = diam * dpr;
      var kind = f.vKind || (f.sparkle ? "crys" : f.layer === 0 ? "soft" : "floc");
      if (kind === "crys" && renderedPx < 11.5) kind = "floc";
      if (kind !== "soft" && renderedPx < 3.8) kind = "soft";
      /* F2：三段连续深度 z（远 0.5–8px 偏暗、中 8–16px 清晰、近 16–28px 大颗）。近层虚焦是连续带：
       * 直径 ≥14px 起 bokeh 量 >0（选档过渡）、22px 完全虚焦；快速粉雪／聚合映射沿速度方向的
       * 预烘焙拖影（冰晶保留旋转与闪烁，不拖也不虚）。alpha 与柔度都随 z 连续，无开关跳变。 */
      var zNorm = raxSnowFlakeZ(diam);
      var streakAngle = 0, streakStretch = 1, bokehAmt = 0;
      if (f.layer === 2) {
        /* 冰晶不虚焦（规格：保留旋转与闪烁）——直径放大也不让它越过 bokeh 起点。 */
        bokehAmt = (kind === "crys" || f.sparkle) ? 0 : raxSnowBokehAmount(diam);
        if (bokehAmt > 0) kind = "bokeh";
        else if (kind !== "crys" && speed2 > RAX_FLAKE_STREAK_SPEED) {
          kind = "streak";
          streakAngle = Math.atan2(vy2, vx2);
          streakStretch = raxSnowStreakStretch(speed2);
        }
      } else if (f.layer === 1 && kind !== "crys" && speed2 > 260) {
        /* SnowFX 5.0（goal 6.5）：中层高速片也映射短档拖影（阈值 260 比近层 170 高、增益 0.6 压短）——
         * 阵风扫过时中层成片横飞的「雪片拉丝」而不是雨丝；冰晶保留旋转不拖。 */
        kind = "streak";
        streakAngle = Math.atan2(vy2, vx2);
        streakStretch = 1 + Math.min(0.55, (speed2 - 260) * 0.6 / 380);
      }
      var vCount = RAX_FLAKE_KIND_VARIANTS[kind] || 4;
      var vIdx;
      if (kind === "bokeh") vIdx = raxSnowBokehTier(bokehAmt);
      else if (kind === "streak") vIdx = ((Number.isInteger(f.variant) ? Math.abs(f.variant) : 0) % 2) + raxSnowStreakTier(speed2) * 2;
      else vIdx = ((Number.isInteger(f.variant) ? Math.abs(f.variant) : 0) + Math.floor((f.phase || 0) * vCount / 6.2832)) % vCount;
      var byKind = flakeMetaCache[kind] || (flakeMetaCache[kind] = []);
      var meta = byKind[vIdx] || (byKind[vIdx] = assets.flakeMeta("flake." + kind + "." + vIdx));
      /* The atlas cell is much larger than the painted puff, so baseScale maps the physics
       * diameter onto the baked bright body via coreFrac（40 里每变体自带）；
       * crys 另乘 draw＝0.8——晶体只应小朵出现。 */
      var baseScale = diam / Math.max(1, meta.cell * meta.coreFrac) * 1.9;
      if (meta.draw && meta.draw !== 1) baseScale *= meta.draw;
      var ext = Math.max(diam * 0.62, 1.5);
      var visWeight = 1;
      if (hardZones.length) {
        var minHard = Infinity;
        for (var h = 0; h < hardZones.length; h++) {
          var hd = signedDist(f.x, f.y, ext, hardZones[h]);
          if (hd < minHard) minHard = hd;
          if (minHard <= 0) break;
        }
        if (minHard <= 0) continue;
        visWeight *= smoothstep(0, 8, minHard);
      }
      if (readingZones.length) {
        var minRead = Infinity;
        for (var r2 = 0; r2 < readingZones.length; r2++) {
          var rd = signedDist(f.x, f.y, ext, readingZones[r2]);
          if (rd < minRead) minRead = rd;
        }
        var feather = f.layer === 0 ? 8 : f.layer === 1 ? 13 : 16;
        var rf = smoothstep(0, feather, minRead);
        visWeight *= f.layer === 0 ? (0.08 + 0.92 * rf) : rf;
      }
      if (visWeight <= 0.015) continue;
      var scaleX = baseScale, scaleY = baseScale, tumbleLight = 1;
      if (kind === "streak") {
        /* F2：拖影沿实际速度方向——实例批的 cos/sin 旋转＋scaleX 拉伸（长轴是子帧的 +x），零额外成本。 */
        scaleX = baseScale * streakStretch;
      } else if (f.layer > 0) {
        /* SnowFX 5.0（goal 6.4）：翻滚 → 双轴投影面积＋亮度连续变化——投影宽度吃 proj（椭圆度 q 压短轴）、
         * 投影高度吃正交主轴 projY，亮度跟受光面积（proj）走；相位由 tumblePhase 连续推进（物理层积分），
         * 不再是固定周期的正弦闪烁。 */
        var ph = f.tumblePhase || 0;
        var q = Number.isFinite(f.tumbleQ) ? f.tumbleQ : 0.56;
        var cosP = Math.cos(ph), sinP = Math.sin(ph);
        var proj = Math.sqrt(cosP * cosP + q * q * sinP * sinP);
        var projY = Math.sqrt(sinP * sinP + q * q * cosP * cosP);
        scaleX = baseScale * proj;
        scaleY = baseScale * (0.80 + 0.20 * projY);
        tumbleLight = 0.86 + 0.14 * proj;
      }
      var baseA = Number.isFinite(f.alphaBase) ? f.alphaBase : (f.layer === 0 ? 0.36 : f.layer === 1 ? 0.65 : 0.56);
      /* SnowTale applyVerticalFade (SnowScene.swift:1748-1757): hNorm = 1 - y/H (Swift y is
       * bottom-up), fade = 0.45 + 0.55*min(1, hNorm/0.75); size and alpha both scale by it, and
       * crystals twinkle tw = 0.62+0.38*sin(4.2t+3*phase). The 18px top entry fade is kept only
       * as a spawn softness so flakes never pop in at the viewport edge.
       * SnowFX 4.1 · F2：亮度另乘 (0.88 + 0.24·z)——深度越近越亮的连续映射，无档位跳变。 */
      var svTop = sv ? sv.y : 0, svHeight = sv ? Math.max(1, sv.height) : Math.max(1, vh);
      var hNorm = Math.max(0, Math.min(1, 1 - (f.y - svTop) / svHeight));
      var fade = 0.45 + 0.55 * Math.min(1, hNorm / 0.75);
      /* SnowFX 5.0（goal 6.4）：降低持续正弦闪烁——晶体微闪幅度 0.38→0.20、频率 4.2→3.1，
       * 亮度主体让给翻滚投影姿态（tumbleLight）；相位仍逐片去同步。 */
      var twinkle = kind === "crys" ? 0.80 + 0.20 * Math.sin(animTime * 3.1 + (f.phase || 0) * 3) : 1;
      var topFade = sv ? smoothstep(sv.y - 2, sv.y + 18, f.y) : 1;
      scaleX *= fade; scaleY *= fade;
      /* SnowFX 5.2 R3：深度亮度项 (0.88＋0.24·z) → (0.94＋0.18·z)：远层最低 alpha 从 ≈0.14 抬到 ≈0.15 以上且不再叠灰，近远差仍由 z 表达。 */
      var alpha = Math.max(0, Math.min(1.0, baseA * lightAlphaMul * tumbleLight * twinkle * fade * visWeight * topFade * (0.94 + 0.18 * zNorm)));
      if (beamPlow && f.layer > 0) {
        var bx = (f.x - beamX) * beamDir;
        if (bx > 4 * beamSz && bx < 84 * beamSz) {
          var halfCone = (8 + bx * 0.26) * beamSz;
          if (Math.abs(f.y - beamY) < halfCone) {
            alpha = Math.min(1.0, alpha * 1.28);
            scaleX *= 1.08; scaleY *= 1.08;
          }
        }
      }
      /* Warm golden/amber glow on snowflakes drifting past streetlamps or a lit campfire */
      if (f.layer > 0 && ambientFxGfx && warmFlakeBudget > 0 && (warmLamps || warmFire)) {
        var warmColor = 0;
        if (warmLamps) {
          for (var wl = 0; wl < warmLamps.length; wl++) {
            var lp = warmLamps[wl], ldx = f.x - lp.x, ldy = f.y - (lp.y - 46);
            if (ldx * ldx + ldy * ldy < 46 * 46) { warmColor = 0xffe49e; break; }
          }
        }
        if (!warmColor && warmFire) {
          var fdx = f.x - warmFire.x, fdy = f.y - (warmFire.y - 22);
          if (fdx * fdx + fdy * fdy < 58 * 58) warmColor = 0xffb36b;
        }
        if (warmColor) {
          alpha = Math.min(1.0, alpha * 1.22);
          emitAmbDot(f.x, f.y, Math.max(2.2, diam * 0.85), Math.max(2.2, diam * 0.85), warmColor, Math.min(0.65, alpha * 0.58), "add");
          warmFlakeBudget--;
        }
      }
      if (kind === "streak") alpha *= 0.85;   /* 拖影长条压暗一档，避免亮线感 */
      else if (kind === "bokeh") alpha *= 0.95 - 0.18 * bokehAmt;   /* SnowFX 5.0（goal 6.3）：虚焦量越大越压能量——极近景大雪花不形成刺眼白斑 */
      if (alpha <= 0.012) continue;
      var isNear = f.layer === 2;
      if (instanced) {
        /* 与 Sprite 分支同一组数值：位置、旋转（远层不转）、层染色、透明度；UV／子帧尺寸直接取
         * 图集元数据（frame / source 逻辑尺寸）——instanced 路径不建任何子帧 Texture。 */
        var rot = kind === "streak" ? streakAngle : f.layer === 0 ? 0 : (f.rotation || 0), uv = metaUv(meta) || [0, 0, 1, 1];
        var fr = meta.frame;
        var fw = fr && fr.w > 0 ? fr.w : 64, fh = fr && fr.h > 0 ? fr.h : 64;   /* 子帧缺省按 64 格 */
        var buf = isNear ? flakeInst.near : flakeInst.far, st = flakeBatch.stride;
        var cnt = isNear ? (flakeInst.nearN = flakeInst.nearN + 1) : (flakeInst.farN = flakeInst.farN + 1);
        if (cnt * st > buf.length) {   /* 容量不够就翻倍：Sprite 池没有上限，两条路径的可见片数要一致 */
          var bigger = new Float64Array(buf.length * 2); bigger.set(buf);
          buf = isNear ? (flakeInst.near = bigger) : (flakeInst.far = bigger);
        }
        var o = (cnt - 1) * st;
          buf[o] = f.x; buf[o + 1] = f.y; buf[o + 2] = scaleX * fw; buf[o + 3] = scaleY * fh;
          buf[o + 4] = Math.cos(rot); buf[o + 5] = Math.sin(rot); buf[o + 6] = alpha; buf[o + 7] = f.layer;
          buf[o + 8] = uv[0]; buf[o + 9] = uv[1]; buf[o + 10] = uv[2]; buf[o + 11] = uv[3];
      } else {
        /* sprite 路径才按需惰性创建子帧 Texture（缓存到 meta，同一 variant 只建一次）。 */
        var tex = meta.tex || (meta.tex = assets.get("flake." + kind + "." + vIdx) || assets.get("flake.soft"));
        var sp = getSprite(isNear ? pools.crystalFlakes : pools.softFlakes, isNear ? layers.snowNear : layers.snowFar, tex);
        sp.position.set(f.x, f.y);
        sp.scale.set(scaleX, scaleY);
        sp.rotation = kind === "streak" ? streakAngle : f.layer === 0 ? 0 : (f.rotation || 0);
        sp.tint = f.layer === 0 ? tintFar : f.layer === 1 ? tintMid : tintNear;
        sp.alpha = alpha;
      }
      visibleFlakes++;
      if (f.layer === 0) farCount++; else if (f.layer === 1) midCount++; else nearCount++;
      if (kind === "crys") crystalCount++;
      else if (kind === "floc") flocCount++;
      else if (kind === "bokeh") bokehCount++;
      else if (kind === "streak") streakCount++;
      else softCount++;
      var gx = Math.min(2, Math.max(0, Math.floor((f.x / Math.max(1, vw)) * 3)));
      var gy = Math.min(2, Math.max(0, Math.floor((f.y / Math.max(1, vh)) * 3)));
      gridAcc[gy * 3 + gx] += visWeight;
    }
    stats.visibleFlakes = visibleFlakes; stats.crystalCount = crystalCount; stats.flocCount = flocCount; stats.softCount = softCount;
    stats.farCount = farCount; stats.midCount = midCount; stats.nearCount = nearCount;
    stats.bokehCount = bokehCount; stats.streakCount = streakCount;
    stats.totalFlakes = snapshot.flakes.length;
    stats.flakePath = instanced ? "instanced" : "sprite";
    if (instanced) {
      var st = flakeBatch.stride;
      flakeBatch.setTints(tintFar, tintMid, tintNear);
      stats.flakeInstances = flakeBatch.update({ far: flakeInst.far.subarray(0, flakeInst.farN * st), near: flakeInst.near.subarray(0, flakeInst.nearN * st) });
    } else stats.flakeInstances = 0;
  }
  /* ── W4·A04：前景层（第四层）＋雪面点缀（都只在 rich 档、档位 <2 时出画） ──
   * 前景层：纯表现的状态机（39 共享件），偶发大虚焦片，边缘带、≤2 片、随风、过灯轻反射、落地碎雪；
   * 字区／硬区按几何降透明（不读任何文本）。物理计数与账本完全不涉及。 */
  function syncForeground(snapshot) {
    stats.foregroundFlakes = 0;
    if (!detailRich || !layers || !assets || stats.qualityTier >= 2) return;
    if (!fgState) fgState = typeof raxSnowForegroundCreate === "function" ? raxSnowForegroundCreate() : null;
    if (!fgState) return;
    var vw = (snapshot.viewport && snapshot.viewport.width) || (host.viewport && host.viewport.width) || 1280;
    var vh = (snapshot.viewport && snapshot.viewport.height) || (host.viewport && host.viewport.height) || 745;
    var wNow = snowWind(), lights = [];
    if (stats.qualityTier < 2 && snapshot.lamps) for (var li = 0; li < snapshot.lamps.length; li++) lights.push({ x: snapshot.lamps[li].x, y: snapshot.lamps[li].y - 46, r: 46 });
    if (stats.qualityTier < 2 && snapshot.campfire && snapshot.campfire.lit) lights.push({ x: snapshot.campfire.x, y: snapshot.campfire.y - 22, r: 58 });
    var env = { width: vw, height: vh, wind: wNow && Number.isFinite(wNow.x) ? wNow.x : 0,
      tops: fgTopList(snapshot), hard: host.hardZones || [], reading: host.readingZones || [], lights: lights };
    var flakes = raxSnowForegroundStep(fgState, frameDt, env);
    var fgTex = assets.get("flake.bokeh.0");
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      if (!(f.alpha > 0.012) || !fgTex) continue;
      var sp = getSprite(pools.fgFlakes, layers.snowFar, fgTex);
      sp.position.set(f.x, f.y);
      sp.width = f.diam * 2.1; sp.height = f.diam * 2.1;
      sp.tint = appearance === "light" ? 0x8aa3be : 0xffffff;
      sp.alpha = f.alpha;
      if (f.warm > 0.05) emitAmbDot(f.x, f.y, f.diam * 0.5, f.diam * 0.5, 0xffd9a0, Math.min(0.4, f.alpha * 0.8 * f.warm), "add");
    }
    for (var c = 0; c < fgState.crumbs.length; c++) {
      var cr = fgState.crumbs[c];
      if (!inHardZone(cr.x, cr.y)) emitAmbDot(cr.x, cr.y, cr.r, cr.r, 0xf4f9ff, 0.62);
    }
    stats.foregroundFlakes = flakes.length;
  }
  /* 雪面顶层点缀（rich）：稀疏晶闪＋顶部蓬松高光。世界锚定哈希定位（同雪面不逐帧跳动），
   * 只读渲染借阅的 heights，不触发任何网格重传（脏区口径不变）。 */
  function syncSurfaceAccents(snapshot) {
    if (!detailRich || !ambientFxGfx || stats.qualityTier >= 2 || !snapshot || !snapshot.piles) return;
    var clock = snowClock();
    for (var p = 0; p < snapshot.piles.length; p++) {
      var list = typeof raxSnowSurfaceAccents === "function" ? raxSnowSurfaceAccents(snapshot.piles[p], fgAccents) : null;
      if (!list) continue;
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        if (inHardZone(a.x, a.y)) continue;
        if (a.kind === "glint") {
          var tw = Math.max(0, Math.sin(clock * 0.9 + a.ph));
          if (tw > 0.25) emitAmbDot(a.x, a.y, 1.5 + tw * 0.9, 1.5 + tw * 0.9, 0xd1f0ff, a.a * tw, "add");
        } else {
          emitAmbDot(a.x, a.y, 2.6, 1.7, 0xf6fafe, a.a * (0.7 + 0.3 * Math.sin(clock * 0.5 + a.ph)));
        }
      }
    }
  }
  /* 接触阴影（SnowFX v2 · S5）：落点清单与 Canvas2D 共用（39-snow-display），所有落点共用一张 shadow.soft 纹理。 */
  var meteorTrack = Object.create(null);
  function syncShadows(snapshot) {
    var look = RAX_SNOW_CONTACT_LOOK[appearance === "light" ? "light" : "dark"], tex = assets.get("shadow.soft");
    if (!tex) return;
    raxSnowContactList(snapshot, host, contactBuf);
    if (typeof raxSnowFootprintList === "function") raxSnowFootprintList(snapshot, contactBuf);   /* F11 脚印走同一张软阴影纹理 */
    for (var i = 0; i < contactBuf.length; i++) {
      var c = contactBuf[i], sp = getSprite(pools.shadows, layers.shadows, tex, 0.5, 0.5);
      sp.position.set(c[0], c[1]); sp.width = c[2] * 2; sp.height = c[3] * 2; sp.tint = look.tint; sp.alpha = look.alpha * c[4];
    }
  }
  function syncTrees(snapshot) {
    var seen = Object.create(null);
    var baseTex = assets.get("tree.base"), starTex = assets.get("tree.star"), bulbTex = assets.get("bulb.glow");
    (snapshot.trees || []).forEach(function (tree) {
      var surface = host.surfaces[tree.region];
      if (!surface || surface.rect.width < 18) return;
      seen[tree.id] = true;
      var node = treeNodes[tree.id];
      if (!node) {
        var box = new Pixi.Container();
        var base = new Pixi.Sprite(baseTex); base.anchor.set(0.5, 86 / 88); box.addChild(base);
        var orns = ORNAMENTS.map(function (o) {
          var glow = new Pixi.Sprite(bulbTex); glow.anchor.set(0.5); glow.position.set(o[0], -o[1]); glow.tint = o[2]; glow.blendMode = "add"; glow.width = 11; glow.height = 11;
          var dot = new Pixi.Graphics(); dot.circle(o[0], -o[1], 2.3).fill({ color: o[2], alpha: 1 });
          box.addChild(glow); box.addChild(dot);
          return { glow: glow, dot: dot };
        });
        var hung = [];
        for (var hi = 0; hi < 9; hi++) {
          var hs = new Pixi.Sprite(assets.get("gift." + (hi % 4)));
          hs.anchor.set(0.5); hs.position.set(HANG_SLOTS[hi][0], -HANG_SLOTS[hi][1]); hs.visible = false;
          box.addChild(hs); hung.push(hs);
        }
        var star = new Pixi.Sprite(starTex); star.anchor.set(0.5); star.position.set(0, -76); box.addChild(star);
        layers.trees.addChild(box);
        node = treeNodes[tree.id] = { box: box, orns: orns, hung: hung, star: star };
      }
      var pose = raxSnowTreePose(tree, surface.rect), sc = pose.sc;
      var wNow = snowWind(), wx = wNow && Number.isFinite(wNow.x) ? wNow.x : 0;
      var windBias = Math.max(-0.028, Math.min(0.028, wx * 0.00018));
      var windSway = windBias + Math.sin(animTime * (1.8 + Math.min(1.5, Math.abs(wx) * 0.005)) + (tree.phase || 0)) * (0.012 + Math.min(0.022, Math.abs(wx) * 0.0001));
      var sway = snapshot.treeDrop && snapshot.treeDrop.id === tree.id ? Math.sin(snapshot.treeDrop.elapsed * 8) * 0.08 :
        tree.shakeT > 0 ? Math.sin(tree.shakeT * 38) * 0.11 * (tree.shakeT / 0.36) : windSway;
      var tx = pose.x;
      /* SnowTale clearTreesOneByOne: 0.24s scale->0.05 + rotate 0.55 + fade, 0.18s stagger. */
      var removeK = tree.removingT !== null && tree.removingT !== undefined && tree.removingT > 0
        ? Math.min(1, tree.removingT / 0.24) : 0;
      node.box.position.set(tx, tree.baseY);
      node.box.scale.set(sc * (1 - 0.95 * removeK), sc * (1 - 0.95 * removeK));
      node.box.rotation = sway + 0.55 * removeK;
      node.box.alpha = 1 - removeK;
      var sleighBoost = snapshot.sleigh ? 0.16 : 0;
      for (var oi = 0; oi < node.orns.length; oi++) {
        var period = 1.1 + (oi % 3) * 0.36;
        var oa = Math.min(1, 0.25 + 0.70 * (0.5 + 0.5 * Math.sin(animTime * Math.PI * 2 / period + (tree.phase || 0) + oi * 0.9)) + sleighBoost);
        node.orns[oi].glow.alpha = oa; node.orns[oi].dot.alpha = Math.min(1, 0.5 + oa * 0.5);
      }
      var ss = 1.04 + 0.10 * Math.sin(animTime * Math.PI / 0.9 + (tree.phase || 0));
      node.star.scale.set(ss, ss);
      node.star.alpha = 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(animTime * 2.4 + (tree.phase || 0)));
      /* Occasional snow powder drifting off tree boughs during strong gusts or shaking */
      if (ambientFxGfx && stats.qualityTier < 2 && removeK === 0 && (Math.abs(wx) > 45 || tree.shakeT > 0)) {
        for (var ts = 0; ts < 2; ts++) {
          var tst = ((animTime * 1.1 + ts * 0.51 + (tree.phase || 0)) % 1);
          var tsx = tx + ((ts ? 14 : -12) + wx * 0.08 * tst) * sc;
          var tsy = tree.baseY - (52 - tst * 44 - ts * 8) * sc;
          var tsa = Math.sin(tst * Math.PI) * 0.7;
          if (tsa > 0.05) emitAmbDot(tsx, tsy, 1.3 * sc, 1.3 * sc, 0xf4f9ff, tsa);
        }
      }
      /* Subtle warm under-tree glow on snow (low priority 0) + soft breathing star halo */
      if (removeK === 0) {
        requestLight(tx, tree.baseY - 4, 86 * sc, 24 * sc, 0xffd27a, appearance === "light" ? 0.05 : 0.12, 0);
        if (stats.qualityTier < 2) {
          var starGlowA = 0.34 + 0.16 * Math.sin(animTime * 2.4 + (tree.phase || 0));
          emitAmbDot(tx + Math.sin(sway) * 76 * sc, tree.baseY - Math.cos(sway) * 76 * sc, 10.5 * sc, 10.5 * sc, 0xffe484, starGlowA, "add");
        }
      }
      var list = tree.hungGifts || [];
      for (var h = 0; h < 9; h++) {
        var hsp = node.hung[h];
        if (h < list.length) {
          var item = list[h], pop = item.popT > 0 ? 1 + (item.popT / 0.24) * 0.33 : 1;
          hsp.texture = assets.get("gift." + (item.style % 4));
          hsp.scale.set(0.54 * pop, 0.54 * pop);
          hsp.rotation = windSway * 2.4 + Math.sin(animTime * 2.2 + (tree.phase || 0) + h * 1.1) * 0.05;
          hsp.visible = true;
        } else hsp.visible = false;
      }
    });
    Object.keys(treeNodes).forEach(function (id) {
      if (!seen[id]) { treeNodes[id].box.destroy({ children: true }); delete treeNodes[id]; }
    });
  }
  function syncBallsAndSnowmen(snapshot) {
    var bodyTex = assets.get("snowball.body"), speckTex = assets.get("snowball.specks");
    function draw3DBall(x, y, r, rot) {
      var b = getSprite(pools.balls, snowmanLayer, bodyTex);
      b.position.set(x, y); b.width = r * 2; b.height = r * 2; b.rotation = 0; b.alpha = 1;
      var s = getSprite(pools.balls, snowmanLayer, speckTex);
      s.position.set(x, y); s.width = r * 2; s.height = r * 2; s.rotation = rot || 0; s.alpha = 0.95;
    }
    (snapshot.balls || []).forEach(function (ball) {
      draw3DBall(ball.x, ball.y, ball.radius, ball.rotation);
      /* Tiny snow spray trailing behind fast-rolling grounded snowballs */
      if (ambientFxGfx && stats.qualityTier < 2 && ball.grounded && Math.abs(ball.vx || 0) > 25) {
        var bDir = ball.vx > 0 ? -1 : 1;
        for (var bs = 0; bs < 2; bs++) {
          var bt = ((animTime * 5.2 + bs * 0.48 + (ball.id || 0) * 0.23) % 1);
          var bx = ball.x + bDir * (ball.radius * 0.7 + bt * 10);
          var by = ball.y + ball.radius * 0.65 - Math.sin(bt * Math.PI) * 5.5;
          emitAmbDot(bx, by, 1.1 + (1 - bt) * 0.8, 1.1 + (1 - bt) * 0.8, 0xf4f9ff, (1 - bt) * 0.72);
        }
      }
    });
    snowmanGfx.clear();
    (snapshot.snowmen || []).forEach(function (man) {
      var radii = man.masses.map(function (m) { return Math.sqrt(m / (Math.PI * 0.7)); });
      var ys = [], y = man.bottomY, prev = 0;
      var bounce = man.wobbleT > 0 ? Math.abs(Math.sin(man.wobbleT * 24)) * 4 * (man.wobbleT / 0.45) : 0;
      radii.forEach(function (r, idx) { if (idx) y -= prev + r * 0.82; ys.push(y - bounce); prev = r; });
      radii.forEach(function (r, idx) { draw3DBall(man.x, ys[idx], r, idx * 1.1); });
      /* W4·A04（rich）：雪人闲置小动作的相位（39 共享件）——挥手抬右臂、整理围巾抬围巾尾；窗口外恒回零，
       * 幅度有界；wobble（刚堆好／被打中）期间不叠加。 */
      var manIdle = detailRich && man.wobbleT <= 0 && typeof raxSnowManIdle === "function" ? raxSnowManIdle(snowClock(), man.id) : null;
      if (radii.length >= 2) {
        var B = radii[1], by = ys[1];
        [-1, 1].forEach(function (sx) {
          var shX = man.x + sx * B * 0.85, shY = by - B * 0.15, tipX = man.x + sx * B * 1.75, tipY = by - B * 0.65;
          var fkX = man.x + sx * B * 1.4, fkY = by - B * 0.45, fk2X = man.x + sx * B * 1.55, fk2Y = by - B * 0.85;
          if (manIdle && sx === 1) {
            /* 波峰相位 → 绕肩的相对转角（振幅即上限；wave=0 时恒等） */
            var ang = -RAX_SNOW_MAN_WAVE_AMP * (0.6 * manIdle.wave + 0.4 * manIdle.waveSwing);
            var ca = Math.cos(ang), sa = Math.sin(ang);
            var rt = function (px, py) { var dx = px - shX, dy = py - shY; return [shX + dx * ca - dy * sa, shY + dx * sa + dy * ca]; };
            var t2 = rt(tipX, tipY), f2 = rt(fkX, fkY), f3 = rt(fk2X, fk2Y);
            tipX = t2[0]; tipY = t2[1]; fkX = f2[0]; fkY = f2[1]; fk2X = f3[0]; fk2Y = f3[1];
          }
          snowmanGfx.moveTo(shX, shY).lineTo(tipX, tipY);
          snowmanGfx.moveTo(fkX, fkY).lineTo(fk2X, fk2Y);
        });
        snowmanGfx.stroke({ width: Math.max(1.2, B * 0.09), color: 0x6b4729, cap: "round" });
        for (var btn = 0; btn < 3; btn++) snowmanGfx.circle(man.x, by - B * (0.35 - 0.33 * btn), Math.max(0.8, B * 0.07)).fill({ color: 0x141414 });
      }
      var R = radii[radii.length - 1], hy = ys[ys.length - 1];
      /* Red scarf + fluttering tail */
      snowmanGfx.roundRect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3), R * 0.12).fill({ color: 0xd1292e });
      /* SnowFX 4.1 · F5：围巾尾随共享风场摆动——时间取模拟钟、风取模拟 wind()，与 Canvas2D 同式同相位。 */
      var flutter = raxSnowScarfSwing(snowWind(), snowClock(), man.id);
      var scarfLift = manIdle ? manIdle.scarf * RAX_SNOW_MAN_SCARF_LIFT : 0;
      snowmanGfx.moveTo(man.x + R * 0.3, hy + R * 0.92).lineTo(man.x + R * 0.58, hy + R * 0.92)
        .lineTo(man.x + R * (0.68 - scarfLift * 0.4) + flutter, hy + R * (1.62 - scarfLift))
        .lineTo(man.x + R * (0.40 - scarfLift * 0.4) + flutter, hy + R * (1.62 - scarfLift)).closePath().fill({ color: 0xd1292e });
      /* Eyes (occasional cute blink) + 5-dot coal smile + rosy cheeks near warmth */
      var blinkP = (animTime + (man.id || 0) * 1.9) % 5.8;
      var blinking = blinkP > 5.64;
      if (blinking) {
        snowmanGfx.moveTo(man.x - R * 0.42, hy - R * 0.22).lineTo(man.x - R * 0.18, hy - R * 0.22)
          .moveTo(man.x + R * 0.18, hy - R * 0.22).lineTo(man.x + R * 0.42, hy - R * 0.22)
          .stroke({ width: Math.max(1.0, R * 0.08), color: 0x141414, cap: "round" });
      } else {
        snowmanGfx.circle(man.x - R * 0.3, hy - R * 0.22, Math.max(1, R * 0.09)).fill({ color: 0x141414 });
        snowmanGfx.circle(man.x + R * 0.3, hy - R * 0.22, Math.max(1, R * 0.09)).fill({ color: 0x141414 });
      }
      var smWarm = false;
      var smLamps = snapshot.lamps || [];
      for (var sli = 0; sli < smLamps.length; sli++) if (Math.abs(smLamps[sli].x - man.x) < 48 && Math.abs(smLamps[sli].y - man.bottomY) < 34) { smWarm = true; break; }
      if (!smWarm && snapshot.campfire && snapshot.campfire.lit && Math.abs(snapshot.campfire.x - man.x) < 58 && Math.abs(snapshot.campfire.y - man.bottomY) < 34) smWarm = true;
      if (smWarm) {
        snowmanGfx.circle(man.x - R * 0.48, hy + R * 0.04, Math.max(1.0, R * 0.13)).fill({ color: 0xff8b94, alpha: 0.34 });
        snowmanGfx.circle(man.x + R * 0.48, hy + R * 0.04, Math.max(1.0, R * 0.13)).fill({ color: 0xff8b94, alpha: 0.34 });
      }
      if (man.wobbleT > 0 && ambientFxGfx && stats.qualityTier < 2) {
        var wk = Math.min(1, man.wobbleT / 0.45);
        for (var spk = 0; spk < 4; spk++) {
          var sxD = man.x + (spk - 1.5) * R * 0.75 + Math.sin(man.wobbleT * 18 + spk * 1.7) * 3;
          var syD = hy - R * 0.4 + (1 - wk) * 14 + (spk % 2) * 3;
          emitAmbDot(sxD, syD, 1.3 + (spk % 2) * 0.5, 1.3 + (spk % 2) * 0.5, 0xf4f9ff, wk * 0.85);
        }
      }
      for (var sm = 0; sm < 5; sm++) {
        var sa = Math.PI * (0.2 + 0.15 * sm);
        snowmanGfx.circle(man.x + Math.cos(sa) * R * 0.42, hy + Math.sin(sa) * R * 0.42 + R * 0.05, Math.max(0.7, R * 0.05)).fill({ color: 0x1a1a1a });
      }
      /* Carrot nose */
      snowmanGfx.moveTo(man.x + R * 0.02, hy - R * 0.06).lineTo(man.x + R * 0.78, hy + R * 0.04).lineTo(man.x + R * 0.02, hy + R * 0.12).closePath().fill({ color: 0xf58521 });
      /* Top hat + red ribbon band (subtle idle tilt in the breeze) */
      var brimH = Math.max(2.2, R * 0.22), crownH = R * 0.85, bandH = Math.max(1.6, R * 0.18);
      var hatShift = Math.sin(animTime * 1.4 + (man.id || 0) * 1.3) * R * 0.045;
      snowmanGfx.roundRect(man.x - R * 0.775 + hatShift * 0.6, hy - R * 0.88 - brimH / 2, R * 1.55, brimH, R * 0.08).fill({ color: 0x242424 });
      snowmanGfx.roundRect(man.x - R * 0.5 + hatShift, hy - R * 1.32 - crownH / 2, R * 1.0, crownH, R * 0.1).fill({ color: 0x242424 });
      snowmanGfx.rect(man.x - R * 0.51 + hatShift, hy - R * 1.03 - bandH / 2, R * 1.02, bandH).fill({ color: 0xd1292e });
    });
  }
  function syncLadders(snapshot) {
    /* 梯子（§12）：伙伴搭在输入卡片侧边、从地面雪面斜靠到檐口端部的短梯——整把都在卡片之外，不压输入框（H19 当年
     * 移除的是横跨输入框的长梯）。一个 Graphics 画全部梯子；搭起时从梯脚往上长，收起时缩回地面。与 Canvas2D 后端的
     * drawLadders 是同一份几何：两条梯身、每 13px 一根横档、梯顶两点积雪。 */
    if (!ladderGfx) return;
    ladderGfx.clear();
    var list = snapshot.ladders || [];
    for (var i = 0; i < list.length; i++) {
      var ld = list[i], dx = ld.x1 - ld.x0, dy = ld.y1 - ld.y0, len = Math.hypot(dx, dy);
      if (!(len > 8) || !(ld.raise > 0.01)) continue;
      var ux = dx / len, uy = dy / len, px = -uy, py = ux, shown = len * Math.min(1, ld.raise);
      var alpha = ld.state === "fold" ? Math.max(0.25, ld.raise) : 1;
      for (var s = -1; s <= 1; s += 2) {
        ladderGfx.moveTo(ld.x0 + px * 5 * s, ld.y0 + py * 5 * s).lineTo(ld.x0 + px * 5 * s + ux * shown, ld.y0 + py * 5 * s + uy * shown)
          .stroke({ width: 3, color: 0x6f431f, alpha: alpha, cap: "round" });
      }
      for (var d = 9; d < shown - 3; d += 13) {
        var cx = ld.x0 + ux * d, cy = ld.y0 + uy * d;
        ladderGfx.moveTo(cx - px * 5, cy - py * 5).lineTo(cx + px * 5, cy + py * 5).stroke({ width: 2.4, color: 0xc48a52, alpha: alpha, cap: "round" });
        ladderGfx.moveTo(cx - px * 4, cy - py * 4 - 0.6).lineTo(cx + px * 4, cy + py * 4 - 0.6).stroke({ width: 0.9, color: 0xffffff, alpha: 0.55 * alpha });
      }
      if (ld.raise >= 1) {
        ladderGfx.circle(ld.x1 - px * 5, ld.y1 - py * 5 - 1.5, 2.2).fill({ color: 0xffffff, alpha: 0.9 * alpha });
        ladderGfx.circle(ld.x1 + px * 5, ld.y1 + py * 5 - 1.5, 2.2).fill({ color: 0xffffff, alpha: 0.9 * alpha });
      }
    }
  }
  function syncBuddies(snapshot) {
    var seen = Object.create(null);
    visitorDrawn = 0;   /* F15-a：本帧出镜的 fox／rabbit 计数（syncDecorItems 写进 stats.decor） */
    /* W2·A04（IF §7 渲染快照）：A03 的 entities 快照一到就按它画（39 的 raxSnowEntityDrawList 合并）；
     * hidden 实体本帧不画但节点保留（交接回来零重建），物理缺席或已撤才销毁。快照不在＝既有路径。 */
    var entityDraw = typeof raxSnowEntityDrawList === "function" ? raxSnowEntityDrawList(snapshot) : null;
    var buddyList = entityDraw ? entityDraw.list : (snapshot.buddies || []);
    var hiddenIds = entityDraw ? entityDraw.hidden : null;
    buddyList.forEach(function (b) {
      var def = assets.buddyDefs[b.kind];
      if (!def) return;
      seen[b.id] = true;
      if (b.kind === "fox" || b.kind === "rabbit") visitorDrawn++;
      var node = buddyNodes[b.id];
      if (!node) {
        var rootBox = new Pixi.Container();
        var para = new Pixi.Sprite(assets.get("parachute")); para.anchor.set(0.5, 54 / 56); para.position.set(0, -18); para.visible = false;
        rootBox.addChild(para);
        var scaler = new Pixi.Container(); scaler.scale.set(1.24, 1.24); rootBox.addChild(scaler);
        var bodyBox = new Pixi.Container(); scaler.addChild(bodyBox);
        var tail = null;
        if (def.tailAt) {
          tail = new Pixi.Sprite(assets.get("buddy." + b.kind + ".tail"));
          tail.anchor.set(0.5); tail.position.set(def.tailAt[0], -def.tailAt[1]); bodyBox.addChild(tail);
        }
        var bodySp = new Pixi.Sprite(assets.get("buddy." + b.kind + ".body"));
        bodySp.anchor.set(22 / 44, 54 / 56); bodyBox.addChild(bodySp);
        var pawSp = new Pixi.Sprite(assets.get("buddy." + b.kind + ".paw"));
        pawSp.anchor.set(0.5); pawSp.position.set(def.pawAt[0], -def.pawAt[1]); bodyBox.addChild(pawSp);
        var giftSp = new Pixi.Sprite(assets.get("gift.0")); giftSp.anchor.set(0.5); giftSp.position.set(0, -44); giftSp.scale.set(0.75, 0.75); giftSp.visible = false;
        bodyBox.addChild(giftSp);
        layers.buddies.addChild(rootBox);
        node = buddyNodes[b.id] = { root: rootBox, body: bodyBox, paw: pawSp, tail: tail, para: para, gift: giftSp };
      }
      var buddyScale = Number.isFinite(b.scale) && b.scale > 0 ? b.scale : 1;
      var startled = !b.falling && !b.climbing && snapshot.plow && snapshot.plow.region === b.region && Math.abs(snapshot.plow.x - b.x) < 68 * buddyScale;
      var startleHop = startled ? Math.abs(Math.sin(animTime * 14 + (b.idx || 0))) * 5 * buddyScale : 0;
      var breath = !b.falling && !b.climbing && !(b.hopY > 1) ? (1 + 0.028 * Math.sin(animTime * 2.6 + (b.idx || 0) * 1.7)) : 1;
      node.root.position.set(b.x, b.y);
      node.root.visible = true;   /* W2·A04：hidden 后回来的实体在同一节点上恢复显示 */
      node.body.position.set(0, -(b.hopY || 0) - startleHop);
      if (b.wallSide !== 0) {
        node.body.rotation = b.wallSide < 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        var spinAngle = b.spinT > 0 && b.spinDur > 0 ? (1 - b.spinT / b.spinDur) * Math.PI * 2 : 0;
        node.body.rotation = (b.tilt || 0) + spinAngle;
      }
      node.root.scale.set(buddyScale, buddyScale);
      node.body.scale.set((b.dir < 0 ? -1 : 1) * (b.scaleX || 1), (b.scaleY || 1) * breath);
      var pawAngle = -(b.pawSwing || 0);
      if (startled) pawAngle = -(0.55 + 0.45 * Math.sin(animTime * 20));
      else if (b.kind === "penguin" && !b.pawSwing) pawAngle = -(0.04 + 0.18 * Math.sin(animTime * Math.PI / 0.28 + b.idx));
      /* W4·A04（rich）：A03 快照 state → 可见姿态（接近→动作→反馈→恢复的原创补帧，全部用既有
       * head／body／paw 分层表达，幅度有界；hidden／物理姿态字段不受影响）。 */
      else if (detailRich && b.wallSide === 0 && b.state === "building") {
        pawAngle = -(0.5 + 0.35 * Math.sin(animTime * 9 + (b.idx || 0)));
        node.body.rotation += Math.sin(animTime * 6 + (b.idx || 0)) * 0.05;
      } else if (detailRich && b.wallSide === 0 && b.state === "throwing") {
        pawAngle = -(0.85 + 0.25 * Math.sin(animTime * 16));
      } else if (detailRich && b.wallSide === 0 && b.state === "cannon") {
        pawAngle = -(0.2 + 0.1 * Math.sin(animTime * 12));
        node.body.scale.y *= 0.95;
      }
      if (detailRich && b.wallSide === 0 && b.state === "cheer") node.body.position.y -= Math.abs(Math.sin(animTime * 7 + (b.idx || 0))) * 4;
      if (node.gift) node.gift.rotation = detailRich && b.state === "carry" && node.gift.visible ? Math.sin(animTime * 3) * 0.08 : 0;
      node.paw.rotation = pawAngle;
      if (node.tail) node.tail.rotation = -(0.03 + 0.25 * Math.sin(animTime * Math.PI / 0.18));
      /* Winter breath puffs, startled sparkle, and warm glow beside lamps/campfire (purely visual). */
      if (ambientFxGfx && stats.qualityTier < 2 && !b.falling && !b.climbing && b.wallSide === 0) {
        var bDir = b.dir < 0 ? -1 : 1;
        var brPeriod = 3.2 + ((b.idx || 0) % 3) * 0.65;
        var brPhase = ((animTime + (b.idx || 0) * 1.13) % brPeriod) / brPeriod;
        if (brPhase < 0.34) {
          var bt = brPhase / 0.34;
          var bx0 = b.x + bDir * (10 + bt * 9) * buddyScale;
          var by0 = b.y - (28 + bt * 7) * buddyScale - (b.hopY || 0) - startleHop;
          var ba0 = Math.sin(bt * Math.PI) * 0.42;
          if (ba0 > 0.04) emitAmbDot(bx0, by0, (1.6 + bt * 2.8) * buddyScale, (1.6 + bt * 2.8) * buddyScale, 0xf4f9ff, ba0);
        }
        if (startled) {
          var ey = b.y - 54 * buddyScale - (b.hopY || 0) - startleHop;
          emitAmbDot(b.x, ey, 2.6 * buddyScale, 2.6 * buddyScale, 0xffe27a, 0.92, "add");
        }
        var nearWarm = false, nearFire = false;
        var lList = snapshot.lamps || [];
        for (var li = 0; li < lList.length; li++) if (Math.abs(lList[li].x - b.x) < 42 && Math.abs(lList[li].y - b.y) < 30) { nearWarm = true; break; }
        if (snapshot.campfire && snapshot.campfire.lit && Math.abs(snapshot.campfire.x - b.x) < 52 && Math.abs(snapshot.campfire.y - b.y) < 30) { nearWarm = true; nearFire = true; }
        if (nearWarm) emitAmbDot(b.x, b.y - 16 * buddyScale, 16 * buddyScale, 20 * buddyScale, 0xffd27a, appearance === "light" ? 0.14 : 0.24, "add");
        if (nearFire) {
          /* Cozy floating warm sparkle while warming up beside the lit campfire */
          var hP = ((animTime + (b.idx || 0) * 1.37) % 3.4) / 3.4;
          if (hP < 0.45) {
            var ht = hP / 0.45;
            emitAmbDot(b.x + Math.sin(ht * 6.28) * 3.5 * buddyScale, b.y - (38 + ht * 14) * buddyScale - (b.hopY || 0), (1.9 + (1 - ht) * 1.1) * buddyScale, (1.9 + (1 - ht) * 1.1) * buddyScale, ht < 0.5 ? 0xffb36b : 0xff7b89, Math.sin(ht * Math.PI) * 0.92, "add");
          }
        }
      }
      node.para.visible = !!b.hasParachute;
      if (b.hasParachute) node.para.rotation = (b.parachuteSway || 0) * 0.55;
      if (b.carriedGift !== null && b.carriedGift !== undefined) {
        node.gift.texture = assets.get("gift." + (b.carriedGift % 4)); node.gift.visible = true;
      } else node.gift.visible = false;
    });
    /* W2·A04：hidden 实体的节点本帧藏起但保留——物理还在（交接暂时隐藏）就等它回来，零重建；
     * 物理已撤的不保（走下面的销毁分支，不留鬼影）。必须在销毁扫之前标记。 */
    if (hiddenIds) Object.keys(hiddenIds).forEach(function (id) {
      var node = buddyNodes[id];
      if (node && !seen[id]) {
        var phys = (snapshot.buddies || []).some(function (pb) { return pb.id === id; });
        if (phys) { node.root.visible = false; seen[id] = true; }
      }
    });
    Object.keys(buddyNodes).forEach(function (id) {
      if (!seen[id]) { buddyNodes[id].root.destroy({ children: true }); delete buddyNodes[id]; }
    });
    /* Detached floating parachutes */
    var pTex = assets.get("parachute");
    (snapshot.parachutes || []).forEach(function (pa) {
      var t = pa.age / pa.life, sp = getSprite(pools.parachutes, layers.buddies, pTex, 0.5, 54 / 56);
      sp.position.set(pa.x, pa.y); sp.scale.set(1 - 0.35 * t, 1 - 0.35 * t); sp.alpha = Math.max(0, 1 - t);
    });
  }
  function syncCannons(snapshot) {
    cannonGfx.clear();
    (snapshot.cannons || []).forEach(function (cn) {
      var pop = cn.age < 0.14 ? 0.1 + (cn.age / 0.14) * 1.02 : cn.age < 0.24 ? 1.12 - ((cn.age - 0.14) / 0.1) * 0.12 :
        cn.age > cn.life - 0.24 ? Math.max(0.1, (cn.life - cn.age) / 0.24) : 1;
      var alpha = cn.age > cn.life - 0.24 ? Math.max(0, (cn.life - cn.age) / 0.24) : 1;
      var ox = cn.x - cn.dir * cn.recoil, oy = cn.y, dir = cn.dir;
      var cos = Math.cos(cn.aim), sin = Math.sin(cn.aim);
      function pt(lx, ly) { return [ox + dir * (lx * cos - ly * sin) * pop, oy - 11 * pop - (lx * sin + ly * cos) * pop]; }
      /* Cascabel + red barrel tube + gold muzzle */
      var c0 = pt(-6.5, 0); cannonGfx.circle(c0[0], c0[1], 3.4 * pop).fill({ color: 0xfacc47, alpha: alpha });
      var p1 = pt(-5, -5.5), p2 = pt(19, -5.5), p3 = pt(19, 5.5), p4 = pt(-5, 5.5);
      cannonGfx.moveTo(p1[0], p1[1]).lineTo(p2[0], p2[1]).lineTo(p3[0], p3[1]).lineTo(p4[0], p4[1]).closePath()
        .fill({ color: 0xd6242e, alpha: alpha }).stroke({ width: 1.4, color: 0xfacc47, alpha: alpha });
      var m1 = pt(17, -7), m2 = pt(22, -7), m3 = pt(22, 7), m4 = pt(17, 7);
      cannonGfx.moveTo(m1[0], m1[1]).lineTo(m2[0], m2[1]).lineTo(m3[0], m3[1]).lineTo(m4[0], m4[1]).closePath().fill({ color: 0xfacc47, alpha: alpha });
      if (!cn.fired) {
        var fu = pt(-3, 7); cannonGfx.circle(fu[0], fu[1], (2.4 + Math.sin(cn.age * 35) * 0.6) * pop).fill({ color: 0xffeb6b, alpha: alpha });
        /* Sparkling fuse flecks before firing */
        if (stats.qualityTier < 2) {
          for (var fsp = 0; fsp < 2; fsp++) {
            var fst = ((animTime * 6.5 + fsp * 0.5) % 1);
            cannonGfx.circle(fu[0] - dir * fst * 5 + Math.sin(animTime * 28 + fsp * 3) * 1.6, fu[1] - 2 - fst * 8, (0.9 + (1 - fst) * 0.6) * pop)
              .fill({ color: fsp ? 0xff9b38 : 0xfff5a8, alpha: (1 - fst) * alpha });
          }
        }
      }
      /* Wooden carriage wheel + recoil-rotating cross spokes */
      var wcx = ox - dir * pop, wcy = oy - 7.5 * pop;
      cannonGfx.circle(wcx, wcy, 7.5 * pop).fill({ color: 0x70401f, alpha: alpha }).stroke({ width: 1.8, color: 0xfacc47, alpha: alpha });
      var wRot = -dir * (cn.recoil || 0) * 0.14;
      for (var wsp = 0; wsp < 4; wsp++) {
        var wa = wRot + wsp * Math.PI / 4;
        cannonGfx.moveTo(wcx - Math.cos(wa) * 5.8 * pop, wcy - Math.sin(wa) * 5.8 * pop)
          .lineTo(wcx + Math.cos(wa) * 5.8 * pop, wcy + Math.sin(wa) * 5.8 * pop)
          .stroke({ width: 1.1, color: 0xb57c42, alpha: 0.72 * alpha });
      }
      cannonGfx.circle(wcx, wcy, 2.5 * pop).fill({ color: 0xfacc47, alpha: alpha });
      if (cn.fired) {
        [0.5, 1.05, 1.7].forEach(function (st) {
          var sa = cn.age - st;
          if (sa >= 0 && sa < 0.16) {
            /* Crisp orange-white muzzle flash right on shot */
            var fk = 1 - sa / 0.16;
            var mf = pt(23.5, 0);
            cannonGfx.circle(mf[0], mf[1], (5.5 + (1 - fk) * 6.5) * pop).fill({ color: 0xffa838, alpha: fk * 0.72 * alpha });
            cannonGfx.circle(mf[0], mf[1], 3.8 * fk * pop).fill({ color: 0xfff8cf, alpha: fk * 0.95 * alpha });
          }
          if (sa > 0 && sa < 0.75) {
            var t = sa / 0.75;
            cannonGfx.circle(ox + dir * (cos * 22 + t * 14) * pop, oy - (11 + sin * 22 + t * 26) * pop, 3.5 + t * 6).fill({ color: 0xf5f5f5, alpha: alpha * 0.55 * (1 - t) });
          }
        });
      }
    });
  }
  function syncGiftsAndPrizes(snapshot) {
    (snapshot.gifts || []).forEach(function (g, gi) {
      var sp = getSprite(pools.gifts, layers.gifts, assets.get("gift." + ((g.style || 0) % 4)));
      var wig = 0;
      if (!(g.fading > 0) && stats.qualityTier < 2) {
        var gp = (animTime + (g.id || gi) * 1.73) % 6.8;
        if (gp < 0.42) wig = Math.sin(gp * 32) * 0.14 * (1 - gp / 0.42);
        if (ambientFxGfx) {
          var glP = (animTime * 0.65 + (g.id || gi) * 0.37) % 1;
          if (glP < 0.22) {
            var ga = Math.sin((glP / 0.22) * Math.PI) * 0.85;
            emitAmbDot(g.x + 2, g.y - 11, 2.2 + ga * 1.6, 2.2 + ga * 1.6, 0xffe484, ga, "add");
          }
        }
      }
      sp.position.set(g.x, g.y - 5); sp.rotation = (g.rot || 0) + wig; sp.scale.set(1, 1); sp.alpha = 1 - (g.fading || 0);
    });
    (snapshot.flyingGifts || []).forEach(function (fg) {
      var u = Math.min(1, fg.age / fg.dur), omt = 1 - u;
      var gx = omt * omt * fg.x0 + 2 * omt * u * fg.cx + u * u * fg.x1;
      var gy = omt * omt * fg.y0 + 2 * omt * u * fg.cy + u * u * fg.y1;
      var sc = 1 - (1 - (fg.endScale || 0.55)) * u;
      var sp = getSprite(pools.gifts, layers.gifts, assets.get("gift." + ((fg.style || 0) % 4)));
      sp.position.set(gx, gy); sp.rotation = u * 4.5; sp.scale.set(sc, sc); sp.alpha = 1;
    });
    (snapshot.prizes || []).forEach(function (pr) {
      var rise = Math.min(1, pr.age / 0.55);
      var y = pr.startY - 38 * (1 - (1 - rise) * (1 - rise));
      var a = pr.age > 1.45 ? Math.max(0, 1 - (pr.age - 1.45) / 0.35) : 1;
      var sc = pr.age < 0.25 ? 0.2 + (pr.age / 0.25) * 0.95 : 1.15;
      var sp = getSprite(pools.prizes, layers.gifts, assets.get("prize." + (pr.kind % 4)));
      sp.position.set(pr.x, y); sp.rotation = Math.sin(pr.age * 17.5) * 0.16; sp.scale.set(sc, sc); sp.alpha = a;
    });
  }
  function syncSleigh(snapshot) {
    sleighGfx.clear();
    if (!snapshot.sleigh || !host.surfaces[snapshot.sleigh.region]) return;
    var sl = snapshot.sleigh, lane = host.surfaces[sl.region].rect, withSanta = sl.santa === true;
    var dir = sl.dir === -1 ? -1 : 1, unit = withSanta ? 0.76 : 0.62;
    var skyFlight = sl.y < lane.y;
    var vw = (host.viewport && host.viewport.width) || (lane.x + lane.width);
    var size = skyFlight ? Math.min(1, vw / (320 * unit)) : Math.min(1, lane.width / (320 * unit), lane.height / (64 * unit));
    var sc = size * unit;
    var leftPad = (dir > 0 ? 134 : 178) * sc, rightPad = (dir > 0 ? 178 : 134) * sc;
    var boundL = skyFlight ? 0 : lane.x, boundR = skyFlight ? vw : (lane.x + lane.width);
    var cx = leftPad + rightPad <= (boundR - boundL) ? Math.max(boundL + leftPad, Math.min(boundR - rightPad, sl.x)) : (boundL + boundR) * 0.5;
    var step = host.surfaces[sl.region].raised;
    var maxCy = step && Number.isFinite(step.y) ? step.y - 44 * sc : lane.y + lane.height - 26 * sc;
    var minCy = skyFlight ? Math.min(48 * sc, maxCy) : Math.min(lane.y + 30 * sc, maxCy);
    var cy = Math.max(minCy, Math.min(maxCy, sl.y));
    var bob = Math.sin(animTime * Math.PI / 0.45) * 5;
    cy = Math.max(44 * sc, Math.min(maxCy, cy - bob * sc));
    /* SnowFX 4.1：雪橇暖光（原 sleighAura 专用 Sprite）改走统一光源池。 */
    if (withSanta) requestLight(cx - dir * 10 * sc, cy - 8 * sc, 240 * sc, 92 * sc, 0xffd661, 0.22, 2);
    function X(v) { return cx + dir * v * sc; }
    function Y(v) { return cy - v * sc; }
    var rig = withSanta ? [[12, -2, 0.82, 0x5c361a, false, 0.10], [34, 9, 0.78, 0x7a4822, false, 0.04],
      [84, 4, 0.76, 0x5c361a, false, 0.12], [128, 15, 0.74, 0x945729, true, 0.00]] :
      [[15, 0, 0.82, 0x5c361a, false, 0.08], [78, 13, 0.72, 0x945729, true, 0]];
    /* Golden fairy-dust stardust trail streaming behind the sleigh runners */
    if (stats.qualityTier < 2) {
      for (var st = 0; st < 10; st++) {
        var sp = ((animTime * 2.2 + st * 0.1) % 1);
        var tx = X(-134 - sp * 108);
        var ty = Y(-26 - Math.sin(sp * Math.PI) * 10 + ((st % 3) - 1) * 5 - sp * 6);
        var tr = (1.3 + (st % 2) * 0.9) * (1 - sp * 0.65) * Math.max(0.65, sc);
        var ta = (1 - sp) * (0.45 + 0.45 * Math.sin(animTime * 14 + st * 2.1));
        if (ta > 0.04) sleighGfx.circle(tx, ty, tr).fill({ color: st % 3 ? 0xffe484 : 0xffffff, alpha: ta });
      }
    }
    /* Golden reins */
    rig.forEach(function (d) {
      sleighGfx.moveTo(X(-46), Y(12)).quadraticCurveTo(X((d[0] - 46) * 0.5), Y(d[1] - 6), X(d[0] + 28 * d[2]), Y(d[1] + 8 * d[2]));
    });
    sleighGfx.stroke({ width: 1.6 * sc, color: 0xfad652, alpha: 0.92, cap: "round" });
    /* Reindeer */
    rig.forEach(function (d) {
      var ds = d[2];
      var dx = function (v) { return X(d[0] + v * ds); }, dy = function (v) { return Y(d[1] + v * ds); };
      [-24, -9, 9, 24].forEach(function (lx, li) {
        var phase = ((animTime - d[5] - li * 0.025) % 0.34 + 0.34) % 0.34;
        var swing = (li % 2 ? -1 : 1) * (phase < 0.17 ? phase / 0.17 : (0.34 - phase) / 0.17) * 10;
        sleighGfx.moveTo(dx(lx), dy(-8)).lineTo(dx(lx + swing), dy(-28)).stroke({ width: 4.5 * sc * ds, color: d[3], cap: "round" });
      });
      sleighGfx.ellipse(dx(-2), dy(0), 33.5 * sc * ds, 17 * sc * ds).fill({ color: d[3] });
      sleighGfx.ellipse(dx(1), dy(-6), 21.5 * sc * ds, 7 * sc * ds).fill({ color: 0xedd1ad });
      sleighGfx.ellipse(dx(35), dy(11), 13.5 * sc * ds, 15.5 * sc * ds).fill({ color: d[3] });
      sleighGfx.moveTo(dx(32), dy(24)).lineTo(dx(38), dy(42)).moveTo(dx(35), dy(33)).lineTo(dx(45), dy(37))
        .stroke({ width: 2.6 * sc * ds, color: 0xebc76b, cap: "round" });
      sleighGfx.ellipse(dx(50), dy(5), 12.5 * sc * ds, 7 * sc * ds).fill({ color: 0xedd1ad });
      if (d[4]) { sleighGfx.circle(dx(63), dy(6), 7.5 * sc * ds).fill({ color: 0xff2b38, alpha: 0.3 }); sleighGfx.circle(dx(63), dy(6), 4.4 * sc * ds).fill({ color: 0xff2b38 }); }
      else sleighGfx.circle(dx(62), dy(6), 2.8 * sc * ds).fill({ color: 0x3b2210 });
      sleighGfx.circle(dx(42), dy(15), 2.1 * sc * ds).fill({ color: 0x1a1a1a });
    });
    /* Runners + sleigh body + Santa */
    sleighGfx.moveTo(X(-132), Y(-31)).quadraticCurveTo(X(-87), Y(-38), X(-42), Y(-31)).quadraticCurveTo(X(-22), Y(-32), X(-24), Y(-14))
      .stroke({ width: 4.5 * sc, color: 0xfad652, cap: "round" });
    [-108, -52].forEach(function (rx) { sleighGfx.rect(X(rx) - 2 * sc, Y(-14), 4 * sc, 18 * sc).fill({ color: 0xfad652 }); });
    if (withSanta) sleighGfx.ellipse(X(-102), Y(18), 17 * sc, 17 * sc).fill({ color: 0x9e6336 });
    sleighGfx.moveTo(X(-130), Y(12)).quadraticCurveTo(X(-88), Y(4), X(-44), Y(10))
      .quadraticCurveTo(X(-36), Y(-8), X(-34), Y(-19)).lineTo(X(-116), Y(-19)).quadraticCurveTo(X(-129), Y(-4), X(-130), Y(12))
      .closePath().fill({ color: 0xd92129 });
    sleighGfx.roundRect(Math.min(X(-129), X(-43)), Y(11.5), 86 * sc, 5.5 * sc, 2.5 * sc).fill({ color: 0xfad652 });
    if (withSanta) {
      var sx = function (v) { return X(-66 + v); }, sy = function (v) { return Y(20 + v); };
      sleighGfx.ellipse(sx(-1), sy(-2), 16 * sc, 15 * sc).fill({ color: 0xd92129 });
      sleighGfx.circle(sx(1), sy(16), 10.5 * sc).fill({ color: 0xffd9bd });
      sleighGfx.ellipse(sx(3), sy(7), 11 * sc, 9 * sc).fill({ color: 0xffffff });
      sleighGfx.circle(sx(2.8), sy(18.5), 1.4 * sc).fill({ color: 0x1a1a1a });
      sleighGfx.circle(sx(7.5), sy(18.5), 1.4 * sc).fill({ color: 0x1a1a1a });
      sleighGfx.circle(sx(7.8), sy(15.2), 2.4 * sc).fill({ color: 0xe63946 });
      sleighGfx.moveTo(sx(-9), sy(21)).lineTo(sx(11), sy(21)).quadraticCurveTo(sx(-2), sy(38), sx(-16), sy(31)).closePath().fill({ color: 0xd92129 });
      sleighGfx.circle(sx(-16), sy(31), 4 * sc).fill({ color: 0xffffff });
      var wave = Math.sin(animTime * Math.PI / 0.42) * 5;
      sleighGfx.moveTo(sx(-4), sy(8)).lineTo(sx(-15), sy(15 + wave)).stroke({ width: 5.5 * sc, color: 0xd92129, cap: "round" });
      sleighGfx.circle(sx(-15), sy(15 + wave), 3.4 * sc).fill({ color: 0xffffff });
    }
  }
  /* SnowFX 5.1（goal 10.5，P0-07）：MPM 结果的真实渲染消费；patch 不在（多数帧）时只做一次 clear 标记，零几何提交。
   * 画完回报一次有效提交（onRendered）。 */
  /* SnowFX 5.2：MPM 连续雪浪「在画面上」的时刻。程序化楔形雪浪只在这之后的 RAX_SNOW_WAVE_HOLD 秒内让位——
   * 这点余量只够盖住相邻补丁之间的三四帧激活间隔；补丁尾部所有点都已转交铲斗时轮廓是空的，
   * 那时不能再刷新这个时刻，否则两层雪浪一起消失（第二轮审查实测每个补丁末尾空 15–24 帧、补丁消失后再空 13–48 帧）。 */
  var RAX_SNOW_WAVE_HOLD = 0.05;
  var mpmFreshAt = -1e9;
  function syncMpm(snapshot) {
    if (!mpmGfx) return;
    var patch = snapshot && snapshot.patch;
    if (!patch || !(patch.count > 0) || !patch.positions) {
      if (mpmGfx.didDraw) { mpmGfx.clear(); mpmGfx.didDraw = false; }
      if (waveMesh && typeof waveMesh.hide === "function") waveMesh.hide();
      mpmDrawn = false;
      mpmPending = null;   /* 没画东西：上一帧还没等到渲染回调的回报作废 */
      return;
    }
    if (waveMesh && typeof raxSnowWaveRender === "function") {
      /* SnowFX 5.2 R2 · 局部二维密度场雪浪（25／26）：同一批材料点投影成局部密度场，等密度轮廓表达同一 x 下的
       * 多段雪体（向前翻卷、悬空雪块、内部空隙、破碎雪舌）——一维逐列轮廓表达不了这些。回退到 Graphics 时由
       * 26 自己经创建时拿到的 gfx 画；这里只做「在画面上」的记账与回报（P1-01：画出了才回报）。
       * SnowFX 5.2 R2（性能）：26 只读 opts 字段不持有引用，选项对象逐帧复用。 */
      mpmWaveOpts.appearance = appearance; mpmWaveOpts.light = appearance === "light"; mpmWaveOpts.dpr = renderDpr; mpmWaveOpts.clock = animTime;
      var dense = raxSnowWaveRender(waveMesh, patch, mpmWaveOpts);
      mpmDrawn = !!(dense && dense.drawn);
      mpmFreshAt = dense && dense.solid ? animTime : -1e9;
      /* 26 已把回报的身份／贡献点／几何填好；「渲染器已提交」由下面的两阶段回调补上。 */
      if (mpmDrawn) mpmSubmit(patch, dense && dense.report ? dense.report : null, mpmClipFor(snapshot));
      else mpmPending = null;   /* SnowFX 5.2 R2（P1-01）：这帧没画出几何，上一帧未送达的回报作废（与补丁不在的分支同口径） */
      return;
    }
    mpmGfx.clear();
    /* SnowFX 5.2 R2（P1-01）：一维轮廓也逐点标「进入了最终几何」（39 的 contrib 标记），回报按它数贡献点。 */
    if (!RAX_SNOW_WAVE.contrib) RAX_SNOW_WAVE.contrib = new Uint8Array(1024);
    /* SnowFX 5.1（goal 10.5，P0-07）：MPM 结果进入可见画面。SnowFX 5.2 · 连续雪浪：材料点投影成逐列连续轮廓
     * （39 的 raxSnowWaveOutline／raxSnowWavePath，与 Canvas2D 路径同一份几何、同一组配色）——实体带＋松散雪尖带，
     * 不再逐点画小方块。几何来自视图的 positions／masses（CPU 与 GPU 回读同格式）。 */
    var wave = raxSnowWaveOutline(patch), paint = raxSnowWavePaint(wave, appearance === "light"), drawn = false;
    if (wave.n >= 2) {
      if (wave.solid) {
        raxSnowWavePath(mpmGfx, wave, 0);
        mpmGfx.fill({ color: paint.body, alpha: paint.bodyAlpha });
        mpmGfx.stroke({ width: 0.8, color: paint.edge, alpha: paint.edgeAlpha });
        drawn = true;
        mpmFreshAt = animTime;   /* 只有真画出了实体带才算「雪浪在画面上」 */
      }
      if (paint.hasCrest) {
        /* 雪尖带（实体顶线与雪尖顶线之间的环带；两线贴合处零厚度）。没有实体时它贴着地面起笔——不画空的多边形、不描边。 */
        raxSnowWavePath(mpmGfx, wave, 1);
        mpmGfx.fill({ color: paint.crest, alpha: paint.crestAlpha });
        drawn = true;
      }
    }
    mpmGfx.didDraw = drawn;
    mpmDrawn = drawn;
    /* 补丁在、轮廓里却没有实体（尾部所有点都已转交铲斗）：不算雪浪在画面上，程序化雪浪立刻全额顶上。 */
    if (!wave.solid) mpmFreshAt = -1e9;
    /* SnowFX 5.2 R2（P1-01）：只有真画出了几何才回报——旧写法 drawn 为 false 时照发，空轮廓的帧被记成有效提交。
     * 回报里带贡献点数、有效面积与外接框（48 的几何级判定据此拒收零面积／无贡献的帧），提交与否等渲染回调。 */
    var repW = null;
    if (drawn) {
      repW = mpmReportFor(patch);
      if (repW) {
        var stW = raxSnowWaveOutlineStats(wave), ciW = wave.contrib, nW = Math.min(patch.count | 0, 1024), iW;
        if (ciW) for (iW = 0; iW < nW; iW++) if (ciW[iW]) raxSnowRenderReportContrib(repW, iW);
        raxSnowRenderReportGeometry(repW, stW.solidArea, stW.crestArea, stW.contours, stW.points, stW.x0, stW.y0, stW.x1, stW.y1);
      }
    }
    mpmSubmit(patch, repW, mpmClipFor(snapshot));
  }
  function syncPlow(snapshot) {
    if (!snapshot.plow || !host.surfaces[snapshot.plow.region]) {
      wasPlowScraping = false;
      plowBox.visible = false;
      if (groundPlowBox) groundPlowBox.visible = false;
      syncPlowExit(snapshot);
      return;
    }
    syncPlowExit(snapshot);
    var plow = snapshot.plow, rect = host.surfaces[plow.region].rect;
    /* Ground plow renders below the snow piles so the native Composer (above the canvas) occludes it
     * while the physics route stays continuous; Composer/Capsule plows use the foreground box. */
    var isGroundRoute = plow.routeClass === "ground";
    var box = isGroundRoute ? groundPlowBox : plowBox;
    var sprite = isGroundRoute ? groundPlowSprite : plowSprite;
    var wheels = isGroundRoute ? groundPlowWheels : plowWheels;
    var waveGfx = isGroundRoute ? groundPlowWaveGfx : plowWaveGfx;
    plowBox.visible = !isGroundRoute;
    if (groundPlowBox) groundPlowBox.visible = isGroundRoute;
    /* Unified with physics: the simulation owns scale, direction and the real support line, so
     * both tyres (local wheelA/wheelB) sit on the actual base profile with <=1 CSS px error and the
     * visual shovel edge coincides with the physics sweep front. zuSnowPlowPose samples under the
     * tyres as drawn (the box is mirrored by scale.x = -dir·size), shared with the Canvas2D path. */
    var pile = (snapshot.piles && snapshot.piles[plow.region]) || null;
    var pose = zuSnowPlowPose(plow, pile, rect);
    var size = pose.size, dir = pose.dir, center = plow.x;
    if (!Number.isFinite(pose.floor)) pose.floor = rect.y + rect.height;
    box.visible = true;
    /* SnowFX 5.0（goal 9.7 禁瞬间 flipX）：视觉朝向向物理目标每帧插值（约 5 帧完成换向）；
     * 物理碰撞（extract）只看 plow.dir，与视觉朝向无关——过渡期不清雪。 */
    var wantFace = Number.isFinite(plow.faceDir) ? plow.faceDir : dir;
    if (!Number.isFinite(plowFace.dir) || plowFace.region !== plow.region) plowFace.dir = wantFace;
    plowFace.region = plow.region;
    /* Living Snow World（goal 11.7，P1-02）：镜像系数禁跨零——物理 faceDir 已恒等行进方向，
     * 这里对跨零做瞬时对齐兜底（插值中段 scale.x≈0 会把整车压扁到 ≈5% 宽）。 */
    if (wantFace * plowFace.dir < 0) plowFace.dir = wantFace;
    else plowFace.dir += (wantFace - plowFace.dir) * 0.22;
    if (Math.abs(plowFace.dir - wantFace) < 0.02) plowFace.dir = wantFace;
    var lift = Number.isFinite(plow.bladeLift) ? Math.max(0, Math.min(1, plow.bladeLift)) : 0;
    /* SnowFX 5.2：负载下蹲——斗载越重车身（连同轮胎）压得越低，最多 1.6px·scale（轮胎陷进雪里）；Canvas2D 同式。 */
    var squat = Number.isFinite(plow.squat) ? Math.max(0, Math.min(1, plow.squat)) : 0;
    /* Smooth engine chug & entrance/exit fade so the plow glides in and out naturally instead of popping. */
    var isHeavy = plow.vm === "heavy", isUnloading = plow.vm === "unloading", isExiting = plow.vm === "exiting";
    var isScraping = plow.vm === "accel" || plow.vm === "plowing" || plow.vm === "heavy";
    if (isScraping && !wasPlowScraping && typeof opts.onPlow === "function") opts.onPlow();
    wasPlowScraping = isScraping;
    var movingK = Math.min(1, Math.abs(Number.isFinite(plow.vx) ? plow.vx : 0) / Math.max(12, 55 * size));
    var chugAmp = isHeavy ? 0.85 : 0.45;
    var chugY = movingK > 0.05 ? Math.sin(animTime * (isHeavy ? 28 : 22)) * chugAmp * size * movingK : 0;
    var unloadShake = isUnloading && Number.isFinite(plow.vmT) && plow.vmT > 0.35 ? Math.sin(animTime * 42) * 0.055 : 0;
    var enterAlpha = 1;
    if (plow.vm === "entering" && Number.isFinite(plow.vmT)) {
      var eu = Math.max(0, Math.min(1, plow.vmT / 0.25));
      enterAlpha = eu * eu * (3 - 2 * eu);
    }
    var distL = center - rect.x, distR = (rect.x + rect.width) - center;
    var edgeAlpha = 1, diveT = 0, diveDrop = 0, diveTilt = 0, diveScale = 1;
    if (plow.vm === "entering" || plow.vm === "lowering") {
      var inDist = dir > 0 ? distL : distR, enterMargin = 18 * size;
      if (inDist < enterMargin) {
        var iu = Math.max(0, Math.min(1, (inDist + 10 * size) / (enterMargin + 10 * size)));
        edgeAlpha = Math.min(edgeAlpha, iu * iu * (3 - 2 * iu));
      }
    } else if (isExiting) {
      var outDist = dir > 0 ? distR : distL;
      if (!isGroundRoute) {
        /* Floating card/capsule: stay crisp & solid on the deck, then pitch nose-down into a
         * playful gravity arc off the ledge with a subtle tuck and late fade (no mid-air ghost). */
        var leaveDist = Math.max(0, 12 * size - outDist);
        diveT = Math.min(1, leaveDist / (46 * size));
        diveDrop = diveT * diveT * 34 * size;
        diveTilt = dir * diveT * 0.56;
        diveScale = 1 - 0.24 * diveT * diveT;
        var fadeT = Math.max(0, (diveT - 0.38) / 0.62);
        edgeAlpha = 1 - fadeT * fadeT * (3 - 2 * fadeT);
      } else if (outDist < 20 * size) {
        var ou = Math.max(0, Math.min(1, (outDist + 24 * size) / (44 * size)));
        edgeAlpha = Math.min(edgeAlpha, ou * ou * (3 - 2 * ou));
      }
    }
    var plowAlpha = Math.max(0, Math.min(1, Math.min(enterAlpha, edgeAlpha)));
    box.position.set(center, pose.floor + squat * 1.6 * size - lift * 3.2 * size * 0.35 + chugY + diveDrop);
    box.alpha = plowAlpha;
    /* Texture shovel faces LEFT natively, so dir=+1 (travel right) needs a horizontal mirror.
     * 换向插值会穿过 0（审查 MINOR：scale.x 瞬时压扁成线）——穿 0 附近钳 12% 幅度，快速翻面不塌缩。 */
    var faceForScale = plowFace.dir;
    if (Math.abs(faceForScale) < 0.12) faceForScale = faceForScale < 0 ? -0.12 : 0.12;
    box.scale.set(-faceForScale * size * diveScale, size * diveScale);
    /* 铲斗抬升视觉：车身绕后轴微仰（goal 9.2 LIFTING_BLADE）；tilt 仍来自双轮触地姿态。 */
    box.rotation = pose.tilt - lift * 0.13 + unloadShake + diveTilt;
    var tex = plowTextureFor(plow.style);
    if (sprite.texture !== tex) sprite.texture = tex;
    var isIce = plow.style === "ice";
    /* 车轮按真实行驶距离滚动（goal 9.3）：|vx|·dt 累积弧长，半径≈7px·scale。 */
    plowSpinAccum += Math.abs(Number.isFinite(plow.vx) ? plow.vx : 0) * renderFrameDt;
    var spin = plowSpinAccum / Math.max(2, 7 * size);
    wheels[0].visible = !isIce; wheels[1].visible = !isIce;
    if (!isIce) { wheels[0].rotation = -spin; wheels[1].rotation = -spin; }
    var phase = (animTime % 0.52) / 0.52;
    var beaconPulse = isExiting
      ? ((phase < 0.18 || (phase > 0.34 && phase < 0.52)) ? 1 : 0.18)
      : (0.20 + 0.75 * (phase < 0.5 ? phase * 2 : 2 - phase * 2));
    plowBeacon.alpha = beaconPulse * plowAlpha;
    plowBeacon.tint = plow.style === "ice" ? 0xadfbff : plow.style === "gingerbread" ? 0xff759e : plow.style === "christmas" ? 0xffdb47 : 0xff7314;
    plowBeacon.visible = !isGroundRoute;
    /* Warm headlight glow & pulsing roof beacon wash on snow (foreground routes only so lights
     * never bleed through the solid Composer card when groundPlowBox is hidden behind it). */
    var beamKeep = isGroundRoute ? 1 : (1 - diveT * 0.85);
    if (!isGroundRoute) {
      requestLight(center + faceForScale * 44 * size, pose.floor - 3 + diveDrop, 76 * size, 20 * size, 0xffdf96, (appearance === "light" ? 0.07 : 0.16) * plowAlpha * beamKeep, 0);
      requestLight(center - faceForScale * 10 * size, pose.floor - 4 + diveDrop, 56 * size, 18 * size, plowBeacon.tint, (appearance === "light" ? 0.05 : 0.14) * beaconPulse * plowAlpha * beamKeep, 0);
    }
    /* Record fading compacted tyre tracks behind moving wheeled plow */
    if (stats.qualityTier < 2 && !isIce && !isExiting && Math.abs(Number.isFinite(plow.vx) ? plow.vx : 0) > 10) {
      var lastTr = plowTracks.length ? plowTracks[plowTracks.length - 1] : null;
      if (!lastTr || lastTr.region !== plow.region || Math.abs(center - lastTr.x) >= 12 * size) {
        if (plowTracks.length >= 24) plowTracks.shift();
        plowTracks.push({ region: plow.region, x: center, y: pose.floor, age: 0, life: 5.5, size: size });
      }
    }
    waveGfx.clear();
    /* Soft warm headlight cone ahead of the cab (faces LEFT in sprite space). */
    var beamAlpha = (appearance === "light" ? 0.08 : 0.18) * (0.4 + 0.6 * plowAlpha) * beamKeep;
    waveGfx.moveTo(-24, -14).lineTo(-74, -25).lineTo(-74, -1).lineTo(-24, -11.5).closePath()
      .fill({ color: 0xffeeb0, alpha: beamAlpha * 0.55 });
    waveGfx.moveTo(-24, -13.6).lineTo(-56, -20).lineTo(-56, -5).lineTo(-24, -12).closePath()
      .fill({ color: 0xfff5cf, alpha: beamAlpha * 0.7 });
    /* Cute animated exhaust puffs rising from the rear stack (+x side; heavier & denser under heavy load). */
    var puffCount = isHeavy ? 4 : 3;
    var puffRate = (isHeavy ? 2.4 : 1.6) + 1.8 * movingK;
    for (var pf = 0; pf < puffCount; pf++) {
      var pt = ((animTime * puffRate + pf / puffCount) % 1);
      var pxP = 7.5 + pt * (10 + 7 * movingK) + Math.sin(animTime * 4 + pf * 2.1) * 1.4;
      var pyP = -36 - pt * (isHeavy ? 18 : 14);
      var prP = (isHeavy ? 2.1 : 1.6) + pt * (isHeavy ? 4.2 : 3.4);
      var paP = (1 - pt) * (1 - pt) * (appearance === "light" ? 0.34 : (isHeavy ? 0.58 : 0.48));
      if (paP > 0.02) {
        waveGfx.circle(pxP, pyP, prP).fill({ color: isHeavy ? 0xd9e3ef : 0xeaf1fa, alpha: paP });
      }
    }
    /* Tiny snow dust kicked up behind spinning tyres while moving. */
    if (!isIce && movingK > 0.25 && stats.qualityTier < 2) {
      var wDust = [[-14, 0.13], [20, 0.61]];
      for (var wi = 0; wi < wDust.length; wi++) {
        var wdt = ((animTime * 3.8 + wDust[wi][1]) % 1);
        var wdx = wDust[wi][0] + 4 + wdt * 12;
        var wdy = -1.5 - Math.sin(wdt * Math.PI) * 4.5;
        var wda = (1 - wdt) * 0.68 * movingK;
        if (wda > 0.05) waveGfx.circle(wdx, wdy, 1.0 + wdt * 1.2).fill({ color: 0xf4f9ff, alpha: wda });
      }
    }
    /* Playful snow waterfall pouring off the ledge during non-ground unloading + puff on ledge dive. */
    if (!isGroundRoute && isUnloading) {
      var uProg = Number.isFinite(plow.vmT) ? Math.max(0, Math.min(1, plow.vmT / 0.62)) : 0;
      var uFade = 1 - uProg * 0.65;
      /* Shrinking snow mound sliding down inside the concave C-scoop toward the cutting lip */
      var resK = Math.max(0, 1 - uProg * 1.15);
      if (resK > 0.05) {
        waveGfx.moveTo(-31.2, -3.2)
          .quadraticCurveTo(-29.2, -3.2 - 12 * resK, -33.6 - 2 * (1 - resK), -2.4 - 11.5 * resK)
          .quadraticCurveTo(-37.2, -2.0 - 5 * resK, -39.0, -1.6)
          .lineTo(-31.2, -3.2).closePath()
          .fill({ color: 0xf4f8fe, alpha: 0.92 * resK });
      }
      for (var wf = 0; wf < 5; wf++) {
        var wt = ((animTime * 4.0 + wf * 0.21) % 1);
        var wx = -39 - wt * (10 + wf * 2.2) - (wf % 2) * 1.8;
        var wy = -2 + wt * wt * (22 + (wf % 3) * 6);
        var wr = (2.1 + (wf % 3) * 0.9) * (1 - wt * 0.35);
        waveGfx.circle(wx, wy, wr).fill({ color: wf % 2 ? 0xfcfdff : 0xdbe7f6, alpha: (1 - wt * 0.72) * 0.90 * uFade });
      }
    }
    if (!isGroundRoute && diveT > 0.05 && diveT < 0.88) {
      var pk = (diveT - 0.05) / 0.83;
      for (var dp = 0; dp < 3; dp++) {
        var pxD = 12 + dp * 6 + pk * 8;
        var pyD = -3 - Math.sin(pk * Math.PI) * (4 + dp * 2);
        var prD = (1.8 + dp * 0.8) * (0.7 + 0.5 * pk);
        waveGfx.circle(pxD, pyD, prD).fill({ color: 0xf4f9ff, alpha: (1 - pk) * 0.78 });
      }
    }
    var wm = (!isGroundRoute && isExiting) ? 0 : (Number.isFinite(plow.waveMass) ? plow.waveMass : 0);
    /* SnowFX 5.2：MPM 连续雪浪在画面上时程序化楔形让位（两层雪浪叠在一起是一块白幕）；它离开后在 RAX_SNOW_WAVE_HOLD
     * 秒内淡入——补丁尾部轮廓已空时立刻全额顶上，相邻补丁之间的几帧间隔只是淡淡一层（Canvas2D 同口径）。 */
    var sinceWave = animTime - mpmFreshAt, waveFade = sinceWave > 0 ? Math.min(1, sinceWave / RAX_SNOW_WAVE_HOLD) : 0;
    if (wm > 0.6 && waveFade > 0.01) {
      /* SnowFX 5.0（goal 9.5）不对称雪浪：后坡陡（贴铲斗挤压面）、波峰靠后、前坡缓长带雪尖——高度随负载增强。
       * SnowFX 5.2 R2 复核：改卷浪（39 的 raxSnowPlowWaveShape／raxSnowPlowWaveDraw）——唇部前卷、前坡背光面冷灰、
       * 铲斗接触处压暗、波峰亮边、两道层理、唇外三粒雪雾；卸雪时前倾（pour）。Canvas2D（11）走同一份几何与颜色。
       * SnowFX 5.2 R2（性能）：适配器只建一份（闭包读 activeWaveGfx）——铲车载雪的每一帧都走这里，旧写法
       * 每帧新建 1 个对象＋8 个闭包。 */
      activeWaveGfx = waveGfx;
      /* SnowFX 5.2 R4.1：第三参是动画钟——卷浪的背肩／波峰／前鼓包／唇部随时间慢摆（39 的 raxSnowPlowWaveShape），重载时不再是一块定型的平台。 */
      raxSnowPlowWaveDraw(plowWaveAdapter, raxSnowPlowWaveShape(wm, raxSnowPlowWavePour(plow), animTime), waveFade);
    }
  }
  /* SnowTale Festive:1113-1141 edge-exit dive: 0.72s quadratic arc (rotate 0.96, scale 0.55) with a
   * 0.32s-delayed 0.40s fade on window/dock surfaces; Ground fades in 0.3s. */
  function syncPlowExit(snapshot) {
    var exit = snapshot.plowExit;
    if (!exit) return;
    var t = Math.max(0, Math.min(1, exit.age / exit.life));
    var ease = t * t * (3 - 2 * t);
    var isGround = exit.routeClass === "ground";
    var box = isGround && groundPlowBox ? groundPlowBox : plowBox;
    var sprite = isGround && groundPlowSprite ? groundPlowSprite : plowSprite;
    if (isGround) { plowBox.visible = false; if (groundPlowBox) groundPlowBox.visible = true; }
    else { if (groundPlowBox) groundPlowBox.visible = false; plowBox.visible = true; }
    var dir = exit.dir === -1 ? -1 : 1, size = exit.scale;
    var tex = plowTextureFor(exit.style);
    if (sprite.texture !== tex) sprite.texture = tex;
    /* Smooth coasting fade-out instead of abrupt disappearance. */
    box.position.set(exit.x + dir * 10 * size * (1 - (1 - t) * (1 - t)), exit.y - ease * 1.2 * size);
    box.scale.set(-dir * size, size);
    box.rotation = -ease * 0.04;
    box.alpha = Math.max(0, 1 - ease);
    if (plowBeacon) plowBeacon.visible = false;
  }
  /* 遮挡区（弹窗、气泡等宿主交互控件）内不出短命粒子：雪花在 syncFlakes 里按带 feather 的 signedDist 完全剔除，
   * 飞溅／迸发／星光／灯闪只做同区域的点剔除（寿命 ≤1.25 秒，不需要过渡）。 */
  function inHardZone(x, y) {
    var zones = host.hardZones || [];
    for (var i = 0; i < zones.length; i++) { var q = zones[i]; if (x >= q.x && x <= q.x + q.width && y >= q.y && y <= q.y + q.height) return true; }
    return false;
  }
  function syncFx(snapshot) {
    var bulbTex = assets.get("bulb.glow"), dotTex = assets.get("fx.dot"), heartTex = assets.get("fx.heart");
    (snapshot.glints || []).forEach(function (gl) {
      if (inHardZone(gl.x, gl.y)) return;
      var t = gl.age / gl.life, sc = t < 0.26 ? 0.35 + (t / 0.26) * 0.8 : 1.15 - ((t - 0.26) / 0.74) * 0.55;
      var sp = getSprite(pools.glints, layers.fx, bulbTex, 0.5, 0.5, "add");
      sp.position.set(gl.x, gl.y); sp.width = 14 * sc; sp.height = 14 * sc; sp.tint = 0xffcc6b;
      sp.alpha = t < 0.26 ? 0.9 : Math.max(0, 0.75 * (1 - (t - 0.26) / 0.74));
    });
    (snapshot.clumps || []).forEach(function (cl) {
      if (!cl.pw && inHardZone(cl.x, cl.y)) return;   /* pw＝鼠标扫风扬起的雪粉：允许飘过胶囊等硬区（小而淡、短命） */
      var sp = getSprite(pools.clumps, layers.fx, dotTex);
      sp.position.set(cl.x, cl.y); sp.width = cl.r * 2.2; sp.height = cl.r * 2.2; sp.tint = 0xf5f9ff;
      sp.alpha = Math.max(0, 0.95 * (1 - cl.age / cl.life));
    });
    (snapshot.sparkles || []).forEach(function (sk) {
      if (inHardZone(sk.x, sk.y)) return;
      var g = sk.age / sk.life, sp = getSprite(pools.sparkles, layers.fx, bulbTex, 0.5, 0.5, "add");
      sp.position.set(sk.x, sk.y); var r = sk.r * 3 * (1 - 0.8 * g); sp.width = r; sp.height = r;
      sp.tint = sk.gold ? 0xffdb57 : 0xd1f0ff; sp.alpha = Math.max(0, 0.92 * (1 - g));
    });
    (snapshot.bursts || []).forEach(function (bu) {
      if (inHardZone(bu.x, bu.y)) return;
      var a = Math.max(0, 1 - bu.age / bu.life);
      var sp = getSprite(pools.bursts, layers.fx, bu.heart ? heartTex : dotTex);
      sp.position.set(bu.x, bu.y); var sz = (bu.heart ? 10 : 6) * (0.4 + 0.6 * a);
      sp.width = sz; sp.height = sz; sp.tint = bu.heart ? 0xffffff : bu.gold ? 0xffd657 : 0xffffff; sp.alpha = a;
    });
    /* SnowFX 4.1 · F4：圆环极光升级为低干扰多层极光带——预烘焙小纹理（aurora.band），每处极光
     * ≤3 个半透明 Sprite 以不同速度缓慢横移＋alpha 随寿命渐隐；参数由 age/seed（缺失用 region+age 推）
     * 决定、两条后端共用（39 的 raxSnowAuroraBandPose）；readingZones 内保持低 alpha；档位 ≥2 不画。 */
    var bandTex = stats.qualityTier < 2 ? assets.get("aurora.band") : null;
    if (bandTex) {
      var readZones = host.readingZones || [];
      (snapshot.auroras || []).forEach(function (au) {
        var t = au.age / au.life;
        if (!(t >= 0) || t >= 1) return;
        var lowAlpha = 1;
        for (var rz = 0; rz < readZones.length; rz++) {
          var q = readZones[rz];
          if (au.x >= q.x - 60 && au.x <= q.x + q.width + 60 && au.y >= q.y - 40 && au.y <= q.y + q.height + 40) { lowAlpha = 0.35; break; }
        }
        for (var b = 0; b < 3; b++) {
          var pose = raxSnowAuroraBandPose(au, b);
          var sp = getSprite(pools.auroraBands, layers.fx, bandTex, 0.5, 1, "add");
          sp.position.set(au.x + pose.drift + (b - 1) * 14, au.y + pose.dy);
          sp.width = pose.w; sp.height = pose.h;
          sp.rotation = pose.tilt;
          sp.alpha = pose.alpha * lowAlpha;
        }
      });
    }
    meteorGfx.clear();
    /* 审查 A P3-11：尘埃抖动种子取「首见位置」（与 Canvas2D 的 prev.origin 同口径），否则每帧重掷、尾迹逐帧跳变。 */
    var meteorSeen = Object.create(null);
    (snapshot.meteors || []).forEach(function (m) {
      var fade = m.age < 0.45 ? 1 : Math.max(0, 1 - (m.age - 0.45) / 0.6);
      var vx = m.vx || 360, vy = m.vy || -140;
      var tr = meteorTrack[m.region];
      if (!tr || !(m.age > tr.age)) tr = meteorTrack[m.region] = { x: m.x, y: m.y, age: m.age }; else tr.age = m.age;
      meteorSeen[m.region] = true;
      /* SnowFX 4.1 · F5：GPU 补上 Canvas2D 早已有的 14 颗尘埃尾迹（同一份 raxSnowMeteorDustAt 参数）；
       * 仍是一个 Graphics，不新增显示对象。 */
      for (var dk = 0; dk < 14; dk++) {
        var dust = raxSnowMeteorDustAt(m, { x: tr.x, y: tr.y }, { x: vx, y: vy }, dk);
        if (!dust) continue;
        meteorGfx.circle(dust.x, dust.y, Math.max(0.3, dust.r)).fill({ color: dust.golden ? 0xffd27a : 0xdff3ff, alpha: (dust.golden ? 0.95 : 1) * dust.alpha });
      }
      meteorGfx.moveTo(m.x - vx * 0.36, m.y - vy * 0.36).lineTo(m.x, m.y).stroke({ width: 4.6, color: 0x94e0ff, alpha: 0.72 * fade, cap: "round" });
      meteorGfx.moveTo(m.x - vx * 0.36, m.y - vy * 0.36).lineTo(m.x, m.y).stroke({ width: 2.0, color: 0xfffadb, alpha: 0.92 * fade, cap: "round" });
      /* Soft bloom halo + crisp 4-point star flare at meteor head */
      meteorGfx.circle(m.x, m.y, 8.2 * (0.7 + 0.3 * fade)).fill({ color: 0x94e0ff, alpha: 0.22 * fade });
      var flR = (8.5 + 2.2 * Math.sin(animTime * 22)) * (0.65 + 0.35 * fade);
      meteorGfx.moveTo(m.x - flR, m.y).lineTo(m.x + flR, m.y)
        .moveTo(m.x, m.y - flR).lineTo(m.x, m.y + flR)
        .stroke({ width: 1.3, color: 0xfffadb, alpha: 0.85 * fade, cap: "round" });
      meteorGfx.circle(m.x, m.y, 4.2).fill({ color: 0xfff5b8, alpha: fade });
    });
    Object.keys(meteorTrack).forEach(function (k) { if (!meteorSeen[k]) delete meteorTrack[k]; });
  }
  /* SnowFX 4.1 · 统一光照：发光元素共用一个 additive 光源池（bulb.glow，上限 12）——
   * 本帧先 requestLight 收集（优先级高的保留），flushLights 按优先级物化成池中 Sprite；
   * 每帧全部重注册、_used 复位复用同一批节点，不新增 Shader pass、无逐帧纹理生成。
   * 已接入：sleighAura（雪橇暖光）。W5 接线：lamp.post 暖光点、fire.pit 闪烁（贴图已烘焙）。 */
  function requestLight(x, y, w, h, tint, alpha, priority) {
    if (!(alpha > 0.01) || !assets) return;
    lightBuf.push([x, y, w, h, tint, alpha, priority || 0]);
  }
  function flushLights() {
    /* 只在请求数超过池上限时才需要排序挑前 12；additive 叠加与顺序无关，≤上限时免排序。 */
    if (lightBuf.length > RAX_SNOW_LIGHT_POOL_MAX) lightBuf.sort(function (a, b) { return b[6] - a[6]; });
    var glowTex = assets ? assets.get("bulb.glow") : null, n = 0;
    if (glowTex) {
      n = Math.min(lightBuf.length, RAX_SNOW_LIGHT_POOL_MAX);
      for (var i = 0; i < n; i++) {
        var L = lightBuf[i], sp = getSprite(pools.lights, layers.lights, glowTex, 0.5, 0.5, "add");
        sp.position.set(L[0], L[1]); sp.width = L[2]; sp.height = L[3]; sp.tint = L[4]; sp.alpha = L[5];
      }
    }
    lightBuf.length = 0;
    stats.lights = n;
  }
  /* SnowFX 4.1 · F13：低层局部雪雾——一张预烘焙雾条 Sprite（宽度＝视口、高 ≤36px）贴窗口底，
   * 强度走 39 的 raxSnowFogStrength（simulation.fogDensity(x)，缺失回 pile 高度归一化；
   * readingZones 压低），每帧只改 alpha／位置／宽高（Sprite 变换，零纹理／顶点上传）；
   * 档位 ≥2 隐藏。getStats().grid 的 3×3 统计保留：tests/theme-snow-realism.test.cjs 的
   * 「middle has natural snowfall」按它累计中心格可见雪量，删除会让既有固定种子回归红。 */
  function syncFootprints() {
    if (!ambientFxGfx || stats.qualityTier >= 2) return;
    /* Footprints themselves are already rendered cleanly via raxSnowFootprintList in syncShadows();
     * only compacted twin tyre tracks behind the moving snowplow are drawn here (avoids double-draw). */
    var dtTr = renderFrameDt || (1 / 60);
    for (var t = plowTracks.length - 1; t >= 0; t--) {
      var tr = plowTracks[t];
      tr.age += dtTr;
      if (tr.age >= tr.life) { plowTracks.splice(t, 1); continue; }
      var ta = (1 - tr.age / tr.life) * (appearance === "light" ? 0.28 : 0.36);
      emitAmbDot(tr.x, tr.y - 0.8, 5.5 * tr.size, 1.3 * tr.size, 0x7690b2, ta);
    }
  }
  function syncAmbient(snapshot) {
    var fogA = 0;
    if (stats.qualityTier < 2 && assets && host && host.viewport) {
      var vw2 = host.viewport.width || 1280, vh2 = host.viewport.height || 745;
      var strength = raxSnowFogStrength(simulation, host, snapshot, vw2, vh2);
      fogA = strength * 0.16;
      if (!fogSprite) {
        var fogTex = assets.get("fog.bar");
        if (fogTex) { fogSprite = new Pixi.Sprite(fogTex); fogSprite.anchor.set(0, 1); layers.fog.addChild(fogSprite); }
      }
      if (fogSprite) {
        fogSprite.visible = fogA > 0.004;
        fogSprite.alpha = fogA;
        fogSprite.position.set(0, vh2);
        fogSprite.width = vw2;
        fogSprite.height = Math.min(36, Math.max(18, 22 + strength * 10));
      }
    } else if (fogSprite) fogSprite.visible = false;
    stats.fog = fogA;
    /* Subtle slanted wind streaks sweeping across the viewport during moderate gusts, AI wind, or blizzard */
    if (ambientFxGfx && stats.qualityTier < 2 && host && host.viewport) {
      var wNow = snowWind(), wvx = wNow && Number.isFinite(wNow.x) ? wNow.x : 0;
      if (Math.abs(wvx) > 55) {
        var gustK = Math.min(1, (Math.abs(wvx) - 55) / 110);
        var gDir = wvx >= 0 ? 1 : -1;
        var vwW = host.viewport.width || 1280, vhW = host.viewport.height || 745;
        for (var ws = 0; ws < 6; ws++) {
          var wt = ((animTime * (1.25 + ws * 0.16) + ws * 0.19) % 1);
          var sx = gDir > 0 ? (-140 + wt * (vwW + 280)) : (vwW + 140 - wt * (vwW + 280));
          var sy = vhW * (0.12 + ws * 0.145) + Math.sin(animTime * 1.9 + ws * 1.5) * 14;
          var len = 76 + (ws % 3) * 28;
          var wa = Math.sin(wt * Math.PI) * (appearance === "light" ? 0.14 : 0.22) * gustK;
          if (wa > 0.01) {
            ambientFxGfx.moveTo(sx, sy).lineTo(sx + gDir * len, sy + 12)
              .stroke({ width: 1.35, color: appearance === "light" ? 0x6f8db0 : 0xf2f8ff, alpha: wa, cap: "round" });
          }
        }
        /* Spindrift: tiny blowing snow wisps skimming downwind off thick snowbank crests */
        var pList = snapshot.piles || [], spun = 0;
        for (var pi = 0; pi < pList.length && spun < 8; pi++) {
          var pl = pList[pi];
          if (!pl || !pl.heights || !pl.baseProfile || !pl.heights.length) continue;
          var pLen = pl.heights.length, stepB = Math.max(1, Math.floor(pLen / 8));
          for (var bi = stepB >> 1; bi < pLen && spun < 8; bi += stepB) {
            var bh = pl.heights[bi] || 0;
            if (bh < 12) continue;
            var pt = ((animTime * (1.8 + (spun % 3) * 0.35) + spun * 0.31) % 1);
            var px0 = pl.x0 + (bi + 0.5) * (pl.binWidth || 4) + gDir * pt * 26;
            var py0 = (pl.baseProfile[bi] || pl.baseY) - bh - 1.5 - Math.sin(pt * Math.PI) * 5.5;
            var pa = Math.sin(pt * Math.PI) * (appearance === "light" ? 0.32 : 0.48) * gustK;
            if (pa > 0.04) {
              emitAmbDot(px0, py0, 2.2 + pt * 2.8, 0.9 + pt * 0.4, 0xf4f9ff, pa);
              spun++;
            }
          }
        }
      }
    }
  }
  /* SnowFX 4.1 · F15-a：新装饰（冰棱／路灯／可点灭篝火）的 GPU 同步。全部走缓存贴图的 Sprite 池
   * （零逐帧纹理生成；几何不变时只有变换写回）；暖光经统一光源池 requestLight，优先级 1——低于
   * 雪橇光晕的 2。火光明暗与烟用 39 的共享位姿（快照的模拟钟驱动，与 Canvas2D 同相位）；熄灭时
   * 光与烟都不出。数量口径写进 stats.decor，与 Canvas2D 的 diagnostics().decor 对拍。 */
  function syncDecorItems(snapshot) {
    var lampTex = assets.get("lamp.post"), fireTex = assets.get("fire.pit"), dotTex = assets.get("fx.dot");
    var lamps = snapshot.lamps || [], icicles = snapshot.icicles || [], cf = snapshot.campfire || null;
    var i;
    /* 零逐帧上传：路灯／冰棱／篝火底座都是静态立件——快照签名没变就不写变换（Sprite 池仍照常
     * 复位复用，_used 记账不变）；几何变化（落位／收回／雪面涨落）才重定位。 */
    var sig = "";
    for (i = 0; i < lamps.length; i++) sig += lamps[i].id + "@" + (lamps[i].x | 0) + "," + (lamps[i].y | 0) + ";";
    for (i = 0; i < icicles.length; i++) sig += icicles[i].region + ":" + (icicles[i].x | 0) + "," + (icicles[i].y | 0) + "," + (icicles[i].len | 0) + "," + (icicles[i].k | 0) + ";";
    sig += "#" + (cf ? cf.id + "," + (cf.x | 0) + "," + (cf.y | 0) : "-");
    var moved = sig !== lastDecorSig;
    lastDecorSig = sig;
    for (i = 0; i < lamps.length; i++) {
      var lamp = lamps[i];
      if (!lampTex || !Number.isFinite(lamp.x) || !Number.isFinite(lamp.y)) continue;
      var sp = getSprite(pools.decor, layers.trees, lampTex, 0.5, 62 / 64);
      if (moved) sp.position.set(lamp.x, lamp.y);
      requestLight(lamp.x, lamp.y - 56, 90, 74, 0xffd27a, 0.16, 1);   /* 路灯暖光（低于雪橇光晕的优先级 2） */
      requestLight(lamp.x, lamp.y - 2, 118, 28, 0xffd284, appearance === "light" ? 0.07 : 0.18, 0);   /* 雪面暖光倒影（优先级 0 不挤掉主光） */
    }
    for (i = 0; i < icicles.length; i++) {
      var ic = icicles[i], tex = icicleNeedleTex[(ic.k || 0) % 3] || icicleStripTex;
      if (!tex || !Number.isFinite(ic.x) || !Number.isFinite(ic.y) || !(ic.len > 0)) continue;
      var isp = getSprite(pools.icicles, layers.trees, tex, 0.5, 0);
      /* 冰棱的宽高每帧都写：getSprite 复位 scale，而宽高在 Pixi 里就是 scale——放进 moved 门控会让没变的帧
       * 弹回贴图原尺寸（18×22），雪高缓变跨整数时整排一闪一闪。池至多几枚，代价可忽略。 */
      isp.position.set(ic.x, ic.y); isp.width = 10; isp.height = Math.max(2, ic.len);
      /* Occasional cold crystal glint at icicle tip + slow melting water drip on longer icicles */
      if (ambientFxGfx && stats.qualityTier < 2) {
        var iLen = Math.max(2, ic.len);
        var gp = ((animTime * 0.45 + i * 0.37) % 1);
        if (gp < 0.16) {
          var ga = Math.sin((gp / 0.16) * Math.PI) * 0.85;
          emitAmbDot(ic.x, ic.y + iLen, 2.0, 2.0, 0xeef8ff, ga, "add");
        }
        if (iLen >= 12) {
          var dp = ((animTime * 0.21 + i * 0.43) % 1);
          if (dp < 0.28) {
            var grow = dp / 0.28;
            emitAmbDot(ic.x, ic.y + iLen + grow * 0.8, 0.7 + grow * 0.9, 0.7 + grow * 0.9, 0xdff2ff, 0.55 + grow * 0.35);
          } else if (dp < 0.82) {
            var ft = (dp - 0.28) / 0.54;
            emitAmbDot(ic.x, ic.y + iLen + ft * ft * 34, 1.0, 1.8, 0xdff2ff, (1 - ft * 0.5) * 0.82);
          } else {
            var spT = (dp - 0.82) / 0.18;
            emitAmbDot(ic.x, ic.y + iLen + 34, 1.0 + spT * 3.0, 1.0 + spT * 3.0, 0xeef8ff, (1 - spT) * 0.45, "add");
          }
        }
      }
    }
    var campfireCount = 0;
    if (cf && fireTex && Number.isFinite(cf.x) && Number.isFinite(cf.y)) {
      campfireCount = 1;
      var fsp = getSprite(pools.decor, layers.trees, fireTex, 0.5, 16 / 18);
      if (moved) fsp.position.set(cf.x, cf.y);
      if (cf.lit) {
        var clock = Number.isFinite(snapshot.clock) ? snapshot.clock : 0;
        var fl = raxSnowFireFlicker(clock);
        requestLight(cf.x, cf.y - 10, 120 * fl, 84 * fl, 0xff9a4a, 0.20 + 0.10 * (fl - 0.78) / 0.22, 1);   /* 缓慢明暗的暖光 */
        requestLight(cf.x, cf.y + 1, 146 * fl, 34 * fl, 0xffa452, (appearance === "light" ? 0.08 : 0.22) * fl, 0);   /* 雪地暖橙反光 */
        /* Animated flickering flame tongues & drifting warm embers */
        if (ambientFxGfx && stats.qualityTier < 2) {
          var sway = Math.sin(animTime * 7.2) * 1.4;
          var fh = 7.5 + 3.2 * (fl - 0.78) / 0.22;
          ambientFxGfx.moveTo(cf.x - 5.2, cf.y - 4.2)
            .quadraticCurveTo(cf.x - 4.4, cf.y - 4.2 - fh * 0.65, cf.x + sway * 0.6, cf.y - 4.2 - fh)
            .quadraticCurveTo(cf.x + 4.4, cf.y - 4.2 - fh * 0.65, cf.x + 5.2, cf.y - 4.2).closePath()
            .fill({ color: 0xff6a1a, alpha: 0.90 });
          ambientFxGfx.moveTo(cf.x - 3.3, cf.y - 4.0)
            .quadraticCurveTo(cf.x - 2.6, cf.y - 4.0 - fh * 0.50, cf.x + sway, cf.y - 4.0 - fh * 0.78)
            .quadraticCurveTo(cf.x + 2.6, cf.y - 4.0 - fh * 0.50, cf.x + 3.3, cf.y - 4.0).closePath()
            .fill({ color: 0xffb338, alpha: 0.94 });
          ambientFxGfx.ellipse(cf.x + sway * 0.35, cf.y - 6.6, 2.0, 2.9).fill({ color: 0xfff0a0, alpha: 0.92 });
          for (var em = 0; em < 4; em++) {
            var et = ((animTime * 0.85 + em * 0.26) % 1);
            var ex = cf.x + Math.sin(animTime * 3.8 + em * 2.1) * (3.5 + et * 4.5);
            var ey = cf.y - 10 - et * 26;
            emitAmbDot(ex, ey, 1.6 + (1 - et) * 1.0, 1.6 + (1 - et) * 1.0, em % 2 ? 0xffd166 : 0xff7b2e, (1 - et) * 0.92, "add");
          }
        }
        for (var s = 0; s < 3; s++) {
          var puff = raxSnowCampfireSmoke(cf, clock, s);
          if (!puff || !dotTex || !(puff.alpha > 0.01)) continue;
          var psp = getSprite(pools.smoke, layers.fx, dotTex);
          psp.position.set(puff.x, puff.y); psp.width = puff.r * 2.4; psp.height = puff.r * 2.4;
          psp.tint = 0xdfe7ef; psp.alpha = puff.alpha;
        }
      }
    }
    /* campfireAt：火坑的屏幕坐标与点燃态（只读诊断，供真机验收定位点击；不是遥测，不上传）。 */
    stats.decor = { lamps: lamps.length, icicles: icicles.length, campfire: campfireCount, visitors: visitorDrawn };
    stats.campfireAt = cf && Number.isFinite(cf.x) && Number.isFinite(cf.y) ? { x: Math.round(cf.x), y: Math.round(cf.y), lit: cf.lit === true } : null;   /* 独立键：decor 的四项计数两后端对拍，不混入坐标 */

  }
  /* 每帧一次：帧间隔（与上一帧的间隔）＋本帧场景耗时喂给阶梯；档位变化即套用。恢复后的第一帧
   * （间隔 >250ms 或首帧）不计入统计。 */
  function resetLadder() {
    if (!ladder) return;
    ladder.reset(opts.quality === "balanced" ? "balanced" : "adaptive");
    applyTier(ladder.level); stats.qualityTier = ladder.level; stats.qualityReason = ladder.reason; lastFrameAt = null;
  }
  /* W2·A04（02-S2「背景恢复重置计时窗口」）：后台／隐藏恢复、揭开、焦点回来、上下文恢复时清空阶梯的
   * 降档／恢复连续计数——恢复后的证据从零开始，档位本身不动（画质适配不随一次后台往返翻转）。
   * 雪量、实体与随机序列在模拟层，这里一个字节都不碰（不清雪、不重播种）。 */
  function resetLadderWindows() {
    if (ladder && typeof ladder.resetWindows === "function") ladder.resetWindows();
    lastFrameAt = null;
  }
  function observeFrame() {
    if (!ladder) return;
    if (throttled) { lastFrameAt = null; return; }
    var t1 = nowMs(), frameMs = lastFrameAt === null ? NaN : t1 - lastFrameAt;
    lastFrameAt = t1;
    var before = ladder.level;
    ladder.observe(t1, frameMs, stats.costMs);
    if (ladder.level !== before) { applyTier(ladder.level); stats.qualityTier = ladder.level; stats.qualityReason = ladder.reason; }
  }
  return {
    mount: function (pixiRenderer) {
      if (typeof raxCreateSnowLadder === "function") {
        /* SnowFX 4.1 · F6：预算显式传目标刷新周期（缺省 60Hz），不在这里学观测帧间隔——高刷屏的短帧间隔
         * 不是更紧的预算，正常的 60Hz 帧不会被记成丢帧。节能档（30Hz 目标）由桥经 opts.budgetMs 传入。 */
        ladder = raxCreateSnowLadder({ policy: opts.quality === "balanced" ? "balanced" : "adaptive",
          budgetMs: Number.isFinite(opts.budgetMs) && opts.budgetMs > 0 ? opts.budgetMs : RAX_SNOW_TARGET_BUDGET_MS });
        stats.qualityTier = ladder.level; stats.qualityReason = ladder.reason;
        applyTier(ladder.level);
      }
      assets = raxCreateSnowTaleAssets(Pixi, doc, opts.res || null);
      plowTexByKey = {};   /* SnowFX 5.2 R2：assets 每次挂载重建，贴图缓存一并作废（不留旧实例的纹理引用） */
      /* SnowFX 5.2 R2：R2 的各绘制节点随每次挂载重建（同 assets／pileMesh 的生命周期）。 */
      duneLayers = null; waveMesh = null; duneBack = null; duneFront = null; surfaceFx = null; rutGfx = null; avalancheGfx = null; corniceGfx = null; mpmDrawn = false;
      renderDpr = (pixiRenderer && pixiRenderer.app && pixiRenderer.app.renderer && pixiRenderer.app.renderer.resolution) ||
        (typeof window !== "undefined" && window.devicePixelRatio ? Math.min(2, window.devicePixelRatio) : 1);
      snowRenderer = pixiRenderer;
      limitSnowPixels(host.viewport.width, host.viewport.height);
      /* 两根容器：snowRoot 带表面遮罩（积雪/雪花严格贴着 ZCode 表面），actorRoot 不带遮罩
       * （雪人礼帽、驯鹿鹿角、圣诞树尖、雪橇可以完整伸出表面，不再被一刀切平）。 */
      root = new Pixi.Container(); root.label = "snowtale-snow";
      actorRoot = new Pixi.Container(); actorRoot.label = "snowtale-actors";
      /* No Pixi mask: every snow/actor draw call clamps to its own surface rect instead.
       * PixiJS v8 Graphics masks are unreliable across context restore and hide the whole
       * subtree when made invisible, so clipping is done per-draw in syncPiles/syncFlakes. */
      pixiRenderer.stage.addChild(root);
      pixiRenderer.stage.addChild(actorRoot);
      layers = {
        snowFar: new Pixi.Container(), piles: new Pixi.Container(),
        shadows: new Pixi.Container(), trees: new Pixi.Container(), snowmen: new Pixi.Container(), snowNear: new Pixi.Container(),
        buddies: new Pixi.Container(), gifts: new Pixi.Container(), festive: new Pixi.Container(), fx: new Pixi.Container(),
        fog: new Pixi.Container(), lights: new Pixi.Container()
      };
      [layers.snowFar, layers.piles, layers.snowNear].forEach(function (l) { root.addChild(l); });
      /* 接触阴影压在雪面上、角色脚下（先于所有前景层加入）。fog／lights 追加在 fx 之后：
       * 既有夹具按下标取 fx 层（actorRoot.children[6]），新层只能往后加。 */
      [layers.shadows, layers.trees, layers.snowmen, layers.buddies, layers.gifts, layers.festive, layers.fx, layers.fog, layers.lights].forEach(function (l) { actorRoot.addChild(l); });
      /* Ground plow sits beneath pileMesh inside layers.piles (no addChildAt needed). */
      groundPlowBox = new Pixi.Container(); groundPlowBox.visible = false;
      groundPlowSprite = new Pixi.Sprite(assets.get("plow.classic")); groundPlowSprite.anchor.set(44 / 88, 42 / 44); groundPlowBox.addChild(groundPlowSprite);
      groundPlowWheels = [-14, 20].map(function (wx) {
        var w = new Pixi.Sprite(assets.get("plow.wheel")); w.anchor.set(0.5); w.position.set(wx, -5.5); groundPlowBox.addChild(w); return w;
      });
      groundPlowWaveGfx = new Pixi.Graphics(); groundPlowBox.addChild(groundPlowWaveGfx);
      layers.piles.addChild(groundPlowBox);
      /* Live GL context in: the mesh compiles its GLSL for the context's version before creating any
       * Mesh (WebGL2 → ES 300 with fwidth; WebGL1 → ES 100) and falls back to Graphics on failure. */
      var liveGl = pixiRenderer && pixiRenderer.app && pixiRenderer.app.renderer && pixiRenderer.app.renderer.gl ? pixiRenderer.app.renderer.gl : null;
      glLive = liveGl;
      pileMesh = typeof raxCreateSnowPileMesh === "function" ? raxCreateSnowPileMesh(Pixi, layers.piles, appearance, liveGl) : null;
      /* SnowFX 5.2 R2 · 纵深容器：雪堆层内的次序＝背景丘层 → 地面铲车 → 主体雪面网格 → 表面效果（车辙／雪崩／雪檐）→
       * 前景丘层。只在对应分片在场时才建——旧夹具的层级与子节点计数同 R2 之前。 */
      duneBack = null; duneFront = null; surfaceFx = null;
      if (typeof raxSnowDuneLayersCreate === "function") {
        duneBack = new Pixi.Container(); duneBack.label = "snowtale-dune-back"; layers.piles.addChildAt(duneBack, 0);
        duneFront = new Pixi.Container(); duneFront.label = "snowtale-dune-front";
      }
      if (typeof raxSnowRutsDraw === "function" || typeof raxSnowAvalancheDraw === "function" || typeof raxSnowCorniceDraw === "function") {
        surfaceFx = new Pixi.Container(); surfaceFx.label = "snowtale-surface-fx"; layers.piles.addChild(surfaceFx);
        if (typeof raxSnowRutsDraw === "function") { rutGfx = new Pixi.Graphics(); surfaceFx.addChild(rutGfx); }
        if (typeof raxSnowAvalancheDraw === "function") { avalancheGfx = new Pixi.Graphics(); surfaceFx.addChild(avalancheGfx); }
        if (typeof raxSnowCorniceDraw === "function") { corniceGfx = new Pixi.Graphics(); surfaceFx.addChild(corniceGfx); }
      }
      if (duneFront) layers.piles.addChild(duneFront);
      if (duneBack && duneFront) duneLayers = raxSnowDuneLayersCreate({ Pixi: Pixi, backParent: duneBack, frontParent: duneFront, appearance: appearance, gl: liveGl, dpr: renderDpr });
      /* 雪花图集：所有子帧共用一个 TextureSource（实例化批按 source 绑定、按子帧 UV 取样）。
       * 只取 source——instanced 路径不建任何子帧 Texture（sprite 路径按需惰性创建）。 */
      flakeAtlasSource = assets.flakeAtlasSource ? assets.flakeAtlasSource() : null;
      ensureFlakeBatch();
      snowmanLayer = new Pixi.Container(); layers.snowmen.addChild(snowmanLayer);
      snowmanGfx = new Pixi.Graphics(); layers.snowmen.addChild(snowmanGfx);
      ladderGfx = new Pixi.Graphics(); layers.buddies.addChild(ladderGfx);   /* 先于雪花炮与伙伴加入：梯子画在最下面，爬梯的人画在梯子前面 */
      cannonGfx = new Pixi.Graphics(); layers.buddies.addChild(cannonGfx);
      meteorGfx = new Pixi.Graphics(); layers.festive.addChild(meteorGfx);
      sleighGfx = new Pixi.Graphics(); layers.festive.addChild(sleighGfx);
      /* SnowFX 5.1（goal 10.5）：MPM 材料点层——短期效果层（fx），patch 活动期才画；
       * 不进雪体层（那层的 Graphics 语义＝材质档降级画法，混入会破坏「找材质档画笔」的测试探针）。 */
      mpmGfx = new Pixi.Graphics(); layers.fx.addChild(mpmGfx);
      /* SnowFX 5.2 R2：二维密度场雪浪的绘制节点（预分配网格＋局部密度纹理；着色器预编译不过时退回上面的
       * mpmGfx 画等密度轮廓）。紧跟 mpmGfx 加入——两者不同帧出画，次序无关紧要。 */
      waveMesh = typeof raxSnowCreateWaveMesh === "function" ? raxSnowCreateWaveMesh({ Pixi: Pixi, parent: layers.fx, gfx: mpmGfx, appearance: appearance, gl: liveGl, dpr: renderDpr }) : null;
      ambientFxGfx = new Pixi.Graphics(); layers.fx.addChild(ambientFxGfx);
      plowBox = new Pixi.Container(); plowBox.visible = false;
      plowSprite = new Pixi.Sprite(assets.get("plow.classic")); plowSprite.anchor.set(44 / 88, 42 / 44); plowBox.addChild(plowSprite);
      plowWheels = [-14, 20].map(function (wx) {
        var w = new Pixi.Sprite(assets.get("plow.wheel")); w.anchor.set(0.5); w.position.set(wx, -5.5); plowBox.addChild(w); return w;
      });
      plowBeacon = new Pixi.Sprite(assets.get("bulb.glow")); plowBeacon.anchor.set(0.5); plowBeacon.position.set(-12, -33.5); plowBeacon.width = 16; plowBeacon.height = 16; plowBeacon.blendMode = "add"; plowBox.addChild(plowBeacon);
      plowWaveGfx = new Pixi.Graphics(); plowBox.addChild(plowWaveGfx);
      layers.festive.addChild(plowBox);
      /* F15-a：冰棱子帧——从 icicle.edge 的子帧框（decor.atlas 内的逻辑坐标，assets.decorFrame）
       * 裁三枚单针（39 的 RAX_SNOW_ICICLE_NEEDLE_PX 是 2x 物理像素中心，除 2 得逻辑中心；
       * 裁剪窗 ±9px、全高——旧版把物理像素当逻辑坐标裁，纵向越界 22px，一并修正），
       * 挂载时一次；裁不出（旧桩缺 Texture/Rectangle）回退整条贴图。 */
      icicleStripTex = assets.get("icicle.edge");
      icicleNeedleTex = [];
      lastDecorSig = null;
      var iceFrame = assets.decorFrame ? assets.decorFrame("icicle.edge") : null;
      if (icicleStripTex && icicleStripTex.source && iceFrame && Pixi.Texture && Pixi.Rectangle) {
        for (var nk = 0; nk < RAX_SNOW_ICICLE_NEEDLE_PX.length; nk++) {
          var cxp = RAX_SNOW_ICICLE_NEEDLE_PX[nk] / 2;   /* 2x 物理中心 → 逻辑中心 */
          icicleNeedleTex.push(new Pixi.Texture({ source: icicleStripTex.source,
            frame: new Pixi.Rectangle(iceFrame.x + cxp - 9, iceFrame.y, 18, iceFrame.h) }));
        }
      }
      /* 实际后端（R01：preference≠实际上下文）：从活体 gl 的 VERSION 与雪面网格预编译结果读出，挂载时记一次，不逐帧查询。 */
      if (debugOn) instrumentGl(liveGl);
      var mesh = pileMesh && typeof pileMesh.stats === "function" ? pileMesh.stats() : null;
      stats.backend = "pixi-" + (liveGl && typeof liveGl.getParameter === "function" ? (/WebGL 2/i.test(String(liveGl.getParameter(liveGl.VERSION))) ? "webgl2" : "webgl1") : "unknown") +
        (mesh && mesh.glsl ? "-" + mesh.glsl : "");
      lastFrameAt = null;
    },
    step: function (dt) {
      if (disposed || !simulation) return;
      simulation.advance(dt);
      animTime += dt;
      /* SnowFX 4.1 · F14：风声强度＝共享风场的归一值（|风|/300 钳 0..1），每帧回给 provider；没有接线时零开销。 */
      if (typeof opts.onWind === "function") { var w = snowWind(); opts.onWind(w ? Math.min(1, Math.abs(w.x) / 300) : 0); }
    },
    render: function () {
      if (disposed || !root || !simulation) return;
      stats.frames++;
      if (wakes) wakes.draw++;   /* 实计：一次 scene.render＝一次真实场景绘制（GPU／WebGL 后端分账；WebGPU 路径同经此处） */
      if (wakesBackends) wakesBackends.webgl++;
      /* 上一帧的 GL 计数（Pixi 的提交发生在上一次 scene.render 之后）：只在调试模式装了计数器时有值。 */
      glFrame = debugOn ? { drawCalls: glCounters.drawCalls, instancedCalls: glCounters.instancedCalls, bufferDataBytes: glCounters.bufferDataBytes, bufferSubDataBytes: glCounters.bufferSubDataBytes } : null;
      glCounters.drawCalls = 0; glCounters.instancedCalls = 0; glCounters.bufferDataBytes = 0; glCounters.bufferSubDataBytes = 0;
      var t0 = nowMs(); stats.costMs = 0;
      /* F2：帧 dt（供雪花实际速度估计）。nowMs 不动或倒退时退回 1/60，不产生虚假速度。
       * 取时点＝本帧的 t0（不加新的 nowMs 调用：取时次数是既有阶梯夹具的相位假设）。 */
      frameDt = lastRenderAt === null || !(t0 > lastRenderAt) ? 1 / 60 : Math.max(1 / 240, Math.min(0.1, (t0 - lastRenderAt) / 1000));
      renderFrameDt = frameDt;   /* SnowFX 5.0：铲车轮距滚动同款帧时长 */
      lastRenderAt = t0;
      var snap = simulation.drawSnapshot ? simulation.drawSnapshot() : simulation.snapshot();
      beginPools();
      /* F3：微晶闪烁的极慢相位——每帧只写 uTime uniform，静态雪面的顶点／索引／纹理上传保持为零。 */
      if (pileMesh && typeof pileMesh.setTime === "function") pileMesh.setTime(snowClock());
      /* SnowFX 5.2 R2：丘层材质里的风纹只靠 uTime／uWind 两个 uniform 慢移（静态雪面仍零上传）。 */
      if (duneLayers && typeof duneLayers.setTime === "function") { var wNow = snowWind(); duneLayers.setTime(snowClock(), wNow && Number.isFinite(wNow.x) ? wNow.x : 0); }
      if (ambientFxGfx) ambientFxGfx.clear();
      syncPiles(snap);
      syncSurfaceFx(snap);
      /* W4·A04：rich 档的雪面点缀与前景层（legacy/simple 零开销短路在各自函数头部）。 */
      syncSurfaceAccents(snap);
      syncFlakes(snap);
      syncForeground(snap);
      syncFootprints(snap);
      syncLadders(snap);
      syncShadows(snap);
      syncTrees(snap);
      syncBallsAndSnowmen(snap);
      syncBuddies(snap);
      syncCannons(snap);
      syncGiftsAndPrizes(snap);
      syncSleigh(snap);
      /* SnowFX 5.2：MPM 连续雪浪先于铲车同步——同一帧里它只要在画面上，程序化楔形雪浪就让位
       * （反过来的话补丁激活的第一帧两层雪浪会叠在一起）。 */
      syncMpm(snap);
      syncPlow(snap);
      stats.mpmVisible = mpmDrawn;   /* goal 16：MPM 结果确实参与可见画面（一维轮廓或二维密度场） */
      syncDecorItems(snap);
      syncFx(snap);
      syncAmbient(snap);
      flushLights();
      hideUnusedPools();
      stats.costMs = nowMs() - t0;
      observeFrame();
      if (stats.frames === 1 && typeof opts.onFirstFrame === "function") { try { opts.onFirstFrame(); } catch (e) { } }
    },
    getStats: function () {
      var out = Object.assign({}, stats, { grid: gridAcc.slice(), flakeLayers: [stats.farCount, stats.midCount, stats.nearCount] });
      /* SnowFX 5.2 R2：丘层与二维雪浪的绘制统计（分片不在时为 null，不外露空对象）。 */
      out.duneLayers = duneLayers && typeof duneLayers.stats === "function" ? duneLayers.stats() : null;
      out.wave = waveMesh && typeof waveMesh.stats === "function" ? waveMesh.stats() : null;
      /* 帧时明细只在调试模式暴露（window.__raxSnowDebug＝true）：平时不外露、不上传。 */
      out.debug = debugOn && ladder ? Object.assign({ budgetMs: ladder.budgetMs, frameCostMs: stats.costMs, uploadBytes: stats.pileUploadBytes,
        uploads: stats.pileUploads, vertexUploads: stats.pileVertexUploads, indexUploads: stats.pileIndexUploads, gl: glFrame,
        flakeBatch: flakeBatch ? flakeBatch.stats() : null }, ladder.block(),
        /* Living Snow World（goal 16）：物理后端／GPU 计数／丘质量等开发诊断——仅调试模式透出。 */
        typeof simulation.debugStats === "function" ? simulation.debugStats() : {},
        { mpmVisible: stats.mpmVisible === true, renderBackend: stats.backend || null }) : null;
      return out;
    },
    setDebug: function (on) {
      debugOn = on === true;
      if (debugOn && glLive) instrumentGl(glLive);
    },
    /* 调试／A-B 用：现场切换雪花绘制路径（未挂载时只改默认值）。 */
    setFlakePath: function (path) {
      var next = path === "instanced" ? "instanced" : "sprite";
      if (next === flakePath) return false;
      flakePath = next; stats.flakePath = next;
      if (flakePath === "sprite" && flakeBatch) { try { flakeBatch.destroy(); } catch (e) { } flakeBatch = null; flakeInst = null; }
      else ensureFlakeBatch();
      return true;
    },
    get flakePath() { return flakePath; },
    resetLadder: resetLadder,
    resetLadderWindows: resetLadderWindows,
    setThrottled: function (on) { throttled = on === true; lastFrameAt = null; },
    /* Phase 7 · Geometry Inspector: read-only structured export. Off by default = zero steady cost
     * (only an on-demand getter + an optional DOM overlay toggled by window.__raxGeometryInspector). */
    getGeometry: function () {
      if (disposed || !root || !simulation) return null;
      var snap = simulation.drawSnapshot ? simulation.drawSnapshot() : simulation.snapshot();
      var surfaces = (host.surfaces || []).map(function (s, i) {
        var pile = snap.piles[i] || null;
        var h = pile ? pile.heights : null;
        var cap = pile ? pile.capProfile : null;
        var base = pile ? pile.baseProfile : null;
        return {
          index: i, id: s.id, sourceId: s.sourceId, role: s.role || null, subtype: s.subtype || null, paneKey: s.paneKey || null,
          kind: s.kind, layerKey: s.layerKey || null, radii: s.radii || null,
          rect: Object.assign({}, s.rect), supportSpan: s.supportSpan ? Object.assign({}, s.supportSpan) : null,
          allowed: s.allowed ? Object.assign({}, s.allowed) : null, degradeReason: s.degradeReason || null,
          occluders: (s.occluders || []).map(function (o) { return Object.assign({}, o); }),
          baseProfile: base ? Array.from(base) : null, capProfile: cap ? Array.from(cap) : null,
          heights: h ? Array.from(h) : null,
          maxHeight: h ? h.reduce(function (m, v) { return Math.max(m, v); }, 0) : 0
        };
      });
      return {
        viewport: Object.assign({}, host.viewport), appearance: appearance, dpr: renderDpr,
        snowViewport: host.snowViewport ? Object.assign({}, host.snowViewport) : null,
        hardZones: (host.hardZones || []).map(function (z) { return Object.assign({}, z); }),
        readingZones: (host.readingZones || []).map(function (z) { return Object.assign({}, z); }),
        surfaces: surfaces,
        plow: snap.plow ? Object.assign({}, snap.plow, { model: snap.plow.model }) : null,
        buddies: (snap.buddies || []).map(function (b) {
          return { id: b.id, kind: b.kind, region: b.region, x: b.x, y: b.y, dir: b.dir, scale: b.scale || 1, surfaceRole: b.surfaceRole || null,
            wallSide: b.wallSide || 0, falling: b.falling === true, climbing: b.climbing === true, climbingToward: b.climbingToward || 0, walking: b.walking === true };
        }),
        /* 梯子（§12）随几何 inspector 一起导出：真机验收时读得到两端坐标与长出来的比例。 */
        ladders: (snap.ladders || []).map(function (ld) { return { id: ld.id, region: ld.region, targetRegion: ld.targetRegion, toward: ld.toward, x0: ld.x0, y0: ld.y0, x1: ld.x1, y1: ld.y1, raise: ld.raise, state: ld.state }; }),
        snowViewportSourceCount: (snap.flakes || []).filter(function (f) { return f.groundGap === true; }).length,
        /* Gift distribution is observable so the sleigh drop spread can be verified in the
         * real host (both edges + middle) instead of inferred from a screenshot. */
        gifts: (snap.gifts || []).map(function (g) { return { id: g.id, region: g.region, x: g.x, y: g.y, resting: g.resting === true, user: g.user === true }; }),
        /* 摆件（§13）同样导出：真机验收拖树／雪人出输入框时读得到位置。 */
        trees: (snap.trees || []).map(function (t) { return { id: t.id, region: t.region, x: t.x, baseY: t.baseY, scale: t.scale || 0, growth: t.growth || 0, user: t.user === true }; }),
        snowmen: (snap.snowmen || []).map(function (m) { return { id: m.id, region: m.region, x: m.x, bottomY: m.bottomY, masses: m.masses.length, user: m.user === true }; }),
        /* 雪球同样导出（1.2.5：摞着的球能拖、不限两个、扔球能打倒）：真机验收时读得到位置、大小与托在谁上面。 */
        balls: (snap.balls || []).map(function (b) { return { id: b.id, region: b.region, x: b.x, y: b.y, radius: b.radius, supportId: b.supportId, grounded: b.grounded === true, vx: b.vx, vy: b.vy }; }),
        pileMesh: pileMesh ? pileMesh.stats() : null,
        /* SnowFX 5.2 R2：雪檐／雪崩／车辙的渲染列表（28／29／30 的复用对象）随几何 inspector 一起导出——真机验收与
         * 预览脚本据此定位特写、核对阶段；只拷纯数据字段（类型化数组转普通数组，函数与对象引用不带出）。 */
        cornices: snap.cornices ? snap.cornices.map(r2Plain) : [],
        avalanches: snap.avalanches ? snap.avalanches.map(r2Plain) : [],
        ruts: snap.ruts ? snap.ruts.map(r2Plain) : []
      };
    },
    setInspector: function (on) {
      var w = typeof window !== "undefined" ? window : null;
      if (!w) return false;
      /* Only flip the own flag; the window getter/setter (installed by the bridge) stays in charge. */
      var api = this;
      api._inspectorOn = on === true;
      return api._inspectorOn;
    },
    getTree: function () {
      if (!root || !actorRoot) return null;
      function count(node) { var n = 1; for (var i = 0; i < node.children.length; i++) n += count(node.children[i]); return n; }
      return { snowRoot: count(root), actorRoot: count(actorRoot), actorVisible: actorRoot.visible, actorRenderable: actorRoot.renderable,
        actorAlpha: actorRoot.alpha, layers: Object.keys(layers).map(function (k) { return k + ":" + layers[k].children.length; }) };
    },
    updateHost: function (nextHost) {
      /* Only a viewport/appearance change invalidates the pile mesh: syncPiles' own content
       * signature already skips uploads when the physical surface data is unchanged, and the
       * runtime now routes reading-zone-only updates through here ~every 150ms during
       * streaming — rebuilding the GPU mesh for those was pure waste (review R2). */
      var prevAppearance = appearance, prevViewport = host ? host.viewport : null;
      if (nextHost) { host = nextHost; appearance = nextHost.appearance || appearance; }
      var nextViewport = host ? host.viewport : null;
      var viewportChanged = JSON.stringify(prevViewport) !== JSON.stringify(nextViewport);
      if (viewportChanged || prevAppearance !== appearance) { lastPileSigs = []; plowTracks = []; }
      /* SnowFX 5.2 R2：外观／视口变了，丘层与雪浪节点同样整体失效（下一帧全量重画）。 */
      if (duneLayers && (viewportChanged || prevAppearance !== appearance) && typeof duneLayers.invalidate === "function") duneLayers.invalidate();
      if (waveMesh && prevAppearance !== appearance && typeof waveMesh.setAppearance === "function") waveMesh.setAppearance(appearance);
      /* 切换主题（外观）重置阶梯统计：换一套绘制成本后重新观测。 */
      if (prevAppearance !== appearance && ladder) resetLadder();
    },
    resize: function (size) {
      if (size && Number.isFinite(size.dpr) && size.dpr > 0) {
        renderDpr = Math.min(2, size.dpr);
        limitSnowPixels(size.width, size.height);
      }
      lastPileSigs = []; plowTracks = [];
      if (duneLayers && typeof duneLayers.invalidate === "function") duneLayers.invalidate();
      if (waveMesh && typeof waveMesh.setDpr === "function") waveMesh.setDpr(renderDpr);
    },
    onContextRestored: function () {
      /* Every GL buffer of the pile meshes is gone with the context: re-assign their data (a Buffer
       * "change" reallocates) and forget the topology versions so the next sync re-uploads everything. */
      lastPileSigs = []; plowTracks = [];
      if (pileMesh && typeof pileMesh.invalidate === "function") pileMesh.invalidate();
      if (flakeBatch && typeof flakeBatch.invalidate === "function") flakeBatch.invalidate();
      if (duneLayers && typeof duneLayers.invalidate === "function") duneLayers.invalidate();
      if (waveMesh && typeof waveMesh.invalidate === "function") waveMesh.invalidate();
    },
    dispose: function () {
      snowRenderer = null;
      if (disposed) return;
      disposed = true;
      treeNodes = Object.create(null); buddyNodes = Object.create(null);
      flakeMetaCache = Object.create(null); lastDecorSig = null; pileSigPrev = []; plowTexByKey = {};
      Object.keys(pools).forEach(function (k) { pools[k] = []; });
      if (flakeBatch) { try { flakeBatch.destroy(); } catch (e) { } flakeBatch = null; flakeInst = null; }
      if (mpmPending && layers && layers.fx) layers.fx.onRender = null;
      mpmPending = null; mpmReport = null;
      if (pileMesh) { try { pileMesh.destroy(); } catch (e) { } pileMesh = null; }
      if (duneLayers) { try { duneLayers.destroy(); } catch (e) { } duneLayers = null; }
      if (waveMesh) { try { waveMesh.destroy(); } catch (e) { } waveMesh = null; }
      duneBack = null; duneFront = null; surfaceFx = null; rutGfx = null; avalancheGfx = null; corniceGfx = null; mpmDrawn = false;
      mpmGfx = null; ambientFxGfx = null; plowTracks = []; wasPlowScraping = false;
      if (root) { try { root.destroy({ children: true }); } catch (e) { } root = null; }
      if (actorRoot) { try { actorRoot.destroy({ children: true }); } catch (e) { } actorRoot = null; }
      if (assets) { assets.destroy(); assets = null; }
      layers = null; snowmanLayer = null; snowmanGfx = null;
      cannonGfx = null; ladderGfx = null; meteorGfx = null; sleighGfx = null;
      fogSprite = null; lightBuf.length = 0; flakeTrack = {}; lastRenderAt = null;
      groundPlowBox = null; groundPlowSprite = null; groundPlowWaveGfx = null; groundPlowWheels = [];
      plowBox = null; plowSprite = null; plowWaveGfx = null; plowWheels = []; plowBeacon = null;
    }
  };
}
