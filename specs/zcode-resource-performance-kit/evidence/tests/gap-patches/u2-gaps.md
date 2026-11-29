# U 组弱断言补强 · 测试补丁说明

对应 `specs/zcode-resource-performance-kit/delivery/case-matrix-U.md` §5 缺口 4 / 5 / 6 / 7 / 8 / 10。
补丁：`/tmp/rc-patch-u2-gaps-tests.diff`（unified diff，`git apply` 可直接合入；已对**当前活动工作树**内容验证 apply 干净且结果与本目录完整文件逐字节一致）。
完整文件（按仓库原路径）：`/tmp/rc-patch-u2-gaps-tests/tests/overlay-resmon-topbar.test.cjs`、`/tmp/rc-patch-u2-gaps-tests/tests/overlay-resmon-tooltip.test.cjs`。

改动全部是既有两个测试文件的 **EOF 追加**（topbar +201 行 / tooltip +66 行），未新增文件、未改产品代码、未动活动工作树。基线注意：工作期间活动工作树被并行会话改过（`05-resmon-topbar.js` 的 `zuRcTopWhy/zuRcTopStatus` 语义与 topbar 测试同文件既有用例），本补丁已**重放到最新内容之上**再生成 diff；tooltip 侧无并行改动。

## 新增用例与所锁契约（8 例）

`tests/overlay-resmon-topbar.test.cjs`（6 例，段注释「用例矩阵 U 弱断言补强」）：

1. **U01 A/B 配对 system+plugin + 单范围退化（缺口 4）**：仅启用 `system+plugin`（enabledScopes 即配对，不借未启用范围）时——A 皮肤图例两行（系统/插件、插件行紫）、普通指标双值（插件无数据 `—`）、performance 帧（18ms，系统）/ 任务（2.1ms，插件）两类双值、标签用指标名「性能」、title 含两个范围全名；B 皮肤单行图例 `系统/插件` 与行内 `性能 18ms / 2.1ms`。只剩一个启用范围时——A/B 退化为单范围头（无对比图例、无下拉箭头）、全部指标单值、performance 标签走 head「帧 P95」且仍取 `frame.sample` 样本。
2. **U02 指标数量档 1/3/6（缺口 5）**：参数化启用 1/3/6 项——1 项默认宽度 full 无 +N；3 项在 avail 250 落 compact（full 315 放不下、compact 227 放得下）不折叠；6 项同宽度降 minimal 并逐项折叠（diskIo→gpu→network，低优先级先折、折叠集保持注册表序、+N 恰为 `+3` 且 aria「更多 3 个指标」）；同 6 项默认宽度 full 全展示无 +N。夹具注记：折叠判定必须计入 **+N 徽标 34px**（3 项 minimal 189px 单看放得下，带徽标 223px 才与真机折叠行为一致；608px 行宽下 6 项实际折到剩 2 项，选用 658px 行宽使三档密度各落一档）。
3. **U06 深浅色对比度（缺口 6，顶栏）**：色值正则**取自注入的样式串**（非硬编码），背景取 `--color-background` fallback `#171717`（与 plans/01 深色背景一致）；断言 `.zu-rc-green/yellow/red/blue/purple/dim`、`.zu-rc-lab`（tooltip-tag-foreground fallback #a0a0a0）、根前景（foreground fallback #e2e2e2）共 9 对深色色对 WCAG ≥ 4.5:1；`.zu-light` 五个状态色覆盖 × 规格浅色背景 `#fafafa` 共 5 对。色值一改即重算，压到 4.5 以下变红。
4. **U06 长单位与数字稳定占位（缺口 7）**：样式串断言 `.zu-rc-val,.zu-rc-sep{white-space:nowrap;}`、`.zu-rc-val{…font-variant-numeric:tabular-nums;}`、整条 `.zu-rc-monitor` nowrap + `overflow:hidden`；注入 `12345.6 MB/s` 落在 `.zu-rc-val` 元素（即上述规则的作用元素）；夹具宽度模型断言值段随文本长度变宽（30 + (12−7)×10 = 80px），驱动「写入后溢出复核降档」。
5. **U06 英文文案·顶栏（缺口 8）**：`lang=en` 快照——范围短名 `System`、指标 aria `View CPU details`、title `CPU · This machine: 23%`、+N aria `2 more metrics`、+N 菜单标题 `Collapsed · 2`、末行 `View all resources`、范围菜单标题 `Monitoring scope`、360px 图标入口 aria/title `Resources & performance`。
6. **U05 浅色 × A/B 皮肤（缺口 10）**：`documentElement` 去掉 `dark` 后 A、B 双皮肤各一轮——`.zu-light` 挂根、浅色状态色覆盖在场、皮肤类 `zu-rc-skin-A/B` 不随主题变化、双范围结构（A 图例两行 + 帧值合一；B 单行图例 + 行内双值）原样，且无 `.zu-rc-light` 死类。

`tests/overlay-resmon-tooltip.test.cjs`（2 例）：

