/* Volume-shaded GPU snow pile mesh. The display contour, palettes, material look and contact list live in
 * 39-snow-display.js so the Canvas2D backend draws the very same lines. Strictly read-only on physical
 * Float64Array heights; never mutates physics. */

/* ---- Material (SnowFX v2 · CP2b) ----
 * One fragment body, two GLSL versions generated from it so each is compiled on its own:
 *   ES 300 (WebGL2): in/out + finalColor, fwidth anti-aliasing.
 *   ES 100 (WebGL1): attribute/varying + gl_FragColor, uniform-width anti-aliasing (fwidth needs
 *   OES_standard_derivatives there, declared before any non-preprocessor token — the Pixi program
 *   wrapper leaves no room for that line, so the 1.00 variant never asks for derivatives).
 * Look: thin snow is semi-transparent, thick snow turns colder toward its base (normalised depth
 * drives it), the bright top edge is narrow and strictly inside the snow, dark UI glows less and
 * light UI gets a stronger separation along the bottom edge. The wide warm-gold rim is gone. */

/* ── SnowFX 5.2 R2 · 材质常量单一来源在 46-snow-material（RAX_SNOW_MAT）──
 * GLSL 模板的既有行被 theme-snowfx-41-render 的正则钉住字面量文本（smoothstep(14.0, 55.0 等），
 * 不能换成占位符——模板新增项（曲率 AO、新鲜断面、风纹、丘层）经 raxSnowGlslVariant 的占位符
 * 替换引用 46；旧夹具只装 39＋41 时缺席，回退到这份内建表（逐键值与 46 相同，
 * theme-snowfx-52r2-material 对账钉住）。 */
var RAX_SNOW_MAT_FALLBACK = {
  /* SnowFX 5.2 R2 视觉轮补齐：与 46 逐键相同（含 GLSL 不直接消费、由 27／47 读的键）——
   * 单源契约是「两表键集相同」，只收录 GLSL 用到的键会让 46 新增键时回退表静默落后。 */
  depthTop: 5,
  depthMid: 16,
  depthPack: 14,
  depthPackFar: 55,
  lightDir: [-0.52, -0.62, 0.58],
  lightAmbient: 0.70,
  lightDiffuse: 0.46,
  thin: 1.8,
  contact: { scale: 0.14, min: 2.0, max: 9.0, edge0: 0.8, edge1: 3.0 },
  slopeShade: 0.11,
  curvatureAo: 0.18,
  curvatureLight: 0.055,
  cut: { shade: 0.38, grainKill: 0.55, fade: 22.0 },
  sastrugi: { gain: 0.028, freqX: 0.11, freqY: 0.45, drift: 0.004 },
  layer: { backAlpha: 0.92, backMix: 0.45, frontGrain: 1.12, backCool: [0.94, 0.97, 1.05] },
  dune: { k: 0.7, windowPx: 75, lift: 2.5 },
  frontCap: { maxPx: 14, minMain: 2.5, gap: 1.5 },
  /* SnowFX 5.2 R2 复核新增：坡向明暗走全高（gain＝斜率→受光度的放大；lightLo＋lightGain·受光度；tint＝背光侧冷灰权重）、
   * 压实层收饱和（packDesat）、微晶软圆点半径（r0＋r1·哈希，CSS px）。 */
  form: { gain: 1.1, lightLo: 0.88, lightGain: 0.24, tint: 0.42, fade0: 6, fade1: 26, slopePx: 14 },
  packDesat: 0.34,
  glint: { r0: 0.16, r1: 0.24 },
  strata: { fy: 0.09 }
};
function raxSnowMatValue(path, dflt) {
  var m = typeof RAX_SNOW_MAT === "object" && RAX_SNOW_MAT ? RAX_SNOW_MAT : RAX_SNOW_MAT_FALLBACK;
  var v = m, parts = String(path).split(".");
  for (var i = 0; i < parts.length && v; i++) v = v[parts[i]];
  return v === undefined || v === null ? dflt : v;
}

