# 强制测试矩阵 / 可追踪验收

以下 ID 是新增或复用断言的追踪编号，不是已存在测试文件名。以当前源码的 harness 与测试约定实现。每项记录实际命令、文件/用例名、退出码、证据与 PASS/FAIL/BLOCKED/SKIP/NOT_RUN。负向隐私用例断言 actual fetch count、实际 body/canary、setText/setEditorStateJson 次数，不仅断言 UI 文案。使用合成历史、本地 mock、隔离临时配置/DB/目录，禁真实付费 API、真实历史及生产文件。先有失败用例再修复；不要为了通过删除旧断言。

## A. 采集、身份、轮次

| ID | 场景 | 必须断言 | 门 |
|---|---|---|---|
| A01 | 旧配置无新字段、开关关闭 | 0 次历史采集；原草稿请求体/回填语义等价 | P0 |
| A02 | 真实新 draft pane | 有可靠 pane/scope，无 store 读取；空历史成功，不跨会话 | P0 |
| A03 | 已确认现有会话无符合条件轮 | empty，与不可读不同；0 历史 | P0 |
| A04 | store 未加载、超时、桥缺失 | unavailable；默认 0 请求，明确允许草稿降级才发无历史 | P0 |
| A05 | 两 pane 不同 SID + 唯一 canary | A 只含 A，B 只含 B，回填对应 composer | P0 |
| A06 | 同 SID 不同 workspace/remote | 只匹配完整可信身份；无唯一匹配则 0 历史 | P0 |
| A07 | 同会话分屏/多窗口同时增强 | 相同历史归属仍分别保护各草稿/请求，互不取消 | P0 |
| A08 | 未知远端身份、侧聊、子代理 | 拒绝跨本地/远端、父子、兄弟会话补齐 | P0 |
| A09 | 当前 store 代际变更、pane detach/reuse | 旧快照无权发送；旧响应不得回填 | P0 |
| A10 | 旧分支、重生成、被替代回复、撤回 | 仅当前有效分支、完成轮；被替代 canary 不出现 | P0 |
| A11 | 正在生成、取消、失败、重试 | 不发未完成流式/失败/重复轮；完成轮按宿主真实规则 | P0 |
| A12 | 1/3/5/10 轮，多 assistant blocks | 真轮数而非消息数/2；聚合正式段并按权威顺序 | P0 |
| A13 | 重复消息 ID、相同文本不同 ID | 稳定 ID 去重，不误删合法相同文本 | P0 |
| A14 | 部分窗口/虚拟列表/有限分页 | 仅经证实最新后缀可 partial；未证明不可读 | P0 |
| A15 | stale 缓存且最新对话存在 | 不发送旧快照、不假称最新；无全局 DOM fallback | P0 |
| A16 | 同一轮内 reasoning/tool/MCP/系统/记忆/控制/统计行 | 禁用类型 canary 不在 provider body/日志；正式回答保留 | P0 |
| A17 | 图片/附件/引用 URI、未知块 | 不展开附件/路径元数据；仅可验证正文及显示名称 | P0 |
| A18 | 未登记 host/桥代际 | 能力不足或安全降级，不破坏原增强和统计 | P0 |

## B. 预算、结构和提示词

| ID | 场景 | 必须断言 | 门 |
|---|---|---|---|
| B01 | 历史 4000/8000/12000/20000 | 上限执行、从旧舍弃整轮、最终恢复顺序 | P0 |
| B02 | 最新一轮巨大，代码块/Unicode | 不拆 surrogate、不造假、明确截断；不安全时预算不足 | P0 |
| B03 | 草稿 20000 字符、占位文本超过 | 原上限保留；永不截草稿；过长明确拒绝 | P0 |
| B04 | 多语言 emoji / 引号 / 反斜杠 / 控制符 | JSON 可解析；字节与字符分别受限，最终 body <= 实际硬限 | P0 |
| B05 | 自定义模型容量与聊天模型不同/未知 | 按增强模型；未知标保守估算，不伪造精确 token | P0 |
| B06 | 预算不足保留任何历史 | budget_exhausted，0 历史，按允许降级策略 | P0 |
| B07 | 历史恶意注入、伪造 role、分隔符 | 仍一条结构化参考 user message，无新工具/系统权限 | P0 |
| B08 | 当前草稿引用 ⟦1:new⟧，历史 ⟦1:old⟧ | 历史引用转义/独立 namespace；当前 chip 保持原节点 | P0 |
| B09 | 用户最新意图覆盖旧要求 | prompt 规则明确当前优先，不把助手未确认建议当要求 | P1 |
| B10 | 已清晰草稿、无关历史、混合语言 | prompt 规则保留原语言/结构、不无关扩展；mock 仅检查输入契约 | P1 |
| B11 | 指代无法可靠解析 | 不生成新事实；模型语义能力与结构测试明确区分 | P1 |

