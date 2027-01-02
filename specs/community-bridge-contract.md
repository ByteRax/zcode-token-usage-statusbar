# 社区讨论 · 跨进程通信契约（冻结稿）

本文冻结「社区讨论 / Community」功能的四参与方通信契约：请求与回执字段、错误码、超时、偏好 CAS 协议、视图工具白名单与时序反例。产品口径见 [community.md](community.md)；打开链现状证据见 ParallelGoal evidence/T006、宿主 API 见 T004、设置入口见 T005。行号引用以基线 v901（dbbd51c2）为准。

缩写：`inj`＝`plugins/zcode-token-usage-statusbar/inject-main.cjs`（受保护冷文件）；`dms`＝`domain-market-settings.cjs`（主进程业务域）；`ext`＝`extension-main.cjs`（扩展宿主）；`ov`＝`src/overlay/00-boot-state-i18n.js`。除本规格文件外本文不改任何代码。

---

## 1. 参与方与通道总图

| 参与方 | 进程 | 可用通道 | 禁区 |
|---|---|---|---|
| Overlay（含设置按钮、社区导航按钮） | 渲染进程 | ① `requestHostAction("nativeContext","open-ext-view",{viewId:"community"},done)`（ov:2183-2190 壳门控）；② 插件状态帧 `window.__zusagePluginState`（主进程 push，Overlay 只读合并） | 不读磁盘（含 preferences.json）；不自建公网服务；不发第二个 open 通道 |
| 主进程域 `domain-market-settings` | 主进程 | ① 既有入口 `handleOpenExtViewRequest([req, wc])`（inj:4327-4329 经 `domainInvoke("market-settings",…)` 进入）；② `deliverPluginRequest(wc, requestId, result)`（inj:2690-2696）回执发起窗口；③ 运行目录 HERE（inject-main.cjs 同目录，inj:67）原子文件 | 全部社区主进程逻辑只落本域文件；不改 `inject-main.cjs` / `main-supervisor.cjs`（受保护冷文件）；不广播给其他窗口 |
| 扩展 `extension-community`（含 `community-preferences.cjs`） | 扩展进程 | ① 既有运行目录监听转发 `emitRuntimeDirEvent(filename)`（ext:1368/1388）＋10s 轮询拍（ext:1367-1379）消费请求文件；② `await ctx.views.open("community", "app")`（LOCK.md 要求在 extension-main.cjs 字面直写）；③ `view.notify`＋`subscribeResource` 推送页面；④ 实例工具接收页面 `callTool`；⑤ 原子写 ACK 文件与 `ext-status.json`（ext:1248-1263） | 不新建第二个 fs.watch / 周期定时器（tests/extension-market.test.cjs:1533-1534 锁死各恰一个）；`views.register` 全插件仅一处；不向页面透传用户数据、路径、凭证 |
| 沙箱页面 `extension-view-community.js` | webview | 仅 `window.zcode.callTool / readResource / subscribeResource / openExternal`（T004 §4）。**`openExternal` 的契约是 `openExternal({ href })`**：宿主沙箱桥（`plugin-sandbox/aliasRuntime`）只读 `input.href` 再 `openLink({ url })`，只放行 http(s)——传字符串时 `href` 为 undefined、宿主按 invalid link 拒绝且桥自己吞掉错误，表现成「点了没反应」（2026-12-28 真机实证；`community-security-regression.test.cjs` 静态守卫钉死全分片的实参形状） | 不直接联网（CSP `connect-src 'none'`）；不接触文件系统；不向 Agent 暴露工具 |

四条架构硬约束（实现与评审共同遵守）：

1. 主进程侧社区逻辑全部在 `domain-market-settings.cjs`，经既有 `handleOpenExtViewRequest([req, wc])` 入口进入；冷文件零改动。
2. Overlay→主进程只走 `requestHostAction("nativeContext","open-ext-view",…)` 壳；不新增动作名。
3. 页面→扩展只走 `window.zcode.callTool`；扩展→页面只走 `view.notify`＋`subscribeResource`（T004 §4 通道）。
4. `preferences.json` 唯一写入者是扩展；Overlay 不读磁盘，只消费经 `ext-status.json`→插件状态帧的最小布尔投影（§5.3）。

---

## 2. 打开请求（社区专有文件族）

### 2.1 目录与命名

- 目录：运行目录 HERE（inject-main.cjs 同目录；生产 `~/.zcode/zcode-token-usage-statusbar`，dms:634 只 `fs.mkdirSync(HERE)`）。
- 请求文件（per-ID，照 assets 家族先例 inj:3416-3417/3428）：
  - 名：`community-req-<seq>-<requestId>.json`
  - `seq`：主进程内存单调序号，12 位零填充（assets 先例 `String(++n).padStart(12,"0")`，inj:3655）
  - `requestId`：主进程生成 32 位小写十六进制（`randomBytes(16).toString("hex")`，inj:3654）
- ACK 文件：`community-ack-<requestId>.json`（同先例 `assets-ack-<requestId>.json`，inj:3555）。
- 命名空间与既有单槽 `ext-open-request.json` / `ext-open-ack.json`（ext:16-17）完全分离：互不覆盖、互不认领。session／grant 链继续用单槽，community 链只认自己的前缀；扩展消费端按文件名前缀过滤（经既有 `emitRuntimeDirEvent` 的 filename 参数，ext:1388），不扫描单槽。

### 2.2 请求 JSON 形状

```json
{
  "v": 1,
  "requestId": "9f2c…32 位 hex",
  "seq": "000000000042",
  "createdAt": 1766800000000,
  "ttlMs": 15000,
  "windowKey": "3",
  "overlayRequestId": "zusage-3-12",
  "viewId": "community"
}
```

| 字段 | 类型 | 生成规则 |
|---|---|---|
| `v` | number 常量 1 | 协议版本；非 1 视为不合规请求（不派发、不回执） |
| `requestId` | string `/^[0-9a-f]{32}$/` | 主进程每次受理新生成；文件名与 ACK 匹配键 |
| `seq` | string 12 位数字 | 主进程单调递增，启动从 1 起（不回绕；assets 先例 inj:3440） |
| `createdAt` | number（ms） | 写盘时刻 `Date.now()`；有效期起算点 |
| `ttlMs` | number 常量 15000 | 固定值，消费端与容量清扫都读它（inj:3526 同法） |
| `windowKey` | string | `String(wc.id)`（assets 先例 inj:3657）；仅用于扩展侧同窗归并，不是 OS 句柄 |
| `overlayRequestId` | string 1..120 | 原样复制 Overlay 的 requestId（ov:2176 `zusage-<gen>-<seq>`）；deliverPluginRequest 上限 120 字符（inj:2693） |
| `viewId` | string 常量 `"community"` | 语义冗余字段，便于人工与日志辨识 |
| `issue` | number，1..2147483647 的整数（**可选**，T073 更新日志关联） | 仅当 Overlay 从更新日志卡片携带本仓帖定位时出现；主进程只放行正整数并原样写入请求文件，缺省／不合法时该键不出现（请求体与增补前逐字节相同） |

除上表键外不得携带其他键（严格对象，assets 同规 inj:3478-3484）。**Overlay 的 requestId 与文件 requestId 的对应就靠 `overlayRequestId` 字段保留**——回执路由用它，不再像现状那样两者无对应（dms:638）。

### 2.3 写入与清理

- 原子写：`.<name>.tmp.<pid>.<ts>[.<attempt>]` 独占创建（flag `"wx"`，撞名换名重试 ≤3 次）→ `renameSync`（assets 先例 inj:3493-3499、dms:654-667）。
- TTL：15s。扩展消费端拒绝 `Date.now() - createdAt > ttlMs` 的文件；主进程容量清扫按同式逐出。
- 容量上限：请求文件 32 个（`community-req-*` 计数）。已满先逐出「已过期或已有对应 ACK」的（inj:3514-3536 同法），仍满则回 `{ok:false, error:"busy"}`，不落盘。
- 启动清理：主进程域激活时删除上一代遗留的 `community-req-*.json` / `community-ack-*.json`（正则白名单内才删，其他文件不碰；assets 先例 inj:3442-3459）；只清 `.<name>.tmp.` 开头的本域半成品。
- 运行期清扫：不新增定时器；主进程在每次受理 community 请求时顺带清扫 mtime 超 60s 的 ACK（assets 同法 inj:3501-3510）。

### 2.4 窗口路由规则

- 主进程永远只对**发起请求的那个 wc** 回执（`deliverPluginRequest(wc,…)`，inj:2690-2696 已自带 `wc.isDestroyed() / isLocalHostPage / requestId 长度` 防御）。绝不遍历窗口广播写操作。
- wc 不可识别（已销毁、非本地宿主页、非主窗口态）：丢弃该请求，不落盘、不回执（assets 同法 inj:3622）——回执无目标时任何写盘都是孤儿。
- Overlay 侧壳门控不变：`!mobileMode && feature==="nativeContext" && action==="open-ext-view"` 不过即 `done({ok:false,kind:"unsupported"})`（ov:2183-2190），本契约不改它。
- 扩展侧消费端按 `windowKey` 做同窗归并登记（§4.3），不按 windowKey 路由打开（打开本身是宿主单例聚焦，§4.2）。

---

## 3. 三阶段回执

### 3.1 accepted（文件落地）

- 产生者：主进程域，`renameSync` 成功后立即 `deliverPluginRequest(wc, overlayRequestId, {ok:true, phase:"accepted", requestId})`；T073 起，请求携带合法 `issue` 时 accepted 回执带 `issue` 回显（Overlay 据此识别「主进程不认 issue 字段」的旧主进程并明示退回原帖），不带 issue 的回执形状不变。
- 消费者：Overlay 的 `done` 回调（第一次调用）。语义仅「请求已受理落盘」，不表示页面已打开。
- 与现状差异：现状 `ok:true` 即终态（dms:641）；本契约起 `ok:true` 必带 `phase`，Overlay 以 `phase` 区分阶段，同一 requestId 的 `done` 可能被调用多次（§3.4）。

