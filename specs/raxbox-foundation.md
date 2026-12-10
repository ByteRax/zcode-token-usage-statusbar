# RaxBox Foundation 基础建设规格

状态：P01（基线、耦合审计与规范）依据当前 main 的只读审计定稿。后续阶段遵循「先改本规格再实现」；
候选设计与外部工作包（RaxBox Foundation 工作包）冲突时，以本规格与仓库规则为准。

## 0. 目标与非目标

目标：在不改变任何现有行为的前提下，为「一仓多宿主」建立可验证的基础——host registry、
数据/事件公共契约、两宿主（ZCode / WorkBuddy）纵向贯通、跨宿主质量与分发基础设施、
新宿主（DeepSeek Harness / Kimi Code / MiniMax Code）的证据驱动预研。

非目标：不新建仓库、不改插件技术身份、不引入常驻服务 / 新端口 / 强制依赖（Node/npm/Python 第三方）、
不做大而全重构、不统一凭据格式、不合并 host（数据源）与 agent（执行客户端）。
正式发版、tag、渠道分支写入、GitCode 镜像写入、真实仓库改名均为独立审批事项，不随阶段执行。

## 1. 不变量（任何阶段不得破坏）

1. **旧身份冻结**：插件 name `zcode-token-usage-statusbar`、市场 `zusage-marketplace`、完整插件 ID、
   两份 plugin.json 与根 marketplace.json 的一致性、`ZUSAGE_*`/`ZCODE_*` env 族、CLI/MCP 签名与
   退出码、旧配置键（含显式 `false`、未知键保留、损坏不重建）全部不变。
2. **默认行为冻结**：ZCode 构建恒 `zcode` 宿主；装了 WorkBuddy 不改变 ZCode 判定；`resolve_host`
   优先级（显式 > env > config 非 auto > agent 跟随 > auto > 默认）不变；未知 host 拒绝（exit 2 /
   MCP ValueError / `unsupported_host`）不变。
3. **数据只读**：宿主库只读打开（`mode=ro` 优先、全程只 SELECT；既有 `_open_ro` 在 WAL shm
   不可用时的普通连接降级保持原样，新增查询面失败不回落，如 `_ud_open` 先例；只读子命令
   另加 `PRAGMA query_only=ON`）；不新增采集（提示词、回复、工具参数、密钥）；
   不把 host 与 agent 合并判定。
4. **分发纪律**：`zusage.py` 是单文件分发（远端子查询只保证目标机存在该文件）；`src/` 分片是
   拼接源，`overlay.js` 等单文件产物由其生成并随仓库提交；六处分发清单对账不放宽；
   WorkBuddy 独立构建不进 ZCode Release。
5. **Python 3.8+ 标准库**、原生 JS/CJS、既有拼接构建不变。
6. 仓库规则（AGENTS.md 与 `.zcode/rules/`）比本规格更严格时以规则为准。

## 2. 决策记录（ADR）

### ADR-0001 「远端 CI 门」的裁定

外部工作包要求每阶段「远端 CI 通过」后合并；本仓 CI（`.github/workflows/ci.yml`）仅按日程
（每日 04:00 北京，只跑 main）与手动 dispatch 触发，且仓库规则明确**不主动触发远端 CI**
（2026-12-04 定案：runner 分钟自费、验证职责由本地 `scripts/check_all.py` 承担）。
裁定：阶段合并的强制门 = 本地 `check_all.py` 完整套件（冻结树）+ 两轮独立清洁审查 +
分发清单校验；远端 CI 改为**只读回读**——记录最近 schedule run 的 main 健康与失败归因、
PR 上 `gh pr checks` 的实际检查（本仓无 required checks）。不 dispatch、不等待日程跑完才合并。
依据：工作包自身条款「若包与最新仓库规则冲突：安全与当前规则优先；将冲突记录到证据」。

### ADR-0002 host registry 内嵌 `zusage.py`

`zusage.py` 单文件分发的硬约束（见 §1.4 不变量）：远端执行通道只在目标机拉起单个 `zusage.py`
子进程，任何**顶层无条件 import 的新本仓模块**都会打断远端子查询。因此 registry 以进程内纯
逻辑实现于 `zusage.py` 之内（或走既有「可选伴随模块 + `try/except ImportError` 降级」模式，
如 `token_pricing`/`usage_stats`/`wb_usage` 先例）；不新增强制伴随文件、不做动态插件加载。
registry 封装现有判定（`HOST_CAPS`/`resolve_host`/`detect_agent`/能力域），旧入口委托但输出逐字节不变；
对未知显式新宿主 fail-closed。证据：`resolve_host` 的 agent 跟随分支是 agent 与 host 判定的
唯一交汇点，registry 必须原样保留该分支语义（ZCode 构建恒 zcode）。

### ADR-0003 证据与台账在仓库外

阶段证据（基线报告、审查台账、gate JSON、CI 归因）存放于仓库外独占目录，不入库、不进 PR——
避免本机路径与运行细节进公开历史；PR 只带脱敏摘要与可公开的 CI URL。仓库内只沉淀
长期有效的规格、ADR、规则与测试（不写会漂移的行号、用例数、PR 号）。

### ADR-0004 阶段推进与 PR 策略

每阶段从最新 `fork/main` 新开 worktree 与独立分支（`raxbox/foundation-pXX-*`）；阶段内可多个
小 PR，PR 串行收口；合并方式用仓库允许的普通合并（本仓保护无 required checks/reviews，
`enforce_admins` 仅限 force push/删除）；合并后回读 merged 状态再进下一阶段；禁止直接推 main、
force push、改保护。基线失败定责先于重构：两树同环境复现、逐一归因，测试缺陷修测试、
产品缺陷修产品，不在基线红上叠加新改动。

