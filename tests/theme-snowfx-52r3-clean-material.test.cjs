"use strict";
/* SnowFX 5.2 R3 · 纯净新雪——材质契约的文本守卫（真实像素的数值回归在 theme-snowfx-52r3-material-output）。
 *
 * 2026-12-27 真机取证的三条根因与这里的对应：
 *  ① 灰色污斑＝低频随机噪声直接压暗整片雪面（macroRaw 的 18% AO）与 13px 级 macro 颗粒 → 片元里不得再有任何低频随机遮蔽；
 *  ② 竖向条纹＝依赖坡度的明暗（facing／ndl／n2.x）与曲率 AO 走全高 → 凡写进 snow／col 的坡度项必须带 formW 深度门，
 *     light 只允许在「深度混合」那一句之前无门地算，之后整体按 formW 混回漫射光；
 *  ③ 沉积纹理横向过密（0.55／px ≈ 1.8px 一道）→ 层理横向波长 ≥ 25px、纵向 ≈ 11px、幅度 ≤ 0.01。
 * 另钉：噪声采样预算（vnoise ≤ 6 次／片元，旧 10 次）、uTime 只进风纹漂移与微晶闪烁、46 与 41 回退表逐键相同、
 * 调色板朝「洁净冷白→冰蓝」、雪花贴图外圈与深色主题 tint 不再是蓝灰。 */
const test = require("node:test");
const assert = require("node:assert/strict");
const pack = require("./helpers/theme-pack-load.cjs");

function load(names, exported) {
  const source = names.map((n) => pack.fragmentSource(n)).join("\n");
  return new Function(source + "\nreturn {" + exported.join(",") + "};")();
}
const CORE = ["39-snow-display", "41-scene-pile-mesh"];
const WITH46 = [...CORE, "46-snow-material"];
const fragApi = () => load(WITH46, ["RAX_SNOW_MESH_FRAG_BODY", "RAX_SNOW_MAT", "RAX_SNOW_MAT_FALLBACK", "RAX_SNOW_PILE_PALETTES", "RAX_SNOW_POWDER", "raxSnowGlslVariant"]);

test("无随机大面积 AO：片元里没有 macroN／macroRaw／macro 颗粒，遮蔽只来自曲率（几何凹陷）且随深度衰减", () => {
  const { RAX_SNOW_MESH_FRAG_BODY: body } = fragApi();
  for (const banned of ["macroN", "macroN2", "macroRaw", "float macro "]) assert.ok(!body.includes(banned), "片元不再出现 " + banned);
  assert.match(body, /^  float ao = 1\.0 - @M_CURV_AO@ \* smoothstep\(0\.02, 0\.35, vCurv\) \* formW \* 0\.55;$/m, "AO＝曲率凹陷 × 深度门（平坦面恒为 1）");
  assert.ok(!/ao \*=/.test(body), "没有第二处乘 AO 的语句（旧的随机 AO 走这条路）");
  assert.match(body, /^  vec2 n2 = vec2\(-clamp\(vSlope, -1\.0, 1\.0\) \* 0\.75 - microNX \* 0\.075, -1\.0\);$/m, "法线只由实际坡度与细颗粒决定");
});

