function zuThemePaintSnowThumbnail(canvas) {
  var seed = 42, ctx = canvas.getContext("2d");
  var scene = zuSnowCreateSimulation({ width: 240, height: 96, maxDepth: 10, preview: true,
    rng: function () { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; },
    surfaces: [{ id: "thumbnail", epoch: 0, x0: 0, x1: 240, top: 0, baseY: 96, legal: true }] });
  scene.configure({ density: 340, flakeSize: 1.35, wind: 0, busy: false });
  scene.seedStatic();
  ctx.setTransform(canvas.width / 240, 0, 0, canvas.height / 96, 0, 0);
  ctx.clearRect(0, 0, 240, 96);
  zuThemePaintSnow(ctx, scene.snapshot(), false);
}

function zuThemeHexRgb(hex) {
  if (typeof hex !== "string" || hex.length < 7 || hex[0] !== "#") return [255, 255, 255];
  return [parseInt(hex.slice(1, 3), 16) || 0, parseInt(hex.slice(3, 5), 16) || 0, parseInt(hex.slice(5, 7), 16) || 0];
}
function zuThemeRgba(hex, alpha) {
  var base = typeof hex === "string" && hex.length >= 7 && hex[0] === "#" ? hex.slice(0, 7) : ZU_TOKENS.scene["env-snow-crystal"];
  var aa = Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, "0");
  return base + aa;
}
function zuThemeMix(hexA, hexB, t) {
  var a = zuThemeHexRgb(hexA), b = zuThemeHexRgb(hexB);
  var ch = function (i) { return Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, "0"); };
  return "#" + ch(0) + ch(1) + ch(2);
}
function zuThemeBrighten(hex, whiteFraction) {
  var a = zuThemeHexRgb(hex);
  var ch = function (i) { return Math.round(a[i] + (255 - a[i]) * whiteFraction).toString(16).padStart(2, "0"); };
  return "#" + ch(0) + ch(1) + ch(2);
}

/* SnowFX 4.1 · F2：motion 是可选的第 4 参（每片雪花的 [vx,vy] 速度估计，由渲染器每帧用
 * raxSnowFlakeMotion 算好后传入；省略时退化到快照自带的 vx/vy 或静止）。既有三参调用不变。
 * counts 是可选的第 5 参（{bokeh,streak,normal} 复用对象）：与 GPU getStats 同口径的雪花分类
 * 计数（虚焦／拖影／普通），供双后端一致性对拍；省略时不做任何额外工作。 */
/* SnowFX 5.2 R2：Canvas2D 侧复用的渲染回报对象（48-render-report 契约）——逐帧 Begin 清标记，不逐帧分配。 */
var ZU_SNOW_MPM_REPORT = null;
/* ctx/snapshot/light/motion/counts 之外，第 6 参 cull（W2·A04）＝
 * { snowViewport, occluded: [bool per surface], surfaces }——视口外与被完全遮挡承载面上的飞屑不进绘制批次
 * （GPU 路径 42 的 syncFlakes 同一规则）。不传（缩略图／旧夹具）＝与之前逐位相同，一片不多裁。 */
