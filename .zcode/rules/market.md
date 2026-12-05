# 市场行情中心（Market Center）

适用：`src/market/`、`scripts/build_market.py`、插件目录的 `market-engine.cjs`、`extension-market.cjs`、
`extension-view-market.js`、`market_mcp.py` 与对应测试。完整契约见 [specs/market-center.md](../../specs/market-center.md)
及其引用的架构 / 数据 / 引擎 / 界面分册；本文件只写长期约束与陷阱。

## 1. 不变的边界

- **准入 fail-closed**：数据源能否使用只看 `providers/01-admission.cjs` 的登记表。`BLOCKED` 的源不注册、不路由、
  不发请求，用户配置不能覆盖。没有已登记的源时（未准入，或已准入但用户没在设置里启用）任何查询都是
  `unavailable`——这是预期，不是缺陷。
- **准入表入参 fail-closed**：`mktBuildRegistry` / `mktCreateService` 的 `admission` 没传才用受审登记表；传了空数组、
  字符串、`null` 一律不登记（MC-PROV-22、MC-SVC-54）。别把 `[]` 当「用默认」，也别把回退写成
  `: MARKET_PROVIDER_ADMISSION`——四源全 BLOCKED 时那种写法看不出问题，三源准入后会把畸形入参静默换成生产表。
- **准入状态写在多处，改准入要按这张清单逐处核对**：① 登记表 `providers/01-admission.cjs`；② 适配器 manifest 里的
  `admission` 自述；③ 挂载层的镜像 `ADMISSION`（`extension-market.cjs`——模块关闭、引擎没加载时设置页靠它）；
  ④ 两份 `plugin.json` 里 `market_*` 配置项的说明；⑤ 用户指南的行情章节；⑥ 视图里会随登记表失真的文案——审查
  抓到过：模块关闭屏的 `offDesc2` 无条件写着「目前没有已准入的数据源」（现在只在 `sources.approved === 0` 时显示）。
  只改登记表的话，设置页会把已放开的源仍标成「未准入」。文案一律写成不随登记表变化的说法，或按 `sources.approved`
  条件化；搜索时别只搜 `BLOCKED`，还要搜「未准入 / 没有已准入 / not admitted」。证据条目的 `kind` 没有校验，如实写；
  批准不是供应方许可时，证据与规格都要照实写「维护者决定」，别写成「已授权」。产物用例（MC-PROD）一律不启用
  数据源——产物自建真实传输层，启用后会真的联网。改完重建产物并跑
  `MC-PROV-36` / `MC-PROD-01` / `MC-PROD-05` / `MC-VIEW-03`。
- **产物只在插件目录**：`market-engine.cjs` 由 `scripts/build_market.py` 从六个层目录（`core`、`transport`、
  `providers`、`services`、`gateway`、`lifecycle`）按固定顺序拼接，登记在 `sync_plugin.py` 的 `PLUGIN_ONLY_FILES`；
  不进 `FILES`、不进运行目录、不走 `deploy_hot.py`（原生扩展宿主从插件目录直跑）。改分片后必须重建再跑测试，
  `tests/market-product.test.cjs` 读的是构建产物。
- **默认关闭、零足迹**：`market_enabled` 缺省 `false`；关闭时不 `require` 引擎、不建目录、不监听、不联网。
  MCP 要两道门同时开：宿主侧 `.mcp.json` 的 `market.enabled`（缺省 `false`）与引擎侧 `market_mcp_enabled`。
- **生产无 mock、不读环境变量**：假数据源只在 `tests/`；凭据只经行情扩展的 `credential.set` 进引擎内存
  （落 `<dataPath>/market/credential.json`，0600，D07′），不出现在快照、日志、诊断与命令行输出。
- **owner 唯一**：同一数据目录同一时刻只有一个 owner（本机套接字 listen 的原子性裁决）；peer 实例只读代理、
  不采集。只有选举六步与失去所有权后的自清理可以动端点文件。

## 2. 陷阱

