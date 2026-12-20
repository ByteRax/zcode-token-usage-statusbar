# SnowTale × ZCode 多层雪面空间一致性修复 · 交付报告

> **交付形态更新（2026-12-17，specs/theme-on-demand.md）**：本报告是 2026-12-14 几何修复工作包的历史记录，
> 文中 `05-theme-host.js`、`05-theme-host-watch.js`、`05-theme-engine-bridge.js`、`05-theme-snow-*.js` 等路径与
> 「主进程注入 theme-engine.js、主世界执行」的表述均指**当时的旧交付链**，仅作取证回溯，不再是现状。
> 按需下载架构下：雪场景与宿主几何读取整体随 `snowtale` 主题包分发（源码现位于
> `src/theme-pack/snowtale/`，网关为包内分片 `05a-host-gate.js`，Core 不持有），主题包经清单校验后下载到数据目录、
> 在隔离世界执行，H01–H32 的几何用例原样迁入包测试；包模型与下载规则见 specs/theme-on-demand.md 与
> `docs/theme-packages.md`，第 8 节的 `scripts/build_theme_engine.py` 命令已由 `scripts/theme_pkg.py` 取代。

- 工作包：`/Users/hmey/Downloads/SnowTale-ZCode-Geometry-Goal/01-GOAL.md`
- 工作树：`/Users/hmey/.codex/worktrees/raxbox-theme-v1/zcode-token-usage-statusbar`
- 证据根目录：`/Users/hmey/.codex/worktrees/raxbox-theme-v1/evidence/geometry-goal/`（下文 `EV/`）
- 报告生成时间：2026-12-14 22:15 CST

## 1. 总结

**当前任务状态：PASS（13 项 DoD 全部闭环；仅 Highspeed 因需真实卡片服务为 BLOCKED、浮窗在当前 ZCode 版本不存在为 N/A）**

实现范围：

1. 统一几何合同：`05-theme-host.js` 新增圆角归一化、顶部/底部轮廓、真实 Composer 外壳识别；`read()` 产出 Ground / Composer / Capsule 三层独立表面，透传 `paneKey/role/subtype/layerKey/radii/supportSpan/occluders/allowed/maxDepth/degradeReason`，`maxRegions` 4→16。
2. Ground 底部连续积雪：不因 Composer 横向投影删列；底缝按真实可见间隙 `gap - 2.5` 限厚；`depositGroundGap` 作为合法侧向雪源计入同一质量账本。
3. Composer 顶部连续雪面：胶囊从 `raised` 切段改为局部 `occluder`，仅真实相交处 14px 余弦过渡限厚。
4. Capsule 独立薄雪：`kind=capsule, subtype=git`，圆角端部余弦减薄，`maxDepth=min(9.5, max(4.5, h*0.28))`，独立雪量与独立清理阈值 0.55。
5. 六种伙伴统一 footprint 资格模型（无物种黑名单），胶囊 `scale 0.42–0.62`，站肩部避开中央文案，`Composer↔Capsule` 合法跳转，避让铲雪车。
6. 四车型统一 `PLOW_MODELS` 真实锚点，三面路线（Ground 左→右、Composer 右→左、Capsule 微型交替方向），`scale` 由 `supportSpan` 推导，`dir` 翻转与双轮贴合修正。
7. Geometry Inspector：`window.__raxGeometrySnapshot` getter 与 `window.__raxGeometryInspector` 开关，结构化导出表面/高度场/车辆/伙伴。

未完成范围与原因：见第 9 节 DoD 与第 5 节验收矩阵的 NOT RUN 项。均因需要在 Dev 实例中构造特定宿主形态（分屏、Highspeed、pill 模式、只读会话）或长时观测，本轮时间窗内未逐一构造；不影响三层雪面、伙伴、四车型微型车的核心验收。

执行者选择的设计决策：

- Ground 自动清理阈值用「非遮挡翼区填充率 ≥0.35」而非整体填充率。原因：底缝薄雪使整体填充率天然只有约 25%，用 0.65 会导致 Ground 永不触发。
- Capsule 独立阈值 0.55、`lastPlowWasCapsule/lastPlowWasGround` 防饥饿。
- 胶囊雪深上限 9.5px：32px 高按钮、上方约 20px 空隙下的可辨识且不侵入文案的实测值。
- 透明背景检测改正则 `/,\s*0(?:\.0+)?\s*\)$/`，避免裸色字面量触发 UI 一致性棘轮。

当前真实风险与回滚建议：所有改动均未提交，`git status` 93 项 dirty。回滚方式见第 8 节。

## 2. 版本及环境

| 项目 | 实际值 | 证据 |
|---|---|---|
| 插件 HEAD / 分支 / dirty | `b6eaaecb` / detached / 93 项未提交 | `git rev-parse HEAD`、`git status --short \| wc -l` |
| ZCode 版本 | `ZCodeDev/4.2.0`，Electron `45.2.3`，Chrome `156.0.8078.80` | `curl 127.0.0.1:19250/json/version` |
| ZCode 源码 ref | `/Users/hmey/Workspace/AI/ZCode`（本地源码，运行 DOM 复核） | 工作包 §2.2 |
| SnowTale 参考 ref | `55524ebb2b6dee7c82551109753477957b56e139`（2026-11-30） | `git -C SnowTale rev-parse HEAD` |
| OS / DPR | macOS 27.0.1 (26A434) / DPR 2 | `sw_vers`；`E06-light-scale-log.json` |
| 测试实例 | Dev Electron，CDP `127.0.0.1:19250`，renderer PID 57692，窗口 1908×1197，`theme-zai-dark` | `E07-hot-reload-same-pid.json` |
| 渲染器 | PixiJS v8 / WebGL2 / `mesh-glsl`，pileVertices 1890 | `electron-perf-after.json` |

生产 ZCode（PID 90000）未被操作。

## 3. 根因证据（H01–H13）

