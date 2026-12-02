# 回答末尾统计行：生成耗时时分秒、模型 id、本轮预估费用、语言

回答末尾统计行由 `token_rate.py:format_turn_line()`（`--turn --current`，带 `(本轮)` / `(this turn)` 标记）经 turn-text 通道生成/`textContent` 落 DOM；`format_line()`（上轮行 / hook 背景）是独立契约，本次不改。

## 产品规则

1. **生成耗时分级中文单位**：`输出 … token / 生成 <duration>` 的 `<duration>`：`genMs<60000` 维持 `_sec()` 一位小数 `3.2s`；≥60s 且 <3600s 用 `M分S.s秒`；≥3600s 用 `H时M分S.s秒`（小时取整、分钟/秒整数部分不补零、秒保留一位小数）。例：`464800ms→7分44.8秒`、`3724800ms→1时2分4.8秒`、`3200ms→3.2s`。遵循 overlay-ui.md §67「中文自然单位词、数字与单位紧邻、小时用『时』」。仅改本轮行；`format_line` 的「生成 …s」与上轮行采样时刻均不变。
2. **模型 id 前置**：`⚡ <ids> <speed> token/s(本轮)`——取本轮全部 `model_id`，按本轮首次出现顺序去重、以 `/` 连接（空 id 跳过）。单模型如 `⚡ GLM-5.3-FlashX 256.9 token/s(本轮) …`；多模型如 `⚡ GLM-5.3-FlashX/claude-sonnet-5-5 256.9 token/s(本轮) …`。无模型 id（旧库/全部空）时不拼该段，退回 `⚡ 256.9 token/s(本轮)`。模型 id 来自 `usage_stats.request_stats` 产出的 `item["model"]`；`query_turn()` 把本轮 items 的模型列表写入 `turn["models"]`，`format_turn_line` 消费。
3. **本轮预估费用**：紧跟 `累计 <token> token` 之后拼 ` · 预估费用 <金额>`，金额口径=本轮 `model_usage` 行按 `(model_id, provider_id)` 经 `token_pricing.merge_model_costs()` 求和，层内先得 USD，再按 `fx_view().rate` 折 ¥（无汇率降 `$`，`<0.01` 显 `<¥0.01`/`<$0.01`，与 `_wb_money`/`fmtMoney` 同口径）。价表模块缺失/查询失败/费用非有限数时不拼该段（不显假 0）。费用只覆盖本轮，不混入历史。
4. **费用开关门控**：`state.cost`（localStorage `zusage3.cost`，缺省开）经 turn-text 请求透传：`{action:"turn-text", ..., cost: state.cost ? 1 : 0}` → `inject-main.cjs` 在 `cost === 0` 时给 `token_rate.py` 加 `--no-cost` → `format_turn_line(..., cost=False)` 不拼费用段。旧渲染端不带 cost 字段/旧主进程不透传时按缺省开启（产品默认），保持双向兼容。开关变更 bump `richTextUnitEpoch` + 清 attempts，使在途旧费用态回执被 epoch 守卫拒绝、新轮按新开关态取文本。**已缓存行按既有契约不重算**（与 cn/forceKmb/lang 同款）：不能清 `richTextCache`——它覆盖本窗口所有轮，而 turn-text 只能重取当前活跃轮（`isCurrentTurn` 门），全清会让历史轮永久降级为简化占位、丢掉本特性全部格式。
5. **通道与格式约束**：三项只作用 `format_turn_line` 文本；`--json` 结构的 `turn` 对象可新增字段（`models` 列表、`cost_usd`），不改既有数值字段；CLI/MCP/hook stdout 契约不变（`format_line` 不动）。`token_rate.py` 单独部署时 `token_pricing.py` 可选（缺失则无费用段），import 失败按无价表降级，不拖垮统计行。
6. **单测与实机**：Python 测 `format_turn_line` 三段输出与 `--no-cost`、费用失败降级、多模型去重；Node 测 turn-text 请求带 cost → `--no-cost` 透传；真机以 CDP 悬停触发完成轮，核对回答末尾行文本、费用开关即时重取。

## 语言跟随插件语言（issue #607）

此前统计行两种形态的界面文案都写死中文：⚙「语言」设为英文后，回答末尾仍是「首字 / 输出 / 生成 / 累计 / 预估费用」与中文日期。规则如下。

7. **语言来源**：统计行跟随 ⚙「语言」（`state.lang`，localStorage `zusage3.lang`），富文本与占位两种形态都适用；不读宿主语言，也不读 config.json 的 `lang`（那是 CLI 开关，两者不共用）。`format_line`（上轮行 / CLI 默认输出 / hook 背景）仍是独立契约，保持中文。
8. **富文本链路**与 `cn` / `forceKmb` / `cost` 同款——渲染端 turn-text 请求带 `lang: state.lang`（主进程没有渲染端语言真值）→ `inject-main.cjs` 仅在 `req.lang === "en"` 时给 `token_rate.py` 加 `--lang en` → `format_turn_line(..., lang="en")`。**缺省一律中文**：旧渲染端不带 `lang`、旧主进程不透传、未知值都按中文处理，双向兼容、产品默认不变。子代理窗格统计行（`--turn-ref`）走同一请求路径，同样生效。
9. **英文文案**与浮层英文词典、速率说明卡（`rateTipHTML`）同词：

   | 中文 | 英文 |
   |---|---|
   | `token/s(本轮)` | `token/s(this turn)` |
   | `首字` | `TTFT` |
   | `输出 … token` | `Output … token` |
   | `(含 X 思考)` | `(incl. X thinking)` |
   | `生成 <耗时>` | `Gen <耗时>` |
   | `N 段 / 峰 X token/s` | `N segs / Peak X token/s` |
   | `会话均` | `Session avg` |
   | `累计` | `Session total` |
   | `预估费用` | `Est. cost` |
   | `⏱ 2026 年 12 月 2 日 14 点 15 分 24 秒` | `⏱ Dec 2, 2026 14:15:24` |

   英文采样时刻：月缩写、日不补零、24 小时制、时分秒补零，不依赖进程 locale（Windows 中文系统的 Python 默认仍是 C locale）。英文生成耗时：`genMs<60000` 保持 `3.2s`；`≥60s` `7m 44.8s`；`≥3600s` `1h 2m 4.8s`（数字与单位紧邻、时段间留空格，同 overlay-ui.md 时间文案条的英文偏好）。**数字格式不随语言分支**，仍只由 `cn` / `forceKmb` 决定（英文模式下 `cnUnits()` 恒为假，输出走千分位、累计走 K/M/B）。
