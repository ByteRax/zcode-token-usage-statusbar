# SnowTale Theme FX Runtime · PixiJS v8 GPU 重构说明

> **交付形态更新（2026-12-17，specs/theme-on-demand.md）**：本文第三～七节的性能实测与审查记录仍然有效；
> 第八节起涉及交付链的描述已按需下载架构改写。Pixi 与 SnowTale 场景不再是主包文件：
> `theme-engine.js` 主包交付链（`scripts/build_theme_engine.py` 构建、`sync_plugin.FILES` 登记、主进程事务注入、
> 主世界执行）整体退役，改为 `scripts/theme_pkg.py` 构建独立主题包（`pixi`／`fx`／`snowtale`），
> 经清单校验与内容寻址摘要把关后按需下载到数据目录，在**隔离世界**（world id 1010）执行；雪场景源码移至
> `src/theme-pack/snowtale/`，overlay 侧只保留 9 个主题常驻分片。包模型、清单校验、锁与下载规则见
> specs/theme-on-demand.md 与 `docs/theme-packages.md`。

## 一、架构

```
src/theme-engine/                  ← FX 包源码（不进 overlay.js 拼接，也不进主插件包）
├── runtime/
│   ├── fx-runtime.js              统一生命周期：mount/update/resize/setTheme/setQuality/pause/resume/dispose/getStatus
│   ├── fx-batch.js                实例化四边形批 raxCreateInstancedQuadBatch（fx 1.1.0，SnowTale 实例化雪花的通用接口）
│   ├── fx-clock.js                单一 rAF、固定步长 1/60、有界补帧（maxSteps=4）、墙钟跳变不加速
│   ├── fx-quality.js              off/low/medium/high/ultra 五档，带迟滞的自动降级与恢复
│   ├── fx-visibility.js           页面隐藏停拍、恢复不补算历史物理
│   ├── fx-resize.js               ResizeObserver + DPR 几何缓存（零每帧 getBoundingClientRect）
│   └── fx-events.js               同步事件总线
├── motion/rax-motion.js           RaxMotion：spring/ease/stagger/squash-stretch/取消/reduced-motion
├── integration/host-surface-adapter.js   SurfaceRegistry（CSS 像素、左上原点）
├── renderers/
│   ├── pixi-renderer.js           PixiJS v8 WebGL2 适配器、纹理缓存、context lost/restored
│   └── webgl2-renderer.js         未来 Prism/wallpaper 的原生 WebGL2 Shader Layer 接口
├── vendor/pixi.js/8.23.0/         vendored PixiJS（MIT，SHA-512 校验）→ pixi 包原样内嵌
└── index.js

src/theme-pack/snowtale/           SnowTale 包源码（按文件名序：雪场景、宿主几何、设置界面、入口等）
scripts/theme_pkg.py               主题包构建器：build/catalog/dry-run/check 等（specs/theme-on-demand.md §13.1）
src/overlay/05-theme-external.js    外部主题冲突探测（与 Core 共享：进 overlay 供面板预检，也内联进 snowtale 包）
```

## 二、渲染链路与降级

主包只携带 overlay 常驻分片（turn-stats.js → overlay.js 一个事务）；主题包字节经清单校验后逐字拼装、
在隔离世界里执行，与状态条核心注入相互独立——主题包缺失、损坏或执行失败时，状态条本体不受任何影响，
雪景回落原生外观并给出修复入口。
渲染链路本身不变：SnowTale 场景优先创建 Pixi 运行时；WebGL2 不可用、CSP 阻塞或初始化失败时自动回落到
Canvas2D 渲染器，场景不会黑屏。切换时保证同一 layer 只保留一个活跃画布。

`theme-trust.cjs`（信任根）已登记进 `sync_plugin.FILES` 与 `COLD_FILES`（根正本 → 插件副本 → 运行目录）、
`install.py.RUNTIME_FILES`、`overlay_install.py.RUNTIME_FILES`、`release_tool.SYNC_FILES`、
`release_unpack.PLUGIN_FILES`、两份 `plugin.json` 的 `packageLayout.files`、`check_all.SYNTAX_TARGETS`、
`deploy_hot.COLD_FILES` 与 restart-hash 名单；主题包构建器 `scripts/theme_pkg.py` 取代
`scripts/build_theme_engine.py` 进 `sync_plugin._BUNDLE_BUILDERS`，发布预检由
`release_tool.py preflight → theme_pkg.py release-inputs` 裁决。

