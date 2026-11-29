# 03 · 性能补丁子系统（zuPatch：注册表 + 13 补丁 + T1）独立审查

审查基线：只读快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.nnoXkXXgee/rc`（与活动树同提交基线）。全部测试经 `/tmp/rc-guard/run.py` 看门狗运行，无失控用例。对象：`src/overlay/05-perf-patch-registry.js`（398 行）、`src/overlay/05-perf-patches.js`（1321 行）、`src/overlay/05-resmon-registry.js`（补丁配置键）、`turn-stats.js`（预算钩子）、三个测试文件；依据 `specs/perf-patches.md`、`plans/03-lagfix-integration.md`、`phase0/01/06`。上游参考 `_ref/zcode-lagfix` 未运行任何脚本，仅按 plans/03 的功能映射表对照（本文 file:line 均为快照内位置）。

## 结论

无 BLOCKER：默认安全面成立（13 键＋T1 全默认关、balanced 空集、实验结构性排除、总开关/移动/stale 全撤、验证门唯一旁路是 DevBypass）。但有 3 个 MAJOR：外部已包装宿主方法时首装直接叠层（fail-open）、总开关关闭路径的 bigSession 补偿被仍在位的包装吞掉、会话切换换 store 后补丁不重装且状态仍显示 applied。

## BLOCKER

无。

## MAJOR

### M1. 外部 lagfix 已包装宿主方法时，首次安装直接叠层（fail-open，违反 §A/§E fail-closed）

- 位置：`src/overlay/05-perf-patch-registry.js:180-191`（注释自认「首次安装（无 marker 无旧记录）不在此判，外部占用由 zuPatchExternal 信号在同步层拦截」）；`src/overlay/05-resmon-report.js:821-875`（`zuRcLagfixDetect` 只探测 window 标志/DOM 节点/DOM 属性/localStorage `lagfix.settings.v1`，**未实现 specs/perf-patches.md §E 明列的「方法包装指纹」信号**：store `subscribe/loadAllOlder/loadOlder`、`window.setTimeout/setInterval` 已被非本插件包装）。
- 为什么是问题：上游 lagfix「关 observe 只留 patch 行为」时（上游 throttleOn 等 patch 默认 true），`__lagfixObs` 等标志可能缺席、localStorage 可能清掉，检测返回 null → 我们的 throttle/pace/backfill 直接包装在外部包装之上，形成双合并链（延迟叠加、尾随语义互相干扰），正是 §A 第 2 步与 P14 验收声称要防的「外部已包装 fail-closed、不叠加」。
- 证据（探针 /tmp/rc-probes/probe1.test.cjs，经看门狗跑）：预先 `store.subscribe = external` 且无任何可检测信号，`cfg.patches.throttle=true` 后 sync → `throttle.appliedState === 'applied'`（期望 conflict）。
- 修法：在 `zuPatchInstall` 首装分支增加包装指纹判定（如 `cur.toString()` 含本模块不认识的闭包特征不可靠，更稳妥的是要求同步层把「方法当前引用与发现时快照不一致」作为信号喂 `zuPatchExternal`），或在 `zuPatchFindRawStore` 发现 store 时快照原始引用、安装前比对。

### M2. 总开关关/移动模式/dispose 路径：bigSession 补偿被仍在位的包装吞掉

- 位置：`src/overlay/05-perf-patches.js:1065-1072`（`zuPatchTeardownAll` 先调 `zuPatchResumeFullHistory()` 再 `zuPatchRestoreAll(reason)`）；`src/overlay/05-perf-patches.js:797-812`（`zuPatchResumeStore` 调 `st.loadAllOlder()`）。
- 为什么是问题：resume 执行时 `ZU_PATCH_GEN` 尚未推进、包装还挂在 `loadAllOlder` 上、`cfg.patches.bigSession` 仍为 true（总开关 ≠ 补丁配置）→ 恢复补拉被自己的包装再次拦截，返回假 `not-enough-queries` 并把 `ZU_PATCH_BLOCKED_STORE` 又写回去；同步路径（距上次拦截 >2s，即常见情形）执行完后没有任何再补时机（后续 `zuPatchRestoreAll` 只拆包装）。结果：用户关掉资源中心总开关后，曾被拦的会话目录永久不完整，违反 §B bigSession「关闭后对真被拦的 store 2s 防抖补偿」契约。对照：配置单关路径（`05-perf-patches.js:1253-1261`）顺序正确（先 `zuPatchRestore` 后补偿）且有测试覆盖（overlay-perf-patches.test.cjs:580）。
- 证据（探针）：bigSession 开、拦截一次、推进 3s 越过 inflight 窗、`state.show.sysmon=0` 后 sync → `store.loadAllCalls.length === 0`（期望 ≥1）。热重载接管路径（registry boot 只调 `prev.restoreAll`，非 teardownAll）同样不触发补偿。
- 修法：`zuPatchTeardownAll` 里把 `zuPatchResumeFullHistory()` 挪到 `zuPatchRestoreAll(reason)` 之后（与配置单关路径同序）。

### M3. 会话切换/store 换代后补丁不重装，状态仍 applied（新 store 裸奔）

- 位置：`src/overlay/05-resmon-zz-boot.js:35-51`——`zuPatchSync` 的唯一调用点被签名门控（`sig` 只含 master/observe/collectSec/thresholds/observations/protectionMode/patches/throttleMs/conflict，会话切换不改变任何一个）；`src/overlay/05-perf-patches.js:224-235`——sid MutationObserver 回调只调 `zuPatchRecordSwitch`（作废下限缓存），不触发 sync；`src/overlay/05-perf-patches.js:160-195`——store 缓存键含 `data-session-generation`，说明作者预期换会话会换 store 实例，但缓存只在下一次 sync（或门面 findRawStore 调用）时重查。
- 为什么是问题：换会话换 store 后，throttle 仍包着旧 store 的 subscribe（死层），新 store 完全未治理，而 `appliedState` 仍是 applied——期望与实际分离的契约被静默破坏。与 §A「宿主替换原引用（React 重订阅、store 换代）→ 复用既有桥重绑点/心跳做事件驱动 verify」不符：代码里找不到任何桥重绑点 → sync 的钩子。被拦补偿（M2）也因此跨代丢失。
- 边界：registry 的 install 步骤⑥（`05-perf-patch-registry.js:209-217`）在 sync 真被触发时能正确换代重定位——缺的只是触发器。store 是否每会话换代属宿主行为，未实证（见「待验证假设」①）。
- 修法：在 `zuPatchRecordSwitch`（或 sid MO 回调）里置一个「需重查 store」的脏标记，由下一帧 `zuRcOnFrame → zuRcSyncModules` 消费（不新增定时器，符合 §A「不新增定时器」），或把 store 换代并入 sync 签名。

## MINOR

1. **budgetFloor 锁存不回收**（`turn-stats.js:368`、`src/overlay/05-perf-patches.js:102-107`）：turn-stats 只在昂贵合并（lastCost≥8ms）排定尾部定时器时上报 `budgetFloor(wait)`（≤1000ms），廉价路径不再调用；`ZU_PATCH_BUDGET_MS` 保持最后一次昂贵值直至 teardown/dispose。此后即使会话变廉价（自有订阅走同步路径），宿主通知仍被抬到旧预算窗。「昂贵起步→廉价后续」的会话宿主通知持续多等最多 1s。建议：turn-stats 在同步路径调 `budgetFloor(0)` 归零，或 effMs 对预算项加 1s 衰减。
2. **`zuPatchExternal` 消费形状失配**（`src/overlay/05-perf-patches.js` 注册表 `zuPatchExternal` L332-354 vs `05-resmon-report.js:871-875` 返回 `{since, signals:[{kind,detail}]}`）：`zuPatchExternal` 按「键值真值图」遍历，冲突信号列表变成字符串 `["since","signals"]`，`__zusageRc.conflict()` 诊断句柄里的信号种类失真。冲突判定结果本身正确（非 null 即冲突）；设置页 UI 直接用 `zuRcLagfixDetect()`，不受影响。建议 `zuPatchExternal` 兼容 `{signals:[{kind}]}` 形状取 kind 列表。
3. **检测异常 fail-open**（`05-resmon-zz-boot.js:39-41`）：`zuRcLagfixDetect()` 抛错被捕获后 `signals=null` → `zuPatchExternal(null)` 按「确认无外部」清冲突，违反 §E「检测异常按存在处理」。缓解：detect 内部每个探针自带 try/catch 且抛错产出 `probe-error` 信号，外层 catch 实际很难触发。
4. **验证门第二旁路公开在 window**（`05-perf-patch-registry.js:71-81,374`）：`zuPatchHostsVerify` 挂在 `window.__zuPatchRegistry.hostsVerify`，页面任意脚本可登记「已验证宿主」绕过 `ZU_PATCH_VERIFIED_HOSTS`/DevBypass 双门。文件注释自称集成接缝、两条路等效，属有意设计，但与「只有 `__zuPatchDevBypass === true` 才放行」的任务前提冲突；建议移到非 window 通道（如 `__zusageRc` 的 gen 校验句柄内）。
5. **adaptive 下限两次 sync 之间用过期样本**（`05-perf-patches.js:558-579`）：`zuPatchAdaptiveFloor` 不查 `sampledAt` 新鲜度，`ZU_PATCH_FRAME_STALE_MS` 只在 sync 的 `zuPatchFrameFresh` 使用；观测停更后到下一拍 sync 之间仍按旧 P95 抬 200/300ms。窗口受 sync 拍间隔限制，影响有界。
6. **`hidden` 状态语义**（`05-perf-patches.js:1156`）：无 throttle 依赖也标 applied，但实际生效点只在 throttle wrapper 的 hidden 分支——throttle deferred 时 hidden 状态失真。另：throttle restore 后已排的尾随定时器仍会再 fire 一次旧参数（旧闭包 `fire()` 无 gen 检查；restore 后订阅已直通，产生一次滞后重复通知，listener 重读状态则无正确性影响）。

## 测试缺口（变异未被杀死）

| 变异 | 内容 | 期望变红 | 实际 |
|---|---|---|---|
| M4 | 删除 `zuPatchMakeLoadAllGuard` 的 try/catch（`05-perf-patches.js:767-789`，异常可外溢到宿主 `loadAllOlder` 调用栈） | 「window 不可读 fail-closed」用例（test 540）或任一 bigSession 用例 | **23/23 全绿——测试缺口**：现有用例只覆盖形状异常（`rows.window=null` 按拦截处理），没有任何用例让守卫内部抛错来验证「异常不外溢、放行原方法」。建议加一个 `state` getter 抛错的 store 用例 |
| — | `zuPatchTeardownAll` 的 master-off/移动/dispose 路径补偿（M2 场景） | 无既有用例（探针证实为 0 次） | 既有测试只覆盖配置单关路径（test 580） |

其余变异全部被杀（证明对应防线有真实覆盖）：

- M1 `zuPatchBalancedSet` 去掉 bigSession 排除 → registry 测试「zuPatchBalancedSet：…bigSession 恒 false」红。
- M2 `zuPatchHostVerified` 恒真（去验证门）→ registry 测试 3「宿主验证门」+ 测试 13 红。
- M3 `zuPatchRestore` 忽略 `hadOwn`（还原成原型查找而非原引用）→ registry 测试 8/10/11/12/14/15 六项红（restore、generation 直通、restoreAll、外部冲突、dispose、热重载全链条依赖精确还原）。
- M5 `zuPatchSync` 总开关门失效 → patches 测试 2「主开关关 / 移动模式：请求了补丁也全撤」红。（第一次用 perl 多行变异造成语法错误致 23 项全红，判为无效变异，已改单行 `if (false && !master)` 重做；快照变异后均已恢复，`diff` IDENTICAL。）

## 待验证假设

1. 宿主是否「每会话换 store 实例且 pane 节点不变」——M3 的实际影响面取决于此；`data-session-generation` 缓存键的存在暗示作者预期会换。若 store 跨会话复用则 M3 降级为潜在风险。需真机在 patch 开启下切会话观察 `subscribe` 包装目标（可用 `__zusageRc.patches()` + store 引用对比）。
2. 上游 lagfix v0.4.5 在「observe 关、patch 开」时是否真的不残留任何 §E 可检测信号（M1 的触发前提）。按 plans/03 的上游描述 patch 默认开且可与 observe 独立，倾向成立，未在参考仓库运行验证。
3. `fire()` 以 `cb.apply(null, args)` 交付（丢弃宿主调用 `this`）：宿主 store 通知是否依赖 `this` 未验证（现代 store→listener 一般不依赖；如依赖，尾随路径形状与直接路径不一致）。

## 已核对无问题项

**默认安全**：13 键全默认 false（`05-resmon-registry.js:42-43,107,179`）；`observations.timer` 默认关；observe 模式归一化恒全关（L184）；balanced 双保险排除实验与 bigSession（registry `zuPatchBalancedSet` L88-100 + resmon L247，且 UI 禁用带说明 `05-resmon-settings.js:581-587,1112`）；`ZU_PATCH_VERIFIED_HOSTS` 初始空（L17）；主开关关/移动模式/stale 三路全撤（`05-perf-patches.js:1091-1096`）；冲突态拦装（registry `zuPatchInstall` 开头 `ZU_PATCH_EXTERNAL` → deferred）。

**逐补丁核对（改了什么 / 还原 / 失效条件）**：throttle＝包 store.subscribe 一参（WeakMap 按 store 存窗、单尾随定时器必达、listener 异常兜住每页一记、`__zuOwnListener` 直通、selector/未知签名直通、运行时关即恢复直发）｜restore 写回 orig/delete；adaptive＝纯状态（throttle+帧新鲜度依赖，失依 deferred）｜无目标可还原；switchGuard＝sid MO＋10s 冷静期（draft/空 sid 不计、A→B→A 丢弃、150ms 去重）｜MO disconnect；hidden＝throttle 内 1s 尾随＋回前台补发｜监听按需挂撤；bigSession＝包 loadAllOlder（≥800 行、share 四选择器+15s 意图位、`not-enough-queries` 已结算形状、window 异常按 0 行 fail-closed、关后 2s 防抖补偿+600ms×(n+1) 退避 ≤6 次、只补被拦 store）｜restore 写回+补偿；mask＝capture scroll+根属性+常量 style（180ms deadline 单定时器自重排，只覆盖 mask-image）｜撤监听/定时器/属性；paneSwitch＝aria+class 双信号 150ms 去重+420ms 保护｜MO/guard 定时器/属性全撤；paneHold＝aria-hidden==="false" 才加保护（缺失按不知道）｜纯状态；refocus＝blur 前置防首载误判、120ms 合并补发、700/400ms 窗、再次 hidden 自然失效｜监听/定时器/UNTIL 清零；pace＝包 loadOlder（>3000 行+滚动 ≤2s+600ms 间隔；首调+挂载 5s 豁免且 `callsSeen` 无条件自增防永久化；skip 返已结算 Promise 不计数不消耗 backfill 页）｜restore 后 gen 直通；cv＝根属性+常量 style 只选 turn 内部行、排除生成中｜属性删除；quiet＝状态项（依赖 throttle+paneHold，即时项不进缓存，面板一关当拍回落）｜无目标；backfill＝共享 pace 层（无参+30s 内+≤3000 → orig(120)；显式参含 undefined 直通不计数；pace 先判）｜随 pace 层卸载；T1＝包 window.setTimeout/setInterval 仅 handler（非函数直通、三参起透传、返回原 id、finally 记录再原样抛、≥50ms 才解析、结构化栈跳自帧、`__zuOwnTask`+栈自检+原始函数三层去重、frozen 写一半回滚、失配丢样本标 lost、关/总关/自禁用/dispose 四路清理一致）｜probe 卸载写回 hadOwn 语义。全部失效条件：总开关、移动模式、stale、外部冲突、宿主换代 gen 直通、自禁用（8 次阈值，只置运行态不改持久配置）。

**registry 纪律**：安装顺序冲突→单层→外来包装→identityCheck→验证门→写回复核→marker 复核，任一步失败回滚不留半包装（frozen/sealed 用例覆盖）；restore 只认自有 wrapped、hostReplaced 保留宿主新实现、marker 只清自己的；每代 `ZU_PATCH_GEN` 推进使旧闭包直通；热重载 boot 探测旧门面 `restoreAll("hot-reload")` 后接管；dispose 撤锚可重 boot。**生命周期**：内部定时器全走装载时捕获的原始 setTimeout/clearTimeout（不进 T1）；MO/文档监听/style/根属性/bgFlushers/EFF_CACHE/预算值在 teardownAll 与 dispose 全清；`__zusageDispose` 链先撤本代补丁再走上一环。**turn-stats 钩子**：`update.__zuOwnListener`/`flush.__zuOwnTask` 标记齐备，budgetFloor 仅在 ≥8ms 排定成功时上报、补丁关闭时 `zuPatchEffMs` 里预算项仍会参与——但 throttle 包装整体不存在，逐字不变成立。**配置链**：`zuRcSetCfg` 深合并已知键、阈值配对校验失败不写入、逐项改动进 custom 存快照；归一化后 patches 逐键 bool(pa[k], false) 不强开。**测试**：三文件 49 用例经看门狗全绿（registry 15、patches 23、resmon 11+），夹具为双分片同闭包 VM+假时钟，断言未对 DOM 回链对象用 deep-equal。
