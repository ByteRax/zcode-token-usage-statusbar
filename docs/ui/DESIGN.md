# ZCodeBox 设计系统：入口与维护指南

面向在本仓库改界面的维护者与 AI 助手。本文是**入口与操作指南**，不是第二份规范：契约只有一份，在 [specs/ui-design-system.md](../../specs/ui-design-system.md)；两者冲突时以规格与源码为准，并回头修本文。

## 1. 唯一事实源

| 事实 | 在哪里 |
|---|---|
| 设计系统的契约：宿主事实、Token 命名与语义、作用域与代际、层级阶梯、图标、跨端适配、静态棘轮、分期与债务 | [specs/ui-design-system.md](../../specs/ui-design-system.md) |
| Token / 图标 / 层级注册表与 Token 样式表生成 | `src/overlay/00-ui-a-tokens-and-icons.js` |
| 浮层公共原语（行式 tooltip 行、行式 CSS、额度分段） | `src/overlay/00-ui-b-primitives.js` |
| 格式化纯函数层 | `src/overlay/00-ui-c-formatters.js` |
| 静态棘轮（散落颜色 / 字号 / 字族 / 高层级 / 内联 SVG / 全局选择器）与基线 | `scripts/check_ui_consistency.py`、`scripts/ui_consistency_baseline.json` |
| Token 包装规则锁、原语与格式化黄金、跨端契约 | `tests/overlay-ui-*.test.cjs`、`tests/overlay-formatters-golden.test.cjs`、`tests/extension-ui-tokens.test.cjs`、`tests/wb-ui-tokens.test.cjs` |
| 每个 UI 条目的迁移状态与证据 | [MIGRATION-STATUS.md](MIGRATION-STATUS.md) |
| 开发预览（UI Lab）与视觉回归 | 本文 §5、§6；`scripts/ui_lab_build.py`、`scripts/ui_visual_accept.cjs` |

分片源码在 `src/overlay/`，产物是仓库根的 `overlay.js`；改界面一律改分片再跑 `python3 -B sync_plugin.py`，不要直接改产物。

## 2. 改界面之前的流程

1. 读规格的「目标与不变量」和要改组件自己的规格（尺寸、断点、迟滞、状态机以组件规格为准，设计系统只管公共语义）。
2. 查有没有现成的：Token（规格 §2）、图标（`ZU_ICONS`）、原语（规格 §11.1）、格式化函数（规格 §12）。有就复用，没有再新增，并在规格里登记。
3. 行为规则变了就先改规格，再改代码。
4. 写宿主颜色引用一律用包装形态 `var(--zu-ui-c-<T>,var(--color-<host>,原回退))`：不写裸 `var(--color-…)`，也不裸读 `var(--zu-ui-c-<T>)`。原因与实测见规格「目标与不变量」的透传约定。
5. 定向测试 → 全量 `python3 -B scripts/check_all.py`。规则锁会拦住未包装的可映射引用、双重包装、注册表外的新写法。
6. 静态棘轮 `python3 -B scripts/check_ui_consistency.py --check`：新违规为零才算过；确属业务色的按 checker 文档登记例外，不要扩大白名单。
7. 想跨端影响：桌面浮层改了，移动远控页复用同一份产物；扩展两页与 WorkBuddy 各自有别名 / 常量（规格 §6），它们的既有输出被黄金样本锁住，不要「顺手统一」。
8. 在 UI Lab 里过一遍深 / 浅主题、宽 / 窄、中文 / 英文与各状态（§5）。
9. 真实验收与证据：按 [.zcode/rules/tests.md](../../.zcode/rules/tests.md) 的实机验证方法；交付时逐项区分「测试通过」「夹具证据」「真机证据」。

## 3. 组件与模式在哪里看

