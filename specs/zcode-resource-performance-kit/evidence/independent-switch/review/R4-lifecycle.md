# R4 生命周期审查笔记（resource-center 工作树，只读）

日期：2026-11-29。审查对象：/tmp/rc-guard/review/independent-master.diff（本次改动），基线 overlay.fa65.js。
运行时实证脚本：/tmp/rc-guard/review/r4-boot-check.js（只读源码切片 + node 执行，未改工作树）。

## MAJOR 1（已确认）：总开关 cfg.enabled 不持久，「按开迁移」在真实启动链上永不生效

链条（全部实读）：
1. 启动时 00 分片顶层执行 `state.sysmonCfg = loadSysmonCfg()`（00-boot-state-i18n.js:855，try 块在闭包顶层、先于 05 分片执行）。
2. `loadSysmonCfg()`（00:198-204）在 00 加载期 `zuRcRegReady()` 必为 false（`ZU_RC_METRICS` 是 05-resmon-registry.js:13 的 var，赋值在 00 之后）→ 走 V1 `normalizeSysmonCfg`。
3. V1 归一化（00:172-196）返回字面量只有 8 个键：metrics/format/intervalMs/diskIntervalMs/warnColors/projectVol/systemVol/thresholds——schemaVersion、enabled、collectSec、observations、patches、skin、scopes、warnMs/badMs 全部被剥掉。
   运行时实证：喂入 {schemaVersion:2, enabled:true, skin:'B', collectSec:15, thresholds.warnMs:66,...}，输出键 = metrics,format,intervalMs,diskIntervalMs,warnColors,projectVol,systemVol,thresholds；warnMs=undefined。
4. zz-boot 顶层第二句（05-resmon-zz-boot.js:309-313）守卫 `state.sysmonCfg.schemaVersion !== 2`（剥离后为 undefined → true）→ `zuRcRegNormalize(已剥离对象)`。
5. 迁移规则（05-resmon-registry.js:163）`enabled: c.enabled === true ? true : c.enabled === false ? false : c.schemaVersion === 2` 对剥离对象求值 → **恒 false**。裸 v2 直达时才会是 true（实证对照输出）。

后果：
- 用户在设置里开启总开关 → zuRcSetCfg 持久化 enabled:true → 下一次 overlay 注入（页面导航/重载/热重注入/换代，每次注入都重跑 00 顶层）→ enabled 回 false，资源中心整体回关。
- v498 开发机存量 v2 配置（无 enabled、原本经 state.show.sysmon 开着）按 registry 注释（diff 中「按开迁移」）应迁为开，实际每次启动都是关。
- 对照：旧 master `state.show.sysmon` 经 LS.show 原样回读（00:849-853），是持久的；新开关把持久性丢了。
- 测试缺口：tests/overlay-resmon-registry.test.cjs:338 用裸对象直调 `api.zuRcNormalizeCfg({schemaVersion:2, skin:'A'})` 断言 enabled===true——绕过了真实启动链，测不到剥离；lifecycle 测试 localStorage 缺省 getItem=>null（:46），无「播种 v2 配置→注入→enabled 保持」用例。
- 附带（既有面，非本次引入）：所有 V2 专属键（skin/scopes/observations/patches/protectionMode/collectSec/thresholds.warnMs/badMs）同样每次注入回默认；本次 diff 新增的 enabled 是其中用户感知最直接的一个。

修法建议：zz-boot:311 的升级块改为从 localStorage 原样重读再 `zuRcRegNormalize`（00:855 与 zz-boot 之间无任何 sysmonCfg 写入，重读安全）；或让 V1 归一化透传 schemaVersion/enabled。补一条「播种 v2 → inject → enabled 保持」的 lifecycle 用例。

## 各审查点结论（无缺陷）

### Q1 总开关关着时每拍调用链（cfg.enabled=false，600ms 一拍，zuRcTick zz-boot:183-186）
1. zuRcExpose（zz-boot:210-212）：`window.__zusageRc.gen === MY_GEN` → 一次属性读早退（仅本代首拍 defineProperty）。
2. zuRcSyncModules（zz-boot:137-165）：
   - :139 `master && now - zuRcBootConflictAt > 30000` 短路 → zuRcLagfixDetect / zuRcBootScanRequest 都不执行（resmon-lagfix-scan 不会发，注释 :135-136 明说此意图）。
   - :147 每拍一次 JSON.stringify（10 个小字段，µs 级；注释 :128「只剩一次小签名计算」属设计内）。genSig（:153）被 `master &&` 门住，关着时零 DOM 读。
   - 稳态 sig 未变 → :157-161 再读一次 zuPatchTakeStoreDirty（typeof 守卫）→ return。仅本代第一拍 sig 从 "" 变化 → zuPerfSync/zuPatchSync 各跑一次并立即进「关」分支（必要的一次）。
