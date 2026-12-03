# 智能伙伴 3.0 · 行为配置 sidecar 与扩展分发器（角色 G）

依据：冻结接口 `interfaces.md`（v1，2026-12-03）§0/§2/§3/§4/§5/§11.2/§12、主 Agent addendum（2026-12-03：`onDbEvent` 转发、`o.deps` 形状、`primarySpeaker` 主进程只按偏好判定）、工作包 `specs/05-CONFIG-SECURITY.md` §1–§3/§5、G09/G12、REVIEW R07/R14。本规格先于实现与测试落笔；与冻结接口冲突时以接口为准。

## 0. 归属与文件

| 文件 | 性质 |
|---|---|
| `src/pet/08-behavior-config.cjs` | 纯逻辑：默认值、允许路径表、校验/归一/应用 patch、能力表构造。顶层零副作用 |
| `src/pet/09-behavior-store.cjs` | sidecar 存储：CAS、锁、原子写 0600、损坏备份 |
| `src/pet/10-behavior-service.cjs` | 行为服务 + 扩展分发器（`petExtHandle`/`petExtDisposeAll`/`petExtOnDbEvent`/`PET_EXT_REQ_KEYS`/`PET_BHV_REQ_KEYS`） |
| `src/pet/06-service.cjs` | 最小挂钩（§6，接口 §11.2；其余不动） |
| `src/overlay/05-pet-config-core.js` | 渲染端纯核心：默认值镜像、意图合并、路径读、UI 元数据表。顶层零副作用 |
| `tests/pet-behavior-config.test.cjs`、`tests/pet-behavior-service.test.cjs`、`tests/overlay-pet-config-core.test.cjs` | 回归 |

不新增根运行模块、不新增分发文件（零清单登记）：`pet-library.cjs` / `overlay.js` 已在全部清单内，新增分片由 `scripts/build_pet.py` / `build_overlay.py` 按字典序自动拼接。不改 `05-config.cjs`（分片拼接后共享同一 CommonJS 作用域，锁/原子写 helper `petCfgAcquireLock`/`petCfgReleaseLock`/`petCfgReplaceFile`/`petCfgEnsureRoot`/`petCfgDefaultRoot` 直接复用，无需导出改动；旧 7 键白名单与既有语义原样）。

## 1. sidecar 文件与 schema（接口 §4 冻结）

- 路径：`<petStoreDefaultRoot>/behavior-config.json`，与旧 `config.json` 同根（`~/.zcode/zusage-pets/`，env `ZUSAGE_PETS_DIR`/`ZCODE_DESKTOP_HOME_DIR` 同款解析），不同文件、不同锁（`behavior-config.json.lock`）、不同事务域。旧 loader、`overlay_install.py` 同步链（只写 `RUNTIME_FILES` 枚举文件、无删除逻辑）与旧 `config.json` 链互不感知。
- 文档：`{schemaVersion:1, revision:int≥0, …下列键}`；**默认值即冻结值**：

```
primaryPetKey: null
work:         {enabled:true, bubble:true, showTaskDetails:false}
balance:      {enabled:true, sourceMode:"follow", fixedSourceKey:null, lowThreshold:20, cooldownMin:30}
notification: {enabled:false, whenFocused:false, completion:false, goal:true, waiting:true, error:true, exhausted:true}
whisper:      {mode:"normal", customMin:8, autoAI:false, dailyMax:20, aiDream:false}
weather:      {mode:"manual", city:null, lookupConsent:false, ipConsent:false, chatContextConsent:false}
physics:      {preset:"bouncy", enabled:true, slingshot:true, collide:true, freeThrow:false, freeGravity:false}
sleep:        {dreamEnabled:true, dreamMin:15, dreamMax:30, poseSet:"random"}
chat:         {mode:"follow", providerId:null, modelId:null, historyRounds:6, outputLimit:512}
pets:         {}          // ≤64 键；每键 {persona:"", sleepSetId:"default"}
```

