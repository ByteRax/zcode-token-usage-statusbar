# 第 2 轮（视觉）· 范围简报

先读 `<临时目录>/review/common-brief.md`（现场、硬规矩、闭环要求、报告格式），这里是这一轮的专属内容。你的代号 `RV-VIS`，
临时目录 `<临时目录>/rv-vis/`（自己建；截图、对照图都放这里）。

## 审什么（对抗视角：画面哪里不对，就用证据证明它不对）

雪的**视觉真实感与两套后端的一致性**，在 `src/theme-pack/snowtale/` 的这些分片里：

- `46-snow-material.js`＋`41-scene-pile-mesh.js`：单源 `RAX_SNOW_MAT` 与回退表 `RAX_SNOW_MAT_FALLBACK` 的键集、取值范围
  （负值／NaN／越界会不会进着色器）、`raxSnowGlslVariant` 的占位符是否全部被替换（漏一个就是着色器编译失败）、
  亮／暗外观两套取值的对比度（暗色下雪不能糊成一片灰、亮色下不能过曝失层理）、坡向光照 `facing`／前景层／深雪层去饱和／
  微晶闪点／水平层理／风纹这些 R2 新增项在**极窄面、极薄雪、DPR=1、DPR=2** 下的读数。
- `25-snow-density.js`、`26-wave-mesh.js`、`39-snow-display.js`：犁前雪浪的二维密度场（卷浪形状、质量从犁刀真实转来、不复制质量）、
  网格版与 Canvas2D 版（`raxSnowPlowWaveDraw`）的路径一致性、退化输入（空犁、零质量、负方向、窄面）下的绘制调用次数与 NaN。
- `27-dune-layers.js`：分层雪岸（前景层 ≤ 主层的质量与高度关系——前景层不得凭空多出雪）、线性化推导与朴素实现逐位等价
  （`<临时目录>/dune-equiv.cjs` 是主控的等价性脚本，可参考）、节流（≥0.1s）在 `invalidate`／`setSimple`／`setTime` 回拨／
  DPR 变化时是否立刻重建、DPR 变化后缓冲尺寸是否正确。
- `47-snow-paint-canvas.js`＋`11-render.js`：Canvas2D 画法与 GLSL 画法的**形**一致（轮廓、层理、阴影方向），记录型上下文下
  的填充数／透明度／颜色；`globalAlpha` 等上下文状态是否被污染（画完雪堆后没有复位就会影响后面画的东西）。
- 42 里由你负责审的绘制段（**只读**，问题写报告）：雪檐／雪崩的画法（块体骑在雪面上、滑动带、疤痕带）、犁车车辙、鼠标扫出的沟。

**画面证据**：用真实构建的包在无头 Chrome 里截图（真实 PixiJS WebGL＋真实 GLSL，不是 ZCode 真机）：

```
cd <worktree>
node scripts/snowfx52r2_preview.mjs --out <临时目录>/rv-vis/<批次> [--scene r2-03-left-dune-closeup,r2-04-right-dune-closeup,...] \
  [--baseline-root <临时目录>/baseline] [--record 8]
```

主控的终版对照正在产出，目录 `<临时目录>/r2preview-r5/`（`<场景>-baseline.png` 与 `<场景>-snowfx52r2.png`，同名 .json 是
截图那一刻的机器可读证据；先出 baseline 的 25 张，再出 R2 的 25 张，大约半小时出齐）。上一轮的成品在 `<临时目录>/r2preview-r4/`
与 `<临时目录>/r2preview-r3/`（只有 R2，没有基线）。**先审代码与契约，等 r5 出齐再看图**；自己补拍要等执行门打开。看图用 Read 工具（能直接看 PNG）。**每条视觉缺陷都要有图**：
指出图的路径、画面里的位置、为什么不对（对照真实雪的物理：安息角、粒径、风蚀面、背光／逆光）、改完再拍一张证明变好。
不许「看着还行」就算过；也不许为了好看去改物理（质量、安息角、犁车载重不归你）。

可选的调优方向（主控首轮记下的、还没做到位的）：前后层雪岸的可读性仍然偏弱（前景层阴影带不够清楚）；铲车压出的车辙在暗色宽幅下偏浅。

## 可写／只读

- **可写**：`src/theme-pack/snowtale/25-snow-density.js`、`26-wave-mesh.js`、`27-dune-layers.js`、`39-snow-display.js`、
  `41-scene-pile-mesh.js`、`46-snow-material.js`、`47-snow-paint-canvas.js`、`11-render.js`；
  `specs/snowtale-scene-v2.md` 里对应小节（口径变了才改）；
  测试：`tests/theme-snowfx-52r2-{material,material-glsl,wave-glsl,contours,layered-dunes,density}.test.cjs`、
  `tests/theme-snowfx-52-plow-wave.test.cjs`、`tests/overlay-theme-render.test.cjs`、`tests/theme-geometry-contract.test.cjs`
  以及你新建的 `tests/theme-snowfx-52r2-vis-*.test.cjs`。
- **只读**（发现问题写报告，附建议补丁）：其余全部文件，尤其 `10-snow-physics.js`、`28-cornice.js`、`29-avalanche.js`、
  `42-scene.js`、`30-plow-dynamics.js`、`31-mouse-snow.js`。

## 要跑的测试（交付前）

`node --test --test-timeout=120000 tests/theme-snowfx-52r2-*.test.cjs tests/theme-snowfx-52-*.test.cjs tests/overlay-theme-render.test.cjs tests/theme-geometry-contract.test.cjs`
——贴最终计数（应当全绿）。另外 `tests/theme-pack-build.test.cjs` 也要绿（分片清单变了它会红）。
