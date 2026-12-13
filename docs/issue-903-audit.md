# Issue #903 源码审计：插件药丸并入 ZCode 原生 Composer 工具栏

- Issue：<https://github.com/ByteRax/zcode-token-usage-statusbar/issues/903>（诉求：药丸与 ZCode 原生药丸肩并肩，避免输入框上下两行碎片化）
- 审计基线：插件 `fork/main` 7d4b0103；ZCode 源码 `/Users/hmey/Workspace/AI/ZCode`；本机客户端 ZCode 4.2.0（Electron 44.7.0，CDP 9229）
- 说明：下列 `file:line` 来自分头只读审计，已抽查的条目在「待复核」列标注；实施阶段改到哪段，改前再亲自读原文。

## 1. 结论

1. **官方 `composer.status` 不能承载本插件药丸**（方案 A 不可行），只能走方案 B（注入 DOM 并入原生工具栏 flex 流）。依据见 §4。
2. **插件已经有一半能力**：`src/overlay/11-instance-toolbar-chips.js` 已把 Git、额度、重置卡、行情、增强按钮、精简模式速率/系统 chip 注入原生工具栏。「独立占一行」的只有 `default`（卡片内下方一行）与 `pill`（`body` 悬浮 + 给输入卡加 `margin-bottom` 顶出空带）两种样式的状态条 `#zusage-bar`。
3. 因此 #903 的本质是：**让 `.zu-main` 里的统计格（速度/本轮/会话/今日/项目/工具/子代理/系统）也能以 chip 形式进入工具栏**，并加上弱分界线、优先级折叠与新设置项；而不是从零重做挂载。
4. issue 描述的目标顺序 `[模型][Think][Mode]` 与真实 DOM 不符：Think 已合并进模型按钮，Mode 在左侧。真实顺序见 §3。

## 2. 插件侧现状

| 项 | 位置 | 要点 |
|---|---|---|
| 状态条根 | `src/overlay/06-instance-dom-and-styles.js:2421-2453` | `div.zusage-root`，内含 `.zu-main`、`.zu-more`、`.zu-gear`、`<style>` |
| 统计格 | `07-instance-render-and-tips.js:3643-4098` | `it()` 构建，key 为 `speed/turn/win/today/proj/tools/sub/sysmon`（`00-boot-state-i18n.js:246`） |
| 样式切换 | `12-instance-mount-and-boot.js:303-376` `applyBarTheme` | `default`/`pill`/`compact` |
| default 挂载 | `12:28-48` `mountInCard` | `insertBefore(bar, row.nextSibling)`，卡片 `flex-col gap-3` → 自占一行 |
| pill 挂载 | `12:49-56` `mountBelowCard`；`10-instance-subpanel-and-composer.js:713-785` `adjustPillBottom/ensureCardPad`；`12:1411-1450` `track` | `position:fixed` + rAF 逐帧定位 + 给输入卡写 `marginBottom` + 裁剪时间线 `clip-path` |
| compact | `12:302,320-334`；`11:638-735` `syncTpsChip`、`11:2914-2986` `syncSysmonChip` | 条面隐藏，速率/系统 chip 进工具行（已是目标形态的雏形） |
| 工具栏锚点 | `11:2345-2386` `gitMount`；`11:9,14` `ZU_CTX_TRIGGER`；`11:206` | 已使用 `[data-composer-leading-content]`、`[data-testid="v4-composer-cua-entry"]`、`chat-context-usage-trigger`、`chat-model-select-trigger` |
| Composer 查找 | `05-status-rotator-runtime.js:2298-2460` `coordinator`；`10:613-624` `findComposer`；`10:834-843` `composerCardOf` | 600ms 扫描，`v4-composer-input` 为原生标记 |
| 设置页排除 | `05:2295-2297` `inSettingsView`；`12:78 TRACK_GUARD_SEL`；`12:1302,1306` | CV-79 要求三层并集 `settings-page` + `data-settings-content-frame` + `data-settings-panel-frame` |
| 观察器/监听 | `12:93-103 trackRo`、`11:993 quotaRowObs`、`06:3807 themeObserver`、`12:1570 hcObserver`（仅 body 直属子节点）、`12:1592-1689 dispose()` | 清理路径完整；CV-03/04 限制 scroll/resize 监听只减不增 |
| 主题 | `00-ui-a-tokens-and-icons.js:10-45,151-199`；`06:2257-2295`；`12:124-148` | `--zu-ui-c-*` → 宿主 `--color-*`；`themeObserver` 读 `html.dark` |
| 窄窗口 | `12:890-1194`；`00:251-300` | 三档 shrink + 按优先级折入 `···` + 横滚渐隐；pill 只做速度格降档 |
| 会话切换 | `08:1381-1428 selectView`；`08:733 bridgeTick/bridgeDetach`；`08:1984 zuHudSessionSwitched`；`10:289 subPopFollowPush` | 已有统一清理 |
| 配置 | `localStorage` 键 `zusage3.theme/barJust/show/barOrder/barPriority/density`（`00:243-254,875-884`）；归一函数 `zuBarOrderNormalize/zuBarPriorityNormalize`（`00:262-278`） | 纯渲染端偏好，**不进主进程 config.json**；新增键须与旧键并存、缺省取默认 |
| 测试 | `tests/helpers/overlay-extract.cjs`、`tests/helpers/mini-dom.cjs`、`tests/helpers/pill-theme-fixture.cjs`；`scripts/ui_visual_accept.cjs`；`docs/tour/shoot.py` | VM 切片 + 无头 Chrome 几何 + 真机 9229 几何套件 |

