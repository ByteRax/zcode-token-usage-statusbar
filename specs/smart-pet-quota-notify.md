# 智能伙伴 3.0 · 额度情绪适配与系统通知服务（角色 E，specs/smart-pet-quota-notify.md）

冻结接口见 `interfaces.md`（§1 库事件、§2 `pet-lib-notify-*`、§3 `kind:"notify"` 帧、§4 sidecar
`balance`/`notification` 键、§5 门面 `zuPetQuota`/`zuPetNotify`、§8 额度与通知契约、§11.1 集成补丁、
§12 归属）。本规格只细化 E 独占文件的实现契约；与冻结接口冲突时以接口为准。

数据来源：额度只消费既有 `window.__zusageUpdate` 帧里的 `quota`（quota-client `view()` 同源，
`.zcode/rules/quota.md` L72/L73）；通知事件只消费既有 `turn_usage`/`session_target` 只读查询与
`quotaClient.view()` 同步读数。**零新增轮询、零新增定时器、零新增网络链**。

## 1. 渲染端 `src/overlay/05-pet-quota-core.js`（纯函数，顶层零副作用）

只允许 `var`/`function` 声明与纯数据；不触 DOM/window/定时器。导出（同拼接作用域，调用时解析）：

### 1.1 `ZU_PET_QUOTA_TIERS`

六档元数据表（index = 档位）：

| index | 区间（usedPct） | zh 文案 | en 文案 | animHint | severity |
|---|---|---|---|---|---|
| 0 | [0,20) | 钱袋满溢 | Purse overflowing | waving | high |
| 1 | [20,40) | 金袋叮当 | Coins jingling | jumping | high |
| 2 | [40,60) | 钱袋如常 | Purse as usual | idle | normal |
| 3 | [60,80) | 数金皱眉 | Frowning at coins | idle | normal |
| 4 | [80,100) | 袋空如洗 | Nearly empty | waiting | low |
| 5 | [100,+∞) | 分文不剩 | Nothing left | failed | low |

### 1.2 `zuPetQuotaTier(usedPct)` → 0..5 | null

- 非有限数（NaN/±Infinity/非 number）→ `null`；负数 → `null`（负数不落 0 档）。
- `0 ≤ p < 100`：`Math.floor(p / 20)`（0..4）；`p === 100` 或 `p > 100` → `5`。
- `remainingPct = Math.max(0, 100 - p)`（显示方向：剩余 = 100 − 已用补数，超额钳 0）。

### 1.3 `zuPetQuotaView(source, opts)` → 视图模型 | null

`source` 是 quota-client 某源的 entryView（可 `null`/非对象）。`opts = { now }`（ms，缺省调用时
`Date.now()`）。输出：

```
{ sourceKey, label, kind: "windows"|"balance"|"unknown",
  windows: [{ key, usedPct, remainingPct, resetsAt, expires }],   // kind=windows 时 ≥1 项
  usable: bool,        // false = 不播档位、不建事件基线
  stale: bool, status, fetchedAt,        // 原样透传（观测时刻证据）
  currency, amount,                      // kind=balance 时
  unlimited: bool,     // 预留：当前协议无可靠「无限」标记，恒 false
}
```

- `sourceKey`：调用方传入的 sourceId（opts.sourceKey 或 source.id），未知归 `""`。
- **windows 归一**：只收 `source.windows` 里 percent 为有限数且 `≥ 0` 的窗口（NaN/负数窗口丢弃，
  不落 0/100 档）；`>100` 保留（如实超额，档 5）。`resetsAt` 原样（ms 数字或字符串），
  `expires` 取 `windows.plan.expires === true`。
- **kind 判定**：归一后 `windows.length ≥ 1` → `"windows"`；否则有 `balance.amount` 为有限数
  （负数允许，标透支语义）→ `"balance"`；否则 `"unknown"`。
- **usable=false**（不播档位、不建基线，仅展示态）：`status` ∈ `not_configured|unsupported|
  no_plan|auth_failed|network_error|parse_error|disabled`，或 `status` 缺失且无有效 windows，
  或 `windows.length===0 && kind!=="balance"`；kind=balance 时 usable=true（金额显示不播六档）。