- 枚举/范围：`balance.sourceMode follow|fixed`、`lowThreshold 1..95`、`cooldownMin 5..240`、`whisper.mode quiet|normal|lively|custom`、`customMin 2..120`、`dailyMax 0..100`、`weather.mode manual|ip`、`physics.preset steady|bouncy|playful`、`sleep.dreamMin 5..120`、`sleep.dreamMax 10..180` 且 **> dreamMin**（跨字段）、`sleep.poseSet random|crouch|prone`、`chat.mode follow|fixed`、`chat.historyRounds 0..20`、`chat.outputLimit 64..1024`、`pets.*.sleepSetId default|crouch|prone`。
- 布尔严格 `typeof === "boolean"`；整数必须 `Number.isInteger`；字符串长度按码点（`[...s].length`）；`revision` 负数/非整数拒绝。
- 危险键：任何层级的 `__proto__`/`constructor`/`prototype` 一律拒绝；`pets` 键必须过 `petBhvPetKeyValid`（接口 §1 冻结正则 `/^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/`，与库键 `isPetKey` 是两套：库键不含 `native:*`）。
- 形状值：`persona`（≤2000 码点、无控制字符）、`weather.city`（≤80）、`chat.providerId`（≤120）、`chat.modelId`（≤200）、`balance.fixedSourceKey`（≤120）可空字符串或 null，且拒绝 URL/路径形态（含 `://`、以 `/` 或 `\` 开头、盘符 `X:\`、含 `../` 或 `..\`）。
- `petBhvValidateDoc(doc)`：严格校验整文档——顶层键集恰为上列 12 键（多余/缺失/数组/非对象一律 false）、分区对象键集恰为其子键、`pets` ≤64 键。存量文档校验失败 = `corrupt`（fail-closed）。

## 2. patch 协议（扁平点路径，接口 §4）

- `pet-lib-bhv-set.patch` 是**扁平点路径**对象（如 `{"work.bubble":false,"pets.acp-xx.persona":"…"}`）。`petBhvNormalizePatch(patch)` 逐键校验：
  - 每键必须命中允许路径表 `PET_BHV_PATHS`（固定路径）或匹配 `pets.<petKey>.persona|.sleepSetId`（动态）；未知路径/危险段 → 该键进 `invalidKeys`。
  - `pets.<petKey>` 值为 `null` 表示删整项（值非 null 的裸 `pets.<petKey>` 一律 invalid）。
  - 全部键合法 → `{ok:true, ops:[…]}`；任一非法 → `{ok:false, invalidKeys:[…]}`（不碰磁盘）。
- `petBhvApplyPatch(doc, patch)`：纯函数——深拷贝入参后应用已校验 patch，返回新 doc，绝不改入参；非法键 throw `invalid`。
- 跨字段：应用后若 `sleep.dreamMax <= sleep.dreamMin` → `invalid`，`invalidKeys:["sleep.dreamMax"]`。

## 3. 存储（`petBhvStoreCreate({root, log, now})`）

- 返回 `{get(), set(expectedRevision, patch), dispose()}`；文件 `behavior-config.json`；锁 `behavior-config.json.lock`（复用 `petCfgAcquireLock`，marker `ns:"pet-behavior"`）；原子替换复用 `petCfgReplaceFile`；库根 `petCfgEnsureRoot`/`petCfgDefaultRoot` 同款。
- `get()`（同步）：缺文件 = 默认值（revision 0）**锁内首建落盘**（幂等，二次读取不改写；与 05-config 同款防并发覆盖）；读侧上限 256 KiB（超出 = corrupt）；JSON 用 `parsePetJson` 严格解析（重复键/`__proto__`/NaN/Infinity 文法级拒绝）→ `petBhvValidateDoc` 严格校验。成功返回 `{revision, doc}`；损坏/未知 schema `throw petErr(code)`。
- `set(expectedRevision, patch)`（恒返回 Promise）：先 `petBhvNormalizePatch` 验参 → 锁内重读 → `revision !== expectedRevision` 即 `{ok:false, error:"conflict", revision, doc}`（附当前权威）→ 应用 patch → 跨字段/整文档校验（失败 `{ok:false, error:"invalid", invalidKeys}`）→ `revision+1` 以 **0600** 原子写 → `{ok:true, revision, doc}`。`schemaVersion!==1` → `{ok:false, error:"unsupported_schema"}` **不写**；损坏 → `{ok:false, error:"corrupt"}` 不写。
- 损坏备份：读到损坏 JSON 或 `schemaVersion!==1` 时，先把原字节安全拷贝为 `behavior-config.json.corrupt-<时间戳>`（同内容只备一次），**绝不**按默认值覆盖原文件、绝不删除原文件。
- 断电模拟：空文件 / 半写 / 截断全部落 `corrupt`（识别，不静默重建）。写入序 tmp 全量写完 → rename，读者只见完整新旧之一。
- `dispose()`：本存储无定时器/监听器，幂等 no-op（契约占位，服务层持有 disposed 语义）。

## 4. 行为服务（`petBhvServiceCreate(ctx)`）

`ctx = {store, config, push, deliver, broadcast, log, now, deps}`。处理 4 个 action（请求键见 `PET_BHV_REQ_KEYS`；键集精确校验，多余键 `{ok:false,error:"invalid"}`；成功回执带 `protocol:1`）：

| action | 语义 |
|---|---|
| `pet-lib-bhv-get` | `{ok, revision, doc, caps}`；store 错误映射为 `{ok:false, error:corrupt|unsupported_schema|io_error}` |
| `pet-lib-bhv-set` | CAS 写；成功 `{ok, revision, doc}` 后广播 `bhv` 帧；conflict 附当前 `revision`+`doc`；invalid 附 `invalidKeys[]` |
| `pet-lib-sleep-set` | 权威睡眠表（见下）；成功 `{ok, revision, sleep, primarySpeaker}` 后广播 `bhv` 帧 |
| `pet-lib-anim-list` | `typeof petAnimList === "function" ? petAnimList() : {extensions:[], caps:{supported:false}}` → `{ok, extensions, caps}` |

- **睡眠权威状态**：内存 `Map<petKey,{state:"awake"|"asleep",epoch:int≥0,at}>`，不持久；重启全醒（空表 = awake）；`dispose` 清空。
  - `sleep-set` 入参：`petKey` 过 `petBhvPetKeyValid`、`state ∈ awake|asleep`、`epoch` 整数 ≥0，否则 `invalid`。
  - epoch 守卫：`epoch < 已存 epoch`（缺省 0）→ `{ok:false, error:"stale_epoch"}`（附当前 `sleep`+`revision` 供重基）；`epoch >= 已存` 接受并覆盖（同 epoch 后到者赢，帧广播收敛各窗）。
- **primarySpeaker（主 Agent addendum 裁决）**：主进程不做花名册推断——回执与 `bhv` 帧里的 `primarySpeaker` = `doc.primaryPetKey` 且该键当前权威状态醒着（不在睡眠表 = awake）→ 偏好键，否则 `null`。「同舞台稳定顺序首个醒着已启用」的兜底由**渲染端** `zuPetBhv.primarySpeaker(rec)` 计算（角色 C）。
- **bhv 帧**（接口 §3）：`{protocol:1, kind:"bhv", bhvRevision, sleep, primarySpeaker}`；经 `ctx.broadcast` 广播全部可信窗口，broadcast 缺席退化为只推发起窗（`ctx.push`）。
- `revision` 来源：服务缓存最近一次 store 读/写结果（懒加载一次），避免 sleep-set 触发磁盘读。
- **caps**（接口 §2）：装配期算一次——`{protocol:1, notify:{supported,reason?}, env:{supported:true}, chat:{supported,reason?}, chatModels, sleepSync:true, extensions, eventSource}`；`notify.supported = !!(deps.windowActivity && deps.Notification && deps.notificationPermission)`、`chat.supported = typeof deps.chatComplete === "function"`、`chatModels = typeof deps.chatModels === "function"`、`extensions = typeof petAnimList === "function"`、`eventSource = typeof deps.dbFile === "function" ? "db-observer" : "none"`。装配方（inject-main）没给的依赖一律 `supported:false` + `reason:"restart-required"`，UI 显示「需完全重启后可用」。

## 5. 扩展分发器（10 分片；接口 §11.2 + addendum）

- `PET_EXT_REQ_KEYS = Object.assign({}, PET_BHV_REQ_KEYS, typeof PET_NOTIFY_REQ_KEYS !== "undefined" ? PET_NOTIFY_REQ_KEYS : {}, …ENV/CHAT/ANIM 同款)`——各角色分片自声明键表，G 只合并。
- `petExtHandle(ctx, action, req, wc)`：`PET_EXT_REQ_KEYS` 查表（own-property，无 → `{ok:false,kind:"unsupported",error:"unsupported"}`）→ 请求键集精确校验 → 路由：`pet-lib-bhv-*`/`sleep-set`/`anim-list` → 本服务（惰性创建）；`pet-lib-notify-*` → `petNotifyCreate(ctx)`、`pet-lib-env-*` → `petEnvCreate(ctx)`、`pet-lib-chat-*` → `petChatCreate(ctx)`，全部 `typeof X === "function"` 守卫，工厂缺席 → 该动作 `unsupported`。
- `petExtDisposeAll(ctx)`：逆序 dispose 已建子服务；disposed 后 `petExtHandle` 一律回 `unsupported`、`petExtOnDbEvent` no-op。
- `petExtOnDbEvent(ctx, ev)`：只转发通知服务的 `onDbEvent(ev)`（E 的 `petNotifyCreate(ctx)` 返回对象带该方法）；服务缺席 no-op；dispose 后 no-op；异常吞掉记 log。
- **06 挂钩形状**（最小）：`createPetLibrary(deps)` 增加 `extHandle`/`extDispose` 两个可选 dep（`createPetLibraryDefault` 绑定 ctx 后注入；直接构造内层工厂的既有测试不传 → 零行为变化）。`handle()` 在 requestId 校验与前缀门之后、`PET_LIB_REQ_KEYS` 查表之前：命中 `PET_EXT_REQ_KEYS` 即 `extHandle(action, req, wc)`。`disposeAll()` 末尾调 `extDispose()`。`createPetLibraryDefault()` 装配扩展上下文并把返回对象挂 `onDbEvent`。

## 6. `handle()` 挂钩顺序与 RoutePre（主 Agent addendum #2）

`handle()` 内的顺序固定为：requestId 校验 → 前缀门 → **扩展动作路由**（`petBhvExtHasAction` → `extHandle(action, req, wc)`）→ `PET_LIB_REQ_KEYS` 查表（未知动作 unsupported）→ **键集精确校验**（多余键 `invalid`）→ **RoutePre**（`typeof petAnimExtRoutePre === "function" && petAnimExtRoutePre(action, req, wc)` 命中即 return，由 H 的 `14-anim-ext.cjs` 复用既有送块管线）→ 既有 switch。RoutePre 放在键集校验之后：多余键不能借道绕过校验；H 切片缺席时 `typeof` 守卫零行为变化。`petAnimExtRoutePre` 语义由 H 定义（仅 `pet-lib-get-asset` 精确命中内置智谱娘扩展图集的 `key`+`sha256` 时送块并返回 true，其它一律 false）。

## 7. `createPetLibraryDefault` 装配与 `o.deps`

```
petBhvExtAssemble({ root, store, config, push, deliver, broadcast, log, now, electron, deps }) → { handle, disposeAll, onDbEvent }
deps（inject-main 注入，全部可选，旧 loader 缺失 → caps supported:false + reason:"restart-required"）:
  windowActivity: () => "focused"|"visible"|"hidden"
  Notification: <electron Notification 构造器> | null
  notificationPermission: () => "granted"|"denied"|"notdetermined"|"unknown"
  runPython: (argsArray, timeoutMs) => Promise<{stdout, stderr}>
  dbFile: () => <abs path to db.sqlite>
  zusagePy: <abs path to zusage.py>
  quotaView: () => quotaClient.view() | null
  chatComplete: (providerId, modelId, messages, opts) => Promise
  chatModels: () => [{providerId, modelId, ...}]
  focusTrustedWindow: () => void
