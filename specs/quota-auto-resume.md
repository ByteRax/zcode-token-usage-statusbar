# 套餐限额恢复自动续跑（v603）

会话因 5 小时套餐限额中断（输入框上方出现宿主限额横幅 `data-testid="v4-session-quota-banner"`，文案含「限额将在 <本地时间> 重置」）时，记录该会话与重置时间；限额重置后自动在**同一会话**的输入框填入固定续跑文案并发送，仅一次。纯渲染端实现（`src/overlay/05-quota-auto-resume.js`，进程级分片、顶层零副作用），`inject-main.cjs`、主进程、快照协议、Python 零改动。

## 1. 开关与零足迹

- ⚙ 设置面板「ZCode 增强」分区**首位**「限额恢复自动续跑」行（class `zu-qresume`，v606 自「套餐额度」分区迁入——功能不依赖额度 chip 显示，不受 planQuota 特性门连带隐藏），纯渲染端偏好：localStorage `zusage3.autoResume`，**缺省关、仅显式 `"1"` 开**（与 `zusage3.ctxEnh`「缺省开显式 0 关」方向相反——本功能替用户发消息，默认必须关）。
- 关闭时零足迹：不挂 MutationObserver、不挂定时器、不读横幅、不发任何请求；已挂起的条目保留在 localStorage 但不参与对账与触发（重新开启后按 §6 重绑）。
- 切到关闭时立即停观察器与定时器链；再开启由 ⚙ change 分支调 `zuQarSetPref(true)` 重新武装。
- 移动端远控页（`mobileMode`）无宿主会话横幅，`zuQarBoot` 启动即退。

## 2. 中断记录（横幅 → 挂起条目）

- 进程级单例 `MutationObserver`（挂 `document.body`，childList+subtree，rAF 式 400ms debounce `setTimeout` 自续约——**不用 `setInterval`**，statusRotator 具名切片区段恒 2 处的契约）扫描 `[data-testid="v4-session-quota-banner"]`。
- 归属解析：从横幅向上爬祖先（≤8 层）找第一个包含 `[data-testid="v4-composer-input"]` 的节点为**会话区**（region）。爬到头没有输入框（如横幅出现在无 composer 的视图）→ 不记录。
- 会话身份：`region.closest("[data-session-id]")`（宿主自有属性，与渲染桥 scope 属性同节点）。**取不到 sid 一律不武装**（fail-closed：无法核对「到点时仍是同一会话」就不自动发送）。
- 重置时间：从横幅 `textContent` 正则解析 `限额将在 YYYY-MM-DD HH:MM:SS 重置`（允许 `T` 分隔），按本地时区折毫秒。解析失败不记录。
- 条目 `{sid, resetAt, recordedAt, region, attempts}` 按 `(sid, resetAt)` 去重（横幅持续在场会重复扫到）；同一 sid 已有挂起条目时以新 resetAt 覆盖（宿主改口）。
- **冷却**：sid 在 `lastFire` 后 30 分钟（`ZU_QR_COOLDOWN_MS`）内再出现横幅 → 只记录不武装（tooltip 不显示挂起态）。防「续跑立刻再次打满」的循环自动烧窗口。

## 3. 触发与恢复确认