## 3. ZCode 侧真实 DOM（源码 + 本机 CDP 实测一致）

```
[data-testid="v4-composer"]
└ .chat-composer-input-surface > form
  └ [data-composer-layout="stacked|inline"]          ← 输入卡，flex-col gap-3
    ├ [data-testid="v4-composer-input"]              ← Lexical 输入
    └ div.group/toolbar                              ← useComposerToolbarFit 的 root
      ├ [data-composer-leading-actions] > [data-composer-leading-content]
      │    + 菜单(chat-attachment-button) → Mode(chat-mode-select-trigger, prio 1)
      │    → [Plan 标记] → [Hook/MCP 待审] → CUA(v4-composer-cua-entry, prio 0) → [后台任务]
      │    （插件 .zu-git 已挂在此区 CUA 之后）
      └ [data-composer-trailing-actions]
           └ div.flex.min-w-0
              ├ span.flex.min-w-0.shrink.overflow-hidden.empty:hidden
              │    [ComposerStatusSlot] → v4-model-config(hidden) → ChatContextUsage
              │    (span.inline-flex.shrink-0 > button chat-context-usage-trigger)
              │    → ModelConfigSelect(chat-model-select-trigger, combined, prio 3)
              └ 语音按钮 → 停止(v4-stop)/发送(v4-composer-send)
```

本机实测右区顺序为：行情 chip → 重置卡 → 额度 → **原生上下文环** → 增强按钮 → **模型**（均为 28px 高）。

关键事实：
- Think 已并入模型按钮（`data-composer-combined-model`）；`chat-thought-level-select-trigger` 仅在高速卡锁模时出现。
- `useComposerToolbarFit`（`prompt-editor/useComposerToolbarFit.ts`）：`ResizeObserver` 观察 root/leading/leading-content/trailing；`MutationObserver` 观察 root 的 `childList+subtree+characterData`；溢出时按 `extension → 0 → 1 → 2 → 3 → 模型图标` 折叠，用 `root.cloneNode(true)` 离屏探针测量，按 `[data-composer-collapse-priority]` 的**下标**回写 `data-composer-compact`。
- **对本方案的硬约束**：
  1. 往 toolbar 子树里高频改文本（速度数字）会触发该 hook 的探针克隆与强制回流 → 文本写入必须「值不变不写」并节流。
  2. 探针是深拷贝，会带上插件注入节点 → 插件所有查询须排除 `[inert],[aria-hidden="true"]` 内节点，且插件 chip 的 `data-composer-collapse-priority` 会参与下标对齐，克隆与真实节点数量必须一致。
  3. 给插件 chip 打 `data-composer-collapse-priority="extension"` 可借用宿主的最先折叠机制，并用 `[data-composer-compact="true"]` 隐藏文字。
  4. 不得 `append` 到 `[data-composer-layout]` 末尾制造与探针同级的节点（探针临时 append 在那里）。
