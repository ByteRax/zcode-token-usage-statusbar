# 聊天报错自动重试（v628）

会话因供应商速率限制（错误码 1302）报错时，宿主只弹 `chat-error-banner` 横幅，没有任何重试入口（宿主源码实证：官方重试按钮 `onRetry` 仅在 `utt(error)===chat.configReadFailed` 即配置读取失败时传入，限流类错误没有）。本功能在该横幅「展开详情」按钮左侧注入一枚自动重试倒计时 chip；到点把触发报错的那条消息重新发送，报错不消失就按所选间隔循环重试。⚙ →「ZCode 增强」分区第二项，默认关闭。

## 1. 检测与归属

- 选择器 `[data-testid="chat-error-banner"][data-error-code="1302"]`，只认 1302（账户速率限制）。其它错误码（含 429、1308 等）不武装——1308 类限额中断由限额恢复自动续跑（specs/quota-auto-resume.md）负责，两条链互不推导。
- 会话区归属与 v603 同法：从横幅向上爬（≤8 层）找第一个包含 `v4-composer-input` 的祖先作 region，`closest("[data-session-id]")` 取 sid；sid 缺失或非 `^[A-Za-z0-9_-]+$` 不武装（fail-closed）。武装期另有身份门：pane 在场、`data-zusage-workspace-path` 非空、`data-zusage-remote-session-id` 空（或 `__base__`）——取不回原文的形态干脆不武装，不出一个注定到点自弃的倒计时；发送前门控仍全量复核。
- 横幅只渲染在挂载中的窗格里，窗格切走即断连——因此天然「仅前台会话」，不做跨会话切换（与限额续跑 v627 的差异，见 §6）。切走再切回，倒计时按新横幅重新起算。

## 2. 重发文本（store 读链，桥零改动）

宿主自己的重试路径（渲染包实证）= 从会话 store `rows.window` 取最后一条 `kind==="userInput" && origin==="realUser"` 行，按 `epilogueStart` 截断后重发。本功能复用同一数据面：

- scope 来自 pane 节点上渲染桥写入的 `data-zusage-workspace-path` / `data-zusage-workspace-identity` / `data-zusage-remote-session-id` 属性（与 `data-session-id` 同节点）。
- 纪律同 v521 增强上下文采集（specs/prompt-enhance.md「会话上下文」）：远端会话（`remote-session-id` 存在且非 `__base__`）不支持；`__zusageConversationDiagnostics()` 按 `topic === "conversation/<sid>"` 且 registry key 精确等于 `"__base__ " + (identity || workspacePath)` 唯一匹配（0 个与 ≥2 个同归放弃）；`__zusageGetExistingConversationStore` 至多一次 `getState()`，`finally` 幂等 `off()`；`snap.sessionId !== sid` 放弃。
- 行校验：最后一条真实用户行必须 `typeof text === "string"` 且非空白；带 `attachments` 或 `conversationQuotes`（非空数组）不自动重发（E2E 输入桥只能发文本，丢附件的重发是降级重试，fail-closed）；`guided` 行不认；`epilogueStart` 为数字时取 `text.slice(0, epilogueStart)`（与宿主重试同式）。
- 武装期不预读；到点取一次并缓存到条目，发送成功后沿用缓存不再重读；仍取不到即放弃本轮并记入取消表（同一张横幅在场期间不再武装）。桥补装 pending、身份属性缺席等场景因此静默不发送，绝不猜测。

## 3. 倒计时 chip

- 注入位置：横幅 flex 行内、`[data-testid="chat-error-details-button"]` 之前（无 details 按钮时首个 `button[data-slot="button"]` 之前，再没有则行尾）。
- 外观复刻宿主 secondary sm 按钮（v132 先例：复用宿主同页 Tailwind utility `rounded-md h-6 px-2 bg-secondary text-foreground text-ui-base` 等），不引入新颜色字面量；计时数字 `font-variant-numeric:tabular-nums` 内联防抖宽。
- 文案 `L("重试","Retry") + " m:ss"`，逐秒刷新；`title`/`aria-label` 说明「到点自动重发这条消息，点击取消」。**点击 chip = 取消本轮**（chip 立即移除，横幅保留）；被取消的横幅本体记入取消表，在场期间不再武装，横幅消失后重现（新横幅）才重新武装。原文取不回的放弃同样记入取消表；多窗口认领失败与扫描 miss 的清理**不记**（他窗在办或瞬时 DOM 缺失都不是横幅本身的终结，恢复后可再武装）。
- chip 是宿主 React 子树里的外来节点：每拍 `isConnected` 检查，被 React 重渲染挤掉即原位重插；横幅卸载随子树一起消失，观察器清理条目。
- 倒计时到点即发送；发送后横幅通常卸载（宿主清错误态开新轮），条目由清理路径移除。若横幅仍在场（发送被宿主拒绝等），条目保留并按间隔排下一次——「每隔 N 分钟自动重试」语义由条目存续表达，循环硬上限靠 §5 预算。

## 4. 发送链与门控

