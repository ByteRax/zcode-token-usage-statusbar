# ZCode 增强：队列卡住自动执行（v582）与分区聚合（v583）

⚙ 设置面板新增「ZCode 增强」分区（basics 组，提示词增强之后）；首个功能项「会话结束后自动执行排队问题」解决宿主 v4 队列的自动执行闸门卡死问题。

## 分区构成（v583 聚合搬迁，用户规格）

v583 起本分区聚合原「通用」区的桌面宿主增强开关，行为键（localStorage）、行级 mobileMode 门与文案逐字节不变，仅分区归属变化：

后台运行中标识（`zu-task-bg-badge` / `zusage3.taskBgBadge`）、项目行运行转圈（`zu-proj-run-spin` / `projRunSpin`）、会话行运行转圈（`zu-sess-run-spin` / `sessRunSpin`）、平滑打字光标（`zu-smooth-caret-cfg` / `smoothCaret`）、自定义项目图标（`zu-pico-enable`，含 `zu-pico-status-line` 状态行）、项目完整路径（`zu-pp-enable` / `projPath`）、命令中心加宽（`zu-cmdk-widen` / `cmdkW`）。09 分片的 change 处理与 syncPanel 回填按类名认领、不分分区，零改动；整分区在移动远控页隐藏（`zuSectionMobileOnly`），与各行原有的「远控页不渲染」语义一致。

## 背景：宿主闸门语义（2026-12-04 实测定案）

宿主排队消息（队列面板）的唯一自动提升闸门是 bootstrap 层 `shouldAutoDrainV4QueueHead`：`autoDrain && dispatchState==="queued" && !editLocked && !sessionBusy && (targetStatus===null || "complete")`。其中 goal target 的 `complete` 唯一写入者是 goal 完成验证器（`goal_completion_verification` 独立模型请求）；验证器挂在 goal 续跑循环里，循环开头见运行时命令队列有 pending 即静默退出——出现「/goal 实际干完活了、队列里的问题却永远不执行」的卡死（实测案例：sess_80bc42c2，7 条排队项停在 `session_input.status='admitted'`，target 恒 `active`，验证器 0 次请求）。此时宿主 UI 逐条提供手动「立即」（`sendQueuedNow`，不查 targetStatus，可正常执行），但没有批量出口。

## 产品规则

- 开关：localStorage `zusage3.qAutorun`，**缺省关，仅显式 `"1"` 开**（自动发送会消耗 token/费用，opt-in）。纯渲染端偏好，不进 config.json、不进主进程。
- 触发（全部满足才动作，任一不满足即清零滞留计时）：
  1. 开关开；
  2. 本实例 pane 内存在队列面板 `[data-testid="v4-queue"]`，且 `data-queue-auto-drain="true"`、`data-queue-count > 0`；
  3. 队首行 `li[data-queue-item-id]` 的 `data-dispatch-state="queued"` 且未编辑锁定/待编辑（`data-edit-locked`/`data-edit-pending` 均 ≠ `"true"`）；
  4. 会话空闲：桥快照 `control.phase` 非 `running`/`prewarming`，且 `inputRouting.mode === "startNow"`（goal 验证中、运行中、队首编辑锁冻结时宿主路由均为 `enqueue`/`choice`，自然被此门挡住；快照/桥缺失一律跳过，fail-closed）；
  5. 上述条件**连续滞留 ≥8 秒**（宿主自身 auto-drain 空闲后约 100ms 内就会提升队首；8s 足够与正常路径区分，`ZU_QAUTORUN_STUCK_MS`）。
- 执行：队首按钮 `[data-testid^="v4-queue-item-send-now-"]` 优先沿 fiber `memoizedProps.onSendNow` 直调（与 `onSendCompressionCommand` 同款先例，继承宿主 reserve→lease→start→remove 全链），不可达时回落 DOM `.click()`。**同一队首 id 最多 2 次尝试（v584 起双通道抛错也计入，不做无退避的每拍重试）**；宿主提升失败会把队列切成 paused，`autoDrain` 翻 false 后本功能自然停手。触发沿追加**实时快照复核**（v584）：`handleSnapshot` 有 ≤2s 新鲜窗，陈旧缓存可能把用户刚发起的新轮判成空闲（宿主 `sendQueuedNow` 语义是停当前轮再消费该项）——live 读抛错不放大（主门已按快照放行）、形状缺失按否决。面板一拍断连只清滞留计时、不清同 id 尝试预算（v584）。
- 动作后滞留计时清零：点击后队首进入 `reserved/promoting` 或被移除，本功能对下一条重新计时，节奏由「每条 ≥8s 滞留 + 该条自身轮次时长」自然形成，一次 heavy 拍（600ms）最多点一次。
- **非目标**：不碰 `autoDrain=false` 的故意暂停队列（错误暂停 / 手动 Stop 保留 / 用户手动暂停——面板此时带 `v4-queue-paused-banner`）；不在生成中抢占；不越过编辑锁；不读凭据、不发网络请求、不写宿主数据库。
- 移动端远控页不渲染该分区（依赖桌面队列面板与 fiber，按 `zuSectionMobileOnly` 收缩，同 resmon/accountHub/mascot 口径）。

## 界面

- 分区：`ZU_SECTIONS` 增 `{id:"zcode-enhance", group:"basics", zh:"ZCode 增强", en:"ZCode enhancements"}`，插在 `enhance-provider` 之后、`stats` 之前；分区体一个 `.zu-settings-card`，行结构复用 `settingRow`（checkbox `.zu-q-autorun`），无新增样式（零新 Token/颜色/字号，UI 棘轮无新指纹）。
- 文案（双语内联 `L()`）注明「仅当宿主自己的队列自动执行被卡住时接管，出错/手动暂停的队列不碰，默认关闭」。

## 诊断

`__zusageDiag.qAutorunFired`（累计代点次数）、`__zusageDiag.qAutorunLastId`（最近一次的 queueItemId）、`__zusageDiag.qAutorunErr`（fiber 直调或 click 兜底通道的调用异常，v584 起两通道都取证）。仅诊断，不参与逻辑。

## 宿主依赖与升级缓解

依赖三项宿主渲染端实现细节：`v4-queue*` testid 族（官方 E2E 锚，稳定）、`data-queue-auto-drain`/`data-dispatch-state`/`data-edit-*` 行属性、行 fiber 上的 `onSendNow` prop。宿主升级若漂移：条件门失配即静默不动作（fail-closed，绝不误发）；`onSendNow` 改名时回落 DOM click，仍工作。

## 验收场景

1. 默认关：全新环境无 `zusage3.qAutorun`，面板开关不勾、tick 恒空转。
2. 开关开后，构造「autoDrain=true + 队首 queued + 快照 startNow」滞留 8s → 代点一次（onSendNow 收到队首 id）；点击后 dispatch 翻转，不连点。
3. autoDrain=false（paused banner）→ 永不动作；运行中（phase=running 或 mode=enqueue）→ 永不动作；队首 edit-locked → 永不动作。
4. 同一队首 id 代点 2 次后仍滞留 → 停手；队首 id 变化后重新计数。
5. 光纤 prop 缺失 → DOM click 兜底成功。
6. 热重载/实例销毁后无残留定时器（复用 heavy 拍，无新增 timer）。