- **过期**：任一窗口 `expires===true` 且 `resetsAt` 为数字且 `resetsAt < now` → `usable=false`
  且视图附 `expired:true`（one_time 池到期是「到期」不是重置，`.zcode/rules/quota.md` 套餐段）。
- `stale = source.stale === true`；stale 不改 usable（旧数据只标注，档位事件照常按基线判定——
  上游 TTL（随额度链常量，2026-12-05 起套餐/余额各 5 分钟）内的 stale 快照仍是最近成功值）。
- `unlimited`：协议无可靠「无限」证据字段，恒 `false`（规格 04 §1 的 unlimited 态在本版协议下
  无生产者，不为它发明字段；UNVERIFIED 项见 roles/E-report.md）。

### 1.4 `zuPetQuotaEntitlementEpoch(source)` → 字符串

权益纪元（重建基线的依据，`.zcode/goal-runs` A6 §8 推荐拼接）：优先
`subscription.validStart`（当前周期起点）→ `plan.validStart` → `windows.plan.resetsAt` →
`plan.validEnd` → `""`。任一成分变化即视为换计划/重置。

### 1.5 `zuPetQuotaTransition(prev, view, now, opts)` → `{ events: [...], state }`

纯归约器。`prev` 是上一次的状态（可 null），`state` 由调用方原样存回。`opts`：

```
{ sourceKey,                 // 当前主显源（切源判定）
  cooldownMs,                // 同档自动提醒冷却（sidecar balance.cooldownMin×60000，缺省 30min）
  lowThresholdPct,           // 预留（余额型低额阈值，本版六档不消费）
  manual }                   // true = 手动查询引发的评估（绕过同档冷却一次）
```

事件判定规则（按窗口逐个，窗口键 = `windows[i].key`）：

1. **基线键** = `sourceKey + "|" + windowKey + "|" + epoch`。与 `state.key` 不同（首次、切源、
   重置/换计划）→ 丢弃旧状态、按当前档位**静默建基线，零事件**（首次基线不误报；切源丢弃旧事件；
   重置/换计划重建，不补播回升）。
2. **不可用**（`usable=false`）→ 只更新观测态、不动基线档位（到期/失效期间不产事件）。
3. **跨档**：`newTier > state.tier`（已用档位上升 = 变差）→ 产生事件。`newTier < state.tier`
   （回升）→ **不产事件**（不反复播余额回升），但受磁滞约束（规则 4）后才落基线。
4. **磁滞 2pp**：回落判定要求 `usedPct ≤ 下界 − 2` 才更新基线档位（例如从档 1 回到 19.9 不落回
   档 0，回到 17.9 才落）；**耗尽不延迟**：`newTier === 5`（usedPct ≥ 100）的上升跨档立即认定，
   不做任何磁滞等待。上升方向不受磁滞影响（即时告警）。
5. **同档冷却**：事件产生时若 `now − state.lastEventAt < cooldownMs` 且
   `newTier === state.lastEventTier` → 抑制（静默更新基线）；`newTier === 5` 可**突破一次**
   （耗尽事件无视冷却，但同一窗口纪元内耗尽事件本身仍受规则 8 的每纪元一次约束）。
6. **手动**（`opts.manual`）：冷却抑制解除一次；首次基线仍不产事件（无先前基线无从「跨」）。
7. 事件形状：`{ windowKey, tier, prevTier, usedPct, remainingPct, resetsAt, text: {zh, en},
   animHint, severity, at: now }`（text 取 `ZU_PET_QUOTA_TIERS[tier]` 文案）。
8. **每 (key,window,epoch) 的耗尽一次**：进入档 5 后基线落 5；同纪元内再次 ≥100 不重复发
   （重置后 epoch 变化才可能再发）。
9. 多窗口并存：每窗口独立基线独立事件（并发窗口不互相抵消、不加和）。

### 1.6 `zuPetQuotaDetailText(view)` → `{ zh, en }` | null（v600）

「查看额度」的明细文案，输入是 `zuPetQuotaView` 的归一视图：

