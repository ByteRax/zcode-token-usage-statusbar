# 市场行情中心（Market Center）
长期约束与陷阱；完整契约以 `src/market/` 源码与市场套件为准；V3 总纲见 `specs/market-center.md`（分册同目录）；V4.0 起以 `specs/market-v4-workspace.md`、`specs/market-v4-bridge-contract.md` 为准，冲突按 V4。

## 1. 不变的边界
- **准入 fail-closed**：能否用某数据源只看 `src/market/providers/01-admission.cjs` 登记表；`BLOCKED` 不注册、不路由、不发请求，用户配置不能覆盖；无已登记源时查询一律 `unavailable`。
- **产物只在插件目录**：`market-engine.cjs` 由 `scripts/build_market.py` 生成、登记在 `sync_plugin.py` 的 `PLUGIN_ONLY_FILES`；不进 `FILES`、运行目录、`deploy_hot.py`；改分片先重建再跑测试（`market-product` 打的是产物）。
- **默认关闭、零足迹**：`market_enabled` 缺省 `false`；关闭时不 `require` 引擎、不建目录、不监听、不联网。行情 MCP 已整体移除（ADR D34）。
- **owner 唯一**：同一数据目录同一时刻只有一个 owner（套接字 listen 原子性裁决）；peer 只读代理、不采集。
- **准入证据照实写**：批准不是供应方许可时，写「维护者决定」，不写「已授权」。

## 2. 陷阱
- 套接字路径长度阈值按 CPython 取（≥104 直接报错），不按 Node 实测取。
- 回归用例不依赖修复才加的旋钮：被修文件整体退回修复前，用例必须变红。
- 提供方夹具按真实交易时段铺（`aShareM5Bars()`），不为过守卫铺成连续 26.7 小时。
- 实机判断视图可见按外壳在主页面里的几何；「frame 里有 `mktDiag`」不等于可见。
- 行情不进 README／marketplace 描述，规则不抄准入现状；以登记表与发版计划为准。
- 机器协议输出不进 mktScrubText（脱敏套在 JSON 上输出坏 JSON）；分片拼接作用域共享，语法检查只对拼接产物跑。
- **离线夹具照真实 DOM 的取值行为造**：`<option>` 没设 `value` 时取值等于文字（夹具已按真实行为更正）；用例绿而真机不对，先查夹具。
- **页面夹具对着真实输出抄**：能力／署名／权利、时钟状态、历史原因、`customInstruments` 键名照 `describeRegistry` 与 `extension-market.cjs` 抄；凭印象写夹具＝视觉验收看到另一套内容。
- **生产无 mock、不读环境变量**：假数据源只在 `tests/`；凭据只经 `credential.set` 进引擎内存并落 `<dataPath>/market-v4/credentials.json`（0600），不进快照、日志、诊断与命令行。

## 3. 验证
- 样式块不写 `//` 行注释（`<style>` 里会被当坏声明丢掉，[V4-CSS-COMMENT]）。
- 画布改尺寸或像素比要重适配：绘制路径必须经 `drawWhenLaidOut`，不许直接调 `drawXxx`（契约 §7-18，[V4-BR-RESIZE]）。
- 引擎码上屏前先过词典：错误码、门结论、能力标签、规则类型等都经取词函数，没词条照原样显示；夹具的码必须是引擎真实取值（[V4-CAP-LABEL] 等四族）。
- 用别的分节数据「把 id 换成标题」的页面，在该分节帧到达后补拉，不在弹层里懒拉（[V4-ALERT-EVENT-TITLE]）。
- canvas 内部文字叠压 DOM 量尺管不到：改图表绘制后用内置浏览器看窄栏详情与宏观详情截图（[V4-CHART-TICK-TAG]）。
- 宿主运行时复跑：`ELECTRON_RUN_AS_NODE=1 <ZCode.app>/Contents/MacOS/ZCode --test <文件>`。
- 真机只用隔离实例（配方见 [tests.md](tests.md) §4）；HOME 要短，长路径回退短目录（`short-dir-fallback`），都放不下才 `endpoint-too-long`；取证用 `/private/tmp/` 短 HOME。
- 入口用例要走到提交：不能只断言界面打开，要把动作发出去并断言载荷（[V4-ALERT-DIALOG-KEEP-SELECTION]）。
- 一次性规则只在送达后作废（静默、限速、重复、通道失败都不算）；全量重同步不复活已送达的一次性规则。改预警引擎或 `syncAlertEngine` 前先读 [ALERT-ONESHOT-QUIET]／[ALERT-RESYNC-KEY]。

## 4. 设置面板与配置文件
- 配置唯一事实源是运行目录 `market-v4-config.json`；主进程桥与行情扩展两个写入方走同一把锁 `.lock`，绕过锁读写改名都会丢更新；V3 的三份文件不读不写不删。
- 配置与状态文件不得出现凭据：密钥只在 `<dataPath>/market-v4/credentials.json`（0600）；状态文件只反映 `credentialSet` 布尔，快照、投影、日志、诊断同理。
- 两份 `plugin.json` 不许加回 `userConfig`（清单契约测试锁定）；`market-v4-*.json` 与锁文件是运行时生成物，不进任何分发清单。
- 文件监听落在**目录**上，不盯文件本身（原子替换是同目录 rename）；rename 可能合并或迟到，轮询兜底是正确性的一部分；损坏改名留证再重建。
- 全程只有一个周期定时器、一个目录监听：感知运行目录变化用进程内 `onRuntimeDirEvent`，不自建 `setInterval`／`fs.watch`（`extension-phase1.test.cjs` 会红）；Zero-Patch（无 `inject-main.cjs`）时不写状态文件、不监听、不轮询。
