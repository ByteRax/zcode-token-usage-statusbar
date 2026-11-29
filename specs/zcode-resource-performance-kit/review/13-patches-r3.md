# 13 · 性能补丁子系统第三轮修复复审（终审）

复审基线：只读快照 `/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.wS2OlhM67R/rc`（与活动树同提交基线；文内 file:line 两边一致）。全部测试经 `/tmp/rc-guard/run.py` 看门狗运行（Bash timeout 330000），无失控用例；5 个探针用例与 5 个变异均在快照内完成，收尾已还原并复跑基线 127/127 绿、`build_overlay.py --check` 通过、`node --check` 三分片通过，探针临时文件已删。

## 结论

有阻断级风险面：R2-A/R2-B 的**主场景都已修掉**（各有探针级用例锁定、变异可杀死），MINOR 1/2/4 与 m-1 逐条落地；但 **R2-A 只修了「自有包装退场」分支**——「外部包装进入快照后卸载」这一 R2 报告明言的同根因分支仍在，永久锁死照旧（R3-A）；且修复新增的 `zuPatchRestore → zuPatchSnapRefresh` 把外部包装写进快照基线，**引入一个新的 fail-open 回归**：外部包装在位跨过一个检测拍即被洗白、冲突清除、本插件补丁叠装在未知外部层上（R3-B）。

## 第二轮条款销账表

| 条款 | 结论 | 证据（file:line + 探针/变异） |
|---|---|---|
| R2-A 快照漂移误判自有 restore | **主场景已修；残留分支未修（→R3-A），且新增 snapRefresh 引入 R3-B** | 主场景：`ZU_PATCH_OWN_WRAPS`/`ZU_PATCH_WRAP_SRC`（registry:37-38，store 包装 registry:317、T1 包装 patches:1142-1143 创建即登记）＋漂移四分类（patches:267-277：相等/自有在位/自有退场按 WRAP_SRC 刷快照/真漂移）。用例 1140（装→检测→关→再检测无信号→重开 applied）、1160（真外部仍报）、1177（冲突一拍自愈）；MUT-1（store 包装不登记 OWN_WRAPS）→ 1140 红，杀死。偏离处方（比 WRAP_SRC 而非「自有不报」）方向正确——MUT-2 实证该判定单独即可覆盖自有退场。**残留**：外部包装在场时写入快照（首见 patches:262-265 或 hostReplaced 路径经 snapRefresh registry:376）后外部卸载 → 永久 wrap-replaced（P6，见 MAJOR R3-A） |
| R2-B throttle-only 换 store 不重装 | **已修** | 探针挂载条件扩为五类任一（patches:1306 `sidWanted`，全关才 release patches:1316）；门面换代签名 `zuRcStoreGenSig`（boot:41-65）每帧比对、变化强制 `zuPatchSync`（boot:127-136）。用例 1205（throttle-only/bigSession-only 挂载、全关释放）、1224（无 MO 事件换 store 重装、签名稳定零重装）；MUT-3（去掉 genChanged 比较）→ 1224 红，杀死 |
| MINOR 1 热重载不还原旧代 T1 | **已修** | boot 接管依次 `prev.restoreAll → prev.timerOff → prev.resumeBlocked`（registry:457-462，门面入口 registry:476-477）；用例 1251。旧代门面缺入口（pre-R3 更旧版本）时仍 fail-closed 误归因——registry:460 注释已声明跳过，维持边界 |
| MINOR 2 接管路径补偿 no-op | **已修** | `zuPatchResumeTakeover` 绕过 stale() 一次性补拉（patches:964-972）；用例 1277 |
| MINOR 4 hidden 状态失真 | **已修** | hidden 依赖 throttle `applied`，否则 `deferred/needs-throttle`（patches:1318-1325）；用例 1290 三段（未启用/恢复/store 消失） |
| m-1 静态安装痕迹 | **已修（主链），两处边界见 MINOR 3/4** | 检测拍随行 `pluginRequest("resmon-lagfix-scan")`（boot:71-107）：单在途、8s 兜底定时器结算即清＋unref、dispose 清定时器与在途（boot:260-263）；结果存 `zuRcBootScan`，`zuRcLagfixDetect` 并入 `static-<项名>`（report:913-930）；null 项按「存在（未知）」计（boot:91-101，与 inject-main:1939-1955 的 true/false/null 契约一致）；整包失败/超时/unknown action 不计冲突、下一拍重试。用例 1307；MUT-4（ok:false 也计）→ 红、MUT-5（检测拍不发扫描）→ 红，均杀死 |