- **`mktIsOwn` 是「查表取值」，不是布尔**：值可能是 `false` / `0` / `null`。判断「有没有这个键」用 `mktGwHasOwn`
  （`gateway/00-wire.cjs`，拼接作用域内 lifecycle 共用）。拿 `mktIsOwn` 当布尔用，会让 `{enabled:false}` 这类补丁
  被当成「没这个键」而静默忽略——模块关不掉、握手帧里值为假的未知键跳过白名单。
- **桩装载器必须与 core 同语义**：`tests/helpers/market-gw-load.cjs` 的 `mktIsOwn` 是取值版；改回布尔版，桩测试
  就盖不住上一条。
- **桩测试盖不住层间接缝**：各 `market-<层>.test.cjs` 只装载自己那几层，别的层用桩。改任何跨层符号（导出形状、
  错误码、方法名、快照字段）后必须跑 `tests/market-product.test.cjs`（真实产物零桩）。
- **机器协议输出不进 `mktScrubText`**：那是日志行脱敏（截到 200 字符、遮盖长 hex），套在 JSON 上会输出坏 JSON。
- **健康快照的 `providers` 只列已登记的源**：全部未准入时是空数组；准入状态看导出的 `PROVIDER_ADMISSION`。
- **探测与凭据不经网关**：`probe` 与 `setCredential` 只在 owner 进程内生效；peer 的探测按普通 query 代理，
  `providerId` 与凭据不外发。
- **挂载层测试不能依赖「产物文件不存在」**：模拟引擎加载失败要拦截 `require`（见 `MC-EXT-09`）。否则构建出产物后
  用例翻红，而且失败路径上没停掉的真引擎会让测试进程挂住不退。
- **分片不能单独 `node --check`**：六层共享一个拼接作用域，只 check 构建产物（与 overlay 分片同坑）。
- **批量报价的参数位置**：`quote.batch` 的资产列表在 `params.instrumentIds`，不在查询顶层。
- **语法检查清单里带目录的目标**：`scripts/check_all.py` 把日志名压平（`/` → `__`），别再按路径拼日志文件名。
- **套接字路径按字节计，上限很小**：macOS 103 字节、Linux 107；宿主数据目录是 `…/plugins/data/<id>@<市场名>/`
  （46 字节），真实余量只有 5 字节。macOS 别按 Node 的实测取 104：MCP 服务是 Python，CPython 对 ≥104 直接
  报 `AF_UNIX path too long`。端点判定只在 `mktEndpointForDir`（`lifecycle/00-owner.cjs`）：先 `gw.sock`、
  放不下换 `m.s`、再放不下记 `endpoint-too-long` 且不建目录。别在别处拼端点路径；测试别假设端点文件名是 `gw.sock`
  （读描述符的 `endpoint`）。
- **行情引擎本阶段只在 POSIX 上运行**：`startEngine()` 在 Windows 上先于端点预算判定落 `none/failed/platform-unsupported`（不建目录、不监听、不写文件）。别在 Windows 上「调通」选举，也别把用例的显式跳过改回真跑：自证要换成异步握手，`verifyOwnershipSync` 的全部调用点都得改，放开前要做的事在架构分册 §5.8。`MC-LC` / `MC-GW` / `MC-PROD` 与 `tests/test_market_mcp.py` 在 Windows 上显式跳过并写原因，`MC-PROD-W1` 只在 Windows 上跑。
- **隔离实例的 HOME 要短**：HOME 落在长路径下，网关 `listen` 直接 `EINVAL`。真机取证用 `/private/tmp/` 下
  ≤17 字节的 HOME（要验 `m.s` 回退就用 18~21 字节的）。
- **两个「代际」不是同一个数**：服务层的 `generation`（`enable` / `applyConfig` / 凭据档 fence 时自增）只管服务
  内部的迟到结果；对外的代际一律是选举代际（描述符、网关握手、`state()`、`L.onEvent`、健康快照）。别拿
  `evt.generation` 与选举代际比较——那样真实服务的事件会被全部丢掉。写桩服务时要让它发自己的代际数。
