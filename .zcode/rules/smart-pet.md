# 智能伙伴 PC4（Pixel Companion 4.0）规则

适用路径：`src/pet/08-companion-config.cjs`..`10-companion-coordinator.cjs`、`11-notify-service.cjs`、`12-env-service.cjs`、`13-chat-service.cjs`、`16-corpus-data.cjs`、`src/overlay/05-pet-*.js`、`src/overlay/05-pixel-mascot.js` 的行为/舞台接线、`inject-main.cjs` 的 pet 依赖段、`src/puller/03` 的 `chatComplete`、`scripts/build_corpus.py` 与唯一源 `docs/pc4/corpus.json`。完整契约在 `specs/pc4-{architecture,behavior,dialogue,weather,ui}.md`（素材库/安装链见 specs/pet-library.md），本文只写长期约束与陷阱；与源码、测试冲突时以源码与测试为准并回头修本文。

**V2 是单一权威**：V1 行为链已整体删除（V1 action `pet-lib-bhv-*`/`pet-lib-env-*`/`pet-lib-chat-*`、`behavior-config.json`、渲染分片 05-pet-behavior-core/runtime、主进程旧行为三分片 08-behavior-config/09-behavior-store/10-behavior-service、渲染门面 `zuPetBhv`），不要从旧工作树或历史提交补回；计数钉 `tests/test_plugin_package.py`（overlay 82 片、pet 17 片）。

## 1. 身份、键与配置

- **petKey 有两套**：接口键 `native:g|c|k|d|w|m0|m1|m2`（原生六宠，迷你三只为 m0/m1/m2）与库包键 `<acp|petdex|cxp|local>-id`。V2 冻结正则两端同款：主进程 08 分片 `pc4PetKeyValid`（`PC4_PET_KEY_RE`）、渲染端 `05-pet-config-core.js` 的 `pc4CfgPetKeyValid`，改一处同改另一处；库键 `isPetKey` 不含 `native:*`，不要拿它校验接口键。危险键（`__proto__`/`constructor`/`prototype`）主进程 `pc4DangerKey`、渲染端 `pc4CfgDangerKey` 一律拒。
- actor → petKey 的映射表是 `05-pixel-mascot.js` 的 `ZU_MASCOT_PETKEY_NATIVE`；未知物种回空串。**绝不造 `native:<物种名>`**：过不了校验，睡眠/唤醒/菜单会静默失效（v579 集成期实证）。
- **配置唯一权威在 V2 store**：`<宠物根>/companion-config-v2.json`（09-companion-store：全层 additionalProperties:false、CAS `expectedRevision` 不符回 `revision_conflict`、锁+同目录 tmp+rename 原子写、0600 恒定、损坏备份一次、未知 schemaVersion fail-closed，不按默认值覆盖原文件）。渲染端 patch 只走叶子白名单 `PC4_PATCH_PATHS`（08 分片）；`environment.weather.city` 只由天气服务经特权写 `pc4SetWeatherCity` 落盘，渲染端视图经 `pc4SanitizeForRenderer` 永无 latitude/longitude。
- **一次性 V1 迁移**：V2 store 首建把旧 `behavior-config.json` 映射进 V2（marker `.pc4-migrated.json` 按 sha256 前 16 位幂等，失败记 reason；V1 原文件只备份 `.pre-pc4-migration-<ts>` 一次、不改写）。天气城市/授权、任务文本授权、通知、AI 自动参数、运行态一律重置，聊天历史改内存态。升级说明必须写明：**设置已重置、需完全重启、城市与权限需重新设置**。
- 默认值即冻结值（08 分片 `pc4Defaults`）：天气授权/刷新、AI 聊天、任务文本分类、系统通知默认关；本地聊天、物理互动恒可用。改默认值须同时改规格与 `pet-companion-config` 测试。

## 2. V2 协议与主进程分发