- 重建：`ConversationComposer`/`div.group/toolbar` 跨会话**不**重建（固定 key）；但 `ModelConfigSelect` 以 `[workspace, sessionId, sessionConfigPending]` 为 key，会话切换/首发/水合完成时**模型按钮 DOM 会被销毁重建**；`ChatContextUsage` 在无用量且非套餐模型时不渲染、高速卡锁模时卸载。以这两个为唯一锚点会失效。切到 Automations/插件商店、只读翻转、分屏增删会整个卸载 Composer。设置页打开时主工作区仍挂载，带 `[data-root-workspace-surface="inert"][inert][aria-hidden="true"]`。
- 区分主会话 Composer：必须 `composer.closest('[inert],[aria-hidden="true"],[data-state="inactive"],.hidden,.invisible')` 为空；设置/自动化表单里也渲染同名 `chat-model-select-trigger`，**不能裸查**，必须限定在 `[data-testid="v4-composer"]` 内；侧栏辅助对话在 `[data-workspace-side-frame="true"]` 内；分屏取 `[data-testid^="v4-pane-shell-"][data-focused="true"]`。

## 4. `composer.status` 可行性（方案 A）

源码：`packages/shared/src/extension-host/slots.ts:44-109`、`manifestSlots.ts:110-118`、`packages/ui/src/extension-slots/components/ComposerStatusSlot.tsx:15-61`、`DESIGN.md:556-571`、`docs/plugins/extension-host.md:255-266`。

| 需求 | 官方能力 |
|---|---|
| 多枚药丸 | ✗ 每插件 `maxItemsPerPlugin: 1`，第 2 项被丢弃 |
| 自定义样式/分界线/语义色 | ✗ 壳层独占样式，单色 `text-foreground-subtle` |
| 富 tooltip | ✗ 纯文本 ≤200 字符 |
| 文本 | ✗ ≤40 字符，只有 text 非空才显示 |
| 点击浮层 | ✗ 仅 `command`，只能 `ctx.views.open` 开侧栏视图 |
| 折叠 | 优先级 `extension`，最先收为 28px 图标 |
| 流式速率 | 宿主数据泵 500ms 节流、仅 `main_turn`、字符估算 |

本机插件 `plugin.json` 已声明一个 `composer.status`（`market-chip`），但 `extension-market.cjs:4` 注明「芯片不走 composer.status 插槽，浮层自绘」，原生节点不存在。结论：**官方插槽只适合「单个纯文本入口」**，不能替代本需求；后续可只把 1 枚「汇总入口」迁到官方槽作降级通道（见交付说明）。

## 5. 目标挂载位置与选择器稳定性

目标：把状态条各格以 `data-raxbox-composer-status` 容器的形式放进**右侧尾随区**，位于原生上下文环**左侧**（与现有额度/重置卡/行情同一父级），并在其右侧放一条弱分界线；不使用 absolute/fixed/transform。

| 选择器 | 来源 | 稳定性 | 用法 |
|---|---|---|---|
| `[data-testid="v4-composer"]` | `ConversationComposer.tsx:2896` | 高（testid） | Composer 根，所有查询的作用域 |
| `[data-composer-layout]` | `ChatPromptEditor.tsx:418` | 高 | 输入卡 |
| `[data-composer-trailing-actions]` / `[data-composer-leading-content]` | `ChatPromptEditor.tsx:458-468` | 高（供宿主 hook 使用） | 首选挂载父级 |
| `[data-testid="chat-context-usage-trigger"]` | `test-ids.ts:573` | 中（可能不渲染） | 锚点之一，缺席要回退 |
| `[data-chat-toolbar-popover-trigger="true"]` | contextUsage/ModelConfigSelect 同带 | 中（多个元素共用，不唯一） | 不单独作锚点 |
| `[data-testid="chat-model-select-trigger"]` | `ModelConfigSelect.tsx` | 中（会话切换重建；设置页同名） | 回退锚点，限定在 composer 内 |
| `[data-testid="v4-composer-input"]` | Lexical | 高 | 仅用于定位 composer，**不能**作为工具栏插入锚点（输入框内部） |
| `[data-composer-collapse-priority]` | `useComposerToolbarFit.ts` | 高（hook 契约） | 借用折叠 |
| 已失效 | `agent-input-box`、`composer-status-row`、`chat-input`、`chat-send-button`/`chat-stop-button`（V4 为 `v4-composer-send`/`v4-stop`）、`composer-provider-prefix`、`chat-queue-panel`、queue 在 composer 内（实为同级兄弟） | — | 不得使用 |

锚点优先级：① 尾随区内 `chat-context-usage-trigger` 所在 `span.inline-flex.shrink-0` 之前 → ② 尾随区内模型按钮之前 → ③ 尾随区首个子节点之前。三者均要求在同一 `[data-composer-trailing-actions]` 内且不在 inert/隐藏祖先。找不到即不挂、限频日志、下一次变更重试，不回退到 fixed 定位。

## 6. 兼容方案（要点）

