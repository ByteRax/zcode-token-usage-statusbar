# 项目行「运行中」转圈（v578）

宿主项目侧栏的项目行（`data-testid="virtual-project-row"`）在**收起**且项目内任一会话正在生成时，在行内名称 span 之前注入一枚旋转圈，提示「这个项目里有会话在跑」。2026-12-03 用户规格（附截图：项目收起后专注其它项目，回头忘了哪个在跑）：

- **仅收起时显示**：展开时宿主已在运行中的会话行行首自带转圈，项目级圈只在「看不见会话行」时补位——与宿主 unread 蓝点（`virtual-project-unread`，`!isOpen && hasUnread`）完全同语义。
- **位置**：名称 span（`<span class="flex min-w-0 items-baseline gap-2">`）之前、图标槽之后（按钮的 `gap-2` 自动给出间距）。
- **形态**：动态圆圈（用户原话「动态圆圈表示 loading」），宿主「运行中」同语言。

纯渲染端：inject-main.cjs、快照协议、Python 零改动。

## 状态源（与宿主会话行转圈同源）

- 宿主会话行转圈的判定链是 `deriveTaskLeadingIndicator(task, taskActivity) === "loading"` ← 任务对象上的实时活动 sidecar `__zcodeSessionActivity.phase ∈ { running, prewarming }`（`packages/ui/src/v4/taskListRowActivity.ts`）。该 sidecar 由主进程 controller 帧流（`windowControllerTaskListRegistry.readActivities()`）烙上去，**跨窗口全局**：别的窗口在跑的会话，本窗侧栏数据同样带 phase——项目级圈天然反映全局。
- 项目行的 `tasks` 数组挂在行组件 props 上：行节点沿 React fiber 上溯（≤48 层，同 `05-project-open-folder.js`；真机 4.0.0 实测约 35 层）取 `memoizedProps`，要求 `Array.isArray(tasks) && project && typeof isOpen === "boolean"` 三者齐才认（防抓到别的祖先层恰好带数组的 props）。**收起态下该 props 仍可读**（2026-12-03 真机 CDP 实证：12 个项目行全部可读，收起行逐会话 phase 齐全）——数据一直在，只是 Radix `CollapsibleContent` 关闭时卸载了会话行 DOM。
- 判定：`!props.isOpen && tasks 中 phase ∈ { running, prewarming } 的会话数 > 0`。
- **不读本地 DB**：用量是请求完成才入库，表达不了「生成中」，DB 近似只能表达「刚跑完」。
- **不自建跨窗口聚合**（turn-stats 上报 → inject-main 汇总 → 行归属匹配）：要新 IPC 管道且行↔工作区只能按名称匹配（重名歧义），正确性与时延都不如直接读宿主自己的数据源。
- `hasBackgroundWork` 不点亮：与宿主会话行转圈同口径（宿主只认 phase）；后台工作另有 v512 任务侧栏「后台运行中」绿点管辖，两者语义不同。

## 注入规则

- 锚：行内 `[data-testid="virtual-project-toggle"]` 按钮里首个 `.truncate.text-ui-base`（项目名）的父元素（items-baseline 容器）；`wrap.parentNode === 按钮` 才认。注入 = `按钮.insertBefore(圈, wrap)`。
- 圈：`span.zu-proj-run`（12px 开口圆弧、`border-right-color: transparent`、1s 线性无限旋转、`pointer-events: none`），颜色 `var(--zu-ui-c-text-subtle, var(--color-foreground-subtle, #a1a1a1))`（`.zu-proj-run` 登记 `ZU_UI_ROOTS`，Token 缺席回退宿主变量再回退继承）；`prefers-reduced-motion: reduce` 时停转（同宿主 `motion-reduce:animate-none`）。
- 幂等：`data-zusage-proj-run="1"` 标记 + WeakMap（行 → 圈）归属；每拍位置对账（`parentNode` 不对或 `nextElementSibling !== 名称容器` 就重插，对抗 React 重渲染挪位）。
- 计数：多会话运行只显一枚圈；`title` 与 `aria-label` 带计数（中文「N 个会话运行中」/ 英文「N session(s) running」），变化才写。
- `role="img"` + aria-label（同 v512 标识的可达性形态）；无任何事件监听（无监听预算成本，无解绑需求）。
- 样式表 `style.zu-proj-run-style` 每 document 每代一份（节点记 `data-zusage-proj-run-gen`，新代启动换出旧代残留；dispose 只摘本代，同 v512 纪律）。

## 对账与生命周期

- **1500ms `setTimeout` 自续约对账拍**（结算即清句柄并 `unref`；`stale()` 换代即断链；`zuDocHidden()` 时只续约不干活，切回可见后最迟一个周期内自然对齐）。周期拍不可省：**收起行的 phase 变化不产生任何 DOM 变更**（React 输出等价、无 mutation 记录），纯 DOM 镜像（MutationObserver）抓不到「开始跑与跑完」——这是本需求的技术本质（收起 = 会话行 DOM 卸载）。1500ms 避开 v512 的 1200ms 与心跳慢档 1000ms（用例按毫秒值认领定时器）。
- **不登记 `onVisibilityResume`**：补拍登记表是四个模块级单槽的防惊群预算（`tests/overlay-visibility-throttle` 守护），本对账不需要即时补拍，同 v512 取舍。
- 不挂 MutationObserver：收起/展开的圈亮灭走对账拍（≤1.5s 延迟，可接受）；若实测体感迟钝再补侧栏观察器（已知取舍，见下）。
- 顶层零副作用（与 `05-task-background-running.js` 同纪律）：由 `spawnInstance` 末尾幂等启动（12 分片），切片沙箱求值到本段不产生定时器与 DOM；移动远控模式无宿主项目侧栏，`zuProjRunBoot` 启动即退。
- 归属与孤儿：圈按 WeakMap 记属行；不属于任何在册行的圈（行重挂载、被挪走、上一代残留）按孤儿摘除（集合是快照）。
- dispose（03 分片 `disposeOverlay` 链）：停拍 + 摘本代圈 + 摘本代样式表。圈是宿主 React DOM 内的手动节点，行卸载即随宿主销毁，无逐行摘除路径。