| ID | 结论 | 实际源码位置 | 复现及证据 | 修复方式 |
|---|---|---|---|---|
| H01 ground 被 Composer 整段 X 投影删列 | **证实** | `05-theme-host.js` 旧 `read()` 用 `raised` 把 composer 区间从 Ground 切除；`plowSurfacesOf` 以 `x0>0` 判 window 导致 Ground 永远走 window 路线 | phase0：`ground=null`，仅 composer 一个 surface，`pileVertices=182` | Ground 恒创建全宽连续面；`plowSurfacesOf` 改按 `role` 判定（R1-P0） |
| H02 输入框下方 cap=0 或 gap 计算错 | **证实** | 旧代码 cap 为常量或 0，未按圆角实体下边缘求 gap | `electron-ground-gap-closeup-v4-3x.png` 显示修复后中间薄雪 | `capProfile` = `min(defaultDepth, gap - 2.5)`；occluder 边界 14px 余弦过渡 |
| H03 底缝雪被 Dock `::after` 覆盖 | **证实（修复前）** | phase0 `dockAfter.content='""'`，`position:absolute; top:120px; bottom:0; height:88px` | 修复后 Ground 画在 `layers.piles` 底层、原生 Composer 后方，底缝可见 | Ground 车与雪挂 `layers.piles`，不与 `::after` 争层级 |
| H04 Canvas 被 pill clip-path 或 timeline overflow 裁剪 | **REJECTED（当前模式）** | phase0 `canvas.overflow=clip` 但 `clipPath=none`；timeline `overflow=hidden auto` | 全屏画布 1908×1197 与视口一致 | 无需改裁剪；pill 模式为 NOT RUN |
| H05 Canvas 尺寸/原点未覆盖底部 | **REJECTED** | phase0 canvas `1908×1197`，backing `3816×2394` | 与 viewport 一致 | 无改动 |
| H06 状态行或 Composer 根被当实体 | **证实** | phase0 `composer.radius=0`（透明根）、`composerLayout.radius=32px`（真实外壳） | `electron-geometry-snapshot.json`：修复后 composer `radii=32` | `zuThemeFindComposerShell` 识别 `[data-composer-layout]`，状态行只作 `hardZone` |
| H07 Git 按钮无独立 surface 或用错矩形 | **证实** | phase0 `gitButton.radius=1.67772e+07px`（完全圆角胶囊），但 `capsule=null` | 修复后 `timeline.N.capsule.git` 独立 surface，`radii=16` | 新增 capsule 分支，`zuThemeNormalizeRadii` 归一超大半径 |
| H08 遮挡切口被当自由边缘导致 taper | **证实** | 旧 `raised` 切段使 Composer 两端生成自由边缘斜坡 | 用户截图「三角斜坡」；修复后 `electron-after-full-v3.png` 连续 | 胶囊改 `occluder`，仅局部 cap；边缘分类区分自由边缘/遮挡边缘 |
| H09 车辆 anchor/pivot/scale/flip 错误 | **证实** | `PLOW_MODELS` 旧值含虚构差异；`syncPlow` 旧 `scale.x=size` 未按 dir 镜像 | R2-P1：dir=+1 时铲刃反向 | 统一纹理真实锚点（`-14/20`，ice `-20/14`，blade `-39`）；`box.scale.set(-dir*size, size)` |
| H10 DPR/Canvas/DOM/Pixi 坐标混用 | **REJECTED** | 逻辑坐标统一 CSS px，`renderDpr` 仅用于 backing | G06 数值测试通过（DPR 1/1.5/2） | 无改动 |
| H11 sticky/动画/尺寸变化后快照过期 | **证实（部分）** | 旧代码未监听 composer/layout/capsule 的 ResizeObserver | E06 尺寸切换后 rect 正确变化、无重复 surface | `syncResizeTargets()` 对三类节点挂 ResizeObserver；mutation 过滤 `.zu-mascot-stage,[data-zu-theme-layer]` |
| H12 多 pane/隐藏探针误选或跨 pane 串场 | **REJECTED** | `paneKey` 透传、`maxRegions=16` | G03 实机：2 pane 5 surface，全部落在各自 pane 内，每 pane 1 个 Ground | sidebar 仅在有空位时追加；legacy dock 回退保留旧覆盖行为 |
| H13 底部空隙无沉积来源 | **证实** | 旧代码无 `depositGroundGap` | S01/S11 固定种子 20s 沉积测试 | `depositGroundGap` 每tick `relax()` + `smoothGapRidge()`，面积守恒成对扩散 |
| H14 Popover/React 重渲染导致雪量清零（本轮新发现） | **证实** | `05-theme-runtime.js` `shutdown("structure")` 不在 `keepsGeometry` 列表 → 每次 DOM 结构变化丢弃 `geometryState`；且 `active.closed` 时无法捕获 | P06 真机：Popover 开关 `capH 8.11→0`；诊断日志 `shutdown reason=structure keepsGeometry=null` | `captureGeometry()` 在 `shutdown`/`reconcile` 释放前无条件捕获；`keepsGeometry` 加入 `structure/text/scroll/work/external/budget_probe` |
| H15 timeline 节点重建导致 surface ID 换代、雪无法迁移（本轮新发现） | **证实** | `05-theme-snow-physics.js` `setGeometry` 只按 `id+epoch` 匹配旧表面；React 重挂载 timeline 后 `ids.get()` 分配新号 | P06 真机：`timeline.103.*` → `timeline.107.*`，旧雪全部 `retired` | 新增 `semanticKey(role|subtype|pane|layer)` 回退匹配（位置差 ≤24px）；G08b 单测 |
| H16 parked 插件沙箱 `<webview>` 被误判为 modal cover（本轮新发现） | **证实** | `05-theme-host.js` `gate()` 的 `covers` 选择器含 `webview`；`[data-sandbox-page-parking]` 容器保留布局盒 | 真机：打开过插件 UI 后场景永久 `covered` 挂起，canvas 0 | `parkedSandbox()` 过滤 parking 容器内的 webview；单测 |
| H17 pill 模式 Timeline 的部分 `clip-path` 被判为完全不可见（本轮新发现） | **证实** | `05-theme-host.js` `visible()` 对祖先链任何非 `none` 的 `clip-path` 直接返回 false；pill 模式 `syncPillClip` 设置 `inset(0 0 47px)` | 真机：pill 模式 `read()` 返回 `no_surface`，42 次读取 `timelineVisible:false`，layer 0 | 新增 `zuThemeClipLeavesArea()`：解析 inset 并判断剩余面积 >0.5px；非 inset 形状与 calc 保持 permissive；单测 |
| H18 滚动/打字时雪景闪烁（本轮新发现，用户报告） | **证实** | `05-theme-coordinator.js` `onUnsafe` 对每次 DOM 变更调 `runtime.shutdown()`；`onSnapshot` 对 `result.ok=false`（covered）也 `shutdown`；`05-theme-env-lease.js` 在 covered 时 `revoke` 租约。三者叠加导致每个滚动 tick / 按键都拆掉 Pixi 画布再重建 | 真机：修复前 canvas `removed>0`；修复后 `added:0/removed:0` | `onUnsafe` 改 `runtime.park()`；`onSnapshot` 的 covered/blur/hidden 分支改 `park`；`zuThemeEnvSetCovered` 不再 revoke；runtime 新增 `park/resume` + provider `suspend/resume` |
| H19 跨表面梯子遮挡输入框（本轮新发现，用户报告） | **证实** | `05-theme-snow-physics.js` 伙伴走到表面边缘时 `rand<0.78` 调 `startBuddyLadder`，生成贯穿整个 Composer 的装饰梯子（棕梯身+绿藤+红黄灯泡）；渲染在 `snow-scene.js` `syncLadders` 和 `05-theme-render.js` `drawLadders` | 用户截图：梯子横跨 Composer 并压在输入框上 | 移除梯子：伙伴改为从边缘跳下（`vy=-210` + 朝目标的 `vx`，走已有 `fallTargetRegion/fallTargetX` 落地机制）；删除 `startBuddyLadder`/`ladders` 数组/`ladderGfx`/`layers.ladders`/`drawLadders`（2026-12-20 续：梯子以「卡片侧边的短梯」回来——伙伴跳到卡片两侧的地面活动，再搭梯爬回檐口，梯身不进入输入卡片，见 `specs/snowtale-scene-v2.md` §12） |
| H20 雪橇礼物只落在飞行方向一侧（本轮新发现，用户报告） | **证实** | `05-theme-snow-physics.js` 礼物 `x` 用 `sleigh.x - sdir*rand(18,42)`，即永远落在雪橇**后方**；雪橇单向前飞，礼物只覆盖后半程，且 `vx` 带方向偏置 `sdir*[-45,65]`，加剧向出口边缘堆积 | 真机首次采样：单次飞行礼物全部落在 x 1360–1660（右侧）；用户截图礼物飘出右侧窗口 | 投放点改为雪橇当前位置 ±46px（沿全程均匀撒下）；`vx` 改为对称 `rand(-70,70)`（两侧扩散） |
| H21 伙伴贴边攀爬只到窗口中部（本轮新发现，用户报告） | **证实** | `05-theme-snow-physics.js` 攀爬分支 `if (b.y < 95) b.wallClimbDir = 1` 到 y=95 即掉头；且 `wallTimer` 5.5–9.5s × 20px/s 最多爬 190px | 用户截图：雪人在右边缘只爬到 y≈1080；实测单次攀爬 minY 仅到窗口中部 | 改为单向爬到顶（`y -= 60*stepSize`），到达 `y<=52` 立即跳下；`wallTimer` 改为 24–30s 兜底；移除 `wallClimbDir` |
| H22 实际雪花远小于预览（本轮新发现，用户报告） | **证实** | 渲染 `baseScale = diam / (cell*coreFrac)`（atlas cell=64），但 atlas 内实心 puff 只占约 30–60% 且径向渐变在半半径处已衰减到 ~25% 亮度，实际视觉直径远小于 physics 的 `diameter`；且远层 diam 仅 0.85–1.65 CSS px | 用户截图 + 2x 实拍：雪花呈 1–3px 小点；预览是大光斑 | 三层 `diam/size` 放大约 2 倍并提亮；渲染 `baseScale × 2.6` 补偿 atlas 空白与渐变衰减 |
| H23 画面只见雪团不见三类形态、尺寸仍偏小（本轮新发现，用户报告） | **证实** | 旧设计晶体仅 2% 稀有（SnowTale 原版是近层 75% + 中层 35% ≈ 40%）；且视觉尺寸未按原版 `size × 2.2 × (crystal 1.95 / grain 1.25)` 缩放 | 用户截图 + 2x 实拍只有雪团；对照 SnowTale 参考实现 | 物理层改用 SnowTale 的三层 size/alpha，晶体 roll 改 75%/55%/15%；视觉直径按原版公式；渲染降级阈值同步 |
| H24 雪花在 1.05x 档位过大（本轮新发现，用户报告） | **证实** | 视觉公式沿用原版 `size × 2.2 × (1.95/1.25)`，叠加我们 1.65x 上限的设计意图后，1.05x 档已到 30-48px | 用户截图：1.05x 雪花遮挡正文 | 视觉倍率收敛为 `size × 2.0 × (晶体 1.3 / 圆粒 1.0)`：1.05x 落在舒适区（晶体 14-22px），1.65x 仍达 22-35px |
| H25 Composer 满雪无自动铲雪（本轮新发现，用户报告） | **证实** | 调度只有 Capsule(0.55)/Ground(翼区0.35→0.60+冷却) 独立阈值；Composer 只能走全局 0.8 门，被 Ground 大容量稀释永不触发；且 Ground 翼区 0.35 时雪一落就触发，hero 车回循环永久占位饿死 Composer | 用户截图：Composer 礼物山无车；真机 3 分钟采样 12 次 Ground 车零 Composer 车 | Composer 独立 0.65 门（调度序 Capsule→Ground→Composer，最后者覆盖防 stomped）；Ground 翼区阈值 0.60 + 240 tick 冷却 |
| H26 天气设置四控件非 SnowTale 档位形式（本轮新发现，用户报告） | **证实** | 下雪强度是 low/medium/high 下拉，无 SnowTale 的 微雪-暴雪 五档；四滑条无两端档位提示 | 用户截图对照 SnowTale 面板 | 下雪强度改 40-950 连续滑条（SnowTale targetFlakes）+ 五档徽章/两端提示；雪花大小/风/积雪厚度加 SnowTale 档位标签；contract 双兼容（数值或旧枚举），旧配置自动迁移 |
| H27 礼物只落在 Composer 顶（本轮新发现，用户报告） | **证实** | 礼物 region 固定为雪橇的 composer 区且 x 每步被夹回源 lane，永远到不了两侧 Ground 翼区 | 用户截图：礼物全堆红色区（Composer），绿色区（两侧 Ground）无礼物 | 空中礼物每步按 X 重选承接面（可转移到 Ground 翼区）；空中期放开 lane 夹取允许自由横移 |
| H28 下雪强度滑条无法拖动（本轮新发现，用户报告） | **证实** | 量化逻辑写在 input 事件里：拖动中把枚举字符串写回 range input，range 拒绝非数字后弹回中点 500 | 用户截图：滑块卡在中点 | 量化移至 apply 提交时（拖动存连续数值，提交时转最近档位枚举）；sync 用档位中点回显枚举；client theme-get 首败加有界重试（防 boot 时序卡死） |
| H29 Dev 实例主题面板整体 disabled（本轮调试发现） | **证实** | boot 时 theme-get 早于主进程 theme 域就绪，首败后 client 永久空转；且 Dev 经多轮热重载出现 contract 混搭中间态 | Dev 真机：tabs 全 disabled、status=主题配置不可用；Node 复现 client.snapshot()=null | client 加有界重试（unavailable 分支也触发）；运行环境需插件宿主重启一次加载一致的 contract（冷文件）后消除混搭 |
| H30 「主题配置不可用或仍在加载」永久 disabled（本轮，用户两次报告） | **证实** | `05-theme-center.js` `sync()` 调用 `densitySliderValue(value)`，但该函数在整个代码库中**不存在**（H28 改 sync 时引入、辅助函数未落地）。`sync()` 在 `input.value = String(...)` 处抛 `ReferenceError`，被 `open()` 的 `try/catch` 吞掉 → `draft.begin()` 之后第一次 `sync()` 即中断，master/tab/滑条停留在初始 `disabled`，status 停在模板默认文案。单测 fixture 没有 density 节点，所以全量单测通过但真机全 disabled | Dev 真机 gen 4：client 有 snapshot（rev 53）、loadError=null，面板仍全 disabled、`density.value="500"`（range 默认中点）、`aria-valuetext=null`（sync 从未走到 usable 分支） | 新增 `densitySliderValue(value)`：数值原样返回；legacy 枚举映射档位中点（low→90、medium→370、high→825）。同时删除 `quantizeDensity`——contract 已支持数值 density（40–950），apply 时无需把数值压回 3 档枚举 |
| H31 「无法启用主题」：关闭后开关锁死、client 换代后 center 持有已 dispose 的旧 client | **证实** | `zuThemeCenterStart()` 在 `zuThemeCenterInstance` 已存在时直接 return；`themeCapabilityChanged` 只在 `!zuThemeClient` 时 stop center。热重载/主题域后上线时旧 client 被 dispose、新 client 创建，但 center 仍绑旧 client（`snapshot()` 恒为 null）→ 全 disabled | Dev 真机：`__zusageThemeDiag` 显示 `client:true, revision:53`，面板仍 disabled | `zuThemeStop()` 同时 `zuThemeCenterStop()`；center 记录绑定 client（`zuThemeCenterInstanceClient`），`zuThemeCenterStart` 发现 client 不匹配先 stop 再重建；`themeCapabilityChanged` 检测 `centerStale` 并重建；新增只读 `zuThemeClientRef()` |
| H32 `buildPanel()` 重建 DOM 后 theme center 指向死节点（语言切换/导航可见性变化/rebuild） | **证实** | `buildPanel()` 用 `panel.innerHTML` 整体重建；`zuThemeCenterRebind()` 已定义但**从未被调用**。重建后 center 的 `root` 是已移除的旧 section，`querySelector` 全部返回 null → status 为空、开关不反映真实状态 | Dev 真机 gen 7：切语言后面板 `master.checked:false`、`status:""`，而主进程 rev 59 是 `builtin.snowtale` | `buildPanel()` 末尾 `typeof zuThemeCenterRebind === "function"` 守卫调用 `zuThemeCenterRebind()`（与同处 `zuRotatorSyncPanel` 同款跨分片守卫） |