### 3.2 opened（视图打开结果）

- 产生者：扩展。`await ctx.views.open("community","app")` 成功后写 `community-ack-<requestId>.json`；失败也必须写（修现状「app 视图失败无 ACK」缺口，ext:1330-1339）：

```json
{ "v": 1, "requestId": "9f2c…", "ok": true, "ready": false, "ts": 1766800000123 }
{ "v": 1, "requestId": "9f2c…", "ok": false, "error": "host-unavailable", "ts": 1766800000456 }
```

- ACK 校验（主进程）：`v===1`、`requestId` 与自己文件名逐字相等、`ok` 为布尔、失败时 `error` 在 §3.5 枚举内；不合规按「没有 ACK」继续等（assets 同法 inj:3537-3550）。读到即删该 ACK 文件。
- 消费者：主进程有界等待（§3.6）拿到 ACK 后第二次 `deliverPluginRequest`：`{ok:true, phase:"opened"}` 或 `{ok:false, error:<枚举>}`。主进程匹配在途记录并清理，**不能只写 ACK 不回执**（BRIDGE.md 明文）。

### 3.3 ready（页面就绪）

- 产生者：沙箱页面初始化完成后调用本实例绑定工具 `callTool("community_ready", {ready:true})`（工具只在实例内有效，T004 §7）；扩展登记该实例 ready。回执 `{ok:true, ready:true, viewId, version?}`：宿主提供 `ctx.extension.version` 时带 `version`（字符串、至多 32 字符），页面据此生成新话题的环境签名与「系统 · v版本」预览标签（参考项目 `buildLocalEnvLabel` 的版本来路）；宿主没给就不带该键（旧宿主／夹具形状不变），页面把版本记 unknown。
- 关联：按窗口、实例、代次（§4.1）。ready 不单独走文件、不单独回执 Overlay——若 ready 发生在 `views.open` 返回之前（tab 复用聚焦旧实例的常态），扩展把它折进 opened ACK 的 `"ready": true` 位。
- 语义边界：未确认 ready 只表示「未确认」，UI 显示「已打开、就绪确认中」，**不得把网络断开或限流当作页面打不开**（BRIDGE.md）。ready 超时不产生错误。

### 3.4 回执匹配与多次调用

- 匹配链：Overlay `requestId` ↔ 请求文件 `overlayRequestId` ↔ ACK 文件 `requestId`（主进程文件 id）↔ view 实例（扩展内存映射）。
- Overlay 的 `done` 回调对同一 requestId 可能收到多次：第一次 `phase:"accepted"`，随后终态 `phase:"opened"` 或错误。Overlay 必须保留请求记录至终态；后到终态覆盖前态；终态后到达的任何回执只记日志，不再驱动 UI、**不抢焦点、不误报**。
- 主进程在途登记照 assets：`Map<wcId, {requestId, overlayRequestId, cancelled}>`；同窗新请求把旧登记置 `cancelled` 并立即给旧请求回 `{ok:false, error:"superseded"}`（终态），等待循环按 cancelled 退出不再回执（inj:3639-3667 同法）。

### 3.5 opened 错误枚举

| error | 含义 | 触发条件 |
|---|---|---|
| `not-declared` | 清单未声明视图 | 宿主 `views.register`：未声明即抛（T004 §3，extensionContext.ts:192-208） |
| `invalid-input` | 注册形状非法 | 同上；或 ACK/请求对象键集校验失败 |
| `disposed` | 扩展已停用 | 插件 deactivate 后请求仍被消费 |
| `host-unavailable` | 无监听窗口 | 跨窗打开但宿主无扩展窗（viewRelay.ts:255-257） |
| `internal` | 宿主回执链失败 | viewRelay 回执失败兜底（viewRelay.ts:277）；或主进程等待内部异常 |
| `busy` | 容量满 | 请求文件达 32 且无可逐出（§2.3） |
| `unsupported` | 白名单未放行 | 两个白名单任一未含 community 的旧版本插件/主进程组合 |
| `timeout` | ACK 等待超时 | 主进程 12s 等待窗内未读到合规 ACK（§3.6） |
| `superseded` | 被同窗新请求归并 | 500ms 合并窗外的同窗重复点击（§3.4） |
| `open_failed` | views.open 抛出且无宿主错误码 | 兜底码（ext:1332 同名先例） |

Overlay 对 `unsupported` 与旧主进程 `unknown action:…`（inj:4431-4434 兜底）都给明确解释与「访问原帖」选项，不自动外跳、不自动重试（BRIDGE.md）。

### 3.6 超时常量表（假时钟验证对象）

| 常量 | 值 | 起算点 | 到期表现 |
|---|---|---|---|
| 合并窗（Overlay） | 500ms | 第一次点击 | 窗内再点击合并进在途，不发新请求 |
| 等待提示（Overlay） | 1.5s | 第一次点击 | UI 出现「正在打开社区讨论…」 |
| `OPEN_REQ_POLL_MS`（扩展，既有） | 10s | 扩展激活 | fs.watch 漏事件时的兜底消费节拍（ext:27），不改 |
| 主进程 ACK 等待上限 | 12s | 请求文件 rename 完成 | 回 `{ok:false, error:"timeout"}`（终态），删除在途登记；12s＞10s 轮询兜底最坏时延，且＜18s 留出 Overlay 余量 |
| 请求有效期 `ttlMs` | 15s | `createdAt` | 扩展丢弃过期请求；主进程容量清扫逐出（`STALE_OPEN_REQ_MS`＝15000 同值，ext:24，不改全局常量） |
| Overlay 等待上限 | 18s | 第一次点击 | 等待 UI 结束并提示未确认；此后到达的 opened 只记日志，不抢焦点不翻状态 |
| ACK 文件清扫 | 60s | ACK mtime | 主进程顺带删除未读走的 ACK（assets 先例 ASSETS_ACK_TTL_MS，inj:3420/3501-3510） |

监听清理：重复退出（deactivate）、重载（热更换代）、超时三条路径都必须注销运行目录订阅、清空在途 Map、不再回执（复用 05-sidebar-archive-button.js:361 清理模式；assets 的 `reg.cancelled` 即同款语义）。

---

## 4. 实例与代次

### 4.1 关联模型

- view 实例 id：宿主每次 open 新建实例 id（T004 §3，viewRelay.ts:146）；DOM 侧 `data-extension-view-id / -phase / -gen / -instance`（T004 §4）。扩展拿不到 open 的返回实例 id——映射由 ready 工具的实例上下文补齐（§3.3），拿不到实例上下文时按「该 windowKey 最近一次 open 的实例」归属（开放问题 §10.3）。
- 窗口：`windowKey = String(wc.id)` 只在请求文件与扩展归并登记中使用。
- 代次 `gen`：两处。① Overlay 注入代 `MY_GEN`（ov:2176，热更换代），嵌在 `overlayRequestId` 里；Overlay 侧 `stale()` 自卫（11:253 先例）丢弃旧代回执。② 宿主渲染代 `-gen`（DOM 属性），仅诊断用，不进协议字段。

### 4.2 已存在活实例

- 同窗口重复 open：宿主标签复用聚焦（tab id 固定 `extension-view:<全局viewId>`，T004 §3），不重建、不清草稿、不丢滚动位置。因此 opened ACK 仍为 `ok:true`（聚焦成功），`ready:true`（页面早已初始化）。FIX-011 起就绪归属三态：恰一个存活实例时沿用上述判定；多个存活实例且本次没有新实例时归属 `unknown`，按「未确认」记 `ready:false`，不拿任意存活实例代答。
- Overlay 500ms 合并＋在途复用覆盖高频双击；合并窗外的第二次点击走 §3.4 归并（superseded 旧、新请求聚焦）。

### 4.3 ready 早于 opened

- tab 复用时页面已 ready 而 `views.open` 尚未 resolve：扩展在 ready 登记命中时直接把 opened ACK 写成 `ready:true`，不等待第二次 ready 事件（同 §4.2 的三态限定：多存活实例且无新实例＝`unknown`→`ready:false`）。
- 纯新开时序（ready 晚于 opened）：ACK 先 `ready:false` 发出；ready 到达后仅更新扩展内存态与页面内状态，不再改已发出的回执。

### 4.4 停放与注销

- 页面被停放（`[data-sandbox-page-parking]`，实例保活，T004 §4）：视为已打开、ready 保持 true；不因停放发错误、不强制重开（BRIDGE.md：用户已去其他页面时不强制重开设置）。
- 关闭实例（关标签 → dispose → `onDidClose`，T004 §3）：扩展注销该实例的 ready 登记、代次映射，取消该实例名下无订阅的工具请求（spec community.md §8 去重与取消条款）；不触碰 preferences.json。

---

## 5. 偏好协议

### 5.1 文件与读语义

- 路径：`<ctx.extension.dataPath>/community/preferences.json`；唯一写入者扩展（`community-preferences.cjs`）；原子替换（tmp＋rename，同 §2.3）。
- 读：文件缺失 → `{sidebarVisible:false, revision:0, leftCollapsed:false}`。JSON 解析失败、`sidebarVisible` 非 boolean、`revision` 非非负整数 → 同样按该默认副本处理（缺字段／损坏／字符串 `"false"`／数字 `1` 一律隐藏，community.md #7）；`leftCollapsed` 非 boolean 按键归 `false`（T071）。未知字段兼容保留。
- 首次写即以此默认值为 `expectedRevision` 起点。