## 3. host / agent 现状与 registry（P03 已落地内省层；显式路由 follow_agent 已入 resolve_host/host_source）

现状事实（P01 审计结论，符号级）：

- 判定核心都在 `zusage.py`：`HOST_CAPS`（静态能力表，未知宿主回退 zcode 拷贝）、
  `resolve_host`（六来源优先级）、`host_caps`（WB 运行时按 `_wb_usage`/`_pricing` 缺失降级）、
  `connect`/`host_of`（连接标记优先、无标记回退全局判定）、`detect_agent`（env > 插件根 env >
  manifest 目录 > 默认 zcode）、`overlay_mode`/`node_candidates`（agent 启动策略，唯一生产
  消费点在 `usage_mcp.start_agent_overlay`；`agent_strategy` 目前仅测试引用）。
- DB 路径解析三端镜像（`zusage.resolve_db_path` ≡ `token_rate._default_db_path` ≡
  `inject-main.cjs` 的 `resolveHostDbDir`/`resolveConfiguredDbPath`）：env 双别名 →
  CLI config `storage.sessionDbPath` → `dataBaseDir` 新鲜度仲裁 → HOME 默认；另有
  `hosts.zcode.db_path` 显式覆盖三端同款。registry 不得只改一处。
- WorkBuddy 数据面：`session_usage` SQL 在 `zusage.py` 的 WB 段；正文 JSONL 解析在 `wb_usage.py`
  （`providerData.rawUsage`，去重键 conversationRequestId+stepSeq）；`zusage → wb_usage` 单向
  可选 import。快照 WB 帧对齐补 `provider_fallback:""`、`scnet_estimate:null`、`remote_*` 恒空。

registry 候选（P03 落地情况：1/4 延后至出现真实消费者（P05/P06），2 部分落地、3 结构性满足；
当前交付=registry 内省层 + resolve_host/host_source 的 follow_agent 显式路由，见上）：

1. 【延后】显式 `HostContext`（`data_host_id` / `agent_id` / 实例与 profile 的 opaque 隔离键）
   路由新接口；旧函数签名与输出不变（façade 委托）。
2. 【部分落地/结构满足】注册表静态、内置两宿主；别名归一化沿用 `_HOST_ALIASES`（registry_aliases
   只读副本）；重复注册因 registry 从常量派生而结构性不可能；未知宿主 fail-closed（registry_host→None；
   旧三通道 unchanged_host 口径未动：CLI exit 2 / MCP ValueError / unsupported_host）。
3. 能力域两分：数据读取（决定读哪个库）与承载宿主 UI/动作（决定在哪安装/显示）——
   「数据源支持 ZCode」不得推导出「在 WorkBuddy/CLI 装 asar 或显示账号切换」。
4. 【延后】缓存能力键含 host、agent、版本、实例与探测代际；未知/未探测不声称支持、不显示假零
   （无缓存消费者前不引入）。
5. 高危区（改动前逐项过守护测试）：三端 DB 路径镜像链、快照 caps 投影、CLI/MCP/serve 输出契约
   与退出码、六处清单登记、配置键与 env 双族（`ZCODE_CREDENTIAL_SECRET` 同时是 v1 派生与
   v2 managed secret 源，禁「顺手归一」）。

### 3.1 S02（Phase II）：可调用 Adapter Registry 与 reader 分派

Phase II 的 S02 把 P03 的「内省层」升级为**可调用的 reader 路由层**。原则（ADR-0002 不变）：
全部逻辑内嵌 `zusage.py` 单文件；旧入口语义逐字节保持；新入口严格 fail-closed。

事实表与注册表：

- `_BUILTIN_ADAPTERS`：模块级静态表，`host_id → adapter 描述`。adapter 描述含
  `reader`（零参工厂，legacy 语义只读连接，含 WAL shm 降级）；S03 起内置条目另含
  `strict_reader`（§3.2 严格工厂，query_only、无 fallback）；「builtin」不存储——由
  `registry_adapters()` 以 `host in _BUILTIN_ADAPTERS` 动态派生。zcode 工厂 =
  `_open_ro(zcode_db_path(), "select 1 from model_usage limit 1")`；workbuddy 工厂 =
  `_open_ro(workbuddy_db_path(), "select 1 from session_usage limit 1")`——即现
  `connect()` 内部两行原样搬入工厂，探测 SQL、fallback、timeout 全部不变。
  路径/别名/caps 等事实仍只此一份（`zcode_db_path`/`workbuddy_db_path`/`_HOST_ALIASES`/
  `HOST_CAPS`），注册表不复制事实，只绑定 reader。
- `_ADAPTERS`：运行时分派表，import 时从 `_BUILTIN_ADAPTERS` 逐条目浅拷贝播种（条目
  形状 `{"reader": fn}`）。`registry_register(host_id, reader)` 是唯一注册缝：host_id
  必须是 str 且去首尾空白后非空、reader 可调用、不得与已注册 id（含内置两宿主）重复
  （ValueError，fail-closed）。生产代码
  （zusage.py / usage_mcp.py / 其余分发文件）**从不调用** `registry_register`——它只服务
  测试注入与后续阶段的显式扩展点；内置条目不可被 `registry_register` 覆盖。