- 视图不可用（`usable !== true`）、类型未知、窗口类型没有窗口、余额类型没有金额 → `null`（调用方给中性提示）。
- 窗口类型：`「<最高档短语>：<方案名> · <窗口>已用 x%，<窗口>已用 y%…。」`。窗口顺序同 chip（`daily` / `fiveHour` /
  `weekly` / `monthly` / `plan`，键表 `ZU_PET_QUOTA_WIN_NAMES`；未知键排最后、键名原样），最多列 3 个（超出加 `…`）；
  百分数最多一位小数；最高档取所列窗口里 `zuPetQuotaTier` 的最大值，短语取 `ZU_PET_QUOTA_TIERS`；方案名为空则省略；
  `stale` 时句末加「（数据可能过期）」/ `(may be stale)`。
- 余额类型：`「<方案名> 余额 <币种> <金额>.」`，金额两位小数，`overdrawn` 时写「余额已透支」/ `balance overdrawn`。

## 2. 渲染端 `src/overlay/05-pet-quota-runtime.js`（门面 `zuPetQuota`）

文档级单例（IIFE 赋 `var`，仿 05-pet-client.js 形态；顶层零副作用、零定时器、零监听）。
冻结门面：`{ start, stop, onFrame(quota, frame), view(), manualQuery(rec, actor?), previewSet(usedPct|null) }`。

- **数据流**：只消费 `onFrame(quota, frame)`（主 Agent 在 08 分片 `updateLive` 内
  `zuMascotNotify` 调用点旁挂钩，见 `roles/E-integration.md` §1）；`quota` 是 `d.quota`
  完整视图（`{active, byProvider, sources}`），`frame = { sourceId, provider }` 是实例闭包里
  chip 同款主显解析结果（`quotaSourceId` / `effectiveQuotaProvider()`）。`frame` 缺席时回退
  `quota.active`。
- **主显源选择**：读行为配置（`typeof zuPetBhv !== "undefined" && zuPetBhv.cfg()` 守卫；
  缺席或键缺失用冻结默认 `balance.sourceMode:"follow"`）：`fixed` 且 `fixedSourceKey` 命中
  `sources` → 固定源；否则 `frame.sourceId || quota.active`。**不替用户切账号**：固定源缺失时
  回退 follow，不自选其它源。
- **状态**：`started`、`view`（最后归一视图）、`baselines`（`zuPetQuotaTransition` 的 state，
  每主显源一份；切源丢弃）、`previewPct`。`start()` 幂等置位；`stop()` 置位清除并丢基线
  （view 保留只读）。`onFrame` 在未 start 时直接返回。
- **事件出口**：`zuPetQuotaTransition` 产事件后，经 `typeof zuPetBhv !== "undefined"` 守卫调
  `zuPetBhv.say(rec, actor, "lowQuota", text[lang], { ttlMs: 8000, windowKey, tier })` 与
  `zuPetBhv.requestAnim(rec, null, animId, ttlMs)`；`rec` 经 `zuPetQuotaStageOf()`（E 拥有的
  可选钩子 var，缺省 `null`；主 Agent/C2 接线可赋 `function(){return <主舞台 rec>;}`）解析，
  解析不到传 `null`——C 的 say/requestAnim 对 null rec 的容忍是 **C 侧契约**（已写入
  integration §4，C 的睡眠 gating 本就只放行 dream/wake，睡眠禁自动泡的最终裁决在 C）。
  `animId` 按 §1.1 `animHint`（`idle` 不发 requestAnim）。
- **previewSet(usedPct)**：`null` 清除；数字 → 合成预览视图（`view()` 返回预览视图，事件
  **不**外发 zuPetBhv——预览 scope 隔离，预览 Tab 的气泡由 B 的预览管线经 `view()` 自取）。