- **action 名单冻结**：`pet-lib-pc4-{get,patch,sleep,grant,ack,event,state,weather-get|search|select|refresh|cancel,chat-history|send|cancel|delete|models}`。06-service 按 `pet-lib-pc4-` 前缀直路由进 `pc4Handle`（10-companion-coordinator）。
- **protocol:2 门（D17）**：所有 pc4 请求必须带 `protocol:2`（渲染端 `05-pet-client.js` 的 `request()` 对 `pet-lib-pc4-*` 统一盖 2），缺失/不一致一律回 `{ok:false,error:"protocol_mismatch",restartRequired:true}`，不半兼容。协调器把 weather/chat 转发给后置子服务（`pc4WeatherService`/`pc4ChatService`）前剥除 protocol——子服务键白名单不含它。
- **子服务用 typeof 探测挂接**：协调器读 `typeof pc4WeatherService === "undefined"`，缺席回 `{ok:false,error:"unavailable"}`，不抛错。两服务现都是 Promise 式 `handle(剥前缀 action, req, wc)`；`delegateSvc` 兼容旧回调式第四参 `reply`，`once` 守卫保证只回执一次。**协调器自己的回执恒 `reply(result)` 单参**（`pc4Rep` 包协议字段）；写成 `(wc, requestId, result)` 会让回执丢失且不报错。
- 渲染端 `zuPetClient` 的 V2 方法是真名 `pc4Handshake/pc4Get/pc4Patch/pc4Sleep/pc4Grant/pc4Ack/pc4Event/pc4State/pc4Weather*/pc4Chat*`；`pc4Get/pc4Patch` 成功回执与 protocol:2 `pc4-config` 推送统一吸收进视图缓存（`pc4View()`），其余 `pc4-*` 帧按顶层 `kind` 原样透传订阅者——给帧再套一层外壳会被整帧丢弃。
- grant 链（应用级单权威）：`speak-request` → `pc4-grant`（同时刻至多 1 有效 grant，租约 2000ms；冷却 work 15s/idle 180s/care 900s/meme 30s + 应用级 globalAutoGap 8s，全部从 displayed ack 起算；DND 夜段 [23:00,06:00)）→ `grant.granted{grantId,candidateId,expiresAt}` → 气泡展示 → `pc4-ack(grantId, displayed|dropped)`（幂等）。**denied/丢 ack/过期一律保守锁 grantTtl+该类最短冷却，不重试旧事件**；审批/错误事实 > 手动 > verified 终态 > 关怀 > 工作 flavor > 梗 > 闲聊 > 梦话。
- 冷热：`inject-main.cjs` 是冷文件（变更需完全退出重启，插件副本必须同步提交）；`pet-library.cjs`、`model-puller.cjs`、`overlay.js` 走热换/重注入。主进程依赖仍由 `inject-main.cjs` 注入 `createPetLibraryDefault({...})`（`runPython` 回 stdout 字符串、`chatModels` 同步零联网、`focusTrustedWindow` 恢复首个可信主窗口即返回，另带 `lang`/`now`/`notificationPermission`/`dbFile`/`quotaView`/`chatComplete`）。

## 3. 渲染端生命周期与表现

