# SnowFX 5.2 R2 · ZCode 真机（隔离世界）证据

**层级声明**：两层。① **隔离 ZCode 实例**——ZCode 4.2.1（Electron 44.7.0／Chrome 152）真实应用副本（APFS 克隆＋重签，合成 HOME，
回环假模型），主题代码跑在宿主的隔离世界里；用它取四种计算模式的端到端数据和 dev-local 热更新。② **用户正在使用的 ZCode**（同一个
4.2.1）——只做部署与只读取证（`dev-local-deploy.json`），没有重启、没有操作界面。机器 Apple M4 Pro／macOS 27。两层的设置都是维护者
本机 theme-config.json 里的那一份（密度 845、风 1、自动铲雪 3 分钟、圣诞车、铲车速 1.2、最大积雪 48、雪片 1.65），不是缺省设置。

## ① 隔离实例：P1-06 四种计算模式（`modes/`）

怎么取的：包是终版冻结快照（`fork/main c30a370c` ＋ R2，snowtale 1.5.11），经 dev-local 直连装进隔离实例；在主题隔离世界里把
`__raxSnowDebug` 打开，每 400 ms 读一次 `__raxSceneStats().debug`，采 45 秒（变化才记一行，末尾再取一次全量）；每档开始时对地面面手动
出车（`__raxSnowPlow`）保证采样窗里有 MPM 补丁在跑。CPU_ONLY／MIRROR_VALIDATE／GPU_PRIMARY 三档经调试开关 `__raxSnowGpuMode` 点名
（仅隔离世界可达、不占设置键、不持久化），采完还原成 `auto`。窗口 1200×800 @2x。

| 报告项 | 结果 | 出处 |
|---|---|---|
| **GPU 可用** | 是：`gpuState: "ready"`、`gpuAvailable: true` | 四档 `final.gpuState` |
| **自检** | 通过，统计量与无头 Chrome 逐项相同（位置差 RMS 0.0078 px、铲斗段零穿透、推雪 15.36 px） | `final.gpuError`（管理器的 lastError 对象，`reason: null`） |
| **实际 Dispatch** | AUTO／CPU_ONLY：GPU 物理步 0。MIRROR_VALIDATE 45 秒内 GPU 物理步 **2295**（18 次补丁激活）。GPU_PRIMARY **2279**（18 次激活）。每步是一个 encoder、`4×8＋1` 次 `dispatchWorkgroups`＋一次回读拷贝（19 的 `encodeFrame`） | `Δsteps`、`gpuAct` |
| **实际回读** | MIRROR_VALIDATE：请求 2275、完成 **2266**、跳过 20（上一份还没消费完）、拒收 0。GPU_PRIMARY：请求 2261、完成 **2260**、跳过 18、拒收 0 | `readReq／readDone／readSkip／readRej` |
| **有效几何** | MIRROR_VALIDATE：几何提交 **1038**、贡献点帧 96,191。GPU_PRIMARY：几何提交 **1054**、贡献点帧 100,925（同一物理代际只计一次） | `geomSub／contribFrames` |
| **实际画面** | 两档里回报受理 1038／1054、**拒收 0**；由 GPU 结果出的帧 2232／2225。截图 `mirror-validate.jpg`（铲车在输入框左端卸雪）、`gpu-primary.jpg`（铲车在右端爬上雪岸）都是采样结束那一刻的整窗 | `renderAcc／renderRej／gpuFrames` |
| **质量回填（收尾）** | GPU_PRIMARY 窗内补丁收尾 **17 次，全部精确到达目标步**：重放 0、缺步 0、等待 17、超时 0、重放接管 0；检查点导入 1124、拒收 0；GPU 回退 0 | `finExact／finReplayed／finGap／finWaits／finTimeouts／replayTakeovers／ckImports` |
| **CPU 是否停止镜像** | 是。GPU_PRIMARY 窗内由 CPU 结果出的帧只多了 **54**（都是新补丁第一份回读到达前的 1–2 帧），GPU 帧 2225；MIRROR_VALIDATE 里 CPU 是权威、照常步进（CPU 帧 +175） | `ΔcpuFrames／ΔgpuFrames` |
| **AUTO** | 落 `cpu-only`：`preferredMode／activeMode` 都是 cpu-only，探测 0 次；采样结束时累计 40 次补丁激活全是 CPU（CPU 步 p95 0.3 ms） | `auto`、`modeActivations` |
| **真有性能收益吗** | 这台机器上很小：CPU 步 p95 0.2–0.3 ms，GPU 提交 p95 0.1 ms，但回读延迟 p95 1.7–2.1 ms。按每秒约 50 个物理步算，GPU 主求解每秒只给主线程省 5–10 ms，代价是画面晚 2 ms——AUTO 的交棒线（CPU p90 ≥4 ms）够不着，留在 CPU 是对的。慢 CPU 的机器上才有收益（无头 Chrome 的规模档数据在 `../real-gpu/`：1024 点时 CPU 步 1.1 ms 对 GPU 提交 0.1 ms） | `cpuP95／subP95／readLatP95` |
| 账本 | 四档 `massError` −2.9e-8 … −7.9e-8，相对输入 4e-15–9e-15（维护者这份重载设置下、真机、约 3 分钟） | `massError／input` |
| 档位与后端 | 全程 tier 0、`mesh-glsl`（丘层与雪浪网格也是 GLSL 路径）、雪花走实例化批，未降级 | `stats` |
| 换模式不漏 | 每档结束时 `instances 1、tickers 1、listeners 35、canvases 1、dropped 0`；计数都是 45 秒窗内的增量（首样本到末样本） | `themeDiag` |