10. **占位行与标记**：`turn-stats.js format(stats, cn, forceKmb, lang)` 新增第四参 `lang`，缺省与其余取值保持中文。`zuFinalText` 传入 `state.lang`，标记取 `zuTurnMark()`（中文 `(本轮)` / 英文 `(this turn)`）；`zuUnavailableText` 的标记同款（主文案早已走 `L()`）。英文占位行：
    - 完成：`⚡ 250.0 token/s(this turn) · Output 1,000 token · 5.0s`（「耗时」英文省略词干，同词典 `L(" · 耗时 ", " · ")`；token 数仍由 `cn` / `forceKmb` 决定）
    - 速率缺失：`Generation time missing, rate hidden`；输出未知：`Output unknown`；状态后缀 ` · failed` / ` · interrupted`
    - 生成中：`⚡ Generating · observed 5.0s · 12.3 chars/s`
11. **识别器**：`isRateLine` 同时认 `token/s(本轮)` / `tok/s(本轮)` 与 `token/s(this turn)` / `tok/s(this turn)`——悬停说明卡与「模型历史统计行在位、不叠双行」对两种语言等效。`zuIsUnavailableText` 早已双语比对，不变。
12. **缓存与切换**：语言切换沿用 v177 既有守卫（bump `richTextUnitEpoch` + 清 attempts），在途的旧语言回执与旧单位回执一并被 epoch 拒绝。占位行在下一次扫描触达该轮时按新语言重写（文本不同即更新；语言切换本身不额外触发全量扫描——观察态下由消息流变更驱动，回退态下随 500ms 节拍）；**已缓存的富文本行按既有契约不重算**——本窗口历史轮保留切换前文本，页面重载后按新语言重取（规则 4 的同一限制）。
13. **生效条件**：`inject-main.cjs` 是冷文件。只热更新浮层时，占位行与标记立即变英文，但旧主进程忽略 `lang` 字段、富文本行仍是中文；完全重启 ZCode 后两形态一致。
14. **单测**：Python 测 `format_turn_line(lang="en")` 全段文案、英文耗时分档、英文采样时刻、`--lang en` 命令行开关、缺省中文逐字不变；Node 测主桥 `lang:"en"` → `--lang en`（缺省不带）、浮层 turn-text 请求带 `lang`、英文占位行 / 不可用行文本、`isRateLine` 认英文标记且仍认旧标记。

## 验收场景

1. 单模型本轮 `genMs=464800` → `生成 7分44.8秒`；`genMs=3200` → `生成 3.2s` 不变。
2. 本轮两段不同模型（含重复段）→ `⚡ A/B 256.9 token/s(本轮)`，顺序按首次出现、去重；无模型 id 时无前置段。
3. 本轮计价得 `cost_usd=12.34`、fx.rate=7.1 → 行含 `累计 12.92万 token · 预估费用 ¥87.61`；关费用开关（`--no-cost`）后该段消失，其余不变。
4. 价表模块缺失/汇率不可得 → 费用段降级为 `$…` 或整段省略，不显 `0`/`NaN`。
5. 切换 ⚙ 预估费用开关后，在途的旧费用态 turn-text 回执被 epoch 守卫拒绝，新轮统计行按新开关态生成；已完成且已缓存的行按既有契约保留原文本（不重算、不降级为占位），与 cn/forceKmb/lang 开关行为一致。
6. ⚙ 语言 = 英文：完成一轮 → 占位行 `⚡ 250.0 token/s(this turn) · Output 1,000 token · 5.0s`，turn-text 请求带 `lang: "en"`；主桥给 `token_rate.py` 的参数含 `--lang en`；回推行 `⚡ GLM-5.3-FlashX 256.9 token/s(this turn) · TTFT 3.9s · Output 129,200 token / Gen 7m 44.8s · 2 segs / Peak 300 token/s · Session total 129k token · ⏱ Oct 23, 2026 11:20:28`（数字格式仍只由 `cn` 决定，英文模式 `cn=0`）。
7. ⚙ 语言 = 中文（缺省）：占位行、请求（`lang: "zh"`，主桥不加 `--lang`）与回推行逐字与改动前一致。
8. 旧渲染端（请求不带 `lang`）或 `lang` 为未知值 → 主桥不加 `--lang`，Python 输出中文。
9. 英文统计行悬停 → 弹出英文速率说明卡；模型自己贴进历史的 `⚡ … tok/s(this turn)` 行同样被识别、不叠双行。