- **manualQuery(rec, actor)**（v600 起 `actor` 可选）：睡眠中（rec 非空且 `zuPetBhv.isManualAsleep(rec)` 为真）→ 不动、
  回 `false`；没有主显源（从未收到可用帧，或来源已消失——`onFrame` 的两条早退路径都清空 `sourceKey`）→ 回 `false`
  （菜单据此给「还没有可查看的套餐额度来源。」）；否则
  `pluginRequest("quota-refresh", { sourceId: <当前主显源> })`（复用既有刷新链，不新增 API），
  并记 `manualAt`；下一帧同源评估带 `manual:true`（冷却解除一次）。缓存优先、显式刷新复用既有
  限流/熔断——本分片不发明第二条查询链。
  **点了就要看得到（v600；以前只发刷新不出泡，只有档位刚好变差才说话，用户侧就是「点了没反应」）**：
  - 缓存视图可用 → 立刻出一条 `manual` 类明细泡（`zuPetQuotaDetailText(st.view)`，挂在点击的 `rec` / `actor` 上；C 侧
    默认 10 秒、睡眠 gating 照常）；刷新结果静默更新 chip 与缓存，不重复出泡。
  - 缓存不可用 / 还没有 → 立刻出「额度暂时查不到，稍后再试。」并挂 `manualPending`：等刷新之后的那一帧（同源、
    `fetchedAt ≥ 点击时刻`）可用就再补一次明细（出在舞台发言者上，`actor` 传 null）；刷新后仍不可用不再叠泡；换源或
    点击后超过 60 秒才来的帧作废；`stop()` 清掉。判定全部在 `onFrame` 内完成，零定时器。
  - 回执 `true` = 已发出刷新（明细泡已出或已挂 pending）；`false` = 睡眠 / 无来源 / 发送失败。
- **多窗不重复**：事件消费是每文档实例本地行为；`zuPetBhv.say` 的气泡归属舞台（每舞台至多一个
  自动泡由 C 仲裁），E 不做跨窗广播。同一帧多实例回调时（主 Agent 只挂一处，天然单次）。
- **零轮询**：冷却/TTL 判定全部在 `onFrame` 内用 `Date.now()` 对比，无任何 setTimeout/
  setInterval/createVisibleInterval 字样（statusRotator 切片硬约束同样自守）。

## 3. 渲染端 `src/overlay/05-pet-notify-ui.js`（门面 `zuPetNotify`）

冻结门面：`{ status(), refresh(done), test(category, done), report(sessionId, turnId, state) }`。

- 一律经 `typeof zuPetClient !== "undefined" && typeof zuPetClient.request === "function"` 守卫
  发 `pet-lib-notify-status/-test/-report`（30s 看门由 zuPetClient 内建）；客户端不可用时回调
  `{ ok:false, error:"unavailable" }`，不报错。
- `status()`：返回缓存状态（首查前 `null`）并**触发一次**异步 refresh（单飞：在途不重发）。
- `refresh(done)`：请求 `pet-lib-notify-status`，缓存 `{ supported, permission,
  source:{turn,goal,waiting}, eventSource }`，回调原样透传。
- `test(category, done)`：透传 `{category}`；成功回执带 `{shown, supported, reason?}`。
- `report(sessionId, turnId, state)`：透传 `state ∈ "open"|"resolved"`；fire-and-forget（第二
  轮接线在 pendingApproval 出现/解除时调用——调用点写入 integration §5）。
- 订阅 `zuPetClient.subscribe`（守卫）消费主进程 `kind:"notify"` 帧（主 Agent 透传后到达），
  更新 `lastEvent`（`{type, category, reason, at}`）供设置分区状态行读取；旧主进程/未透传时
  静默无帧。
- 顶层零副作用；本分片不建 DOM（通知设置 UI 归 B/G 的设置分区挂载，E 只供数据门面）。

## 4. 主进程 `src/pet/11-notify-service.cjs`（权威通知服务）

自包含分片（零 require、零 06-service 内部引用；顶层只声明常量与函数，`module.exports` 仍只在
06 末尾）。G 的扩展分发器经 `petNotifyCreate(ctx)` 装配。顶层导出名：`PET_NOTIFY_REQ_KEYS`、
`PET_NOTIFY_ACTIONS`、`petNotifyCreate`。

### 4.1 上下文契约（`ctx`）

```
ctx = {
  deps: {
    windowActivity,        // () => "focused"|"visible"|"hidden"（inject-main :350）；缺失 → 能力降级
    Notification,          // Electron Notification 构造器；缺失 → supported:false
    runPython,             // (args[], timeoutMs) => Promise<string|null>（spawn zusage.py pet-events）
    zusagePy,              // zusage.py 绝对路径
    dbFile,                // () => 会话库绝对路径
    quotaView,             // () => quota-client view()（同步只读，不触发网络）
    focusTrustedWindow,    // () => void（点击只唤窗，无会话导航接口）
    lang,                  // () => "zh"|"en"（可选，读 config.json lang；缺省 zh）
    now,                   // 可选时钟
  },
  bhvStore,                // G 的行为 store：get() => {revision, doc, sleep}；undefined → 默认开关+无睡眠
  push,                    // (wc|null, msg) => Promise（广播 kind:"notify" 帧；petPush 自带可信门）
  log,
}
```

