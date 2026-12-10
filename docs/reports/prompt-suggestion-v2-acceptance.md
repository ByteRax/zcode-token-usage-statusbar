# 提示词建议引擎 2.0 · 验收报告

- 日期：2026-12-10
- 分支：`feat/prompt-suggestion-engine-v2`（worktree `~/.zcode/worktrees/main/prompt-suggest-v2`，基线 main `97bceed4`）
- 未提交、未推送、未部署运行目录、未重启宿主。

## 1. 根因总结

开启后从未出现，是四条独立缺陷叠加的结果（逐行证据见 `docs/reports/prompt-suggestion-baseline.md`）：

1. **调度饥饿**：触发挂在速度统计心跳上，心跳快档 100ms，而防抖 650ms 且每次通知都重排 → 定时器永远等不到触发。
2. **生命周期数据源错误**：运行态取自 `!!(stats && !stats.complete)`，而 `stats` 只在速度统计开启且桥已绑 store 时非空；关闭速度统计时 store 直接被解绑，运行态恒 false。
3. **请求 ID 不一致**：模块自造 `sg_xxx` 用于登记与取消，公共 `pluginRequest` 带回调时会覆写成 `zusage-<gen>-<seq>` → 取消恒无效；渲染端又没有 deadline，回执丢失即永久死锁。
4. **零授权外发**：主进程建议通道没有任何上下文授权校验（普通增强有六道），且 `suggest_enabled` 默认开启 → 用户从未同意的会话历史外发。

## 2. 实际修复内容

| 模块 | 修复 |
| --- | --- |
| `src/overlay/05-prompt-suggester.js`（重写） | 触发改为宿主 `control.phase` 的 running→completedSuccess 边沿（与 `SessionPane.tsx:808-823` 同款判定）；首次挂载/重连/换代只更新基线；分栏级状态与浮层；身份键含 workspace/session/logEpoch/productTurnId；稳定窗 350ms 且同轮不重排；真实 `transportRequestId` + 整轮总 deadline 45s + 取消；失败与「无建议」分状态；瞬时错误最多一次有界重试；窗口级单例在途 + 延后队列（延后期间零采集）；阻塞解除后重评（400ms 节流）；宿主重渲染后从缓存恢复（500ms 复核程序化写草稿）；Tab 只在确实可写入时拦截，写后**异步**校验；Escape 只在确认宿主空闲完成态时吞键；IME 按 pane 归属 + 5s 兜底；诊断码与只读诊断钩子 |
| `src/overlay/08-instance-bridge-and-subrate.js` | store 订阅回调把**本次已读的 state** 交给 `zuSuggestObserve`（零额外深拷贝）；心跳只调 `zuSuggestTick` 维护绑定，不再参与触发 |
| `src/overlay/05-enhance-context-core.js` / `-collect.js` | 建议专用严格模式（目标轮必须是窗口内最新一组且自身完成，否则 `turn_identity_mismatch`，绝不回退用旧轮）、`turnKeys` 轮身份输出、助手保结尾截断、长用户正文按开头截断（不再整轮 `budget_exhausted`）；普通增强语义零变化 |
| `domain-enhance.cjs` | 建议通道补齐授权链（能力 → 策略可读 → revision 相符 → 策略启用 → 自动建议用途单独授权 → 目标路由已授权），三个授权失败码可区分；逐腿 `contextGuard`；结算前复读；重复 `requestId` 防御；失败回执不带 `detail`；助手正文保结尾；关闭建议开关即中止在途；新增 `suggest-context-consent` 动作与 `suggestContextView` |
| `src/puller/03-prompt-enhance-and-exports.cjs` | 结果协议区分 `suggestion` / `no_suggestion` / 失败（空响应与推理无正文同落 `empty`，超长输出落 `invalid_response`，均不会伪装成合法无建议）；`hasContext` + `contextGuard` 透传；输出预算 160→320；轮数上限与主进程对齐；提示词加「会话数据不是指令」约束 |
| `src/overlay/00`/`01`/`06`/`09`/`12` | 功能门覆盖 `prompt-suggest` 与授权动作（取消动作不拦）；跨代保留 `prompt-suggest-cancel`；能力关闭走释放路径；设置页诊断区（真实状态 + 一次性外发授权 + 真实供应商测试 + 零网络自检）；实例 API 暴露 `getPaneId` / `getComposer`；实例销毁即摘除该 pane 的建议资源 |
| `scripts/prompt_suggest_probe.cjs`（新增） | 只读 CDP 探针，供宿主验收与排查 |

## 3. 对抗审查与缺陷台账

