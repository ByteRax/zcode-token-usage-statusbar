# 会话重块按修订下发（snapshot heavy delta）

issue 1049：模型流式输出期间界面卡顿。本规格治理**快照帧的计算量与传输量**，不改变任何展示口径、数值、文案和交互；渲染端每帧拿到的会话行与改前逐字相同。规则编号接 `perf-lag-reduction.md`（39、40），验收场景 33–35（38 与 32 已被同日的查询计划／忙锁批次占用）。

## 证据（2026-12-23）

- **报告者**（Windows 11 / ZCode 4.2.1 / 1.5.39 / 700 MB 库 / Python 3.11）：`domain-stats-pump.cjs` 的 `maybeSpawn()` 在库有写入时触发查询（`activity_min_ms` 缺省 1500ms，叠加规则 16 的慢帧冷却），流式期约每 1.5~3s 构建一帧完整快照；单帧 616,727 B，warm 878.5 ms、cold 2185.4 ms，约 84 条查询。一个带 316 个子代理条目的历史会话仅 `sub` 字段就约 303 KB，该会话单次 `_session_snapshot` 约 1.36 s——而它只是最近池里的一个闲置兜底候选。
- **本机只读复测**（Windows 11 / 1.1 GB 库 / `model_usage` 50,290 行；同一请求连发，取与 `serve()` 相同的 `include_*` 开关）：
  - 池内 4 个完整行、无巨型会话：cold 1519 ms / 78 条查询 / 268,918 B；warm 127~130 ms / 27 条查询。字节大头 `speed_history` 168 KB、`recent` 65 KB（4 个完整行各带约 5.5 KB 项目聚合与 3.7 KB `agentUsage`）。
  - 把本机最大的父会话（41 个子代理、族内 2,609 条模型行 / 3,249 条工具行）放进 force：cold 2056 ms / 96 条查询；warm 311 ms / 31 条查询 / 306,723 B，该行 `sub` 33,977 B。cProfile：4 份 `_session_snapshot` 占 0.148/0.195 s，其中 `_agent_usage_build` → `_agent_children_pub` → `children_cost_fn` → `_models_cost_from_rows`（逐子会话模型费用归并）约 46 ms，子代理行扫描 `_row_gen_ms` 1,875 次约 26 ms。**耗时随子代理数线性增长，且与该会话是否正在被显示无关。**
  - 改后同口径：cold 1762 ms；warm **35~46 ms / 27 条查询**（本会话自身在流式、每帧真算）。
- **渲染端消费面**（读 `src/overlay/08-instance-bridge-and-subrate.js` 的 `selectView`、`00` 分片的 `sessionFor`）：桌面浮层只显示 pane 自己的会话（`instSid`，经 `__zusageWantSids` 进 force）或主进程映射的 `mine`（同在 force）；找不到就显示 0 值 stub，**绝不回退到别的会话**。所以最近池里非 force 完整行（`latest + 最近活跃`）的 `sub` / `agentUsage` 没有任何消费方，每帧重建纯属浪费。显示行的重块每帧被 `html()` 急切构建进 tooltip（`sub.list[i].active` 运行数、`tools.list` 表、`models` 排行、`agentUsage` 分区），必须与本帧同源同鲜——这是不能简单「降频」的原因（规则 1「打开瞬间内容必须是最新的」）。
- **既有缓存的盲区**：`since` 修订去重（规则 27）只覆盖 `speed_history` / `all_projects` / `speed_days` 三个顶层字段且只省序列化；`_cached_session`（规则 13）的水位是全库 `max(rowid)`，流式期任何新请求完成都让全部会话键失配；子代理聚合、子代理行扫描、`_agent_usage_build`、`_sub_models_cost_rows` 没有任何跨帧缓存。
- **报告者 P1 各条的核对**（不属本批改动，结论记在这里防重复立项）：`zuRcDefaultCfg()` 的 `enabled: true` / `observe: true` 是 2026-11-30 的产品决定（注释自述），关掉后帧 P95 / 长任务 / HUD 诊断全空，状态条本身不受影响——默认值是产品决策，不在本批改；`zusage serve --perf` 常驻实例是首次 HUD 查询才在 `perfResidentPump()` 里拉起、空闲 15 分钟回收，**不是随首实例启动**；随首实例无条件 boot 的模块清单见 `12-instance-mount-and-boot.js` 的 `zuXxxBoot` 调用串（主题 / 任务侧栏 / 项目运行 / 归档 / 行情导航 / 自动续跑 / 错误重试 / 资源中心 / 光标 / 提示词 / 宠物），改 Lazy-boot 是独立的大改，本批未动。