## 三、实测性能（PixiJS 8.23.0 WebGL2）

### 3.1 真实 Electron（ZCode Dev 实例，CDP 19250，1775×1111 Retina 2× → 3550×2222）

| 指标 | 实测值 | 说明 |
|---|---:|---|
| FPS | **59.9** | 180 个 rAF 周期对应 181 帧渲染（1:1 单一 rAF，已关闭 Pixi `autoStart` ticker） |
| 平均帧时间 | **16.68 ms** | 60Hz 显示器垂直同步满帧 |
| P50 / P95 / P99 / Max | **16.7 / 18.3 / 18.5 / 18.8 ms** | 0 长帧（均远低于 50 ms 降级阈值） |
| JS 堆 | **149.7 → 149.7 MB（+0.0 MB）** | 180 帧零堆增长 |
| 画布与异常 | **1 个 WebGL2 canvas，0 控制台异常** | `data-rax-theme-canvas="pixi"` |

### 3.2 独立浏览器参考（1280×800，高刷屏）

| 指标 | PixiJS v8 GPU | 说明 |
|---|---:|---|
| FPS | **121** | requestAnimationFrame 实测 90 帧均值 |
| 平均帧时间 | **8.3 ms** | |
| P95 帧时间 | **9.5 ms** | |
| JS 堆 | **51 MB** | 含 Pixi 运行时 |
| 画布 | 1 个 WebGL2 canvas | `data-rax-theme-canvas="pixi"` |

## 四、验收证据

| 场景 | 文件 |
|---|---|
| 深色主题完整场景（六伙伴＋树＋彩灯＋积雪） | `evidence/pixi-gpu/01-dark-full-scene.png` |
| 圣诞老人＋四匹驯鹿雪橇沿途撒四色礼盒 | `evidence/pixi-gpu/02-santa-sleigh-gifts.png` |
| 铲雪车推雪浪＋伙伴拆盲盒奖励链路 | `evidence/pixi-gpu/03-plow-blindbox-chain.png` |
| 浅色主题（冷蓝边缘积雪＋冷蓝冰晶） | `evidence/pixi-gpu/04-light-theme.png` |
| Canvas2D 回落基线（无 WebGL2 环境） | `evidence/pixi-gpu/05-canvas2d-fallback-baseline.png` |
| 真实 Electron（Canvas2D 回落，六伙伴同屏） | `evidence/pixi-gpu/06-electron-canvas2d-fallback.png` |
| 真实 Electron Pixi GPU 全景（无彩灯、六伙伴＋雪人完整） | `evidence/pixi-gpu/11-electron-dev-pixi-unclipped-snowman.png` |
| 真实 Electron Pixi GPU 特写（雪人避开 `1 个文件变更`、无裁剪） | `evidence/pixi-gpu/14-electron-dev-sleigh-and-snowmen-verified.png` |
| 真实 Electron 鼠标滚雪球雪道＋雪橇高出胶囊＋撒礼 | `evidence/pixi-gpu/16-electron-dev-snowball-roll.png` |
| 真实 Electron 主题中心设置面板（37 项设置、零彩灯控件） | `evidence/pixi-gpu/18-electron-dev-theme-center-panel.png` |

## 五、2026-12-14 用户反馈与两轮对抗审查修复（已验证）