3. zuRcTopSync（05-resmon-topbar.js:113-125）：mobile 检查 → stale() → zuRcTopCfgSafe → zuRcMasterOn=false → `if (zuRcTopRoot)` 才 teardown（常态 null）→ return。不进 250ms 节流、不留定时器。
4. zuRcSettingsLive（zz-boot:201-207）：1s 节流判定；面板未开时 zuRcBootSetSyncAt 不更新，自首秒起每拍一次 querySelector（单类选择器，µs 级）→ null → return。
结论：无被门漏掉的实质工作；无可指摘的常驻浪费。

### Q2 关总开关停得干净
- 签名首元素 `master ? 1 : 0`（zz-boot:147）→ 翻转必变签名 → 同拍 zuPerfSync（→zuPerfStop，05-perf-observe.js:276-295：幂等撤 rAF/obsTimer/collectTimer/PerformanceObserver/MO/全部监听/window 钩子）+ zuPatchSync（05-perf-patches.js:1349-1350 → zuPatchTeardownAll("master-off")，:1302 起撤补丁/三探针/监听/定时器 + bigSession 补偿）。
- 顶栏可能残留的 250ms 尾随定时器自清（回调首行 `zuRcTopSyncTimer = 0`，且 zuRcTopRun 关门内 teardown，topbar:21602 段）。
- lifecycle 测试覆盖：master(0) 后不发帧、只走 h.tick() 即停且保持停、重开单链不叠加（tests/overlay-lifecycle.test.cjs:1093-1134）。

### Q3 反向开启
genSig ""→实际值与 sig 变化发生在同一 zuRcSyncModules 调用内，只跑一次 zuPerfSync/zuPatchSync：无多余、无遗漏。初次 zuRcBootGenSig null→"" 的一次 genChanged 与首拍 sig 变化重合，无害。

### Q4 dispose
`zuRcBootMounted` 随 zuRcMountSync 整删，dispose（zz-boot:256-278）不依赖该行；重置的是 sig/conflict/genSig/WeakMap/scan 状态，并 gen 守卫删除 window.__zusageRc（:278）。旧代 tick 被 zuRcTick 首行 `stale()`（zz-boot:184；stale 定义 00:52 = `disposed || MY_GEN !== window.__zusageGen`）拦截，zuRcOnFrame 同守卫（:168）——旧代闭包的 zuRcExpose 不会执行。

### Q5 残留引用
grep `zuRcMountSync|zuRcBootMounted|zuRcTopMountPulse`：src/ 与 overlay.js 0 命中（插件副本与产物逐字节一致，R8 已核）；tests/ 仅 overlay-resmon-hooks.test.cjs:161-163 的「断言不存在」字符串。tests/ 中无沙箱还在给已不读 zuRcMounted 的分片喂替身（zuRcMounted 在 tests/ 仅出现在 hooks 断言文本）；需要 zuRcMasterOn 替身的切片全部已提供（perf-observe:145、perf-patches:191、resmon-hooks:184 条件式、tooltip:193、topbar:395），hooks 的条件省略对应产物 12 分片 `typeof zuRcMasterOn === "function"` 守卫（overlay.js:39751），「门面缺席回 v497 行为」用例语义成立。

### Q6 异常面
产物是单 IIFE（overlay.js:1「自包含 IIFE」、单闭合），`function zuRcMasterOn`（overlay.js:22410）函数声明提升到闭包顶 → zuPerfSync（05-perf-observe.js:302）与 zuPatchSync（05-perf-patches.js:1348）的裸调在真实产物恒可用——是「提升一定可用」，不是「靠测试替身才不抛」。切片夹具均另有替身。小不对称备忘：zuPerfSync 对 zuRcCfg 有 typeof 守卫、对 zuRcMasterOn 没有（产物无害，未来新切片夹具需记得给替身）。

### Q7 采样订阅
- 翻转任一路径（设置面板 zuRcSetMasterApply → zuRcSetApply，或门面 `__zusageRc.master` → zuRcSetCfg，zz-boot:217-219）都进 zuRcSetCfg → registry:276 `sysmonWantRecalc(true)` → 00:665 汇总 instances 意愿 + zuRcWantsSamples() → want 位变 → `pluginRequest("sysmon-sub", {want})`。
- master(false) 后 `zuRcWantsSamples()` 首行门返回 false（zz-boot:33）；主进程 sysmon-client.cjs:2022-2025 `setSubscribed(want)` want=false 即停推帧（渲染端保留最近一帧供 view() 回读）。状态条格开关若仍开，格的意愿独立维持订阅——符合「两套独立」。
- 观察项（不编号）：设置面板路径 `zuRcSetMasterApply` 在 zuRcSetApply（内部已 recalc 强发）之后又显式 `sysmonWantRecalc(true)` 一次——force 绕过去重，每次切换双发一条 sysmon-sub。旧代码写 show.sysmon 不经 setCfg、显式调用是必要的；新代码路径内已覆盖，显式调用变冗余。无害，可顺手删。

## 复核用产物行号（与分片对应）
- overlay.js:13018 zuPerfSync master 读点；15855 zuPatchSync master 读点；21501/21602 zuRcTopSync/Run 关门；22410 zuRcMasterOn；22530 zuRcSyncModules；22607-22611 __zusageRc.master；39751 12 分片意愿守卫。
