/* SnowTale 侧的实例化雪花批适配（SnowFX v2 · B2，DESIGN「PixiJS v8 / WebGL2」§2 的试验路径）。
 * 通用实现在 FX：raxCreateInstancedQuadBatch（fx@1.1.0，INTEGRATION.md 归属表「批处理接口→FX」）——
 * 每个景深层（远／近）一个 Geometry＋Mesh，静态单位四边形＋一份交错实例缓冲（每片 12 个 float：x, y, scaleX,
 * scaleY, cos, sin, alpha, 染色槽, u0, v0, du, dv），每帧整段写入后用一次 Buffer.update 前缀上传，一次
 * drawElementsInstanced 画完该层。对照路径是既有的 Sprite 池（Pixi 批处理）。
 * 这里只做两件事：把三层染色（远／中／近）接到实例槽位 0／1／2；判定当前上下文能不能用——fx 不带该接口、
 * 拿不到活体 gl、不是 WebGL2、或 GLSL 预编译不过时返回原因，调用方保留 Sprite 池批处理。
 * 哪条路径默认启用由真机 A/B 决定（CPU 提交 p95 降幅 ≥10% 且帧时无退化），见 42-scene 的 flakePath。 */

/* 返回 { batch, why }：可用时 batch 非空、why 为空串；否则 batch 为 null、why 是进诊断的原因。 */
function raxSnowFlakeBatch(fx, Pixi, parents, atlasSource, gl) {
  var why;
  if (!fx || typeof fx.raxCreateInstancedQuadBatch !== "function") why = "fx-no-instanced-quad";
  else if (!gl || typeof gl.getParameter !== "function") why = "no-gl";
  else if (!/WebGL 2/i.test(String(gl.getParameter(gl.VERSION)))) why = "not-webgl2";
  if (why) return { batch: null, why: why };
  var batch = fx.raxCreateInstancedQuadBatch(Pixi, parents, atlasSource, gl);
  if (!batch.validate(gl)) { why = "glsl:" + batch.stats().validation; batch.destroy(); return { batch: null, why: why }; }
  var setTints = batch.setTints;
  batch.setTints = function (far, mid, near) { setTints([far, mid, near]); };
  return { batch: batch, why: "" };
}