`bhvStore` 缺席（`typeof ctx.bhvStore === "undefined"`）：类别开关用冻结默认值
（`enabled:false, completion:false, goal:true, waiting:true, error:true, exhausted:true,
whenFocused:false`），`caps()` 附 `store:false`；睡眠视为「无全员睡眠」（重启默认 awake）。

### 4.2 动作（键集精确白名单，多余键 → `{ok:false,error:"invalid"}`；未知 → `{ok:false,kind:"unsupported",error:"unsupported"}`）

| action | 请求键 | 行为 |
|---|---|---|
| `pet-lib-notify-status` | action, requestId | `{ok:true, supported, permission, source:{turn,goal,waiting}, eventSource, reason?, store}`。`supported` = Notification 在且 `isSupported()` 且 windowActivity 在；任一缺失 → `supported:false, reason:"restart-required"`。`permission`：`!Notification.isSupported()` → `"unsupported"`，否则 `"granted"`（主进程 toast 不走 web 权限流；OS 级勿扰状态主进程不可查，UI 文案如实区分「已发出 ≠ 已送达」）。`source`：`{turn: completion开关, goal, waiting}`；`eventSource` = `"db-observer"`（deps 齐）| `"none"`。 |
| `pet-lib-notify-test` | action, requestId, category | `category ∈ goal|waiting|error|exhausted` 否则 invalid；不支持 → `{ok:false,error:"unsupported"}`；否则直接 `showTest()`（测试通知是用户显式点击，绕过焦点门与总开关，走 `.show()`）→ `{ok:true, shown:true, supported:true}`；show 抛错 → `{ok:true, shown:false, supported:true, reason:"show-failed"}`。测试通知不进去重表、不广播 notify 帧。 |
| `pet-lib-notify-report` | action, requestId, sessionId, turnId, state | `state ∈ open|resolved`；sessionId/turnId 非非空字符串 → invalid。`open` → waiting 事件入列（dedup `sessionId:turnId:waiting`，30min 内重复 open 不重发；resolved 后可再 open）；`resolved` → 清除该键在途 waiting。`{ok:true}`。 |

### 4.3 事件源：`onDbEvent()`（由 inject-main `watchDb` 去抖回调转 `petLibrary.petNotifyOnDbEvent()`）

1. 总开关 `notification.enabled` 非 `true` → **立即返回，零工作**（默认 off）。
2. `windowActivity()` 缺失/异常 → 视为不可判（保守：不通知、不查询）。
3. `focused` → 记 `focusHintAt = now`（聚焦期间发生的终态在下次查询按时间丢弃——「聚焦时只推进
   水位不查询」的时间化实现），返回。
4. 未聚焦且 `now − lastQueryAt ≥ 2000` → 发起查询；否则跳过（事件不丢：查询按 since 水位，
   下次 DB 事件补上）。
5. 查询：`runPython([zusagePy, "pet-events", "--db", dbFile(), "--since-turn-rowid", N,
   "--since-target-ts", T], 8000)`；`N/T` 是上次成功解析推进的水位（首轮 0/0）。解析失败/超时/
   `null` → 静默保留水位（下次重查）；`{unsupported}` → 停用 DB 观察器（`eventSource:"none"`，
   `unsupportedReason`），不再查询。
6. **turn 行**（水位 = max rowid，无论是否通知都推进）：
   - `cancelled` → 不通知。
   - `completed`：completion 开关默认关；开且该会话在 `session_target` 无活跃 goal
     （活跃 = goal 状态 ∈ `active|verifying`）→ completion 类别（R01：goal 会话的中间轮一律
     不发 completion）。goal 状态未知（目标行缺席）按无 goal 处理。
   - `error` → error 类别（文案不含 error_type 详情）。
   - 聚焦期丢弃：`completed_at`（或 `started_at` 兜底）为数字且 `≤ focusHintAt` → 只记不通知。
   - 缺 `session_id` 或 `turn_id` → 不通知（无身份不建键）。
