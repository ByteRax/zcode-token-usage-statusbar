# 测试矩阵与验收

每项输出 `ID | PASS/FAIL/BLOCKED/N/A | 证据（命令、退出码、文件、实机截图、版本） | 缺陷/处置`。P0/P1 均纳入 Goal 完成门；N/A 需真实能力/平台理由。截图不能代替数据证据，源码与模拟测试不能冒充真实 Electron。

| ID | 级别 | 验收条件 |
|---|---|---|
| E01 | P0 | 记录本机插件 checkout、开源宿主、实际运行发行版 app.asar hash/版本、实际数据目录、DB schema；未访问到明确 blocked。 |
| E02 | P0 | 逐链证据确认 quota/limit、MCP usage、实际历史端点、字段、单位、范围、timezone、账号 scope、官方工具分类、会话导航。 |
| E03 | P0 | 可复核源码/asar/运行差异，无猜测私有接口；只读取证无敏感导出、无宿主数据修改。 |
| D01 | P0 | TIME_LIMIT 分类与 MCP aggregate 独立，确认 percentage 方向、0/100%、缺字段、总量未知、超额/异常数、reset 秒/ms。样本 0/4000、0/1000 正确且不硬编码。 |
| D02 | P0 | HTTP200业务失败、429、401/403、缺凭据/no_plan、null total_usage、超时、schema 变化均正确降级；错误不清正常其他数据。 |
| D03 | P0 | providerFamily / personal / team / org/project / 账号 epoch 正确隔离；账号切换期间迟到结果不得污染；不向 renderer 泄露 auth。 |
| D04 | P1 | 旧 tool-usage 与新 credit detail 实际选择一条；次数与 credits 分离、分类未知不归错，历史范围上限正确。 |
| D05 | P1 | 24小时/7/30日、自定义含首末日、时区/夏令时/跨月重置、未完桶、缺失 vs 真零、越界日期正确。 |
| D06 | P0 | DB mode=ro/query_only，锁/不存在/缺列/无表/迁移均安全；不误建库、不使用 immutable 忽略 WAL、不写宿主 DB。 |
| D07 | P0 | 同 call upsert 去重、running 不混终态、错误计尝试、取消/重试据真实契约；raw name 保留、未知工具候选独立。 |
| D08 | P0 | 官方 manifest 精确分类、自建/第三方同名/MCP 前缀不会误计；stdio/HTTP 不自动推断扣减；9条样本分类 4/4/1。 |
| D09 | P0 | 会话/轮次/项目/父子代理身份按真实映射；删除/未关联显示；父子聚合总量守恒，不能重复计数或跨 workspace。 |
| D10 | P1 | 汇总与分页一致，稳定排序、过滤/空记录、100k 数据有界查询、topN 不冒充总数。 |
| D11 | P1 | 两类已知样本 71/35 vs 26/27，只有资格满足才可显示 +45/+8/+53，未知 zread 不填0，账号未知仅并列；11月1日无凭据不得归因其他设备。 |
| D12 | P1 | 快照去重/账号隔离/乱序/跨 reset/额度降低或套餐变化/缺日/部分观测；旧周期观测量不累加、不回填本机调用，动态 denominator。 |
| D13 | P1 | 默认共享现有请求、隐藏窗口/禁用不新增请求；同 key 单飞，保留 backoff/freeze，持久化保留上限、清理仅插件快照。 |
| U01 | P0 | 实际上下文 Popover 两个入口唯一；保留5小时、更多、重置、MCP info、压缩；sidebar/其他区域不误挂。 |
| U02 | P0 | 真实点击/键盘打开两个独立内容的共用 Dialog，父 Popover 隐藏后仍可用；Escape/X/遮罩/focus 恢复，聊天 Enter 不被吞。 |
| U03 | P0 | summary 数字与原生条同 source/scope；历史范围切换不改实时额度；来源/覆盖/更新时间/未验证文案正确。 |
| U04 | P0 | records 真查询、搜索、筛选、分页、详情下钻；导航已证实可用或禁用并说明，不乱跳、无假按钮。 |
| U05 | P1 | 会话/项目/工具/代理排行一致，下钻与返回保留筛选，长名/草稿/子代理/未关联正确。 |
| U06 | P1 | 工具对照 Tab 和 MCP 历史 Tab 差异正确；MCP 无服务器历史时不展示虚构分类；快照缺日与零区分。 |
| U07 | P1 | 深/浅主题、中文/英文、320/375/520/640/820/1280px、480px高度、长名/数字、空/少/多；无横滚、遮挡、裁切、空白过大。 |
| U08 | P0 | 多窗口/分栏/rapid tab/filter/账号切换、关闭期间迟到响应、host 重绘、热更 2 次，入口和 listener 不重复；scope 不能串。 |
| U09 | P1 | 设置全部接线、重启后持久化；总 quota 关闭不联网、本机统计关不查 DB、两个按钮独立开关。 |
| U10 | P1 | 导出真实当前筛选，CSV 转义/公式注入、用户手动触发、脱敏和大小限制、清理确认不删原始记录。 |
| S01 | P0 | IPC 拒绝错误 sender、scope、无效参数、超大 page、任意 SQL/URL/path、旧 epoch；XSS/恶意会话名只作文本。 |
| S02 | P0 | 无凭据、完整 DB、raw tool 输入输出、敏感错误进入日志/renderer/relay；WorkBuddy/remote/mobile/Web 无权限时 gate 隐藏。 |
| S03 | P0 | 现有 quota 安全、provider revocation、ctxbtn、reset、压缩、速度、子代理、原始状态栏测试全适用通过，未引入无关回归。 |
| R01 | P0 | 当前真实构建、语法检查、相关+全量适用测试、sync/manifest 验证 PASS，分发副本一致；命令/退出码可复核。 |
| R02 | P1 | 性能基线与改后对比，100k合成数据、有界 CPU/内存、请求数、UI 时延；没有新增高频轮询。 |
| R03 | P0 | 真正运行路径验证，保留热修、原子部署/backup，实际 generation/日志/UI 生效；冷文件需重启明确 blocked，未擅自重启。 |
| R04 | P1 | 使用实际 Electron 截图（或无权限明确 blocked），截图清单见下；不能拿无头 demo 冒充。 |
| R05 | P0 | 文档、兼容矩阵、回滚、剩余 blocker、两轮 review 与修复证据；用户差异保留，未远端发布。 |

