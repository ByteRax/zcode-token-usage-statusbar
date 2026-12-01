# 技术合同 / 以真实源码为准

本文件描述实现必须满足的语义；字段命名是建议，需在 CONTRACT_FREEZE 依据最新 repo 及已验证 host schema 确定。不得假定这里的抽象类型存在于宿主。

## 1. 数据源与归属（P0）

1. 只在点击发生时启动采集；不开启全局扫描、额外心跳、持续订阅、预采集、日志/文件/数据库全文监听。优先本 pane 已绑定、只读且经证明的新鲜 Conversation Store；可复用已有可信 scope 和桥包装缓存。`handleSnapshot` 的统计缓存不是自动外发授权；证明 store generation、snapshot 版本/通知新鲜性、当前会话与有效分支。必要时一次有界 `getState()`，不做重复整窗深拷贝。不要重用 `zuTryBindStore` 的宽松 SID 路径；保持现有统计功能不动。
2. 首先核对 ZCode 开源源码与实际安装 `app.asar`（只读，不上传，不记录真实正文）。分析 SessionPane、conversation registry、snapshot rows、host 结构化消息、分页/虚拟列表、重试/分支/流式状态及静态/动态桥。证据报告列 host 版本、commit/hash、源文件/锚点、字段类型、角色、正文块、消息 ID/turn ID/完成/分支/分页语义，标明真实已核实与推断。使用合成会话验证字段和顺序。
3. 若现有 Store 只提供 stats/局部 rows，优先现有同 scope 宿主只读接口，最多一次有界分页读取且能证明返回当前有效后缀；不开新后台 session，不 acquire 子代理，不自动连接 SSH，不改宿主登录状态。DOM 仅在本 pane 内且能严格证明结构/角色、完成状态、分支与最新后缀时允许；默认不实现 DOM fallback，无法证明则 unavailable。无真实证据不得添加猜测字段/选择器或解析全局 `innerText`。
4. 本地/远端/辅助 pane/多窗口/同 SID 的所有身份比较使用现有权威 scope 契约（必要字段：SID、workspace identity/path 按规范化语义、remote session ID、pane ID/节点、store generation 或等效 owner key、当前分支/消息水位）。不是所有字段都必有值，但明确本地的空远程 ID 与未知/缺失严格区分。`draft` 不查 registry/相邻会话，使用 pane+workspace 的真实新会话证据。不能仅比较 SID、标题、路径片段、最近消息文本、时间邻近、DOM 几何。身份不唯一则 fail closed。请求前及每个 await 后重新核对；历史新增、重生成、分支改变导致快照不再代表点击时有效语义，作废并让用户重试；避免错误取消正常的模型流式变化，按可验证快照/分支代际判定。快照冻结后不读取后续历史；回填阶段继续现有会话与草稿检查。
5. `renderer_bridge.py` 若必须扩展，先验证已登记版本/原始资产 SHA/唯一锚点；升级 `BRIDGE_GEN` 及完整原字节遗留模板、剥离/升级/卸载测试；静态与动态桥语义同源（核对 turn-stats.js、fiber scope 等真实路径）。不注册不明版本、不绕过资产 hash；未知版本保守禁用上下文功能而保持既有草稿路径。不得直接编辑真实 app.asar。宿主本地源码缺失时可做只读公开源码对照；没有真实安装/运行证据不得标真机通过。

## 2. 逻辑模型和选择算法

```ts
// 内部抽象，非宿主真实 schema。只存在请求生命周期。
type Role = 'user' | 'assistant';
type ContextState = 'disabled' | 'empty' | 'used' | 'partial' |
                    'unavailable' | 'budget_exhausted' | 'fallback';
interface SafeMessage { role: Role; content: string }
interface ContextSnapshot {
  requestedTurns: 1|3|5|10;
  actualTurns: number;
  messages: readonly SafeMessage[];
  state: ContextState;
  truncated: boolean;
  reason?: string; // 固定枚举，不含正文
}
```