7. **goal 行**（水位 = max time_updated）：按会话记录上次 goal 状态；`→verified` 转变 → goal
   类别一次；`→failed` 转变 → error 类别一次；其余状态（active/paused/verifying/notSatisfied/
   complete/未知值）→ 只记录不通知（未知状态值一律忽略）。重复行（同 status 同 time_updated）
   靠记录 + 去重键双保险不重发。`time_updated ≤ focusHintAt` → 只记录不通知。
8. **waiting**：`report` 动作入列（§4.2）。
9. **额度耗尽**：同一未聚焦路径内同步 `quotaView()`：主显语义不猜——遍历 `sources` 全部
   `windows.*.percent`，任一 ≥100 → exhausted 类别，dedup 键
   `quota:<sourceId>:<windowKey>:<epoch>:exhausted`（epoch = `zuPetQuotaEntitlementEpoch` 同款
   拼接的主进程实现），每窗口纪元一次。`quotaView` 缺席跳过。
10. **抑制门**（通知前的最后一道）：全部已启用宠物睡（`sleep` 表非空且全部 `state==="asleep"`）
    或「无启用」（deps 提供 `enabledPetKeys` 且返回空数组）→ 抑制（记 suppressed 帧）；
    sleep 表空（重启默认 awake）→ 不抑制。保守原则：睡眠权威状态在主进程（G 的 sidecar +
    `sleep-set`/`bhv` 帧），缺席时不猜睡。
11. **通知**：dedup 命中（TTL 24h）→ suppressed 帧；否则文案（zh/en 通用，无路径/代码/正文/
    error 详情）→ `new Notification({title, body}).show()`；无 throw = `shown`
    （**≠ OS 送达**），throw = `failed`，失败不重试。点击回调只调 `focusTrustedWindow()`。
    广播 `{protocol:1, kind:"notify", event:{type:"shown"|"suppressed"|"failed", category,
    reason?}, at}`。

### 4.4 去重表与资源

- `Map<key, ts>`，插入即机会性清扫过期（TTL 24h）+ LRU 驱逐（max 2048，Map 迭代序即插入序，
  驱逐最旧）。**服务内零定时器**（清扫在插入路径做；无 setInterval/setTimeout）。
- 在途 runPython：服务记代数 `gen`；`dispose()` 置 `disposed=true` 并 `gen++`，迟到解析按 gen
  丢弃。`dispose()` 清空去重表与 waiting 在途。
- 并发防抖：同代在途查询期间新 `onDbEvent` 直接返回（单飞）。

## 5. `zusage.py` 只读子命令 `pet-events`

```
python3 zusage.py pet-events --db <path> --since-turn-rowid <n> --since-target-ts <t>
```

- 在 `main()` 中 `connect()` **之前**接手（同 tool-usage/usage-detail 先例：自带只读连接，
  库缺失/被锁不报错栈）。
- `--db` 必填；缺/不可解析 → stderr 一行提示 + 退出码 2（无 stdout 契约）；`--since-turn-rowid`
  / `--since-target-ts` 缺省 0。未知参数 → 退出码 2。
- 连接：`Path.as_uri() + "?mode=ro"`（URI 经百分号编码，与 usage-detail / tool-usage 共用
  `zusage._ro_db_uri`）+ `PRAGMA query_only=ON` + 首条 `SELECT count(*) FROM
  sqlite_master` 探锁；缺文件 → `{"unsupported":"db_missing"}`；锁/打不开 →
  `{"unsupported":"db_locked"}`；其余 sqlite 错误 → `{"unsupported":"db_error"}`。
  库路径含 `#` / `%` / 空格 / 中文时读到的必须是 `--db` 指向的那个库、目录里不新建文件：手拼
  `file:` + `as_posix()` 时 `#` 会截断 URI 并丢掉只读模式（打开或新建另一个库，再回报一条假的
  schema 错），`%` 后跟两位十六进制会被当成转义（误报 `db_locked`）；守护在
  `tests/test_ro_db_uri.py` 与 `tests/test_zusage_pet_events.py`。