`settled-user-settings.jpg` 是热更新测试收尾时（热更后约 50 秒）的整窗：输入框顶沿被铲车清出的车道、两侧活雪岸、檐口冰凌、地面雪丘与路灯。

### 终审修正之后的重采（2026-12-25 16:51–16:55，`modes-final/`）

合并后的 `7068b230`（含终审修正 `51323765` 的两处逻辑修正）上把四档重采了一遍，条件与首轮相同：ZCode 4.2.1 app 副本重建、合成 HOME、
回环假模型、窗口 1200×800 @2x、维护者那份设置、每档开始时点名地面出车、每 400 ms 采一次、各 45 秒；主题包经 dev-local 直连主检出。
下表是 45 秒窗内的增量（首样本到末样本），括号里是首轮的数：

| 档 | GPU 物理步（补丁激活） | 回读 请求／完成／跳过／拒收 | 几何提交、贡献点帧 | 回报受理／拒收 | 收尾 等待／精确／重放／缺口／超时 | GPU 帧／CPU 帧 | 账本误差÷输入 |
|---|---|---|---|---|---|---|---|
| AUTO | 0（首轮 0）；落 `cpu-only`、探测 0 次、CPU 步 p95 0.3 ms | — | 0、0（0、0） | 0／0 | — | 0／1706（0／2289） | −1.8e-16 |
| CPU_ONLY | 0（0） | — | 0、0（0、0） | 0／0 | — | 0／2415（0／2418） | 1.0e-15 |
| MIRROR_VALIDATE | 2213、18 次（2295、18） | 2207／2202／6／0（2275／2266／20／0） | 1029、97,103（1038、96,191） | 1029／0（1038／0） | — | 2170／118（2232／175） | 3.3e-16 |
| GPU_PRIMARY | 2411、20 次（2279、18） | 2391／2391／20／0（2261／2260／18／0） | 1097、103,000（1054、100,925） | 1097／**13**（1054／0） | 19／19／0／0／0（17／17／0／0／0） | 2344／67（2225／54） | −4.4e-15 |

- 自检、档位、后端与资源计数和首轮相同：`gpuState: ready`，自检统计量逐位相同（位置差 RMS 0.0078 px、铲斗段零穿透），全程 tier 0、
  `mesh-glsl`，`instances 1、tickers 1、listeners 35、canvases 1、dropped 0`，GPU 回退 0、重放接管 0。两档回读延迟 p95 3.2／2.6 ms（首轮 1.7–2.1 ms）。
- **GPU_PRIMARY 的 13 次回报拒收（首轮 0）**：用一份临时诊断副本（只在 42 的回报处多记一行，仓库与主检出未改）复跑同一档，
  9 次拒收全部是 `outside-clip`（`render-reject-diagnostic.json`）——补丁刚激活、铲车还在承载面边缘时画出的几何整体落在裁剪范围之外，
  按 P1-01 契约不计有效提交；与收尾等待无关（收尾中的回报都是 valid）。出现多少次取决于采样窗里铲车出车的位置，不是回归。