- 到点 = `resetAt + 90s`（`ZU_QR_FIRE_BUFFER_MS`，覆盖宿主边界与秒级时钟偏差）。模块级 30s `setTimeout` 自续约链轮询到期条目（隐藏窗口被 Chromium 节流到 ≈1 分钟粒度属预期——续跑精度按分钟计；**有意不用 `createVisibleInterval`**：本功能的价值恰在窗口无人值守时触发）。
- **提前恢复检测（v607 引入、v609 修正）**：恢复不总在标定时刻（用户可用重置卡提前解锁）。挂起满 5 分钟（`ZU_QR_EARLY_MS`）后，到点前的每个轮询拍核对额度数据；**有匹配的 fresh 源且全部恢复**（percent≤90 或重置时刻前移；stale 源不参与）才提前走同一发送链，**仍然只发一次**。数据来源是额度链既有低频轮询（适配器源 TTL 5 分钟 + 主进程泵兜底，2026-12-05 起 TTL 10→5 分钟），恢复后约 ≤6 分钟内可检出，不新增任何请求——初版（v607）曾用 `quota-poke` 软刷新，实测 poke 只触达重置卡族、从不刷新适配器源，已撤。与到点路径的放行语义有意不同：**额度数据整体缺席、无匹配或全 stale 都不构成提前依据**（fail-closed）；到点路径维持宿主横幅时刻权威、无匹配按宿主时间放行。早发尝试**独立预算** 3 次（进程内，不落镜像、不烧到点预算），耗尽只停早发（`earlyDone`），到点路径预算重新计；到点分支以 `resetAt+90s` 为准，早发重试节奏（`earlyNext`）不会把条目提前算作到点。额度门关时无早发路径。
- **恢复确认（尽力而为）**：触发 `pluginRequest("quota-refresh")`（全源强刷，绕过 TTL 与软冻结），随后读进程级 `state.data.quota.sources[*].windows.fiveHour`：
  - 存在 `resetsAt` 与记录值相差 ≤15 分钟的窗口（即同一 5 小时窗）：其 `percent ≤ 90` 或 `resetsAt` 已前移超过记录值 5 分钟 → 判恢复；否则判未恢复。
  - 拿不到任何匹配窗口（额度源未配置 / 不支持 / 数据缺席）→ **按宿主横幅时间放行**（重置时间是宿主自己写的执行时刻，为权威依据；quota 确认只是防早发的冗余校验）。
- ⚙ 额度展示特性门（`planQuota`，镜像主进程 `quota_enabled`）关闭时，`quota-refresh` 是双重静默无操作——此时**跳过确认**直接按宿主横幅时间放行，不做 3 次空转误判。
- 多源同时匹配取 **AND**：横幅时刻只对应本会话实际套餐，别家账号源的窗口先恢复不构成早发依据；matched 只计 `status==="ok"` 且非 stale 的源（失败源保留的「最近成功」陈旧窗口既不确认也不否决，全部 stale 时按无匹配放行）。
- 判未恢复 → 重试：`+2min` 再刷再查，最多 3 次尝试（含首次）；3 次后放弃并标记 `gaveup`（tooltip 显示），不再自动触发。

## 4. 发送（复用 v108 兜底通道，门控全部前置）

发送前逐项校验，任一不过即按语义处置，**绝不残留草稿**：

| 校验 | 处置 |
|---|---|
| 会话切换：`region` 当前 `data-session-id` ≠ 记录的 sid | 丢弃条目（不跨会话发送） |
| `region` 已脱离文档 | 按 sid 重查一次窗格；查不到丢弃 |
| 实例桥未就绪：输入节点无 `__zcodeLexicalInputE2E` 或 `data-e2e-lexical-bridge !== "ready"` | 计一次尝试，`+2min` 重试；3 次后放弃 |
| 正在生成（region 内 `[data-testid="v4-stop"]` 可见——用户已手动续跑） | 丢弃条目（不重复打断） |
| 发送键缺失或 disabled | 计一次尝试，`+2min` 重试；3 次后放弃 |
| 草稿非空（`api.getText()` 去空白后非空） | 丢弃条目（绝不覆盖用户草稿） |
| 额度确认未恢复（§3） | 计一次尝试，`+2min` 重试；3 次后放弃 |

- 全部通过：`api.setText(续跑文案)` → `send.click()`；条目移除并写 `lastFire[sid]`。续跑文案 `L("继续刚才因套餐额度用尽而中断的任务。", "Continue the task that was interrupted by the plan usage limit.")`。
- **只发一次**：无论成功失败，条目到 3 次尝试或任一「丢弃」语义即终结，不存在自动重发循环；循环防护只靠 §2 冷却 + 本条。
- 发送成功后若同会话短时间内再出现限额横幅（续跑任务本身再次打满），按 §2 冷却只记录不武装。