### 5.2 CAS 写协议（工具 `community_settings` 承载）

请求：

```json
{ "expectedRevision": 0, "sidebarVisible": true, "confirmed": true }
```

可选第四键 `leftCollapsed`（boolean；T071 起左列收起，缺省＝保持原值，无原值按 `false`）。成功（`expectedRevision` 与当前一致 → 覆盖写并 `revision = expectedRevision + 1`）：

```json
{ "ok": true, "revision": 1, "sidebarVisible": true, "leftCollapsed": false }
```

字段级 patch 形态（FIX-003）：请求恰含三键 `expectedRevision`／`confirmed`／`patch`：

```json
{ "expectedRevision": 0, "confirmed": true, "patch": { "leftCollapsed": true } }
```

`patch` 为非空普通对象，键仅 `sidebarVisible`／`leftCollapsed`（值均 boolean）；顶层 `sidebarVisible`／`leftCollapsed` 与 `patch` 互斥（同时出现即 `invalid_input`），空补丁、未知键、危险键、非布尔一律 `invalid_input` 零写；`confirmed` 仍须为 `true`。成功／冲突回包与整对象形态同形；服务端只合并传入字段，未传入字段与未知字段原样保留（防覆盖另一写者已成功的字段）。页面侧两个写者（导航开关、列表折叠）自 FIX-004 起只发各自的字段。「读→合并→改名」临界区由同目录 `.preferences.lock` 跨进程互斥（FIX-014：wx 独占创建＋pid/ts、有界等待、死 pid／超龄接管）。

冲突（当前 revision 大于 expected）：

```json
{ "ok": false, "error": "conflict", "current": { "sidebarVisible": true, "revision": 3, "leftCollapsed": false } }
```

- 冲突后重读，以 `current` 为准回同步 UI（单次 reconcile，不做自动重写循环）；页面侧自 FIX-004 起在校准后对仍有效的意图至多重放一次（同字段新意图优先），仍冲突则停。
- 「恢复默认」动作＝写 `{sidebarVisible:false}` 且同样递增 revision（跨窗口保证旧帧被更高 revision 淘汰）。
- 写失败保留旧值；不记录任何账号凭证（community.md §6）。

### 5.3 扩展→Overlay 最小布尔投影（现有受控桥，T025 落地后的实际链路）

写（扩展侧）：`community_settings` 写成功后，挂载模块经 `onPreferencesChanged` 回调 `extension-main.cjs` 的 `communityPreferencesChanged()`，重写它本来就在写的 `ext-status.json`（原子替换；零补丁模式下 `writeExtStatus` 照旧拒绝落盘），帧中带 `community` 键：

```json
{ "v": 1, "community": { "sidebarVisible": true, "revision": 1, "leftCollapsed": false }, "ts": 1766800000123, "…既有键不变" }
```

挂载模块缺席或读失败时 `community` 为 `null`（主进程按「无投影」处理，不用低值覆盖浮层已有的更高 revision）。弹幕控制、快捷弹幕绑定等其余偏好与侧栏偏好同文件但不在投影里，写入不触发本回调。不改 `inject-main.cjs`／`broadcastPluginState()`：主进程整帧从不携带 `community` 键。

读与推送（全部复用 `domain-market-settings.cjs` 既有行情配置监听，零新定时器、零新监听）：

1. 既有 watcher 把 `ext-status.json`（含 `.ext-status.json.tmp.*` 临时件）纳入观察；去抖窗口里的来源记为 `market`／`ext`／写路径直调三态（`zuMarketWatchReason`）。
2. `zuMarketPushFrame()`：只有 `ext-status.json` 变了而投影未变 → 不推（零足迹）；投影在场才在帧里带 `community:{sidebarVisible,revision}`（形状严格：布尔 `sidebarVisible`＋非负安全整数 `revision`，其余键一律不透出），经 `pushPluginState` 推到每个 webContents（`__zusagePluginUpdate`，与 `marketSettings` 同一推送面）。投影缺失／损坏 → 帧里不带键，既有帧形状不变。
3. `market-config-get` 回包在投影在场时附带 `community` 键（供浮层启动只读，见 §5.4）；旧主进程回包没有该键。

Overlay 合并（00 分片持久槽 `state.communityPref`）：三路来源统一「只接受严格更高 revision」——① 业务域分帧 `s.community`（01 分片 `__zusagePluginUpdate` 消费）；② 实例首次就绪且槽空时只读一次 `market-config-get`；③ 热更换代时从上一代留在 `window.__zusagePluginState` 的投影按形状收敛种子，导航不闪隐。整帧推送是整帧替换语义，01 分片在替换前把槽值回填进替换帧，保证投影恒等于槽；槽的真实变化经既有整帧 diff 触发实例 `syncUpdate`（T027 在那里挂导航）。缺失／损坏／类型错误 → 隐藏。

投影内容只有布尔与 revision：不传用户数据、路径、凭证（BRIDGE.md 明文）。

#### 5.3.1 可选未读键（T066 增补）

写（扩展侧）：`community.unreadRemind` 与 `community.unread` 是两个**可选布尔键**，只在值为 `true` 时出现。`unreadRemind:true`＝「未读提醒」开关开启——开启期间**恒带**（无论有无未读）；`unread:true`＝开关开启且确有未读。开关关（或缺省、旧扩展）时两键全省略——缺省帧形状与 T066 前逐字节相同（零足迹）。

- `unreadRemind:true`＝「未读提醒」开关开启（开关开启期间投影恒带此键，无未读也带——它是页面侧 67-unread 的开关同步位）。开关按账号存 `<dataPath>/community/local/<身份编码>.json` 顶层 `unreadRemind`（community-local.cjs，T066；缺省关、只认字面量 true），读写走 `community_local` 工具的 `unreadRemind` 动作（本地布尔上次写胜，无 CAS）。
- `unread:true`＝开关开启且确有未读。未读口径（specs/community.md §8「数据只来自本地」）：扩展侧缓存身份视图缺省首屏列表键 `list:all:updated:1:50` 的条目里，本地 read 表没有该帖、或 read 时间戳早于条目 `updatedAt`——**零额外网络**（不为未读发任何请求，静态守卫＋开关开／关请求计数逐帧相等钉住）；无新取数工具。
- 重算只在事件点：`community_list` 成功回包、`community_local` 本地变更（markRead／touch／清除／开关）、`community_login`、activate（每代初算）。值变化才重写 `ext-status.json`（经既有 `onPreferencesChanged` 链）并 `view.notify` 既有状态资源 `ui://zcode-token-usage-statusbar/community/state`（页面侧 67-unread 订阅，零新通道）。

revision 规则：**未读变化不递增 revision**（revision 只属偏好 CAS，见 §5.2）；扩展同 revision 重写 ext-status 后，域侧把「同 revision 且 unread 翻转」的帧照常推给浮层，Overlay 槽合并（00 分片 `zuCommunityPrefMerge`）按「同 revision 只刷新未读位＋直达实例通知」消费——既有「只认严格更高 revision」对偏好布尔不变，未读位不被「低 revision 丢弃」规则吞掉（低 revision 帧整帧忽略，含未读位）。

### 5.4 Overlay 启动时序（只读）

Overlay 启动 → 槽空时实例首次就绪后只读一次 `market-config-get`（每代至多一次；回包无 `community` 键 → 保持隐藏，不重试、不轮询）→ 之后投影变化由业务域分帧随 `ext-status.json` 的写入事件推送 → 出现／移除导航入口。Overlay 全程不读磁盘、不轮询；入口出现延迟受域监听去抖窗口约束（实机表现见 §10.2）。

---
## 6. 视图工具白名单

工具只在本视图注册的实例内有效，不暴露给 Agent（T004 §7）。仓库目标固定为常量 `ByteRax/zcode-token-usage-statusbar`，**不是工具参数**。

读（限流独立计数，30 次/分钟突发 10；2026-12-28 用户裁决对齐参考项目——参考读链无本地自限流，桶只兜底匿名额度，不许挡住打开帖子的扇出 ≤6 笔）：

| 工具 | 输入 schema 要点 |
|---|---|
| `community_list` | `{state?:"all", sort?:<"updated"|"created"|"comments">, page?:positiveInt≤500, perPage?:∈{25,50,100}}` 严格对象无多余键 |
| `community_detail` | `{issue:<positiveInt>}` |
| `community_comments` | `{issue:<positiveInt>, page?:positiveInt, perPage?:≤100, includeReview?:boolean}` |
| `community_activity` | `{limit?:positiveInt≤100}` |
| `community_preferences` | `{}`（读投影缓存） |
| `community_ready` | `{ready:true}`（§3.3，只读登记） |

写（独立白名单动作，限流独立计数，建议 10 次/分钟；**不自动重试**——网络失败仅提示手动重试）：

| 工具 | 输入 schema 要点 |
|---|---|
| `community_settings` | `{expectedRevision, sidebarVisible, leftCollapsed?:boolean, confirmed:true}`（§5.2；T071 起 `leftCollapsed` 可选，缺省＝保持原值）或 `{expectedRevision, confirmed:true, patch:{sidebarVisible?:boolean, leftCollapsed?:boolean}}`（FIX-003 字段级形态，恰三键、与顶层字段互斥，§5.2） |
| `community_login` | `{action:<check|connect|disconnect>, confirmed:true}`；扩展侧固定参数调 `gh`（execFile 不经 shell） |
| `community_comment` | `{issue:<positiveInt>, body:<1..8000 字符>, confirmed:true}`；正文经后端第二道敏感串闸（命中回 `sensitive`，与话题链同口径，弹幕同此工具） |
| `community_reaction` | `{issue:<positiveInt> 或 commentId:<positiveInt>, content:"+1", confirmed:true}`（保留为 `community_reaction_add` 的别名，页面实际接线见 §6.2） |