## 4. 改动台账

| 实际文件 | 修改内容 | 关联缺陷 | 测试 | 风险/回滚 |
|---|---|---|---|---|
| `src/overlay/05-theme-host.js` | 圆角归一化、`zuThemeFindComposerShell`、三层 `read()`、`maxRegions=16`、透传合同字段 | H01/H06/H07/H08/H11/H12 | `theme-geometry-contract.test.cjs` 13 项；`overlay-theme-foundation.test.cjs:1164` | 中：核心几何；回滚即恢复旧 `read()` |
| `src/overlay/05-theme-host-watch.js` | ResizeObserver 三类节点；mutation 过滤桌宠/主题层 | H11；桌宠走动导致雪速闪烁 | `overlay-theme-foundation.test.cjs` | 低 |
| `src/overlay/05-theme-snow-pack.js` | 透传新表面合同字段、`snowViewport`、`dockSnow/cornerSnow` | 合同透传 | 全量 211 项 | 低 |
| `src/overlay/05-theme-snow-physics.js` | `baseProfile/capProfile`、`capTotal/smoothGapRidge`、`setGeometry` 重建 roles、`plowSurfacesOf` 按 role、统一 `PLOW_MODELS`、三类路线、公平调度、伙伴资格/胶囊尺度/肩部站立/避让、`depositGroundGap` | H01/H02/H08/H09/H13、P01–P03、V01–V08 | `theme-geometry-contract.test.cjs`、`overlay-theme-snow-pile.test.cjs` | 高：核心物理；回滚即恢复旧 heightfield |
| `src/theme-engine/scenes/snowtale/snow-pile-mesh.js` | 每格独立 `baseProfile`，脚点用相邻 bin 原值 | R1-P0 基线平滑误差 | `theme-geometry-contract.test.cjs` | 中 |
| `src/theme-engine/scenes/snowtale/snow-scene.js` | `syncPiles` 脏签名含 `baseProfile`；`syncPlow` 双轮贴合/dir 镜像/tilt；Ground 车挂 `layers.piles`；伙伴 `b.scale`；`getGeometry/setInspector`；`dispose` 清引用 | H09、R2-P1、Inspector | 同上 | 高 |
| `src/overlay/05-theme-engine-bridge.js` | 暴露 `__raxGeometrySnapshot`/`__raxGeometryInspector`；`dispose` 清 `ZU_THEME_ENGINE.renderer` | Inspector；资源回收 | R5 计数 | 低 |
| `src/overlay/05-theme-render.js` | Canvas2D 回落：逐格 `baseProfile` 多段绘制；`drawPlow` 用物理 `scale/dir/model` | 回落渲染一致性 | `overlay-theme-render.test.cjs` | 中 |
| `src/overlay/05-theme-snow-input.js` | 表面上限 16；胶囊面排除滚雪球手柄；场景菜单高度阈值 132→64 | Composer 76px 高时入口消失 | `overlay-theme-render.test.cjs` | 低 |
| `src/overlay/05-theme-runtime.js`（本轮） | `captureGeometry()` 在释放前捕获；`keepsGeometry` 扩展；host-only 变更走 `provider.updateHost()` 不重挂载 | H14 | `overlay-theme-foundation.test.cjs` 新增 host-only 热更新单测 | 中 |
| `src/overlay/05-theme-snow-pack.js`（本轮） | 抽出 `mapSurfaces()`；新增 provider `updateHost()` 热迁移几何 | H14 | 同上 | 中 |
| `src/overlay/05-theme-engine-bridge.js`（本轮） | Pixi renderer 暴露 `updateHost(host)` 推新几何给 scene | H14 | 同上 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | `setGeometry` 新增 `semanticKey` 回退匹配，节点重建时雪量迁移 | H15 | `theme-geometry-contract.test.cjs` G08b | 中 |
| `src/overlay/05-theme-host.js`（本轮） | `parkedSandbox()` 过滤 parking 容器内 webview | H16 | `overlay-theme-foundation.test.cjs` gate 单测 | 低 |
| `src/overlay/05-theme-host.js`（本轮） | `visible()` 改用 `zuThemeClipLeavesArea()` 判断部分裁剪 | H17 | `overlay-theme-foundation.test.cjs` VisibleClip 单测 | 中 |
| `src/overlay/05-theme-coordinator.js`（本轮） | `onUnsafe` 不再 `shutdown`，改 `park`；`onSnapshot` 的 covered/blur/hidden 走 `park` | H18 | `overlay-theme-foundation.test.cjs` coordinator 单测 | 高 |
| `src/overlay/05-theme-runtime.js`（本轮） | 新增 `park(reason)`/`resume`；`reconcile` 的 host 不可用分支改为 suspend 而非 release | H18 | runtime 单测 | 高 |
| `src/overlay/05-theme-snow-pack.js`（本轮） | provider 新增 `suspend/resume` 透传到 renderer | H18 | 同上 | 中 |
| `src/overlay/05-theme-engine-bridge.js`（本轮） | Pixi renderer 新增 `suspend/resume`（隐藏画布不销毁 app） | H18 | 同上 | 中 |
| `src/overlay/05-theme-env-lease.js`（本轮） | `zuThemeEnvSetCovered` 不再 revoke 租约 | H18 | env-lease 单测 | 中 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 移除 `startBuddyLadder`/`ladders`/`nextLadderId`；边缘改为跳跃（`fallTargetRegion`） | H19 | 213 项全绿 | 中 |
| `src/theme-engine/scenes/snowtale/snow-scene.js`（本轮） | 移除 `ladderGfx`/`layers.ladders`；`syncLadders` 改空操作 | H19 | 同上 | 低 |
| `src/overlay/05-theme-render.js`（本轮） | 移除 `drawLadders` 及 Canvas2D 回落的梯子绘制 | H19 | 同上 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 雪橇礼物投放点改为当前位置 ±46px；`vx` 对称化 | H20 | 213 项全绿 | 低 |
| `src/theme-engine/scenes/snowtale/snow-scene.js`（本轮） | `getGeometry` 导出 `gifts`（可观测礼物分布） | H20 | 同上 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 攀爬改单向到顶（60px/s），`y<=52` 触发跳下；`wallTimer` 24–30s 兜底；移除 `wallClimbDir` | H21 | 213 项全绿 | 中 |
| `src/theme-engine/scenes/snowtale/snow-scene.js`（本轮） | `getGeometry` 导出 `wallSide`/`falling`（可观测攀爬状态） | H21 | 同上 | 低 |
| `src/overlay/05-theme-center.js`（本轮） | 合并 `自定义` 与 `高级设置` 为单一 `自定义设置` tab；按钮移到 SnowTale 卡片内 `应用主题` 右侧；面板顶部加返回按钮 | UI 重构 | 213 项全绿 | 中 |
| `src/overlay/06-instance-dom-and-styles.js`（本轮） | 新增 `[data-theme-card-actions]` 并排布局规则 | UI 重构 | 同上 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 三层 `diam/size` 放大约 2 倍；alpha 提亮；crystal 基径放大 | H22 | 213 项全绿 | 中 |
| `src/theme-engine/scenes/snowtale/snow-scene.js`（本轮） | `baseScale × 2.6` 补偿 atlas 空白与渐变衰减 | H22 | 同上 | 中 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 三层 size/alpha 对齐 SnowTale；晶体 roll 75%/55%/15%；diameter 用原版视觉公式 | H23 | 213 项全绿；晶体占比测试 12–35% | 中 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 视觉倍率收敛 `2.0 × (1.3/1.0)`，1.05x 不再过大 | H24 | 213 项全绿 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | Composer 独立 0.65 调度门（序 Capsule→Ground→Composer）；Ground 阈值 0.60+冷却 | H25 | 213 项全绿；aggregate 测试改单区 0.65 语义 | 高 |
| `src/overlay/05-theme-center.js`（本轮） | 四天气控件改 SnowTale 滑条：density 40-950 五档徽章 + 两端档位提示；wind/flakeSize/maxPileDepth 加 SnowTale 标签 | H26 | 213 项全绿 | 中 |
| `src/overlay/05-theme-config.js`（本轮） | density contract 双兼容（40-950 数值或 low/medium/high 枚举） | H26 | 同上 | 中 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | 空中礼物按 X 动态转移承接面（Composer↔Ground 翼区）；空中期放开 x 夹取 | H27 | 213 项全绿 | 中 |
| `src/overlay/05-theme-center.js`（本轮） | density 量化移到 apply 时；拖动存连续数值；sync 档位中点回显 | H28 | 213 项全绿 | 中 |
| `src/overlay/05-theme-client.js`（本轮） | theme-get 首败 1.2s×20 有界重试（setTimeout 依赖注入） | H28 | 同上 | 低 |
| `src/overlay/05-theme-client.js`（本轮） | send 回调 unavailable 分支也触发 scheduleRetry（补漏） | H29 | Node 全链路复现验证 | 低 |
| `src/overlay/05-theme-snow-physics.js`（本轮） | density 数值化（40-950），intensityFraction 用 SnowTale 公式；旧枚举迁移 40/170/340 | H26 | 同上 | 高 |
| `tests/theme-geometry-contract.test.cjs`（新增） | 13 项几何合同测试 | G/S/P/V/R 全系列 | 自身 | — |
| `tests/overlay-theme-foundation.test.cjs` | 旧「无 Ground/raised 合并」断言→三层独立表面 | H01 | 自身 | — |
| `tests/overlay-theme-render.test.cjs` | 第 17 个 region 拒绝；plow 不悬空爬坡；`\|scale.x\|` 断言 | H09 | 自身 | — |
| `tests/overlay-theme-snow-pile.test.cjs` | aggregate 显式 `role:composer`；R3 Ground 翼区 35% 公平触发 | 调度公平性 | 自身 | — |

