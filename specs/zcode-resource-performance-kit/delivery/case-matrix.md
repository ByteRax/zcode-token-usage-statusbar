# 验收用例矩阵 · 索引与后续更新

依据 `specs/zcode-resource-performance-kit/plans/05-test-acceptance.md`「每个用例记录：ID、级别、证据、状态；无环境标 NOT_RUN，不伪造通过」。三份分表由只读核对产出（逐条读了用例体，没读的标了「仅标题」）：

| 分表 | 覆盖 | PASS | PARTIAL | 其它 |
|---|---|---|---|---|
| [case-matrix-D.md](case-matrix-D.md) | D01–D13 数据与协议 | 7 | 6 | — |
| [case-matrix-P.md](case-matrix-P.md) | P01–P17 观测、补丁与兼容 | 10 | 7 | — |
| [case-matrix-U.md](case-matrix-U.md) | U01–U09 UI；现有功能回归 12 项；安全与隐私 12 项 | U：0；回归 10；安全 10 | U：9；回归 2；安全 2 | — |

状态取值的口径：PASS = 通过条件里每个子项都有直接证据；PARTIAL = 部分子项有证据（缺口逐条列在表里）。三份表写于真机验收完成之前，**ZCode 级证据列为空**；真机结果与之后的补测见下文，分表原文没有回填。

夜里的更新：用户重启 ZCode 后又跑了两轮主窗口整套验收（`6389b4c2`、`53b4cb2b`），第六轮带出「关总开关后观测停不掉」；之后用户手点 Tooltip 又带出「页签点击没反应」。两条都已修，最终构建 `fa65f601`（见下表第 5、6 行与「夜里」两节）。

## 一、分表产出之后补上的测试（对应各表「测试缺口」）

| 分表里的缺口 | 现在 |
|---|---|
| D：rcDelta 双时钟差分门零单测（D02 / D09） | 已补：`tests/sysmon-client.test.cjs`「rcDelta 双时钟差分门」两块（正常差分、零窗、单调倒退、NaN、墙钟回拨 / 停走、睡眠唤醒、intervalMs 兜底），4 路变异全红 |
| D：`mkSample` 的 NaN 探针是恒真式 | 已改：`tests/sysmon-system.test.cjs` 改为递归 `Number.isFinite` 白名单，另补「NaN / Infinity 清洗为 null 不入帧」 |
| D：D12「单位一致才同轴」守卫无用例 | 已补：`tests/overlay-resmon-tooltip.test.cjs`「趋势同轴守卫」 |
| D：PSS 未实现（plans/02 列为候选路径） | 已在 `specs/resource-center-interfaces.md` 写明取舍：只提供工作集与 Windows 私有字节，PSS 不提供、字段缺席 |
| P：规格漂移（帧环上限 3600 vs 实现 7200） | 已改规格：`specs/perf-observe.md` 两处由 3600 改为 7200（30s × 240Hz；实现对、规格过时） |
| U：维护页版本徽标显示字面 `v?</span>`（真实缺陷） | 已修：`src/overlay/05-resmon-settings.js` 闭合标签移出转义实参；回归 `overlay-resmon-settings.test.cjs`「maintenance 版本徽标」 |
| U：SVG 图标几何零断言；明细排序、对比度实测无用例；`test_release_tool.py` 无增量、`THIRD_PARTY_NOTICES` 无显式断言 | 已补：`overlay-resmon-registry.test.cjs`「图标几何」（37 个图标统一 viewBox / stroke-width 1.7 / 无内联宽高 / 未知名兜底）；`overlay-resmon-tooltip.test.cjs`「明细排序」（进程表 CPU / 内存 / 类型三键 + 任务耗时表 P95 前 8）；对比度（顶栏 9 个深色色对 + 6 个浅色色对、Tooltip 5 个色对，WCAG ≥ 4.5:1，色值取自样式串）——顺带发现并修掉浅色下 `.zu-rc-dim` 只有 3.26:1；长值 nowrap / tabular-nums；英文快照（顶栏 + Tooltip）；浅色 × A / B 皮肤；U01 配对与单范围退化；U02 数量档 1 / 3 / 6。`test_release_tool.py` 新增「`THIRD_PARTY_NOTICES.md` 存在且不进发布包」。探针手动取消当时是实现未覆盖 → 已补实现（见下节「需求覆盖审计」）并有用例 |
| P：P06 观测侧 older 差分（resolve 无变化 / reject / 首次）无用例；P08 稳定组只断言字段存在 | 已补：P06（差分判定按「更小的行 id + 视口锚行在内容里下移」重写并锁定向上滚动 / 切会话 / 换元素 / 锚行挤出等场景；包装上报的时延 / 成败 / 前后行数 / 触发分类，含显式参数记 unknown；保留 this / Promise / 异常）；P08（稳定组 3 秒 / 30 秒边界翻转、hidden 样本 null、LoAF 不归 guest）；P13 quiet 单开 400；P15 外部入口零调用；P16 预设载荷键集合；P02 / P05 双 pane 双窗隔离；P11 退订后重订阅；P01 帧间隔四档。P12（搜索 / 导出 / 手动全载放行）经核实不适用：`zuPatchMakeLoadAllGuard` 只有分享场景的判别，契约注明入口标识在未验证宿主上不装（`tests/overlay-perf-patches.test.cjs` 文件尾与 `../evidence/tests/gap-patches/p2-gaps.md`） |
| 需求覆盖审计（`plans/01–03` 逐条对照实现，2026-11-29 下午） | 找出两处必需功能只做了一半，均已补：**探针手动取消**（`plans/03` §96「有超时/取消」——原先只有超时）：主进程 `resmon-probe-cancel` + 在途表 + 渲染端取消按钮 / 忙态；**顶部入口隐藏原因在设置可见**（`plans/01` §9）：`zuRcTopStatus()` 按当前配置现算 + 显示页状态行 + 周期同步原地刷新。审计还指出补页观测与规格有偏差，核对真机后整段重写（见下节）。审计报告原文：`../evidence/requirements-audit.md` |

