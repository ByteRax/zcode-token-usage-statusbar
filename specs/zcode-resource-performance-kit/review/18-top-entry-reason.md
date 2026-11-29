# 18 · 顶部入口「隐藏原因在设置可见」对抗式审查

审查对象：`src/overlay/05-resmon-topbar.js`（`zuRcTopWhy` / `zuRcTopStatus`）、`src/overlay/05-resmon-settings.js`（`zuRcSetTopNote` / `zuRcSetDisplayHtml` 挂接点）、两份测试的「原因码 / 状态行」用例。
依据：`specs/resource-center-interfaces.md` §B.7 末条（L302）、`specs/zcode-resource-performance-kit/plans/01-product-ui-spec.md` 第 9 行。
方法：全出口走查 + 快照内变异（每变异单独跑测试经看门狗）。所有行号与活动工作树一致。

**结论：BLOCKER 0 · MAJOR 1 · MINOR 3 · 建议 4。** 基线 121 通过（topbar 46 + settings 75）；6 组变异中 5 杀 1 等价（等价项经静态+动态双证为不可达分支）。

---

## MAJOR

### M-1 重新启用方向的状态迁移会让状态行永久谎报「窗口太窄」（stale `off` 被 else 兜底吞成 narrow 文案）

- **现象**：总开关关→开（最常见流程：用户在设置页把总开关重新打开），重渲染瞬间 `zuRcTopWhy` 仍是上一次决策写的 `"off"`（顶栏只经下一拍帧/600ms tick 才知道开关翻转，`zuRcSetMasterApply` 不触发任何同步顶栏对账）。`zuRcSetTopNote` 的分支链里没有 `off` 分支：`master===false` 覆盖不命中（此刻 master=true），`mounted/pending/legacy/remote/empty/no-anchor` 全不命中，落进最后的 `else` → 渲染出 **「顶部入口：窗口太窄，连图标入口都放不下，暂时隐藏；拉宽窗口后自动恢复」**，而顶部入口实际此刻正在挂载、就显示在页面上方。且状态行此后**没有任何自动刷新路径**（`zuRcSetSync` 只回填控件值，不重写 `.zu-rc-note`；`zuRcSettingsLive` ≤1s 调的也是它），错误文案一直挂到用户下一次改动控件/切 Tab/重开面板。
- **复现**（快照内探针，`data-zu-rc-topnote` 属性与文案自相矛盾即是证据）：
  ```
  PROBE_NOTE=<div class="zu-rc-note" data-zu-rc-topnote="off">顶部入口：窗口太窄，连图标入口都放不下，暂时隐藏；拉宽窗口后自动恢复</div>
  ```
  （mkctx：`state.show.sysmon=1` + `zuRcTopStatus → {why:'off'}`。探针文件存档 `/tmp/rc-review/settings-test.probed.cjs`。）
- **同类受害迁移**（同一根因）：`legacy`→切回「顶部工具栏」后状态行说「未使用（位置选的是原状态栏）」而下拉框已显示顶部工具栏；`empty`→重新勾回一个指标后状态行说「全部指标已关闭，入口隐藏」。这三种都与 `master===false && why!=="pending"` 覆盖分支救回来的「刚关开关」方向恰好相反——覆盖只做了单侧。
- **代码链**：
  - `src/overlay/05-resmon-settings.js:334`（覆盖分支单侧）、`:341`（`else` 无 `off` 分支且把一切未知码吞成 narrow 文案）
  - `src/overlay/05-resmon-settings.js:1126-1135`（`zuRcSetMasterApply`：写 state → `sysmonWantRecalc`（不触顶栏）→ `zuRcSetRerender` 同步重渲染，此时顶栏未更新）
  - `src/overlay/05-resmon-settings.js:1862-1987`（`zuRcSetSync` 不触碰 `[data-zu-rc-topnote]`）+ `05-resmon-zz-boot.js:203-209`（`zuRcSettingsLive` 只走 `zuRcSetSync`）
  - 顶栏侧更新时机：`05-resmon-topbar.js:119-137`（帧/tick 驱动 + 250ms 节流，落后于重渲染）
- **建议修法**（任一即可，①最小）：
  1. `zuRcSetTopNote` 显式处理 `why === "off"`（master 已开时给中性过渡句，如「顶部入口：正在等待下一次布局更新」），并把最终 `else` 改为按 `st.mounted` 兜底（mounted→「已挂载」，否则中性「顶部入口：当前未显示」），不再让未知/滞后码顶窄窗文案。
  2. 或 `zuRcSetMasterApply` / `.zu-rc-loc` 分支在 `zuRcSetRerender` 前同步调一次 `zuRcTopRun` 级对账（需导出只读决策入口，代价更大，不推荐）。
  3. 补测试：`master=true, why='off' | 'legacy' | 'empty'` 三态文案不得声称具体隐藏原因（现测试只覆盖关闭方向）。