- **零新增定时器**：核心排期全部 deadline 存表，挂 mascot 既有 100ms 总拍（`05-pet-companion-stage` 的 `presentation.pump` 同时驱动引擎 tick、气泡 TTL/结算/退场摘除；08 桥 `pc4RuntimeBoot` 装配）；舞台禁 setTimeout（退场过渡由 pump 摘除）。主进程唯一允许定时器=天气自动刷新 deadline（12-env-service，城市+consent+auto+可见才武装）。改动后 `overlay-lifecycle.test.cjs` 计时器棘轮 `h.timers.size === 9` 只降不升——**改钉不是选项**。
- **被动读与上报一律无看门**：`zuPetClient.request(action, payload, done, 0)` 走 `requestNoWait`；带看门的请求会在浮层 dispose 后留下定时器，违反「dispose 后零残留」。用户显式动作才保留看门。
- **纯核心纯度铁律**：`ZU_PC4_CORE`（05-pet-companion-core）零 DOM/零定时器/零 IPC，时间经注入 `now()`（单调）/`wall()`（墙钟 DND），随机经注入 `rng()`；`ZU_PC4_RUNTIME` 只依赖核心与注入项，协议握手 `pc4Handshake()` 失败即停用态（零表现、零 grant、零上报），重启/热换经 `globalThis.__zuPc4AppSessionId` 保单例记账。
- **手动睡眠与自动打盹正交**：manual 只认显式操作（菜单/键盘 S/拖拽=明确唤醒并标注；纯 hover 不唤醒；任务/天气/梗绝不唤醒 manual）；一次性动画唯一入口是 `ZU_MASCOT_PC4_API.playAnim`，睡眠意图经 `requestSleepIntent(petKey,"manual",on,source)` 上报 V2 runtime。
- **菜单**：`zuPetMenu.open({ …, onClose })` 在每条关闭路径（handle/门面 close、Esc、Tab、外点、resize、选中、单例替换）同步调一次 `onClose`；换伙伴开菜单必须先 `isOpen()` 为真则 `close(false)`、再登记新让位、最后 `open()`。快捷键门（`zuPetMenuKeyGate`）：合法焦点/悬停 + 非输入/contentEditable + 非 IME + 无模态才触发，不碰事件对象。
- **dispose 归属**：`disposeOverlay`（03 分片）依次 `zuPetMenu.close()`、`zuPetChat.dispose()`、`zuPetEnv.dispose()`、`zuPetCenter.dispose()` 并调 `zuPetClient.dispose()`；陪伴 runtime 的 stop 挂 mascot dispose（08 桥单例）。新增定时器/监听器/子进程必须挂进这条链。
- **额度情绪只消费既有帧**：挂点在 `05-pet-quota-runtime`（跟随分栏主显源），事实通道走 `ZU_MASCOT_PC4_API` 最小事实气泡，不新增轮询或网络；额度事实不进 V2 冷却/租约。

## 4. 动画扩展与物理

- 语义动作 → 专属动作的映射随 `pet-lib-anim-list` 的 `extensions[].animations` 下发；渲染端 `zuPetAnim.extActionFor(petKey, animId, caps)` 翻译，**只回 `actions` 内的 id**。`resolve` 命中扩展回 `{type:"sprite", row:<扩展动作 id>, ext:true, semantic:<原语义 id>}`，调用方据此 `animator.enterExt(row)`。
- 原生睡姿名 `sleepCrouchStart` / `sleepCrouch` / `sleepCrouchEnd`（prone 同）：**无后缀的是 loop 段**；V2 配置只存 `sleepPose`（crouch/prone），睡姿名与扩展动作 id 不同名，必须经映射。
- 标准图集合同（`pet.json`、V1/V2 尺寸、`00-parse`/`01-zip`/`02-image`）不为准展放宽；扩展 sidecar 与图集内嵌在 `15-anim-ext-asset.cjs`，SHA-256 钉死、主进程二次校验，`pet-lib-get-asset` 前置路由只认 key + sha 精确命中。
- 物理唯一调度是既有 rAF `zuMascotPhysTick`（任一动态存在才 arm，全静止即 cancel），禁止第二套计时器；核心层单位 px / px/s / 秒，运行时 `vx/vy` 是 px/tick 适配单位，在边界换算。

## 5. 聊天、天气、语料的硬边界