## 门控与 fail-closed

fiber 键缺席、`tasks` 非数组、`project`/`isOpen` 形态不符、名称锚找不到、行不存在——该行一律不注入，宿主改版退化成「功能消失」，不报错；异常计 `FATAL.projRunErr`。判定完全由运行时探测，无 HOST_TARGETS 指纹登记；显示偏好见下节两开关。

## 显示开关（2026-12-03 用户规格追加：两个开关都在 ⚙ 通用，缺省开启）

- **项目行运行转圈**（`zusage3.projRunSpin`，缺省 1）：关→`zuProjRunOn()` 判 0，对账按「不可亮」走既有孤儿清理摘除存量圈（不特判早退，翻转走同一条对账路径，同 v523 `taskBgBadge` 纪律）。
- **会话行运行转圈**（`zusage3.sessRunSpin`，缺省 1）：管的是**宿主原生**行首转圈（项目侧栏会话行 `li[data-testid^="task-item-"]` 与工作区任务侧栏行 `li[data-task-item-key]`，行首结构 `LI > DIV.relative > .animate-spin`，真机 4.1.2 取证）。宿主行为改不了，关=分片样式表追加抑制规则 `>div>.animate-spin{display:none!important}`（直系三层收紧作用域；`.zu-tbr` 徽标与错误/未读状态点无该类、不受波及）；开=规则不在。样式表按「代际 + 会话行开关」双签名重建，翻转下一拍（≤1.5s）生效。
- 存储/接线全链仿 `taskBgBadge`：`LS` 键、缺省 1、seed 只认显式 `"0"`、`persist()` 写回、⚙ 两处回填（06/09 各一）、09 变更委托分支。纯渲染端偏好，跨窗口不同步（与既有开关一致）。

## 已知边界与取舍

- **收起 → 亮圈最迟 1.5s**（纯轮询取舍，同 v512「后台工作结束时侧栏 DOM 可以完全不变」的周期拍理由）。
- 宿主侧栏会话列表若被截断（项目会话数超过渲染上限）且运行会话恰好排在截断线外则不亮；运行会话的 `updatedAt` 持续刷新会把它顶进列表头部（真机 15 任务含 3 运行全部在场），属理论边界。
- 远程项目行走 `RemoteProjectList` 不同组件（无 `virtual-project-row` testid），本分片不覆盖；本地项目为主场景，远程同型扩展后续再议。
- 同一项目多窗口各开各的会话：圈计的是该行 `tasks` 里全部 running 会话数，不区分窗口。
- 形态刻意沿用宿主「运行中」语言：v521 在任务行里避开同款旋转环（issue #578），是因为同槽同尺寸会被误读为「行本体在加载」；这里是用户明确要的 loading 语义（「项目里有会话在跑」），语言一致正是目的，且项目行本体没有加载态，无歧义槽位冲突。

## 验收场景

1. 项目展开、会话运行中：宿主会话行自带转圈，项目行**无**注入（展开不叠加）。
2. 收起该项目：≤1.5s 内名称 span 前出现旋转圈；再展开：圈摘除。
3. 运行结束（会话回 completedSuccess）：≤1.5s 内圈摘除；unread 蓝点行为不受扰动。
4. 多会话运行：单圈 + title 计数正确（1 与 ≥2 文案分支）。
5. prewarming 点亮；仅 `hasBackgroundWork` 不点亮。
6. 从未运行的项目行、未水合 phase（`(none)`）的行：零注入。
7. fiber 缺失 / tasks 非数组 / project 缺失 / isOpen 缺失 / 名称锚被宿主改版：该行不注入、不报错。
8. 手工塞入的孤儿标记：下一拍摘除；归属行的标记被 React 挪位：下一拍归位（不重复插）。
9. 热重载：旧代圈与样式表被清理，新代首拍重建；`disposeOverlay` 后无定时器残留。
10. 移动远控模式：不启动。
11. 对账拍开销与 v512 同量级（12 行 × ≤48 层 fiber 上溯，微秒级）；隐藏窗口零干活。

## 接线清单

- `src/overlay/05-project-running-spinner.js`（新增，唯一逻辑：项目行圈 + 会话行抑制规则）
- `src/overlay/12-instance-mount-and-boot.js`：spawnInstance 末尾 `zuProjRunBoot()`
- `src/overlay/03-deterministic-turns-and-verbs.js`：`disposeOverlay` 链 `zuProjRunDispose()`
- `src/overlay/00-ui-a-tokens-and-icons.js`：`ZU_UI_ROOTS` 登记 `.zu-proj-run`
- `src/overlay/00-boot-state-i18n.js`：`LS.projRunSpin/LS.sessRunSpin`、缺省 1、seed、`persist()` 写回
- `src/overlay/06-instance-dom-and-styles.js`：⚙ 通用两 `settingRow`、syncPanel 回填、VERSION 台账 `→ v578`
- `src/overlay/09-instance-settings-and-notes.js`：⚙ 回填与变更委托两分支