function zuThemePaintSnow(ctx, snapshot, light, motion, counts, cull, detail) {
  /* W4·A04：第 7 参 snowDetail（缺省 legacy）——simple 档近层片不进绘制（与 GPU 同规则）；
   * 既有调用（3–6 参）行为一个字节不变。 */
  var detailSkipNear = detail === "simple";
  /* 堆雪（Canvas2D 兼容后端）：顶线就是与 GPU 同一个显示轮廓构造器（39-snow-display）输出的 ≤3.5px
   * 采样折线本身，两条后端的雪面剪影逐点相同（R01「兼容后端顶线差 ≤1 CSS px」以构造保证，偏差为 0；
   * PCHIP 采样已足够平滑，不再另过一遍二次曲线）。材质与 GLSL 版同规则：薄雪半透明（厚度不足 1.8px
   * 的部分不透明度停在 thinAlpha）、底部偏冷（纵向渐变＋贴地接触带）、顶缘窄亮边压在雪内。物理高度只读。 */
  var pureWhite = zuThemeBrighten(ZU_TOKENS.scene["env-snow-crystal"], 0.94);   /* 顶缘亮边沿用主题令牌的雪晶白 */
  var look = RAX_SNOW_MESH_LOOK[light ? "light" : "dark"], pal = RAX_SNOW_PILE_PALETTES[light ? "light" : "dark"];
  /* 雪体三段色与 GPU 网格同取共享调色板（顶／中／底），两条后端同一来源（P5 复审 R4）。 */
  function palRgb(c) { return "rgb(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + ")"; }
  var palTop = palRgb(pal.top);
  var contactColor = "rgb(" + pal.contact.map(function (v) { return Math.round(v * 255); }).join(",") + ")";
  var hasGrad = typeof ctx.createRadialGradient === "function";
  function band(pts, a, b, topH, botH) {
    /* 一条带：上缘沿 a→b（高度 topH），下缘沿 b→a 回到支撑线（高度 botH）；fb 在场时下缘落到填充底（雪堤列一路填到平地面）。 */
    ctx.beginPath(); ctx.moveTo(pts[a].x, pts[a].base - topH(pts[a].h));
    for (var j = a + 1; j <= b; j++) ctx.lineTo(pts[j].x, pts[j].base - topH(pts[j].h));
    for (var k = b; k >= a; k--) { var pb2 = pts[k]; ctx.lineTo(pb2.x, (pb2.fb === undefined ? pb2.base : pb2.fb) - botH(pb2.h)); }
    ctx.closePath(); ctx.fill();
  }
  /* SnowFX 5.2 R4：内联画法（47 不在装载集的旧夹具才走）的材质常量不再另抄一份——46 在场取 46，否则取 41 的回退表；两张表都不在时
   * 为 null，39 的纯函数按 GLSL 的兜底字面量算。 */
  var inlineMat = typeof RAX_SNOW_MAT === "object" && RAX_SNOW_MAT ? RAX_SNOW_MAT : (typeof RAX_SNOW_MAT_FALLBACK === "object" && RAX_SNOW_MAT_FALLBACK ? RAX_SNOW_MAT_FALLBACK : null);
  var THIN = inlineMat ? inlineMat.thin : 1.8;
  function smoothstep(e0, e1, x) { var t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }
  function thin(h) { return Math.min(h, THIN); }
  /* 接触带宽度随厚度（丘体比薄雪宽），与 GLSL 同式（39 的 raxSnowContactHeight）：clamp(厚度×scale, min, max)×smoothstep(edge0, edge1, 厚度)，
   * 且不超过雪本身的厚度——第二轮审查：薄雪（<2px）上按 2px 画会把带子画到雪面之上，顶线比 GPU 高出 1.7px。 */
  var contact = raxSnowContactHeight(inlineMat);
  function thick(h) { return Math.max(THIN, h); }
  function floorH() { return 0; }
  function thinFloor() { return THIN; }
  /* 带的上／下缘按「距顶面的深度」折成离雪底的高度：深度 cap 处的高度＝max(0, h−cap)，雪不够厚时收成零面积。
   * 第二轮审查：旧写法 min(h, cap) 是离雪底的高度，100px 的丘上松散层落到了离底 5–16px（应贴着顶面）。 */
  function depthToHeight(cap) { return function (h) { return Math.max(0, h - cap); }; }
  /* SnowFX 5.2 · Canvas2D 材质与 GLSL 同口径：色带按「距顶面的绝对深度」分层——顶部新雪（最亮）、松散层、压实层（越深越冷）、
   * 底部接触带。旧版从本段最高点拉到最低底的整段竖向渐变会把 100px 的丘拉成一张白幕。主体仍是整段一个路径（顶线节点与 GPU
   * 同源不变），分层用叠加带表达。SnowFX 5.2 R4：带的边界与颜色取 39 的 raxSnowDepthTiers／raxSnowTierColor（GLSL 两段 smoothstep
   * 的分带等价、带内取均值；顶下 5–16px 每 2px 一带、其后每 5px 一带），不再手写四级阶梯色。 */
  var tierArr = raxSnowDepthTiers(inlineMat), tierN = tierArr.length / 4, depthFar = inlineMat ? inlineMat.depthPackFar : 55;
  /* SnowFX 5.2 R2：背景丘层（27-dune-layers 的派生轮廓，47 的 Canvas2D 画法）先于主体雪面——同一份物理高度场
   * 派生，只建立纵深感，不带独立质量。分片不在（旧夹具）时整段跳过，画法同 R2 之前。 */
  if (typeof raxSnowPaintDuneLayerCanvas === "function") raxSnowPaintDuneLayerCanvas(ctx, snapshot.piles, light, "back");
  /* SnowFX 5.2 R2：主体雪面由 47 的 raxSnowPaintPilesCanvas 画——与 GPU 同一份几何（39 的分段）、同一组材质常量（46），
     在 5.2 内联画法正确的几何（terrain 列、堤列 fb、薄层、贴地接触带、顶缘亮边）之上补坡向＋曲率明暗、风纹、坡脚接触／投影带、
     新鲜断面色。47 不在装载集里（只装 11 的旧夹具）时保留内联画法：几何与 R2 之前逐位相同；材质自 SnowFX 5.2 R4 起与 47 调同一组
     39 的分带函数（深度色带、坡向明暗、三段接触带），只是没有曲率明暗／风纹／断面色，坡度取节点的原始 slope（47 用 ±slopePx 宽窗中心差分）。 */
  if (typeof raxSnowPaintPilesCanvas === "function") {
    raxSnowPaintPilesCanvas(ctx, snapshot.piles, light, look);
    ctx.globalAlpha = 1;
  } else {
  snapshot.piles.forEach(function (pile) {
    raxSnowBuildPileSegments(pile, 0, 1, 1200).forEach(function (seg) {
      var pts = seg.points, n = pts.length, i = 0;
      /* 雪堤列（fb 在抬升基线之下＝地形）即使 h=0 也留在段里：堤体照画，不透竖缝（与 39 分段同规则）。 */
      var terrain = function (pt) { return pt.h > 0.02 || (pt.fb !== undefined && pt.fb > pt.base); };
      while (i < n - 1) {
        while (i < n && !terrain(pts[i])) i++;
        if (i >= n - 1) break;
        var a = i;
        while (i < n && terrain(pts[i])) i++;
        var b = i - 1, maxH = 0, topMin = Infinity, baseMax = -Infinity, k;
        if (b <= a) continue;
        for (k = a; k <= b; k++) {
          if (pts[k].h > maxH) maxH = pts[k].h;
          if (pts[k].base - pts[k].h < topMin) topMin = pts[k].base - pts[k].h;
          var bb = pts[k].fb === undefined ? pts[k].base : pts[k].fb;
          if (bb > baseMax) baseMax = bb;
        }
        /* 不透明度规则与 GLSL 版同规则、按段近似：GLSL 逐片元取局部厚度，这里取整段非零部分的最大厚度 maxH
         * （cov＝smoothstep(0, 0.65, 厚度) 盖住极薄的雪；薄层 alpha＝mix(thinAlpha, 0.985, smoothstep(0, 2.5, 厚度))），
         * 所以锥形雪脚在 Canvas2D 上比 GPU 略实一点。 */
        var cov = smoothstep(0, 0.65, maxH), fade = Math.min(1, maxH / THIN);
        /* 厚雪主体：整段一个路径填顶部新雪色（不透明），再用叠加带按绝对深度分层（上／下缘逐列跟着各自的顶面走）。
         * 第三轮审查：旧写法每 3 列一个竖向渐变，334 列的雪面一帧要建 79 个渐变、365 次填充；现在一帧 0 个渐变。 */
        ctx.fillStyle = palTop; ctx.globalAlpha = 0.985 * cov;
        var deepStyle = palTop;
        if (maxH > THIN) {
          band(pts, a, b, thick, thinFloor);
          /* 从最深的一档往浅画，每档上缘多画 1px 压进上一档（共用抗锯齿边会漏出一线亮底色，见 39 的 raxSnowPaintFormBands）。 */
          if (maxH > depthFar) {
            deepStyle = raxSnowTierColor(light, tierArr, tierN);
            ctx.fillStyle = deepStyle; ctx.globalAlpha = 0.985 * cov;
            band(pts, a, b, depthToHeight(depthFar - 1), floorH);   /* 压实层饱和深度到雪底 */
          }
          for (var tier = tierN - 1; tier >= 0; tier--) {
            if (tierArr[tier * 4] >= maxH) continue;   /* 整段都不到这一带的深度 */
            if (deepStyle === palTop) deepStyle = raxSnowTierColor(light, tierArr, tier);
            ctx.fillStyle = raxSnowTierColor(light, tierArr, tier); ctx.globalAlpha = 0.985 * cov;
            band(pts, a, b, depthToHeight(tierArr[tier * 4] - 1), depthToHeight(tierArr[tier * 4 + 1]));
          }
          /* 坡向明暗（GLSL 坡向明暗在 Canvas2D 上的等价）：光从左上来，上坡（slope＝dh/dx>0，坡面朝左）受光提到纯白、
             下坡背光压成冰蓝。连续同向的列并成一个连段。SnowFX 5.2 R4（P1-01）：坡向明暗只贴雪面、随距顶深度衰减——目标色取 39 的
             raxSnowFormTargets（GLSL 同式、按各带深度的基色算），沿真实雪面按 46 的 form.fade0／fade1 分带（顶下 6px 内全强、26px 处收没）。
             旧写法把多边形一路画到 pts[].base，每个坡段在立面上是一根贯穿厚雪的竖向色柱（降级到 Canvas2D 后读作一排竖褶）。
             SnowFX 5.2 R4.1（P2-01）：预算规则与 47 共用 39 的 raxSnowFormPlanSegment（空间分区保底顶带、余量按贡献加档、出笔硬上限 110）；
             这里只换坡度来源——节点的原始 slope（47 用 ±slopePx 宽窗中心差分）。 */
          var SHADE = inlineMat ? inlineMat.slopeShade : 1;
          raxSnowFormPlanSegment(ctx, pts, a, b, function (k) { return pts[k].slope || 0; }, 0.985 * cov * SHADE, light, inlineMat, maxH);
        }
        /* 薄层：半透明。SnowFX 5.2 R4：厚雪上这条带落在贴地 1.8–9px 之间，旧写法仍填顶部新雪色（接触带上方一条亮横线）；
           厚雪改填最深处那一档的颜色，与雪体连成一片（与 47 同口径）。 */
        ctx.globalAlpha = (look.thinAlpha + (0.985 - look.thinAlpha) * smoothstep(0, 2.5, maxH)) * cov;
        ctx.fillStyle = maxH > THIN ? deepStyle : palTop;
        band(pts, a, b, thin, contact);
        /* 贴地接触带：三段渐隐（39 的 raxSnowPaintContactBands，与 47 同口径） */
        raxSnowPaintContactBands(function (topH, botH, style, alpha) { ctx.fillStyle = style; ctx.globalAlpha = alpha; band(pts, a, b, topH, botH); },
          contact, contactColor, pal.contactStrength * fade * cov);
        /* 顶缘窄亮边：描边中心压在顶线下方 inset 处，整条落在雪内 */
        var inset = Math.min(0.8, look.edgePx * 0.5);
        ctx.globalAlpha = Math.min(1, look.edgeStrength * look.glow + 0.3) * fade;
        ctx.strokeStyle = pureWhite; ctx.lineWidth = look.edgePx;
        ctx.beginPath();
        for (var r = a; r <= b;) {
          if (pts[r].h < 0.6) { r++; continue; }
          var r0 = r;
          while (r + 1 <= b && pts[r + 1].h >= 0.6) r++;
          if (r > r0) {
            ctx.moveTo(pts[r0].x, pts[r0].base - pts[r0].h + inset);
            for (var t = r0 + 1; t <= r; t++) ctx.lineTo(pts[t].x, pts[t].base - pts[t].h + inset);
          }
          r++;
        }
        ctx.stroke();
      }
    });
  });
  }
  /* SnowFX 5.2 R2 · 表面效果（车辙 → 雪崩 → 雪檐，30／29／28 的 Canvas2D 画法）与前景丘层：都在表面裁剪内、
   * 主体雪面之上，次序与 GPU（42 的 syncSurfaceFx／前景层）相同。 */
  if (snapshot.ruts && snapshot.ruts.length && typeof raxSnowRutsDrawCanvas === "function") raxSnowRutsDrawCanvas(ctx, snapshot.ruts, { light: light });
  if (snapshot.avalanches && snapshot.avalanches.length && typeof raxSnowAvalancheDrawCanvas === "function") raxSnowAvalancheDrawCanvas(ctx, snapshot.avalanches, { light: light });
  if (snapshot.cornices && snapshot.cornices.length && typeof raxSnowCorniceDrawCanvas === "function") raxSnowCorniceDrawCanvas(ctx, snapshot.cornices, { light: light });
  if (typeof raxSnowPaintDuneLayerCanvas === "function") raxSnowPaintDuneLayerCanvas(ctx, snapshot.piles, light, "front");
  ctx.globalAlpha = 1;
  /* SnowFX 5.1（goal 10.5，P0-07）：MPM 结果进入可见画面。SnowFX 5.2 · 连续雪浪：材料点投影成逐列连续轮廓
   * （39 的 raxSnowWaveOutline／raxSnowWavePath，与 GPU 路径 42 的 syncMpm 同一份几何、同一组配色）——
   * 实体带＋松散雪尖带，不再逐点画小方块。几何来自视图的 positions／masses（CPU 与 GPU 回读同格式，
   * 域高读视图自带的 patchHeight，不硬编码 56）；patch 不在（多数帧）时这段零成本。画完回报一次有效提交。 */
  /* 返回值交给调用方（draw）去更新渲染器闭包里的「雪浪在画面上」的时钟——这是包级函数，写不到那个闭包变量；此前在这里
   * 直接赋值，生产工厂是严格模式，补丁激活的第一帧就抛 ReferenceError、整幅雪景按 render_failed 被拆掉（第二轮审查；
   * 旧测试用非严格的 new Function 装载所以没抓到）。
   *   画了实体带 → 那一刻的模拟钟；补丁在但轮廓里没有实体 → −Infinity（程序化雪浪立刻全额顶上）；
   *   补丁不在 → NaN（「保持原值」：上一个补丁刚画过的 0.05s 内程序化雪浪只是淡入，盖住相邻补丁之间的几帧间隔）。 */
  var mpmClock = NaN;
  if (snapshot.patch && snapshot.patch.count > 0 && snapshot.patch.positions) {
    var pv = snapshot.patch;
    /* SnowFX 5.2 R2（P1-01）：Canvas2D 的「提交」就是 fill 本身——画出几何的那一刻回报。回报带贡献点数、有效面积、
     * 外接框与后端可知的裁剪范围（铲车所在承载面的范围），48 做几何级判定、18 做代际级判定；没画出几何不回报。 */
    function mpmClip() {
      var pr = snapshot.plow && snapshot.piles ? snapshot.piles[snapshot.plow.region] : null;
      return pr && Number.isFinite(pr.x0) && Number.isFinite(pr.x1) ? { x0: pr.x0, y0: pr.top, x1: pr.x1, y1: pr.baseY } : null;
    }
    function mpmSend(report, wave) {
      if (!report || typeof raxSnowRenderReportFinish !== "function") return;
      if (wave) {
        var st = raxSnowWaveOutlineStats(wave), ci = wave.contrib, n = Math.min(pv.count | 0, 1024), i;
        if (ci) for (i = 0; i < n; i++) if (ci[i]) raxSnowRenderReportContrib(report, i);
        raxSnowRenderReportGeometry(report, st.solidArea, st.crestArea, st.contours, st.points, st.x0, st.y0, st.x1, st.y1);
      }
      report.submitted = true;
      raxSnowRenderReportFinish(report, mpmClip());
      if (typeof pv.onRendered === "function") pv.onRendered(pv, report);
    }
    if (typeof raxSnowWavePaintCanvas === "function") {
      /* SnowFX 5.2 R2 · 局部二维密度场雪浪（25／26）：等密度轮廓表达同一 x 下的多段雪体（翻卷、悬空雪块、空隙、
       * 破碎雪舌）。几何与 GPU 路径同出一份密度场、同一组等值线（孔洞用 evenodd 填充）。 */
      var densePv = raxSnowWavePaintCanvas(ctx, pv, { light: light, clock: snapshot.clock });
      ctx.globalAlpha = 1;
      mpmClock = densePv && densePv.solid ? (Number.isFinite(snapshot.clock) ? snapshot.clock : 0) : -Infinity;
      if (densePv && densePv.drawn) mpmSend(densePv.report, null);   /* 几何由 26 填好，这里只补「已提交」与裁剪范围 */
    } else {
      if (!RAX_SNOW_WAVE.contrib) RAX_SNOW_WAVE.contrib = new Uint8Array(1024);   /* SnowFX 5.2 R2：逐点标「进入了最终几何」 */
      var wavePv = raxSnowWaveOutline(pv), paintPv = raxSnowWavePaint(wavePv, light), pvDrawn = false, repPv = null;
      if (wavePv.n >= 2) {
        if (wavePv.solid) {
          raxSnowWavePath(ctx, wavePv, 0);
          ctx.fillStyle = paintPv.bodyCss;
          ctx.globalAlpha = paintPv.bodyAlpha;
          ctx.fill();
          ctx.globalAlpha = paintPv.edgeAlpha;
          ctx.strokeStyle = paintPv.edgeCss;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          mpmClock = Number.isFinite(snapshot.clock) ? snapshot.clock : 0;   /* 只有真画出了实体带才算「雪浪在画面上」 */
          pvDrawn = true;
        }
        if (paintPv.hasCrest) {
          raxSnowWavePath(ctx, wavePv, 1);   /* 没有实体时贴着地面起笔：不画空多边形、不描边 */
          ctx.fillStyle = paintPv.crestCss;
          ctx.globalAlpha = paintPv.crestAlpha;
          ctx.fill();
          pvDrawn = true;
        }
      }
      ctx.globalAlpha = 1;
      if (!(mpmClock > -Infinity)) mpmClock = -Infinity;   /* 补丁在、却没画实体：不算雪浪在画面上 */
      /* SnowFX 5.2 R2（P1-01）：只有真画出了几何才回报——旧写法没画出实体时照发，空轮廓的帧被记成有效提交。 */
      if (pvDrawn && typeof raxSnowRenderReportCreate === "function") repPv = raxSnowRenderReportBegin(ZU_SNOW_MPM_REPORT || (ZU_SNOW_MPM_REPORT = raxSnowRenderReportCreate()), pv, "canvas2d");
      if (pvDrawn) mpmSend(repPv, wavePv);
    }
  }
  /* SnowTale layers carry their own alpha; Canvas2D y is top-down so hNorm = 1 - y/height. */
  var layerAlpha = [[0.36, 0.56], [0.65, 0.85], [0.88, 1.0]];
  var snow = ZU_TOKENS.scene["env-snow-crystal"], gold = "rgb(" + RAX_SNOW_POWDER.edge.join(",") + ")";   /* SnowFX 4.1：粉雪光晕取冷白（与 GPU 图集同源），不再用暖金 */
  var crystalWhite = zuThemeMix(snow, pureWhite, 0.82);
  var clock = Number.isFinite(snapshot.clock) ? snapshot.clock : 0;
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  /* W2·A04：绘制批次裁剪（与 GPU 同规则）。闭包里先取好判据，逐片只做两次比较。 */
  var cullSv = cull && cull.snowViewport ? cull.snowViewport : null;
  var cullFlags = cull && cull.occluded ? cull.occluded : null, cullSurfs = cull && cull.surfaces ? cull.surfaces : null;
  var cullAny = false;
  if (cullFlags) for (var cf = 0; cf < cullFlags.length; cf++) if (cullFlags[cf]) { cullAny = true; break; }
  function insideOccluded(x, y) {
    if (!cullAny) return false;
    for (var r = 0; r < cullSurfs.length; r++) {
      if (!cullFlags[r]) continue;
      var s = cullSurfs[r], q = s.rect;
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
  snapshot.flakes.forEach(function (flake, fi) {
    if (detailSkipNear && flake.layer === 2) return;
    if (cullSv) {
      if (flake.x < cullSv.x || flake.x > cullSv.x + cullSv.width || flake.y < cullSv.y || flake.y > cullSv.y + cullSv.height) return;
      if (insideOccluded(flake.x, flake.y)) return;
    } else if (cullFlags) {
      if (!insideOccluded(flake.x, flake.y)) {
        var contained = false;
        for (var cs = 0; cs < cullSurfs.length; cs++) {
          var cqs = cullSurfs[cs], cr = cqs.rect;
          if (flake.x < cr.x || flake.x > cr.x + cr.width) continue;
          if (cqs.raised && flake.x >= cqs.raised.left && flake.x <= cqs.raised.right) {
            var crTop = Math.min(cr.y, cqs.raised.y - 48);
            if (flake.y >= crTop && flake.y <= cqs.raised.y) { contained = true; break; }
            continue;
          }
          if (flake.y >= cr.y && flake.y <= cr.y + cr.height) { contained = true; break; }
        }
        if (!contained) return;
      }
    }
    var viewportHeight = snapshot.viewport && Number.isFinite(snapshot.viewport.height) ? snapshot.viewport.height : 745;
    var hNorm = Math.max(0, Math.min(1, 1 - flake.y / viewportHeight));
    var fade = 0.45 + 0.55 * Math.min(1, hNorm / 0.75);
    /* node.size is the full texture width; the texture is 96 units wide and
     * the six arms reach 0.45*96 = 43.2 units from the centre. */
    var x = flake.x, y = flake.y, size = (flake.visualRadius || flake.radius) * fade;
    var alphaRange = layerAlpha[flake.layer] || layerAlpha[2];
    var alpha = ((alphaRange[0] + alphaRange[1]) / 2) * fade;
    /* SnowFX 4.1 · F2（照片级重绘后）：与 GPU 同一套共享判据——近层虚焦是连续带（直径 ≥14px 起
     * raxSnowBokehAmount>0、22px 完全虚焦，柔度与半径随量连续）、近层快速粉雪／聚合沿速度方向
     * 拖影（长度分两档，39 的 raxSnowStreakTier）。冰晶保留闪烁、不拖不虚。 */
    var diam = Number.isFinite(flake.diameter) && flake.diameter > 0 ? flake.diameter : (flake.visualRadius || flake.radius) * 1.2;
    if (flake.layer === 2) {
      diam = Math.min(26, diam * 1.15);   /* SnowFX 5.0：与 GPU 同款渲染口径极近景（42 的 RAX_FLAKE_NEAR_VIS_BOOST） */
      size = Math.min(13, size * 1.15);   /* 审查渲染路：绘制半径与 diam 同步放大，否则 tr/br 仍按未放大值画 */
    }
    var mv = motion && motion.length > fi * 2 + 1 ? [motion[fi * 2], motion[fi * 2 + 1]] :
      (Number.isFinite(flake.vx) && Number.isFinite(flake.vy) ? [flake.vx, flake.vy] : null);
    var speed = mv ? Math.hypot(mv[0], mv[1]) : 0;
    var bokehAmt = flake.layer === 2 && !flake.sparkle ? raxSnowBokehAmount(diam) : 0;   /* 冰晶不虚焦（与 GPU 同式） */
    var isBokeh = bokehAmt > 0;
    /* SnowFX 5.0（goal 6.5）：中层高速片也吃短档拖影（与 GPU 同阈值 260、同增益 0.6——两后端同一足迹）。 */
    var isStreak = !isBokeh && !flake.sparkle && hasGrad && mv &&
      ((flake.layer === 2 && speed > 170) || (flake.layer === 1 && speed > 260));
    alpha = Math.min(1, alpha * (0.88 + 0.24 * raxSnowFlakeZ(diam)));
    if (isStreak) alpha *= 0.85;
    else if (isBokeh) alpha *= 0.95 - 0.18 * bokehAmt;   /* 虚焦量越大越压能量（goal 6.3，与 GPU 同式） */
    if (counts) {
      if (isBokeh) counts.bokeh++; else if (isStreak) counts.streak++; else counts.normal++;
      /* W4·A04：逐层出画计数（与 GPU 的 stats.far/mid/nearCount 同口径；既有 bokeh/streak/normal 不动）。 */
      var lcKey = flake.layer === 0 ? "far" : flake.layer === 1 ? "mid" : "near";
      counts[lcKey] = (counts[lcKey] || 0) + 1;
    }
    /* 翻滚投影（与 GPU proj/projY 同式）：普通片与虚焦盘共用（审查渲染路：bokeh 分支此前漏投影）；
     * 亮度随受光面积的微调只在普通片分支做——bokeh 的能量已由 bokehAmt 单源压制，不再叠乘。 */
    var rollX = 1, rollY = 1;
    if (flake.layer > 0 && !flake.sparkle && !isStreak) {
      var tph = flake.tumblePhase || 0, tq = Number.isFinite(flake.tumbleQ) ? flake.tumbleQ : 0.56;
      var tc = Math.cos(tph), ts = Math.sin(tph);
      rollX = Math.sqrt(tc * tc + tq * tq * ts * ts);
      rollY = 0.80 + 0.20 * Math.sqrt(ts * ts + tq * tq * tc * tc);
    }
    if (flake.sparkle) {
      /* 实心柔边冰晶（与 GPU 图集同规则，光栅差异允许）：不再画线稿——先一朵冷白粉雪柔光，
       * 再画六枝实心菱形翼＋四枚小枝翼（一个 path 一次 fill），中心实心盘；亮度随 twinkle。 */
      var tw = Number.isFinite(snapshot.clock) ? (0.80 + 0.20 * Math.sin(clock * 3.1 + (flake.phase || 0) * 3)) : 1;   /* SnowFX 5.0：降闪烁幅度与频率（与 GPU 同式） */
      var glowR = size * 0.34;
      if (hasGrad) {
        var gg = ctx.createRadialGradient(x, y, 0, x, y, glowR);
        gg.addColorStop(0, zuThemeRgba(gold, 0.30));
        gg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.globalAlpha = alpha * tw;
        ctx.fillStyle = gg;
        ctx.beginPath(); ctx.arc(x, y, glowR, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.globalAlpha = alpha * 0.30;
        ctx.fillStyle = gold;
        ctx.beginPath(); ctx.arc(x, y, glowR, 0, Math.PI * 2); ctx.fill();
      }
      var armLen = size * 0.45, midAt = size * 0.24, wing = Math.max(0.9, size * 0.075);
      var rot = Number.isFinite(flake.rotation) ? flake.rotation : 0;
      ctx.globalAlpha = Math.min(1, alpha * tw * 0.88);
      ctx.fillStyle = crystalWhite;
      ctx.beginPath();
      for (var armIndex = 0; armIndex < 6; armIndex++) {
        var angle = rot + armIndex * Math.PI / 3, cos = Math.cos(angle), sin = Math.sin(angle);
        var px = -sin, py = cos;
        /* 主枝实心翼：近心 → 中段两侧 → 尖，闭合四边形（一次 fill，无描边）。 */
        ctx.moveTo(x + cos * size * 0.08, y + sin * size * 0.08);
        ctx.lineTo(x + cos * midAt + px * wing, y + sin * midAt + py * wing);
        ctx.lineTo(x + cos * armLen, y + sin * armLen);
        ctx.lineTo(x + cos * midAt - px * wing, y + sin * midAt - py * wing);
        ctx.closePath();
        /* 上下成对小枝翼（20%／33% 处，±60° 附近），同样实心。 */
        var chevrons = [[0.20, 0.11], [0.33, 0.095]];
        for (var chevron = 0; chevron < 2; chevron++) {
          var frac = chevrons[chevron][0], len = chevrons[chevron][1];
          var bx = x + cos * size * frac, by = y + sin * size * frac;
          for (var side = -1; side <= 1; side += 2) {
            var ba = angle + side * (Math.PI / 3.4), bc = Math.cos(ba), bs = Math.sin(ba);
            var bpx = -bs, bpy = bc, bl = size * len;
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + bc * bl * 0.5 + bpx * wing * 0.7, by + bs * bl * 0.5 + bpy * wing * 0.7);
            ctx.lineTo(bx + bc * bl, by + bs * bl);
            ctx.lineTo(bx + bc * bl * 0.5 - bpx * wing * 0.7, by + bs * bl * 0.5 - bpy * wing * 0.7);
            ctx.closePath();
          }
        }
      }
      ctx.fill();
      ctx.globalAlpha = Math.min(1, alpha * tw + 0.22) * 0.9;
      ctx.fillStyle = pureWhite;
      ctx.beginPath(); ctx.arc(x, y, size * 0.054, 0, Math.PI * 2); ctx.fill();   /* 5.2 / 96 */
    } else if (isStreak) {
      /* 拖影：渐变圆盘经 rotate(速度角)＋scaleX 拉伸成长条（与 GPU 实例批同一拉伸语义）；
       * 长度档与 GPU 子帧同分档（≥330px/s 长档）。 */
      /* 长度分式按层对齐 GPU（42:285）：近层长/短档用 raxSnowStreakStretch（tier 0 ×1.35），
       * 中层高速片用独立短档 1+min(0.55,(speed−260)·0.6/380)——审查渲染路：此前中层误走近层公式。 */
      var stretch = flake.layer === 1
        ? 1 + Math.min(0.55, Math.max(0, (speed - 260) * 0.6 / 380))
        : raxSnowStreakStretch(speed) * (raxSnowStreakTier(speed) === 0 ? 1.35 : 1);
      ctx.save();
      ctx.translate(x, y);
      if (ctx.rotate) ctx.rotate(Math.atan2(mv[1], mv[0]));
      if (ctx.scale) ctx.scale(stretch, 1);
      var tr = Math.max(1.8, size * 0.30);
      var tg = ctx.createRadialGradient(0, 0, 0, 0, 0, tr);
      tg.addColorStop(0, zuThemeRgba(pureWhite, 0.95));
      tg.addColorStop(0.4, zuThemeRgba(crystalWhite, 0.55));
      tg.addColorStop(1, zuThemeRgba(gold, 0));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = tg;
      ctx.beginPath(); ctx.arc(0, 0, tr, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 1;
    } else if (isBokeh && hasGrad) {
      /* 极近景虚焦：柔盘＋微亮环，半径与环亮度随虚焦量连续增强（GPU 按 39 的档选子帧）；
       * 投影椭圆与普通片同一套变换原语（审查渲染路补齐）。 */
      var br = Math.max(3, size * (0.30 + 0.16 * bokehAmt));
      var bg = ctx.createRadialGradient(x, y, br * 0.55, x, y, br);
      bg.addColorStop(0, zuThemeRgba(crystalWhite, 0.10 + 0.08 * bokehAmt));
      bg.addColorStop(0.82, zuThemeRgba(crystalWhite, 0.30 + 0.16 * bokehAmt));
      bg.addColorStop(1, zuThemeRgba(crystalWhite, 0));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = bg;
      if (rollX !== 1 || rollY !== 1) {
        ctx.save();
        ctx.translate(x, y);
        if (ctx.scale) ctx.scale(rollX, rollY);
        ctx.beginPath(); ctx.arc(0, 0, br, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath(); ctx.arc(x, y, br, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else {
      /* SnowTale makeFlakeTexture: soft warm-white radial glow fading to 0 at edge.
       * SnowFX 5.0（goal 6.4）：近/中层普通片按翻滚相位画双轴投影椭圆（与 GPU 的 proj/projY 同式）——
       * Canvas2D 不再是恒圆盘；亮度按受光面积（proj）微调，与 GPU tumbleLight 同步。
       * rollX/rollY 已在分支前统一计算（虚焦盘共用）。 */
      if (flake.layer > 0) {
        alpha = Math.min(1, alpha * (0.86 + 0.14 * rollX));
      }
      if (hasGrad) {
        var sr = Math.max(1.8, size * 0.34);
        var sg = ctx.createRadialGradient(x, y, 0, x, y, sr);
        sg.addColorStop(0, zuThemeRgba(pureWhite, 1));
        sg.addColorStop(0.32, zuThemeRgba(crystalWhite, 0.72));
        sg.addColorStop(0.62, zuThemeRgba(gold, 0.18));
        sg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.globalAlpha = alpha * 0.92;
        ctx.fillStyle = sg;
        if (rollX !== 1 || rollY !== 1) {
          /* 翻滚投影椭圆（save/translate/scale，与 streak 分支同一套变换原语）。 */
          ctx.save();
          ctx.translate(x, y);
          if (ctx.scale) ctx.scale(rollX, rollY);
          ctx.beginPath(); ctx.arc(0, 0, sr, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        } else {
          ctx.beginPath(); ctx.arc(x, y, sr, 0, Math.PI * 2); ctx.fill();
        }
      } else {
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = snow;
        ctx.beginPath(); ctx.arc(x, y, Math.max(0.6, size * 0.12), 0, Math.PI * 2); ctx.fill();
      }
    }
  });
  ctx.globalAlpha = 1;
  return mpmClock;
}

function zuThemePaintPlow(ctx, style, dir, waveMass, waveFade, wavePour, waveClock) {
  /* SnowFX 5.2：waveFade＝程序化雪浪的不透明度系数（0–1，缺省 1）。MPM 连续雪浪离开画面后它在 0.05s 内淡入——
   * 补丁尾部轮廓变空、或相邻补丁之间的几帧间隔里，既不空帧也不闪一整块楔形。GPU（42）同口径。 */
  var waveFadeK = Number.isFinite(waveFade) ? Math.max(0, Math.min(1, waveFade)) : 1;
  /* SnowTale makeSnowplow: sprite space x -35..39, y 0..36, nose to +x, y up.
   * dir = -1 mirrors X so the blade leads left while ctx.scale stays positive. */
  var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
  var storm = scene["env-cloud-storm"], moon = scene["env-moon"] || scene["env-fog"] || storm;
  var snow = scene["env-snow-crystal"], glass = scene["env-splash"] || scene["env-frost-line"] || snow;
  var red = colors["c-danger"].fallback, green = colors["c-success"].fallback;
  var palette = style === "christmas" ? { body: red, trim: scene["env-sun"], accent: green, beacon: scene["env-sun"], blade: scene["env-sun-dawn"], edge: scene["env-sun-dusk"] } :
    style === "gingerbread" ? { body: scene["env-sun-dusk"], trim: snow, accent: red, beacon: red, blade: snow, edge: red } :
    style === "ice" ? { body: scene["env-rain"], trim: scene["env-frost"], accent: scene["env-rain"], beacon: snow, blade: scene["env-frost-line"] || scene["env-frost"], edge: scene["env-frost"] } :
    { body: scene["env-sun"], trim: scene["env-sun-dusk"], accent: storm, beacon: colors["c-warning"].fallback, blade: moon, edge: storm };
  var tire = storm, hub = moon;
  var now = Date.now();
  /* SnowFX 5.2 R4.1：程序化卷浪的慢变起伏走模拟钟（waveClock＝snapshot.clock，秒）——与 GPU（42 用 animTime）同源，模拟暂停时两条后端
   * 的浪都停在同一相；铲车在场与驶离残影两处都传，只有设置预览这种没有模拟钟的调用方才回退墙钟。车身的振动与轮转仍用墙钟（既有行为）。 */
  var waveT = Number.isFinite(waveClock) ? waveClock : now / 1000;
  /* engine vibration y +0.8 / -0.8, 0.09s each; wheel turn 0.45s per revolution */
  var bounce = Math.floor(now / 90) % 2 ? 0.8 : -0.8, spin = (now % 450) / 450 * Math.PI * 2;
  var mirror = dir === -1 ? -1 : 1;
  function X(v) { return v * mirror; }
  function Y(v) { return -v + bounce; }
  function fill(color) { ctx.fillStyle = color; ctx.fill(); }
  function roundRect(cx, cy, w, h, r, color) {
    var l = X(cx) - w / 2, t = Y(cy + h / 2), rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) { ctx.roundRect(l, t, w, h, rr); }
    else {
      ctx.moveTo(l + rr, t); ctx.lineTo(l + w - rr, t); ctx.arc(l + w - rr, t + rr, rr, -Math.PI / 2, 0);
      ctx.lineTo(l + w, t + h - rr); ctx.arc(l + w - rr, t + h - rr, rr, 0, Math.PI / 2);
      ctx.lineTo(l + rr, t + h); ctx.arc(l + rr, t + h - rr, rr, Math.PI / 2, Math.PI);
      ctx.lineTo(l, t + rr); ctx.arc(l + rr, t + rr, rr, Math.PI, Math.PI * 1.5); ctx.closePath();
    }
    fill(color);
  }
  var baseA = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1;
  function circle(cx, cy, r, color, alpha) {
    ctx.globalAlpha = (alpha === undefined ? 1 : alpha) * baseA;
    ctx.beginPath(); ctx.arc(X(cx), Y(cy), r, 0, Math.PI * 2); fill(color); ctx.globalAlpha = baseA;
  }
  function quad(cx, cy, x, y) { if (ctx.quadraticCurveTo) ctx.quadraticCurveTo(X(cx), Y(cy), X(x), Y(y)); else ctx.lineTo(X(x), Y(y)); }
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (style === "ice") ctx.strokeStyle = palette.trim, ctx.lineWidth = 3.2;
  else { ctx.lineWidth = 0.8; ctx.strokeStyle = palette.edge; }

  /* Cargo load: gifts on Santa Red, snow mound on the others */
  if (style === "christmas") {
    roundRect(-24, 27, 11, 10, 1.5, green);
    roundRect(-24, 27, 2.5, 10, 0, palette.trim);
    roundRect(-11, 28, 12, 12, 1.5, palette.trim);
    roundRect(-11, 28, 2.5, 12, 0, palette.body);
  } else {
    ctx.beginPath(); ctx.moveTo(X(-32), Y(24)); quad(-18, 31, -4, 24); ctx.closePath(); fill(snow);
  }

  /* Rear bed */
  roundRect(-18, 16, 32, 16, 3.5, palette.body);
  if (style === "gingerbread") {
    [-27, -19, -11].forEach(function (sx) {
      ctx.save(); ctx.translate(X(sx), Y(13)); if (ctx.rotate) ctx.rotate(0.38);
      roundRect(0, 0, 3.5, 9, 1, palette.accent); ctx.restore();
    });
    roundRect(-18, 23, 32, 3, 1.5, palette.trim);
    [-26, -18, -10].forEach(function (cx) { circle(cx, 20, 1.8, cx === -18 ? green : palette.accent); });
  } else if (style === "christmas") {
    roundRect(-18, 16, 32, 3, 1.2, palette.trim);
    ctx.strokeStyle = palette.accent; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.arc(X(-18), Y(16), 4.5, 0, Math.PI * 2); ctx.stroke();
    circle(-18, 20, 1.3, palette.body);
  } else if (style === "ice") {
    roundRect(-18, 16, 32, 3.5, 1.5, palette.trim);
    [-25, -18, -11].forEach(function (sx) { circle(sx, 16, 1.6, snow); });
  } else {
    [-27, -19, -11].forEach(function (sx) {
      ctx.save(); ctx.translate(X(sx), Y(13)); if (ctx.rotate) ctx.rotate(0.38);
      roundRect(0, 0, 3.5, 9, 1, palette.accent); ctx.restore();
    });
  }

  /* Exhaust stack behind cab (aligns with animated puffs) */
  roundRect(-4.5, 29, 3, 12, 1, storm);
  ctx.fillStyle = "rgba(118,128,142,1)"; ctx.fillRect(X(-5.1), Y(34), 1.1, 9);

  /* Cab */
  roundRect(11, 19, 24, 22, 4.5, palette.body);
  roundRect(11, 29.2, 23, 3.5, 1.7, palette.trim);
  roundRect(15, 22, 12, 10, 2, glass);
  ctx.fillStyle = "rgba(255,255,255,0.5)";
  ctx.beginPath(); ctx.moveTo(X(11), Y(26.5)); ctx.lineTo(X(14.5), Y(26.5)); ctx.lineTo(X(10.5), Y(18.5)); ctx.lineTo(X(9.2), Y(18.5)); ctx.closePath(); ctx.fill();
  /* Warm front headlight */
  roundRect(22.5, 13, 3, 5.2, 1.1, storm);
  roundRect(23.5, 13, 1.8, 3.8, 0.8, "#fff4ba");
  /* Soft warm headlight cone */
  ctx.save();
  ctx.globalAlpha = 0.14 * baseA;
  ctx.beginPath(); ctx.moveTo(X(24), Y(14)); ctx.lineTo(X(70), Y(24)); ctx.lineTo(X(70), Y(2)); ctx.lineTo(X(24), Y(11.5)); ctx.closePath(); fill("#ffeeb0");
  ctx.restore();
  /* Animated rear exhaust puffs (denser under heavy load) */
  var puffT0 = (now / 620) % 1;
  var puffN = style === "ice" ? 2 : 3;
  for (var pf = 0; pf < puffN; pf++) {
    var pt = (puffT0 + pf / puffN) % 1;
    var pa = (1 - pt) * (1 - pt) * 0.45;
    if (pa > 0.02) circle(-7.5 - pt * 14, 36 + pt * 13, 1.6 + pt * 3.2, "#eaf1fa", pa);
  }

  /* Roof beacon */
  var phase = (now % 520) / 520;
  circle(12, 33.5, 6.5, palette.beacon, 0.16 + 0.79 * (phase < 0.5 ? phase * 2 : 2 - phase * 2));
  roundRect(12, 32.5, 5.5, 4.2, 1.5, palette.beacon);

  /* Chassis / runners */
  if (style === "ice") {
    ctx.strokeStyle = palette.trim; ctx.lineWidth = 3.2;
    ctx.beginPath(); ctx.moveTo(X(-35), Y(2)); ctx.lineTo(X(24), Y(2)); quad(30, 2, 31, 8); ctx.stroke();
    [-20, 14].forEach(function (sx) { roundRect(sx, 5, 3, 6, 1, palette.trim); });
  } else {
    roundRect(-4, 7, 60, 5, 2, storm);
    [-20, 14].forEach(function (wx) {
      circle(wx, 5.5, 5.5, tire);
      circle(wx, 5.5, 2.3, hub);
      ctx.save(); ctx.translate(X(wx), Y(5.5)); if (ctx.rotate) ctx.rotate(-spin);
      roundRect(0, 0, 3.5, 1, 0, tire); ctx.restore();
    });
  }

  /* Front plow arm, hydraulic cylinder & deep concave C-scoop bucket (mirrors GPU 40-scene-assets.js) */
  roundRect(24.4, 6.6, 8.8, 3.2, 1.2, storm);
  ctx.strokeStyle = storm; ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(X(22.5), Y(14.8)); ctx.lineTo(X(26.2), Y(16.2)); ctx.stroke();
  ctx.strokeStyle = "#dae4f0"; ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.moveTo(X(25.6), Y(16.0)); ctx.lineTo(X(29.8), Y(17.5)); ctx.stroke();
  /* Dark recessed interior cavity for 3D depth */
  ctx.beginPath(); ctx.moveTo(X(33.4), Y(20.5)); ctx.lineTo(X(38.8), Y(1.6)); ctx.lineTo(X(31.2), Y(3.2)); quad(28.4, 12.0, 31.6, 18.8); ctx.closePath();
  fill("rgba(38,52,70,0.68)");
  /* Concave C-scoop steel shell */
  ctx.beginPath(); ctx.moveTo(X(29.8), Y(21.2)); quad(25.2, 12.2, 28.2, 2.6); ctx.lineTo(X(30.5), Y(0.6)); ctx.lineTo(X(39.4), Y(0.6));
  ctx.lineTo(X(39.4), Y(2.4)); ctx.lineTo(X(31.2), Y(3.2)); quad(28.4, 12.0, 31.6, 18.8); ctx.lineTo(X(33.8), Y(20.8)); ctx.closePath();
  fill(palette.blade); ctx.strokeStyle = palette.edge; ctx.lineWidth = 0.85; ctx.stroke();
  /* Wear bar + top hazard lip */
  ctx.beginPath(); ctx.moveTo(X(32.8), Y(0.5)); ctx.lineTo(X(39.6), Y(0.5)); ctx.lineTo(X(38.9), Y(2.5)); ctx.lineTo(X(32.2), Y(2.5)); ctx.closePath(); fill("#e2ecf6");
  ctx.beginPath(); ctx.moveTo(X(29.6), Y(21.2)); ctx.lineTo(X(33.9), Y(20.8)); ctx.lineTo(X(33.2), Y(18.1)); ctx.lineTo(X(28.9), Y(18.5)); ctx.closePath(); fill(palette.trim);
  /* Packed snow inside the concave C-scoop + compact curling wave (keeps mqqlz core path for handoff tests). */
  var wm = Number.isFinite(waveMass) ? waveMass : 0;
  if (wm > 0.6 && waveFadeK > 0.01) {
    /* SnowFX 5.2 R2 复核：卷浪（39 的 raxSnowPlowWaveShape／raxSnowPlowWaveDraw）——与 GPU（42）同一份几何、同一组颜色。
     * SnowFX 5.2 R4.1：第三参是动画钟（秒）——轮廓随时间慢摆，与 GPU 同口径。 */
    var waveAdapter = {
      begin: function () { ctx.beginPath(); },
      mv: function (u, h) { ctx.moveTo(X(u), Y(h)); }, l: function (u, h) { ctx.lineTo(X(u), Y(h)); },
      q: function (cu, ch, u, h) { quad(cu, ch, u, h); },
      close: function () { ctx.closePath(); },
      fill: function (k, alpha) { ctx.globalAlpha = alpha * baseA; fill(RAX_SNOW_PLOW_WAVE_LOOK[k + "Css"]); },
      stroke: function (k, alpha, width) { ctx.globalAlpha = alpha * baseA; ctx.strokeStyle = RAX_SNOW_PLOW_WAVE_LOOK[k + "Css"]; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke(); },
      dot: function (u, h, r, k, alpha) { ctx.globalAlpha = alpha * baseA; ctx.beginPath(); ctx.arc(X(u), Y(h), r, 0, Math.PI * 2); fill(RAX_SNOW_PLOW_WAVE_LOOK[k + "Css"]); }
    };
    raxSnowPlowWaveDraw(waveAdapter, raxSnowPlowWaveShape(wm, wavePour, waveT), waveFadeK);
    ctx.globalAlpha = baseA;
  }
  ctx.restore();
}

/* One owned, clipped Canvas2D surface; no work is scheduled before mount. */
function zuThemeCreateRenderer(opts) {
  /* SnowFX 4.1 · F5：共享风场与模拟钟（围巾摆动相位与 GPU 一致）；没有接口的旧夹具回退到本地时钟。
   * W4·A04 r3：守卫落到实现——42-scene 的共享件缺席时（分片式夹具不载 42-scene）绝不能裸引用抛
   * ReferenceError（rich 档 drawSurfaceAccents/drawForeground 每帧都取钟，抛出会被 fault 升级成
   * render_failed 整组拆挂）。回退值与 42 的缺接口分支同形：wind→null（消费端已容忍），钟→animationTime。 */
  function snowWind() { return typeof raxSnowSimWind === "function" ? raxSnowSimWind(opts.simulation) : null; }
  function snowClock() { return typeof raxSnowSimClock === "function" ? raxSnowSimClock(opts.simulation, animationTime) : animationTime; }
  /* W4·A04（IF-v2 §G）：snowDetail 渲染档（解析集中在 39；legacy＝现行表现）。 */
  var detailLevel = typeof raxSnowDetailLevel === "function" ? raxSnowDetailLevel(opts.snowDetail) : "legacy";
  var detailRich = detailLevel === "rich", detailSimple = detailLevel === "simple";
  var fgState = null, fgAccents = [];
  var res = opts.res || null;
  var canvas = null, ctx = null, host = null, frame = null, epoch = 0, lastTime = null, lastDraw = null;
  var disposed = false, active = false, longFrames = 0, bindings = [], animationTime = 0, contactBuf = [];
  var flakeTrack = {}, lastVelAt = null;   /* F2：雪花实际速度估计的复用状态（与 GPU 同一共享函数） */
  var plowFace = { dir: NaN, region: -1 };   /* SnowFX 5.0：铲车视觉朝向的跨帧平滑（GPU 同款） */
  var mpmFreshClock = -1e9;   /* SnowFX 5.2：最近一次把 MPM 连续雪浪画上画面的模拟钟（drawPlow 据此收起程序化楔形） */
  var drawnFrames = 0, particles = 0, objects = 0, backingPixels = 0, regions = 0;
  var wakes = opts.wakes || null, wakesBackends = opts.wakesBackends || null;   /* IF-R2.0 §4a：实计出口 */
  /* W5-A04 真机回修：static 档（policy mode=static）的 Canvas2D 同款 wants-frames 门——零自主动画帧。
   * 复用「不活动＝只在失效时 draw() 一帧」的既有形态（reduceMotion/eco 同路径）：进入 static 停排循环
   * （画面保持最后一帧），恢复时重置时间基线再排（不追帧）；失效重绘（updateHost／redraw／
   * setAppearance 的 !active→draw）由既有代码天然生效，不新增绘制路径、不新增常驻定时器。 */
  var policyStatic = false, staticGateOff = null;
  var failedModules = Object.create(null);
  function paintModule(name, paint, snapshot, light) {
    if (failedModules[name]) return;
    ctx.save();
    try { paint(snapshot, light); }
    catch (error) { failedModules[name] = true; }
    finally { ctx.restore(); }
  }
  function validHost(value) {
    if (!value || value.visible !== true || value.focused !== true || !value.viewport ||
        !Number.isFinite(value.viewport.width) || !Number.isFinite(value.viewport.height) ||
        value.viewport.width <= 0 || value.viewport.height <= 0 || value.viewport.width > 1000000 || value.viewport.height > 1000000 ||
        !Array.isArray(value.surfaces) || !value.surfaces.length || value.surfaces.length > 16 ||
        (value.appearance !== "light" && value.appearance !== "dark")) return false;
    /* 复审：滚动后的承载面允许部分越出视口（timeline 横滚、输入框滚动），只要与视口相交
     * 即为合法承载——完全出界的面不产生可见绘制（ctx clip 兜底）。物理坐标仍由快照原样
     * 传给物理层，渲染端不做裁剪改写。 */
    return value.surfaces.every(function (surface) {
      var r = surface && surface.rect;
      return !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) &&
        r.width > 0 && r.height > 0 &&
        r.x < value.viewport.width && r.x + r.width > 0 &&
        r.y < value.viewport.height && r.y + r.height > 0;
    });
  }
  function visible() {
    try { return !!opts.document && opts.document.visibilityState === "visible"; }
    catch (e) { return false; }
  }
  function clearFrame() {
    if (frame === null) return;
    try { opts.window.cancelAnimationFrame(frame); } catch (e) { }
    frame = null;
    if (res) res.add("tickers", -1);
  }
  function park() {
    active = false; epoch++; lastTime = null; lastDraw = null;
    clearFrame();
    try { opts.simulation.park(); } catch (e) { }
  }
  /* W5-A04 真机回修：门回调（模拟 linkTick 翻转 / policyChanged 唤醒时通知）。进入 static 停排；
   * 恢复 auto/eco 档在可见且仍在役时重启循环——lastTime/lastDraw 清空＝时间基线重置，无补帧。
   * 不调 simulation.park（那是 covered 语义，会把模拟挂起；static 只是渲染停帧，模拟侧由
   * staticHold 自己冻结）。 */
  function applyPolicyStatic(next) {
    if (disposed || policyStatic === (next === true)) return;
    policyStatic = next === true;
    if (policyStatic) {
      if (active) { active = false; epoch++; clearFrame(); }
      return;
    }
    if (disposed || !canvas || !host || active) return;
    if (!visible() || typeof opts.isCurrent !== "function" || opts.isCurrent() !== true) return;
    lastTime = null; lastDraw = null;
    active = true; var ticket = ++epoch; schedule(ticket);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (staticGateOff !== null) { try { staticGateOff(); } catch (e) { } staticGateOff = null; }
    policyStatic = false;
    park();
    while (bindings.length) {
      var binding = bindings.pop();
      try { binding[0].removeEventListener(binding[1], binding[2]); } catch (e) { }
      if (res) res.add("listeners", -1);
    }
    if (canvas) {
      try { canvas.remove(); } catch (e) { }
      if (res) res.add("canvases", -1);
    }
    canvas = null; ctx = null; host = null;
  }
  function draw() {
    if (wakes) wakes.draw++;   /* 实计：这次调用就是一次真实绘制（Canvas2D 后端分账） */
    if (wakesBackends) wakesBackends.canvas++;
    var snapshot = opts.simulation.drawSnapshot ? opts.simulation.drawSnapshot() : opts.simulation.snapshot(), light = host.appearance === "light";
    var w = host.viewport.width, h = host.viewport.height;
    var pureWhite = zuThemeBrighten(ZU_TOKENS.scene["env-snow-crystal"], 0.92);
    var hasGrad = typeof ctx.createRadialGradient === "function";
    /* F2：每帧一次的实际速度估计（相邻帧位移）。now 不动／倒退时退回 1/60。 */
    var tNow = opts.now();
    var dtF = lastVelAt === null || !(tNow > lastVelAt) ? 1 / 60 : Math.max(1 / 240, Math.min(0.1, (tNow - lastVelAt) / 1000));
    lastVelAt = tNow;
    var motion = raxSnowFlakeMotion(flakeTrack, snapshot.flakes, dtF);
    function paintSnowball(bx, by, br, brot) {
      if (hasGrad) {
        var g = ctx.createRadialGradient(bx - br * 0.24, by - br * 0.28, 0, bx, by, br * 1.1);
        g.addColorStop(0, pureWhite);
        g.addColorStop(0.55, ZU_TOKENS.scene["env-snow-crystal"]);
        g.addColorStop(1, zuThemeMix(ZU_TOKENS.scene["env-snow-ground"], ZU_TOKENS.scene["env-rain"], 0.45));
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = ZU_TOKENS.scene["env-snow-crystal"];
      }
      ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
      if (hasGrad && br >= 5) {
        ctx.save(); ctx.translate(bx, by); ctx.rotate(brot || 0);
        ctx.fillStyle = zuThemeMix(ZU_TOKENS.scene["env-snow-ground"], ZU_TOKENS.scene["env-rain"], 0.55);
        for (var sp = 0; sp < 7; sp++) {
          var sa = sp * 2.399, sr = br * (0.25 + (sp % 3) * 0.22);
          ctx.globalAlpha = 0.28 + (sp % 2) * 0.14;
          ctx.beginPath(); ctx.arc(Math.cos(sa) * sr, Math.sin(sa) * sr, Math.max(0.7, br * 0.075), 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore(); ctx.globalAlpha = 1;
      }
    }
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.save(); ctx.beginPath();
    host.surfaces.forEach(function (surface) {
      var r = surface.rect, step = surface.raised;
      if (!step) { ctx.rect(r.x, r.y, r.width, r.height); return; }
      var left = Math.max(r.x, Math.min(r.x + r.width, step.left)), right = Math.min(r.x + r.width, Math.max(r.x, step.right));
      ctx.rect(r.x, r.y, left - r.x, r.height);
      var raisedTop = Math.min(r.y, step.y - 48);
      ctx.rect(left, raisedTop, right - left, Math.max(0, step.y - raisedTop));
      ctx.rect(right, r.y, r.x + r.width - right, r.height);
    });
    ctx.clip();
    /* W2·A04：绘制批次裁剪上下文（GPU 的 syncFlakes 同一规则——视口外与被完全遮挡承载面上的飞屑不进批次，
     * 计数保留）。39 不在装载集（旧夹具）时 occluded 为 null：sv 边界照裁，遮挡与包含判定自动跳过。 */
    var cullCtx = null;
    if (host.surfaces && host.surfaces.length) {
      cullCtx = { snowViewport: host.snowViewport || null, surfaces: host.surfaces,
        occluded: typeof raxSnowSurfaceOcclusion === "function" ? raxSnowSurfaceOcclusion(host.surfaces) : null };
    }
    drawCounts = { bokeh: 0, streak: 0, normal: 0, far: 0, mid: 0, near: 0 };
    var paintedMpm = zuThemePaintSnow(ctx, snapshot, light, motion, drawCounts, cullCtx, detailLevel);   /* 画了连续雪浪＝那一刻的模拟钟；空轮廓＝−Infinity；无补丁＝NaN（保持） */
    if (!Number.isNaN(paintedMpm)) mpmFreshClock = paintedMpm;
    drawSurfaceAccents(snapshot, light);   /* W4·A04（rich）：雪面顶层点缀（legacy/simple 短路零开销） */
    if (snapshot.glints && snapshot.glints.length) paintModule("glints", drawGlints, snapshot, light);
    drawForeground(snapshot, dtF);   /* W4·A04（rich）：前景层（第四层）——落点仍在表面裁剪内 */
    ctx.restore();   /* 解除表面裁剪：以下所有前景角色允许完整伸出表面（雪人礼帽、伙伴头顶、鹿角、树尖、雪橇），不被齐头截断或胶囊挖洞 */
    drawContacts(snapshot, light);
    snapshot.balls.forEach(function (ball) { paintSnowball(ball.x, ball.y, ball.radius, ball.rotation); });
    if (snapshot.gifts && snapshot.gifts.length) paintModule("gifts", drawGifts, snapshot, light);
    if (snapshot.ladders && snapshot.ladders.length) paintModule("ladders", drawLadders, snapshot, light);
    if (snapshot.buddies && snapshot.buddies.length) paintModule("buddies", drawBuddies, snapshot, light);
    if (snapshot.cannons && snapshot.cannons.length) paintModule("cannons", drawCannons, snapshot, light);
    if (snapshot.parachutes && snapshot.parachutes.length) paintModule("parachutes", drawParachutes, snapshot, light);
    if (snapshot.clumps && snapshot.clumps.length) paintModule("clumps", drawClumps, snapshot, light);
    if (snapshot.sparkles && snapshot.sparkles.length) paintModule("sparkles", drawSparkles, snapshot, light);
    if (snapshot.bursts && snapshot.bursts.length) paintModule("bursts", drawBursts, snapshot, light);
    if (snapshot.prizes && snapshot.prizes.length) paintModule("prizes", drawPrizes, snapshot, light);
    if (snapshot.auroras && snapshot.auroras.length) paintModule("auroras", drawAuroras, snapshot, light);
    if (snapshot.meteors && snapshot.meteors.length) paintModule("meteors", drawMeteors, snapshot, light);
    if ((snapshot.icicles && snapshot.icicles.length) || (snapshot.lamps && snapshot.lamps.length) || snapshot.campfire) paintModule("decor", drawDecor, snapshot, light);
    if (snapshot.trees && snapshot.trees.length) paintModule("trees", drawTrees, snapshot, light);
    if (snapshot.sleigh) paintModule("sleigh", drawSleigh, snapshot, light);
    if (snapshot.plow || snapshot.plowExit) paintModule("plow", drawPlow, snapshot, light);
    snapshot.snowmen.forEach(function (man) {
      ctx.save();
      /* W4·A04（rich）：与 GPU 同一份闲置小动作相位（39 共享件）；wobble 期间不叠加。 */
      var manIdle = detailRich && man.wobbleT <= 0 && typeof raxSnowManIdle === "function" ? raxSnowManIdle(snowClock(), man.id) : null;
      var radii = man.masses.map(function (mass) { return Math.sqrt(mass / (Math.PI * 0.7)); });
      if (man.wobbleT > 0) {
        ctx.translate(man.x, man.bottomY + radii[0]);
        ctx.rotate(Math.sin(man.wobbleT * 24) * 0.1 * (man.wobbleT / 0.45));
        ctx.translate(-man.x, -(man.bottomY + radii[0]));
      }
      var ys = [], y = man.bottomY, previous = 0;
      radii.forEach(function (radius, index) {
        if (index) y -= previous + radius * 0.82;
        ys.push(y); previous = radius;
      });
      /* Base, body, head 3D balls with 18% SnowTale overlap */
      radii.forEach(function (radius, index) { paintSnowball(man.x, ys[index], radius, index * 1.1); });
      var dark = ZU_TOKENS.scene["env-cloud-storm"];
      var wood = zuThemeMix(ZU_TOKENS.scene["env-sun-dusk"], dark, 0.55);
      var red = ZU_TOKENS.color["c-danger"].fallback;
      if (radii.length >= 2) {
        var B = radii[1], by = ys[1];
        /* Forked wooden stick arms（W4·A04：挥手窗内右臂绕肩旋转，与 GPU 同式同相位） */
        ctx.strokeStyle = wood; ctx.lineWidth = Math.max(1.2, B * 0.09); ctx.lineCap = "round";
        [-1, 1].forEach(function (sx) {
          var shX = man.x + sx * B * 0.85, shY = by - B * 0.15, tipX = man.x + sx * B * 1.75, tipY = by - B * 0.65;
          var fkX = man.x + sx * B * 1.4, fkY = by - B * 0.45, fk2X = man.x + sx * B * 1.55, fk2Y = by - B * 0.85;
          if (manIdle && sx === 1) {
            /* 波峰相位 → 绕肩的相对转角（与 GPU 同式；wave=0 时恒等） */
            var ang = -RAX_SNOW_MAN_WAVE_AMP * (0.6 * manIdle.wave + 0.4 * manIdle.waveSwing);
            var ca = Math.cos(ang), sa = Math.sin(ang);
            var rt = function (px, py) { var dx = px - shX, dy = py - shY; return [shX + dx * ca - dy * sa, shY + dx * sa + dy * ca]; };
            var t2 = rt(tipX, tipY), f2 = rt(fkX, fkY), f3 = rt(fk2X, fk2Y);
            tipX = t2[0]; tipY = t2[1]; fkX = f2[0]; fkY = f2[1]; fk2X = f3[0]; fk2Y = f3[1];
          }
          ctx.beginPath(); ctx.moveTo(shX, shY); ctx.lineTo(tipX, tipY);
          ctx.moveTo(fkX, fkY); ctx.lineTo(fk2X, fk2Y); ctx.stroke();
        });
        /* 3 coal buttons */
        ctx.fillStyle = dark;
        for (var btn = 0; btn < 3; btn++) {
          ctx.beginPath(); ctx.arc(man.x, by - B * (0.35 - 0.33 * btn), Math.max(0.8, B * 0.07), 0, Math.PI * 2); ctx.fill();
        }
      }
      var R = radii[radii.length - 1], hy = ys[ys.length - 1];
      /* Red scarf + tilted hanging tail */
      ctx.fillStyle = red;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3), R * 0.12);
      else ctx.rect(man.x - R * 0.85, hy + R * 0.68, R * 1.7, Math.max(1.5, R * 0.3));
      ctx.fill();
      /* SnowFX 4.1 · F5：围巾尾随共享风场摆动（与 GPU 同式，见 39 的 raxSnowScarfSwing）。 */
      var swing = raxSnowScarfSwing(snowWind(), snowClock(), man.id);
      var scarfLift = manIdle ? manIdle.scarf * RAX_SNOW_MAN_SCARF_LIFT : 0;
      ctx.save(); ctx.translate(man.x + R * (0.44 - scarfLift * 0.4) + swing, hy + R * 0.9); if (ctx.rotate) ctx.rotate(-0.15 + swing * 0.04);
      ctx.fillStyle = red;
      ctx.fillRect(-R * 0.14, 0, Math.max(1.2, R * 0.28), Math.max(2, R * (0.72 - scarfLift)));
      ctx.restore();
      /* Coal eyes (occasional cute blink) + 5-dot smile + rosy cheeks near warmth */
      var blinkP = (animationTime + (man.id || 0) * 1.9) % 5.8;
      if (blinkP > 5.64) {
        ctx.strokeStyle = dark; ctx.lineWidth = Math.max(1.0, R * 0.08); ctx.lineCap = "round";
        for (var bEye = -1; bEye <= 1; bEye += 2) {
          ctx.beginPath(); ctx.moveTo(man.x + bEye * R * 0.42, hy - R * 0.22); ctx.lineTo(man.x + bEye * R * 0.18, hy - R * 0.22); ctx.stroke();
        }
      } else {
        ctx.fillStyle = dark;
        for (var eye = -1; eye <= 1; eye += 2) {
          ctx.beginPath(); ctx.arc(man.x + eye * R * 0.3, hy - R * 0.22, Math.max(0.9, R * 0.09), 0, Math.PI * 2); ctx.fill();
        }
      }
      var smWarm = false, smLamps = snapshot.lamps || [];
      for (var sli = 0; sli < smLamps.length; sli++) if (Math.abs(smLamps[sli].x - man.x) < 48 && Math.abs(smLamps[sli].y - man.bottomY) < 34) { smWarm = true; break; }
      if (!smWarm && snapshot.campfire && snapshot.campfire.lit && Math.abs(snapshot.campfire.x - man.x) < 58 && Math.abs(snapshot.campfire.y - man.bottomY) < 34) smWarm = true;
      if (smWarm) {
        ctx.save(); ctx.globalAlpha = 0.34; ctx.fillStyle = "#ff8b94";
        ctx.beginPath(); ctx.arc(man.x - R * 0.48, hy + R * 0.04, Math.max(1.0, R * 0.13), 0, Math.PI * 2);
        ctx.arc(man.x + R * 0.48, hy + R * 0.04, Math.max(1.0, R * 0.13), 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
      for (var sm = 0; sm < 5; sm++) {
        var sa = Math.PI * (0.2 + 0.15 * sm);
        ctx.beginPath(); ctx.arc(man.x + Math.cos(sa) * R * 0.42, hy + Math.sin(sa) * R * 0.42 + R * 0.05, Math.max(0.65, R * 0.05), 0, Math.PI * 2); ctx.fill();
      }
      /* Carrot nose */
      ctx.fillStyle = ZU_TOKENS.scene["env-heat"] || ZU_TOKENS.scene["env-sun-dusk"];
      ctx.beginPath(); ctx.moveTo(man.x + R * 0.02, hy - R * 0.06); ctx.lineTo(man.x + R * 0.78, hy + R * 0.04);
      ctx.lineTo(man.x + R * 0.02, hy + R * 0.12); ctx.closePath(); ctx.fill();
      /* Top hat: brim, crown, red ribbon band */
      ctx.fillStyle = dark;
      var brimH = Math.max(2.2, R * 0.22), crownH = R * 0.85, bandH = Math.max(1.6, R * 0.18);
      ctx.fillRect(man.x - R * 0.775, hy - R * 0.88 - brimH / 2, R * 1.55, brimH);
      ctx.fillRect(man.x - R * 0.5, hy - R * 1.32 - crownH / 2, R * 1.0, crownH);
      ctx.fillStyle = red;
      ctx.fillRect(man.x - R * 0.51, hy - R * 1.03 - bandH / 2, R * 1.02, bandH);
      ctx.restore();
    });
    drawFog(snapshot);
    drawnFrames++;
    if (drawnFrames === 1 && typeof opts.onFirstFrame === "function") { try { opts.onFirstFrame(); } catch (e) { } }
    particles = snapshot.flakes.length + (snapshot.meteors || []).length;
    objects = snapshot.balls.length + snapshot.snowmen.length + (snapshot.trees || []).length + (snapshot.gifts || []).length +
      (snapshot.plow ? 1 : 0) + (snapshot.sleigh ? 1 : 0);
    backingPixels = canvas.width * canvas.height; regions = host.surfaces.length;
  }
  /* 接触阴影（SnowFX v2 · S5）：与 GPU 同一份落点清单（39-snow-display），整帧共用一张按主题烘好的小画布；
   * 压在雪面上、所有前景角色之下。 */
  function drawContacts(snapshot, light) {
    if (typeof ctx.drawImage !== "function" || !opts.document || typeof opts.document.createElement !== "function") return;
    var look = RAX_SNOW_CONTACT_LOOK[light ? "light" : "dark"];
    raxSnowContactList(snapshot, host, contactBuf);
    if (typeof raxSnowFootprintList === "function") raxSnowFootprintList(snapshot, contactBuf);   /* F11 脚印：与 GPU 同一清单 */
    if (!contactBuf.length) return;
    var sprite;
    try { sprite = raxSnowShadowCanvas(opts.document, light ? "light" : "dark"); } catch (e) { return; }
    if (!sprite) return;
    for (var i = 0; i < contactBuf.length; i++) {
      var c = contactBuf[i];
      ctx.globalAlpha = look.alpha * c[4];
      ctx.drawImage(sprite, c[0] - c[2], c[1] - c[3], c[2] * 2, c[3] * 2);
    }
    ctx.globalAlpha = 1;
  }

  /* ── W4·A04（rich 档）：雪面点缀与前景层（与 GPU 同一份 39 共享件，同一假时钟相位一致） ── */
  var drawCounts = null, fgCounts = 0;
  function drawSurfaceAccents(snapshot, light) {
    if (!detailRich || host.reduceMotion || opts.quality === "eco" || !snapshot || !snapshot.piles) return;
    var clock = snowClock(), cold = light ? "#8fb3d4" : "#d1f0ff", fluff = light ? "#a9c2dc" : "#f6fafe";
    var hasGrad = typeof ctx.createRadialGradient === "function", readZ = host.readingZones || [];
    for (var p = 0; p < snapshot.piles.length; p++) {
      var list = typeof raxSnowSurfaceAccents === "function" ? raxSnowSurfaceAccents(snapshot.piles[p], fgAccents) : null;
      if (!list) continue;
      for (var i = 0; i < list.length; i++) {
        var a = list[i], fade = 1;
        for (var z = 0; z < readZ.length; z++) {
          var q = readZ[z];
          if (a.x >= q.x - 16 && a.x <= q.x + (q.width || 0) + 16 && a.y >= q.y - 16 && a.y <= q.y + (q.height || 0) + 16) { fade = 0.4; break; }
        }
        if (a.kind === "glint") {
          var tw = Math.max(0, Math.sin(clock * 0.9 + a.ph));
          if (tw <= 0.25) continue;
          ctx.globalAlpha = a.a * tw * fade; ctx.fillStyle = cold;
          ctx.beginPath(); ctx.arc(a.x, a.y, 1.2 + tw * 0.7, 0, Math.PI * 2); ctx.fill();
        } else {
          ctx.globalAlpha = a.a * (0.7 + 0.3 * Math.sin(clock * 0.5 + a.ph)) * fade; ctx.fillStyle = fluff;
          ctx.beginPath(); ctx.arc(a.x, a.y, 2.2, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;
  }
  function drawForeground(snapshot, dt) {
    fgCounts = 0;
    if (!detailRich || host.reduceMotion || opts.quality === "eco") return;
    if (!fgState) fgState = typeof raxSnowForegroundCreate === "function" ? raxSnowForegroundCreate() : null;
    if (!fgState) return;
    var wNow = snowWind(), lights = [], tops = [];
    var lamps = snapshot.lamps || [];
    for (var li = 0; li < lamps.length; li++) lights.push({ x: lamps[li].x, y: lamps[li].y - 46, r: 46 });
    if (snapshot.campfire && snapshot.campfire.lit) lights.push({ x: snapshot.campfire.x, y: snapshot.campfire.y - 22, r: 58 });
    var piles = snapshot.piles || [];
    function pileTopAt(pl) {   /* 与 GPU（42）同一口径：baseProfile−heights，越界夹端点列 */
      return function (x) {
        var n = pl.heights.length, t = (x - pl.x0) / (pl.binWidth || 4), i = Math.max(0, Math.min(n - 1, Math.floor(t)));
        return (pl.baseProfile && Number.isFinite(pl.baseProfile[i]) ? pl.baseProfile[i] : pl.baseY) - pl.heights[i];
      };
    }
    for (var pi = 0; pi < piles.length; pi++) {
      var pl = piles[pi];
      if (pl && Number.isFinite(pl.x0) && Number.isFinite(pl.x1) && pl.heights && pl.heights.length) {
        tops.push({ x0: pl.x0, x1: pl.x1, topAt: pileTopAt(pl) });
      }
    }
    var env = { width: host.viewport.width, height: host.viewport.height, wind: wNow && Number.isFinite(wNow.x) ? wNow.x : 0,
      tops: tops, hard: [], reading: host.readingZones || [], lights: lights };
    var flakes = raxSnowForegroundStep(fgState, dt, env), hasGrad = typeof ctx.createRadialGradient === "function";
    fgCounts = flakes.length;
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      if (!(f.alpha > 0.012)) continue;
      var r = f.diam * 1.05;
      if (hasGrad) {
        var g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
        g.addColorStop(0, "rgba(250,252,255," + f.alpha.toFixed(3) + ")");
        g.addColorStop(0.6, "rgba(240,247,255," + (f.alpha * 0.55).toFixed(3) + ")");
        g.addColorStop(1, "rgba(234,243,254,0)");
        ctx.globalAlpha = 1; ctx.fillStyle = g;
      } else { ctx.globalAlpha = f.alpha; ctx.fillStyle = "#fafcff"; }
      ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2); ctx.fill();
      if (f.warm > 0.05 && hasGrad) {
        var wg = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r * 0.6);
        wg.addColorStop(0, "rgba(255,217,160," + Math.min(0.35, f.alpha * f.warm).toFixed(3) + ")");
        wg.addColorStop(1, "rgba(255,217,160,0)");
        ctx.globalAlpha = 1; ctx.fillStyle = wg;
        ctx.beginPath(); ctx.arc(f.x, f.y, r * 0.6, 0, Math.PI * 2); ctx.fill();
      }
    }
    for (var c = 0; c < fgState.crumbs.length; c++) {
      var cr = fgState.crumbs[c];
      ctx.globalAlpha = 0.62; ctx.fillStyle = "#f4f9ff";
      ctx.beginPath(); ctx.arc(cr.x, cr.y, cr.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  /* 呼吸闪烁圣诞彩灯串已按用户要求整体移除（含 Canvas2D 回落路径）。 */

  /* SnowFX 4.1 · F15-a：新装饰（冰棱／路灯／可点灭篝火）。位图与 GPU 同源：绘制函数在 39
   * （raxSnowPaintLampPost／raxSnowPaintIcicleStrip／raxSnowPaintFirePit，逐字镜像 40 的烘焙），
   * 这里按同一裁剪窗画；火光明暗与烟走 39 的共享位姿（时钟取快照的模拟钟，两条后端同相位）。
   * 数量口径与 GPU 的 getStats().decor 一致，经 diagnostics().decor 出去供两后端对拍。 */
  var decorCounts = { lamps: 0, icicles: 0, campfire: 0, visitors: 0 };
  function drawDecor(snapshot) {
    if (typeof ctx.drawImage !== "function" || !opts.document || typeof opts.document.createElement !== "function") return;
    var lampCv = null, iceCv = null, fireCv = null;
    try { lampCv = raxSnowLampCanvas(opts.document); iceCv = raxSnowIcicleCanvas(opts.document); fireCv = raxSnowFireCanvas(opts.document); } catch (e) { return; }
    var hasGrad = typeof ctx.createRadialGradient === "function", gold = ZU_TOKENS.scene["env-sun"], heat = ZU_TOKENS.scene["env-heat-glow"] || gold;
    var buddies = snapshot.buddies || [], visitors = 0;
    if (typeof raxSnowEntityDrawList === "function") {
      var dv = raxSnowEntityDrawList(snapshot);   /* W2·A04：与 drawBuddies 同一份合并清单——hidden 实体不计出镜 */
      if (dv) buddies = dv.list;
    }
    for (var v = 0; v < buddies.length; v++) if (buddies[v].kind === "fox" || buddies[v].kind === "rabbit") visitors++;   /* 出镜访客计数（与 GPU stats.decor.visitors 同口径） */
    var drawn = { lamps: 0, icicles: 0, campfire: 0, visitors: visitors };
    var icicles = snapshot.icicles || [], decorClk = Number.isFinite(snapshot.clock) ? snapshot.clock : animationTime;
    for (var i = 0; i < icicles.length; i++) {
      var ic = icicles[i], needle = RAX_SNOW_ICICLE_NEEDLE_PX[(ic.k || 0) % 3];
      if (!iceCv || !Number.isFinite(ic.x) || !Number.isFinite(ic.y) || !(ic.len > 0)) continue;
      var iLen = Math.max(2, ic.len);
      ctx.drawImage(iceCv, needle - 10, 0, 20, 44, ic.x - 5, ic.y, 10, iLen);   /* 单针裁剪窗（逻辑 ±5px） */
      var gp = ((decorClk * 0.45 + i * 0.37) % 1);
      if (gp < 0.16) {
        ctx.globalAlpha = Math.sin((gp / 0.16) * Math.PI) * 0.85; ctx.fillStyle = "#eef8ff";
        ctx.beginPath(); ctx.arc(ic.x, ic.y + iLen, 1.4, 0, Math.PI * 2); ctx.fill();
      }
      if (iLen >= 12) {
        var dp = ((decorClk * 0.21 + i * 0.43) % 1);
        if (dp < 0.28) {
          var gr = dp / 0.28;
          ctx.globalAlpha = 0.55 + gr * 0.35; ctx.fillStyle = "#dff2ff";
          ctx.beginPath(); ctx.arc(ic.x, ic.y + iLen + gr * 0.8, 0.7 + gr * 0.9, 0, Math.PI * 2); ctx.fill();
        } else if (dp < 0.82) {
          var ft = (dp - 0.28) / 0.54;
          ctx.globalAlpha = (1 - ft * 0.5) * 0.82; ctx.fillStyle = "#dff2ff";
          ctx.beginPath(); ctx.arc(ic.x, ic.y + iLen + ft * ft * 34, 1.2, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      drawn.icicles++;
    }
    var lamps = snapshot.lamps || [];
    for (var l = 0; l < lamps.length; l++) {
      var lamp = lamps[l];
      if (!lampCv || !Number.isFinite(lamp.x) || !Number.isFinite(lamp.y)) continue;
      ctx.drawImage(lampCv, lamp.x - 13, lamp.y - 62, 26, 64);
      if (hasGrad) {
        ctx.save(); ctx.globalCompositeOperation = "lighter";
        var lg = ctx.createRadialGradient(lamp.x, lamp.y - 56, 0, lamp.x, lamp.y - 56, 26);
        lg.addColorStop(0, zuThemeRgba(heat, 0.34)); lg.addColorStop(1, zuThemeRgba(heat, 0));
        ctx.globalAlpha = 0.8; ctx.fillStyle = lg;
        ctx.beginPath(); ctx.arc(lamp.x, lamp.y - 56, 26, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      drawn.lamps++;
    }
    var cf = snapshot.campfire || null;
    if (cf && fireCv && Number.isFinite(cf.x) && Number.isFinite(cf.y)) {
      ctx.drawImage(fireCv, cf.x - 15, cf.y - 16, 30, 18);
      drawn.campfire = 1;
      if (cf.lit) {
        var clock = Number.isFinite(snapshot.clock) ? snapshot.clock : 0;
        var fl = raxSnowFireFlicker(clock);
        if (hasGrad) {
          ctx.save(); ctx.globalCompositeOperation = "lighter";
          var fg = ctx.createRadialGradient(cf.x, cf.y - 10, 0, cf.x, cf.y - 10, 60 * fl);
          fg.addColorStop(0, zuThemeRgba(heat, 0.42)); fg.addColorStop(0.5, zuThemeRgba(gold, 0.16)); fg.addColorStop(1, zuThemeRgba(gold, 0));
          ctx.globalAlpha = 1; ctx.fillStyle = fg;
          ctx.beginPath(); ctx.arc(cf.x, cf.y - 10, 60 * fl, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
        /* Animated flickering flame tongues & rising warm embers (mirrors GPU syncDecorItems) */
        var sway = Math.sin(clock * 7.2) * 1.4, fh = 7.5 + 3.2 * (fl - 0.78) / 0.22;
        ctx.fillStyle = "#ff6a1a"; ctx.globalAlpha = 0.90;
        ctx.beginPath(); ctx.moveTo(cf.x - 5.2, cf.y - 4.2); ctx.quadraticCurveTo(cf.x - 4.4, cf.y - 4.2 - fh * 0.65, cf.x + sway * 0.6, cf.y - 4.2 - fh);
        ctx.quadraticCurveTo(cf.x + 4.4, cf.y - 4.2 - fh * 0.65, cf.x + 5.2, cf.y - 4.2); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#ffb338"; ctx.globalAlpha = 0.94;
        ctx.beginPath(); ctx.moveTo(cf.x - 3.3, cf.y - 4.0); ctx.quadraticCurveTo(cf.x - 2.6, cf.y - 4.0 - fh * 0.50, cf.x + sway, cf.y - 4.0 - fh * 0.78);
        ctx.quadraticCurveTo(cf.x + 2.6, cf.y - 4.0 - fh * 0.50, cf.x + 3.3, cf.y - 4.0); ctx.closePath(); ctx.fill();
        ctx.fillStyle = "#fff0a0"; ctx.globalAlpha = 0.92;
        ctx.beginPath(); ctx.arc(cf.x + sway * 0.35, cf.y - 6.6, 2.2, 0, Math.PI * 2); ctx.fill();
        for (var em = 0; em < 4; em++) {
          var et = ((clock * 0.85 + em * 0.26) % 1);
          ctx.fillStyle = em % 2 ? "#ffd166" : "#ff7b2e"; ctx.globalAlpha = (1 - et) * 0.88;
          ctx.beginPath(); ctx.arc(cf.x + Math.sin(clock * 3.8 + em * 2.1) * (3.5 + et * 4.5), cf.y - 10 - et * 26, 0.95 + (1 - et) * 0.65, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
        for (var s = 0; s < 3; s++) {
          var puff = raxSnowCampfireSmoke(cf, clock, s);
          if (!puff || !(puff.alpha > 0.01)) continue;
          ctx.globalAlpha = puff.alpha; ctx.fillStyle = ZU_TOKENS.scene["env-fog"] || ZU_TOKENS.scene["env-snow-crystal"];
          ctx.beginPath(); ctx.arc(puff.x, puff.y, puff.r, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
    decorCounts = drawn;
  }

  function drawTrees(snapshot) {
    /* SnowTale makeChristmasTree: 83pt tall 3-tier scalloped evergreen with snow caps,
     * 2 base gifts, 6 glowing twinkling ornaments, pulsing 5-point star & up to 9 hung gifts. */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var leaf = scene["env-leaf"], green = colors["c-success"].fallback, red = colors["c-danger"].fallback;
    var gold = scene["env-sun"], dawn = scene["env-sun-dawn"], snow = scene["env-snow-crystal"], dark = scene["env-cloud-storm"];
    var trunkCol = zuThemeMix(scene["env-sun-dusk"], dark, 0.52);
    var tiers = [
      [11, 38, 28, zuThemeMix(green, dark, 0.58)],
      [28, 56, 22, zuThemeMix(green, dark, 0.42)],
      [46, 72, 15, leaf]
    ];
    var ornaments = [
      [-12, 20, red], [6, 23, gold], [16, 17, scene["env-heat"] || gold],
      [-8, 37, gold], [9, 41, red], [0, 56, dawn]
    ];
    var hangSlots = [[-14, 20], [13, 23], [0, 28], [-11, 36], [11, 40], [-6, 48], [7, 52], [-3, 58], [4, 63]];
    var animate = !host.reduceMotion && opts.quality !== "eco", hasGrad = typeof ctx.createRadialGradient === "function";
    var curve = typeof ctx.quadraticCurveTo === "function";
    snapshot.trees.forEach(function (tree) {
      var surface = host.surfaces[tree.region];
      if (!surface || surface.rect.width < 18) return;
      var pose = raxSnowTreePose(tree, surface.rect), sc = pose.sc;
      var sway = snapshot.treeDrop && snapshot.treeDrop.id === tree.id ? Math.sin(snapshot.treeDrop.elapsed * 8) * 0.08 :
        tree.shakeT > 0 ? Math.sin(tree.shakeT * 38) * 0.11 * (tree.shakeT / 0.36) : 0;
      var treeX = pose.x;
      ctx.save();
      ctx.translate(treeX, tree.baseY);
      if (sway && ctx.rotate) ctx.rotate(sway);
      ctx.scale(sc, sc);
      /* Trunk */
      ctx.fillStyle = trunkCol; ctx.fillRect(-5.5, -14, 11, 14);
      /* 3 foliage tiers + curved white snow caps */
      tiers.forEach(function (tier) {
        var bY = tier[0], tY = tier[1], hw = tier[2];
        ctx.fillStyle = tier[3];
        ctx.beginPath(); ctx.moveTo(0, -tY);
        if (curve) {
          ctx.quadraticCurveTo(hw * 0.52, -((bY + tY) * 0.5 - 2), hw, -bY);
          ctx.quadraticCurveTo(hw * 0.45, -(bY - 2), 0, -(bY + 3.5));
          ctx.quadraticCurveTo(-hw * 0.45, -(bY - 2), -hw, -bY);
          ctx.quadraticCurveTo(-hw * 0.52, -((bY + tY) * 0.5 - 2), 0, -tY);
        } else {
          ctx.lineTo(hw, -bY); ctx.lineTo(0, -(bY + 3.5)); ctx.lineTo(-hw, -bY);
        }
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = dark; ctx.globalAlpha = 0.35; ctx.lineWidth = 1; ctx.stroke();
        /* Snow caps along branch edges */
        ctx.globalAlpha = 0.82; ctx.strokeStyle = snow; ctx.lineWidth = 2; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(-hw * 0.82, -(bY + 2.2));
        if (curve) ctx.quadraticCurveTo(-hw * 0.45, -(bY + 1.5), -hw * 0.18, -(bY + 6)); else ctx.lineTo(-hw * 0.18, -(bY + 6));
        ctx.moveTo(hw * 0.2, -(bY + 5.8));
        if (curve) ctx.quadraticCurveTo(hw * 0.5, -(bY + 1.2), hw * 0.8, -(bY + 2)); else ctx.lineTo(hw * 0.8, -(bY + 2));
        ctx.stroke(); ctx.globalAlpha = 1;
      });
      /* 2 static base gift boxes */
      ctx.fillStyle = red; ctx.fillRect(-20.5, -9.5, 11, 9.5);
      ctx.fillStyle = gold; ctx.fillRect(-16.1, -9.5, 2.2, 9.5);
      ctx.fillStyle = zuThemeMix(green, dark, 0.35); ctx.fillRect(9, -8.6, 10, 8.6);
      ctx.fillStyle = gold; ctx.fillRect(12.9, -8.6, 2.2, 8.6);
      /* 6 twinkling ornament bulbs + soft glow */
      ornaments.forEach(function (orn, oi) {
        var period = 1.1 + (oi % 3) * 0.36;
        var wave = animate ? 0.5 + 0.5 * Math.sin(animationTime * Math.PI * 2 / period + (tree.phase || 0) + oi * 0.9) : 0.8;
        var oa = 0.35 + 0.65 * wave;
        if (hasGrad) {
          ctx.save(); ctx.globalCompositeOperation = "lighter";
          var og = ctx.createRadialGradient(orn[0], -orn[1], 0, orn[0], -orn[1], 5.5);
          og.addColorStop(0, zuThemeRgba(orn[2], 0.9)); og.addColorStop(1, zuThemeRgba(orn[2], 0));
          ctx.globalAlpha = oa; ctx.fillStyle = og;
          ctx.beginPath(); ctx.arc(orn[0], -orn[1], 5.5, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
        ctx.globalAlpha = oa; ctx.fillStyle = orn[2];
        ctx.beginPath(); ctx.arc(orn[0], -orn[1], 2.3, 0, Math.PI * 2); ctx.fill();
      });
      ctx.globalAlpha = 1;
      /* Hung mini-gifts placed by buddies */
      if (tree.hungGifts && tree.hungGifts.length) {
        var gcols = [red, green, gold, snow];
        tree.hungGifts.forEach(function (hg, hi) {
          var slot = hangSlots[hi % hangSlots.length], pop = hg.popT > 0 ? 1 + (hg.popT / 0.24) * 0.3 : 1;
          ctx.save(); ctx.translate(slot[0], -slot[1]); ctx.scale(0.54 * pop, 0.54 * pop);
          ctx.fillStyle = gcols[hg.style % 4]; ctx.fillRect(-8, -7, 16, 14);
          ctx.fillStyle = gold; ctx.fillRect(-1.6, -7, 3.2, 14); ctx.fillRect(-8, -1.6, 16, 3.2);
          ctx.restore();
        });
      }
      /* Pulsing 5-point golden star on top */
      var starScale = animate ? 1.04 + 0.1 * Math.sin(animationTime * Math.PI / 0.9 + (tree.phase || 0)) : 1;
      ctx.save(); ctx.translate(0, -76); ctx.scale(starScale, starScale);
      ctx.fillStyle = gold; ctx.strokeStyle = dawn; ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (var sv = 0; sv < 10; sv++) {
        var sa = sv * Math.PI / 5 - Math.PI / 2, sr = sv % 2 === 0 ? 7.2 : 3.2;
        if (sv === 0) ctx.moveTo(Math.cos(sa) * sr, Math.sin(sa) * sr); else ctx.lineTo(Math.cos(sa) * sr, Math.sin(sa) * sr);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
      ctx.restore();
    });
  }
  function drawGifts(snapshot) {
    /* SnowTale makeChristmasGiftBox：4 种尺寸 × 4 套配色；盒身、礼盒盖、波点、十字丝带、蝴蝶结。
     * 参考源坐标 y 向上，这里以礼物中心为原点取负映射；礼盒底边落在 gift.y + 3（原 6×6 占位的底边）。 */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var red = colors["c-danger"].fallback, green = colors["c-success"].fallback, gold = scene["env-sun"];
    var ink = colors["c-text-inverse"].fallback, cream = scene["env-snow-crystal"], glow = scene["env-heat-glow"];
    var sizes = [[18, 16], [21, 15], [16, 19], [20, 18]];
    var themes = [
      { box: [red, 0.82], lid: [red, 1], ribbon: [gold, 1], dot: [cream, 0.75] },
      { box: [green, 0.6], lid: [green, 0.85], ribbon: [red, 1], dot: [glow, 0.75] },
      { box: [gold, 1], lid: [glow, 1], ribbon: [red, 0.88], dot: [cream, 0.75] },
      { box: [cream, 1], lid: [red, 1], ribbon: [green, 0.85], dot: [red, 0.75] }];
    function shape(x, y, w, h, r) {
      var left = x - w / 2, top = -y - h / 2, rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(left, top, w, h, rr);
      else {
        ctx.moveTo(left + rr, top); ctx.arc(left + w - rr, top + rr, rr, -Math.PI / 2, 0);
        ctx.arc(left + w - rr, top + h - rr, rr, 0, Math.PI / 2); ctx.arc(left + rr, top + h - rr, rr, Math.PI / 2, Math.PI);
        ctx.arc(left + rr, top + rr, rr, Math.PI, Math.PI * 1.5); ctx.closePath();
      }
    }
    function paint(fill, alpha, outline) {
      ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill();
      if (outline !== undefined) { ctx.globalAlpha = outline; ctx.strokeStyle = ink; ctx.lineWidth = 0.6; ctx.stroke(); }
    }
    function circle(x, y, r) { ctx.beginPath(); ctx.arc(x, -y, r, 0, Math.PI * 2); }
    snapshot.gifts.forEach(function (gift) {
      var style = Number.isInteger(gift.style) ? gift.style : (gift.id || 0), sz = sizes[style % 4], th = themes[style % 4], w = sz[0], h = sz[1];
      ctx.save(); ctx.translate(gift.x, gift.y + 3 - h / 2); if (gift.rot && ctx.rotate) ctx.rotate(gift.rot);
      shape(0, 0, w, h, 2.5); paint(th.box[0], th.box[1], 0.16);
      shape(0, h / 2 - 1.8, w + 2.4, 4.5, 1.5); paint(th.lid[0], th.lid[1], 0.16);
      [-w * 0.26, w * 0.26].forEach(function (dx) { circle(dx, -h * 0.14, 1.4); paint(th.dot[0], th.dot[1]); });
      shape(0, 0, 3.6, h + 2.4, 0); paint(th.ribbon[0], th.ribbon[1]);
      shape(0, -1, w + 1.8, 3.2, 0); paint(th.ribbon[0], th.ribbon[1]);
      [-1, 1].forEach(function (sx) {
        ctx.save(); ctx.translate(sx * 3.5, -(h / 2 + 2.6)); ctx.rotate(sx * 0.35);
        ctx.beginPath(); ctx.ellipse(0, 0, 3.25, 2.1, 0, 0, Math.PI * 2);
        paint(th.ribbon[0], th.ribbon[1]);
        ctx.globalAlpha = 0.35; ctx.strokeStyle = cream; ctx.lineWidth = 0.5; ctx.stroke();
        ctx.restore();
      });
      circle(0, h / 2 + 1.8, 2); paint(th.ribbon[0], th.ribbon[1]);
      ctx.restore();
    });
  }
  function drawMeteors(snapshot) {
    /* SnowTale stepMeteor：冰蓝辉光尾 + 亮白核尾（尾长 = 0.36s 位移）+ 流星头；
     * 尘埃每 0.06s 一颗共 14 颗、各 0.5s 淡出缩小；流星 0.45s 起用 0.60s 淡出。
     * 物理层只给位置与 age，速度由相邻两帧位移 / age 差求得；首帧按物理层常规速度 (120, 3) 取尾向。
     * 抖动用首见位置做种子的确定性伪随机，逐帧稳定。 */
    var scene = ZU_TOKENS.scene, track = drawMeteors.track || (drawMeteors.track = Object.create(null)), seen = Object.create(null);
    snapshot.meteors.forEach(function (meteor) {
      var prev = track[meteor.region], vel = { x: 120, y: 3 }, origin = { x: meteor.x, y: meteor.y };
      if (prev && meteor.age > prev.age) {
        vel = { x: (meteor.x - prev.x) / (meteor.age - prev.age), y: (meteor.y - prev.y) / (meteor.age - prev.age) }; origin = prev.origin;
      }
      track[meteor.region] = { x: meteor.x, y: meteor.y, age: meteor.age, origin: origin }; seen[meteor.region] = true;
      var fade = meteor.age < 0.45 ? 1 : Math.max(0, 1 - (meteor.age - 0.45) / 0.6), head = scene["env-sun-dawn"];
      /* SnowFX 4.1 · F5：尘埃参数走 39 的 raxSnowMeteorDustAt——GPU（42-scene）画的是同一份数值。 */
      for (var k = 0; k < 14; k++) {
        var dust = raxSnowMeteorDustAt(meteor, origin, vel, k);
        if (!dust) continue;
        ctx.globalAlpha = (dust.golden ? 0.95 : 1) * dust.alpha;
        ctx.fillStyle = dust.golden ? scene["env-heat-glow"] : scene["env-snow-crystal"];
        ctx.beginPath(); ctx.arc(dust.x, dust.y, dust.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.lineCap = "round";
      ctx.strokeStyle = ctx.shadowColor = scene["env-ripple"]; ctx.shadowBlur = 5;
      ctx.globalAlpha = 0.72 * fade; ctx.lineWidth = 4.6;
      ctx.beginPath(); ctx.moveTo(meteor.x - vel.x * 0.36, meteor.y - vel.y * 0.36); ctx.lineTo(meteor.x, meteor.y); ctx.stroke();
      ctx.strokeStyle = scene["env-snow-crystal"]; ctx.globalAlpha = 0.92 * fade; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(meteor.x - vel.x * 0.36, meteor.y - vel.y * 0.36); ctx.lineTo(meteor.x, meteor.y); ctx.stroke();
      ctx.globalAlpha = fade; ctx.fillStyle = head; ctx.shadowColor = head; ctx.shadowBlur = 8.5;
      ctx.beginPath(); ctx.arc(meteor.x, meteor.y, 4.2, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      var flR = (8.5 + 2.2 * Math.sin(animationTime * 22)) * (0.65 + 0.35 * fade);
      ctx.strokeStyle = "#fffadb"; ctx.lineWidth = 1.3; ctx.globalAlpha = 0.85 * fade;
      ctx.beginPath(); ctx.moveTo(meteor.x - flR, meteor.y); ctx.lineTo(meteor.x + flR, meteor.y);
      ctx.moveTo(meteor.x, meteor.y - flR); ctx.lineTo(meteor.x, meteor.y + flR); ctx.stroke();
    });
    Object.keys(track).forEach(function (key) { if (!seen[key]) delete track[key]; });
    ctx.globalAlpha = 1;
  }
  function drawSleigh(snapshot) {
    if (!snapshot.sleigh || !host.surfaces[snapshot.sleigh.region]) return;
    var sleigh = snapshot.sleigh, lane = host.surfaces[sleigh.region].rect, withSanta = sleigh.santa === true;
    var colors = ZU_TOKENS.color, scene = ZU_TOKENS.scene;
    function shade(hex, k) {
      var channel = function (index) { return Math.round(parseInt(hex.slice(index, index + 2), 16) * (1 - k) + parseInt(scene["env-cloud-storm"].slice(index, index + 2), 16) * k).toString(16).padStart(2, "0"); };
      return "#" + channel(1) + channel(3) + channel(5);
    }
    var pal = { brown: shade(scene["env-sun-dusk"], 0.12), darkBrown: shade(scene["env-sun-dusk"], 0.45), midBrown: shade(scene["env-sun-dusk"], 0.3),
      antler: shade(scene["env-sun-dusk"], 0.6), belly: shade(scene["env-sun-dawn"], 0.15),
      cream: scene["env-sun-dawn"], red: colors["c-danger"].fallback, deepRed: colors["c-warning"].fallback,
      gold: scene["env-sun"], green: colors["c-success"].fallback, sack: scene["env-sun-dusk"], white: scene["env-snow-crystal"],
      face: scene["env-sun-dawn"], ink: scene["env-cloud-storm"] };
    var animate = !host.reduceMotion && opts.quality !== "eco", time = animate ? animationTime : 0;
    // rig = (x, y, scale, color, lead, phase, z)，y 轴向上，与 SnowTale 一致（下方用 scale(1,-1) 翻转）
    var rig = withSanta ? [[12, -2, 0.82, "darkBrown", false, 0.10, 0.8], [34, 9, 0.78, "midBrown", false, 0.04, 1.0],
      [84, 4, 0.76, "darkBrown", false, 0.12, 1.4], [128, 15, 0.74, "brown", true, 0.00, 1.8]] :
      [[15, 0, 0.82, "darkBrown", false, 0.08, 1.0], [78, 13, 0.72, "brown", true, 0, 2.0]];
    var skyFlight = sleigh.y < lane.y;
    var vw = (host.viewport && host.viewport.width) || (lane.x + lane.width);
    var unit = withSanta ? 0.76 : 0.62;
    var size = skyFlight ? Math.min(1, vw / (320 * unit)) : Math.min(1, lane.width / (320 * unit), lane.height / (64 * unit));
    var sdir = sleigh.dir === -1 ? -1 : 1;
    var sc = unit * size, step = host.surfaces[sleigh.region].raised;
    var leftPad = (sdir > 0 ? 134 : 178) * sc, rightPad = (sdir > 0 ? 178 : 134) * sc;
    var boundL = skyFlight ? 0 : lane.x, boundR = skyFlight ? vw : (lane.x + lane.width);
    var cx = leftPad + rightPad <= (boundR - boundL) ? Math.max(boundL + leftPad, Math.min(boundR - rightPad, sleigh.x)) : (boundL + boundR) * 0.5;
    var maxCy = step && Number.isFinite(step.y) ? step.y - 44 * sc : lane.y + lane.height - 26 * sc;
    var minCy = skyFlight ? Math.min(48 * sc, maxCy) : Math.min(lane.y + 30 * sc, maxCy);
    ctx.translate(cx, Math.max(minCy, Math.min(maxCy, sleigh.y)));
    ctx.scale(sdir * size * unit, -size * unit);
    function ell(color, x, y, w, h) {
      ctx.fillStyle = color; ctx.beginPath();
      if (typeof ctx.ellipse === "function") ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
      else { ctx.save(); ctx.translate(x, y); ctx.scale(1, h / w); ctx.arc(0, 0, w / 2, 0, Math.PI * 2); ctx.restore(); }
      ctx.fill();
    }
    function circle(color, x, y, r, alpha) {
      ctx.fillStyle = color; ctx.globalAlpha = alpha === undefined ? 1 : alpha;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 1;
    }
    function box(color, x, y, w, h, radius) {
      ctx.fillStyle = color; ctx.beginPath();
      if (radius && typeof ctx.roundRect === "function") ctx.roundRect(x - w / 2, y - h / 2, w, h, radius); else ctx.rect(x - w / 2, y - h / 2, w, h);
      ctx.fill();
    }
    function turn(x, y, angle, paint) { ctx.save(); ctx.translate(x, y); ctx.rotate(angle); paint(); ctx.restore(); }
    function poly(color, points) {
      ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(points[0][0], points[0][1]);
      for (var p = 1; p < points.length; p++) ctx.lineTo(points[p][0], points[p][1]);
      ctx.closePath(); ctx.fill();
    }
    function part(u, up, down) { return u < up ? u / up : (up + down - u) / down; }
    var bob = animate ? part(time % 0.9, 0.45, 0.45) : 1;
    ctx.translate(0, 5 * (bob * 2 - 1)); ctx.rotate(0.04 * (bob * 2 - 1));
    if (withSanta) { ctx.save(); ctx.globalAlpha = 0.14; ell(pal.gold, -10, 8, 240, 92); ctx.restore(); }

    if (animate) {
      for (var st = 0; st < 10; st++) {
        var sp = ((time * 2.2 + st * 0.1) % 1);
        var ta = (1 - sp) * (0.45 + 0.45 * Math.sin(time * 14 + st * 2.1));
        if (ta > 0.04) circle(st % 3 ? "#ffe484" : "#ffffff", -134 - sp * 108, -26 - Math.sin(sp * Math.PI) * 10 + ((st % 3) - 1) * 5 - sp * 6, (1.3 + (st % 2) * 0.9) * (1 - sp * 0.65), ta);
      }
    }
    ctx.strokeStyle = pal.gold; ctx.lineCap = "round"; ctx.lineWidth = 1.6; ctx.beginPath();
    rig.forEach(function (d) { ctx.moveTo(-46, 12); ctx.quadraticCurveTo((d[0] - 46) * 0.5, d[1] - 6, d[0] + 28 * d[2], d[1] + 8 * d[2]); });
    ctx.stroke();

    rig.forEach(function (d) {
      var color = pal[d[3]], legs = [-24, -9, 9, 24], stems = [29, 41], branches = [[9, -0.85, -5], [15, 0.8, 5], [21, -0.75, -5]];
      ctx.save(); ctx.translate(d[0], d[1]); ctx.scale(d[2], d[2]);
      poly(pal.cream, [[-31, 5], [-47, 13], [-42, -2]]);
      stems.forEach(function (x) { turn(x, 23, 0, function () {
        turn(0, 10, 0.12, function () { box(pal.antler, 0, 0, 3, 24, 1.5); });
        branches.forEach(function (b) { turn(b[2], b[0], b[1], function () { box(pal.antler, 0, 0, 2.5, 13, 1.2); }); });
      }); });
      legs.forEach(function (x, i) {
        var swing = i % 2 ? -0.72 : 0.72, u = animate ? ((time - d[5] - i * 0.025) % 0.34 + 0.34) % 0.34 : 0.34;
        turn(x, -10, u < 0.17 ? swing * u / 0.17 : swing * (0.34 - u) / 0.17, function () { box(color, 0, -11, 5, 26, 2); });
      });
      ell(color, -2, 0, 67, 34); ell(pal.belly, 1, -6, 43, 14);
      ell(color, 35, 11, 27, 31); ell(pal.cream, 28, 24, 9, 14);
      turn(25, 4, -0.35, function () { box(pal.red, 0, 0, 11, 22, 4); });
      circle(pal.gold, 31, -5, 3.4); ell(pal.cream, 50, 5, 25, 14);
      if (d[4]) { circle(pal.red, 63, 6, 8, 0.28); circle(pal.red, 63, 6, 4.4); } else circle(pal.darkBrown, 62, 6, 2.8);
      circle(pal.antler, 42, 15, 2.1);
      ctx.restore();
    });

    ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(-132, -31);
    if (typeof ctx.bezierCurveTo === "function") ctx.bezierCurveTo(-112, -38, -64, -38, -42, -31);
    else { ctx.quadraticCurveTo(-122, -34.5, -87.75, -36.25); ctx.quadraticCurveTo(-53, -34.5, -42, -31); }
    ctx.quadraticCurveTo(-22, -32, -24, -14); ctx.stroke();
    [-108, -52].forEach(function (x) { box(pal.gold, x, -23, 4, 18, 2); });
    function gift(x, y, w, h, color, ribbon) { box(color, x, y, w, h, 2); box(ribbon, x, y, 4, h); box(ribbon, x, y, w, 4); }
    if (withSanta) {
      ell(pal.sack, -102, 18, 34, 34); gift(-108, 31, 15, 14, pal.green, pal.gold); gift(-94, 29, 14, 16, pal.cream, pal.red);
    } else { gift(-94, 18, 24, 25, pal.green, pal.cream); gift(-68, 16, 27, 21, pal.cream, pal.red); }
    ctx.fillStyle = pal.red; ctx.beginPath(); ctx.moveTo(-130, 12); ctx.quadraticCurveTo(-88, 4, -44, 10);
    ctx.quadraticCurveTo(-36, -8, -34, -19); ctx.lineTo(-116, -19); ctx.quadraticCurveTo(-129, -4, -130, 12); ctx.closePath(); ctx.fill();
    turn(-124, 22, -0.14, function () { box(pal.deepRed, 0, 0, 11, 56, 5.5); });
    box(pal.gold, -86, 9, 86, 5.5, 2.8);
    if (withSanta) {
      ctx.save(); ctx.globalAlpha = 0.28; ell(pal.ink, -86, -12, 78, 18); ctx.restore();
      ctx.save(); ctx.translate(-66, 20);
      ell(pal.red, -1, -2, 32, 30); box(pal.white, 4, -2, 5.5, 24, 2.5); ell(pal.white, 0, 10, 24, 8);
      box(pal.ink, -1, -6, 28, 5.5, 2); box(pal.gold, 4, -6, 7.5, 6.5, 1.2);
      circle(pal.face, 1, 16, 10.5); circle(pal.red, 2.5, 14, 2.6, 0.45); circle(pal.red, 8.5, 14, 2.6, 0.45);
      ell(pal.white, 3, 7, 22, 18); ell(pal.white, 5, 2, 14, 11); ell(pal.white, 6, 12, 13, 5);
      ell(pal.white, 2, 21, 4.5, 2); ell(pal.white, 7.5, 21, 4.5, 2); circle(pal.ink, 2.8, 18.5, 1.4); circle(pal.ink, 7.5, 18.5, 1.4); circle(pal.red, 7.8, 15.2, 2.4);
      ctx.fillStyle = pal.red; ctx.beginPath(); ctx.moveTo(-9, 21); ctx.lineTo(11, 21); ctx.quadraticCurveTo(-2, 38, -16, 31); ctx.closePath(); ctx.fill();
      box(pal.white, 1, 21, 22, 6, 3); circle(pal.white, -16, 31, 4);
      turn(8, 4, 0, function () { box(pal.red, 7, 0, 17, 6.5, 3); circle(pal.white, 16, 0, 3.8); });
      var wave = time % 0.84;
      turn(-4, 8, !animate ? 0 : wave < 0.42 ? 0.25 * wave / 0.42 : 0.25 - 0.43 * (wave - 0.42) / 0.42, function () {
        box(pal.red, -6, 6, 15, 6, 3); circle(pal.white, -13, 11, 3.5); });
      ctx.restore();
      ctx.save(); ctx.globalAlpha = 0.85; box(pal.white, -84, 10.5, 68, 2.5, 1.2); ctx.restore();
    }
  }
  function drawPlow(snapshot) {
    if (snapshot.plow && host.surfaces[snapshot.plow.region]) {
      var plow = snapshot.plow, rect = host.surfaces[plow.region].rect;
      /* Same unified anchors as the GPU path: physics owns scale/dir/support line. */
      var size = Number.isFinite(plow.scale) && plow.scale > 0 ? plow.scale : Math.min(1, rect.width / 80, rect.height / 42);
      var center = Number.isFinite(plow.scale) && plow.scale > 0
        ? plow.x
        : Math.max(rect.x + 40 * size, Math.min(rect.x + rect.width - 36 * size, plow.x));
      var pileP = snapshot.piles && snapshot.piles[plow.region];
      /* Two-wheel contact is solved once in zuSnowPlowPose (shared with the GPU path) under the
       * tyres as drawn: the box is mirrored by scale.x = -dir·size. */
      var pose = zuSnowPlowPose({ x: center, scale: size, dir: plow.dir, model: plow.model }, pileP, rect), dir = pose.dir;
      /* SnowFX 5.0：视觉朝向平滑插值＋铲斗抬升（与 GPU syncPlow 同式——两后端同一足迹）。 */
      var wantFace = Number.isFinite(plow.faceDir) ? plow.faceDir : dir;
      if (!Number.isFinite(plowFace.dir) || plowFace.region !== plow.region) plowFace.dir = wantFace;
      plowFace.region = plow.region;
      /* Living Snow World（goal 11.7，P1-02）：镜像系数禁跨零（与 GPU syncPlow 同兜底）。 */
      if (wantFace * plowFace.dir < 0) plowFace.dir = wantFace;
      else plowFace.dir += (wantFace - plowFace.dir) * 0.22;
      if (Math.abs(plowFace.dir - wantFace) < 0.02) plowFace.dir = wantFace;
      var lift = Number.isFinite(plow.bladeLift) ? Math.max(0, Math.min(1, plow.bladeLift)) : 0;
      var squat = Number.isFinite(plow.squat) ? Math.max(0, Math.min(1, plow.squat)) : 0;   /* SnowFX 5.2：负载下蹲（GPU syncPlow 同式） */
      var isGroundRoute = plow.routeClass === "ground";
      var isExiting = plow.vm === "exiting";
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
      ctx.globalAlpha = Math.max(0, Math.min(1, Math.min(enterAlpha, edgeAlpha)));
      ctx.translate(center, pose.floor + squat * 1.6 * size - lift * 3.2 * size * 0.35 + diveDrop);
      ctx.rotate(pose.tilt - lift * 0.13 + diveTilt);
      /* zuThemePaintPlow mirrors internally (dir=-1 => shovel LEFT); flip again for dir=+1 so the
      /* shovel always leads in the travel direction, matching the GPU path. */
      ctx.scale(-plowFace.dir * size * diveScale, size * diveScale);
      /* SnowFX 5.2：MPM 连续雪浪刚画上画面（0.2s 内）时收起程序化楔形雪浪，与 GPU syncPlow 同口径。 */
      /* SnowFX 5.2：MPM 连续雪浪在画面上时程序化楔形让位（两层雪浪叠在一起是一块白幕）；它离开后在 0.05s 内淡入——
       * 补丁尾部轮廓已空时立刻全额顶上，相邻补丁之间的几帧间隔只是淡淡一层（0.2s 的硬保持窗实测让铲车雪浪
       * 每个补丁周期消失 0.25–0.7s）。 */
      var sinceWave = (Number.isFinite(snapshot.clock) ? snapshot.clock : 0) - mpmFreshClock;
      var waveFade = sinceWave > 0 ? Math.min(1, sinceWave / 0.05) : 0;
      var effWaveMass = (!isGroundRoute && isExiting) ? 0 : plow.waveMass;
      zuThemePaintPlow(ctx, plow.style, -1, effWaveMass, waveFade, raxSnowPlowWavePour(plow), snapshot.clock);
      ctx.globalAlpha = 1;
    }
    /* Smooth coasting fade-out on exit (mirrors GPU syncPlowExit). */
    var exit = snapshot.plowExit;
    if (exit) {
      var tExit = Math.max(0, Math.min(1, exit.age / exit.life));
      var easeExit = tExit * tExit * (3 - 2 * tExit);
      var dirE = exit.dir === -1 ? -1 : 1;
      var sizeE = Number.isFinite(exit.scale) && exit.scale > 0 ? exit.scale : 1;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - easeExit);
      ctx.translate(exit.x + dirE * 10 * sizeE * (1 - (1 - tExit) * (1 - tExit)), exit.y - easeExit * 1.2 * sizeE);
      ctx.rotate(-easeExit * 0.04);
      ctx.scale(-dirE * sizeE, sizeE);
      zuThemePaintPlow(ctx, exit.style || "classic", -1, exit.waveMass, undefined, undefined, snapshot.clock);   /* 残影的卷浪与主铲车同一口模拟钟 */
      ctx.restore();
    }
  }
  function drawGlints(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], hasGrad = typeof ctx.createRadialGradient === "function";
    ctx.save(); ctx.globalCompositeOperation = "lighter";
    snapshot.glints.forEach(function (gl) {
      var t = gl.age / gl.life;
      var sc = t < 0.26 ? 0.35 + (t / 0.26) * 0.8 : 1.15 - ((t - 0.26) / 0.74) * 0.55;
      var a = t < 0.26 ? 0.9 : Math.max(0, 0.75 * (1 - (t - 0.26) / 0.74));
      var r = 7 * sc;
      if (hasGrad) {
        var gg = ctx.createRadialGradient(gl.x, gl.y, 0, gl.x, gl.y, r);
        gg.addColorStop(0, zuThemeRgba(gold, 1)); gg.addColorStop(0.5, zuThemeRgba(gold, 0.35)); gg.addColorStop(1, zuThemeRgba(gold, 0));
        ctx.fillStyle = gg;
      } else ctx.fillStyle = gold;
      ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(gl.x, gl.y, r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.restore();
  }
  function drawClumps(snapshot) {
    var snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.clumps.forEach(function (cl) {
      ctx.globalAlpha = Math.max(0, 0.95 * (1 - cl.age / cl.life));
      ctx.fillStyle = snow;
      ctx.beginPath(); ctx.arc(cl.x, cl.y, cl.r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawSparkles(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], ice = ZU_TOKENS.scene["env-splash"] || ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.sparkles.forEach(function (sp) {
      var gone = sp.age / sp.life;
      ctx.globalAlpha = Math.max(0, 0.92 * (1 - gone));
      ctx.fillStyle = sp.gold ? gold : ice;
      ctx.beginPath(); ctx.arc(sp.x, sp.y, sp.r * (1 - 0.8 * gone), 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawBursts(snapshot) {
    var red = ZU_TOKENS.color["c-danger"].fallback, gold = ZU_TOKENS.scene["env-sun"], snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.bursts.forEach(function (bu) {
      var a = Math.max(0, 1 - bu.age / bu.life);
      ctx.globalAlpha = a; ctx.fillStyle = bu.heart ? red : bu.gold ? gold : snow;
      var r = (bu.heart ? 3.2 : 2.4) * (0.4 + 0.6 * a);
      ctx.beginPath(); ctx.arc(bu.x, bu.y, r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  function drawAuroras(snapshot) {
    /* SnowFX 4.1 · F4：圆环极光升级为预烘焙多层极光带（39 的共享绘制函数烘出的位图，GPU 侧是
     * 同一张 aurora.band 纹理）——每处 ≤3 层缓慢横移＋alpha 渐隐，参数由 raxSnowAuroraBandPose
     * 的 age/seed 决定，两条后端共用；readingZones 内保持低 alpha。没有 drawImage 的桩上下文跳过
     * （与接触阴影同一守卫）。 */
    if (typeof ctx.drawImage !== "function" || !opts.document || typeof opts.document.createElement !== "function") return;
    var bands = null;
    try { bands = raxSnowAuroraCanvas(opts.document); } catch (e) { return; }
    if (!bands) return;
    var zones = host.readingZones || [];
    snapshot.auroras.forEach(function (au) {
      var t = au.age / au.life;
      if (!(t >= 0) || t >= 1) return;
      var lowAlpha = 1;
      for (var rz = 0; rz < zones.length; rz++) {
        var q = zones[rz];
        if (au.x >= q.x - 60 && au.x <= q.x + q.width + 60 && au.y >= q.y - 40 && au.y <= q.y + q.height + 40) { lowAlpha = 0.35; break; }
      }
      for (var b = 0; b < 3; b++) {
        var pose = raxSnowAuroraBandPose(au, b);
        ctx.globalAlpha = pose.alpha * lowAlpha;
        ctx.drawImage(bands, au.x + pose.drift + (b - 1) * 14 - pose.w / 2, au.y + pose.dy - pose.h, pose.w, pose.h);
      }
    });
    ctx.globalAlpha = 1;
  }
  function drawFog(snapshot) {
    /* SnowFX 4.1 · F13：低层局部雪雾——同一张预烘焙雾条位图（39 的 raxSnowFogCanvas），强度走
     * raxSnowFogStrength（fogDensity(x)，缺失回 pile 高度；readingZones 压低），与 GPU 的雾条
     * Sprite 同一份数值。Canvas2D 后端没有质量阶梯（阶梯在 GPU 场景侧），不做档位门。 */
    if (typeof ctx.drawImage !== "function" || !opts.document || typeof opts.document.createElement !== "function") return;
    /* 雾是降雪的陪伴效果：没有正在降落的雪花（静帧、缩略图、无雪夹具）不画也不建位图。 */
    if (!snapshot.flakes || !snapshot.flakes.length) return;
    var w = host.viewport.width, h = host.viewport.height;
    var strength = raxSnowFogStrength(opts.simulation, host, snapshot, w, h);
    var alpha = strength * 0.16;
    if (!(alpha > 0.004)) return;
    var bar = null;
    try { bar = raxSnowFogCanvas(opts.document); } catch (e) { return; }
    if (!bar) return;
    var fh = Math.min(36, Math.max(18, 22 + strength * 10));
    ctx.globalAlpha = alpha;
    ctx.drawImage(bar, 0, h - fh, w, fh);
    ctx.globalAlpha = 1;
  }
  function drawPrizes(snapshot) {
    var gold = ZU_TOKENS.scene["env-sun"], red = ZU_TOKENS.color["c-danger"].fallback, brown = ZU_TOKENS.scene["env-sun-dusk"], snow = ZU_TOKENS.scene["env-snow-crystal"];
    snapshot.prizes.forEach(function (pr) {
      var t = pr.age / pr.life, rise = Math.min(1, pr.age / 0.55);
      var y = pr.startY - 40 * (1 - (1 - rise) * (1 - rise));
      var a = pr.age > 1.35 ? Math.max(0, 1 - (pr.age - 1.35) / 0.45) : 1;
      var sc = pr.age < 0.25 ? 0.2 + (pr.age / 0.25) * 1.0 : 1.1;
      ctx.save(); ctx.translate(pr.x, y); ctx.rotate(Math.sin(pr.age * 16) * 0.16); ctx.scale(sc, sc);
      ctx.globalAlpha = a * 0.34; ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = a;
      if (pr.kind === 0) {
        /* Teddy bear */
        ctx.fillStyle = brown; ctx.beginPath(); ctx.arc(-4.5, -5.5, 2.5, 0, Math.PI * 2); ctx.arc(4.5, -5.5, 2.5, 0, Math.PI * 2); ctx.arc(0, -1, 5.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = ZU_TOKENS.scene["env-cloud-storm"]; ctx.beginPath(); ctx.arc(-1.8, -2, 0.9, 0, Math.PI * 2); ctx.arc(1.8, -2, 0.9, 0, Math.PI * 2); ctx.fill();
      } else if (pr.kind === 1) {
        /* Candy cane */
        ctx.strokeStyle = red; ctx.lineWidth = 3; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(0, 6); ctx.lineTo(0, -3); ctx.arc(3, -3, 3, Math.PI, 0); ctx.stroke();
        ctx.strokeStyle = snow; ctx.lineWidth = 1.2; ctx.stroke();
      } else if (pr.kind === 2) {
        /* Golden star */
        ctx.fillStyle = gold; ctx.beginPath();
        for (var k = 0; k < 10; k++) { var ang = k * Math.PI / 5 - Math.PI / 2, rad = k % 2 ? 3.2 : 7; if (!k) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad); else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad); }
        ctx.closePath(); ctx.fill();
      } else {
        /* Golden bell */
        ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, -1, 5.5, Math.PI, 0); ctx.lineTo(6.5, 5); ctx.lineTo(-6.5, 5); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.arc(0, 6.2, 2, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
  function drawParachuteCanopy(cx, cy, sc) {
    /* SnowTale makeParachuteNode: scalloped red/cream dome, gold trim & gem, 4 white cords. */
    var red = ZU_TOKENS.color["c-danger"].fallback, gold = ZU_TOKENS.scene["env-sun"], cream = ZU_TOKENS.scene["env-snow-crystal"];
    var curve = typeof ctx.quadraticCurveTo === "function";
    ctx.save(); ctx.translate(cx, cy); ctx.scale(sc, sc);
    ctx.strokeStyle = cream; ctx.globalAlpha = 0.72; ctx.lineWidth = 1;
    [-19, -7.5, 7.5, 19].forEach(function (tx) { ctx.beginPath(); ctx.moveTo(0, 20); ctx.lineTo(tx, 0); ctx.stroke(); });
    ctx.globalAlpha = 0.96; ctx.fillStyle = red; ctx.strokeStyle = gold; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-22, 0);
    if (curve) {
      ctx.quadraticCurveTo(0, -28, 22, 0);
      ctx.quadraticCurveTo(16.5, -3, 11, 0); ctx.quadraticCurveTo(5.5, -3, 0, 0);
      ctx.quadraticCurveTo(-5.5, -3, -11, 0); ctx.quadraticCurveTo(-16.5, -3, -22, 0);
    } else { ctx.arc(0, 0, 22, Math.PI, 0); }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = cream; ctx.beginPath(); ctx.moveTo(-8.5, -0.5);
    if (curve) ctx.quadraticCurveTo(0, -27, 8.5, -0.5); else ctx.lineTo(8.5, -0.5);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, -15, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore(); ctx.globalAlpha = 1;
  }
  function drawParachutes(snapshot) {
    snapshot.parachutes.forEach(function (pa) {
      var t = pa.age / pa.life;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - t);
      drawParachuteCanopy(pa.x, pa.y, 1 - 0.35 * t);
      ctx.restore();
    });
  }

  function drawCannons(snapshot) {
    /* SnowTale fireSnowballCannon: red/gold barrel + glowing fuse + carriage wheel + rising smoke puffs. */
    var scene = ZU_TOKENS.scene, colors = ZU_TOKENS.color;
    var red = colors["c-danger"].fallback, gold = scene["env-sun"], wood = zuThemeMix(scene["env-sun-dusk"], scene["env-cloud-storm"], 0.45), snow = scene["env-snow-crystal"];
    snapshot.cannons.forEach(function (cn) {
      var pop = cn.age < 0.14 ? 0.1 + (cn.age / 0.14) * 1.02 : cn.age < 0.24 ? 1.12 - ((cn.age - 0.14) / 0.1) * 0.12 :
        cn.age > cn.life - 0.24 ? Math.max(0.1, (cn.life - cn.age) / 0.24) : 1;
      var alpha = cn.age > cn.life - 0.24 ? Math.max(0, (cn.life - cn.age) / 0.24) : 1;
      ctx.save(); ctx.globalAlpha = alpha;
      ctx.translate(cn.x - cn.dir * cn.recoil, cn.y); ctx.scale(cn.dir * pop, pop);
      /* Barrel */
      ctx.save(); ctx.translate(0, -11); ctx.rotate(-cn.aim);
      ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-6.5, 0, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = red; ctx.strokeStyle = gold; ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(-5, -5.5, 24, 11, 3.2); else ctx.rect(-5, -5.5, 24, 11);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = gold; ctx.fillRect(17, -7, 5, 14);
      if (!cn.fired) {
        ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-3, -7, 2.5 + Math.sin(cn.age * 35) * 0.6, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      /* Wooden carriage wheel */
      ctx.fillStyle = wood; ctx.strokeStyle = gold; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(-1, -7.5, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(-1, -7.5, 2.5, 0, Math.PI * 2); ctx.fill();
      /* Rising smoke puffs after shot */
      if (cn.fired) {
        [0.5, 1.05, 1.7].forEach(function (st) {
          var sa = cn.age - st;
          if (sa > 0 && sa < 0.75) {
            var pt = sa / 0.75;
            ctx.globalAlpha = alpha * 0.65 * (1 - pt); ctx.fillStyle = snow;
            ctx.beginPath(); ctx.arc(Math.cos(cn.aim) * 22 + pt * 14, -11 - Math.sin(cn.aim) * 22 - pt * 26, 3.5 + pt * 6, 0, Math.PI * 2); ctx.fill();
          }
        });
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
  function drawLadders(snapshot) {
    /* 梯子（§12）：伙伴搭在输入卡片侧边、从地面雪面斜靠到檐口端部的短梯——整把都在卡片之外，不压输入框（H19 当年移除的
     * 是横跨输入框的长梯）。与 Pixi 后端的 syncLadders 是同一份几何：两条梯身、每 13px 一根横档、梯顶两点积雪；
     * 搭起时从梯脚往上长，收起时缩回地面。 */
    var scene = ZU_TOKENS.scene, rail = zuThemeMix(scene["env-sun-dusk"], scene["env-cloud-storm"], 0.55), rung = zuThemeMix(scene["env-sun-dusk"], scene["env-sun"], 0.4), snow = scene["env-snow-crystal"];
    (snapshot.ladders || []).forEach(function (ld) {
      var dx = ld.x1 - ld.x0, dy = ld.y1 - ld.y0, len = Math.hypot(dx, dy);
      if (!(len > 8) || !(ld.raise > 0.01)) return;
      var ux = dx / len, uy = dy / len, px = -uy, py = ux, shown = len * Math.min(1, ld.raise);
      var alpha = ld.state === "fold" ? Math.max(0.25, ld.raise) : 1, d, cx, cy;
      ctx.save(); ctx.globalAlpha = alpha; ctx.lineCap = "round";
      for (var s = -1; s <= 1; s += 2) {
        ctx.strokeStyle = rail; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(ld.x0 + px * 5 * s, ld.y0 + py * 5 * s); ctx.lineTo(ld.x0 + px * 5 * s + ux * shown, ld.y0 + py * 5 * s + uy * shown); ctx.stroke();
      }
      for (d = 9; d < shown - 3; d += 13) {
        cx = ld.x0 + ux * d; cy = ld.y0 + uy * d;
        ctx.strokeStyle = rung; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(cx - px * 5, cy - py * 5); ctx.lineTo(cx + px * 5, cy + py * 5); ctx.stroke();
        ctx.strokeStyle = snow; ctx.lineWidth = 0.9; ctx.globalAlpha = 0.55 * alpha;
        ctx.beginPath(); ctx.moveTo(cx - px * 4, cy - py * 4 - 0.6); ctx.lineTo(cx + px * 4, cy + py * 4 - 0.6); ctx.stroke();
        ctx.globalAlpha = alpha;
      }
      if (ld.raise >= 1) {
        ctx.fillStyle = snow;
        ctx.beginPath(); ctx.arc(ld.x1 - px * 5, ld.y1 - py * 5 - 1.5, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(ld.x1 + px * 5, ld.y1 + py * 5 - 1.5, 2.2, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }
  function drawBuddies(snapshot) {
    if (typeof zuThemeWinterShapes !== "object" || !zuThemeWinterShapes) return;
    var scene = ZU_TOKENS.scene, danger = ZU_TOKENS.color["c-danger"].fallback;
    var ink = { R: danger, G: ZU_TOKENS.color["c-success"].fallback, Y: scene["env-sun"], K: scene["env-cloud-storm"], C: danger,
      F: scene["env-snow-crystal"], S: scene["env-frost"], W: scene["env-sun-dawn"], N: scene["env-rain"], O: scene["env-heat"], B: scene["env-sun-dusk"] };
    function paintPart(part, ox, oy, rot, sc) {
      var type = part[0], cos = Math.cos(rot), sin = Math.sin(rot);
      var at = function (px, py) { return [ox + (px * cos - py * sin) * sc, oy - (px * sin + py * cos) * sc]; };
      var fillIt = function (code) { ctx.globalAlpha = code === "C" ? 0.74 : 1; ctx.fillStyle = ink[code]; ctx.fill(); ctx.globalAlpha = 1; };
      var pr = rot + (type === "e" || type === "r" ? (type === "e" ? part[6] : part[7]) || 0 : 0);
      if (type === "e" || type === "c") {
        var p = at(part[1], part[2]); ctx.beginPath();
        ctx.ellipse(p[0], p[1], (type === "e" ? part[3] : part[3] * 2) * sc / 2, (type === "e" ? part[4] : part[3] * 2) * sc / 2, -pr, 0, Math.PI * 2);
        fillIt(part[type === "e" ? 5 : 4]); return;
      }
      ctx.beginPath();
      if (type === "r") {
        var hw = part[3] / 2, hh = part[4] / 2, rad = part[5];
        var corners = [[hw - rad, hh - rad, 0], [-hw + rad, hh - rad, 90], [-hw + rad, -hh + rad, 180], [hw - rad, -hh + rad, 270]];
        for (var c = 0; c < 4; c++) for (var a = 0; a <= 3; a++) {
          var ang = (corners[c][2] + a * 30) * Math.PI / 180;
          var rp = at(part[1] + corners[c][0] + rad * Math.cos(ang), part[2] + corners[c][1] + rad * Math.sin(ang));
          if (c === 0 && a === 0) ctx.moveTo(rp[0], rp[1]); else ctx.lineTo(rp[0], rp[1]);
        }
        ctx.closePath(); fillIt(part[6]); return;
      }
      for (var s = type === "s" ? 3 : 2; s < part.length; s++) {
        var seg = part[s];
        if (seg[0] === "m" || seg[0] === "l") { var sp = at(seg[1], seg[2]); if (seg[0] === "m") ctx.moveTo(sp[0], sp[1]); else ctx.lineTo(sp[0], sp[1]); }
        else { var cp = at(seg[1], seg[2]), ep = at(seg[3], seg[4]); ctx.quadraticCurveTo(cp[0], cp[1], ep[0], ep[1]); }
      }
      if (type === "p") { ctx.closePath(); fillIt(part[1]); return; }
      ctx.strokeStyle = ink[part[1]]; ctx.lineWidth = part[2] * sc; ctx.lineCap = "round"; ctx.stroke();
    }
    /* W2·A04（IF §7 渲染快照）：与 GPU 的 syncBuddies 同一份合并清单——entities 快照一到就按它画，
     * hidden 实体不画；快照不在＝既有路径。 */
    var buddyDraw = typeof raxSnowEntityDrawList === "function" ? raxSnowEntityDrawList(snapshot) : null;
    (buddyDraw ? buddyDraw.list : snapshot.buddies).forEach(function (b) {
      /* SnowFX 4.1 · F15-a：fox／rabbit 的图纸在 39 的 RAX_SNOW_BUDDY_SHAPES_EXTRA（00-winter-shapes
       * 只载六个既有伙伴；GPU 侧用的是 40 的 buddyDefs，两后端同一套几何来源）。 */
      var fig = zuThemeWinterShapes[b.kind] || (typeof RAX_SNOW_BUDDY_SHAPES_EXTRA === "object" && RAX_SNOW_BUDDY_SHAPES_EXTRA ? RAX_SNOW_BUDDY_SHAPES_EXTRA[b.kind] : null);
      if (!fig) return;
      /* W4·A04（rich）：A03 快照 state → 可见姿态（与 GPU 同式；幅度有界，wallSide 攀爬面不叠加）。 */
      var stA = b.wallSide === 0 && detailRich ? b.state : null;
      var pawRot = b.pawSwing || 0;
      var tiltAcc = stA === "building" ? Math.sin(animationTime * 6 + (b.idx || 0)) * 0.05 : 0;
      var cheerHop = stA === "cheer" ? Math.abs(Math.sin(animationTime * 7 + (b.idx || 0))) * 4 : 0;
      if (stA === "building") pawRot = 0.5 + 0.35 * Math.sin(animationTime * 9 + (b.idx || 0));
      else if (stA === "throwing") pawRot = 0.85 + 0.25 * Math.sin(animationTime * 16);
      else if (stA === "cannon") pawRot = 0.2 + 0.1 * Math.sin(animationTime * 12);
      ctx.save();
      ctx.translate(b.x, b.y - (b.hopY || 0) - cheerHop);
      if (b.hasParachute) {
        ctx.save(); if (ctx.rotate) ctx.rotate((b.parachuteSway || 0) * 0.55);
        drawParachuteCanopy(0, -48, 1.2);
        ctx.restore();
      }
      if (b.wallSide !== 0) {
        ctx.rotate(b.wallSide < 0 ? Math.PI / 2 : -Math.PI / 2);
      } else {
        var spinAngle = b.spinT > 0 && b.spinDur > 0 ? (1 - b.spinT / b.spinDur) * Math.PI * 2 : 0;
        if (ctx.rotate) ctx.rotate((b.tilt || 0) + spinAngle + tiltAcc);
      }
      var sc = 1.24;
      ctx.scale((b.dir < 0 ? -1 : 1) * (b.scaleX || 1), (b.scaleY || 1) * (stA === "cannon" ? 0.95 : 1));
      var stride = b.walking ? Math.sin(animationTime * 11 + b.idx) : 0;
      for (var i = 0; i < fig.back.length; i++) paintPart(fig.back[i], 0, 0, 0, sc);
      paintPart(fig.feet[0], 0, -Math.max(0, stride * 1.8), 0, sc);
      for (var j = 0; j < fig.body.length; j++) paintPart(fig.body[j], 0, 0, 0, sc);
      paintPart(fig.feet[1], 0, -Math.max(0, -stride * 1.8), 0, sc);
      for (var f = 0; f < fig.front.length; f++) paintPart(fig.front[f], 0, 0, 0, sc);
      for (var h = 0; h < fig.head.parts.length; h++) paintPart(fig.head.parts[h], fig.head.at[0] * sc, -fig.head.at[1] * sc, 0, sc);
      for (var p = 0; p < fig.paw.parts.length; p++) paintPart(fig.paw.parts[p], fig.paw.at[0] * sc, -fig.paw.at[1] * sc, pawRot, sc);
      if (b.carriedGift !== null && b.carriedGift !== undefined) {
        ctx.save();
        if (stA === "carry" && ctx.translate) ctx.translate(0, Math.sin(animationTime * 3) * 1.2);
        ctx.fillStyle = ink.R; ctx.fillRect(-7, -58, 14, 12);
        ctx.fillStyle = ink.Y; ctx.fillRect(-1.5, -58, 3, 12); ctx.fillRect(-7, -53.5, 14, 3);
        ctx.restore();
      }
      ctx.restore();
    });
  }
  function fault(reason) {
    if (disposed) return;
    if (reason === "budget_long_frame") park(); else dispose();
    try { if (typeof opts.onFault === "function") opts.onFault(reason); } catch (e) { }
  }
  function schedule(ticket) {
    try {
      if (wakes) wakes.scheduled++;
      frame = opts.window.requestAnimationFrame(function (time) { tick(ticket, time); });
      if (res) res.add("tickers", 1);
    }
    catch (e) { fault("frame_unavailable"); }
  }
  function tick(ticket, time) {
    if (wakes) wakes.fired++;   /* 实计：回调被宿主真实执行（过期票的自弃也发生了唤醒，照记） */
    if (disposed || !active || ticket !== epoch) {
      if (frame !== null) { frame = null; if (res) res.add("tickers", -1); }
      return;
    }
    frame = null;
    if (res) res.add("tickers", -1);
    try {
      /* 2.1 A02-06：hidden（可见性瞬态）→ suspend 保状态；真失效（代际失效/坏帧）才 fault */
      if (!Number.isFinite(time)) { fault("host_changed"); return; }
      if (!visible()) { suspend(); return; }
      if (opts.isCurrent() !== true) { fault("host_changed"); return; }
      var interval = host.busy ? 1000 / 15 : 1000 / 30;
      if (lastDraw === null || time - lastDraw >= interval) {
        var start = opts.now();
        if (lastTime !== null) {
          var delta = Math.max(0, (time - lastTime) / 1000);
          opts.simulation.advance(delta);
          animationTime += Math.min(delta, 0.067);
        }
        lastTime = time; lastDraw = time; draw();
        var elapsed = opts.now() - start;
        longFrames = elapsed > 50 ? longFrames + 1 : 0;
        if (longFrames >= 3) { fault("budget_long_frame"); return; }
      }
      if (active && ticket === epoch) schedule(ticket);
    } catch (e) { fault("render_failed"); }
  }
  function mount(snapshot) {
    if (disposed || canvas || !validHost(snapshot) || !opts.scope || typeof opts.scope.defer !== "function" ||
        !opts.root || typeof opts.root.appendChild !== "function" || typeof opts.isCurrent !== "function" ||
        typeof opts.now !== "function" || !opts.window || !visible()) return false;
    try {
      host = { viewport: { width: snapshot.viewport.width, height: snapshot.viewport.height }, appearance: snapshot.appearance,
        reduceMotion: snapshot.reduceMotion !== false, busy: snapshot.busy !== false,
        snowViewport: snapshot.snowViewport || null,
        readingZones: Array.isArray(snapshot.readingZones) ? snapshot.readingZones.map(function (z) { return Object.assign({}, z); }) : [],
        surfaces: Array.isArray(snapshot.surfaces) && snapshot.surfaces.length
          ? snapshot.surfaces.map(function (surface) { var r = surface.rect; return { raised: surface.raised, rect: { x: r.x, y: r.y, width: r.width, height: r.height },
              occluders: surface.occluders || null }; })
          : (host && host.surfaces) || [] };
      canvas = opts.document.createElement("canvas");
      canvas.setAttribute("data-zu-theme-canvas", "");
      canvas.style.cssText = "position:fixed;inset:0;pointer-events:none";
      var w = snapshot.viewport.width, h = snapshot.viewport.height;
      var dpr = Number.isFinite(opts.window.devicePixelRatio) && opts.window.devicePixelRatio > 0 ? opts.window.devicePixelRatio : 1;
      var scale = Math.min(dpr, 2, Math.sqrt(4500000 / (w * h)), 32767 / w, 32767 / h);
      canvas.width = Math.max(1, Math.floor(w * scale)); canvas.height = Math.max(1, Math.floor(h * scale));
      if (canvas.width * canvas.height > 4500000) throw new Error("canvas budget");
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no context");
      opts.scope.defer(dispose);
      /* 2.1 A02-06：hidden 与 Pixi 后端对齐为 suspend（pause 保状态，恢复走既有 reconcile→
       * provider.resume 链），不再 fault("host_changed") 整组 revoke＋重挂。pagehide（真离开）维持 fault。 */
      var visibility = function () { if (opts.document.visibilityState !== "visible") suspend(); };
      var pagehide = function () { fault("host_changed"); };
      bindings.push([opts.document, "visibilitychange", visibility]);
      opts.document.addEventListener("visibilitychange", visibility);
      bindings.push([opts.window, "pagehide", pagehide]);
      opts.window.addEventListener("pagehide", pagehide);
      if (res) res.add("listeners", 2);
      opts.root.appendChild(canvas);
      if (res) res.add("canvases", 1);
      if (opts.isCurrent() !== true) throw new Error("stale");
      /* W5-A04 真机回修：注册 static 门并惰性取一次档位（挂载可能发生在 static 期间——设置变化整组
       * 重挂的既有路径；此时与 reduceMotion/eco 同形：只画一帧真实首帧，不启循环）。 */
      if (opts.simulation && typeof opts.simulation.addStaticGate === "function") {
        staticGateOff = opts.simulation.addStaticGate(applyPolicyStatic);
      }
      if (opts.simulation && typeof opts.simulation.flushLinkPolicy === "function") {
        try { applyPolicyStatic(opts.simulation.flushLinkPolicy().static === true); } catch (e) { }
      }
      if (host.reduceMotion || opts.quality === "eco" || policyStatic) { draw(); return true; }
      active = true; var ticket = ++epoch; schedule(ticket);
      if (!active) { dispose(); return false; }
      return active;
    } catch (e) { dispose(); return false; }
  }
  /* Lifecycle parity with the Pixi backend (contract 03 §3): suspend hides nothing here (the
   * canvas keeps its last painted frame), resume restarts the single RAF loop with a fresh
   * time baseline — never catching up history — and static previews stay static (one draw,
   * no loop). updateHost re-reads viewport/surfaces/appearance/busy and resizes the backing
   * store under the same 2M pixel budget as mount; physical coordinates stay CSS px. */
  function suspend() {
    if (disposed) return false;
    park();
    /* Visual parity with the Pixi backend: a covered (modal/dialog) scene hides its canvas
     * instead of freezing the last frame in place, so the area around dialogs looks the same
     * on both render paths. resume() restores it. */
    if (canvas) { try { canvas.style.visibility = "hidden"; } catch (e) { } }
    return true;
  }
  function resume() {
    if (disposed || !canvas || !host) return false;
    if (!visible() || opts.isCurrent() !== true) return false;
    try { canvas.style.visibility = ""; } catch (e) { }
    /* W2·A04（02-S2「背景恢复重置计时窗口」）：与 Pixi 后端的 resetLadderWindows 对齐——后台往返后
     * 慢帧保护从零计数（恢复后首帧的纹理重传不算旧账），绘制基线重置，雪量／实体／随机序列不碰。 */
    longFrames = 0; lastDraw = null;
    lastTime = null;
    if (host.reduceMotion || opts.quality === "eco" || policyStatic) {
      try { draw(); } catch (error) { fault("render_failed"); return false; }
      return true;
    }
    if (!active) { active = true; var ticket = ++epoch; schedule(ticket); }
    return active;
  }
  function updateHost(next) {
    if (disposed || !canvas || !validHost(next)) return false;
    var prevW = host ? host.viewport.width : 0, prevH = host ? host.viewport.height : 0;
    host = { viewport: { width: next.viewport.width, height: next.viewport.height }, appearance: next.appearance,
      reduceMotion: next.reduceMotion !== false, busy: next.busy !== false,
      snowViewport: next.snowViewport || null,
      readingZones: Array.isArray(next.readingZones) ? next.readingZones.map(function (z) { return Object.assign({}, z); }) : [],
      surfaces: Array.isArray(next.surfaces) && next.surfaces.length
        ? next.surfaces.map(function (surface) { var r = surface.rect; return { raised: surface.raised, rect: { x: r.x, y: r.y, width: r.width, height: r.height },
            occluders: surface.occluders || null }; })
        : (host && host.surfaces) || [] };
    var w = host.viewport.width, h = host.viewport.height;
    var dpr = Number.isFinite(opts.window.devicePixelRatio) && opts.window.devicePixelRatio > 0 ? opts.window.devicePixelRatio : 1;
    if (w !== prevW || h !== prevH || dpr !== updateHost.__lastDpr) {
      updateHost.__lastDpr = dpr;   /* 复审 D4：纯 DPR 变化（跨屏/缩放）同样重算背板，CSS 视口不变也生效 */
      var scale = Math.min(dpr, 2, Math.sqrt(4500000 / (w * h)), 32767 / w, 32767 / h);
      canvas.width = Math.max(1, Math.floor(w * scale)); canvas.height = Math.max(1, Math.floor(h * scale));
      if (canvas.width * canvas.height > 4500000) { fault("canvas budget"); return false; }
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
    if (!active) {
      try { draw(); } catch (error) { fault("render_failed"); return false; }
    }
    return true;
  }
  function redraw() {
    if (disposed || !canvas || !visible() || !opts.isCurrent()) return false;
    if (!active) { try { draw(); } catch (error) { fault("render_failed"); return false; } }
    return true;
  }
  function diagnostics() { return { frames: drawnFrames, particles: particles, objects: objects, pixels: backingPixels, regions: regions, active: active, failedModules: Object.keys(failedModules),
    decor: { lamps: decorCounts.lamps, icicles: decorCounts.icicles, campfire: decorCounts.campfire, visitors: decorCounts.visitors },
    /* W4·A04：渲染档与逐层出画计数（与 GPU 的 getStats 同口径；加法键）。 */
    snowDetail: detailLevel, foregroundFlakes: fgCounts,
    flakeLayers: drawCounts ? [drawCounts.far || 0, drawCounts.mid || 0, drawCounts.near || 0] : [0, 0, 0] }; }
  function setAppearance(value) {
    if (disposed || !host || (value !== "dark" && value !== "light")) return false;
    host.appearance = value;
    return redraw();
  }
  return { mount: mount, park: park, suspend: suspend, resume: resume, updateHost: updateHost,
    dispose: dispose, redraw: redraw, setAppearance: setAppearance, diagnostics: diagnostics };
}
