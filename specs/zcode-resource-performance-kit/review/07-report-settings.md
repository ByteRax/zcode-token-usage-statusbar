# Review 07 · 诊断报告 / 迁移 / 冲突 / 脱敏（05-resmon-report.js）与设置页（05-resmon-settings.js）

审查者：独立 Review（报告/设置域）。快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.plbCSpRTXi/rc`（活动树只读，未改活动树任何文件）。所有 `file:line` 以快照为准。测试全部经 `/tmp/rc-guard/run.py` 看门狗运行。

## 结论

**无 BLOCKER，3 个 MAJOR**（迁移 UI 链断裂成死功能；导入失败谎报成功；周期回填每秒覆写输入框并抹掉校验错误反馈）。隐私红线（脱敏、lagfix 只读）经逐字段枚举 + 变异验证守得住。

## BLOCKER

无。

## MAJOR

### M-1 迁移功能整链不可达：`zuRcLagfixDetect` 从不返回 `settings`，设置页却只从它取旧配置

- 位置：`src/overlay/05-resmon-settings.js:765`、`1187`；对照 `src/overlay/05-resmon-report.js:821-877`
- 关键原文（settings:765）：`raw = (det2.settings && typeof det2.settings === "object") ? det2.settings : null;`（1187 同款 `det.settings`）；而 report 分片 `zuRcLagfixDetect()` 的全部返回路径只有 `{ since, signals }`（report:826、876），唯一的 `settings` 出现在 settings 分片这两处读取。
- 为什么是问题：真实分片同场探针（`/tmp/rc-probe7.cjs`，经看门狗运行）实测——`localStorage["lagfix.settings.v1"]` 存在时 `det.settings = undefined`，迁移子页渲染「未检测到外部 lagfix 配置」，`zu-rc-mig-table` 映射表与 `data-zu-rc-act="applymigrate"` 导入按钮都不出现。即 `zuRcMigratePreviewHtml` / `zuRcMigrateApply` 从 UI **永不可达**，plans/03 §F 流程第 2 步（字段映射预览）与第 5 步（显式确认导入）整体失效，§E「迁移子页（zuRcMigratePreviewHtml 预览＋zuRcMigrateApply 授权导入）」未满足。迁移规则表本身（report:24-57，含 off/skip/retired/配对修正）实现正确但成为死代码。
- 建议：settings 侧按 plans/03 §F「读取源为渲染端 localStorage["lagfix.settings.v1"]」直接 `JSON.parse(ls("lagfix.settings.v1","null"))` 取 raw（只读不改），或让 `zuRcLagfixDetect` 附带只读 `settings` 字段；两处读取点同步修。

### M-2 导入失败谎报成功：`!(result === false)` 对对象返回值恒真

- 位置：`src/overlay/05-resmon-settings.js:1223`（`zuRcSetApplyMigrate`）
- 关键原文：`ok = (typeof zuRcMigrateApply === "function") ? !(zuRcMigrateApply(raw) === false) : false;`
- 为什么是问题：`zuRcMigrateApply` 真实返回**对象** `{ok: true|false, applied, skipped, errors}`（report:769/772/812/814），对象 `!== false` 恒成立 → `ok` 恒 true。探针实测：stub `zuRcSetCfg` 返回 `{ok:false}`（registry 拒绝写入路径）后，actstat 显示「已导入白名单配置；补丁保持关闭，可在「性能优化」逐项启用」——配置实际未写，用户被告知成功。M-1 修复后此按钮可见，该 bug 即用户可达。测试未拦截是因为测试桩 `zuRcMigrateApply` 返回 `true`（tests/overlay-resmon-settings.test.cjs:122），恰好绕开真实形状。
- 建议：`var r = zuRcMigrateApply(raw); ok = !!(r && r.ok === true);`，失败时把 `r.errors[0].msg` 带进 actstat。

### M-3 `zuRcSettingsLive` 每秒回填覆写输入框、并在一秒内抹掉阈值错误的可见反馈

- 位置：`src/overlay/05-resmon-zz-boot.js:86-92`（≥1s 一次，无变更签名门）；`src/overlay/05-resmon-settings.js:1476-1492`（`.zu-rc-int/.zu-rc-th/.zu-rc-num` 无条件 `el.value = String(cfg值)`）、1479/1485（恒 `classList.remove("zu-rc-bad")`）、1533-1542（issues 为空即 `errBox.hidden = true`）
- 关键原文（boot:87）：`if (now - zuRcBootSetSyncAt < 1000 …) return; … zuRcSetSync(sec);`
- 为什么是问题：资源监控分区可见时回填**每秒**运行且无 activeElement 守卫。数字输入的 `change` 在 blur/Enter 才提交：用户键入超过 1 秒（两位数+停顿、IME/鼠标切换），未提交的值被配置值静默还原；阈值非法被 `zuRcSetCfg` 拒绝后展示的行内红字＋红边（§E 要求的「非法候选不写入…行内红字＋输入框红边」反馈）在下一次回填（≤1s）内被 `zuRcSetClearThErr` 同款逻辑清除，错误提示实质不可见。现有测试只断言 change 后瞬时状态（settings.test:458-507），未锁定持续时间，故全绿。
- 建议：`zuRcSetSync` 对 `document.activeElement` 命中的控件跳过 value 回填；错误框/红边只在该字段写入成功路径清除，回填不改写错误状态。

## MINOR

1. **tooltip「诊断报告 →」落错 Tab**：`src/overlay/05-resmon-tooltip.js:1075` 写 `lsSet("zusage3.resTab", JSON.stringify("maintenance"))` → 存入 `'"maintenance"'`（带引号），而 `zuRcSetTabGet`（settings:119-124）按裸字符串逐一比对 → 不匹配回退 `display`。点报告入口落在「显示设置」而非「维护诊断」。两侧编解码不一致。
2. **`zuRcScrub` 覆盖面缺口**（report:102-112）：`file://` scheme 不在 URL 规则；`/Volumes/`、`/private/var`、`/tmp` 等非 `/Users|/home|~/|C:\` 路径不替换；含空格路径（`/Users/a/App Support/x`）只替换到空格，尾部残留；`client_secret=` 因 `\b` 在 `_` 前不成立而漏替（`secret` 可匹配 `secret=` 独立词）。报告字段本身受控（见「已核对」），scrub 是兜底而非唯一防线，实际泄露面小，但与报告头「不含…URL 与完整路径」的承诺有边界差。
3. **迁移预览旧值只转义不脱敏**（report:730 `zuRcRepShortVal(val)`）：`badgeText` 等自由文本旧值若含 URL/路径，预览原样显示（经 `zuRcEsc` 无注入风险，预览不进导出文本，风险低）。
4. **`ioIntervalMs` 无 UI 控件**：§D 列为 v2 键（2000–60000，默认 5000，随 `cfg.rc.intervals.io` 下发主进程），resources 子 Tab 的「网络 / 磁盘 I/O」框只写 `netIntervalMs`（settings:18-19、1046-1048），`ZU_RC_INT_FIELDS` 七框不含 io。
5. **子页打开时子 Tab 条仍可点但内容不动**：`zuRcSetClick` 命中 `.zu-rc-tab` 只 `zuRcSetTabSet`+rerender（settings:1270-1275），`__zuRcPage` 未清 → 高亮切换、body 仍停留子页（settings:886 `page ? subpage : tabContent`），观感死键，需先「返回」。
6. **`resmon-report-save` 白名单动作零调用方**：`inject-main.cjs:1723/1864` 提供了带校验（1B–256KB、时间戳+`-n` 防覆盖、tmp+rename 原子写）的保存动作，但渲染端导出走 Blob `<a download>`（settings:1201-1213），全仓无调用点；三份 specs 也未登记该动作名。属未接线/未登记契约（主进程侧实现质量没问题）。
7. `zuRcSetThresholdIssues` CPU 行条件 `zuRcSetOn(t.cpuWarn) || typeof t.cpuWarn === "number"`（settings:159）与其余三组纯 `typeof` 判断不一致：`cpuWarn === true` 这类畸形值会跳过关系校验（registry 写入路径仍会拒绝，仅前端提示链不一致）。