var RAX_SNOW_MESH_VERT_BODY = [
  "@PRECISION@",
  "@IN@ vec2 aPosition;",
  "@IN@ vec4 aSnowData;",
  "@IN@ vec2 aSnowExtra;",          /* (thickness / maxDepth, 密度×压实, 缺省 1) */
  "uniform mat3 uProjectionMatrix;",
  "uniform mat3 uWorldTransformMatrix;",
  "uniform mat3 uTransformMatrix;",
  "@OUT@ float vTopY;",
  "@OUT@ float vBaseY;",
  "@OUT@ float vSlope;",
  "@OUT@ float vLocalX;",
  "@OUT@ float vWorldY;",
  "@OUT@ float vDepth;",
  "@OUT@ float vDensity;",
  "@OUT@ float vCurv;",
  "@OUT@ float vCut;",
  "void main() {",
  "  vTopY = aSnowData.x;",
  "  vBaseY = aSnowData.y;",
  "  vSlope = aSnowData.z;",
  /* SnowFX 5.2 R2：aSnowData.w 改带「曲率＋新鲜断面」的定点打包值（CPU 算好，见 update 的 matP），
   * 噪声锚定的横向坐标直接用世界 x（aPosition.x）——不新增顶点属性：实测 vendored Pixi 8.23 在本机
   * ANGLE 上「一个 Buffer 被两个属性共用」会让每次 drawElements 报 GL_INVALID_OPERATION、整片雪面
   * 静默消失（真 Chrome 探针复现；独立第 4 属性缓冲可行，但会破坏 S3「每面 3 个顶点缓冲」契约）。
   * 打包：matP＝(curv＋1.5)×64 四舍五入 ×256 ＋ cut×128 四舍五入，整数 <2²⁴ float32 精确。 */
  "  vLocalX = aPosition.x;",
  "  vWorldY = aPosition.y;",
  "  vDepth = aSnowExtra.x;",
  "  vDensity = aSnowExtra.y;",
  "  float matQ = floor(aSnowData.w / 256.0);",
  "  vCurv = matQ / 64.0 - 1.5;",
  "  vCut = (aSnowData.w - matQ * 256.0) / 128.0;",
  "  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;",
  "  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);",
  "}"
].join("\n");
var RAX_SNOW_MESH_FRAG_BODY = [
  "@PRECISION@",
  "@IN@ float vTopY;",
  "@IN@ float vBaseY;",
  "@IN@ float vSlope;",
  "@IN@ float vLocalX;",
  "@IN@ float vWorldY;",
  "@IN@ float vDepth;",
  "@IN@ float vDensity;",
  "@IN@ float vCurv;",              /* SnowFX 5.2 R2：曲率 d²h/dx²（顶点差分下传） */
  "@IN@ float vCut;",               /* SnowFX 5.2 R2：新鲜断面 0..1 */
  "uniform vec3 uTopColor;",
  "uniform vec3 uMidColor;",
  "uniform vec3 uBotColor;",
  "uniform vec3 uContactColor;",
  "uniform vec4 uParams;",          /* (aaPx, contactStrength, grainStrength, isLight) */
  "uniform vec4 uLook;",            /* (edgePx, edgeStrength, thinAlpha, glow) */
  "uniform float uTime;",           /* SnowFX 4.1 · F3：唯一动态 uniform，只驱动微晶闪烁（见 crystalGlint） */
  "uniform float uWind;",           /* SnowFX 5.2 R2：共享风场的横向风（px/s，可为负）——只驱动风纹漂移相位 */
  "uniform vec3 uLightDir;",        /* SnowFX 5.2 R2：方向光方向（单一来源 46-snow-material.lightDir） */
  "uniform vec4 uLayer;",           /* SnowFX 5.2 R2：丘层模式 (mode 0主体/1背景/2前景, alphaMul, backMix, detail) */
  "@OUTCOLOR@",
  "float hash21(vec2 p) {",
  "  p = fract(p * vec2(123.34, 456.21));",
  "  p += dot(p, p + 45.32);",
  "  return fract(p.x * p.y);",
  "}",
  "float vnoise(vec2 p) {",
  "  vec2 i = floor(p), f = fract(p);",
  "  vec2 u = f * f * (3.0 - 2.0 * f);",
  "  float a = hash21(i);",
  "  float b = hash21(i + vec2(1.0, 0.0));",
  "  float c = hash21(i + vec2(0.0, 1.0));",
  "  float d = hash21(i + vec2(1.0, 1.0));",
  "  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);",
  "}",
  "void main() {",
  "  float thick = max(0.0, vBaseY - vTopY);",
  "  if (thick <= 0.01) discard;",
  "  float aa = @AA@;",
  "  float topCov = smoothstep(-aa, aa, vWorldY - vTopY);",
  "  float botCov = 1.0 - smoothstep(-aa * 0.4, aa * 0.8, vWorldY - vBaseY);",
  "  float thinFade = clamp(thick / 1.8, 0.0, 1.0);",
  "  float cov = topCov * botCov * smoothstep(0.0, 0.65, thick);",
  "  if (cov <= 0.002) discard;",
  "  /* SnowFX 5.2 · 雪体材质五层（第十一节 C）：按「距顶面的绝对深度（px）」分层——与世界尺度绑定，丘再高色带也不拉伸",
  "     （旧版按相对厚度 v 归一化，100px 的丘把 30px 的色带拉成一张幕布）。",
  "       0–1.5px 顶缘亮边（crest，见下）｜0–6px 顶部新雪（最亮）｜6–18px 松散积雪（top→mid）",
  "       >14px  压实雪层（mid→bot，55px 深处饱和；压实度越高越早出现）｜底部 接触层（AO）。 */",
  "  float distTop = max(0.0, vWorldY - vTopY);",
  "  float v = clamp(distTop / max(thick, 0.5), 0.0, 1.0);",   /* 相对深度：只给颗粒／微晶的「近表层」权重用，不进色带 */
  "  vec3 snow = uTopColor;",
  "  snow = mix(snow, uMidColor, smoothstep(5.0, 16.0, distTop));",
  "  float pack = clamp(vDensity * 0.5, 0.0, 1.0);",
  "  snow = mix(snow, uBotColor, smoothstep(14.0, 55.0, distTop) * (0.75 + 0.25 * pack));",
  "  snow = mix(snow, uBotColor, clamp(pack - 0.25, 0.0, 1.0) * smoothstep(4.0, 20.0, distTop) * 0.45);",
  "  /* SnowFX 5.2 R2 复核：压实层的冷灰蓝收三成饱和、略压明度——旧观感下半段是一整块蓝灰幕布；压实读作「更实、更冷」，不是「更蓝」。 */",
  "  float packBand = smoothstep(@M_DEPTH_PACK@, @M_DEPTH_PACK_FAR@, distTop);",
  "  snow = mix(snow, vec3(dot(snow, vec3(0.30, 0.59, 0.11))) * vec3(0.96, 0.985, 1.03), packBand * @M_PACK_DESAT@);",
  "  /* SnowFX 5.2 R2 · 丘层（背景＝更远：色向中调靠拢＋大气冷却乘子；前景在光照段加颗粒与顶亮）。",
  "     uLayer＝(mode, alphaMul, backMix, detail)；mode 是常量 uniform，分支在编译期可折叠、零逐帧成本。 */",
  "  float isBack = step(0.5, uLayer.x) * (1.0 - step(1.5, uLayer.x));",
  "  float isFront = step(1.5, uLayer.x);",
  "  snow = mix(snow, mix(snow, uMidColor, @M_LAYER_MIX@), isBack);",
  "  snow *= mix(vec3(1.0), @M_LAYER_COOL@, isBack);",
  "  /* Surface coordinates are anchored to the snow body (world x along the pile, height above base):",
  "     every noise term below is static in this frame — uTime never enters the geometry noise. */",
  "  vec2 surfUV = vec2(vLocalX, vWorldY - vBaseY);",
  "  /* 光照（第十一节 D）：近似法线＝显示高度场的解析梯度（vSlope＝PCHIP 一阶导）＋微观颗粒＋宏观起伏（大尺度雪包的",
  "     遮挡近似）；方向光自左上、带 z 分量（平面也受光），冷色环境光托底。宏观项同时给环境光遮蔽：低洼处变暗。 */",
  "  float microNX = (vnoise(surfUV * 0.9 + vec2(3.1, 7.7)) - 0.5) * 2.0;",
  "  float macroN = (vnoise(surfUV * 0.055 + vec2(0.43, 0.17)) - 0.5) * 2.0;",
  "  float macroN2 = (vnoise(surfUV * 0.055 + vec2(0.47, 0.17)) - 0.5) * 2.0;",
  "  float macroRaw = (vnoise(surfUV * 0.055 + vec2(31.0, 5.0)) - 0.5) * 2.0;",
  "  vec2 n2 = vec2(-vSlope * 0.9 - microNX * 0.16 - (macroN2 - macroN) * 0.6, -1.0);",
  "  vec3 N = normalize(vec3(n2.x, n2.y, 0.72));",
  "  vec3 L = normalize(uLightDir);",
  "  float ndl = clamp(dot(N, L), 0.0, 1.0);",
  "  float light = 0.70 + 0.46 * ndl;",
  "  /* SnowFX 5.2 R2 复核：坡向明暗走全高——受光坡（坡面朝左上，vSlope＝dh/dx>0）提亮、背光坡压暗，随厚度渐入、不随噪声抖：",
  "     丘作为整体有了受光面与背光面，不再是「上白下蓝的竖向渐变色块」。 */",
  "  float facing = clamp(0.5 + vSlope * @M_FORM_GAIN@, 0.0, 1.0);",
  "  float faceW = smoothstep(1.5, 7.0, thick);",
  /* SnowFX 5.2 R2 复核二（预览对照实证）：坡向明暗只贴雪面、随距顶深度衰减——「走全高」时每个坡段在立面上是一根
     竖向色柱（宽约一个坡段），丘肩／鞍部一多就读作一排竖褶（幕帘）；真实雪坡的受光差只在近表层最强，往里由天空环境光接手。
     formW＝1（顶下 fade0 内）→ 0（fade1 处）；丘顶拐角另有宽窗坡度（CPU 的 slopeAt）把受光→背光的过渡铺开。 */
  "  float formW = faceW * (1.0 - smoothstep(@M_FORM_FADE0@, @M_FORM_FADE1@, distTop));",
  "  light *= 1.0 + (@M_FORM_LIGHT_LO@ + @M_FORM_LIGHT_GAIN@ * facing - 1.0) * formW;",
  "  float ao = 1.0 - 0.18 * (1.0 - smoothstep(-0.55, 0.45, macroRaw));",
  "  /* SnowFX 5.2 R2 · 曲率项（ES100 没有导数，d²h/dx² 在 CPU 按 PCHIP 斜率差分算好随顶点下传）：",
  "     凹（坡脚、坑、凹陷）局部遮蔽，凸（丘顶、脊）微微提亮——凹陷处沉下去、脊线浮出来。 */",
  "  float concave = smoothstep(0.02, 0.35, vCurv);",
  "  float convex = smoothstep(0.04, 0.5, -vCurv);",
  "  ao *= 1.0 - @M_CURV_AO@ * concave;",
  "  light += @M_CURV_LIGHT@ * convex;",
  "  light = mix(light, mix(light, 0.86, 0.55), isBack);   /* 背景层受光对比更低（大气透视） */",
  "  /* 背光边缘：背向光源的坡面（法线朝右）给一道冷色天光边，坡面转角逐像素可见。 */",
  "  float leeward = clamp(n2.x * 0.9, 0.0, 1.0) * smoothstep(1.5, 6.0, thick);",
  "  /* 背光面偏冷（天光）：受光面暖白、背光面冷灰，坡向逐像素可读。 */",
  "  snow = mix(snow, snow * vec3(0.90, 0.94, 1.06), (1.0 - ndl) * 0.55 * smoothstep(1.5, 6.0, thick));",
  "  snow = mix(snow, snow * vec3(0.93, 0.955, 1.03), (1.0 - facing) * @M_FORM_TINT@ * formW);",
  "  snow = snow * (light * ao) + vec3(0.035, 0.05, 0.08) * leeward;",
  "  /* 次表面散射近似：薄雪透光偏暖，受光面更强。 */",
  "  float sss = (1.0 - smoothstep(0.0, 4.0, thick)) * (0.35 + 0.65 * ndl);",
  "  snow += vec3(0.085, 0.055, 0.02) * sss * (0.6 + 0.4 * uLook.w);",
  "  /* 压实雪的微弱光泽：压实度高、厚度大处沿深度有柔和的层理反光（沉积纹理，世界坐标、不含 uTime）。 */",
  "  /* SnowFX 5.2 R2 复核：层理是水平沉积层——x 方向细、深度方向粗（旧写法反过来，读作一排竖向条纹）。 */",
  "  float strata = (vnoise(vec2(surfUV.x * 0.55 + 7.0, distTop * @M_STRATA_FY@)) - 0.5) * 2.0;",
  "  snow += vec3(0.02, 0.024, 0.03) * strata * smoothstep(12.0, 30.0, distTop) * (0.4 + 0.6 * pack);",
  "  float gloss = (0.25 + 0.75 * smoothstep(1.5, 6.0, thick)) * (0.55 + 0.45 * pack);",
  "  /* SnowFX 5.2 R2 · 新鲜断面（freshCut 随顶点下传，物理层随落雪衰减、脏面重传一起走）：稍深的内部阴影",
  "     贴在顶下、向下渐弱；颗粒在断面处被抑制（细切面比松散雪更实）。静态雪面不重传，零上传不破。 */",
  "  float cutF = clamp(vCut, 0.0, 1.0);",
  "  float cutBand = cutF * smoothstep(0.0, 1.2, distTop) * (1.0 - smoothstep(@M_CUT_FADE@ * 0.35, @M_CUT_FADE@, distTop));",
  "  snow = mix(snow, snow * vec3(0.87, 0.91, 1.0), cutBand * @M_CUT_SHADE@);",
  "  /* Narrow bright top edge, strictly inside the snow (distTop >= 0), scaled by the theme glow. */",
  "  float crest = (1.0 - smoothstep(0.0, uLook.x, distTop)) * smoothstep(0.6, 1.4, thick) * thinFade * uLook.y * uLook.w * (1.0 - 0.55 * isBack);",
  "  snow = mix(snow, min(vec3(1.0), uTopColor + vec3(0.03)), crest);",
  "  /* 光泽顶缘下的柔和高光带：压实／湿度越高越亮越宽（仍严格在雪内、无塑料锐反射）。 */",
  "  float sheen = (1.0 - smoothstep(0.0, 1.6 + 2.4 * gloss, distTop)) * smoothstep(0.6, 1.4, thick) * thinFade;",
  "  snow = mix(snow, min(vec3(1.0), uTopColor + vec3(0.02)), sheen * (0.10 + 0.16 * gloss));",
  "  float distBot = max(0.0, vBaseY - vWorldY);",
  "  /* 接触层：底部环境光遮蔽——宽度随厚度（丘体比薄雪宽得多），这是「视觉重量」的主要来源。 */",
  "  float contactW = clamp(thick * 0.14, 2.0, 9.0);",
  "  float contactMask = (1.0 - smoothstep(0.0, contactW, distBot)) * smoothstep(0.8, 3.0, thick) * (1.0 - 0.45 * isBack);",
  "  snow = mix(snow, uContactColor, contactMask * uParams.y * 1.25);",
  "  /* SnowFX 5.2 R2 复核：前景层（主体前的一层松散新雪包，高度 ≤ 主体−1.5px）——顶缘亮边更亮、背光侧压一道冷灰，",
  "     小雪包的体积读得出来；主体层与背景层不受这两句影响（isFront＝0）。 */",
  "  float frontCrest = isFront * (1.0 - smoothstep(0.0, 1.3, distTop)) * smoothstep(0.6, 1.6, thick) * thinFade;",
  "  snow = mix(snow, min(vec3(1.0), uTopColor + vec3(0.05)), frontCrest * 0.6);",
  "  snow = mix(snow, snow * vec3(0.90, 0.935, 1.02), isFront * (1.0 - facing) * 0.55 * smoothstep(0.8, 3.0, thick));",
  "  vec3 col = snow;",
  "  /* Light-UI top silhouette separation: ultra-thin cool skylight rim so white snow reads on white */",
  "  float lightRim = uParams.w * (1.0 - smoothstep(0.0, 1.35, distTop)) * thinFade;",
  "  col = mix(col, uContactColor, lightRim * 0.52);",
  "  /* Stable surface-bound fine snow grain + gentle macro mottling (zero frame jitter) */",
  "  float fine = (vnoise(surfUV * 0.42) - 0.5) * 2.0;",
  "  float macro = (vnoise(surfUV * 0.075 + vec2(17.3, 9.1)) - 0.5) * 2.0;",
  "  float dust = (vnoise(surfUV * 1.7 + vec2(3.7, 1.9)) - 0.5) * 2.0;",   /* SnowFX 5.2 R2 复核：0.6px 细粉一档；大块云斑（13px）权重减半——读作雪粉不是抹痕 */
  "  float grain = (fine * 0.5 + dust * 0.28 + macro * 0.22) * uParams.z * thinFade * (0.35 + 0.65 * v) * (1.0 - @M_CUT_KILL@ * cutF) * (1.0 + (@M_LAYER_GRAIN@ - 1.0) * isFront);",
  "  col = clamp(col + vec3(grain * 0.85, grain * 0.92, grain), 0.0, 1.0);",
  "  /* SnowFX 5.2 R2 · 风纹（sastrugi）：沿风向各向异性拉长的低对比细纹（x 频率低＝沿风拉长），世界锚定；",
  "     漂移＝uTime·uWind·drift 单独成句——几何噪声本身不含 uTime（F3 判据），uWind≈0 时纹停住在原地。",
  "     只写 uniform：静态雪面零上传不破。质量档 ≥2 时 uLayer.w＝0 整段关闭。 */",
  "  float sasDrift = uTime * @M_SAS_DRIFT@ * uWind;",
  "  /* SnowFX 5.2 R2 复核：风纹是雪面沿风向的细纹——只沿 x 变化、只贴着雪面（顶下 2–9px 渐隐）；旧写法在深度方向也拉高频，",
  "     立面上读作一排竖向条纹。漂移项照旧只经 uTime·uWind。 */",
  "  float sas = (vnoise(vec2(surfUV.x * @M_SAS_FX@ + sasDrift, 3.7)) - 0.5) * 2.0;",
  "  float sasMask = smoothstep(1.5, 8.0, thick) * (0.35 + 0.65 * (1.0 - v)) * (1.0 - smoothstep(2.0, 9.0, distTop)) * thinFade * uLayer.w * (1.0 - 0.6 * isBack) * (1.0 - 0.8 * cutF);",
  "  col += vec3(sas * @M_SAS_GAIN@ * sasMask * (0.7 + 0.6 * gloss));",
  "  /* Powdery top-crust micro-roughness + cool moonlit edge lift (static, zero uTime, no sin) */",
  "  float crustBand = (1.0 - smoothstep(0.0, 2.8, distTop)) * thinFade;",
  "  float crustN = (vnoise(vec2(surfUV.x * 1.15, distTop * 1.4 + 4.3)) - 0.5) * 2.0;",
  "  col = clamp(col + vec3(0.022, 0.028, 0.036) * crustN * crustBand, 0.0, 1.0);",
  "  float moonRim = (1.0 - smoothstep(0.0, 1.6, distTop)) * (1.0 - uParams.w) * thinFade * smoothstep(1.5, 5.0, thick);",
  "  col = mix(col, min(vec3(1.0), vec3(0.93, 0.96, 1.02)), moonRim * 0.34);",
  "  /* SnowFX 4.1 · F3：稀疏微晶反光——锚定雪体的稀疏亮格只在近表层出现，uTime 以极慢频率驱动",
  "     crystalGlint 闪烁（这是片元里 sin( 的唯一出现处，也只改颜色、永不触发网格／纹理重建）。 */",
  "  vec2 glintCell = floor(surfUV * 0.5);",
  "  float sparkleSeed = hash21(glintCell + vec2(31.7, 11.3));",
  "  /* SnowFX 5.2 R2 复核：微晶是「格内一颗软圆点」——旧写法整格点亮，2px 方块读作像素噪点。点心／半径随哈希，",
  "     边缘按一个设备像素抗锯齿（ES300 取屏幕导数，ES100 取 uParams.x）。 */",
  "  vec2 glintOff = vec2(hash21(glintCell + vec2(5.3, 9.1)), hash21(glintCell + vec2(17.7, 3.3))) * 0.5 + 0.25;",
  "  float glintR = @M_GLINT_R0@ + @M_GLINT_R1@ * hash21(glintCell + vec2(2.9, 23.4));",
  "  float glintD = length(fract(surfUV * 0.5) - glintOff);",
  "  float glintAA = @AA_G@;",
  "  float glintDot = 1.0 - smoothstep(glintR - glintAA, glintR + glintAA, glintD);",
  "  float crystalGlint = step(0.965, sparkleSeed) * glintDot * (1.0 - v) * (1.0 - v) * thinFade;",
  "  float shimmer = 0.5 + 0.5 * sin(uTime * 0.55 + sparkleSeed * 6.283);",
  "  col += vec3(0.30, 0.34, 0.38) * crystalGlint * shimmer * (0.5 + 0.8 * gloss) * (1.0 - isBack) * uLayer.w * (1.0 - 0.8 * cutF);",
  "  /* Thin snow is semi-transparent; the body turns opaque once it is a couple of pixels thick. */",
  "  float alpha = cov * mix(uLook.z, 0.985, smoothstep(0.0, 2.5, thick)) * uLayer.y;",
  "  @COLOR@ = vec4(col * alpha, alpha);",
  "}"
].join("\n");

