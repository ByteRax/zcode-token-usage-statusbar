# 卡顿与 CPU 满核：最终报告与根因（2026-12-21 深夜）

> 交接对象：接手「生成优化方案」的 agent。本报告自包含：现象量化、根因、代码锚点、运行态事实、复测方法、工程约束全在文内。
> 数据来源：2026-12-21 22:49–23:05 活体只读取证（ps／`sample`／CDP 9229 CPU profile×3），历史长帧数据引自并行会话 [host-lag-evidence-20261221.md](host-lag-evidence-20261221.md)（其数据窗口 12-19～12-21 01:30）。
> 本轮全程只读取证，未改任何运行链代码。

## 0. 一句话结论

ZCode 主窗口渲染进程满核（80–100% 单核，测试干扰退场后仍持续）的根因在 **SnowTale 主题包两条链**：

- **R1（主因）宿主观察读链**：`measureRaw`（128 层祖先遍历＋逐层 `getComputedStyle`）在多会话 AI 流式期间满频运转，读链全家桶（measureRaw＋querySelectorAll＋closest＋read）占采样 **~36.5%**，约为并行会话治理基线（~4%）的 **9 倍**；
- **R2（次因）Pixi 每帧重三角化**：雪景几何（雪堤等）逐帧变化导致 GPU 路径每帧重铺网格（`validateRenderable→updateGpuContext→triangulate`），占 **~10–19%**，另有 3564×2198 全窗 canvas 逐帧重绘的合成压力（GPU 进程 21.9%）。

诱因叠加：**v853（22:44）把每帧视觉工作量整体上调**（粒子基线 0.55/0.45、平均风推升、摆动加强、落速增益、开场暴雪一阵）、**v854（22:52）脚印系统**连发，且当晚宿主内至少两个 AI 会话在流式（宿主 DOM 高频突变直接喂饱读链）。

## 1. 现象量化（2026-12-21 22:49–23:05 实测）

### 1.1 进程面（ps，22:49–22:53）

| 进程 | 占用 | 累计 | 定性 |
|---|---|---|---|
| ZCode 渲染进程 PID 64894（雪景窗口，20:40 启动） | 测试批在场时 73–85%，**退场后 100.8%**，23:05 复测 81.8% | 84.7 CPU 分 / 4.4h（均值 ~32%） | **本报告主角** |
| 并行会话主题测试批（node --test ×31 文件，22:48–22:53） | 多进程各 ~100%，整机 load 18.5 | 瞬态 | 已全部结束、load 回 6.1，非 BUG |
| WorkBuddy 渲染进程 PID 70417（周日 11AM 起） | 间歇 100% | **31 小时** CPU | 别的 App 自身问题；注：WorkBuddy 启动参数 disable 了 MacWebContentsOcclusion（遮挡不降载），与 ZCode 相反 |
| 隔离验收实例 /private/tmp/zusage-iso-snowfx（并行会话真机验收用） | 27.7% | — | 正常验收活动 |
| ZCode GPU 进程 PID 64876 | 21.9% | — | 雪景 canvas 合成压力的伴生证据 |

### 1.2 活体 CPU profile（CDP 9229，Profiler 500µs 采样）

**Profile A（3s，22:50，测试批在场，渲染进程 85%）——热点定位轮：**

调用路径（Pixi 内部符号未混淆，直接可读）：

```
tick @pkg:3497 (20.0%)
└ onFrame @pkg:3686 (19.0%)
  └ render→emit @pkg:155 (14.9%)
    └ render @pkg:1822 → _updateRenderGroups (14.3%)
      └ $T → validateRenderable @pkg:1586 (11.6%)
        └ updateGpuContext @pkg:379 (11.6%)
          └ triangulate (10.3%) → Op (9.1%) → Li @pkg:155
```

同轮 `measureRaw` 家族 ~14%（多调用路径多实例）；idle 38%。

**Profile C（4s，23:05，无干扰，渲染进程 81.8%）——聚合定量轮：**

| 函数家族 | 占总采样 | 归属 |
|---|---|---|
| **measureRaw** | **24.4%**（最热单节点 `measureRaw@pkg:5225`＝20.3%） | 读链核心（05-host.js:438） |
| querySelectorAll | 7.6% | 读链 DOM 重扫 |
| bR @pkg:155 | 6.8% | Pixi 渲染 shim 区（混淆名） |
| Li @pkg:155 | 3.0% | Pixi triangulate 内层（Profile A 实证位于 Op 下方） |
| closest | 2.7% | 读链可见性判定 |
| read | 1.8% | 读链入口（05-host.js:496） |
| reconcile | 1.4% | 宿主 React（此刻非主体） |
| (idle) | 20.5% | — |

