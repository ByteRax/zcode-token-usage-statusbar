/* Instanced quad batch (fx@1.1.0): the generic batching interface behind SnowTale's instanced
 * snowflakes. One Geometry + Mesh per layer — a static unit quad (4 vertices, 6 indices) and one
 * interleaved instance buffer that the caller repacks every frame (STRIDE floats per instance) —
 * so a layer is one prefix Buffer.update followed by one drawElementsInstanced. It replaces a pool
 * of Sprites going through the batch pipe: no display object per particle, no per-object transform
 * update, and only the instances packed this frame are submitted.
 *
 * Instance layout (STRIDE = 12 floats): x, y, width, height, cos, sin, alpha, tintSlot (0/1/2 →
 * uTint0/1/2), u0, v0, du, dv. The quad is the unit square (-0.5..0.5) sized to (width, height) CSS px,
 * then rotated, then translated — the same footprint and centre anchor as a Sprite with anchor
 * (0.5, 0.5) whose scale is (width / frame.width, height / frame.height). Rotation uses
 * (cos, sin) = (aRot.x, aRot.y) — first component local.x*cos - local.y*sin, second local.x*sin + local.y*cos.
 * UVs are normalised by
 * the source's logical size (source.width/height), exactly like Texture.updateUvs().
 *
 * Verified against the vendored 8.23.0 source: an attribute with instance: true gets
 * vertexAttribDivisor; geometry.instanceCount ≠ 1 makes GeometrySystem.draw issue
 * drawElementsInstanced; a Buffer passed as attr.buffer is the one GL buffer shared by every
 * attribute naming it (ParticleContainer does the same); Buffer.update(size, offset) is a
 * bufferSubData of the used prefix only. Mesh draws with State.for2d() like the batch pipe, and
 * the atlas is premultiplied on upload (Pixi 8 alphaMode), so the output stays premultiplied and
 * alpha is applied once. The GLSL exists as an ES 300 text (carrying "#version 300 es" — GlProgram
 * only compiles in ES 3.00 mode when the fragment source holds that header) and an ES 100 text.
 * Nothing here touches host GL state: the only raw-GL use is validate(), a throwaway compile +
 * link that binds nothing. */
var RAX_QUAD_STRIDE = 12;   /* float 数／实例 */
var RAX_QUAD_VERT_BODY = [
  "precision highp float;",
  "@IN@ vec2 aCorner;",
  "@IN@ vec4 aPos;",      /* x, y, width, height（CSS px） */
  "@IN@ vec4 aRot;",      /* cos, sin, alpha, tintSlot */
  "@IN@ vec4 aUv;",       /* u0, v0, du, dv（图集归一化 UV） */
  "uniform mat3 uProjectionMatrix;",
  "uniform mat3 uWorldTransformMatrix;",
  "uniform mat3 uTransformMatrix;",
  "uniform vec3 uTint0;",
  "uniform vec3 uTint1;",
  "uniform vec3 uTint2;",
  "@OUT@ vec2 vUv;",
  "@OUT@ vec4 vColor;",
  "void main() {",
  "  vec2 local = aCorner * aPos.zw;",
  "  vec2 rotated = vec2(local.x * aRot.x - local.y * aRot.y, local.x * aRot.y + local.y * aRot.x);",
  "  vec3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(aPos.xy + rotated, 1.0);",
  "  gl_Position = vec4(mvp.xy, 0.0, 1.0);",
  "  vUv = aUv.xy + (aCorner + 0.5) * aUv.zw;",
  "  vec3 tint = aRot.w < 0.5 ? uTint0 : (aRot.w < 1.5 ? uTint1 : uTint2);",
  "  vColor = vec4(tint * aRot.z, aRot.z);",
  "}"
].join("\n");
var RAX_QUAD_FRAG_BODY = [
  "precision mediump float;",
  "@IN@ vec2 vUv;",
  "@IN@ vec4 vColor;",
  "uniform sampler2D uAtlas;",
  "@OUTCOLOR@",
  "void main() {",
  "  vec4 tex = @TEX@(uAtlas, vUv);",
  "  @COLOR@ = tex * vColor;",
  "}"
].join("\n");
function raxQuadIsEs300(gl) {
  if (!gl || typeof gl.getParameter !== "function") return true;
  try { return /WebGL 2/i.test(String(gl.getParameter(gl.VERSION))); } catch (e) { return true; }
}
function raxQuadGlsl(es300) {
  var header = es300 ? "#version 300 es\n" : "";
  var vert = RAX_QUAD_VERT_BODY.replace(/@IN@/g, es300 ? "in" : "attribute").replace(/@OUT@/g, es300 ? "out" : "varying");
  var frag = RAX_QUAD_FRAG_BODY.replace(/@IN@/g, es300 ? "in" : "varying").replace(/@OUTCOLOR@/g, es300 ? "out vec4 finalColor;" : "")
    .replace(/@TEX@/g, es300 ? "texture" : "texture2D").replace(/@COLOR@/g, es300 ? "finalColor" : "gl_FragColor");
  return { vertex: header + vert, fragment: header + frag };
}
/* 一次性编译＋链接本上下文版本的那套文本（不 useProgram、不绑任何状态）。 */
function raxQuadProgramOk(gl, es300) {
  var text = raxQuadGlsl(es300), v = null, f = null, p = null, ok = false;
  try {
    v = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(v, text.vertex); gl.compileShader(v);
    f = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(f, text.fragment); gl.compileShader(f);
    if (!gl.getShaderParameter(v, gl.COMPILE_STATUS) || !gl.getShaderParameter(f, gl.COMPILE_STATUS)) return false;
    p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
    ok = !!gl.getProgramParameter(p, gl.LINK_STATUS);
  } catch (e) { ok = false; } finally {
    try { if (p) gl.deleteProgram(p); if (v) gl.deleteShader(v); if (f) gl.deleteShader(f); } catch (e2) { }
  }
  return ok;
}