- 新增 `src/overlay/NN-composer-status-*.js` 分片（`build_overlay.py` 要求 `[0-9]{2}-*.js` 命名、无子目录、顶层零副作用）。原建议的 `src/overlay/composer-status/*.js` 子目录**不能被拼接脚本识别**，需按分片命名并放在 `11-`（工具栏 chip 层）之后、`12-` 之前，CSS 随 `06` 的 Token 样式表机制注入。
- 容器：`div[data-raxbox-composer-status]` > `div[data-raxbox-pill-group]` + `span[data-raxbox-composer-divider][aria-hidden]`；每个 composer 至多一个；幂等；`min-width:0`；作为尾随区 flex 子节点。
- 药丸元数据：沿用 `ZU_BAR_KEYS` 与 `ZU_BAR_PRIORITY_DEFAULT`，新增 `iconOnlyWhenNarrow`；折叠靠 `data-composer-collapse-priority="extension"` + 容器 `@container`/`ResizeObserver`，不复制 breakpoint。
- 不改写宿主 hook 的原生元素；文本写入前比较。
- 新设置：`zusage3.composerLayout`（auto/native/standalone/off）、`zusage3.composerDivider`、`zusage3.composerPillMode`；缺省 → 现行行为不变（首次升级药丸不消失）；读取失败走默认；迁移幂等且不删旧键。

## 7. 风险清单

| 风险 | 影响 | 缓解 |
|---|---|---|
| 宿主 `useComposerToolbarFit` 探针克隆含插件节点、MutationObserver 观察 characterData | 高频速度文本触发强制回流/抖动 | 值不变不写、节流到 ≥250ms；插件节点数量在克隆内外一致 |
| `ModelConfigSelect` 会话切换重建 | 锚点丢失 | 以尾随区为父、模型/上下文为可选邻接锚；重建后下一次对账补挂 |
| 尾随区 `shrink-0`，插件宽度挤压原生控件 | 提前触发原生折叠、模型被压成图标 | 插件容器 `flex:0 1 auto; min-width:0`，并在宽度不足时先折自己 |
| 内置 tooltip 被 `overflow-hidden` 的 span 裁剪 | tooltip 不可见 | tooltip 仍用现有挂 `body` 的浮层（已是这样） |
| `hcObserver` 只看 body 直属子节点，深层变化需另驱动 | 对账延迟 | 沿用 `heavy()` 600ms 对账 + `track` 帧 |
| 设置页/辅助窗/隐藏副本误挂载 | 污染错误输入框 | §3 的守卫；复用 `inSettingsView`（保持 CV-79 三层） |
| pill 现有 `fixed`+`marginBottom` 逻辑与新布局并存 | 双份 UI | 默认模式下旧 pill 路径整体绕开；保留 `standalone` 模式即旧行为 |
| overlay 版本台账/CV 门禁 | CI 红 | 同步 `sync_plugin.py`、升 VERSION 台账、跑 `--quick` |
| 真机验证不得重启宿主/操作运行窗口 | 视觉验证受限 | 仅用 CDP 只读取证 + 独立 Electron 测试实例（19250）；未验证项如实标记 |

## 8. 验证方法

1. 单测：VM 切片 + `mini-dom`（锚点选择、幂等、重建、设置页排除、优先级折叠、分界线、迁移），`node --test`。
2. 无头 Chrome 几何（复用 `pill-theme-fixture`）：同一行、高度 28px、无 absolute/fixed、窄宽折叠。
3. `python3 -B scripts/check_all.py --quick`（再 `--dev`）。
4. 真机：`scripts/deploy_hot.py --dry-run` → 部署 → `window.__zusageGen` 递增 → CDP 只读几何；尺寸/主题/状态矩阵能覆盖的做，无法在不操作用户窗口下做的（改窗口尺寸、切主题）改在测试实例 19250 上做并说明。

## 9. 实施前复核增补（2026-12-13 第二段会话亲读定案）

以下条目为本会话按根约束「即将修改的确切代码必须亲读」逐段核过的修正与定案，与上文冲突处以本节为准。

### 9.1 ZCode 侧修正

