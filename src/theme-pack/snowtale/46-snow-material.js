/* ── SnowFX 5.2 R2 · 积雪材质与光照的单一来源（46-snow-material） ──
 * 两条后端（41 的 GLSL 模板与 47 的 Canvas2D 画法）与丘层派生（27）共用的同一组材质阈值。
 * 为什么在 R2 收拢：色带深度（5／16／14／44·55）、光照方向与系数、接触带宽度、薄层阈值此前在
 * GLSL 与 Canvas2D 里各写一份硬编码，两边改一边就漂移。46 是权威：
 *   · Canvas2D（47）与丘层派生（27）直接读本表；
 *   · GLSL 模板（41）的既有行被 theme-snowfx-41-render 的正则钉住字面量文本，不能换成占位符——
 *     由 theme-snowfx-52r2-material 的对账用例钉「模板字面量 ＝ 本表」；模板新增项（曲率 AO、
 *     断面、风纹、层材质）经 raxSnowGlslVariant 的占位符替换引用本表（41 缺席本分片时用它的
 *     RAX_SNOW_MAT_FALLBACK，回退表与本表逐键相同，同样由测试钉住）。
 * 纯数据＋纯函数，顶层无副作用；分片按文件名序拼进同一 IIFE 作用域。 */
var RAX_SNOW_MAT = {
  /* 距顶面的色带深度（px，与世界尺度绑定，丘再高色带不拉伸）：0–5 顶部新雪、5–16 松散层、
   * 14 起压实层、55 饱和（GLSL 既有口径；Canvas2D 的压实末档用 depthPackFar 的 44px 档——
   * 见 47 的 PACK_TIERS，同一权威的两段表达）。 */
  depthTop: 5,
  depthMid: 16,
  depthPack: 14,
  depthPackFar: 55,
  /* 光照：方向光自左上、带 z 分量（平面也受光）；环境光＋漫反射系数（GLSL：light = 0.70 + 0.46·ndl）。 */
  lightDir: [-0.52, -0.62, 0.58],
  lightAmbient: 0.70,
  lightDiffuse: 0.46,
  /* 薄雪阈值（px）：不足 1.8px 的部分不透明度停在 thinAlpha（两后端同值）。 */
  thin: 1.8,
  /* 接触带：宽度＝clamp(厚度×scale, min, max)，smoothstep(edge0, edge1, 厚度) 起效（GLSL 与 Canvas 同式）。 */
  contact: { scale: 0.14, min: 2.0, max: 9.0, edge0: 0.8, edge1: 3.0 },
  /* 坡向明暗（Canvas2D）：SnowFX 5.2 R4 起是「相对 GLSL 等式的强度」——1＝与 WebGL 同式同强：受光／背光的目标色由 39 的
   * raxSnowFormLight 按本表的 form／light* 算出，随深度的衰减按 form.fade0／fade1 分带（旧 11 内联画法的 SHADE 也读本项）。
   * 旧值 0.11 是一档独立的 alpha 权重：Canvas2D 的坡向明暗只有 WebGL 的几分之一，整座丘读作平涂。 */
  slopeShade: 1.0,
  /* 曲率（d²h/dx²，顶点属性 aSnowMat.x 下传）：凹（坡脚、坑）做局部遮蔽，凸（丘顶、脊）微微提亮。
   * 量级：PCHIP 解析斜率在 ≤3.5px 采样下的二阶差分，典型 0.02–0.3 ／px。 */
  curvatureAo: 0.18,
  curvatureLight: 0.055,
  /* 新鲜断面（aSnowMat.y 下传 0..1）：稍深的内部阴影权重、颗粒抑制。 */
  cut: { shade: 0.38, grainKill: 0.55, fade: 22.0 },
  /* 风纹／雪波纹（sastrugi）：沿风向各向异性拉长的低对比细纹（x 频率低＝沿风向拉长），
   * 世界锚定，随 uTime·uWind·drift 极慢漂移（只动 uniform，静态雪面零上传）。
   * SnowFX 5.2 R3：freqX 0.11→0.035（波长 9px→≈28px，真的沿风拉长）、gain 0.028→0.018——旧 9px 波长在丘坡上读作一排短竖痕。 */
  sastrugi: { gain: 0.018, freqX: 0.035, freqY: 0.45, drift: 0.004 },
  /* 丘层（27 派生的背景／前景纯视觉层）材质：backMix＝背景色向中调靠拢的比例（远、低对比）、
   * backAlpha＝整体透明度乘子、frontGrain＝前景颗粒放大。 */
  layer: { backAlpha: 0.92, backMix: 0.45, frontGrain: 1.12, backCool: [0.94, 0.97, 1.05] },
  /* 背景层派生：back ≤ k×窗口主高最大（窗口 windowPx），再减 lift 让薄雪地面不出背景。 */
  dune: { k: 0.7, windowPx: 75, lift: 2.5 },
  /* 前景层派生：front ≤ maxPx、主体厚度 < minMain 归零、且 ≤ main−gap（挖坑贯通处不覆盖坑洞）。 */
  frontCap: { maxPx: 14, minMain: 2.5, gap: 1.5 },
  /* SnowFX 5.2 R2 复核（2026-12-25 首轮预览后）：坡向明暗走全高——gain＝斜率→受光度的放大（vSlope＝dh/dx，
   * >0 坡面朝左上受光）；lightLo＋lightGain·受光度乘在 light 上；tint＝背光侧冷灰权重。丘作为整体有了受光面
   * 与背光面，不再是「上白下蓝的竖向渐变色块」。 */
  /* 复核二（2026-12-25 预览对照）：坡向明暗只贴雪面、随距顶深度衰减（fade0 内全强、fade1 处归零）——走全高时每个坡段在
   * 立面上是一根竖向色柱；着色坡度取 ±slopePx 宽窗的中心差分（丘顶拐角的受光→背光过渡铺开，不再是一条竖向接缝）。
   * SnowFX 5.2 R3 · 纯净新雪：depthMix＝坡向明暗在雪面保留的比例——GLSL 写成 mix(1.0, 受光项, depthMix·formW)，
   * 顶下 fade0 内保留受光面／背光面的体积关系，深处整体归 1（漫射环境光），坡向、曲率 AO、背光冷色都不再逐列贯穿厚雪。 */
  form: { gain: 1.1, lightLo: 0.88, lightGain: 0.24, tint: 0.42, fade0: 6, fade1: 26, slopePx: 14, depthMix: 0.55 },
  /* 压实层收饱和：冷灰蓝按这个比例向同亮度的近灰收（压实读作「更实、更冷」，不是「更蓝」）。
   * SnowFX 5.2 R3：0.34→0.16——配更亮的 bot 色（39），压实层保持「略偏冰蓝」，不再收成水泥灰。 */
  packDesat: 0.16,
  /* 微晶软圆点：半径 r0＋r1·哈希（CSS px）；旧写法整格点亮，2px 方块读作像素噪点。 */
  glint: { r0: 0.16, r1: 0.24 },
  /* 层理：水平沉积层。SnowFX 5.2 R3：fx＝沿水平方向的频率（0.035 → ≈28px 一层，横向拉长）、fy＝离地高度方向的频率
   * （0.09 → ≈11px 一层）；GLSL 采样 (surfUV.x·fx, surfUV.y·fy)——y 取离地高度而不是距顶深度，层理不跟随陡坡轮廓拉出竖纹。 */
  strata: { fx: 0.035, fy: 0.09 }
};