| 用户反馈 | 根因 | 修复 | 证据 |
|---|---|---|---|
| 去除呼吸闪烁圣诞彩灯串 | Pixi 与 Canvas2D 两条路径各自实现了一套彩灯 | 配置契约删除 `garland`/`garlandPalette`/`twinkle`；两套渲染器的彩灯代码与残留 `pointermove` 监听整体删除；守护测试断言任何路径都不再画灯泡 | `09` / `11` / `18` |
| 失焦后雪堆进度归零 | `shutdown("blur")` 与回焦 `shutdown("focus")` 丢弃 `geometryState`，且 `setBuddyCounts` 重建伙伴 | `blur`/`focus`/`hidden`/`visibility`/`covered` 均保留 `geometryState`，延后清空 `retained`，`revoke("host_changed")` 保留几何；`setBuddyCounts` 仅在数量变化时重建 | 真实 Electron `blur → focus` 后 `snowmen:2 / trees:2 / buddies:7` 完整延续 |
| 雪人被裁剪 | 单根 `root.mask`、Canvas2D 裁剪及长对话 `turn-unit` 底部压低 `surface.rect` | 移除 Pixi mask；Canvas2D 将全部前景角色移出 `ctx.clip()`；限制 `turn-unit` 保护区底部不侵入胶囊上方 28px 积雪带；放开台沿雪人顶部净空检查 | `11` / `14` / `16`（礼帽、伙伴、圣诞树完整） |
| 雪人与雪橇被 `1 个文件变更` 胶囊遮挡 | 雪人生成未避开 `raised` 胶囊边缘；渲染器 `cy` 下压雪橇到胶囊上沿 | 新增 `safeSnowmanXIn`（含 `setGeometry` 重锚）保证雪人只落在胶囊左右安全区或胶囊顶台阶之上；修复两条渲染器雪橇 `cy` 上界与 `dir=-1` 横向边距；雪花排除胶囊内部 | `14` / `16`（雪人、积雪与雪橇滑撬均清晰高于或绕开胶囊） |
| 对抗审查：Pixi 双 rAF 与异步销毁竞态 | `app.init` 默认 `autoStart: true` 启动第二条 rAF；`mount/init` `await` 后未复查 `disposed` | 显式 `autoStart: false` + `localApp.ticker.stop()`；`await` 后发现 `disposed` 立即销毁；`fx-clock` 异常走 `onFault`；`fx-quality` 降级下限为 `low` | 真机 180 rAF = 181 帧（1:1）；新增单测通过 |
| 对抗审查：设置未接线与 9 礼盒挂礼链路被清零 | `dockSnow`/`cornerSnow`/`sleighRelease`/`bell`/`blizzard` 未完全接线；旧 15s `treeDrop` 提前清空挂礼 | 全部设置真实接通物理层与响铃；`buddiesEnabled` 模式下禁用旧 15s 定时清零以保全 3/波→9 礼盒溢出爆发链路；`theme-store.cjs` 兼容旧版 v1 配置文件迁移 | `190/190` Node 单测 + `3/3` Python 单测全绿 |

## 六、已知限制

1. **生产宿主尚未写入／重启**：按仓库与授权边界，生产 ZCode（PID 90000）与 `~/.zcode/zcode-token-usage-statusbar` 未改动；全部真机 Pixi GPU 与热重载验收均在隔离 Dev 实例（CDP 19250）完成。`inject-main.cjs` 与 `theme-store.cjs` 属冷文件，生产宿主同步后需重启主进程生效。
2. **未做 60 分钟长跑与 AI 高频生成期间的持续稳定性压测**：已完成真机 180 帧实时性能基准（59.9 FPS、P99 18.5 ms、+0.0 MB 堆增长）与 50 次启停生命周期单测，60 分钟长跑压测未执行。
3. **Matter.js 未引入**：雪球／雪人／礼物继续使用自定义固定步长物理，已通过质量守恒与连续碰撞单测；按规范「确有复杂刚体需求时按需引入」，当前未触发。
4. **未实现 Prism/wallpaper 的 GLSL 特效**：`webgl2-renderer.js` 只提供第一阶段生命周期接口与一个占位渐变 shader。

## 六、与原版 SnowTale 的量化对比

用同一阈值（近白 `r>225,g>225,b>215`）统计「顶部 45% 亮雪像素」与「亮斑数」：

