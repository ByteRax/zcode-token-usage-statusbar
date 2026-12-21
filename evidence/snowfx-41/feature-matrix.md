# SnowFX 4.1 · feature-matrix（15 项逐项定级）

定级口径（ACCEPTANCE E）：PASS＝强制门禁有证据且通过；PARTIAL＝有实现但部分子项环境限制未验或有降级；FAIL＝已知强制门禁失败；BLOCKED＝未能实施。
证据根：`evidence/snowfx-41/`（`test-results/`、`real-machine/`、`patches/`）；测试文件均在 `tests/theme-snowfx-41-*.test.cjs`。

| # | 功能 | 定级 | 实现证据（file） | 测试 | 真机 | 未达／降级说明 |
|---|---|---|---|---|---|---|
| 1 | 雪晶 seed 修复＋48 变体单图集 | PASS | `40-scene-assets.js`（`flake.crys.N.shape`、8×6 图集） | w1 F1（四枚可区分＋六重对称＋单 TextureSource）、render | 图集在 GPU 路径实载 | — |
| 2 | bell 总静音 | PASS | `12-snow-audio.js`、`21-settings-ui.js` 标签 | w1 F2（默认不建上下文、静音停全部含琶音、声部上限 16） | — | — |
| 3 | 玩法：菜单三动作、礼物原子领取、限频 | PASS | `14-snow-input.js`（meteor/snowball/cannon、Esc、冷却）、`10`（`openGiftAt` 幂等、`collectNearbyGifts` 跳过用户摆件、cannon 0.9s） | input-audio 13、phys、integration | 菜单 10 项实见；流星实见；Esc 收起实机复验 PASS | 点菜单外收起已做（临时 pointerdown，收起即拆） |
| 4 | 极光带 | PASS | `42-scene.js`（`aurora.band` 预烘焙、≤3 Sprite）、`39` | render | 画面有 | Canvas2D 侧无阶梯门（设计） |
| 5 | GPU 流星尾迹＋围巾共享风场 | PASS | `39`（`raxSnowMeteorDustAt`/`raxSnowScarfSwing`）、`42`、`11` | w1 F5（双后端同值）、integration | 流星尾迹实见 | 审查 A 修了尘埃种子逐帧重掷 |
| 6 | 死代码与 budgetMs | PASS | `10`（删 `depositGroundGap`）、`42`（显式 `budgetMs`） | w1 F6（含 120Hz 不误降档） | 阶梯 T9：20× 节流 3s 降档、46s 回档 | rAF-hog 未逼出降档（PARTIAL 于 T9）；`129` 注释经核实不存在 |
| 7 | AI 速度→天气 | PASS | `10`（`setAiState`/`aiTick`）、`05-theme-session.js`、`08` | integration F7×3、protocol | env 帧带 ai 实证（18/18） | Core 边沿修复后真机复验：success 恰 1 次、无重播、env 40/40 带 ai |
| 8 | 成功庆祝／失败轻反馈 | PASS | `10`（`onSceneEvent`）、`08` 边沿 | integration F8（30s/10s 冷却、重试无反馈） | — | `retry`／`inputPulse` 的 Core 产源未接（需新增宿主 DOM 观测点，DECISIONS 禁止） |
| 9 | 上下文／额度风险 | PASS | `08`（阈值→枚举）、`05-theme-session.js`、`10`（`aiRiskTick` 冷色微光） | protocol（归一、钳制）、integration F9（升级出光／回落与 unknown 不出／10s 冷却） | ai 帧含 risk 字段；真机造不出真实 warn/critical，微光未实拍 | 微光是局部装饰，不替代真实额度显示 |
| 10 | 输入／发送脉冲 | PARTIAL | `10`（有界雪屑）、协议 kind、`05-chat-error-retry.js`（retry 产源） | integration（0.2s 合并） | retry 产源单测钉住；真机未验（假模型造不出限流） | `submitPulse`／`retry` 有产源；`inputPulse` 无安全 DOM 信号（只做发送反馈，符合裁决，降级路径） |
| 11 | 雪体压实、脚印、静态零上传 | PASS | `10`（密度场、`stampFoot`、`copyBody`）、`41`（逐列压实光泽）、`39`（脚印清单） | phys 11、integration（迁移账本）、render（300 帧零上传） | T6 静雪面 300 帧上传增量 0；脚印特写 | 冰棱/水珠未做（可选项）；`melt` 不可配 |
| 12 | 鼠标局部风 | PASS | `14`（复用 pointermove、80ms、hardZones）、`10`（`pointerPulse`/`wind(x,y)`） | input-audio、phys | 开关实见（默认关） | — |
| 13 | 低层局部雪雾 | PASS | `10`（`fogDensity`）、`42`/`11`（雾条）、gridAcc 保留（测试消费） | render、phys | — | — |
| 14 | AudioBus | PASS | `12`（play/setWind、节点上限 24）、`15` 风声接线 | input-audio（并发/冷却/静音/autoplay） | — | 合成音色未做真机听感（已知缺口） |
| 15 | 装饰＋六预设 | PASS | `10`/`43`（路灯/篝火进 35% 预算、冰棱、访客）、`21`（六预设合并进草稿） | decor-preset 9 | 第二轮：lamps 2／campfire 1，三轮视口切换后恒 ≥1；预设草稿与落盘实见 | 真实点击三连击 PASS（r5）；schema 不加键→新装饰由既有开关联动；「随深浅主题选预设」只做推荐高亮 |