test("坡度光照深度衰减：写进 snow／col 的坡度项都带 formW；light 的无门计算只在深度混合句之前；背光边与前景层同受深度门", () => {
  const { RAX_SNOW_MESH_FRAG_BODY: body } = fragApi();
  const lines = body.split("\n");
  const mixRe = /^  light = mix\(1\.0, light \+ @M_CURV_LIGHT@ \* convex, @M_FORM_DEPTH_MIX@ \* formW\);$/m;
  const mixAt = lines.findIndex((l) => mixRe.test(l));
  assert.ok(mixAt > 0, "深度混合句在：light 整体按 formW 混回漫射光");
  /* 允许无门地写 light 的只有深度混合之前的两句：基础环境光＋漫反射、按 facing 调制——它们的产物随即被混合句整体门控。 */
  const preMix = ["  float light = 0.70 + 0.46 * ndl;", "  light *= @M_FORM_LIGHT_LO@ + @M_FORM_LIGHT_GAIN@ * facing;"];
  const slopeTerms = /(\bfacing\b|\bndl\b|n2\.x)/;
  lines.forEach((line, i) => {
    const writesLight = /^  light (\*=|\+=|=)/.test(line), writesColor = /^  (snow|col) (\*=|\+=|=)/.test(line);
    if (!(writesLight || writesColor) || !slopeTerms.test(line)) return;
    if (writesLight && i < mixAt) { assert.ok(preMix.includes(line), "深度混合之前无门写 light 的只能是这两句：" + line); return; }
    assert.ok(line.includes("formW"), "坡度项写进颜色必须带深度门 formW：" + line);
  });
  assert.match(body, /^  float leeward = clamp\(n2\.x \* 0\.9, 0\.0, 1\.0\) \* formW;$/m, "背光冷色边随深度衰减");
  assert.match(body, /isFront \* \(1\.0 - facing\) \* 0\.55 \* formW\);/, "前景层背光冷灰随深度衰减");
  /* 薄雪（≤4px）的透光项是唯一例外：整列都在近表层，深度门对它没有意义。 */
  assert.match(body, /^  float sss = \(1\.0 - smoothstep\(0\.0, 4\.0, thick\)\) \* \(0\.35 \+ 0\.65 \* ndl\);$/m, "薄雪透光只对 ≤4px 的雪生效");
});

test("沉积层理横向拉长、极低对比：采样 (x·fx, 离地高度·fy)，fx＜fy，幅度 ≤ 0.01，不含 uTime", () => {
  const { RAX_SNOW_MESH_FRAG_BODY: body, RAX_SNOW_MAT: m } = fragApi();
  assert.match(body, /^  float strata = \(vnoise\(vec2\(surfUV\.x \* @M_STRATA_FX@ \+ 7\.0, surfUV\.y \* @M_STRATA_FY@\)\) - 0\.5\) \* 2\.0;$/m,
    "层理沿水平方向拉长、y 取离地高度（不跟随陡坡轮廓）");
  const amp = body.match(/snow \+= vec3\((0\.[0-9]+), (0\.[0-9]+), (0\.[0-9]+)\) \* strata/);
  assert.ok(amp, "层理写进 snow");
  for (const a of amp.slice(1)) assert.ok(Number(a) <= 0.01, "层理幅度 ≤ 0.01：" + a);
  assert.ok(m.strata.fx < m.strata.fy && m.strata.fx <= 0.04, "横向波长 ≥ 25px（fx=" + m.strata.fx + "）、纵向 ≈ 11px（fy=" + m.strata.fy + "）");
  assert.ok(!/float strata = [^;]*uTime/.test(body), "层理是静态的");
});