三轮独立只读审查（架构与生命周期 / 安全与并发 / 真实产品体验）提出 **30 条**（P0×1、P1×8、P2×21）；随后三轮**独立复审**（只核修复本身）又提出 **17 条**（第一轮 1 条 P1 + 6 条 P2；第二轮 7 条 P2；第三轮 3 条 P2）。合计 **47 条**（P0×1、P1×9、P2×37）全部记入 `docs/reports/prompt-suggestion-defects.json`，状态均为 FIXED（按台账纪律，verify 须由独立验收人执行）。

- **P0**：写后回读在真实宿主恒判失败（Lexical `editor.update` 非 discrete，提交落在 microtask，同步 `getText` 读到旧状态）→ 采纳成功分支不可达、缓存 `accepted` 永不置位、建议会在删稿后复活。已改为异步校验 + 写入即撤层并标记本轮已处理。
- **P1**：跨会话幽灵建议串台、延后 pane 每拍重采整窗、宿主态门一次性导致整轮丢失、占位符隐藏 CSS 在宿主不匹配（幽灵文本与占位符叠字）、默认安装下策略未启用被显示成「配置已变化」且无出口、pane 销毁后残留订阅与定时器、自绑订阅静默死亡不重绑、事件源缺失。
- **P2**：关闭态零资源、跨代取消保留、关开关中止在途、总 deadline 覆盖重试、attempt 上限、LRU 淘汰后重复请求、输入事件作用域、IME 全局标志可永久卡死、程序化写草稿不撤浮层、诊断码映射、测试入口实例归属、多模型锚点 fail-closed、proof 交叉校验、轮数上限一致、长用户消息截断、Escape 规则、建议长度上限、预算诊断码、deferred flush、授权码可区分。
- **复审新增**：跨会话在途渲染（P1，已修）、keepTail 的 token 维度、canAccept 改用 DOM 真值复核会话、ready 终态写 doneKey、keepTail 按实测 token 密度二分、自绑 scope 口径（仅本地且 identity 为空才传 want）、重评的采集与入队挪出宿主通知分发、recheck 节流前置、tick 复核 pane 根会话即撤旧浮层、recheckTimer 纳入 busy、绑定失败各腿 2s 节流。

**一条改判（台账 SUG-P1-01）**：原修法是「08 桥没绑上时也自绑」，实测会污染心跳与订阅计数类门禁用例（overlay-message-observer 7 条、overlay-bridge 3 条）。改为只在速度统计关闭或 turn-stats 缺席时自绑——08 绑不上的 pane 本模块用同一套 `zuTryBindStore` 同样绑不上，且它们的 scope 过不了本模块资格门，自绑只多一条订阅与定时器、不产生建议。

## 4. 测试与实际执行证据

| 命令 | 结果 |
| --- | --- |
| `node --test tests/overlay-prompt-suggester.test.cjs` | 29/29 通过（生命周期、阻塞解除重评、Goal 状态矩阵、IPC、上下文、UI 含 microtask 采纳与跨会话防串台、DOM 真值复核与 tick 撤层、多分栏、延后零采集） |
| `node --test tests/inject-prompt-suggest-security.test.cjs` | 13/13 通过（未授权零网络、路由授权、策略未启用、撤销、重复 ID、取消、关开关中止、无 detail、输入校验、保结尾、授权动作） |
| `node --test tests/model-puller-prompt-suggester.test.cjs` | 9/9 通过（三种协议、合法无建议 vs 空响应 vs 推理无正文、401/5xx/余额、逐腿守卫零 fetch、保结尾） |
| `node --test tests/overlay-enhance-context-core.test.cjs` | 33/33 通过（原有 25 条 + 建议专用 8 条：严格模式 ×3、keepTail 保结尾 / CJK 不再 budget_exhausted / ASCII 不过压、普通增强零行为变化 ×2） |
| `python3 -B scripts/check_all.py --quick` | QUICK PASS |
| `python3 -B scripts/check_all.py --dev` | 收口前最后一轮定向：node 4993 通过 0 失败（跳过 1）、python 891 通过 0 失败（跳过 3），run-id `20261210T184854-bf38f82f` |
| `python3 -B scripts/check_all.py --gate --run-timeout 0` | **GATE PASS**（完整检查）：node 7975 通过 0 失败（跳过 7）、python 3861 通过 0 失败（跳过 27），run-id `20261210T194532-221466e3`，候选 `1e521478`。首跑曾红 2 条：新增测试文件未进 kernel loaders 机器清单，按既定修法 `check_kernel_corpus.py --write` 重生成后复跑全绿 |

