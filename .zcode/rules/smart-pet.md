# 智能伙伴 3.0（Pet 3.0）规则

适用路径：`src/pet/08-*.cjs`..`15-*.cjs`、`src/overlay/05-pet-*.js`、`src/overlay/05-pixel-mascot.js` 的行为/物理接线、`inject-main.cjs` 的 pet 依赖段、`src/puller/03` 的 `chatComplete`。完整契约在 `specs/smart-pet-*.md`，本文只写长期约束与陷阱；与源码、测试冲突时以源码与测试为准并回头修本文。

## 1. 身份、键与配置

- **petKey 有两套**：接口键 `native:g|c|k|d|w|m0|m1|m2`（原生六宠，迷你三只为 m0/m1/m2）与库包键 `<acp|petdex|cxp|local>-id`。校验正则两端同款：主进程 `petBhvPetKeyValid`、渲染端 `zuPetBhvPetKeyValid`，改一处同改另一处；库键 `isPetKey` 不含 `native:*`，不要拿它校验接口键。
- actor → petKey 的映射表是 `05-pixel-mascot.js` 的 `ZU_MASCOT_PETKEY_NATIVE`；未知物种回空串。**绝不造 `native:<物种名>`**：过不了校验，睡眠/唤醒/菜单会静默失效（v576 集成期实证）。
- **行为配置在 sidecar** `<petStoreDefaultRoot>/behavior-config.json`（schemaVersion 1，扁平点路径 patch，CAS 跨窗同步），不是插件 `config.json`。旧 `config.json` 链、键白名单与 `pet-config-*` 测试逐字保持，新键一律不进旧文件；损坏或未知 schemaVersion → 先备份再 fail-closed，不按默认值覆盖原文件。
- **默认值即冻结值**：系统通知、IP 粗定位、天气查询授权、AI 自动碎碎念、自由停放甩抛/重力默认关；本地工作气泡、余额提醒、物理互动默认开。改默认值须同时改规格与 `pet-behavior-config` 测试。

## 2. 主进程分发器与子服务

- 扩展请求经 `petExtHandle(ctx, action, req, wc)`：键表 `PET_EXT_REQ_KEYS` 惰性合并各角色自声明的键。子服务签名 `handle(action, req, wc, reply)`，**`reply(result)` 单参**；回调写成 `(wc, requestId, result)` 会让回执丢失且不报错。
- 子服务之间互调走 `petBhvExtSubCall(ctx, svc, action, req, wc)`（闭包 requestId）；子服务读配置与依赖只经 `petBhvExtSubCtx(ctx, key)`（`cfg()` 是只读窥视 `peek()`，不建目录不建文件，deps 是注入对象）。直接读 `ctx.cfg()` / `ctx.deps` 会拿到 undefined，服务读到的是「全部未授权」。
- `pet-lib-bhv-set` 成功后调 `petBhvExtSync(ctx)`（环境/聊天重读配置并取消在途）；`cancelByWc` 首行转发 `petExtCancelByWc`；`disposeAll` 末尾 `petAnimExtDisposeAll()`。
- 主进程依赖由 `inject-main.cjs` 注入（`createPetLibraryDefault({...})`）：`runPython` 成功回 **stdout 字符串**（argv 数组、无 shell），`chatModels` 是同步零联网的 `modelPuller.chatModelCandidates()`（不要换成异步联网的 `listEnhanceModels()`），`focusTrustedWindow` 恢复第一个可信主窗口即返回（不置前全部窗口），另带 `lang`、`now`、`notificationPermission`、`dbFile`、`quotaView`、`chatComplete`。
- 冷热：`inject-main.cjs` 是冷文件（变更需完全退出重启，插件副本必须同步提交）；`pet-library.cjs`、`model-puller.cjs`、`overlay.js` 走热换/重注入。

## 3. 渲染端请求、推送与生命周期

- **被动读与上报一律无看门**：`zuPetClient.request(action, payload, done, 0)` 走 `requestNoWait`。开机即发、无人等回执的请求（首帧配置/状态同步、额度与审批上报）若带 30s 看门，会把 `overlay-lifecycle.test.cjs` 的计时器棘轮（`timers.size === 8`）顶破——**改钉不是选项**。回执丢失由 15s 单飞重发兜底（`ZU_PET_BHV_LOAD_LOST_MS`、`INFLIGHT_LOST_MS`）；用户显式动作才保留看门。
- **推送帧字段平铺在订阅消息顶层**：`05-pet-client.js` 的 `onPush` 对 `kind:"bhv"|"notify"` 调 `notify(msg.kind, msg)`，行为/通知门面按顶层字段读。给帧套 `{kind, data}` 外壳会被整帧丢弃（跨窗睡眠同步、通知推送静默失效）。
- **菜单**：`zuPetMenu.open({ …, onClose })` 在每条关闭路径（handle/门面 close、Esc、Tab、外点、resize、选中、单例替换）同步调一次 `onClose`；关闭还原统一走 `zuMascotMenuYieldRestore(rec, actor)`。换伙伴开菜单必须先 `isOpen()` 为真则 `close(false)`、再登记新让位、最后 `open()`——旧实例的还原晚于新让位会冲掉同舞台新菜单的让位。每拍 `zuMascotMenuYieldSync()` 只是兜底。
- **一次性动画按请求身份记忆**：消费 `zuPetBhv.pickAnimReq(rec, actor, now)` 返回的请求对象，按 `req.id` 记「已入场」；只按 animId 记忆会让同一动作在 TTL 内连点不重播。`pickAnim` 保留返回 animId 字符串。
- **手动睡眠与自动打盹正交**：只认 `zuPetBhv.isManualAsleep(actor)`；睡眠中的 actor 单击只唤醒，不计数、不拖拽、不弹弓；FreeTick 重钳跳过 flying actor。
- **dispose 归属**：`disposeOverlay`（03 分片）依次 `zuPetMenu.close()`、`zuPetChat.dispose()`、`zuPetEnv.dispose()`、`zuPetCenter.dispose()`，并调 `zuPetClient.dispose()`；行为门面 `zuPetBhv.dispose()` 由 mascot dispose 调用。新增定时器/监听器/子进程必须挂进这条链。
- **额度情绪只消费既有帧**：挂点是 08 分片 `updateLive` 的 `zuPetQuota.onFrame(lastQuotaAll, …)`（跟随分栏主显源），不新增轮询或网络；`zuPetQuota.start()` 在 12 分片 `zuPetLibBoot()` 之后，没 start 则 `onFrame` 自吞。