- **`[data-composer-trailing-actions]` 是 `ml-auto flex shrink-0`**（`ChatPromptEditor.tsx:468-470`）：拖尾区自身永不收缩。容器树实测为 `toolbar > [leading-actions(flex-1 min-w-0) > leading-content(shrink-0)] + [trailing(shrink-0 ml-auto) > cancel + betweenCancelAndSubmitAction(div.flex.min-w-0) + submit]`。现有行情/重置卡/额度 chip 与原生上下文环/模型选择器同居 `betweenCancelAndSubmitAction`（下称 plugRow）。
- **纯 flex 无法让插件先收缩**：trailing `shrink-0` → 挤压时 flex 只压 leading-actions；`useComposerToolbarFit`（亲读全文）在 root 溢出时按 `extension→0→1→2→3→模型图标` 折叠的**全是原生控件**（插件节点不打 `data-composer-collapse-priority` 就不在枚举里）。放任不管的结果正是 issue 里「挤压输入框」。⇒ 插件容器必须**自测宽帽**：JS 量 `room = rootW − leading-contentW −(trailingW − 自身W)− gap − safe`，写 `csBox.style.maxWidth`；条内既有窄宽三档＋折叠机制对被帽后的 `main.clientWidth` 自动逐级收缩（先降档→折低优先→「···」→横滚渐隐），room 低于最小足迹（···+⚙+内距 ≈96px）整组 `display:none`。这就是目标折叠阶梯 1→4 的落地，全部复用条内既有机制，零复制 breakpoint。
- **探针无异步窗口**：`useComposerToolbarFit.update()` 里 `root.cloneNode(true)` → 测量 → `probe.remove()` 全在同一同步调用栈内，外部代码永远见不到探针存活态；探针带 `aria-hidden`+`inert`，`zuCsHidden` 排除属双保险。
- **root 的 MutationObserver 观察 `characterData`**（`useComposerToolbarFit.ts:124`）：插件条并入 root 后，条内每次文字写入都会触发宿主 `toolbarOverflow` 的强制布局读。硬纪律=值不变不写（既有 `zuHtmlSync`/签名比较链已满足，不新增高频写入点）。
- **不给插件节点打 `data-composer-collapse-priority`**：宿主按 `querySelectorAll` 下标对齐 live/measured 两份列表，克隆与真实节点对该属性的存在性一致，不参与枚举即零风险；插件收缩完全走自帽。
- **锚点定位修正（实施后终版）**：容器固定插成 `[data-composer-trailing-actions]` 的**直接子节点**、位于原生簇之前。真机 chain 取证（2026-12-13）证实上下文环外有多层包裹 span，按「`ctx.parentElement`」猜测层数会插进收缩包裹层内部，导致宽帽 root 选错、极窄隐藏后 room 恒负无法恢复；终版从命中节点沿祖先升到 trailing 直接子层再插，不猜层数。宽帽公式里 `trailW` 必须量 trailing 本体（`csRow` 即 trailing），误量工具栏宽会让 room=boxW−常数、同样死锁 off。

### 9.2 插件侧定案

- **整条 bar 作为 pill-group 迁入**（而非镜像渲染 chip）：条自带 `<style>`（挂 bar 内部，`06:44-46` 注释明确「挂 head 会被 React 清理」）、折叠/窄宽/tooltip/点击全链按 bar 自身结构运转，随迁零重建。`morePanel`/`probeHost` 本就挂 body 不随迁。
- **结构**：`div[data-raxbox-composer-status]`（flex:0 99 auto; min-width:0; max-width:100%）> `div[data-raxbox-pill-group]`（overflow:hidden）> **bar 本体**（加 `zu-cs` 类）＋ `span[data-raxbox-composer-divider][aria-hidden]`（组右缘）。格上加 `data-raxbox-pill`。
- **布局模式与主题的关系**：`csLayout` 仅作用于 `state.theme==="default"`（药丸/精简档行为不变）；`off`=条整体隐藏（同 compact 的 display:none 路径），工具行既有 chip（Git/额度/行情等各自开关）不受影响。`auto` 与 `native` 行为一致（锚点缺失一律回退 in-card 独立行，native 仅语义上「强制尝试」）。
- **显示模式**（`csPillMode`）：`auto`=既有自适应；`full`=钳 `shrink=0`（完整图文，帽兜底横滚）；`icon`=加 `zu-cs-icon` 类 CSS 藏 `.v`/`.dim`/`.zu-secondary`（格=图标+值结构已在 `07:3647-3650` 亲核）。
- **⚙ 面板**：显示分区「状态条样式」之后加「输入框药丸布局」块（三个 radiogroup，复用 `.zu-theme-title/.zu-theme-options` 骨架）；接线走 `09:4379` 同一 change 委托链（`zu-cs-choice` → persist + `applyBarTheme()`）；回填三处（buildPanel 06:3162、syncPanel 09:3348 同款）。
- **配置键**：`zusage3.csLayout/csDivider/csPillMode`（默认 auto/auto/auto，读取失败回默认，旧键零触碰）。
- **track 集成点**（`12-`）：`cardMode` 同款信号驱动（几何段门用 `cardMode||csMode` 合流）；`if (!cardMode)` 的 fixed 定位块加 `!csMode`；`trackObserveGeo` cs 态改观察 bar 自身（被帽/松帽即尺寸信号）；`FATAL.mount.mode` 增 `"composer"`；dispose 摘 csBox。
- **分片归属**：纯函数留 `00-ui-d-`（顶层零副作用，函数声明提升跨分片可见）；实例侧 `csMount*` 一族进 `12-` 闭包；CSS 进 `06-` 样式表；面板进 `06-` buildPanel；接线进 `09-`。

