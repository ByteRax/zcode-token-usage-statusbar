# 三方源码与实际数据取证

## A. 资产发现和保护

用当前环境工具查询实际运行的 ZCode 可执行文件路径和版本，记录 hash、实际 resources/app.asar、是否开发构建/旧备份/已注入。候选位置仅供发现：macOS `.app/Contents/Resources`，Windows 应用安装目录 `resources`，Linux 安装目录/AppImage 当前挂载路径。不要整个磁盘全量搜、不要扫描无关账号。若运行版与本机 checkout 不一致，以发行版实际行为为运行依据，以开源版为实现线索；所有分歧记录矩阵，不修改宿主。

证据目录在本地私有临时路径，权限最小；不要复制整个 asar 或数据库到仓库，不要发布源码衍生敏感信息。只保存 SHA256、版本、路径的脱敏相对名、函数/行号、字符串命中、最小的字段类型/计数样本与测试夹具。源文件可能含私密内容，不直接把整段日志或认证头传给代理。公开证据见 `reference/PUBLIC_EVIDENCE.md`。

## B. 开源 checkout 追踪（S1）

- 读取本地 `git rev-parse HEAD`, `git status --short`，定位真实 `CodingPlanUsageRemainingPanel.tsx`；用 `rg` 追 `monthlyToolLimit|resolveMcpQuotaLimit|chat-context-usage-trigger|onUsageClick` 的调用方，区分 sidebar 和原生上下文 Popover。比较原生标识、卡片结构、i18n key、主题 token、选中 provider 与 scope、portal 生命周期、会话打开 API。
- 追 `IUsageStatsService`、`getCodingPlanUsageSnapshot`、`getEntitlementSnapshot`、`fetchMcpQuotaSnapshot`、`matchesMcpQuotaScope`、`officialMcpCredentials`、mapper/range、transport descriptor 到真实进程/API。明确请求的身份由谁生成（只记函数/头名，不读值），是否可受控复用、失败会否静默归零、最大时间窗、历史分桶和限流。旧 /tool-usage 与新 credit-usage 不是同一个统计单位。
- 追 runtime producer、UsageStore schema/migrations/index/retention、toolCallID/upsert 主键、session parent/turn 映射、错误/取消、官方 MCP manifest/provider identity；确认 stdio/HTTP、远端或草稿/子代理落库差异。官方服务桶策略与 aggregate 不是一一对应。
- 记录相关源码测试以及现有 UI 打开统计/会话方式；若只有私有内部 API，不构造猜测调用，更不能跨进程调用任意模块。

## C. app.asar（S2）

1. 对实际文件记录 size/mtime/hash（不锁写、不重打包）。在私有临时目录使用已安装且受信的 asar 工具（如项目已有 Python reader 或本地 @electron/asar CLI）进行只读 list/最小 extract-file；不要运行不受信下载脚本，不必联网安装。可用 `tools/inspect_readonly.py --asar PATH` 做限量索引查找，另用 `--scan` 显式扫描压缩包内 JS/JSON 关键词。该探针不是反编译器，不读取 unpacked 文件。若打包格式不支持则返回不支持，用当前项目安全解析器。
2. 定位 UI bundle、服务端/主进程/preload 模块、source map（如有）。优先验证 strings + 调用路径：quota/limit、tool-usage、credit-usage/usage-detail、/api/v1/mcp/usage、TIME_LIMIT、MCP_USAGE_LIMIT、total_usage、server_time、next_refresh_at、tool_usage、chat-context-usage-trigger、ZCode MCP、usage stats channel、official MCP plugin IDs。不能因字符串存在就声称路径实际执行。
3. 无 source map 时记录 bundle 相对路径、blob/hash、字节 offset、周边符号的行为描述；比较本地开源实现（别假定 261–264 行仍相同）。从真实应用 UI/日志（只读、无敏感值）核验活跃代码路径、popover 锚点、标题/进度条、点击区域、scope/选中账户。在已有受控 Electron 检查通道可用时检查 DOM 和真实指针，不新增调试端口、不读取 token。
4. 对 asar 已注入状态，定位当前实际 loader 与运行目录，不将已修改发行版 hash 当原厂 hash。分析完成清理临时提取文件；不改 archive、unpacked、主应用及用户数据库。

## D. SQLite（S3）