内部可使用消息 ID、完成态、turn/productTurn ID、branch、顺序和 scope 作为过滤依据；发送给模型的仅 role/content。不要以消息条数 / 2 猜轮数。轮 = 当前有效分支的一个正式用户提问及其已完成的正式助手回复（可能有多段 assistant text，以宿主真实轮次聚合）。只保留有效、可见、用户发起的正常消息；按权威顺序（非盲按时间排序）还原；稳定消息 ID 去重，重复文本的不同消息不误去重。排除失败/取消/被替代/其他分支以及未完成流式回复；排除工具/思考/系统/开发者/内部控制、压缩/记忆/辅助/子代理消息；用户正式正文及助手已完成正式文本可含代码。禁止主动展开附件、工具日志、文件、引用 URI、内部 payload、图片 base64。助手对工具输出的公开自然语言总结属于正式答复，允许；工具输出本体不允许。排除插件自己插入的统计行；只按可验证来源/结构过滤，不能用脆弱文本正则误删用户代码。消息中无法区分可信类型的块默认拒绝该块，若影响轮次安全性则拒绝该轮/整体，不拼接虚构内容。

历史引用仅允许必要可读显示名称；剥离宿主结构化引用路径、URI、插件标识和 data；用户明确正文中写的路径/URL 仍是正文，不能保证不含秘密。现有草稿引用占位符 `⟦N:...⟧` 只属于当前草稿；历史出现相同括号、编号或斜杠命令时，将保留语义的可读历史文本以独立历史格式转义/转换，不得产生可被 `enhanceMentionBuild` 识别的当前占位 token。处理恶意碰撞，最终草稿占位校验沿用原有编号/重复规则，避免影响无引用草稿。不要把历史的引用节点加入回填计划。

伪算法：
```text
validate_current_composer_and_scope()
if verified_new_draft_pane: EMPTY
read_verified_latest_same_branch_tail_once()
if unknown_owner / stale / unproven_latest_suffix: UNAVAILABLE
normalize_allowlisted_visible_blocks(); group_by_authoritative_turn(); dedupe_by_id()
select_latest_completed_contiguous_turns(N) # 允许跳过纯内部/已明确不属于当前分支的行，不填不可证明的历史缺口
apply_budget_without_touching_draft()
return safe immutable messages + actual counts + reason
```

如果已知历史确实少于 N 而全部可读，`used` 正常，actual<N；若仅加载已证实的最近一段但不能满足 N，`partial`；如果所有历史因可证明无符合条件轮次而空，`empty`。未加载、不可信归属、无分支证明、超时是 `unavailable`。裁剪轮数本身由 `truncated` 单独表达，不把预算裁剪混作数据读取失败。一个过长最新轮可保留用户正文及助手的边界安全部分，显式标记裁剪；若不能安全保留双方有意义内容或预算不够，舍弃该轮并按策略判预算不足，不往更旧轮寻找替代导致误导。

## 3. 有界预算

默认历史 UTF-16 code units 12000（对齐 JS `.length`，UI 可称字符并说明边界），可选 4000/8000/12000/20000，硬限 20000；额外限制 UTF-8 历史正文总字节（建议 80000）、最多 10 轮与归一后最多 20 条（每轮合并同角色文本）。原草稿限制 20000，实际占位文本仍单独检查，永不截断当前草稿。禁止无界遍历、全量 copy 或追加整段 store。限制每次采集扫描/分页量和时限，具体数字根据真实 schema 与性能基线确定并记录；默认 1 次有界读取、约 1 秒采集截止、无后台工作。同步 getState 不能用 Promise 超时中断，必须验证实际成本或避开大型同步深拷贝。

从最新向旧按整轮纳入并最终还原时间顺序；禁止 Unicode surrogate 拆分，优先自然文本边界，不生成未闭合的代码块/引用占位符；不足时使用已明确的截断标识，不能把文本片段拼成新事实。草稿及必要 wrapper 优先。

预算包括：系统提示词+JSON 包装、草稿实际序列化、历史消息、输出预留（保持 2048）、模型上下文容量安全余量（建议 max(1024,容量*5%)）；以增强模型实际容量为准，不能使用聊天模型容量给自定义模型。若有经验证的 tokenizer/模型能力可复用；没有则使用保守估算（例如 UTF-8 字节上界代理，标注非精确 token）与保守未知容量预算。建议未知容量采用 8K 总 token 的保守估算目标，允许降低历史到 0；这不是供应商真实容量声明。旧草稿单独路径不因新估算器被截断/缩限。历史附加体与最终 JSON 转义后的字节都校验；硬上限建议最终 body <= 256KiB 且不超过现有 IPC/transport 限制（取较严值），超过则裁历史/阻断，不能丢草稿。模型窗口、成本估算未知应明确，禁伪造精确 token。发送前主进程和实际 puller 进行二次校验，不能信任渲染端声明预算；重试使用同一经过授权的有界请求，不能自动扩大历史或隐式切换模型。

## 4. 协议与能力协商

