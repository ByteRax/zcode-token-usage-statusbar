# SnowTale 场景 v2（SnowFX）规格

适用范围：按需下载的 `snowtale` 包（`src/theme-pack/snowtale/`，1.2.0）。Core（`src/overlay/05-theme-*.js`、主进程域）不因本规格改变；
所有行为都在包内，随场景包单独更新；`fx` 包因通用 GPU 能力与批处理接口升到 1.1.0（§9），场景包依赖锁随之取 `fx@1.1.0`。本文只写跨分片的契约，分片内的实现细节见各文件头注释；
每条契约都对应 `tests/theme-snowfx-*.test.cjs` 里的固定种子夹具（括号内是夹具编号）。

## 1. 分片与依赖方向

| 分片 | 职责 |
|---|---|
| `39-snow-display.js` | 显示几何与材质常量：显示轮廓构造器（PCHIP，≤3.5px 采样）、调色板／材质参数、接触阴影落点清单与软椭圆纹理绘制函数。Canvas2D（11）与 GPU（41／42）共用，对物理高度只读 |
| `43-decor-layout.js` | 可见区分配器：按面的可用区间、每类预算、间隔与稳定种子给自动装饰选点，保留用户摆件 |
| `44-snow-ladder.js` | 自适应质量阶梯状态机（纯函数式，不读时钟） |
| `45-snow-flake-batch.js` | 实例化雪花批的场景侧适配：通用实现是 FX 的 `raxCreateInstancedQuadBatch`（`fx` 1.1.0），这里把远／中／近三层染色接到实例槽位 0／1／2，并判定当前上下文能否使用 |

装载顺序＝文件名序（`specs/theme-on-demand.md` §3.4）。分片之间只经同一工厂作用域里的函数调用耦合，不挂全局。

## 2. 雪形与材质（R01／R02）

- 雪丘是坡度受限的穹顶：离面缘 `1.1×厚度` 起坡，按 `0.25 px/px` 升到 `1.6×厚度` 封顶；面缘 `1.1×厚度` 以内不抬，
  窄条雪面仍严格封顶在用户设置的厚度上（厚度设置语义不变）。相邻列高度差在面内 ≤1.5px（S1）。
- 输入框圆角（主线 #988 的 `cornerProfile`，v2 保留并扩到雪丘）：雪面容量在卡片左右圆角内按 cosine 收束到 0
  （最外侧一列零高度起脚）；雪丘抬顶的峰顶列与两侧穹顶都乘各自列的圆角比例，`growCap` 的上限同样按比例封顶——
  圆角里不会被雪丘抬回一条被竖直切掉的台地。
- 角的形状跟 `corner-shape` 走（2026-12-19，snowtale 1.2.3）：雪面底线的角内曲线（`topCurveY`、遮挡物下沿 `occBottomY`、
  `zuThemeTopProfileY`／`zuThemeBottomProfileY`）按超椭圆 `(1−u)^n + (1−v)^n = 1` 计算，指数 `n` 随 `radii` 的
  `etl／etr／ebr／ebl` 带入（缺省 2 即圆弧；引擎把计算值序列化成 `superellipse(k)`，`n＝2^k`；直角 `square` 与超出上限的指数
  夹到 256 即近似直角，凹角 `scoop`／`notch` 与认不出的值按圆弧）。宿主输入框卡片
  `[data-composer-layout]` 在支持的引擎上是 `corner-shape: squircle`＋`border-radius: 32px`（`n＝4`），同样的半径下比圆弧
  更贴角——此前按圆弧建模，雪的底线整段落在卡片可见边角里侧 3–11px，压出「圆角细尖角」（隔离实例实测）。
  容量的 cosine 收束仍按半径从卡片边起算，不变。
- 全屏主题画布不声明 `app-region: no-drag`（主线 #989：`src/theme-engine/renderers/pixi-renderer.js`、`11-render.js`），
  窗口标题栏拖拽恢复；v2 新增的画布路径（Canvas2D 回退）同样不带该属性。
- 雪面顶线只有一条：两条后端都取 `raxSnowBuildPileSegments` 的同一批节点，Canvas2D 画的就是 GPU 折线（顶线差为 0，S5）。
  显示高度的上限取雪面自己的物理封顶（用户厚度 ×1.6＋1px），不写死常数：厚度设到 48 时 76.8px 的雪丘顶不被削平，
  角色与轮子不会悬在画面雪面之上（S1b）；GPU 的归一化深度按用户厚度算（满厚度＝1）。节点预算 1200／面是软上限：单面超过
  约 3072px 时按需扩容，不截断轮廓。