/* Build one GLSL version. ES 300 text always carries its `#version 300 es` header: standalone pre-compiles need
 * it, and so does Pixi — its program wrapper (vendored 8.23.0 GlProgram) switches to ES 3.00 mode exactly when the
 * fragment source contains that header; without it Pixi compiles the text as GLSL ES 1.00 with `#define in varying`
 * and `fwidth` fails to compile (seen on the real host: "Could not initialize shader", piles vanished). The ES 100
 * text is header-less on purpose so Pixi adds its GL_ES defines on WebGL1. */
function raxSnowGlslVariant(es300, versioned) {
  var header = es300 && versioned ? "#version 300 es\n" : "";
  /* SnowFX 5.2 R2：模板新增项的常量从 46-snow-material（RAX_SNOW_MAT）解析进文本——46 缺席（旧夹具）
   * 时 raxSnowMatValue 回退内建表。数值以定点文本进 GLSL（toFixed(4)），两套版本同值。
   * 各 mv("键", 值) 的第二参只在两张表都缺这个键时才生效——它不是「当前取值」；字面量与 46 逐项相同，
   * 由 theme-snowfx-52r2-material 对账（终审：此前有 7 个兜底字面量落后于 46，读代码会误以为它们在生效）。 */
  function mv(path, dflt) { return String(Number(raxSnowMatValue(path, dflt)).toFixed(4)); }
  var cool = raxSnowMatValue("layer.backCool", RAX_SNOW_MAT_FALLBACK.layer.backCool);
  var coolVec = "vec3(" + Number(cool[0]).toFixed(2) + ", " + Number(cool[1]).toFixed(2) + ", " + Number(cool[2]).toFixed(2) + ")";
  var vert = RAX_SNOW_MESH_VERT_BODY.replace(/@PRECISION@/g, "precision highp float;").replace(/@IN@/g, es300 ? "in" : "attribute").replace(/@OUT@/g, es300 ? "out" : "varying");
  var frag = RAX_SNOW_MESH_FRAG_BODY.replace(/@PRECISION@/g, "precision highp float;").replace(/@IN@/g, es300 ? "in" : "varying").replace(/@OUTCOLOR@/g, es300 ? "out vec4 finalColor;" : "")
    .replace(/@AA@/g, es300 ? "max(fwidth(vWorldY) * 0.75, 0.35)" : "max(uParams.x, 0.35)")
    .replace(/@AA_G@/g, es300 ? "max(fwidth(glintD) * 0.75, 0.04)" : "max(uParams.x * 0.5, 0.04)")
    .replace(/@COLOR@/g, es300 ? "finalColor" : "gl_FragColor")
    .replace(/@M_CURV_AO@/g, mv("curvatureAo", 0.18))
    .replace(/@M_CURV_LIGHT@/g, mv("curvatureLight", 0.055))
    .replace(/@M_CUT_SHADE@/g, mv("cut.shade", 0.38))
    .replace(/@M_CUT_KILL@/g, mv("cut.grainKill", 0.55))
    .replace(/@M_CUT_FADE@/g, mv("cut.fade", 22.0))
    .replace(/@M_SAS_GAIN@/g, mv("sastrugi.gain", 0.028))
    .replace(/@M_SAS_FX@/g, mv("sastrugi.freqX", 0.11))
    .replace(/@M_SAS_FY@/g, mv("sastrugi.freqY", 0.45))
    .replace(/@M_SAS_DRIFT@/g, mv("sastrugi.drift", 0.004))
    .replace(/@M_LAYER_MIX@/g, mv("layer.backMix", 0.45))
    .replace(/@M_LAYER_GRAIN@/g, mv("layer.frontGrain", 1.12))
    .replace(/@M_LAYER_COOL@/g, coolVec)
    /* SnowFX 5.2 R2 复核新增项（坡向明暗走全高、压实层收饱和、微晶软圆点）：同样从 46 解析进文本。 */
    .replace(/@M_DEPTH_PACK@/g, mv("depthPack", 14))
    .replace(/@M_DEPTH_PACK_FAR@/g, mv("depthPackFar", 55))
    .replace(/@M_PACK_DESAT@/g, mv("packDesat", 0.34))
    .replace(/@M_FORM_GAIN@/g, mv("form.gain", 1.1))
    .replace(/@M_FORM_LIGHT_LO@/g, mv("form.lightLo", 0.88))
    .replace(/@M_FORM_LIGHT_GAIN@/g, mv("form.lightGain", 0.24))
    .replace(/@M_FORM_TINT@/g, mv("form.tint", 0.42))
    .replace(/@M_FORM_FADE0@/g, mv("form.fade0", 6))
    .replace(/@M_FORM_FADE1@/g, mv("form.fade1", 26))
    .replace(/@M_GLINT_R0@/g, mv("glint.r0", 0.16))
    .replace(/@M_GLINT_R1@/g, mv("glint.r1", 0.24))
    .replace(/@M_STRATA_FY@/g, mv("strata.fy", 0.09));
  return { vertex: header + vert, fragment: header + frag };
}