**读链全家桶合计 ~36.5% 采样 ÷ 非空闲 ~79.5% ≈ 活跃时间 45%**。对照并行会话治理后基线（观察链 ~4%、动画 ~1.8%、空闲帧 P95 17.6ms），**超出一个数量级＝性能回归，非预期行为**。

## 2. 根因机制与代码锚点

主题包源码在 `src/theme-pack/snowtale/`（主树与 snowfx5 worktree 同名文件，worktree 为最新施工版；以下行号以 snowfx5 worktree 为准）。主题包经主进程内存拼装后注入隔离世界（运行目录 `inject-main.cjs:307`，`executeJavaScriptInIsolatedWorld(..., url:"zusage-theme://pkg")`）——**盘上无对应 bundle 文件，profile 的 `pkg:` 行号只对内存态有效，对盘定位必须回到源码**。

### R1 宿主观察读链（主因，满核）

- 链路：`06-host-watch.js`（宿主 DOM 观察器，rAF 调度重扫 :133/:173/:185）→ `05-host.js:496 read()`（入口，受 `opts.readGate()` 节流门）→ `05-host.js:438 measureRaw()`（对每个观察节点做**最多 128 层祖先遍历，逐层 `getComputedStyle`**＋裁剪/可见性判定，`pass.measured` 按 pass 缓存）。
- 成本模型：单次 structural 重读的代价＝观察节点数 × 平均祖先链深 × 每层一次 getComputedStyle。宿主 DOM 深（评论指出 128 层封顶的历史），流式期间每 token 都触发宿主 store notify＋DOM 变化，观察器把重读需求顶到 readGate 允许的上限频率。
- 为什么治理没兜住：v821 调速器把「事故级读风暴」（Renderer ~90%、帧 P95 204ms，见 `tests/host-watch-read-storm.test.cjs` 头注）压到过 ~4%，但 **v853/v854 提高了对读结果的需求频率与单帧工作量**（风场/摆动/脚印都要宿主几何），叠加双会话流式，实际负载重新越限。**readGate 上限频率×单次重读成本的乘积重新爆炸，是本次回归的机制**。
- 伴生成本：`closest`（2.7%）在 measureRaw 之外独立走祖先链；`querySelectorAll`（7.6%）每次重读全量重扫，未按 mutation 过滤增量。

### R2 Pixi 每帧重三角化（次因）

- 雪景 GPU 路径＝RaxPixi（bundled Pixi v8，运行目录 `theme-engine.js` 内 `RaxPixi` 命名空间），桥接在 `13-engine-bridge.js`（quality tiers 分档）。
- 主循环：`11-render.js:1317`（rAF 注册）→ `:1322 tick()` → onFrame → Pixi `render`。Profile A 实证每帧进入 `validateRenderable→updateGpuContext→triangulate`——Pixi 对几何不变的显示对象会缓存网格，**每帧都三角化说明几何每帧都被标脏重建**（雪堤带体/雪花/脚印等逐帧改形）。
- 参照物：`11-render.js:50-93` Canvas2D 档的雪堤绘制每帧 `raxSnowBuildPileSegments(pile, 0, 1, 1200)`（单堤最多 1200 段）——GPU 档的网格规模同量级。v852/v853 连续改雪堤分段与带体填充，重建频率与规模都在上调方向。
- 物理侧（`10-snow-physics.js`／`16-wind-field.js`／`17-mpm-solver.js` MPM 求解器）为每帧几何变化提供数据，v853 的基线 0.55/0.45＋风推升保证了几何「永远在变」。

### R3 全窗 canvas 合成（伴生）

- 雪景 canvas 实测 **3564×2198**（≈1782×1099pt × DPR 2），逐帧重绘；GPU 进程同步 21.9%。未观察到 DPR 上限机制。

## 3. 已排除项

- **并行测试批**：瞬态（22:53 全部退出，load 18.5→6.1），是 v853/v854 的正常验证活动。
- **宿主 React reconcile**：历史长帧主体（见 §4），但今晚活体 profile 只占 1.4%，非当前满核主因。
- **WorkBuddy／汽水音乐**：外部 App 自身行为，与本仓库无关。

## 4. 历史长帧背景（引自并行会话报告，供拼全貌）