- 薄雪半透明、厚雪底部偏冷、顶缘窄亮边且落在雪内、深色主题降低发光；雪体三段色两条后端同取 `RAX_SNOW_PILE_PALETTES`，
  规则在 GLSL 与 Canvas2D 同规则（S4、S5）。透明度一项是段级近似：GLSL 逐片元取局部厚度，Canvas2D 取整段非零部分的最大厚度，
  所以锥形雪脚在 Canvas2D 上比 GPU 略实一点。
- GLSL 分 ES 300（`fwidth` 抗锯齿）与 ES 100 两套文本，各自带版本头可独立预编译；预编译失败回现有 Graphics（S4）。
- 雪面网格按面建节点：静态面零上传；只改高度不重传索引；索引按拓扑版本复用，`geometry.indexCount` 钉死实际三角数；
  顶点缓冲走 `Buffer.update(bytes, 0)` 前缀上传；上下文恢复后的第一帧全量重传（S3）。
- 接触阴影：轮、树根、雪人底球、滚球、伙伴的脚按同一份落点清单（`raxSnowContactList`，坐标取自快照与 `zuSnowPlowPose`），
  所有落点共用一张 `shadow.soft` 纹理（S5）。
- 雪花有两条绘制路径：`sprite`＝Sprite 池走 Pixi 批处理（基线）；`instanced`＝FX 的实例化四边形批——远／中层与近层各一个
  `Geometry`＋`Mesh`，每帧把可见雪花打包成实例缓冲（每片 12 个 float），一次前缀上传、一次 `drawElementsInstanced`，没有逐片的显示对象。
  两条路径同一足迹：实例尺寸＝子帧像素（64）× Sprite 缩放（CSS px），旋转先缩放后转，UV 按 `frame / source.width|height`
  （图集逻辑尺寸，与 Pixi `Texture.updateUvs` 同式；按物理 `pixelWidth` 归一化会把子帧缩到左上四分之一）。
  默认路径＝`instanced`（真机 A/B 达标，数据见 §9）；`opts.flakePath = "sprite"` 可显式退回。以下情况运行时回 `sprite` 并把原因记进
  `flakePathFallback`：`fx` 不带该接口、拿不到活体 gl、不是 WebGL2、本上下文版本的 GLSL 预编译不过（S8）。

## 3. 设置与可见变化（I03）

设置面板 31 个字段逐项对应场景里的可见后果（`tests/theme-snowfx-settings.test.cjs`），没有虚设控制。

- 积雪三个区域开关：**「Dock 积雪」管输入卡片顶沿**（模拟内部叫 ledge，ZCode 的 Dock 就是这张卡片），
  **「窗口积雪」管窗口安全区域的地面面**，「角落积雪」把 18% 的雪花偏置到两侧。v1 把前两项接反，v2 纠正。
- 性能模式沿用 `runtime.quality`，不新增设置键：
  - `adaptive`（默认）：质量阶梯生效；
  - `balanced`：固定在「飞屑关」，不自动升降；
  - `eco`：Canvas2D 静态一帧（既有路径）。
- 配置文档结构精确匹配（`specs/theme-on-demand.md` §7）；编辑只回写草稿里已有的键，其余字段原样保留，无历史迁移。

## 4. 质量阶梯（44-snow-ladder）

以 1 秒为一块统计帧间隔与本帧场景耗时（场景自测单调时钟，每帧喂一次）：

- 超预算：本块 >5% 的帧错过一次垂直同步（间隔 >1.5×刷新周期），或耗时 p95 超过刷新周期；
- 低于预算 75%：几乎无丢帧且耗时 p95 <0.75×刷新周期；
- 连续 3 秒超预算 → 降一档，顺序「飞屑（雪块／迸发／星光不再出生）→ 近雪（近层大雪不再出生）→ 材质（雪面改走 Graphics）」；
- 连续 15 秒低于预算 75% → 升一档；被另一类秒打断即重新计数；
- 预算＝目标刷新周期，缺省 60Hz（16.7ms；低端按目标帧率由调用方传 `budgetMs`）。不按观测到的帧间隔学更短的预算：自适应刷新屏
  （ProMotion 60/120 切换）或窗口在两块屏之间移动时，学到的短预算会把正常的 60Hz 帧全部记成丢帧并一路降满且无法恢复；
  120Hz 屏上的 8.3ms 帧本就远低于预算（S6）；
- 整秒没有有效帧的空块（后台恢复、冻结态稀疏补帧、上下文丢失暂停）＝没有证据：不升不降，并打断两类的连续计数，不沿用上一块的结论；
  间隔 >250ms 的帧（后台恢复、切页）不计入（S6）；