## BLOCKER

无（R3-B 的叠装对象是「未知外部包装」，触发前提是外部无标记包装恰在本插件补丁在位期到来并存活一个检测拍，且 30s 检测节流被窗口后台节流推迟时窗口更大；未达 BLOCKER 定级，但属必修）。

## MAJOR

### R3-A.（R2-A 残留分支）外部包装进入快照后卸载 → wrap-replaced 永久锁死，阻断 §F 迁移复检

- 位置：`src/overlay/05-perf-patches.js:262-277`（首见快照 + 漂移四分类）、`05-perf-patch-registry.js:376`（snapRefresh 只在快照槽位为**自有**包装时刷新）。
- 关键原文（patches:272）：`if (zuPatchOwnWrap(snap[meth]) && now2 === zuPatchWrapSrcOf(snap[meth])) { … continue; }`——四分类的「退场」出口只认**快照是自有包装**的槽位；快照记下外部包装（`{ since, signals }` 里的外部函数）后没有任何刷新路径。
- 触发链（探针 P6 实证，vm 夹具经看门狗实跑）：throttle 在位、首见快照=v1（自有）→ 外部 lagfix 包装叠上（store.subscribe 被替换为外部函数）→ 检测拍报 `wrap-replaced`（真阳性）→ `zuPatchExternal` 冲突 → `restoreAll` 走 hostReplaced 分支 → **snapRefresh 把外部函数写进快照槽位** → 外部卸载（还原原引用）→ 之后每个检测拍：current=orig ≠ snap(外部)、双方都不是自有包装 → 永久 `wrap-replaced`，conflict 输出三个连续拍保持点亮。另一路径（首见落在外部在场期）同锁：R2 报告 R2-A 明言「T1 亦有同向场景……同根因」、待验证假设 3 预言的「卸载后残留快照」分支，本轮修复未覆盖。
- 为什么是问题：§F 迁移流程第 4 步要求「复检……方法包装指纹消失」，用户按流程卸载外部 lagfix 后，本插件自己的检测器永远报 `wrap-replaced` → 冲突态锁死到 store 对象被替换或页面重载；设置页把冲突归因显示为「可能被外部包装」，用户无从自愈。R2-A 的修法只覆盖了「自家退场」一半。
- 建议修法：见 R3-B 的修法（两者同根）。

### R3-B.（第三轮引入）`zuPatchSnapRefresh` 把外部包装洗白进快照基线：冲突一拍后清除、补丁叠装在未知外部层上（fail-closed 破坏）

- 位置：`src/overlay/05-perf-patch-registry.js:373-376`（restore 成功路径无条件 `zuPatchSnapRefresh(target, method, target[method])`）、`05-perf-patches.js:223-228`（刷新函数只校验旧快照是自有包装，**不校验新值**）。
- 关键原文（patches:226）：`if (snap && … && zuPatchOwnWrap(snap[meth])) snap[meth] = nowVal;`——`nowVal` 是还原时的当前引用，hostReplaced 路径下它就是外部包装函数。
- 触发链（探针 P7 实证）：throttle 在位、快照=v1（自有）→ 无标记外部包装换掉 store.subscribe → 检测拍 #1：`wrap-replaced` → 冲突点亮 → restoreAll（hostReplaced）→ snapRefresh 快照=外部函数 → 外部继续在位 → 检测拍 #2：`current === snap` → **无信号** → `zuPatchExternal(null)` 清冲突 → 下一拍 sync：③b 安装硬门对无标记包装放行 → throttle 叠装在外部包装之上（探针输出 `top is own new wrap over extWrap? true`）。冲突从点亮到清除只隔一个检测拍，§E「任一信号为真且不可归属本插件 → 置冲突态」与核心不变量②「绝不在未知层上再包一层」被该路径绕过。带 `__lagfix` 标记的外部不受影响（信号 (a) 每拍独立触发），但无标记外部包装与「宿主替换原引用」从引用层不可区分，现实现选择了**都收编进基线**。
- 为什么是问题：这是 fail-closed 设计里的 fail-open 逃逸口，且是第三轮为修 R2-A 新增的代码引入的；同一段代码也是 R3-A 的帮凶（把外部函数固化进快照）。
- 建议修法（已被变异实验验证可行）：**删除 `zuPatchRestore` 里的 `zuPatchSnapRefresh` 调用**（MUT-2 实证：禁用该调用后 62 用例全绿、P6 的漂移信号消失——`current === WRAP_SRC(自有快照)` 分支（patches:272-275）本就完成「自有退场」识别与刷新，P7 恢复持续 `wrap-replaced`、冲突不灭、补丁不叠装）。残余代价：宿主在补丁在位期真替换 store 方法引用时每拍报 `wrap-replaced`（fail-closed 方向，§A 的宿主替换本就要求走事件驱动 verify 重装，不该由漂移检测豁免）；若要保留豁免，只允许把快照刷成 `ZU_PATCH_WRAP_SRC` 已记录的原引用或登记表 orig，绝不收编未知函数。