/* Pixi（包的 11 个导出名）、层名→父容器（每层一个 Geometry＋Mesh，各自的实例缓冲）、图集 TextureSource
 * （共用一个 Shader）、活体 gl（判定 GLSL 版本并预编译，可为 null）。update(layers)：层名→扁平 float 数组
 * （每实例 STRIDE 个：x, y, width, height, cos, sin, alpha, tintSlot, u0, v0, du, dv）。 */
function raxCreateInstancedQuadBatch(Pixi, parents, atlasSource, gl) {
  var es300 = raxQuadIsEs300(gl);
  var tints = [new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1]), new Float32Array([1, 1, 1])];
  /* resources：uAtlas 是图集 TextureSource（按名绑定采样器），tintUniforms 是均匀组。 */
  var shader = Pixi.Shader.from({ gl: raxQuadGlsl(es300), resources: { uAtlas: atlasSource, tintUniforms: {
    uTint0: { value: tints[0], type: "vec3<f32>" }, uTint1: { value: tints[1], type: "vec3<f32>" }, uTint2: { value: tints[2], type: "vec3<f32>" } } } });
  var corner = new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]);
  var index = new Uint16Array([0, 1, 2, 0, 2, 3]);
  var names = Object.keys(parents || {}), nodes = {};
  var stats = { instances: 0, layers: 0, uploads: 0, bytes: 0, reallocations: 0, glsl: es300 ? "es300" : "es100", validation: "unchecked" };
  var strideBytes = RAX_QUAD_STRIDE * 4;
  function makeNode(name) {
    var data = new Float32Array(256 * RAX_QUAD_STRIDE);
    /* 三个实例属性必须指向同一个 Buffer 实例（各带自己的 offset／instance 标记）：直接把类型化数组写进
     * 三个属性定义会各建一个 Buffer、各占一个 GL 缓冲，后两个永远拿不到数据。Buffer 不在包的导出名里，
     * 所以先建 aPos 再用 geometry.addAttribute 把同一个 Buffer 挂给 aRot／aUv。 */
    var geometry = new Pixi.Geometry({
      attributes: {
        aCorner: { buffer: corner, format: "float32x2", stride: 8 },
        aPos: { buffer: data, format: "float32x4", stride: strideBytes, offset: 0, instance: true }
      },
      indexBuffer: index
    });
    var buffer = geometry.getBuffer("aPos");
    geometry.addAttribute("aRot", { buffer: buffer, format: "float32x4", stride: strideBytes, offset: 16, instance: true });
    geometry.addAttribute("aUv", { buffer: buffer, format: "float32x4", stride: strideBytes, offset: 32, instance: true });
    geometry.instanceCount = 0;
    var mesh = new Pixi.Mesh({ geometry: geometry, shader: shader });
    mesh.label = "fx-quad-batch-" + name;
    mesh.visible = false;
    parents[name].addChild(mesh);
    var node = { data: data, cap: 256, used: 0, geometry: geometry, buffer: buffer, mesh: mesh };
    nodes[name] = node;
    return node;
  }
  var destroyed = false, lastTints = [-1, -1, -1];
  function eachNode(fn) { for (var i = 0; i < names.length; i++) if (nodes[names[i]]) fn(nodes[names[i]]); }
  return {
    stride: RAX_QUAD_STRIDE,
    update: function (layers) {
      if (destroyed) return 0;   /* 销毁后不再在旧父容器上重建节点 */
      var total = 0, live = 0;
      for (var li = 0; li < names.length; li++) {
        var items = layers && layers[names[li]], n = items ? Math.floor(items.length / RAX_QUAD_STRIDE) : 0;
        var node = nodes[names[li]];
        if (!node && n) node = makeNode(names[li]);
        if (!node) continue;
        if (!n) { node.mesh.visible = false; node.geometry.instanceCount = 0; node.used = 0; continue; }
        if (n > node.cap) {
          while (node.cap < n) node.cap *= 2;
          node.data = new Float32Array(node.cap * RAX_QUAD_STRIDE);
          node.buffer.data = node.data;
          stats.reallocations++;
        }
        node.data.set(items, 0);
        node.buffer.update(n * strideBytes, 0);   /* 只传用到的前缀，不重分配 */
        node.geometry.instanceCount = n;
        node.mesh.visible = true;
        node.used = n;
        stats.uploads++; stats.bytes += n * strideBytes;
        total += n; live++;
      }
      stats.instances = total;
      stats.layers = live;
      return total;
    },
    /* 三个染色槽（0xRRGGBB），实例的 tintSlot 选其一。值没变就直接返回（每帧都会被调用，染色只在切换外观时变）；
     * 直接写均匀组里的数组，不分配。 */
    setTints: function (list) {
      var u = shader.resources && shader.resources.tintUniforms ? shader.resources.tintUniforms.uniforms : null;
      if (!u) return;
      for (var i = 0; i < 3; i++) {
        var v = Number(list && list[i]) || 0;
        if (v === lastTints[i]) continue;
        lastTints[i] = v;
        var arr = u["uTint" + i];
        arr[0] = ((v >> 16) & 255) / 255; arr[1] = ((v >> 8) & 255) / 255; arr[2] = (v & 255) / 255;
      }
    },
    /* 能力与材质预检：WebGL1 须有 ANGLE_instanced_arrays（Pixi 经该扩展走实例化），并把本上下文版本的
     * GLSL 真编译链接一次。没有可探测的 gl（测试桩）视为通过。结果留在 stats().validation。 */
    validate: function (context) {
      var g = context || gl;
      if (!g || typeof g.createProgram !== "function") { stats.validation = "unchecked"; return true; }
      var es3 = raxQuadIsEs300(g);
      if (!es3 && typeof g.getExtension === "function" && !g.getExtension("ANGLE_instanced_arrays")) { stats.validation = "no-instancing"; return false; }
      stats.validation = raxQuadProgramOk(g, es3) ? "ok" : "glsl";
      return stats.validation === "ok";
    },
    /* 上下文恢复：Pixi 在 contextChange 时已丢弃全部 GL 缓冲记录，下一帧按 bufferData 整段重建；这里再把同一份数据
     * 重新登记一次（Buffer 对同一引用的赋值只发 update：让 updateID 前进、整段前缀重传），与调用方的全量重绘叠加。 */
    invalidate: function () { if (destroyed) return; eachNode(function (node) { node.buffer.data = node.data; }); },
    stats: function () { return Object.assign({}, stats); },
    destroy: function () {
      if (destroyed) return;
      destroyed = true;
      eachNode(function (node) { try { node.mesh.destroy({ geometry: true, shader: false }); } catch (e) { } });
      nodes = {};
      try { shader.destroy(); } catch (e) { }
    }
  };
}