- registry 内省扩展走**新函数** `registry_adapters()`：返回当前注册表全部条目
  （`[{"host_id", "builtin"}…]`，稳定排序），含测试注入的 id。既有 `registry_host()`
  条目（host/label/caps 三键）与 `registry_describe()` 顶层键集
  （capability_domains/hosts/agents/aliases）**一字不改**——Phase I 棘轮
  （tests/test_host_registry.py `test_registry_shape_stable`、tests/hosts/fake_host.py
  的逐键契约自校验）钉死了这两个形状，registry_host 加键会破坏模板契约比对，
  registry_describe 加键会破坏形状棘轮；新增函数是纯增量，旧断言零削弱零改动。
  `registry_adapters()` 同样纯函数、不触文件系统/不探库（H06 纯净性口径）。

分派与旧兼容：

- `_adapter_open(host_id)`：唯一分派函数。`_ADAPTERS.get(host_id)` → `entry["reader"]()`；
  未注册返回 None（调用方决定 fallback 或 fail-closed）。
- `connect(host=None)` 改为 façade：`target = resolve_host(host)`（优先级/别名/auto 语义
  不动）→ `con = _adapter_open(target)`。对两个内置宿主，行为与旧实现逐字节一致（同一
  工厂体、同一连接标记 `con.zusage_host = target`）。注册表缺内置条目（只能由测试变异
  造成）抛 `RuntimeError("adapter not registered: ...")` fail-closed，绝不回退 if/else——
  这是分派权移交注册表的语义保证。
- `open_registered(host_id)`：新严格入口（S02 起供新代码与测试使用）。精确 id 查
  `_ADAPTERS`——不做别名归一、不读 env/config/`_HOST_OVERRIDE`、不回退默认宿主；仅对
  id 做去首尾空白的对称归一（register 与 open 两侧同款 strip，非别名解析）；空 id /
  未注册 → `ValueError`（消息含合法 id 列表）；成功连接同样打 `zusage_host = host_id`
  标记（fake 等新宿主标记自身 id，`host_of()` 原样返回）。旧 `connect()` 不改签名不改
  语义；新调用方一律走 `open_registered` 或（S03 起）`HostContext`。

Fake Host（扩展性证明，R04）：

- **真实 in-memory reader 落独立夹具 `tests/hosts/fake_contract_reader.py`**（新文件）：
  `sqlite3` 内存库（`:memory:` + schema 子集），工厂经 `registry_register("fake-contract",
  reader)` 注册。声明式模板 `tests/hosts/fake_host.py` **一字不动**——门 2 白名单禁模板
  import sqlite3，可执行 reader 与模板分离正是为保住该白名单。
  生产注册表不包含 fake——注册只发生在测试进程内。
- 证明口径：fake 与 zcode/workbuddy 走**同一个** `_adapter_open` 分派（无任何
  `if host_id == "fake-contract"` 特判分支）；渲染层按 `host_of(con)` 的等值判断分派，
  未知标记自然走通用非 WB 分支——fake 不冒充 zcode（标记是 `fake-contract`）。
  新增适配器不改通用查询分派 = 仅调用 `registry_register` 即可被 `open_registered` 路由。

生产证明与断路变异（R01/R06，Phase II 硬门）：

- 真实入口 = `python zusage.py now` 的 CLI 链（`main()` → `connect()` → `render_*`）与
  `usage_mcp.py` `token_usage` 链（同一 `zusage.connect`）。变异 = 进程内把
  `_ADAPTERS[HOST_ZCODE]["reader"]` 换成 sentinel（抛错/返回标记连接）后调用真实分派函数
  （`zusage.main(["now"])` / `tool_token_usage`）：正常输出必须变为失败或改变，
  `--host workbuddy` 链路不受影响；恢复原 factory 后全绿。仅断言 `registry_host` 被调用、
  或实际仍有 if/else 决定 reader 的实现不通过门禁。
- 旧 golden（连接标记、fallback、probe 失败不新建库、未知宿主默认 zcode）由
  tests/test_host_registry.py 既有断言继续锁定；新增 tests/test_adapter_registry.py 锁
  注册表分派、open_registered fail-closed、fake 同分派、变异正反例。

单文件与兼容（R05）：改动全部内嵌 zusage.py；不新增 import；usage_mcp.py 只在被测路径
上继续调用 `zusage.connect`（其 normalize_host ValueError 契约不动）。`sync_plugin.py`
同步两份插件副本；六清单不变（无新增分发文件）。

### 3.2 S03（Phase II）：HostContext、五态能力与严格只读查询

Phase II 的 S03 在 S02 注册表之上落显式 HostContext 与严格查询路径。原则不变：内嵌
zusage.py 单文件、legacy 行为逐字不动、新路径 fail-closed 且错误可审计。
（注册表外既有直连读者——`_pet_events_open_ro`/`_tool_usage_open`/`_ud_open` 三处
恒 zcode 的特性专用读与 doctor 诊断逐库探测——不属 connect 分派命题域，本阶段不触碰。）

HostContext（不可变）：

- `class HostContext`：`__slots__` 全字段，构造后禁改（写属性抛 `AttributeError`）。
  字段：`data_host_id`（注册表精确 id）、`agent_id`（AGENT_* 常量或 "cli"）、
  `machine_id`（sha256(hostname + 固定盐)[:16] 十六进制——不透明派生 token，不落
  主机名/硬件序列号/路径明文）、`host_instance_id`（`"inst-" + os.urandom(8).hex()`，
  进程内唯一，不承诺跨重启）、`profile_id`（显式传入 str 或 None）、
  `scope_limited`（profile 为 None 时 True——不发明跨账号身份）、
  `generation`（进程内单调计数 int，运行/流代际，不等于持久实例）。
