# 市场行情中心（Market Center）
本文件只写长期约束与陷阱；完整行为契约以 `src/market/` 源码与 `tests/market-*.test.cjs`、`tests/extension-view-market.test.cjs` 为准，总纲与分册见 `market-center.md（git 历史）`（架构/数据/引擎/界面分册同目录）。

## 1. 不变的边界
- **准入 fail-closed**：数据源能否使用只看 `src/market/providers/01-admission.cjs` 的登记表；`BLOCKED` 的源不注册、不路由、不发请求，用户配置不能覆盖。没有已登记的源时任何查询都是 `unavailable`——这是预期，不是缺陷。
- **产物只在插件目录**：`market-engine.cjs` 由 `scripts/build_market.py` 生成，登记在 `sync_plugin.py` 的 `PLUGIN_ONLY_FILES`；不进 `FILES`、不进运行目录、不走 `deploy_hot.py`。改分片必须先重建再跑测试（`tests/market-product.test.cjs` 打的是构建产物）。
- **默认关闭、零足迹**：`market_enabled` 缺省 `false`；关闭时不 `require` 引擎、不建目录、不监听、不联网。MCP 要两道门同时开（`.mcp.json` 的 `market.enabled` 与 `market_mcp_enabled`）。
- **owner 唯一**：同一数据目录同一时刻只有一个 owner（本机套接字 listen 的原子性裁决）；peer 只读代理、不采集。
- **准入证据照实写**：证据条目的 `kind` 没有校验；批准不是供应方许可时，证据与规格都写「维护者决定」，不写「已授权」。

## 2. 陷阱
- **套接字路径长度上限的阈值按 CPython 取，不按 Node 实测取**：MCP 服务是 Python，CPython 对 ≥104 直接报 `AF_UNIX path too long`。
- **回归用例不要依赖修复才加的旋钮**：把被修的文件整体退回修复前，用例也必须变红。
- **提供方夹具按真实交易时段铺**（`aShareM5Bars()`）：不要为了过守卫把数据铺成连续 26.7 小时。
- **实机判断视图可见要按外壳在主页面里的几何**：确认新建草稿成功后宿主会收起侧栏视图（frame 还活着但不可见），不能拿「frame 里有 `mktDiag`」当可见。
- **行情功能暂不进 README / marketplace 描述，规则也不抄准入现状**（哪几个源已准入、何时批准的不写在这里）：宣传文案等发版再补，均以登记表与发版计划为准。
- 机器协议输出不进 mktScrubText（日志行脱敏，套在 JSON 上输出坏 JSON）。
- market 六层分片共享拼接作用域，语法检查只对拼接产物跑。
- **生产无 mock、不读环境变量**：假数据源只在 `tests/`；凭据只经行情扩展的 `credential.set` 进引擎内存（落 `<dataPath>/market/credential.json`，0600），不出现在快照、日志、诊断与命令行输出。

## 3. 验证
- **宿主运行时复跑**：扩展宿主用宿主自带 Node（版本低于开发机），macOS 上用 `ELECTRON_RUN_AS_NODE=1 <ZCode.app>/Contents/MacOS/ZCode --test <文件>` 再跑一遍市场相关用例。
- **真机只用隔离实例**（独立 HOME 与数据目录）验激活零外网、视图渲染与 owner 选举；不连正在使用的客户端调试端口，不往个人 `<home>/.zcode` 装带实验代码的插件。隔离实例配方见 [tests.md](tests.md) §4。
- **隔离实例的 HOME 要短**：套接字路径按字节计且有上限，HOME 落在长路径下时网关直接不启动（诊断记 `endpoint-too-long`），真机取证用 `/private/tmp/` 下的短 HOME。
## 4. 设置面板与配置文件
- 行情配置的唯一事实源是运行目录 `market-config.json`（原生 JSON 类型）；主进程桥 `market-config-*` 与行情扩展两个写入方走同一把锁 `market-config.json.lock`，两侧实现行为一致、由同一组用例描述，绕过锁直接读写改名都会丢更新。
- 配置与状态文件不得出现凭据：金十 Token 只在 `<dataPath>/market/credential.json`（0600，只由行情扩展读写）；状态文件只反映 `credentialSet` 布尔。快照、投影、日志、诊断同理。
- 两份 `plugin.json` 不许再加回 `userConfig`（宿主对未声明键的 `settings.update` 抛 `invalid-input`，别把 `ctx.settings.*` 当行情配置通道），清单契约测试锁定；`market-config.json`／`market-status.json`／锁文件是运行时生成物，不进任何分发清单。
- 文件监听要落在**目录**上，不能盯文件本身：原子替换是同目录 rename，盯旧文件描述符的 `fs.watch` 在替换后再也等不到事件（macOS 尤其明显）；rename 事件还可能合并或迟到，轮询兜底是正确性的一部分。文件损坏走「改名 `market-config.json.corrupt-<时间戳>` 留证再重建」，不默默覆盖。
- **扩展宿主全程只有一个周期定时器、一个目录监听**：行情扩展要感知运行目录变化就订阅进程内 `onRuntimeDirEvent(listener)`（停用时退订），不自建 `setInterval` 或 `fs.watch`——`tests/extension-phase1.test.cjs` 会红。运行目录没有 `inject-main.cjs`（Zero-Patch，状态条桥不在位）时不写 `market-status.json`、不监听、不轮询，激活后运行目录必须只有目录本身。

