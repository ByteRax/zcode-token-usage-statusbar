# Phase 1：Design Tokens、主题/图标、层级与不可绕过的静态门禁（PR 1）

分支建议 `ui/phase1-tokens-icons-ratchet-<run>`；基于 Phase 0 核验后的最新维护者 main。目标是设计底座、审查基础设施及少量代表消费者迁移，不是全量换皮。

## Waves 与所有权

- R：A01/A02/A10 读取 inventory、当前规则与 host-contract；主控先新建/更新 `specs/ui-design-system.md`（记录尺寸、颜色与产品不变量、状态所有者、验收）。接口冻结后发锁表。
- W1：A03 独占 `src/overlay/00-ui-a-tokens-and-icons.js`；A04 独占新 `scripts/check_ui_consistency.py`、`tests/test_ui_consistency.py`；若共享注册表需要新文件，先登记、验证构建，不并行改构建核心。主控从同一 checker 产生固定 base SHA 与 candidate 的基线，不让实现者随意上调。
- W2：A03/A08 分配具体且互斥的消费文件（如 01、05-resmon-registry、05-resmon-topbar、05-status-rotator-runtime）；06 由指定唯一写者/主控最后收口；A04 定向扩充扫描测试，主控接入 `scripts/check_all.py` 与 `tests/test_check_all.py` 步骤契约。VERSION/生成物主控处理。
- I/V：冻结、回归、A09 实机、A10 review，按 02 合并。

## 交付要求

1. 语义 Token：宿主 `--color-*`/`--ui-font-size`/字体映射按实测补齐深浅 fallback、作用域门户/独立挂载、代际清理；组件变量命名与文档一一对应。间距、圆角、边框、字体/line-height、focus、动效、状态和图表各语义；保持旧选择器与特殊场景。先建立共用契约，跨端 adapter 在 Phase 2 完成。严禁根级覆盖宿主。
2. `ZU_ICONS`、受控 `zuIcon` 等纯原语：注册名、尺寸/颜色/线宽规则、必要例外、无障碍与转义；优先收口重复 SVG（如 `ZU_RC_ICONS`），不删特殊标志/业务动画；测试相同语义的一致图标与特殊 SVG 的外观保真。
3. z-index 语义阶梯与层叠矩阵：七级，验证原生菜单、上下文/额度/模型选择器、各种子浮层、设置/详情弹框；具体偏移按真实 DOM/已验收契约决定。只命名与收口，不盲目把 `2147483647` 调低或统一成覆盖宿主的值。
4. 静态棘轮 checker（Python 标准库、保持项目 Python 3.8+）：覆盖 production source 中桌面分片、原生扩展、WorkBuddy、移动自有 UI（复用产物不重复计数）。用可解释的词法/上下文抽取扫描 CSS 字符串、HTML/SVG 模板和动态样式写入；识别 Hex/rgb/hsl、未受控 font-size/line-height/spacing/radius/shadow、裸高层级值、内联 SVG、全局选择器泄漏等可验证类别；按实际可准确识别的范围实施，说明静态分析盲区。不用一条全局正则统计注释/版本台账/合法数据，不把所有 px、业务阈值、几何、路径、颜色字典一律视为违规。对模板插值/多行/转义/CSS 变量 fallback 加 fixture；生成物只做漂移检测，不双计。`--check`（默认只读）输出按端、文件、指标和定位；`--report` 产机器可读报告；基线更新须主控显式执行并生成差异。
5. 棘轮反绕过：同 checker/version 在 Phase 0 base SHA 与候选树运行；持久化 `scripts/ui_consistency_baseline.json`，包含 schema、基线 SHA、规则版本、每端/文件/指标、具体稳定 fingerprint 与理由型例外（文件、规则、语义、owner、验证/到期策略）。新违规默认失败，不允许借别处减少抵消新增、移动到未扫文件/扩展/WorkBuddy、全文件白名单或把硬编码转成无语义变量。受控 token/品牌/速率档位、宿主 fallback、动态几何等合理例外精确限定。删除/重命名路径需迁移 fingerprint 并核对，不因此获得新额度。`--update-baseline` 默认只能收敛，拒绝未批准增长/扩白名单；若改变扫描规则导致计数变化，固定旧 base 与新 checker 双跑并报告可比差值，独立 reviewer 审查，不能重置预算。新测试覆盖增长/抵消/重命名/移到其他端/注释误报/白名单扩大/规则升级/输出稳定。checker 与基线更改需独立 reviewer，不让“更新基线”自动修红。
6. 记录 inventory 迁移状态和剩余债务；逐项核对移动构建及多端未迁移路径，禁止用 Phase 1 成果宣称全端完成。

## Gate 1

03 对应门禁：主题切换、fallback、字体缩放、图标、原生栈、无全局污染/多代残留、至少代表消费者截图对比；速率 10 档及业务阈值测试逐项不变；checker 反绕过测试、现有 build/sync/check_all 和分发检查通过。证据记录体积与分项债务，不强求全局 0。按 02 创建、验收、合并独立 PR。