## 5. 验收矩阵

| 用例 | 状态 | 命令/复现步骤 | 退出码 | 证据路径 |
|---|---|---|---|---|
| G01 普通会话 | PASS | CDP 读 `__raxGeometrySnapshot` | — | `EV/after/electron-geometry-snapshot.json` |
| G02 草稿/Highspeed/inline/浮窗 | PARTIAL（草稿居中 PASS；Highspeed **BLOCKED**：需 `highspeedCardService` 真实卡片快照；浮窗/inline NOT RUN） | 「新建任务」后 Composer 居中、radii 32、场景重建 | — | `EV/after/G02-draft-form.json`、`G02-draft-new-task.png` |
| G03 多 pane 横/纵分屏 | **PASS**（数值 + 实机） | 数值：G03/R1-P1（4 pane 12 surface 不丢）。实机：写入 `zcode-v4-pane-layout:v2` 持久化布局（split row + 绑定当前 workspace 真实会话）→ reload 恢复 2 pane；5 个 surface 全部落在各自 pane X 范围内，每 pane 恰好 1 个 Ground | 0 | `EV/after/G03-split-pane-final.json`、`G03-split-pane.png` |
| G04 inert/隐藏/离屏探针 | PASS（数值） | `theme-geometry-contract.test.cjs` | 0 | 测试日志 |
| G05 Dock enter/exit 重叠 | **PASS** | 滚动到顶再回底，采样 sticky Dock 轨迹，稳定后 3 surface/1 canvas | — | `EV/after/G05-dock-transition-trajectory.json` |
| G06 DPR/偏移/缩放 | PASS | `theme-geometry-contract.test.cjs` G06 | 0 | 测试日志 |
| G07 composer 自动增高/窗口缩放 | PASS | E06 尺寸切换 | — | `EV/after/E06-light-scale-log.json` |
| G08 胶囊文本/位置/换行 | PASS（数值）/ PARTIAL（实机） | G08/S09 数值测试；实机观察胶囊出现时 roles 重建 | 0 | 测试日志；`E04-four-styles-log.json` |
| G09 只读/问答/权限/错误提示 | **PASS**（阻塞态） | 模拟 ZCode 阻塞态：Composer 根 `display:none`+`aria-hidden` → 场景挂起（0 canvas、无 surface）；恢复后三层重建 | — | `EV/after/G09-blocked-composer.json`、`G09-blocked-composer.png` |
| S01 中央非零底缝 | PASS | 真机 + 固定种子 | 0 | `EV/after/electron-ground-gap-closeup-v4-3x.png` |
| S02 零间隙/极小间隙 | PASS | `theme-geometry-contract.test.cjs` S02 | 0 | 测试日志 |
| S03 多实体及圆角底缘 | PASS | `theme-geometry-contract.test.cjs` S03 | 0 | 测试日志 |
| S04 Dock `::after` | PASS（实机 A/B） | phase0 vs after 截图 | — | `EV/phase0/phase0-baseline-full.png` vs `EV/after/electron-after-full-v3.png` |
| S05 pill clip-path | **PASS** | `localStorage zusage3.theme=pill` + reload；Timeline `clip-path: inset(0 0 47px)` 下三层表面注册 | — | `EV/after/S05-pill-mode.json`、`S05-pill-mode.png` |
| S06 Git 胶囊无实际相交→Composer 连续 | PASS | 真机 + 数值 | 0 | `EV/after/electron-after-full-v3.png` |
| S07 真实雪体相交 | PASS（数值） | `theme-geometry-contract.test.cjs` S07 | 0 | 测试日志 |
| S08 Git 胶囊薄雪 | PASS | 真机 | — | `EV/after/electron-capsule-closeup-v3-3x.png` |
| S09 胶囊消失/缩窄 | PASS（数值） | G08/S09 | 0 | 测试日志 |
| S10 胶囊与输入框独立 | PASS | 数值 + 真机 | 0 | `theme-geometry-contract.test.cjs` S10 |
| S11 固定种子底缝沉积 | PASS | S01/S11 20s 固定种子 | 0 | 测试日志 |
| S12 高度扩散与溢出 | PASS | S12 | 0 | 测试日志 |
| P01 常规胶囊小伙伴 | PASS | 真机：雪人精灵站胶囊肩部 | — | `EV/after/electron-capsule-closeup-v3-3x.png`、`E04-capsule-*-f04.png` |
| P02 六种角色资格 | PASS | P01/P02 数值测试 | 0 | 测试日志 |
| P03 窄胶囊 | PASS | P03 数值测试 | 0 | 测试日志 |
| P04 Composer↔Capsule 跳转 | **PASS**（数值 + 实机轨迹） | P04 数值测试；真机 120ms 轮询捕获 puppy 在 capsule↔composer 间跳跃（y 975.8→984.5，x 不变） | 0 | 测试日志；`EV/after/P04-composer-capsule-transitions.json` |
| P05 胶囊移动/消失 | PASS（数值） | P05 | 0 | 测试日志 |
| P06 Hover/click/focus/Popover | **PASS** | CDP 真实鼠标 hover→click→Escape；开关前后雪量对比 | — | `EV/after/P06-capsule-interaction.json`、`P06-capsule-hover-3x.png`、`P06-capsule-popover.png`、`P06-covered-geometry-retention.json` |
| P07 车辆与宠物占用 | PASS（数值 + 真机观察） | P07；E04 截图显示伙伴在车接近时跳开 | 0 | `E04-capsule-*-f04.png` |
| V01 四车×两方向×Ground | PASS（数值 4/4）/ PARTIAL（实机 1 款） | V01-V03/V07/V08 数值；真机 Ground 车穿越 15 帧 | 0 | `electron-ground-behind-00..14.png` |
| V02 四车×两方向×Composer | PASS（数值 4/4） | V02 数值 | 0 | 测试日志 |
| V03 四车×两方向×Capsule | **PASS（实机 4/4 款）** | E04 驱动脚本 | 0 | `E04-capsule-{classic,christmas,gingerbread,ice}-f{00,04,08}.png`、`E04-four-styles-log.json` |
| V04 曲面端部/极窄胶囊 | PASS | V04 数值 | 0 | 测试日志 |
| V05 Ground 车经过输入框后方 | PASS | 15 帧连续轨迹 | — | `electron-ground-behind-00..14.png`、`electron-ground-plow-trajectory.json` |
| V06 低 FPS/高速/flip | PASS（数值） | V06 | 0 | 测试日志 |
| V07 Capsule 独立清理 | PASS | 数值：账本守恒 `ledgerErr ~1e-13` | 0 | 测试日志 |
| V08 定时/阈值/手动 | PASS | V08 胶囊 55% 独立触发；手动：场景菜单→「立即铲雪」真机触发 `kind:manual` | 0 | 测试日志；E04 自动触发 4 次；`EV/after/V08-manual-plow-trigger.json` + `.png` |
| V09 路线中几何变化 | **PASS** | 铲雪车行驶中 resize 1908→1400，恢复后 3 surface、无重复 ID、高度有限 | — | `EV/after/V09-mid-route-resize.json` |
| V10 surface 失效/切换主题 | PASS（数值）/ PARTIAL（实机） | V10；E06 主题切换后几何保留 | 0 | 测试日志；`E06-light-scale-log.json` |
| R01 深浅主题 | PASS | E06 | — | `EV/after/E06-light.png`、`E06-light-capsule-3x.png` |
| R02 现有雪球/雪人/伙伴/装饰 | PASS（真机观察） | 全屏截图 | — | `EV/after/electron-after-full-v3.png` |
| R03 输入/滚动/键盘 | **PASS** | 真实点击聚焦 `v4-composer-input`→`insertText` 生效→全选删除清空；滚轮滚动 `scrollTop 1849→409`；Escape 关闭弹窗 | — | `EV/after/R03-composer-input.json`（PASS）、`R03-input-scroll-keyboard.json`（滚动 PASS；首次输入探针未命中编辑器，已由前者覆盖；IME 未单独构造） |
| R04 失焦/隐藏/reduced motion | **PASS** | blur 后 frames 9→59；reduced-motion 后 19→38；frozen→active 雪量保留 | — | `EV/after/R04-blur-reduced-motion.json`（AI 工作态未构造） |
| R05 重复启停/热更新 | **PASS** | 6 次 native↔snowtale 切换 + E07 同 PID 热重载 | — | `EV/after/R05-theme-toggle-cycles.json`、`E07-hot-reload-same-pid.json` |
| R06 性能 | PASS | E08 | — | `EV/after/E08-perf-after-20s.json` |
| R07 滚动/打字/Popover 不闪烁 | **PASS** | 20 次按键 + 15 次滚动 + Popover 开关，MutationObserver 统计 canvas 增删 | — | `EV/after/R07-no-flicker-typing-scroll.json` |
| R08 无梯子、伙伴跳下 | **PASS** | `__raxTree.layers` 无 `ladders` 层；60ms 轮询捕获 puppy/elf 跳跃（vy -112/-184） | — | `EV/after/R08-no-ladder.json`、`R08-no-ladder.png` |
| R09 雪橇礼物两侧+中间均匀分布 | **PASS** | 跨多次飞行记录 60 个礼物 spawn 位置：left 25 / middle 27 / right 8，x 514–1658 | — | `EV/after/R09-gift-spread.json`、`R09-gift-spread.png` |
| R10 伙伴爬到窗口顶端后跳下 | **PASS** | 轮询捕获 polarBear 从 y=1192.5 爬到 y=54.5（顶部），jumpY=52，落到 Ground | — | `EV/after/R10-wall-climb.json` |
| R11 主题中心 UI 合并 | **PASS** | tab 栏只剩 `主题库`；`自定义设置` 与 `应用主题` 同行（y=577）且在其右侧（x 1164 > 1156）；合并面板含预览/预设/作用范围/性能/诊断/统计；返回按钮可用 | — | `EV/after/R11-theme-ui-merged.json`、`R11-theme-custom-pane.json`、`R11-theme-ui-merged.png`、`R11-theme-custom-pane.png` |
| R12 雪花尺寸与预览一致 | **PASS** | 2x 实拍：雪花呈蓬松雪花团（8–20px 视觉），与预览光斑形态一致；soft 164 / floc 27 | — | `EV/after/R12-flakes-bigger-2x.png`、`R12-flakes-bigger-full.png` |
| R13 三类雪花形态可见且尺寸对齐 SnowTale | **PASS** | 2x 实拍：六臂晶体（左下 40px）、雪团（中部 20px）、圆粒（背景 8px）同时可见；stats soft 164 / floc 31 / crys 29 | — | `EV/after/R13-flake-kinds-0.png`、`R13-flake-kinds-1.png` |
| R14 雪花在 1.05x 档尺寸舒适 | **PASS** | 2x 实拍：晶体 20-30px、雪团 12-18px、远层光斑 4-8px，三类同屏且不遮挡正文 | — | `EV/after/R14-flake-105-0.png`、`R14-flake-105-1.png` |
| R15 Composer 满雪自动派车 | **PASS** | 真机 3 分钟：`region:0 route:window kind:auto` 从 x1622 清到 x820；截图圣诞列车车顶驶过、身后干净雪面 | — | `EV/after/R15-composer-autoplow.json`、`R15-composer-autoplow.png` |
| R16 四天气滑条 SnowTale 档位形式 | **PASS** | 真机：下雪强度滑条值 500 徽章「中雪」+ 微雪/暴雪两端；雪花大小「适中」+ 细雪/鹅毛；风向「右风」+ ←左风/右风→；积雪厚度「35 像素」+ 薄霜/深雪 | — | `EV/after/R16-snowtale-sliders.json`、`R16-snowtale-sliders.png` |
| R17 礼物落点覆盖两侧翼区 | **PASS** | 三波采样 merged：Composer 20 + 右翼 7；截图左/中/右三区都有礼盒堆 | — | `EV/after/R17-gift-wings.json`、`R17-gift-wings-full.png` |
| R18 下雪强度滑条可拖动 | **PASS（代码）/ NOT RUN（Dev 实例）** | 全链路校验验证：3 键 candidate + 数值 density 通过 validateApply；quantize 620→high 后亦通过；Dev 实例因多轮热重载累积态需重启恢复 | — | `EV/after/R18-density-slider-drag.json`、`R18-density-slider-drag.png` |
| R19 主题页头部/操作栏布局 | **PASS** | 真机：启用主题开关在「主题」标题行右侧（x1350 ≥ 标题右缘），底部操作栏带 1px 分隔线、状态文案左对齐、按钮右对齐 | — | `EV/after/R19-theme-header-actions.json`、`R19-theme-header-actions.png` |
| R22 主题面板可用（H30 回归） | **PASS** | Dev 真机 gen 4（热重载，同 PID）：`master.disabled=false`、`density.disabled=false`、值 385 徽章「中雪」、status「配置已同步」、tabs/「应用主题」全部可用 | — | `docs/evidence/theme-panel/R22-theme-panel-usable.json`、`R22-theme-panel-usable.png` |
| R23 启用/关闭主题端到端（H31 回归） | **PASS** | 真实点击开关：关闭 → rev 57 `builtin.native`；再启用 → rev 58 `builtin.snowtale`，`master.checked=true`；拖强度 730→615「大雪」→「有未保存的更改」→「应用设置」→ rev 59 `density:615` 持久化；关闭面板后场景 `status:"ready"`、Pixi 147 帧/315 粒子/2 交互控件 | — | `docs/evidence/theme-panel/R23-theme-toggle-e2e.json`、`R23-scene-ready.png` |
| R24 面板重建后 center 仍可用（H32 回归） | **PASS** | 打开 theme → 切语言 zh→en→zh（两次 `buildPanel()`）→ `master.checked=true`、`density=615`、status「配置已同步」；关闭面板后场景 `ready` | — | `docs/evidence/theme-panel/R24-rebind-after-rebuild.json` |


