/* SnowFX 5.2 R2 · 26-wave-mesh — 局部二维密度场雪浪的绘制（GPU／Graphics／Canvas2D 三条路径）。
 *
 * 25 把材料点投影成补丁窗口内的密度场与等密度轮廓；这里负责把它画出来。回退链：
 *   mesh-glsl       预分配四边形 Mesh＋局部密度小纹理（80×48 RGBA，≤15KB/帧）＋自定义着色器逐片元
 *                   等值阈值（smoothstep＋fwidth AA／ES100 定宽），分层着色、密度梯度近似法线、
 *                   动量提亮飞散部分——孔洞、翻卷、悬空块由阈值自然得到，顶点缓冲永不逐帧重传。
 *   graphics-rings  着色器预编译失败／无 CanvasSource／无文档时：把 25 的等值线环画进调用方的
 *                   Pixi.Graphics（逐层填充，外环正绕序＋孔环负绕序靠非零绕序打孔）。
 *   graphics-1d     质量档 3（simple-material）：退回 39 的一维逐列轮廓（低成本保底）。
 * Canvas2D（11-render 调 raxSnowWavePaintCanvas）：同一份密度场、同一组等值线环，有限 Path＋
 * evenodd 填充＋至多一条沿补丁矩形方向的线性渐变。两个后端的主要雪体、孔洞、位置和高度一致。
 *
 * 回报（48 契约）：report 对象各后端自持、逐帧复用；drawn=false 时返回 null（调用方不消费），
 * 但内部对象仍填完 Begin／Contrib／Geometry／Finish 供诊断（raxSnowWaveReport／raxSnowWaveCanvasState）。
 * 没有活动雪浪时：不建场、不取轮廓、不上传——全部为零。 */

/* ── GLSL：一个片元 body 出 ES 300／ES 100 两套文本（41 的同款做法——Pixi 的程序包装只在片元源
 * 带 "#version 300 es" 时按 3.00 编译，fwidth 才可用；ES 100 用定宽 AA，不请求导数扩展）。 */