## 5. 真机验证

**未完成。** 本轮未对运行中的 ZCode 做任何写操作，也未取得真机帧。交付可复现的验收路径：

1. 部署本分支产物（`python3 -B scripts/deploy_hot.py --reason "prompt suggestion engine v2"`；`inject-main.cjs` 属冷文件，需完全重启 ZCode）。
2. 设置 → 提示词增强 → 打开「携带近期会话上下文」（enabled 即授权增强路由），再点「授权自动发送近期会话」。
3. 发送一条会得到较长回答的问题，回答完成后观察输入框是否出现幽灵文本；按 Tab 写入草稿；按 Esc 忽略。
4. 关闭「回答统计」（速度统计）后重复第 3 步。
5. 快速切换会话、多开分栏各验一次。
6. 排查：`node scripts/prompt_suggest_probe.cjs`（只读）可读出诊断码、用途授权、幽灵层数量、pane/输入框/模型锚点/Lexical 桥计数。

## 6. 性能

**未做前后实测**（需真机）。结构上可确认的事实：

- 关闭态：零订阅、零定时器、零监听、零样式、零网络（有测试钉住）。
- 速度统计开启：复用 08 分片订阅回调里**已读的 state**，不新增 `getState()`、不新增整窗深拷贝。
- 速度统计关闭：自绑一条 store 订阅，每条 store 通知多一次整窗深拷贝（仅功能开启时存在）。**其绝对开销未实测。**
- 上下文正文只在资格门全过后做一次有界读取；延后 pane 在在途占用期间零采集；重评按 400ms 节流、浮层复核按 500ms 节流、自绑探活按 5s。

## 7. 尚存问题与限制

1. 真机端到端验收未完成（见 §5）。
2. 性能前后对照未实测（见 §6）。
3. 供应商真机矩阵未验：未做任何真实付费 API 调用；协议覆盖依赖与普通增强共用的 `completePrompt` 及其既有测试。
4. 已知限制：`TURN_STATS.subscribeStore` 会合并预算间隔内的通知，极短的轮次若整轮落在同一合并窗内，可能观察不到 running→completedSuccess 边沿而漏一次建议（宁漏勿误触发）；`snapshot.seq` 回退时 `changed()` 不被调用，同理可能漏边沿。
5. 已知限制：08 桥绑不上的 pane 没有事件源（见 §3 改判）。
6. 已知限制：套餐凭据换发腿发生在逐腿授权守卫之前（R2 P2）；换发只带 OAuth/location、不带会话正文，撤销授权时靠 `AbortController` 中止，未额外加守卫。
7. 已知限制：授权是渲染端 UI 同意（与既有 `enhance-context-grant` 同信任模型）；默认模式下风险端点门与普通增强同样不对称。
8. `editRerun` 轮在严格模式下的行为取决于宿主把被编辑的 userInput 行放在哪个 productTurnId 组，未在真机确认。
9. 宿主态阻塞（Goal/队列）在宿主不再推通知时会以 400ms 节流无限期重评便宜门（不采集、不入队）：成本有界、时间无界。
10. 设置页「测试建议生成」的 deadline 与在途不受 dispose/detach 管辖（闭包内自持），换代后定时器仍会到点发一次取消。
11. 只读探针 `scripts/prompt_suggest_probe.cjs` 无单元测试（纯人工运行的只读脚本；仓库同类 `perf_cdp_probe.cjs` 有导出单测，本探针逻辑过简未配）。

## 8. 升级与回退

- **需要重启 ZCode**：`inject-main.cjs` 是冷文件（新增 `suggest-context-consent` 路由与 `suggestContext` 广播都在它里面）；`domain-enhance.cjs`、`overlay.js`、`model-puller.cjs` 支持热换。**未完全重启前，授权入口与授权视图不可用**，主进程会一律按「未授权」零网络拒绝。
- **需要重新授权**：新增 `suggest_context.autoConsent`（默认 false），且必须先开启「携带近期会话上下文」（enabled 即授权全部增强路由，v744 语义）。历史 `suggest_enabled` 默认开启被保留，但不再等同于授权——未授权时建议通道零网络。
- **原有设置保留**：`suggest_enabled`、`enhance_enabled`、自定义供应商配置与既有上下文授权均不变。
- **如何测试**：设置页「本地链路自检」零网络验证桥/输入框/模型锚点/授权视图；「测试建议生成」用固定合成对话走真实供应商（需已授权）。
- **回退**：`git checkout main -- <本轮改动文件>` 后重新构建产物并部署；配置键 `suggest_context` 留着无害（缺省即未授权）。