- **聊天无隐式 fallback**：本地路径恒可用（唯一语料 chat 类 + 轻量意图表，零模型零预算零网络）；AI 聊天仅用户显式发送且模型过 `chatModelCandidates()` 白名单，缺 model-puller → `unavailable` 如实回报，绝不隐式换模型或回退本地。每日预算发起即计（失败、取消也计），设 0 即禁用。**历史是内存态**（按 petKey 隔离 ≤20 轮，只存 {role,text}），重启/热换清空；V1 遗留历史文件只读播种一次、显式删除才移除。任何自动行为（梦话/碎碎念/行为核心）零 `chatComplete` 可达——`tests/pet-companion-chat-service.test.cjs` 静态守卫锁定。
- **天气只走两个 HTTPS 域**：`geocoding-api.open-meteo.com/v1/search` 与 `api.open-meteo.com/v1/forecast`（IP 定位全链已删除）。`consent!==true` 全程零网络；撤销即清快照/缓存/候选、停自动，城市保留但零联网；同名候选按 placeId 精确选择，不按城市名偷换；placeEpoch 随 select/清空/撤权 bump，旧回包即使成功也丢弃；回执不含 IP 与坐标。天气页常驻「Weather data by Open-Meteo.com」归属链接，许可条件发布前复核。
- **语料唯一源**：`docs/pc4/corpus.json` → `python3 scripts/build_corpus.py --check` 生成双端数据片（`05-pet-corpus-data.js` / `16-corpus-data.cjs`），逐字节防漂移；构建期与运行期（`validateCorpus`）双门——id 唯一、配额下限、NFKC+casefold 归一化 zh/en 零精确重复、长度红线，坏语料整构建失败。**禁止第二份词库**：聊天/梦话/台词一律取自生成数据片。
- **任务文本永不过 IPC/日志**：`privacy.localTaskText!==true` 时桥连行文本都不读；开启后也只在渲染端就地分类（05-pet-semantics 纯函数），仅 `{topicId?, memeId?, messageId}` 进 grant 元数据。凭据只在主进程内存，不进回执、日志、推送帧与错误 `detail`；失败回执不带上游 `detail`。通知默认关、窗口聚焦不发、同类去重。

## 6. 测试与验收陷阱

- 切片测试读的是构建产物 `overlay.js` / `pet-library.cjs`：改分片后先 `python3 -B sync_plugin.py` 再跑，变异验证同理（改分片做变异恒绿）。
- 主进程用 `tests/helpers/pet_load.cjs` 的 `loadPetLibrary({ slices, extra })` 加载分片子集；「某分片缺席」的场景用剔除该分片的子集复现。渲染端↔主进程全链回路在 `tests/pet3-loop.test.cjs`。
- **桩必须用 client 的真实导出名 `pc4*`**（P8/N2 教训）：替身 client 要按 `pc4Handshake/pc4Grant/pc4Ack/pc4Event/pc4View/…` 提供方法（参照 `tests/overlay-pet-companion-runtime.test.cjs` 的 `makeClientStub`）；拿旧 V1 名或自造名，`callMethod`/typeof 探测静默拿 undefined，功能无报错地全部 no-op，测试假绿。
- 回路夹具：`deliver` / `push` 的首参是 `{id}` 不是 id；另一窗须先 `tick()` 建立帧订阅。跨 realm `deepEqual` 先展开或 JSON 往返。**测试零联网**：不要发真实 `pet-lib-pc4-weather-search`（会真打 Open-Meteo），网络腿由各服务测试的 fetch 桩覆盖；实验室夹具对注入桩断言全 0（隔离铁律）。
- 新增 body 级根（`.zu-pet3-*`/`.zu-pet-lib-dlg`）要做齐九处登记：`ZU_UI_ROOTS`（独立引号条目）、启动自清、01 的 `ZU_SET_CHILD_MODAL_SEL` / `ZU_SET_OWN_DIALOG_SEL`、05-perf-observe、08 tip 外点豁免、09 `inModal`、10 `isOwnOverlay` / `OWN_LAYER_SEL`、06 no-drag（另起规则）；守护测试是 `overlay-pet-seams`、`overlay-quota-detail-settings`、`overlay-usage-detail-dialog`（钉住串要同步），`specs/ui-design-system.md` §11 的文档级单例计数同步。舞台气泡（`.zu-pc4-bubble`）锚定 mascot 既有舞台，环境层（`.zu-pc4-env-fx-layer`）同窗至多 1 层（模块槽位）。
- `src/overlay` 分片不能单独 `node --check`，只 check 构建产物；`docs/ui/ui-lab.html` 改分片后必须重新生成。
- **部署红线**：V2 store 在宠物根首次启动即触发一次性迁移与设置重置；中间构建（并行会话未收口的 `pet-library.cjs`/`overlay.js`）不得部署到稳定运行目录——会拿用户真实配置做迁移实验。需要试跑用隔离 HOME/夹具，收口后按热换纪律部署（`inject-main.cjs` 冷文件除外）。