## 测试缺口

5 个变异**全部被现有用例杀死**，无「杀不死」缺口；缺口在桩形状与持续时间：

| 变异（快照内改后复跑，已还原） | 期望变红 | 实际 |
|---|---|---|
| M1 `zuRcScrub` 删去 `/Users\|/home` 路径替换行 | 脱敏用例 | `not ok 4`、`not ok 5`（report 12 过 2 挂） |
| M2 `zuRcMigrateApply` 开头写 `localStorage.setItem("lagfix.settings.v1")` | 只读用例 | `not ok 9` |
| M3 `zuRcConflictHtml` 的 `s.detail` 去掉 `zuRcEsc` | 冲突视图转义用例 | `not ok 11` |
| M4 `zuRcSetModeApply("observe")` 把 `pace` 置 true | observe 预设全关用例 | `not ok 19` |
| M5 `zuRcSetNumApply` 忽略 `res.ok`（`if (true)`） | 非法阈值回填+真实联动用例 | `not ok 16`、`not ok 36` |

真实缺口：
1. **桩遮蔽 M-1/M-2**：settings 测试桩 `zuRcLagfixDetect` 返回带 `settings` 的对象（tests/overlay-resmon-settings.test.cjs:120、284、598）、`zuRcMigrateApply` 返回 `true`（:122）——与真实返回形状（`{since,signals}` / `{ok,…}`）不符，恰好放过两条 MAJOR。缺「真实 report 分片 + settings 分片同场」的迁移链集成用例（现有「真实联动」用例只联动 registry，settings.test:869-924）。
2. **校验反馈的持续时间无锁定**（M-3 的可见性面）：红字/红边在周期回填下能存活多久无用例；sync 跳过焦点控件的行为无用例。