## 10. 用户方向修正后的终版定案（2026-12-13 深夜）

用户提供宿主真实 DOM 后方向修正：issue 的「肩并肩」指宿主**原生状态胶囊行**——`[data-testid="composer-status-row"]`（外层 `@container min-w-0 max-w-full px-3`，行 `flex justify-center gap-2 pb-4 empty:hidden`，内是 `button[data-status-capsule=todo|git|…]` 胶囊：`h-8 rounded-full border-[0.5px] border-input-border bg-input backdrop-blur-md shadow-(--shadow-composer-soft)`，结构=图标+`data-capsule-label`+`data-status-capsule-secondary`）。

- **终版形态**：`csLayout=auto`（默认）＝整条 bar 以 `.zu-caps` 胶囊皮并入原生行——每格独立胶囊（32px、rounded-full、bg-input、引用 `--shadow-composer-soft` 令牌）、插件簇在左、分界线隔开系统胶囊；行是可收缩 flex 容器，插件组 `min-width:0` 自然让位（自动避让），**无需自测宽帽**（§9.1 的宽帽只保留给 native=工具行档）。`native`＝§9 的工具行并入（保留为可选档）；standalone/off 不变。
- **关键事实**：① 行在 `chat-composer-region`（输入 surface 的**兄弟区**），cardCache（surface）里 query 永远 miss——搜索根必须取 `composer.closest('[data-testid="v4-composer"]')` 整根（真机实证踩坑）；② 本机 asar 含该串而源码 checkout 没有（客户端构建比源码新），渲染条件以活体为准：行常驻 DOM、`empty:hidden` 控制显隐、插件插入即显；③ 容器与组在行形态下 `display:contents`，bar 与分界线直接成为行 flex 子项；极窄隐藏规则需 `!important` 后置压过 contents。
- **活体验证**（gen=6）：插件 bar [764,1138,708,32] 与原生 todo/git 胶囊同排（sameRow=true）、pluginLeftOfNative=true、8 格全部胶囊化（radius 999px/bg rgb(43,43,43)/32px）、rowOverflow=false、分界线可见；截图与用户参考图对齐。
- **复刻页局限**：host.html 复刻 composer 无原生行、注入的假行会被该页 React 重渲清掉——行形态的尺寸/主题矩阵以真机活体为准（真实 React、真实行、真实宽度压力）。

## 11. 胶囊分界终版（2026-12-13 深夜，用户提供设计图后）

设计图定案两控件：**「ZCode 原生胶囊」锚行**（系统胶囊在排序里的插入点——上方格排它之前、下方格排之后，即「系统的胶囊就是胶囊分界」）与 **「✂ 胶囊分界」行**（可增删的弱分界线标记，≤4 条）。实现要点：