---

## MINOR

### m-1 `!cfg` 在两条路径映射成两个不同的用户可见原因

`zuRcTopSync` 提前出口（`05-resmon-topbar.js:121`）：`!cfg0 || !state.show.sysmon ? "off" : "legacy"`——cfg 读不到记 `"off"`，设置行显示「总开关已关闭」；`zuRcTopRun:221` 同一条件 `!cfg || cfg.location==="legacy"` 记 `"legacy"`，显示「位置选的是原状态栏」。同一异常态（注册表缺场/`zuRcCfg()` 抛错）走哪条出口取决于时机，用户看到的原因随机且两句都不真（既不是主动关也不是选了旧位置）。触发面窄（`zuRcTopCfgSafe` 正常恒有值），故 MINOR。建议两处统一（例如都归 `off` 并接受措辞近似，或 cfg 缺失单列中性句）。

### m-2 移动模式两个出口不写原因码

`zuRcTopSync:114` 与 `zuRcTopRun:218` 的 `__zusageMobileMode` 出口只 teardown 不写 `zuRcTopWhy`，若从挂载态进入移动模式会停留 stale 的 `"mounted"`。**当前不可观察**：移动模式下 `zuRcSetHtml` 整体返回空串（`05-resmon-settings.js:952`），状态行根本不渲染，顶栏在移动端也不挂。仅作防御性记录：将来设置分区若支持移动端，这里会变成 M-1 的同类谎言。建议顺手补 `zuRcTopWhy`（如沿用 `off` 或未来 `mobile` 码）或加注释声明「移动端状态行不可达，故意不写」。

### m-3 测试缺口：两个方向状态没被锁

`tests/overlay-resmon-settings.test.cjs` 新用例覆盖了七码 + 关闭方向覆盖 + 缺访问器，但没有：① `master=true` + stale `why`（M-1 即从这漏掉）；② `master=false` + `why="pending"`（覆盖分支刻意排除 pending → 显示「等待首次布局」，而此时开关是关的；首拍 sync 后自愈为 off，属瞬态可接受，但语义值得一条断言钉住「故意排除」还是「疏漏」）。另：`assert.ok(html.indexOf('class="zu-rc-note" data-zu-rc-topnote') >= 0, …'中性提示行，不是报错样式')` 只断言了类名拼接顺序，「不标红」并未被任何样式断言验证（当前实现本就无红样式，断言不恒真但弱）。建议补 ①（直接锁死 M-1 修法）、明确 ② 的意图。

---

## 建议

1. **remote 文案「入口让位」可再准确一点**：整窗远端时旧位置**也**什么都不显示——状态条系统状态格按 `!d.remote && !d.not_local` 门控（`07-instance-render-and-tips.js:1549`），compact chip 按 `vLocal` 门控（`11-instance-toolbar-chips.js` syncSysmonChip）。即让位后没有接盘方（fail-closed 全隐藏是刻意的）。「让位」隐含有人接位，可改「顶部入口隐藏（远端会话不显示本机指标）」。契约 §B.7 本身用词也是「入口让位」，属契约级措辞选择，非实现偏差。
2. **narrow 中文句四段过长**（「窗口太窄，连图标入口都放不下，暂时隐藏；拉宽窗口后自动恢复」），建议拆两句或去一从句；「唯一可信的顶栏锚点」偏内部术语，可考虑「顶栏结构异常」等用户语（契约用「锚点」，改动需同步契约）。中英文七句均成对，`L()` 双语完整，无遗漏。
3. `05-resmon-topbar.js:122` 的 `if (zuRcTopWhy !== why0)` 比较后赋值是无效微优化，直接赋值更清晰（行为等价，非缺陷）。
4. 「面板开着窗口变窄，状态行要等下一次重渲染才更新」——契约 §B.7 已明文（已知限制），实现一致（`zuRcSetSync` 不重写该行）。若想要准实时，可在 `zuRcSetSync` 里对 `[data-zu-rc-topnote]` 做一行 textContent/attribute 原地更新（该函数本就 ≤1/s 在分区可见时被调）；现状不构成缺陷，仅记录可选方向。

---

## 已排除的怀疑（附依据）

