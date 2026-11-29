# UI 接缝复审（第二轮 · 11-ui-seams-r2）

审查基线：只读快照（`rsync -a --exclude .git` 活动树 → `$SNAP`），全部读、跑、变异在快照内完成；所有测试命令经 `/tmp/rc-guard/run.py --timeout 240 --guard` 执行（Bash timeout 330000），无看门狗退出码 3（无失控用例）。基线：8 个 resmon 测试文件 194/194 通过。`file:line` 以快照内容为准（与活动树同基线，唯 `05-resmon-tooltip.js` 活动树可能仍在改）。

## 结论

无 BLOCKER；1 个 MAJOR（Tooltip→设置子页接缝断裂，`data-zu-rc-sub` 无产出方）；第一轮 UI 条款全部真实销账（其中 M1 的 frame.sample 取值来源缺测试判别力，记测试缺口）。

## 第一轮 UI 条款销账表

| 条款 | 状态 | 证据 |
|---|---|---|
| 08-B1 +N 菜单先开 Tip 再关菜单 | ✅ 已修 | `05-resmon-topbar.js:928-940`（`zuRcTopMenuTipAnchor()` 取仍连接锚 → `zuRcTipShow` → `zuRcTopCloseMenu()`），`zuRcTipShow` 首行 isConnected 守卫（`05-resmon-tooltip.js:999`）；回归块 `tests/overlay-resmon-topbar.test.cjs:887` 起 |
| 08-M1 帧值合一 + `[zh,en]` 标签 | ✅ 已修（取值来源无测试判别，见测试缺口 1） | 注册表 `frame` 标记 `05-resmon-registry.js:38`；顶栏合并 `zuRcTopWindowSingle`/`zuRcTopScopeSampleOf`/`zuRcTopHeadText`（topbar:677-700，数组走 `L(h[0],h[1])`）；集成用例 topbar test:912-934（真实注册表分片）断言单值与「帧 P95」非拼接 |
| 08-M2 `.zu-rc-light`→`.zu-light` | ✅ 已修 | 顶栏 CSS `.zu-light .zu-rc-green…`（topbar:35-36），`zuRcTopSyncLite` 挂 `zu-light`（topbar:345-350）；与 11/00 分片既有 `.zu-light` 同名（11:39 等） |
| 08-M3 整窗皆远端不挂载 | ✅ 已修 | `zuRcTopAllRemote` fail-closed（topbar:184-212）+ 用例 topbar test:938+ |
| 08-M4 热路径无全文档查询/逐帧几何 | ✅ 已修 | 残骸清扫仅在重挂分支（topbar:296-308）；几何仅 `zuRcTopGeomDirty`（RO/重挂置位）时重测（topbar:232-239） |
| 07-M-1 lagfix 检测带只读 settings | ✅ 已修 | `zuRcLagfixDetect` 返回 `{since,signals,settings}`（report:883-915），迁移子页消费 `det2.settings`（settings:769-771） |
| 07-M-2 导入失败谎报成功 | ✅ 已修 | `ok = !!(r && r.ok === true)`（settings:1256）；变异复验见测试缺口 2 |
| 07-M-3 每秒回填覆写输入/错误提示 | ✅ 已修 | `zuRcSetSync` 焦点控件跳过 value 回填（settings:1518-1543）；红边红字仅写入路径清除（settings:970-978、注释 1583） |
| 07-MINOR 子 Tab 键双编码兼容 | ✅ 已修（有测试锁） | 读侧 settings:120-129；用例「MINOR-1 子 Tab 键」变异杀死（见测试缺口 2） |
| 07-MINOR `zuRcScrub` 补全 | ✅ 已修 | report:103 定义，报告/迁移表出口均经它（report:136、737）；报告测试 195/430 |
| 07-MINOR `ioIntervalMs` 控件 | ✅ 已修 | `ZU_RC_INT_FIELDS` 含 io（settings:20），change 走 `zu-rc-int` 通用流（settings:1050-1055） |
| 07-MINOR 子页打开时点子 Tab 清子页 | ✅ 已修 | settings:1312-1314（切 Tab 时 `zuRcSetSetPage(rt,"")` + 解 Esc） |
| 07-MINOR 导出走 `resmon-report-save` | ✅ 已修 | settings:1220-1244（主路径 + 8s 兜底 + Blob 回退 + stale 守卫）；与主进程形状一致（见合同 4） |
| 05-底座 `zuRcMountSync` 挂载态对账 | ✅ 已修 | `05-resmon-zz-boot.js:82-87`；hooks 用例「挂载态变化才触发」变异杀死（V4 红） |
| 05-底座 chips/i18n 钩子 | ✅ 已修 | `syncSysmonChip` 门 2（11:1919）、`sysmonFaceHtml` 门（00:365）、`sysmonWantRecalc` 并入 `zuRcWantsSamples`（00:682-685）；`tests/overlay-resmon-hooks.test.cjs` |