var RAX_WAVE_MESH_VERT_BODY = [
  "@PRECISION@",
  "@IN@ vec2 aPosition;",
  "uniform mat3 uProjectionMatrix;",
  "uniform mat3 uWorldTransformMatrix;",
  "uniform mat3 uTransformMatrix;",
  "uniform vec4 uFrame;",       /* x0, yTop, W, H（世界坐标；四边形顶点永不逐帧重传） */
  "uniform vec2 uTexRegion;",   /* cols/maxCols, rows/maxRows：当前档位在纹理里的子区 */
  "@OUT@ vec2 vUv;",
  "@OUT@ vec2 vWorld;",
  "void main() {",
  "  vec2 world = uFrame.xy + aPosition * uFrame.zw;",
  "  vWorld = world;",
  "  vUv = aPosition * uTexRegion;",
  "  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;",
  "  gl_Position = vec4((mvp * vec3(world, 1.0)).xy, 0.0, 1.0);",
  "}"
].join("\n");
var RAX_WAVE_MESH_FRAG_BODY = [
  "@PRECISION@",
  "@IN@ vec2 vUv;",
  "@IN@ vec2 vWorld;",
  "uniform sampler2D uDensity;",
  "uniform vec3 uLevels;",      /* hi, mid, lo（25 的等值线阈值） */
  "uniform vec2 uTexel;",       /* 1/maxCols, 1/maxRows */
  "uniform vec4 uParams;",      /* aaPx(ES100 定宽), isLight, contactStrength, glow */
  "uniform vec3 uTopColor;",
  "uniform vec3 uMidColor;",
  "uniform vec3 uBotColor;",
  "uniform vec3 uContactColor;",
  "uniform float uGroundY;",
  "@OUTCOLOR@",
  "void main() {",
  "  vec4 s = @TEX@(uDensity, vUv);",
  "  float rho = s.r * 2.0;",                     /* 打包 ρ/2 → 解码 ×2（ρ 饱和 4） */
  "  if (rho <= uLevels.z) discard;",             /* 孔洞与空气：阈值之下即透明 */
  "  float aa = @AA@;",
  "  float covL = smoothstep(uLevels.z - aa, uLevels.z + aa, rho);",
  "  float covM = smoothstep(uLevels.y - aa, uLevels.y + aa, rho);",
  "  float covH = smoothstep(uLevels.x - aa, uLevels.x + aa, rho);",
  "  if (covL <= 0.002) discard;",
  "  float velX = (s.g - 0.5) * 1800.0;",         /* 动量通道（±900 px/s 线性编码） */
  "  float velY = (s.b - 0.5) * 1800.0;",
  "  float mat = s.a;",                            /* 恒 1：活动度不再经纹理 alpha 传递（见 packTexture 的预乘说明） */
  /* 密度梯度 → 近似法线（中心差分，两个 GLSL 版本同款，不依赖导数扩展）→ 方向光＋背光冷色 */
  "  float rR = @TEX@(uDensity, vUv + vec2(uTexel.x, 0.0)).r * 2.0;",
  "  float rL = @TEX@(uDensity, vUv - vec2(uTexel.x, 0.0)).r * 2.0;",
  "  float rU = @TEX@(uDensity, vUv + vec2(0.0, uTexel.y)).r * 2.0;",
  "  float rD = @TEX@(uDensity, vUv - vec2(0.0, uTexel.y)).r * 2.0;",
  /* SnowFX 5.2 R4 · 洁净材料：密度场逐行有起伏，旧写法把梯度放大 3 倍再配 0.45 的漫反射对比，重载雪浪内部读成一排排深色横纹
   * （层理线比地面雪的任何着色都重）。法线增益降到 1.4、漫反射对比收到 0.26、环境光抬到 0.80——保留体积明暗，横纹退成浅浅的层理。 */
  "  vec3 N = normalize(vec3(-(rR - rL) * 1.4, -(rU - rD) * 1.4, 1.0));",
  "  vec3 L = normalize(vec3(-0.5, -0.62, 0.6));",
  "  float ndl = clamp(dot(N, L), 0.0, 1.0);",
  "  float light = 0.80 + 0.26 * ndl;",
  /* 层色：实体内部按「密度超出 hi 的深度」从顶部新雪走到压实雪（世界尺度，不随浪高拉伸） */
  "  float dn = clamp((rho - uLevels.x) * 1.5, 0.0, 1.0);",
  "  vec3 col = uTopColor;",
  /* SnowFX 5.2 R4：密度→层色的两段 smoothstep 往高密度挪（0.08–0.55／0.5–1.0 → 0.22–0.72／0.68–1.0）——密度场逐行起伏，
     旧区间把每一行起伏都映射成一条偏冷的中色带；现在只有最致密的核心走到中色／底色，层理仍在，但不再是一排排色带。 */
  "  col = mix(col, uMidColor, smoothstep(0.22, 0.72, dn));",
  "  col = mix(col, uBotColor, smoothstep(0.68, 1.0, dn));",
  /* 翻卷／松散带（mid..hi）提亮成雪尖色——同一密度场的更松部分，不是描边套娃 */
  "  float crestBand = (1.0 - covH) * covM;",
  "  col = mix(col, min(vec3(1.0), uTopColor + vec3(0.05)), crestBand * 0.65);",
  /* 按动量提亮飞散部分：松散带里速度大的更白（贴着飞散颗粒） */
  "  float speed = length(vec2(velX, velY));",
  "  float fly = clamp((speed - 180.0) / 500.0, 0.0, 1.0) * (1.0 - covH);",
  "  col = mix(col, min(vec3(1.0), uTopColor + vec3(0.09)), fly * covL * 0.8);",
  "  col = mix(col, col * vec3(0.90, 0.94, 1.06), (1.0 - ndl) * 0.35);",
  "  col *= light;",
  /* 接触带：贴近承载面压暗（视觉重量）；宽度固定 9px（世界尺度） */
  "  float distG = uGroundY - vWorld.y;",
  "  float contact = (1.0 - smoothstep(0.0, 9.0, distG)) * covH;",
  "  col = mix(col, uContactColor, contact * uParams.z * 0.9);",
  /* 浅色主题：雪浪外缘一道极窄冷色天光边，白底上仍可辨 */
  "  float rim = uParams.y * (1.0 - smoothstep(0.0, 1.1, rho - uLevels.z));",
  "  col = mix(col, uContactColor, rim * 0.38);",
  /* 三层覆盖合成 alpha：lo 0.30 起步、mid ＋0.42、实体 ＋0.28——雪尖半透、实体近不透明 */
  "  float alpha = covL * (0.30 + 0.42 * covM + 0.28 * covH);",
  "  alpha = min(alpha, 0.97);",
  "  @COLOR@ = vec4(col * alpha, alpha);",
  "}"
].join("\n");