## C. 配置、授权、请求及隐私

| ID | 场景 | 必须断言 | 门 |
|---|---|---|---|
| C01 | 首次 opt-in 未同意、关闭、撤销 | 0 历史网络发送；原配置/草稿不变 | P0 |
| C02 | 用户主动确认目标后点击 | 实际 endpoint、provider、protocol 绑定，传正确历史 | P0 |
| C03 | 跟随当前会话切换不同 provider | 不继承旧授权；未确认新目标不发历史 | P0 |
| C04 | 同名 provider 更换域/端口/path/protocol/可辨识账户 | 旧授权无效，实际 route guard 拒绝 | P0 |
| C05 | custom manual/host 配置保存与未保存表单 | 仅实际已保存值生效；旧 revision 不能发历史 | P0 |
| C06 | BigModel 主路由 path/401 -> 未授权备用 | 只观察主腿请求，备用 0 历史 fetch；固定错误/新授权流程 | P0 |
| C07 | 双路由均显式授权 | 两腿同一安全有界 payload；现有凭据/重试行为保持 | P0 |
| C08 | redirect / URL userinfo/query/hash / HTTP 风险 | 不跟随重定向；非法目标拒绝；原风险确认保持 | P0 |
| C09 | 已授权请求中切换/撤销/禁用配置 | 停止未发送腿，abort 在途，旧结果不回填/记成功 | P0 |
| C10 | 保存失败、非法轮数/预算、损坏 config | 回滚/安全默认；不得自动开启；无真实正文 | P0 |
| C11 | 两窗口配置更新、迟到回执 | revision 严格、确认态一致、旧回执不覆盖 | P0 |
| C12 | test source/form/FormApiKey 夹带 context | 主进程拒绝；UI 测试区不采集聊天历史 | P0 |
| C13 | malformed payload：role、数量、类型、版本、__proto__、字节 | 有界拒绝，0 网络；无崩溃/原型污染 | P0 |
| C14 | 跨 webContents requestId / 取消 | 互相隔离，不能取消/消费他窗回执 | P0 |
| C15 | HTTP 4xx/5xx body echo 合成历史与 key | 仅固定错误、数字状态；log/detail/diag 0 canary | P0 |
| C16 | fetch/IPC exception.message 或 stack echo | 主进程 catch 不暴露历史/Key/请求体 | P0 |
| C17 | 历史保存/清除/关闭，旧记录迁移 | 只 meta，保存策略原样；旧记录未知，删除后无新增 raw context | P0 |
| C18 | usage 缺失、截断/partial/fallback | 实际 meta 与最终请求一致，不能用配置冒充实际；token 未知 | P1 |
| C19 | 未授权旧 renderer / 旧客户端 / 远控 | 不扩大已存在写权限；无 capability 的 context 拒绝 | P0 |

## D. 协议、响应、竞态及回填