## BLOCKER

无。

## MAJOR

### M-A Tooltip「诊断报告」→ 设置子页接缝断裂：`data-zu-rc-sub` 全仓无产出方

- 位置：`05-resmon-tooltip.js:1100-1107`；对照 `05-resmon-settings.js` 全量（HTML 产出仅 `data-zu-rc-page`/`data-zu-rc-act`，无一处 `data-zu-rc-sub`）；测试侧唯一出处是替身 `tests/overlay-resmon-tooltip.test.cjs:727`（`subBtn.setAttribute('data-zu-rc-sub','maintenance')`——用例自己伪造了不存在的生产端）。
- 原文（tooltip）：`var subBtn = sec && sec.querySelector('[data-zu-rc-sub="' + sub + '"]'); if (subBtn) subBtn.click();`
- 为什么是问题：点击 Tooltip 底部「诊断报告」后实际发生的是——①写 `zusage3.resTab='"maintenance"'`；②导航项点击（或已激活时仅 focus，tooltip:1097-1099）；③`subBtn` 恒 null，子页永不打开。而 `activateSettingsSec` 只切分区 `hidden` 不重建内容（09:52-90），`zuRcSetSync` 只改 Tab 高亮类不换 body（settings:1483-1488），body 内容停在分区上次构建时的 Tab（默认 display）——面板出现「高亮=维护诊断、内容=显示设置」的失配，报告子页要等用户再点一次 Tab（触发 `zuRcSetRerender` → `zuRcSetInner` 重读 tab 键）才可见。这正是 07 轮修掉的「高亮变内容不动」死键形态在新入口上的复活。
- 建议：设置分区为五个子 Tab 动作按钮补 `data-zu-rc-sub` 属性（与 `data-zu-rc-act` 同点），或 tooltip 侧在导航激活后直接派发与 `zuRcSetClick` 等价的打开子页动作；并给 tooltip 用例换成真实设置分区切片做集成，勿再伪造生产端。

## MINOR

### m-1 主进程 7 个 resmon-* 白名单动作渲染端零调用（含 lagfix 冲突门证据分层缺口）

- 渲染端→主进程仅两个调用：`resmon-report-save`（settings:1236）、`sysmon-refresh`（tooltip:1140、11:1914）。
- 主进程有、渲染端无调用：`resmon-log-config`、`resmon-log-append`、`resmon-log-status`、`resmon-lagfix-scan`、`resmon-migrate-read`、`resmon-probe`、`resmon-caps`（全部在 `inject-main.cjs:1875-1930` 白名单内，`tests/inject-resmon.test.cjs` 覆盖主进程侧）。
- 渲染端有调用、主进程无处理：无。
- 影响：lagfix 冲突暂停门（`zuRcSyncModules` → `zuRcLagfixDetect`，boot:37-57）只用渲染端证据（window 标志/DOM/localStorage/包装指纹，report:828-916）；主进程的文件系统/登记表/asar 扫描（inject-main:1778-1866）无人消费。「已安装但渲染端注入未生效」的 lagfix 不会触发冲突暂停，设置页检测行同样显示「未检测到」。方向安全（死接口不产生误动作；运行期实际包装场景被 `zuPatchWrapSignals` 覆盖），故 MINOR；后续接线时两套证据应取并集。