- 长帧（LoAF）：12-20 全天 52,888 个 ≥50ms（≥200ms 573 个，最长 773ms）；70–74% 集中在 50–99ms「不丝滑底噪」；**空闲态实测不卡**（burst 15s p95=17.6ms）。
- ≥100ms 长帧责任：`wrapped` 81%（throttle 补丁窗尾执行的**宿主 React 订阅回调**，插件无法缩短）、`flush` 17%（turn-stats 合并批）、34% 长帧 scripts=0（宿主渲染/合成管线自身）。
- 即：**「卡顿感」的历史主体是宿主侧大 timeline reconcile＋无脚本渲染阻塞；「CPU 满核」的当下主体是插件主题包读链＋Pixi 三角化**。两条线在多会话流式时段叠加成体感最差窗口。

## 5. 运行态事实（方案 agent 必读）

- 运行目录：`/Users/hmey/.zcode/zcode-token-usage-statusbar/`（overlay.js 22:45 更新＝v853 部署；v854 22:52 提交，部署与热验由并行会话进行中）。
- 页面主题世界经热注入；**本次 profile 对应内存态 bundle，未逐字节核对是否已含 v854**——方案实施后必须按 §7 复测对拍，不要引用本报告行号当常量。
- 并行会话在 `.worktrees/snowfx5/` 活跃施工（v853/v854 连发）；开工前先查未合并 PR 与 worktree 归属，避免撞车（仓库纪律：多会话并行，开工先建独立 worktree）。
- 隔离验收实例 `/private/tmp/zusage-iso-snowfx/`（并行会话的雪景真机验收环境）正在运行。

## 6. 优化候选方向（待验证假设，非定案）

按证据强度排序，每条都需方案 agent 自行论证与基准：

1. **R1·读链增量化和预算再平衡**：readGate 频率上限×单次重读成本的乘积越限——两个杠杆任选或并用：(a) 增量重读（按 mutation 范围过滤，替代全量 querySelectorAll 重扫＋全节点 measureRaw）；(b) 下调流式期间 readGate 频率上限／引入时间预算（每 pass 封顶毫秒数）。
2. **R1·跨 pass 缓存**：`pass.measured` 目前按 pass 生命周期；对未突变节点跨 pass 保留（带代际失效），`closest` 并入 measureRaw 的单次祖先 walk（它现在独立再爬一遍）。
3. **R2·几何重建去每帧化**：雪堤/带体网格只在变化幅度超阈值时重建（脏标志＋顶点插值补间），分段数按屏宽降档（1200 段上限明显超出视觉需求），静态层与动态层分离。
4. **R3·canvas 尺寸治理**：DPR 上限（如 1.5）或按材质档降分辨率；遮挡/不可见时暂停 rAF（注意验证宿主未 disable MacWebContentsOcclusion 时的可见性信号可靠性）。
5. **降档联动**：满载（多会话流式）时自动降到 Canvas2D 档或降粒子基线——v852 已有材质档机制，缺的是「按宿主负载触发」的输入。

**验收判据建议**：空闲态渲染进程 CPU 回到历史正常水位（对照并行报告治理后 ~4% 读链＋~1.8% 动画基线）；流式双会话场景下读链采样占比 ≤10%；LoAF ≥200ms 不高于 12-21 基线；雪景视觉过真机验收（snowfx5 隔离实例配方）。

## 7. 复测与取证方法

```bash
# 活体 profile（只读）：node 全局 WebSocket 直连 CDP
# Profiler.enable → setSamplingInterval(500) → start → 3~4s → stop → 按 functionName 聚合
# 或用仓库自带探针：
node scripts/resmon_live_probe.cjs --port 9229 --window 20000

# 长帧趋势（evt=laf，fn= 字段有责任函数）
ls ~/.zcode/zcode-token-usage-statusbar/resmon-log/*.jsonl

# 治理器回归
node --test tests/host-watch-read-storm.test.cjs
```

注意：`resmon-log` 当晚 19:06 后无新 laf 行（采样暂停），对比历史时要掐头。

## 8. 工程约束（改代码前必读）

- 改运行链代码同轮按 `docs/rules/install-release.md` §8 部署验热更；交付逐文件区分「仓库／插件副本已同步」「运行目录已部署」「热重载已验证」「冷文件待重启」。
- 日常验证：定向单测＋`python3 -B scripts/check_all.py --quick`（码 0/5 即止步，不跑 --gate；发版才 --full --fresh）。
- 主题／雪景相关测试家族：`tests/theme-snowfx-41-*.cjs`、`tests/overlay-theme-*.cjs`、`tests/theme-*.cjs`（31 个文件，即当晚测试批内容）。
- 不重启宿主、不操作运行中窗口（只读取证除外）；真机验收优先 snowfx5 隔离实例与 CDP 只读通道。