明确拒绝（任一命中即 `invalid_input`，不落盘不外发）：任意文件路径、API URL 或 URL 参数、shell 命令、可执行内容（HTML/脚本标签按 §9 白名单渲染器隔离）、`confirmed !== true` 的写操作、仓库参数不为常量值。2026-12-28 参考对齐：快捷弹幕目标＝页面常量「综合讨论厅」帖号（`ZC_QK_HALL_ISSUE`），不再读取 `quickIssue` 偏好（community.md §8）。

---

### 6.1 工具增补（2026-12-27，T047／T048／T049 落地后的冻结增补）

T047（新话题）、T048（回复·先查再重试）与 T049（编辑器）在 §6 白名单之外各需要一个工具，登记如下；语义与校验仍归扩展侧模块（community-write.cjs／community-auth.cjs），本节只冻结工具名与输入形状：

| 工具 | 读／写 | 输入 schema 要点 | 模块 |
|---|---|---|---|
| `community_topic` | 写 | `{title:<2..200（仅标题路径，即正文为空）｜3..200，无控制字符>, body?:<空或 3..15000，无 NUL>, category?:<"feedback"|"feature"|"bug"|"discussion">（缺省 feedback）, confirmed:true}`（T070/A3，2026-12-29 参考对齐）；服务端第二道敏感串闸（标题与正文都查，命中回 `sensitive`，次序在 confirmed／连接之后、长度之前）；发布时给标题加分类前缀 `[Feedback]`／`[Feature]`／`[Bug]`／`[Discussion]`（已以 `[…]` 开头不重复，合并后截 200）；成功 `{ok:true, number, html_url|null, title:<加前缀后的最终标题>, category}`；失败带回 `draft:{title, body}`；超时／回执不可读 → `unknown_outcome`（页面须先刷新列表确认，禁止自动重发） | community-write.cjs `createTopic` |
| `community_comment_verify` | 读 | `{issue:<positiveInt>, body:<1..8000>, since:<ISO，now-24h..now>}`；返回 `{ok:true, posted:true, comment}｜{ok:true, posted:false, scanned}｜{ok:false, error}`；只在 `unknown_outcome` 后由用户点击「先查是否已发出」触发 | community-write.cjs `verifyCommentPosted` |
| `community_topic_verify` | 读 | `{title:<string>, since:<ISO，now-24h..now>}`（严格键）；返回 `{ok:true, posted:true, topic}｜{ok:true, posted:false, scanned}｜{ok:false, error}`；话题链「先查再重试」（RaxBox 改名 R2，2027-01-01）：`community_topic` 回 `unknown_outcome` 后按「当前已连接身份 login＋标题（含分类前缀剥离）」在最近 issues 里只读核对草稿话题是否已发出，只在用户点击「先查是否已发出」时触发；读操作无副作用、不占写闸、不需要 confirmed，结果只驱动页面「待确认」浮层，**绝不自动重发话题** | community-write.cjs `verifyTopicPosted` |
| `community_status` | 读 | `{}`；返回 `{ok:true, inFlight:boolean, inFlightType:null|"topic"|"comment", auth:"unknown"|"guest"|"connected"}`；供页面把两处发布按钮同时置为禁用（写入共用一把在途闸，页面不得用轮询探测） | community-write.cjs `status` ＋ community-auth.cjs `status` |

读写分开限流、写入不自动重试、`confirmed:true` 门禁与「绝不接受任意路径／API URL／命令」的拒绝清单对增补工具同样生效。`community_topic` 与 `community_comment` 共用在途闸：任一写在途时另一笔回 `busy`。

### 6.2 工具层接线与读链语义（2026-12-27，T020 落地）

扩展侧 `extension-community.cjs` 注册的视图工具全集恰为 35 件（不含 `community_reaction` 别名；测试白名单 `TOOL_NAMES`（定义在 `tests/extension-community.test.cjs`，不是实现里的标识符）字面 36 键，含 SPEC2 §5 增补的 `community_counts`、2026-12-29 增补的 `community_index`／`community_pr` 与 2027-01-01 增补的 `community_topic_verify`；多一个少一个都由 `tests/extension-community.test.cjs` 钉住）。数据、校验与 gh／https 调用全部在各服务模块，工具层只做入参严格化、限流闸、缓存回退、在途共享、代次丢弃与结果整形；**任何路径不抛**（异常一律收口为 `{ok:false,error:"internal"}`）。所有工具的输入都是严格对象：多余键、错类型、越界一律 `invalid_input` 且零请求。