| ID | 场景 | 必须断言 | 门 |
|---|---|---|---|
| D01 | 跟随会话 + Chat Completions | `messages` 只 system + 一个结构化 user；同一 builder | P0 |
| D02 | custom + Responses | `input` 同语义，保留 output limit、完成态解析 | P0 |
| D03 | Anthropic SSE（套餐及 custom） | system + 一个 user；聚合正式文本，不回填 reasoning | P0 |
| D04 | 3 协议所有实际路径的草稿模式 | 原行为不回归；无新增 context 字段到模型 | P0 |
| D05 | 新 renderer + 旧 main | 不发送 context；明确需升级或显式草稿 | P0 |
| D06 | 新 main + 旧 puller / 旧 bridge | 拒绝 context；无假成功或绕过旧模块 | P0 |
| D07 | 旧 renderer + 新 main/puller | 旧草稿/测试正常；不自动采集历史 | P0 |
| D08 | 新链返回缺/错误 meta、热换混载 | 不回填为成功；状态真实 | P0 |
| D09 | 采集中取消、读取超时 | R1 不发 IPC/network；立即恢复；无资源泄漏 | P0 |
| D10 | R1 取消后 R2 开始，R1 后完成 | R1 不发请求、不闩死 R2、不回填 | P0 |
| D11 | 采集/授权 await 时切会话、草稿变更、draft 晋升 | 身份或 draft 变化，0 历史发送/0 错回填 | P0 |
| D12 | 网络中切 pane/workspace/provider、关闭按钮、dispose | 旧结果不应用，可能 abort 网络；不误取消别窗 | P0 |
| D13 | 重试退避、备用路径授权 await 中取消 | 后续 fetch 0；timer/listener 释放 | P0 |
| D14 | 草稿文字相同但编辑器引用 JSON 变了 | 不覆盖新结构；原守卫完整 | P0 |
| D15 | 文件/Skill/插件/会话引用，句首 slash-command | 原结构逐字段等价，命令位置保持，不调用纯文本回填 | P0 |
| D16 | 引用丢失/伪造编号/游离括号/重复引用 | 既有拒绝与重复降纯文本规则不回退 | P0 |
| D17 | 普通草稿、CRLF、Lexical 异步读回 | 既有 setText 路径与归一化；应用确认后才记录 | P0 |
| D18 | 空/仅 reasoning/截断/finish != stop/SSE error/超时 | 不回填半截，不记成功，不自动发送聊天 | P0 |
| D19 | 回填后用户编辑/读回失败/窗口关闭 | 不错误记成功；无跨 pane 写入 | P0 |

## E. UI、性能、安装与真实宿主

| ID | 场景 | 必须断言 | 门 |
|---|---|---|---|
| E01 | 深浅主题、320/360/450/680 宽度、中英文 | 无横向溢出、遮挡原生控件；复用 SVG/主题 | P1 |
| E02 | 键盘、focus、aria、开关保存失败 | 可操作且状态真实；右键仍进设置 | P1 |
| E03 | Tooltip / history 状态 | 仅显示已生效配置或实际 meta；测试独立；旧记录未知 | P1 |
| E04 | 空闲 5 分钟/多 pane | 无新增历史扫描、轮询、请求、重复订阅 | P0 |
| E05 | 1k/10k 行、超长消息，快速增强/取消循环 | 有界 scan/clone/time/bytes；定时器、监听、对象不堆积 | P0 |
| E06 | bridge 改动时旧代识别、升级/移除/未知版本 | 原字节遗留代、hash/唯一锚点、静态/动态桥兼容 | P0(若改桥) |
| E07 | 构建/副本/分发清单/代际版本 | 生成与源码一致、全量守卫退出成功 | P0 |
| E08 | 安全 Electron 实机合成会话+local mock | 实际目标窗口/加载文件/回填/请求/权限/取消证据 | P0(支持范围) |
| E09 | 本地/多分栏/实际支持的远端及平台 | 逐平台/版本标真实、fixture 或未测，不夸大 | P0(支持范围) |
| E10 | 实机 UI/截图/新增 console error | 合成数据截图，0 新相关错误，记录真实分辨率/版本 | P1 |
| E11 | 真实增强模型语义抽样 | 仅经另行明确授权，用合成数据；默认 NOT_RUN，不冒充已验 | 选做 |

## 测试文件映射建议

先查当前文件是否仍存在，再扩展：`tests/overlay-prompt-enhance.test.cjs`、`overlay-enhance-actions.test.cjs`、`overlay-enhance-revision.test.cjs`、`overlay-enhance-history-table.test.cjs`、`overlay-enhance-test-area.test.cjs`、`model-puller-enhance.test.cjs`、`inject-enhance-history.test.cjs`、`overlay-bridge.test.cjs`、`test_renderer_bridge.py`、`overlay-remote-scope.test.cjs`。新增建议 `overlay-enhance-context.test.cjs`、`inject-enhance-context.test.cjs` 或当前仓库等价命名，优先公共提取助手。配置事务新增对应 Python 单文件测试，涉及桥才新增代际断言。不要直接跨测试模块裸导入或引入真实网络/宿主环境。矩阵中标选做不阻塞普通 PR；如果声称模型质量已实测则 E11 必须真实通过。