- 浮层归属（文档级单例 / 实例级闭包 / 进程级单例 / 瞬态）与共享资源：规格 §11。新增浮层照它复用共享资源，不另起炉灶。
- 公共原语与「登记为事实原语」的组件：规格 §11.1、§11.2。
- 数字格式化的公共层与必须保留的各端差异：规格 §12。
- 逐个组件的迁移状态（已迁 / 延后 / 不需迁）与依据：[MIGRATION-STATUS.md](MIGRATION-STATUS.md)。
- 响应式与几何：各组件自己的规格（[速度格稳定占位](../../specs/speed-chip-stable-slot.md)、[额度 chip](../../specs/quota-chip-responsive.md)、[状态栏布局](../../specs/statusbar-layout.md)、[统计 tooltip](../../specs/stat-tooltip-responsive.md)、[速度 tooltip V3](../../specs/speed-tooltip-v3.md)、[资源中心](../../specs/resource-performance-center.md)、[系统状态](../../specs/statusbar-system-status.md)、[移动端统一浮层](../../specs/mobile-unified-overlay.md)）。

## 4. 颜色、图标、可访问性、性能的现行约定

- **三套颜色语义互相独立**：状态阈值色、速率十档色、模型 / 项目分类色是业务色，不并入语义 Token，不改阈值与类名。Token 只是宿主变量的透传层，取值逐处不变。
- **图标**：`zuIcon(name, size, cls)` 只接受 `ZU_ICONS` 登记名，缺失名回退 `dot`；图标按钮要有独立可访问名称。品牌 / 填充 / 动效图标是登记过的例外。
- **可访问性现状（如实）**：设置面板与子代理面板是非模态的，Tab 可以走出去，这是既有设计；`.zu-mp-ov` 遮罩里的 `.zu-mp-modal` 卡片声明了 `aria-modal="true"`，但遮罩还没有 Tab 焦点循环、关闭后也不把焦点还回触发处——这是已知缺口，记在 [MIGRATION-STATUS.md](MIGRATION-STATUS.md)，改它之前先在规格里定契约。
- **国际化**：桌面浮层用 `L(zh, en)`，语言存 `zusage3.lang`；不要手写第三份文案。
- **性能与层叠**：层级用七级 Token（规格 §4），现值以各组件已验收的契约为准；不新增常驻定时器 / scroll / resize / ResizeObserver；被 `updateLive`、`track` 或 store 通知调用的原语必须是纯字符串拼接。

## 5. UI Lab（开发预览）

打开 [ui-lab.html](ui-lab.html) 即可（直接双击用 `file://` 能开；要更接近真实可 `python3 -m http.server` 后访问）。页面分两块：

- **舞台**：QA 宿主复刻页（`tests/speed-tooltip-host/host.html`，按宿主源码复刻的 composer）加载仓库根的 `overlay.js` 后的真实渲染。数据是生成器用真实查询链路在**合成用量库**上取的帧，不是任何人的真实用量。
- **画廊**：把 `src/overlay/00-ui-*` 三个分片当普通脚本加载，逐项列出 Token、图标、原语、格式化函数的当前值。

控制项真实作用到被预览的组件：主题（四套）、语言、形态（默认 / 精简 / 药丸）、舞台宽度（360 / 680 / 800 / 1280 / 自定义）、字号、状态（加载中 / 正常 / 空 / 长值 / 查询失败）、浮层。页面顶部的「被加载的生产文件」指纹告诉你预览的是哪一版产物。

同源保证：`docs/ui/ui-lab.html` 由 `python3 -B scripts/ui_lab_build.py` 生成（手写源在 `docs/ui/src/`），`--check` 重新生成并与仓库里的逐字节比较，已接入 `check_all.py` 的一致性段——改了被 Lab 加载的任何文件而没重新生成，检查就红。页面里没有手抄的第二套实现。

局限：舞台用合成事件打开浮层，只供人眼预览；复刻页没有真实宿主的渲染桥，速度格与依赖它的速度 V3 卡在这里不渲染；资源中心顶栏需要真实采样帧。

## 6. 视觉回归

```bash
node scripts/ui_visual_accept.cjs --before <旧 overlay.js> --after <新 overlay.js> --out <目录>
node scripts/ui_visual_accept.cjs --before <overlay.js> --calibrate     # 同一版跑两遍，量本机噪声底
```