```

返回对象额外挂 `onDbEvent: petExtOnDbEvent`（inject-main 的 `fireDbEvent()` watchDb 去抖回调调用；本角色不传真事件语义，只做转发管道——惰性创建通知服务、服务缺席 no-op、dispose 后 no-op，见主 Agent addendum #1）。

## 8. 渲染端核心（`src/overlay/05-pet-config-core.js`，角色 B/C 消费面）

- `ZU_PET_CFG_DEFAULTS`：§1 冻结默认值的渲染端镜像（与主进程默认一致，测试对拍）。
- `zuPetCfgClone(doc)`：深克隆（JSON 往返，sidecar 是纯 JSON）。
- `zuPetCfgPathGet(doc, "a.b")`：点路径读，逐段 own-property，危险段/缺失 → `undefined`。
- `zuPetCfgIntentMerge(prev, next)`：扁平点路径意图合并——不同路径保留、同路径 next 覆盖（最新值胜出）；危险键（`__proto__`/`constructor`/`prototype`）与非字符串键丢弃，其余照常（不抛错，防御式）。解决 `petLibCfgPending` 单槽「最后一个覆盖此前」丢字段问题（R07）。
- `zuPetCfgIntentDropPath(intent, prefix)`：返回新对象，剔除 `key === prefix` 或 `key` 以 `prefix + "."` 开头的条目（移除宠物/重载清理，不动入参）。
- `zuPetCfgPetKeyValid(key)`：与主进程同款冻结正则。
- `ZU_PET_CFG_UI`：每个可编辑路径的控件元数据表 `{path: {kind:"toggle"|"enum"|"int"|"text", zh, en, enum?, min?, max?, section}}`，供 B 的设置页生成控件；不承载行为。
- 顶层零副作用：只 `var`/`function`/`const` 数据；跨分片引用只在调用时解析。

## 9. 兼容与不变量

- v1 旧 `config.json` 完全不受影响：旧链文件名、锁名、键白名单、CAS 语义、既有 9 个 action 与 `pet-config-*` 测试逐字保持。
- 旧 loader（缺 `o.deps` / `onDbEvent`）：装配不报错、caps 降级、`pet-lib-bhv-*` 照常可用（sidecar 是本模块内自足能力，不依赖注入）。
- 移除/重载：宠物移除后睡眠表残留条目无害（悬空），`primarySpeaker` 按偏好键是否醒着判定不读花名册；`disposeAll` 后重装配 = 新服务、空睡眠表（重启全醒）。
- 全员休息（渲染端清空 `enabledCustomIds`，属旧配置域）：主进程不感知、不重置睡眠表、不改 `primaryPetKey` 偏好（规格 05 §1「失效主伙伴回退不擅自改偏好」）；旧 epoch 的 `sleep-set` 不能复活新 epoch 状态。
- 回退：revert 后旧版读不到 `behavior-config.json` 也不破坏（文件留在库根，旧代码不认识即不碰）；旧 `config.json` 永不被新链写入。

## 10. 测试矩阵（对照 G09/R07/R14）

`tests/pet-behavior-config.test.cjs`：默认值逐键对拍、每条路径合法/非法值（布尔严格、整数边界、枚举、码点长度、64 宠上限、危险键、NaN/Infinity、URL/路径形态、`pets.<key>:null` 删除）、ApplyPatch 纯度。
`tests/pet-behavior-service.test.cjs`：v1 旧 config 不受影响、sidecar 首建/读回、CAS 两窗冲突（一成一 conflict 附 doc）、独立字段快速操作不丢、同字段新值胜出、全员休息 barrier 不复活、移除/重载、损坏备份不覆盖、未知 schemaVersion 不写不降级、断电三态、`bhv` 帧广播、睡眠 epoch 迟到拒绝、旧 loader caps 降级、扩展动作键集精确校验、扩展 action 在旧 `PET_LIB_REQ_KEYS` 之外可路由、`onDbEvent` 转发/缺席 no-op/dispose 后 no-op。
`tests/overlay-pet-config-core.test.cjs`：意图合并（含危险键丢弃）、路径读、默认值克隆、DropPath。

补充测试：`petAnimExtRoutePre` 三态（命中扩展哈希拦截不进原 handleGetAsset、未命中回原流程 `not_found`、H 切片缺席 typeof 守卫不抛错）、`onDbEvent` 转发一次/缺席 no-op/dispose 后 no-op（addendum #1/#2）。`tests/helpers/pet_load.cjs` 加可选 `opts.extra`（测试替身源码注入，附加式，不影响既有调用方）。
