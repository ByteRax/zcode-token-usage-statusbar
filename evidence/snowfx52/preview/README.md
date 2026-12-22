# SnowFX 5.2 · 预览（13 个固定种子场景，前后对比）

**层级声明**：以下是「Chromium 无头预览」——用实际构建出的主题包（真实 PixiJS 8.23.0 WebGL 后端，`pileMode=mesh-glsl`）
在仿 ZCode 工作区的页面里挂载 SnowTale，固定种子、按场景推进若干秒后截图。**不是** ZCode Electron 真机，也不是隔离世界
（world id 1010）里的画面；真机效果需要维护者在 ZCode 里目视验收。

复现：`node scripts/snowfx52_preview.mjs --out <目录> --baseline-root <基线仓库>`（基线取 main 0ec3d35a 的 worktree；
每个场景约 40 s；独立临时 profile 的无头 Chrome，不读写、不连正在运行的 Chrome／ZCode）。

每张图**上＝main 0ec3d35a（snowtale 1.5.4），下＝SnowFX 5.2**（出图时版本号为 1.5.5，之后因与并行线撞号顺延为 1.5.6，仅版本串不同），同场景、同种子、同推进秒数；原图 2 倍像素密度，
这里缩到 50% 存为 JPEG。截图时刻的场景统计在 `scenes.json`（帧数、网格顶点数、上传字节、各承载面的峰高）。

## 场景

| 文件 | 视口 | 主题 | 推进 | 看什么 |
|---|---|---|---|---|
| `01-fresh-dark-wide.jpg` | 1440×900 @2x | 深色 | 2 s | 刚挂载：两侧雪丘与首帧同时出现 |
| `02-snowfall-dark-wide.jpg` | 1440×900 @2x | 深色 | 14 s | 降雪中：丘整体长高、轮廓保持 |
| `03-light-wide.jpg` | 1440×900 @2x | 浅色 | 6 s | 浅色主题下雪与白底的分离 |
| `04-narrow-dark.jpg` | 760×720 @2x | 深色 | 6 s | 窄窗：丘高按跨度收 |
| `05-plow-dark-wide.jpg` | 1440×900 @2x | 深色 | 9 s | 自动铲雪：输入框顶沿的铲车与斗前雪浪 |
| `06-dpr1-dark-wide.jpg` | 1440×900 @1x | 深色 | 6 s | 1 倍像素密度 |
| `07-closeup-dark-wide.jpg` | 底部 260px 特写 | 深色 | 14 s | 两侧雪丘的轮廓、坡向明暗、材质分层 |
| `08-closeup-light-wide.jpg` | 底部 260px 特写 | 浅色 | 14 s | 同上，浅色 |
| `09-left-dune-zoom.jpg` | 左丘 2× 放大 | 深色 | 14 s | 材质分层、坡向光照、角色踩在雪面上 |
| `10-left-dune-zoom-light.jpg` | 左丘 2× 放大 | 浅色 | 14 s | 同上，浅色 |
| `11-plow-light-wide.jpg` | 1440×900 @2x | 浅色 | 9 s | 浅色主题下自动铲雪 |
| `12-plow-unload-dark-wide.jpg` | 底部 260px 特写 | 深色 | 9 s | 自动铲雪特写：斗前雪浪、车后清出的车道 |
| `13-narrow-light-plow.jpg` | 760×720 @2x | 浅色 | 7 s | 窄屏带铲车 |

13 个场景在两版上都以 `mesh-glsl` 挂载成功（`status:mounting → status:running → firstFrame`）。

## 前后对比（截图里的可见差异）

- **两侧雪丘**：基线的地面是一整块顶到用户厚度上限的平板（`maxH` 恒 44 px），没有丘。5.2 首帧就有左右两座丘
  （宽屏峰高 108–111 px，峰位左右不同；窄窗 62 px），内坡陡、外坡缓，受光面暖白、背光面冷灰，深处的压实层颜色更冷。
  角色（驯鹿、精灵、北极熊、姜饼人）站在雪面顶上，树随雪面下沉。
- **铲雪车**：基线斗前是一个纯白三角楔形。5.2 斗前是按材料点画出的连续雪浪（实体带＋雪尖＋描边），铲过的输入框顶沿
  留下清出的车道（`05`、`11`、`12`、`13`）。卸雪（提斗把雪倒到同侧丘脚）发生在一瞬，这批固定时刻的截图没有拍到——
  由 `tests/theme-snowfx-52-plow-boundary.test.cjs` 以质量守恒与丘脚落点断言覆盖。
- **输入框（Dock）顶沿**：基线是一条圆滑的雪带；5.2 的顶面有起伏的棱与坡向明暗，铲车走过后留下清痕。
- **耗时**：同场景同秒数下两版渲染帧数持平（14 s 场景 831–834 帧，2 s 场景 111–114 帧）；雪堆网格顶点数 1374–1398（两个 760 宽的窄窗场景是 720／736）、
  每帧上传字节量级相同（`scenes.json`）。这是这一台机器上无头 Chrome 的数，不是 ZCode 真机帧率。

## 没有覆盖到的

- Canvas2D 回退后端不出图：在这个页面骨架里 eco 档与 `--disable-webgl` 两种方式在基线上就挂载失败
  （`mount_failed`／`render_failed`），属既有行为。Canvas2D 的绘制由 Node 记录型上下文的用例覆盖
  （`tests/theme-snowfx-52-gpu-layout`、`theme-snowfx-52-plow-wave`、`theme-snowfx-41-render`），不拿别的东西冒充回退路径的截图。
- 扫风、点击出坑、安息角滑落这些交互没有静态截图——由 `tests/theme-snowfx-52-snowbank*.test.cjs` 以质量守恒和
  轮廓断言覆盖；真机上的手感需要维护者在 ZCode 里试。
- 2× 放大下，坡面上相邻列压实度不同处会显出一条竖向接缝（雪堆材质按列取压实度的既有着色方式），没有改。