## 产品规则（不变量）

> 「重块」指完整会话行里的 `sub`（子代理汇总与 `sub.list`）与 `agentUsage`（Issue 862 的主+子统一用量块）两个键；「会话族」指该会话 + 它的直系子会话。

39. **完整会话行的重块按会话族变更戳缓存（`zusage.py`）**。`_session_snapshot` 把子代理聚合、子代理行扫描与 `agentUsage` 装配收进 `build_heavy()`，经 `_cached_heavy(con, sid, covers, build_heavy, live)` 复用。工具明细、模型费用、供应商集合、`last_turn`、`speed_segs` 等其余字段**每帧照旧现算**。
    - **变更戳** `_heavy_stamp` = 本会话增量修订 `(epoch, sess_rev[sid])` + 首块规则键（与 `_turn_state_version` 同款）+ 价表代 + 四张表的行号水位：`model_usage` / `tool_usage` 取「本会话 + 直系子会话」（`session_id=? or session_id in (select id from session where parent_id=?)`），`turn_usage` / `part` 只取本会话（子会话行不进 `last_turn`，Agent 工具 part 只挂在父会话）。四条子查询都走 `(session_id, …)` / `parent_id` 索引；本机 41 个子代理的会话实测合计约 1.2 ms（对照重块 180 ms）。行号只在插入时分配：族内任何新行必抬高水位；原地改写与删行水位看不见，由下面两条兜住。
    - **命中条件四条全成立**：① 变更戳相等；② 距建块不足 `_WM_MAX_AGE_MS`（20 s 兜底重算）；③ 轻量输入内容相等——`(session_usage, last_turn, sess_av, sess_rate, sess_prov, models, sess_cost, main_prov_sets, started_ms, latest_at, tools.errors)` 与建块时逐值相等：`agentUsage` 的会话分区与轮分区内嵌这些值，缓存住的块必须与本帧行上的同源字段一致，否则「本轮」格（先读 `agentUsage.turn`）与 tooltip 会各说各话；原地改写 `turn_usage` 行、`tool_usage` 行以 running 插入后原地改成 error，这两种水位看不见的变化就是在这里被兜住的；④ 取得到库身份（内存库 / 桩连接每次真算，与改前一致）。任何一条查询失败变更戳为 `None`，同样每次真算（fail-closed 向重算）。
    - **「运行中」是时间量不入缓存**：`sub.active` 与 `sub.list[i].active`（30 s 内有完成即运行中）在命中时按各子代理 `last` 时刻现算，口径与建块时相同。标记只会由亮转灭（再亮必有新行、必走重建），所以整体已灭就不逐项看；有翻转就换新对象**并换修订号**（对象身份即修订号，规则 40：翻转后的帧必须重新下发——只换对象不换号的话 serve 仍按旧修订号省略、主进程回填旧块，翻转到不了渲染端），无翻转沿用原对象与原修订号。`agentUsage` 不含时间量。
    - **等价性**：命中帧与冷算帧逐字节相同（缓存只省计算）。缓存键 `(库身份, sid)`，超过 64 条整体清空（同 `_SESS_CACHE` 纪律：只损失缓存，不损正确性）；进程内状态，不落盘、不进 CLI / MCP 输出契约。
    - **协议关闭时调用形状与输出同旧**：`_session_snapshot(con, sid, cfg)` 不带 `heavy` 时不追加任何键，`snapshot()` 的 `heavy` 缺省 `None`——一次性 json、手机中继 lean 请求、旧主进程、既有测试替身（按旧三元签名打桩）都不受影响。