## 二、真机验收（2026-11-29）

| 级别 | 结果 | 证据 |
|---|---|---|
| ZCode 主窗口（真实宿主 + 真实数据） | 15:03 那轮（`aa711d61`）PASS 43 / BLOCKED 2 / NOT_RUN 4 / MANUAL 2 / FAIL 0；夜里第六轮（`6389b4c2`）44 / 1 / 4 / 2 / 0；**第七轮（`53b4cb2b`）43 / 2 / 4 / 2 / 0** | `evidence/accept/20261129-150334/`、`20261129-201613/`、`20261129-210055/`，说明见 `evidence/accept/README.md` |
| 隔离第二实例（真实 Electron 主进程） | 8 个 `resmon-*` 动作全部应答、非法入参全部被拒；补丁安装链 7 项装上并干净卸下 | `evidence/accept-isolated/` |
| 用户主客户端完全重启后（2026-11-29 19:58，最终冷文件） | 零副作用 16 项全 PASS（守候进程自动跑）；`asarMarked:false` 说明缺陷 #1 的修复在真实主进程里成立；待重启标记自动销账。带写入组没有在用户的主客户端上跑 | `evidence/accept-main-process/` |
| 无头夹具（不是真机） | `aa711d61`：PASS 47 / BLOCKED 1 / NOT_RUN 3 / FAIL 0；`6389b4c2`、`53b4cb2b`、`fa65f601`（最终构建，带焦点模拟、页签真实点击）各为 46 / 1 / 4 / 0 | `evidence/accept-fixture-run/`、`accept-fixture-run-6389b4c2/`、`accept-fixture-run-53b4cb2b/`、`accept-fixture-run-fa65f601/` |

### 真机才暴露、并已修掉的产品缺陷