## 5. 可见性（额度 chip tooltip 状态行）

- `quotaTipHTML(d, el)` 增加第二参（既有调用不变），`showQuotaTip` 传 chip 元素；分片导出 `zuQarTipLineFor(el)`：沿 el 祖先找挂起条目的 region，命中按状态追加一行 `zuRtRow`：
  - 挂起：`自动续跑 HH:MM`（到点时刻）
  - 已发送：`已自动发送继续 HH:MM`（随条目终结保留 30 分钟）
  - 放弃：`未确认额度恢复，已停止自动续跑`
- 纯文本拼接、常量经 `L()`，时间走既有 `qTime`；浮动面板与其它 tooltip 不显示。功能关闭或无条目时零输出。

## 6. 持久化与代际

- 挂起条目镜像 localStorage `zusage3.autoResumePend`（仅 `{sid, resetAt, recordedAt, attempts, nextTryAt}` 数组，≤8 条，DOM 引用不落盘；重试排程同步落盘，3 次尝试预算与下次尝试时刻跨热重载/重注入成立）。热重载/重注入后 `zuQarBoot` 读回：**只采纳当前文档里能看到对应限额横幅且 sid 匹配的条目**（横幅已消失/会话不在场的条目一律丢弃——fail-closed，不向看不见的会话自动发送）；`resetAt` 已过期超过 10 分钟的条目丢弃。
- 进程级定时器链与观察器以 `stale()`（00 分片 `MY_GEN`/`window.__zusageGen`）自愈：换代后旧链下一拍自停；DOM 不留本模块节点（无 body 级浮层，无需四处登记）。样式零新增（tooltip 行复用 `zuRtRow`）。

## 7. 边界与已知限制

- 横幅 `data-testid` 与文案是 ZCode v4 UI 事实，宿主改版即失效（fail-closed 不动作，不误发）。
- 用户点横幅上的「关闭」不取消挂起（关闭提醒 ≠ 放弃任务）；会话切换/关闭窗格、手动续跑且回复仍在进行、草稿非空——这些路径按 §3/§4 各自语义退出。
- **已知残余**：用户在到点前手动续跑且该轮**已完成**（到点时无进行中回复、草稿为空、额度已恢复）时，仍可能补发一条多余的「继续」；本版不追溯会话轮次（进程级分片拿不到跨窗格可信轮表），多余消息由会话上下文自然消化，接受该残余。
- 「继续」发出去之后任务是否真的继续由宿主会话上下文决定：本功能只负责把这一条消息在恢复后送进原会话，不追踪后续执行、不重试模型错误。
- 多窗口同开同一会话时，两个渲染进程各自读到同一份 localStorage 镜像；窗口 A 发送移除条目与窗口 B 读到条目之间存在理论竞窗，最坏结果是重复一条「继续」消息（与既有 `zusage3.*` 偏好跨窗语义同级别，接受并记录）。
- 独立验收方法：限额横幅无法随时刻画，真机用隔离实例向合成输入卡上方插入同 testid 横幅（横幅结构照宿主截图复刻），配合假桥/假发送键驱动 §3/§4 各分支；VM 回归见 `tests/overlay-quota-auto-resume.test.cjs`。

## 8. 回归清单

`tests/overlay-quota-auto-resume.test.cjs`（读分片源码 `readOverlayPart`）：文案解析、记录与去重、sid 缺失不武装、开关关零足迹、发送成功链、各拒绝分支（草稿/流式/发送键/桥未就绪/会话切换）、额度确认三态（恢复/未恢复重试/无数据放行）、3 次放弃、冷却、tooltip 状态行、localStorage 恢复只采纳可见横幅。VERSION 锁测试（`overlay-notes`/`overlay-substat`/`overlay-subagent-row`）随 v603 同批升号。