40. **重块按修订下发（serve 请求协议 + 常驻泵域 + 渲染端，全部是热文件）**。
    - **协议**：常驻请求行可带 `heavy: {sid: 修订号}`（`_query_heavy`，键存在且是对象即开启；只收非空字符串键值）。开启时 Python 给每个完整行尾追加 `heavy_rev`（建块时分配、进程内唯一，对象被复用则不变，「运行中」标记翻转换了对象就换号；未入缓存的重块为空、不下发），`heavy[sid]` 与本会话修订号相等的行省略 `sub` / `agentUsage` 两个键。缺键 / 非对象时输出与旧实现逐字节一致（硬边界）。
    - **主进程三步**（`domain-stats-pump.cjs`）：① 请求——只在至少一个窗口的渲染端声明了能力时附 `heavy`（内容 = `heavyCache` 里全部会话的修订号）；一次性进程 `legacySpawn` 的请求行不附。② 回填——响应里缺重块的行按 `sid + heavy_rev` 从 `heavyCache` 拷回，**先回填、再进 `lastGoodPayload`、再推送**（规则 27 的 `revCache` 同款纪律：暖推 / 额度补推 / `need-full-snapshot` 拿到的都是完整行）。修订号与缓存不一致（缓存被清 / 常驻重启交错）不回填、不折 `_ref`、不覆盖缓存，该行本帧按缺块降级，下一帧 Python 回全量自愈。回填与能力无关：请求发出后能力掉了，省略行照样回填。③ 推送——对声明了能力的窗口，已向该窗全量下发过且修订号未变的重块折成 `heavy_ref: {_ref: "unchanged", rev}`（浅拷贝载荷、`recent` 数组与被折的行，不改窗口间共用的原对象；未声明能力的窗口与不经本域的推送路径一律整帧）。不带 `heavy_rev` 但带重块的行（一次性进程的帧）原样下发并作废该窗该会话的下发记录。**只有带着重块的行才登记**：回填失败的行（有修订号、没有块）渲染端学不到缓存，登记了下一帧就会折出必然 miss 的 `_ref`。**隐藏窗口不消费下发记录**：`pushOnce` 对隐藏窗口不推送，泵就不把这一帧记成「已向本窗下发」（规则 27「可见性门之后登记」的同款纪律），恢复可见后的第一帧先全量。
    - **能力与下发记录都绑在 wants 代际上**：渲染端在 `window.__zusageHeavyRef` 上声明能力，泵随既有的 wants 读回串带回（`h: window.__zusageHeavyRef ? 1 : 0`），记下读到它时的 `wantsGen`；导航 / 重注入 / 窗口 IPC 之后渲染端的粘性缓存与 pane 集合都可能换了，代际对不上就当没声明 / 没下发，期间整帧，等下一次 wants 读回重新认领。由此：**新主进程 + 旧浮层**（含热更后被回滚成旧 `overlay.js` 的窗口）恒整帧，不会出现「折了 `_ref` 却没人还原」。
    - **渲染端**（`00` 分片 `zuHeavyRef`，桌面 `zuDesktopPrepareFrame` 的第一步）：`heavy_ref` 命中时按 `sid` 从粘性缓存还原成与全量帧逐字相同的完整行——**同一对象引用**（子代理面板按 `sub` 串签名去重、按引用判等的缓存都不失效），标记不外泄。缓存缺失（新文档首帧、修订号对不上、未知 `_ref` 变体）时该行本帧按缺块的既有降级路径处理（`view.sub = p.sub || {空}`、`agentUsage || null`，不伪造数据），经既有 `need-full-snapshot` 要一帧全量：**同一代在途期间至多一次**（一次全量帧覆盖所有缺块会话），缺块会话的带修订号全量行到齐后复位；缺块记录只记首次缺块的时刻，60 s（`HEAVY_MISS_TTL_MS`）到期出表——在途的补推迟迟不到（会话滚出池子 / 窗口转隐藏被跳过 / 补推丢失）时在途标随之复位，持续缺块的会话满一个寿命重新回发；同一帧里既有过期又有新缺块时先复位再入表。诊断 `FATAL.heavyRef = {t, miss}`。粘性缓存 `window.__zusageHeavySticky` 是 window 级、跨代际继承（热重载后新代首帧即可还原），超过 128 个会话整表清空；移动模式不粘、不声明能力。
    - **诊断**：`diag-<n>.json` 的 `pump` 块升 `version: 11`，追加 `queryMs`（上一帧查询墙钟耗时，含 Python 建帧与管道）、`frameBytes`（上一条常驻响应行的字节数；`serve` 输出 `ensure_ascii`，字符数即字节数）、`heavyCached`（已持有重块的会话数）；既有字段不动。用来定位卡顿是否来自插件帧构建。
    - **兼容矩阵**：新 Python + 旧主进程 → 请求无 `heavy`，输出同旧；旧 Python + 新主进程 → 行无 `heavy_rev`，整帧；新主进程 + 旧浮层 → 无能力声明，整帧且请求不带 `heavy`；新浮层 + 旧主进程 → 无 `heavy_ref`，直通。常驻进程重启 / 回退一次性进程之后修订号必换，各会话全量一次后继续省。