## 核心 fixture 情况

`contracts/samples.json` 是明确标注的合成边界和用户调查汇总。至少覆盖：两个已用为零的正常快照、缺 total_usage/业务失败、scope mismatch、limit unknown、同一天快照 0→5→9→9（最终观测9而不是23）、缺日、跨期0、同周期下降、限额变更、重复 call id、未知分类、失败/运行/删除会话、时区边界、credits only、无小时数据、空/部分历史。用实际脱敏字段另建真实契约 fixture，不将 demo JSON 作为真实服务结构。

## 真机验收截图清单（路径随项目规则）

- `01-context-entry-dark` 和 `02-context-entry-light`：原生两格新增入口。
- `03-tool-overview`、`04-tool-records`、`05-tool-sessions`、`06-tool-compare`。
- `07-mcp-overview`、`08-mcp-records`、`09-mcp-sessions`、`10-mcp-history`。
- `11-record-drawer`、`12-settings`、`13-narrow`、`14-empty`、`15-stale-or-unavailable`。
- 避免截取私人会话标题、账号标识或敏感资料，截图可脱敏。真实数据故障场景可用宿主认可的隔离 fixture 验证并标注测试环境，不诱导真实账号异常。

## 测试执行建议

先按当前 AGENTS/tests 读取项目实有命令，验证 Python 版本与 Node 支持、VM harness/real browser/Electron 的职责；针对 `tests/quota-*.test.cjs`, `tests/overlay-ctxbtn.test.cjs`, `tests/overlay-quota-*.test.cjs` 与 Python 工具查询测试增加实际行为覆盖。mock HTTP 只在测试中，使用已脱敏真实响应结构；不联网付费。主代理独占 build/sync，生成产物差异可追到分片。审查发现必须跟踪至重跑证明。
