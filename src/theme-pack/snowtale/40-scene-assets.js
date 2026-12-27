/* Pre-baked GPU texture atlas for SnowTale (PixiJS v8).
 * Every static visual is drawn once at 2x Retina into an offscreen canvas and
 * uploaded as a cached Pixi.Texture. Zero per-frame canvas/gradient creation.
 * SnowFX 4.1 · 资源瘦身（真机 heap/CPU 复盘）：
 *  - 全部装饰小贴图并进一张装饰图集（decor.atlas，同一 CanvasSource＋逻辑子帧），纹理源 46→4
 *    （flake.atlas／decor.atlas／aurora.band／fog.bar）；子帧 Texture 一律按需惰性创建——
 *    instanced 雪花路径只消费 TextureSource＋UV，一个子帧 Texture 都不建。
 *  - 纹理来源全部是程序化自制（下面的绘制代码，无任何外部素材）。 */
function raxCreateSnowTaleAssets(Pixi, doc, res) {
  var cache = Object.create(null);
  /* 资源计数按「唯一 Texture 实例」平账：图集、子帧与别名共享同一实例，Set 去重后
   * 创建时 +1、destroy 时整组 -N，保证 dispose 后计数严格归零（__raxThemeDiag）。 */
  var ownedTextures = new Set();
  function track(tex) {
    if (res && tex && !ownedTextures.has(tex)) { ownedTextures.add(tex); res.add("textures", 1); }
    return tex;
  }
  /* 独立小纹理（仅剩 aurora.band／fog.bar——F4／F13 的回归按画布序号与尺寸钉住它们）。 */
  function bakeStandalone(key, w, h, draw, scale) {
    if (cache[key]) return cache[key];
    var s = scale || 1;
    var cv = doc.createElement("canvas");
    cv.width = Math.max(1, Math.ceil(w * s));
    cv.height = Math.max(1, Math.ceil(h * s));
    var ctx = cv.getContext("2d");
    ctx.save();
    if (s !== 1) ctx.scale(s, s);
    draw(ctx, w, h);
    ctx.restore();
    /* 必须包成 Texture：裸 CanvasSource 交给 Sprite 在真实 pixi@8.23.0 上会静默落到 Texture.EMPTY，
       * 复用帧改 texture 时同步抛错（真机第 2 帧起永久回退 Canvas2D——SnowFX 4.1 对抗审查 A · P0）。 */
    var tex = s !== 1 && Pixi.CanvasSource
      ? new Pixi.Texture({ source: new Pixi.CanvasSource({ resource: cv, resolution: s }) })
      : Pixi.Texture.from(cv);
    cache[key] = track(tex);
    return tex;
  }
  /* ── 装饰图集（decor.atlas）：2x 物理像素的货架式装箱，每个条目保留自己原有的物理分辨率
   * （scale 1 的条目按 1x 画入，逻辑子帧相应减半——消费方都显式设 Sprite 宽高，语义不变）。
   * 单一 CanvasSource：TextureSource 数量与各自持有的离屏画布一次归拢；画布本身是
   * CanvasSource 的 resource，上下文恢复时要靠它重传，绝不提前释放。
   * 宽 640：对现有条目集货架装箱最省（≈375k 物理像素、浪费 22%，比 512/768/1024 都小）。 ── */
  var DECOR_ATLAS_W = 640, DECOR_PAD = 2;
  var decorItems = [], decorMeta = Object.create(null);
  function bakeDecor(key, w, h, draw, scale) {
    decorItems.push({ key: key, w: w, h: h, draw: draw, scale: scale || 1 });
  }
  function buildDecorAtlas() {
    if (!decorItems.length || cache["decor.atlas"]) return;
    decorItems.sort(function (a, b) {
      var ha = Math.ceil(a.h * a.scale), hb = Math.ceil(b.h * b.scale);
      return hb - ha || Math.ceil(b.w * b.scale) - Math.ceil(a.w * a.scale) || (a.key < b.key ? -1 : 1);
    });
    var px = 0, py = 0, rowH = 0;
    for (var i = 0; i < decorItems.length; i++) {
      var it = decorItems[i], pw = Math.max(1, Math.ceil(it.w * it.scale)), ph = Math.max(1, Math.ceil(it.h * it.scale));
      if (px + pw > DECOR_ATLAS_W) { px = 0; py += rowH + DECOR_PAD; rowH = 0; }
      it.px = px; it.py = py; it.pw = pw; it.ph = ph;
      decorMeta[it.key] = { atlas: "decor", x: px / 2, y: py / 2, w: pw / 2, h: ph / 2 };
      px += pw + DECOR_PAD; rowH = Math.max(rowH, ph);
    }
    var cv = doc.createElement("canvas");
    cv.width = DECOR_ATLAS_W; cv.height = Math.max(1, py + rowH);
    var ctx = cv.getContext("2d");
    for (var d = 0; d < decorItems.length; d++) {
      var item = decorItems[d];
      ctx.save();
      ctx.translate(item.px, item.py);
      if (item.scale !== 1) ctx.scale(item.scale, item.scale);
      item.draw(ctx, item.w, item.h);
      ctx.restore();
    }
    var source = Pixi.CanvasSource
      ? new Pixi.CanvasSource({ resource: cv, resolution: 2 })
      : Pixi.Texture.from(cv).source;
    cache["decor.atlas"] = track(new Pixi.Texture({ source: source }));
    decorItems = [];
  }
  /* 子帧 Texture 惰性创建（flake 与 decor 同一机制）：instanced 路径只读 meta／UV，
   * 永不进入这里；sprite 路径首次 get 某个键时才建，建即计入 ownedTextures 保证 dispose 归零。 */
  function subTex(key) {
    if (cache[key]) return cache[key];
    var m = flakeMeta[key] || decorMeta[key];
    if (!m) return null;
    var base = cache[m.atlas === "flake" ? "flake.atlas" : "decor.atlas"];
    if (!base || !base.source || !Pixi.Texture || !Pixi.Rectangle) return null;
    var tex = track(new Pixi.Texture({ source: base.source, frame: new Pixi.Rectangle(m.x, m.y, m.w, m.h) }));
    cache[key] = tex;
    return tex;
  }
  /* buildAll 产出的两个顶层可见量：cache 元数据与伙伴图纸（return 的导出面消费）。 */
  var flakeMeta = Object.create(null);
  var buddyDefs = Object.create(null);
  function rr(ctx, x, y, w, h, r) {
    var rad = Math.min(r || 0, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, rad);
    else {
      ctx.moveTo(x + rad, y); ctx.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
      ctx.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
      ctx.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
      ctx.arc(x + rad, y + rad, rad, Math.PI, Math.PI * 1.5); ctx.closePath();
    }
  }

  /* 部分烘焙失败的兜底：已计数纹理必须随销毁回减（__raxThemeDiag 归零不变量）。
   * 只有四张底图带自己的 TextureSource（destroy(true) 连源一起销毁）；子帧只销毁 Texture 壳。 */
  function destroyAll() {
    var baked = ownedTextures.size;
    ownedTextures = new Set();
    Object.keys(cache).forEach(function (k) {
      var isBase = k === "flake.atlas" || k === "decor.atlas" || k === "aurora.band" || k === "fog.bar";
      try { if (cache[k] && !cache[k].destroyed) cache[k].destroy(isBase); } catch (e) { }
    });
    cache = Object.create(null);
    if (res && baked) res.add("textures", -baked);
  }

  /* 41 行起的全部顶层烘焙在 buildAll 内执行：中途抛错（真实环境＝上下文丢失/画布异常）
   * 时销毁部分产物再上抛，不让桥的 Canvas2D 回落背上幽灵纹理。 */
  function buildAll() {
    /* 1. Unified neutral-white snowflake atlas (SnowFX 4.1 · 照片级重绘：单 TextureSource、
     * 48 变体＝16 soft 粉雪团 + 16 floc 聚合雪团 + 8 crys 实心柔边晶体 + 4 bokeh 虚焦档 + 4 streak
     * 拖影档；8 列 × 6 行 × 64px，2x Retina，一次上传。行布局：row0-1 soft、row2-3 floc、
     * row4 bokeh(0..3，0 最虚)＋streak(4..5 长档、6..7 短档)、row5 crys。
     * 形态连续：soft＝实心不规则绒团（不是纯圆点），floc＝多团簇毛边，中间再由 bokeh／streak
     * 覆盖近层两极；晶体是「粗线多遍叠出的实心体积＋冷白粉雪柔光＋边缘渐隐」，读起来是雪不是线稿。 */
    (function buildFlakeAtlas() {
      var cell = 64, cols = 8, rows = 6, res2 = 2;
      var atlasW = cell * cols, atlasH = cell * rows;
      var cv = doc.createElement("canvas");
      cv.width = atlasW * res2; cv.height = atlasH * res2;
      var c = cv.getContext("2d");
      c.save(); c.scale(res2, res2);
      function mkRng(seed0) {
        var s = seed0 >>> 0;
        return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
      }
      /* 实心粉雪团：芯部保持高不透明（到 ~0.55R 才开始衰减），外缘两个色阶渐隐——
       * 与旧「辉光点」的区别是本体读得出面积与体积；sq 是纵向压扁（微不规则）。 */
      function puffSolid(x, y, r, peakA, sq) {
        var g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, raxSnowPowderRgba("core", peakA));
        g.addColorStop(0.55, raxSnowPowderRgba("mid", peakA * 0.92));
        g.addColorStop(0.85, raxSnowPowderRgba("halo", peakA * 0.30));
        g.addColorStop(1, raxSnowPowderRgba("halo", 0));
        c.fillStyle = g;
        c.save(); c.translate(x, y); c.scale(1, sq === undefined ? 1 : sq);
        c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill(); c.restore();
      }
      function drawCell(col, row, fn) {
        c.save();
        c.beginPath(); c.rect(col * cell + 2, row * cell + 2, cell - 4, cell - 4); c.clip();
        c.translate(col * cell + cell * 0.5, row * cell + cell * 0.5);
        fn();
        c.restore();
      }
      /* 16 Soft grains (rows 0..1)：一主团＋2–3 枚贴附小团，轮廓微不规则、纵横比不一。
       * coreFrac＝1.9×亮体占比（42 的 baseScale 公式以它把物理直径映到可见亮径，稳定雪面
       * 直径 3 的远层四边形落在既有回归的 5–15px 窗口内）。 */
      var softSeeds = [7919, 8059, 8221, 8389, 8539, 8663, 8819, 8969, 9103, 9241, 9391, 9511, 9631, 9769, 9883, 9973];
      for (var si = 0; si < 16; si++) {
        (function (idx, seedVal) {
          var col = idx % 8, row = Math.floor(idx / 8);
          var rnd = mkRng(seedVal);
          var r = 17 + rnd() * 2.5, sq = 0.86 + rnd() * 0.2, rot = (rnd() - 0.5) * 1.4;
          var lobeN = 2 + Math.floor(rnd() * 2);
          drawCell(col, row, function () {
            c.rotate(rot);
            puffSolid(0, 0, r, 0.97, sq);
            for (var l = 0; l < lobeN; l++) {
              var ang = (l / lobeN) * Math.PI * 2 + rnd() * 1.2, dist = r * (0.42 + rnd() * 0.22);
              puffSolid(Math.cos(ang) * dist, Math.sin(ang) * dist, r * (0.34 + rnd() * 0.2), 0.62, 1);
            }
            puffSolid(-r * 0.16, -r * 0.12, r * 0.42, 0.4, 1);
          });
          flakeMeta["flake.soft." + idx] = { atlas: "flake", col: col, row: row, cell: cell,
            x: col * cell, y: row * cell, w: cell, h: cell,
            coreFrac: +(1.9 * (2 * 0.78 * r) / cell).toFixed(3) };
        })(si, softSeeds[si]);
      }
      /* 16 Irregular snow flocs (rows 2..3)：中央大实心团＋6–9 枚大瓣强重叠（融为一体，不留环缝）
       * ＋6–9 枚毛边卫星（低 alpha 小团出绒毛）。 */
      var flocSeeds = [1019, 2083, 3191, 4273, 5387, 6421, 7517, 7639, 7759, 7873, 7993, 8111, 8291, 8463, 8629, 8783];
      for (var fi = 0; fi < 16; fi++) {
        (function (idx, seedVal) {
          var col = idx % 8, row = 2 + Math.floor(idx / 8);
          var rnd = mkRng(seedVal);
          var envelope = 0;
          drawCell(col, row, function () {
            puffSolid(0, 0, 12.5 + rnd() * 2.5, 0.95, 0.92 + rnd() * 0.16);
            var lobes = 6 + Math.floor(rnd() * 4);
            for (var l = 0; l < lobes; l++) {
              var ang = (l / lobes) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
              var dist = 3 + rnd() * 4.5, rad = 7 + rnd() * 5;
              puffSolid(Math.cos(ang) * dist, Math.sin(ang) * dist, rad, 0.78 + rnd() * 0.16, 1);
              envelope = Math.max(envelope, dist + rad);
            }
            /* 毛边卫星贴着瓣团外沿（基准取瓣团定稿的 envelope，不回写自增）。 */
            var lobed = envelope, fuzz = 6 + Math.floor(rnd() * 4);
            for (var sp = 0; sp < fuzz; sp++) {
              var sa = rnd() * Math.PI * 2, sd = lobed * (0.6 + rnd() * 0.25) + 2;
              puffSolid(Math.cos(sa) * sd, Math.sin(sa) * sd, 2.2 + rnd() * 2.6, 0.24 + rnd() * 0.18, 1);
              envelope = Math.max(envelope, sd + 4.8);
            }
          });
          flakeMeta["flake.floc." + idx] = { atlas: "flake", col: col, row: row, cell: cell,
            x: col * cell, y: row * cell, w: cell, h: cell,
            coreFrac: +(1.9 * (envelope * 1.55) / cell).toFixed(3) };
        })(fi, flocSeeds[fi]);
      }
      /* 4 预烘焙虚焦 bokeh（row 4, cols 0..3）：按强度排序的柔盘＋微亮环——变体 0 最虚（极近景
       * 大颗）、3 最轻（14px 出头刚离开清晰段），深度连续过渡由 39 的 raxSnowBokehTier 选档。
       * 盘面整体接近均匀（失焦是把光摊平，不是中心掏空），环只是边缘略亮。 */
      for (var bi = 0; bi < 4; bi++) {
        (function (idx) {
          var rnd = mkRng(6311 + idx * 127);
          /* 真机复看（第二轮）：盘缘太实、亮环太亮会读成「灰色棉垫」。边缘拉长渐隐、环减半。 */
          /* SnowFX 5.2 R3：盘心 alpha 抬一档（0.34–0.49 → 0.44–0.59）——低 alpha 的均匀圆盘在暗底上就是一块灰垫；
           * 环（ring）不动，仍不形成亮圈。 */
          var ring = 0.08 + (3 - idx) * 0.03, body = 0.44 + (3 - idx) * 0.05, r = 22 + (3 - idx) * 1.2;
          drawCell(idx, 4, function () {
            var g = c.createRadialGradient(0, 0, 0, 0, 0, r);
            g.addColorStop(0, "rgba(250,251,253," + (body * 0.80).toFixed(3) + ")");
            g.addColorStop(0.5, "rgba(249,251,253," + (body * 0.92).toFixed(3) + ")");
            g.addColorStop(0.7, "rgba(248,250,252," + (body * 0.78).toFixed(3) + ")");
            g.addColorStop(0.86, "rgba(247,249,252," + (body * 0.42).toFixed(3) + ")");
            g.addColorStop(1, "rgba(246,248,252,0)");
            c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
            var rim = c.createRadialGradient(0, 0, r * 0.6, 0, 0, r * 0.97);
            rim.addColorStop(0, "rgba(252,253,255,0)");
            rim.addColorStop(0.6, "rgba(252,253,255," + (ring * 0.5).toFixed(3) + ")");
            rim.addColorStop(0.85, "rgba(252,253,255," + (ring * 0.7).toFixed(3) + ")");
            rim.addColorStop(1, "rgba(252,253,255,0)");
            c.fillStyle = rim; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
            c.fillStyle = "rgba(253,254,255," + (0.10 + 0.08 * ring).toFixed(3) + ")";
            c.beginPath(); c.arc(-r * 0.12 + (rnd() - 0.5) * 2, -r * 0.12, r * 0.3, 0, Math.PI * 2); c.fill();
          });
          flakeMeta["flake.bokeh." + idx] = { atlas: "flake", col: idx, row: 4, cell: cell,
            x: idx * cell, y: 4 * cell, w: cell, h: cell,
            coreFrac: +(1.9 * (2 * r * 0.9) / cell / 1.35).toFixed(3) };
        })(bi);
      }
      /* 4 预烘焙拖影 streak（row 4, cols 4..7）：沿本地 +x 的运动拖尾＋亮头；cols 4-5 长档
       * （速度 ≥330px/s）、cols 6-7 短档——分档见 39 的 raxSnowStreakTier，连续拉伸仍由
       * 实例批 scaleX 按 raxSnowStreakStretch 完成。 */
      for (var ti = 0; ti < 4; ti++) {
        (function (idx) {
          var rnd = mkRng(7717 + idx * 131);
          var isLong = idx < 2;
          var len = isLong ? 27 : 18, thick = (isLong ? 5.2 : 6.0) + rnd() * 2;
          drawCell(4 + idx, 4, function () {
            var g = c.createLinearGradient(-len, 0, len * 0.45, 0);
            g.addColorStop(0, "rgba(250,251,253,0)");
            g.addColorStop(0.5, "rgba(250,251,253,0.30)");
            g.addColorStop(0.85, "rgba(252,253,255,0.78)");
            g.addColorStop(1, "rgba(253,254,255,0.92)");
            c.fillStyle = g;
            c.beginPath(); c.ellipse(-2, 0, len, thick, 0, 0, Math.PI * 2); c.fill();
            var head = c.createRadialGradient(len * 0.42, 0, 0, len * 0.42, 0, 8.5);
            head.addColorStop(0, "rgba(253,254,255,0.95)");
            head.addColorStop(1, "rgba(250,251,253,0)");
            c.fillStyle = head; c.beginPath(); c.arc(len * 0.42, 0, 8.5, 0, Math.PI * 2); c.fill();
          });
          flakeMeta["flake.streak." + idx] = { atlas: "flake", col: 4 + idx, row: 4, cell: cell,
            x: (4 + idx) * cell, y: 4 * cell, w: cell, h: cell, coreFrac: 0.68 };
        })(ti);
      }
      /* 8 实心柔边晶体 (row 5, cols 0..7)：形状参数仍每枚一组（六枝共用，六重对称不变）。
       * 线稿是「贴纸」：三次描边遍（宽柔→中→亮芯，shadowBlur 递减）叠出体积，再整体叠冷白粉雪
       * 柔光，最后 destination-in 径向渐隐把边缘 alpha 收掉——读起来是雪。全部为一次性离屏烘焙。 */
      var crysSeeds = [7331, 8447, 9551, 10663, 11777, 11827, 11953, 12071];
      var crysShapes = [];
      for (var cs = 0; cs < 8; cs++) {
        var crnd = mkRng(crysSeeds[cs]);
        crysShapes.push({ rot: crnd() * Math.PI / 3, len: 0.40 + crnd() * 0.08, at0: 0.16 + crnd() * 0.05, at1: 0.30 + crnd() * 0.05,
          bl0: 0.09 + crnd() * 0.04, bl1: 0.08 + crnd() * 0.035, spread: Math.PI / 3.4 + (crnd() - 0.5) * 0.3, width: 3.0 + crnd() * 0.8 });
      }
      function crystalBackdrop(shape) {
        var glow = c.createRadialGradient(0, 0, 0, 0, 0, cell * 0.36);
        glow.addColorStop(0, raxSnowPowderRgba("edge", 0.30));
        glow.addColorStop(1, raxSnowPowderRgba("edge", 0));
        c.fillStyle = glow;
        c.beginPath(); c.arc(0, 0, cell * 0.36, 0, Math.PI * 2); c.fill();
      }
      function crystalArms(shape, pass) {
        var unit = cell / 96;
        c.save();
        c.rotate(shape.rot);
        c.lineCap = "round"; c.lineJoin = "round";
        /* 低对比：三遍都是半透明（宽柔→中→亮芯），叠完的晶体亮度停在 ~0.6 白，不抢粉雪的戏。 */
        var lw = pass === 0 ? 1.9 : pass === 1 ? 1.2 : 0.72;
        c.strokeStyle = pass === 2 ? raxSnowPowderRgba("core", 0.46) : raxSnowPowderRgba(pass === 0 ? "edge" : "mid", pass === 0 ? 0.12 : 0.24);
        c.lineWidth = shape.width * lw * unit;
        c.shadowColor = raxSnowPowderRgba("edge", 0.7);
        c.shadowBlur = pass === 0 ? 7 : pass === 1 ? 3.5 : 1.5;
        for (var arm = 0; arm < 6; arm++) {
          var a = arm * Math.PI / 3;
          var len = cell * shape.len;
          var cos = Math.cos(a), sin = Math.sin(a);
          c.beginPath(); c.moveTo(0, 0); c.lineTo(cos * len, sin * len); c.stroke();
          for (var pair = 0; pair < 2; pair++) {
            /* SnowPhysics.swift:66 branches start at s*frac (0.20 / 0.33 of the cell), not at
             * a fraction of the 0.45-cell arm. */
            var at = pair === 0 ? shape.at0 : shape.at1;
            var bl = (pair === 0 ? shape.bl0 : shape.bl1) * cell;
            var bx = cos * cell * at, by = sin * cell * at;
            for (var side = -1; side <= 1; side += 2) {
              var ba = a + side * shape.spread;
              c.beginPath(); c.moveTo(bx, by); c.lineTo(bx + Math.cos(ba) * bl, by + Math.sin(ba) * bl); c.stroke();
            }
          }
        }
        c.shadowBlur = 0;
        c.restore();
      }
      function crystalSoften() {
        /* 冷白粉雪柔光整体罩一层（体积感的「雪面」），再把边缘 alpha 径向渐隐收掉。 */
        var powder = c.createRadialGradient(0, 0, 0, 0, 0, cell * 0.40);
        powder.addColorStop(0, raxSnowPowderRgba("core", 0.22));
        powder.addColorStop(0.6, raxSnowPowderRgba("core", 0.09));
        powder.addColorStop(1, raxSnowPowderRgba("core", 0));
        c.fillStyle = powder;
        c.beginPath(); c.arc(0, 0, cell * 0.40, 0, Math.PI * 2); c.fill();
        c.globalCompositeOperation = "destination-in";
        var fade = c.createRadialGradient(0, 0, 0, 0, 0, cell * 0.5);
        fade.addColorStop(0, "rgba(0,0,0,1)");
        fade.addColorStop(0.6, "rgba(0,0,0,0.9)");
        fade.addColorStop(1, "rgba(0,0,0,0)");
        c.fillStyle = fade;
        c.fillRect(-cell * 0.5, -cell * 0.5, cell, cell);
        c.globalCompositeOperation = "source-over";
        c.fillStyle = raxSnowPowderRgba("core", 0.8);
        c.beginPath(); c.arc(0, 0, 5.2 * (cell / 96), 0, Math.PI * 2); c.fill();
      }
      for (var cb = 0; cb < 8; cb++) {
        (function (idx) {
          drawCell(idx, 5, function () { crystalBackdrop(crysShapes[idx]); });
        })(cb);
      }
      for (var pass = 0; pass < 3; pass++) {
        for (var cp = 0; cp < 8; cp++) {
          (function (idx) {
            drawCell(idx, 5, function () { crystalArms(crysShapes[idx], pass); });
          })(cp);
        }
      }
      for (var co = 0; co < 8; co++) {
        (function (idx) {
          drawCell(idx, 5, function () { crystalSoften(); });
        })(co);
      }
      for (var cm = 0; cm < 8; cm++) {
        var col = cm, row = 5;
        flakeMeta["flake.crys." + cm] = { atlas: "flake", col: col, row: row, cell: cell,
          x: col * cell, y: row * cell, w: cell, h: cell, coreFrac: 1.35, draw: 0.8,
          shape: crysShapes[cm] };   /* SnowFX 4.1 · F1：shape 供回归断言图案可区分、六枝同参；draw＝整体缩小（晶体只应小朵出现） */
      }
      c.restore();
      var baseSource = Pixi.CanvasSource
        ? new Pixi.CanvasSource({ resource: cv, resolution: res2 })
        : Pixi.Texture.from(cv).source;
      cache["flake.atlas"] = track(new Pixi.Texture({ source: baseSource }));
    })();
    /* 2b. SnowFX 4.1 · F4／F13：极光带与低层雾条各一张预烘焙小纹理（绘制函数在 39，Canvas2D 画同一张位图）。
     * 这两张保持独立画布（各自一张 TextureSource）：体积小、且既有回归按画布序与尺寸钉住。 */
    bakeStandalone("aurora.band", 256, 128, function (c) { raxSnowPaintAuroraBand(c, 256, 128); }, 1);
    bakeStandalone("fog.bar", 256, 36, function (c) { raxSnowPaintFogBar(c, 256, 36); }, 1);
    /* 2c. SnowFX 4.1 · F15：装饰贴图全部并入 decor.atlas（路灯光晕由 bulb.glow 叠加、篝火火焰由
     * 光源池与烟粒子叠加）。绘制函数与旧版逐字一致。 */
    bakeDecor("lamp.post", 26, 64, function (c) {
      c.translate(13, 62);
      c.fillStyle = "rgba(38,44,54,1)"; c.fillRect(-2, -58, 4, 58);
      c.fillStyle = "rgba(56,64,78,1)"; c.fillRect(-2, -58, 1.6, 58);
      c.beginPath(); c.ellipse(0, 0, 7, 2.6, 0, 0, Math.PI * 2); c.fillStyle = "rgba(30,35,44,1)"; c.fill();
      c.beginPath(); c.moveTo(-6.5, -58); c.quadraticCurveTo(0, -66, 6.5, -58); c.closePath(); c.fillStyle = "rgba(38,44,54,1)"; c.fill();
      c.beginPath(); c.arc(0, -56.5, 4.6, 0, Math.PI * 2); c.fillStyle = "rgba(255,214,120,1)"; c.fill();
      c.fillStyle = "rgba(255,244,205,1)"; c.beginPath(); c.arc(-1.2, -57.6, 1.8, 0, Math.PI * 2); c.fill();
      /* Fluffy rounded snow cap resting on the lamp hood */
      c.fillStyle = "rgba(246,250,255,0.96)";
      c.beginPath(); c.moveTo(-6.2, -59.0); c.quadraticCurveTo(-2.5, -66.0, 1.2, -64.8); c.quadraticCurveTo(4.2, -65.2, 6.2, -59.0);
      c.quadraticCurveTo(0, -61.2, -6.2, -59.0); c.closePath(); c.fill();
      c.strokeStyle = "rgba(220,234,248,0.65)"; c.lineWidth = 0.6; c.stroke();
    }, 2);
    bakeDecor("icicle.edge", 48, 22, function (c) {
      c.translate(24, 0);
      function icicle(x, len, w) {
        var g = c.createLinearGradient(0, 0, 0, len);
        g.addColorStop(0, "rgba(214,234,248,0.95)");
        g.addColorStop(0.55, "rgba(168,206,232,0.8)");
        g.addColorStop(1, "rgba(196,228,246,0.05)");
        c.fillStyle = g;
        c.beginPath(); c.moveTo(x - w, 0); c.quadraticCurveTo(x - w * 0.4, len * 0.55, x, len);
        c.quadraticCurveTo(x + w * 0.4, len * 0.55, x + w, 0); c.closePath(); c.fill();
        c.strokeStyle = "rgba(240,250,255,0.7)"; c.lineWidth = 0.7;
        c.beginPath(); c.moveTo(x - w * 0.55, 0.5); c.quadraticCurveTo(x - w * 0.2, len * 0.45, x - 0.4, len - 1.2); c.stroke();
      }
      [-19, -13, -6, 1, 8, 15, 20].forEach(function (x, i) { icicle(x, 7 + ((i * 5) % 4) * 3.2 + (i % 3) * 1.4, 2.1 + (i % 2) * 0.8); });
    }, 2);
    bakeDecor("fire.pit", 30, 18, function (c) {
      c.translate(15, 16);
      for (var s = 0; s < 7; s++) {
        var a = (s / 7) * Math.PI * 2;
        c.fillStyle = s % 2 ? "rgba(96,102,116,1)" : "rgba(118,124,138,1)";
        c.beginPath(); c.arc(Math.cos(a) * 10.5, Math.sin(a) * 3.4 - 1.5, 2.6, 0, Math.PI * 2); c.fill();
      }
      c.strokeStyle = "rgba(112,64,33,1)"; c.lineWidth = 3; c.lineCap = "round";
      c.beginPath(); c.moveTo(-6.5, -1); c.lineTo(6.5, -3.5); c.moveTo(-6, -4); c.lineTo(6, -0.8); c.stroke();
      c.fillStyle = "rgba(255,158,64,0.9)"; c.beginPath(); c.arc(0, -3, 2.6, 0, Math.PI * 2); c.fill();
    }, 2);
    /* 3. SnowTale makeBulbTexture: 48x48 additive radial glow (tinted per bulb / glint) */
    bakeDecor("bulb.glow", 48, 48, function (c) {
      var g = c.createRadialGradient(24, 24, 0, 24, 24, 24);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.24, "rgba(255,255,255,0.72)");
      g.addColorStop(0.56, "rgba(255,255,255,0.18)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = g; c.fillRect(0, 0, 48, 48);
    }, 1);
    /* 3b. 接触阴影（SnowFX v2 · S5）：一张 32×16 软椭圆，所有轮／脚／树根落点共用；白色本体，按主题 tint。 */
    bakeDecor("shadow.soft", 32, 16, function (c) { raxSnowPaintShadowSprite(c, 32, 16, null); }, 2);
    /* 4. SnowTale makeSnowballTexture + makeSpeckTexture: 128x128 3D shaded ball + specks */
    bakeDecor("snowball.body", 128, 128, function (c) {
      c.save(); c.beginPath(); c.arc(64, 64, 63, 0, Math.PI * 2); c.clip();
      var g = c.createRadialGradient(48.64, 46.08, 0, 64, 64, 70.4);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.55, "rgba(240,245,255,1)");
      g.addColorStop(1, "rgba(173,191,224,1)");
      c.fillStyle = g; c.fillRect(0, 0, 128, 128); c.restore();
    }, 1);
    bakeDecor("snowball.specks", 128, 128, function (c) {
      c.save(); c.beginPath(); c.arc(64, 64, 58, 0, Math.PI * 2); c.clip();
      var seed = 1337;
      function rnd() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
      for (var i = 0; i < 30; i++) {
        var r = (3 + rnd() * 5) / 2, x = 6 + rnd() * 108, y = 6 + rnd() * 108;
        c.fillStyle = "rgba(168,186,222," + (0.25 + rnd() * 0.30).toFixed(2) + ")";
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
      }
      c.restore();
    }, 1);
    /* 5. Heart + white dot particles */
    bakeDecor("fx.dot", 24, 24, function (c) {
      var g = c.createRadialGradient(12, 12, 0, 12, 12, 12);
      g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.55, "rgba(255,255,255,0.85)"); g.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = g; c.fillRect(0, 0, 24, 24);
    }, 1);
    bakeDecor("fx.heart", 24, 24, function (c) {
      c.fillStyle = "#e63946"; c.beginPath();
      c.moveTo(12, 20);
      c.bezierCurveTo(12, 18.5, 4, 14, 4, 8.5);
      c.bezierCurveTo(4, 5, 6.8, 3, 9.5, 3);
      c.bezierCurveTo(11, 3, 12, 4.2, 12, 5.2);
      c.bezierCurveTo(12, 4.2, 13, 3, 14.5, 3);
      c.bezierCurveTo(17.2, 3, 20, 5, 20, 8.5);
      c.bezierCurveTo(20, 14, 12, 18.5, 12, 20);
      c.closePath(); c.fill();
    }, 2);
    /* 6. SnowTale 4 gift box styles (makeChristmasGiftBox, 2x Retina) */
    var giftSizes = [[18, 16], [21, 15], [16, 19], [20, 18]];
    var giftPal = [
      { box: "rgba(219,36,46,1)", lid: "rgba(240,56,61,1)", rib: "rgba(250,204,61,1)", dot: "rgba(255,255,255,0.75)" },
      { box: "rgba(28,128,71,1)", lid: "rgba(41,148,87,1)", rib: "rgba(230,46,56,1)", dot: "rgba(250,219,102,0.75)" },
      { box: "rgba(245,194,71,1)", lid: "rgba(255,214,97,1)", rib: "rgba(214,31,46,1)", dot: "rgba(255,255,255,0.75)" },
      { box: "rgba(245,242,235,1)", lid: "rgba(230,41,56,1)", rib: "rgba(36,143,82,1)", dot: "rgba(230,41,56,0.75)" }
    ];
    for (var gi = 0; gi < 4; gi++) {
      (function (idx) {
        var sz = giftSizes[idx], th = giftPal[idx], w = sz[0], h = sz[1];
        bakeDecor("gift." + idx, 32, 32, function (c) {
          c.translate(16, 18);
          rr(c, -w / 2, -h / 2, w, h, 2.5); c.fillStyle = th.box; c.fill();
          c.strokeStyle = "rgba(0,0,0,0.16)"; c.lineWidth = 0.6; c.stroke();
          rr(c, -(w + 2.4) / 2, -h / 2 - 0.5, w + 2.4, 4.5, 1.5); c.fillStyle = th.lid; c.fill(); c.stroke();
          c.fillStyle = th.dot;
          [-w * 0.26, w * 0.26].forEach(function (dx) { c.beginPath(); c.arc(dx, h * 0.14, 1.4, 0, Math.PI * 2); c.fill(); });
          c.fillStyle = th.rib;
          c.fillRect(-1.8, -h / 2 - 1.2, 3.6, h + 2.4);
          c.fillRect(-(w + 1.8) / 2, -0.6, w + 1.8, 3.2);
          [-1, 1].forEach(function (sx) {
            c.save(); c.translate(sx * 3.5, -(h / 2 + 2.6)); c.rotate(sx * 0.35);
            c.beginPath(); c.ellipse(0, 0, 3.25, 2.1, 0, 0, Math.PI * 2); c.fillStyle = th.rib; c.fill();
            c.strokeStyle = "rgba(255,255,255,0.35)"; c.lineWidth = 0.5; c.stroke(); c.restore();
          });
          c.fillStyle = th.rib; c.beginPath(); c.arc(0, -(h / 2 + 1.8), 2, 0, Math.PI * 2); c.fill();
        }, 2);
      })(gi);
    }
    /* 7. SnowTale 4 blind-box mini prizes (makeMiniPrizeNode, exact geometry) */
    for (var pi = 0; pi < 4; pi++) {
      (function (kind) {
        bakeDecor("prize." + kind, 36, 36, function (c) {
          c.translate(18, 18);
          var g = c.createRadialGradient(0, 0, 0, 0, 0, 14);
          g.addColorStop(0, "rgba(255,224,107,0.48)"); g.addColorStop(1, "rgba(255,224,107,0)");
          c.fillStyle = g; c.beginPath(); c.arc(0, 0, 14, 0, Math.PI * 2); c.fill();
          if (kind === 0) {
            /* Teddy bear */
            c.fillStyle = "rgba(158,97,51,1)";
            c.beginPath(); c.arc(-4.6, -6.2, 2.3, 0, Math.PI * 2); c.arc(4.6, -6.2, 2.3, 0, Math.PI * 2); c.arc(0, -1, 5.8, 0, Math.PI * 2); c.fill();
            c.fillStyle = "rgba(240,209,168,1)"; c.beginPath(); c.ellipse(0, 0.4, 2.7, 2.1, 0, 0, Math.PI * 2); c.fill();
            c.fillStyle = "rgba(31,31,31,1)"; c.beginPath(); c.arc(-2, -2.4, 1, 0, Math.PI * 2); c.arc(2, -2.4, 1, 0, Math.PI * 2); c.fill();
            c.fillStyle = "rgba(230,41,56,1)"; c.beginPath(); c.ellipse(0, 5.2, 3.5, 1.6, 0, 0, Math.PI * 2); c.fill();
          } else if (kind === 1) {
            /* Candy cane with 3 red stripes */
            c.strokeStyle = "#ffffff"; c.lineWidth = 3.4; c.lineCap = "round";
            c.beginPath(); c.moveTo(-1, 7); c.lineTo(-1, -4); c.arc(2.2, -4, 3.2, Math.PI, 0, false); c.stroke();
            c.fillStyle = "rgba(230,41,56,1)";
            [4, 0, -4].forEach(function (yy) { rr(c, -2.8, yy - 0.9, 3.6, 1.8, 0.6); c.fill(); });
          } else if (kind === 2) {
            /* Golden 5-point star (r 8.2 / 3.6) */
            c.fillStyle = "rgba(250,204,61,1)"; c.beginPath();
            for (var s = 0; s < 10; s++) { var a = s * Math.PI / 5 - Math.PI / 2, r = s % 2 ? 3.6 : 8.2; if (!s) c.moveTo(Math.cos(a) * r, Math.sin(a) * r); else c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
            c.closePath(); c.fill();
          } else {
            /* Golden bell with red clapper & bow */
            c.fillStyle = "rgba(230,41,56,1)"; c.beginPath(); c.arc(0, 5.2, 2, 0, Math.PI * 2); c.fill();
            c.fillStyle = "rgba(250,204,61,1)"; c.beginPath();
            c.moveTo(-6, 4); c.quadraticCurveTo(-5, -5, 0, -6); c.quadraticCurveTo(5, -5, 6, 4); c.closePath(); c.fill();
            c.fillStyle = "rgba(230,41,56,1)"; c.beginPath(); c.ellipse(0, -6.2, 3.5, 1.5, 0, 0, Math.PI * 2); c.fill();
          }
        }, 2);
      })(pi);
    }
    /* 8. SnowTale Christmas tree base (86pt tall, 64pt wide, origin at bottom-center (32,84)) */
    bakeDecor("tree.base", 64, 88, function (c) {
      c.translate(32, 86);
      rr(c, -5.5, -14, 11, 14, 2); c.fillStyle = "rgba(112,64,33,1)"; c.fill();
      var tiers = [
        [11, 38, 28, "rgba(20,92,51,1)"],
        [28, 56, 22, "rgba(26,112,64,1)"],
        [46, 72, 15, "rgba(33,133,74,1)"]
      ];
      tiers.forEach(function (t) {
        var bY = t[0], tY = t[1], hw = t[2];
        c.fillStyle = t[3]; c.beginPath(); c.moveTo(0, -tY);
        c.quadraticCurveTo(hw * 0.52, -((bY + tY) * 0.5 - 2), hw, -bY);
        c.quadraticCurveTo(hw * 0.45, -(bY - 2), 0, -(bY + 3.5));
        c.quadraticCurveTo(-hw * 0.45, -(bY - 2), -hw, -bY);
        c.quadraticCurveTo(-hw * 0.52, -((bY + tY) * 0.5 - 2), 0, -tY);
        c.closePath(); c.fill();
        c.strokeStyle = "rgba(13,56,31,0.55)"; c.lineWidth = 1; c.stroke();
        /* Soft icy-blue shadow underneath each branch snow rim for volume */
        c.strokeStyle = "rgba(176,204,232,0.52)"; c.lineWidth = 1.6; c.lineCap = "round";
        c.beginPath(); c.moveTo(-hw * 0.80, -(bY + 0.6)); c.quadraticCurveTo(-hw * 0.45, -(bY - 0.1), -hw * 0.18, -(bY + 4.4));
        c.moveTo(hw * 0.20, -(bY + 4.2)); c.quadraticCurveTo(hw * 0.50, -(bY - 0.4), hw * 0.78, -(bY + 0.4)); c.stroke();
        c.strokeStyle = "rgba(248,251,255,0.88)"; c.lineWidth = 2; c.lineCap = "round";
        c.beginPath(); c.moveTo(-hw * 0.82, -(bY + 2.2)); c.quadraticCurveTo(-hw * 0.45, -(bY + 1.5), -hw * 0.18, -(bY + 6));
        c.moveTo(hw * 0.2, -(bY + 5.8)); c.quadraticCurveTo(hw * 0.5, -(bY + 1.2), hw * 0.8, -(bY + 2)); c.stroke();
      });
      /* Delicate warm golden tinsel garlands draped across the boughs */
      c.strokeStyle = "rgba(255,214,88,0.78)"; c.lineWidth = 1.25; c.lineCap = "round";
      c.beginPath();
      c.moveTo(-13, -53); c.quadraticCurveTo(0, -47, 13, -53);
      c.moveTo(-20, -35); c.quadraticCurveTo(0, -28, 20, -35);
      c.stroke();
      c.strokeStyle = "rgba(255,244,186,0.55)"; c.lineWidth = 0.7;
      c.beginPath();
      c.moveTo(-12, -53.8); c.quadraticCurveTo(0, -48.2, 12, -53.8);
      c.moveTo(-19, -35.8); c.quadraticCurveTo(0, -29.2, 19, -35.8);
      c.stroke();
      rr(c, -20.5, -9.5, 11, 9.5, 1.5); c.fillStyle = "rgba(219,51,61,1)"; c.fill();
      c.fillStyle = "rgba(250,204,71,1)"; c.fillRect(-16.1, -9.5, 2.2, 9.5);
      rr(c, 9, -8.6, 10, 8.6, 1.5); c.fillStyle = "rgba(36,128,71,1)"; c.fill();
      c.fillStyle = "rgba(250,204,71,1)"; c.fillRect(12.9, -8.6, 2.2, 8.6);
    }, 2);
    bakeDecor("tree.star", 20, 20, function (c) {
      c.translate(10, 10); c.fillStyle = "rgba(255,214,56,1)"; c.strokeStyle = "rgba(255,242,166,0.9)"; c.lineWidth = 0.8;
      c.beginPath();
      for (var i = 0; i < 10; i++) { var a = i * Math.PI / 5 - Math.PI / 2, r = i % 2 ? 3.2 : 7.2; if (!i) c.moveTo(Math.cos(a) * r, Math.sin(a) * r); else c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
      c.closePath(); c.fill(); c.stroke();
    }, 2);
    /* 9. SnowTale makeParachuteNode (52x56, anchor at bottom-center (26,54) = buddy waist/feet offset) */
    bakeDecor("parachute", 52, 56, function (c) {
      c.translate(26, 36);
      c.strokeStyle = "rgba(245,245,245,0.72)"; c.lineWidth = 1;
      [-19, -7.5, 7.5, 19].forEach(function (cx) { c.beginPath(); c.moveTo(0, 20); c.lineTo(cx, 0); c.stroke(); });
      c.fillStyle = "rgba(224,41,56,0.96)"; c.strokeStyle = "rgba(250,209,77,1)"; c.lineWidth = 1.2;
      c.beginPath(); c.moveTo(-22, 0); c.quadraticCurveTo(0, -28, 22, 0);
      c.quadraticCurveTo(16.5, -3, 11, 0); c.quadraticCurveTo(5.5, -3, 0, 0);
      c.quadraticCurveTo(-5.5, -3, -11, 0); c.quadraticCurveTo(-16.5, -3, -22, 0);
      c.closePath(); c.fill(); c.stroke();
      c.fillStyle = "rgba(250,245,235,0.96)"; c.beginPath(); c.moveTo(-8.5, -0.5); c.quadraticCurveTo(0, -27, 8.5, -0.5); c.closePath(); c.fill();
      c.fillStyle = "rgba(250,209,77,1)"; c.beginPath(); c.arc(0, -15, 2.6, 0, Math.PI * 2); c.fill();
    }, 2);
    /* 10. SnowTale 6 buddies (exact Swift SnowScene+Buddies.swift RGB colors & geometry, body + articulated pawF + puppy tail) */
    var buddyInk = {
      R: "rgba(224,41,56,1)", G: "rgba(41,158,87,1)", Y: "rgba(250,204,66,1)", K: "rgba(31,31,31,1)", C: "rgba(255,158,179,0.74)",
      F: "rgba(250,250,250,1)", S: "rgba(227,235,247,1)", W: "rgba(237,207,173,1)", N: "rgba(36,54,92,1)", O: "rgba(250,148,36,1)",
      B: "rgba(184,110,54,1)", Rc: "rgba(148,87,46,1)", Ra: "rgba(235,199,107,1)", Pf: "rgba(250,252,255,1)", Ps: "rgba(217,232,247,1)",
      Es: "rgba(252,217,189,1)", Eb: "rgba(92,51,31,1)"
    };
    function drawBuddyPart(c, p, ox, oy) {
      var t = p[0];
      if (t === "e") {
        c.save(); c.translate(ox + p[1], oy - p[2]); if (p[6]) c.rotate(-p[6]);
        c.fillStyle = buddyInk[p[5]]; c.beginPath(); c.ellipse(0, 0, p[3] / 2, p[4] / 2, 0, 0, Math.PI * 2); c.fill(); c.restore();
      } else if (t === "c") {
        c.fillStyle = buddyInk[p[4]]; c.beginPath(); c.arc(ox + p[1], oy - p[2], p[3], 0, Math.PI * 2); c.fill();
      } else if (t === "r") {
        c.save(); c.translate(ox + p[1], oy - p[2]); if (p[7]) c.rotate(-p[7]);
        rr(c, -p[3] / 2, -p[4] / 2, p[3], p[4], p[5]); c.fillStyle = buddyInk[p[6]]; c.fill(); c.restore();
      } else if (t === "p" || t === "s") {
        c.beginPath();
        for (var i = t === "s" ? 3 : 2; i < p.length; i++) {
          var seg = p[i];
          if (seg[0] === "m") c.moveTo(ox + seg[1], oy - seg[2]);
          else if (seg[0] === "l") c.lineTo(ox + seg[1], oy - seg[2]);
          else c.quadraticCurveTo(ox + seg[1], oy - seg[2], ox + seg[3], oy - seg[4]);
        }
        if (t === "p") { c.closePath(); c.fillStyle = buddyInk[p[1]]; c.fill(); }
        else { c.strokeStyle = buddyInk[p[1]]; c.lineWidth = p[2]; c.lineCap = "round"; c.stroke(); }
      }
    }
    buddyDefs = Object.assign(buddyDefs, {
      puppy: {
        pawAt: [7, 11], tailAt: [-11, 12],
        tail: [["e", -2, 5, 9, 12, "S", 0.45]],
        body: [["e", -6, 3, 8, 5, "S"], ["e", -1, 10, 22, 17, "F"], ["e", 6, 3, 8, 5, "F"], ["r", 2, 17, 17, 5, 2.5, "R"], ["r", -4, 13, 4.5, 9, 2, "G", 0.22]],
        paw: [["e", 3, -2, 8, 5.5, "F"]],
        headAt: [3, 24],
        head: [["e", -10.5, 0, 7.5, 11, "W", 0.24], ["e", 10.5, 0, 7.5, 11, "W", -0.24], ["e", 0, 0, 22, 19, "F"],
          ["c", -3.5, -2.2, 2.4, "C"], ["c", 8.5, -2.2, 2.4, "C"], ["c", 0.2, 1.5, 1.5, "K"], ["c", 6.8, 1.5, 1.5, "K"], ["e", 4, -0.6, 3.4, 2.4, "K"],
          ["p", "R", ["m", -7, 8], ["q", -3, 19, -9, 20], ["q", 3, 16, 7, 8]], ["r", 0, 8, 17, 4.5, 2.2, "F"], ["c", -9.5, 20, 3.2, "F"]]
      },
      penguin: {
        pawAt: [5, 15],
        body: [["e", -4, 2, 8, 4, "O"], ["e", 0, 15, 24, 26, "N"], ["e", 2, 13, 16, 18, "F"], ["e", 6, 2, 8, 4, "O"], ["r", 1, 22, 19, 4.5, 2.2, "R"], ["r", -4, 17, 4.5, 8, 1.8, "Y"]],
        paw: [["e", 5, -2, 7, 13, "N", -0.35]],
        headAt: [1, 29],
        head: [["e", 0, 0, 20, 18, "N"], ["e", 2.5, -1.5, 15, 12, "F"], ["c", -1.5, -2.5, 2.1, "C"], ["c", 7.5, -2.5, 2.1, "C"],
          ["c", 0.5, 1, 1.4, "K"], ["c", 6.5, 1, 1.4, "K"], ["p", "O", ["m", 5, -0.8], ["l", 11.5, -2.2], ["l", 5, -3.8]], ["c", -9, 1, 4.2, "R"]]
      },
      reindeer: {
        pawAt: [7, 10],
        body: [["c", -11, 13, 4.2, "W"], ["e", -6, 3, 6, 6.5, "K"], ["e", -1, 11, 23, 17, "Rc"], ["e", 1, 9, 13, 9, "W"], ["e", 6, 3, 6, 6.5, "K"], ["r", 2, 18, 15, 4, 2, "G"], ["c", 7, 15.5, 3, "Y"]],
        paw: [["e", 3, -2, 6.5, 5.5, "Rc"]],
        headAt: [3, 25],
        head: [["r", -5, 12, 2.8, 12, 1.4, "Ra", 0.25], ["r", -7.5, 14, 2.2, 6, 1.1, "Ra", 0.8], ["r", 5, 12, 2.8, 12, 1.4, "Ra", -0.25], ["r", 7.5, 14, 2.2, 6, 1.1, "Ra", -0.8],
          ["e", 0, 0, 20, 18, "Rc"], ["e", 5, -3, 12, 9, "W"], ["c", 0.5, 2, 1.5, "K"], ["c", 6.8, 2, 1.5, "K"], ["c", 9.5, -1.2, 3, "R"]]
      },
      gingerbread: {
        pawAt: [8, 13],
        body: [["e", -5, 4, 8, 7, "B"], ["e", 0, 12, 21, 19, "B"], ["e", 5, 4, 8, 7, "B"], ["c", 2, 14, 2.2, "R"], ["c", 2, 8.5, 2.2, "G"], ["e", 2, 19, 10, 5, "G"], ["c", 2, 19, 2, "R"]],
        paw: [["e", 3, 0, 8, 5.5, "B"], ["r", 4.5, 0, 2.2, 5, 1, "F"]],
        headAt: [1, 27],
        head: [["e", 0, 0, 20, 18, "B"], ["e", 0, 7.5, 14, 5, "F"], ["c", -2.5, -2, 2.1, "C"], ["c", 7.5, -2, 2.1, "C"],
          ["c", 0, 1.5, 1.5, "F"], ["c", 6, 1.5, 1.5, "F"], ["c", 0.4, 1.5, 0.8, "K"], ["c", 6.4, 1.5, 0.8, "K"],
          ["s", "F", 1.6, ["m", 0, -3.2], ["q", 3.2, -6.2, 6.5, -3.2]]]
      },
      polarBear: {
        pawAt: [8, 12],
        body: [["c", -11, 12, 4.5, "Ps"], ["e", -6, 3.5, 9, 6.5, "Ps"], ["e", 0, 11, 24, 19, "Pf"], ["e", 6, 3.5, 9, 6.5, "Pf"], ["r", 1, 19, 19, 5, 2.5, "R"], ["r", -4, 14, 4.5, 9, 2, "R", 0.18]],
        paw: [["e", 3, -1, 8, 6, "Pf"]],
        headAt: [2, 26],
        head: [["c", -8.5, 7.5, 4.2, "Pf"], ["c", -8.5, 7.5, 2.2, "Ps"], ["c", 8.5, 7.5, 4.2, "Pf"], ["c", 8.5, 7.5, 2.2, "Ps"], ["e", 0, 0, 22, 19, "Pf"],
          ["e", 3.5, -2.2, 11, 8, "Ps"], ["c", -3.2, -2, 2.3, "C"], ["c", 8.5, -2, 2.3, "C"], ["c", 0.2, 1.6, 1.5, "K"], ["c", 6.8, 1.6, 1.5, "K"], ["e", 4.2, -0.8, 3.8, 2.8, "K"],
          ["p", "G", ["m", -7, 7], ["q", 0, 19, 7, 7]], ["r", 0, 7.2, 15, 3.8, 1.8, "Y"], ["c", 0, 15.5, 3.2, "Pf"]]
      },
      elf: {
        pawAt: [7, 15],
        body: [["e", -4.5, 2.5, 8, 4.5, "Eb"], ["p", "G", ["m", -10, 5], ["l", -7, 20], ["l", 7, 20], ["l", 10, 5]], ["r", 0, 11, 17, 3.2, 1, "K"], ["r", 1.5, 11, 4.5, 4.2, 0.8, "Y"], ["e", 5.5, 2.5, 8.5, 4.5, "Eb"], ["e", 0, 19, 18, 6, "R"]],
        paw: [["e", 2, -1, 7.5, 4.5, "G"], ["c", 5.5, -1, 2.6, "R"]],
        headAt: [0.5, 27],
        head: [["p", "Es", ["m", -7, -1], ["l", -13.5, 3], ["l", -7, 3.5]], ["p", "Es", ["m", 7, -1], ["l", 13.5, 3], ["l", 7, 3.5]], ["e", 0, 0, 18, 16.5, "Es"],
          ["c", -2.8, -2, 2, "C"], ["c", 6.6, -2, 2, "C"], ["c", -0.6, 1.2, 1.4, "K"], ["c", 5, 1.2, 1.4, "K"], ["s", "K", 1.3, ["m", 0, -2.8], ["q", 2.5, -5.2, 5, -2.8]],
          ["p", "G", ["m", -8, 6], ["q", -2, 18, -10, 19], ["q", 4, 15, 8, 6]], ["r", 0, 6.5, 17, 4, 2, "R"], ["c", -10.5, 19, 2.7, "Y"]]
      },
      /* SnowFX 4.1 · F15：新伙伴图纸（只烘焙登记，出生种类由物理侧决定，本批不启用）。 */
      fox: {
        pawAt: [7, 11], tailAt: [-11, 11],
        tail: [["e", -3, 6, 10, 13, "O", 0.5], ["e", -5.5, 9.5, 5, 7, "F", 0.5]],
        body: [["e", -6, 3, 8, 5.5, "O"], ["e", 0, 10, 21, 16, "O"], ["e", 1.5, 13, 10, 9, "F"], ["e", 6, 3, 8, 5.5, "O"], ["r", 2, 17, 16, 4.5, 2.2, "K"], ["r", -4, 13, 4.2, 8.5, 2, "K", 0.2]],
        paw: [["e", 3, -2, 7.5, 5, "O"]],
        headAt: [2, 25],
        head: [["e", -8, 9, 5, 9, "O", 0.5], ["e", 10.5, 9, 4.4, 8, "O", -0.6], ["e", 0, 0, 20, 17.5, "O"], ["e", 3, 2.5, 11, 7.5, "F"],
          ["c", -3.4, -2.4, 2.3, "K"], ["c", 7.2, -2.4, 2.3, "K"], ["c", 0.2, 1.2, 1.4, "K"], ["c", 6.4, 1.2, 1.4, "K"],
          ["p", "F", ["m", 7.5, 3.4], ["l", 11, 5.6], ["l", 7.2, 6.2]]]
      },
      rabbit: {
        pawAt: [6, 13],
        body: [["e", -5.5, 3.5, 8, 5.5, "F"], ["e", 0, 11, 20, 17, "F"], ["e", 1.5, 14, 9, 8, "S"], ["e", 6, 3.5, 8, 5.5, "F"], ["r", 2, 18, 16, 4.5, 2.2, "R"], ["r", -4, 14, 4.2, 8.5, 2, "S", 0.2]],
        paw: [["e", 3, -2, 7.5, 5, "F"]],
        headAt: [1, 26],
        head: [["e", -7.5, 12, 4.2, 11, "F", 0.35], ["e", 8, 12.5, 4, 10.5, "F", -0.5], ["e", -7.2, 12.6, 2.2, 6.5, "C", 0.35], ["e", 7.8, 13, 2, 6.2, "C", -0.5], ["e", 0, 0, 19, 17.5, "F"], ["e", 3.5, 2.5, 10.5, 7, "S"],
          ["c", -3.2, -2.2, 2.2, "K"], ["c", 7, -2.2, 2.2, "K"], ["c", 0.2, 1.4, 1.3, "K"], ["c", 6.2, 1.4, 1.3, "K"],
          ["p", "C", ["m", -6.5, 6.5], ["q", -4, 9.5, -2.5, 6.8]], ["p", "C", ["m", 8.5, 6.5], ["q", 6.5, 9.5, 5, 6.8]]]
      }
    });
    Object.keys(buddyDefs).forEach(function (kind) {
      var def = buddyDefs[kind];
      /* Body+head texture: 44x56, anchor at (22, 54) = feet origin (0, 0) */
      bakeDecor("buddy." + kind + ".body", 44, 56, function (c) {
        def.body.forEach(function (p) { drawBuddyPart(c, p, 22, 54); });
        def.head.forEach(function (p) { drawBuddyPart(c, p, 22 + def.headAt[0], 54 - def.headAt[1]); });
      }, 2);
      /* Articulated pawF texture: 24x24, anchor at center (12, 12) = pawF pivot */
      bakeDecor("buddy." + kind + ".paw", 24, 24, function (c) {
        def.paw.forEach(function (p) { drawBuddyPart(c, p, 12, 12); });
      }, 2);
      if (def.tail) {
        bakeDecor("buddy." + kind + ".tail", 24, 24, function (c) {
          def.tail.forEach(function (p) { drawBuddyPart(c, p, 12, 12); });
        }, 2);
      }
    });
    /* 11. SnowTale 4 snowplow styles (84x44, anchor at (42, 42) = ground center, blade faces LEFT) */
    var plowPalettes = {
      classic: { body: "rgba(250,194,36,1)", trim: "rgba(217,153,20,1)", acc: "rgba(41,46,56,1)", beacon: "rgba(255,115,20,1)", glass: "rgba(168,214,250,1)", blade: "rgba(194,204,219,1)", edge: "rgba(133,143,158,1)" },
      christmas: { body: "rgba(219,41,51,1)", trim: "rgba(245,199,61,1)", acc: "rgba(36,138,77,1)", beacon: "rgba(255,219,71,1)", glass: "rgba(184,230,255,1)", blade: "rgba(240,204,92,1)", edge: "rgba(184,133,36,1)" },
      gingerbread: { body: "rgba(189,112,56,1)", trim: "rgba(252,247,240,1)", acc: "rgba(230,56,71,1)", beacon: "rgba(255,117,158,1)", glass: "rgba(194,235,250,1)", blade: "rgba(250,242,235,1)", edge: "rgba(224,56,71,1)" },
      ice: { body: "rgba(82,184,245,1)", trim: "rgba(219,245,255,1)", acc: "rgba(51,122,204,1)", beacon: "rgba(173,240,255,1)", glass: "rgba(230,250,255,1)", blade: "rgba(209,240,255,1)", edge: "rgba(107,184,235,1)" }
    };
    Object.keys(plowPalettes).forEach(function (style) {
      var pal = plowPalettes[style];
      bakeDecor("plow." + style, 88, 44, function (c) {
        c.translate(44, 42);
        c.scale(-1, 1);   /* mirror so blade faces LEFT for right-to-left sweep */
        /* Cargo */
        if (style === "christmas") {
          rr(c, -29.5, -32, 11, 10, 1.5); c.fillStyle = "rgba(36,153,87,1)"; c.fill();
          c.fillStyle = pal.trim; c.fillRect(-25.25, -32, 2.5, 10);
          rr(c, -17, -34, 12, 12, 1.5); c.fillStyle = pal.trim; c.fill();
          c.fillStyle = pal.body; c.fillRect(-12.25, -34, 2.5, 12);
        } else {
          c.fillStyle = "rgba(250,250,250,0.98)"; c.beginPath(); c.moveTo(-32, -24); c.quadraticCurveTo(-18, -31, -4, -24); c.closePath(); c.fill();
        }
        /* Rear bed */
        rr(c, -34, -24, 32, 16, 3.5); c.fillStyle = pal.body; c.fill();
        if (style === "gingerbread") {
          [-27, -19, -11].forEach(function (sx) { c.save(); c.translate(sx, -13); c.rotate(0.38); rr(c, -1.75, -4.5, 3.5, 9, 1); c.fillStyle = pal.acc; c.fill(); c.restore(); });
          rr(c, -34, -24.5, 32, 3, 1.5); c.fillStyle = pal.trim; c.fill();
          [-26, -18, -10].forEach(function (cx) { c.fillStyle = cx === -18 ? "rgba(41,158,87,1)" : pal.acc; c.beginPath(); c.arc(cx, -20, 1.8, 0, Math.PI * 2); c.fill(); });
        } else if (style === "christmas") {
          rr(c, -34, -17.5, 32, 3, 1.2); c.fillStyle = pal.trim; c.fill();
          c.strokeStyle = pal.acc; c.lineWidth = 2.4; c.beginPath(); c.arc(-18, -16, 4.5, 0, Math.PI * 2); c.stroke();
          c.fillStyle = pal.body; c.beginPath(); c.arc(-18, -20, 1.3, 0, Math.PI * 2); c.fill();
        } else if (style === "ice") {
          rr(c, -34, -17.75, 32, 3.5, 1.5); c.fillStyle = pal.trim; c.fill();
          [-25, -18, -11].forEach(function (sx) { c.fillStyle = "#ffffff"; c.beginPath(); c.arc(sx, -16, 1.6, 0, Math.PI * 2); c.fill(); });
        } else {
          [-27, -19, -11].forEach(function (sx) { c.save(); c.translate(sx, -13); c.rotate(0.38); rr(c, -1.75, -4.5, 3.5, 9, 1); c.fillStyle = pal.acc; c.fill(); c.restore(); });
        }
        /* Rear exhaust pipe behind cab (matches rising exhaust puffs) */
        c.fillStyle = "rgba(72,78,90,1)"; rr(c, -6, -34.5, 3, 12, 1); c.fill();
        c.fillStyle = "rgba(118,128,142,1)"; c.fillRect(-5.4, -34.5, 1.1, 10);
        c.fillStyle = "rgba(50,55,66,1)"; c.beginPath(); c.moveTo(-6, -34.5); c.lineTo(-9, -36.5); c.lineTo(-8, -33.8); c.lineTo(-3, -33.8); c.closePath(); c.fill();
        /* Cab + roof trim + glass reflection + headlight + beacon cap */
        rr(c, -1, -30, 24, 22, 4.5); c.fillStyle = pal.body; c.fill();
        c.fillStyle = "rgba(255,255,255,0.22)"; rr(c, 0.5, -28.5, 21, 3, 1.4); c.fill();
        rr(c, -0.5, -31, 23, 3.5, 1.7); c.fillStyle = pal.trim; c.fill();
        rr(c, 9, -27, 12, 10, 2); c.fillStyle = pal.glass; c.fill();
        c.fillStyle = "rgba(255,255,255,0.52)"; c.beginPath(); c.moveTo(11, -26.5); c.lineTo(14.5, -26.5); c.lineTo(10.5, -18.5); c.lineTo(9.2, -18.5); c.closePath(); c.fill();
        c.fillStyle = "rgba(255,255,255,0.32)"; c.beginPath(); c.moveTo(16, -26.5); c.lineTo(17.8, -26.5); c.lineTo(13.8, -18.5); c.lineTo(12.2, -18.5); c.closePath(); c.fill();
        /* Front warm headlight bezel + lens */
        rr(c, 21.2, -15.5, 3, 5.2, 1.1); c.fillStyle = "rgba(56,62,74,1)"; c.fill();
        rr(c, 22.8, -14.8, 1.8, 3.8, 0.8); c.fillStyle = "rgba(255,244,186,1)"; c.fill();
        /* Beacon base + glowing dome */
        rr(c, 8.2, -31.8, 7.6, 1.8, 0.7); c.fillStyle = "rgba(48,54,66,1)"; c.fill();
        rr(c, 9.25, -35.2, 5.5, 4.2, 1.5); c.fillStyle = pal.beacon; c.fill();
        c.fillStyle = "rgba(255,255,255,0.45)"; rr(c, 10.1, -34.6, 2.0, 1.5, 0.7); c.fill();
        /* Chassis / ice runners */
        if (style === "ice") {
          c.strokeStyle = pal.trim; c.lineWidth = 3.2; c.lineCap = "round";
          c.beginPath(); c.moveTo(-35, -2); c.lineTo(24, -2); c.quadraticCurveTo(30, -2, 31, -8); c.stroke();
          [-20, 14].forEach(function (sx) { rr(c, sx - 1.5, -8, 3, 6, 1); c.fillStyle = pal.trim; c.fill(); });
        } else {
          rr(c, -34, -9.5, 60, 5, 2); c.fillStyle = "rgba(41,46,56,1)"; c.fill();
        }
        /* Sculpted concave C-scoop snowplow bucket: push frame + hydraulic cylinder + deep hollow
         * steel moldboard facing RIGHT (mirrored to LEFT) + dark inner cavity + wear bar + hazard lip.
         * Keeps cutting tip at (39.4, -0.5) and clear of cab (23) / headlight (24.6). */
        rr(c, 20, -8.2, 8.8, 3.2, 1.2); c.fillStyle = "rgba(62,70,84,1)"; c.fill();
        /* Rear hinge bracket & metallic pivot pin */
        c.fillStyle = "rgba(66,74,88,1)";
        c.beginPath(); c.moveTo(23.2, -14.8); c.lineTo(27.8, -16.2); c.lineTo(28.4, -5.5); c.lineTo(23.5, -5.5); c.closePath(); c.fill();
        c.fillStyle = "rgba(186,198,214,1)"; c.beginPath(); c.arc(26.6, -10.2, 1.2, 0, Math.PI * 2); c.fill();
        /* Upper hydraulic cylinder & silver piston rod */
        c.strokeStyle = "rgba(52,58,70,1)"; c.lineWidth = 2.5; c.lineCap = "round";
        c.beginPath(); c.moveTo(22.5, -14.8); c.lineTo(26.2, -16.2); c.stroke();
        c.strokeStyle = "rgba(218,228,240,1)"; c.lineWidth = 1.3;
        c.beginPath(); c.moveTo(25.6, -16.0); c.lineTo(29.8, -17.5); c.stroke();
        /* Recessed dark interior cheek wall (gives instant 3D hollow bucket depth even when empty) */
        c.beginPath();
        c.moveTo(33.4, -20.5);
        c.lineTo(38.8, -1.6);
        c.lineTo(31.2, -3.2);
        c.quadraticCurveTo(28.4, -12.0, 31.6, -18.8);
        c.closePath();
        c.fillStyle = "rgba(38,52,70,0.68)"; c.fill();
        /* Subtle interior horizontal wear ribs */
        c.strokeStyle = "rgba(210,224,242,0.18)"; c.lineWidth = 0.7;
        c.beginPath(); c.moveTo(30.4, -13.5); c.lineTo(35.6, -12.4); c.moveTo(30.0, -8.5); c.lineTo(36.8, -7.2); c.stroke();
        /* Thick concave C-scoop steel shell wrapping back, heel, and flat bottom floor */
        c.beginPath();
        c.moveTo(29.8, -21.2);
        c.quadraticCurveTo(25.2, -12.2, 28.2, -2.6);
        c.lineTo(30.5, -0.6);
        c.lineTo(39.4, -0.6);
        c.lineTo(39.4, -2.4);
        c.lineTo(31.2, -3.2);
        c.quadraticCurveTo(28.4, -12.0, 31.6, -18.8);
        c.lineTo(33.8, -20.8);
        c.closePath();
        c.fillStyle = pal.blade; c.fill();
        /* Specular highlight strip along outer curved back */
        c.strokeStyle = "rgba(255,255,255,0.58)"; c.lineWidth = 1.05; c.lineCap = "round";
        c.beginPath(); c.moveTo(29.0, -18.6); c.quadraticCurveTo(26.4, -12.2, 28.6, -4.6); c.stroke();
        /* Bottom hardened steel cutting edge (wear bar) */
        c.fillStyle = "rgba(226,236,246,1)";
        c.beginPath(); c.moveTo(32.8, -0.5); c.lineTo(39.6, -0.5); c.lineTo(38.9, -2.5); c.lineTo(32.2, -2.5); c.closePath(); c.fill();
        /* Warning/accent rolled top brow lip & hazard stripes */
        c.fillStyle = style === "classic" ? "rgba(250,194,36,1)" : pal.trim;
        c.beginPath(); c.moveTo(29.6, -21.2); c.lineTo(33.9, -20.8); c.lineTo(33.2, -18.1); c.lineTo(28.9, -18.5); c.closePath(); c.fill();
        if (style === "classic") {
          c.fillStyle = "rgba(41,46,56,0.88)";
          c.beginPath(); c.moveTo(30.9, -21.1); c.lineTo(32.2, -20.9); c.lineTo(31.6, -18.2); c.lineTo(30.3, -18.4); c.closePath(); c.fill();
        }
        /* Rivets along outer curved side spine */
        c.fillStyle = pal.edge;
        c.beginPath(); c.arc(28.2, -14.8, 0.7, 0, Math.PI * 2); c.arc(27.5, -10.2, 0.7, 0, Math.PI * 2); c.arc(29.1, -5.2, 0.7, 0, Math.PI * 2); c.fill();
        /* Crisp shell outline for both dark & light themes */
        c.beginPath();
        c.moveTo(29.8, -21.2);
        c.quadraticCurveTo(25.2, -12.2, 28.2, -2.6);
        c.lineTo(30.5, -0.6);
        c.lineTo(39.4, -0.6);
        c.lineTo(39.4, -2.4);
        c.lineTo(31.2, -3.2);
        c.quadraticCurveTo(28.4, -12.0, 31.6, -18.8);
        c.lineTo(33.8, -20.8);
        c.closePath();
        c.strokeStyle = pal.edge; c.lineWidth = 0.85; c.stroke();
      }, 2);
    });
    bakeDecor("plow.wheel", 16, 16, function (c) {
      c.translate(8, 8);
      c.fillStyle = "rgba(31,33,38,1)"; c.beginPath(); c.arc(0, 0, 5.5, 0, Math.PI * 2); c.fill();
      c.fillStyle = "rgba(158,168,184,1)"; c.beginPath(); c.arc(0, 0, 2.3, 0, Math.PI * 2); c.fill();
      c.fillStyle = "rgba(31,33,38,1)"; c.fillRect(-1.75, -0.5, 3.5, 1);
    }, 2);
    buildDecorAtlas();
  }
  try { buildAll(); } catch (e) { destroyAll(); throw e; }

  return {
    /* 子帧惰性创建：未知键返回 null；flake.soft／flake.crystal 两个别名指向惰性创建的 .0。 */
    get: function (key) {
      if (cache[key]) return cache[key];
      if (key === "flake.soft") return subTex("flake.soft.0");
      if (key === "flake.crystal") return subTex("flake.crys.0");
      return subTex(key);
    },
    flakeMeta: function (key) { return flakeMeta[key] || flakeMeta["flake.soft.0"]; },
    /* 装饰子帧的逻辑框（图集内 {x,y,w,h}）：42 的冰棱单针子帧按它裁剪。 */
    decorFrame: function (key) {
      var m = decorMeta[key];
      return m ? { x: m.x, y: m.y, w: m.w, h: m.h } : null;
    },
    /* 雪flake 图集的唯一 TextureSource（instanced 批的绑定对象；子帧 UV 按它的逻辑尺寸归一化）。 */
    flakeAtlasSource: function () {
      var t = cache["flake.atlas"];
      return t && t.source ? t.source : null;
    },
    buddyDefs: buddyDefs,
    destroy: destroyAll
  };
}
