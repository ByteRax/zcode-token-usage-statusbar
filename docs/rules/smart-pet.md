# 智能伙伴 PC4（Pixel Companion 4.0）规则
适用路径：`src/pet/08-companion-config.cjs`..`13-chat-service.cjs`、`16-corpus-data.cjs`、`src/overlay/05-pet-*.js`、`src/overlay/05-pixel-mascot.js` 的行为/舞台接线、`inject-main.cjs` 的 pet 依赖段、`src/puller/03-prompt-enhance-and-exports.cjs` 的 `chatComplete`。**V2 是单一权威**：V1 行为链已整体删除（`pet-lib-bhv-*`/`pet-lib-env-*`/`pet-lib-chat-*` 旧 action、旧行为三分片、渲染分片与 `zuPetBhv` 门面），不要从旧工作树或历史提交补回；与源码、测试冲突时以源码与测试为准。

## 1. 配置与协议
- petKey 两套：接口键 `native:g|c|k|d|w|m0|m1|m2`（迷你三只为 m0/m1/m2）与库包键 `<acp|petdex|cxp|local>-id`。冻结正则两端同款：主进程 `pc4PetKeyValid`、渲染端 `pc4CfgPetKeyValid`，改一处同改另一处；库键 `isPetKey` 不含 `native:*`，不要拿它校验接口键。绝不造 `native:<物种名>`——过不了校验，睡眠/唤醒/菜单静默失效。
- 配置唯一权威在 V2 store `companion-config-v2.json`：全层 `additionalProperties:false`、CAS `expectedRevision` 不符回 `revision_conflict`、锁＋同目录 tmp＋rename 原子写、0600 恒定、损坏备份一次、未知 schemaVersion fail-closed 不按默认覆盖。渲染端 patch 只走叶子白名单。一次性 V1 迁移按 marker 幂等、失败记 reason，V1 原文件只备份不改写；升级说明必须写明**设置已重置、需完全重启、城市与权限需重新设置**。
- action 名单冻结 `pet-lib-pc4-*`；所有 pc4 请求必须带 `protocol:2`（渲染端 `05-pet-client.js` 的 `request()` 统一盖章），缺失/不一致一律回 `protocol_mismatch`＋`restartRequired`，不半兼容；协调器转发 weather/chat 子服务前剥协议字段，自己的回执恒 `reply(result)` 单参。
- 子服务用 `typeof` 探测挂接，缺席回 `unavailable` 不抛错。**测试桩必须用 client 的真实导出名 `pc4*`**：拿旧 V1 名或自造名，`callMethod`/typeof 探测静默拿 undefined，功能无报错地全部 no-op，测试假绿。

## 2. 渲染端表现与生命周期
- **零新增定时器**：核心排期全部 deadline 存表，挂 mascot 既有 100ms 总拍；舞台禁 setTimeout。被动读与上报一律无看门（`request(action, payload, done, 0)`），带看门的请求会在浮层 dispose 后留下定时器，违反「dispose 后零残留」；用户显式动作才保留看门。不得上调 `tests/overlay-lifecycle.test.cjs` 的计时器棘轮钉值来放行新计时器。
- **纯核心纯度**：`ZU_PC4_CORE` 零 DOM/零定时器/零 IPC（时间/随机注入）；`ZU_PC4_RUNTIME` 只依赖核心与注入项，协议握手失败即停用态（零表现、零 grant、零上报）。主进程唯一允许定时器＝天气自动刷新 deadline。
- grant 链应用级单权威：同时刻至多 1 个有效 grant，租约与各类冷却全部从 displayed ack 起算，DND 夜段静默；额度情绪只消费既有帧（挂点 `05-pet-quota-runtime`），不新增轮询或网络，额度事实不进 V2 冷却/租约。
- `zuPetMenu` 每条关闭路径同步调一次 `onClose`，换伙伴开菜单先 `close(false)`、再登记新让位、最后 `open()`；手动睡眠与自动打盹正交，睡眠意图经 `requestSleepIntent` 上报 V2 runtime；物理唯一调度是既有 rAF `zuMascotPhysTick`，禁止第二套计时器。dispose 归属：03 分片 `disposeOverlay` 依次菜单/聊天/环境/中心并调 `zuPetClient.dispose()`，新增定时器/监听器/子进程必须挂进这条链。