- `PRAGMA table_info` 严格核对两表列集：`turn_usage` 至少含
  `rowid 之外的 select 列集（session_id, turn_id, user_message_id, status, started_at,
  first_token_at, completed_at, cancelled_by_user, error_type）`，`session_target` 至少含
  `session_id, status, time_updated`；缺表或缺列 → `{"unsupported":"schema:<表>:<列>"}`（首个
  命中即返回）。多余列不拒绝。
- 查询（只读，参数化）：
  - `select rowid, session_id, turn_id, user_message_id, status, started_at, first_token_at,
    completed_at, cancelled_by_user, error_type from turn_usage where rowid > ? order by rowid
    limit 64`
  - `select session_id, status, time_updated from session_target where time_updated > ? order by
    time_updated limit 64`
- stdout **只输出一个 JSON 对象**（机器协议：UTF-8、紧凑、`ensure_ascii=False`、不夹任何日志/
  提示；诊断走 stderr）：
  `{"turns":[{rowid, session_id, turn_id, user_message_id, status, started_at, first_token_at,
  completed_at, cancelled_by_user, error_type}], "goals":[{session_id, status, time_updated}]}`
  （值为 NULL 的可选列输出 `null`；空结果 = 空数组）。退出码 0 = 已输出契约（含 unsupported 形）。
- Python 3.8 兼容（无 walrus/match/f-string=；标准库 sqlite3/json/argparse 手工解析）；
  不动其它子命令的输出与退出码。

## 6. 验收对照（工作包 06-ACCEPTANCE G05/G06、review R01/R02/R12）

| 项 | 本规格落点 |
|---|---|
| G05 六档边界 | §1.2 边界表 + `tests/overlay-pet-quota-core.test.cjs` 0/19.9/20/…/100/>100 |
| G05 remaining/负金额/unknown | §1.3（remaining=100−u 补数；负金额保留原值标透支；usable=false 不落 0/100） |
| G05 源切换/重置/并发窗口 | §1.5 规则 1/9 + §2 切源丢基线 |
| G05 睡眠/手动刷新 | §2 manualQuery 睡眠禁用；自动泡经 C 的睡眠 gating；v600 手动查询必出可见反馈（缓存明细 / 查不到 + 补泡），`tests/overlay-pet-quota-runtime.test.cjs`「manualQuery（v600）」四条、`overlay-pet-quota-core` 明细文案两条、`overlay-mascot-behavior-wiring` 菜单接线 |
| G05 无新轮询/刷新频率不增长 | §2 零定时器；quota-refresh 复用既有链 |
| G06 前台/失焦 | §4.3 规则 2–4（`windowActivity()`；聚焦只记时间戳不查询） |
| G06 Goal 终态/等待/失败/耗尽 | §4.3 规则 6/7/8/9 |
| G06 无 ID/重复 | §4.3 规则 6 缺身份不通知；§4.4 去重 24h/2048 |
| G06 权限拒绝/OS 不支持 | §4.2 status `permission/supported`；测试通知显式点击 |
| G06 睡眠/全下场抑制 | §4.3 规则 10 |
| G06 点击定位 | §4.3 规则 11（只唤窗，无会话导航） |
| R01 中间轮误报 | §4.3 规则 6（活跃 goal 会话的 completed 不发 completion） |
| R02 hidden 事件源 | §4.3（fs.watch→watchDb 去抖回调→主进程查询+主进程 Notification；不依赖 renderer 可见性；不恢复 hidden 泵） |
| R12 已用/剩余方向 | §1.2/§1.3（percent 统一已用口径，remaining 只作显示；未知不播档位） |

## 7. 集成锚点（详见 `roles/E-integration.md`）

E 不改 `inject-main.cjs`、`05-pet-client.js`、`00-*`、`08-*`、`05-pixel-mascot.js`、
`src/pet/06-service.cjs`、`VERSION`/台账/分发清单。需要的集成（全部主 Agent 第二轮）：
onFrame 挂钩（08 分片 updateLive）、watchDb 去抖回调转 `petNotifyOnDbEvent`、
`initPetLibrary` deps 扩展、06-service 扩展分发器（G）、`zuPetQuotaStageOf` 赋值、
pendingApproval 的 `zuPetNotify.report` 调用点。