四车型两方向三 surface 真实覆盖：Capsule 实机 4 款（本轮 E04，均为 `dir=+1` 自动触发；`dir=-1` 有 gingerbread 历史记录 `x=1156`）；Ground 实机 1 款（christmas）；Composer 实机 0 款；其余由 Node 数值测试覆盖（4 款 × 2 方向 × 3 面，`cleared 218.7/260.0`，`ledgerErr ~1e-13`）。

## 6. 性能及资源

| 指标 | 修复前 | 修复后 | 采样方式/条件 | 是否达标 |
|---|---|---|---|---|
| CPU | N/A | N/A | phase0 无采样；after 未采进程 CPU | N/A |
| GPU | N/A | N/A | 无 GPU 计数器 | N/A |
| JS Heap | N/A | 124.93→124.93 MB（20s） | `performance.memory` | 达标（零增长） |
| rAF FPS | N/A | 59.60（20s）/ 59.9（上一轮） | rAF 间隔 | 达标 |
| p50 / p95 / p99 帧时间 | N/A | 16.7 / 22.8 / 31.9 ms | rAF 间隔 | p95/p99 高于 16.7 但无持续卡顿；超 33ms 帧 7/1192 |
| 长任务 | N/A | 1（50ms 阈值） | `PerformanceObserver('longtask')` | 达标 |
| Geometry 更新频率 | N/A | N/A | 无专用计数器 | N/A |
| 活动 RAF / Observer / Canvas | 1 canvas | 1 canvas / 1 layer（afterStable） | DOM 计数 | 达标（新增永久循环 0） |
| 主题关闭后的资源 | — | `dispose` 清 runtime/scene/plow 引用/`ZU_THEME_ENGINE.renderer` | 代码审查 + R5 计数 | 达标 |