- 没有重做：dev-local 热更新五连（与两处修正无关）、用户实例上的四模式（照旧只读）。

## ① 隔离实例：dev-local 热更新（`dev-local-hot-update/`）

连续五次改分片（90-entry.js 末尾的标记行），每次 **1–2 秒**内整只实例被换掉（实例 id 变、标记读到新值、场景 ready、`lastFault null`），
每次之后都是 `instances 1、tickers 1、listeners 35、canvases 1、dropped 0`——没有多出来的实例、定时器、监听器或画布；状态条没有重注入
（`__zusageGen` 1→1）。逐次记录与原样输出见 `summary.json`、`hot-settled.json`、`settled-state.json`、`settled-main.json`。

## ② 用户正在使用的 ZCode：部署与热重载（`dev-local-deploy.json`、`realhost-*.json`）

- **怎么部署的**：只改主题数据根 `dev-local.json` 里的 `snowtale` 一条（→ 本工作树 `.worktrees/snowfx52r2`），`frostrink` 条目原样保留；
  写前断言原内容逐字未变、临时文件＋`os.replace` 原子替换；原文件备份为 `dev-local.json.pre-snowfx52r2-20261225-073941`。
- **触发**：主世界调一次 `window.__zusageThemeDevBounce()`（与 SnowFX 5.2 真机取证同款）。
- **结果**：旧实例销毁、新实例 `098033ee…` 装起；隔离世界里最大的已编译脚本是 2,315,648 字符的 **R2 包**（R2 独有标记
  `SnowFX 5.2 R2` ×201、`raxSnowCorniceDrawCanvas` ×3、`skimMass` ×6、`raxSnowRenderReportVerdict` ×6、`__raxSnowGpuMode` ×2，见
  `realhost-source-markers.json`）；引擎 `mounted`、`state: ready`、`lastError: null`、`degraded: false`；`loadError: null`、`lastFault: null`。
- **07:39 这一轮只动了主题包**：状态条与冷文件当时没部署（运行目录现役的状态条是主线的 v887，与主检出的构建逐字节相同），10:44 才按
  下面「状态条与冷文件」一节的做法部署；四态见总 README。
- **如实说**：bounce 时用户的 ZCode 窗口是**隐藏**的（`document.visibilityState: hidden`）。05a 的工作区网关在文档不可见时不校验，场景要等窗口
  可见才建——所以当时主世界读到 `state: loading`、隔离世界读到 `phase: mounting／scene: disabled`、`frames: 0`（部署前的旧实例在同样状态下是
  `suspended`）。
- **窗口可见后的复核（08:51，`realhost-main-live.json`／`realhost-isolated-live.json`／`realhost-frames-5s-later.json`）**：同一个实例
  `098033ee…` 已 `ready`——隔离世界 `phase: running、scene: ready、instances 1、tickers 1、listeners 35、dropped 0`，`pileMode／duneLayers／wave`
  都是 `mesh-glsl`（后两项是 R2 才有的统计），`__raxSnowGpuMode` 开关在；帧数在走（5 秒 165 帧——窗口不在前台时按 30fps 门控），tier 0，
  场景耗时 0.8–1.0 ms（1924×1092 @2x）。主世界 `state: ready`、`lastFault: null`、`loadError: null`、`__zusageGen` 3→3。这一层全程只读，
  没有截用户窗口（会带到聊天内容）。
- **状态条与冷文件（10:44–10:51，用户授权「要」之后）**：08:52 第一次 `deploy_hot --dry-run` 报 `CONFLICT`（`05-theme-catalog.js`、
  `06-instance-dom-and-styles.js` 两个分片各一处同位修改），10:20 重启后复核仍同。根因两条（`deploy-hot-dry-run.json`）：① 组合按任务 id
  叠加，本线排在已合并但仍在册的 hot3 任务之后、主检出任务之前，轮到本线时分片还是 hot3 的旧文本；② 运行目录现役 v887 比本线分叉点
  落后一格合并。用户点头后的做法：主检出快进到 `fork/main ed07ccb9`（含 #1065、#1070）——协议对主检出判 `FORK_MOVED`（分叉点就是
  主干本身，零增量），于是改由本线任务带主干内容：本工作树分支基点临时放回 `74c0e575`（＝运行目录现役字节的那一格），带
  `--depends <主检出任务>` 发布，组合顺序变成 hot3 → 主检出 → 本线，三方移植全部合得上。