function raxSnowWaveGlslVariant(es300, versioned) {
  var header = es300 && versioned ? "#version 300 es\n" : "";
  var vert = RAX_WAVE_MESH_VERT_BODY.replace(/@PRECISION@/g, "precision highp float;").replace(/@IN@/g, es300 ? "in" : "attribute").replace(/@OUT@/g, es300 ? "out" : "varying");
  var frag = RAX_WAVE_MESH_FRAG_BODY.replace(/@PRECISION@/g, "precision highp float;").replace(/@IN@/g, es300 ? "in" : "varying")
    .replace(/@OUTCOLOR@/g, es300 ? "out vec4 finalColor;" : "")
    .replace(/@TEX@/g, es300 ? "texture" : "texture2D")
    .replace(/@AA@/g, es300 ? "max(fwidth(rho) * 0.6, 0.02)" : "max(uParams.x, 0.02)")
    .replace(/@COLOR@/g, es300 ? "finalColor" : "gl_FragColor");
  return { vertex: header + vert, fragment: header + frag };
}
/* 复刻 vendored 8.23.0 GlProgram 的包装（41 的 raxSnowPixiProgramText 同款、SHADER_NAME 不同），
 * 让预编译的文本＝Pixi 将要交给驱动的那一份——回退决策因此可信。两套 body 各自已是完整的
 * ES 300／ES 100 文本（@IN@／@OUT@／@TEX@／@COLOR@ 在 raxSnowWaveGlslVariant 里就替换掉了），
 * 这里只加 precision 前缀与程序名，不再注入任何 define。 */