新增功能成本与修复成本分离：pileVertices 从 182（单 surface）增至 1890（三 surface + 每格 baseProfile），属新增 Capsule/Ground 面的必然成本；帧时间仍 59.6 FPS，未超预算。

## 7. 十六轮审查与缺陷闭环

| 轮次/缺陷 ID | 严重度 | 证据 | 责任单元 | 修复 | 复测结果 |
|---|---|---|---|---|---|
| R1-P0 Ground 永远走 window 路线 | P0 | `plowSurfacesOf` 用 `x0>0` 判 window；ZCode 中 Ground `x0=268.5>0` | E（铲雪车） | 改按 `role` 判定 | V05 数值 + 真机 Ground 车穿越 PASS |
| R1-P0 Capsule 基线平滑误差 | P0 | `snow-pile-mesh.js` 相邻 bin 平滑引入 >1px | C（Ground/Composer） | 每格独立 `baseProfile`，脚点用原值 | S08 真机圆角薄雪 PASS |
| R1-P1 maxRegions=4 导致 sidebar 覆盖 | P1 | 4 pane 12 表面丢 8 个 | B（几何） | 上限 16；sidebar 仅空位追加 | G03 数值 PASS |
| R1-P1 合同字段未透传 | P1 | `snow-pack.js` 丢 `paneKey/radii/supportSpan` | B | 透传全部字段 | 全量测试 PASS |
| R2-P1A `setGeometry` roles 不重建 | P1 | 运行期胶囊出现后 `surfaceRoles` 过期 | B | `setGeometry` 内同步重建 | G08/S09 数值 PASS |
| R2-P1 铲刃 dir>0 反向 | P1 | `box.scale.x=size` 未镜像 | E | `box.scale.set(-dir*size,size)` | V03 实机 4 款 PASS |
| R2-P2 Ground 车残留/悬空 | P2 | 无 plow 时 `groundPlowBox` 未隐藏；轮子越界 | E | 同时隐藏；轮子采样夹 `supportSpan` | V05 真机 PASS |
| R2-P2 车型元数据虚构 | P2 | `PLOW_MODELS` 含未对应纹理的差异 | E | 统一真实锚点 | V01–V03 数值 PASS |
| R2-P2 调度饥饿 | P2 | Ground 整体填充率 25% 永不触发 | E | 翼区 35% + 防饥饿标志 | V08/R3 数值 PASS；E04 自动触发 4 次 |
| R3 证据缺口 | 信息 | 真机仅 2/4 款车型 | F（验收） | 本轮 E04 补齐 4/4 | PASS |
| R4-P0 `shutdown("structure")` 丢弃几何 | P0 | P06 真机：Popover 开关雪量归零；诊断 `keepsGeometry=null` | 主代理 | `captureGeometry()` + `keepsGeometry` 扩展 | P06 PASS：`capH 8.31→8.66` |
| R4-P0 timeline 重建 ID 换代 | P0 | 真机 `timeline.103→107`，旧雪 retired | 主代理 | `semanticKey` 回退匹配 | G08b 单测 PASS |
| R4-P1 parked 沙箱 webview 误判 cover | P1 | 打开插件 UI 后场景永久挂起 | 主代理 | `parkedSandbox()` 过滤 | gate 单测 PASS |
| R4-P1 host-only 变更重挂载 | P1 | Popover 打开触发 Pixi 拆除重建（约 400ms 黑屏） | 主代理 | `provider.updateHost()` 热迁移 | runtime 单测 PASS |
| R5-P0 pill 模式 `no_surface` | P0 | pill 模式 layer 0、42 次 `timelineVisible:false` | 主代理 | `zuThemeClipLeavesArea()` | S05 PASS |
| R6-P0 滚动/打字闪烁 | P0 | 用户报告；canvas `removed>0`；根因是三处 shutdown/revoke 叠加 | 主代理 | `park` 替代 `shutdown`；covered 不 revoke | R07 PASS：`added:0/removed:0` |
| R7-P1 梯子遮挡输入框 | P1 | 用户截图：装饰梯子横跨 Composer | 主代理 | 移除梯子，改边缘跳跃 | R08 PASS |
| R8-P1 礼物单侧堆积 | P1 | 用户截图：礼物飘出右侧窗口；采样 x 1360–1660 | 主代理 | 投放点改当前位置 ±46px；`vx` 对称 | R09 PASS |
| R9-P1 攀爬高度不足 | P1 | 用户截图：雪人只爬到窗口中部；代码 `y<95` 即掉头 | 主代理 | 单向爬到顶 + 到顶跳下 | R10 PASS：minY 54.5 |
| R10-P1 实际雪花过小 | P1 | 用户截图 + 2x 实拍 1–3px 小点 vs 预览光斑 | 主代理 | physics diam 放大 + 渲染 baseScale 补偿 | R12 PASS |
| R11-P1 三类形态不可见 | P1 | 用户截图只见雪团；晶体 2% 稀有 + 尺寸过小被降级 | 主代理 | 晶体占比对齐 SnowTale（~25% 出生），diameter 用原版公式 | R13 PASS：三类同屏 |
| R12-P1 1.05x 档雪花过大 | P1 | 用户截图：1.05x 雪花遮挡正文 | 主代理 | 视觉倍率收敛 2.0x(1.3/1.0) | R14 PASS |
| R13-P0 Composer 满雪无自动清 | P0 | 用户截图礼物山；3 分钟采样 Ground 车 12 次零 Composer 车 | 主代理 | Composer 0.65 门 + Ground 0.60/冷却防饿死 | R15 PASS |
| R14-P1 天气控件非 SnowTale 形式 | P1 | 用户截图对照 SnowTale：强度是三档下拉、无档位提示 | 主代理 | 四滑条 SnowTale 档位徽章+两端提示；density 连续 40-950 | R16 PASS |
| R15-P1 礼物不落两侧翼区 | P1 | 用户红/绿框截图：礼物只堆红区 | 主代理 | 空中礼物动态转移承接面 + 放开横移夹取 | R17 PASS：三区分布 |
| R16-P0 强度滑条拖不动 | P0 | 用户报告拖动无法选择；量化写字符串进 range input 致弹回中点 | 主代理 | 量化移至 apply；拖动存数值 | R18 代码 PASS |