| 缺陷 | 级别 | 修法 | 回归 |
|---|---|---|---|
| `resmon-lagfix-scan` 的 `asarMarked` 在真实 Electron 里恒为 null：Electron 的 `fs` 把 `*.asar` 当目录，`stat` 报目录、`open` 报 EISDIR。下游把「未知」按存在计入冲突门，冷文件上线后宿主补丁会永远「冲突暂停」 | 隔离实例 + stock electron 复现 | 扫描改经 `original-fs` 读归档本体 | `tests/inject-resmon.test.cjs`「EISDIR 时经 original-fs 读归档本体」 |
| `mask` / `cv` / `paneSwitch` / `paneHold` / `refocus` 五个非包装类补丁绕过宿主验证门，未登记宿主上直接生效（主窗口 S30 里 `mask` 读到 `applied`） | 主窗口 | 五个分支各加同一道门，未放行时按「关闭」分支撤干净 | `tests/overlay-perf-patches.test.cjs`「宿主验证门覆盖非包装类补丁」，五个分支逐个去门均红 |
| 顶栏可用宽度按整行算，没扣标题栏行首 232px 的左侧区域；窄窗下顶栏把会话标题挤成 0px（1024 / 800 / 360px 实测） | 主窗口 | 可用宽度从标题簇左缘起算 | `tests/overlay-resmon-topbar.test.cjs`「标题簇前有左侧区域」 |
| `resmon-lagfix-scan` 每 30 秒被请求一次、每次把 384MB 的 asar 从头读一遍（约 200ms 主进程时间） | 多窗口只读审计时发现 | 按归档身份（路径 + 大小 + mtime）缓存结论 | `tests/inject-resmon.test.cjs`「归档身份不变时复用上次结论」 |
| 「历史补页」把普通滚动记成补页：宿主时间线是视口虚拟列表（`@tanstack/react-virtual`），DOM 里的首行跟着视口走，不是已加载窗口的第一行——原先「首行 id 变化 / 变小」在每次滚动（或每次向上滚动）都会误记 | 补页观测审查提出疑问 → 真机只读核实：`scrollTop` 44511 时渲染出的首行在 34804px 处 | 差分改为「更小的行 id 进入渲染区 + 视口锚行在滚动内容里的绝对位置下移 ≥ 16px」才记，切会话 / 换时间线元素 / 行 id 非数字串时基线作废 | `tests/overlay-perf-observe.test.cjs`「补页差分」系列（模拟虚拟列表：补页、上下滚动、上方内容变高、底部追加、置顶补页、锚行挤出、切会话、换元素） |
| **关总开关后观测停不掉**：观测器与补丁的启停只随主进程的帧同步，关总开关即退订、此后没有帧，「停用」永远等不到触发 | 第六轮真机验收的 `S31` 读数（补丁关回去 600ms 后仍是 `unverified`）→ 无头夹具复现：关掉后跑到 5 秒后的下一帧才停 | 模块同步增加 600ms 对账拍触发点（签名不变即返回）；换代签名与外部检测拍只在总开关开时才算 / 才发 | `overlay-perf-patches.test.cjs`「对账拍」四例、`overlay-lifecycle.test.cjs`「perf-observe master off without a frame」；夹具修复前后对照与主窗口四轮零新帧定向实验（`evidence/master-off-experiment/`） |
| **Tooltip 页签点击没反应**：`zuRcTipRender()` 的焦点保护把用户自己触发的重建也拦住（鼠标点按钮会让按钮拿到焦点）；副作用是鼠标点过一次页签后后台刷新也停住 | 用户在主窗口上手点页签没反应，截图反馈。从 Tooltip 实现起就在；七轮验收切页签都走内部接口 | 用户动作一律重建并把焦点还给同一个控件；后台刷新只在焦点落在表单控件上时冻结 | `overlay-resmon-tooltip.test.cjs`（改 1 + 新增 3 例）、变异 6 路；验收脚本 `S17–S22` 改为真实点击、夹具带焦点模拟；夹具修复前后对照与主窗口真实点击探针（`evidence/tooltip-tabs/`） |
| 报告的「性能关联事件」段把所有性能事件渲染成「event：mt=…」：读的是 `kind` / `values`，真实事件是 `k` / `v`（测试夹具也用了理想形状，所以一直没暴露） | 补页观测审查建议 | 兼容真实事件形状；单调钟 / 匿名标识 / 证据质量 / ctx 不进报告 | `tests/overlay-resmon-report.test.cjs`（夹具改为真实事件形状） |