| 工具 | 读／写 | 输入（严格键） | 落点 |
|---|---|---|---|
| `community_list` | 读 | `{state?:"all"｜"open"｜"closed", sort?:"updated"｜"created"｜"comments", page?:1..500, perPage?:25｜50｜100, refresh?:boolean}` | community-github `listIssues`（方向恒 desc）；T068：`refresh:true` 走条件刷新（`If-None-Match` 锚——304 续新鲜窗并回 `unchanged:true`、退避窗口内零请求直回缓存、仅 listRead 车道接锚） |
| `community_detail` | 读 | `{issue:<正整数>, withComments?, commentsPage?:1..500, includeReview?, refresh?}` | `getTopic`；`withComments` 时附带一页评论（`comments` 键为 `community_comments` 的完整回包或失败负载） |
| `community_comments` | 读 | `{issue, page?:1..500, perPage?:25｜50｜100, includeReview?, refresh?}` | `listComments`；端点类型（issue｜pull）由扩展侧已知的帖子分类给出，未知按 issue，`includeReview` 只在已知为 PR 时生效 |
| `community_activity` | 读 | `{limit?:1..100（缺省 30）, refresh?}` | 2026-12-28 参考对齐：**全仓最新评论**前 limit 条（`GET /repos/{o}/{r}/issues/comments?sort=created&direction=desc`，评论正文＋所属帖号 issueNumber，弹幕池数据源）；无缓存直读、开页恰一次（带身份豁免本地读桶）；refresh 入参保留但无缓存语义 |
| `community_search` | 读 | `{q:<去空白后 1..256，无控制字符，不得夹带 `repo:` 限定符>, state?:"open"｜"closed", page?:1..10, perPage?, refresh?}` | community-github `searchIssues`（契约见本节末；端点未就绪时回 `unsupported`） |
| `community_participation` | 读 | `{kind:"created"｜"commented"｜"mentioned", page?:1..10, perPage?:25｜50｜100, refresh?}` | T064：我的参与（我创建的／我评论的／提到我的）。查询串只由固定仓库限定符＋服务端 gh 登录名拼装（`author:`／`commenter:`／`mentions:`，**login 不接受任何输入**，页面无自由文本入口）；未连接 → `not_connected` 零请求、绝不回退匿名（页面据此显示登录提示与连接入口）；走 search 预算桶与 `participation` 独立车道（缓存键 `mine:<kind>:<page>:<perPage>`、焦点 `mine:<kind>`：切分页签换代丢弃迟到结果、翻页不换代）；缓存按身份隔离（账号切换不串数据），缓存负载不含登录名等身份数据；诊断日志的请求失败／延后条目带完整端点路径（含 `author:<login>` 公开限定符），不含凭据与响应体 |
| `community_pull_entry` | 读 | `{issue:<正整数>}`（严格键，无 refresh——取数只由打开 PR 详情这一手势驱动） | T071：PR 入口块取数（基线/源分支、变更文件数＋增删行数＋提交数、评审摘要）。走既有读链通道：缓存键 `pullentry:<n>`、与详情同 `topic` 车道（切帖换代丢弃迟到结果）、按身份隔离缓存、同键在途共享；每次打开至多两笔请求（`GET /pulls/<n>`＋`GET /pulls/<n>/reviews?per_page=100`），缓存车道已有即复用（重复打开零请求）。链接只由常量＋正整数＋白名单 ref 拼装——**绝不透传 API 回包里的任何 URL 字段**；「查看变更」恒为 `…/pull/<n>/files`；「比较页」仅同仓 PR 且两个 ref 过白名单（拒 `..`、拒以 `-`／`.` 开头）时给出 `…/compare/<base>...<head>`，跨仓 PR 只给「查看变更」。失败整块结构化返回，页面降级文案、不自动重试；本工具零写端点（无 fork／提交／建 PR 语义） |
| `community_index` | 读 | `{action:"load", page?:1..200, force?:boolean}` 或 `{action:"sync"}`（严格键；`sync` 严格零参） | B-A（2026-12-29 参考对齐参考项目全仓索引）：全仓索引的取数与增量同步。建索引＝issues 车道 `state=all&sort=updated&direction=desc&per_page=100` ≤25 页＋pulls 车道同参 ≤15 页（只取 PR 元数据 draft／merged／mergedAt／baseRef／headRef，与 `enrichPullStates` 的 `pull` 产物同形状、按 number 并进 issues 条目——不再有「每页 ≤30 次 PR 详情补查」）；条目形状与 `community_list` 完全一致（同一套 decorate／merge 函数），排序＝updated 降序稳定序。**每页每车道各存 ETag**，所有刷新走条件请求（304 不计服务端限额）：`force` 逐页带 `If-None-Match`（304 该页保留＝只重取变更页，全部 304 回 `unchanged:true`）；增量 `sync` 的 `since` 取**索引内最大 updated_at 向前推 30 秒**（截整秒——无变更时 URL 逐字稳定 → ETag 命中 304 → 零额度消耗），issues ≤5 页＋pulls 第 1 页；触顶（5 页取满）或游标丢失 → 整库重建回 `reloaded:true`。索引驻留扩展进程内存（按身份隔离）并持久化进 community-cache（键 `index:snapshot`）：重启后首次 load 先回 `source:"cache"` 的快照（`fresh:false` 表示过期，页面紧接 force 刷新）。写后 `invalidateAfterWrite` 使索引标脏——下一次非 force load 先做一次增量同步（`sync` 本身不受最小间隔限制）；成功的 load／sync 之后调 `refreshUnread()` 并把前 50 条喂进 `list:all:updated:1:50` 缓存键（未读状态机维持）。回包 load：`{ok, action:"load", page, pageSize:200, pageCount, total, items, counts:{all,issues,prs,open,closed}, fetchedAt, cursor, truncated, complete, source, fresh, reloaded?, unchanged?, degraded?, auth, identity, identityKey}`；回包 sync：`{ok, action:"sync", changed, removed:[]（恒空）, unchanged, reloaded, cursor, fetchedAt, counts, truncated, complete, source:"network", auth, identity, identityKey}`；失败与读链同口径（`readFailure`；有快照时保留缓存并带 `degraded`）。`truncated:true`＝索引不完整（issues 触 25 页上限），页面提示并把搜索交给 `repo:` 车道。受 `ghRead` 本地读预算约束（每笔工具调用 1 个读令牌；冷建可能要几十秒，页面侧已放宽到 60 秒兜底超时）。`community_list`／`community_counts` 原样保留（既有消费者与测试不动） |
| `community_pr` | 写 | `{head, base, title, body, checklistConfirmed?:boolean, confirmed:true}`（严格键；`base` 空＝`main`） | B-A（2026-12-29 参考对齐参考项目 `submitCommunityPr`）：在固定仓库创建 PR。校验次序（在途／confirmed／连接态之后）：① 标题 `[\r\n\0]` 折空格后 trim、3..200；② head ≤160、不以 `-` 开头、不含 `..` 与空白与反引号／`$`／`|`／`;`／`&`／`<`／`>`／引号／反斜杠、匹配 `^[A-Za-z0-9_.-]+:[A-Za-z0-9_./-]+$` 且冒号两侧非空（owner 不以 `-` 开头／结尾；branch 不以 `-`／`/` 开头、不以 `/` 结尾、不含 `//`）；③ base 空＝`main`、≤80、不以 `-`／`/` 开头、不以 `/` 结尾、不含 `..`／`//`；④ 正文 trim 后 3..15000；⑤ 敏感串第二道（标题／head／base／正文都查，命中回 `sensitive`）；⑥ 检查单：正文已有清单项（`/^\s*-\s*\[[ xX]\]\s+\S/m`）则原样，否则追加 `## Checklist` 三条缺省清单（`checklistConfirmed !== false` 勾 `[x]` 否则 `[ ]`），追加后长度上限放宽 20000。写入照 `community_topic` 写链模式：`ghWrite` 写预算、在途闸（`inFlightType:"pr"`）、请求体 `{title, head, base, body}` 只经 0600 临时文件（`--input`，标题正文绝不进命令行参数）、超时 kill／退出 0 回执不可读 → `unknown_outcome`、写后失效＋索引标脏。成功 `{ok:true, number, html_url, title}`（`html_url` 仅在恰为常量拼装的 `https://github.com/ByteRax/zcode-token-usage-statusbar/pull/<n>` 时给出，否则 null）；422 经一笔只读核对（`GET /pulls?head=<head>&state=open`）定性：命中同 head 开放 PR → `{ok:false, error:"write_failed", reason:"exists", existingNumber, existingUrl}`（URL 由常量＋正整数拼装，绝不取 API 回包字段），未命中 → `write_failed` |
| `community_counts` | 读 | `{}`（严格空对象，undefined／null 同空对象放行；任何键一律 `invalid_input`） | SPEC2 §5：筛选条分段计数。成功 `{ok:true, source:"network"｜"cache", fresh, counts:{all, issues, prs, open, closed}, fetchedAt, rateLimit}`；取数＝4 笔 `/search/issues`（`q` 只由常量拼装：`repo:<固定仓库> type:issue`｜`type:issue is:open`｜`type:pr`｜`type:pr is:open`，各 `page=1&per_page=1`，串行走 search 预算桶与客户端内部通道——路径逐字白名单，公开 request() 白名单不放宽）读响应体 `total_count`；**2026-12-28 真机定案**：原先读 issues／pulls 列表端点的 `Link: rel="last"` 页码当总数，但 GitHub 的 issues 列表端点在结果集大时只给 `rel="next"`（游标翻页）、不给 `last`，真机计数落成「全部 1／话题 0」，故改读搜索端点；`incomplete_results` 为真或 `total_count` 缺失／非法 → `bad_json` 整体失败；派生 `all=issues+prs`、`open`=issue open＋pr open、`closed=all−open`，负数钳 0。搜索索引有秒级延迟，刚建的帖子可能几秒后才计入（刷新一次即准）。缓存键 `counts`、TTL 取 community-cache 缺省 10 分钟；TTL 内回 `source:"cache"` 零网络，过期条目本次调用内自然重取（页面无需 refresh 语义）；请求池同键在途共享；任一笔失败整体回失败负载（§6.2 读链失败形状，页面隐藏计数），失败且缓存有数据回 degraded 缓存。入口 autoConnect 自动接入，带令牌走 tokenGetter，回包零令牌 |
| `community_preferences`／`community_ready` | 读 | `{}`／`{ready:true}` | §5.1／§3.3 |
| `community_settings` | 写 | `{expectedRevision, sidebarVisible, leftCollapsed?:boolean, confirmed:true}` 或 `{expectedRevision, confirmed:true, patch:{sidebarVisible?:boolean, leftCollapsed?:boolean}}`（FIX-003 字段级形态，恰三键、与顶层字段互斥，§5.2） | §5.2；T071 起可选 `leftCollapsed`（缺省＝保持原值）；写成功后经入口注入的 `onPreferencesChanged` 通知投影（§5.3，T025 接 ext-status） |
| `community_login` | 读／写 | `{action:"check"｜"connect"｜"disconnect", confirmed:true}` | community-auth；C51（2026-12-29 参考对齐）：`connect` 是低频用户动作、不再消耗写预算（写预算专供内容发布类写）。回包＝服务结果＋`{auth, identityKey, identity}`（身份键只由扩展侧给出，草稿隔离用） |
| `community_oauth` | 写（start／disconnect）／读 | `{action:"start"｜"poll"｜"cancel"｜"disconnect"｜"status", confirmed?}`（严格键；start／disconnect 硬闸 `confirmed:true`；C51 起 `start` 不再消耗写预算，与 `community_login` connect 同口径） | T061 OAuth 设备码授权（community-oauth.cjs）：GitHub Device Flow（GitHub CLI 公开 client_id 常量，`ZUSAGE_COMMUNITY_OAUTH_CLIENT_ID` 可覆盖且须过 `^[0-9a-f]{20}$`，只申请 `public_repo`）；`start`→`{ok, userCode, verificationUri, expiresIn, interval}`（sessionId 只留在工具层，`device_code` 只在模块内存）；`poll`→`pending`（含 slow_down +5s 退避，上限 30s）｜`authorized`（成功前先 `GET /user` 核身份）｜`denied`｜`expired`｜`network_error`／`timeout`／`busy`／`protocol` 等结构化结果；回包＝服务结果＋`{auth, identityKey, identity}` 供页面身份并入，**绝不携带 token／device_code**；token 只落 `<dataPath>/community/oauth.json`（0600、临时文件＋rename 原子写、字段最小化）；身份来源顺序＝OAuth 记录 > gh（community-auth 注入 oauth 依赖，已连接时零 gh 探测）；写链／上传链／读 transport 在有记录时走 Bearer 执行器（https 直连，零子进程），无记录时 gh 链逐字节不变；公开客户端无法代用户撤销服务端授权——`disconnect` 只清本地记录，页面文案引导 GitHub Settings → Applications |
| `community_status` | 读 | `{}` | `{ok:true, inFlight, inFlightType:null｜"topic"｜"comment"｜"pr"｜"reaction"｜"comment_edit"｜"comment_delete", auth, identityKey, identity}`；零 gh 调用 |
| `community_topic`／`community_comment` | 写 | §6.1／§6 | community-write；服务端限流回喂闸门，失败带回 `draft`，不自动重试 |
| `community_comment_verify` | 读 | §6.1 | community-write `verifyCommentPosted`（消耗读预算；不需要 confirmed） |
| `community_topic_verify` | 读 | §6.1 | community-write `verifyTopicPosted`（消耗读预算；不需要 confirmed；不占写闸） |
| `community_comment_edit` | 写 | `{commentId:<positiveInt>, body:<1..8000>, expectedBody?／expectedUpdatedAt?:<string>（快照至少其一）, confirmed:true}`（严格键） | community-write `editComment`（T072）：PATCH 前先 GET 单条核对，与打开编辑器时的快照不一致回 `conflict` 且零 PATCH（不覆盖别人的改动）；403→`forbidden`、404→`not_found`；超时 kill／maxBuffer／回执 id 不符→`unknown_outcome`（先查再重试：`community_comment_lookup`，不自动重发）；与话题／评论／Reaction 共用在途闸（`inFlightType:"comment_edit"`） |
| `community_comment_delete` | 写 | `{commentId:<positiveInt>, confirmed:true}`（严格键） | community-write `deleteComment`（T072）：`DELETE …/issues/comments/<id>`；204→`{ok:true,removed:true}`；404→幂等 `{ok:true,removed:false,error:"not_found"}`（已不在即已删除）；403→`forbidden`；超时 kill／maxBuffer→`unknown_outcome`（先查：lookup 查到已不在→按成功收尾，仍在→提示可重试）；共用在途闸（`inFlightType:"comment_delete"`） |
| `community_comment_lookup` | 读 | `{commentId:<positiveInt>}`（严格键） | community-write `readComment`（T072）：单条 GET；`{ok:true,exists:true,comment:{id,login,body,createdAt,updatedAt}}`｜404→`{ok:true,exists:false}`｜其余结构化失败；供编辑／删除 `unknown_outcome` 后「先查再重试」，不占写闸、消耗读预算 |
| `community_draft_get`／`set`／`drop` | 读／写 | `{key}`／`{key, title, body}`／`{key}` | community-write `createDraftStore`；**身份键只取 `auth.cacheKey()`，页面不传、无法伪造**；帖键 `new`｜`issue:<n>` |
| `community_reaction_list`／`add`／`drop` | 读／写 | `{issue}`｜`{commentId}`；`{issue｜commentId, content, confirmed:true}`；`{reactionId, confirmed:true}` | community-write `listReactions`／`addReaction`／`removeReaction`（T051）；与话题／评论共用一把在途闸 |
| `community_reaction` | 写 | 同 `community_reaction_add` | §6 原有工具名，保留为 add 的**别名**（页面 40-api.js 的 `ZC.api.reaction` 仍按此名调用） |
| `community_quick_issue` | 读／写 | `{action:"get"}`｜`{action:"set", issue:<positiveInt｜null>, confirmed:true}` | T056：快捷弹幕绑定的综合讨论帖（缺省 `null`＝未配置）。**2026-12-28 参考对齐：弹幕目标改为页面常量 `ZC_QK_HALL_ISSUE`，页面不再调用本工具**（服务端工具与 `preferences.json` 顶层 `quickIssue` 存储保留）；`set` 仍先经读链核对「存在、是 issue 不是 PR、未锁定」才落盘（失败不落盘：`not_found`／`invalid_input`／`locked`）；锁帖／不存在由发送回包报错（页面不再预检禁发） |
| `community_ui_prefs` | 读／写 | `{action:"get"}`｜`{action:"set", ui:{splitWidth?:<240..720 整数>}}`（严格键、非空补丁） | T045：响应式布局的列表／详情分隔条宽度，落在 `preferences.json` 顶层 `ui` 键（缺省 320），与其它偏好互不覆盖；回包 `{ok:true, ui:{splitWidth}}`；纯本地读写，不需要 confirmed；无 dataPath 时 `read_failed`／`write_failed`。2026-12-28 页面照参考项目复刻后分栏固定不可拖，**页面不再调用本工具**（工具与存储保留未删，兼容在野旧版页面） |
| `community_ticker_prefs` | 读／写 | `{action:"get"}`｜`{action:"set", ticker:{folded?:boolean, paused?:boolean, speed?:0.5｜1｜1.5｜2, draft?:string≤240}}`（严格键、非空补丁） | T055：弹幕控制偏好（折叠／全局暂停／速度）落在 `preferences.json` 顶层 `ticker` 键，与侧栏偏好同文件互不覆盖；T071 起增可选 `draft`（弹幕草稿：字符串 ≤240 字符，超长或非串 `invalid_input` 零写；读回缺省空串）；回包 `{ok:true, ticker:{folded, paused, speed, draft}}`（缺省 `{false, false, 1, ""}`）；纯本地读写，不需要 confirmed、不消耗限流预算；无 dataPath 时 `read_failed`／`write_failed` |
| `community_upload_target` | 读／写 | `{action:"get"}`｜`{action:"set", owner, repo, path, branch, confirmed:true}`｜`{action:"clear", confirmed:true}`（严格键） | T062：用户明示授权的公开图片存储目标（`kind:"github-repo"`＝用户自己拥有、愿意公开的仓库目录；owner/repo/path/branch 过白名单，`.`／`..`／绝对路径拒；`path` 须非空——仓库根不可传）。缺省无目标 → 上传禁用（`community_upload` 回 `no_target` 零请求）；**绝不自动创建仓库**（全链路无建仓端点调用）。`set` 回包回显 `publicUrl`（`https://github.com/<owner>/<repo>`）供页面确认公开范围；落盘 `<dataPath>/community/upload-target.json`（0600 原子写）；纯本地读写、零网络、目标内容不进日志 |
| `community_upload` | 写 | `{data:<base64>, contentType:"image/png"｜"image/jpeg"｜"image/gif"｜"image/webp", altText?:string, confirmed:true}` | T062：上传一张图片到已授权目标（`gh api -X PUT repos/<owner>/<repo>/contents/<path>/<文件名>`，gh 自持登录态、本进程零凭证）；文件名插件生成（UTC 时间戳＋内容哈希＋白名单扩展名），页面不能指定路径；T072 起可选 `altText`（非串 `invalid_input`；服务端净化照参考 `sanitizeUploadedImageAltText`：剥 `[ ] ( ) < > ` 与换行/制表/NUL、折叠空白、截 80、命中敏感串或净化后为空回退 `"image"`），成功回包 `alt`＝净化结果、`markdown`＝`![<alt>](<url>)`，缺省（不带 altText）`alt`＝插件生成名（行为不变）；MIME＋魔数双校验、svg 一律拒、解码后 ≤5MB；在途单飞（并发回 `busy`）、超时 kill／maxBuffer／退出 0 坏回执 → `unknown_outcome` 不盲重试；回包 `download_url`／`html_url` 只认 https＋GitHub 主机＋用户已授权目标仓库 branch 前缀，不可信按失败不插入；走本地写预算（`ghWrite`） |
| `community_local` | 读／写 | `{action:"get"}`｜`{action:"favorite"|"unfavorite"|"markRead"|"touch", issue:<positiveInt>}`｜`{action:"clearHistory"|"clearAll", confirmed:true}`（严格键；可逆动作不接受 confirmed） | T065：按账号的本地收藏、已读与最近访问（`auth.cacheKey()` 分文件，`<dataPath>/community/local/<身份编码>.json`，0600 原子写，内容只有帖号与时间戳——绝不含凭据／登录名原文／帖子正文）。纯本地读写：零网络零 gh、不消耗限流预算；guest 也能收藏；身份切换自然隔离（A 账号数据 B 读不到）。favorite／unfavorite／markRead／touch 是本地可逆操作、不需要 confirmed；clearHistory／clearAll 是破坏性清除、必须 confirmed:true（clearHistory 只清最近访问与已读、**保留收藏**；clearAll 清全部本地数据）；草稿在另一文件族（`community/drafts`），任何清除都不触碰（清除历史不丢草稿）。回包恒带 `{favorites, read, recent, identityKey}` 三表快照，页面据此一次到位重画并识别换号；上限有界（favorites 200／read 500／recent 50 去重置顶），坏文件缺文件回默认空表 |