## 3. 动画扩展与图集合同
- 语义动作→专属动作的映射随 `pet-lib-anim-list` 的 `extensions[].animations` 下发；渲染端 `zuPetAnim.extActionFor(petKey, animId, caps)` 翻译（raw 扩展 id 直通、events 直查、balance 六档按档序、睡姿按套＋段、池取首个），**只回 `actions` 内的 id**；`resolve` 命中扩展回 `{type:"sprite", row:<扩展动作 id>, ext:true, semantic:<原语义 id>}`，调用方据此 `animator.enterExt(row)`。
- 原生睡姿名 `sleepCrouchStart` / `sleepCrouch` / `sleepCrouchEnd`（prone 同）**无后缀的是 loop 段**；扩展动作 id 是 `sleep-crouch-start` 这类，与姿态名不同名，必须经映射。
- 标准图集合同（`pet.json`、V1=1536×1872 九行 / V2=1536×2288 十一行、192×208、8 列，版本只由尺寸判定）不为准展放宽；扩展 sidecar 与图集内嵌在 `src/pet/15-anim-ext-asset.cjs`，SHA-256 钉死、主进程二次校验，`pet-lib-get-asset` 前置路由只认 key＋sha 精确命中（同键换包不套用旧扩展）。核心层速度一律 px/s 轨迹模型，运行时 `vx/vy` 是 px/tick 适配单位，在边界换算（旧 px/tick 甩抛仅预览或 physics.enabled=false 保留）。

## 4. 聊天、天气、语料与隐私
- 聊天本地路径恒可用（语料＋意图表，零模型零预算零网络）；AI 聊天仅用户显式发送且模型过 `chatModelCandidates()` 白名单，缺 model-puller 如实回报 `unavailable`，绝不隐式换模型或回退本地。每日预算发起即计（失败、取消也计），设 0 即禁用；历史是内存态（按 petKey 隔离 ≤20 轮），重启/热换清空。
- 天气只走 `geocoding-api.open-meteo.com` 与 `api.open-meteo.com`（IP 定位全链已删除）；`consent!==true` 全程零网络；撤销即清快照/缓存/候选、停自动，城市保留但零联网；同名候选按 placeId 精确选择，不按城市名偷换；placeEpoch bump 后旧回包即使成功也丢弃；回执不含 IP 与坐标。
- **语料唯一源**：`docs/pc4/corpus.json` → `python3 scripts/build_corpus.py --check` 生成双端数据片，逐字节防漂移；构建期与运行期双门校验，坏语料整构建失败。**禁止第二份词库**：聊天/梦话/台词一律取自生成数据片。
- 任务文本永不过 IPC/日志（`privacy.localTaskText!==true` 时连行文本都不读）；凭据只在主进程内存，不进回执、日志、推送帧与错误 `detail`；通知默认关、窗口聚焦不发、同类去重。

## 5. 测试与部署
- 切片测试读的是构建产物 `overlay.js` / `pet-library.cjs`：改分片后先 `python3 -B sync_plugin.py` 再跑，变异验证同理；子集加载用 `tests/helpers/pet_load.cjs`，全链回路在 `tests/pet3-loop.test.cjs`；测试零联网（网络腿由 fetch 桩覆盖），实验室夹具对注入桩断言全 0。
- 新增 body 级根（`.zu-pet3-*`/`.zu-pet-lib-dlg`）做齐八处登记（清单见 DESIGN.md §7 与 `tests/overlay-usage-detail-dialog.test.cjs` 的登记用例）。
- **部署红线**：V2 store 在宠物根首次启动即触发一次性迁移与设置重置；中间构建（并行会话未收口的 `pet-library.cjs`/`overlay.js`）不得部署到稳定运行目录——会拿用户真实配置做迁移实验。需要试跑用隔离 HOME/夹具；`inject-main.cjs` 是冷文件（变更需完全退出重启，插件副本必须同步提交）。