## 未做（已评估，留作后续）
- `speed_history`（本机 168 KB / 1,400+ 轮）每次重算换新 rev 就整块重发：轮表行会随轮次推进被改写，增量编码与规则 27 的身份 rev、规则 3 的 `spdUnpack` 引用缓存都冲突，不在本批。
- 当前显示且自身带大量子代理的会话：数据每帧在变，重块每帧真算，成本仍随子代理数线性增长（与改前一致）。根治要把子代理聚合改成按 rowid 增量维护，复杂度与口径漂移风险远大于本批，列入后续。
- `sub.list` 整表随帧下发（报告者 316 项 ≈ 303 KB）：子代理浮层打开才需要明细，chip 面只要 `sub.total / active` 与逐项 `active` 计数。拆成按需动作要改渲染端取数路径与运行中计数的来源，本批先用「没变就不重传」盖住闲置会话，拆分列入后续。
- P1 各条（观测器默认值、模块 lazy-boot、`pluginRequest` 入口拒绝、`overlay.js` 拆分）：见「证据」末条的核对结论，均为产品 / 架构决策，不在本批。

## 状态所有者与接口

- Python：`_HEAVY_CACHE`（`(库身份, sid)` → `{stamp, at, val, live, rev}`，超过 64 条整体清空）随常驻进程生灭；`snapshot(…, heavy=None)` / `_session_snapshot(…, heavy=None)` 新增的都是末位可选参数；`_query_heavy` 与 `_query_lean` / `_query_since` 同款单独解析，不改 `_parse_query` 的二元组签名。CLI 报表 / MCP / 远端子查询 / 手机中继的 stdout 契约不变。
- 主进程：`heavyCache`（`sid → {rev, blocks}`，超过 64 条整体清空）、`heavyCapByWc`、`heavySentByWc`（只有带重块的行、且窗口可见时才登记）、`lastFrameBytes` 随主进程生灭，经 `exportState` / `importState` 跨域代际移交；末窗关闭（`onWindowsGone`）整体清空；已销毁窗口的记录随 `maybeSpawn` 的活窗口集合修剪。不落盘。
- 渲染端：`window.__zusageHeavySticky`（`sid → {rev, sub, agentUsage}`）、`window.__zusageHeavyRef`（能力声明）、`FATAL.heavyRef`；`heavyRefMiss`（只记首次缺块时刻，60 s 到期出表）/ `heavyRefPending` 归 `00` 分片模块级，随代际换代。
- **文件生效类型**：`zusage.py`（常驻 Python 按 mtime 自动重启）、`domain-stats-pump.cjs`（常驻查询泵域，`scripts/deploy_hot.py` 整组部署）、`overlay.js`（`src/overlay/00`、`06` 分片，热重载重注入）。**不涉及冷文件**。主进程域换新与浮层重注入各走各的热换链，在用户机器上是否已生效以各自的热换证据为准，不据此承诺「无需重启」。