通过插件实际 `resolve_host/connect` 与 host dataBaseDir/workspace scope 识别所有适用 DB，先检查路径存在，URI `mode=ro`、`PRAGMA query_only=ON`、低超时，使用正常 WAL 可见性。不能 `immutable=1` 忽略 WAL，不能开写连接 fallback、执行 DDL、checkpoint 或 ALTER。不要复制 DB 取证。无访问权限/锁占用/损坏时报告不可用，独立显示账号额度。

只读 schema 建议（根据实际名称选择，不直接执行不受控 SQL）：
```sql
PRAGMA user_version;
PRAGMA table_info(tool_usage);
PRAGMA index_list(tool_usage);
-- 仅根据已确认字段，查询必要的匿名计数/范围，不输出行内容：
SELECT COUNT(*), MIN(started_at), MAX(started_at) FROM tool_usage;
SELECT status, COUNT(*) FROM tool_usage GROUP BY status;
```

- 确认字段/类型/空值、表/索引、记录写入阶段、同一 tool call upsert 是否多条、time unit、实际 retention；不要仅用字段名猜秒/ms，结合 producer 和样本范围确认。
- 确认 sessionId、callId、turnId、会话实际轮号 join 方式（不能把 DOM turnId 或 productTurnId 当 DB id）；parent/child/workspace/remote source；无明确账号归属的记录只能标「当前设备」，无法定位用 ID 的安全短显示/已删除占位。
- 用本机范围只读聚合核对 U02/U03（日期是调查当时，按实际当前区间重新计算）；确认数据可能保留不完整。选取脱敏最小 fixture（重命名 id/会话标题，不含路径/输入输出）。确认查询计划、索引情况与 DB 锁表现，不能新增宿主索引。

## E. 服务端数据（S4）

按当前实际应用选中 provider、个人/团队 scope，优先复用已授权宿主服务或插件成熟的 quota client adapter，使用现有白名单与授权 resolver，不复制认证值。每次只读请求记录脱敏：请求方法、官方域与路径模板、参数名/类型、scope 匿名 ID、状态/业务 code、响应 schema、时间单位、可选字段、请求耗时、fetchedAt。遇 auth/no_plan/429 使用原有冻结/退避，禁止穷举接口。不得请求额外无关统计/其他账号。仅通过正常应用界面触发历史统计或已有客户端合法只读能力，若无法安全读取真实接口，就标记未验证。

| 能力 | 验证事项 |
|---|---|
| BigModel 当前周期 | TIME_LIMIT/unit/number、总/已用/剩余字段语义、percentage 已用、nextResetTime、重置身份、个人/团队正确路由 |
| BigModel 历史 | 实际发行版走 tool-usage 或 credit-usage/usage-detail，返回分类 code/name、counts vs credits、零与缺失、日期/小时轴、max range、无数据或错误信封 |
| MCP 当前额度 | aggregate total_usage；server_time、next_refresh_at（确认秒/ms），provider/scope，业务错误与无资格，是否缺 limit；无 bucket 明细就不造分类 |
| MCP 分类与计费 | 核对官方插件注册/manifest、tool 原始名、transport；不要凭 mcp__ 前缀或 stdio 推断实际收费，不发任何试探性付费调用 |
| 账户/本机对照 | 对齐统计区间/时区/指标/分类；scope 不匹配时不计算差值；账号不明仅并排展示并说明限制 |

优先保留服务器原始成功响应的字段存在性（不是完整敏感 JSON），mapper 补零的行为不得污染新 UI。服务端/本机范围不一致或单位不同不对账。历史接口若成功返回显式空或契约明确保证零才显示 0。避免推断 plan 周期=自然月。

## F. 证据矩阵模板与 Gate 判定

| Evidence ID | 来源/版本/hash | 文件:行号 / bundle offset / schema | 可复验步骤 | 结论 | 状态 | 功能影响 |
|---|---|---|---|---|---|---|
| E-001 | 实际填 | 实际填 | 实际填 | 实际填 | VERIFIED_RUNTIME / VERIFIED_SOURCE / USER_REPORTED / PROPOSED / UNVERIFIED / BLOCKED | 实际填 |

生成 `CAPABILITY_MATRIX.md`（可并入 EVIDENCE.md），每一行注明支持版本、scope、数据覆盖、单位、不可用原因、降级 UI 和测试。公开代码与当前 asar 不一致时，在证据矩阵列出差异、测试旧/新契约、选择当前运行路径，不针对公开 main 硬编码。缺 app.asar 时可先完成已证实功能的实现和测试，但「实际发行版核验」必须保持 blocked。