### m-2 location/窄宽切换的瞬态双显或双空（≤约 850ms，最终态恒恰好一个）

- `zuRcTopSync` 有 250ms 尾随节流（topbar:118-128），`zuRcMountSync` 紧随其后读到的 `zuRcTopMounted()` 可能是旧值；legacy chip 的补挂/摘除要等下一 600ms 拍（boot:75-78）或帧入口（boot:59-73）。header→legacy 方向瞬态「两个都显示」，legacy→header 方向瞬态「都空」。去重不变量最终由 `syncSysmonChip` 自身 `zuRcMounted()` 门（11:1919）与 `sysmonFaceHtml` 门（00:365）双保险保证，无递归：`syncSysmonChip → sysmonWantRecalc` 只发 `pluginRequest("sysmon-sub")`（签名不变零重发，00:698-700）不回环；`zuRcMountSync` 先写 `zuRcBootMounted` 再调 chip（boot:84-86），重入被同态守卫拦截。
- 建议（可选）：`zuRcTopRun` 决策后同步调一次 `zuRcMountSync`，把瞬态从 ~850ms 压到 0。

### m-3 `zusage3.resTab` 双编码写入

- tooltip 写 `JSON.stringify(sub)`（tooltip:1088），settings 写裸串（`zuRcSetTabSet` settings:131），靠读取端兼容分支粘合（settings:124-127）。已有测试锁（MINOR-1 用例），但两个生产端两种编码是后续漂移温床，建议统一 `zuRcSetTabSet`。

### m-4 `cls:"muted"` 枚举在顶栏无映射

- store 视图系统范围非阈值指标返回 `cls:"muted"`（store:291）；`zuRcTopValCls` 白名单只认 green/yellow/red/dim/blue/purple（topbar:715-718），muted 落空 → 顶栏值继承 `.zu-rc-val` 前景色；tooltip 有 `.zu-rc-muted`（tooltip:89）。视觉结果近似（muted≈前景色），属口径分叉非可见缺陷；建议顶栏白名单补 `muted → "zu-rc-muted"` 消歧。

## 测试缺口（变异记录）

1. **`frame.sample` 无判别力（M1 残留）**：把 `sample: "electron"` 改为 `"system"`（真实注册表分片 `src/overlay/05-resmon-registry.js:38`；在 overlay.js 产物上同步变异亦然），期望变红的「集成：真实注册表分片 × 顶栏分片，帧值合一与标签语言化成立（M1/G3）」（topbar test:912）及全部 36 例仍绿。原因：替身 `performance:system/electron` 同文本（'18ms'，test:299-300），用例只断言文本与标签，不断言取值来源与着色类（electron=blue/system=green 可判别）。建议该集成用例给两侧不同文本或断言 `vmCalls` 收到的 scope 序列。
2. **澄清（非缺口）**：resTab JSON 兼容与 `resmon-report-save` 回调判定两变异打在 overlay.js 产物上不红，是因为设置/Tooltip 用例经 `readOverlayPart`（`tests/helpers/overlay-extract.cjs:27-30`）直读 `src/overlay/*` 分片而非产物；改打到 src 分片后分别被「MINOR-1 子 Tab 键」与「MINOR-6 导出」杀死（`not ok 44` / `not ok 47`）。产物与分片漂移由 `build_overlay.py --check` 守护，链路闭合。V4（`zuRcMountSync` 摘除调用）打在产物上即被 hooks 用例杀死（`not ok 5`）。

## 待验证假设

