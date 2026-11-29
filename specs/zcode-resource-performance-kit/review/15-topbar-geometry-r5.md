# Review 15 · 顶部组件几何与 Tooltip 盒模型（第五轮）

- 审查对象：活动工作树未提交现状的只读快照（`/var/folders/.../tmp.RfWqzYQt0O/rc`，rsync 于 2026-11-29）。报告内 `file:line` 以快照为准。
- 基线：`node --test tests/overlay-resmon-topbar.test.cjs` 41/41 绿，`tests/overlay-resmon-tooltip.test.cjs` 27/27 绿（均经看门狗 `/tmp/rc-guard/run.py --timeout 240 --guard`，无 exit 3）。
- 变异：8 路（含简报指定 4 路），4 杀 4 活；存活 4 路全部记入「测试缺口」。变异后快照已逐字节还原（`diff -q` 通过）。

## 结论

**无 BLOCKER、无 MAJOR。** 本轮两处修复（自扣宽度、48px 标题下限 + `availNarrow`）与 `.zu-rc-tip` 的 `box-sizing` 均与规格 §B.7 五条一致，状态机未发现卡死或每拍重判路径。主要问题在测试有效性：规格声称「锁定」的四条规则中三条（`+1` 容差、24px 迟滞负向分支、溢出复核）变异后 41 例仍全绿，属规格契约与测试实力的落差；另有若干 MINOR 稳健性口径差。

## BLOCKER

无。

## MAJOR

无。

## MINOR

### M-1 `column-gap` 取到 `normal` 时自扣少减真实间距，可用宽系统性偏小
- 严重度：MINOR（保守方向，不丢入口、只可能提前降档）
- 位置：`src/overlay/05-resmon-topbar.js:302`（`gap = parseFloat(getComputedStyle(anc.group).columnGap) || 0`）
- 关键原文：flex 容器 gap 未显式设置时 Chrome `getComputedStyle().columnGap` 返回 `"normal"`，`parseFloat` 得 `NaN` → `|| 0`。若宿主操作组实际用 margin 而非 gap 排布子项（或未来宿主改法），真实子项间距存在但被扣 0，`natW` 偏大、`avail` 偏小：608px 档（`avail` 200）这类贴边判定会多折一项或提前降图标。宿主契约（02-host-contract §2）当前是 8px gap，实机不触发。
- 最小修法：不改代码，在 `05-resmon-topbar.js` 顶部常量注释处补一句「宿主操作组需以 column-gap 排布；margin 排布时 avail 系统性偏小（保守）」，或 `gap === NaN` 时回退宿主实测常量 8。倾向前者（零回归面）。

### M-2 `checkTop` 的 48px 口径与代码的 48px 不是同一对象
- 严重度：MINOR
- 位置：`scripts/resmon_live_accept.cjs:244,272`（`title = h.querySelector('button[data-testid="workspace-path"]')`；`if (g.title && g.title.w < 48)`）vs `src/overlay/05-resmon-topbar.js:250,290-305`（`titleMin` 从行宽减法里为「标题簇合计」预留 48）
- 为什么是问题：验收断言的是路径**按钮**宽 ≥48；代码保证的是「行宽 − 原生组 − 28」的**残差** ≥48。标题簇内有兄弟元素或自身 padding 时，按钮可被挤到 48 以下而残差仍 ≥48（代码判安全、验收 FAIL）；反之残差 <48 但按钮实际仍宽时入口提前隐藏。当前真机 S11 通过，两者暂未分叉。
- 最小修法：在 `ZU_RC_TOP_TITLE_FLOOR` 注释（`05-resmon-topbar.js:58`）写明口径是「标题簇残差下限，验收脚本是路径按钮宽，两者经 02-host-contract 的标题簇结构近似相等」，不改编法。