在无头 Chrome 里把同一页面前后两版各渲染一遍，按三层判定：行为断言（真实指针 / 键盘事件）→ 插件元素的计算样式与几何逐键相等 → 像素（相等 / 不超过阈值的抗锯齿噪声 / 不同；解不开图记「像素未验证」，不算通过）。输出 `summary.json`、`summary.md`、截图与差异图，以及复现参数。阈值写死在脚本里，不随失败放宽，也不保存或改写基线图。已知合法例外（轮播预览行的动态文本）与已知缺口（§4）在汇总里单列。

这是**夹具证据**：Electron 主进程动作、原生菜单、远端与多窗口不在覆盖面内，不能当真机证据；没有 Chrome 的环境它会明确报「未验证」而不是通过。能进 `check_all.py` 的只有静态与同源校验，视觉比对本身需要本机有 Chrome 时手动跑。

### 覆盖面与检出能力（如实）

- **覆盖到**：状态条（正常 / 长值 / 查询失败三态）、统计卡悬停、设置面板全部分区、子代理面板、「联系我」遮罩，深 / 浅两套主题。
- **夹具里到不了、记 N/A 或未列场景**：速度格与速度 V3 整卡（需要真实宿主的渲染桥）；额度 chip、重置卡与额度 tooltip（需要套餐数据）；项目图标弹层（从宿主项目菜单进入）；额度 / 子代理的行式 tooltip 原语（前者需要套餐数据，后者已被统一面板替代）——这些由 `overlay-ui-primitives`、`overlay-quota-*`、`overlay-project-icons` 等单测与真机验收覆盖。
- **检不出、也不该检出的改动**：只改包装内层的回退字面量（`var(--color-<host>,<回退>)` 里的回退）。宿主变量可达时取的是宿主值，回退不参与渲染——这正是 Token 透传设计的直接体现。要让这类改动可见，去无宿主变量的环境（移动远控页）看，或用取值等价探针。
- **检出过的改动**（灵敏度验证）：把某条规则的 Token 换成另一个（如文字色由次要文字换成危险色）——计算样式层与像素层同时报出，并产出差异图；同一版跑两遍的校准里，除轮播预览行外像素逐字节相同。

## 7. 新增或迁移一个组件

1. 在规格里登记：归属（§11 的哪一类）、状态所有者、用到的 Token / 图标 / 原语、响应式与可访问性契约。
2. 能用原语就用原语；需要新原语时先确认「迁移后输出逐字节不变」有测试锁住。
3. 新增颜色 / 字号 / 层级先加 Token 再消费；新增图标先进 `ZU_ICONS`。
4. 新增 body 级浮层根：`ZU_UI_ROOTS`、no-drag 联合规则、启动自清三处同步（规格 §3）。
5. 过 §2 的流程；在 UI Lab 里加对应的状态 / 浮层入口；迁移结果回写 [MIGRATION-STATUS.md](MIGRATION-STATUS.md)。

## 8. 收敛基线

静态棘轮的基线只允许收敛：`python3 -B scripts/check_ui_consistency.py --update-baseline` 以当前树更新，新违规会让它失败。新增规则或调整口径时先在基线 SHA 与候选树双跑、独立审查，再由维护者显式更新（规格 §7、§10）。Token 的剩余债务（映射不上的宿主变量、同一 Token 的多种回退写法）列在规格 §11.3，动它们之前先读那一段的风险说明。

## 9. 截图与版本变更

宣传图与 tour 截图走既有流程（[.zcode/rules/docs.md](../../.zcode/rules/docs.md) §3：HTML 布景 + 真实 `overlay.js` 渲染 + 导出）。改了浮层挂载、外观、单位或文案后主动重渲染；判断截图是否过期不能只看时间，要核对选择器与条面 DOM 是否还对得上。

## 10. 分发隔离

`docs/ui/` 与 `tests/speed-tooltip-host/` 都不在任何分发清单里（`tests/test_ui_lab_build.py` 锁定）：UI Lab、生成器、复刻页与视觉回归脚本只是开发工具，不进插件包、不进稳定运行目录。
