# 第 1 轮（物理）· 范围简报

先读 `<临时目录>/review/common-brief.md`（现场、硬规矩、闭环要求、报告格式），这里是这一轮的专属内容。你的代号 `RV-PHY`，
临时目录 `<临时目录>/rv-phy/`（自己建）。

## 审什么（对抗视角：假设作者有错，去找它）

质量与力学的**正确性**，在 `src/theme-pack/snowtale/` 的这些分片里：

- `10-snow-physics.js`：质量账本（含 `cornice` 桶）、`relax`／`smoothGapRidge`（缓冲成对转移、丘区阈值、流出列不按容量钳）、
  `place`／`giveMass`／`takeColumns`／`shiftMass`／`copyZone`、`stamp`（`maxDrop` 上限）、铲斗侧漏（spill → `place` → `retire`）、
  雪檐／雪崩的推进顺序与接管区间、`preRoll`／重置／几何迁移下各桶的结算、`gpuDiagnostics` 的数字是否自洽。
- `28-cornice.js`：起檐条件（`|windX| ≥ 24`、陡肩、檐端）、质量经 `takeColumns` 真实转来、超载／风蚀／尾流断裂、块体落地经 `place`、
  每侧 1–3 段、同时断裂 ≤2、状态机有界（不会卡死在某个状态、不会无限积累数组）。
- `29-avalanche.js`：静/动摩擦阈值、唤醒队列、`expandWindow` 的列数上限（鼠标起的区 ≤ `RAX_AVALANCHE_MOUSE_COLS`）、
  质量只在列间滑移、有限步内结算（settle）、接管区间与下一步 relax 的衔接（被接管的列不重复松弛）。
- `17-mpm-solver.js`、`18-mpm-patches.js`、`22-mpm-history.js`、`23-patch-finalize.js`：P1-02「收尾态滞后」（统一收尾管线）与
  P1-03「历史重放」（真实输入的环形缓冲；重放时不得重触发特效／不得二次入账）是否真的成立——自己去构造场景打它：
  补丁结束时、几何变化时、重放缓冲回绕时、`finalize` 超时／等待／接管（`finalizeTimeouts`／`replayTakeovers`）时，
  账本是否闭合、活动雪量是否与渲染回报一致、是否有质量被吞或重复。
- P1-05：丘顶雪量残差的**测试级**质量追踪是否还能抓到回归——把你在 10 里找到的任何一条泄漏做成变异，确认
  `tests/theme-snowfx-52r2-host-mass.test.cjs`（或你新加的追踪）会红。

**明确不做**：安息角阈值 `(wi+wj)*(0.62+0.16*comp)` 是 5.2 的既定产品参数（改过一版更陡的被 5.2 用例「降雪后轮廓保持」否决，
已回退，留给维护者决定）——不要改它；渲染／着色器／热更新生命周期归另外两轮。

## 可写／只读

- **可写**：`src/theme-pack/snowtale/10-snow-physics.js`、`17-mpm-solver.js`、`18-mpm-patches.js`、`22-mpm-history.js`、
  `23-patch-finalize.js`、`28-cornice.js`、`29-avalanche.js`；`specs/snowtale-scene-v2.md` 的 §15（口径变了才改，同步写）；
  测试：`tests/theme-snowfx-52r2-{avalanche,cornice,host-mass,replay,finalize,density,terrain-live}.test.cjs`
  以及你新建的 `tests/theme-snowfx-52r2-phy-*.test.cjs`。
- **只读**（发现问题写报告）：其余全部文件，尤其 `19-gpu-mpm.js`、`24-mpm-auto-mode.js`、`48-render-report.js`、`42-scene.js`、
  `27-dune-layers.js` 与 5.2 的既有用例。

## 要跑的测试（交付前）

`node --test --test-timeout=120000 tests/theme-snowfx-52r2-*.test.cjs tests/theme-snowfx-52-*.test.cjs tests/theme-snowfx-41-integration.test.cjs tests/theme-state-migration.test.cjs`
——贴最终计数。已知可接受：只有 common-brief 里列的两条基线红（它们不在这组文件里，这组应当全绿）。