/* Compile + link the standalone variant on a live GL context without touching pipeline state
 * (no bind / useProgram; the program is deleted again). Used before the first Mesh is created so a
 * shader that fails on this driver falls back to Graphics instead of drawing nothing. */
/* The exact text Pixi will hand to the driver (mirrors vendored 8.23.0 GlProgram: strip the user's version line,
 * prepend the requested precision unless the source starts with one, name the program, add the GL_ES defines only
 * in ES 1.00 mode, re-insert the version first in ES 3.00 mode). Pre-compiling this text is what makes the
 * fallback decision trustworthy. */
function raxSnowPixiProgramText(variant, es300) {
  function one(text, kind) {
    var body = text.replace("#version 300 es", "");
    var prefix = body.indexOf("precision") === 0 ? "" : "precision mediump float;\n";
    var defines = es300 ? "" : "#ifdef GL_ES\n" + (kind === "fragment" ? "#define in varying\n#define finalColor gl_FragColor\n#define texture texture2D\n" : "#define in attribute\n#define out varying\n") + "#endif\n";
    return (es300 ? "#version 300 es\n" : "") + prefix + "#define SHADER_NAME snow-pile-probe-" + kind + "\n" + defines + body;
  }
  return { vertex: one(variant.vertex, "vertex"), fragment: one(variant.fragment, "fragment") };
}
function raxSnowValidateSnowGlsl(gl, es300) {
  var vs = null, fs = null, program = null;
  function compile(type, source) {
    var shader = gl.createShader(type);
    if (!shader) throw new Error("createShader unavailable");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = String(gl.getShaderInfoLog(shader) || "");
      gl.deleteShader(shader);
      throw new Error("compile: " + log.slice(0, 240));
    }
    return shader;
  }
  try {
    var source = raxSnowPixiProgramText(raxSnowGlslVariant(es300, true), es300);
    vs = compile(gl.VERTEX_SHADER, source.vertex);
    fs = compile(gl.FRAGMENT_SHADER, source.fragment);
    program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("link: " + String(gl.getProgramInfoLog(program) || "").slice(0, 240));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  } finally {
    try { if (program) gl.deleteProgram(program); } catch (e) { }
    try { if (vs) gl.deleteShader(vs); } catch (e) { }
    try { if (fs) gl.deleteShader(fs); } catch (e) { }
  }
}