- **数据**：`zusage3.csNativeAfter`（`__start__|__end__|格键`，缺省 `__end__`＝插件全左的现状）与 `zusage3.csDivs`（格键数组，≤4）——**锚定到格键而非序号**，排序卡拖格时标记自动跟格；归一函数 `zuCsNativeAfterNormalize/zuCsDivsNormalize`、侧别纯函数 `zuCsSideOf`（00-ui-d）。
- **运行时**（行态）：bar/zu-main `display:contents` → 每格成为原生行 flex 子项，靠 **flex order** 穿插（锚上格 order:-1、下格 order:1，系统胶囊 order:0 天然居中为界）；格 `flex:0 0 auto` 保住「先折插件后动原生」梯子；✂ 分界线 `.zu-caps-div` 插锚格之后。行级折叠 `csFoldRow` 测**整行**溢出（bar 无盒量不到自身），低优先先折、富余 FOLD_HYS 回展；`syncBarOverflow` 行态整函数跳过（免得清折叠打架）。
- **排序卡**：伪行（虚线框）渲染在锚格之后；头部「✂ 胶囊分界」按钮添加。**坑**：✂ 按钮不得蹭 `zu-layout-reset` 类——reset 分支按类匹配会抢先 return；图标一律走 `zuIcon` 注册表（00-ui-a 新增 scissors/capsules/dividerLine，path 数据不占 06 的 svg 字面量棘轮，`--update-baseline` 只许收敛不许增长）。
- **morph 契约**：`zuDomMorph` 每次条面更新把属性对齐到新 HTML——格上的 `style.order` 会被甩掉；`zuBarKeepAttr` 增加 `"style"` 保留 + render 重建块同步 `csSyncWidth()` 补写。**旧课重证**：静默会话 `trackFrames=1`、`FATAL.instHB.t` 是启动时刻非心跳——都是正常态，别当死循环排查（本轮误诊 40 分钟的教训）。

## 12. 宠物舞台让位（2026-12-14，v780）

用户验收发现：胶囊行并入后占据输入卡上沿，宠物地板（可被拖拽持久化）若落在行带内，整只陷进胶囊群里（z-index 修的是遮挡关系，这里修的是**站位**）。参考效果＝宠物踩在胶囊顶。

- **机制**：`csMascotLift()`（12 域）动态量「演员脚底−行顶」差值，把 `.zu-mascot-stage` 的 `margin-bottom` 抬到行顶（margin 在 `bottom:100%` 锚上=向上抬）；`unliftedBottom = ar.bottom + cur` 按未抬升脚底收敛，防振荡。公式实测精确（脚底 1137/行顶 1138 → `margin:1px`；回落 1135 → `0px`）。
- **节拍双路**：05 物理环 `zuMascotPhysTick` 逐帧搭车钩子 `window.__zuCsMascotTick({dragging})`（30Hz→8Hz 节流，**不新增定时器**）＋ `csApplyRowLayout` 对账兜底（事件驱动，约 1s 一拍——只靠它会「先陷一两秒再弹起」，故加钩子）。
- **防御**：拖拽中豁免（`evt.dragging`，防拖靶漂移）；自由停放舞台（`position:fixed`）跳过；行高 0（隐藏/未布局）不抬；`csDetach`/dispose 还原 margin、摘钩子。
- **真机验证法**：CDP 只读轮询 ab（演员脚底）/rt（行顶）/margin 三元组；外置污染 margin=60px 会被对账收敛（证明写通路）；`Input.dispatchMouseEvent` 合成拖拽拉不动宠物（引擎拖拽未接合成事件）——不影响验收，钩子链的实时性已由 1px↔0px 联动证明。

## 13. review-fix-merge 审查修复批（2026-12-14，v781）

四路独立审查（正确性契约/CSS·DOM·morph/变异×16/文档）后修复：3 MAJOR——①行折叠「回展」是死代码（scrollWidth 恒 ≥ clientWidth 量不出富余，折叠集永久冻结）改试摊法：临时回展一格量真实 ov()，放不下收回；②compact→pill 显形恢复点无条件写 display:flex 盖掉行态 contents（同一次 applyBarTheme 里 csMount 先写 contents 被回写）——与 track 恢复点同款分流；③宽限回退 mountInCard 无 pill 守卫（药丸用户退成默认皮进卡）＋回退不摘行态遗留（✂ 线骑进悬浮条、合并 -8px 负 margin 拉扯邻格、胶囊皮混进悬浮态）——csLooseClean 收拢三处调用。MINOR：锚缺失 250ms 冷却（旧宿主无行时每帧全树查询热路径）；自愈重指过 zuCsHidden；合并跨锚侧别不拼（锚移到 speed 紧后时两半被系统胶囊隔开）；超限气泡行态量首个可见格（bar contents 化零矩形钉 (8,8)）；cs 七键跨窗存储同步（v352 排序键同款理由：防陈旧内存值定向写覆盖他窗新值）；dispose 钩子身份守卫（多实例不误摘）。变异 16 处 12 杀，4 幸存者（Math.max 夹取/+2 余量/>= 阈值/Math.floor）补杀伤钉＋小数 room 用例。文档：README 门控措辞「默认样式」→「药丸样式」并同步 zh-CN/en 两份；user-guide 分界控件改「常驻、仅行内显效」、合并速度去重述。**面板最终形态只保留布局两档＋合并速度，native/off/csDivider/csPillMode 退为内部兼容键（存储兼容保留、UI 不提供）。**