## 4. 动画扩展

- 语义动作 → 专属动作的映射随 `pet-lib-anim-list` 的 `extensions[].animations` 下发；渲染端 `zuPetAnim.extActionFor(petKey, animId, caps)` 翻译（raw 扩展 id 直通、events 直查、balance 六档按档序、睡姿按套 + 段、池取首个），**只回 `actions` 内的 id**。`resolve` 命中扩展回 `{type:"sprite", row:<扩展动作 id>, ext:true, semantic:<原语义 id>}`，调用方据此 `animator.enterExt(row)`。
- 原生睡姿名 `sleepCrouchStart` / `sleepCrouch` / `sleepCrouchEnd`（prone 同）：**无后缀的是 loop 段**。扩展动作 id 是 `sleep-crouch-start` 这类，与姿态名不同名，必须经映射。
- 标准图集合同（`pet.json`、V1/V2 尺寸、`00-parse`/`01-zip`/`02-image`）不为准展放宽；扩展 sidecar 与图集内嵌在 `15-anim-ext-asset.cjs`，SHA-256 钉死、主进程二次校验，`pet-lib-get-asset` 前置路由只认 key + sha 精确命中。
- 物理唯一调度是既有 rAF `zuMascotPhysTick`（任一动态存在才 arm，全静止即 cancel），禁止第二套计时器；核心层单位 px / px/s / 秒，运行时 `vx/vy` 是 px/tick 适配单位，在边界换算。

## 5. 聊天、天气、通知的硬边界

- **聊天无隐式 fallback**：`follow` = 请求显式带会话模型且必须在 `chatModelCandidates()` 白名单内；`fixed` 未配置 → `model_unavailable`。每日预算发起即计（失败、取消也计，防重试烧钱），设 0 即禁用。回复净化为纯文本后才落历史；不读主会话、无工具、无附件。
- **天气只走三个 HTTPS 域**：`geocoding-api.open-meteo.com`、`api.open-meteo.com`、`ipwho.is`；查询授权与 IP 授权是两道独立的门，撤销即清缓存并取消在途；拒绝重定向；IP 定位请求不带用户 IP 参数；回执不含 IP 与坐标。
- **通知默认关**：文案不含会话正文与路径，窗口聚焦时不发，同类事件去重。
- 凭据只在主进程内存，不进回执、日志、推送帧与错误 `detail`；失败回执不带上游 `detail`。

## 6. 测试与验收陷阱

- 切片测试读的是构建产物 `overlay.js` / `pet-library.cjs`：改分片后先 `python3 -B sync_plugin.py` 再跑，变异验证同理（改分片做变异恒绿）。
- 主进程子服务用 `tests/helpers/pet_load.cjs` 的 `loadPetLibrary({ slices, extra })` 加载分片子集；「某分片缺席」的场景用剔除该分片的子集复现。渲染端↔主进程全链回路在 `tests/pet3-loop.test.cjs`。
- 回路夹具：`deliver` / `push` 的首参是 `{id}` 不是 id；另一窗须先 `tick()` 建立帧订阅；`setSleep` 无回调。跨 realm `deepEqual` 先展开或 JSON 往返。
- **测试零联网**：回路测试不要发真实 `pet-lib-env-query`（会真打 Open-Meteo 地名接口），网络腿由各服务测试的 fetch 桩覆盖。
- 新增 body 级根（`.zu-pet3-*`）要做齐九处登记：`ZU_UI_ROOTS`（独立引号条目）、启动自清、01 的 `ZU_SET_CHILD_MODAL_SEL` / `ZU_SET_OWN_DIALOG_SEL`、05-perf-observe、08 tip 外点豁免、09 `inModal`、10 `isOwnOverlay` / `OWN_LAYER_SEL`、06 no-drag（另起规则）；守护测试是 `overlay-pet-seams`、`overlay-quota-detail-settings`、`overlay-usage-detail-dialog`（钉住串要同步），`specs/ui-design-system.md` §11 的文档级单例计数同步。
- `src/overlay` 分片不能单独 `node --check`，只 check 构建产物；`docs/ui/ui-lab.html` 改分片后必须重新生成。