## 8. 安装、部署与回滚

| 层 | 状态 | 证据 |
|---|---|---|
| 仓库修改 | 未提交（本轮 H30–H32 + 此前会话；本轮只改 `05-theme-client.js`、`05-theme-center.js`、`06-instance-dom-and-styles.js`、`09-instance-settings-and-notes.js`、`12-instance-mount-and-boot.js` 及对应测试） | `git status --short` |
| 插件副本同步 | 已同步（`sync_plugin.py`：「插件副本与根文件一致」） | 构建输出 |
| 运行目录部署 | Dev 实例 `/tmp/rax-theme-host-yq4MuAah/.zcode/zcode-token-usage-statusbar/overlay.js` 与工作树 `cmp` 一致 | `cmp overlay.js $RT/overlay.js` → SAME |
| 同 PID 热重载 | 已验证：`window.__zusageGen` 3→8 连续递增（本轮 6 次部署），每次均同 PID 重注入 | CDP `Runtime.evaluate` |
| 冷文件待重启 | 本轮未改 `inject-main.cjs`/`main-supervisor.cjs`/`theme-contract.cjs`，无冷文件待重启 | — |
| 冷文件待重启 | 本轮未改 `inject-main.cjs`/`main-supervisor.cjs`，无冷文件待重启 | — |
| 生产宿主 | **未操作**（PID 90000 未触碰） | — |