test("时间稳定性与噪声预算：vnoise ≤ 6 次／片元（旧 10 次），uTime 只进风纹漂移与微晶闪烁", () => {
  const { RAX_SNOW_MESH_FRAG_BODY: body } = fragApi();
  const calls = (body.match(/vnoise\(/g) || []).length - 1;   /* 减去 vnoise 自身的定义 */
  assert.ok(calls <= 6, "片元噪声采样次数 ≤ 6：" + calls);
  for (const line of body.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")) {
    if (!line.includes("uTime")) continue;
    assert.ok(line.includes("sasDrift") || line.includes("shimmer") || line.includes("uniform float uTime"), "uTime 只出现在风纹漂移／微晶闪烁：" + line);
  }
  const grain = body.split("\n").find((l) => l.includes("float grain ="));
  assert.ok(grain && !/macro|\buTime\b/.test(grain) && grain.includes("fine * 0.5 + dust * 0.28"), "颗粒只有细粉两档、不含 uTime：" + grain);
});

test("46 与 41 回退表：深度混合比、层理横向频率、风纹波长两表逐键相同，取值在纯净新雪的区间", () => {
  const { RAX_SNOW_MAT: m, RAX_SNOW_MAT_FALLBACK: f } = fragApi();
  for (const tbl of [m, f]) {
    assert.equal(tbl.form.depthMix, 0.55, "坡向明暗在雪面保留 55%");
    assert.equal(tbl.strata.fx, 0.035, "层理横向频率");
    assert.ok(tbl.sastrugi.freqX <= 0.04 && tbl.sastrugi.gain <= 0.02, "风纹沿风向拉长（波长 ≥ 25px）、对比度低");
    assert.ok(tbl.packDesat <= 0.2, "压实层不再往中性灰收（≤ 0.2）");
  }
  assert.deepEqual([f.form.depthMix, f.strata.fx, f.sastrugi.freqX, f.sastrugi.gain, f.packDesat], [m.form.depthMix, m.strata.fx, m.sastrugi.freqX, m.sastrugi.gain, m.packDesat], "两表同值");
  const v = load(WITH46, ["raxSnowGlslVariant"]).raxSnowGlslVariant(true, true).fragment;
  assert.ok(v.includes("0.5500 * formW)") && v.includes("surfUV.x * 0.0350 + 7.0, surfUV.y * 0.0900)"), "解析进 GLSL 的就是 46 的值");
});

test("调色板朝洁净冷白→冰蓝：顶部近白、内部压实层不暗于 0.80、接触影 ≥ 0.60、冷色偏向克制（接触影 ≤ 0.24、其余 ≤ 0.16）、顶部最亮", () => {
  const { RAX_SNOW_PILE_PALETTES: pal } = fragApi();
  for (const name of ["dark", "light"]) {
    const p = pal[name];
    assert.ok(Math.min(...p.top) >= 0.985, name + " 顶部新雪近白");
    assert.ok(p.bot[0] >= 0.80 && p.contact[0] >= 0.60, name + " 内部压实雪与接触影都不发灰发黑");
    for (const key of ["mid", "bot", "contact"]) assert.ok(p[key][2] > p[key][0] && p[key][2] - p[key][0] <= (key === "contact" ? 0.24 : 0.16), name + " " + key + " 保持轻微冷色偏向");
    assert.ok(p.top[0] > p.mid[0] && p.mid[0] > p.bot[0] && p.bot[0] > p.contact[0], name + " 顶部新雪 → 主体 → 内部 → 接触影逐级变深");
  }
});

test("雪花贴图外圈与深色主题 tint 不再是蓝灰：halo／edge 各通道 ≥ 220，深色 tintFar／tintMid 各通道 ≥ 0xf0，浅色主题不动", () => {
  const { RAX_SNOW_POWDER: powder } = fragApi();
  for (const key of ["halo", "edge"]) assert.ok(Math.min(...powder[key]) >= 220, "雪花贴图外圈 " + key + " 是近白：" + powder[key]);
  const scene = pack.fragmentSource("42-scene");
  const far = scene.match(/var tintFar = appearance === "light" \? (0x[0-9a-f]+) : (0x[0-9a-f]+);/), mid = scene.match(/var tintMid = appearance === "light" \? (0x[0-9a-f]+) : (0x[0-9a-f]+);/);
  assert.ok(far && mid, "tint 行在");
  assert.equal(far[1], "0x8aa3be", "浅色主题远景 tint 不动（白底上要靠冷灰才看得见）");
  for (const [label, hex] of [["tintFar", far[2]], ["tintMid", mid[2]]]) {
    const v = parseInt(hex, 16);
    assert.ok(((v >> 16) & 255) >= 0xf0 && ((v >> 8) & 255) >= 0xf0 && (v & 255) >= 0xf0, "深色主题 " + label + " 各通道 ≥ 0xf0：" + hex);
  }
  assert.match(scene, /topFade \* \(0\.94 \+ 0\.18 \* zNorm\)\)/, "远景亮度项下限抬到 0.94（仍由 z 表达远近）");
});
