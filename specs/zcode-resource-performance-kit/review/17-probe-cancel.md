# 17 · Windows 外部探针手动取消 —— 对抗式审查报告

审查对象：`inject-main.cjs`（在途表 / `resmonProbeCancel` / 同窗在途拒绝 / 超时回执）+ `src/overlay/05-resmon-settings.js`（忙态 / 取消按钮 / 兜底 35s / 1.5s 取消兜底）+ 两份测试。
工作方式：只在只读快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.Qb82n3qCwM/rc` 内跑测试与变异；活动工作树未改。先读了 specs/resource-center-interfaces.md §C 两行 + 「探针的渲染端口径」段与 plans/03 第 96 行再对实现。

**结论：0 BLOCKER / 0 MAJOR / 4 MINOR / 5 建议。** 竞态怀疑逐条用可复现用例证伪或证实，主链（取消应答、探针应答、双兜底、换代、连续探测）全部单次结算、无卡死、无定时器泄漏。

---

## MINOR

### M-1 取消回执的忙态守卫承重，但既有测试没锁到（测试缺口，非代码缺陷）
- 现象：`zuRcSetProbeCancel` 回执里的 `|| !zuRcSetProbeBusy` 守卫（05-resmon-settings.js:1524）在一个**可达**交错下是唯一防线：连点两次取消 → c1 错误应答先到（复位 `zuRcSetProbeCancelAsked`）→ 探针按真实结果结算（忙态解除、seq 未前进）→ c2 的 `cancelled:true` 应答迟到。删掉该守卫会把真实结果覆盖成「已取消」。
- 证据：变异 MU5（只删忙态检查）跑全套 135 用例**全绿存活**；审查用例 P6（快照 tests/zz-review-p6.test.cjs）对现行代码绿、对 MU5 红。「取消与结果赛跑」等既有用例里迟到应答到达时文案本来就是「已取消」或序号已前进，掩盖了该守卫。
- 修法：把 P6 场景（c1 错误 → 真实结果 → c2 迟到 ok）补进 tests/overlay-resmon-settings.test.cjs。

### M-2 主进程 32s 超时回执在渲染端显示为「探测失败：probe timed out」，与兜底「探测超时」措辞分裂
- 现象：UI 固定 `timeoutMs=1000`，主进程预算 32s（inject-main.cjs:1916）早于渲染端 35s 兜底到期，回执 `error:"probe timed out"` 落进 05-resmon-settings.js:1506 的通用分支。只有 IPC 被**真卡顿的消息泵**拖延 >3s（恰是探针要抓的场景）才显示渲染端自己的「探测超时」。同一根因两种文案。
- 修法：渲染端给 `res.error === "probe timed out"` 加一个分支显示「探测超时」。

### M-3 频控时间戳盖在「被拒/被频控」的尝试上：取消后 1 秒内重跑被拒
- 现象：`resmonProbeLastAt.set`（inject-main.cjs:1907）先于在途检查（1917）。探针在途时点运行（≥1s 后）→ 拒绝并**再盖一次戳**；探针结算后立即重跑要再等满 1s。取消也一样：取消后立刻重跑（不越 1s）回 `probe rate limited`（审查用例 X1b 证实）。测试注释表明是有意的，但对「取消卡住的重试」多 1 秒惩罚。
- 修法（可选）：只在真正 spawn 前盖戳，或拒绝路径不盖戳；保持现状也应把该语义写进 §C 频控描述。

### M-4 `error.killed → "probe timed out"` 会把外部杀死误报为超时
- 现象：inject-main.cjs:1930。本插件的 `kill()` 走 `finish` 先结算、迟到回调被 `done` 挡住，不会误报；但用户在任务管理器杀掉 powershell.exe 时 error.killed 同样为 true，显示「探测超时」。措辞失真，无功能影响。
- 修法（可选）：结合 `error.signal === "SIGTERM"` 且子进程退出时间接近 budget 判定，或文案改「探针进程终止」。

## 建议

### S-1 取消成功不代表子进程已死
`resmonProbeCancel`（inject-main.cjs:1939-1945）kill 抛错被吞、返回 false 也照样回 `{ok:true,cancelled:true}`（审查用例 X2 证实结算不炸）。child 最坏存活到 execFile budget（32s）或 12×timeoutMs 自行跑完，迟到回调被 `done` 丢弃，无泄漏；可接受，但 §C「杀子进程」宜补一句「杀失败不回滚取消结论」。

### S-2 35s 兜底与 UI 硬编码 timeoutMs=1000 隐式耦合
`ZU_RC_SET_PROBE_FALLBACK_MS=35000` 的安全余量来自 `min(60s, 12×1000+20s)=32s`。若日后 UI 提供 2000ms 档，预算变 44s > 35s，渲染端会先到兜底并按 supersede 丢掉真卡顿读数——正是这次要防的事。建议兜底由实际请求参数推导。

### S-3 冗余防线建议加注释，防未来「顺手简化」
MU1（删 cancel 里的 `resmonProbeInflight.delete`）与 MU8（删 finish 的 `cur.finish === finish` 身份守卫）均存活：在「同窗至多一项」前提下二者当前不可达（结算即删由 finish 兜住；被取代的项不可能存在）。保留属 defense-in-depth，但建议注释说明哪层是主防线，避免后人删错层。

### S-4 `zuRcSetProbeText` 跨面板关闭/重开保留上次文案
真机 overlay（同代际）里面板关了、探测后结算，重开面板会显示上一轮结果或「探测超时」，无时间戳。隐私面已核：文本最长 80 字符的 error.message 切片（"Command failed: powershell.exe -NoProfile …$sig='[DllImp…"），80 字符内无路径/URL/窗口内容；重渲染走 `zuRcSetEsc`。建议重开时附「上次」字样或清空。

### S-5 「探测进行中」忙态再点会把状态行从「正在取消…」改写成「探测进行中」
05-resmon-settings.js:1481 忙态分支直接 `zuRcSetProbeStat`。纯文案抖动，无状态影响；可改为不动状态行。

---

## 已排除的怀疑方向（附依据）

1. **状态卡死忙态**：所有结算路径（探针回执、取消三种应答、1.5s/35s 双兜底、抛错）都汇入 `zuRcSetProbeFinish`，两定时器同清、busy/cancelAsked 同复位。桥消失时取消走本地结算（05:1518，既有用例覆盖）。X3/X4/X5 证实双取消、换代后再探测、取消未生效后正常结算均不残留未清定时器。
2. **「已取消」被迟到结果覆盖 / 同一回执结算两次**：supersede 前进序号（MU4 变异 4 红）+ cancelAsked 赛跑分支（MU7 变异 2 红）+ finish 首到守卫；X1 证实取消→新探针后旧子进程迟到回调不干扰新在途项。
3. **主进程在途表残留**：同步回调替身（`if (!done)` 不留残项）、窗口销毁（条目存活 ≤32s，被 budget/子进程自终回收；窗 id 不复用，无碰撞）、execFile 同步抛错（catch→finish，不 set）。取消后 `finish` 自身按身份删表，与 cancel 的前置删除互为冗余（MU1 存活反证）。
4. **入参绕过按窗隔离**：`resmonProbeCancel` 只取 `wc.id`，不看任何载荷（2003 行注释+隔离用例：窗 2 取消不到窗 1、kill 计数为 0、探针照常完成）。
5. **信任门**：`resmon-probe-cancel` 在 `handleResmonRequest` 的同款可信来源门（1949）之后，不可信来源不应答（既有用例锁定）。
6. **冷文件 × 旧渲染端回归**：旧 overlay 不发 cancel，行为不变；新主进程的 `probe already running` 拒绝在旧渲染端走通用失败文案（且按 §C 该并发本就该禁）；旧渲染端 8s 兜底早于 32s 预算丢结果是**本次改动前已存在**的问题，新渲染端 35s 修复之。
7. **新渲染端 × 旧主进程**：cancel 回 `unknown resmon action` → 「取消未生效」保持忙态，等探针自结算或 35s 兜底，不卡死。
8. **`zuRcSetProbeRoot` 活面板查找**：面板重渲染后旧 `el` 游离时以 `document.querySelector(".zu-rc [data-zu-rc-probestat]")` 为准；无活面板/非探针 Tab 时退回 `el.closest` 写入游离节点（无害），文案仍存模块变量供重开显示。多面板并存时 querySelector 取文档序第一个——当前单面板（桌面/移动均为单实例），纯理论边界。
9. **整体重建渲染模式冲突**：忙态是模块级变量，重建 HTML 按 `zuRcSetProbeBusy` 派生按钮态与文案（既有用例正则锁定 busy/idle 两态），直接 DOM 改写只活到下一次重建，二者一致。
10. **`L()` 中英成对**：新增 9 处 L(zh,en) 全部成对；「已取消」在主进程未应答时按规格改显「已请求取消（主进程未应答）」（1.5s 兜底分支），文案如实。
11. **规格一致性**：§C 两行的动作名、回执形状（`{ok,cancelled:true}` / `{ok:false,error:"no probe in flight"}`）、错误码字符串（`windows-only`/`probe already running`/`cancelled`/`probe timed out`）、按窗 1s 频控、总预算公式、35s≥32s、「三种结为已取消 / 1.5s 未应答 / 其它错误保持忙态」逐条对上；plans/03「手动、有超时/取消、无注入/不读窗口内容」满足（PowerShell 只 SendMessageTimeout WM_NULL，不注入不读内容）。
12. **测试质量**：无恒真断言；`mkctx` 每次 `vm.runInNewContext` 新建 → 模块级忙态/序号/文案在用例间真隔离（审查时已用独立沙箱复核）；`execFile` 替身本轮改为透传句柄，取消用例的 kill 断言真实有效。

## 变异清单（红=被既有测试捕获，绿=存活）

| # | 变异 | 文件 | 结果 |
|---|---|---|---|
| MU1 | 删 `resmonProbeCancel` 的在途表删除 | inject-main.cjs | **绿（存活）**：finish 结算即删已兜住，cancel 前置删除冗余 |
| MU2 | `error.killed` 不再判超时 | inject-main.cjs | 红（1 fail） |
| MU3 | 删「同窗已在途拒绝」 | inject-main.cjs | 红（1 fail） |
| MU8 | finish 删表去掉身份校验 | inject-main.cjs | **绿（存活）**：守卫当前不可达，defense-in-depth |
| MU4 | supersede 不前进序号 | 05-resmon-settings.js | 红（4 fail） |
| MU5 | 取消回执删忙态守卫 | 05-resmon-settings.js | **绿（存活）→ P6 用例翻红**，见 M-1 |
| MU6 | 35s 兜底改 8s | 05-resmon-settings.js | 红（6 fail） |
| MU7 | 删 cancelAsked 赛跑分支 | 05-resmon-settings.js | 红（2 fail） |

## 自写交错用例（快照内，未进仓库；活动工作树未改）

`tests/zz-review-probe-cancel-extras.test.cjs`（X1 取消后新探针+旧回调、X1b 取消后频控、X2 kill false/无 kill 句柄、X3 双取消记账、X4 换代后再探测、X5 取消未生效后结算）：6/6 绿。
`tests/zz-review-p6.test.cjs`（M-1 场景）：现行绿、MU5 下红。

## 测试计数（快照内最终，看门狗 + TAP）

- `tests/inject-resmon.test.cjs`：54 pass / 0 fail
- `tests/overlay-resmon-settings.test.cjs`：75 pass / 0 fail（两文件合计 129/129 基线绿）
- 语法检查：`node --check` 变异恢复后 inject-main.cjs、05-resmon-settings.js 均 OK
- 未跑：实机 Windows 探针行为（§C 自注 win32 未实机）、`sync_plugin.py`（按约束未运行）