**读链语义（列表／详情／评论／动态／搜索）**

1. 缓存（按身份隔离，`community-cache` 的身份视图）：不带 `refresh` 时——缓存新鲜 → `source:"cache", fresh:true` 零网络；缓存**过期** → **A1（2026-12-29 参考对齐「短 TTL＋ETag 条件请求」模型）：与 `refresh:true` 同走条件请求链**（`If-None-Match` 锚——304 续新鲜窗回 `unchanged:true`＋缓存数据、200 覆盖、失败回退缓存并带 `degraded`；条目退避窗口内零请求直回缓存降级）；无缓存 → 发网络。缓存键：`list:<state>:<sort>:<page>:<perPage>`、`topic:<n>`、`comments:<n>:<page>:<perPage>:<review 0｜1>`、`activity:<perPage>`、`search:<page>:<perPage>:<摘要>`、`counts`（例外：community_counts 无 refresh 语义——TTL 内回缓存，TTL 过期后同一无参调用自然重取并覆盖）。
2. `refresh:true` 发网络（TTL 内的缓存不作废，只在成功后覆盖）。失败且缓存里有数据 → `ok:true`＋`source:"cache", fresh:false`＋`degraded`（保留缓存并显示恢复时间）；失败且无缓存 → `{ok:false, …}`。
2b. **A2 写后失效（2026-12-29 参考对齐 `invalidateLoungeCachesAfterWrite`）**：写工具成功后按当前身份作用域定向失效（`community-cache` 按键前缀失效 `invalidatePrefix`；失败写不失效；缓存缺席静默跳过，绝不影响写回执）——建话题 → `list:*`＋`counts`＋`mine:created:*`；对帖 n 的评论 → `comments:<n>:*`＋`topic:<n>`＋`list:*`＋`mine:commented:*`；编辑本人评论 → 全部已缓存 `comments:*`／`topic:*`＋`list:*`＋`mine:commented:*`（只有评论 id 不知所属帖号，过量失效只是下一次读多一次回源）；删除本人评论 → 同编辑口径；表情增删 → 已知帖号 `comments:<n>:*`＋`topic:<n>`＋`list:*`，仅评论 id 时按全部 `comments:*`／`topic:*`＋`list:*`。
3. 成功形状：列表／动态／搜索 `{ok:true, source, fresh, fetchedAt(ISO), rateLimit, page, perPage, hasNext, totalPages:number|null, stoppedEarly, deduped, truncated, prLookupsTruncated, items}`（搜索另有 `q, totalCount, incompleteResults`；动态另有 `limit`）；详情 `{…, topic, links, comments?}`；评论 `{…, issue, items, review:{items,page,hasNext}|null}`。`items[]` 条目在模块归一字段之上追加 `kind:"issue"｜"pull"`、`status:"open"｜"closed"｜"merged"｜"unknown"`、`merged:boolean|null`（merged_at 非空 → merged；closed 不等于 merged）。缓存命中时 `fetchedAt` 是原写入时刻，`rateLimit` 不缓存。**C02（2026-12-29 参考对齐 `authExpiredDegraded`）**：带令牌读遇 401 → `onTokenRejected` 照旧 + 当次以匿名重发恰一次，重发成功的数据照常返回且回包顶层带 `authExpired:true`（与 `rateLimit` 同级；页面据此出「凭证已过期」提示，数据可用）。
4. 失败负载：`{ok:false, error, kind, retryable, retryAt?:ISO, retryText?:{zh,en}}`。`kind` 取 `classifyFailure().textKey`（offline｜limited｜permission｜server｜client｜not_found｜bad_json；C02 起 `auth_failed` 独立为 kind `auth`）；`error` 是页面可识别的码：`invalid_input`、`busy`（本地读预算拒绝）、`network`／`timeout`、`rate_limited`、`forbidden`、`auth_expired`（=auth_failed，C02：凭证过期独立码，页面据此出重连入口）、`not_found`、`bad_json`、`server_error`、`response_too_large`、`redirect_rejected`、`cancelled`、`unsupported`（搜索端点未就绪）、`unknown`。**铁律：区分断网与限流只看 `kind`（或 `retryText`），不得看 `error`**——离线退避期的本地拒绝 `error` 恒为 `rate_limited`（T037 冻结口径），工具层已按 kind 归一，但页面文案一律走 kind。`retryText` 的钟面按 `getTimezoneOffset()` 原值计算（T038 口径，勿取负）。
5. 在途共享：进程级请求池，同键在途只发一次请求；跨实例共享的结果不会因为**别的**实例切帖而被误伤（代次守卫按请求方各自的令牌）。
6. 代次与车道：每个视图实例（`call.view`）一份读会话，代次按车道分——`list`（焦点＝state＋sort）、`topic`（焦点＝帖号）、`search`（焦点＝state＋搜索词）、`activity`（无焦点）。**只有同车道焦点变化才换代**：切筛选／切帖／换词后，旧焦点的迟到结果回 `cancelled` 且不写缓存；翻页不换代；车道之间互不误伤。页面收到 `cancelled` 静默忽略、不提示。拿不到 `call.view` 时退化为无会话调用（不共享取消语义）。
7. 实例关闭（契约 §4.4）：注销该实例的在途引用——无焦点的在途读丢弃为 `cancelled`；有焦点的在途读照常完成并写缓存（结果已无页面消费，缓存留给下一次打开）。扩展停用：读会话全部释放、缓存写通道关闭（迟到结果不落盘）、磁盘缓存不动；下一次激活重建全部服务单例。
8. 惰性与匿名：激活、就绪登记、读写偏好都不加载任何数据模块；GitHub 客户端、缓存、认证、写入服务在首次对应工具调用时才创建。读请求鉴权优先级＝OAuth 记录 token（T061 起，token 只从 0600 专用文件 `<dataPath>/community/oauth.json` 进内存；公开客户端无法代用户撤销服务端授权）> gh 令牌（gh 已连接时读链经 `gh auth token` 字面量参数子进程取令牌：`execFile` 不经 shell，可执行文件经 auth 的解析器查找（`ZUSAGE_COMMUNITY_GH_PATH`→`PATH`→常见位置，未找到负缓存 60 秒，解析不到回字面量 `gh`），stdout trim 后过令牌形状白名单，只在内存缓存——绝不落盘、绝不进日志／回包／ext-status）> 匿名（游客）。带 gh 令牌的读回包 401 ＝ 服务端拒绝：经 `onTokenRejected` 钩子清 auth 侧内存缓存并置拒绝闸，后续读请求回匿名（重新连接／断开解除）；拒绝闸按令牌来源分流——OAuth 记录在场时被拒的是记录令牌，不动 gh 侧缓存与拒绝闸；带 OAuth token 的读 transport 走 Bearer 执行器（https 直连，零子进程）；两者皆无时请求逐字节不变；请求池与缓存仍不按令牌分桶（缓存按身份键分桶）。
   **读请求自动鉴权（本节增补，对齐参考项目 `resolveLoungeReadAuth`）**：gh 已登录的读鉴权不依赖「已连接」会话态——读工具入口（`readThrough`，即列表／详情／评论／动态／搜索／我的参与／PR 入口／分段计数／快捷帖核对）与 `community_participation` 会话闸、`community_comment_verify` 服务层连接闸之前，先 `await auth.autoConnect()`：本机 gh 已登录（探测成功）即与手动连接等价置 connected，首笔读就带令牌；**必须在 `cacheKey()`／`cacheScopeFor` 之前落地**，保证带令牌取回的数据落 `user:<login>` 缓存桶。探测复用既有 60 秒新鲜窗（失败不重试风暴）、在途去重（并发首读共享一次探测）、失败回匿名不抛；`disconnect` 置本进程 `autoOff`（读回匿名、不再自动接入，显式连接成功解除，不落盘）；OAuth 记录在场时零 gh 直接接入且读令牌仍归 OAuth 链。`community_status` 恒零 gh（不主动拉起探测）；写路径 confirmed 闸不动。页面侧配套：挂载那次零 gh `community_status` 可能早于自动接入报 guest——首个读工具回包结算后页面若仍是 guest 则补问恰一次 `community_status`（零 gh，经既有身份并入钩子吸收；已是 `user:` 不补问）。