- **`server.close()` 会按「绑定时的路径名」删文件，且不看 inode**：被取代的旧 owner 一 close 就删掉继任者绑在同一路径的
  socket（独立审查 A-01，P0）。owner 监听的退场只有一个入口——引擎 `shutdownGateway()` → `mktRetireEndpoint()`：路径已是
  别人的 → `abandon()`（绝不 close）；路径仍是自己的 → 改名挪位、核对 inode 后删除，建带本进程 pid 标记的空目录占住
  路径，再 close，再删占位。别在别处直接 `gateway.close()`；描述符收尾只走 `mktReleaseDescriptorIfOwn()`。选举前
  `mktPlaceholderHeal()` 自愈占位残留；端点路径上不是 socket（含活着的占位目录）一律不动、报 `endpoint_blocked`。
  写选举用例时 stale 端点要用真实死 socket（`deadSocketFile()`），别拿普通文件冒充——普通文件现在按规则不会被接管。
- **在途选举可作废（选举代次 `electionEpoch` + `wanted`）**：`deactivate()` / 关总开关 / `dispose()` 都让代次 +1；选举主流程
  每轮开头与探测返回后问 `cancelled()` 谓词，bind 入口、listen 成功拍、选举返回处再各核一次代次。别在别处直接调
  `mktElectOwner` / `bindGateway` 绕过代次（会回到「停用了却落账 owner」的僵尸状态）。**凡是不经过 `activate()` 直接调
  `startEngine()` 的路径（回归循环）都要自己看 `wanted`**——`deactivate()` 不改 `cfg.enabled`，只看 `cfg.enabled` 会在停用后
  让引擎复活。测这个窗口不用拖慢选举：`activate()` 之后同一拍 `deactivate()` 即可——探测死端点的 `ECONNREFUSED` 下一拍才回，
  选举必然还在途；回归链配一个对握手立刻回 `unauthorized` 的假继任者（选举停在退避里），断言窗口要盖过「在途选举耗尽 →
  再排回归 → 重新参选」的时间。**回归用例不要依赖修复才加的旋钮**：把被修的文件整体退回修复前，用例也必须变红。
- **引擎不可用的错误码只从 `engineAbsentCode()` 取**：查询入口和 `refresh` / `cache.clear` / `probe` 共用；别再手写
  `cfg.market_enabled ? "unsupported" : "disabled"`（引擎未就绪会被谎报成 unsupported）。
- **熔断键的凭据档按 `MKT_CREDENTIAL_PROFILES` 命名**：金十是 `jin10|…|jin10`，其它源才是 `anon`；测试里手写键写错会读到
  一个全新空键的 `closed`。
- **`gate()` 之后、发起之前的任何退出路径都要 `dropProbe()`**：否则半开探针槽位被占住（熔断器另有 30s 租期兜底）。
  排程 / 订阅路径发起上游前要先过 `env.upstreamAllowed()`（引擎注入的所有权自证钩子），新增出网入口时别绕开它。
- **分时过期守卫只查返回窗口，且「序列已死」按 16 个自然日判**（`provCheckIntradaySeries()`，三源共用）：深度窗并入的 m5
  跨多个自然日，别逐点卡年龄（独立审查 B-02）；最新一点也别拿 48h 去卡——周末与长假休市时上游返回的是最近一个交易日的
  序列，卡 48h 会让周一清晨、长假之后整体 `stale-time`（复审 B2-01，腾讯 / 新浪 / 金十同病）。提供方夹具要按真实交易时段铺
  （`aShareM5Bars()`），不要为了过守卫把数据铺成连续 26.7 小时。
- **自选 JSON 有 `groups`**：`{"version":1,"items":[],"highFreq":[],"groups":{}}`；归一只认仍在自选里的资产与非空字符串
  （≤32），`persistWatchlist()` 负责在删自选项时带掉分组。投影的 `group` 来自这里，别再硬编码空串。