- 构造校验：`data_host_id` 必须已注册（`_ADAPTERS` 成员）否则 ValueError fail-closed；
  `agent_id`/`profile_id` 类型与长度有界（str、≤128、非空约束按字段语义）。
- `default_context(host_id=None)`：可信本地入口工厂（host 缺省走 resolve_host；
  agent=detect_agent）。context 只由受控入口构造，不接受任意 client path。

严格只读路径（C02）：

- `_open_ro_strict(path, probe)`：`mode=ro` URI + 连接后 `PRAGMA query_only=ON` +
  打开前路径存在性检查；**无普通连接 fallback**（与 legacy `_open_ro` 的 WAL shm
  降级分离）；失败按因分类抛（文件不存在 → `FileNotFoundError`、锁定/损坏 →
  `sqlite3.Error` 原样、URI 不可表达 → OSError/ValueError 同 `_ro_db_uri` 契约）。
  新路径绝不静默读另一个库、绝不新建库。
- `open_context(context)` → `ReadSession`：capability gate 白名单放行
  （supported/partial/experimental；unknown/unsupported 拒绝）后按注册表条目打开
  strict 连接——内置条目走 `strict_reader` 工厂，仅 reader 的适配器（如 fake）走
  `reader` 后统一补 `PRAGMA query_only = ON`；`get_usage(query)`/`close()`（幂等，
  open 成功后的关闭由调用方 finally 保证——`usage_v1_query` 即此形态）。
  query 显式 scope：`since_ms`/`until_ms`（半开 [since,until)，≤2^63-1 否则
  ValueError）与 `limit`（默认 200、上限 1000，越界 ValueError）。

五态能力（C04）：

- `adapter_capabilities(host_id)` → `{"host_id", "data_read", "reason",
  "observed_at_ms", "health", "permission"}`；`data_read` ∈
  supported/partial/experimental/unsupported/unknown。派生（单一事实源 = 注册表 +
  host_caps 既有语义）：未注册=unknown；注册=supported；WB 且 `_wb_usage`/`_pricing`
  缺席=partial（与 host_caps 运行时降级同因）；experimental 预留给 S08。
  health/permission 独立字段：本阶段 supported 场景恒 `"ok"`/`"granted"`，
  unknown 场景 `"unknown"`（不假报）。纯派生函数、不触库不探文件（H06 口径）。
- `open_context` 消费 gate：非白名单（unknown/unsupported 等）一律拒绝 → `ValueError`（含 reason）；
  capability gate 摘除变异 → `open_context`/`usage-v1` 必须红。

真实新入口（C01 生产证据载体）：

- `usage_v1_query(context, query)`：严格 scoped 查询，返回结构化 dict
  （`{"ok", "host", "capability", "rows", "coverage", "query"}`；行集为合成库下的
  model_usage 同构投影）；经 CLI 子命令 `usage-v1`（opt-in，机器可读 JSON stdout）
  暴露为真实公开入口。S04 在此之上补真实 reader 分页、UsageRecord quality 与
  统计消费者。
- CLI 形态：`python zusage.py usage-v1 [--host <id>] [--since-ms N] [--until-ms N]
  [--limit N]`；无 argparse（与全仓手写分派一致，`_extract_host_flag` 不覆盖该子命令
  的 `--host`——usage-v1 自行解析其参数并构造 context，不写 `_HOST_OVERRIDE`）。
  错误输出：`{"ok": false, "error": {"code": ...}}` 单行 JSON 到 stdout + 退出码 2
  （未知宿主语义与旧 `--host` 未知一致）。旧子命令表与其 golden 零改动。

隔离与生命周期（C03/C05）：

- 同宿主双 instance/profile：两个 HostContext 各自 opaque instance/profile，连接按
  context 各自打开，同 session/request 并发 interleave 无串；跨 host 相同 id 不互认
  （context 键含 data_host_id）；错误隔离（一个 context 的 busy/损坏不影响另一个）；
  `close()` 100 次幂等无泄漏。probe 有界：capability 纯派生 + reader 一次打开，
  无重试循环无扫描；缓存不建（无真实需要）。

Legacy 不变（C06）：

- `connect()`/`resolve_host`/`host_caps`/CLI 报表/MCP token_usage/三端 DB 路径镜像
  零改动；`usage-v1` 是唯一新增 CLI 子命令，追加在 main() 手写分派尾部特性子命令区
  （`pet-events` 同区），先于通用 `con = connect()` 行——旧子命令表与未知子命令
  return 0 契约不变。

测试与变异（新增 tests/test_host_context.py）：

- HostContext 不可变性/校验（未注册 host 拒绝、字段有界）；machine/instance 不透明
  （无主机名明文）；usage-v1 CLI 真实链（合成库）出数 + strict 连接写拒绝断言
  （query_only PRAGMA 反证）；capability gate 摘除变异 → usage-v1 红、legacy 出口
  不受影响；双实例并发 interleave；close 100 次；C06 全量 legacy 回归继续绿。

### 3.3 S04（Phase II）：UsageRecord v1、公共统计与兼容投影

S04 在 S03 的 usage-v1 之上落统一用量记录与真实统计消费者。原则不变：内嵌单文件、
legacy 输出逐字节不变、新契约独立 fail-closed。

UsageRecord v1（纯逻辑层，无宿主依赖）：