### M-3 `FATAL.rcTopHidden` 在 teardown / 关总开关后不清零
- 严重度：MINOR（仅诊断计数）
- 位置：`src/overlay/05-resmon-topbar.js:166`（teardown 复位表里无 `FATAL.rcTopHidden`）与 `:454`（HideEntry 置 1）
- 为什么是问题：用户把主开关关掉时若入口此前因窄窗隐藏，诊断里 `rcTopHidden` 保持 1，但此时功能已关、空间也不是原因，排障时会误导。`rcTopRemote` 在门通过处有原地清零（`:222`），`rcTopHidden` 只有重挂成功才清（`MarkVisible`）。
- 最小修法：`zuRcTopTeardown` 里补一行 `try { if (FATAL.rcTopHidden) FATAL.rcTopHidden = 0; } catch (e) {}`，与 `rcTopRemote`/`rcAnchor` 的清零惯例对齐；一行、无状态面。

### M-4 隐藏态下每次 RO 事件做一次「全文档清扫 + 挂载→摘除」抖动
- 严重度：MINOR（有界：仅 RO 事件驱动，非每帧）
- 位置：`src/overlay/05-resmon-topbar.js:326-337`（根脱管即走 `document.querySelectorAll(".zu-rc-root,.zu-rc-menu")` 清扫并 `insertBefore`）+ `:451-455`（decide 判放不下后 `HideEntry` 又 remove）
- 为什么是问题：入口已隐藏（`zuRcTopHideEntry` remove 但留 `zuRcTopRoot` 引用）时，宿主窗口每次连续拖拽的 RO 回调都会：重插根 → 全文档查询清扫 → 测宽 → HideEntry 再摘除。拖拽期间每步一次全文档查询 + 两次 DOM 结构变更，且插入瞬间根会真实出现在操作组里（下一拍才摘），极端窄窗下肉眼可见一闪。
- 最小修法：`zuRcTopEnsureMounted` 里在插入前先看 `!zuRcTopVisible && !zuRcTopGeomDirty` 时跳过重插（等 decide 结论），或在 HideEntry 时把 `zuRcTopRoot` 置 null 让下次走全新建根路径避免清扫分支误判。倾向前者（一行条件），但这改变隐藏态的「保留观察器」语义，需带 `m1` 用例回归；若嫌风险，仅在报告记录、不改。

### M-5 `insertBefore` 抛异常时 `dirty/geomDirty` 不置位，状态与 DOM 脱钩
- 严重度：MINOR（理论路径：findAnchor 与 insertBefore 同步执行，异常窗口极窄）
- 位置：`src/overlay/05-resmon-topbar.js:337`（`try { anc.group.insertBefore(...); zuRcTopDirty = true; zuRcTopGeomDirty = true; } catch (e) { }`）
- 为什么是问题：插入失败时 `zuRcTopRoot.parentNode` 仍是旧值，`zuRcTopMounted()` 为 false，但 `zuRcTopVisible` 保持 true、无重判信号，直到下一个几何/配置事件才自愈。
- 最小修法：把两个置位移出 try（插入失败更该重判）。一行结构调整。

## 测试缺口（变异未被杀死清单）

快照内直接改 `src/overlay/05-resmon-topbar.js`（M4 为 `05-resmon-tooltip.js`），每路改后经看门狗跑对应测试再 `diff -q` 还原验证：

| # | 变异 | 期望变红 | 实际 |
|---|---|---|---|
| 1 | `ZU_RC_TOP_MARGIN = 28` → `0` | 显示模式/迟滞/折叠等边界例 | **被杀**：7 例红（#6 显示模式、#7 迟滞、#8 自动折叠、#9 危险提级、#11 连图标都放不下、#17 +N 菜单、#33 热路径） |
| 2 | `zuRcTopTryFit` 容差：`<= zuRcTopAvail + 1` → `<= zuRcTopAvail`（topbar:481） | 档位边界例 | **存活**：41/41 绿。现有用例没有任何「量宽恰为 avail+1」的档位 |
| 3 | `zuRcTopEffAvail` 的 `Math.max` → `Math.min`（topbar:270） | 隐藏→回升例 | **被杀**：1 例红（#7 迟滞，280px 不再隐藏判定失效） |
| 4 | 删 `.zu-rc-tip` 的 `box-sizing:border-box`（tooltip:23） | 壳契约例 | **存活**：27/27 绿。tooltip 夹具 `offsetWidth` 恒 450（tooltip test:107），盒模型根本不进定位计算；CSS 串断言（test:319）不含 `box-sizing` |
| 5 | 删自扣：`natW = Math.max(0, natW - own - mr - gap);` → 空语句（topbar:303，还原旧缺陷） | S25 回归例 | **被杀**：5 例红（#7、#9、#12 S25、#13 窄窗 360、#33） |
| 6 | `ZU_RC_TOP_TITLE_FLOOR = 48` → `200`（topbar:58） | 窄窗例 | **被杀**：3 例红（#7、#11、#13） |
| 7 | 迟滞阈值 `>= 24` → `> 0`（topbar:253，迟滞失效化） | #7 「+18 不重判」 | **存活**：41/41 绿。678px（+18）处即使重判，compact 在 `avail`=270 仍放不下 → 结果同为 minimal，断言区分不出来 |
| 8 | 溢出复核失效：`> avail + 1` → `> avail + 1e9`（topbar:258） | 值变宽触发重判例 | **存活**：41/41 绿。夹具 `.zu-rc-val` 宽恒 30（test:64 CLS_W），文本变长不改变量宽，「值变宽→溢出→复核重判」在夹具里不可表达；#33 的 rect 计数断言（`= 1`）抓不到，因为 `WriteValues && Measure` 短路左侧仍会调 `Measure` |