- 耗时 p95 取直方图格中点（每格 0.5ms，偏差 ≤0.25ms），不取格上界——取上界时预算 70%–75% 这一段是恢复死区（S6）；
- 外观切换（主题深浅）重置统计；场景实例随主题切换重建，统计自然清零。

档位只关视觉粒子，不动雪量账本、不消耗随机数：档位 0 下固定种子的物理回归逐位不变（S6）。

## 5. 诊断（仅调试模式）

- 普通诊断（设置面板「兼容性诊断」）只带降级标识：档位、原因（`policy_balanced` 或自动降级）与「画面已精简：…」文案；
  雪花绘制路径回退到 Sprite 池时写明原因（「雪花改用普通绘制（不是 WebGL2）」等），正常实例化时不提。数据来自桥的
  `diagnostics()`（`flakePath`、`flakePathFallback`，经运行时 `status().liveBudget` 送到面板）；资源计数钩子 `__raxThemeDiag()`
  只带实例／时钟／监听／纹理等计数，不带这两项。
- 帧时、预算、上传字节、实际 GL 版本与 GLSL 变体只在 `window.__raxSnowDebug = true`（隔离世界内）时出现在
  `__raxSceneStats().debug`；默认为 `null`。不上传遥测。

## 6. 减少动态效果（全局规则，2026-12-18 站长裁定）

**站长裁定（2026-12-18）：全局规则——本插件所有动画效果一律忽略系统「减少动态效果」。**
场景不再实现「reduce 冻结为静帧」：宿主门控里的 `reduceMotion` 恒为 `false`（05a-host-gate／07-document），
06-host-watch 不再监听该媒体查询，13-engine-bridge 的 reduce 冻结分支成为死路径（保留给 covered
等其它冻结原因使用）。测试侧以 `tests/ignore-reduced-motion.test.cjs` 守卫：`src/` 出现任何
`prefers-reduced-motion` 即红。历史行为（v2 曾按工作包规格实现「reduce＝冻结一帧」）随本裁定退役；
质量阶梯、预滚、首帧完整性的其余语义不变。

## 7. 输入守卫（I01）

`zuSnowIsHostControl` 用一份 closest 选择器名单判定宿主控件：原生控件与标签、`[contenteditable]:not([contenteditable=false])`、
可聚焦元素（`[tabindex]` 非 -1）、可拖元素、全部常见 ARIA 控件与弹窗（含 `[role=scrollbar]` 自定义滚动条轨道）、
radix 弹层外壳（`[data-radix-popper-content-wrapper]`）、媒体元素、桌宠舞台。落在其上的按下与悬停
不触发礼物／伙伴／树／雪人抓取或滚雪，也不 `preventDefault`。输入层在文档与窗口级不监听滚轮、触摸、滚动、键盘与输入法合成事件。

## 8. 布局（G03／G04）

- 礼物落在分配器给的槽位（同面静置间隔 ≥8px），胶囊平顶每 56px 至多一件；空间不足先延迟新礼物，再减少环境点缀，
  不删除用户摆件与计数；同一 pane 里自动装饰（礼物＋立件）的总投影宽度 ≤ 可用宽 35%，每类第一件豁免，
  统计口径（`stats().auto.ratio`、分 pane ratio）与预算检查同式（F4d）。
- 树只落在锚侧（左 30% 锚区），不上胶囊；锚区放不下整棵树的窄面上，落点仍贴锚侧（离左缘不超过 1.2 个树宽）（F4e）；
  「树的位置」＝边缘（檐口）／底部（地面）／两者。自动树的 id＝面 id＋槽位名（`edge`／`inner`），面集合变化时同一条边的树 id 不变。
- 用户摆件所在的面消失时只在同一个 pane 里重锚（x 夹进新面的支撑区间），不跨 pane；本 pane 没有面了才释放（F4f）。
- legacy 回退面（无卡片时的 timeline 切片、侧栏空档）同样带 `paneKey`：高度场与装饰不跨 pane 继承。
- 铲车姿态（`zuSnowPlowPose`）两后端共用：两只轮胎各自落在自己画出来的位置下方的雪面上（≤1 CSS px），雪浪与飞溅按行进方向镜像。

## 9. `fx` 1.1.0（SnowFX v2 的 FX 变更，INTEGRATION.md 归属表「通用 GPU 能力、批处理接口、资源生命周期→FX」）

- **实际 WebGL 事实**（R01）：初始化后读一次、上下文恢复后再读一次，绝不逐帧查询——VERSION、GLSL 版本、是否 WebGL2、
  渲染器与厂商（`WEBGL_debug_renderer_info`）、纹理／渲染缓冲／顶点属性／varying／片元均匀向量／视口／多重采样上限、
  扩展数、上下文属性。结果在 `getStatus().gl` 与 `stats().gl`，读取次数在 `glReads`。