| 帧 | 尺寸 | 顶部亮雪 | 亮斑 | 说明 |
|---|---:|---:|---:|---|
| 原版 SnowTale（参考视频 f-05） | 1280×720 | 4,976 | 596 | 满雪量、深色壁纸背景 |
| 我们 Pixi GPU v1（修复前） | 1280×800 | 2 | 2 | 冰晶线条被缩放到亚像素 + alpha 下限过低 |
| 我们 Pixi GPU v2（修复后，工作档 78 片） | 1280×800 | 47 | 28 | 工作档自动降至 1/3 雪量 |
| 我们 Pixi GPU（满密度，单测） | — | — | — | **258 片（100 晶体＋158 柔光）**，与原版 340 同量级 |

修复内容：冰晶纹理线宽 `3.4→5.2`／`2.4→3.8`（补偿 96→25pt 缩放），alpha 下限 `0.55`（晶体）／`0.42`（柔光）。

**结论**：雪量与形态已对齐到同一量级；逐像素完全一致不可达成（原版是 macOS 原生 SpriteKit＋视频压缩，我们是 WebGL2＋不同背景），此表作为可复现的量化基线。

## 七、2026-12-14 雪花与积雪真实感优化（Realism V1）

### 7.1 物理雪面与显示轮廓分离

| 环节 | 旧实现 | 新实现 |
|---|---|---|
| 沉积核 | 固定权重 `[1,0.75,0.45,0.2]` 分配，亚格落点被取整到单格 | 亚格余弦沉积核（半径约 2.8 格，仅限同 `sameShelf`），按 `Δhᵢ = ΔA × wᵢ / Δxᵢ` 精确守恒二维雪量面积 |
| 松弛 | 每对相邻格即时写回，`|Δh| > 1` 固定阈值，存在方向偏置 | 双缓冲对称成对转移，阈值按实际格宽校准 `clamp((wᵢ+wⱼ)×0.165, 0.45, 1.0)`，总流出量上限 45%，高度严格非负且不超上限 |
| 显示轮廓 | `Graphics.lineTo` 直连原始格 → 三角形锯齿 | 只读物理高度场 → `[1,4,6,4,1]/16` 轻度低通（35% 混合 + ±1 CSS px 误差钳制）→ Fritsch–Carlson PCHIP 保形三次插值 → 屏幕误差自适应细分（每段 ≤ 5 份，总顶点 ≤ 1200） |
| 雪面着色 | 单色 `0xfffbf4` + 1.8px 金线顶边 + 下移 1.5px 硬阴影 | PixiJS v8 `Mesh` + GLSL 片元级局域厚坡着色：顶面近白 → 肩部雪白 → 底部冷蓝灰连续过渡，左上漫射天光随坡度变化，柔和内接触阴影，绑定局部物理坐标的稳定细颗粒（零帧抖动），1 物理像素解析抗锯齿剪影 |
| 脏更新 | 每帧 `pileGfx.clear()` 重建全部 Graphics | 高度场脏签名（含几何／DPR／外观）未变时零顶点重建、零 GPU 上传 |

浅色白底使用 `#F7FBFE → #E4EEF7 → #C4D5E6` 与冷蓝接触分离 + 1.35px 冷天光剪影；深色使用 `#EEF6FC → #DCEAF5 → #B0C6DA`，取消整体提亮。

### 7.2 自然雪花图集与群风动态

- 新增单张中性白 GPU 图集（`512×256` 逻辑 / 2× Retina）：**4 软粒 + 6 不规则多团雪絮 + 4 自然枝晶体**，彻底移除暖黄光晕、粗线双 V 符号与固定亮圈。
- 分层比例：**55% 远层软粒（0.85–1.65 CSS px）/ 35% 中层雪絮（1.75–3.6）/ 8% 近层雪絮（3.7–6.8）/ ≤2% 稀有晶体（6.2–9.4）**，并按「投影直径 CSS px × DPR」分档（< 3.8 采样像素自动降为软粒，晶体 < 11.5 自动降为雪絮），类型在尺寸临界处保持稳定不来回切换。
- 雪花出生时一次性确定变体、偏角、深度、焦度、相位与旋转方向（独立 `visRand()` 视觉随机流，与物理随机 `opts.rng` 完全解耦，调材质不改变落点）。
- 共享风场：主风 `wind×115` + 三正弦弱阵风 + 空间连续涡流 + 个体 `τ ∈ [0.24, 0.88]s` 响应滞后（`k = 1 - exp(-dt/τ)`），轻雪响应快、重雪滞后，转向有先后；取消整屏同步钟摆。
- 中近景连续投影翻滚 `projected = sqrt(cos²φ + q²·sin²φ)`（`q ∈ [0.42, 0.72]`），每帧一次 `sprite.scale.set(scaleX, scaleY)`，翻滚仅影响视觉不改变碰撞半径与雪量。