**桩造成的「假活/假杀」面**（对应简报要求）：
- tooltip 夹具 `get offsetWidth() { return 450; }`（tooltip test:107）：与盒模型无关的常量 → 变异 4 假活。要锁 `box-sizing` 只能锁 CSS 串或让桩按 `width+padding+border` 计算。
- topbar `getComputedStyle` 桩恒回 `marginRight:'8px'/columnGap:'8px'`（test:387-390）：与 CSS 宣称一致，不构成假杀；但测试不锁 CSS 里 `margin-right:8px` 字面量——若有人改 CSS 的 margin 而不改桩，自扣数学会静默错 8px 且测试全绿。建议 `test('C 皮肤默认')` 里加 `assert.match(style.textContent, /margin-right:8px/)`。
- `buildHeader` 的组宽动态 getter `nativeGroupW + (root ? rectW(root) + 16 : 0)`（test:327-330）与桩 8+8 绑定，模型自洽；S25 变异 5 被它真实杀掉，无假杀。
- `CLS_W['zu-rc-val']=30` 恒宽 → 变异 8 假活（见上表）。

**建议补的断言（最小集）**：
1. 容差例：`row._w = 785`（`avail`=277、compact 量宽 278：有 `+1` 升 compact、无则留 minimal），断言 `dataset.density`。
2. tooltip CSS 串加 `assert.ok(html.indexOf('box-sizing:border-box') >= 0)`（一行，锁外宽 450 口径）。
3. 迟滞负向例：把起点选在「+18 跨档界」处（如先在 `row._w` 使 compact 恰好放进、`decidedAt`≈277−18 的位置，再 +18），断言 density 仍不变。
4. 溢出复核例：给 `rectW` 的 `.zu-rc-val` 加文本长度驱动（如 `30 + Math.max(0, text.length - 4) * 6`），在贴边宽度下把某值从 `23%` 改成 `100%`，无 RO 信号，断言自动降档。

## 待验证假设

1. **操作组 `display:contents`**：组 rect 宽 0 → `natW=0` → `avail` 高估整段原生组宽，组件可能与原生按钮重叠。宿主契约未描述此形态，需真机核对操作组布局后才可定级。
2. **锚点合法性可被自身根满足**：`zuRcTopFindAnchor` 的 `group.querySelector("button")`（topbar:286）在宿主清空原生按钮但保留组容器时会匹配到本组件根内的按钮，组件会在空组里续挂（自扣后 `natW≈0`、可用宽虚高）。宿主是否会出现「组容器在、原生按钮全走」的瞬态未取证。
3. **真机 360px 的路径按钮 ≥48**：S11 通过证明当前宿主版本成立；标题簇结构随宿主版本变化时 M-2 的口径差可能显形（同 M-2，随宿主升级体检复验）。

## 已核对无问题项