## MINOR

1. **T1 首装叠在非原生外部定时器包装上，B.6 安装门对 T1 不生效**（patches:1082-1094 预检只比对记忆的 `ZU_PATCH_TIMER_ORIG_*`，首装时为 null 直接过；无 `zuPatchInstallWrapGate` 等价检查）。探针 P2：外部已把 `window.setTimeout` 换成 JS 包装后开 T1 → `applied`，且 wrapSignals 计 `[]`——自家 T1 包装在顶层遮蔽了底下的外部包装（`zuPatchOwnTimerWrap` 只看顶层），冲突在 T1 在位期间永不点亮，T1 卸下后才 fail-closed。B.6 文字「安装链每次包装目标前自检……`window.setTimeout/setInterval` 非原生且不是本插件 T1 的包装 → 该补丁 conflict、不叠加」在 T1 首装路径失约。既有缺口非第三轮引入；建议 `zuPatchTimerProbeSet` 安装前对 `origTimeout/origInterval` 跑同款非原生＋非自有判定。
2. **R2-B 残留：同 sid、同 `data-session-generation`、pane 节点被宿主重建、store 换实例 → 治理静默丢失**。探针 P3：换代签名只含 sid 串与 generation 串（boot:41-65），不含节点身份——genSig 不变；sid MO（patches:348-356）观察的是旧节点，已死。结果：旧 store 的 throttle 包装残留（A still wrapped? true）、新 store 裸奔（B wrapped? false），直到 sid 真正变化才自愈。宿主是否会发生「重建节点但不换代号」未验证（R2 假设①同源）；建议签名里加入 pane 节点引用序号或把 sid MO 的观察目标随 sync 重挂到当前 `zuPatchPaneRootEl()`。
3. **m-1 迟到回调无请求令牌**（boot:86-105）：8s 兜底清在途后，晚到的旧拍回调仍执行解析并覆写 `zuRcBootScan`。探针 P4：拍 2 已回「干净」后，旧拍 A（`installed:true`）迟到 → 覆写 → 下一检测拍报 `static-installed` 冲突（一拍误报，30s 后下拍自愈）。需要旧回调延迟超过约 22s 才会与新拍交叠，概率低；建议回调携带请求序号、仅接受最新序号。
4. **m-1 整包失败覆写上次静态证据**（boot:103）：`ok:false`/unknown action 时 `zuRcBootScan = { since, signals: [] }`，把上一次成功拿到的静态命中清空，而非保留 stale 值。与项目「失败保留最近成功值并标 stale」惯例不一致；外部仅有静态痕迹（无包装标记）时可造成冲突一拍熄灭、下拍复亮的闪烁。建议失败路径不写 `zuRcBootScan`（保留旧值）。
5. **（记录边界）pre-R3 旧代接管**：旧代门面无 `timerOff/resumeBlocked` 入口且其包装不在新代 `ZU_PATCH_OWN_WRAPS`（分片级闭包，跨代不可见）时，新代安装硬门把旧代残留 T1 包装判 `external-wrap-timer`——fail-closed 方向正确、归因错误，registry:460 注释已声明接受；升级链正常经 dispose 还原，不触发。

## 测试缺口（变异未被杀死清单）

| 变异 | 内容 | 期望变红 | 实际 |
|---|---|---|---|
| MUT-2 | registry:376 的 `zuPatchSnapRefresh` 调用禁用（`if (false && …)`） | 任何用例 | **存活**：patches＋registry 62 用例全绿。即第三轮新增的 snapRefresh 调用不承载任何被测试锁定的行为——而它正是 R3-B 的根因、R3-A 的固化器；删除它同时修掉两条 MAJOR。建议按 R3-B 修法移除后，为「自有退场」「外部在位持续报」「外部卸载自愈」三条补正反用例 |

