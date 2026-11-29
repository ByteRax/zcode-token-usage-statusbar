# 10 · 性能补丁子系统修复复审（第二轮）

复审基线：只读快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.zBhlFNMiWM/rc`（与活动树同提交基线）。全部测试经 `/tmp/rc-guard/run.py` 看门狗运行（Bash timeout 330000），无失控用例；3 个探针用例与 4 个变异均在快照内完成并已还原（收尾复跑基线 158/158 绿，探针临时文件已删）。本文 file:line 为快照内位置。

## 结论

无 BLOCKER。第一轮 3 MAJOR、6 MINOR、1 测试缺口全部按处方落地（销账见下表），但 **M1 修复引入一个新 MAJOR**（快照漂移把本插件自己的 restore 误判为外部包装，一次「关补丁/关总开关 + 30s 检测拍」即把整个补丁子系统锁死到页面重载），且 **M3 属部分修复**（throttle-only 配置下原缺陷完整存留）。

## 第一轮条款销账表

| 条款 | 结论 | 证据（file:line） |
|---|---|---|
| M1 外部已包装首装叠层（fail-open） | **已修，但引入新 MAJOR R2-A** | 安装硬门 `zuPatchInstallWrapGate`（registry:160-182，安装流程 ③b registry:245-254，每次包装前三路自检：对象标记/函数值标记/定时器原生性，命中即 conflict 不包装并喂 `zuPatchExternal`）；`zuPatchWrapSignals`（patches:229-283，三信号 wrap-store/wrap-replaced/wrap-timer + probe-error）；`zuRcLagfixDetect` 并入（report:894-912）且返回带 `settings`（report:915）。探针/测试：patches 907/932/949/961/974、registry 340；MUT1（去硬门）→ 3 用例红 |
| M2 补偿被自己的包装吞掉 | **已修（主路径）** | `zuPatchTeardownAll` 先 `zuPatchRestoreAll(reason)` 再补偿（patches:1197-1224，注释 L1198-1201）；`zuPatchResumeFullHistory(force)`（patches:928-948，force 跳过 `zuPatchWants` 门，防抖 2s 窗内改排 `ZU_PATCH_RESUME_TIMER` 且在清理行之后重排、不被清掉）。测试 1011；MUT2（补偿提前）→ 红。残留见 MINOR-2 |
| M3 换 store 不重装 | **部分修复** | 脏标记 `ZU_PATCH_STORE_DIRTY`（patches:292-336）+ 门面消费（boot:49-53，签名未变且脏为真强制跑 `zuPatchSync`）；重装走注册表 ⑥ 换代重定位（registry:272-276），测试 1030 断言新 store 被治理、旧包装被撤、读并清语义；MUT3（脏消费失效）→ 红。**残留：sid 探针仅随 switchGuard/backfill 挂载（patches:1274-1289 else 分支 `zuPatchSidProbeRelease`），throttle-only 配置下 `zuPatchRecordSwitch` 永不被调、脏标记无从置位——探针 R2-B 实证该配置下换 store 后旧包装仍挂、新 store 裸奔、appliedState 仍 applied，即第一轮 M3 原缺陷原样存留**。测试 1030 自己注释「sid 探针随 switchGuard/backfill 挂载（生产同链）」并显式开了 switchGuard，把缺口钉进了用例 |
| MINOR 1 budgetFloor 锁存 | 已修 | turn-stats.js:382 同步（廉价）路径 `budgetFloor(0)`；预算仍只在 ≥8ms 排定成功时上报（turn-stats.js:368）。测试 turn-stats 158（「同步路径归零」） |
| MINOR 2 `zuPatchExternal` 形状失配 | 已修 | registry:397-414 兼容 `{since,signals:[{kind,detail}]}` 取 kind 去重列表；registry 测试 240 末段专测该形状 + 空列表=确认无外部 + 非对象 invalid-shape |
| MINOR 3 检测异常 fail-open | 已修 | boot:41 门面 catch → `{since, signals:[{kind:"probe-error"}]}` → 冲突态；patches 测试 1123 断言 deferred/external-conflict + conflict().signals 含 probe-error |
| MINOR 4 hostsVerify 公开旁路 | 已修 | registry:75-84 仅 `window.__zuPatchDevBypass === true` 放行，无旁路静默返回 false 不写表；`ZU_PATCH_VERIFIED_HOSTS` 初始 `{}`（registry:17），全仓唯一写点 registry:78 在旁路门之后。registry 测试 372；MUT4（无视 bypass）→ 红 |
| MINOR 5 adaptive 过期样本 | 已修 | eff 缓存拆 `msAdaptive`/`msOther`（patches:658），缓存内 adaptive 分量消费侧复检 `zuPatchFrameFresh()`（patches:689-694）；测试 1062 |
| MINOR 6 尾随回调语义 | 已修 | `fire()` 代际检查并清 pending/args（patches:740-742）、`cb.apply(deliverThis, …)` 保留宿主 this（patches:747）；`wrapped` 旧闭包直通也保留 this（patches:757）。测试 1086。前半「hidden 状态失真」不在处方内，未修（见 MINOR-4） |
| 测试缺口 M4 getter 抛错外溢 | 已补 | 守卫 try/catch → `zuPatchSelfFault` 放行原方法（patches:902-905）；测试 1108（getter 抛错不外溢、原方法被调、返回结算值） |
| 追加合同 `zuPatchTimerProbeState` | 已实现 | patches:1148-1157 只读 `{installed, lost}` 三态；测试 987 |
| 追加合同 T1 记录形状 | **形式偏差（加性）** | 发送侧实发 `{t,mt,ms,interval,kind,name,loc}`（patches:1012），比冻结接口注释（interfaces:229 `{t,mt,ms,interval,name,loc}`）多 `kind`；消费端显式读 `rec.kind`（05-perf-observe.js:818）。同仓两侧一致、加性字段，属接口文档漂移，见 MINOR-5 |

## BLOCKER

无。

## MAJOR

### R2-A. M1 快照漂移检测把本插件自己的 restore 误判为外部包装 → external-conflict 永久锁死（M1 修复引入）

- 位置：`src/overlay/05-perf-patches.js:202`（`ZU_PATCH_WRAP_ORIGS` WeakMap）、`05-perf-patches.js:253-268`（首见快照 + 漂移判定）。
- 关键原文（patches:256-266）：`if (!snap) { ZU_PATCH_WRAP_ORIGS.set(store, { subscribe: store.subscribe, … }) } else { … if (now2 === snap[meth]) continue; if (now2 === zuPatchOwnWrapOf(store, meth)) continue; out.push({ kind: "wrap-replaced", detail: meth }); }`
- 触发链（生产时序）：门面首帧 detect 时 `ZU_PATCH_STORE_REF` 尚空（同步在其后），装好任一 store 类补丁 ≥30s 后的检测拍才首见 store——**快照记录到的是本插件自己的包装**；随后用户关掉该补丁或总开关（`zuPatchTeardownAll` 还原包装，但不清 `ZU_PATCH_STORE_REF`，patches:1197-1224 无清理行）→ 下一个 30s 检测拍：snapshot(旧代包装) ≠ current(原始引用) 且 `zuPatchOwnWrapOf` 为空（restore 已删注册记录）→ `wrap-replaced` → `zuPatchExternal` 置冲突。此后用户重新开启补丁：`zuPatchSync` 在 `if (ZU_PATCH_EXTERNAL)` 提前 return（patches:1233-1237，**在 store 发现之前**），`ZU_PATCH_STORE_REF` 永不更新 → 之后每个检测拍继续报漂移 → **会话切换也无法自愈**，只有 overlay 重载/新窗口能恢复。设置页同时把冲突显示为「store 方法引用与快照不符」（report:903），归因误导。
- 证据（探针 R2-A，vm 双分片夹具，经看门狗实跑）：装 throttle → sync applied → `wrapSignals()`（快照=包装 v1，无信号）→ 关 throttle → sync 已还原（`store.subscribe === origSub`）→ 再 `wrapSignals()` 返回 `[{"kind":"wrap-replaced","detail":"subscribe"}]`；喂给 `external()` 后重开 throttle → `deferred / external-conflict`；第三次 `wrapSignals()` 仍报漂移（锁死）。对照探针 R2-C：关→开发生在同一检测窗内则无信号（ownWrap 匹配新代包装 v2）——锁存需要一次检测拍恰好落在 restore 之后，而检测拍每 30s 必至。
- 为什么是问题：§E fail-closed 的前提是「不可归属本插件」，而漂移检测把「本插件正常退场」计成外部在场，且无自愈路径；触发动作（关补丁、关总开关）是最高频操作。T1 亦有同向场景：外部 lagfix 在场时首见快照记下外部包装，外部自行卸载后同样永久 `wrap-replaced`（同根因）。
- 建议修法：把本插件产生过的全部包装记入 `WeakSet`（restore 后仍可识别，替代只认在册记录的 `zuPatchOwnWrapOf`）；或快照记录时跳过「当前值是本插件包装」的时刻（延迟到见到非自有值再记）；或 drift 判定加一条「current 为注册表 Marker 记录过的 orig → 视为自有退场，刷新快照不报信号」。

### R2-B. M3 在 throttle-only 配置下未修复（新 store 裸奔、状态仍 applied）

- 位置：`src/overlay/05-perf-patches.js:1274-1289`（sid 探针只在 `zuPatchWants("switchGuard") || zuPatchWants("backfill")` 时 ensure，否则 release）；`05-perf-patches.js:297-299`（脏标记只在 `zuPatchRecordSwitch` 置位，其唯一调用方是 sid MO 回调）。
- 关键原文（patches:1277）：`if (!zuPatchWants("backfill")) zuPatchSidProbeRelease();`
- 证据（探针 R2-B，经门面 `zuRcSyncModules` 实跑）：仅开 throttle → 首帧安装 storeA；换 storeB + pane 换代后 `syncModules()`：sid MO 挂载数 = false、`takeStoreDirty()` = false → 门面按签名未变跳过 → `A wrapped = true`（旧包装死层仍挂）、`B wrapped = false`（新 store 未治理）、appliedState 仍 `applied`。与第一轮 M3 描述的场景逐字一致。
- 为什么是问题：throttle 是合成下限的核心补丁，完全可以单独开启；第一轮 M3 的 MAJOR 定级正基于「换 store 后治理静默丢失」——该风险在 throttle-only 配置下原样存留。修法应把 sid 探针挂载条件扩为「任一 store 类补丁在位」（throttle/bigSession/pace/backfill），或把脏标记置位挪到不依赖 MO 的换代信号上。
- 边界：宿主是否每会话换 store 实例仍是第一轮待验证假设①，本条实际影响面取决于此；但修复的主张覆盖面与处方意图（「sid 一变 store 就可能换代」）不一致。

## MINOR

1. **热重载接管不还原旧代 T1，接管后其被安装硬门判为外部**（patches:1019-1142 T1 不进 `ZU_PATCH_REG`，registry:430-438 boot 只 `prev.restoreAll`）：若「dispose 未跑、直接重注入」路径发生，旧代 T1 包装仍在 window 上且 live，新代硬门（registry:171-176）将其判 `external-wrap-timer` → 全部补丁 deferred。生产链 dispose 先于新注入执行（00 分片首行）会还原 T1，故仅异常路径可触发；方向 fail-closed、归因错误。
2. **stale/dispose 路径的 M2 补偿是 no-op**：`zuPatchTeardownAll("stale"/"dispose")` 会走到 force 补偿（patches:1215-1218），但 `zuPatchResumeStore` 首行 `if (stale() || !st) return;`（patches:912）在 stale 态下直接放弃。对 stale 可辩护（旧代不应再碰宿主），但与 patches:1214 注释「总关/移动模式/代际失效也要执行恢复补偿」不符；热重载接管路径（boot `prev.restoreAll`）本就不在处方内，依旧不补偿——第一轮 M2 证据中提过，本轮未扩大。
3. **T1 记录含 `kind` 超出冻结接口注释形状**（patches:1012 vs interfaces:229）：消费端 `zuPerfTimerRecord` 显式消费 `rec.kind`（05-perf-observe.js:818），加性无害；但「发送侧保持冻结接口形状」的合同口径下应同步补文档或收敛字段。
4. **hidden 状态失真未修**（patches:1292）：无 throttle 依赖也标 `applied`（实际生效点在 throttle wrapper 的 hidden 分支），throttle deferred 时 hidden 状态失真——第一轮 MINOR 6 前半，不在本轮处方内，保留原状。
5. **检测链的残余 fail-closed 面（非缺陷，记录边界）**：`zuPatchTimerNativeFn`/`zuPatchTimerLooksNative`（patches:204-209、registry:151-156）用 `function \w*() { [native code] }` 正则判原生，任何宿主/扩展把 `window.setTimeout` 换成 JS 化包装（bind/箭头/Zone 类）都会触发 `wrap-timer` → 全部补丁 deferred。真机干净环境已确认为原生（任务前提），此为设计内 fail-closed，仅提示排查时先看该信号。

## 测试缺口（变异与探针未覆盖处）

4 个变异全部被杀（证明对应修复有真实覆盖，均在快照内改后还原、收尾复跑 158/158 绿）：

| 变异 | 内容 | 期望变红 | 实际 |
|---|---|---|---|
| MUT1 | `zuPatchInstallWrapGate` 调用改为 `gateHit = ""`（去安装硬门） | registry「安装硬门（M1）」、patches「M1 外部已包装宿主方法」「ownKeys 抛错…安装硬门同判」 | registry 16、patches 41/44 三项红，杀死 |
| MUT2 | 补偿调用提前到 `zuPatchRestoreAll` 之前、原位置 `if (false &&…)`（还原原缺陷序） | patches「M2 总开关关闭：teardown 先还原再补偿」 | patches 30 红，杀死（变异期间误伤了补偿块体，已按原样恢复并验证 M2 用例复绿） |
| MUT3 | 门面 `if (!storeDirty) return;` → `if (true) return;`（脏标记强制重跑失效） | patches「M3 会话切换换 store」 | patches 31 红，杀死 |
| MUT4 | `zuPatchHostsVerify` 的 bypass 门改为恒不拦截 | registry「hostsVerify 旁路门」 | registry 17 红，杀死 |

未被现有测试覆盖（探针证实的行为，无用例锁定）：

- **R2-A 场景**：装 store 补丁 → 30s 检测（快照记录自有包装）→ 关补丁/总开关 → 再检测 → 期望无 store 类信号。现有 patches 932 只测「真外部包装叠加在自有包装上」的漂移（真阳性），没有任何用例走「自有 restore → 检测」路径；快照被自有包装污染的行为反而被 932 的首断言（装好后 wrapSignals 干净）无意中固化。
- **R2-B 场景**：throttle-only 换 store。M3 测试（patches 1030）显式开 switchGuard 并注释「生产同链」，把「sid 探针挂载条件」这一缺口钉进了夹具。

## 待验证假设

1. 宿主是否真的「每会话换 store 实例且 pane 节点不变」（继承第一轮假设①）：R2-B 的实际影响面、M3 修复的价值都取决于此，仍需真机在 patch 开启下切会话对比 store 引用。
2. R2-A 在真机的触发前提是「30s 检测拍落在 restore 之后」——检测节流锚 `zuRcBootConflictAt` 随窗口后台节流可能推迟检测拍（客户端遮挡时限流），极端下会推迟但不消除锁存；未真机复现。
3. 外部 lagfix「卸载后残留快照」分支（R2-A 同根因）需真机装/卸 lagfix 验证冲突能否自行清除。

## 已核对无问题项

- **M1 硬门无误报自身**（重点问题 2）：本插件标记前缀 `__zuPatch_`（registry:19）与 `/^__lagfix/` 不相交；loadOlder 包装的 `__zuPatchPace/__zuPatchPage`（patches:868-869）不匹配；T1 自有包装经 `zuPatchOwnTimerWrap` 排除（patches:211-217，patches 测试 974）；热换后 boot 先还原旧代包装再可能被探测（registry:430-438）；restore 删自己的 marker（registry:349-351），残留 marker 不参与硬门。误报只发生在快照漂移层（R2-A），不在安装硬门。
- **M3 强制重跑成本**（重点问题 3）：每 sid 突变批至多触发一次/帧的额外 sync（门面消费即清）；发现预算有界（6000 步/50 层/60 hook，patches:141-195）；重装确走注册表 ⑥ 换代重定位（registry:272-276，测试 1030 断言旧撤新装）；重跑期间旧包装尾随回调经 gen 直通 + `fire()` 清 pending，无旧参数补发（registry:293-299、patches:740-742，测试 1086）。
- **M2 force 面**（重点问题 4）：force 仅 teardownAll 三路（总关/移动/dispose）；配置单关路径无 force、此时 `zuPatchWants` 已为 false 语义正确（patches:1389-1398）；防抖 2s、退避 600ms×(n+1)、≤6 次、`ZU_PATCH_BLOCKED_STORE` 单槽只补被拦 store 全部保留（patches:911-948，测试 583/1011）。
- **hostsVerify 门**（重点问题 5）：无 bypass 返回 false 不写表；`ZU_PATCH_VERIFIED_HOSTS` 全仓唯一写点在旁路门后（registry:78），初始 `{}`（registry:17），`zuPatchBalancedSet` 只读缓存键（registry:94）。
- **30s 检测节流的自污染面**（重点问题 6）：window 标志/DOM 节点/documentElement 属性/localStorage 探测全部使用 `__lagfix`/`data-lagfix`/`lagfix.settings.v1` 专属命名空间，本插件使用 `__zuPatch`/`data-zu-patch-`/`zusage3.*`，互不相交；`wrapSignals` 对自身 T1 包装与在册 store 包装均有排除；mobile 页提前返回 `mobile-page` 信号与移动模式全撤一致。
- **turn-stats `budgetFloor(0)`**（重点问题 7）：同步路径仅在「廉价 / 间隔已届满 / 无法排定时器」时到达；在途尾随定时器场景下 wait≤0 走 disarm→`run(true)` 合并处理，无「同一窗口两次处理」；`budgetFloor(0)` 只影响 throttle patch 的 `zuPatchEffMs` 合成（patches:685-694），不动 turn-stats 自身尾随定时器，无提前直发/闪烁路径；arm 失败回退同步路径无 pending 残留（turn-stats.js:371）。测试 turn-stats 157/158。
- **逐条销账的其余实现细节**：`zuPatchExternal` 双形状 + invalid-shape（registry:397-425）；门面 catch probe-error（boot:41）；eff 缓存拆分消费侧复检（patches:688-694）；`settings` 字段只读携带、解析失败置 null（report:883-891）；`zuPatchTimerProbeState` 只读无副作用（patches:1148-1157）；dispose 链先撤本代补丁再走上一环、`ZU_PATCH_WRAP_ORIGS` 为 WeakMap 不挂 store 生命周期。
- **回归面**：收尾复跑 registry 15 + patches 38 + resmon-report + turn-stats 双文件共 158 用例全绿；`node --check` 四个被审文件通过；快照与活动树无残留变异（探针文件已删）。