- `USAGE_RECORD_VERSION = "1"`；`usage_record_v1(row, host_id, observed_at_ms=None, covers=frozenset())`
  把 adapter 行（`ReadSession.get_usage` 的行 dict）投影为 v1 记录：
  - `identity`：`record_key`（`<host_id>:<稳定源键>`：zcode=`model_usage.id`、
    wb=`session_id@updated_at` 派生 opaque，不泄漏路径）、`data_host_id`、
    `session_id`/`turn_id`（wb 会话行 turn 维度 unavailable）；
  - `metrics`（每项 `{value, quality, source, method, observed_at_ms, stale}`）：
    zcode 行 input/output/cache_read/cache_write/reasoning=reported（源列缺失/None →
    value=null + `unavailable`，绝不造 0）；`generation_window_ms`=derived
    （**经 usage_stats.row_gen_ms 单点实现**——zusage `_row_gen_ms` 内委，covers 规则
    由 adapter 层经 `_provider_first_token_cover_rules(con)` 传入；可选伴随缺席时用
    zusage 内联兜底，不再退 raw duration）；rated 资格=窗口落 `MIN_GEN_MS ≤ w <
    MAX_GEN_MS` 半开界 **且 output>0**（与 legacy request_stats 的 noOutput 规则
    一致），承载于 `rate_sample.eligible`；`ttft_ms` reported（>0 才有效）；
    `output_tps`=derived（仅 eligible 样本，`rate_sample` 携带 eligible tokens/ms）；wb 会话行 input/output 分项、窗口、ttft、tps 一律
    `unavailable`（value=null）——wb 逐请求分项在正文 JSONL（S06 接线），
    本阶段绝不以会话聚合冒充请求分项；
  - quality 不变式：`unavailable ⇒ value=null`；其余 quality ⇒ 非负有限数
    （投影自产坏值 fail-closed 抛 ValueError）；
  - 时间统一 UTC epoch ms（源即 ms 整数透传）。
- `usage_v1_query` 输出加 `schema_version` 与 `records`（v1 记录列表；`rows` 保留为
  兼容投影——规格此处补记 S03 实现已有的 `profile`/`scope_limited` 两键）。

公共统计（U07 生产消费者）：

- `usage_stats_summary(records)` 纯函数：token 合计（只计 reported/derived 非空值，
  unavailable 计入 `coverage.unavailable_*`）、rated tps 加权均 =
  Σeligible_output_tokens / Σeligible_window_ms × 1000（分母只用对应可用窗口，
  绝不平均各记录 tps）、请求/会话计数；同 `record_key` 重复：首见保留 +
  `coverage.duplicates` 计数（partial→terminal 的完整 reconcile 在出现真实 partial
  生产者时于 S05 启用，本阶段契约与计数先落）。
- 生产接线：`usage-v1 --summary` 在真实 CLI 链尾部消费 v1 记录与聚合（opt-in 新
  flag，旧输出零改动）；断路变异 = 破坏投影 quality 规则或窗口判定 → usage-v1
  --summary 必红，legacy 出口不受影响。

S03 遗留收口（随本阶段一并）：

- gate 白名单改由 `CAPABILITY_STATES` 结构派生（`_OPENABLE_CAPABILITY_STATES`，消费常量本身）
  + 派生一致性断言；`ReadSession` 的 `con.zusage_host` 赋值并入 try/close（第三方
  reader 落地前的连接泄漏隐患）；规格 :223 C04 措辞改「非白名单一律拒绝」；
  snapshot/serve/main 的窄捕获面放宽为含 `RuntimeError`（S02 遗留前瞻加固，
  行为差异仅限生产不可达路径）。

测试（tests/test_usage_record.py 新增 + test_host_context.py 增补）：

- v1 quality 不变式矩阵（unavailable null / 负值 fail-closed / rated 资格承载于 rate_sample.eligible）；
  zcode/wb 双夹具同投影对账；dedupe 计数；summary 加权均手算对账（同夹具与
  usage_stats.aggregate_requests 同值互证）；`--summary` CLI 真实链出聚合块；
  mutation 三件套（quality 造 0 / 窗口判定破坏 / gate 摘除）真实入口红；
  partial 放行腿（WB _wb_usage=None → partial → open_context 可开）；
  open_context(非 HostContext) 拒绝；legacy golden 全量回归继续绿。

### 3.4 S05（Phase II）：真实事件归约与速度消费

S05 把真实 producer（宿主 store 快照流经 turn-stats tracker 的同源数据）接到最小
事件归约器，opt-in 驱动真实功能状态（主 chip 生成中速率）。原则不变：legacy tracker
语义逐字节不动（旁路 tap，不改变其输入输出）；新通道 fail-closed、有界、可清理。

归约器（新分片 05-event-reducer-core.js，纯逻辑、VM 直测）：

- envelope：`schema_version`（major=1，否则拒）、`kind` 白名单（stream.epoch /
  model.output.delta / turn.terminal，未知 kind 计数拒收）、`streamId`/`epoch` 必填、
  metadata 序列化 ≤16KiB。事件只含计数与身份——不含正文/提示词/参数/路径。
- epoch：仅 `stream.epoch` 事件激活（宿主 logEpoch 经 wire 转换）；同值幂等、异值
  切换并清旧状态；旧 epoch 迟到事件丢弃并计数（staleEpoch），绝不重置新状态；
  普通事件不可改 epoch。
- 去重与顺序：event_id 去重（LRU 4096）；seq 单调水位，≤水位拒收，跳变标
  coverage.gap（有界，不忙对账）。
- 终态粘滞：turn.terminal（complete/cancel/fail）首见定格；终态后 model.output.delta
  丢弃计数（retry=新 streamId 自然独立）。
- wire 以 totalCharacters 作 sequence 水位：同代内文本收缩后未过旧水位的回涨按
  水位拒收——该轮 opt-in 速率静默退 legacy（消费端兜底，已披露降级）；wire 终态
  折叠（tracker 三态一律派 outcome:"complete" 粘滞标记）。