## 待验证假设

- M-3 的实际体感需真机确认：合成 VM 推演 number input 在 1s 回填节拍下的覆写成立（`change` 提交语义），但真实 Electron 键盘节奏未实测。
- `resmon-report-save` 是否为后续阶段预留无法从仓内证据判断（无 spec 登记、无调用方）。
- reports/01「高级项默认折叠可选」按最宽解读属「可选」，实现为平铺 15 项未折叠；若验收按必选解读则升 MINOR。

## 功能映射（plans/01 §五分类 ＋ §E ＋ U09）

| 条款 | 状态 |
|---|---|
| 显示：总开关镜像/位置/三皮肤真实预览/模式/三范围(≥1)/当前(C)与配对(A·B)/自动折叠/危险优先/11 行拖拽+键盘 select+↑↓+优先级+显示开关/全部启用/恢复默认 | 已实现 |
| 资源监控：7 间隔(秒↔ms)/双卷/历史/颜色告警/三组阈值对/当前能力(caps+原因+重启提示) | 已实现；`ioIntervalMs` 缺控件（MINOR 4） |
| 性能观测：总开关/周期 5 档/帧阈值/15 项(实验标签、timer·anchor 默认关)/依赖禁用/隐私承诺文案 | 已实现；「高级项默认折叠可选」未做折叠（可选条款，见待验证） |
| 性能优化：三预设(balanced 禁用+说明)/冲突横幅+详情子页/基础窗口 30–1000/9 常规+4 实验+ⓘ四要素+appliedState 分层/一键还原(zuConfirm) | 已实现 |
| 维护诊断：模式/上游参考/检测三行、日志开关+预算+保留+真实大小、报告/A·B/探针/迁移入口、还原/恢复默认(zuConfirm)、更新指向既有 | 大体已实现；**迁移链死功能（M-1）**；plans/01 §62 的「兼容矩阵」「日志目录」两行无对应呈现（§E 未列，判部分实现，暂不升级） |
| U09 报告预览/复制/导出脱敏、迁移确认、A/B、探针手动 | 复制/导出脱敏+失败反馈已有；**迁移确认不可达（M-1）**；导出未走 `resmon-report-save`（MINOR 6） |

## 已核对无问题项