9. 限流：读写预算分开（读 30 次/分钟突发 10、写 10 次/分钟；突发 10＝2026-12-28 对齐参考，见 §6.2 开头），本地拒绝带 `retryAt`；经 gh 的只读核对与 Reaction 列表消耗读预算。C01（2026-12-29 参考对齐 meter-github-http）：403 且**响应体 message** 命中 `/(?:secondary\s+)?rate\s*limit|abuse\s*detection|api\s*rate\s*limit/i`（GitHub 二级限流／反滥用常不带任何限流头）也按 `rate_limited` 处理——无头时恢复窗取缺省 60s；正文只在该判定内消费，原文绝不进日志与回包。

**搜索客户端契约（community-github `client.searchIssues(input)`，T041 落地；FIX-009 起覆盖 PR）**：输入严格键 `{q, state?:"all"｜"open"｜"closed", kind?:"all"｜"issue"｜"pr"（缺省 all）, page?:1..10, perPage?:25｜50｜100, generation?（第 6 条代次守卫）}`；请求 `GET /search/issues`，查询串由客户端常量前置仓库限定（`repo:<固定仓库>`；kind 为 issue／pr 时各追加 ` is:issue`／` is:pr`，all 不附加类型限定符），搜索词只作为一个项追加、不得改写仓库限定（含 `repo:` 的输入一律 `invalid_input` 零请求）；成功 `{ok:true, status, kind, items:[列表摘要同款], page, perPage, totalCount:number|null, incompleteResults:boolean, hasNext:boolean, deduped, etag, rateLimit, fetchedAt}`（条目按仓库 slug＋编号去重，重复计入 `deduped`；PR 状态归一，缺 merged 信息归 unknown 不猜），失败与读链同款结构化错误；搜索接口单独计预算（匿名约 10 次/分钟）。github 测试随 FIX-009 把锁定旧 `is:issue` 默认的断言改为锁新默认（用例数不减），与限流／取消测试一并全绿。

---

## 7. 时序示例（测试用例母本）

报文一律省略不变字段（`v:1`、`ts`）。O＝Overlay，M＝主进程域，E＝扩展，P＝沙箱页面。

**例 1 正常打开**
1. O→M：`{action:"open-ext-view", viewId:"community", requestId:"zusage-3-12"}`
2. M 落盘 `community-req-000000000001-<rid>.json`（windowKey:"3"），O←M：`{ok:true, phase:"accepted", id:"zusage-3-12"}`
3. E 消费文件→`await ctx.views.open("community","app")` 成功→写 `community-ack-<rid>.json {ok:true, ready:false}`
4. M 有界等待读到→删除 ACK→O←M：`{ok:true, phase:"opened", id:"zusage-3-12"}`
5. P→E：`callTool("community_ready",{ready:true})`；E 登记实例 ready。

**例 2 过期请求（超 15s）**
1. M 落盘请求（createdAt=T）。
2. E 在 T+16s 才消费：`Date.now()-createdAt > ttlMs` → 静默跳过、不派发、不写 ACK。
3. M 12s 等待先到期→O←M：`{ok:false, error:"timeout", id:"zusage-3-12"}`；UI 提示未确认，不自动重试。

**例 3 并发双击（500ms 内合并）**
1. O 点击两次（间隔 300ms）：第二次命中合并窗，复用在途，仍只发一个 requestId。
2. 全链只有一对 accepted/opened；按钮状态以在途为准。

**例 4 双窗竞争**
1. 窗口 A（wc.id=3）与窗口 B（wc.id=7）各发请求 → 两个 per-ID 文件，windowKey 不同，互不归并。
2. 各自 ACK 按文件名匹配回各自窗口（deliverPluginRequest 按发起 wc）；B 的回执绝不会送进 A。
3. 宿主侧两个窗口各自的标签独立（跨窗不复用同一 tab）。

**例 5 旧宿主**
1. 旧主进程不认识 `open-ext-view`：O←M `{ok:false, error:"unknown action: open-ext-view"}`（inj:4431-4434）。
2. 旧主进程认识动作但旧域无 community 白名单：O←M `{ok:false, error:"invalid viewId"}`（dms:627-629）。
3. Overlay 壳门控不过（如移动模式）：本地 `{ok:false, kind:"unsupported"}`（ov:2186）。
4. 三种都显示明确解释＋访问原帖选项，不自动浏览。

**例 6a 回执乱序：ready 早于 opened**
1. E 打开的是已停放实例：ready 登记命中→ACK 直接 `{ok:true, ready:true}`。
2. M 一次回 `{ok:true, phase:"opened"}`；Overlay 不等第二个 ready 事件。

**例 6b 回执乱序：迟到 opened**
1. M 12s 等待超时已回 `timeout`（终态），Overlay 已结束等待 UI。
2. E 在 T+14s 才写 ACK：M 等待循环已退出不读；即便 Overlay 收到也按「终态后回执只记日志」处理，不抢焦点、不把状态翻回成功。

