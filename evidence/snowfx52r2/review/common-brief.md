# SnowFX 5.2 R2 · 对抗审阅公共简报（三轮共用）

你是独立对抗审阅员。任务：在你负责的范围里**找真实缺陷**（不是复述代码、不是提风格建议），每个缺陷走完
「定位（文件＋调用链）→ 修复 → 加回归测试 → 重跑 → 确认消失」闭环，最后给一份中文报告。

## 现场（全部是事实，直接用，不要重新发现）

- 仓库 worktree：`<仓库>/.worktrees/snowfx52r2`（分支 `feat/snowfx52-r2`，
  基线提交 `ac7c5c1a`；全部改动**未提交**，`git status` 有 60 个改动＋33 个未跟踪文件）。基线检出（只读对照）：
  `<临时目录>/baseline`（detached `ac7c5c1a`，没有 22–31／46–48 这些新分片）。
- 被审对象：SnowTale 主题包 `src/theme-pack/snowtale/`。分片是 ES5 风格（`var`／`function`），按文件名序拼进**同一个**
  IIFE 工厂（共享顶层作用域，硬依赖缺了就是 ReferenceError）。R2 的改动都带注释标记 `SnowFX 5.2 R2`。
  R2 新分片：22 历史重放环、23 统一收尾、24 AUTO 后端、25 二维密度场（犁前雪浪）、26 雪浪网格（改）、27 分层雪岸、
  28 雪檐、29 局部雪崩、30 犁车动力学、31 鼠标扫雪档位、46 雪材质 GLSL（单源＋回退表）、47 Canvas2D 雪堆画法、48 渲染回报契约。
  R2 改过的老分片：10 雪物理（质量账本、relax、place、脚印、铲斗侧漏、雪檐／雪崩推进、gpuDiagnostics、setGpuMode）、
  11 渲染、13 引擎桥（`__raxSnowGpuMode` 调试开关）、14 雪输入、15 雪包、17 CPU 解算器、18 补丁管理器、19 WebGPU runner、
  39 雪显示、41 雪堆网格、42 场景、43 摆件布局。
- 质量账本口径：`error = input − active − pile − balls − snowmen − cornice − escaped − capLoss − retired − cleared`，
  任何路径下 `|error|/input ≤ 1e-12`。`place(x,mass)` 只收能收的、拒收不入 capLoss（余量归调用方）；`giveMass` 把拒收记进 capLoss。
- 材质 GLSL：单源 `RAX_SNOW_MAT` ＋ 回退表 `RAX_SNOW_MAT_FALLBACK`（两表键集必须相同）；钉死的字面量行不能动；
  可执行文本里恰好一个 `sin(`；ES100 文本里不能出现 `fwidth` 这个词。
- 测试装载器：`tests/helpers/theme-pack-load.cjs`（`pack.fragmentSource(name)`、`pack.loadFragments(names, globals)`）；
  场景级夹具：`tests/helpers/snowfx-scene-fixture.cjs`（迷你 Pixi：缺省不暴露 Mesh／Geometry／Shader，41／26 走 Graphics 回退画法）；
  假 GPU：`tests/helpers/snowfx-gpu-fake.cjs`。
- R2 的测试：`tests/theme-snowfx-52r2-*.test.cjs`（19 个）＋ `tests/theme-snowfx-52-*.test.cjs`（5.2 的，被 R2 改过断言的：
  gpu-consumption、gpu-generation、gpu-layout、gpu-mode、gpu-real、lifecycle、mpm-conservation、performance、plow-wave）＋ `tests/theme-snowfx-52r2-terrain-live.test.cjs`、
  `tests/theme-snowfx-52r2-hot-reload.test.cjs`、`tests/theme-snowfx-52r2-gpu-visible.test.cjs`。
- 当前整线状态（刚跑完，机器 14 核）：`node --test tests/theme-*.test.cjs tests/overlay-theme-*.test.cjs tests/ignore-reduced-motion.test.cjs`
  ＝ 1401 测试／1399 过／2 红，两条红都是**基线自带**（`tests/overlay-theme-engine-hotswap.test.cjs:71`「实例替换…」与
  `tests/ignore-reduced-motion.test.cjs:15`「src/ 不含 prefers-reduced-motion」——后者红在 frostrink 的 05a-host-gate.js，不是本任务范围）。
  你交付时这两条之外不得有新红。