### 下午新增功能与修复的验证

| 项 | 级别 | 结果 |
|---|---|---|
| 最终构建 `6389b4c2` 的全量夹具验收（`scripts/resmon_fixture_accept.sh`） | 夹具（无头 Chrome，不是真机） | 两次都是 PASS 46 / BLOCKED 1 / NOT_RUN 4 / FAIL 0，控制台 0 错误；与 14:59 在 `aa711d61` 上的结果逐场景一致，唯一差异是 `S13-loading`（全量跑时模拟主进程的第一帧先到，「采集中」没被观察到而记 NOT_RUN；单独重跑 3 / 3 PASS）。`evidence/accept-fixture-run-6389b4c2/`（与 `-r2/`） |
| 探针手动取消、顶部入口状态行 | 夹具真实 DOM（`evidence/accept-fixture/newui/`） | 18 / 18 PASS：状态行八项（含窄窗、面板开着时原地刷新）、探针十项（忙态、禁用按钮点不动、重渲染保留、取消后不回写、探针自回 cancelled、正常结果带时刻、主进程超时、「没有在途探针」） |
| 主进程 `resmon-probe-cancel` 与最终冷文件 | 隔离第二实例（真实 Electron，`evidence/accept-isolated/actions-final*/`） | 零副作用 16 / 16、带写入 22 / 22 |
| 新浮层在主窗口热重载 | 主窗口（16:55 部署时用户在场，只读核对） | `__zusageGen` 11 → 12，顶栏样式含新构建标记，挂载时间 = 部署时刻，诊断无错误字段；报告「性能关联事件」段按真实事件形状渲染；新补页判据的输入在真实时间线上成立（数字行 id 升序、pane 带会话 id、视口锚行可取）。之后用户重启并授权，主窗口上跑了整套验收（见上表）。真实滚动 / 补页场景仍未验证 |

### 夜里：关总开关修复的验证（最终构建 `53b4cb2b`）

| 项 | 级别 | 结果 |
|---|---|---|
| 模块同步的对账拍触发点 | 单测 | `overlay-perf-patches.test.cjs` 新增 4 例、`overlay-lifecycle.test.cjs` 新增 1 例（整份产物）；5 路变异全杀，其中 1 路打在 `overlay.js` 产物上 |
| 夹具复现与修复前后对照 | 无头夹具（模拟主进程 5 秒一帧） | 修复前：关总开关后观测器跑到 5040ms 的下一帧才停；修复后：606ms 停，下一帧 5038ms 才来。`evidence/master-off-experiment/` |
| 整套验收里的 `S41` | 主窗口（第七轮） | 观测器 761ms 内停止（期间有两帧在途，单看分不清由谁停的）；配置逐字节恢复 |
| 定向实验 | 主窗口（用户空闲时） | 四轮里关掉之后一帧都没来，观测器 102～618ms 内停下，重开后 153～611ms 内恢复 |
| `S30` / `S31`（脚本改为轮询到稳定） | 主窗口（第七轮）与夹具 | 补丁开关关回去后 600ms 内稳定为 `off` |
| 全量回归（`53b4cb2b`） | 单测 | Node 3559：3552 过 / 2 个既有环境红 / 5 跳过；Python 1647 全过 |

### 夜里：Tooltip 页签修复的验证（最终构建 `fa65f601`）

| 项 | 级别 | 结果 |
|---|---|---|
| 页签真实点击、图钉 / 时段 / 下拉框的用户动作、焦点归位、下拉框上的后台刷新冻结 | 单测 | `overlay-resmon-tooltip.test.cjs` 改 1 例 + 新增 3 例，35 / 35；变异 6 路全杀（2 路等价已注明） |
| 复现与修复前后对照 | 无头夹具 + 焦点模拟 | 修复前：真实点击后页签不切、焦点留在浮层里；修复后：切过去。`evidence/tooltip-tabs/` |
| 整套验收的页签场景 | 无头夹具 + 焦点模拟 | 改过的脚本跑上一版构建：`S18–S22` 全 FAIL；跑最终构建：全 PASS |
| 全量验收 | 无头夹具 | 最终构建 PASS 46 / BLOCKED 1 / NOT_RUN 4 / FAIL 0，控制台 0 错误 |
| 全量回归 | 单测 | Node 3562：3555 过 / 2 个既有环境红 / 5 跳过；Python 1647 全过 |
| 热重载 | 主窗口 | 22:14 部署，代际 2 → 3，无错误字段 |
| 真实点击页签 | 主窗口 | 探针：真实点击「系统」→ 切到系统；探针前后四键逐字节一致 |
| U04（六 Tab、固定、键盘焦点、刷新保留） | 用例矩阵 | 「页签真实点击」这一子项此前没有直接证据（验收走接口），现已补 |