1. m-1 的现实影响取决于「lagfix 已安装但渲染端注入未生效」的发生概率——未在真机复现，仅静态推断。
2. M-A 的用户实际感知（是否普遍注意到高亮/内容失配、以及「点一次任意 Tab 即自愈」的缓解）未做真机 CDP 验证——本轮为快照静态审查，桌面交互验收留给实机流程。

## 已核对无问题项

1. **注册表↔顶栏↔Tooltip↔设置 读取一致**：`head`/`frame.head` 数组仅 `zuRcTopHeadText` 消费且按 `L(h[0],h[1])`（topbar:688-693），无当字符串拼接点；`performance` 仅 `unit:{system:"load"}` 且顶栏帧段取 `frame.sample`（electron, ms）、Tooltip 趋势只取 electron（tooltip:780,160-165）；`cls` 枚举消费见 m-4；`zuRcFmtBytes/Rate/Sec/Ms/Int` 单位假设三处一致（store:214-237、tooltip:268-280、00 sysFmtBytes 均 bytes / bytes-per-s / s / ms）。
2. **顶栏→Tooltip 入口**：段悬停/聚焦（pin=false）、段点击（pin=true）、图标入口（overview,null）、+N 行（`zuRcTopTabFor(mid),mid,pin=true`）、「查看全部资源」（overview,null,pin=true）全部落在 `{overview,system,electron,plugin,performance,diagnostics}` 合法集，越界由 `zuRcTipShow` 回退 overview（tooltip:1007-1008）；锚全链 isConnected 守卫（tooltip:999、topbar:943-949），锚全脱管时优雅不开。
3. **设置页↔主进程形状**：`deliverPluginRequest` 以 `{id,...result}` 顶层合并投递（inject-main:2446-2541），`res.ok===true&&res.path` 判定成立；`{text}` 1B–256KB 校验对称；8s 兜底定时器结算即清（settings:1227-1243，MINOR-6 用例断言 cleared）；`sysmon-refresh` 主进程 3232 行处理（仅订阅中生效，ok:false 时渲染端静默——Tooltip 打开即订阅，无死路）。
4. **配置键三处一致**：设置写入键与 `zuRcRegNormalize`/`zuRcRcBlock`/主进程 `normalizeRc`（sysmon-client:103-115）逐键对上；8 个间隔 UI 秒数范围=注册表 LIMITS=RC_GROUPS 钳制（2–60s/30–600s/3–60/5–120/10–600、throttleMs 30–1000、warnMs 1–4999、badMs 2–10000、budget 白名单、retention 1–30）；`metrics` mem/disk 别名双写双读（registry:142-146、settings:1036-1038、11:1920 V1 读）；`cfg.rc` 经 `unionRc(map(normalizeRc))` 白名单归一（sysmon-client:120-135），渲染端不发 `sys` 组落默认 5000ms 无害。
5. **dispose 链**：`zuRcDispose` 顺序 tip→set→top→patch→perf→store（boot:160-177），各步 try/catch；`zuRcTopDispose`/teardown 不回调用 `zuRcMountSync`/`syncSysmonChip`，dispose 中途无重挂；Tip 260ms 宽限定时器、设置 Esc/DnD/订阅均在各自 dispose 撤销；`__zusageDispose` 包装链自删语义与基线一致（boot:182-204）。
6. **门面/订阅**：`zuRcWantsSamples` = 顶栏挂载或 Tooltip 打开（boot:24-28），`sysmonWantRecalc` 签名守卫 + V2 `cfg.rc` 挂载仅 schemaVersion===2（00:696-699）；`zuRcExpose` 每代际仅定义一次并随 dispose 删除。
7. **主开关/远端矩阵**：主开关关、全远端、无锚、全指标关、图标折叠各转换下顶栏与旧位置格最终态互斥（syncSysmonChip 六个 restore 分支 11:1917-1931 + face 空 per 00:365），M3 用例覆盖远端↔本地往返。