- 门控全部前置（v110/v625 纪律，拒绝不留残迹），到点依次核对：限额续跑在途（同 sid 的 `zuQarEntries[*].sending`，跨分片 typeof 守卫）→ 滚动预算 → region/横幅/sid 仍匹配 → 输入桥就绪（`__zcodeLexicalInputE2E` + `data-e2e-lexical-bridge="ready"`）→ 非生成中（`v4-stop` 几何可见）→ 发送键在场 → **草稿为空**（绝不覆盖用户输入）→ 原文取回 → **多窗口认领**（放最后：门控顺延的窗口不占认领、不挡他窗当轮；认领失败不记取消表，他窗失败时本窗下次扫描可接手）。
- 门控不过不销毁条目：`fireAt` 顺延 60 秒再试（chip 继续倒计时）；多窗口认领失败与本窗口已在别窗发送则直接放弃本轮。
- 发送 = v625 两阶段（specs/quota-auto-resume.md §4）：官方 E2E 输入桥 `setText(原文)` → MutationObserver 等 React 提交移除发送键 `disabled`（微任务送达，不受隐藏窗口节流）→ 点击前复核会话身份与草稿仍为本次写入 → `click`。3 秒 deadline 超时或异常：清回空草稿（仅当仍是本次写入）、顺延 60 秒再试（不顺延会形成逐秒写入/清空的紧循环）。
- 发送成功即记一次预算（§5），下一轮 `fireAt = 发送时刻 + 间隔`。

## 5. 防循环预算与并发

- **滚动预算**：每会话每小时（3600 秒滑动窗）最多自动重发 10 次（`ZU_CER_MAX_FIRES` × `ZU_CER_BUDGET_WIN`）；预算耗尽停止武装（新横幅不出 chip），在途条目到点自查耗尽即弃。时间戳按 sid 存 localStorage `zusage3.errRetryBudget`，跨热重载/重注入成立，写入时剪枝。
- **多窗口**：同会话多窗同开时，发送前写 `zusage3.errRetryClaim`（`{sid, at, who}`），10 秒内他窗认领过同一会话则本窗放弃本轮（限额续跑 v627 认领同式）。
- **与限额续跑互斥**：v603/v627 的发送等待窗口（sending）内本功能顺延，不与「继续」文案同拍写入同一输入框；反向冲突由续跑自己的草稿非空门吸收。

## 6. 与限额恢复自动续跑的边界

| | 限额恢复自动续跑（v603/v627） | 本功能（v628） |
|---|---|---|
| 触发 | `v4-session-quota-banner`（5 小时套餐限额，1308 族） | `chat-error-banner` data-error-code=1302（速率限制） |
| 发送内容 | 固定「继续」文案 | 触发报错的原消息文本（store 读回） |
| 跨会话 | 支持（空闲 30s 点侧栏切过去，发完切回） | 不支持（横幅所在窗格即发送目标，切走即清理） |
| 节奏 | 到点（重置+90s）后至多 3 次尝试 | 按所选间隔循环，滚动预算封顶 |
| 重复武装 | 30 分钟冷却 + 10 分钟再轮 | 横幅存续期间持续循环，预算内每轮间隔一发 |

## 7. 设置与偏好

- ⚙「ZCode 增强」分区，限额恢复自动续跑之后：开关行（`zu-err-retry`）+ 间隔下拉（`zu-err-mins`：1/3/5/10/15/30 分钟，缺省 1）。纯渲染端 localStorage 偏好：`zusage3.errRetry`（仅显式 "1" 开）、`zusage3.errRetryMin`（非法值回退 1）。改动即时生效：开→武装观察器，关→摘观察器、清条目、移除全部 chip，关闭零足迹。
- 移动远控页不启动（`mobileMode`）；分区在远控页本就隐藏。

## 8. 运行纪律

- 进程级单例分片（`05-chat-error-retry.js`，字典序在 06 实例闭包之前），顶层零副作用，由 12 分片 `spawnInstance` 末尾 typeof 守卫幂等启动；周期工作一律 `setTimeout` 自续约（结算即清句柄并 `unref`），不新增 interval（statusRotator 切片计数契约）；1 秒 tick 链仅在有条目时存续，隐藏窗口被节流到约 1 分钟粒度属预期（fire 可能迟一个节流拍）。
- 换代（stale）/关闭即停：清定时器、断观察器、移除全部 chip 与在途发送等待。
- 无 body 级浮层、无样式表、无 scroll/resize 监听；`inject-main`、主进程、Python 零改动；诊断计数 `FATAL.cerErr`（+`cerErrLast` 最近异常串）。

## 9. 已知边界

- 宿主改版（testid、横幅结构、行协议、E2E 输入桥）会静默停用，不会误发。
- 只认 1302；其他错误码（网络错、模型不可用、内容审核等）不自动重发。
- 发送的是**新的**用户消息（v625 同通道），原失败轮保留在会话历史里；宿主自己的「编辑重发」通道（`editUserQuery`）未复用——它深藏于 React 组件闭包，无官方 DOM/桥入口。
- 重试发出的消息再次 1302 时按同节奏继续，预算耗尽静默停止（无 tooltip 状态行，v628 范围外）。
- 条目取到的原文在其存续期间不重读：同一横幅节点被宿主原地复用、跨过一次用户手动发送的极端场景理论上会重发旧文本；当前宿主手动发送会清错误态使横幅卸载，残余窗口极窄。
- 同 sid 出现两张横幅（分屏同会话）时条目跟随最后扫描到的横幅，第一张的 chip 不再保活；按 sid 去重是既有设计。
- 隐藏窗口定时器节流：倒计时显示与到点触发都可能迟滞约一个节流拍（≈1 分钟）。
- 滑动预算与发送认领按本地墙上时钟：时钟前跳会使旧发火记录提前出窗（真实一小时内可能略超 10 次）、后跳反向收紧；认领时间戳非法时按「无认领」放行并覆盖。影响有界（预算封顶与剪枝自愈），与限额续跑认领同式。