### 7.3 恢复窗口中部飘雪 + 阅读区保护

- `host.surfaces` 仍只负责承雪碰撞面；新增 `snowViewport`（授权 ZCode 内容视口）负责雪花生成、移动、回收与上风口补雪，长对话中部留白恢复自然飘雪。
- `hardZones`（输入框内部、状态胶囊、控件、滚动条）：检查雪花整片外缘包围盒，触及即贡献严格为 0。
- `readingZones`（段落／标题／代码／卡片等细粒度块）：按外缘带符号距离 `smoothstep(0, 8–16px, d)` 连续羽化（远层保留 8% 微弱连续雪），不再把整段长对话当禁绘矩形。

### 7.4 真机对照与验收数据（macOS Apple Silicon · ZCode Dev Electron · CDP 19250 · PixiJS 8.23.0 WebGL2）

| 指标 | 改前（深色） | 改后（深色） | 改后（浅色） |
|---|---:|---:|---:|
| 视口 / 渲染分辨率 | 1775×1111 @ DPR 2 → 3550×2222 | 1934×1170 @ DPR 2 → 3868×2340 | 同左 |
| FPS / 平均帧时间 | 59.9 FPS / 16.68 ms | **60.0 FPS / 16.68 ms** | **59.9 FPS / 16.69 ms** |
| p50 / p95 / p99 | 16.7 / 17.5 / 18.4 ms | **16.7 / 17.5 / 17.7 ms** | **16.7 / 17.7 / 17.8 ms** |
| 超 20ms 帧占比 | 0.6% | **0.0%** | **0.0%** |
| JS 堆（180 帧） | 110.6 → 110.6 MB | 141.1 → 141.1 MB（+0.0） | 124.9 → 124.9 MB（+0.0） |
| 雪面渲染 | Graphics 锯齿 + 金线 | `pileMode: mesh-glsl`，462 顶点 / 412 三角形 | `pileMode: mesh-glsl`，646 顶点 / 596 三角形 |
| 平均可见雪花 | 12（晶体 7，占 58%） | **132.5**（软粒 108.2 / 雪絮 23.4 / 晶体 0.83 = 0.63%） | **112.2**（软粒 91.8 / 雪絮 19 / 晶体 1.48 = 1.32%） |
| 九宫格正中心 `grid[4]` 每帧可见权重 | **0（完全无雪）** | **10.51** | **9.03** |
| 控制台异常 | 0 | 0 | 0 |

证据目录：`evidence/realism-v1/before/`（改前深浅全窗 + 输入框上沿 1:1 近照 + 性能 JSON）、`evidence/realism-v1/after/`（改后深浅全窗 + 20 秒薄雪近照 + 滚雪沟槽 + 3 帧连续动态 + 性能与九宫格 JSON）。

### 7.5 定向回归（`tests/theme-snow-realism.test.cjs`，全部通过）

1. `[4,4,8,4,4]` 低通中心 = 5.5，35% 混合 = 7.125，原物理数组不变。
2. 变宽 `[3,5,4]` 权重 `[0.25,0.5,0.25]`、面积 6 → `Δh = [0.5, 0.6, 0.375]`，真实 `zuSnowCreatePile` 面积守恒（误差 < 1e-9）。
3. 9 种雪面剖面（平地／单峰／交替锯齿／缓坡／宽丘／断槽／1–2 格薄雪／饱和厚雪／异宽）零负数、零越界、零超调、零跨槽连接，显示轮廓与真实碰撞面误差 ≤ 1 CSS px。
4. 冻结物理 + 重复渲染 100 次：静态雪面 0 额外 GPU 上传，原始高度数组逐位不变。
5. 30/60/120 Hz 同时长回放：质量账本守恒（误差 < 1e-6），30Hz／120Hz 与 60Hz 的雪堆质量差 < 5%。
6. 20 秒合成长对话九宫格：中部 `Σ(可见权重×dt) = 60+`（改前为 0），硬禁区雪片泄漏 = 0，晶体占比 ≤ 4%，台沿仍持续积雪。
7. 10 次挂载／销毁循环：`getTree()` 全部归 `null`，无残留网格与句柄。