保留原有 `prompt-enhance` / `prompt-enhance-v2` 动作及其取消、配置 revision、表单测试。以下为建议扩展；旧无 context 请求必须保持原语义，旧测试即使没有 source 也只走草稿。

```json
{
  "source": "chat",
  "providerId": "synthetic-provider",
  "modelId": "synthetic-model",
  "text": "按刚才说的改一下。",
  "context": { "version": 1, "requestedTurns": 3,
    "messages": [ {"role":"user","content":"主按钮改蓝，布局不变。"},
                  {"role":"assistant","content":"已确认。"} ],
    "actualTurns": 1, "truncated": false, "state": "used" },
  "contextPolicyRevision": 4
}
```

示例中的请求 ID 由原 `pluginRequest` 生成；custom 路径保留 `revision` 和既有已保存配置标识，不传 form；身份/授权字段按实际可信桥设计。只向模型传 role/content 和当前草稿，scope、pane、ID、路径身份、内部授权信息不进入上游请求。主进程 `handlePromptEnhanceRequest` 对请求 ID/webContents、保存的上下文策略 revision、实际供应商、源标识及上下文结构作校验。对 context 载荷仅允许 plain object、严格有限字段、role 闭集、文本类型、长度、数量、轮次配对及顺序一致、UTF-8/JSON 大小、版本；禁止未知角色、对象污染（`__proto__` 等）、嵌套任意结构、非法数字、空正文、测试 `source:'test'` 或携带 `form`/`formApiKey` 的请求。不要仅按客户端自报 `source` 认为可信；维持原可信 IPC sender/窗口路由，绑定一次请求的当前 pane/scope 证据及代际；如果主进程无独立可核验来源，明确 renderer 是会话归属信任边界，并在受信渲染路径强制验证，不能声称主进程可以证明任意 renderer 数据来自当前会话。不得开放远控写入通道。

建议 `contextCapability: 1` 单独协商（renderer main view + puller export + bridge/supported source）。与既有 `enhanceProviderVersion` 分开；新版 renderer 看到旧 main 不得发带 context 的请求；新版 main 看到旧 puller 拒绝带 context；旧 renderer 只发送草稿仍工作；模块热换时捕获引用/代际、请求前重核。新版 puller 对未知 context version 拒绝，不能忽略。新渲染/主/模型模块组合均测试。显式能力不足可让用户仅草稿，不能误报成功。

主进程或 puller 成功回执返回受限 `contextMeta`（mode/state/requestedTurns/actualTurns/messageCount/contextChars/truncated/reason/可选安全 route label），`used/partial` 必须基于最终实际 body 中历史，不能由 UI 预配置推导；没有预期版本/meta 或 meta 不一致的上下文成功结果，不回填并提示重试/升级，不能静默认成 used。请求失败/取消不记成功历史，不返回原文。空历史/禁用/明确 fallback 走旧草稿 body（只有草稿），新链回执可提供状态元数据。新设置测试永远显式 `source:'test'` 且无 context；旧测试行为兼容。

## 5. 授权与路由

主进程持有保存的策略与授权记录，以事务更新/跨窗口广播和 revision 管控。授权目标以实际 provider/account（可确认时）、协议、规范化 URL 的 scheme/host/effective port/path 及安全 route identity 组成；不能仅比较供应商显示名、域名后缀、输入表单或聊天模型。URL 不含 userinfo/query/hash，按现有风险规则；授权状态视图不回传密钥。更换 endpoint、协议、provider、已知账户/租户时使旧授权失效；正常 token 换发不必按秘密值重新授权，不能保存/比较明文 Key 作为授权凭证。默认跟随当前会话也必须核对实际目的地，不可通过一个通用确认授权无限供应商。首次授权、撤销、变更由用户明确执行，不让 Agent 用测试伪造真实授权。优先复用 runtime_lock 的原子写入和既有 revision、白名单，具体持久化文件由 Agent 05 冻结，保证旧配置缺省关闭。

在 puller 完成最终实际地址解析后，每次 `fetchImpl`（含重试、备用路径）前执行主进程提供的授权 guard；guard 绑定 requestId、配置版本、取消 signal、实际 URL、protocol、provider/account，必要时在 await 后再校验，且不需要把历史正文给授权 UI。`redirect:'error'` 不变；不自动跟随重定向。`zcode.z.ai` 主路由失败转 `open.bigmodel.cn` 必须独立通过该实际目的地授权，才可携带历史；不自动把授权主域推导到其他域。已授权双腿维持既有逻辑；未授权时返回固定错误码，让用户确认目标后主动重试，或明确选择草稿模式；不得偷偷在同次增强切成草稿并标成功。旧 draft-only 路由与 allowDowngrade、套餐换发、HTTP 风险确认仍保持原行为。授权/配置变更及关闭时取消相关在途请求、释放历史并丢弃回执；已经发送无法撤回，文案不得承诺追回。