/* ---- Mesh (SnowFX v2 · CP2b) ----
 * One Geometry + Mesh per snow surface sharing one Shader, so a dirty surface re-uploads only its
 * own vertex buffers and a static surface uploads nothing. The index buffer is reused by topology
 * version: it is rewritten only when the segment count or the per-segment node count changes, and
 * geometry.indexCount pins the live triangle count so stale triangles at the tail can never draw.
 * Vertex buffers keep their full capacity as `data` (never re-assigned per frame) and are pushed
 * with Buffer.update(bytes, 0) → gl.bufferSubData of the used prefix; the GL buffer is reallocated
 * only when the capacity grows. (The previous code re-assigned a subarray every frame, which is a
 * Buffer "change" and re-ran gl.bufferData each time.) */
function raxCreateSnowPileMesh(Pixi, parent, appearance, gl, opts) {
  /* SnowFX 5.2 R2：opts.layer＝"back"|"front"（27 的丘层网格复用本工厂：同一套预分配几何＋前缀上传＋
   * 拓扑复用＋GLSL 预编译＋Graphics 回退），opts.profile＝pile → 伪 pile（派生轮廓，27 传入；返回 null
   * 表示该面没有这一层——节点隐藏）。两个 hook 都缺省时＝主体雪面，行为与 R2 之前逐位相同。 */
  var layerMode = opts && opts.layer === "back" ? 1 : opts && opts.layer === "front" ? 2 : 0;
  var profileOf = opts && typeof opts.profile === "function" ? opts.profile : null;
  var mode = "graphics-fallback";
  var currentAppearance = appearance === "light" ? "light" : "dark";
  var shader = null, gfx = null, nodes = [], needsFull = false, simple = false;
  var stats = { mode: mode, uploads: 0, indexUploads: 0, vertexUploads: 0, uploadBytes: 0, vertices: 0, triangles: 0, nodes: 0, glsl: null, validation: null };
  var canMesh = !!(Pixi && typeof Pixi.Mesh === "function" && typeof Pixi.Geometry === "function" && typeof Pixi.Shader === "function" && typeof Pixi.Shader.from === "function");
  var es300 = true;
  if (gl && typeof gl.createShader === "function") {
    try {
      es300 = /WebGL 2/i.test(String(gl.getParameter(gl.VERSION)));
    } catch (e) { es300 = true; }
    var probe = raxSnowValidateSnowGlsl(gl, es300);
    stats.validation = probe.ok ? "ok" : probe.error;
    if (!probe.ok) canMesh = false;   /* 不同 GLSL 版本独立编译失败：回现有 Graphics */
  }
  stats.glsl = es300 ? "es300" : "es100";
  function paletteOf(app) { return RAX_SNOW_PILE_PALETTES[app === "light" ? "light" : "dark"]; }
  function lookOf(app) { return RAX_SNOW_MESH_LOOK[app === "light" ? "light" : "dark"]; }
  function applyPalette(app, dpr) {
    currentAppearance = app === "light" ? "light" : "dark";
    if (!shader || !shader.resources || !shader.resources.snowUniforms) return;
    var pal = paletteOf(currentAppearance), look = lookOf(currentAppearance), u = shader.resources.snowUniforms.uniforms;
    u.uTopColor[0] = pal.top[0]; u.uTopColor[1] = pal.top[1]; u.uTopColor[2] = pal.top[2];
    u.uMidColor[0] = pal.mid[0]; u.uMidColor[1] = pal.mid[1]; u.uMidColor[2] = pal.mid[2];
    u.uBotColor[0] = pal.bot[0]; u.uBotColor[1] = pal.bot[1]; u.uBotColor[2] = pal.bot[2];
    u.uContactColor[0] = pal.contact[0]; u.uContactColor[1] = pal.contact[1]; u.uContactColor[2] = pal.contact[2];
    u.uParams[0] = 1 / Math.max(1, Math.min(2, dpr || 1));
    u.uParams[1] = pal.contactStrength;
    u.uParams[2] = pal.grainStrength;
    u.uParams[3] = currentAppearance === "light" ? 1 : 0;
    u.uLook[0] = look.edgePx; u.uLook[1] = look.edgeStrength; u.uLook[2] = look.thinAlpha; u.uLook[3] = look.glow;
    /* SnowFX 5.2 R2：方向光方向来自 46（单一来源），applyPalette 是 uniform 的唯一写入口。 */
    var ldir = raxSnowMatValue("lightDir", RAX_SNOW_MAT_FALLBACK.lightDir);
    u.uLightDir[0] = ldir[0]; u.uLightDir[1] = ldir[1]; u.uLightDir[2] = ldir[2];
  }
  if (canMesh) {
    try {
      var pal0 = paletteOf(currentAppearance), look0 = lookOf(currentAppearance), src = raxSnowGlslVariant(es300, true);
      shader = Pixi.Shader.from({
        gl: { vertex: src.vertex, fragment: src.fragment },
        resources: {
          snowUniforms: {
            uTopColor: { value: new Float32Array(pal0.top), type: "vec3<f32>" },
            uMidColor: { value: new Float32Array(pal0.mid), type: "vec3<f32>" },
            uBotColor: { value: new Float32Array(pal0.bot), type: "vec3<f32>" },
            uContactColor: { value: new Float32Array(pal0.contact), type: "vec3<f32>" },
            uParams: { value: new Float32Array([0.5, pal0.contactStrength, pal0.grainStrength, currentAppearance === "light" ? 1 : 0]), type: "vec4<f32>" },
            uLook: { value: new Float32Array([look0.edgePx, look0.edgeStrength, look0.thinAlpha, look0.glow]), type: "vec4<f32>" },
            uTime: { value: 0, type: "f32" },
            /* SnowFX 5.2 R2：uWind（横向风 px/s，风纹漂移）、uLightDir（方向光，applyPalette 写）、
             * uLayer（mode 0主体/1背景/2前景, alphaMul, backMix 占位, detail 旗——质量档 ≥2 时置 0）。 */
            uWind: { value: 0, type: "f32" },
            uLightDir: { value: new Float32Array(raxSnowMatValue("lightDir", RAX_SNOW_MAT_FALLBACK.lightDir)), type: "vec3<f32>" },
            uLayer: { value: new Float32Array([layerMode, layerMode === 1 ? raxSnowMatValue("layer.backAlpha", 0.92) : 1, 0, 1]), type: "vec4<f32>" }
          }
        }
      });
      mode = "mesh-glsl";
      stats.mode = mode;
    } catch (e) {
      shader = null;
      mode = "graphics-fallback";
      stats.mode = mode;
      stats.validation = "shader-from: " + String(e && e.message || e).slice(0, 240);
    }
  }
  /* Graphics 这一份两条路共用：着色器预编译失败时的回退，和质量阶梯的材质档（setSimple）。
   * 以前只在着色器缺失时才建——着色器可用时降到材质档，网格被藏起来、Graphics 又不存在，雪堆整片消失
   * （物理层照常积雪，只是不画；2026-12-20 真机在材质档实测）。所以平时不建，第一次进材质档时再建。 */
  function ensureGraphics() {
    if (gfx || !Pixi || typeof Pixi.Graphics !== "function") return gfx;
    gfx = new Pixi.Graphics();
    parent.addChild(gfx);
    return gfx;
  }
  if (!shader) ensureGraphics();
  function createNode(index) {
    var node = { posCap: 256, idxCap: 1536, topoKey: null };
    /* SnowFX 5.2 R2：属性布局与 R2 之前完全一致（3 属性／3 缓冲，S3 的上传计数契约与 ES100
     * `attribute vec2 aPosition;` 文本都不破）——曲率／新鲜断面打包进 aSnowData.w（见顶点着色器注释：
     * 实测本机 ANGLE 上「一个 Buffer 被两个属性共用」会让 drawElements 全部 INVALID_OPERATION）。 */
    node.posArr = new Float32Array(node.posCap * 2);
    node.dataArr = new Float32Array(node.posCap * 4);
    node.extraArr = new Float32Array(node.posCap * 2);
    node.idxArr = new Uint16Array(node.idxCap);
    node.geometry = new Pixi.Geometry({
      attributes: {
        aPosition: { buffer: node.posArr, format: "float32x2", stride: 8 },
        aSnowData: { buffer: node.dataArr, format: "float32x4", stride: 16 },
        aSnowExtra: { buffer: node.extraArr, format: "float32x2", stride: 8 }
      },
      indexBuffer: node.idxArr
    });
    node.pos = node.geometry.getBuffer("aPosition");
    node.data = node.geometry.getBuffer("aSnowData");
    node.extra = node.geometry.getBuffer("aSnowExtra");
    node.index = node.geometry.getIndex();
    node.mesh = new Pixi.Mesh({ geometry: node.geometry, shader: shader });
    node.mesh.label = "snow-pile-" + index;
    node.mesh.visible = false;
    parent.addChild(node.mesh);
    return node;
  }
  function ensureCap(node, verts, indices) {
    /* Capacity growth re-assigns `data` once (a Buffer "change": the GL buffer is reallocated);
     * every other frame keeps the same arrays and uploads a prefix with update(bytes, 0). */
    if (verts > node.posCap) {
      while (node.posCap < verts) node.posCap *= 2;
      node.posArr = new Float32Array(node.posCap * 2); node.dataArr = new Float32Array(node.posCap * 4); node.extraArr = new Float32Array(node.posCap * 2);
      node.pos.data = node.posArr; node.data.data = node.dataArr; node.extra.data = node.extraArr;
    }
    if (indices > node.idxCap) {
      while (node.idxCap < indices) node.idxCap *= 2;
      node.idxArr = new Uint16Array(node.idxCap);
      node.index.data = node.idxArr;
      node.topoKey = null;   /* 新数组：索引必须重写一次 */
    }
  }
  function destroyNode(node) {
    try { node.mesh.destroy({ geometry: true, shader: false }); } catch (e) { }
  }
  function rgbInt(arr) {
    return (Math.round(arr[0] * 255) << 16) | (Math.round(arr[1] * 255) << 8) | Math.round(arr[2] * 255);
  }
  /* update(piles, appearance, dpr, maxDepth, dirty): `dirty` is an optional per-pile flag list — a
   * pile that is false there (and already has a node) is neither rebuilt nor uploaded. 显示上限与归一化深度
   * 都按每个雪面自带的 maxDepth 算（见 39-snow-display 的 raxSnowBuildPileSegments），maxDepth 仅兜底。 */
  function update(piles, appearanceNext, dpr, maxDepth, dirty) {
    var scale = Math.max(1, Math.min(2, dpr || 1));
    applyPalette(appearanceNext || currentAppearance, scale);
    var cap = maxDepth || 24, totalVerts = 0, totalTris = 0, uploaded = false, uploadBytes = 0;   /* maxDepth 只是雪面缺省时的兜底 */
    if (needsFull) dirty = null;   /* 失效后的第一帧：静态面也不能跳过 */
    for (var p = 0; p < piles.length; p++) {
      if (nodes[p] && dirty && !dirty[p]) { totalVerts += nodes[p].liveVerts || 0; totalTris += nodes[p].liveTris || 0; continue; }
      /* SnowFX 5.2 R2：层模式（27）先经 profile 派生出伪 pile（直接引用派生数组本体）；返回 null＝
       * 该面没有这一层，节点藏起。主体模式 profileOf 为空，src 就是物理快照本身（只读）。 */
      var src = profileOf ? profileOf(piles[p]) : piles[p];
      if (profileOf && !src) {
        if (nodes[p]) { nodes[p].mesh.visible = false; nodes[p].liveVerts = 0; nodes[p].liveTris = 0; }
        continue;
      }
      var segs = raxSnowBuildPileSegments(src, cap, scale, 1200);
      var depthBase = Math.max(1, src && Number.isFinite(src.maxDepth) && src.maxDepth > 0 ? src.maxDepth : cap);
      /* SnowFX 4.1 · F3：密度／压实读 pile.density（Float32Array，与 heights 同长）与 pile.compaction，
       * 缺失时按 1／0（新雪）。压实体现在顶点值里（density × (1＋compaction)），随脏面重传一起走。
       * SnowFX 5.2 R2：freshCut（各列新鲜断面 0..1）同路下传（aSnowMat.y），缺省 0。 */
      var pl = src, hArr = pl && pl.heights, hCount = hArr ? hArr.length : 0;
      var dens = pl && pl.density && pl.density.length === hCount ? pl.density : null;
      var comp = 0;
      var compArr = pl && pl.compaction && pl.compaction.length === hCount ? pl.compaction : null;   /* 审查 A P1-2：压实是逐列数组，不是标量 */
      var cutArr = pl && pl.freshCut && pl.freshCut.length === hCount ? pl.freshCut : null;
      var plLeft = pl ? pl.x0 : 0, plBin = hCount > 0 ? Math.max(1e-6, ((pl ? pl.x1 : 1) - plLeft) / hCount) : 1;
      function densityAt(px) {
        var d = 1;
        if (dens) {
          var bi = Math.floor((px - plLeft) / plBin);
          bi = bi < 0 ? 0 : (bi > hCount - 1 ? hCount - 1 : bi);
          var v = dens[bi];
          d = Number.isFinite(v) && v > 0 ? v : 1;
          if (compArr) { var cv = compArr[bi]; comp = Number.isFinite(cv) ? Math.max(0, Math.min(1, cv)) : 0; }
        }
        return Math.min(2, d * (1 + comp));
      }
      function cutStrengthAt(px) {
        if (!cutArr) return 0;
        var bi = Math.floor((px - plLeft) / plBin);
        bi = bi < 0 ? 0 : (bi > hCount - 1 ? hCount - 1 : bi);
        var v = cutArr[bi];
        return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      }
      /* 曲率 d²h/dx²：PCHIP 解析斜率的相邻差分（ES100 没有导数扩展，必须在 CPU 算好随顶点下传；
       * 采样步 ≤3.5px、斜率解析连续，差分足够稳）。钳到 ±1.5 防止端点跳变。 */
      function curvAt(k, pts) {
        var m = pts.length;
        if (m < 2) return 0;
        var pa = pts[k > 0 ? k - 1 : 0], pb = pts[k < m - 1 ? k + 1 : m - 1];
        var dx = pb.x - pa.x;
        var c = dx > 1e-4 ? (pb.slope - pa.slope) / dx : 0;
        return c > 1.5 ? 1.5 : (c < -1.5 ? -1.5 : c);
      }
      /* SnowFX 5.2 R2 复核二：随顶点下传的着色坡度取「宽窗中心差分」（±form.slopePx）——PCHIP 解析斜率在丘顶拐角两侧一步
       * 从正值翻到负值，受光面／背光面在立面上读作一条笔直的竖向接缝；宽窗让同一处过渡铺开成约两倍窗宽的渐变，丘顶读作圆的。
       * 只改着色属性（aSnowData.z）：几何细分的 PCHIP 不动；跨承载线（base 变了）的列不进窗。 */
      var slopeWinPx = raxSnowMatValue("form.slopePx", 14);
      slopeWinPx = Number.isFinite(slopeWinPx) && slopeWinPx > 0 ? slopeWinPx : 14;
      function slopeAt(k, pts) {
        var m = pts.length, R = slopeWinPx, p0 = pts[k], a = k, b = k;
        while (a > 0 && p0.x - pts[a - 1].x <= R && Math.abs(pts[a - 1].base - p0.base) < 0.5) a--;
        while (b < m - 1 && pts[b + 1].x - p0.x <= R && Math.abs(pts[b + 1].base - p0.base) < 0.5) b++;
        var dx = pts[b].x - pts[a].x;
        return dx > 1e-4 ? (pts[b].h - pts[a].h) / dx : p0.slope;
      }
      var totalPts = 0, totalQuads = 0, si;
      for (si = 0; si < segs.length; si++) {
        if (segs[si].points.length >= 2) { totalPts += segs[si].points.length; totalQuads += segs[si].points.length - 1; }
      }
      var node = nodes[p];
      if (!totalQuads) {
        if (node) { node.mesh.visible = false; node.liveVerts = 0; node.liveTris = 0; }
        continue;
      }
      if (!node) node = nodes[p] = createNode(p);
      var vCount = totalPts * 2, iCount = totalQuads * 6;
      ensureCap(node, vCount, iCount);
      var padTop = 1.4 / scale, padBot = 0.8 / scale, vo = 0, io = 0, topo = [];
      for (si = 0; si < segs.length; si++) {
        var seg = segs[si], pts = seg.points, baseY = seg.baseY, segVertBase = vo, k;
        if (pts.length < 2) continue;
        topo.push(pts.length);
        for (k = 0; k < pts.length; k++) {
          var pt = pts[k], ptBase = Number.isFinite(pt.base) ? pt.base : baseY, topY = ptBase - pt.h;
          var ptFill = Number.isFinite(pt.fb) ? pt.fb : ptBase;   /* 雪堤列：带体一路填到平地面 */
          var depth = Math.min(1, pt.h / depthBase);   /* 归一化深度按用户厚度：满厚度＝1，雪丘顶（1.6 倍）钳到 1 */
          /* SnowFX（主线程每帧预算）：没有密度场／断面场时两个取值函数恒等于 1／0（densityAt 的 min(2, 1×(1+0))），
           * 逐点调函数是白花的时间——场不在就直接取常量。 */
          var densHere = dens ? densityAt(pt.x) : 1;
          /* SnowFX 5.2 R2：曲率（d²h/dx²，CPU 差分）与新鲜断面定点打包进 aSnowData.w——量化步长
           * 曲率 1/64、断面 1/128，远小于着色器阈值（0.02／0.15）；整数 <2²⁴ 在 float32 里精确。 */
          var curvHere = curvAt(k, pts), cutHere = cutArr ? cutStrengthAt(pt.x) : 0, slopeHere = slopeAt(k, pts);
          var matP = Math.round((curvHere + 1.5) * 64) * 256 + Math.round(cutHere * 128);
          var p0 = vo * 2, d0 = vo * 4, e0 = vo * 2;
          /* Top vertex (slightly extended upward for analytical AA) */
          node.posArr[p0] = pt.x; node.posArr[p0 + 1] = topY - padTop;
          node.dataArr[d0] = topY; node.dataArr[d0 + 1] = ptBase; node.dataArr[d0 + 2] = slopeHere; node.dataArr[d0 + 3] = matP;
          node.extraArr[e0] = depth; node.extraArr[e0 + 1] = densHere;
          vo++;
          /* Bottom vertex (slightly extended below baseY for clean contact seating) */
          var p1 = vo * 2, d1 = vo * 4, e1 = vo * 2;
          /* footK：堤体坡脚（堤线落到地面的列，fb−base ≤3px）带体厚度只剩 padBot——按比例收窄底顶点的
           * 外扩，让 thick 随 lift 线性趋 0（着色器 thick≤0.01 即 discard）：坡脚在 pile 边界前就淡没了，
           * 不再在边界处留一个 alpha≈0.7 的方角（v861 真机复量）。非堤列 footK＝1、外扩照旧。 */
          var footK = Number.isFinite(pt.fb) ? Math.max(0, Math.min(1, (pt.fb - ptBase - 0.3) / 3)) : 1;
          node.posArr[p1] = pt.x; node.posArr[p1 + 1] = ptFill + padBot * footK;
          /* 1.3.2 后段（用户：雪堆上黑色竖纹）：h≈0 的堤列填充体在着色器里会退化——distBot≤0 让贴地压暗
           * 刷满整段、v≈1 直落 uBotColor，沿 walk 路径拉出黑色竖条。堤体列的底顶点把名义基线放大到
           * (ptFill+padBot-topY)/0.65，让填充体的 v 钳在 0.65（中调雪体）、贴地压暗只落在支撑线上方。
           * 只对「基线被抬高的堤体列」（ptFill 明显低于 ptBase，即坡身）启用；坡脚（base≈fill）与普通雪列
           * 照旧——否则 thick 被虚增、alpha 强制不透明，坡脚在 pile 边界被垂直截止成方角（v861 真机复量）。 */
          var bankBody = Number.isFinite(pt.fb) && pt.fb - ptBase > 3;
          node.dataArr[d1] = topY;
          /* 名义基线：普通雪列与坡脚列＝真实底（随 footK 收窄，thick 趋 0 即被着色器丢弃）；
           * 堤体列（基线被抬高 ≥3px 且无积雪）放大到 (fill−top)/0.65，让填充体 v 钳在 0.65 的中调雪体。 */
          var fillBot = ptFill + padBot * footK;
          node.dataArr[d1 + 1] = (pt.h > 0.5 || !bankBody) ? fillBot : topY + (fillBot - topY) / 0.65;
          node.dataArr[d1 + 2] = slopeHere; node.dataArr[d1 + 3] = matP;
          node.extraArr[e1] = depth; node.extraArr[e1 + 1] = densHere;
          vo++;
        }
      }
      vo = 0;
      var key = topo.join(",");
      if (key !== node.topoKey) {
        /* Topology version changed (segment count / per-segment node count): rewrite the index prefix once. */
        for (si = 0; si < segs.length; si++) {
          var seg2 = segs[si], pts2 = seg2.points, segVertBase2 = vo, q;
          if (pts2.length < 2) continue;
          for (q = 0; q < pts2.length - 1; q++) {
            var a = segVertBase2 + q * 2, b = a + 1, c = a + 2, d = a + 3;
            node.idxArr[io++] = a; node.idxArr[io++] = b; node.idxArr[io++] = c;
            node.idxArr[io++] = c; node.idxArr[io++] = b; node.idxArr[io++] = d;
          }
          vo += pts2.length * 2;
        }
        node.index.update(io * 2, 0);
        node.topoKey = key;
        stats.indexUploads++;
        uploadBytes += io * 2;
        uploaded = true;
      }
      /* Vertex prefix only (Buffer.update(bytes, offset) → gl.bufferSubData; no reallocation).
       * R2：属性布局与 R2 之前逐字节一致（8B＋16B＋8B＝32B/顶点），曲率／断面走 aSnowData.w 打包。 */
      node.pos.update(vCount * 8, 0);
      node.data.update(vCount * 16, 0);
      node.extra.update(vCount * 8, 0);
      stats.vertexUploads += 3;
      uploadBytes += vCount * 32;
      uploaded = true;
      node.geometry.indexCount = iCount;   /* 尾部旧三角不可能被画到 */
      node.liveVerts = vCount; node.liveTris = totalQuads * 2;
      node.mesh.visible = true;
      totalVerts += vCount; totalTris += totalQuads * 2;
    }
    needsFull = false;
    for (var extra = piles.length; extra < nodes.length; extra++) { if (nodes[extra]) destroyNode(nodes[extra]); nodes[extra] = null; }
    nodes.length = piles.length;
    stats.nodes = 0;
    for (var n = 0; n < nodes.length; n++) if (nodes[n] && nodes[n].mesh.visible) stats.nodes++;
    if (uploaded) { stats.uploads++; stats.uploadBytes += uploadBytes; }
    stats.vertices = totalVerts; stats.triangles = totalTris;
  }
  /* 与上次实际绘制比较，微小变化累积到 1/4 CSS 像素后重绘。断面、填充底和亮边开关立即跟随。 */
  var drawnSegments = null, drawnLook = "";
  function sameGraphics(segments, look) {
    if (!drawnSegments || drawnLook !== look || drawnSegments.length !== segments.length) return false;
    for (var i = 0; i < segments.length; i++) {
      var prev = drawnSegments[i], next = segments[i];
      if (prev.baseY !== next.baseY || prev.points.length !== next.points.length) return false;
      for (var j = 0; j < next.points.length; j++) {
        var a = prev.points[j], b = next.points[j];
        if (a.x !== b.x || a.base !== b.base || a.fb !== b.fb || (a.h >= 0.6) !== (b.h >= 0.6) || Math.abs(a.h - b.h) >= 0.25) return false;
      }
    }
    return true;
  }
  /* Graphics 回退每次整幅重画（无法只重画脏面）：`dirty` 在这条路径上不裁剪，否则被跳过的静态面会随
   * gfx.clear() 一起消失。 */
  function updateGraphics(piles, appearanceNext, dpr, maxDepth, dirty) {
    var scale = Math.max(1, Math.min(2, dpr || 1));
    applyPalette(appearanceNext || currentAppearance, scale);
    var allSegs = [], totalPts = 0, totalQuads = 0, p, s;
    void dirty;
    for (p = 0; p < piles.length; p++) {
      /* SnowFX 5.2 R2：回退／平涂路径同样走 profile（层模式的派生伪 pile），否则降档时层会画成主体轮廓。 */
      var gsrc = profileOf ? profileOf(piles[p]) : piles[p];
      if (!gsrc) continue;
      var segs = raxSnowBuildPileSegments(gsrc, maxDepth, scale, 1200);
      for (s = 0; s < segs.length; s++) {
        if (segs[s].points.length >= 2) { allSegs.push(segs[s]); totalPts += segs[s].points.length; totalQuads += segs[s].points.length - 1; }
      }
    }
    if (!gfx) return;
    var graphicsLook = currentAppearance + "@" + scale;
    if (sameGraphics(allSegs, graphicsLook)) return;
    drawnSegments = allSegs;
    drawnLook = graphicsLook;
    if (!totalQuads) { gfx.clear(); stats.vertices = 0; stats.triangles = 0; return; }
    /* Clean PCHIP multi-band fallback when Mesh/Shader is unavailable */
    var pal = paletteOf(currentAppearance), look = lookOf(currentAppearance);
    var colTop = rgbInt(pal.top), colMid = rgbInt(pal.mid), colBot = rgbInt(pal.bot);
    gfx.clear();
    for (var gi = 0; gi < allSegs.length; gi++) {
      var gseg = allSegs[gi], gpts = gseg.points, gBase = gseg.baseY, maxH = 0, j, pt;
      for (j = 0; j < gpts.length; j++) if (gpts[j].h > maxH) maxH = gpts[j].h;
      /* fb＝雪堤列的填充底（平地面）：回退路径与 GLSL 网格／Canvas2D 同规则，堤体一路画到平地面——
       * 材质降档期间堤上雪被清零时否则透成悬空飘带（2026-12-21 用户第二例竖向镂空）。 */
      var gFloor = function (fp) { return fp.fb !== undefined ? fp.fb : (fp.base === undefined ? gBase : fp.base); };
      var bodyAlpha = 0.55 + 0.42 * Math.min(1, maxH / 2.5);   /* thin snow stays semi-transparent */
      gfx.moveTo(gpts[0].x, gpts[0].base === undefined ? gBase : gpts[0].base);
      for (j = 0; j < gpts.length; j++) { pt = gpts[j]; gfx.lineTo(pt.x, (pt.base === undefined ? gBase : pt.base) - pt.h); }
      for (j = gpts.length - 1; j >= 0; j--) { pt = gpts[j]; gfx.lineTo(pt.x, gFloor(pt)); }
      gfx.closePath().fill({ color: colTop, alpha: bodyAlpha });
      gfx.moveTo(gpts[0].x, gpts[0].base === undefined ? gBase : gpts[0].base);
      for (j = 0; j < gpts.length; j++) { pt = gpts[j]; gfx.lineTo(pt.x, (pt.base === undefined ? gBase : pt.base) - pt.h * 0.56); }
      for (j = gpts.length - 1; j >= 0; j--) { pt = gpts[j]; gfx.lineTo(pt.x, gFloor(pt)); }
      gfx.closePath().fill({ color: colMid, alpha: bodyAlpha * 0.8 });
      gfx.moveTo(gpts[0].x, gpts[0].base === undefined ? gBase : gpts[0].base);
      for (j = 0; j < gpts.length; j++) { pt = gpts[j]; gfx.lineTo(pt.x, (pt.base === undefined ? gBase : pt.base) - Math.min(pt.h * 0.26, 3.2)); }
      for (j = gpts.length - 1; j >= 0; j--) { pt = gpts[j]; gfx.lineTo(pt.x, gFloor(pt)); }
      gfx.closePath().fill({ color: colBot, alpha: bodyAlpha * 0.75 });
      /* Narrow bright edge strictly inside the snow (the stroke centre sits `inset` below the top line). */
      var inset = Math.min(0.8, look.edgePx * 0.5);
      var runs = [], run = null;
      for (j = 0; j < gpts.length; j++) { pt = gpts[j]; if (pt.h >= 0.6) { if (!run) run = runs[runs.length] = []; run.push(pt); } else run = null; }
      for (var ri = 0; ri < runs.length; ri++) {
        var r = runs[ri];
        if (r.length < 2) continue;
        gfx.moveTo(r[0].x, (r[0].base === undefined ? gBase : r[0].base) - r[0].h + inset);
        for (j = 1; j < r.length; j++) gfx.lineTo(r[j].x, (r[j].base === undefined ? gBase : r[j].base) - r[j].h + inset);
        gfx.stroke({ width: look.edgePx, color: colTop, alpha: Math.min(1, look.edgeStrength * look.glow + 0.3) });
      }
    }
    stats.uploads++;
    stats.vertices = totalPts * 2; stats.triangles = totalQuads * 2;
  }
  return {
    update: function (piles, appearanceNext, dpr, maxDepth, dirty) {
      if (shader && !simple) update(piles, appearanceNext, dpr, maxDepth, dirty);
      else updateGraphics(piles, appearanceNext, dpr, maxDepth, dirty);
    },
    /* 质量阶梯的「材质」档：在 GLSL 网格与 Graphics 回退（与预编译失败时同一条已验证路径）之间切换。
     * 返回是否发生变化；调用方随后强制全量重画一次。 */
    setSimple: function (on) {
      var next = on === true;
      if (next === simple) return false;
      simple = next;
      drawnSegments = null;
      stats.mode = shader ? (simple ? "graphics-simple" : "mesh-glsl") : "graphics-fallback";
      for (var i = 0; i < nodes.length; i++) if (nodes[i]) nodes[i].mesh.visible = !simple && (nodes[i].liveVerts || 0) > 0;
      /* 着色器可用时，材质档靠 Graphics 接着画（调用方随后强制全量重画一次）；离开材质档把 Graphics 清空藏起，留着复用。
       * 没有着色器时 Graphics 就是唯一的画法，不随档位藏。 */
      if (shader) {
        if (simple) { if (ensureGraphics()) gfx.visible = true; }
        else if (gfx) { gfx.clear(); gfx.visible = false; stats.vertices = 0; stats.triangles = 0; }
      }
      return true;
    },
    get simple() { return simple; },
    /* Context restored: Pixi's BufferSystem dropped every GL buffer record on contextChange and re-creates them
     * lazily; re-point each buffer's data so the full contents are flagged for re-upload (this stacks with the
     * caller's full redraw), and forget the topology versions (index must be rewritten once). */
    invalidate: function () {
      drawnSegments = null;
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        if (!node) continue;
        node.pos.data = node.posArr; node.data.data = node.dataArr; node.extra.data = node.extraArr; node.index.data = node.idxArr;
        node.topoKey = null;
      }
      needsFull = true;
    },
    setAppearance: function (app, dpr) { applyPalette(app, dpr); },
    /* SnowFX 4.1 · F3：每帧只写 uTime uniform（微晶闪烁的极慢相位）——uniform 写入不是上传，
     * 顶点／索引／纹理缓冲在静态雪面上保持零上传。SnowFX 5.2 R2：第 2 参＝共享风场的横向风
     * （uWind，风纹漂移；缺省不动），同样只写 uniform。 */
    setTime: function (t, windX) {
      if (shader && shader.resources && shader.resources.snowUniforms) {
        var u = shader.resources.snowUniforms.uniforms;
        u.uTime = Number.isFinite(t) ? t : 0;
        if (windX !== undefined && Number.isFinite(windX)) u.uWind = windX;
      }
    },
    /* SnowFX 5.2 R2：质量档 ≥2 的「关微晶闪光与远景层材质细节」——uLayer.w＝0 让片元里的微晶、
     * 风纹与前景颗粒增强整体熄灭；只写 uniform，不改几何。 */
    setDetail: function (on) {
      if (shader && shader.resources && shader.resources.snowUniforms) shader.resources.snowUniforms.uniforms.uLayer[3] = on === false ? 0 : 1;
      return true;
    },
    stats: function () { return Object.assign({}, stats); },
    destroy: function () {
      drawnSegments = null;
      for (var i = 0; i < nodes.length; i++) if (nodes[i]) destroyNode(nodes[i]);
      nodes = [];
      if (gfx) { try { gfx.destroy(); } catch (e) { } gfx = null; }
      if (shader) { try { if (typeof shader.destroy === "function") shader.destroy(); } catch (e) { } shader = null; }
    }
  };
}