7. **U06 深色对比度·Tooltip（缺口 6）**：浮层底色 fallback 取自 06 分片 `.tip` 基类（`--color-tooltip,#171717`，本分片不声明背景）——标题（tooltip-foreground fallback #fafafa）、kv 标签（#a6a6a6）、警示 info 字面 `#e5b94e` × info 卡 `--color-card,#222`、foot 报告按钮字面 `#82aaff` 共 5 对 ≥ 4.5:1。
8. **U06 英文文案·Tooltip（缺口 8）**：`state.lang='en'` 快照——壳 aria 与标题 `Resources & performance`（标题同时断言 `&amp;` 转义）、六 Tab `Overview/System/Electron/Plugin/Performance/Diagnostics`、设置/关闭/固定按钮、foot `Local · 5s / 60s`、报告入口 `Diagnostics report`、总览标题 `Local resources · 3 scope(s)`、性能区标题 `Performance · host window (not repeated per scope)`。

## 变异验证（快照内改源码 → 跑 → 还原 cmp 逐字节一致）

| # | 变异（文件：改动） | 结果 |
|---|---|---|
| 1 | `05-resmon-topbar.js`：`zuRcTopWindowSingle` `return n >= 2;` → `return true;`（帧合一恒真） | 红：U01 用例 + 既有「performance 帧值」用例（2 fail）；还原绿 |
| 2 | `05-resmon-topbar.js`：两处 `zuRcTopScopes.length > 1` → `>= 1`（单范围也当双范围） | 红：U01（图例复活/双值）、共 17 fail；还原绿 |
| 3 | `05-resmon-topbar.js`：`"+" + n` → `"+" + (n + 1)`（+N 计数偏一） | 红：U02 + 既有「自动折叠」（2 fail）；还原绿 |
| 4 | `05-resmon-topbar.js`：`.zu-rc-dim` `#8b8b8b` → `#6b6b6b`（对比度 5.26→3.36） | 红：仅 U06 对比度（对比度重算 < 4.5）；还原绿 |
| 5 | `05-resmon-topbar.js`：删 `.zu-rc-val` 规则中 `font-variant-numeric:tabular-nums;` | 红：仅 U06 长值；还原绿 |
| 6 | `05-resmon-topbar.js`：`L("查看", "View ")` → `"Peek "` | 红：仅 U06 英文·顶栏；还原绿 |
| 7 | `05-resmon-topbar.js`：`zuRcTopRoot.classList.toggle("zu-light", light)` 恒假 | 红：仅 U05；还原绿 |
| 8 | `05-resmon-tooltip.js`：foot 按钮规则 `color:#82aaff` → `#074a8f`（7.80→2.04） | 红：仅 U06 对比度·Tooltip；还原绿 |
| 9 | `05-resmon-tooltip.js`：标题 en 串 → `Resources and performance` | 红：仅 U06 英文·Tooltip；还原绿 |

说明：重放（rebase）后用 #1、#9 两路在最新源码上复跑确认仍红；#2–#8 首次验证所涉代码路径（render/write/CSS/L 串）与当前源码逐字节相同（并行改动仅限 `zuRcTopWhy/zuRcTopStatus` 与注释，`diff` 核对过），证据有效。

## 最终跑测结果（看门狗 `run.py --guard`，`--test-reporter=tap`，对最新活动内容重放后）

- `tests/overlay-resmon-topbar.test.cjs`：**# tests 52 # pass 52 # fail 0**（原 46 + 新 6）
- `tests/overlay-resmon-tooltip.test.cjs`：**# tests 32 # pass 32 # fail 0**（原 30 + 新 2）
- 两文件合跑：# tests 84 # pass 84 # fail 0 # skipped 0

## 无法静态判定 / 实现未覆盖（如实记录，未编造色值）

1. **浅色档背景**：分片 CSS 的 `--color-background` fallback 是深色 `#171717`，浅色模式实际背景由宿主主题供给——`.zu-light` 状态色对比度按 plans/01 §颜色与状态 规格浅色背景 `#fafafa` 计算，测试注释已标明来源；宿主若供给其它浅色背景则无法静态判定。
2. **`.zu-rc-dim`（#8b8b8b）无 `.zu-light` 覆盖**：按规格浅色背景 `#fafafa` 计算对比度 **3.26:1，低于 4.5**（深色档 5.26:1 达标）。属「浅色下弱化文本可能欠对比」的实现观察，未写断言（按任务约定只记录不改产品代码），建议真机浅色档复核。
3. **宿主变量真实值**：`--color-foreground` / `--color-tooltip-foreground` / `--color-tooltip-tag-foreground` / `--color-card` 等实际渲染值随宿主主题，本补丁只对 fallback 值断言（任务口径「宿主变量取 fallback 值」）；宿主改这些变量时对比度不可静态判定。
4. **设置分片（05-resmon-settings.js）状态色**（`#3fb950/#58a6ff/#d29922/#f85149`）坐在宿主设置面板背景（`zusage-panel`，宿主变量、分片内无背景字面值）上——前景/背景对无法从分片 CSS 静态确定，未断言。
5. **Tooltip Tab 未选中态**（tag-foreground fallback #a6a6a6）与选中态背景 `--color-surface-hover`（半透明 rgba）叠加后的有效色依赖合成结果，未做静态对比度断言。
6. **真实几何**：VM 桩量不出真实折行/列宽，「长值不换行」以样式串契约 + 夹具宽度模型表达（`rectW` 值段变宽 → 溢出复核降档有既有用例锁定），真机像素级行为需桌面 CDP 验收。
7. **缺口 6 建议中的「夹具截图」**（缺口 4/10 提到截图）属真机验收产物，单测环境不产出；本补丁以结构与值断言代替。