## 八、Theme Engine 2.0 · Lean Runtime（2026-12-16，面向用户的运行说明）

### 8.1 按需下载：默认（原生外观）零主题负担

- 状态条默认是「原生外观」（builtin.native）。**默认状态下启动与打开面板对主题零网络、零引擎读取**（主包运行文件已无 `theme-engine.js`，下载通道未配置/未安装主题时不发任何主题请求）：Pixi 与 SnowTale 主题包（数 MB 级）只在用户真正应用 SnowTale 主题时才按需下载到本地数据目录，并在隔离世界执行，与状态条核心注入相互独立——主题包缺失、损坏或执行失败时，状态条本体不受任何影响，界面回落原生外观并给出修复入口。
- 在设置面板「主题」应用 SnowTale 时立即下载/核对并应用（无需重启）；切回「应用原生」后主题实例与图层全部释放。
- 主进程按本地锁与配置文档判定载入哪个主题，渲染端不能指定任何路径或代码；下载与执行只发生在本地宿主页面上，主题包字节对主进程不可执行（只做字节级校验、解压、落盘与逐字拼装）。

### 8.2 质量档位与自适应降级

- 「运行时质量」三档：adaptive（默认）/ balanced / eco。eco 为静态雪景（单帧绘制，不跑动画）；adaptive 与 balanced 在 GPU 路径以 high 档起步。
- GPU 路径运行期自动观测帧耗时：持续长帧会逐级降档（high→medium→low，最低不自动关到 off），连续 180 帧流畅才逐级回升；画质档位只收窄粒子预算，不改动用户设置的密度、雪花大小与风力。
- GPU 不可用（WebGL 初始化失败）时自动回落 Canvas2D；回落也失败则回到原生外观并给出真实原因。**上下文丢失（context lost）后的行为是暂停渲染并等待驱动恢复**——恢复后纹理/积雪网格自动重建；「丢失后自动切换到 Canvas2D」尚无实机证据，未在文案中承诺。
- GPU 背板像素有 2M 像素总预算（与 Canvas2D 同口径）：高分辨率 / 大窗口下渲染分辨率自动收窄，避免极端窗口的显存峰值。

### 8.3 作用范围与状态

- SnowTale 是全局状态条外观（多窗口共享同一配置，跨窗口同步）；像素伙伴（PC4）的环境特效与主题互斥共享同一前景槽位——主题启用时伙伴让位，关闭主题后自动归还。
- 弹窗/对话框遮挡时雪景暂停显示但不销毁，遮挡移除后零闪烁恢复；窗口隐藏时不运行模拟与渲染，恢复可见后从当前时间继续（不补历史帧）。
- AI 回复（busy）期间粒子预算自动收窄、自动雪橇/流星暂停，回复结束自动恢复；手动触发的动作不受影响。

### 8.4 冷更新与统计隐私

- `overlay.js` / `turn-stats.js` 属热文件（改动随心跳自动重注入）；主题包本身是独立可热换单元（同 PID 内核换、失败回滚，specs/theme-on-demand.md §0），与主包发版节奏解耦；信任根 `theme-trust.cjs` 属冷文件链——**更新或升级安装后若插件要求完全重启，请完全退出 ZCode 再打开**（发版说明会标注）。
- 娱乐统计（落雪数 / 雪人数 / 清扫次数）按「数量 ≥256 或 30 秒」双阈值批量落盘，只写本机 userData 目录，不上传、不记录任何聊天内容；在主题面板可查看与清空。

### 8.5 恢复原生外观

设置面板「主题 → 应用原生」（或「恢复原生外观」）即刻生效：释放 GPU/画布/监听等全部主题资源并归还 PC4 前景槽位；配置持久保存，重启后仍是原生外观。