### 分表里「只能在真机验」的子项：现状

| 子项 | 分表 | 现状 |
|---|---|---|
| 真实停采 26s 的 stale 全链（S14） | D | 真机通过：重订后第一拍出现「数据过期」，样本年龄约 30 秒 |
| 主进程能力表驱动的 unavailable（S15） | D、U | 真机通过：能力表 30 项，降级文案如实（能力表随 V2 帧由热换的采样器下发，不依赖冷文件重启） |
| 13 个宿主补丁开启后的真实行为（P10 / P13） | P | 安装链在真实 Electron 上经开发旁路验过（装上 / 卸下 / 依赖如实）；**宿主验证登记没做**，用户真实环境里开启只会到 `unverified`；C / D 组性能 A/B 仍没测 |
| 真实标题栏像素几何 | U | 真机通过：1996 / 1024 / 800px 三档实测，左侧栏收起（15:03）与展开（夜里两轮）两种布局都覆盖（见 `evidence/accept/README.md`） |
| 360px 图标入口（designs/11） | U | **BLOCKED**：ZCode 4.0.0 标题栏行首左侧区域 232px + 原生按钮 160px 已超过 360px，物理不可达；fail-closed 隐藏另验通过 |
| 极窄 Tooltip（390px） | U | 真机四轮：14:59、20:16 通过，15:03、21:00 没有可用锚点（BLOCKED）——当时取决于旧位置 chip 渲染没渲染出来，不作稳定性声明；夹具多轮通过。2026-11-29 起没有「旧位置」：顶栏挂不上时以状态条「系统状态」格为锚点，该格没开则 BLOCKED |
| 多窗口订阅并集 | U | **BLOCKED**：宿主 4.0.0 上第二个主窗口不可达——全部创建入口（app-ready / activate / Dock / 深链 / second-instance）收敛到「有窗就复用」的 `ensurePrimaryWindow`，`open -n` 拿不到单实例锁即退出（只读分析 `host-multi-window-audit.md`，置信度约 85%）；只有单测证据。本仓库的逐窗订阅与并集链路无需改造 |
| 远端整窗不挂载（S40） | U | NOT_RUN：本机无远端分栏 |
| Escape 关闭 Tooltip / 菜单 | U | 真机有意不发 Escape（宿主把它当作停止当前运行）；夹具走真实按键通过 |
| 浅色主题 | U | 真机 MANUAL（宿主固定深色）；夹具通过 |
| 热更新后顶栏重建 | U | 真机通过：当天多次热重注入（最后一次 20:56），顶栏每次都重新挂载并出真实值；19:58 完全重启后首次加载也正常挂载 |
| 关总开关后停用观测（S41） | P、U | 真机通过（修复后）：第七轮 761ms 内停止；定向实验四轮零新帧、102～618ms 内停止。修复前在真机上停不掉（夹具复现） |
| DPI 100 / 125 / 150 / 200、1920 / 1440 / 1280、长标题、侧栏、分屏、全屏、宿主最小宽度 | U | 只测了 1996（原生）与模拟的 1024 / 800 / 390 / 360；其余未测 |
| 宿主 React 重挂后的回挂 | U | 未测 |
| 真实高刷（120 / 144 / 240Hz）、系统睡眠恢复、真实 IME、内置浏览器 guest 归因 | P | 未测（需要相应硬件或人工配合） |
| Windows 专属面、Linux 专属面、多 GPU / 无电池等硬件形态 | D | 未测（无对应实机） |