被杀死的变异（证明对应修复有真实覆盖）：MUT-1（store 包装不登记 OWN_WRAPS）→ 用例 1140 红；MUT-3（门面去掉换代签名比较）→ 用例 1224 红；MUT-4（`ok:false` 也计入静态证据）→ 用例 1307 红；MUT-5（检测拍不发扫描）→ 用例 1307 红。

无用例锁定的探针实证行为：R3-A 外部卸载永久锁死（P6）、R3-B 跨拍洗白后叠装（P7）、P2 T1 首装叠外部定时器包装、P3 节点重建漏判、P4 迟到回调覆写。

## 待验证假设

1. 宿主是否会出现「补丁在位期 store 方法引用被替换为宿主新实现」（snapRefresh 豁免的真实收益场景）：若从不发生，MUT-2 修法零代价；若发生，删除后该场景会 fail-closed 报冲突（可接受但需真机确认频次）。
2. 宿主是否会发生「重建 pane 节点但 sid 与 `data-session-generation` 均不变」（MINOR 2 的触发前提）：同 R2 假设①，需真机在 patch 开启下观察 pane 节点身份与 store 引用。
3. R3-A/R3-B 的真机触发还依赖「检测拍落在事件之后」（30s 节流被后台节流推迟时窗口更大）；探针为同步模拟，未真机复现。
4. 无标记外部包装是否实际存在（上游 lagfix 包装带 `__lagfix` 标记时 R3-B 被信号 (a) 兜住、不可洗白）：R3-B 的实际暴露面取决于是否存在无标记的第三方/宿主侧包装。

## 已核对无问题项

- **R2-A 主场景**：自有包装污染快照 → restore → 再检测无信号 → 重开 applied；真外部替换仍报；冲突一拍误报后自愈恢复 applied（用例 1140/1160/1177；MUT-1 杀死）。「偏离处方」本身成立：WRAP_SRC 比对是四分类里「自有退场」的判定基础，MUT-2 实证它单独即可覆盖自有退场，snapRefresh 才是多余且有害的增量。
- **R2-B 主场景**：throttle-only/bigSession-only 挂探针、全关释放；无 MO 事件下换代签名驱动重装、旧包装撤销、签名稳定零重装（用例 1205/1224；MUT-3 杀死）。重跑期间旧包装尾随回调经 gen 直通＋`fire()` 清 pending（registry:313、patches:752/767/850/890，R2 已核对本轮未动）。genSig 每帧成本：帧入口为采样拍频（订阅制 1–2s，非 rAF），每次 1 个 `querySelectorAll`＋(实例数＋pane 数) 次属性读＋短串拼接，无几何读，全关恒空串零 DOM 读（boot:38-65）。
- **MINOR 1/2/4**：boot 接管顺序与幂等入口（用例 1251）、接管补拉绕 stale（用例 1277）、hidden 依赖三段（用例 1290）。
- **m-1 主链**：随拍单在途发出、命中→`static-*` 冲突、null 按「存在（未知）」、证据消失→冲突解除、8s 超时清在途、unknown action 不虚报（用例 1307；MUT-4/5 杀死）；`stale()` 守卫防旧代写入；dispose 清定时器/在途/结果；移动模式不发；与 inject-main:1939-1955 的 `{ok, installed, pending, optout, asarMarked}` true/false/null 契约逐项对齐。
- **dispose 完整性**（探针 P5）：`__zusageDispose` 链顶触发后——sid MO 全断、store 包装还原、T1 还原、8s 兜底定时器清零（`clock.pending()===0`）、在途标记清、`window.__zuPatchRegistry` 与 `window.__zusageRc` 撤除；`ZU_PATCH_OWN_WRAPS`/`ZU_PATCH_WRAP_SRC`/`ZU_PATCH_WRAP_ORIGS` 均为 WeakSet/WeakMap，无强引用、随 store/包装函数生命周期回收，不泄漏。
- **热重载接管**：新代 boot 在装载时（首帧之前）完成旧代 restoreAll＋timerOff＋resumeBlocked；新代快照表为全新 WeakMap，不受旧代污染（MINOR 1 用例锁定）。
- **回归面**：收尾复跑 registry 18＋patches 45＋resmon-report＋resmon-hooks＋lifecycle 共 127 用例全绿；`build_overlay.py --check`、三分片 `node --check` 通过；快照内变异与探针文件全部还原（备份 diff 三文件字节一致）。