1. **React 挤位挪回间「已挂载但实际脱管」**：契约明文「它只反映最近一次决策」，且 `zuRcTopEnsureMounted` 挪回（`05-resmon-topbar.js:344-356`）与 `zuRcTopDecide`（重写 mounted/narrow）同一同步 run 内完成，不跨拍。已排除。
2. **「未启用零开销」被破坏**：提前出口新增成本为一次三目 + 一次带守卫赋值（`:121-122`），无查询、无定时器；注释「不进节流、不留定时器」仍真。关闭中态唯一残留是最多一个已排定的 250ms 节流尾定时器，触发一次 run 后按 off 出口返回（改动前已如此，无害）。已排除。
3. **「已退回原位置」是否真发生**：真。no-anchor → teardown → `zuRcMounted()===false` → `zuRcMountSync`（`05-resmon-zz-boot.js:183-188`）→ 旧位置状态格随 `state.show.sysmon` 正常渲染（本地 pane，`07:1549`）。已排除。
4. **`.zu-rc-note` 与卡片末行边框贴死 / 深浅色**：设置分区自带 scoped 规则 `.zu-rc .zu-rc-note{padding:8px 2px;…;color:var(--color-foreground-subtle,#a1a1a1)}`（`05-resmon-settings.js:861`），特异度高于 tooltip 分片的无作用域 `.zu-rc-note`（后者只额外贡献 `margin-top:6px`）；note 成为卡片末子节点后，原末行因不再命中 `.zu-rc-row:last-child` 保留 1px 下边框，视觉是分隔线 + 8px 间距，不贴死；颜色全部走宿主变量带 fallback，深浅色自适应。已排除（附带视觉变化：location 行下新增一条分隔线，属可接受样式结果）。
5. **`zuRcTopStatus` 缺席/抛错**：`typeof` 守卫 + try/catch（`05-resmon-settings.js:331`），缺场返回空串不渲染，测试有「缺访问器不渲染」用例。已排除。
6. **`data-zu-rc-topnote` 注入**：经 `zuRcSetEsc`；原因码是内部常量集合。已排除。
7. **decide 的 `empty` 分支可达性**：唯一调用点 `zuRcTopRun:269` 传入的 `list` 已在 `:233` 保证非空，分支内重算仅在 `list` 为假值时发生——不可达。变异 M4b（改成默认 narrow）测试全绿，与静态分析互证。确认「已知等价变异」成立。
8. **热重注入 / stale 旧闭包**：`zuRcTopWhy` 是每代际求值的 var，新代从 `"pending"` 起；旧闭包经 `stale()`/`zuRcTopAlive()` 全部短路，不再写码。已排除。
9. **`QSA_CALLS` 是否恒真**：harness 在 document 级 `querySelectorAll` 上计数（`tests/overlay-resmon-topbar.test.cjs:371`）；`zuRcTopStatus → zuRcTopMounted` 只读节点属性（`isConnected/parentNode`），若误触挂载决策，`EnsureMounted` 的 `querySelectorAll` 会使计数增长。是有效（限于 QSA 面）的代理断言。已排除。

---

## 变异清单（快照内逐个跑，均经看门狗 + `--test-reporter=tap`）

| # | 变异 | 期望 | 结果 |
|---|---|---|---|
| M1 | 删 `zuRcTopWhy = "remote"`（run 出口） | 红 | **红**（test 16 失败，45 pass） |
| M2 | 删 sync 提前出口的 `why0` 写入两行 | 红 | **红**（test 16 失败，45 pass） |
| M3 | `zuRcTopHideEntry` 忽略 `why` 参数恒写 `"narrow"` | 红 | **红**（test 16 失败，45 pass） |
| M4 | 删 `zuRcTopWhy = "no-anchor"` | 红 | **红**（test 16 失败，45 pass） |
| M4b | decide 的 `HideEntry("empty")` 改默认 narrow | 绿（不可达） | **绿**（46 pass，证实等价） |
| M5 | 设置 else 分支窄窗文案改中性句 | 红 | **红**（settings test 73 失败，74 pass） |
| M6 | 探针（非变异）：master=true + `why:'off'` | 暴露 M-1 | **证据成立**（见 MAJOR 复现输出） |

## 测试计数

- 基线：`node --test --test-reporter=tap tests/overlay-resmon-topbar.test.cjs tests/overlay-resmon-settings.test.cjs` → **121 pass / 0 fail**（topbar 46 + settings 75，duration ≈113ms）。
- 探针运行（含 PROBE 用例）：76 pass / 0 fail（探针断言写得弱，但 PROBE_NOTE 输出即为 M-1 直接证据）。
- 快照：`/var/folders/7g/cxscy465393gw6hyz8nzj9400000gn/T/tmp.1W6eDVNvOU/rc`（活动工作树未改动）。