用户正文可能包含用户主动输入的秘密，UI 如实披露。结构化历史不得包含 API Key/token、设备凭据、内部 URI 或附件正文。所有上下文链日志、诊断、异常、回执失败 detail、测试输出及崩溃相关记录只允许固定分类、数字状态、长度、耗时及安全 route label；不能只 `maskSecrets` 后输出上游错误原文（它可能 echo 全部历史）。保留必要内存内分类后立即丢弃原始 error detail；主进程 catch 也不得直接输出异常 message/stack。禁止额外 telemetry、缓存、诊断 dump、raw history 文件。上下文生命周期内存持有时间尽量短，完成/取消释放引用，不声称 JS 可保证擦除内存。

## 6. 请求生命周期与回填

```text
idle -> preparing/cancellable -> sending/cancellable -> applying/confirming -> idle
   cancel / identity change / config revoke / timeout -> settled -> idle
```

采集开始就建立 per-instance generation/request owner、immutable draft text + lexical JSON snapshot、scope+pane+store branch proof、policy revision、provider selection；允许旧同步草稿路径原样。采集/授权等待、IPC、网络、退避各阶段有 bounded deadline 且纳入现有整体 timeout；取消时即失效 generation、清 timer/listener、abort 可取消工作、forget IPC 回包、恢复 UI，后续 await 完成不能触发网络。旧 R1 结果不能写入/清除/锁住 R2；按 `webContents + requestId` 管控主进程，窗口销毁、热更新、总开关/上下文策略/授权变更、scope/draft 改变时及时取消；不误取消另一个 pane。重启/热更 capability 缺失不偷偷使用缓存。回填前保留 `enhanceCurSid/enhanceCurrentScope`、草稿与 lexical JSON 全等、引用占位校验、正确 composer、请求身份、供应商 revision；现有结构化写回和读回确认 CRLF 规则不动。不能替换引用节点为纯文本；保留重复引用去重及句首 slash-command；不恢复已删除的撤销相位。写回失败、用户后续编辑、模型响应仅 reasoning、流 error、finish_reason 非 stop/非 completed、空输出 -> 不记成功，不发送聊天。

## 7. 配置/历史数据迁移

建议 `enhance_context_enabled/turns/max_chars/allow_fallback` 或遵循现有 provider 配置结构，只有一处正本；默认严格 false。配置范围全用户、同步各窗口；授权记录与 revision 不含 Key，不进历史。对非法值拒绝写入；读取缺失/损坏安全默认且状态可见。按现有 `runtime_lock.py` / config 事务处理并保持旧文件及旧版本兼容。所有新增字段通过白名单有限类型。增强历史扩展元数据仅保存 mode、state、requestedTurns、actualTurns、messageCount、contextChars、truncated、固定 reason；不要保存原文、请求体、scope ID、路径、authorization token。读取旧记录不能推测上下文模式。保存历史关闭及清除沿用既有行为，不扩大隐私面。

## 8. 文件建议及性能门

- 源分片：02/08（只读采集适配，必要时提取独立纯函数）、11（按钮/生命周期）、09（配置/测试/历史）、01 等既有 tooltip/history 实际正本；主进程 `inject-main.cjs`、配置事务 `runtime_lock.py`（如需）、puller 01/03、桥 `renderer_bridge.py`（证据要求才改）及实际动态桥。
- 不手改根 `overlay.js` / `model-puller.cjs` 生成物；集成者更新对应源、版本台账与分发清单，运行 `sync_plugin.py`。新增分片须遵循实际 build anchor/closure 和分发规则。
- 性能：禁新增 idle 轮询/全局监听/后台请求；长会话以真实基线+合成 1k/10k 行做采集时间与内存比较；建议无桥新增 idle CPU/请求为 0，单次纯归一/预算处理在 10k 合成行 p95 <= 50ms（硬件差异报告，不将此代替真实 store 读取评估）；大快照禁止重复深拷贝，若单次同步读取明显卡顿则优先已有经过新鲜性验证的快照或有界 API，否则 unavailable。记录采集 p50/p95、扫描行数、字节数、请求次数、取消后释放与 timer/listener 数。不能通过丢失归属校验改善性能。
