# Review 05 · 渲染端底座（注册表 / 共享 store / 门面）与既有分片钩子

- 审查快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.uRygfalQJx/rc`（活动树 `.worktrees/resource-center` 同基线，`05-resmon-tooltip.js` 除外）
- 基线对照：主工作树 v497（只读）。所有测试经 `/tmp/rc-guard/run.py` 看门狗运行，未出现退出码 3。
- 范围：`05-resmon-registry.js`、`05-resmon-store.js`、`05-resmon-zz-boot.js`；既有分片钩子逐段 diff（00/05-rotator/06/07/08/09/11/12/turn-stats.js）；01/02/03/04/05-project/10/11-badge 逐字节零差异（diff 0 行，实证既有 Token/速度/费用/额度/上下文/Git 链路无任何改动）。

## 结论

无 BLOCKER。2 项 MAJOR：①帧代际校验与冻结规格 §4.4 相反（向下跳变被接受——实现是对的、规格文本是错的，但二者必须先改本文件对齐，否则未来按规格"修复"会打断 sysmon-client 热换）；②冻结规格要求的 256KB 帧丢弃校验完全未实现（`ZU_RC_FRAME_HARD` 死常量）。

## BLOCKER

无。

## MAJOR

### M-1 帧代际校验与冻结规格 §4.4 相反：gen 向下跳变被接受

- 位置：`src/overlay/05-resmon-store.js:71`
- 原文：`if (zuRcSData && v2.gen === zuRcSData.gen && !(v2.seq > zuRcSData.seq)) { zuRcSDiag.drop++; … return; }`
- 规格：`specs/resource-performance-center.md` §4.4「gen **不小于**已收到的代际、同代际 seq 严格递增（乱序 / **旧代际整帧丢弃**）」。
- 实现：只丢弃「同代际 seq 不递增」；`v2.gen < zuRcSData.gen` 的旧代帧整帧接受并覆盖（注释 66 行「代际变化视为新采样会话」）。
- 判断：实现行为**疑似正确且必要**——sysmon-client.cjs 是热换模块，每次热换后代际计数从头开始，若按规格字面丢弃低代帧，渲染端在主进程热换后将永远收不进新数据；`tests/overlay-resmon-store.test.cjs:96-98` 也把「gen 2 seq 1 接受」锁成了预期行为。但冻结接口文件自declared「改名、改签名、改字段语义必须先改本文件」，现状是规格与实现矛盾、且无任何文档记载该偏差。风险：后人按 §4.4「修复」代码会打断热换链路；另外 `v2.gen` 缺失（undefined）时首帧被接受且 `gen` 存为 undefined，防御不完备。
- 建议：改规格 §4.4（明确「gen 回退视为采样器重启、整帧接受并重置 seq 基线」，可要求帧携带采样器启动 epoch 以区分真乱序）；同时给 `v2.gen`/`v2.seq` 补 `typeof number && isFinite` 门。

### M-2 冻结规格的 256KB 帧丢弃校验未实现（死常量）

- 位置：`src/overlay/05-resmon-store.js:15` `var ZU_RC_FRAME_HARD = 262144;` —— 全仓唯一出现处，`zuRcStoreOnFrame`（67-86 行）从未使用。
- 规格：§4.4「帧体积超过 256KB 丢弃」；分片头注释（第 4 行）也自称「帧在校验前按不可信输入处理」。
- 影响：超限帧会被完整跑一遍 `zuRcSCleanObj` 清洗。清洗本身有界（每帧 ≤64 样本 × 64 键 × 64 元素 × 128 字符，理论上限 ~32MB 瞬时开销），且主进程侧有 64KB 上限，实际风险低——但这道防线是规格明文要求、常量已定义却被遗忘。
- 建议：`zuRcStoreOnFrame` 入口按粗估（`frame.v2.s` 键数或 JSON 长度）实现该检查，或删除常量并同步改规格。

## MINOR

1. **O8 句柄清理分支被 rc 包装失效**（`src/overlay/03-deterministic-turns-and-verbs.js:606-616` + `05-resmon-zz-boot.js:162-167`）：`disposeOverlay` 尾部 `if (window.__zusageDispose === disposeOverlay) { delete window.__zusageDispose; … }` 要求链顶是自身；zz-boot 包装后链顶恒为 rc 包装，该分支永不触发——dispose 后 `__zusageDispose/__zusageUpdate/__zusagePluginUpdate/__zusagePluginResult/__zusageGitState/__zusageDeliverTurnText/__zusageSidWs/__zusagePaneScopes` 八个 window 句柄不再删除，旧代闭包滞留到下一次注入。基线 v497 行为是 delete。建议 rc 包装在 `prevDispose()` 后复刻同款自删语义。
2. **`window.__zusageRc` 不随 dispose 摘除**（`05-resmon-zz-boot.js:144-159` `zuRcDispose` 未清理）：dispose 后句柄引用旧代闭包，直到下一代首个 `zuRcExpose`（首帧或 600ms 对账拍）按 `gen` 替换。与 `__zusageDiag` 同级问题，量级小。
3. **`cls:"muted"` 超出冻结接口枚举**（`05-resmon-store.js:279`；接口 §B.4 只列 `""|green|yellow|red|dim|blue|purple`）：CSS `.zu-rc-muted` 在 topbar:33 / tooltip:89 已定义、测试已锁（store 测试 202 行），属接口文档漂移，需补进 §B.4。
4. **守卫不对称：只探测 `zuRcRegReady` 不探测 `zuRcNormalizeCfg`**（`00-boot-state-i18n.js:199-203`、`06-instance-dom-and-styles.js:3363`）：`loadSysmonCfg` 里 `var nsc = (typeof zuRcRegReady === "function" && zuRcRegReady()) ? zuRcNormalizeCfg : …` 在 try 之外——只装了 registry 分片、没装 zz-boot 的假想部分切片会 ReferenceError（06 处同款在 try 内无此问题）。完整 overlay 恒两分片同在，仅影响未来切片夹具。
5. **`zuRcSevSmoothed` 每次调用 `JSON.stringify(cfg.thresholds)`**（`05-resmon-registry.js:357`）：每视图渲染一次（topbar 2Hz × 可见指标数），小对象可接受但可预缓存；另外 stamp 非 number 时「同拍幂等」失效（每个调用都算新拍），现网 `zuRcSValid` 强制 sampledAt 为有限数值（store:45），仅理论边界。
6. **`zuRcSettingsLive` 的 querySelector 在面板关闭时每 600ms 对账拍必跑一次**（`05-resmon-zz-boot.js:86-92`）：1 秒节流时间戳只在分区可见时更新，分区不可见/面板关闭时每个 tick 都执行 `document.querySelector('.zusage-panel.open .zu-settings-section[data-sec="resmon"]')`。单选择器开销 µs 级，非热点，仅记录。
7. **`ZU_RC_SEV` 项目键不主动清理**（`05-resmon-registry.js:349`，`storage:system:<projectPath>`）：仅 dispose 清空；键数有界（≤33 指标键 + 项目路径数），量级 KB 级。

## 测试缺口（变异记录）

全部经看门狗运行；变异 1-2、4 打在分片源（`readOverlayPart` 直读），变异 3、5 打在 `overlay.js` 产物（`getNamedSlice` 直读），改后均已还原并复跑 `build_overlay.py --check` 通过。

| # | 变异内容 | 期望变红 | 实际结果 |
|---|---|---|---|
| M1 | `05-resmon-registry.js:141` 配置迁移丢显式 false（`bool(v, def.on)` → `v===undefined ? def.on : true`） | registry 测试「v1→v2 归一化：旧键旧值一律保留」 | ✅ 杀死：not ok 3（pass 10 / fail 1） |
| M2 | `05-resmon-registry.js:151` `enabledScopes` 缺省改单范围（`["system"]`） | 默认三范围断言 | ✅ 杀死：not ok 4 + store 视图 4 例（fail 5），经 compareScopes 默认补齐路径间接覆盖 |
| M3 | `overlay.js` 去掉 `sysmonFaceHtml` 的 zuRcMounted 抑制行 | `overlay-sysmon`/`overlay-settings` | ❌ **未杀死：122 用例全绿——测试缺口**。门面分片 `05-resmon-zz-boot.js` 零测试加载；`sysmonFaceHtml` 抑制、`forPreview` 例外、`syncSysmonChip` 早退、`sysmonWantRecalc` 并集、`loadSysmonCfg` RegReady 分支、00 的 rc 块挂载、12 的设置分区几何判位，全部无任何用例（grep 证实仅 registry/settings 分片自身有直接测试） |
| M4 | `05-resmon-registry.js:260` `zuRcSetCfg` 跳过 strict 校验（`errors.length && false`） | setCfg 阈值拒绝断言 | ✅ 杀死：registry not ok 6 + settings not ok 47（fail 2） |
| M5 | `overlay.js` VERSION 改回 v497 | 三处版本锁（notes:609 / substat:294 / subagent-row:421） | ✅ 杀死：not ok 71、not ok 93（fail 2，覆盖 notes 与 substat/subagent-row 的 version 契约） |

其它缺口：`gen 向下跳变接受`仅作为行为锁存在于 store 测试（87-99 行），与规格文本的矛盾没有契约测试钉住（见 M-1）；ring 的 512 点/15min 双上限、`ZU_RC_EVENT_MAX` 有测试，帧体积上限因未实现而无测试（与 M-2 互证）。

## 待验证假设

- 旧 loader（未重启）的 V1 `normalizeSysmonCfg` 收到带 `rc` 键的 cfg 时按未知键忽略（00:695-698 的挂载仅在 schemaVersion===2 时发生，主进程侧兼容属 sysmon 域审查范围，本域未运行宿主实测）。
- ring 内存估算（≤33 键 × ≤512 点 × ~80B ≈ 1.2MB 上限）为静态推算，未跑内存实测。
- `zuRcTopSync` master-off 时不残留 250ms 尾随定时器：静态读码确认（topbar:117-124 先拆后返），未在 VM 里跑定时器断言（属 topbar 分片审查者）。

## 已核对无问题项

- **加载顺序安全**：三个新分片顶层仅 var/function 声明 + zz-boot 两个自包含 IIFE；`zuRcRegNormalize` 所依赖的 `ZU_RC_*` var 在 registry 顶层已赋值、`normalizeSysmonCfg`/`state`/`MY_GEN`/`perfMs`/`stale` 均在 00（00:51/60/52/910）先于 zz-boot 执行；`loadSysmonCfg` 经 `zuRcRegReady()` 防「函数已提升、var 未赋值」，`state.sysmonCfg` 初值保持 V1 归一化、V2 升级由 zz-boot 顶层 IIFE 完成（00:713 注释明示）。此前「state 字面量调注册表函数」类崩溃无复发路径。
- **配置迁移**：旧键旧值（含显式 false、自定义 intervalMs 3000/diskIntervalMs 120000、warnColors/projectVol false）逐项保留（registry 测试 79-108 锁定）；`state.show.sysmon` 默认关且迁移不触碰；未知键保留（`for k in c` 兜底，store 测试 142-143）；`enabledScopes` 缺省三范围、显式空退 `["system"]`；`mem≡memory`/`disk≡storage` 双向同值（140-143）；strict 校验拒绝四种非法阈值关系、非法不写不持久（174-181），读路径遗留非法 `badMs≤warnMs` 按上游同款修正（173）；非对象/损坏输入走 `obj()`/catch 回默认（与 V1 行为一致，未新增静默重建）。
- **store**：ring 有界（512 点/15min 双上限、同 sampledAt 幂等覆写、乱序丢弃、掉样成缺口）；同代际 seq 严格递增；NaN/Infinity→null 且有效 0 保留；注册键白名单 + 状态枚举 + sampledAt 必填；本地样本跨主进程帧保留、首帧前可读；视图模型 loading/stale/error/unavailable/notApplicable/disabled/unknown 派生齐全、过期显「最后有效值+dim+不参与告警」；`storage:system` 走 V1 主卷 + `sysmonProjectFrame` 按窗裁剪、项目卷优先且不借别的项目。
- **既有链路零回归**：01/02/03/04/05-project/10/11-badge 零差异；`sysmonFaceHtml` 仅加第 5 参 + 首行抑制（`forPreview` 例外保设置卡预览）；`syncSysmonChip` 早退仍先走 `restoreSysmonChip()`；`sysmonWantRecalc` 并集在顶栏/Tooltip 未挂载时结果与 V1 逐位相同（`zuRcTopWants().want=mounted&&master`）；`turn-stats.js` 四处钩子全 typeof+try/catch、`window` 缺失时零操作，既有预算/合并逻辑逐字未动；07/08/12/05-rotator 仅 `zuRcMarked` 单次包装（闭包顶层、非函数体内，无自递归双计）。
- **生命周期**：门面自身零定时器零监听；`zuRcDispose` 六个子模块 Dispose 全在链上且各自幂等、逐个 try/catch；总开关关/legacy/移动模式由 `zuRcTopSync`（拆挂+零定时器）/`zuRcOnFrame`/`zuRcTick` 的 `zuRcMobile()`+门控承接；`window.__zusageDispose` 包装保留旧链、逐代重建不累积（03:618 每代重装 → zz-boot 每代重包）。
- **热路径**：`zuRcOnFrame` 每帧 = 清洗入库（有界）+ 小对象 stringify 签名 + 顶栏/设置节流对账；无 DOM 全扫、无几何读取、无深拷贝（深拷贝仅 `zuRcSetCfg` 用户动作）；门面未新增任何 window scroll/resize 监听、未新建定时器。
- **版本锁**：`VERSION = "v498"` 与台账条目格式正确，三处测试锁齐（notes/substat/subagent-row）。
- **测试基线**：8 个相关测试文件 275 用例全绿（watchdog，430ms）；`build_overlay.py --check`、`node --check overlay.js`、`test_test_file_layout.py` 通过。