- **草稿引用块里的不可信文本先过 `quoteSafe()`**：压平换行、中和结束标记；直接拼 `title` 会让伪造的结束标记逃逸。
- **`workbench.startDraft` 会替换输入框里尚未发送的内容**（ZCode 4.1.2 真机实测；公开文档写的「不覆盖」与实机不符），
  而宿主没有读取输入框的能力。任何调用它的路径都必须先让用户在页面上确认（`draft.create` 的 `confirm:true` 只有页面
  的「仍然新建草稿」能带上），并留一个只写剪贴板的出口；别照着文档直接调。确认新建成功后宿主会收起侧栏视图
  （frame 还活着但不可见）：实机脚本不能拿「frame 里有 `mktDiag`」当视图可见，要按外壳在主页面里的几何判断。
- **草稿里的时间是格式化后的字符串**：`publishedAt` 是 epoch 毫秒，先转成 `YYYY-MM-DDTHH:mmZ` 再进引用行；
  直接 `String()` 会把 `1796379357725` 这种原始毫秒数写给模型看（真机实测）。
- **`instrument.search` 的 `keyword` 可省略**：省略 = 列出本地目录（`limit` 缺省 20）。自选页「添加资产」的目录
  和 MCP `market_list_instruments` 都依赖这一条；别把校验改回必填。
- **README 与 marketplace 描述有意不提行情功能**：默认关闭、未发版，宣传文案等发版时再补，别当遗漏补写。
  规则里不抄准入现状（哪几个源已准入、什么时候批的），以登记表为准，免得下次改准入时这里先漂移。
- **投影的 512KB 上限按 UTF-8 字节比**：别拿 `s.length` 比（中文一个字 3 字节，真超限时旧写法会去截断 JSON 文本而解析失败）。
  裁剪每段至少留 1 条；单条就超限走显式的「本节不可用」，别把有数据裁成「没有」。
- **sparkline 的降采样只在出口**：它与分时图共用 L2 键和 last-good，里面必须是完整的分时点。
- **`calendar.economic` 的缓存键带 `minImportance`**：它和 `keyword` 一样是装配时的本地过滤，过滤后的结果才进缓存。
- **熔断键的 `market` 维是资产的 `exchange`**（不是 `global`）：`health()` 靠 `breaker.snapshotsWithPrefix` 跨市场聚合；
  写服务层用例时键里按 `OTC` / `SSE` 这类交易所写。
- **预算换日锚点只前进不后退**：时钟回拨到前一天不清零当日计数。
- **`extension-market.cjs` 改完只 `node --check` 那一个文件不够**：投影裁剪、草稿预算、凭据下发都在这个文件里，
  对应用例是 `MC-EXT-05` / `05c` / `06f` / `13`。
- **`https.request` 在 `agent:false` 时不认 `options.createConnection`**（实测调用 0 次）：要让请求走 CONNECT 隧道，只能给一个
  `createConnection` 返回 TLS 套接字的专属 agent（`02-http.cjs` 的代理分支）。写成 `options.createConnection` 的话请求会绕开
  代理直连、隧道 socket 被晾到超时，而证书照样被拒——只看「被拒」的用例发现不了，要断言握手字节经过了隧道。
- **新浪、腾讯 `hf_` 的 `[3]` 是卖价不是今开**（两族同构）：它随现价同步移动、与买价恒差一个价差，今开在 `[8]`；
  误用会把 +2% 的涨幅算成 -0.01%（MC-PROV-01）。腾讯 `qt` 行的 `[30]` 时间按家族分：`sh/sz` 是 14 位紧凑串，
  `hk` 是 `YYYY/MM/DD HH:MM:SS`（港铁时间同为 UTC+8，可解），`us` 是 `YYYY-MM-DD HH:MM:SS` 且为美东时间——
  别当北京时间解，保持 `null`（MC-PROV-33）。
- **日 K（`chart.ohlc`）的几条硬规矩**：腾讯行序是 `[日期, 开, 收, 高, 低, 量]`（第 2 位是收盘）、只认 `day` 键、
  美股代码必须带点（`us.DJI`）；两家共用 `provCheckOhlcSeries`——末根交易日距今超过 16 个自然日即 `stale-time`
  （同分时口径，周末与长假不算死）；服务层 `providerTimestamp` 取末根日期（UTC 零点），不拿取数时刻冒充；
  假日期（`2026-02-30`）由 `provBars` 丢行，负成交量置 `null`。
