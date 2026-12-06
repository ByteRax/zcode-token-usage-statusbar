# specs/pc4-behavior.md — 行为状态机与时间语义（PC4 Beta）

状态：已实现（05-pet-companion-core 纯核心 + 05-pet-companion-runtime 接线；冻结常量全值锁定于 tests/overlay-pet-companion-core.test.cjs）。取代 specs/smart-pet-behavior.md。

## 1. 正交状态（不做巨型组合枚举）

- **TaskPhase**：unknown/idle/thinking/typing/tool/subagent/compacting/waiting（success/error/cancelled 只经 task.terminal 表达）。当前会话工作标签只说当前真实上下文；后台 Goal 活跃 → 保守抑制 idle 与 dream。
- **UserPresence**：active（可见聚焦且最近有效交互 ≤120s）/idle（仍聚焦 >120s）/away（无聚焦或隐藏）/unknown（缺信号）。窗口间切换不算离开；away 严格 >180000ms 才产生回归候选。
- **Sleep**（每宠）：intent manual|auto × phase awake/doze/enter/loop/exit。autoDoze 仅 idle+任务空闲；活动/新任务唤醒 doze；manual 只认显式操作（菜单/键盘 S/拖拽=明确唤醒并标注；纯 hover 不唤醒；任务/天气/梗绝不唤醒 manual）。
- **Policy 正交**：paused / DND（quietHours 配置窗，本地墙钟半开 [start,end) 跨午夜，起止相同无效）/ modal / composing / visible / focused / reducedMotion。pause 属临时运行态（重启清空）。

## 2. 候选与时间（冻结值）

| 类别 | 排期 | 关键门禁 | TTL/冷却 |
|---|---|---|---|
| Work flavor | 首个合格工作相位排窗 [15,40]s（chatty）/[90,240]s（quiet），displayed ack 后按 lastAckAt 重采样、最早不早于当前 | 前台真实工作、focused+visible、非 pause/DND/composing/modal；相位切换只换真实标签 | status/animation/off 无台词窗 |
| Idle | [300,480]s normal / [180,420]s lively / custom [n,n+3]min（n∈[2,120]） | presence active + 全任务非 active/waiting/unknown + 非 composing/modal/pause/DND + 清醒非手动睡眠目标存在 | 条件中断取消、恢复重排、不补播 |
| 开机问候 | 借首次合格 idle 机会（kind=greeting），不独立定时 | 同 appSession/engine 一次（speak 时即消费 bootGreetPending） | — |
| Return | away>180s 首次 active | care.enabled+returnGreeting；非 pause/DND | 候选 TTL 60s；每离开 epoch 一次 |
| Sedentary | 连续在场 25min（活跃间隔 ≤120s） | care.sedentary；composing/modal/waiting 不打扰 | TTL 120s；ack 后本段重计；care 共享 15min |
| Stalled | 可信 progressMarker ≥480s 无进展（progressSupported 才判；进展恢复/turn 切换即时取消） | care.stalled；仅前台当前任务 | TTL 60s；一次 episode 一次 |
| LateNight | 夜段内连续 active 工作 ≥10min | care.lateNight 显式开启；每夜段 key（23:00 所在日期）一次；pause 优先 | TTL 120s；关怀共享冷却 |
| Meme | 授权用户提交就地分类（memeMode=enabled） | 同 messageId 一次（LRU 1024）；非 composing/modal/waiting/DND/pause；工作中只头顶附加道具不抢姿态 | TTL 3000；冷却 30s 从 displayed 计 |
| Dream | 手动熟睡 loop 且安全时 [15,30]min / low [30,60]min | 用户在场+无 busy/unknown/活跃 Goal+非 composing/modal/pause/DND | 所有睡宠共一次；失焦取消恢复重排；不唤醒不抢泡 |

关怀四类共享 900s 冷却（displayed ack 起算）；全部自动装饰性发言共享应用级 8s 最小间隔。

## 3. 仲裁与上限

优先级：approval/error fact > manual > verified terminal > care safe-gap > work flavor > meme prop > idle/greeting/weather > dream。真实标签（status 投影）独立于装饰冷却；verified 终态清不兼容旧 flavor、仅 wholeGoal 且工作通道空闲才发终态表现；未验证终态只投影不庆祝。上限（state-machine.json maxima）：autoGrantPerApp=1、bubblePerStage=1、pendingCandidates=8、bubbleQueue=6、animationQueue=8、recentDialogueIds=20；LRU：活跃任务 256 / 终态与梗去重 1024 / 动画 8。

## 4. resume / navigation / 挂起

resume 清全部未决候选并重钳各窗、挂起不累计久坐；navigation 清任务投影与 Goal 镜像；时钟跳变只影响墙钟语义（DND/夜段），持续时长一律 monotonic；系统挂起→resume 过期候选失效不补播。

## 5. 确定性验证

时间/随机全注入（now/wall/rng）；tests/overlay-pet-companion-core.test.cjs 70 例覆盖全部阈值 ±1ms、scenarios.json S01–S12 全序列、grant 生命周期（granted/ack/丢 ack/denied/队列溢出）、resume/navigation、DND 纯表与 purity 沙箱。实现裁决（已测试锁定）：候选池实际 ≤5（每类最新 1）满池逐低保高；通道类 grant 队列溢出拒收不加保守锁；off 档仍发 verified 终态 flavor 清理（事实通道幂等）；**C7 取舍**——granted 未 ack 的租约 2s 过期即被 sweep 排空队列残项并加保守锁，「气泡已展示但 ack 晚于 2s」会出队且不记冷却（慢轮询偏差为既定取舍，保守锁防重发）；grant 终态句与梦话同受 autoGap 8s/夜窗/保守锁约束（C1/C6）。