- 速率窗：样本窗与 tracker windowRate 同门径（跨度 ≥200ms、末样本 ≤2s 新；分母
  冻结在末样本、不随查询时刻衰减——与 legacy 的查询时刻分母是**已披露差异**）；
  「不发通知」指消费端通知（生产无订阅者、消费为轮询；模块内 publish 对 replay
  事件同样触发，S06+ 引入订阅者时不得把 replay 当实时事件）；回填
  （replay=true）样本计入 chars 但不进速率窗——不产尖峰。
- 有界：活跃 turn 1024 LRU（逐出计数 evicted）、样本 64/流；订阅退订、dispose
  幂等；统计计数器暴露 stats()。

接线（新分片 05-event-reducer-wire.js + 08 分片两处加性改动）：

- wire 仅在非显式关闭（localStorage `zusage3.evSpeed`——v750 起缺省开 opt-out，仅形状合法偏好里的显式 `evSpeed === false` 才关）时挂载：裸订阅宿主
  store（不经 subscribeStore 合并批定时器——派生为同步轻量差分），自有 tracker 派生
  最小事件（chars 增量来自其 totalCharacters 差分；epoch 来自 snapshot.logEpoch；
  complete 翻转来自 tracker 终态（completedSuccess/Interrupted/failed 一律派
  outcome:"complete" 作粘滞标记，不做结果细分）。未 opt-in 零挂载零成本（F06）；开关变更在
  下一次 store 绑定（切会话/重绑）生效；每 store 至多一条（幂等）；detachAll 释放。
- 自回收：derive 首行读 store.getState() 为 null（wrap 层 inactive 信号）即 detach
  （退订 + tapTracker/reducer 双 dispose + 摘 allWires + WeakSet 删，可再挂载）；
  detachAll 同款全量释放（含 tapTracker——行对象持正文引用）。
- 消费（真实功能状态）：08 分片主 chip 生成中速率在 opt-in 且归约器有该轮实时速率
  时改读 `liveRateFor(turnId)`（characterRate 覆盖，展示链路与档位渲染不变）；无速率
  （未流式/终态/未 opt-in）时 stats 逐字节走 legacy tracker 直读——legacy 语义零改动。
  ⚙ 面板 UI 开关随 S07 功能模块化落位。
- 生产证明（E11/E16）：测试经真实 store 快照流 + 真实 turn-stats tracker + 08 消费
  表达式同款镜像断言 opt-in 消费 source=reducer、bypass（liveRateFor 旁路为 null）
  退 legacy 且该形态下测试必红；旁路一致性断言（有 wire 与无 wire 的 tracker 输出
  逐字节一致）；真实 DOM/隔离 Electron 链路随 S06/S07 真机验收补强。

### 3.5 S06（Phase II）：双宿主生产贯通与 v1 对账

S06 把 WB 逐请求分项接进 v1 记录（zcode 侧 S04 已通），两宿主同一契约、同一聚合、
legacy 出口零改动。

WB 逐请求接线（I02/I12）：

- `_wb_v1_request_rows(session_limit=20, home=None)`：经生产 JSONL 解析器
  （`wb_usage.transcript_paths` + `parse_transcript`——providerData.rawUsage、
  conversationRequestId+stepSeq 去重，与 legacy 同一实现）枚举最近 N 份正文，
  产请求级行（`_grain="wb_request"`）。`usage_v1_query` 对 WB 宿主用它产 records；
  wb_usage 缺席 → 维持会话行 unavailable 降级（绝不冒充请求分项）。解析失败单份
  跳过、整批不拖垮。
- 投影口径：token 分项 reported（prompt/completion/reasoning/cached/cache_creation
  原始分项）；窗口=响应−触发者（WB 近似口径，**estimated**——绝不冒充纯输出精确
  速度）；ttft unavailable（WB 无该维度）；tps estimated 仅窗口落界且 output>0。
  record_key=`<host>:<req>:<stepSeq>`。
- 有界：只读最近 20 份正文（`coverage.transcripts_scanned` 如实回报实际读取份数，
  截断可见）；**同一 scoped query 契约**：since/until 按请求 ts 半开过滤、limit 钳
  records、coverage 反映请求行集（`grain:"wb_request"` 标记粒度切换）；空 req 请求
  以首见 ts 合成匿名子键（镜像解析器 `("", ts)` 去重键）。两种空形态披露：解析器
  缺席（_wb_usage=None）→ 会话行 unavailable 记录；解析器在场但请求行为空 →
  records 空列表 + 零值 summary（真实空，与错误可区分）。

对账与 mutation（I13）：

- 同一合成 WB 夹具：v1 summary 合计 == legacy `wb_usage.summarize` 聚合
  （input/output/requests 逐值相等）；zcode 侧 S04 互证（与
  usage_stats.aggregate_requests 同值）继续锁定。
- 断路变异：`_wb_v1_request_rows` 破坏（恒空）→ `usage-v1 --host workbuddy
  --summary` 真实入口输出必变（requests 归零）；恢复回绿；legacy 出口零改动。
- legacy 并存：`--host workbuddy now`（legacy 渲染链）与 usage-v1 同进程共存，
  双出口互不影响。

### 3.6 S07（Phase II）：功能生命周期、依赖棘轮与诚实阻塞清单

功能生命周期（Q11/Q12）：