## 硬规矩（违反即报告作废）

1. **只写你被授权的文件**（各轮简报里列了「可写」与「只读」）。只读文件里发现的缺陷：写进报告（文件＋调用链＋复现＋建议补丁），不要改。
2. 不提交、不推送、不建 PR、不合并、不 `git stash`、不 `git checkout -- <文件>`、不 `git reset`、不 `git clean`、不还原任何不是你写的改动。
   撤销自己的试错一律用精确编辑（`git checkout --` 会把整个文件的未提交改动抹掉——这个 worktree 里全部成果都未提交）。
3. 不为了变绿而删断言、放宽无依据的容差、跳过用例（`t.skip`／`it.skip`）、隐藏失败、关掉原有功能。改既有断言必须给出物理／契约上的理由，
   并在报告里单列「我改了哪些既有断言、为什么」。
4. **不许跑** `tests/overlay-git-geometry*`、`tests/overlay-quota-geometry*`、`tests/overlay-track-geometry*`（它们会临时改用户正在运行的
   ZCode 窗口视口）。不要跑 `scripts/check_all.py`（主控统一跑）。不要杀不是自己起的进程；不要 `pkill node`。
5. 不碰 `/Applications/ZCode.app`、不碰真实的 `~/Library/Application Support/ZCode`、不连 9229 端口、不操作用户窗口。
6. 不新增 npm／WASM／外部物理引擎依赖；不新增网络请求或远程素材；不改持久化设置的 33 个键。
7. 机器上还有别的会话在工作：不还原、不清理别人的东西；`<临时目录>/` 下不是给你建的目录别动（你可以建 `<临时目录>/<你的代号>/`）。
8. 本机没有 `timeout` 命令；长测试用 `node --test --test-timeout=120000 <文件>`。跑测试前先 `cd` 到 worktree。
9. 文件修改优先用精确补丁（Edit／精确字符串替换），改完 `git diff -- <文件>` 看一眼——模糊匹配写错文本的事故在这个仓库发生过。

## 执行门（启动后的头一段生效）

主控正在同一台机器上跑视觉对照（基线与 R2 同种子同设置，需要安静的机器），证据取自冻结快照 `<临时目录>/snap1`
（与你无关，不要动它）。**在文件 `<临时目录>/review/GO` 出现之前，不要执行任何吃 CPU 的命令**：不跑 `node --test`、不起 Chrome、
不跑预览／性能／取证脚本、不跑 python 测试。读代码、写测试、写修复、`git diff`、`node --check <文件>`、`node -e` 量级的小探针都可以。
第一次需要跑测试时先 `test -f <临时目录>/review/GO`；文件不在就先做下一条的静态工作，过一阵再查——不要空转轮询，也不要提前开跑。

## 每个缺陷的闭环要求

- **先复现**：写出会红的新测试（或对既有测试的精确加强），贴出红的输出。修之前先确认「未变异时是绿的」这条对既有用例成立。
- **修复**：最小、对根因；注释风格跟周围一致（中文、说清为什么）。
- **验证**：新测试转绿；跑你范围内的全部测试文件；贴计数。
- **反证**：把修复临时撤回（用精确编辑）确认新测试重新变红，再把修复放回。报告里写明做过。
- 分级：P0＝质量不守恒／崩溃／热更新后泄漏或叠加／数据竞争；P1＝可见的错误行为、性能预算击穿、契约被破坏；
  P2＝边界与可维护性问题里确有风险的那部分。不确定的不算缺陷，放进「观察」。

## 报告格式（中文，交给主控）

1. 结论一句话（找到几条、修了几条、剩几条待主控处理）。
2. 逐条缺陷：编号、级别、文件:行＋调用链、复现（红的输出）、根因、修复（diff 摘要）、回归测试名、验证输出、反证结果。
3. 只读文件里发现、留给主控的缺陷（同上格式，附建议补丁）。
4. 你改过的既有断言清单（文件:行、原断言、新断言、理由）。没有就写「无」。
5. 最终测试计数（你跑的命令与 `ℹ tests/pass/fail`）。
6. 观察（不算缺陷但值得知道的）。