### §13.1 二/三轮审查与返工（v782/v783）

- **二轮抓到一轮修复无效**：试摊收回判定 `ov() > 1 - FOLD_HYS`（FOLD_HYS=24）即 `ov() > -23` 恒真——试摊每步被立即撤销，回展仍是死代码。返工＝与折叠外门同口径 `ov() > 1`（试摊本身即测量，天然带迟滞）。**教训：给「≥0 恒真的量」写迟滞带不可表示；修死代码要先证明新路径的每个判定都可达。**
- 二轮另修：冷却门上移罩住 csMount 本体（v781 只罩回退段，closest+全树查询才是热路径大头）；kind 翻转先 csLooseClean。变异复测 C1-C5＋D1 全杀。
- **三轮（无 BLOCKER/MAJOR）**：试摊同拍不抖（折叠 while 先跑完、方向互逆 LIFO、scrollWidth 同步回流）、冷却门与 v781 节奏完全等价、kind 翻转剥/穿衣同 turn 同步无撕裂。收尾修＝kind 去工具行分支 disconnect csRowMo（**既有缺口**：旧观察器 csMode 复活后借宿主行 childList 变异把工具行形态劫回原生行并被就位早退固化）。变异 D2（试摊外门）补钉。
- **验证环境事实**：部署后用户窗口持续 document.hidden（rAF 停摆＝挂载对账不跑、行不挂、bar 潜 BODY display:none）——既有静默语义（「trackFrames=1 是正常态」同款），非回归；可见路径等价性经三轮静态逐路径核实，行挂载活体取证以 v781（gen 41）为准。

### §13.2 四轮（CSS·DOM 路收口）与全家族归零（v784）

CSS·DOM 审查路（超时收口）抓到两类 **BLOCKER**：①裸引用打崩 VM 切片套件——`if (csMode) csSyncWidth()`（08/09/12 三处）、`zuCsBlockSync()`（09 两处＋06 buildPanel）、`zuIcon`（06 排序卡 8 处）、`.zu-cs-choice` 回填 `r.getAttribute`、以及 **00-boot 读侧归一化函数**（zuCsLayoutNormalize 等六函数在 settings/mobile 切片沙箱缺失→ReferenceError 中止整个读配置 try 块→cnNum 等后续读取全跳过）——全部 typeof 守卫（overlay-ui §1 纪律）。②`zuBarKeepAttr` 接线锁（dom-sync:290）未随 v779 新契约更新——改为「三标注恒保＋style 仅行态保」。

**药丸浮动态根修（pill 系 14 例浏览器夹具的共因）**：applyBarTheme 在 spawn 早拍执行时 composer/cardCache 尚未发现，挂载块因 `if (cardCache)` 整块跳过，但 723 行 `toggle("zu-pill", pill && !csNow)` 已把皮摘了，且 applyBarTheme 不自跑＝皮永丢、bindPillSurface 不跑＝垫高目标错（pad=barH 少 16px，dock 场景 gapAbove −8 实证）。根修＝**摘皮/绑 surface 时机改到真进/真离 cs 形态**：723 改 `pill && !csMode`（宽限期/宿主无行保皮，track 药丸支正常定位）、csMount 成功显式摘皮＋clearPillSurface、track 药丸支 `!pillSurface` 懒绑定（稳态零开销）。

**compact 隐藏态实修**：mountInCard/mountBelowCard 的 v779 `display=""` 无条件清显把 compact 的「none」清掉且 curDisplay 哨兵不动，后续隐藏写点判「已是 none」跳过（mobile-context `''!=='none'`）——收窄到只清 contents 残留并同步哨兵（对齐 main 语义）。

**token 棘轮**：三处 `--color-border-hover` 漏包装（注册形 `var(--zu-ui-c-border-hover,var(--color-border-hover,#ffffff26))`）＋color-mix 处 c-input 内层写法未用登记形——棘轮 9/9。变异钉增补（试摊外门/观察器摘除/contents 分流计数/csLooseClean 调用计数/冷却 250）。

**全家族对账**：`node --test tests/overlay-*.test.cjs`（201 文件 4548 例）＝4543 绿＋3 红，3 红与 main 基线逐名相同（pill review-safety 的 macOS 无头 Chrome 既有环境红，自 #880）——**与 main 零 delta**。教训：定向单测＋quick 预检覆盖不到「切片沙箱纪律」与「浏览器夹具形态矩阵」，跨分片改动必须跑全 overlay 家族对基线。