- 创建上下文时显式 `preference: "webgl", preferWebGLVersion: 2`（与 vendored 8.23.0 的默认值一致，写明防升级后漂移）；
  不再传不存在的 `preferenceFallback`。WebGL2 被拒时 Pixi 自己回落 WebGL1，事实里如实记为非 WebGL2。
- **代际失效**：`mount()` 挂起在 `Application.init` 期间被 `dispose`，迟到的初始化不落地画布、不启动时钟、资源释放。
- **上下文丢失**期间零 GPU 提交，丢失期间的帧间隔不计入长帧降档；恢复通知场景重建缓冲。
- **帧耗时诊断**：`onFrame` 的提交耗时（`performance.now()` 差值）进 120 帧环，`getStatus().frameCost` 给
  `{ samples, lastMs, p50Ms, p95Ms, maxMs }`。
- **DPR 监听重新武装**（`fx-resize.js`）：`(resolution: Xdppx)` 查询只为创建时的 DPR 触发，每次变化后按新 DPR 重建查询并
  摘掉旧查询上的监听，连续两次跨屏（1→2→1.5）都能重设尺寸；`dispose()` 解绑的是当前那条查询。
- **批处理接口** `raxCreateInstancedQuadBatch(Pixi, parents, atlasSource, gl)`（`runtime/fx-batch.js`，新增导出名）：
  每层一个 `Geometry`＋`Mesh`，静态单位四边形（中心锚点）＋一份交错实例缓冲（每实例 12 个 float：x, y, scaleX, scaleY,
  cos, sin, alpha, 染色槽, u0, v0, du, dv），`update({ 层名: 扁平数组 })` 后一次前缀 `Buffer.update`、一次
  `drawElementsInstanced`；三个实例属性共享同一个 `Buffer`；`setTints([c0, c1, c2])`（值没变直接返回）、`invalidate()`（上下文
  恢复后把同一份数据重新登记一次，与调用方的全量重绘叠加；GL 缓冲由 Pixi 在 contextChange 时整体重建）、`validate(gl)`
  （WebGL1 须有 `ANGLE_instanced_arrays`，并把本上下文版本的 GLSL 真编译链接一次，不绑任何状态）。`destroy()` 之后
  `update()`／`invalidate()` 不再在旧父容器上重建节点。
  GLSL 分 ES 300（带 `#version 300 es`：Pixi 的 `GlProgram` 只在片元含该头时按 ES 3.00 编译）与 ES 100 两套文本。
  输出保持预乘 alpha，与批处理管道同一套混合口径（`State.for2d()`）。不新增 Pixi 导出，不裸改宿主 GL 状态。
- 依赖锁：`snowtale@1.2.0` 依赖 `fx@1.1.0`，所以从 v1 线升级是「fx＋snowtale」的组合更新（Pixi 与 schema 按摘要命中、不重下）。
- **实例化默认启用的依据（真机 A/B，2026-12-18）**：隔离真实 ZCode（Electron 44.7 / Chrome 152，ANGLE Metal，Apple M4 Pro），CDP 模拟
  `prefers-reduced-motion: no-preference`，密度滑杆最大档 845，1920×1080@2x 与 1440×900@2x 各 Sprite 池／实例化交替 3 轮，每轮预热 15 秒、
  采样 60 秒（证据 `results/B2-ab-perf-*.json`）。1920×1080 三轮中位数：FX 帧提交耗时 p95 2.5→2.0 ms（−20%），p50 1.5→1.4 ms；
  rAF 帧间隔 p50／p95／p99 16.7／18.3／18.6 ms 两条路径相同、>33 ms 帧为 0；渲染进程 CPU 0.206→0.193 核。1440×900 三轮中位数：
  FX 帧提交耗时 p95 2.9→2.3 ms（−20.7%），p50 2.2→1.8 ms，场景耗时 p95 2.5→2.0 ms；帧间隔 16.7／18.4／18.6 ms 相同、>33 ms 帧为 0。
  两种视口全程档位 0（阶梯未触发）、可见雪花 260–271 片。逐 draw GPU 计时
  （`EXT_disjoint_timer_query_webgl2`，无 disjoint）每帧合计 p50 35.9→36.4 ms、p95 44.6→46.7 ms（+1.5%／+4.7%；该扩展在 ANGLE Metal 上是
  模拟实现——合计超过帧间隔，只作两条路径的相对参考，不作 GPU 耗时结论）。像素对拍：同一冻结帧 Sprite 池 vs 实例化，差 >32/255 的像素 3938 对 同路径对照 3825（宿主输入框动画区）。