- evSpeed 速率功能的真实用户入口落地（v750 重放 12-07 的 v658+v660 两笔未上树工作）：
  `.zu-ev-speed` 开关行自「ZCode 增强」分区迁入「通用」分区（排在「强制 K/M/B 单位」
  之后、「开发者：悬浮窗常驻」之前）；偏好默认开（opt-out）——缺键/损坏 JSON/偏好
  形状异常都按开，仅形状合法偏好里的显式 `evSpeed === false` 才关（06 分片 settingRow；
  09 分片回填与 wire optIn 同一解析；点击委托开=delete 键不落存储、关=写显式 false；
  关闭经 `ZUsageEventReducerWire.detachAll()` 全量回收，开启由下次 store 绑定自动挂载）。
  静态钉三处（tests/overlay-ev-speed-setting.test.cjs）+ 偏好写入形态镜像测试。
- 功能生命周期由 wire 模块既有 API 承载（ensure/liveRateFor/stats/detachAll 即
  start/consume/status/stop）——**不新建空壳 registry 抽象**（工作包红线：无真实
  UI/消费者不建大组件库）。真机视觉验收（opt-in 下主 chip 实显归约器速率、与
  legacy 读数手感差异）**待部署授权批**：本轮不含真实客户端部署，功能语义由
  切片/静态钉测试锁定，BLOCKED 项如实记录。

依赖棘轮（Q13）：

- test_dependency_gate 新增**门 4**：事件归约器区域依赖棘轮——core 禁
  sqlite3/localStorage/DOM/定时器/网络；wire 禁 sqlite3/DOM/定时器/网络（localStorage
  仅 optIn 读取显式允许）；单 IIFE 结构棘轮（顶层零副作用）。负用例：任何禁区词
  出现即红（变异插入违禁调用必红）。
- `scripts/check_all.py` 预检链纳入 `sync_workbuddy_plugin.py --check`（S06 R2-B
  实证的内容漂移逃逸口闭合）；test_check_all 计数/列表钉同步。

诚实阻塞与部分（不得以模拟冒充）：

- Q14：Python 3.8 **运行时**实测本机不可得（仅 3.13/3.14；ast 语法门为等价替代，
  与仓库既有声明一致）——BLOCKED；Windows/Linux/mac Intel 平台矩阵无实机——
  以每日 04:00 schedule CI（main 四平台）为后验证据源，当前 SHA 待下次日程。
- Q15：安装/升级/卸载沙箱实跑依赖既有安装链套件（全量内），独立沙箱安装实跑
  本轮未执行——PARTIAL。
- Q16：30–60 分钟多会话/多 Goal 真机压测与 5 轮 A/B 需隔离实机与授权窗口——
  BLOCKED（不以上一轮 FULL PASS 或 fixture 冒充）。
- Q17：check_all 看门狗/互斥/进程树守护在本轮两次全量中实际运行——PASS。
- Q18：远端完整 CI 为 schedule-only（每日 04:00，仅 main）——当前 SHA 的远端
  全量结论按里程碑补验机制后验；required checks/reviews 均无（保护配置实证）。

## 4. 数据、事件与统计契约（P04 实施）


采用工作包候选契约的最小子集：`UsageRecord` 的 provenance/quality（reported/derived/estimated/
unavailable）、请求级与会话累计不可相加、partial/terminal 按 identity+revision reconcile、
缺失与真实 0 区分；时间统一 UTC epoch ms、半开区间；速度聚合保持既有 ZCode 口径
（会话加权均、首块即落章判定）不变，WorkBuddy 近似速度维持原说明。事件 envelope 仅在出现真实
消费者时引入；不预建事件总线。既有 `turn-stats.js` 的 epoch/seq/回填防尖峰回归不动。

## 4.1 候选契约 vs 现实现——P04 语义分歧台账（契约测试按现实现锁定）

P04 契约测试（tests/test_data_contract.py、tests/turn-stats-contract.test.cjs）锁定的是
**现实现语义**；以下各点与工作包候选契约（data-events.md）存在分歧，属候选修订输入，
在出现真实消费者前不单方面改产品：

1. **缺失与真实 0 不区分**（候选 D01）：现实现全出口归一（`row[…or 0]`/coalesce），
   无 unavailable 分层。
2. **终态无粘滞**（候选 E02）：更高 seq 的 running 头帧可把 complete 翻回 false——
   tracker 以最新窗口为唯一事实，无「终态不被迟到事件改写」保证。
3. **旧 epoch 无隔离区**（候选 E02）：任何异于当前的 epoch（含更旧）都触发轮次重建、
   seq 基线重置，无「仅更旧才丢弃」的方向性。
4. **聚合层无 reconcile**（候选 D04）：partial/terminal 在聚合层逐行累计，
   去重仅存在于存储层主键（同 id 覆写）。
5. **越界时长保留原值**（候选 D06 备注）：`<MIN_GEN_MS`/`≥MAX_GEN_MS` 的 genMs 原样
   保留在 request_stats 输出（标 `generationWindowOutOfRange`、rated 归 0），非钳制值。

P05 引入真实消费者时，以上各点须逐条决策（改产品 or 候选让步），不允许静默带过。
快照内层键集由棘轮精确冻结：wb today 为双锁（tests/test_dependency_gate.py 门 3 与
tests/test_data_contract.py，两夹具形态互补），wb session 与 zcode today 由门 3 单锁；
新增/删减键须显式登记对账语义，不允许静默漂移。

## 5. P01 审计结论与基线