## 验收场景

33. **重块缓存（`tests/test_issue1049_heavy_cache.py`，临时文件库）**：数据未变的第二帧复用同一重块对象、不发子代理聚合语句，轻量字段照旧是新对象；命中帧与冷算帧逐字节相同；子代理 29.5 s 前完成、时钟拨 2 s——标记翻转但不重建、`sub` 换对象而 `agentUsage` 不换，翻转后带旧修订号的请求回全量、新修订号照常省略；族内新增子会话模型行 / 子会话工具行 / 子会话工具错误 / 父会话 part / 父会话主行 / `turn_usage` 行落地各自重建，且 `agentUsage.turn` 与本帧 `last_turn` 同源同值；原地改写 `turn_usage` 行（行号水位不变）经轻量输入比对重建；`tool_usage` 行由 running 原地改成 error 同样重建且工具错误数一致；别的会话族来了新数据不重建；20 s 兜底只重算一次；内存库每帧真算；缓存不超过 64 条。
34. **传输协议（同文件的 `HeavyProtocolTests` + `tests/inject-speed-dedup.test.cjs`）**：Python——协议关闭不带 `heavy_rev` 且连跑两帧逐字节相同；`heavy: {}` 只登记修订号、剥掉 `heavy_rev` 后与协议关闭帧逐字节相同、重块复用时修订号不变；修订号相等的行省略重块，拷回登记帧的同会话重块后整帧逐字节相同；陈旧 / 陌生 / 非法修订号回全量；族内数据变了修订号必换；`_query_heavy` 各形状；一次性 json 不吃该键；真子进程 serve 往返（无 heavy 同旧 → 登记 → 省略 → 数据变了回全量）。主进程——无窗口声明能力时请求行不带 `heavy`、推送不折；声明后请求带已持有的修订号、省略行回填后才进 `lastGoodPayload` 与推送、推送折成 `heavy_ref`、修订号变化回全量并更新记录、对不上的省略行不回填也不污染缓存；记录按窗口隔离、共用原载荷不被改写、导航后先整帧直到再次读到 `h:1`、销毁窗口的记录释放；无修订号行原样下发并作废记录；回填失败的行（有修订号、没有块）原样下发且不登记，同修订号的第一份带块行全量；隐藏窗口不消费下发记录，恢复可见后第一帧全量、之后照常省；diag `pump` 块带 `queryMs / frameBytes / heavyCached`。
35. **渲染端（`tests/overlay-visibility-throttle.test.cjs`）**：桌面首屏声明能力；带修订号全量行建粘性缓存；`heavy_ref` 命中还原成同一对象引用且标记不外泄；缓存缺失按缺块降级、同代在途至多回发一次 `need-full-snapshot`（带 `field: "heavy"` 与请求身份）、全量到齐后复位；未知变体与修订号对不上同样按缺块处理；无 sid 的行不看；缺块记录 60 s 到期后持续缺块的会话重新回发，过期与新缺块落在同一帧也照常回发；热重载换代后新代沿用粘性缓存；移动模式不声明能力、不建粘性、不回发。