- **L2 命中回放入缓存时的 `freshness`，别用 `mktFreshnessOf` 重算**：那个公式只对报价 / 分时成立；快讯 / 日历 / 日 K
  取数成功即 `live`，而数据时间可能是几小时前，重算会把命中结果翻成 `delayed`（MC-SVC-53）。
- **新增 L2 桶要改三处**：`cacheKeyOf` 的 bucket 名、`services/00-cache.cjs` 里写死的 `buckets` 对象、
  `MKT_LIMITS.l2Max`。只改 bucket 名的话 `get` 恒 `null`、`set` 静默丢弃，不报错，缓存等于没有
  （2026-12-05 日 K 独立桶时发现）。新桶要配一条「挤不掉别的桶」的用例（MC-SVC-51）。

## 3. 验证

- 重建与自检：`python3 scripts/build_market.py`、`node plugins/zcode-token-usage-statusbar/market-engine.cjs --selftest`
  （离线，退出 0）。
- 定向：`node --test tests/market-*.test.cjs tests/extension-market.test.cjs tests/extension-view-market.test.cjs`、
  `python3 -B -m unittest tests/test_market_mcp.py`。
- 宿主运行时复跑：扩展宿主用的是宿主自带 Node（版本低于开发机），macOS 上用
  `ELECTRON_RUN_AS_NODE=1 /Applications/ZCode.app/Contents/MacOS/ZCode --test <文件>` 再跑一遍市场相关用例。
- 真机：用隔离实例（独立 HOME 与数据目录）验激活零外网、视图渲染与 owner 选举；不连正在使用的客户端调试端口，
  不往个人 `~/.zcode` 装带实验代码的插件。隔离实例配方见 [.zcode/rules/tests.md](tests.md) §4。

## 4. 设置面板与配置文件（D07′）

- 行情配置的唯一事实源是运行目录 `market-config.json`（原生 JSON 类型）；状态条设置面板的「市场行情」
  分区与行情视图设置页是它的两个前端。两个写入方（主进程桥 `market-config-*`、行情扩展）写配置必须走
  同一把锁 `market-config.json.lock`，两侧实现行为一致、由同一组用例描述；绕过锁直接读写改名都会丢更新。
  契约见 [specs/market-settings-panel.md](../../specs/market-settings-panel.md)。
- 配置与状态文件不得出现凭据：金十 Token 只在 `<dataPath>/market/credential.json`（0600，只由行情扩展
  读写）；状态文件只反映 `credentialSet` 布尔。快照、投影、日志、诊断同理。
- 两份 `plugin.json` 不许再加回 `userConfig`：宿主对未声明键的 `settings.update` 抛 `invalid-input`，
  别把 `ctx.settings.*` 当行情配置通道；清单契约测试锁定。
- 文件监听要落在**目录**上，不能盯文件本身：原子替换是同目录 rename，盯旧文件描述符的 `fs.watch` 在
  替换后再也等不到事件（macOS 尤其明显）；rename 事件还可能合并或迟到，轮询兜底是正确性的一部分，
  不是性能优化。文件损坏走「改名 `market-config.json.corrupt-<时间戳>` 留证再重建」，不许默默覆盖。
- **扩展宿主全程只有一个周期定时器、一个目录监听**：`extension-main.cjs` 为 `ext-open-request.json` 建的那一套是唯一的；
  行情扩展要感知运行目录变化就订阅进程内的 `onRuntimeDirEvent(listener)`（停用时退订），不许自建 `setInterval` 或
  `fs.watch`——`tests/extension-phase1.test.cjs` 会红。运行目录里没有 `inject-main.cjs`（Zero-Patch，状态条桥不在位）
  时不写 `market-status.json`、不监听、不轮询，运行目录在激活后必须只有目录本身——`tests/extension-zero-patch.test.cjs`
  守着这条零足迹。