- 行为锁盘点：插件身份、host/agent 优先级、配置兼容、六处清单、更新器迁移探测、快照投影、
  token 语义均有具名回归锁定（详见阶段证据）。P01 补五处最小加固：
  marketplace.json `name` 直接断言、桌面快照 zcode 顶层无条件核心键集超集锁、WB 顶层帧冻结
  键集与三个对齐补齐值断言、CLI 成功路径报表头/首节标题渲染烟测锁、MCP `token_usage`
  `inputSchema` 断言。
- 文档对齐：`docs/hosts.md` 四处与代码出入已修订（`.claude-plugin` 判定、overlay 取值全集、
  ZCode 库四层解析缺席（含 `hosts.zcode.db_path` 覆盖层注记）、§8 与 §6 浮层表述矛盾）；
  审查曾误报「`host` 子命令示例 credits 口径过时」，实核该示例为 ZCode 宿主段
  （`HOST_CAPS` zcode `credits:False`），原文案正确、维持不变。
- 基线定责（macOS arm64 本地全量 + 远端 CI 四腿回读）：sysmon 的两条 win32 助手用例为
  **测试夹具缺陷**（用例内多段采样间共享 `elReset()` 把替身平台重置回真实平台，非 Windows
  平台走错解析器；产品路径不受影响），已修；远端 CI 其余红项（浏览器几何/计时敏感族、
  宠物中心「第三方静态帧」）为 runner 环境敏感或已知抖动，本地不可复现者不在本阶段盲修，
  记录归因后由对应领域跟进。

## 6. 阶段门禁映射

| 阶段 | 内容 | 本规格依据 |
|---|---|---|
| P01 | 基线、耦合审计、规范 | 本文定稿 |
| P02 | 品牌与改名兼容准备（不执行实际改名） | §1.1；改名 runbook 由外部工作包承载 |
| P03 | Host registry、身份与能力 | §3 + ADR-0002 |
| P04 | 数据、事件与公共统计 | §4 |
| P05 | 两宿主贯通与解耦 | §3、§4 |
| P06 | 功能、配置与 UI 边界 | §1、§3.3 |
| P07 | 跨宿主质量、分发与安全基础设施 | §1.4–1.5；含 Python 3.8 依赖门禁增强（现状无静态检查，CI 仅 3.13） |
| P08 | 新宿主预研与最小适配验证 | §0 非目标边界、§7；无证据不标支持 |

## 7. 预研宿主能力矩阵与接入 blocker（P08 调查快照，2026-12-05）

三候选宿主均为**条件接入**判定，本仓库截至本提交**零产品注册、零支持声明**：
`tests/hosts/` 下的解析器是 synthetic 契约（投影/降级/口径换算的纯函数证明），
不是适配。逐宿主官方版本、许可、端点、迭代节奏等易变事实记外部台账
（evidence/P08/*.md，含来源 URL 与访问日期），此处只登记影响架构决策的结构性
事实与 blocker；接入前须按台账各宿主「风险清单 + 接入前置条件」逐条清障。

| 宿主 | 数据面形态 | 用量口径差异 | 主要 blocker（接入前置） |
|---|---|---|---|
| MiniMax Code（首选） | 本地 SQLite（v2 runtime，WAL；usage 行按请求完成入库，rowid 水位）与现 `model_usage` 近乎同构 | input **不含** cache_read（投影时合并，`tests/hosts/minimax_dataface.py`）；reasoning 与 output 可能重叠；无 TTFT → 逐字速度口径不可用 | 开源 repo 落后 npm 若干 minor：接入前须对实机 DB 逐列复核；`coding_plan/remains` 额度端点为客户端内部接口、无文档承诺 |
| Kimi Code | `~/.kimi-code` 会话目录 + JSONL 事件流（带协议版本头，官方明示演进中）；另有官方 hooks（Stop 事件带 turn 用量）与额度查询端点（源码实锤、未文档化） | 逐请求 usage 齐备（含 cache read/creation 显式分列）；无 first_token_at 字段，速度需自行推导 | 会话格式两代命名并存（snake/camel），解析器须按版本头自适应；credentials 文件结构未核实 |
| DeepSeek Harness | `~/.dsh/sessions` JSONL + 公开版本化 schema（事件 fingerprint 纪律）；实机 desktop 会话文件为 **zstd 压缩**（与「uncompressed」文档不符，实测 2026-12-05） | `TokenUsage` 字段齐备但 usage 为 optional；input/output 是否已含 cache **文档未明示**（接入时须实测，可能需与 MiniMax 行对称的换算与审计键）；assistant 记录不带 model，归属靠 model/selection 事件 latest-wins 关联 | **Python 3.8 标准库无 zstd 解压**（硬 blocker，宿主运行要求 3.8+）；usage 提取链未在真实会话验证（本机样本无对话轮次）；宿主自述破坏性变更期 |

共同纪律（P08 起生效）：
1. **synthetic ≠ 适配**：`tests/test_future_host_dataface.py` 锁的是投影契约
   （NULL 不造 0、schema 漂移容忍、未知事件跳过、blocker 结构化），任何宿主
   在产品 `HOSTS` 注册前不进入用户可见面。
2. **口径换算在解析器显式完成**并保留原始值审计键（如 `source_input_tokens`），
   不静默改语义。
3. **实机复核前置**：三宿主接入 PR 必须附实机 DB/事件流逐列/逐事件核对证据
   （隔离环境、只读），调查快照不作为接入依据。
4. 下一阶段拆解（供排期，非本规格承诺）：MiniMax 实机 DB 复核 → 产品 `HOSTS`
   注册 + 读链 + quota 适配（remains 端点仅 Bearer 形态）→ Kimi 数据面适配
   （版本头自适应）→ dsh 待 zstd 决策（第三方依赖或等待宿主回归未压缩形态）。