function raxSnowWaveProgramText(variant, es300) {
  function one(text, kind) {
    var body = text.replace("#version 300 es", "");
    var prefix = body.indexOf("precision") === 0 ? "" : "precision mediump float;\n";
    return (es300 ? "#version 300 es\n" : "") + prefix + "#define SHADER_NAME snow-wave-probe-" + kind + "\n" + body;
  }
  return { vertex: one(variant.vertex, "vertex"), fragment: one(variant.fragment, "fragment") };
}
/* 活体 GL 上编译＋链接（不 bind／useProgram，用完即删）：失败 → Graphics 回退，而不是画不出东西。 */
function raxSnowWaveValidateGlsl(gl, es300) {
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
    var source = raxSnowWaveProgramText(raxSnowWaveGlslVariant(es300, true), es300);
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

/* 配色直接取 39 的雪浪调色（同一组数值，两条后端与一维回退同源）。 */
var RAX_WAVE_RING_ALPHA = [0.34, 0.6, 0.92];   /* lo／mid／hi 层填充透明度（graphics 与 canvas 共用） */

/* 从 48 建回报对象（48 不在场的旧夹具里给 null，回报整段跳过）。 */
function raxSnowWaveMakeReport() {
  return typeof raxSnowRenderReportCreate === "function" ? raxSnowRenderReportCreate() : null;
}
function raxSnowWaveFillReport(report, patch, field, cont, backend, drawn) {
  if (!report) return null;
  raxSnowRenderReportBegin(report, patch, backend);
  var n = Math.min(patch.count | 0, field.contrib.length), i;
  for (i = 0; i < n; i++) if (field.contrib[i]) raxSnowRenderReportContrib(report, i);
  var b = field.bounds;
  raxSnowRenderReportGeometry(report, cont.solidArea, cont.crestArea, cont.count, cont.pointCount,
    field.wx0 + b.x0, field.wyTop + b.y0, field.wx0 + b.x1, field.wyTop + b.y1);
  report.submitted = !!drawn;
  raxSnowRenderReportFinish(report, null);
  return report;
}
function raxSnowWaveEmptyResult() { return { drawn: false, solid: false, report: null }; }

/* Canvas2D 路径（11-render 的回退后端）：单例场＋单例回报，零每帧分配。 */
var RAX_SNOW_WAVE_CANVAS_STATE = null;
function raxSnowWaveCanvasState() {
  if (!RAX_SNOW_WAVE_CANVAS_STATE) {
    RAX_SNOW_WAVE_CANVAS_STATE = { field: raxSnowDensityFieldCreate(), report: raxSnowWaveMakeReport(), cont: null, drawn: false };
  }
  return RAX_SNOW_WAVE_CANVAS_STATE;
}
function raxSnowWavePaintCanvas(ctx, patch, opts) {
  var st = raxSnowWaveCanvasState();
  var light = !!(opts && opts.light);
  var field = st.field, cont = null, drawn = false, solid = false;
  try {
    /* 画质档固定 1（44 阶梯 0..3 的中档网格）：Canvas2D 后端不跟随阶梯——场景的 setQuality 只下发给 26 的网格实例
     * （上面的 quality，按帧成本在 0..3 间升降），画布态是模块级的一份、没有帧成本自适应。要让画布也分档，
     * 得先给 RAX_SNOW_WAVE_CANVAS_STATE 加档位并让调用方传进来，再把这里的 1 换成档位（终审：此前这个 1 没有任何说明）。 */
    if (patch && (patch.count | 0) > 0 && patch.positions && raxSnowDensityBuild(field, patch, 1)) {
      cont = raxSnowDensityContours(field);
    } else { field.ok = false; }
  } catch (e) { field.ok = false; cont = null; }
  if (!cont || cont.count === 0) return raxSnowWaveEmptyResult();
  drawn = true;
  solid = cont.solidArea >= 4;
  st.cont = cont;
  st.drawn = true;
  var report = raxSnowWaveFillReport(st.report, patch, field, cont, "canvas2d", true);
  /* 绘制：三层等值线（lo→mid→hi），孔环与外环同路径 evenodd 打孔；渐变只此一条、沿补丁竖向。 */
  var color = raxSnowWaveColor(light);
  var tx = { x: field.wx0, y: field.wyTop };
  ctx.globalAlpha = 1;
  for (var lv = 0; lv < 3; lv++) {
    var started = false;
    for (var i = 0; i < cont.count; i++) {
      var ringPre = cont.rings[i];
      if (ringPre.level !== lv) continue;
      if (!started) { ctx.beginPath(); started = true; }
      for (var k0 = 0; k0 < ringPre.n; k0++) {
        var wx0 = tx.x + cont.points[(ringPre.start + k0) * 2], wy0 = tx.y + cont.points[(ringPre.start + k0) * 2 + 1];
        if (k0 === 0) ctx.moveTo(wx0, wy0); else ctx.lineTo(wx0, wy0);
      }
      ctx.closePath();
    }
    if (!started) continue;
    if (lv === 0 && typeof ctx.createLinearGradient === "function") {
      var g = ctx.createLinearGradient(0, field.wyTop, 0, field.floorY);
      g.addColorStop(0, color.crestCss); g.addColorStop(1, color.crestCss);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = lv === 2 ? color.bodyCss : color.crestCss;
    }
    ctx.globalAlpha = RAX_WAVE_RING_ALPHA[lv];
    if (typeof ctx.fill === "function") ctx.fill("evenodd");
    drawn = true;
  }
  /* 实体外环描边（孔环不描）：两趟扫描计数再画，不建临时数组。 */
  var edgesN = 0;
  for (var s = 0; s < cont.count; s++) if (cont.rings[s].level === 2 && !cont.rings[s].hole) edgesN++;
  if (edgesN > 0 && typeof ctx.stroke === "function") {
    ctx.beginPath();
    for (var e = 0; e < cont.count; e++) {
      var ring = cont.rings[e];
      if (ring.level !== 2 || ring.hole) continue;
      for (var k = 0; k < ring.n; k++) {
        var wx = tx.x + cont.points[(ring.start + k) * 2], wy = tx.y + cont.points[(ring.start + k) * 2 + 1];
        if (k === 0) ctx.moveTo(wx, wy); else ctx.lineTo(wx, wy);
      }
      ctx.closePath();
    }
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = color.edgeCss;
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  return { drawn: drawn, solid: solid, report: report };
}

/* ── GPU／Graphics 节点（42-scene 挂载时创建一次）。 */
function raxSnowCreateWaveMesh(opts) {
  var Pixi = opts && opts.Pixi ? opts.Pixi : null;
  var parent = opts && opts.parent ? opts.parent : null;
  var gfx = opts && opts.gfx ? opts.gfx : null;
  var gl = opts && opts.gl ? opts.gl : null;
  var nowMs = typeof performance !== "undefined" && performance.now ? function () { return performance.now(); } : function () { return Date.now(); };
  var appearance = opts && opts.appearance === "light" ? "light" : "dark";
  var quality = 1, destroyed = false;
  var field = raxSnowDensityFieldCreate();
  var report = raxSnowWaveMakeReport();
  var outline = typeof raxSnowWaveOutline === "function" ? { wave: null, contrib: new Uint8Array(1024), stats: { solidArea: 0, crestArea: 0, contours: 0, points: 0, x0: 0, y0: 0, x1: 0, y1: 0 } } : null;
  var stats = { mode: "graphics-rings", gridCols: 0, gridRows: 0, uploads: 0, uploadBytes: 0, vertices: 4, contours: 0,
    frameCostMs: 0, frames: 0, builds: 0, packs: 0, glsl: "es300", validation: "unchecked", quality: quality };
  /* canMesh：需要 Mesh／Geometry／Shader／Texture／CanvasSource 导出与一块真画布；gl 在场时先
   * 预编译本驱动的两套文本（41 的同款守卫），编译不过直接落 graphics-rings。 */
  var canMesh = !!(Pixi && typeof Pixi.Mesh === "function" && typeof Pixi.Geometry === "function" &&
    typeof Pixi.Shader === "function" && typeof Pixi.Shader.from === "function" &&
    typeof Pixi.Texture === "function" && typeof Pixi.CanvasSource === "function");
  var doc = opts && opts.document ? opts.document : (typeof document !== "undefined" && document && document.createElement ? document : null);
  if (canMesh && !doc) canMesh = false;
  var es300 = true;
  if (canMesh && gl && typeof gl.createShader === "function") {
    try { es300 = /WebGL 2/i.test(String(gl.getParameter(gl.VERSION))); } catch (e) { es300 = true; }
    var probe = raxSnowWaveValidateGlsl(gl, es300);
    stats.validation = probe.ok ? "ok" : String(probe.error || "").slice(0, 120);
    if (!probe.ok) canMesh = false;
  }
  stats.glsl = es300 ? "es300" : "es100";
  var shader = null, mesh = null, geometry = null, source = null, texture = null, canvas = null, ctx2d = null, image = null;
  var uGround = 0;
  if (canMesh) {
    try {
      var cv = doc.createElement("canvas");
      cv.width = RAX_SNOW_DENSITY_MAX_COLS; cv.height = RAX_SNOW_DENSITY_MAX_ROWS;
      ctx2d = cv.getContext("2d");
      image = ctx2d ? (typeof ctx2d.createImageData === "function" ? ctx2d.createImageData(cv.width, cv.height) : null) : null;
      if (!ctx2d || !image) { canMesh = false; }
      else {
        source = new Pixi.CanvasSource({ resource: cv, resolution: 1 });
        texture = new Pixi.Texture({ source: source });
        var pal0 = RAX_SNOW_PILE_PALETTES[appearance === "light" ? "light" : "dark"];
        shader = Pixi.Shader.from({
          gl: raxSnowWaveGlslVariant(es300, true),
          resources: {
            uDensity: source,
            waveUniforms: {
              uFrame: { value: new Float32Array([0, 0, 96, 50]), type: "vec4<f32>" },
              uTexRegion: { value: new Float32Array([48 / RAX_SNOW_DENSITY_MAX_COLS, 32 / RAX_SNOW_DENSITY_MAX_ROWS]), type: "vec2<f32>" },
              uTexel: { value: new Float32Array([1 / RAX_SNOW_DENSITY_MAX_COLS, 1 / RAX_SNOW_DENSITY_MAX_ROWS]), type: "vec2<f32>" },
              uLevels: { value: new Float32Array([RAX_SNOW_DENSITY_HI, RAX_SNOW_DENSITY_MID, RAX_SNOW_DENSITY_LO]), type: "vec3<f32>" },
              uParams: { value: new Float32Array([0.06, appearance === "light" ? 1 : 0, pal0.contactStrength, 1]), type: "vec4<f32>" },
              uTopColor: { value: new Float32Array(pal0.top), type: "vec3<f32>" },
              uMidColor: { value: new Float32Array(pal0.mid), type: "vec3<f32>" },
              uBotColor: { value: new Float32Array(pal0.bot), type: "vec3<f32>" },
              uContactColor: { value: new Float32Array(pal0.contact), type: "vec3<f32>" },
              uGroundY: { value: 0, type: "f32" }
            }
          }
        });
        var corner = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
        var index = new Uint16Array([0, 1, 2, 0, 2, 3]);
        geometry = new Pixi.Geometry({
          attributes: { aPosition: { buffer: corner, format: "float32x2", stride: 8 } },
          indexBuffer: index
        });
        mesh = new Pixi.Mesh({ geometry: geometry, shader: shader });
        mesh.label = "snow-wave-mesh";
        mesh.visible = false;
        if (parent && typeof parent.addChild === "function") parent.addChild(mesh);
        stats.mode = "mesh-glsl";
      }
    } catch (e) {
      shader = null; mesh = null; geometry = null; source = null; texture = null;
      canMesh = false;
      stats.validation = "shader-from: " + String(e && e.message || e).slice(0, 120);
      stats.mode = "graphics-rings";
    }
  }
  if (!gfx && Pixi && typeof Pixi.Graphics === "function" && parent && typeof parent.addChild === "function") {
    try { gfx = new Pixi.Graphics(); parent.addChild(gfx); } catch (e2) { gfx = null; }
  }
  function uniforms() { return shader && shader.resources && shader.resources.waveUniforms ? shader.resources.waveUniforms.uniforms : null; }
  function applyPalette(app) {
    appearance = app === "light" ? "light" : "dark";
    var u = uniforms();
    if (!u) return;
    var pal = RAX_SNOW_PILE_PALETTES[appearance === "light" ? "light" : "dark"];
    u.uTopColor[0] = pal.top[0]; u.uTopColor[1] = pal.top[1]; u.uTopColor[2] = pal.top[2];
    u.uMidColor[0] = pal.mid[0]; u.uMidColor[1] = pal.mid[1]; u.uMidColor[2] = pal.mid[2];
    u.uBotColor[0] = pal.bot[0]; u.uBotColor[1] = pal.bot[1]; u.uBotColor[2] = pal.bot[2];
    u.uContactColor[0] = pal.contact[0]; u.uContactColor[1] = pal.contact[1]; u.uContactColor[2] = pal.contact[2];
    u.uParams[2] = pal.contactStrength;
  }
  function clearGfx() {
    if (gfx) {
      if (typeof gfx.clear === "function") gfx.clear();
      gfx.didDraw = false;
    }
  }
  function hideMesh() { if (mesh) mesh.visible = false; }
  /* 等值线环 → Graphics（非零绕序打孔：外环与孔环的绕序由 25 的 MS 定向天然相反）。 */
  function drawRingsGfx(cont, field2, light) {
    if (!gfx) return;
    gfx.clear();
    var color = raxSnowWaveColor(light);
    var ops = gfx;
    for (var lv = 0; lv < 3; lv++) {
      var started = false;
      for (var i = 0; i < cont.count; i++) {
        var ring = cont.rings[i];
        if (ring.level !== lv) continue;
        for (var k = 0; k < ring.n; k++) {
          var wx = field2.wx0 + cont.points[(ring.start + k) * 2], wy = field2.wyTop + cont.points[(ring.start + k) * 2 + 1];
          if (k === 0) ops.moveTo(wx, wy); else ops.lineTo(wx, wy);
        }
        ops.closePath();
        started = true;
      }
      if (started) {
        ops.fill({ color: lv === 2 ? color.body : color.crest, alpha: RAX_WAVE_RING_ALPHA[lv] });
        ops.didDraw = true;
      }
    }
    /* 实体外环描边 */
    var hasEdge = false;
    for (var s = 0; s < cont.count; s++) if (cont.rings[s].level === 2 && !cont.rings[s].hole) { hasEdge = true; break; }
    if (hasEdge) {
      for (var e2 = 0; e2 < cont.count; e2++) {
        var ring2 = cont.rings[e2];
        if (ring2.level !== 2 || ring2.hole) continue;
        for (var k2 = 0; k2 < ring2.n; k2++) {
          var wx2 = field2.wx0 + cont.points[(ring2.start + k2) * 2], wy2 = field2.wyTop + cont.points[(ring2.start + k2) * 2 + 1];
          if (k2 === 0) ops.moveTo(wx2, wy2); else ops.lineTo(wx2, wy2);
        }
        ops.closePath();
      }
      ops.stroke({ width: 0.8, color: color.edge, alpha: 0.5 });
    }
    ops.didDraw = true;
  }
  /* 密度场 → 80×48 RGBA 小纹理（ρ/2、动量 ±900 线性、活动度）。只在降档后可能被采到的
   * 「护栏列／护栏行」（c=cols、r=rows）写零，防止线性过滤把上一档的陈旧纹素拖进边缘——
   * 其余未用区域 uv 够不到，不清。 */
  function packTexture(field2) {
    var data = image.data, cols = field2.cols, rows = field2.rows, c, r;
    var maxC = RAX_SNOW_DENSITY_MAX_COLS;
    for (r = 0; r <= rows; r++) {
      var g1 = (r * maxC + cols) * 4;
      data[g1] = 0; data[g1 + 1] = 128; data[g1 + 2] = 128; data[g1 + 3] = 0;
    }
    var rowBase = rows * maxC * 4;
    for (c = 0; c <= cols; c++) {
      var g2 = rowBase + c * 4;
      data[g2] = 0; data[g2 + 1] = 128; data[g2 + 2] = 128; data[g2 + 3] = 0;
    }
    for (r = 0; r < rows; r++) {
      var off = r * cols, texRow = r * maxC * 4;
      for (c = 0; c < cols; c++) {
        /* SnowFX 5.2 R4：打包 3×3 [1 2 1]² 平滑后的密度场（25 的 field.smooth）——Canvas2D 的等值轮廓本来就取自这份平滑场
         * （规格 §15.5「轮廓先经 3×3 平滑再取」），GPU 纹理却一直拿原始场：材料点格距（列 5px、层 3px）在原始场里留下逐行起伏，
         * 阈值把它们切成一摞水平叠板（板间露出底色缝、每板一道亮边），Canvas2D 同一帧却是一整块——两条后端的雪浪形状对不上。
         * 两边同吃平滑场后叠板并成整块、层理留给着色表达。动量通道不变。 */
        var z2 = texRow + c * 4, rho = field2.smooth[off + c];
        var v = rho * 127.5; if (v > 255) v = 255;
        var mx = field2.momX[off + c], my = field2.momY[off + c];
        data[z2] = v;
        data[z2 + 1] = mx * 0.00013888889 * 255 + 127.5;   /* 1/1800：编码对称到 0..255 */
        data[z2 + 2] = my * 0.00013888889 * 255 + 127.5;
        /* alpha 恒 255：vendored Pixi 的 CanvasSource 缺省 alphaMode="premultiply-alpha-on-upload"，
         * 上传时 rgb 会被 alpha 缩放——把活动度写进 alpha 等于把整张场的 rho／动量按活动度衰减
         * （静止格 u≈0.5 → 实体层直接掉到阈值之下、动量通道读出假速度），且 Canvas2D 路径不受影响，
         * 两条后端就此分叉。活动度本来也没被片元消费（uDensity 的 a 只被声明未使用）。 */
        data[z2 + 3] = 255;
      }
    }
    ctx2d.putImageData(image, 0, 0);
    source.update();
    stats.uploads++;
    stats.uploadBytes += maxC * RAX_SNOW_DENSITY_MAX_ROWS * 4;
    stats.packs++;
  }
  var lastGfxDrawn = false;
  var frameOut = { drawn: false, solid: false, report: null };   /* 逐帧复用的返回对象 */
  /* 每帧主路径（42 的 syncMpm 调）。 */
  function render(patch, opts2) {
    if (destroyed) return raxSnowWaveEmptyResult();
    var t0 = nowMs();
    var light = !!(opts2 && opts2.light);
    var frame = frameOut;
    frame.drawn = false; frame.solid = false; frame.report = null;
    stats.frames++;
    var q = quality;
    try {
      if (q >= 3) {
        /* 质量档 3：一维回退（39 的低成本路径）——没有 39 的旧夹具里画不出，按空帧处理。 */
        if (outline && patch && (patch.count | 0) > 0 && patch.positions) {
          outline.wave = raxSnowWaveOutline(patch, outline.wave || { n: 0, bin: 5, xs: new Float32Array(40), body: new Float32Array(40), crest: new Float32Array(40), loose: new Float32Array(40), ground: 0, solid: false, contrib: outline.contrib });
          var wave = outline.wave;
          if (wave.n >= 2 && (wave.solid || raxSnowWavePaint(wave, light).hasCrest)) {
            clearHide();
            gfx.clear();
            raxSnowWavePath(gfx, wave, 0);
            var paint = raxSnowWavePaint(wave, light);
            gfx.fill({ color: paint.body, alpha: paint.bodyAlpha });
            gfx.stroke({ width: 0.8, color: paint.edge, alpha: paint.edgeAlpha });
            if (paint.hasCrest) {
              raxSnowWavePath(gfx, wave, 1);
              gfx.fill({ color: paint.crest, alpha: paint.crestAlpha });
            }
            gfx.didDraw = true;
            /* 一维画法同样登记「gfx 在画」：降回网格／等值线路径时 clearGfx 靠这个标志清掉 Graphics——
             * 漏登记会让上一帧的一维雪浪残影与新雪浪叠画（质量档 3→2 切换后双重雪影）。 */
            lastGfxDrawn = true;
            var st1 = raxSnowWaveOutlineStats(wave, outline.stats);
            if (report) {
              raxSnowRenderReportBegin(report, patch, "pixi");
              for (var i0 = 0; i0 < Math.min(patch.count | 0, 1024); i0++) if (outline.contrib[i0]) raxSnowRenderReportContrib(report, i0);
              raxSnowRenderReportGeometry(report, st1.solidArea, st1.crestArea, st1.contours, st1.points, st1.x0, st1.y0, st1.x1, st1.y1);
              report.submitted = true;
              raxSnowRenderReportFinish(report, null);
            }
            frame.drawn = true;
            frame.solid = wave.solid === true;
            frame.report = report;
          }
        }
      } else if (patch && (patch.count | 0) > 0 && patch.positions && raxSnowDensityBuild(field, patch, q)) {
        var cont = raxSnowDensityContours(field);
        /* 回报契约：可处理的视图逐帧都填（空几何 → contributing=0／valid=false），drawn=false 时
         * 返回值里仍是 null（48 的 verdict 不会消费它），但诊断与测试可经 waveMesh.report() 读。 */
        var rep = raxSnowWaveFillReport(report, patch, field, cont, "pixi", cont.count > 0);
        if (cont.count > 0) {
          frame.drawn = true;
          frame.solid = cont.solidArea >= 4;
          frame.report = rep;
          if (mesh && canMesh) {
            if (lastGfxDrawn) clearGfx();
            lastGfxDrawn = false;
            packTexture(field);
            var u = uniforms();
            if (u) {
              u.uFrame[0] = field.wx0; u.uFrame[1] = field.wyTop; u.uFrame[2] = field.W; u.uFrame[3] = field.H;
              u.uTexRegion[0] = field.cols / RAX_SNOW_DENSITY_MAX_COLS;
              u.uTexRegion[1] = field.rows / RAX_SNOW_DENSITY_MAX_ROWS;
              u.uGroundY = field.floorY;
              u.uParams[1] = appearance === "light" ? 1 : 0;
            }
            mesh.visible = true;
          } else {
            clearHide();
            drawRingsGfx(cont, field, light);
            lastGfxDrawn = true;
          }
        }
      }
    } catch (e) {
      frame = raxSnowWaveEmptyResult();
    }
    if (!frame.drawn) {
      if (lastGfxDrawn) clearGfx();
      lastGfxDrawn = false;
      hideMesh();
      if (report) { report.valid = false; report.submitted = false; }
    }
    stats.gridCols = field.cols; stats.gridRows = field.rows;
    stats.contours = frame.drawn ? field.contours.count : 0;
    stats.quality = q;
    stats.frameCostMs = nowMs() - t0;
    return frame;
  }
  function clearHide() { hideMesh(); }
  return {
    render: render,
    hide: function () {
      if (destroyed) return;
      if (lastGfxDrawn) clearGfx();
      lastGfxDrawn = false;
      hideMesh();
    },
    setQuality: function (level) {
      var next = typeof level === "number" && level === level ? Math.max(0, Math.min(3, Math.floor(level))) : 1;
      if (next === quality) return;
      quality = next;
      stats.quality = quality;
      if (next >= 3) hideMesh();
    },
    setAppearance: function (app) { applyPalette(app === "light" ? "light" : "dark"); },
    setDpr: function (dpr) {
      var u = uniforms();
      if (u) u.uParams[0] = 1 / Math.max(1, Math.min(2, dpr || 1)) * 0.12;
    },
    invalidate: function () {
      /* 上下文恢复／外观变化：Pixi 的 BufferSystem 会丢 GL 记录——纹理源按画布重传，uniform 全量重写。 */
      if (source && typeof source.update === "function") { try { source.update(); } catch (e) { } }
      applyPalette(appearance);
      if (lastGfxDrawn) clearGfx();
      lastGfxDrawn = false;
    },
    stats: function () {
      stats.mode = destroyed ? "destroyed" : (quality >= 3 ? "graphics-1d" : (mesh ? "mesh-glsl" : "graphics-rings"));
      return Object.assign({}, stats);
    },
    report: function () { return report; },
    destroy: function () {
      if (destroyed) return;
      destroyed = true;
      if (mesh) {
        var p = mesh.parent;
        try { if (typeof mesh.destroy === "function") mesh.destroy({ geometry: true }); } catch (e) { }
        if (p && p.children) { var i = p.children.indexOf(mesh); if (i >= 0) p.children.splice(i, 1); }
        mesh = null;
      }
      if (shader) { try { if (typeof shader.destroy === "function") shader.destroy(); } catch (e2) { } shader = null; }
      if (texture) { try { if (typeof texture.destroy === "function") texture.destroy(); } catch (e3) { } texture = null; }
      if (source) { try { if (typeof source.destroy === "function") source.destroy(); } catch (e4) { } source = null; }
      if (lastGfxDrawn) clearGfx();
      lastGfxDrawn = false;
    }
  };
}
/* 每帧入口（42 传 waveMesh；补丁不在时 42 已先调 hide()）。 */
function raxSnowWaveRender(waveMesh, patch, opts) {
  if (!waveMesh || typeof waveMesh.render !== "function") return raxSnowWaveEmptyResult();
  return waveMesh.render(patch, opts);
}
/* 诊断／测试：内部回报对象（含 drawn=false 的帧——它们按契约返回 null，但判定过程仍可查）。 */
function raxSnowWaveReport(waveMesh) {
  if (!waveMesh || typeof waveMesh.report !== "function") return null;
  return waveMesh.report();
}
