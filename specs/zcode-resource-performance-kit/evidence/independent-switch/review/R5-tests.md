# R5 测试审查笔记（资源中心独立总开关）

仓库：<home>/Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center
产物：overlay.js（切片拼装）；变异必须打在产物上（readOverlayPart/sliceOverlay 都读产物，已核实 helpers/overlay-extract.cjs OVERLAY_PATH）。

## 分片归属（改动函数 → 分片）
- zuRcMasterOn / zuRcWantsSamples / 门面 master / zuRcTick → 05-resmon-zz-boot.js
- zuRcTopSync/Run/Status/Wants → 05-resmon-topbar.js
- zuRcTipMasterOn → 05-resmon-tooltip.js
- zuRcSetMaster / zuRcSetMasterApply / zuRcSetCfgSafe 兜底 → 05-resmon-settings.js
- enabled 迁移表达式 / default cfg / delete out.location → 05-resmon-registry.js（+00 基座）
- sysmonFaceHtml → 00 分片；syncSysmonChip / sysmonInterested → 11-instance-toolbar-chips.js
- perf-observe mainOn → 05-perf-observe.js；perf-patches master → 05-perf-patches.js（boot 段）

## 测试装配事实（决定替身是否假绿）
- lifecycle：整份 overlay.js 进 VM（真实全链，含真实 zuRcMasterOn/门面/迁移）。
- perf-patches：makeEnv 默认不载 zz-boot → zuRcMasterOn 用 `env.cfg.enabled===true` 替身；仅 bootParts:['05-resmon-zz-boot.js'] 的用例（1984/2011/2026/2043 等）装载真身（function 声明覆盖替身属性）。
- perf-observe：不载 zz-boot，替身 `sandbox.__rcMaster !== false`；锁 05-perf-observe.js 的 mainOn 调用点。
- topbar：不载 zz-boot，替身 `sandbox.zuRcMasterOn=…cfg.enabled…`（harness 395 行）；锁 topbar 调用点。
- tooltip：`ctx.master={on}` + `zuRcMasterOn:()=>master.on` 替身；锁 tooltip 切片调用链（真 zuRcTipMasterOn 在切片内）。
- hooks：全读产物切片；interest/chip/faceHtml 用例用 zuRcMounted/zuRcMasterOn 替身锁调用点；「挂载态对账已删除」用正则读产物分片（真静态锁）。
- registry：真实 05-resmon-registry + barOrderHelpers（含真实 00 normalizeSysmonCfg 基座）→ 迁移语义是真锁。

## A. 假绿风险
1. hooks 151 行 `assert.equal(rcOpen.metrics.indexOf('mem'), -1 && rcOpen.metrics.indexOf('disk'), -1, …)`：`-1` 为真值，`&&` 返回右操作数 → 实际只断言了 disk；mem 泄漏进采样列表不红。registry 218 行有单独 mem 断言兜底。严重度：低（弱断言/书写错误）。
2. topbar harness 替身 zuRcMasterOn：该文件全部「总开关只看 cfg.enabled」类用例的实现体是替身；本体语义零覆盖，依赖 perf-patches(zz-boot)+lifecycle 兜底。中。
3. perf-observe 替身 `__rcMaster !== false` 比产品 `=== true` 宽（undefined→开）；只可用于调用点测试。低。
4. perf-patches 无 bootParts 的 env（如 M2「总开关关闭」~1077 行）走替身：变异产品 zuRcMasterOn 在这些用例不红；注释「被真的遮住」仅对载了 zz-boot 的 env 成立。中（易误读覆盖面）。
5. tooltip / hooks-interest 的 master 替身同属调用点锁。低。
6. settings「真实联动」手工 `enabled = true` 覆写（注释自认默认关）：默认语义反转时该用例不红，靠 registry「默认配置」兜底。低。
7. 未发现其它恒真断言。

## B. 变异清单（29 条；M09/M15/M19/M20/M24 预计杀不死）
（详见最终回报；全部原文已 grep -c -F == 1 核对）

杀链速记：
- M01/M02/M03 → perf-patches zz-boot enabled 翻转用例（~1994 行）+ lifecycle master(0)/(1) 观测链用例。
- M04/M05/M06/M07/M08 → tests/overlay-resmon-registry.test.cjs「总开关 enabled…」「默认配置…」「归一化…」。
- M10/M11/M12/M13 → tests/overlay-resmon-settings.test.cjs「总开关：经 zuRcSetCfg 写…」「总开关写入被拒时…」。
- M14 → lifecycle master(1) arm rAF 断言。
- M16/M17/M18/M28 → tests/overlay-resmon-hooks.test.cjs（faceHtml 基线、chip gitMount 计数+正则、interest case2、对账删除正则）。
- M21/M22/M23 → tests/overlay-resmon-topbar.test.cjs「总开关只看 cfg.enabled」「G1 挂载后关总开关」。
- M25 → tests/overlay-resmon-tooltip.test.cjs master.on=false 用例。
- M26 → tests/overlay-perf-observe.test.cjs __rcMaster=false 用例。
- M27 → perf-patches zz-boot enabled=false 用例。
- M29 → settings「change 简单开关…（没有展示位置）」+ `!html.includes('zu-rc-loc')`。

## C. 补测建议
1. lifecycle：断言 `__zusageRc.master(1) === true`、`master(0) === false`（M15）。
2. perf-patches(zz-boot) 或 lifecycle：真实 zuRcWantsSamples——enabled=false（show.sysmon=1）→ false；enabled=true 且顶栏 want → true（M19/M20）。
3. topbar：挂载后置 cfg.enabled=false、不调 sync 直接 wants() → want===false（M24）。
4. settings 注册表缺席兜底：`zuRcSetCfgSafe().enabled === false`（M09）。
5. lifecycle 全新用户默认态：无 localStorage → 顶栏不挂、观测不启、sysmon-sub want=false（默认关端到端）。