**例 7 错 ID（ACK 不匹配）**
1. 上一代遗留 `community-ack-<旧rid>.json` 未清。
2. M 读到 ACK 但 `requestId !== 自己的 rid` → 不认、继续等（dms:677 同法）；合规 ACK 到达后正常；旧 ACK 由 60s 清扫回收。

**例 8 旧窗口**
1. 请求落盘后发起窗口关闭：M 等到 ACK 后 `deliverPluginRequest` 的 wc 防御（inj:2693 isDestroyed）直接放弃投递，无崩溃、无广播。
2. 落盘前即发现 wc 不可识别 → 不落盘直接丢弃（§2.4）。

**例 9 无扩展权限（host-unavailable）**
1. E 消费请求但宿主无监听扩展窗（跨窗场景）：`views.open` 抛 host-unavailable。
2. E 写 ACK `{ok:false, error:"host-unavailable"}`；M 回 Overlay；UI 提示需在宿主窗口内打开。

**例 10 服务停止（域缺席）**
1. `domainInvoke("market-settings","handleOpenExtViewRequest")` reject（域未装配/回退中）：O←M `{ok:false, error:"market settings action failed"}`（inj:4327-4329 兜底）。
2. UI 提示需完全重启加载新主进程域，不自动浏览。

**例 11 页面停放**
1. 用户切走 → 宿主停放保活（T004 §4）：不发任何请求/错误；opened 状态保持；返回时页面自恢复，不重开。
2. Overlay 不因停放改导航入口（开关只影响挂载，§4.4）。

**例 12 失效文件事件**
1. fs.watch 报出临时文件名（`.community-req.tmp.*`）或 null：消费端按前缀正则过滤，非 `community-req-<12 位>-<32 hex>.json` 一律忽略；BOM 容忍（`.replace(/^\uFEFF/,"")`，inj:3563 先例）。
2. 10s 轮询拍兜底重扫，漏事件最终被消费或过期。

**例 13 重复激活（双 activate）**
1. 模拟激活两次：`views.register("community",…)` 仅一次生效（重复注册静默覆盖，T004 §3）；扩展侧 fs.watch / 周期定时器仍各恰一个（extension-market.test.cjs:1533-1534 语义）；主进程域 activate 幂等（启动清理可重入，inj:3444 IIFE 同法）。

**例 14 偏好 CAS 冲突**
1. 窗 A 读到 revision 0 → 写 `{expectedRevision:0, sidebarVisible:true}` 成功 `{ok:true, revision:1}`。
2. 窗 B 持旧值写 `{expectedRevision:0, …}` → `{ok:false, error:"conflict", current:{sidebarVisible:true, revision:1}}`；B 重读并同步。
3. 两窗投影经 §5.3 只传播更高 revision 的帧。

---

## 8. 兼容与碰撞面

- **不改既有 viewId 行为**：insights/context/session/grant/market/performance/performance-* 的白名单、分派、ACK 全部原样；community 只做「链上插环」。
- 不撞 `tests/overlay-market-chip.test.cjs:42-43`、`perf-ext-view.test.cjs:585/587`：三处用正则 `match` 断言白名单**三元链**的 `req.viewId === "market" ? "market"`（后者还钉插件副本与仓库根正本两份）。把 community 以同样三元链形式**追加**进 dms:626 与 ext:1288-1293 的链尾，正则仍命中——绿；若改成表驱动/Map 查找则两处断言全红，禁止。
- 不撞 `tests/extension-market.test.cjs:1533-1534`：其断言扩展激活后恰一个周期定时器＋一个 fs.watch。community 消费端必须订阅既有 `emitRuntimeDirEvent` 事件流（ext:1368/1388）与既有 10s 轮询拍，**不得**新建 fs.watch 或 setInterval。
- 单槽 `ext-open-request.json` / `ext-open-ack.json` 命名、形状、消费顺序零改动；community per-ID 文件族与其无文件名交集，互不覆盖（§2.1）。
- `plugin.json` slots、`grants`、既有测试（extension-phase1.test.cjs:870-944 白名单二＋ACK 形状等）不因本契约变化；分派插入点固定在 ext:1300-1301（performance 分支）之后、ext:1325 兜底 else 之前，确保 community 绝不落 context 分支。
- Overlay 新增分片（05-sidebar-community-button.js 等）不引入顶层监听/定时器，遵守 overlay-ui.md §1；导航挂载定位只认 `data-extension-item="zcode-token-usage-statusbar/insights"` 完整 ID。
- **T073 更新日志关联（issue 定位字段，2026-12-27 增补）**：请求形状在 §2.2 基础上增加**可选** `issue`；主进程严格校验（只放行 1..2147483647 整数并写入请求文件＋accepted 回显，其余键一律不转发），不带 `issue` 的请求与回执形状逐字节不变。兼容三态：①旧主进程不认识该键（照旧受理、accepted 无回显）→ Overlay 明示「无法定位」并提供该帖「访问原帖」选项，不自动浏览；②旧扩展不读取该键（社区页照常打开、零定位零报错）；③新扩展把初始目标并入 STATE_URI 投影新增 `deepLink` 键（`null`｜`{v:1, issue, requestId, ts}`，导航元数据、非用户内容）并 `view.notify(STATE_URI)` 唤醒活页面，页面（51-deep-link 分片）订阅资源读初值、按 requestId 幂等消费——无 issue 的打开清空目标，旧页面忽略该键。

---

## 9. 测试映射表

| 示例 | 验证任务 | 手段 |
|---|---|---|
| 例 1 正常打开 | T018/T019（主进程受理＋回执）、T020（扩展消费＋ACK） | 临时运行目录＋假文件事件，断言文件族命名与回执顺序 |
| 例 2 过期请求 | T019／T020 | 假时钟（注入 `Date.now` 或 ttlMs 参数化）；T020 补有效期与 ttl 上限的边界用例 |
| 例 3 并发双击 | T014（Overlay 合并/18s/等待提示） | 假时钟推进 300ms/500ms 边界 |
| 例 4 双窗竞争 | T020（域↔文件↔扩展双端）＋T021（窗口路由与归并的 Overlay 侧） | Mock 双 wc（id 3/7），断言回执各回各窗 |
| 例 5 旧宿主三态 | T017（Overlay unsupported 分支）＋T018 | Mock deliverPluginRequest 返回值；壳门控单测沿用 ov:2186 断言法 |
| 例 6a/6b 回执乱序 | T020（ready 折叠＋迟到 ACK 不翻状态）＋T014（迟到回执不抢焦点） | 假时钟＋乱序写 ACK |
| 例 7 错 ID | T019（消费侧）＋T020（主进程不认旧 ACK 的双端贯通） | 预置遗留 ACK 文件，断言不认领 |
| 例 8 旧窗口 | T021 | Mock isDestroyed wc |
| 例 9 host-unavailable | T020 | Mock ctx.views.open 抛错码，断言 ACK 形状与域回执 |
| 例 10 服务停止 | T018 | Mock domainInvoke reject |
| 例 11 页面停放 | T067（实机） | L4 手工验证，静态只测「停放不发请求」 |
| 例 12 失效文件事件 | T019／T020 | 写临时文件/BOM 文件，断言忽略 |
| 例 13 重复激活 | T019／T020 | 双 activate 断言单 watcher/单 timer（沿用 extension-market.test.cjs 手法） |
| 例 14 CAS 冲突 | T025（偏好 CAS＋投影）＋T020（工具层 `community_settings` 透传与投影通知） | 真文件读写＋假时钟；断言 conflict 形状与 revision 单调 |
| 工具层（§6.2：缓存三态、在途共享、车道代次、失败回退、预算、登录／写入／Reaction／草稿透传、停用重建） | T020 | `tests/extension-community-tools.test.cjs`：可编程假 transport＋假 execFile＋假时钟，零真实网络与 gh |
| 超时全表（500ms/1.5s/10s/12s/15s/18s/60s） | T014＋T019＋T020 | 全部假时钟，禁止真实 sleep |
| 投影链（ext-status→帧→Overlay 合并） | T025＋T026/T027（挂载） | Mock 插件状态帧注入 `__zusagePluginState.community` |

---

## 10. 开放问题（本机不可核实，需实机确认）

1. **主进程 12s ACK 等待与 18s Overlay 上限的实机裕度**：12s/18s 为本契约推导值（≥10s 轮询最坏时延＋余量），assets 先例是 5s；实机 fs.watch 命中率决定实际体感，T067 需记录真实 opened 时延分布。
2. **投影延迟**：ext-status.json 变化到 Overlay 入口出现依赖热更 tick 节拍与 `pushPluginState` 时机（inj:3589-3606 注释：浮层先注入、扩展后激活时首帧必为假，靠补推）；实机开关后入口出现延迟未测。
3. **ready 的实例归属**：本机无法确认 4.2.1 宿主 viewServer 工具调用上下文是否暴露实例 id（T004 §7 只确认 per-instance 有效）；若不可得，按 §4.1「最近一次 open」归属，T067 验证双窗下归属正确性。
4. **跨窗打开落点**：`extensionHostSupervisor.ts:250-252` 的落窗策略未实测；双窗竞争例 4 的宿主侧行为（各自 tab）以 T067 为准。
5. **停放/可见性**：`visibilitychange` 是否触发、停放节流（T004 §8）未实测；V1–V3 不依赖（手动刷新）。
6. **Overlay done 多次调用的兼容**：`__zusagePluginResult` 现按 result.id 匹配（ov:2193-2200），同一 id 二次投递要求 Overlay 实现保留记录至终态（§3.4）；T014 需先落地该改动再跑既有 done 断言。