- **自扣数学（Q1）**：调用顺序保证测量时根必在组内——`zuRcTopRun` 先 `zuRcTopEnsureMounted`（插入即置 `GeomDirty`）后消费 `GeomDirty`（topbar:243-254）；`getBoundingClientRect` 同步强制布局取真实宽；`own`（border-box 宽）+`mr`+`gap` 与夹具 `+16` 对账一致；根不在组内（React 挪走瞬态）不扣 → 可用宽偏小（保守）且重插后同拍重测恢复；根 `display:none` 形态不存在（隐藏是 remove 非 none）；皮肤 A/B 高度差（28/30px）不进宽度算式，自身宽全部实测无硬编码。
- **回退 header 分支**：行宽取不到才用 header 宽，两者常规同宽；偏差方向是可用宽偏大，但 TryFit 实测量宽兜底、溢出复核再兜底，双层防线成立。
- **钳位 [27,620]（Q1）**：钳底 27 使「放不下」表现为 TryFit 失败（40 > 28）而非假放行；钳顶 620 在超宽窗恒 620，`decidedAt` 不再变化故无抖动。
- **迟滞与簿记（Q2）**：`decidedAt` 恒按 decide 结束后的最终形态记（`MarkVisible`/`HideEntry` 先于 `decidedAt` 赋值生效）；`GeomDirty` 只由 RO 回调与重挂插入置位、`run` 单点消费、`list` 空早退不消费（topbar:226 早于 :246）；无每拍重判环（`dirty`/`availMoved`/`decidedAt<0` 三条件均一次性）；teardown 复位 `decidedAt/dirty/cfgSig/geomDirty/iconMode/visible`，`avail/availNarrow` 虽不复位但任何使用前必经 `GeomDirty` 重测；`zuRcTopAvailNarrow` 在非 dirty 块中只被 decide 的图标分支使用，几何未变时旧值即现值，无错窗。未发现卡死形态或抖动路径（变异 3/5/6/7 均从反面验证了状态机敏感点被用例覆盖的形状）。
- **48px 与 checkTop（Q3）**：口径差见 M-2；「标题簇极窄时图标入口挤压原生按钮」在 360px 实测不发生（残差 124 ≥ 48，S11 PASS），夹具无重叠断言能力，真机覆盖。
- **HideEntry/MarkVisible 时序（Q4）**：置位/清零成对（`rcTopHidden` 挂载即清、`rcTopRemote` 门通过即清）；`decide` 内的显隐决策后 `run` 恒调 `zuRcMountPulse`，门面 `zuRcMountSync`（zz-boot:183-189）挂载态不变时零开销早退，帧/拍/脉冲三路驱动；关总开关走 `run` 的 teardown+pulse 路径（m-2 用例锁定），门面 `zuRcDispose` 链按 tip→set→top→patch→perf→store 顺序撤除。
- **M4 热路径（Q5）**：数据帧路径零全局查询、零 `GeomDirty`；`getComputedStyle` 仅存在于 `zuRcTopAvailWidth`（仅 `GeomDirty` 路径，每次重测 2 次调用 ×2 份宽度）；数据帧触发的 `WriteValues→Measure` 溢出复核**不会**走到 `zuRcTopAvailWidth`（复核只比较模块变量 `avail`）；无写入帧零几何读。#33 用例锁定。
- **`.zu-rc-tip` 盒模型（Q6）**：`box-sizing:border-box` + 基类 `.tip` 的 `1px solid` 边框（06-instance-dom-and-styles.js:1478，边框宽度主题恒 1、浅色仅变色）→ 外宽恒 450 与主题无关；`zuRcTipPlace` 全程用 `offsetWidth`（tooltip:980），无 450 字面量；390px 视口时 `max-width`=374、`x` 钳 8、右侧仍余 8px；style 元素注入在 tip 内部（body 内、晚于 head 的 `.tip` 基类），`padding:0`/`width:450px` 级联覆盖成立；内部布局无内容宽 450 依赖（`minmax(0,1fr)`、`max-width:100%`、479px 媒体查询切换）。
- **规格一致性**：§B.7「顶部组件的宽度判定」五条逐条与代码核对一致（自扣公式与钳位、形态序列与 `availNarrow`、迟滞按形态依据宽、250ms 节流与整体重建、tip 外宽 450 含边框）。
- **测试运行安全**：全部 12 次测试命令经看门狗（`--timeout 240 --guard`），无 exit 3，无失控用例；变异后快照与原件 `diff -q` 干净。