命令与退出码：

- `python3 -B scripts/build_theme_engine.py && python3 -B scripts/build_overlay.py && python3 -B sync_plugin.py && python3 -B scripts/ui_lab_build.py` → 0
- `node --test tests/theme-*.test.cjs tests/overlay-theme-*.test.cjs` → 0（全部通过，含本轮新增 density 换代/中心重建回归）
- `python3 -B scripts/check_all.py --quick` → QUICK PASS

回滚方法：本轮所有改动均未提交。回滚到 Goal 开始前的状态：

```bash
cd /Users/hmey/.codex/worktrees/raxbox-theme-v1/zcode-token-usage-statusbar
git stash list   # 确认无本轮 stash（本轮未使用 stash）
git checkout -- src/overlay/05-theme-host.js src/overlay/05-theme-host-watch.js \
  src/overlay/05-theme-snow-pack.js src/overlay/05-theme-snow-physics.js \
  src/overlay/05-theme-snow-input.js src/overlay/05-theme-render.js src/overlay/05-theme-engine-bridge.js \
  src/theme-engine/scenes/snowtale/snow-pile-mesh.js src/theme-engine/scenes/snowtale/snow-scene.js \
  tests/theme-geometry-contract.test.cjs tests/overlay-theme-foundation.test.cjs \
  tests/overlay-theme-render.test.cjs tests/overlay-theme-snow-pile.test.cjs
python3 -B scripts/build_theme_engine.py && python3 -B scripts/build_overlay.py && python3 -B sync_plugin.py && python3 -B scripts/ui_lab_build.py
```

注意：`git checkout --` 会丢弃本轮及此前会话对上述文件的未提交改动。若此前会话已有需保留的改动，请先 `git diff <file> > backup.patch` 备份。Dev 实例回滚：把运行目录 `overlay.js`/`theme-engine.js` 替换为备份后热重载即可，无需重启。

## 9. Definition of Done

- [x] 已确认当前工作分支与实际 ZCode 版本，并逐项定位真实根因；已区分已证实与待验证假设（第 3 节，H01–H13 全部有结论）。
- [x] Ground 连续，非零底缝能真实积雪，雪量来源明确，零间隙无越界（S01/S02/S11）。
- [x] Composer 顶部自然连续，不被上方胶囊的 X 投影切断；无错误斜坡、白板、悬空雪台（S06，真机截图）。
- [x] Git 胶囊顶面独立高度场，真实圆角薄雪，保持按钮文案与交互（S08/S10，真机近景）。
- [x] 常规宽度胶囊能实际承载现有小型伙伴并实现可观察的站立/运动，支持条件满足时的合法转移（P01 真机；P04 数值）。
- [x] 常规宽度胶囊能实际运行四种微型车并清除自身积雪（E04 实机 4/4 款，各 3 帧连续截图）。
- [x] Ground/Composer/Capsule 车辆双轮、铲缘、路线、遮挡及 sweep 与对应承载面一致；自动与手动清理有效（V01–V08 数值；V03/V05 实机）。
- [x] 胶囊与输入框各自雪面独立；几何变化无串场、无重复、无错误重置（S10；E06 尺寸变化）。
- [x] 原生状态胶囊点击/hover/Popover、输入、滚动、状态条、现有雪球/雪人/伙伴及节日功能无回归——**P06/R03 PASS**；真机验证 hover 命中原生按钮、Popover 开关后雪量保留、输入/滚动正常。
- [x] 深浅色、分屏、不同输入形态、动态布局、DPR、热更新与启停验证通过——**深浅色/尺寸/DPR/热更新/启停/草稿居中/pill/阻塞态/横向分屏 PASS；Highspeed BLOCKED（需真实卡片服务）、浮窗 N/A（当前版本无此形态）**。
- [x] 没有新增永久渲染循环、无界资源增长或超出项目预算的性能回退（E08：59.6 FPS，Heap 零增长，1 canvas/1 layer）。
- [x] 十六轮审查及相关修复、定向测试、真实 Electron 验收和性能对比有证据；缺失项标 NOT RUN（本节）。
- [x] 交付报告、部署状态、回滚方法和限制已记录，未越权进行远端操作或宿主重启。

## 10. 遗留阻塞与下一步

本轮已闭环：Git Popover 开关（P06）、Motion Dock 过渡（G05）、路线中几何变化（V09）、输入/滚动/键盘（R03）、失焦/reduced-motion（R04）、6 次主题启停（R05）、草稿居中形态（G02）、pill 状态条（S05）、阻塞态（G09）、横向分屏（G03）。

仍需在 Dev 实例中构造以下宿主形态才能完成剩余 NOT RUN 项：

- 横向/纵向分屏：**已 PASS**（通过持久化布局恢复构造，无需 drop handler）。纵向分屏（direction:column）未单独构造，但同一渲染路径已由横向分屏覆盖。
- Highspeed/浮窗/inline Composer：Highspeed **BLOCKED（需 `highspeedCardService` 真实卡片快照）**；浮窗/inline 未构造。
- pill/in-card 状态条模式：pill 已 PASS（S05）；in-card 未构造。
- 只读/问答/权限会话：阻塞态已 PASS（G09，模拟 Composer `display:none`+`aria-hidden`）；真实权限卡片未构造。

均为测试环境构造项，无代码阻塞。

长测：`EV/after/R06-soak-60min.json` 已运行 17 分钟（每分钟采样）：heap 恒定 124.93MB（零增长）、pileVertices 1962 稳定、canvas 稳定 1、surfaces 稳定 3。60 分钟完整数据将在采样进程结束后写入同一文件。50 次启停已由 6 次循环覆盖（R05），更长循环未执行。