- **报告字段隐私枚举**（逐段）：版本(≤32)/platform(≤32)/schemaVersion/V2 状态/caps(数值·布尔·≤24 串，`quotaSources` 等其余 pluginState 不进报告，测试锁定)/指标单元格(值·state/quality·样本年龄·reason 走枚举本地化)/sessions(sid 截 8 位)/loadOlder(trigger 枚举+行数)/patch 状态(reason 截 60)/事件(kind 枚举+≤3 个数值)/限制段静态文案——无正文、会话标题、URL、完整路径、凭据、环境变量值的来源；成品恒经 `zuRcScrub`＋预览 `zuRcEsc`（M1/M3 变异证明测试真拦）。
- **lagfix 只读边界**：全仓无 `setItem("lagfix…`；`zuRcLagfixDetect` 只判存在性不读值（`__lagfixDataDir` 值不进 detail，测试 d3 锁定）；不调用外部函数、不删文件；window/DOM/attr/localStorage 探测异常与移动页全部 fail-closed 计入（测试 d1–d8 锁定）；`zuRcMigrateApply` 移动页拒写、`zuRcSetCfg` 拒绝即整包不落盘（测试锁定，M2 证明只读用例真拦）。
- **迁移规则正确性**：白名单逐键映射（ok/off/skip/retired）、补丁/实验/T1 一律 false、类型非法回默认、num 钳制、tier 最近档、warnMs/badMs 配对修正与单侧携带（避免 registry 拒绝整包）、preview 与 apply 结果一致（报告测试 232-342 锁定）。
- **XSS**：报告/A·B/迁移表(键·值·目标·状态·note)/冲突视图所有动态串经 `zuRcEsc`；无内联 handler，事件委托全部 `closest()`＋白名单类名/属性匹配；`zuRcSetEsc` 兜底缺 `zuRcEsc` 时仍转义（测试锁定）。
- **生命周期**：Esc 子页监听打开挂/关闭摘/stale 自摘/dispose 摘（settings.test:640-653）；document 级 DnD 惰性一次+stale 自摘+dispose 摘（:797-826）；store 订阅幂等一次+stale 自摘+dispose 退订（:828-851）；报告分片纯函数无定时器/监听/observer（文件头声明与代码核对一致）；面板关闭后订阅残留仅为每帧一次 `querySelectorAll(".zu-rc-skin")` 空查询，代价可忽略。
- **设置→真实配置键**（抽查 12 控件）：master→`state.show.sysmon`+`zusage3.show` 定向写+`sysmonWantRecalc`；loc/fmt/skin/scope(≥1 守卫+active/pair 修正)/autoCollapse/alertPriority/7 间隔(秒→ms)/7 阈值/observe/collect(枚举)/15 obs/13 patches(单项改动即入 custom+快照同步)/throttleMs/diaglog/budget/retentionDays 全部经 `zuRcSetCfg`（深合并已知嵌套键→strict 归一化→阈值关系拒绝→持久化→`sysmonWantRecalc`→storeNotify），「真实联动」用例锁持久化与 clamp（settings.test:869-924）。
- **预设语义**：observe 强制全关（settings 写 + registry 归一化二次强制，registry:184）、custom 恢复快照、balanced UI 禁用+title 说明、离开 custom 前快照保存——自定义值不丢失（无需改写提示；§E 仅要求还原/重置/导入走 zuConfirm，均已实现）。
- **跨窗同步无回声**：06:3361-3371 storage 监听 JSON 等值判断才写 state，`zuRcSetSync` 只读回填 DOM 不写配置；`persistSysmonCfg` 定向写本键（00:205）。
- **数据真实性**：皮肤预览走 `zuRcStoreView` 真实采样、无帧/主开关关显 `—`（测试锁定「不用演示数字」）；A/B 模板 37 格全部「待实测」占位+顶部横幅声明（测试锁定计数）；能力行按真实 caps 显可用/部分/不可用+原因，V2 缺席显「需完全重启」；日志大小未知显「未知」。
- **基线**：`overlay-resmon-report.test.cjs`+`overlay-resmon-settings.test.cjs` 53 用例、`overlay-settings.test.cjs` 92 用例（该文件无 resmon 断言，为既有分片回归）经看门狗全绿；`node --check` 两分片通过；`python3 scripts/build_overlay.py --check` 通过；变异后已还原并复验全绿。