- **运行目录（结局 `ACTIVE — 全部回执核对通过`，事务 tx-08f9a7b1…）**：`overlay.js` v887→**v889**（渲染端 VERIFIED：页面里实际加载的
  摘要等于组合，`dfb1551b…`，`__zusageGen` 1→2，动盘后 417ms）；`quota-client.cjs`（热主模块 VERIFIED，`hot-reload.json` 10:44
  `outcome: swapped`）；`zusage.py`（常驻 Python VERIFIED，新 PID 31905／31932，511ms）；`domain-quota-detail.cjs`（清单 PUBLISHED，
  域 quota-detail 第 2 代、同 PID 8498，375ms）。`node scripts/hot_evidence.cjs 9229`：`{gen: 2, version: "v889", digest: "dfb1551b…"}`
  ＝运行目录 `overlay.js` 的 sha256。`--verify` PASS（代次 4）、`--audit` 通过。部署前在本工作树跑了 #1065／#1070 的定向回归
  （Node 494/494、Python 113 OK）、QUICK PASS、R2 冒烟 221/221。
- **插件缓存 1.5.41**：同 4 件经 `--runtime <缓存目录>` 正门同步（备份 `.pre-snowfx52r2-deploy-20261225-104601-*`）；缓存不是活体，
  下次会话启动起用新字节。
- **冷文件**（`install_file` 点名，备份 `.pre-snowfx52r2-cold-20261225-105034-*`，运行目录与缓存各一份）：`inject-main.cjs`（主线
  ed07ccb9 的字节）、`theme-contract.cjs`（本线：主线＋目录字节）——**待完全重启**，没有自行重启。
- **完全重启后的复核（12:25 重启，12:26–12:28 全只读）**：主进程 PID 56626 起于 12:25:10（晚于冷文件落盘 10:50:34，
  `evidence.json` protocol 2），15 个业务域全部 ACTIVE；冷文件字节未变；会话启动的可信同步 `changed: []`、运行目录没有新写入；
  页面 `__zusageGen` 1、版本串 v889、`restartRequired: false`、实例已绑定，`__zusageDigest`＝`dfb1551b…`（运行目录 `overlay.js` 的
  sha256）；console 两次采样计数相同（5 条宿主自身 warning、0 error／exception）；常驻 Python 新 PID 56660／56669；主题新实例
  `ec9a7b5d…` ready、R2 统计在；`--verify` PASS、`--audit` 通过；缓存侧市场引擎 active（PID 56668）。
- **终审修正之后（15:10，`realhost-final-fix.json`，全程只读）**：dev-local 直连本工作树，修正提交 `51323765` 的分片改动已被热更进去——
  主题隔离世界里最大的已编译脚本（2,316,848 字符）含三处修正标记各 1 处（`等待态落地`、`rhoR * wR`、`mv("form.fade0", 6)`），旧兜底值 0 处；
  主世界 `state: ready`、`lastError: null`；`instances 1、tickers 1、listeners 35、canvases 1、dropped 0`。采样时窗口不可见，场景按设计
  `suspended（visibility）`。没有 bounce、没有操作窗口。
- **收尾定性**：运行目录与缓存对 `ed07ccb9` 逐文件比，除 `overlay.js`、`theme-contract.cjs` 是本线未提交的 R2 字节外全部相同
  （缓存的 `plugin.json` 是打包期产物）。本线分支基点已放回 `ed07ccb9`（70 个已跟踪改动＋38 个新文件条目不变）。R2 合并进 main
  之前，主检出任务若再发布带版本行改动的 overlay 会与本线这两行同位冲突——合并后相同字节自动去重。

## 复现

隔离实例的一套脚本在 `<临时目录>/iso/`（`sfx.sh setup|sync|provider|fake|launch-log|stop`、`sfx_theme_store.sh`、`p106.sh`、
`evx.cjs`、`shot.cjs`、`srcprobe.cjs`、只读探针 `evhost.cjs`／`evctx.cjs`）。它们不在仓库里；要点：合成 HOME 必须与真实 HOME 等长（asar
里的加载行等长就地改写）、主题数据根必须是私有权限（`chmod 700`，否则 `theme-store.cjs` 一律 `io_error`）、`__raxSnowPlow` 是只写存取器
（`typeof` 恒为 `"undefined"`，判在不在要看属性描述符的 `set`）。
